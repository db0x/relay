package de.db0x.relay.chat.net

// Relay ueber HTTP: Anmelden wie im Browser (Formular mit _csrf, zweite
// Stufe, Sitzungs-Cookie) und die wenigen circle-Aufrufe ausserhalb des
// WebSockets (Schluessel, Nachricht zu einer Benachrichtigung).
//
// Relay kennt keine eigene App-Anmeldung — und braucht auch keine: die App
// ist ein Browser mit festen Seiten. Die Sitzung haelt 90 Tage; "diesem
// Geraet vertrauen" bei der zweiten Stufe setzt die App immer.

import de.db0x.relay.chat.BuildConfig
import de.db0x.relay.chat.data.Store
import de.db0x.relay.chat.data.json
import de.db0x.relay.chat.e2e.Envelope
import de.db0x.relay.chat.e2e.SavedKey
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.Cookie
import okhttp3.CookieJar
import okhttp3.FormBody
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.File
import java.io.IOException
import java.util.concurrent.TimeUnit

/** Cookies fuer Relay, auf dem Geraet versiegelt (Store.cookies). */
class PersistentCookies(private val store: Store) : CookieJar {
    private val jar = LinkedHashMap<String, Cookie>()

    init {
        val url = store.server?.toHttpUrlOrNull()
        if (url != null) for (line in store.cookies) Cookie.parse(url, line)?.let { jar[key(it)] = it }
    }

    private fun key(c: Cookie) = "${c.domain}|${c.path}|${c.name}"

    @Synchronized
    override fun saveFromResponse(url: HttpUrl, cookies: List<Cookie>) {
        for (c in cookies) {
            if (c.expiresAt < System.currentTimeMillis()) jar.remove(key(c)) else jar[key(c)] = c
        }
        persist()
    }

    @Synchronized
    override fun loadForRequest(url: HttpUrl): List<Cookie> {
        val now = System.currentTimeMillis()
        jar.values.removeAll { it.expiresAt < now }
        return jar.values.filter { it.matches(url) }
    }

    @Synchronized
    fun clear() { jar.clear(); persist() }

    /** Nur Cookies, die ein Ablaufdatum haben, ueberleben einen Neustart der App — Relays Sitzung hat eines. */
    private fun persist() {
        store.cookies = jar.values.filter { it.persistent }.map { it.toString() }
    }
}

sealed interface LoginResult {
    data object Ok : LoginResult
    data object NeedCode : LoginResult
    /** Erst im Browser: Einmal-Passwort ersetzen oder zweite Stufe einrichten. */
    data class InBrowser(val what: String) : LoginResult
    data class Failed(val message: String?) : LoginResult
}

@Serializable
data class KeyInfo(val handle: String? = null, val e2e: SavedKey? = null)

@Serializable
data class UnreadMsg(val chat: String, val seq: Long, val at: Long, val from: String? = null, val env: Envelope? = null)

@Serializable
data class Unread(val messages: List<UnreadMsg> = emptyList())

@Serializable
data class FileLimit(val maxMb: Int)

/** Die App-Version, die auf dem Server bereitliegt (backend/routes/androidapp.js); leer = keine. */
@Serializable
data class AppVersion(val code: Int = 0, val name: String = "")

class SessionLost : IOException("session")

class RelayApi(private val store: Store) {
    val cookies = PersistentCookies(store)

    val http: OkHttpClient = OkHttpClient.Builder()
        .cookieJar(cookies)
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .pingInterval(25, TimeUnit.SECONDS)
        .build()

    /** Fuer die Anmeldung: Umleitungen selbst auswerten, sie sagen, wie es weitergeht. */
    private val noRedirect = http.newBuilder().followRedirects(false).followSslRedirects(false).build()

    private val hurried = http.newBuilder().callTimeout(8, TimeUnit.SECONDS).build()

    val base: String get() = store.server ?: error("kein Server")

    /** Die eingegebene Adresse in Form bringen: https:// davor, kein / am Ende, kein /login. */
    fun normalize(input: String): String? {
        val (scheme, rest) = splitScheme(input)
        val s = rest.trimEnd('/').removeSuffix("/login").trimEnd('/')
        if (s.isEmpty()) return null
        return "${scheme ?: "https"}://$s".toHttpUrlOrNull()?.toString()?.trimEnd('/')
    }

    companion object {
        // Was Leute (und Tastaturen) vor die Adresse schreiben: "https://", "Https://",
        // "https//", "http:/" ... Ohne ":" oder "/" dahinter ist es kein Schema
        // ("httpbin.org" bleibt ein Hostname).
        private val schemeRe = Regex("""^\s*(https?)\s*(:/*|/+)\s*""", RegexOption.IGNORE_CASE)

        /** Trennt ein eingetipptes Schema ab: (Schema klein oder null, Rest ohne Leerzeichen). */
        fun splitScheme(input: String): Pair<String?, String> {
            val m = schemeRe.find(input)
            val rest = if (m != null) input.substring(m.range.last + 1) else input
            // Vorne nie ":" oder "/": wer "https://" Zeichen fuer Zeichen tippt, hat
            // das Schema schon beim ":" abgegeben, die Striche kommen danach.
            return m?.groupValues?.get(1)?.lowercase() to rest.filterNot { it.isWhitespace() }.trimStart(':', '/')
        }
    }

    private suspend fun call(client: OkHttpClient, req: Request): Response = withContext(Dispatchers.IO) {
        client.newCall(req).execute()
    }

    private val csrfRe = Regex("""name="_csrf" value="([^"]+)"""")
    private val errRe = Regex("""<div class="err">(.*?)</div>""", RegexOption.DOT_MATCHES_ALL)

    private fun unescape(s: String) = s.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"")
        .replace("&#39;", "'").replace("&#34;", "\"").replace("&amp;", "&").trim()

    /** Das CSRF-Token dieser Sitzung — Relay rendert es in jede Formularseite, auch in /login. */
    private suspend fun csrf(page: String): String? = call(http, Request.Builder().url("$base$page").build()).use { r ->
        csrfRe.find(r.body.string())?.groupValues?.get(1)
    }

    private fun outcome(r: Response): LoginResult {
        if (r.code in 300..399) {
            val to = r.header("Location") ?: return LoginResult.Ok
            return when {
                to.endsWith("/zwei-faktor/einrichten") -> LoginResult.InBrowser("2fa")
                to.endsWith("/zwei-faktor") -> LoginResult.NeedCode
                to.endsWith("/passwort-setzen") -> LoginResult.InBrowser("password")
                to.contains("/login") -> LoginResult.Failed(null)
                else -> LoginResult.Ok
            }
        }
        return LoginResult.Failed(errRe.find(r.body.string())?.groupValues?.get(1)?.let(::unescape))
    }

    suspend fun login(username: String, password: String): LoginResult {
        cookies.clear()
        val token = csrf("/login") ?: return LoginResult.Failed(null)
        val body = FormBody.Builder().add("_csrf", token).add("username", username).add("password", password).add("next", "").build()
        return call(noRedirect, Request.Builder().url("$base/login").post(body).build()).use(::outcome)
    }

    suspend fun secondFactor(code: String): LoginResult {
        val token = csrf("/zwei-faktor") ?: return LoginResult.Failed(null)
        val body = FormBody.Builder().add("_csrf", token).add("code", code.trim()).add("vertrauen", "1").build()
        return call(noRedirect, Request.Builder().url("$base/zwei-faktor").post(body).build()).use(::outcome)
    }

    private fun circle(path: String) = "$base/circle/$path"

    private suspend inline fun <T> getJson(url: String, client: OkHttpClient = http, parse: (String) -> T): T =
        call(client, Request.Builder().url(url).header("Accept", "application/json").build()).use { r ->
            if (r.code == 401) throw SessionLost()
            if (!r.isSuccessful) throw IOException("HTTP ${r.code}")
            parse(r.body.string())
        }

    /** Gilt die Sitzung noch? false = neu anmelden. */
    suspend fun sessionValid(): Boolean = try {
        getJson(circle("api/auth/me")) { true }
    } catch (e: SessionLost) {
        false
    }

    suspend fun keyInfo(): KeyInfo = getJson(circle("api/auth/key")) { json.decodeFromString(KeyInfo.serializer(), it) }

    /** Der erste Schluessel des Kontos. Zurueck kommt der, den der Server haelt (ein anderes Geraet war vielleicht schneller). */
    suspend fun uploadKey(password: String, saved: SavedKey): SavedKey? {
        val token = csrf("/login") ?: throw IOException("csrf")
        val payload = buildJsonObject {
            put("password", password)
            put("e2e", json.encodeToJsonElement(SavedKey.serializer(), saved))
        }
        val req = Request.Builder().url(circle("api/auth/key"))
            .header("x-csrf-token", token).header("Accept", "application/json")
            .post(payload.toString().toRequestBody("application/json".toMediaType())).build()
        return call(http, req).use { r ->
            if (r.code == 401) throw SessionLost()
            val o = json.decodeFromString(JsonObject.serializer(), r.body.string())
            if (!r.isSuccessful) throw IOException(o["error"]?.toString() ?: "HTTP ${r.code}")
            o["e2e"]?.let { json.decodeFromJsonElement(SavedKey.serializer(), it) }
        }
    }

    /**
     * Alles Ungelesene aus allen Chats (zaehlt beim Server als zugestellt).
     * Knapp befristet: nach einer FCM-Nachricht bleiben der App nur Sekunden.
     */
    suspend fun unread(): List<UnreadMsg> = getJson(circle("api/push/unread"), hurried) {
        json.decodeFromString(Unread.serializer(), it).messages
    }

    /** So gross darf eine Datei im Chat sein, in MB (backend/routes/chatfiles.js). */
    suspend fun fileMaxMb(): Int = getJson("$base/chatfiles") { json.decodeFromString(FileLimit.serializer(), it).maxMb }

    /** Legt den Geheimtext einer Datei ab; [progress] in Prozent. */
    suspend fun putFile(id: String, enc: File, progress: (Int) -> Unit) {
        val token = csrf("/login") ?: throw IOException("csrf")
        val body = object : RequestBody() {
            override fun contentType() = "application/octet-stream".toMediaType()
            override fun contentLength() = enc.length()
            override fun writeTo(sink: okio.BufferedSink) {
                val total = enc.length()
                var done = 0L
                var shown = -1
                val buf = ByteArray(64 * 1024)
                enc.inputStream().use { src ->
                    while (true) {
                        val n = src.read(buf)
                        if (n < 0) break
                        sink.write(buf, 0, n)
                        done += n
                        val pct = (done * 100 / total).toInt()
                        if (pct != shown) { shown = pct; progress(pct) }
                    }
                }
            }
        }
        call(http, Request.Builder().url("$base/chatfiles/$id").header("x-csrf-token", token).put(body).build()).use { r ->
            if (r.code == 401) throw SessionLost()
            if (!r.isSuccessful) throw IOException("HTTP ${r.code}")
        }
    }

    /** Der Geheimtext einer Datei, als Strom. Blockiert — nur auf Dispatchers.IO rufen. */
    fun getFile(id: String, read: (java.io.InputStream) -> Unit) =
        http.newCall(Request.Builder().url("$base/chatfiles/$id").build()).execute().use { r ->
            if (!r.isSuccessful) throw IOException("HTTP ${r.code}")
            read(r.body.byteStream())
        }

    /** Nennt Relay die installierte Version und liefert die neuere, falls eine bereitliegt. */
    suspend fun newerVersion(): AppVersion? {
        val req = Request.Builder().url("$base/app/version").header("Accept", "application/json")
            .header("X-Circle-App", "${BuildConfig.VERSION_CODE} ${BuildConfig.VERSION_NAME}").build()
        return call(http, req).use { r ->
            // Ein aelteres Relay kennt die Adresse nicht
            if (!r.isSuccessful) throw IOException("HTTP ${r.code}")
            json.decodeFromString(AppVersion.serializer(), r.body.string())
        }.takeIf { it.code > BuildConfig.VERSION_CODE }
    }

    /** Laedt die bereitliegende App nach [to]; [progress] in Prozent. */
    suspend fun downloadApp(to: File, progress: (Int) -> Unit) = withContext(Dispatchers.IO) {
        http.newCall(Request.Builder().url("$base/app/circle.apk").build()).execute().use { r ->
            if (!r.isSuccessful) throw IOException("HTTP ${r.code}")
            val total = r.body.contentLength()
            var done = 0L
            var shown = -1
            to.outputStream().use { out ->
                val buf = ByteArray(64 * 1024)
                val src = r.body.byteStream()
                while (true) {
                    val n = src.read(buf)
                    if (n < 0) break
                    out.write(buf, 0, n)
                    done += n
                    val pct = if (total > 0) (done * 100 / total).toInt() else 0
                    if (pct != shown) { shown = pct; progress(pct) }
                }
            }
        }
    }

    /** Ein Profilbild von circle (Pfad wie in Member.avatar). */
    fun avatarUrl(path: String?): String? = path?.let { "$base/circle/".toHttpUrlOrNull()?.resolve(it)?.toString() }

    /** WebSocket-Adresse von circle. */
    fun socketUrl(): String = circle("").replaceFirst("http", "ws")

    suspend fun logout() {
        runCatching { call(http, Request.Builder().url("$base/logout").build()).close() }
        cookies.clear()
    }
}
