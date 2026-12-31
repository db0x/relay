package de.db0x.relay.chat.ui

// Neuer Chat / Leute hinzufuegen, Ueber diesen Chat, Einstellungen — die
// Dialoge aus dialoge.js als eigene Bildschirme.

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.provider.Settings
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import de.db0x.relay.chat.BuildConfig
import de.db0x.relay.chat.R
import de.db0x.relay.chat.RelayApp
import de.db0x.relay.chat.data.ChatState
import de.db0x.relay.chat.data.chatTitle
import de.db0x.relay.chat.push.Fcm
import de.db0x.relay.chat.push.PushLog
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun Page(title: String, back: () -> Unit, content: @Composable (Modifier) -> Unit) {
    Scaffold(topBar = {
        TopAppBar(title = { Text(title, fontWeight = FontWeight.SemiBold) },
            navigationIcon = { IconButton(back) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.common_close)) } })
    }) { pad -> content(Modifier.padding(pad).consumeWindowInsets(pad).imePadding().fillMaxSize()) }
}

@Composable
private fun Label(text: String) {
    Text(text, Modifier.padding(top = 16.dp, bottom = 4.dp), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
}

/** Neuer Chat (addTo == null) oder Leute zu einer Gruppe hinzufuegen. */
@Composable
fun PickScreen(state: ChatState, addTo: String?, back: () -> Unit) {
    val context = LocalContext.current
    val repo = remember { RelayApp.repo(context) }
    val me = state.me?.handle
    val group = addTo?.let { state.chats[it] }
    val chosen = remember { mutableStateListOf<String>() }
    var query by remember { mutableStateOf("") }
    var name by remember { mutableStateOf("") }
    val people = state.members.values.filter { it.handle != me && (group == null || it.handle !in group.members) }
        .filter { query.isBlank() || it.name.contains(query.trim(), ignoreCase = true) }
        .sortedBy { it.name.lowercase() }
    val title = if (group != null) context.getString(R.string.chat_addTo, chatTitle(context, group, me, state.members)) else stringResource(R.string.chat_new)

    Page(title, back) { mod ->
        Column(mod.padding(horizontal = 16.dp)) {
            Text(stringResource(if (group != null) R.string.chat_addHint else R.string.chat_newHint), style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant)
            OutlinedTextField(query, { query = it }, Modifier.fillMaxWidth().padding(vertical = 8.dp),
                placeholder = { Text(stringResource(R.string.chat_searchNames)) }, singleLine = true)
            if (state.members.size <= 1) Text(stringResource(R.string.chat_nobodyElse), Modifier.padding(16.dp))
            LazyColumn(Modifier.weight(1f)) {
                items(people, key = { it.handle }) { m ->
                    val on = m.handle in chosen
                    Row(Modifier.fillMaxWidth().selectable(on, role = Role.Checkbox) { if (on) chosen.remove(m.handle) else chosen.add(m.handle) }
                        .padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                        Avatar(m.name, m.handle, m, size = 40.dp)
                        Spacer(Modifier.width(12.dp))
                        Column(Modifier.weight(1f)) {
                            Text(m.name, fontWeight = FontWeight.Medium)
                            if (m.key == null) Text(stringResource(R.string.chat_neverLoggedIn), style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        Checkbox(on, null)
                    }
                }
            }
            if (group == null && chosen.size > 1) {
                OutlinedTextField(name, { name = it.take(48) }, Modifier.fillMaxWidth(), label = { Text(stringResource(R.string.chat_groupName)) },
                    placeholder = { Text(stringResource(R.string.chat_groupNamePh)) }, singleLine = true)
            }
            Button({
                if (group != null) { repo.addMembers(group.id, chosen.toList()); back() }
                else repo.newChat(chosen.toList(), name.takeIf { chosen.size > 1 })
            }, Modifier.fillMaxWidth().navigationBarsPadding().padding(vertical = 12.dp), enabled = chosen.isNotEmpty()) {
                Text(when {
                    group != null -> stringResource(R.string.chat_add)
                    chosen.size > 1 -> context.getString(R.string.chat_foundGroup, chosen.size + 1)
                    else -> stringResource(R.string.chat_openChat)
                })
            }
        }
    }
}

/** Ueber diesen Chat: zu zweit Status und Sicherheitscode, in Gruppen Name, Mitglieder, Verlassen. */
@Composable
fun ChatInfoScreen(state: ChatState, id: String, go: (Screen) -> Unit, back: () -> Unit, gone: () -> Unit) {
    val context = LocalContext.current
    val repo = remember { RelayApp.repo(context) }
    val chat = state.chats[id]
    if (chat == null) { LaunchedEffect(Unit) { gone() }; return }
    val me = state.me?.handle
    val title = chatTitle(context, chat, me, state.members)
    var name by remember(chat.name) { mutableStateOf(chat.name ?: "") }
    var askLeave by remember { mutableStateOf(false) }

    Page(stringResource(R.string.chat_about), back) { mod ->
        Column(mod.verticalScroll(rememberScrollState()).padding(horizontal = 16.dp)) {
            if (!chat.isGroup) {
                val partner = chat.members.firstOrNull { it != me }
                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(vertical = 12.dp)) {
                    Avatar(title, partner ?: "", state.member(partner), size = 64.dp)
                    Spacer(Modifier.width(16.dp))
                    Column {
                        Text(title, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold)
                        Text(statusText(context, state.member(partner)), color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
                Label(stringResource(R.string.chat_safetyCode))
                val code = partner?.let { repo.safetyCode(it) }
                Text(code ?: stringResource(R.string.chat_noCode), fontFamily = FontFamily.Monospace, fontSize = if (code != null) 24.sp else 14.sp,
                    fontWeight = FontWeight.SemiBold)
                Text(context.getString(R.string.chat_safetyHint, title), Modifier.padding(top = 8.dp), style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
            } else {
                Label(stringResource(R.string.chat_groupName))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    OutlinedTextField(name, { name = it.take(48) }, Modifier.weight(1f), singleLine = true,
                        placeholder = { Text(stringResource(R.string.chat_groupNamePh)) })
                    TextButton({ repo.rename(id, name); android.widget.Toast.makeText(context, context.getString(R.string.chat_renamed), android.widget.Toast.LENGTH_SHORT).show() },
                        enabled = name.trim() != (chat.name ?: "")) { Text(stringResource(R.string.common_save)) }
                }
                Label(membersLine(chat.members.size))
                for (h in chat.members.sortedBy { if (it == me) "" else nameOf(context, state, it).lowercase() }) {
                    val m = state.member(h)
                    Row(Modifier.fillMaxWidth().padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                        Avatar(nameOf(context, state, h), h, m, size = 40.dp)
                        Spacer(Modifier.width(12.dp))
                        Column {
                            Text(if (h == me) context.getString(R.string.chat_meSuffix, nameOf(context, state, h)) else nameOf(context, state, h))
                            Text(statusText(context, m), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }
                Row(Modifier.padding(vertical = 16.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    OutlinedButton({ go(Screen.Pick(addTo = id)) }) { Text(stringResource(R.string.chat_addPeople)) }
                    TextButton({ askLeave = true }) { Text(stringResource(R.string.chat_leave), color = MaterialTheme.colorScheme.error) }
                }
            }
            HorizontalDivider(Modifier.padding(vertical = 16.dp))
            Text("🔒 " + stringResource(R.string.chat_e2e), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
    if (askLeave) {
        AlertDialog(onDismissRequest = { askLeave = false },
            text = { Text(context.getString(R.string.chat_leaveAsk, title)) },
            confirmButton = { TextButton({ askLeave = false; repo.leave(id); gone() }) { Text(stringResource(R.string.chat_leave), color = MaterialTheme.colorScheme.error) } },
            dismissButton = { TextButton({ askLeave = false }) { Text(stringResource(R.string.common_cancel)) } })
    }
}

/** Status, Benachrichtigungen, Sicherheit, Konto. */
@Composable
fun SettingsScreen(state: ChatState, back: () -> Unit, signedOut: () -> Unit) {
    val context = LocalContext.current
    val repo = remember { RelayApp.repo(context) }
    val scope = rememberCoroutineScope()
    var preview by remember { mutableStateOf(repo.store.preview) }
    var pattern by remember { mutableStateOf(repo.store.pattern) }
    var askOut by remember { mutableStateOf(false) }
    var pushLog by remember { mutableStateOf<List<String>?>(null) }
    val me = state.me
    val status = when { me?.dnd == true -> "dnd"; me?.away == true -> "away"; else -> "online" }

    Page(stringResource(R.string.chat_settings), back) { mod ->
        Column(mod.verticalScroll(rememberScrollState()).padding(horizontal = 16.dp)) {
            if (me != null) Row(Modifier.padding(vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                Avatar(me.name, me.handle, state.member(me.handle), size = 56.dp)
                Spacer(Modifier.width(16.dp))
                Column {
                    Text(me.name, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold)
                    Text(context.getString(R.string.chat_handleHint, me.handle), style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            Label(stringResource(R.string.status_label))
            for ((value, label, hint) in listOf(
                Triple("online", R.string.status_online, null),
                Triple("away", R.string.status_away, null),
                Triple("dnd", R.string.status_dnd, R.string.status_dndHint))) {
                Row(Modifier.fillMaxWidth().selectable(status == value, role = Role.RadioButton) { repo.setStatus(value) }.padding(vertical = 2.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    RadioButton(status == value, null)
                    Spacer(Modifier.width(8.dp))
                    Text(stringResource(label))
                    hint?.let { Text(" – " + stringResource(it), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                }
            }

            Label(stringResource(R.string.settings_notifications))
            val allowed = context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
            if (!allowed) Text(stringResource(R.string.settings_noPermission), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
            if (!Fcm.configured || !repo.fcmAvailable) Text(stringResource(R.string.settings_noPush), style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant)
            Row(Modifier.fillMaxWidth().clickable { preview = !preview; repo.store.preview = preview }.padding(vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(stringResource(R.string.chat_set_preview))
                    Text(stringResource(R.string.chat_set_previewHint), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                Switch(preview, { preview = it; repo.store.preview = it })
            }
            TextButton({
                context.startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName))
            }) { Text(stringResource(R.string.settings_notifications_system)) }
            TextButton({ pushLog = PushLog.read(context) }) { Text(stringResource(R.string.pushlog_title)) }

            Label(stringResource(R.string.settings_appearance))
            Row(Modifier.fillMaxWidth().clickable { pattern = !pattern; repo.store.pattern = pattern }.padding(vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(stringResource(R.string.chat_set_pattern))
                    Text(stringResource(R.string.chat_set_patternHint), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                Switch(pattern, { pattern = it; repo.store.pattern = it })
            }

            Label(stringResource(R.string.chat_security))
            Text(stringResource(R.string.app_securityHint), style = MaterialTheme.typography.bodySmall)
            Text(if (state.keepDays > 0) pluralStringResource(R.plurals.chat_keepDays, state.keepDays, state.keepDays) else stringResource(R.string.chat_keepForever),
                Modifier.padding(top = 6.dp), style = MaterialTheme.typography.bodySmall)

            Label(stringResource(R.string.settings_account))
            Text(context.getString(R.string.settings_server, repo.store.server ?: "", repo.store.username ?: ""), style = MaterialTheme.typography.bodySmall)
            OutlinedButton({ askOut = true }, Modifier.padding(vertical = 12.dp)) { Text(stringResource(R.string.auth_logout), color = MaterialTheme.colorScheme.error) }
            Text(context.getString(R.string.settings_version, BuildConfig.VERSION_NAME), Modifier.navigationBarsPadding().padding(bottom = 16.dp),
                style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
    pushLog?.let { log ->
        val text = log.joinToString("\n\n")
        AlertDialog(onDismissRequest = { pushLog = null },
            title = { Text(stringResource(R.string.pushlog_title)) },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    Text(stringResource(R.string.pushlog_hint), Modifier.padding(bottom = 12.dp), style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Text(text.ifEmpty { stringResource(R.string.pushlog_empty) }, style = MaterialTheme.typography.bodySmall)
                }
            },
            confirmButton = { TextButton({ pushLog = null }) { Text(stringResource(R.string.common_close)) } },
            dismissButton = {
                if (log.isNotEmpty()) TextButton({
                    context.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text), null))
                }) { Text(stringResource(R.string.pushlog_share)) }
            })
    }
    if (askOut) {
        AlertDialog(onDismissRequest = { askOut = false },
            text = { Text(stringResource(R.string.logout_ask)) },
            confirmButton = { TextButton({ askOut = false; scope.launch { repo.signOut(); signedOut() } }) {
                Text(stringResource(R.string.auth_logout), color = MaterialTheme.colorScheme.error) } },
            dismissButton = { TextButton({ askOut = false }) { Text(stringResource(R.string.common_cancel)) } })
    }
}
