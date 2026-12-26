package de.db0x.relay.chat.ui

// Reaktionen und Zitate im Gespraech — Gegenstueck zu gespraech.js im Browser.

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import de.db0x.relay.chat.R
import de.db0x.relay.chat.data.ChatState

/** Was man meistens will; dieselben wie SCHNELL im Browser. */
private val QUICK = listOf("👍", "❤️", "😂", "😮", "😢", "🙏")

/** Die Auswahl des Browsers (EMOJI_GROUPS in backend/public/js/notes/emoji.js). */
private val GROUPS = listOf(
    R.string.emoji_g_faces to "😀 😃 😄 😁 😊 🙂 😉 😍 🥰 😘 🤩 😎 🤓 🥳 🤗 🤔 😐 😴 😢 😭 😅 😂 🤣 😳 😱 😡 🤒 🤢 🥶 🥵",
    R.string.emoji_g_gestures to "👍 👎 👌 ✌️ 🤞 👏 🙌 🙏 💪 🤝 👋 ✊ 🫶 ❤️ 💔 💖 ⭐ ✨ 🔥 💯",
    R.string.emoji_g_people to "👶 🧒 👩 👨 👵 👴 👪 🐶 🐱 🐭 🐰 🦊 🐻 🐼 🐨 🦁 🐷 🐸 🐥 🦄 🐝 🐟 🐢 🦋",
    R.string.emoji_g_food to "🍎 🍌 🍓 🍒 🍇 🍉 🥕 🥦 🍞 🧀 🥚 🍗 🍕 🍔 🌭 🍟 🥗 🍝 🍰 🎂 🍪 🍫 🍬 ☕ 🍵 🥤 🍺 🍷",
    R.string.emoji_g_activity to "⚽ 🏀 🎾 🏊 🚴 🏃 🧘 🎣 🎿 ⛺ 🎮 🎲 🎸 🎹 🎤 🎧 🎨 📚 ✏️ 🎬 🎉 🎈 🎁 🏆",
    R.string.emoji_g_travel to "🚗 🚌 🚂 ✈️ 🚀 🚲 ⛵ 🏠 🏡 🏫 🏥 🏖️ ⛰️ 🌳 🌻 🌈 ☀️ ⛅ 🌧️ ❄️ ⛄ 🌙 🗺️ 📍",
    R.string.emoji_g_objects to "📱 💻 ⌚ 📷 💡 🔑 🔒 🧹 🧺 🛒 💊 💉 🩹 🧰 🔧 🔨 📦 ✉️ 📝 📅 📎 ✂️ 🧾 💶",
    R.string.emoji_g_symbols to "✅ ❌ ❗ ❓ ⚠️ ⏰ ⏳ 🔔 🔕 ➕ ➖ 🔴 🟠 🟡 🟢 🔵 🟣 ⬆️ ⬇️ ➡️ ⬅️ ♻️ ⚡ 🎯",
).map { (name, list) -> name to list.split(" ") }

@Composable
private fun you() = stringResource(R.string.chat_youPrefix).trimEnd(':')

/** Oben im Menue einer Nachricht. [onPick] mit null: alle Emojis zeigen. */
@Composable
fun QuickReactions(mine: String?, onPick: (String?) -> Unit) {
    Row(Modifier.padding(horizontal = 6.dp)) {
        for (emoji in QUICK) Box(Modifier.size(38.dp).clip(CircleShape)
            .background(if (emoji == mine) MaterialTheme.colorScheme.primary.copy(alpha = .22f) else Color.Transparent)
            .clickable { onPick(emoji) }, contentAlignment = Alignment.Center) { Text(emoji, fontSize = 22.sp) }
        IconButton({ onPick(null) }, Modifier.size(38.dp)) {
            Icon(Icons.Default.Add, stringResource(R.string.chat_react_more), tint = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
    HorizontalDivider(Modifier.padding(vertical = 4.dp))
}

/** In Gruppen: wer womit reagiert hat. */
@Composable
fun WhoReacted(state: ChatState, reactions: Map<String, String>) {
    val context = LocalContext.current
    val you = you()
    Column(Modifier.width(266.dp).padding(horizontal = 12.dp, vertical = 2.dp)) {
        for ((emoji, who) in reactions.entries.groupBy({ it.value }, { it.key })) {
            Text(emoji + "  " + who.joinToString(", ") { if (it == state.me?.handle) you else nameOf(context, state, it) },
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
    HorizontalDivider(Modifier.padding(vertical = 4.dp))
}

/** Unter der Blase, gleiche zusammengefasst; Antippen oeffnet das Menue der Nachricht. */
@Composable
fun ReactionChips(reactions: Map<String, String>, me: String?, onClick: () -> Unit) {
    Row(Modifier.offset(y = (-5).dp).padding(horizontal = 10.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        for ((emoji, who) in reactions.entries.groupBy({ it.value }, { it.key })) {
            val primary = MaterialTheme.colorScheme.primary
            val shape = RoundedCornerShape(12.dp)
            Row(Modifier.clip(shape).background(MaterialTheme.colorScheme.surface)
                .background(if (me in who) primary.copy(alpha = .18f) else Color.Transparent)
                .border(1.dp, if (me in who) primary.copy(alpha = .6f) else MaterialTheme.colorScheme.outlineVariant, shape)
                .clickable(onClick = onClick).padding(horizontal = 7.dp, vertical = 2.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(emoji, fontSize = 14.sp)
                if (who.size > 1) Text("${who.size}", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun EmojiSheet(close: () -> Unit, onPick: (String) -> Unit) {
    ModalBottomSheet(close) {
        LazyVerticalGrid(GridCells.Adaptive(44.dp), Modifier.height(380.dp), contentPadding = PaddingValues(horizontal = 12.dp, vertical = 4.dp)) {
            for ((name, list) in GROUPS) {
                item(span = { GridItemSpan(maxLineSpan) }) {
                    Text(stringResource(name), Modifier.padding(top = 10.dp, bottom = 2.dp), style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                items(list) { Box(Modifier.size(44.dp).clip(CircleShape).clickable { onPick(it) }, contentAlignment = Alignment.Center) { Text(it, fontSize = 24.sp) } }
            }
        }
    }
}

/**
 * Die zitierte Nachricht: wer und was. Uebertragen wird nur ihre Nummer, der
 * Text kommt aus der Nachricht selbst — geloescht ist er damit auch hier weg.
 * [ink]: Farbe auf der blauen Blase, sonst null.
 */
@Composable
fun Quote(state: ChatState, chat: String, seq: Long, ink: Color?, lines: Int, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val e = state.entryOf(chat, seq)
    val text = if (e == null || e.deleted) null else state.textOf(chat, seq)
    val color = ink ?: MaterialTheme.colorScheme.onSurface
    Row(modifier.height(IntrinsicSize.Min)) {
        Box(Modifier.width(3.dp).fillMaxHeight().background(ink ?: MaterialTheme.colorScheme.primary))
        Column(Modifier.padding(horizontal = 8.dp, vertical = 4.dp)) {
            if (e != null) Text(if (e.from == state.me?.handle) you() else nameOf(context, state, e.from), color = ink ?: MaterialTheme.colorScheme.primary,
                fontSize = 13.sp, lineHeight = 17.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(text?.replace(Regex("\\s+"), " ") ?: when {
                e == null -> stringResource(R.string.chat_quote_gone)
                e.deleted -> stringResource(R.string.chat_msgDeleted)
                !state.hasText(chat, seq) -> "…"
                else -> "🔒 " + stringResource(R.string.chat_unreadable)
            }, color = color.copy(alpha = .85f), fontSize = 13.sp, lineHeight = 17.sp, maxLines = lines, overflow = TextOverflow.Ellipsis,
                fontStyle = if (text == null) FontStyle.Italic else FontStyle.Normal)
        }
    }
}

/** Ueber dem Eingabefeld: worauf gerade geantwortet wird. */
@Composable
fun QuoteBar(state: ChatState, chat: String, seq: Long, close: () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(start = 12.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Quote(state, chat, seq, null, 1, Modifier.weight(1f).clip(RoundedCornerShape(7.dp)).background(MaterialTheme.colorScheme.surfaceVariant))
        IconButton(close) { Icon(Icons.Default.Close, stringResource(R.string.chat_quote_cancel), Modifier.size(20.dp)) }
    }
}
