import Foundation

/// Native S1.5 Dragoon-Compact-300M (`DQ8V0001`, ARM64 NEON + GCD) coordinator for Standalone iOS Zeratul (`#15094`).
/// Discovers bundled `Dragoon/oa.dragoon.compact-300m.v3.q8.dq8` + `Zealot/zealot-bpe-32k.zbpe`
/// inside `Bundle.main`, caches the transposed `.dq8t` mmap sidecar in `Library/Caches/psionic-dragoon-cache`
/// (excluded from backup, read-only mmap after first boot), and compacts long tool outputs with
/// deterministic verbatim error retention before feeding them into S2.
final class OnDeviceDragoonHost: @unchecked Sendable {
    static let shared = OnDeviceDragoonHost()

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

    static func bundledModelURL() -> URL? {
        guard let resRoot = Bundle.main.resourceURL else { return nil }
        let url = resRoot
            .appendingPathComponent("Dragoon", isDirectory: true)
            .appendingPathComponent("oa.dragoon.compact-300m.v3.q8.dq8")
        return FileManager.default.fileExists(atPath: url.path) ? url : nil
    }

    static func bundledTokenizerURL() -> URL? {
        guard let resRoot = Bundle.main.resourceURL else { return nil }
        let url = resRoot
            .appendingPathComponent("Zealot", isDirectory: true)
            .appendingPathComponent("zealot-bpe-32k.zbpe")
        return FileManager.default.fileExists(atPath: url.path) ? url : nil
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
        guard let dq8 = Self.bundledModelURL(),
              let zbpe = Self.bundledTokenizerURL()
        else {
            stateLock.lock()
            lastErrorMessage = "Bundled Dragoon weights missing"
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
