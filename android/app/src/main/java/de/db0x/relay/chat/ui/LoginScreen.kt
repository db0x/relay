package de.db0x.relay.chat.ui

// Anmelden bei Relay: Adresse, Name, Passwort — bei Bedarf der Code der
// zweiten Stufe. Dasselbe Passwort oeffnet danach den Chat-Schluessel.

import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import de.db0x.relay.chat.R
import de.db0x.relay.chat.RelayApp
import de.db0x.relay.chat.net.LoginResult
import de.db0x.relay.chat.net.RelayApi
import de.db0x.relay.chat.push.Fcm
import kotlinx.coroutines.launch

@Composable
private fun Frame(content: @Composable () -> Unit) {
    Column(
        Modifier.fillMaxSize().safeDrawingPadding().imePadding().verticalScroll(rememberScrollState()).padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Spacer(Modifier.height(32.dp))
        Image(painterResource(R.drawable.ic_logo), null, Modifier.size(96.dp))
        Column(Modifier.widthIn(max = 420.dp).fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(12.dp)) { content() }
    }
}

@Composable
fun LoginScreen(notice: String?, onDone: () -> Unit) {
    val context = LocalContext.current
    val repo = remember { RelayApp.repo(context) }
    val scope = rememberCoroutineScope()
    // Schema und Rest getrennt: "https://" steht fest vor dem Feld, getippt wird
    // nur der Rest. Tippt jemand doch ein Schema, wandert es in die Vorsilbe.
    val saved = remember { RelayApi.splitScheme(repo.store.server ?: "") }
    var scheme by remember { mutableStateOf(saved.first ?: "https") }
    var field by remember { mutableStateOf(TextFieldValue(saved.second)) }
    var name by remember { mutableStateOf(repo.store.username ?: "") }
    var password by remember { mutableStateOf("") }
    var code by remember { mutableStateOf("") }
    var needCode by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf(notice) }

    fun handle(r: LoginResult) {
        busy = false
        when (r) {
            LoginResult.Ok -> { Fcm.register(repo::setFcmToken); onDone() }
            LoginResult.NeedCode -> { needCode = true; error = null }
            is LoginResult.InBrowser -> error = context.getString(if (r.what == "2fa") R.string.login_inBrowser_2fa else R.string.login_inBrowser_password)
            is LoginResult.Failed -> error = r.message ?: context.getString(R.string.auth_err_failed)
        }
    }

    fun submit() {
        if (busy) return
        error = null
        if (needCode) {
            if (code.isBlank()) return
            busy = true
            scope.launch { handle(repo.secondFactor(code)) }
            return
        }
        val base = repo.api.normalize("$scheme://${field.text}") ?: run { error = context.getString(R.string.login_badServer); return }
        if (name.isBlank() || password.isEmpty()) return
        RelayApi.splitScheme(base).let { (s, rest) -> scheme = s ?: "https"; field = TextFieldValue(rest, TextRange(rest.length)) }
        busy = true
        scope.launch { handle(repo.signIn(base, name.trim(), password)) }
    }

    Frame {
        Text(stringResource(if (needCode) R.string.twofa_title else R.string.auth_title), style = MaterialTheme.typography.headlineSmall,
            fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 8.dp))
        if (!needCode) {
            OutlinedTextField(field, { typed ->
                val (s, rest) = RelayApi.splitScheme(typed.text)
                if (s != null) scheme = s
                // Unveraendert durchreichen, sonst verliert die Tastatur ihr Wort;
                // gekuerzt: Cursor ans Ende, damit weiter Getipptes nicht verloren geht
                field = if (rest == typed.text) typed else TextFieldValue(rest, TextRange(rest.length))
            }, Modifier.fillMaxWidth(), label = { Text(stringResource(R.string.login_server)) },
                prefix = { Text("$scheme://", color = MaterialTheme.colorScheme.onSurfaceVariant) },
                placeholder = { Text(stringResource(R.string.login_server_hint)) }, singleLine = true, enabled = !busy,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Next,
                    capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false))
            OutlinedTextField(name, { name = it }, Modifier.fillMaxWidth(), label = { Text(stringResource(R.string.auth_name)) },
                singleLine = true, enabled = !busy, keyboardOptions = KeyboardOptions(imeAction = ImeAction.Next))
            OutlinedTextField(password, { password = it }, Modifier.fillMaxWidth(), label = { Text(stringResource(R.string.auth_password)) },
                singleLine = true, enabled = !busy, visualTransformation = PasswordVisualTransformation(),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Go),
                keyboardActions = KeyboardActions(onGo = { submit() }))
            Text(stringResource(R.string.login_e2e), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        } else {
            Text(stringResource(R.string.login_code_hint), style = MaterialTheme.typography.bodyMedium)
            OutlinedTextField(code, { code = it }, Modifier.fillMaxWidth(), label = { Text(stringResource(R.string.login_code)) },
                singleLine = true, enabled = !busy,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number, imeAction = ImeAction.Go),
                keyboardActions = KeyboardActions(onGo = { submit() }))
        }
        error?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium) }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Button(::submit, enabled = !busy) { Text(stringResource(if (needCode) R.string.common_next else R.string.auth_login)) }
            if (needCode && !busy) TextButton({ needCode = false; code = "" }) { Text(stringResource(R.string.common_cancel)) }
            if (busy) {
                CircularProgressIndicator(Modifier.size(22.dp), strokeWidth = 2.dp)
                Text(stringResource(R.string.login_opening), style = MaterialTheme.typography.bodySmall)
            }
        }
    }
}

/** Der Schluessel dieses Geraets passt nicht mehr zum Konto: mit dem Passwort neu oeffnen. */
@Composable
fun UnlockScreen(onSignOut: () -> Unit) {
    val context = LocalContext.current
    val repo = remember { RelayApp.repo(context) }
    val scope = rememberCoroutineScope()
    var password by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    fun submit() {
        if (busy || password.isEmpty()) return
        busy = true
        error = null
        scope.launch {
            if (!repo.unlock(password)) error = context.getString(R.string.chat_srv_badLogin)
            busy = false
        }
    }
    Frame {
        Text(stringResource(R.string.unlock_title), style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.SemiBold)
        Text(stringResource(R.string.app_unlockExisting), style = MaterialTheme.typography.bodyMedium)
        OutlinedTextField(password, { password = it }, Modifier.fillMaxWidth(), label = { Text(stringResource(R.string.chat_relayPw)) },
            singleLine = true, enabled = !busy, visualTransformation = PasswordVisualTransformation(),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Go),
            keyboardActions = KeyboardActions(onGo = { submit() }))
        error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Button(::submit, enabled = !busy) { Text(stringResource(R.string.chat_unlock)) }
            TextButton({ scope.launch { repo.signOut(); onSignOut() } }, enabled = !busy) { Text(stringResource(R.string.auth_logout)) }
            if (busy) CircularProgressIndicator(Modifier.size(22.dp), strokeWidth = 2.dp)
        }
    }
}
