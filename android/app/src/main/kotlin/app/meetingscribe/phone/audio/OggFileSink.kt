package app.meetingscribe.phone.audio

import android.media.MediaCodec
import android.media.MediaMuxer
import java.io.File

/**
 * Writes packets to [file] with the platform's Ogg muxer. Its pages reach the file as they are
 * produced, so a killed process leaves a file that decodes up to the kill (checked on an emulator
 * and recorded in android/README.md); [close] ends the stream properly.
 */
class OggFileSink(private val file: File, private val encoder: PacketEncoder) : PacketSink {
    private var muxer: MediaMuxer? = null
    private var track = -1
    private val info = MediaCodec.BufferInfo()

    override fun write(packet: OpusPacket) {
        if (muxer == null) {
            val m = MediaMuxer(file.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_OGG)
            track = m.addTrack(checkNotNull(encoder.outputFormat) { "Opus format missing at first packet" })
            m.start()
            muxer = m
        }
        info.set(0, packet.data.size, packet.ptsUs, packet.flags)
        muxer!!.writeSampleData(track, java.nio.ByteBuffer.wrap(packet.data), info)
    }

    override fun close() {
        val m = muxer ?: return
        try { m.stop() } finally { m.release(); muxer = null }
    }
}
