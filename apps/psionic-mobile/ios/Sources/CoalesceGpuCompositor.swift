import CoreMotion
import CoreVideo
import Foundation
import IOSurface
import Metal
import MetalKit
import UIKit

/// Coalesce Tier 2 zero-copy native iOS Metal underlay compositor (`#15056`, `SPEC.md` §2.5.2).
///
/// Renders beneath a transparent `WKWebView` (`isOpaque = false`) over theme-matched root ground
/// (`#000000` Darklit/Psionic, `#030303` Arcade) with:
/// - Generalized `SyncRect` hardware `MTLScissorRect` + `MTLViewport` clipping beneath HTML
///   `InspectorCard`, `RingGlyph`, and `SciFiFrame` overlays.
/// - Zero-copy `CVPixelBuffer` (`CVMetalTextureCache` / `IOSurface`) and `MTLBuffer` (`bytesNoCopy`)
///   vision/camera feed binding (`0` CPU/IPC pixel copies).
/// - Immediate `gpuSubmissionGate` suspension when `visible == false` or app enters background.
@MainActor
final class CoalesceGpuCompositor: NSObject, MTKViewDelegate {
    struct Uniforms {
        var resolution: SIMD2<Float>
        var time: Float
        var intensity: Float
        var tilt: SIMD2<Float>
        var accentR: Float
        var accentG: Float
        var accentB: Float
        var reducedMotion: Float
        var hasFeedTexture: Float = 0
        var groundLuma: Float = 0
    }

    struct SyncRect: Equatable {
        var surfaceId: String
        var x: Double
        var y: Double
        var width: Double
        var height: Double
        var clipX: Double
        var clipY: Double
        var clipW: Double
        var clipH: Double
        var dpr: Double
        var visible: Bool
    }

    enum ThemeGround: String {
        case darklit
        case psionic
        case arcade

        var lumaFloat: Float {
            switch self {
            case .darklit, .psionic:
                return 0.0
            case .arcade:
                return 3.0 / 255.0
            }
        }

        var uiColor: UIColor {
            let v = CGFloat(lumaFloat)
            return UIColor(red: v, green: v, blue: v, alpha: 1.0)
        }

        var clearColor: MTLClearColor {
            let v = Double(lumaFloat)
            return MTLClearColor(red: v, green: v, blue: v, alpha: 1.0)
        }
    }

    enum Scene: String {
        case none
        case psionicPair = "psionic-pair"
        case visionPreview = "psionic.visionPreview"
        case worldsViewport = "worlds.viewport"
        case backdrop = "backdrop"
    }

    let metalView: MTKView?
    private let device: MTLDevice?
    private let commandQueue: MTLCommandQueue?
    private let pipelineState: MTLRenderPipelineState?
    private var textureCache: CVMetalTextureCache?
    private let motionManager = CMMotionManager()
    private weak var attachedHostView: UIView?
    private weak var attachedWebView: UIView?

    private(set) var isAvailable: Bool = false
    private(set) var activeSurfaceId: String = "pair-backdrop"
    private(set) var activeScene: Scene = .none
    private(set) var isSurfaceVisible: Bool = false
    private(set) var gpuSubmissionGate: Bool = false
    private(set) var themeGround: ThemeGround = .darklit
    private(set) var activeSyncRect: SyncRect?
    private(set) var lastScissorRect: MTLScissorRect = MTLScissorRect(x: 0, y: 0, width: 0, height: 0)
    private(set) var lastViewport: MTLViewport = MTLViewport(originX: 0, originY: 0, width: 0, height: 0, znear: 0, zfar: 1)
    private(set) var rejectedFrameAdmissions: Int = 0

    // Zero-copy feed state & telemetry (`0` CPU pixel copies)
    private var retainedCvTexture: CVMetalTexture?
    private(set) var activeFeedTexture: MTLTexture?
    private var retainedSharedBuffer: MTLBuffer?
    private var dummyFallbackTexture: MTLTexture?
    private(set) var zeroCopyFrameImports: Int = 0
    private(set) var cpuPixelCopyCount: Int = 0
    private(set) var submittedFrameCount: Int = 0

    private var targetIntensity: Float = 0.0
    private var currentIntensity: Float = 0.0
    private var accentColor: SIMD3<Float> = SIMD3<Float>(0.420, 0.765, 0.847)
    private var reducedMotion: Bool = false
    private var startTime: CFTimeInterval = CACurrentMediaTime()
    private var currentTilt: SIMD2<Float> = .zero
    private var isAppActive: Bool = true
    private var reducedFrameRendered: Bool = false

    var onAvailabilityChanged: ((Bool) -> Void)?

    override init() {
        let dev = MTLCreateSystemDefaultDevice()
        self.device = dev
        self.commandQueue = dev?.makeCommandQueue()

        if let dev {
            var cache: CVMetalTextureCache?
            CVMetalTextureCacheCreate(kCFAllocatorDefault, nil, dev, nil, &cache)
            self.textureCache = cache

            let dummyDesc = MTLTextureDescriptor.texture2DDescriptor(
                pixelFormat: .bgra8Unorm,
                width: 1,
                height: 1,
                mipmapped: false
            )
            dummyDesc.usage = [.shaderRead]
            self.dummyFallbackTexture = dev.makeTexture(descriptor: dummyDesc)
        }

        if let dev,
           let lib = dev.makeDefaultLibrary(),
           let vert = lib.makeFunction(name: "psionicBackdropVertex"),
           let frag = lib.makeFunction(name: "psionicBackdropFragment")
        {
            let desc = MTLRenderPipelineDescriptor()
            desc.label = "CoalescePsionicBackdropPipeline"
            desc.vertexFunction = vert
            desc.fragmentFunction = frag
            desc.colorAttachments[0].pixelFormat = .bgra8Unorm
            self.pipelineState = try? dev.makeRenderPipelineState(descriptor: desc)
        } else {
            self.pipelineState = nil
        }

        if let dev, self.pipelineState != nil {
            let mtk = MTKView(frame: .zero, device: dev)
            mtk.translatesAutoresizingMaskIntoConstraints = false
            mtk.colorPixelFormat = .bgra8Unorm
            mtk.clearColor = ThemeGround.darklit.clearColor
            mtk.isOpaque = true
            mtk.framebufferOnly = true
            mtk.enableSetNeedsDisplay = false
            mtk.isPaused = true
            mtk.isHidden = true
            mtk.isUserInteractionEnabled = false
            self.metalView = mtk
            self.isAvailable = true
        } else {
            self.metalView = nil
            self.isAvailable = false
        }

        super.init()

        if let mtk = self.metalView {
            mtk.delegate = self
            mtk.preferredFramesPerSecond = preferredRefreshRate()
        }

        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleWillResignActive),
            name: UIApplication.willResignActiveNotification,
            object: nil
        )
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleWillResignActive),
            name: UIApplication.didEnterBackgroundNotification,
            object: nil
        )
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleDidBecomeActive),
            name: UIApplication.didBecomeActiveNotification,
            object: nil
        )
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
        motionManager.stopDeviceMotionUpdates()
    }

    func attach(behind subview: UIView, in hostView: UIView, theme: ThemeGround = .darklit) {
        self.attachedHostView = hostView
        self.attachedWebView = subview
        setThemeGround(theme)
        subview.isOpaque = false
        subview.backgroundColor = .clear
        guard let mtk = metalView else { return }
        if mtk.superview !== hostView {
            mtk.removeFromSuperview()
            hostView.insertSubview(mtk, belowSubview: subview)
            NSLayoutConstraint.activate([
                mtk.leadingAnchor.constraint(equalTo: hostView.leadingAnchor),
                mtk.trailingAnchor.constraint(equalTo: hostView.trailingAnchor),
                mtk.topAnchor.constraint(equalTo: hostView.topAnchor),
                mtk.bottomAnchor.constraint(equalTo: hostView.bottomAnchor)
            ])
        }
    }

    func setThemeGround(_ theme: ThemeGround) {
        themeGround = theme
        attachedHostView?.backgroundColor = theme.uiColor
        metalView?.clearColor = theme.clearColor
    }

    func setSubmissionGate(_ allowed: Bool) {
        if !allowed {
            isAppActive = false
            gpuSubmissionGate = false
            stopMotion()
            metalView?.isPaused = true
        } else {
            isAppActive = true
            gpuSubmissionGate = isSurfaceVisible && isAvailable
            updatePauseState()
        }
    }

    @discardableResult
    func configure(
        surfaceId: String,
        sceneRaw: String,
        visible: Bool,
        intensity: Float?,
        reducedMotion: Bool?,
        accentRgb: SIMD3<Float>?
    ) -> Bool {
        if !visible,
           isSurfaceVisible,
           !activeSurfaceId.isEmpty,
           surfaceId != activeSurfaceId,
           surfaceId != "*"
        {
            return isAvailable
        }
        activeSurfaceId = visible ? surfaceId : ""
        let parsedScene = Scene(rawValue: sceneRaw) ?? (visible && sceneRaw != "none" ? .psionicPair : .none)
        activeScene = visible ? parsedScene : .none
        isSurfaceVisible = visible && activeScene != .none && isAvailable
        gpuSubmissionGate = isAppActive && isSurfaceVisible

        if let reducedMotion {
            self.reducedMotion = reducedMotion
        } else {
            self.reducedMotion = UIAccessibility.isReduceMotionEnabled
        }

        if let accentRgb {
            self.accentColor = SIMD3<Float>(
                min(max(accentRgb.x, 0), 1),
                min(max(accentRgb.y, 0), 1),
                min(max(accentRgb.z, 0), 1)
            )
            // Arcade cyan [0.357, 0.776, 0.878] vs Darklit/Psionic #000000 ground
            if abs(accentRgb.x - 0.357) < 0.03 && abs(accentRgb.z - 0.878) < 0.03 {
                setThemeGround(.arcade)
            } else {
                setThemeGround(.psionic)
            }
        }

        let clampedIntensity = min(max(intensity ?? 1.0, 0.0), 1.0)
        targetIntensity = isSurfaceVisible ? clampedIntensity : 0.0
        currentIntensity = isSurfaceVisible ? max(currentIntensity, clampedIntensity) : 0.0
        reducedFrameRendered = false

        if isSurfaceVisible {
            metalView?.isHidden = false
            startMotionIfEligible()
            updatePauseState()
            if self.reducedMotion {
                metalView?.draw()
            }
            onAvailabilityChanged?(true)
        } else {
            // Immediate halt when `visible == false` (`0` wasted background GPU frames)
            stopMotion()
            activeSyncRect = nil
            metalView?.layer.mask = nil
            metalView?.isPaused = true
            metalView?.isHidden = true
            onAvailabilityChanged?(false)
        }

        return isAvailable
    }

    /// Generalized `syncRect` updating `CAMetalLayer` mask + hardware `MTLScissorRect` in lockstep.
    func syncRect(_ rect: SyncRect) {
        activeSurfaceId = rect.surfaceId
        activeSyncRect = rect

        let clippedVisible = rect.visible && rect.width > 0 && rect.height > 0 && rect.clipW > 0 && rect.clipH > 0
        if !clippedVisible {
            isSurfaceVisible = false
            gpuSubmissionGate = false
            stopMotion()
            metalView?.layer.mask = nil
            metalView?.isPaused = true
            metalView?.isHidden = true
            return
        }

        if activeScene == .none {
            activeScene = .psionicPair
        }
        isSurfaceVisible = isAvailable
        gpuSubmissionGate = isAppActive && isSurfaceVisible

        if let mtk = metalView {
            let maskLayer = CAShapeLayer()
            maskLayer.path = CGPath(
                rect: CGRect(x: rect.clipX, y: rect.clipY, width: rect.clipW, height: rect.clipH),
                transform: nil
            )
            mtk.layer.mask = maskLayer
            mtk.isHidden = false
            updatePauseState()
        }
    }

    /// Evaluates `#authority` `@coax/gpu/{frame,registry}.coax` (`rf_begin` + `rf_pass` + `rr_buffer_words`)
    /// frame/upload admission via `pmc_admit_gpu_underlay_frame`.
    func admitFrameUpload(
        drawCalls: Int32 = 1,
        uploadBytes: Int64,
        maxDraws: Int32 = 8,
        maxUploadBytes: Int64 = 268_435_456
    ) -> Bool {
        let ok = pmc_admit_gpu_underlay_frame(drawCalls, uploadBytes, maxDraws, maxUploadBytes)
        if !ok {
            rejectedFrameAdmissions += 1
        }
        return ok
    }

    /// Computes full-element `MTLViewport` independent of scissor `clipX..clipH` so scrolled cutouts never squish.
    func computeViewport(drawableWidth: Int, drawableHeight: Int, scissor: MTLScissorRect) -> MTLViewport {
        if let sr = activeSyncRect, sr.width > 0, sr.height > 0 {
            let scale = sr.dpr.isFinite && sr.dpr > 0 ? max(1.0, sr.dpr) : 1.0
            return MTLViewport(
                originX: sr.x * scale,
                originY: sr.y * scale,
                width: max(1.0, sr.width * scale),
                height: max(1.0, sr.height * scale),
                znear: 0.0,
                zfar: 1.0
            )
        }
        return MTLViewport(
            originX: Double(scissor.x),
            originY: Double(scissor.y),
            width: Double(max(1, min(drawableWidth, scissor.width))),
            height: Double(max(1, min(drawableHeight, scissor.height))),
            znear: 0.0,
            zfar: 1.0
        )
    }

    /// Computes clamped physical-pixel `MTLScissorRect` from `SyncRect` or `CAShapeLayer` mask.
    func computeScissorRect(drawableWidth: Int, drawableHeight: Int) -> MTLScissorRect {
        let maxW = max(1, drawableWidth)
        let maxH = max(1, drawableHeight)

        if let sr = activeSyncRect {
            let scale = sr.dpr.isFinite && sr.dpr > 0 ? max(1.0, sr.dpr) : 1.0
            let sx = max(0, min(maxW - 1, Int((sr.clipX * scale).rounded(.down))))
            let sy = max(0, min(maxH - 1, Int((sr.clipY * scale).rounded(.down))))
            let ex = max(sx + 1, min(maxW, Int(((sr.clipX + sr.clipW) * scale).rounded(.up))))
            let ey = max(sy + 1, min(maxH, Int(((sr.clipY + sr.clipH) * scale).rounded(.up))))
            return MTLScissorRect(x: sx, y: sy, width: max(1, ex - sx), height: max(1, ey - sy))
        }

        if let mtk = metalView,
           let shapeMask = mtk.layer.mask as? CAShapeLayer,
           let bbox = shapeMask.path?.boundingBoxOfPath,
           !bbox.isEmpty,
           bbox.width > 0,
           bbox.height > 0
        {
            let scale = max(1.0, Double(mtk.contentScaleFactor))
            let sx = max(0, min(maxW - 1, Int((Double(bbox.minX) * scale).rounded(.down))))
            let sy = max(0, min(maxH - 1, Int((Double(bbox.minY) * scale).rounded(.down))))
            let ex = max(sx + 1, min(maxW, Int((Double(bbox.maxX) * scale).rounded(.up))))
            let ey = max(sy + 1, min(maxH, Int((Double(bbox.maxY) * scale).rounded(.up))))
            return MTLScissorRect(x: sx, y: sy, width: max(1, ex - sx), height: max(1, ey - sy))
        }

        return MTLScissorRect(x: 0, y: 0, width: maxW, height: maxH)
    }

    /// Binds a `CVPixelBuffer` (`IOSurface`-backed camera or `qwen4-vision` frame) directly as an
    /// `MTLTexture` with ZERO CPU/IPC pixel copies (`cpuPixelCopyCount == 0`).
    @discardableResult
    func bindZeroCopyPixelBuffer(_ pixelBuffer: CVPixelBuffer) -> Bool {
        guard let dev = device else { return false }
        let width = CVPixelBufferGetWidth(pixelBuffer)
        let height = CVPixelBufferGetHeight(pixelBuffer)
        guard width > 0, height > 0 else { return false }
        let texBytes = Int64(width) * Int64(height) * 4
        guard admitFrameUpload(drawCalls: 1, uploadBytes: texBytes) else { return false }

        if let cache = textureCache {
            var cvTex: CVMetalTexture?
            let status = CVMetalTextureCacheCreateTextureFromImage(
                kCFAllocatorDefault,
                cache,
                pixelBuffer,
                nil,
                .bgra8Unorm,
                width,
                height,
                0,
                &cvTex
            )
            if status == kCVReturnSuccess, let cvTex, let mtlTex = CVMetalTextureGetTexture(cvTex) {
                self.retainedCvTexture = cvTex
                self.activeFeedTexture = mtlTex
                self.zeroCopyFrameImports += 1
                return true
            }
        }

        if let ioSurface = CVPixelBufferGetIOSurface(pixelBuffer)?.takeUnretainedValue() {
            let desc = MTLTextureDescriptor.texture2DDescriptor(
                pixelFormat: .bgra8Unorm,
                width: width,
                height: height,
                mipmapped: false
            )
            desc.usage = [.shaderRead]
            desc.storageMode = .shared
            if let mtlTex = dev.makeTexture(descriptor: desc, iosurface: ioSurface, plane: 0) {
                self.retainedCvTexture = nil
                self.activeFeedTexture = mtlTex
                self.zeroCopyFrameImports += 1
                return true
            }
        }

        return false
    }

    /// Binds an existing `MTLBuffer` (`PmBuffer` or `bytesNoCopy` slab) directly as a linear `MTLTexture`
    /// with ZERO CPU byte copies.
    @discardableResult
    func bindZeroCopyMetalBuffer(
        _ sharedBuf: MTLBuffer,
        width: Int,
        height: Int,
        bytesPerRow: Int
    ) -> Bool {
        guard let dev = device, width > 0, height > 0 else {
            return false
        }
        let minRowAlign = max(4, dev.minimumLinearTextureAlignment(for: .bgra8Unorm))
        guard bytesPerRow >= width * 4,
              bytesPerRow % minRowAlign == 0,
              sharedBuf.length >= bytesPerRow * height,
              admitFrameUpload(drawCalls: 1, uploadBytes: Int64(bytesPerRow) * Int64(height))
        else {
            return false
        }
        let desc = MTLTextureDescriptor.texture2DDescriptor(
            pixelFormat: .bgra8Unorm,
            width: width,
            height: height,
            mipmapped: false
        )
        desc.usage = [.shaderRead]
        #if targetEnvironment(simulator)
        // `MTLSimBuffer` forbids `newTextureWithDescriptor` on `.storageModeShared` buffers in
        // Simulator (`MTLSimBuffer.mm:271`); DMA-blit directly on GPU from the `bytesNoCopy`
        // `MTLBuffer` into a `.private` texture with 0 CPU byte copies.
        desc.storageMode = .private
        guard let tex = dev.makeTexture(descriptor: desc),
              let cmdQueue = commandQueue,
              let cmdBuf = cmdQueue.makeCommandBuffer(),
              let blit = cmdBuf.makeBlitCommandEncoder()
        else {
            return false
        }
        blit.copy(
            from: sharedBuf,
            sourceOffset: 0,
            sourceBytesPerRow: bytesPerRow,
            sourceBytesPerImage: bytesPerRow * height,
            sourceSize: MTLSize(width: width, height: height, depth: 1),
            to: tex,
            destinationSlice: 0,
            destinationLevel: 0,
            destinationOrigin: MTLOrigin(x: 0, y: 0, z: 0)
        )
        blit.endEncoding()
        cmdBuf.commit()
        #else
        desc.resourceOptions = sharedBuf.resourceOptions
        desc.storageMode = sharedBuf.storageMode
        desc.cpuCacheMode = sharedBuf.cpuCacheMode
        guard let tex = sharedBuf.makeTexture(descriptor: desc, offset: 0, bytesPerRow: bytesPerRow) else {
            return false
        }
        #endif
        self.retainedCvTexture = nil
        self.retainedSharedBuffer = sharedBuf
        self.activeFeedTexture = tex
        self.zeroCopyFrameImports += 1
        return true
    }

    /// Binds a Mach VM page-aligned shared-memory `PmBuffer` (`mmap` / `vm_allocate`, `bytesNoCopy`)
    /// directly into a linear `MTLTexture` with ZERO CPU byte copies.
    @discardableResult
    func bindZeroCopySharedBuffer(
        pointer: UnsafeMutableRawPointer,
        byteLength: Int,
        width: Int,
        height: Int,
        bytesPerRow: Int,
        deallocator: ((UnsafeMutableRawPointer, Int) -> Void)? = nil
    ) -> Bool {
        let pageSize = max(4096, Int(getpagesize()))
        guard let dev = device,
              Int(bitPattern: pointer) % pageSize == 0,
              byteLength > 0,
              byteLength % pageSize == 0
        else {
            return false
        }
        let buf: MTLBuffer?
        if let deallocator {
            buf = dev.makeBuffer(
                bytesNoCopy: pointer,
                length: byteLength,
                options: .storageModeShared,
                deallocator: deallocator
            )
        } else {
            buf = dev.makeBuffer(
                bytesNoCopy: pointer,
                length: byteLength,
                options: .storageModeShared,
                deallocator: nil
            )
        }
        guard let sharedBuf = buf else { return false }
        return bindZeroCopyMetalBuffer(sharedBuf, width: width, height: height, bytesPerRow: bytesPerRow)
    }

    func clearZeroCopyFeed() {
        activeFeedTexture = nil
        retainedCvTexture = nil
        retainedSharedBuffer = nil
        if let cache = textureCache {
            CVMetalTextureCacheFlush(cache, 0)
        }
    }

    func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) {
        if reducedMotion && isSurfaceVisible && gpuSubmissionGate {
            reducedFrameRendered = false
            view.draw()
        }
    }

    func draw(in view: MTKView) {
        guard gpuSubmissionGate,
              isAppActive,
              isSurfaceVisible,
              admitFrameUpload(
                  drawCalls: 1,
                  uploadBytes: Int64(MemoryLayout<Uniforms>.stride),
                  maxDraws: 8,
                  maxUploadBytes: 65_536
              ),
              let pipelineState,
              let commandQueue,
              let descriptor = view.currentRenderPassDescriptor,
              let drawable = view.currentDrawable,
              let commandBuffer = commandQueue.makeCommandBuffer(),
              let encoder = commandBuffer.makeRenderCommandEncoder(descriptor: descriptor)
        else {
            view.isPaused = true
            return
        }

        let step: Float = 0.08
        if abs(currentIntensity - targetIntensity) <= step {
            currentIntensity = targetIntensity
        } else {
            currentIntensity += (targetIntensity > currentIntensity ? step : -step)
        }

        if let attitude = motionManager.deviceMotion?.attitude, !reducedMotion {
            let roll = Float(max(min(attitude.roll, 0.6), -0.6)) / 0.6
            let pitch = Float(max(min(attitude.pitch - 0.5, 0.6), -0.6)) / 0.6
            let target = SIMD2<Float>(roll, -pitch)
            currentTilt = simd_mix(currentTilt, target, SIMD2<Float>(repeating: 0.08))
        } else {
            currentTilt = simd_mix(currentTilt, .zero, SIMD2<Float>(repeating: 0.08))
        }

        let dSize = view.drawableSize
        let drawW = max(1, Int(dSize.width))
        let drawH = max(1, Int(dSize.height))
        let scissor = computeScissorRect(drawableWidth: drawW, drawableHeight: drawH)
        lastScissorRect = scissor

        let vp = computeViewport(drawableWidth: drawW, drawableHeight: drawH, scissor: scissor)
        lastViewport = vp
        encoder.setViewport(vp)
        encoder.setScissorRect(scissor)

        let elapsed = Float(CACurrentMediaTime() - startTime)
        let hasFeed: Float = activeFeedTexture != nil ? 1.0 : 0.0
        var uniforms = Uniforms(
            resolution: SIMD2<Float>(Float(vp.width), Float(vp.height)),
            time: elapsed,
            intensity: currentIntensity,
            tilt: currentTilt,
            accentR: accentColor.x,
            accentG: accentColor.y,
            accentB: accentColor.z,
            reducedMotion: reducedMotion ? 1.0 : 0.0,
            hasFeedTexture: hasFeed,
            groundLuma: themeGround.lumaFloat
        )

        encoder.setRenderPipelineState(pipelineState)
        encoder.setFragmentBytes(&uniforms, length: MemoryLayout<Uniforms>.stride, index: 0)
        encoder.setFragmentTexture(activeFeedTexture ?? dummyFallbackTexture, index: 0)
        encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        encoder.endEncoding()

        commandBuffer.present(drawable)
        commandBuffer.commit()
        submittedFrameCount += 1

        if reducedMotion && isSurfaceVisible {
            reducedFrameRendered = true
            view.isPaused = true
        }
    }

    @objc private func handleWillResignActive() {
        isAppActive = false
        gpuSubmissionGate = false
        stopMotion()
        metalView?.isPaused = true
    }

    @objc private func handleDidBecomeActive() {
        isAppActive = true
        gpuSubmissionGate = isSurfaceVisible && isAvailable
        if isSurfaceVisible {
            startMotionIfEligible()
            reducedFrameRendered = false
        }
        updatePauseState()
        if isSurfaceVisible && reducedMotion {
            metalView?.draw()
        }
    }

    private func updatePauseState() {
        guard let mtk = metalView else { return }
        if !gpuSubmissionGate || !isAppActive || !isSurfaceVisible {
            mtk.isPaused = true
            return
        }
        if reducedMotion {
            mtk.isPaused = reducedFrameRendered
        } else {
            mtk.preferredFramesPerSecond = preferredRefreshRate()
            mtk.isPaused = false
        }
    }

    private func preferredRefreshRate() -> Int {
        let maxFps = UIScreen.main.maximumFramesPerSecond
        return maxFps >= 120 ? 120 : 60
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
