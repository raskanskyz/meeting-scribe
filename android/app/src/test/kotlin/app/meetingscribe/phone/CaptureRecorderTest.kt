package app.meetingscribe.phone

import app.meetingscribe.phone.audio.CaptureRecorder
import app.meetingscribe.phone.audio.OpusPacket
import app.meetingscribe.phone.audio.PacketEncoder
import app.meetingscribe.phone.audio.PacketSink
import app.meetingscribe.phone.audio.PcmSource
import app.meetingscribe.phone.audio.WavPcmSource
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** Intent: "behind a PCM-source interface so tests feed a WAV" and "silencing by calls or other apps is recorded as gaps" (brief). */
class CaptureRecorderTest {
    private val wav = File(javaClass.classLoader.getResource("speech-16k.wav")!!.toURI())

    private class CountingEncoder : PacketEncoder {
        override val frameSamples = 320
        override val outputFormat: android.media.MediaFormat? = null
        var samples = 0L
        var started = false
        override fun start() { started = true }
        override fun encode(pcm: ShortArray, count: Int): List<OpusPacket> { samples += count; return listOf(OpusPacket(ByteArray(80), samples * 1_000_000 / 16_000)) }
        override fun finish() = emptyList<OpusPacket>()
        override fun release() {}
    }

    private class Sink : PacketSink {
        var closed = false
        override fun write(packet: OpusPacket) {}
        override fun close() { closed = true }
    }

    @Test fun `a WAV is recorded to its end and the sink is closed`() {
        val src = WavPcmSource(wav)
        val enc = CountingEncoder()
        val sink = Sink()
        val rec = CaptureRecorder(src, enc, sink)
        val gaps = rec.run { false }
        assertTrue(gaps.isEmpty())
        assertTrue(sink.closed)
        // afinfo reports 9.16075 s of 16 kHz audio in the fixture: 146,572 samples.
        assertEquals(146_572L, enc.samples)
        assertEquals(146_572L * 1000 / 16_000, rec.recordedMs)
    }

    @Test fun `a stretch the microphone is held by another app becomes one gap with silence in its place`() {
        // Samples 32,000..64,000 (seconds 2 to 4) belong to a phone call.
        val src = WavPcmSource(wav) { it in 32_000 until 64_000 }
        val gaps = CaptureRecorder(src, CountingEncoder(), Sink()).run { false }
        assertEquals(1, gaps.size)
        assertEquals(2_000L, gaps[0].atMs)
        assertEquals(2_000L, gaps[0].lengthMs)
        assertEquals("Microphone in use elsewhere", gaps[0].reason)
    }

    @Test fun `a source that stops delivering keeps the timeline and records the loss`() {
        var calls = 0
        val src = object : PcmSource {
            override val sampleRate = 16_000
            override val silenced = false
            override fun start() {}
            override fun stop() {}
            override fun read(buffer: ShortArray): Int {
                calls++
                return when {
                    calls <= 50 -> buffer.size                    // 1 s of audio
                    calls <= 100 -> PcmSource.ERROR               // 1 s lost
                    calls <= 150 -> buffer.size
                    else -> PcmSource.END
                }
            }
        }
        val gaps = CaptureRecorder(src, CountingEncoder(), Sink(), sleep = {}).run { false }
        assertEquals(1, gaps.size)
        assertEquals(1_000L, gaps[0].atMs)
        assertEquals(1_000L, gaps[0].lengthMs)
        assertEquals("Microphone lost", gaps[0].reason)
    }
}
