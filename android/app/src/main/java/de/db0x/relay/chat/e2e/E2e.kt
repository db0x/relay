package de.db0x.relay.chat.e2e

// Ende-zu-Ende-Verschluesselung des Chats — Nachbau von
// backend/public/js/chat/crypto.js (Version 2), Byte fuer Byte dasselbe
// Protokoll: was hier verschluesselt wird, oeffnet der Browser und umgekehrt.
// Wer hier etwas aendert, aendert das Protokoll. Abgesichert durch
// app/src/test (Testvektoren aus der JS-Seite, siehe README).
//
// Kurz (ausfuehrlich in crypto.js):
//   * Jedes Konto hat X25519 + ML-KEM-768. Die privaten Haelften liegen beim
//     Server, eingepackt mit AES-GCM unter PBKDF2(Passwort, 600k).
//   * Eine Nachricht wird einmal mit einem Zufallsschluessel verschluesselt;
//     der wird fuer jedes Mitglied (auch mich) eingepackt mit
//     HKDF(0xFF*32 || X25519 || ML-KEM-Geheimnis).
//   * Beides gebunden an Chat und Absender (AES-GCM additional data).

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import org.bouncycastle.asn1.ASN1OctetString
import org.bouncycastle.asn1.DEROctetString
import org.bouncycastle.asn1.ASN1ObjectIdentifier
import org.bouncycastle.asn1.pkcs.PrivateKeyInfo
import org.bouncycastle.asn1.x509.AlgorithmIdentifier
import org.bouncycastle.crypto.agreement.X25519Agreement
import org.bouncycastle.crypto.digests.SHA256Digest
import org.bouncycastle.crypto.generators.HKDFBytesGenerator
import org.bouncycastle.crypto.generators.PKCS5S2ParametersGenerator
import org.bouncycastle.crypto.params.HKDFParameters
import org.bouncycastle.crypto.params.KeyParameter
import org.bouncycastle.crypto.params.X25519PrivateKeyParameters
import org.bouncycastle.crypto.params.X25519PublicKeyParameters
import org.bouncycastle.crypto.kems.MLKEMExtractor
import org.bouncycastle.crypto.kems.MLKEMGenerator
import org.bouncycastle.crypto.params.MLKEMParameters
import org.bouncycastle.crypto.params.MLKEMPrivateKeyParameters
import org.bouncycastle.crypto.params.MLKEMPublicKeyParameters
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

const val VERSION = 2
const val KDF_ITER = 600_000
private val X25519_OID = ASN1ObjectIdentifier("1.3.101.110")

/** Was der Server vom Schluessel eines Kontos haelt (GET/POST api/auth/key). */
@Serializable
data class SavedKey(
    val v: Int, val pub: String, val kem: String,
    val salt: String, val iv: String, val key: String, val iter: Int,
)

@Serializable
data class Wrapped(val c: String, val iv: String, val k: String)

@Serializable
data class Sealed(val iv: String, val ct: String)

/** Eine verschluesselte Nachricht, wie der Server sie speichert und weiterreicht. */
@Serializable
data class Envelope(
    val v: Int, val a: String, val iv: String, val ct: String, val k: Map<String, Wrapped>,
    /** Kennung der Datei, die diese Nachricht traegt. */
    val f: String? = null,
    /** Versiegelt: die Nummer der Nachricht, auf die diese antwortet. */
    val q: Sealed? = null,
)

/** Eine geoeffnete Nachricht: der Text und, bei einer Antwort, die Nummer der zitierten. */
data class Opened(val text: String, val quote: Long?)

@Serializable
private data class Secret(val x: String, val m: String)

/** Ein Mitglied, fuer das verschluesselt wird. */
data class Recipient(val pub: String, val kem: String)

/**
 * Das offene Schluesselpaar im Speicher. `x` ist der rohe X25519-Privatschluessel,
 * `seed` der ML-KEM-Seed (d||z, 64 Byte) — beides braucht der Geraetespeicher.
 */
class AccountKey internal constructor(
    val pub: String, val kem: String,
    internal val x: ByteArray, internal val seed: ByteArray,
) {
    internal val xPriv = X25519PrivateKeyParameters(x, 0)
    internal val kemPriv = MLKEMPrivateKeyParameters(MLKEMParameters.ml_kem_768, seed)

    /** Rohform fuer den versiegelten Geraetespeicher (KeyStore.kt). */
    fun export(): Pair<ByteArray, ByteArray> = x.copyOf() to seed.copyOf()
}

object E2e {
    private val rng = SecureRandom()
    private val json = Json { ignoreUnknownKeys = true }
    private val F = ByteArray(32) { 0xFF.toByte() }

    fun b64(b: ByteArray): String = Base64.getEncoder().encodeToString(b)
    fun unb64(s: String): ByteArray = Base64.getDecoder().decode(s)
    private fun random(n: Int) = ByteArray(n).also { rng.nextBytes(it) }

    // ------------------------------------------------------------- AES-GCM
    private fun gcm(mode: Int, key: ByteArray, iv: ByteArray, ad: ByteArray?, data: ByteArray): ByteArray {
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(mode, SecretKeySpec(key, "AES"), GCMParameterSpec(128, iv))
        if (ad != null) c.updateAAD(ad)
        return c.doFinal(data)
    }

    // --------------------------------------------------------- Kontoschluessel
    /** PBKDF2-SHA256 ueber das Passwort (UTF-8, wie TextEncoder im Browser). */
    private fun passwordKey(password: String, salt: ByteArray, iter: Int): ByteArray {
        val g = PKCS5S2ParametersGenerator(SHA256Digest())
        g.init(password.toByteArray(Charsets.UTF_8), salt, iter)
        return (g.generateDerivedParameters(256) as KeyParameter).key
    }

    private fun keyBinding(pub: String, kem: String) = "circle-key-v$VERSION|$pub|$kem".toByteArray()

    /** X25519-Privatschluessel <-> PKCS#8, wie WebCrypto ihn exportiert. */
    private fun pkcs8(raw: ByteArray): ByteArray =
        PrivateKeyInfo(AlgorithmIdentifier(X25519_OID), DEROctetString(raw)).encoded
    private fun fromPkcs8(der: ByteArray): ByteArray =
        ASN1OctetString.getInstance(PrivateKeyInfo.getInstance(der).parsePrivateKey()).octets

    private fun wrap(x: ByteArray, m: ByteArray, pub: String, kem: String, password: String): SavedKey {
        val salt = random(16)
        val iv = random(12)
        val plain = json.encodeToString(Secret.serializer(), Secret(b64(pkcs8(x)), b64(m))).toByteArray()
        val ct = gcm(Cipher.ENCRYPT_MODE, passwordKey(password, salt, KDF_ITER), iv, keyBinding(pub, kem), plain)
        plain.fill(0)
        return SavedKey(VERSION, pub, kem, b64(salt), b64(iv), b64(ct), KDF_ITER)
    }

    private fun unwrapRaw(saved: SavedKey, password: String): Pair<ByteArray, ByteArray>? {
        if (saved.v != VERSION) return null
        return try {
            val kek = passwordKey(password, unb64(saved.salt), saved.iter)
            val plain = gcm(Cipher.DECRYPT_MODE, kek, unb64(saved.iv), keyBinding(saved.pub, saved.kem), unb64(saved.key))
            val s = json.decodeFromString(Secret.serializer(), plain.decodeToString())
            plain.fill(0)
            fromPkcs8(unb64(s.x)) to unb64(s.m)
        } catch (e: Exception) {
            null
        }
    }

    /** Oeffnet die Rohform — null, wenn sie nicht zu den oeffentlichen Schluesseln passt. */
    fun open(x: ByteArray, seed: ByteArray, pub: String, kem: String): AccountKey? = try {
        val xPub = X25519PrivateKeyParameters(x, 0).generatePublicKey().encoded
        val kemPub = MLKEMPrivateKeyParameters(MLKEMParameters.ml_kem_768, seed).publicKeyParameters.encoded
        if (b64(xPub) == pub && b64(kemPub) == kem) AccountKey(pub, kem, x, seed) else null
    } catch (e: Exception) {
        null
    }

    /** Der Schluessel aus dem, was der Server haelt — null, wenn das Passwort nicht passt. */
    fun unwrapKey(saved: SavedKey, password: String): AccountKey? =
        unwrapRaw(saved, password)?.let { (x, m) -> open(x, m, saved.pub, saved.kem) }

    /** Ein neuer Schluessel fuer ein Konto ohne: das offene Paar und was der Server bekommt. */
    fun createKey(password: String): Pair<AccountKey, SavedKey> {
        val x = X25519PrivateKeyParameters(rng)
        val raw = x.encoded
        val pub = b64(x.generatePublicKey().encoded)
        val m = random(64)
        val kem = b64(MLKEMPrivateKeyParameters(MLKEMParameters.ml_kem_768, m).publicKeyParameters.encoded)
        val saved = wrap(raw, m, pub, kem, password)
        return AccountKey(pub, kem, raw, m) to saved
    }

    // -------------------------------------------------------------- Nachrichten
    private fun wrapKey(key: AccountKey, pub: String, ss: ByteArray): ByteArray {
        val agree = X25519Agreement()
        agree.init(key.xPriv)
        val dh = ByteArray(32)
        agree.calculateAgreement(X25519PublicKeyParameters(unb64(pub), 0), dh, 0)
        val ikm = F + dh + ss
        val info = ("circle-e2e-v$VERSION|" + listOf(key.pub, pub).sorted().joinToString("|")).toByteArray()
        val h = HKDFBytesGenerator(SHA256Digest())
        h.init(HKDFParameters(ikm, ByteArray(32), info))
        val out = ByteArray(32)
        h.generateBytes(out, 0, 32)
        dh.fill(0); ikm.fill(0)
        return out
    }

    private fun boundTo(chat: String, pub: String, to: String) = "circle-msg-v$VERSION|$chat|$pub$to"
    private fun toFile(file: String?) = if (file != null) "|file|$file" else ""
    private fun toMessage(seq: Long) = "|react|$seq"

    /** Verschluesselt einen Text fuer die Mitglieder (der eigene Schluessel kommt dazu). [quote]: Antwort auf diese Nachricht. */
    fun encrypt(key: AccountKey, chat: String, text: String, members: List<Recipient>, file: String? = null, quote: Long? = null): Envelope =
        seal(key, boundTo(chat, key.pub, toFile(file)), text, members, quote).copy(f = file)

    /** Eine Reaktion auf die Nachricht [seq]: ein Umschlag wie jeder andere, aber an diese Nachricht gebunden. */
    fun encryptReaction(key: AccountKey, chat: String, seq: Long, emoji: String, members: List<Recipient>): Envelope =
        seal(key, boundTo(chat, key.pub, toMessage(seq)), emoji, members, null)

    private fun seal(key: AccountKey, bound: String, text: String, members: List<Recipient>, quote: Long?): Envelope {
        val raw = random(32)
        val iv = random(12)
        val ad = bound.toByteArray()
        val ct = gcm(Cipher.ENCRYPT_MODE, raw, iv, ad, text.toByteArray(Charsets.UTF_8))
        val q = quote?.let {
            val qiv = random(12)
            Sealed(b64(qiv), b64(gcm(Cipher.ENCRYPT_MODE, raw, qiv, "$bound|quote".toByteArray(), "$it".toByteArray())))
        }
        val all = LinkedHashMap<String, String>()
        all[key.pub] = key.kem
        for (m in members) if (m.pub.isNotEmpty() && m.kem.isNotEmpty()) all[m.pub] = m.kem
        val k = LinkedHashMap<String, Wrapped>()
        for ((pub, kem) in all) {
            val enc = MLKEMGenerator(rng).generateEncapsulated(MLKEMPublicKeyParameters(MLKEMParameters.ml_kem_768, unb64(kem)))
            val ss = enc.secret
            val wiv = random(12)
            val wrapped = gcm(Cipher.ENCRYPT_MODE, wrapKey(key, pub, ss), wiv, ad, raw)
            ss.fill(0)
            k[pub] = Wrapped(b64(enc.encapsulation), b64(wiv), b64(wrapped))
        }
        raw.fill(0)
        return Envelope(VERSION, key.pub, b64(iv), b64(ct), k, q = q)
    }

    /** Der Klartext — oder null, wenn die Nachricht nicht fuer diesen Schluessel ist oder nicht aufgeht. */
    fun decrypt(key: AccountKey, chat: String, env: Envelope?): String? = open(key, chat, env)?.text

    /** Wie [decrypt], samt Zitat. */
    fun open(key: AccountKey, chat: String, env: Envelope?): Opened? =
        env?.let { unseal(key, it, boundTo(chat, it.a, toFile(it.f))) }

    /** Das Emoji einer Reaktion auf die Nachricht [seq] — oder null. */
    fun decryptReaction(key: AccountKey, chat: String, seq: Long, env: Envelope): String? =
        unseal(key, env, boundTo(chat, env.a, toMessage(seq)))?.text

    private fun unseal(key: AccountKey, env: Envelope, bound: String): Opened? {
        val mine = env.k[key.pub] ?: return null
        if (env.v != VERSION) return null
        return try {
            val ad = bound.toByteArray()
            val ss = MLKEMExtractor(key.kemPriv).extractSecret(unb64(mine.c))
            val wk = wrapKey(key, env.a, ss)
            ss.fill(0)
            val raw = gcm(Cipher.DECRYPT_MODE, wk, unb64(mine.iv), ad, unb64(mine.k))
            val text = gcm(Cipher.DECRYPT_MODE, raw, unb64(env.iv), ad, unb64(env.ct))
            // Ein Zitat, das nicht aufgeht, nimmt dem Text nichts
            val quote = env.q?.let { q ->
                runCatching { gcm(Cipher.DECRYPT_MODE, raw, unb64(q.iv), "$bound|quote".toByteArray(), unb64(q.ct)).decodeToString().toLong() }.getOrNull()
            }?.takeIf { it > 0 }
            raw.fill(0)
            Opened(text.decodeToString(), quote)
        } catch (e: Exception) {
            null
        }
    }

    // ----------------------------------------------------------------- Dateien
    // Wie encryptFile/decryptFile in crypto.js: eigener Zufallsschluessel je
    // Datei, Stuecke zu 1 MiB, jedes gebunden an Chat, Kennung, seinen Platz
    // und daran, ob es das letzte ist.
    private const val FILE_CHUNK = 1024 * 1024
    private const val TAG = 16

    private fun fileBinding(chat: String, id: String) = "circle-file-v1|$chat|$id".toByteArray()
    private fun pieceIv(n: Int, last: Boolean): ByteArray =
        java.nio.ByteBuffer.allocate(12).putInt(7, n).put(11, if (last) 1 else 0).array()

    /** Liest [src] in Stuecken; [each] erfaehrt, welches das letzte ist. Mindestens eines, auch ein leeres. */
    private fun pieces(src: java.io.InputStream, size: Int, each: (ByteArray, Int, Boolean) -> Unit) {
        var piece = src.readNBytes(size)
        var n = 0
        while (true) {
            val next = if (piece.size < size) ByteArray(0) else src.readNBytes(size)
            each(piece, n++, next.isEmpty())
            if (next.isEmpty()) return
            piece = next
        }
    }

    class TooBig : java.io.IOException("too big")

    /** Verschluesselt [src] nach [out]: der Schluessel fuer die Nachricht und die Groesse des Klartexts. */
    fun encryptFile(src: java.io.InputStream, out: java.io.OutputStream, chat: String, id: String, max: Long = Long.MAX_VALUE): Pair<String, Long> {
        val raw = random(32)
        val ad = fileBinding(chat, id)
        var size = 0L
        pieces(src, FILE_CHUNK) { piece, n, last ->
            size += piece.size
            if (size > max) throw TooBig()
            out.write(gcm(Cipher.ENCRYPT_MODE, raw, pieceIv(n, last), ad, piece))
        }
        return (b64(raw) to size).also { raw.fill(0) }
    }

    /** Wirft, wenn irgendetwas an der Datei nicht so ist, wie sie abgeschickt wurde. Dann ist [out] zu verwerfen. */
    fun decryptFile(src: java.io.InputStream, out: java.io.OutputStream, chat: String, id: String, key: String) {
        val raw = unb64(key)
        val ad = fileBinding(chat, id)
        pieces(src, FILE_CHUNK + TAG) { piece, n, last -> out.write(gcm(Cipher.DECRYPT_MODE, raw, pieceIv(n, last), ad, piece)) }
    }

    /** Sicherheitscode zweier Mitglieder: zwoelf Ziffern, auf beiden Seiten gleich. */
    fun safetyCode(aHandle: String, aKey: String, aKem: String, bHandle: String, bKey: String, bKem: String): String {
        val text = listOf("$aHandle:$aKey:$aKem", "$bHandle:$bKey:$bKem").sorted().joinToString("|")
        val hash = MessageDigest.getInstance("SHA-256").digest(text.toByteArray())
        val digits = StringBuilder()
        var i = 0
        while (digits.length < 12) {
            val n = ((hash[i].toLong() and 0xFF) shl 24) or ((hash[i + 1].toLong() and 0xFF) shl 16) or
                ((hash[i + 2].toLong() and 0xFF) shl 8) or (hash[i + 3].toLong() and 0xFF)
            digits.append((n % 100000).toString().padStart(5, '0'))
            i += 4
        }
        return digits.substring(0, 12).chunked(4).joinToString(" ")
    }
}
