package app.meetingscribe.phone.data

import app.meetingscribe.phone.crypto.AgeEncryptor
import app.meetingscribe.phone.link.Ack
import app.meetingscribe.phone.link.AwayClient
import app.meetingscribe.phone.link.MacClient
import app.meetingscribe.phone.link.MacLocator
import app.meetingscribe.phone.link.NotPairedException
import app.meetingscribe.phone.link.Pairing
import java.io.File
import java.io.IOException
import javax.net.SocketFactory

enum class SendOutcome { NOTHING_TO_SEND, DONE, NOT_PAIRED, MAC_UNREACHABLE }
data class SendNetwork(val wifi: Boolean, val mobile: Boolean, val wifiSocketFactory: SocketFactory? = null)

internal fun mayUploadAway(network: SendNetwork, useMobileData: Boolean, force: Boolean, stoppedAtMs: Long, nowMs: Long): Boolean =
    (useMobileData || (network.wifi && !network.mobile)) && (force || !network.wifi || nowMs - stoppedAtMs >= 120_000L)

class CaptureSender(
    private val repo: RecordingRepository,
    private val store: PairingStore,
    private val scratch: File,
    private val appVersion: String,
    private val locatorFor: (Pairing, MacClient) -> MacLocator,
    private val clientFor: (Pairing) -> MacClient = ::MacClient,
    private val onChange: () -> Unit = {},
    private val network: () -> SendNetwork = { SendNetwork(wifi = true, mobile = false) },
    private val now: () -> Long = System::currentTimeMillis,
) {
    @Volatile private var activeAway: AwayClient? = null
    fun cancel() { activeAway?.cancel() }

    fun sendPending(forceAway: Boolean = false, captureId: String? = null): SendOutcome = synchronized(LOCK) {
        try { sendLocked(forceAway, captureId) } finally { activeAway = null }
    }

    private fun sendLocked(forceAway: Boolean, captureId: String?): SendOutcome {
        repo.list().filter { it.state == State.SENDING }.forEach { r -> repo.update(r.id) { it.copy(state = State.WAITING) } }
        val waiting = repo.list().filter { it.state == State.WAITING && (captureId == null || it.id == captureId) }.sortedBy { it.startedAtMs }
        val pairing = store.load() ?: return if (waiting.isEmpty()) SendOutcome.NOTHING_TO_SEND else SendOutcome.NOT_PAIRED
        val net = network()
        val client = clientFor(pairing)
        val address = if (net.wifi && !forceAway) {
            try { locatorFor(pairing, client).find() } catch (_: NotPairedException) { return SendOutcome.NOT_PAIRED }
        } else null
        if (address != null) store.lastAddress = address
        if (waiting.isEmpty()) return SendOutcome.NOTHING_TO_SEND
        val route = store.awayRoute
        val allowedAway = route != null && (store.useMobileData || (net.wifi && !net.mobile && net.wifiSocketFactory != null))
        if (address == null && !allowedAway) return SendOutcome.MAC_UNREACHABLE
        val away = if (allowedAway) AwayClient(route!!, wifiSocketFactory = if (store.useMobileData) null else net.wifiSocketFactory) else null
        activeAway = away
        scratch.mkdirs()
        val encryptor = AgeEncryptor(pairing.recipient)
        var pending = false
        for (r in waiting) {
            if (!repo.audio(r.id).isFile) {
                repo.update(r.id) { it.copy(state = State.REJECTED, rejectedReason = "The audio file is missing on this phone.") }
                onChange()
                continue
            }
            val audioAge = File(scratch, "${r.id}.audio.ogg.age")
            val metaAge = File(scratch, "${r.id}.meta.json.age")
            try {
                val fromAway = if (address == null) away?.ack(pairing.deviceId, r.id) else null
                if (fromAway != null) {
                    applyAck(r, fromAway)
                    continue
                }
                val useAway = address == null && away != null && mayUploadAway(
                    net, store.useMobileData, forceAway, r.stoppedAtMs ?: (r.startedAtMs + r.durationMs), now(),
                )
                if (address == null && !useAway) { pending = true; continue }
                repo.update(r.id) { it.copy(state = State.SENDING) }
                onChange()
                encryptor.encrypt(repo.audio(r.id), audioAge)
                metaAge.writeBytes(encryptor.encryptBytes(r.uploadMetaJson(android.os.Build.MODEL.orEmpty(), appVersion).toByteArray()))
                if (useAway) {
                    away!!.upload(pairing.deviceId, r.id, audioAge, metaAge)
                    repo.update(r.id) { it.copy(state = State.WAITING) }
                    pending = true
                } else {
                    applyAck(r, client.send(address!!, r.id, audioAge, metaAge))
                }
            } catch (_: NotPairedException) {
                repo.update(r.id) { it.copy(state = State.WAITING) }
                return SendOutcome.NOT_PAIRED
            } catch (_: IOException) {
                repo.update(r.id) { it.copy(state = State.WAITING) }
                return SendOutcome.MAC_UNREACHABLE
            } finally {
                audioAge.delete()
                metaAge.delete()
                onChange()
            }
        }
        return if (pending) SendOutcome.MAC_UNREACHABLE else SendOutcome.DONE
    }

    private fun applyAck(r: Recording, ack: Ack) {
        when (ack) {
            Ack.Ingested -> {
                // Persist the acknowledgement first so a crash cannot leave a waiting recording without audio.
                repo.update(r.id) { it.copy(state = State.INGESTED, rejectedReason = null) }
                repo.deleteAudio(r.id)
            }
            is Ack.Rejected -> repo.update(r.id) { it.copy(state = State.REJECTED, rejectedReason = ack.reason) }
        }
    }

    private companion object {
        val LOCK = Any()
    }
}
