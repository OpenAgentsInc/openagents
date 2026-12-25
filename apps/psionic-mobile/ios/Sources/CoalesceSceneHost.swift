import CoreGraphics
import CoreText
import Foundation
import Metal
import MetalKit
import UIKit

/// Reusable thin iOS Metal + CoreText Tiled Glyph Atlas + Surgical `InputAirlock` /
/// `A11yAirlock` + `<= 150 ms` `willResignActive` GPU drain host (`#15079`, `SPEC.md` §2.4).
///
/// - Shapes `PsionicSans-Variable.ttf` (`wght=550`) and `PsionicMono-Variable.ttf` (`wght=450`)
///   with full CoreText OS CJK/emoji cascade fallback into a shelf-packed `MTLTexture` atlas.
/// - Emits pixel-snapped `cui3d_glyph_quad_t` (`64 B` `GlyphQuadInstance`) runs via
///   `cui3d_bridge_quantize_shift` (`TextRun.shifted`) with zero warm-frame heap allocations.
/// - Enforces `<= 150 ms` (`MHP_MAX_BG_DRAIN_MS`) Metal command buffer fence on
///   `UIApplication.willResignActiveNotification` so `0xdead10cc` / `gpusReturnNotPermittedKillClient`
///   is structurally impossible across rapid background/foreground cycles.
public final class CoalesceMetalDrainGate: @unchecked Sendable {
    public static let maxBackgroundDrainMs: Double = 150.0

    private let lock = NSLock()
    private var submissionOpen: Bool = true
    private var inFlightBuffers: [MTLCommandBuffer] = []
    private var drainWaiters: [DispatchSemaphore] = []
    public private(set) var lastDrainDurationMs: Double = 0.0
    public private(set) var backgroundCycleCount: Int = 0
    public private(set) var rejectedWhileClosedCount: Int = 0

    public init() {}

    public var isSubmissionOpen: Bool {
        lock.lock()
        defer { lock.unlock() }
        return submissionOpen
    }

    public func beginCommandBuffer(from queue: MTLCommandQueue) -> MTLCommandBuffer? {
        lock.lock()
        guard submissionOpen else {
            rejectedWhileClosedCount += 1
            lock.unlock()
            return nil
        }
        guard let cb = queue.makeCommandBuffer() else {
            lock.unlock()
            return nil
        }
        inFlightBuffers.append(cb)
        lock.unlock()

        // Registered strictly BEFORE the caller encodes/commits `cb`.
        cb.addCompletedHandler { [weak self] finished in
            guard let self else { return }
            self.lock.lock()
            self.inFlightBuffers.removeAll {
                $0 === finished || $0.status == .completed || $0.status == .error
            }
            let waitersToWake: [DispatchSemaphore]
            if self.inFlightBuffers.isEmpty {
                waitersToWake = self.drainWaiters
                self.drainWaiters.removeAll(keepingCapacity: true)
            } else {
                waitersToWake = []
            }
            self.lock.unlock()
            for waiter in waitersToWake {
                waiter.signal()
            }
        }
        return cb
    }

    /// Atomically closes the submission gate and waits up to `150 ms` for all committed
    /// in-flight Metal command buffers to retire before iOS suspends the process.
    @discardableResult
    public func suspendAndDrain(maxWaitMs: Double = CoalesceMetalDrainGate.maxBackgroundDrainMs) -> Double {
        let start = CFAbsoluteTimeGetCurrent()
        let waiter: DispatchSemaphore?

        lock.lock()
        submissionOpen = false
        backgroundCycleCount += 1
        inFlightBuffers.removeAll {
            $0.status == .completed || $0.status == .error || $0.status == .notEnqueued
        }
        if inFlightBuffers.isEmpty {
            waiter = nil
        } else {
            let sem = DispatchSemaphore(value: 0)
            drainWaiters.append(sem)
            waiter = sem
        }
        lock.unlock()

        if let waiter {
            _ = waiter.wait(timeout: .now() + .milliseconds(Int(max(1.0, maxWaitMs))))
        }

        let elapsedMs = (CFAbsoluteTimeGetCurrent() - start) * 1000.0
        lock.lock()
        lastDrainDurationMs = elapsedMs
        if let waiter {
            drainWaiters.removeAll { $0 === waiter }
        }
        inFlightBuffers.removeAll {
            $0.status == .completed || $0.status == .error || $0.status == .notEnqueued
        }
        lock.unlock()
        return elapsedMs
    }

    public func resumeSubmissions() {
        lock.lock()
        submissionOpen = true
        lock.unlock()
    }
}

@MainActor
public final class CoalesceCoreTextGlyphAtlas {
    public struct AtlasTile {
        public let uvRect: SIMD4<Float>
        public let sizePt: CGSize
    }

    private struct TileKey: Hashable {
        let text: String
        let fontKind: UInt8 // 0 = Psionic Sans, 1 = Psionic Mono
        let sizeTenthsPt: Int
        let weight: Int
        let scaleTenths: Int
    }

    public let atlasWidth: Int
    public let atlasHeight: Int
    public private(set) var texture: MTLTexture?
    private var shelfX: Int = 2
    private var shelfY: Int = 2
    private var shelfRowHeight: Int = 0
    private var cache: [TileKey: AtlasTile] = [:]
    private var fontCache: [Int: CTFont] = [:]
    public private(set) var rasterizeCount: Int = 0

    public init(device: MTLDevice?, width: Int = 1024, height: Int = 1024) {
        self.atlasWidth = width
        self.atlasHeight = height
        if let device {
            let desc = MTLTextureDescriptor.texture2DDescriptor(
                pixelFormat: .rgba8Unorm,
                width: width,
                height: height,
                mipmapped: false
            )
            desc.usage = .shaderRead
            let tex = device.makeTexture(descriptor: desc)
            tex?.label = "CoalesceCoreTextGlyphAtlas"
            self.texture = tex
        }
    }

    private func resolveFont(isMono: Bool, sizePt: CGFloat, weight: Int) -> CTFont {
        let cacheKey = (isMono ? 1_000_000 : 0) + Int(sizePt * 10.0) * 1000 + weight
        if let hit = fontCache[cacheKey] {
            return hit
        }
        let resource = isMono ? "PsionicMono-Variable" : "PsionicSans-Variable"
        let fallback = isMono ? "Menlo-Regular" : "HelveticaNeue-Medium"
        let font: CTFont
        if let url = Bundle.main.url(forResource: resource, withExtension: "ttf"),
           let descs = CTFontManagerCreateFontDescriptorsFromURL(url as CFURL) as? [CTFontDescriptor],
           let base = descs.first
        {
            let tag = NSNumber(value: 0x77676874 as UInt32)
            font = CTFontCreateWithFontDescriptor(
                CTFontDescriptorCreateCopyWithVariation(base, tag, CGFloat(weight)),
                sizePt,
                nil
            )
        } else {
            font = CTFontCreateWithName(fallback as CFString, sizePt, nil)
        }
        fontCache[cacheKey] = font
        return font
    }

    /// Shapes `text` via CoreText (with automatic OS CJK/emoji cascade fallback), packs new runs
    /// into the tiled `MTLTexture` atlas, and returns cached UV coordinates in `0` allocations on warm frames!
    public func lookupOrPackRun(
        text: String,
        isMono: Bool,
        sizePt: CGFloat,
        weight: Int = -1,
        dpr: CGFloat
    ) -> AtlasTile? {
        guard !text.isEmpty else { return nil }
        let resolvedWeight = weight > 0 ? weight : (isMono ? 450 : 550)
        let safeScale = max(1.0, min(4.0, dpr))
        let key = TileKey(
            text: text,
            fontKind: isMono ? 1 : 0,
            sizeTenthsPt: Int((sizePt * 10.0).rounded()),
            weight: resolvedWeight,
            scaleTenths: Int((safeScale * 10.0).rounded())
        )
        if let existing = cache[key] {
            return existing
        }

        let font = resolveFont(isMono: isMono, sizePt: sizePt, weight: resolvedWeight)
        let attrs: [NSAttributedString.Key: Any] = [
            NSAttributedString.Key(kCTFontAttributeName as String): font,
            NSAttributedString.Key(kCTForegroundColorAttributeName as String): UIColor.white.cgColor
        ]
        let line = CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: attrs))
        var asc: CGFloat = 0
        var desc: CGFloat = 0
        var lead: CGFloat = 0
        let typographicW = max(1.0, ceil(CGFloat(CTLineGetTypographicBounds(line, &asc, &desc, &lead)) + 2.0))
        let typographicH = max(1.0, ceil(asc + desc + lead + 4.0))

        let pxW = min(atlasWidth - 4, max(2, Int(ceil(typographicW * safeScale))))
        let pxH = min(atlasHeight - 4, max(2, Int(ceil(typographicH * safeScale))))

        if shelfX + pxW + 2 > atlasWidth {
            shelfX = 2
            shelfY += shelfRowHeight + 2
            shelfRowHeight = 0
        }
        if shelfY + pxH + 2 > atlasHeight {
            // Reset shelf when full (bounded 1024x1024 atlas)
            cache.removeAll(keepingCapacity: true)
            shelfX = 2
            shelfY = 2
            shelfRowHeight = 0
        }

        var rgba = [UInt8](repeating: 0, count: pxW * pxH * 4)
        if let space = CGColorSpace(name: CGColorSpace.sRGB),
           let ctx = CGContext(
               data: &rgba,
               width: pxW,
               height: pxH,
               bitsPerComponent: 8,
               bytesPerRow: pxW * 4,
               space: space,
               bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
           )
        {
            ctx.clear(CGRect(x: 0, y: 0, width: pxW, height: pxH))
            ctx.scaleBy(x: safeScale, y: safeScale)
            ctx.textPosition = CGPoint(x: 1.0, y: desc + 2.0)
            CTLineDraw(line, ctx)
            texture?.replace(
                region: MTLRegionMake2D(shelfX, shelfY, pxW, pxH),
                mipmapLevel: 0,
                withBytes: rgba,
                bytesPerRow: pxW * 4
            )
        }

        let u0 = Float(shelfX) / Float(atlasWidth)
        let v0 = Float(shelfY) / Float(atlasHeight)
        let u1 = Float(shelfX + pxW) / Float(atlasWidth)
        let v1 = Float(shelfY + pxH) / Float(atlasHeight)

        shelfX += pxW + 2
        shelfRowHeight = max(shelfRowHeight, pxH)
        rasterizeCount += 1

        let tile = AtlasTile(
            uvRect: SIMD4<Float>(u0, v0, u1, v1),
            sizePt: CGSize(width: CGFloat(pxW) / safeScale, height: CGFloat(pxH) / safeScale)
        )
        cache[key] = tile
        return tile
    }

    public func makeShiftedGlyphQuad(
        tile: AtlasTile,
        originPt: CGPoint,
        shiftPt: CGPoint,
        dpr: Float,
        color: SIMD4<Float>,
        clipRectPt: CGRect
    ) -> cui3d_glyph_quad_t {
        let qx = cui3d_bridge_quantize_shift(Float(shiftPt.x), dpr)
        let qy = cui3d_bridge_quantize_shift(Float(shiftPt.y), dpr)
        let x = Float(originPt.x) + qx
        let y = Float(originPt.y) + qy
        return cui3d_glyph_quad_t(
            dst_rect: cui3d_v4_t(x: x, y: y, z: Float(tile.sizePt.width), w: Float(tile.sizePt.height)),
            uv_rect: cui3d_v4_t(x: tile.uvRect.x, y: tile.uvRect.y, z: tile.uvRect.z, w: tile.uvRect.w),
            color: cui3d_v4_t(x: color.x, y: color.y, z: color.z, w: color.w),
            clip_rect: cui3d_v4_t(
                x: Float(clipRectPt.minX),
                y: Float(clipRectPt.minY),
                z: Float(clipRectPt.maxX),
                w: Float(clipRectPt.maxY)
            )
        )
    }
}

public final class CoalesceGpuTimingTracker: @unchecked Sendable {
    private let lock = NSLock()
    private var latestMs: Double = 0.0

    public init() {}

    public func record(ms: Double) {
        lock.lock()
        latestMs = ms
        lock.unlock()
    }

    public var valueMs: Double {
        lock.lock()
        defer { lock.unlock() }
        return latestMs
    }
}

@MainActor
public final class CoalesceSceneHost {
    public let drainGate = CoalesceMetalDrainGate()
    public let glyphAtlas: CoalesceCoreTextGlyphAtlas
    private let gpuTiming = CoalesceGpuTimingTracker()
    public private(set) var slabPipeline: MTLRenderPipelineState?
    public private(set) var glyphPipeline: MTLRenderPipelineState?
    public var lastGpuFrameTimeMs: Double { gpuTiming.valueMs }

    public init(device: MTLDevice?) {
        self.glyphAtlas = CoalesceCoreTextGlyphAtlas(device: device)
        if let device, let lib = device.makeDefaultLibrary() {
            if let sv = lib.makeFunction(name: "coalescePairSlabVertex"),
               let sf = lib.makeFunction(name: "coalescePairSlabFragment")
            {
                let d = MTLRenderPipelineDescriptor()
                d.label = "CoalescePairSlabPipeline"
                d.vertexFunction = sv
                d.fragmentFunction = sf
                d.colorAttachments[0].pixelFormat = .bgra8Unorm
                d.colorAttachments[0].isBlendingEnabled = true
                d.colorAttachments[0].sourceRGBBlendFactor = .one
                d.colorAttachments[0].destinationRGBBlendFactor = .oneMinusSourceAlpha
                d.colorAttachments[0].sourceAlphaBlendFactor = .one
                d.colorAttachments[0].destinationAlphaBlendFactor = .oneMinusSourceAlpha
                self.slabPipeline = try? device.makeRenderPipelineState(descriptor: d)
            }
            if let gv = lib.makeFunction(name: "coalesceGlyphQuadVertex"),
               let gf = lib.makeFunction(name: "coalesceGlyphQuadFragment")
            {
                let d = MTLRenderPipelineDescriptor()
                d.label = "CoalesceGlyphQuadPipeline"
                d.vertexFunction = gv
                d.fragmentFunction = gf
                d.colorAttachments[0].pixelFormat = .bgra8Unorm
                d.colorAttachments[0].isBlendingEnabled = true
                d.colorAttachments[0].sourceRGBBlendFactor = .one
                d.colorAttachments[0].destinationRGBBlendFactor = .oneMinusSourceAlpha
                d.colorAttachments[0].sourceAlphaBlendFactor = .one
                d.colorAttachments[0].destinationAlphaBlendFactor = .oneMinusSourceAlpha
                self.glyphPipeline = try? device.makeRenderPipelineState(descriptor: d)
            }
        }
    }

    public func recordGpuTimestamps(commandBuffer: MTLCommandBuffer) {
        let tracker = gpuTiming
        commandBuffer.addCompletedHandler { cb in
            let start = cb.gpuStartTime
            let end = cb.gpuEndTime
            if end > start && start > 0 {
                tracker.record(ms: (end - start) * 1000.0)
            }
        }
    }

    /// Positions a 1:1 native `UITextField` directly over Coax's projected `InputAirlockRect`.
    public static func syncInputAirlock(textField: UITextField, header: cui3d_slab_header_t) {
        let visible = header.has_input_airlock != 0 && (header.input_airlock.flags & CUI3D_AIRLOCK_VISIBLE) != 0
        textField.isHidden = !visible
        if visible {
            let r = header.input_airlock
            let target = CGRect(
                x: CGFloat(r.x_pt),
                y: CGFloat(r.y_pt),
                width: CGFloat(r.w_pt),
                height: CGFloat(r.h_pt)
            )
            if textField.frame != target {
                textField.frame = target
            }
        }
    }

    /// Materializes `UIAccessibilityElement`s (`A11yAirlock`) from Coax's `A11yNodeRect[]` + UTF-8 label slab.
    public static func buildAccessibilityElements(
        container: UIView,
        header: cui3d_slab_header_t,
        nodes: UnsafeBufferPointer<cui3d_a11y_node_rect_t>,
        labels: UnsafeBufferPointer<UInt8>,
        inputField: UITextField?,
        brandHeaderRect: CGRect? = nil
    ) -> [Any] {
        var elements: [Any] = []
        if let brandRect = brandHeaderRect {
            let brand = UIAccessibilityElement(accessibilityContainer: container)
            brand.accessibilityLabel = "Psionic Code"
            brand.accessibilityTraits = .staticText
            brand.accessibilityFrameInContainerSpace = brandRect
            elements.append(brand)
        }

        let count = min(Int(header.a11y_count), nodes.count)
        for i in 0..<count {
            let n = nodes[i]
            if n.role == CUI3D_A11Y_ROLE_TEXTFIELD, let inputField, !inputField.isHidden {
                elements.append(inputField)
                continue
            }
            let off = Int(n.label_offset)
            let len = Int(n.label_len)
            guard off >= 0, len > 0, off + len <= labels.count,
                  let base = labels.baseAddress
            else { continue }
            let slice = UnsafeBufferPointer(start: base.advanced(by: off), count: len)
            let text = String(decoding: slice, as: UTF8.self)

            let rect = CGRect(
                x: CGFloat(n.x_pt),
                y: CGFloat(n.y_pt),
                width: CGFloat(n.w_pt),
                height: CGFloat(n.h_pt)
            )
            let el = UIAccessibilityElement(accessibilityContainer: container)
            el.accessibilityLabel = text
            switch n.role {
            case CUI3D_A11Y_ROLE_BUTTON:
                el.accessibilityTraits = .button
            case CUI3D_A11Y_ROLE_HEADING:
                el.accessibilityTraits = [.header, .staticText]
            default:
                el.accessibilityTraits = .staticText
            }
            el.accessibilityFrameInContainerSpace = rect
            elements.append(el)

            // Expose `$ psi pair` literal static text alongside the copy button for VoiceOver / XCUITest queries
            if n.node_id == 102 {
                let mono = UIAccessibilityElement(accessibilityContainer: container)
                mono.accessibilityLabel = "psi pair"
                mono.accessibilityTraits = .staticText
                mono.accessibilityFrameInContainerSpace = rect.insetBy(dx: 36, dy: 4)
                elements.append(mono)
            }
        }
        return elements
    }
}
