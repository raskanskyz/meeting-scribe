package app.meetingscribe.phone

import android.Manifest
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.rule.GrantPermissionRule
import app.meetingscribe.phone.audio.PcmSource
import app.meetingscribe.phone.audio.WavPcmSource
import app.meetingscribe.phone.data.State
import app.meetingscribe.phone.service.RecorderService
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.concurrent.CountDownLatch

/** Intent: MES-51 section 7a: record on the phone, upload while its Mac is unreachable, and retain audio until the Mac acknowledges. */
@RunWith(AndroidJUnit4::class)
class AwayJourneyTest {
    @get:Rule val grant: GrantPermissionRule = GrantPermissionRule.grant(Manifest.permission.RECORD_AUDIO, Manifest.permission.POST_NOTIFICATIONS)
    @get:Rule val rule = createAndroidComposeRule<MainActivity>()
    private val graph get() = Graph.of(Support.context)
    private val release = CountDownLatch(1)
    private val enough = CountDownLatch(1)
    private val originalSource = RecorderService.sourceFactory

    private inner class Gated(private val inner: PcmSource) : PcmSource by inner {
        private var samples = 0
        override fun read(buffer: ShortArray): Int {
            if (samples >= 96_000) {
                enough.countDown()
                release.await()
                return PcmSource.END
            }
            return inner.read(buffer).also { if (it > 0) samples += it }
        }
    }

    @After fun cleanup() {
        release.countDown()
        RecorderService.sourceFactory = originalSource
    }

    @Test fun direct_transfer_remains_primary_when_the_mac_is_reachable() {
        val config = File(Support.context.filesDir, "away-journey.json")
        assumeTrue("the disposable Mac harness must supply away-journey.json", config.isFile)
        val pairingText = JSONObject(config.readText()).getString("pairing")
        graph.repo.list().forEach { graph.repo.delete(it.id) }
        graph.pairingStore.clear()
        RecorderService.sourceFactory = { Gated(WavPcmSource(Support.speechWav())) }

        rule.onNodeWithTag("tab-Pair").performClick()
        rule.onNodeWithTag("paste").performTextInput(pairingText)
        rule.onNodeWithTag("pair-pasted").performClick()
        rule.waitUntil(30_000) { graph.pairingStore.awayRoute != null }
        rule.onNodeWithTag("record").performClick()
        rule.waitUntil(30_000) { enough.count == 0L }
        rule.onNodeWithTag("stop").performClick()
        release.countDown()
        rule.waitUntil(60_000) { graph.repo.list().singleOrNull()?.state == State.INGESTED }
        val capture = graph.repo.list().single()
        assertEquals(State.INGESTED, capture.state)
        assertFalse(graph.repo.audio(capture.id).exists())
    }

    @Test fun a_phone_recording_reaches_the_mac_through_the_away_inbox() {
        val config = File(Support.context.filesDir, "away-journey.json")
        assumeTrue("the disposable local S3 and Mac harness must supply away-journey.json", config.isFile)
        val pairingText = JSONObject(config.readText()).getString("pairing")
        graph.repo.list().forEach { graph.repo.delete(it.id) }
        graph.pairingStore.clear()
        RecorderService.sourceFactory = { Gated(WavPcmSource(Support.speechWav())) }

        rule.onNodeWithTag("tab-Pair").performClick()
        rule.onNodeWithTag("paste").performTextInput(pairingText)
        rule.onNodeWithTag("pair-pasted").performClick()
        rule.waitUntil(30_000) { graph.pairingStore.awayRoute != null }
        val route = graph.pairingStore.awayRoute!!
        val pairing = graph.pairingStore.load()!!
        graph.pairingStore.save(pairing.copy(host = "nowhere.invalid", addresses = listOf("127.0.0.1"), port = 1))
        graph.pairingStore.awayRoute = route

        rule.onNodeWithTag("record").performClick()
        rule.waitUntil(30_000) { enough.count == 0L }
        rule.onNodeWithTag("stop").performClick()
        release.countDown()
        rule.waitUntil(30_000) { graph.repo.list().singleOrNull()?.state == State.WAITING }
        val capture = graph.repo.list().single()
        assertTrue(graph.repo.audio(capture.id).isFile)
        rule.onNodeWithTag("tab-Recordings").performClick()
        rule.onNodeWithTag("upload-now-${capture.id}").performClick()
        rule.waitUntil(150_000) { graph.repo.get(capture.id)?.state == State.INGESTED }
        assertEquals(State.INGESTED, graph.repo.get(capture.id)?.state)
        assertFalse(graph.repo.audio(capture.id).exists())
        File(Support.context.filesDir, "away-journey-result.json").writeText(JSONObject().put("captureId", capture.id).put("deviceId", pairing.deviceId).toString())
    }
}
