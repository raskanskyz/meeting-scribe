package app.meetingscribe.phone.work

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.CoroutineWorker
import androidx.work.Constraints
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import app.meetingscribe.phone.Graph
import app.meetingscribe.phone.data.SendOutcome
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.util.concurrent.TimeUnit

class SendWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
        val graph = Graph.of(applicationContext)
        when (graph.sender().sendPending(forceAway = inputData.getBoolean("forceAway", false), captureId = inputData.getString("captureId"))) {
            SendOutcome.MAC_UNREACHABLE -> Result.retry()
            else -> Result.success()
        }.also { graph.refresh() }
    }
}

object SendScheduler {
    const val UNIQUE_NAME = "send-captures"
    private const val AWAY_NAME = "send-captures-after-delay"

    /**
     * Queues a send run; called on Stop, when Wi-Fi comes up and on every app open.
     * A queued run that is waiting out a retry delay is replaced so these triggers go at once. Replacing also
     * cancels a run in progress, but its blocking upload goes on; [CaptureSender] therefore runs one send at a time,
     * so the replacement starts after it and sees what it finished.
     */
    fun enqueue(context: Context) {
        val request = OneTimeWorkRequestBuilder<SendWorker>()
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
            .build()
        WorkManager.getInstance(context).enqueueUniqueWork(UNIQUE_NAME, ExistingWorkPolicy.REPLACE, request)
    }

    fun enqueueNow(context: Context, captureId: String) {
        val request = OneTimeWorkRequestBuilder<SendWorker>()
            .setInputData(workDataOf("forceAway" to true, "captureId" to captureId))
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
            .build()
        WorkManager.getInstance(context).enqueueUniqueWork(UNIQUE_NAME, ExistingWorkPolicy.REPLACE, request)
    }

    fun enqueueAwayDelay(context: Context) {
        val request = OneTimeWorkRequestBuilder<SendWorker>()
            .setInitialDelay(2, TimeUnit.MINUTES)
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
            .build()
        WorkManager.getInstance(context).enqueueUniqueWork(AWAY_NAME, ExistingWorkPolicy.KEEP, request)
    }
}
