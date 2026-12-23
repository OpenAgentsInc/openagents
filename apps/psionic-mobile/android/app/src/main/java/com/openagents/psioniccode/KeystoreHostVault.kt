package com.openagents.psioniccode

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.KeyStore
import java.security.ProviderException
import java.security.SecureRandom
import java.util.Base64
import java.util.concurrent.locks.ReentrantLock
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlin.concurrent.withLock

data class CandidateUrlRecord(
    val kind: String,
    val url: String
)

data class StoredPairedHost(
    val hostId: String,
    var displayName: String,
    var authority: String,
    var platform: String,
    var version: String,
    var deviceId: String,
    var sessionToken: String,
    var expiresAt: String,
    var candidateUrls: List<CandidateUrlRecord>,
    var lastSeenAt: String? = null,
    var pinnedHostKey: String? = null
)

interface HostCredentialVault {
    fun loadHosts(): List<StoredPairedHost>
    fun getHost(id: String): StoredPairedHost?
    fun upsertHost(record: StoredPairedHost)
    fun removeHost(id: String)
    fun clearAll()
    fun getOrCreatePushKeyPair(): PushKeyPairRecord
    fun setExplicitPushKeyPair(pair: PushKeyPairRecord)
    fun getPushOptInRelayOrigin(): String?
    fun setPushOptInRelayOrigin(origin: String?)
    fun getSealedPushNotifyUrl(): String?
    fun setSealedPushNotifyUrl(url: String?)
    fun getCachedPushDeviceToken(): String? = null
    fun setCachedPushDeviceToken(token: String?) {}
    fun loadCloudVaultJson(): String? = null
    fun saveCloudVaultJson(rawJson: String) {}
    fun clearCloudVault() {}
    fun getOrCreateClientSyncSecret(importedSecret: ByteArray? = null): ByteArray {
        if (importedSecret != null && importedSecret.size == 32) return importedSecret
        val fresh = ByteArray(32)
        SecureRandom().nextBytes(fresh)
        return fresh
    }
}

/**
 * Authenticated AES-256-GCM encrypted file vault (`[1B ver=1 || 1B ivLen || IV || ciphertext+tag]`)
 * storing Mode-1 paired host credentials (`pss1.*` 400-day HMAC tokens) completely outside
 * WebView `localStorage`.
 */
class AesGcmFileVault(
    private val vaultFile: File,
    private val keyProvider: () -> SecretKey
) : HostCredentialVault {
    private val lock = ReentrantLock()

    override fun loadHosts(): List<StoredPairedHost> = lock.withLock {
        readLocked()
    }

    override fun getHost(id: String): StoredPairedHost? = lock.withLock {
        readLocked().firstOrNull { it.hostId == id }
    }

    override fun upsertHost(record: StoredPairedHost) = lock.withLock {
        val list = readLocked().toMutableList()
        val idx = list.indexOfFirst { it.hostId == record.hostId }
        if (idx >= 0) {
            list[idx] = record
        } else {
            list.add(0, record)
        }
        writeLocked(list)
    }

    override fun removeHost(id: String) = lock.withLock {
        val filtered = readLocked().filterNot { it.hostId == id }
        writeLocked(filtered)
    }

    private val pushPrefsFile: File = File(
        vaultFile.parentFile ?: File("."),
        "${vaultFile.name}.push.enc"
    )

    private val cloudVaultFile: File = File(
        vaultFile.parentFile ?: File("."),
        "${vaultFile.name}.cloud.enc"
    )

    private val clientSyncSecretFile: File = File(
        vaultFile.parentFile ?: File("."),
        "${vaultFile.name}.syncsecret.enc"
    )

    override fun clearAll() = lock.withLock {
        if (vaultFile.exists()) {
            vaultFile.delete()
        }
        if (pushPrefsFile.exists()) {
            pushPrefsFile.delete()
        }
        if (cloudVaultFile.exists()) {
            cloudVaultFile.delete()
        }
        if (clientSyncSecretFile.exists()) {
            clientSyncSecretFile.delete()
        }
    }

    override fun loadCloudVaultJson(): String? = lock.withLock {
        decryptFileLocked(cloudVaultFile)
    }

    override fun saveCloudVaultJson(rawJson: String) = lock.withLock {
        encryptFileLocked(cloudVaultFile, rawJson)
    }

    override fun clearCloudVault() = lock.withLock {
        if (cloudVaultFile.exists()) {
            cloudVaultFile.delete()
        }
    }

    override fun getOrCreateClientSyncSecret(importedSecret: ByteArray?): ByteArray = lock.withLock {
        if (importedSecret != null && importedSecret.size == 32) {
            encryptFileLocked(clientSyncSecretFile, Base64.getEncoder().encodeToString(importedSecret))
            return@withLock importedSecret.copyOf()
        }
        val existingB64 = decryptFileLocked(clientSyncSecretFile)?.trim().orEmpty()
        if (existingB64.isNotEmpty()) {
            val decoded = runCatching { Base64.getDecoder().decode(existingB64) }.getOrNull()
            if (decoded != null && decoded.size == 32) {
                return@withLock decoded
            }
        }
        val fresh = ByteArray(32)
        SecureRandom().nextBytes(fresh)
        encryptFileLocked(clientSyncSecretFile, Base64.getEncoder().encodeToString(fresh))
        fresh
    }

    override fun getOrCreatePushKeyPair(): PushKeyPairRecord = lock.withLock {
        val prefs = readPushPrefsLocked()
        if (prefs != null) {
            val pub = prefs.optString("publicKeySpkiBase64Url", "")
            val priv = prefs.optString("privateKeyPkcs8Base64Url", "")
            if (pub.isNotEmpty() && priv.isNotEmpty()) {
                return@withLock PushKeyPairRecord(pub, priv)
            }
        }
        val generated = PushE2eeCrypto.generateKeyPair()
        val next = (prefs ?: JSONObject())
            .put("publicKeySpkiBase64Url", generated.publicKeySpkiBase64Url)
            .put("privateKeyPkcs8Base64Url", generated.privateKeyPkcs8Base64Url)
        writePushPrefsLocked(next)
        generated
    }

    override fun setExplicitPushKeyPair(pair: PushKeyPairRecord) = lock.withLock {
        val next = (readPushPrefsLocked() ?: JSONObject())
            .put("publicKeySpkiBase64Url", pair.publicKeySpkiBase64Url)
            .put("privateKeyPkcs8Base64Url", pair.privateKeyPkcs8Base64Url)
        writePushPrefsLocked(next)
    }

    override fun getPushOptInRelayOrigin(): String? = lock.withLock {
        readPushPrefsLocked()?.optString("optInRelayOrigin", "")?.takeIf { it.isNotEmpty() }
    }

    override fun setPushOptInRelayOrigin(origin: String?) = lock.withLock {
        val clean = origin?.trim().orEmpty()
        val cur = readPushPrefsLocked() ?: run {
            val generated = PushE2eeCrypto.generateKeyPair()
            JSONObject()
                .put("publicKeySpkiBase64Url", generated.publicKeySpkiBase64Url)
                .put("privateKeyPkcs8Base64Url", generated.privateKeyPkcs8Base64Url)
        }
        if (clean.isEmpty()) {
            cur.remove("optInRelayOrigin")
            cur.remove("sealedNotifyUrl")
        } else {
            cur.put("optInRelayOrigin", clean)
        }
        writePushPrefsLocked(cur)
    }

    override fun getSealedPushNotifyUrl(): String? = lock.withLock {
        readPushPrefsLocked()?.optString("sealedNotifyUrl", "")?.takeIf { it.isNotEmpty() }
    }

    override fun setSealedPushNotifyUrl(url: String?) = lock.withLock {
        val clean = url?.trim().orEmpty()
        val cur = readPushPrefsLocked() ?: run {
            val generated = PushE2eeCrypto.generateKeyPair()
            JSONObject()
                .put("publicKeySpkiBase64Url", generated.publicKeySpkiBase64Url)
                .put("privateKeyPkcs8Base64Url", generated.privateKeyPkcs8Base64Url)
        }
        if (clean.isEmpty()) {
            cur.remove("sealedNotifyUrl")
        } else {
            cur.put("sealedNotifyUrl", clean)
        }
        writePushPrefsLocked(cur)
    }

    override fun getCachedPushDeviceToken(): String? = lock.withLock {
        readPushPrefsLocked()?.optString("cachedFcmToken", "")?.takeIf { it.isNotEmpty() }
    }

    override fun setCachedPushDeviceToken(token: String?) = lock.withLock {
        val clean = token?.trim().orEmpty()
        val cur = readPushPrefsLocked() ?: run {
            val generated = PushE2eeCrypto.generateKeyPair()
            JSONObject()
                .put("publicKeySpkiBase64Url", generated.publicKeySpkiBase64Url)
                .put("privateKeyPkcs8Base64Url", generated.privateKeyPkcs8Base64Url)
        }
        if (clean.isEmpty()) {
            cur.remove("cachedFcmToken")
        } else {
            cur.put("cachedFcmToken", clean)
        }
        writePushPrefsLocked(cur)
    }

    private fun readPushPrefsLocked(): JSONObject? {
        val text = decryptFileLocked(pushPrefsFile) ?: return null
        return runCatching { JSONObject(text) }.getOrNull()
    }

    private fun writePushPrefsLocked(obj: JSONObject) {
        encryptFileLocked(pushPrefsFile, obj.toString())
    }

    private fun decryptFileLocked(targetFile: File): String? {
        if (!targetFile.isFile) return null
        return try {
            val encoded = targetFile.readText(Charsets.UTF_8).trim()
            if (encoded.isEmpty()) return null
            val blob = Base64.getDecoder().decode(encoded)
            if (blob.size < 2 + 12 + 16) return null
            val version = blob[0].toInt() and 0xFF
            val ivLen = blob[1].toInt() and 0xFF
            if (version != FORMAT_VERSION || ivLen < 12 || blob.size <= 2 + ivLen + 16) {
                return null
            }
            val iv = blob.copyOfRange(2, 2 + ivLen)
            val ciphertext = blob.copyOfRange(2 + ivLen, blob.size)
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, keyProvider(), GCMParameterSpec(GCM_TAG_BITS, iv))
            val plaintext = cipher.doFinal(ciphertext)
            try {
                String(plaintext, Charsets.UTF_8)
            } finally {
                plaintext.fill(0)
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun encryptFileLocked(targetFile: File, rawText: String) {
        val jsonBytes = rawText.toByteArray(Charsets.UTF_8)
        try {
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.ENCRYPT_MODE, keyProvider())
            val iv = cipher.iv ?: ByteArray(0)
            check(iv.size in 12..32) { "Unexpected AES-GCM IV length: ${iv.size}" }
            val ciphertext = cipher.doFinal(jsonBytes)
            val envelope = ByteArray(2 + iv.size + ciphertext.size)
            envelope[0] = FORMAT_VERSION.toByte()
            envelope[1] = iv.size.toByte()
            System.arraycopy(iv, 0, envelope, 2, iv.size)
            System.arraycopy(ciphertext, 0, envelope, 2 + iv.size, ciphertext.size)

            targetFile.parentFile?.mkdirs()
            val tmp = File(targetFile.parentFile, "${targetFile.name}.tmp")
            tmp.writeText(Base64.getEncoder().encodeToString(envelope), Charsets.UTF_8)
            if (!tmp.renameTo(targetFile)) {
                tmp.copyTo(targetFile, overwrite = true)
                tmp.delete()
            }
        } finally {
            jsonBytes.fill(0)
        }
    }

    private fun readLocked(): List<StoredPairedHost> {
        if (!vaultFile.isFile) return emptyList()
        return try {
            val encoded = vaultFile.readText(Charsets.UTF_8).trim()
            if (encoded.isEmpty()) return emptyList()
            val blob = Base64.getDecoder().decode(encoded)
            if (blob.size < 2 + 12 + 16) return emptyList()
            val version = blob[0].toInt() and 0xFF
            val ivLen = blob[1].toInt() and 0xFF
            if (version != FORMAT_VERSION || ivLen < 12 || blob.size <= 2 + ivLen + 16) {
                return emptyList()
            }
            val iv = blob.copyOfRange(2, 2 + ivLen)
            val ciphertext = blob.copyOfRange(2 + ivLen, blob.size)
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, keyProvider(), GCMParameterSpec(GCM_TAG_BITS, iv))
            val plaintext = cipher.doFinal(ciphertext)
            try {
                deserializeHosts(String(plaintext, Charsets.UTF_8))
            } finally {
                plaintext.fill(0)
            }
        } catch (_: Exception) {
            emptyList()
        }
    }

    private fun writeLocked(hosts: List<StoredPairedHost>) {
        val jsonBytes = serializeHosts(hosts).toByteArray(Charsets.UTF_8)
        try {
            val cipher = Cipher.getInstance(TRANSFORMATION)
            // Let AndroidKeyStore / JCE generate a fresh random 96-bit GCM IV.
            cipher.init(Cipher.ENCRYPT_MODE, keyProvider())
            val iv = cipher.iv ?: ByteArray(0)
            check(iv.size >= 12 && iv.size <= 32) { "Unexpected AES-GCM IV length: ${iv.size}" }
            val ciphertext = cipher.doFinal(jsonBytes)
            val envelope = ByteArray(2 + iv.size + ciphertext.size)
            envelope[0] = FORMAT_VERSION.toByte()
            envelope[1] = iv.size.toByte()
            System.arraycopy(iv, 0, envelope, 2, iv.size)
            System.arraycopy(ciphertext, 0, envelope, 2 + iv.size, ciphertext.size)

            vaultFile.parentFile?.mkdirs()
            val tmp = File(vaultFile.parentFile, "${vaultFile.name}.tmp")
            tmp.writeText(Base64.getEncoder().encodeToString(envelope), Charsets.UTF_8)
            if (!tmp.renameTo(vaultFile)) {
                tmp.copyTo(vaultFile, overwrite = true)
                tmp.delete()
            }
        } finally {
            jsonBytes.fill(0)
        }
    }

    companion object {
        private const val FORMAT_VERSION = 1
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
        private const val GCM_TAG_BITS = 128

        internal fun serializeHosts(hosts: List<StoredPairedHost>): String {
            val arr = JSONArray()
            for (h in hosts) {
                val cands = JSONArray()
                for (c in h.candidateUrls) {
                    cands.put(JSONObject().put("kind", c.kind).put("url", c.url))
                }
                val obj = JSONObject()
                    .put("hostId", h.hostId)
                    .put("displayName", h.displayName)
                    .put("authority", h.authority)
                    .put("platform", h.platform)
                    .put("version", h.version)
                    .put("deviceId", h.deviceId)
                    .put("sessionToken", h.sessionToken)
                    .put("expiresAt", h.expiresAt)
                    .put("candidateUrls", cands)
                if (!h.lastSeenAt.isNullOrEmpty()) {
                    obj.put("lastSeenAt", h.lastSeenAt)
                }
                if (!h.pinnedHostKey.isNullOrEmpty()) {
                    obj.put("pinnedHostKey", h.pinnedHostKey)
                }
                arr.put(obj)
            }
            return arr.toString()
        }

        internal fun deserializeHosts(rawJson: String): List<StoredPairedHost> {
            val arr = JSONArray(rawJson)
            val out = ArrayList<StoredPairedHost>(arr.length())
            for (i in 0 until arr.length()) {
                val obj = arr.optJSONObject(i) ?: continue
                val hostId = obj.optString("hostId", "")
                val sessionToken = obj.optString("sessionToken", "")
                if (hostId.isEmpty() || sessionToken.isEmpty()) continue
                val candArr = obj.optJSONArray("candidateUrls") ?: JSONArray()
                val cands = ArrayList<CandidateUrlRecord>(candArr.length())
                for (j in 0 until candArr.length()) {
                    val c = candArr.optJSONObject(j) ?: continue
                    val url = c.optString("url", "")
                    if (url.isNotEmpty()) {
                        cands.add(CandidateUrlRecord(kind = c.optString("kind", "custom"), url = url))
                    }
                }
                val seen = obj.optString("lastSeenAt", "").takeIf { it.isNotEmpty() }
                val pinnedKey = obj.optString("pinnedHostKey", "").takeIf { it.isNotEmpty() }
                out.add(
                    StoredPairedHost(
                        hostId = hostId,
                        displayName = obj.optString("displayName", "Psionic Host"),
                        authority = obj.optString("authority", hostId),
                        platform = obj.optString("platform", "darwin"),
                        version = obj.optString("version", "0.6.0"),
                        deviceId = obj.optString("deviceId", ""),
                        sessionToken = sessionToken,
                        expiresAt = obj.optString("expiresAt", ""),
                        candidateUrls = cands,
                        lastSeenAt = seen,
                        pinnedHostKey = pinnedKey
                    )
                )
            }
            return out
        }
    }
}

/**
 * Hardware-backed Android `KeyStore` (`StrongBox` with automatic fallback to hardware TEE)
 * wrapping `AesGcmFileVault` inside `noBackupFilesDir`.
 */
class KeystoreHostVault private constructor(appContext: Context) : HostCredentialVault {
    private val delegate = AesGcmFileVault(
        vaultFile = File(appContext.noBackupFilesDir, VAULT_FILE_NAME),
        keyProvider = { getOrCreateHardwareKey(appContext) }
    )

    override fun loadHosts(): List<StoredPairedHost> = delegate.loadHosts()
    override fun getHost(id: String): StoredPairedHost? = delegate.getHost(id)
    override fun upsertHost(record: StoredPairedHost) = delegate.upsertHost(record)
    override fun removeHost(id: String) = delegate.removeHost(id)
    override fun clearAll() = delegate.clearAll()
    override fun getOrCreatePushKeyPair(): PushKeyPairRecord = delegate.getOrCreatePushKeyPair()
    override fun setExplicitPushKeyPair(pair: PushKeyPairRecord) = delegate.setExplicitPushKeyPair(pair)
    override fun getPushOptInRelayOrigin(): String? = delegate.getPushOptInRelayOrigin()
    override fun setPushOptInRelayOrigin(origin: String?) = delegate.setPushOptInRelayOrigin(origin)
    override fun getSealedPushNotifyUrl(): String? = delegate.getSealedPushNotifyUrl()
    override fun setSealedPushNotifyUrl(url: String?) = delegate.setSealedPushNotifyUrl(url)
    override fun getCachedPushDeviceToken(): String? = delegate.getCachedPushDeviceToken()
    override fun setCachedPushDeviceToken(token: String?) = delegate.setCachedPushDeviceToken(token)
    override fun loadCloudVaultJson(): String? = delegate.loadCloudVaultJson()
    override fun saveCloudVaultJson(rawJson: String) = delegate.saveCloudVaultJson(rawJson)
    override fun clearCloudVault() = delegate.clearCloudVault()

    companion object {
        private const val ANDROID_KEYSTORE = "AndroidKeyStore"
        private const val KEY_ALIAS = "com.openagents.psioniccode.hosts.master.v1"
        private const val VAULT_FILE_NAME = "paired_hosts_vault.v1.enc"

        @Volatile
        private var instance: KeystoreHostVault? = null

        fun getInstance(context: Context): KeystoreHostVault {
            return instance ?: synchronized(this) {
                instance ?: KeystoreHostVault(context.applicationContext).also { instance = it }
            }
        }

        @Synchronized
        private fun getOrCreateHardwareKey(context: Context): SecretKey {
            val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
            val existing = keyStore.getKey(KEY_ALIAS, null) as? SecretKey
            if (existing != null) return existing

            val supportsStrongBox = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P &&
                context.packageManager.hasSystemFeature(PackageManager.FEATURE_STRONGBOX_KEYSTORE)

            if (supportsStrongBox) {
                try {
                    return generateKey(useStrongBox = true)
                } catch (_: StrongBoxUnavailableException) {
                    // Fall back to TEE-backed AndroidKeyStore
                } catch (_: ProviderException) {
                    // Fall back to TEE-backed AndroidKeyStore
                }
            }
            return generateKey(useStrongBox = false)
        }

        private fun generateKey(useStrongBox: Boolean): SecretKey {
            val keyGen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
            val specBuilder = KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setRandomizedEncryptionRequired(true)

            if (useStrongBox && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                specBuilder.setIsStrongBoxBacked(true)
            }
            keyGen.init(specBuilder.build())
            return keyGen.generateKey()
        }
    }
}
