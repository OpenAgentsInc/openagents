import AppKit
import CoreText
import Foundation

// MARK: - Thin Native Multiline IME InputAirlock, Clipboard, Menu Bar & Host Effect Executor (#15160 W1)
// Translates AppKit IME/keyboard/clipboard/selection/cursor/A11y syscalls 1:1 with Coax `cui3d_app_*`.

@MainActor
final class NativeAirlockTextView: NSTextView {
    var onAppShortcut: ((UInt32, UInt32) -> Bool)?
    var onCopyTranscriptSelection: (() -> Bool)?
    var onSubmitPrompt: (() -> Void)?
    var onEscapeKey: (() -> Void)?
    var onArrowNav: ((UInt32) -> Bool)?
    var onTabKey: ((UInt32) -> Bool)?
    var onDraftChanged: ((String) -> Void)?

    /// Returns true ONLY for explicit Coax app shortcuts; NEVER swallows Cmd+C/V/X/A/Z/Q/W/M/H.
    static func isCoaxAppShortcut(keyScalar: UInt32, mods: UInt32) -> Bool {
        if (mods & CUI3D_MOD_CMD) == 0 { return false }
        let hasShift = (mods & CUI3D_MOD_SHIFT) != 0
        switch keyScalar {
        case CUI3D_KEY_CMD_K, CUI3D_KEY_CMD_N, CUI3D_KEY_CMD_D, CUI3D_KEY_CMD_BSLSH, CUI3D_KEY_CMD_J:
            return !hasShift
        case CUI3D_KEY_CMD_P:
            return hasShift
        case 102: // 'f' -> Cmd+F Find bar
            return !hasShift
        default:
            return false
        }
    }

    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        let flags = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
        let mods: UInt32 = (flags.contains(.command) ? CUI3D_MOD_CMD : 0) | (flags.contains(.shift) ? CUI3D_MOD_SHIFT : 0)
        if event.keyCode == 48 && flags.contains(.shift) {
            if onTabKey?(CUI3D_MOD_SHIFT) == true { return true }
        }
        if (mods & CUI3D_MOD_CMD) != 0,
           let first = event.charactersIgnoringModifiers?.lowercased().unicodeScalars.first
        {
            if Self.isCoaxAppShortcut(keyScalar: first.value, mods: mods) {
                if onAppShortcut?(first.value, mods) == true { return true }
            }
            // Explicit responder dispatch for standard Edit commands so Cmd+C/V/X/A/Z always work
            // even in headless/embedded contexts before menu routing.
            let hasShift = flags.contains(.shift)
            switch first.value {
            case 99 where !hasShift: // Cmd+C
                if selectedRange().length == 0, onCopyTranscriptSelection?() == true {
                    return true
                }
                copy(nil); return true
            case 118 where !hasShift: // Cmd+V
                paste(nil); return true
            case 120 where !hasShift: // Cmd+X
                cut(nil); return true
            case 97 where !hasShift: // Cmd+A
                selectAll(nil); return true
            case 122 where !hasShift: // Cmd+Z
                undoManager?.undo(); onDraftChanged?(string); return true
            case 122 where hasShift: // Cmd+Shift+Z
                undoManager?.redo(); onDraftChanged?(string); return true
            default:
                break
            }
        }
        return super.performKeyEquivalent(with: event)
    }

    override func paste(_ sender: Any?) {
        let pb = NSPasteboard.general
        if let urls = pb.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL],
           !urls.isEmpty
        {
            let refs = urls.map { "@\($0.path)" }.joined(separator: " ") + " "
            insertText(refs, replacementRange: selectedRange())
            onDraftChanged?(string)
            return
        }
        // Always paste plain text so formatted HTML/RTF from browsers/IDEs never corrupts Psionic typography.
        pasteAsPlainText(sender)
        onDraftChanged?(string)
    }

    override func keyDown(with event: NSEvent) {
        let flags = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
        // Return / Numpad Enter: Shift+Enter inserts a multiline newline; plain Enter submits prompt
        if event.keyCode == 36 || event.keyCode == 76 {
            if flags.contains(.shift) {
                super.insertNewline(nil)
                onDraftChanged?(string)
                return
            }
            if !hasMarkedText() {
                onSubmitPrompt?()
                return
            }
        }
        if event.keyCode == 53 && !hasMarkedText() { // Escape
            onEscapeKey?()
            return
        }
        if event.keyCode == 48 && !hasMarkedText() { // Tab / Shift+Tab
            let tabMods: UInt32 = flags.contains(.shift) ? CUI3D_MOD_SHIFT : 0
            if onTabKey?(tabMods) == true { return }
        }
        super.keyDown(with: event)
    }

    override func moveUp(_ sender: Any?) {
        if string.isEmpty || !string.contains("\n") {
            if onArrowNav?(CUI3D_KEY_UP) == true { return }
        }
        super.moveUp(sender)
    }

    override func moveDown(_ sender: Any?) {
        if string.isEmpty || !string.contains("\n") {
            if onArrowNav?(CUI3D_KEY_DOWN) == true { return }
        }
        super.moveDown(sender)
    }
}

@MainActor
final class NativeFindTextField: NSTextField {
    var onFindSubmit: ((Bool) -> Void)?
    var onFindEscape: (() -> Void)?
    var onFindChanged: ((String) -> Void)?

    override func keyDown(with event: NSEvent) {
        let flags = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
        if event.keyCode == 36 || event.keyCode == 76 {
            onFindSubmit?(flags.contains(.shift))
            return
        }
        if event.keyCode == 53 {
            onFindEscape?()
            return
        }
        super.keyDown(with: event)
        onFindChanged?(stringValue)
    }

    override func textDidChange(_ notification: Notification) {
        super.textDidChange(notification)
        onFindChanged?(stringValue)
    }
}

@MainActor
final class NativeAirlockAndEffects: NSObject, NSTextViewDelegate {
    let scrollView: NSScrollView
    let airlockTextView: NativeAirlockTextView
    let findField: NativeFindTextField
    let httpPipe: HttpBytePipe
    weak var hostView: NSView?
    var onRequestFrame: (() -> Void)?
    var onPushDraftBytes: ((Data) -> Void)?
    var onPushKey: ((UInt32, UInt32) -> Void)?
    var onPushDaemonBytes: ((UInt32, Data) -> Void)?
    var onToggleFindBar: (() -> Void)?
    var onFindQueryChanged: ((String) -> Void)?
    var onFindStep: ((Int32) -> Void)?
    var onFindClose: (() -> Void)?
    var onCopyTranscriptSelection: (() -> Bool)?
    var workspaceCwd: String

    private var a11yChildren: [NSAccessibilityElement] = []
    private var lastAirlockFrame: CGRect = .zero
    private(set) var isMountedInteractive: Bool = false

    private static func loadPsionicComposerFont(size: CGFloat) -> NSFont {
        let execUrl = URL(fileURLWithPath: CommandLine.arguments[0]).resolvingSymlinksInPath()
        let resUrl = execUrl.deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Resources/PsionicSans-Variable.ttf")
        if FileManager.default.fileExists(atPath: resUrl.path),
           let descs = CTFontManagerCreateFontDescriptorsFromURL(resUrl as CFURL) as? [CTFontDescriptor],
           let base = descs.first
        {
            let wghtTag = NSNumber(value: 0x77676874 as UInt32)
            let varied = CTFontDescriptorCreateCopyWithVariation(base, wghtTag, 440.0)
            let ct = CTFontCreateWithFontDescriptor(varied, size, nil)
            return ct as NSFont
        }
        return NSFont.systemFont(ofSize: size)
    }

    init(httpPipe: HttpBytePipe) {
        self.httpPipe = httpPipe
        let fm = FileManager.default
        let cwd = fm.currentDirectoryPath
        self.workspaceCwd = (cwd.isEmpty || cwd == "/") ? NSHomeDirectory() : cwd

        let sv = NSScrollView(frame: NSRect(x: 316, y: 758, width: 610, height: 26))
        sv.drawsBackground = false
        sv.borderType = .noBorder
        sv.hasVerticalScroller = false
        sv.hasHorizontalScroller = false
        sv.autohidesScrollers = true

        let tv = NativeAirlockTextView(frame: NSRect(x: 0, y: 0, width: 610, height: 26))
        tv.drawsBackground = false
        tv.backgroundColor = .clear
        tv.isRichText = false
        tv.importsGraphics = false
        tv.allowsUndo = true
        tv.isAutomaticQuoteSubstitutionEnabled = false
        tv.isAutomaticDashSubstitutionEnabled = false
        tv.isAutomaticTextReplacementEnabled = false
        tv.isAutomaticSpellingCorrectionEnabled = false
        tv.isVerticallyResizable = true
        tv.isHorizontallyResizable = false
        tv.autoresizingMask = [.width]
        tv.textContainerInset = NSSize(width: 0, height: 2)
        tv.textContainer?.lineFragmentPadding = 0
        tv.textContainer?.widthTracksTextView = true
        tv.font = Self.loadPsionicComposerFont(size: 13.5)
        tv.textColor = NSColor(srgbRed: 0.92, green: 0.95, blue: 0.98, alpha: 1.0)
        tv.insertionPointColor = NSColor(srgbRed: 0.42, green: 0.85, blue: 0.98, alpha: 1.0)
        tv.selectedTextAttributes = [
            .backgroundColor: NSColor(srgbRed: 0.20, green: 0.62, blue: 0.84, alpha: 0.42),
            .foregroundColor: NSColor(srgbRed: 0.97, green: 0.99, blue: 1.00, alpha: 1.0)
        ]
        sv.documentView = tv

        let ff = NativeFindTextField(frame: NSRect(x: 900, y: 780, width: 196, height: 22))
        ff.isBezeled = false
        ff.drawsBackground = false
        ff.focusRingType = .none
        ff.font = Self.loadPsionicComposerFont(size: 12.5)
        ff.textColor = NSColor(srgbRed: 0.94, green: 0.97, blue: 1.0, alpha: 1.0)
        ff.placeholderString = ""
        ff.isHidden = true

        self.scrollView = sv
        self.airlockTextView = tv
        self.findField = ff
        super.init()

        ff.onFindChanged = { [weak self] q in
            self?.onFindQueryChanged?(q)
        }
        ff.onFindSubmit = { [weak self] backwards in
            self?.onFindStep?(backwards ? -1 : 1)
        }
        ff.onFindEscape = { [weak self] in
            self?.onFindClose?()
        }

        tv.delegate = self
        tv.onCopyTranscriptSelection = { [weak self] in
            self?.onCopyTranscriptSelection?() ?? false
        }
        tv.onDraftChanged = { [weak self] text in
            self?.onPushDraftBytes?(Data(text.utf8))
        }
        tv.onSubmitPrompt = { [weak self] in
            self?.onPushKey?(CUI3D_KEY_ENTER, 0)
        }
        tv.onEscapeKey = { [weak self] in
            self?.onPushKey?(CUI3D_KEY_ESCAPE, 0)
        }
        tv.onArrowNav = { [weak self] key in
            self?.onPushKey?(key, 0)
            return true
        }
        tv.onTabKey = { [weak self] mods in
            self?.onPushKey?(CUI3D_KEY_TAB, mods)
            return true
        }
        tv.onAppShortcut = { [weak self] keyCode, mods in
            if keyCode == 102 && (mods & CUI3D_MOD_SHIFT) == 0 {
                self?.onToggleFindBar?()
                return true
            }
            self?.onPushKey?(keyCode, mods)
            return true
        }
    }

    /// Builds a complete native macOS menu bar so Cmd+C/V/X/A/Z/Q/W/M/H and Edit/View commands always route cleanly.
    static func buildMainMenu(target: AnyObject? = nil) -> NSMenu {
        let mainMenu = NSMenu()

        // 1. Application Menu
        let appItem = NSMenuItem()
        let appMenu = NSMenu(title: "Psionic Code")
        appMenu.addItem(withTitle: "About Psionic Code", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "Hide Psionic Code", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        let hideOthers = appMenu.addItem(withTitle: "Hide Others", action: #selector(NSApplication.hideOtherApplications(_:)), keyEquivalent: "h")
        hideOthers.keyEquivalentModifierMask = [.command, .option]
        appMenu.addItem(withTitle: "Show All", action: #selector(NSApplication.unhideAllApplications(_:)), keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "Quit Psionic Code", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = appMenu
        mainMenu.addItem(appItem)

        // 2. File Menu
        let fileItem = NSMenuItem()
        let fileMenu = NSMenu(title: "File")
        fileMenu.addItem(withTitle: "Close Window", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        fileItem.submenu = fileMenu
        mainMenu.addItem(fileItem)

        // 3. Edit Menu (wires standard responder chain for Copy / Paste / Cut / Select All / Undo / Redo)
        let editItem = NSMenuItem()
        let editMenu = NSMenu(title: "Edit")
        editMenu.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        let redo = editMenu.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "z")
        redo.keyEquivalentModifierMask = [.command, .shift]
        editMenu.addItem(.separator())
        editMenu.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editItem.submenu = editMenu
        mainMenu.addItem(editItem)

        // 4. Window Menu
        let winItem = NSMenuItem()
        let winMenu = NSMenu(title: "Window")
        winMenu.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        winMenu.addItem(withTitle: "Zoom", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        winItem.submenu = winMenu
        mainMenu.addItem(winItem)

        _ = target
        return mainMenu
    }

    func mount(in view: NSView) {
        hostView = view
        if scrollView.superview == nil {
            view.addSubview(scrollView)
        }
        if findField.superview == nil {
            view.addSubview(findField)
        }
        isMountedInteractive = true
        focusAirlock()
    }

    func focusFindField() {
        findField.isHidden = false
        findField.window?.makeFirstResponder(findField)
    }

    func syncFindBarRect(open: Bool, viewportW: CGFloat, viewportH: CGFloat, sidebarOpenMode: UInt32, sidebarW: CGFloat) {
        findField.isHidden = !open
        guard open else { return }
        let sbW: CGFloat = (sidebarOpenMode == 0) ? sidebarW : (sidebarOpenMode == 1 ? 48.0 : 0.0)
        let availW = max(320.0, viewportW - sbW)
        let colW = min(740.0, max(280.0, availW - 48.0))
        let colX = sbW + floor((availW - colW) * 0.5)
        let fbW = min(340.0, max(220.0, colW - 24.0))
        let fbX = colX + colW - fbW
        let fbYTop: CGFloat = 38.0 + 8.0
        let flippedY = max(0, viewportH - fbYTop - 28.0)
        findField.frame = NSRect(x: fbX + 10.0, y: flippedY, width: max(80.0, fbW - 142.0), height: 22.0)
    }

    func focusAirlock() {
        airlockTextView.window?.makeFirstResponder(airlockTextView)
    }

    func syncAirlockRect(_ rect: cui3d_core_airlock_rect_t, viewportH: CGFloat) {
        let visible = (rect.flags & 1) != 0 && rect.w_pt > 4.0 && rect.h_pt > 4.0
        scrollView.isHidden = !visible
        guard visible else { return }
        // Flip top-down Coax coordinates to bottom-up AppKit coordinates
        let h = max(CGFloat(rect.h_pt), 24.0)
        let flippedY = max(0, viewportH - CGFloat(rect.y_pt) - h)
        let nextFrame = CGRect(x: CGFloat(rect.x_pt), y: flippedY, width: CGFloat(rect.w_pt), height: h)
        if abs(nextFrame.origin.x - lastAirlockFrame.origin.x) > 0.5 ||
            abs(nextFrame.origin.y - lastAirlockFrame.origin.y) > 0.5 ||
            abs(nextFrame.size.width - lastAirlockFrame.size.width) > 0.5 ||
            abs(nextFrame.size.height - lastAirlockFrame.size.height) > 0.5
        {
            scrollView.frame = nextFrame
            airlockTextView.minSize = NSSize(width: nextFrame.width, height: nextFrame.height)
            airlockTextView.maxSize = NSSize(width: nextFrame.width, height: CGFloat.greatestFiniteMagnitude)
            airlockTextView.textContainer?.containerSize = NSSize(width: nextFrame.width, height: CGFloat.greatestFiniteMagnitude)
            lastAirlockFrame = nextFrame
        }
    }

    func syncAccessibilityNodes(
        nodes: UnsafePointer<cui3d_core_a11y_node_t>,
        count: Int,
        utf8: UnsafePointer<UInt8>,
        utf8Len: Int,
        parent: NSView
    ) {
        var next: [NSAccessibilityElement] = []
        next.reserveCapacity(count)
        let vh = parent.bounds.height
        for i in 0..<count {
            let n = nodes[i]
            let el = NSAccessibilityElement()
            el.setAccessibilityParent(parent)
            el.setAccessibilityRole(n.role == 1 ? .textField : .button)
            let off = Int(n.label_offset)
            let len = Int(n.label_len)
            if off >= 0 && off + len <= utf8Len && len > 0 {
                let data = Data(bytes: utf8.advanced(by: off), count: len)
                if let label = String(data: data, encoding: .utf8) {
                    el.setAccessibilityLabel(label)
                }
            }
            let localRect = NSRect(
                x: CGFloat(n.x_pt),
                y: max(0, vh - CGFloat(n.y_pt + n.h_pt)),
                width: CGFloat(n.w_pt),
                height: CGFloat(n.h_pt)
            )
            let winRect = parent.convert(localRect, to: nil)
            let screenRect = parent.window?.convertToScreen(winRect) ?? winRect
            el.setAccessibilityFrame(screenRect)
            next.append(el)
        }
        a11yChildren = next
        parent.setAccessibilityChildren(next)
    }

    func textDidChange(_ notification: Notification) {
        onPushDraftBytes?(Data(airlockTextView.string.utf8))
    }

    func hydrateDaemonInitialState() {
        let pipe = httpPipe
        let cwd = workspaceCwd
        let endpoints: [(String, UInt32)] = [
            ("/api/plugins", CUI3D_DAEMON_KIND_PLUGINS_JSON),
            ("/api/plugins/daytoday", CUI3D_DAEMON_KIND_DAYTODAY_JSON),
            ("/api/commands", CUI3D_DAEMON_KIND_COMMANDS_JSON),
            ("/api/sessions", CUI3D_DAEMON_KIND_SESSIONS_JSON),
            ("/api/fenix/status", CUI3D_DAEMON_KIND_FENIX_JSON),
            ("/api/setup/status", CUI3D_DAEMON_KIND_SETUP_JSON)
        ]
        Task { [weak self] in
            for (path, kind) in endpoints {
                if let d = await pipe.getRawBytes(path: path) {
                    await MainActor.run { self?.onPushDaemonBytes?(kind, d) }
                }
            }
        }
        // W6 (#15160): Async workspace file tree + real `git diff` hydration off main thread
        DispatchQueue.global(qos: .utility).async { [weak self] in
            let filesData = Self.captureWorkspaceFiles(cwd: cwd)
            let diffData = Self.captureWorkspaceGitDiff(cwd: cwd)
            DispatchQueue.main.async { [weak self] in
                if !filesData.isEmpty { self?.onPushDaemonBytes?(CUI3D_DAEMON_KIND_FILES_TEXT, filesData) }
                if !diffData.isEmpty { self?.onPushDaemonBytes?(CUI3D_DAEMON_KIND_DIFF_TEXT, diffData) }
            }
        }
    }

    nonisolated static func captureWorkspaceFiles(cwd: String) -> Data {
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/usr/bin/git")
        proc.arguments = ["-C", cwd, "ls-files"]
        let outPipe = Pipe()
        proc.standardOutput = outPipe
        proc.standardError = FileHandle.nullDevice
        if (try? proc.run()) != nil {
            let raw = outPipe.fileHandleForReading.readDataToEndOfFile()
            proc.waitUntilExit()
            if proc.terminationStatus == 0 && !raw.isEmpty {
                let lines = String(decoding: raw, as: UTF8.self).split(separator: "\n").prefix(128)
                return Data(lines.joined(separator: "\n").utf8)
            }
        }
        let items = (try? FileManager.default.contentsOfDirectory(atPath: cwd))?.sorted().prefix(128) ?? []
        return Data(items.joined(separator: "\n").utf8)
    }

    nonisolated static func captureWorkspaceGitDiff(cwd: String) -> Data {
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/usr/bin/git")
        proc.arguments = ["-C", cwd, "diff", "--no-color"]
        let outPipe = Pipe()
        proc.standardOutput = outPipe
        proc.standardError = FileHandle.nullDevice
        guard (try? proc.run()) != nil else { return Data() }
        let raw = outPipe.fileHandleForReading.readDataToEndOfFile()
        proc.waitUntilExit()
        guard proc.terminationStatus == 0 && !raw.isEmpty else { return Data() }
        let lines = String(decoding: raw, as: UTF8.self).split(separator: "\n", omittingEmptySubsequences: false).prefix(256)
        return Data(lines.joined(separator: "\n").utf8)
    }

    func executeEffects(
        _ effects: [cui3d_host_effect_t],
        count: Int,
        state: OpaquePointer
    ) {
        let snap = cui3d_app_get_snapshot(state)
        let permWire: String = {
            switch snap.permission_mode {
            case CUI3D_PERM_AUTO_EDIT: return "acceptEdits"
            case CUI3D_PERM_PLAN: return "plan"
            case CUI3D_PERM_ASK: return "default"
            default: return "bypassPermissions"
            }
        }()

        for i in 0..<count {
            let e = effects[i]
            switch e.kind {
            case CUI3D_EFFECT_REQUEST_FRAME:
                onRequestFrame?()
            case CUI3D_EFFECT_SET_CURSOR:
                switch e.arg0 {
                case 1: NSCursor.pointingHand.set()
                case 2: NSCursor.iBeam.set()
                case 3: NSCursor.resizeLeftRight.set()
                default: NSCursor.arrow.set()
                }
            case CUI3D_EFFECT_FOCUS_AIRLOCK:
                focusAirlock()
            case CUI3D_EFFECT_SYNC_AIRLOCK_TEXT:
                if e.arg1 == 0 {
                    airlockTextView.string = ""
                } else {
                    var buf = [UInt8](repeating: 0, count: Int(e.arg1))
                    let n = cui3d_app_copy_arena(state, e.arg0, e.arg1, &buf, buf.count)
                    airlockTextView.string = String(bytes: buf.prefix(n), encoding: .utf8) ?? ""
                }
            case CUI3D_EFFECT_COPY_CLIPBOARD:
                var buf = [UInt8](repeating: 0, count: max(1, Int(e.arg1)))
                let n = cui3d_app_copy_arena(state, e.arg0, e.arg1, &buf, buf.count)
                if let str = String(bytes: buf.prefix(n), encoding: .utf8), !str.isEmpty {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(str, forType: .string)
                }
            case CUI3D_EFFECT_OPEN_FOLDER_PICKER:
                let panel = NSOpenPanel()
                panel.canChooseFiles = false
                panel.canChooseDirectories = true
                if panel.runModal() == .OK, let u = panel.url {
                    workspaceCwd = u.path
                }
            case CUI3D_EFFECT_QUIT_APP:
                NSApp.terminate(nil)
            case CUI3D_EFFECT_HTTP_GET:
                executeHttpGet(effect: e, state: state)
            case CUI3D_EFFECT_HTTP_POST:
                executeHttpPost(effect: e, state: state, permWire: permWire)
            default:
                break
            }
        }
    }

    private func executeHttpGet(effect: cui3d_host_effect_t, state: OpaquePointer) {
        let pipe = httpPipe
        if effect.arg0 == CUI3D_HTTP_SESSION_LOAD {
            let sidLen = Int(effect.rect.x)
            if sidLen > 0 {
                var buf = [UInt8](repeating: 0, count: sidLen)
                let n = cui3d_app_copy_arena(state, effect.arg1, UInt32(sidLen), &buf, buf.count)
                if let sid = String(bytes: buf.prefix(n), encoding: .utf8), !sid.isEmpty {
                    UserDefaults.standard.set(sid, forKey: "psionic.activeSessionId")
                    pipe.attachSession(sessionId: sid) { [weak self] data in
                        DispatchQueue.main.async { self?.onPushDaemonBytes?(CUI3D_DAEMON_KIND_SSE_EVENT, data) }
                    }
                }
            }
            return
        }
        let path: String
        let kind: UInt32
        switch effect.arg0 {
        case CUI3D_HTTP_PLUGINS_LIST: path = "/api/plugins"; kind = CUI3D_DAEMON_KIND_PLUGINS_JSON
        case CUI3D_HTTP_COMMANDS_LIST: path = "/api/commands"; kind = CUI3D_DAEMON_KIND_COMMANDS_JSON
        case CUI3D_HTTP_TBENCH_LIST: path = "/api/tbench/workbench/tasks"; kind = CUI3D_DAEMON_KIND_TBENCH_JSON
        case CUI3D_HTTP_FENIX_STATUS: path = "/api/fenix/status"; kind = CUI3D_DAEMON_KIND_FENIX_JSON
        case CUI3D_HTTP_DAYTODAY_GET: path = "/api/plugins/daytoday"; kind = CUI3D_DAEMON_KIND_DAYTODAY_JSON
        case CUI3D_HTTP_SESSIONS_LIST: path = "/api/sessions"; kind = CUI3D_DAEMON_KIND_SESSIONS_JSON
        default: return
        }
        Task { [weak self] in
            if let data = await pipe.getRawBytes(path: path) {
                await MainActor.run { self?.onPushDaemonBytes?(kind, data) }
            }
        }
    }

    private func executeHttpPost(effect: cui3d_host_effect_t, state: OpaquePointer, permWire: String) {
        let pipe = httpPipe
        let cwd = workspaceCwd
        switch effect.arg0 {
        case CUI3D_HTTP_SEND_PROMPT:
            let len = Int(effect.rect.x)
            var buf = [UInt8](repeating: 0, count: max(1, len))
            let n = cui3d_app_copy_arena(state, effect.arg1, UInt32(len), &buf, buf.count)
            guard let prompt = String(bytes: buf.prefix(n), encoding: .utf8), !prompt.isEmpty else { return }
            Task { [weak self] in
                await pipe.sendPrompt(prompt: prompt, cwd: cwd, permissionMode: permWire) { [weak self] sseData in
                    Task { @MainActor in self?.onPushDaemonBytes?(CUI3D_DAEMON_KIND_SSE_EVENT, sseData) }
                }
            }
        case CUI3D_HTTP_ABORT_TURN:
            Task { await pipe.abortTurn() }
        case CUI3D_HTTP_NEW_SESSION:
            pipe.resetSession()
        case CUI3D_HTTP_SET_PERMISSION:
            Task { await pipe.updatePermissionMode(permWire) }
        case CUI3D_HTTP_PLUGINS_TOGGLE:
            var idBuf = [UInt8](repeating: 0, count: 128)
            let n = cui3d_app_plugin_id_at(state, effect.arg1, &idBuf, idBuf.count)
            guard let pluginId = String(bytes: idBuf.prefix(n), encoding: .utf8), !pluginId.isEmpty else { return }
            let enabled = effect.rect.x > 0.5
            Task { [weak self] in
                if let d = await pipe.postRawBytes(path: "/api/plugins/toggle", jsonBody: ["pluginId": pluginId, "enabled": enabled]) {
                    await MainActor.run { self?.onPushDaemonBytes?(CUI3D_DAEMON_KIND_PLUGINS_JSON, d) }
                }
                if let c = await pipe.getRawBytes(path: "/api/commands") {
                    await MainActor.run { self?.onPushDaemonBytes?(CUI3D_DAEMON_KIND_COMMANDS_JSON, c) }
                }
            }
        case CUI3D_HTTP_PLUGINS_DISABLE:
            Task { [weak self] in
                if let d = await pipe.postRawBytes(path: "/api/plugins/disable-all") {
                    await MainActor.run { self?.onPushDaemonBytes?(CUI3D_DAEMON_KIND_PLUGINS_JSON, d) }
                }
            }
        case CUI3D_HTTP_PLUGINS_RESET:
            Task { [weak self] in
                if let d = await pipe.postRawBytes(path: "/api/plugins/reset-defaults") {
                    await MainActor.run { self?.onPushDaemonBytes?(CUI3D_DAEMON_KIND_PLUGINS_JSON, d) }
                }
            }
        case CUI3D_HTTP_DAYTODAY_SET:
            let prof = effect.arg1 == CUI3D_PROFILE_FRUGAL ? "frugal" : (effect.arg1 == CUI3D_PROFILE_MAX_SPEED ? "max-speed" : "balanced")
            var body: [String: Any] = ["profile": prof]
            let enableSuite = effect.rect.y > 0.5
            if enableSuite { body["enabled"] = true; body["enableCompanions"] = true }
            Task { [weak self] in
                if let d = await pipe.postRawBytes(path: "/api/plugins/daytoday", jsonBody: body) {
                    await MainActor.run { self?.onPushDaemonBytes?(CUI3D_DAEMON_KIND_DAYTODAY_JSON, d) }
                }
                if enableSuite {
                    if let p = await pipe.getRawBytes(path: "/api/plugins") { await MainActor.run { self?.onPushDaemonBytes?(CUI3D_DAEMON_KIND_PLUGINS_JSON, p) } }
                    if let c = await pipe.getRawBytes(path: "/api/commands") { await MainActor.run { self?.onPushDaemonBytes?(CUI3D_DAEMON_KIND_COMMANDS_JSON, c) } }
                }
            }
        default:
            break
        }
    }
}
