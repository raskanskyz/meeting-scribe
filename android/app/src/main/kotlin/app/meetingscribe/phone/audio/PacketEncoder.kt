package app.meetingscribe.phone.audio

import android.media.MediaFormat

/** One encoded Opus packet; [ptsUs] counts 20 ms steps from the first sample. */
class OpusPacket(val data: ByteArray, val ptsUs: Long, val flags: Int = 0)

/** Turns PCM into Opus packets of a fixed duration; the real one is MediaCodec. */
interface PacketEncoder {
    /** Samples at the input rate in one packet (20 ms). */
    val frameSamples: Int

    /** The track format (with the codec's OpusHead) once the first packet is out; null before. */
    val outputFormat: MediaFormat?

    fun start()

    /** [pcm] holds exactly [frameSamples] samples, or fewer for the last frame. */
    fun encode(pcm: ShortArray, count: Int): List<OpusPacket>

    fun finish(): List<OpusPacket>

    fun release()
}
