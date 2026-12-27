package app.meetingscribe.phone.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import app.meetingscribe.phone.Graph
import app.meetingscribe.phone.service.RecorderService
import kotlinx.coroutines.delay

@Composable
fun RecordScreen(graph: Graph, onRecord: () -> Unit, onStop: () -> Unit) {
    val paper = LocalPaper.current
    val status by RecorderService.status.collectAsState()
    val recordings by graph.recordings.collectAsState()
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(status.recordingId) { while (true) { now = System.currentTimeMillis(); delay(500) } }
    val recording = status.recordingId != null
    // Seeded from what will be sent, so the field still shows it after the activity is re-created.
    var title by remember { mutableStateOf(status.recordingId?.let { graph.repo.get(it)?.title } ?: graph.nextTitle) }
    var wasRecording by remember { mutableStateOf(recording) }
    // A finished recording's title does not carry over to the next one.
    LaunchedEffect(recording) { if (wasRecording && !recording) title = ""; wasRecording = recording }
    val paired by graph.paired.collectAsState()
    val last = recordings.firstOrNull { it.id != status.recordingId }

    Column(
        Modifier.fillMaxSize().padding(24.dp), verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text("Meeting Scribe", style = MaterialTheme.typography.headlineMedium)
        Spacer(Modifier.height(8.dp))
        Text(
            if (recording) "Recording" else if (paired) "Ready. It keeps recording with the screen off." else "Pair this phone with your Mac to send recordings.",
            style = MaterialTheme.typography.bodyMedium, color = paper.dim,
        )
        Spacer(Modifier.height(32.dp))
        Text(
            formatClock(if (recording) now - status.startedAtMs else 0),
            style = MaterialTheme.typography.headlineMedium.copy(fontFeatureSettings = "tnum"),
            modifier = Modifier.testTag("timer"),
        )
        Spacer(Modifier.height(24.dp))
        OutlinedTextField(
            value = title, singleLine = true, label = { Text("Title (optional)") },
            onValueChange = {
                title = it.take(MAX_TITLE)
                val id = status.recordingId
                if (id != null) graph.setTitle(id, title) else graph.nextTitle = title
            },
            modifier = Modifier.testTag("title").fillMaxWidth(0.8f),
        )
        Spacer(Modifier.height(24.dp))
        if (recording) {
            Button(
                onClick = onStop, modifier = Modifier.testTag("stop"),
                colors = ButtonDefaults.buttonColors(containerColor = paper.text, contentColor = paper.bg),
                shape = RoundedCornerShape(5.dp),
            ) { Text("Stop", color = paper.bg) }
        } else {
            Button(
                onClick = onRecord, modifier = Modifier.testTag("record"),
                colors = ButtonDefaults.buttonColors(containerColor = paper.accent, contentColor = paper.onAccent),
                shape = RoundedCornerShape(5.dp),
            ) {
                androidx.compose.foundation.layout.Box(Modifier.size(10.dp).background(paper.onAccent, CircleShape))
                Spacer(Modifier.size(8.dp))
                Text("Record", color = paper.onAccent)
            }
        }
        if (last != null && !recording) {
            Spacer(Modifier.height(32.dp))
            Text(formatStart(last.startedAtMs) + "  ·  " + formatClock(last.durationMs), style = MaterialTheme.typography.labelMedium)
            Spacer(Modifier.height(6.dp))
            Text(statusLine(last, paired), style = MaterialTheme.typography.bodyMedium, color = paper.dim, modifier = Modifier.testTag("last-status"))
        }
    }
}

/** The Mac keeps at most 200 characters of a title. */
private const val MAX_TITLE = 200
