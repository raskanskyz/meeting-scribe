package app.meetingscribe.phone.audio

import app.meetingscribe.phone.data.Gap

/** Where encoded packets go; the Ogg file in production. */
interface PacketSink {
    fun write(packet: OpusPacket)
    fun close()
}

/**
 * Reads [source] in 20 ms frames, encodes them and hands packets to [sink] until [shouldStop].
 * While the source is silenced or failing the timeline keeps running with silence and the
 * interval is returned as a gap, so the transcript never shifts against the wall clock.
 */
class CaptureRecorder(
    private val source: PcmSource,
    private val encoder: PacketEncoder,
    private val sink: PacketSink,
    private val nowMs: () -> Long = System::currentTimeMillis,
    private val sleep: (Long) -> Unit = Thread::sleep,
) {
    @Volatile
    var recordedMs = 0L
        private set

    /** Blocks until [shouldStop] is true (or a finite source ends) and returns the gaps seen. */
    fun run(shouldStop: () -> Boolean): List<Gap> {
        val gaps = ArrayList<Gap>()
        val frame = ShortArray(encoder.frameSamples)
        var samples = 0L
        var gapStart = -1L
        var gapReason = ""
        var failureSince = -1L

        fun ms(n: Long) = n * 1000 / source.sampleRate
        fun openGap(reason: String) {
            if (gapStart < 0) { gapStart = ms(samples); gapReason = reason }
        }
        fun closeGap() {
            if (gapStart >= 0) {
                val end = ms(samples)
                if (end > gapStart) gaps.add(Gap(gapStart, end - gapStart, gapReason))
                gapStart = -1
            }
        }
        fun emit(packets: List<OpusPacket>) = packets.forEach(sink::write)

        encoder.start()
        source.start()
        try {
            while (!shouldStop()) {
                val n = source.read(frame)
                when {
                    n == PcmSource.END -> break
                    n == PcmSource.ERROR || n == 0 -> {
                        // The microphone stopped delivering: keep the timeline with silence and retry.
                        val t = nowMs()
                        if (failureSince < 0) failureSince = t
                        openGap("Microphone lost")
                        sleep(20)
                        java.util.Arrays.fill(frame, 0)
                        emit(encoder.encode(frame, frame.size))
                        samples += frame.size
                        recordedMs = ms(samples)
                        if (t - failureSince > 1_000) {
                            runCatching { source.stop(); source.start() }
                            failureSince = t
                        }
                    }
                    else -> {
                        failureSince = -1
                        if (source.silenced) openGap("Microphone in use elsewhere") else closeGap()
                        emit(encoder.encode(frame, n))
                        samples += n
                        recordedMs = ms(samples)
                    }
                }
            }
            closeGap()
            emit(encoder.finish())
        } finally {
            runCatching { source.stop() }
            encoder.release()
            sink.close()
        }
        return gaps
    }
}
