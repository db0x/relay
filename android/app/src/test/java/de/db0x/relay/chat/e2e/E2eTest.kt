package de.db0x.relay.chat.e2e

import de.db0x.relay.chat.data.ChatFile
import de.db0x.relay.chat.data.isEmoji
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.io.File

// Gegenprobe zur Browser-Seite: js-vectors.json hat backend/public/js/chat/crypto.js
// erzeugt (Skript siehe README). Umgekehrt schreibt kotlinVektorenFuerJs() eine
// Datei, die dasselbe Skript im Browser-Code oeffnet.
class E2eTest {
    @Serializable
    data class Vectors(
        val pwA: String, val savedA: SavedKey, val pwB: String, val savedB: SavedKey,
        val chat: String, val text: String, val env: Envelope, val safety: String,
        val fileEnv: Envelope, val fileText: String, val fileCt: String, val fileContent: String,
        val quoteEnv: Envelope, val reactEnv: Envelope,
        val files: List<KtFile> = emptyList(),
    )
    @Serializable
    data class KtFile(val name: String, val id: String, val key: String, val size: Int)

    private val json = Json { ignoreUnknownKeys = true; prettyPrint = true }
    private val v = json.decodeFromString(Vectors.serializer(), javaClass.getResource("/js-vectors.json")!!.readText())

    @Test fun oeffnetSchluesselAusDemBrowser() {
        assertNotNull(E2e.unwrapKey(v.savedA, v.pwA))
        assertNotNull(E2e.unwrapKey(v.savedB, v.pwB))
        assertNull("falsches Passwort", E2e.unwrapKey(v.savedA, v.pwB))
    }

    @Test fun liestNachrichtAusDemBrowser() {
        val a = E2e.unwrapKey(v.savedA, v.pwA)!!
        val b = E2e.unwrapKey(v.savedB, v.pwB)!!
        assertEquals(v.text, E2e.decrypt(b, v.chat, v.env))
        assertEquals("der Absender liest mit", v.text, E2e.decrypt(a, v.chat, v.env))
        assertNull("anderer Chat", E2e.decrypt(b, "ffffffffffffffff", v.env))
    }

    @Test fun liestDateiAusDemBrowser() {
        val b = E2e.unwrapKey(v.savedB, v.pwB)!!
        val text = E2e.decrypt(b, v.chat, v.fileEnv)!!
        assertEquals(v.fileText, text)
        assertNull("ohne Kennung kein Text", E2e.decrypt(b, v.chat, v.fileEnv.copy(f = null)))
        assertNull("andere Kennung", E2e.decrypt(b, v.chat, v.fileEnv.copy(f = "cd".repeat(16))))
        val f = ChatFile.read(text, v.fileEnv.f!!)!!
        assertEquals("📷 Foto.jpg", f.line)
        assertEquals(text, f.write())
        val out = ByteArrayOutputStream()
        E2e.decryptFile(E2e.unb64(v.fileCt).inputStream(), out, v.chat, f.id, f.key)
        assertEquals(v.fileContent, out.toByteArray().decodeToString())
    }

    @Test fun liestZitatUndReaktionAusDemBrowser() {
        val a = E2e.unwrapKey(v.savedA, v.pwA)!!
        val b = E2e.unwrapKey(v.savedB, v.pwB)!!
        assertEquals(Opened("Ja, gern", 41), E2e.open(b, v.chat, v.quoteEnv))
        assertEquals("ohne Zitat bleibt der Text", Opened("Ja, gern", null), E2e.open(b, v.chat, v.quoteEnv.copy(q = null)))
        assertEquals("fremdes Zitat", Opened("Ja, gern", null),
            E2e.open(b, v.chat, v.quoteEnv.copy(q = E2e.encrypt(a, v.chat, "x", emptyList(), quote = 7).q)))
        assertEquals("❤️", E2e.decryptReaction(b, v.chat, 41, v.reactEnv))
        assertNull("andere Nachricht", E2e.decryptReaction(b, v.chat, 42, v.reactEnv))
        assertNull("keine Nachricht", E2e.decrypt(b, v.chat, v.reactEnv))
    }

    @Test fun nurEmojisAlsReaktion() {
        for (s in listOf("👍", "❤️", "👍🏽", "👨‍👩‍👧", "🇩🇪", "1️⃣", "☀️", "✌️")) assertTrue(s, isEmoji(s))
        for (s in listOf("", "a", "12", "ok 👍", "👍\n", "👍".repeat(20))) assertTrue(s, !isEmoji(s))
    }

    private val mib = 1024 * 1024
    private fun data(n: Int) = ByteArray(n) { (it * 31).toByte() }

    @Test fun dateiInStuecken() {
        val id = "ab".repeat(16)
        for (n in listOf(0, 5, mib, mib + 1, 2 * mib)) {
            val enc = ByteArrayOutputStream()
            val (key, size) = E2e.encryptFile(data(n).inputStream(), enc, v.chat, id)
            assertEquals(n.toLong(), size)
            val ct = enc.toByteArray()
            fun open(b: ByteArray, id2: String = id) = runCatching {
                ByteArrayOutputStream().also { E2e.decryptFile(b.inputStream(), it, v.chat, id2, key) }.toByteArray()
            }.getOrNull()
            assertArrayEquals(data(n), open(ct))
            assertNull("andere Kennung", open(ct, "cd".repeat(16)))
            if (n > mib) assertNull("abgeschnitten", open(ct.copyOf(mib + 16)))
            if (n == 2 * mib) assertNull("vertauscht", open(ct.copyOfRange(mib + 16, ct.size) + ct.copyOf(mib + 16)))
        }
        assertTrue(runCatching { E2e.encryptFile(data(11).inputStream(), ByteArrayOutputStream(), v.chat, id, 10) }.exceptionOrNull() is E2e.TooBig)
    }

    @Test fun dateiangabe() {
        val key = "A".repeat(43) + "="
        fun read(t: String) = ChatFile.read(t, "ab".repeat(16))
        assertEquals("_etc_x.txt", read("""{"n":"/etc/x.txt","s":1,"k":"$key"}""")!!.name)
        assertEquals("a.gpj.exe", read("{\"n\":\"a\u202E.gpj.exe\",\"s\":1,\"k\":\"$key\"}")!!.name)
        val mit = read("""{"n":"x.jpg","s":1,"k":"$key","c":" Am See\n"}""")!!
        assertEquals("Am See", mit.caption)
        assertEquals("📷 Am See", mit.line)
        assertEquals(mit, read(mit.write()))
        assertEquals("📷 x.jpg", read("""{"n":"x.jpg","s":1,"k":"$key"}""")!!.line)
        assertNull(read("Hallo"))
        assertNull(read("""{"n":"x","s":1,"k":"kurz"}"""))
        assertNull(read("""{"n":"x","s":-1,"k":"$key"}"""))
        assertNull(ChatFile.read("""{"n":"x","s":1,"k":"$key"}""", "../x"))
    }

    @Test fun sicherheitscodeWieImBrowser() {
        assertEquals(v.safety, E2e.safetyCode("ANNA22", v.savedA.pub, v.savedA.kem, "BEN333", v.savedB.pub, v.savedB.kem))
        assertEquals(v.safety, E2e.safetyCode("BEN333", v.savedB.pub, v.savedB.kem, "ANNA22", v.savedA.pub, v.savedA.kem))
    }

    @Test fun eigeneNachrichtGehtAuf() {
        val a = E2e.unwrapKey(v.savedA, v.pwA)!!
        val b = E2e.unwrapKey(v.savedB, v.pwB)!!
        val env = E2e.encrypt(b, v.chat, "Antwort aus Kotlin ✓", listOf(Recipient(a.pub, a.kem)))
        assertEquals("Antwort aus Kotlin ✓", E2e.decrypt(a, v.chat, env))
        assertEquals("Antwort aus Kotlin ✓", E2e.decrypt(b, v.chat, env))
    }

    @Test fun neuerSchluesselUndRohform() {
        val (key, saved) = E2e.createKey("Neu-Passwort-3#")
        assertEquals(key.pub, E2e.unwrapKey(saved, "Neu-Passwort-3#")!!.pub)
        val (x, seed) = key.export()
        assertNotNull(E2e.open(x, seed, key.pub, key.kem))
        assertNull("fremde Rohform", E2e.open(x, seed, v.savedA.pub, key.kem))
    }

    /** Fuer die Gegenrichtung: Kotlin verschluesselt und legt einen neuen Schluessel an, JS oeffnet. */
    @Test fun kotlinVektorenFuerJs() {
        val b = E2e.unwrapKey(v.savedB, v.pwB)!!
        val a = E2e.unwrapKey(v.savedA, v.pwA)!!
        val env = E2e.encrypt(b, v.chat, "Grüße aus Kotlin 🚀", listOf(Recipient(a.pub, a.kem)))
        val (_, saved) = E2e.createKey("Kotlin-Passwort-4%")
        val files = listOf(0, 2 * mib, 2 * mib + 5).mapIndexed { i, n ->
            val id = "$i".repeat(32)
            val (key, _) = File("build/kt-file-$i.enc").outputStream().use { E2e.encryptFile(data(n).inputStream(), it, v.chat, id) }
            KtFile("kt-file-$i.enc", id, key, n)
        }
        File("build/kt-vectors.json").writeText(json.encodeToString(Vectors.serializer(),
            v.copy(quoteEnv = E2e.encrypt(b, v.chat, "Zitat aus Kotlin", listOf(Recipient(a.pub, a.kem)), quote = 42),
                reactEnv = E2e.encryptReaction(b, v.chat, 42, "🎉", listOf(Recipient(a.pub, a.kem))), env = env, text = "Grüße aus Kotlin 🚀", savedB = saved, pwB = "Kotlin-Passwort-4%", files = files)))
    }
}
