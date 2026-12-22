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
}

/// Hardware-backed Keychain store (`AfterFirstUnlockThisDeviceOnly`) holding Mode-1 paired
/// host credentials (`pss1.*` 400-day HMAC tokens) completely outside WebView `localStorage`.
final class KeychainHostVault {
    static let shared = KeychainHostVault()
    private let service = "com.openagents.psioniccode.hosts.v1"
    private let account = "paired_hosts_catalog"
    private let lock = NSLock()
    #if targetEnvironment(simulator)
    /// Used only in unsigned (`CODE_SIGNING_ALLOWED=NO`) Simulator runs where `securityd`
    /// returns `errSecMissingEntitlement (-34018)`; signed iOS/TestFlight builds always use Keychain.
    private var simulatorUnsignedFallback: [StoredPairedHost]?
    #endif

    private init() {}

    func loadHosts() -> [StoredPairedHost] {
        lock.lock()
        defer { lock.unlock() }
        return readLocked()
    }

    func getHost(id: String) -> StoredPairedHost? {
        lock.lock()
        defer { lock.unlock() }
        return readLocked().first(where: { $0.hostId == id })
    }

    func upsertHost(_ record: StoredPairedHost) {
        lock.lock()
        defer { lock.unlock() }
        var list = readLocked()
        if let idx = list.firstIndex(where: { $0.hostId == record.hostId }) {
            list[idx] = record
        } else {
            list.insert(record, at: 0)
        }
        writeLocked(list)
    }

    func removeHost(id: String) {
        lock.lock()
        defer { lock.unlock() }
        let filtered = readLocked().filter { $0.hostId != id }
        writeLocked(filtered)
    }

    func clearAll() {
        lock.lock()
        defer { lock.unlock() }
        writeLocked([])
    }

    private func readLocked() -> [StoredPairedHost] {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        #if targetEnvironment(simulator)
        if status == errSecMissingEntitlement, let fallback = simulatorUnsignedFallback {
            return fallback
        }
        #endif
        guard status == errSecSuccess,
              let data = item as? Data,
              let decoded = try? JSONDecoder().decode([StoredPairedHost].self, from: data)
        else {
            #if targetEnvironment(simulator)
            return simulatorUnsignedFallback ?? []
            #else
            return []
            #endif
        }
        return decoded
    }

    private func writeLocked(_ hosts: [StoredPairedHost]) {
        guard let data = try? JSONEncoder().encode(hosts) else { return }
        let baseQuery: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
        let attributes: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        ]
        let updateStatus = SecItemUpdate(baseQuery as CFDictionary, attributes as CFDictionary)
        var finalStatus = updateStatus
        if updateStatus == errSecItemNotFound {
            var addQuery = baseQuery
            for (k, v) in attributes {
                addQuery[k] = v
            }
            finalStatus = SecItemAdd(addQuery as CFDictionary, nil)
        }
        #if targetEnvironment(simulator)
        if finalStatus != errSecSuccess {
            simulatorUnsignedFallback = hosts
        } else {
            simulatorUnsignedFallback = nil
        }
        #endif
    }
}
