// Firm reason: 6 (Zero-spinner cold-start Application Support JSON sync cache keyed by accountId, strictly isolated from Spark Wallet Keychain custody).
import CryptoKit
import Foundation

struct LocalSyncSnapshot: Codable, Equatable, Sendable {
    static let currentVersion = 1

    var version: Int = currentVersion
    var accountId: String
    var savedAtMs: Int64
    var activeConversationID: String?
    var conversations: [MobileCloudConversation]
    var activeItems: [CloudTranscriptItem]
    var projects: [CloudProject]
    var environments: [CloudEnvironment]
    var sandboxEnvironments: [CloudSandboxEnvironment]
    var usageSnapshot: CloudUsageSnapshot
    var referralStats: CloudReferralStats?

    init(
        version: Int = currentVersion,
        accountId: String,
        savedAtMs: Int64 = Int64(Date().timeIntervalSince1970 * 1000),
        activeConversationID: String? = nil,
        conversations: [MobileCloudConversation] = [],
        activeItems: [CloudTranscriptItem] = [],
        projects: [CloudProject] = [],
        environments: [CloudEnvironment] = [],
        sandboxEnvironments: [CloudSandboxEnvironment] = [],
        usageSnapshot: CloudUsageSnapshot = CloudUsageSnapshot(),
        referralStats: CloudReferralStats? = nil
    ) {
        self.version = version
        self.accountId = accountId
        self.savedAtMs = savedAtMs
        self.activeConversationID = activeConversationID
        self.conversations = conversations
        self.activeItems = activeItems
        self.projects = projects
        self.environments = environments
        self.sandboxEnvironments = sandboxEnvironments
        self.usageSnapshot = usageSnapshot
        self.referralStats = referralStats
    }
}

/// Persists non-secret synced cloud state (conversations, active transcript items, projects,
/// environments, and credit/referral projections) under `Application Support/OpenAgentsSyncCache/`
/// keyed by `accountId` so iOS renders cold immediately without a load spinner while Convex reconnects.
///
/// Security boundary: this cache intentionally NEVER imports `Security`, NEVER touches the Spark
/// Wallet Keychain (`com.openagents.app.spark`), and NEVER reads or removes anything outside
/// `OpenAgentsSyncCache/`.
final class LocalSyncCache: @unchecked Sendable {
    static let shared = LocalSyncCache()
    static let directoryName = "OpenAgentsSyncCache"
    private static let snapshotFileName = "sync-snapshot-v1.json"

    static let maxCachedConversations = 100
    static let maxCachedActiveItems = 256
    static let maxCachedBackgroundItems = 24
    static let maxCachedTurnsPerConversation = 40

    let baseDirectory: URL
    private let fileManager: FileManager
    private let lock = NSLock()

    init(baseDirectory: URL? = nil, fileManager: FileManager = .default) {
        self.fileManager = fileManager
        if let baseDirectory {
            self.baseDirectory = baseDirectory
        } else {
            let appSupport = fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
                ?? fileManager.temporaryDirectory
            self.baseDirectory = appSupport.appendingPathComponent(Self.directoryName, isDirectory: true)
        }
    }

    /// Maps an `accountId` into a single-segment, path-traversal-proof directory key.
    static func sanitizedAccountKey(_ accountId: String) -> String {
        let trimmed = accountId.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return "anonymous" }
        let safeCharset = trimmed.unicodeScalars.allSatisfy { scalar in
            (scalar.value >= 48 && scalar.value <= 57) // 0-9
                || (scalar.value >= 65 && scalar.value <= 90) // A-Z
                || (scalar.value >= 97 && scalar.value <= 122) // a-z
                || scalar == "_" || scalar == "-"
        }
        if safeCharset && trimmed.count <= 96 && trimmed != "." && trimmed != ".." {
            return trimmed
        }
        let digest = SHA256.hash(data: Data(trimmed.utf8))
        return "acct_" + digest.prefix(16).map { String(format: "%02x", $0) }.joined()
    }

    func accountDirectory(for accountId: String) -> URL {
        baseDirectory.appendingPathComponent(Self.sanitizedAccountKey(accountId), isDirectory: true)
    }

    func snapshotURL(for accountId: String) -> URL {
        accountDirectory(for: accountId).appendingPathComponent(Self.snapshotFileName, isDirectory: false)
    }

    /// Synchronous cold-start read designed to complete in a few milliseconds (<100ms budget).
    func load(accountId: String) -> LocalSyncSnapshot? {
        let cleanID = accountId.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanID.isEmpty else { return nil }
        lock.lock()
        defer { lock.unlock() }

        let url = snapshotURL(for: cleanID)
        guard fileManager.fileExists(atPath: url.path),
              let data = try? Data(contentsOf: url),
              !data.isEmpty,
              let snapshot = try? JSONDecoder().decode(LocalSyncSnapshot.self, from: data),
              snapshot.version == LocalSyncSnapshot.currentVersion,
              snapshot.accountId == cleanID else {
            return nil
        }
        return snapshot
    }

    /// Atomically persists a bounded snapshot for `snapshot.accountId`.
    @discardableResult
    func save(_ snapshot: LocalSyncSnapshot) -> Bool {
        let cleanID = snapshot.accountId.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanID.isEmpty else { return false }
        let bounded = Self.boundedSnapshot(snapshot, accountId: cleanID)

        lock.lock()
        defer { lock.unlock() }

        do {
            let dir = accountDirectory(for: cleanID)
            try fileManager.createDirectory(at: dir, withIntermediateDirectories: true)
            excludeFromBackup(baseDirectory)
            excludeFromBackup(dir)

            let encoder = JSONEncoder()
            let data = try encoder.encode(bounded)
            let url = snapshotURL(for: cleanID)
            try data.write(to: url, options: [.atomic])
            excludeFromBackup(url)
            return true
        } catch {
            return false
        }
    }

    /// Removes cached sync data for one account without touching any other account or Spark Wallet storage.
    func wipe(accountId: String) {
        let cleanID = accountId.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanID.isEmpty else { return }
        lock.lock()
        defer { lock.unlock() }

        let dir = accountDirectory(for: cleanID)
        guard fileManager.fileExists(atPath: dir.path) else { return }
        try? fileManager.removeItem(at: dir)
    }

    /// Removes all cached account directories inside `OpenAgentsSyncCache/` on sign-out.
    /// Strictly never touches parent directories or Spark Wallet Keychain/storage.
    func wipeAll() {
        lock.lock()
        defer { lock.unlock() }

        guard fileManager.fileExists(atPath: baseDirectory.path),
              let children = try? fileManager.contentsOfDirectory(
                  at: baseDirectory,
                  includingPropertiesForKeys: nil,
                  options: []
              ) else {
            return
        }
        for child in children {
            try? fileManager.removeItem(at: child)
        }
    }

    private func excludeFromBackup(_ url: URL) {
        var mutable = url
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? mutable.setResourceValues(values)
    }

    private static func boundedSnapshot(_ snapshot: LocalSyncSnapshot, accountId: String) -> LocalSyncSnapshot {
        let activeID = snapshot.activeConversationID
        let cappedConvs: [MobileCloudConversation] = snapshot.conversations
            .prefix(maxCachedConversations)
            .map { conv in
                var copy = conv
                let itemCap = (conv.id == activeID) ? maxCachedActiveItems : maxCachedBackgroundItems
                if copy.items.count > itemCap {
                    copy.items = Array(copy.items.suffix(itemCap))
                }
                if copy.turns.count > maxCachedTurnsPerConversation {
                    copy.turns = Array(copy.turns.suffix(maxCachedTurnsPerConversation))
                }
                return copy
            }
        let cappedActive = Array(snapshot.activeItems.suffix(maxCachedActiveItems))
        return LocalSyncSnapshot(
            version: LocalSyncSnapshot.currentVersion,
            accountId: accountId,
            savedAtMs: snapshot.savedAtMs > 0 ? snapshot.savedAtMs : Int64(Date().timeIntervalSince1970 * 1000),
            activeConversationID: activeID,
            conversations: cappedConvs,
            activeItems: cappedActive,
            projects: snapshot.projects,
            environments: snapshot.environments,
            sandboxEnvironments: snapshot.sandboxEnvironments,
            usageSnapshot: snapshot.usageSnapshot,
            referralStats: snapshot.referralStats
        )
    }
}
