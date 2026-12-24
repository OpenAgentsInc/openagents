import CoreMotion
import CoreText
import Foundation
import Metal
import MetalKit
import UIKit

/// Pure-GPU Phase 1 Pair screen (`MTKView` only — zero `WKWebView`, zero
/// `com.apple.WebKit.WebContent` process, `0 MB` WebKit RAM on cold boot).
/// Renders the Psionic `#6bc3d8` receding 3D perspective horizon grid and one
/// sculpted 3D bevelled obsidian-glass `"Pair"` button with spring press physics,
/// CoreMotion + touch tilt parallax, 3×-Retina CoreText label texture, haptics,
/// and a mirrored VoiceOver `UIAccessibilityElement`.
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
        var pad0: Float = 0
        var pad1: Float = 0
    }

    var onPairTapped: (() -> Void)?

    private var metalView: MTKView?
    private var device: MTLDevice?
    private var commandQueue: MTLCommandQueue?
    private var pipelineState: MTLRenderPipelineState?
    private var labelTexture: MTLTexture?
    private let motionManager = CMMotionManager()

    private let startTime: CFTimeInterval = CACurrentMediaTime()
    private var lastFrameTime: CFTimeInterval = CACurrentMediaTime()
    private var isAppActive = true
    private var reducedMotion = false
    private var reducedFrameRendered = false

    // Spring-animated 3D tilt & press state
    private var touchTiltTarget: SIMD2<Float> = .zero
    private var currentTilt: SIMD2<Float> = .zero
    private var pressTarget: Float = 0
    private var currentPress: Float = 0
    private var pressVelocity: Float = 0
    private var isPointerInsideButton = false
    private var activeWaveStart: CFTimeInterval?
    private var isTransitioningOut = false
    private var exitStartTime: CFTimeInterval?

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
            self.labelTexture = Self.makeLabelTexture(device: dev, text: "Pair")
        }

        if let dev, pipelineState != nil, labelTexture != nil {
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
            // Emergency fallback if Metal library is unavailable.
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
        updateAccessibilityFrame()
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        stopMotion()
        metalView?.isPaused = true
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        updateAccessibilityFrame()
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
        motionManager.stopDeviceMotionUpdates()
    }

    // MARK: - Touch & Hit Testing

    private func buttonHitRect() -> CGRect {
        let w = min(max(view.bounds.width * 0.60, 196), 256)
        let h: CGFloat = 88
        return CGRect(
            x: (view.bounds.width - w) * 0.5,
            y: (view.bounds.height - h) * 0.5,
            width: w,
            height: h
        )
    }

    private func tiltFromPoint(_ pt: CGPoint) -> SIMD2<Float> {
        guard view.bounds.width > 0, view.bounds.height > 0 else { return .zero }
        let nx = Float((pt.x / view.bounds.width) * 2.0 - 1.0)
        let ny = Float((pt.y / view.bounds.height) * 2.0 - 1.0)
        return SIMD2<Float>(max(min(nx, 1), -1), max(min(-ny, 1), -1))
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard !isTransitioningOut, let pt = touches.first?.location(in: view) else { return }
        touchTiltTarget = tiltFromPoint(pt) * 0.85
        let inside = buttonHitRect().contains(pt)
        isPointerInsideButton = inside
        if inside {
            pressTarget = 1.0
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            if reducedMotion {
                reducedFrameRendered = false
                metalView?.draw()
            }
        }
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard !isTransitioningOut, let pt = touches.first?.location(in: view) else { return }
        touchTiltTarget = tiltFromPoint(pt) * 0.85
        let inside = buttonHitRect().contains(pt)
        if inside != isPointerInsideButton {
            isPointerInsideButton = inside
            pressTarget = inside ? 1.0 : 0.0
        }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard !isTransitioningOut else { return }
        let shouldFire = isPointerInsideButton
        isPointerInsideButton = false
        touchTiltTarget = .zero
        pressTarget = 0.0
        if shouldFire {
            firePairAction()
        }
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
        isPointerInsideButton = false
        touchTiltTarget = .zero
        pressTarget = 0.0
    }

    @objc private func triggerPairFromAccessibility() {
        firePairAction()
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
        let el = UIAccessibilityElement(accessibilityContainer: view)
        el.accessibilityLabel = "Pair"
        el.accessibilityHint = "Connect your Mac to Psionic Code"
        el.accessibilityTraits = .button
        pairAccessibilityElement = el
        view.accessibilityElements = [el]
        updateAccessibilityFrame()
    }

    private func updateAccessibilityFrame() {
        guard let el = pairAccessibilityElement else { return }
        el.accessibilityFrameInContainerSpace = buttonHitRect()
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
              let labelTexture,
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

        // Spring-damped button press depth
        let stiffness: Float = 260.0
        let damping: Float = 20.0
        let accel = stiffness * (pressTarget - currentPress) - damping * pressVelocity
        pressVelocity += accel * dt
        currentPress = max(min(currentPress + pressVelocity * dt, 1.25), -0.1)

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
        let buttonScale: Float = view.bounds.width < 430 ? 0.78 : 0.92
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
            buttonScale: buttonScale,
            exitFade: exitFade
        )

        encoder.setRenderPipelineState(pipelineState)
        encoder.setFragmentBytes(&uniforms, length: MemoryLayout<Uniforms>.stride, index: 0)
        encoder.setFragmentTexture(labelTexture, index: 0)
        encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        encoder.endEncoding()

        commandBuffer.present(drawable)
        commandBuffer.commit()

        if reducedMotion && !isTransitioningOut {
            reducedFrameRendered = true
            view.isPaused = true
        }
    }

    // MARK: - CoreText 3×-Retina Label Texture (Psionic Sans)

    private static func makePsionicSansFont(size: CGFloat, weight: Double) -> CTFont {
        if let url = Bundle.main.url(forResource: "PsionicSans-Variable", withExtension: "ttf"),
           let descs = CTFontManagerCreateFontDescriptorsFromURL(url as CFURL) as? [CTFontDescriptor],
           let baseDesc = descs.first
        {
            // OpenType 'wght' axis tag = 0x77676874
            let wghtTag = NSNumber(value: 0x77676874 as UInt32)
            let variedDesc = CTFontDescriptorCreateCopyWithVariation(baseDesc, wghtTag, CGFloat(weight))
            return CTFontCreateWithFontDescriptor(variedDesc, size, nil)
        }
        assertionFailure("PsionicSans-Variable.ttf missing from app bundle")
        return CTFontCreateWithName("HelveticaNeue-Medium" as CFString, size, nil)
    }

    private static func makeLabelTexture(device: MTLDevice, text: String) -> MTLTexture? {
        let width = 1024
        let height = 352
        let bytesPerRow = width * 4
        var pixels = [UInt8](repeating: 0, count: bytesPerRow * height)

        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
              let ctx = CGContext(
                  data: &pixels,
                  width: width,
                  height: height,
                  bitsPerComponent: 8,
                  bytesPerRow: bytesPerRow,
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

        let font = makePsionicSansFont(size: 162, weight: 550)
        let attrs: [NSAttributedString.Key: Any] = [
            NSAttributedString.Key(kCTFontAttributeName as String): font,
            NSAttributedString.Key(kCTForegroundColorAttributeName as String): UIColor.white.cgColor,
            NSAttributedString.Key(kCTKernAttributeName as String): -1.5
        ]
        let attrStr = NSAttributedString(string: text, attributes: attrs)
        let line = CTLineCreateWithAttributedString(attrStr)
        var ascent: CGFloat = 0
        var descent: CGFloat = 0
        var leading: CGFloat = 0
        let textWidth = CGFloat(CTLineGetTypographicBounds(line, &ascent, &descent, &leading))
        let x = (CGFloat(width) - textWidth) * 0.5
        let y = (CGFloat(height) - (ascent + descent)) * 0.5 + descent

        ctx.textPosition = CGPoint(x: x, y: y)
        CTLineDraw(line, ctx)

        let desc = MTLTextureDescriptor.texture2DDescriptor(
            pixelFormat: .rgba8Unorm,
            width: width,
            height: height,
            mipmapped: false
        )
        desc.usage = .shaderRead
        guard let tex = device.makeTexture(descriptor: desc) else { return nil }
        tex.label = "PureGpuPairLabelTexture"
        tex.replace(
            region: MTLRegionMake2D(0, 0, width, height),
            mipmapLevel: 0,
            withBytes: pixels,
            bytesPerRow: bytesPerRow
        )
        return tex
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
        metalView?.isPaused = (reducedMotion && reducedFrameRendered && !isTransitioningOut)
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
