package de.db0x.relay.chat.ui

// Ein Gespraech: Kopf, Verlauf, Eingabe — wie gespraech.js. Gelesen wird
// nur, was wirklich zu sehen ist: App vorn, Chat offen, Verlauf unten.

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.tween
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.calculateEndPadding
import androidx.compose.foundation.layout.calculateStartPadding
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.AttachFile
import androidx.compose.material.icons.filled.PhotoCamera
import androidx.compose.material.icons.filled.PhotoLibrary
import androidx.compose.material.icons.automirrored.filled.InsertDriveFile
import androidx.compose.material.icons.automirrored.filled.Reply
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withLink
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import de.db0x.relay.chat.R
import de.db0x.relay.chat.RelayApp
import de.db0x.relay.chat.data.Chat
import de.db0x.relay.chat.data.ChatFile
import de.db0x.relay.chat.data.ChatState
import de.db0x.relay.chat.data.Entry
import de.db0x.relay.chat.data.Pending
import de.db0x.relay.chat.data.chatTitle
import de.db0x.relay.chat.data.readCount
import de.db0x.relay.chat.data.tick
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlin.math.roundToInt

private const val RUN_MS = 5 * 60 * 1000L   // naeher beieinander = ein Block

/** Eine Zeile im Verlauf. */
private sealed interface Item {
    val key: String
    data class Day(val at: Long) : Item { override val key = "d$at" }
    data class Sys(val e: Entry) : Item { override val key = "s${e.seq}" }
    data class Msg(val e: Entry?, val p: Pending?, val first: Boolean, val last: Boolean) : Item {
        override val key = e?.let { "m${it.seq}" } ?: "p${p!!.ref}"
        val from get() = e?.from
        val at get() = e?.at ?: p!!.at
    }
    data object Start : Item { override val key = "start" }
    data object Older : Item { override val key = "older" }
}

private fun items(state: ChatState, chat: Chat): List<Item> {
    val log = state.logs[chat.id]
    val entries = log?.entries ?: emptyList()
    val me = state.me?.handle
    data class Raw(val e: Entry?, val p: Pending?) { val at get() = e?.at ?: p!!.at; val from get() = e?.from ?: me; val sys get() = e?.sys != null }
    val raw = entries.map { Raw(it, null) } + state.pending.values.filter { it.chat == chat.id }.sortedBy { it.at }.map { Raw(null, it) }
    val out = ArrayList<Item>()
    if (log?.more == true) out.add(Item.Older) else if (log?.loaded == true) out.add(Item.Start)
    var lastAt: Long? = null
    fun joins(a: Raw?, b: Raw?) = a != null && b != null && !a.sys && !b.sys && a.from == b.from && b.at - a.at < RUN_MS && sameDay(a.at, b.at)
    for (i in raw.indices) {
        val r = raw[i]
        if (lastAt == null || !sameDay(lastAt, r.at)) out.add(Item.Day(r.at))
        lastAt = r.at
        if (r.sys) { out.add(Item.Sys(r.e!!)); continue }
        out.add(Item.Msg(r.e, r.p, first = !joins(raw.getOrNull(i - 1), r), last = !joins(r, raw.getOrNull(i + 1))))
    }
    return out.asReversed()   // die Liste waechst von unten
}

/** Die Kamera-App des Geraets; circle selbst braucht so keine Kamera-Berechtigung. */
private object TakePhoto : ActivityResultContracts.TakePicture() {
    override fun createIntent(context: Context, input: Uri): Intent = super.createIntent(context, input).apply {
        clipData = ClipData.newRawUri(null, input)
        addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ConversationScreen(state: ChatState, id: String, go: (Screen) -> Unit, back: () -> Unit) {
    val context = LocalContext.current
    val repo = remember { RelayApp.repo(context) }
    val chat = state.chats[id]
    if (chat == null) {
        // Nach einem Neustart der App sind die Chats noch nicht da: warten statt zurueck zur Liste
        if (state.me != null) LaunchedEffect(Unit) { back() }
        else Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
        return
    }
    val me = state.me?.handle
    val title = chatTitle(context, chat, me, state.members)
    val partner = if (chat.isGroup) null else chat.members.firstOrNull { it != me }
    val list = remember(state.logs[id], state.pending, chat) { items(state, chat) }
    val listState = rememberLazyListState()
    var input by rememberSaveable(id) { mutableStateOf("") }
    // Gewaehlt, noch nicht gesendet, und was unter jedem stehen soll: gleich lange Listen
    var picked by rememberSaveable(id) { mutableStateOf(ArrayList<Uri>()) }
    var captions by rememberSaveable(id) { mutableStateOf(ArrayList<String>()) }
    fun add(got: List<Uri>) {
        if (got.isEmpty()) return
        // Was schon im Eingabefeld steht, wird die erste Unterschrift
        val first = input.trim().takeIf { picked.isEmpty() && it.length <= ChatFile.CAPTION_MAX } ?: ""
        captions = ArrayList(captions + got.mapIndexed { i, _ -> if (i == 0) first else "" })
        picked = ArrayList(picked + got)
    }
    val pickMedia = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia()) { add(it) }
    val pickFiles = rememberLauncherForActivityResult(ActivityResultContracts.GetMultipleContents()) { add(it) }
    fun media() = pickMedia.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageAndVideo))
    var attach by remember { mutableStateOf(false) }
    var photo by rememberSaveable(id) { mutableStateOf<Uri?>(null) }
    val shoot = rememberLauncherForActivityResult(TakePhoto) { ok ->
        photo?.let { if (ok) add(listOf(it)) else repo.files.discard(it) }
        photo = null
    }
    val hasCamera = remember { context.packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY) }
    var viewing by remember { mutableStateOf<ChatFile?>(null) }
    var quoting by rememberSaveable(id) { mutableStateOf<Long?>(null) }
    var reactTo by remember { mutableStateOf<Long?>(null) }
    var jumpTo by remember { mutableStateOf<Long?>(null) }
    var flash by remember { mutableStateOf<Long?>(null) }
    val focus = remember { FocusRequester() }
    val scope = rememberCoroutineScope()
    var askDelete by remember { mutableStateOf<Long?>(null) }

    DisposableEffect(id) {
        repo.openChat(id)
        onDispose { repo.setOpenChat(null) }
    }
    val atBottom by remember { derivedStateOf { listState.firstVisibleItemIndex <= 1 } }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(chat.seq, atBottom, state.logs[id]?.loaded) {
        if (atBottom && state.logs[id]?.loaded == true && lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) repo.markRead(id)
    }
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { if (atBottom) repo.markRead(id) }
    // Neue Nachricht und man ist unten: unten bleiben
    LaunchedEffect(list.size) { if (atBottom) listState.scrollToItem(0) }
    // Oben angekommen: aeltere holen
    val atTop by remember { derivedStateOf { listState.layoutInfo.visibleItemsInfo.lastOrNull()?.index == listState.layoutInfo.totalItemsCount - 1 } }
    LaunchedEffect(atTop, list.size) { if (atTop && state.logs[id]?.more == true) repo.loadMore(id) }

    // Zur zitierten Nachricht; was noch nicht geladen ist, wird Seite um Seite geholt
    LaunchedEffect(jumpTo, list) {
        val seq = jumpTo ?: return@LaunchedEffect
        val at = list.indexOfFirst { it.key == "m$seq" }
        val log = state.logs[id]
        if (at >= 0) {
            jumpTo = null
            // Nicht in diesem Effekt: er endet, sobald jumpTo leer ist
            scope.launch {
                flash = seq
                listState.animateScrollToItem(at, -listState.layoutInfo.viewportSize.height / 3)
                delay(900)
                flash = null
            }
        } else if (log?.more == true && (log.entries.firstOrNull()?.seq ?: 0) > seq) repo.loadMore(id)
        else jumpTo = null
    }
    // Die zitierte Nachricht wurde inzwischen geloescht
    LaunchedEffect(quoting, state.logs[id]) { quoting?.let { if (state.logs[id]?.loaded == true && state.entryOf(id, it)?.deleted != false) quoting = null } }

    val withoutKey = chat.members.filter { it != me && state.member(it)?.key == null }

    Scaffold(
        topBar = {
            TopAppBar(
                navigationIcon = { IconButton(back) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.chat_backToList)) } },
                title = {
                    Row(Modifier.clickable { go(Screen.Info(id)) }, verticalAlignment = Alignment.CenterVertically) {
                        Avatar(title, partner ?: chat.id, state.member(partner), size = 38.dp, group = chat.isGroup)
                        Spacer(Modifier.width(10.dp))
                        Column {
                            Text(title, maxLines = 1, overflow = TextOverflow.Ellipsis, fontWeight = FontWeight.SemiBold, fontSize = 17.sp)
                            val sub = if (!chat.isGroup) statusText(context, state.member(partner)) else {
                                val online = chat.members.count { it != me && state.member(it)?.online == true }
                                membersLine(chat.members.size) + if (online > 0) " · " + context.getString(R.string.chat_onlineCount, online) else ""
                            }
                            Text(sub, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
                        }
                    }
                },
            )
        },
    ) { pad ->
        // Das Muster reicht bis zum Bildschirmrand und bleibt stehen, wenn die Tastatur kommt
        val dir = LocalLayoutDirection.current
        Column(Modifier.padding(top = pad.calculateTopPadding()).then(if (repo.store.pattern) Modifier.chatPattern() else Modifier)
            .padding(start = pad.calculateStartPadding(dir), end = pad.calculateEndPadding(dir), bottom = pad.calculateBottomPadding())
            .consumeWindowInsets(pad).imePadding().fillMaxSize()) {
            if (!state.connected) ConnectionBanner()
            if (withoutKey.isNotEmpty()) {
                val names = withoutKey.joinToString(", ") { nameOf(context, state, it) }
                Text(if (withoutKey.size == 1) context.getString(R.string.chat_noKeyOne, names) else context.getString(R.string.chat_noKeyMany, names),
                    Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surface).background(Color(0x33F59E0B)).padding(12.dp), style = MaterialTheme.typography.bodySmall)
            }
            LazyColumn(Modifier.weight(1f).fillMaxWidth(), state = listState, reverseLayout = true,
                contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 10.dp, vertical = 8.dp)) {
                items(list, key = { it.key }) { item ->
                    when (item) {
                        is Item.Day -> Centered { Pill(dayLabel(context, item.at), bold = true) }
                        is Item.Sys -> Centered { Text(systemText(context, state, item.e), style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center) }
                        Item.Start -> Centered {
                            Text("🔒 " + stringResource(R.string.chat_e2eStart), Modifier.clip(RoundedCornerShape(8.dp))
                                .background(MaterialTheme.colorScheme.surface).background(Color(0x22F59E0B)).padding(10.dp), style = MaterialTheme.typography.bodySmall, textAlign = TextAlign.Center)
                        }
                        Item.Older -> Centered { Text(stringResource(R.string.chat_loadingOlder), style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant) }
                        is Item.Msg -> Bubble(state, chat, item, flash = flash != null && flash == item.e?.seq,
                            onRetry = { repo.retry(it) }, onDelete = { askDelete = it }, onImage = { viewing = it }, onJump = { jumpTo = it },
                            onReact = { seq, emoji -> if (emoji != null) repo.react(id, seq, emoji) else reactTo = seq },
                            onQuote = { quoting = it; scope.launch { delay(100); runCatching { focus.requestFocus() } } })
                    }
                }
            }
            Typing(state, id)
            quoting?.let { QuoteBar(state, id, it) { quoting = null } }
            Row(Modifier.fillMaxWidth().navigationBarsPadding().padding(8.dp), verticalAlignment = Alignment.Bottom) {
                OutlinedTextField(input, {
                    input = it.take(state.textMax)
                    if (it.isNotBlank()) repo.typing(id)
                }, Modifier.weight(1f).focusRequester(focus), enabled = !state.locked, maxLines = 6, shape = RoundedCornerShape(22.dp),
                    colors = OutlinedTextFieldDefaults.colors(focusedContainerColor = MaterialTheme.colorScheme.surface,
                        unfocusedContainerColor = MaterialTheme.colorScheme.surface, disabledContainerColor = MaterialTheme.colorScheme.surface),
                    placeholder = { Text(stringResource(if (state.locked) R.string.chat_inputLocked else R.string.chat_input)) },
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                    leadingIcon = if (state.fileMaxMb > 0 && !state.locked) ({
                        Box {
                            IconButton({ attach = true }) { Icon(Icons.Default.AttachFile, stringResource(R.string.chat_file_attach)) }
                            DropdownMenu(attach, { attach = false }) {
                                DropdownMenuItem({ Text(stringResource(R.string.attach_media)) }, { attach = false; media() },
                                    leadingIcon = { Icon(Icons.Default.PhotoLibrary, null) })
                                DropdownMenuItem({ Text(stringResource(R.string.attach_files)) }, { attach = false; pickFiles.launch("*/*") },
                                    leadingIcon = { Icon(Icons.AutoMirrored.Filled.InsertDriveFile, null) })
                            }
                        }
                    }) else null,
                    // Beim Tippen macht die Kamera dem Text Platz
                    trailingIcon = if (hasCamera && input.isEmpty() && state.fileMaxMb > 0 && !state.locked) ({
                        IconButton({
                            val to = repo.files.newPhoto()
                            photo = to
                            try { shoot.launch(to) } catch (e: ActivityNotFoundException) {
                                photo = null
                                Toast.makeText(context, R.string.camera_noApp, Toast.LENGTH_LONG).show()
                            }
                        }) { Icon(Icons.Default.PhotoCamera, stringResource(R.string.camera_take)) }
                    }) else null)
                Spacer(Modifier.width(8.dp))
                FilledIconButton({
                    val text = input.trim()
                    if (text.isNotEmpty()) { repo.sendText(id, text, quoting); input = "" }
                    quoting = null
                }, Modifier.size(52.dp), enabled = !state.locked && input.isNotBlank(),
                    colors = IconButtonDefaults.filledIconButtonColors(disabledContainerColor = MaterialTheme.colorScheme.surfaceVariant)) {
                    Icon(Icons.AutoMirrored.Filled.Send, stringResource(R.string.chat_send))
                }
            }
        }
    }
    reactTo?.let { seq -> EmojiSheet({ reactTo = null }) { repo.react(id, seq, it); reactTo = null } }
    if (picked.isNotEmpty()) SendPreview(title, picked, captions,
        onCaption = { i, s -> captions = ArrayList(captions).apply { set(i, s) } },
        onRemove = { i -> repo.files.discard(picked[i]); captions = ArrayList(captions).apply { removeAt(i) }; picked = ArrayList(picked).apply { removeAt(i) } },
        onMore = { media() },
        onCancel = { picked.forEach(repo.files::discard); picked = ArrayList(); captions = ArrayList() },
        onSend = {
            repo.sendFiles(id, picked.zip(captions), quoting)
            // Ein zu langer Text war nicht uebernommen worden und bleibt stehen
            if (input.trim().length <= ChatFile.CAPTION_MAX) input = ""
            picked = ArrayList(); captions = ArrayList(); quoting = null
        })
    viewing?.let { ImageViewer(id, it) { viewing = null } }
    askDelete?.let { seq ->
        AlertDialog(onDismissRequest = { askDelete = null },
            text = { Text(stringResource(R.string.chat_deleteAsk)) },
            confirmButton = { TextButton({ repo.delete(id, seq); askDelete = null }) { Text(stringResource(R.string.common_delete), color = MaterialTheme.colorScheme.error) } },
            dismissButton = { TextButton({ askDelete = null }) { Text(stringResource(R.string.common_cancel)) } })
    }
}

@Composable
private fun Centered(content: @Composable () -> Unit) {
    Box(Modifier.fillMaxWidth().padding(vertical = 8.dp, horizontal = 24.dp), contentAlignment = Alignment.Center) { content() }
}

@Composable
private fun Pill(text: String, bold: Boolean = false) {
    Text(text, Modifier.clip(RoundedCornerShape(12.dp)).background(MaterialTheme.colorScheme.surfaceVariant).padding(horizontal = 10.dp, vertical = 3.dp),
        style = MaterialTheme.typography.labelMedium, fontWeight = if (bold) FontWeight.SemiBold else FontWeight.Normal)
}

private val URL = Regex("""\bhttps?://[^\s<>"]+[^\s<>".,;:!?)\]}'»“]""")

private fun linkify(text: String, color: Color): AnnotatedString = buildAnnotatedString {
    var at = 0
    for (m in URL.findAll(text)) {
        append(text.substring(at, m.range.first))
        withLink(LinkAnnotation.Url(m.value, TextLinkStyles(SpanStyle(color = color, textDecoration = TextDecoration.Underline)))) { append(m.value) }
        at = m.range.last + 1
    }
    append(text.substring(at))
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun Bubble(state: ChatState, chat: Chat, item: Item.Msg, flash: Boolean, onRetry: (String) -> Unit, onDelete: (Long) -> Unit,
    onImage: (ChatFile) -> Unit, onJump: (Long) -> Unit, onReact: (Long, String?) -> Unit, onQuote: (Long) -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val me = state.me?.handle
    val mine = item.p != null || item.from == me
    val e = item.e
    val p = item.p
    var menu by remember { mutableStateOf(false) }
    val file = p?.file ?: e?.takeIf { !it.deleted }?.let { state.fileOf(chat.id, it.seq) }
    var opening by remember { mutableStateOf(false) }

    val text: String? = when {
        p != null -> p.text
        e!!.deleted -> null
        else -> state.textOf(chat.id, e.seq)
    }
    val note: String? = when {
        p != null -> null
        e!!.deleted -> context.getString(R.string.chat_msgDeleted)
        !state.hasText(chat.id, e.seq) -> if (state.locked) "🔒 " + context.getString(R.string.chat_keyLocked) else "…"
        text == null -> "🔒 " + context.getString(R.string.chat_notForYou)
        else -> null
    }
    val quote = p?.quote ?: e?.takeIf { !it.deleted }?.let { state.quoteOf(chat.id, it.seq) }
    val reactions = e?.takeIf { !it.deleted }?.let { state.reactionsOf(chat.id, it.seq) } ?: emptyMap()
    /** Reagieren und zitieren geht nur bei dem, was man lesen kann. */
    val canAnswer = e != null && note == null && text != null && state.canReact && !state.locked
    val big = file == null && quote == null && text != null && note == null && emojiOnly(text)
    val bubbleColor = when {
        p?.failed == true -> Color(0xFFFEF2F2)
        big -> Color.Transparent
        mine -> Brand
        else -> MaterialTheme.colorScheme.surfaceVariant
    }
    val ink = when {
        p?.failed == true -> Color(0xFF991B1B)
        big -> MaterialTheme.colorScheme.onSurface
        mine -> Color.White
        else -> MaterialTheme.colorScheme.onSurface
    }
    val r = 18.dp; val tight = 5.dp
    val shape = if (mine) RoundedCornerShape(r, if (item.first) r else tight, if (item.last) r else tight, r)
    else RoundedCornerShape(if (item.first) r else tight, r, r, if (item.last) r else tight)

    // Nach rechts wischen zitiert
    var drag by remember { mutableFloatStateOf(0f) }
    val reach = with(LocalDensity.current) { 56.dp.toPx() }
    val haptic = LocalHapticFeedback.current
    val glow by animateColorAsState(if (flash) MaterialTheme.colorScheme.primary.copy(alpha = .22f) else Color.Transparent, tween(400), label = "glow")

    Box(Modifier.fillMaxWidth().background(glow, RoundedCornerShape(12.dp)).draggable(
        rememberDraggableState { d ->
            val to = (drag + d).coerceIn(0f, reach * 1.2f)
            if (drag < reach && to >= reach) haptic.performHapticFeedback(HapticFeedbackType.GestureThresholdActivate)
            drag = to
        }, Orientation.Horizontal, enabled = canAnswer,
        onDragStopped = { if (drag >= reach) onQuote(e!!.seq); animate(drag, 0f) { v, _ -> drag = v } })) {
    if (drag > 0f) Icon(Icons.AutoMirrored.Filled.Reply, null, Modifier.align(Alignment.CenterStart).padding(start = 8.dp).size(22.dp)
        .alpha((drag / reach).coerceAtMost(1f)), tint = MaterialTheme.colorScheme.primary)
    Column(Modifier.fillMaxWidth().offset { IntOffset(drag.roundToInt(), 0) }.padding(top = if (item.first) 6.dp else 1.dp),
        horizontalAlignment = if (mine) Alignment.End else Alignment.Start) {
        if (chat.isGroup && !mine && item.first) {
            Text(nameOf(context, state, item.from), Modifier.padding(start = 12.dp, bottom = 2.dp), fontSize = 12.sp, fontWeight = FontWeight.SemiBold,
                color = Color.hsl(hueOf(item.from ?: ""), .55f, .42f))
        }
        Box {
            Column(Modifier.widthIn(max = 300.dp).clip(shape).background(bubbleColor)
                .combinedClickable(
                    onClick = {
                        when {
                            p?.failed == true -> onRetry(p.ref)
                            p != null || file == null || opening -> {}
                            file.shown -> onImage(file)
                            else -> { opening = true; scope.launch { try { openFile(context, chat.id, file) } finally { opening = false } } }
                        }
                    },
                    onLongClick = { if (p == null && !e!!.deleted) menu = true })
                .alpha(if (p != null && !p.failed) .6f else 1f)
                .padding(horizontal = if (big || file != null) 4.dp else 12.dp, vertical = if (big) 2.dp else if (file != null) 4.dp else 7.dp)) {
                if (quote != null) Quote(state, chat.id, quote, if (mine) ink else null, 2,
                    Modifier.padding(bottom = 5.dp).clip(RoundedCornerShape(7.dp)).clickable { onJump(quote) }.background(ink.copy(alpha = if (mine) .18f else .07f)))
                if (note != null) Text(note, color = ink.copy(alpha = .75f), fontStyle = FontStyle.Italic)
                // So breit wie das Bild, die Unterschrift bricht darunter um
                else if (file != null) Column(Modifier.width(IntrinsicSize.Min)) {
                    FileBody(chat.id, file, ink, ready = p == null, busy = opening)
                    if (file.caption.isNotEmpty()) Text(linkify(file.caption, if (mine) ink else MaterialTheme.colorScheme.primary),
                        Modifier.widthIn(min = 180.dp).padding(start = 8.dp, end = 8.dp, top = 6.dp), color = ink, fontSize = 16.sp, lineHeight = 21.sp)
                }
                else Text(linkify(text ?: "", if (mine) ink else MaterialTheme.colorScheme.primary), color = ink, fontSize = if (big) 36.sp else 16.sp,
                    lineHeight = if (big) 40.sp else 21.sp)
                Row(Modifier.align(Alignment.End).padding(horizontal = if (file != null) 6.dp else 0.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                    val meta = if (big) MaterialTheme.colorScheme.onSurfaceVariant else ink.copy(alpha = .72f)
                    Text(clock(item.at), fontSize = 11.sp, color = meta)
                    when {
                        p?.failed == true -> Text(" · " + stringResource(R.string.chat_failed), fontSize = 11.sp, color = meta)
                        p != null -> Text(" · " + (p.progress?.let { stringResource(R.string.chat_file_uploading, "$it") } ?: stringResource(R.string.chat_sending)), fontSize = 11.sp, color = meta)
                        mine && !e!!.deleted -> {
                            val t = chat.tick(me ?: "", e.seq)
                            val label = if (chat.isGroup && t != de.db0x.relay.chat.data.Tick.READ) chat.readCount(me ?: "", e.seq).takeIf { it > 0 }
                                ?.let { stringResource(R.string.chat_tick_got) + " · " + context.getString(R.string.chat_seenBy, it) } else null
                            Ticks(t, onBubble = !big, base = meta, label = label)
                        }
                    }
                }
            }
            DropdownMenu(menu, { menu = false }) {
                if (canAnswer) {
                    QuickReactions(reactions[me]) { emoji -> menu = false; onReact(e!!.seq, emoji) }
                    if (chat.isGroup && reactions.isNotEmpty()) WhoReacted(state, reactions)
                    DropdownMenuItem({ Text(stringResource(R.string.chat_quote)) }, { menu = false; onQuote(e!!.seq) })
                }
                if (file != null) {
                    DropdownMenuItem({ Text(stringResource(R.string.chat_file_open)) }, {
                        menu = false
                        if (file.shown) onImage(file) else scope.launch { openFile(context, chat.id, file) }
                    })
                    DropdownMenuItem({ Text(stringResource(R.string.common_download)) }, { menu = false; scope.launch { saveFile(context, chat.id, file) } })
                }
                val copy = if (file != null) file.caption.ifEmpty { null } else text?.takeIf { note == null }
                if (copy != null) DropdownMenuItem({ Text(stringResource(R.string.chat_copy)) }, {
                    context.getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("", copy))
                    Toast.makeText(context, context.getString(R.string.chat_copied), Toast.LENGTH_SHORT).show()
                    menu = false
                })
                if (mine && e != null) DropdownMenuItem({ Text(stringResource(R.string.msg_delete), color = MaterialTheme.colorScheme.error) }, {
                    menu = false; onDelete(e.seq)
                })
            }
        }
        if (reactions.isNotEmpty()) ReactionChips(reactions, me) { menu = true }
    }
    }
}

@Composable
private fun Typing(state: ChatState, id: String) {
    val context = LocalContext.current
    val who = state.typing[id]?.filterValues { it > System.currentTimeMillis() }?.keys?.toList() ?: emptyList()
    val text = when (who.size) {
        0 -> ""
        1 -> context.getString(R.string.chat_typingOne, nameOf(context, state, who[0]))
        2 -> context.getString(R.string.chat_typingTwo, nameOf(context, state, who[0]), nameOf(context, state, who[1]))
        else -> context.getString(R.string.chat_typingMany)
    }
    Text(text, Modifier.padding(horizontal = 18.dp).fillMaxWidth(), style = MaterialTheme.typography.bodySmall,
        fontStyle = FontStyle.Italic, color = MaterialTheme.colorScheme.onSurfaceVariant, minLines = 1)
}
