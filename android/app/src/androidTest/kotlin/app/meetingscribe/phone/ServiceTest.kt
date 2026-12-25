package app.meetingscribe.phone

import android.Manifest
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.rule.GrantPermissionRule
import app.meetingscribe.phone.audio.PcmSource
import app.meetingscribe.phone.audio.WavPcmSource
import app.meetingscribe.phone.data.State
import app.meetingscribe.phone.service.RecorderService
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** Intent: microphone foreground service with a partial wake lock and a notification showing time and Stop (brief). */
@RunWith(AndroidJUnit4::class)
class ServiceTest {
    @get:Rule val grant: GrantPermissionRule = GrantPermissionRule.grant(Manifest.permission.RECORD_AUDIO, Manifest.permission.POST_NOTIFICATIONS)
    private val ctx = Support.context
    private val graph get() = Graph.of(ctx)

    private class Paced(private val inner: PcmSource) : PcmSource by inner {
        override fun read(buffer: ShortArray): Int = inner.read(buffer).also { if (it > 0) Thread.sleep(20) }
    }

    @Before fun setUp() {
        graph.repo.list().forEach { graph.repo.delete(it.id) }
        val wav = Support.speechWav()
        RecorderService.sourceFactory = { Paced(WavPcmSource(wav)) }
    }

    @After fun tearDown() = graph.repo.list().forEach { graph.repo.delete(it.id) }

    @Test fun record_runs_as_a_microphone_foreground_service_with_a_wake_lock_and_stops_from_its_notification() {
        graph.nextTitle = "Standup"
        RecorderService.start(ctx)
        val t0 = System.currentTimeMillis()
        while (RecorderService.status.value.recordingId == null && System.currentTimeMillis() - t0 < 5_000) Thread.sleep(50)
        assertTrue("service never started", RecorderService.status.value.recordingId != null)
        Thread.sleep(1_500)

        val services = Support.shell("dumpsys activity services app.meetingscribe.phone")
        assertTrue(services, services.contains("isForeground=true") && services.contains("types=00000080"))
        val power = Support.shell("dumpsys power")
        assertTrue("no partial wake lock held", power.lines().any { it.contains("PARTIAL_WAKE_LOCK") && it.contains("meetingscribe:recording") })
        val notes = Support.shell("dumpsys notification --noredact")
        val mine = notes.substringAfter("pkg=app.meetingscribe.phone", "")
        assertTrue("no ongoing notification", mine.isNotEmpty())
        assertTrue("notification has no Stop action", mine.contains("Stop"))
        assertTrue("notification has no running clock: ${mine.take(2500)}", mine.contains("android.showChronometer=Boolean (true)"))

        // Press Stop in the posted notification, the way a person does from the shade.
        val posted = ctx.getSystemService(android.app.NotificationManager::class.java).activeNotifications
            .single { it.packageName == ctx.packageName && it.notification.actions?.any { a -> a.title == "Stop" } == true }
        posted.notification.actions.single { it.title == "Stop" }.actionIntent.send()
        val t1 = System.currentTimeMillis()
        while (RecorderService.status.value.recordingId != null && System.currentTimeMillis() - t1 < 10_000) Thread.sleep(50)
        val r = graph.repo.list().single()
        assertEquals(State.WAITING, r.state)
        assertEquals("a title typed before Record goes on the recording", "Standup", r.title)
        assertTrue("recorded ${r.durationMs} ms", r.durationMs in 1_000..5_000)
        assertTrue(Support.shell("dumpsys power").lines().none { it.contains("meetingscribe:recording") && it.contains("PARTIAL_WAKE_LOCK") })
        val decoded = Support.decode(graph.repo.audio(r.id))
        assertTrue(decoded.rms > 300)
    }
}
