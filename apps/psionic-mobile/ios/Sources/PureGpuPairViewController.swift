import AVFoundation
import CoreMotion
import CoreText
import CoreVideo
import Foundation
import Metal
import MetalKit
import UIKit

/// Pure-GPU Phase 3 Pair screen (`MTKView` only — zero `WKWebView`, zero
/// `com.apple.WebKit.WebContent` process, `0 MB` WebKit RAM on cold boot).
///
/// Stationary, rock-solid 3D HUD stack (zero rotation, zero bobbing):
/// - Recessed 3D `$ psi pair` command strip (`PsionicMono-Variable.ttf`, tap
///   anywhere to copy `"psi pair"` with SDF copy→checkmark morph + shimmer).
/// - Primary 3D `Scan QR` button (`PsionicSans-Variable.ttf` + corner ticks)
///   opening a zero-copy `AVCaptureSession` + `CVMetalTextureCache` live QR
///   scanner rendered directly inside the same Metal pass.
/// - Secondary 3D `More options` button handing off lazily to
///   `MobileWebViewController` until Phases 4–5 move link paste & LAN native.
@MainActor
final class PureGpuPairViewController: UIViewController, MTKViewDelegate, AVCaptureVideoDataOutputSampleBufferDelegate, AVCaptureMetadataOutputObjectsDelegate {
    struct Uniforms {
        var resolution: SIMD2<Float>
        var time: Float
        var press: Float
        var cmdPress: Float
        var manualPress: Float
        var copyMorph: Float
        var copySweep: Float
        var waveTime: Float
        var waveActive: Float
        var accentR: Float
        var accentG: Float
        var accentB: Float
        var reducedMotion: Float
        var buttonScale: Float
        var exitFade: Float
        var scannerOpen: Float
        var hasCameraFrame: Float
        var scanLinePos: Float
        var cameraAspect: Float
    }

    private enum ActiveHitWidget {
        case none
        case commandStrip
        case scanQrButton
        case manualButton
        case cancelButton
    }

    private static let pairCommandText = "psi pair"

    // Exact camera constants matching PureGpuPairShaders.metal
    private static let camPos = SIMD3<Float>(0.0, 0.28, 5.45)
    private static let camTarget = SIMD3<Float>(0.0, 0.0, 0.0)
    private static let camFocal: Float = 1.92
    private static let cmdY: Float = 0.48
    private static let scanY: Float = 0.00
    private static let manualY: Float = -0.50
    private static let cancelY: Float = -0.78
    private static let panelHalfW: Float = 0.86

    var onPairTapped: ((URL?) -> Void)?

    private var metalView: MTKView?
    private var device: MTLDevice?
    private var commandQueue: MTLCommandQueue?
    private var pipelineState: MTLRenderPipelineState?
    private var cmdLabelTexture: MTLTexture?
    private var scanLabelTexture: MTLTexture?
    private var manualLabelTexture: MTLTexture?
    private var cancelLabelTexture: MTLTexture?
    private var camFallbackTexture: MTLTexture?
    private var placeholderCameraTexture: MTLTexture?

    // Zero-copy live camera feed via CVMetalTextureCache
    private var textureCache: CVMetalTextureCache?
    private var latestCameraTexture: MTLTexture?
    private var latestCameraCVTexture: CVMetalTexture?
    private var latestCameraAspect: Float = 1.0
    private let cameraLock = NSLock()
    private let cameraQueue = DispatchQueue(label: "com.openagents.psionic.puregpu.camera", qos: .userInteractive)
    private var captureSession: AVCaptureSession?
    private var isScannerOpen = false
    private var didEmitScannedUrl = false

    private let startTime: CFTimeInterval = CACurrentMediaTime()
    private var lastFrameTime: CFTimeInterval = CACurrentMediaTime()
    private var isAppActive = true
    private var reducedMotion = false
    private var reducedFrameRendered = false

    // Spring press states (zero rotation / zero tilt)
    private var pressTarget: Float = 0
    private var currentPress: Float = 0
    private var pressVelocity: Float = 0

    private var cmdPressTarget: Float = 0
    private var currentCmdPress: Float = 0
    private var cmdPressVelocity: Float = 0

    private var manualPressTarget: Float = 0
    private var currentManualPress: Float = 0
    private var manualPressVelocity: Float = 0

    private var copiedAtTime: CFTimeInterval?
    private var currentCopyMorph: Float = 0

    private var activeWidget: ActiveHitWidget = .none
    private var activeWaveStart: CFTimeInterval?
    private var isTransitioningOut = false
    private var exitStartTime: CFTimeInterval?

    private var cmdAccessibilityElement: UIAccessibilityElement?
    private var scanAccessibilityElement: UIAccessibilityElement?
    private var manualAccessibilityElement: UIAccessibilityElement?
    private var cancelAccessibilityElement: UIAccessibilityElement?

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

                self.cmdLabelTexture = Self.makeCommandLabelTexture(device: dev, command: Self.pairCommandText)
                self.scanLabelTexture = Self.makeSansLabelTexture(device: dev, label: "PureGpuScanLabel", text: "Scan QR", size: 126, weight: 560, height: 260)
                self.manualLabelTexture = Self.makeSansLabelTexture(device: dev, label: "PureGpuManualLabel", text: "More options", size: 92, weight: 500, height: 200)
                self.cancelLabelTexture = Self.makeSansLabelTexture(device: dev, label: "PureGpuCancelLabel", text: "Cancel", size: 94, weight: 520, height: 200)
                self.camFallbackTexture = Self.makeCameraFallbackTexture(device: dev)
            }
        }

        if let dev,
           pipelineState != nil,
           cmdLabelTexture != nil,
           scanLabelTexture != nil,
           manualLabelTexture != nil,
           cancelLabelTexture != nil,
           camFallbackTexture != nil,
           placeholderCameraTexture != nil
        {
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
        } else {
            let btn = UIButton(type: .system)
            btn.setTitle("Pair", for: .normal)
            btn.tintColor = UIColor(red: 0.420, green: 0.765, blue: 0.847, alpha: 1)
            btn.titleLabel?.font = .systemFont(ofSize: 20, weight: .semibold)
            btn.translatesAutoresizingMaskIntoConstraints = false
            btn.addTarget(self, action: #selector(triggerManualFallback), for: .touchUpInside)
            view.addSubview(btn)
            NSLayoutConstraint.activate([
                btn.centerXAnchor.constraint(equalTo: view.centerXAnchor),
                btn.centerYAnchor.constraint(equalTo: view.centerYAnchor)
            ])
        }

        setupAccessibility()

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
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        updateAccessibility()
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        stopCameraSession()
        metalView?.isPaused = true
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        updateAccessibility()
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
        captureSession?.stopRunning()
    }

    // MARK: - Exact 1:1 Projected Hit Testing (Matches Metal Shader Camera)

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

    private func projectedRect(worldY: Float, halfW: Float, halfH: Float, frontZ: Float, pad: CGFloat = 10) -> CGRect {
        let tl = projectPoint(SIMD3<Float>(-halfW, worldY + halfH, frontZ))
        let br = projectPoint(SIMD3<Float>(halfW, worldY - halfH, frontZ))
        let minX = min(tl.x, br.x) - pad
        let maxX = max(tl.x, br.x) + pad
        let minY = min(tl.y, br.y) - pad
        let maxY = max(tl.y, br.y) + pad
        return CGRect(x: minX, y: minY, width: maxX - minX, height: maxY - minY)
    }

    private func commandStripHitRect(pad: CGFloat = 10) -> CGRect {
        let s = currentButtonScale()
        return projectedRect(
            worldY: Self.cmdY,
            halfW: (Self.panelHalfW + 0.070) * s,
            halfH: (0.165 + 0.070) * s,
            frontZ: (0.046 + 0.070) * s,
            pad: pad
        )
    }

    private func scanQrHitRect(pad: CGFloat = 10) -> CGRect {
        let s = currentButtonScale()
        return projectedRect(
            worldY: Self.scanY,
            halfW: (Self.panelHalfW + 0.095) * s,
            halfH: (0.210 + 0.095) * s,
            frontZ: (0.068 + 0.095) * s,
            pad: pad
        )
    }

    private func manualHitRect(pad: CGFloat = 10) -> CGRect {
        let s = currentButtonScale()
        return projectedRect(
            worldY: Self.manualY,
            halfW: (Self.panelHalfW + 0.070) * s,
            halfH: (0.155 + 0.070) * s,
            frontZ: (0.046 + 0.070) * s,
            pad: pad
        )
    }

    private func cancelHitRect(pad: CGFloat = 12) -> CGRect {
        let s = currentButtonScale()
        return projectedRect(
            worldY: Self.cancelY,
            halfW: (0.60 + 0.085) * s,
            halfH: (0.155 + 0.085) * s,
            frontZ: (0.048 + 0.085) * s,
            pad: pad
        )
    }

    private func hitTestWidget(at pt: CGPoint) -> ActiveHitWidget {
        if isScannerOpen {
            if cancelHitRect().contains(pt) { return .cancelButton }
            return .none
        }
        if commandStripHitRect().contains(pt) { return .commandStrip }
        if scanQrHitRect().contains(pt) { return .scanQrButton }
        if manualHitRect().contains(pt) { return .manualButton }
        return .none
    }

    private func releaseRect(for widget: ActiveHitWidget) -> CGRect {
        // Forgiving release margin so light clicks/slight finger roll never cancel.
        switch widget {
        case .commandStrip: return commandStripHitRect(pad: 36)
        case .scanQrButton: return scanQrHitRect(pad: 36)
        case .manualButton: return manualHitRect(pad: 36)
        case .cancelButton: return cancelHitRect(pad: 36)
        case .none: return .zero
        }
    }

    // MARK: - Touch Handling

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard !isTransitioningOut, let pt = touches.first?.location(in: view) else { return }
        let hit = hitTestWidget(at: pt)
        activeWidget = hit

        switch hit {
        case .commandStrip:
            cmdPressTarget = 1.0
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .scanQrButton:
            pressTarget = 1.0
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .manualButton, .cancelButton:
            manualPressTarget = 1.0
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .none:
            break
        }

        if reducedMotion && hit != .none {
            reducedFrameRendered = false
            metalView?.draw()
        }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard !isTransitioningOut else { return }
        let widget = activeWidget
        activeWidget = .none
        pressTarget = 0.0
        cmdPressTarget = 0.0
        manualPressTarget = 0.0

        guard widget != .none,
              let pt = touches.first?.location(in: view),
              releaseRect(for: widget).contains(pt)
        else {
            return
        }

        switch widget {
        case .commandStrip:
            fireCopyCommandAction()
        case .scanQrButton:
            openQrScanner()
        case .manualButton:
            fireHandoff(scannedUrl: nil)
        case .cancelButton:
            closeQrScanner()
        case .none:
            break
        }
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
        activeWidget = .none
        pressTarget = 0.0
        cmdPressTarget = 0.0
        manualPressTarget = 0.0
    }

    @objc private func triggerManualFallback() {
        fireHandoff(scannedUrl: nil)
    }

    private func fireCopyCommandAction() {
        UIPasteboard.general.string = Self.pairCommandText
        UINotificationFeedbackGenerator().notificationOccurred(.success)
        copiedAtTime = CACurrentMediaTime()
        currentCmdPress = 1.0
        cmdPressTarget = 0.0
        metalView?.isPaused = false
        UIAccessibility.post(notification: .announcement, argument: "Copied \(Self.pairCommandText)")
        if reducedMotion {
            currentCopyMorph = 1.0
            reducedFrameRendered = false
            metalView?.draw()
        }
    }

    private func openQrScanner() {
        isScannerOpen = true
        didEmitScannedUrl = false
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        updateAccessibility()
        metalView?.isPaused = false
        startCameraSessionIfAuthorized()
    }

    private func closeQrScanner() {
        isScannerOpen = false
        stopCameraSession()
        updateAccessibility()
        if reducedMotion {
            reducedFrameRendered = false
            metalView?.draw()
        }
    }

    private func fireHandoff(scannedUrl: URL?) {
        guard !isTransitioningOut else { return }
        isTransitioningOut = true
        stopCameraSession()
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        activeWaveStart = CACurrentMediaTime()
        exitStartTime = CACurrentMediaTime()
        metalView?.isPaused = false

        let delay: TimeInterval = reducedMotion ? 0.08 : 0.30
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
            self?.onPairTapped?(scannedUrl)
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
                        if self?.isScannerOpen == true {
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
                if self.isScannerOpen {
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
            cameraQueue.async {
                session.stopRunning()
            }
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
            guard let self, self.isScannerOpen, let cache = self.textureCache else { return }
            var cvTex: CVMetalTexture?
            let status = CVMetalTextureCacheCreateTextureFromImage(
                kCFAllocatorDefault,
                cache,
                pb,
                nil,
                .bgra8Unorm,
                width,
                height,
                0,
                &cvTex
            )
            if status == kCVReturnSuccess, let cvTex, let mtlTex = CVMetalTextureGetTexture(cvTex) {
                self.cameraLock.lock()
                self.latestCameraCVTexture = cvTex
                self.latestCameraTexture = mtlTex
                self.latestCameraAspect = Float(width) / Float(height)
                self.cameraLock.unlock()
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
        else {
            return
        }
        let scheme = (url.scheme ?? "").lowercased()
        let isAllowed = (scheme == "psioniccode" || scheme == "openagents")
            || raw.withCString { pmc_bridge_admit_candidate_url($0) }
        guard isAllowed else { return }

        Task { @MainActor [weak self] in
            guard let self, self.isScannerOpen, !self.didEmitScannedUrl else { return }
            self.didEmitScannedUrl = true
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            self.fireHandoff(scannedUrl: url)
        }
    }

    // MARK: - Accessibility

    private func setupAccessibility() {
        let cmdEl = UIAccessibilityElement(accessibilityContainer: view)
        cmdEl.accessibilityLabel = "Copy command: \(Self.pairCommandText)"
        cmdEl.accessibilityHint = "Copies the terminal pairing command to clipboard"
        cmdEl.accessibilityTraits = .button

        let scanEl = UIAccessibilityElement(accessibilityContainer: view)
        scanEl.accessibilityLabel = "Scan QR"
        scanEl.accessibilityHint = "Open the camera to scan a pairing QR code"
        scanEl.accessibilityTraits = .button

        let manEl = UIAccessibilityElement(accessibilityContainer: view)
        manEl.accessibilityLabel = "More options"
        manEl.accessibilityHint = "Open manual pairing link and LAN discovery"
        manEl.accessibilityTraits = .button

        let cancelEl = UIAccessibilityElement(accessibilityContainer: view)
        cancelEl.accessibilityLabel = "Cancel"
        cancelEl.accessibilityHint = "Close the QR scanner"
        cancelEl.accessibilityTraits = .button

        cmdAccessibilityElement = cmdEl
        scanAccessibilityElement = scanEl
        manualAccessibilityElement = manEl
        cancelAccessibilityElement = cancelEl
        updateAccessibility()
    }

    private func updateAccessibility() {
        cmdAccessibilityElement?.accessibilityFrameInContainerSpace = commandStripHitRect(pad: 0)
        scanAccessibilityElement?.accessibilityFrameInContainerSpace = scanQrHitRect(pad: 0)
        manualAccessibilityElement?.accessibilityFrameInContainerSpace = manualHitRect(pad: 0)
        cancelAccessibilityElement?.accessibilityFrameInContainerSpace = cancelHitRect(pad: 0)

        if isScannerOpen {
            view.accessibilityElements = [cancelAccessibilityElement].compactMap { $0 }
        } else {
            view.accessibilityElements = [
                cmdAccessibilityElement,
                scanAccessibilityElement,
                manualAccessibilityElement
            ].compactMap { $0 }
        }
    }

    // MARK: - MTKViewDelegate

    func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) {
        if reducedMotion {
            reducedFrameRendered = false
            view.draw()
        }
    }

    func draw(in view: MTKView) {
        guard isAppActive,
              let pipelineState,
              let commandQueue,
              let cmdLabelTexture,
              let scanLabelTexture,
              let manualLabelTexture,
              let cancelLabelTexture,
              let camFallbackTexture,
              let placeholderCameraTexture,
              let descriptor = view.currentRenderPassDescriptor,
              let drawable = view.currentDrawable,
              let commandBuffer = commandQueue.makeCommandBuffer(),
              let encoder = commandBuffer.makeRenderCommandEncoder(descriptor: descriptor)
        else {
            return
        }

        let now = CACurrentMediaTime()
        let dt = Float(min(max(now - lastFrameTime, 1.0 / 240.0), 1.0 / 20.0))
        lastFrameTime = now

        let stiffness: Float = 260.0
        let damping: Float = 20.0
        pressVelocity += (stiffness * (pressTarget - currentPress) - damping * pressVelocity) * dt
        currentPress = max(min(currentPress + pressVelocity * dt, 1.25), -0.1)

        cmdPressVelocity += (stiffness * (cmdPressTarget - currentCmdPress) - damping * cmdPressVelocity) * dt
        currentCmdPress = max(min(currentCmdPress + cmdPressVelocity * dt, 1.25), -0.1)

        manualPressVelocity += (stiffness * (manualPressTarget - currentManualPress) - damping * manualPressVelocity) * dt
        currentManualPress = max(min(currentManualPress + manualPressVelocity * dt, 1.25), -0.1)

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

        var waveTime: Float = 0
        var waveActive: Float = 0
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

        let dSize = view.drawableSize
        let elapsed = Float(now - startTime)
        let scanLine = 0.5 + 0.5 * sin(elapsed * 2.2)

        var uniforms = Uniforms(
            resolution: SIMD2<Float>(Float(max(dSize.width, 1)), Float(max(dSize.height, 1))),
            time: elapsed,
            press: max(currentPress, 0.0),
            cmdPress: max(currentCmdPress, 0.0),
            manualPress: max(currentManualPress, 0.0),
            copyMorph: currentCopyMorph,
            copySweep: copySweep,
            waveTime: waveTime,
            waveActive: waveActive,
            accentR: 0.420,
            accentG: 0.765,
            accentB: 0.847,
            reducedMotion: reducedMotion ? 1.0 : 0.0,
            buttonScale: currentButtonScale(),
            exitFade: exitFade,
            scannerOpen: isScannerOpen ? 1.0 : 0.0,
            hasCameraFrame: activeCamTex != nil ? 1.0 : 0.0,
            scanLinePos: scanLine,
            cameraAspect: camAspect
        )

        encoder.setRenderPipelineState(pipelineState)
        encoder.setFragmentBytes(&uniforms, length: MemoryLayout<Uniforms>.stride, index: 0)
        encoder.setFragmentTexture(cmdLabelTexture, index: 0)
        encoder.setFragmentTexture(scanLabelTexture, index: 1)
        encoder.setFragmentTexture(manualLabelTexture, index: 2)
        encoder.setFragmentTexture(cancelLabelTexture, index: 3)
        encoder.setFragmentTexture(camFallbackTexture, index: 4)
        encoder.setFragmentTexture(activeCamTex ?? placeholderCameraTexture, index: 5)
        encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        encoder.endEncoding()

        commandBuffer.present(drawable)
        commandBuffer.commit()

        if reducedMotion && !isTransitioningOut && copiedAtTime == nil && !isScannerOpen {
            reducedFrameRendered = true
            view.isPaused = true
        }
    }

    // MARK: - CoreText 3×-Retina Texture Helpers (Psionic Sans & Psionic Mono)

    private static func makeBundledVariableFont(resource: String, fallback: String, size: CGFloat, weight: Double) -> CTFont {
        if let url = Bundle.main.url(forResource: resource, withExtension: "ttf"),
           let descs = CTFontManagerCreateFontDescriptorsFromURL(url as CFURL) as? [CTFontDescriptor],
           let baseDesc = descs.first
        {
            let wghtTag = NSNumber(value: 0x77676874 as UInt32)
            let variedDesc = CTFontDescriptorCreateCopyWithVariation(baseDesc, wghtTag, CGFloat(weight))
            return CTFontCreateWithFontDescriptor(variedDesc, size, nil)
        }
        assertionFailure("\(resource).ttf missing from app bundle")
        return CTFontCreateWithName(fallback as CFString, size, nil)
    }

    private static func makeBitmapContext(width: Int, height: Int, pixels: inout [UInt8]) -> CGContext? {
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
              let ctx = CGContext(
                  data: &pixels,
                  width: width,
                  height: height,
                  bitsPerComponent: 8,
                  bytesPerRow: width * 4,
                  space: space,
                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
              )
        else {
            return nil
        }
        ctx.clear(CGRect(x: 0, y: 0, width: width, height: height))
        ctx.setShouldAntialias(true)
        ctx.setAllowsAntialiasing(true)
        ctx.setShouldSmoothFonts(false)
        ctx.setAllowsFontSubpixelQuantization(false)
        return ctx
    }

    private static func uploadTexture(device: MTLDevice, label: String, width: Int, height: Int, pixels: [UInt8]) -> MTLTexture? {
        let desc = MTLTextureDescriptor.texture2DDescriptor(
            pixelFormat: .rgba8Unorm,
            width: width,
            height: height,
            mipmapped: false
        )
        desc.usage = .shaderRead
        guard let tex = device.makeTexture(descriptor: desc) else { return nil }
        tex.label = label
        tex.replace(region: MTLRegionMake2D(0, 0, width, height), mipmapLevel: 0, withBytes: pixels, bytesPerRow: width * 4)
        return tex
    }

    private static func makeSolidTexture(device: MTLDevice, rgba: [UInt8]) -> MTLTexture? {
        uploadTexture(device: device, label: "PureGpuSolidPlaceholder", width: 1, height: 1, pixels: rgba)
    }

    private static func makeSansLabelTexture(device: MTLDevice, label: String, text: String, size: CGFloat, weight: Double, height: Int) -> MTLTexture? {
        let width = 1024
        var pixels = [UInt8](repeating: 0, count: width * height * 4)
        guard let ctx = makeBitmapContext(width: width, height: height, pixels: &pixels) else { return nil }
        let font = makeBundledVariableFont(resource: "PsionicSans-Variable", fallback: "HelveticaNeue-Medium", size: size, weight: weight)
        let attrs: [NSAttributedString.Key: Any] = [
            NSAttributedString.Key(kCTFontAttributeName as String): font,
            NSAttributedString.Key(kCTForegroundColorAttributeName as String): UIColor.white.cgColor,
            NSAttributedString.Key(kCTKernAttributeName as String): -1.2
        ]
        let line = CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: attrs))
        var ascent: CGFloat = 0, descent: CGFloat = 0, leading: CGFloat = 0
        let textWidth = CGFloat(CTLineGetTypographicBounds(line, &ascent, &descent, &leading))
        ctx.textPosition = CGPoint(x: (CGFloat(width) - textWidth) * 0.5, y: (CGFloat(height) - (ascent + descent)) * 0.5 + descent)
        CTLineDraw(line, ctx)
        return uploadTexture(device: device, label: label, width: width, height: height, pixels: pixels)
    }

    private static func makeCommandLabelTexture(device: MTLDevice, command: String) -> MTLTexture? {
        let width = 1024
        let height = 200
        var pixels = [UInt8](repeating: 0, count: width * height * 4)
        guard let ctx = makeBitmapContext(width: width, height: height, pixels: &pixels) else { return nil }
        let font = makeBundledVariableFont(resource: "PsionicMono-Variable", fallback: "Menlo-Regular", size: 74, weight: 450)
        let promptColor = UIColor(red: 0.463, green: 0.463, blue: 0.494, alpha: 1.0).cgColor
        let codeColor = UIColor(red: 0.420, green: 0.765, blue: 0.847, alpha: 1.0).cgColor

        let full = NSMutableAttributedString(
            string: "$ ",
            attributes: [
                NSAttributedString.Key(kCTFontAttributeName as String): font,
                NSAttributedString.Key(kCTForegroundColorAttributeName as String): promptColor
            ]
        )
        full.append(NSAttributedString(
            string: command,
            attributes: [
                NSAttributedString.Key(kCTFontAttributeName as String): font,
                NSAttributedString.Key(kCTForegroundColorAttributeName as String): codeColor
            ]
        ))
        let line = CTLineCreateWithAttributedString(full)
        var ascent: CGFloat = 0, descent: CGFloat = 0, leading: CGFloat = 0
        _ = CTLineGetTypographicBounds(line, &ascent, &descent, &leading)
        ctx.textPosition = CGPoint(x: 68, y: (CGFloat(height) - (ascent + descent)) * 0.5 + descent)
        CTLineDraw(line, ctx)
        return uploadTexture(device: device, label: "PureGpuCmdLabelTexture", width: width, height: height, pixels: pixels)
    }

    private static func makeCameraFallbackTexture(device: MTLDevice) -> MTLTexture? {
        let width = 768
        let height = 768
        var pixels = [UInt8](repeating: 0, count: width * height * 4)
        guard let ctx = makeBitmapContext(width: width, height: height, pixels: &pixels) else { return nil }

        let titleFont = makeBundledVariableFont(resource: "PsionicSans-Variable", fallback: "HelveticaNeue-Medium", size: 46, weight: 520)
        let subFont = makeBundledVariableFont(resource: "PsionicSans-Variable", fallback: "HelveticaNeue", size: 30, weight: 400)

        let title = CTLineCreateWithAttributedString(NSAttributedString(
            string: "Camera unavailable",
            attributes: [
                NSAttributedString.Key(kCTFontAttributeName as String): titleFont,
                NSAttributedString.Key(kCTForegroundColorAttributeName as String): UIColor(white: 0.90, alpha: 1).cgColor
            ]
        ))
        var a1: CGFloat = 0, d1: CGFloat = 0, l1: CGFloat = 0
        let w1 = CGFloat(CTLineGetTypographicBounds(title, &a1, &d1, &l1))
        ctx.textPosition = CGPoint(x: (CGFloat(width) - w1) * 0.5, y: CGFloat(height) * 0.5 + 18)
        CTLineDraw(title, ctx)

        let sub = CTLineCreateWithAttributedString(NSAttributedString(
            string: "Point at your Mac QR code",
            attributes: [
                NSAttributedString.Key(kCTFontAttributeName as String): subFont,
                NSAttributedString.Key(kCTForegroundColorAttributeName as String): UIColor(red: 0.420, green: 0.765, blue: 0.847, alpha: 0.85).cgColor
            ]
        ))
        var a2: CGFloat = 0, d2: CGFloat = 0, l2: CGFloat = 0
        let w2 = CGFloat(CTLineGetTypographicBounds(sub, &a2, &d2, &l2))
        ctx.textPosition = CGPoint(x: (CGFloat(width) - w2) * 0.5, y: CGFloat(height) * 0.5 - 38)
        CTLineDraw(sub, ctx)

        return uploadTexture(device: device, label: "PureGpuCameraFallback", width: width, height: height, pixels: pixels)
    }

    // MARK: - Lifecycle

    @objc private func handleWillResignActive() {
        isAppActive = false
        stopCameraSession()
        metalView?.isPaused = true
    }

    @objc private func handleDidBecomeActive() {
        isAppActive = true
        if isScannerOpen {
            startCameraSessionIfAuthorized()
        }
        metalView?.isPaused = (reducedMotion && reducedFrameRendered && !isTransitioningOut && copiedAtTime == nil && !isScannerOpen)
    }
}
