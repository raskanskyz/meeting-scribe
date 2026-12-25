package app.meetingscribe.phone.ogg

import java.io.File
import java.io.RandomAccessFile

/** Facts read back from an Ogg Opus file, used to finish a capture the app never got to close. */
data class OggInfo(val pages: Int, val lastGranule: Long, val preSkip: Int, val endOfStream: Boolean) {
    /** Playable length; the granule clock is 48 kHz and starts [preSkip] samples early. */
    val durationMs: Long get() = ((lastGranule - preSkip).coerceAtLeast(0) * 1000) / 48_000
}

object OggScan {
    /** Walks the pages from the start and stops at the first torn or corrupt one. */
    fun read(file: File): OggInfo {
        var pages = 0
        var granule = 0L
        var preSkip = 0
        var eos = false
        RandomAccessFile(file, "r").use { f ->
            val header = ByteArray(27)
            while (true) {
                val start = f.filePointer
                if (f.read(header) < 27) break
                if (String(header, 0, 4, Charsets.US_ASCII) != "OggS") break
                val nSeg = header[26].toInt() and 0xff
                val lace = ByteArray(nSeg)
                if (nSeg > 0 && f.read(lace) < nSeg) break
                val bodyLen = lace.sumOf { it.toInt() and 0xff }
                if (start + 27 + nSeg + bodyLen > f.length()) break
                val body = ByteArray(bodyLen)
                f.readFully(body)
                val whole = ByteArray(27 + nSeg + bodyLen)
                header.copyInto(whole)
                lace.copyInto(whole, 27)
                body.copyInto(whole, 27 + nSeg)
                val stored = readInt(whole, 22)
                for (i in 22 until 26) whole[i] = 0
                if (Crc.update(0, whole) != stored) break
                if (pages == 0 && body.size >= 12 && String(body, 0, 8, Charsets.US_ASCII) == "OpusHead") {
                    preSkip = (body[10].toInt() and 0xff) or ((body[11].toInt() and 0xff) shl 8)
                }
                val g = readLong(header, 6)
                if (g >= 0) granule = g
                if (header[5].toInt() and 0x04 != 0) eos = true
                pages++
            }
        }
        return OggInfo(pages, granule, preSkip, eos)
    }

    private fun readInt(b: ByteArray, at: Int): Int {
        var v = 0
        for (i in 3 downTo 0) v = (v shl 8) or (b[at + i].toInt() and 0xff)
        return v
    }

    private fun readLong(b: ByteArray, at: Int): Long {
        var v = 0L
        for (i in 7 downTo 0) v = (v shl 8) or (b[at + i].toLong() and 0xff)
        return v
    }
}

/** Ogg's CRC-32: polynomial 0x04c11db7, MSB first, no inversion. */
internal object Crc {
    private val table = IntArray(256) { n ->
        var r = n shl 24
        repeat(8) { r = if (r and Int.MIN_VALUE != 0) (r shl 1) xor 0x04c11db7 else r shl 1 }
        r
    }

    fun update(crc: Int, data: ByteArray): Int {
        var c = crc
        for (byte in data) c = (c shl 8) xor table[((c ushr 24) xor (byte.toInt() and 0xff)) and 0xff]
        return c
    }
}
