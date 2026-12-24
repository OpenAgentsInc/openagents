import CoreMotion
import CoreText
import Foundation
import Metal
import MetalKit
import UIKit

/// Pure-GPU Phase 2 Pair screen (`MTKView` only — zero `WKWebView`, zero
/// `com.apple.WebKit.WebContent` process, `0 MB` WebKit RAM on cold boot).
/// Renders the Psionic `#6bc3d8` receding 3D perspective horizon grid, the
/// recessed 3D `$ psi pair` command strip (`PsionicMono-Variable.ttf` +
/// SDF copy→checkmark morph + clipboard + shimmer sweep), and the sculpted
/// 3D bevelled obsidian-glass `"Pair"` button (`PsionicSans-Variable.ttf`).
@MainActor
final class PureGpuPairViewController: UIViewController, MTKViewDelegate {
    struct Uniforms {
        var resolution: SIMD2<Float>
        var time: Float
        var press: Float
        var tilt: SIMD2<Float>
        var waveTime: Float
        var waveActive: Float
        var accentR: Float
        var accentG: Float
        var accentB: Float
        var reducedMotion: Float
        var buttonScale: Float
        var exitFade: Float
        var cmdPress: Float
        var copyMorph: Float
        var copySweep: Float
        var pad0: Float = 0
    }

    private enum ActiveHitWidget {
        case none
        case commandStrip
        case pairButton
    }

    private static let pairCommandText = "psi pair"

    var onPairTapped: (() -> Void)?

    private var metalView: MTKView?
    private var device: MTLDevice?
    private var commandQueue: MTLCommandQueue?
    private var pipelineState: MTLRenderPipelineState?
    private var pairLabelTexture: MTLTexture?
    private var cmdLabelTexture: MTLTexture?
    private let motionManager = CMMotionManager()

    private let startTime: CFTimeInterval = CACurrentMediaTime()
    private var lastFrameTime: CFTimeInterval = CACurrentMediaTime()
    private var isAppActive = true
    private var reducedMotion = false
    private var reducedFrameRendered = false

    // Spring-animated 3D tilt, Pair button press, and Command Strip copy morph
    private var touchTiltTarget: SIMD2<Float> = .zero
    private var currentTilt: SIMD2<Float> = .zero

    private var pressTarget: Float = 0
    private var currentPress: Float = 0
    private var pressVelocity: Float = 0

    private var cmdPressTarget: Float = 0
    private var currentCmdPress: Float = 0
    private var cmdPressVelocity: Float = 0

    private var copiedAtTime: CFTimeInterval?
    private var currentCopyMorph: Float = 0

    private var activeWidget: ActiveHitWidget = .none
    private var isPointerInsideActive = false
    private var activeWaveStart: CFTimeInterval?
    private var isTransitioningOut = false
    private var exitStartTime: CFTimeInterval?

    private var cmdAccessibilityElement: UIAccessibilityElement?
    private var pairAccessibilityElement: UIAccessibilityElement?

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

        if let dev,
           let lib = dev.makeDefaultLibrary(),
           let vert = lib.makeFunction(name: "pureGpuPairVertex"),
           let frag = lib.makeFunction(name: "pureGpuPairFragment")
        {
            let desc = MTLRenderPipelineDescriptor()
            desc.label = "PureGpuPairPipeline"
            desc.vertexFunction = vert
            desc.fragmentFunction = frag
            desc.colorAttachments[0].pixelFormat = .bgra8Unorm
            self.pipelineState = try? dev.makeRenderPipelineState(descriptor: desc)
            self.pairLabelTexture = Self.makePairLabelTexture(device: dev, text: "Pair")
            self.cmdLabelTexture = Self.makeCommandLabelTexture(device: dev, command: Self.pairCommandText)
        }

        if let dev, pipelineState != nil, pairLabelTexture != nil, cmdLabelTexture != nil {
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
            btn.addTarget(self, action: #selector(triggerPairFromAccessibility), for: .touchUpInside)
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
        startMotionIfEligible()
        updateAccessibilityFrames()
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        stopMotion()
        metalView?.isPaused = true
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        updateAccessibilityFrames()
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
        motionManager.stopDeviceMotionUpdates()
    }

    // MARK: - Projected World-to-Screen Hit Rects

    private func currentButtonScale() -> CGFloat {
        view.bounds.width < 430 ? 0.78 : 0.92
    }

    /// Projects a widget centered at `(0, worldY, 0)` with half-extents `(halfW, halfH)`
    /// through the matching shader camera (`ro.z = 5.45, ro.y = 0.34, ta.y = -0.02, focal = 1.92`).
    private func projectedWidgetRect(worldY: CGFloat, halfW: CGFloat, halfH: CGFloat, minHeight: CGFloat) -> CGRect {
        let vw = view.bounds.width
        let vh = view.bounds.height
        guard vw > 0, vh > 0 else { return .zero }

        let focal: CGFloat = 1.92
        let camZ: CGFloat = 5.45
        let camY: CGFloat = 0.34
        let aspect = vw / vh

        let ndcHalfW = (halfW * focal) / (camZ * aspect)
        let ndcCenterY = ((worldY - camY) * focal) / camZ + 0.06
        let ndcHalfH = (halfH * focal) / camZ

        let w = ndcHalfW * vw
        let h = max(ndcHalfH * vh, minHeight)
        let cx = vw * 0.5
        let cy = vh * (0.5 - ndcCenterY * 0.5)
        return CGRect(x: cx - w * 0.5, y: cy - h * 0.5, width: w, height: h)
    }

    private func commandStripHitRect() -> CGRect {
        let s = currentButtonScale()
        return projectedWidgetRect(worldY: 0.36, halfW: 0.96 * s, halfH: 0.23 * s, minHeight: 54)
    }

    private func pairButtonHitRect() -> CGRect {
        let s = currentButtonScale()
        return projectedWidgetRect(worldY: -0.18, halfW: 0.96 * s, halfH: 0.32 * s, minHeight: 68)
    }

    private func hitTestWidget(at pt: CGPoint) -> ActiveHitWidget {
        if commandStripHitRect().contains(pt) {
            return .commandStrip
        }
        if pairButtonHitRect().contains(pt) {
            return .pairButton
        }
        return .none
    }

    private func rect(for widget: ActiveHitWidget) -> CGRect {
        switch widget {
        case .commandStrip: return commandStripHitRect()
        case .pairButton: return pairButtonHitRect()
        case .none: return .zero
        }
    }

    private func tiltFromPoint(_ pt: CGPoint) -> SIMD2<Float> {
        guard view.bounds.width > 0, view.bounds.height > 0 else { return .zero }
        let nx = Float((pt.x / view.bounds.width) * 2.0 - 1.0)
        let ny = Float((pt.y / view.bounds.height) * 2.0 - 1.0)
        return SIMD2<Float>(max(min(nx, 1), -1), max(min(-ny, 1), -1))
    }

    // MARK: - Touch Handling

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard !isTransitioningOut, let pt = touches.first?.location(in: view) else { return }
        touchTiltTarget = tiltFromPoint(pt) * 0.85
        let hit = hitTestWidget(at: pt)
        activeWidget = hit
        isPointerInsideActive = (hit != .none)

        switch hit {
        case .pairButton:
            pressTarget = 1.0
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .commandStrip:
            cmdPressTarget = 1.0
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .none:
            break
        }

        if reducedMotion && hit != .none {
            reducedFrameRendered = false
            metalView?.draw()
        }
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard !isTransitioningOut, let pt = touches.first?.location(in: view) else { return }
        touchTiltTarget = tiltFromPoint(pt) * 0.85
        guard activeWidget != .none else { return }
        let inside = rect(for: activeWidget).contains(pt)
        if inside != isPointerInsideActive {
            isPointerInsideActive = inside
            if activeWidget == .pairButton {
                pressTarget = inside ? 1.0 : 0.0
            } else if activeWidget == .commandStrip {
                cmdPressTarget = inside ? 1.0 : 0.0
            }
        }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard !isTransitioningOut else { return }
        let widget = activeWidget
        let shouldFire = isPointerInsideActive
        activeWidget = .none
        isPointerInsideActive = false
        touchTiltTarget = .zero
        pressTarget = 0.0
        cmdPressTarget = 0.0

        guard shouldFire else { return }
        switch widget {
        case .commandStrip:
            fireCopyCommandAction()
        case .pairButton:
            firePairAction()
        case .none:
            break
        }
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
        activeWidget = .none
        isPointerInsideActive = false
        touchTiltTarget = .zero
        pressTarget = 0.0
        cmdPressTarget = 0.0
    }

    @objc private func triggerPairFromAccessibility() {
        firePairAction()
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

    private func firePairAction() {
        guard !isTransitioningOut else { return }
        isTransitioningOut = true
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        activeWaveStart = CACurrentMediaTime()
        exitStartTime = CACurrentMediaTime()
        currentPress = 1.0
        pressTarget = 0.0
        metalView?.isPaused = false

        let delay: TimeInterval = reducedMotion ? 0.08 : 0.34
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
            self?.onPairTapped?()
        }
    }

    // MARK: - Accessibility

    private func setupAccessibility() {
        let cmdEl = UIAccessibilityElement(accessibilityContainer: view)
        cmdEl.accessibilityLabel = "Copy command: \(Self.pairCommandText)"
        cmdEl.accessibilityHint = "Copies the terminal pairing command to clipboard"
        cmdEl.accessibilityTraits = .button

        let pairEl = UIAccessibilityElement(accessibilityContainer: view)
        pairEl.accessibilityLabel = "Pair"
        pairEl.accessibilityHint = "Connect your Mac to Psionic Code"
        pairEl.accessibilityTraits = .button

        cmdAccessibilityElement = cmdEl
        pairAccessibilityElement = pairEl
        view.accessibilityElements = [cmdEl, pairEl]
        updateAccessibilityFrames()
    }

    private func updateAccessibilityFrames() {
        cmdAccessibilityElement?.accessibilityFrameInContainerSpace = commandStripHitRect()
        pairAccessibilityElement?.accessibilityFrameInContainerSpace = pairButtonHitRect()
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
              let pairLabelTexture,
              let cmdLabelTexture,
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

        // Spring-damped Pair button press depth
        let stiffness: Float = 260.0
        let damping: Float = 20.0
        let accel = stiffness * (pressTarget - currentPress) - damping * pressVelocity
        pressVelocity += accel * dt
        currentPress = max(min(currentPress + pressVelocity * dt, 1.25), -0.1)

        // Spring-damped Command Strip press depth
        let cmdAccel = stiffness * (cmdPressTarget - currentCmdPress) - damping * cmdPressVelocity
        cmdPressVelocity += cmdAccel * dt
        currentCmdPress = max(min(currentCmdPress + cmdPressVelocity * dt, 1.25), -0.1)

        // Smooth copy → checkmark morph + left-to-right shimmer sweep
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

        // Blend CoreMotion device attitude with touch drag
        var motionTilt = SIMD2<Float>.zero
        if let attitude = motionManager.deviceMotion?.attitude, !reducedMotion {
            let roll = Float(max(min(attitude.roll, 0.55), -0.55)) / 0.55
            let pitch = Float(max(min(attitude.pitch - 0.55, 0.55), -0.55)) / 0.55
            motionTilt = SIMD2<Float>(roll, -pitch) * 0.7
        }
        let targetTilt = SIMD2<Float>(
            max(min(motionTilt.x + touchTiltTarget.x, 1.0), -1.0),
            max(min(motionTilt.y + touchTiltTarget.y, 1.0), -1.0)
        )
        currentTilt = simd_mix(currentTilt, targetTilt, SIMD2<Float>(repeating: min(dt * 9.0, 1.0)))

        var waveTime: Float = 0
        var waveActive: Float = 0
        if let ws = activeWaveStart {
            waveTime = Float(now - ws)
            waveActive = waveTime < 1.6 ? 1.0 : 0.0
        }

        var exitFade: Float = 0
        if let es = exitStartTime {
            let e = Float(now - es)
            exitFade = reducedMotion ? min(e / 0.08, 1.0) : max(min((e - 0.14) / 0.22, 1.0), 0.0)
        }

        let dSize = view.drawableSize
        var uniforms = Uniforms(
            resolution: SIMD2<Float>(Float(max(dSize.width, 1)), Float(max(dSize.height, 1))),
            time: Float(now - startTime),
            press: max(currentPress, 0.0),
            tilt: currentTilt,
            waveTime: waveTime,
            waveActive: waveActive,
            accentR: 0.420, // Psionic theme ice-blue #6bc3d8
            accentG: 0.765,
            accentB: 0.847,
            reducedMotion: reducedMotion ? 1.0 : 0.0,
            buttonScale: Float(currentButtonScale()),
            exitFade: exitFade,
            cmdPress: max(currentCmdPress, 0.0),
            copyMorph: currentCopyMorph,
            copySweep: copySweep
        )

        encoder.setRenderPipelineState(pipelineState)
        encoder.setFragmentBytes(&uniforms, length: MemoryLayout<Uniforms>.stride, index: 0)
        encoder.setFragmentTexture(pairLabelTexture, index: 0)
        encoder.setFragmentTexture(cmdLabelTexture, index: 1)
        encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        encoder.endEncoding()

        commandBuffer.present(drawable)
        commandBuffer.commit()

        if reducedMotion && !isTransitioningOut && copiedAtTime == nil {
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
            let wghtTag = NSNumber(value: 0x77676874 as UInt32) // 'wght'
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
        tex.replace(
            region: MTLRegionMake2D(0, 0, width, height),
            mipmapLevel: 0,
            withBytes: pixels,
            bytesPerRow: width * 4
        )
        return tex
    }

    private static func makePairLabelTexture(device: MTLDevice, text: String) -> MTLTexture? {
        let width = 1024
        let height = 280
        var pixels = [UInt8](repeating: 0, count: width * height * 4)
        guard let ctx = makeBitmapContext(width: width, height: height, pixels: &pixels) else { return nil }

        let font = makeBundledVariableFont(
            resource: "PsionicSans-Variable",
            fallback: "HelveticaNeue-Medium",
            size: 138,
            weight: 550
        )
        let attrs: [NSAttributedString.Key: Any] = [
            NSAttributedString.Key(kCTFontAttributeName as String): font,
            NSAttributedString.Key(kCTForegroundColorAttributeName as String): UIColor.white.cgColor,
            NSAttributedString.Key(kCTKernAttributeName as String): -1.5
        ]
        let line = CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: attrs))
        var ascent: CGFloat = 0
        var descent: CGFloat = 0
        var leading: CGFloat = 0
        let textWidth = CGFloat(CTLineGetTypographicBounds(line, &ascent, &descent, &leading))
        ctx.textPosition = CGPoint(
            x: (CGFloat(width) - textWidth) * 0.5,
            y: (CGFloat(height) - (ascent + descent)) * 0.5 + descent
        )
        CTLineDraw(line, ctx)
        return uploadTexture(device: device, label: "PureGpuPairLabelTexture", width: width, height: height, pixels: pixels)
    }

    private static func makeCommandLabelTexture(device: MTLDevice, command: String) -> MTLTexture? {
        let width = 1024
        let height = 200
        var pixels = [UInt8](repeating: 0, count: width * height * 4)
        guard let ctx = makeBitmapContext(width: width, height: height, pixels: &pixels) else { return nil }

        let font = makeBundledVariableFont(
            resource: "PsionicMono-Variable",
            fallback: "Menlo-Regular",
            size: 74,
            weight: 450
        )
        let promptColor = UIColor(red: 0.463, green: 0.463, blue: 0.494, alpha: 1.0).cgColor // --oa-ink-muted #76767e
        let codeColor = UIColor(red: 0.420, green: 0.765, blue: 0.847, alpha: 1.0).cgColor   // Psionic #6bc3d8

        let full = NSMutableAttributedString(
            string: "$ ",
            attributes: [
                NSAttributedString.Key(kCTFontAttributeName as String): font,
                NSAttributedString.Key(kCTForegroundColorAttributeName as String): promptColor
            ]
        )
        full.append(
            NSAttributedString(
                string: command,
                attributes: [
                    NSAttributedString.Key(kCTFontAttributeName as String): font,
                    NSAttributedString.Key(kCTForegroundColorAttributeName as String): codeColor
                ]
            )
        )

        let line = CTLineCreateWithAttributedString(full)
        var ascent: CGFloat = 0
        var descent: CGFloat = 0
        var leading: CGFloat = 0
        _ = CTLineGetTypographicBounds(line, &ascent, &descent, &leading)
        ctx.textPosition = CGPoint(
            x: 68,
            y: (CGFloat(height) - (ascent + descent)) * 0.5 + descent
        )
        CTLineDraw(line, ctx)
        return uploadTexture(device: device, label: "PureGpuCmdLabelTexture", width: width, height: height, pixels: pixels)
    }

    // MARK: - Lifecycle & Motion

    @objc private func handleWillResignActive() {
        isAppActive = false
        stopMotion()
        metalView?.isPaused = true
    }

    @objc private func handleDidBecomeActive() {
        isAppActive = true
        if !isTransitioningOut {
            startMotionIfEligible()
        }
        metalView?.isPaused = (reducedMotion && reducedFrameRendered && !isTransitioningOut && copiedAtTime == nil)
    }

    private func startMotionIfEligible() {
        guard !reducedMotion,
              isAppActive,
              motionManager.isDeviceMotionAvailable,
              !motionManager.isDeviceMotionActive
        else {
            return
        }
        motionManager.deviceMotionUpdateInterval = 1.0 / 60.0
        motionManager.startDeviceMotionUpdates()
    }

    private func stopMotion() {
        if motionManager.isDeviceMotionActive {
            motionManager.stopDeviceMotionUpdates()
        }
    }
}
