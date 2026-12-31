package de.db0x.relay.chat.data

// Der Chat ohne Oberflaeche: Verbindung zu circle, was die App weiss, und
// alles, was man tun kann. Entspricht zustand.js + chat.js im Browser
// (backend/public/js/chat). Der Zustand lebt in EINEM StateFlow; geaendert
// wird er nur auf einem eigenen Ein-Faden-Dispatcher, die Oberflaeche liest.
//
// Klartext gibt es nur im Speicher (texts) — nirgends abgelegt; Ausnahme sind
// geoeffnete Dateien, siehe Files.kt.

import android.content.Context
import android.net.Uri
import de.db0x.relay.chat.R
import de.db0x.relay.chat.e2e.AccountKey
import de.db0x.relay.chat.e2e.E2e
import de.db0x.relay.chat.e2e.Envelope
import de.db0x.relay.chat.e2e.Opened
import de.db0x.relay.chat.e2e.Recipient
import de.db0x.relay.chat.net.AppVersion
import de.db0x.relay.chat.net.LoginResult
import de.db0x.relay.chat.net.RelayApi
import de.db0x.relay.chat.net.SessionLost
import de.db0x.relay.chat.push.CatchUp
import de.db0x.relay.chat.push.News
import de.db0x.relay.chat.push.Notifier
import de.db0x.relay.chat.push.PushLog
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.SerializationException
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.io.IOException
import java.security.SecureRandom

data class ChatState(
    val connected: Boolean = false,
    val me: Me? = null,
    val members: Map<String, Member> = emptyMap(),
    val chats: Map<String, Chat> = emptyMap(),
    val logs: Map<String, Log> = emptyMap(),
    /** "chat:seq" -> Klartext; null = laesst sich nicht oeffnen. Fehlt der Eintrag: noch nicht entschluesselt. */
    val texts: Map<String, String?> = emptyMap(),
    val pending: Map<String, Pending> = emptyMap(),
    /** Chat -> (Handle -> bis wann er tippt) */
    val typing: Map<String, Map<String, Long>> = emptyMap(),
    /** Kein Schluessel auf dem Geraet (oder er passt nicht mehr): Passwort noetig. */
    val locked: Boolean = false,
    /** "chat:seq" -> die Datei, die diese Nachricht traegt (texts nennt dann nur ihren Namen). */
    val files: Map<String, ChatFile> = emptyMap(),
    /** "chat:seq" -> Nummer der Nachricht, auf die diese antwortet. */
    val quotes: Map<String, Long> = emptyMap(),
    /** "chat:seq" -> (Handle -> Emoji) */
    val reactions: Map<String, Map<String, String>> = emptyMap(),
    /** "chat:seq" -> zitierte Nachricht ausserhalb des Geladenen; null = angefragt oder nicht mehr da. */
    val extra: Map<String, Entry?> = emptyMap(),
    /** Der Server kennt Reaktionen und Zitate. */
    val canReact: Boolean = false,
    /** Groesste Datei in MB; 0 = der Server kennt keine Dateien im Chat. */
    val fileMaxMb: Int = 0,
    val textMax: Int = 4000,
    val groupMax: Int = 32,
    val keepDays: Int = 0,
    /** Die neuere App-Version, die in Relay bereitliegt; null = diese ist aktuell. */
    val update: AppVersion? = null,
    /** Sie wird gerade geladen: Prozent, sonst null. */
    val updateProgress: Int? = null,
) {
    fun member(h: String?) = h?.let { members[it] }
    fun textOf(chat: String, seq: Long) = texts["$chat:$seq"]
    fun fileOf(chat: String, seq: Long) = files["$chat:$seq"]
    fun quoteOf(chat: String, seq: Long) = quotes["$chat:$seq"]
    fun reactionsOf(chat: String, seq: Long) = reactions["$chat:$seq"] ?: emptyMap()
    fun entryOf(chat: String, seq: Long) = logs[chat]?.entries?.find { it.seq == seq } ?: extra["$chat:$seq"]
    fun hasText(chat: String, seq: Long) = texts.containsKey("$chat:$seq")
}

/** Einmalige Ereignisse fuer die Oberflaeche. */
sealed interface ChatEvent {
    data class Error(val key: String) : ChatEvent
    /** Ein fertiger Satz. */
    data class Notice(val text: String) : ChatEvent
    data class Opened(val chat: String) : ChatEvent
    data object SessionLost : ChatEvent
    /** Die neue App ist geladen und kann installiert werden. */
    data class UpdateReady(val apk: java.io.File) : ChatEvent
    data object UpdateFailed : ChatEvent
}

@OptIn(ExperimentalCoroutinesApi::class)
class ChatRepo(private val context: Context, val store: Store, val api: RelayApi, private val notifier: Notifier) {
    private val main = Dispatchers.Default.limitedParallelism(1)
    private val scope = CoroutineScope(SupervisorJob() + main)

    private val _state = MutableStateFlow(ChatState())
    val state: StateFlow<ChatState> = _state
    private val _events = MutableSharedFlow<ChatEvent>(extraBufferCapacity = 16)
    val events: SharedFlow<ChatEvent> = _events

    private var key: AccountKey? = null
    @Volatile var foreground = false; private set
    /** Der Chat, der gerade auf dem Schirm ist (fuer Gelesen und Benachrichtigungen). */
    @Volatile var openChat: String? = null; private set
    var fcmAvailable = false; private set

    // ---------------------------------------------------------------- Verbindung
    private var ws: WebSocket? = null
    private var open = false
    private var failures = 0
    private var retryJob: Job? = null
    private var idleJob: Job? = null
    private val queue = ArrayList<String>()
    private var lostAt = 0L

    private fun post(block: suspend () -> Unit) { scope.launch { block() } }

    fun connect() = post {
        if (ws != null || !store.signedIn) return@post
        retryJob?.cancel()
        val req = Request.Builder().url(api.socketUrl()).build()
        ws = api.http.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) = post {
                if (webSocket !== ws) return@post
                open = true
                failures = 0
                for (m in queue) webSocket.send(m)
                queue.clear()
            }
            override fun onMessage(webSocket: WebSocket, text: String) = post {
                if (webSocket !== ws) return@post
                val msg = runCatching { json.parseToJsonElement(text).jsonObject }.getOrNull() ?: return@post
                runCatching { handle(msg) }.onFailure { android.util.Log.e("relay-chat", "Nachricht ${msg["t"]}", it) }
            }
            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = post { closed(webSocket, code, null) }
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = post { closed(webSocket, 0, response) }
        })
    }

    private suspend fun closed(socket: WebSocket, code: Int, response: Response?) {
        if (socket !== ws) return
        ws = null
        if (open) lostAt = System.currentTimeMillis() else failures++
        open = false
        _state.update { it.copy(connected = false) }
        // Ohne gueltige Sitzung lehnt Relay den WebSocket ab — warum, erfaehrt
        // er nicht. Eine HTTP-Anfrage schon.
        if (code == 4001 || response?.code == 401 || failures >= 2) {
            val valid = runCatching { api.sessionValid() }.getOrDefault(true)
            if (!valid) { sessionLost(); return }
        }
        if (!foreground) return
        retryJob = scope.launch {
            delay(1000L * (1 shl minOf(failures, 4)))
            connect()
        }
    }

    fun disconnect() = post {
        retryJob?.cancel()
        val s = ws
        ws = null
        open = false
        s?.close(1000, null)
        _state.update { it.copy(connected = false) }
    }

    private fun send(obj: JsonObject) {
        val text = obj.toString()
        val s = ws
        if (s != null && open) s.send(text) else { queue.add(text); connect() }
    }

    /** App vorn oder hinten (ProcessLifecycleOwner). Hinten: abwesend, kurz darauf getrennt — dann uebernimmt FCM. */
    fun setForeground(on: Boolean) = post {
        foreground = on
        idleJob?.cancel()
        if (on) {
            if (store.signedIn) {
                if (ws == null) connect() else if (open) send(obj("presence") { put("idle", false) })
            }
        } else {
            if (open) send(obj("presence") { put("idle", true) })
            idleJob = scope.launch { delay(20_000); if (!foreground) disconnect() }
        }
    }

    private val updater = Updater(context, api)
    val files = Files(context, api)
    init { scope.launch(Dispatchers.IO) { updater.cleanUp(); files.cleanUp(all = false) } }

    /** Die neue App laden; danach meldet UpdateReady, dass Android installieren kann. */
    fun loadUpdate() = post {
        val v = _state.value.update ?: return@post
        if (_state.value.updateProgress != null) return@post
        _state.update { it.copy(updateProgress = 0) }
        val apk = withContext(Dispatchers.IO) {
            runCatching { updater.fetch(v.code) { p -> _state.update { it.copy(updateProgress = p) } } }
                .onFailure { android.util.Log.w("relay-chat", "Update", it) }.getOrNull()
        }
        _state.update { it.copy(updateProgress = null) }
        _events.tryEmit(if (apk != null) ChatEvent.UpdateReady(apk) else ChatEvent.UpdateFailed)
    }

    fun setOpenChat(id: String?) { openChat = id; if (id != null) notifier.cancel(id) }

    // ------------------------------------------------------------------ Server
    private inline fun obj(t: String, fill: kotlinx.serialization.json.JsonObjectBuilder.() -> Unit = {}) =
        buildJsonObject { put("t", t); fill() }

    private fun JsonObject.str(k: String) = (this[k] as? JsonPrimitive)?.contentOrNull
    private fun <T> JsonElement.as_(s: kotlinx.serialization.KSerializer<T>): T = json.decodeFromJsonElement(s, this)

    private suspend fun handle(msg: JsonObject) {
        when (msg.str("t")) {
            "hello" -> hello(msg)
            "members" -> setMembers(msg["members"]!!.as_(ListSerializer(Member.serializer())))
            "chats" -> {
                val list = msg["chats"]!!.as_(ListSerializer(Chat.serializer()))
                _state.update { s -> s.copy(chats = list.associateBy { it.id }) }
                store.chats = list
            }
            "chat" -> {
                val c = msg["chat"]!!.as_(Chat.serializer())
                _state.update { s -> s.copy(chats = s.chats + (c.id to c)) }
                c.last?.let { decryptOne(c.id, it) }
                if (c.unread == 0) notifier.cancel(c.id)
            }
            "chatGone" -> {
                val id = msg.str("chat") ?: return
                _state.update { s -> s.copy(chats = s.chats - id, logs = s.logs - id) }
                notifier.cancel(id)
            }
            "opened" -> msg.str("chat")?.let { _events.tryEmit(ChatEvent.Opened(it)) }
            "history" -> history(msg)
            "msg" -> incoming(msg)
            "deleted" -> {
                val id = msg.str("chat") ?: return
                val seq = (msg["seq"] as? JsonPrimitive)?.longOrNull ?: return
                _state.value.fileOf(id, seq)?.let { files.forget(it.id) }
                _state.update { s0 ->
                    val k = "$id:$seq"
                    val s = s0.copy(reactions = s0.reactions - k,
                        extra = s0.extra[k]?.let { s0.extra + (k to it.copy(env = null, re = null, deleted = true)) } ?: s0.extra)
                    val l = s.logs[id] ?: return@update s
                    s.copy(files = s.files - k, logs = s.logs + (id to l.copy(entries = l.entries.map { if (it.seq == seq) it.copy(env = null, re = null, deleted = true) else it })))
                }
            }
            "reaction" -> {
                val id = msg.str("chat") ?: return
                val seq = (msg["seq"] as? JsonPrimitive)?.longOrNull ?: return
                val from = msg.str("from") ?: return
                val env = (msg["env"] as? JsonObject)?.as_(Envelope.serializer())
                val old = _state.value.logs[id]?.entries?.find { it.seq == seq && !it.deleted } ?: return
                val re = (old.re ?: emptyMap()) - from
                val entry = old.copy(re = if (env != null) re + (from to env) else re)
                _state.update { s ->
                    val l = s.logs[id] ?: return@update s
                    s.copy(logs = s.logs + (id to l.copy(entries = l.entries.map { if (it.seq == seq) entry else it })))
                }
                readReactions(id, entry)
            }
            "entries" -> {
                val id = msg.str("chat") ?: return
                val got = msg["messages"]!!.as_(ListSerializer(Entry.serializer()))
                _state.update { s -> s.copy(extra = s.extra + got.associateBy { "$id:${it.seq}" }) }
                for (e in got) decryptOne(id, e)
            }
            "typing" -> {
                val id = msg.str("chat") ?: return
                val from = msg.str("from") ?: return
                val until = System.currentTimeMillis() + 5000
                _state.update { s -> s.copy(typing = s.typing + (id to ((s.typing[id] ?: emptyMap()) + (from to until)))) }
                scope.launch { delay(5100); pruneTyping() }
            }
            "profile" -> _state.update { s ->
                val me = s.me ?: return@update s
                s.copy(me = me.copy(name = msg.str("name") ?: me.name, avatar = msg.str("avatar"),
                    dnd = (msg["dnd"] as? JsonPrimitive)?.booleanOrNull ?: false,
                    away = (msg["away"] as? JsonPrimitive)?.booleanOrNull ?: false))
            }
            "error" -> {
                msg.str("ref")?.let { ref -> _state.update { s -> s.pending[ref]?.let { p -> s.copy(pending = s.pending + (ref to p.copy(failed = true))) } ?: s } }
                _events.tryEmit(ChatEvent.Error(msg.str("key") ?: "err.server"))
            }
        }
    }

    private suspend fun hello(msg: JsonObject) {
        val me = msg["me"]!!.as_(Me.serializer())
        val members = msg["members"]!!.as_(ListSerializer(Member.serializer()))
        val chats = msg["chats"]!!.as_(ListSerializer(Chat.serializer()))
        fcmAvailable = (msg["fcm"] as? JsonPrimitive)?.booleanOrNull ?: false
        store.handle = me.handle
        // Der Schluessel dieses Geraets — passt er noch zum Konto? (Nach einem
        // Passwort-Reset in Relay hat das Konto einen neuen.)
        if (key == null || key!!.pub != me.key) {
            key = store.loadKey(me.handle)?.takeIf { it.pub == me.key && it.kem == me.kem }
            if (key == null) store.dropKey()
        }
        _state.update { s ->
            s.copy(connected = true, me = me, chats = chats.associateBy { it.id }, locked = key == null,
                textMax = (msg["textMax"] as? JsonPrimitive)?.contentOrNull?.toIntOrNull() ?: s.textMax,
                groupMax = (msg["groupMax"] as? JsonPrimitive)?.contentOrNull?.toIntOrNull() ?: s.groupMax,
                keepDays = (msg["keepDays"] as? JsonPrimitive)?.contentOrNull?.toIntOrNull() ?: s.keepDays,
                canReact = (msg["react"] as? JsonPrimitive)?.booleanOrNull == true, extra = emptyMap(),
                // Nach einem Wiederanlauf koennte etwas gefehlt haben: Verlaeufe neu holen.
                logs = s.logs.mapValues { it.value.copy(loaded = false) },
                pending = s.pending.mapValues { (_, p) -> if (p.at < lostAt && p.progress == null) p.copy(failed = true) else p })
        }
        setMembers(members)
        store.chats = chats
        // Wer die App vor sich hat, sieht in der Liste, was es Neues gibt
        if (foreground) for (c in chats) c.last?.let { store.report(c.id, it.seq) }
        scope.launch {
            // Klappt die Frage nicht, bleibt der letzte Stand stehen
            runCatching { api.newerVersion() }.onSuccess { v -> _state.update { it.copy(update = v) } }
        }
        // Aelteres circle: keine Dateien, dann auch kein Knopf dafuer
        if ((msg["files"] as? JsonPrimitive)?.booleanOrNull == true) scope.launch {
            runCatching { api.fileMaxMb() }.onSuccess { mb -> _state.update { it.copy(fileMaxMb = mb) } }
        } else _state.update { it.copy(fileMaxMb = 0) }
        if (!foreground) send(obj("presence") { put("idle", true) })
        openChat?.let { if (it in _state.value.chats) send(obj("open") { put("chat", it) }) }
        store.fcmToken?.let { if (fcmAvailable) send(obj("push") { put("fcm", it) }) }
        for (c in chats) c.last?.let { decryptOne(c.id, it) }
    }

    private fun setMembers(list: List<Member>) {
        _state.update { s ->
            val mine = list.find { it.handle == s.me?.handle }
            s.copy(members = list.associateBy { it.handle },
                me = if (mine != null) s.me?.copy(name = mine.name, key = mine.key, kem = mine.kem, avatar = mine.avatar) else s.me)
        }
        store.members = list
    }

    private suspend fun history(msg: JsonObject) {
        val id = msg.str("chat") ?: return
        val entries = msg["messages"]!!.as_(ListSerializer(Entry.serializer()))
        val older = (msg["older"] as? JsonPrimitive)?.booleanOrNull == true
        val more = (msg["more"] as? JsonPrimitive)?.booleanOrNull == true
        _state.update { s ->
            val l = s.logs[id] ?: Log()
            val list = if (older) {
                val known = l.entries.map { it.seq }.toSet()
                entries.filter { it.seq !in known } + l.entries
            } else entries
            s.copy(logs = s.logs + (id to Log(list, more, loaded = true, asking = false)))
        }
        decryptAll(id, entries)
    }

    private suspend fun incoming(msg: JsonObject) {
        val id = msg.str("chat") ?: return
        val entry = msg["msg"]!!.as_(Entry.serializer())
        val ref = msg.str("ref")
        files.discard(_state.value.pending[ref]?.uri)   // angekommen, kein neuer Versuch mehr noetig
        _state.update { s ->
            val l = s.logs[id]
            val logs = if (l != null && l.loaded && l.entries.none { it.seq == entry.seq }) s.logs + (id to l.copy(entries = l.entries + entry)) else s.logs
            val typing = s.typing[id]?.let { t -> s.typing + (id to (t - (entry.from ?: ""))) } ?: s.typing
            s.copy(logs = logs, pending = if (ref != null) s.pending - ref else s.pending, typing = typing)
        }
        // Eigene Nachricht: der Text ist schon bekannt, Entschluesseln unnoetig.
        ref?.let { r -> pendingTexts.remove(r)?.let { t -> _state.update { s ->
            val k = "$id:${entry.seq}"
            s.copy(texts = s.texts + (k to t.text), quotes = if (t.quote != null) s.quotes + (k to t.quote) else s.quotes)
        } } }
        val text = decryptOne(id, entry)
        fetchQuoted(id)
        val s = _state.value
        if (entry.from != s.me?.handle && entry.sys == null && !entry.deleted) {
            // Hinten und FCM da: die Benachrichtigung kommt ueber FCM (doppelte faengt der Notifier ab).
            val visible = foreground && openChat == id
            if (!visible) showNotification(id, entry, text)
            store.report(id, entry.seq)
        }
    }

    private fun pruneTyping() {
        val now = System.currentTimeMillis()
        _state.update { s -> s.copy(typing = s.typing.mapValues { (_, m) -> m.filterValues { it > now } }.filterValues { it.isNotEmpty() }) }
    }

    // ---------------------------------------------------------------- Klartext
    private fun decryptOne(chat: String, e: Entry): String? {
        val k = "$chat:${e.seq}"
        _state.value.texts[k]?.let { return it }
        if (_state.value.texts.containsKey(k)) return null
        val env = e.env ?: return null
        val key = key ?: return null
        val (text, file, quote) = read(key, chat, env)
        _state.update { s -> s.copy(texts = s.texts + (k to text), files = if (file != null) s.files + (k to file) else s.files,
            quotes = if (quote != null) s.quotes + (k to quote) else s.quotes) }
        return text
    }

    /** Schon geoeffnete Reaktionen; der Platz (Chat und Nachricht) gehoert zum Schluessel, weil die Reaktion daran gebunden ist. */
    private val openedReactions = HashMap<String, String>()

    private fun readReactions(chat: String, e: Entry) {
        val key = key ?: return
        val k = "$chat:${e.seq}"
        val found = LinkedHashMap<String, String>()
        for ((handle, env) in e.re ?: emptyMap()) {
            val id = "$k:${env.iv}:${env.ct}"
            val emoji = openedReactions[id] ?: E2e.decryptReaction(key, chat, e.seq, env)?.takeIf(::isEmoji)?.also { openedReactions[id] = it }
            if (emoji != null) found[handle] = emoji
        }
        if (found.isEmpty() && k !in _state.value.reactions) return
        _state.update { s -> s.copy(reactions = if (found.isEmpty()) s.reactions - k else s.reactions + (k to found)) }
    }

    /** Zitierte Nachrichten, die weiter oben stehen als geladen, einzeln holen. */
    private fun fetchQuoted(chat: String) {
        val s = _state.value
        val want = s.logs[chat]?.entries?.mapNotNull { s.quoteOf(chat, it.seq) }?.distinct()
            ?.filter { s.entryOf(chat, it) == null && "$chat:$it" !in s.extra } ?: return
        if (want.isEmpty()) return
        _state.update { it.copy(extra = it.extra + want.associate { q -> "$chat:$q" to null }) }
        for (part in want.chunked(60)) send(obj("get") { put("chat", chat); putJsonArray("seqs") { part.forEach { add(JsonPrimitive(it)) } } })
    }

    private data class Plain(val text: String?, val file: ChatFile?, val quote: Long?)

    /** Text einer Nachricht; traegt sie eine Datei, deren Name als Zeile und die Datei selbst. */
    private fun read(key: AccountKey, chat: String, env: Envelope): Plain {
        val o = E2e.open(key, chat, env)
        val id = env.f ?: return Plain(o?.text, null, o?.quote)
        val file = o?.let { ChatFile.read(it.text, id) }
        return Plain(file?.line, file, o?.quote)
    }

    private fun decryptAll(chat: String, entries: List<Entry>) {
        for (e in entries) if (e.env != null) { decryptOne(chat, e); readReactions(chat, e) }
        fetchQuoted(chat)
    }

    // ---------------------------------------------------------------- Aktionen
    fun openChat(id: String) = post {
        setOpenChat(id)
        val l = _state.value.logs[id]
        if (l?.loaded != true) send(obj("open") { put("chat", id) })
    }

    fun loadMore(id: String) = post {
        val l = _state.value.logs[id] ?: return@post
        if (!l.more || l.asking) return@post
        _state.update { s -> s.copy(logs = s.logs + (id to l.copy(asking = true))) }
        send(obj("more") { put("chat", id); put("before", l.entries.firstOrNull()?.seq ?: Long.MAX_VALUE) })
    }

    /** Was zu sehen ist, gilt als gelesen — nur aufrufen, wenn der Chat wirklich vorn und unten ist. */
    fun markRead(id: String) = post {
        if (!foreground || openChat != id) return@post
        val s = _state.value
        val chat = s.chats[id] ?: return@post
        val mine = chat.read[s.me?.handle] ?: 0
        if (chat.seq > mine || chat.unread > 0) send(obj("read") { put("chat", id); put("seq", chat.seq) })
        notifier.cancel(id)
    }

    private var lastTyping = 0L
    fun typing(id: String) = post {
        val now = System.currentTimeMillis()
        if (open && now - lastTyping > 3000) { lastTyping = now; send(obj("typing") { put("chat", id) }) }
    }

    private val rng = SecureRandom()

    fun sendText(id: String, text: String, quote: Long? = null) = post {
        val key = key ?: return@post
        val s = _state.value
        val chat = s.chats[id] ?: return@post
        val recipients = recipients(s, chat)
        val ref = randomHex(12)
        _state.update { it.copy(pending = it.pending + (ref to Pending(ref, id, text, System.currentTimeMillis(), quote = quote))) }
        lastTyping = 0
        val env = withContext(Dispatchers.Default) { E2e.encrypt(key, id, text, recipients, quote = quote) }
        // Der eigene Text ist sofort lesbar — er kommt als "msg" mit derselben ref zurueck.
        pendingTexts[ref] = Opened(text, quote)
        send(obj("send") {
            put("chat", id); put("ref", ref)
            put("env", json.encodeToJsonElement(Envelope.serializer(), env))
        })
    }

    private fun recipients(s: ChatState, chat: Chat) =
        chat.members.mapNotNull { s.members[it] }.filter { it.key != null && it.kem != null }.map { Recipient(it.key!!, it.kem!!) }
    private fun randomHex(n: Int) = ByteArray(n).also { rng.nextBytes(it) }.joinToString("") { "%02x".format(it) }

    /** Eine nach der anderen: verschluesseln, hochladen, dann die Nachricht dazu (sendDatei im Browser). */
    /** Dateien, jede mit ihrer Unterschrift (oder ""); das Zitat haengt an der ersten. */
    fun sendFiles(id: String, list: List<Pair<Uri, String>>, quote: Long? = null) = post {
        list.forEachIndexed { i, (uri, caption) -> sendFile(id, uri, caption.trim().take(ChatFile.CAPTION_MAX), quote.takeIf { i == 0 }) }
    }

    private suspend fun sendFile(id: String, uri: Uri, caption: String, quote: Long?) {
        if (key == null || id !in _state.value.chats) return
        val max = _state.value.fileMaxMb
        val picked = withContext(Dispatchers.IO) { files.describe(uri) }
        fun tooBig() = _events.tryEmit(ChatEvent.Notice(context.getString(R.string.chat_file_tooBig, picked.name, "$max")))
        if (picked.size > max * 1024L * 1024L) { tooBig(); files.discard(uri); return }
        val ref = randomHex(12)
        val fileId = randomHex(16)
        val draft = ChatFile(fileId, picked.name, maxOf(0, picked.size), "", caption = caption)
        _state.update { it.copy(pending = it.pending + (ref to Pending(ref, id, draft.line, System.currentTimeMillis(), file = draft, uri = uri, progress = 0, quote = quote))) }
        fun change(f: (Pending) -> Pending) = _state.update { s -> s.pending[ref]?.let { s.copy(pending = s.pending + (ref to f(it))) } ?: s }
        try {
            val file = files.upload(id, fileId, uri, picked.name, caption, max) { pct -> change { it.copy(progress = pct) } }
            // Erst jetzt: wer inzwischen dazukam oder ging, zaehlt richtig
            val s = _state.value
            val chat = s.chats[id]
            val key = key
            if (chat == null || key == null) { _state.update { it.copy(pending = it.pending - ref) }; return }
            val env = withContext(Dispatchers.Default) { E2e.encrypt(key, id, file.write(), recipients(s, chat), fileId, quote) }
            change { it.copy(file = file, progress = null, at = System.currentTimeMillis()) }
            send(obj("send") {
                put("chat", id); put("ref", ref)
                put("env", json.encodeToJsonElement(Envelope.serializer(), env))
            })
        } catch (e: E2e.TooBig) {
            _state.update { it.copy(pending = it.pending - ref) }
            tooBig()
            files.discard(uri)
        } catch (e: Exception) {
            if (e is kotlinx.coroutines.CancellationException) throw e
            android.util.Log.w("relay-chat", "Datei senden", e)
            change { it.copy(progress = null, failed = true) }
            _events.tryEmit(ChatEvent.Notice(context.getString(R.string.chat_file_uploadFailed, picked.name)))
        }
    }

    /** Eigene Texte zwischen Senden und Echo, damit sie nicht erst entschluesselt werden muessen. */
    private val pendingTexts = HashMap<String, Opened>()

    fun retry(ref: String) = post {
        val p = _state.value.pending[ref] ?: return@post
        _state.update { it.copy(pending = it.pending - ref) }
        if (p.uri != null) { p.file?.let { files.forget(it.id) }; sendFile(p.chat, p.uri, p.file?.caption ?: "", p.quote) } else sendText(p.chat, p.text, p.quote)
    }

    fun delete(id: String, seq: Long) = post { send(obj("del") { put("chat", id); put("seq", seq) }) }

    /** Reagiert auf eine Nachricht; dasselbe Emoji noch einmal nimmt die Reaktion zurueck. */
    fun react(id: String, seq: Long, emoji: String) = post {
        val key = key ?: return@post
        val s = _state.value
        val chat = s.chats[id] ?: return@post
        val back = s.reactionsOf(id, seq)[s.me?.handle] == emoji
        val env = if (back) null else withContext(Dispatchers.Default) { E2e.encryptReaction(key, id, seq, emoji, recipients(s, chat)) }
        send(obj("react") {
            put("chat", id); put("seq", seq)
            if (env != null) put("env", json.encodeToJsonElement(Envelope.serializer(), env))
        })
    }

    fun newChat(handles: List<String>, name: String?) = post {
        send(obj("newChat") { putJsonArray("members") { handles.forEach { add(JsonPrimitive(it)) } }; if (!name.isNullOrBlank()) put("name", name.trim()) })
    }

    fun rename(id: String, name: String) = post { send(obj("rename") { put("chat", id); put("name", name.trim()) }) }

    fun addMembers(id: String, handles: List<String>) = post {
        send(obj("addMembers") { put("chat", id); putJsonArray("members") { handles.forEach { add(JsonPrimitive(it)) } } })
    }

    fun leave(id: String) = post { send(obj("leave") { put("chat", id) }) }

    /** online | away | dnd — gilt fuer das Konto, auf allen Geraeten. */
    fun setStatus(status: String) = post {
        when (status) {
            "dnd" -> send(obj("profile") { put("dnd", true) })
            "away" -> send(obj("profile") { put("away", true) })
            else -> send(obj("profile") { put("dnd", false); put("away", false) })
        }
    }

    fun safetyCode(other: String): String? {
        val s = _state.value
        val me = s.me ?: return null
        val m = s.members[other] ?: return null
        if (me.key == null || me.kem == null || m.key == null || m.kem == null) return null
        return E2e.safetyCode(me.handle, me.key, me.kem, m.handle, m.key, m.kem)
    }

    // --------------------------------------------------------------- Anmelden
    private var password: String? = null

    suspend fun signIn(server: String, username: String, pw: String): LoginResult = withContext(Dispatchers.IO) {
        store.server = server
        store.username = username
        val r = runCatching { api.login(username, pw) }.getOrElse { android.util.Log.w("relay-chat", "Anmeldung", it); LoginResult.Failed(null) }
        when (r) {
            LoginResult.Ok -> finish(pw)
            LoginResult.NeedCode -> { password = pw; r }
            else -> r
        }
    }

    suspend fun secondFactor(code: String): LoginResult = withContext(Dispatchers.IO) {
        val r = runCatching { api.secondFactor(code) }.getOrElse { android.util.Log.w("relay-chat", "Zweite Stufe", it); LoginResult.Failed(null) }
        if (r == LoginResult.Ok) finish(password ?: return@withContext LoginResult.Failed(null)) else r
    }

    /** Angemeldet: Schluessel holen (oder anlegen), auf dem Geraet versiegeln, verbinden. */
    private suspend fun finish(pw: String): LoginResult {
        password = null
        val opened = try { openKey(pw) } catch (e: Exception) { android.util.Log.w("relay-chat", "Schluessel", e); return LoginResult.Failed(null) }
        if (!opened) return LoginResult.Failed(context.getString(R.string.chat_srv_badLogin))
        store.signedIn = true
        connect()
        return LoginResult.Ok
    }

    private suspend fun openKey(pw: String): Boolean = withContext(Dispatchers.Default) {
        val info = api.keyInfo()
        val handle = info.handle ?: return@withContext false
        var k: AccountKey? = info.e2e?.let { E2e.unwrapKey(it, pw) }
        if (info.e2e == null) {
            val (made, saved) = E2e.createKey(pw)
            val kept = api.uploadKey(pw, saved)
            k = if (kept?.pub == made.pub) made else kept?.let { E2e.unwrapKey(it, pw) }
        }
        val key = k ?: return@withContext false
        store.saveKey(handle, key)
        store.handle = handle
        withContext(main) {
            this@ChatRepo.key = key
            _state.update { it.copy(locked = false, texts = emptyMap(), files = emptyMap(), quotes = emptyMap(), reactions = emptyMap()) }
            openedReactions.clear()
            for ((k, e) in _state.value.extra) if (e != null) decryptOne(k.substringBefore(':'), e)
            for ((id, l) in _state.value.logs) decryptAll(id, l.entries)
            for (c in _state.value.chats.values) c.last?.let { decryptOne(c.id, it) }
        }
        true
    }

    /** Schluessel passt nicht mehr (Passwort in Relay zurueckgesetzt): mit dem Passwort neu oeffnen. */
    suspend fun unlock(pw: String): Boolean = try { openKey(pw) } catch (e: SessionLost) {
        sessionLost(); false
    } catch (e: Exception) { false }

    fun setFcmToken(token: String) = post {
        if (token == store.fcmToken && open) return@post
        store.fcmToken = token
        if (store.signedIn && fcmAvailable && open) send(obj("push") { put("fcm", token) })
    }

    private suspend fun sessionLost() {
        signOutLocally()
        _events.tryEmit(ChatEvent.SessionLost)
    }

    suspend fun signOut() {
        withContext(main) { store.fcmToken?.let { if (open) ws?.send(obj("push") { put("fcmOff", it) }.toString()) } }
        delay(200)
        withContext(Dispatchers.IO) { api.logout() }
        signOutLocally()
    }

    private suspend fun signOutLocally() = withContext(main) {
        retryJob?.cancel()
        ws?.close(1000, null)
        ws = null
        open = false
        key = null
        queue.clear()
        store.clear()
        api.cookies.clear()
        notifier.cancelAll()
        PushLog.clear(context)
        openedReactions.clear()
        withContext(Dispatchers.IO) { files.cleanUp(all = true) }
        _state.value = ChatState()
    }

    // ------------------------------------------------------------ Benachrichtigung
    private fun showNotification(id: String, e: Entry, text: String?) {
        val s = _state.value
        val chat = s.chats[id] ?: return
        val from = s.member(e.from)
        notifier.show(
            chat = id,
            title = chatTitle(context, chat, s.me?.handle, s.members),
            group = chat.isGroup,
            news = listOf(News(e.seq, e.at, e.from ?: "", from?.name ?: context.getString(R.string.chat_formerMember), text)),
            preview = store.preview,
        )
    }

    private val catching = Mutex()
    val notifiedAt get() = notifier.shownAt

    /** Eine FCM-Nachricht: holen, oeffnen, zeigen — auch wenn die App nicht laeuft. Klappt es nicht, spaeter noch einmal. */
    suspend fun handlePush(handle: String) {
        if (store.handle == handle && !catchUp()) CatchUp.later(context)
    }

    /**
     * Meldet alles Ungelesene, das hier noch nicht gemeldet wurde: war das
     * Geraet offline, kommt je Chat nur die neueste FCM-Nachricht an.
     * false = nicht erreichbar, noch einmal versuchen.
     */
    suspend fun catchUp(): Boolean = catching.withLock {
        val handle = store.handle
        if (!store.signedIn || handle == null) return@withLock true
        val unread = try { api.unread() } catch (e: SessionLost) { return@withLock true }
            catch (e: IOException) { return@withLock false }
            catch (e: SerializationException) { return@withLock false }   // z.B. die Anmeldeseite eines Hotel-WLANs
        val k = key ?: store.loadKey(handle)
        val s = _state.value
        val members = if (s.members.isNotEmpty()) s.members else store.members.associateBy { it.handle }
        for ((chat, all) in unread.groupBy { it.chat }) {
            val fresh = all.filter { it.seq > store.reported(chat) }.sortedBy { it.seq }
            if (fresh.isEmpty()) continue
            val c = s.chats[chat] ?: store.chats.find { it.id == chat }
            if (!(foreground && openChat == chat)) notifier.show(
                chat = chat,
                title = c?.let { chatTitle(context, it, handle, members) } ?: members[fresh.last().from]?.name ?: context.getString(R.string.chat_newMessage),
                group = c?.isGroup == true,
                news = fresh.map { m -> News(m.seq, m.at, m.from ?: "", members[m.from]?.name ?: context.getString(R.string.chat_formerMember),
                    if (k != null && m.env != null) read(k, chat, m.env).text else null) },
                preview = store.preview,
            )
            store.report(chat, fresh.last().seq)
        }
        true
    }
}

/** Ein Emoji und nichts anderes: was jemand schickt, steht sonst ungeprueft unter fremden Nachrichten (isEmoji im Browser). */
fun isEmoji(s: String): Boolean {
    if (s.isEmpty() || s.length > 32) return false
    val points = s.codePoints().toArray()
    // Zeichen, Farbtoene, Flaggen, Verbinder; Ziffern, # und * nur als Teil einer Tastenkappe
    val sign = { c: Int -> c == 0xA9 || c == 0xAE || c in 0x203C..0x3299 || c in 0x1F000..0x1FAFF }
    return points.any(sign) && points.all { c -> sign(c) || c == 0x200D || c == 0xFE0F || c == 0x20E3 || c in 0xE0020..0xE007F || c.toChar() in "0123456789#*" }
}

/** Wie ein Chat heisst: Gegenueber, Gruppenname oder die Mitglieder (wie chatTitle() im Browser). */
fun chatTitle(context: Context, chat: Chat, me: String?, members: Map<String, Member>): String {
    fun name(h: String) = members[h]?.name ?: context.getString(R.string.chat_formerMember)
    if (!chat.isGroup) return chat.members.firstOrNull { it != me }?.let(::name) ?: context.getString(R.string.chat_formerMember)
    if (!chat.name.isNullOrBlank()) return chat.name
    val others = chat.members.filter { it != me }.map(::name)
    return if (others.isEmpty()) context.getString(R.string.chat_unnamedGroup) else others.joinToString(", ")
}
