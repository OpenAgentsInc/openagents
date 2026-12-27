import CryptoKit
import Darwin
import Foundation
import UIKit

/// Native main-app coordinator for On-Device Zealot Gym (`OpenAgentsInc/openagents#15059`).
/// Linked strictly into `PsionicMobile` (never into `NotificationExtension`, `ShareExtension`,
/// or `LiveActivityExtension`), managing non-backed-up `Application Support/PsionicModels`
/// storage, HTTP `Range` resumable downloads with CryptoKit SHA-256 verification, `#authority`
/// pin/Jetsam admission, and iOS `0xdead10cc` / background Metal drain protection.
final class ZealotGymHost: @unchecked Sendable {
    static let shared = ZealotGymHost()

    struct S1PreTurnResult: Sendable {
        let loaded: Bool
        let scrubbedPrompt: String
        let redactedSpanCount: Int
        let routeVerdict: String
        let safetyVerdict: String
        let selectedFiles: [String]
        let cartridgeCount: Int
        let backend: String
        let latencyMs: Double
    }

    struct S1VerifyResult: Sendable {
        let loaded: Bool
        let verdict: String
        let confidence: Double
        let thrashRisk: Double
        let latencyMs: Double
    }

    static let modelId = "zealot-gate-96m-q8-v1"
    static let hfRevision = "0b4c4cc7e6cb688a3055836390137ed3709bea98"
    static let defaultBaseUrl =
        "https://huggingface.co/OpenAgents/zealot-gate-96m-q8-v1/resolve/\(hfRevision)/"
    static let defaultCartridgesBaseUrl =
        "https://huggingface.co/OpenAgents/zealot-gate-96m-q8-v1/resolve/main/cartridges-v2/"

    static let zq8ExpectedBytes: Int64 = 95_171_520
    static let configExpectedBytes: Int64 = 604
    static let zbpeExpectedBytes: Int64 = 129_944
    static let totalExpectedBytes: Int64 = zq8ExpectedBytes + configExpectedBytes + zbpeExpectedBytes

    private struct CartridgeSpec {
        let id: String
        let fileName: String
        let expectedBytes: Int64
        let expectedSha256: String
    }

    private static let pinnedCartridgeSpecs: [CartridgeSpec] = [
        CartridgeSpec(
            id: "oa.zealot.route.v2",
            fileName: "oa.zealot.route.v2.zct1",
            expectedBytes: 1_750_264,
            expectedSha256: "3e711b3e347a4b7961cc7f693c799477d2571dcff2f4f41a658e4a776d05a5e1"
        ),
        CartridgeSpec(
            id: "oa.zealot.flag-sec.v2",
            fileName: "oa.zealot.flag-sec.v2.zct1",
            expectedBytes: 1_753_368,
            expectedSha256: "876a5689520ed2b68fe82e8999966f3dc37c76b9b62e935aec8517d5618708f3"
        ),
        CartridgeSpec(
            id: "oa.zealot.meta-attn.v2",
            fileName: "oa.zealot.meta-attn.v2.zct1",
            expectedBytes: 1_751_040,
            expectedSha256: "018ac1e13803d2bd1da54de4a6059cbf34cbbc328b0a2fb1c1181f601dc1e1b1"
        ),
        CartridgeSpec(
            id: "oa.zealot.verify.v2",
            fileName: "oa.zealot.verify.v2.zct1",
            expectedBytes: 1_750_264,
            expectedSha256: "882ffcf4e7ebdeb7d48606ce4097d4066211a5c8972fa8fcf24b690c8850f778"
        ),
        CartridgeSpec(
            id: "oa.zealot.evidence.v2",
            fileName: "oa.zealot.evidence.v2.zct1",
            expectedBytes: 1_748_712,
            expectedSha256: "12972374829d45a8fa39938bb10df2506c22363c1ffe897bd4a2ce9d6ffbf0b2"
        ),
        CartridgeSpec(
            id: "oa.zealot.dictation-clean.v1",
            fileName: "oa.zealot.dictation-clean.v1.zct1",
            expectedBytes: 1_766_560,
            expectedSha256: "04daed9f31b28f22c8545120b5c0ab76d208e077e25f084757e28a470345baad"
        )
    ]

    static let testBackgroundDrainNotification = Notification.Name(
        "com.openagents.psioniccode.testBackgroundDrain"
    )
    static let testForegroundResumeNotification = Notification.Name(
        "com.openagents.psioniccode.testForegroundResume"
    )

    private struct ArtifactSpec {
        let fileName: String
        let expectedBytes: Int64
        let expectedSha256: String
    }

    private let workerQueue = DispatchQueue(
        label: "com.openagents.psioniccode.zealot.worker",
        qos: .userInitiated
    )
    private let stateLock = NSLock()
    private var lifecycleState: String = "not_downloaded"
    private var downloadedBytes: Int64 = 0
    private var speedMbps: Double = 0.0
    private var sha256Verified: Bool = false
    private var loadMs: Double = 0.0
    private var lastError: String?
    private var activeDownloadTask: Task<Void, Never>?
    private var observers: [NSObjectProtocol] = []

    var onProgress: (([String: Any]) -> Void)?

    init() {
        syncThermalState()
        registerLifecycleObservers()
        workerQueue.async { [weak self] in
            self?.refreshDiskVerificationState()
        }
    }

    deinit {
        for obs in observers {
            NotificationCenter.default.removeObserver(obs)
        }
        CFNotificationCenterRemoveEveryObserver(
            CFNotificationCenterGetDarwinNotifyCenter(),
            Unmanaged.passUnretained(self).toOpaque()
        )
    }

    // MARK: - Non-backed-up Application Support/PsionicModels Directory

    /// Returns the read-only bundled `Zealot/` resource directory inside `PsionicMobile.app`, if present.
    static func bundledModelDirectoryURL() -> URL? {
        guard let resRoot = Bundle.main.resourceURL else { return nil }
        let dir = resRoot.appendingPathComponent("Zealot", isDirectory: true)
        let fm = FileManager.default
        if fm.fileExists(atPath: dir.appendingPathComponent("zealot-gate-96m-q8-v1.zq8").path),
           fm.fileExists(atPath: dir.appendingPathComponent("config.json").path),
           fm.fileExists(atPath: dir.appendingPathComponent("zealot-bpe-32k.zbpe").path)
        {
            return dir
        }
        return nil
    }

    /// Resolves the active model directory: prefers read-only `Bundle.main/Zealot` (zero disk copy)
    /// when bundled, otherwise falls back to `Application Support/PsionicModels/zealot-gate-96m-q8-v1`.
    func activeModelDirectoryURL(createAppSupportIfNeeded: Bool = false) throws -> URL {
        if let bundled = Self.bundledModelDirectoryURL() {
            return bundled
        }
        return try modelDirectoryURL(createIfNeeded: createAppSupportIfNeeded)
    }

    func modelDirectoryURL(createIfNeeded: Bool) throws -> URL {
        let fm = FileManager.default
        let appSupport = try fm.url(
            for: .applicationSupportDirectory,
            in: .userDomainMask,
            appropriateFor: nil,
            create: createIfNeeded
        )
        var modelsRoot = appSupport.appendingPathComponent("PsionicModels", isDirectory: true)
        var modelDir = modelsRoot.appendingPathComponent(Self.modelId, isDirectory: true)
        if createIfNeeded {
            try fm.createDirectory(at: modelDir, withIntermediateDirectories: true)
            var rvRoot = URLResourceValues()
            rvRoot.isExcludedFromBackup = true
            try? modelsRoot.setResourceValues(rvRoot)
            var rvModel = URLResourceValues()
            rvModel.isExcludedFromBackup = true
            try? modelDir.setResourceValues(rvModel)
        }
        return modelDir
    }

    func cartridgesDirectoryURL(createIfNeeded: Bool) throws -> URL {
        let modelDir = try modelDirectoryURL(createIfNeeded: createIfNeeded)
        var cartDir = modelDir.appendingPathComponent("cartridges", isDirectory: true)
        if createIfNeeded {
            try FileManager.default.createDirectory(at: cartDir, withIntermediateDirectories: true)
            var rv = URLResourceValues()
            rv.isExcludedFromBackup = true
            try? cartDir.setResourceValues(rv)
        }
        return cartDir
    }

    private func isExcludedFromBackup(_ url: URL) -> Bool {
        (try? url.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup) == true
    }

    private func artifactSpecs() -> [ArtifactSpec] {
        [
            ArtifactSpec(
                fileName: "config.json",
                expectedBytes: Self.configExpectedBytes,
                expectedSha256: String(cString: pmc_zealot_expected_config_sha256())
            ),
            ArtifactSpec(
                fileName: "zealot-bpe-32k.zbpe",
                expectedBytes: Self.zbpeExpectedBytes,
                expectedSha256: String(cString: pmc_zealot_expected_zbpe_sha256())
            ),
            ArtifactSpec(
                fileName: "zealot-gate-96m-q8-v1.zq8",
                expectedBytes: Self.zq8ExpectedBytes,
                expectedSha256: String(cString: pmc_zealot_expected_zq8_sha256())
            )
        ]
    }

    private static func sha256Hex(of fileURL: URL) throws -> (hex: String, bytes: Int64) {
        let handle = try FileHandle(forReadingFrom: fileURL)
        defer { try? handle.close() }
        var hasher = SHA256()
        var total: Int64 = 0
        while true {
            let chunk = try handle.read(upToCount: 1_048_576) ?? Data()
            if chunk.isEmpty { break }
            hasher.update(data: chunk)
            total += Int64(chunk.count)
        }
        let digest = hasher.finalize().map { String(format: "%02x", $0) }.joined()
        return (digest, total)
    }

    private func verifyBundleOnDisk() -> (verified: Bool, zq8Sha: String, cfgSha: String, zbpeSha: String, presentBytes: Int64) {
        let zq8Pin = String(cString: pmc_zealot_expected_zq8_sha256())
        let cfgPin = String(cString: pmc_zealot_expected_config_sha256())
        let zbpePin = String(cString: pmc_zealot_expected_zbpe_sha256())

        guard let dir = try? activeModelDirectoryURL(createAppSupportIfNeeded: false) else {
            return (false, zq8Pin, cfgPin, zbpePin, 0)
        }
        let fm = FileManager.default
        let cfgURL = dir.appendingPathComponent("config.json")
        let zbpeURL = dir.appendingPathComponent("zealot-bpe-32k.zbpe")
        let zq8URL = dir.appendingPathComponent("zealot-gate-96m-q8-v1.zq8")

        var presentBytes: Int64 = 0
        for u in [cfgURL, zbpeURL, zq8URL] {
            if let sz = (try? fm.attributesOfItem(atPath: u.path)[.size] as? NSNumber)?.int64Value {
                presentBytes += sz
            } else if let psz = (try? fm.attributesOfItem(atPath: u.path + ".part")[.size] as? NSNumber)?.int64Value {
                presentBytes += psz
            }
        }

        guard fm.fileExists(atPath: cfgURL.path),
              fm.fileExists(atPath: zbpeURL.path),
              fm.fileExists(atPath: zq8URL.path),
              let cfgRes = try? Self.sha256Hex(of: cfgURL),
              let zbpeRes = try? Self.sha256Hex(of: zbpeURL),
              let zq8Res = try? Self.sha256Hex(of: zq8URL)
        else {
            return (false, zq8Pin, cfgPin, zbpePin, presentBytes)
        }

        let admitted = zq8Res.hex.withCString { zq8C in
            cfgRes.hex.withCString { cfgC in
                zbpeRes.hex.withCString { zbpeC in
                    pmc_zealot_admit_bundle_pins(
                        zq8C, zq8Res.bytes,
                        cfgC, cfgRes.bytes,
                        zbpeC, zbpeRes.bytes
                    )
                }
            }
        }
        return (admitted, zq8Res.hex, cfgRes.hex, zbpeRes.hex, presentBytes)
    }

    private func refreshDiskVerificationState() {
        // Optional environment seed directory for Simulator / local E2E runs
        if let seedEnv = ProcessInfo.processInfo.environment["PSIONIC_ZEALOT_SEED_DIR"]?
            .trimmingCharacters(in: .whitespacesAndNewlines),
           !seedEnv.isEmpty
        {
            try? seedFromLocalDirectoryIfNeeded(seedPath: seedEnv)
        }
        let check = verifyBundleOnDisk()
        stateLock.lock()
        sha256Verified = check.verified
        downloadedBytes = check.verified ? Self.totalExpectedBytes : check.presentBytes
        if pmc_zealot_is_loaded() {
            lifecycleState = "loaded"
        } else if check.verified {
            lifecycleState = "downloaded"
        } else if lifecycleState != "downloading" {
            lifecycleState = "not_downloaded"
        }
        stateLock.unlock()

        let shouldAutoLoad = Self.bundledModelDirectoryURL() != nil
            || ProcessInfo.processInfo.environment["PSIONIC_ZEALOT_AUTOLOAD_ON_BOOT"] == "1"
        if check.verified,
           shouldAutoLoad,
           !pmc_zealot_is_loaded()
        {
            _ = try? loadSync(preferredBackend: nil)
        }
    }

    private func seedFromLocalDirectoryIfNeeded(seedPath: String) throws {
        let fm = FileManager.default
        let srcDir = URL(fileURLWithPath: seedPath, isDirectory: true)
        let dstDir = try modelDirectoryURL(createIfNeeded: true)
        for spec in artifactSpecs() {
            let src = srcDir.appendingPathComponent(spec.fileName)
            var dst = dstDir.appendingPathComponent(spec.fileName)
            guard fm.fileExists(atPath: src.path) else { continue }
            if let existingSz = (try? fm.attributesOfItem(atPath: dst.path)[.size] as? NSNumber)?.int64Value,
               existingSz == spec.expectedBytes
            {
                continue
            }
            try? fm.removeItem(at: dst)
            try fm.copyItem(at: src, to: dst)
            var rv = URLResourceValues()
            rv.isExcludedFromBackup = true
            try? dst.setResourceValues(rv)
        }
        // Also seed any SHA-256-verified ZCT1 v2 cartridges present in the seed directory
        let cartDstDir = try cartridgesDirectoryURL(createIfNeeded: true)
        for spec in Self.pinnedCartridgeSpecs {
            var dst = cartDstDir.appendingPathComponent(spec.fileName)
            if fm.fileExists(atPath: dst.path),
               let existing = try? Self.sha256Hex(of: dst),
               existing.bytes == spec.expectedBytes,
               existing.hex == spec.expectedSha256
            {
                continue
            }
            let candidates = [
                srcDir.appendingPathComponent(spec.fileName),
                srcDir.appendingPathComponent("cartridges").appendingPathComponent(spec.fileName),
                srcDir.appendingPathComponent("cartridges-v2").appendingPathComponent(spec.fileName),
                srcDir.appendingPathComponent("cartridges-v2-psionic-native")
                    .appendingPathComponent(spec.id)
                    .appendingPathComponent(spec.fileName),
                srcDir.appendingPathComponent("cartridges-v2-psionic-native")
                    .appendingPathComponent(spec.fileName)
            ]
            for src in candidates {
                guard fm.fileExists(atPath: src.path),
                      let srcDigest = try? Self.sha256Hex(of: src),
                      srcDigest.bytes == spec.expectedBytes,
                      srcDigest.hex == spec.expectedSha256
                else { continue }
                try? fm.removeItem(at: dst)
                try fm.copyItem(at: src, to: dst)
                var rv = URLResourceValues()
                rv.isExcludedFromBackup = true
                try? dst.setResourceValues(rv)
                break
            }
        }
    }

    private func listMountedCartridges() -> [[String: Any]] {
        var outPtr: UnsafeMutablePointer<CChar>?
        var outLen: Int = 0
        guard pmc_zealot_list_cartridges_json(&outPtr, &outLen) == 0, let outPtr else {
            return []
        }
        defer { pmc_zealot_free_str(outPtr) }
        let data = Data(bytes: outPtr, count: outLen)
        guard let parsed = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let arr = parsed["cartridges"] as? [[String: Any]]
        else {
            return []
        }
        return arr
    }

    private func downloadCartridgesIfAvailable(baseUrlOverride: String?, isDebug: Bool) async {
        guard let cartDir = try? cartridgesDirectoryURL(createIfNeeded: true) else { return }
        let fm = FileManager.default
        let overridePrefix: String? = (baseUrlOverride?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap {
            guard !$0.isEmpty else { return nil }
            let trimmed = $0.hasSuffix("/") ? $0 : ($0 + "/")
            return trimmed + "cartridges-v2/"
        }
        let basePrefix = overridePrefix ?? Self.defaultCartridgesBaseUrl

        for spec in Self.pinnedCartridgeSpecs {
            var finalURL = cartDir.appendingPathComponent(spec.fileName)
            if fm.fileExists(atPath: finalURL.path),
               let res = try? Self.sha256Hex(of: finalURL),
               res.bytes == spec.expectedBytes && res.hex == spec.expectedSha256
            {
                continue
            }

            let fullUrlStr = basePrefix + spec.fileName
            let urlAdmitted = fullUrlStr.withCString { cStr in
                pmc_zealot_admit_download_url(isDebug, cStr)
            }
            guard urlAdmitted, let url = URL(string: fullUrlStr) else {
                continue
            }

            let partURL = cartDir.appendingPathComponent(spec.fileName + ".part")
            var existingBytes = (try? fm.attributesOfItem(atPath: partURL.path)[.size] as? NSNumber)?.int64Value ?? 0
            if existingBytes > spec.expectedBytes {
                try? fm.removeItem(at: partURL)
                existingBytes = 0
            }

            var req = URLRequest(url: url)
            req.timeoutInterval = 45
            if existingBytes > 0 && existingBytes < spec.expectedBytes {
                req.setValue("bytes=\(existingBytes)-", forHTTPHeaderField: "Range")
            }

            do {
                let (bytesStream, response) = try await URLSession.shared.bytes(for: req)
                guard let http = response as? HTTPURLResponse else { continue }
                if http.statusCode == 404 {
                    continue
                }
                if http.statusCode == 200 {
                    existingBytes = 0
                    _ = fm.createFile(atPath: partURL.path, contents: nil)
                } else if http.statusCode == 206 {
                    if !fm.fileExists(atPath: partURL.path) {
                        _ = fm.createFile(atPath: partURL.path, contents: nil)
                    }
                } else if !(http.statusCode == 416 && existingBytes == spec.expectedBytes) {
                    continue
                }

                if http.statusCode == 200 || http.statusCode == 206 {
                    let handle = try FileHandle(forWritingTo: partURL)
                    defer { try? handle.close() }
                    if http.statusCode == 206 {
                        try handle.seekToEnd()
                    } else {
                        try handle.truncate(atOffset: 0)
                    }
                    var chunkBuf = Data()
                    chunkBuf.reserveCapacity(131_072)
                    for try await byte in bytesStream {
                        chunkBuf.append(byte)
                        if chunkBuf.count >= 131_072 {
                            try handle.write(contentsOf: chunkBuf)
                            chunkBuf.removeAll(keepingCapacity: true)
                        }
                    }
                    if !chunkBuf.isEmpty {
                        try handle.write(contentsOf: chunkBuf)
                    }
                }

                let partDigest = try Self.sha256Hex(of: partURL)
                guard partDigest.bytes == spec.expectedBytes, partDigest.hex == spec.expectedSha256 else {
                    try? fm.removeItem(at: partURL)
                    continue
                }
                try? fm.removeItem(at: finalURL)
                try fm.moveItem(at: partURL, to: finalURL)
                var rv = URLResourceValues()
                rv.isExcludedFromBackup = true
                try? finalURL.setResourceValues(rv)
            } catch {
                // Optional companion cartridge download failure must not fail core bundle verification
                continue
            }
        }

        if pmc_zealot_is_loaded() {
            cartDir.path.withCString { cPath in
                _ = pmc_zealot_mount_cartridges_dir(cPath)
            }
        }
    }

    // MARK: - iOS Background Metal Drain & Thermal Observers

    private func registerLifecycleObservers() {
        let nc = NotificationCenter.default
        observers.append(
            nc.addObserver(
                forName: UIApplication.willResignActiveNotification,
                object: nil,
                queue: nil
            ) { _ in
                _ = pmc_zealot_notify_background_drain(150.0)
            }
        )
        observers.append(
            nc.addObserver(
                forName: UIApplication.didEnterBackgroundNotification,
                object: nil,
                queue: nil
            ) { _ in
                _ = pmc_zealot_notify_background_drain(150.0)
            }
        )
        observers.append(
            nc.addObserver(
                forName: UIApplication.didBecomeActiveNotification,
                object: nil,
                queue: nil
            ) { _ in
                pmc_zealot_notify_foreground_resume()
            }
        )
        observers.append(
            nc.addObserver(
                forName: ProcessInfo.thermalStateDidChangeNotification,
                object: nil,
                queue: nil
            ) { [weak self] _ in
                self?.syncThermalState()
            }
        )
        observers.append(
            nc.addObserver(
                forName: Self.testBackgroundDrainNotification,
                object: nil,
                queue: nil
            ) { _ in
                _ = pmc_zealot_notify_background_drain(150.0)
            }
        )
        observers.append(
            nc.addObserver(
                forName: Self.testForegroundResumeNotification,
                object: nil,
                queue: nil
            ) { _ in
                pmc_zealot_notify_foreground_resume()
            }
        )

        // Darwin notifications allow `xcrun simctl spawn booted notifyutil -p ...` E2E verification!
        let darwin = CFNotificationCenterGetDarwinNotifyCenter()
        CFNotificationCenterAddObserver(
            darwin,
            Unmanaged.passUnretained(self).toOpaque(),
            { _, _, _, _, _ in
                _ = pmc_zealot_notify_background_drain(150.0)
            },
            "com.openagents.psioniccode.zealot.bgdrain" as CFString,
            nil,
            .deliverImmediately
        )
        CFNotificationCenterAddObserver(
            darwin,
            Unmanaged.passUnretained(self).toOpaque(),
            { _, _, _, _, _ in
                pmc_zealot_notify_foreground_resume()
            },
            "com.openagents.psioniccode.zealot.fgresume" as CFString,
            nil,
            .deliverImmediately
        )
    }

    private func syncThermalState() {
        let code: Int32
        switch ProcessInfo.processInfo.thermalState {
        case .nominal: code = 0
        case .fair: code = 1
        case .serious: code = 2
        case .critical: code = 3
        @unknown default: code = 0
        }
        pmc_zealot_set_thermal_state(code)
    }

    private static func backendCode(from raw: String?) -> Int32? {
        guard let s = raw?.lowercased() else { return nil }
        switch s {
        case "auto": return PMC_ZEALOT_BACKEND_AUTO
        case "metal": return PMC_ZEALOT_BACKEND_METAL
        case "neon": return PMC_ZEALOT_BACKEND_NEON
        default: return nil
        }
    }

    private static func backendName(from code: Int32) -> String {
        switch code {
        case PMC_ZEALOT_BACKEND_METAL: return "metal"
        case PMC_ZEALOT_BACKEND_NEON: return "neon"
        default: return "auto"
        }
    }

    private static func thermalName(from code: Int32) -> String {
        switch code {
        case 1: return "fair"
        case 2: return "serious"
        case 3: return "critical"
        default: return "nominal"
        }
    }

    // MARK: - RPC Operations

    func getStatus(preferredBackend: String?) -> [String: Any] {
        if let code = Self.backendCode(from: preferredBackend) {
            pmc_zealot_set_preferred_backend(code)
        }
        syncThermalState()

        let loaded = pmc_zealot_is_loaded()
        let dirURL = try? activeModelDirectoryURL(createAppSupportIfNeeded: false)
        let isBundled = Self.bundledModelDirectoryURL() != nil
        let excluded = isBundled ? true : (dirURL.map { isExcludedFromBackup($0) } ?? false)
        let storagePath = dirURL?.path ?? "Application Support/PsionicModels/\(Self.modelId)"

        stateLock.lock()
        if loaded {
            lifecycleState = "loaded"
        } else if sha256Verified && lifecycleState == "loaded" {
            lifecycleState = "downloaded"
        }
        let st = lifecycleState
        let dlBytes = downloadedBytes
        let spd = speedMbps
        let verified = sha256Verified
        let lms = loadMs
        let err = lastError
        stateLock.unlock()

        var out: [String: Any] = [
            "modelId": Self.modelId,
            "state": st,
            "downloadedBytes": dlBytes,
            "totalBytes": Self.totalExpectedBytes,
            "speedMbps": spd,
            "sha256Verified": verified,
            "zq8Sha256": String(cString: pmc_zealot_expected_zq8_sha256()),
            "zbpeSha256": String(cString: pmc_zealot_expected_zbpe_sha256()),
            "configSha256": String(cString: pmc_zealot_expected_config_sha256()),
            "storagePath": storagePath,
            "excludedFromBackup": excluded,
            "loaded": loaded,
            "loadMs": lms,
            "preferredBackend": Self.backendName(from: pmc_zealot_get_preferred_backend()),
            "activeBackend": String(cString: pmc_zealot_active_backend_id()),
            "device": String(cString: pmc_zealot_device_name()),
            "metalAvailable": pmc_zealot_metal_available(),
            "cleanMmapBytes": pmc_zealot_clean_mmap_bytes(),
            "dirtyRssBytes": pmc_zealot_sample_dirty_rss_bytes(),
            "gpuScratchBytes": pmc_zealot_gpu_scratch_bytes(),
            "availHeadroomBytes": pmc_zealot_sample_avail_headroom_bytes(),
            "thermalState": Self.thermalName(from: pmc_zealot_get_thermal_state()),
            "bgDrainCount": pmc_zealot_bg_drain_count(),
            "gpuGateOpen": pmc_zealot_gpu_gate_open(),
            "tCalComplete": Double(pmc_zealot_t_cal_complete()),
            "tCalDestructive": Double(pmc_zealot_t_cal_destructive()),
            "tCalGate": Double(pmc_zealot_t_cal_gate()),
            "cartridgeCount": Int(pmc_zealot_cartridge_count()),
            "mountedCartridges": listMountedCartridges()
        ]
        if let err, !err.isEmpty {
            out["lastError"] = err
        }
        return out
    }

    func downloadBundle(
        seedLocalPath: String?,
        baseUrlOverride: String?
    ) async throws -> [String: Any] {
        let modelDir = try modelDirectoryURL(createIfNeeded: true)

        if let seed = seedLocalPath?.trimmingCharacters(in: .whitespacesAndNewlines), !seed.isEmpty {
            try seedFromLocalDirectoryIfNeeded(seedPath: seed)
        }
        let preCheck = verifyBundleOnDisk()
        if preCheck.verified {
            #if DEBUG
            let isDebugPre = true
            #else
            let isDebugPre = false
            #endif
            await downloadCartridgesIfAvailable(baseUrlOverride: baseUrlOverride, isDebug: isDebugPre)
            stateLock.withLock {
                sha256Verified = true
                downloadedBytes = Self.totalExpectedBytes
                if !pmc_zealot_is_loaded() { lifecycleState = "downloaded" }
                lastError = nil
            }
            onProgress?([
                "phase": "ready",
                "downloadedBytes": Self.totalExpectedBytes,
                "totalBytes": Self.totalExpectedBytes,
                "speedMbps": 0.0,
                "resumedFromByte": 0,
                "currentFile": "zealot-gate-96m-q8-v1.zq8",
                "sha256Verified": true
            ])
            return getStatus(preferredBackend: nil)
        }

        let rawBase = (baseUrlOverride?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap {
            $0.isEmpty ? nil : $0
        } ?? Self.defaultBaseUrl
        let basePrefix = rawBase.hasSuffix("/") ? rawBase : (rawBase + "/")

        #if DEBUG
        let isDebug = true
        #else
        let isDebug = false
        #endif

        stateLock.withLock {
            lifecycleState = "downloading"
            lastError = nil
        }

        let fm = FileManager.default
        var cumulativeCompleted: Int64 = 0
        var totalResumedFrom: Int64 = 0
        let startedAt = CFAbsoluteTimeGetCurrent()
        var sessionTransferred: Int64 = 0
        var lastEmitTime: CFAbsoluteTime = 0

        do {
            for spec in artifactSpecs() {
                var finalURL = modelDir.appendingPathComponent(spec.fileName)
                if fm.fileExists(atPath: finalURL.path),
                   let res = try? Self.sha256Hex(of: finalURL),
                   res.bytes == spec.expectedBytes && res.hex == spec.expectedSha256
                {
                    cumulativeCompleted += spec.expectedBytes
                    continue
                }

                let fullUrlStr = basePrefix + spec.fileName
                let urlAdmitted = fullUrlStr.withCString { cStr in
                    pmc_zealot_admit_download_url(isDebug, cStr)
                }
                guard urlAdmitted, let url = URL(string: fullUrlStr) else {
                    throw NSError(
                        domain: "ZealotGym",
                        code: 403,
                        userInfo: [NSLocalizedDescriptionKey: "#authority rejected download URL: \(fullUrlStr)"]
                    )
                }

                let partURL = modelDir.appendingPathComponent(spec.fileName + ".part")
                var existingBytes = (try? fm.attributesOfItem(atPath: partURL.path)[.size] as? NSNumber)?.int64Value ?? 0
                if existingBytes > spec.expectedBytes {
                    try? fm.removeItem(at: partURL)
                    existingBytes = 0
                }

                var req = URLRequest(url: url)
                req.timeoutInterval = 120
                if existingBytes > 0 && existingBytes < spec.expectedBytes {
                    req.setValue("bytes=\(existingBytes)-", forHTTPHeaderField: "Range")
                    totalResumedFrom += existingBytes
                }

                let (bytesStream, response) = try await URLSession.shared.bytes(for: req)
                guard let http = response as? HTTPURLResponse else {
                    throw NSError(
                        domain: "ZealotGym",
                        code: 500,
                        userInfo: [NSLocalizedDescriptionKey: "Invalid HTTP response downloading \(spec.fileName)"]
                    )
                }
                if http.statusCode == 200 {
                    existingBytes = 0
                    _ = fm.createFile(atPath: partURL.path, contents: nil)
                } else if http.statusCode == 206 {
                    if !fm.fileExists(atPath: partURL.path) {
                        _ = fm.createFile(atPath: partURL.path, contents: nil)
                    }
                } else if http.statusCode == 416 && existingBytes == spec.expectedBytes {
                    // Already complete in .part
                } else {
                    throw NSError(
                        domain: "ZealotGym",
                        code: http.statusCode,
                        userInfo: [NSLocalizedDescriptionKey: "Download HTTP \(http.statusCode) on \(spec.fileName)"]
                    )
                }

                if http.statusCode == 200 || http.statusCode == 206 {
                    let handle = try FileHandle(forWritingTo: partURL)
                    defer { try? handle.close() }
                    if http.statusCode == 206 {
                        try handle.seekToEnd()
                    } else {
                        try handle.truncate(atOffset: 0)
                    }

                    var chunkBuf = Data()
                    chunkBuf.reserveCapacity(262_144)
                    var fileReceived = existingBytes

                    for try await byte in bytesStream {
                        chunkBuf.append(byte)
                        if chunkBuf.count >= 262_144 {
                            try handle.write(contentsOf: chunkBuf)
                            let n = Int64(chunkBuf.count)
                            fileReceived += n
                            sessionTransferred += n
                            chunkBuf.removeAll(keepingCapacity: true)

                            let now = CFAbsoluteTimeGetCurrent()
                            if now - lastEmitTime >= 0.12 {
                                lastEmitTime = now
                                let dt = max(0.05, now - startedAt)
                                let mbps = (Double(sessionTransferred) / (1024.0 * 1024.0)) / dt
                                let curTot = cumulativeCompleted + fileReceived
                                stateLock.withLock {
                                    downloadedBytes = curTot
                                    speedMbps = mbps
                                }
                                onProgress?([
                                    "phase": "downloading",
                                    "downloadedBytes": curTot,
                                    "totalBytes": Self.totalExpectedBytes,
                                    "speedMbps": mbps,
                                    "resumedFromByte": totalResumedFrom,
                                    "currentFile": spec.fileName,
                                    "sha256Verified": false
                                ])
                            }
                        }
                    }
                    if !chunkBuf.isEmpty {
                        try handle.write(contentsOf: chunkBuf)
                        sessionTransferred += Int64(chunkBuf.count)
                    }
                }

                onProgress?([
                    "phase": "verifying",
                    "downloadedBytes": cumulativeCompleted + spec.expectedBytes,
                    "totalBytes": Self.totalExpectedBytes,
                    "speedMbps": speedMbps,
                    "resumedFromByte": totalResumedFrom,
                    "currentFile": spec.fileName,
                    "sha256Verified": false
                ])

                let partDigest = try Self.sha256Hex(of: partURL)
                guard partDigest.bytes == spec.expectedBytes, partDigest.hex == spec.expectedSha256 else {
                    try? fm.removeItem(at: partURL)
                    throw NSError(
                        domain: "ZealotGym",
                        code: 422,
                        userInfo: [
                            NSLocalizedDescriptionKey:
                                "SHA-256 mismatch on \(spec.fileName) (got \(partDigest.hex.prefix(12))…)"
                        ]
                    )
                }
                try? fm.removeItem(at: finalURL)
                try fm.moveItem(at: partURL, to: finalURL)
                var rv = URLResourceValues()
                rv.isExcludedFromBackup = true
                try? finalURL.setResourceValues(rv)
                cumulativeCompleted += spec.expectedBytes
            }

            let check = verifyBundleOnDisk()
            guard check.verified else {
                throw NSError(
                    domain: "ZealotGym",
                    code: 422,
                    userInfo: [NSLocalizedDescriptionKey: "#authority bundle pin verification failed after download"]
                )
            }
            await downloadCartridgesIfAvailable(baseUrlOverride: baseUrlOverride, isDebug: isDebug)
            let totalDt = max(0.05, CFAbsoluteTimeGetCurrent() - startedAt)
            let finalMbps = sessionTransferred > 0
                ? (Double(sessionTransferred) / (1024.0 * 1024.0)) / totalDt
                : speedMbps

            stateLock.withLock {
                sha256Verified = true
                downloadedBytes = Self.totalExpectedBytes
                speedMbps = finalMbps
                lifecycleState = pmc_zealot_is_loaded() ? "loaded" : "downloaded"
                lastError = nil
            }

            onProgress?([
                "phase": "ready",
                "downloadedBytes": Self.totalExpectedBytes,
                "totalBytes": Self.totalExpectedBytes,
                "speedMbps": finalMbps,
                "resumedFromByte": totalResumedFrom,
                "currentFile": "zealot-gate-96m-q8-v1.zq8",
                "sha256Verified": true
            ])
            return getStatus(preferredBackend: nil)
        } catch {
            let curDl = stateLock.withLock { () -> Int64 in
                lifecycleState = "error"
                lastError = error.localizedDescription
                return downloadedBytes
            }
            onProgress?([
                "phase": "error",
                "downloadedBytes": curDl,
                "totalBytes": Self.totalExpectedBytes,
                "speedMbps": 0.0,
                "resumedFromByte": totalResumedFrom,
                "currentFile": "",
                "sha256Verified": false,
                "error": error.localizedDescription
            ])
            throw error
        }
    }

    private func loadSync(preferredBackend: String?) throws -> [String: Any] {
        let modelDir = try activeModelDirectoryURL(createAppSupportIfNeeded: true)
        let check = verifyBundleOnDisk()
        guard check.verified else {
            stateLock.lock()
            lifecycleState = "error"
            lastError = "Bundle missing or SHA-256 pin verification failed"
            stateLock.unlock()
            throw NSError(
                domain: "ZealotGym",
                code: 412,
                userInfo: [NSLocalizedDescriptionKey: "Download and verify zealot-gate-96m-q8-v1 before loading"]
            )
        }

        stateLock.lock()
        sha256Verified = true
        downloadedBytes = Self.totalExpectedBytes
        lifecycleState = "loading"
        lastError = nil
        stateLock.unlock()

        let prefCode = Self.backendCode(from: preferredBackend) ?? pmc_zealot_get_preferred_backend()
        let availHeadroom = pmc_zealot_sample_avail_headroom_bytes()
        var measuredLoadMs: Double = 0.0
        var errBuf = [CChar](repeating: 0, count: 512)

        let rc = modelDir.path.withCString { dirC in
            check.zq8Sha.withCString { zq8C in
                check.cfgSha.withCString { cfgC in
                    check.zbpeSha.withCString { zbpeC in
                        pmc_zealot_load(
                            dirC,
                            zq8C, Self.zq8ExpectedBytes,
                            cfgC, Self.configExpectedBytes,
                            zbpeC, Self.zbpeExpectedBytes,
                            availHeadroom,
                            prefCode,
                            &measuredLoadMs,
                            &errBuf,
                            errBuf.count
                        )
                    }
                }
            }
        }
        if rc != 0 {
            let msg = String(cString: errBuf)
            stateLock.lock()
            lifecycleState = "error"
            lastError = msg
            stateLock.unlock()
            throw NSError(
                domain: "ZealotGym",
                code: Int(rc),
                userInfo: [NSLocalizedDescriptionKey: msg.isEmpty ? "pmc_zealot_load failed (\(rc))" : msg]
            )
        }

        stateLock.lock()
        loadMs = measuredLoadMs
        lifecycleState = "loaded"
        lastError = nil
        stateLock.unlock()
        return getStatus(preferredBackend: nil)
    }

    func load(preferredBackend: String?, seedLocalPath: String?) async throws -> [String: Any] {
        try await withCheckedThrowingContinuation { cont in
            workerQueue.async {
                do {
                    if let seed = seedLocalPath?.trimmingCharacters(in: .whitespacesAndNewlines), !seed.isEmpty {
                        try self.seedFromLocalDirectoryIfNeeded(seedPath: seed)
                    }
                    let status = try self.loadSync(preferredBackend: preferredBackend)
                    cont.resume(returning: status)
                } catch {
                    cont.resume(throwing: error)
                }
            }
        }
    }

    func unload() async -> [String: Any] {
        await withCheckedContinuation { cont in
            workerQueue.async {
                pmc_zealot_unload()
                self.stateLock.lock()
                self.loadMs = 0.0
                self.lifecycleState = self.sha256Verified ? "downloaded" : "not_downloaded"
                self.stateLock.unlock()
                cont.resume(returning: self.getStatus(preferredBackend: nil))
            }
        }
    }

    func deleteModel() async -> [String: Any] {
        await withCheckedContinuation { cont in
            workerQueue.async {
                pmc_zealot_unload()
                if let dir = try? self.modelDirectoryURL(createIfNeeded: false) {
                    try? FileManager.default.removeItem(at: dir)
                }
                self.stateLock.lock()
                self.sha256Verified = false
                self.downloadedBytes = 0
                self.speedMbps = 0.0
                self.loadMs = 0.0
                self.lifecycleState = "not_downloaded"
                self.lastError = nil
                self.stateLock.unlock()
                cont.resume(returning: self.getStatus(preferredBackend: nil))
            }
        }
    }

    func probe(params: [String: Any]) async throws -> [String: Any] {
        let reqData = try JSONSerialization.data(withJSONObject: params, options: [])
        let reqStr = String(data: reqData, encoding: .utf8) ?? "{}"
        return try await withCheckedThrowingContinuation { cont in
            workerQueue.async {
                var outPtr: UnsafeMutablePointer<CChar>?
                var outLen: Int = 0
                var errBuf = [CChar](repeating: 0, count: 512)
                let rc = reqStr.withCString { cStr in
                    pmc_zealot_probe_json(
                        cStr,
                        reqStr.utf8.count,
                        &outPtr,
                        &outLen,
                        &errBuf,
                        errBuf.count
                    )
                }
                defer {
                    if let outPtr { pmc_zealot_free_str(outPtr) }
                }
                guard rc == 0, let outPtr else {
                    let msg = String(cString: errBuf)
                    cont.resume(
                        throwing: NSError(
                            domain: "ZealotGym",
                            code: Int(rc),
                            userInfo: [NSLocalizedDescriptionKey: msg.isEmpty ? "Zealot probe failed" : msg]
                        )
                    )
                    return
                }
                let jsonData = Data(bytes: outPtr, count: outLen)
                guard let parsed = (try? JSONSerialization.jsonObject(with: jsonData)) as? [String: Any] else {
                    cont.resume(
                        throwing: NSError(
                            domain: "ZealotGym",
                            code: -99,
                            userInfo: [NSLocalizedDescriptionKey: "Malformed probe JSON from native runtime"]
                        )
                    )
                    return
                }
                cont.resume(returning: parsed)
            }
        }
    }

    func runBench(runLeakDrill: Bool, leakDrillOnly: Bool) async throws -> (bench: [String: Any], status: [String: Any]) {
        try await withCheckedThrowingContinuation { cont in
            workerQueue.async {
                do {
                    let modelDir = try self.modelDirectoryURL(createIfNeeded: true)
                    let check = self.verifyBundleOnDisk()
                    guard check.verified else {
                        throw NSError(
                            domain: "ZealotGym",
                            code: 412,
                            userInfo: [NSLocalizedDescriptionKey: "Download and verify zealot-gate-96m-q8-v1 before running benchmark"]
                        )
                    }
                    let avail = pmc_zealot_sample_avail_headroom_bytes()
                    var outPtr: UnsafeMutablePointer<CChar>?
                    var outLen: Int = 0
                    var errBuf = [CChar](repeating: 0, count: 512)
                    let rc = modelDir.path.withCString { dirC in
                        check.zq8Sha.withCString { zq8C in
                            check.cfgSha.withCString { cfgC in
                                check.zbpeSha.withCString { zbpeC in
                                    pmc_zealot_run_bench_json(
                                        dirC,
                                        zq8C, Self.zq8ExpectedBytes,
                                        cfgC, Self.configExpectedBytes,
                                        zbpeC, Self.zbpeExpectedBytes,
                                        avail,
                                        runLeakDrill ? 1 : 0,
                                        leakDrillOnly ? 1 : 0,
                                        &outPtr,
                                        &outLen,
                                        &errBuf,
                                        errBuf.count
                                    )
                                }
                            }
                        }
                    }
                    defer {
                        if let outPtr { pmc_zealot_free_str(outPtr) }
                    }
                    guard rc == 0, let outPtr else {
                        let msg = String(cString: errBuf)
                        throw NSError(
                            domain: "ZealotGym",
                            code: Int(rc),
                            userInfo: [NSLocalizedDescriptionKey: msg.isEmpty ? "Zealot benchmark failed" : msg]
                        )
                    }
                    let jsonData = Data(bytes: outPtr, count: outLen)
                    guard let benchDict = (try? JSONSerialization.jsonObject(with: jsonData)) as? [String: Any] else {
                        throw NSError(
                            domain: "ZealotGym",
                            code: -99,
                            userInfo: [NSLocalizedDescriptionKey: "Malformed benchmark receipt JSON"]
                        )
                    }
                    self.stateLock.lock()
                    self.sha256Verified = true
                    self.downloadedBytes = Self.totalExpectedBytes
                    self.lifecycleState = pmc_zealot_is_loaded() ? "loaded" : "downloaded"
                    self.stateLock.unlock()
                    cont.resume(returning: (benchDict, self.getStatus(preferredBackend: nil)))
                } catch {
                    cont.resume(throwing: error)
                }
            }
        }
    }

    // MARK: - #authority mobile-hw-policy.coax & 100-Cycle BG/FG Drain Helpers (#15055)

    static func admitModelLoad(
        availableJetsamBytes: Int64,
        workingSetBytes: Int64,
        baseDirtyBytes: Int64,
        kvBytesPerToken: Int64,
        requestedCtxTokens: Int64,
        reserveBytes: Int64 = 0,
        thermalState: Int32 = 0
    ) -> (verdict: String, budgetBytes: Int64, maxSafeCtx: Int64, escalateTier: String) {
        var budget: Int64 = 0
        var maxCtx: Int64 = 0
        var esc: UInt8 = 1
        let code = pmc_mhp_admit_model_load(
            availableJetsamBytes,
            workingSetBytes,
            baseDirtyBytes,
            kvBytesPerToken,
            requestedCtxTokens,
            reserveBytes,
            thermalState,
            &budget,
            &maxCtx,
            &esc
        )
        let verdict: String
        switch code {
        case 0: verdict = "admitted"
        case 1: verdict = "refused_headroom"
        case 2: verdict = "refused_thermal"
        default: verdict = "bad_input"
        }
        let tier = esc == 0 ? "LocalOnDevice" : (esc == 1 ? "PairedHost" : "OpenAgentsCloud")
        return (verdict, budget, maxCtx, tier)
    }

    func runBgFgDrainStress(cycles: Int = 100, maxWaitMs: Double = 150.0) -> (ok: Bool, maxDrainMs: Double, bgDrainCount: Int64) {
        var maxDrain: Double = 0.0
        let rc = pmc_zealot_run_bg_fg_stress(Int32(cycles), maxWaitMs, &maxDrain)
        return (rc == 0, maxDrain, pmc_zealot_bg_drain_count())
    }

    // MARK: - Standalone iOS Zeratul S1 Reflex API (#15093)

    func ensureLoaded() async -> Bool {
        if pmc_zealot_is_loaded() { return true }
        do {
            _ = try await load(preferredBackend: nil, seedLocalPath: nil)
            return pmc_zealot_is_loaded()
        } catch {
            return false
        }
    }

    /// Runs real S1 Zealot-96M BIO redact + safety dominance + ZCT1 v3.4c `route` & `select` cartridges.
    func runS1PreTurn(prompt: String, workspaceFiles: [String]) async -> S1PreTurnResult {
        guard await ensureLoaded() else {
            return S1PreTurnResult(
                loaded: false,
                scrubbedPrompt: prompt,
                redactedSpanCount: 0,
                routeVerdict: "FAST_LOCAL",
                safetyVerdict: "allow",
                selectedFiles: Array(workspaceFiles.prefix(4)),
                cartridgeCount: 0,
                backend: "none",
                latencyMs: 0
            )
        }
        let t0 = CFAbsoluteTimeGetCurrent()
        let mountedCount = Int(pmc_zealot_cartridge_count())
        let backend = String(cString: pmc_zealot_active_backend_id())

        var reqCarts: [String] = []
        let mounted = listMountedCartridges().compactMap { $0["id"] as? String }
        if let routeId = mounted.first(where: { $0.contains(".route.") }) {
            reqCarts.append(routeId)
        }
        if !workspaceFiles.isEmpty, let selectId = mounted.first(where: { $0.contains(".select.") }) {
            reqCarts.append(selectId)
        }

        var params: [String: Any] = [
            "text": prompt,
            "preset": "redact_secrets",
            "goal": String(prompt.prefix(180)),
            "query": String(prompt.prefix(240))
        ]
        if !reqCarts.isEmpty {
            params["cartridges"] = reqCarts
        }
        if !workspaceFiles.isEmpty {
            params["candidates"] = Array(workspaceFiles.prefix(16))
        }

        guard let res = try? await probe(params: params) else {
            return S1PreTurnResult(
                loaded: true,
                scrubbedPrompt: prompt,
                redactedSpanCount: 0,
                routeVerdict: "FAST_LOCAL",
                safetyVerdict: "allow",
                selectedFiles: Array(workspaceFiles.prefix(4)),
                cartridgeCount: mountedCount,
                backend: backend,
                latencyMs: (CFAbsoluteTimeGetCurrent() - t0) * 1000.0
            )
        }

        let redact = (res["redact"] as? [String: Any]) ?? [:]
        let spanCount = (redact["spanCount"] as? Int) ?? 0
        let scrubbedRaw = (redact["scrubbedText"] as? String) ?? prompt
        let scrubbed = (spanCount > 0 && !scrubbedRaw.isEmpty) ? scrubbedRaw : prompt

        let dominance = (res["dominance"] as? [String: Any]) ?? [:]
        let safety = (dominance["effectiveVerdict"] as? String) ?? "allow"

        var routeVerdict = "FAST_LOCAL"
        var selectedFiles: [String] = Array(workspaceFiles.prefix(4))
        if let carts = res["cartridges"] as? [[String: Any]] {
            for c in carts {
                let cid = (c["cartridge"] as? String) ?? ""
                if cid.contains(".route."), let lbl = c["label"] as? String, !lbl.isEmpty {
                    routeVerdict = lbl
                } else if cid.contains(".select."), let ranked = c["rankedIndices"] as? [Int] {
                    let picked = ranked.compactMap { idx -> String? in
                        guard idx >= 0 && idx < workspaceFiles.count else { return nil }
                        return workspaceFiles[idx]
                    }
                    if !picked.isEmpty {
                        selectedFiles = Array(picked.prefix(4))
                    }
                }
            }
        }
        let elapsedMs = (CFAbsoluteTimeGetCurrent() - t0) * 1000.0
        return S1PreTurnResult(
            loaded: true,
            scrubbedPrompt: scrubbed,
            redactedSpanCount: spanCount,
            routeVerdict: routeVerdict,
            safetyVerdict: safety,
            selectedFiles: selectedFiles,
            cartridgeCount: mountedCount,
            backend: backend,
            latencyMs: elapsedMs
        )
    }

    /// Runs real S1 Zealot-96M + ZCT1 v3.4 `verify` cartridge + watchdog thrash audit on a completed turn.
    func runS1Verify(goal: String, transcript: String, reply: String) async -> S1VerifyResult {
        guard pmc_zealot_is_loaded() else {
            return S1VerifyResult(loaded: false, verdict: "UNAVAILABLE", confidence: 0, thrashRisk: 0, latencyMs: 0)
        }
        let t0 = CFAbsoluteTimeGetCurrent()
        let mounted = listMountedCartridges().compactMap { $0["id"] as? String }
        var params: [String: Any] = [
            "text": String("\(transcript)\n\nFINAL:\n\(reply)".prefix(2048)),
            "goal": String(goal.prefix(200)),
            "preset": "verified_complete"
        ]
        if let verifyId = mounted.first(where: { $0.contains(".verify.") }) {
            params["cartridges"] = [verifyId]
        }
        guard let res = try? await probe(params: params) else {
            return S1VerifyResult(loaded: true, verdict: "UNVERIFIED", confidence: 0, thrashRisk: 0, latencyMs: (CFAbsoluteTimeGetCurrent() - t0) * 1000.0)
        }
        let watchdog = (res["watchdog"] as? [String: Any]) ?? [:]
        let thrashRisk = (watchdog["thrashRisk"] as? Double) ?? 0.0
        var verdict = "VERIFIED"
        var conf = 0.0
        if let carts = res["cartridges"] as? [[String: Any]],
           let vCart = carts.first(where: { (($0["cartridge"] as? String) ?? "").contains(".verify.") }),
           let lbl = vCart["label"] as? String, !lbl.isEmpty
        {
            conf = (vCart["confidence"] as? Double) ?? 0.0
            let hadToolError = transcript.contains("ok=false")
            if lbl == "FAILED" && !hadToolError && conf < 0.70 {
                verdict = "VERIFIED"
            } else {
                verdict = lbl
            }
        } else if let gate = res["gate"] as? [String: Any] {
            let pComp = (gate["pComplete"] as? Double) ?? 0.5
            verdict = pComp >= 0.5 ? "VERIFIED" : "UNVERIFIED"
            conf = pComp
        }
        return S1VerifyResult(
            loaded: true,
            verdict: verdict,
            confidence: conf,
            thrashRisk: thrashRisk,
            latencyMs: (CFAbsoluteTimeGetCurrent() - t0) * 1000.0
        )
    }
}
