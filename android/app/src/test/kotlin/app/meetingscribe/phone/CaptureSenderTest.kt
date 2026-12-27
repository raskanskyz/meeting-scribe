package app.meetingscribe.phone

import app.meetingscribe.phone.data.CaptureSender
import app.meetingscribe.phone.data.MemoryPairingStore
import app.meetingscribe.phone.data.RecordingRepository
import app.meetingscribe.phone.data.SendOutcome
import app.meetingscribe.phone.data.State
import app.meetingscribe.phone.link.MacClient
import app.meetingscribe.phone.link.MacLocator
import app.meetingscribe.phone.link.Pairing
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** Intent: one status per recording; delete audio on ingested, keep it and show the reason on rejected (brief). */
class CaptureSenderTest {
    @get:Rule val tmp = TemporaryFolder()
    private val mac = FakeMac()
    private val store = MemoryPairingStore()
    private val audio = javaClass.classLoader.getResource("speech-16k.wav")!!.readBytes()

    @After fun tearDown() = mac.stop()

    private fun repo() = RecordingRepository(tmp.newFolder("rec"))

    private fun waiting(repo: RecordingRepository, at: Long = 1_800_000_000_000): String {
        val r = repo.create(at)
        repo.audio(r.id).writeBytes(audio)
        repo.finish(r.id, 9_000, emptyList())
        return r.id
    }

    private fun sender(repo: RecordingRepository, scratch: java.io.File = tmp.newFolder(), answers: (String) -> Boolean = { true }) = CaptureSender(
        repo, store, scratch, "test",
        locatorFor = { p: Pairing, c: MacClient -> MacLocator(p, { null }, { emptyList() }, { emptyList() }, { a -> answers(a) && c.hello(a) }) },
    )

    @Test fun `an ingested capture drops its audio and says On your Mac`() {
        val repo = repo(); val id = waiting(repo)
        store.save(mac.pairing())
        assertEquals(SendOutcome.DONE, sender(repo).sendPending())
        assertEquals(State.INGESTED, repo.get(id)!!.state)
        assertFalse(repo.audio(id).exists())
        assertEquals("127.0.0.1", store.lastAddress)
        assertEquals(2, mac.received.size)
    }

    @Test fun `a rejected capture keeps its audio and the Mac's reason`() {
        mac.verdict = """{"status":"rejected","reason":"Audio could not be read"}"""
        val repo = repo(); val id = waiting(repo)
        store.save(mac.pairing())
        sender(repo).sendPending()
        val r = repo.get(id)!!
        assertEquals(State.REJECTED, r.state)
        assertEquals("Audio could not be read", r.rejectedReason)
        assertTrue(repo.audio(id).exists())
    }

    @Test fun `with the Mac out of reach the recording stays waiting with its audio`() {
        val repo = repo(); val id = waiting(repo)
        store.save(mac.pairing())
        assertEquals(SendOutcome.MAC_UNREACHABLE, sender(repo, answers = { false }).sendPending())
        assertEquals(State.WAITING, repo.get(id)!!.state)
        assertTrue(repo.audio(id).exists())
        assertTrue(mac.received.isEmpty())
    }

    @Test fun `an unpaired phone sends nothing`() {
        val repo = repo(); val id = waiting(repo)
        assertEquals(SendOutcome.NOT_PAIRED, sender(repo).sendPending())
        assertEquals(State.WAITING, repo.get(id)!!.state)
    }

    @Test fun `the Mac forgetting the phone leaves the recording waiting`() {
        val repo = repo(); val id = waiting(repo)
        store.save(mac.pairing(token = "revoked"))
        assertEquals(SendOutcome.NOT_PAIRED, sender(repo, answers = { true }).sendPending())
        assertEquals(State.WAITING, repo.get(id)!!.state)
    }

    @Test fun `a send that died half way is picked up again`() {
        val repo = repo(); val id = waiting(repo)
        repo.update(id) { it.copy(state = State.SENDING) }
        store.save(mac.pairing())
        sender(repo).sendPending()
        assertEquals(State.INGESTED, repo.get(id)!!.state)
    }

    @Test fun `nothing waiting sends nothing and leaves no scratch files`() {
        val repo = repo()
        store.save(mac.pairing())
        val scratch = tmp.newFolder("scratch-empty")
        val s = CaptureSender(repo, store, scratch, "test", locatorFor = { p: Pairing, c: MacClient -> MacLocator(p, { null }, { emptyList() }, { emptyList() }, { a -> c.hello(a) }) })
        assertEquals(SendOutcome.NOTHING_TO_SEND, s.sendPending())
        assertTrue(mac.puts.isEmpty())
        assertEquals(0, scratch.list()!!.size)
    }

    @Test fun `a recording whose audio is gone is marked and does not block the newer one`() {
        val repo = repo()
        val lost = waiting(repo, at = 1_800_000_000_000)
        repo.deleteAudio(lost)
        val next = waiting(repo, at = 1_800_000_100_000)
        store.save(mac.pairing())
        assertEquals(SendOutcome.DONE, sender(repo).sendPending())
        assertEquals(State.REJECTED, repo.get(lost)!!.state)
        assertEquals("The audio file is missing on this phone.", repo.get(lost)!!.rejectedReason)
        assertEquals(State.INGESTED, repo.get(next)!!.state)
    }

    @Test fun `a Mac that refuses the audio as too large rejects it with the Mac's words`() {
        mac.audioRefusal = 413 to """{"error":"That file is too large."}"""
        val repo = repo(); val id = waiting(repo)
        store.save(mac.pairing())
        assertEquals(SendOutcome.DONE, sender(repo).sendPending())
        assertEquals(State.REJECTED, repo.get(id)!!.state)
        assertEquals("That file is too large.", repo.get(id)!!.rejectedReason)
        assertTrue(repo.audio(id).exists())
        assertEquals(1, mac.puts.size) // meta is not sent after a refused audio
    }

    @Test fun `a Mac server error on the audio is retried, not rejected`() {
        mac.audioRefusal = 500 to """{"error":"boom"}"""
        val repo = repo(); val id = waiting(repo)
        store.save(mac.pairing())
        assertEquals(SendOutcome.MAC_UNREACHABLE, sender(repo).sendPending())
        assertEquals(State.WAITING, repo.get(id)!!.state)
    }

    @Test fun `two sends at once upload a recording once`() {
        mac.metaDelayMs = 400
        val repo = repo(); val id = waiting(repo)
        store.save(mac.pairing())
        val scratch = tmp.newFolder() // both runs share it, as the app's two workers do
        val first = Thread { sender(repo, scratch).sendPending() }.apply { start() }
        Thread.sleep(150) // the first is now inside its meta upload
        sender(repo, scratch).sendPending()
        first.join()
        assertEquals(State.INGESTED, repo.get(id)!!.state)
        assertEquals(2, mac.puts.size)
    }
}
