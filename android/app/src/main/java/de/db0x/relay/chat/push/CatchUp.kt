package de.db0x.relay.chat.push

// Zweiter Anlauf fuer eine FCM-Nachricht, deren Inhalt sich nicht holen liess:
// sobald Netz da ist, dann in wachsenden Abstaenden (10 s, 20 s, 40 s ...).
// Android merkt sich den Auftrag auch, wenn die App beendet wird.

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import de.db0x.relay.chat.RelayApp
import java.util.concurrent.TimeUnit

class CatchUp(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result = when {
        RelayApp.repo(applicationContext).catchUp() -> Result.success()
        runAttemptCount < TRIES -> Result.retry()
        else -> Result.failure()
    }

    companion object {
        private const val TRIES = 10

        fun later(context: Context) {
            val work = OneTimeWorkRequestBuilder<CatchUp>()
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 10, TimeUnit.SECONDS)
                .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
                .build()
            WorkManager.getInstance(context).enqueueUniqueWork("catchup", ExistingWorkPolicy.REPLACE, work)
        }
    }
}
