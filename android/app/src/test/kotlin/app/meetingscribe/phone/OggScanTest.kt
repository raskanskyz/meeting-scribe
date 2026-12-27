package app.meetingscribe.phone

import app.meetingscribe.phone.ogg.OggScan
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

/**
 * Intent: "a killed recording stays readable" and "unfinished captures are finalised on next launch" (brief).
 * Fixtures are real files from Android's Ogg muxer on an API 34 emulator: muxer-clean.ogg is a 9.16 s
 * recording of the speech sample, muxer-killed.ogg a recording whose process was killed after about 4 s.
 */
class OggScanTest {
    @get:Rule val tmp = TemporaryFolder()
    private fun fixture(name: String) = File(javaClass.classLoader.getResource(name)!!.toURI())

    @Test fun `a muxer file reads back its page count and length`() {
        val info = OggScan.read(fixture("muxer-clean.ogg"))
        // Two header pages and one per 20 ms packet: 459 packets. Last granule 439,680 less the 104 pre-skip is 9,157 ms.
        assertEquals(461, info.pages)
        assertEquals(104, info.preSkip)
        assertEquals(9_157L, info.durationMs)
    }

    @Test fun `a file from a killed process reads up to the kill`() {
        val info = OggScan.read(fixture("muxer-killed.ogg"))
        assertEquals(162, info.pages)
        assertEquals(3_177L, info.durationMs)
        assertEquals(false, info.endOfStream)
    }

    @Test fun `a file cut mid page ends at the previous page`() {
        val bytes = fixture("muxer-killed.ogg").readBytes()
        val info = OggScan.read(tmp.newFile().apply { writeBytes(bytes.copyOf(bytes.size - 30)) })
        // The last page is 27 + 1 + about 80 bytes; losing 30 tears it, leaving 161 whole pages.
        assertEquals(161, info.pages)
        assertEquals(3_157L, info.durationMs)
    }

    @Test fun `a flipped byte stops the scan at the damaged page`() {
        val bytes = fixture("muxer-clean.ogg").readBytes()
        val at = bytes.size / 2
        bytes[at] = (bytes[at].toInt() xor 0xff).toByte()
        val info = OggScan.read(tmp.newFile().apply { writeBytes(bytes) })
        assertTrue("scan read past the damage: ${info.pages} pages", info.pages in 100..300)
    }
}
