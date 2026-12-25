package app.meetingscribe.phone.link

import app.meetingscribe.phone.crypto.AgeEncryptor
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import javax.net.ssl.HttpsURLConnection

sealed interface Ack {
    data object Ingested : Ack
    data class Rejected(val reason: String) : Ack
}

/** The Mac knew no such phone (unpaired or token reset). */
class NotPairedException : IOException("The Mac does not know this phone")

/** Speaks the phone link to one Mac over HTTPS, pinned to its certificate, with the phone's token. */
class MacClient(private val pairing: Pairing, private val connectTimeoutMs: Int = 3_000, private val readTimeoutMs: Int = 120_000) {
    private val tls = PinnedTls(pairing.certSha256)

    /**
     * True when [address] answers as the paired Mac and accepts the token, false when nothing
     * (or something with another certificate) answers. Throws [NotPairedException] when the
     * paired Mac itself refuses the token, which retrying cannot fix.
     */
    fun hello(address: String, timeoutMs: Int = connectTimeoutMs): Boolean = try {
        open(address, "GET", "/v1/hello", timeoutMs).let { c ->
            try {
                when (c.responseCode) {
                    200 -> true
                    401, 403 -> throw NotPairedException()
                    else -> false
                }
            } finally { c.disconnect() }
        }
    } catch (e: NotPairedException) { throw e } catch (_: IOException) { false }

    /**
     * Sends the two encrypted files and returns the Mac's answer. Audio goes first and
     * meta last: the Mac ingests when the meta arrives, so a cut-off upload ingests nothing.
     * Throws [IOException] when the Mac cannot be reached, [NotPairedException] when it refuses the token.
     */
    fun send(address: String, captureId: String, audioAge: File, metaAge: File): Ack {
        AgeEncryptor.requireEncrypted(audioAge)
        AgeEncryptor.requireEncrypted(metaAge)
        put(address, "/v1/captures/$captureId/audio", audioAge)
        val body = put(address, "/v1/captures/$captureId/meta", metaAge)
        val json = runCatching { JSONObject(body) }.getOrElse { throw IOException("The Mac sent an unreadable answer") }
        return when (json.optString("status")) {
            "ingested" -> Ack.Ingested
            "rejected" -> Ack.Rejected(json.optString("reason").ifEmpty { "The Mac did not accept the recording" })
            else -> throw IOException("The Mac sent an unknown answer")
        }
    }

    private fun put(address: String, path: String, file: File): String {
        val c = open(address, "PUT", path, connectTimeoutMs)
        try {
            c.doOutput = true
            c.setFixedLengthStreamingMode(file.length())
            c.setRequestProperty("Content-Type", "application/octet-stream")
            c.outputStream.use { out -> file.inputStream().use { it.copyTo(out) } }
            val code = c.responseCode
            if (code == 401 || code == 403) throw NotPairedException()
            val stream = if (code in 200..299) c.inputStream else c.errorStream
            val text = stream?.bufferedReader()?.use { it.readText() }.orEmpty()
            // A rejection arrives as a 4xx with a JSON body; anything without one is a transport failure.
            if (code !in 200..299 && !text.trimStart().startsWith("{")) throw IOException("The Mac answered $code")
            return text
        } finally {
            c.disconnect()
        }
    }

    private fun open(address: String, method: String, path: String, timeoutMs: Int): HttpsURLConnection {
        val host = if (address.contains(':')) "[$address]" else address
        val c = URL("https://$host:${pairing.port}$path").openConnection() as HttpsURLConnection
        c.sslSocketFactory = tls.socketFactory
        c.hostnameVerifier = tls.hostnameVerifier
        c.requestMethod = method
        c.connectTimeout = timeoutMs
        c.readTimeout = readTimeoutMs
        c.setRequestProperty("Authorization", "Bearer ${pairing.token}")
        c.setRequestProperty("X-Device-Name", android.os.Build.MODEL ?: "Android phone")
        return c
    }
}
