package app.meetingscribe.phone.data

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import app.meetingscribe.phone.link.Pairing
import app.meetingscribe.phone.link.AwayRoute
import org.json.JSONObject
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Where the pairing (with its token) and the last working address live. */
interface PairingStore {
    fun load(): Pairing?
    fun save(pairing: Pairing)
    fun clear()
    var lastAddress: String?
    var awayRoute: AwayRoute?
    var useMobileData: Boolean
}

class MemoryPairingStore : PairingStore {
    private var pairing: Pairing? = null
    override var lastAddress: String? = null
    override var awayRoute: AwayRoute? = null
    override var useMobileData: Boolean = true
    override fun load() = pairing
    override fun save(pairing: Pairing) { this.pairing = pairing; lastAddress = null; awayRoute = null }
    override fun clear() { pairing = null; lastAddress = null; awayRoute = null; useMobileData = true }
}

/** The pairing sealed with a Keystore key that never leaves the phone, in app-private storage. */
class KeystorePairingStore(context: Context) : PairingStore {
    private val prefs = context.getSharedPreferences("pairing", Context.MODE_PRIVATE)

    override var lastAddress: String?
        get() = prefs.getString("last", null)
        set(v) { prefs.edit().putString("last", v).apply() }

    override var awayRoute: AwayRoute?
        get() = prefs.getString("away", null)?.let { runCatching { AwayRoute.parse(JSONObject(open(it))) }.getOrNull() }
        set(value) {
            if (value == null) prefs.edit().remove("away").apply()
            else prefs.edit().putString("away", seal(value.toJson().toString())).apply()
        }

    override var useMobileData: Boolean
        get() = prefs.getBoolean("mobile", true)
        set(value) { prefs.edit().putBoolean("mobile", value).apply() }

    override fun load(): Pairing? = prefs.getString("sealed", null)?.let { runCatching { Pairing.parse(open(it)) }.getOrNull() }

    override fun save(pairing: Pairing) {
        prefs.edit().putString("sealed", seal(pairing.encode())).remove("last").remove("away").apply()
    }

    override fun clear() { prefs.edit().clear().apply() }

    private fun key(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
            init(
                KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .build(),
            )
        }.generateKey()
    }

    private fun seal(text: String): String {
        val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, key()) }
        return Base64.encodeToString(c.iv + c.doFinal(text.toByteArray()), Base64.NO_WRAP)
    }

    private fun open(sealed: String): String {
        val raw = Base64.decode(sealed, Base64.NO_WRAP)
        val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, raw, 0, 12)) }
        return String(c.doFinal(raw, 12, raw.size - 12))
    }

    private companion object { const val ALIAS = "meeting-scribe-pairing" }
}
