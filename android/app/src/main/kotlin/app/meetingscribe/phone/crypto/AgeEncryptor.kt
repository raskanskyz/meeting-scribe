package app.meetingscribe.phone.crypto

import kage.Age
import kage.crypto.x25519.X25519Recipient
import java.io.File
import java.io.InputStream
import java.io.OutputStream

/** Encrypts to the Mac's age X25519 recipient with kage; nothing leaves the phone in any other form. */
class AgeEncryptor(recipient: String) {
    private val recipient = X25519Recipient.decode(recipient)

    fun encrypt(input: InputStream, output: OutputStream) {
        Age.encryptStream(listOf(recipient), input, output, false)
    }

    fun encrypt(plain: File, encrypted: File) {
        plain.inputStream().use { i -> encrypted.outputStream().buffered().use { o -> encrypt(i, o) } }
    }

    fun encryptBytes(plain: ByteArray): ByteArray = java.io.ByteArrayOutputStream().also { encrypt(plain.inputStream(), it) }.toByteArray()

    companion object {
        private val MAGIC = "age-encryption.org/v1\n".toByteArray(Charsets.US_ASCII)

        /** True when [head] starts like a binary age file; the transport checks this before every send. */
        fun looksEncrypted(head: ByteArray) = head.size >= MAGIC.size && MAGIC.indices.all { head[it] == MAGIC[it] }

        fun requireEncrypted(file: File) {
            val head = ByteArray(MAGIC.size)
            val n = file.inputStream().use { it.read(head) }
            require(n == MAGIC.size && looksEncrypted(head)) { "refusing to send ${file.name}: not age-encrypted" }
        }
    }
}
