package de.db0x.relay.chat.data

// Was die App zwischen zwei Starts behaelt — in den privaten Einstellungen
// der App. Alles Geheime (Sitzungs-Cookie, Chat-Schluessel) liegt dort nur
// versiegelt: AES-GCM mit einem Schluessel im Android-Keystore, der das
// Geraet nicht verlassen kann. Das entspricht der IndexedDB im Browser, wo
// der Schluessel als nicht exportierbarer CryptoKey liegt.

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import de.db0x.relay.chat.e2e.AccountKey
import de.db0x.relay.chat.e2e.E2e
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.MapSerializer
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Versiegeln mit dem Keystore-Schluessel dieser App. */
object Vault {
    private const val ALIAS = "relay-chat-vault"

    private fun key(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        gen.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        )
        return gen.generateKey()
    }

    fun seal(plain: ByteArray): String {
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.ENCRYPT_MODE, key())
        return E2e.b64(c.iv + c.doFinal(plain))
    }

    fun open(sealed: String): ByteArray? = try {
        val all = E2e.unb64(sealed)
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, all, 0, 12))
        c.doFinal(all, 12, all.size - 12)
    } catch (e: Exception) {
        null
    }
}

@Serializable
private data class StoredKey(val handle: String, val pub: String, val kem: String, val x: String, val seed: String)

class Store(context: Context) {
    private val prefs = context.getSharedPreferences("relay-chat", Context.MODE_PRIVATE)

    /** Relays Adresse, z. B. https://db0x.de/isengard — ohne Schraegstrich am Ende. */
    var server: String?
        get() = prefs.getString("server", null)
        set(v) = prefs.edit().putString("server", v).apply()

    var username: String?
        get() = prefs.getString("username", null)
        set(v) = prefs.edit().putString("username", v).apply()

    /** Angemeldet und eingerichtet: die App startet in der Chatliste. */
    var signedIn: Boolean
        get() = prefs.getBoolean("signedIn", false)
        set(v) = prefs.edit().putBoolean("signedIn", v).apply()

    var handle: String?
        get() = prefs.getString("handle", null)
        set(v) = prefs.edit().putString("handle", v).apply()

    /** Text in Benachrichtigungen zeigen (wie "Vorschau" im Browser). */
    var preview: Boolean
        get() = prefs.getBoolean("preview", true)
        set(v) = prefs.edit().putBoolean("preview", v).apply()

    /** Dezentes Muster hinter dem Gespraech. */
    var pattern: Boolean
        get() = prefs.getBoolean("pattern", false)
        set(v) = prefs.edit().putBoolean("pattern", v).apply()

    /** Das FCM-Token, das circle zuletzt bekommen hat. */
    var fcmToken: String?
        get() = prefs.getString("fcmToken", null)
        set(v) = prefs.edit().putString("fcmToken", v).apply()

    /** Cookies (Relays Sitzung, 2FA-Geraet), versiegelt. */
    var cookies: List<String>
        get() = prefs.getString("cookies", null)?.let { Vault.open(it) }
            ?.let { runCatching { json.decodeFromString(ListSerializer(kotlinx.serialization.serializer<String>()), it.decodeToString()) }.getOrNull() }
            ?: emptyList()
        set(v) = prefs.edit().putString("cookies", Vault.seal(json.encodeToString(ListSerializer(kotlinx.serialization.serializer<String>()), v).toByteArray())).apply()

    /** Wer im Kreis ist — fuer Namen in Benachrichtigungen, wenn keine Verbindung steht. */
    var members: List<Member>
        get() = prefs.getString("members", null)
            ?.let { runCatching { json.decodeFromString(ListSerializer(Member.serializer()), it) }.getOrNull() } ?: emptyList()
        set(v) = prefs.edit().putString("members", json.encodeToString(ListSerializer(Member.serializer()), v)).apply()

    /** Chats (Titel fuer Benachrichtigungen ohne Verbindung). */
    var chats: List<Chat>
        get() = prefs.getString("chats", null)
            ?.let { runCatching { json.decodeFromString(ListSerializer(Chat.serializer()), it) }.getOrNull() } ?: emptyList()
        set(v) = prefs.edit().putString("chats", json.encodeToString(ListSerializer(Chat.serializer()), v.map { it.copy(last = null) })).apply()

    /** Bis zu welcher Nummer je Chat schon gemeldet oder gesehen — damit nichts zweimal klingelt. */
    @Synchronized
    fun reported(chat: String): Long = reported[chat] ?: 0

    @Synchronized
    fun report(chat: String, seq: Long) {
        if (seq <= (reported[chat] ?: 0)) return
        reported = reported + (chat to seq)
        prefs.edit().putString("reported", json.encodeToString(reportedType, reported)).apply()
    }

    private val reportedType = MapSerializer(kotlinx.serialization.serializer<String>(), kotlinx.serialization.serializer<Long>())
    private var reported: Map<String, Long> = prefs.getString("reported", null)
        ?.let { runCatching { json.decodeFromString(reportedType, it) }.getOrNull() } ?: emptyMap()

    fun saveKey(handle: String, key: AccountKey) {
        val (x, seed) = key.export()
        val s = StoredKey(handle, key.pub, key.kem, E2e.b64(x), E2e.b64(seed))
        prefs.edit().putString("key", Vault.seal(json.encodeToString(StoredKey.serializer(), s).toByteArray())).apply()
        x.fill(0); seed.fill(0)
    }

    /** Der versiegelte Schluessel dieses Geraets — null, wenn keiner da ist oder er nicht mehr aufgeht. */
    fun loadKey(handle: String): AccountKey? {
        val raw = prefs.getString("key", null)?.let { Vault.open(it) } ?: return null
        val s = runCatching { json.decodeFromString(StoredKey.serializer(), raw.decodeToString()) }.getOrNull() ?: return null
        raw.fill(0)
        if (s.handle != handle) return null
        return E2e.open(E2e.unb64(s.x), E2e.unb64(s.seed), s.pub, s.kem)
    }

    fun dropKey() = prefs.edit().remove("key").apply()

    /** Abmelden: alles weg ausser der Serveradresse und dem Namen (zum schnellen Wiederanmelden). */
    @Synchronized
    fun clear() {
        reported = emptyMap()
        prefs.edit().remove("key").remove("cookies").remove("members").remove("chats")
            .remove("handle").remove("signedIn").remove("fcmToken").remove("reported").apply()
    }
}
