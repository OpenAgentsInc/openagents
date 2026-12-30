package com.margelo.nitro.psi.platform

import org.json.JSONObject
import java.math.BigInteger
import java.security.AlgorithmParameters
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.interfaces.ECPrivateKey
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECParameterSpec
import java.security.spec.ECPrivateKeySpec
import java.security.spec.X509EncodedKeySpec
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

data class PushKeyPairRecord(
  val publicKeySpkiBase64Url: String,
  val privateKeyPkcs8Base64Url: String,
)

data class PushPayloadV2(
  val v: Int,
  val kind: String,
  val hostId: String,
  val hostName: String,
  val sessionId: String,
  val approvalId: String?,
  val approvalKind: String?,
  val collapseId: String?,
  val title: String?,
  val summary: String?,
  val toolName: String?,
  val commandPreview: String?,
  val diffPreview: String?,
  val truncated: Boolean,
  val createdAtMs: Long,
) {
  fun toJson(): JSONObject = JSONObject()
    .put("v", v)
    .put("kind", kind)
    .put("hostId", hostId)
    .put("hostName", hostName)
    .put("sessionId", sessionId)
    .put("truncated", truncated)
    .put("createdAtMs", createdAtMs)
    .apply {
      if (!approvalId.isNullOrEmpty()) put("approvalId", approvalId)
      if (!approvalKind.isNullOrEmpty()) put("approvalKind", approvalKind)
      if (!collapseId.isNullOrEmpty()) put("collapseId", collapseId)
      if (!title.isNullOrEmpty()) put("title", title)
      if (!summary.isNullOrEmpty()) put("summary", summary)
      if (!toolName.isNullOrEmpty()) put("toolName", toolName)
      if (!commandPreview.isNullOrEmpty()) put("commandPreview", commandPreview)
      if (!diffPreview.isNullOrEmpty()) put("diffPreview", diffPreview)
    }
}

data class EncryptedPushFields(
  val epk: String,
  val iv: String,
  val box: String,
  val silent: Boolean,
  val collapseId: String?,
)

/**
 * Pure JCA E2EE push implementation (`ECDH P-256` + `HKDF-SHA256` + `AES-256-GCM`)
 * byte-for-byte compatible with `packages/shared/src/notify-relay.ts` and iOS `PushE2eeCrypto.swift`.
 */
object PushE2eeCrypto {
  private val SPKI_PREFIX = byteArrayOf(
    0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2A, 0x86.toByte(),
    0x48, 0xCE.toByte(), 0x3D, 0x02, 0x01, 0x06, 0x08, 0x2A,
    0x86.toByte(), 0x48, 0xCE.toByte(), 0x3D, 0x03, 0x01, 0x07, 0x03,
    0x42, 0x00,
  )

  private val PKCS8_WITH_PUB_PREFIX = byteArrayOf(
    0x30, 0x81.toByte(), 0x87.toByte(), 0x02, 0x01, 0x00, 0x30, 0x13,
    0x06, 0x07, 0x2A, 0x86.toByte(), 0x48, 0xCE.toByte(), 0x3D, 0x02,
    0x01, 0x06, 0x08, 0x2A, 0x86.toByte(), 0x48, 0xCE.toByte(), 0x3D,
    0x03, 0x01, 0x07, 0x04, 0x6D, 0x30, 0x6B, 0x02,
    0x01, 0x01, 0x04, 0x20,
  )

  private val PKCS8_PUB_BRIDGE = byteArrayOf(0xA1.toByte(), 0x44, 0x03, 0x42, 0x00)

  private val P256_ALG_ID_DER = byteArrayOf(
    0x30, 0x13, 0x06, 0x07, 0x2A, 0x86.toByte(), 0x48, 0xCE.toByte(),
    0x3D, 0x02, 0x01, 0x06, 0x08, 0x2A, 0x86.toByte(), 0x48,
    0xCE.toByte(), 0x3D, 0x03, 0x01, 0x07,
  )

  private val SCALAR_MARKER = byteArrayOf(0x02, 0x01, 0x01, 0x04, 0x20)
  private val HKDF_INFO = "Psionic mobile notifications v2".toByteArray(Charsets.UTF_8)

  private val p256ParamSpec: ECParameterSpec by lazy {
    val params = AlgorithmParameters.getInstance("EC")
    params.init(ECGenParameterSpec("secp256r1"))
    params.getParameterSpec(ECParameterSpec::class.java)
  }

  fun base64UrlEncode(bytes: ByteArray): String =
    Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)

  fun base64UrlDecode(raw: String): ByteArray {
    val trimmed = raw.trim()
    if (trimmed.isEmpty()) return ByteArray(0)
    val rem = trimmed.length % 4
    require(rem != 1) { "Invalid base64url length" }
    val padded = if (rem == 0) trimmed else trimmed + "=".repeat(4 - rem)
    return Base64.getUrlDecoder().decode(padded)
  }

  fun computeKeyFingerprint(publicKeySpkiBase64Url: String): String {
    val raw = runCatching { base64UrlDecode(publicKeySpkiBase64Url) }
      .getOrElse { publicKeySpkiBase64Url.toByteArray(Charsets.UTF_8) }
    val digest = MessageDigest.getInstance("SHA-256").digest(raw)
    return digest.joinToString("") { "%02x".format(it) }
  }

  private fun toFixedBigEndian32(value: BigInteger): ByteArray {
    val raw = value.toByteArray()
    if (raw.size == 32) return raw
    val out = ByteArray(32)
    if (raw.size > 32) {
      System.arraycopy(raw, raw.size - 32, out, 0, 32)
    } else {
      System.arraycopy(raw, 0, out, 32 - raw.size, raw.size)
    }
    return out
  }

  private fun hasPrefix(buf: ByteArray, prefix: ByteArray, offset: Int = 0): Boolean {
    if (buf.size < offset + prefix.size) return false
    for (i in prefix.indices) {
      if (buf[offset + i] != prefix[i]) return false
    }
    return true
  }

  fun generateKeyPair(): PushKeyPairRecord {
    val kpg = KeyPairGenerator.getInstance("EC")
    kpg.initialize(ECGenParameterSpec("secp256r1"))
    val kp = kpg.generateKeyPair()
    val pub = kp.public as ECPublicKey
    val priv = kp.private as ECPrivateKey

    val x32 = toFixedBigEndian32(pub.w.affineX)
    val y32 = toFixedBigEndian32(pub.w.affineY)
    val sk32 = toFixedBigEndian32(priv.s)

    val pk65 = ByteArray(65)
    pk65[0] = 0x04
    System.arraycopy(x32, 0, pk65, 1, 32)
    System.arraycopy(y32, 0, pk65, 33, 32)

    val spki = ByteArray(SPKI_PREFIX.size + 65)
    System.arraycopy(SPKI_PREFIX, 0, spki, 0, SPKI_PREFIX.size)
    System.arraycopy(pk65, 0, spki, SPKI_PREFIX.size, 65)

    val pkcs8 = ByteArray(PKCS8_WITH_PUB_PREFIX.size + 32 + PKCS8_PUB_BRIDGE.size + 65)
    var pos = 0
    System.arraycopy(PKCS8_WITH_PUB_PREFIX, 0, pkcs8, pos, PKCS8_WITH_PUB_PREFIX.size)
    pos += PKCS8_WITH_PUB_PREFIX.size
    System.arraycopy(sk32, 0, pkcs8, pos, 32)
    pos += 32
    System.arraycopy(PKCS8_PUB_BRIDGE, 0, pkcs8, pos, PKCS8_PUB_BRIDGE.size)
    pos += PKCS8_PUB_BRIDGE.size
    System.arraycopy(pk65, 0, pkcs8, pos, 65)

    return PushKeyPairRecord(
      publicKeySpkiBase64Url = base64UrlEncode(spki),
      privateKeyPkcs8Base64Url = base64UrlEncode(pkcs8),
    )
  }

  private fun extractPrivateKeyScalar(pkcs8Der: ByteArray): ByteArray {
    var algIdx = -1
    val maxStart = minOf(pkcs8Der.size - P256_ALG_ID_DER.size, 16)
    for (i in 0..maxStart) {
      if (hasPrefix(pkcs8Der, P256_ALG_ID_DER, i)) {
        algIdx = i
        break
      }
    }
    require(algIdx >= 0) { "Missing P-256 AlgorithmIdentifier in PKCS#8 key" }
    val searchStart = algIdx + P256_ALG_ID_DER.size
    val searchEnd = minOf(pkcs8Der.size - SCALAR_MARKER.size - 32, searchStart + 16)
    for (i in searchStart..searchEnd) {
      if (hasPrefix(pkcs8Der, SCALAR_MARKER, i)) {
        val start = i + SCALAR_MARKER.size
        return pkcs8Der.copyOfRange(start, start + 32)
      }
    }
    throw IllegalArgumentException("Missing 32-byte scalar in PKCS#8 key")
  }

  private fun hkdfSha256(ikm: ByteArray, salt: ByteArray, info: ByteArray): ByteArray {
    val extractMac = Mac.getInstance("HmacSHA256")
    val effectiveSalt = if (salt.isEmpty()) ByteArray(32) else salt
    extractMac.init(SecretKeySpec(effectiveSalt, "HmacSHA256"))
    val prk = extractMac.doFinal(ikm)

    val expandMac = Mac.getInstance("HmacSHA256")
    expandMac.init(SecretKeySpec(prk, "HmacSHA256"))
    expandMac.update(info)
    expandMac.update(0x01.toByte())
    return expandMac.doFinal()
  }

  fun decryptPayloadV2(
    privateKeyPkcs8Base64Url: String,
    epkBase64Url: String,
    ivBase64Url: String,
    boxBase64Url: String,
  ): PushPayloadV2 {
    val privDer = base64UrlDecode(privateKeyPkcs8Base64Url)
    val sk32 = extractPrivateKeyScalar(privDer)
    val keyFactory = KeyFactory.getInstance("EC")
    val privateKey = keyFactory.generatePrivate(
      ECPrivateKeySpec(BigInteger(1, sk32), p256ParamSpec),
    )

    val epkDer = base64UrlDecode(epkBase64Url)
    require(epkDer.size == SPKI_PREFIX.size + 65 && hasPrefix(epkDer, SPKI_PREFIX)) {
      "Invalid P-256 SPKI DER public key"
    }
    val senderPublicKey = keyFactory.generatePublic(X509EncodedKeySpec(epkDer))

    val iv = base64UrlDecode(ivBase64Url)
    val box = base64UrlDecode(boxBase64Url)
    require(iv.size == 12 && box.size >= 17) { "Invalid push IV or ciphertext length" }

    val ka = KeyAgreement.getInstance("ECDH")
    ka.init(privateKey)
    ka.doPhase(senderPublicKey, true)
    val sharedSecret = ka.generateSecret()

    val aesKeyBytes = hkdfSha256(sharedSecret, epkDer, HKDF_INFO)
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(
      Cipher.DECRYPT_MODE,
      SecretKeySpec(aesKeyBytes, "AES"),
      GCMParameterSpec(128, iv),
    )
    cipher.updateAAD(epkDer)
    val plainBytes = cipher.doFinal(box)
    val json = try {
      JSONObject(String(plainBytes, Charsets.UTF_8))
    } finally {
      plainBytes.fill(0)
      sharedSecret.fill(0)
      aesKeyBytes.fill(0)
      sk32.fill(0)
      privDer.fill(0)
    }
    val version = json.optInt("v", 0)
    require(version == 2) { "Unsupported push payload version: $version" }

    return PushPayloadV2(
      v = version,
      kind = json.optString("kind", ""),
      hostId = json.optString("hostId", ""),
      hostName = json.optString("hostName", "Psionic Host"),
      sessionId = json.optString("sessionId", ""),
      approvalId = json.optString("approvalId", "").takeIf { it.isNotEmpty() },
      approvalKind = json.optString("approvalKind", "").takeIf { it.isNotEmpty() },
      collapseId = json.optString("collapseId", "").takeIf { it.isNotEmpty() },
      title = json.optString("title", "").takeIf { it.isNotEmpty() },
      summary = json.optString("summary", "").takeIf { it.isNotEmpty() },
      toolName = json.optString("toolName", "").takeIf { it.isNotEmpty() },
      commandPreview = json.optString("commandPreview", "").takeIf { it.isNotEmpty() },
      diffPreview = json.optString("diffPreview", "").takeIf { it.isNotEmpty() },
      truncated = json.optBoolean("truncated", false),
      createdAtMs = json.optLong("createdAtMs", 0L),
    )
  }

  fun isEncryptedV2Message(data: Map<String, String>): Boolean {
    if (data["v"] == "2") return true
    if (!data["envelope"].isNullOrBlank()) return true
    if (!data["psionic"].isNullOrBlank()) return true
    return extractEnvelopeFields(data) != null
  }

  fun extractEnvelopeFields(data: Map<String, String>): EncryptedPushFields? {
    val nestedRaw = data["envelope"]?.takeIf { it.isNotBlank() }
      ?: data["psionic"]?.takeIf { it.isNotBlank() }
    if (nestedRaw != null) {
      val nestedObj = runCatching { JSONObject(nestedRaw) }.getOrNull()
      if (nestedObj != null) {
        extractEnvelopeFields(nestedObj, fallbackCollapseId = data["collapseId"])?.let { return it }
      }
    }
    val epk = data["epk"]?.takeIf { it.isNotEmpty() }
      ?: data["ephemeralPublicKey"]?.takeIf { it.isNotEmpty() }
      ?: return null
    val iv = data["iv"]?.takeIf { it.isNotEmpty() }
      ?: data["nonce"]?.takeIf { it.isNotEmpty() }
      ?: return null
    val box = data["box"]?.takeIf { it.isNotEmpty() }
      ?: data["ciphertext"]?.takeIf { it.isNotEmpty() }
      ?: return null
    val silent = data["silent"] == "true" || data["kind"] == "clear"
    val collapseId = data["collapseId"]?.takeIf { it.isNotEmpty() }
    return EncryptedPushFields(
      epk = epk,
      iv = iv,
      box = box,
      silent = silent,
      collapseId = collapseId,
    )
  }

  fun extractEnvelopeFields(
    obj: JSONObject,
    fallbackCollapseId: String? = null,
  ): EncryptedPushFields? {
    val target = obj.optJSONObject("envelope")
      ?: obj.optJSONObject("psionic")
      ?: obj
    val epk = target.optString("epk", "").takeIf { it.isNotEmpty() }
      ?: target.optString("ephemeralPublicKey", "").takeIf { it.isNotEmpty() }
      ?: return null
    val iv = target.optString("iv", "").takeIf { it.isNotEmpty() }
      ?: target.optString("nonce", "").takeIf { it.isNotEmpty() }
      ?: return null
    val box = target.optString("box", "").takeIf { it.isNotEmpty() }
      ?: target.optString("ciphertext", "").takeIf { it.isNotEmpty() }
      ?: return null
    val silent = target.optBoolean("silent", false) ||
      target.optString("silent", "") == "true" ||
      target.optString("kind", "") == "clear"
    val collapseId = target.optString("collapseId", "").takeIf { it.isNotEmpty() }
      ?: fallbackCollapseId?.takeIf { it.isNotEmpty() }
    return EncryptedPushFields(
      epk = epk,
      iv = iv,
      box = box,
      silent = silent,
      collapseId = collapseId,
    )
  }
}
