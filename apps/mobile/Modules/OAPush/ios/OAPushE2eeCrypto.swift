internal import CryptoKit
internal import Darwin
public import Foundation
internal import Security
public import UserNotifications

public enum OAPushConstants {
  public static let appGroupIdentifier = "group.com.openagents.app"
  public static let baseKeychainGroupSuffix = "com.openagents.app"
  public static let defaultTeamPrefix = "HQWSG26L43."
  public static let keychainService = "com.openagents.app.push.v2"
  public static let keyPairAccount = "device_e2ee_keypair_p256_v2"
  public static let tokenAccount = "apns_device_token_v2"

  public static let categoryApprovalRequired = "APPROVAL_REQUIRED"
  public static let categoryAgentUpdate = "AGENT_UPDATE"
  public static let actionApprove = "APPROVE_ACTION"
  public static let actionDeny = "DENY_ACTION"

  public static let failClosedTitle = "Agent update"
  public static let failClosedBody = "Open OpenAgents to view update"
}

public struct OAPushKeyPairRecord: Codable, Equatable, Sendable {
  public let publicKeySpkiBase64Url: String
  public let privateKeyPkcs8Base64Url: String

  public init(publicKeySpkiBase64Url: String, privateKeyPkcs8Base64Url: String) {
    self.publicKeySpkiBase64Url = publicKeySpkiBase64Url
    self.privateKeyPkcs8Base64Url = privateKeyPkcs8Base64Url
  }
}

public struct OAPushPayloadV2: Codable, Equatable, Sendable {
  public let v: Int
  public let kind: String
  public let hostId: String
  public let hostName: String
  public let sessionId: String
  public let approvalId: String?
  public let approvalKind: String?
  public let collapseId: String?
  public let title: String?
  public let summary: String?
  public let toolName: String?
  public let commandPreview: String?
  public let diffPreview: String?
  public let truncated: Bool
  public let createdAtMs: Double

  public init(
    v: Int,
    kind: String,
    hostId: String,
    hostName: String,
    sessionId: String,
    approvalId: String? = nil,
    approvalKind: String? = nil,
    collapseId: String? = nil,
    title: String? = nil,
    summary: String? = nil,
    toolName: String? = nil,
    commandPreview: String? = nil,
    diffPreview: String? = nil,
    truncated: Bool = false,
    createdAtMs: Double = 0
  ) {
    self.v = v
    self.kind = kind
    self.hostId = hostId
    self.hostName = hostName
    self.sessionId = sessionId
    self.approvalId = approvalId
    self.approvalKind = approvalKind
    self.collapseId = collapseId
    self.title = title
    self.summary = summary
    self.toolName = toolName
    self.commandPreview = commandPreview
    self.diffPreview = diffPreview
    self.truncated = truncated
    self.createdAtMs = createdAtMs
  }
}

public struct OAPushEnvelopeV2: Codable, Equatable, Sendable {
  public let epk: String
  public let iv: String
  public let box: String
  public let silent: Bool?

  public init(epk: String, iv: String, box: String, silent: Bool? = nil) {
    self.epk = epk
    self.iv = iv
    self.box = box
    self.silent = silent
  }
}

public enum OAPushE2eeError: LocalizedError {
  case invalidBase64Url
  case invalidPublicKey
  case invalidPrivateKey
  case invalidEnvelope
  case decryptionFailed

  public var errorDescription: String? {
    switch self {
    case .invalidBase64Url:
      return "Invalid base64url push key or ciphertext"
    case .invalidPublicKey:
      return "Invalid P-256 SPKI public key"
    case .invalidPrivateKey:
      return "Invalid P-256 PKCS#8 private key"
    case .invalidEnvelope:
      return "Malformed encrypted V2 push envelope"
    case .decryptionFailed:
      return "Failed to authenticate or decrypt push envelope"
    }
  }
}

/// Pure `CryptoKit` E2EE push implementation (`ECDH P-256` + `HKDF-SHA256` + `AES-256-GCM`)
/// wire-compatible with OpenAgents V2 push envelopes (`packages/shared/src/notify-relay.ts`).
/// Zero Hermes / zero NitroModules dependencies so it compiles directly into the `< 4 MB`
/// `OpenAgentsNotificationExtension` target as well as the `OAPush` Nitro module.
public enum OAPushE2eeCrypto {
  private static let spkiPrefix = Data([
    0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2A, 0x86,
    0x48, 0xCE, 0x3D, 0x02, 0x01, 0x06, 0x08, 0x2A,
    0x86, 0x48, 0xCE, 0x3D, 0x03, 0x01, 0x07, 0x03,
    0x42, 0x00,
  ])

  private static let pkcs8WithPubPrefix = Data([
    0x30, 0x81, 0x87, 0x02, 0x01, 0x00, 0x30, 0x13,
    0x06, 0x07, 0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x02,
    0x01, 0x06, 0x08, 0x2A, 0x86, 0x48, 0xCE, 0x3D,
    0x03, 0x01, 0x07, 0x04, 0x6D, 0x30, 0x6B, 0x02,
    0x01, 0x01, 0x04, 0x20,
  ])

  private static let pkcs8PubBridge = Data([0xA1, 0x44, 0x03, 0x42, 0x00])

  private static let p256AlgIdDer = Data([
    0x30, 0x13, 0x06, 0x07, 0x2A, 0x86, 0x48, 0xCE,
    0x3D, 0x02, 0x01, 0x06, 0x08, 0x2A, 0x86, 0x48,
    0xCE, 0x3D, 0x03, 0x01, 0x07,
  ])

  private static let scalarMarker = Data([0x02, 0x01, 0x01, 0x04, 0x20])
  private static let hkdfInfo = Data("Psionic mobile notifications v2".utf8)

  public static func base64UrlEncode(_ data: Data) -> String {
    data.base64EncodedString()
      .replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
  }

  public static func base64UrlDecode(_ raw: String) throws -> Data {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty { return Data() }
    let rem = trimmed.count % 4
    if rem == 1 { throw OAPushE2eeError.invalidBase64Url }
    let padded = rem == 0 ? trimmed : trimmed + String(repeating: "=", count: 4 - rem)
    let b64 = padded
      .replacingOccurrences(of: "-", with: "+")
      .replacingOccurrences(of: "_", with: "/")
    guard let decoded = Data(base64Encoded: b64) else {
      throw OAPushE2eeError.invalidBase64Url
    }
    return decoded
  }

  public static func generateKeyPair() -> OAPushKeyPairRecord {
    let priv = P256.KeyAgreement.PrivateKey()
    let sk32 = priv.rawRepresentation
    let pk65 = priv.publicKey.x963Representation

    var spki = Data(capacity: spkiPrefix.count + pk65.count)
    spki.append(spkiPrefix)
    spki.append(pk65)

    var pkcs8 = Data(capacity: pkcs8WithPubPrefix.count + sk32.count + pkcs8PubBridge.count + pk65.count)
    pkcs8.append(pkcs8WithPubPrefix)
    pkcs8.append(sk32)
    pkcs8.append(pkcs8PubBridge)
    pkcs8.append(pk65)

    return OAPushKeyPairRecord(
      publicKeySpkiBase64Url: base64UrlEncode(spki),
      privateKeyPkcs8Base64Url: base64UrlEncode(pkcs8)
    )
  }

  public static func extractPrivateKeyScalar(_ pkcs8Der: Data) throws -> Data {
    guard let algRange = pkcs8Der.range(of: p256AlgIdDer), algRange.lowerBound <= 16 else {
      throw OAPushE2eeError.invalidPrivateKey
    }
    let searchRange = algRange.upperBound..<min(pkcs8Der.count, algRange.upperBound + 24)
    guard let markerRange = pkcs8Der.range(of: scalarMarker, in: searchRange),
          markerRange.upperBound + 32 <= pkcs8Der.count
    else {
      throw OAPushE2eeError.invalidPrivateKey
    }
    return pkcs8Der.subdata(in: markerRange.upperBound..<(markerRange.upperBound + 32))
  }

  public static func encryptPayloadV2(
    recipientPublicKeySpkiBase64Url: String,
    payload: OAPushPayloadV2
  ) throws -> OAPushEnvelopeV2 {
    let recipientDer = try base64UrlDecode(recipientPublicKeySpkiBase64Url)
    guard recipientDer.count == spkiPrefix.count + 65, recipientDer.starts(with: spkiPrefix) else {
      throw OAPushE2eeError.invalidPublicKey
    }
    let recipientPk65 = recipientDer.subdata(in: spkiPrefix.count..<recipientDer.count)
    let recipientKey = try P256.KeyAgreement.PublicKey(x963Representation: recipientPk65)

    let ephemeral = P256.KeyAgreement.PrivateKey()
    var epkDer = Data(capacity: spkiPrefix.count + 65)
    epkDer.append(spkiPrefix)
    epkDer.append(ephemeral.publicKey.x963Representation)

    let shared = try ephemeral.sharedSecretFromKeyAgreement(with: recipientKey)
    let aesKey = shared.hkdfDerivedSymmetricKey(
      using: SHA256.self,
      salt: epkDer,
      sharedInfo: hkdfInfo,
      outputByteCount: 32
    )

    let plaintext = try JSONEncoder().encode(payload)
    let nonce = AES.GCM.Nonce()
    let sealed = try AES.GCM.seal(plaintext, using: aesKey, nonce: nonce, authenticating: epkDer)
    var box = Data(capacity: sealed.ciphertext.count + sealed.tag.count)
    box.append(sealed.ciphertext)
    box.append(sealed.tag)

    return OAPushEnvelopeV2(
      epk: base64UrlEncode(epkDer),
      iv: base64UrlEncode(Data(nonce)),
      box: base64UrlEncode(box),
      silent: payload.kind == "clear" ? true : nil
    )
  }

  public static func decryptPayloadV2(
    privateKeyPkcs8Base64Url: String,
    epkBase64Url: String,
    ivBase64Url: String,
    boxBase64Url: String
  ) throws -> OAPushPayloadV2 {
    let privDer = try base64UrlDecode(privateKeyPkcs8Base64Url)
    let sk32 = try extractPrivateKeyScalar(privDer)
    let privateKey = try P256.KeyAgreement.PrivateKey(rawRepresentation: sk32)

    let epkDer = try base64UrlDecode(epkBase64Url)
    guard epkDer.count == spkiPrefix.count + 65, epkDer.starts(with: spkiPrefix) else {
      throw OAPushE2eeError.invalidPublicKey
    }
    let pk65 = epkDer.subdata(in: spkiPrefix.count..<epkDer.count)
    let senderKey = try P256.KeyAgreement.PublicKey(x963Representation: pk65)

    let iv = try base64UrlDecode(ivBase64Url)
    let box = try base64UrlDecode(boxBase64Url)
    guard iv.count == 12, box.count >= 17 else {
      throw OAPushE2eeError.invalidEnvelope
    }

    let shared = try privateKey.sharedSecretFromKeyAgreement(with: senderKey)
    let aesKey = shared.hkdfDerivedSymmetricKey(
      using: SHA256.self,
      salt: epkDer,
      sharedInfo: hkdfInfo,
      outputByteCount: 32
    )

    var combined = Data(capacity: iv.count + box.count)
    combined.append(iv)
    combined.append(box)
    guard let sealedBox = try? AES.GCM.SealedBox(combined: combined),
          let plainData = try? AES.GCM.open(sealedBox, using: aesKey, authenticating: epkDer)
    else {
      throw OAPushE2eeError.decryptionFailed
    }
    let decoded = try JSONDecoder().decode(OAPushPayloadV2.self, from: plainData)
    guard decoded.v == 2 else {
      throw OAPushE2eeError.invalidEnvelope
    }
    return decoded
  }

  public static func extractEnvelopeFields(
    from userInfo: [AnyHashable: Any]
  ) -> (epk: String, iv: String, box: String, silent: Bool)? {
    let dict: [AnyHashable: Any]
    if let nested = userInfo["openagents"] as? [AnyHashable: Any] {
      dict = nested
    } else if let nested = userInfo["psionic"] as? [AnyHashable: Any] {
      dict = nested
    } else if let nested = userInfo["envelope"] as? [AnyHashable: Any] {
      dict = nested
    } else if let rawJson = (userInfo["envelope"] as? String) ?? (userInfo["openagents"] as? String),
              let data = rawJson.data(using: .utf8),
              let parsed = try? JSONSerialization.jsonObject(with: data) as? [AnyHashable: Any]
    {
      dict = parsed
    } else {
      dict = userInfo
    }

    let epk = (dict["epk"] as? String) ?? (dict["ephemeralPublicKey"] as? String)
    let iv = (dict["iv"] as? String) ?? (dict["nonce"] as? String)
    let box = (dict["box"] as? String) ?? (dict["ciphertext"] as? String)
    guard let epk, !epk.isEmpty, let iv, !iv.isEmpty, let box, !box.isEmpty else {
      return nil
    }
    let silentFlag = (dict["silent"] as? Bool) == true
      || (dict["silent"] as? String) == "true"
      || (dict["kind"] as? String) == "clear"
    return (epk, iv, box, silentFlag)
  }

  /// Decrypts an envelope JSON string for E2E & unit testing; NEVER returns plaintext on failure.
  public static func decryptEnvelopeJsonFailClosed(
    _ envelopeJson: String,
    keyPair: OAPushKeyPairRecord
  ) -> String {
    let fallback: [String: Any] = [
      "ok": false,
      "fallback": true,
      "title": OAPushConstants.failClosedTitle,
      "body": OAPushConstants.failClosedBody,
      "categoryIdentifier": OAPushConstants.categoryAgentUpdate,
    ]
    guard let data = envelopeJson.data(using: .utf8),
          let parsed = try? JSONSerialization.jsonObject(with: data) as? [AnyHashable: Any],
          let fields = extractEnvelopeFields(from: parsed),
          let payload = try? decryptPayloadV2(
            privateKeyPkcs8Base64Url: keyPair.privateKeyPkcs8Base64Url,
            epkBase64Url: fields.epk,
            ivBase64Url: fields.iv,
            boxBase64Url: fields.box
          ),
          let payloadData = try? JSONEncoder().encode(payload),
          let payloadObj = try? JSONSerialization.jsonObject(with: payloadData) as? [String: Any]
    else {
      if let encoded = try? JSONSerialization.data(withJSONObject: fallback),
         let json = String(data: encoded, encoding: .utf8)
      {
        return json
      }
      return "{\"ok\":false,\"fallback\":true,\"title\":\"Agent update\",\"body\":\"Open OpenAgents to view update\"}"
    }

    var response: [String: Any] = [
      "ok": true,
      "fallback": false,
      "payload": payloadObj,
    ]
    let approvalId = (payload.approvalId ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let isApproval = payload.kind == "approval" || payload.kind == "approval_required" || payload.kind == "question"
    let canInlineApprove = isApproval && !payload.truncated && !approvalId.isEmpty
    response["canInlineApprove"] = canInlineApprove
    response["categoryIdentifier"] = canInlineApprove
      ? OAPushConstants.categoryApprovalRequired
      : OAPushConstants.categoryAgentUpdate
    response["deepLink"] = "openagents://session/\(payload.sessionId)"

    if let encoded = try? JSONSerialization.data(withJSONObject: response),
       let json = String(data: encoded, encoding: .utf8)
    {
      return json
    }
    return "{\"ok\":false,\"fallback\":true,\"title\":\"Agent update\",\"body\":\"Open OpenAgents to view update\"}"
  }
}

/// Hardware-backed shared Keychain store (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`,
/// shared across `com.openagents.app` and `com.openagents.app.NotificationExtension` via
/// `group.com.openagents.app` / `<TeamPrefix>com.openagents.app`).
public final class OAPushKeychainStore: @unchecked Sendable {
  public static let shared = OAPushKeychainStore()

  private let lock = NSLock()
  public let sharedAccessGroup: String

  #if targetEnvironment(simulator)
  private var simulatorMemoryKeyPair: OAPushKeyPairRecord?
  private var simulatorMemoryToken: String?
  #endif

  public init(explicitAccessGroup: String? = nil) {
    if let explicitAccessGroup, !explicitAccessGroup.isEmpty {
      self.sharedAccessGroup = explicitAccessGroup
    } else {
      let rawPrefix = (Bundle.main.object(forInfoDictionaryKey: "AppIdentifierPrefix") as? String)?
        .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      let resolvedPrefix = rawPrefix.isEmpty || rawPrefix.contains("$(")
        ? OAPushConstants.defaultTeamPrefix
        : (rawPrefix.hasSuffix(".") ? rawPrefix : "\(rawPrefix).")
      self.sharedAccessGroup = "\(resolvedPrefix)\(OAPushConstants.baseKeychainGroupSuffix)"
    }
  }

  public func getOrCreateKeyPair() -> OAPushKeyPairRecord {
    lock.lock()
    defer { lock.unlock() }
    if let existing = readKeyPairLocked() {
      return existing
    }
    let generated = OAPushE2eeCrypto.generateKeyPair()
    writeKeyPairLocked(generated)
    return generated
  }

  public func getCachedPushToken() -> String? {
    lock.lock()
    defer { lock.unlock() }
    switch copyDataLocked(account: OAPushConstants.tokenAccount) {
    case let .found(data):
      let token = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines)
      return (token?.isEmpty == false) ? token : nil
    case .notFound:
      return nil
    case .missingEntitlement:
      #if targetEnvironment(simulator)
      if let fileData = readSimulatorFallbackFile(name: "push_token.txt"),
         let token = String(data: fileData, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
         !token.isEmpty
      {
        simulatorMemoryToken = token
        return token
      }
      return simulatorMemoryToken
      #else
      return nil
      #endif
    }
  }

  public func setCachedPushToken(_ token: String?) {
    lock.lock()
    defer { lock.unlock() }
    let clean = token?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    if clean.isEmpty {
      deleteLocked(account: OAPushConstants.tokenAccount)
      #if targetEnvironment(simulator)
      simulatorMemoryToken = nil
      removeSimulatorFallbackFile(name: "push_token.txt")
      #endif
      return
    }
    let data = Data(clean.utf8)
    let groupedStatus = upsertDataLocked(account: OAPushConstants.tokenAccount, data: data)
    #if targetEnvironment(simulator)
    if groupedStatus != errSecSuccess {
      simulatorMemoryToken = clean
      writeSimulatorFallbackFile(name: "push_token.txt", data: data)
    } else {
      simulatorMemoryToken = nil
      removeSimulatorFallbackFile(name: "push_token.txt")
    }
    #else
    _ = groupedStatus
    #endif
  }

  private func readKeyPairLocked() -> OAPushKeyPairRecord? {
    switch copyDataLocked(account: OAPushConstants.keyPairAccount) {
    case let .found(data):
      return try? JSONDecoder().decode(OAPushKeyPairRecord.self, from: data)
    case .notFound:
      return nil
    case .missingEntitlement:
      #if targetEnvironment(simulator)
      if let fileData = readSimulatorFallbackFile(name: "push_keypair.json"),
         let decoded = try? JSONDecoder().decode(OAPushKeyPairRecord.self, from: fileData)
      {
        simulatorMemoryKeyPair = decoded
        return decoded
      }
      return simulatorMemoryKeyPair
      #else
      return nil
      #endif
    }
  }

  private func writeKeyPairLocked(_ keyPair: OAPushKeyPairRecord) {
    guard let data = try? JSONEncoder().encode(keyPair) else { return }
    let groupedStatus = upsertDataLocked(account: OAPushConstants.keyPairAccount, data: data)
    #if targetEnvironment(simulator)
    if groupedStatus != errSecSuccess {
      simulatorMemoryKeyPair = keyPair
      writeSimulatorFallbackFile(name: "push_keypair.json", data: data)
    } else {
      simulatorMemoryKeyPair = nil
      removeSimulatorFallbackFile(name: "push_keypair.json")
    }
    #else
    _ = groupedStatus
    #endif
  }

  private enum LookupResult {
    case found(Data)
    case notFound
    case missingEntitlement
  }

  private func copyDataLocked(account: String) -> LookupResult {
    let groupedQuery: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: OAPushConstants.keychainService,
      kSecAttrAccount as String: account,
      kSecAttrAccessGroup as String: sharedAccessGroup,
      kSecReturnData as String: true,
      kSecMatchLimit as String: kSecMatchLimitOne,
    ]
    var groupedItem: CFTypeRef?
    let groupedStatus = SecItemCopyMatching(groupedQuery as CFDictionary, &groupedItem)
    if groupedStatus == errSecSuccess, let data = groupedItem as? Data {
      return .found(data)
    }

    let ungroupedQuery: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: OAPushConstants.keychainService,
      kSecAttrAccount as String: account,
      kSecReturnData as String: true,
      kSecMatchLimit as String: kSecMatchLimitOne,
    ]
    var ungroupedItem: CFTypeRef?
    let ungroupedStatus = SecItemCopyMatching(ungroupedQuery as CFDictionary, &ungroupedItem)
    if ungroupedStatus == errSecSuccess, let data = ungroupedItem as? Data {
      _ = upsertGroupedOnly(account: account, data: data)
      return .found(data)
    }

    if groupedStatus == errSecMissingEntitlement || ungroupedStatus == errSecMissingEntitlement {
      return .missingEntitlement
    }
    return .notFound
  }

  private func upsertGroupedOnly(account: String, data: Data) -> OSStatus {
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: OAPushConstants.keychainService,
      kSecAttrAccount as String: account,
      kSecAttrAccessGroup as String: sharedAccessGroup,
    ]
    let attrs: [String: Any] = [
      kSecValueData as String: data,
      kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
    ]
    let upd = SecItemUpdate(query as CFDictionary, attrs as CFDictionary)
    if upd == errSecItemNotFound {
      var add = query
      for (k, v) in attrs { add[k] = v }
      return SecItemAdd(add as CFDictionary, nil)
    }
    return upd
  }

  private func upsertDataLocked(account: String, data: Data) -> OSStatus {
    let groupedStatus = upsertGroupedOnly(account: account, data: data)
    if groupedStatus == errSecSuccess {
      return groupedStatus
    }
    let ungroupedQuery: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: OAPushConstants.keychainService,
      kSecAttrAccount as String: account,
    ]
    let attrs: [String: Any] = [
      kSecValueData as String: data,
      kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
    ]
    let upd = SecItemUpdate(ungroupedQuery as CFDictionary, attrs as CFDictionary)
    if upd == errSecItemNotFound {
      var add = ungroupedQuery
      for (k, v) in attrs { add[k] = v }
      _ = SecItemAdd(add as CFDictionary, nil)
    }
    return groupedStatus
  }

  private func deleteLocked(account: String) {
    let grouped: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: OAPushConstants.keychainService,
      kSecAttrAccount as String: account,
      kSecAttrAccessGroup as String: sharedAccessGroup,
    ]
    SecItemDelete(grouped as CFDictionary)
    let ungrouped: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: OAPushConstants.keychainService,
      kSecAttrAccount as String: account,
    ]
    SecItemDelete(ungrouped as CFDictionary)
  }

  #if targetEnvironment(simulator)
  private func simulatorSharedDirectory() -> URL {
    if let groupUrl = FileManager.default.containerURL(
      forSecurityApplicationGroupIdentifier: OAPushConstants.appGroupIdentifier
    ) {
      return groupUrl.appendingPathComponent("UnsignedSimPushVault", isDirectory: true)
    }
    return URL(fileURLWithPath: "/tmp/openagents-sim-push-vault-\(getuid())", isDirectory: true)
  }

  private func readSimulatorFallbackFile(name: String) -> Data? {
    let fileUrl = simulatorSharedDirectory().appendingPathComponent(name)
    return try? Data(contentsOf: fileUrl)
  }

  private func writeSimulatorFallbackFile(name: String, data: Data) {
    let dir = simulatorSharedDirectory()
    try? FileManager.default.createDirectory(
      at: dir,
      withIntermediateDirectories: true,
      attributes: [.posixPermissions: 0o700]
    )
    let fileUrl = dir.appendingPathComponent(name)
    try? data.write(to: fileUrl, options: .atomic)
    try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: fileUrl.path)
  }

  private func removeSimulatorFallbackFile(name: String) {
    let fileUrl = simulatorSharedDirectory().appendingPathComponent(name)
    try? FileManager.default.removeItem(at: fileUrl)
  }
  #endif
}

public enum OAPushNotificationMutator {
  public static func sanitizeLabel(_ raw: String) -> String {
    let stripped = raw.unicodeScalars.filter { scalar in
      let v = scalar.value
      if v < 32 || (v >= 0x7F && v <= 0x9F) { return false }
      if v == 0x061C || v == 0x200E || v == 0x200F { return false }
      if (v >= 0x202A && v <= 0x202E) || (v >= 0x2066 && v <= 0x2069) { return false }
      return true
    }
    var out = String(String.UnicodeScalarView(stripped))
      .trimmingCharacters(in: .whitespacesAndNewlines)
    if out.count > 64 {
      out = String(out.prefix(64))
    }
    return out.isEmpty ? "OpenAgents Host" : out
  }

  public static func applyFailClosedFallback(_ content: UNMutableNotificationContent) -> UNMutableNotificationContent {
    content.title = OAPushConstants.failClosedTitle
    content.subtitle = ""
    content.body = OAPushConstants.failClosedBody
    content.categoryIdentifier = OAPushConstants.categoryAgentUpdate
    var cleaned = content.userInfo
    cleaned.removeValue(forKey: "oaActionContext")
    content.userInfo = cleaned
    return content
  }

  /// Decrypts an incoming APNs E2EE V2 push notification on-device.
  /// Strictly fails closed to generic `"Agent update"` if the envelope is absent, malformed,
  /// or fails AES-GCM authentication — NEVER falls back to plaintext APNs alert fields.
  public static func decryptAndMutateNotification(
    content: UNMutableNotificationContent,
    store: OAPushKeychainStore = .shared
  ) -> UNMutableNotificationContent {
    guard let fields = OAPushE2eeCrypto.extractEnvelopeFields(from: content.userInfo) else {
      return applyFailClosedFallback(content)
    }

    let keyPair = store.getOrCreateKeyPair()
    guard let payload = try? OAPushE2eeCrypto.decryptPayloadV2(
      privateKeyPkcs8Base64Url: keyPair.privateKeyPkcs8Base64Url,
      epkBase64Url: fields.epk,
      ivBase64Url: fields.iv,
      boxBase64Url: fields.box
    ) else {
      return applyFailClosedFallback(content)
    }

    let cleanHost = sanitizeLabel(payload.hostName)
    let sessionTitle = (payload.title ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    content.title = sessionTitle.isEmpty ? cleanHost : "\(cleanHost) · \(sessionTitle)"
    content.threadIdentifier = "\(payload.hostId):\(payload.sessionId)"

    let approvalId = (payload.approvalId ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let isApprovalOrQuestion = payload.kind == "approval"
      || payload.kind == "approval_required"
      || payload.kind == "question"
    let canInlineApprove = isApprovalOrQuestion && !payload.truncated && !approvalId.isEmpty

    if payload.kind == "question" || payload.approvalKind == "question" {
      content.subtitle = "Question"
    } else if payload.kind == "approval" || payload.kind == "approval_required" {
      if let tool = payload.toolName, !tool.isEmpty {
        content.subtitle = "Approval · \(sanitizeLabel(tool))"
      } else {
        content.subtitle = "Approval needed"
      }
    } else if payload.kind == "error" || payload.kind == "turn_error" {
      content.subtitle = "Turn failed"
    } else if payload.kind == "ready" || payload.kind == "turn_complete" {
      content.subtitle = "Agent finished"
    } else {
      content.subtitle = ""
    }

    let rawBody = (payload.summary ?? payload.commandPreview ?? "")
      .trimmingCharacters(in: .whitespacesAndNewlines)
    if payload.truncated && isApprovalOrQuestion {
      let preview = rawBody.isEmpty ? "Command preview truncated." : rawBody
      content.body = "\(preview) — Open in OpenAgents"
    } else {
      content.body = rawBody.isEmpty ? OAPushConstants.failClosedBody : rawBody
    }

    content.categoryIdentifier = canInlineApprove
      ? OAPushConstants.categoryApprovalRequired
      : OAPushConstants.categoryAgentUpdate

    let deepLink = "openagents://session/\(payload.sessionId)"
    var updatedInfo = content.userInfo
    updatedInfo["deepLink"] = deepLink
    updatedInfo["oaActionContext"] = [
      "hostId": payload.hostId,
      "sessionId": payload.sessionId,
      "approvalId": approvalId,
      "collapseId": payload.collapseId ?? "",
      "kind": payload.kind,
      "truncated": payload.truncated,
      "canInlineApprove": canInlineApprove,
      "deepLink": deepLink,
    ]
    content.userInfo = updatedInfo
    return content
  }
}
