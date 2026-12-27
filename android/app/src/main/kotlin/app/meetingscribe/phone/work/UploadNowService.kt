package app.meetingscribe.phone.work

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.os.Build
import android.os.PersistableBundle
import androidx.core.app.NotificationCompat
import app.meetingscribe.phone.Graph
import app.meetingscribe.phone.R
import app.meetingscribe.phone.data.SendOutcome
import app.meetingscribe.phone.data.CaptureSender
import java.util.concurrent.atomic.AtomicBoolean

class UploadNowService : JobService() {
    @Volatile private var thread: Thread? = null
    @Volatile private var sender: CaptureSender? = null
    private val stopped = AtomicBoolean(false)

    override fun onStartJob(params: JobParameters): Boolean {
        if (Build.VERSION.SDK_INT >= 34) {
            getSystemService(NotificationManager::class.java).createNotificationChannel(
                NotificationChannel(CHANNEL, "Uploads", NotificationManager.IMPORTANCE_LOW),
            )
            val notification = NotificationCompat.Builder(this, CHANNEL)
                .setSmallIcon(R.drawable.ic_stat_rec)
                .setContentTitle("Sending recording")
                .setContentText("Meeting Scribe is uploading encrypted audio")
                .setOngoing(true)
                .build()
            setNotification(params, NOTIFICATION_ID, notification, JOB_END_NOTIFICATION_POLICY_REMOVE)
        }
        stopped.set(false)
        val graph = Graph.of(applicationContext)
        val activeSender = graph.sender()
        sender = activeSender
        thread = Thread({
            try {
                val result = activeSender.sendPending(forceAway = true, captureId = params.extras.getString("captureId"))
                graph.refresh()
                if (!stopped.get() && result == SendOutcome.MAC_UNREACHABLE) SendScheduler.enqueue(applicationContext)
            } finally {
                sender = null
                if (!stopped.get()) jobFinished(params, false)
            }
        }, "upload-now").also { it.start() }
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean {
        stopped.set(true)
        thread?.interrupt()
        sender?.cancel()
        return true
    }

    companion object {
        private const val CHANNEL = "uploads"
        private const val JOB_ID = 1042
        private const val NOTIFICATION_ID = 1042

        fun enqueue(context: Context, captureId: String): Boolean {
            if (Build.VERSION.SDK_INT < 34) {
                SendScheduler.enqueueNow(context, captureId)
                return true
            }
            val job = JobInfo.Builder(JOB_ID, ComponentName(context, UploadNowService::class.java))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setExtras(PersistableBundle().apply { putString("captureId", captureId) })
                .setUserInitiated(true)
                .build()
            return context.getSystemService(JobScheduler::class.java).schedule(job) == JobScheduler.RESULT_SUCCESS
        }
    }
}
