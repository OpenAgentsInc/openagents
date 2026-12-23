import Darwin
import Foundation
import Security

struct CandidateUrlRecord: Codable, Equatable {
    let kind: String
    let url: String
}

struct StoredPairedHost: Codable, Equatable {
    let hostId: String
    var displayName: String
    var authority: String
    var platform: String
    var version: String
    var deviceId: String
    var sessionToken: String
    var expiresAt: String
    var candidateUrls: [CandidateUrlRecord]
    var lastSeenAt: String?
    var pinnedHostKey: String? = nil
}

private struct StoredPushPreferences: Codable, Equatable {
    var keyPair: PushKeyPairRecord
    var optInRelayOrigin: String?
    var sealedNotifyUrl: String?
    var cachedApnsTokenHex: String? = nil
    var cachedApnsEnv: String? = nil
}

struct StoredCloudVault: Codable, Equatable {
    var accountId: String
    var email: String
    var label: String
    var origin: String
    var accessToken: String
    var refreshToken: String?
    var expiresAtMs: Double?
    var mirrorKeyBase64Url: String?
    var clientSyncSecretBase64Url: String?
    var keyEpoch: Int?
    var balanceUsdMicros: Double?

    func toBridgeDictionary() -> [String: Any] {
        var dict: [String: Any] = [
            "accountId": accountId,
            "email": email,
            "label": label,
            "origin": origin,
            "accessToken": accessToken
        ]
        if let refreshToken, !refreshToken.isEmpty { dict["refreshToken"] = refreshToken }
        if let expiresAtMs { dict["expiresAtMs"] = expiresAtMs }
        if let mirrorKeyBase64Url, !mirrorKeyBase64Url.isEmpty {
            dict["mirrorKeyBase64Url"] = mirrorKeyBase64Url
        }
        if let clientSyncSecretBase64Url, !clientSyncSecretBase64Url.isEmpty {
            dict["clientSyncSecretBase64Url"] = clientSyncSecretBase64Url
        }
        if let keyEpoch { dict["keyEpoch"] = keyEpoch }
        if let balanceUsdMicros { dict["balanceUsdMicros"] = balanceUsdMicros }
        return dict
    }

    static func fromBridgeDictionary(_ raw: [String: Any]) -> StoredCloudVault? {
        guard let accountId = (raw["accountId"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
              !accountId.isEmpty,
              let accessToken = (raw["accessToken"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
              !accessToken.isEmpty
        else {
            return nil
        }
        let email = (raw["email"] as? String) ?? ""
        let label = (raw["label"] as? String) ?? email
        let origin = (raw["origin"] as? String) ?? "https://openagents.com"
        return StoredCloudVault(
            accountId: accountId,
            email: email,
            label: label,
            origin: origin,
            accessToken: accessToken,
            refreshToken: raw["refreshToken"] as? String,
            expiresAtMs: (raw["expiresAtMs"] as? NSNumber)?.doubleValue,
            mirrorKeyBase64Url: raw["mirrorKeyBase64Url"] as? String,
            clientSyncSecretBase64Url: raw["clientSyncSecretBase64Url"] as? String,
            keyEpoch: (raw["keyEpoch"] as? NSNumber)?.intValue,
            balanceUsdMicros: (raw["balanceUsdMicros"] as? NSNumber)?.doubleValue
        )
    }
}

/// Hardware-backed shared Keychain store (`AfterFirstUnlockThisDeviceOnly`,
/// `kSecAttrAccessGroup = <TeamPrefix>com.openagents.psioniccode`) holding Mode-1 paired
/// host credentials (`pss1.*` 400-day HMAC tokens), E2EE P-256 push keys, and Mode-2 Cloud
/// vault credentials across `PsionicMobile` and app extensions (`NotificationExtension`,
/// `ShareExtension`, `LiveActivityExtension`), with automatic lossless migration from legacy
/// ungrouped Keychain items.
final class KeychainHostVault {
    static let shared = KeychainHostVault()
    static let appGroupIdentifier = "group.com.openagents.psioniccode"
    private static let baseKeychainGroupSuffix = "com.openagents.psioniccode"
    private static let defaultTeamPrefix = "HQWSG26L43."

    private let service = "com.openagents.psioniccode.hosts.v1"
    private let hostsAccount = "paired_hosts_catalog"
    private let pushAccount = "device_push_preferences_v2"
    private let cloudAccount = "mode2_cloud_vault"
    private let clientSyncSecretAccount = "mode2_client_sync_secret_v1"
    private let pendingSharesAccount = "pending_shares_queue_v1"
    static let maxKeychainShareBytes = 4 * 1024 * 1024
    static let maxKeychainShareCount = 16
    private let lock = NSLock()

    let sharedAccessGroup: String

    #if targetEnvironment(simulator)
    /// Used ONLY in unsigned (`CODE_SIGNING_ALLOWED=NO`) Simulator builds where `securityd`
    /// returns `errSecMissingEntitlement (-34018)` so `PsionicMobile.app` and `NotificationExtension.appex`
    /// share state during `xcrun simctl push`. Signed iOS/TestFlight builds ALWAYS use hardware Keychain.
    private var simulatorMemoryHosts: [StoredPairedHost]?
    private var simulatorMemoryPush: StoredPushPreferences?
    private var simulatorMemoryCloud: StoredCloudVault?
    private var simulatorMemoryClientSyncSecret: Data?
    private var simulatorMemoryPendingSharesData: Data?
    #endif

    init(explicitAccessGroup: String? = nil) {
        if let explicitAccessGroup, !explicitAccessGroup.isEmpty {
            self.sharedAccessGroup = explicitAccessGroup
        } else {
            let rawPrefix = (Bundle.main.object(forInfoDictionaryKey: "AppIdentifierPrefix") as? String)?
                .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let resolvedPrefix = rawPrefix.isEmpty || rawPrefix.contains("$(")
                ? Self.defaultTeamPrefix
                : (rawPrefix.hasSuffix(".") ? rawPrefix : "\(rawPrefix).")
            self.sharedAccessGroup = "\(resolvedPrefix)\(Self.baseKeychainGroupSuffix)"
        }
    }

    func loadHosts() -> [StoredPairedHost] {
        lock.lock()
        defer { lock.unlock() }
        return readHostsLocked()
    }

    func getHost(id: String) -> StoredPairedHost? {
        lock.lock()
        defer { lock.unlock() }
        return readHostsLocked().first(where: { $0.hostId == id })
    }

    func upsertHost(_ record: StoredPairedHost) {
        lock.lock()
        defer { lock.unlock() }
        var list = readHostsLocked()
        if let idx = list.firstIndex(where: { $0.hostId == record.hostId }) {
            list[idx] = record
        } else {
            list.insert(record, at: 0)
        }
        writeHostsLocked(list)
    }

    func removeHost(id: String) {
        lock.lock()
        defer { lock.unlock() }
        let filtered = readHostsLocked().filter { $0.hostId != id }
        writeHostsLocked(filtered)
    }

    func clearAll() {
        lock.lock()
        defer { lock.unlock() }
        writeHostsLocked([])
        deleteAccountLocked(account: pushAccount)
        deleteAccountLocked(account: cloudAccount)
        deleteAccountLocked(account: clientSyncSecretAccount)
        deleteAccountLocked(account: pendingSharesAccount)
        #if targetEnvironment(simulator)
        simulatorMemoryPush = nil
        simulatorMemoryCloud = nil
        simulatorMemoryClientSyncSecret = nil
        simulatorMemoryPendingSharesData = nil
        removeSimulatorFallbackFile(name: "push.json")
        removeSimulatorFallbackFile(name: "hosts.json")
        removeSimulatorFallbackFile(name: "cloud.json")
        removeSimulatorFallbackFile(name: "syncsecret.bin")
        removeSimulatorFallbackFile(name: "pending_shares.json")
        #endif
    }

    func loadCloudVault() -> StoredCloudVault? {
        lock.lock()
        defer { lock.unlock() }
        let result = copyKeychainDataWithMigrationLocked(account: cloudAccount)
        switch result {
        case let .found(data):
            return try? JSONDecoder().decode(StoredCloudVault.self, from: data)
        case .notFound:
            return nil
        case .missingEntitlement:
            #if targetEnvironment(simulator)
            if let fileData = readSimulatorFallbackFile(name: "cloud.json"),
               let decoded = try? JSONDecoder().decode(StoredCloudVault.self, from: fileData)
            {
                simulatorMemoryCloud = decoded
                return decoded
            }
            return simulatorMemoryCloud
            #else
            return nil
            #endif
        }
    }

    func saveCloudVault(_ record: StoredCloudVault) {
        lock.lock()
        defer { lock.unlock() }
        guard let data = try? JSONEncoder().encode(record) else { return }
        let (groupedStatus, effectiveStatus) = upsertKeychainDataLocked(account: cloudAccount, data: data)
        #if targetEnvironment(simulator)
        if groupedStatus != errSecSuccess {
            simulatorMemoryCloud = record
            writeSimulatorFallbackFile(name: "cloud.json", data: data)
        } else {
            simulatorMemoryCloud = nil
            removeSimulatorFallbackFile(name: "cloud.json")
        }
        _ = effectiveStatus
        #else
        _ = groupedStatus
        _ = effectiveStatus
        #endif
    }

    func clearCloudVault() {
        lock.lock()
        defer { lock.unlock() }
        deleteAccountLocked(account: cloudAccount)
        #if targetEnvironment(simulator)
        simulatorMemoryCloud = nil
        removeSimulatorFallbackFile(name: "cloud.json")
        #endif
    }

    /// Returns a 32-byte (256-bit) cryptographically random client-only secret stored in
    /// hardware Keychain (`HQWSG26L43.com.openagents.psioniccode`) — NEVER transmitted to the
    /// server and NEVER derived from `accountId`. Supports importing an explicit 32-byte secret
    /// paired across the user's devices via recovery code or QR.
    func getOrCreateClientSyncSecret(importedSecret: Data? = nil) -> Data {
        lock.lock()
        defer { lock.unlock() }
        if let importedSecret, importedSecret.count == 32 {
            let (groupedStatus, _) = upsertKeychainDataLocked(account: clientSyncSecretAccount, data: importedSecret)
            #if targetEnvironment(simulator)
            if groupedStatus != errSecSuccess {
                simulatorMemoryClientSyncSecret = importedSecret
                writeSimulatorFallbackFile(name: "syncsecret.bin", data: importedSecret)
            } else {
                simulatorMemoryClientSyncSecret = nil
                removeSimulatorFallbackFile(name: "syncsecret.bin")
            }
            #else
            _ = groupedStatus
            #endif
            return importedSecret
        }

        let existing = copyKeychainDataWithMigrationLocked(account: clientSyncSecretAccount)
        switch existing {
        case let .found(data) where data.count == 32:
            return data
        case .missingEntitlement:
            #if targetEnvironment(simulator)
            if let fileData = readSimulatorFallbackFile(name: "syncsecret.bin"), fileData.count == 32 {
                simulatorMemoryClientSyncSecret = fileData
                return fileData
            }
            if let mem = simulatorMemoryClientSyncSecret, mem.count == 32 {
                return mem
            }
            #endif
        default:
            break
        }

        var fresh = [UInt8](repeating: 0, count: 32)
        _ = SecRandomCopyBytes(kSecRandomDefault, fresh.count, &fresh)
        let generated = Data(fresh)
        let (groupedStatus, _) = upsertKeychainDataLocked(account: clientSyncSecretAccount, data: generated)
        #if targetEnvironment(simulator)
        if groupedStatus != errSecSuccess {
            simulatorMemoryClientSyncSecret = generated
            writeSimulatorFallbackFile(name: "syncsecret.bin", data: generated)
        } else {
            simulatorMemoryClientSyncSecret = nil
            removeSimulatorFallbackFile(name: "syncsecret.bin")
        }
        #else
        _ = groupedStatus
        #endif
        return generated
    }

    // MARK: - Shared Keychain PendingShare Raw Queue (Target-agnostic across App, ShareExtension & NotificationExtension)

    func mutatePendingSharesRawData(_ transform: (Data?) -> Data?) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        let existing = readPendingSharesRawDataLocked()
        guard let nextData = transform(existing) else {
            deleteAccountLocked(account: pendingSharesAccount)
            #if targetEnvironment(simulator)
            simulatorMemoryPendingSharesData = nil
            removeSimulatorFallbackFile(name: "pending_shares.json")
            #endif
            return true
        }
        guard nextData.count <= Self.maxKeychainShareBytes else {
            return false
        }
        let (groupedStatus, effectiveStatus) = upsertKeychainDataLocked(
            account: pendingSharesAccount,
            data: nextData
        )
        #if targetEnvironment(simulator)
        if groupedStatus != errSecSuccess {
            simulatorMemoryPendingSharesData = nextData
            writeSimulatorFallbackFile(name: "pending_shares.json", data: nextData)
            return true
        }
        simulatorMemoryPendingSharesData = nil
        removeSimulatorFallbackFile(name: "pending_shares.json")
        return effectiveStatus == errSecSuccess
        #else
        return effectiveStatus == errSecSuccess
        #endif
    }

    func drainPendingSharesRawData() -> Data? {
        lock.lock()
        defer { lock.unlock() }
        let existing = readPendingSharesRawDataLocked()
        deleteAccountLocked(account: pendingSharesAccount)
        #if targetEnvironment(simulator)
        simulatorMemoryPendingSharesData = nil
        removeSimulatorFallbackFile(name: "pending_shares.json")
        #endif
        return existing
    }

    private func readPendingSharesRawDataLocked() -> Data? {
        let result = copyKeychainDataWithMigrationLocked(account: pendingSharesAccount)
        switch result {
        case let .found(data):
            return data
        case .notFound:
            return nil
        case .missingEntitlement:
            #if targetEnvironment(simulator)
            if let fileData = readSimulatorFallbackFile(name: "pending_shares.json") {
                simulatorMemoryPendingSharesData = fileData
                return fileData
            }
            return simulatorMemoryPendingSharesData
            #else
            return nil
            #endif
        }
    }

    // MARK: - Device E2EE Push Keypair & Mode-1 Opt-In Preferences

    func getOrCreatePushKeyPair() -> PushKeyPairRecord {
        lock.lock()
        defer { lock.unlock() }
        if let existing = readPushPrefsLocked() {
            return existing.keyPair
        }
        let generated = PushE2eeCrypto.generateKeyPair()
        writePushPrefsLocked(StoredPushPreferences(
            keyPair: generated,
            optInRelayOrigin: nil,
            sealedNotifyUrl: nil
        ))
        return generated
    }

    func setExplicitPushKeyPair(_ keyPair: PushKeyPairRecord) {
        lock.lock()
        defer { lock.unlock() }
        var cur = readPushPrefsLocked() ?? StoredPushPreferences(
            keyPair: keyPair,
            optInRelayOrigin: nil,
            sealedNotifyUrl: nil
        )
        cur.keyPair = keyPair
        writePushPrefsLocked(cur)
    }

    func getPushOptInRelayOrigin() -> String? {
        lock.lock()
        defer { lock.unlock() }
        return readPushPrefsLocked()?.optInRelayOrigin
    }

    func setPushOptInRelayOrigin(_ origin: String?) {
        lock.lock()
        defer { lock.unlock() }
        let clean = origin?.trimmingCharacters(in: .whitespacesAndNewlines)
        var cur = readPushPrefsLocked() ?? StoredPushPreferences(
            keyPair: PushE2eeCrypto.generateKeyPair(),
            optInRelayOrigin: nil,
            sealedNotifyUrl: nil
        )
        cur.optInRelayOrigin = (clean?.isEmpty == false) ? clean : nil
        if cur.optInRelayOrigin == nil {
            cur.sealedNotifyUrl = nil
        }
        writePushPrefsLocked(cur)
    }

    func getSealedPushNotifyUrl() -> String? {
        lock.lock()
        defer { lock.unlock() }
        return readPushPrefsLocked()?.sealedNotifyUrl
    }

    func setSealedPushNotifyUrl(_ notifyUrl: String?) {
        lock.lock()
        defer { lock.unlock() }
        let clean = notifyUrl?.trimmingCharacters(in: .whitespacesAndNewlines)
        var cur = readPushPrefsLocked() ?? StoredPushPreferences(
            keyPair: PushE2eeCrypto.generateKeyPair(),
            optInRelayOrigin: nil,
            sealedNotifyUrl: nil
        )
        cur.sealedNotifyUrl = (clean?.isEmpty == false) ? clean : nil
        writePushPrefsLocked(cur)
    }

    func getCachedPushDeviceToken() -> (tokenHex: String, env: String)? {
        lock.lock()
        defer { lock.unlock() }
        guard let prefs = readPushPrefsLocked(),
              let tokenHex = prefs.cachedApnsTokenHex?.trimmingCharacters(in: .whitespacesAndNewlines),
              !tokenHex.isEmpty
        else {
            return nil
        }
        let env = prefs.cachedApnsEnv?.trimmingCharacters(in: .whitespacesAndNewlines)
        return (tokenHex, (env?.isEmpty == false) ? env! : "sandbox")
    }

    func setCachedPushDeviceToken(tokenHex: String?, env: String?) {
        lock.lock()
        defer { lock.unlock() }
        let cleanToken = tokenHex?.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanEnv = env?.trimmingCharacters(in: .whitespacesAndNewlines)
        var cur = readPushPrefsLocked() ?? StoredPushPreferences(
            keyPair: PushE2eeCrypto.generateKeyPair(),
            optInRelayOrigin: nil,
            sealedNotifyUrl: nil
        )
        cur.cachedApnsTokenHex = (cleanToken?.isEmpty == false) ? cleanToken : nil
        cur.cachedApnsEnv = (cleanEnv?.isEmpty == false) ? cleanEnv : nil
        writePushPrefsLocked(cur)
    }

    // MARK: - Grouped Keychain Read/Write + Legacy Ungrouped Migration

    private func readHostsLocked() -> [StoredPairedHost] {
        let result = copyKeychainDataWithMigrationLocked(account: hostsAccount)
        switch result {
        case let .found(data):
            if let decoded = try? JSONDecoder().decode([StoredPairedHost].self, from: data) {
                return decoded
            }
            return []
        case .notFound:
            return []
        case .missingEntitlement:
            #if targetEnvironment(simulator)
            if let fileData = readSimulatorFallbackFile(name: "hosts.json"),
               let decoded = try? JSONDecoder().decode([StoredPairedHost].self, from: fileData)
            {
                simulatorMemoryHosts = decoded
                return decoded
            }
            return simulatorMemoryHosts ?? []
            #else
            return []
            #endif
        }
    }

    private func writeHostsLocked(_ hosts: [StoredPairedHost]) {
        guard let data = try? JSONEncoder().encode(hosts) else { return }
        let (groupedStatus, effectiveStatus) = upsertKeychainDataLocked(account: hostsAccount, data: data)
        #if targetEnvironment(simulator)
        if groupedStatus != errSecSuccess {
            simulatorMemoryHosts = hosts
            writeSimulatorFallbackFile(name: "hosts.json", data: data)
        } else {
            simulatorMemoryHosts = nil
            removeSimulatorFallbackFile(name: "hosts.json")
        }
        _ = effectiveStatus
        #else
        _ = groupedStatus
        _ = effectiveStatus
        #endif
    }

    private func readPushPrefsLocked() -> StoredPushPreferences? {
        let result = copyKeychainDataWithMigrationLocked(account: pushAccount)
        switch result {
        case let .found(data):
            return try? JSONDecoder().decode(StoredPushPreferences.self, from: data)
        case .notFound:
            return nil
        case .missingEntitlement:
            #if targetEnvironment(simulator)
            if let fileData = readSimulatorFallbackFile(name: "push.json"),
               let decoded = try? JSONDecoder().decode(StoredPushPreferences.self, from: fileData)
            {
                simulatorMemoryPush = decoded
                return decoded
            }
            return simulatorMemoryPush
            #else
            return nil
            #endif
        }
    }

    private func writePushPrefsLocked(_ prefs: StoredPushPreferences) {
        guard let data = try? JSONEncoder().encode(prefs) else { return }
        let (groupedStatus, effectiveStatus) = upsertKeychainDataLocked(account: pushAccount, data: data)
        #if targetEnvironment(simulator)
        if groupedStatus != errSecSuccess {
            simulatorMemoryPush = prefs
            writeSimulatorFallbackFile(name: "push.json", data: data)
        } else {
            simulatorMemoryPush = nil
            removeSimulatorFallbackFile(name: "push.json")
        }
        _ = effectiveStatus
        #else
        _ = groupedStatus
        _ = effectiveStatus
        #endif
    }

    private enum KeychainLookupResult {
        case found(Data)
        case notFound
        case missingEntitlement
    }

    private func copyKeychainDataWithMigrationLocked(account: String) -> KeychainLookupResult {
        let groupedQuery: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrAccessGroup as String: sharedAccessGroup,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var groupedItem: CFTypeRef?
        let groupedStatus = SecItemCopyMatching(groupedQuery as CFDictionary, &groupedItem)
        if groupedStatus == errSecSuccess, let data = groupedItem as? Data {
            return .found(data)
        }

        // Legacy ungrouped Keychain fallback & automatic one-way migration into `sharedAccessGroup`
        let ungroupedQuery: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var ungroupedItem: CFTypeRef?
        let ungroupedStatus = SecItemCopyMatching(ungroupedQuery as CFDictionary, &ungroupedItem)
        if ungroupedStatus == errSecSuccess, let legacyData = ungroupedItem as? Data {
            let migratedStatus = upsertGroupedKeychainItemOnly(account: account, data: legacyData)
            if migratedStatus == errSecSuccess {
                let deleteLegacy: [String: Any] = [
                    kSecClass as String: kSecClassGenericPassword,
                    kSecAttrService as String: service,
                    kSecAttrAccount as String: account
                ]
                // Note: only delete legacy ungrouped item if grouped item carries a distinct access group;
                // delete query without kSecAttrAccessGroup could match grouped if not careful, so re-verify grouped read first.
                var checkItem: CFTypeRef?
                if SecItemCopyMatching(groupedQuery as CFDictionary, &checkItem) == errSecSuccess {
                    _ = deleteLegacy
                }
            }
            return .found(legacyData)
        }

        if groupedStatus == errSecMissingEntitlement || ungroupedStatus == errSecMissingEntitlement {
            return .missingEntitlement
        }
        return .notFound
    }

    private func upsertGroupedKeychainItemOnly(account: String, data: Data) -> OSStatus {
        let baseQuery: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrAccessGroup as String: sharedAccessGroup
        ]
        let attributes: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        ]
        let updateStatus = SecItemUpdate(baseQuery as CFDictionary, attributes as CFDictionary)
        if updateStatus == errSecItemNotFound {
            var addQuery = baseQuery
            for (k, v) in attributes {
                addQuery[k] = v
            }
            return SecItemAdd(addQuery as CFDictionary, nil)
        }
        return updateStatus
    }

    private func upsertKeychainDataLocked(account: String, data: Data) -> (OSStatus, OSStatus) {
        let groupedStatus = upsertGroupedKeychainItemOnly(account: account, data: data)
        if groupedStatus == errSecSuccess {
            return (groupedStatus, groupedStatus)
        }
        // Fallback if signed with default app-prefix-only entitlement in local ad-hoc dev builds
        let ungroupedBase: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
        let attrs: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        ]
        let upd = SecItemUpdate(ungroupedBase as CFDictionary, attrs as CFDictionary)
        if upd == errSecItemNotFound {
            var add = ungroupedBase
            for (k, v) in attrs {
                add[k] = v
            }
            return (groupedStatus, SecItemAdd(add as CFDictionary, nil))
        }
        return (groupedStatus, upd)
    }

    private func deleteAccountLocked(account: String) {
        let grouped: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrAccessGroup as String: sharedAccessGroup
        ]
        SecItemDelete(grouped as CFDictionary)
        let ungrouped: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
        SecItemDelete(ungrouped as CFDictionary)
    }

    #if targetEnvironment(simulator)
    private func simulatorSharedDirectory() -> URL {
        if let groupUrl = FileManager.default.containerURL(
            forSecurityApplicationGroupIdentifier: Self.appGroupIdentifier
        ) {
            return groupUrl.appendingPathComponent("UnsignedSimVault", isDirectory: true)
        }
        return URL(fileURLWithPath: "/tmp/psionic-sim-vault-\(getuid())", isDirectory: true)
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
