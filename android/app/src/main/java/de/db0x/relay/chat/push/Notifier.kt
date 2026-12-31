package de.db0x.relay.chat.push

// Benachrichtigungen: eine je Chat, im Stil einer Unterhaltung
// (MessagingStyle) — neue Nachrichten haengen sich an die bestehende an.
// Gelesen (in der App oder auf einem anderen Geraet) nimmt sie weg.
//
// Android behandelt eine Meldung erst dann als Unterhaltung (eigener Bereich,
// Ausnahmen bei "Nicht stoeren", Weitergabe an Uhren), wenn sie auf einen
// langlebigen Shortcut des Chats zeigt — MessagingStyle allein reicht nicht.

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import androidx.core.content.LocusIdCompat
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import de.db0x.relay.chat.R
import de.db0x.relay.chat.ui.MainActivity

/** Eine Nachricht, die gemeldet wird; [text] null: laesst sich hier nicht oeffnen. */
class News(val seq: Long, val at: Long, val senderHandle: String, val senderName: String, val text: String?)

class Notifier(private val context: Context) {
    companion object {
        // "messages" (bis 0.6.1) hatte keine Vibration. Android uebernimmt Ton und Vibration
        // nur beim ERSTEN Anlegen eines Kanals — wer daran etwas aendert, braucht eine neue
        // Kennung (auch im Manifest: default_notification_channel_id).
        const val CHANNEL = "messages2"
        private const val OLD_CHANNEL = "messages"
        const val EXTRA_CHAT = "chat"
        private const val WAKE_MS = 3_000L
    }

    /** Wann zuletzt eine Meldung an Android ging (PushLog). */
    @Volatile var shownAt = 0L
        private set

    private val nm = NotificationManagerCompat.from(context)
    /** Schon gezeigt: "chat:seq" — WebSocket und FCM koennen dieselbe Nachricht melden. */
    private val seen = object : LinkedHashMap<String, Boolean>(64, .75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Boolean>?) = size > 500
    }

    fun createChannel() {
        val ch = NotificationChannel(CHANNEL, context.getString(R.string.notify_channel), NotificationManager.IMPORTANCE_HIGH)
        ch.description = context.getString(R.string.notify_channel_hint)
        // Ohne das bleibt es beim Ton allein: Vibration ist je Kanal aus, solange sie niemand anschaltet
        ch.enableVibration(true)
        ch.vibrationPattern = longArrayOf(0, 250, 200, 250)
        ch.enableLights(true)
        context.getSystemService(NotificationManager::class.java).run {
            createNotificationChannel(ch)
            deleteNotificationChannel(OLD_CHANNEL)
        }
    }

    private fun id(chat: String) = chat.hashCode()

    @Synchronized
    fun show(
        chat: String, title: String, group: Boolean, news: List<News>, preview: Boolean,
    ) {
        // In einem Zug: Android verschluckt Benachrichtigungen, die zu schnell aufeinander folgen
        val fresh = news.filter { seen.put("$chat:${it.seq}", true) == null }
        if (fresh.isEmpty()) return
        if (context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return

        fun bodyOf(text: String?) = when {
            !preview -> context.getString(R.string.chat_newMessage)
            text == null -> "🔒 " + context.getString(R.string.chat_encrypted)
            else -> text
        }
        val me = Person.Builder().setName(context.getString(R.string.chat_youPrefix).trimEnd(':')).setKey("me").build()

        // An eine offene Benachrichtigung dieses Chats anhaengen
        val existing = context.getSystemService(NotificationManager::class.java)
            .activeNotifications.firstOrNull { it.id == id(chat) }?.notification
        val style = existing?.let { NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(it) }
            ?: NotificationCompat.MessagingStyle(me)
        style.conversationTitle = if (group) title else null
        style.isGroupConversation = group
        for (n in fresh) style.addMessage(NotificationCompat.MessagingStyle.Message(bodyOf(n.text), n.at,
            Person.Builder().setName(n.senderName).setKey(n.senderHandle).build()))

        val intent = Intent(context, MainActivity::class.java).setAction(Intent.ACTION_VIEW).putExtra(EXTRA_CHAT, chat)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        val last = fresh.last()
        val shortcut = ShortcutInfoCompat.Builder(context, chat)
            .setShortLabel(title.ifBlank { context.getString(R.string.app_name) })
            .setLongLived(true)
            .setLocusId(LocusIdCompat(chat))
            .setIcon(IconCompat.createWithResource(context, R.mipmap.ic_launcher))
            .setPerson(Person.Builder().setName(if (group) title else last.senderName).setKey(if (group) chat else last.senderHandle).build())
            .setIntent(intent)
            .build()
        runCatching { ShortcutManagerCompat.pushDynamicShortcut(context, shortcut) }
            .onFailure { android.util.Log.w("relay-chat", "Shortcut", it) }

        val open = PendingIntent.getActivity(
            context, id(chat),
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val n = NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setShortcutInfo(shortcut)
            .setStyle(style)
            .setContentTitle(title)
            .setContentText(bodyOf(fresh.last().text))
            .setWhen(fresh.last().at)
            .setShowWhen(true)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(open)
            .setOnlyAlertOnce(false)
            .build()
        try { nm.notify(id(chat), n) } catch (e: SecurityException) { return /* Erlaubnis entzogen */ }
        shownAt = System.currentTimeMillis()
        wakeScreen()
    }

    /**
     * Display kurz anschalten, wie andere Messenger: von selbst tut Android das nicht auf
     * jedem Geraet. Nicht, wenn der Nutzer Ruhe will ("Nicht stoeren", Schlafmodus, Kanal
     * leiser gestellt) oder Strom spart.
     */
    @Suppress("DEPRECATION")   // fuer Meldungen ohne Vollbild gibt es keinen anderen Weg
    private fun wakeScreen() {
        val power = context.getSystemService(PowerManager::class.java)
        val nm = context.getSystemService(NotificationManager::class.java)
        if (power.isInteractive || power.isPowerSaveMode) return
        if (nm.currentInterruptionFilter != NotificationManager.INTERRUPTION_FILTER_ALL) return
        if ((nm.getNotificationChannel(CHANNEL)?.importance ?: 0) < NotificationManager.IMPORTANCE_HIGH) return
        runCatching {
            power.newWakeLock(PowerManager.SCREEN_BRIGHT_WAKE_LOCK or PowerManager.ACQUIRE_CAUSES_WAKEUP, "circle:message").acquire(WAKE_MS)
        }.onFailure { android.util.Log.w("relay-chat", "Display", it) }
    }

    fun cancel(chat: String) = nm.cancel(id(chat))

    /** Abgemeldet: Meldungen weg, und keine Namen mehr in den Shortcuts. */
    fun cancelAll() {
        nm.cancelAll()
        runCatching {
            val ids = ShortcutManagerCompat.getShortcuts(context, ShortcutManagerCompat.FLAG_MATCH_DYNAMIC or ShortcutManagerCompat.FLAG_MATCH_CACHED).map { it.id }
            ShortcutManagerCompat.removeAllDynamicShortcuts(context)
            ShortcutManagerCompat.removeLongLivedShortcuts(context, ids)
        }
    }
}
