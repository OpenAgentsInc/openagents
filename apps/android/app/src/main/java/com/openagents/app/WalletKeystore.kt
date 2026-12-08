package com.openagents.app

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Android Keystore hardware-backed AES-256-GCM read/add-only custody for Spark
 * BIP-39 wallet seed entropy (#14554).
 *
 * Intentionally omits overwrite and delete methods so an existing wallet seed
 * can never be replaced accidentally.
 */
object OAWalletKeystore {
    const val KEY_ALIAS = "com.openagents.app.spark.seed-v1"
    private const val FILE_NAME = "oa-spark-seed-v1.enc"
    private const val LEGACY_RETIRED_FILE = "retired-spark-seed.bin"
    private const val AAD = "openagents.android.spark-seed.v1"

    sealed class ReadResult {
        data class Found(val entropy: ByteArray) : ReadResult()
        data object NotFound : ReadResult()
        data object Unreadable : ReadResult()
        data class Unavailable(val reason: String) : ReadResult()
    }

    private fun getOrCreateKey(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val existing = ks.getKey(KEY_ALIAS, null) as? SecretKey
        if (existing != null) return existing
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        val spec = KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
        gen.init(spec)
        return gen.generateKey()
    }

    fun addSeedIfMissing(context: Context, entropy: ByteArray): Boolean {
        if (entropy.size != 16 && entropy.size != 32) return false
        val target = File(context.filesDir, FILE_NAME)
        if (target.exists()) return false
        return runCatching {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
            cipher.updateAAD(AAD.toByteArray(Charsets.UTF_8))
            val iv = cipher.iv
            val enc = cipher.doFinal(entropy)
            val tmp = File(context.filesDir, "$FILE_NAME.tmp")
            tmp.outputStream().use { out ->
                out.write(byteArrayOf(1, iv.size.toByte()))
                out.write(iv)
                out.write(enc)
            }
            tmp.renameTo(target)
        }.getOrDefault(false)
    }

    fun readSeed(context: Context): ReadResult {
        val target = File(context.filesDir, FILE_NAME)
        if (!target.exists()) {
            val legacy = File(context.filesDir, LEGACY_RETIRED_FILE)
            if (legacy.exists()) {
                val bytes = runCatching { legacy.readBytes() }.getOrNull()
                if (bytes != null && (bytes.size == 16 || bytes.size == 32)) {
                    return ReadResult.Found(bytes)
                }
            }
            return ReadResult.NotFound
        }
        return runCatching {
            val raw = target.readBytes()
            if (raw.size < 16 || raw[0].toInt() != 1) return ReadResult.Unreadable
            val ivLen = raw[1].toInt() and 0xFF
            if (ivLen < 12 || raw.size <= 2 + ivLen + 16) return ReadResult.Unreadable
            val iv = raw.copyOfRange(2, 2 + ivLen)
            val enc = raw.copyOfRange(2 + ivLen, raw.size)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), GCMParameterSpec(128, iv))
            cipher.updateAAD(AAD.toByteArray(Charsets.UTF_8))
            val plain = cipher.doFinal(enc)
            if (plain.size == 16 || plain.size == 32) ReadResult.Found(plain) else ReadResult.Unreadable
        }.getOrElse { err ->
            ReadResult.Unavailable(err.message ?: "keystore unavailable")
        }
    }
}
