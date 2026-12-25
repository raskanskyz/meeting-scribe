package app.meetingscribe.phone.data

import app.meetingscribe.phone.crypto.AgeEncryptor
import app.meetingscribe.phone.link.Ack
import app.meetingscribe.phone.link.MacClient
import app.meetingscribe.phone.link.MacLocator
import app.meetingscribe.phone.link.NotPairedException
import app.meetingscribe.phone.link.Pairing
import java.io.File
import java.io.IOException

enum class SendOutcome { NOTHING_TO_SEND, DONE, NOT_PAIRED, MAC_UNREACHABLE }

/** Encrypts waiting recordings and sends them straight to the paired Mac, one status per recording. */
class CaptureSender(
    private val repo: RecordingRepository,
    private val store: PairingStore,
    private val scratch: File,
    private val appVersion: String,
    private val locatorFor: (Pairing, MacClient) -> MacLocator,
    private val clientFor: (Pairing) -> MacClient = ::MacClient,
    private val onChange: () -> Unit = {},
) {
    fun sendPending(): SendOutcome {
        // A worker killed mid-send leaves SENDING behind; it is still unsent.
        repo.list().filter { it.state == State.SENDING }.forEach { r -> repo.update(r.id) { it.copy(state = State.WAITING) } }
        val waiting = repo.list().filter { it.state == State.WAITING }.sortedBy { it.startedAtMs }
        if (waiting.isEmpty()) return SendOutcome.NOTHING_TO_SEND
        val pairing = store.load() ?: return SendOutcome.NOT_PAIRED
        val client = clientFor(pairing)
        val address = try { locatorFor(pairing, client).find() } catch (_: NotPairedException) { return SendOutcome.NOT_PAIRED }
            ?: return SendOutcome.MAC_UNREACHABLE
        store.lastAddress = address
        scratch.mkdirs()
        val encryptor = AgeEncryptor(pairing.recipient)
        for (r in waiting) {
            repo.update(r.id) { it.copy(state = State.SENDING) }
            onChange()
            val audioAge = File(scratch, "${r.id}.audio.ogg.age")
            val metaAge = File(scratch, "${r.id}.meta.json.age")
            try {
                encryptor.encrypt(repo.audio(r.id), audioAge)
                metaAge.writeBytes(encryptor.encryptBytes(r.uploadMetaJson(android.os.Build.MODEL.orEmpty(), appVersion).toByteArray()))
                when (val ack = client.send(address, r.id, audioAge, metaAge)) {
                    Ack.Ingested -> {
                        repo.deleteAudio(r.id)
                        repo.update(r.id) { it.copy(state = State.INGESTED, rejectedReason = null) }
                    }
                    is Ack.Rejected -> repo.update(r.id) { it.copy(state = State.REJECTED, rejectedReason = ack.reason) }
                }
            } catch (e: NotPairedException) {
                repo.update(r.id) { it.copy(state = State.WAITING) }
                return SendOutcome.NOT_PAIRED
            } catch (e: IOException) {
                repo.update(r.id) { it.copy(state = State.WAITING) }
                return SendOutcome.MAC_UNREACHABLE
            } finally {
                audioAge.delete()
                metaAge.delete()
                onChange()
            }
        }
        return SendOutcome.DONE
    }
}
