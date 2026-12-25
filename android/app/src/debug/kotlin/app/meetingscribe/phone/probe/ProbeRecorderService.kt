package app.meetingscribe.phone.probe

import android.app.Service
import android.content.Intent
import android.os.IBinder
import app.meetingscribe.phone.audio.CaptureRecorder
import app.meetingscribe.phone.audio.MediaCodecOpusEncoder
import app.meetingscribe.phone.audio.OggFileSink
import app.meetingscribe.phone.audio.PcmSource
import app.meetingscribe.phone.audio.WavPcmSource
import java.io.File

/** Test harness (debug builds only): records a WAV at real-time speed through the app's pipeline, in a process a test can kill. */
class ProbeRecorderService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent, flags: Int, startId: Int): Int {
        val wav = File(intent.getStringExtra("wav")!!)
        val out = File(intent.getStringExtra("out")!!)
        Thread { appRecord(wav, out) }.start()
        return START_NOT_STICKY
    }

    private class RealTime(private val inner: PcmSource) : PcmSource by inner {
        override fun read(buffer: ShortArray): Int = inner.read(buffer).also { if (it > 0) Thread.sleep(20) }
    }

    private fun appRecord(wav: File, out: File) {
        val source = RealTime(WavPcmSource(wav))
        val encoder = MediaCodecOpusEncoder(source.sampleRate)
        CaptureRecorder(source, encoder, OggFileSink(out, encoder)).run { false }
    }
}
