import AppKit
import CoreGraphics
import Foundation
import ImageIO
import Metal
import MetalKit
import UniformTypeIdentifiers

// Thin Native Metal + AppKit Pure-GPU Host for the Zeron Coalesce GPU Component Library (`ZeronGalleryHost.swift`).
// 0 WebKit, 0 Electron, 0 product layout logic — ALL tokens, components, hit-testing, and GPU shaders live in Coax.

struct ThemeGpuGlobalsSwift {
    var viewport_and_dpr: SIMD4<Float>
    var timing_and_theme: SIMD4<Float>
    var canvas_ground: SIMD4<Float>
    var panel_surface: SIMD4<Float>
    var border_subtle: SIMD4<Float>
    var ink_primary: SIMD4<Float>
    var ink_muted: SIMD4<Float>
    var accent_tint: SIMD4<Float>
    var sem_success: SIMD4<Float>
    var sem_warning: SIMD4<Float>
    var sem_danger: SIMD4<Float>
    var sem_info: SIMD4<Float>
}

struct GlyphQuadSwift {
    var dst_rect: SIMD4<Float>
    var uv_rect: SIMD4<Float>
    var color: SIMD4<Float>
    var clip_rect: SIMD4<Float>
}

struct ClipRectSwift {
    var rect: SIMD4<Float>
    var radii: SIMD4<Float>
}

@MainActor
final class ZeronGpuRenderer {
    let device: MTLDevice
    let queue: MTLCommandQueue
    let uiPSO: MTLRenderPipelineState
    let glyphPSO: MTLRenderPipelineState
    let atlas: ZeronGlyphAtlas

    let globalsBuf: MTLBuffer
    let clipsBuf: MTLBuffer
    let slabBuf: MTLBuffer
    let glyphBuf: MTLBuffer

    static let maxSlabs = 1024
    static let maxRuns = 1024
    static let maxHits = 256
    static let maxA11y = 256
    static let maxUtf8 = 32768
    static let maxQuads = 16384

    var state = czk_gallery_state_t()
    var cursors = cui3d_frame_cursors_t()
    var hdr = cui3d_core_slab_header_t()
    var slabs = [cui3d_core_instance_t](repeating: cui3d_core_instance_t(), count: maxSlabs)
    var runs = [cui3d_text_run_t](repeating: cui3d_text_run_t(), count: maxRuns)
    var hits = [cui3d_hit_rect_t](repeating: cui3d_hit_rect_t(), count: maxHits)
    var a11y = [cui3d_core_a11y_node_t](repeating: cui3d_core_a11y_node_t(), count: maxA11y)
    var utf8 = [UInt8](repeating: 0, count: maxUtf8)
    var frameSeq: UInt32 = 0
    let startTime = CFAbsoluteTimeGetCurrent()

    init?(device: MTLDevice, dpr: CGFloat) {
        self.device = device
        guard let q = device.makeCommandQueue(),
              let atlas = ZeronGlyphAtlas(device: device, dpr: dpr) else { return nil }
        self.queue = q
        self.atlas = atlas

        let execURL = URL(fileURLWithPath: CommandLine.arguments[0]).resolvingSymlinksInPath()
        let resDir = execURL.deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("Resources")
        guard let uiLib = try? device.makeLibrary(URL: resDir.appendingPathComponent("zeron_ui.metallib")),
              let glLib = try? device.makeLibrary(URL: resDir.appendingPathComponent("zeron_glyph.metallib")),
              let uv = uiLib.makeFunction(name: "zeron_ui_vs"),
              let uf = uiLib.makeFunction(name: "zeron_ui_fs"),
              let gv = glLib.makeFunction(name: "zeron_glyph_vs"),
              let gf = glLib.makeFunction(name: "zeron_glyph_fs") else {
            fputs("ERROR: Failed to load zeron_ui.metallib / zeron_glyph.metallib from \(resDir.path)\n", stderr)
            return nil
        }

        func makePSO(vs: MTLFunction, fs: MTLFunction) -> MTLRenderPipelineState? {
            let desc = MTLRenderPipelineDescriptor()
            desc.vertexFunction = vs
            desc.fragmentFunction = fs
            let att = desc.colorAttachments[0]!
            att.pixelFormat = .bgra8Unorm
            att.isBlendingEnabled = true
            att.rgbBlendOperation = .add
            att.alphaBlendOperation = .add
            att.sourceRGBBlendFactor = .one
            att.destinationRGBBlendFactor = .oneMinusSourceAlpha
            att.sourceAlphaBlendFactor = .one
            att.destinationAlphaBlendFactor = .oneMinusSourceAlpha
            return try? device.makeRenderPipelineState(descriptor: desc)
        }

        guard let uiP = makePSO(vs: uv, fs: uf), let glP = makePSO(vs: gv, fs: gf) else { return nil }
        self.uiPSO = uiP
        self.glyphPSO = glP

        guard let gBuf = device.makeBuffer(length: MemoryLayout<ThemeGpuGlobalsSwift>.stride, options: .storageModeShared),
              let cBuf = device.makeBuffer(length: MemoryLayout<ClipRectSwift>.stride, options: .storageModeShared),
              let sBuf = device.makeBuffer(length: Self.maxSlabs * MemoryLayout<cui3d_core_instance_t>.stride, options: .storageModeShared),
              let qBuf = device.makeBuffer(length: Self.maxQuads * MemoryLayout<GlyphQuadSwift>.stride, options: .storageModeShared) else {
            return nil
        }
        self.globalsBuf = gBuf
        self.clipsBuf = cBuf
        self.slabBuf = sBuf
        self.glyphBuf = qBuf

        var zeroClip = ClipRectSwift(rect: .zero, radii: .zero)
        memcpy(cBuf.contents(), &zeroClip, MemoryLayout<ClipRectSwift>.stride)
        czk_state_init(&state)
    }

    func render(into targetTex: MTLTexture, vw: Float, vh: Float, dpr: Float, fixedTime: Float? = nil) -> czk_audit_summary_t {
        frameSeq &+= 1
        let t = fixedTime ?? Float(CFAbsoluteTimeGetCurrent() - startTime)
        state.time_s = t

        _ = slabs.withUnsafeMutableBufferPointer { sb in
            runs.withUnsafeMutableBufferPointer { rb in
                hits.withUnsafeMutableBufferPointer { hb in
                    a11y.withUnsafeMutableBufferPointer { ab in
                        utf8.withUnsafeMutableBufferPointer { ub in
                            czk_emit_frame(
                                &state, &cursors, &hdr,
                                sb.baseAddress, UInt32(sb.count),
                                rb.baseAddress, UInt32(rb.count),
                                hb.baseAddress, UInt32(hb.count),
                                ab.baseAddress, UInt32(ab.count),
                                ub.baseAddress, UInt32(ub.count),
                                vw, vh, frameSeq
                            )
                        }
                    }
                }
            }
        }

        let audit = slabs.withUnsafeBufferPointer { sb in
            runs.withUnsafeBufferPointer { rb in
                hits.withUnsafeBufferPointer { hb in
                    czk_audit_current(&cursors, sb.baseAddress, UInt32(sb.count), rb.baseAddress, UInt32(rb.count), hb.baseAddress, UInt32(hb.count), vw, vh)
                }
            }
        }

        let bg = czk_window_bg(state.theme_id, state.frosted)
        let acc = czk_accent_color(state.theme_id, state.frosted)
        var globals = ThemeGpuGlobalsSwift(
            viewport_and_dpr: SIMD4<Float>(vw * dpr, vh * dpr, dpr, 0.0),
            timing_and_theme: SIMD4<Float>(t, 0.016, Float(state.theme_id), 0.0),
            canvas_ground: SIMD4<Float>(bg.x, bg.y, bg.z, bg.w),
            panel_surface: SIMD4<Float>(bg.x, bg.y, bg.z, bg.w),
            border_subtle: SIMD4<Float>(1, 1, 1, 0.1),
            ink_primary: SIMD4<Float>(0.93, 0.93, 0.94, 1.0),
            ink_muted: SIMD4<Float>(0.6, 0.6, 0.65, 1.0),
            accent_tint: SIMD4<Float>(acc.x, acc.y, acc.z, acc.w),
            sem_success: SIMD4<Float>(0.2, 0.83, 0.6, 1.0),
            sem_warning: SIMD4<Float>(0.98, 0.8, 0.08, 1.0),
            sem_danger: SIMD4<Float>(0.97, 0.44, 0.44, 1.0),
            sem_info: SIMD4<Float>(0.38, 0.65, 0.98, 1.0)
        )
        memcpy(globalsBuf.contents(), &globals, MemoryLayout<ThemeGpuGlobalsSwift>.stride)

        // Partition slabs & text runs by layer (0..1) for crisp interleaved painter's order
        let slabN = min(Int(cursors.slab_count), Self.maxSlabs)
        let runN = min(Int(cursors.text_run_count), Self.maxRuns)
        let slabDst = slabBuf.contents().bindMemory(to: cui3d_core_instance_t.self, capacity: Self.maxSlabs)
        let quadDst = glyphBuf.contents().bindMemory(to: GlyphQuadSwift.self, capacity: Self.maxQuads)

        var slabRanges = [(start: Int, count: Int)]()
        var slabWrite = 0
        for layer in 0..<2 {
            let start = slabWrite
            for i in 0..<slabN {
                let l = Int(floor(slabs[i].params.w / 16.0))
                if l == layer {
                    slabDst[slabWrite] = slabs[i]
                    slabWrite += 1
                }
            }
            slabRanges.append((start, slabWrite - start))
        }

        var quadRanges = [(start: Int, count: Int)]()
        var quadWrite = 0
        for layer in 0..<2 {
            let start = quadWrite
            for i in 0..<runN {
                let run = runs[i]
                if Int(run.flags & 3) != layer { continue }
                let off = Int(run.utf8_offset)
                let len = Int(run.utf8_len)
                guard off >= 0, len > 0, off + len <= utf8.count else { continue }
                let str = String(decoding: utf8[off..<(off + len)], as: UTF8.self)
                let style = Int(run.style_id)
                let clip = SIMD4<Float>(run.clip_rect.x, run.clip_rect.y, run.clip_rect.z, run.clip_rect.w)
                let col = SIMD4<Float>(run.color.x, run.color.y, run.color.z, run.color.w)
                var penX = run.x_pt
                let baseY = run.baseline_y_pt
                for sc in str.unicodeScalars {
                    let e = atlas.entry(for: sc, style: style)
                    if e.sizePt.x > 0 && e.sizePt.y > 0 && quadWrite < Self.maxQuads {
                        let gx = penX + e.bearingPt.x
                        let gy = baseY - e.bearingPt.y
                        quadDst[quadWrite] = GlyphQuadSwift(
                            dst_rect: SIMD4<Float>(gx, gy, e.sizePt.x, e.sizePt.y),
                            uv_rect: e.uvRect,
                            color: col,
                            clip_rect: clip
                        )
                        quadWrite += 1
                    }
                    penX += e.advancePt
                }
            }
            quadRanges.append((start, quadWrite - start))
        }

        guard let cmd = queue.makeCommandBuffer() else { return audit }
        let rpd = MTLRenderPassDescriptor()
        rpd.colorAttachments[0].texture = targetTex
        rpd.colorAttachments[0].loadAction = .clear
        rpd.colorAttachments[0].storeAction = .store
        rpd.colorAttachments[0].clearColor = MTLClearColor(red: Double(bg.x), green: Double(bg.y), blue: Double(bg.z), alpha: 1.0)
        guard let enc = cmd.makeRenderCommandEncoder(descriptor: rpd) else { return audit }

        let lSize = MemoryLayout<SIMD4<UInt32>>.stride
        for layer in 0..<2 {
            let sr = slabRanges[layer]
            if sr.count > 0 {
                var slLen = SIMD4<UInt32>(1, UInt32(max(sr.count, 1)), 1, 0)
                enc.setRenderPipelineState(uiPSO)
                enc.setVertexBuffer(globalsBuf, offset: 0, index: 0)
                enc.setVertexBuffer(slabBuf, offset: sr.start * MemoryLayout<cui3d_core_instance_t>.stride, index: 1)
                enc.setVertexBytes(&slLen, length: lSize, index: 29)
                enc.setFragmentBuffer(globalsBuf, offset: 0, index: 0)
                enc.setFragmentBuffer(slabBuf, offset: sr.start * MemoryLayout<cui3d_core_instance_t>.stride, index: 1)
                enc.setFragmentBuffer(clipsBuf, offset: 0, index: 2)
                enc.setFragmentBytes(&slLen, length: lSize, index: 29)
                enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6, instanceCount: sr.count)
            }
            let qr = quadRanges[layer]
            if qr.count > 0 {
                var glLen = SIMD4<UInt32>(1, UInt32(max(qr.count, 1)), UInt32(atlas.atlasSize * atlas.atlasSize), 1)
                enc.setRenderPipelineState(glyphPSO)
                enc.setVertexBuffer(globalsBuf, offset: 0, index: 0)
                enc.setVertexBuffer(glyphBuf, offset: qr.start * MemoryLayout<GlyphQuadSwift>.stride, index: 1)
                enc.setVertexBytes(&glLen, length: lSize, index: 29)
                enc.setFragmentBuffer(globalsBuf, offset: 0, index: 0)
                enc.setFragmentBuffer(glyphBuf, offset: qr.start * MemoryLayout<GlyphQuadSwift>.stride, index: 1)
                enc.setFragmentBuffer(atlas.u32Buffer, offset: 0, index: 2)
                enc.setFragmentBuffer(clipsBuf, offset: 0, index: 3)
                enc.setFragmentBytes(&glLen, length: lSize, index: 29)
                enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6, instanceCount: qr.count)
            }
        }
        enc.endEncoding()
        cmd.commit()
        cmd.waitUntilCompleted()
        return audit
    }

    func capturePng(to path: String, vw: Int, vh: Int, dpr: Int = 2) -> czk_audit_summary_t {
        let pw = vw * dpr
        let ph = vh * dpr
        let td = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .bgra8Unorm, width: pw, height: ph, mipmapped: false)
        td.usage = [.renderTarget, .shaderRead]
        td.storageMode = .managed
        guard let tex = device.makeTexture(descriptor: td) else { return czk_audit_summary_t() }
        let audit = render(into: tex, vw: Float(vw), vh: Float(vh), dpr: Float(dpr), fixedTime: 1.4)

        if let cmd = queue.makeCommandBuffer(), let blit = cmd.makeBlitCommandEncoder() {
            blit.synchronize(resource: tex)
            blit.endEncoding()
            cmd.commit()
            cmd.waitUntilCompleted()
        }

        let bpr = pw * 4
        var bytes = [UInt8](repeating: 0, count: bpr * ph)
        tex.getBytes(&bytes, bytesPerRow: bpr, from: MTLRegionMake2D(0, 0, pw, ph), mipmapLevel: 0)

        let cs = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        let info = CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.premultipliedFirst.rawValue
        bytes.withUnsafeMutableBytes { raw in
            guard let ptr = raw.baseAddress,
                  let ctx = CGContext(data: ptr, width: pw, height: ph, bitsPerComponent: 8, bytesPerRow: bpr, space: cs, bitmapInfo: info),
                  let cg = ctx.makeImage(),
                  let dest = CGImageDestinationCreateWithURL(URL(fileURLWithPath: path) as CFURL, UTType.png.identifier as CFString, 1, nil) else {
                return
            }
            CGImageDestinationAddImage(dest, cg, nil)
            CGImageDestinationFinalize(dest)
        }
        return audit
    }
}

@MainActor
final class GalleryMetalView: MTKView, MTKViewDelegate {
    let renderer: ZeronGpuRenderer

    init(frame: NSRect, renderer: ZeronGpuRenderer) {
        self.renderer = renderer
        super.init(frame: frame, device: renderer.device)
        self.colorPixelFormat = .bgra8Unorm
        self.preferredFramesPerSecond = 60
        self.isPaused = false
        self.enableSetNeedsDisplay = false
        self.delegate = self
    }

    required init(coder: NSCoder) { fatalError() }
    override var acceptsFirstResponder: Bool { true }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        for ta in trackingAreas { removeTrackingArea(ta) }
        addTrackingArea(NSTrackingArea(rect: bounds, options: [.activeAlways, .mouseMoved, .inVisibleRect], owner: self, userInfo: nil))
    }

    private func ptFromEvent(_ e: NSEvent) -> (Float, Float) {
        let p = convert(e.locationInWindow, from: nil)
        return (Float(p.x), Float(bounds.height - p.y))
    }

    override func mouseMoved(with event: NSEvent) {
        let (x, y) = ptFromEvent(event)
        _ = renderer.hits.withUnsafeBufferPointer { hb in
            czk_handle_pointer(&renderer.state, hb.baseAddress, renderer.cursors.hit_count, 0, x, y, 0, Float(bounds.height))
        }
    }

    override func mouseDown(with event: NSEvent) {
        let (x, y) = ptFromEvent(event)
        _ = renderer.hits.withUnsafeBufferPointer { hb in
            czk_handle_pointer(&renderer.state, hb.baseAddress, renderer.cursors.hit_count, 1, x, y, 0, Float(bounds.height))
        }
    }

    override func scrollWheel(with event: NSEvent) {
        _ = renderer.hits.withUnsafeBufferPointer { hb in
            czk_handle_pointer(&renderer.state, hb.baseAddress, renderer.cursors.hit_count, 3, 0, 0, Float(event.scrollingDeltaY * 1.4), Float(bounds.height))
        }
    }

    override func keyDown(with event: NSEvent) {
        let cnt = czk_page_count()
        if event.keyCode == 125 { // Down arrow
            renderer.state.active_page = (renderer.state.active_page + 1) % cnt
            renderer.state.scroll_y = 0
        } else if event.keyCode == 126 { // Up arrow
            renderer.state.active_page = (renderer.state.active_page + cnt - 1) % cnt
            renderer.state.scroll_y = 0
        } else if event.charactersIgnoringModifiers?.lowercased() == "t" {
            renderer.state.theme_id = (renderer.state.theme_id + 1) % 4
        } else if event.charactersIgnoringModifiers?.lowercased() == "f" {
            renderer.state.frosted = renderer.state.frosted != 0 ? 0 : 1
        }
    }

    func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) {}

    func draw(in view: MTKView) {
        guard let drawable = currentDrawable else { return }
        let dpr = Float(window?.backingScaleFactor ?? 2.0)
        _ = renderer.render(into: drawable.texture, vw: Float(bounds.width), vh: Float(bounds.height), dpr: dpr)
        if let cmd = renderer.queue.makeCommandBuffer() {
            cmd.present(drawable)
            cmd.commit()
        }
    }
}

@MainActor
@main
final class ZeronGalleryApp: NSObject, NSApplicationDelegate {
    var window: NSWindow?

    static func main() {
        let args = CommandLine.arguments
        if let idx = args.firstIndex(of: "--capture-all"), idx + 1 < args.count {
            runCaptureAll(outDir: args[idx + 1])
            return
        }
        if args.contains("--self-test") {
            let png = args.firstIndex(of: "--out-png").flatMap { $0 + 1 < args.count ? args[$0 + 1] : nil } ?? "/tmp/zeron-gallery-self-test.png"
            let json = args.firstIndex(of: "--out-json").flatMap { $0 + 1 < args.count ? args[$0 + 1] : nil } ?? "/tmp/zeron-gallery-self-test.json"
            runSelfTest(pngPath: png, jsonPath: json)
            return
        }
        let app = NSApplication.shared
        app.setActivationPolicy(.regular)
        let del = ZeronGalleryApp()
        app.delegate = del
        app.run()
    }

    static func runSelfTest(pngPath: String, jsonPath: String) {
        guard let dev = MTLCreateSystemDefaultDevice(),
              let r = ZeronGpuRenderer(device: dev, dpr: 2.0) else {
            fputs("ERROR: Metal init failed\n", stderr)
            exit(1)
        }
        var totalIssues: UInt32 = 0
        var pagesAudited: UInt32 = 0
        let count = czk_page_count()
        for th: UInt32 in 0..<2 {
            r.state.theme_id = th
            for p: UInt32 in 0..<count {
                r.state.active_page = p
                r.state.scroll_y = 0
                let outP = (th == 0 && p == 2) ? pngPath : "/dev/null"
                let aud: czk_audit_summary_t
                if outP != "/dev/null" {
                    aud = r.capturePng(to: outP, vw: 1280, vh: 840)
                } else {
                    let td = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .bgra8Unorm, width: 2560, height: 1680, mipmapped: false)
                    td.usage = [.renderTarget]
                    let tex = dev.makeTexture(descriptor: td)!
                    aud = r.render(into: tex, vw: 1280, vh: 840, dpr: 2.0, fixedTime: 1.4)
                }
                totalIssues += aud.hit_overlap_count + aud.hit_clipped_out_count + aud.canvas_overflow_count
                pagesAudited += 1
            }
        }
        let receipt = """
        {"ok":\(totalIssues == 0 ? "true" : "false"),"pagesAudited":\(pagesAudited),"totalIssues":\(totalIssues),"png":"\(pngPath)"}
        """
        try? receipt.write(toFile: jsonPath, atomically: true, encoding: .utf8)
        print(receipt)
        exit(totalIssues == 0 ? 0 : 1)
    }

    static func runCaptureAll(outDir: String) {
        try? FileManager.default.createDirectory(atPath: outDir, withIntermediateDirectories: true)
        guard let dev = MTLCreateSystemDefaultDevice(),
              let r = ZeronGpuRenderer(device: dev, dpr: 2.0) else {
            fputs("ERROR: Metal init failed\n", stderr)
            exit(1)
        }
        let slugs = [
            "01-type", "02-palette", "03-buttons", "04-choices",
            "05-fields", "06-pickers", "07-surfaces", "08-navigation",
            "09-badges", "10-statuses", "11-notices", "12-menus",
            "13-overlays", "14-composer", "15-transcript", "16-shell",
            "17-code-files", "18-git-data", "19-brand", "20-onboarding-settings"
        ]
        var totalIssues: UInt32 = 0
        for (thIdx, thName) in [(UInt32(0), "dark"), (UInt32(1), "light")] {
            r.state.theme_id = thIdx
            for (pi, slug) in slugs.enumerated() {
                r.state.active_page = UInt32(pi)
                r.state.scroll_y = 0
                let path = "\(outDir)/\(slug)-\(thName).png"
                let aud = r.capturePng(to: path, vw: 1280, vh: 840)
                let iss = aud.hit_overlap_count + aud.hit_clipped_out_count + aud.canvas_overflow_count
                totalIssues += iss
                print("CAPTURED \(slug)-\(thName).png slabs=\(aud.slab_count) runs=\(aud.run_count) hits=\(aud.hit_count) issues=\(iss)")
            }
        }
        // Also capture all 4 Overlay showcases & all 5 Composer modes in dark!
        r.state.theme_id = 0
        r.state.active_page = 12
        for ov: UInt32 in 1..<4 {
            r.state.overlay_showcase = ov
            _ = r.capturePng(to: "\(outDir)/13-overlays-mode\(ov)-dark.png", vw: 1280, vh: 840)
        }
        r.state.active_page = 13
        for cm: UInt32 in 1..<5 {
            r.state.composer_mode = cm
            _ = r.capturePng(to: "\(outDir)/14-composer-mode\(cm)-dark.png", vw: 1280, vh: 840)
        }
        print("CAPTURE_ALL_DONE totalIssues=\(totalIssues)")
        exit(totalIssues == 0 ? 0 : 1)
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        guard let dev = MTLCreateSystemDefaultDevice(),
              let r = ZeronGpuRenderer(device: dev, dpr: 2.0) else {
            NSApp.terminate(nil)
            return
        }
        let rect = NSRect(x: 0, y: 0, width: 1280, height: 840)
        let win = NSWindow(contentRect: rect, styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView], backing: .buffered, defer: false)
        win.title = "Zeron GPU Component Library"
        win.titlebarAppearsTransparent = true
        win.titleVisibility = .hidden
        win.minSize = NSSize(width: 980, height: 680)
        win.center()
        let view = GalleryMetalView(frame: rect, renderer: r)
        win.contentView = view
        win.makeKeyAndOrderFront(nil)
        win.makeFirstResponder(view)
        NSApp.activate(ignoringOtherApps: true)
        self.window = win
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
}
