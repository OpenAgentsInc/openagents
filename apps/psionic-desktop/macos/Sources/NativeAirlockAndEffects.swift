import AppKit
import Foundation

// MARK: - Thin Native IME InputAirlock, A11y Mirror & Host Effect Executor (Wave TD-2 #15151)
// Translates AppKit IME/keyboard/clipboard/cursor/A11y syscalls 1:1 with Coax `cui3d_app_*`.

@MainActor
final class NativeAirlockField: NSTextField {
    var onKeyAction: ((UInt32, UInt32) -> Bool)?

    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        let flags = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
        var mods: UInt32 = (flags.contains(.command) ? CUI3D_MOD_CMD : 0) | (flags.contains(.shift) ? CUI3D_MOD_SHIFT : 0)
        if event.keyCode == 48 && flags.contains(.shift) {
            if onKeyAction?(CUI3D_KEY_TAB, CUI3D_MOD_SHIFT) == true { return true }
        }
        if (mods & CUI3D_MOD_CMD) != 0, let first = event.charactersIgnoringModifiers?.lowercased().unicodeScalars.first {
            if onKeyAction?(first.value, mods) == true { return true }
        }
        return super.performKeyEquivalent(with: event)
    }
}

@MainActor
final class NativeAirlockAndEffects: NSObject, NSTextFieldDelegate {
    let airlockField: NativeAirlockField
    let httpPipe: HttpBytePipe
    weak var hostView: NSView?
    var onRequestFrame: (() -> Void)?
    var onPushDraftBytes: ((Data) -> Void)?
    var onPushKey: ((UInt32, UInt32) -> Void)?
    var onPushDaemonBytes: ((UInt32, Data) -> Void)?
    var workspaceCwd: String

    private var a11yChildren: [NSAccessibilityElement] = []
    private var lastAirlockFrame: CGRect = .zero

    init(httpPipe: HttpBytePipe) {
        self.httpPipe = httpPipe
        let fm = FileManager.default
        let cwd = fm.currentDirectoryPath
        self.workspaceCwd = (cwd.isEmpty || cwd == "/") ? NSHomeDirectory() : cwd

        let tf = NativeAirlockField(frame: NSRect(x: 316, y: 758, width: 610, height: 22))
        tf.isBezeled = false
        tf.drawsBackground = false
        tf.focusRingType = .none
        tf.textColor = .clear
        tf.font = NSFont.systemFont(ofSize: 13.5)
        tf.usesSingleLineMode = true
        tf.lineBreakMode = .byClipping
        self.airlockField = tf
        super.init()

        tf.delegate = self
        tf.onKeyAction = { [weak self] keyCode, mods in
            self?.onPushKey?(keyCode, mods)
            return true
        }
    }

    func mount(in view: NSView) {
        hostView = view
        if airlockField.superview == nil {
            view.addSubview(airlockField)
        }
        focusAirlock()
    }

    func focusAirlock() {
        airlockField.window?.makeFirstResponder(airlockField)
    }

    func syncAirlockRect(_ rect: cui3d_core_airlock_rect_t, viewportH: CGFloat) {
        let visible = (rect.flags & 1) != 0 && rect.w_pt > 4.0 && rect.h_pt > 4.0
        airlockField.isHidden = !visible
        guard visible else { return }
        // Flip top-down Coax coordinates to bottom-up AppKit coordinates
        let flippedY = max(0, viewportH - CGFloat(rect.y_pt + rect.h_pt))
        let nextFrame = CGRect(x: CGFloat(rect.x_pt), y: flippedY, width: CGFloat(rect.w_pt), height: CGFloat(rect.h_pt))
        if abs(nextFrame.origin.x - lastAirlockFrame.origin.x) > 0.5 ||
            abs(nextFrame.origin.y - lastAirlockFrame.origin.y) > 0.5 ||
            abs(nextFrame.size.width - lastAirlockFrame.size.width) > 0.5 ||
            abs(nextFrame.size.height - lastAirlockFrame.size.height) > 0.5
        {
            airlockField.frame = nextFrame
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

    func controlTextDidChange(_ obj: Notification) {
        let data = Data(airlockField.stringValue.utf8)
        onPushDraftBytes?(data)
    }

    func control(_ control: NSControl, textView: NSTextView, doCommandBy commandSelector: Selector) -> Bool {
        if commandSelector == #selector(NSResponder.insertNewline(_:)) { onPushKey?(CUI3D_KEY_ENTER, 0); return true }
        if commandSelector == #selector(NSResponder.cancelOperation(_:)) { onPushKey?(CUI3D_KEY_ESCAPE, 0); return true }
        if commandSelector == #selector(NSResponder.moveUp(_:)) { onPushKey?(CUI3D_KEY_UP, 0); return true }
        if commandSelector == #selector(NSResponder.moveDown(_:)) { onPushKey?(CUI3D_KEY_DOWN, 0); return true }
        if commandSelector == #selector(NSResponder.insertBacktab(_:)) { onPushKey?(CUI3D_KEY_TAB, CUI3D_MOD_SHIFT); return true }
        if commandSelector == #selector(NSResponder.insertTab(_:)) { onPushKey?(CUI3D_KEY_TAB, 0); return true }
        return false
    }

    func hydrateDaemonInitialState() {
        let pipe = httpPipe
        let endpoints: [(String, UInt32)] = [
            ("/api/plugins", CUI3D_DAEMON_KIND_PLUGINS_JSON),
            ("/api/plugins/daytoday", CUI3D_DAEMON_KIND_DAYTODAY_JSON),
            ("/api/commands", CUI3D_DAEMON_KIND_COMMANDS_JSON),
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
                    airlockField.stringValue = ""
                } else {
                    var buf = [UInt8](repeating: 0, count: Int(e.arg1))
                    let n = cui3d_app_copy_arena(state, e.arg0, e.arg1, &buf, buf.count)
                    airlockField.stringValue = String(bytes: buf.prefix(n), encoding: .utf8) ?? ""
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
                executeHttpGet(code: e.arg0)
            case CUI3D_EFFECT_HTTP_POST:
                executeHttpPost(effect: e, state: state, permWire: permWire)
            default:
                break
            }
        }
    }

    private func executeHttpGet(code: UInt32) {
        let pipe = httpPipe
        let path: String
        let kind: UInt32
        switch code {
        case CUI3D_HTTP_PLUGINS_LIST: path = "/api/plugins"; kind = CUI3D_DAEMON_KIND_PLUGINS_JSON
        case CUI3D_HTTP_COMMANDS_LIST: path = "/api/commands"; kind = CUI3D_DAEMON_KIND_COMMANDS_JSON
        case CUI3D_HTTP_TBENCH_LIST: path = "/api/tbench/workbench/tasks"; kind = CUI3D_DAEMON_KIND_TBENCH_JSON
        case CUI3D_HTTP_FENIX_STATUS: path = "/api/fenix/status"; kind = CUI3D_DAEMON_KIND_FENIX_JSON
        case CUI3D_HTTP_DAYTODAY_GET: path = "/api/plugins/daytoday"; kind = CUI3D_DAEMON_KIND_DAYTODAY_JSON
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
