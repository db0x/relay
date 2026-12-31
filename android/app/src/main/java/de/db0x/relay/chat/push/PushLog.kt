package de.db0x.relay.chat.push

// Protokoll der letzten Push-Nachrichten, zu sehen in den Einstellungen: ob
// etwas ankam, ob es gezeigt wurde und in welchem Zustand das Geraet war.
// Bleibt auf dem Geraet; ohne Inhalt, Absender und Chat.

import android.app.KeyguardManager
import android.app.NotificationManager
import android.content.Context
import android.media.AudioManager
import android.os.PowerManager
import com.google.firebase.messaging.RemoteMessage
import de.db0x.relay.chat.BuildConfig
import de.db0x.relay.chat.R
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

class PushLog private constructor(private val context: Context, message: RemoteMessage) {
    private val start = System.currentTimeMillis()
    private val before: List<String>

    init {
        fun s(id: Int, vararg a: Any) = context.getString(id, *a)
        val power = context.getSystemService(PowerManager::class.java)
        val nm = context.getSystemService(NotificationManager::class.java)
        val channel = nm.getNotificationChannel(Notifier.CHANNEL)
        before = listOf(
            s(R.string.pushlog_delay, seconds((start - message.sentTime).coerceAtLeast(0))),
            s(if (message.priority == RemoteMessage.PRIORITY_HIGH) R.string.pushlog_prioHigh else R.string.pushlog_prioLow),
            s(if (power.isInteractive) R.string.pushlog_screenOn else R.string.pushlog_screenOff),
            s(if (context.getSystemService(KeyguardManager::class.java).isDeviceLocked) R.string.pushlog_locked else R.string.pushlog_unlocked),
            s(when (context.getSystemService(AudioManager::class.java).ringerMode) {
                AudioManager.RINGER_MODE_SILENT -> R.string.pushlog_silent
                AudioManager.RINGER_MODE_VIBRATE -> R.string.pushlog_vibrate
                else -> R.string.pushlog_ring
            }),
            s(R.string.pushlog_channel, channel?.importance ?: -1, s(if (channel?.shouldVibrate() == true) R.string.pushlog_yes else R.string.pushlog_no)),
            s(R.string.pushlog_dnd, s(if (nm.currentInterruptionFilter == NotificationManager.INTERRUPTION_FILTER_ALL) R.string.pushlog_no else R.string.pushlog_yes)),
            s(R.string.pushlog_saver, s(if (power.isPowerSaveMode) R.string.pushlog_yes else R.string.pushlog_no)),
        )
    }

    /** [shownAt]: wann zuletzt eine Meldung an Android ging. */
    fun end(shownAt: Long) {
        // Das Display braucht einen Moment, bis es an ist
        if (shownAt >= start) Thread.sleep(500)
        val on = context.getSystemService(PowerManager::class.java).isInteractive
        val result = when {
            shownAt >= start -> context.getString(R.string.pushlog_shown, seconds(shownAt - start))
            // Kurz nach dem Verlassen der App steht die Verbindung noch: dann kam die Nachricht darueber
            start - shownAt < BEFORE_MS -> context.getString(R.string.pushlog_shownBefore, seconds(start - shownAt))
            else -> context.getString(R.string.pushlog_notShown)
        }
        val after = context.getString(if (on) R.string.pushlog_afterOn else R.string.pushlog_afterOff)
        val time = DateTimeFormatter.ofPattern("dd.MM. HH:mm:ss").withZone(ZoneId.systemDefault()).format(Instant.ofEpochMilli(start))
        synchronized(PushLog) {
            val all = listOf("$time (${BuildConfig.VERSION_NAME})\n" + (before + result + after).joinToString(" · ")) + read(context)
            prefs(context).edit().putString(KEY, all.take(MAX).joinToString(SEP)).apply()
        }
    }

    companion object {
        private const val KEY = "log"
        private const val SEP = "\n\n"
        private const val MAX = 20
        private const val BEFORE_MS = 30_000

        private fun prefs(context: Context) = context.getSharedPreferences("push-log", Context.MODE_PRIVATE)
        private fun seconds(ms: Long) = String.format(Locale.getDefault(), "%.1f", ms / 1000.0)

        fun begin(context: Context, message: RemoteMessage) = PushLog(context, message)
        /** Die neuesten zuerst. */
        fun read(context: Context): List<String> = prefs(context).getString(KEY, null)?.split(SEP) ?: emptyList()
        fun clear(context: Context) = prefs(context).edit().clear().apply()
    }
}
