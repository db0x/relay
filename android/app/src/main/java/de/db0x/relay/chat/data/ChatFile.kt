package de.db0x.relay.chat.data

// Was ueber eine Datei in ihrer Nachricht steht — dasselbe wie
// backend/public/js/chat/dateiformat.js: traegt eine Nachricht eine Datei
// (Envelope.f, die Kennung), ist ihr Klartext JSON {n, s, k, w, h, c}.

import kotlinx.serialization.Serializable
import java.text.Normalizer

enum class FileKind(val sign: String) { IMAGE("📷"), VIDEO("🎬"), AUDIO("🎵"), OTHER("📎") }

@Serializable
private data class Wire(val n: String, val s: Long, val k: String, val w: Int? = null, val h: Int? = null, val c: String? = null)

data class ChatFile(val id: String, val name: String, val size: Long, val key: String, val w: Int = 0, val h: Int = 0,
    /** Was dazu geschrieben wurde (Bildunterschrift), oder leer. */
    val caption: String = "") {
    val ext get() = extension(name)
    val kind get() = KINDS[ext] ?: FileKind.OTHER
    /** Eine Zeile fuer Chatliste und Benachrichtigung. */
    val line get() = "${kind.sign} ${caption.ifEmpty { name }}"

    fun write(): String = json.encodeToString(Wire.serializer(), Wire(name, size, key, w.takeIf { it > 0 && h > 0 }, h.takeIf { it > 0 && w > 0 }, caption.ifEmpty { null }))

    companion object {
        /** Wie UNTERSCHRIFT_MAX im Browser. */
        const val CAPTION_MAX = 1000
        private val KINDS = mapOf(
            FileKind.IMAGE to "png jpg jpeg gif webp",
            FileKind.VIDEO to "mp4 m4v webm mov ogv",
            FileKind.AUDIO to "mp3 m4a aac ogg oga opus flac wav",
        ).flatMap { (kind, list) -> list.split(" ").map { it to kind } }.toMap()
        private val ID = Regex("[0-9a-f]{32}")
        private val KEY = Regex("[A-Za-z0-9+/]{43}=")

        fun extension(name: String) = Regex("""\.([A-Za-z0-9]{1,10})$""").find(name)?.groupValues?.get(1)?.lowercase() ?: ""

        /** Ein Name ohne Pfad und ohne unsichtbare Zeichen (sauber() im Browser). */
        fun clean(name: String): String {
            val s = Normalizer.normalize(name, Normalizer.Form.NFC).replace(Regex("""\p{C}"""), "").replace(Regex("""[/\\]"""), "_").trim()
            if (s.codePointCount(0, s.length) <= 160) return s.ifEmpty { "file" }
            val e = extension(s)
            return s.substring(0, s.offsetByCodePoints(0, 150)) + if (e.isNotEmpty()) ".$e" else ""
        }

        /** Die Dateiangabe aus dem Klartext — null, wenn das keine ist. */
        fun read(text: String, id: String): ChatFile? {
            val d = runCatching { json.decodeFromString(Wire.serializer(), text) }.getOrNull() ?: return null
            if (!ID.matches(id) || !KEY.matches(d.k) || d.s < 0) return null
            fun side(v: Int?) = v?.takeIf { it in 1..99_999 } ?: 0
            return ChatFile(id, clean(d.n), d.s, d.k, side(d.w), side(d.h), d.c?.trim()?.take(CAPTION_MAX) ?: "")
        }
    }
}
