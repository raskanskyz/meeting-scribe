package app.meetingscribe.phone

import app.meetingscribe.phone.data.SendNetwork
import app.meetingscribe.phone.data.mayUploadAway
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant

/** Intent: MES-51 section 7a: use the away route after two minutes or off Wi-Fi, respecting the mobile-data switch. */
class AwayTimingTest {
    private val stopped = Instant.parse("2026-12-24T08:00:00Z").toEpochMilli()
    private val wifi = SendNetwork(wifi = true, mobile = false)
    private val mobile = SendNetwork(wifi = false, mobile = true)

    @Test fun wifi_waits_for_two_minutes_unless_the_person_asks_to_upload_now() {
        assertFalse(mayUploadAway(wifi, true, false, stopped, stopped + 119_999))
        assertTrue(mayUploadAway(wifi, true, false, stopped, stopped + 120_000))
        assertTrue(mayUploadAway(wifi, true, true, stopped, stopped + 1_000))
    }

    @Test fun mobile_uploads_immediately_only_when_mobile_data_is_allowed() {
        assertTrue(mayUploadAway(mobile, true, false, stopped, stopped + 1_000))
        assertFalse(mayUploadAway(mobile, false, false, stopped, stopped + 120_000))
        assertFalse(mayUploadAway(mobile, false, true, stopped, stopped + 120_000))
        assertFalse(mayUploadAway(SendNetwork(wifi = false, mobile = false), false, true, stopped, stopped + 120_000))
    }
}
