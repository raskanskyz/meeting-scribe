package app.meetingscribe.phone

import app.meetingscribe.phone.link.Pairing
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** Intent: "pairing is one scan" - the code the Mac shows is the only thing the phone needs. */
class PairingTest {
    private val fp = "ab".repeat(32)
    private val sample = Pairing("Eran's MacBook", "erans-macbook.local", listOf("192.168.1.20"), 47321, fp, "t0ken", "phone-1", kage.crypto.x25519.X25519Identity.new().recipient().encodeToString())

    @Test fun `a code the Mac shows round trips`() {
        assertEquals(sample, Pairing.parse(sample.encode()))
    }

    @Test fun `surrounding whitespace from a paste is ignored and colon separated fingerprints are accepted`() {
        val colons = fp.chunked(2).joinToString(":").uppercase()
        val withColons = Pairing.parse(sample.copy(certSha256 = colons).toJson().toString().let { "msp1:" + java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(it.toByteArray()) })
        assertEquals(fp, withColons!!.certSha256)
        assertEquals(sample, Pairing.parse("  " + sample.encode() + "\n"))
    }

    @Test fun `text that is not a code is refused`() {
        assertNull(Pairing.parse("https://example.com"))
        assertNull(Pairing.parse("msp1:not-base64-json"))
        assertNull(Pairing.parse(sample.copy(recipient = "ssh-ed25519 AAAA").encode()))
        // age-encryption's default generateIdentity makes a hybrid post-quantum key that kage cannot encrypt to.
        assertNull(Pairing.parse(sample.copy(recipient = "age1pq1" + "q".repeat(100)).encode()))
        assertNull(Pairing.parse(sample.copy(certSha256 = "abcd").encode()))
    }
}
