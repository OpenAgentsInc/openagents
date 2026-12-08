// Firm reason: 6 (iOS Keychain custody wrapper for Spark wallet seed entropy; read/add-only with zero overwrite #14554).
import Foundation
import Security

/// Read/add-only Keychain custody for the Spark wallet seed (`com.openagents.app.spark`,
/// account `seed-v1`, this device only, non-synchronizable), holding 16 or 32 bytes of
/// BIP-39 entropy. Intentionally omits update and delete APIs so existing seeds can never
/// be overwritten.
enum OAWalletKeychain {
    enum Read: Equatable, Sendable {
        case found(Data)
        case notFound
        case unreadable
        case unavailable(OSStatus)
    }

    static let service = "com.openagents.app.spark"
    static let account = "seed-v1"

    static func addSeedIfMissing(_ entropy: Data) -> Bool {
        guard entropy.count == 16 || entropy.count == 32 else { return false }
        let item: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrSynchronizable as String: false,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            kSecValueData as String: entropy,
        ]
        return SecItemAdd(item as CFDictionary, nil) == errSecSuccess
    }

    static func readSeed() -> Read {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrSynchronizable as String: false,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        switch status {
        case errSecSuccess:
            guard let bytes = result as? Data else { return .unavailable(status) }
            return (bytes.count == 16 || bytes.count == 32) ? .found(bytes) : .unreadable
        case errSecItemNotFound:
            return .notFound
        default:
            return .unavailable(status)
        }
    }
}
