internal import Foundation
internal import Security

/// Non-destructive multi-slot Keychain custody for OpenAgents Bitcoin / Breez Spark seeds.
///
/// Keychain custody compatibility notes:
/// - Every previous shipped iOS `com.openagents.app` build (pre-Nuke Rust app `#11901`,
///   post-Nuke Swift app `#12604` / `#13899`, and Wave `#14554`) stored **raw 16-byte or
///   32-byte BIP-39 entropy** in `kSecClassGenericPassword`:
///   - `kSecAttrService = "com.openagents.app.spark"`
///   - `kSecAttrAccount = "seed-v1"`
///   - `kSecAttrSynchronizable = false`
///   - Default access group (`$(AppIdentifierPrefix)com.openagents.app` = `HQWSG26L43.com.openagents.app`)
/// - Desktop / shared Effect custody (`packages/wallet/src/custody.ts`) used:
///   - `("openagents.wallet", "primary-mnemonic")` (UTF-8 BIP-39 words)
///   - `("openagents.trace-seller.wallet", "spark-mnemonic")` (UTF-8 BIP-39 words)
///
/// Safety invariants:
/// - **ZERO `SecItemUpdate` and ZERO `SecItemDelete` calls exist in this file.**
/// - Existing seeds are NEVER overwritten, deleted, or clobbered.
/// - Mnemonics and raw entropy bytes are NEVER logged.
enum OASparkKeychainStore {
  static let canonicalService = "com.openagents.app.spark"
  static let canonicalAccount = "seed-v1"
  static let canonicalTeamAccessGroup = "HQWSG26L43.com.openagents.app"
  static let sharedAppGroupAccessGroup = "group.com.openagents.app"

  struct KeychainSlot: Sendable {
    let id: String
    let service: String
    let account: String
    let accessGroup: String?
    let synchronizableAny: Bool
  }

  /// Ordered read-only probe table covering every historical `com.openagents.app`
  /// and OpenAgents wallet Keychain slot.
  static let historicalSlots: [KeychainSlot] = [
    // 1. Canonical iOS slot (all historical com.openagents.app TestFlight builds)
    KeychainSlot(
      id: "com.openagents.app.spark/seed-v1",
      service: "com.openagents.app.spark",
      account: "seed-v1",
      accessGroup: nil,
      synchronizableAny: false
    ),
    // 2. Explicit team-prefixed default access group probe
    KeychainSlot(
      id: "com.openagents.app.spark/seed-v1@HQWSG26L43.com.openagents.app",
      service: "com.openagents.app.spark",
      account: "seed-v1",
      accessGroup: canonicalTeamAccessGroup,
      synchronizableAny: false
    ),
    // 3. Explicit shared app group probe
    KeychainSlot(
      id: "com.openagents.app.spark/seed-v1@group.com.openagents.app",
      service: "com.openagents.app.spark",
      account: "seed-v1",
      accessGroup: sharedAppGroupAccessGroup,
      synchronizableAny: false
    ),
    // 4. Synchronizable-any fallback on canonical slot
    KeychainSlot(
      id: "com.openagents.app.spark/seed-v1@sync-any",
      service: "com.openagents.app.spark",
      account: "seed-v1",
      accessGroup: nil,
      synchronizableAny: true
    ),
    // 5. Shared @openagentsinc/wallet Keychain slot
    KeychainSlot(
      id: "openagents.wallet/primary-mnemonic",
      service: "openagents.wallet",
      account: "primary-mnemonic",
      accessGroup: nil,
      synchronizableAny: false
    ),
    // 6. Legacy trace-seller Keychain slot
    KeychainSlot(
      id: "openagents.trace-seller.wallet/spark-mnemonic",
      service: "openagents.trace-seller.wallet",
      account: "spark-mnemonic",
      accessGroup: nil,
      synchronizableAny: false
    ),
    // 7. Defensive legacy iOS bundle-scoped variants
    KeychainSlot(
      id: "com.openagents.app.wallet/seed-v1",
      service: "com.openagents.app.wallet",
      account: "seed-v1",
      accessGroup: nil,
      synchronizableAny: false
    ),
    KeychainSlot(
      id: "com.openagents.app.wallet/mnemonic",
      service: "com.openagents.app.wallet",
      account: "mnemonic",
      accessGroup: nil,
      synchronizableAny: false
    ),
    KeychainSlot(
      id: "com.openagents.app/seed-v1",
      service: "com.openagents.app",
      account: "seed-v1",
      accessGroup: nil,
      synchronizableAny: false
    ),
    KeychainSlot(
      id: "com.openagents.app/spark-seed",
      service: "com.openagents.app",
      account: "spark-seed",
      accessGroup: nil,
      synchronizableAny: false
    ),
    KeychainSlot(
      id: "com.openagents.app/wallet-mnemonic",
      service: "com.openagents.app",
      account: "wallet-mnemonic",
      accessGroup: nil,
      synchronizableAny: false
    ),
  ]

  struct RecoveredSeed {
    let entropy: Data
    let mnemonic: String
    let sourceSlot: String
    let encoding: String
  }

  enum ProbeOutcome {
    case found(RecoveredSeed, slotsChecked: Int)
    case notFound(slotsChecked: Int)
    case locked(slotId: String, status: OSStatus, slotsChecked: Int)
    case unreadable(slotId: String, slotsChecked: Int)
  }

  enum StoreOutcome {
    case added(RecoveredSeed)
    case alreadyExistsSameSeed(RecoveredSeed)
    case alreadyExistsDifferentSeed(slotId: String)
    case locked(slotId: String, status: OSStatus)
    case unreadableExisting(slotId: String)
    case invalidSeed
    case failed(OSStatus)
  }

  /// Decodes raw Keychain bytes across every historical OpenAgents encoding format:
  /// 1. Raw 16-byte or 32-byte BIP-39 entropy (canonical iOS format)
  /// 2. UTF-8 12-word or 24-word BIP-39 mnemonic phrase
  /// 3. UTF-8 32-char or 64-char hex BIP-39 entropy
  /// 4. UTF-8 JSON object containing `mnemonic`, `seed`, or `entropyHex`
  static func decodeSeedPayload(_ data: Data) -> (entropy: Data, mnemonic: String, encoding: String)? {
    // Format 1: Canonical raw 16B (12 words) or 32B (24 words) BIP-39 entropy
    if data.count == 16 || data.count == 32 {
      if let words = OASparkBip39.entropyToMnemonic(data) {
        return (data, words, "raw-entropy-\(data.count)b")
      }
    }

    // Format 2/3/4: UTF-8 text representations
    if let text = String(data: data, encoding: .utf8) {
      let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
      if !trimmed.isEmpty {
        // UTF-8 BIP-39 mnemonic phrase
        if let entropy = OASparkBip39.mnemonicToEntropy(trimmed),
           let canonicalWords = OASparkBip39.entropyToMnemonic(entropy) {
          return (entropy, canonicalWords, "utf8-mnemonic")
        }

        // UTF-8 hex entropy (32 or 64 hex chars)
        if let entropy = OASparkBip39.decodeHexEntropy(trimmed),
           let canonicalWords = OASparkBip39.entropyToMnemonic(entropy) {
          return (entropy, canonicalWords, "utf8-hex-entropy")
        }

        // UTF-8 JSON wrapper
        if trimmed.hasPrefix("{"),
           let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
          for key in ["mnemonic", "seed", "words", "phrase"] {
            if let str = json[key] as? String,
               let entropy = OASparkBip39.mnemonicToEntropy(str),
               let canonicalWords = OASparkBip39.entropyToMnemonic(entropy) {
              return (entropy, canonicalWords, "json-\(key)")
            }
          }
          for key in ["entropyHex", "entropy_hex", "entropy"] {
            if let hex = json[key] as? String,
               let entropy = OASparkBip39.decodeHexEntropy(hex),
               let canonicalWords = OASparkBip39.entropyToMnemonic(entropy) {
              return (entropy, canonicalWords, "json-\(key)")
            }
          }
        }
      }
    }

    return nil
  }

  /// Read-only scan across all historical Keychain slots and legacy App Support seed files.
  /// Never writes, updates, or deletes anything.
  static func probeAllSlots() -> ProbeOutcome {
    var checked = 0
    var lockedHit: (slotId: String, status: OSStatus)? = nil
    var unreadableHit: String? = nil

    for slot in historicalSlots {
      checked += 1
      var query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: slot.service,
        kSecAttrAccount as String: slot.account,
        kSecReturnData as String: true,
        kSecMatchLimit as String: kSecMatchLimitOne,
      ]
      if slot.synchronizableAny {
        query[kSecAttrSynchronizable as String] = kSecAttrSynchronizableAny
      } else {
        query[kSecAttrSynchronizable as String] = false
      }
      if let group = slot.accessGroup {
        query[kSecAttrAccessGroup as String] = group
      }

      var result: CFTypeRef?
      let status = SecItemCopyMatching(query as CFDictionary, &result)
      switch status {
      case errSecSuccess:
        guard let bytes = result as? Data else {
          if unreadableHit == nil { unreadableHit = slot.id }
          continue
        }
        if let decoded = decodeSeedPayload(bytes) {
          return .found(
            RecoveredSeed(
              entropy: decoded.entropy,
              mnemonic: decoded.mnemonic,
              sourceSlot: slot.id,
              encoding: decoded.encoding
            ),
            slotsChecked: checked
          )
        } else {
          if unreadableHit == nil { unreadableHit = slot.id }
        }
      case errSecItemNotFound, errSecMissingEntitlement:
        continue
      case errSecInteractionNotAllowed:
        if lockedHit == nil { lockedHit = (slot.id, status) }
      default:
        // Do not mask unknown Keychain errors on the canonical slot as "not found"
        if slot.service == canonicalService && slot.accessGroup == nil && !slot.synchronizableAny {
          if lockedHit == nil { lockedHit = (slot.id, status) }
        }
      }
    }

    // Read-only App Support legacy file probe (e.g. hex seed file from earlier CLI/mobile builds)
    if let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first {
      let fileCandidates: [(id: String, url: URL)] = [
        ("file:openagents/spark/seed", appSupport.appendingPathComponent("openagents/spark/seed")),
        ("file:openagents/wallet/seed.mnemonic", appSupport.appendingPathComponent("openagents/wallet/seed.mnemonic")),
      ]
      for candidate in fileCandidates {
        checked += 1
        if FileManager.default.fileExists(atPath: candidate.url.path),
           let data = try? Data(contentsOf: candidate.url),
           let decoded = decodeSeedPayload(data) {
          return .found(
            RecoveredSeed(
              entropy: decoded.entropy,
              mnemonic: decoded.mnemonic,
              sourceSlot: candidate.id,
              encoding: decoded.encoding
            ),
            slotsChecked: checked
          )
        }
      }
    }

    if let locked = lockedHit {
      return .locked(slotId: locked.slotId, status: locked.status, slotsChecked: checked)
    }
    if let unreadable = unreadableHit {
      return .unreadable(slotId: unreadable, slotsChecked: checked)
    }
    return .notFound(slotsChecked: checked)
  }

  /// Stores raw 16-byte or 32-byte BIP-39 entropy into the canonical iOS Keychain slot
  /// (`com.openagents.app.spark` / `seed-v1`, non-synchronizable, `AfterFirstUnlockThisDeviceOnly`,
  /// default access group) ONLY if NO seed currently exists in ANY historical slot.
  ///
  /// Uses `SecItemAdd` exclusively — NEVER overwrites or deletes an existing Keychain item.
  static func addEntropyIfNoSeedExists(_ entropy: Data) -> StoreOutcome {
    guard entropy.count == 16 || entropy.count == 32,
          let words = OASparkBip39.entropyToMnemonic(entropy) else {
      return .invalidSeed
    }

    switch probeAllSlots() {
    case .found(let existing, _):
      if existing.entropy == entropy {
        return .alreadyExistsSameSeed(existing)
      }
      return .alreadyExistsDifferentSeed(slotId: existing.sourceSlot)
    case .locked(let slotId, let status, _):
      return .locked(slotId: slotId, status: status)
    case .unreadable(let slotId, _):
      return .unreadableExisting(slotId: slotId)
    case .notFound:
      break
    }

    let item: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: canonicalService,
      kSecAttrAccount as String: canonicalAccount,
      kSecAttrSynchronizable as String: false,
      kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
      kSecValueData as String: entropy,
    ]
    let status = SecItemAdd(item as CFDictionary, nil)
    if status == errSecSuccess {
      return .added(
        RecoveredSeed(
          entropy: entropy,
          mnemonic: words,
          sourceSlot: "\(canonicalService)/\(canonicalAccount)",
          encoding: "raw-entropy-\(entropy.count)b"
        )
      )
    }
    if status == errSecDuplicateItem {
      return .alreadyExistsDifferentSeed(slotId: "\(canonicalService)/\(canonicalAccount)")
    }
    return .failed(status)
  }
}
