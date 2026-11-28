// Firm reason: 6 (macOS AVFoundation + Speech standalone Voice Dictation & Streaming Duplex TTS engines shared by DesktopBridgeHost; GitHub #14177).
import AppKit
import AVFoundation
import Speech

private enum VoiceStateCode {
    static let idle: Int32 = 0
    static let listening: Int32 = 1
    static let transcribing: Int32 = 2
    static let error: Int32 = 3
}

private enum VoiceBackendCode {
    static let apple: Int32 = 0
    static let whisper: Int32 = 1
}

final class CoderVoiceController {
    var onState: ((Int32, String) -> Void)?
    var onLevel: ((Float) -> Void)?
    var onPartial: ((String) -> Void)?
    var onCommit: ((String) -> Void)?

    private var audioEngine: AVAudioEngine?
    private var speechRecognizer: SFSpeechRecognizer?
    private var recognitionRequest: SFSpeechAudioBufferRecognitionRequest?
    private var recognitionTask: SFSpeechRecognitionTask?
    private var latestTranscript = ""
    private var activeBackend: Int32 = VoiceBackendCode.apple
    private var isStopping = false
    private var isCancelled = false
    private var lastLevelAt: CFTimeInterval = 0

    // 16 kHz mono PCM accumulator for Local Whisper backend.
    private let pcmLock = NSLock()
    private var pcm16k: [Int16] = []

    var isListening: Bool { audioEngine?.isRunning == true }

    static func discoverMicrophones() -> [String] {
        let session = AVCaptureDevice.DiscoverySession(
            deviceTypes: [.microphone, .external],
            mediaType: .audio,
            position: .unspecified
        )
        let names = session.devices.map { $0.localizedName }
        return names.isEmpty ? ["System Default"] : names
    }

    static func discoverWhisperBinary() -> String? {
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        let candidates = [
            home + "/.openagents/bin/whisper-cli",
            home + "/.openagents/bin/whisper-cpp",
            home + "/.openagents/bin/whisper",
            "/opt/homebrew/bin/whisper-cli",
            "/opt/homebrew/bin/whisper-cpp",
            "/usr/local/bin/whisper-cli",
            "/usr/local/bin/whisper-cpp"
        ]
        for p in candidates where FileManager.default.isExecutableFile(atPath: p) {
            return p
        }
        return nil
    }

    static func discoverWhisperModel() -> String? {
        let fm = FileManager.default
        let home = fm.homeDirectoryForCurrentUser
        let dirs = [
            home.appendingPathComponent(".openagents/models"),
            home.appendingPathComponent(".openagents/models/whisper")
        ]
        for dir in dirs {
            guard let items = try? fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil) else { continue }
            for url in items.sorted(by: { $0.lastPathComponent < $1.lastPathComponent }) {
                let name = url.lastPathComponent.lowercased()
                if name.hasSuffix(".bin") && (name.contains("ggml") || name.contains("whisper")) {
                    return url.path
                }
            }
        }
        return nil
    }

    static func whisperStatusSummary() -> (String, Bool) {
        let bin = discoverWhisperBinary()
        let model = discoverWhisperModel()
        if let m = model, bin != nil {
            let base = URL(fileURLWithPath: m).lastPathComponent
            return ("\(base) (ready)", true)
        }
        if let m = model {
            let base = URL(fileURLWithPath: m).lastPathComponent
            return ("\(base) (missing whisper-cli in ~/.openagents/bin/)", false)
        }
        if bin != nil {
            return ("No ggml-*.bin model in ~/.openagents/models/", false)
        }
        return ("Not installed (~/.openagents/models/)", false)
    }

    static func appleSpeechReady() -> Bool {
        guard let rec = SFSpeechRecognizer(locale: Locale.current) else { return false }
        return rec.isAvailable
    }

    func start(backend: Int32) {
        stop(cancel: true)
        activeBackend = backend
        isStopping = false
        isCancelled = false
        latestTranscript = ""
        pcmLock.lock(); pcm16k.removeAll(keepingCapacity: true); pcmLock.unlock()

        AVCaptureDevice.requestAccess(for: .audio) { [weak self] micGranted in
            DispatchQueue.main.async {
                guard let self else { return }
                if !micGranted {
                    self.onState?(VoiceStateCode.error, "Microphone access denied. Enable in System Settings → Privacy.")
                    return
                }
                if backend == VoiceBackendCode.whisper {
                    self.startWhisperCapture()
                } else {
                    self.requestSpeechAndStartApple()
                }
            }
        }
    }

    func stop(cancel: Bool) {
        isCancelled = cancel
        let wasRunning = audioEngine?.isRunning == true
        if let engine = audioEngine {
            engine.inputNode.removeTap(onBus: 0)
            engine.stop()
        }
        audioEngine = nil

        if activeBackend == VoiceBackendCode.apple {
            recognitionRequest?.endAudio()
            if cancel {
                recognitionTask?.cancel()
                recognitionTask = nil
                recognitionRequest = nil
                onState?(VoiceStateCode.idle, "")
            } else if wasRunning {
                isStopping = true
                onState?(VoiceStateCode.transcribing, "")
                let fallback = latestTranscript
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.9) { [weak self] in
                    guard let self, self.isStopping else { return }
                    self.finishAppleCommit(fallback)
                }
            } else {
                onState?(VoiceStateCode.idle, "")
            }
            return
        }

        if cancel || !wasRunning {
            pcmLock.lock(); pcm16k.removeAll(keepingCapacity: false); pcmLock.unlock()
            onState?(VoiceStateCode.idle, "")
            return
        }
        onState?(VoiceStateCode.transcribing, "")
        runLocalWhisperTranscription()
    }

    // MARK: - Apple Speech (On-Device)

    private func requestSpeechAndStartApple() {
        SFSpeechRecognizer.requestAuthorization { [weak self] status in
            DispatchQueue.main.async {
                guard let self else { return }
                guard status == .authorized else {
                    self.onState?(VoiceStateCode.error, "Speech recognition permission denied.")
                    return
                }
                self.startAppleSpeechEngine()
            }
        }
    }

    private func startAppleSpeechEngine() {
        guard let recognizer = SFSpeechRecognizer(locale: Locale.current), recognizer.isAvailable else {
            onState?(VoiceStateCode.error, "Apple Speech recognizer is unavailable.")
            return
        }
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        if recognizer.supportsOnDeviceRecognition {
            request.requiresOnDeviceRecognition = true
        }
        let engine = AVAudioEngine()
        let input = engine.inputNode
        let fmt = input.outputFormat(forBus: 0)
        guard fmt.sampleRate > 0, fmt.channelCount > 0 else {
            onState?(VoiceStateCode.error, "No active microphone input format.")
            return
        }
        input.removeTap(onBus: 0)
        input.installTap(onBus: 0, bufferSize: 1024, format: fmt) { [weak self] buffer, _ in
            request.append(buffer)
            self?.emitLevel(from: buffer)
        }
        engine.prepare()
        do {
            try engine.start()
        } catch {
            input.removeTap(onBus: 0)
            onState?(VoiceStateCode.error, "Audio engine failed: \(error.localizedDescription)")
            return
        }
        speechRecognizer = recognizer
        recognitionRequest = request
        audioEngine = engine
        onState?(VoiceStateCode.listening, "")

        recognitionTask = recognizer.recognitionTask(with: request) { [weak self] result, error in
            DispatchQueue.main.async {
                guard let self else { return }
                if self.isCancelled { return }
                if let result {
                    let text = result.bestTranscription.formattedString
                    self.latestTranscript = text
                    if result.isFinal {
                        self.finishAppleCommit(text)
                        return
                    } else if !self.isStopping {
                        self.onPartial?(text)
                    }
                }
                if let error {
                    if self.isStopping && !self.latestTranscript.isEmpty {
                        self.finishAppleCommit(self.latestTranscript)
                    } else if !self.isStopping {
                        self.stop(cancel: true)
                        self.onState?(VoiceStateCode.error, error.localizedDescription)
                    } else {
                        self.finishAppleCommit("")
                    }
                }
            }
        }
    }

    private func finishAppleCommit(_ text: String) {
        isStopping = false
        recognitionTask?.cancel()
        recognitionTask = nil
        recognitionRequest = nil
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty {
            onCommit?(trimmed)
        } else {
            onState?(VoiceStateCode.idle, "")
        }
    }

    // MARK: - Local Whisper (~/.openagents/models/)

    private func startWhisperCapture() {
        guard Self.discoverWhisperBinary() != nil, Self.discoverWhisperModel() != nil else {
            let (msg, _) = Self.whisperStatusSummary()
            onState?(VoiceStateCode.error, "Local Whisper unavailable: \(msg)")
            return
        }
        let engine = AVAudioEngine()
        let input = engine.inputNode
        let inFmt = input.outputFormat(forBus: 0)
        guard inFmt.sampleRate > 0, inFmt.channelCount > 0 else {
            onState?(VoiceStateCode.error, "No active microphone input format.")
            return
        }
        guard let outFmt = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: true),
              let converter = AVAudioConverter(from: inFmt, to: outFmt) else {
            onState?(VoiceStateCode.error, "Unable to create 16 kHz audio converter.")
            return
        }
        input.removeTap(onBus: 0)
        input.installTap(onBus: 0, bufferSize: 1024, format: inFmt) { [weak self] buffer, _ in
            guard let self else { return }
            self.emitLevel(from: buffer)
            let ratio = 16000.0 / inFmt.sampleRate
            let outFrames = AVAudioFrameCount(max(1, Int(Double(buffer.frameLength) * ratio) + 16))
            guard let convBuf = AVAudioPCMBuffer(pcmFormat: outFmt, frameCapacity: outFrames) else { return }
            var supplied = false
            var convErr: NSError?
            converter.convert(to: convBuf, error: &convErr) { _, outStatus in
                if supplied {
                    outStatus.pointee = .noDataNow
                    return nil
                }
                supplied = true
                outStatus.pointee = .haveData
                return buffer
            }
            if convErr == nil, let ptr = convBuf.int16ChannelData?[0] {
                let count = Int(convBuf.frameLength)
                self.pcmLock.lock()
                if self.pcm16k.count + count <= 16000 * 120 {
                    self.pcm16k.append(contentsOf: UnsafeBufferPointer(start: ptr, count: count))
                }
                self.pcmLock.unlock()
            }
        }
        engine.prepare()
        do {
            try engine.start()
        } catch {
            input.removeTap(onBus: 0)
            onState?(VoiceStateCode.error, "Audio engine failed: \(error.localizedDescription)")
            return
        }
        audioEngine = engine
        onState?(VoiceStateCode.listening, "")
    }

    private func runLocalWhisperTranscription() {
        guard let bin = Self.discoverWhisperBinary(), let model = Self.discoverWhisperModel() else {
            onState?(VoiceStateCode.error, "Local Whisper model or binary missing.")
            return
        }
        pcmLock.lock()
        let rawSamples = pcm16k
        pcm16k.removeAll(keepingCapacity: false)
        pcmLock.unlock()

        let samples = Self.trimSilenceVAD(rawSamples, sampleRate: 16000)
        guard samples.count >= 1600 else {
            onState?(VoiceStateCode.idle, "")
            return
        }
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let wavURL = URL(fileURLWithPath: NSTemporaryDirectory())
                .appendingPathComponent("openagents-voice-\(UUID().uuidString).wav")
            defer { try? FileManager.default.removeItem(at: wavURL) }
            guard Self.writeWav16kMono(samples, to: wavURL) else {
                DispatchQueue.main.async { self?.onState?(VoiceStateCode.error, "Failed to write temporary WAV.") }
                return
            }
            let proc = Process()
            proc.executableURL = URL(fileURLWithPath: bin)
            proc.arguments = ["-m", model, "-f", wavURL.path, "-nt", "--no-prints"]
            let pipe = Pipe()
            proc.standardOutput = pipe
            proc.standardError = Pipe()
            do {
                try proc.run()
                proc.waitUntilExit()
                let data = pipe.fileHandleForReading.readDataToEndOfFile()
                let text = (String(data: data, encoding: .utf8) ?? "")
                    .replacingOccurrences(of: "\n", with: " ")
                    .trimmingCharacters(in: .whitespacesAndNewlines)
                DispatchQueue.main.async {
                    guard let self else { return }
                    if proc.terminationStatus == 0 && !text.isEmpty {
                        self.onCommit?(text)
                    } else if proc.terminationStatus == 0 {
                        self.onState?(VoiceStateCode.idle, "")
                    } else {
                        self.onState?(VoiceStateCode.error, "Local Whisper exited with status \(proc.terminationStatus).")
                    }
                }
            } catch {
                DispatchQueue.main.async {
                    self?.onState?(VoiceStateCode.error, "Failed to launch Local Whisper: \(error.localizedDescription)")
                }
            }
        }
    }

    private static func trimSilenceVAD(_ samples: [Int16], sampleRate: Int) -> [Int16] {
        let frame = sampleRate / 50
        guard samples.count > frame * 2 else { return samples }
        let threshold: Float = 0.008
        let nFrames = samples.count / frame
        var first = 0
        var last = nFrames - 1
        var found = false
        for fi in 0..<nFrames {
            var sumSq: Float = 0
            let base = fi * frame
            for j in 0..<frame {
                let s = Float(samples[base + j]) / 32768.0
                sumSq += s * s
            }
            let rms = sqrt(sumSq / Float(frame))
            if rms >= threshold {
                if !found { first = max(0, fi - 5); found = true }
                last = min(nFrames - 1, fi + 8)
            }
        }
        guard found else { return [] }
        return Array(samples[(first * frame)..<min(samples.count, (last + 1) * frame)])
    }

    private static func writeWav16kMono(_ samples: [Int16], to url: URL) -> Bool {
        let dataSize = UInt32(samples.count * 2)
        var data = Data(capacity: 44 + Int(dataSize))
        func put(_ s: String) { data.append(contentsOf: s.utf8) }
        func put32(_ v: UInt32) { var le = v.littleEndian; withUnsafeBytes(of: &le) { data.append(contentsOf: $0) } }
        func put16(_ v: UInt16) { var le = v.littleEndian; withUnsafeBytes(of: &le) { data.append(contentsOf: $0) } }
        put("RIFF"); put32(36 + dataSize); put("WAVE")
        put("fmt "); put32(16); put16(1); put16(1); put32(16000); put32(32000); put16(2); put16(16)
        put("data"); put32(dataSize)
        samples.withUnsafeBufferPointer { buf in
            data.append(UnsafeBufferPointer(start: UnsafeRawPointer(buf.baseAddress!).assumingMemoryBound(to: UInt8.self), count: Int(dataSize)))
        }
        return (try? data.write(to: url)) != nil
    }

    private func emitLevel(from buffer: AVAudioPCMBuffer) {
        let now = CACurrentMediaTime()
        if now - lastLevelAt < 0.05 { return }
        lastLevelAt = now
        guard let ch = buffer.floatChannelData?[0] else { return }
        let n = Int(buffer.frameLength)
        guard n > 0 else { return }
        var sumSq: Float = 0
        for i in 0..<n {
            let v = ch[i]
            sumSq += v * v
        }
        let rms = sqrt(sumSq / Float(n))
        DispatchQueue.main.async { [weak self] in
            self?.onLevel?(rms)
        }
    }
}

/// Streaming sentence-chunked TTS & barge-in synthesizer for bi-directional voice (#14065, #14177).
final class CoderSpeechSynthesizer: NSObject, AVSpeechSynthesizerDelegate {
    private let synth = AVSpeechSynthesizer()
    private var pendingBuffer = ""
    var duplexEnabled: Bool {
        get { UserDefaults.standard.bool(forKey: "voice.duplexEnabled") }
        set { UserDefaults.standard.set(newValue, forKey: "voice.duplexEnabled") }
    }
    var rate: Float = AVSpeechUtteranceDefaultSpeechRate
    var onFinishedSpeaking: (() -> Void)?

    var isSpeaking: Bool { synth.isSpeaking }

    override init() {
        super.init()
        synth.delegate = self
    }

    func feedDelta(_ delta: String) {
        guard duplexEnabled, !delta.isEmpty else { return }
        pendingBuffer.append(delta)
        drainSentences(flushAll: false)
    }

    func finishTurn() {
        guard duplexEnabled else {
            pendingBuffer = ""
            return
        }
        drainSentences(flushAll: true)
    }

    func stopImmediate() {
        pendingBuffer = ""
        if synth.isSpeaking {
            synth.stopSpeaking(at: .immediate)
        }
    }

    func speakSingle(_ raw: String, rateMultiplier: Double = 1.0) {
        stopImmediate()
        setRateMultiplier(rateMultiplier)
        enqueue(raw)
    }

    func setRateMultiplier(_ multiplier: Double) {
        let clamped = max(
            Double(AVSpeechUtteranceMinimumSpeechRate),
            min(Double(AVSpeechUtteranceMaximumSpeechRate), Double(AVSpeechUtteranceDefaultSpeechRate) * multiplier)
        )
        self.rate = Float(clamped)
    }

    static func sanitizeForSpeech(_ raw: String) -> String {
        var text = raw
        while let start = text.range(of: "```") {
            let afterStart = text[start.upperBound...]
            if let end = afterStart.range(of: "```") {
                text.replaceSubrange(start.lowerBound..<end.upperBound, with: " Code block omitted. ")
            } else {
                text.removeSubrange(start.lowerBound..<text.endIndex)
                break
            }
        }
        let cleaned = text.filter { ch in
            ch != "*" && ch != "#" && ch != "`" && ch != ">"
        }
        return cleaned.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
    }

    private func drainSentences(flushAll: Bool) {
        let terminators: Set<Character> = [".", "!", "?", "\n"]
        while !pendingBuffer.isEmpty {
            if let idx = pendingBuffer.firstIndex(where: { terminators.contains($0) }) {
                let end = pendingBuffer.index(after: idx)
                let chunk = String(pendingBuffer[..<end])
                pendingBuffer.removeSubrange(..<end)
                enqueue(chunk)
            } else if flushAll {
                let chunk = pendingBuffer
                pendingBuffer = ""
                enqueue(chunk)
            } else {
                break
            }
        }
    }

    private func enqueue(_ raw: String) {
        let speakable = Self.sanitizeForSpeech(raw).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !speakable.isEmpty else { return }
        let u = AVSpeechUtterance(string: speakable)
        u.rate = rate
        synth.speak(u)
    }

    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        if !synthesizer.isSpeaking {
            DispatchQueue.main.async { [weak self] in
                self?.onFinishedSpeaking?()
            }
        }
    }
}
