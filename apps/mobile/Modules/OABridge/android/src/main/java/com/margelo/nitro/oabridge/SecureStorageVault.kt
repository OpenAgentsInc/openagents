package com.margelo.nitro.oabridge

import android.app.KeyguardManager
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import android.util.Base64
import java.security.KeyStore
import java.security.ProviderException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Hardware-backed Android KeyStore AES-256-GCM vault storing `v1:<iv>:<ciphertext>`
 * envelopes in `SharedPreferences("com.openagents.app.host_link")`.
 *
 * Legacy plaintext values stored before encryption was introduced are transparently
 * migrated to encrypted form on first read.
 */
internal object SecureStorageVault {
  private const val PREFS_NAME = "com.openagents.app.host_link"
  private const val ANDROID_KEYSTORE = "AndroidKeyStore"
  private const val KEY_ALIAS = "com.openagents.app.host_link.aes256gcm.v1"
  private const val TRANSFORMATION = "AES/GCM/NoPadding"
  private const val GCM_TAG_BITS = 128
  private const val VERSION_PREFIX = "v1:"

  private val keyLock = Any()

  fun get(context: Context, key: String): String? {
    val appCtx = context.applicationContext
    val prefs = appCtx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val raw = prefs.getString(key, null) ?: return null

    val envelope = parseEnvelope(raw)
    if (envelope != null) {
      return decryptEnvelope(appCtx, envelope.first, envelope.second)
    }

    // Legacy plaintext entry: migrate transparently to encrypted v1 envelope.
    runCatching {
      val encrypted = encryptValue(appCtx, raw)
      prefs.edit().putString(key, encrypted).apply()
    }
    return raw
  }

  fun set(context: Context, key: String, value: String) {
    val appCtx = context.applicationContext
    val encrypted = encryptValue(appCtx, value)
    appCtx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      .edit()
      .putString(key, encrypted)
      .apply()
  }

  fun delete(context: Context, key: String) {
    context.applicationContext
      .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      .edit()
      .remove(key)
      .apply()
  }

  private fun parseEnvelope(raw: String): Pair<ByteArray, ByteArray>? {
    if (!raw.startsWith(VERSION_PREFIX)) return null
    val parts = raw.split(':', limit = 3)
    if (parts.size != 3 || parts[0] != "v1" || parts[1].isEmpty() || parts[2].isEmpty()) {
      return null
    }
    val iv = runCatching { Base64.decode(parts[1], Base64.NO_WRAP) }.getOrNull() ?: return null
    val ciphertext = runCatching { Base64.decode(parts[2], Base64.NO_WRAP) }.getOrNull() ?: return null
    if (iv.size !in 12..32 || ciphertext.size < 16) return null
    return iv to ciphertext
  }

  private fun encryptValue(context: Context, plaintext: String): String {
    val bytes = plaintext.toByteArray(Charsets.UTF_8)
    try {
      val cipher = initEncryptCipher(context)
      val iv = cipher.iv ?: throw IllegalStateException("KeyStore AES-GCM cipher produced null IV.")
      val ciphertext = cipher.doFinal(bytes)
      val ivB64 = Base64.encodeToString(iv, Base64.NO_WRAP)
      val ctB64 = Base64.encodeToString(ciphertext, Base64.NO_WRAP)
      return "$VERSION_PREFIX$ivB64:$ctB64"
    } finally {
      bytes.fill(0)
    }
  }

  private fun decryptEnvelope(context: Context, iv: ByteArray, ciphertext: ByteArray): String? {
    return try {
      val key = getOrCreateKey(context)
      val cipher = Cipher.getInstance(TRANSFORMATION)
      cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(GCM_TAG_BITS, iv))
      val plainBytes = cipher.doFinal(ciphertext)
      try {
        String(plainBytes, Charsets.UTF_8)
      } finally {
        plainBytes.fill(0)
      }
    } catch (_: Throwable) {
      null
    }
  }

  /**
   * Initializes an ENCRYPT cipher, recovering cleanly if an existing key was created with
   * `unlockedDeviceRequired = true` on an emulator or device without a lockscreen.
   */
  private fun initEncryptCipher(context: Context): Cipher {
    val key = getOrCreateKey(context)
    return try {
      Cipher.getInstance(TRANSFORMATION).apply {
        init(Cipher.ENCRYPT_MODE, key)
      }
    } catch (_: Throwable) {
      // If the existing key cannot be used (e.g. emulator keyguard mismatch), regenerate
      // without unlocked-device gating so storage remains functional and encrypted.
      val fallbackKey = synchronized(keyLock) {
        deleteKeyLocked()
        generateKeyLocked(useStrongBox = false, requireUnlocked = false)
      }
      Cipher.getInstance(TRANSFORMATION).apply {
        init(Cipher.ENCRYPT_MODE, fallbackKey)
      }
    }
  }

  private fun getOrCreateKey(context: Context): SecretKey = synchronized(keyLock) {
    val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
    val existing = runCatching { keyStore.getKey(KEY_ALIAS, null) as? SecretKey }.getOrNull()
    if (existing != null) return@synchronized existing

    val supportsStrongBox = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P &&
      runCatching {
        context.packageManager.hasSystemFeature(PackageManager.FEATURE_STRONGBOX_KEYSTORE)
      }.getOrDefault(false)

    val isDeviceSecure = runCatching {
      val km = context.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
      km?.isDeviceSecure == true
    }.getOrDefault(false)

    val attempts = buildList {
      if (supportsStrongBox && isDeviceSecure) add(true to true)
      if (supportsStrongBox) add(true to false)
      if (isDeviceSecure) add(false to true)
      add(false to false)
    }.distinct()

    var lastError: Throwable? = null
    for ((useStrongBox, requireUnlocked) in attempts) {
      try {
        val candidate = generateKeyLocked(
          useStrongBox = useStrongBox,
          requireUnlocked = requireUnlocked,
        )
        // Smoke-check cipher initialization so API 35 emulators that reject
        // unlockedDeviceRequired at cipher.init fall through to the safe tier.
        Cipher.getInstance(TRANSFORMATION).init(Cipher.ENCRYPT_MODE, candidate)
        return@synchronized candidate
      } catch (e: StrongBoxUnavailableException) {
        lastError = e
        deleteKeyLocked()
      } catch (e: ProviderException) {
        lastError = e
        deleteKeyLocked()
      } catch (e: Throwable) {
        lastError = e
        deleteKeyLocked()
      }
    }
    throw IllegalStateException("Failed to create Android KeyStore AES-256-GCM key.", lastError)
  }

  private fun deleteKeyLocked() {
    runCatching {
      val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
      if (keyStore.containsAlias(KEY_ALIAS)) {
        keyStore.deleteEntry(KEY_ALIAS)
      }
    }
  }

  private fun generateKeyLocked(useStrongBox: Boolean, requireUnlocked: Boolean): SecretKey {
    val keyGen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
    val specBuilder = KeyGenParameterSpec.Builder(
      KEY_ALIAS,
      KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
    )
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .setKeySize(256)
      .setRandomizedEncryptionRequired(true)

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      if (requireUnlocked) {
        specBuilder.setUnlockedDeviceRequired(true)
      }
      if (useStrongBox) {
        specBuilder.setIsStrongBoxBacked(true)
      }
    }
    keyGen.init(specBuilder.build())
    return keyGen.generateKey()
  }
}
