import AVFoundation
import CoreText
import CoreVideo
import Foundation
import Metal
import MetalKit
import UIKit

/// Single-Source Coax 3D Slab Pure-GPU Pair HUD (`#15079`, `SPEC.md` §2.4 & §3.2).
///
/// Driven by `#authority` Coax `pair_scene.coax` (`cui3d_bridge_pair_*`) and `CoalesceSceneHost`:
/// - `0` `WKWebView` / `0` `com.apple.WebKit.WebContent` processes on cold-boot unpaired launch.
/// - Stationary, flat-facing 3D sculpted HUD (`ro = (0, 0, 5.45)`, `ta = (0, 0, 0)`, `focal = 1.92`,
///   zero idle rotation/wobble/bobbing, `10 pt` press pad & `36 pt` release margin).
/// - CoreText tiled glyph atlas (`PsionicSans-Variable.ttf` `wght=550`, `PsionicMono-Variable.ttf`
///   `wght=450` + OS CJK/emoji cascade) rendered via instanced `coalesceGlyphQuadPipeline` with
///   `TextRun.shifted` pixel-snapped offsets (`0` warm-frame heap allocations).
/// - Surgical 1:1 `UITextField` `InputAirlock` & `UIAccessibilityElement[]` `A11yAirlock`.
/// - `0`-watt `MTKView.isPaused` static-frame suspension + `<= 150 ms` `willResignActive` Metal drain.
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
        var dpr: Float = 1
        var safeAreaTopPt: Float = 0
        var safeAreaRightPt: Float = 0
    }

    private static let pairCommandText = "psi pair"
    private static let maxSlabInstances = 24
    private static let maxSlabGlyphs = 64
    private static let maxSlabA11y = 24
    private static let maxSlabLabelBytes = 1024

    let isModal: Bool
    let serverLink: ServerLinkManager

    var onPairCompleted: (([String: Any]?) -> Void)?
    var onCancelModal: (() -> Void)?

    private(set) var sceneHost: CoalesceSceneHost?
    private(set) var metalView: MTKView?
    private var device: MTLDevice?
    private var commandQueue: MTLCommandQueue?
    private var pipelineState: MTLRenderPipelineState?
    private var emptyOverlayTexture: MTLTexture?
    private var placeholderCameraTexture: MTLTexture?

    // Retained zero-allocation Coax PairSceneState + Slab buffers
    var pairState: cui3d_pair_state_t
    private(set) var slabHeader = cui3d_slab_header_t()
    private var slabInstances = [cui3d_instance_t](
        repeating: cui3d_instance_t(
            rect: cui3d_v4_t(x: 0, y: 0, z: 0, w: 0),
            clip_rect: cui3d_v4_t(x: 0, y: 0, z: 0, w: 0),
            fill_color: cui3d_v4_t(x: 0, y: 0, z: 0, w: 0),
            accent_color: cui3d_v4_t(x: 0, y: 0, z: 0, w: 0),
            params: cui3d_v4_t(x: 0, y: 0, z: 0, w: 0),
            extra: cui3d_v4_t(x: 0, y: 0, z: 0, w: 0)
        ),
        count: PureGpuPairViewController.maxSlabInstances
    )
    private var slabGlyphs = [cui3d_glyph_quad_t](
        repeating: cui3d_glyph_quad_t(
            dst_rect: cui3d_v4_t(x: 0, y: 0, z: 0, w: 0),
            uv_rect: cui3d_v4_t(x: 0, y: 0, z: 0, w: 0),
            color: cui3d_v4_t(x: 0, y: 0, z: 0, w: 0),
            clip_rect: cui3d_v4_t(x: 0, y: 0, z: 0, w: 0)
        ),
        count: PureGpuPairViewController.maxSlabGlyphs
    )
    private var slabA11y = [cui3d_a11y_node_rect_t](
        repeating: cui3d_a11y_node_rect_t(
            x_pt: 0, y_pt: 0, w_pt: 0, h_pt: 0,
            role: 0, flags: 0, label_offset: 0, label_len: 0, node_id: 0, pad0: 0
        ),
        count: PureGpuPairViewController.maxSlabA11y
    )
    private var slabLabels = [UInt8](repeating: 0, count: PureGpuPairViewController.maxSlabLabelBytes)
    private var slabLabelBytesUsed: UInt32 = 0
    private var activeGlyphCount: Int = 0

    // Native transparent UITextField overlaid 1:1 via Coax InputAirlockRect
    let hiddenInputField = UITextField()
    private(set) var inputText: String = ""
    private var markedImeText: String = ""
    private var isInputFocused: Bool = false

    // Zero-copy live camera via CVMetalTextureCache
    private var textureCache: CVMetalTextureCache?
    private var latestCameraTexture: MTLTexture?
    private var latestCameraCVTexture: CVMetalTexture?
    private var latestCameraAspect: Float = 1.0
    private let cameraLock = NSLock()
    private let cameraQueue = DispatchQueue(label: "com.openagents.psionic.puregpu.camera", qos: .userInteractive)
    private var captureSession: AVCaptureSession?
    private var didEmitScannedUrl = false

    var statusMessage: String?
    var statusIsError: Bool = false
    var isBusy: Bool = false
    var pendingPreview: [String: Any]?
    var pendingRawInput: String = ""
    var isEnteringPairingCode: Bool = false
    var pendingLanUrl: String = ""
    var pendingLanName: String = ""
    var pairCodeText: String = ""
    var discoveredHosts: [DiscoveredLanHostRecord] = []
    var discoveredTailnetUrlsById: [String: [String]] = [:]
    var didAutoTryTailnet = false

    private struct A11yCacheKey: Equatable {
        let mode: UInt32
        let vwTenths: Int
        let vhTenths: Int
        let topTenths: Int
        let lanCount: Int
        let lanHost0: String?
        let lanHost1: String?
        let lanHost2: String?
        let lanHost3: String?
        let statusMessage: String?
        let confirmHostName: String?
        let inputHidden: Bool
        let enteringCode: Bool
    }
    private var lastA11yKey: A11yCacheKey?

    private let startTime: CFTimeInterval = CACurrentMediaTime()
    private var lastFrameTime: CFTimeInterval = CACurrentMediaTime()
    var isAppActive = true
    var reducedMotion = false
    var staticFrameAllowance: Int = 2
    private var didAutoOpenLab = false
    private var didAutoOpenVoiceLab = false
    private var pressVoice: Float = 0
    private var pressVoiceV: Float = 0
    private var pressVoiceT: Float = 0
    private var voiceHitDown: Bool = false
    var activeWaveStart: CFTimeInterval?
    var isTransitioningOut = false
    var exitStartTime: CFTimeInterval?

    init(isModal: Bool = false, serverLink: ServerLinkManager? = nil) {
        self.isModal = isModal
        self.serverLink = serverLink ?? ServerLinkManager()
        let rm: UInt32 = UIAccessibility.isReduceMotionEnabled ? 1 : 0
        self.pairState = cui3d_bridge_pair_init(isModal ? 1 : 0, rm)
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
        pairState.reduced_motion = reducedMotion ? 1 : 0

        let dev = MTLCreateSystemDefaultDevice()
        self.device = dev
        self.commandQueue = dev?.makeCommandQueue()
        self.sceneHost = CoalesceSceneHost(device: dev)

        if let dev {
            CVMetalTextureCacheCreate(kCFAllocatorDefault, nil, dev, nil, &textureCache)
            self.emptyOverlayTexture = Self.makeSolidTexture(device: dev, rgba: [0, 0, 0, 0])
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

        // Native 1:1 UITextField InputAirlock preserving full iOS CJK marked-text IME,
        // paste menu, selection loupe, AutoFill, dictation, and keyboard return!
        hiddenInputField.delegate = self
        hiddenInputField.backgroundColor = .clear
        hiddenInputField.textColor = .clear
        hiddenInputField.font = UIFont.systemFont(ofSize: 14, weight: .regular)
        hiddenInputField.leftView = UIView(frame: CGRect(x: 0, y: 0, width: 12, height: 1))
        hiddenInputField.leftViewMode = .always
        hiddenInputField.rightView = UIView(frame: CGRect(x: 0, y: 0, width: 12, height: 1))
        hiddenInputField.rightViewMode = .always
        hiddenInputField.tintColor = UIColor(red: 0.420, green: 0.765, blue: 0.847, alpha: 0.9)
        hiddenInputField.autocapitalizationType = .none
        hiddenInputField.autocorrectionType = .no
        hiddenInputField.spellCheckingType = .no
        hiddenInputField.keyboardType = .URL
        hiddenInputField.returnKeyType = .go
        hiddenInputField.accessibilityLabel = "Paste pair link"
        hiddenInputField.accessibilityIdentifier = "coalesce-pair-input-airlock"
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

        #if targetEnvironment(simulator)
        unsetenv("PSIONIC_CLEAR_KEYCHAIN_ON_BOOT")
        if let mockLanJson = ProcessInfo.processInfo.environment["PSIONIC_SIM_MOCK_LAN_JSON"],
           let data = mockLanJson.data(using: .utf8),
           let arr = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]]
        {
            let parsed = arr.compactMap { item -> DiscoveredLanHostRecord? in
                guard let sid = item["serverId"] as? String,
                      let name = item["hostName"] as? String,
                      let host = item["host"] as? String,
                      let port = item["port"] as? Int,
                      let url = item["url"] as? String
                else { return nil }
                return DiscoveredLanHostRecord(
                    serverId: sid,
                    hostName: name,
                    version: (item["version"] as? String) ?? "0.7.0",
                    host: host,
                    port: port,
                    url: url
                )
            }
            serverLink.lanDiscoveryOverride = { _ in parsed }
        }
        if let envMode = ProcessInfo.processInfo.environment["PSIONIC_PURE_GPU_DEBUG_MODE"] {
            if envMode == "scanner" {
                pairState.mode = CUI3D_PAIR_MODE_SCANNER
            } else if envMode == "code" {
                isEnteringPairingCode = true
                pendingLanUrl = "http://192.168.1.235:57287"
                pendingLanName = "Christophers-MacBook-Pro-4.local"
                pairCodeText = ""
                pairState.mode = CUI3D_PAIR_MODE_CONFIRM
            } else if envMode == "confirm" {
                isEnteringPairingCode = false
                pendingPreview = [
                    "sanitizedName": "Christophers-MacBook-Pro-4.local",
                    "confirmationCode": "ZBNE3L"
                ]
                pairState.mode = CUI3D_PAIR_MODE_CONFIRM
            } else if envMode == "lan" {
                discoveredHosts = []
                statusMessage = "No Macs found on local network"
                statusIsError = false
                pairState.mode = CUI3D_PAIR_MODE_LAN_RESULTS
            }
        }
        #endif

        stepCoaxSlabAndSyncAirlocks(dt: 1.0 / 120.0)
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        stepCoaxSlabAndSyncAirlocks(dt: 1.0 / 120.0)
        wakeRenderLoop()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        wakeRenderLoop()
        #if targetEnvironment(simulator)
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
                || ProcessInfo.processInfo.environment["PSIONIC_SIM_MOCK_LAN_JSON"] != nil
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

    // MARK: - Coax 3D Slab Step, Glyph Quad Packing & Airlock Sync

    private func viewportMetrics() -> (vw: Float, vh: Float, dpr: Float, insets: UIEdgeInsets) {
        let vw = Float(max(view.bounds.width, 320))
        let vh = Float(max(view.bounds.height, 480))
        let dpr = Float(max(view.window?.screen.scale ?? UIScreen.main.scale, 1.0))
        return (vw, vh, dpr, view.safeAreaInsets)
    }

    private func voicePlaygroundButtonRect(vw: Float, vh: Float, insets: UIEdgeInsets) -> CGRect {
        let botIn = CGFloat(max(Float(insets.bottom), 16))
        let rightIn = insets.right
        let labMinX = CGFloat(vw) - rightIn - 68
        let labMinY = CGFloat(vh) - botIn - 62
        return CGRect(x: labMinX - 60, y: labMinY, width: 48, height: 48)
    }

    private func confirmCodeEntryBoxRect() -> CGRect {
        guard slabHeader.instance_count > 0 else { return .zero }
        let r = slabInstances[0].rect
        let cardR = CGRect(x: CGFloat(r.x), y: CGFloat(r.y), width: CGFloat(r.z), height: CGFloat(r.w))
        return CGRect(x: cardR.minX + 20, y: cardR.minY + 86, width: max(cardR.width - 40, 80), height: 46)
    }

    @discardableResult
    func stepCoaxSlabAndSyncAirlocks(dt: Float) -> Bool {
        let m = viewportMetrics()
        pairState.lan_count = UInt32(min(discoveredHosts.count, 4))
        cameraLock.lock()
        pairState.has_camera_frame = latestCameraTexture != nil ? 1 : 0
        cameraLock.unlock()

        let voiceSpr = cui3d_bridge_spring_step(pressVoice, pressVoiceV, pressVoiceT, 260.0, 20.0, dt)
        pressVoice = max(min(voiceSpr.pos, 1.2), -0.1)
        pressVoiceV = voiceSpr.vel

        let ok = slabInstances.withUnsafeMutableBufferPointer { instPtr in
            slabGlyphs.withUnsafeMutableBufferPointer { glyphPtr in
                slabA11y.withUnsafeMutableBufferPointer { a11yPtr in
                    slabLabels.withUnsafeMutableBufferPointer { lblPtr in
                        cui3d_bridge_pair_step_slab(
                            &pairState,
                            m.vw, m.vh, m.dpr,
                            Float(m.insets.top), Float(m.insets.right), Float(m.insets.bottom), Float(m.insets.left),
                            2, // GPU_THEME_PSIONIC
                            dt,
                            &slabHeader,
                            instPtr.baseAddress, instPtr.count,
                            glyphPtr.baseAddress, glyphPtr.count,
                            a11yPtr.baseAddress, a11yPtr.count,
                            lblPtr.baseAddress, lblPtr.count,
                            &slabLabelBytesUsed
                        )
                    }
                }
            }
        }

        packCoreTextGlyphQuads(vw: CGFloat(m.vw), vh: CGFloat(m.vh), dpr: CGFloat(m.dpr))
        if pairState.mode == CUI3D_PAIR_MODE_CONFIRM && isEnteringPairingCode {
            hiddenInputField.frame = confirmCodeEntryBoxRect()
            hiddenInputField.isHidden = false
            hiddenInputField.keyboardType = .asciiCapable
            hiddenInputField.autocapitalizationType = .allCharacters
            hiddenInputField.accessibilityLabel = "Pairing code"
        } else {
            hiddenInputField.keyboardType = .URL
            hiddenInputField.autocapitalizationType = .none
            hiddenInputField.accessibilityLabel = "Paste pair link"
            CoalesceSceneHost.syncInputAirlock(textField: hiddenInputField, header: slabHeader)
        }
        rebuildAccessibilityTree(vw: CGFloat(m.vw), vh: CGFloat(m.vh), insets: m.insets)
        return ok
    }

    private func packCoreTextGlyphQuads(vw: CGFloat, vh: CGFloat, dpr: CGFloat) {
        guard let atlas = sceneHost?.glyphAtlas else {
            activeGlyphCount = 0
            return
        }
        let dprF = Float(dpr)
        let fullClip = CGRect(x: 0, y: 0, width: vw, height: vh)
        let inkPrimary = SIMD4<Float>(0.961, 0.961, 0.969, 1.0)
        let inkMuted = SIMD4<Float>(0.463, 0.463, 0.494, 1.0)
        let accentIce = SIMD4<Float>(0.420, 0.765, 0.847, 1.0)
        let alertRed = SIMD4<Float>(0.941, 0.392, 0.345, 1.0)

        var qCount = 0
        func emitText(
            _ str: String,
            isMono: Bool,
            sizePt: CGFloat,
            weight: Int = -1,
            in box: CGRect,
            align: String = "center",
            padX: CGFloat = 0,
            shiftY: CGFloat = 0,
            color: SIMD4<Float>,
            clip: CGRect = fullClip
        ) {
            guard qCount < PureGpuPairViewController.maxSlabGlyphs,
                  let tile = atlas.lookupOrPackRun(text: str, isMono: isMono, sizePt: sizePt, weight: weight, dpr: dpr)
            else { return }
            let ox: CGFloat
            if align == "left" {
                ox = box.minX + padX
            } else if align == "right" {
                ox = box.maxX - tile.sizePt.width - padX
            } else {
                ox = box.midX - tile.sizePt.width * 0.5
            }
            let oy = box.midY - tile.sizePt.height * 0.5
            slabGlyphs[qCount] = atlas.makeShiftedGlyphQuad(
                tile: tile,
                originPt: CGPoint(x: ox, y: oy),
                shiftPt: CGPoint(x: 0, y: shiftY),
                dpr: dprF,
                color: color,
                clipRectPt: clip
            )
            qCount += 1
        }

        let instCount = Int(slabHeader.instance_count)
        func rectOfInstance(_ idx: Int) -> CGRect {
            guard idx >= 0, idx < instCount else { return .zero }
            let r = slabInstances[idx].rect
            return CGRect(x: CGFloat(r.x), y: CGFloat(r.y), width: CGFloat(r.z), height: CGFloat(r.w))
        }

        let baseIdx = (pairState.is_modal != 0 && pairState.mode == CUI3D_PAIR_MODE_HOME) ? 1 : 0

        switch pairState.mode {
        case CUI3D_PAIR_MODE_HOME:
            let cmdR = rectOfInstance(baseIdx + 0)
            let scanR = rectOfInstance(baseIdx + 1)
            let inpR = rectOfInstance(baseIdx + 2)
            let connR = rectOfInstance(baseIdx + 3)
            let lanR = rectOfInstance(baseIdx + 4)

            if pairState.is_modal != 0 {
                let modalR = rectOfInstance(0)
                emitText("Cancel", isMono: false, sizePt: 14, weight: 460, in: modalR, align: "right", padX: 6, color: inkMuted)
            }
            let brandR = CGRect(x: cmdR.minX, y: max(view.safeAreaInsets.top + 8, cmdR.minY - 82), width: 200, height: 22)
            emitText("Psionic Code", isMono: false, sizePt: 13, weight: 500, in: brandR, align: "left", color: inkMuted)

            let titleR = CGRect(x: cmdR.minX, y: cmdR.minY - 54, width: 160, height: 36)
            emitText("Pair", isMono: false, sizePt: 28, weight: 560, in: titleR, align: "left", color: inkPrimary)

            let cmdLift = CGFloat(pairState.press_cmd.pos * 1.4)
            emitText("$", isMono: true, sizePt: 16, weight: 450, in: cmdR, align: "left", padX: 18, shiftY: cmdLift, color: inkMuted)
            emitText(Self.pairCommandText, isMono: true, sizePt: 16, weight: 450, in: cmdR, align: "left", padX: 36, shiftY: cmdLift, color: accentIce)

            let scanLift = CGFloat(pairState.press_scan.pos * 1.6)
            emitText("Scan QR", isMono: false, sizePt: 17, weight: 560, in: scanR, shiftY: scanLift, color: inkPrimary)

            let inpClip = inpR.insetBy(dx: 12, dy: 2)
            let activeText = hiddenInputField.text ?? inputText
            if activeText.isEmpty {
                emitText("Paste pair link", isMono: false, sizePt: 14, weight: 460, in: inpClip, align: "left", color: inkMuted, clip: inpClip)
            } else {
                let displayStr = activeText.count > 26 ? "…" + String(activeText.suffix(25)) : activeText
                emitText(displayStr, isMono: false, sizePt: 14, weight: 460, in: inpClip, align: "left", color: inkPrimary, clip: inpClip)
            }

            let connLift = CGFloat(pairState.press_conn.pos * 1.4)
            emitText("Connect", isMono: false, sizePt: 14, weight: 520, in: connR, shiftY: connLift, color: inkPrimary)

            let lanLift = CGFloat(pairState.press_lan.pos * 1.4)
            emitText(isBusy ? "Scanning..." : "Scan network", isMono: false, sizePt: 14, weight: 500, in: lanR, shiftY: lanLift, color: inkPrimary)

            if let msg = statusMessage {
                let msgR = CGRect(x: cmdR.minX, y: lanR.maxY + 14, width: cmdR.width, height: 24)
                emitText(msg, isMono: false, sizePt: 13, weight: 440, in: msgR, color: statusIsError ? alertRed : accentIce)
            }

        case CUI3D_PAIR_MODE_SCANNER:
            let qrR = rectOfInstance(0)
            let cancelR = rectOfInstance(1)
            if pairState.has_camera_frame == 0 {
                let mid = CGRect(x: qrR.minX, y: qrR.midY - 22, width: qrR.width, height: 26)
                emitText("Camera unavailable", isMono: false, sizePt: 16, weight: 550, in: mid, color: inkPrimary)
                let sub = CGRect(x: qrR.minX, y: qrR.midY + 8, width: qrR.width, height: 20)
                emitText("Paste pair link on Home", isMono: false, sizePt: 13, weight: 440, in: sub, color: accentIce)
            }
            emitText("Cancel", isMono: false, sizePt: 14, weight: 500, in: cancelR, color: inkPrimary)

        case CUI3D_PAIR_MODE_CONFIRM:
            let cardR = rectOfInstance(0)
            let pairR = rectOfInstance(1)
            let cancelR = rectOfInstance(2)
            if isEnteringPairingCode {
                let shortName = pendingLanName.replacingOccurrences(of: ".local", with: "")
                let shownHost = shortName.count > 22 ? String(shortName.prefix(21)) + "…" : shortName
                emitText("Enter pairing code", isMono: false, sizePt: 14, weight: 460, in: CGRect(x: cardR.minX, y: cardR.minY + 20, width: cardR.width, height: 20), color: inkMuted)
                emitText(shownHost, isMono: false, sizePt: 15, weight: 520, in: CGRect(x: cardR.minX + 16, y: cardR.minY + 46, width: cardR.width - 32, height: 24), color: inkPrimary)
                let boxR = confirmCodeEntryBoxRect()
                if pairCodeText.isEmpty {
                    emitText("Code", isMono: true, sizePt: 16, weight: 460, in: boxR, color: inkMuted)
                } else {
                    emitText(pairCodeText.uppercased(), isMono: true, sizePt: 26, weight: 600, in: boxR, color: accentIce)
                }
            } else {
                let name = (pendingPreview?["sanitizedName"] as? String) ?? (pendingPreview?["name"] as? String) ?? "Mac"
                let code = (pendingPreview?["confirmationCode"] as? String) ?? ""
                emitText("Confirm Mac", isMono: false, sizePt: 14, weight: 460, in: CGRect(x: cardR.minX, y: cardR.minY + 26, width: cardR.width, height: 20), color: inkMuted)
                emitText(name, isMono: false, sizePt: 26, weight: 560, in: CGRect(x: cardR.minX + 16, y: cardR.minY + 54, width: cardR.width - 32, height: 34), color: inkPrimary)
                if !code.isEmpty {
                    emitText(code, isMono: true, sizePt: 28, weight: 600, in: CGRect(x: cardR.minX + 16, y: cardR.minY + 102, width: cardR.width - 32, height: 40), color: accentIce)
                }
            }
            if let msg = statusMessage {
                let clipped = msg.count > 36 ? String(msg.prefix(35)) + "…" : msg
                emitText(clipped, isMono: false, sizePt: 13, weight: 440, in: CGRect(x: cardR.minX + 12, y: cardR.maxY - 34, width: cardR.width - 24, height: 22), color: statusIsError ? alertRed : accentIce)
            }
            emitText(isBusy ? "Pairing..." : "Pair", isMono: false, sizePt: 17, weight: 560, in: pairR, color: inkPrimary)
            emitText("Cancel", isMono: false, sizePt: 14, weight: 500, in: cancelR, color: inkPrimary)

        default:
            let cardR = rectOfInstance(0)
            emitText("Local Macs", isMono: false, sizePt: 17, weight: 550, in: CGRect(x: cardR.minX + 18, y: cardR.minY + 16, width: cardR.width - 36, height: 26), align: "left", color: inkPrimary)
            let rowCount = min(discoveredHosts.count, 4)
            if rowCount == 0 {
                emitText(statusMessage ?? (isBusy ? "Scanning..." : "No Macs found"), isMono: false, sizePt: 13, weight: 440, in: CGRect(x: cardR.minX + 16, y: cardR.midY - 12, width: cardR.width - 32, height: 24), color: inkMuted)
            } else {
                for i in 0..<rowCount {
                    let rr = rectOfInstance(1 + i)
                    let host = discoveredHosts[i]
                    emitText(host.hostName, isMono: false, sizePt: 13, weight: 520, in: CGRect(x: rr.minX + 10, y: rr.minY + 2, width: rr.width - 20, height: 15), align: "left", color: inkPrimary)
                    emitText("\(host.host):\(host.port)", isMono: true, sizePt: 11, weight: 450, in: CGRect(x: rr.minX + 10, y: rr.minY + 16, width: rr.width - 20, height: 13), align: "left", color: accentIce)
                }
            }
            let againR = rectOfInstance(1 + rowCount)
            let backR = rectOfInstance(2 + rowCount)
            emitText(isBusy ? "Scanning..." : "Scan again", isMono: false, sizePt: 14, weight: 500, in: againR, color: inkPrimary)
            emitText("Back", isMono: false, sizePt: 14, weight: 500, in: backR, color: inkPrimary)
        }

        activeGlyphCount = qCount
        slabHeader.glyph_count = UInt32(qCount)
    }

    private func rebuildAccessibilityTree(vw: CGFloat, vh: CGFloat, insets: UIEdgeInsets) {
        let confirmHostName = isEnteringPairingCode
            ? pendingLanName
            : ((pendingPreview?["sanitizedName"] as? String) ?? (pendingPreview?["name"] as? String))
        let hCount = discoveredHosts.count
        let key = A11yCacheKey(
            mode: pairState.mode,
            vwTenths: Int((vw * 10.0).rounded()),
            vhTenths: Int((vh * 10.0).rounded()),
            topTenths: Int((insets.top * 10.0).rounded()),
            lanCount: hCount,
            lanHost0: hCount > 0 ? discoveredHosts[0].hostName : nil,
            lanHost1: hCount > 1 ? discoveredHosts[1].hostName : nil,
            lanHost2: hCount > 2 ? discoveredHosts[2].hostName : nil,
            lanHost3: hCount > 3 ? discoveredHosts[3].hostName : nil,
            statusMessage: statusMessage,
            confirmHostName: confirmHostName,
            inputHidden: hiddenInputField.isHidden,
            enteringCode: isEnteringPairingCode
        )
        if lastA11yKey == key {
            return
        }
        lastA11yKey = key

        let brandRect: CGRect? = pairState.mode == CUI3D_PAIR_MODE_HOME
            ? CGRect(x: 24, y: max(insets.top + 8, 24), width: min(vw - 48, 200), height: 22)
            : nil
        slabA11y.withUnsafeBufferPointer { nodesPtr in
            slabLabels.withUnsafeBufferPointer { labelsPtr in
                var elems = CoalesceSceneHost.buildAccessibilityElements(
                    container: view,
                    header: slabHeader,
                    nodes: nodesPtr,
                    labels: labelsPtr,
                    inputField: hiddenInputField,
                    brandHeaderRect: brandRect
                )
                if pairState.mode == CUI3D_PAIR_MODE_HOME {
                    let voiceEl = UIAccessibilityElement(accessibilityContainer: view)
                    voiceEl.accessibilityLabel = "Voice test"
                    voiceEl.accessibilityIdentifier = "pair-voice-test-btn"
                    voiceEl.accessibilityTraits = .button
                    voiceEl.accessibilityFrameInContainerSpace = voicePlaygroundButtonRect(
                        vw: Float(vw), vh: Float(vh), insets: insets
                    )
                    elems.append(voiceEl)
                }
                if pairState.mode == CUI3D_PAIR_MODE_CONFIRM && isEnteringPairingCode && !elems.contains(where: { ($0 as AnyObject) === hiddenInputField }) {
                    elems.insert(hiddenInputField, at: 0)
                }
                if pairState.mode == CUI3D_PAIR_MODE_LAN_RESULTS {
                    let rowCount = min(discoveredHosts.count, 4)
                    var rowIdx = 0
                    for obj in elems {
                        if let el = obj as? UIAccessibilityElement, el.accessibilityLabel == "Discovered Mac", rowIdx < rowCount {
                            el.accessibilityLabel = discoveredHosts[rowIdx].hostName
                            rowIdx += 1
                        }
                    }
                }
                if let msg = statusMessage, !msg.isEmpty {
                    let stEl = UIAccessibilityElement(accessibilityContainer: view)
                    stEl.accessibilityLabel = msg
                    stEl.accessibilityTraits = .staticText
                    stEl.accessibilityFrameInContainerSpace = CGRect(x: 24, y: vh - 96, width: vw - 48, height: 24)
                    elems.append(stEl)
                }
                if pairState.mode == CUI3D_PAIR_MODE_CONFIRM, let hostName = confirmHostName, !hostName.isEmpty {
                    let hEl = UIAccessibilityElement(accessibilityContainer: view)
                    hEl.accessibilityLabel = hostName
                    hEl.accessibilityTraits = .staticText
                    hEl.accessibilityFrameInContainerSpace = CGRect(x: 32, y: view.bounds.midY - 90, width: vw - 64, height: 34)
                    elems.append(hEl)
                }
                view.accessibilityElements = elems
            }
        }
    }

    func wakeRenderLoop() {
        staticFrameAllowance = 3
        if isAppActive, sceneHost?.drainGate.isSubmissionOpen == true {
            metalView?.isPaused = false
            if reducedMotion {
                metalView?.draw()
            }
        }
    }

    // MARK: - Touch & Native IME Input Handling

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard !isTransitioningOut, let pt = touches.first?.location(in: view) else { return }
        let m = viewportMetrics()
        if pairState.mode == CUI3D_PAIR_MODE_HOME &&
            voicePlaygroundButtonRect(vw: m.vw, vh: m.vh, insets: m.insets).insetBy(dx: -8, dy: -8).contains(pt)
        {
            voiceHitDown = true
            pressVoiceT = 1.0
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            stepCoaxSlabAndSyncAirlocks(dt: 1.0 / 240.0)
            wakeRenderLoop()
            return
        }
        if pairState.mode == CUI3D_PAIR_MODE_CONFIRM && isEnteringPairingCode &&
            confirmCodeEntryBoxRect().insetBy(dx: -6, dy: -6).contains(pt)
        {
            hiddenInputField.becomeFirstResponder()
            stepCoaxSlabAndSyncAirlocks(dt: 1.0 / 240.0)
            wakeRenderLoop()
            return
        }
        let act = cui3d_bridge_pair_pointer_down(
            &pairState,
            m.vw, m.vh, m.dpr,
            Float(m.insets.top), Float(m.insets.right), Float(m.insets.bottom), Float(m.insets.left),
            Float(pt.x), Float(pt.y)
        )
        if act == CUI3D_PAIR_ACT_FOCUS_INPUT {
            hiddenInputField.becomeFirstResponder()
        } else if act == CUI3D_PAIR_ACT_BLUR_INPUT {
            hiddenInputField.resignFirstResponder()
        } else if pairState.active_hit != 0 {
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
        }
        stepCoaxSlabAndSyncAirlocks(dt: 1.0 / 240.0)
        wakeRenderLoop()
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard !isTransitioningOut, let pt = touches.first?.location(in: view) else { return }
        let m = viewportMetrics()
        if voiceHitDown {
            voiceHitDown = false
            pressVoiceT = 0.0
            if !isBusy && voicePlaygroundButtonRect(vw: m.vw, vh: m.vh, insets: m.insets).insetBy(dx: -24, dy: -24).contains(pt) {
                hiddenInputField.resignFirstResponder()
                openVoicePlayground()
            }
            stepCoaxSlabAndSyncAirlocks(dt: 1.0 / 240.0)
            wakeRenderLoop()
            return
        }
        let act = cui3d_bridge_pair_pointer_up(
            &pairState,
            m.vw, m.vh, m.dpr,
            Float(m.insets.top), Float(m.insets.right), Float(m.insets.bottom), Float(m.insets.left),
            Float(pt.x), Float(pt.y)
        )
        if !isBusy {
            dispatchPairAction(act)
        }
        stepCoaxSlabAndSyncAirlocks(dt: 1.0 / 240.0)
        wakeRenderLoop()
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
        voiceHitDown = false
        pressVoiceT = 0.0
        let m = viewportMetrics()
        _ = cui3d_bridge_pair_pointer_up(
            &pairState,
            m.vw, m.vh, m.dpr,
            Float(m.insets.top), Float(m.insets.right), Float(m.insets.bottom), Float(m.insets.left),
            -1000, -1000
        )
        wakeRenderLoop()
    }

    private func dispatchPairAction(_ act: UInt32) {
        switch act {
        case CUI3D_PAIR_ACT_COPY_CMD:
            fireCopyCommand()
        case CUI3D_PAIR_ACT_OPEN_SCANNER:
            hiddenInputField.resignFirstResponder()
            openQrScanner()
        case CUI3D_PAIR_ACT_SUBMIT_INPUT:
            hiddenInputField.resignFirstResponder()
            submitPairInput(raw: inputText)
        case CUI3D_PAIR_ACT_DISCOVER_LAN:
            hiddenInputField.resignFirstResponder()
            runLanDiscovery()
        case CUI3D_PAIR_ACT_CANCEL_SUBMODE:
            hiddenInputField.resignFirstResponder()
            stopCameraSession()
            isEnteringPairingCode = false
            pairCodeText = ""
            hiddenInputField.text = inputText
            statusMessage = nil
            statusIsError = false
            pendingPreview = nil
        case CUI3D_PAIR_ACT_CANCEL_MODAL:
            hiddenInputField.resignFirstResponder()
            stopCameraSession()
            onCancelModal?()
        case CUI3D_PAIR_ACT_REDEEM_PAIR:
            hiddenInputField.resignFirstResponder()
            if isEnteringPairingCode {
                redeemPairingCode()
            } else {
                redeemPendingPair()
            }
        case CUI3D_PAIR_ACT_OPEN_LAB:
            hiddenInputField.resignFirstResponder()
            openComponentLibrary()
        default:
            if act >= CUI3D_PAIR_ACT_SELECT_LAN_0 && act < CUI3D_PAIR_ACT_SELECT_LAN_0 + 4 {
                let idx = Int(act - CUI3D_PAIR_ACT_SELECT_LAN_0)
                if idx < discoveredHosts.count {
                    let host = discoveredHosts[idx]
                    let comps = URLComponents(string: host.url)
                    let hasPathCode = (comps?.path.hasPrefix("/auth/connect/") == true) && ((comps?.path.count ?? 0) > "/auth/connect/".count)
                    let hasQueryCode = comps?.queryItems?.contains(where: { ($0.name == "code" || $0.name == "c") && !($0.value ?? "").isEmpty }) ?? false
                    let hasFragCode = comps?.fragment?.hasPrefix("pair=") ?? false
                    if hasPathCode || hasQueryCode || hasFragCode {
                        submitPairInput(raw: host.url)
                    } else {
                        connectDiscoveredHost(host)
                    }
                }
            }
        }
    }

    @objc private func handleInputChanged() {
        if let markedRange = hiddenInputField.markedTextRange,
           let marked = hiddenInputField.text(in: markedRange)
        {
            markedImeText = marked
        } else {
            markedImeText = ""
        }
        let raw = hiddenInputField.text ?? ""
        if pairState.mode == CUI3D_PAIR_MODE_CONFIRM && isEnteringPairingCode {
            pairCodeText = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        } else {
            inputText = raw
        }
        stepCoaxSlabAndSyncAirlocks(dt: 1.0 / 240.0)
        wakeRenderLoop()
    }

    func textFieldDidBeginEditing(_ textField: UITextField) {
        isInputFocused = true
        pairState.input_focused = 1
        wakeRenderLoop()
    }

    func textFieldDidEndEditing(_ textField: UITextField) {
        isInputFocused = false
        pairState.input_focused = 0
        markedImeText = ""
        wakeRenderLoop()
    }

    func textFieldShouldReturn(_ textField: UITextField) -> Bool {
        textField.resignFirstResponder()
        if pairState.mode == CUI3D_PAIR_MODE_CONFIRM && isEnteringPairingCode {
            redeemPairingCode()
        } else {
            submitPairInput(raw: inputText)
        }
        return true
    }

    func enterPairingCodeMode(hostUrl: String, hostName: String) {
        pendingLanUrl = hostUrl.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        pendingLanName = hostName
        isEnteringPairingCode = true
        pairCodeText = ""
        hiddenInputField.text = ""
        statusMessage = nil
        statusIsError = false
        pairState.mode = CUI3D_PAIR_MODE_CONFIRM
        stepCoaxSlabAndSyncAirlocks(dt: 1.0 / 240.0)
        wakeRenderLoop()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.12) { [weak self] in
            self?.hiddenInputField.becomeFirstResponder()
        }
    }

    private func redeemPairingCode() {
        let cleaned = pairCodeText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleaned.isEmpty else {
            statusMessage = "Enter the pairing code from your Mac"
            statusIsError = true
            stepCoaxSlabAndSyncAirlocks(dt: 1.0 / 240.0)
            wakeRenderLoop()
            return
        }
        let encoded = cleaned.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? cleaned
        let sep = pendingLanUrl.contains("?") ? "&" : "?"
        pendingRawInput = "\(pendingLanUrl)\(sep)code=\(encoded)"
        redeemPendingPair()
    }

    // MARK: - Actions

    private func fireCopyCommand() {
        UIPasteboard.general.string = Self.pairCommandText
        UINotificationFeedbackGenerator().notificationOccurred(.success)
        statusMessage = "Copied psi pair"
        statusIsError = false
        UIAccessibility.post(notification: .announcement, argument: "Copied \(Self.pairCommandText)")
        wakeRenderLoop()
    }

    private func openComponentLibrary() {
        let vc = PureGpuComponentLibraryViewController()
        vc.modalPresentationStyle = .fullScreen
        vc.modalTransitionStyle = .crossDissolve
        vc.onDismiss = { [weak self, weak vc] in
            vc?.dismiss(animated: true) {
                self?.wakeRenderLoop()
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
                self?.wakeRenderLoop()
            }
        }
        present(vc, animated: true)
    }

    private func openQrScanner() {
        didEmitScannedUrl = false
        statusMessage = nil
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        startCameraSessionIfAuthorized()
        wakeRenderLoop()
    }

    func submitPairInput(raw: String) {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            statusMessage = "Paste a pairing link or tap Scan network"
            statusIsError = true
            stepCoaxSlabAndSyncAirlocks(dt: 1.0 / 240.0)
            wakeRenderLoop()
            return
        }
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
        stepCoaxSlabAndSyncAirlocks(dt: 1.0 / 240.0)
        wakeRenderLoop()

        Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                let preview = try await self.serverLink.previewPairInput(rawInput: trimmed)
                self.pendingPreview = preview
                self.pendingRawInput = trimmed
                self.isEnteringPairingCode = false
                self.pairState.mode = CUI3D_PAIR_MODE_CONFIRM
                self.statusMessage = nil
                self.statusIsError = false
            } catch {
                self.statusMessage = error.localizedDescription
                self.statusIsError = true
            }
            self.isBusy = false
            self.stepCoaxSlabAndSyncAirlocks(dt: 1.0 / 240.0)
            self.wakeRenderLoop()
        }
    }

    private func redeemPendingPair() {
        guard !pendingRawInput.isEmpty else { return }
        isBusy = true
        statusMessage = "Pairing..."
        statusIsError = false
        stepCoaxSlabAndSyncAirlocks(dt: 1.0 / 240.0)
        wakeRenderLoop()

        Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                let host = try await self.serverLink.redeemPair(rawInput: self.pendingRawInput, deviceName: nil)
                UINotificationFeedbackGenerator().notificationOccurred(.success)
                self.isBusy = false
                self.isTransitioningOut = true
                self.activeWaveStart = CACurrentMediaTime()
                self.exitStartTime = CACurrentMediaTime()
                self.wakeRenderLoop()
                let delay: TimeInterval = self.reducedMotion ? 0.08 : 0.25
                DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
                    self?.onPairCompleted?(host)
                }
            } catch {
                self.isBusy = false
                self.statusMessage = error.localizedDescription
                self.statusIsError = true
                self.stepCoaxSlabAndSyncAirlocks(dt: 1.0 / 240.0)
                self.wakeRenderLoop()
            }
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
                if granted {
                    Task { @MainActor in
                        if self?.pairState.mode == CUI3D_PAIR_MODE_SCANNER {
                            self?.configureAndStartCaptureSession()
                        }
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
                if self.pairState.mode == CUI3D_PAIR_MODE_SCANNER {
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
            guard let self, self.pairState.mode == CUI3D_PAIR_MODE_SCANNER, let cache = self.textureCache else { return }
            var cvTex: CVMetalTexture?
            let status = CVMetalTextureCacheCreateTextureFromImage(
                kCFAllocatorDefault, cache, pb, nil, .bgra8Unorm, width, height, 0, &cvTex
            )
            if status == kCVReturnSuccess, let cvTex, let mtlTex = CVMetalTextureGetTexture(cvTex) {
                self.cameraLock.lock()
                self.latestCameraCVTexture = cvTex
                self.latestCameraTexture = mtlTex
                self.latestCameraAspect = Float(width) / Float(height)
                self.cameraLock.unlock()
                self.wakeRenderLoop()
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
            guard let self, self.pairState.mode == CUI3D_PAIR_MODE_SCANNER, !self.didEmitScannedUrl else { return }
            self.didEmitScannedUrl = true
            self.stopCameraSession()
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            self.submitPairInput(raw: raw)
        }
    }

    // MARK: - MTKViewDelegate (Zero-Alloc Warm Frame + 0-Watt Static Pause)

    func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) {
        wakeRenderLoop()
    }

    func draw(in view: MTKView) {
        guard isAppActive,
              let host = sceneHost,
              let pipelineState,
              let commandQueue,
              let emptyOverlayTexture,
              let placeholderCameraTexture,
              let descriptor = view.currentRenderPassDescriptor,
              let drawable = view.currentDrawable,
              let commandBuffer = host.drainGate.beginCommandBuffer(from: commandQueue),
              let encoder = commandBuffer.makeRenderCommandEncoder(descriptor: descriptor)
        else { return }

        let now = CACurrentMediaTime()
        let dt = Float(min(max(now - lastFrameTime, 1.0 / 240.0), 1.0 / 20.0))
        lastFrameTime = now

        stepCoaxSlabAndSyncAirlocks(dt: dt)

        let dSize = view.drawableSize
        let m = viewportMetrics()
        let elapsed = Float(now - startTime)

        var copyMorph: Float = 0
        var copySweep: Float = 0
        if pairState.copy_elapsed_sec >= 0 && pairState.copy_elapsed_sec < 1.8 {
            copyMorph = reducedMotion ? 1.0 : min(pairState.copy_elapsed_sec / 0.18, 1.0)
            copySweep = reducedMotion ? 0.0 : min(max(pairState.copy_elapsed_sec / 0.55, 0.0), 1.0)
        }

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

        cameraLock.lock()
        let activeCamTex = latestCameraTexture
        let camAspect = latestCameraAspect
        cameraLock.unlock()

        let scaleBtn: Float = m.vw > m.vh
            ? min(max((m.vw / max(m.vh, 1)) * 0.48, 0.62), 0.88)
            : (m.vw < 360 ? 0.72 : (m.vw < 430 ? 0.78 : 0.92))

        let botIn = max(Float(m.insets.bottom), 16)
        let rightIn = Float(m.insets.right)
        let labNorm = SIMD4<Float>(
            (m.vw - rightIn - 68) / max(m.vw, 1),
            (m.vh - botIn - 62) / max(m.vh, 1),
            48.0 / max(m.vw, 1),
            48.0 / max(m.vh, 1)
        )
        let voicePt = voicePlaygroundButtonRect(vw: m.vw, vh: m.vh, insets: m.insets)
        let voiceNorm = SIMD4<Float>(
            Float(voicePt.minX) / max(m.vw, 1),
            Float(voicePt.minY) / max(m.vh, 1),
            Float(voicePt.width) / max(m.vw, 1),
            Float(voicePt.height) / max(m.vh, 1)
        )

        var uniforms = Uniforms(
            resolution: SIMD2<Float>(Float(max(dSize.width, 1)), Float(max(dSize.height, 1))),
            time: elapsed,
            mode: Float(pairState.mode),
            pressScan: max(pairState.press_scan.pos, 0),
            pressCmd: max(pairState.press_cmd.pos, 0),
            pressConnect: max(pairState.press_conn.pos, 0),
            pressLan: max(pairState.press_lan.pos, 0),
            pressCancel: max(pairState.press_cancel.pos, 0),
            copyMorph: copyMorph,
            copySweep: copySweep,
            inputFocused: pairState.input_focused != 0 ? 1.0 : 0.0,
            waveTime: waveTime,
            waveActive: waveActive,
            accentR: 0.420,
            accentG: 0.765,
            accentB: 0.847,
            reducedMotion: reducedMotion ? 1.0 : 0.0,
            buttonScale: scaleBtn,
            showModalCancel: isModal ? 1.0 : 0.0,
            hasCameraFrame: activeCamTex != nil ? 1.0 : 0.0,
            scanLinePos: 0.5 + 0.5 * sin(elapsed * 2.2),
            cameraAspect: camAspect,
            exitFade: exitFade,
            lanCount: Float(min(discoveredHosts.count, 4)),
            pressLab: max(pairState.press_lab.pos, 0),
            labRect: labNorm,
            voiceRect: voiceNorm,
            pressVoice: max(pressVoice, 0),
            dpr: max(m.dpr, 1.0),
            safeAreaTopPt: Float(m.insets.top),
            safeAreaRightPt: Float(m.insets.right)
        )

        // Pass 1: Raymarched 3D Psionic horizon + sculpted glass controls
        encoder.setRenderPipelineState(pipelineState)
        encoder.setFragmentBytes(&uniforms, length: MemoryLayout<Uniforms>.stride, index: 0)
        encoder.setFragmentTexture(emptyOverlayTexture, index: 0)
        encoder.setFragmentTexture(activeCamTex ?? placeholderCameraTexture, index: 1)
        encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)

        // Pass 2: Instanced Coax `GlyphQuadInstance` CoreText Tiled Glyph Atlas quads (`64 B` stride)
        if activeGlyphCount > 0,
           let glyphPipe = host.glyphPipeline,
           let atlasTex = host.glyphAtlas.texture
        {
            var globals = cui3d_bridge_theme_globals(
                2,
                Float(max(dSize.width, 1)),
                Float(max(dSize.height, 1)),
                m.dpr,
                elapsed,
                dt,
                reducedMotion ? 1 : 0,
                0.0
            )
            encoder.setRenderPipelineState(glyphPipe)
            encoder.setVertexBytes(&globals, length: MemoryLayout<cui3d_theme_globals_t>.stride, index: 0)
            slabGlyphs.withUnsafeBytes { rawBuf in
                if let base = rawBuf.baseAddress {
                    encoder.setVertexBytes(base, length: activeGlyphCount * MemoryLayout<cui3d_glyph_quad_t>.stride, index: 1)
                }
            }
            encoder.setFragmentTexture(atlasTex, index: 0)
            encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6, instanceCount: activeGlyphCount)
        }

        encoder.endEncoding()
        host.recordGpuTimestamps(commandBuffer: commandBuffer)
        commandBuffer.present(drawable)
        commandBuffer.commit()

        let voiceSpringSettled = abs(pressVoice - pressVoiceT) < 0.002 && abs(pressVoiceV) < 0.02
        let eligibleForPause = (slabHeader.dirty_flags & CUI3D_DIRTY_STATIC_PAUSE_ELIGIBLE) != 0
            && voiceSpringSettled
            && !isTransitioningOut
            && activeWaveStart == nil
        if eligibleForPause {
            if staticFrameAllowance > 0 {
                staticFrameAllowance -= 1
            } else {
                view.isPaused = true
            }
        }
    }

    private static func makeSolidTexture(device: MTLDevice, rgba: [UInt8]) -> MTLTexture? {
        let desc = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba8Unorm, width: 1, height: 1, mipmapped: false)
        desc.usage = .shaderRead
        guard let tex = device.makeTexture(descriptor: desc) else { return nil }
        tex.replace(region: MTLRegionMake2D(0, 0, 1, 1), mipmapLevel: 0, withBytes: rgba, bytesPerRow: 4)
        return tex
    }

    // MARK: - Background / Foreground Drain Lifecycle (`<= 150 ms`, `0` `0xdead10cc`)

    @objc func handleWillResignActive() {
        isAppActive = false
        stopCameraSession()
        metalView?.isPaused = true
        _ = sceneHost?.drainGate.suspendAndDrain(maxWaitMs: CoalesceMetalDrainGate.maxBackgroundDrainMs)
    }

    @objc func handleDidBecomeActive() {
        isAppActive = true
        sceneHost?.drainGate.resumeSubmissions()
        if pairState.mode == CUI3D_PAIR_MODE_SCANNER {
            startCameraSessionIfAuthorized()
        }
        wakeRenderLoop()
    }
}
