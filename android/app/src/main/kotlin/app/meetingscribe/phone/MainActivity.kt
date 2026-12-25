package app.meetingscribe.phone

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import app.meetingscribe.phone.service.RecorderService
import app.meetingscribe.phone.ui.PairScreen
import app.meetingscribe.phone.ui.PaperTheme
import app.meetingscribe.phone.ui.RecordScreen
import app.meetingscribe.phone.ui.RecordingsScreen
import app.meetingscribe.phone.work.SendScheduler

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val graph = Graph.of(this)
        graph.repo.finaliseUnfinished(RecorderService.activeId)
        graph.refresh()
        SendScheduler.enqueue(this)

        setContent {
            PaperTheme {
                var tab by rememberSaveable { mutableIntStateOf(0) }
                val needMic = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
                    if (granted) startRecording()
                }
                val needNotify = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { _ ->
                    // Recording works without the notification permission, but the Stop button then is not visible.
                    needMic.launch(Manifest.permission.RECORD_AUDIO)
                }
                val onRecord = {
                    if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED && Build.VERSION.SDK_INT >= 33) {
                        needNotify.launch(Manifest.permission.POST_NOTIFICATIONS)
                    } else if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                        needMic.launch(Manifest.permission.RECORD_AUDIO)
                    } else {
                        startRecording()
                    }
                }
                Scaffold(
                    containerColor = app.meetingscribe.phone.ui.LocalPaper.current.bg,
                    bottomBar = {
                        NavigationBar(containerColor = app.meetingscribe.phone.ui.LocalPaper.current.panel) {
                            listOf("Record", "Recordings", "Pair").forEachIndexed { i, label ->
                                NavigationBarItem(
                                    selected = tab == i, onClick = { tab = i },
                                    icon = {}, alwaysShowLabel = true,
                                    label = { Text(label) },
                                    modifier = Modifier.testTag("tab-$label"),
                                    colors = NavigationBarItemDefaults.colors(indicatorColor = app.meetingscribe.phone.ui.LocalPaper.current.line),
                                )
                            }
                        }
                    },
                ) { padding ->
                    Box(Modifier.fillMaxSize().padding(padding)) {
                        when (tab) {
                            0 -> RecordScreen(graph, onRecord = { onRecord() }, onStop = { RecorderService.stop(this@MainActivity) })
                            1 -> RecordingsScreen(graph)
                            else -> PairScreen(graph, onPaired = { tab = 0 })
                        }
                    }
                }
            }
        }
    }

    private fun startRecording() {
        // Called only from the visible activity: Android 14+ refuses a microphone service started from the background.
        RecorderService.start(this)
    }
}
