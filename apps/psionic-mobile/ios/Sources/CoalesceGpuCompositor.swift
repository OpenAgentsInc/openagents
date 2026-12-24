import CoreMotion
import Foundation
import Metal
import MetalKit
import UIKit

/// Coalesce Tier 2 native iOS Metal 3D underlay compositor (`MTKView` behind
/// transparent `WKWebView`). Renders the Psionic raymarched obsidian core and
/// receding horizon grid at up to 120 Hz ProMotion on iOS 18+ with zero WebGPU
/// secure-context overhead, CoreMotion tilt parallax, and automatic idle/background pause.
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
        var pad0: Float = 0
        var pad1: Float = 0
    }

    enum Scene: String {
        case none
        case psionicPair = "psionic-pair"
    }

    let metalView: MTKView?
    private let device: MTLDevice?
    private let commandQueue: MTLCommandQueue?
    private let pipelineState: MTLRenderPipelineState?
    private let motionManager = CMMotionManager()

    private(set) var isAvailable: Bool = false
    private(set) var activeSurfaceId: String = "pair-backdrop"
    private(set) var activeScene: Scene = .none
    private(set) var isSurfaceVisible: Bool = false

    private var targetIntensity: Float = 0.0
    private var currentIntensity: Float = 0.0
    private var accentColor: SIMD3<Float> = SIMD3<Float>(0.216, 0.851, 0.851) // Psionic Grid cyan (#37d9d9)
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
            mtk.clearColor = MTLClearColor(red: 0.0117, green: 0.0117, blue: 0.0117, alpha: 1.0)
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
            selector: #selector(handleDidBecomeActive),
            name: UIApplication.didBecomeActiveNotification,
            object: nil
        )
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
        motionManager.stopDeviceMotionUpdates()
    }

    func attach(behind subview: UIView, in hostView: UIView) {
        guard let mtk = metalView else { return }
        hostView.insertSubview(mtk, belowSubview: subview)
        NSLayoutConstraint.activate([
            mtk.leadingAnchor.constraint(equalTo: hostView.leadingAnchor),
            mtk.trailingAnchor.constraint(equalTo: hostView.trailingAnchor),
            mtk.topAnchor.constraint(equalTo: hostView.topAnchor),
            mtk.bottomAnchor.constraint(equalTo: hostView.bottomAnchor)
        ])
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
        activeSurfaceId = surfaceId
        let parsedScene = Scene(rawValue: sceneRaw) ?? .none
        activeScene = visible ? parsedScene : .none
        isSurfaceVisible = visible && activeScene != .none && isAvailable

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
        }

        let clampedIntensity = min(max(intensity ?? 1.0, 0.0), 1.0)
        targetIntensity = isSurfaceVisible ? clampedIntensity : 0.0
        reducedFrameRendered = false

        if isSurfaceVisible {
            if self.reducedMotion {
                currentIntensity = targetIntensity
            }
            metalView?.isHidden = false
            startMotionIfEligible()
            updatePauseState()
            if self.reducedMotion {
                metalView?.draw()
            }
            onAvailabilityChanged?(true)
        } else {
            stopMotion()
            if currentIntensity <= 0.01 {
                metalView?.isHidden = true
            }
            updatePauseState()
            onAvailabilityChanged?(false)
        }

        return isAvailable
    }

    func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) {
        if reducedMotion && isSurfaceVisible {
            reducedFrameRendered = false
            view.draw()
        }
    }

    func draw(in view: MTKView) {
        guard isAppActive,
              let pipelineState,
              let commandQueue,
              let descriptor = view.currentRenderPassDescriptor,
              let drawable = view.currentDrawable,
              let commandBuffer = commandQueue.makeCommandBuffer(),
              let encoder = commandBuffer.makeRenderCommandEncoder(descriptor: descriptor)
        else {
            return
        }

        // Smooth intensity fade so entering/leaving Pair feels effortless.
        let step: Float = 0.08
        if abs(currentIntensity - targetIntensity) <= step {
            currentIntensity = targetIntensity
        } else {
            currentIntensity += (targetIntensity > currentIntensity ? step : -step)
        }

        // Smooth CoreMotion tilt sampling
        if let attitude = motionManager.deviceMotion?.attitude, !reducedMotion {
            let roll = Float(max(min(attitude.roll, 0.6), -0.6)) / 0.6
            let pitch = Float(max(min(attitude.pitch - 0.5, 0.6), -0.6)) / 0.6
            let target = SIMD2<Float>(roll, -pitch)
            currentTilt = simd_mix(currentTilt, target, SIMD2<Float>(repeating: 0.08))
        } else {
            currentTilt = simd_mix(currentTilt, .zero, SIMD2<Float>(repeating: 0.08))
        }

        let elapsed = Float(CACurrentMediaTime() - startTime)
        let dSize = view.drawableSize
        var uniforms = Uniforms(
            resolution: SIMD2<Float>(Float(max(dSize.width, 1)), Float(max(dSize.height, 1))),
            time: elapsed,
            intensity: currentIntensity,
            tilt: currentTilt,
            accentR: accentColor.x,
            accentG: accentColor.y,
            accentB: accentColor.z,
            reducedMotion: reducedMotion ? 1.0 : 0.0
        )

        encoder.setRenderPipelineState(pipelineState)
        encoder.setFragmentBytes(&uniforms, length: MemoryLayout<Uniforms>.stride, index: 0)
        encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        encoder.endEncoding()

        commandBuffer.present(drawable)
        commandBuffer.commit()

        if reducedMotion && isSurfaceVisible {
            reducedFrameRendered = true
            view.isPaused = true
        } else if !isSurfaceVisible && currentIntensity <= 0.001 {
            view.isHidden = true
            view.isPaused = true
        }
    }

    @objc private func handleWillResignActive() {
        isAppActive = false
        stopMotion()
        metalView?.isPaused = true
    }

    @objc private func handleDidBecomeActive() {
        isAppActive = true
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
        if !isAppActive {
            mtk.isPaused = true
            return
        }
        if isSurfaceVisible {
            if reducedMotion {
                mtk.isPaused = reducedFrameRendered
            } else {
                mtk.preferredFramesPerSecond = preferredRefreshRate()
                mtk.isPaused = false
            }
        } else {
            mtk.isPaused = (currentIntensity <= 0.001)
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
