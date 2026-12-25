package app.meetingscribe.phone

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.work.ListenableWorker
import androidx.work.testing.TestListenableWorkerBuilder
import app.meetingscribe.phone.data.State
import app.meetingscribe.phone.link.Pairing
import app.meetingscribe.phone.work.SendWorker
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/** Intent: "Retry on Stop, on joining Wi-Fi and on app open through WorkManager"; a missing Mac keeps the audio waiting (brief, find-mac scenario). */
@RunWith(AndroidJUnit4::class)
class SendWorkerTest {
    private val ctx = Support.context
    private val graph get() = Graph.of(ctx)

    @Before fun setUp() { clean() }
    @After fun tearDown() = clean()
    private fun clean() { graph.repo.list().forEach { graph.repo.delete(it.id) }; graph.pairingStore.clear() }

    @Test fun a_worker_with_no_Mac_in_reach_asks_to_be_retried_and_keeps_the_recording_waiting() {
        val code = "msp1:" + java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(
            org.json.JSONObject().put("v", 1).put("mac", "Nowhere").put("host", "nowhere.invalid").put("addrs", org.json.JSONArray())
                .put("port", 1).put("fp", "ab".repeat(32)).put("token", "t").put("device", "d")
                .put("recipient", kage.crypto.x25519.X25519Identity.new().recipient().encodeToString()).toString().toByteArray(),
        )
        graph.pairingStore.save(Pairing.parse(code)!!)
        val r = graph.repo.create(System.currentTimeMillis())
        graph.repo.audio(r.id).writeBytes(ByteArray(2_000) { 1 })
        graph.repo.finish(r.id, 1_000, emptyList())

        val result = runBlocking { TestListenableWorkerBuilder<SendWorker>(ctx).build().doWork() }

        assertEquals(ListenableWorker.Result.retry(), result)
        assertEquals(State.WAITING, graph.repo.get(r.id)!!.state)
        assertEquals(true, graph.repo.audio(r.id).exists())
    }

    @Test fun a_worker_with_nothing_waiting_succeeds() {
        assertEquals(ListenableWorker.Result.success(), runBlocking { TestListenableWorkerBuilder<SendWorker>(ctx).build().doWork() })
    }
}
