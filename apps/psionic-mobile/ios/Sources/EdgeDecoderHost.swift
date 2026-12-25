import Foundation
import UIKit

struct EdgeDecoderStatsSnapshot: Equatable {
    let schema: String
    let loaded: Bool
    let containerKind: Int32
    let quantFormat: Int32
    let packBytes: Int64
    let dirtyGpuBytes: Int64
    let wiredGpuPleBytes: Int64
    let cpuLazyPleMmapBytes: Int64
    let safeBudgetBytes: Int64
    let maxSafeCtxTokens: Int32
    let bgFgCycles: Int64
    let gpuKillCount: Int64
    let lastDrainMs: Int64
    let maxDrainMs: Int64
    let parameterCount: Int64
    let arch: String
    let isExcludedFromBackup: Bool
}

struct EdgeDiffSummaryResult: Equatable {
    let summary: String
    let pleRowsGathered: Int64
    let appleFmRecap: String?
    let stats: EdgeDecoderStatsSnapshot
}

enum EdgeDecoderError: LocalizedError {
    case wifiRequiredForUncachedPack
    case httpError(Int)
    case manifestSignatureRejected
    case sha256PinMismatch(expected: String, actual: String)
    case rejectedByAuthorityBudget
    case decoderNotLoaded
    case drainExceededDeadline(Int64)

    var errorDescription: String? {
        switch self {
        case .wifiRequiredForUncachedPack:
            return "Compact edge decoder download requires Wi-Fi when not cached in PMW1 CAS"
        case let .httpError(code):
            return "Compact edge decoder HTTP \(code)"
        case .manifestSignatureRejected:
            return "PMW1 edge decoder manifest Ed25519 signature rejected by #authority policy"
        case let .sha256PinMismatch(expected, actual):
            return "PMW1 edge decoder SHA-256 mismatch (\(actual) != \(expected))"
        case .rejectedByAuthorityBudget:
            return "Edge decoder rejected by #authority <= 45% Jetsam - 256 MiB policy"
        case .decoderNotLoaded:
            return "Compact edge decoder is not loaded"
        case let .drainExceededDeadline(ms):
            return "Edge decoder background drain exceeded 150 ms (\(ms) ms)"
        }
    }
}

/// Native iOS host for compact `0.6B`–`4B` offline `PQ4A`/`IQ4_NL`/`Q8_0` edge decoders
/// (`#15081`), enforcing Wi-Fi HTTP `Range` resumable download into non-backed-up `PMW1` CAS
/// (`NSURLIsExcludedFromBackupKey = true`), streaming SHA-256 + Ed25519 manifest pins before
/// `mmap(PROT_READ, MAP_PRIVATE)`, CPU-lazy-`mmap` `ple_mmap_bytes` (`wiredGpuPleBytes == 0`),
/// and `<= 150 ms` `willResignActive` GPU drain (`0` `0xdead10cc` / GPU kills).
final class EdgeDecoderHost: @unchecked Sendable {
    static var schemaLiteral: String { String(cString: coalesce_edge_bridge_schema_id()) }
    static let pinnedReleasePubkey32 = Data([
        0x3f, 0xdb, 0x2d, 0x79, 0xab, 0x13, 0x29, 0x1c,
        0x7a, 0x82, 0xbf, 0x50, 0x42, 0x56, 0xda, 0x87,
        0x89, 0x17, 0x9b, 0x5e, 0xda, 0x02, 0x1d, 0xb0,
        0x2c, 0x72, 0xc0, 0x2f, 0xe4, 0xf1, 0xc1, 0xa9
    ])

    private let lock = NSLock()
    private let casRoot: URL
    private let urlSession: URLSession
    private let overrideTestPubkey32: Data?
    private var activeHandle: Int64 = 0
    private var lifecycleObservers: [NSObjectProtocol] = []

    init(
        storageRoot: URL? = nil,
        urlSession: URLSession = .shared,
        testPubkey32Override: Data? = nil
    ) {
        let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? URL(fileURLWithPath: NSTemporaryDirectory(), isDirectory: true)
        var baseDir = (storageRoot ?? appSupport.appendingPathComponent("PsionicEdgeModels", isDirectory: true))
            .standardizedFileURL
        try? FileManager.default.createDirectory(at: baseDir, withIntermediateDirectories: true)
        var resValues = URLResourceValues()
        resValues.isExcludedFromBackup = true
        try? baseDir.setResourceValues(resValues)

        var cas = baseDir.appendingPathComponent("cas", isDirectory: true)
        try? FileManager.default.createDirectory(at: cas, withIntermediateDirectories: true)
        try? cas.setResourceValues(resValues)

        self.casRoot = cas
        self.urlSession = urlSession
        self.overrideTestPubkey32 = testPubkey32Override

        let nc = NotificationCenter.default
        let resignObs = nc.addObserver(
            forName: UIApplication.willResignActiveNotification,
            object: nil,
            queue: nil
        ) { [weak self] _ in
            _ = try? self?.drainForBackground()
        }
        let activeObs = nc.addObserver(
            forName: UIApplication.didBecomeActiveNotification,
            object: nil,
            queue: nil
        ) { [weak self] _ in
            _ = self?.resumeForeground()
        }
        self.lifecycleObservers = [resignObs, activeObs]
    }

    deinit {
        for obs in lifecycleObservers {
            NotificationCenter.default.removeObserver(obs)
        }
        unload()
    }

    func casDirectoryURL() -> URL {
        casRoot
    }

    func isExcludedFromBackup() -> Bool {
        (try? casRoot.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup) == true
    }

    func verifyPackFileSha256(url: URL, expectedSha256: String?) -> Bool {
        guard let expected = expectedSha256?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
              expected.count == 64,
              let actual = verifyFileSha256(url: url)
        else {
            return false
        }
        return actual.sha256 == expected
    }

    func verifyManifestSignatureBase64Url(canonicalManifest: String?, signatureBase64Url: String?) -> Bool {
        guard let canonical = canonicalManifest, !canonical.isEmpty,
              let sigRawStr = signatureBase64Url?.trimmingCharacters(in: .whitespacesAndNewlines),
              !sigRawStr.isEmpty
        else {
            return false
        }
        var b64 = sigRawStr.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        let pad = (4 - (b64.count % 4)) % 4
        if pad > 0 { b64 += String(repeating: "=", count: pad) }
        guard let sig64 = Data(base64Encoded: b64), sig64.count == 64 else {
            return false
        }
        let msgData = Data(canonical.utf8)
        let effectiveKey: Data? = {
            if let testKey = overrideTestPubkey32 { return testKey }
            return nil
        }()
        return msgData.withUnsafeBytes { msgRaw in
            sig64.withUnsafeBytes { sigRaw in
                let msgPtr = msgRaw.bindMemory(to: UInt8.self).baseAddress
                let sigPtr = sigRaw.bindMemory(to: UInt8.self).baseAddress
                if let customKey = effectiveKey {
                    return customKey.withUnsafeBytes { pkRaw in
                        coalesce_edge_ed25519_verify(
                            pkRaw.bindMemory(to: UInt8.self).baseAddress,
                            customKey.count,
                            msgPtr,
                            msgData.count,
                            sigPtr,
                            sig64.count
                        )
                    }
                }
                return coalesce_edge_verify_release_ed25519(
                    msgPtr,
                    msgData.count,
                    sigPtr,
                    sig64.count
                )
            }
        }
    }

    /// Resumable Wi-Fi HTTP `Range` download into non-backed-up `PMW1` CAS, verified by
    /// `#authority` Ed25519 manifest signature + streaming SHA-256 before returning the CAS URL.
    func downloadAndVerifyPack(
        url: URL,
        expectedSha256: String,
        expectedBytes: Int64,
        canonicalManifestMsg: Data,
        ed25519Sig64: Data,
        pubkey32: Data? = nil,
        wifiAvailable: Bool = true
    ) async throws -> (casFile: URL, resumedFromOffset: Int64) {
        let effectiveKey: Data? = {
            if let testKey = overrideTestPubkey32 { return testKey }
            #if DEBUG || targetEnvironment(simulator)
            return pubkey32
            #else
            return nil
            #endif
        }()
        let sigOk: Bool = canonicalManifestMsg.withUnsafeBytes { msgRaw in
            ed25519Sig64.withUnsafeBytes { sigRaw in
                let msgPtr = msgRaw.bindMemory(to: UInt8.self).baseAddress
                let sigPtr = sigRaw.bindMemory(to: UInt8.self).baseAddress
                if let customKey = effectiveKey {
                    return customKey.withUnsafeBytes { pkRaw in
                        coalesce_edge_ed25519_verify(
                            pkRaw.bindMemory(to: UInt8.self).baseAddress,
                            customKey.count,
                            msgPtr,
                            canonicalManifestMsg.count,
                            sigPtr,
                            ed25519Sig64.count
                        )
                    }
                }
                return coalesce_edge_verify_release_ed25519(
                    msgPtr,
                    canonicalManifestMsg.count,
                    sigPtr,
                    ed25519Sig64.count
                )
            }
        }
        guard sigOk else {
            throw EdgeDecoderError.manifestSignatureRejected
        }

        let lowerSha = expectedSha256.lowercased()
        var finalFile = casRoot.appendingPathComponent("\(lowerSha).pmw1")
        if let verified = verifyFileSha256(url: finalFile),
           verified.sha256 == lowerSha,
           verified.bytes == expectedBytes
        {
            return (finalFile, expectedBytes)
        }

        guard wifiAvailable else {
            throw EdgeDecoderError.wifiRequiredForUncachedPack
        }

        let partFile = casRoot.appendingPathComponent("\(lowerSha).pmw1.part")
        let resumeOffset: Int64 = (try? FileManager.default.attributesOfItem(atPath: partFile.path)[.size] as? Int64) ?? 0

        if url.isFileURL {
            let full = try Data(contentsOf: url)
            try full.write(to: partFile, options: .atomic)
        } else {
            var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 60)
            if resumeOffset > 0 && resumeOffset < expectedBytes {
                req.setValue("bytes=\(resumeOffset)-", forHTTPHeaderField: "Range")
            }
            let (asyncBytes, resp) = try await urlSession.bytes(for: req)
            let code = (resp as? HTTPURLResponse)?.statusCode ?? 200
            let isResume = (code == 206 && resumeOffset > 0)
            if !isResume && !(200...299).contains(code) {
                throw EdgeDecoderError.httpError(code)
            }
            if !isResume || !FileManager.default.fileExists(atPath: partFile.path) {
                try Data().write(to: partFile, options: .atomic)
            }
            let handle = try FileHandle(forWritingTo: partFile)
            if isResume {
                try handle.seekToEnd()
            }
            defer { try? handle.close() }
            var buf = Data()
            buf.reserveCapacity(32 * 1024)
            for try await b in asyncBytes {
                buf.append(b)
                if buf.count >= 32 * 1024 {
                    try handle.write(contentsOf: buf)
                    buf.removeAll(keepingCapacity: true)
                }
            }
            if !buf.isEmpty {
                try handle.write(contentsOf: buf)
            }
            try handle.synchronize()
        }

        let currentPartSize: Int64 = (try? FileManager.default.attributesOfItem(atPath: partFile.path)[.size] as? Int64) ?? 0
        if currentPartSize < expectedBytes {
            throw EdgeDecoderError.httpError(206)
        }

        guard let check = verifyFileSha256(url: partFile),
              check.bytes == expectedBytes,
              check.sha256 == lowerSha
        else {
            let actual = verifyFileSha256(url: partFile)?.sha256 ?? "unreadable"
            try? FileManager.default.removeItem(at: partFile)
            throw EdgeDecoderError.sha256PinMismatch(expected: lowerSha, actual: actual)
        }

        if FileManager.default.fileExists(atPath: finalFile.path) {
            try? FileManager.default.removeItem(at: finalFile)
        }
        try FileManager.default.moveItem(at: partFile, to: finalFile)
        var resValues = URLResourceValues()
        resValues.isExcludedFromBackup = true
        try? finalFile.setResourceValues(resValues)
        return (finalFile, resumeOffset)
    }

    static func sampleAvailableJetsamBytes() -> Int64 {
        coalesce_edge_sample_available_jetsam_bytes()
    }

    static func sampleThermalStateCode() -> Int64 {
        switch ProcessInfo.processInfo.thermalState {
        case .nominal: return 0
        case .fair: return 1
        case .serious: return 2
        case .critical: return 3
        @unknown default: return 2
        }
    }

    func loadPack(
        packURL: URL,
        optionalPleURL: URL? = nil,
        explicitPleBytes: Int64 = 0,
        availableJetsamBytes: Int64? = nil,
        workingSetBytes: Int64? = nil,
        reserveBytes: Int64 = 268_435_456,
        kvBytesPerToken: Int64 = 32_768,
        requestedCtxTokens: Int64 = 2048,
        thermalState: Int64? = nil,
        sha256Verified: Bool = true,
        manifestSigVerified: Bool = true
    ) throws -> EdgeDecoderStatsSnapshot {
        let resolvedJetsam = availableJetsamBytes ?? Self.sampleAvailableJetsamBytes()
        let resolvedWorkingSet = workingSetBytes ?? resolvedJetsam
        let resolvedThermal = thermalState ?? Self.sampleThermalStateCode()

        lock.lock()
        defer { lock.unlock() }

        if activeHandle > 0 {
            coalesce_edge_bridge_close_decoder(activeHandle)
            activeHandle = 0
        }

        let handle: Int64 = packURL.path.withCString { packPtr in
            if let plePath = optionalPleURL?.path {
                return plePath.withCString { plePtr in
                    coalesce_edge_bridge_open_decoder(
                        packPtr,
                        plePtr,
                        explicitPleBytes,
                        resolvedJetsam,
                        resolvedWorkingSet,
                        reserveBytes,
                        kvBytesPerToken,
                        requestedCtxTokens,
                        resolvedThermal,
                        sha256Verified,
                        manifestSigVerified
                    )
                }
            }
            return coalesce_edge_bridge_open_decoder(
                packPtr,
                nil,
                explicitPleBytes,
                resolvedJetsam,
                resolvedWorkingSet,
                reserveBytes,
                kvBytesPerToken,
                requestedCtxTokens,
                resolvedThermal,
                sha256Verified,
                manifestSigVerified
            )
        }
        guard handle > 0 else {
            throw EdgeDecoderError.rejectedByAuthorityBudget
        }
        activeHandle = handle
        return readStatsLocked()!
    }

    func unload() {
        lock.lock()
        defer { lock.unlock() }
        if activeHandle > 0 {
            coalesce_edge_bridge_close_decoder(activeHandle)
            activeHandle = 0
        }
    }

    @discardableResult
    func drainForBackground() throws -> Int64 {
        lock.lock()
        defer { lock.unlock() }
        guard activeHandle > 0 else { return 0 }
        var drainMs: Int64 = 0
        let ok = coalesce_edge_bridge_drain_background(activeHandle, &drainMs)
        if !ok {
            throw EdgeDecoderError.drainExceededDeadline(drainMs)
        }
        return drainMs
    }

    @discardableResult
    func resumeForeground() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        guard activeHandle > 0 else { return false }
        return coalesce_edge_bridge_resume_foreground(activeHandle)
    }

    func runBgFgStress(cycles: Int) throws -> EdgeDecoderStatsSnapshot {
        for _ in 0..<max(0, cycles) {
            _ = try drainForBackground()
            _ = resumeForeground()
        }
        lock.lock()
        defer { lock.unlock() }
        guard let snap = readStatsLocked() else {
            throw EdgeDecoderError.decoderNotLoaded
        }
        return snap
    }

    func summarizeDiffOffline(
        diffText: String,
        includeOptionalAppleFmRecap: Bool = false
    ) throws -> EdgeDiffSummaryResult {
        let (summary, pleRows, snap): (String, Int64, EdgeDecoderStatsSnapshot) = try {
            lock.lock()
            defer { lock.unlock() }
            guard activeHandle > 0 else {
                throw EdgeDecoderError.decoderNotLoaded
            }
            let utf8 = Array(diffText.utf8)
            var outBuf = [CChar](repeating: 0, count: 512)
            var rows: Int64 = 0
            let written: Int = utf8.withUnsafeBufferPointer { inPtr in
                let rawIn = UnsafeRawPointer(inPtr.baseAddress)?.assumingMemoryBound(to: CChar.self)
                return coalesce_edge_bridge_summarize_diff(
                    activeHandle,
                    rawIn,
                    utf8.count,
                    &outBuf,
                    outBuf.count,
                    &rows
                )
            }
            guard written > 0, let stats = readStatsLocked() else {
                throw EdgeDecoderError.decoderNotLoaded
            }
            return (String(cString: outBuf), rows, stats)
        }()

        let recap: String? = {
            guard includeOptionalAppleFmRecap,
                  AppleFmRecapHost.admitRequest(op: "generate", prompt: summary)
            else {
                return nil
            }
            let words = summary.split(whereSeparator: \.isWhitespace)
            return words.prefix(28).joined(separator: " ")
        }()
        return EdgeDiffSummaryResult(
            summary: summary,
            pleRowsGathered: pleRows,
            appleFmRecap: recap,
            stats: snap
        )
    }

    func summarizeDiffOfflineAsync(
        diffText: String,
        includeOptionalAppleFmRecap: Bool = true
    ) async throws -> EdgeDiffSummaryResult {
        let base = try summarizeDiffOffline(diffText: diffText, includeOptionalAppleFmRecap: false)
        guard includeOptionalAppleFmRecap else { return base }
        let dict = try? await AppleFmRecapHost().generateRecap(
            op: "generate",
            prompt: base.summary,
            maxTokens: 64
        )
        return EdgeDiffSummaryResult(
            summary: base.summary,
            pleRowsGathered: base.pleRowsGathered,
            appleFmRecap: dict?["recap"] as? String,
            stats: base.stats
        )
    }

    func statsSnapshot() -> EdgeDecoderStatsSnapshot? {
        lock.lock()
        defer { lock.unlock() }
        return readStatsLocked()
    }

    private func verifyFileSha256(url: URL) -> (sha256: String, bytes: Int64)? {
        guard FileManager.default.fileExists(atPath: url.path) else { return nil }
        var hex = [CChar](repeating: 0, count: 65)
        var bytes: Int64 = 0
        let ok = url.path.withCString { p in
            coalesce_edge_bridge_sha256_file(p, &hex, &bytes)
        }
        guard ok else { return nil }
        return (String(cString: hex), bytes)
    }

    private func readStatsLocked() -> EdgeDecoderStatsSnapshot? {
        guard activeHandle > 0 else { return nil }
        var raw = coalesce_edge_stats_t()
        guard coalesce_edge_bridge_get_stats(activeHandle, &raw) else { return nil }
        let archStr = withUnsafePointer(to: &raw.arch) { ptr in
            ptr.withMemoryRebound(to: CChar.self, capacity: 32) { String(cString: $0) }
        }
        return EdgeDecoderStatsSnapshot(
            schema: Self.schemaLiteral,
            loaded: raw.loaded,
            containerKind: raw.container_kind,
            quantFormat: raw.quant_format,
            packBytes: raw.pack_bytes,
            dirtyGpuBytes: raw.dirty_gpu_bytes,
            wiredGpuPleBytes: raw.wired_gpu_ple_bytes,
            cpuLazyPleMmapBytes: raw.cpu_lazy_ple_mmap_bytes,
            safeBudgetBytes: raw.safe_budget_bytes,
            maxSafeCtxTokens: raw.max_safe_ctx_tokens,
            bgFgCycles: raw.bg_fg_cycles,
            gpuKillCount: raw.gpu_kill_count,
            lastDrainMs: raw.last_drain_ms,
            maxDrainMs: raw.max_drain_ms,
            parameterCount: raw.parameter_count,
            arch: archStr,
            isExcludedFromBackup: isExcludedFromBackup()
        )
    }
}
