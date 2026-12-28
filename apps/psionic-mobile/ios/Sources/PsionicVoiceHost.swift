import AVFoundation
import CryptoKit
import Foundation
import Network
import Speech
import UIKit

enum PsionicVoiceError: LocalizedError {
    case unknownModel(String)
    case microphonePermissionDenied
    case invalidReleaseGesture
    case runtimeFailure(String)

    var errorDescription: String? {
        switch self {
        case let .unknownModel(modelId):
            return "Unknown voice model pack '\(modelId)'"
        case .microphonePermissionDenied:
            return "Microphone permission is required for voice dictation"
        case .invalidReleaseGesture:
            return "Invalid voice release gesture timing"
        case let .runtimeFailure(reason):
            return reason
        }
    }
}

/// Main-app coordinator for On-Device Voice Dictation (`OpenAgentsInc/openagents#15073`).
/// Linked strictly into `PsionicMobile` (never into iOS app extensions), coordinating:
/// - `AppleOnDeviceSpeechBootstrap` (zero-download Day-0 on-device `SFSpeechRecognizer`)
/// - `@psionic/whisper` (`pmc_voice_*` C11 + ARM64 NEON + `#authority` `voice-whisper-bundle.coax`)
/// - Non-backed-up `Application Support/PsionicModels/voice/<modelId>/` pack storage
/// - `PSIONIC_VOICE_SEED_MODEL_PATH` & `PSIONIC_AUDIO_FIXTURE` deterministic Simulator hooks
/// - `@MainActor` idle-timer hold, `AVAudioSession` interruption recovery, background zeroization,
///   and `<= 20 Hz` (`50 ms`) `__psionicMobileVoiceEvent` coalescing.
final class PsionicVoiceHost: @unchecked Sendable {
    struct WhisperPackSpec: Sendable {
        let modelId: String
        let label: String
        let family: String
        let fileName: String
        let expectedBytes: Int64
        let expectedSha256: String
        let downloadUrl: String
        let multilingual: Bool
        let minHeadroomBytes: Int64
    }

    static let appleSpeechModelId = "apple-speech-ondevice"
    static let recommendedParakeetModelId = "psionic-parakeet-tdt-110m-q8"
    static let proParakeetModelId = "psionic-parakeet-tdt-0.6b-v3-q8"
    static let nemotronStreamingModelId = "psionic-nemotron-streaming-en-q8"
    static let defaultWhisperFallbackModelId = "psionic-whisper-tiny-q5_1"

    static func admitRemoteAsrEndpoint(
        optedIn: Bool,
        url: String,
        pairedHostOrigin: String = ""
    ) -> Bool {
        url.withCString { urlC in
            pairedHostOrigin.withCString { origC in
                pmc_voice_admit_remote_asr_url(optedIn, urlC, origC)
            }
        }
    }

    static let whisperCatalog: [WhisperPackSpec] = [
        WhisperPackSpec(
            modelId: "psionic-parakeet-tdt-110m-q8",
            label: "Parakeet 110M Q8",
            family: "psionic_parakeet",
            fileName: "psionic-parakeet-tdt-110m-q8.pq8",
            expectedBytes: 122_847_232,
            expectedSha256: "6f85c0e80b10be76b7762e4bc5a670cf6ff17f0b3281c2db298129ed11bb3b66",
            downloadUrl: "https://huggingface.co/OpenAgents/psionic-voice/resolve/main/psionic-parakeet-tdt-110m-q8.pq8",
            multilingual: false,
            minHeadroomBytes: 350_000_000
        ),
        WhisperPackSpec(
            modelId: "psionic-parakeet-tdt-0.6b-v3-q8",
            label: "Parakeet 0.6B v3 Q8",
            family: "psionic_parakeet",
            fileName: "psionic-parakeet-tdt-0.6b-v3-q8.pq8",
            expectedBytes: 670_416_896,
            expectedSha256: "69f988655dcbe6e20f69754d3b0b4b83ac1980478669fdac303ca14bcc135cc1",
            downloadUrl: "https://huggingface.co/OpenAgents/psionic-voice/resolve/main/psionic-parakeet-tdt-0.6b-v3-q8.pq8",
            multilingual: true,
            minHeadroomBytes: 1_200_000_000
        ),
        WhisperPackSpec(
            modelId: "psionic-nemotron-streaming-en-q8",
            label: "Nemotron Stream Q8",
            family: "psionic_nemotron",
            fileName: "psionic-nemotron-streaming-en-q8.pq8",
            expectedBytes: 658_898_944,
            expectedSha256: "65c7bcc5bfebb7a48161fd6c5cbedc1eb70d5d47f0658f8c136c78d2f6b598b9",
            downloadUrl: "https://huggingface.co/OpenAgents/psionic-voice/resolve/main/psionic-nemotron-streaming-en-q8.pq8",
            multilingual: false,
            minHeadroomBytes: 1_200_000_000
        ),
        WhisperPackSpec(
            modelId: "psionic-whisper-tiny-q5_1",
            label: "Whisper Tiny Q5_1",
            family: "psionic_whisper",
            fileName: "ggml-tiny-q5_1.bin",
            expectedBytes: 32_152_673,
            expectedSha256: "818710568da3ca15689e31a743197b520007872ff9576237bda97bd1b469c3d7",
            downloadUrl: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny-q5_1.bin",
            multilingual: true,
            minHeadroomBytes: 67_108_864
        ),
        WhisperPackSpec(
            modelId: "psionic-whisper-tiny-en",
            label: "Whisper Tiny.en",
            family: "psionic_whisper",
            fileName: "ggml-tiny.en.bin",
            expectedBytes: 77_704_715,
            expectedSha256: "921e4cf8686fdd993dcd081a5da5b6c365bfde1162e72b08d75ac75289920b1f",
            downloadUrl: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.en.bin",
            multilingual: false,
            minHeadroomBytes: 67_108_864
        ),
        WhisperPackSpec(
            modelId: "psionic-whisper-base-q5_1",
            label: "Whisper Base Q5_1",
            family: "psionic_whisper",
            fileName: "ggml-base-q5_1.bin",
            expectedBytes: 59_707_625,
            expectedSha256: "422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898",
            downloadUrl: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base-q5_1.bin",
            multilingual: true,
            minHeadroomBytes: 67_108_864
        ),
        WhisperPackSpec(
            modelId: "psionic-whisper-small-q5_1",
            label: "Whisper Small Q5_1",
            family: "psionic_whisper",
            fileName: "ggml-small-q5_1.bin",
            expectedBytes: 190_085_487,
            expectedSha256: "ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb",
            downloadUrl: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin",
            multilingual: true,
            minHeadroomBytes: 350_000_000
        )
    ]

    private struct PackRuntimeStatus {
        var state: String = "not_downloaded"
        var downloadedBytes: Int64 = 0
        var sha256Verified: Bool = false
        var error: String?
    }

    var onVoiceEvent: (([String: Any]) -> Void)?
    weak var audioDuplex: AudioDuplexHost?

    private let workerQueue = DispatchQueue(
        label: "com.openagents.psioniccode.voice.worker",
        qos: .userInitiated
    )
    private let bootInitLock = NSLock()
    private let stateLock = NSLock()
    private let appleSpeech = AppleOnDeviceSpeechBootstrap()

    private var initializedBootState = false
    private var preferredBackend: String = "auto"
    private var selectedModelId: String = ""
    private var packStates: [String: PackRuntimeStatus] = [:]
    private var dictationState: String = "idle"
    private var activeEpoch: UInt64 = 0
    private var epochCounter: UInt64 = 0
    private var activeDictationMode: String = "hold"
    private var activeVoiceStyle: String = "code"
    private var activeLanguage: String = "en"
    private var activeFixtureUrl: URL?
    private var activeUsingAppleSpeech: Bool = false
    private var captureStartUptimeMs: Int64 = 0
    private var autoCapTriggeredEpoch: UInt64 = 0

    private var customVocabularyTerms: [String] = []
    private var customVocabularyLines: [String] = []
    private var storedWorkspacePaths: [String] = []
    private var lastDecodeMs: Double?
    private var lastRtf: Double?
    private var recentRtfPermille: [Int32] = []
    private var lastError: String?
    private var isMeteredPath: Bool = false
    private var partialPollInFlight: Bool = false
    private var lastPartialPollAt: CFAbsoluteTime = 0
    private var lastStablePartial: String = ""
    private var lastTentativePartial: String = ""

    private var audioEngine: AVAudioEngine?
    private let pathMonitor = NWPathMonitor()
    private let pathMonitorQueue = DispatchQueue(label: "com.openagents.psioniccode.voice.netpath")
    private var observers: [NSObjectProtocol] = []
    private var lastCoalescedEmitByKind: [String: CFAbsoluteTime] = [:]

    private static let minCoalesceIntervalSec: CFAbsoluteTime = 0.050 /* <= 20 Hz */
    private static let partialPollIntervalSec: CFAbsoluteTime = 0.650 /* 650 ms yielding partial cadence */

    init(audioDuplex: AudioDuplexHost? = nil) {
        self.audioDuplex = audioDuplex
        for spec in Self.whisperCatalog {
            packStates[spec.modelId] = PackRuntimeStatus()
        }
        pathMonitor.pathUpdateHandler = { [weak self] path in
            guard let self else { return }
            let metered = path.usesInterfaceType(.cellular) && (path.isExpensive || path.isConstrained)
            self.stateLock.withLock {
                self.isMeteredPath = metered
            }
        }
        pathMonitor.start(queue: pathMonitorQueue)
        registerLifecycleObservers()
        workerQueue.async { [weak self] in
            self?.ensureBootStateInitialized()
        }
    }

    deinit {
        pathMonitor.cancel()
        for obs in observers {
            NotificationCenter.default.removeObserver(obs)
        }
    }

    // MARK: - Non-backed-up `Application Support/PsionicModels/voice/<modelId>/` Storage

    func voiceRootDirectoryURL(createIfNeeded: Bool) throws -> URL {
        let fm = FileManager.default
        let appSupport = try fm.url(
            for: .applicationSupportDirectory,
            in: .userDomainMask,
            appropriateFor: nil,
            create: createIfNeeded
        )
        var modelsRoot = appSupport.appendingPathComponent("PsionicModels", isDirectory: true)
        var voiceRoot = modelsRoot.appendingPathComponent("voice", isDirectory: true)
        if createIfNeeded {
            try fm.createDirectory(at: voiceRoot, withIntermediateDirectories: true)
            var rvModels = URLResourceValues()
            rvModels.isExcludedFromBackup = true
            try? modelsRoot.setResourceValues(rvModels)
            var rvVoice = URLResourceValues()
            rvVoice.isExcludedFromBackup = true
            try? voiceRoot.setResourceValues(rvVoice)
        }
        return voiceRoot
    }

    func packDirectoryURL(modelId: String, createIfNeeded: Bool) throws -> URL {
        let voiceRoot = try voiceRootDirectoryURL(createIfNeeded: createIfNeeded)
        var packDir = voiceRoot.appendingPathComponent(modelId, isDirectory: true)
        if createIfNeeded {
            try FileManager.default.createDirectory(at: packDir, withIntermediateDirectories: true)
            var rv = URLResourceValues()
            rv.isExcludedFromBackup = true
            try? packDir.setResourceValues(rv)
        }
        return packDir
    }

    private func isExcludedFromBackup(_ url: URL) -> Bool {
        (try? url.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup) == true
    }

    private static func spec(for modelId: String) -> WhisperPackSpec? {
        whisperCatalog.first { $0.modelId == modelId }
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

    private static func verifyChunks64mIfPinned(modelId: String, fileURL: URL) throws -> Bool {
        let chunkCount = modelId.withCString { pmc_voice_chunk_64m_count($0) }
        if chunkCount <= 0 { return true }
        let handle = try FileHandle(forReadingFrom: fileURL)
        defer { try? handle.close() }
        let sliceCap = 67_108_864
        for idx in 0..<Int(chunkCount) {
            var hasher = SHA256()
            var rem = sliceCap
            while rem > 0 {
                let step = min(rem, 1_048_576)
                let data = try handle.read(upToCount: step) ?? Data()
                if data.isEmpty { break }
                hasher.update(data: data)
                rem -= data.count
            }
            let chunkHex = hasher.finalize().map { String(format: "%02x", $0) }.joined()
            let ok = modelId.withCString { midC in
                chunkHex.withCString { shaC in
                    pmc_voice_admit_chunk_64m(midC, Int32(idx), shaC)
                }
            }
            if !ok { return false }
        }
        return true
    }

    private func verifyPackOnDisk(_ spec: WhisperPackSpec) -> (verified: Bool, presentBytes: Int64, fileURL: URL?) {
        guard let packDir = try? packDirectoryURL(modelId: spec.modelId, createIfNeeded: false) else {
            return (false, 0, nil)
        }
        let fm = FileManager.default
        let finalURL = packDir.appendingPathComponent(spec.fileName)
        let partURL = packDir.appendingPathComponent(spec.fileName + ".part")

        if fm.fileExists(atPath: finalURL.path),
           let sz = (try? fm.attributesOfItem(atPath: finalURL.path)[.size] as? NSNumber)?.int64Value
        {
            if sz == spec.expectedBytes,
               let digest = try? Self.sha256Hex(of: finalURL),
               Self.admitModelPin(modelId: spec.modelId, sha256: digest.hex, bytes: digest.bytes)
            {
                return (true, spec.expectedBytes, finalURL)
            }
            return (false, sz, nil)
        }
        if let psz = (try? fm.attributesOfItem(atPath: partURL.path)[.size] as? NSNumber)?.int64Value {
            return (false, psz, nil)
        }
        return (false, 0, nil)
    }

    private static func admitModelPin(modelId: String, sha256: String, bytes: Int64) -> Bool {
        modelId.withCString { midC in
            sha256.withCString { shaC in
                pmc_voice_admit_model_pin(midC, shaC, bytes)
            }
        }
    }

    private static func backendCode(from raw: String) -> Int32 {
        switch raw.lowercased() {
        case "metal": return PMC_VOICE_BACKEND_METAL
        case "neon": return PMC_VOICE_BACKEND_NEON
        default: return PMC_VOICE_BACKEND_AUTO
        }
    }

    private static func styleCode(from raw: String?) -> (code: Int32, name: String) {
        switch (raw ?? "code").lowercased() {
        case "prose": return (PMC_VOICE_STYLE_PROSE, "prose")
        case "verbatim": return (PMC_VOICE_STYLE_VERBATIM, "verbatim")
        default: return (PMC_VOICE_STYLE_CODE, "code")
        }
    }

    // MARK: - Boot Initialization & `PSIONIC_VOICE_SEED_MODEL_PATH` Seeding

    private func ensureBootStateInitialized() {
        bootInitLock.lock()
        defer { bootInitLock.unlock() }
        stateLock.lock()
        if initializedBootState {
            stateLock.unlock()
            return
        }
        stateLock.unlock()
        defer {
            stateLock.lock()
            initializedBootState = true
            stateLock.unlock()
        }

        _ = try? voiceRootDirectoryURL(createIfNeeded: true)
        loadPersistedVocabularyFromDisk()

        var seededPackId: String?
        if let rawSeed = ProcessInfo.processInfo.environment["PSIONIC_VOICE_SEED_MODEL_PATH"]?
            .trimmingCharacters(in: .whitespacesAndNewlines),
           !rawSeed.isEmpty
        {
            seededPackId = seedFromLocalPathIfPossible(seedPath: rawSeed, targetSpec: nil)
        }

        var firstVerifiedWhisperId: String?
        for spec in Self.whisperCatalog {
            let check = verifyPackOnDisk(spec)
            stateLock.lock()
            packStates[spec.modelId] = PackRuntimeStatus(
                state: check.verified ? "ready" : "not_downloaded",
                downloadedBytes: check.presentBytes,
                sha256Verified: check.verified,
                error: nil
            )
            stateLock.unlock()
            if check.verified, firstVerifiedWhisperId == nil {
                firstVerifiedWhisperId = spec.modelId
            }
        }

        if let seededPackId, let spec = Self.spec(for: seededPackId) {
            _ = try? loadVerifiedWhisperPackSync(spec)
            stateLock.withLock {
                selectedModelId = seededPackId
            }
            return
        }

        let loadedId = String(cString: pmc_voice_loaded_model_id())
        if !loadedId.isEmpty {
            stateLock.withLock {
                selectedModelId = loadedId
            }
            return
        }

        if AppleOnDeviceSpeechBootstrap.isAvailable() {
            stateLock.withLock {
                if selectedModelId.isEmpty {
                    selectedModelId = Self.appleSpeechModelId
                }
            }
        } else if let verifiedId = firstVerifiedWhisperId, let spec = Self.spec(for: verifiedId) {
            _ = try? loadVerifiedWhisperPackSync(spec)
            stateLock.withLock {
                if selectedModelId.isEmpty {
                    selectedModelId = verifiedId
                }
            }
        } else {
            stateLock.withLock {
                if selectedModelId.isEmpty {
                    selectedModelId = Self.defaultWhisperFallbackModelId
                }
            }
        }
    }

    @discardableResult
    private func seedFromLocalPathIfPossible(seedPath: String, targetSpec: WhisperPackSpec?) -> String? {
        let fm = FileManager.default
        var isDir: ObjCBool = false
        guard fm.fileExists(atPath: seedPath, isDirectory: &isDir) else {
            return nil
        }

        if isDir.boolValue {
            let dirURL = URL(fileURLWithPath: seedPath, isDirectory: true)
            let specs = targetSpec.map { [$0] } ?? Self.whisperCatalog
            var matchedId: String?
            for spec in specs {
                let candidate = dirURL.appendingPathComponent(spec.fileName)
                if fm.fileExists(atPath: candidate.path),
                   copyAndVerifySeedFile(srcURL: candidate, spec: spec)
                {
                    if matchedId == nil { matchedId = spec.modelId }
                }
            }
            return matchedId
        } else {
            let srcURL = URL(fileURLWithPath: seedPath)
            let specs: [WhisperPackSpec]
            if let targetSpec {
                specs = [targetSpec]
            } else {
                let last = srcURL.lastPathComponent
                let byName = Self.whisperCatalog.filter { $0.fileName == last }
                specs = byName.isEmpty ? Self.whisperCatalog : byName
            }
            for spec in specs {
                if copyAndVerifySeedFile(srcURL: srcURL, spec: spec) {
                    return spec.modelId
                }
            }
            return nil
        }
    }

    private func copyAndVerifySeedFile(srcURL: URL, spec: WhisperPackSpec) -> Bool {
        let fm = FileManager.default
        guard let sz = (try? fm.attributesOfItem(atPath: srcURL.path)[.size] as? NSNumber)?.int64Value,
              sz == spec.expectedBytes
        else {
            return false
        }
        let existing = verifyPackOnDisk(spec)
        if existing.verified {
            return true
        }
        guard let digest = try? Self.sha256Hex(of: srcURL),
              Self.admitModelPin(modelId: spec.modelId, sha256: digest.hex, bytes: digest.bytes),
              let packDir = try? packDirectoryURL(modelId: spec.modelId, createIfNeeded: true)
        else {
            return false
        }
        var dstURL = packDir.appendingPathComponent(spec.fileName)
        try? fm.removeItem(at: dstURL)
        do {
            try fm.copyItem(at: srcURL, to: dstURL)
            var rv = URLResourceValues()
            rv.isExcludedFromBackup = true
            try? dstURL.setResourceValues(rv)
            return true
        } catch {
            return false
        }
    }

    private func loadVerifiedWhisperPackSync(_ spec: WhisperPackSpec) throws -> Double {
        let check = verifyPackOnDisk(spec)
        guard check.verified, let fileURL = check.fileURL else {
            throw PsionicVoiceError.runtimeFailure("Whisper pack '\(spec.modelId)' is not verified on disk")
        }

        stateLock.withLock {
            packStates[spec.modelId]?.state = "loading"
            packStates[spec.modelId]?.error = nil
        }

        let prefCode = stateLock.withLock { Self.backendCode(from: preferredBackend) }
        var loadMs: Double = 0.0
        var errBuf = [CChar](repeating: 0, count: 512)
        let rc = spec.modelId.withCString { midC in
            fileURL.path.withCString { pathC in
                spec.expectedSha256.withCString { shaC in
                    pmc_voice_load_model(
                        midC,
                        pathC,
                        shaC,
                        spec.expectedBytes,
                        prefCode,
                        0,
                        &loadMs,
                        &errBuf,
                        errBuf.count
                    )
                }
            }
        }
        if rc != 0 {
            let msg = String(cString: errBuf)
            stateLock.withLock {
                packStates[spec.modelId]?.state = "error"
                packStates[spec.modelId]?.error = msg
                lastError = msg
            }
            throw PsionicVoiceError.runtimeFailure(msg.isEmpty ? "Failed loading \(spec.modelId)" : msg)
        }

        stateLock.withLock {
            packStates[spec.modelId] = PackRuntimeStatus(
                state: "ready",
                downloadedBytes: spec.expectedBytes,
                sha256Verified: true,
                error: nil
            )
            selectedModelId = spec.modelId
            lastError = nil
        }
        return loadMs
    }

    private func runOnWorker<T: Sendable>(_ work: @escaping @Sendable () throws -> T) async throws -> T {
        try await withCheckedThrowingContinuation { cont in
            workerQueue.async {
                do {
                    cont.resume(returning: try work())
                } catch {
                    cont.resume(throwing: error)
                }
            }
        }
    }

    // MARK: - Lifecycle Observers (Audio Interruption & Background Zeroization)

    private func registerLifecycleObservers() {
        let nc = NotificationCenter.default
        observers.append(
            nc.addObserver(
                forName: AVAudioSession.interruptionNotification,
                object: nil,
                queue: nil
            ) { [weak self] note in
                guard let self,
                      let rawType = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
                      let type = AVAudioSession.InterruptionType(rawValue: rawType),
                      type == .began
                else {
                    return
                }
                self.handleAudioInterruptionBegan()
            }
        )
        observers.append(
            nc.addObserver(
                forName: UIApplication.willResignActiveNotification,
                object: nil,
                queue: nil
            ) { _ in
                _ = pmc_voice_notify_background_drain(150.0)
            }
        )
        observers.append(
            nc.addObserver(
                forName: UIApplication.didEnterBackgroundNotification,
                object: nil,
                queue: nil
            ) { [weak self] _ in
                self?.handleDidEnterBackground()
            }
        )
        observers.append(
            nc.addObserver(
                forName: UIApplication.willEnterForegroundNotification,
                object: nil,
                queue: nil
            ) { _ in
                pmc_voice_notify_foreground_resume()
            }
        )
        observers.append(
            nc.addObserver(
                forName: UIApplication.didBecomeActiveNotification,
                object: nil,
                queue: nil
            ) { _ in
                pmc_voice_notify_foreground_resume()
            }
        )
    }

    private func handleAudioInterruptionBegan() {
        let (isListening, epoch) = stateLock.withLock {
            (dictationState == "listening", activeEpoch)
        }
        guard isListening, epoch > 0 else { return }
        Task {
            _ = try? await self.dictationFinish(
                epoch: epoch,
                heldMs: nil,
                voiceStyle: nil,
                noiseFloorRms: nil
            )
        }
    }

    private func handleDidEnterBackground() {
        let (wasActive, epoch) = stateLock.withLock {
            let active = dictationState != "idle"
            let ep = activeEpoch
            dictationState = "idle"
            activeEpoch = 0
            activeFixtureUrl = nil
            activeUsingAppleSpeech = false
            return (active, ep)
        }

        tearDownLiveAudioCapture()
        appleSpeech.cancel()
        if epoch > 0 {
            pmc_voice_cancel(epoch)
        } else {
            pmc_voice_clear()
        }
        _ = pmc_voice_notify_background_drain(150.0)
        setIdleTimerDisabledOnMain(false)

        if wasActive {
            emitVoiceEvent(
                [
                    "kind": "dictation_state",
                    "state": "idle",
                    "epoch": epoch,
                    "reason": "backgrounded"
                ],
                coalesceKey: nil
            )
        }
    }

    private func setIdleTimerDisabledOnMain(_ disabled: Bool) {
        if Thread.isMainThread {
            MainActor.assumeIsolated {
                UIApplication.shared.isIdleTimerDisabled = disabled
            }
        } else {
            DispatchQueue.main.async {
                UIApplication.shared.isIdleTimerDisabled = disabled
            }
        }
    }

    // MARK: - Event Emission & `<= 20 Hz` (`50 ms`) Coalescing

    private func emitVoiceEvent(_ payload: [String: Any], coalesceKey: String?) {
        guard let cb = onVoiceEvent else { return }
        if let coalesceKey {
            let now = CFAbsoluteTimeGetCurrent()
            let shouldDrop = stateLock.withLock { () -> Bool in
                if let prev = lastCoalescedEmitByKind[coalesceKey],
                   now - prev < Self.minCoalesceIntervalSec
                {
                    return true
                }
                lastCoalescedEmitByKind[coalesceKey] = now
                return false
            }
            if shouldDrop { return }
        }
        DispatchQueue.main.async {
            cb(payload)
        }
    }

    // MARK: - Mic Permission Helper

    private static func currentMicPermissionString() -> String {
        #if targetEnvironment(simulator)
        if let fixture = ProcessInfo.processInfo.environment["PSIONIC_AUDIO_FIXTURE"],
           !fixture.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        {
            return "authorized"
        }
        if ProcessInfo.processInfo.environment["PSIONIC_SIM_AUDIO_MOCK"] == "1" {
            return "authorized"
        }
        #endif
        switch AVAudioApplication.shared.recordPermission {
        case .granted:
            return "authorized"
        case .denied:
            return "denied"
        case .undetermined:
            return "prompt"
        @unknown default:
            return "prompt"
        }
    }

    // MARK: - RPC: `voice.getStatus`

    func getStatus(preferredBackendOverride: String? = nil) async -> [String: Any] {
        (try? await runOnWorker { [self] in
            self.ensureBootStateInitialized()
            return self.buildStatusSnapshotSync(preferredBackendOverride: preferredBackendOverride)
        }) ?? buildStatusSnapshotSync(preferredBackendOverride: preferredBackendOverride)
    }

    func buildStatusSnapshotSync(preferredBackendOverride: String? = nil) -> [String: Any] {
        if let pref = preferredBackendOverride?.lowercased(),
           pref == "auto" || pref == "metal" || pref == "neon"
        {
            stateLock.withLock {
                preferredBackend = pref
            }
        }

        let env = ProcessInfo.processInfo.environment
        let seededFixtureWhisper = (env["PSIONIC_VOICE_SEED_MODEL_PATH"]?.isEmpty == false)
            && (env["PSIONIC_AUDIO_FIXTURE"]?.isEmpty == false)
        let appleAvail = seededFixtureWhisper ? false : AppleOnDeviceSpeechBootstrap.isAvailable()
        let whisperLoaded = pmc_voice_is_model_loaded()
        let whisperLoadedId = String(cString: pmc_voice_loaded_model_id())
        let whisperBackend = String(cString: pmc_voice_active_backend_id())

        let rootURL = try? voiceRootDirectoryURL(createIfNeeded: false)
        let excluded = rootURL.map { isExcludedFromBackup($0) } ?? false
        let storagePath = rootURL?.path ?? "Application Support/PsionicModels/voice"

        stateLock.lock()
        var activeId = selectedModelId
        if activeId.isEmpty {
            if whisperLoaded, !whisperLoadedId.isEmpty {
                activeId = whisperLoadedId
            } else if appleAvail {
                activeId = Self.appleSpeechModelId
            } else {
                activeId = Self.defaultWhisperFallbackModelId
            }
            selectedModelId = activeId
        } else if activeId == Self.appleSpeechModelId && !appleAvail && whisperLoaded && !whisperLoadedId.isEmpty {
            activeId = whisperLoadedId
            selectedModelId = activeId
        }

        let prefBackend = preferredBackend
        let dState = dictationState
        let ep = activeEpoch
        let vocabCount = customVocabularyTerms.count
        let decMs = lastDecodeMs
        let rtf = lastRtf
        let rtfHist = recentRtfPermille
        let metered = isMeteredPath
        let errStr = lastError
        let snapPacks = packStates
        stateLock.unlock()

        let effectiveBackend: String
        if activeId == Self.appleSpeechModelId && appleAvail {
            effectiveBackend = "apple_speech"
        } else if whisperLoaded && whisperLoadedId == activeId {
            effectiveBackend = whisperBackend
        } else if whisperLoaded {
            effectiveBackend = whisperBackend
        } else {
            effectiveBackend = "none"
        }

        var models: [[String: Any]] = []
        var appleEntry: [String: Any] = [
            "modelId": Self.appleSpeechModelId,
            "label": "Apple Speech (On-Device)",
            "family": "apple_speech",
            "sizeBytes": 0,
            "downloadedBytes": 0,
            "state": appleAvail ? "ready" : "not_downloaded",
            "sha256Verified": appleAvail,
            "multilingual": true,
            "builtInZeroDownload": true,
            "active": activeId == Self.appleSpeechModelId && appleAvail
        ]
        if !appleAvail {
            appleEntry["error"] = "On-device Speech asset unavailable on this device"
        }
        models.append(appleEntry)

        for spec in Self.whisperCatalog {
            let rt = snapPacks[spec.modelId] ?? PackRuntimeStatus()
            let isLoadedThis = whisperLoaded && whisperLoadedId == spec.modelId
            let st: String
            if isLoadedThis || rt.sha256Verified {
                st = (rt.state == "loading" || rt.state == "downloading" || rt.state == "verifying")
                    ? rt.state
                    : "ready"
            } else {
                st = rt.state
            }
            let chunkCnt = spec.modelId.withCString { Int(pmc_voice_chunk_64m_count($0)) }
            var item: [String: Any] = [
                "modelId": spec.modelId,
                "label": spec.label,
                "family": spec.family,
                "sizeBytes": spec.expectedBytes,
                "downloadedBytes": rt.sha256Verified ? spec.expectedBytes : rt.downloadedBytes,
                "state": st,
                "sha256Verified": rt.sha256Verified || isLoadedThis,
                "sha256": spec.expectedSha256,
                "chunkCount": chunkCnt,
                "minHeadroomBytes": spec.minHeadroomBytes,
                "multilingual": spec.multilingual,
                "builtInZeroDownload": false,
                "active": activeId == spec.modelId
            ]
            if let packErr = rt.error, !packErr.isEmpty {
                item["error"] = packErr
            }
            models.append(item)
        }

        let detectedLang = String(cString: pmc_voice_last_detected_language())
        var downgradeRec = false
        var medianRtf5: Double?
        if rtfHist.count >= 5 {
            let tail = Array(rtfHist.suffix(5))
            let sorted = tail.sorted()
            medianRtf5 = Double(sorted[2]) / 1000.0
            downgradeRec = activeId.withCString { midC in
                pmc_voice_recommend_downgrade_110m(midC, tail[0], tail[1], tail[2], tail[3], tail[4])
            }
        }

        var out: [String: Any] = [
            "activeModelId": activeId,
            "recommendedModelId": Self.recommendedParakeetModelId,
            "preferredBackend": prefBackend,
            "activeBackend": effectiveBackend,
            "detectedLanguage": detectedLang,
            "micPermission": Self.currentMicPermissionString(),
            "dictationState": dState,
            "activeEpoch": ep,
            "duplexActive": audioDuplex?.isDuplexActive ?? false,
            "appleSpeechOnDeviceAvailable": appleAvail,
            "storagePath": storagePath,
            "excludedFromBackup": excluded,
            "cleanMmapBytes": pmc_voice_clean_mmap_bytes(),
            "dirtyRssBytes": pmc_voice_sample_dirty_rss_bytes(),
            "availHeadroomBytes": pmc_voice_sample_avail_headroom_bytes(),
            "bgDrainCount": pmc_voice_bg_drain_count(),
            "meteredNetwork": metered,
            "modelChoiceDowngradeRecommended": downgradeRec,
            "vocabularyCount": vocabCount,
            "models": models
        ]
        if let medianRtf5 {
            out["medianRtf5"] = medianRtf5
        }
        if let rtf {
            out["lastRtf"] = rtf
        }
        if let decMs {
            out["lastDecodeMs"] = decMs
        }
        if let errStr, !errStr.isEmpty {
            out["lastError"] = errStr
        }
        return out
    }

    // MARK: - RPC: `voice.prepareModel` & `voice.deleteModel` & `voice.setVocabulary`

    func prepareModel(
        modelId: String?,
        preferredBackendOverride: String?,
        seedLocalPath: String?,
        baseUrlOverride: String?,
        allowCellular: Bool?
    ) async throws -> [String: Any] {
        try await runOnWorker { [self] in
            self.ensureBootStateInitialized()
            if let pref = preferredBackendOverride?.lowercased(),
               pref == "auto" || pref == "metal" || pref == "neon"
            {
                self.stateLock.withLock {
                    self.preferredBackend = pref
                }
            }
        }

        let targetId: String = {
            let trimmed = (modelId ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty && trimmed.lowercased() != "auto" {
                return trimmed
            }
            let current = stateLock.withLock { selectedModelId }
            if !current.isEmpty { return current }
            return AppleOnDeviceSpeechBootstrap.isAvailable()
                ? Self.appleSpeechModelId
                : Self.defaultWhisperFallbackModelId
        }()

        if targetId == Self.appleSpeechModelId {
            let authorized = await AppleOnDeviceSpeechBootstrap.requestAuthorizationIfNeeded()
            guard authorized, AppleOnDeviceSpeechBootstrap.isAvailable() else {
                throw AppleSpeechBootstrapError.onDeviceRecognitionUnsupported("en-US")
            }
            await MainActor.run {}
            return try await runOnWorker { [self] in
                pmc_voice_unload_model()
                self.stateLock.withLock {
                    self.selectedModelId = Self.appleSpeechModelId
                    self.lastError = nil
                }
                self.emitVoiceEvent(
                    [
                        "kind": "model_progress",
                        "modelId": Self.appleSpeechModelId,
                        "downloadedBytes": 0,
                        "totalBytes": 0,
                        "speedMbps": 0.0,
                        "sha256Verified": true
                    ],
                    coalesceKey: nil
                )
                return self.buildStatusSnapshotSync()
            }
        }

        guard let spec = Self.spec(for: targetId) else {
            throw PsionicVoiceError.unknownModel(targetId)
        }

        let packDir = try packDirectoryURL(modelId: spec.modelId, createIfNeeded: true)
        if let seed = seedLocalPath?.trimmingCharacters(in: .whitespacesAndNewlines), !seed.isEmpty {
            _ = try await runOnWorker { [self] in
                self.seedFromLocalPathIfPossible(seedPath: seed, targetSpec: spec)
            }
        }

        let preVerified = try await runOnWorker { [self] in
            self.verifyPackOnDisk(spec).verified
        }

        if !preVerified {
            let hasSeed = !(seedLocalPath?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
                || (baseUrlOverride?.hasPrefix("http://127.0.0.1:") == true)
                || (baseUrlOverride?.hasPrefix("http://localhost:") == true)
            let metered = stateLock.withLock { isMeteredPath }
            let effectiveAllowCellular = allowCellular ?? false
            guard pmc_voice_admit_network_download(metered, effectiveAllowCellular, hasSeed) else {
                let msg = "Connect to Wi-Fi or choose Use mobile data to download \(spec.label)"
                stateLock.withLock {
                    packStates[spec.modelId]?.state = "error"
                    packStates[spec.modelId]?.error = msg
                    lastError = msg
                }
                throw PsionicVoiceError.runtimeFailure(msg)
            }
            let availHeadroom = pmc_voice_sample_avail_headroom_bytes()
            let plannedDirty: Int64 = (spec.minHeadroomBytes >= 1_200_000_000) ? (72 * 1024 * 1024) : (48 * 1024 * 1024)
            let headroomOk = spec.modelId.withCString { midC in
                pmc_voice_admit_pack_headroom(midC, availHeadroom, plannedDirty, 67_108_864)
            }
            guard headroomOk else {
                let msg = "Insufficient device memory headroom for \(spec.label)"
                stateLock.withLock {
                    packStates[spec.modelId]?.state = "error"
                    packStates[spec.modelId]?.error = msg
                    lastError = msg
                }
                throw PsionicVoiceError.runtimeFailure(msg)
            }

            try await downloadWhisperPack(
                spec: spec,
                packDir: packDir,
                baseUrlOverride: baseUrlOverride,
                allowCellular: effectiveAllowCellular || hasSeed
            )
        }

        return try await runOnWorker { [self] in
            _ = try self.loadVerifiedWhisperPackSync(spec)
            self.emitVoiceEvent(
                [
                    "kind": "model_progress",
                    "modelId": spec.modelId,
                    "downloadedBytes": spec.expectedBytes,
                    "totalBytes": spec.expectedBytes,
                    "speedMbps": 0.0,
                    "sha256Verified": true
                ],
                coalesceKey: nil
            )
            return self.buildStatusSnapshotSync()
        }
    }

    private func downloadWhisperPack(
        spec: WhisperPackSpec,
        packDir: URL,
        baseUrlOverride: String?,
        allowCellular: Bool
    ) async throws {
        let fullUrlStr: String = {
            if let override = baseUrlOverride?.trimmingCharacters(in: .whitespacesAndNewlines),
               !override.isEmpty
            {
                let prefix = override.hasSuffix("/") ? override : (override + "/")
                return prefix + spec.fileName
            }
            return spec.downloadUrl
        }()

        #if DEBUG
        let isDebug = true
        #else
        let isDebug = false
        #endif

        let admitted = fullUrlStr.withCString { cStr in
            pmc_voice_admit_download_url(isDebug, cStr)
        }
        guard admitted, let url = URL(string: fullUrlStr) else {
            let msg = "#authority rejected voice model download URL: \(fullUrlStr)"
            stateLock.withLock {
                packStates[spec.modelId]?.state = "error"
                packStates[spec.modelId]?.error = msg
                lastError = msg
            }
            throw PsionicVoiceError.runtimeFailure(msg)
        }

        stateLock.withLock {
            packStates[spec.modelId]?.state = "downloading"
            packStates[spec.modelId]?.error = nil
            lastError = nil
        }

        let fm = FileManager.default
        let partURL = packDir.appendingPathComponent(spec.fileName + ".part")
        var finalURL = packDir.appendingPathComponent(spec.fileName)
        var existingBytes = (try? fm.attributesOfItem(atPath: partURL.path)[.size] as? NSNumber)?.int64Value ?? 0
        if existingBytes > spec.expectedBytes {
            try? fm.removeItem(at: partURL)
            existingBytes = 0
        }

        var req = URLRequest(url: url)
        req.timeoutInterval = 180
        req.allowsCellularAccess = allowCellular
        if existingBytes > 0 && existingBytes < spec.expectedBytes {
            req.setValue("bytes=\(existingBytes)-", forHTTPHeaderField: "Range")
        }

        let cfg = URLSessionConfiguration.ephemeral
        cfg.allowsCellularAccess = allowCellular
        let session = URLSession(configuration: cfg)
        defer { session.finishTasksAndInvalidate() }

        let startedAt = CFAbsoluteTimeGetCurrent()
        var sessionBytes: Int64 = 0

        do {
            let (bytesStream, response) = try await session.bytes(for: req)
            guard let http = response as? HTTPURLResponse else {
                throw PsionicVoiceError.runtimeFailure("Invalid HTTP response downloading \(spec.fileName)")
            }
            let resolvedOffset = pmc_voice_resolve_range_offset(
                existingBytes,
                spec.expectedBytes,
                Int32(http.statusCode)
            )
            guard resolvedOffset >= 0 else {
                throw PsionicVoiceError.runtimeFailure("Download HTTP \(http.statusCode) for \(spec.fileName)")
            }
            if http.statusCode == 200 {
                existingBytes = 0
                _ = fm.createFile(atPath: partURL.path, contents: nil)
            } else if http.statusCode == 206 {
                existingBytes = resolvedOffset
                if !fm.fileExists(atPath: partURL.path) {
                    _ = fm.createFile(atPath: partURL.path, contents: nil)
                }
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
                var receivedTotal = existingBytes

                for try await byte in bytesStream {
                    chunkBuf.append(byte)
                    if chunkBuf.count >= 262_144 {
                        try handle.write(contentsOf: chunkBuf)
                        let n = Int64(chunkBuf.count)
                        receivedTotal += n
                        sessionBytes += n
                        chunkBuf.removeAll(keepingCapacity: true)

                        let dt = max(0.05, CFAbsoluteTimeGetCurrent() - startedAt)
                        let mbps = (Double(sessionBytes) / (1024.0 * 1024.0)) / dt
                        stateLock.withLock {
                            packStates[spec.modelId]?.downloadedBytes = receivedTotal
                        }
                        emitVoiceEvent(
                            [
                                "kind": "model_progress",
                                "modelId": spec.modelId,
                                "downloadedBytes": receivedTotal,
                                "totalBytes": spec.expectedBytes,
                                "speedMbps": mbps,
                                "sha256Verified": false
                            ],
                            coalesceKey: "model_progress"
                        )
                    }
                }
                if !chunkBuf.isEmpty {
                    try handle.write(contentsOf: chunkBuf)
                    receivedTotal += Int64(chunkBuf.count)
                    stateLock.withLock {
                        packStates[spec.modelId]?.downloadedBytes = receivedTotal
                    }
                }
            }

            stateLock.withLock {
                packStates[spec.modelId]?.state = "verifying"
            }

            let chunksOk = (try? Self.verifyChunks64mIfPinned(modelId: spec.modelId, fileURL: partURL)) ?? false
            let digest = try Self.sha256Hex(of: partURL)
            guard chunksOk, Self.admitModelPin(modelId: spec.modelId, sha256: digest.hex, bytes: digest.bytes) else {
                try? fm.removeItem(at: partURL)
                throw PsionicVoiceError.runtimeFailure(
                    "SHA-256 verification failed for \(spec.fileName) (got \(digest.hex), \(digest.bytes) B)"
                )
            }

            try? fm.removeItem(at: finalURL)
            try fm.moveItem(at: partURL, to: finalURL)
            var rv = URLResourceValues()
            rv.isExcludedFromBackup = true
            try? finalURL.setResourceValues(rv)

            stateLock.withLock {
                packStates[spec.modelId] = PackRuntimeStatus(
                    state: "ready",
                    downloadedBytes: spec.expectedBytes,
                    sha256Verified: true,
                    error: nil
                )
            }
        } catch {
            let msg = error.localizedDescription
            stateLock.withLock {
                packStates[spec.modelId]?.state = "error"
                packStates[spec.modelId]?.error = msg
                lastError = msg
            }
            emitVoiceEvent(
                [
                    "kind": "error",
                    "modelId": spec.modelId,
                    "error": msg
                ],
                coalesceKey: nil
            )
            throw error
        }
    }

    func deleteModel(modelId: String?) async -> [String: Any] {
        (try? await runOnWorker { [self] in
            self.ensureBootStateInitialized()
            let targetId: String = {
                let raw = (modelId ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                if !raw.isEmpty { return raw }
                return self.stateLock.withLock { self.selectedModelId }
            }()

            if targetId != Self.appleSpeechModelId {
                let loadedId = String(cString: pmc_voice_loaded_model_id())
                if loadedId == targetId {
                    pmc_voice_unload_model()
                }
                if let dir = try? self.packDirectoryURL(modelId: targetId, createIfNeeded: false) {
                    try? FileManager.default.removeItem(at: dir)
                }
                self.stateLock.withLock {
                    if Self.spec(for: targetId) != nil {
                        self.packStates[targetId] = PackRuntimeStatus()
                    }
                    if self.selectedModelId == targetId {
                        if AppleOnDeviceSpeechBootstrap.isAvailable() {
                            self.selectedModelId = Self.appleSpeechModelId
                        } else {
                            self.selectedModelId = Self.defaultWhisperFallbackModelId
                        }
                    }
                }
            }
            return self.buildStatusSnapshotSync()
        }) ?? buildStatusSnapshotSync()
    }

    private func loadPersistedVocabularyFromDisk() {
        guard let root = try? voiceRootDirectoryURL(createIfNeeded: false) else { return }
        let vocabURL = root.appendingPathComponent("vocabulary.tsv")
        guard let raw = try? String(contentsOf: vocabURL, encoding: .utf8), !raw.isEmpty else { return }
        applyVocabularyInternal(vocabularyTsv: raw, repoTerms: nil, workspacePaths: nil, persistToDisk: false)
    }

    private func applyVocabularyInternal(
        vocabularyTsv: String?,
        repoTerms: [String]?,
        workspacePaths: [String]?,
        persistToDisk: Bool
    ) {
        var terms: [String] = []
        var canonicalLines: [String] = []
        var seen = Set<String>()

        func pushTermLine(termRaw: String, soundsRaw: String?) {
            let t = termRaw.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !t.isEmpty, t.count <= 64 else { return }
            let key = t.lowercased()
            guard !seen.contains(key), terms.count < 64 else { return }
            seen.insert(key)
            terms.append(t)
            let soundsClean = (soundsRaw ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let isLegacyNumericWeight = !soundsClean.isEmpty && soundsClean.allSatisfy { $0.isNumber }
            if !soundsClean.isEmpty && !isLegacyNumericWeight {
                canonicalLines.append("\(t)\t\(soundsClean)")
            } else {
                canonicalLines.append(t)
            }
        }

        if let tsv = vocabularyTsv {
            for line in tsv.components(separatedBy: .newlines) {
                let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
                if trimmed.isEmpty || trimmed.hasPrefix("#") { continue }
                let cols = trimmed.components(separatedBy: "\t")
                let termCol = cols.first ?? trimmed
                let soundsCol = cols.count >= 2 ? cols[1] : nil
                pushTermLine(termRaw: termCol, soundsRaw: soundsCol)
            }
        }
        if let repoTerms {
            for term in repoTerms {
                pushTermLine(termRaw: term, soundsRaw: nil)
            }
        }

        let joinedTsv = canonicalLines.joined(separator: "\n")
        var dropped: Int32 = 0
        _ = joinedTsv.withCString { cStr in
            pmc_voice_set_vocabulary_tsv(cStr, &dropped)
        }

        stateLock.withLock {
            customVocabularyTerms = terms
            customVocabularyLines = canonicalLines
            if let workspacePaths {
                storedWorkspacePaths = Array(workspacePaths.prefix(512))
            }
        }

        if persistToDisk, let root = try? voiceRootDirectoryURL(createIfNeeded: true) {
            var vocabURL = root.appendingPathComponent("vocabulary.tsv")
            try? joinedTsv.write(to: vocabURL, atomically: true, encoding: .utf8)
            var rv = URLResourceValues()
            rv.isExcludedFromBackup = true
            try? vocabURL.setResourceValues(rv)
        }
    }

    func setVocabulary(
        vocabularyTsv: String?,
        repoTerms: [String]?,
        workspacePaths: [String]?
    ) async -> [String: Any] {
        await Task.detached(priority: .userInitiated) { [self] in
            self.applyVocabularyInternal(
                vocabularyTsv: vocabularyTsv,
                repoTerms: repoTerms,
                workspacePaths: workspacePaths,
                persistToDisk: true
            )
            return await self.getStatus()
        }.value
    }

    // MARK: - Pre-roll Helper

    func feedPrerollPcmF32(_ samples: [Float], sampleRateHz: Int = 16_000) {
        guard !samples.isEmpty else { return }
        samples.withUnsafeBufferPointer { ptr in
            pmc_voice_feed_preroll_f32(ptr.baseAddress, ptr.count, Int32(sampleRateHz))
        }
    }

    // MARK: - RPC: `voice.dictationStart`, `voice.dictationFinish`, `voice.dictationCancel`

    static let maxVocabularyTerms = 64
    static let maxVocabularyTermChars = 64
    static let maxVocabularySoundsChars = 192
    static let maxVocabularyTsvBytes = 65_536

    static func sanitizeVocabularyField(_ raw: String, maxChars: Int) -> String {
        let stripped = raw.unicodeScalars.filter { scalar in
            scalar != "\r" && scalar != "\n" && scalar != "\0"
        }
        let trimmed = String(String.UnicodeScalarView(stripped)).trimmingCharacters(in: .whitespaces)
        if trimmed.count <= maxChars {
            return trimmed
        }
        return String(trimmed.prefix(maxChars)).trimmingCharacters(in: .whitespaces)
    }

    static func buildSanitizedVocabularyTsv(
        customLines: [String],
        repoTerms: [String]?
    ) -> (terms: [String], tsv: String) {
        var terms: [String] = []
        var lines: [String] = []
        var seen = Set<String>()
        var totalBytes = 0

        func considerLine(_ rawLine: String) {
            guard terms.count < maxVocabularyTerms else { return }
            let cols = rawLine.components(separatedBy: "\t")
            let term = sanitizeVocabularyField(cols.first ?? "", maxChars: maxVocabularyTermChars)
            guard !term.isEmpty, !term.hasPrefix("#") else { return }
            let key = term.lowercased()
            guard !seen.contains(key) else { return }
            let sounds = cols.count >= 2
                ? sanitizeVocabularyField(cols[1], maxChars: maxVocabularySoundsChars)
                : ""
            let line = sounds.isEmpty ? term : "\(term)\t\(sounds)"
            let lineBytes = line.utf8.count + (lines.isEmpty ? 0 : 1)
            guard totalBytes + lineBytes <= maxVocabularyTsvBytes else { return }
            seen.insert(key)
            terms.append(term)
            lines.append(line)
            totalBytes += lineBytes
        }

        for line in customLines {
            considerLine(line)
        }
        if let repoTerms {
            for raw in repoTerms {
                considerLine(raw)
            }
        }
        return (terms, lines.joined(separator: "\n"))
    }

    func dictationStart(
        requestedEpoch: UInt64?,
        gesture: String?,
        language: String?,
        voiceStyle: String?,
        audioCues: Bool?,
        repoTerms: [String]?,
        workspacePaths: [String]?,
        modelIdOverride: String?
    ) async throws -> (epoch: UInt64, dictationMode: String, status: [String: Any]) {
        try await runOnWorker { [self] in
            self.ensureBootStateInitialized()
        }

        audioDuplex?.stopDuplex()
        await cancelIfActive(reason: "restarted")

        let dictationMode = (gesture?.lowercased() == "tap") ? "tap" : "hold"
        let (_, normalizedStyle) = Self.styleCode(from: voiceStyle)
        let lang = (language?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap {
            $0.isEmpty ? nil : $0
        } ?? "en"
        let cues = audioCues ?? false

        let (epoch, mergedVocab, mergedVocabTsv, mergedPathsNl, chosenModelId) = stateLock.withLock { () -> (UInt64, [String], String, String, String) in
            let nextEp: UInt64
            if let req = requestedEpoch, req > epochCounter {
                nextEp = req
            } else {
                nextEp = epochCounter + 1
            }
            epochCounter = nextEp
            activeEpoch = nextEp
            dictationState = "opening"
            activeDictationMode = dictationMode
            activeVoiceStyle = normalizedStyle
            activeLanguage = lang
            activeFixtureUrl = nil
            autoCapTriggeredEpoch = 0
            captureStartUptimeMs = Self.uptimeMs()
            lastPartialPollAt = CFAbsoluteTimeGetCurrent()
            lastStablePartial = ""
            lastTentativePartial = ""

            let sanitized = Self.buildSanitizedVocabularyTsv(
                customLines: customVocabularyLines,
                repoTerms: repoTerms
            )
            let paths = workspacePaths ?? storedWorkspacePaths
            let chosen = (modelIdOverride?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap {
                ($0.isEmpty || $0.lowercased() == "auto") ? nil : $0
            } ?? selectedModelId
            return (nextEp, sanitized.terms, sanitized.tsv, paths.joined(separator: "\n"), chosen)
        }
        var droppedVocab: Int32 = 0
        _ = mergedVocabTsv.withCString { cStr in
            pmc_voice_set_vocabulary_tsv(cStr, &droppedVocab)
        }

        setIdleTimerDisabledOnMain(true)
        emitVoiceEvent(
            [
                "kind": "dictation_state",
                "state": "opening",
                "epoch": epoch,
                "dictationMode": dictationMode,
                "elapsedMs": 0
            ],
            coalesceKey: nil
        )

        let vocabCsv = mergedVocab.joined(separator: ",")
        let fixtureEnv = ProcessInfo.processInfo.environment["PSIONIC_AUDIO_FIXTURE"]?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let hasFixture = (fixtureEnv?.isEmpty == false)

        // Ensure chosen Whisper model is loaded if available on disk; otherwise resolve Apple Speech vs auto-download Whisper Tiny Q5_1
        let resolvedEngine: Int = try await runOnWorker { [self] in
            if hasFixture && pmc_voice_is_model_loaded() &&
                !(modelIdOverride == Self.appleSpeechModelId && self.selectedModelId == Self.appleSpeechModelId)
            {
                return 0 // Whisper
            }
            if chosenModelId == Self.appleSpeechModelId && AppleOnDeviceSpeechBootstrap.isAvailable(languageCode: lang) {
                return 1 // Apple On-Device Speech
            }
            if let spec = Self.spec(for: chosenModelId) {
                let loadedId = String(cString: pmc_voice_loaded_model_id())
                if !pmc_voice_is_model_loaded() || loadedId != spec.modelId {
                    if self.verifyPackOnDisk(spec).verified {
                        _ = try self.loadVerifiedWhisperPackSync(spec)
                    }
                }
                if pmc_voice_is_model_loaded() {
                    return 0
                }
            }
            if pmc_voice_is_model_loaded() {
                return 0
            }
            // Check if any other verified Whisper pack is already resident on disk before falling back
            for candidate in Self.whisperCatalog where self.verifyPackOnDisk(candidate).verified {
                _ = try self.loadVerifiedWhisperPackSync(candidate)
                if pmc_voice_is_model_loaded() {
                    return 0
                }
            }
            if AppleOnDeviceSpeechBootstrap.isAvailable(languageCode: lang) {
                return 1
            }
            return -1
        }

        let useAppleSpeech: Bool
        if resolvedEngine == 1 {
            useAppleSpeech = true
        } else if resolvedEngine == 0 {
            useAppleSpeech = false
        } else if ProcessInfo.processInfo.environment["PSIONIC_VOICE_DISABLE_AUTO_DOWNLOAD"] != "1" {
            let fallbackPackId = Self.spec(for: chosenModelId)?.modelId ?? Self.defaultWhisperFallbackModelId
            _ = try await prepareModel(
                modelId: fallbackPackId,
                preferredBackendOverride: nil,
                seedLocalPath: nil,
                baseUrlOverride: nil,
                allowCellular: true
            )
            useAppleSpeech = false
        } else {
            throw PsionicVoiceError.runtimeFailure(
                "No voice model loaded; prepare a Whisper pack or enable Apple On-Device Speech"
            )
        }

        let beginRc = lang.withCString { langC in
            vocabCsv.withCString { vocabC in
                mergedPathsNl.withCString { pathsC in
                    pmc_voice_begin_utterance(
                        epoch,
                        16_000,
                        cues,
                        cues ? 85 : 0,
                        langC,
                        vocabC,
                        pathsC
                    )
                }
            }
        }
        guard beginRc == 0 else {
            stateLock.withLock {
                dictationState = "error"
                activeEpoch = 0
                lastError = "Failed initializing native utterance epoch"
            }
            setIdleTimerDisabledOnMain(false)
            throw PsionicVoiceError.runtimeFailure("Failed initializing native utterance epoch")
        }

        // Deterministic `PSIONIC_AUDIO_FIXTURE` path: NEVER touches AVAudioEngine hardware mic or speakers!
        if hasFixture, let fixturePath = fixtureEnv {
            var bars = [UInt8](repeating: 0, count: 16)
            var rmsQ15: Int64 = 0
            var durMs: Int64 = 0
            var errBuf = [CChar](repeating: 0, count: 512)
            let wavRc = fixturePath.withCString { wavC in
                bars.withUnsafeMutableBufferPointer { barsPtr in
                    pmc_voice_load_wav_fixture_into_utterance(
                        epoch,
                        wavC,
                        barsPtr.baseAddress,
                        &rmsQ15,
                        &durMs,
                        &errBuf,
                        errBuf.count
                    )
                }
            }
            if wavRc != 0 {
                let msg = String(cString: errBuf)
                stateLock.withLock {
                    dictationState = "error"
                    activeEpoch = 0
                    lastError = msg
                }
                setIdleTimerDisabledOnMain(false)
                emitVoiceEvent(
                    ["kind": "dictation_state", "state": "error", "epoch": epoch, "error": msg],
                    coalesceKey: nil
                )
                throw PsionicVoiceError.runtimeFailure(msg.isEmpty ? "Failed loading WAV fixture" : msg)
            }

            let fixtureUrl = URL(fileURLWithPath: fixturePath)
            stateLock.withLock {
                dictationState = "listening"
                activeFixtureUrl = fixtureUrl
                activeUsingAppleSpeech = useAppleSpeech
            }
            let barsInts = bars.map { Int($0) }
            emitVoiceEvent(
                [
                    "kind": "dictation_state",
                    "state": "listening",
                    "epoch": epoch,
                    "dictationMode": dictationMode,
                    "elapsedMs": durMs,
                    "barsQ8": barsInts,
                    "micRmsQ15": rmsQ15
                ],
                coalesceKey: nil
            )
            if !useAppleSpeech && durMs >= 900 {
                workerQueue.async { [weak self] in
                    guard let self else { return }
                    var pPtr: UnsafeMutablePointer<CChar>?
                    var pLen: Int = 0
                    let rc = pmc_voice_poll_partial_json(epoch, &pPtr, &pLen)
                    guard rc == 0, let validPtr = pPtr, pLen > 0 else {
                        if let validPtr = pPtr { pmc_voice_free_string(validPtr) }
                        return
                    }
                    defer { pmc_voice_free_string(validPtr) }
                    let data = Data(bytes: validPtr, count: pLen)
                    guard let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return }
                    let stable = (obj["stable"] as? String) ?? ""
                    let tentative = (obj["tentative"] as? String) ?? ""
                    guard !stable.isEmpty || !tentative.isEmpty else { return }
                    let shouldEmit = self.stateLock.withLock { () -> Bool in
                        guard self.activeEpoch == epoch, self.dictationState == "listening" else { return false }
                        self.lastStablePartial = stable
                        self.lastTentativePartial = tentative
                        return true
                    }
                    if shouldEmit {
                        self.emitVoiceEvent(
                            [
                                "kind": "dictation_partial",
                                "epoch": epoch,
                                "stable": stable,
                                "tentative": tentative
                            ],
                            coalesceKey: nil
                        )
                    }
                }
            }
            let snap = await getStatus()
            return (epoch, dictationMode, snap)
        }

        // Live hardware microphone capture path
        #if targetEnvironment(simulator)
        let simAudioMock = ProcessInfo.processInfo.environment["PSIONIC_SIM_AUDIO_MOCK"] == "1"
        #else
        let simAudioMock = false
        #endif

        if !simAudioMock {
            let granted = await AVAudioApplication.requestRecordPermission()
            if !granted {
                pmc_voice_cancel(epoch)
                stateLock.withLock {
                    dictationState = "error"
                    activeEpoch = 0
                    lastError = PsionicVoiceError.microphonePermissionDenied.localizedDescription
                }
                setIdleTimerDisabledOnMain(false)
                emitVoiceEvent(
                    [
                        "kind": "dictation_state",
                        "state": "error",
                        "epoch": epoch,
                        "error": PsionicVoiceError.microphonePermissionDenied.localizedDescription
                    ],
                    coalesceKey: nil
                )
                throw PsionicVoiceError.microphonePermissionDenied
            }

            if useAppleSpeech {
                try await appleSpeech.startLiveSession(
                    languageCode: lang,
                    contextualStrings: mergedVocab
                ) { [weak self] partial in
                    self?.emitVoiceEvent(
                        [
                            "kind": "dictation_partial",
                            "epoch": epoch,
                            "stable": "",
                            "tentative": partial
                        ],
                        coalesceKey: "dictation_partial"
                    )
                }
            }

            do {
                try startLiveAudioEngineTap(epoch: epoch, useAppleSpeech: useAppleSpeech)
            } catch {
                appleSpeech.cancel()
                pmc_voice_cancel(epoch)
                stateLock.withLock {
                    dictationState = "error"
                    activeEpoch = 0
                    lastError = error.localizedDescription
                }
                setIdleTimerDisabledOnMain(false)
                emitVoiceEvent(
                    [
                        "kind": "dictation_state",
                        "state": "error",
                        "epoch": epoch,
                        "error": error.localizedDescription
                    ],
                    coalesceKey: nil
                )
                throw error
            }
        }

        stateLock.withLock {
            dictationState = "listening"
            activeUsingAppleSpeech = useAppleSpeech
        }
        emitVoiceEvent(
            [
                "kind": "dictation_state",
                "state": "listening",
                "epoch": epoch,
                "dictationMode": dictationMode,
                "elapsedMs": 0,
                "barsQ8": Array(repeating: 0, count: 16),
                "micRmsQ15": 0
            ],
            coalesceKey: nil
        )
        let snap = await getStatus()
        return (epoch, dictationMode, snap)
    }

    private func startLiveAudioEngineTap(epoch: UInt64, useAppleSpeech: Bool) throws {
        tearDownLiveAudioCapture()
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(
            .playAndRecord,
            mode: .measurement,
            options: [.defaultToSpeaker, .allowBluetooth, .allowBluetoothA2DP]
        )
        try? session.setPreferredSampleRate(16_000)
        try? session.setPreferredIOBufferDuration(0.02)
        try session.setActive(true, options: .notifyOthersOnDeactivation)

        let engine = AVAudioEngine()
        let inputNode = engine.inputNode
        let hwFormat = inputNode.inputFormat(forBus: 0)
        guard hwFormat.sampleRate > 0, hwFormat.channelCount > 0 else {
            throw PsionicVoiceError.runtimeFailure("Audio input node format unavailable")
        }

        let rateHz = Int32(hwFormat.sampleRate.rounded())
        inputNode.installTap(onBus: 0, bufferSize: 1024, format: hwFormat) { [weak self] buffer, _ in
            self?.handleLiveInputBuffer(
                buffer,
                epoch: epoch,
                sampleRateHz: rateHz,
                useAppleSpeech: useAppleSpeech
            )
        }
        do {
            try engine.start()
            stateLock.withLock {
                audioEngine = engine
            }
        } catch {
            inputNode.removeTap(onBus: 0)
            throw error
        }
    }

    private func handleLiveInputBuffer(
        _ buffer: AVAudioPCMBuffer,
        epoch: UInt64,
        sampleRateHz: Int32,
        useAppleSpeech: Bool
    ) {
        let frames = Int(buffer.frameLength)
        guard frames > 0, let ch0 = buffer.floatChannelData?[0] else { return }

        if useAppleSpeech {
            appleSpeech.appendAudioBuffer(buffer)
        }

        var bars = [UInt8](repeating: 0, count: 16)
        var rmsQ15: Int64 = 0
        let totalSamples = bars.withUnsafeMutableBufferPointer { barsPtr in
            pmc_voice_push_pcm_f32(
                epoch,
                ch0,
                frames,
                sampleRateHz,
                barsPtr.baseAddress,
                &rmsQ15
            )
        }
        guard totalSamples >= 0 else { return }

        let (mode, startMs, shouldAutoCap) = stateLock.withLock { () -> (String, Int64, Bool) in
            let capReached = totalSamples >= 960_000 && autoCapTriggeredEpoch != epoch
            if capReached {
                autoCapTriggeredEpoch = epoch
            }
            return (activeDictationMode, captureStartUptimeMs, capReached)
        }
        let elapsedMs = max(0, Self.uptimeMs() - startMs)
        emitVoiceEvent(
            [
                "kind": "dictation_state",
                "state": "listening",
                "epoch": epoch,
                "dictationMode": mode,
                "elapsedMs": elapsedMs,
                "barsQ8": bars.map { Int($0) },
                "micRmsQ15": rmsQ15
            ],
            coalesceKey: "dictation_state"
        )

        if !useAppleSpeech {
            let now = CFAbsoluteTimeGetCurrent()
            let shouldPollPartial = stateLock.withLock { () -> Bool in
                guard !partialPollInFlight,
                      totalSamples >= 14_400,
                      now - lastPartialPollAt >= Self.partialPollIntervalSec
                else {
                    return false
                }
                partialPollInFlight = true
                lastPartialPollAt = now
                return true
            }
            if shouldPollPartial {
                workerQueue.async { [weak self] in
                    guard let self else { return }
                    defer {
                        self.stateLock.withLock { self.partialPollInFlight = false }
                    }
                    var pPtr: UnsafeMutablePointer<CChar>?
                    var pLen: Int = 0
                    let rc = pmc_voice_poll_partial_json(epoch, &pPtr, &pLen)
                    guard rc == 0, let validPtr = pPtr, pLen > 0 else {
                        if let validPtr = pPtr { pmc_voice_free_string(validPtr) }
                        return
                    }
                    defer { pmc_voice_free_string(validPtr) }
                    let data = Data(bytes: validPtr, count: pLen)
                    guard let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
                        return
                    }
                    let stable = (obj["stable"] as? String) ?? ""
                    let tentative = (obj["tentative"] as? String) ?? ""
                    let shouldEmit = self.stateLock.withLock { () -> Bool in
                        guard self.activeEpoch == epoch,
                              self.dictationState == "listening",
                              stable != self.lastStablePartial || tentative != self.lastTentativePartial
                        else {
                            return false
                        }
                        self.lastStablePartial = stable
                        self.lastTentativePartial = tentative
                        return true
                    }
                    if shouldEmit {
                        self.emitVoiceEvent(
                            [
                                "kind": "dictation_partial",
                                "epoch": epoch,
                                "stable": stable,
                                "tentative": tentative
                            ],
                            coalesceKey: nil
                        )
                    }
                }
            }
        }

        if shouldAutoCap {
            Task {
                _ = try? await self.dictationFinish(
                    epoch: epoch,
                    heldMs: nil,
                    voiceStyle: nil,
                    noiseFloorRms: nil
                )
            }
        }
    }

    private func tearDownLiveAudioCapture() {
        let engine = stateLock.withLock { () -> AVAudioEngine? in
            let eng = audioEngine
            audioEngine = nil
            return eng
        }
        if let engine {
            engine.inputNode.removeTap(onBus: 0)
            engine.stop()
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        }
    }

    func dictationFinish(
        epoch: UInt64?,
        heldMs: Int64?,
        voiceStyle: String?,
        noiseFloorRms: Int64?
    ) async throws -> (epoch: UInt64, dictationMode: String, dictation: [String: Any]?, status: [String: Any]) {
        let resolvedEpoch = stateLock.withLock { epoch ?? activeEpoch }
        guard resolvedEpoch > 0 else {
            setIdleTimerDisabledOnMain(false)
            let snap = await getStatus()
            return (0, "hold", nil, snap)
        }

        // Hold-vs-tap release classification (`#authority` `pmc_voice_classify_release`):
        // When started via press (`hold`) and released quickly (`PMC_VOICE_RELEASE_TAP`),
        // latch into hands-free `tap` toggle mode so capture continues until `✓` or `✕`.
        if let heldMs {
            let releaseKind = pmc_voice_classify_release(heldMs)
            if releaseKind == PMC_VOICE_RELEASE_INVALID {
                _ = await dictationCancel(epoch: resolvedEpoch, reason: "invalid_release")
                throw PsionicVoiceError.invalidReleaseGesture
            }
            let currentMode = stateLock.withLock { activeDictationMode }
            if releaseKind == PMC_VOICE_RELEASE_TAP && currentMode == "hold" {
                let elapsed = stateLock.withLock { () -> Int64 in
                    activeDictationMode = "tap"
                    return max(0, Self.uptimeMs() - captureStartUptimeMs)
                }
                emitVoiceEvent(
                    [
                        "kind": "dictation_state",
                        "state": "listening",
                        "epoch": resolvedEpoch,
                        "dictationMode": "tap",
                        "elapsedMs": elapsed
                    ],
                    coalesceKey: nil
                )
                let snap = await getStatus()
                return (resolvedEpoch, "tap", nil, snap)
            }
        }

        let (mode, styleStr, lang, fixtureUrl, usedApple, vocabTerms, hasLiveEngine) = stateLock.withLock {
            () -> (String, String, String, URL?, Bool, [String], Bool) in
            let m = activeDictationMode
            let st = voiceStyle ?? activeVoiceStyle
            let lg = activeLanguage
            let fx = activeFixtureUrl
            let ap = activeUsingAppleSpeech
            let vc = customVocabularyTerms
            let live = audioEngine != nil
            dictationState = "transcribing"
            return (m, st, lg, fx, ap, vc, live)
        }

        // Capture trailing consonant release tail on live hold-to-talk before stopping mic tap
        if mode == "hold", hasLiveEngine, fixtureUrl == nil {
            let tailSamples = pmc_voice_release_tail_samples(16_000)
            let tailMs = max(0, min(180, (tailSamples * 1000) / 16_000))
            if tailMs > 0 {
                try? await Task.sleep(nanoseconds: UInt64(tailMs) * 1_000_000)
            }
        }

        tearDownLiveAudioCapture()

        emitVoiceEvent(
            [
                "kind": "dictation_state",
                "state": "transcribing",
                "epoch": resolvedEpoch,
                "dictationMode": mode
            ],
            coalesceKey: nil
        )

        let (styleCode, normalizedStyle) = Self.styleCode(from: styleStr)
        let noiseFloor = noiseFloorRms ?? 120

        var externalTranscript: String?
        var externalModelId: String?
        var externalBackend: String?
        var appleDecodeMs: Double = 0.0

        if usedApple {
            let t0 = CFAbsoluteTimeGetCurrent()
            if let fixtureUrl {
                externalTranscript = (try? await appleSpeech.transcribeAudioFile(
                    url: fixtureUrl,
                    languageCode: lang,
                    contextualStrings: vocabTerms
                )) ?? ""
            } else {
                externalTranscript = (try? await appleSpeech.finishLiveSession()) ?? ""
            }
            appleDecodeMs = (CFAbsoluteTimeGetCurrent() - t0) * 1000.0
            externalModelId = Self.appleSpeechModelId
            externalBackend = "apple_speech"
        }

        do {
            let parsed = try await runOnWorker { [self] () -> [String: Any] in
                var outPtr: UnsafeMutablePointer<CChar>?
                var outLen: Int = 0
                var errBuf = [CChar](repeating: 0, count: 512)

                let rc: Int32
                if let extText = externalTranscript,
                   let extMid = externalModelId,
                   let extBk = externalBackend
                {
                    rc = extText.withCString { extTextC in
                        extMid.withCString { extMidC in
                            extBk.withCString { extBkC in
                                pmc_voice_finish_json(
                                    resolvedEpoch,
                                    styleCode,
                                    noiseFloor,
                                    extTextC,
                                    extMidC,
                                    extBkC,
                                    &outPtr,
                                    &outLen,
                                    &errBuf,
                                    errBuf.count
                                )
                            }
                        }
                    }
                } else {
                    rc = pmc_voice_finish_json(
                        resolvedEpoch,
                        styleCode,
                        noiseFloor,
                        nil,
                        nil,
                        nil,
                        &outPtr,
                        &outLen,
                        &errBuf,
                        errBuf.count
                    )
                }

                guard rc == 0, let validPtr = outPtr else {
                    let msg = String(cString: errBuf)
                    throw PsionicVoiceError.runtimeFailure(
                        msg.isEmpty ? "Native voice transcription failed" : msg
                    )
                }
                defer { pmc_voice_free_string(validPtr) }

                let data = Data(bytes: validPtr, count: outLen)
                guard var json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
                    throw PsionicVoiceError.runtimeFailure("Malformed JSON from pmc_voice_finish_json")
                }
                json["style"] = normalizedStyle
                if usedApple && ((json["decodeMs"] as? Double) ?? 0.0) == 0.0 {
                    json["decodeMs"] = appleDecodeMs
                }
                return json
            }

            let durationMs = (parsed["durationMs"] as? NSNumber)?.doubleValue ?? 0.0
            let decodeMs = (parsed["decodeMs"] as? NSNumber)?.doubleValue ?? 0.0
            let cancelled = (parsed["cancelled"] as? Bool) ?? false

            stateLock.withLock {
                if activeEpoch == resolvedEpoch {
                    dictationState = "idle"
                    activeEpoch = 0
                    activeFixtureUrl = nil
                    activeUsingAppleSpeech = false
                }
                lastDecodeMs = decodeMs
                if durationMs > 0 {
                    let rtfVal = decodeMs / durationMs
                    lastRtf = rtfVal
                    let permille = Int32(max(1, min(10_000, Int((rtfVal * 1000.0).rounded()))))
                    recentRtfPermille.append(permille)
                    if recentRtfPermille.count > 5 {
                        recentRtfPermille.removeFirst(recentRtfPermille.count - 5)
                    }
                }
                lastError = nil
            }
            setIdleTimerDisabledOnMain(false)

            if !cancelled {
                var resultEvent: [String: Any] = [
                    "kind": "dictation_result",
                    "epoch": resolvedEpoch,
                    "text": (parsed["text"] as? String) ?? "",
                    "rawText": (parsed["rawText"] as? String) ?? "",
                    "durationMs": parsed["durationMs"] ?? 0,
                    "decodeMs": decodeMs,
                    "modelId": (parsed["modelId"] as? String) ?? "",
                    "backend": (parsed["backend"] as? String) ?? "",
                    "detectedLanguage": (parsed["detectedLanguage"] as? String) ?? "",
                    "vocabReplacedCount": (parsed["vocabReplacedCount"] as? Int) ?? 0,
                    "silentSkipped": (parsed["silentSkipped"] as? Bool) ?? false,
                    "cappedAt60s": (parsed["cappedAt60s"] as? Bool) ?? false
                ]
                if let style = parsed["style"] as? String {
                    resultEvent["style"] = style
                }
                emitVoiceEvent(resultEvent, coalesceKey: nil)
            }
            emitVoiceEvent(
                [
                    "kind": "dictation_state",
                    "state": "idle",
                    "epoch": resolvedEpoch
                ],
                coalesceKey: nil
            )

            let snap = await getStatus()
            return (resolvedEpoch, mode, parsed, snap)
        } catch {
            stateLock.withLock {
                if activeEpoch == resolvedEpoch {
                    dictationState = "error"
                    activeEpoch = 0
                    activeFixtureUrl = nil
                    activeUsingAppleSpeech = false
                }
                lastError = error.localizedDescription
            }
            setIdleTimerDisabledOnMain(false)
            emitVoiceEvent(
                [
                    "kind": "dictation_state",
                    "state": "error",
                    "epoch": resolvedEpoch,
                    "error": error.localizedDescription
                ],
                coalesceKey: nil
            )
            throw error
        }
    }

    func dictationCancel(epoch: UInt64?, reason: String?) async -> [String: Any] {
        let targetEpoch = stateLock.withLock { () -> UInt64 in
            let ep = epoch ?? activeEpoch
            if activeEpoch == ep || epoch == nil {
                dictationState = "idle"
                activeEpoch = 0
                activeFixtureUrl = nil
                activeUsingAppleSpeech = false
            }
            return ep
        }

        tearDownLiveAudioCapture()
        appleSpeech.cancel()
        pmc_voice_cancel(targetEpoch)
        setIdleTimerDisabledOnMain(false)

        var ev: [String: Any] = [
            "kind": "dictation_state",
            "state": "idle",
            "epoch": targetEpoch
        ]
        if let reason, !reason.isEmpty {
            ev["reason"] = reason
        }
        emitVoiceEvent(ev, coalesceKey: nil)
        return await getStatus()
    }

    func cancelIfActive(reason: String) async {
        let active = stateLock.withLock { dictationState != "idle" || activeEpoch > 0 }
        if active {
            _ = await dictationCancel(epoch: nil, reason: reason)
        }
    }

    static func uptimeMs() -> Int64 {
        Int64(ProcessInfo.processInfo.systemUptime * 1000.0)
    }

    struct ResolvedHardwareBenchPaths {
        let parakeet110mPath: String
        let nemotronPath: String
        let clip5sPath: String
        let stagesDir: String
        let receiptOutputURL: URL
    }

    static func resolveHardwareBenchPaths() -> ResolvedHardwareBenchPaths? {
        let fm = FileManager.default
        let env = ProcessInfo.processInfo.environment
        let docsDir = fm.urls(for: .documentDirectory, in: .userDomainMask).first
            ?? URL(fileURLWithPath: NSTemporaryDirectory(), isDirectory: true)
        let stagedRoot = docsDir.appendingPathComponent("voice-bench", isDirectory: true)
        let appSupportVoice = (try? fm.url(
            for: .applicationSupportDirectory,
            in: .userDomainMask,
            appropriateFor: nil,
            create: false
        ))?.appendingPathComponent("PsionicModels/voice", isDirectory: true)

        func firstExisting(_ candidates: [String?]) -> String? {
            for raw in candidates {
                guard let path = raw?.trimmingCharacters(in: .whitespacesAndNewlines),
                      !path.isEmpty,
                      fm.fileExists(atPath: path)
                else {
                    continue
                }
                return path
            }
            return nil
        }

        let p110m = firstExisting([
            env["PSIONIC_BENCH_PARAKEET_110M_PATH"],
            stagedRoot.appendingPathComponent("psionic-parakeet-tdt-110m-q8.pq8").path,
            appSupportVoice?.appendingPathComponent("psionic-parakeet-tdt-110m-q8/psionic-parakeet-tdt-110m-q8.pq8").path
        ])
        let nemotron = firstExisting([
            env["PSIONIC_BENCH_NEMOTRON_PATH"],
            stagedRoot.appendingPathComponent("psionic-nemotron-streaming-en-q8.pq8").path,
            appSupportVoice?.appendingPathComponent("psionic-nemotron-streaming-en-q8/psionic-nemotron-streaming-en-q8.pq8").path
        ])
        let clip5s = firstExisting([
            env["PSIONIC_BENCH_CLIP5S_PATH"],
            stagedRoot.appendingPathComponent("6930-75918-0002.pcm").path,
            stagedRoot.appendingPathComponent("6930-75918-0002.wav").path
        ])
        let stages = firstExisting([
            env["PSIONIC_BENCH_STAGES_DIR"],
            stagedRoot.appendingPathComponent("stages", isDirectory: true).path
        ])

        guard let p110m, let nemotron, let clip5s, let stages else {
            return nil
        }
        let receiptURL = env["PSIONIC_BENCH_RECEIPT_OUT"]
            .map { URL(fileURLWithPath: $0) }
            ?? docsDir.appendingPathComponent("voice-bench-receipt.json")
        return ResolvedHardwareBenchPaths(
            parakeet110mPath: p110m,
            nemotronPath: nemotron,
            clip5sPath: clip5s,
            stagesDir: stages,
            receiptOutputURL: receiptURL
        )
    }

    static func runHardwareBenchmarkJson(
        paths: ResolvedHardwareBenchPaths,
        preferredBackend: Int32 = PMC_VOICE_BACKEND_METAL
    ) throws -> (rawJson: String, parsed: [String: Any], exitCode: Int32) {
        var outPtr: UnsafeMutablePointer<CChar>?
        var outLen: Int = 0
        var errBuf = [CChar](repeating: 0, count: 512)

        let rc = paths.parakeet110mPath.withCString { p110C in
            paths.nemotronPath.withCString { nemC in
                paths.clip5sPath.withCString { clipC in
                    paths.stagesDir.withCString { stgC in
                        pmc_voice_run_hardware_bench_json(
                            p110C,
                            nemC,
                            clipC,
                            stgC,
                            preferredBackend,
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
            if let outPtr {
                pmc_voice_free_string(outPtr)
            }
        }
        guard let outPtr else {
            let reason = String(cString: errBuf)
            throw PsionicVoiceError.runtimeFailure(
                reason.isEmpty ? "pmc_voice_run_hardware_bench_json returned nil JSON (rc=\(rc))" : reason
            )
        }
        let rawJson = String(cString: outPtr)
        try? FileManager.default.createDirectory(
            at: paths.receiptOutputURL.deletingLastPathComponent(),
            withIntermediateDirectories: true
        )
        try rawJson.data(using: .utf8)?.write(to: paths.receiptOutputURL, options: .atomic)
        print("PSIONIC_PHYSICAL_VOICE_BENCH_JSON=\(rawJson)")

        guard let data = rawJson.data(using: .utf8),
              let parsed = try JSONSerialization.jsonObject(with: data) as? [String: Any]
        else {
            throw PsionicVoiceError.runtimeFailure("Malformed JSON emitted by pmc_voice_run_hardware_bench_json")
        }
        return (rawJson, parsed, rc)
    }
}
