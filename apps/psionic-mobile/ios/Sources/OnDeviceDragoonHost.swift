import Foundation

/// Native S1.5 Dragoon-Compact-300M (`DQ8V0001`, ARM64 NEON + GCD) coordinator for Standalone iOS Zeratul (`#15094`).
/// Weights are strictly opt-in downloads stored in non-backed-up `Application Support/PsionicModels/dragoon-compact-300m-q8-v3`
/// (verified against `#authority` Coax SHA-256 pins before mmap), caching the transposed `.dq8t` mmap sidecar in
/// `Library/Caches/psionic-dragoon-cache` (excluded from backup, read-only mmap after first boot).
final class OnDeviceDragoonHost: @unchecked Sendable {
    static let shared = OnDeviceDragoonHost()

    static let modelId = "dragoon-compact-300m-q8-v3"
    static let defaultBaseUrl =
        "https://releases.openagents.com/psionic-mobile/models/dragoon-compact-300m-q8-v3/"
    static let tokenizerFallbackUrl =
        "https://releases.openagents.com/psionic-mobile/models/zealot-gate-96m-q8-v1/zealot-bpe-32k.zbpe"
    static let dq8FileName = "oa.dragoon.compact-300m.v3.q8.dq8"
    static let manifestFileName = "oa.dragoon.compact-300m.v3.q8.dq8.manifest.json"
    static let dq8ExpectedBytes: Int64 = 305_292_864
    static let manifestExpectedBytes: Int64 = 46_803
    static let totalExpectedBytes: Int64 = dq8ExpectedBytes + manifestExpectedBytes

    struct CompactResult: Sendable {
        let compactedText: String
        let inputTokens: Int
        let rawInputTokens: Int
        let outputTokens: Int
        let ffnWidth: Int
        let totalMs: Double
        let tokensPerSec: Double
        let verbatimAppended: Int
        let hallucinatedDropped: Int
    }

    struct Info: Sendable {
        let loaded: Bool
        let ffnWidth: Int
        let fileBytes: Int64
        let loadMs: Double
        let backend: String
        let sha256: String
    }

    private let workerQueue = DispatchQueue(
        label: "com.openagents.psionic.dragoon.neon",
        qos: .userInitiated
    )
    private let stateLock = NSLock()
    private var lastErrorMessage: String?

    /// Strictly checks `Bundle.main` only (nil in unbundled builds where weights are opt-in downloads).
    static func bundledModelURL() -> URL? {
        guard let resRoot = Bundle.main.resourceURL else { return nil }
        let url = resRoot
            .appendingPathComponent("Dragoon", isDirectory: true)
            .appendingPathComponent(dq8FileName)
        return FileManager.default.fileExists(atPath: url.path) ? url : nil
    }

    static func bundledTokenizerURL() -> URL? {
        guard let resRoot = Bundle.main.resourceURL else { return nil }
        let url = resRoot
            .appendingPathComponent("Zealot", isDirectory: true)
            .appendingPathComponent("zealot-bpe-32k.zbpe")
        return FileManager.default.fileExists(atPath: url.path) ? url : nil
    }

    static func storageDirectoryURL(createIfNeeded: Bool) throws -> URL {
        let fm = FileManager.default
        let appSupport = try fm.url(
            for: .applicationSupportDirectory,
            in: .userDomainMask,
            appropriateFor: nil,
            create: createIfNeeded
        )
        var root = appSupport.appendingPathComponent("PsionicModels", isDirectory: true)
        var dir = root.appendingPathComponent(modelId, isDirectory: true)
        if createIfNeeded {
            try fm.createDirectory(at: dir, withIntermediateDirectories: true)
            var rv = URLResourceValues()
            rv.isExcludedFromBackup = true
            try? root.setResourceValues(rv)
            try? dir.setResourceValues(rv)
        }
        return dir
    }

    static func installedModelURL() -> URL? {
        if let bundled = bundledModelURL() { return bundled }
        guard let dir = try? storageDirectoryURL(createIfNeeded: false) else { return nil }
        let dq8 = dir.appendingPathComponent(dq8FileName)
        let sz = (try? FileManager.default.attributesOfItem(atPath: dq8.path)[.size] as? NSNumber)?.int64Value ?? 0
        return sz == dq8ExpectedBytes ? dq8 : nil
    }

    static func installedTokenizerURL() -> URL? {
        if let bundled = bundledTokenizerURL() { return bundled }
        let fm = FileManager.default
        if let zealotDir = try? ZealotGymHost.shared.modelDirectoryURL(createIfNeeded: false) {
            let sharedTok = zealotDir.appendingPathComponent("zealot-bpe-32k.zbpe")
            if let sz = (try? fm.attributesOfItem(atPath: sharedTok.path)[.size] as? NSNumber)?.int64Value,
               sz == ZealotGymHost.zbpeExpectedBytes
            {
                return sharedTok
            }
        }
        if let dir = try? storageDirectoryURL(createIfNeeded: false) {
            let localTok = dir.appendingPathComponent("zealot-bpe-32k.zbpe")
            if let sz = (try? fm.attributesOfItem(atPath: localTok.path)[.size] as? NSNumber)?.int64Value,
               sz == ZealotGymHost.zbpeExpectedBytes
            {
                return localTok
            }
        }
        return nil
    }

    func installedBytesOnDisk() -> Int64 {
        guard let dir = try? Self.storageDirectoryURL(createIfNeeded: false) else { return 0 }
        let fm = FileManager.default
        var total: Int64 = 0
        for name in [Self.dq8FileName, Self.manifestFileName, "zealot-bpe-32k.zbpe"] {
            let p = dir.appendingPathComponent(name).path
            if let sz = (try? fm.attributesOfItem(atPath: p)[.size] as? NSNumber)?.int64Value {
                total += sz
            }
        }
        return total
    }

    var isModelInstalled: Bool {
        Self.installedModelURL() != nil && Self.installedTokenizerURL() != nil
    }

    static func cacheDirectoryURL() -> URL {
        let fm = FileManager.default
        let caches = fm.urls(for: .cachesDirectory, in: .userDomainMask).first
            ?? URL(fileURLWithPath: NSTemporaryDirectory(), isDirectory: true)
        var dir = caches.appendingPathComponent("psionic-dragoon-cache", isDirectory: true)
        try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
        var rv = URLResourceValues()
        rv.isExcludedFromBackup = true
        try? dir.setResourceValues(rv)
        return dir
    }

    var isBundledModelPresent: Bool {
        Self.bundledModelURL() != nil && Self.bundledTokenizerURL() != nil
    }

    func downloadModel(
        baseUrlOverride: String? = nil,
        onProgress: (@Sendable (Int64, Int64, Double) -> Void)? = nil
    ) async throws {
        let dir = try Self.storageDirectoryURL(createIfNeeded: true)
        let rawBase = (baseUrlOverride?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap {
            $0.isEmpty ? nil : $0
        } ?? Self.defaultBaseUrl
        let basePrefix = rawBase.hasSuffix("/") ? rawBase : (rawBase + "/")
        #if DEBUG
        let isDebug = true
        #else
        let isDebug = false
        #endif

        let dq8Sha = String(cString: pmc_zealot_expected_dragoon_dq8_sha256())
        let manSha = String(cString: pmc_zealot_expected_dragoon_manifest_sha256())
        let tokSha = String(cString: pmc_zealot_expected_zbpe_sha256())

        let manUrlStr = basePrefix + Self.manifestFileName
        let dq8UrlStr = basePrefix + Self.dq8FileName
        for u in [manUrlStr, dq8UrlStr, Self.tokenizerFallbackUrl] {
            let admitted = u.withCString { pmc_zealot_admit_download_url(isDebug, $0) }
            guard admitted else {
                throw NSError(
                    domain: "PsionicDragoon",
                    code: 403,
                    userInfo: [NSLocalizedDescriptionKey: "#authority rejected Dragoon URL: \(u)"]
                )
            }
        }

        guard let manUrl = URL(string: manUrlStr),
              let dq8Url = URL(string: dq8UrlStr),
              let tokUrl = URL(string: Self.tokenizerFallbackUrl)
        else {
            throw NSError(domain: "PsionicDragoon", code: 400, userInfo: [NSLocalizedDescriptionKey: "Invalid Dragoon download URL"])
        }

        try Task.checkCancellation()
        let manDst = dir.appendingPathComponent(Self.manifestFileName)
        try await PsionicRangeDownloader.downloadFile(
            url: manUrl,
            destinationURL: manDst,
            expectedBytes: Self.manifestExpectedBytes,
            expectedSha256: manSha,
            onProgress: nil
        )

        if Self.installedTokenizerURL() == nil {
            try Task.checkCancellation()
            let tokDst = dir.appendingPathComponent("zealot-bpe-32k.zbpe")
            try await PsionicRangeDownloader.downloadFile(
                url: tokUrl,
                destinationURL: tokDst,
                expectedBytes: ZealotGymHost.zbpeExpectedBytes,
                expectedSha256: tokSha,
                onProgress: nil
            )
        }

        try Task.checkCancellation()
        let dq8Dst = dir.appendingPathComponent(Self.dq8FileName)
        try await PsionicRangeDownloader.downloadFile(
            url: dq8Url,
            destinationURL: dq8Dst,
            expectedBytes: Self.dq8ExpectedBytes,
            expectedSha256: dq8Sha,
            onProgress: { fileBytes, _, mbps, _ in
                onProgress?(Self.manifestExpectedBytes + fileBytes, Self.totalExpectedBytes, mbps)
            }
        )

        let dq8Digest = try PsionicRangeDownloader.sha256Hex(of: dq8Dst)
        let manDigest = try PsionicRangeDownloader.sha256Hex(of: manDst)
        let pinsOk = dq8Digest.hex.withCString { dC in
            manDigest.hex.withCString { mC in
                pmc_zealot_admit_dragoon_pins(dC, dq8Digest.bytes, mC, manDigest.bytes)
            }
        }
        guard pinsOk else {
            try? FileManager.default.removeItem(at: dq8Dst)
            try? FileManager.default.removeItem(at: manDst)
            throw NSError(
                domain: "PsionicDragoon",
                code: 422,
                userInfo: [NSLocalizedDescriptionKey: "#authority Dragoon SHA-256 pin verification failed"]
            )
        }
        onProgress?(Self.totalExpectedBytes, Self.totalExpectedBytes, 0.0)
    }

    func deleteDownloadedModel() {
        unload()
        if let dir = try? Self.storageDirectoryURL(createIfNeeded: false) {
            try? FileManager.default.removeItem(at: dir)
        }
        try? FileManager.default.removeItem(at: Self.cacheDirectoryURL())
    }

    var isLoaded: Bool {
        pmc_dragoon_is_loaded()
    }

    var info: Info {
        var raw = pmc_dragoon_info_t()
        guard pmc_dragoon_get_info(&raw) else {
            return Info(loaded: false, ffnWidth: 1408, fileBytes: 0, loadMs: 0, backend: "neon", sha256: "")
        }
        let backend = withUnsafePointer(to: &raw.backend) {
            $0.withMemoryRebound(to: CChar.self, capacity: 64) { String(cString: $0) }
        }
        let sha = withUnsafePointer(to: &raw.sha256) {
            $0.withMemoryRebound(to: CChar.self, capacity: 65) { String(cString: $0) }
        }
        return Info(
            loaded: raw.loaded,
            ffnWidth: Int(raw.ffn_width),
            fileBytes: raw.file_bytes,
            loadMs: raw.load_ms,
            backend: backend,
            sha256: sha
        )
    }

    var lastError: String? {
        stateLock.lock()
        defer { stateLock.unlock() }
        return lastErrorMessage
    }

    func ensureLoaded() async -> Bool {
        if pmc_dragoon_is_loaded() { return true }
        guard let dq8 = Self.installedModelURL(),
              let zbpe = Self.installedTokenizerURL()
        else {
            stateLock.lock()
            lastErrorMessage = "Dragoon 300M weights not downloaded (opt in via Local Models)"
            stateLock.unlock()
            return false
        }
        let cacheDir = Self.cacheDirectoryURL()
        return await withCheckedContinuation { cont in
            workerQueue.async {
                if pmc_dragoon_is_loaded() {
                    cont.resume(returning: true)
                    return
                }
                var errBuf = [CChar](repeating: 0, count: 256)
                let rc = dq8.path.withCString { dq8C in
                    zbpe.path.withCString { zbpeC in
                        cacheDir.path.withCString { cacheC in
                            pmc_dragoon_load(dq8C, zbpeC, cacheC, 1408, &errBuf, errBuf.count)
                        }
                    }
                }
                if rc != 0 {
                    let msg = String(cString: errBuf)
                    self.stateLock.lock()
                    self.lastErrorMessage = msg.isEmpty ? "pmc_dragoon_load failed (\(rc))" : msg
                    self.stateLock.unlock()
                    cont.resume(returning: false)
                    return
                }
                self.stateLock.lock()
                self.lastErrorMessage = nil
                self.stateLock.unlock()
                cont.resume(returning: true)
            }
        }
    }

    func compact(goal: String, toolOutput: String, maxTokens: Int32 = 96, ffnWidth: Int32 = 1408) async -> CompactResult? {
        guard await ensureLoaded() else { return nil }
        return await withCheckedContinuation { cont in
            workerQueue.async {
                var outPtr: UnsafeMutablePointer<CChar>?
                var outLen: Int = 0
                var stats = pmc_dragoon_compact_stats_t()
                var errBuf = [CChar](repeating: 0, count: 256)
                let rc: Int32 = goal.withCString { gC in
                    toolOutput.withCString { rawC in
                        pmc_dragoon_compact(
                            gC,
                            rawC,
                            strlen(rawC),
                            maxTokens,
                            ffnWidth,
                            &outPtr,
                            &outLen,
                            &stats,
                            &errBuf,
                            errBuf.count
                        )
                    }
                }
                defer {
                    if let outPtr { pmc_dragoon_free_str(outPtr) }
                }
                guard rc == 0, let outPtr else {
                    cont.resume(returning: nil)
                    return
                }
                let text = String(bytes: Data(bytes: outPtr, count: outLen), encoding: .utf8) ?? ""
                cont.resume(returning: CompactResult(
                    compactedText: text,
                    inputTokens: Int(stats.input_tokens),
                    rawInputTokens: Int(stats.raw_input_tokens),
                    outputTokens: Int(stats.output_tokens),
                    ffnWidth: Int(stats.ffn_width),
                    totalMs: stats.total_ms,
                    tokensPerSec: stats.tokens_per_sec,
                    verbatimAppended: Int(stats.verbatim_appended),
                    hallucinatedDropped: Int(stats.hallucinated_dropped)
                ))
            }
        }
    }

    func unload() {
        workerQueue.sync {
            pmc_dragoon_unload()
        }
    }
}
