import CryptoKit
import Foundation

struct OtaStatusSnapshot: Equatable {
    let schema: String
    let bootSlot: String
    let embeddedGeneration: Int64
    let activeGeneration: Int64
    let stagedGeneration: Int64
    let stagedStrikes: Int64
    let quarantinedGenerations: [Int64]
    let runtimeFingerprint: String
    let feedUrl: String?
    let lastCheckedAt: String?
    let lastError: String?

    func toDictionary() -> [String: Any] {
        var out: [String: Any] = [
            "schema": schema,
            "bootSlot": bootSlot,
            "embeddedGeneration": embeddedGeneration,
            "activeGeneration": activeGeneration,
            "stagedGeneration": stagedGeneration,
            "stagedStrikes": stagedStrikes,
            "quarantinedGenerations": quarantinedGenerations,
            "runtimeFingerprint": runtimeFingerprint
        ]
        if let feedUrl, !feedUrl.isEmpty { out["feedUrl"] = feedUrl }
        if let lastCheckedAt, !lastCheckedAt.isEmpty { out["lastCheckedAt"] = lastCheckedAt }
        if let lastError, !lastError.isEmpty { out["lastError"] = lastError }
        return out
    }
}

struct OtaStageOutcome {
    let updated: Bool
    let stagedGeneration: Int64
    let downloadedBlobs: Int
    let reusedCachedBlobs: Int
    let downloadedBytes: Int64
    let status: OtaStatusSnapshot

    func toDictionary() -> [String: Any] {
        [
            "updated": updated,
            "stagedGeneration": stagedGeneration,
            "downloadedBlobs": downloadedBlobs,
            "reusedCachedBlobs": reusedCachedBlobs,
            "downloadedBytes": downloadedBytes,
            "status": status.toDictionary()
        ]
    }
}

struct OtaApplyOutcome {
    let applied: Bool
    let activeGeneration: Int64
    let deferredReason: String?
    let status: OtaStatusSnapshot

    func toDictionary() -> [String: Any] {
        var out: [String: Any] = [
            "applied": applied,
            "activeGeneration": activeGeneration,
            "status": status.toDictionary()
        ]
        if let deferredReason { out["deferredReason"] = deferredReason }
        return out
    }
}

private struct PersistedOtaState: Codable {
    var runtimeFingerprint: String? = nil
    var activeGeneration: Int64 = 0
    var stagedGeneration: Int64 = 0
    var stagedStrikes: Int64 = 0
    var inFlightBootGeneration: Int64 = 0
    var quarantinedGenerations: [Int64] = []
    var feedUrl: String? = nil
    var lastCheckedAt: String? = nil
    var lastError: String? = nil
}

private struct EmbeddedManifestFile: Decodable {
    let bytes: Int64
    let sha256: String
}

private struct EmbeddedBundleManifest: Decodable {
    let embeddedGeneration: Int64?
    let runtimeFingerprint: String?
    let files: [String: EmbeddedManifestFile]?
}

private struct Pmu1ManifestFileEntry: Decodable {
    let sha256: String
    let bytes: Int64
    let zstdSha256: String
    let zstdBytes: Int64
}

private struct Pmu1WireManifest: Decodable {
    let schema: String
    let format: String
    let generation: Int64
    let runtimeFingerprint: String
    let totalBytes: Int64
    let ed25519Signature: String
    let files: [String: Pmu1ManifestFileEntry]
}

enum OtaSupervisorError: LocalizedError {
    case missingFeedUrl
    case invalidFeedUrl
    case httpError(Int, String)
    case malformedManifest(String)
    case rejectedByAuthorityPolicy(String)
    case casIntegrityMismatch(String)
    case zstdDecompressFailed(String)

    var errorDescription: String? {
        switch self {
        case .missingFeedUrl:
            return "Missing PMU1 OTA feed URL"
        case .invalidFeedUrl:
            return "Invalid PMU1 OTA feed URL"
        case let .httpError(code, path):
            return "OTA HTTP \(code) fetching \(path)"
        case let .malformedManifest(detail):
            return "Malformed PMU1 manifest: \(detail)"
        case let .rejectedByAuthorityPolicy(detail):
            return "PMU1 manifest rejected by #authority Coax policy: \(detail)"
        case let .casIntegrityMismatch(detail):
            return "PMU1 CAS blob SHA-256 or byte-length mismatch: \(detail)"
        case let .zstdDecompressFailed(detail):
            return "PMU1 zstd frame decompression failed: \(detail)"
        }
    }
}

/// Native iOS PMU1 (`oa.psionic.mobile.pmu1.v1`) content-addressed `zstd` WebUI OTA supervisor
/// (`#15041`), enforcing `#authority` Coax Ed25519 signature verification, `runtimeFingerprint`
/// equality, `<sha256>.zst` CAS delta deduplication, a `30 s` `boot.markInteractive` watchdog,
/// and automatic 2-strike rollback quarantine.
final class OtaSupervisor: @unchecked Sendable {
    static var pmu1SchemaLiteral: String { String(cString: pmc_bridge_pmu_schema_id()) }
    static let defaultProductionFeedUrl = "https://releases.openagents.com/psionic-mobile/ota"
    static let defaultChannel = "prod"
    static let defaultWatchdogMs: Int = 30_000
    private static let maxBlobBytes: Int = 32 * 1024 * 1024

    static var defaultEnforceHttps: Bool {
        #if DEBUG || targetEnvironment(simulator)
        return false
        #else
        return true
        #endif
    }

    private let lock = NSLock()
    private let embeddedWebRoot: URL
    private let storageRoot: URL
    private let slotsDir: URL
    private let casDir: URL
    private let stateFile: URL
    private let urlSession: URLSession
    private let watchdogMs: Int
    private let overrideTestPubkey32: Data?
    private let enforceHttps: Bool

    let channel: String
    let embeddedGeneration: Int64
    let runtimeFingerprint: String
    private let embeddedShaToRelPath: [String: String]

    private var state: PersistedOtaState
    private var currentSlotKind: String = "embedded"
    private var currentServingGen: Int64 = 0
    private var currentServingRoot: URL
    private var watchdogWorkItem: DispatchWorkItem?
    private var checkInFlight: Bool = false

    var onReloadFallbackRequired: (@Sendable (URL) -> Void)?
    var onBootInteractiveConfirmed: (@Sendable () -> Void)?

    init(
        embeddedWebRoot: URL,
        storageRoot: URL? = nil,
        urlSession: URLSession = .shared,
        watchdogMsOverride: Int? = nil,
        testPubkey32Override: Data? = nil,
        channelOverride: String? = nil,
        defaultFeedUrl: String? = OtaSupervisor.defaultProductionFeedUrl,
        enforceHttpsOverride: Bool? = nil
    ) {
        let stdEmbedded = embeddedWebRoot.standardizedFileURL
        self.embeddedWebRoot = stdEmbedded
        self.currentServingRoot = stdEmbedded
        self.urlSession = urlSession

        let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? URL(fileURLWithPath: NSTemporaryDirectory(), isDirectory: true)
        let resolvedStorage = (storageRoot ?? appSupport.appendingPathComponent("PsionicOTA", isDirectory: true))
            .standardizedFileURL
        self.storageRoot = resolvedStorage
        self.slotsDir = resolvedStorage.appendingPathComponent("slots", isDirectory: true)
        self.casDir = resolvedStorage.appendingPathComponent("cas", isDirectory: true)
        self.stateFile = resolvedStorage.appendingPathComponent("state.json")

        try? FileManager.default.createDirectory(at: slotsDir, withIntermediateDirectories: true)
        try? FileManager.default.createDirectory(at: casDir, withIntermediateDirectories: true)

        if ProcessInfo.processInfo.environment["PSIONIC_CLEAR_OTA_ON_BOOT"] == "1" {
            try? FileManager.default.removeItem(at: resolvedStorage)
            try? FileManager.default.createDirectory(at: slotsDir, withIntermediateDirectories: true)
            try? FileManager.default.createDirectory(at: casDir, withIntermediateDirectories: true)
        }

        // Read embedded manifest.json stamped by finalize-bundle.mjs
        let manifestUrl = stdEmbedded.appendingPathComponent("manifest.json")
        var embGen: Int64 = 1
        var embFp = String(repeating: "0", count: 64)
        var embMap: [String: String] = [:]
        if let rawData = try? Data(contentsOf: manifestUrl),
           let parsed = try? JSONDecoder().decode(EmbeddedBundleManifest.self, from: rawData)
        {
            if let g = parsed.embeddedGeneration, g >= 0 { embGen = g }
            if let fp = parsed.runtimeFingerprint, fp.count == 64 { embFp = fp }
            if let files = parsed.files {
                for (rel, meta) in files {
                    embMap[meta.sha256.lowercased()] = rel
                }
            }
        }
        self.embeddedGeneration = embGen
        self.runtimeFingerprint = embFp
        self.embeddedShaToRelPath = embMap

        var resolvedWatchdog = watchdogMsOverride ?? Self.defaultWatchdogMs
        var resolvedTestKey = testPubkey32Override
        #if DEBUG || targetEnvironment(simulator)
        let env = ProcessInfo.processInfo.environment
        if watchdogMsOverride == nil,
           let rawMs = env["PSIONIC_OTA_WATCHDOG_MS"],
           let parsedMs = Int(rawMs),
           parsedMs >= 50
        {
            resolvedWatchdog = parsedMs
        }
        if resolvedTestKey == nil,
           let hexKey = env["PSIONIC_OTA_TEST_PUBKEY_HEX"],
           let keyBytes = Self.decodeHex(hexKey),
           keyBytes.count == 32
        {
            resolvedTestKey = keyBytes
        }
        #endif
        self.watchdogMs = resolvedWatchdog
        self.overrideTestPubkey32 = resolvedTestKey
        let resolvedEnforceHttps = enforceHttpsOverride ?? Self.defaultEnforceHttps
        self.enforceHttps = resolvedEnforceHttps

        let rawChannel: String = {
            if let explicit = channelOverride?.trimmingCharacters(in: .whitespacesAndNewlines),
               !explicit.isEmpty
            {
                return explicit
            }
            #if DEBUG || targetEnvironment(simulator)
            if let envCh = ProcessInfo.processInfo.environment["PSIONIC_OTA_CHANNEL"]?
                .trimmingCharacters(in: .whitespacesAndNewlines),
               !envCh.isEmpty
            {
                return envCh
            }
            #endif
            if let plistCh = Bundle.main.infoDictionary?["PSIONIC_OTA_CHANNEL"] as? String {
                let trimmed = plistCh.trimmingCharacters(in: .whitespacesAndNewlines)
                if !trimmed.isEmpty { return trimmed }
            }
            return Self.defaultChannel
        }()
        self.channel = Self.sanitizeChannel(rawChannel)

        if let data = try? Data(contentsOf: stateFile),
           let decoded = try? JSONDecoder().decode(PersistedOtaState.self, from: data)
        {
            if let persistedFp = decoded.runtimeFingerprint, persistedFp == embFp {
                self.state = decoded
            } else {
                // Native runtimeFingerprint changed (or legacy state.json predates fingerprint tracking):
                // never serve an older build's WebUI slot or let its activeGeneration block fresh OTAs.
                try? FileManager.default.removeItem(at: slotsDir)
                try? FileManager.default.createDirectory(at: slotsDir, withIntermediateDirectories: true)
                var fresh = PersistedOtaState()
                fresh.runtimeFingerprint = embFp
                self.state = fresh
            }
        } else {
            var fresh = PersistedOtaState()
            fresh.runtimeFingerprint = embFp
            self.state = fresh
        }

        #if DEBUG || targetEnvironment(simulator)
        if let envFeed = ProcessInfo.processInfo.environment["PSIONIC_OTA_FEED_URL"]?
            .trimmingCharacters(in: .whitespacesAndNewlines),
           !envFeed.isEmpty
        {
            self.state.feedUrl = envFeed
        } else if self.state.feedUrl?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty != false {
            if resolvedTestKey == nil, let fallback = defaultFeedUrl?.trimmingCharacters(in: .whitespacesAndNewlines), !fallback.isEmpty {
                self.state.feedUrl = fallback
            }
        }
        #else
        if let existing = self.state.feedUrl?.trimmingCharacters(in: .whitespacesAndNewlines),
           !existing.isEmpty,
           Self.isAllowedFeedUrl(existing, enforceHttps: resolvedEnforceHttps)
        {
            self.state.feedUrl = existing
        } else {
            self.state.feedUrl = defaultFeedUrl ?? Self.defaultProductionFeedUrl
        }
        #endif

        if resolvedEnforceHttps,
           let current = self.state.feedUrl,
           !Self.isAllowedFeedUrl(current, enforceHttps: true)
        {
            self.state.feedUrl = Self.defaultProductionFeedUrl
        }
    }

    func activeWebRootURL() -> URL {
        lock.lock()
        defer { lock.unlock() }
        return currentServingRoot
    }

    func statusSnapshot() -> OtaStatusSnapshot {
        lock.lock()
        defer { lock.unlock() }
        return buildStatusLocked()
    }

    /// Selects the boot WebUI slot via `#authority` Coax `pmc_bridge_pmu_select_boot_slot`,
    /// accounting for any prior crashed in-flight staged boot, and arms the `30 s`
    /// `boot.markInteractive` watchdog if booting `staged_ota`.
    @discardableResult
    func selectAndArmBootSlot() -> URL {
        lock.lock()
        defer { lock.unlock() }

        // Account for hard crash during previous staged boot before watchdog fired
        if state.inFlightBootGeneration > 0 && state.inFlightBootGeneration == state.stagedGeneration {
            state.inFlightBootGeneration = 0
            recordStagedStrikeLocked()
        } else if state.inFlightBootGeneration > 0 {
            state.inFlightBootGeneration = 0
            persistStateLocked()
        }

        return activateSelectedSlotLocked()
    }

    func markInteractive() {
        let callback: (@Sendable () -> Void)?
        lock.lock()
        cancelWatchdogLocked()
        if currentSlotKind == "staged_ota" && state.stagedGeneration > 0 && currentServingGen == state.stagedGeneration {
            let prevActive = state.activeGeneration
            state.activeGeneration = state.stagedGeneration
            state.stagedGeneration = 0
            state.stagedStrikes = 0
            state.inFlightBootGeneration = 0
            currentSlotKind = "active_ota"
            persistStateLocked()
            if prevActive > 0 && prevActive != state.activeGeneration {
                let oldDir = slotDirectory(for: prevActive)
                try? FileManager.default.removeItem(at: oldDir)
            }
        } else if state.inFlightBootGeneration != 0 {
            state.inFlightBootGeneration = 0
            persistStateLocked()
        }
        callback = onBootInteractiveConfirmed
        lock.unlock()
        callback?()
    }

    func applyStagedIfIdle(
        voiceActive: Bool,
        turnActive: Bool,
        approvalPending: Bool,
        hasUnsentDraft: Bool
    ) -> (outcome: OtaApplyOutcome, reloadRoot: URL?) {
        lock.lock()
        defer { lock.unlock() }

        let canReload = pmc_bridge_pmu_can_apply_live_reload(
            voiceActive,
            turnActive,
            approvalPending,
            hasUnsentDraft
        )
        guard canReload else {
            return (
                OtaApplyOutcome(
                    applied: false,
                    activeGeneration: currentServingGen > 0 ? currentServingGen : embeddedGeneration,
                    deferredReason: "session_busy_or_draft_unsent",
                    status: buildStatusLocked()
                ),
                nil
            )
        }

        guard state.stagedGeneration > embeddedGeneration && state.stagedGeneration > state.activeGeneration else {
            return (
                OtaApplyOutcome(
                    applied: false,
                    activeGeneration: currentServingGen > 0 ? currentServingGen : embeddedGeneration,
                    deferredReason: "no_staged_update",
                    status: buildStatusLocked()
                ),
                nil
            )
        }

        let nextRoot = activateSelectedSlotLocked()
        let applied = (currentSlotKind == "staged_ota")
        return (
            OtaApplyOutcome(
                applied: applied,
                activeGeneration: currentServingGen > 0 ? currentServingGen : embeddedGeneration,
                deferredReason: applied ? nil : "staged_slot_unavailable",
                status: buildStatusLocked()
            ),
            applied ? nextRoot : nil
        )
    }

    func checkAndStage(overrideFeedUrl: String? = nil) async throws -> OtaStageOutcome {
        let effectiveFeedOrAlreadyRunning: (feed: String?, alreadyRunningSnap: OtaStatusSnapshot?) = try {
            lock.lock()
            defer { lock.unlock() }
            if checkInFlight {
                return (nil, buildStatusLocked())
            }
            let resolvedFeed: String
            if let overrideFeedUrl {
                let clean = overrideFeedUrl.trimmingCharacters(in: .whitespacesAndNewlines)
                if !clean.isEmpty {
                    guard Self.isAllowedFeedUrl(clean, enforceHttps: enforceHttps) else {
                        throw OtaSupervisorError.invalidFeedUrl
                    }
                    state.feedUrl = clean
                    persistStateLocked()
                    resolvedFeed = clean
                } else if let saved = state.feedUrl?.trimmingCharacters(in: .whitespacesAndNewlines),
                          !saved.isEmpty
                {
                    guard Self.isAllowedFeedUrl(saved, enforceHttps: enforceHttps) else {
                        throw OtaSupervisorError.invalidFeedUrl
                    }
                    resolvedFeed = saved
                } else {
                    throw OtaSupervisorError.missingFeedUrl
                }
            } else if let saved = state.feedUrl?.trimmingCharacters(in: .whitespacesAndNewlines),
                      !saved.isEmpty
            {
                guard Self.isAllowedFeedUrl(saved, enforceHttps: enforceHttps) else {
                    throw OtaSupervisorError.invalidFeedUrl
                }
                resolvedFeed = saved
            } else {
                throw OtaSupervisorError.missingFeedUrl
            }
            checkInFlight = true
            return (resolvedFeed, nil)
        }()

        if let snap = effectiveFeedOrAlreadyRunning.alreadyRunningSnap {
            return OtaStageOutcome(
                updated: false,
                stagedGeneration: snap.stagedGeneration,
                downloadedBlobs: 0,
                reusedCachedBlobs: 0,
                downloadedBytes: 0,
                status: snap
            )
        }
        let effectiveFeed = effectiveFeedOrAlreadyRunning.feed!

        defer {
            lock.lock()
            checkInFlight = false
            lock.unlock()
        }

        do {
            let outcome = try await performCheckAndStage(feedUrlStr: effectiveFeed)
            return outcome
        } catch {
            lock.lock()
            state.lastCheckedAt = ISO8601DateFormatter().string(from: Date())
            state.lastError = error.localizedDescription
            persistStateLocked()
            lock.unlock()
            throw error
        }
    }

    // MARK: - Internal Manifest Verification, CAS Delta Download & Watchdog

    private func performCheckAndStage(feedUrlStr: String) async throws -> OtaStageOutcome {
        guard let resolved = Self.resolveFeedUrls(
            from: feedUrlStr,
            channel: channel,
            runtimeFingerprint: runtimeFingerprint,
            enforceHttps: enforceHttps
        ) else {
            throw OtaSupervisorError.invalidFeedUrl
        }
        let baseDirUrl = resolved.casBaseUrl

        let manifestData = try await fetchManifestData(
            primaryUrl: resolved.primaryManifestUrl,
            fallbackFlatUrl: resolved.fallbackFlatManifestUrl
        )

        let manifest: Pmu1WireManifest
        do {
            manifest = try JSONDecoder().decode(Pmu1WireManifest.self, from: manifestData)
        } catch {
            throw OtaSupervisorError.malformedManifest(error.localizedDescription)
        }

        let expectedSchema = String(cString: pmc_bridge_pmu_schema_id())
        guard manifest.schema == expectedSchema,
              manifest.format == "PMU1",
              manifest.generation > 0
        else {
            throw OtaSupervisorError.malformedManifest(
                "Unexpected schema \(manifest.schema), format \(manifest.format), or generation \(manifest.generation)"
            )
        }

        guard manifest.runtimeFingerprint.count == 64,
              manifest.runtimeFingerprint == runtimeFingerprint
        else {
            throw OtaSupervisorError.rejectedByAuthorityPolicy(
                "gen=\(manifest.generation) fp=\(manifest.runtimeFingerprint.prefix(12))"
            )
        }

        let (activeGen, currentStagedGen, quarantinedSet): (Int64, Int64, Set<Int64>) = {
            lock.lock()
            defer { lock.unlock() }
            return (state.activeGeneration, state.stagedGeneration, Set(state.quarantinedGenerations))
        }()

        // Already up-to-date (embedded, active, or already materialized staged generation) -> clean no-op
        let alreadyMaterializedStaged =
            manifest.generation == currentStagedGen &&
            FileManager.default.fileExists(
                atPath: slotDirectory(for: currentStagedGen).appendingPathComponent("index.html").path
            )
        if manifest.generation <= embeddedGeneration || manifest.generation <= activeGen || alreadyMaterializedStaged {
            lock.lock()
            state.lastCheckedAt = ISO8601DateFormatter().string(from: Date())
            state.lastError = nil
            persistStateLocked()
            let snap = buildStatusLocked()
            lock.unlock()
            return OtaStageOutcome(
                updated: false,
                stagedGeneration: currentStagedGen,
                downloadedBlobs: 0,
                reusedCachedBlobs: 0,
                downloadedBytes: 0,
                status: snap
            )
        }

        // Already staged at this generation -> idempotent no-op
        if manifest.generation == currentStagedGen && currentStagedGen > activeGen && currentStagedGen > embeddedGeneration {
            lock.lock()
            state.lastCheckedAt = ISO8601DateFormatter().string(from: Date())
            state.lastError = nil
            persistStateLocked()
            let snap = buildStatusLocked()
            lock.unlock()
            return OtaStageOutcome(
                updated: false,
                stagedGeneration: currentStagedGen,
                downloadedBlobs: 0,
                reusedCachedBlobs: manifest.files.count,
                downloadedBytes: 0,
                status: snap
            )
        }

        let sortedPaths = manifest.files.keys.sorted()
        let pathsJoined = sortedPaths.joined(separator: "\n")
        let canonicalPayload = Self.buildCanonicalPayload(manifest: manifest, sortedPaths: sortedPaths)
        guard let sigBytes = Self.base64UrlDecode(manifest.ed25519Signature), sigBytes.count == 64 else {
            throw OtaSupervisorError.rejectedByAuthorityPolicy("Invalid 64-byte Ed25519 signature encoding")
        }
        let msgBytes = Data(canonicalPayload.utf8)

        let effectiveQuarantined: Int64 = quarantinedSet.contains(manifest.generation)
            ? manifest.generation
            : (quarantinedSet.max() ?? -1)

        let admitted = verifyWithCoaxAuthority(
            canonicalMsg: msgBytes,
            sig64: sigBytes,
            manifestFp: manifest.runtimeFingerprint,
            generation: manifest.generation,
            activeGen: activeGen,
            quarantinedGen: effectiveQuarantined,
            pathsNewlineSep: pathsJoined
        )
        guard admitted else {
            throw OtaSupervisorError.rejectedByAuthorityPolicy(
                "gen=\(manifest.generation) fp=\(manifest.runtimeFingerprint.prefix(12))"
            )
        }

        // Stage into temporary directory, reusing local CAS + embedded WebUI blobs for unchanged hashes
        let tmpSlotDir = slotsDir.appendingPathComponent("tmp-\(manifest.generation)-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tmpSlotDir, withIntermediateDirectories: true)
        defer {
            try? FileManager.default.removeItem(at: tmpSlotDir)
        }

        var downloadedBlobs = 0
        var reusedCachedBlobs = 0
        var downloadedBytes: Int64 = 0
        var computedTotalBytes: Int64 = 0

        for relPath in sortedPaths {
            guard let entry = manifest.files[relPath] else { continue }
            let admittedPath = relPath.withCString { pmc_bridge_pmu_admit_asset_path($0) }
            guard admittedPath else {
                throw OtaSupervisorError.rejectedByAuthorityPolicy("Forbidden asset path \(relPath)")
            }

            let targetFile = tmpSlotDir.appendingPathComponent(relPath).standardizedFileURL
            let tmpPrefix = tmpSlotDir.path.hasSuffix("/") ? tmpSlotDir.path : tmpSlotDir.path + "/"
            guard targetFile.path.hasPrefix(tmpPrefix) else {
                throw OtaSupervisorError.rejectedByAuthorityPolicy("Traversal in asset path \(relPath)")
            }
            try FileManager.default.createDirectory(
                at: targetFile.deletingLastPathComponent(),
                withIntermediateDirectories: true
            )

            let expectedSha = entry.sha256.lowercased()
            let casBlobFile = casDir.appendingPathComponent(expectedSha)

            let rawAssetData: Data
            if let cached = Self.readVerifiedFile(url: casBlobFile, expectedSha256: expectedSha, expectedBytes: entry.bytes) {
                rawAssetData = cached
                reusedCachedBlobs += 1
            } else if let embRel = embeddedShaToRelPath[expectedSha],
                      let embData = Self.readVerifiedFile(
                          url: embeddedWebRoot.appendingPathComponent(embRel),
                          expectedSha256: expectedSha,
                          expectedBytes: entry.bytes
                      )
            {
                try? embData.write(to: casBlobFile, options: .atomic)
                rawAssetData = embData
                reusedCachedBlobs += 1
            } else {
                let zstUrl = baseDirUrl
                    .appendingPathComponent("cas", isDirectory: true)
                    .appendingPathComponent("\(expectedSha).zst")
                let (zstData, zstResp) = try await urlSession.data(from: zstUrl)
                if let http = zstResp as? HTTPURLResponse, !(200...299).contains(http.statusCode) {
                    throw OtaSupervisorError.httpError(http.statusCode, zstUrl.absoluteString)
                }
                guard Int64(zstData.count) == entry.zstdBytes,
                      Self.sha256Hex(zstData) == entry.zstdSha256.lowercased()
                else {
                    throw OtaSupervisorError.casIntegrityMismatch("\(relPath) (.zst)")
                }

                let decompressed = try Self.decompressZstd(zstData)
                guard Int64(decompressed.count) == entry.bytes,
                      Self.sha256Hex(decompressed) == expectedSha
                else {
                    throw OtaSupervisorError.casIntegrityMismatch("\(relPath) (raw)")
                }
                try decompressed.write(to: casBlobFile, options: .atomic)
                rawAssetData = decompressed
                downloadedBlobs += 1
                downloadedBytes += Int64(zstData.count)
            }

            computedTotalBytes += Int64(rawAssetData.count)
            try rawAssetData.write(to: targetFile, options: .atomic)
        }

        guard computedTotalBytes == manifest.totalBytes else {
            throw OtaSupervisorError.casIntegrityMismatch("totalBytes \(computedTotalBytes) != \(manifest.totalBytes)")
        }

        let finalSlotDir = slotDirectory(for: manifest.generation)
        let alreadyServingThisGen: Bool = {
            lock.lock()
            defer { lock.unlock() }
            return currentServingGen == manifest.generation || state.activeGeneration == manifest.generation
        }()
        if alreadyServingThisGen && FileManager.default.fileExists(atPath: finalSlotDir.appendingPathComponent("index.html").path) {
            // Slot is already live on disk — never delete or disrupt the directory being served!
            try? FileManager.default.removeItem(at: tmpSlotDir)
        } else if FileManager.default.fileExists(atPath: finalSlotDir.path) {
            // Atomic APFS directory replacement so MobileWebSchemeHandler never sees a missing slot dir.
            _ = try FileManager.default.replaceItemAt(finalSlotDir, withItemAt: tmpSlotDir)
        } else {
            try FileManager.default.moveItem(at: tmpSlotDir, to: finalSlotDir)
        }

        lock.lock()
        let oldStaged = state.stagedGeneration
        let servingGen = currentServingGen
        state.stagedGeneration = manifest.generation
        state.stagedStrikes = 0
        state.lastCheckedAt = ISO8601DateFormatter().string(from: Date())
        state.lastError = nil
        persistStateLocked()
        let snap = buildStatusLocked()
        lock.unlock()

        if oldStaged > 0 && oldStaged != manifest.generation && oldStaged != activeGen && oldStaged != servingGen {
            try? FileManager.default.removeItem(at: slotDirectory(for: oldStaged))
        }

        return OtaStageOutcome(
            updated: true,
            stagedGeneration: manifest.generation,
            downloadedBlobs: downloadedBlobs,
            reusedCachedBlobs: reusedCachedBlobs,
            downloadedBytes: downloadedBytes,
            status: snap
        )
    }

    private func activateSelectedSlotLocked() -> URL {
        cancelWatchdogLocked()

        // Ensure slot directories actually exist on disk before trusting active/staged state
        if state.stagedGeneration > 0 {
            let sIndex = slotDirectory(for: state.stagedGeneration).appendingPathComponent("index.html")
            if !FileManager.default.fileExists(atPath: sIndex.path) {
                state.stagedGeneration = 0
                state.stagedStrikes = 0
            }
        }
        if state.activeGeneration > 0 {
            let aIndex = slotDirectory(for: state.activeGeneration).appendingPathComponent("index.html")
            if !FileManager.default.fileExists(atPath: aIndex.path) {
                state.activeGeneration = 0
            }
        }

        let qSet = Set(state.quarantinedGenerations)
        let effectiveQuarantined: Int64
        if state.stagedGeneration > 0 && qSet.contains(state.stagedGeneration) {
            effectiveQuarantined = state.stagedGeneration
        } else if state.activeGeneration > 0 && qSet.contains(state.activeGeneration) {
            effectiveQuarantined = state.activeGeneration
        } else {
            effectiveQuarantined = qSet.max() ?? -1
        }

        let slotCode = pmc_bridge_pmu_select_boot_slot(
            embeddedGeneration,
            state.activeGeneration,
            state.stagedGeneration,
            state.stagedStrikes,
            effectiveQuarantined
        )

        if slotCode == 2 && state.stagedGeneration > 0 {
            currentSlotKind = "staged_ota"
            currentServingGen = state.stagedGeneration
            currentServingRoot = slotDirectory(for: state.stagedGeneration)
            state.inFlightBootGeneration = state.stagedGeneration
            persistStateLocked()
            armWatchdogLocked(forGeneration: state.stagedGeneration)
            return currentServingRoot
        }

        if slotCode == 1 && state.activeGeneration > 0 {
            currentSlotKind = "active_ota"
            currentServingGen = state.activeGeneration
            currentServingRoot = slotDirectory(for: state.activeGeneration)
            state.inFlightBootGeneration = 0
            persistStateLocked()
            return currentServingRoot
        }

        currentSlotKind = "embedded"
        currentServingGen = embeddedGeneration
        currentServingRoot = embeddedWebRoot
        state.inFlightBootGeneration = 0
        persistStateLocked()
        return currentServingRoot
    }

    private func armWatchdogLocked(forGeneration gen: Int64) {
        let item = DispatchWorkItem { [weak self] in
            self?.handleWatchdogExpired(expectedGeneration: gen)
        }
        watchdogWorkItem = item
        DispatchQueue.global(qos: .userInitiated).asyncAfter(
            deadline: .now() + .milliseconds(watchdogMs),
            execute: item
        )
    }

    private func cancelWatchdogLocked() {
        watchdogWorkItem?.cancel()
        watchdogWorkItem = nil
    }

    private func handleWatchdogExpired(expectedGeneration: Int64) {
        let fallbackRoot: URL?
        let callback: (@Sendable (URL) -> Void)?

        lock.lock()
        guard currentSlotKind == "staged_ota",
              state.stagedGeneration == expectedGeneration,
              expectedGeneration > 0
        else {
            lock.unlock()
            return
        }
        watchdogWorkItem = nil
        state.inFlightBootGeneration = 0
        recordStagedStrikeLocked()

        // Immediately switch to fallback slot (active_ota or embedded) so current session recovers
        let qSet = Set(state.quarantinedGenerations)
        if state.activeGeneration > embeddedGeneration && !qSet.contains(state.activeGeneration) {
            let aDir = slotDirectory(for: state.activeGeneration)
            if FileManager.default.fileExists(atPath: aDir.appendingPathComponent("index.html").path) {
                currentSlotKind = "active_ota"
                currentServingGen = state.activeGeneration
                currentServingRoot = aDir
            } else {
                currentSlotKind = "embedded"
                currentServingGen = embeddedGeneration
                currentServingRoot = embeddedWebRoot
            }
        } else {
            currentSlotKind = "embedded"
            currentServingGen = embeddedGeneration
            currentServingRoot = embeddedWebRoot
        }
        persistStateLocked()
        fallbackRoot = currentServingRoot
        callback = onReloadFallbackRequired
        lock.unlock()

        if let fallbackRoot, let callback {
            callback(fallbackRoot)
        }
    }

    private func recordStagedStrikeLocked() {
        guard state.stagedGeneration > 0 else { return }
        state.stagedStrikes += 1
        state.lastError = "Staged generation \(state.stagedGeneration) failed boot.markInteractive health window (strike \(state.stagedStrikes))"
        if pmc_bridge_pmu_should_quarantine_strikes(state.stagedStrikes) {
            let badGen = state.stagedGeneration
            if !state.quarantinedGenerations.contains(badGen) {
                state.quarantinedGenerations.append(badGen)
                state.quarantinedGenerations.sort()
            }
            state.stagedGeneration = 0
            state.stagedStrikes = 0
            try? FileManager.default.removeItem(at: slotDirectory(for: badGen))
        }
        persistStateLocked()
    }

    private func verifyWithCoaxAuthority(
        canonicalMsg: Data,
        sig64: Data,
        manifestFp: String,
        generation: Int64,
        activeGen: Int64,
        quarantinedGen: Int64,
        pathsNewlineSep: String
    ) -> Bool {
        canonicalMsg.withUnsafeBytes { msgRaw in
            sig64.withUnsafeBytes { sigRaw in
                manifestFp.withCString { mfpPtr in
                    runtimeFingerprint.withCString { hfpPtr in
                        pathsNewlineSep.withCString { pathsPtr in
                            let msgBase = msgRaw.bindMemory(to: UInt8.self).baseAddress
                            let sigBase = sigRaw.bindMemory(to: UInt8.self).baseAddress
                            if let customKey = overrideTestPubkey32 {
                                return customKey.withUnsafeBytes { pkRaw in
                                    let pkBase = pkRaw.bindMemory(to: UInt8.self).baseAddress
                                    return pmc_bridge_pmu_verify_and_admit_manifest_with_key(
                                        pkBase,
                                        customKey.count,
                                        msgBase,
                                        canonicalMsg.count,
                                        sigBase,
                                        sig64.count,
                                        mfpPtr,
                                        hfpPtr,
                                        generation,
                                        embeddedGeneration,
                                        activeGen,
                                        quarantinedGen,
                                        pathsPtr
                                    )
                                }
                            }
                            return pmc_bridge_pmu_verify_and_admit_manifest(
                                msgBase,
                                canonicalMsg.count,
                                sigBase,
                                sig64.count,
                                mfpPtr,
                                hfpPtr,
                                generation,
                                embeddedGeneration,
                                activeGen,
                                quarantinedGen,
                                pathsPtr
                            )
                        }
                    }
                }
            }
        }
    }

    private func slotDirectory(for generation: Int64) -> URL {
        slotsDir.appendingPathComponent(String(generation), isDirectory: true)
    }

    private func buildStatusLocked() -> OtaStatusSnapshot {
        OtaStatusSnapshot(
            schema: Self.pmu1SchemaLiteral,
            bootSlot: currentSlotKind,
            embeddedGeneration: embeddedGeneration,
            activeGeneration: state.activeGeneration,
            stagedGeneration: state.stagedGeneration,
            stagedStrikes: state.stagedStrikes,
            quarantinedGenerations: state.quarantinedGenerations,
            runtimeFingerprint: runtimeFingerprint,
            feedUrl: state.feedUrl,
            lastCheckedAt: state.lastCheckedAt,
            lastError: state.lastError
        )
    }

    private func persistStateLocked() {
        guard let data = try? JSONEncoder().encode(state) else { return }
        try? data.write(to: stateFile, options: .atomic)
    }

    private static func decompressZstd(_ zstData: Data) throws -> Data {
        var outPtr: UnsafeMutablePointer<UInt8>?
        var outLen: Int = 0
        let status: pmc_zstd_status = zstData.withUnsafeBytes { raw in
            guard let base = raw.bindMemory(to: UInt8.self).baseAddress else {
                return PMC_ZSTD_ERR_ARGS
            }
            return pmc_zstd_decompress(base, zstData.count, Self.maxBlobBytes, &outPtr, &outLen)
        }
        guard status == PMC_ZSTD_OK, let validPtr = outPtr else {
            if let outPtr { pmc_zstd_free(outPtr) }
            throw OtaSupervisorError.zstdDecompressFailed("code=\(status.rawValue)")
        }
        let copied = Data(bytes: validPtr, count: outLen)
        pmc_zstd_free(validPtr)
        return copied
    }

    private static func buildCanonicalPayload(
        manifest: Pmu1WireManifest,
        sortedPaths: [String]
    ) -> String {
        var lines: [String] = [
            "pmu1-manifest-v1",
            manifest.format,
            String(manifest.generation),
            manifest.runtimeFingerprint,
            String(manifest.totalBytes)
        ]
        for rel in sortedPaths {
            if let entry = manifest.files[rel] {
                lines.append("\(rel):\(entry.sha256):\(entry.bytes):\(entry.zstdSha256):\(entry.zstdBytes)")
            }
        }
        return lines.joined(separator: "\n")
    }

    private func fetchManifestData(primaryUrl: URL, fallbackFlatUrl: URL?) async throws -> Data {
        func fetchOnce(_ url: URL) async throws -> (statusCode: Int, data: Data) {
            if url.isFileURL {
                let data = try Data(contentsOf: url)
                return (200, data)
            }
            var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20)
            req.setValue("no-cache", forHTTPHeaderField: "Cache-Control")
            let (data, resp) = try await urlSession.data(for: req)
            let code = (resp as? HTTPURLResponse)?.statusCode ?? 200
            return (code, data)
        }

        do {
            let first = try await fetchOnce(primaryUrl)
            if (200...299).contains(first.statusCode) {
                return first.data
            }
            if first.statusCode == 404, let fallbackFlatUrl {
                let second = try await fetchOnce(fallbackFlatUrl)
                if (200...299).contains(second.statusCode) {
                    return second.data
                }
                throw OtaSupervisorError.httpError(second.statusCode, fallbackFlatUrl.absoluteString)
            }
            throw OtaSupervisorError.httpError(first.statusCode, primaryUrl.absoluteString)
        } catch let err as CocoaError where err.code == .fileReadNoSuchFile && primaryUrl.isFileURL {
            if let fallbackFlatUrl {
                let second = try await fetchOnce(fallbackFlatUrl)
                return second.data
            }
            throw err
        }
    }

    struct ResolvedFeedUrls {
        let primaryManifestUrl: URL
        let fallbackFlatManifestUrl: URL?
        let casBaseUrl: URL
    }

    static func sanitizeChannel(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              trimmed.allSatisfy({ ch in
                  ch.isASCII && (ch.isLetter || ch.isNumber || ch == "-" || ch == "_" || ch == ".")
              }),
              !trimmed.contains("..")
        else {
            return defaultChannel
        }
        return trimmed
    }

    static func isLoopbackUrl(_ url: URL) -> Bool {
        if url.isFileURL { return true }
        guard let host = url.host?.lowercased() else { return false }
        return host == "127.0.0.1" || host == "localhost" || host == "::1" || host == "10.0.2.2"
    }

    static func isAllowedFeedUrl(_ raw: String, enforceHttps: Bool = defaultEnforceHttps) -> Bool {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: trimmed),
              let scheme = url.scheme?.lowercased()
        else {
            return false
        }
        if enforceHttps {
            return scheme == "https" && !(url.host ?? "").isEmpty
        }
        if scheme == "https" || scheme == "http" {
            return !(url.host ?? "").isEmpty
        }
        return scheme == "file"
    }

    static func resolveFeedUrls(
        from raw: String,
        channel: String,
        runtimeFingerprint: String,
        enforceHttps: Bool = defaultEnforceHttps
    ) -> ResolvedFeedUrls? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard isAllowedFeedUrl(trimmed, enforceHttps: enforceHttps),
              let url = URL(string: trimmed)
        else {
            return nil
        }
        if url.lastPathComponent.hasSuffix(".json") {
            let parent = url.deletingLastPathComponent()
            let parentComp = parent.lastPathComponent
            let casBase: URL
            if parentComp.count == 64 && parentComp.allSatisfy(\.isHexDigit) {
                casBase = parent.deletingLastPathComponent().deletingLastPathComponent()
            } else {
                casBase = parent
            }
            return ResolvedFeedUrls(
                primaryManifestUrl: url,
                fallbackFlatManifestUrl: nil,
                casBaseUrl: casBase
            )
        }
        let cleanChannel = sanitizeChannel(channel)
        let primary = url
            .appendingPathComponent(cleanChannel, isDirectory: true)
            .appendingPathComponent(runtimeFingerprint, isDirectory: true)
            .appendingPathComponent("latest.pmu1.json")
        let allowFlatFallback = !enforceHttps || isLoopbackUrl(url)
        let fallback = allowFlatFallback ? url.appendingPathComponent("latest.pmu1.json") : nil
        return ResolvedFeedUrls(
            primaryManifestUrl: primary,
            fallbackFlatManifestUrl: fallback,
            casBaseUrl: url
        )
    }

    private static func readVerifiedFile(url: URL, expectedSha256: String, expectedBytes: Int64) -> Data? {
        guard let data = try? Data(contentsOf: url),
              Int64(data.count) == expectedBytes,
              sha256Hex(data) == expectedSha256
        else {
            return nil
        }
        return data
    }

    private static func sha256Hex(_ data: Data) -> String {
        let digest = SHA256.hash(data: data)
        return digest.map { String(format: "%02x", $0) }.joined()
    }

    private static func base64UrlDecode(_ raw: String) -> Data? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return nil }
        let rem = trimmed.count % 4
        if rem == 1 { return nil }
        let padded = rem == 0 ? trimmed : trimmed + String(repeating: "=", count: 4 - rem)
        let b64 = padded.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        return Data(base64Encoded: b64)
    }

    private static func decodeHex(_ hex: String) -> Data? {
        let clean = hex.trimmingCharacters(in: .whitespacesAndNewlines)
        guard clean.count % 2 == 0 else { return nil }
        var out = Data(capacity: clean.count / 2)
        var idx = clean.startIndex
        while idx < clean.endIndex {
            let next = clean.index(idx, offsetBy: 2)
            guard let b = UInt8(clean[idx..<next], radix: 16) else { return nil }
            out.append(b)
            idx = next
        }
        return out
    }
}
