import AppKit
import CoreGraphics
import Foundation
import ImageIO
import Metal
import MetalKit
import UniformTypeIdentifiers

// MARK: - Zero-Draw Airlock Field Editor (Suppresses AppKit's Rogue Native Caret & Selection)

@MainActor
final class AirlockFieldEditor: NSTextView {
    override var shouldDrawInsertionPoint: Bool { false }

    override func didAddSubview(_ subview: NSView) {
        super.didAddSubview(subview)
        // Suppress macOS 14+ NSTextInsertionIndicator & selection highlight subviews; Metal draws them.
        subview.isHidden = true
        subview.alphaValue = 0
    }

    override func layout() {
        super.layout()
        for sv in subviews {
            sv.isHidden = true
            sv.alphaValue = 0
        }
    }

    override func drawInsertionPoint(in rect: NSRect, color: NSColor, turnedOn flag: Bool) {
        // Intentionally empty: Metal Pass 2 renders the single pixel-snapped GPU caret.
    }

    override func updateInsertionPointStateAndRestartTimer(_ restartFlag: Bool) {
        // Keep selection geometry updated without starting AppKit's native blink timer/draw.
        super.updateInsertionPointStateAndRestartTimer(false)
    }

    override func drawBackground(in rect: NSRect) {
        // Intentionally empty: Metal Pass 2 renders both recessed well & selection slabs.
    }

    override func draw(_ dirtyRect: NSRect) {
        // Intentionally empty: 100% of text, selection, and caret pixels come from Metal!
    }

    func configureForPureGpu(font: NSFont) {
        isFieldEditor = true
        drawsBackground = false
        backgroundColor = .clear
        textColor = .clear
        insertionPointColor = .clear
        isRichText = false
        importsGraphics = false
        allowsUndo = true
        isAutomaticQuoteSubstitutionEnabled = false
        isAutomaticDashSubstitutionEnabled = false
        self.font = font
        textContainerInset = .zero
        textContainer?.lineFragmentPadding = 0
        selectedTextAttributes = [
            .foregroundColor: NSColor.clear,
            .backgroundColor: NSColor.clear
        ]
        markedTextAttributes = [
            .foregroundColor: NSColor.clear,
            .backgroundColor: NSColor.clear
        ]
    }
}

@MainActor
final class AirlockTextFieldCell: NSTextFieldCell {
    weak var customEditor: AirlockFieldEditor?

    override func fieldEditor(for controlView: NSView) -> NSTextView? {
        customEditor
    }

    override func draw(withFrame cellFrame: NSRect, in controlView: NSView) {
        // Intentionally empty: Metal renders all unfocused and focused glyphs.
    }

    override func drawInterior(withFrame cellFrame: NSRect, in controlView: NSView) {
        // Intentionally empty.
    }
}

// MARK: - Flipped AppKit Container + MTKView + Native NSTextField InputAirlock

@MainActor
final class PureGpuDesktopView: NSView, MTKViewDelegate, NSTextFieldDelegate {
    override var isFlipped: Bool { true }
    override var acceptsFirstResponder: Bool { true }

    let engine: PureGpuDesktopEngine
    let metalView: MTKView
    let composerField = NSTextField()
    let airlockEditor = AirlockFieldEditor(frame: .zero)
    private var lastFrameTimestamp: CFTimeInterval = CACurrentMediaTime()
    private var trackingAreaRef: NSTrackingArea?

    init?(frame frameRect: NSRect, dpr: CGFloat) {
        guard let eng = PureGpuDesktopEngine(dpr: dpr) else { return nil }
        self.engine = eng
        self.metalView = MTKView(frame: NSRect(origin: .zero, size: frameRect.size), device: eng.device)
        super.init(frame: frameRect)

        wantsLayer = true
        layer?.backgroundColor = NSColor.black.cgColor

        metalView.autoresizingMask = [.width, .height]
        metalView.colorPixelFormat = .bgra8Unorm
        metalView.clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 1)
        metalView.framebufferOnly = true
        metalView.enableSetNeedsDisplay = false
        let maxFps = NSScreen.main?.maximumFramesPerSecond ?? 60
        metalView.preferredFramesPerSecond = maxFps >= 120 ? 120 : 60
        metalView.delegate = self
        addSubview(metalView)

        let bodyFont = eng.atlas.font(for: .sansBody) as NSFont
        airlockEditor.configureForPureGpu(font: bodyFont)

        let airlockCell = AirlockTextFieldCell(textCell: "")
        airlockCell.customEditor = airlockEditor
        airlockCell.isEditable = true
        airlockCell.isSelectable = true
        airlockCell.isBordered = false
        airlockCell.isBezeled = false
        airlockCell.drawsBackground = false
        airlockCell.wraps = false
        airlockCell.isScrollable = true
        airlockCell.focusRingType = .none
        airlockCell.font = bodyFont
        airlockCell.textColor = .clear
        airlockCell.backgroundColor = .clear
        composerField.cell = airlockCell

        // Transparent native AppKit NSTextField aligned 1:1 with inner GPU text origin.
        // alphaValue = 0 suppresses macOS 14+ CALayer NSTextInsertionIndicator while preserving AppKit hitTest & keyboard input.
        composerField.alphaValue = 0.0
        composerField.isEditable = true
        composerField.isSelectable = true
        composerField.isBordered = false
        composerField.isBezeled = false
        composerField.drawsBackground = false
        composerField.backgroundColor = .clear
        composerField.textColor = .clear
        composerField.font = bodyFont
        composerField.focusRingType = .none
        composerField.delegate = self
        composerField.setAccessibilityLabel("Ask Psionic Code")
        addSubview(composerField)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported")
    }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let existing = trackingAreaRef {
            removeTrackingArea(existing)
        }
        let area = NSTrackingArea(
            rect: bounds,
            options: [.mouseMoved, .activeInKeyWindow, .inVisibleRect],
            owner: self,
            userInfo: nil
        )
        addTrackingArea(area)
        trackingAreaRef = area
    }

    override func layout() {
        super.layout()
        syncAirlockFrame()
    }

    private func syncAirlockFrame() {
        let r = engine.hitComposerTextInnerRect
        if !r.isEmpty && composerField.frame != r {
            composerField.frame = r
        }
    }

    private func pullEditorStateIntoEngine() {
        if let editor = composerField.currentEditor() as? NSTextView,
           window?.firstResponder === editor
        {
            let currentStr = editor.string
            if composerField.stringValue != currentStr {
                composerField.stringValue = currentStr
            }
            engine.syncComposerState(
                text: currentStr,
                selection: editor.selectedRange(),
                focused: true
            )
        } else {
            let focused = (window?.firstResponder === composerField)
            let str = composerField.stringValue
            let endLoc = (str as NSString).length
            engine.syncComposerState(
                text: str,
                selection: focused ? engine.composerSelectionUtf16 : NSRange(location: endLoc, length: 0),
                focused: focused
            )
        }
    }

    // MARK: - Mouse, Hover, Trackpad Scroll, & Keyboard

    override func mouseMoved(with event: NSEvent) {
        let pt = convert(event.locationInWindow, from: nil)
        engine.handleMouseMoved(at: pt)
    }

    override func mouseDown(with event: NSEvent) {
        let pt = convert(event.locationInWindow, from: nil)
        let hit = engine.handleMouseDown(at: pt)
        if hit == .composerInput {
            window?.makeFirstResponder(composerField)
            if let editor = composerField.currentEditor() as? NSTextView {
                let inner = engine.hitComposerTextInnerRect
                let endLoc = (editor.string as NSString).length
                if pt.x <= inner.minX {
                    editor.setSelectedRange(NSRange(location: 0, length: 0))
                } else {
                    editor.setSelectedRange(NSRange(location: endLoc, length: 0))
                }
            }
            pullEditorStateIntoEngine()
        } else if engine.isComposerFocused && hit != .sendButton {
            window?.makeFirstResponder(self)
            engine.isComposerFocused = false
        }
    }

    override func mouseUp(with event: NSEvent) {
        let pt = convert(event.locationInWindow, from: nil)
        let prevComposer = engine.composerText
        let hit = engine.handleMouseUp(at: pt)
        if hit == .sendButton && prevComposer != engine.composerText {
            composerField.stringValue = engine.composerText
            if let editor = composerField.currentEditor() as? NSTextView {
                editor.string = engine.composerText
                editor.setSelectedRange(NSRange(location: 0, length: 0))
            }
        }
    }

    override func scrollWheel(with event: NSEvent) {
        let pt = convert(event.locationInWindow, from: nil)
        let mult: Float = event.hasPreciseScrollingDeltas ? 1.0 : 12.0
        engine.handleScroll(
            deltaYPt: Float(event.scrollingDeltaY) * mult,
            at: pt,
            viewportWidthPt: Float(max(bounds.width, 320))
        )
    }

    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        guard event.modifierFlags.contains(.command),
              let chars = event.charactersIgnoringModifiers?.lowercased()
        else {
            return super.performKeyEquivalent(with: event)
        }
        switch chars {
        case "r":
            engine.replayStream()
            return true
        case "1":
            engine.theme = .psionic
            return true
        case "2":
            engine.theme = .darklit
            return true
        case "3":
            engine.theme = .arcade
            return true
        case "l":
            window?.makeFirstResponder(composerField)
            engine.isComposerFocused = true
            return true
        default:
            return super.performKeyEquivalent(with: event)
        }
    }

    // MARK: - NSTextFieldDelegate (InputAirlock)

    func controlTextDidBeginEditing(_ obj: Notification) {
        pullEditorStateIntoEngine()
    }

    func controlTextDidChange(_ obj: Notification) {
        pullEditorStateIntoEngine()
    }

    func controlTextDidEndEditing(_ obj: Notification) {
        pullEditorStateIntoEngine()
    }

    func control(_ control: NSControl, textView: NSTextView, doCommandBy commandSelector: Selector) -> Bool {
        if commandSelector == #selector(NSResponder.insertNewline(_:)) {
            let trimmed = textView.string.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty {
                textView.string = ""
                textView.setSelectedRange(NSRange(location: 0, length: 0))
                composerField.stringValue = ""
                engine.syncComposerState(text: "", selection: NSRange(location: 0, length: 0), focused: true)
                engine.submitPrompt(trimmed)
            }
            return true
        }
        return false
    }

    // MARK: - NSAccessibility Mirror

    override func isAccessibilityElement() -> Bool { true }
    override func accessibilityRole() -> NSAccessibility.Role? { .group }
    override func accessibilityLabel() -> String? { "Psionic Code Pure-GPU Workbench" }

    override func accessibilityChildren() -> [Any]? {
        var elems: [Any] = [composerField]
        for item in engine.a11yItems where item.id != "composerInput" {
            let el = NSAccessibilityElement()
            el.setAccessibilityParent(self)
            el.setAccessibilityRole(item.role)
            el.setAccessibilityLabel(item.label)
            let viewRect = item.framePt
            if let win = window {
                let winRect = convert(viewRect, to: nil)
                let screenRect = win.convertToScreen(winRect)
                el.setAccessibilityFrame(screenRect)
            } else {
                el.setAccessibilityFrame(viewRect)
            }
            elems.append(el)
        }
        return elems
    }

    // MARK: - MTKViewDelegate

    func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) {}

    func draw(in mtkView: MTKView) {
        guard let rpd = mtkView.currentRenderPassDescriptor,
              let drawable = mtkView.currentDrawable,
              let cmd = engine.commandQueue.makeCommandBuffer()
        else { return }

        let now = CACurrentMediaTime()
        let dt = Float(max(min(now - lastFrameTimestamp, 0.05), 0.001))
        lastFrameTimestamp = now
        engine.reducedMotion = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        pullEditorStateIntoEngine()

        engine.encodeFrame(
            into: rpd,
            commandBuffer: cmd,
            viewportPt: bounds.size,
            dt: dt
        )
        cmd.present(drawable)
        cmd.commit()
        syncAirlockFrame()
    }
}

// MARK: - AppDelegate (Interactive macOS Window Mode)

@MainActor
final class PsionicDesktopAppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate {
    private var window: NSWindow?
    private var gpuViewRef: PureGpuDesktopView?

    func windowWillReturnFieldEditor(_ sender: NSWindow, to client: Any?) -> Any? {
        if let gpuView = gpuViewRef, (client as AnyObject?) === gpuView.composerField {
            gpuView.airlockEditor.configureForPureGpu(font: gpuView.engine.atlas.font(for: .sansBody) as NSFont)
            return gpuView.airlockEditor
        }
        return nil
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        setupMainMenu()

        let defaultRect = NSRect(x: 0, y: 0, width: 1280, height: 840)
        let win = NSWindow(
            contentRect: defaultRect,
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        win.title = "Psionic Code — Coalesce Pure-GPU"
        win.titleVisibility = .hidden
        win.titlebarAppearsTransparent = true
        win.backgroundColor = .black
        win.minSize = NSSize(width: 820, height: 600)
        win.isReleasedWhenClosed = false
        win.delegate = self
        win.center()

        let dpr = win.backingScaleFactor > 0 ? win.backingScaleFactor : (NSScreen.main?.backingScaleFactor ?? 2.0)
        guard let gpuView = PureGpuDesktopView(frame: defaultRect, dpr: dpr) else {
            fputs("ERROR: Failed to initialize Metal Pure-GPU view.\n", stderr)
            NSApplication.shared.terminate(nil)
            return
        }
        gpuView.engine.windowTrafficLightsInsetPt = 68
        gpuView.autoresizingMask = [.width, .height]
        self.gpuViewRef = gpuView
        win.contentView = gpuView
        win.makeKeyAndOrderFront(nil)
        win.makeFirstResponder(gpuView.composerField)
        NSApplication.shared.activate(ignoringOtherApps: true)
        self.window = win
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }

    private func setupMainMenu() {
        let mainMenu = NSMenu()

        let appMenuItem = NSMenuItem()
        mainMenu.addItem(appMenuItem)
        let appMenu = NSMenu()
        appMenu.addItem(
            withTitle: "Quit Psionic Code",
            action: #selector(NSApplication.terminate(_:)),
            keyEquivalent: "q"
        )
        appMenuItem.submenu = appMenu

        let editMenuItem = NSMenuItem()
        mainMenu.addItem(editMenuItem)
        let editMenu = NSMenu(title: "Edit")
        editMenu.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        editMenu.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "Z")
        editMenu.addItem(NSMenuItem.separator())
        editMenu.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editMenuItem.submenu = editMenu

        NSApplication.shared.mainMenu = mainMenu
    }
}

// MARK: - Headless Offscreen Metal Self-Test & PNG Capture (Zero Focus Stealing)

struct SelfTestReceipt: Codable {
    let ok: Bool
    let metalDeviceName: String
    let initialDefaultTheme: String
    let initialDefaultPermissionMode: String
    let initialDefaultPermissionLabel: String
    let singleWinnerApprovalLockedAt1: Bool
    let diffSpringCollapsedAndReexpanded: Bool
    let voiceSpectrumToggled: Bool
    let promptSubmittedCardsCount: Int
    let psionicFramePixelWidth: Int
    let psionicFramePixelHeight: Int
    let nonBlackPixelRatio: Double
    let brightGlyphOrRimPixels: Int
    let accentPixels: Int
    let windowAirlockMirrorVerified: Bool
    let composerCursorTrackingVerified: Bool
    let telemetry: PureGpuDesktopEngine.TelemetrySnapshot
}

@MainActor
private func renderOffscreenTexture(
    engine: PureGpuDesktopEngine,
    viewportPt: CGSize,
    dpr: CGFloat,
    frames: Int,
    dt: Float = 1.0 / 60.0
) -> (texture: MTLTexture, rawBGRA: [UInt8], widthPx: Int, heightPx: Int)? {
    let widthPx = Int(viewportPt.width * dpr)
    let heightPx = Int(viewportPt.height * dpr)
    let texDesc = MTLTextureDescriptor.texture2DDescriptor(
        pixelFormat: .bgra8Unorm,
        width: widthPx,
        height: heightPx,
        mipmapped: false
    )
    texDesc.usage = [.renderTarget, .shaderRead]
    texDesc.storageMode = .shared
    guard let targetTex = engine.device.makeTexture(descriptor: texDesc) else { return nil }

    for _ in 0..<max(frames, 1) {
        let rpd = MTLRenderPassDescriptor()
        rpd.colorAttachments[0].texture = targetTex
        rpd.colorAttachments[0].loadAction = .clear
        rpd.colorAttachments[0].storeAction = .store
        rpd.colorAttachments[0].clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 1)

        guard let cmd = engine.commandQueue.makeCommandBuffer() else { return nil }
        engine.encodeFrame(into: rpd, commandBuffer: cmd, viewportPt: viewportPt, dt: dt)
        cmd.commit()
        cmd.waitUntilCompleted()
    }

    let bytesPerRow = widthPx * 4
    var raw = [UInt8](repeating: 0, count: bytesPerRow * heightPx)
    raw.withUnsafeMutableBytes { buf in
        guard let base = buf.baseAddress else { return }
        targetTex.getBytes(
            base,
            bytesPerRow: bytesPerRow,
            from: MTLRegionMake2D(0, 0, widthPx, heightPx),
            mipmapLevel: 0
        )
    }
    return (targetTex, raw, widthPx, heightPx)
}

private func writeBGRA8ToPNG(rawBGRA: [UInt8], widthPx: Int, heightPx: Int, outPath: String) throws {
    var rgba = [UInt8](repeating: 0, count: rawBGRA.count)
    var i = 0
    while i + 3 < rawBGRA.count {
        rgba[i] = rawBGRA[i + 2]
        rgba[i + 1] = rawBGRA[i + 1]
        rgba[i + 2] = rawBGRA[i]
        rgba[i + 3] = 255
        i += 4
    }

    let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
    let data = Data(rgba)
    guard let provider = CGDataProvider(data: data as CFData),
          let cgImg = CGImage(
              width: widthPx,
              height: heightPx,
              bitsPerComponent: 8,
              bitsPerPixel: 32,
              bytesPerRow: widthPx * 4,
              space: colorSpace,
              bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue),
              provider: provider,
              decode: nil,
              shouldInterpolate: false,
              intent: .defaultIntent
          )
    else {
        throw NSError(domain: "PsionicDesktop", code: 2, userInfo: [NSLocalizedDescriptionKey: "Failed to build CGImage"])
    }

    let outURL = URL(fileURLWithPath: outPath)
    try FileManager.default.createDirectory(at: outURL.deletingLastPathComponent(), withIntermediateDirectories: true)
    guard let dest = CGImageDestinationCreateWithURL(outURL as CFURL, UTType.png.identifier as CFString, 1, nil) else {
        throw NSError(domain: "PsionicDesktop", code: 3, userInfo: [NSLocalizedDescriptionKey: "Failed to create PNG destination"])
    }
    CGImageDestinationAddImage(dest, cgImg, nil)
    if !CGImageDestinationFinalize(dest) {
        throw NSError(domain: "PsionicDesktop", code: 4, userInfo: [NSLocalizedDescriptionKey: "Failed to finalize PNG"])
    }
}

@MainActor
private func runSelfTest(args: [String]) -> Int32 {
    // Strictly prohibited activation policy: 0 Dock bounce, 0 focus stealing, 0 audio!
    _ = NSApplication.shared
    NSApplication.shared.setActivationPolicy(.prohibited)

    var outPng = ""
    var outDarklitPng = ""
    var outArcadePng = ""
    var outJson = ""
    var idx = 0
    while idx < args.count {
        switch args[idx] {
        case "--out-png":
            if idx + 1 < args.count { outPng = args[idx + 1]; idx += 1 }
        case "--out-darklit-png":
            if idx + 1 < args.count { outDarklitPng = args[idx + 1]; idx += 1 }
        case "--out-arcade-png":
            if idx + 1 < args.count { outArcadePng = args[idx + 1]; idx += 1 }
        case "--out-json":
            if idx + 1 < args.count { outJson = args[idx + 1]; idx += 1 }
        default:
            break
        }
        idx += 1
    }

    let viewport = CGSize(width: 1280, height: 840)
    let dpr: CGFloat = 2.0
    guard let engine = PureGpuDesktopEngine(dpr: dpr) else {
        fputs("ERROR: MTLCreateSystemDefaultDevice / PureGpuDesktopEngine init failed.\n", stderr)
        return 1
    }

    let initialTheme = engine.theme.label.lowercased()
    let initialPermMode = engine.permissionMode.rawValue
    let initialPermLabel = engine.permissionMode.uiLabel

    // 1. Warm up initial layout & stream 45 frames
    guard renderOffscreenTexture(engine: engine, viewportPt: viewport, dpr: dpr, frames: 45) != nil else {
        fputs("ERROR: Initial offscreen render failed.\n", stderr)
        return 1
    }

    // 2. Exercise real hit-tested pointer interactions!
    // 2a. Toggle diff collapse and re-expand via real click coordinates
    let diffRect = engine.rect(for: .diffToggle)
    let diffCenter = CGPoint(x: diffRect.midX, y: diffRect.midY)
    engine.handleMouseDown(at: diffCenter)
    engine.handleMouseUp(at: diffCenter)
    let collapsedOk = (engine.diffExpanded == false)
    _ = renderOffscreenTexture(engine: engine, viewportPt: viewport, dpr: dpr, frames: 12)
    engine.handleMouseDown(at: diffCenter)
    engine.handleMouseUp(at: diffCenter)
    let reexpandedOk = (engine.diffExpanded == true)
    _ = renderOffscreenTexture(engine: engine, viewportPt: viewport, dpr: dpr, frames: 18)

    // 2b. Click Copy button to trigger SDF Copy -> Checkmark morph + specular sweep
    let copyRect = engine.rect(for: .copyCodeButton)
    let copyCenter = CGPoint(x: copyRect.midX, y: copyRect.midY)
    engine.handleMouseDown(at: copyCenter)
    engine.handleMouseUp(at: copyCenter)

    // 2c. Click Voice Spectrum Ribbon to activate live 16-bar carrier
    let voiceRect = engine.rect(for: .voiceRibbonCard)
    let voiceCenter = CGPoint(x: voiceRect.midX, y: voiceRect.midY)
    engine.handleMouseDown(at: voiceCenter)
    engine.handleMouseUp(at: voiceCenter)

    // 2d. Verify #authority single-winner approval FSM via real Allow click + race-rejected Deny
    let allowRect = engine.rect(for: .allowButton)
    let allowCenter = CGPoint(x: allowRect.midX, y: allowRect.midY)
    engine.handleMouseDown(at: allowCenter)
    engine.handleMouseUp(at: allowCenter)
    let afterAllow = engine.approvalState
    let raceAttempt = cui3d_bridge_admit_approval(afterAllow, 2)
    let singleWinnerOk = (afterAllow == 1 && raceAttempt == 1)

    // Reset approval back to 0 so the rendered showcase screenshot displays Allow + Deny buttons clearly,
    // or keep it pending on a fresh render? Actually let's reset then click Allow AFTER or keep Allow/Deny visible!
    // Wait: let's test Reset click too so all 3 transitions are proven, leaving Allow/Deny visible in the main screenshot,
    // OR let's submit a prompt and render! Let's test Reset click via real coordinates!
    _ = renderOffscreenTexture(engine: engine, viewportPt: viewport, dpr: dpr, frames: 2)
    let resetRect = engine.rect(for: .resetApprovalButton)
    let resetCenter = CGPoint(x: resetRect.midX, y: resetRect.midY)
    engine.handleMouseDown(at: resetCenter)
    engine.handleMouseUp(at: resetCenter)
    let resetWorked = (engine.approvalState == 0)

    // 2e. Submit a real prompt through the composer airlock + Send button!
    engine.windowTrafficLightsInsetPt = 68
    engine.syncComposerState(text: "Build Coalesce Pure-GPU Desktop on Metal", selection: NSRange(location: 40, length: 0), focused: true)
    let sendRect = engine.rect(for: .sendButton)
    let sendCenter = CGPoint(x: sendRect.midX, y: sendRect.midY)
    engine.handleMouseDown(at: sendCenter)
    engine.handleMouseUp(at: sendCenter)

    // 2f. Verify exact UTF-16 cursor geometry at start (0), mid-string (8), and end (16) + vertical centering!
    let probeText = "ffffffff3ifjkjkj"
    engine.syncComposerState(text: "", selection: NSRange(location: 0, length: 0), focused: true)
    _ = renderOffscreenTexture(engine: engine, viewportPt: viewport, dpr: dpr, frames: 1)
    let caretAt0 = engine.lastComposerCaretRectPt

    engine.syncComposerState(text: probeText, selection: NSRange(location: 16, length: 0), focused: true)
    _ = renderOffscreenTexture(engine: engine, viewportPt: viewport, dpr: dpr, frames: 1)
    let caretAtEnd = engine.lastComposerCaretRectPt

    engine.syncComposerState(text: probeText, selection: NSRange(location: 8, length: 0), focused: true)
    engine.revealAllStreamingTokensForSnapshot()
    guard let psionicRender = renderOffscreenTexture(engine: engine, viewportPt: viewport, dpr: dpr, frames: 4) else {
        fputs("ERROR: Final Psionic offscreen render failed.\n", stderr)
        return 1
    }
    let caretAt8 = engine.lastComposerCaretRectPt
    let expectedAdv8 = CGFloat(engine.atlas.measureUtf16Prefix(probeText, utf16Count: 8, style: .sansBody))
    let inputBox = engine.hitComposerInputRect
    let caretGeomOk =
        abs(caretAt0.minX - 34.0) < 1.0 &&
        abs(caretAt8.minX - (34.0 + expectedAdv8)) < 1.0 &&
        caretAt8.minX > caretAt0.minX + 20.0 &&
        caretAtEnd.minX > caretAt8.minX + 20.0 &&
        abs(caretAt8.midY - inputBox.midY) < 2.0

    // 3. Also verify PureGpuDesktopView + AirlockFieldEditor + NSAccessibility in an unshown NSWindow (zero focus steal!)
    var airlockMirrorOk = false
    var editorCursorSyncOk = false
    if let hostView = PureGpuDesktopView(frame: NSRect(origin: .zero, size: viewport), dpr: dpr) {
        let offscreenWin = NSWindow(
            contentRect: NSRect(origin: .zero, size: viewport),
            styleMask: [.titled, .resizable],
            backing: .buffered,
            defer: true
        )
        offscreenWin.isReleasedWhenClosed = false
        offscreenWin.contentView = hostView
        hostView.layoutSubtreeIfNeeded()
        let rpd = MTLRenderPassDescriptor()
        rpd.colorAttachments[0].texture = psionicRender.texture
        rpd.colorAttachments[0].loadAction = .clear
        rpd.colorAttachments[0].storeAction = .store
        if let cmd = hostView.engine.commandQueue.makeCommandBuffer() {
            hostView.engine.encodeFrame(into: rpd, commandBuffer: cmd, viewportPt: viewport, dt: 1.0 / 60.0)
            cmd.commit()
            cmd.waitUntilCompleted()
        }
        hostView.layout()
        _ = offscreenWin.makeFirstResponder(hostView.composerField)
        if let activeEditor = hostView.composerField.currentEditor() as? NSTextView {
            activeEditor.string = probeText
            activeEditor.setSelectedRange(NSRange(location: 8, length: 0))
            if let cmd2 = hostView.engine.commandQueue.makeCommandBuffer() {
                // Simulate draw-loop pull from active AirlockFieldEditor
                hostView.composerField.stringValue = activeEditor.string
                hostView.engine.syncComposerState(text: activeEditor.string, selection: activeEditor.selectedRange(), focused: true)
                hostView.engine.encodeFrame(into: rpd, commandBuffer: cmd2, viewportPt: viewport, dt: 1.0 / 60.0)
                cmd2.commit()
                cmd2.waitUntilCompleted()
            }
            let clickPt = CGPoint(x: hostView.composerField.frame.minX + 24, y: hostView.composerField.frame.midY)
            let hitView = hostView.hitTest(clickPt)
            editorCursorSyncOk =
                (activeEditor === hostView.airlockEditor) &&
                (hostView.airlockEditor.shouldDrawInsertionPoint == false) &&
                (hostView.composerField.alphaValue == 0.0) &&
                (hitView != nil) &&
                (hostView.engine.composerSelectionUtf16.location == 8)
        }
        let childrenCount = hostView.accessibilityChildren()?.count ?? 0
        airlockMirrorOk = !hostView.composerField.frame.isEmpty && childrenCount >= 8
        offscreenWin.close()
    }
    let cursorTrackingOk = caretGeomOk && editorCursorSyncOk

    // 4. Compute pixel statistics on the real rendered Metal texture
    var nonBlack = 0
    var brightInk = 0
    var accentPx = 0
    let totalPx = psionicRender.widthPx * psionicRender.heightPx
    let raw = psionicRender.rawBGRA
    var p = 0
    while p + 3 < raw.count {
        let b = Int(raw[p])
        let g = Int(raw[p + 1])
        let r = Int(raw[p + 2])
        if r > 10 || g > 14 || b > 24 {
            nonBlack += 1
        }
        if r > 180 && g > 190 && b > 200 {
            brightInk += 1
        }
        if b > 140 && g > 100 && b > r + 35 {
            accentPx += 1
        }
        p += 4
    }
    let nonBlackRatio = Double(nonBlack) / Double(max(totalPx, 1))

    do {
        if !outPng.isEmpty {
            try writeBGRA8ToPNG(
                rawBGRA: psionicRender.rawBGRA,
                widthPx: psionicRender.widthPx,
                heightPx: psionicRender.heightPx,
                outPath: outPng
            )
        }
        if !outDarklitPng.isEmpty {
            engine.theme = .darklit
            if let darkRender = renderOffscreenTexture(engine: engine, viewportPt: viewport, dpr: dpr, frames: 3) {
                try writeBGRA8ToPNG(
                    rawBGRA: darkRender.rawBGRA,
                    widthPx: darkRender.widthPx,
                    heightPx: darkRender.heightPx,
                    outPath: outDarklitPng
                )
            }
        }
        if !outArcadePng.isEmpty {
            engine.theme = .arcade
            if let arcRender = renderOffscreenTexture(engine: engine, viewportPt: viewport, dpr: dpr, frames: 3) {
                try writeBGRA8ToPNG(
                    rawBGRA: arcRender.rawBGRA,
                    widthPx: arcRender.widthPx,
                    heightPx: arcRender.heightPx,
                    outPath: outArcadePng
                )
            }
        }
        engine.theme = .psionic
    } catch {
        fputs("ERROR writing PNG: \(error)\n", stderr)
        return 1
    }

    let snap = engine.snapshot(viewportPt: viewport)
    let allPassed =
        initialTheme == "psionic" &&
        initialPermMode == "bypassPermissions" &&
        initialPermLabel == "Allow all" &&
        snap.loadedPsionicSans &&
        snap.loadedPsionicMono &&
        singleWinnerOk &&
        resetWorked &&
        collapsedOk &&
        reexpandedOk &&
        engine.voiceSpectrumLive &&
        snap.cardCount == 3 &&
        snap.slabCount >= 35 &&
        snap.glyphCount >= 400 &&
        nonBlackRatio > 0.25 &&
        brightInk > 5000 &&
        accentPx > 5000 &&
        airlockMirrorOk &&
        cursorTrackingOk

    let receipt = SelfTestReceipt(
        ok: allPassed,
        metalDeviceName: engine.device.name,
        initialDefaultTheme: initialTheme,
        initialDefaultPermissionMode: initialPermMode,
        initialDefaultPermissionLabel: initialPermLabel,
        singleWinnerApprovalLockedAt1: singleWinnerOk && resetWorked,
        diffSpringCollapsedAndReexpanded: collapsedOk && reexpandedOk,
        voiceSpectrumToggled: engine.voiceSpectrumLive,
        promptSubmittedCardsCount: snap.cardCount,
        psionicFramePixelWidth: psionicRender.widthPx,
        psionicFramePixelHeight: psionicRender.heightPx,
        nonBlackPixelRatio: nonBlackRatio,
        brightGlyphOrRimPixels: brightInk,
        accentPixels: accentPx,
        windowAirlockMirrorVerified: airlockMirrorOk,
        composerCursorTrackingVerified: cursorTrackingOk,
        telemetry: snap
    )

    let enc = JSONEncoder()
    enc.outputFormatting = [.prettyPrinted, .sortedKeys]
    if let jsonData = try? enc.encode(receipt), let jsonStr = String(data: jsonData, encoding: .utf8) {
        if !outJson.isEmpty {
            let url = URL(fileURLWithPath: outJson)
            try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try? jsonData.write(to: url)
        } else {
            print(jsonStr)
        }
    }

    return allPassed ? 0 : 2
}

// MARK: - Application Entrypoint

@main
struct PsionicDesktopMain {
    static func main() {
        let args = Array(CommandLine.arguments.dropFirst())
        if args.contains("--self-test") {
            let code = MainActor.assumeIsolated {
                runSelfTest(args: args)
            }
            exit(code)
        }

        MainActor.assumeIsolated {
            let app = NSApplication.shared
            app.setActivationPolicy(.regular)
            let delegate = PsionicDesktopAppDelegate()
            app.delegate = delegate
            app.run()
        }
    }
}
