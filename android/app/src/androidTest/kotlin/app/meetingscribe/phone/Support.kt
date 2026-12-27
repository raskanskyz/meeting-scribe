package app.meetingscribe.phone

import android.content.Context
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File

object Support {
    val context: Context get() = InstrumentationRegistry.getInstrumentation().targetContext

    /** Copies the speech fixture (9.16 s, 16 kHz mono, spoken by macOS say) out of the test APK's assets. */
    fun speechWav(): File {
        val out = File(context.cacheDir, "speech-16k.wav")
        InstrumentationRegistry.getInstrumentation().context.assets.open("speech-16k.wav").use { i -> out.outputStream().use { i.copyTo(it) } }
        out.setReadable(true, false)
        return out
    }

    class Decoded(val durationMs: Long, val rms: Double, val sampleRate: Int, val channels: Int)

    /** Decodes [file] with the platform's own Opus decoder; throws if the platform cannot open it. */
    fun decode(file: File): Decoded {
        val ex = MediaExtractor()
        ex.setDataSource(file.absolutePath)
        val format = ex.getTrackFormat(0)
        require(format.getString(MediaFormat.KEY_MIME) == MediaFormat.MIMETYPE_AUDIO_OPUS) { "not Opus" }
        ex.selectTrack(0)
        val codec = MediaCodec.createDecoderByType(MediaFormat.MIMETYPE_AUDIO_OPUS)
        codec.configure(format, null, null, 0)
        codec.start()
        val info = MediaCodec.BufferInfo()
        var inDone = false
        var outDone = false
        var samples = 0L
        var energy = 0.0
        while (!outDone) {
            if (!inDone) {
                val i = codec.dequeueInputBuffer(10_000)
                if (i >= 0) {
                    val n = ex.readSampleData(codec.getInputBuffer(i)!!, 0)
                    if (n < 0) { codec.queueInputBuffer(i, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM); inDone = true }
                    else { codec.queueInputBuffer(i, 0, n, ex.sampleTime, 0); ex.advance() }
                }
            }
            val o = codec.dequeueOutputBuffer(info, 10_000)
            if (o >= 0) {
                val b = codec.getOutputBuffer(o)!!.order(java.nio.ByteOrder.LITTLE_ENDIAN)
                b.position(info.offset)
                while (b.position() < info.offset + info.size) { val s = b.short.toDouble(); energy += s * s; samples++ }
                codec.releaseOutputBuffer(o, false)
                if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) outDone = true
            }
        }
        val out = codec.outputFormat
        val rate = out.getInteger(MediaFormat.KEY_SAMPLE_RATE)
        val ch = out.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
        codec.stop(); codec.release(); ex.release()
        return Decoded(samples * 1000 / rate / ch, Math.sqrt(energy / maxOf(samples, 1)), rate, ch)
    }

    fun shell(cmd: String): String {
        val pfd = InstrumentationRegistry.getInstrumentation().uiAutomation.executeShellCommand(cmd)
        return android.os.ParcelFileDescriptor.AutoCloseInputStream(pfd).bufferedReader().readText()
    }
}
