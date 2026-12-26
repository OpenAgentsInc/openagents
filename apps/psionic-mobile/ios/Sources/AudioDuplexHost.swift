import AVFoundation
import Foundation

enum AudioDuplexError: LocalizedError {
    case forbiddenEndpoint(String)
    case microphonePermissionDenied

    var errorDescription: String? {
        switch self {
        case let .forbiddenEndpoint(reason):
            return reason
        case .microphonePermissionDenied:
            return "Microphone permission is required for hands-free voice"
        }
    }
}

/// Full-duplex hardware-AEC voice host (`#15047`) backed by `AVAudioEngine`
/// (`setVoiceProcessingEnabled(true)`) and `#authority` Coax `voice-vad.coax`
/// (`pmc_bridge_vad_rms_q15` + `pmc_bridge_echo_barge_in_admit`).
///
/// Strictly routes 100% of speech/voice traffic through `https://openagents.com/api/v1`
/// or an authenticated paired workstation (`0` direct upstream third-party calls).
final class AudioDuplexHost {
    static let defaultGatewayUrl = "https://openagents.com/api/v1"
    private static let forbiddenHosts: Set<String> = [
        "googleapis.com",
        "openai.com",
        "elevenlabs.io",
        "deepgram.com",
        "anthropic.com"
    ]

    private static func isForbiddenCloudHost(_ rawHost: String) -> Bool {
        let host = rawHost.lowercased()
        for forbidden in forbiddenHosts {
            if host == forbidden || host.hasSuffix(".\(forbidden)") {
                return true
            }
        }
        return host.count >= 10 && host.hasPrefix("vertexai.")
    }

    var onVoiceEvent: (([String: Any]) -> Void)?

    private let stateLock = NSLock()
    private var audioEngine: AVAudioEngine?
    private var playerNode: AVAudioPlayerNode?
    private var webSocketTask: URLSessionWebSocketTask?
    private var isRunning = false
    private var hardwareAecActive = false
    private var activeEndpoint = ""
    private var echoTailMs: Int64 = 180
    private var noiseFloorRms: Int64 = 492
    private var speakerPeakRmsQ15: Int64 = 0
    private var speakerPeakUptimeMs: Int64 = 0
    private var speakerPlaying = false
    private var consecutiveSpeechFrames: Int64 = 0
    private var speechOnsetUptimeMs: Int64 = 0
    private var lastVadEmitTime: CFAbsoluteTime = 0
    private var scratchPcmBytes = [UInt8](repeating: 0, count: 8192)

    var isDuplexActive: Bool {
        stateLock.lock()
        defer { stateLock.unlock() }
        return isRunning
    }

    static func admitVoiceEndpoint(
        rawUrl: String,
        pairedCandidateUrls: [String]
    ) throws -> URL {
        let trimmed = rawUrl.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              let url = URL(string: trimmed),
              let rawScheme = url.scheme,
              let host = url.host?.lowercased()
        else {
            throw AudioDuplexError.forbiddenEndpoint("Malformed voice gateway URL")
        }

        let scheme = rawScheme.lowercased()
        guard scheme == "https" || scheme == "http" || scheme == "wss" || scheme == "ws" else {
            throw AudioDuplexError.forbiddenEndpoint("Malformed voice gateway URL")
        }

        if isForbiddenCloudHost(host) {
            throw AudioDuplexError.forbiddenEndpoint(
                "Direct upstream host '\(host)' is forbidden; route via https://openagents.com/api/v1"
            )
        }

        if (scheme == "https" || scheme == "wss"),
           host == "openagents.com" || host == "staging.openagents.com",
           url.path == "/api/v1" || url.path.hasPrefix("/api/v1/")
        {
            return url
        }

        let normScheme = (scheme == "wss") ? "https" : (scheme == "ws" ? "http" : scheme)
        let targetOrigin = "\(normScheme)://\(host)\(url.port.map { ":\($0)" } ?? "")"
        for candidate in pairedCandidateUrls {
            let trimmedCand = candidate.trimmingCharacters(in: .whitespacesAndNewlines)
            if trimmedCand.contains("#") || trimmedCand.contains("?") || trimmedCand.contains("@") || trimmedCand.contains("\\") {
                continue
            }
            if let candUrl = URL(string: trimmedCand),
               let candSchemeRaw = candUrl.scheme?.lowercased(),
               let candHost = candUrl.host?.lowercased(),
               !isForbiddenCloudHost(candHost)
            {
                let candPath = candUrl.path
                if !candPath.isEmpty && candPath != "/" { continue }
                let candScheme = (candSchemeRaw == "wss") ? "https" : (candSchemeRaw == "ws" ? "http" : candSchemeRaw)
                let candOrigin = "\(candScheme)://\(candHost)\(candUrl.port.map { ":\($0)" } ?? "")"
                if candOrigin == targetOrigin {
                    return url
                }
            }
        }

        throw AudioDuplexError.forbiddenEndpoint(
            "Voice endpoint must target https://openagents.com/api/v1 or a paired host"
        )
    }

    func startDuplex(
        gatewayUrl: String?,
        pairedCandidateUrls: [String],
        authToken: String?,
        echoTailMs: Int64 = 180,
        noiseFloorRms: Int64 = 492
    ) async throws -> [String: Any] {
        let admittedUrl = try Self.admitVoiceEndpoint(
            rawUrl: gatewayUrl ?? Self.defaultGatewayUrl,
            pairedCandidateUrls: pairedCandidateUrls
        )
        stopDuplex()

        let clampedTail = max(120, min(250, echoTailMs))
        let clampedNoise = max(0, min(16384, noiseFloorRms))

        stateLock.lock()
        self.echoTailMs = clampedTail
        self.noiseFloorRms = clampedNoise
        self.consecutiveSpeechFrames = 0
        self.speakerPeakRmsQ15 = 0
        self.speakerPlaying = false
        self.activeEndpoint = admittedUrl.absoluteString
        stateLock.unlock()

        var aecEnabled = false
        var sampleRateHz = 16_000

        #if targetEnvironment(simulator)
        let skipHardwareAudio = ProcessInfo.processInfo.environment["PSIONIC_SIM_AUDIO_MOCK"] == "1"
        #else
        let skipHardwareAudio = false
        #endif

        if !skipHardwareAudio {
            let granted = await AVAudioApplication.requestRecordPermission()
            #if !targetEnvironment(simulator)
            if !granted {
                throw AudioDuplexError.microphonePermissionDenied
            }
            #endif

            if granted {
                let session = AVAudioSession.sharedInstance()
                try? session.setCategory(
                    .playAndRecord,
                    mode: .voiceChat,
                    options: [.defaultToSpeaker, .allowBluetooth, .allowBluetoothA2DP]
                )
                try? session.setPreferredIOBufferDuration(0.02)
                try? session.setActive(true, options: .notifyOthersOnDeactivation)

                let engine = AVAudioEngine()
                let player = AVAudioPlayerNode()
                engine.attach(player)

                let inputNode = engine.inputNode
                if (try? inputNode.setVoiceProcessingEnabled(true)) != nil {
                    aecEnabled = inputNode.isVoiceProcessingEnabled
                }

                let hwFormat = inputNode.inputFormat(forBus: 0)
                if hwFormat.sampleRate > 0, hwFormat.channelCount > 0 {
                    sampleRateHz = Int(hwFormat.sampleRate)
                    engine.connect(player, to: engine.mainMixerNode, format: hwFormat)
                    inputNode.installTap(onBus: 0, bufferSize: 1024, format: hwFormat) { [weak self] buffer, _ in
                        self?.handleRealtimeInputBuffer(buffer)
                    }
                    if (try? engine.start()) != nil {
                        self.audioEngine = engine
                        self.playerNode = player
                    } else {
                        inputNode.removeTap(onBus: 0)
                    }
                }
            }
        } else {
            aecEnabled = true
        }

        openOptionalRealtimeSocket(admittedUrl: admittedUrl, authToken: authToken)

        stateLock.lock()
        self.isRunning = true
        self.hardwareAecActive = aecEnabled
        stateLock.unlock()

        emitEvent([
            "kind": "state",
            "state": "listening",
            "aecEnabled": aecEnabled
        ])

        return [
            "ok": true,
            "active": true,
            "aecEnabled": aecEnabled,
            "sampleRateHz": sampleRateHz,
            "endpoint": admittedUrl.absoluteString
        ]
    }

    func stopDuplex() {
        stateLock.lock()
        let wasRunning = isRunning
        isRunning = false
        hardwareAecActive = false
        speakerPlaying = false
        speakerPeakRmsQ15 = 0
        consecutiveSpeechFrames = 0
        let engine = audioEngine
        let player = playerNode
        let ws = webSocketTask
        audioEngine = nil
        playerNode = nil
        webSocketTask = nil
        stateLock.unlock()

        player?.stop()
        if let engine {
            engine.inputNode.removeTap(onBus: 0)
            engine.stop()
        }
        ws?.cancel(with: .normalClosure, reason: nil)
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)

        if wasRunning {
            emitEvent(["kind": "state", "state": "idle"])
        }
    }

    @discardableResult
    func sendVisualFrameOnce(kind: String, pngData: Data, callEpoch: Int64) -> Bool {
        guard !pngData.isEmpty else { return false }
        let payload: [String: Any] = [
            "type": "visual_frame_once",
            "kind": kind,
            "mimeType": "image/png",
            "byteLength": pngData.count,
            "callEpoch": callEpoch,
            "dataBase64": pngData.base64EncodedString()
        ]
        guard let jsonData = try? JSONSerialization.data(withJSONObject: payload),
              let jsonStr = String(data: jsonData, encoding: .utf8)
        else {
            return false
        }
        stateLock.lock()
        let ws = webSocketTask
        stateLock.unlock()
        ws?.send(.string(jsonStr)) { _ in }
        emitEvent([
            "kind": "visual_frame_sent",
            "sourceKind": kind,
            "byteLength": pngData.count,
            "callEpoch": callEpoch
        ])
        return true
    }

    func recordSpeakerPlaybackRmsQ15(_ rmsQ15: Int64, nowUptimeMs: Int64 = AudioDuplexHost.uptimeMs()) {
        let clamped = max(0, min(32768, rmsQ15))
        stateLock.lock()
        speakerPlaying = clamped > 0
        if clamped > 0 {
            speakerPeakRmsQ15 = clamped
            speakerPeakUptimeMs = nowUptimeMs
        }
        stateLock.unlock()
    }

    /// Evaluates a little-endian signed 16-bit PCM frame through `#authority` Coax
    /// `pmc_bridge_vad_rms_q15` + `pmc_bridge_echo_barge_in_admit`, cutting off
    /// speaker playback in `< 250 ms` on genuine human interruption.
    @discardableResult
    func processPcm16LeFrame(
        _ pcmBytes: UnsafeBufferPointer<UInt8>,
        sampleCount: Int,
        nowUptimeMs: Int64 = AudioDuplexHost.uptimeMs()
    ) -> (rmsQ15: Int64, bargedIn: Bool, latencyMs: Int64) {
        let rms = pmc_bridge_vad_rms_q15(
            pcmBytes.baseAddress,
            Int64(pcmBytes.count),
            Int64(sampleCount)
        )
        guard rms >= 0 else { return (-1, false, 0) }

        stateLock.lock()
        let elapsedSinceSpeaker = speakerPeakRmsQ15 > 0
            ? max(0, nowUptimeMs - speakerPeakUptimeMs)
            : (echoTailMs + 100)
        let refRms = elapsedSinceSpeaker <= 250 ? speakerPeakRmsQ15 : 0
        let noise = noiseFloorRms

        let exceedsSingleFrame = pmc_bridge_echo_barge_in_admit(
            rms,
            refRms,
            elapsedSinceSpeaker,
            noise,
            2
        )
        if exceedsSingleFrame {
            if consecutiveSpeechFrames == 0 {
                speechOnsetUptimeMs = nowUptimeMs
            }
            consecutiveSpeechFrames += 1
        } else {
            consecutiveSpeechFrames = 0
            speechOnsetUptimeMs = nowUptimeMs
        }

        let admitted = pmc_bridge_echo_barge_in_admit(
            rms,
            refRms,
            elapsedSinceSpeaker,
            noise,
            consecutiveSpeechFrames
        )
        var didBargeIn = false
        var bargeLatency: Int64 = 0
        let playerToStop: AVAudioPlayerNode?
        let wsToCancel: URLSessionWebSocketTask?

        if admitted, speakerPlaying {
            didBargeIn = true
            bargeLatency = max(1, nowUptimeMs - speechOnsetUptimeMs)
            speakerPlaying = false
            speakerPeakRmsQ15 = 0
            consecutiveSpeechFrames = 0
            playerToStop = playerNode
            wsToCancel = webSocketTask
        } else {
            playerToStop = nil
            wsToCancel = nil
        }
        stateLock.unlock()

        if didBargeIn {
            playerToStop?.stop()
            wsToCancel?.send(.string("{\"type\":\"response-cancel\"}")) { _ in }
            emitEvent([
                "kind": "barge_in",
                "micRmsQ15": rms,
                "speakerRefRmsQ15": refRms,
                "latencyMs": bargeLatency
            ])
        } else {
            let now = CFAbsoluteTimeGetCurrent()
            let shouldEmitVad = stateLock.withLock { () -> Bool in
                if now - lastVadEmitTime < 0.050 {
                    return false
                }
                lastVadEmitTime = now
                return true
            }
            if shouldEmitVad {
                emitEvent([
                    "kind": "vad",
                    "micRmsQ15": rms,
                    "speakerRefRmsQ15": refRms
                ])
            }
        }

        if let ws = webSocketTask, exceedsSingleFrame, let base = pcmBytes.baseAddress {
            let b64 = Data(bytes: base, count: sampleCount * 2).base64EncodedString()
            ws.send(.string("{\"type\":\"input-audio-append\",\"audio\":\"\(b64)\"}")) { _ in }
        }

        return (rms, didBargeIn, bargeLatency)
    }

    private func handleRealtimeInputBuffer(_ buffer: AVAudioPCMBuffer) {
        let frames = min(Int(buffer.frameLength), 4096)
        guard frames > 0, let channelData = buffer.floatChannelData?[0] else { return }

        stateLock.lock()
        for i in 0 ..< frames {
            let clamped = max(-1.0 as Float, min(1.0 as Float, channelData[i]))
            let s16 = Int16(clamped * 32767.0)
            let u16 = UInt16(bitPattern: s16)
            scratchPcmBytes[i * 2] = UInt8(truncatingIfNeeded: u16)
            scratchPcmBytes[i * 2 + 1] = UInt8(truncatingIfNeeded: u16 >> 8)
        }
        let pcmCopy = Array(scratchPcmBytes[0 ..< (frames * 2)])
        stateLock.unlock()

        pcmCopy.withUnsafeBufferPointer { ptr in
            _ = processPcm16LeFrame(ptr, sampleCount: frames)
        }
    }

    private func openOptionalRealtimeSocket(admittedUrl: URL, authToken: String?) {
        guard let token = authToken?.trimmingCharacters(in: .whitespacesAndNewlines),
              !token.isEmpty,
              var comps = URLComponents(url: admittedUrl, resolvingAgainstBaseURL: false)
        else {
            return
        }
        comps.scheme = comps.scheme == "https" ? "wss" : "ws"
        if !comps.path.hasSuffix("/realtime") {
            comps.path = comps.path.replacingOccurrences(of: "/+$", with: "", options: .regularExpression) + "/realtime"
        }
        guard let wsUrl = comps.url else { return }
        var req = URLRequest(url: wsUrl)
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        let task = URLSession.shared.webSocketTask(with: req)
        self.webSocketTask = task
        task.resume()
    }

    private func emitEvent(_ payload: [String: Any]) {
        guard let cb = onVoiceEvent else { return }
        DispatchQueue.main.async {
            cb(payload)
        }
    }

    static func uptimeMs() -> Int64 {
        Int64(ProcessInfo.processInfo.systemUptime * 1000.0)
    }
}
