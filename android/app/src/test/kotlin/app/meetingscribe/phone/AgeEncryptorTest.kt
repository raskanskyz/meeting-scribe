package app.meetingscribe.phone

import app.meetingscribe.phone.crypto.AgeEncryptor
import kage.Age
import kage.crypto.x25519.X25519Identity
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream

/** Intent: "encrypt to the Mac's age recipient with kage" and "refuse to send anything not age-encrypted" (brief). */
class AgeEncryptorTest {
    @get:Rule val tmp = TemporaryFolder()

    @Test fun `what the phone encrypts decrypts with the Mac's identity`() {
        val mac = X25519Identity.new()
        val plain = javaClass.classLoader.getResource("speech-16k.wav")!!.readBytes()
        val sealed = AgeEncryptor(mac.recipient().encodeToString()).encryptBytes(plain)
        val out = ByteArrayOutputStream()
        Age.decryptStream(listOf(mac), ByteArrayInputStream(sealed), out)
        assertArrayEquals(plain, out.toByteArray())
        assertTrue(AgeEncryptor.looksEncrypted(sealed))
    }

    @Test fun `another identity cannot decrypt it`() {
        val sealed = AgeEncryptor(X25519Identity.new().recipient().encodeToString()).encryptBytes("secret".toByteArray())
        try {
            Age.decryptStream(listOf(X25519Identity.new()), ByteArrayInputStream(sealed), ByteArrayOutputStream())
            fail("decrypted with the wrong identity")
        } catch (_: Exception) {}
    }

    @Test fun `a plain file is refused`() {
        val plain = tmp.newFile("audio.ogg").apply { writeBytes("OggS plain audio, not encrypted".toByteArray()) }
        assertFalse(AgeEncryptor.looksEncrypted(plain.readBytes()))
        try {
            AgeEncryptor.requireEncrypted(plain)
            fail("plaintext accepted")
        } catch (e: IllegalArgumentException) {
            assertTrue(e.message!!.contains("not age-encrypted"))
        }
    }
}
