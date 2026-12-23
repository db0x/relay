package de.db0x.relay.chat.ui

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.SnapshotStateList
import androidx.compose.runtime.toMutableStateList
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import de.db0x.relay.chat.R
import de.db0x.relay.chat.RelayApp
import de.db0x.relay.chat.data.ChatEvent
import de.db0x.relay.chat.data.Updater
import de.db0x.relay.chat.push.Notifier
import kotlinx.coroutines.flow.MutableStateFlow

/** Wohin die Oberflaeche zeigt. */
sealed interface Screen {
    data object List : Screen
    data class Talk(val chat: String) : Screen
    data class Info(val chat: String) : Screen
    data class Pick(val addTo: String? = null) : Screen
    data object Settings : Screen

    companion object {
        /** Der Weg bis hierher uebersteht Drehen und einen Neustart der App (etwa waehrend die Kamera offen ist). */
        val Saver = listSaver<SnapshotStateList<Screen>, String>(
            save = { l -> l.map { when (it) { List -> "list"; is Talk -> "talk ${it.chat}"; is Info -> "info ${it.chat}"; is Pick -> "pick ${it.addTo ?: ""}"; Settings -> "settings" } } },
            restore = { l ->
                l.map { s ->
                    val arg = s.substringAfter(' ', "")
                    when (s.substringBefore(' ')) { "talk" -> Talk(arg); "info" -> Info(arg); "pick" -> Pick(arg.ifEmpty { null }); "settings" -> Settings; else -> List }
                }.toMutableStateList()
            })
    }
}

class MainActivity : ComponentActivity() {
    /** Aus einer Benachrichtigung: diesen Chat oeffnen. */
    private val target = MutableStateFlow<String?>(null)

    private val askNotify = registerForActivityResult(ActivityResultContracts.RequestPermission()) { }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        // Beim Wiederherstellen nicht noch einmal: der Nutzer kann laengst woanders sein
        if (savedInstanceState == null) target.value = intent?.getStringExtra(Notifier.EXTRA_CHAT)
        setContent { RelayTheme { Surface(Modifier.fillMaxSize()) { Root(target) { askForNotifications() } } } }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        intent.getStringExtra(Notifier.EXTRA_CHAT)?.let { target.value = it }
    }

    private fun askForNotifications() {
        if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
            askNotify.launch(Manifest.permission.POST_NOTIFICATIONS)
    }
}

@Composable
private fun Root(target: MutableStateFlow<String?>, askForNotifications: () -> Unit) {
    val context = LocalContext.current
    val repo = remember { RelayApp.repo(context) }
    var signedIn by remember { mutableStateOf(repo.store.signedIn) }
    var notice by remember { mutableStateOf<String?>(null) }

    if (!signedIn) {
        LoginScreen(notice) { notice = null; signedIn = true }
        return
    }
    val state by repo.state.collectAsState()
    val stack = rememberSaveable(saver = Screen.Saver) { mutableStateListOf(Screen.List) }
    val wanted by target.collectAsState()

    LaunchedEffect(Unit) { askForNotifications() }
    LaunchedEffect(Unit) {
        repo.events.collect { e ->
            when (e) {
                is ChatEvent.SessionLost -> { notice = context.getString(R.string.session_lost); signedIn = false }
                is ChatEvent.Opened -> { while (stack.size > 1) stack.removeAt(stack.lastIndex); stack.add(Screen.Talk(e.chat)) }
                is ChatEvent.UpdateReady -> runCatching { context.startActivity(Updater.installIntent(context, e.apk)) }
                    .onFailure { android.widget.Toast.makeText(context, R.string.update_failed, android.widget.Toast.LENGTH_LONG).show() }
                is ChatEvent.UpdateFailed -> android.widget.Toast.makeText(context, R.string.update_failed, android.widget.Toast.LENGTH_LONG).show()
                is ChatEvent.Notice -> android.widget.Toast.makeText(context, e.text, android.widget.Toast.LENGTH_LONG).show()
                is ChatEvent.Error -> android.widget.Toast.makeText(context, errorText(context, e.key), android.widget.Toast.LENGTH_LONG).show()
            }
        }
    }
    // Aus einer Benachrichtigung: zum Chat, sobald er bekannt ist
    LaunchedEffect(wanted, state.chats.keys) {
        val id = wanted ?: return@LaunchedEffect
        if (id in state.chats) {
            while (stack.size > 1) stack.removeAt(stack.lastIndex)
            stack.add(Screen.Talk(id))
            target.value = null
        }
    }

    if (state.locked && state.me != null) {
        UnlockScreen(onSignOut = { signedIn = false })
        return
    }

    val top = stack.last()
    BackHandler(enabled = stack.size > 1) { stack.removeAt(stack.lastIndex) }
    val go: (Screen) -> Unit = { stack.add(it) }
    val back: () -> Unit = { if (stack.size > 1) stack.removeAt(stack.lastIndex) }

    AnimatedContent(top, transitionSpec = { fadeIn() togetherWith fadeOut() }, label = "screen") { s ->
        when (s) {
            Screen.List -> ChatListScreen(state, go)
            is Screen.Talk -> ConversationScreen(state, s.chat, go, back)
            is Screen.Info -> ChatInfoScreen(state, s.chat, go, back) { while (stack.size > 1) stack.removeAt(stack.lastIndex) }
            is Screen.Pick -> PickScreen(state, s.addTo, back)
            Screen.Settings -> SettingsScreen(state, back) { signedIn = false; stack.clear(); stack.add(Screen.List) }
        }
    }
}
