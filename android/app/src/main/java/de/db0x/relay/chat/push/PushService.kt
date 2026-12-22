package de.db0x.relay.chat.push

// Firebase Cloud Messaging: circle meldet nur Chat, Nummer und Empfaenger
// (circle/server/fcm.js) — die Nachricht selbst holt und entschluesselt die
// App. Laeuft auch, wenn die App geschlossen ist; FCM gibt dafuer einige
// Sekunden.
//
// Firebase wird ohne google-services-Plugin eingerichtet: die Werte kommen
// aus firebase.properties (BuildConfig). Fehlen sie, gibt es keinen Push.

import android.content.Context
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import de.db0x.relay.chat.BuildConfig
import de.db0x.relay.chat.RelayApp
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull

object Fcm {
    val configured get() = BuildConfig.FCM_APP_ID.isNotEmpty() && BuildConfig.FCM_PROJECT_ID.isNotEmpty()

    fun init(context: Context) {
        if (!configured || FirebaseApp.getApps(context).isNotEmpty()) return
        FirebaseApp.initializeApp(context, FirebaseOptions.Builder()
            .setApiKey(BuildConfig.FCM_API_KEY)
            .setApplicationId(BuildConfig.FCM_APP_ID)
            .setProjectId(BuildConfig.FCM_PROJECT_ID)
            .setGcmSenderId(BuildConfig.FCM_SENDER_ID)
            .build())
    }

    /** Das Token holen und an circle geben (geht mit der naechsten Verbindung raus). */
    fun register(onToken: (String) -> Unit) {
        if (!configured) return
        FirebaseMessaging.getInstance().token.addOnSuccessListener { onToken(it) }
    }
}

class PushService : FirebaseMessagingService() {
    override fun onNewToken(token: String) {
        RelayApp.repo(this).setFcmToken(token)
    }

    override fun onMessageReceived(message: RemoteMessage) {
        val d = message.data
        val chat = d["c"] ?: return
        val seq = d["s"]?.toLongOrNull() ?: return
        val handle = d["h"] ?: return
        runBlocking {
            withTimeoutOrNull(9_000) { RelayApp.repo(this@PushService).handlePush(chat, seq, handle) }
        }
    }
}
