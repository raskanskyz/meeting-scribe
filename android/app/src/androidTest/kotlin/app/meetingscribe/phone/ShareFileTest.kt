package app.meetingscribe.phone

import android.content.Intent
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.meetingscribe.phone.data.Recording
import app.meetingscribe.phone.data.State
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith

/** Intent: Share file sends MeetingScribe_<start>.ogg through the share sheet so the Mac's Downloads pickup imports it (brief). */
@RunWith(AndroidJUnit4::class)
class ShareFileTest {
    @Test fun share_intent_carries_a_MeetingScribe_ogg_named_audio_file() {
        val ctx = Support.context
        // 2026-12-25 08:48:00 UTC
        val r = Recording("id", 1_798_188_480_000, State.WAITING, 9_000)
        val audio = java.io.File(ctx.cacheDir, "to-share.ogg").apply { writeBytes(byteArrayOf(1, 2, 3, 4)) }
        val chooser = ShareFile.intent(ctx, r, audio)
        val send = chooser.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)!!
        assertEquals("audio/ogg", send.type)
        val uri = send.getParcelableExtra(Intent.EXTRA_STREAM, android.net.Uri::class.java)!!
        assertEquals("MeetingScribe_20261225T084800Z.ogg", uri.lastPathSegment)
        assertArrayEquals(byteArrayOf(1, 2, 3, 4), ctx.contentResolver.openInputStream(uri)!!.readBytes())
    }
}
