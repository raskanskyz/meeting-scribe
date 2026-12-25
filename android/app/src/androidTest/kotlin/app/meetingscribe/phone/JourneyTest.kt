package app.meetingscribe.phone

import android.Manifest
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.rule.GrantPermissionRule
import app.meetingscribe.phone.audio.PcmSource
import app.meetingscribe.phone.audio.WavPcmSource
import app.meetingscribe.phone.data.State
import app.meetingscribe.phone.service.RecorderService
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Intent: pair by one scan, record, Stop, and the capture reaches the Mac over HTTPS (brief).
 * Needs a listener on the host: `node android/tools/phone-link-stub.mjs`, whose code is passed with
 * `-e pairing msp1:...`; the emulator reaches the host at 10.0.2.2.
 */
@RunWith(AndroidJUnit4::class)
class JourneyTest {
    @get:Rule val grant: GrantPermissionRule = GrantPermissionRule.grant(Manifest.permission.RECORD_AUDIO, Manifest.permission.POST_NOTIFICATIONS)
    @get:Rule val rule = createAndroidComposeRule<MainActivity>()
    private val graph get() = Graph.of(Support.context)

    private class Paced(private val inner: PcmSource) : PcmSource by inner {
        override fun read(buffer: ShortArray): Int = inner.read(buffer).also { if (it > 0) Thread.sleep(20) }
    }

    @Test fun record_stop_and_the_capture_is_on_the_mac() {
        val code = InstrumentationRegistry.getArguments().getString("pairing")
        assumeTrue("pass -e pairing <msp1 code> with a running phone-link stub", code != null)
        graph.repo.list().forEach { graph.repo.delete(it.id) }
        graph.pairingStore.clear()
        val wav = Support.speechWav()
        RecorderService.sourceFactory = { Paced(WavPcmSource(wav)) }

        rule.onNodeWithTag("tab-Pair").performClick()
        rule.onNodeWithTag("paste").performTextInput(code!!)
        rule.onNodeWithTag("pair-pasted").performClick()
        rule.waitForIdle()

        rule.onNodeWithTag("record").performClick()
        rule.waitUntil(10_000) { RecorderService.status.value.recordingId != null }
        Thread.sleep(6_000)
        rule.onNodeWithTag("stop").performClick()

        val deadline = System.currentTimeMillis() + 60_000
        var state = State.RECORDING
        while (System.currentTimeMillis() < deadline) {
            state = graph.repo.list().firstOrNull()?.state ?: State.RECORDING
            if (state == State.INGESTED || state == State.REJECTED) break
            Thread.sleep(500)
        }
        assertEquals(State.INGESTED, state)
        val r = graph.repo.list().single()
        assertTrue("phone kept audio after ingested", !graph.repo.audio(r.id).exists())
        assertTrue("duration ${r.durationMs}", r.durationMs in 4_000..9_500)
    }
}
