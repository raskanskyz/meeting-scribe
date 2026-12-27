package app.meetingscribe.phone.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import app.meetingscribe.phone.Graph
import app.meetingscribe.phone.ShareFile
import app.meetingscribe.phone.data.Recording
import app.meetingscribe.phone.data.State
import app.meetingscribe.phone.work.SendScheduler
import app.meetingscribe.phone.work.UploadNowService
import kotlinx.coroutines.delay

@Composable
fun RecordingsScreen(graph: Graph) {
    val paper = LocalPaper.current
    val recordings by graph.recordings.collectAsState()
    LaunchedEffect(Unit) { while (true) { graph.refresh(); delay(2_000) } }
    val paired by graph.paired.collectAsState()

    if (recordings.isEmpty()) {
        Column(Modifier.fillMaxSize().padding(24.dp), verticalArrangement = Arrangement.Center) {
            Text("No recordings yet", style = MaterialTheme.typography.titleMedium)
            Text("Press Record on the first tab.", color = paper.dim, style = MaterialTheme.typography.bodyMedium)
        }
        return
    }
    LazyColumn(Modifier.fillMaxSize().padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item { Text("Recordings", style = MaterialTheme.typography.headlineMedium, modifier = Modifier.padding(top = 24.dp)) }
        items(recordings, key = { it.id }) { r -> RecordingRow(graph, r, paired) }
    }
}

@Composable
private fun RecordingRow(graph: Graph, r: Recording, paired: Boolean) {
    val paper = LocalPaper.current
    val context = LocalContext.current
    var uploadError by remember { mutableStateOf(false) }
    Column(
        Modifier.fillMaxWidth().testTag("row-${r.id}")
            .then(Modifier.padding(0.dp)),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Text(formatStart(r.startedAtMs) + "  ·  " + formatClock(r.durationMs), style = MaterialTheme.typography.titleMedium)
        Text(statusLine(r, paired), color = if (r.state == State.INGESTED) paper.ok else if (r.state == State.REJECTED) paper.accent else paper.dim,
            style = MaterialTheme.typography.bodyMedium, modifier = Modifier.testTag("status-${r.id}"))
        if (r.gaps.isNotEmpty()) {
            Text("Silenced ${r.gaps.size}x: " + r.gaps.joinToString { "${formatClock(it.atMs)} (${it.lengthMs / 1000}s)" },
                style = MaterialTheme.typography.labelMedium)
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            val audio = graph.repo.audio(r.id)
            if (audio.isFile && r.state != State.RECORDING) {
                OutlinedButton(
                    onClick = { context.startActivity(ShareFile.intent(context, r, audio)) },
                    shape = RoundedCornerShape(5.dp), border = BorderStroke(1.dp, paper.line),
                    modifier = Modifier.testTag("share-${r.id}"),
                ) { Text("Share file") }
            }
            if (r.state == State.WAITING) {
                TextButton(onClick = { SendScheduler.enqueue(context) }) { Text("Try again") }
                if (graph.pairingStore.awayRoute != null) {
                    TextButton(onClick = { uploadError = !UploadNowService.enqueue(context, r.id) }, modifier = Modifier.testTag("upload-now-${r.id}")) { Text("Upload now") }
                }
            }
            if (r.state == State.INGESTED || r.state == State.REJECTED) {
                TextButton(onClick = { graph.repo.delete(r.id); graph.refresh() }, modifier = Modifier.testTag("delete-${r.id}").offset(x = (-12).dp)) { Text("Remove") }
            }
        }
        if (uploadError) Text("Android could not start the upload. Try again.", color = paper.accent, style = MaterialTheme.typography.bodyMedium)
    }
}
