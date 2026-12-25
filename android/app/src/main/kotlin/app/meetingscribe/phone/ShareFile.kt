package app.meetingscribe.phone

import android.content.Context
import android.content.Intent
import androidx.core.content.FileProvider
import app.meetingscribe.phone.data.Recording
import java.io.File
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter

/**
 * Shares the audio as MeetingScribe_<start>.ogg through the share sheet; the Mac imports
 * files with that name from its Downloads folder. The file is shared unencrypted on purpose:
 * the person chose where it goes.
 */
object ShareFile {
    fun fileName(r: Recording): String =
        "MeetingScribe_" + DateTimeFormatter.ofPattern("yyyyMMdd'T'HHmmss'Z'").withZone(ZoneOffset.UTC).format(Instant.ofEpochMilli(r.startedAtMs)) + ".ogg"

    fun intent(context: Context, r: Recording, audio: File): Intent {
        val dir = File(context.cacheDir, "share").apply { mkdirs(); listFiles()?.forEach { it.delete() } }
        val copy = File(dir, fileName(r))
        audio.copyTo(copy, overwrite = true)
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.share", copy)
        val send = Intent(Intent.ACTION_SEND).setType("audio/ogg").putExtra(Intent.EXTRA_STREAM, uri)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        return Intent.createChooser(send, "Share recording").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
}
