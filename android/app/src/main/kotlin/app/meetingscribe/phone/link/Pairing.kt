package app.meetingscribe.phone.link

import org.json.JSONObject
import java.util.Base64

/**
 * What the Mac's QR code (and its copyable text) carries: `msp1:` plus base64url JSON.
 * Fields: v (1), mac (the Mac's display name), host (the Mac's .local name), addrs (last known addresses), port,
 * fp (SHA-256 of the Mac's certificate, hex), token (per phone), device (this phone's id),
 * recipient (the Mac's age X25519 public key).
 */
data class Pairing(
    val macName: String,
    val host: String,
    val addresses: List<String>,
    val port: Int,
    val certSha256: String,
    val token: String,
    val deviceId: String,
    val recipient: String,
) {
    fun toJson(): JSONObject = JSONObject()
        .put("v", 1).put("mac", macName).put("host", host)
        .put("addrs", org.json.JSONArray(addresses)).put("port", port)
        .put("fp", certSha256).put("token", token).put("device", deviceId).put("recipient", recipient)

    fun encode(): String = PREFIX + Base64.getUrlEncoder().withoutPadding().encodeToString(toJson().toString().toByteArray())

    companion object {
        const val PREFIX = "msp1:"

        /** Returns null for anything that is not a complete, current-format code. */
        fun parse(text: String): Pairing? = runCatching {
            val trimmed = text.trim()
            if (!trimmed.startsWith(PREFIX)) return null
            val o = JSONObject(String(Base64.getUrlDecoder().decode(trimmed.removePrefix(PREFIX))))
            if (o.getInt("v") != 1) return null
            val addrs = o.optJSONArray("addrs")
            val p = Pairing(
                macName = o.getString("mac"),
                host = o.getString("host"),
                addresses = addrs?.let { a -> (0 until a.length()).map(a::getString) } ?: emptyList(),
                port = o.getInt("port"),
                certSha256 = normaliseFingerprint(o.getString("fp")),
                token = o.getString("token"),
                deviceId = o.getString("device"),
                recipient = o.getString("recipient"),
            )
            if (p.port !in 1..65535 || p.token.isEmpty() || p.certSha256.length != 64) return null
            // Only a plain X25519 recipient: the hybrid post-quantum kind (age1pq1...) is not supported by kage.
            if (!isX25519Recipient(p.recipient)) return null
            p
        }.getOrNull()

        private fun isX25519Recipient(r: String) = runCatching { kage.crypto.x25519.X25519Recipient.decode(r) }.isSuccess

        fun normaliseFingerprint(fp: String) = fp.replace(":", "").lowercase()
    }
}
