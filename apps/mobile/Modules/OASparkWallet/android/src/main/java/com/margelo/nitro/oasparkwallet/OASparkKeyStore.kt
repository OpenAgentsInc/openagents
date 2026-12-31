package com.margelo.nitro.oasparkwallet

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.security.keystore.UserNotAuthenticatedException
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Non-destructive multi-slot Android KeyStore custody for OpenAgents Breez Spark seeds.
 *
 * Scans both historical Android `com.openagents.app` custody slots in read-only priority order:
 * 1. Retired pre-Nuke Android slot (`AndroidRetiredSparkSeed.kt`, commit `0b401561a0^`):
 *    - AndroidKeyStore alias `com.openagents.app.spark-v1`
 *    - File `noBackupFilesDir/spark-v1-key.bin`
 *    - Format: `[1B version=1][12B GCM nonce][ciphertext + 16B tag]`, AAD = `com.openagents.app.spark-v1`
 * 2. Wave `#14554` Android slot (`mobile-archive/.../WalletKeystore.kt`):
 *    - AndroidKeyStore alias `com.openagents.app.spark.seed-v1`
 *    - File `filesDir/oa-spark-seed-v1.enc`
 *    - Format: `[1B version=1][1B ivLen][iv][ciphertext + 16B tag]`, AAD = `openagents.android.spark-seed.v1`
 *
 * Read/add-only: intentionally omits overwrite and delete APIs.
 */
internal object OASparkKeyStore {
  private const val ANDROID_KEYSTORE = "AndroidKeyStore"
  private const val TRANSFORMATION = "AES/GCM/NoPadding"

  // Slot 1: Pre-Nuke retired Android seed
  private const val LEGACY_ALIAS = "com.openagents.app.spark-v1"
  private const val LEGACY_FILE = "spark-v1-key.bin"
  private const val LEGACY_NONCE_LEN = 12
  private const val LEGACY_SHORT_SIZE = 1 + 12 + 16 + 16
  private const val LEGACY_LONG_SIZE = 1 + 12 + 32 + 16

  // Slot 2: Canonical Android seed (#14554)
  private const val CANONICAL_ALIAS = "com.openagents.app.spark.seed-v1"
  private const val CANONICAL_FILE = "oa-spark-seed-v1.enc"
  private const val CANONICAL_AAD = "openagents.android.spark-seed.v1"

  data class RecoveredSeed(
    val entropy: ByteArray,
    val mnemonic: String,
    val sourceSlot: String,
  )

  sealed class ProbeOutcome {
    data class Found(val seed: RecoveredSeed, val slotsChecked: Int) : ProbeOutcome()
    data class NotFound(val slotsChecked: Int) : ProbeOutcome()
    data class Locked(val slotId: String, val slotsChecked: Int) : ProbeOutcome()
    data class Unreadable(val slotId: String, val slotsChecked: Int) : ProbeOutcome()
  }

  sealed class StoreOutcome {
    data class Added(val seed: RecoveredSeed) : StoreOutcome()
    data class AlreadyExistsSameSeed(val seed: RecoveredSeed) : StoreOutcome()
    data class AlreadyExistsDifferentSeed(val slotId: String) : StoreOutcome()
    data class Locked(val slotId: String) : StoreOutcome()
    data class UnreadableExisting(val slotId: String) : StoreOutcome()
    data object InvalidSeed : StoreOutcome()
    data class Failed(val reason: String) : StoreOutcome()
  }

  fun probeAllSlots(context: Context): ProbeOutcome {
    var checked = 0
    var lockedSlot: String? = null
    var unreadableSlot: String? = null

    // Slot 1: Canonical #14554 AndroidKeyStore slot
    checked += 1
    when (val res = readCanonicalSlot(context)) {
      is SingleRead.Found -> return ProbeOutcome.Found(res.seed, checked)
      is SingleRead.Locked -> if (lockedSlot == null) lockedSlot = CANONICAL_ALIAS
      is SingleRead.Unreadable -> if (unreadableSlot == null) unreadableSlot = CANONICAL_ALIAS
      is SingleRead.NotFound -> Unit
    }

    // Slot 2: Pre-Nuke retired AndroidKeyStore slot
    checked += 1
    when (val res = readLegacyRetiredSlot(context)) {
      is SingleRead.Found -> return ProbeOutcome.Found(res.seed, checked)
      is SingleRead.Locked -> if (lockedSlot == null) lockedSlot = LEGACY_ALIAS
      is SingleRead.Unreadable -> if (unreadableSlot == null) unreadableSlot = LEGACY_ALIAS
      is SingleRead.NotFound -> Unit
    }

    if (lockedSlot != null) return ProbeOutcome.Locked(lockedSlot, checked)
    if (unreadableSlot != null) return ProbeOutcome.Unreadable(unreadableSlot, checked)
    return ProbeOutcome.NotFound(checked)
  }

  fun addEntropyIfNoSeedExists(context: Context, entropy: ByteArray): StoreOutcome {
    if (entropy.size != 16 && entropy.size != 32) return StoreOutcome.InvalidSeed
    val words = OASparkBip39.entropyToMnemonic(entropy) ?: return StoreOutcome.InvalidSeed

    when (val probe = probeAllSlots(context)) {
      is ProbeOutcome.Found -> {
        return if (probe.seed.entropy.contentEquals(entropy)) {
          StoreOutcome.AlreadyExistsSameSeed(probe.seed)
        } else {
          StoreOutcome.AlreadyExistsDifferentSeed(probe.seed.sourceSlot)
        }
      }
      is ProbeOutcome.Locked -> return StoreOutcome.Locked(probe.slotId)
      is ProbeOutcome.Unreadable -> return StoreOutcome.UnreadableExisting(probe.slotId)
      is ProbeOutcome.NotFound -> Unit
    }

    val target = File(context.filesDir, CANONICAL_FILE)
    if (target.exists()) {
      return StoreOutcome.AlreadyExistsDifferentSeed(CANONICAL_ALIAS)
    }

    return try {
      val cipher = Cipher.getInstance(TRANSFORMATION)
      cipher.init(Cipher.ENCRYPT_MODE, getOrCreateCanonicalKey())
      cipher.updateAAD(CANONICAL_AAD.toByteArray(Charsets.UTF_8))
      val iv = cipher.iv
      val ciphertext = cipher.doFinal(entropy)
      val tmp = File(context.filesDir, "$CANONICAL_FILE.tmp")
      tmp.outputStream().use { out ->
        out.write(byteArrayOf(1, iv.size.toByte()))
        out.write(iv)
        out.write(ciphertext)
      }
      if (!tmp.renameTo(target)) {
        tmp.delete()
        StoreOutcome.Failed("Failed to atomically commit encrypted seed file.")
      } else {
        StoreOutcome.Added(
          RecoveredSeed(
            entropy = entropy.copyOf(),
            mnemonic = words,
            sourceSlot = "$CANONICAL_ALIAS/$CANONICAL_FILE",
          )
        )
      }
    } catch (e: Throwable) {
      StoreOutcome.Failed(e.message ?: "Android KeyStore encryption failed.")
    }
  }

  private sealed class SingleRead {
    data class Found(val seed: RecoveredSeed) : SingleRead()
    data object NotFound : SingleRead()
    data object Locked : SingleRead()
    data object Unreadable : SingleRead()
  }

  private fun readCanonicalSlot(context: Context): SingleRead {
    val file = File(context.filesDir, CANONICAL_FILE)
    if (!file.exists()) return SingleRead.NotFound
    return try {
      val raw = file.readBytes()
      if (raw.size < 2 || raw[0] != 1.toByte()) return SingleRead.Unreadable
      val ivLen = raw[1].toInt() and 0xFF
      if (ivLen < 12 || raw.size <= 2 + ivLen + 16) return SingleRead.Unreadable
      val iv = raw.copyOfRange(2, 2 + ivLen)
      val ciphertext = raw.copyOfRange(2 + ivLen, raw.size)
      val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
      val key = ks.getKey(CANONICAL_ALIAS, null) as? SecretKey ?: return SingleRead.Unreadable
      val cipher = Cipher.getInstance(TRANSFORMATION)
      cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))
      cipher.updateAAD(CANONICAL_AAD.toByteArray(Charsets.UTF_8))
      val entropy = cipher.doFinal(ciphertext)
      val words = OASparkBip39.entropyToMnemonic(entropy) ?: return SingleRead.Unreadable
      SingleRead.Found(
        RecoveredSeed(
          entropy = entropy,
          mnemonic = words,
          sourceSlot = "$CANONICAL_ALIAS/$CANONICAL_FILE",
        )
      )
    } catch (_: UserNotAuthenticatedException) {
      SingleRead.Locked
    } catch (_: SecurityException) {
      SingleRead.Locked
    } catch (_: Throwable) {
      SingleRead.Unreadable
    }
  }

  private fun readLegacyRetiredSlot(context: Context): SingleRead {
    val file = File(context.noBackupFilesDir, LEGACY_FILE)
    if (!file.exists()) return SingleRead.NotFound
    return try {
      val raw = file.readBytes()
      if ((raw.size != LEGACY_SHORT_SIZE && raw.size != LEGACY_LONG_SIZE) || raw[0] != 1.toByte()) {
        return SingleRead.Unreadable
      }
      val nonce = raw.copyOfRange(1, 1 + LEGACY_NONCE_LEN)
      val ciphertext = raw.copyOfRange(1 + LEGACY_NONCE_LEN, raw.size)
      val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
      val key = ks.getKey(LEGACY_ALIAS, null) as? SecretKey ?: return SingleRead.Unreadable
      val cipher = Cipher.getInstance(TRANSFORMATION)
      cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, nonce))
      cipher.updateAAD(LEGACY_ALIAS.toByteArray(Charsets.UTF_8))
      val entropy = cipher.doFinal(ciphertext)
      val words = OASparkBip39.entropyToMnemonic(entropy) ?: return SingleRead.Unreadable
      SingleRead.Found(
        RecoveredSeed(
          entropy = entropy,
          mnemonic = words,
          sourceSlot = "$LEGACY_ALIAS/$LEGACY_FILE",
        )
      )
    } catch (_: UserNotAuthenticatedException) {
      SingleRead.Locked
    } catch (_: SecurityException) {
      SingleRead.Locked
    } catch (_: Throwable) {
      SingleRead.Unreadable
    }
  }

  private fun getOrCreateCanonicalKey(): SecretKey {
    val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
    val existing = ks.getKey(CANONICAL_ALIAS, null) as? SecretKey
    if (existing != null) return existing
    val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
    val spec = KeyGenParameterSpec.Builder(
      CANONICAL_ALIAS,
      KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
    )
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .setKeySize(256)
      .build()
    gen.init(spec)
    return gen.generateKey()
  }
}
