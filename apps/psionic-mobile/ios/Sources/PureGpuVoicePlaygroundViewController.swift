import AVFoundation
import Metal
import MetalKit
import UIKit

/// Pure-GPU 3D Metal Voice Test Playground (`0` WKWebView).
/// Reuses `PureGpuComponentLibraryShaders.metal` + `Cui3dGlyphAtlas` + `PsionicVoiceHost`
/// so you can exercise live 120 Hz waveform capture, on-device Whisper & Apple Speech
/// model switching/downloads, decode latency/RTF, style/gesture modes, mic permission,
/// and raw voice telemetry events right from the home/Pair screen without a paired Mac.
@MainActor
final class PureGpuVoicePlaygroundViewController: UIViewController, MTKViewDelegate {
    private struct Uniforms {
        var viewportPt: SIMD2<Float>
        var time: Float
        var reducedMotion: Float
        var accentR: Float
        var accentG: Float
        var accentB: Float
        var voiceEnergy: Float
        var voiceBars0: SIMD4<Float> = SIMD4<Float>(-1, -1, -1, -1)
        var voiceBars1: SIMD4<Float> = SIMD4<Float>(-1, -1, -1, -1)
        var voiceBars2: SIMD4<Float> = SIMD4<Float>(-1, -1, -1, -1)
        var voiceBars3: SIMD4<Float> = SIMD4<Float>(-1, -1, -1, -1)
    }

    private struct SlabInstance {
        var rect: SIMD4<Float>
        var clipRect: SIMD4<Float>
        var fillColor: SIMD4<Float>
        var accentColor: SIMD4<Float>
        var params: SIMD4<Float>
        var extra: SIMD4<Float>
    }

    private struct GlyphInstance {
        var dstRect: SIMD4<Float>
        var uvRect: SIMD4<Float>
        var color: SIMD4<Float>
        var clipRect: SIMD4<Float>
    }

    private struct VoiceModelRow {
        let modelId: String
        let label: String
        let family: String
        let state: String
        let sizeBytes: Int64
        let downloadedBytes: Int64
        let active: Bool
        let builtIn: Bool
        let error: String?
    }

    private enum HitTarget: Equatable {
        case none
        case backButton
        case heroRecord
        case cancelButton
        case copyTranscript
        case clearTranscript
        case stylePill(String)
        case gesturePill(String)
        case micPermRow
        case modelRow(Int)
        case modelDelete(Int)
        case refreshButton
    }

    var onDismiss: (() -> Void)?

    private let voiceHost = PsionicVoiceHost()
    private var metalView: MTKView?
    private var device: MTLDevice?
    private var commandQueue: MTLCommandQueue?
    private var bgPipeline: MTLRenderPipelineState?
    private var slabPipeline: MTLRenderPipelineState?
    private var glyphPipeline: MTLRenderPipelineState?
    private var atlas: Cui3dGlyphAtlas?
    private var slabBuffer: MTLBuffer?
    private var glyphBuffer: MTLBuffer?
    private let maxSlabs = 512
    private let maxGlyphs = 12288

    // UNN (Agatha King / Hand Terminal) electrochromic Darklit palette
    private let cCard      = SIMD4<Float>(0.031, 0.063, 0.118, 0.86)
    private let cWell      = SIMD4<Float>(0.020, 0.039, 0.078, 0.88)
    private let cBtn       = SIMD4<Float>(0.045, 0.090, 0.165, 0.92)
    private let cBtnPrim   = SIMD4<Float>(0.055, 0.165, 0.275, 0.95)
    private let cBtnDanger = SIMD4<Float>(0.175, 0.042, 0.055, 0.94)
    private let cInk       = SIMD4<Float>(0.945, 0.961, 0.976, 1.00) // #f1f5f9
    private let cMuted     = SIMD4<Float>(0.420, 0.545, 0.695, 1.00)
    private let cAccent    = SIMD4<Float>(0.220, 0.741, 0.973, 1.00) // UNN #38bdf8
    private let cIce       = SIMD4<Float>(0.729, 0.902, 0.992, 1.00) // UNN #bae6fd
    private let cOk        = SIMD4<Float>(0.204, 0.827, 0.600, 1.00) // #34d399
    private let cWarn      = SIMD4<Float>(0.961, 0.620, 0.043, 1.00) // #f59e0b
    private let cAlert     = SIMD4<Float>(0.937, 0.267, 0.267, 1.00) // #ef4444

    // Voice runtime state
    private var voiceState: String = "idle" // idle | listening | transcribing | downloading | loading | error
    private var voiceEpoch: UInt64 = 0
    private var lastConsumedEpoch: UInt64 = 0
    private var voiceStartGen: UInt64 = 0
    private var voiceGesture: String = "tap" // tap | hold
    private var voiceStyle: String = "code"  // code | prose | verbatim
    private var micPermission: String = "undetermined"
    private var activeModelId: String = ""
    private var activeBackend: String = "none"
    private var voiceElapsedMs: Int64 = 0
    private var voiceEnergyRaw: Float = 0
    private var voiceEnergySmooth: Float = 0
    private var voiceBarsTarget: [Float] = Array(repeating: 0, count: 16)
    private var voiceBarsSmooth: [Float] = Array(repeating: 0, count: 16)
    private var peakRmsQ15: Int = 0
    private var lastRmsQ15: Int = 0
    private var holdPressStartedAt: CFTimeInterval?

    private var transcriptText: String = ""
    private var lastDecodeMs: Double?
    private var lastRtf: Double?
    private var lastStatusBanner: String = "Tap waveform to test mic"
    private var lastErrorText: String = ""
    private var copiedFlashUntil: CFTimeInterval = 0
    private var modelRows: [VoiceModelRow] = []
    private var modelProgressPct: [String: Int] = [:]
    private var busyModelId: String?
    private var eventLog: [String] = []

    // Animation & scroll
    private var startTime: CFTimeInterval = CACurrentMediaTime()
    private var lastFrameTime: CFTimeInterval = CACurrentMediaTime()
    private var scrollY: Float = 0
    private var scrollVel: Float = 0
    private var maxScrollY: Float = 0
    private var isDragging = false
    private var panStartScrollY: Float = 0
    private var activeHit: HitTarget = .none
    private var pressBack: Float = 0, pressBackT: Float = 0
    private var pressHero: Float = 0, pressHeroT: Float = 0
    private var pressCancel: Float = 0, pressCancelT: Float = 0
    private var pressCopy: Float = 0, pressCopyT: Float = 0
    private var pressClear: Float = 0, pressClearT: Float = 0
    private var fpsSmooth: Float = 60
    private var reducedMotion = false

    // Hit rects (updated each frame in logical points)
    private var hitBackRect: CGRect = .zero
    private var hitRefreshRect: CGRect = .zero
    private var hitHeroRect: CGRect = .zero
    private var hitCancelRect: CGRect = .zero
    private var hitCopyRect: CGRect = .zero
    private var hitClearRect: CGRect = .zero
    private var hitMicPermRect: CGRect = .zero
    private var hitStyleRects: [(String, CGRect)] = []
    private var hitGestureRects: [(String, CGRect)] = []
    private var hitModelRects: [(Int, CGRect)] = []
    private var hitModelDeleteRects: [(Int, CGRect)] = []
    private var lastA11ySig: String = ""

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }
    override var prefersHomeIndicatorAutoHidden: Bool { false }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        reducedMotion = UIAccessibility.isReduceMotionEnabled
        setupMetal()
        setupVoiceHost()

        let pan = UIPanGestureRecognizer(target: self, action: #selector(handlePan(_:)))
        pan.cancelsTouchesInView = false
        view.addGestureRecognizer(pan)

        pushEvent("Playground opened")
        Task { @MainActor in await self.refreshStatus() }
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        if voiceState == "listening" || voiceState == "transcribing" {
            let ep = voiceEpoch
            Task { _ = await voiceHost.dictationCancel(epoch: ep > 0 ? ep : nil, reason: "dismiss") }
        }
        voiceHost.onVoiceEvent = nil
    }

    deinit {
        let host = voiceHost
        Task {
            await host.cancelIfActive(reason: "deinit")
        }
    }

    // MARK: - Metal Setup

    private func setupMetal() {
        guard let dev = MTLCreateSystemDefaultDevice(),
              let queue = dev.makeCommandQueue(),
              let lib = dev.makeDefaultLibrary()
        else { return }
        self.device = dev
        self.commandQueue = queue

        let bgDesc = MTLRenderPipelineDescriptor()
        bgDesc.vertexFunction = lib.makeFunction(name: "cui3dBgVertex")
        bgDesc.fragmentFunction = lib.makeFunction(name: "cui3dBgFragment")
        bgDesc.colorAttachments[0].pixelFormat = .bgra8Unorm
        bgPipeline = try? dev.makeRenderPipelineState(descriptor: bgDesc)

        let slabDesc = MTLRenderPipelineDescriptor()
        slabDesc.vertexFunction = lib.makeFunction(name: "cui3dSlabVertex")
        slabDesc.fragmentFunction = lib.makeFunction(name: "cui3dSlabFragment")
        slabDesc.colorAttachments[0].pixelFormat = .bgra8Unorm
        slabDesc.colorAttachments[0].isBlendingEnabled = true
        slabDesc.colorAttachments[0].sourceRGBBlendFactor = .sourceAlpha
        slabDesc.colorAttachments[0].destinationRGBBlendFactor = .oneMinusSourceAlpha
        slabDesc.colorAttachments[0].sourceAlphaBlendFactor = .one
        slabDesc.colorAttachments[0].destinationAlphaBlendFactor = .oneMinusSourceAlpha
        slabPipeline = try? dev.makeRenderPipelineState(descriptor: slabDesc)

        let glyphDesc = MTLRenderPipelineDescriptor()
        glyphDesc.vertexFunction = lib.makeFunction(name: "cui3dGlyphVertex")
        glyphDesc.fragmentFunction = lib.makeFunction(name: "cui3dGlyphFragment")
        glyphDesc.colorAttachments[0].pixelFormat = .bgra8Unorm
        glyphDesc.colorAttachments[0].isBlendingEnabled = true
        glyphDesc.colorAttachments[0].sourceRGBBlendFactor = .sourceAlpha
        glyphDesc.colorAttachments[0].destinationRGBBlendFactor = .oneMinusSourceAlpha
        glyphDesc.colorAttachments[0].sourceAlphaBlendFactor = .one
        glyphDesc.colorAttachments[0].destinationAlphaBlendFactor = .oneMinusSourceAlpha
        glyphPipeline = try? dev.makeRenderPipelineState(descriptor: glyphDesc)

        slabBuffer = dev.makeBuffer(length: maxSlabs * MemoryLayout<SlabInstance>.stride, options: .storageModeShared)
        glyphBuffer = dev.makeBuffer(length: maxGlyphs * MemoryLayout<GlyphInstance>.stride, options: .storageModeShared)

        let scale = max(view.window?.screen.scale ?? UIScreen.main.scale, 2.0)
        atlas = Cui3dGlyphAtlas(device: dev, dpr: scale)

        let mtk = MTKView(frame: view.bounds, device: dev)
        mtk.translatesAutoresizingMaskIntoConstraints = false
        mtk.delegate = self
        mtk.colorPixelFormat = .bgra8Unorm
        mtk.clearColor = MTLClearColorMake(0, 0, 0, 1)
        mtk.preferredFramesPerSecond = 120
        mtk.isOpaque = true
        view.addSubview(mtk)
        NSLayoutConstraint.activate([
            mtk.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            mtk.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            mtk.topAnchor.constraint(equalTo: view.topAnchor),
            mtk.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        ])
        self.metalView = mtk
    }

    // MARK: - Voice Host Integration

    private func setupVoiceHost() {
        voiceHost.onVoiceEvent = { [weak self] ev in
            Task { @MainActor in
                self?.handleVoiceEvent(ev)
            }
        }
    }

    private func pushEvent(_ line: String) {
        let df = DateFormatter()
        df.dateFormat = "HH:mm:ss"
        let stamped = "\(df.string(from: Date()))  \(line)"
        eventLog.insert(stamped, at: 0)
        if eventLog.count > 8 {
            eventLog.removeLast(eventLog.count - 8)
        }
    }

    private func applyStatusSnapshot(_ snap: [String: Any]) {
        activeModelId = (snap["activeModelId"] as? String) ?? activeModelId
        activeBackend = (snap["activeBackend"] as? String) ?? activeBackend
        micPermission = (snap["micPermission"] as? String) ?? micPermission
        if let d = (snap["lastDecodeMs"] as? NSNumber)?.doubleValue { lastDecodeMs = d }
        if let r = (snap["lastRtf"] as? NSNumber)?.doubleValue { lastRtf = r }
        if let err = snap["lastError"] as? String, !err.isEmpty {
            lastErrorText = err
        }
        if let rawModels = snap["models"] as? [[String: Any]] {
            modelRows = rawModels.compactMap { m in
                guard let id = m["modelId"] as? String else { return nil }
                return VoiceModelRow(
                    modelId: id,
                    label: (m["label"] as? String) ?? id,
                    family: (m["family"] as? String) ?? "unknown",
                    state: (m["state"] as? String) ?? "not_downloaded",
                    sizeBytes: (m["sizeBytes"] as? NSNumber)?.int64Value ?? 0,
                    downloadedBytes: (m["downloadedBytes"] as? NSNumber)?.int64Value ?? 0,
                    active: (m["active"] as? Bool) ?? false,
                    builtIn: (m["builtInZeroDownload"] as? Bool) ?? false,
                    error: m["error"] as? String
                )
            }
        }
    }

    private func refreshStatus() async {
        let snap = await voiceHost.getStatus()
        applyStatusSnapshot(snap)
        let activeShort = shortModelName(activeModelId)
        pushEvent("\(activeBackend) · \(activeShort) · mic:\(micPermission)")
    }

    private func handleVoiceEvent(_ ev: [String: Any]) {
        guard let kind = ev["kind"] as? String else { return }
        if kind == "model_progress" {
            let mid = (ev["modelId"] as? String) ?? ""
            let dl = (ev["downloadedBytes"] as? NSNumber)?.int64Value ?? 0
            let total = (ev["totalBytes"] as? NSNumber)?.int64Value ?? 0
            let verified = (ev["sha256Verified"] as? Bool) ?? false
            if total > 0 {
                let pct = min(100, Int((Double(dl) / Double(total)) * 100.0))
                modelProgressPct[mid] = pct
                lastStatusBanner = "Downloading \(shortModelName(mid)) · \(pct)%"
                if pct == 0 || pct == 25 || pct == 50 || pct == 75 || pct == 100 {
                    pushEvent("dl \(shortModelName(mid)) \(pct)%")
                }
            }
            if verified {
                modelProgressPct[mid] = 100
                busyModelId = nil
                lastStatusBanner = "Ready · \(shortModelName(mid))"
                pushEvent("verified \(shortModelName(mid))")
                Task { @MainActor in await self.refreshStatus() }
            }
        } else if kind == "dictation_state" {
            if let st = ev["state"] as? String {
                if st != voiceState {
                    pushEvent("state -> \(st)")
                }
                if st == "error" {
                    let msg = (ev["error"] as? String) ?? "Voice error"
                    lastErrorText = msg
                    lastStatusBanner = msg
                    voiceState = "idle"
                    voiceEpoch = 0
                    voiceEnergyRaw = 0
                    pushEvent("error: \(msg.prefix(48))")
                } else {
                    voiceState = st
                    if st == "listening" {
                        lastErrorText = ""
                        lastStatusBanner = voiceGesture == "hold" ? "Release to decode" : "Listening · tap to stop"
                    } else if st == "transcribing" {
                        lastStatusBanner = "Decoding audio..."
                    }
                }
            }
            if let ms = (ev["elapsedMs"] as? NSNumber)?.int64Value {
                voiceElapsedMs = ms
            }
            if let rawBars = ev["barsQ8"] as? [NSNumber], rawBars.count == 16 {
                for i in 0..<16 {
                    voiceBarsTarget[i] = min(max(Float(rawBars[i].intValue) / 255.0, 0), 1)
                }
            }
            if let rms = (ev["micRmsQ15"] as? NSNumber)?.intValue {
                lastRmsQ15 = rms
                if rms > peakRmsQ15 { peakRmsQ15 = rms }
                voiceEnergyRaw = min(max(Float(rms) / 8192.0, 0), 1)
            }
            if let partial = ev["partialText"] as? String, !partial.isEmpty {
                transcriptText = partial
            }
        } else if kind == "dictation_result" {
            let ep = (ev["epoch"] as? NSNumber)?.uint64Value ?? 0
            let text = (ev["text"] as? String) ?? ""
            let dec = (ev["decodeMs"] as? NSNumber)?.doubleValue
            let rtf = (ev["rtf"] as? NSNumber)?.doubleValue
            if let dec { lastDecodeMs = dec }
            if let rtf { lastRtf = rtf }
            consumeResultOnce(epoch: ep, text: text)
            voiceState = "idle"
            voiceEpoch = 0
            voiceEnergyRaw = 0
        }
    }

    private func consumeResultOnce(epoch: UInt64, text: String) {
        if epoch > 0 && epoch == lastConsumedEpoch { return }
        if epoch > 0 { lastConsumedEpoch = epoch }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty {
            transcriptText = trimmed
            lastStatusBanner = lastDecodeMs.map { "Decoded in \(Int($0.rounded())) ms" } ?? "Decoded"
            pushEvent("result (\(trimmed.count)ch): \(trimmed.prefix(34))")
        } else {
            lastStatusBanner = "No speech detected"
            pushEvent("result: empty")
        }
        Task { @MainActor in await self.refreshStatus() }
    }

    private func startDictation(gesture: String) {
        voiceStartGen &+= 1
        let myGen = voiceStartGen
        lastErrorText = ""
        peakRmsQ15 = 0
        lastRmsQ15 = 0
        voiceElapsedMs = 0
        voiceState = "listening"
        lastStatusBanner = "Starting mic..."
        UISelectionFeedbackGenerator().selectionChanged()

        Task { @MainActor in
            do {
                let res = try await voiceHost.dictationStart(
                    requestedEpoch: nil,
                    gesture: gesture,
                    language: "en",
                    voiceStyle: voiceStyle,
                    audioCues: false,
                    repoTerms: ["Psionic", "Zeratul", "Coax", "Metal", "Whisper"],
                    workspacePaths: nil,
                    modelIdOverride: nil
                )
                guard myGen == voiceStartGen else {
                    _ = await voiceHost.dictationCancel(epoch: res.epoch, reason: "superseded")
                    return
                }
                voiceEpoch = res.epoch
                applyStatusSnapshot(res.status)
                lastStatusBanner = gesture == "hold" ? "Release to decode" : "Listening · tap to stop"
                pushEvent("start ep=\(res.epoch) mode=\(gesture) style=\(voiceStyle)")
            } catch {
                guard myGen == voiceStartGen else { return }
                voiceState = "idle"
                voiceEpoch = 0
                let msg = error.localizedDescription
                lastErrorText = msg
                lastStatusBanner = msg
                pushEvent("start err: \(msg.prefix(48))")
                await refreshStatus()
            }
        }
    }

    private func finishDictation(heldMs: Int64?) {
        let ep = voiceEpoch
        let myGen = voiceStartGen
        guard ep > 0 || voiceState == "listening" else { return }
        voiceState = "transcribing"
        lastStatusBanner = "Decoding audio..."
        UIImpactFeedbackGenerator(style: .light).impactOccurred()

        Task { @MainActor in
            do {
                let res = try await voiceHost.dictationFinish(
                    epoch: ep > 0 ? ep : nil,
                    heldMs: heldMs,
                    voiceStyle: voiceStyle,
                    noiseFloorRms: nil
                )
                guard myGen == voiceStartGen else { return }
                applyStatusSnapshot(res.status)
                if res.dictationMode == "tap" && res.dictation == nil {
                    voiceState = "listening"
                    lastStatusBanner = "Listening · tap to stop"
                    return
                }
                if let dict = res.dictation {
                    let txt = (dict["text"] as? String) ?? ""
                    if let dec = (dict["decodeMs"] as? NSNumber)?.doubleValue { lastDecodeMs = dec }
                    if let rtf = (dict["rtf"] as? NSNumber)?.doubleValue { lastRtf = rtf }
                    consumeResultOnce(epoch: res.epoch, text: txt)
                }
                voiceState = "idle"
                voiceEpoch = 0
                voiceEnergyRaw = 0
            } catch {
                voiceState = "idle"
                voiceEpoch = 0
                voiceEnergyRaw = 0
                let msg = error.localizedDescription
                lastErrorText = msg
                lastStatusBanner = msg
                pushEvent("finish err: \(msg.prefix(48))")
            }
        }
    }

    private func cancelDictation() {
        let ep = voiceEpoch
        voiceStartGen &+= 1
        voiceState = "idle"
        voiceEpoch = 0
        voiceEnergyRaw = 0
        voiceBarsTarget = Array(repeating: 0, count: 16)
        lastStatusBanner = "Cancelled"
        pushEvent("cancelled")
        UINotificationFeedbackGenerator().notificationOccurred(.warning)
        Task { _ = await voiceHost.dictationCancel(epoch: ep > 0 ? ep : nil, reason: "user_cancel") }
    }

    private func activateModel(at index: Int) {
        guard index < modelRows.count else { return }
        let row = modelRows[index]
        guard busyModelId == nil else { return }
        busyModelId = row.modelId
        lastErrorText = ""
        lastStatusBanner = row.state == "ready" ? "Loading \(shortModelName(row.modelId))..." : "Preparing \(shortModelName(row.modelId))..."
        pushEvent("prepare \(shortModelName(row.modelId))")
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()

        Task { @MainActor in
            do {
                let snap = try await voiceHost.prepareModel(
                    modelId: row.modelId,
                    preferredBackendOverride: "auto",
                    seedLocalPath: nil,
                    baseUrlOverride: nil,
                    allowCellular: true
                )
                busyModelId = nil
                applyStatusSnapshot(snap)
                lastStatusBanner = "Active · \(shortModelName(row.modelId))"
                pushEvent("ready \(shortModelName(row.modelId))")
                UINotificationFeedbackGenerator().notificationOccurred(.success)
            } catch {
                busyModelId = nil
                let msg = error.localizedDescription
                lastErrorText = msg
                lastStatusBanner = msg
                pushEvent("prepare err: \(msg.prefix(46))")
                await refreshStatus()
            }
        }
    }

    private func deleteModel(at index: Int) {
        guard index < modelRows.count else { return }
        let row = modelRows[index]
        guard !row.builtIn else { return }
        pushEvent("delete \(shortModelName(row.modelId))")
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        Task { @MainActor in
            let snap = await voiceHost.deleteModel(modelId: row.modelId)
            modelProgressPct.removeValue(forKey: row.modelId)
            applyStatusSnapshot(snap)
            lastStatusBanner = "Removed \(shortModelName(row.modelId))"
        }
    }

    private func handleMicPermissionTap() {
        switch AVAudioApplication.shared.recordPermission {
        case .undetermined:
            pushEvent("requesting mic permission")
            AVAudioApplication.requestRecordPermission { [weak self] granted in
                Task { @MainActor in
                    self?.pushEvent("mic permission: \(granted ? "granted" : "denied")")
                    await self?.refreshStatus()
                }
            }
        case .denied:
            if let url = URL(string: UIApplication.openSettingsURLString) {
                UIApplication.shared.open(url)
            }
        case .granted:
            pushEvent("mic permission: granted")
            UINotificationFeedbackGenerator().notificationOccurred(.success)
        @unknown default:
            break
        }
    }

    // MARK: - Helpers

    private func shortModelName(_ id: String) -> String {
        if id.contains("apple") { return "Apple Speech" }
        if id.contains("tiny") { return "Whisper Tiny" }
        if id.contains("base") { return "Whisper Base" }
        if id.contains("small") { return "Whisper Small" }
        if id.contains("large") { return "Whisper Large" }
        return id.isEmpty ? "None" : id
    }

    private func fmtBytes(_ b: Int64) -> String {
        if b <= 0 { return "0 MB" }
        let mb = Double(b) / (1024.0 * 1024.0)
        return String(format: "%.0f MB", mb)
    }

    private func truncatedText(_ text: String, style: Cui3dGlyphAtlas.Style, maxWidth: Float) -> String {
        guard maxWidth > 12, let atlas else { return maxWidth > 12 ? text : "" }
        if atlas.measureWidth(text, style: style) <= maxWidth { return text }
        let ell = "..."
        let ellW = atlas.measureWidth(ell, style: style)
        var out = ""
        var w: Float = 0
        for ch in text {
            let cw = atlas.measureWidth(String(ch), style: style)
            if w + cw + ellW > maxWidth { break }
            out.append(ch)
            w += cw
        }
        return out.isEmpty ? ell : out + ell
    }

    private func wrapTextLines(_ text: String, style: Cui3dGlyphAtlas.Style, maxWidth: Float, maxLines: Int) -> [String] {
        guard let atlas, !text.isEmpty else { return [] }
        var lines: [String] = []
        var current = ""
        for word in text.split(separator: " ", omittingEmptySubsequences: false) {
            let piece = String(word)
            let cand = current.isEmpty ? piece : "\(current) \(piece)"
            if atlas.measureWidth(cand, style: style) <= maxWidth {
                current = cand
            } else {
                if !current.isEmpty {
                    lines.append(current)
                    if lines.count >= maxLines {
                        lines[maxLines - 1] = truncatedText(lines[maxLines - 1] + " " + piece, style: style, maxWidth: maxWidth)
                        return lines
                    }
                }
                current = truncatedText(piece, style: style, maxWidth: maxWidth)
            }
        }
        if !current.isEmpty && lines.count < maxLines {
            lines.append(current)
        }
        return lines
    }

    // MARK: - Touch & Scroll Handling

    @objc private func handlePan(_ g: UIPanGestureRecognizer) {
        let t = g.translation(in: view)
        let v = g.velocity(in: view)
        if g.state == .began {
            isDragging = true
            panStartScrollY = scrollY
            if abs(t.y) > 8 && activeHit != .none && activeHit != .heroRecord {
                activeHit = .none
                pressBack = 0; pressBackT = 0; pressCopy = 0; pressCopyT = 0; pressClear = 0; pressClearT = 0
            }
        } else if g.state == .changed {
            scrollY = min(max(panStartScrollY - Float(t.y), -32), maxScrollY + 32)
        } else {
            isDragging = false
            scrollVel = Float(-v.y * 0.42)
        }
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard let pt = touches.first?.location(in: view) else { return }
        if hitBackRect.insetBy(dx: -8, dy: -8).contains(pt) {
            activeHit = .backButton; pressBackT = 1.0
        } else if hitRefreshRect.insetBy(dx: -8, dy: -8).contains(pt) {
            activeHit = .refreshButton
        } else if voiceState == "listening" && hitCancelRect.insetBy(dx: -8, dy: -8).contains(pt) {
            activeHit = .cancelButton; pressCancelT = 1.0
        } else if hitHeroRect.contains(pt) {
            activeHit = .heroRecord; pressHeroT = 1.0
            holdPressStartedAt = CACurrentMediaTime()
            if voiceGesture == "hold" && voiceState == "idle" {
                startDictation(gesture: "hold")
            }
        } else if hitCopyRect.insetBy(dx: -6, dy: -6).contains(pt) {
            activeHit = .copyTranscript; pressCopyT = 1.0
        } else if hitClearRect.insetBy(dx: -6, dy: -6).contains(pt) {
            activeHit = .clearTranscript; pressClearT = 1.0
        } else if hitMicPermRect.contains(pt) {
            activeHit = .micPermRow
        } else if let s = hitStyleRects.first(where: { $0.1.insetBy(dx: -4, dy: -4).contains(pt) }) {
            activeHit = .stylePill(s.0)
        } else if let g = hitGestureRects.first(where: { $0.1.insetBy(dx: -4, dy: -4).contains(pt) }) {
            activeHit = .gesturePill(g.0)
        } else if let d = hitModelDeleteRects.first(where: { $0.1.insetBy(dx: -6, dy: -6).contains(pt) }) {
            activeHit = .modelDelete(d.0)
        } else if let m = hitModelRects.first(where: { $0.1.contains(pt) }) {
            activeHit = .modelRow(m.0)
        } else {
            activeHit = .none
        }
        if activeHit != .none {
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
        }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        let hit = activeHit
        activeHit = .none
        pressBackT = 0; pressHeroT = 0; pressCancelT = 0; pressCopyT = 0; pressClearT = 0
        let heldMs = holdPressStartedAt.map { Int64((CACurrentMediaTime() - $0) * 1000.0) }
        holdPressStartedAt = nil

        switch hit {
        case .backButton:
            onDismiss?()
        case .refreshButton:
            Task { @MainActor in await self.refreshStatus() }
        case .cancelButton:
            cancelDictation()
        case .heroRecord:
            if voiceGesture == "hold" {
                if voiceState == "listening" {
                    finishDictation(heldMs: heldMs)
                }
            } else {
                if voiceState == "listening" {
                    finishDictation(heldMs: nil)
                } else if voiceState == "idle" {
                    startDictation(gesture: "tap")
                }
            }
        case .copyTranscript:
            if !transcriptText.isEmpty {
                UIPasteboard.general.string = transcriptText
                copiedFlashUntil = CACurrentMediaTime() + 1.4
                pushEvent("copied transcript")
                UINotificationFeedbackGenerator().notificationOccurred(.success)
            }
        case .clearTranscript:
            transcriptText = ""
            lastDecodeMs = nil
            lastRtf = nil
            lastErrorText = ""
            peakRmsQ15 = 0
            lastStatusBanner = "Cleared"
        case .stylePill(let s):
            voiceStyle = s
            pushEvent("style -> \(s)")
        case .gesturePill(let g):
            voiceGesture = g
            pushEvent("gesture -> \(g)")
            lastStatusBanner = g == "hold" ? "Hold waveform to speak" : "Tap waveform to test mic"
        case .micPermRow:
            handleMicPermissionTap()
        case .modelRow(let i):
            activateModel(at: i)
        case .modelDelete(let i):
            deleteModel(at: i)
        case .none:
            break
        }
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
        activeHit = .none
        pressBackT = 0; pressHeroT = 0; pressCancelT = 0; pressCopyT = 0; pressClearT = 0
        holdPressStartedAt = nil
    }

    // MARK: - MTKViewDelegate

    func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) {}

    func draw(in view: MTKView) {
        guard let dev = device,
              let queue = commandQueue,
              let bgPipeline,
              let slabPipeline,
              let glyphPipeline,
              let atlas,
              let slabBuffer,
              let glyphBuffer,
              let rpd = view.currentRenderPassDescriptor,
              let drawable = view.currentDrawable,
              let cmd = queue.makeCommandBuffer(),
              let enc = cmd.makeRenderCommandEncoder(descriptor: rpd)
        else { return }

        let now = CACurrentMediaTime()
        let dt = Float(min(max(now - lastFrameTime, 1.0 / 240.0), 1.0 / 20.0))
        lastFrameTime = now
        let elapsed = Float(now - startTime)
        if dt > 0.0005 { fpsSmooth += ((1.0 / dt) - fpsSmooth) * 0.08 }

        // Smooth springs & 120 Hz waveform energy
        pressBack += (pressBackT - pressBack) * min(dt * 24, 1)
        pressHero += (pressHeroT - pressHero) * min(dt * 22, 1)
        pressCancel += (pressCancelT - pressCancel) * min(dt * 22, 1)
        pressCopy += (pressCopyT - pressCopy) * min(dt * 22, 1)
        pressClear += (pressClearT - pressClear) * min(dt * 22, 1)

        let targetEnergy = (voiceState == "listening") ? max(0.18, voiceEnergyRaw) : (voiceState == "transcribing" ? 0.22 : 0.04)
        voiceEnergySmooth += (targetEnergy - voiceEnergySmooth) * min(dt * 18, 1)
        for i in 0..<16 {
            let tgt: Float = (voiceState == "listening") ? voiceBarsTarget[i] : 0
            voiceBarsSmooth[i] += (tgt - voiceBarsSmooth[i]) * min(dt * 22, 1)
        }

        if !isDragging {
            scrollY += scrollVel * dt
            scrollVel *= pow(0.05, dt)
            if scrollY < 0 { scrollY += (0 - scrollY) * min(dt * 14, 1); scrollVel *= 0.6 }
            if scrollY > maxScrollY { scrollY += (maxScrollY - scrollY) * min(dt * 14, 1); scrollVel *= 0.6 }
        }

        let vw = Float(max(view.bounds.width, 1))
        let vh = Float(max(view.bounds.height, 1))
        let topSafe = Float(view.safeAreaInsets.top)
        let botSafe = Float(max(view.safeAreaInsets.bottom, 12))
        let dpr = Float(atlas.dpr)
        let fullClip = SIMD4<Float>(0, 0, vw, vh)
        let headerBottom = topSafe + 54
        let scrollClip = SIMD4<Float>(0, headerBottom, vw, vh - botSafe)

        let slabPtr = slabBuffer.contents().bindMemory(to: SlabInstance.self, capacity: maxSlabs)
        let glyphPtr = glyphBuffer.contents().bindMemory(to: GlyphInstance.self, capacity: maxGlyphs)
        var sCount = 0
        var gCount = 0

        func pushSlab(x: Float, y: Float, w: Float, h: Float, clip: SIMD4<Float>, fill: SIMD4<Float>, accent: SIMD4<Float>, radius: Float = 14, bevel: Float = 0.75, press: Float = 0, kind: Float = 0, border: Float = 0.34, sheen: Float = 0, morph: Float = 0, ringProg: Float = 0) {
            guard sCount < maxSlabs else { return }
            slabPtr[sCount] = SlabInstance(
                rect: SIMD4<Float>(x, y, w, h),
                clipRect: clip,
                fillColor: fill,
                accentColor: accent,
                params: SIMD4<Float>(radius, bevel, press, kind),
                extra: SIMD4<Float>(border, sheen, morph, ringProg)
            )
            sCount += 1
        }

        func pushText(_ text: String, x: Float, baselineY: Float, style: Cui3dGlyphAtlas.Style, color: SIMD4<Float>, clip: SIMD4<Float>) {
            var cx = x
            let sy = (baselineY * dpr).rounded() / dpr
            for sc in text.unicodeScalars {
                let e = atlas.entry(for: sc, style: style)
                if e.sizePt.x > 0 && gCount < maxGlyphs {
                    let gx = ((cx + e.bearingPt.x) * dpr).rounded() / dpr
                    let gy = sy - e.bearingPt.y
                    glyphPtr[gCount] = GlyphInstance(
                        dstRect: SIMD4<Float>(gx, gy, e.sizePt.x, e.sizePt.y),
                        uvRect: e.uvRect,
                        color: color,
                        clipRect: clip
                    )
                    gCount += 1
                }
                cx += e.advancePt
            }
        }

        let cardX: Float = 14
        let cardW: Float = max(vw - 28, 220)
        let gap: Float = 12
        var curY = headerBottom + 14 - scrollY

        // Reset hit rects
        hitStyleRects.removeAll(keepingCapacity: true)
        hitGestureRects.removeAll(keepingCapacity: true)
        hitModelRects.removeAll(keepingCapacity: true)
        hitModelDeleteRects.removeAll(keepingCapacity: true)
        hitCancelRect = .zero

        // 1. Hero 120 Hz Waveform Ribbon Card
        let heroH: Float = 176
        let heroTop = curY
        curY += heroH + gap
        let isListening = (voiceState == "listening")
        let isDecoding = (voiceState == "transcribing")
        let heroAccent = isListening ? cIce : (isDecoding ? cWarn : cAccent)
        pushSlab(x: cardX, y: heroTop, w: cardW, h: heroH, clip: scrollClip, fill: cCard, accent: heroAccent, radius: 18, bevel: 0.9, press: pressHero, kind: 0, border: isListening ? 0.68 : 0.40)
        pushSlab(x: cardX + 14, y: heroTop + 14, w: 12, h: 12, clip: scrollClip, fill: cWell, accent: isListening ? cOk : (isDecoding ? cWarn : cAccent), kind: 3, morph: elapsed * (isListening || isDecoding ? 4.4 : 0), ringProg: isListening || isDecoding ? 0.64 : 1.0)
        let heroTitle = isListening ? "Listening · Live PCM" : (isDecoding ? "Decoding..." : "Live Waveform Test")
        pushText(heroTitle, x: cardX + 34, baselineY: heroTop + 25, style: .sansBold, color: cInk, clip: scrollClip)

        let rmsLabel = String(format: "rms %d · pk %d", lastRmsQ15, peakRmsQ15)
        let rmsW = atlas.measureWidth(rmsLabel, style: .monoStat)
        pushText(rmsLabel, x: cardX + cardW - 14 - rmsW, baselineY: heroTop + 25, style: .monoStat, color: isListening ? cIce : cMuted, clip: scrollClip)

        // 120 Hz Kind-5 Glowing Waveform Ribbon (morph = energy 0..1)
        let waveX = cardX + 12
        let waveY = heroTop + 38
        let waveW = cardW - 24
        let waveH: Float = 72
        let ribbonMorph: Float = isListening ? max(0.38, min(1.0, 0.35 + voiceEnergySmooth * 0.85)) : (isDecoding ? 0.68 : 0.46)
        pushSlab(x: waveX, y: waveY, w: waveW, h: waveH, clip: scrollClip, fill: cWell, accent: heroAccent, radius: 12, kind: 5, border: isListening ? 0.42 : 0.24, morph: ribbonMorph)

        // Status subtitle + action buttons
        let subText = truncatedText(lastStatusBanner, style: .monoStat, maxWidth: cardW - (isListening ? 114 : 28))
        pushText(subText, x: cardX + 14, baselineY: heroTop + 130, style: .monoStat, color: lastErrorText.isEmpty ? (isListening ? cIce : cMuted) : cAlert, clip: scrollClip)

        let ctaText = isListening
            ? (voiceGesture == "hold" ? "Release to stop" : "Stop & Decode")
            : (isDecoding ? "Decoding..." : (voiceGesture == "hold" ? "Hold to Speak" : "Start Recording"))
        let ctaW: Float = isListening ? (cardW - 110) : (cardW - 28)
        let ctaY = heroTop + 138
        pushSlab(x: cardX + 14, y: ctaY, w: ctaW, h: 28, clip: scrollClip, fill: isListening ? cBtnDanger : cBtnPrim, accent: isListening ? cAlert : cAccent, radius: 9, press: pressHero, kind: 2, border: 0.65)
        pushText(ctaText, x: cardX + 14 + (ctaW - atlas.measureWidth(ctaText, style: .sansSmall)) * 0.5, baselineY: ctaY + 18.5, style: .sansSmall, color: isListening ? cAlert : cIce, clip: scrollClip)
        if isListening {
            let cx = cardX + cardW - 88
            pushSlab(x: cx, y: ctaY, w: 74, h: 28, clip: scrollClip, fill: cBtn, accent: cMuted, radius: 9, press: pressCancel, kind: 2, border: 0.36)
            pushText("Cancel", x: cx + (74 - atlas.measureWidth("Cancel", style: .sansSmall)) * 0.5, baselineY: ctaY + 18.5, style: .sansSmall, color: cInk, clip: scrollClip)
            hitCancelRect = CGRect(x: CGFloat(cx), y: CGFloat(ctaY), width: 74, height: 28)
        }
        hitHeroRect = CGRect(x: CGFloat(cardX), y: CGFloat(heroTop), width: CGFloat(cardW), height: CGFloat(heroH))

        // 2. Transcript & Latency Card
        let placeholderText = "Speak into the mic to verify on-device decoding."
        let tLines = wrapTextLines(transcriptText.isEmpty ? placeholderText : transcriptText, style: .sansBody, maxWidth: cardW - 52, maxLines: 5)
        let wellH = max(56, Float(tLines.count) * 19.5 + 18)
        let trH = 74 + wellH
        let trTop = curY
        curY += trH + gap
        pushSlab(x: cardX, y: trTop, w: cardW, h: trH, clip: scrollClip, fill: cCard, accent: cAccent, radius: 16, kind: 0, border: 0.32)
        pushText("Transcript", x: cardX + 14, baselineY: trTop + 24, style: .sansBold, color: cInk, clip: scrollClip)
        let metricStr: String
        if let dec = lastDecodeMs, let rtf = lastRtf {
            metricStr = String(format: "%.0f ms · %.2fx RTF", dec, rtf)
        } else if let dec = lastDecodeMs {
            metricStr = String(format: "%.0f ms", dec)
        } else {
            metricStr = activeBackend
        }
        let mw = atlas.measureWidth(metricStr, style: .monoStat)
        pushText(metricStr, x: cardX + cardW - 14 - mw, baselineY: trTop + 24, style: .monoStat, color: cAccent, clip: scrollClip)

        pushSlab(x: cardX + 12, y: trTop + 34, w: cardW - 24, h: wellH, clip: scrollClip, fill: cWell, accent: cAccent, radius: 10, kind: 1, border: 0.22)
        for (li, line) in tLines.enumerated() {
            pushText(line, x: cardX + 22, baselineY: trTop + 53 + Float(li) * 19.5, style: .sansBody, color: transcriptText.isEmpty ? cMuted : cInk, clip: scrollClip)
        }

        let trBtnY = trTop + trH - 34
        let copyLabel = now < copiedFlashUntil ? "Copied" : "Copy"
        pushSlab(x: cardX + 12, y: trBtnY, w: 68, h: 24, clip: scrollClip, fill: cBtnPrim, accent: now < copiedFlashUntil ? cOk : cAccent, radius: 8, press: pressCopy, kind: 2, border: 0.50)
        pushText(copyLabel, x: cardX + 12 + (68 - atlas.measureWidth(copyLabel, style: .sansSmall)) * 0.5, baselineY: trBtnY + 16, style: .sansSmall, color: now < copiedFlashUntil ? cOk : cIce, clip: scrollClip)
        hitCopyRect = CGRect(x: CGFloat(cardX + 12), y: CGFloat(trBtnY), width: 68, height: 24)

        pushSlab(x: cardX + 88, y: trBtnY, w: 68, h: 24, clip: scrollClip, fill: cBtn, accent: cMuted, radius: 8, press: pressClear, kind: 2, border: 0.32)
        pushText("Clear", x: cardX + 88 + (68 - atlas.measureWidth("Clear", style: .sansSmall)) * 0.5, baselineY: trBtnY + 16, style: .sansSmall, color: cInk, clip: scrollClip)
        hitClearRect = CGRect(x: CGFloat(cardX + 88), y: CGFloat(trBtnY), width: 68, height: 24)

        let rightInfo = "\(voiceStyle) · \(shortModelName(activeModelId))"
        let riW = atlas.measureWidth(rightInfo, style: .monoStat)
        pushText(rightInfo, x: cardX + cardW - 14 - riW, baselineY: trBtnY + 16, style: .monoStat, color: cMuted, clip: scrollClip)

        // 3. Controls Card (Style, Gesture, Mic Permission)
        let ctrlH: Float = 132
        let ctrlTop = curY
        curY += ctrlH + gap
        pushSlab(x: cardX, y: ctrlTop, w: cardW, h: ctrlH, clip: scrollClip, fill: cCard, accent: cAccent, radius: 16, kind: 0, border: 0.32)
        pushText("Controls", x: cardX + 14, baselineY: ctrlTop + 23, style: .sansBold, color: cInk, clip: scrollClip)

        pushText("Style", x: cardX + 14, baselineY: ctrlTop + 51, style: .sansSmall, color: cMuted, clip: scrollClip)
        let styleOpts: [(String, String)] = [("code", "Code"), ("prose", "Prose"), ("verbatim", "Raw")]
        let sBtnW: Float = 66
        var sx = cardX + 84
        for (id, label) in styleOpts {
            let active = (voiceStyle == id)
            pushSlab(x: sx, y: ctrlTop + 34, w: sBtnW, h: 26, clip: scrollClip, fill: active ? cBtnPrim : cBtn, accent: active ? cIce : cMuted, radius: 8, kind: 2, border: active ? 0.65 : 0.28)
            pushText(label, x: sx + (sBtnW - atlas.measureWidth(label, style: .sansSmall)) * 0.5, baselineY: ctrlTop + 51, style: .sansSmall, color: active ? cIce : cMuted, clip: scrollClip)
            hitStyleRects.append((id, CGRect(x: CGFloat(sx), y: CGFloat(ctrlTop + 34), width: CGFloat(sBtnW), height: 26)))
            sx += sBtnW + 8
        }

        pushText("Mode", x: cardX + 14, baselineY: ctrlTop + 83, style: .sansSmall, color: cMuted, clip: scrollClip)
        let gOpts: [(String, String)] = [("tap", "Tap toggle"), ("hold", "Hold to talk")]
        let gBtnW: Float = 102
        var gx = cardX + 84
        for (id, label) in gOpts {
            let active = (voiceGesture == id)
            pushSlab(x: gx, y: ctrlTop + 66, w: gBtnW, h: 26, clip: scrollClip, fill: active ? cBtnPrim : cBtn, accent: active ? cIce : cMuted, radius: 8, kind: 2, border: active ? 0.65 : 0.28)
            pushText(label, x: gx + (gBtnW - atlas.measureWidth(label, style: .sansSmall)) * 0.5, baselineY: ctrlTop + 83, style: .sansSmall, color: active ? cIce : cMuted, clip: scrollClip)
            hitGestureRects.append((id, CGRect(x: CGFloat(gx), y: CGFloat(ctrlTop + 66), width: CGFloat(gBtnW), height: 26)))
            gx += gBtnW + 8
        }

        let micGranted = (micPermission == "authorized" || micPermission == "granted")
        let mpCol = micGranted ? cOk : (micPermission == "denied" ? cAlert : cWarn)
        let mpAction = micGranted ? "authorized" : (micPermission == "denied" ? "denied · open Settings" : "tap to grant")
        pushSlab(x: cardX + 12, y: ctrlTop + 98, w: cardW - 24, h: 24, clip: scrollClip, fill: cWell, accent: mpCol, radius: 8, kind: 1, border: 0.24)
        pushText("Microphone", x: cardX + 20, baselineY: ctrlTop + 114, style: .sansSmall, color: cInk, clip: scrollClip)
        let mpW = atlas.measureWidth(mpAction, style: .monoStat)
        pushText(mpAction, x: cardX + cardW - 20 - mpW, baselineY: ctrlTop + 114, style: .monoStat, color: mpCol, clip: scrollClip)
        hitMicPermRect = CGRect(x: CGFloat(cardX + 12), y: CGFloat(ctrlTop + 98), width: CGFloat(cardW - 24), height: 24)

        // 4. Models & Backends Card
        let mCount = max(modelRows.count, 1)
        let mRowH: Float = 44
        let mCardH: Float = 42 + Float(mCount) * (mRowH + 6)
        let mTop = curY
        curY += mCardH + gap
        pushSlab(x: cardX, y: mTop, w: cardW, h: mCardH, clip: scrollClip, fill: cCard, accent: cAccent, radius: 16, kind: 0, border: 0.32)
        pushText("Models", x: cardX + 14, baselineY: mTop + 24, style: .sansBold, color: cInk, clip: scrollClip)
        let hintStr = "Tap to load / download"
        pushText(hintStr, x: cardX + cardW - 14 - atlas.measureWidth(hintStr, style: .monoStat), baselineY: mTop + 24, style: .monoStat, color: cMuted, clip: scrollClip)

        if modelRows.isEmpty {
            pushText("Loading catalog...", x: cardX + 16, baselineY: mTop + 56, style: .monoStat, color: cMuted, clip: scrollClip)
        } else {
            for (idx, row) in modelRows.enumerated() {
                let ry = mTop + 36 + Float(idx) * (mRowH + 6)
                let isBusyThis = (busyModelId == row.modelId)
                let isReady = (row.state == "ready")
                let ringCol = row.active ? cOk : (isBusyThis ? cWarn : (isReady ? cAccent : cMuted))
                let showDelete = (!row.builtIn && isReady && !isBusyThis)
                let rowW = showDelete ? (cardW - 84) : (cardW - 24)
                pushSlab(x: cardX + 12, y: ry, w: rowW, h: mRowH, clip: scrollClip, fill: row.active ? cBtnPrim : cWell, accent: ringCol, radius: 10, kind: 2, border: row.active ? 0.62 : 0.24)
                pushSlab(x: cardX + 22, y: ry + 16, w: 11, h: 11, clip: scrollClip, fill: cWell, accent: ringCol, kind: 3, morph: elapsed * (isBusyThis ? 4.0 : 0), ringProg: isBusyThis ? 0.6 : 1.0)
                let titleW = rowW - 110
                pushText(truncatedText(row.label, style: .sansSmall, maxWidth: titleW), x: cardX + 40, baselineY: ry + 19, style: .sansSmall, color: cInk, clip: scrollClip)
                let badge: String
                if isBusyThis, let pct = modelProgressPct[row.modelId], pct < 100 {
                    badge = "\(pct)%"
                } else if isBusyThis {
                    badge = "loading"
                } else if row.active {
                    badge = "active"
                } else if isReady {
                    badge = "ready"
                } else {
                    badge = row.builtIn ? "unavail" : fmtBytes(row.sizeBytes)
                }
                let bw = atlas.measureWidth(badge, style: .monoStat)
                pushText(badge, x: cardX + 12 + rowW - 10 - bw, baselineY: ry + 26, style: .monoStat, color: row.active ? cOk : (isReady ? cAccent : cMuted), clip: scrollClip)
                let sub = row.builtIn ? "Built-in · 0 MB" : "\(row.modelId)"
                pushText(truncatedText(sub, style: .monoStat, maxWidth: titleW), x: cardX + 40, baselineY: ry + 35, style: .monoStat, color: cMuted, clip: scrollClip)
                hitModelRects.append((idx, CGRect(x: CGFloat(cardX + 12), y: CGFloat(ry), width: CGFloat(rowW), height: CGFloat(mRowH))))

                if showDelete {
                    let dx = cardX + 18 + rowW
                    pushSlab(x: dx, y: ry, w: 54, h: mRowH, clip: scrollClip, fill: cBtnDanger, accent: cAlert, radius: 10, kind: 2, border: 0.42)
                    pushText("Del", x: dx + (54 - atlas.measureWidth("Del", style: .sansSmall)) * 0.5, baselineY: ry + 26, style: .sansSmall, color: cAlert, clip: scrollClip)
                    hitModelDeleteRects.append((idx, CGRect(x: CGFloat(dx), y: CGFloat(ry), width: 54, height: CGFloat(mRowH))))
                }
            }
        }

        // 5. Event Log Card
        let logH: Float = 40 + Float(max(eventLog.count, 1)) * 17 + 16
        let logTop = curY
        curY += logH + gap
        pushSlab(x: cardX, y: logTop, w: cardW, h: logH, clip: scrollClip, fill: cCard, accent: cAccent, radius: 16, kind: 0, border: 0.28)
        pushText("Event log", x: cardX + 14, baselineY: logTop + 23, style: .sansBold, color: cInk, clip: scrollClip)
        let eventsToShow = eventLog.isEmpty ? ["(no events yet)"] : eventLog
        for (i, line) in eventsToShow.enumerated() {
            pushText(truncatedText(line, style: .monoStat, maxWidth: cardW - 28), x: cardX + 14, baselineY: logTop + 43 + Float(i) * 17, style: .monoStat, color: i == 0 ? cIce : cMuted, clip: scrollClip)
        }

        let contentBottom = curY + scrollY
        maxScrollY = max(0, contentBottom - (vh - botSafe) + 28)

        // Sticky Top Header Bar
        pushSlab(x: 0, y: 0, w: vw, h: headerBottom, clip: fullClip, fill: SIMD4<Float>(0, 0, 0, 0.88), accent: cAccent, radius: 0, bevel: 0, kind: 6, border: 0)
        pushSlab(x: 0, y: headerBottom - 1, w: vw, h: 1, clip: fullClip, fill: SIMD4<Float>(cAccent.x, cAccent.y, cAccent.z, 0.22), accent: cAccent, radius: 0, kind: 6, border: 0)

        let hdrY = topSafe + 27
        pushSlab(x: 14, y: hdrY - 16, w: 72, h: 32, clip: fullClip, fill: cBtn, accent: cAccent, radius: 11, press: pressBack, kind: 2, border: 0.42)
        pushText("< Pair", x: 14 + (72 - atlas.measureWidth("< Pair", style: .sansSmall)) * 0.5, baselineY: hdrY + 4, style: .sansSmall, color: cIce, clip: fullClip)
        hitBackRect = CGRect(x: 14, y: CGFloat(hdrY - 16), width: 72, height: 32)

        let title = "Voice Test"
        let tw = atlas.measureWidth(title, style: .sansTitle)
        pushText(title, x: (vw - tw) * 0.5, baselineY: hdrY + 6, style: .sansTitle, color: cInk, clip: fullClip)

        let fpsStr = "\(Int(fpsSmooth.rounded()))fps"
        pushSlab(x: vw - 76, y: hdrY - 14, w: 62, h: 28, clip: fullClip, fill: cWell, accent: cAccent, radius: 9, kind: 1, border: 0.30)
        pushText(fpsStr, x: vw - 76 + (62 - atlas.measureWidth(fpsStr, style: .monoStat)) * 0.5, baselineY: hdrY + 4, style: .monoStat, color: cAccent, clip: fullClip)
        hitRefreshRect = CGRect(x: CGFloat(vw - 76), y: CGFloat(hdrY - 14), width: 62, height: 28)

        // Render passes
        var uniforms = Uniforms(
            viewportPt: SIMD2<Float>(vw, vh),
            time: elapsed,
            reducedMotion: reducedMotion ? 1.0 : 0.0,
            accentR: cAccent.x,
            accentG: cAccent.y,
            accentB: cAccent.z,
            voiceEnergy: voiceEnergySmooth,
            voiceBars0: isListening ? SIMD4<Float>(voiceBarsSmooth[0], voiceBarsSmooth[1], voiceBarsSmooth[2], voiceBarsSmooth[3]) : SIMD4<Float>(-1, -1, -1, -1),
            voiceBars1: isListening ? SIMD4<Float>(voiceBarsSmooth[4], voiceBarsSmooth[5], voiceBarsSmooth[6], voiceBarsSmooth[7]) : SIMD4<Float>(-1, -1, -1, -1),
            voiceBars2: isListening ? SIMD4<Float>(voiceBarsSmooth[8], voiceBarsSmooth[9], voiceBarsSmooth[10], voiceBarsSmooth[11]) : SIMD4<Float>(-1, -1, -1, -1),
            voiceBars3: isListening ? SIMD4<Float>(voiceBarsSmooth[12], voiceBarsSmooth[13], voiceBarsSmooth[14], voiceBarsSmooth[15]) : SIMD4<Float>(-1, -1, -1, -1)
        )

        enc.setRenderPipelineState(bgPipeline)
        enc.setFragmentBytes(&uniforms, length: MemoryLayout<Uniforms>.stride, index: 0)
        enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)

        if sCount > 0 {
            enc.setRenderPipelineState(slabPipeline)
            enc.setVertexBytes(&uniforms, length: MemoryLayout<Uniforms>.stride, index: 0)
            enc.setVertexBuffer(slabBuffer, offset: 0, index: 1)
            enc.setFragmentBytes(&uniforms, length: MemoryLayout<Uniforms>.stride, index: 0)
            enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6, instanceCount: sCount)
        }

        if gCount > 0 {
            enc.setRenderPipelineState(glyphPipeline)
            enc.setVertexBytes(&uniforms, length: MemoryLayout<Uniforms>.stride, index: 0)
            enc.setVertexBuffer(glyphBuffer, offset: 0, index: 1)
            enc.setFragmentTexture(atlas.texture, index: 0)
            enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6, instanceCount: gCount)
        }

        enc.endEncoding()
        cmd.present(drawable)
        cmd.commit()

        syncAccessibilityOverlay(vw: vw, vh: vh)
    }

    private func syncAccessibilityOverlay(vw: Float, vh: Float) {
        let sig = "\(Int(vw))x\(Int(vh))|\(voiceState)|\(voiceStyle)|\(voiceGesture)|\(activeModelId)|\(modelRows.count)|\(transcriptText.count)|\(micPermission)"
        guard sig != lastA11ySig else { return }
        lastA11ySig = sig

        func makeEl(label: String, id: String, rect: CGRect, traits: UIAccessibilityTraits = .button) -> UIAccessibilityElement {
            let el = UIAccessibilityElement(accessibilityContainer: view as Any)
            el.accessibilityLabel = label
            el.accessibilityIdentifier = id
            el.accessibilityTraits = traits
            el.accessibilityFrameInContainerSpace = rect
            return el
        }

        var els: [Any] = [
            makeEl(label: "Back to Pair", id: "voice-lab-back", rect: hitBackRect),
            makeEl(label: voiceState == "listening" ? "Stop recording" : "Start recording", id: "voice-lab-record", rect: hitHeroRect),
            makeEl(label: "Copy transcript", id: "voice-lab-copy", rect: hitCopyRect),
            makeEl(label: "Clear transcript", id: "voice-lab-clear", rect: hitClearRect),
            makeEl(label: "Microphone permission: \(micPermission)", id: "voice-lab-mic-perm", rect: hitMicPermRect)
        ]
        if voiceState == "listening" {
            els.append(makeEl(label: "Cancel recording", id: "voice-lab-cancel", rect: hitCancelRect))
        }
        view.accessibilityElements = els
    }
}
