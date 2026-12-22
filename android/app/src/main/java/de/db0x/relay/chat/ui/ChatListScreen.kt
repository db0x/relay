package de.db0x.relay.chat.ui

// Die Liste: neueste oben, Ungelesenes gezaehlt, Suche und Filter (Alle,
// Ungelesen, Gruppen) — wie liste.js. Oben rechts das eigene Bild: dahinter
// Status, Benachrichtigungen, Abmelden.

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Chat
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExtendedFloatingActionButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import de.db0x.relay.chat.R
import de.db0x.relay.chat.RelayApp
import de.db0x.relay.chat.data.Chat
import de.db0x.relay.chat.data.ChatState
import de.db0x.relay.chat.data.chatTitle

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ChatListScreen(state: ChatState, go: (Screen) -> Unit) {
    val context = LocalContext.current
    var show by rememberSaveable { mutableStateOf("all") }
    var query by rememberSaveable { mutableStateOf("") }
    var searching by rememberSaveable { mutableStateOf(false) }
    val me = state.me

    val all = state.chats.values.sortedByDescending { it.at }
    val unreadChats = all.count { it.unread > 0 }
    val list = all.filter {
        when (show) { "unread" -> it.unread > 0; "groups" -> it.isGroup; else -> true }
    }.filter { query.isBlank() || chatTitle(context, it, me?.handle, state.members).contains(query.trim(), ignoreCase = true) }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.app_name), fontWeight = FontWeight.SemiBold) },
                actions = {
                    IconButton({ searching = !searching; if (!searching) query = "" }) { Icon(Icons.Default.Search, stringResource(R.string.chat_search)) }
                    if (me != null) {
                        Box(Modifier.padding(end = 8.dp).clip(CircleShape).clickable { go(Screen.Settings) }) {
                            Avatar(me.name, me.handle, state.member(me.handle), size = 38.dp)
                        }
                    }
                },
            )
        },
        floatingActionButton = {
            ExtendedFloatingActionButton(
                onClick = { go(Screen.Pick()) },
                icon = { Icon(Icons.AutoMirrored.Filled.Chat, null) },
                text = { Text(stringResource(R.string.chat_newShort)) },
                containerColor = MaterialTheme.colorScheme.primary, contentColor = MaterialTheme.colorScheme.onPrimary,
            )
        },
    ) { pad ->
        Column(Modifier.padding(pad).fillMaxSize()) {
            if (!state.connected) ConnectionBanner()
            state.update?.let { UpdateBanner(it) }
            if (searching) {
                OutlinedTextField(query, { query = it }, Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp),
                    placeholder = { Text(stringResource(R.string.chat_search)) }, singleLine = true, shape = RoundedCornerShape(24.dp))
            }
            Row(Modifier.padding(horizontal = 12.dp, vertical = 4.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                FilterChip(show == "all", { show = "all" }, { Text(stringResource(R.string.chat_all)) })
                FilterChip(show == "unread", { show = "unread" }, {
                    Text(stringResource(R.string.chat_unread) + if (unreadChats > 0) " · $unreadChats" else "")
                })
                FilterChip(show == "groups", { show = "groups" }, { Text(stringResource(R.string.chat_groups)) })
            }
            if (list.isEmpty()) {
                Box(Modifier.fillMaxSize().padding(32.dp), contentAlignment = Alignment.TopCenter) {
                    Text(stringResource(when {
                        all.isEmpty() -> R.string.chat_none
                        show == "unread" && query.isBlank() -> R.string.chat_allRead
                        else -> R.string.chat_noMatch
                    }), color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            } else {
                LazyColumn(Modifier.fillMaxSize()) {
                    items(list, key = { it.id }) { chat -> ChatRow(state, chat) { go(Screen.Talk(chat.id)) } }
                }
            }
        }
    }
}

/** Eine neuere App liegt in Relay bereit: antippen laedt sie im Browser herunter. */
@Composable
fun UpdateBanner(version: String) {
    val context = LocalContext.current
    Row(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.primary.copy(alpha = .14f)).clickable { openDownload(context) }
        .padding(horizontal = 16.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(stringResource(R.string.update_available, version), Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
        Text(stringResource(R.string.update_get), Modifier.padding(start = 12.dp), fontWeight = FontWeight.SemiBold,
            style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.primary)
    }
}

private fun openDownload(context: android.content.Context) {
    val url = android.net.Uri.parse(RelayApp.repo(context).api.downloadUrl)
    try {
        context.startActivity(android.content.Intent(android.content.Intent.ACTION_VIEW, url))
    } catch (e: android.content.ActivityNotFoundException) {
        android.widget.Toast.makeText(context, url.toString(), android.widget.Toast.LENGTH_LONG).show()
    }
}

@Composable
fun ConnectionBanner() {
    Text(stringResource(R.string.chat_reconnecting), Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceVariant)
        .padding(horizontal = 16.dp, vertical = 6.dp), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

@Composable
private fun ChatRow(state: ChatState, chat: Chat, onClick: () -> Unit) {
    val context = LocalContext.current
    val me = state.me?.handle
    val title = chatTitle(context, chat, me, state.members)
    val partner = if (chat.isGroup) null else chat.members.firstOrNull { it != me }
    val (preview, muted) = preview(context, state, chat)
    Row(Modifier.fillMaxWidth().clickable(onClick = onClick).padding(horizontal = 16.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        Avatar(title, partner ?: chat.id, state.member(partner), group = chat.isGroup)
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(title, Modifier.weight(1f), fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                chat.last?.let {
                    Text(shortTime(context, it.at), style = MaterialTheme.typography.labelSmall,
                        color = if (chat.unread > 0) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(preview, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis,
                    style = MaterialTheme.typography.bodyMedium,
                    fontStyle = if (muted) FontStyle.Italic else FontStyle.Normal,
                    fontWeight = if (chat.unread > 0) FontWeight.SemiBold else FontWeight.Normal,
                    color = if (muted) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface)
                if (chat.unread > 0) {
                    Box(Modifier.padding(start = 8.dp).clip(RoundedCornerShape(10.dp)).background(MaterialTheme.colorScheme.primary)
                        .padding(horizontal = 7.dp, vertical = 1.dp)) {
                        Text(if (chat.unread > 99) "99+" else chat.unread.toString(), color = MaterialTheme.colorScheme.onPrimary,
                            fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                    }
                }
            }
        }
    }
}

/** Die zweite Zeile: wer tippt, letzte Nachricht, Systemzeile (wie vorschau() in liste.js). */
private fun preview(context: android.content.Context, state: ChatState, chat: Chat): Pair<String, Boolean> {
    if (state.typing[chat.id]?.isNotEmpty() == true) return context.getString(R.string.chat_typingShort) to true
    val last = chat.last ?: return context.getString(if (chat.isGroup) R.string.chat_newGroup else R.string.chat_nothingYet) to true
    if (last.sys != null) return systemText(context, state, last) to true
    val text = when {
        last.deleted -> context.getString(R.string.chat_msgDeleted)
        !state.hasText(chat.id, last.seq) -> if (state.locked) "🔒 " + context.getString(R.string.chat_encrypted) else "…"
        else -> state.textOf(chat.id, last.seq) ?: ("🔒 " + context.getString(R.string.chat_unreadable))
    }
    val who = when {
        last.from == state.me?.handle -> context.getString(R.string.chat_youPrefix) + " "
        chat.isGroup -> nameOf(context, state, last.from) + ": "
        else -> ""
    }
    return (who + text.replace(Regex("\\s+"), " ")) to false
}
