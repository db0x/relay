package de.db0x.relay.chat.data

// Dateien im Chat: verschluesseln und hochladen, holen und entschluesseln.
//
// Bilder entstehen nur im Speicher. Wer eine andere Datei oeffnet, reicht sie
// einer fremden App — dafuer liegt sie entschluesselt im privaten Cache der
// App, bis zum naechsten Start oder zum Abmelden. Ein Foto aus der Kamera
// liegt dort, bis es gesendet oder verworfen ist.

import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.net.Uri
import android.os.Environment
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.util.LruCache
import android.util.Size
import android.webkit.MimeTypeMap
import androidx.core.content.FileProvider
import de.db0x.relay.chat.e2e.E2e
import de.db0x.relay.chat.net.RelayApi
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.nio.ByteBuffer
import java.time.Instant
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/** Eine gewaehlte Datei auf dem Geraet. size = -1: das Geraet nennt keine Groesse. */
data class Picked(val name: String, val size: Long)

class Files(private val context: Context, private val api: RelayApi) {
    private val root = File(context.cacheDir, "files")
    private val photos = File(context.cacheDir, "camera")
    private val authority = "${context.packageName}.update"
    private val images = object : LruCache<String, Bitmap>(96 * 1024 * 1024) {
        override fun sizeOf(key: String, value: Bitmap) = value.allocationByteCount
    }
    /** Ein Verlauf voller Bilder soll nicht alle zugleich in den Speicher laden. */
    private val few = Semaphore(3)

    /** Beim Start ([all] = false) bleiben frische Fotos: Android kann die App beendet haben, waehrend die Kamera offen war. */
    fun cleanUp(all: Boolean) {
        images.evictAll()
        root.deleteRecursively()
        val old = System.currentTimeMillis() - 24 * 60 * 60 * 1000L
        photos.listFiles()?.forEach { if (all || it.lastModified() < old) it.delete() }
    }

    // ---------------------------------------------------------------- Kamera
    /** Wohin die Kamera-App das naechste Foto schreibt. */
    fun newPhoto(): Uri {
        photos.mkdirs()
        val name = "IMG_" + LocalDateTime.now().format(STAMP) + ".jpg"
        return FileProvider.getUriForFile(context, authority, File(photos, name))
    }

    /** Ein Foto aus der Kamera, das nicht mehr gebraucht wird. Jede andere Datei gehoert dem Nutzer und bleibt. */
    fun discard(uri: Uri?) {
        if (uri?.authority == authority && uri.pathSegments.firstOrNull() == "camera") File(photos, uri.lastPathSegment!!).delete()
    }

    fun forget(id: String) { images.remove(id); File(root, id).deleteRecursively() }

    fun describe(uri: Uri): Picked {
        var name: String? = null
        var size = -1L
        runCatching {
            context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
                if (c.moveToFirst()) { name = c.getString(0); if (!c.isNull(1)) size = c.getLong(1) }
            }
        }
        var n = ChatFile.clean(name ?: uri.lastPathSegment ?: "")
        // Manche Quellen nennen die Endung nicht; an ihr haengt, ob es ein Bild ist
        if (ChatFile.extension(n).isEmpty()) MimeTypeMap.getSingleton().getExtensionFromMimeType(context.contentResolver.getType(uri))?.let { n += ".$it" }
        if (uri.authority == MediaStore.AUTHORITY && NUMBER.matches(n)) n = dated(uri, ChatFile.extension(n))
        return Picked(n, size)
    }

    /** Androids Fotoauswahl verraet statt des Namens nur eine Nummer: dann heisst die Datei nach ihrer Aufnahmezeit, wie bei der Kamera. */
    private fun dated(uri: Uri, ext: String): String {
        val taken = runCatching {
            context.contentResolver.query(uri, arrayOf(MediaStore.MediaColumns.DATE_TAKEN), null, null, null)?.use { if (it.moveToFirst()) it.getLong(0) else 0L }
        }.getOrNull()?.takeIf { it > 0 } ?: System.currentTimeMillis()
        val sign = if (ChatFile("", "x.$ext", 0, "").kind == FileKind.VIDEO) "VID_" else "IMG_"
        return sign + STAMP.format(Instant.ofEpochMilli(taken).atZone(ZoneId.systemDefault())) + ".$ext"
    }

    // ---------------------------------------------------------------- Senden
    /** Verschluesselt und laedt hoch; zurueck kommt, was in die Nachricht gehoert. */
    suspend fun upload(chat: String, id: String, uri: Uri, name: String, caption: String, maxMb: Int, progress: (Int) -> Unit): ChatFile = withContext(Dispatchers.IO) {
        // Erst als Geheimtext ablegen: dann stehen Laenge und Inhalt fest, auch wenn die Quelle nur ein Strom ist
        val tmp = File(root, "send/$id.enc")
        tmp.parentFile!!.mkdirs()
        try {
            val (key, size) = (context.contentResolver.openInputStream(uri) ?: throw IOException("nicht lesbar")).use { src ->
                tmp.outputStream().buffered().use { E2e.encryptFile(src, it, chat, id, maxMb * 1024L * 1024L) }
            }
            val dims = if (ChatFile(id, name, size, key).kind == FileKind.IMAGE && size <= IMAGE_MAX) preview(id, uri) else null
            api.putFile(id, tmp, progress)
            ChatFile(id, name, size, key, dims?.first ?: 0, dims?.second ?: 0, caption)
        } finally {
            tmp.delete()
        }
    }

    /** Das eigene Bild ist sofort zu sehen; zurueck kommen seine Masse, richtig herum. */
    private fun preview(id: String, uri: Uri): Pair<Int, Int>? = runCatching {
        val (bmp, w, h) = decode(ImageDecoder.createSource(context.contentResolver, uri))
        images.put(id, bmp)
        // Im Kopf stehen die Masse womoeglich vor dem Drehen (EXIF)
        if ((bmp.width > bmp.height) != (w > h)) h to w else w to h
    }.getOrNull()

    /** Vorschau einer gewaehlten Datei, laengste Seite etwa [px]: das Bild, bei Videos ein Standbild. null = keins. */
    suspend fun thumb(uri: Uri, px: Int): Bitmap? = withContext(Dispatchers.IO) {
        few.withPermit {
            val type = context.contentResolver.getType(uri) ?: ""
            val image = type.startsWith("image/") || ChatFile("", describe(uri).name, 0, "").kind == FileKind.IMAGE
            runCatching {
                if (image) decode(ImageDecoder.createSource(context.contentResolver, uri), px).first
                else context.contentResolver.loadThumbnail(uri, Size(px, px), null)
            }.getOrNull()
        }
    }

    private fun decode(src: ImageDecoder.Source, px: Int = 1600): Triple<Bitmap, Int, Int> {
        var w = 0; var h = 0
        val bmp = ImageDecoder.decodeBitmap(src) { d, info, _ ->
            w = info.size.width; h = info.size.height
            // Fuer den Schirm reicht das; ein 50-Megapixel-Foto braeuchte sonst 200 MB
            d.setTargetSampleSize(maxOf(1, maxOf(w, h) / px))
        }
        return Triple(bmp, w, h)
    }

    // --------------------------------------------------------------- Zeigen
    fun cached(id: String): Bitmap? = images.get(id)

    suspend fun image(chat: String, f: ChatFile): Bitmap? = cached(f.id) ?: withContext(Dispatchers.IO) {
        few.withPermit {
            cached(f.id) ?: runCatching {
                val out = ByteArrayOutputStream(f.size.coerceIn(0, IMAGE_MAX).toInt())
                api.getFile(f.id) { E2e.decryptFile(it, out, chat, f.id, f.key) }
                decode(ImageDecoder.createSource(ByteBuffer.wrap(out.toByteArray()))).first.also { images.put(f.id, it) }
            }.onFailure { android.util.Log.w("relay-chat", "Bild", it) }.getOrNull()
        }
    }

    /** Entschluesselt in den privaten Cache, zum Weiterreichen an eine andere App. */
    private suspend fun plain(chat: String, f: ChatFile): File = withContext(Dispatchers.IO) {
        val name = f.name.takeIf { it.toByteArray().size <= 200 && it.any { c -> c != '.' } } ?: ("file" + if (f.ext.isEmpty()) "" else ".${f.ext}")
        val to = File(root, "${f.id}/$name")
        if (to.exists()) return@withContext to
        to.parentFile!!.mkdirs()
        val part = File(root, "${f.id}.part")
        try {
            api.getFile(f.id) { src -> part.outputStream().buffered().use { E2e.decryptFile(src, it, chat, f.id, f.key) } }
            if (!part.renameTo(to)) throw IOException("nicht abgelegt")
        } finally {
            part.delete()
        }
        to
    }

    private fun mime(f: ChatFile) = MimeTypeMap.getSingleton().getMimeTypeFromExtension(f.ext) ?: "application/octet-stream"

    /**
     * Zum Oeffnen in einer anderen App. null bei Apps (APK): die wuerden im Namen von
     * circle installiert, das fuer seine Updates installieren darf — nur speichern.
     */
    suspend fun openIntent(chat: String, f: ChatFile): Intent? {
        val type = mime(f)
        if (type == "application/vnd.android.package-archive" || f.ext in setOf("apk", "apks", "apkm", "xapk")) return null
        val uri = FileProvider.getUriForFile(context, authority, plain(chat, f))
        return Intent(Intent.ACTION_VIEW).setDataAndType(uri, type).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }

    /** Legt die Datei entschluesselt unter "Downloads" ab. */
    suspend fun save(chat: String, f: ChatFile) = withContext(Dispatchers.IO) {
        val src = plain(chat, f)
        val cr = context.contentResolver
        val uri = cr.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, ContentValues().apply {
            put(MediaStore.Downloads.DISPLAY_NAME, src.name)
            put(MediaStore.Downloads.MIME_TYPE, mime(f))
            put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
            put(MediaStore.Downloads.IS_PENDING, 1)
        }) ?: throw IOException("Downloads")
        try {
            (cr.openOutputStream(uri) ?: throw IOException("Downloads")).use { out -> src.inputStream().use { it.copyTo(out) } }
            cr.update(uri, ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }, null, null)
        } catch (e: Exception) {
            cr.delete(uri, null, null)
            throw e
        }
    }

    companion object {
        const val IMAGE_MAX = 25L * 1024 * 1024
        private val STAMP = DateTimeFormatter.ofPattern("yyyyMMdd_HHmmss", Locale.ROOT)
        private val NUMBER = Regex("""\d+\.\w+""")
    }
}
