import CryptoKit
import Foundation

/// High-throughput chunked HTTP `Range` resumable file downloader + streaming CryptoKit SHA-256
/// verifier for opt-in on-device model weights (`Application Support/PsionicModels`, excluded from backup).
/// Uses `URLSessionDataDelegate` chunk callbacks (64–256 KiB) rather than byte-by-byte async iteration
/// so 1+ GiB GGUF weights stream at full Wi-Fi wire speed with minimal CPU and ~1 MiB memory overhead.
enum PsionicRangeDownloader {
    static func sha256Hex(of fileURL: URL) throws -> (hex: String, bytes: Int64) {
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

    static func downloadFile(
        url: URL,
        destinationURL: URL,
        expectedBytes: Int64,
        expectedSha256: String,
        onProgress: (@Sendable (_ fileBytes: Int64, _ expectedBytes: Int64, _ mbps: Double, _ resumedFrom: Int64) -> Void)?
    ) async throws {
        let fm = FileManager.default
        let expectedLower = expectedSha256.lowercased()

        // Fast-path: already present & verified on disk
        if fm.fileExists(atPath: destinationURL.path),
           let existing = try? sha256Hex(of: destinationURL),
           existing.bytes == expectedBytes,
           existing.hex == expectedLower
        {
            onProgress?(expectedBytes, expectedBytes, 0.0, 0)
            return
        }

        let parent = destinationURL.deletingLastPathComponent()
        try fm.createDirectory(at: parent, withIntermediateDirectories: true)
        var parentRv = URLResourceValues()
        parentRv.isExcludedFromBackup = true
        var mutableParent = parent
        try? mutableParent.setResourceValues(parentRv)

        let partURL = URL(fileURLWithPath: destinationURL.path + ".part")
        var existingBytes = (try? fm.attributesOfItem(atPath: partURL.path)[.size] as? NSNumber)?.int64Value ?? 0
        if existingBytes > expectedBytes {
            try? fm.removeItem(at: partURL)
            existingBytes = 0
        }

        if existingBytes < expectedBytes {
            try await streamRangeToPartFile(
                url: url,
                partURL: partURL,
                existingBytes: existingBytes,
                expectedBytes: expectedBytes,
                onProgress: onProgress
            )
        }

        try Task.checkCancellation()
        let digest = try sha256Hex(of: partURL)
        guard digest.bytes == expectedBytes, digest.hex == expectedLower else {
            try? fm.removeItem(at: partURL)
            throw NSError(
                domain: "PsionicModelDownload",
                code: 422,
                userInfo: [
                    NSLocalizedDescriptionKey:
                        "SHA-256 mismatch on \(destinationURL.lastPathComponent) (got \(digest.hex.prefix(12))…)"
                ]
            )
        }

        try? fm.removeItem(at: destinationURL)
        try fm.moveItem(at: partURL, to: destinationURL)
        var dstRv = URLResourceValues()
        dstRv.isExcludedFromBackup = true
        var mutableDst = destinationURL
        try? mutableDst.setResourceValues(dstRv)
        onProgress?(expectedBytes, expectedBytes, 0.0, existingBytes)
    }

    private static func streamRangeToPartFile(
        url: URL,
        partURL: URL,
        existingBytes: Int64,
        expectedBytes: Int64,
        onProgress: (@Sendable (_ fileBytes: Int64, _ expectedBytes: Int64, _ mbps: Double, _ resumedFrom: Int64) -> Void)?
    ) async throws {
        final class Delegate: NSObject, URLSessionDataDelegate, @unchecked Sendable {
            let partURL: URL
            let expectedBytes: Int64
            let initialExistingBytes: Int64
            let onProgress: (@Sendable (Int64, Int64, Double, Int64) -> Void)?

            private let lock = NSLock()
            private var fileHandle: FileHandle?
            private var receivedBytes: Int64 = 0
            private var sessionBytes: Int64 = 0
            private var resumedFrom: Int64 = 0
            private let startedAt = CFAbsoluteTimeGetCurrent()
            private var lastEmitAt: CFAbsoluteTime = 0
            private var continuation: CheckedContinuation<Void, Error>?
            private var finished = false
            weak var activeTask: URLSessionDataTask?

            init(
                partURL: URL,
                expectedBytes: Int64,
                existingBytes: Int64,
                onProgress: (@Sendable (Int64, Int64, Double, Int64) -> Void)?
            ) {
                self.partURL = partURL
                self.expectedBytes = expectedBytes
                self.initialExistingBytes = existingBytes
                self.onProgress = onProgress
            }

            func attach(_ cont: CheckedContinuation<Void, Error>, task: URLSessionDataTask) {
                lock.lock()
                continuation = cont
                activeTask = task
                lock.unlock()
            }

            func cancel() {
                lock.lock()
                let t = activeTask
                lock.unlock()
                t?.cancel()
            }

            private func finish(with result: Result<Void, Error>) {
                lock.lock()
                guard !finished else {
                    lock.unlock()
                    return
                }
                finished = true
                let h = fileHandle
                fileHandle = nil
                let cont = continuation
                continuation = nil
                lock.unlock()
                try? h?.close()
                switch result {
                case .success: cont?.resume()
                case .failure(let err): cont?.resume(throwing: err)
                }
            }

            func urlSession(
                _ session: URLSession,
                dataTask: URLSessionDataTask,
                didReceive response: URLResponse,
                completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
            ) {
                guard let http = response as? HTTPURLResponse else {
                    completionHandler(.cancel)
                    finish(with: .failure(NSError(
                        domain: "PsionicModelDownload",
                        code: 500,
                        userInfo: [NSLocalizedDescriptionKey: "Invalid HTTP response"]
                    )))
                    return
                }
                let fm = FileManager.default
                if http.statusCode == 416 && initialExistingBytes == expectedBytes {
                    completionHandler(.cancel)
                    finish(with: .success(()))
                    return
                }
                guard http.statusCode == 200 || http.statusCode == 206 else {
                    completionHandler(.cancel)
                    finish(with: .failure(NSError(
                        domain: "PsionicModelDownload",
                        code: http.statusCode,
                        userInfo: [NSLocalizedDescriptionKey: "HTTP \(http.statusCode) downloading \(partURL.lastPathComponent)"]
                    )))
                    return
                }

                do {
                    if http.statusCode == 200 || !fm.fileExists(atPath: partURL.path) {
                        _ = fm.createFile(atPath: partURL.path, contents: nil)
                    }
                    let handle = try FileHandle(forWritingTo: partURL)
                    if http.statusCode == 206 {
                        try handle.seekToEnd()
                        lock.lock()
                        receivedBytes = initialExistingBytes
                        resumedFrom = initialExistingBytes
                        fileHandle = handle
                        lock.unlock()
                    } else {
                        try handle.truncate(atOffset: 0)
                        lock.lock()
                        receivedBytes = 0
                        resumedFrom = 0
                        fileHandle = handle
                        lock.unlock()
                    }
                    var partRv = URLResourceValues()
                    partRv.isExcludedFromBackup = true
                    var mutablePart = partURL
                    try? mutablePart.setResourceValues(partRv)
                    completionHandler(.allow)
                } catch {
                    completionHandler(.cancel)
                    finish(with: .failure(error))
                }
            }

            func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
                lock.lock()
                guard let handle = fileHandle, !finished else {
                    lock.unlock()
                    return
                }
                lock.unlock()
                do {
                    try handle.write(contentsOf: data)
                } catch {
                    dataTask.cancel()
                    finish(with: .failure(error))
                    return
                }
                let n = Int64(data.count)
                let now = CFAbsoluteTimeGetCurrent()
                var emitSnapshot: (Int64, Double, Int64)?
                lock.lock()
                receivedBytes += n
                sessionBytes += n
                if now - lastEmitAt >= 0.12 {
                    lastEmitAt = now
                    let dt = max(0.05, now - startedAt)
                    let mbps = (Double(sessionBytes) / (1024.0 * 1024.0)) / dt
                    emitSnapshot = (receivedBytes, mbps, resumedFrom)
                }
                lock.unlock()
                if let snap = emitSnapshot {
                    onProgress?(snap.0, expectedBytes, snap.1, snap.2)
                }
            }

            func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
                if let error {
                    let ns = error as NSError
                    if ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled {
                        finish(with: .failure(CancellationError()))
                    } else {
                        finish(with: .failure(error))
                    }
                } else {
                    finish(with: .success(()))
                }
            }
        }

        let delegate = Delegate(
            partURL: partURL,
            expectedBytes: expectedBytes,
            existingBytes: existingBytes,
            onProgress: onProgress
        )
        let cfg = URLSessionConfiguration.default
        cfg.timeoutIntervalForRequest = 60
        cfg.timeoutIntervalForResource = 3600
        let session = URLSession(configuration: cfg, delegate: delegate, delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }

        var req = URLRequest(url: url)
        req.timeoutInterval = 60
        if existingBytes > 0 && existingBytes < expectedBytes {
            req.setValue("bytes=\(existingBytes)-", forHTTPHeaderField: "Range")
        }

        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
                let task = session.dataTask(with: req)
                delegate.attach(cont, task: task)
                task.resume()
            }
        } onCancel: {
            delegate.cancel()
        }
    }
}

/// Opt-in pack coordinator for the dedicated Local Models download window.
/// Strictly opt-in: zero automatic downloads ever start without explicit user tap.
@MainActor
final class LocalModelsCoordinator {
    static let shared = LocalModelsCoordinator()

    enum PackId: Int, CaseIterable {
        case zealotS1 = 0
        case dragoonS15 = 1
        case qwen3S2 = 2

        var title: String {
            switch self {
            case .zealotS1: return "S1 Zealot 96M"
            case .dragoonS15: return "S1.5 Dragoon 300M"
            case .qwen3S2: return "S2 Qwen3 1.7B"
            }
        }

        var subtitle: String {
            switch self {
            case .zealotS1: return "Gate + 8 carts · 104 MB"
            case .dragoonS15: return "Context compactor · 291 MB"
            case .qwen3S2: return "Offline Metal LLM · 1.01 GB"
            }
        }

        var expectedBytes: Int64 {
            switch self {
            case .zealotS1: return ZealotGymHost.totalWithCartridgesBytes
            case .dragoonS15: return OnDeviceDragoonHost.totalExpectedBytes
            case .qwen3S2: return OnDeviceQwen3Host.expectedBytes
            }
        }
    }

    struct PackState {
        var installed: Bool = false
        var downloading: Bool = false
        var downloadedBytes: Int64 = 0
        var totalBytes: Int64 = 0
        var speedMbps: Double = 0
        var error: String?

        var progressFraction: Float {
            if installed { return 1.0 }
            guard totalBytes > 0 else { return 0.0 }
            return max(0.0, min(1.0, Float(downloadedBytes) / Float(totalBytes)))
        }
    }

    var states: [PackId: PackState] = [:]
    var onChange: (() -> Void)?
    private var activeTasks: [PackId: Task<Void, Never>] = [:]
    private var downloadAllTask: Task<Void, Never>?

    init() {
        refreshInstalledStates()
    }

    var installedCount: Int {
        PackId.allCases.reduce(0) { $0 + ((states[$1]?.installed == true) ? 1 : 0) }
    }

    var isAnyDownloading: Bool {
        PackId.allCases.contains { states[$0]?.downloading == true }
    }

    var totalInstalledBytes: Int64 {
        ZealotGymHost.shared.installedBytesOnDisk()
            + OnDeviceDragoonHost.shared.installedBytesOnDisk()
            + OnDeviceQwen3Host.shared.installedBytesOnDisk()
    }

    var aggregateDownloadPercent: Int? {
        var activeDl: Int64 = 0
        var activeTot: Int64 = 0
        for p in PackId.allCases {
            if let st = states[p], st.downloading {
                activeDl += st.downloadedBytes
                activeTot += max(1, st.totalBytes)
            }
        }
        guard activeTot > 0 else { return nil }
        return max(0, min(99, Int((activeDl * 100) / activeTot)))
    }

    func refreshInstalledStates() {
        for p in PackId.allCases {
            var st = states[p] ?? PackState()
            st.totalBytes = p.expectedBytes
            if !st.downloading {
                switch p {
                case .zealotS1:
                    st.installed = ZealotGymHost.shared.isModelInstalled
                    st.downloadedBytes = st.installed ? p.expectedBytes : ZealotGymHost.shared.installedBytesOnDisk()
                case .dragoonS15:
                    st.installed = OnDeviceDragoonHost.shared.isModelInstalled
                    st.downloadedBytes = st.installed ? p.expectedBytes : OnDeviceDragoonHost.shared.installedBytesOnDisk()
                case .qwen3S2:
                    st.installed = OnDeviceQwen3Host.shared.isModelInstalled
                    st.downloadedBytes = st.installed ? p.expectedBytes : OnDeviceQwen3Host.shared.installedBytesOnDisk()
                }
            }
            states[p] = st
        }
        onChange?()
    }

    func startDownload(pack: PackId) {
        guard activeTasks[pack] == nil else { return }
        var st = states[pack] ?? PackState()
        st.downloading = true
        st.error = nil
        st.totalBytes = pack.expectedBytes
        states[pack] = st
        onChange?()

        activeTasks[pack] = Task { @MainActor [weak self] in
            guard let self else { return }
            defer {
                self.activeTasks[pack] = nil
                self.refreshInstalledStates()
            }
            do {
                switch pack {
                case .zealotS1:
                    let prevCb = ZealotGymHost.shared.onProgress
                    ZealotGymHost.shared.onProgress = { [weak self] ev in
                        prevCb?(ev)
                        let dl = (ev["downloadedBytes"] as? Int64) ?? 0
                        let tot = max(Int64(1), (ev["totalBytes"] as? Int64) ?? ZealotGymHost.totalExpectedBytes)
                        let spd = (ev["speedMbps"] as? Double) ?? 0
                        Task { @MainActor in
                            guard let self, var s = self.states[.zealotS1], s.downloading else { return }
                            s.downloadedBytes = dl
                            s.totalBytes = tot
                            s.speedMbps = spd
                            self.states[.zealotS1] = s
                            self.onChange?()
                        }
                    }
                    defer { ZealotGymHost.shared.onProgress = prevCb }
                    _ = try await ZealotGymHost.shared.downloadBundle(seedLocalPath: nil, baseUrlOverride: nil)
                case .dragoonS15:
                    try await OnDeviceDragoonHost.shared.downloadModel { dl, tot, mbps in
                        Task { @MainActor [weak self] in
                            guard let self, var s = self.states[.dragoonS15], s.downloading else { return }
                            s.downloadedBytes = dl
                            s.totalBytes = tot
                            s.speedMbps = mbps
                            self.states[.dragoonS15] = s
                            self.onChange?()
                        }
                    }
                case .qwen3S2:
                    try await OnDeviceQwen3Host.shared.downloadModel { dl, tot, mbps in
                        Task { @MainActor [weak self] in
                            guard let self, var s = self.states[.qwen3S2], s.downloading else { return }
                            s.downloadedBytes = dl
                            s.totalBytes = tot
                            s.speedMbps = mbps
                            self.states[.qwen3S2] = s
                            self.onChange?()
                        }
                    }
                }
                if var s = self.states[pack] {
                    s.downloading = false
                    s.installed = true
                    s.downloadedBytes = pack.expectedBytes
                    s.error = nil
                    self.states[pack] = s
                }
            } catch is CancellationError {
                if var s = self.states[pack] {
                    s.downloading = false
                    s.error = nil
                    self.states[pack] = s
                }
            } catch {
                if var s = self.states[pack] {
                    s.downloading = false
                    s.error = error.localizedDescription
                    self.states[pack] = s
                }
            }
        }
    }

    func cancelDownload(pack: PackId) {
        activeTasks[pack]?.cancel()
        activeTasks[pack] = nil
        if var st = states[pack] {
            st.downloading = false
            states[pack] = st
        }
        refreshInstalledStates()
    }

    func downloadAllMissing() {
        guard downloadAllTask == nil else { return }
        downloadAllTask = Task { @MainActor [weak self] in
            guard let self else { return }
            defer { self.downloadAllTask = nil }
            for p in PackId.allCases {
                if Task.isCancelled { break }
                if self.states[p]?.installed == true { continue }
                self.startDownload(pack: p)
                if let t = self.activeTasks[p] {
                    await t.value
                }
                if self.states[p]?.error != nil {
                    break
                }
            }
        }
    }

    func cancelAllDownloads() {
        downloadAllTask?.cancel()
        downloadAllTask = nil
        for p in PackId.allCases {
            cancelDownload(pack: p)
        }
    }

    func deletePack(_ pack: PackId) {
        cancelDownload(pack: pack)
        Task { @MainActor [weak self] in
            switch pack {
            case .zealotS1:
                _ = await ZealotGymHost.shared.deleteModel()
            case .dragoonS15:
                OnDeviceDragoonHost.shared.deleteDownloadedModel()
            case .qwen3S2:
                OnDeviceQwen3Host.shared.deleteDownloadedModel()
            }
            self?.refreshInstalledStates()
        }
    }

    static func formatBytes(_ bytes: Int64) -> String {
        if bytes >= 1_000_000_000 {
            return String(format: "%.2f GB", Double(bytes) / 1_000_000_000.0)
        }
        if bytes >= 1_000_000 {
            return String(format: "%.0f MB", Double(bytes) / 1_000_000.0)
        }
        if bytes >= 1_000 {
            return String(format: "%.0f KB", Double(bytes) / 1_000.0)
        }
        return "\(bytes) B"
    }
}
