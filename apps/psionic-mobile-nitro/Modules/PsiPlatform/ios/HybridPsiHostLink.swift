internal import CoreFoundation
internal import CryptoKit
internal import Foundation
internal import NitroModules

final class HybridPsiHostLink: HybridPsiHostLinkSpec, @unchecked Sendable {
  private let serverLink = ServerLinkManager.shared
  private let vault = KeychainHostVault.shared
  private let listenerLock = NSLock()
  private var sseFrameListener: (any Callback<(String), Void>)?

  // MARK: - Paired Hosts & Discovery

  func listPairedHostsJson() throws -> String {
    let summaries = serverLink.listHostSummaries()
    return try Self.encodeJson(summaries)
  }

  func previewPairInputJson(rawInput: String) throws -> any Promise<String> {
    let link = serverLink
    return .async {
      let preview = try await link.previewPairInput(rawInput: rawInput)
      return try Self.encodeJson(preview)
    }
  }

  func redeemPairJson(rawInput: String, deviceName: String?) throws -> any Promise<String> {
    let link = serverLink
    return .async {
      let host = try await link.redeemPair(rawInput: rawInput, deviceName: deviceName)
      return try Self.encodeJson(host)
    }
  }

  func tryTailnetPairJson(baseUrl: String, deviceName: String?) throws -> any Promise<String> {
    let link = serverLink
    return .async {
      let result = await link.tryTailnetPair(baseUrl: baseUrl, deviceName: deviceName)
      if let host = result.host {
        return try Self.encodeJson(["ok": true, "host": host])
      }
      return try Self.encodeJson([
        "ok": false,
        "refused": result.refused ?? "unreachable",
      ])
    }
  }

  func discoverLanAndTailnetJson(timeoutMs: Double) throws -> any Promise<String> {
    let link = serverLink
    let clampedTimeout = Int(timeoutMs.isFinite ? timeoutMs : 1800)
    return .async {
      let discovered = await link.autoDiscoverTailnetAndLanHosts(timeoutMs: clampedTimeout)
      let rows: [[String: Any]] = discovered.map { entry in
        var dict = entry.record.toDictionary()
        dict["tailnetUrls"] = entry.tailnetUrls
        dict["tailnetAdmitted"] = entry.tailnetAdmitted
        return dict
      }
      return try Self.encodeJson(rows)
    }
  }

  func removePairedHost(hostId: String) throws {
    serverLink.removeHost(hostId: hostId)
  }

  func raceHostsJson(targetHostId: String?) throws -> any Promise<String> {
    let link = serverLink
    return .async {
      let hosts = await link.raceHosts(targetHostId: targetHostId)
      return try Self.encodeJson(hosts)
    }
  }

  func diagnoseHostJson(hostId: String) throws -> any Promise<String> {
    let link = serverLink
    return .async {
      let report = try await link.diagnoseHost(hostId: hostId)
      return try Self.encodeJson(report)
    }
  }

  // MARK: - Authenticated HTTP & SSE Transport

  func authenticatedRequestJson(
    hostId: String,
    method: String,
    path: String,
    queryJson: String?,
    bodyJson: String?,
    timeoutMs: Double?
  ) throws -> any Promise<String> {
    let link = serverLink
    let parsedQuery = try Self.parseQueryJson(queryJson)
    let parsedTimeout = timeoutMs.flatMap { $0.isFinite ? Int($0) : nil }
    return .async {
      let result = try await link.performAuthenticatedRequestDetailed(
        hostId: hostId,
        method: method,
        path: path,
        query: parsedQuery,
        body: bodyJson,
        timeoutMs: parsedTimeout
      )
      return try Self.encodeJson([
        "status": result.status,
        "headers": result.headers,
        "body": result.body,
        "routeUrl": result.routeUrl,
      ])
    }
  }

  func openSseStream(
    streamId: String,
    hostId: String,
    path: String,
    queryJson: String?
  ) throws -> any Promise<Void> {
    let link = serverLink
    let parsedQuery = try Self.parseQueryJson(queryJson)
    return .async {
      try await link.openSseStream(
        streamId: streamId,
        hostId: hostId,
        path: path,
        query: parsedQuery
      )
    }
  }

  func closeSseStream(streamId: String) throws {
    serverLink.closeSseStream(streamId: streamId)
  }

  func setSseFrameListener(listener: (any Callback<(String), Void>)?) throws {
    listenerLock.withLock {
      sseFrameListener = listener
    }
    if listener != nil {
      serverLink.onSseFrame = { [weak self] frame in
        guard let self else { return }
        let activeListener = self.listenerLock.withLock { self.sseFrameListener }
        guard let activeListener else { return }
        if let json = try? Self.encodeJson(frame) {
          activeListener.callAndForget(json)
        }
      }
    } else {
      serverLink.onSseFrame = nil
    }
  }

  // MARK: - E2EE Push Cryptography & Relay Preferences

  func getPushStatusJson() throws -> String {
    let keyPair = vault.getOrCreatePushKeyPair()
    let spkiBytes =
      (try? PushE2eeCrypto.base64UrlDecode(keyPair.publicKeySpkiBase64Url))
      ?? Data(keyPair.publicKeySpkiBase64Url.utf8)
    let digest = SHA256.hash(data: spkiBytes)
    let fullHex = digest.map { String(format: "%02x", $0) }.joined()
    let keyFingerprint = String(fullHex.prefix(16))

    let optInOrigin = vault.getPushOptInRelayOrigin()
    let sealedNotifyUrl = vault.getSealedPushNotifyUrl()
    let cached = vault.getCachedPushDeviceToken()

    let status: [String: Any] = [
      "publicKeySpkiBase64Url": keyPair.publicKeySpkiBase64Url,
      "keyFingerprint": keyFingerprint,
      "optInRelayOrigin": optInOrigin ?? NSNull(),
      "sealedNotifyUrl": sealedNotifyUrl ?? NSNull(),
      "cachedDeviceTokenPresent": cached != nil,
      "cachedEnv": cached?.env ?? NSNull(),
    ]
    return try Self.encodeJson(status)
  }

  func setPushOptInRelay(relayOrigin: String?, sealedNotifyUrl: String?) throws {
    let cleanOrigin = relayOrigin?.trimmingCharacters(in: .whitespacesAndNewlines)
    if let cleanOrigin, !cleanOrigin.isEmpty {
      vault.setPushOptInRelayOrigin(cleanOrigin)
      if let cleanNotify = sealedNotifyUrl?.trimmingCharacters(in: .whitespacesAndNewlines),
        !cleanNotify.isEmpty
      {
        vault.setSealedPushNotifyUrl(cleanNotify)
      }
    } else {
      vault.setPushOptInRelayOrigin(nil)
    }
  }

  func rotatePushDeviceToken(tokenHex: String, env: String) throws -> any Promise<Void> {
    let link = serverLink
    return .async {
      await link.rotatePushDeviceTokenIfOptedIn(apnsDeviceTokenHex: tokenHex, apnsEnv: env)
    }
  }

  func decryptPushEnvelopeJson(envelopeJson: String) throws -> String? {
    guard let data = envelopeJson.data(using: .utf8),
      let rawObject = try? JSONSerialization.jsonObject(with: data),
      let envelope = rawObject as? [String: Any]
    else {
      return nil
    }
    let userInfo = Dictionary(uniqueKeysWithValues: envelope.map { (AnyHashable($0.key), $0.value) })
    let keyPair = vault.getOrCreatePushKeyPair()
    guard let payload = PushE2eeCrypto.decryptEnvelope(userInfo, keyPair: keyPair),
      let encoded = try? JSONEncoder().encode(payload)
    else {
      return nil
    }
    return String(data: encoded, encoding: .utf8)
  }

  // MARK: - Mode-2 Cloud Vault & Client Sync Secret

  func getCloudVaultJson() throws -> String? {
    guard let record = vault.loadCloudVault() else { return nil }
    return try Self.encodeJson(record.toBridgeDictionary())
  }

  func saveCloudVaultJson(vaultJson: String) throws {
    guard let data = vaultJson.data(using: .utf8),
      let raw = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      let parsed = StoredCloudVault.fromBridgeDictionary(raw)
    else {
      throw RuntimeError("Invalid CloudVault JSON payload")
    }
    if let secretB64 = parsed.clientSyncSecretBase64Url,
      let decoded = ServerLinkManager.decodeBase64Url(secretB64),
      decoded.count == 32
    {
      _ = vault.getOrCreateClientSyncSecret(importedSecret: decoded)
    }
    vault.saveCloudVault(parsed)
  }

  func clearCloudVault() throws {
    vault.clearCloudVault()
  }

  func getOrCreateClientSyncSecret() throws -> String {
    let secret = vault.getOrCreateClientSyncSecret()
    return PushE2eeCrypto.base64UrlEncode(secret)
  }

  // MARK: - JSON Helpers

  private static func encodeJson(_ object: Any) throws -> String {
    guard JSONSerialization.isValidJSONObject(object) else {
      throw RuntimeError("Value is not a valid JSON object")
    }
    let data = try JSONSerialization.data(withJSONObject: object, options: [])
    guard let string = String(data: data, encoding: .utf8) else {
      throw RuntimeError("Failed to encode UTF-8 JSON string")
    }
    return string
  }

  private static func parseQueryJson(_ queryJson: String?) throws -> [String: String]? {
    guard let queryJson else { return nil }
    let trimmed = queryJson.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return nil }
    guard let data = trimmed.data(using: .utf8),
      let raw = try JSONSerialization.jsonObject(with: data) as? [String: Any]
    else {
      throw RuntimeError("Invalid queryJson payload")
    }
    var out: [String: String] = [:]
    out.reserveCapacity(raw.count)
    for (key, value) in raw {
      if value is NSNull { continue }
      if let str = value as? String {
        out[key] = str
      } else if let num = value as? NSNumber {
        if CFGetTypeID(num) == CFBooleanGetTypeID() {
          out[key] = num.boolValue ? "true" : "false"
        } else {
          out[key] = num.stringValue
        }
      } else {
        out[key] = String(describing: value)
      }
    }
    return out
  }
}
