package app.meetingscribe.phone.audio

import java.io.File
import java.io.RandomAccessFile

/** Where the recorder gets 16-bit mono samples; the real one is the microphone, tests give it a WAV. */
interface PcmSource {
    val sampleRate: Int

    /** True while a call or another app has taken the microphone; the samples are then silence. */
    val silenced: Boolean

    fun start()

    /** Fills [buffer] and returns the sample count, [END] when a finite source is exhausted, or [ERROR]. */
    fun read(buffer: ShortArray): Int

    fun stop()

    companion object {
        const val END = -1
        const val ERROR = -2
    }
}

/** Plays a 16-bit mono PCM WAV file as if it were the microphone. */
class WavPcmSource(file: File, private val silencedAtSample: (Long) -> Boolean = { false }) : PcmSource {
    private val data: ShortArray
    override val sampleRate: Int
    private var position = 0

    init {
        RandomAccessFile(file, "r").use { f ->
            val bytes = ByteArray(f.length().toInt())
            f.readFully(bytes)
            require(String(bytes, 0, 4, Charsets.US_ASCII) == "RIFF") { "not a WAV file" }
            var at = 12
            var rate = 0
            var pcmStart = -1
            var pcmLen = 0
            while (at + 8 <= bytes.size) {
                val id = String(bytes, at, 4, Charsets.US_ASCII)
                val len = le32(bytes, at + 4)
                if (id == "fmt ") {
                    require(le16(bytes, at + 8) == 1 && le16(bytes, at + 10) == 1 && le16(bytes, at + 22) == 16) {
                        "only 16-bit mono PCM is supported"
                    }
                    rate = le32(bytes, at + 12)
                } else if (id == "data") {
                    pcmStart = at + 8
                    pcmLen = minOf(len, bytes.size - pcmStart)
                    break
                }
                at += 8 + len + (len and 1)
            }
            require(rate > 0 && pcmStart >= 0) { "WAV has no fmt or data chunk" }
            sampleRate = rate
            data = ShortArray(pcmLen / 2) { i -> le16(bytes, pcmStart + 2 * i).toShort() }
        }
    }

    // Decided per frame, at the frame's first sample, as the microphone callback would.
    @Volatile override var silenced = false
        private set
    override fun start() {}
    override fun stop() {}

    override fun read(buffer: ShortArray): Int {
        if (position >= data.size) return PcmSource.END
        val n = minOf(buffer.size, data.size - position)
        silenced = silencedAtSample(position.toLong())
        for (i in 0 until n) buffer[i] = if (silenced) 0 else data[position + i]
        position += n
        return n
    }

    private fun le16(b: ByteArray, at: Int) = (b[at].toInt() and 0xff) or ((b[at + 1].toInt() and 0xff) shl 8)
    private fun le32(b: ByteArray, at: Int) = le16(b, at) or (le16(b, at + 2) shl 16)
}
