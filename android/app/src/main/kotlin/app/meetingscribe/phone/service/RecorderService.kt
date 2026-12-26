package app.meetingscribe.phone.service

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioManager
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import app.meetingscribe.phone.Graph
import app.meetingscribe.phone.MainActivity
import app.meetingscribe.phone.R
import app.meetingscribe.phone.audio.AudioRecordSource
import app.meetingscribe.phone.audio.CaptureRecorder
import app.meetingscribe.phone.audio.MediaCodecOpusEncoder
import app.meetingscribe.phone.audio.OggFileSink
import app.meetingscribe.phone.audio.PcmSource
import app.meetingscribe.phone.data.Gap
import app.meetingscribe.phone.work.SendScheduler
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/** Records with the screen off: a microphone foreground service with a partial wake lock. */
class RecorderService : Service() {
    private var thread: Thread? = null
    private var wakeLock: PowerManager.WakeLock? = null
    @Volatile private var stopRequested = false

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> stopRequested = true
            else -> if (thread == null) begin()
        }
        return START_NOT_STICKY
    }

    private fun begin() {
        val graph = Graph.of(this)
        val startedAt = System.currentTimeMillis()
        // Promote to foreground before any slow work; Android gives a few seconds after startForegroundService.
        ServiceCompat.startForeground(this, NOTIFICATION_ID, notification(startedAt), ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
        wakeLock = getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "meetingscribe:recording").apply { acquire(MAX_RECORDING_MS) }

        val recording = graph.repo.create(startedAt)
        activeId = recording.id
        if (graph.nextTitle.isNotBlank()) graph.setTitle(recording.id, graph.nextTitle)
        graph.nextTitle = ""
        _status.value = Status(recording.id, startedAt)
        val source = sourceFactory(this)
        val encoder = MediaCodecOpusEncoder(source.sampleRate)
        val recorder = CaptureRecorder(source, encoder, OggFileSink(graph.repo.audio(recording.id), encoder))
        graph.refresh()

        thread = Thread({
            var gaps: List<Gap> = emptyList()
            var failed = false
            try {
                gaps = recorder.run { stopRequested }
            } catch (e: Exception) {
                failed = true
            }
            val duration = recorder.recordedMs
            if (failed && duration == 0L) graph.repo.delete(recording.id) else graph.repo.finish(recording.id, duration, gaps)
            activeId = null
            _status.value = Status(null, 0)
            graph.refresh()
            SendScheduler.enqueue(applicationContext)
            SendScheduler.enqueueAwayDelay(applicationContext)
            wakeLock?.let { if (it.isHeld) it.release() }
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
            stopSelf()
        }, "recorder").also { it.start() }
    }

    private fun notification(startedAt: Long): Notification {
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Recording", NotificationManager.IMPORTANCE_LOW))
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val stop = PendingIntent.getService(
            this, 1, Intent(this, RecorderService::class.java).setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE,
        )
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_rec)
            .setContentTitle("Recording")
            .setContentText("Meeting Scribe is recording")
            .setWhen(startedAt)
            .setUsesChronometer(true)
            .setOngoing(true)
            .setContentIntent(open)
            .addAction(0, "Stop", stop)
            .build()
    }

    override fun onDestroy() {
        wakeLock?.let { if (it.isHeld) it.release() }
        super.onDestroy()
    }

    data class Status(val recordingId: String?, val startedAtMs: Long)

    companion object {
        const val ACTION_START = "app.meetingscribe.phone.START"
        const val ACTION_STOP = "app.meetingscribe.phone.STOP"
        private const val CHANNEL = "recording"
        const val NOTIFICATION_ID = 1
        // A safety release in case the thread dies with the lock held; no meeting runs longer.
        private const val MAX_RECORDING_MS = 8L * 60 * 60 * 1000

        @Volatile var activeId: String? = null
            private set
        private val _status = MutableStateFlow(Status(null, 0))
        val status: StateFlow<Status> = _status

        /** Tests replace this to feed a WAV instead of the microphone. */
        @Volatile var sourceFactory: (Context) -> PcmSource = { AudioRecordSource(it.getSystemService(AudioManager::class.java)) }

        /** Must be called from the visible app; Android refuses a microphone service started from the background. */
        fun start(context: Context) {
            context.startForegroundService(Intent(context, RecorderService::class.java).setAction(ACTION_START))
        }

        fun stop(context: Context) {
            context.startService(Intent(context, RecorderService::class.java).setAction(ACTION_STOP))
        }
    }
}
