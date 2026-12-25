import AVFoundation
import CoreText
import CoreVideo
import Foundation
import Metal
import MetalKit
import UIKit

/// Full Pure-GPU native iOS Pair HUD (`MTKView` only — zero `WKWebView`, zero
/// `com.apple.WebKit.WebContent` process, `0 MB` WebKit RAM).
///
/// Stationary, flat-facing 3D glass UI (zero rotation, zero wobble, zero bob):
/// - `$ psi pair` command strip (`PsionicMono-Variable.ttf`, tap anywhere to copy
///   with SDF copy→checkmark morph + shimmer sweep + haptic).
/// - `Scan QR` primary button (`PsionicSans-Variable.ttf` + L-brackets) opening
///   a zero-copy `AVCaptureSession` + `CVMetalTextureCache` live QR scanner.
/// - `Paste pair link` input (transparent native `UITextField` for 100% iOS IME,
///   paste, selection loupe, AutoFill & keyboard avoidance) + `Connect` button.
/// - `Scan network` button calling `ServerLinkManager.discoverLanHosts()` directly.
/// - Native Host Confirmation card + `ServerLinkManager.redeemPair()`.
/// - Modal `Cancel` pill when presented from in-app `"Pair new Mac"`.
@MainActor
final class PureGpuPairViewController: UIViewController, MTKViewDelegate, UITextFieldDelegate, AVCaptureVideoDataOutputSampleBufferDelegate, AVCaptureMetadataOutputObjectsDelegate {
    struct Uniforms {
        var resolution: SIMD2<Float>
        var time: Float
        var mode: Float
        var pressScan: Float
        var pressCmd: Float
        var pressConnect: Float
        var pressLan: Float
        var pressCancel: Float
        var copyMorph: Float
        var copySweep: Float
        var inputFocused: Float
        var waveTime: Float
        var waveActive: Float
        var accentR: Float
        var accentG: Float
        var accentB: Float
        var reducedMotion: Float
        var buttonScale: Float
        var showModalCancel: Float
        var hasCameraFrame: Float
        var scanLinePos: Float
        var cameraAspect: Float
        var exitFade: Float
        var lanCount: Float
        var pressLab: Float = 0
        var labRect: SIMD4<Float> = .zero
        var voiceRect: SIMD4<Float> = .zero
        var pressVoice: Float = 0
    }

    private enum HudMode: Float {
        case home = 0
        case scanner = 1
        case confirm = 2
        case lanResults = 3
    }

    private enum ActiveHitWidget: Equatable {
        case none
        case commandStrip
        case scanQrButton
        case inputBox
        case connectButton
        case lanButton
        case cancelButton
        case modalCancelPill
        case componentLibraryButton
        case voicePlaygroundButton
        case lanRow(Int)
    }

    private static let pairCommandText = "psi pair"

    // Exact camera & layout constants matching PureGpuPairShaders.metal
    private static let camPos = SIMD3<Float>(0.0, 0.28, 5.45)
    private static let camTarget = SIMD3<Float>(0.0, 0.0, 0.0)
    private static let camFocal: Float = 1.92
    private static let panelHalfW: Float = 0.90
    private static let cmdY: Float = 0.54
    private static let scanY: Float = 0.07
    private static let rowY: Float = -0.40
    private static let lanY: Float = -0.82
    private static let inputX: Float = -0.31
    private static let inputHalfW: Float = 0.545
    private static let connX: Float = 0.625
    private static let connHalfW: Float = 0.260
    private static let cancelY: Float = -0.92

    let isModal: Bool
    private let serverLink: ServerLinkManager

    var onPairCompleted: (([String: Any]?) -> Void)?
    var onCancelModal: (() -> Void)?

    private var metalView: MTKView?
    private var device: MTLDevice?
    private var commandQueue: MTLCommandQueue?
    private var pipelineState: MTLRenderPipelineState?
    private var hudOverlayTexture: MTLTexture?
    private var placeholderCameraTexture: MTLTexture?

    // Native transparent UITextField overlaid directly onto the 3D input box
    private let hiddenInputField = UITextField()
    private var inputText: String = ""
    private var isInputFocused: Bool = false
    private var hudDirty: Bool = true
    private var lastOverlaySize: CGSize = .zero
    private var lastCaretBlinkState: Bool = false

    // Zero-copy live camera via CVMetalTextureCache
    private var textureCache: CVMetalTextureCache?
    private var latestCameraTexture: MTLTexture?
    private var latestCameraCVTexture: CVMetalTexture?
    private var latestCameraAspect: Float = 1.0
    private let cameraLock = NSLock()
    private let cameraQueue = DispatchQueue(label: "com.openagents.psionic.puregpu.camera", qos: .userInteractive)
    private var captureSession: AVCaptureSession?
    private var didEmitScannedUrl = false

    private var mode: HudMode = .home
    private var statusMessage: String?
    private var statusIsError: Bool = false
    private var isBusy: Bool = false
    private var pendingPreview: [String: Any]?
    private var pendingRawInput: String = ""
    private var isEnteringPairingCode: Bool = false
    private var pendingLanUrl: String = ""
    private var pendingLanName: String = ""
    private var pairCodeText: String = ""
    private var discoveredHosts: [DiscoveredLanHostRecord] = []
    private var discoveredTailnetUrlsById: [String: [String]] = [:]
    private var didAutoTryTailnet = false

    private let startTime: CFTimeInterval = CACurrentMediaTime()
    private var lastFrameTime: CFTimeInterval = CACurrentMediaTime()
    private var isAppActive = true
    private var reducedMotion = false
    private var reducedFrameRendered = false

    // Spring presses (zero rotation / zero wobble)
    private var pressScan: Float = 0, pressScanT: Float = 0, pressScanV: Float = 0
    private var pressCmd: Float = 0, pressCmdT: Float = 0, pressCmdV: Float = 0
    private var pressConn: Float = 0, pressConnT: Float = 0, pressConnV: Float = 0
    private var pressLan: Float = 0, pressLanT: Float = 0, pressLanV: Float = 0
    private var pressCancel: Float = 0, pressCancelT: Float = 0, pressCancelV: Float = 0
    private var pressLab: Float = 0, pressLabT: Float = 0, pressLabV: Float = 0
    private var pressVoice: Float = 0, pressVoiceT: Float = 0, pressVoiceV: Float = 0
    private var didAutoOpenLab = false
    private var didAutoOpenVoiceLab = false

    private var copiedAtTime: CFTimeInterval?
    private var currentCopyMorph: Float = 0
    private var activeWidget: ActiveHitWidget = .none
    private var activeWaveStart: CFTimeInterval?
    private var isTransitioningOut = false
    private var exitStartTime: CFTimeInterval?

    init(isModal: Bool = false, serverLink: ServerLinkManager? = nil) {
        self.isModal = isModal
        self.serverLink = serverLink ?? ServerLinkManager()
        super.init(nibName: nil, bundle: nil)
        if isModal {
            self.modalPresentationStyle = .fullScreen
            self.modalTransitionStyle = .crossDissolve
        }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override var preferredStatusBarStyle: UIStatusBarStyle {
        .lightContent
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        reducedMotion = UIAccessibility.isReduceMotionEnabled

        let dev = MTLCreateSystemDefaultDevice()
        self.device = dev
        self.commandQueue = dev?.makeCommandQueue()

        if let dev {
            CVMetalTextureCacheCreate(kCFAllocatorDefault, nil, dev, nil, &textureCache)
            self.placeholderCameraTexture = Self.makeSolidTexture(device: dev, rgba: [8, 12, 18, 255])
            if let lib = dev.makeDefaultLibrary(),
               let vert = lib.makeFunction(name: "pureGpuPairVertex"),
               let frag = lib.makeFunction(name: "pureGpuPairFragment")
            {
                let desc = MTLRenderPipelineDescriptor()
                desc.label = "PureGpuPairPipeline"
                desc.vertexFunction = vert
                desc.fragmentFunction = frag
                desc.colorAttachments[0].pixelFormat = .bgra8Unorm
                self.pipelineState = try? dev.makeRenderPipelineState(descriptor: desc)
            }
        }

        if let dev, pipelineState != nil, placeholderCameraTexture != nil {
            let mtk = MTKView(frame: .zero, device: dev)
            mtk.translatesAutoresizingMaskIntoConstraints = false
            mtk.colorPixelFormat = .bgra8Unorm
            mtk.clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 1)
            mtk.isOpaque = true
            mtk.framebufferOnly = true
            mtk.enableSetNeedsDisplay = false
            mtk.preferredFramesPerSecond = UIScreen.main.maximumFramesPerSecond >= 120 ? 120 : 60
            mtk.delegate = self
            mtk.isUserInteractionEnabled = false
            mtk.isPaused = false
            view.addSubview(mtk)
            NSLayoutConstraint.activate([
                mtk.leadingAnchor.constraint(equalTo: view.leadingAnchor),
                mtk.trailingAnchor.constraint(equalTo: view.trailingAnchor),
                mtk.topAnchor.constraint(equalTo: view.topAnchor),
                mtk.bottomAnchor.constraint(equalTo: view.bottomAnchor)
            ])
            self.metalView = mtk
        }

        // Transparent native UITextField overlaid directly over the 3D input box
        // for full iOS paste, AutoFill, dictation, CJK IME, selection, and keyboard!
        hiddenInputField.delegate = self
        hiddenInputField.backgroundColor = .clear
        hiddenInputField.textColor = .clear
        hiddenInputField.tintColor = .clear
        hiddenInputField.autocapitalizationType = .none
        hiddenInputField.autocorrectionType = .no
        hiddenInputField.spellCheckingType = .no
        hiddenInputField.keyboardType = .URL
        hiddenInputField.returnKeyType = .go
        hiddenInputField.accessibilityLabel = "Paste pair link"
        hiddenInputField.addTarget(self, action: #selector(handleInputChanged), for: .editingChanged)
        view.addSubview(hiddenInputField)

        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleWillResignActive),
            name: UIApplication.willResignActiveNotification,
            object: nil
        )
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleDidBecomeActive),
            name: UIApplication.didBecomeActiveNotification,
            object: nil
        )

        #if DEBUG
        if let envMode = ProcessInfo.processInfo.environment["PSIONIC_PURE_GPU_DEBUG_MODE"] {
            if envMode == "scanner" {
                mode = .scanner
            } else if envMode == "code" {
                isEnteringPairingCode = true
                pendingLanUrl = "http://192.168.1.235:57287"
                pendingLanName = "Christophers-MacBook-Pro-4.local"
                pairCodeText = ""
                mode = .confirm
            } else if envMode == "confirm" {
                isEnteringPairingCode = false
                pendingPreview = [
                    "sanitizedName": "Christophers-MacBook-Pro-4.local",
                    "confirmationCode": "ZBNE3L"
                ]
                mode = .confirm
            } else if envMode == "lan" {
                discoveredHosts = []
                statusMessage = "No Macs found on local network"
                statusIsError = false
                mode = .lanResults
            }
        }
        #endif
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        syncHiddenInputFrameAndState()
        hudDirty = true
        updateAccessibility()
    }

    private func codeEntryBoxRect() -> CGRect {
        let s = currentButtonScale()
        let cardR = projectedRect(worldY: 0.24, halfW: (Self.panelHalfW + 0.075) * s, halfH: (0.62 + 0.075) * s, frontZ: (0.050 + 0.075) * s, pad: 0)
        return CGRect(x: cardR.minX + 20, y: cardR.minY + 86, width: cardR.width - 40, height: 46)
    }

    private func syncHiddenInputFrameAndState() {
        if mode == .confirm && isEnteringPairingCode {
            hiddenInputField.frame = codeEntryBoxRect()
            hiddenInputField.isHidden = false
            hiddenInputField.keyboardType = .asciiCapable
            hiddenInputField.autocapitalizationType = .allCharacters
            hiddenInputField.accessibilityLabel = "Pairing code"
        } else {
            hiddenInputField.frame = inputBoxHitRect(pad: 0)
            hiddenInputField.isHidden = (mode != .home)
            hiddenInputField.keyboardType = .URL
            hiddenInputField.autocapitalizationType = .none
            hiddenInputField.accessibilityLabel = "Paste pair link"
        }
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        metalView?.isPaused = false
        #if DEBUG
        if !didAutoOpenLab && ProcessInfo.processInfo.environment["PSIONIC_OPEN_GPU_LAB"] == "1" {
            didAutoOpenLab = true
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { [weak self] in
                self?.openComponentLibrary()
            }
        }
        if !didAutoOpenVoiceLab && ProcessInfo.processInfo.environment["PSIONIC_OPEN_VOICE_LAB"] == "1" {
            didAutoOpenVoiceLab = true
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { [weak self] in
                self?.openVoicePlayground()
            }
        }
        #endif
        if !didAutoOpenLab && !didAutoOpenVoiceLab && !isModal && !didAutoTryTailnet {
            didAutoTryTailnet = true
            #if DEBUG
            let skipAuto = ProcessInfo.processInfo.environment["PSIONIC_SKIP_TAILNET_AUTO"] == "1"
            #else
            let skipAuto = false
            #endif
            if !skipAuto {
                attemptTailnetAutoConnect()
            }
        }
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        stopCameraSession()
        metalView?.isPaused = true
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
        captureSession?.stopRunning()
    }

    // MARK: - Exact 1:1 Projected Geometry & Hit Testing

    private func currentButtonScale() -> Float {
        view.bounds.width < 430 ? 0.78 : 0.92
    }

    private func projectPoint(_ world: SIMD3<Float>) -> CGPoint {
        let vw = Float(max(view.bounds.width, 1))
        let vh = Float(max(view.bounds.height, 1))
        let aspect = vw / vh

        let forward = simd_normalize(Self.camTarget - Self.camPos)
        let right = simd_normalize(simd_cross(forward, SIMD3<Float>(0, 1, 0)))
        let up = simd_cross(right, forward)

        let rel = world - Self.camPos
        let cx = simd_dot(rel, right)
        let cy = simd_dot(rel, up)
        let cz = max(simd_dot(rel, forward), 0.1)

        let ndcX = (cx * Self.camFocal) / (cz * aspect)
        let ndcY = (cy * Self.camFocal) / cz
        return CGPoint(
            x: CGFloat((ndcX * 0.5 + 0.5) * vw),
            y: CGFloat((0.5 - ndcY * 0.5) * vh)
        )
    }

    private func projectedRect(centerX: Float = 0, worldY: Float, halfW: Float, halfH: Float, frontZ: Float, pad: CGFloat = 6) -> CGRect {
        let tl = projectPoint(SIMD3<Float>(centerX - halfW, worldY + halfH, frontZ))
        let br = projectPoint(SIMD3<Float>(centerX + halfW, worldY - halfH, frontZ))
        let minX = min(tl.x, br.x) - pad
        let maxX = max(tl.x, br.x) + pad
        let minY = min(tl.y, br.y) - pad
        let maxY = max(tl.y, br.y) + pad
        return CGRect(x: minX, y: minY, width: maxX - minX, height: maxY - minY)
    }

    private func modalCancelPillRect() -> CGRect {
        let topInset = view.safeAreaInsets.top
        return CGRect(x: view.bounds.width - 96, y: topInset + 10, width: 80, height: 40)
    }

    private func componentLibraryButtonRect() -> CGRect {
        let bottomInset = max(view.safeAreaInsets.bottom, 16)
        let size: CGFloat = 48
        return CGRect(
            x: view.bounds.width - size - 20,
            y: view.bounds.height - bottomInset - size - 14,
            width: size,
            height: size
        )
    }

    private func voicePlaygroundButtonRect() -> CGRect {
        let lab = componentLibraryButtonRect()
        return CGRect(
            x: lab.minX - lab.width - 12,
            y: lab.minY,
            width: lab.width,
            height: lab.height
        )
    }

    private func cmdStripHitRect(pad: CGFloat = 6) -> CGRect {
        let s = currentButtonScale()
        return projectedRect(worldY: Self.cmdY, halfW: (Self.panelHalfW + 0.068) * s, halfH: (0.160 + 0.068) * s, frontZ: (0.044 + 0.068) * s, pad: pad)
    }

    private func scanQrHitRect(pad: CGFloat = 6) -> CGRect {
        let s = currentButtonScale()
        let y: Float = (mode == .confirm) ? -0.52 : Self.scanY
        let hh: Float = (mode == .confirm) ? 0.185 : 0.200
        return projectedRect(worldY: y, halfW: (Self.panelHalfW + 0.090) * s, halfH: (hh + 0.090) * s, frontZ: (0.062 + 0.090) * s, pad: pad)
    }

    private func inputBoxHitRect(pad: CGFloat = 0) -> CGRect {
        let s = currentButtonScale()
        return projectedRect(centerX: Self.inputX * s, worldY: Self.rowY, halfW: (Self.inputHalfW + 0.066) * s, halfH: (0.155 + 0.066) * s, frontZ: (0.040 + 0.066) * s, pad: pad)
    }

    private func connectHitRect(pad: CGFloat = 6) -> CGRect {
        let s = currentButtonScale()
        return projectedRect(centerX: Self.connX * s, worldY: Self.rowY, halfW: (Self.connHalfW + 0.066) * s, halfH: (0.155 + 0.066) * s, frontZ: (0.046 + 0.066) * s, pad: pad)
    }

    private func lanHitRect(pad: CGFloat = 6) -> CGRect {
        let s = currentButtonScale()
        if mode == .lanResults {
            return projectedRect(centerX: -0.44 * s, worldY: -0.78, halfW: (0.42 + 0.075) * s, halfH: (0.148 + 0.075) * s, frontZ: (0.046 + 0.075) * s, pad: pad)
        }
        return projectedRect(worldY: Self.lanY, halfW: (Self.panelHalfW + 0.066) * s, halfH: (0.150 + 0.066) * s, frontZ: (0.044 + 0.066) * s, pad: pad)
    }

    private func cancelHitRect(pad: CGFloat = 8) -> CGRect {
        let s = currentButtonScale()
        if mode == .confirm {
            return projectedRect(worldY: -0.92, halfW: (0.62 + 0.075) * s, halfH: (0.145 + 0.075) * s, frontZ: (0.044 + 0.075) * s, pad: pad)
        }
        if mode == .lanResults {
            return projectedRect(centerX: 0.44 * s, worldY: -0.78, halfW: (0.42 + 0.075) * s, halfH: (0.148 + 0.075) * s, frontZ: (0.046 + 0.075) * s, pad: pad)
        }
        return projectedRect(worldY: Self.cancelY, halfW: (0.58 + 0.065) * s, halfH: (0.140 + 0.065) * s, frontZ: (0.046 + 0.065) * s, pad: pad)
    }

    private func lanCardRect() -> CGRect {
        let s = currentButtonScale()
        return projectedRect(worldY: 0.18, halfW: (Self.panelHalfW + 0.075) * s, halfH: (0.72 + 0.075) * s, frontZ: (0.050 + 0.075) * s, pad: 0)
    }

    private func lanRowRect(index: Int) -> CGRect {
        let card = lanCardRect()
        let top = card.minY + 56
        let rowH: CGFloat = 58
        return CGRect(x: card.minX + 12, y: top + CGFloat(index) * rowH, width: card.width - 24, height: rowH - 6)
    }

    private func hitTestWidget(at pt: CGPoint) -> ActiveHitWidget {
        if isModal && mode == .home && modalCancelPillRect().contains(pt) {
            return .modalCancelPill
        }
        switch mode {
        case .home:
            if componentLibraryButtonRect().insetBy(dx: -8, dy: -8).contains(pt) { return .componentLibraryButton }
            if voicePlaygroundButtonRect().insetBy(dx: -8, dy: -8).contains(pt) { return .voicePlaygroundButton }
            if cmdStripHitRect().contains(pt) { return .commandStrip }
            if scanQrHitRect().contains(pt) { return .scanQrButton }
            if connectHitRect().contains(pt) { return .connectButton }
            if inputBoxHitRect(pad: 4).contains(pt) { return .inputBox }
            if lanHitRect().contains(pt) { return .lanButton }
        case .scanner:
            if cancelHitRect().contains(pt) { return .cancelButton }
        case .confirm:
            if isEnteringPairingCode && codeEntryBoxRect().insetBy(dx: -6, dy: -6).contains(pt) {
                return .inputBox
            }
            if scanQrHitRect().contains(pt) { return .scanQrButton }
            if cancelHitRect().contains(pt) { return .cancelButton }
        case .lanResults:
            for i in 0..<min(discoveredHosts.count, 4) {
                if lanRowRect(index: i).contains(pt) { return .lanRow(i) }
            }
            if lanHitRect().contains(pt) { return .lanButton }
            if cancelHitRect().contains(pt) { return .cancelButton }
        }
        return .none
    }

    // MARK: - Touch & Text Input Handling

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard !isTransitioningOut, let pt = touches.first?.location(in: view) else { return }
        let hit = hitTestWidget(at: pt)
        activeWidget = hit

        switch hit {
        case .commandStrip:
            pressCmdT = 1.0
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .scanQrButton:
            pressScanT = 1.0
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .connectButton:
            pressConnT = 1.0
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .lanButton:
            pressLanT = 1.0
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .cancelButton, .modalCancelPill:
            pressCancelT = 1.0
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .componentLibraryButton:
            pressLabT = 1.0
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .voicePlaygroundButton:
            pressVoiceT = 1.0
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .inputBox:
            hiddenInputField.becomeFirstResponder()
        case .lanRow:
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .none:
            if isInputFocused {
                hiddenInputField.resignFirstResponder()
            }
        }
        hudDirty = true
        if reducedMotion && hit != .none {
            reducedFrameRendered = false
            metalView?.draw()
        }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard !isTransitioningOut else { return }
        let widget = activeWidget
        activeWidget = .none
        pressCmdT = 0; pressScanT = 0; pressConnT = 0; pressLanT = 0; pressCancelT = 0; pressLabT = 0; pressVoiceT = 0

        guard widget != .none, !isBusy else { return }

        switch widget {
        case .commandStrip:
            fireCopyCommand()
        case .scanQrButton:
            if mode == .confirm {
                hiddenInputField.resignFirstResponder()
                if isEnteringPairingCode {
                    redeemPairingCode()
                } else {
                    redeemPendingPair()
                }
            } else {
                hiddenInputField.resignFirstResponder()
                openQrScanner()
            }
        case .connectButton:
            hiddenInputField.resignFirstResponder()
            submitPairInput(raw: inputText)
        case .lanButton:
            hiddenInputField.resignFirstResponder()
            runLanDiscovery()
        case .cancelButton:
            hiddenInputField.resignFirstResponder()
            stopCameraSession()
            mode = .home
            isEnteringPairingCode = false
            pairCodeText = ""
            statusMessage = nil
            statusIsError = false
            pendingPreview = nil
            hiddenInputField.text = inputText
            syncHiddenInputFrameAndState()
            hudDirty = true
            updateAccessibility()
        case .modalCancelPill:
            hiddenInputField.resignFirstResponder()
            stopCameraSession()
            onCancelModal?()
        case .componentLibraryButton:
            hiddenInputField.resignFirstResponder()
            openComponentLibrary()
        case .voicePlaygroundButton:
            hiddenInputField.resignFirstResponder()
            openVoicePlayground()
        case .lanRow(let idx):
            if idx < discoveredHosts.count {
                let host = discoveredHosts[idx]
                connectDiscoveredHost(host)
            }
        case .inputBox, .none:
            break
        }
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
        activeWidget = .none
        pressCmdT = 0; pressScanT = 0; pressConnT = 0; pressLanT = 0; pressCancelT = 0; pressLabT = 0; pressVoiceT = 0
    }

    @objc private func handleInputChanged() {
        let raw = hiddenInputField.text ?? ""
        if mode == .confirm && isEnteringPairingCode {
            pairCodeText = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        } else {
            inputText = raw
        }
        hudDirty = true
        if reducedMotion {
            reducedFrameRendered = false
            metalView?.draw()
        }
    }

    func textFieldDidBeginEditing(_ textField: UITextField) {
        isInputFocused = true
        hudDirty = true
    }

    func textFieldDidEndEditing(_ textField: UITextField) {
        isInputFocused = false
        hudDirty = true
    }

    func textFieldShouldReturn(_ textField: UITextField) -> Bool {
        textField.resignFirstResponder()
        if mode == .confirm && isEnteringPairingCode {
            redeemPairingCode()
        } else {
            submitPairInput(raw: inputText)
        }
        return true
    }

    private func enterPairingCodeMode(hostUrl: String, hostName: String) {
        pendingLanUrl = hostUrl.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        pendingLanName = hostName
        isEnteringPairingCode = true
        pairCodeText = ""
        hiddenInputField.text = ""
        statusMessage = nil
        statusIsError = false
        mode = .confirm
        syncHiddenInputFrameAndState()
        hudDirty = true
        updateAccessibility()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.12) { [weak self] in
            self?.hiddenInputField.becomeFirstResponder()
        }
    }

    private func redeemPairingCode() {
        let cleaned = pairCodeText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleaned.isEmpty else {
            statusMessage = "Enter the pairing code from your Mac"
            statusIsError = true
            hudDirty = true
            return
        }
        let encoded = cleaned.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? cleaned
        let sep = pendingLanUrl.contains("?") ? "&" : "?"
        let fullUrl = "\(pendingLanUrl)\(sep)code=\(encoded)"
        pendingRawInput = fullUrl
        redeemPendingPair()
    }

    // MARK: - Actions (Native Swift + #authority Coax)

    private func fireCopyCommand() {
        UIPasteboard.general.string = Self.pairCommandText
        UINotificationFeedbackGenerator().notificationOccurred(.success)
        copiedAtTime = CACurrentMediaTime()
        pressCmd = 1.0
        pressCmdT = 0.0
        metalView?.isPaused = false
        UIAccessibility.post(notification: .announcement, argument: "Copied \(Self.pairCommandText)")
        hudDirty = true
        if reducedMotion {
            currentCopyMorph = 1.0
            reducedFrameRendered = false
            metalView?.draw()
        }
    }

    private func openComponentLibrary() {
        let vc = PureGpuComponentLibraryViewController()
        vc.modalPresentationStyle = .fullScreen
        vc.modalTransitionStyle = .crossDissolve
        vc.onDismiss = { [weak self, weak vc] in
            vc?.dismiss(animated: true) {
                self?.metalView?.isPaused = false
            }
        }
        present(vc, animated: true)
    }

    private func openVoicePlayground() {
        let vc = PureGpuVoicePlaygroundViewController()
        vc.modalPresentationStyle = .fullScreen
        vc.modalTransitionStyle = .crossDissolve
        vc.onDismiss = { [weak self, weak vc] in
            vc?.dismiss(animated: true) {
                self?.metalView?.isPaused = false
            }
        }
        present(vc, animated: true)
    }

    private func openQrScanner() {
        mode = .scanner
        didEmitScannedUrl = false
        statusMessage = nil
        hiddenInputField.isHidden = true
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        hudDirty = true
        updateAccessibility()
        metalView?.isPaused = false
        startCameraSessionIfAuthorized()
    }

    private func submitPairInput(raw: String) {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            statusMessage = "Paste a pairing link or tap Scan network"
            statusIsError = true
            hudDirty = true
            return
        }
        // If user entered a bare Tailscale IP (`100.x`), MagicDNS (`*.ts.net`), or http://host:port URL with no code,
        // try zero-code Tailnet admission first and fall back to Verify code only if refused!
        if !trimmed.contains("://") && (trimmed.contains(".ts.net") || trimmed.hasPrefix("100.")) {
            let candidate = trimmed.contains(":") ? "http://\(trimmed)" : "http://\(trimmed):49375"
            tryTailnetThenFallbackToCode(candidateUrls: [candidate], hostUrl: candidate, hostName: trimmed)
            return
        }
        if let comps = URLComponents(string: trimmed),
           let scheme = comps.scheme?.lowercased(),
           (scheme == "http" || scheme == "https"),
           let host = comps.host, !host.isEmpty
        {
            let hasPathCode = comps.path.hasPrefix("/auth/connect/") && comps.path.count > "/auth/connect/".count
            let hasQueryCode = comps.queryItems?.contains(where: { ($0.name == "code" || $0.name == "c") && !($0.value ?? "").isEmpty }) ?? false
            let hasFragCode = comps.fragment?.hasPrefix("pair=") ?? false
            if !hasPathCode && !hasQueryCode && !hasFragCode {
                tryTailnetThenFallbackToCode(candidateUrls: [trimmed], hostUrl: trimmed, hostName: host)
                return
            }
        }
        isBusy = true
        statusMessage = "Checking link..."
        statusIsError = false
        hudDirty = true

        Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                let preview = try await self.serverLink.previewPairInput(rawInput: trimmed)
                self.pendingPreview = preview
                self.pendingRawInput = trimmed
                self.mode = .confirm
                self.statusMessage = nil
                self.statusIsError = false
                self.hiddenInputField.isHidden = true
            } catch {
                self.statusMessage = error.localizedDescription
                self.statusIsError = true
            }
            self.isBusy = false
            self.hudDirty = true
            self.updateAccessibility()
        }
    }

    private func redeemPendingPair() {
        guard !pendingRawInput.isEmpty else { return }
        isBusy = true
        statusMessage = "Pairing..."
        statusIsError = false
        hudDirty = true

        Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                let host = try await self.serverLink.redeemPair(rawInput: self.pendingRawInput, deviceName: nil)
                UINotificationFeedbackGenerator().notificationOccurred(.success)
                self.isBusy = false
                self.isTransitioningOut = true
                self.activeWaveStart = CACurrentMediaTime()
                self.exitStartTime = CACurrentMediaTime()
                self.metalView?.isPaused = false
                let delay: TimeInterval = self.reducedMotion ? 0.08 : 0.30
                DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
                    self?.onPairCompleted?(host)
                }
            } catch {
                self.isBusy = false
                self.statusMessage = error.localizedDescription
                self.statusIsError = true
                self.hudDirty = true
            }
        }
    }

    private func finishAutoPairedHost(_ host: [String: Any]) {
        UINotificationFeedbackGenerator().notificationOccurred(.success)
        isBusy = false
        statusMessage = nil
        statusIsError = false
        isTransitioningOut = true
        activeWaveStart = CACurrentMediaTime()
        exitStartTime = CACurrentMediaTime()
        metalView?.isPaused = false
        let delay: TimeInterval = reducedMotion ? 0.08 : 0.25
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
            self?.onPairCompleted?(host)
        }
    }

    private func attemptTailnetAutoConnect() {
        Task { @MainActor [weak self] in
            guard let self, self.mode == .home, !self.isBusy, !self.isTransitioningOut else { return }
            self.statusMessage = "Checking tailnet..."
            self.statusIsError = false
            self.hudDirty = true

            let found = await self.serverLink.autoDiscoverTailnetAndLanHosts(timeoutMs: 1800)
            guard self.mode == .home, !self.isBusy, !self.isTransitioningOut else { return }

            for item in found {
                self.discoveredTailnetUrlsById[item.record.serverId] = item.tailnetUrls
                guard item.tailnetAdmitted else { continue }
                let urls = item.tailnetUrls.isEmpty ? [item.record.url] : item.tailnetUrls
                for u in urls {
                    let res = await self.serverLink.tryTailnetPair(baseUrl: u, deviceName: nil)
                    if let pairedHost = res.host {
                        self.finishAutoPairedHost(pairedHost)
                        return
                    }
                }
            }
            // No auto-admitted Tailnet Mac — keep screen clean and non-intrusive
            if self.statusMessage == "Checking tailnet..." {
                self.statusMessage = nil
                self.hudDirty = true
            }
        }
    }

    private func connectDiscoveredHost(_ host: DiscoveredLanHostRecord) {
        let tsUrls = discoveredTailnetUrlsById[host.serverId] ?? []
        let candidates = tsUrls + [host.url]
        tryTailnetThenFallbackToCode(candidateUrls: candidates, hostUrl: host.url, hostName: host.hostName)
    }

    private func tryTailnetThenFallbackToCode(candidateUrls: [String], hostUrl: String, hostName: String) {
        isBusy = true
        statusMessage = "Connecting over tailnet..."
        statusIsError = false
        hudDirty = true

        Task { @MainActor [weak self] in
            guard let self else { return }
            var seen = Set<String>()
            for rawUrl in candidateUrls {
                let clean = rawUrl.trimmingCharacters(in: .whitespacesAndNewlines)
                    .replacingOccurrences(of: "/+$", with: "", options: .regularExpression)
                guard !clean.isEmpty, seen.insert(clean).inserted else { continue }
                let res = await self.serverLink.tryTailnetPair(baseUrl: clean, deviceName: nil)
                if let pairedHost = res.host {
                    self.finishAutoPairedHost(pairedHost)
                    return
                }
            }
            // Tailnet admission did not admit (e.g. LAN-only or different account) -> code fallback
            self.isBusy = false
            self.statusMessage = nil
            self.statusIsError = false
            self.enterPairingCodeMode(hostUrl: hostUrl, hostName: hostName)
        }
    }

    private func runLanDiscovery() {
        isBusy = true
        statusMessage = "Scanning tailnet & local..."
        statusIsError = false
        mode = .lanResults
        hiddenInputField.isHidden = true
        hudDirty = true
        updateAccessibility()

        Task { @MainActor [weak self] in
            guard let self else { return }
            let found = await self.serverLink.autoDiscoverTailnetAndLanHosts(timeoutMs: 2500)
            self.discoveredHosts = found.map { $0.record }
            self.discoveredTailnetUrlsById = Dictionary(
                uniqueKeysWithValues: found.map { ($0.record.serverId, $0.tailnetUrls) }
            )
            // If exactly one Tailnet Mac is admitted, connect automatically with zero extra tap!
            if let singleAdmitted = found.filter({ $0.tailnetAdmitted }).first,
               found.filter({ $0.tailnetAdmitted }).count == 1
            {
                let urls = singleAdmitted.tailnetUrls.isEmpty ? [singleAdmitted.record.url] : singleAdmitted.tailnetUrls
                for u in urls {
                    let res = await self.serverLink.tryTailnetPair(baseUrl: u, deviceName: nil)
                    if let pairedHost = res.host {
                        self.finishAutoPairedHost(pairedHost)
                        return
                    }
                }
            }
            self.isBusy = false
            self.statusMessage = found.isEmpty ? "No Macs found on tailnet or LAN" : nil
            self.statusIsError = false
            self.hudDirty = true
            self.updateAccessibility()
        }
    }

    // MARK: - Zero-Copy Live Camera (AVCaptureSession + CVMetalTextureCache)

    private func startCameraSessionIfAuthorized() {
        #if targetEnvironment(simulator)
        return
        #else
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized:
            configureAndStartCaptureSession()
        case .notDetermined:
            AVCaptureDevice.requestAccess(for: .video) { [weak self] granted in
                Task { @MainActor in
                    guard let self, self.mode == .scanner else { return }
                    if granted {
                        self.configureAndStartCaptureSession()
                    } else {
                        self.hudDirty = true
                    }
                }
            }
        default:
            break
        }
        #endif
    }

    private func configureAndStartCaptureSession() {
        cameraQueue.async { [weak self] in
            guard let self else { return }
            let session = AVCaptureSession()
            session.beginConfiguration()
            session.sessionPreset = .hd1280x720

            guard let cam = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back),
                  let input = try? AVCaptureDeviceInput(device: cam),
                  session.canAddInput(input)
            else {
                session.commitConfiguration()
                return
            }
            session.addInput(input)

            let videoOut = AVCaptureVideoDataOutput()
            videoOut.alwaysDiscardsLateVideoFrames = true
            videoOut.videoSettings = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA]
            videoOut.setSampleBufferDelegate(self, queue: self.cameraQueue)
            if session.canAddOutput(videoOut) {
                session.addOutput(videoOut)
                if let conn = videoOut.connection(with: .video), conn.isVideoRotationAngleSupported(90) {
                    conn.videoRotationAngle = 90
                }
            }

            let metaOut = AVCaptureMetadataOutput()
            if session.canAddOutput(metaOut) {
                session.addOutput(metaOut)
                metaOut.setMetadataObjectsDelegate(self, queue: DispatchQueue.main)
                if metaOut.availableMetadataObjectTypes.contains(.qr) {
                    metaOut.metadataObjectTypes = [.qr]
                }
            }

            session.commitConfiguration()
            session.startRunning()

            Task { @MainActor in
                if self.mode == .scanner {
                    self.captureSession = session
                } else {
                    session.stopRunning()
                }
            }
        }
    }

    private func stopCameraSession() {
        let session = captureSession
        captureSession = nil
        if let session {
            cameraQueue.async { session.stopRunning() }
        }
        cameraLock.lock()
        latestCameraTexture = nil
        latestCameraCVTexture = nil
        cameraLock.unlock()
    }

    nonisolated func captureOutput(
        _ output: AVCaptureOutput,
        didOutput sampleBuffer: CMSampleBuffer,
        from connection: AVCaptureConnection
    ) {
        guard let pb = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        let width = CVPixelBufferGetWidth(pb)
        let height = CVPixelBufferGetHeight(pb)
        guard width > 0, height > 0 else { return }

        Task { @MainActor [weak self] in
            guard let self, self.mode == .scanner, let cache = self.textureCache else { return }
            var cvTex: CVMetalTexture?
            let status = CVMetalTextureCacheCreateTextureFromImage(
                kCFAllocatorDefault, cache, pb, nil, .bgra8Unorm, width, height, 0, &cvTex
            )
            if status == kCVReturnSuccess, let cvTex, let mtlTex = CVMetalTextureGetTexture(cvTex) {
                self.cameraLock.lock()
                let wasEmpty = (self.latestCameraTexture == nil)
                self.latestCameraCVTexture = cvTex
                self.latestCameraTexture = mtlTex
                self.latestCameraAspect = Float(width) / Float(height)
                self.cameraLock.unlock()
                if wasEmpty {
                    // Immediately clear any "Starting camera..." / fallback overlay once live frames arrive.
                    self.hudDirty = true
                }
            }
        }
    }

    nonisolated func metadataOutput(
        _ output: AVCaptureMetadataOutput,
        didOutput metadataObjects: [AVMetadataObject],
        from connection: AVCaptureConnection
    ) {
        guard let obj = metadataObjects.first as? AVMetadataMachineReadableCodeObject,
              obj.type == .qr,
              let raw = obj.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines),
              !raw.isEmpty,
              let url = URL(string: raw)
        else { return }
        let scheme = (url.scheme ?? "").lowercased()
        let allowed = (scheme == "psioniccode" || scheme == "openagents")
            || raw.withCString { pmc_bridge_admit_candidate_url($0) }
        guard allowed else { return }

        Task { @MainActor [weak self] in
            guard let self, self.mode == .scanner, !self.didEmitScannedUrl else { return }
            self.didEmitScannedUrl = true
            self.stopCameraSession()
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            self.submitPairInput(raw: raw)
        }
    }

    // MARK: - Accessibility

    private func updateAccessibility() {
        var elements: [Any] = []
        if isModal && mode == .home {
            let closeEl = UIAccessibilityElement(accessibilityContainer: view)
            closeEl.accessibilityLabel = "Cancel"
            closeEl.accessibilityTraits = .button
            closeEl.accessibilityFrameInContainerSpace = modalCancelPillRect()
            elements.append(closeEl)
        }
        switch mode {
        case .home:
            let cmd = UIAccessibilityElement(accessibilityContainer: view)
            cmd.accessibilityLabel = "Copy command: \(Self.pairCommandText)"
            cmd.accessibilityTraits = .button
            cmd.accessibilityFrameInContainerSpace = cmdStripHitRect(pad: 0)
            elements.append(cmd)

            let scan = UIAccessibilityElement(accessibilityContainer: view)
            scan.accessibilityLabel = "Scan QR"
            scan.accessibilityTraits = .button
            scan.accessibilityFrameInContainerSpace = scanQrHitRect(pad: 0)
            elements.append(scan)

            elements.append(hiddenInputField)

            let conn = UIAccessibilityElement(accessibilityContainer: view)
            conn.accessibilityLabel = "Connect"
            conn.accessibilityTraits = .button
            conn.accessibilityFrameInContainerSpace = connectHitRect(pad: 0)
            elements.append(conn)

            let lan = UIAccessibilityElement(accessibilityContainer: view)
            lan.accessibilityLabel = "Scan network"
            lan.accessibilityTraits = .button
            lan.accessibilityFrameInContainerSpace = lanHitRect(pad: 0)
            elements.append(lan)

            let lab = UIAccessibilityElement(accessibilityContainer: view)
            lab.accessibilityLabel = "Component library"
            lab.accessibilityTraits = .button
            lab.accessibilityFrameInContainerSpace = componentLibraryButtonRect()
            elements.append(lab)

            let voice = UIAccessibilityElement(accessibilityContainer: view)
            voice.accessibilityLabel = "Voice test"
            voice.accessibilityIdentifier = "pair-voice-test-btn"
            voice.accessibilityTraits = .button
            voice.accessibilityFrameInContainerSpace = voicePlaygroundButtonRect()
            elements.append(voice)
        case .scanner:
            let cancel = UIAccessibilityElement(accessibilityContainer: view)
            cancel.accessibilityLabel = "Cancel"
            cancel.accessibilityTraits = .button
            cancel.accessibilityFrameInContainerSpace = cancelHitRect(pad: 0)
            elements.append(cancel)
        case .confirm:
            if isEnteringPairingCode {
                elements.append(hiddenInputField)
            }
            let pair = UIAccessibilityElement(accessibilityContainer: view)
            pair.accessibilityLabel = "Confirm and Pair"
            pair.accessibilityTraits = .button
            pair.accessibilityFrameInContainerSpace = scanQrHitRect(pad: 0)
            elements.append(pair)

            let cancel = UIAccessibilityElement(accessibilityContainer: view)
            cancel.accessibilityLabel = "Cancel"
            cancel.accessibilityTraits = .button
            cancel.accessibilityFrameInContainerSpace = cancelHitRect(pad: 0)
            elements.append(cancel)
        case .lanResults:
            for i in 0..<min(discoveredHosts.count, 4) {
                let row = UIAccessibilityElement(accessibilityContainer: view)
                row.accessibilityLabel = discoveredHosts[i].hostName
                row.accessibilityTraits = .button
                row.accessibilityFrameInContainerSpace = lanRowRect(index: i)
                elements.append(row)
            }
            let again = UIAccessibilityElement(accessibilityContainer: view)
            again.accessibilityLabel = "Scan again"
            again.accessibilityTraits = .button
            again.accessibilityFrameInContainerSpace = lanHitRect(pad: 0)
            elements.append(again)

            let back = UIAccessibilityElement(accessibilityContainer: view)
            back.accessibilityLabel = "Back"
            back.accessibilityTraits = .button
            back.accessibilityFrameInContainerSpace = cancelHitRect(pad: 0)
            elements.append(back)
        }
        view.accessibilityElements = elements
    }

    // MARK: - MTKViewDelegate

    func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) {
        hudDirty = true
        if reducedMotion {
            reducedFrameRendered = false
            view.draw()
        }
    }

    func draw(in view: MTKView) {
        guard isAppActive,
              let dev = device,
              let pipelineState,
              let commandQueue,
              let placeholderCameraTexture,
              let descriptor = view.currentRenderPassDescriptor,
              let drawable = view.currentDrawable,
              let commandBuffer = commandQueue.makeCommandBuffer(),
              let encoder = commandBuffer.makeRenderCommandEncoder(descriptor: descriptor)
        else { return }

        let now = CACurrentMediaTime()
        let dt = Float(min(max(now - lastFrameTime, 1.0 / 240.0), 1.0 / 20.0))
        lastFrameTime = now

        let k: Float = 260.0, d: Float = 20.0
        pressScanV += (k * (pressScanT - pressScan) - d * pressScanV) * dt
        pressScan = max(min(pressScan + pressScanV * dt, 1.2), -0.1)
        pressCmdV += (k * (pressCmdT - pressCmd) - d * pressCmdV) * dt
        pressCmd = max(min(pressCmd + pressCmdV * dt, 1.2), -0.1)
        pressConnV += (k * (pressConnT - pressConn) - d * pressConnV) * dt
        pressConn = max(min(pressConn + pressConnV * dt, 1.2), -0.1)
        pressLanV += (k * (pressLanT - pressLan) - d * pressLanV) * dt
        pressLan = max(min(pressLan + pressLanV * dt, 1.2), -0.1)
        pressCancelV += (k * (pressCancelT - pressCancel) - d * pressCancelV) * dt
        pressCancel = max(min(pressCancel + pressCancelV * dt, 1.2), -0.1)
        let labSpring = cui3d_bridge_spring_step(pressLab, pressLabV, pressLabT, k, d, dt)
        pressLab = max(min(labSpring.pos, 1.2), -0.1)
        pressLabV = labSpring.vel
        let voiceSpring = cui3d_bridge_spring_step(pressVoice, pressVoiceV, pressVoiceT, k, d, dt)
        pressVoice = max(min(voiceSpring.pos, 1.2), -0.1)
        pressVoiceV = voiceSpring.vel

        var copySweep: Float = 0
        var morphTarget: Float = 0
        if let copiedAt = copiedAtTime {
            let age = Float(now - copiedAt)
            if age < 1.8 {
                morphTarget = 1.0
                copySweep = min(max(age / 0.55, 0.0), 1.0)
            } else {
                copiedAtTime = nil
            }
        }
        currentCopyMorph += (morphTarget - currentCopyMorph) * min(dt * 12.0, 1.0)

        var waveTime: Float = 0, waveActive: Float = 0
        if let ws = activeWaveStart {
            waveTime = Float(now - ws)
            waveActive = waveTime < 1.6 ? 1.0 : 0.0
        }

        var exitFade: Float = 0
        if let es = exitStartTime {
            let e = Float(now - es)
            exitFade = reducedMotion ? min(e / 0.08, 1.0) : max(min((e - 0.12) / 0.20, 1.0), 0.0)
        }

        let caretBlink = isInputFocused && (Int(now * 2.0) % 2 == 0)
        if caretBlink != lastCaretBlinkState {
            lastCaretBlinkState = caretBlink
            hudDirty = true
        }

        let dSize = view.drawableSize
        if hudDirty || hudOverlayTexture == nil || lastOverlaySize != dSize {
            hudOverlayTexture = renderHudOverlayTexture(device: dev, drawableSize: dSize, showCaret: caretBlink)
            lastOverlaySize = dSize
            hudDirty = false
        }

        cameraLock.lock()
        let activeCamTex = latestCameraTexture
        let camAspect = latestCameraAspect
        cameraLock.unlock()

        let labPt = componentLibraryButtonRect()
        let voicePt = voicePlaygroundButtonRect()
        let vwF = Float(max(view.bounds.width, 1))
        let vhF = Float(max(view.bounds.height, 1))
        let labNorm = SIMD4<Float>(
            Float(labPt.minX) / vwF,
            Float(labPt.minY) / vhF,
            Float(labPt.width) / vwF,
            Float(labPt.height) / vhF
        )
        let voiceNorm = SIMD4<Float>(
            Float(voicePt.minX) / vwF,
            Float(voicePt.minY) / vhF,
            Float(voicePt.width) / vwF,
            Float(voicePt.height) / vhF
        )

        let elapsed = Float(now - startTime)
        var uniforms = Uniforms(
            resolution: SIMD2<Float>(Float(max(dSize.width, 1)), Float(max(dSize.height, 1))),
            time: elapsed,
            mode: mode.rawValue,
            pressScan: max(pressScan, 0),
            pressCmd: max(pressCmd, 0),
            pressConnect: max(pressConn, 0),
            pressLan: max(pressLan, 0),
            pressCancel: max(pressCancel, 0),
            copyMorph: currentCopyMorph,
            copySweep: copySweep,
            inputFocused: isInputFocused ? 1.0 : 0.0,
            waveTime: waveTime,
            waveActive: waveActive,
            accentR: 0.220,
            accentG: 0.741,
            accentB: 0.973,
            reducedMotion: reducedMotion ? 1.0 : 0.0,
            buttonScale: currentButtonScale(),
            showModalCancel: isModal ? 1.0 : 0.0,
            hasCameraFrame: activeCamTex != nil ? 1.0 : 0.0,
            scanLinePos: 0.5 + 0.5 * sin(elapsed * 2.2),
            cameraAspect: camAspect,
            exitFade: exitFade,
            lanCount: Float(min(discoveredHosts.count, 4)),
            pressLab: max(pressLab, 0),
            labRect: labNorm,
            voiceRect: voiceNorm,
            pressVoice: max(pressVoice, 0)
        )

        encoder.setRenderPipelineState(pipelineState)
        encoder.setFragmentBytes(&uniforms, length: MemoryLayout<Uniforms>.stride, index: 0)
        encoder.setFragmentTexture(hudOverlayTexture ?? placeholderCameraTexture, index: 0)
        encoder.setFragmentTexture(activeCamTex ?? placeholderCameraTexture, index: 1)
        encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        encoder.endEncoding()

        commandBuffer.present(drawable)
        commandBuffer.commit()
    }

    // MARK: - Dynamic CoreText Full-Screen HUD Overlay (Psionic Sans & Mono)

    private static func makeBundledFont(resource: String, fallback: String, size: CGFloat, weight: Double) -> CTFont {
        if let url = Bundle.main.url(forResource: resource, withExtension: "ttf"),
           let descs = CTFontManagerCreateFontDescriptorsFromURL(url as CFURL) as? [CTFontDescriptor],
           let base = descs.first
        {
            let tag = NSNumber(value: 0x77676874 as UInt32)
            return CTFontCreateWithFontDescriptor(CTFontDescriptorCreateCopyWithVariation(base, tag, CGFloat(weight)), size, nil)
        }
        return CTFontCreateWithName(fallback as CFString, size, nil)
    }

    private static func makeSolidTexture(device: MTLDevice, rgba: [UInt8]) -> MTLTexture? {
        let desc = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba8Unorm, width: 1, height: 1, mipmapped: false)
        desc.usage = .shaderRead
        guard let tex = device.makeTexture(descriptor: desc) else { return nil }
        tex.replace(region: MTLRegionMake2D(0, 0, 1, 1), mipmapLevel: 0, withBytes: rgba, bytesPerRow: 4)
        return tex
    }

    private func renderHudOverlayTexture(device: MTLDevice, drawableSize: CGSize, showCaret: Bool) -> MTLTexture? {
        let w = max(Int(drawableSize.width), 1)
        let h = max(Int(drawableSize.height), 1)
        let scale = view.bounds.width > 0 ? CGFloat(w) / view.bounds.width : 3.0
        var pixels = [UInt8](repeating: 0, count: w * h * 4)

        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
              let ctx = CGContext(
                  data: &pixels, width: w, height: h, bitsPerComponent: 8,
                  bytesPerRow: w * 4, space: space,
                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
              )
        else { return nil }

        ctx.clear(CGRect(x: 0, y: 0, width: w, height: h))
        // Flip into UIKit top-left point coordinates scaled by drawable DPR!
        ctx.translateBy(x: 0, y: CGFloat(h))
        ctx.scaleBy(x: scale, y: -scale)
        ctx.setShouldAntialias(true)
        ctx.setAllowsAntialiasing(true)
        ctx.setShouldSmoothFonts(false)
        ctx.setAllowsFontSubpixelQuantization(false)

        let inkPrimary = UIColor(red: 0.96, green: 0.96, blue: 0.97, alpha: 1).cgColor
        let inkMuted = UIColor(red: 0.463, green: 0.463, blue: 0.494, alpha: 1).cgColor
        let accentBlue = UIColor(red: 0.420, green: 0.765, blue: 0.847, alpha: 1).cgColor
        let alertRed = UIColor(red: 0.94, green: 0.39, blue: 0.35, alpha: 1).cgColor

        func drawText(_ text: String, font: CTFont, color: CGColor, in rect: CGRect, align: String = "center", paddingX: CGFloat = 0, truncation: CTLineTruncationType? = nil) {
            ctx.saveGState()
            ctx.clip(to: rect)
            ctx.textMatrix = CGAffineTransform(scaleX: 1, y: -1)
            let attrs: [NSAttributedString.Key: Any] = [
                NSAttributedString.Key(kCTFontAttributeName as String): font,
                NSAttributedString.Key(kCTForegroundColorAttributeName as String): color
            ]
            let rawLine = CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: attrs))
            let maxW = max(rect.width - paddingX * 2, 1)
            let line: CTLine
            if let truncation {
                let rawW = CGFloat(CTLineGetTypographicBounds(rawLine, nil, nil, nil))
                if rawW > maxW {
                    let token = CTLineCreateWithAttributedString(NSAttributedString(string: "…", attributes: attrs))
                    line = CTLineCreateTruncatedLine(rawLine, Double(maxW), truncation, token) ?? rawLine
                } else {
                    line = rawLine
                }
            } else {
                line = rawLine
            }
            var asc: CGFloat = 0, desc: CGFloat = 0, lead: CGFloat = 0
            let tw = CGFloat(CTLineGetTypographicBounds(line, &asc, &desc, &lead))
            let x: CGFloat
            if align == "left" {
                x = rect.minX + paddingX
            } else if align == "right" {
                x = rect.maxX - tw - paddingX
            } else {
                x = rect.midX - tw * 0.5
            }
            let y = rect.midY + (asc - desc) * 0.5
            ctx.textPosition = CGPoint(x: x, y: y)
            CTLineDraw(line, ctx)
            ctx.restoreGState()
        }

        let sansTitle = Self.makeBundledFont(resource: "PsionicSans-Variable", fallback: "HelveticaNeue-Medium", size: 28, weight: 560)
        let sansBtn = Self.makeBundledFont(resource: "PsionicSans-Variable", fallback: "HelveticaNeue-Medium", size: 17, weight: 560)
        let sansSmall = Self.makeBundledFont(resource: "PsionicSans-Variable", fallback: "HelveticaNeue", size: 14, weight: 460)
        let sansSub = Self.makeBundledFont(resource: "PsionicSans-Variable", fallback: "HelveticaNeue", size: 13, weight: 420)
        let monoCmd = Self.makeBundledFont(resource: "PsionicMono-Variable", fallback: "Menlo-Regular", size: 16, weight: 460)
        let monoCode = Self.makeBundledFont(resource: "PsionicMono-Variable", fallback: "Menlo-Regular", size: 28, weight: 600)

        let cmdR = cmdStripHitRect(pad: 0)
        let scanR = scanQrHitRect(pad: 0)

        switch mode {
        case .home:
            // Top "Pair" heading aligned with command strip column
            let titleR = CGRect(x: cmdR.minX, y: cmdR.minY - 58, width: 160, height: 36)
            drawText("Pair", font: sansTitle, color: inkPrimary, in: titleR, align: "left")

            if isModal {
                drawText("Cancel", font: sansSmall, color: inkMuted, in: modalCancelPillRect(), align: "right", paddingX: 6)
            }

            // "$ psi pair" in Psionic Mono
            let dollarR = CGRect(x: cmdR.minX + 18, y: cmdR.minY, width: 16, height: cmdR.height)
            drawText("$", font: monoCmd, color: inkMuted, in: dollarR, align: "left")
            let cmdTextR = CGRect(x: cmdR.minX + 36, y: cmdR.minY, width: cmdR.width - 80, height: cmdR.height)
            drawText(Self.pairCommandText, font: monoCmd, color: accentBlue, in: cmdTextR, align: "left")

            // "Scan QR" primary CTA
            drawText("Scan QR", font: sansBtn, color: inkPrimary, in: scanR)

            // "Paste pair link" input + blinking caret
            let inpR = inputBoxHitRect(pad: 0)
            let clipped = inpR.insetBy(dx: 12, dy: 0)
            ctx.saveGState()
            ctx.clip(to: clipped)
            if inputText.isEmpty {
                drawText("Paste pair link", font: sansSmall, color: inkMuted, in: clipped, align: "left")
            } else {
                let shown = inputText.count > 26 ? "…" + String(inputText.suffix(25)) : inputText
                drawText(shown, font: sansSmall, color: inkPrimary, in: clipped, align: "left")
            }
            ctx.restoreGState()

            if showCaret {
                let caretX = inputText.isEmpty ? clipped.minX : min(clipped.maxX - 2, clipped.minX + CGFloat(min(inputText.count, 26)) * 7.6)
                ctx.setFillColor(accentBlue)
                ctx.fill(CGRect(x: caretX, y: inpR.midY - 9, width: 1.8, height: 18))
            }

            // "Connect" button
            drawText("Connect", font: sansSmall, color: inkPrimary, in: connectHitRect(pad: 0))

            // "Scan network" button
            drawText(isBusy ? "Scanning..." : "Scan network", font: sansSmall, color: inkPrimary, in: lanHitRect(pad: 0))

            if let msg = statusMessage {
                let msgR = CGRect(x: cmdR.minX, y: lanHitRect(pad: 0).maxY + 14, width: cmdR.width, height: 24)
                ctx.saveGState()
                ctx.clip(to: msgR.insetBy(dx: -4, dy: -2))
                let clippedMsg = msg.count > 40 ? String(msg.prefix(39)) + "…" : msg
                drawText(clippedMsg, font: sansSub, color: statusIsError ? alertRed : accentBlue, in: msgR, align: "center")
                ctx.restoreGState()
            }

        case .scanner:
            let hasCam: Bool
            cameraLock.lock()
            hasCam = (latestCameraTexture != nil)
            cameraLock.unlock()
            if !hasCam {
                #if targetEnvironment(simulator)
                let mid = CGRect(x: 0, y: view.bounds.midY - 84, width: view.bounds.width, height: 32)
                drawText("Camera unavailable", font: sansBtn, color: inkPrimary, in: mid)
                let sub = CGRect(x: 0, y: view.bounds.midY - 50, width: view.bounds.width, height: 22)
                drawText("Use a physical iPhone to scan QR", font: sansSub, color: accentBlue, in: sub)
                #else
                let authStatus = AVCaptureDevice.authorizationStatus(for: .video)
                if authStatus == .denied || authStatus == .restricted {
                    let mid = CGRect(x: 0, y: view.bounds.midY - 84, width: view.bounds.width, height: 32)
                    drawText("Camera access denied", font: sansBtn, color: inkPrimary, in: mid)
                    let sub = CGRect(x: 0, y: view.bounds.midY - 50, width: view.bounds.width, height: 22)
                    drawText("Enable camera in Settings", font: sansSub, color: accentBlue, in: sub)
                }
                #endif
            }
            drawText("Cancel", font: sansSmall, color: inkPrimary, in: cancelHitRect(pad: 0))

        case .confirm:
            let s = currentButtonScale()
            let cardR = projectedRect(worldY: 0.24, halfW: (Self.panelHalfW + 0.075) * s, halfH: (0.62 + 0.075) * s, frontZ: (0.050 + 0.075) * s, pad: 0)
            if isEnteringPairingCode {
                let shortName = pendingLanName.replacingOccurrences(of: ".local", with: "")
                drawText("Enter pairing code", font: sansSmall, color: inkMuted, in: CGRect(x: cardR.minX, y: cardR.minY + 20, width: cardR.width, height: 20))
                drawText(shortName, font: sansSmall, color: inkPrimary, in: CGRect(x: cardR.minX + 16, y: cardR.minY + 46, width: cardR.width - 32, height: 24), truncation: .middle)

                // Recessed code entry box matching hiddenInputField frame 1:1
                let boxR = codeEntryBoxRect()
                let boxPath = CGPath(roundedRect: boxR, cornerWidth: 10, cornerHeight: 10, transform: nil)
                ctx.saveGState()
                ctx.addPath(boxPath)
                ctx.setFillColor(UIColor(red: 0.020, green: 0.039, blue: 0.078, alpha: 0.94).cgColor)
                ctx.fillPath()
                ctx.addPath(boxPath)
                ctx.setStrokeColor(isInputFocused ? accentBlue : UIColor(red: 0.220, green: 0.741, blue: 0.973, alpha: 0.45).cgColor)
                ctx.setLineWidth(isInputFocused ? 1.8 : 1.1)
                ctx.strokePath()
                ctx.restoreGState()

                if pairCodeText.isEmpty {
                    drawText("Code", font: monoCmd, color: inkMuted, in: boxR)
                } else {
                    drawText(pairCodeText.uppercased(), font: monoCode, color: accentBlue, in: boxR, truncation: .end)
                }
                if showCaret {
                    let caretX = pairCodeText.isEmpty ? boxR.midX - 24 : min(boxR.maxX - 12, boxR.midX + CGFloat(pairCodeText.count) * 8.6 + 2)
                    ctx.setFillColor(accentBlue)
                    ctx.fill(CGRect(x: caretX, y: boxR.midY - 12, width: 2.0, height: 24))
                }
            } else {
                let rawName = (pendingPreview?["sanitizedName"] as? String) ?? (pendingPreview?["name"] as? String) ?? "Mac"
                let displayName = rawName.replacingOccurrences(of: ".local", with: "")
                let code = (pendingPreview?["confirmationCode"] as? String) ?? ""

                drawText("Confirm Mac", font: sansSmall, color: inkMuted, in: CGRect(x: cardR.minX + 16, y: cardR.minY + 16, width: cardR.width - 32, height: 20))
                let hostFont = Self.makeBundledFont(resource: "PsionicSans-Variable", fallback: "HelveticaNeue-Medium", size: 13.5, weight: 540)
                drawText(displayName, font: hostFont, color: inkPrimary, in: CGRect(x: cardR.minX + 12, y: cardR.minY + 40, width: cardR.width - 24, height: 24), truncation: .middle)

                // Subtle UNN hairline divider
                ctx.saveGState()
                ctx.setStrokeColor(UIColor(red: 0.220, green: 0.741, blue: 0.973, alpha: 0.22).cgColor)
                ctx.setLineWidth(1.0)
                ctx.move(to: CGPoint(x: cardR.minX + 20, y: cardR.minY + 72))
                ctx.addLine(to: CGPoint(x: cardR.maxX - 20, y: cardR.minY + 72))
                ctx.strokePath()
                ctx.restoreGState()

                if !code.isEmpty {
                    drawText("Verify code", font: sansSub, color: inkMuted, in: CGRect(x: cardR.minX + 16, y: cardR.minY + 82, width: cardR.width - 32, height: 18))
                    let codeBox = CGRect(x: cardR.minX + 20, y: cardR.minY + 106, width: cardR.width - 40, height: 46)
                    let codePath = CGPath(roundedRect: codeBox, cornerWidth: 10, cornerHeight: 10, transform: nil)
                    ctx.saveGState()
                    ctx.addPath(codePath)
                    ctx.setFillColor(UIColor(red: 0.020, green: 0.039, blue: 0.078, alpha: 0.94).cgColor)
                    ctx.fillPath()
                    ctx.addPath(codePath)
                    ctx.setStrokeColor(UIColor(red: 0.220, green: 0.741, blue: 0.973, alpha: 0.36).cgColor)
                    ctx.setLineWidth(1.0)
                    ctx.strokePath()
                    ctx.restoreGState()
                    drawText(code, font: monoCode, color: accentBlue, in: codeBox, truncation: .end)
                }
            }
            if let msg = statusMessage {
                drawText(msg, font: sansSub, color: statusIsError ? alertRed : accentBlue, in: CGRect(x: cardR.minX + 14, y: cardR.maxY - 32, width: cardR.width - 28, height: 22), truncation: .end)
            }
            drawText(isBusy ? "Pairing..." : "Pair", font: sansBtn, color: inkPrimary, in: scanR)
            drawText("Cancel", font: sansSmall, color: inkPrimary, in: cancelHitRect(pad: 0))

        case .lanResults:
            let cardR = lanCardRect()
            drawText("Local Macs", font: sansBtn, color: inkPrimary, in: CGRect(x: cardR.minX + 18, y: cardR.minY + 16, width: cardR.width - 36, height: 26), align: "left")
            if discoveredHosts.isEmpty {
                drawText(statusMessage ?? (isBusy ? "Scanning..." : "No Macs found"), font: sansSub, color: inkMuted, in: CGRect(x: cardR.minX + 16, y: cardR.midY - 12, width: cardR.width - 32, height: 24))
            } else {
                for i in 0..<min(discoveredHosts.count, 4) {
                    let row = lanRowRect(index: i)
                    let host = discoveredHosts[i]
                    ctx.setStrokeColor(UIColor(white: 1, alpha: 0.08).cgColor)
                    ctx.setLineWidth(1)
                    ctx.stroke(CGRect(x: row.minX, y: row.maxY, width: row.width, height: 0.5))
                    drawText(host.hostName, font: sansSmall, color: inkPrimary, in: CGRect(x: row.minX + 8, y: row.minY + 6, width: row.width - 16, height: 20), align: "left", truncation: .middle)
                    drawText("\(host.host):\(host.port)", font: sansSub, color: accentBlue, in: CGRect(x: row.minX + 8, y: row.minY + 26, width: row.width - 16, height: 18), align: "left", truncation: .end)
                }
            }
            drawText(isBusy ? "Scanning..." : "Scan again", font: sansSmall, color: inkPrimary, in: lanHitRect(pad: 0))
            drawText("Back", font: sansSmall, color: inkPrimary, in: cancelHitRect(pad: 0))
        }

        let desc = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba8Unorm, width: w, height: h, mipmapped: false)
        desc.usage = .shaderRead
        guard let tex = device.makeTexture(descriptor: desc) else { return nil }
        tex.label = "PureGpuHudOverlay"
        tex.replace(region: MTLRegionMake2D(0, 0, w, h), mipmapLevel: 0, withBytes: pixels, bytesPerRow: w * 4)
        return tex
    }

    // MARK: - Lifecycle

    @objc private func handleWillResignActive() {
        isAppActive = false
        stopCameraSession()
        metalView?.isPaused = true
    }

    @objc private func handleDidBecomeActive() {
        isAppActive = true
        if mode == .scanner { startCameraSessionIfAuthorized() }
        metalView?.isPaused = false
    }
}
