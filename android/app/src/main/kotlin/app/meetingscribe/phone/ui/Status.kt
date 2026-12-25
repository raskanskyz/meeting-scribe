package app.meetingscribe.phone.ui

import app.meetingscribe.phone.data.Recording
import app.meetingscribe.phone.data.State
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/** The one status line a recording shows. */
fun statusLine(r: Recording, paired: Boolean): String = when (r.state) {
    State.RECORDING -> "Recording"
    State.WAITING -> if (paired) "Waiting for your Mac" else "Waiting for your Mac (pair this phone first)"
    State.SENDING -> "Sending to your Mac"
    State.INGESTED -> "On your Mac"
    State.REJECTED -> "Your Mac did not take it: ${r.rejectedReason ?: "no reason given"}"
}

fun formatClock(ms: Long): String {
    val s = ms / 1000
    return if (s >= 3600) String.format(Locale.US, "%d:%02d:%02d", s / 3600, s / 60 % 60, s % 60)
    else String.format(Locale.US, "%d:%02d", s / 60, s % 60)
}

fun formatStart(ms: Long): String =
    DateTimeFormatter.ofPattern("EEE d MMM, HH:mm", Locale.getDefault()).withZone(ZoneId.systemDefault()).format(Instant.ofEpochMilli(ms))
