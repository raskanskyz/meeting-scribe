package app.meetingscribe.phone

import app.meetingscribe.phone.data.RecordingRepository
import app.meetingscribe.phone.data.State
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

/** Intent: "unfinished captures are finalised on next launch" (brief). */
class RecordingRepositoryTest {
    @get:Rule val tmp = TemporaryFolder()
    private val repo by lazy { RecordingRepository(tmp.newFolder("rec")) }

    // A real muxer file from a process killed about 4 s into a recording (see OggScanTest).
    private fun killedRecording(): String {
        val r = repo.create(1_800_000_000_000)
        File(javaClass.classLoader.getResource("muxer-killed.ogg")!!.toURI()).copyTo(repo.audio(r.id))
        return r.id
    }

    @Test fun `a killed recording becomes waiting with the length that reached the disk`() {
        val id = killedRecording()
        val done = repo.finaliseUnfinished(activeId = null)
        assertEquals(1, done.size)
        val r = repo.get(id)!!
        assertEquals(State.WAITING, r.state)
        assertEquals(3_177L, r.durationMs)
    }

    @Test fun `the recording that is still being made is left alone`() {
        val id = killedRecording()
        assertEquals(0, repo.finaliseUnfinished(activeId = id).size)
        assertEquals(State.RECORDING, repo.get(id)!!.state)
    }

    @Test fun `a folder with no audio is cleared away rather than listed`() {
        val r = repo.create(1_800_000_000_000)
        repo.finaliseUnfinished(null)
        assertNull(repo.get(r.id))
    }

    @Test fun `a file killed before its first audio page is cleared away rather than queued`() {
        val r = repo.create(1_800_000_000_000)
        val head = File(javaClass.classLoader.getResource("muxer-killed.ogg")!!.toURI()).readBytes().copyOf(100)
        repo.audio(r.id).writeBytes(head)
        assertEquals(0, repo.finaliseUnfinished(null).size)
        assertNull(repo.get(r.id))
    }

    @Test fun `a state file survives a listing and keeps its fields`() {
        val r = repo.create(1_800_000_000_000)
        repo.finish(r.id, 4_000, listOf(app.meetingscribe.phone.data.Gap(1_000, 500, "Microphone in use elsewhere")))
        val back = repo.list().single()
        assertEquals(500, back.gaps.single().lengthMs)
        assertNotNull(repo.get(r.id))
    }
}
