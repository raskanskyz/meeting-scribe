package app.meetingscribe.phone

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.meetingscribe.phone.data.State
import app.meetingscribe.phone.link.Pairing
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** Intent: screens Record, Recordings, Pair; one status line per recording; reason shown on rejected; pairing by one code (brief). */
@RunWith(AndroidJUnit4::class)
class ScreensTest {
    @get:Rule val rule = createAndroidComposeRule<MainActivity>()
    private val graph get() = Graph.of(Support.context)

    @Before fun setUp() { graph.repo.list().forEach { graph.repo.delete(it.id) }; graph.pairingStore.clear() }
    @After fun tearDown() { graph.repo.list().forEach { graph.repo.delete(it.id) }; graph.pairingStore.clear() }

    private fun seed(state: State, at: Long, reason: String? = null, audio: Boolean = true): String {
        val r = graph.repo.create(at)
        if (audio) graph.repo.audio(r.id).writeBytes(byteArrayOf(1))
        graph.repo.update(r.id) { it.copy(state = state, durationMs = 65_000, rejectedReason = reason) }
        return r.id
    }

    private val code = Pairing("Eran's Mac", "m.local", listOf("10.0.2.2"), 4433, "ab".repeat(32), "tok", "phone-1", kage.crypto.x25519.X25519Identity.new().recipient().encodeToString()).encode()

    @Test fun each_state_shows_its_one_status_line() {
        graph.pairingStore.save(Pairing.parse(code)!!)
        val waiting = seed(State.WAITING, 1_800_000_003_000)
        val sending = seed(State.SENDING, 1_800_000_002_000)
        val ingested = seed(State.INGESTED, 1_800_000_001_000, audio = false)
        val rejected = seed(State.REJECTED, 1_800_000_000_000, reason = "Audio could not be read")
        graph.refresh()
        rule.onNodeWithTag("tab-Recordings").performClick()
        rule.onNodeWithTag("status-$waiting").assertTextEquals("Waiting for your Mac")
        rule.onNodeWithTag("status-$sending").assertTextEquals("Sending to your Mac")
        rule.onNodeWithTag("status-$ingested").assertTextEquals("On your Mac")
        rule.onNodeWithTag("status-$rejected").assertTextEquals("Your Mac did not take it: Audio could not be read")
        // Rejected keeps its audio, so it can still be shared; an ingested one has none.
        rule.onNodeWithTag("share-$rejected").assertIsDisplayed()
        rule.onNodeWithTag("share-$ingested").assertDoesNotExist()
    }

    @Test fun a_title_typed_before_recording_is_kept_for_the_next_recording() {
        rule.onNodeWithTag("title").performTextInput("Launch plan sync")
        assertEquals("Launch plan sync", graph.nextTitle)
        rule.activityRule.scenario.recreate()
        rule.onNodeWithTag("title").assertTextContains("Launch plan sync")
        graph.nextTitle = ""
    }

    @Test fun pasting_the_code_pairs_and_unpair_forgets_it() {
        rule.onNodeWithTag("tab-Pair").performClick()
        rule.onNodeWithTag("paste").performTextInput(code)
        rule.onNodeWithTag("pair-pasted").performClick()
        rule.waitForIdle()
        rule.onNodeWithTag("tab-Pair").performClick()
        rule.onNodeWithTag("paired-name").assertTextEquals("Paired with Eran's Mac")
        rule.onNodeWithTag("unpair").performClick()
        rule.onNodeWithTag("scan").assertIsDisplayed()
        assert(graph.pairingStore.load() == null)
    }

    @Test fun a_wrong_code_is_explained_not_stored() {
        rule.onNodeWithTag("tab-Pair").performClick()
        rule.onNodeWithTag("paste").performTextInput("hello")
        rule.onNodeWithTag("pair-pasted").performClick()
        rule.onNodeWithTag("pair-error").assertIsDisplayed()
        assert(graph.pairingStore.load() == null)
    }

    @Test fun the_record_screen_offers_record() {
        rule.onNodeWithTag("record").assertIsDisplayed()
        rule.onNodeWithText("Meeting Scribe").assertIsDisplayed()
    }
}
