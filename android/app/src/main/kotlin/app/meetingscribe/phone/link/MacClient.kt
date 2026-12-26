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
class MacClient(private val pairing: Pairing, private val connectTimeoutMs: Int = 3_000, private val readTimeoutMs: Int = 120_000, private val onAwayRoute: (AwayRoute?) -> Unit = {}) {
    private val tls = PinnedTls(pairing.certSha256)

    /**
     * True when [address] answers as the paired Mac and accepts the token, false when nothing
     * (or something with another certificate) answers. Throws [NotPairedException] when the
     * paired Mac itself refuses the token, which retrying cannot fix.
     */
    fun hello(address: String, timeoutMs: Int = connectTimeoutMs): Boolean = try {
        open(address, "GET", "/v1/hello", timeoutMs, readTimeoutMs = HELLO_READ_MS).let { c ->
            try {
                when (c.responseCode) {
                    200 -> {
                        val body = runCatching { JSONObject(c.inputStream.bufferedReader().use { it.readText() }) }.getOrNull()
                        if (body?.has("awayRoute") == true) {
                            if (body.isNull("awayRoute")) onAwayRoute(null)
                            else body.optJSONObject("awayRoute")?.let { AwayRoute.parse(it)?.let(onAwayRoute) }
                        }
                        true
                    }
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
        val audio = put(address, "/v1/captures/$captureId/audio", audioAge)
        // A refused audio upload (too large, not age) is the Mac's final answer for this recording.
        if (audio.code !in 200..299) return refusal(audio)
        val meta = put(address, "/v1/captures/$captureId/meta", metaAge)
        val body = meta.text
        val json = runCatching { JSONObject(body) }.getOrElse { throw IOException("The Mac sent an unreadable answer") }
        return when (json.optString("status")) {
            "ingested" -> Ack.Ingested
            "rejected" -> Ack.Rejected(json.optString("reason").ifEmpty { "The Mac did not accept the recording" })
            else -> throw IOException("The Mac sent an unknown answer")
        }
    }

    private class Reply(val code: Int, val text: String)

    private fun refusal(r: Reply): Ack {
        val json = runCatching { JSONObject(r.text) }.getOrNull()
        if (r.code !in REFUSED || json == null) throw IOException("The Mac answered ${r.code}")
        val reason = json.optString("reason").ifEmpty { json.optString("error") }
        return Ack.Rejected(reason.ifEmpty { "The Mac did not accept the recording" })
    }

    private fun put(address: String, path: String, file: File): Reply {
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
            return Reply(code, text)
        } finally {
            c.disconnect()
        }
    }

    /** [readTimeoutMs] bounds the TLS handshake too, so a host that accepts the port and stalls cannot hold a scan. */
    private fun open(address: String, method: String, path: String, timeoutMs: Int, readTimeoutMs: Int = this.readTimeoutMs): HttpsURLConnection {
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

    private companion object {
        /** Statuses the Mac uses for a final refusal; 429 and 5xx are worth trying again. */
        val REFUSED = setOf(400, 413, 422)

        /** A Mac answers hello in well under a second once connected; a host that stalls after accepting must not hold a scan for the 2-minute upload timeout. */
        const val HELLO_READ_MS = 3_000
    }
}
