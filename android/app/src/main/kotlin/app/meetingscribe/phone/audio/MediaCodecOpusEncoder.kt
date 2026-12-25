package app.meetingscribe.phone.audio

import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import java.nio.ByteBuffer
import java.nio.ByteOrder

/** Opus 32 kbps mono through the platform's MediaCodec encoder (Android 10 and later). */
class MediaCodecOpusEncoder(private val sampleRate: Int = 16_000, private val bitRate: Int = 32_000) : PacketEncoder {
    override val frameSamples = sampleRate / 50
    override var outputFormat: MediaFormat? = null
        private set

    private lateinit var codec: MediaCodec
    private var presentationUs = 0L
    private var packetCount = 0L
    private val info = MediaCodec.BufferInfo()

    override fun start() {
        val format = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_OPUS, sampleRate, 1).apply {
            setInteger(MediaFormat.KEY_BIT_RATE, bitRate)
            setInteger(MediaFormat.KEY_PCM_ENCODING, android.media.AudioFormat.ENCODING_PCM_16BIT)
            setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, frameSamples * 2)
        }
        codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_OPUS)
        codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
        codec.start()
    }

    override fun encode(pcm: ShortArray, count: Int): List<OpusPacket> {
        val out = ArrayList<OpusPacket>()
        queueInput(pcm, count, endOfStream = false, out)
        drain(out)
        return out
    }

    override fun finish(): List<OpusPacket> {
        val out = ArrayList<OpusPacket>()
        queueInput(ShortArray(0), 0, endOfStream = true, out)
        var done = false
        while (!done) done = drain(out, waitUs = 50_000)
        return out
    }

    override fun release() {
        runCatching { codec.stop() }
        runCatching { codec.release() }
    }

    private fun queueInput(pcm: ShortArray, count: Int, endOfStream: Boolean, sink: MutableList<OpusPacket>) {
        while (true) {
            val index = codec.dequeueInputBuffer(10_000)
            if (index >= 0) {
                val buf = codec.getInputBuffer(index)!!
                buf.clear()
                buf.order(ByteOrder.LITTLE_ENDIAN)
                for (i in 0 until count) buf.putShort(pcm[i])
                val flags = if (endOfStream) MediaCodec.BUFFER_FLAG_END_OF_STREAM else 0
                codec.queueInputBuffer(index, 0, count * 2, presentationUs, flags)
                presentationUs += count * 1_000_000L / sampleRate
                return
            }
            // Input is full: the encoder needs its output taken first.
            drain(sink)
        }
    }

    /** Returns true once the end-of-stream buffer has come out. */
    private fun drain(out: MutableList<OpusPacket>, waitUs: Long = 0): Boolean {
        while (true) {
            val index = codec.dequeueOutputBuffer(info, waitUs)
            when {
                index == MediaCodec.INFO_TRY_AGAIN_LATER -> return false
                index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> outputFormat = codec.outputFormat
                index >= 0 -> {
                    val buf: ByteBuffer = codec.getOutputBuffer(index)!!
                    val isConfig = info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG != 0
                    if (!isConfig && info.size > 0) {
                        val bytes = ByteArray(info.size)
                        buf.position(info.offset)
                        buf.get(bytes)
                        // Counted, not copied from the codec, so timestamps stay strictly 20 ms apart whatever the input pacing.
                        out.add(OpusPacket(bytes, packetCount++ * 20_000L))
                    }
                    codec.releaseOutputBuffer(index, false)
                    if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) return true
                }
            }
        }
    }
}
