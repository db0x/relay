package de.db0x.relay.chat.ui

// Dateien im Gespraech — Gegenstueck zu dateien.js im Browser: Bilder als
// Bild in der Blase und gross auf Antippen, alles Uebrige als Kachel, die
// eine andere App oeffnet.

import android.content.ActivityNotFoundException
import android.content.Context
import android.graphics.Bitmap
import android.net.Uri
import android.text.format.Formatter
import android.widget.Toast
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.rememberTransformableState
import androidx.compose.foundation.gestures.transformable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.InsertDriveFile
import androidx.compose.material.icons.filled.AudioFile
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Download
import androidx.compose.material.icons.filled.Image
import androidx.compose.material.icons.filled.PictureAsPdf
import androidx.compose.material.icons.filled.VideoFile
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import de.db0x.relay.chat.R
import de.db0x.relay.chat.RelayApp
import de.db0x.relay.chat.data.ChatFile
import de.db0x.relay.chat.data.FileKind
import de.db0x.relay.chat.data.Files
import de.db0x.relay.chat.data.Picked
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

private fun iconOf(name: String): ImageVector = when (ChatFile("", name, 0, "").kind) {
    FileKind.IMAGE -> Icons.Default.Image
    FileKind.VIDEO -> Icons.Default.VideoFile
    FileKind.AUDIO -> Icons.Default.AudioFile
    FileKind.OTHER -> if (ChatFile.extension(name) == "pdf") Icons.Default.PictureAsPdf else Icons.AutoMirrored.Filled.InsertDriveFile
}

/** Wird das als Bild gezeigt? Sehr grosse nicht, die gehen an eine andere App. */
val ChatFile.shown get() = kind == FileKind.IMAGE && size <= Files.IMAGE_MAX

private fun toast(context: Context, text: Int) = Toast.makeText(context, text, Toast.LENGTH_LONG).show()

/** In einer anderen App oeffnen. */
suspend fun openFile(context: Context, chat: String, f: ChatFile) {
    try {
        val intent = RelayApp.repo(context).files.openIntent(chat, f)
        if (intent == null) toast(context, R.string.file_noApp) else context.startActivity(intent)
    } catch (e: CancellationException) { throw e
    } catch (e: ActivityNotFoundException) { toast(context, R.string.file_noApp)
    } catch (e: Exception) { android.util.Log.w("relay-chat", "Datei", e); toast(context, R.string.chat_file_gone) }
}

suspend fun saveFile(context: Context, chat: String, f: ChatFile) {
    try {
        RelayApp.repo(context).files.save(chat, f)
        toast(context, R.string.file_saved)
    } catch (e: CancellationException) { throw e
    } catch (e: Exception) { android.util.Log.w("relay-chat", "Datei", e); toast(context, R.string.chat_file_gone) }
}

/** Die Datei in der Blase. Antippen und Halten gehoeren der Blase. [ready]: sie liegt schon auf dem Server. */
@Composable
fun FileBody(chat: String, f: ChatFile, ink: Color, ready: Boolean, busy: Boolean) {
    val files = RelayApp.repo(LocalContext.current).files
    var bmp by remember(f.id) { mutableStateOf<Bitmap?>(files.cached(f.id)) }
    var broken by remember(f.id) { mutableStateOf(false) }
    // f.key: beim Hochladen erscheint das eigene Bild, sobald es vorbereitet ist
    LaunchedEffect(f.id, ready, f.w) {
        if (!f.shown || bmp != null) return@LaunchedEffect
        bmp = if (ready) files.image(chat, f) else files.cached(f.id)
        broken = ready && bmp == null
    }
    if (f.shown && !broken && (ready || bmp != null)) {
        // Platz vorab in der richtigen Form, damit der Verlauf beim Laden nicht springt
        val b = bmp
        val w = if (f.w > 0) f.w else b?.width ?: 4
        val h = if (f.h > 0) f.h else b?.height ?: 3
        val ratio = (w.toFloat() / h).coerceIn(.4f, 3f)
        Box(Modifier.width(if (ratio < 1f) (320 * ratio).coerceAtLeast(130f).dp else 276.dp).aspectRatio(ratio)
            .clip(RoundedCornerShape(12.dp)).background(ink.copy(alpha = .12f)), contentAlignment = Alignment.Center) {
            if (b != null) Image(b.asImageBitmap(), f.name, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
            else CircularProgressIndicator(Modifier.size(28.dp), color = ink.copy(alpha = .6f), strokeWidth = 2.dp)
        }
        return
    }
    Row(Modifier.clip(RoundedCornerShape(12.dp)).background(ink.copy(alpha = .12f)).padding(horizontal = 10.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        if (busy) CircularProgressIndicator(Modifier.size(28.dp), color = ink, strokeWidth = 2.dp)
        else Icon(iconOf(f.name), null, Modifier.size(28.dp), tint = ink)
        Column(Modifier.width(190.dp)) {
            Text(f.name, color = ink, fontSize = 15.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
            Text(if (broken) stringResource(R.string.chat_file_gone) else Formatter.formatShortFileSize(LocalContext.current, f.size),
                color = ink.copy(alpha = .75f), fontSize = 12.sp)
        }
    }
}

/** Gewaehlt, noch nicht gesendet: steht ueber dem Eingabefeld. */
@Composable
fun Tray(picked: List<Uri>, onRemove: (Int) -> Unit) {
    if (picked.isEmpty()) return
    val context = LocalContext.current
    val files = RelayApp.repo(context).files
    LazyRow(Modifier.fillMaxWidth(), contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 10.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        itemsIndexed(picked) { i, uri ->
            var info by remember(uri) { mutableStateOf(Picked("…", -1)) }
            LaunchedEffect(uri) { info = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) { files.describe(uri) } }
            Row(Modifier.clip(RoundedCornerShape(18.dp)).border(1.dp, MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(18.dp))
                .padding(start = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(iconOf(info.name), null, Modifier.size(18.dp), tint = MaterialTheme.colorScheme.primary)
                Column(Modifier.padding(start = 8.dp)) {
                    Text(info.name, Modifier.width(140.dp), fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
                    if (info.size >= 0) Text(Formatter.formatShortFileSize(context, info.size), fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                IconButton({ onRemove(i) }) { Icon(Icons.Default.Close, stringResource(R.string.chat_file_remove, info.name), Modifier.size(18.dp)) }
            }
        }
    }
}

/** Ein Bild gross: zwei Finger zum Vergroessern. */
@Composable
fun ImageViewer(chat: String, f: ChatFile, close: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val files = RelayApp.repo(context).files
    var bmp by remember(f.id) { mutableStateOf<Bitmap?>(files.cached(f.id)) }
    LaunchedEffect(f.id) { if (bmp == null) { bmp = files.image(chat, f); if (bmp == null) { toast(context, R.string.chat_file_gone); close() } } }
    var scale by remember { mutableFloatStateOf(1f) }
    var offset by remember { mutableStateOf(Offset.Zero) }
    val zoom = rememberTransformableState { z, pan, _ ->
        scale = (scale * z).coerceIn(1f, 6f)
        offset = if (scale == 1f) Offset.Zero else offset + pan
    }
    Dialog(close, DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        Box(Modifier.fillMaxSize().background(Color.Black)) {
            bmp?.let {
                Image(it.asImageBitmap(), f.name, Modifier.fillMaxSize().transformable(zoom)
                    .graphicsLayer { scaleX = scale; scaleY = scale; translationX = offset.x; translationY = offset.y }, contentScale = ContentScale.Fit)
            } ?: CircularProgressIndicator(Modifier.align(Alignment.Center), color = Color.White)
            Row(Modifier.fillMaxWidth().background(Color(0x99000000)).systemBarsPadding().padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                IconButton(close) { Icon(Icons.Default.Close, stringResource(R.string.common_close), tint = Color.White) }
                Text(f.name, Modifier.weight(1f).padding(horizontal = 8.dp), color = Color.White, maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
                IconButton({ scope.launch { saveFile(context, chat, f) } }) { Icon(Icons.Default.Download, stringResource(R.string.common_download), tint = Color.White) }
            }
        }
    }
}
