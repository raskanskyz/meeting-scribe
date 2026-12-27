package app.meetingscribe.phone.link

import app.meetingscribe.phone.crypto.AgeEncryptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.asRequestBody
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.io.InterruptedIOException
import java.security.MessageDigest
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec
import javax.net.SocketFactory

/** Sends only age-encrypted capture objects to the configured inbox. */
class AwayClient(private val route: AwayRoute, wifiSocketFactory: SocketFactory? = null) {
    private val http = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
        .apply { if (wifiSocketFactory != null) socketFactory(wifiSocketFactory) }.build()
    @Volatile private var activeCall: okhttp3.Call? = null
    fun cancel() { activeCall?.cancel() }

    private fun hex(bytes: ByteArray) = bytes.joinToString("") { "%02x".format(it.toInt() and 0xff) }
    private fun hash(bytes: ByteArray) = hex(MessageDigest.getInstance("SHA-256").digest(bytes))
    private fun hash(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
                val n = input.read(buffer)
                if (n < 0) break
                digest.update(buffer, 0, n)
            }
        }
        return hex(digest.digest())
    }
    private fun hmac(key: ByteArray, text: String): ByteArray = Mac.getInstance("HmacSHA256").run {
        init(SecretKeySpec(key, "HmacSHA256")); doFinal(text.toByteArray(Charsets.UTF_8))
    }
    private fun encode(s: String): String = buildString {
        for (b in s.toByteArray(Charsets.UTF_8)) {
            val n = b.toInt() and 0xff
            if (n in 65..90 || n in 97..122 || n in 48..57 || n == 45 || n == 46 || n == 95 || n == 126) append(n.toChar())
            else append("%%%02X".format(n))
        }
    }

    private fun request(method: String, key: String, file: File? = null): okhttp3.Response {
        val endpoint = route.endpoint.toHttpUrl()
        val host = if (route.pathStyle) endpoint.host else "${route.bucket}.${endpoint.host}"
        val segments = (if (route.pathStyle) listOf(route.bucket) else emptyList()) +
            route.prefix.split('/').filter { it.isNotEmpty() } + key.split('/')
        val wirePath = "/" + segments.joinToString("/", transform = ::encode)
        val url = endpoint.newBuilder().host(host).encodedPath(wirePath).query(null).build()
        val requestHost = if (url.host.contains(':')) "[${url.host}]" else url.host
        val hostHeader = if ((url.scheme == "https" && url.port == 443) || (url.scheme == "http" && url.port == 80)) requestHost else "$requestHost:${url.port}"
        val date = DateTimeFormatter.ofPattern("yyyyMMdd'T'HHmmss'Z'", Locale.US).withZone(ZoneOffset.UTC).format(Instant.now())
        val day = date.take(8)
        val payload = if (file == null) hash(ByteArray(0)) else hash(file)
        val signedHeaders = "host;x-amz-content-sha256;x-amz-date"
        val headers = "host:$hostHeader\nx-amz-content-sha256:$payload\nx-amz-date:$date\n"
        val canonical = "$method\n${url.encodedPath}\n\n$headers\n$signedHeaders\n$payload"
        val scope = "$day/${route.region}/s3/aws4_request"
        val toSign = "AWS4-HMAC-SHA256\n$date\n$scope\n${hash(canonical.toByteArray(Charsets.UTF_8))}"
        val signing = hmac(hmac(hmac(hmac("AWS4${route.secretAccessKey}".toByteArray(Charsets.UTF_8), day), route.region), "s3"), "aws4_request")
        val signature = hex(hmac(signing, toSign))
        val builder = Request.Builder().url(url)
            .header("Host", hostHeader).header("x-amz-content-sha256", payload).header("x-amz-date", date)
            .header("Authorization", "AWS4-HMAC-SHA256 Credential=${route.accessKeyId}/$scope, SignedHeaders=$signedHeaders, Signature=$signature")
        if (method == "PUT") builder.put(requireNotNull(file).asRequestBody("application/octet-stream".toMediaType()))
        else builder.method(method, null)
        if (Thread.currentThread().isInterrupted) throw InterruptedIOException("Upload stopped")
        val call = http.newCall(builder.build())
        activeCall = call
        try {
            if (Thread.currentThread().isInterrupted) call.cancel()
            return call.execute()
        } finally {
            activeCall = null
        }
    }

    private fun prefix(deviceId: String, captureId: String): String {
        require(deviceId.matches(Regex("d-[a-f0-9]{6}")) && captureId.matches(Regex("[A-Za-z0-9_-]{8,80}")))
        return "inbox/$deviceId/$captureId/"
    }

    fun ack(deviceId: String, captureId: String): Ack? = request("GET", prefix(deviceId, captureId) + "ack.json").use { r ->
        if (r.code == 404) return null
        if (!r.isSuccessful) throw IOException("The store answered ${r.code} while checking the Mac's answer")
        val body = r.body?.string() ?: throw IOException("The Mac's answer is empty")
        val json = runCatching { JSONObject(body) }.getOrElse { throw IOException("The Mac's answer is unreadable") }
        if (json.optString("captureId") != captureId) throw IOException("The Mac's answer belongs to another recording")
        when (json.optString("status")) {
            "ingested" -> Ack.Ingested
            "rejected" -> Ack.Rejected(json.optString("reason").ifBlank { "The Mac did not accept the recording" })
            else -> throw IOException("The Mac's answer is unknown")
        }
    }

    fun upload(deviceId: String, captureId: String, audio: File, meta: File) {
        AgeEncryptor.requireEncrypted(audio)
        AgeEncryptor.requireEncrypted(meta)
        val p = prefix(deviceId, captureId)
        for ((name, file) in listOf("audio.ogg.age" to audio, "meta.json.age" to meta)) {
            val key = p + name
            val exists = request("HEAD", key).use { r ->
                when (r.code) { 200 -> true; 404 -> false; else -> throw IOException("The store answered ${r.code} while checking an upload") }
            }
            if (!exists) request("PUT", key, file).use { r ->
                if (!r.isSuccessful) throw IOException("The store answered ${r.code} while uploading")
            }
        }
    }
}
