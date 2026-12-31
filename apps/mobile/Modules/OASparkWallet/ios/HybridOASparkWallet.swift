internal import BigNumber
internal import BreezSdkSpark
internal import CryptoKit
internal import Foundation
internal import NitroModules

/// Serialized actor managing the live `BreezSdk` (`breez-sdk-spark-swift` 0.32.0) session
/// on iOS for Bitcoin mainnet, Lightning (BOLT11 / LNURL / Lightning Address), and Spark L2.
///
/// Bitcoin-only invariant: non-Bitcoin stablecoins, cross-chain bridges, and token
/// auto-optimizations are unconditionally disabled.
private actor OASparkWalletEngine {
  static let shared = OASparkWalletEngine()

  /// Owner-authorized Breez Spark X.509 client validation certificate
  /// (`AGENTS.md` Secrets exception; identical across all historical OpenAgents builds).
  static let defaultBreezApiKey =
    "MIIBfjCCATCgAwIBAgIHPYzgGw0A+zAFBgMrZXAwEDEOMAwGA1UEAxMFQnJlZXowHhcNMjQxMTI0MjIxOTMzWhcNMzQxMTIyMjIxOTMzWjA3MRkwFwYDVQQKExBPcGVuQWdlbnRzLCBJbmMuMRowGAYDVQQDExFDaHJpc3RvcGhlciBEYXZpZDAqMAUGAytlcAMhANCD9cvfIDwcoiDKKYdT9BunHLS2/OuKzV8NS0SzqV13o4GBMH8wDgYDVR0PAQH/BAQDAgWgMAwGA1UdEwEB/wQCMAAwHQYDVR0OBBYEFNo5o+5ea0sNMlW/75VgGJCv2AcJMB8GA1UdIwQYMBaAFN6q1pJW843ndJIW/Ey2ILJrKJhrMB8GA1UdEQQYMBaBFGNocmlzQG9wZW5hZ2VudHMuY29tMAUGAytlcANBABvQIfNsop0kGIk0bgO/2kPum5B5lv6pYaSBXz73G1RV+eZj/wuW88lNQoGwVER+rA9+kWWTaR/dpdi8AFwjxw0="

  private var sdk: BreezSdk?
  private var activeNetwork: String = "mainnet"
  private var activeSourceSlot: String?
  private var activeMnemonic: String?
  private var activeEntropy: Data?
  private var cachedSparkAddress: String = ""
  private var cachedBtcAddress: String = ""

  // Spark wallet lifecycle & balance hardening:
  // 1. Monotonic connectGeneration rejects stale async connect completions.
  private var connectGeneration: UInt64 = 0
  // 2. keptBalanceSats / withdrewAllAt prevents transient 0-sats flicker on sync glitch
  //    (display-only; never trusted as spendable balance; allows true 0 after full sweep).
  private var keptBalanceSats: UInt64 = 0
  private var withdrewAllAt: Date?
  // 3. Coalesced syncTask + syncAgain deduplicates concurrent syncWallet() calls.
  private var isSyncing: Bool = false
  private var syncAgainRequested: Bool = false
  // 4. Deterministic seed-derived SparkSendKey failed-attempt registry (in-memory, never UserDefaults).
  private var failedSendIdempotencyKeys: Set<String> = []
  // 5. Reconcile Breez immediate 0-fee send events once subsequent sync returns actual fee.
  private var sendsRecordedWithoutFee: Set<String> = []

  private struct PreparedCache {
    let destination: String
    let amountSats: UInt64
    let kind: String
    let displayDestination: String
    let amountFinalSats: UInt64
    let feeSats: UInt64
    let sendResponse: PrepareSendPaymentResponse?
    let lnurlResponse: PrepareLnurlPayResponse?
  }

  private var preparedCache: PreparedCache?

  private static func parseNetwork(_ raw: String) -> (Network, String) {
    switch raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
    case "regtest":
      return (.regtest, "regtest")
    case "signet":
      return (.signet, "signet")
    default:
      return (.mainnet, "mainnet")
    }
  }

  private static func u64(_ value: U128) -> UInt64 {
    return UInt64(value.asString(radix: 10)) ?? 0
  }

  private static func makeU128(_ value: UInt64) -> U128? {
    return U128(String(value))
  }

  private static func storageDirectory(networkName: String) throws -> String {
    let fm = FileManager.default
    var candidates: [URL] = []
    if let appSupport = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask).first {
      candidates.append(appSupport.appendingPathComponent("openagents/wallet/spark-\(networkName)", isDirectory: true))
    }
    if let docs = fm.urls(for: .documentDirectory, in: .userDomainMask).first {
      candidates.append(docs.appendingPathComponent("openagents-wallet/spark-\(networkName)", isDirectory: true))
    }
    candidates.append(fm.temporaryDirectory.appendingPathComponent("openagents-wallet/spark-\(networkName)", isDirectory: true))

    var lastError: Error?
    for var dir in candidates {
      do {
        try fm.createDirectory(at: dir, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? dir.setResourceValues(values)
        return dir.path
      } catch {
        lastError = error
      }
    }
    throw lastError ?? NSError(
      domain: "OASparkWallet",
      code: 9,
      userInfo: [NSLocalizedDescriptionKey: "Unable to create Spark storage directory."]
    )
  }

  private static func isBlockedNonBitcoinDestination(_ raw: String) -> Bool {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    let lower = trimmed.lowercased()
    if lower.hasPrefix("0x") && trimmed.count == 42 { return true }
    if lower.hasPrefix("ethereum:") || lower.hasPrefix("solana:") || lower.hasPrefix("tron:")
      || lower.hasPrefix("cashua") || lower.hasPrefix("cashub") {
      return true
    }
    let blockedTokens = ["usdc", "usdt", "pyusd", "cashu", "erc20", "solana", "ethereum"]
    for tok in blockedTokens where lower.contains(tok) {
      return true
    }
    return false
  }

  private static func buildBitcoinOnlyConfig(apiKey: String, network: Network) -> Config {
    var config = defaultConfig(network: network)
    let trimmedKey = apiKey.trimmingCharacters(in: .whitespacesAndNewlines)
    config.apiKey = trimmedKey.isEmpty ? defaultBreezApiKey : trimmedKey
    config.realTimeSyncServerUrl = nil
    config.stableBalanceConfig = nil
    config.tokenOptimizationConfig.autoEnabled = false
    config.leafOptimizationConfig.autoEnabled = false
    return config
  }

  private func openSdk(
    seed: OASparkKeychainStore.RecoveredSeed,
    apiKey: String,
    networkRaw: String
  ) async -> [String: Any] {
    let (sdkNet, netName) = Self.parseNetwork(networkRaw)

    // Reuse active connection if same seed & network are already connected.
    if let existing = sdk, activeNetwork == netName, activeMnemonic == seed.mnemonic {
      return await buildConnectedSnapshot(sdk: existing, sourceSlot: seed.sourceSlot)
    }

    connectGeneration &+= 1
    let myGen = connectGeneration

    if let old = sdk {
      try? await old.disconnect()
      sdk = nil
    }
    preparedCache = nil
    cachedSparkAddress = ""
    cachedBtcAddress = ""
    keptBalanceSats = 0
    withdrewAllAt = nil

    do {
      let dirPath = try Self.storageDirectory(networkName: netName)
      let config = Self.buildBitcoinOnlyConfig(apiKey: apiKey, network: sdkNet)
      let req = ConnectRequest(
        config: config,
        seed: .mnemonic(mnemonic: seed.mnemonic, passphrase: nil),
        storageDir: dirPath
      )
      let connected = try await connect(request: req)
      guard myGen == connectGeneration else {
        try? await connected.disconnect()
        return [
          "ok": false,
          "balanceSats": 0,
          "sparkAddress": "",
          "btcAddress": "",
          "identityPubkey": "",
          "sourceSlot": seed.sourceSlot,
          "error": "Superseded by newer wallet connection.",
        ]
      }
      self.sdk = connected
      self.activeNetwork = netName
      self.activeSourceSlot = seed.sourceSlot
      self.activeMnemonic = seed.mnemonic
      self.activeEntropy = seed.entropy

      // Explicit initial sync so the owner immediately sees their real mainnet balance.
      _ = try? await connected.syncWallet(request: SyncWalletRequest())
      return await buildConnectedSnapshot(sdk: connected, sourceSlot: seed.sourceSlot)
    } catch {
      return [
        "ok": false,
        "balanceSats": 0,
        "sparkAddress": "",
        "btcAddress": "",
        "identityPubkey": "",
        "sourceSlot": seed.sourceSlot,
        "error": sanitizeError(error),
      ]
    }
  }

  /// Display balance flicker guard (`keptBalanceSats` / `withdrewAllAt`):
  /// If Spark momentarily reports `0` right after a non-zero balance without a recent full sweep,
  /// keep displaying `keptBalanceSats` until the next clean sync settles.
  private func resolveDisplayBalance(_ reported: UInt64) -> UInt64 {
    if reported > 0 {
      keptBalanceSats = reported
      withdrewAllAt = nil
      return reported
    }
    if let sweepAt = withdrewAllAt, Date().timeIntervalSince(sweepAt) < 120 {
      keptBalanceSats = 0
      return 0
    }
    if keptBalanceSats > 0 {
      return keptBalanceSats
    }
    return 0
  }

  /// Deterministic send idempotency key (`SparkSendKey`) using HMAC-SHA256 + SHA-256 RFC 9562 UUIDv8.
  /// Advances `attempt` ONLY past keys explicitly marked failed so retries/restarts never double-pay.
  private func nextDeterministicSendKey(destination: String, amountSats: UInt64) -> String {
    let keyMaterial = activeEntropy ?? Data((activeMnemonic ?? "openagents-spark").utf8)
    let symmetric = SymmetricKey(data: keyMaterial)
    let scopeMac = HMAC<SHA256>.authenticationCode(
      for: Data("openagents spark send key".utf8),
      using: symmetric
    )
    let scopeData = Data(scopeMac)

    for attempt: UInt32 in 0..<64 {
      var payload = Data()
      payload.append(scopeData)
      payload.append(Data(destination.utf8))
      var amtBE = amountSats.bigEndian
      payload.append(Data(bytes: &amtBE, count: MemoryLayout<UInt64>.size))
      var attBE = attempt.bigEndian
      payload.append(Data(bytes: &attBE, count: MemoryLayout<UInt32>.size))

      let digest = Data(SHA256.hash(data: payload))
      var bytes = [UInt8](digest.prefix(16))
      bytes[6] = (bytes[6] & 0x0f) | 0x80 // RFC 9562 UUIDv8
      bytes[8] = (bytes[8] & 0x3f) | 0x80 // RFC 4122/9562 variant
      let hex = bytes.map { String(format: "%02x", $0) }.joined()
      let uuid =
        "\(hex.prefix(8))-\(hex.dropFirst(8).prefix(4))-\(hex.dropFirst(12).prefix(4))-\(hex.dropFirst(16).prefix(4))-\(hex.dropFirst(20))"
      if !failedSendIdempotencyKeys.contains(uuid) {
        return uuid
      }
    }
    return UUID().uuidString.lowercased()
  }

  private func buildConnectedSnapshot(sdk: BreezSdk, sourceSlot: String) async -> [String: Any] {
    do {
      let info = try await sdk.getInfo(request: GetInfoRequest(ensureSynced: false))
      if cachedSparkAddress.isEmpty {
        if let sparkResp = try? await sdk.receivePayment(
          request: ReceivePaymentRequest(paymentMethod: .sparkAddress)
        ) {
          cachedSparkAddress = sparkResp.paymentRequest
        }
      }
      if cachedBtcAddress.isEmpty {
        if let btcResp = try? await sdk.receivePayment(
          request: ReceivePaymentRequest(paymentMethod: .bitcoinAddress(newAddress: false))
        ) {
          cachedBtcAddress = btcResp.paymentRequest
        }
      }
      let displayBalance = resolveDisplayBalance(info.balanceSats)
      return [
        "ok": true,
        "balanceSats": displayBalance,
        "sparkAddress": cachedSparkAddress,
        "btcAddress": cachedBtcAddress,
        "identityPubkey": info.identityPubkey,
        "sourceSlot": sourceSlot,
      ]
    } catch {
      return [
        "ok": false,
        "balanceSats": 0,
        "sparkAddress": cachedSparkAddress,
        "btcAddress": cachedBtcAddress,
        "identityPubkey": "",
        "sourceSlot": sourceSlot,
        "error": sanitizeError(error),
      ]
    }
  }

  func connectExisting(apiKey: String, network: String) async -> [String: Any] {
    switch OASparkKeychainStore.probeAllSlots() {
    case .found(let recovered, _):
      return await openSdk(seed: recovered, apiKey: apiKey, networkRaw: network)
    case .notFound:
      return [
        "ok": false,
        "balanceSats": 0,
        "sparkAddress": "",
        "btcAddress": "",
        "identityPubkey": "",
        "sourceSlot": "",
        "error": "No existing wallet seed found in Keychain.",
      ]
    case .locked(let slotId, let status, _):
      return [
        "ok": false,
        "balanceSats": 0,
        "sparkAddress": "",
        "btcAddress": "",
        "identityPubkey": "",
        "sourceSlot": slotId,
        "error": "Keychain is locked (OSStatus \(status)). Unlock device and retry.",
      ]
    case .unreadable(let slotId, _):
      return [
        "ok": false,
        "balanceSats": 0,
        "sparkAddress": "",
        "btcAddress": "",
        "identityPubkey": "",
        "sourceSlot": slotId,
        "error": "Existing seed in \(slotId) could not be decoded and was left untouched.",
      ]
    }
  }

  func createNewWallet(apiKey: String, network: String) async -> [String: Any] {
    guard OASparkBip39.verifyWordlistIntegrity() else {
      return ["ok": false, "error": "BIP-39 English wordlist integrity check failed."]
    }
    guard let entropy = OASparkBip39.generateEntropy16() else {
      return ["ok": false, "error": "Failed to generate secure random entropy."]
    }

    switch OASparkKeychainStore.addEntropyIfNoSeedExists(entropy) {
    case .added(let stored):
      return await openSdk(seed: stored, apiKey: apiKey, networkRaw: network)
    case .alreadyExistsSameSeed(let existing):
      return await openSdk(seed: existing, apiKey: apiKey, networkRaw: network)
    case .alreadyExistsDifferentSeed(let slotId):
      return [
        "ok": false,
        "error": "Refusing to create a new wallet: existing seed found in \(slotId).",
      ]
    case .locked(let slotId, let status):
      return [
        "ok": false,
        "error": "Keychain locked on \(slotId) (OSStatus \(status)); refusing to create wallet.",
      ]
    case .unreadableExisting(let slotId):
      return [
        "ok": false,
        "error": "Unreadable item exists in \(slotId); left untouched and refusing to overwrite.",
      ]
    case .invalidSeed:
      return ["ok": false, "error": "Generated entropy failed BIP-39 validation."]
    case .failed(let status):
      return ["ok": false, "error": "Keychain SecItemAdd failed (OSStatus \(status))."]
    }
  }

  func importMnemonicAndConnect(mnemonic: String, apiKey: String, network: String) async -> [String: Any] {
    guard let entropy = OASparkBip39.mnemonicToEntropy(mnemonic) else {
      return [
        "ok": false,
        "error": "Invalid BIP-39 recovery phrase. Enter 12 or 24 valid English words.",
      ]
    }

    switch OASparkKeychainStore.addEntropyIfNoSeedExists(entropy) {
    case .added(let stored):
      return await openSdk(seed: stored, apiKey: apiKey, networkRaw: network)
    case .alreadyExistsSameSeed(let existing):
      return await openSdk(seed: existing, apiKey: apiKey, networkRaw: network)
    case .alreadyExistsDifferentSeed(let slotId):
      return [
        "ok": false,
        "error": "Another wallet seed is already safely stored in \(slotId). Existing seeds are never overwritten.",
      ]
    case .locked(let slotId, let status):
      return [
        "ok": false,
        "error": "Keychain locked on \(slotId) (OSStatus \(status)). Unlock device and retry.",
      ]
    case .unreadableExisting(let slotId):
      return [
        "ok": false,
        "error": "Unreadable item exists in \(slotId); left untouched.",
      ]
    case .invalidSeed:
      return ["ok": false, "error": "Invalid BIP-39 recovery phrase."]
    case .failed(let status):
      return ["ok": false, "error": "Keychain SecItemAdd failed (OSStatus \(status))."]
    }
  }

  func syncAndGetBalance() async -> [String: Any] {
    guard let sdk else {
      return ["ok": false, "error": "Spark wallet is not connected."]
    }
    if isSyncing {
      syncAgainRequested = true
      if let info = try? await sdk.getInfo(request: GetInfoRequest(ensureSynced: false)) {
        return [
          "ok": true,
          "balanceSats": resolveDisplayBalance(info.balanceSats),
          "pendingReceiveSats": 0,
          "pendingSendSats": 0,
          "sparkAddress": cachedSparkAddress,
          "btcAddress": cachedBtcAddress,
          "syncedAtMs": Int64(Date().timeIntervalSince1970 * 1000.0),
        ]
      }
    }
    isSyncing = true
    defer { isSyncing = false }

    do {
      repeat {
        syncAgainRequested = false
        _ = try await sdk.syncWallet(request: SyncWalletRequest())
      } while syncAgainRequested

      let info = try await sdk.getInfo(request: GetInfoRequest(ensureSynced: false))
      let displayBalance = resolveDisplayBalance(info.balanceSats)
      if cachedSparkAddress.isEmpty {
        if let sparkResp = try? await sdk.receivePayment(
          request: ReceivePaymentRequest(paymentMethod: .sparkAddress)
        ) {
          cachedSparkAddress = sparkResp.paymentRequest
        }
      }
      if cachedBtcAddress.isEmpty {
        if let btcResp = try? await sdk.receivePayment(
          request: ReceivePaymentRequest(paymentMethod: .bitcoinAddress(newAddress: false))
        ) {
          cachedBtcAddress = btcResp.paymentRequest
        }
      }

      var pendingReceiveSats: UInt64 = 0
      var pendingSendSats: UInt64 = 0
      if let listResp = try? await sdk.listPayments(
        request: ListPaymentsRequest(statusFilter: [.pending], limit: 50)
      ) {
        for p in listResp.payments {
          let amt = Self.u64(p.amount)
          switch p.paymentType {
          case .receive:
            pendingReceiveSats &+= amt
          case .send:
            pendingSendSats &+= amt
          }
        }
      }

      let syncedAtMs = Int64(Date().timeIntervalSince1970 * 1000.0)
      return [
        "ok": true,
        "balanceSats": displayBalance,
        "pendingReceiveSats": pendingReceiveSats,
        "pendingSendSats": pendingSendSats,
        "sparkAddress": cachedSparkAddress,
        "btcAddress": cachedBtcAddress,
        "syncedAtMs": syncedAtMs,
      ]
    } catch {
      return ["ok": false, "error": sanitizeError(error)]
    }
  }

  func createLightningInvoice(amountSats: Double, description: String) async -> [String: Any] {
    guard let sdk else {
      return ["ok": false, "invoice": "", "feeSats": 0, "error": "Spark wallet is not connected."]
    }
    let cleanMemo = description.trimmingCharacters(in: .whitespacesAndNewlines)
    let memo = cleanMemo.isEmpty ? "OpenAgents" : cleanMemo
    let amt: UInt64? = amountSats > 0 ? UInt64(amountSats) : nil
    do {
      let resp = try await sdk.receivePayment(
        request: ReceivePaymentRequest(
          paymentMethod: .bolt11Invoice(
            description: .memo(memo: memo),
            amountSats: amt,
            expirySecs: 86_400,
            paymentHash: nil,
            receiverIdentityPublicKey: nil,
            preimage: nil
          )
        )
      )
      return [
        "ok": true,
        "invoice": resp.paymentRequest,
        "feeSats": Self.u64(resp.fee),
      ]
    } catch {
      return [
        "ok": false,
        "invoice": "",
        "feeSats": 0,
        "error": sanitizeError(error),
      ]
    }
  }

  private func prepareInternal(destination: String, amountSats: UInt64) async throws -> PreparedCache {
    guard let sdk else {
      throw NSError(domain: "OASparkWallet", code: 1, userInfo: [NSLocalizedDescriptionKey: "Spark wallet is not connected."])
    }
    let trimmed = destination.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else {
      throw NSError(domain: "OASparkWallet", code: 2, userInfo: [NSLocalizedDescriptionKey: "Destination is required."])
    }
    if Self.isBlockedNonBitcoinDestination(trimmed) {
      throw NSError(
        domain: "OASparkWallet",
        code: 3,
        userInfo: [NSLocalizedDescriptionKey: "Only Bitcoin, Lightning, and Spark L2 destinations are supported."]
      )
    }

    let parsed = try await sdk.parse(input: trimmed)
    switch parsed {
    case .lightningAddress(let details):
      guard amountSats > 0, let amtU128 = Self.makeU128(amountSats) else {
        throw NSError(domain: "OASparkWallet", code: 4, userInfo: [NSLocalizedDescriptionKey: "Amount in sats is required for a Lightning Address."])
      }
      let prep = try await sdk.prepareLnurlPay(
        request: PrepareLnurlPayRequest(amount: amtU128, payRequest: details.payRequest)
      )
      return PreparedCache(
        destination: trimmed,
        amountSats: amountSats,
        kind: "lightning_address",
        displayDestination: details.address,
        amountFinalSats: prep.amountSats,
        feeSats: prep.feeSats,
        sendResponse: nil,
        lnurlResponse: prep
      )

    case .lnurlPay(let details):
      guard amountSats > 0, let amtU128 = Self.makeU128(amountSats) else {
        throw NSError(domain: "OASparkWallet", code: 4, userInfo: [NSLocalizedDescriptionKey: "Amount in sats is required for LNURL-Pay."])
      }
      let prep = try await sdk.prepareLnurlPay(
        request: PrepareLnurlPayRequest(amount: amtU128, payRequest: details)
      )
      return PreparedCache(
        destination: trimmed,
        amountSats: amountSats,
        kind: "lnurl_pay",
        displayDestination: trimmed,
        amountFinalSats: prep.amountSats,
        feeSats: prep.feeSats,
        sendResponse: nil,
        lnurlResponse: prep
      )

    case .bolt11Invoice, .sparkAddress, .sparkInvoice, .bitcoinAddress, .bip21:
      let amtU128: U128? = amountSats > 0 ? Self.makeU128(amountSats) : nil
      let prep = try await sdk.prepareSendPayment(
        request: PrepareSendPaymentRequest(
          paymentRequest: .input(input: trimmed),
          amount: amtU128
        )
      )
      let finalAmt = Self.u64(prep.amount)
      let (kind, feeSats, displayDest): (String, UInt64, String) = {
        switch prep.paymentMethod {
        case .bolt11Invoice(_, let sparkFee, let lightningFee):
          return ("bolt11", sparkFee ?? lightningFee, trimmed)
        case .sparkAddress(let addr, let fee, _):
          return ("spark", Self.u64(fee), addr)
        case .sparkInvoice(let inv, let fee, _):
          return ("spark_invoice", Self.u64(fee), inv.invoice)
        case .bitcoinAddress(let addr, let feeQuote):
          let med = feeQuote.speedMedium
          return ("bitcoin", med.userFeeSat &+ med.l1BroadcastFeeSat, addr.address)
        default:
          return ("unsupported", 0, trimmed)
        }
      }()
      if kind == "unsupported" {
        throw NSError(
          domain: "OASparkWallet",
          code: 5,
          userInfo: [NSLocalizedDescriptionKey: "Unsupported non-Bitcoin payment route."]
        )
      }
      return PreparedCache(
        destination: trimmed,
        amountSats: amountSats,
        kind: kind,
        displayDestination: displayDest,
        amountFinalSats: finalAmt,
        feeSats: feeSats,
        sendResponse: prep,
        lnurlResponse: nil
      )

    default:
      throw NSError(
        domain: "OASparkWallet",
        code: 6,
        userInfo: [NSLocalizedDescriptionKey: "Unsupported payment destination format."]
      )
    }
  }

  func prepareSendPayment(destination: String, amountSats: Double) async -> [String: Any] {
    let sats = amountSats > 0 ? UInt64(amountSats) : 0
    do {
      let cached = try await prepareInternal(destination: destination, amountSats: sats)
      self.preparedCache = cached
      return [
        "ok": true,
        "kind": cached.kind,
        "amountSats": cached.amountFinalSats,
        "feeSats": cached.feeSats,
        "displayDestination": cached.displayDestination,
      ]
    } catch {
      self.preparedCache = nil
      return [
        "ok": false,
        "kind": "unknown",
        "amountSats": sats,
        "feeSats": 0,
        "displayDestination": destination.trimmingCharacters(in: .whitespacesAndNewlines),
        "error": sanitizeError(error),
      ]
    }
  }

  func sendPayment(destination: String, amountSats: Double) async -> [String: Any] {
    guard let sdk else {
      return [
        "ok": false,
        "paymentId": "",
        "status": "failed",
        "amountSats": 0,
        "feeSats": 0,
        "error": "Spark wallet is not connected.",
      ]
    }

    let trimmed = destination.trimmingCharacters(in: .whitespacesAndNewlines)
    let sats = amountSats > 0 ? UInt64(amountSats) : 0
    let idempotencyKey = nextDeterministicSendKey(destination: trimmed, amountSats: sats)

    do {
      // Sync Spark leaf tree before broadcasting to avoid stale leaf selection (#15014).
      _ = try? await sdk.syncWallet(request: SyncWalletRequest())

      let prepared: PreparedCache
      if let cached = self.preparedCache,
         cached.destination == trimmed,
         cached.amountSats == sats {
        prepared = cached
      } else {
        prepared = try await prepareInternal(destination: trimmed, amountSats: sats)
      }
      self.preparedCache = nil

      let payment: Payment
      if let lnurl = prepared.lnurlResponse {
        let resp = try await sdk.lnurlPay(
          request: LnurlPayRequest(prepareResponse: lnurl, idempotencyKey: idempotencyKey)
        )
        payment = resp.payment
      } else if let sendPrep = prepared.sendResponse {
        let options: SendPaymentOptions?
        switch sendPrep.paymentMethod {
        case .bolt11Invoice:
          options = .bolt11Invoice(preferSpark: false, completionTimeoutSecs: 30)
        case .bitcoinAddress:
          options = .bitcoinAddress(confirmationSpeed: .medium)
        default:
          options = nil
        }
        let resp = try await sdk.sendPayment(
          request: SendPaymentRequest(
            prepareResponse: sendPrep,
            options: options,
            idempotencyKey: idempotencyKey
          )
        )
        payment = resp.payment
      } else {
        throw NSError(domain: "OASparkWallet", code: 7, userInfo: [NSLocalizedDescriptionKey: "No prepared send quote."])
      }

      if payment.status == .failed {
        failedSendIdempotencyKeys.insert(idempotencyKey)
      } else {
        let paidAmt = Self.u64(payment.amount)
        let paidFee = Self.u64(payment.fees)
        if paidFee == 0 && prepared.feeSats > 0 {
          sendsRecordedWithoutFee.insert(payment.id)
        }
        if keptBalanceSats > 0 && (paidAmt &+ paidFee) >= keptBalanceSats {
          withdrewAllAt = Date()
        }
      }

      return [
        "ok": payment.status != .failed,
        "paymentId": payment.id,
        "status": Self.statusString(payment.status),
        "amountSats": Self.u64(payment.amount),
        "feeSats": Self.u64(payment.fees),
      ]
    } catch {
      return [
        "ok": false,
        "paymentId": "",
        "status": "failed",
        "amountSats": sats,
        "feeSats": 0,
        "error": sanitizeError(error),
      ]
    }
  }

  func listPayments(limit: Double) async -> [[String: Any]] {
    guard let sdk else { return [] }
    let capped = UInt32(max(1, min(200, Int(limit > 0 ? limit : 50))))
    guard let resp = try? await sdk.listPayments(request: ListPaymentsRequest(limit: capped)) else {
      return []
    }
    return resp.payments.map { p in
      let direction = (p.paymentType == .receive) ? "receive" : "send"
      let (description, paymentType): (String, String) = {
        switch p.details {
        case .lightning(let desc, _, _, _, _, _, _, _):
          return (desc ?? "Lightning payment", "lightning")
        case .spark(let invDetails, _, _):
          return (invDetails?.description ?? "Spark transfer", "spark")
        case .deposit(let txId, _):
          return ("On-chain deposit (\(String(txId.prefix(10)))…)", "bitcoin")
        case .withdraw(let txId, _, _):
          return ("On-chain send (\(String(txId.prefix(10)))…)", "bitcoin")
        default:
          return (Self.methodString(p.method), Self.methodString(p.method))
        }
      }()
      return [
        "id": p.id,
        "direction": direction,
        "status": Self.statusString(p.status),
        "amountSats": Self.u64(p.amount),
        "feesSats": Self.u64(p.fees),
        "timestampSec": p.timestamp,
        "description": description,
        "paymentType": paymentType,
      ]
    }
  }

  private static func statusString(_ status: PaymentStatus) -> String {
    switch status {
    case .completed: return "completed"
    case .pending: return "pending"
    case .failed: return "failed"
    }
  }

  private static func methodString(_ method: PaymentMethod) -> String {
    switch method {
    case .lightning: return "lightning"
    case .spark: return "spark"
    case .deposit: return "bitcoin"
    case .withdraw: return "bitcoin"
    case .token: return "token"
    case .unknown: return "unknown"
    }
  }

  private func sanitizeError(_ error: Error) -> String {
    let raw = (error as? LocalizedError)?.errorDescription ?? String(describing: error)
    // Never risk leaking active mnemonic words in any SDK error string.
    if let phrase = activeMnemonic, !phrase.isEmpty, raw.contains(phrase) {
      return "Spark wallet operation failed."
    }
    return raw
  }
}

/// Native iOS Nitrogen HybridObject for the OpenAgents Breez Spark Bitcoin Wallet (`OASparkWallet`).
final class HybridOASparkWallet: HybridOASparkWalletSpec {
  private static func jsonString(_ object: Any) -> String {
    guard let data = try? JSONSerialization.data(withJSONObject: object, options: []),
          let str = String(data: data, encoding: .utf8) else {
      return "{}"
    }
    return str
  }

  static func probeSeedStatus() throws -> String {
    switch OASparkKeychainStore.probeAllSlots() {
    case .found(let seed, let checked):
      return jsonString([
        "hasSeed": true,
        "sourceSlot": seed.sourceSlot,
        "recoveredFromSlot": seed.sourceSlot,
        "encoding": seed.encoding,
        "slotCountChecked": checked,
        "slotsChecked": checked,
      ])
    case .notFound(let checked):
      return jsonString([
        "hasSeed": false,
        "slotCountChecked": checked,
        "slotsChecked": checked,
      ])
    case .locked(let slotId, let status, let checked):
      return jsonString([
        "hasSeed": false,
        "locked": true,
        "sourceSlot": slotId,
        "osStatus": Int(status),
        "slotCountChecked": checked,
        "slotsChecked": checked,
      ])
    case .unreadable(let slotId, let checked):
      return jsonString([
        "hasSeed": false,
        "unreadable": true,
        "sourceSlot": slotId,
        "slotCountChecked": checked,
        "slotsChecked": checked,
      ])
    }
  }

  static func connectWallet(apiKey: String, network: String) throws -> any Promise<String> {
    return .async {
      let dict = await OASparkWalletEngine.shared.connectExisting(apiKey: apiKey, network: network)
      return Self.jsonString(dict)
    }
  }

  static func createNewWallet(apiKey: String, network: String) throws -> any Promise<String> {
    return .async {
      let dict = await OASparkWalletEngine.shared.createNewWallet(apiKey: apiKey, network: network)
      return Self.jsonString(dict)
    }
  }

  static func importMnemonicAndConnect(
    mnemonic: String,
    apiKey: String,
    network: String
  ) throws -> any Promise<String> {
    return .async {
      let dict = await OASparkWalletEngine.shared.importMnemonicAndConnect(
        mnemonic: mnemonic,
        apiKey: apiKey,
        network: network
      )
      return Self.jsonString(dict)
    }
  }

  static func syncAndGetBalance() throws -> any Promise<String> {
    return .async {
      let dict = await OASparkWalletEngine.shared.syncAndGetBalance()
      return Self.jsonString(dict)
    }
  }

  static func createLightningInvoice(
    amountSats: Double,
    description: String
  ) throws -> any Promise<String> {
    return .async {
      let dict = await OASparkWalletEngine.shared.createLightningInvoice(
        amountSats: amountSats,
        description: description
      )
      return Self.jsonString(dict)
    }
  }

  static func prepareSendPayment(
    destination: String,
    amountSats: Double
  ) throws -> any Promise<String> {
    return .async {
      let dict = await OASparkWalletEngine.shared.prepareSendPayment(
        destination: destination,
        amountSats: amountSats
      )
      return Self.jsonString(dict)
    }
  }

  static func sendPayment(
    destination: String,
    amountSats: Double
  ) throws -> any Promise<String> {
    return .async {
      let dict = await OASparkWalletEngine.shared.sendPayment(
        destination: destination,
        amountSats: amountSats
      )
      return Self.jsonString(dict)
    }
  }

  static func listPayments(limit: Double) throws -> any Promise<String> {
    return .async {
      let rows = await OASparkWalletEngine.shared.listPayments(limit: limit)
      return Self.jsonString(rows)
    }
  }

  static func revealMnemonicForBackup() throws -> String {
    switch OASparkKeychainStore.probeAllSlots() {
    case .found(let seed, _):
      return seed.mnemonic
    default:
      return ""
    }
  }
}
