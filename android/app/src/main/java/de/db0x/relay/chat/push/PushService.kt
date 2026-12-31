package de.db0x.relay.chat.push

// Firebase Cloud Messaging: circle meldet nur Chat, Nummer und Empfaenger
// (circle/server/fcm.js) — die Nachricht selbst holt und entschluesselt die
// App. Laeuft auch, wenn die App geschlossen ist; FCM gibt dafuer einige
// Sekunden. Reicht das nicht (Netz nach einem Funkloch noch wacklig), holt
// CatchUp sie nach.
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
        val handle = message.data["h"] ?: return
        val log = PushLog.begin(this, message)
        val repo = RelayApp.repo(this)
        try { runBlocking { repo.handlePush(handle) } } finally { log.end(repo.notifiedAt) }
    }
}
