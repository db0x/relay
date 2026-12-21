package de.db0x.relay.chat.push

// Benachrichtigungen: eine je Chat, im Stil einer Unterhaltung
// (MessagingStyle) — neue Nachrichten haengen sich an die bestehende an.
// Gelesen (in der App oder auf einem anderen Geraet) nimmt sie weg.

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import de.db0x.relay.chat.R
import de.db0x.relay.chat.ui.MainActivity

class Notifier(private val context: Context) {
    companion object {
        const val CHANNEL = "messages"
        const val EXTRA_CHAT = "chat"
    }

    private val nm = NotificationManagerCompat.from(context)
    /** Schon gezeigt: "chat:seq" — WebSocket und FCM koennen dieselbe Nachricht melden. */
    private val seen = object : LinkedHashMap<String, Boolean>(64, .75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Boolean>?) = size > 500
    }

    fun createChannel() {
        val ch = NotificationChannel(CHANNEL, context.getString(R.string.notify_channel), NotificationManager.IMPORTANCE_HIGH)
        ch.description = context.getString(R.string.notify_channel_hint)
        context.getSystemService(NotificationManager::class.java).createNotificationChannel(ch)
    }

    private fun id(chat: String) = chat.hashCode()

    @Synchronized
    fun shown(chat: String, seq: Long) = seen.containsKey("$chat:$seq")

    @Synchronized
    fun show(
        chat: String, seq: Long, at: Long, title: String, group: Boolean,
        senderHandle: String, senderName: String, text: String?, preview: Boolean,
    ) {
        if (seen.put("$chat:$seq", true) != null) return
        if (context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return

        val body = when {
            !preview -> context.getString(R.string.chat_newMessage)
            text == null -> "🔒 " + context.getString(R.string.chat_encrypted)
            else -> text
        }
        val me = Person.Builder().setName(context.getString(R.string.chat_youPrefix).trimEnd(':')).setKey("me").build()
        val sender = Person.Builder().setName(senderName).setKey(senderHandle).build()

        // An eine offene Benachrichtigung dieses Chats anhaengen
        val existing = context.getSystemService(NotificationManager::class.java)
            .activeNotifications.firstOrNull { it.id == id(chat) }?.notification
        val style = existing?.let { NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(it) }
            ?: NotificationCompat.MessagingStyle(me)
        style.conversationTitle = if (group) title else null
        style.isGroupConversation = group
        style.addMessage(NotificationCompat.MessagingStyle.Message(body, at, sender))

        val open = PendingIntent.getActivity(
            context, id(chat),
            Intent(context, MainActivity::class.java).putExtra(EXTRA_CHAT, chat)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val n = NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setStyle(style)
            .setContentTitle(title)
            .setContentText(body)
            .setWhen(at)
            .setShowWhen(true)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(open)
            .setOnlyAlertOnce(false)
            .build()
        try { nm.notify(id(chat), n) } catch (e: SecurityException) { /* Erlaubnis entzogen */ }
    }

    fun cancel(chat: String) = nm.cancel(id(chat))

    fun cancelAll() = nm.cancelAll()
}
