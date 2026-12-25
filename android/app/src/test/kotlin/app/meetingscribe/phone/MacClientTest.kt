package app.meetingscribe.phone

import app.meetingscribe.phone.crypto.AgeEncryptor
import app.meetingscribe.phone.link.Ack
import app.meetingscribe.phone.link.MacClient
import app.meetingscribe.phone.link.NotPairedException
import kage.Age
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.IOException

/** Intent: "send straight to the Mac over HTTPS with the pinned certificate and token" and "refuse to send anything not age-encrypted" (brief). */
class MacClientTest {
    @get:Rule val tmp = TemporaryFolder()
    private val mac = FakeMac()
    private val audio = javaClass.classLoader.getResource("speech-16k.wav")!!.readBytes()

    @After fun tearDown() = mac.stop()

    private fun encrypted(bytes: ByteArray) = tmp.newFile().apply { writeBytes(AgeEncryptor(mac.identity.recipient().encodeToString()).encryptBytes(bytes)) }

    @Test fun `an encrypted capture arrives intact, audio first, and the Mac's ack is read`() {
        val client = MacClient(mac.pairing())
        val ack = client.send("127.0.0.1", "cap-1", encrypted(audio), encrypted("""{"captureId":"cap-1"}""".toByteArray()))
        assertEquals(Ack.Ingested, ack)
        assertEquals(listOf("/v1/captures/cap-1/audio.ogg.age", "/v1/captures/cap-1/meta.json.age"), mac.received.keys.toList())
        val out = ByteArrayOutputStream()
        Age.decryptStream(listOf(mac.identity), ByteArrayInputStream(mac.received.values.first()), out)
        assertArrayEquals(audio, out.toByteArray())
    }

    @Test fun `a rejection carries the Mac's reason`() {
        mac.verdict = """{"status":"rejected","reason":"Audio could not be read"}"""
        val ack = MacClient(mac.pairing()).send("127.0.0.1", "cap-2", encrypted(audio), encrypted("{}".toByteArray()))
        assertEquals(Ack.Rejected("Audio could not be read"), ack)
    }

    @Test fun `a wrong token is a not paired error`() {
        try {
            MacClient(mac.pairing(token = "someone-elses")).send("127.0.0.1", "cap-3", encrypted(audio), encrypted("{}".toByteArray()))
            fail("sent with the wrong token")
        } catch (_: NotPairedException) {}
        assertTrue(mac.received.isEmpty())
    }

    @Test fun `a Mac whose certificate is not the pinned one is never sent anything`() {
        val impostor = FakeMac(keystoreResource = "other-test.p12")
        try {
            // The phone holds the real Mac's fingerprint but reaches the impostor's address.
            val client = MacClient(impostor.pairing(certSha256 = mac.certSha256))
            assertFalse(client.hello("127.0.0.1"))
            try {
                client.send("127.0.0.1", "cap-4", encrypted(audio), encrypted("{}".toByteArray()))
                fail("sent to an unpinned certificate")
            } catch (_: IOException) {}
            assertTrue(impostor.received.isEmpty())
        } finally { impostor.stop() }
    }

    @Test fun `a plain file is refused before any connection`() {
        val plain = tmp.newFile().apply { writeBytes(audio) }
        try {
            MacClient(mac.pairing()).send("127.0.0.1", "cap-5", plain, encrypted("{}".toByteArray()))
            fail("plaintext sent")
        } catch (_: IllegalArgumentException) {}
        assertTrue(mac.received.isEmpty())
    }

    @Test fun `hello is true for the paired Mac and says not paired when the Mac refuses the token`() {
        assertTrue(MacClient(mac.pairing()).hello("127.0.0.1"))
        try {
            MacClient(mac.pairing(token = "nope")).hello("127.0.0.1")
            fail("a refused token read as a good answer")
        } catch (_: NotPairedException) {}
    }
}
