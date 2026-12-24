import CoreText
import Foundation
import Metal
import MetalKit
import UIKit

// MARK: - Persistent Shelf-Packed Tiled Glyph Atlas (Psionic Sans + Psionic Mono)

@MainActor
final class Cui3dGlyphAtlas {
    enum Style: Int, Hashable {
        case sansTitle = 0     // Psionic Sans 22pt wght=580
        case sansBody = 1      // Psionic Sans 14.5pt wght=440
        case sansBold = 2      // Psionic Sans 14.5pt wght=600
        case sansSmall = 3     // Psionic Sans 12.5pt wght=500
        case sansButton = 4    // Psionic Sans 13.5pt wght=580
        case monoCode = 5      // Psionic Mono 12.5pt wght=450
        case monoBold = 6      // Psionic Mono 12.5pt wght=600
        case monoStat = 7      // Psionic Mono 10.5pt wght=480
    }

    struct GlyphKey: Hashable {
        let style: Style
        let scalar: UInt32
    }

    struct GlyphEntry {
        let uvRect: SIMD4<Float>
        let sizePt: SIMD2<Float>
        let bearingPt: SIMD2<Float>
        let advancePt: Float
    }

    let atlasSize: Int = 1024
    let dpr: CGFloat
    let texture: MTLTexture
    private var fonts: [Style: CTFont] = [:]
    private var cache: [GlyphKey: GlyphEntry] = [:]
    private var cursorX: Int = 2
    private var cursorY: Int = 2
    private var shelfH: Int = 0
    private var scratch: [UInt8]
    private let graySpace = CGColorSpaceCreateDeviceGray()

    var glyphCount: Int { cache.count }
    var fillPercent: Int {
        let usedRows = min(atlasSize, cursorY + shelfH)
        return Int((Double(usedRows) / Double(atlasSize)) * 100.0)
    }

    init?(device: MTLDevice, dpr: CGFloat) {
        self.dpr = max(min(dpr, 3.0), 2.0)
        let desc = MTLTextureDescriptor.texture2DDescriptor(
            pixelFormat: .r8Unorm,
            width: atlasSize,
            height: atlasSize,
            mipmapped: false
        )
        desc.usage = .shaderRead
        guard let tex = device.makeTexture(descriptor: desc) else { return nil }
        tex.label = "Cui3dGlyphAtlas"
        self.texture = tex
        self.scratch = [UInt8](repeating: 0, count: 128 * 128)

        let zero = [UInt8](repeating: 0, count: atlasSize * atlasSize)
        tex.replace(region: MTLRegionMake2D(0, 0, atlasSize, atlasSize), mipmapLevel: 0, withBytes: zero, bytesPerRow: atlasSize)

        fonts[.sansTitle]  = Self.makeFont(resource: "PsionicSans-Variable", fallback: "HelveticaNeue-Medium", size: 20, weight: 580)
        fonts[.sansBody]   = Self.makeFont(resource: "PsionicSans-Variable", fallback: "HelveticaNeue", size: 14.5, weight: 440)
        fonts[.sansBold]   = Self.makeFont(resource: "PsionicSans-Variable", fallback: "HelveticaNeue-Medium", size: 14.5, weight: 610)
        fonts[.sansSmall]  = Self.makeFont(resource: "PsionicSans-Variable", fallback: "HelveticaNeue", size: 12.0, weight: 500)
        fonts[.sansButton] = Self.makeFont(resource: "PsionicSans-Variable", fallback: "HelveticaNeue-Medium", size: 13.5, weight: 580)
        fonts[.monoCode]   = Self.makeFont(resource: "PsionicMono-Variable", fallback: "Menlo-Regular", size: 12.0, weight: 460)
        fonts[.monoBold]   = Self.makeFont(resource: "PsionicMono-Variable", fallback: "Menlo-Bold", size: 12.0, weight: 600)
        fonts[.monoStat]   = Self.makeFont(resource: "PsionicMono-Variable", fallback: "Menlo-Regular", size: 10.5, weight: 480)
    }

    private static func makeFont(resource: String, fallback: String, size: CGFloat, weight: Double) -> CTFont {
        if let url = Bundle.main.url(forResource: resource, withExtension: "ttf"),
           let descs = CTFontManagerCreateFontDescriptorsFromURL(url as CFURL) as? [CTFontDescriptor],
           let base = descs.first
        {
            let tag = NSNumber(value: 0x77676874 as UInt32)
            return CTFontCreateWithFontDescriptor(
                CTFontDescriptorCreateCopyWithVariation(base, tag, CGFloat(weight)),
                size,
                nil
            )
        }
        return CTFontCreateWithName(fallback as CFString, size, nil)
    }

    func font(for style: Style) -> CTFont {
        fonts[style] ?? CTFontCreateWithName("HelveticaNeue" as CFString, 14, nil)
    }

    func entry(for scalar: Unicode.Scalar, style: Style) -> GlyphEntry {
        let key = GlyphKey(style: style, scalar: scalar.value)
        if let existing = cache[key] { return existing }

        let ctFont = font(for: style)
        let str = String(scalar)
        let utf16 = Array(str.utf16)
        var glyphs = [CGGlyph](repeating: 0, count: utf16.count)
        let ok = CTFontGetGlyphsForCharacters(ctFont, utf16, &glyphs, utf16.count)
        var adv = CGSize.zero
        if ok && !glyphs.isEmpty {
            CTFontGetAdvancesForGlyphs(ctFont, .horizontal, glyphs, &adv, 1)
        }
        var bbox = CGRect.zero
        if ok && !glyphs.isEmpty {
            CTFontGetBoundingRectsForGlyphs(ctFont, .horizontal, glyphs, &bbox, 1)
        }

        if !ok || glyphs.isEmpty || bbox.width <= 0.05 || bbox.height <= 0.05 {
            let empty = GlyphEntry(
                uvRect: .zero,
                sizePt: .zero,
                bearingPt: .zero,
                advancePt: Float(max(adv.width, scalar.value == 32 ? 4.2 : 0.0))
            )
            cache[key] = empty
            return empty
        }

        let padPx = 2
        let minXPx = Int(floor(bbox.minX * dpr)) - padPx
        let maxXPx = Int(ceil(bbox.maxX * dpr)) + padPx
        let minYPx = Int(floor(bbox.minY * dpr)) - padPx
        let maxYPx = Int(ceil(bbox.maxY * dpr)) + padPx
        let gw = max(maxXPx - minXPx, 1)
        let gh = max(maxYPx - minYPx, 1)
        if gw > 120 || gh > 120 {
            let fallback = GlyphEntry(uvRect: .zero, sizePt: .zero, bearingPt: .zero, advancePt: Float(adv.width))
            cache[key] = fallback
            return fallback
        }

        if cursorX + gw + 2 > atlasSize {
            cursorX = 2
            cursorY += shelfH + 2
            shelfH = 0
        }
        if cursorY + gh + 2 > atlasSize {
            // Atlas full — return empty gracefully without crashing.
            let full = GlyphEntry(uvRect: .zero, sizePt: .zero, bearingPt: .zero, advancePt: Float(adv.width))
            cache[key] = full
            return full
        }

        let ox = cursorX
        let oy = cursorY
        cursorX += gw + 2
        shelfH = max(shelfH, gh)

        scratch.withUnsafeMutableBytes { raw in
            guard let ptr = raw.baseAddress else { return }
            memset(ptr, 0, gw * gh)
            guard let ctx = CGContext(
                data: ptr,
                width: gw,
                height: gh,
                bitsPerComponent: 8,
                bytesPerRow: gw,
                space: graySpace,
                bitmapInfo: CGImageAlphaInfo.none.rawValue
            ) else { return }
            ctx.setShouldAntialias(true)
            ctx.setAllowsAntialiasing(true)
            ctx.setShouldSmoothFonts(false)
            ctx.setFillColor(gray: 1.0, alpha: 1.0)
            ctx.scaleBy(x: dpr, y: dpr)

            // Draw with baseline aligned to exact integer pixel row (-minYPx from bottom = maxYPx from top).
            var pos = CGPoint(
                x: -CGFloat(minXPx) / dpr,
                y: -CGFloat(minYPx) / dpr
            )
            CTFontDrawGlyphs(ctFont, glyphs, &pos, 1, ctx)

            texture.replace(
                region: MTLRegionMake2D(ox, oy, gw, gh),
                mipmapLevel: 0,
                withBytes: ptr,
                bytesPerRow: gw
            )
        }

        let inv = 1.0 / Float(atlasSize)
        // Note: CGContext has origin at bottom-left, so flipped vertically relative to UIKit top-left.
        // We map v0 (top of dstRect) to oy, and v1 (bottom of dstRect) to oy + gh.
        let uvRect = SIMD4<Float>(
            Float(ox) * inv,
            Float(oy) * inv,
            Float(ox + gw) * inv,
            Float(oy + gh) * inv
        )
        let entry = GlyphEntry(
            uvRect: uvRect,
            sizePt: SIMD2<Float>(Float(gw) / Float(dpr), Float(gh) / Float(dpr)),
            bearingPt: SIMD2<Float>(
                Float(CGFloat(minXPx) / dpr),
                Float(CGFloat(maxYPx) / dpr) // exact integer-pixel distance from baseline UP to top of bitmap
            ),
            advancePt: Float(adv.width)
        )
        cache[key] = entry
        return entry
    }

    func measureWidth(_ text: String, style: Style) -> Float {
        var w: Float = 0
        for s in text.unicodeScalars {
            w += entry(for: s, style: style).advancePt
        }
        return w
    }
}

// MARK: - GPU Component Library View Controller (Zero WKWebView / Instanced Slabs + Glyph Atlas)

@MainActor
final class PureGpuComponentLibraryViewController: UIViewController, MTKViewDelegate, UITextFieldDelegate {
    private struct Uniforms {
        var viewportPt: SIMD2<Float>
        var time: Float
        var reducedMotion: Float
        var accentR: Float
        var accentG: Float
        var accentB: Float
        var voiceEnergy: Float
        var voiceBars0: SIMD4<Float> = SIMD4<Float>(-1, -1, -1, -1)
        var voiceBars1: SIMD4<Float> = SIMD4<Float>(-1, -1, -1, -1)
        var voiceBars2: SIMD4<Float> = SIMD4<Float>(-1, -1, -1, -1)
        var voiceBars3: SIMD4<Float> = SIMD4<Float>(-1, -1, -1, -1)
    }

    private struct SlabInstance {
        var rect: SIMD4<Float>
        var clipRect: SIMD4<Float>
        var fillColor: SIMD4<Float>
        var accentColor: SIMD4<Float>
        var params: SIMD4<Float>
        var extra: SIMD4<Float>
    }

    private struct GlyphInstance {
        var dstRect: SIMD4<Float>
        var uvRect: SIMD4<Float>
        var color: SIMD4<Float>
        var clipRect: SIMD4<Float>
    }

    private struct StyledToken {
        let text: String
        let style: Cui3dGlyphAtlas.Style
        let color: SIMD4<Float>
        let isPill: Bool
        let isNewline: Bool
    }

    private struct PlacedGlyph {
        let scalar: Unicode.Scalar
        let style: Cui3dGlyphAtlas.Style
        let color: SIMD4<Float>
        let x: Float
        let y: Float       // baseline relative to card body top
        let tokenIndex: Int
        let pillBg: SIMD4<Float>?
    }

    private struct ChatStreamCard {
        let isUser: Bool
        let label: String
        let tokens: [StyledToken]
        var revealedTokens: Int
        var tokenTimes: [CFTimeInterval]
        var isStreaming: Bool
        var layoutWidth: Float = 0
        var placed: [PlacedGlyph] = []
        var pillRects: [(rect: SIMD4<Float>, tokenIndex: Int, isCodeLine: Bool)] = []
        var contentHeight: Float = 88
        var lastCursorX: Float = 16
        var lastCursorY: Float = 44
        var lastCursorH: Float = 14
        var streamStart: CFTimeInterval = CACurrentMediaTime()
    }

    private enum HitTarget: Equatable {
        case none
        case backButton
        case replayButton
        case pauseButton
        case diffToggle
        case copyCodeButton
        case allowButton
        case denyButton
        case resetApprovalButton
        case latestPill
        case sendButton
        case composerInput
        case voiceRibbonCard
    }

    // UNN (Agatha King / Hand Terminal) electrochromic Darklit palette
    private let cVoid      = SIMD4<Float>(0.016, 0.031, 0.067, 1.00) // #040811
    private let cCard      = SIMD4<Float>(0.031, 0.063, 0.118, 0.86)
    private let cCardUser  = SIMD4<Float>(0.051, 0.098, 0.180, 0.90)
    private let cWell      = SIMD4<Float>(0.020, 0.039, 0.078, 0.88)
    private let cBtn       = SIMD4<Float>(0.045, 0.090, 0.165, 0.92)
    private let cBtnPrim   = SIMD4<Float>(0.055, 0.165, 0.275, 0.95)
    private let cBtnDanger = SIMD4<Float>(0.175, 0.042, 0.055, 0.94)
    private let cInk       = SIMD4<Float>(0.945, 0.961, 0.976, 1.00) // #f1f5f9
    private let cMuted     = SIMD4<Float>(0.420, 0.545, 0.695, 1.00)
    private let cAccent    = SIMD4<Float>(0.220, 0.741, 0.973, 1.00) // UNN #38bdf8
    private let cIce       = SIMD4<Float>(0.729, 0.902, 0.992, 1.00) // UNN #bae6fd
    private let cOk        = SIMD4<Float>(0.204, 0.827, 0.600, 1.00) // #34d399
    private let cWarn      = SIMD4<Float>(0.961, 0.620, 0.043, 1.00) // #f59e0b
    private let cAlert     = SIMD4<Float>(0.937, 0.267, 0.267, 1.00) // #ef4444

    var onDismiss: (() -> Void)?
    private let labVoiceHost = PsionicVoiceHost()
    private var labVoiceState: String = "idle"
    private var labVoiceEpoch: UInt64 = 0
    private var labVoiceBarsTarget: [Float] = Array(repeating: 0, count: 16)
    private var labVoiceBarsSmooth: [Float] = Array(repeating: 0, count: 16)
    private var labVoiceEnergy: Float = 0
    private var hitVoiceCardRect: CGRect = .zero

    private var metalView: MTKView?
    private var device: MTLDevice?
    private var commandQueue: MTLCommandQueue?
    private var bgPipeline: MTLRenderPipelineState?
    private var slabPipeline: MTLRenderPipelineState?
    private var glyphPipeline: MTLRenderPipelineState?
    private var atlas: Cui3dGlyphAtlas?

    private var slabBuffer: MTLBuffer?
    private var glyphBuffer: MTLBuffer?
    private let maxSlabs = 512
    private let maxGlyphs = 12288

    // Transparent native UITextField overlaid 1:1 over the 3D composer bar (InputAirlock)
    private let composerField = UITextField()
    private var composerText: String = ""
    private var isComposerFocused = false
    private var keyboardHeight: CGFloat = 0

    // State
    private var startTime: CFTimeInterval = CACurrentMediaTime()
    private var lastFrameTime: CFTimeInterval = CACurrentMediaTime()
    private var smoothedFps: Float = 60.0
    private var reducedMotion = false
    private var scrollY: Float = 0
    private var scrollVel: Float = 0
    private var maxScrollY: Float = 0
    private var isDraggingScroll = false
    private var isFollowingTail = true
    private var scrollToBottomActive = false
    private var panStartScrollY: Float = 0

    // Coax-driven springs & FSMs
    private var diffExpanded = true
    private var diffExpandAnim: Float = 1.0, diffExpandVel: Float = 0.0
    private var approvalState: Int64 = 0 // 0=pending, 1=allowed, 2=denied (Coax cui3d_bridge_admit_approval)
    private var copiedAt: CFTimeInterval?
    private var copyMorph: Float = 0.0
    private var pressBack: Float = 0, pressBackT: Float = 0, pressBackV: Float = 0
    private var pressReplay: Float = 0, pressReplayT: Float = 0, pressReplayV: Float = 0
    private var pressPause: Float = 0, pressPauseT: Float = 0, pressPauseV: Float = 0
    private var pressCopy: Float = 0, pressCopyT: Float = 0, pressCopyV: Float = 0
    private var pressAllow: Float = 0, pressAllowT: Float = 0, pressAllowV: Float = 0
    private var pressDeny: Float = 0, pressDenyT: Float = 0, pressDenyV: Float = 0
    private var pressSend: Float = 0, pressSendT: Float = 0, pressSendV: Float = 0
    private var pressLatest: Float = 0, pressLatestT: Float = 0, pressLatestV: Float = 0

    private var streamPaused = false
    private var nextTokenAt: CFTimeInterval = CACurrentMediaTime() + 0.05
    private var cards: [ChatStreamCard] = []

    // Dynamic hit rects computed during layout each frame
    private var hitBackRect: CGRect = .zero
    private var hitReplayRect: CGRect = .zero
    private var hitPauseRect: CGRect = .zero
    private var hitDiffToggleRect: CGRect = .zero
    private var hitCopyRect: CGRect = .zero
    private var hitAllowRect: CGRect = .zero
    private var hitDenyRect: CGRect = .zero
    private var hitResetApprovalRect: CGRect = .zero
    private var hitLatestRect: CGRect = .zero
    private var hitSendRect: CGRect = .zero
    private var hitComposerInputRect: CGRect = .zero
    private var activeHit: HitTarget = .none
    private var lastSlabCount = 0
    private var lastGlyphCount = 0
    private var lastVisibleStart = 0

    private static let demoCodeSnippet = """
    // runtime/local/mobile/coalesce-ui3d-demo.coax
    cui3d_stream_token_lift_pt :: (age_ms: f32, dpr: f32) -> f32 {
      a := cui3d_stream_token_alpha(age_ms);
      return cui3d_quantize_shift((1.0 - a) * 5.0, dpr);
    }
    """

    override var preferredStatusBarStyle: UIStatusBarStyle {
        .lightContent
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        reducedMotion = UIAccessibility.isReduceMotionEnabled

        guard let dev = MTLCreateSystemDefaultDevice(),
              let queue = dev.makeCommandQueue(),
              let lib = dev.makeDefaultLibrary()
        else { return }
        self.device = dev
        self.commandQueue = queue
        self.atlas = Cui3dGlyphAtlas(device: dev, dpr: view.traitCollection.displayScale)

        let fmt: MTLPixelFormat = .bgra8Unorm
        if let bv = lib.makeFunction(name: "cui3dBgVertex"),
           let bf = lib.makeFunction(name: "cui3dBgFragment") {
            let d = MTLRenderPipelineDescriptor()
            d.vertexFunction = bv
            d.fragmentFunction = bf
            d.colorAttachments[0].pixelFormat = fmt
            bgPipeline = try? dev.makeRenderPipelineState(descriptor: d)
        }
        if let sv = lib.makeFunction(name: "cui3dSlabVertex"),
           let sf = lib.makeFunction(name: "cui3dSlabFragment") {
            let d = MTLRenderPipelineDescriptor()
            d.vertexFunction = sv
            d.fragmentFunction = sf
            let att = d.colorAttachments[0]!
            att.pixelFormat = fmt
            att.isBlendingEnabled = true
            att.rgbBlendOperation = .add
            att.alphaBlendOperation = .add
            att.sourceRGBBlendFactor = .sourceAlpha
            att.destinationRGBBlendFactor = .oneMinusSourceAlpha
            att.sourceAlphaBlendFactor = .one
            att.destinationAlphaBlendFactor = .oneMinusSourceAlpha
            slabPipeline = try? dev.makeRenderPipelineState(descriptor: d)
        }
        if let gv = lib.makeFunction(name: "cui3dGlyphVertex"),
           let gf = lib.makeFunction(name: "cui3dGlyphFragment") {
            let d = MTLRenderPipelineDescriptor()
            d.vertexFunction = gv
            d.fragmentFunction = gf
            let att = d.colorAttachments[0]!
            att.pixelFormat = fmt
            att.isBlendingEnabled = true
            att.rgbBlendOperation = .add
            att.alphaBlendOperation = .add
            att.sourceRGBBlendFactor = .sourceAlpha
            att.destinationRGBBlendFactor = .oneMinusSourceAlpha
            att.sourceAlphaBlendFactor = .one
            att.destinationAlphaBlendFactor = .oneMinusSourceAlpha
            glyphPipeline = try? dev.makeRenderPipelineState(descriptor: d)
        }

        slabBuffer = dev.makeBuffer(length: maxSlabs * MemoryLayout<SlabInstance>.stride, options: .storageModeShared)
        glyphBuffer = dev.makeBuffer(length: maxGlyphs * MemoryLayout<GlyphInstance>.stride, options: .storageModeShared)

        let mtk = MTKView(frame: .zero, device: dev)
        mtk.translatesAutoresizingMaskIntoConstraints = false
        mtk.colorPixelFormat = fmt
        mtk.clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 1)
        mtk.isOpaque = true
        mtk.framebufferOnly = true
        mtk.enableSetNeedsDisplay = false
        mtk.preferredFramesPerSecond = UIScreen.main.maximumFramesPerSecond >= 120 ? 120 : 60
        mtk.delegate = self
        mtk.isUserInteractionEnabled = false
        view.addSubview(mtk)
        NSLayoutConstraint.activate([
            mtk.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            mtk.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            mtk.topAnchor.constraint(equalTo: view.topAnchor),
            mtk.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        ])
        self.metalView = mtk

        // Transparent native UITextField overlaid directly over the 3D composer bar
        composerField.delegate = self
        composerField.backgroundColor = .clear
        composerField.textColor = .clear
        composerField.tintColor = .clear
        composerField.returnKeyType = .send
        composerField.autocapitalizationType = .sentences
        composerField.accessibilityLabel = "Try streaming prompt"
        composerField.addTarget(self, action: #selector(handleComposerChanged), for: .editingChanged)
        view.addSubview(composerField)

        let pan = UIPanGestureRecognizer(target: self, action: #selector(handlePan(_:)))
        pan.cancelsTouchesInView = false
        view.addGestureRecognizer(pan)

        NotificationCenter.default.addObserver(self, selector: #selector(handleKbWillChange(_:)), name: UIResponder.keyboardWillChangeFrameNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(handleKbWillHide(_:)), name: UIResponder.keyboardWillHideNotification, object: nil)

        labVoiceHost.onVoiceEvent = { [weak self] ev in
            Task { @MainActor in
                guard let self, let kind = ev["kind"] as? String else { return }
                if kind == "dictation_state" {
                    if let st = ev["state"] as? String {
                        self.labVoiceState = (st == "error") ? "idle" : st
                    }
                    if let rawBars = ev["barsQ8"] as? [NSNumber], rawBars.count == 16 {
                        for i in 0..<16 {
                            self.labVoiceBarsTarget[i] = min(max(Float(rawBars[i].intValue) / 255.0, 0), 1)
                        }
                    }
                    if let rms = (ev["micRmsQ15"] as? NSNumber)?.intValue {
                        self.labVoiceEnergy = min(max(Float(rms) / 8192.0, 0), 1)
                    }
                }
            }
        }

        #if DEBUG
        if ProcessInfo.processInfo.environment["PSIONIC_LAB_START_BOTTOM"] == "1" {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [weak self] in
                guard let self else { return }
                self.isFollowingTail = false
                self.scrollY = 420
            }
        }
        #endif
        seedInitialStream()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        updateComposerFrame()
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        if labVoiceState != "idle" {
            let ep = labVoiceEpoch
            labVoiceState = "idle"
            labVoiceEpoch = 0
            Task { _ = await labVoiceHost.dictationCancel(epoch: ep > 0 ? ep : nil, reason: "lab_dismiss") }
        }
        metalView?.isPaused = true
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        metalView?.isPaused = false
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
    }

    // MARK: - Streaming Tokenization

    private func buildAssistantTokens(promptOverride: String? = nil) -> [StyledToken] {
        var out: [StyledToken] = []
        func words(_ s: String, style: Cui3dGlyphAtlas.Style, color: SIMD4<Float>, pill: Bool = false) {
            let parts = s.split(separator: " ", omittingEmptySubsequences: false)
            for (i, part) in parts.enumerated() {
                if !part.isEmpty {
                    out.append(StyledToken(text: String(part), style: style, color: color, isPill: pill, isNewline: false))
                }
                if i + 1 < parts.count {
                    out.append(StyledToken(text: " ", style: style, color: color, isPill: pill, isNewline: false))
                }
            }
        }
        func nl() {
            out.append(StyledToken(text: "", style: .sansBody, color: cInk, isPill: false, isNewline: true))
        }

        if let p = promptOverride {
            words("Echoing", style: .sansBold, color: cIce)
            words(" ", style: .sansBody, color: cInk)
            words("\"\(p)\"", style: .monoBold, color: cAccent, pill: true)
            words(" straight through the GPU atlas:", style: .sansBody, color: cInk)
            nl(); nl()
            words("Zero WKWebView, zero full-screen PNG re-uploads.", style: .sansBody, color: cInk)
            words(" Every glyph lives in one 1024×1024 ", style: .sansBody, color: cInk)
            words("r8Unorm", style: .monoCode, color: cAccent, pill: true)
            words(" texture and enters with Coax ", style: .sansBody, color: cInk)
            words("cui3d_stream_token_lift_pt()", style: .monoCode, color: cOk, pill: true)
            words(".", style: .sansBody, color: cInk)
            return out
        }

        words("Streaming live", style: .sansBold, color: cIce)
        words(" from our Coax-backed GPU slab engine — ", style: .sansBody, color: cInk)
        out.append(StyledToken(text: "0 WebContent processes", style: .monoBold, color: cAccent, isPill: true, isNewline: false))
        words(" running.", style: .sansBody, color: cInk)
        nl(); nl()
        words("Each token fades in using ", style: .sansBody, color: cInk)
        words("cui3d_stream_token_alpha", style: .monoCode, color: cOk, pill: true)
        words(" + rest-quantized ", style: .sansBody, color: cInk)
        words("TextRun.shifted", style: .monoCode, color: cAccent, pill: true)
        words(" inside a single instanced ", style: .sansBody, color: cInk)
        words("Psionic Sans", style: .sansBold, color: cInk)
        words(" / ", style: .sansBody, color: cMuted)
        words("Psionic Mono", style: .monoCode, color: cIce)
        words(" glyph atlas:", style: .sansBody, color: cInk)
        nl(); nl()
        // Mini syntax-highlighted inline Coax block
        words("#authority", style: .monoBold, color: cAccent)
        words("  ", style: .monoCode, color: cInk)
        words("cui3d_fenwick_prefix", style: .monoCode, color: cIce)
        words("(tree, ", style: .monoCode, color: cInk)
        words("64", style: .monoCode, color: cWarn)
        words(")", style: .monoCode, color: cInk)
        nl()
        words("  -> ", style: .monoCode, color: cMuted)
        words("O(log N)", style: .monoBold, color: cOk)
        words(" prefix heights · ", style: .monoCode, color: cMuted)
        words("0 B", style: .monoBold, color: cOk)
        words(" heap allocs", style: .monoCode, color: cMuted)
        return out
    }

    private func seedInitialStream() {
        cards = [
            ChatStreamCard(
                isUser: false,
                label: "Psionic · Live GPU Stream",
                tokens: buildAssistantTokens(),
                revealedTokens: 0,
                tokenTimes: [],
                isStreaming: true,
                streamStart: CACurrentMediaTime()
            )
        ]
        streamPaused = false
        nextTokenAt = CACurrentMediaTime() + 0.08
    }

    private func replayStream() {
        if cards.isEmpty { seedInitialStream(); return }
        cards[0].revealedTokens = 0
        cards[0].tokenTimes.removeAll(keepingCapacity: true)
        cards[0].isStreaming = true
        cards[0].streamStart = CACurrentMediaTime()
        cards[0].layoutWidth = 0
        streamPaused = false
        nextTokenAt = CACurrentMediaTime() + 0.05
    }

    private func appendUserAndStreamReply(_ prompt: String) {
        let userTok = [StyledToken(text: prompt, style: .sansBody, color: cInk, isPill: false, isNewline: false)]
        let now = CACurrentMediaTime()
        cards.append(ChatStreamCard(isUser: true, label: "You", tokens: userTok, revealedTokens: 1, tokenTimes: [now - 1], isStreaming: false))
        cards.append(ChatStreamCard(
            isUser: false,
            label: "Psionic · GPU Reply",
            tokens: buildAssistantTokens(promptOverride: prompt),
            revealedTokens: 0,
            tokenTimes: [],
            isStreaming: true,
            streamStart: now
        ))
        streamPaused = false
        isFollowingTail = true
        scrollToBottomActive = true
        nextTokenAt = now + 0.04
        if cards.count > 6 {
            cards.removeFirst(2)
        }
    }

    // MARK: - Word-Wrap Layout into Glyph Atlas Coords (runs only on resize/change)

    private func ensureCardLayout(_ card: inout ChatStreamCard, maxWidth: Float) {
        guard let atlas else { return }
        let usable = max(maxWidth - 28, 120)
        if abs(card.layoutWidth - usable) < 0.5 && !card.placed.isEmpty { return }
        card.layoutWidth = usable
        card.placed.removeAll(keepingCapacity: true)
        card.pillRects.removeAll(keepingCapacity: true)

        var x: Float = 14
        var y: Float = 44 // baseline Y inside card
        let lineH: Float = 20.5

        for (ti, tok) in card.tokens.enumerated() {
            if tok.isNewline {
                x = 14
                y += lineH
                continue
            }
            let tw = atlas.measureWidth(tok.text, style: tok.style)
            let padX: Float = tok.isPill ? 4.0 : 0.0
            let isSpace = tok.text.trimmingCharacters(in: .whitespaces).isEmpty
            if !isSpace && x > 14 && (x + tw + padX * 2) > (14 + usable) {
                x = 14
                y += lineH
            }
            if isSpace && x == 14 {
                continue
            }
            if tok.isPill && !isSpace {
                x += padX
                card.pillRects.append((
                    rect: SIMD4<Float>(x - padX, y - 13.0, tw + padX * 2, 17.5),
                    tokenIndex: ti,
                    isCodeLine: false
                ))
            }
            var cx = x
            for sc in tok.text.unicodeScalars {
                let entry = atlas.entry(for: sc, style: tok.style)
                card.placed.append(PlacedGlyph(
                    scalar: sc,
                    style: tok.style,
                    color: tok.color,
                    x: cx,
                    y: y,
                    tokenIndex: ti,
                    pillBg: tok.isPill ? cWell : nil
                ))
                cx += entry.advancePt
            }
            x = cx + (tok.isPill && !isSpace ? padX : 0)
        }
        card.contentHeight = y + 20 + (card.isUser ? 0 : 30)
    }

    // MARK: - Touch & Scroll Handling

    @objc private func handlePan(_ g: UIPanGestureRecognizer) {
        let vel = g.velocity(in: view)
        let tr = g.translation(in: view)
        switch g.state {
        case .began:
            isDraggingScroll = true
            scrollToBottomActive = false
            panStartScrollY = scrollY
            scrollVel = 0
        case .changed:
            let next = panStartScrollY - Float(tr.y)
            scrollY = max(-24, min(maxScrollY + 24, next))
            if vel.y > 40 {
                // User dragged content downward (scrolling UP into history) -> detach follow-tail via Coax!
                isFollowingTail = cui3d_bridge_scroll_follow_next(isFollowingTail, true, false, maxScrollY - scrollY)
            } else {
                isFollowingTail = cui3d_bridge_scroll_follow_next(isFollowingTail, false, false, maxScrollY - scrollY)
            }
        case .ended, .cancelled:
            isDraggingScroll = false
            scrollVel = -Float(vel.y) * 0.65
        default:
            break
        }
    }

    private func hitTest(_ pt: CGPoint) -> HitTarget {
        if hitBackRect.insetBy(dx: -8, dy: -8).contains(pt) { return .backButton }
        if hitSendRect.insetBy(dx: -6, dy: -6).contains(pt) { return .sendButton }
        if hitComposerInputRect.contains(pt) { return .composerInput }
        if !isFollowingTail && hitLatestRect.insetBy(dx: -8, dy: -8).contains(pt) { return .latestPill }
        if hitReplayRect.insetBy(dx: -6, dy: -6).contains(pt) { return .replayButton }
        if hitPauseRect.insetBy(dx: -6, dy: -6).contains(pt) { return .pauseButton }
        if hitCopyRect.insetBy(dx: -6, dy: -6).contains(pt) { return .copyCodeButton }
        if hitAllowRect.insetBy(dx: -6, dy: -6).contains(pt) { return .allowButton }
        if hitDenyRect.insetBy(dx: -6, dy: -6).contains(pt) { return .denyButton }
        if hitResetApprovalRect.insetBy(dx: -8, dy: -8).contains(pt) { return .resetApprovalButton }
        if hitDiffToggleRect.contains(pt) { return .diffToggle }
        if hitVoiceCardRect.contains(pt) { return .voiceRibbonCard }
        return .none
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard let pt = touches.first?.location(in: view) else { return }
        let hit = hitTest(pt)
        activeHit = hit
        switch hit {
        case .backButton: pressBackT = 1; UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .replayButton: pressReplayT = 1; UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .pauseButton: pressPauseT = 1; UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .copyCodeButton: pressCopyT = 1; UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .allowButton: pressAllowT = 1; UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .denyButton: pressDenyT = 1; UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .sendButton: pressSendT = 1; UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .latestPill: pressLatestT = 1; UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .diffToggle: UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .composerInput: composerField.becomeFirstResponder()
        case .resetApprovalButton, .voiceRibbonCard: UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .none:
            if isComposerFocused { composerField.resignFirstResponder() }
        }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        let hit = activeHit
        activeHit = .none
        pressBackT = 0; pressReplayT = 0; pressPauseT = 0; pressCopyT = 0
        pressAllowT = 0; pressDenyT = 0; pressSendT = 0; pressLatestT = 0

        switch hit {
        case .backButton:
            composerField.resignFirstResponder()
            onDismiss?()
        case .replayButton:
            replayStream()
        case .pauseButton:
            streamPaused.toggle()
        case .diffToggle:
            diffExpanded.toggle()
        case .copyCodeButton:
            UIPasteboard.general.string = Self.demoCodeSnippet
            copiedAt = CACurrentMediaTime()
            UINotificationFeedbackGenerator().notificationOccurred(.success)
        case .allowButton:
            approvalState = cui3d_bridge_admit_approval(approvalState, 1)
            UINotificationFeedbackGenerator().notificationOccurred(.success)
        case .denyButton:
            approvalState = cui3d_bridge_admit_approval(approvalState, 2)
            UINotificationFeedbackGenerator().notificationOccurred(.warning)
        case .resetApprovalButton:
            approvalState = cui3d_bridge_admit_approval(approvalState, 3)
        case .latestPill:
            isFollowingTail = cui3d_bridge_scroll_follow_next(isFollowingTail, false, true, maxScrollY - scrollY)
            scrollVel = 0
            scrollToBottomActive = true
        case .sendButton:
            let trimmed = composerText.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty {
                composerText = ""
                composerField.text = ""
                composerField.resignFirstResponder()
                appendUserAndStreamReply(trimmed)
            } else {
                replayStream()
            }
        case .voiceRibbonCard:
            toggleLabVoiceCapture()
        case .composerInput, .none:
            break
        }
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
        activeHit = .none
        pressBackT = 0; pressReplayT = 0; pressPauseT = 0; pressCopyT = 0
        pressAllowT = 0; pressDenyT = 0; pressSendT = 0; pressLatestT = 0
    }

    private func toggleLabVoiceCapture() {
        if labVoiceState == "listening" || labVoiceState == "opening" {
            let ep = labVoiceEpoch
            Task { @MainActor in
                if let res = try? await self.labVoiceHost.dictationFinish(epoch: ep > 0 ? ep : nil, heldMs: nil, voiceStyle: "code", noiseFloorRms: nil),
                   let dict = res.dictation,
                   let text = dict["text"] as? String,
                   !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                {
                    self.appendUserAndStreamReply(text)
                }
                self.labVoiceState = "idle"
                self.labVoiceEpoch = 0
                self.labVoiceEnergy = 0
            }
        } else if labVoiceState == "idle" {
            labVoiceState = "opening"
            Task { @MainActor in
                do {
                    let started = try await self.labVoiceHost.dictationStart(
                        requestedEpoch: nil,
                        gesture: "tap",
                        language: "en",
                        voiceStyle: "code",
                        audioCues: false,
                        repoTerms: nil,
                        workspacePaths: nil,
                        modelIdOverride: nil
                    )
                    self.labVoiceEpoch = started.epoch
                    self.labVoiceState = "listening"
                } catch {
                    self.labVoiceState = "idle"
                    self.labVoiceEpoch = 0
                }
            }
        }
    }

    @objc private func handleComposerChanged() {
        composerText = composerField.text ?? ""
    }

    func textFieldDidBeginEditing(_ textField: UITextField) {
        isComposerFocused = true
    }

    func textFieldDidEndEditing(_ textField: UITextField) {
        isComposerFocused = false
    }

    func textFieldShouldReturn(_ textField: UITextField) -> Bool {
        let trimmed = composerText.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty {
            composerText = ""
            textField.text = ""
            appendUserAndStreamReply(trimmed)
        }
        textField.resignFirstResponder()
        return true
    }

    @objc private func handleKbWillChange(_ note: Notification) {
        guard let frame = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect else { return }
        let local = view.convert(frame, from: nil)
        keyboardHeight = max(0, view.bounds.height - local.minY)
        updateComposerFrame()
    }

    @objc private func handleKbWillHide(_ note: Notification) {
        keyboardHeight = 0
        updateComposerFrame()
    }

    private func updateComposerFrame() {
        let vw = view.bounds.width
        let vh = view.bounds.height
        let bottomInset = max(view.safeAreaInsets.bottom, 10)
        let barBottom = vh - (keyboardHeight > 0 ? keyboardHeight + 8 : bottomInset + 6)
        let barY = barBottom - 52
        hitComposerInputRect = CGRect(x: 16, y: barY + 5, width: vw - 108, height: 42)
        composerField.frame = hitComposerInputRect
    }

    // MARK: - MTKViewDelegate (Single-Pass Instanced Render Loop)

    func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) {}

    private func stepSpring(_ pos: inout Float, _ vel: inout Float, target: Float, k: Float = 320, c: Float = 28, dt: Float) {
        let r = cui3d_bridge_spring_step(pos, vel, target, k, c, dt)
        pos = r.pos
        vel = r.vel
    }

    func draw(in mtkView: MTKView) {
        guard let dev = device,
              let queue = commandQueue,
              let atlas,
              let bgPipeline,
              let slabPipeline,
              let glyphPipeline,
              let slabBuffer,
              let glyphBuffer,
              let rpd = mtkView.currentRenderPassDescriptor,
              let drawable = mtkView.currentDrawable,
              let cmd = queue.makeCommandBuffer(),
              let enc = cmd.makeRenderCommandEncoder(descriptor: rpd)
        else { return }

        let now = CACurrentMediaTime()
        let rawDt = Float(max(min(now - lastFrameTime, 0.05), 0.001))
        lastFrameTime = now
        let elapsed = Float(now - startTime)
        smoothedFps = smoothedFps * 0.90 + (1.0 / rawDt) * 0.10

        let vw = Float(max(view.bounds.width, 1))
        let vh = Float(max(view.bounds.height, 1))
        let dpr = Float(atlas.dpr)
        let topSafe = Float(max(view.safeAreaInsets.top, 44))
        let bottomSafe = Float(max(view.safeAreaInsets.bottom, 12))
        let kb = Float(keyboardHeight)

        // Advance active streaming card tokens (~38 tok/s bursty cadence)
        var anyStreaming = false
        if !streamPaused {
            for i in cards.indices where cards[i].isStreaming {
                anyStreaming = true
                if now >= nextTokenAt {
                    let prev = cards[i].revealedTokens
                    if prev < cards[i].tokens.count {
                        cards[i].revealedTokens = prev + 1
                        cards[i].tokenTimes.append(now)
                        let tok = cards[i].tokens[prev]
                        let jitter: Double = tok.isNewline ? 0.085 : (tok.text.trimmingCharacters(in: .whitespaces).isEmpty ? 0.008 : 0.036)
                        nextTokenAt = now + jitter
                    } else {
                        cards[i].isStreaming = false
                    }
                }
            }
        }

        // Step Coax damped springs
        stepSpring(&diffExpandAnim, &diffExpandVel, target: diffExpanded ? 1.0 : 0.0, k: 250, c: 26, dt: rawDt)
        stepSpring(&pressBack, &pressBackV, target: pressBackT, dt: rawDt)
        stepSpring(&pressReplay, &pressReplayV, target: pressReplayT, dt: rawDt)
        stepSpring(&pressPause, &pressPauseV, target: pressPauseT, dt: rawDt)
        stepSpring(&pressCopy, &pressCopyV, target: pressCopyT, dt: rawDt)
        stepSpring(&pressAllow, &pressAllowV, target: pressAllowT, dt: rawDt)
        stepSpring(&pressDeny, &pressDenyV, target: pressDenyT, dt: rawDt)
        stepSpring(&pressSend, &pressSendV, target: pressSendT, dt: rawDt)
        stepSpring(&pressLatest, &pressLatestV, target: pressLatestT, dt: rawDt)

        var copySweep: Float = 0
        if let ct = copiedAt {
            let dtc = Float(now - ct)
            if dtc < 0.45 { copySweep = dtc / 0.45 }
            if dtc < 1.65 {
                copyMorph = min(1.0, copyMorph + rawDt * 8.0)
            } else {
                copyMorph = max(0.0, copyMorph - rawDt * 6.0)
                if copyMorph <= 0.01 { copiedAt = nil; copyMorph = 0 }
            }
        }

        // Populate instance buffers directly (zero heap allocations per glyph!)
        let slabPtr = slabBuffer.contents().bindMemory(to: SlabInstance.self, capacity: maxSlabs)
        let glyphPtr = glyphBuffer.contents().bindMemory(to: GlyphInstance.self, capacity: maxGlyphs)
        var sCount = 0
        var gCount = 0

        let fullClip = SIMD4<Float>(0, 0, vw, vh)
        let headerBottom = topSafe + 54
        let composerTop = vh - (kb > 0 ? kb + 8 : bottomSafe + 6) - 52
        let scrollClip = SIMD4<Float>(0, headerBottom, vw, composerTop - 6)
        let scrollVisH = max(scrollClip.w - scrollClip.y, 120)

        @inline(__always) func pushSlab(
            x: Float, y: Float, w: Float, h: Float,
            clip: SIMD4<Float>,
            fill: SIMD4<Float>,
            accent: SIMD4<Float>,
            radius: Float = 14,
            bevel: Float = 0.85,
            press: Float = 0,
            kind: Float = 0,
            morph: Float = 0,
            sheen: Float = 0,
            border: Float = -1,
            ringProg: Float = 0.72
        ) {
            guard sCount < maxSlabs else { return }
            slabPtr[sCount] = SlabInstance(
                rect: SIMD4<Float>(x, y, w, h),
                clipRect: clip,
                fillColor: fill,
                accentColor: accent,
                params: SIMD4<Float>(radius, bevel, press, kind),
                extra: SIMD4<Float>(morph, sheen, border, ringProg)
            )
            sCount += 1
        }

        @inline(__always) func pushText(
            _ text: String,
            x: Float,
            baselineY: Float,
            style: Cui3dGlyphAtlas.Style,
            color: SIMD4<Float>,
            clip: SIMD4<Float>
        ) {
            let snappedBaseY = (baselineY * dpr).rounded() / dpr
            var cx = x
            for sc in text.unicodeScalars {
                let e = atlas.entry(for: sc, style: style)
                if e.sizePt.x > 0 && gCount < maxGlyphs {
                    let gx = ((cx + e.bearingPt.x) * dpr).rounded() / dpr
                    let gy = snappedBaseY - e.bearingPt.y
                    glyphPtr[gCount] = GlyphInstance(
                        dstRect: SIMD4<Float>(gx, gy, e.sizePt.x, e.sizePt.y),
                        uvRect: e.uvRect,
                        color: color,
                        clipRect: clip
                    )
                    gCount += 1
                }
                cx += e.advancePt
            }
        }

        // Compute section heights for Coax Fenwick VList prefix calculation!
        let cardX: Float = 16
        let cardW: Float = max(vw - 32, 220)
        for i in cards.indices {
            ensureCardLayout(&cards[i], maxWidth: cardW)
        }
        let gap: Float = 14
        let diffH: Float = 48 + diffExpandAnim * 116
        let codeH: Float = 132
        let approvalH: Float = 114
        let voiceH: Float = 86

        var sectionHeights: [Int64] = []
        for c in cards { sectionHeights.append(Int64(ceil(c.contentHeight + gap))) }
        sectionHeights.append(Int64(ceil(diffH + gap)))
        sectionHeights.append(Int64(ceil(codeH + gap)))
        sectionHeights.append(Int64(ceil(approvalH + gap)))
        sectionHeights.append(Int64(ceil(voiceH + 24)))

        let totalContentH = Float(cui3d_bridge_vlist_prefix(sectionHeights, sectionHeights.count, Int64(sectionHeights.count)))
        maxScrollY = max(0, totalContentH - scrollVisH)
        lastVisibleStart = Int(cui3d_bridge_vlist_first_visible(sectionHeights, sectionHeights.count, Int64(max(0, scrollY))))

        if !isDraggingScroll {
            if scrollToBottomActive || (isFollowingTail && anyStreaming && cards.count > 1) {
                let diff = maxScrollY - scrollY
                if abs(diff) < 0.5 {
                    scrollY = maxScrollY
                    scrollVel = 0
                    scrollToBottomActive = false
                } else {
                    scrollY += diff * min(rawDt * 12.0, 1.0)
                }
            } else {
                scrollY += scrollVel * rawDt
                scrollVel *= pow(0.05, rawDt)
                if scrollY < 0 { scrollY += (0 - scrollY) * min(rawDt * 14, 1); scrollVel *= 0.6 }
                if scrollY > maxScrollY { scrollY += (maxScrollY - scrollY) * min(rawDt * 14, 1); scrollVel *= 0.6 }
            }
        }

        // Reset hit rects each frame (outside clip means unreachable)
        hitReplayRect = .zero; hitPauseRect = .zero; hitDiffToggleRect = .zero
        hitCopyRect = .zero; hitAllowRect = .zero; hitDenyRect = .zero; hitResetApprovalRect = .zero
        hitVoiceCardRect = .zero
        for b in 0..<16 {
            let tgt = labVoiceState == "listening" ? labVoiceBarsTarget[b] : 0
            labVoiceBarsSmooth[b] += (tgt - labVoiceBarsSmooth[b]) * min(rawDt * 18.0, 1.0)
        }

        // Render Scrollable 3D Showcase Cards
        var curY: Float = headerBottom + 10 - scrollY

        // 1. Live GPU Streaming Message Cards
        for i in cards.indices {
            let card = cards[i]
            let ch = card.contentHeight
            let cardTop = curY
            curY += ch + gap

            if cardTop + ch < scrollClip.y - 20 || cardTop > scrollClip.w + 20 { continue }

            pushSlab(
                x: cardX, y: cardTop, w: cardW, h: ch,
                clip: scrollClip,
                fill: card.isUser ? cCardUser : cCard,
                accent: card.isUser ? cIce : cAccent,
                radius: 16, bevel: 0.9, kind: 0, border: card.isStreaming ? 0.56 : 0.24
            )

            // Status RingGlyph + label
            if !card.isUser {
                pushSlab(
                    x: cardX + 12, y: cardTop + 11, w: 14, h: 14,
                    clip: scrollClip, fill: cWell,
                    accent: card.isStreaming ? cAccent : cOk,
                    kind: 3, morph: elapsed * (card.isStreaming ? 4.4 : 0.0),
                    ringProg: card.isStreaming ? 0.62 : 1.0
                )
            }
            pushText(
                card.label,
                x: cardX + (card.isUser ? 14 : 32),
                baselineY: cardTop + 22,
                style: .sansSmall,
                color: card.isUser ? cIce : cMuted,
                clip: scrollClip
            )

            // Live tok/s telemetry on right side of first streaming card
            if !card.isUser {
                let dtStream = Float(max(now - card.streamStart, 0.05))
                let tps = card.revealedTokens > 0 ? Int(min(999, Float(card.revealedTokens) / dtStream)) : 0
                let stat = card.isStreaming ? "\(card.revealedTokens)/\(card.tokens.count) tok · \(tps)/s" : "\(card.tokens.count) tok · done"
                let sw = atlas.measureWidth(stat, style: .monoStat)
                pushText(stat, x: cardX + cardW - 14 - sw, baselineY: cardTop + 22, style: .monoStat, color: card.isStreaming ? cAccent : cOk, clip: scrollClip)
            }

            // Inline code pill backgrounds (pure opacity fade-in, zero vertical motion)
            for pr in card.pillRects where pr.tokenIndex < card.revealedTokens {
                let arrMs = Float((now - card.tokenTimes[pr.tokenIndex]) * 1000.0)
                let a = cui3d_bridge_stream_token_alpha(arrMs)
                pushSlab(
                    x: cardX + pr.rect.x, y: cardTop + pr.rect.y, w: pr.rect.z, h: pr.rect.w,
                    clip: scrollClip,
                    fill: SIMD4<Float>(0.016, 0.028, 0.042, 0.95 * a),
                    accent: SIMD4<Float>(cAccent.x, cAccent.y, cAccent.z, a),
                    radius: 5, kind: 6, border: 0.42 * a
                )
            }

            // Streamed glyphs — ONE instanced draw call, pixel-snapped baselines, pure opacity fade-in!
            var cursorX: Float = cardX + 14
            var cursorY: Float = cardTop + 44
            for pg in card.placed where pg.tokenIndex < card.revealedTokens {
                let e = atlas.entry(for: pg.scalar, style: pg.style)
                let arrMs = Float((now - card.tokenTimes[pg.tokenIndex]) * 1000.0)
                let alpha = cui3d_bridge_stream_token_alpha(arrMs)
                let snappedBaseY = ((cardTop + pg.y) * dpr).rounded() / dpr
                let gx = ((cardX + pg.x + e.bearingPt.x) * dpr).rounded() / dpr
                let gy = snappedBaseY - e.bearingPt.y
                if e.sizePt.x > 0 && gCount < maxGlyphs {
                    glyphPtr[gCount] = GlyphInstance(
                        dstRect: SIMD4<Float>(gx, gy, e.sizePt.x, e.sizePt.y),
                        uvRect: e.uvRect,
                        color: SIMD4<Float>(pg.color.x, pg.color.y, pg.color.z, pg.color.w * alpha),
                        clipRect: scrollClip
                    )
                    gCount += 1
                }
                cursorX = cardX + pg.x + e.advancePt
                cursorY = snappedBaseY
            }

            // Glowing phosphor cursor beam while streaming
            if card.isStreaming {
                let pulse = 0.55 + 0.45 * sin(elapsed * 9.0)
                pushSlab(
                    x: cursorX + 1.5, y: cursorY - 12.5, w: 3.2, h: 16.0,
                    clip: scrollClip,
                    fill: SIMD4<Float>(cAccent.x, cAccent.y, cAccent.z, pulse),
                    accent: cIce, radius: 1.5, kind: 6, border: 0.0
                )
            }

            // Replay / Pause controls inside primary streaming card footer
            if i == 0 && !card.isUser {
                let by = cardTop + ch - 34
                let rw: Float = 72
                let pw: Float = 66
                pushSlab(
                    x: cardX + 12, y: by, w: rw, h: 25,
                    clip: scrollClip, fill: cBtnPrim, accent: cAccent,
                    radius: 8, press: pressReplay, kind: 2, border: 0.65
                )
                pushText("Replay", x: cardX + 12 + (rw - atlas.measureWidth("Replay", style: .sansSmall)) * 0.5, baselineY: by + 16.5, style: .sansSmall, color: cIce, clip: scrollClip)
                hitReplayRect = CGRect(x: CGFloat(cardX + 12), y: CGFloat(by), width: CGFloat(rw), height: 25)

                let pLabel = streamPaused ? "Resume" : "Pause"
                let px = cardX + 12 + rw + 8
                pushSlab(
                    x: px, y: by, w: pw, h: 25,
                    clip: scrollClip, fill: cBtn, accent: cAccent,
                    radius: 8, press: pressPause, kind: 2, border: 0.34
                )
                pushText(pLabel, x: px + (pw - atlas.measureWidth(pLabel, style: .sansSmall)) * 0.5, baselineY: by + 16.5, style: .sansSmall, color: cInk, clip: scrollClip)
                hitPauseRect = CGRect(x: CGFloat(px), y: CGFloat(by), width: CGFloat(pw), height: 25)
            }
        }

        // 2. Expandable 3D Tool Call & Diff Card
        let diffTop = curY
        curY += diffH + gap
        if diffTop + diffH >= scrollClip.y - 20 && diffTop <= scrollClip.w + 20 {
            pushSlab(
                x: cardX, y: diffTop, w: cardW, h: diffH,
                clip: scrollClip, fill: cCard, accent: cAccent,
                radius: 16, bevel: 0.9, kind: 0, border: 0.28
            )
            pushSlab(
                x: cardX + 12, y: diffTop + 16, w: 14, h: 14,
                clip: scrollClip, fill: cWell, accent: cOk,
                kind: 3, ringProg: 1.0
            )
            pushText("Edit · ui3d/motion.coax", x: cardX + 34, baselineY: diffTop + 28, style: .sansBold, color: cInk, clip: scrollClip)
            let diffStat = "+2  -1  \(diffExpanded ? "[-]" : "[+]")"
            pushText(diffStat, x: cardX + cardW - 14 - atlas.measureWidth(diffStat, style: .monoStat), baselineY: diffTop + 28, style: .monoStat, color: cAccent, clip: scrollClip)
            hitDiffToggleRect = CGRect(x: CGFloat(cardX), y: CGFloat(diffTop), width: CGFloat(cardW), height: 46)

            if diffExpandAnim > 0.12 {
                let da = min(1.0, (diffExpandAnim - 0.12) / 0.88)
                let wellClip = SIMD4<Float>(scrollClip.x, max(scrollClip.y, diffTop + 44), scrollClip.z, min(scrollClip.w, diffTop + diffH - 8))
                pushSlab(
                    x: cardX + 12, y: diffTop + 46, w: cardW - 24, h: 106,
                    clip: wellClip, fill: cWell, accent: cAccent, radius: 10, kind: 1, border: 0.22 * da
                )
                let diffLines: [(String, SIMD4<Float>, SIMD4<Float>?)] = [
                    ("  fn quantize(x: f32, dpr: f32) {", cMuted, nil),
                    ("-   return x;", cAlert, SIMD4<Float>(0.24, 0.05, 0.06, 0.55 * da)),
                    ("+   if x < 0.05 && x > -0.05 { return 0.0; }", cOk, SIMD4<Float>(0.05, 0.20, 0.10, 0.55 * da)),
                    ("+   return round(x * dpr) / dpr;", cOk, SIMD4<Float>(0.05, 0.20, 0.10, 0.55 * da)),
                    ("  }", cMuted, nil)
                ]
                for (li, row) in diffLines.enumerated() {
                    let ly = diffTop + 56 + Float(li) * 18.5
                    if let bg = row.2 {
                        pushSlab(x: cardX + 16, y: ly - 3, w: cardW - 32, h: 17, clip: wellClip, fill: bg, accent: row.1, radius: 4, kind: 6, border: 0)
                        pushSlab(x: cardX + 16, y: ly - 3, w: 2.5, h: 17, clip: wellClip, fill: row.1, accent: row.1, radius: 1, kind: 6, border: 0)
                    }
                    pushText(row.0, x: cardX + 24, baselineY: ly + 10, style: .monoStat, color: SIMD4<Float>(row.1.x, row.1.y, row.1.z, row.1.w * da), clip: wellClip)
                }
            }
        }

        // 3. Recessed 3D Code Block + SDF Copy→Checkmark Morph
        let codeTop = curY
        curY += codeH + gap
        if codeTop + codeH >= scrollClip.y - 20 && codeTop <= scrollClip.w + 20 {
            pushSlab(
                x: cardX, y: codeTop, w: cardW, h: codeH,
                clip: scrollClip, fill: cCard, accent: cAccent,
                radius: 16, bevel: 0.9, kind: 0, sheen: copySweep, border: 0.28 + 0.45 * copyMorph
            )
            pushText("coalesce-ui3d-demo.coax", x: cardX + 14, baselineY: codeTop + 24, style: .monoBold, color: cIce, clip: scrollClip)

            let copyBtnX = cardX + cardW - 86
            pushSlab(
                x: copyBtnX, y: codeTop + 9, w: 74, h: 24,
                clip: scrollClip, fill: cBtn, accent: copyMorph > 0.2 ? cOk : cAccent,
                radius: 7, press: pressCopy, kind: 2, border: 0.45 + 0.4 * copyMorph
            )
            pushSlab(
                x: copyBtnX + 6, y: codeTop + 14, w: 14, h: 14,
                clip: scrollClip, fill: cMuted, accent: cOk,
                kind: 4, morph: copyMorph
            )
            pushText(copyMorph > 0.4 ? "Copied" : "Copy", x: copyBtnX + 24, baselineY: codeTop + 24.5, style: .monoStat, color: copyMorph > 0.4 ? cOk : cInk, clip: scrollClip)
            hitCopyRect = CGRect(x: CGFloat(copyBtnX), y: CGFloat(codeTop + 9), width: 74, height: 24)

            let wellClip = SIMD4<Float>(
                max(scrollClip.x, cardX + 16),
                max(scrollClip.y, codeTop + 38),
                min(scrollClip.z, cardX + cardW - 16),
                min(scrollClip.w, codeTop + 120)
            )
            pushSlab(x: cardX + 12, y: codeTop + 38, w: cardW - 24, h: 82, clip: scrollClip, fill: cWell, accent: cAccent, radius: 10, kind: 1, border: 0.22)
            pushText("#authority  #export_c", x: cardX + 22, baselineY: codeTop + 57, style: .monoStat, color: cAccent, clip: wellClip)
            pushText("cui3d_token_lift :: (age: f32, dpr: f32) -> f32", x: cardX + 22, baselineY: codeTop + 76, style: .monoStat, color: cInk, clip: wellClip)
            pushText("  a := cui3d_stream_token_alpha(age);", x: cardX + 22, baselineY: codeTop + 94, style: .monoStat, color: cMuted, clip: wellClip)
            pushText("  return cui3d_quantize_shift((1 - a) * 5, dpr);", x: cardX + 22, baselineY: codeTop + 111, style: .monoStat, color: cOk, clip: wellClip)
        }

        // 4. Race-Safe 3D Approval Card (Coax cui3d_admit_approval)
        let appTop = curY
        curY += approvalH + gap
        if appTop + approvalH >= scrollClip.y - 20 && appTop <= scrollClip.w + 20 {
            let ringCol = approvalState == 0 ? cWarn : (approvalState == 1 ? cOk : cAlert)
            pushSlab(
                x: cardX, y: appTop, w: cardW, h: approvalH,
                clip: scrollClip, fill: cCard, accent: ringCol,
                radius: 16, bevel: 0.9, kind: 0, border: 0.34
            )
            pushSlab(
                x: cardX + 12, y: appTop + 13, w: 14, h: 14,
                clip: scrollClip, fill: cWell, accent: ringCol,
                kind: 3, morph: elapsed * (approvalState == 0 ? 2.2 : 0),
                ringProg: approvalState == 0 ? 0.68 : 1.0
            )
            let stateLabel = approvalState == 0 ? "Approval required" : (approvalState == 1 ? "Allowed (locked)" : "Denied (locked)")
            pushText(stateLabel, x: cardX + 34, baselineY: appTop + 24, style: .sansBold, color: cInk, clip: scrollClip)

            pushSlab(x: cardX + 12, y: appTop + 34, w: cardW - 24, h: 28, clip: scrollClip, fill: cWell, accent: cAccent, radius: 8, kind: 1, border: 0.18)
            pushText("$ git push origin HEAD:main", x: cardX + 22, baselineY: appTop + 52, style: .monoStat, color: cIce, clip: scrollClip)

            let by = appTop + 70
            if approvalState == 0 {
                let bw = (cardW - 34) * 0.5
                pushSlab(x: cardX + 12, y: by, w: bw, h: 32, clip: scrollClip, fill: cBtnPrim, accent: cOk, radius: 9, press: pressAllow, kind: 2, border: 0.60)
                pushText("Allow", x: cardX + 12 + (bw - atlas.measureWidth("Allow", style: .sansButton)) * 0.5, baselineY: by + 20.5, style: .sansButton, color: cOk, clip: scrollClip)
                hitAllowRect = CGRect(x: CGFloat(cardX + 12), y: CGFloat(by), width: CGFloat(bw), height: 32)

                let dx = cardX + 22 + bw
                pushSlab(x: dx, y: by, w: bw, h: 32, clip: scrollClip, fill: cBtnDanger, accent: cAlert, radius: 9, press: pressDeny, kind: 2, border: 0.55)
                pushText("Deny", x: dx + (bw - atlas.measureWidth("Deny", style: .sansButton)) * 0.5, baselineY: by + 20.5, style: .sansButton, color: cAlert, clip: scrollClip)
                hitDenyRect = CGRect(x: CGFloat(dx), y: CGFloat(by), width: CGFloat(bw), height: 32)
            } else {
                pushSlab(x: cardX + 12, y: by, w: 92, h: 30, clip: scrollClip, fill: cBtn, accent: cAccent, radius: 8, kind: 2, border: 0.36)
                pushText("Reset demo", x: cardX + 23, baselineY: by + 19, style: .sansSmall, color: cInk, clip: scrollClip)
                hitResetApprovalRect = CGRect(x: CGFloat(cardX + 12), y: CGFloat(by), width: 92, height: 30)
            }
        }

        // 5. Live 120 Hz Voice Waveform Telemetry Ribbon (Epic #15077 — interactive live mic tap!)
        let voiceTop = curY
        if voiceTop + voiceH >= scrollClip.y - 20 && voiceTop <= scrollClip.w + 20 {
            let isLive = (labVoiceState != "idle")
            pushSlab(x: cardX, y: voiceTop, w: cardW, h: voiceH, clip: scrollClip, fill: cCard, accent: isLive ? cOk : cAccent, radius: 16, bevel: 0.9, kind: 0, border: isLive ? 0.55 : 0.25)
            let vTitle = labVoiceState == "listening" ? "Listening · Tap to transcribe" : (labVoiceState == "transcribing" ? "Decoding · On-device" : "Native Voice · 120 Hz Ribbon")
            pushText(vTitle, x: cardX + 14, baselineY: voiceTop + 22, style: .sansBold, color: cInk, clip: scrollClip)
            let vRight = isLive ? "LIVE · GPU" : "Tap to test · GPU"
            pushText(vRight, x: cardX + cardW - 14 - atlas.measureWidth(vRight, style: .monoStat), baselineY: voiceTop + 22, style: .monoStat, color: isLive ? cOk : cAccent, clip: scrollClip)
            pushSlab(
                x: cardX + 12, y: voiceTop + 32, w: cardW - 24, h: 42,
                clip: scrollClip, fill: cWell, accent: cAccent, radius: 10, kind: 5,
                morph: isLive ? 0.88 : (anyStreaming ? 0.82 : 0.46), border: 0.20
            )
            hitVoiceCardRect = CGRect(x: CGFloat(cardX), y: CGFloat(voiceTop), width: CGFloat(cardW), height: CGFloat(voiceH))
        }

        // Sticky Top Header Bar
        pushSlab(x: 0, y: 0, w: vw, h: headerBottom, clip: fullClip, fill: SIMD4<Float>(0, 0, 0, 0.82), accent: cAccent, radius: 0, bevel: 0, kind: 6, border: 0)
        pushSlab(x: 0, y: headerBottom - 1, w: vw, h: 1, clip: fullClip, fill: SIMD4<Float>(cAccent.x, cAccent.y, cAccent.z, 0.22), accent: cAccent, radius: 0, kind: 6, border: 0)

        let backW: Float = 72
        let backY = topSafe + 8
        pushSlab(x: 16, y: backY, w: backW, h: 34, clip: fullClip, fill: cBtn, accent: cAccent, radius: 10, press: pressBack, kind: 2, border: 0.45)
        pushSlab(x: 24, y: backY + 10, w: 14, h: 14, clip: fullClip, fill: cAccent, accent: cIce, kind: 7, morph: 1.0)
        pushText("Pair", x: 42, baselineY: backY + 21.5, style: .sansButton, color: cInk, clip: fullClip)
        hitBackRect = CGRect(x: 16, y: CGFloat(backY), width: CGFloat(backW), height: 34)

        pushText("3D UI Lab", x: 100, baselineY: backY + 22.5, style: .sansTitle, color: cInk, clip: fullClip)

        let hudStat = "\(Int(min(120, max(1, smoothedFps))))fps · \(atlas.glyphCount)g"
        let statW = atlas.measureWidth(hudStat, style: .monoStat)
        pushSlab(x: vw - 16 - statW - 14, y: backY + 6, w: statW + 14, h: 22, clip: fullClip, fill: cWell, accent: cAccent, radius: 6, kind: 6, border: 0.36)
        pushText(hudStat, x: vw - 16 - statW - 7, baselineY: backY + 20.5, style: .monoStat, color: cAccent, clip: fullClip)

        // Optional "↓ Latest" floating pill when reader manually scrolled up
        if !isFollowingTail {
            let lw: Float = 92
            let lx = (vw - lw) * 0.5
            let ly = composerTop - 40
            pushSlab(x: lx, y: ly, w: lw, h: 28, clip: fullClip, fill: cBtnPrim, accent: cAccent, radius: 14, press: pressLatest, kind: 2, border: 0.72)
            pushText("↓ Latest", x: lx + (lw - atlas.measureWidth("↓ Latest", style: .sansSmall)) * 0.5, baselineY: ly + 18, style: .sansSmall, color: cIce, clip: fullClip)
            hitLatestRect = CGRect(x: CGFloat(lx), y: CGFloat(ly), width: CGFloat(lw), height: 28)
        } else {
            hitLatestRect = .zero
        }

        // Bottom Pinned 3D Composer Bar (transparent native UITextField overlaid 1:1!)
        pushSlab(x: 0, y: composerTop - 8, w: vw, h: vh - (composerTop - 8), clip: fullClip, fill: SIMD4<Float>(0, 0, 0, 0.86), accent: cAccent, radius: 0, kind: 6, border: 0)
        pushSlab(
            x: 16, y: composerTop + 2, w: vw - 108, h: 42,
            clip: fullClip, fill: cWell, accent: cAccent,
            radius: 12, kind: 1, border: isComposerFocused ? 0.75 : 0.28
        )
        let shown = composerText.isEmpty ? "Type a prompt to stream..." : (composerText.count > 28 ? "…" + String(composerText.suffix(27)) : composerText)
        pushText(shown, x: 28, baselineY: composerTop + 28, style: .sansBody, color: composerText.isEmpty ? cMuted : cInk, clip: SIMD4<Float>(24, composerTop, vw - 100, composerTop + 46))
        if isComposerFocused && sin(elapsed * 6.5) > 0 {
            let cx = 28 + (composerText.isEmpty ? 0 : atlas.measureWidth(shown, style: .sansBody)) + 2
            pushSlab(x: min(cx, vw - 100), y: composerTop + 14, w: 1.8, h: 18, clip: fullClip, fill: cAccent, accent: cIce, radius: 1, kind: 6, border: 0)
        }

        let sendX = vw - 84
        pushSlab(x: sendX, y: composerTop + 2, w: 68, h: 42, clip: fullClip, fill: cBtnPrim, accent: cAccent, radius: 12, press: pressSend, kind: 2, border: 0.68)
        pushText("Send", x: sendX + (68 - atlas.measureWidth("Send", style: .sansButton)) * 0.5, baselineY: composerTop + 28, style: .sansButton, color: cIce, clip: fullClip)
        hitSendRect = CGRect(x: CGFloat(sendX), y: CGFloat(composerTop + 2), width: 68, height: 42)
        hitComposerInputRect = CGRect(x: 16, y: CGFloat(composerTop + 2), width: CGFloat(vw - 108), height: 42)

        lastSlabCount = sCount
        lastGlyphCount = gCount

        let useLiveBars = (labVoiceState == "listening")
        var uniforms = Uniforms(
            viewportPt: SIMD2<Float>(vw, vh),
            time: elapsed,
            reducedMotion: reducedMotion ? 1.0 : 0.0,
            accentR: cAccent.x,
            accentG: cAccent.y,
            accentB: cAccent.z,
            voiceEnergy: useLiveBars ? max(0.25, labVoiceEnergy) : (anyStreaming ? 0.25 : 0.05),
            voiceBars0: useLiveBars ? SIMD4<Float>(labVoiceBarsSmooth[0], labVoiceBarsSmooth[1], labVoiceBarsSmooth[2], labVoiceBarsSmooth[3]) : SIMD4<Float>(-1, -1, -1, -1),
            voiceBars1: useLiveBars ? SIMD4<Float>(labVoiceBarsSmooth[4], labVoiceBarsSmooth[5], labVoiceBarsSmooth[6], labVoiceBarsSmooth[7]) : SIMD4<Float>(-1, -1, -1, -1),
            voiceBars2: useLiveBars ? SIMD4<Float>(labVoiceBarsSmooth[8], labVoiceBarsSmooth[9], labVoiceBarsSmooth[10], labVoiceBarsSmooth[11]) : SIMD4<Float>(-1, -1, -1, -1),
            voiceBars3: useLiveBars ? SIMD4<Float>(labVoiceBarsSmooth[12], labVoiceBarsSmooth[13], labVoiceBarsSmooth[14], labVoiceBarsSmooth[15]) : SIMD4<Float>(-1, -1, -1, -1)
        )

        // Pass 1: Background grid
        enc.setRenderPipelineState(bgPipeline)
        enc.setFragmentBytes(&uniforms, length: MemoryLayout<Uniforms>.stride, index: 0)
        enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)

        // Pass 2: ALL 3D beveled slabs in ONE instanced draw call
        if sCount > 0 {
            enc.setRenderPipelineState(slabPipeline)
            enc.setVertexBytes(&uniforms, length: MemoryLayout<Uniforms>.stride, index: 0)
            enc.setVertexBuffer(slabBuffer, offset: 0, index: 1)
            enc.setFragmentBytes(&uniforms, length: MemoryLayout<Uniforms>.stride, index: 0)
            enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6, instanceCount: sCount)
        }

        // Pass 3: ALL text glyphs in ONE instanced draw call from persistent atlas
        if gCount > 0 {
            enc.setRenderPipelineState(glyphPipeline)
            enc.setVertexBytes(&uniforms, length: MemoryLayout<Uniforms>.stride, index: 0)
            enc.setVertexBuffer(glyphBuffer, offset: 0, index: 1)
            enc.setFragmentTexture(atlas.texture, index: 0)
            enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6, instanceCount: gCount)
        }

        enc.endEncoding()
        cmd.present(drawable)
        cmd.commit()
    }
}
