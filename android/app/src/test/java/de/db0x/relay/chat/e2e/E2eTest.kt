package de.db0x.relay.chat.e2e

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test
import java.io.File

// Gegenprobe zur Browser-Seite: js-vectors.json hat backend/public/js/chat/crypto.js
// erzeugt (Skript siehe README). Umgekehrt schreibt kotlinVektorenFuerJs() eine
// Datei, die dasselbe Skript im Browser-Code oeffnet.
class E2eTest {
    @Serializable
    data class Vectors(
        val pwA: String, val savedA: SavedKey, val pwB: String, val savedB: SavedKey,
        val chat: String, val text: String, val env: Envelope, val safety: String,
    )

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
        File("build/kt-vectors.json").writeText(json.encodeToString(Vectors.serializer(),
            v.copy(env = env, text = "Grüße aus Kotlin 🚀", savedB = saved, pwB = "Kotlin-Passwort-4%")))
    }
}
