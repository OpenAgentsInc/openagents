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
    var onEditorActivity: (() -> Void)?
    override var shouldDrawInsertionPoint: Bool { false }

    override func setSelectedRanges(_ ranges: [NSValue], affinity: NSSelectionAffinity, stillSelecting stillSelectingFlag: Bool) {
        super.setSelectedRanges(ranges, affinity: affinity, stillSelecting: stillSelectingFlag)
        onEditorActivity?()
    }

    override func keyDown(with event: NSEvent) {
        onEditorActivity?()
        super.keyDown(with: event)
        onEditorActivity?()
    }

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
        isAutomaticSpellingCorrectionEnabled = false
        isContinuousSpellCheckingEnabled = false
        isGrammarCheckingEnabled = false
        isAutomaticTextReplacementEnabled = false
        isAutomaticTextCompletionEnabled = false
        isAutomaticDataDetectionEnabled = false
        isAutomaticLinkDetectionEnabled = false
        smartInsertDeleteEnabled = false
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

// MARK: - Flipped AppKit Container + Passthrough MTKView + Native NSTextField InputAirlock

@MainActor
final class PassthroughMTKView: MTKView {
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

@MainActor
final class PureGpuDesktopView: NSView, MTKViewDelegate, NSTextFieldDelegate {
    override var isFlipped: Bool { true }
    override var acceptsFirstResponder: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    let engine: PureGpuDesktopEngine
    let metalView: PassthroughMTKView
    let composerField = NSTextField()
    let airlockEditor = AirlockFieldEditor(frame: .zero)
    private var lastFrameTimestamp: CFTimeInterval = CACurrentMediaTime()
    private var trackingAreaRef: NSTrackingArea?
    private var idleSettledFrames: Int = 0

    func wakeMetalLoop() {
        idleSettledFrames = 0
        engine.isMetalIdlePaused = false
        if metalView.isPaused {
            lastFrameTimestamp = CACurrentMediaTime()
            metalView.isPaused = false
        }
    }

    init?(frame frameRect: NSRect, dpr: CGFloat) {
        guard let eng = PureGpuDesktopEngine(dpr: dpr) else { return nil }
        self.engine = eng
        self.metalView = PassthroughMTKView(frame: NSRect(origin: .zero, size: frameRect.size), device: eng.device)
        super.init(frame: frameRect)

        wantsLayer = true
        layer?.backgroundColor = NSColor.black.cgColor

        metalView.autoresizingMask = [.width, .height]
        metalView.colorPixelFormat = .bgra8Unorm
        metalView.clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 1)
        metalView.framebufferOnly = true
        metalView.enableSetNeedsDisplay = false
        let maxFps = NSScreen.main?.maximumFramesPerSecond ?? 60
        let targetFps = maxFps >= 120 ? 120 : 60
        metalView.preferredFramesPerSecond = targetFps
        eng.displayMaxFps = Float(targetFps)
        eng.smoothedFps = Float(targetFps)
        metalView.delegate = self
        addSubview(metalView)

        let bodyFont = eng.atlas.font(for: .sansBody) as NSFont
        airlockEditor.configureForPureGpu(font: bodyFont)
        airlockEditor.onEditorActivity = { [weak self] in
            self?.wakeMetalLoop()
            self?.pullEditorStateIntoEngine()
        }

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

        eng.onNeedsRedraw = { [weak self] in
            self?.wakeMetalLoop()
        }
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
            options: [.mouseMoved, .activeAlways, .inVisibleRect],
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

    func focusComposerImmediately() {
        wakeMetalLoop()
        composerField.isHidden = false
        let r = engine.hitComposerTextInnerRect
        if !r.isEmpty && composerField.frame != r {
            composerField.frame = r
        } else if composerField.frame.isEmpty {
            composerField.frame = NSRect(x: 24, y: max(0, bounds.height - 84), width: max(200, bounds.width - 48), height: 28)
        }
        if composerField.stringValue != engine.composerText {
            composerField.stringValue = engine.composerText
        }
        window?.makeFirstResponder(composerField)
        let endLoc = (engine.composerText as NSString).length
        if let editor = composerField.currentEditor() as? NSTextView {
            if editor.string != engine.composerText {
                editor.string = engine.composerText
            }
            editor.setSelectedRange(NSRange(location: endLoc, length: 0))
        }
        engine.isComposerFocused = true
        engine.minimalChat.needsInitialFocus = false
    }

    func syncAirlockFrameAfterBenchRender() {
        syncAirlockFrame()
    }

    private func syncAirlockFrame() {
        let onOnboarding = (engine.activeScreen == .onboarding)
        if composerField.isHidden != onOnboarding {
            composerField.isHidden = onOnboarding
            if onOnboarding && window?.firstResponder === composerField.currentEditor() {
                window?.makeFirstResponder(self)
                engine.isComposerFocused = false
            }
        }
        if onOnboarding { return }
        let r = engine.hitComposerTextInnerRect
        if !r.isEmpty && composerField.frame != r {
            composerField.frame = r
        }
        if engine.activeScreen == .minimalChat && engine.minimalChat.needsInitialFocus {
            focusComposerImmediately()
        }
    }

    private func pullEditorStateIntoEngine() {
        // While the minimal chat demo is simulating typing, never clobber composerText with an empty NSTextField
        if engine.activeScreen == .minimalChat && !engine.minimalChat.userTookOver {
            return
        }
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
            engine.handleComposerTextChangedForTBench()
        } else {
            let focused = (window?.firstResponder === composerField)
            let str = composerField.stringValue
            let endLoc = (str as NSString).length
            engine.syncComposerState(
                text: str,
                selection: focused ? engine.composerSelectionUtf16 : NSRange(location: endLoc, length: 0),
                focused: focused
            )
            engine.handleComposerTextChangedForTBench()
        }
    }

    // MARK: - Mouse, Hover, Trackpad Scroll, & Keyboard

    private func updateCursor(for hit: PureGpuDesktopEngine.HitTarget) {
        if engine.minimalChatSidebar.isResizing || hit == .minimalSidebarResizeSash || engine.zeronSuite.splitDraggingSashNode >= 0 {
            NSCursor.resizeLeftRight.set()
            return
        }
        if case .zeronSplitSash = hit {
            NSCursor.resizeLeftRight.set()
            return
        }
        switch hit {
        case .none:
            NSCursor.arrow.set()
        case .composerInput:
            NSCursor.iBeam.set()
        default:
            NSCursor.pointingHand.set()
        }
    }

    override func mouseMoved(with event: NSEvent) {
        wakeMetalLoop()
        let pt = convert(event.locationInWindow, from: nil)
        engine.handleMouseMoved(at: pt)
        updateCursor(for: engine.currentHoveredHit)
    }

    override func mouseDragged(with event: NSEvent) {
        wakeMetalLoop()
        let pt = convert(event.locationInWindow, from: nil)
        engine.handleMouseMoved(at: pt)
        updateCursor(for: engine.currentHoveredHit)
    }

    override func mouseDown(with event: NSEvent) {
        wakeMetalLoop()
        let pt = convert(event.locationInWindow, from: nil)
        let hit = engine.handleMouseDown(at: pt)
        updateCursor(for: hit)
        let dragLimit: CGFloat = (engine.activeScreen == .workbench) ? 56.0 : CGFloat(PureGpuDesktopEngine.windowDragBarHeightPt)
        if hit == .none && pt.y <= dragLimit {
            if event.clickCount == 2 {
                window?.performZoom(nil)
            } else {
                window?.performDrag(with: event)
            }
            return
        }
        if hit == .composerInput {
            if engine.activeScreen == .minimalChat {
                engine.takeOverMinimalChatFromDemo()
                composerField.stringValue = engine.composerText
            }
            window?.makeFirstResponder(composerField)
            if let editor = composerField.currentEditor() as? NSTextView {
                let clickedLoc = engine.composerUtf16Index(atViewX: Float(pt.x))
                editor.setSelectedRange(NSRange(location: clickedLoc, length: 0))
            }
            pullEditorStateIntoEngine()
        } else if engine.isComposerFocused && hit != .sendButton {
            window?.makeFirstResponder(self)
            engine.isComposerFocused = false
        }
    }

    override func mouseUp(with event: NSEvent) {
        wakeMetalLoop()
        let pt = convert(event.locationInWindow, from: nil)
        let prevComposer = engine.composerText
        let hit = engine.handleMouseUp(at: pt)
        engine.handleMouseMoved(at: pt)
        updateCursor(for: engine.currentHoveredHit)
        if engine.minimalChat.needsInitialFocus {
            focusComposerImmediately()
        } else if (hit == .sendButton || { if case .zeronSlashCommandRow = hit { return true }; return false }()) && prevComposer != engine.composerText {
            composerField.stringValue = engine.composerText
            let endLoc = (engine.composerText as NSString).length
            if let editor = composerField.currentEditor() as? NSTextView {
                editor.string = engine.composerText
                editor.setSelectedRange(NSRange(location: endLoc, length: 0))
            }
            engine.syncComposerState(text: engine.composerText, selection: NSRange(location: endLoc, length: 0), focused: true)
            engine.handleComposerTextChangedForTBench()
        }
    }

    override func scrollWheel(with event: NSEvent) {
        wakeMetalLoop()
        let pt = convert(event.locationInWindow, from: nil)
        let mult: Float = event.hasPreciseScrollingDeltas ? 1.0 : 12.0
        engine.handleScroll(
            deltaYPt: Float(event.scrollingDeltaY) * mult,
            at: pt,
            viewportWidthPt: Float(max(bounds.width, 320))
        )
    }

    @discardableResult
    func acceptComposerSuggestionIfPresent() -> Bool {
        guard composerField.stringValue.isEmpty,
              !engine.composerSuggestion.isEmpty
        else { return false }
        let accepted = engine.composerSuggestion
        engine.composerSuggestion = ""
        window?.makeFirstResponder(composerField)
        composerField.stringValue = accepted
        let endLoc = (accepted as NSString).length
        let endSel = NSRange(location: endLoc, length: 0)
        if let editor = composerField.currentEditor() as? NSTextView {
            editor.string = accepted
            editor.setSelectedRange(endSel)
        }
        engine.syncComposerState(text: accepted, selection: endSel, focused: true)
        return true
    }

    override func keyDown(with event: NSEvent) {
        wakeMetalLoop()
        if engine.activeScreen == .minimalChat && engine.sidebarErgo.renamingSessionId != nil {
            if engine.handleInlineRenameKeyDown(keyCode: event.keyCode, characters: event.characters) {
                return
            }
        }
        if engine.activeScreen == .minimalChat && engine.zeronSuite.cmdOpen {
            switch event.keyCode {
            case 126: // Up arrow
                engine.stepCommandPaletteSelection(delta: -1)
                return
            case 125: // Down arrow
                engine.stepCommandPaletteSelection(delta: 1)
                return
            case 36: // Enter
                _ = engine.executeSelectedCommandPaletteItem()
                return
            case 53: // Esc
                engine.closeCommandPalette()
                return
            case 48: // Tab -> next scope
                let nextScope = (engine.zeronSuite.cmdScope + 1) % CUI3D_CMD_SCOPE_COUNT
                engine.setCommandPaletteScope(nextScope)
                return
            case 51: // Backspace
                if !engine.zeronSuite.cmdQuery.isEmpty {
                    var q = engine.zeronSuite.cmdQuery
                    q.removeLast()
                    engine.setCommandPaletteQuery(q)
                }
                return
            default:
                if !event.modifierFlags.contains(.command), let chars = event.characters, !chars.isEmpty {
                    let filtered = chars.filter { !$0.isNewline && ($0.asciiValue ?? 0) >= 32 }
                    if !filtered.isEmpty {
                        engine.setCommandPaletteQuery(engine.zeronSuite.cmdQuery + filtered)
                        return
                    }
                }
            }
        }
        if engine.activeScreen == .onboarding {
            switch event.keyCode {
            case 49, 124: // Space or Right Arrow -> step phase
                engine.stepOnboardingPhase()
                return
            case 36: // Return -> enter workbench if done, else step
                if engine.onboarding.allDone {
                    engine.exitOnboardingToWorkbench()
                } else {
                    engine.stepOnboardingPhase()
                }
                return
            case 53: // Escape -> skip to workbench
                engine.exitOnboardingToWorkbench()
                return
            default:
                break
            }
        }
        if event.keyCode == 48 && acceptComposerSuggestionIfPresent() {
            return
        }
        if event.keyCode == 53 && !engine.composerSuggestion.isEmpty {
            engine.clearComposerSuggestion()
            return
        }
        super.keyDown(with: event)
    }

    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        wakeMetalLoop()
        if engine.activeScreen == .onboarding {
            if !event.modifierFlags.contains(.command) {
                if event.keyCode == 49 || event.keyCode == 124 {
                    engine.stepOnboardingPhase()
                    return true
                }
                if event.keyCode == 36 {
                    if engine.onboarding.allDone {
                        engine.exitOnboardingToWorkbench()
                    } else {
                        engine.stepOnboardingPhase()
                    }
                    return true
                }
                if event.keyCode == 53 {
                    engine.exitOnboardingToWorkbench()
                    return true
                }
            } else if event.charactersIgnoringModifiers?.lowercased() == "r" {
                engine.replayOnboarding()
                return true
            }
        }
        if event.modifierFlags.contains([.command, .shift]),
           event.charactersIgnoringModifiers?.lowercased() == "p"
        {
            if engine.activeScreen == .minimalChat {
                wakeMetalLoop()
                engine.togglePluginsControlCenter()
                return true
            }
        }
        if event.modifierFlags.contains([.command, .shift]),
           event.charactersIgnoringModifiers?.lowercased() == "o"
        {
            if engine.activeScreen == .onboarding {
                engine.exitOnboardingToWorkbench()
            } else {
                engine.startOnboarding(mode: engine.launchConfig.mode)
            }
            return true
        }
        if event.keyCode == 48 && acceptComposerSuggestionIfPresent() {
            return true
        }
        if event.keyCode == 53 {
            if engine.activeScreen == .minimalChat && engine.pluginRegistry.isControlCenterOpen {
                engine.closePluginsControlCenter()
                return true
            }
            if engine.activeScreen == .minimalChat && engine.sidebarErgo.renamingSessionId != nil {
                engine.cancelInlineRename()
                return true
            }
            if engine.activeScreen == .minimalChat && engine.sidebarErgo.overflowSessionId != nil {
                engine.dismissRowOverflowMenu()
                return true
            }
            if engine.activeScreen == .minimalChat && engine.sidebarErgo.settingsOpen {
                engine.sidebarErgo.settingsOpen = false
                engine.sidebarErgo.settingsSubnavRect = .zero
                return true
            }
            if engine.activeScreen == .minimalChat && engine.zeronSuite.cmdOpen {
                engine.closeCommandPalette()
                return true
            }
            if engine.activeScreen == .minimalChat && engine.zeronSuite.diffOpen {
                engine.zeronSuite.diffOpen = false
                engine.zeronSuite.diffPanelRect = .zero
                return true
            }
            if engine.liveZeratulEnabled && engine.zeratulTurnStatus == "running" {
                engine.abortLiveZeratulTurn()
                return true
            }
            if !engine.composerSuggestion.isEmpty {
                engine.clearComposerSuggestion()
                return true
            }
        }
        guard event.modifierFlags.contains(.command),
              let chars = event.charactersIgnoringModifiers?.lowercased()
        else {
            return super.performKeyEquivalent(with: event)
        }
        switch chars {
        case "n":
            if engine.activeScreen == .minimalChat {
                wakeMetalLoop()
                engine.startNewLiveMinimalChatSession()
                focusComposerImmediately()
                return true
            }
            if engine.liveZeratulEnabled {
                wakeMetalLoop()
                engine.composerText = ""
                focusComposerImmediately()
                Task { @MainActor [weak self] in
                    await self?.engine.createFreshZeratulSession(andSendPrompt: nil)
                }
                return true
            }
            return false
        case ".":
            if engine.liveZeratulEnabled && engine.zeratulTurnStatus == "running" {
                engine.abortLiveZeratulTurn()
                return true
            }
            return false
        case "\\":
            if engine.activeScreen == .minimalChat {
                engine.cycleSidebarOpenMode()
                return true
            }
            if engine.liveZeratulEnabled {
                engine.showRightSidebar.toggle()
                return true
            }
            return false
        case ",":
            if engine.activeScreen == .minimalChat {
                engine.toggleSettingsSubnav()
                return true
            }
            return false
        case "[":
            if engine.activeScreen == .minimalChat {
                return engine.navigateSessionHistoryBack()
            }
            return false
        case "]":
            if engine.activeScreen == .minimalChat {
                return engine.navigateSessionHistoryForward()
            }
            return false
        case "r":
            if engine.liveZeratulEnabled {
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    let prevS1 = self.engine.stackStatus.lastSystemOneSummary
                    var next = await self.engine.daemonClient.probeStackStatus()
                    if next.lastSystemOneSummary.isEmpty { next.lastSystemOneSummary = prevS1 }
                    self.engine.stackStatus = next
                    if let list = try? await self.engine.daemonClient.listSessions(limit: 6) {
                        self.engine.recentSessions = list
                    }
                }
            } else {
                engine.replayStream()
            }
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
        case "k":
            if engine.activeScreen == .minimalChat {
                engine.toggleCommandPalette()
                if engine.zeronSuite.cmdOpen {
                    window?.makeFirstResponder(self)
                    engine.isComposerFocused = false
                }
                return true
            }
            window?.makeFirstResponder(composerField)
            engine.isComposerFocused = true
            return true
        case "l":
            window?.makeFirstResponder(composerField)
            engine.isComposerFocused = true
            return true
        case "d":
            if engine.activeScreen == .minimalChat {
                if event.modifierFlags.contains(.shift) {
                    engine.toggleZeronDiffViewer()
                } else {
                    engine.toggleZeronSplitPanes()
                }
                return true
            }
            return false
        case "e":
            if engine.activeScreen == .minimalChat && event.modifierFlags.contains(.shift) {
                engine.minimalChatSidebar.isOpen = true
                engine.minimalChatSidebar.activeTab = (engine.minimalChatSidebar.activeTab == .files) ? .threads : .files
                if engine.minimalChatSidebar.activeTab == .files {
                    engine.ensureZeronFileTreePopulated(force: false)
                }
                return true
            }
            return false
        default:
            return super.performKeyEquivalent(with: event)
        }
    }

    // MARK: - NSTextFieldDelegate (InputAirlock)

    func controlTextDidBeginEditing(_ obj: Notification) {
        wakeMetalLoop()
        pullEditorStateIntoEngine()
    }

    func controlTextDidChange(_ obj: Notification) {
        wakeMetalLoop()
        pullEditorStateIntoEngine()
    }

    func controlTextDidEndEditing(_ obj: Notification) {
        wakeMetalLoop()
        pullEditorStateIntoEngine()
    }

    func control(_ control: NSControl, textView: NSTextView, doCommandBy commandSelector: Selector) -> Bool {
        wakeMetalLoop()
        if engine.activeScreen == .minimalChat && engine.slashMenu.isOpen && !engine.tbenchWorkbench.isOpen {
            if commandSelector == #selector(NSResponder.moveDown(_:)) {
                engine.slashMenu.moveSelection(delta: 1)
                return true
            }
            if commandSelector == #selector(NSResponder.moveUp(_:)) {
                engine.slashMenu.moveSelection(delta: -1)
                return true
            }
            if commandSelector == #selector(NSResponder.cancelOperation(_:)) {
                engine.slashMenu.close(dismissDraft: textView.string)
                return true
            }
            if commandSelector == #selector(NSResponder.insertTab(_:)) {
                let res = engine.applySlashCommandSelection(at: engine.slashMenu.selectedIndex, fillOnly: true)
                if let next = res.nextText {
                    let endLoc = (next as NSString).length
                    textView.string = next
                    textView.setSelectedRange(NSRange(location: endLoc, length: 0))
                    composerField.stringValue = next
                    engine.syncComposerState(text: next, selection: NSRange(location: endLoc, length: 0), focused: true)
                    engine.handleComposerTextChangedForTBench()
                    return true
                }
            }
            if commandSelector == #selector(NSResponder.insertNewline(_:)) {
                let res = engine.applySlashCommandSelection(at: engine.slashMenu.selectedIndex, fillOnly: false)
                if let next = res.nextText {
                    let endLoc = (next as NSString).length
                    textView.string = next
                    textView.setSelectedRange(NSRange(location: endLoc, length: 0))
                    composerField.stringValue = next
                    engine.syncComposerState(text: next, selection: NSRange(location: endLoc, length: 0), focused: true)
                    engine.handleComposerTextChangedForTBench()
                    return true
                }
            }
        }
        if engine.activeScreen == .minimalChat && engine.tbenchWorkbench.isOpen {
            if commandSelector == #selector(NSResponder.moveDown(_:)) {
                engine.tbenchWorkbench.moveSelection(delta: 1)
                return true
            }
            if commandSelector == #selector(NSResponder.moveUp(_:)) {
                engine.tbenchWorkbench.moveSelection(delta: -1)
                return true
            }
            if commandSelector == #selector(NSResponder.cancelOperation(_:)) {
                engine.tbenchWorkbench.close()
                return true
            }
            if commandSelector == #selector(NSResponder.insertNewline(_:)) {
                let rawTrim = textView.string.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
                let isExplicitPickerTrigger = rawTrim == "/tbench" || rawTrim == "/bench" || rawTrim == "tbench"
                if !isExplicitPickerTrigger, let cmd = engine.tbenchWorkbench.confirmSelection() {
                    textView.string = ""
                    textView.setSelectedRange(NSRange(location: 0, length: 0))
                    composerField.stringValue = ""
                    engine.syncComposerState(text: "", selection: NSRange(location: 0, length: 0), focused: true)
                    engine.submitMinimalChatPrompt(cmd)
                    return true
                } else if let cmd = engine.tbenchWorkbench.confirmSelection() {
                    textView.string = ""
                    textView.setSelectedRange(NSRange(location: 0, length: 0))
                    composerField.stringValue = ""
                    engine.syncComposerState(text: "", selection: NSRange(location: 0, length: 0), focused: true)
                    engine.submitMinimalChatPrompt(cmd)
                    return true
                }
            }
        }
        if commandSelector == #selector(NSResponder.insertTab(_:)) {
            if textView.string.isEmpty && !engine.composerSuggestion.isEmpty {
                return acceptComposerSuggestionIfPresent()
            }
            return false
        }
        if commandSelector == #selector(NSResponder.cancelOperation(_:)) {
            if !engine.composerSuggestion.isEmpty {
                engine.clearComposerSuggestion()
                return true
            }
            return false
        }
        if commandSelector == #selector(NSResponder.insertNewline(_:)) {
            let trimmed = textView.string.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty {
                textView.string = ""
                textView.setSelectedRange(NSRange(location: 0, length: 0))
                composerField.stringValue = ""
                engine.syncComposerState(text: "", selection: NSRange(location: 0, length: 0), focused: true)
                if engine.activeScreen == .minimalChat {
                    engine.submitMinimalChatPrompt(trimmed)
                } else {
                    engine.submitPrompt(trimmed)
                }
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

        let engRef = engine
        cmd.addCompletedHandler { cb in
            let gpuMs = (cb.gpuEndTime - cb.gpuStartTime) * 1000.0
            if gpuMs > 0 {
                Task { @MainActor in
                    engRef.recordGpuFrameTimeMs(gpuMs)
                }
            }
        }
        engine.encodeFrame(
            into: rpd,
            commandBuffer: cmd,
            viewportPt: bounds.size,
            dt: dt
        )
        cmd.present(drawable)
        cmd.commit()
        syncAirlockFrame()
        // 0% idle GPU static-frame pause (`GPU_DIRTY_STATIC_PAUSE_ELIGIBLE`, #15118):
        // render 1 final settled frame displaying `0 FPS · IDLE` + solid caret, then pause DisplayLink.
        if engine.lastStaticPauseEligible {
            idleSettledFrames += 1
            if idleSettledFrames == 4 {
                engine.isMetalIdlePaused = true
            } else if idleSettledFrames >= 5 {
                mtkView.isPaused = true
            }
        } else {
            idleSettledFrames = 0
            engine.isMetalIdlePaused = false
        }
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
        win.title = "Psionic Code — Local Zeratul (Pure-GPU)"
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
        let launchCfg = DesktopLaunchConfig.parse(args: Array(CommandLine.arguments.dropFirst()))
        gpuView.engine.configureLaunch(launchCfg)
        gpuView.autoresizingMask = [.width, .height]
        self.gpuViewRef = gpuView
        win.contentView = gpuView
        win.makeKeyAndOrderFront(nil)
        if launchCfg.screen == .onboarding {
            win.makeFirstResponder(gpuView)
        } else if launchCfg.screen == .minimalChat && launchCfg.mode == .demo {
            win.makeFirstResponder(gpuView)
        } else {
            // Instant-boot (#15119): position airlock, focus composer, and submit Frame 1 immediately
            // without waiting for the next DisplayLink vsync tick.
            gpuView.focusComposerImmediately()
        }
        gpuView.metalView.draw()
        NSApplication.shared.activate(ignoringOtherApps: true)
        self.window = win

        // Defer Dock AppIcon fallback decode off the Frame-1 critical path (Info.plist already supplies CFBundleIconFile).
        DispatchQueue.main.async {
            if let appIcon = Bundle.main.image(forResource: "AppIcon") {
                NSApplication.shared.applicationIconImage = appIcon
            } else {
                let execURL = URL(fileURLWithPath: CommandLine.arguments[0]).resolvingSymlinksInPath()
                let icnsURL = execURL
                    .deletingLastPathComponent()
                    .deletingLastPathComponent()
                    .appendingPathComponent("Resources/AppIcon.icns")
                if let fallbackIcon = NSImage(contentsOf: icnsURL) {
                    NSApplication.shared.applicationIconImage = fallbackIcon
                }
            }
        }
    }

    func windowDidBecomeKey(_ notification: Notification) {
        gpuViewRef?.engine.windowIsActive = true
        gpuViewRef?.wakeMetalLoop()
    }

    func windowDidResignKey(_ notification: Notification) {
        gpuViewRef?.engine.windowIsActive = false
        gpuViewRef?.wakeMetalLoop()
    }

    func windowDidResize(_ notification: Notification) {
        gpuViewRef?.wakeMetalLoop()
    }

    func applicationWillTerminate(_ notification: Notification) {
        gpuViewRef?.engine.shutdownLiveZeratul()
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
    let zeratulReducerAndBurstCoalesceVerified: Bool
    let onboardingChecklistVerified: Bool
    let minimalChatShowcaseVerified: Bool
    let minimalSidebarVerified: Bool
    let fenixSandboxVerified: Bool
    let zeronSuiteVerified: Bool
    let sidebarErgonomicsVerified: Bool
    let telemetry: PureGpuDesktopEngine.TelemetrySnapshot
}

struct LiveZeratulCheckReceipt: Codable {
    let ok: Bool
    let daemonConnected: Bool
    let daemonUrl: String
    let daemonPid: Int
    let qwen4WarmOn8093: Bool
    let qwen4Contested: Bool
    let zealotGateReadyOn8094: Bool
    let zealotCartridgeCount: Int
    let dragoonReadyOn8095: Bool
    let dragoonCompactLoaded: Bool
    let dragoonApplyLoaded: Bool
    let sessionId: String
    let sessionModel: String
    let permissionMode: String
    let turnCompleted: Bool
    let streamedAssistantText: String
    let composerSuggestion: String
    let transcriptItemCount: Int
    let elapsedMs: Int
    let renderedPngPath: String
    let nonBlackPixelRatio: Double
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
private func zeronSuiteSashNonOverlapCheck(_ suite: PureGpuZeronSuiteState) -> Bool {
    guard suite.splitPaneCount >= 2, suite.splitSashCount >= 1 else { return false }
    let p0 = suite.splitOutPanes[0].rect
    let p1 = suite.splitOutPanes[1].rect
    let s0 = suite.splitOutSashes[0].rect
    return (p0.x + p0.z <= s0.x + 0.01) && (s0.x + s0.z <= p1.x + 0.01)
}

@MainActor
private func runSelfTest(args: [String]) -> Int32 {
    // Strictly prohibited activation policy: 0 Dock bounce, 0 focus stealing, 0 audio!
    _ = NSApplication.shared
    NSApplication.shared.setActivationPolicy(.prohibited)
    PureGpuSidebarErgonomicsState.suppressDefaultPersistence = true
    defer { PureGpuSidebarErgonomicsState.suppressDefaultPersistence = false }

    var outPng = ""
    var outDarklitPng = ""
    var outArcadePng = ""
    var outOnboardingPng = ""
    var outOnboardingDonePng = ""
    var outMinimalChatPng = ""
    var outLiveMinimalPng = ""
    var outTBenchPickerPng = ""
    var outTBenchBriefPng = ""
    var outSlashMenuPng = ""
    var outZeroCoreCleanPng = ""
    var outPluginsModalPng = ""
    var outFenixPng = ""
    var outCmdPalettePng = ""
    var outFileTreePng = ""
    var outDiffViewerPng = ""
    var outSplitPanesPng = ""
    var outC12IconRailPng = ""
    var outC12HoverPeekPng = ""
    var outC12RowMenuPng = ""
    var outC12SettingsSubnavPng = ""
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
        case "--out-onboarding-png":
            if idx + 1 < args.count { outOnboardingPng = args[idx + 1]; idx += 1 }
        case "--out-onboarding-done-png":
            if idx + 1 < args.count { outOnboardingDonePng = args[idx + 1]; idx += 1 }
        case "--out-minimal-chat-png":
            if idx + 1 < args.count { outMinimalChatPng = args[idx + 1]; idx += 1 }
        case "--out-live-minimal-png":
            if idx + 1 < args.count { outLiveMinimalPng = args[idx + 1]; idx += 1 }
        case "--out-tbench-picker-png":
            if idx + 1 < args.count { outTBenchPickerPng = args[idx + 1]; idx += 1 }
        case "--out-tbench-brief-png":
            if idx + 1 < args.count { outTBenchBriefPng = args[idx + 1]; idx += 1 }
        case "--out-slash-menu-png":
            if idx + 1 < args.count { outSlashMenuPng = args[idx + 1]; idx += 1 }
        case "--out-zero-core-clean-png":
            if idx + 1 < args.count { outZeroCoreCleanPng = args[idx + 1]; idx += 1 }
        case "--out-plugins-modal-png":
            if idx + 1 < args.count { outPluginsModalPng = args[idx + 1]; idx += 1 }
        case "--out-fenix-png":
            if idx + 1 < args.count { outFenixPng = args[idx + 1]; idx += 1 }
        case "--out-cmd-palette-png":
            if idx + 1 < args.count { outCmdPalettePng = args[idx + 1]; idx += 1 }
        case "--out-file-tree-png":
            if idx + 1 < args.count { outFileTreePng = args[idx + 1]; idx += 1 }
        case "--out-diff-viewer-png":
            if idx + 1 < args.count { outDiffViewerPng = args[idx + 1]; idx += 1 }
        case "--out-split-panes-png":
            if idx + 1 < args.count { outSplitPanesPng = args[idx + 1]; idx += 1 }
        case "--out-c12-icon-rail-png":
            if idx + 1 < args.count { outC12IconRailPng = args[idx + 1]; idx += 1 }
        case "--out-c12-hover-peek-png":
            if idx + 1 < args.count { outC12HoverPeekPng = args[idx + 1]; idx += 1 }
        case "--out-c12-row-menu-png":
            if idx + 1 < args.count { outC12RowMenuPng = args[idx + 1]; idx += 1 }
        case "--out-c12-settings-subnav-png":
            if idx + 1 < args.count { outC12SettingsSubnavPng = args[idx + 1]; idx += 1 }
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
        // Also verify real AppKit hitTest -> mouseDown -> mouseUp delivery on Info button through PassthroughMTKView
        hostView.engine.liveZeratulEnabled = true
        hostView.engine.ingestDaemonEventBatch([
            #"{"seq":1,"timestamp":"2026-12-26T14:51:36.000Z","type":"turn_start","prompt":"Ping"}"#,
            #"{"seq":2,"timestamp":"2026-12-26T14:51:36.500Z","type":"turn_event","event":{"_tag":"Delta","text":"Pong"}}"#,
            #"{"seq":3,"timestamp":"2026-12-26T14:51:36.900Z","type":"turn_event","event":{"_tag":"Done","text":"Pong","metrics":{"tokensPerSecond":88.0,"outputTokens":20,"elapsedMs":400,"ttftMs":500}}}"#
        ], isHydration: false)
        if let cmd3 = hostView.engine.commandQueue.makeCommandBuffer() {
            hostView.engine.encodeFrame(into: rpd, commandBuffer: cmd3, viewportPt: viewport, dt: 1.0 / 60.0)
            cmd3.commit()
            cmd3.waitUntilCompleted()
        }
        var appKitInfoClickOk = false
        if let aIdx = hostView.engine.zeratulItems.lastIndex(where: { $0.kind == .assistant }) {
            let infoR = hostView.engine.rect(for: .zeratulInfo(aIdx))
            let ptInView = CGPoint(x: infoR.midX, y: infoR.midY)
            let ptInWin = hostView.convert(ptInView, to: nil)
            let resolvedHit = hostView.hitTest(ptInWin)
            if let downEv = NSEvent.mouseEvent(with: .leftMouseDown, location: ptInWin, modifierFlags: [], timestamp: 0, windowNumber: offscreenWin.windowNumber, context: nil, eventNumber: 10, clickCount: 1, pressure: 1),
               let upEv = NSEvent.mouseEvent(with: .leftMouseUp, location: ptInWin, modifierFlags: [], timestamp: 0.05, windowNumber: offscreenWin.windowNumber, context: nil, eventNumber: 11, clickCount: 1, pressure: 0)
            {
                resolvedHit?.mouseDown(with: downEv)
                resolvedHit?.mouseUp(with: upEv)
                appKitInfoClickOk = (resolvedHit === hostView) && hostView.engine.zeratulItems[aIdx].infoExpanded
            }
        }
        // Verify Tab-to-accept ghost suggestion inside PureGpuDesktopView Airlock
        hostView.engine.composerText = ""
        hostView.composerField.stringValue = ""
        hostView.engine.composerSuggestion = "Run git status and inspect any remaining changes"
        let acceptedTab = hostView.acceptComposerSuggestionIfPresent()
        let tabSuggestOk = acceptedTab &&
            hostView.engine.composerText == "Run git status and inspect any remaining changes" &&
            hostView.engine.composerSuggestion.isEmpty
        airlockMirrorOk = !hostView.composerField.frame.isEmpty && childrenCount >= 8 && appKitInfoClickOk && tabSuggestOk
        offscreenWin.close()
    }
    let cursorTrackingOk = caretGeomOk && editorCursorSyncOk

    // 3b. Verify Live Zeratul SSE reducer, #authority exploratory tool burst coalescing, & markdown GPU rendering
    var zeratulReducerOk = false
    if let zEng = PureGpuDesktopEngine(dpr: dpr) {
        zEng.liveZeratulEnabled = true
        zEng.windowTrafficLightsInsetPt = 68
        zEng.workspaceCwd = "/Users/christopherdavid/work/openagents"
        zEng.ingestDaemonEventJson(#"{"seq":1,"timestamp":"2026-12-26T14:51:36.000Z","type":"turn_start","prompt":"Inspect local Zeratul stack"}"#, isHydration: false)
        zEng.ingestDaemonEventJson(#"{"seq":2,"timestamp":"2026-12-26T14:51:36.050Z","type":"turn_event","event":{"_tag":"SystemOneNotice","component":"zeratul:status","summary":"S1 Zealot · 8 cartridges · route=direct"}}"#, isHydration: false)
        zEng.ingestDaemonEventJson(#"{"seq":3,"timestamp":"2026-12-26T14:51:36.420Z","type":"turn_event","event":{"_tag":"ReasoningDelta","text":"Checking workspace files..."}}"#, isHydration: false)
        zEng.ingestDaemonEventJson(#"{"seq":4,"timestamp":"2026-12-26T14:51:36.500Z","type":"turn_event","event":{"_tag":"ToolCallStart","id":"tc1","name":"read","rawArgs":"{\"path\":\"AGENTS.md\"}"}}"#, isHydration: false)
        zEng.ingestDaemonEventJson(#"{"seq":5,"timestamp":"2026-12-26T14:51:36.560Z","type":"turn_event","event":{"_tag":"ToolCallResult","id":"tc1","name":"read","ok":true,"preview":"ok"}}"#, isHydration: false)
        zEng.ingestDaemonEventJson(#"{"seq":6,"timestamp":"2026-12-26T14:51:36.600Z","type":"turn_event","event":{"_tag":"ToolCallStart","id":"tc2","name":"grep","rawArgs":"{\"pattern\":\"zeratul\"}"}}"#, isHydration: false)
        zEng.ingestDaemonEventJson(#"{"seq":7,"timestamp":"2026-12-26T14:51:36.650Z","type":"turn_event","event":{"_tag":"ToolCallResult","id":"tc2","name":"grep","ok":true,"preview":"matched"}}"#, isHydration: false)
        zEng.ingestDaemonEventJson(#"{"seq":8,"timestamp":"2026-12-26T14:51:36.700Z","type":"turn_event","event":{"_tag":"Delta","text":"Local **Zeratul** is ready with `psionic/zeratul`."}}"#, isHydration: false)
        // Regression test for multi-step turns (ses_432ffde569a2): intermediate Delta -> Tool -> Reasoning -> final Delta burst + Done
        // must NEVER mutate the earlier assistant card off-screen or leave the bottom without the final assistant response!
        zEng.ingestDaemonEventJson(#"{"seq":9,"timestamp":"2026-12-26T14:51:36.800Z","type":"turn_event","event":{"_tag":"ToolCallStart","id":"tc3","name":"bash","rawArgs":"{\"command\":\"git status -sb\"}"}}"#, isHydration: false)
        zEng.ingestDaemonEventJson(###"{"seq":10,"timestamp":"2026-12-26T14:51:36.900Z","type":"turn_event","event":{"_tag":"ToolCallResult","id":"tc3","name":"bash","ok":true,"preview":"## main...origin/main"}}"###, isHydration: false)
        zEng.ingestDaemonEventJson(#"{"seq":11,"timestamp":"2026-12-26T14:51:37.100Z","type":"turn_event","event":{"_tag":"ReasoningDelta","text":"Working tree is clean now. Ready to output the final summary."}}"#, isHydration: false)
        zEng.ingestDaemonEventBatch([
            #"{"seq":12,"timestamp":"2026-12-26T14:51:37.300Z","type":"turn_event","event":{"_tag":"Delta","text":"**Why it was dirty:** "}}"#,
            #"{"seq":13,"timestamp":"2026-12-26T14:51:37.900Z","type":"turn_event","event":{"_tag":"Delta","text":"uncommitted local work stashed cleanly."}}"#,
            #"{"seq":14,"timestamp":"2026-12-26T14:51:38.100Z","type":"turn_event","event":{"_tag":"Done","text":"**Why it was dirty:** uncommitted local work stashed cleanly.","usage":{"inputTokens":4120,"outputTokens":148},"metrics":{"tokensPerSecond":112.4,"outputTokens":148,"elapsedMs":1316,"ttftMs":420}}}"#,
            #"{"seq":15,"timestamp":"2026-12-26T14:51:38.105Z","type":"turn_complete"}"#
        ], isHydration: false)
        let zRenderOk = renderOffscreenTexture(engine: zEng, viewportPt: viewport, dpr: dpr, frames: 35) != nil
        let burstItem = zEng.zeratulItems.first(where: { $0.kind == .tool })
        let assistantItems = zEng.zeratulItems.filter { $0.kind == .assistant }
        let finalTailIsAssistant = (zEng.zeratulItems.last?.kind == .assistant) &&
            (zEng.zeratulItems.last?.text.contains("uncommitted local work") == true) &&
            (assistantItems.count == 2) &&
            (assistantItems.first?.text == "Local **Zeratul** is ready with `psionic/zeratul`.")

        // Verify smooth Coax spring animation when expanding & contracting Reasoning cards (zero overshoot)!
        var thinkingAnimOk = false
        if let thIdx = zEng.zeratulItems.lastIndex(where: { $0.kind == .thinking }) {
            let collapsedAnim = zEng.zeratulItems[thIdx].expandAnim
            let toggleRect = zEng.rect(for: .zeratulToggle(thIdx))
            let toggleCenter = CGPoint(x: toggleRect.midX, y: toggleRect.midY)
            zEng.handleMouseDown(at: toggleCenter)
            zEng.handleMouseUp(at: toggleCenter)
            _ = renderOffscreenTexture(engine: zEng, viewportPt: viewport, dpr: dpr, frames: 5)
            let midExpandAnim = zEng.zeratulItems[thIdx].expandAnim
            _ = renderOffscreenTexture(engine: zEng, viewportPt: viewport, dpr: dpr, frames: 35)
            let fullExpandAnim = zEng.zeratulItems[thIdx].expandAnim

            // Contract back down and confirm smooth zero-bounce spring trajectory
            zEng.handleMouseDown(at: toggleCenter)
            zEng.handleMouseUp(at: toggleCenter)
            _ = renderOffscreenTexture(engine: zEng, viewportPt: viewport, dpr: dpr, frames: 5)
            let midCollapseAnim = zEng.zeratulItems[thIdx].expandAnim
            _ = renderOffscreenTexture(engine: zEng, viewportPt: viewport, dpr: dpr, frames: 35)
            let fullCollapseAnim = zEng.zeratulItems[thIdx].expandAnim

            thinkingAnimOk =
                collapsedAnim < 0.05 &&
                midExpandAnim > 0.10 && midExpandAnim < 0.95 &&
                fullExpandAnim > 0.95 && fullExpandAnim <= 1.0 &&
                midCollapseAnim > 0.05 && midCollapseAnim < 0.90 &&
                fullCollapseAnim < 0.05 && fullCollapseAnim >= 0.0
        }

        // Verify per-message Info metadata drawer: hidden by default, animates open to show TTFT + tok/s, collapses back
        var msgInfoOk = false
        if let aIdx = zEng.zeratulItems.lastIndex(where: { $0.kind == .assistant }) {
            let hiddenByDefault = !zEng.zeratulItems[aIdx].infoExpanded && zEng.zeratulItems[aIdx].infoExpandAnim < 0.01
            let baseH = zEng.zeratulItems[aIdx].contentHeight
            let summary = zEng.zeratulItems[aIdx].metrics.formattedSummary()
            let infoRect = zEng.rect(for: .zeratulInfo(aIdx))
            let infoCenter = CGPoint(x: infoRect.midX, y: infoRect.midY)
            zEng.handleMouseDown(at: infoCenter)
            zEng.handleMouseUp(at: infoCenter)
            _ = renderOffscreenTexture(engine: zEng, viewportPt: viewport, dpr: dpr, frames: 5)
            let midInfo = zEng.zeratulItems[aIdx].infoExpandAnim
            _ = renderOffscreenTexture(engine: zEng, viewportPt: viewport, dpr: dpr, frames: 35)
            let openInfo = zEng.zeratulItems[aIdx].infoExpandAnim
            let expandedH = zEng.zeratulItems[aIdx].contentHeight
            zEng.handleMouseDown(at: infoCenter)
            zEng.handleMouseUp(at: infoCenter)
            _ = renderOffscreenTexture(engine: zEng, viewportPt: viewport, dpr: dpr, frames: 35)
            let closedInfo = zEng.zeratulItems[aIdx].infoExpandAnim
            msgInfoOk =
                hiddenByDefault &&
                !infoRect.isEmpty &&
                summary.contains("112.4 tok/s") &&
                summary.contains("420ms TTFT") &&
                midInfo > 0.10 && midInfo < 0.95 &&
                openInfo > 0.95 &&
                expandedH > baseH + 30.0 &&
                closedInfo < 0.05
        }

        // Verify Metal GPU lock-conflict prompt card renders & handles Wait/Cloud actions without disturbing running benchmarks
        zEng.lockConflictPrompt = ZeratulLockConflictPrompt(
            holderPid: 22127,
            holderCmd: "psionic-qwen4-serve",
            reason: "local PQ4A engine is busy with another request"
        )
        _ = renderOffscreenTexture(engine: zEng, viewportPt: viewport, dpr: dpr, frames: 3)
        let waitBtnRect = zEng.rect(for: .lockWaitLocal)
        let cloudBtnRect = zEng.rect(for: .lockUseCloud)
        let takeBtnRect = zEng.rect(for: .lockTakeOver)
        zEng.handleMouseDown(at: CGPoint(x: waitBtnRect.midX, y: waitBtnRect.midY))
        zEng.handleMouseUp(at: CGPoint(x: waitBtnRect.midX, y: waitBtnRect.midY))
        let lockPromptOk =
            !waitBtnRect.isEmpty &&
            !cloudBtnRect.isEmpty &&
            !takeBtnRect.isEmpty &&
            zEng.lockConflictPrompt == nil &&
            zEng.waitingForLocalMetal

        // Verify GFM Markdown table parsing, alignment, inline code pills, and GPU table decor layout
        var mdTableItem = ZeratulTranscriptItem(
            id: "md_table_test",
            kind: .assistant,
            title: "Zeratul · Cloud PQ4A",
            text: """
            Fast-forwarded 2 commits:

            | Hash | Files | Message |
            |:-----|------:|---------|
            | `19c4d9a` | 7 | feat(psionic-desktop): PQ4A Tab-to-accept follow-up suggestions |
            | `da8bf8b` | 2 | fix(psionic-desktop): route clicks via **PassthroughMTKView** |

            All checks green.
            """,
            expanded: true,
            expandAnim: 1.0
        )
        zEng.ensureZeratulItemLayout(&mdTableItem, maxWidth: 740)
        let hasOuterBox = mdTableItem.tableDecorRects.contains(where: { $0.kind == .outerBox })
        let hasHeaderBand = mdTableItem.tableDecorRects.contains(where: { $0.kind == .headerBand })
        let hasHeaderDiv = mdTableItem.tableDecorRects.contains(where: { $0.kind == .headerDivider })
        let hasColDiv = mdTableItem.tableDecorRects.filter({ $0.kind == .colDivider }).count == 2
        let hasCodePills = mdTableItem.pillRects.count >= 2
        let markdownTableOk = hasOuterBox && hasHeaderBand && hasHeaderDiv && hasColDiv && hasCodePills && mdTableItem.contentHeight > 140

        zeratulReducerOk =
            zRenderOk &&
            thinkingAnimOk &&
            msgInfoOk &&
            finalTailIsAssistant &&
            lockPromptOk &&
            markdownTableOk &&
            zEng.zeratulTurnStatus == "idle" &&
            (burstItem?.burstCount == 2) &&
            zEng.lastSlabCount >= 18 &&
            zEng.lastGlyphCount >= 150
    }

    // 3c. Verify feature-flag screen/mode router + Zeratul Onboarding checklist (empty box -> spinner -> green check)
    var onboardingOk = false
    if let obEng = PureGpuDesktopEngine(dpr: dpr) {
        let parsedCli = DesktopLaunchConfig.parse(args: ["--screen", "onboarding", "--mode", "demo", "--manual"], env: [:])
        let parsedEnv = DesktopLaunchConfig.parse(args: [], env: ["PSIONIC_DESKTOP_SCREEN": "onboarding", "PSIONIC_DESKTOP_MODE": "live"])
        let flagParseOk =
            parsedCli.screen == .onboarding &&
            parsedCli.mode == .demo &&
            !parsedCli.onboardingAutoAdvance &&
            parsedEnv.screen == .onboarding &&
            parsedEnv.mode == .live

        obEng.windowTrafficLightsInsetPt = 68
        obEng.configureLaunch(parsedCli)
        let hasBgTex = obEng.onboardingBgTexture != nil
        let initialAllPending = obEng.onboarding.phases.count == 6 && obEng.onboarding.phases.allSatisfy { $0.status == .pending }

        // Step 1 -> Phase 0 becomes spinner; Step 2 -> Phase 0 green check + Phase 1 spinner; Step 3 -> Phase 1 green check + Phase 2 spinner
        obEng.stepOnboardingPhase()
        let p0Loading = obEng.onboarding.phases[0].status == .loading && obEng.onboarding.phases[1].status == .pending
        obEng.stepOnboardingPhase()
        let p0DoneP1Loading = obEng.onboarding.phases[0].status == .done && obEng.onboarding.phases[1].status == .loading && obEng.onboarding.phases[2].status == .pending
        obEng.stepOnboardingPhase()
        let midStateOk = obEng.onboarding.phases[0].status == .done &&
            obEng.onboarding.phases[1].status == .done &&
            obEng.onboarding.phases[2].status == .loading &&
            obEng.onboarding.phases[3].status == .pending

        let midRender = renderOffscreenTexture(engine: obEng, viewportPt: viewport, dpr: dpr, frames: 18)
        if !outOnboardingPng.isEmpty, let midRender {
            try? writeBGRA8ToPNG(rawBGRA: midRender.rawBGRA, widthPx: midRender.widthPx, heightPx: midRender.heightPx, outPath: outOnboardingPng)
        }

        // Click the rendered Step button to advance until all 6 phases show green checks
        for _ in 0..<4 {
            let stepR = obEng.rect(for: .onboardingStep)
            if !stepR.isEmpty {
                let pt = CGPoint(x: stepR.midX, y: stepR.midY)
                obEng.handleMouseDown(at: pt)
                obEng.handleMouseUp(at: pt)
            }
        }
        let allSixDone = obEng.onboarding.allDone && obEng.onboarding.phases.allSatisfy { $0.status == .done }
        let doneRender = renderOffscreenTexture(engine: obEng, viewportPt: viewport, dpr: dpr, frames: 20)
        if !outOnboardingDonePng.isEmpty, let doneRender {
            try? writeBGRA8ToPNG(rawBGRA: doneRender.rawBGRA, widthPx: doneRender.widthPx, heightPx: doneRender.heightPx, outPath: outOnboardingDonePng)
        }

        // Click "Enter Psionic Code" button under manual mode and confirm transition to Minimal Chat
        let enterR = obEng.rect(for: .onboardingEnterWorkbench)
        var enteredMinimalChat = false
        if !enterR.isEmpty {
            let pt = CGPoint(x: enterR.midX, y: enterR.midY)
            obEng.handleMouseDown(at: pt)
            obEng.handleMouseUp(at: pt)
            enteredMinimalChat = (obEng.activeScreen == .minimalChat)
            obEng.shutdownLiveZeratul()
        }

        onboardingOk = flagParseOk && hasBgTex && initialAllPending && p0Loading && p0DoneP1Loading && midStateOk && (midRender != nil) && allSixDone && (doneRender != nil) && enteredMinimalChat
    }

    // 3d. Verify automatic onboarding -> minimal chat transition + Zeratul intro -> simulated typing -> syntax-highlighted code block
    var minimalChatOk = false
    var minimalSidebarOk = false
    if let mcEng = PureGpuDesktopEngine(dpr: dpr) {
        let tmpMcLedger = FileManager.default.temporaryDirectory
            .appendingPathComponent("psionic-mc-ledger-\(UUID().uuidString).json").path
        defer { try? FileManager.default.removeItem(atPath: tmpMcLedger) }
        mcEng.pluginRegistry.ledgerPathOverride = tmpMcLedger
        mcEng.pluginRegistry.enableAllUiPluginsForTesting()
        mcEng.windowTrafficLightsInsetPt = 68
        let autoCfg = DesktopLaunchConfig.parse(args: ["--screen", "onboarding", "--mode", "demo"], env: [:])
        mcEng.configureLaunch(autoCfg)
        // Step 60 Hz clock (~14s = 840 ticks) so onboarding completes AND auto-transitions into minimalChat with zero click!
        var autoTransitioned = false
        var sawSimTyping = false
        let dtStep: Float = 1.0 / 60.0
        for _ in 0..<900 {
            mcEng.simClock += Double(dtStep)
            if mcEng.activeScreen == .onboarding {
                mcEng.tickOnboarding(dt: dtStep)
            } else if mcEng.activeScreen == .minimalChat {
                autoTransitioned = true
                mcEng.tickMinimalChat(dt: dtStep)
                if mcEng.minimalChat.demoStage == .simTyping && !mcEng.composerText.isEmpty {
                    sawSimTyping = true
                }
                if mcEng.minimalChat.demoStage == .complete {
                    break
                }
            }
        }
        // Finish streaming any remaining frames for crisp PNG capture
        if mcEng.minimalChat.demoStage != .complete {
            mcEng.fastForwardMinimalChatDemoForSnapshot()
        }
        let mcRender = renderOffscreenTexture(engine: mcEng, viewportPt: viewport, dpr: dpr, frames: 15)
        if !outMinimalChatPng.isEmpty, let mcRender {
            try? writeBGRA8ToPNG(rawBGRA: mcRender.rawBGRA, widthPx: mcRender.widthPx, heightPx: mcRender.heightPx, outPath: outMinimalChatPng)
        }
        // Verify Pure-GPU Left Sidebar: rendered hit targets, 6-state triage filter, repo collapse/expand, row select, and 3-state open cycle
        do {
            let tmpSbLayout = FileManager.default.temporaryDirectory.appendingPathComponent("psionic-sb-test-\(UUID().uuidString).json").path
            mcEng.sidebarErgo.layoutPathOverride = tmpSbLayout
            defer { try? FileManager.default.removeItem(atPath: tmpSbLayout) }
            let sbOuterOk = mcEng.minimalChatSidebar.isOpen && mcEng.minimalChatSidebar.openAnim > 0.95 && mcEng.minimalChatSidebar.sidebarOuterRect.width >= 216
            let reviewTabRect = mcEng.rect(for: .minimalSidebarTriage(2))
            var triageOk = false
            if !reviewTabRect.isEmpty {
                let pt = CGPoint(x: reviewTabRect.midX, y: reviewTabRect.midY)
                mcEng.handleMouseDown(at: pt)
                mcEng.handleMouseUp(at: pt)
                _ = renderOffscreenTexture(engine: mcEng, viewportPt: viewport, dpr: dpr, frames: 3)
                let switchedToReview = (mcEng.minimalChatSidebar.triageFilter == .readyForReview)
                let allTabRect = mcEng.rect(for: .minimalSidebarTriage(0))
                if !allTabRect.isEmpty {
                    let ptAll = CGPoint(x: allTabRect.midX, y: allTabRect.midY)
                    mcEng.handleMouseDown(at: ptAll)
                    mcEng.handleMouseUp(at: ptAll)
                    _ = renderOffscreenTexture(engine: mcEng, viewportPt: viewport, dpr: dpr, frames: 3)
                }
                triageOk = switchedToReview && (mcEng.minimalChatSidebar.triageFilter == .all)
            }
            let repoRect = mcEng.rect(for: .minimalSidebarRepoToggle("psionic"))
            var repoToggleOk = false
            if !repoRect.isEmpty {
                let pt = CGPoint(x: repoRect.midX, y: repoRect.midY)
                mcEng.handleMouseDown(at: pt)
                mcEng.handleMouseUp(at: pt)
                _ = renderOffscreenTexture(engine: mcEng, viewportPt: viewport, dpr: dpr, frames: 30)
                let collapsed = mcEng.minimalChatSidebar.collapsedRepoIds.contains("psionic") && (mcEng.minimalChatSidebar.repoExpandAnim["psionic"] ?? 1.0) < 0.05
                mcEng.handleMouseDown(at: pt)
                mcEng.handleMouseUp(at: pt)
                _ = renderOffscreenTexture(engine: mcEng, viewportPt: viewport, dpr: dpr, frames: 30)
                repoToggleOk = collapsed && !mcEng.minimalChatSidebar.collapsedRepoIds.contains("psionic")
            }
            let rowRect = mcEng.rect(for: .minimalSidebarMockRow("mock-oa-tbench"))
            var rowSelectOk = false
            if !rowRect.isEmpty {
                let pt = CGPoint(x: rowRect.midX, y: rowRect.midY)
                mcEng.handleMouseDown(at: pt)
                mcEng.handleMouseUp(at: pt)
                rowSelectOk = (mcEng.minimalChatSidebar.selectedMockSessionId == "mock-oa-tbench")
            }
            let togRect = mcEng.rect(for: .minimalSidebarToggle)
            var toggleSlideOk = false
            if !togRect.isEmpty {
                let pt = CGPoint(x: togRect.midX, y: togRect.midY)
                // Expanded -> Rail (60pt)
                mcEng.handleMouseDown(at: pt)
                mcEng.handleMouseUp(at: pt)
                _ = renderOffscreenTexture(engine: mcEng, viewportPt: viewport, dpr: dpr, frames: 12)
                let inRail = (mcEng.sidebarErgo.openMode == .rail) && (abs(mcEng.minimalChatSidebar.sidebarOuterRect.width - 60.0) < 1.0)
                // Rail -> Hidden (0pt)
                mcEng.handleMouseDown(at: pt)
                mcEng.handleMouseUp(at: pt)
                _ = renderOffscreenTexture(engine: mcEng, viewportPt: viewport, dpr: dpr, frames: 35)
                let slidClosed = (mcEng.sidebarErgo.openMode == .hidden) && !mcEng.minimalChatSidebar.isOpen && mcEng.minimalChatSidebar.openAnim < 0.05
                // Hidden -> Expanded
                mcEng.handleMouseDown(at: pt)
                mcEng.handleMouseUp(at: pt)
                _ = renderOffscreenTexture(engine: mcEng, viewportPt: viewport, dpr: dpr, frames: 35)
                toggleSlideOk = inRail && slidClosed && (mcEng.sidebarErgo.openMode == .expanded) && mcEng.minimalChatSidebar.isOpen && mcEng.minimalChatSidebar.openAnim > 0.95
            }
            minimalSidebarOk = sbOuterOk && triageOk && repoToggleOk && rowSelectOk && toggleSlideOk
        }
        let hasThreeTurns = mcEng.minimalChat.messages.count == 3
        let hasCodeBlock = mcEng.minimalChat.messages.last?.blocks.contains(where: {
            if case .code(_, let name, _, let lines) = $0 { return name == "ring-buffer.ts" && lines.count >= 16 }
            return false
        }) == true
        // Also verify live-mode minimal chat parses real SSE fenced code blocks + expandable Reasoning/Tool + Info metadata drawer
        var liveMinimalOk = false
        if let liveMc = PureGpuDesktopEngine(dpr: dpr) {
            liveMc.windowTrafficLightsInsetPt = 68
            liveMc.liveZeratulEnabled = true
            liveMc.enterMinimalChat(mode: .live, startDemoScript: false)
            liveMc.ingestDaemonEventBatch([
                #"{"seq":1,"timestamp":"2026-12-26T14:51:36.000Z","type":"turn_start","prompt":"Write a tiny factorial in TypeScript"}"#,
                #"{"seq":2,"timestamp":"2026-12-26T14:51:36.120Z","type":"turn_event","event":{"_tag":"ReasoningDelta","text":"Step 1: Checking edge case n <= 1 and inspecting repository structure.\nStep 2: Verifying shift sequence modulo 26 for interleaved keys.\nStep 3: Testing even indices (0, 2, 4, ...) and odd indices (1, 3, 5, ...).\nStep 4: Confirming non-alpha character preservation across ciphertext.\nStep 5: Checking case preservation on uppercase and lowercase letters.\nStep 6: Verifying TypeScript arrow function handles n = 0 and n = 1.\nStep 7: Running git status and checking test suite baseline.\nStep 8: Reviewing module boundaries and strict TypeScript types.\nStep 9: Checking stack depth for small integer factorials.\nStep 10: Confirming zero heap allocations in base case.\nStep 11: Verifying tail semantics and numeric bounds.\nStep 12: Checking markdown table formatting for summary.\nStep 13: Confirming fenced TypeScript syntax highlighting.\nStep 14: Reviewing copy-button payload registration.\nStep 15: Checking darklit/psionic contrast ratios.\nStep 16: Confirming zero loading indicators on boot.\nStep 17: Verifying final output structure.\nStep 18: Ready to write clean solution and verify output."}}"#,
                #"{"seq":3,"timestamp":"2026-12-26T14:51:36.180Z","type":"turn_event","event":{"_tag":"ToolCallStart","id":"t0","name":"read","rawArgs":"{\"path\":\"packages/shared/src/tbench-workbench.ts\"}"}}"#,
                #"{"seq":4,"timestamp":"2026-12-26T14:51:36.220Z","type":"turn_event","event":{"_tag":"ToolCallResult","id":"t0","name":"read","ok":true,"preview":"export const TBENCH_WORKBENCH_TASKS = [...]"}}"#,
                #"{"seq":5,"timestamp":"2026-12-26T14:51:36.250Z","type":"turn_event","event":{"_tag":"ToolCallStart","id":"t1","name":"bash","rawArgs":"{\"command\":\"git status -sb && ls -la packages/\"}"}}"#,
                ###"{"seq":6,"timestamp":"2026-12-26T14:51:36.320Z","type":"turn_event","event":{"_tag":"ToolCallResult","id":"t1","name":"bash","ok":true,"preview":"## main...origin/main\nline 1\nline 2\nline 3\nline 4\nline 5\nline 6\nline 7\nline 8\nline 9\nline 10\nline 11\nline 12\nline 13\nline 14"}}"###,
                #"{"seq":7,"timestamp":"2026-12-26T14:51:36.360Z","type":"turn_event","event":{"_tag":"ToolCallStart","id":"t2","name":"edit","rawArgs":"{\"path\":\"src/fact.ts\"}"}}"#,
                ###"{"seq":8,"timestamp":"2026-12-26T14:51:36.410Z","type":"turn_event","event":{"_tag":"ToolCallResult","id":"t2","name":"edit","ok":true,"preview":"-export const fact = (n: number) => n\n+export const fact = (n: number): number => n <= 1 ? 1 : n * fact(n - 1)"}}"###,
                #"{"seq":9,"timestamp":"2026-12-26T14:51:36.500Z","type":"turn_event","event":{"_tag":"Delta","text":"**psionic-mobile — Build 33 (v0.7.0)**\n\n| Check | Status |\n|-------|--------|\n| TypeScript | Clean (`tsc --noEmit` exit 0) |\n| Tests | 27 files / 122 tests — all passing (3.67s) |\n| Git | No uncommitted changes |\n| Latest commit | `6e3bc89072` — OARP1 compressed repo pack, CoW overlay, 1-HTTP GitHub sync & bundled OpenAgents demo |\n\n```ts\nexport const fact = (n: number): number => n <= 1 ? 1 : n * fact(n - 1)\n```\nStatus: Green."}}"#,
                #"{"seq":10,"timestamp":"2026-12-26T14:51:36.800Z","type":"turn_event","event":{"_tag":"Done","text":"**psionic-mobile — Build 33 (v0.7.0)**\n\n| Check | Status |\n|-------|--------|\n| TypeScript | Clean (`tsc --noEmit` exit 0) |\n| Tests | 27 files / 122 tests — all passing (3.67s) |\n| Git | No uncommitted changes |\n| Latest commit | `6e3bc89072` — OARP1 compressed repo pack, CoW overlay, 1-HTTP GitHub sync & bundled OpenAgents demo |\n\n```ts\nexport const fact = (n: number): number => n <= 1 ? 1 : n * fact(n - 1)\n```\nStatus: Green.","usage":{"inputTokens":1840,"outputTokens":88},"metrics":{"tokensPerSecond":96.2,"outputTokens":88,"elapsedMs":910,"ttftMs":220}}}"#,
                #"{"seq":11,"timestamp":"2026-12-26T14:51:36.810Z","type":"turn_complete"}"#
            ], isHydration: false)
            _ = renderOffscreenTexture(engine: liveMc, viewportPt: viewport, dpr: dpr, frames: 25)

            // 1. Verify exact Zeron `activity.luau`: tool & diff items start collapsed (`!expanded`) AND completed group auto-collapses to 26pt summary header
            let toolsDefaultCollapsedOk = liveMc.zeratulItems
                .filter { $0.kind == .tool || $0.kind == .diff }
                .allSatisfy { !$0.expanded && $0.expandAnim < 0.05 }
            var groupToggleOk = false
            if let firstAct = liveMc.zeratulItems.first(where: { $0.kind == .thinking || $0.kind == .tool || $0.kind == .diff }) {
                let gKey = firstAct.id
                let collapsedByDefault = (liveMc.minimalChat.zeronActivityGroupAnim[gKey] ?? 1.0) < 0.05
                let gRect = liveMc.rect(for: .zeronActivityGroup(gKey))
                if !gRect.isEmpty {
                    let pt = CGPoint(x: gRect.midX, y: gRect.midY)
                    liveMc.handleMouseDown(at: pt)
                    liveMc.handleMouseUp(at: pt)
                    _ = renderOffscreenTexture(engine: liveMc, viewportPt: viewport, dpr: dpr, frames: 35)
                    groupToggleOk = collapsedByDefault && (liveMc.minimalChat.zeronActivityGroupAnim[gKey] ?? 0.0) > 0.95
                }
            }

            // Keep the Activity Group scrolled into view while testing Thought + Bash tool expand/scroll
            liveMc.minimalChat.isFollowingTail = false
            liveMc.minimalChat.scrollY = 0
            _ = renderOffscreenTexture(engine: liveMc, viewportPt: viewport, dpr: dpr, frames: 4)

            // 2. Verify collapsible labeled Thought header (`Thought · N lines`) + fixed-height scrollable Reasoning inner viewport:
            //    - Settled thought starts collapsed to header, clicking expands the 15-line scrollable viewport
            //    - Starts auto-following tail (scrollY == maxScrollY > 0)
            //    - Scrolling UP inside reasoning breaks inner autoscroll (isFollowingTail == false, scrollY decreases)
            //    - Scrolling back DOWN to bottom re-engages autoscroll (isFollowingTail == true)
            var reasoningScrollOk = false
            var reasoningExpandedOk = false
            if let rIdx = liveMc.zeratulItems.firstIndex(where: { $0.kind == .thinking }) {
                let rId = liveMc.zeratulItems[rIdx].id
                let rRect = liveMc.rect(for: .zeratulToggle(rIdx))
                if !rRect.isEmpty {
                    let pt = CGPoint(x: rRect.midX, y: rRect.midY)
                    liveMc.handleMouseDown(at: pt)
                    liveMc.handleMouseUp(at: pt)
                    _ = renderOffscreenTexture(engine: liveMc, viewportPt: viewport, dpr: dpr, frames: 35)
                    reasoningExpandedOk = liveMc.zeratulItems[rIdx].expanded && liveMc.zeratulItems[rIdx].expandAnim > 0.95
                }
                if let before = liveMc.minimalChat.zeronInnerScrolls[rId], before.maxScrollY > 5.0 && !before.rect.isEmpty {
                    let center = CGPoint(x: before.rect.midX, y: before.rect.midY)
                    let startedAtTail = before.isFollowingTail && abs(before.scrollY - before.maxScrollY) < 2.0
                    liveMc.handleScroll(deltaYPt: 40.0, at: center, viewportWidthPt: Float(viewport.width))
                    let afterUp = liveMc.minimalChat.zeronInnerScrolls[rId]
                    let brokeFollow = (afterUp?.isFollowingTail == false) && ((afterUp?.scrollY ?? before.scrollY) < before.scrollY - 5.0)
                    liveMc.handleScroll(deltaYPt: -120.0, at: center, viewportWidthPt: Float(viewport.width))
                    let afterDown = liveMc.minimalChat.zeronInnerScrolls[rId]
                    let resumedFollow = (afterDown?.isFollowingTail == true)
                    reasoningScrollOk = startedAtTail && brokeFollow && resumedFollow
                }
            }
            var toolCompactExpandOk = false
            if let tIdx = liveMc.zeratulItems.firstIndex(where: { $0.kind == .tool && $0.toolName == "bash" }) {
                let collapsedRect = liveMc.rect(for: .zeratulToggle(tIdx))
                let collapsedHeightOk = !collapsedRect.isEmpty && collapsedRect.height <= 28.0
                if !collapsedRect.isEmpty {
                    let pt = CGPoint(x: collapsedRect.midX, y: collapsedRect.midY)
                    liveMc.handleMouseDown(at: pt)
                    liveMc.handleMouseUp(at: pt)
                    _ = renderOffscreenTexture(engine: liveMc, viewportPt: viewport, dpr: dpr, frames: 35)
                    toolCompactExpandOk = collapsedHeightOk && liveMc.zeratulItems[tIdx].expanded && liveMc.zeratulItems[tIdx].expandAnim > 0.95
                }
            }
            // Scroll to tail so the assistant turn (GFM table, syntax-highlighted code block, Copy button, Info drawer) is in view
            liveMc.minimalChat.isFollowingTail = true
            _ = renderOffscreenTexture(engine: liveMc, viewportPt: viewport, dpr: dpr, frames: 18)

            var infoExpandedOk = false
            if let aIdx = liveMc.zeratulItems.lastIndex(where: { $0.kind == .assistant }) {
                let iRect = liveMc.rect(for: .zeratulInfo(aIdx))
                if !iRect.isEmpty {
                    let pt = CGPoint(x: iRect.midX, y: iRect.midY)
                    liveMc.handleMouseDown(at: pt)
                    liveMc.handleMouseUp(at: pt)
                    _ = renderOffscreenTexture(engine: liveMc, viewportPt: viewport, dpr: dpr, frames: 35)
                    infoExpandedOk = liveMc.zeratulItems[aIdx].infoExpanded && liveMc.zeratulItems[aIdx].infoExpandAnim > 0.95
                }
            }

            let liveCopyOk = !liveMc.minimalChat.liveCopyPayloads.isEmpty &&
                liveMc.minimalChat.liveCopyPayloads[0]?.rawCode.contains("export const fact") == true

            liveMc.minimalChat.isFollowingTail = true
            let liveRender = renderOffscreenTexture(engine: liveMc, viewportPt: viewport, dpr: dpr, frames: 18)
            if !outLiveMinimalPng.isEmpty, let liveRender {
                try? writeBGRA8ToPNG(rawBGRA: liveRender.rawBGRA, widthPx: liveRender.widthPx, heightPx: liveRender.heightPx, outPath: outLiveMinimalPng)
            }
            let liveTableParsedOk = liveMc.minimalChat.tableLayoutCache.values.contains { entry in
                let d = entry.layout.decorRects
                return d.contains(where: { $0.kind == .outerBox }) &&
                    d.contains(where: { $0.kind == .headerBand }) &&
                    d.contains(where: { $0.kind == .headerDivider }) &&
                    d.contains(where: { $0.kind == .colDivider }) &&
                    entry.layout.pillRects.count >= 2 &&
                    entry.layout.height > 120
            }
            liveMinimalOk = (liveRender != nil) &&
                toolsDefaultCollapsedOk &&
                groupToggleOk &&
                reasoningScrollOk &&
                reasoningExpandedOk &&
                toolCompactExpandOk &&
                infoExpandedOk &&
                liveTableParsedOk &&
                liveCopyOk

            // Verify Zero-Core default clean boot + live plugin toggling + Bare Model Mode
            let tmpZcLedger = FileManager.default.temporaryDirectory
                .appendingPathComponent("psionic-zc-ledger-\(UUID().uuidString).json").path
            defer { try? FileManager.default.removeItem(atPath: tmpZcLedger) }
            liveMc.pluginRegistry.ledgerPathOverride = tmpZcLedger
            liveMc.pluginRegistry.resetDefaults(persist: false)
            liveMc.reconcileUiAfterPluginChange()

            let cleanRender = renderOffscreenTexture(engine: liveMc, viewportPt: viewport, dpr: dpr, frames: 4)
            let defaultTBenchHidden = liveMc.rect(for: .tbenchChip).isEmpty && liveMc.rect(for: .minimalSidebarNav(2)).isEmpty
            let defaultFenixHidden = liveMc.rect(for: .fenixRepoBadge).isEmpty && liveMc.rect(for: .minimalSidebarNav(3)).isEmpty && liveMc.rect(for: .fenixDemoChip(0)).isEmpty
            let defaultTriageHidden = liveMc.rect(for: .minimalSidebarTriage(0)).isEmpty
            let defaultFilesHidden = liveMc.rect(for: .zeronSidebarTab(1)).isEmpty && liveMc.rect(for: .zeronDiffToggleButton).isEmpty
            let defaultSplitHidden = liveMc.rect(for: .zeronSplitToggleButton).isEmpty
            let defaultPluginsNavPresent = !liveMc.rect(for: .minimalSidebarNav(4)).isEmpty
            liveMc.syncComposerState(text: "/", selection: NSRange(location: 1, length: 0), focused: true)
            liveMc.handleComposerTextChangedForTBench()
            let defaultSlashNoTBench = liveMc.slashMenu.isOpen &&
                !liveMc.slashMenu.filteredCommands.contains(where: { $0.id == "tbench" }) &&
                liveMc.slashMenu.filteredCommands.contains(where: { $0.id == "plugins" })
            liveMc.syncComposerState(text: "", selection: NSRange(location: 0, length: 0), focused: true)
            liveMc.handleComposerTextChangedForTBench()
            if !outZeroCoreCleanPng.isEmpty, let cleanRender {
                try? writeBGRA8ToPNG(rawBGRA: cleanRender.rawBGRA, widthPx: cleanRender.widthPx, heightPx: cleanRender.heightPx, outPath: outZeroCoreCleanPng)
            }

            // Open Plugins Control Center modal -> capture PNG -> test Bare Model Mode -> reset -> enable oa-tbench
            liveMc.openPluginsControlCenter()
            let pluginsRender = renderOffscreenTexture(engine: liveMc, viewportPt: viewport, dpr: dpr, frames: 3)
            let pluginsModalOk = liveMc.pluginRegistry.isControlCenterOpen && !liveMc.pluginRegistry.controlCenterRect.isEmpty && !liveMc.rect(for: .pluginToggleRow(DesktopPluginId.tbench)).isEmpty
            if !outPluginsModalPng.isEmpty, let pluginsRender {
                try? writeBGRA8ToPNG(rawBGRA: pluginsRender.rawBGRA, widthPx: pluginsRender.widthPx, heightPx: pluginsRender.heightPx, outPath: outPluginsModalPng)
            }
            liveMc.disableAllDesktopPlugins()
            liveMc.closePluginsControlCenter()
            liveMc.syncComposerState(text: "/", selection: NSRange(location: 1, length: 0), focused: true)
            liveMc.handleComposerTextChangedForTBench()
            let bareIds = Set(liveMc.slashMenu.filteredCommands.map(\.id))
            let bareModelSlashOk = liveMc.pluginRegistry.bareModelMode && bareIds == Set(["plugins", "exit"])
            liveMc.resetDesktopPluginsToDefaults()
            liveMc.toggleDesktopPlugin(id: DesktopPluginId.tbench)
            let tbenchEnabledOk = liveMc.isPluginEnabled(DesktopPluginId.tbench)
            let zeroCoreOk = defaultTBenchHidden && defaultFenixHidden && defaultTriageHidden && defaultFilesHidden && defaultSplitHidden && defaultPluginsNavPresent && defaultSlashNoTBench && pluginsModalOk && bareModelSlashOk && tbenchEnabledOk

            // Also verify chat-centric `/tbench` / bare `tbench` picker + warm badges + telemetry strip (now that oa-tbench is enabled!)
            liveMc.syncComposerState(text: "/tbench", selection: NSRange(location: 7, length: 0), focused: true)
            liveMc.handleComposerTextChangedForTBench()
            let fallbackTasks = liveMc.tbenchWorkbench.catalog.tasks.map { t -> TBenchWorkbenchTask in
                let isWarm = (t.slug == "interleaved-vigenere" || t.slug == "uefi-bootkit" || t.slug == "layout-config-recreation" || t.slug == "production-planning")
                return TBenchWorkbenchTask(
                    slug: t.slug, suite: t.suite, split: t.split, domain: t.domain, group: t.group,
                    starterPresetOrder: t.starterPresetOrder, headline: t.headline, whatItTeaches: t.whatItTeaches,
                    baselineSignal: t.baselineSignal, estimatedMinutes: t.estimatedMinutes,
                    warmStatus: isWarm ? .warm : .cold, envImageWarm: isWarm, verifierImageWarm: isWarm,
                    imageSizeLabel: isWarm ? (t.slug == "interleaved-vigenere" ? "215MB" : t.slug == "uefi-bootkit" ? "440MB" : t.slug == "production-planning" ? "282MB" : "7.01GB") : nil,
                    taskDirPresent: true, lastWarmError: nil
                )
            }
            liveMc.tbenchWorkbench.catalog = TBenchWorkbenchCatalogSnapshot(
                schema: liveMc.tbenchWorkbench.catalog.schema,
                generatedAt: "2026-12-27T21:00:00Z",
                runtimeReady: true,
                runtimeEndpoint: "Colima (oa-agent0)",
                runtimeError: nil,
                warmCount: 10,
                totalCount: 15,
                starterPresetSlugs: liveMc.tbenchWorkbench.catalog.starterPresetSlugs,
                groups: liveMc.tbenchWorkbench.catalog.groups,
                tasks: fallbackTasks
            )
            liveMc.tbenchWorkbench.sessionTelemetry = TBenchWorkbenchSessionTelemetry(
                schema: "openagents.tbench.workbench-telemetry.v1",
                sessionId: "selftest",
                updatedAt: "2026-12-27T21:00:00Z",
                activeTaskSlug: "interleaved-vigenere",
                activeTaskSuite: "tb4",
                activeTaskDomain: "Security",
                activeTaskInstruction: """
**Input data:**

All data live in two files under `/app/data/`:

- **`sample_ciphertext.txt`** — encrypted interleaved Vigenere sample ciphertext.
- **`sample_plaintext.txt`** — matching reference plaintext preserving case and punctuation.

**What to determine:**

1. **Key period** — recover the interleaved key count and shift sequence modulo 26.
2. **Decoder** — implement `/app/crack.py` to decrypt `/app/data/target_ciphertext.txt`.

**Output:**

Save your answer to `/results/output.json` with this structure:

```json
{
  "key_count": 2,
  "keys": ["ALPHA", "BETA"],
  "verified": true
}
```

Verify your output passes all checks before finishing.
""",
                containerId: "cid-selftest",
                containerState: "verified",
                passed: true,
                reward: 1.0,
                criteriaPassed: 6,
                criteriaTotal: 6,
                s1Rounds: 8,
                s2Escalations: 1,
                roundCount: 8,
                activeBackend: "local",
                gaListCostUsd: 0.042,
                dragoonCompactAccepted: 2,
                dragoonCompactFallback: 0,
                duplicateProbesBlocked: 4,
                prefixCacheHitPct: 73.5,
                tSetupSec: 0.8,
                tAgentSec: 41.2,
                lastVerifySummary: "PASS · 6/6 criteria"
            )
            let tbPickerOk = liveMc.tbenchWorkbench.isOpen && liveMc.tbenchWorkbench.filteredTasks.count == 6
            let tbRender = renderOffscreenTexture(engine: liveMc, viewportPt: viewport, dpr: dpr, frames: 8)
            // Verify clicking outside the TBench picker closes the pane cleanly!
            let outsidePt = CGPoint(x: 32, y: 180)
            liveMc.handleMouseDown(at: outsidePt)
            liveMc.handleMouseUp(at: outsidePt)
            let outsideDismissOk = !liveMc.tbenchWorkbench.isOpen
            liveMc.minimalChat.isFollowingTail = false
            liveMc.minimalChat.scrollY = 0
            let briefRender = renderOffscreenTexture(engine: liveMc, viewportPt: viewport, dpr: dpr, frames: 3)
            if !outTBenchBriefPng.isEmpty, let briefRender {
                try? writeBGRA8ToPNG(rawBGRA: briefRender.rawBGRA, widthPx: briefRender.widthPx, heightPx: briefRender.heightPx, outPath: outTBenchBriefPng)
            }

            // Verify markdown-formatted Task Brief renders inside capped scrollable inner viewport
            var briefScrollOk = false
            if let briefInner = liveMc.minimalChat.zeronInnerScrolls["tbench_brief:interleaved-vigenere"],
               briefInner.maxScrollY > 40.0,
               !briefInner.rect.isEmpty,
               briefInner.rect.height <= 245.0,
               briefInner.scrollY < 1.0
            {
                let bCenter = CGPoint(x: briefInner.rect.midX, y: briefInner.rect.midY)
                liveMc.handleScroll(deltaYPt: -80.0, at: bCenter, viewportWidthPt: Float(viewport.width))
                let scrolledDown = (liveMc.minimalChat.zeronInnerScrolls["tbench_brief:interleaved-vigenere"]?.scrollY ?? 0) > 20.0
                liveMc.handleScroll(deltaYPt: 120.0, at: bCenter, viewportWidthPt: Float(viewport.width))
                let scrolledTop = (liveMc.minimalChat.zeronInnerScrolls["tbench_brief:interleaved-vigenere"]?.scrollY ?? 99) < 1.0
                let hasParsedCode = liveMc.minimalChat.parsedLiveCache["tbench_brief:interleaved-vigenere"]?.blocks.contains(where: {
                    if case .code(_, let fn, _, _) = $0 { return fn == "json" }
                    return false
                }) == true
                briefScrollOk = scrolledDown && scrolledTop && hasParsedCode
            }

            let briefToggleRect = liveMc.rect(for: .tbenchTaskBriefToggle)
            var briefToggleOk = !briefToggleRect.isEmpty && liveMc.tbenchWorkbench.taskBriefExpanded
            if briefToggleOk {
                let pt = CGPoint(x: briefToggleRect.midX, y: briefToggleRect.midY)
                liveMc.handleMouseDown(at: pt)
                liveMc.handleMouseUp(at: pt)
                briefToggleOk = !liveMc.tbenchWorkbench.taskBriefExpanded
                liveMc.handleMouseDown(at: pt)
                liveMc.handleMouseUp(at: pt)
                briefToggleOk = briefToggleOk && liveMc.tbenchWorkbench.taskBriefExpanded
            }
            // Verify OpenAgents Desktop slash command preview box above composer (`/`, `/mo`, selection & fill)
            liveMc.syncComposerState(text: "/", selection: NSRange(location: 1, length: 0), focused: true)
            liveMc.handleComposerTextChangedForTBench()
            let slashOpenAllOk = liveMc.slashMenu.isOpen && liveMc.slashMenu.filteredCommands.count >= 6 && liveMc.slashMenu.filteredCommands.contains(where: { $0.id == "tbench" })
            let slashRender = renderOffscreenTexture(engine: liveMc, viewportPt: viewport, dpr: dpr, frames: 3)
            if !outSlashMenuPng.isEmpty, let slashRender {
                try? writeBGRA8ToPNG(rawBGRA: slashRender.rawBGRA, widthPx: slashRender.widthPx, heightPx: slashRender.heightPx, outPath: outSlashMenuPng)
            }
            let slashRectOk = !liveMc.slashMenu.popoverRect.isEmpty && liveMc.slashMenu.popoverRect.height >= 180
            liveMc.slashMenu.moveSelection(delta: 1)
            let slashMoveOk = liveMc.slashMenu.selectedIndex == 1
            liveMc.syncComposerState(text: "/mo", selection: NSRange(location: 3, length: 0), focused: true)
            liveMc.handleComposerTextChangedForTBench()
            let slashFilterOk = liveMc.slashMenu.isOpen && liveMc.slashMenu.filteredCommands.first?.id == "model"
            let slashFillRes = liveMc.applySlashCommandSelection(at: 0, fillOnly: true)
            let slashFillOk = slashFillRes.nextText == "/model " && !liveMc.slashMenu.isOpen
            liveMc.syncComposerState(text: "", selection: NSRange(location: 0, length: 0), focused: true)
            liveMc.handleComposerTextChangedForTBench()
            let slashMenuOk = slashOpenAllOk && slashRectOk && slashMoveOk && slashFilterOk && slashFillOk

            // Verify starting a new chat clears draft, closes overlays, and requests immediate composer focus
            liveMc.isComposerFocused = false
            liveMc.minimalChat.needsInitialFocus = false
            liveMc.syncComposerState(text: "stale draft", selection: NSRange(location: 11, length: 0), focused: false)
            liveMc.startNewLiveMinimalChatSession()
            let newChatFocusOk = liveMc.composerText.isEmpty && liveMc.isComposerFocused && liveMc.minimalChat.needsInitialFocus && !liveMc.slashMenu.isOpen && !liveMc.tbenchWorkbench.isOpen

            if !outTBenchPickerPng.isEmpty, let tbRender {
                try? writeBGRA8ToPNG(rawBGRA: tbRender.rawBGRA, widthPx: tbRender.widthPx, heightPx: tbRender.heightPx, outPath: outTBenchPickerPng)
            }
            liveMinimalOk = liveMinimalOk && zeroCoreOk && tbPickerOk && outsideDismissOk && briefScrollOk && briefToggleOk && slashMenuOk && newChatFocusOk && (tbRender != nil)
        }

        minimalChatOk = autoTransitioned && sawSimTyping && hasThreeTurns && hasCodeBlock && (mcRender != nil) && mcEng.lastGlyphCount >= 500 && liveMinimalOk
    }

    // 3e. Verify Fenix OARP1 compressed repo pack, CoW overlay, unified diff, patch export, Code-Mode JS & reset
    var fenixOk = false
    if let wxEng = PureGpuDesktopEngine(dpr: dpr) {
        let tmpWxRoot = FileManager.default.temporaryDirectory
            .appendingPathComponent("psionic-desktop-fenix-selftest-\(UUID().uuidString)", isDirectory: true)
        let tmpWxLedger = tmpWxRoot.appendingPathComponent("trust-ledger.json").path
        defer { try? FileManager.default.removeItem(at: tmpWxRoot) }
        wxEng.pluginRegistry.ledgerPathOverride = tmpWxLedger
        wxEng.pluginRegistry.setEnabled(DesktopPluginId.fenixSandbox, enabled: true)
        wxEng.fenixSandbox = DesktopFenixSandbox(
            workspacesRoot: tmpWxRoot.appendingPathComponent("workspaces", isDirectory: true),
            cachesRoot: tmpWxRoot.appendingPathComponent("repo-packs", isDirectory: true),
            patchesRoot: tmpWxRoot.appendingPathComponent("patches", isDirectory: true),
            autoMountBundledDemo: true
        )
        wxEng.windowTrafficLightsInsetPt = 68
        wxEng.enterMinimalChat(mode: .live, startDemoScript: false)
        let baseSummary = wxEng.fenixSandbox.summary
        let packMountedOk = baseSummary.fileCount >= 1000 && !baseSummary.shortSha.isEmpty && baseSummary.shortSha != "none"

        let commitsHandled = wxEng.tryHandleFenixSandboxCommand("commits 6")
        let cowDemoHandled = wxEng.tryHandleFenixSandboxCommand("cow demo")
        let suggestionPopulated = !wxEng.composerSuggestion.isEmpty
        let wirePrompt = wxEng.buildDaemonWirePrompt(forUserPrompt: "summarize what those are.")
        let wireContextOk =
            wirePrompt.contains("Active Fenix Repo Sandbox:") &&
            wirePrompt.contains("commits 6") &&
            wirePrompt.contains("User request: summarize what those are.")
        let dirtyAfterCow = wxEng.fenixSandbox.hasDirtyOverlay && wxEng.fenixSandbox.summary.addedCount == 1
        let hasDiffCard = wxEng.zeratulItems.contains(where: { $0.kind == .diff && $0.diffAdded >= 4 })

        let wxRender = renderOffscreenTexture(engine: wxEng, viewportPt: viewport, dpr: dpr, frames: 12)
        if !outFenixPng.isEmpty, let wxRender {
            try? writeBGRA8ToPNG(rawBGRA: wxRender.rawBGRA, widthPx: wxRender.widthPx, heightPx: wxRender.heightPx, outPath: outFenixPng)
        }
        let tableRenderedOk = !wxEng.minimalChat.tableLayoutCache.isEmpty

        let patchRes = try? wxEng.fenixSandbox.exportUnifiedPatch()
        let patchExportOk = (patchRes?.changedFiles ?? 0) >= 1 && (patchRes?.patchPath != nil)
        if let pp = patchRes?.patchPath {
            try? FileManager.default.removeItem(at: pp)
        }

        let jsRes = wxEng.fenixSandbox.evalCodeModeJs("JSON.stringify({ files: repo.info().fileCount, desktopSwift: repo.glob('apps/psionic-desktop/**/*.swift').length })")
        let codeModeJsOk = jsRes.ok && jsRes.output.contains("desktopSwift")

        let resetHandled = wxEng.tryHandleFenixSandboxCommand("reset repo")
        let cleanAfterReset = !wxEng.fenixSandbox.hasDirtyOverlay && wxEng.fenixSandbox.summary.addedCount == 0

        fenixOk = packMountedOk &&
            commitsHandled &&
            cowDemoHandled &&
            suggestionPopulated &&
            wireContextOk &&
            dirtyAfterCow &&
            hasDiffCard &&
            (wxRender != nil) &&
            tableRenderedOk &&
            patchExportOk &&
            codeModeJsOk &&
            resetHandled &&
            cleanAfterReset
    }

    // 3f. Verify Wave C11 (#15117) Coax Zeron ZGX Component Suite (Command Palette, File Tree, Diff Viewer, Split Panes, Tail Streaming)
    var zeronSuiteOk = false
    if let zcEng = PureGpuDesktopEngine(dpr: dpr) {
        let tmpZcLedger = FileManager.default.temporaryDirectory
            .appendingPathComponent("psionic-c11-ledger-\(UUID().uuidString).json").path
        defer { try? FileManager.default.removeItem(atPath: tmpZcLedger) }
        zcEng.pluginRegistry.ledgerPathOverride = tmpZcLedger
        zcEng.pluginRegistry.enableAllUiPluginsForTesting()
        zcEng.windowTrafficLightsInsetPt = 68
        zcEng.enterMinimalChat(mode: .demo, startDemoScript: false)
        zcEng.appendMinimalUserMessage("Audit Wave C11 Coax Zeron ZGX components on Metal.")
        zcEng.appendZeratulCodeShowcaseReply(forPrompt: "Audit Wave C11 Coax Zeron ZGX components on Metal.")
        zcEng.fastForwardMinimalChatDemoForSnapshot()
        _ = renderOffscreenTexture(engine: zcEng, viewportPt: viewport, dpr: dpr, frames: 12)

        // (1) Command Palette (`⌘K`): fuzzy query "tb" ranks "Terminal-Bench" ahead of non-acronym matches, keyboard step, PNG, execute & close
        zcEng.toggleCommandPalette()
        zcEng.setCommandPaletteQuery("tb")
        let scoreTb: Int32 = "tb".withCString { q in
            "Terminal-Bench".withCString { l in cui3d_zeron_bridge_cmd_fuzzy_score(q, strlen(q), l, strlen(l)) }
        }
        let scoreNonAcro: Int32 = "tb".withCString { q in
            "Toggle Sidebar".withCString { l in cui3d_zeron_bridge_cmd_fuzzy_score(q, strlen(q), l, strlen(l)) }
        }
        let topIsTb = (zcEng.zeronSuite.cmdFilteredItems.first?.label == "Terminal-Bench") && (scoreTb > scoreNonAcro) && (scoreTb >= 600)
        let cmdStepBefore = zcEng.zeronSuite.cmdSelectedIndex
        zcEng.stepCommandPaletteSelection(delta: 1)
        let cmdStepAfter = zcEng.zeronSuite.cmdSelectedIndex
        zcEng.stepCommandPaletteSelection(delta: -1)
        let cmdStepOk = (zcEng.zeronSuite.cmdFilteredItems.count >= 2 ? (cmdStepAfter == 1 && zcEng.zeronSuite.cmdSelectedIndex == cmdStepBefore) : (cmdStepAfter == 0))
        let cmdRender = renderOffscreenTexture(engine: zcEng, viewportPt: viewport, dpr: dpr, frames: 4)
        if !outCmdPalettePng.isEmpty, let cmdRender {
            try? writeBGRA8ToPNG(rawBGRA: cmdRender.rawBGRA, widthPx: cmdRender.widthPx, heightPx: cmdRender.heightPx, outPath: outCmdPalettePng)
        }
        let cmdExecOk = zcEng.executeSelectedCommandPaletteItem() && !zcEng.zeronSuite.cmdOpen && (zcEng.zeronSuite.cmdLastExecutedId == "tbench:open")
        zcEng.tbenchWorkbench.close()
        let cmdPaletteOk = topIsTb && cmdStepOk && (cmdRender != nil) && cmdExecOk

        // (2) File Tree (`Threads -> Files`): CoW bottom-up dirty rollup, directory toggle, sticky ancestor headers <= 4, PNG
        let filesTabRect = zcEng.rect(for: .zeronSidebarTab(1))
        var fileTreeOk = false
        if !filesTabRect.isEmpty {
            let pt = CGPoint(x: filesTabRect.midX, y: filesTabRect.midY)
            zcEng.handleMouseDown(at: pt)
            zcEng.handleMouseUp(at: pt)
            _ = renderOffscreenTexture(engine: zcEng, viewportPt: viewport, dpr: dpr, frames: 4)
            let switchedToFiles = (zcEng.minimalChatSidebar.activeTab == .files)
            let rootRollupDirty = !zcEng.zeronSuite.ftEntries.isEmpty && (zcEng.zeronSuite.ftEntries[0].rollup_status >= CUI3D_FILE_GIT_MODIFIED)

            // Verify sticky ancestors <= 4 on scrolled deep tree
            var stickyOut = Array(repeating: Int32(-1), count: 4)
            let stickyCnt: UInt32 = zcEng.zeronSuite.ftEntries.withUnsafeBufferPointer { eBuf in
                stickyOut.withUnsafeMutableBufferPointer { sBuf in
                    cui3d_zeron_bridge_ft_sticky_ancestors(
                        eBuf.baseAddress, eBuf.count, UInt32(zcEng.zeronSuite.ftEntries.count),
                        5.0 * CUI3D_FILE_TREE_ROW_H,
                        sBuf.baseAddress, sBuf.count
                    )
                }
            }
            let stickyOk = (stickyCnt >= 1 && stickyCnt <= CUI3D_FILE_TREE_MAX_STICKY)

            // Render crisp File Tree PNG with scrolled sticky ancestor headers + rollup dots
            zcEng.zeronSuite.ftScrollY = 2.0 * CUI3D_FILE_TREE_ROW_H
            let ftRender = renderOffscreenTexture(engine: zcEng, viewportPt: viewport, dpr: dpr, frames: 4)
            if !outFileTreePng.isEmpty, let ftRender {
                try? writeBGRA8ToPNG(rawBGRA: ftRender.rawBGRA, widthPx: ftRender.widthPx, heightPx: ftRender.heightPx, outPath: outFileTreePng)
            }
            zcEng.zeronSuite.ftScrollY = 0.0
            _ = renderOffscreenTexture(engine: zcEng, viewportPt: viewport, dpr: dpr, frames: 2)

            // Click a directory row to toggle collapse & verify visible count decreases, then re-expand
            let visBefore = zcEng.zeronSuite.ftEntries.withUnsafeBufferPointer { eBuf in
                cui3d_zeron_bridge_ft_visible_count(eBuf.baseAddress, eBuf.count, UInt32(zcEng.zeronSuite.ftEntries.count))
            }
            var dirToggleOk = false
            if let dirIdx = zcEng.zeronSuite.ftEntries.firstIndex(where: { $0.is_dir != 0 && $0.depth == 1 && $0.expanded != 0 }) {
                let dirRect = zcEng.rect(for: .zeronFileTreeRow(dirIdx))
                if !dirRect.isEmpty {
                    let dpt = CGPoint(x: dirRect.midX, y: dirRect.midY)
                    zcEng.handleMouseDown(at: dpt)
                    zcEng.handleMouseUp(at: dpt)
                    let visAfterCollapse = zcEng.zeronSuite.ftEntries.withUnsafeBufferPointer { eBuf in
                        cui3d_zeron_bridge_ft_visible_count(eBuf.baseAddress, eBuf.count, UInt32(zcEng.zeronSuite.ftEntries.count))
                    }
                    zcEng.handleMouseDown(at: dpt)
                    zcEng.handleMouseUp(at: dpt)
                    let visAfterExpand = zcEng.zeronSuite.ftEntries.withUnsafeBufferPointer { eBuf in
                        cui3d_zeron_bridge_ft_visible_count(eBuf.baseAddress, eBuf.count, UInt32(zcEng.zeronSuite.ftEntries.count))
                    }
                    dirToggleOk = (visAfterCollapse < visBefore) && (visAfterExpand == visBefore)
                }
            }
            fileTreeOk = switchedToFiles && rootRollupDirty && stickyOk && (ftRender != nil) && dirToggleOk
        }

        // (3) Unified & Split Diff Viewer: Fenwick O(log N) first-visible lookup, Unified -> Split toggle via hit rect, PNG
        zcEng.openZeronDiffViewer()
        _ = renderOffscreenTexture(engine: zcEng, viewportPt: viewport, dpr: dpr, frames: 4)
        let diffRowCount = UInt32(zcEng.zeronSuite.diffRows.count)
        let fv0 = zcEng.zeronSuite.diffFenwickTree.withUnsafeBufferPointer { tBuf in
            cui3d_zeron_bridge_diff_first_visible(tBuf.baseAddress, tBuf.count, diffRowCount, 0)
        }
        let fvScrolled = zcEng.zeronSuite.diffFenwickTree.withUnsafeBufferPointer { tBuf in
            cui3d_zeron_bridge_diff_first_visible(tBuf.baseAddress, tBuf.count, diffRowCount, 70)
        }
        let diffFenwickOk = (fv0 == 0 && fvScrolled >= 2)
        let modeToggleRect = zcEng.rect(for: .zeronDiffModeToggle)
        var diffToggleOk = false
        if !modeToggleRect.isEmpty {
            let mpt = CGPoint(x: modeToggleRect.midX, y: modeToggleRect.midY)
            zcEng.handleMouseDown(at: mpt)
            zcEng.handleMouseUp(at: mpt)
            diffToggleOk = (zcEng.zeronSuite.diffMode == CUI3D_DIFF_MODE_SPLIT)
        }
        let diffRender = renderOffscreenTexture(engine: zcEng, viewportPt: viewport, dpr: dpr, frames: 4)
        if !outDiffViewerPng.isEmpty, let diffRender {
            try? writeBGRA8ToPNG(rawBGRA: diffRender.rawBGRA, widthPx: diffRender.widthPx, heightPx: diffRender.heightPx, outPath: outDiffViewerPng)
        }
        zcEng.zeronSuite.diffOpen = false
        let diffViewerOk = diffFenwickOk && diffToggleOk && (diffRender != nil)

        // (4) Dual-Channel Tail Streaming (ZRN-A2): 200 streaming deltas -> tail_fenwick_updates >= 200, full_relayout_count == 0, N = 32 fold check
        zcEng.zeronSuite.resetTailStream(windowSize: CUI3D_TAIL_EXPANDED_WINDOW)
        for d in 0..<200 {
            _ = zcEng.zeronSuite.appendTailDelta(bytes: 16, lines: 1, draftHeightPx: UInt32(28 + d * 2))
        }
        let tailDeltaOk = (zcEng.zeronSuite.tailState.tail_fenwick_updates >= 200 && zcEng.zeronSuite.tailState.full_relayout_count == 0)
        for _ in 0..<33 {
            _ = zcEng.zeronSuite.commitTailDraft(finalHeightPx: 96, foldedRowHeightPx: 24)
        }
        let tailFoldOk = (zcEng.zeronSuite.tailState.committed_count == 33) &&
            (zcEng.zeronSuite.tailState.folded_turn_count == 1) &&
            (zcEng.zeronSuite.tailState.full_relayout_count == 0) &&
            zcEng.zeronSuite.isTailTurnFolded(turnIdx: 0, totalTurns: 33) &&
            !zcEng.zeronSuite.isTailTurnFolded(turnIdx: 1, totalTurns: 33)
        let tailStreamOk = tailDeltaOk && tailFoldOk

        // (5) Binary Split Chat Panes: 2-pane partition, sash drag ratio clamp, narrow < 700 pt auto-collapse, PNG (showing live ZRN-A2 telemetry!)
        zcEng.minimalChatSidebar.activeTab = .threads
        zcEng.toggleZeronSplitPanes()
        let splitRender = renderOffscreenTexture(engine: zcEng, viewportPt: viewport, dpr: dpr, frames: 4)
        let twoPaneOk = (zcEng.zeronSuite.splitPaneCount == 2 && zeronSuiteSashNonOverlapCheck(zcEng.zeronSuite))
        let clampedLow = cui3d_zeron_bridge_split_drag_ratio(0.0, 1000.0, 20.0)
        let clampedHigh = cui3d_zeron_bridge_split_drag_ratio(0.0, 1000.0, 980.0)
        let sashClampOk = (abs(clampedLow - 0.2) < 0.001 && abs(clampedHigh - 0.8) < 0.001)
        if !outSplitPanesPng.isEmpty, let splitRender {
            try? writeBGRA8ToPNG(rawBGRA: splitRender.rawBGRA, widthPx: splitRender.widthPx, heightPx: splitRender.heightPx, outPath: outSplitPanesPng)
        }
        let narrowCount = zcEng.computeZeronSplitLayout(viewport: cui3d_core_v4_t(x: 0, y: 0, z: 620.0, w: 600.0))
        let narrowCollapseOk = (narrowCount == 1 && zcEng.zeronSuite.splitSashCount == 0)
        let splitPanesOk = twoPaneOk && sashClampOk && narrowCollapseOk && (splitRender != nil)

        zeronSuiteOk = cmdPaletteOk && fileTreeOk && diffViewerOk && splitPanesOk && tailStreamOk
    }

    // 3g. Verify Wave C12 (#15118) Complete Pure-GPU Left Sidebar Ergonomics
    var sidebarErgonomicsOk = false
    if let eEng = PureGpuDesktopEngine(dpr: dpr) {
        let tmpLayoutPath = FileManager.default.temporaryDirectory
            .appendingPathComponent("psionic-c12-layout-\(UUID().uuidString).json").path
        let tmpErgoLedger = FileManager.default.temporaryDirectory
            .appendingPathComponent("psionic-c12-ledger-\(UUID().uuidString).json").path
        defer {
            try? FileManager.default.removeItem(atPath: tmpLayoutPath)
            try? FileManager.default.removeItem(atPath: tmpErgoLedger)
        }
        eEng.sidebarErgo.layoutPathOverride = tmpLayoutPath
        eEng.pluginRegistry.ledgerPathOverride = tmpErgoLedger
        eEng.pluginRegistry.enableAllUiPluginsForTesting()
        eEng.windowTrafficLightsInsetPt = 68
        eEng.enterMinimalChat(mode: .demo, startDemoScript: false)
        eEng.appendMinimalUserMessage("Verify Wave C12 Pure-GPU Left Sidebar Ergonomics across all 6 Coax #authority subsystems.")
        eEng.appendZeratulCodeShowcaseReply(forPrompt: "Verify Wave C12 Pure-GPU Left Sidebar Ergonomics across all 6 Coax #authority subsystems.")
        eEng.fastForwardMinimalChatDemoForSnapshot()
        _ = renderOffscreenTexture(engine: eEng, viewportPt: viewport, dpr: dpr, frames: 12)

        // (1) 3-State Open Cycle (Expanded -> Rail -> Hidden -> Expanded) + 8pt Hover-Peek (0 chat shift!)
        let togR = eEng.rect(for: .minimalSidebarToggle)
        var cycleAndPeekOk = false
        if !togR.isEmpty {
            let tpt = CGPoint(x: togR.midX, y: togR.midY)
            // Expanded -> Rail (60pt)
            eEng.handleMouseDown(at: tpt); eEng.handleMouseUp(at: tpt)
            let railRender = renderOffscreenTexture(engine: eEng, viewportPt: viewport, dpr: dpr, frames: 10)
            let railCol = cui3d_desktop_bridge_ergo_canvas_col(Float(viewport.width), eEng.sidebarErgo.openMode.rawValue, eEng.minimalChatSidebar.widthPt, 1.0, 740.0)
            let railOk = (eEng.sidebarErgo.openMode == .rail) && (abs(eEng.minimalChatSidebar.sidebarOuterRect.width - 60.0) < 1.0) && (railCol.canvas_left == 68.0) && (railRender != nil)
            if !outC12IconRailPng.isEmpty, let railRender {
                try? writeBGRA8ToPNG(rawBGRA: railRender.rawBGRA, widthPx: railRender.widthPx, heightPx: railRender.heightPx, outPath: outC12IconRailPng)
            }

            // Rail -> Hidden (0pt)
            eEng.handleMouseDown(at: tpt); eEng.handleMouseUp(at: tpt)
            _ = renderOffscreenTexture(engine: eEng, viewportPt: viewport, dpr: dpr, frames: 20)
            let hiddenColBeforePeek = cui3d_desktop_bridge_ergo_canvas_col(Float(viewport.width), eEng.sidebarErgo.openMode.rawValue, eEng.minimalChatSidebar.widthPt, eEng.effectiveSidebarOpenAnimForReservation(), 740.0)

            // 8pt Left-Edge Hover-Peek while Hidden -> drawer floats over chat, chat colX UNCHANGED!
            eEng.handleMouseMoved(at: CGPoint(x: 4.0, y: 200.0))
            let peekRender = renderOffscreenTexture(engine: eEng, viewportPt: viewport, dpr: dpr, frames: 35)
            let hiddenColWhilePeeking = cui3d_desktop_bridge_ergo_canvas_col(Float(viewport.width), eEng.sidebarErgo.openMode.rawValue, eEng.minimalChatSidebar.widthPt, eEng.effectiveSidebarOpenAnimForReservation(), 740.0)
            let peekEnteredOk = eEng.sidebarErgo.isPeeking && (eEng.sidebarErgo.peekAnim > 0.95) &&
                (hiddenColBeforePeek.col_x == hiddenColWhilePeeking.col_x) && (hiddenColWhilePeeking.canvas_left == 0.0) && (peekRender != nil)
            if !outC12HoverPeekPng.isEmpty, let peekRender {
                try? writeBGRA8ToPNG(rawBGRA: peekRender.rawBGRA, widthPx: peekRender.widthPx, heightPx: peekRender.heightPx, outPath: outC12HoverPeekPng)
            }
            // Exit hover-peek cleanly
            eEng.handleMouseMoved(at: CGPoint(x: 420.0, y: 200.0))
            _ = renderOffscreenTexture(engine: eEng, viewportPt: viewport, dpr: dpr, frames: 30)
            let peekExitedOk = !eEng.sidebarErgo.isPeeking && (eEng.sidebarErgo.peekAnim < 0.05)

            // Hidden -> Expanded
            eEng.handleMouseDown(at: tpt); eEng.handleMouseUp(at: tpt)
            _ = renderOffscreenTexture(engine: eEng, viewportPt: viewport, dpr: dpr, frames: 35)
            cycleAndPeekOk = railOk && peekEnteredOk && peekExitedOk && (eEng.sidebarErgo.openMode == .expanded) && (eEng.minimalChatSidebar.openAnim > 0.95)
        }

        // (2) < / > Session History Navigation
        eEng.selectMockSidebarSession(id: "mock-oa-fenix")
        eEng.selectMockSidebarSession(id: "mock-oa-tbench")
        _ = renderOffscreenTexture(engine: eEng, viewportPt: viewport, dpr: dpr, frames: 2)
        let canBackBefore = cui3d_desktop_bridge_ergo_history_can_back(&eEng.sidebarErgo.historyStack) == 1
        let backR = eEng.rect(for: .ergoHistoryBack)
        let fwdR = eEng.rect(for: .ergoHistoryForward)
        var historyOk = false
        if canBackBefore && !backR.isEmpty && !fwdR.isEmpty {
            let bpt = CGPoint(x: backR.midX, y: backR.midY)
            eEng.handleMouseDown(at: bpt); eEng.handleMouseUp(at: bpt)
            let wentBack = (eEng.minimalChatSidebar.selectedMockSessionId == "mock-oa-fenix")
            let fpt = CGPoint(x: fwdR.midX, y: fwdR.midY)
            eEng.handleMouseDown(at: fpt); eEng.handleMouseUp(at: fpt)
            let wentFwd = (eEng.minimalChatSidebar.selectedMockSessionId == "mock-oa-tbench")
            historyOk = wentBack && wentFwd
        }

        // (3) Mode Switcher (Chat -> Code -> Workbench -> Chat)
        let codeModeR = eEng.rect(for: .ergoModeSwitch(1))
        let workModeR = eEng.rect(for: .ergoModeSwitch(2))
        let chatModeR = eEng.rect(for: .ergoModeSwitch(0))
        var modeSwitchOk = false
        if !codeModeR.isEmpty && !workModeR.isEmpty && !chatModeR.isEmpty {
            eEng.handleMouseDown(at: CGPoint(x: codeModeR.midX, y: codeModeR.midY))
            eEng.handleMouseUp(at: CGPoint(x: codeModeR.midX, y: codeModeR.midY))
            let isCode = (eEng.sidebarErgo.workspaceMode == .code && eEng.minimalChatSidebar.activeTab == .files)
            _ = renderOffscreenTexture(engine: eEng, viewportPt: viewport, dpr: dpr, frames: 2)

            eEng.handleMouseDown(at: CGPoint(x: workModeR.midX, y: workModeR.midY))
            eEng.handleMouseUp(at: CGPoint(x: workModeR.midX, y: workModeR.midY))
            let isWork = (eEng.sidebarErgo.workspaceMode == .workbench)
            _ = renderOffscreenTexture(engine: eEng, viewportPt: viewport, dpr: dpr, frames: 2)

            eEng.handleMouseDown(at: CGPoint(x: chatModeR.midX, y: chatModeR.midY))
            eEng.handleMouseUp(at: CGPoint(x: chatModeR.midX, y: chatModeR.midY))
            let isChat = (eEng.sidebarErgo.workspaceMode == .chat && eEng.minimalChatSidebar.activeTab == .threads)
            _ = renderOffscreenTexture(engine: eEng, viewportPt: viewport, dpr: dpr, frames: 2)
            modeSwitchOk = isCode && isWork && isChat
        }

        // (4) Full 6-State Triage Filter + Search Nav Row -> Command Palette
        var triage6Ok = true
        for fi in [1, 2, 3, 4, 5, 0] {
            let r = eEng.rect(for: .minimalSidebarTriage(fi))
            if r.isEmpty {
                triage6Ok = false
                break
            }
            let pt = CGPoint(x: r.midX, y: r.midY)
            eEng.handleMouseDown(at: pt); eEng.handleMouseUp(at: pt)
            _ = renderOffscreenTexture(engine: eEng, viewportPt: viewport, dpr: dpr, frames: 2)
            if eEng.minimalChatSidebar.triageFilter.rawValue != fi {
                triage6Ok = false
                break
            }
        }
        let searchNavR = eEng.rect(for: .minimalSidebarNav(1))
        var searchNavOk = false
        if !searchNavR.isEmpty {
            let spt = CGPoint(x: searchNavR.midX, y: searchNavR.midY)
            eEng.handleMouseDown(at: spt); eEng.handleMouseUp(at: spt)
            searchNavOk = eEng.zeronSuite.cmdOpen
            eEng.closeCommandPalette()
            _ = renderOffscreenTexture(engine: eEng, viewportPt: viewport, dpr: dpr, frames: 2)
        }

        // (5) Per-Row Hover Overflow Menu (...) -> PNG + Pin, Rename (InputAirlock), Archive, Delete
        // Keep unread dot visible on mock-psi-zealot and hover mock-oa-fenix to reveal its `...` button
        eEng.sidebarErgo.unreadSessionIds.insert("mock-oa-tbench")
        eEng.sidebarErgo.unreadSessionIds.insert("mock-psi-zealot")
        let fenixRowR = eEng.rect(for: .minimalSidebarMockRow("mock-oa-fenix"))
        var rowMenuOk = false
        if !fenixRowR.isEmpty {
            eEng.handleMouseMoved(at: CGPoint(x: fenixRowR.midX, y: fenixRowR.midY))
            _ = renderOffscreenTexture(engine: eEng, viewportPt: viewport, dpr: dpr, frames: 2)
            let dotsR = eEng.rect(for: .ergoRowOverflowBtn("mock-oa-fenix"))
            if !dotsR.isEmpty {
                let dpt = CGPoint(x: dotsR.midX, y: dotsR.midY)
                eEng.handleMouseDown(at: dpt); eEng.handleMouseUp(at: dpt)
                let menuRender = renderOffscreenTexture(engine: eEng, viewportPt: viewport, dpr: dpr, frames: 3)
                if !outC12RowMenuPng.isEmpty, let menuRender {
                    try? writeBGRA8ToPNG(rawBGRA: menuRender.rawBGRA, widthPx: menuRender.widthPx, heightPx: menuRender.heightPx, outPath: outC12RowMenuPng)
                }
                // Click Pin (action 1)
                let pinActR = eEng.rect(for: .ergoRowOverflowAct(1, "mock-oa-fenix"))
                if !pinActR.isEmpty {
                    let ppt = CGPoint(x: pinActR.midX, y: pinActR.midY)
                    eEng.handleMouseDown(at: ppt); eEng.handleMouseUp(at: ppt)
                }
                let pinnedOk = eEng.sidebarErgo.pinnedSessionIds.contains("mock-oa-fenix")
                // Open Rename (action 0) -> verify InputAirlockRect + type + commit
                eEng.handleRowOverflowAction(0, sessionId: "mock-oa-fenix")
                let renameAirOk = (eEng.sidebarErgo.renamingSessionId == "mock-oa-fenix") && !eEng.sidebarErgo.renameAirlockRect.isEmpty
                eEng.sidebarErgo.renameDraft = "Fenix CoW Sync v2"
                _ = eEng.handleInlineRenameKeyDown(keyCode: 36, characters: "\n")
                let renamedOk = (eEng.sidebarErgo.renamedTitles["mock-oa-fenix"] == "Fenix CoW Sync v2") && (eEng.sidebarErgo.renamingSessionId == nil)
                // Archive (action 2) -> verify hidden from All, visible in Archived=5
                eEng.handleRowOverflowAction(2, sessionId: "mock-oa-metal")
                let archOk = eEng.sidebarErgo.archivedSessionIds.contains("mock-oa-metal") &&
                    (cui3d_desktop_bridge_ergo_triage6_matches(CUI3D_TRIAGE6_ALL, CUI3D_CORE_URGENCY_IDLE, 1) == 0) &&
                    (cui3d_desktop_bridge_ergo_triage6_matches(CUI3D_TRIAGE6_ARCHIVED, CUI3D_CORE_URGENCY_IDLE, 1) == 1)
                // Delete (action 3) -> verify removed from mockGroups
                eEng.handleRowOverflowAction(3, sessionId: "mock-mob-cow")
                let deletedOk = eEng.sidebarErgo.deletedSessionIds.contains("mock-mob-cow") &&
                    !eEng.minimalChatSidebar.mockGroups.flatMap({ $0.items }).contains(where: { $0.id == "mock-mob-cow" })
                rowMenuOk = (menuRender != nil) && pinnedOk && renameAirOk && renamedOk && archOk && deletedOk
            }
        }

        // (6) layout.json Round-Trip Persistence + Inactive-Window Dimming + Static-Pause Eligibility
        eEng.minimalChatSidebar.widthPt = 292.0
        let savedSnap = eEng.sidebarErgo.makeSnapshot(sidebar: eEng.minimalChatSidebar)
        let savedOk = eEng.sidebarErgo.saveLayoutAtomicSync(snapshot: savedSnap, to: tmpLayoutPath)
        let loadedSnap = eEng.sidebarErgo.loadLayoutFastSync()
        let layoutRoundTripOk = savedOk &&
            loadedSnap != nil &&
            abs((loadedSnap?.widthPt ?? 0) - 292.0) < 0.1 &&
            loadedSnap?.renamedTitles["mock-oa-fenix"] == "Fenix CoW Sync v2" &&
            loadedSnap?.pinnedIds.contains("mock-oa-fenix") == true &&
            loadedSnap?.archivedIds.contains("mock-oa-metal") == true
        eEng.minimalChatSidebar.widthPt = 256.0

        // Inactive-window dimming (`0.72` alpha) & static-pause eligibility (`GPU_DIRTY_STATIC_PAUSE_ELIGIBLE`)
        eEng.windowIsActive = false
        let dimmedCol = eEng.dimForWindowActive(SIMD4<Float>(0.42, 0.76, 0.85, 1.0))
        let inactiveDimOk = abs(dimmedCol.w - 0.72) < 0.002
        eEng.windowIsActive = true
        // When openMode == .rail and all springs/streams settled, no working spinner is visible -> staticPauseEligible == true!
        eEng.setSidebarOpenMode(.rail, persist: false)
        _ = renderOffscreenTexture(engine: eEng, viewportPt: viewport, dpr: dpr, frames: 35)
        let staticPauseOk = eEng.lastStaticPauseEligible && (eEng.lastDirtyFlags == UInt32(CUI3D_DIRTY_STATIC_PAUSE_ELIGIBLE))
        eEng.setSidebarOpenMode(.expanded, persist: false)
        _ = renderOffscreenTexture(engine: eEng, viewportPt: viewport, dpr: dpr, frames: 35)

        // (7) Secondary Settings 220pt Inner Sub-Nav (`⌘,`) + Section Switch + <700pt Narrow Drawer Peek >= 48pt
        eEng.toggleSettingsSubnav()
        _ = renderOffscreenTexture(engine: eEng, viewportPt: viewport, dpr: dpr, frames: 4)
        let localStackSecR = eEng.rect(for: .ergoSettingsItem(1))
        var settingsSecSwitched = false
        if !localStackSecR.isEmpty {
            let spt = CGPoint(x: localStackSecR.midX, y: localStackSecR.midY)
            eEng.handleMouseDown(at: spt); eEng.handleMouseUp(at: spt)
            settingsSecSwitched = (eEng.sidebarErgo.settingsSection == .localStack)
        }
        let settingsRender = renderOffscreenTexture(engine: eEng, viewportPt: viewport, dpr: dpr, frames: 4)
        if !outC12SettingsSubnavPng.isEmpty, let settingsRender {
            try? writeBGRA8ToPNG(rawBGRA: settingsRender.rawBGRA, widthPx: settingsRender.widthPx, heightPx: settingsRender.heightPx, outPath: outC12SettingsSubnavPng)
        }
        let settingsOk = eEng.sidebarErgo.settingsOpen &&
            abs(eEng.sidebarErgo.settingsSubnavRect.width - CGFloat(CUI3D_SETTINGS_SUBNAV_WIDTH_PT)) < 1.0 &&
            settingsSecSwitched && (settingsRender != nil)

        // Narrow <700pt mobile slide-over drawer geometry (`rightPeek >= 48 pt`)
        let narrowDr600 = cui3d_desktop_bridge_ergo_narrow_drawer_rect(600.0, 800.0, 38.0, 1.0)
        let narrowDr360 = cui3d_desktop_bridge_ergo_narrow_drawer_rect(360.0, 740.0, 38.0, 1.0)
        let narrowDrawerOk = (narrowDr600.z == 288.0) && ((600.0 - narrowDr600.z) >= 48.0) &&
            ((360.0 - narrowDr360.z) >= 48.0) &&
            (cui3d_desktop_bridge_ergo_reserved_width(600.0, CUI3D_SIDEBAR_OPEN_EXPANDED, 256.0, 1.0) == 0.0)

        sidebarErgonomicsOk = cycleAndPeekOk &&
            historyOk &&
            modeSwitchOk &&
            triage6Ok &&
            searchNavOk &&
            rowMenuOk &&
            layoutRoundTripOk &&
            inactiveDimOk &&
            staticPauseOk &&
            settingsOk &&
            narrowDrawerOk
        if !sidebarErgonomicsOk {
            let msg = "C12 self-test failure breakdown: cycleAndPeek=\(cycleAndPeekOk) history=\(historyOk) modeSwitch=\(modeSwitchOk) triage6=\(triage6Ok) searchNav=\(searchNavOk) rowMenu=\(rowMenuOk) layoutRoundTrip=\(layoutRoundTripOk) inactiveDim=\(inactiveDimOk) staticPause=\(staticPauseOk) settings=\(settingsOk) narrowDrawer=\(narrowDrawerOk)\n"
            FileHandle.standardError.write(Data(msg.utf8))
        }
    }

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
        cursorTrackingOk &&
        zeratulReducerOk &&
        onboardingOk &&
        minimalChatOk &&
        minimalSidebarOk &&
        fenixOk &&
        zeronSuiteOk &&
        sidebarErgonomicsOk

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
        zeratulReducerAndBurstCoalesceVerified: zeratulReducerOk,
        onboardingChecklistVerified: onboardingOk,
        minimalChatShowcaseVerified: minimalChatOk,
        minimalSidebarVerified: minimalSidebarOk,
        fenixSandboxVerified: fenixOk,
        zeronSuiteVerified: zeronSuiteOk,
        sidebarErgonomicsVerified: sidebarErgonomicsOk,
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

@MainActor
private func runLiveZeratulCheck(args: [String]) async -> Int32 {
    _ = NSApplication.shared
    NSApplication.shared.setActivationPolicy(.prohibited)

    var outPng = ""
    var resumeSessionId = ""
    var fenixPreCmd = ""
    var expandLastInfo = false
    var prompt = "Reply in one crisp sentence confirming you are Local Zeratul running on local Metal."
    var idx = 0
    while idx < args.count {
        switch args[idx] {
        case "--out-png":
            if idx + 1 < args.count { outPng = args[idx + 1]; idx += 1 }
        case "--prompt":
            if idx + 1 < args.count { prompt = args[idx + 1]; idx += 1 }
        case "--fenix-precmd":
            if idx + 1 < args.count { fenixPreCmd = args[idx + 1]; idx += 1 }
        case "--resume":
            if idx + 1 < args.count { resumeSessionId = args[idx + 1]; idx += 1 }
        case "--expand-last-info":
            expandLastInfo = true
        default:
            break
        }
        idx += 1
    }

    let viewport = CGSize(width: 1280, height: 840)
    let dpr: CGFloat = 2.0
    guard let engine = PureGpuDesktopEngine(dpr: dpr) else {
        fputs("ERROR: Metal engine init failed\n", stderr)
        return 1
    }
    engine.windowTrafficLightsInsetPt = 68
    let start = Date()
    if args.contains("--minimal-chat") {
        engine.enterMinimalChat(mode: .live, startDemoScript: false)
        if !engine.liveZeratulEnabled {
            engine.enableLiveZeratul()
        }
    } else {
        engine.enableLiveZeratul()
    }
    if let boot = engine.bootstrapTask {
        await boot.value
    }

    var sessionId = engine.activeSessionId ?? ""
    var turnCompleted = false
    if !resumeSessionId.isEmpty {
        // Hydrate an existing daemon session without sending a new prompt or deleting it
        if !sessionId.isEmpty && sessionId != resumeSessionId {
            await engine.daemonClient.removeSession(sessionId: sessionId)
        }
        await engine.openExistingZeratulSession(sessionId: resumeSessionId)
        sessionId = engine.activeSessionId ?? resumeSessionId
        turnCompleted = (engine.zeratulTurnStatus != "running")
    } else if !sessionId.isEmpty {
        if !fenixPreCmd.isEmpty {
            _ = engine.tryHandleFenixSandboxCommand(fenixPreCmd)
        }
        let assistantCountBefore = engine.zeratulItems.filter({ $0.kind == .assistant }).count
        await engine.sendPromptToZeratul(prompt)
        let deadline = Date().addingTimeInterval(45.0)
        while Date() < deadline {
            let assistantCountNow = engine.zeratulItems.filter({ $0.kind == .assistant }).count
            if assistantCountNow > assistantCountBefore,
               let lastAssistant = engine.zeratulItems.last(where: { $0.kind == .assistant }),
               !lastAssistant.text.isEmpty,
               engine.zeratulTurnStatus == "idle"
            {
                turnCompleted = true
                break
            }
            if engine.zeratulTurnStatus == "error" {
                break
            }
            try? await Task.sleep(nanoseconds: 120_000_000)
        }
    }

    if turnCompleted && resumeSessionId.isEmpty && engine.composerSuggestion.isEmpty {
        let suggestDeadline = Date().addingTimeInterval(6.0)
        while Date() < suggestDeadline && engine.composerSuggestion.isEmpty {
            try? await Task.sleep(nanoseconds: 120_000_000)
        }
    }

    if expandLastInfo {
        if let rIdx = engine.zeratulItems.lastIndex(where: { $0.kind == .thinking }) {
            engine.zeratulItems[rIdx].expanded = true
            engine.zeratulItems[rIdx].userToggled = true
        }
        if let aIdx = engine.zeratulItems.lastIndex(where: { $0.kind == .assistant }) {
            engine.zeratulItems[aIdx].infoExpanded = true
        }
    }

    var nonBlackRatio = 0.0
    if let rendered = renderOffscreenTexture(engine: engine, viewportPt: viewport, dpr: dpr, frames: 40) {
        var nonBlack = 0
        let totalPx = rendered.widthPx * rendered.heightPx
        var p = 0
        while p + 3 < rendered.rawBGRA.count {
            if Int(rendered.rawBGRA[p + 2]) > 10 || Int(rendered.rawBGRA[p + 1]) > 14 || Int(rendered.rawBGRA[p]) > 24 {
                nonBlack += 1
            }
            p += 4
        }
        nonBlackRatio = Double(nonBlack) / Double(max(totalPx, 1))
        if !outPng.isEmpty {
            try? writeBGRA8ToPNG(rawBGRA: rendered.rawBGRA, widthPx: rendered.widthPx, heightPx: rendered.heightPx, outPath: outPng)
        }
    }

    let assistantText = engine.zeratulItems
        .filter { $0.kind == .assistant }
        .map { $0.text }
        .joined(separator: "\n")
        .trimmingCharacters(in: .whitespacesAndNewlines)

    // Clean up temporary probe session so we don't pollute recent daemon sessions
    if resumeSessionId.isEmpty && !sessionId.isEmpty {
        await engine.daemonClient.removeSession(sessionId: sessionId)
    }
    engine.shutdownLiveZeratul()

    let elapsedMs = Int(Date().timeIntervalSince(start) * 1000.0)
    let minNonBlack = args.contains("--minimal-chat") ? 0.02 : 0.20
    let ok = engine.stackStatus.daemonConnected &&
        !sessionId.isEmpty &&
        turnCompleted &&
        !assistantText.isEmpty &&
        nonBlackRatio > minNonBlack

    let receipt = LiveZeratulCheckReceipt(
        ok: ok,
        daemonConnected: engine.stackStatus.daemonConnected,
        daemonUrl: engine.stackStatus.daemonUrl,
        daemonPid: engine.stackStatus.daemonPid,
        qwen4WarmOn8093: engine.stackStatus.qwen4WarmOn8093,
        qwen4Contested: engine.stackStatus.qwen4Contested,
        zealotGateReadyOn8094: engine.stackStatus.zealotGateReadyOn8094,
        zealotCartridgeCount: engine.stackStatus.zealotCartridgeCount,
        dragoonReadyOn8095: engine.stackStatus.dragoonReadyOn8095,
        dragoonCompactLoaded: engine.stackStatus.dragoonCompactLoaded,
        dragoonApplyLoaded: engine.stackStatus.dragoonApplyLoaded,
        sessionId: sessionId,
        sessionModel: engine.activeSessionModel,
        permissionMode: engine.permissionMode.rawValue,
        turnCompleted: turnCompleted,
        streamedAssistantText: assistantText,
        composerSuggestion: engine.composerSuggestion,
        transcriptItemCount: engine.zeratulItems.count,
        elapsedMs: elapsedMs,
        renderedPngPath: outPng,
        nonBlackPixelRatio: nonBlackRatio
    )
    let enc = JSONEncoder()
    enc.outputFormatting = [.prettyPrinted, .sortedKeys]
    if let data = try? enc.encode(receipt), let str = String(data: data, encoding: .utf8) {
        print(str)
    }
    return ok ? 0 : 2
}

// MARK: - Application Entrypoint

@main
struct PsionicDesktopMain {
    static func main() {
        let mainEntryNs = psionicMonotonicRawNs()
        let args = Array(CommandLine.arguments.dropFirst())
        if let idx = args.firstIndex(of: "--httpfs-sync-test"), idx + 2 < args.count {
            let urlStr = args[idx + 1]
            let token = args[idx + 2]
            Task {
                do {
                    guard let baseURL = URL(string: urlStr) else { exit(2) }
                    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("fenix-httpfs-e2e-\(UUID().uuidString)", isDirectory: true)
                    try FileManager.default.createDirectory(at: tmp, withIntermediateDirectories: true)
                    defer { try? FileManager.default.removeItem(at: tmp) }

                    // 1. Fetch entire tree in 1 HTTP GET /api/fenix/fs/dir
                    let fetched = try await FenixHttpfsSyncClient.fetchTree(baseURL: baseURL, token: token)
                    let packFiles = fetched.files.map { (path: $0.path, data: $0.data) }
                    let packData = try RepoPackWorkspace.encodeOarp1(
                        repo: "OpenAgentsInc/httpfs-e2e",
                        branch: "main",
                        commitSha: "0123456789abcdef0123456789abcdef01234567",
                        commitDate: "2026-12-26T21:15:00Z",
                        recentCommits: [],
                        files: packFiles
                    )
                    let packUrl = tmp.appendingPathComponent("sync.oarp1")
                    try packData.write(to: packUrl)

                    let ws = RepoPackWorkspace(
                        workspacesRoot: tmp.appendingPathComponent("ws", isDirectory: true),
                        cachesRoot: tmp.appendingPathComponent("caches", isDirectory: true),
                        autoMountBundledDemo: false
                    )
                    _ = try ws.mountUncompressedPack(at: packUrl, isDemoPack: false)

                    // 2. Make local CoW add + edit + delete in Fenix Swift workspace
                    _ = try ws.writeFile("docs/swift-sync.md", content: "# Synced from Swift Desktop\n")
                    _ = try ws.writeFile("src/mod_00/file_0.ts", content: "export const v0 = 4242;\n")
                    _ = try ws.deleteFile("src/mod_01/file_1.ts")
                    let localOverlaySha = ws.overlaySha256()

                    // 3. Push CoW overlay in 1 atomic HTTP PATCH /api/fenix/fs/tar
                    let patchRes = try await FenixHttpfsSyncClient.pushCoWOverlayPatch(workspace: ws, baseURL: baseURL, token: token)
                    let ok = patchRes.ok &&
                        patchRes.appliedWrites == 2 &&
                        patchRes.appliedDeletes == 1 &&
                        patchRes.overlaySha256 == localOverlaySha &&
                        fetched.files.count >= 2000
                    let out: [String: Any] = [
                        "ok": ok,
                        "fetchedFileCount": fetched.files.count,
                        "appliedWrites": patchRes.appliedWrites,
                        "appliedDeletes": patchRes.appliedDeletes,
                        "localOverlaySha256": localOverlaySha,
                        "remoteOverlaySha256": patchRes.overlaySha256
                    ]
                    if let d = try? JSONSerialization.data(withJSONObject: out, options: [.prettyPrinted, .sortedKeys]),
                       let s = String(data: d, encoding: .utf8)
                    {
                        print(s)
                    }
                    exit(ok ? 0 : 2)
                } catch {
                    fputs("ERROR: --httpfs-sync-test failed: \(error.localizedDescription)\n", stderr)
                    exit(2)
                }
            }
            dispatchMain()
        }
        if let idx = args.firstIndex(of: "--tassadar-parity"), idx + 1 < args.count {
            let path = args[idx + 1]
            do {
                let data = try Data(contentsOf: URL(fileURLWithPath: path))
                let res = try FenixTassadarBridge.verifyParityFixture(jsonData: data)
                let ok = res.passed == res.total && res.total >= 50 && res.p95Ms < 2.0
                let json: [String: Any] = [
                    "ok": ok,
                    "platform": "macos-desktop-swift-c11",
                    "passed": res.passed,
                    "total": res.total,
                    "p95Ms": res.p95Ms,
                    "failures": res.failures
                ]
                if let outData = try? JSONSerialization.data(withJSONObject: json, options: [.prettyPrinted, .sortedKeys]),
                   let str = String(data: outData, encoding: .utf8)
                {
                    print(str)
                }
                exit(ok ? 0 : 2)
            } catch {
                fputs("ERROR: --tassadar-parity failed: \(error.localizedDescription)\n", stderr)
                exit(2)
            }
        }
        if args.contains("--perf-bench") {
            let code = MainActor.assumeIsolated {
                runPerfBench(args: args, mainEntryNs: mainEntryNs)
            }
            exit(code)
        }
        if args.contains("--self-test") {
            let code = MainActor.assumeIsolated {
                runSelfTest(args: args)
            }
            exit(code)
        }
        if args.contains("--live-zeratul-check") {
            Task { @MainActor in
                let code = await runLiveZeratulCheck(args: args)
                exit(code)
            }
            dispatchMain()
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
