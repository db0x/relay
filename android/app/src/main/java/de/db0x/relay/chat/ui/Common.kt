package de.db0x.relay.chat.ui

// Bausteine der Oberflaeche — Gegenstueck zu bausteine.js im Browser:
// Farben, Avatar mit Statusring, Haken, Zeiten, Systemtexte.

import android.content.Context
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Groups
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.paint
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil3.compose.AsyncImage
import de.db0x.relay.chat.R
import de.db0x.relay.chat.RelayApp
import de.db0x.relay.chat.data.ChatState
import de.db0x.relay.chat.data.Entry
import de.db0x.relay.chat.data.Member
import de.db0x.relay.chat.data.Tick
import java.text.DateFormat
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.time.format.TextStyle
import java.time.temporal.ChronoUnit
import java.util.Locale

// Relays Farben (Bootstrap): Blau fuer eigene Blasen und Knoepfe
val Brand = Color(0xFF0D6EFD)
val ReadGreen = Color(0xFF22C55E)       // gelesen, auf der blauen Blase (wie index.css)
val ReadGreenPlain = Color(0xFF16A34A)  // gelesen, ohne Blase
val StatusActive = Color(0xFF22C55E)
val StatusIdle = Color(0xFFF59E0B)
val StatusDnd = Color(0xFFDC3545)

@Composable
fun RelayTheme(content: @Composable () -> Unit) {
    val dark = isSystemInDarkTheme()
    val scheme = if (dark) darkColorScheme(
        primary = Color(0xFF6EA8FE), onPrimary = Color(0xFF00214F),
        background = Color(0xFF121418), surface = Color(0xFF121418),
        surfaceVariant = Color(0xFF2B3035), surfaceContainer = Color(0xFF1C1F23),
    ) else lightColorScheme(
        primary = Brand, onPrimary = Color.White,
        background = Color.White, surface = Color.White,
        surfaceVariant = Color(0xFFF1F3F5), surfaceContainer = Color(0xFFF8F9FA),
    )
    MaterialTheme(colorScheme = scheme, content = content)
}

/** Dezentes Linienmuster als Hintergrund: das Bild ist nur die Schablone, die Farbe kommt aus dem Theme: hell warmes Silber, dunkel Blau. */
@Composable
fun Modifier.chatPattern(): Modifier = clipToBounds().paint(painterResource(R.drawable.chat_pattern), sizeToIntrinsics = false,
    alignment = Alignment.TopCenter, contentScale = ContentScale.Crop, alpha = if (isSystemInDarkTheme()) .11f else .26f,
    colorFilter = ColorFilter.tint(if (isSystemInDarkTheme()) MaterialTheme.colorScheme.primary else Color(0xFFC1BAB1)))

/** Farbton aus dem Handle — dieselbe Formel wie hueOf() im Browser. */
fun hueOf(handle: String): Float {
    var x = 0L
    for (ch in handle) x = (x * 31 + ch.code) and 0xFFFFFFFFL
    return (x % 360).toFloat()
}

fun initials(name: String): String {
    val words = name.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }
    val first = words.firstOrNull()?.let { it.substring(0, it.offsetByCodePoints(0, 1)) } ?: "?"
    val second = if (words.size > 1) words.last().let { it.substring(0, it.offsetByCodePoints(0, 1)) } else ""
    return (first + second).uppercase()
}

@Composable
fun Avatar(name: String, handle: String, member: Member?, size: Dp = 44.dp, group: Boolean = false, showStatus: Boolean = true) {
    val api = RelayApp.repo(LocalContext.current).api
    val ring = when {
        group || !showStatus || member == null -> null
        member.status == "dnd" -> StatusDnd
        member.status == "idle" -> StatusIdle
        member.status == "active" || member.online -> StatusActive
        else -> null
    }
    Box(
        Modifier.size(size).then(if (ring != null) Modifier.border(2.dp, ring, CircleShape) else Modifier)
            .padding(if (ring != null) 3.dp else 0.dp).clip(CircleShape)
            .background(Color.hsl(hueOf(handle), .45f, if (isSystemInDarkTheme()) .35f else .82f)),
        contentAlignment = Alignment.Center,
    ) {
        when {
            group -> Icon(Icons.Default.Groups, null, tint = MaterialTheme.colorScheme.onSurface.copy(alpha = .7f), modifier = Modifier.size(size * .55f))
            member?.avatar != null -> AsyncImage(api.avatarUrl(member.avatar), null, contentScale = ContentScale.Crop, modifier = Modifier.size(size))
            else -> Text(initials(name), fontWeight = FontWeight.SemiBold, fontSize = (size.value * .36f).sp,
                color = MaterialTheme.colorScheme.onSurface.copy(alpha = .8f))
        }
    }
}

/** Die Haken an einer eigenen Nachricht. `onBubble`: auf der blauen Blase. */
@Composable
fun Ticks(tick: Tick, onBubble: Boolean, base: Color, modifier: Modifier = Modifier, label: String? = null) {
    val icon = if (tick == Tick.SENT) R.drawable.ic_tick else R.drawable.ic_tick_double
    val color = when {
        tick == Tick.READ && onBubble -> ReadGreen
        tick == Tick.READ -> ReadGreenPlain
        else -> base
    }
    val desc = label ?: stringResource(when (tick) { Tick.SENT -> R.string.chat_tick_sent; Tick.GOT -> R.string.chat_tick_got; Tick.READ -> R.string.chat_tick_read })
    Icon(painterResource(icon), desc, tint = color, modifier = modifier.size(17.dp))
}

// ------------------------------------------------------------------ Zeiten
private fun zone() = ZoneId.systemDefault()
private fun day(at: Long) = Instant.ofEpochMilli(at).atZone(zone()).toLocalDate()

fun clock(at: Long): String = DateFormat.getTimeInstance(DateFormat.SHORT).format(at)

/** Kurz fuer die Liste: Uhrzeit, gestern, Wochentag, Datum (wie kurzeZeit()). */
fun shortTime(context: Context, at: Long): String {
    val days = ChronoUnit.DAYS.between(day(at), LocalDate.now(zone()))
    return when {
        days == 0L -> clock(at)
        days == 1L -> context.getString(R.string.chat_yesterdayShort)
        days < 7 -> day(at).dayOfWeek.getDisplayName(TextStyle.SHORT, Locale.getDefault())
        else -> day(at).format(DateTimeFormatter.ofLocalizedDate(FormatStyle.SHORT))
    }
}

/** Ueberschrift zwischen Tagen (wie tagLabel()). */
fun dayLabel(context: Context, at: Long): String {
    val d = day(at)
    val days = ChronoUnit.DAYS.between(d, LocalDate.now(zone()))
    return when (days) {
        0L -> context.getString(R.string.chat_day_today)
        1L -> context.getString(R.string.chat_day_yesterday)
        else -> {
            val pattern = if (d.year == LocalDate.now(zone()).year) "EEEE, d. MMMM" else "EEEE, d. MMMM yyyy"
            d.format(DateTimeFormatter.ofPattern(if (Locale.getDefault().language == "de") pattern else pattern.replace("d. ", "d ")))
        }
    }
}

fun sameDay(a: Long, b: Long) = day(a) == day(b)

/** "zuletzt online vor …" (wie zuletztDa()). */
fun lastSeen(context: Context, seen: Long?): String {
    if (seen == null) return context.getString(R.string.chat_st_offline)
    val s = (System.currentTimeMillis() - seen) / 1000
    val ago = if (s < 60) context.getString(R.string.chat_st_justNow)
    else android.text.format.DateUtils.getRelativeTimeSpanString(seen, System.currentTimeMillis(), android.text.format.DateUtils.MINUTE_IN_MILLIS).toString().replaceFirstChar { it.lowercase() }
    return context.getString(R.string.chat_st_lastSeen, ago)
}

fun statusText(context: Context, m: Member?): String = when {
    m == null -> context.getString(R.string.chat_formerMember)
    m.status == "dnd" -> context.getString(R.string.chat_st_dnd)
    m.status == "idle" -> context.getString(R.string.chat_st_away)
    m.status == "active" || m.online -> context.getString(R.string.chat_st_online)
    else -> lastSeen(context, m.seen)
}

fun nameOf(context: Context, s: ChatState, handle: String?): String =
    s.member(handle)?.name ?: (if (handle == s.me?.handle) s.me?.name else null) ?: context.getString(R.string.chat_formerMember)

/** Text einer Systemzeile (wie systemText()). */
fun systemText(context: Context, s: ChatState, e: Entry): String {
    val sys = e.sys ?: return ""
    val mine = e.from == s.me?.handle
    val by = nameOf(context, s, e.from)
    val name = sys.name ?: ""
    val who = (sys.who ?: emptyList()).joinToString(", ") { if (it == s.me?.handle) context.getString(R.string.chat_sys_you) else nameOf(context, s, it) }
    fun pick(me: Int, other: Int, vararg args: Any) = if (mine) context.getString(me, *args) else context.getString(other, by, *args)
    return when (sys.t) {
        "created" -> if (name.isNotEmpty()) pick(R.string.chat_sys_createdNamed_me, R.string.chat_sys_createdNamed_other, name)
            else pick(R.string.chat_sys_created_me, R.string.chat_sys_created_other)
        "renamed" -> if (name.isNotEmpty()) pick(R.string.chat_sys_renamed_me, R.string.chat_sys_renamed_other, name)
            else pick(R.string.chat_sys_unnamed_me, R.string.chat_sys_unnamed_other)
        "added" -> pick(R.string.chat_sys_added_me, R.string.chat_sys_added_other, who)
        "left" -> pick(R.string.chat_sys_left_me, R.string.chat_sys_left_other)
        "gone" -> context.getString(R.string.chat_sys_gone)
        else -> ""
    }
}

/** Fehlerschluessel des Servers -> Text (wie FEHLER in zustand.js). */
fun errorText(context: Context, key: String): String {
    val id = when (key) {
        "err.slowDown" -> R.string.chat_srv_slowDown
        "err.offline" -> R.string.chat_srv_offline
        "auth.err.badLogin" -> R.string.chat_srv_badLogin
        "auth.err.network" -> R.string.chat_srv_network
        "auth.err.badRequest" -> R.string.chat_srv_badRequest
        "auth.err.noSession" -> R.string.chat_srv_noSession
        "chat.err.unknown" -> R.string.chat_srv_unknown
        "chat.err.unknownMember" -> R.string.chat_srv_unknownMember
        "chat.err.nobody" -> R.string.chat_srv_nobody
        "chat.err.tooMany" -> R.string.chat_srv_tooMany
        "chat.err.notGroup" -> R.string.chat_srv_notGroup
        "chat.err.notYours" -> R.string.chat_srv_notYours
        "chat.err.badMessage" -> R.string.chat_srv_badMessage
        "chat.err.file" -> R.string.chat_srv_file
        else -> R.string.chat_srv_server
    }
    return context.getString(id)
}

/** Nur Emoji (bis zu drei): gross und ohne Blase (wie emojiOnly()). */
fun emojiOnly(text: String): Boolean {
    val t = text.trim()
    if (t.isEmpty() || t.length > 24) return false
    val re = Regex("^(?:\\p{So}|\\p{Sk}|[\\u200D\\uFE0F\\u20E3]|[\\uD83C-\\uDBFF][\\uDC00-\\uDFFF]|\\s)+$")
    if (!re.matches(t)) return false
    val it = java.text.BreakIterator.getCharacterInstance()
    it.setText(t.replace(" ", ""))
    var n = 0
    while (it.next() != java.text.BreakIterator.DONE) n++
    return n in 1..3
}

@Composable
fun membersLine(count: Int): String = pluralStringResource(R.plurals.chat_members, count, count)
