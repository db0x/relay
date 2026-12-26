package de.db0x.relay.chat.data

// Was circle ueber den WebSocket schickt (circle/server/hub.js), als Kotlin.
// Unbekannte Felder werden uebergangen, damit ein neuerer Server die App
// nicht bricht.

import de.db0x.relay.chat.e2e.Envelope
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

val json = Json { ignoreUnknownKeys = true; explicitNulls = false; encodeDefaults = false }

@Serializable
data class Me(
    val handle: String = "",
    val name: String = "",
    val key: String? = null,
    val kem: String? = null,
    val avatar: String? = null,
    val dnd: Boolean = false,
    val away: Boolean = false,
)

@Serializable
data class Member(
    val handle: String,
    val name: String = "",
    val key: String? = null,
    val kem: String? = null,
    val avatar: String? = null,
    val online: Boolean = false,
    val status: String? = null,
    val seen: Long? = null,
)

@Serializable
data class Sys(val t: String, val name: String? = null, val who: List<String>? = null)

@Serializable
data class Entry(
    val seq: Long,
    val at: Long,
    val from: String? = null,
    val deleted: Boolean = false,
    val sys: Sys? = null,
    val env: Envelope? = null,
    /** Reaktionen: Handle -> Umschlag mit dem Emoji. */
    val re: Map<String, Envelope>? = null,
)

@Serializable
data class Chat(
    val id: String,
    val kind: String,
    val name: String? = null,
    val members: List<String> = emptyList(),
    val seq: Long = 0,
    val read: Map<String, Long> = emptyMap(),
    val got: Map<String, Long> = emptyMap(),
    val unread: Int = 0,
    val last: Entry? = null,
    val at: Long = 0,
) {
    val isGroup get() = kind == "group"
}

/** Eine eigene Nachricht, die noch unterwegs ist (oder nicht ankam). */
data class Pending(
    val ref: String, val chat: String, val text: String, val at: Long, val failed: Boolean = false,
    /** Mit Datei: woher sie kommt, und bis zum Absenden der Fortschritt in Prozent. */
    val file: ChatFile? = null, val uri: android.net.Uri? = null, val progress: Int? = null,
    /** Antwort auf diese Nachricht. */
    val quote: Long? = null,
)

/** Der Verlauf eines Chats, soweit geladen. */
data class Log(val entries: List<Entry> = emptyList(), val more: Boolean = false, val loaded: Boolean = false, val asking: Boolean = false)

/** Stand der Haken an einer eigenen Nachricht. */
enum class Tick { SENT, GOT, READ }

fun Chat.tick(me: String, seq: Long): Tick {
    val others = members.filter { it != me }
    val read = others.count { (this.read[it] ?: 0) >= seq }
    val got = others.count { maxOf(this.got[it] ?: 0, this.read[it] ?: 0) >= seq }
    return when {
        read == others.size -> Tick.READ
        got == others.size -> Tick.GOT
        else -> Tick.SENT
    }
}

fun Chat.readCount(me: String, seq: Long) = members.count { it != me && (read[it] ?: 0) >= seq }
