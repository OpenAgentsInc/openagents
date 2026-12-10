// Firm reason: 6 (iOS AVFoundation + URLSession bridge connecting OpenAgents iOS to the user's Mac zero-Python Psionic Sarah voice + environment-control stack over Tailscale HTTPS or local Simulator loopback).
import AVFoundation
import Foundation

/// Delegate proxy for AVAudioPlayer so SarahPsionicVoiceBridge stays @MainActor-isolated.
private final class SarahAudioPlayerProxy: NSObject, AVAudioPlayerDelegate {
    var onFinished: (() -> Void)?
    func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        onFinished?()
    }
    func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: Error?) {
        onFinished?()
    }
}

/// Native iOS hands-free voice session targeting the user's Mac zero-Python Psionic Sarah stack:
///   - Real iPhone (TestFlight): https://macbook-pro-m5.tailaeab8f.ts.net:8443 (Tailscale HTTPS)
///   - iOS Simulator: http://127.0.0.1:5180 first, then Tailscale HTTPS
///   - Optional UserDefaults override key: `oa.sarah.psionicHostUrl`
@MainActor
final class SarahPsionicVoiceBridge {
    static let defaultTailscaleURL = "https://macbook-pro-m5.tailaeab8f.ts.net:8443"
    static let defaultSimulatorURL = "http://127.0.0.1:5180"
    static let defaultVoicePreset = "kokoro:af_sarah*0.60+af_kore*0.40"
    static let hostUrlDefaultsKey = "oa.sarah.psionicHostUrl"
    static let voicePresetDefaultsKey = "oa.sarah.voicePreset"

    var onStateChanged: (([String: Any]) -> Void)?
    var onLevel: ((Double, Double) -> Void)?
    var onTurnResult: (([String: Any]) -> Void)?

    private(set) var isActive: Bool = false
    private(set) var status: String = "idle"       // idle | connecting | connected | error
    private(set) var activity: String = "idle"     // idle | listening | thinking | speaking
    private(set) var isMuted: Bool = false
    private(set) var micActive: Bool = false
    private(set) var micNotice: String?
    private(set) var errorMessage: String?
    private(set) var resolvedBaseURL: String?
    private(set) var modelName: String = "psionic/qwen4-35b-a3b"
    private(set) var voicePreset: String

    private let session: URLSession
    private var audioEngine: AVAudioEngine?
    private var audioPlayer: AVAudioPlayer?
    private var playerProxy: SarahAudioPlayerProxy?
    private var outputMeterTimer: Timer?
    private var activeTurnTask: Task<Void, Never>?

    // VAD capture state (16 kHz mono Int16 PCM = 32,000 bytes/sec)
    private var preRollData = Data()
    private var speechData = Data()
    private var inSpeech = false
    private var silentMs: Double = 0
    private var bargeInLoudFrames = 0
    private var busy = false
    private var turnSeq = 0
    private var lastLevelEmitAt: TimeInterval = 0

    init() {
        let savedPreset = UserDefaults.standard.string(forKey: Self.voicePresetDefaultsKey)?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        self.voicePreset = (savedPreset?.isEmpty == false) ? savedPreset! : Self.defaultVoicePreset

        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 60
        config.timeoutIntervalForResource = 75
        config.waitsForConnectivity = false
        self.session = URLSession(configuration: config)
    }

    // MARK: - Endpoint Discovery

    func candidateBaseURLs() -> [String] {
        var urls: [String] = []
        if let custom = UserDefaults.standard.string(forKey: Self.hostUrlDefaultsKey)?
            .trimmingCharacters(in: .whitespacesAndNewlines),
           !custom.isEmpty {
            urls.append(custom.hasSuffix("/") ? String(custom.dropLast()) : custom)
        }
        if let resolved = resolvedBaseURL, !urls.contains(resolved) {
            urls.append(resolved)
        }
        #if targetEnvironment(simulator)
        for fallback in [Self.defaultSimulatorURL, Self.defaultTailscaleURL] where !urls.contains(fallback) {
            urls.append(fallback)
        }
        #else
        if !urls.contains(Self.defaultTailscaleURL) {
            urls.append(Self.defaultTailscaleURL)
        }
        #endif
        return urls
    }

    func setHostURL(_ raw: String?) {
        let trimmed = raw?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if trimmed.isEmpty {
            UserDefaults.standard.removeObject(forKey: Self.hostUrlDefaultsKey)
        } else {
            let normalized = trimmed.hasSuffix("/") ? String(trimmed.dropLast()) : trimmed
            UserDefaults.standard.set(normalized, forKey: Self.hostUrlDefaultsKey)
        }
        resolvedBaseURL = nil
    }

    func setVoicePreset(_ raw: String?) {
        let trimmed = raw?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard !trimmed.isEmpty else { return }
        voicePreset = trimmed
        UserDefaults.standard.set(trimmed, forKey: Self.voicePresetDefaultsKey)
        emitState()
    }

    func currentMicPermissionString() -> String {
        switch AVAudioApplication.shared.recordPermission {
        case .granted: return "granted"
        case .denied: return "denied"
        case .undetermined: return "not-determined"
        @unknown default: return "unknown"
        }
    }

    func probeHealth(timeoutSeconds: TimeInterval = 5.0) async -> [String: Any] {
        let candidates = candidateBaseURLs()
        var lastError = "Could not reach Mac Psionic Sarah over Tailscale."
        for base in candidates {
            guard let url = URL(string: "\(base)/api/mobile-health") else { continue }
            var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: timeoutSeconds)
            req.httpMethod = "GET"
            req.setValue("application/json", forHTTPHeaderField: "Accept")
            do {
                let (data, resp) = try await session.data(for: req)
                guard let http = resp as? HTTPURLResponse, (200..<300).contains(http.statusCode),
                      let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
                      (json["ok"] as? Bool) == true else {
                    lastError = "Mac Sarah server returned non-200 at \(base)"
                    continue
                }
                resolvedBaseURL = base
                if let m = json["model"] as? String, !m.isEmpty {
                    modelName = m
                }
                var out = json
                out["ok"] = true
                out["mode"] = "psionic_ios_native"
                out["configured"] = true
                out["source"] = "desktop_secret"
                out["baseUrl"] = base
                out["model"] = modelName
                out["voiceName"] = voicePreset
                out["micPermission"] = currentMicPermissionString()
                return out
            } catch {
                lastError = "\(base): \(error.localizedDescription)"
            }
        }
        return [
            "ok": false,
            "mode": "psionic_ios_native",
            "configured": false,
            "source": "none",
            "model": modelName,
            "voiceName": voicePreset,
            "micPermission": currentMicPermissionString(),
            "error": "Mac Sarah unreachable (\(lastError)). Ensure Tailscale is connected on iPhone and your Mac is awake."
        ]
    }

    // MARK: - Session Lifecycle

    func statePayload() -> [String: Any] {
        var payload: [String: Any] = [
            "mode": "psionic_ios_native",
            "active": isActive,
            "status": status,
            "activity": activity,
            "muted": isMuted,
            "micActive": micActive,
            "model": modelName,
            "voiceName": voicePreset,
            "baseUrl": resolvedBaseURL ?? candidateBaseURLs().first ?? Self.defaultTailscaleURL,
            "micPermission": currentMicPermissionString(),
        ]
        if let notice = micNotice, !notice.isEmpty {
            payload["micNotice"] = notice
        }
        if let err = errorMessage, !err.isEmpty {
            payload["error"] = err
        }
        return payload
    }

    private func emitState() {
        onStateChanged?(statePayload())
    }

    func startSession(
        voicePreset requestedPreset: String? = nil,
        preserveConversation: Bool = false
    ) async -> [String: Any] {
        if let requestedPreset, !requestedPreset.isEmpty,
           requestedPreset.hasPrefix("kokoro:") || requestedPreset.hasPrefix("csm:") || requestedPreset.hasPrefix("orpheus:") {
            setVoicePreset(requestedPreset)
        }

        status = "connecting"
        activity = "idle"
        errorMessage = nil
        micNotice = nil
        emitState()

        let health = await probeHealth(timeoutSeconds: 6.0)
        guard (health["ok"] as? Bool) == true else {
            status = "error"
            activity = "idle"
            isActive = false
            errorMessage = (health["error"] as? String) ?? "Mac Psionic Sarah is unreachable."
            emitState()
            return health
        }

        if !preserveConversation {
            Task { [weak self] in
                await self?.resetConversation()
            }
        }

        // Request mic permission if undetermined; allow typing fallback if denied or unavailable in Simulator.
        let micGranted = await requestMicPermissionIfNeeded()
        if micGranted {
            do {
                try startAudioCaptureEngine()
                micActive = true
                micNotice = nil
            } catch {
                micActive = false
                micNotice = "Mic unavailable (\(error.localizedDescription)) — type below to talk to Sarah."
            }
        } else {
            micActive = false
            micNotice = "Microphone permission denied — type below to talk to Sarah."
        }

        isActive = true
        isMuted = false
        status = "connected"
        activity = "listening"
        errorMessage = nil
        emitState()

        var res = health
        res["micActive"] = micActive
        if let notice = micNotice {
            res["micNotice"] = notice
        }
        res["micPermission"] = currentMicPermissionString()
        return res
    }

    func stopSession() {
        activeTurnTask?.cancel()
        activeTurnTask = nil
        stopPlaybackOnly()
        stopAudioCaptureEngine()
        busy = false
        inSpeech = false
        preRollData.removeAll(keepingCapacity: false)
        speechData.removeAll(keepingCapacity: false)
        silentMs = 0
        bargeInLoudFrames = 0
        isActive = false
        isMuted = false
        micActive = false
        status = "idle"
        activity = "idle"
        errorMessage = nil
        micNotice = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: [.notifyOthersOnDeactivation])
        onLevel?(0, 0)
        emitState()
    }

    func setMuted(_ muted: Bool) {
        isMuted = muted
        if muted {
            onLevel?(0, 0)
            if inSpeech && speechData.count >= 12_800 && !busy {
                flushSpeechUtterance()
            } else {
                inSpeech = false
                speechData.removeAll(keepingCapacity: true)
                silentMs = 0
            }
        }
        emitState()
    }

    func interrupt() {
        turnSeq += 1
        activeTurnTask?.cancel()
        activeTurnTask = nil
        stopPlaybackOnly()
        busy = false
        inSpeech = false
        speechData.removeAll(keepingCapacity: true)
        silentMs = 0
        if isActive && status == "connected" {
            activity = "listening"
        }
        onLevel?(0, 0)
        emitState()
    }

    func resetConversation() async {
        guard let base = resolvedBaseURL ?? candidateBaseURLs().first,
              let url = URL(string: "\(base)/api/mobile-reset") else { return }
        var req = URLRequest(url: url, timeoutInterval: 10)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = Data("{}".utf8)
        _ = try? await session.data(for: req)
    }

    // MARK: - Text & Audio Turns

    @discardableResult
    func sendTextTurn(_ text: String, voicePreset overridePreset: String? = nil) async -> [String: Any] {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            return ["ok": false, "error": "Empty text"]
        }
        if let overridePreset,
           overridePreset.hasPrefix("kokoro:") || overridePreset.hasPrefix("csm:") || overridePreset.hasPrefix("orpheus:") {
            setVoicePreset(overridePreset)
        }
        stopPlaybackOnly()
        return await executeTurn(text: trimmed, audioWavBase64: nil)
    }

    func executeTurn(text: String?, audioWavBase64: String?) async -> [String: Any] {
        if resolvedBaseURL == nil {
            let health = await probeHealth(timeoutSeconds: 6.0)
            if (health["ok"] as? Bool) != true {
                errorMessage = (health["error"] as? String) ?? "Mac Sarah unreachable."
                activity = isActive ? "listening" : "idle"
                emitState()
                return health
            }
        }
        guard let base = resolvedBaseURL,
              let url = URL(string: "\(base)/api/mobile-turn") else {
            return ["ok": false, "error": "Invalid Mac Sarah URL"]
        }

        turnSeq += 1
        let seq = turnSeq
        busy = true
        activity = "thinking"
        errorMessage = nil
        emitState()

        var body: [String: Any] = ["voicePreset": voicePreset]
        if let text, !text.isEmpty {
            body["text"] = text
        }
        if let audioWavBase64, !audioWavBase64.isEmpty {
            body["audioWavBase64"] = audioWavBase64
        }

        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: 60)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.httpBody = try? JSONSerialization.data(withJSONObject: body)

        do {
            let (data, resp) = try await session.data(for: req)
            if seq != turnSeq {
                return ["ok": false, "error": "Interrupted"]
            }
            guard let http = resp as? HTTPURLResponse, (200..<300).contains(http.statusCode),
                  let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
                let rawErr = String(data: data, encoding: .utf8) ?? "Server error"
                busy = false
                errorMessage = rawErr
                activity = isActive ? "listening" : "idle"
                emitState()
                return ["ok": false, "error": rawErr]
            }

            busy = false
            guard (json["ok"] as? Bool) == true else {
                let err = (json["error"] as? String) ?? "Sarah turn failed"
                errorMessage = err
                activity = isActive ? "listening" : "idle"
                emitState()
                return json
            }

            // Strip huge audio base64 before pushing event payload across WKWebView bridge.
            var eventPayload = json
            let audioB64 = json["audioWavBase64"] as? String
            eventPayload.removeValue(forKey: "audioWavBase64")
            eventPayload["hasAudio"] = (audioB64?.isEmpty == false)
            onTurnResult?(eventPayload)

            if let audioB64, !audioB64.isEmpty, let wavData = Data(base64Encoded: audioB64) {
                playWavData(wavData)
            } else {
                activity = isActive ? "listening" : "idle"
                emitState()
            }
            return eventPayload
        } catch is CancellationError {
            busy = false
            return ["ok": false, "error": "Cancelled"]
        } catch {
            if seq != turnSeq {
                return ["ok": false, "error": "Interrupted"]
            }
            busy = false
            errorMessage = error.localizedDescription
            activity = isActive ? "listening" : "idle"
            emitState()
            return ["ok": false, "error": error.localizedDescription]
        }
    }

    // MARK: - Audio Capture (16 kHz Mono Int16 PCM + RMS VAD + Barge-in)

    private func requestMicPermissionIfNeeded() async -> Bool {
        switch AVAudioApplication.shared.recordPermission {
        case .granted:
            return true
        case .denied:
            return false
        case .undetermined:
            return await withCheckedContinuation { continuation in
                AVAudioApplication.requestRecordPermission { granted in
                    continuation.resume(returning: granted)
                }
            }
        @unknown default:
            return false
        }
    }

    private func configureAudioSession() throws {
        let av = AVAudioSession.sharedInstance()
        try av.setCategory(
            .playAndRecord,
            mode: .voiceChat,
            options: [.defaultToSpeaker, .allowBluetooth, .allowBluetoothA2DP]
        )
        try av.setPreferredSampleRate(16_000)
        try av.setPreferredIOBufferDuration(0.02)
        try av.setActive(true)
    }

    private func startAudioCaptureEngine() throws {
        stopAudioCaptureEngine()
        try configureAudioSession()

        let engine = AVAudioEngine()
        let inputNode = engine.inputNode
        let hwFormat = inputNode.outputFormat(forBus: 0)
        guard hwFormat.sampleRate > 0, hwFormat.channelCount > 0 else {
            throw NSError(
                domain: "SarahPsionicVoiceBridge",
                code: -1,
                userInfo: [NSLocalizedDescriptionKey: "No audio input device"]
            )
        }
        guard let targetFormat = AVAudioFormat(
            commonFormat: .pcmFormatInt16,
            sampleRate: 16_000,
            channels: 1,
            interleaved: true
        ), let converter = AVAudioConverter(from: hwFormat, to: targetFormat) else {
            throw NSError(
                domain: "SarahPsionicVoiceBridge",
                code: -2,
                userInfo: [NSLocalizedDescriptionKey: "Could not create 16 kHz PCM converter"]
            )
        }

        inputNode.installTap(onBus: 0, bufferSize: 2048, format: hwFormat) { [weak self] buffer, _ in
            let ratio = 16_000.0 / hwFormat.sampleRate
            let outCapacity = AVAudioFrameCount(max(1, Int(ceil(Double(buffer.frameLength) * ratio)) + 64))
            guard let converted = AVAudioPCMBuffer(pcmFormat: targetFormat, frameCapacity: outCapacity) else {
                return
            }
            var error: NSError?
            var consumed = false
            let status = converter.convert(to: converted, error: &error) { _, outStatus in
                if consumed {
                    outStatus.pointee = .noDataNow
                    return nil
                }
                consumed = true
                outStatus.pointee = .haveData
                return buffer
            }
            guard status != .error, error == nil, converted.frameLength > 0,
                  let chPtr = converted.int16ChannelData else {
                return
            }
            let frameCount = Int(converted.frameLength)
            let samples = chPtr[0]
            var sumSq: Double = 0
            for i in 0..<frameCount {
                let s = Double(samples[i]) / 32768.0
                sumSq += s * s
            }
            let rms = sqrt(sumSq / Double(frameCount))
            let pcmBytes = Data(bytes: samples, count: frameCount * MemoryLayout<Int16>.size)
            let chunkMs = (Double(frameCount) / 16_000.0) * 1000.0

            Task { @MainActor [weak self] in
                self?.handlePcm16Chunk(pcmBytes, rms: rms, durationMs: chunkMs)
            }
        }

        engine.prepare()
        try engine.start()
        self.audioEngine = engine
    }

    private func stopAudioCaptureEngine() {
        if let engine = audioEngine {
            engine.inputNode.removeTap(onBus: 0)
            engine.stop()
        }
        audioEngine = nil
    }

    private func handlePcm16Chunk(_ pcmBytes: Data, rms: Double, durationMs: Double) {
        guard isActive, status == "connected" else { return }

        let now = Date().timeIntervalSinceReferenceDate
        if now - lastLevelEmitAt >= 0.085 {
            lastLevelEmitAt = now
            let displayIn = isMuted ? 0.0 : min(1.0, rms * 5.0)
            if activity != "speaking" {
                onLevel?(displayIn, 0.0)
            }
        }

        guard !isMuted else { return }

        // Automatic barge-in when user speaks clearly while Sarah is playing audio.
        if activity == "speaking" {
            if rms >= 0.06 {
                bargeInLoudFrames += 1
                if bargeInLoudFrames >= 3 {
                    bargeInLoudFrames = 0
                    stopPlaybackOnly()
                    activity = "listening"
                    inSpeech = true
                    silentMs = 0
                    speechData = preRollData
                    speechData.append(pcmBytes)
                    emitState()
                }
            } else {
                bargeInLoudFrames = 0
            }
            return
        }

        guard !busy else { return }

        // Maintain ~300 ms pre-roll ring buffer (9,600 bytes at 16 kHz mono Int16).
        preRollData.append(pcmBytes)
        let maxPreRollBytes = 9_600
        if preRollData.count > maxPreRollBytes {
            preRollData.removeFirst(preRollData.count - maxPreRollBytes)
        }

        let speechStartRms = 0.018
        let speechContRms = 0.013
        let silenceCommitMs = 900.0
        let maxUtteranceBytes = 16_000 * 2 * 20 // 20s cap

        if !inSpeech {
            if rms >= speechStartRms {
                inSpeech = true
                silentMs = 0
                speechData = preRollData
            }
            return
        }

        speechData.append(pcmBytes)
        if rms < speechContRms {
            silentMs += durationMs
        } else {
            silentMs = 0
        }

        if silentMs >= silenceCommitMs || speechData.count >= maxUtteranceBytes {
            flushSpeechUtterance()
        }
    }

    private func flushSpeechUtterance() {
        let rawPcm = speechData
        inSpeech = false
        silentMs = 0
        speechData.removeAll(keepingCapacity: true)
        // Require at least ~350 ms of speech PCM (11,200 bytes) to avoid noise blips.
        guard rawPcm.count >= 11_200 else { return }
        let wav = Self.wrapPcm16AsWav(pcm16: rawPcm, sampleRate: 16_000, channels: 1)
        let b64 = wav.base64EncodedString()
        activeTurnTask?.cancel()
        activeTurnTask = Task { @MainActor [weak self] in
            _ = await self?.executeTurn(text: nil, audioWavBase64: b64)
        }
    }

    // MARK: - 24 kHz WAV Playback (AVAudioPlayer)

    func playWavData(_ wavData: Data) {
        stopPlaybackOnly()
        do {
            // Ensure playback category is active even if mic capture was unavailable.
            let av = AVAudioSession.sharedInstance()
            try? av.setCategory(
                .playAndRecord,
                mode: .voiceChat,
                options: [.defaultToSpeaker, .allowBluetooth, .allowBluetoothA2DP]
            )
            try? av.setActive(true)

            let player = try AVAudioPlayer(data: wavData)
            let proxy = SarahAudioPlayerProxy()
            proxy.onFinished = { [weak self] in
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    self.stopPlaybackOnly()
                    if self.isActive && self.status == "connected" {
                        self.activity = "listening"
                    } else {
                        self.activity = "idle"
                    }
                    self.onLevel?(0, 0)
                    self.emitState()
                }
            }
            player.delegate = proxy
            player.isMeteringEnabled = true
            player.prepareToPlay()
            self.playerProxy = proxy
            self.audioPlayer = player

            activity = "speaking"
            emitState()
            player.play()

            outputMeterTimer = Timer.scheduledTimer(withTimeInterval: 0.085, repeats: true) { [weak self] _ in
                Task { @MainActor [weak self] in
                    guard let self, let p = self.audioPlayer, p.isPlaying else { return }
                    p.updateMeters()
                    let db = p.averagePower(forChannel: 0)
                    let norm = max(0.0, min(1.0, Double((db + 55.0) / 50.0)))
                    self.onLevel?(0.0, norm)
                }
            }
        } catch {
            errorMessage = "Audio playback failed: \(error.localizedDescription)"
            activity = isActive ? "listening" : "idle"
            emitState()
        }
    }

    private func stopPlaybackOnly() {
        outputMeterTimer?.invalidate()
        outputMeterTimer = nil
        audioPlayer?.stop()
        audioPlayer = nil
        playerProxy = nil
    }

    // MARK: - RIFF WAV Encoder (16-bit mono PCM)

    nonisolated static func wrapPcm16AsWav(pcm16: Data, sampleRate: UInt32, channels: UInt16) -> Data {
        var wav = Data(capacity: 44 + pcm16.count)
        let dataLen = UInt32(pcm16.count)
        let riffLen = UInt32(36) + dataLen
        let byteRate = sampleRate * UInt32(channels) * 2
        let blockAlign = channels * 2
        let bitsPerSample: UInt16 = 16

        func appendU32(_ v: UInt32) {
            var le = v.littleEndian
            wav.append(Data(bytes: &le, count: 4))
        }
        func appendU16(_ v: UInt16) {
            var le = v.littleEndian
            wav.append(Data(bytes: &le, count: 2))
        }

        wav.append(Data("RIFF".utf8))
        appendU32(riffLen)
        wav.append(Data("WAVE".utf8))
        wav.append(Data("fmt ".utf8))
        appendU32(16)
        appendU16(1) // PCM
        appendU16(channels)
        appendU32(sampleRate)
        appendU32(byteRate)
        appendU16(blockAlign)
        appendU16(bitsPerSample)
        wav.append(Data("data".utf8))
        appendU32(dataLen)
        wav.append(pcm16)
        return wav
    }
}
