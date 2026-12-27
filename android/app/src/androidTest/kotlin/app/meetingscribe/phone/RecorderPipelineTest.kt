package app.meetingscribe.phone

import android.content.Intent
import app.meetingscribe.phone.audio.CaptureRecorder
import app.meetingscribe.phone.audio.MediaCodecOpusEncoder
import app.meetingscribe.phone.audio.OggFileSink
import app.meetingscribe.phone.audio.WavPcmSource
import app.meetingscribe.phone.data.RecordingRepository
import app.meetingscribe.phone.data.State
import app.meetingscribe.phone.probe.ProbeRecorderService
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/** Intents: AudioRecord path through MediaCodec Opus 32 kbps into Ogg; "prove ... that a killed recording stays readable" (brief). */
@RunWith(AndroidJUnit4::class)
class RecorderPipelineTest {
    private val ctx = Support.context

    /** The probe samples its recorded time every 100 ms, so the value read after a kill can trail the file by that much plus scheduling. */
    private val PROGRESS_LAG_MS = 500

    @Test fun wav_becomes_ogg_opus_mono_that_the_platform_decodes() {
        val wav = Support.speechWav()
        val out = File(ctx.cacheDir, "pipeline.ogg").apply { delete() }
        val src = WavPcmSource(wav)
        val enc = MediaCodecOpusEncoder(src.sampleRate)
        CaptureRecorder(src, enc, OggFileSink(out, enc)).run { false }

        val d = Support.decode(out)
        assertEquals(1, d.channels)
        assertEquals(9_160.0, d.durationMs.toDouble(), 120.0)
        assertTrue("decoded audio is silent: rms=${d.rms}", d.rms > 300)
        // 32 kbps is 4,000 bytes a second; Ogg framing adds a few percent.
        val perSecond = out.length() / 9.16
        assertEquals(d.durationMs.toDouble(), app.meetingscribe.phone.ogg.OggScan.read(out).durationMs.toDouble(), 100.0)
        assertTrue("bitrate off: $perSecond B/s", perSecond in 3_600.0..5_200.0)
    }

    private fun killDuringProbe(killAfterMs: Long): File {
        val wav = Support.speechWav()
        val out = File(ctx.cacheDir, "kill-probe.ogg").apply { delete() }
        ctx.startService(Intent(ctx, ProbeRecorderService::class.java).putExtra("wav", wav.absolutePath).putExtra("out", out.absolutePath))
        Thread.sleep(killAfterMs)
        val probe = ctx.getSystemService(android.app.ActivityManager::class.java).runningAppProcesses.single { it.processName.endsWith(":probe") }
        android.os.Process.killProcess(probe.pid)
        Thread.sleep(500)
        return out
    }

    @Test fun a_recording_killed_mid_capture_decodes_up_to_the_kill() {
        val out = killDuringProbe(killAfterMs = 6_000)
        val d = Support.decode(out)
        val recordedAtKill = File(out.path + ".ms").readText().trim().toLong()
        assertTrue("recorded only $recordedAtKill ms before the kill", recordedAtKill >= 4_000)
        // The README says a killed file is readable to within two seconds of the kill.
        assertTrue("$recordedAtKill ms recorded but only ${d.durationMs} ms survived", d.durationMs >= recordedAtKill - 2_000 && d.durationMs <= recordedAtKill + PROGRESS_LAG_MS)
        val seen = app.meetingscribe.phone.ogg.OggScan.read(out)
        assertEquals("OggScan and the platform decoder disagree on the length", d.durationMs.toDouble(), seen.durationMs.toDouble(), 100.0)
        assertTrue(d.rms > 300)
    }

    @Test fun a_killed_capture_is_finalised_and_queued_on_next_launch() {
        val repo = RecordingRepository(File(ctx.cacheDir, "rec-kill").apply { deleteRecursively() })
        val r = repo.create(System.currentTimeMillis())
        val out = killDuringProbe(killAfterMs = 4_000)
        out.copyTo(repo.audio(r.id), overwrite = true)
        val done = repo.finaliseUnfinished(activeId = null)
        assertEquals(1, done.size)
        val back = repo.get(r.id)!!
        assertEquals(State.WAITING, back.state)
        val recordedAtKill = File(out.path + ".ms").readText().trim().toLong()
        assertTrue("recorded $recordedAtKill ms, finalised as ${back.durationMs}", back.durationMs >= recordedAtKill - 2_000 && back.durationMs <= recordedAtKill + PROGRESS_LAG_MS)
        assertTrue(back.interrupted)
    }
}
