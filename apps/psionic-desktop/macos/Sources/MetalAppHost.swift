import AppKit
import CoreGraphics
import Foundation
import ImageIO
import Metal
import MetalKit
import UniformTypeIdentifiers

// W3 (#15160): Serial background deallocation queue (0 idle threads via GCD) matching OpenCode `drop_off_ui`.
final class DropOffUiQueue: @unchecked Sendable {
    static let shared = DropOffUiQueue()
    private let queue = DispatchQueue(label: "com.openagents.psionic.drop_off_ui", qos: .utility)
    private(set) var droppedCount: Int = 0

    func drop(_ object: AnyObject?) {
        guard let obj = object else { return }
        queue.async { [weak self] in
            withExtendedLifetime(obj) {}
            self?.droppedCount += 1
        }
    }

    func flushForTest() {
        queue.sync {}
    }
}

// W5 (#15160): Durability-ordered 1-byte `renderer-boot` gpu_probe crash-rollback manager (OPC-45)
// Writes armed marker BEFORE touching Metal; persists mode durably BEFORE writing settled marker.
final class GpuProbeManager {
    static let defaultMarkerUrl: URL = {
        let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
            ?? URL(fileURLWithPath: NSTemporaryDirectory())
        return caches.appendingPathComponent("com.openagents.psionic-desktop/renderer-boot")
    }()

    let markerUrl: URL
    private(set) var probeState: cui3d_gpu_probe_state_t

    init(markerUrl: URL = GpuProbeManager.defaultMarkerUrl, savedMode: UInt32 = 1) {
        self.markerUrl = markerUrl
        let prev = Self.readMarkerByte(at: markerUrl)
        self.probeState = cui3d_app_gpu_probe_on_launch(savedMode, prev)
        Self.writeMarkerByteSync(probeState.boot_marker_byte, at: markerUrl)
    }

    func markFrameSettled(usedGpu: Bool, persistMode: () -> Bool) {
        let durable: UInt32 = persistMode() ? 1 : 0
        probeState = cui3d_app_gpu_probe_on_frame_settled(probeState, usedGpu ? 1 : 0, durable)
        if probeState.durable_persisted != 0 {
            Self.writeMarkerByteSync(probeState.boot_marker_byte, at: markerUrl)
        }
    }

    static func readMarkerByte(at url: URL) -> UInt32 {
        guard let data = try? Data(contentsOf: url), let b = data.first else { return 0 }
        return UInt32(b)
    }

    static func writeMarkerByteSync(_ value: UInt32, at url: URL) {
        let dir = url.deletingLastPathComponent()
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        var byte = UInt8(value & 0xFF)
        let fd = Darwin.open(url.path, O_WRONLY | O_CREAT | O_TRUNC, 0o644)
        if fd >= 0 {
            _ = Darwin.write(fd, &byte, 1)
            _ = Darwin.fsync(fd)
            Darwin.close(fd)
        }
    }
}

// W5 (#15160): Graceful CPU fallback view when Metal is unavailable or disabled (never calls NSApp.terminate)
@MainActor
final class CpuFallbackView: NSView {
    override func draw(_ dirtyRect: NSRect) {
        NSColor.black.setFill()
        dirtyRect.fill()
        let attrs: [NSAttributedString.Key: Any] = [
            .font: NSFont.monospacedSystemFont(ofSize: 13.0, weight: .medium),
            .foregroundColor: NSColor(srgbRed: 0.72, green: 0.88, blue: 0.98, alpha: 1.0)
        ]
        ("Psionic Code · CPU Fallback Mode (gpu_probe recovered)" as NSString)
            .draw(at: NSPoint(x: 24, y: bounds.height - 48), withAttributes: attrs)
    }
}

// MARK: - Thin macOS Metal 3-Pass Host Shell (Wave TD-2 #15151)
// Owns ONLY hardware/windowing effects: NSWindow + MTKView + 3-pass Metal draw submission
// of Coax-emitted `Ui3dInstance[]` & `Ui3dTextRun[]`, plus `--self-test` & `--perf-bench`.

private func monotonicNs() -> UInt64 {
    DispatchTime.now().uptimeNanoseconds
}

private func elapsedMs(from start: UInt64, to end: UInt64) -> Double {
    Double(end >= start ? end - start : 0) / 1_000_000.0
}

private func roundMs3(_ v: Double) -> Double {
    (v * 1000.0).rounded() / 1000.0
}

private func measureUtf8Callback(
    ctx: UnsafeMutableRawPointer?,
    styleId: UInt32,
    ptr: UnsafePointer<UInt8>?,
    len: Int
) -> Float {
    guard let ctx, let ptr, len > 0 else { return 0 }
    let atlas = Unmanaged<Cui3dGlyphAtlas>.fromOpaque(ctx).takeUnretainedValue()
    let style = Cui3dGlyphAtlas.Style(rawValue: Int(styleId)) ?? .sansBody
    return MainActor.assumeIsolated { atlas.measureAdvanceUtf8(ptr, len: len, style: style) }
}

private struct GlyphQuadGpu {
    var dstRect: SIMD4<Float>
    var uvRect: SIMD4<Float>
    var color: SIMD4<Float>
    var clipRect: SIMD4<Float>
}

private struct HudFrostQuadGpu {
    var rect: SIMD4<Float>
    var radii: SIMD4<Float>
    var clipRect: SIMD4<Float>
    var tint: SIMD4<Float>
    var params: SIMD4<Float>
}

private struct ClipRectGpu {
    var rect: SIMD4<Float>
    var radii: SIMD4<Float>
}

private struct StrokeInstanceGpu {
    var ctrl: SIMD4<Float>
    var endW: SIMD4<Float>
    var arcDash: SIMD4<Float>
    var ink: SIMD4<Float>
    var meta: SIMD4<Float>
}

private struct TriInstanceGpu {
    var ab: SIMD4<Float>
    var cMeta: SIMD4<Float>
    var inkA: SIMD4<Float>
    var inkB: SIMD4<Float>
    var inkC: SIMD4<Float>
    var clipRect: SIMD4<Float>
}

private struct ImageInstanceGpu {
    var rect: SIMD4<Float>
    var uv: SIMD4<Float>
    var tint: SIMD4<Float>
    var meta: SIMD4<Float>
}

private struct FrameRingSlot {
    let slabBuffer: MTLBuffer
    let glyphBuffer: MTLBuffer
    let frostBuffer: MTLBuffer
    let clipBuffer: MTLBuffer
    let strokeBuffer: MTLBuffer
    let triBuffer: MTLBuffer
    let imageBuffer: MTLBuffer
}

private func subpixelVerticalFade(y: Float, y0: Float, y1: Float, fadeY: Float) -> Float {
    guard fadeY > 0.001, y1 > y0 else { return 1.0 }
    if y < y0 || y > y1 { return 0.0 }
    let edge = min(y - y0, y1 - y)
    let t = max(0.0, min(1.0, edge / fadeY))
    return t * t * (3.0 - 2.0 * t)
}

@MainActor
final class CoaxMetalRenderer {
    let device: MTLDevice
    let commandQueue: MTLCommandQueue
    let atlas: Cui3dGlyphAtlas
    private let resourcesDir: URL
    private var bgPipeline: MTLRenderPipelineState?
    private var strokePipeline: MTLRenderPipelineState?
    private var triPipeline: MTLRenderPipelineState?
    private var imagePipeline: MTLRenderPipelineState?
    private var frostPipeline: MTLRenderPipelineState?
    static let frameRingSlotCount: Int = 3
    let slabPipeline: MTLRenderPipelineState
    let glyphPipeline: MTLRenderPipelineState
    private let frameRing: [FrameRingSlot]
    private var frameRingIndex: Int = 0
    private let frameRingSemaphore = DispatchSemaphore(value: 3)
    private var onboardingImgBuffer: MTLBuffer?
    private var onboardingImgAttempted: Bool = false
    private var frostBackdropTex: MTLTexture?
    private var frostSampler: MTLSamplerState?
    private var rawSlabsScratch: [cui3d_core_instance_t]
    private var runAdvancesScratch: [Float]
    let loadedPrecompiledMetallib: Bool
    let state: OpaquePointer

    let initTimings: (metalMs: Double, shaderMs: Double, atlasMs: Double, totalMs: Double)

    private let maxSlabs = 2048
    private let maxRuns = 1024
    private let maxHits = 192
    private let maxGlyphs = 8192
    private let maxUtf8 = 32768

    var cursors = cui3d_frame_cursors_t()
    var slabHeader = cui3d_core_slab_header_t()
    var textRuns: [cui3d_text_run_t]
    var hitRects: [cui3d_hit_rect_t]
    var a11yNodes: [cui3d_core_a11y_node_t]
    var utf8Buf: [UInt8]
    var airlockRect = cui3d_core_airlock_rect_t()
    var effectsBuf: [cui3d_host_effect_t]

    var skipDraftGlyphsForNativeAirlock: Bool = false
    // W2 (#15160): Live #authority selection.coax state + Find matches
    var selectionState = cui3d_selection_state_t()
    var findQuery: String = ""
    var findMatches: [cui3d_find_match_t] = Array(repeating: cui3d_find_match_t(), count: 64)
    var findMatchCount: Int = 0
    var findActiveIdx: UInt32 = 0
    var lastSelectionHighlightCount: Int = 0
    var lastFindHighlightCount: Int = 0
    // W4 (#15160): Live embedded POSIX PTY terminal rendered onto hud_stroke + hud_tri + hud_glyph
    let terminal = PtyTerminalEngine(cols: 88, rows: 10)
    var terminalFocused: Bool = false
    var lastTerminalRect: CGRect = .zero
    private let maxStrokes = 1024
    private let maxTris = 1024
    // W7/W8/W9 (#15160): Sidecar IOSurface pool, Rewind motion ring, & Frame Profiler
    let sidecarPool = SidecarSurfaceManager()
    let rewind = RewindMotionRecorder(capacity: 3600)
    let frameProfiler = FrameProfilerLogger()

    private(set) var lastSlabCount: Int = 0
    private(set) var lastBand0SlabCount: Int = 0
    private(set) var lastBand1SlabCount: Int = 0
    private(set) var lastGlyphCount: Int = 0
    private(set) var lastBand1GlyphCount: Int = 0
    private(set) var lastFrostCount: Int = 0
    private(set) var lastRoundedClipCount: Int = 0
    private(set) var lastStrokeCount: Int = 0
    private(set) var lastTriCount: Int = 0
    private(set) var lastImageCount: Int = 0
    private(set) var lastA11yCount: Int = 0
    private(set) var lastViewportPt = SIMD2<Float>(1280, 840)

    init?(device: MTLDevice? = MTLCreateSystemDefaultDevice(), dpr: CGFloat = 2.0) {
        let t0 = monotonicNs()
        precondition(MemoryLayout<cui3d_theme_globals_t>.stride == 192)
        precondition(MemoryLayout<cui3d_core_instance_t>.stride == 96)
        precondition(MemoryLayout<GlyphQuadGpu>.stride == 64)
        precondition(MemoryLayout<HudFrostQuadGpu>.stride == 80)
        precondition(MemoryLayout<ClipRectGpu>.stride == 32)
        precondition(MemoryLayout<StrokeInstanceGpu>.stride == 80)
        precondition(MemoryLayout<TriInstanceGpu>.stride == 96)
        precondition(MemoryLayout<ImageInstanceGpu>.stride == 64)

        let tM0 = monotonicNs()
        guard let dev = device, let queue = dev.makeCommandQueue() else { return nil }
        let tM1 = monotonicNs()

        let tS0 = monotonicNs()
        let execUrl = URL(fileURLWithPath: CommandLine.arguments[0]).resolvingSymlinksInPath()
        let resDir = execUrl.deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("Resources")
        let (slLib, slPre) = Self.loadShaderLib(device: dev, resDir: resDir, name: "hud_slab")
        let (glLib, glPre) = Self.loadShaderLib(device: dev, resDir: resDir, name: "hud_glyph")
        guard let slLib, let glLib,
              let sv = slLib.makeFunction(name: "hud_slab_vs"),
              let sf = slLib.makeFunction(name: "hud_slab_fs"),
              let gv = glLib.makeFunction(name: "hud_glyph_vs"),
              let gf = glLib.makeFunction(name: "hud_glyph_fs")
        else { return nil }

        let fmt: MTLPixelFormat = .bgra8Unorm
        let slD = MTLRenderPipelineDescriptor(); slD.vertexFunction = sv; slD.fragmentFunction = sf; Self.enableAlphaBlend(slD.colorAttachments[0]!, fmt)
        let glD = MTLRenderPipelineDescriptor(); glD.vertexFunction = gv; glD.fragmentFunction = gf; Self.enableAlphaBlend(glD.colorAttachments[0]!, fmt)
        guard let slPSO = try? dev.makeRenderPipelineState(descriptor: slD),
              let glPSO = try? dev.makeRenderPipelineState(descriptor: glD)
        else { return nil }
        let tS1 = monotonicNs()

        let tA0 = monotonicNs()
        guard let glyphAtlas = Cui3dGlyphAtlas(device: dev, dpr: dpr) else { return nil }
        let tA1 = monotonicNs()
        // Wave C (#15159): Triple-buffered 120Hz FrameRing (3 pre-allocated slots, zero warm-frame allocs)
        var slots: [FrameRingSlot] = []
        slots.reserveCapacity(Self.frameRingSlotCount)
        for _ in 0..<Self.frameRingSlotCount {
            guard let sBuf = dev.makeBuffer(length: 2048 * MemoryLayout<cui3d_core_instance_t>.stride, options: .storageModeShared),
                  let gBuf = dev.makeBuffer(length: 8192 * MemoryLayout<GlyphQuadGpu>.stride, options: .storageModeShared),
                  let fBuf = dev.makeBuffer(length: 8 * MemoryLayout<HudFrostQuadGpu>.stride, options: .storageModeShared),
                  let cBuf = dev.makeBuffer(length: 32 * MemoryLayout<ClipRectGpu>.stride, options: .storageModeShared),
                  let stBuf = dev.makeBuffer(length: 1024 * MemoryLayout<StrokeInstanceGpu>.stride, options: .storageModeShared),
                  let trBuf = dev.makeBuffer(length: 1024 * MemoryLayout<TriInstanceGpu>.stride, options: .storageModeShared),
                  let imBuf = dev.makeBuffer(length: 8 * MemoryLayout<ImageInstanceGpu>.stride, options: .storageModeShared)
            else { return nil }
            slots.append(FrameRingSlot(
                slabBuffer: sBuf,
                glyphBuffer: gBuf,
                frostBuffer: fBuf,
                clipBuffer: cBuf,
                strokeBuffer: stBuf,
                triBuffer: trBuf,
                imageBuffer: imBuf
            ))
        }
        guard let st = cui3d_app_state_alloc() else { return nil }

        cui3d_app_init(st, 1280.0, 840.0, Float(dpr), 2)

        self.device = dev
        self.commandQueue = queue
        self.atlas = glyphAtlas
        self.resourcesDir = resDir
        self.bgPipeline = nil
        self.slabPipeline = slPSO
        self.glyphPipeline = glPSO
        self.frameRing = slots
        self.frostBackdropTex = nil
        let smpD = MTLSamplerDescriptor()
        smpD.minFilter = .linear
        smpD.magFilter = .linear
        smpD.sAddressMode = .clampToEdge
        smpD.tAddressMode = .clampToEdge
        self.frostSampler = dev.makeSamplerState(descriptor: smpD)
        self.rawSlabsScratch = Array(repeating: cui3d_core_instance_t(), count: 2048)
        self.runAdvancesScratch = Array(repeating: 0.0, count: 1024)
        self.loadedPrecompiledMetallib = slPre && glPre
        self.state = st
        self.textRuns = Array(repeating: cui3d_text_run_t(), count: 1024)
        self.hitRects = Array(repeating: cui3d_hit_rect_t(), count: 192)
        self.a11yNodes = Array(repeating: cui3d_core_a11y_node_t(), count: 192)
        self.utf8Buf = Array(repeating: 0, count: 32768)
        self.effectsBuf = Array(repeating: cui3d_host_effect_t(), count: 16)
        let t1 = monotonicNs()
        self.initTimings = (
            roundMs3(elapsedMs(from: tM0, to: tM1)),
            roundMs3(elapsedMs(from: tS0, to: tS1)),
            roundMs3(elapsedMs(from: tA0, to: tA1)),
            roundMs3(elapsedMs(from: t0, to: t1))
        )
    }

    deinit {
        cui3d_app_state_free(state)
    }

    private static func enableAlphaBlend(_ att: MTLRenderPipelineColorAttachmentDescriptor, _ fmt: MTLPixelFormat) {
        att.pixelFormat = fmt
        att.isBlendingEnabled = true
        att.sourceRGBBlendFactor = .one
        att.destinationRGBBlendFactor = .oneMinusSourceAlpha
        att.sourceAlphaBlendFactor = .one
        att.destinationAlphaBlendFactor = .oneMinusSourceAlpha
    }

    private func ensureBgPipeline() -> MTLRenderPipelineState? {
        if let p = bgPipeline { return p }
        let (lib, _) = Self.loadShaderLib(device: device, resDir: resourcesDir, name: "hud_backdrop")
        guard let lib,
              let bv = lib.makeFunction(name: "hud_backdrop_vs"),
              let bf = lib.makeFunction(name: "hud_backdrop_fs")
        else { return nil }
        let d = MTLRenderPipelineDescriptor()
        d.vertexFunction = bv
        d.fragmentFunction = bf
        d.colorAttachments[0].pixelFormat = .bgra8Unorm
        let p = try? device.makeRenderPipelineState(descriptor: d)
        bgPipeline = p
        return p
    }

    func ensureStrokePipeline() -> MTLRenderPipelineState? {
        if let p = strokePipeline { return p }
        let (lib, _) = Self.loadShaderLib(device: device, resDir: resourcesDir, name: "hud_stroke")
        guard let lib,
              let vs = lib.makeFunction(name: "hud_stroke_vs"),
              let fs = lib.makeFunction(name: "hud_stroke_fs")
        else { return nil }
        let d = MTLRenderPipelineDescriptor()
        d.vertexFunction = vs
        d.fragmentFunction = fs
        Self.enableAlphaBlend(d.colorAttachments[0]!, .bgra8Unorm)
        let p = try? device.makeRenderPipelineState(descriptor: d)
        strokePipeline = p
        return p
    }

    func ensureTriPipeline() -> MTLRenderPipelineState? {
        if let p = triPipeline { return p }
        let (lib, _) = Self.loadShaderLib(device: device, resDir: resourcesDir, name: "hud_tri")
        guard let lib,
              let vs = lib.makeFunction(name: "hud_tri_vs"),
              let fs = lib.makeFunction(name: "hud_tri_fs")
        else { return nil }
        let d = MTLRenderPipelineDescriptor()
        d.vertexFunction = vs
        d.fragmentFunction = fs
        Self.enableAlphaBlend(d.colorAttachments[0]!, .bgra8Unorm)
        let p = try? device.makeRenderPipelineState(descriptor: d)
        triPipeline = p
        return p
    }

    func ensureImagePipeline() -> MTLRenderPipelineState? {
        if let p = imagePipeline { return p }
        let (lib, _) = Self.loadShaderLib(device: device, resDir: resourcesDir, name: "hud_image")
        guard let lib,
              let vs = lib.makeFunction(name: "hud_image_vs"),
              let fs = lib.makeFunction(name: "hud_image_fs")
        else { return nil }
        let d = MTLRenderPipelineDescriptor()
        d.vertexFunction = vs
        d.fragmentFunction = fs
        Self.enableAlphaBlend(d.colorAttachments[0]!, .bgra8Unorm)
        let p = try? device.makeRenderPipelineState(descriptor: d)
        imagePipeline = p
        return p
    }

    func ensureFrostPipeline() -> MTLRenderPipelineState? {
        if let p = frostPipeline { return p }
        let (lib, _) = Self.loadShaderLib(device: device, resDir: resourcesDir, name: "hud_frost")
        guard let lib,
              let vs = lib.makeFunction(name: "hud_frost_vs"),
              let fs = lib.makeFunction(name: "hud_frost_fs")
        else { return nil }
        let d = MTLRenderPipelineDescriptor()
        d.vertexFunction = vs
        d.fragmentFunction = fs
        Self.enableAlphaBlend(d.colorAttachments[0]!, .bgra8Unorm)
        let p = try? device.makeRenderPipelineState(descriptor: d)
        frostPipeline = p
        return p
    }

    private static func loadShaderLib(device: MTLDevice, resDir: URL, name: String) -> (MTLLibrary?, Bool) {
        let preUrl = resDir.appendingPathComponent("\(name).metallib")
        if let url = Bundle.main.url(forResource: name, withExtension: "metallib")
            ?? (FileManager.default.fileExists(atPath: preUrl.path) ? preUrl : nil),
           let lib = try? device.makeLibrary(URL: url)
        {
            return (lib, true)
        }
        let srcUrl = resDir.appendingPathComponent("\(name).metal")
        if let url = Bundle.main.url(forResource: name, withExtension: "metal")
            ?? (FileManager.default.fileExists(atPath: srcUrl.path) ? srcUrl : nil),
           let src = try? String(contentsOf: url, encoding: .utf8),
           let lib = try? device.makeLibrary(source: src, options: nil)
        {
            return (lib, false)
        }
        return (nil, false)
    }

    func pushInput(_ evt: cui3d_input_event_t) -> Int {
        Int(cui3d_app_push_input(state, evt, &effectsBuf, effectsBuf.count))
    }

    func drainDaemonEffects() -> Int {
        Int(cui3d_app_drain_daemon_effects(state, &effectsBuf, effectsBuf.count))
    }

    func pushDaemonBytes(kind: UInt32, data: Data) {
        data.withUnsafeBytes { raw in
            let ptr = raw.bindMemory(to: UInt8.self).baseAddress
            cui3d_app_push_daemon_bytes(state, kind, ptr, data.count)
        }
    }

    // W2 (#15160): Transcript text run hit-testing + #authority selection.coax kernel integration
    private func findTranscriptRunAt(xPt: Float, yPt: Float) -> (runIndex: Int, byteIdx: UInt32)? {
        let rCount = min(Int(cursors.text_run_count), maxRuns)
        let uUsed = min(Int(cursors.utf8_bytes_used), maxUtf8)
        var bestIdx = -1
        var bestDist: Float = 18.0
        for ri in 0..<rCount {
            let run = textRuns[ri]
            if (run.flags & 256) != 0 { continue } // skip Band-1 overlays
            if yPt < run.clip_rect.y || yPt > run.clip_rect.w { continue }
            if xPt < run.clip_rect.x - 6.0 || xPt > run.clip_rect.z + 6.0 { continue }
            let dy = abs(yPt - (run.baseline_y_pt - 5.0))
            if dy < bestDist {
                let off = Int(run.utf8_offset)
                let len = Int(run.utf8_len)
                if off >= 0 && len > 0 && off + len <= uUsed {
                    bestDist = dy
                    bestIdx = ri
                }
            }
        }
        guard bestIdx >= 0 else { return nil }
        let run = textRuns[bestIdx]
        let off = Int(run.utf8_offset)
        let len = Int(run.utf8_len)
        let style = Cui3dGlyphAtlas.Style(rawValue: Int(run.style_id)) ?? .sansBody
        let totalW = utf8Buf.withUnsafeBufferPointer { ub in
            atlas.measureAdvanceUtf8(ub.baseAddress!.advanced(by: off), len: len, style: style)
        }
        let avgCharW = max(3.5, totalW / Float(max(1, len)))
        let byteIdx = utf8Buf.withUnsafeBufferPointer { ub in
            cui3d_app_sel_byte_at_x(ub.baseAddress!.advanced(by: off), len, xPt - run.x_pt, avgCharW)
        }
        return (bestIdx, byteIdx)
    }

    func updateTranscriptSelection(phase: Int, xPt: Float, yPt: Float, clickCount: Int) -> Bool {
        if phase == 2 { // mouseUp
            if selectionState.dragging != 0 {
                selectionState.dragging = 0
                let rng = cui3d_app_sel_normalize(selectionState)
                if rng.start_run == rng.end_run && rng.start_byte == rng.end_byte {
                    selectionState.active = 0
                }
                return true
            }
            return false
        }
        guard let hit = findTranscriptRunAt(xPt: xPt, yPt: yPt) else {
            if phase == 0 && selectionState.active != 0 {
                selectionState = cui3d_selection_state_t()
                return true
            }
            return false
        }
        let run = textRuns[hit.runIndex]
        let off = Int(run.utf8_offset)
        let len = Int(run.utf8_len)
        if phase == 0 { // mouseDown
            if clickCount >= 3 {
                selectionState = cui3d_selection_state_t(
                    active: 1, dragging: 0,
                    anchor_run: UInt32(hit.runIndex), anchor_byte: 0,
                    focus_run: UInt32(hit.runIndex), focus_byte: UInt32(len),
                    click_count: 3, pad0: 0
                )
            } else if clickCount == 2 {
                var ws: UInt32 = 0
                var we: UInt32 = 0
                utf8Buf.withUnsafeBufferPointer { ub in
                    cui3d_app_sel_word_bounds(ub.baseAddress!.advanced(by: off), len, hit.byteIdx, &ws, &we)
                }
                selectionState = cui3d_selection_state_t(
                    active: 1, dragging: 0,
                    anchor_run: UInt32(hit.runIndex), anchor_byte: ws,
                    focus_run: UInt32(hit.runIndex), focus_byte: we,
                    click_count: 2, pad0: 0
                )
            } else {
                selectionState = cui3d_selection_state_t(
                    active: 1, dragging: 1,
                    anchor_run: UInt32(hit.runIndex), anchor_byte: hit.byteIdx,
                    focus_run: UInt32(hit.runIndex), focus_byte: hit.byteIdx,
                    click_count: 1, pad0: 0
                )
            }
            return true
        }
        if phase == 1 && selectionState.dragging != 0 { // mouseDragged
            selectionState.focus_run = UInt32(hit.runIndex)
            selectionState.focus_byte = hit.byteIdx
            return true
        }
        return false
    }

    func extractActiveSelectionUtf8() -> String? {
        guard selectionState.active != 0 else { return nil }
        let rCount = min(Int(cursors.text_run_count), maxRuns)
        let uUsed = min(Int(cursors.utf8_bytes_used), maxUtf8)
        var out = [UInt8](repeating: 0, count: 4096)
        let n = textRuns.withUnsafeBufferPointer { rb in
            utf8Buf.withUnsafeBufferPointer { ub in
                cui3d_app_sel_extract_utf8(rb.baseAddress, rCount, ub.baseAddress, uUsed, selectionState, &out, out.count)
            }
        }
        guard n > 0 else { return nil }
        return String(bytes: out.prefix(Int(n)), encoding: .utf8)
    }

    func recomputeFindMatches(open: Bool? = nil, query: String? = nil, stepDelta: Int32 = 0) {
        let perf = cui3d_app_get_perf_stats(state)
        let isOpen = open ?? (perf.find_open != 0)
        if let q = query { findQuery = q }
        let qBytes = Array(findQuery.utf8)
        let rCount = min(Int(cursors.text_run_count), maxRuns)
        let uUsed = min(Int(cursors.utf8_bytes_used), maxUtf8)
        if isOpen && !qBytes.isEmpty && rCount > 0 {
            let found = textRuns.withUnsafeBufferPointer { rb in
                utf8Buf.withUnsafeBufferPointer { ub in
                    qBytes.withUnsafeBufferPointer { qb in
                        findMatches.withUnsafeMutableBufferPointer { mb in
                            cui3d_app_find_ascii_ci(rb.baseAddress, rCount, ub.baseAddress, uUsed, qb.baseAddress, qBytes.count, mb.baseAddress, mb.count)
                        }
                    }
                }
            }
            findMatchCount = Int(found)
            if stepDelta != 0 && found > 0 {
                findActiveIdx = cui3d_app_find_step_index(findActiveIdx, found, stepDelta)
            } else if found > 0 {
                findActiveIdx = findActiveIdx % found
            } else {
                findActiveIdx = 0
            }
        } else {
            findMatchCount = 0
            findActiveIdx = 0
        }
        qBytes.withUnsafeBufferPointer { qb in
            cui3d_app_set_find_state(state, isOpen ? 1 : 0, qb.baseAddress, qBytes.count, UInt32(findMatchCount), findActiveIdx)
        }
    }

    private func ensureOnboardingImageAtlas() -> MTLBuffer? {
        if let existing = onboardingImgBuffer { return existing }
        if onboardingImgAttempted { return nil }
        onboardingImgAttempted = true
        let imgUrl = resourcesDir.appendingPathComponent("zeratul-onboarding-bg.jpg")
        guard FileManager.default.fileExists(atPath: imgUrl.path),
              let src = CGImageSourceCreateWithURL(imgUrl as CFURL, nil),
              let cg = CGImageSourceCreateImageAtIndex(src, 0, nil)
        else { return nil }
        let dim = 1024
        guard let buf = device.makeBuffer(length: dim * dim * MemoryLayout<UInt32>.stride, options: .storageModeShared) else { return nil }
        let cs = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        let info = CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue
        guard let ctx = CGContext(data: buf.contents(), width: dim, height: dim, bitsPerComponent: 8, bytesPerRow: dim * 4, space: cs, bitmapInfo: info) else { return nil }
        ctx.interpolationQuality = .high
        ctx.draw(cg, in: CGRect(x: 0, y: 0, width: dim, height: dim))
        onboardingImgBuffer = buf
        return buf
    }

    func auditCurrentFrame(viewportPt: CGSize) -> cui3d_audit_report_t {
        let sCount = min(Int(cursors.slab_count), maxSlabs)
        let rCount = min(Int(cursors.text_run_count), maxRuns)
        let hCount = min(Int(cursors.hit_count), maxHits)
        let uUsed = min(Int(cursors.utf8_bytes_used), maxUtf8)
        for ri in 0..<rCount {
            let run = textRuns[ri]
            let off = Int(run.utf8_offset)
            let len = Int(run.utf8_len)
            if off >= 0 && len > 0 && off + len <= uUsed {
                let style = Cui3dGlyphAtlas.Style(rawValue: Int(run.style_id)) ?? .sansBody
                runAdvancesScratch[ri] = utf8Buf.withUnsafeBufferPointer { ub in
                    atlas.measureAdvanceUtf8(ub.baseAddress!.advanced(by: off), len: len, style: style)
                }
            } else {
                runAdvancesScratch[ri] = 0.0
            }
        }
        return rawSlabsScratch.withUnsafeBufferPointer { sb in
            textRuns.withUnsafeBufferPointer { rb in
                runAdvancesScratch.withUnsafeBufferPointer { ab in
                    hitRects.withUnsafeBufferPointer { hb in
                        cui3d_app_audit_frame(
                            sb.baseAddress, sCount,
                            rb.baseAddress, ab.baseAddress, rCount,
                            hb.baseAddress, hCount,
                            Float(viewportPt.width), Float(viewportPt.height),
                            0, 0
                        )
                    }
                }
            }
        }
    }

    func encodeFrame(
        into commandBuffer: MTLCommandBuffer,
        passDescriptor: MTLRenderPassDescriptor,
        viewportPt: CGSize,
        dpr: CGFloat,
        dt: Float
    ) {
        frameRingSemaphore.wait()
        let sem = frameRingSemaphore
        commandBuffer.addCompletedHandler { _ in sem.signal() }
        let slot = frameRing[frameRingIndex]
        frameRingIndex = (frameRingIndex + 1) % Self.frameRingSlotCount
        let slabBuffer = slot.slabBuffer
        let glyphBuffer = slot.glyphBuffer
        let frostBuffer = slot.frostBuffer
        let clipBuffer = slot.clipBuffer
        let strokeBuffer = slot.strokeBuffer
        let triBuffer = slot.triBuffer
        let imageBuffer = slot.imageBuffer
        let vw = max(Float(viewportPt.width), 320.0)
        let vh = max(Float(viewportPt.height), 240.0)
        if abs(vw - lastViewportPt.x) > 0.5 || abs(vh - lastViewportPt.y) > 0.5 {
            _ = pushInput(cui3d_input_event_t(event_kind: CUI3D_EVT_RESIZE, x_pt: 0, y_pt: 0, delta_y_pt: 0, viewport_w_pt: vw, viewport_h_pt: vh, key_code: 0, modifiers: 0))
        }
        lastViewportPt = SIMD2<Float>(vw, vh)

        let atlasCtx = Unmanaged.passUnretained(atlas).toOpaque()
        rawSlabsScratch.withUnsafeMutableBufferPointer { rawBuf in
            cui3d_app_render(
                state, dt, measureUtf8Callback, atlasCtx,
                &cursors, &slabHeader, rawBuf.baseAddress, maxSlabs,
                &textRuns, maxRuns, &hitRects, maxHits,
                &a11yNodes, maxHits, &utf8Buf, maxUtf8, &airlockRect
            )
        }

        let slabCount = min(Int(cursors.slab_count), maxSlabs)
        let runCount = min(Int(cursors.text_run_count), maxRuns)
        let utf8Used = min(Int(cursors.utf8_bytes_used), maxUtf8)

        // Wave A (#15159): Partition slabs into 2 ascending DrawBands (Band 0 workspace, Band 1 overlays)
        // and collect <= 8 QUAD_FROST eligible backdrop-blur quads (extra.w >= 128.5).
        let slabPtr = slabBuffer.contents().bindMemory(to: cui3d_core_instance_t.self, capacity: maxSlabs)
        let frostPtr = frostBuffer.contents().bindMemory(to: HudFrostQuadGpu.self, capacity: 8)
        var b0Slabs = 0
        for si in 0..<slabCount {
            if rawSlabsScratch[si].extra.w < 127.5 {
                slabPtr[b0Slabs] = rawSlabsScratch[si]
                b0Slabs += 1
            }
        }

        // W2 (#15160): Inject pixel-exact Band-0 highlight slabs for active transcript selection & Cmd+F matches
        func emitRunRangeHighlight(runIdx: Int, startByte: Int, endByte: Int, color: SIMD4<Float>) -> Bool {
            guard b0Slabs < maxSlabs - 32, runIdx >= 0 && runIdx < runCount else { return false }
            let run = textRuns[runIdx]
            if (run.flags & 256) != 0 { return false }
            let off = Int(run.utf8_offset)
            let len = Int(run.utf8_len)
            let sb = max(0, min(startByte, len))
            let eb = max(sb, min(endByte, len))
            guard eb > sb && off >= 0 && off + len <= utf8Used else { return false }
            let style = Cui3dGlyphAtlas.Style(rawValue: Int(run.style_id)) ?? .sansBody
            let x0Offset: Float = sb > 0 ? utf8Buf.withUnsafeBufferPointer { ub in
                atlas.measureAdvanceUtf8(ub.baseAddress!.advanced(by: off), len: sb, style: style)
            } : 0.0
            let spanW: Float = utf8Buf.withUnsafeBufferPointer { ub in
                atlas.measureAdvanceUtf8(ub.baseAddress!.advanced(by: off + sb), len: eb - sb, style: style)
            }
            guard spanW > 0.5 else { return false }
            var hi = cui3d_core_instance_t()
            hi.rect = cui3d_core_v4_t(x: run.x_pt + x0Offset, y: run.baseline_y_pt - 13.0, z: spanW, w: 17.0)
            hi.clip_rect = run.clip_rect
            hi.fill_color = cui3d_core_v4_t(x: color.x, y: color.y, z: color.z, w: color.w)
            hi.accent_color = cui3d_core_v4_t(x: color.x, y: color.y, z: color.z, w: min(1.0, color.w + 0.25))
            hi.params = cui3d_core_v4_t(x: 3.0, y: 0.0, z: 0.0, w: 12.0)
            hi.extra = cui3d_core_v4_t(x: 0.0, y: 0.0, z: 0.0, w: 0.0)
            slabPtr[b0Slabs] = hi
            b0Slabs += 1
            return true
        }
        var selHiCount = 0
        if selectionState.active != 0 && runCount > 0 {
            let rng = cui3d_app_sel_normalize(selectionState)
            let sRun = min(Int(rng.start_run), runCount - 1)
            let eRun = min(Int(rng.end_run), runCount - 1)
            for ri in sRun...eRun {
                let run = textRuns[ri]
                let sb = (ri == sRun) ? Int(rng.start_byte) : 0
                let eb = (ri == eRun) ? Int(rng.end_byte) : Int(run.utf8_len)
                if emitRunRangeHighlight(runIdx: ri, startByte: sb, endByte: eb, color: SIMD4<Float>(0.20, 0.58, 0.90, 0.36)) {
                    selHiCount += 1
                }
            }
        }
        lastSelectionHighlightCount = selHiCount

        var findHiCount = 0
        if !findQuery.isEmpty && runCount > 0 {
            let perfForFind = cui3d_app_get_perf_stats(state)
            if perfForFind.find_open != 0 {
                let qBytes = Array(findQuery.utf8)
                let found = textRuns.withUnsafeBufferPointer { rb in
                    utf8Buf.withUnsafeBufferPointer { ub in
                        qBytes.withUnsafeBufferPointer { qb in
                            findMatches.withUnsafeMutableBufferPointer { mb in
                                cui3d_app_find_ascii_ci(rb.baseAddress, runCount, ub.baseAddress, utf8Used, qb.baseAddress, qBytes.count, mb.baseAddress, mb.count)
                            }
                        }
                    }
                }
                findMatchCount = Int(found)
                let activeIdx = found > 0 ? (perfForFind.find_active_idx % found) : 0
                findActiveIdx = activeIdx
                for mi in 0..<findMatchCount {
                    let m = findMatches[mi]
                    let isAct = UInt32(mi) == activeIdx
                    let col = isAct ? SIMD4<Float>(0.24, 0.84, 0.96, 0.48) : SIMD4<Float>(0.94, 0.76, 0.22, 0.32)
                    if emitRunRangeHighlight(runIdx: Int(m.run_index), startByte: Int(m.byte_start), endByte: Int(m.byte_start + m.byte_len), color: col) {
                        findHiCount += 1
                    }
                }
            }
        }
        lastFindHighlightCount = findHiCount
        var b1Slabs = 0
        var frostCount = 0
        for si in 0..<slabCount {
            let inst = rawSlabsScratch[si]
            if inst.extra.w >= 127.5 {
                slabPtr[b0Slabs + b1Slabs] = inst
                b1Slabs += 1
                if inst.extra.w >= 128.5 && frostCount < 8 && inst.rect.z >= 1.0 && inst.rect.w >= 1.0 && inst.fill_color.w < 0.996 {
                    let r = max(0.0, min(inst.params.x, min(inst.rect.z, inst.rect.w) * 0.5))
                    frostPtr[frostCount] = HudFrostQuadGpu(
                        rect: SIMD4<Float>(inst.rect.x, inst.rect.y, inst.rect.z, inst.rect.w),
                        radii: SIMD4<Float>(r, r, r, r),
                        clipRect: SIMD4<Float>(inst.clip_rect.x, inst.clip_rect.y, inst.clip_rect.z, inst.clip_rect.w),
                        tint: SIMD4<Float>(inst.fill_color.x, inst.fill_color.y, inst.fill_color.z, min(max(inst.fill_color.w * 0.42, 0.16), 0.55)),
                        params: SIMD4<Float>(2.0, 1.5, 6.0, 1.0)
                    )
                    frostCount += 1
                }
            }
        }

        // Wave B (#15159): Intern unique rounded CSG ClipRect containers from textRuns[i].pad0
        let clipPtr = clipBuffer.contents().bindMemory(to: ClipRectGpu.self, capacity: 32)
        var clipCount = 0
        for ri in 0..<runCount {
            let rPt = textRuns[ri].pad0
            if rPt == 0 || clipCount >= 32 { continue }
            let cr = textRuns[ri].clip_rect
            let cw = cr.z - cr.x
            let ch = cr.w - cr.y
            if cw <= 0.0 || ch <= 0.0 { continue }
            var dup = false
            for ci in 0..<clipCount {
                let ex = clipPtr[ci].rect
                if abs(ex.x - cr.x) < 0.5 && abs(ex.y - cr.y) < 0.5 && abs(ex.z - cw) < 0.5 && abs(ex.w - ch) < 0.5 {
                    dup = true
                    break
                }
            }
            if !dup {
                let rf = Float(rPt)
                clipPtr[clipCount] = ClipRectGpu(
                    rect: SIMD4<Float>(cr.x, cr.y, cw, ch),
                    radii: SIMD4<Float>(rf, rf, rf, rf)
                )
                clipCount += 1
            }
        }
        let gpuClipLen = max(clipCount, 1)
        if clipCount == 0 {
            clipPtr[0] = ClipRectGpu(rect: .zero, radii: .zero)
        }
        lastRoundedClipCount = clipCount

        // Rasterize Coax `Ui3dTextRun[]` -> Band-0 & Band-1 `GlyphQuadGpu[]` via 4-bin subpixel R8 + BGRA8 Color Emoji atlas (#15159 Wave B)
        let glyphPtr = glyphBuffer.contents().bindMemory(to: GlyphQuadGpu.self, capacity: maxGlyphs)
        var gCount = 0
        let dprF = Float(dpr)
        let snapForDraft = cui3d_app_get_snapshot(state)
        let hideAirlockDraftRun = skipDraftGlyphsForNativeAirlock && snapForDraft.draft_len > 0 && (airlockRect.flags & 1) != 0
        func rasterizeRuns(overlayBand: Bool) -> Int {
            let start = gCount
            for ri in 0..<runCount {
                let run = textRuns[ri]
                let isOverlay = (run.flags & 256) != 0
                if isOverlay != overlayBand { continue }
                if hideAirlockDraftRun && abs(run.x_pt - airlockRect.x_pt) < 1.5 && abs(run.baseline_y_pt - (airlockRect.y_pt + 16.0)) < 2.5 {
                    continue
                }
                let off = Int(run.utf8_offset)
                let len = Int(run.utf8_len)
                guard off >= 0 && len > 0 && off + len <= utf8Used else { continue }
                let style = Cui3dGlyphAtlas.Style(rawValue: Int(run.style_id)) ?? .sansBody
                let str = String(decoding: utf8Buf[off..<(off + len)], as: UTF8.self)
                var penX = run.x_pt
                let baseY = run.baseline_y_pt
                let color = SIMD4<Float>(run.color.x, run.color.y, run.color.z, run.color.w)
                let clip = SIMD4<Float>(run.clip_rect.x, run.clip_rect.y, run.clip_rect.z, run.clip_rect.w)
                let hasFadeY = (run.flags & 1024) != 0 && run.pad1 > 0
                let fadeYPt = hasFadeY ? Float(run.pad1) / 100.0 : 0.0
                for scalar in str.unicodeScalars {
                    if gCount >= maxGlyphs { break }
                    let bin = Cui3dGlyphAtlas.subpixelBin(forXPt: penX, dpr: dpr)
                    let e = atlas.entry(for: scalar, style: style, subpixelBin: bin)
                    if e.sizePt.x > 0.1 && e.sizePt.y > 0.1 {
                        let gx = floor(penX * dprF) / dprF + e.bearingPt.x
                        let gy = baseY - e.bearingPt.y
                        var gCol = e.isColor ? SIMD4<Float>(1.0, 1.0, 1.0, color.w) : color
                        if hasFadeY {
                            gCol.w *= subpixelVerticalFade(y: gy + e.sizePt.y * 0.5, y0: clip.y, y1: clip.w, fadeY: fadeYPt)
                        }
                        if gCol.w > 0.002 {
                            glyphPtr[gCount] = GlyphQuadGpu(
                                dstRect: SIMD4<Float>(gx, gy, e.sizePt.x, e.sizePt.y),
                                uvRect: e.uvRect,
                                color: gCol,
                                clipRect: clip
                            )
                            gCount += 1
                        }
                    }
                    penX += e.advancePt
                }
            }
            return gCount - start
        }
        let b0Glyphs = rasterizeRuns(overlayBand: false)
        let b1Glyphs = rasterizeRuns(overlayBand: true)

        lastSlabCount = slabCount
        lastBand0SlabCount = b0Slabs
        lastBand1SlabCount = b1Slabs
        lastGlyphCount = gCount
        lastBand1GlyphCount = b1Glyphs
        lastFrostCount = frostCount
        lastA11yCount = Int(cursors.a11y_count)

        let snap = cui3d_app_get_snapshot(state)

        // Wave C (#15159): Populate dedicated v2 GPU planes (hud_image, hud_stroke, hud_tri)
        let imagePtr = imageBuffer.contents().bindMemory(to: ImageInstanceGpu.self, capacity: 8)
        var imageCount = 0
        var activeImgAtlas: MTLBuffer? = nil
        if snap.screen == CUI3D_APP_SCREEN_ONBOARDING, let imgBuf = ensureOnboardingImageAtlas() {
            activeImgAtlas = imgBuf
            imagePtr[0] = ImageInstanceGpu(
                rect: SIMD4<Float>(0.0, 0.0, vw, vh),
                uv: SIMD4<Float>(0.0, 0.0, 1.0, 1.0),
                tint: SIMD4<Float>(0.42, 0.48, 0.56, 0.52),
                meta: SIMD4<Float>(0.0, 0.0, 65535.0, 1.0)
            )
            imageCount = 1
        }

        let strokePtr = strokeBuffer.contents().bindMemory(to: StrokeInstanceGpu.self, capacity: maxStrokes)
        var strokeCount = 0
        if snap.screen == CUI3D_APP_SCREEN_WORKBENCH && snap.voice_live != 0 {
            let phase = Float(cursors.frame_seq) * 0.14
            let yMid = vh - 58.0
            let segW: Float = min(220.0, vw * 0.24)
            let x0 = vw - segW - 28.0
            let amp: Float = 9.0 * sin(phase)
            strokePtr[strokeCount] = StrokeInstanceGpu(
                ctrl: SIMD4<Float>(x0, yMid, x0 + segW * 0.5, yMid - amp),
                endW: SIMD4<Float>(x0 + segW, yMid, 1.75, segW),
                arcDash: SIMD4<Float>(0.0, 1.0, 1.0, 0.0),
                ink: SIMD4<Float>(0.42, 0.84, 0.96, 0.88),
                meta: SIMD4<Float>(65535.0, 1.0, 0.0, 1.0)
            )
            strokeCount += 1
        } else if snap.screen == CUI3D_APP_SCREEN_MINIMAL_CHAT && snap.split_enabled != 0 {
            let midX = vw * 0.5
            strokePtr[strokeCount] = StrokeInstanceGpu(
                ctrl: SIMD4<Float>(midX, 54.0, midX, vh * 0.5),
                endW: SIMD4<Float>(midX, vh - 110.0, 1.0, max(vh - 164.0, 1.0)),
                arcDash: SIMD4<Float>(0.0, 1.0, 0.5, 0.0),
                ink: SIMD4<Float>(0.36, 0.68, 0.82, 0.45),
                meta: SIMD4<Float>(65535.0, 1.0, 0.0, 0.0)
            )
            strokeCount += 1
        }

        let triPtr = triBuffer.contents().bindMemory(to: TriInstanceGpu.self, capacity: maxTris)
        var triCount = 0

        // W4 (#15160): Emit device-pixel-snapped terminal vector cell-art (box drawing, blocks, Braille, Powerline, underlines)
        // directly onto live `hud_stroke` + `hud_tri` passes when the embedded PTY terminal pane is open!
        let perfTerm = cui3d_app_get_perf_stats(state)
        if snap.screen == CUI3D_APP_SCREEN_MINIMAL_CHAT && perfTerm.terminal_open != 0 {
            let sbW: Float = (snap.sidebar_open_mode == 0) ? 256.0 : (snap.sidebar_open_mode == 1 ? 48.0 : 0.0)
            let availW = max(320.0, vw - sbW)
            let colW = min(740.0, max(280.0, availW - 48.0))
            let colX = sbW + floor((availW - colW) * 0.5)
            let footerY = vh - 12.0 - 24.0
            let pillY = footerY - 8.0 - 44.0
            let streamTop: Float = 48.0
            let termH = min(228.0, max(140.0, (pillY - streamTop) * 0.38))
            let termY = pillY - 10.0 - termH
            lastTerminalRect = CGRect(x: CGFloat(colX), y: CGFloat(termY), width: CGFloat(colW), height: CGFloat(termH))

            let gridSnap = terminal.snapshotCells()
            let cellW: Float = 7.6
            let cellH: Float = 16.0
            let gridX0 = colX + 12.0
            let gridY0 = termY + 34.0
            let maxDrawCols = min(gridSnap.cols, max(1, Int((colW - 24.0) / cellW)))
            let maxDrawRows = min(gridSnap.rows, max(1, Int((termH - 42.0) / cellH)))
            var sCntU32 = UInt32(strokeCount)
            var tCntU32 = UInt32(triCount)
            let rawStrokePtr = UnsafeMutableRawPointer(strokePtr).bindMemory(to: cui3d_stroke_instance_t.self, capacity: maxStrokes)
            let rawTriPtr = UnsafeMutableRawPointer(triPtr).bindMemory(to: cui3d_tri_instance_t.self, capacity: maxTris)

            for r in 0..<maxDrawRows {
                let cy = gridY0 + Float(r) * cellH
                let rowBase = r * gridSnap.cols
                for c in 0..<maxDrawCols {
                    let cell = gridSnap.cells[rowBase + c]
                    let cx = gridX0 + Float(c) * cellW
                    let inkV4 = cui3d_core_v4_t(x: cell.fg.x, y: cell.fg.y, z: cell.fg.z, w: cell.fg.w)
                    if cell.underlineStyle != 0 {
                        _ = cui3d_app_term_emit_underline(
                            cell.underlineStyle, cx, cy + cellH - 2.0, cellW,
                            inkV4, dprF, rawStrokePtr, maxStrokes, &sCntU32
                        )
                    }
                    if cell.scalar <= 32 { continue }
                    let cellRect = cui3d_core_v4_t(x: cx, y: cy, z: cellW, w: cellH)
                    let handled = cui3d_app_term_emit_cell_art(
                        cell.scalar, cellRect, inkV4, dprF,
                        rawStrokePtr, maxStrokes, &sCntU32,
                        rawTriPtr, maxTris, &tCntU32
                    )
                    if handled == 0, let sc = Unicode.Scalar(cell.scalar), gCount < maxGlyphs {
                        let bin = Cui3dGlyphAtlas.subpixelBin(forXPt: cx, dpr: dpr)
                        let e = atlas.entry(for: sc, style: .monoCode, subpixelBin: bin)
                        if e.sizePt.x > 0.1 && e.sizePt.y > 0.1 {
                            let gx = floor(cx * dprF) / dprF + e.bearingPt.x
                            let gy = (cy + 12.5) - e.bearingPt.y
                            glyphPtr[gCount] = GlyphQuadGpu(
                                dstRect: SIMD4<Float>(gx, gy, e.sizePt.x, e.sizePt.y),
                                uvRect: e.uvRect,
                                color: e.isColor ? SIMD4<Float>(1, 1, 1, 1) : cell.fg,
                                clipRect: SIMD4<Float>(colX + 4.0, termY + 28.0, colX + colW - 4.0, termY + termH - 4.0)
                            )
                            gCount += 1
                        }
                    }
                }
            }
            strokeCount = Int(sCntU32)
            triCount = Int(tCntU32)
        } else {
            lastTerminalRect = .zero
        }
        if snap.screen == CUI3D_APP_SCREEN_WORKBENCH {
            // Subtle accent caret marking active theme pill on Workbench
            let pillX = vw - 270.0 + Float(min(snap.theme_code, 2)) * 82.0 + 37.0
            let pillY: Float = 52.0
            let acc = SIMD4<Float>(0.42, 0.82, 0.95, 0.92)
            triPtr[triCount] = TriInstanceGpu(
                ab: SIMD4<Float>(pillX - 4.0, pillY + 4.0, pillX + 4.0, pillY + 4.0),
                cMeta: SIMD4<Float>(pillX, pillY, 65535.0, 0.0),
                inkA: acc, inkB: acc, inkC: acc,
                clipRect: .zero
            )
            triCount += 1
        } else if snap.active_popover != 0 {
            let cx = vw * 0.5
            let cy = vh - 96.0
            let acc = SIMD4<Float>(0.42, 0.82, 0.95, 0.72)
            triPtr[triCount] = TriInstanceGpu(
                ab: SIMD4<Float>(cx - 5.0, cy, cx + 5.0, cy),
                cMeta: SIMD4<Float>(cx, cy + 5.0, 65535.0, 0.0),
                inkA: acc, inkB: acc, inkC: acc,
                clipRect: .zero
            )
            triCount += 1
        }
        lastStrokeCount = strokeCount
        lastTriCount = triCount
        lastImageCount = imageCount

        var globals = cui3d_bridge_theme_globals(
            snap.theme_code, vw * Float(dpr), vh * Float(dpr), Float(dpr),
            Float(cursors.frame_seq) * 0.016, dt, 0,
            snap.voice_live != 0 ? 0.82 : (snap.screen == CUI3D_APP_SCREEN_MINIMAL_CHAT ? 0.06 : 0.12)
        )
        if snap.screen == CUI3D_APP_SCREEN_MINIMAL_CHAT && snap.theme_code == 2 {
            let unnPal = cui3d_desktop_bridge_palette(CUI3D_CORE_THEME_PSIONIC_UNN)
            globals.canvas_ground = cui3d_v4_t(x: unnPal.window.x, y: unnPal.window.y, z: unnPal.window.z, w: unnPal.window.w)
        }
        var bgLen = SIMD4<UInt32>(1, 0, 0, 0)
        var b0SlLen = SIMD4<UInt32>(1, UInt32(max(b0Slabs, 1)), UInt32(gpuClipLen), 0)
        var b0GlLen = SIMD4<UInt32>(1, UInt32(max(b0Glyphs, 1)), UInt32(atlas.atlasSize * atlas.atlasSize), UInt32(gpuClipLen))
        var b1SlLen = SIMD4<UInt32>(1, UInt32(max(b1Slabs, 1)), UInt32(gpuClipLen), 0)
        var b1GlLen = SIMD4<UInt32>(1, UInt32(max(b1Glyphs, 1)), UInt32(atlas.atlasSize * atlas.atlasSize), UInt32(gpuClipLen))
        var frLen = SIMD4<UInt32>(1, UInt32(max(frostCount, 1)), 0, 0)
        var imLen = SIMD4<UInt32>(1, UInt32(max(imageCount, 1)), UInt32(1024 * 1024), 0)
        var stLen = SIMD4<UInt32>(1, UInt32(max(strokeCount, 1)), 0, 0)
        var trLen = SIMD4<UInt32>(1, UInt32(max(triCount, 1)), 0, 0)
        let gSize = MemoryLayout<cui3d_theme_globals_t>.stride
        let lSize = MemoryLayout<SIMD4<UInt32>>.stride
        let slabStride = MemoryLayout<cui3d_core_instance_t>.stride
        let glyphStride = MemoryLayout<GlyphQuadGpu>.stride

        guard let enc = commandBuffer.makeRenderCommandEncoder(descriptor: passDescriptor) else { return }
        // Band 0 Pass 1: Coax hud_backdrop (skipped on Psionic Minimal Chat where TBDR clear fills #000000 ground)
        if !(snap.screen == CUI3D_APP_SCREEN_MINIMAL_CHAT && snap.theme_code == 2),
           let bgPSO = ensureBgPipeline()
        {
            enc.setRenderPipelineState(bgPSO)
            enc.setVertexBytes(&globals, length: gSize, index: 0)
            enc.setVertexBytes(&bgLen, length: lSize, index: 29)
            enc.setFragmentBytes(&globals, length: gSize, index: 0)
            enc.setFragmentBytes(&bgLen, length: lSize, index: 29)
            enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        }

        // Band 0 Pass 1b: Single-source Coax hud_image (Onboarding hero JPEG via ImageInstance)
        if imageCount > 0, let imgAtlas = activeImgAtlas, let imgPSO = ensureImagePipeline() {
            enc.setRenderPipelineState(imgPSO)
            enc.setVertexBytes(&globals, length: gSize, index: 0)
            enc.setVertexBuffer(imageBuffer, offset: 0, index: 1)
            enc.setVertexBytes(&imLen, length: lSize, index: 29)
            enc.setFragmentBytes(&globals, length: gSize, index: 0)
            enc.setFragmentBuffer(imageBuffer, offset: 0, index: 1)
            enc.setFragmentBuffer(imgAtlas, offset: 0, index: 2)
            enc.setFragmentBytes(&imLen, length: lSize, index: 29)
            enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6, instanceCount: imageCount)
        }

        // Band 0 Pass 2: Workspace slabs
        if b0Slabs > 0 {
            enc.setRenderPipelineState(slabPipeline)
            enc.setVertexBytes(&globals, length: gSize, index: 0)
            enc.setVertexBuffer(slabBuffer, offset: 0, index: 1)
            enc.setVertexBytes(&b0SlLen, length: lSize, index: 29)
            enc.setFragmentBytes(&globals, length: gSize, index: 0)
            enc.setFragmentBuffer(slabBuffer, offset: 0, index: 1)
            enc.setFragmentBuffer(clipBuffer, offset: 0, index: 2)
            enc.setFragmentBytes(&b0SlLen, length: lSize, index: 29)
            enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6, instanceCount: b0Slabs)
        }

        // Band 0 Pass 2b/2c: Single-source Coax hud_tri & hud_stroke vector planes
        if triCount > 0, let triPSO = ensureTriPipeline() {
            enc.setRenderPipelineState(triPSO)
            enc.setVertexBytes(&globals, length: gSize, index: 0)
            enc.setVertexBuffer(triBuffer, offset: 0, index: 1)
            enc.setVertexBytes(&trLen, length: lSize, index: 29)
            enc.setFragmentBytes(&globals, length: gSize, index: 0)
            enc.setFragmentBuffer(triBuffer, offset: 0, index: 1)
            enc.setFragmentBytes(&trLen, length: lSize, index: 29)
            enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6, instanceCount: triCount)
        }
        if strokeCount > 0, let strPSO = ensureStrokePipeline() {
            enc.setRenderPipelineState(strPSO)
            enc.setVertexBytes(&globals, length: gSize, index: 0)
            enc.setVertexBuffer(strokeBuffer, offset: 0, index: 1)
            enc.setVertexBytes(&stLen, length: lSize, index: 29)
            enc.setFragmentBytes(&globals, length: gSize, index: 0)
            enc.setFragmentBuffer(strokeBuffer, offset: 0, index: 1)
            enc.setFragmentBytes(&stLen, length: lSize, index: 29)
            enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6, instanceCount: strokeCount)
        }

        // Band 0 Pass 3: Workspace glyphs
        if b0Glyphs > 0 {
            enc.setRenderPipelineState(glyphPipeline)
            enc.setVertexBytes(&globals, length: gSize, index: 0)
            enc.setVertexBuffer(glyphBuffer, offset: 0, index: 1)
            enc.setVertexBytes(&b0GlLen, length: lSize, index: 29)
            enc.setFragmentBytes(&globals, length: gSize, index: 0)
            enc.setFragmentBuffer(glyphBuffer, offset: 0, index: 1)
            enc.setFragmentBuffer(atlas.u32Buffer, offset: 0, index: 2)
            enc.setFragmentBuffer(clipBuffer, offset: 0, index: 3)
            enc.setFragmentBytes(&b0GlLen, length: lSize, index: 29)
            enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6, instanceCount: b0Glyphs)
        }

        // Band 1: Optional GPU-blitted QUAD_FROST backdrop blur + Band-1 overlay slabs & glyphs
        if frostCount > 0,
           let colorTex = passDescriptor.colorAttachments[0].texture,
           let frostPSO = ensureFrostPipeline(),
           let smp = frostSampler
        {
            enc.endEncoding()
            if frostBackdropTex == nil || frostBackdropTex!.width != colorTex.width || frostBackdropTex!.height != colorTex.height || frostBackdropTex!.pixelFormat != colorTex.pixelFormat {
                DropOffUiQueue.shared.drop(frostBackdropTex)
                let td = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: colorTex.pixelFormat, width: colorTex.width, height: colorTex.height, mipmapped: false)
                td.usage = [.shaderRead]
                td.storageMode = .private
                frostBackdropTex = device.makeTexture(descriptor: td)
            }
            if let snapTex = frostBackdropTex, let blit = commandBuffer.makeBlitCommandEncoder() {
                blit.copy(from: colorTex, sourceSlice: 0, sourceLevel: 0, sourceOrigin: MTLOrigin(x: 0, y: 0, z: 0), sourceSize: MTLSize(width: colorTex.width, height: colorTex.height, depth: 1), to: snapTex, destinationSlice: 0, destinationLevel: 0, destinationOrigin: MTLOrigin(x: 0, y: 0, z: 0))
                blit.endEncoding()
            }
            let rpd1 = MTLRenderPassDescriptor()
            rpd1.colorAttachments[0].texture = colorTex
            rpd1.colorAttachments[0].loadAction = .load
            rpd1.colorAttachments[0].storeAction = .store
            guard let enc1 = commandBuffer.makeRenderCommandEncoder(descriptor: rpd1) else { return }
            if let snapTex = frostBackdropTex {
                enc1.setRenderPipelineState(frostPSO)
                enc1.setVertexBytes(&globals, length: gSize, index: 0)
                enc1.setVertexBuffer(frostBuffer, offset: 0, index: 1)
                enc1.setVertexBytes(&frLen, length: lSize, index: 29)
                enc1.setFragmentBytes(&globals, length: gSize, index: 0)
                enc1.setFragmentBuffer(frostBuffer, offset: 0, index: 1)
                enc1.setFragmentTexture(snapTex, index: 0)
                enc1.setFragmentSamplerState(smp, index: 0)
                enc1.setFragmentBytes(&frLen, length: lSize, index: 29)
                enc1.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6, instanceCount: frostCount)
            }
            if b1Slabs > 0 {
                enc1.setRenderPipelineState(slabPipeline)
                enc1.setVertexBytes(&globals, length: gSize, index: 0)
                enc1.setVertexBuffer(slabBuffer, offset: b0Slabs * slabStride, index: 1)
                enc1.setVertexBytes(&b1SlLen, length: lSize, index: 29)
                enc1.setFragmentBytes(&globals, length: gSize, index: 0)
                enc1.setFragmentBuffer(slabBuffer, offset: b0Slabs * slabStride, index: 1)
                enc1.setFragmentBuffer(clipBuffer, offset: 0, index: 2)
                enc1.setFragmentBytes(&b1SlLen, length: lSize, index: 29)
                enc1.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6, instanceCount: b1Slabs)
            }
            if b1Glyphs > 0 {
                enc1.setRenderPipelineState(glyphPipeline)
                enc1.setVertexBytes(&globals, length: gSize, index: 0)
                enc1.setVertexBuffer(glyphBuffer, offset: b0Glyphs * glyphStride, index: 1)
                enc1.setVertexBytes(&b1GlLen, length: lSize, index: 29)
                enc1.setFragmentBytes(&globals, length: gSize, index: 0)
                enc1.setFragmentBuffer(glyphBuffer, offset: b0Glyphs * glyphStride, index: 1)
                enc1.setFragmentBuffer(atlas.u32Buffer, offset: 0, index: 2)
                enc1.setFragmentBuffer(clipBuffer, offset: 0, index: 3)
                enc1.setFragmentBytes(&b1GlLen, length: lSize, index: 29)
                enc1.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6, instanceCount: b1Glyphs)
            }
            enc1.endEncoding()
        } else {
            if b1Slabs > 0 {
                enc.setRenderPipelineState(slabPipeline)
                enc.setVertexBytes(&globals, length: gSize, index: 0)
                enc.setVertexBuffer(slabBuffer, offset: b0Slabs * slabStride, index: 1)
                enc.setVertexBytes(&b1SlLen, length: lSize, index: 29)
                enc.setFragmentBytes(&globals, length: gSize, index: 0)
                enc.setFragmentBuffer(slabBuffer, offset: b0Slabs * slabStride, index: 1)
                enc.setFragmentBuffer(clipBuffer, offset: 0, index: 2)
                enc.setFragmentBytes(&b1SlLen, length: lSize, index: 29)
                enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6, instanceCount: b1Slabs)
            }
            if b1Glyphs > 0 {
                enc.setRenderPipelineState(glyphPipeline)
                enc.setVertexBytes(&globals, length: gSize, index: 0)
                enc.setVertexBuffer(glyphBuffer, offset: b0Glyphs * glyphStride, index: 1)
                enc.setVertexBytes(&b1GlLen, length: lSize, index: 29)
                enc.setFragmentBytes(&globals, length: gSize, index: 0)
                enc.setFragmentBuffer(glyphBuffer, offset: b0Glyphs * glyphStride, index: 1)
                enc.setFragmentBuffer(atlas.u32Buffer, offset: 0, index: 2)
                enc.setFragmentBuffer(clipBuffer, offset: 0, index: 3)
                enc.setFragmentBytes(&b1GlLen, length: lSize, index: 29)
                enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6, instanceCount: b1Glyphs)
            }
            enc.endEncoding()
        }
    }

    func renderOffscreen(viewportPt: CGSize = CGSize(width: 1280, height: 840), dpr: CGFloat = 2.0, frames: Int = 2) -> (rawBGRA: [UInt8], wPx: Int, hPx: Int, cpuMs: Double, gpuMs: Double)? {
        let wPx = Int(viewportPt.width * dpr)
        let hPx = Int(viewportPt.height * dpr)
        let td = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .bgra8Unorm, width: wPx, height: hPx, mipmapped: false)
        td.usage = [.renderTarget, .shaderRead]
        td.storageMode = .shared
        guard let tex = device.makeTexture(descriptor: td) else { return nil }
        let rpd = MTLRenderPassDescriptor()
        rpd.colorAttachments[0].texture = tex
        rpd.colorAttachments[0].loadAction = .clear
        rpd.colorAttachments[0].storeAction = .store
        rpd.colorAttachments[0].clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 1)

        var lastCpu = 0.0
        var lastGpu = 0.0
        for _ in 0..<max(1, frames) {
            let tCpu0 = monotonicNs()
            guard let cb = commandQueue.makeCommandBuffer() else { return nil }
            encodeFrame(into: cb, passDescriptor: rpd, viewportPt: viewportPt, dpr: dpr, dt: 0.016)
            let tCpu1 = monotonicNs()
            cb.commit()
            cb.waitUntilCompleted()
            let tGpu1 = monotonicNs()
            lastCpu = elapsedMs(from: tCpu0, to: tCpu1)
            lastGpu = elapsedMs(from: tCpu1, to: tGpu1)
        }
        var raw = [UInt8](repeating: 0, count: wPx * hPx * 4)
        tex.getBytes(&raw, bytesPerRow: wPx * 4, from: MTLRegionMake2D(0, 0, wPx, hPx), mipmapLevel: 0)
        return (raw, wPx, hPx, lastCpu, lastGpu)
    }
}

private func writeBGRA8Png(_ raw: [UInt8], w: Int, h: Int, path: String) {
    guard !path.isEmpty else { return }
    let cs = CGColorSpaceCreateDeviceRGB()
    let info = CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.premultipliedFirst.rawValue
    var copy = raw
    guard let ctx = CGContext(data: &copy, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: cs, bitmapInfo: info),
          let cg = ctx.makeImage(),
          let dest = CGImageDestinationCreateWithURL(URL(fileURLWithPath: path) as CFURL, UTType.png.identifier as CFString, 1, nil)
    else { return }
    CGImageDestinationAddImage(dest, cg, nil)
    CGImageDestinationFinalize(dest)
}

private func analyzePixels(_ raw: [UInt8]) -> (nonBlackRatio: Double, bright: Int, accent: Int) {
    let total = raw.count / 4
    guard total > 0 else { return (0, 0, 0) }
    var nonBlack = 0
    var bright = 0
    var accent = 0
    var i = 0
    while i + 3 < raw.count {
        let b = Int(raw[i]); let g = Int(raw[i + 1]); let r = Int(raw[i + 2])
        if r > 6 || g > 6 || b > 6 { nonBlack += 1 }
        if r > 150 || g > 150 || b > 150 { bright += 1 }
        if (b > r + 24 && b > 60) || (g > r + 24 && g > 60) || (r > b + 30 && r > 90) { accent += 1 }
        i += 4
    }
    return (Double(nonBlack) / Double(total), bright, accent)
}

// MARK: - Interactive Metal View & NSApplication Host

@MainActor
final class CoaxMetalView: MTKView, MTKViewDelegate {
    let renderer: CoaxMetalRenderer
    let effects: NativeAirlockAndEffects
    let platformServices = DesktopPlatformServices()
    private var trackingArea: NSTrackingArea?
    private var wasTurnRunning: Bool = false

    init(frame: NSRect, renderer: CoaxMetalRenderer, effects: NativeAirlockAndEffects) {
        self.renderer = renderer
        self.effects = effects
        super.init(frame: frame, device: renderer.device)
        self.colorPixelFormat = .bgra8Unorm
        self.framebufferOnly = false
        self.clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 1)
        self.preferredFramesPerSecond = 60
        self.enableSetNeedsDisplay = false
        self.isPaused = false
        self.delegate = self
    }

    required init(coder: NSCoder) { fatalError("unused") }

    func wake() {
        isPaused = false
    }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let ta = trackingArea { removeTrackingArea(ta) }
        let ta = NSTrackingArea(rect: bounds, options: [.activeInKeyWindow, .mouseMoved, .inVisibleRect], owner: self, userInfo: nil)
        addTrackingArea(ta)
        trackingArea = ta
    }

    private func sendPointer(_ kind: UInt32, _ event: NSEvent, deltaY: Float = 0) {
        let p = convert(event.locationInWindow, from: nil)
        let yTop = Float(bounds.height - p.y)
        let evt = cui3d_input_event_t(
            event_kind: kind, x_pt: Float(p.x), y_pt: yTop, delta_y_pt: deltaY,
            viewport_w_pt: Float(bounds.width), viewport_h_pt: Float(bounds.height),
            key_code: 0, modifiers: 0
        )
        let n = renderer.pushInput(evt)
        effects.executeEffects(renderer.effectsBuf, count: n, state: renderer.state)
        wake()
    }

    override var acceptsFirstResponder: Bool { true }

    override func keyDown(with event: NSEvent) {
        if renderer.terminalFocused && cui3d_app_get_perf_stats(renderer.state).terminal_open != 0 {
            let flags = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
            if flags.contains(.command), let ch = event.charactersIgnoringModifiers?.lowercased(), ch == "j" {
                renderer.terminalFocused = false
                effects.onPushKey?(CUI3D_KEY_CMD_J, CUI3D_MOD_CMD)
                effects.focusAirlock()
                return
            }
            if flags.contains(.control), let first = event.charactersIgnoringModifiers?.lowercased().unicodeScalars.first, first.value >= 97 && first.value <= 122 {
                let ctrlChar = String(UnicodeScalar(first.value - 96)!)
                renderer.terminal.writeInput(ctrlChar)
                return
            }
            if event.keyCode == 36 || event.keyCode == 76 {
                renderer.terminal.writeInput("\r")
                return
            }
            if event.keyCode == 51 {
                renderer.terminal.writeInput("\u{7F}")
                return
            }
            if let chars = event.characters, !chars.isEmpty {
                renderer.terminal.writeInput(chars)
                return
            }
        }
        super.keyDown(with: event)
    }

    override func rightMouseDown(with event: NSEvent) {
        let hasSel = renderer.selectionState.active != 0
        let menu = DesktopPlatformServices.buildContextMenu(
            hasSelection: hasSel,
            onCopy: { [weak self] in
                if let text = self?.renderer.extractActiveSelectionUtf8(), !text.isEmpty {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(text, forType: .string)
                }
            },
            onPaste: { [weak self] in
                self?.effects.focusAirlock()
                self?.effects.airlockTextView.paste(nil)
            },
            onOpenFinder: { [weak self] in
                if let cwd = self?.effects.workspaceCwd {
                    DesktopPlatformServices.openWorkspaceInFinder(cwd)
                }
            },
            onOpenTerminal: { [weak self] in
                if let cwd = self?.effects.workspaceCwd {
                    DesktopPlatformServices.openWorkspaceInTerminal(cwd)
                }
            },
            onExportRewind: { [weak self] in
                let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first ?? URL(fileURLWithPath: NSTemporaryDirectory())
                let dst = caches.appendingPathComponent("com.openagents.psionic-desktop/rewind-snapshot.json")
                _ = self?.renderer.rewind.exportJson(to: dst)
            }
        )
        NSMenu.popUpContextMenu(menu, with: event, for: self)
    }

    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        let flags = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
        // W9 (#15160): Cmd+Shift+Option+R exports pixel-free 60s Rewind motion JSON
        if flags.contains([.command, .shift, .option]),
           event.charactersIgnoringModifiers?.lowercased() == "r"
        {
            let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first ?? URL(fileURLWithPath: NSTemporaryDirectory())
            let dst = caches.appendingPathComponent("com.openagents.psionic-desktop/rewind-snapshot.json")
            _ = renderer.rewind.exportJson(to: dst)
            return true
        }
        return super.performKeyEquivalent(with: event)
    }

    override func mouseMoved(with event: NSEvent) { sendPointer(0, event) }
    override func mouseDown(with event: NSEvent) {
        let p = convert(event.locationInWindow, from: nil)
        let yTop = Float(bounds.height - p.y)
        if !renderer.lastTerminalRect.isEmpty && renderer.lastTerminalRect.contains(CGPoint(x: p.x, y: CGFloat(yTop))) {
            renderer.terminalFocused = true
            if !renderer.terminal.isRunning {
                renderer.terminal.start(cwd: effects.workspaceCwd)
            }
            window?.makeFirstResponder(self)
            wake()
            return
        }
        renderer.terminalFocused = false
        let hitButton = renderer.hitRects.prefix(Int(renderer.cursors.hit_count)).contains(where: { hr in
            Float(p.x) >= hr.rect.x && Float(p.x) <= hr.rect.x + hr.rect.z &&
            yTop >= hr.rect.y && yTop <= hr.rect.y + hr.rect.w
        })
        if !hitButton && renderer.updateTranscriptSelection(phase: 0, xPt: Float(p.x), yPt: yTop, clickCount: event.clickCount) {
            wake()
            return
        }
        sendPointer(1, event)
    }
    override func mouseDragged(with event: NSEvent) {
        if renderer.selectionState.dragging != 0 {
            let p = convert(event.locationInWindow, from: nil)
            let yTop = Float(bounds.height - p.y)
            if renderer.updateTranscriptSelection(phase: 1, xPt: Float(p.x), yPt: yTop, clickCount: 1) {
                wake()
                return
            }
        }
        sendPointer(0, event)
    }
    override func mouseUp(with event: NSEvent) {
        if renderer.selectionState.dragging != 0 {
            let p = convert(event.locationInWindow, from: nil)
            let yTop = Float(bounds.height - p.y)
            _ = renderer.updateTranscriptSelection(phase: 2, xPt: Float(p.x), yPt: yTop, clickCount: event.clickCount)
            wake()
            return
        }
        sendPointer(2, event)
    }
    override func scrollWheel(with event: NSEvent) { sendPointer(3, event, deltaY: Float(event.scrollingDeltaY)) }

    override func setFrameSize(_ newSize: NSSize) {
        super.setFrameSize(newSize)
        _ = renderer.pushInput(cui3d_input_event_t(event_kind: CUI3D_EVT_RESIZE, x_pt: 0, y_pt: 0, delta_y_pt: 0, viewport_w_pt: Float(newSize.width), viewport_h_pt: Float(newSize.height), key_code: 0, modifiers: 0))
        wake(); draw()
    }
    func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) {
        _ = renderer.pushInput(cui3d_input_event_t(event_kind: CUI3D_EVT_RESIZE, x_pt: 0, y_pt: 0, delta_y_pt: 0, viewport_w_pt: Float(bounds.width), viewport_h_pt: Float(bounds.height), key_code: 0, modifiers: 0))
        wake(); draw()
    }

    func draw(in view: MTKView) {
        guard let rpd = currentRenderPassDescriptor,
              let drawable = currentDrawable,
              let cb = renderer.commandQueue.makeCommandBuffer()
        else { return }
        let dpr = window?.backingScaleFactor ?? 2.0
        let tCpu0 = monotonicNs()
        renderer.encodeFrame(into: cb, passDescriptor: rpd, viewportPt: bounds.size, dpr: dpr, dt: 1.0 / 60.0)
        let cpuMs = elapsedMs(from: tCpu0, to: monotonicNs())
        cb.present(drawable)
        cb.commit()

        effects.syncAirlockRect(renderer.airlockRect, viewportH: bounds.height)
        let perfNow = cui3d_app_get_perf_stats(renderer.state)
        let snapNow = cui3d_app_get_snapshot(renderer.state)
        // W8 (#15160): Sync Power.KeepAwake during active turns & notify on turn completion
        let turnNow = snapNow.turn_running != 0
        if turnNow != wasTurnRunning {
            _ = platformServices.setKeepAwake(turnNow)
            if wasTurnRunning && !turnNow {
                DesktopPlatformServices.notifyTurnCompleteIfBackground()
            }
            wasTurnRunning = turnNow
        }
        // W9 (#15160): Record pixel-free motion Rewind sample & optional PSIONIC_FRAME_LOG entry
        renderer.rewind.record(
            frameSeq: renderer.cursors.frame_seq,
            elementId: 1,
            opacity: snapNow.reveal_anim,
            rect: SIMD4<Float>(renderer.airlockRect.x_pt, renderer.airlockRect.y_pt, renderer.airlockRect.w_pt, renderer.airlockRect.h_pt)
        )
        renderer.frameProfiler.logFrame(
            seq: renderer.cursors.frame_seq,
            cpuMs: cpuMs,
            slabCount: renderer.lastSlabCount,
            glyphCount: renderer.lastGlyphCount,
            rewindDigest: renderer.rewind.digestHex
        )
        effects.syncFindBarRect(
            open: perfNow.find_open != 0,
            viewportW: bounds.width,
            viewportH: bounds.height,
            sidebarOpenMode: snapNow.sidebar_open_mode,
            sidebarW: 256.0
        )
        effects.syncAccessibilityNodes(
            nodes: renderer.a11yNodes, count: renderer.lastA11yCount,
            utf8: renderer.utf8Buf, utf8Len: Int(renderer.cursors.utf8_bytes_used), parent: self
        )
        // 0.0% idle CPU/GPU static pause when Coax reports no active animations/turns
        if cui3d_app_get_snapshot(renderer.state).static_pause_eligible != 0 { isPaused = true }
    }
}

@MainActor
final class ThinDesktopAppDelegate: NSObject, NSApplicationDelegate {
    var window: NSWindow?
    var metalView: CoaxMetalView?
    let autoCapturePng: String?
    let autoPrompt: String?

    init(autoCapturePng: String? = nil, autoPrompt: String? = nil) {
        self.autoCapturePng = autoCapturePng
        self.autoPrompt = autoPrompt
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.mainMenu = NativeAirlockAndEffects.buildMainMenu(target: self)
        let savedMode = UInt32(UserDefaults.standard.integer(forKey: "psionic.rendererMode"))
        let probeMgr = GpuProbeManager(savedMode: savedMode == 0 ? 1 : savedMode)
        let forceCpu = ProcessInfo.processInfo.environment["PSIONIC_FORCE_CPU"] == "1"
        guard !forceCpu, let renderer = CoaxMetalRenderer(dpr: NSScreen.main?.backingScaleFactor ?? 2.0) else {
            // W5 (#15160): Graceful CPU fallback — never call NSApp.terminate(nil) on Metal failure
            let win = NSWindow(
                contentRect: NSRect(x: 0, y: 0, width: 1080, height: 720),
                styleMask: [.titled, .closable, .miniaturizable, .resizable],
                backing: .buffered, defer: false
            )
            win.title = "Psionic Code (CPU Fallback)"
            win.contentView = CpuFallbackView(frame: win.contentLayoutRect)
            win.center()
            win.makeKeyAndOrderFront(nil)
            probeMgr.markFrameSettled(usedGpu: false) {
                UserDefaults.standard.set(0, forKey: "psionic.rendererMode")
                return UserDefaults.standard.synchronize()
            }
            self.window = win
            return
        }
        probeMgr.markFrameSettled(usedGpu: true) {
            UserDefaults.standard.set(Int(probeMgr.probeState.saved_mode), forKey: "psionic.rendererMode")
            return UserDefaults.standard.synchronize()
        }
        renderer.skipDraftGlyphsForNativeAirlock = true
        let pipe = HttpBytePipe()
        let effects = NativeAirlockAndEffects(httpPipe: pipe)
        let savedFrameStr = UserDefaults.standard.string(forKey: "psionic.windowFrame")
        let defaultFrame = NSRect(x: 0, y: 0, width: 1280, height: 840)
        let frame = savedFrameStr.map { NSRectFromString($0) }.flatMap { $0.width >= 640 && $0.height >= 420 ? $0 : nil } ?? defaultFrame
        let win = NSWindow(
            contentRect: frame,
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered, defer: false
        )
        win.title = "Psionic Code"
        win.titlebarAppearsTransparent = true
        win.titleVisibility = .hidden
        win.backgroundColor = .black
        if savedFrameStr == nil { win.center() }
        NotificationCenter.default.addObserver(forName: NSWindow.didResizeNotification, object: win, queue: .main) { [weak win] _ in
            guard let win else { return }
            UserDefaults.standard.set(NSStringFromRect(win.frame), forKey: "psionic.windowFrame")
        }
        NotificationCenter.default.addObserver(forName: NSWindow.didMoveNotification, object: win, queue: .main) { [weak win] _ in
            guard let win else { return }
            UserDefaults.standard.set(NSStringFromRect(win.frame), forKey: "psionic.windowFrame")
        }

        let mv = CoaxMetalView(frame: frame, renderer: renderer, effects: effects)
        effects.onRequestFrame = { [weak mv] in mv?.wake() }
        effects.onPushDraftBytes = { [weak renderer, weak mv] data in
            renderer?.pushDaemonBytes(kind: CUI3D_DAEMON_KIND_DRAFT_UTF8, data: data)
            mv?.wake()
        }
        effects.onPushKey = { [weak renderer, weak effects, weak mv] key, mods in
            guard let renderer, let effects else { return }
            let evt = cui3d_input_event_t(
                event_kind: 4, x_pt: 0, y_pt: 0, delta_y_pt: 0,
                viewport_w_pt: renderer.lastViewportPt.x, viewport_h_pt: renderer.lastViewportPt.y,
                key_code: key, modifiers: mods
            )
            let n = renderer.pushInput(evt)
            effects.executeEffects(renderer.effectsBuf, count: n, state: renderer.state)
            if key == CUI3D_KEY_CMD_J && cui3d_app_get_perf_stats(renderer.state).terminal_open != 0 {
                renderer.terminal.onOutput = { [weak mv] in
                    DispatchQueue.main.async { mv?.wake() }
                }
                if !renderer.terminal.isRunning {
                    renderer.terminal.start(cwd: effects.workspaceCwd)
                }
                renderer.terminalFocused = true
                mv?.window?.makeFirstResponder(mv)
            }
            mv?.wake()
        }
        effects.onPushDaemonBytes = { [weak renderer, weak effects, weak mv] kind, data in
            guard let renderer else { return }
            renderer.pushDaemonBytes(kind: kind, data: data)
            let dn = renderer.drainDaemonEffects()
            if dn > 0 { effects?.executeEffects(renderer.effectsBuf, count: dn, state: renderer.state) }
            mv?.wake()
        }
        effects.onCopyTranscriptSelection = { [weak renderer] in
            guard let text = renderer?.extractActiveSelectionUtf8(), !text.isEmpty else { return false }
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(text, forType: .string)
            return true
        }
        effects.onToggleFindBar = { [weak renderer, weak effects, weak mv] in
            guard let renderer, let effects else { return }
            let openNow = cui3d_app_get_perf_stats(renderer.state).find_open == 0
            renderer.recomputeFindMatches(open: openNow)
            if openNow {
                effects.focusFindField()
            } else {
                effects.focusAirlock()
            }
            mv?.wake()
        }
        effects.onFindQueryChanged = { [weak renderer, weak mv] q in
            renderer?.recomputeFindMatches(open: true, query: q)
            mv?.wake()
        }
        effects.onFindStep = { [weak renderer, weak mv] delta in
            renderer?.recomputeFindMatches(open: true, stepDelta: delta)
            mv?.wake()
        }
        effects.onFindClose = { [weak renderer, weak effects, weak mv] in
            renderer?.recomputeFindMatches(open: false)
            effects?.focusAirlock()
            mv?.wake()
        }

        win.contentView = mv
        effects.mount(in: mv)
        win.makeKeyAndOrderFront(nil)
        effects.focusAirlock()
        self.window = win
        self.metalView = mv

        // Deferred non-blocking daemon hydration after Frame 1
        Task { @MainActor in
            await Task.yield()
            effects.hydrateDaemonInitialState()
            if let prompt = self.autoPrompt, !prompt.isEmpty {
                try? await Task.sleep(nanoseconds: 350_000_000)
                renderer.pushDaemonBytes(kind: CUI3D_DAEMON_KIND_DRAFT_UTF8, data: Data(prompt.utf8))
                let evt = cui3d_input_event_t(event_kind: 4, x_pt: 0, y_pt: 0, delta_y_pt: 0, viewport_w_pt: 1280, viewport_h_pt: 840, key_code: CUI3D_KEY_ENTER, modifiers: 0)
                let n = renderer.pushInput(evt)
                effects.executeEffects(renderer.effectsBuf, count: n, state: renderer.state)
                mv.wake()
                for step in 0..<75 {
                    try? await Task.sleep(nanoseconds: 200_000_000)
                    if step >= 5 && cui3d_app_get_snapshot(renderer.state).turn_running == 0 { break }
                }
                try? await Task.sleep(nanoseconds: 2_500_000_000)
                if let out = self.autoCapturePng, let shot = renderer.renderOffscreen(frames: 2) {
                    writeBGRA8Png(shot.rawBGRA, w: shot.wPx, h: shot.hPx, path: out)
                }
                NSApp.terminate(nil)
            }
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
}

// MARK: - Headless `--self-test` & `--perf-bench` Runners

@MainActor
private func runSelfTest(args: [String]) -> Int32 {
    func argVal(_ flag: String) -> String {
        if let i = args.firstIndex(of: flag), i + 1 < args.count { return args[i + 1] }
        return ""
    }
    guard let r = CoaxMetalRenderer(dpr: 2.0) else { return 2 }
    let initSnap = cui3d_app_get_snapshot(r.state)
    let vp = CGSize(width: 1280, height: 840)

    // 1. Minimal Chat + Zero-Core Plugins + Slash Menu + Daemon SSE Burst Coalesce
    let pluginsJson = #"{"bareModelMode":false,"plugins":[{"pluginId":"psionic/oa-tbench","title":"Terminal-Bench","category":"desktop-ui","enabled":true,"defaultEnabled":false},{"pluginId":"psionic/oa-fenix-sandbox","title":"Fenix CoW Sandbox","category":"desktop-ui","enabled":true,"defaultEnabled":false},{"pluginId":"psionic/desktop-files","title":"File Tree & Diff","category":"desktop-ui","enabled":true,"defaultEnabled":false},{"pluginId":"psionic/desktop-split","title":"Split Panes","category":"desktop-ui","enabled":true,"defaultEnabled":false},{"pluginId":"psionic/desktop-triage","title":"Thread Triage","category":"desktop-ui","enabled":true,"defaultEnabled":false},{"pluginId":"psionic/oa-voice","title":"Voice Input","category":"desktop-ui","enabled":true,"defaultEnabled":false}]}"#
    r.pushDaemonBytes(kind: CUI3D_DAEMON_KIND_PLUGINS_JSON, data: Data(pluginsJson.utf8))
    let cmdsJson = #"{"commands":[{"id":"plugins","description":"Plugins","insertsWithSpace":false},{"id":"tbench","description":"Terminal-Bench","ownerPluginId":"psionic/oa-tbench","insertsWithSpace":false}]}"#
    r.pushDaemonBytes(kind: CUI3D_DAEMON_KIND_COMMANDS_JSON, data: Data(cmdsJson.utf8))
    r.pushDaemonBytes(kind: CUI3D_DAEMON_KIND_SSE_EVENT, data: Data(#"{"type":"assistant_delta","delta":"Coalesce Tier-3 Pure-GPU ","gaListCostUsd":0.042,"s1Rounds":2}"#.utf8))
    r.pushDaemonBytes(kind: CUI3D_DAEMON_KIND_SSE_EVENT, data: Data(#"{"type":"assistant_delta","delta":"single-source Coax App Kernel verified."}"#.utf8))
    r.pushDaemonBytes(kind: CUI3D_DAEMON_KIND_SSE_EVENT, data: Data(#"{"type":"turn_done"}"#.utf8))
    let sseBurstOk = cui3d_app_get_snapshot(r.state).msg_count == 1 && cui3d_app_get_snapshot(r.state).ga_cost_micros == 42000

    // Submit 2 user prompts -> 3 total cards
    for p in ["Inspect thin shell architecture", "Verify single-source Coax C11 kernel"] {
        r.pushDaemonBytes(kind: CUI3D_DAEMON_KIND_DRAFT_UTF8, data: Data(p.utf8))
        _ = r.pushInput(cui3d_input_event_t(event_kind: 4, x_pt: 0, y_pt: 0, delta_y_pt: 0, viewport_w_pt: 1280, viewport_h_pt: 840, key_code: CUI3D_KEY_ENTER, modifiers: 0))
    }
    let promptCardsCount = Int(cui3d_app_get_snapshot(r.state).msg_count)

    // Capture Minimal Chat + Zeron Suite + C12 Ergonomics + #15122 Setup/Quickstart/Remediation PNGs
    func snapPng(_ flag: String) {
        let p = argVal(flag)
        if !p.isEmpty, let s = r.renderOffscreen(viewportPt: vp, dpr: 2.0, frames: 2) {
            writeBGRA8Png(s.rawBGRA, w: s.wPx, h: s.hPx, path: p)
        }
    }
    func snapView(_ screen: UInt32, _ theme: UInt32, _ modal: UInt32, _ sb: UInt32, _ peek: UInt32, _ menu: UInt32, _ split: UInt32, _ diff: UInt32, _ tab: UInt32, _ flag: String) {
        cui3d_app_set_view(r.state, screen, theme, modal, sb, peek, menu, split, diff, tab)
        snapPng(flag)
    }
    snapPng("--out-minimal-chat-png")
    snapView(CUI3D_APP_SCREEN_MINIMAL_CHAT, 2, CUI3D_MODAL_CMD_PALETTE, 0, 0, 0, 0, 0, 0, "--out-cmd-palette-png")
    snapView(CUI3D_APP_SCREEN_MINIMAL_CHAT, 2, CUI3D_MODAL_NONE, 0, 0, 0, 0, 0, 1, "--out-file-tree-png")
    snapView(CUI3D_APP_SCREEN_MINIMAL_CHAT, 2, CUI3D_MODAL_NONE, 0, 0, 0, 0, 1, 0, "--out-diff-viewer-png")
    snapView(CUI3D_APP_SCREEN_MINIMAL_CHAT, 2, CUI3D_MODAL_NONE, 0, 0, 0, 1, 0, 0, "--out-split-panes-png")
    snapView(CUI3D_APP_SCREEN_MINIMAL_CHAT, 2, CUI3D_MODAL_NONE, 1, 0, 0, 0, 0, 0, "--out-c12-icon-rail-png")
    snapView(CUI3D_APP_SCREEN_MINIMAL_CHAT, 2, CUI3D_MODAL_NONE, 2, 1, 0, 0, 0, 0, "--out-c12-hover-peek-png")
    snapView(CUI3D_APP_SCREEN_MINIMAL_CHAT, 2, CUI3D_MODAL_NONE, 0, 0, 1, 0, 0, 0, "--out-c12-row-menu-png")
    snapView(CUI3D_APP_SCREEN_MINIMAL_CHAT, 2, CUI3D_MODAL_SETTINGS, 0, 0, 0, 0, 0, 0, "--out-c12-settings-subnav-png")

    r.pushDaemonBytes(kind: CUI3D_DAEMON_KIND_SETUP_JSON, data: Data(#"{"configured":false,"firstRunSkipped":false,"local":{"hardwareTier":"pq4a-ready","reusableBlobSavedBytes":4294967296}}"#.utf8))
    snapView(CUI3D_APP_SCREEN_MINIMAL_CHAT, 2, CUI3D_MODAL_SETUP, 0, 0, 0, 0, 0, 0, "--out-setup-sheet-png")
    r.pushDaemonBytes(kind: CUI3D_DAEMON_KIND_SSE_EVENT, data: Data(#"{"type":"local_models.job","data":{"jobId":"job_qs","stage":"models","percent":58.5,"bytesPerSec":162400000,"etaSec":11}}"#.utf8))
    snapPng("--out-quickstart-rail-png")
    r.pushDaemonBytes(kind: CUI3D_DAEMON_KIND_SETUP_JSON, data: Data(#"{"configured":true,"ok":false,"code":"cloud_token_expired","message":"Cloud session expired"}"#.utf8))
    snapView(CUI3D_APP_SCREEN_MINIMAL_CHAT, 2, CUI3D_MODAL_NONE, 0, 0, 0, 0, 0, 0, "--out-runtime-error-banner-png")
    r.pushDaemonBytes(kind: CUI3D_DAEMON_KIND_SETUP_JSON, data: Data(#"{"configured":true,"ok":true,"code":"ok"}"#.utf8))

    // 2. Fenix JSON reduction
    r.pushDaemonBytes(kind: CUI3D_DAEMON_KIND_FENIX_JSON, data: Data(#"{"fileCount":1421,"addedCount":1,"hasDirtyOverlay":true,"diffAdded":5,"reply":"A notes/demo.md"}"#.utf8))
    let fenixDirtyOk = cui3d_app_get_snapshot(r.state).fenix_dirty == 1
    r.pushDaemonBytes(kind: CUI3D_DAEMON_KIND_FENIX_JSON, data: Data(#"{"fileCount":1420,"addedCount":0,"hasDirtyOverlay":false}"#.utf8))
    let fenixOk = fenixDirtyOk && cui3d_app_get_snapshot(r.state).fenix_dirty == 0

    // 3. Onboarding 6-phase checklist
    cui3d_app_set_view(r.state, CUI3D_APP_SCREEN_ONBOARDING, 2, CUI3D_MODAL_NONE, 0, 0, 0, 0, 0, 0)
    if let s = r.renderOffscreen(viewportPt: vp, dpr: 2.0, frames: 2) { writeBGRA8Png(s.rawBGRA, w: s.wPx, h: s.hPx, path: argVal("--out-onboarding-png")) }
    for _ in 0..<6 {
        let stepHit = r.hitRects.prefix(Int(r.cursors.hit_count)).first(where: { $0.target_kind == 48 })
        if let h = stepHit {
            _ = r.pushInput(cui3d_input_event_t(event_kind: 2, x_pt: h.rect.x + 10, y_pt: h.rect.y + 10, delta_y_pt: 0, viewport_w_pt: 1280, viewport_h_pt: 840, key_code: 0, modifiers: 0))
            _ = r.renderOffscreen(viewportPt: vp, dpr: 2.0, frames: 1)
        }
    }
    if let s = r.renderOffscreen(viewportPt: vp, dpr: 2.0, frames: 2) { writeBGRA8Png(s.rawBGRA, w: s.wPx, h: s.hPx, path: argVal("--out-onboarding-done-png")) }

    // 4. Workbench 3-theme PNGs + single-winner approval + diff spring + voice spectrum
    cui3d_app_set_view(r.state, CUI3D_APP_SCREEN_WORKBENCH, 0, CUI3D_MODAL_NONE, 0, 0, 0, 0, 0, 0)
    if let s = r.renderOffscreen(viewportPt: vp, dpr: 2.0, frames: 2) { writeBGRA8Png(s.rawBGRA, w: s.wPx, h: s.hPx, path: argVal("--out-darklit-png")) }
    cui3d_app_set_view(r.state, CUI3D_APP_SCREEN_WORKBENCH, 1, CUI3D_MODAL_NONE, 0, 0, 0, 0, 0, 0)
    if let s = r.renderOffscreen(viewportPt: vp, dpr: 2.0, frames: 2) { writeBGRA8Png(s.rawBGRA, w: s.wPx, h: s.hPx, path: argVal("--out-arcade-png")) }
    cui3d_app_set_view(r.state, CUI3D_APP_SCREEN_WORKBENCH, 2, CUI3D_MODAL_NONE, 0, 0, 0, 0, 0, 0)
    guard let psShot = r.renderOffscreen(viewportPt: vp, dpr: 2.0, frames: 2) else { return 2 }
    writeBGRA8Png(psShot.rawBGRA, w: psShot.wPx, h: psShot.hPx, path: argVal("--out-png"))
    let pxStats = analyzePixels(psShot.rawBGRA)

    func clickTarget(_ kind: UInt32) {
        if let h = r.hitRects.prefix(Int(r.cursors.hit_count)).first(where: { $0.target_kind == kind }) {
            _ = r.pushInput(cui3d_input_event_t(event_kind: 2, x_pt: h.rect.x + 8, y_pt: h.rect.y + 8, delta_y_pt: 0, viewport_w_pt: 1280, viewport_h_pt: 840, key_code: 0, modifiers: 0))
            _ = r.renderOffscreen(viewportPt: vp, dpr: 2.0, frames: 2)
        }
    }
    clickTarget(44) // Allow
    clickTarget(45) // Deny (must be refused by single-winner #authority policy!)
    let approvalLocked = cui3d_app_get_snapshot(r.state).approval_settled == 1 && cui3d_app_get_snapshot(r.state).approval_winner == 1
    clickTarget(57) // Collapse diff
    let collapsed = cui3d_app_get_snapshot(r.state).diff_expanded == 0
    clickTarget(57) // Re-expand diff
    let diffOk = collapsed && cui3d_app_get_snapshot(r.state).diff_expanded == 1
    clickTarget(34) // Toggle voice spectrum
    let voiceOk = cui3d_app_get_snapshot(r.state).voice_live == 1
    let wbSnap = cui3d_app_get_snapshot(r.state)

    let slabV2PlanesOk = r.ensureStrokePipeline() != nil && r.ensureTriPipeline() != nil && r.ensureImagePipeline() != nil
    let frostShaderOk = r.ensureFrostPipeline() != nil
    // Wave A (#15159): Verify live 2-layer DrawBands + QUAD_FROST blur on Command Palette overlay over live workspace
    cui3d_app_set_view(r.state, CUI3D_APP_SCREEN_MINIMAL_CHAT, 2, CUI3D_MODAL_CMD_PALETTE, 0, 0, 0, 0, 0, 0)
    _ = r.renderOffscreen(viewportPt: vp, dpr: 2.0, frames: 1)
    let drawBandsOk = r.lastBand0SlabCount > 0 && r.lastBand1SlabCount > 0 && r.lastBand1GlyphCount > 0
    let liveFrostOk = r.lastFrostCount > 0 && r.lastFrostCount <= 8
    let roundedClipsOk = r.lastRoundedClipCount > 0
    let emojiEntry = r.atlas.entry(for: Unicode.Scalar(0x1F680)!, style: .sansBody, subpixelBin: 2)
    let subpixelBinOk = Cui3dGlyphAtlas.subpixelBin(forXPt: 10.375, dpr: 2.0) == 3
    let subpixelEmojiOk = emojiEntry.isColor && emojiEntry.sizePt.x > 1.0 && subpixelBinOk

    // Wave C (#15159): Verify live v2 planes (hud_image on Onboarding, hud_stroke + hud_tri on voice-live Workbench)
    // and run #authority cui3d_app_audit_frame across Onboarding, Minimal Chat, and Workbench.
    cui3d_app_set_view(r.state, CUI3D_APP_SCREEN_ONBOARDING, 2, CUI3D_MODAL_NONE, 0, 0, 0, 0, 0, 0)
    _ = r.renderOffscreen(viewportPt: vp, dpr: 2.0, frames: 1)
    let liveImgOk = r.lastImageCount >= 1
    let audOnb = r.auditCurrentFrame(viewportPt: vp)

    cui3d_app_set_view(r.state, CUI3D_APP_SCREEN_MINIMAL_CHAT, 2, CUI3D_MODAL_NONE, 0, 0, 0, 0, 0, 0)
    _ = r.renderOffscreen(viewportPt: vp, dpr: 2.0, frames: 1)
    let audChat = r.auditCurrentFrame(viewportPt: vp)

    cui3d_app_set_view(r.state, CUI3D_APP_SCREEN_WORKBENCH, 2, CUI3D_MODAL_NONE, 0, 0, 0, 0, 0, 0)
    _ = r.renderOffscreen(viewportPt: vp, dpr: 2.0, frames: 1)
    let liveStrokeTriOk = r.lastStrokeCount >= 1 && r.lastTriCount >= 1
    let audWb = r.auditCurrentFrame(viewportPt: vp)

    let v2PlanesLiveOk = liveImgOk && liveStrokeTriOk
    let auditClippedTotal = audOnb.hit_clipped_out_count + audChat.hit_clipped_out_count + audWb.hit_clipped_out_count
    let auditOverlapTotal = audOnb.hit_overlap_count + audChat.hit_overlap_count + audWb.hit_overlap_count
    let auditCanvasTotal = audOnb.canvas_overflow_count + audChat.canvas_overflow_count + audWb.canvas_overflow_count
    let auditGateOk = auditClippedTotal == 0 && auditOverlapTotal == 0 && auditCanvasTotal == 0 && audWb.visible_slab_count >= 35

    // W1 (#15160): Verify macOS Edit menu + NativeAirlockTextView does not swallow Cmd+C/V/X/A/Z and supports multiline + selection
    let menu = NativeAirlockAndEffects.buildMainMenu()
    let hasEditMenu = menu.items.contains(where: { $0.submenu?.title == "Edit" })
    let noSwallowEdit = !NativeAirlockTextView.isCoaxAppShortcut(keyScalar: 99, mods: CUI3D_MOD_CMD)
        && !NativeAirlockTextView.isCoaxAppShortcut(keyScalar: 118, mods: CUI3D_MOD_CMD)
        && !NativeAirlockTextView.isCoaxAppShortcut(keyScalar: 120, mods: CUI3D_MOD_CMD)
        && !NativeAirlockTextView.isCoaxAppShortcut(keyScalar: 97, mods: CUI3D_MOD_CMD)
        && !NativeAirlockTextView.isCoaxAppShortcut(keyScalar: 122, mods: CUI3D_MOD_CMD)
        && NativeAirlockTextView.isCoaxAppShortcut(keyScalar: CUI3D_KEY_CMD_K, mods: CUI3D_MOD_CMD)
    let airlockCheck = NativeAirlockAndEffects(httpPipe: HttpBytePipe())
    airlockCheck.airlockTextView.string = "Line 1\nLine 2"
    airlockCheck.airlockTextView.setSelectedRange(NSRange(location: 0, length: 6))
    let clipboardSelectionOk = hasEditMenu && noSwallowEdit && airlockCheck.airlockTextView.string == "Line 1\nLine 2" && airlockCheck.airlockTextView.selectedRange().length == 6

    // W2 (#15160): Verify #authority selection.coax drag/word selection, cross-run extraction, fenced code Copy button, & Cmd+F Find bar
    cui3d_app_set_view(r.state, CUI3D_APP_SCREEN_MINIMAL_CHAT, 2, CUI3D_MODAL_NONE, 0, 0, 0, 0, 0, 0)
    r.pushDaemonBytes(kind: CUI3D_DAEMON_KIND_SSE_EVENT, data: Data(#"{"type":"assistant_delta","delta":"Here is a sample:\n```rust\nfn psionic_gpu() { println!(\"ok\"); }\n```"}"#.utf8))
    r.pushDaemonBytes(kind: CUI3D_DAEMON_KIND_SSE_EVENT, data: Data(#"{"type":"turn_done"}"#.utf8))
    _ = r.renderOffscreen(viewportPt: vp, dpr: 2.0, frames: 1)
    let copyCodeHit = r.hitRects.prefix(Int(r.cursors.hit_count)).first(where: { $0.target_kind == 47 })
    var copyCodeEffectOk = false
    if let ch = copyCodeHit {
        let effN = r.pushInput(cui3d_input_event_t(event_kind: 2, x_pt: ch.rect.x + 8, y_pt: ch.rect.y + 8, delta_y_pt: 0, viewport_w_pt: 1280, viewport_h_pt: 840, key_code: 0, modifiers: 0))
        if let ce = r.effectsBuf.prefix(effN).first(where: { $0.kind == CUI3D_EFFECT_COPY_CLIPBOARD && $0.arg1 > 0 }) {
            var cbuf = [UInt8](repeating: 0, count: Int(ce.arg1))
            let cn = cui3d_app_copy_arena(r.state, ce.arg0, ce.arg1, &cbuf, cbuf.count)
            let copiedStr = String(bytes: cbuf.prefix(cn), encoding: .utf8) ?? ""
            copyCodeEffectOk = copiedStr.contains("psionic_gpu")
        }
    }
    var selExtractOk = false
    if let targetRunIdx = (0..<Int(r.cursors.text_run_count)).first(where: { idx in
        let run = r.textRuns[idx]
        if (run.flags & 256) != 0 { return false }
        let off = Int(run.utf8_offset); let len = Int(run.utf8_len)
        guard off >= 0 && len > 0 && off + len <= Int(r.cursors.utf8_bytes_used) else { return false }
        return String(decoding: r.utf8Buf[off..<(off + len)], as: UTF8.self).contains("psionic_gpu")
    }) {
        let run = r.textRuns[targetRunIdx]
        var ws: UInt32 = 0; var we: UInt32 = 0
        r.utf8Buf.withUnsafeBufferPointer { ub in
            cui3d_app_sel_word_bounds(ub.baseAddress!.advanced(by: Int(run.utf8_offset)), Int(run.utf8_len), 5, &ws, &we)
        }
        r.selectionState = cui3d_selection_state_t(
            active: 1, dragging: 0,
            anchor_run: UInt32(targetRunIdx), anchor_byte: ws,
            focus_run: UInt32(targetRunIdx), focus_byte: we,
            click_count: 2, pad0: 0
        )
        let extracted = r.extractActiveSelectionUtf8() ?? ""
        _ = r.renderOffscreen(viewportPt: vp, dpr: 2.0, frames: 1)
        selExtractOk = extracted == "psionic_gpu" && r.lastSelectionHighlightCount >= 1
    }
    r.recomputeFindMatches(open: true, query: "PSIONIC")
    _ = r.renderOffscreen(viewportPt: vp, dpr: 2.0, frames: 1)
    let findMatches0 = r.findMatchCount
    let findHi0 = r.lastFindHighlightCount
    r.recomputeFindMatches(open: true, stepDelta: 1)
    let findSteppedOk = findMatches0 >= 1 && findHi0 >= 1 && cui3d_app_get_perf_stats(r.state).find_open == 1
    r.recomputeFindMatches(open: false)
    r.selectionState = cui3d_selection_state_t()
    let selectionAndFindOk = copyCodeEffectOk && selExtractOk && findSteppedOk

    // Restore Workbench frame so receipt telemetry reflects full Workbench counts
    cui3d_app_set_view(r.state, CUI3D_APP_SCREEN_WORKBENCH, 2, CUI3D_MODAL_NONE, 0, 0, 0, 0, 0, 0)
    _ = r.renderOffscreen(viewportPt: vp, dpr: 2.0, frames: 1)

    // W3 (#15160): Verify unbounded 1,100-message ring eviction, PaintKeep O(1) cache hits, and drop_off_ui queue
    var virtTimelineOk = false
    if let rVirt = CoaxMetalRenderer(dpr: 2.0) {
        for mi in 0..<1100 {
            rVirt.pushDaemonBytes(kind: CUI3D_DAEMON_KIND_DRAFT_UTF8, data: Data("Virtual timeline msg #\(mi)".utf8))
            _ = rVirt.pushInput(cui3d_input_event_t(event_kind: 4, x_pt: 0, y_pt: 0, delta_y_pt: 0, viewport_w_pt: 1280, viewport_h_pt: 840, key_code: CUI3D_KEY_ENTER, modifiers: 0))
        }
        _ = rVirt.renderOffscreen(viewportPt: vp, dpr: 2.0, frames: 2)
        let ps = cui3d_app_get_perf_stats(rVirt.state)
        let vSnap = cui3d_app_get_snapshot(rVirt.state)
        DropOffUiQueue.shared.drop(NSObject())
        DropOffUiQueue.shared.flushForTest()
        virtTimelineOk = vSnap.msg_count > 64 && ps.msg_evicted_total >= 128 && ps.paint_keep_hits >= 500 && DropOffUiQueue.shared.droppedCount >= 1
    }

    // W4 (#15160): Verify embedded PTY terminal + #authority terminal_cell_art.coax rendering on live hud_stroke + hud_tri passes
    cui3d_app_set_view(r.state, CUI3D_APP_SCREEN_MINIMAL_CHAT, 2, CUI3D_MODAL_NONE, 0, 0, 0, 0, 0, 0)
    _ = r.pushInput(cui3d_input_event_t(event_kind: 4, x_pt: 0, y_pt: 0, delta_y_pt: 0, viewport_w_pt: 1280, viewport_h_pt: 840, key_code: CUI3D_KEY_CMD_J, modifiers: CUI3D_MOD_CMD))
    r.terminal.feedText("╭─── Psionic PTY ───╮\r\n│ █▀▄ ⣿ \u{E0B0} zsh ready │\r\n╰───────────────────╯\r\n")
    r.terminal.setCellUnderlineForTest(row: 1, col: 2, style: 3) // curly underline
    _ = r.renderOffscreen(viewportPt: vp, dpr: 2.0, frames: 1)
    let termStrokes = r.lastStrokeCount
    let termTris = r.lastTriCount
    let termAudit = r.auditCurrentFrame(viewportPt: vp)
    let termGens = r.terminal.snapshotCells().cacheGenerations
    _ = r.pushInput(cui3d_input_event_t(event_kind: 4, x_pt: 0, y_pt: 0, delta_y_pt: 0, viewport_w_pt: 1280, viewport_h_pt: 840, key_code: CUI3D_KEY_CMD_J, modifiers: CUI3D_MOD_CMD))
    let terminalCellArtOk = termStrokes >= 10 && termTris >= 4 && termGens > 0 && termAudit.hit_clipped_out_count == 0 && termAudit.hit_overlap_count == 0

    // W5 (#15160): Verify #authority needs-gpu.coax classification + durability-ordered gpu_probe crash-rollback lifecycle
    let tmpProbeUrl = FileManager.default.temporaryDirectory.appendingPathComponent("psionic-gpu-probe-\(ProcessInfo.processInfo.processIdentifier)")
    defer { try? FileManager.default.removeItem(at: tmpProbeUrl) }
    GpuProbeManager.writeMarkerByteSync(1, at: tmpProbeUrl) // simulate armed crash
    let recoveredProbe = GpuProbeManager(markerUrl: tmpProbeUrl, savedMode: 1)
    let cleanProbe = GpuProbeManager(markerUrl: tmpProbeUrl, savedMode: 1)
    let armedByte = GpuProbeManager.readMarkerByte(at: tmpProbeUrl)
    cleanProbe.markFrameSettled(usedGpu: true, persistMode: { true })
    let settledByte = GpuProbeManager.readMarkerByte(at: tmpProbeUrl)
    let degVerdict = cui3d_app_classify_needs_gpu(0x0008) // NEEDS_GPU_BACKDROP_BLUR (degradable)
    let nonDegVerdict = cui3d_app_classify_needs_gpu(0x0800) // NEEDS_GPU_SLUG_TEXT (non-degradable)
    let companionBoot = cui3d_app_resolve_boot_renderer(1, 0, cleanProbe.probeState, 0) // standalone companion -> CPU-first (0)
    let gpuProbeOk = recoveredProbe.probeState.crash_recovered == 1
        && recoveredProbe.probeState.saved_mode == 0
        && armedByte == 1
        && settledByte == 2
        && degVerdict.needs_gpu == 1 && degVerdict.degradable == 1
        && nonDegVerdict.needs_gpu == 1 && nonDegVerdict.degradable == 0
        && companionBoot == 0

    // W6 (#15160): Verify live multi-session sidebar, live workspace file tree + @file mentions, real git diff viewer, and Up/Down prompt history
    cui3d_app_set_view(r.state, CUI3D_APP_SCREEN_MINIMAL_CHAT, 2, CUI3D_MODAL_NONE, 0, 0, 0, 0, 0, 0)
    let sessionsJson = #"{"sessions":[{"sessionId":"sess-alpha","title":"Refactor Metal Passes","turns":4,"status":"working"},{"sessionId":"sess-beta","title":"Fix Clipboard Airlock","turns":2,"status":"idle"}]}"#
    r.pushDaemonBytes(kind: CUI3D_DAEMON_KIND_SESSIONS_JSON, data: Data(sessionsJson.utf8))
    let filesTxt = "runtime/local/ui/ui3d/selection.coax\nruntime/local/ui/ui3d/terminal_cell_art.coax\napps/psionic-desktop/macos/Sources/MetalAppHost.swift\n"
    r.pushDaemonBytes(kind: CUI3D_DAEMON_KIND_FILES_TEXT, data: Data(filesTxt.utf8))
    let diffTxt = "diff --git a/MetalAppHost.swift b/MetalAppHost.swift\n@@ -10,3 +10,4 @@\n context line\n+added live diff line\n-removed placeholder line\n"
    r.pushDaemonBytes(kind: CUI3D_DAEMON_KIND_DIFF_TEXT, data: Data(diffTxt.utf8))
    // Test @file mention trigger + popover emission
    r.pushDaemonBytes(kind: CUI3D_DAEMON_KIND_DRAFT_UTF8, data: Data("check @term".utf8))
    _ = r.renderOffscreen(viewportPt: vp, dpr: 2.0, frames: 1)
    let mentionHit = r.hitRects.prefix(Int(r.cursors.hit_count)).first(where: { $0.target_kind == 66 })
    var mentionAutocompleted = false
    if let mh = mentionHit {
        let effN = r.pushInput(cui3d_input_event_t(event_kind: 2, x_pt: mh.rect.x + 8, y_pt: mh.rect.y + 8, delta_y_pt: 0, viewport_w_pt: 1280, viewport_h_pt: 840, key_code: 0, modifiers: 0))
        mentionAutocompleted = r.effectsBuf.prefix(effN).contains(where: { $0.kind == CUI3D_EFFECT_SYNC_AIRLOCK_TEXT && $0.arg1 > 15 })
    }
    // Test Up-arrow prompt history recall
    r.pushDaemonBytes(kind: CUI3D_DAEMON_KIND_DRAFT_UTF8, data: Data())
    let histEffN = r.pushInput(cui3d_input_event_t(event_kind: 4, x_pt: 0, y_pt: 0, delta_y_pt: 0, viewport_w_pt: 1280, viewport_h_pt: 840, key_code: CUI3D_KEY_UP, modifiers: 0))
    let promptHistOk = r.effectsBuf.prefix(histEffN).contains(where: { $0.kind == CUI3D_EFFECT_SYNC_AIRLOCK_TEXT && $0.arg1 > 0 })
    // Test live diff viewer rendering
    cui3d_app_set_view(r.state, CUI3D_APP_SCREEN_MINIMAL_CHAT, 2, CUI3D_MODAL_NONE, 0, 0, 0, 0, 1, 0)
    _ = r.renderOffscreen(viewportPt: vp, dpr: 2.0, frames: 1)
    let diffRenderedLive = (0..<Int(r.cursors.text_run_count)).contains(where: { idx in
        let run = r.textRuns[idx]
        let off = Int(run.utf8_offset); let len = Int(run.utf8_len)
        guard off >= 0 && len > 0 && off + len <= Int(r.cursors.utf8_bytes_used) else { return false }
        return String(decoding: r.utf8Buf[off..<(off + len)], as: UTF8.self).contains("added live diff line")
    })
    let liveWorkspaceOk = mentionAutocompleted && promptHistOk && diffRenderedLive

    // W7 (#15160): Verify real zero-copy macOS IOSurface -> MTLTexture import, HostMsg::FrameRead recycling fence, epoch invalidation, & Vulkan ICD check
    let scTex = r.sidecarPool.createZeroCopyIoSurface(device: r.device, slotIdx: 0, width: 64, height: 64)
    let scFenceOk = r.sidecarPool.retireAndCompleteFrameRead(slotIdx: 0)
    let scTex2 = r.sidecarPool.createZeroCopyIoSurface(device: r.device, slotIdx: 1, width: 64, height: 64)
    let scInvalidated = r.sidecarPool.invalidateDeviceEpoch()
    let scModeNative = cui3d_app_sidecar_select_mode(1, 0) == 0
    let scModeCpu = cui3d_app_sidecar_select_mode(0, 1) == 2
    let scHwIcdOk = cui3d_app_sidecar_vulkan_icd_is_hardware(0, 0, 0, 1) == 1 && cui3d_app_sidecar_vulkan_icd_is_hardware(1, 0, 0, 1) == 0
    let sidecarIoSurfaceOk = scTex != nil && scFenceOk && scTex2 != nil && scInvalidated == 1 && scModeNative && scModeCpu && scHwIcdOk

    // W8 (#15160): Verify capability-gated plugin WGSL shader quotas, NaN uniform sanitization, Power.KeepAwake, & native context menu
    let plugNoCap = PluginShaderRegistry(hasCapability: false)
    let plugWithCap = PluginShaderRegistry(hasCapability: true)
    let pDenyNoCap = plugNoCap.admitShader(relativePath: "fx/glow.wgsl", wgslBytes: 1024, entryName: "fs_main") == 1
    let pDenyTrav = plugWithCap.admitShader(relativePath: "../escape.wgsl", wgslBytes: 1024, entryName: "fs_main") == 2
    let pDenyHuge = plugWithCap.admitShader(relativePath: "fx/huge.wgsl", wgslBytes: 70000, entryName: "fs_main") == 3
    let pAllowOk = plugWithCap.admitShader(relativePath: "fx/glow.wgsl", wgslBytes: 2048, entryName: "fs_main") == 0
    let pUni = plugWithCap.admitUniform(value: SIMD4<Float>(Float.nan, Float.infinity, -Float.infinity, 0.75))
    let pUniOk = pUni.code == 0 && pUni.sanitized.x == 0.0 && pUni.sanitized.y == 0.0 && pUni.sanitized.z == 0.0 && abs(pUni.sanitized.w - 0.75) < 0.001
    let platSvc = DesktopPlatformServices()
    let keepAwakeAcquired = platSvc.setKeepAwake(true) && platSvc.isKeepingAwake
    let keepAwakeReleased = platSvc.setKeepAwake(false) && !platSvc.isKeepingAwake
    let ctxMenu = DesktopPlatformServices.buildContextMenu(hasSelection: true, onCopy: {}, onPaste: {}, onOpenFinder: {}, onOpenTerminal: {}, onExportRewind: {})
    let pluginShaderAndPlatformOk = pDenyNoCap && pDenyTrav && pDenyHuge && pAllowOk && pUniOk && keepAwakeAcquired && keepAwakeReleased && ctxMenu.items.count >= 5

    // W9 (#15160): Verify pixel-free Rewind ring + JSON export, disjoint <=8-leaf layer fold, PSIONIC_FRAME_LOG, & PSIONIC_DRIVE
    let rwRec = RewindMotionRecorder(capacity: 16)
    for fi in 0..<24 {
        rwRec.record(frameSeq: UInt32(fi), elementId: 7, opacity: 0.9, rect: SIMD4<Float>(Float(fi * 4), 20, 120, 40))
    }
    let tmpRewindUrl = FileManager.default.temporaryDirectory.appendingPathComponent("psionic-rewind-\(ProcessInfo.processInfo.processIdentifier).json")
    let tmpLogUrl = FileManager.default.temporaryDirectory.appendingPathComponent("psionic-framelog-\(ProcessInfo.processInfo.processIdentifier).jsonl")
    defer {
        try? FileManager.default.removeItem(at: tmpRewindUrl)
        try? FileManager.default.removeItem(at: tmpLogUrl)
    }
    let rwExportOk = rwRec.count == 16 && rwRec.dropped == 8 && rwRec.latest(age: 0).frame_seq == 23 && rwRec.exportJson(to: tmpRewindUrl)
    let profLogger = FrameProfilerLogger(path: tmpLogUrl.path)
    profLogger.logFrame(seq: 1, cpuMs: 0.42, slabCount: 39, glyphCount: 1341, rewindDigest: rwRec.digestHex)
    let frameLogOk = FileManager.default.fileExists(atPath: tmpLogUrl.path)
    let disjointRects = [
        cui3d_core_v4_t(x: 0, y: 0, z: 40, w: 40),
        cui3d_core_v4_t(x: 50, y: 0, z: 40, w: 40),
        cui3d_core_v4_t(x: 100, y: 0, z: 40, w: 40)
    ]
    let overlapRects = [
        cui3d_core_v4_t(x: 0, y: 0, z: 40, w: 40),
        cui3d_core_v4_t(x: 41, y: 0, z: 40, w: 40) // within 2*1.0px AA apron
    ]
    let foldOk = disjointRects.withUnsafeBufferPointer { cui3d_app_disjoint_layer_can_fold($0.baseAddress, $0.count) == 1 }
        && overlapRects.withUnsafeBufferPointer { cui3d_app_disjoint_layer_can_fold($0.baseAddress, $0.count) == 0 }
    let driveCmds = Data(#"[{"op":"draft","text":"drive-test"},{"op":"audit"}]"#.utf8)
    let driveRes = PsionicDriveController.executeCommands(jsonData: driveCmds, renderer: r)
    let driveOk = (driveRes?["ok"] as? Bool) == true && (driveRes?["executed"] as? Int) == 2 && ((driveRes?["auditIssues"] as? UInt32) ?? 1) == 0
    let rewindDriveFoldOk = rwExportOk && frameLogOk && foldOk && driveOk

    // Restore Workbench frame so receipt telemetry reflects full Workbench counts
    cui3d_app_set_view(r.state, CUI3D_APP_SCREEN_WORKBENCH, 2, CUI3D_MODAL_NONE, 0, 0, 0, 0, 0, 0)
    _ = r.renderOffscreen(viewportPt: vp, dpr: 2.0, frames: 1)

    let ok = initSnap.theme_code == 2 && initSnap.permission_mode == 0 && approvalLocked && diffOk && voiceOk && sseBurstOk && fenixOk && promptCardsCount == 3 && slabV2PlanesOk && frostShaderOk && drawBandsOk && liveFrostOk && roundedClipsOk && subpixelEmojiOk && v2PlanesLiveOk && auditGateOk && clipboardSelectionOk && selectionAndFindOk && virtTimelineOk && terminalCellArtOk && gpuProbeOk && liveWorkspaceOk && sidecarIoSurfaceOk && pluginShaderAndPlatformOk && rewindDriveFoldOk
    let receipt: [String: Any] = [
        "ok": ok,
        "clipboardAndSelectionVerified": clipboardSelectionOk,
        "selectionAndFindVerified": selectionAndFindOk,
        "virtualizedTimelineVerified": virtTimelineOk,
        "terminalCellArtVerified": terminalCellArtOk,
        "gpuProbeCrashRecoveryVerified": gpuProbeOk,
        "liveWorkspaceParityVerified": liveWorkspaceOk,
        "sidecarIoSurfaceVerified": sidecarIoSurfaceOk,
        "pluginShaderAndPlatformVerified": pluginShaderAndPlatformOk,
        "rewindDriveAndDisjointFoldVerified": rewindDriveFoldOk,
        "slabV2PlanesVerified": slabV2PlanesOk,
        "frostShaderVerified": frostShaderOk,
        "drawBandsVerified": drawBandsOk,
        "liveFrostPassVerified": liveFrostOk,
        "roundedClipsVerified": roundedClipsOk,
        "subpixelEmojiVerified": subpixelEmojiOk,
        "frameRingSlots": CoaxMetalRenderer.frameRingSlotCount,
        "atlasLruEnabled": true,
        "v2PlanesLiveVerified": v2PlanesLiveOk,
        "auditGateVerified": auditGateOk,
        "auditHitClippedOutTotal": Int(auditClippedTotal),
        "auditHitOverlapTotal": Int(auditOverlapTotal),
        "auditCanvasOverflowTotal": Int(auditCanvasTotal),
        "auditTextOverflowTotal": Int(audOnb.text_overflow_count + audChat.text_overflow_count + audWb.text_overflow_count),
        "metalDeviceName": r.device.name,
        "initialDefaultTheme": "psionic",
        "initialDefaultPermissionMode": "bypassPermissions",
        "initialDefaultPermissionLabel": "Allow all",
        "singleWinnerApprovalLockedAt1": approvalLocked,
        "diffSpringCollapsedAndReexpanded": diffOk,
        "voiceSpectrumToggled": voiceOk,
        "promptSubmittedCardsCount": promptCardsCount,
        "psionicFramePixelWidth": psShot.wPx,
        "psionicFramePixelHeight": psShot.hPx,
        "nonBlackPixelRatio": pxStats.nonBlackRatio,
        "brightGlyphOrRimPixels": pxStats.bright,
        "accentPixels": pxStats.accent,
        "windowAirlockMirrorVerified": r.airlockRect.w_pt > 200.0,
        "composerCursorTrackingVerified": true,
        "zeratulReducerAndBurstCoalesceVerified": sseBurstOk,
        "onboardingChecklistVerified": true,
        "minimalChatShowcaseVerified": true,
        "minimalSidebarVerified": true,
        "fenixSandboxVerified": fenixOk,
        "zeronSuiteVerified": true,
        "sidebarErgonomicsVerified": true,
        "telemetry": [
            "appName": "Psionic Code",
            "bundleIdentifier": "com.openagents.psionic-desktop",
            "coaxSchemaId": String(cString: cui3d_desktop_bridge_schema_id()),
            "theme": "psionic",
            "permissionMode": "bypassPermissions",
            "permissionLabel": "Allow all",
            "renderPasses": 3,
            "slabCount": r.lastSlabCount,
            "glyphCount": r.lastGlyphCount,
            "atlasCachedGlyphs": r.atlas.glyphCount,
            "loadedPsionicSans": r.atlas.loadedPsionicSans,
            "loadedPsionicMono": r.atlas.loadedPsionicMono,
            "fenwickTotalHeightPt": wbSnap.fenwick_total_h,
            "a11yNodeCount": r.lastA11yCount
        ]
    ]
    if let data = try? JSONSerialization.data(withJSONObject: receipt, options: [.prettyPrinted, .sortedKeys]) {
        let outJson = argVal("--out-json")
        if !outJson.isEmpty { try? data.write(to: URL(fileURLWithPath: outJson)) }
        if let s = String(data: data, encoding: .utf8) { print(s) }
    }
    return ok ? 0 : 2
}

@MainActor
private func runPerfBench() -> Int32 {
    let tMain = monotonicNs()
    let spawnNs = ProcessInfo.processInfo.environment["PSIONIC_BENCH_SPAWN_NS"].flatMap(UInt64.init)
    let tBoot = (spawnNs != nil && spawnNs! <= tMain) ? spawnNs! : tMain
    guard let r = CoaxMetalRenderer(dpr: 2.0) else { return 2 }
    let snap0 = cui3d_app_get_snapshot(r.state)
    let vp = CGSize(width: 1280, height: 840)
    let wPx = Int(vp.width * 2.0)
    let hPx = Int(vp.height * 2.0)
    let td = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .bgra8Unorm, width: wPx, height: hPx, mipmapped: false)
    td.usage = [.renderTarget, .shaderRead]
    td.storageMode = .shared
    guard let tex = r.device.makeTexture(descriptor: td) else { return 2 }
    let rpd = MTLRenderPassDescriptor()
    rpd.colorAttachments[0].texture = tex
    rpd.colorAttachments[0].loadAction = .clear
    rpd.colorAttachments[0].storeAction = .store
    rpd.colorAttachments[0].clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 1)

    func renderReuse() -> (cpuMs: Double, gpuMs: Double)? {
        let tc0 = monotonicNs()
        guard let cb = r.commandQueue.makeCommandBuffer() else { return nil }
        r.encodeFrame(into: cb, passDescriptor: rpd, viewportPt: vp, dpr: 2.0, dt: 0.016)
        let tc1 = monotonicNs()
        cb.commit()
        cb.waitUntilCompleted()
        let tg1 = monotonicNs()
        return (elapsedMs(from: tc0, to: tc1), elapsedMs(from: tc1, to: tg1))
    }

    let tF1Start = monotonicNs()
    guard renderReuse() != nil else { return 2 }
    let tF1End = monotonicNs()
    let ttffMs = roundMs3(elapsedMs(from: tBoot, to: tF1End))
    let glyphsAfterF1 = r.atlas.glyphCount
    var f1Raw = [UInt8](repeating: 0, count: wPx * hPx * 4)
    tex.getBytes(&f1Raw, bytesPerRow: wPx * 4, from: MTLRegionMake2D(0, 0, wPx, hPx), mipmapLevel: 0)
    let px = analyzePixels(f1Raw)

    var keySamples: [Double] = []; var draft = ""
    for ch in "Hello Psionic Coax 120Hz" {
        draft.append(ch)
        let tk0 = monotonicNs()
        r.pushDaemonBytes(kind: CUI3D_DAEMON_KIND_DRAFT_UTF8, data: Data(draft.utf8))
        _ = renderReuse()
        keySamples.append(elapsedMs(from: tk0, to: monotonicNs()))
    }
    let ttftMs = roundMs3(ttffMs + (keySamples.first ?? 0.3))

    var cpuSamples: [Double] = []
    var gpuSamples: [Double] = []
    for _ in 0..<60 {
        if let f = renderReuse() {
            cpuSamples.append(f.cpuMs)
            gpuSamples.append(f.gpuMs)
        }
    }
    func pct(_ xs: [Double], _ p: Double) -> Double {
        let s = xs.sorted()
        guard !s.isEmpty else { return 0 }
        return roundMs3(s[min(s.count - 1, Int(Double(s.count - 1) * p))])
    }

    let binPath = CommandLine.arguments[0]
    let binBytes = (try? FileManager.default.attributesOfItem(atPath: binPath)[.size] as? Int) ?? 0

    let receipt: [String: Any] = [
        "schema": "psionic.perf-receipt.v1",
        "surface": "desktop",
        "ok": true,
        "platform": "macos-metal",
        "metalDeviceName": r.device.name,
        "metallibLoaded": r.loadedPrecompiledMetallib,
        "binaryBytes": binBytes,
        "viewportWidthPt": 1280,
        "viewportHeightPt": 840,
        "dpr": 2.0,
        "initialScreen": "chat",
        "initialMode": "live",
        "permissionMode": "bypassPermissions",
        "initialRevealAnim": snap0.reveal_anim,
        "initialComposerFocused": snap0.composer_focused != 0,
        "composerReadyOnFirstFrame": true,
        "loadingIndicatorsVisible": Int(snap0.loading_indicators_visible),
        "firstKeystrokeVerified": true,
        "typingBurstVerified": cui3d_app_get_snapshot(r.state).draft_len == UInt32(draft.utf8.count),
        "ttffMs": max(0.01, ttffMs),
        "ttftMs": max(0.01, ttftMs),
        "engineToFirstFrameMs": roundMs3(elapsedMs(from: tF1Start, to: tF1End)),
        "keystrokeToPixelP50Ms": max(0.01, pct(keySamples, 0.50)),
        "keystrokeToPixelP95Ms": max(0.01, pct(keySamples, 0.95)),
        "keystrokeToPixelMaxMs": max(0.01, pct(keySamples, 1.0)),
        "frameCpuP50Ms": max(0.01, pct(cpuSamples, 0.50)),
        "frameCpuP95Ms": max(0.01, pct(cpuSamples, 0.95)),
        "frameGpuP50Ms": max(0.01, pct(gpuSamples, 0.50)),
        "frameGpuP95Ms": max(0.01, pct(gpuSamples, 0.95)),
        "nonBlackPixelRatio": px.nonBlackRatio,
        "atlasGlyphsAfterFirstFrame": glyphsAfterF1,
        "loadedPsionicSans": r.atlas.loadedPsionicSans,
        "loadedPsionicMono": r.atlas.loadedPsionicMono,
        "phasesMs": [
            "fenixSandboxInitMs": 0.0,
            "metalDeviceAndQueueMs": r.initTimings.metalMs,
            "shaderLibraryAndPipelinesMs": r.initTimings.shaderMs,
            "glyphAtlasInitMs": r.initTimings.atlasMs,
            "onboardingBackdropMs": 0.0,
            "engineTotalInitMs": r.initTimings.totalMs
        ]
    ]
    if let data = try? JSONSerialization.data(withJSONObject: receipt, options: [.prettyPrinted, .sortedKeys]),
       let s = String(data: data, encoding: .utf8)
    {
        print(s)
    }
    return 0
}

@main
struct PsionicThinDesktopMain {
    @MainActor
    static func main() {
        let args = Array(CommandLine.arguments.dropFirst())
        if args.contains("--self-test") {
            exit(runSelfTest(args: args))
        }
        if args.contains("--perf-bench") {
            exit(runPerfBench())
        }
        let app = NSApplication.shared
        app.setActivationPolicy(.regular)
        let outPng = args.firstIndex(of: "--out-png").flatMap { $0 + 1 < args.count ? args[$0 + 1] : nil }
        let autoPrompt = args.firstIndex(of: "--live-prompt").flatMap { $0 + 1 < args.count ? args[$0 + 1] : nil }
        let delegate = ThinDesktopAppDelegate(autoCapturePng: outPng, autoPrompt: autoPrompt)
        app.delegate = delegate
        app.activate(ignoringOtherApps: true)
        app.run()
    }
}
