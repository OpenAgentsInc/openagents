package com.margelo.nitro.psi.platform

import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.Promise
import com.margelo.nitro.core.callAndForget
import com.margelo.nitro.renderer.AndroidHost
import org.json.JSONArray
import org.json.JSONObject

class HybridPsiHostLink : HybridPsiHostLinkSpec() {
  private val listenerLock = Any()
  private var sseListener: Callback<(frameJson: String) -> Unit>? = null

  private val vault: KeystoreHostVault by lazy {
    KeystoreHostVault.getInstance(AndroidHost.context.applicationContext)
  }

  private val serverLink: ServerLinkManager by lazy {
    val appCtx = AndroidHost.context.applicationContext
    ServerLinkManager(vault = vault, context = appCtx).also { manager ->
      manager.onSseFrame = { frame ->
        val active = synchronized(listenerLock) { sseListener }
        active?.callAndForget(frame.toString())
      }
    }
  }

  override fun listPairedHostsJson(): String =
    serverLink.listHostSummaries().toString()

  override fun previewPairInputJson(rawInput: String): Promise<String> =
    Promise.async {
      serverLink.previewPairInput(rawInput).toString()
    }

  override fun redeemPairJson(rawInput: String, deviceName: String?): Promise<String> =
    Promise.async {
      serverLink.redeemPair(rawInput = rawInput, deviceName = deviceName).toString()
    }

  override fun tryTailnetPairJson(baseUrl: String, deviceName: String?): Promise<String> =
    Promise.async {
      serverLink.tryTailnetPair(baseUrl = baseUrl, deviceName = deviceName).toString()
    }

  override fun discoverLanAndTailnetJson(timeoutMs: Double): Promise<String> =
    Promise.async {
      val found = serverLink.autoDiscoverTailnetAndLanHosts(timeoutMs = timeoutMs.toInt())
      val arr = JSONArray()
      for (item in found) {
        arr.put(item.toJson())
      }
      arr.toString()
    }

  override fun removePairedHost(hostId: String) {
    serverLink.removeHost(hostId)
  }

  override fun raceHostsJson(targetHostId: String?): Promise<String> =
    Promise.async {
      serverLink.raceHosts(targetHostId = targetHostId).toString()
    }

  override fun diagnoseHostJson(hostId: String): Promise<String> =
    Promise.async {
      serverLink.diagnoseHost(hostId = hostId).toString()
    }

  override fun authenticatedRequestJson(
    hostId: String,
    method: String,
    path: String,
    queryJson: String?,
    bodyJson: String?,
    timeoutMs: Double?,
  ): Promise<String> =
    Promise.async {
      val res = serverLink.performAuthenticatedRequestWithMeta(
        hostId = hostId,
        method = method,
        path = path,
        query = parseQueryJson(queryJson),
        body = bodyJson,
        timeoutMs = timeoutMs?.toInt(),
      )
      res.toJson().toString()
    }

  override fun openSseStream(
    streamId: String,
    hostId: String,
    path: String,
    queryJson: String?,
  ): Promise<Unit> =
    Promise.async {
      serverLink.openSseStream(
        streamId = streamId,
        hostId = hostId,
        path = path,
        query = parseQueryJson(queryJson),
      )
    }

  override fun closeSseStream(streamId: String) {
    serverLink.closeSseStream(streamId)
  }

  override fun setSseFrameListener(listener: Callback<(frameJson: String) -> Unit>?) {
    synchronized(listenerLock) {
      sseListener = listener
    }
  }

  override fun getPushStatusJson(): String {
    val keyPair = vault.getOrCreatePushKeyPair()
    val fingerprint = PushE2eeCrypto.computeKeyFingerprint(keyPair.publicKeySpkiBase64Url)
    val optInOrigin = vault.getPushOptInRelayOrigin()
    val sealedNotifyUrl = vault.getSealedPushNotifyUrl()
    val cachedToken = vault.getCachedPushDeviceToken()
    val cachedEnv = vault.getCachedPushDeviceEnv()
    return JSONObject()
      .put("publicKeySpkiBase64Url", keyPair.publicKeySpkiBase64Url)
      .put("keyFingerprint", fingerprint)
      .put("optInRelayOrigin", optInOrigin ?: JSONObject.NULL)
      .put("sealedNotifyUrl", sealedNotifyUrl ?: JSONObject.NULL)
      .put("cachedDeviceTokenPresent", !cachedToken.isNullOrEmpty())
      .put("cachedEnv", cachedEnv ?: JSONObject.NULL)
      .toString()
  }

  override fun setPushOptInRelay(relayOrigin: String?, sealedNotifyUrl: String?) {
    val cleanOrigin = relayOrigin?.trim().orEmpty()
    if (cleanOrigin.isEmpty()) {
      vault.setPushOptInRelayOrigin(null)
    } else {
      vault.setPushOptInRelayOrigin(cleanOrigin)
      if (!sealedNotifyUrl.isNullOrBlank()) {
        vault.setSealedPushNotifyUrl(sealedNotifyUrl)
      }
    }
  }

  override fun rotatePushDeviceToken(tokenHex: String, env: String): Promise<Unit> =
    Promise.async {
      serverLink.rotatePushDeviceTokenIfOptedIn(fcmToken = tokenHex, env = env)
      Unit
    }

  override fun decryptPushEnvelopeJson(envelopeJson: String): String? {
    val obj = runCatching { JSONObject(envelopeJson) }.getOrNull() ?: return null
    val fields = PushE2eeCrypto.extractEnvelopeFields(obj) ?: return null
    val keyPair = vault.getOrCreatePushKeyPair()
    val payload = runCatching {
      PushE2eeCrypto.decryptPayloadV2(
        privateKeyPkcs8Base64Url = keyPair.privateKeyPkcs8Base64Url,
        epkBase64Url = fields.epk,
        ivBase64Url = fields.iv,
        boxBase64Url = fields.box,
      )
    }.getOrNull() ?: return null
    return payload.toJson().toString()
  }

  override fun getCloudVaultJson(): String? = vault.loadCloudVaultJson()

  override fun saveCloudVaultJson(vaultJson: String) {
    runCatching { JSONObject(vaultJson) }.getOrNull()?.let { obj ->
      val importedB64 = obj.optString("clientSyncSecretBase64Url", "").trim()
      if (importedB64.isNotEmpty()) {
        ServerLinkManager.decodeBase64Url(importedB64)?.takeIf { it.size == 32 }?.let { secret ->
          vault.getOrCreateClientSyncSecret(secret)
        }
      }
    }
    vault.saveCloudVaultJson(vaultJson)
  }

  override fun clearCloudVault() {
    vault.clearCloudVault()
  }

  override fun getOrCreateClientSyncSecret(): String {
    val secret32 = vault.getOrCreateClientSyncSecret()
    return try {
      PushE2eeCrypto.base64UrlEncode(secret32)
    } finally {
      secret32.fill(0)
    }
  }

  private fun parseQueryJson(queryJson: String?): Map<String, String>? {
    val trimmed = queryJson?.trim().orEmpty()
    if (trimmed.isEmpty()) return null
    val obj = runCatching { JSONObject(trimmed) }.getOrNull() ?: return null
    val map = LinkedHashMap<String, String>()
    val keys = obj.keys()
    while (keys.hasNext()) {
      val key = keys.next()
      if (!obj.isNull(key)) {
        map[key] = obj.optString(key, "")
      }
    }
    return map
  }

  companion object : HybridPsiHostLinkSpec.Companion {
    override fun constructor() = HybridPsiHostLink()
  }
}
