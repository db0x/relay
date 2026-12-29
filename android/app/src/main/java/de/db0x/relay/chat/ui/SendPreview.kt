package de.db0x.relay.chat.ui

// Gewaehlt, noch nicht gesendet: gross ansehen, durchblaettern, etwas dazu
// schreiben, aussortieren. Erst der Senden-Knopf schickt es ab.

import android.graphics.Bitmap
import android.net.Uri
import android.text.format.Formatter
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.PlayCircle
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import de.db0x.relay.chat.R
import de.db0x.relay.chat.RelayApp
import de.db0x.relay.chat.data.ChatFile
import de.db0x.relay.chat.data.FileKind
import de.db0x.relay.chat.data.Picked
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Was sich zeigen laesst: [ready] erst, wenn feststeht, ob es ein Bild gibt. */
private data class Look(val info: Picked = Picked("", -1), val bmp: Bitmap? = null, val ready: Boolean = false) {
    val kind get() = ChatFile("", info.name, 0, "").kind
}

@Composable
private fun look(uri: Uri, px: Int): Look {
    val files = RelayApp.repo(LocalContext.current).files
    var l by remember(uri) { mutableStateOf(Look()) }
    LaunchedEffect(uri) {
        l = Look(withContext(Dispatchers.IO) { files.describe(uri) })
        l = l.copy(bmp = files.thumb(uri, px), ready = true)
    }
    return l
}

@Composable
fun SendPreview(title: String, picked: List<Uri>, captions: List<String>, onCaption: (Int, String) -> Unit, onRemove: (Int) -> Unit,
    onMore: () -> Unit, onCancel: () -> Unit, onSend: () -> Unit) {
    val pager = rememberPagerState { picked.size }
    val strip = rememberLazyListState()
    val scope = rememberCoroutineScope()
    val at = pager.currentPage.coerceIn(picked.indices)
    LaunchedEffect(at) { strip.animateScrollToItem(at) }
    val shown = look(picked[at], 240)
    val plain = shown.ready && shown.bmp == null
    Dialog(onCancel, DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        Column(Modifier.fillMaxSize().background(Color(0xFF0B0F14)).systemBarsPadding().imePadding()) {
            Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                IconButton(onCancel) { Icon(Icons.Default.Close, stringResource(R.string.common_cancel), tint = Color.White) }
                Text(title, Modifier.weight(1f).padding(horizontal = 8.dp), color = Color.White, fontSize = 17.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (picked.size > 1) {
                    Text("${at + 1}/${picked.size}", color = Color.White.copy(alpha = .75f), fontSize = 14.sp)
                    IconButton({ onRemove(at) }) { Icon(Icons.Default.Delete, stringResource(R.string.attach_remove), tint = Color.White) }
                }
            }
            HorizontalPager(pager, Modifier.weight(1f).fillMaxWidth(), pageSpacing = 12.dp) { i -> picked.getOrNull(i)?.let { Page(it) } }
            LazyRow(Modifier.fillMaxWidth().padding(vertical = 8.dp), strip, contentPadding = PaddingValues(horizontal = 12.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                itemsIndexed(picked) { i, uri -> Thumb(uri, i == at, captions.getOrNull(i).isNullOrBlank()) { scope.launch { pager.animateScrollToPage(i) } } }
                item {
                    Box(Modifier.size(60.dp).clip(RoundedCornerShape(10.dp)).background(Color.White.copy(alpha = .12f)).clickable(onClick = onMore), contentAlignment = Alignment.Center) {
                        Icon(Icons.Default.Add, stringResource(R.string.attach_more), tint = Color.White)
                    }
                }
            }
            Row(Modifier.fillMaxWidth().padding(start = 8.dp, end = 8.dp, bottom = 8.dp), verticalAlignment = Alignment.Bottom) {
                OutlinedTextField(captions.getOrNull(at) ?: "", { onCaption(at, it.take(ChatFile.CAPTION_MAX)) }, Modifier.weight(1f), maxLines = 4,
                    shape = RoundedCornerShape(22.dp), placeholder = { Text(stringResource(if (plain) R.string.chat_input else R.string.chat_file_caption)) },
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                    colors = OutlinedTextFieldDefaults.colors(focusedTextColor = Color.White, unfocusedTextColor = Color.White, cursorColor = Color.White,
                        focusedPlaceholderColor = Color.White.copy(alpha = .6f), unfocusedPlaceholderColor = Color.White.copy(alpha = .6f),
                        unfocusedBorderColor = Color.White.copy(alpha = .35f), focusedBorderColor = Color.White.copy(alpha = .8f)))
                Spacer(Modifier.width(8.dp))
                FilledIconButton(onSend, Modifier.size(52.dp)) { Icon(Icons.AutoMirrored.Filled.Send, stringResource(R.string.chat_send)) }
            }
        }
    }
}

@Composable
private fun Page(uri: Uri) {
    val l = look(uri, 1600)
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        val b = l.bmp
        if (b != null) {
            Image(b.asImageBitmap(), l.info.name, Modifier.fillMaxSize(), contentScale = ContentScale.Fit)
            if (l.kind == FileKind.VIDEO) Icon(Icons.Default.PlayCircle, null, Modifier.size(64.dp), tint = Color.White.copy(alpha = .85f))
        } else if (!l.ready) CircularProgressIndicator(color = Color.White)
        else Column(Modifier.padding(32.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Icon(iconOf(l.info.name), null, Modifier.size(88.dp), tint = Color.White.copy(alpha = .85f))
            Text(l.info.name, color = Color.White, fontSize = 17.sp, textAlign = TextAlign.Center)
            if (l.info.size >= 0) Text(Formatter.formatShortFileSize(LocalContext.current, l.info.size), color = Color.White.copy(alpha = .7f), fontSize = 14.sp)
        }
    }
}

/** Punkt unten rechts: hier steht schon etwas dazu. */
@Composable
private fun Thumb(uri: Uri, current: Boolean, bare: Boolean, onClick: () -> Unit) {
    val l = look(uri, 240)
    val shape = RoundedCornerShape(10.dp)
    Box(Modifier.size(60.dp).clip(shape).background(Color.White.copy(alpha = .12f))
        .then(if (current) Modifier.border(2.dp, Color.White, shape) else Modifier).clickable(onClick = onClick), contentAlignment = Alignment.Center) {
        val b = l.bmp
        if (b != null) Image(b.asImageBitmap(), l.info.name, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
        else if (l.ready) Icon(iconOf(l.info.name), l.info.name, tint = Color.White.copy(alpha = .85f))
        if (!bare) Box(Modifier.align(Alignment.BottomEnd).padding(5.dp).size(10.dp).clip(RoundedCornerShape(5.dp)).background(Brand)
            .border(1.dp, Color.White, RoundedCornerShape(5.dp)))
    }
}
