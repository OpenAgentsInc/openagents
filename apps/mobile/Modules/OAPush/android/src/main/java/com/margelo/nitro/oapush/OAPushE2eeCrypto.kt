package com.margelo.nitro.oapush

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import org.json.JSONObject
import java.math.BigInteger
import java.security.AlgorithmParameters
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.interfaces.ECPrivateKey
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECParameterSpec
import java.security.spec.ECPrivateKeySpec
import java.security.spec.X509EncodedKeySpec
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.KeyGenerator
import javax.crypto.Mac
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

object OAPushConstants {
  const val CHANNEL_AGENT_FINISHED = "oa_agent_finished"
  const val CHANNEL_APPROVAL_NEEDED = "oa_approval_needed"
  const val CATEGORY_APPROVAL_REQUIRED = "APPROVAL_REQUIRED"
  const val CATEGORY_AGENT_UPDATE = "AGENT_UPDATE"
  const val ACTION_APPROVE = "APPROVE_ACTION"
  const val ACTION_DENY = "DENY_ACTION"
  const val FAIL_CLOSED_TITLE = "Agent update"
  const val FAIL_CLOSED_BODY = "Open OpenAgents to view update"
  const val NOTIFICATION_ID = 49376

  const val EXTRA_PUSH_ACTION = "com.openagents.app.EXTRA_PUSH_ACTION"
  const val EXTRA_HOST_ID = "com.openagents.app.EXTRA_HOST_ID"
  const val EXTRA_SESSION_ID = "com.openagents.app.EXTRA_SESSION_ID"
  const val EXTRA_APPROVAL_ID = "com.openagents.app.EXTRA_APPROVAL_ID"
  const val EXTRA_COLLAPSE_TAG = "com.openagents.app.EXTRA_COLLAPSE_TAG"
  const val EXTRA_TRUNCATED = "com.openagents.app.EXTRA_TRUNCATED"
  const val EXTRA_DEEP_LINK = "com.openagents.app.EXTRA_DEEP_LINK"
}

data class OAPushKeyPairRecord(
  val publicKeySpkiBase64Url: String,
  val privateKeyPkcs8Base64Url: String,
)

data class OAPushPayloadV2(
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

data class OAEncryptedPushFields(
  val epk: String,
  val iv: String,
  val box: String,
  val silent: Boolean,
  val collapseId: String?,
)

/**
 * Hardware-backed Android KeyStore vault storing the device's P-256 E2EE push keypair
 * (wrapped under an AndroidKeyStore AES-256-GCM master key) and cached FCM device token.
 */
object OAPushKeyStore {
  private const val PREFS_NAME = "com.openagents.app.push.v2"
  private const val KEYSTORE_PROVIDER = "AndroidKeyStore"
  private const val WRAP_KEY_ALIAS = "oa_push_master_wrap_v2"
  private const val KEY_PUBLIC_SPKI = "device_e2ee_pub_spki_v2"
  private const val KEY_WRAPPED_PRIV = "device_e2ee_priv_wrapped_v2"
  private const val KEY_WRAPPED_IV = "device_e2ee_priv_iv_v2"
  private const val KEY_FCM_TOKEN = "fcm_device_token_v2"
  private const val KEY_PENDING_ACTIONS = "pending_push_actions_v1"

  private val lock = Any()
  @Volatile
  private var memoryFallbackKeyPair: OAPushKeyPairRecord? = null
  @Volatile
  private var memoryFallbackToken: String? = null

  private fun getOrCreateMasterKey(): SecretKey? = runCatching {
    val ks = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }
    (ks.getKey(WRAP_KEY_ALIAS, null) as? SecretKey) ?: run {
      val kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER)
      val spec = KeyGenParameterSpec.Builder(
        WRAP_KEY_ALIAS,
        KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
      )
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .build()
      kg.init(spec)
      kg.generateKey()
    }
  }.getOrNull()

  fun getOrCreateKeyPair(context: Context?): OAPushKeyPairRecord = synchronized(lock) {
    if (context == null) {
      return memoryFallbackKeyPair ?: OAPushE2eeCrypto.generateKeyPair().also {
        memoryFallbackKeyPair = it
      }
    }
    val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val pub = prefs.getString(KEY_PUBLIC_SPKI, null)
    val wrappedPriv = prefs.getString(KEY_WRAPPED_PRIV, null)
    val wrappedIv = prefs.getString(KEY_WRAPPED_IV, null)
    val masterKey = getOrCreateMasterKey()

    if (!pub.isNullOrBlank() && !wrappedPriv.isNullOrBlank() && !wrappedIv.isNullOrBlank() && masterKey != null) {
      val decryptedPriv = runCatching {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(
          Cipher.DECRYPT_MODE,
          masterKey,
          GCMParameterSpec(128, OAPushE2eeCrypto.base64UrlDecode(wrappedIv)),
        )
        String(cipher.doFinal(OAPushE2eeCrypto.base64UrlDecode(wrappedPriv)), Charsets.UTF_8)
      }.getOrNull()
      if (!decryptedPriv.isNullOrBlank()) {
        return OAPushKeyPairRecord(
          publicKeySpkiBase64Url = pub,
          privateKeyPkcs8Base64Url = decryptedPriv,
        )
      }
    }

    val generated = OAPushE2eeCrypto.generateKeyPair()
    if (masterKey != null) {
      runCatching {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, masterKey)
        val ct = cipher.doFinal(generated.privateKeyPkcs8Base64Url.toByteArray(Charsets.UTF_8))
        prefs.edit()
          .putString(KEY_PUBLIC_SPKI, generated.publicKeySpkiBase64Url)
          .putString(KEY_WRAPPED_PRIV, OAPushE2eeCrypto.base64UrlEncode(ct))
          .putString(KEY_WRAPPED_IV, OAPushE2eeCrypto.base64UrlEncode(cipher.iv))
          .apply()
      }
    }
    memoryFallbackKeyPair = generated
    generated
  }

  fun getCachedPushToken(context: Context?): String {
    if (context == null) return memoryFallbackToken.orEmpty()
    val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    return prefs.getString(KEY_FCM_TOKEN, null)?.trim().orEmpty().ifEmpty {
      memoryFallbackToken.orEmpty()
    }
  }

  fun setCachedPushToken(context: Context?, token: String?) {
    val clean = token?.trim().orEmpty()
    memoryFallbackToken = clean.ifEmpty { null }
    if (context == null) return
    val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    if (clean.isEmpty()) {
      prefs.edit().remove(KEY_FCM_TOKEN).apply()
    } else {
      prefs.edit().putString(KEY_FCM_TOKEN, clean).apply()
    }
  }

  fun recordPendingAction(context: Context, actionJson: JSONObject) = synchronized(lock) {
    val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val existing = prefs.getString(KEY_PENDING_ACTIONS, null).orEmpty()
    val lines = existing.lines().filter { it.isNotBlank() }.takeLast(31) + actionJson.toString()
    prefs.edit().putString(KEY_PENDING_ACTIONS, lines.joinToString("\n")).apply()
  }
}

/**
 * Pure JCA E2EE push implementation (`ECDH P-256` + `HKDF-SHA256` + `AES-256-GCM`)
 * wire-compatible with OpenAgents V2 push envelopes (`packages/shared/src/notify-relay.ts`)
 * and iOS `OAPushE2eeCrypto.swift`.
 */
object OAPushE2eeCrypto {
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

  fun sanitizeLabel(raw: String?): String {
    if (raw.isNullOrEmpty()) return "OpenAgents Host"
    val sb = StringBuilder(raw.length)
    var i = 0
    while (i < raw.length) {
      val cp = raw.codePointAt(i)
      i += Character.charCount(cp)
      val banned = cp < 32 ||
        (cp in 0x7F..0x9F) ||
        cp == 0x061C || cp == 0x200E || cp == 0x200F ||
        (cp in 0x202A..0x202E) ||
        (cp in 0x2066..0x2069)
      if (!banned) sb.appendCodePoint(cp)
    }
    val clean = sb.toString().trim().take(64)
    return clean.ifEmpty { "OpenAgents Host" }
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

  fun generateKeyPair(): OAPushKeyPairRecord {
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

    return OAPushKeyPairRecord(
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
  ): OAPushPayloadV2 {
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

    return OAPushPayloadV2(
      v = version,
      kind = json.optString("kind", ""),
      hostId = json.optString("hostId", ""),
      hostName = json.optString("hostName", "OpenAgents Host"),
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

  fun extractEnvelopeFields(data: Map<String, String>): OAEncryptedPushFields? {
    val nestedRaw = data["openagents"]?.takeIf { it.isNotBlank() }
      ?: data["envelope"]?.takeIf { it.isNotBlank() }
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
    return OAEncryptedPushFields(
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
  ): OAEncryptedPushFields? {
    val target = obj.optJSONObject("openagents")
      ?: obj.optJSONObject("envelope")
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
    return OAEncryptedPushFields(
      epk = epk,
      iv = iv,
      box = box,
      silent = silent,
      collapseId = collapseId,
    )
  }

  fun decryptEnvelopeJsonFailClosed(
    envelopeJson: String,
    keyPair: OAPushKeyPairRecord,
  ): String {
    val fallback = JSONObject()
      .put("ok", false)
      .put("fallback", true)
      .put("title", OAPushConstants.FAIL_CLOSED_TITLE)
      .put("body", OAPushConstants.FAIL_CLOSED_BODY)
      .put("categoryIdentifier", OAPushConstants.CATEGORY_AGENT_UPDATE)

    val parsed = runCatching { JSONObject(envelopeJson) }.getOrNull()
      ?: return fallback.toString()
    val fields = extractEnvelopeFields(parsed)
      ?: return fallback.toString()
    val payload = runCatching {
      decryptPayloadV2(
        privateKeyPkcs8Base64Url = keyPair.privateKeyPkcs8Base64Url,
        epkBase64Url = fields.epk,
        ivBase64Url = fields.iv,
        boxBase64Url = fields.box,
      )
    }.getOrNull() ?: return fallback.toString()

    val approvalId = payload.approvalId?.trim().orEmpty()
    val isApproval = payload.kind == "approval" ||
      payload.kind == "approval_required" ||
      payload.kind == "question"
    val canInlineApprove = isApproval && !payload.truncated && approvalId.isNotEmpty()

    return JSONObject()
      .put("ok", true)
      .put("fallback", false)
      .put("payload", payload.toJson())
      .put("canInlineApprove", canInlineApprove)
      .put(
        "categoryIdentifier",
        if (canInlineApprove) {
          OAPushConstants.CATEGORY_APPROVAL_REQUIRED
        } else {
          OAPushConstants.CATEGORY_AGENT_UPDATE
        },
      )
      .put("deepLink", "openagents://session/${payload.sessionId}")
      .toString()
  }
}
