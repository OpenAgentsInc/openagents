// Firm reason: 6 (macOS AppKit NSWindow + WKWebView + oa-worker process host for the bare Coax + @effect/ui desktop app).
import AppKit
import Foundation
import WebKit

private final class BareSchemeHandler: NSObject, WKURLSchemeHandler {
    private let rootURL: URL

    init(rootURL: URL) {
        self.rootURL = rootURL.standardizedFileURL
        super.init()
    }

    private static func mimeType(for ext: String) -> String {
        switch ext.lowercased() {
        case "html", "htm": return "text/html; charset=utf-8"
        case "js", "mjs": return "application/javascript; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "json": return "application/json; charset=utf-8"
        case "svg": return "image/svg+xml"
        case "png": return "image/png"
        case "woff2": return "font/woff2"
        default: return "application/octet-stream"
        }
    }

    private func resolveURL(_ requestURL: URL) -> URL {
        var rel = requestURL.path
        while rel.hasPrefix("/") { rel.removeFirst() }
        if rel.isEmpty { rel = "index.html" }
        let candidate = rootURL.appendingPathComponent(rel).standardizedFileURL
        guard candidate.path.hasPrefix(rootURL.path + "/") || candidate.path == rootURL.path else {
            return rootURL.appendingPathComponent("index.html")
        }
        var isDir: ObjCBool = false
        if FileManager.default.fileExists(atPath: candidate.path, isDirectory: &isDir), !isDir.boolValue {
            return candidate
        }
        return rootURL.appendingPathComponent("index.html")
    }

    func webView(_ webView: WKWebView, start urlSchemeTask: any WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url else {
            urlSchemeTask.didFailWithError(NSError(domain: "OpenAgents", code: 400))
            return
        }
        let fileURL = resolveURL(url)
        guard let data = try? Data(contentsOf: fileURL) else {
            let resp = HTTPURLResponse(url: url, statusCode: 404, httpVersion: "HTTP/1.1", headerFields: nil)!
            urlSchemeTask.didReceive(resp)
            urlSchemeTask.didFinish()
            return
        }
        let headers: [String: String] = [
            "Content-Type": Self.mimeType(for: fileURL.pathExtension),
            "Content-Length": String(data.count),
            "Cache-Control": fileURL.pathExtension.lowercased() == "html" ? "no-cache" : "public, max-age=3600"
        ]
        let resp = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers)!
        urlSchemeTask.didReceive(resp)
        urlSchemeTask.didReceive(data)
        urlSchemeTask.didFinish()
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: any WKURLSchemeTask) {}
}

/// Thin child-process bridge to the bundled compiled Coax `oa-worker` binary running
/// `google/gemini-4-neon` with full permissions inside the selected working directory and MCP disabled.
private final class NeonWorkerSession {
    private let queue = DispatchQueue(label: "openagents.bare.neon-worker", qos: .userInitiated)
    private let workerPath: String
    private var cwd: String
    private var sessionID: String
    private let onEvent: ([String: Any]) -> Void

    private var process: Process?
    private var stdinHandle: FileHandle?
    private var stdoutBuf = Data()
    private var stderrTail = ""
    private var isReady = false
    private var turnActive = false
    private var pendingLines: [String] = []
    private var shuttingDown = false
    private var restarting = false

    init(workerPath: String, cwd: String, onEvent: @escaping ([String: Any]) -> Void) {
        self.workerPath = workerPath
        self.cwd = cwd
        self.sessionID = "bare-\(UUID().uuidString.lowercased().prefix(12))"
        self.onEvent = onEvent
    }

    func currentCwd() -> String {
        queue.sync { cwd }
    }

    @discardableResult
    func setCwd(_ nextCwd: String) -> Bool {
        queue.sync {
            if turnActive {
                return false
            }
            if nextCwd == cwd {
                return true
            }
            restarting = true
            writeRawLocked("{\"stop\":true}\n")
            try? stdinHandle?.close()
            stdinHandle = nil
            if let proc = process, proc.isRunning {
                proc.terminate()
            }
            process = nil
            stdoutBuf.removeAll(keepingCapacity: true)
            stderrTail = ""
            isReady = false
            pendingLines.removeAll()
            cwd = nextCwd
            sessionID = "bare-\(UUID().uuidString.lowercased().prefix(12))"
            restarting = false
            _ = ensureStartedLocked()
            return true
        }
    }

    func warmStart() {
        queue.async { [weak self] in
            self?.ensureStartedLocked()
        }
    }

    func sendPrompt(_ prompt: String) {
        queue.async { [weak self] in
            guard let self else { return }
            guard self.ensureStartedLocked() else {
                self.emit([
                    "kind": "ended",
                    "ending": "error",
                    "text": "Failed to launch oa-worker at \(self.workerPath)"
                ])
                return
            }
            let payload: [String: Any] = [
                "task": prompt,
                "session": self.sessionID,
                "cwd": self.cwd,
                "model": "google/gemini-4-neon"
            ]
            guard let data = try? JSONSerialization.data(withJSONObject: payload),
                  let json = String(data: data, encoding: .utf8) else {
                return
            }
            self.turnActive = true
            let line = json + "\n"
            if self.isReady {
                self.writeRawLocked(line)
            } else {
                self.pendingLines.append(line)
            }
        }
    }

    func interrupt() {
        queue.async { [weak self] in
            guard let self else { return }
            self.writeRawLocked("{\"interrupt\":true}\n")
        }
    }

    func shutdown() {
        queue.sync {
            shuttingDown = true
            writeRawLocked("{\"stop\":true}\n")
            try? stdinHandle?.close()
            stdinHandle = nil
            if let proc = process, proc.isRunning {
                proc.terminate()
            }
            process = nil
            isReady = false
            turnActive = false
            pendingLines.removeAll()
        }
    }

    @discardableResult
    private func ensureStartedLocked() -> Bool {
        if let proc = process, proc.isRunning {
            return true
        }
        guard FileManager.default.isExecutableFile(atPath: workerPath) else {
            return false
        }

        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: workerPath)
        proc.currentDirectoryURL = URL(fileURLWithPath: cwd)
        proc.environment = Self.workerEnvironment()

        let inPipe = Pipe()
        let outPipe = Pipe()
        let errPipe = Pipe()
        proc.standardInput = inPipe
        proc.standardOutput = outPipe
        proc.standardError = errPipe

        stdoutBuf.removeAll(keepingCapacity: true)
        stderrTail = ""
        isReady = false

        outPipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let chunk = handle.availableData
            guard let self else { return }
            if chunk.isEmpty {
                handle.readabilityHandler = nil
                return
            }
            self.queue.async {
                self.consumeStdoutLocked(chunk)
            }
        }

        errPipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let chunk = handle.availableData
            guard let self else { return }
            if chunk.isEmpty {
                handle.readabilityHandler = nil
                return
            }
            if let str = String(data: chunk, encoding: .utf8) {
                self.queue.async {
                    self.stderrTail = String((self.stderrTail + str).suffix(4096))
                }
            }
        }

        proc.terminationHandler = { [weak self] terminated in
            guard let self else { return }
            outPipe.fileHandleForReading.readabilityHandler = nil
            errPipe.fileHandleForReading.readabilityHandler = nil
            self.queue.async {
                // Ignore stale termination callbacks from an earlier worker after cwd switch.
                guard self.process === terminated else { return }
                let wasActive = self.turnActive
                let wasShuttingDown = self.shuttingDown || self.restarting
                let detail = self.stderrTail.trimmingCharacters(in: .whitespacesAndNewlines)
                self.process = nil
                self.stdinHandle = nil
                self.isReady = false
                self.turnActive = false
                self.pendingLines.removeAll()
                if wasActive && !wasShuttingDown {
                    let msg = detail.isEmpty
                        ? "oa-worker exited (status \(terminated.terminationStatus))"
                        : detail
                    self.emit([
                        "kind": "ended",
                        "ending": "error",
                        "text": msg
                    ])
                }
            }
        }

        do {
            try proc.run()
            self.process = proc
            self.stdinHandle = inPipe.fileHandleForWriting
            return true
        } catch {
            return false
        }
    }

    private func consumeStdoutLocked(_ chunk: Data) {
        stdoutBuf.append(chunk)
        let newline: UInt8 = 0x0A
        while let idx = stdoutBuf.firstIndex(of: newline) {
            let lineData = stdoutBuf[stdoutBuf.startIndex..<idx]
            stdoutBuf.removeSubrange(stdoutBuf.startIndex...idx)
            guard !lineData.isEmpty,
                  let obj = try? JSONSerialization.jsonObject(with: lineData) as? [String: Any],
                  let kind = obj["kind"] as? String else {
                continue
            }
            handleWorkerEventLocked(kind: kind, obj: obj)
        }
    }

    private func handleWorkerEventLocked(kind: String, obj: [String: Any]) {
        switch kind {
        case "ready":
            isReady = true
            if !pendingLines.isEmpty {
                let queued = pendingLines
                pendingLines.removeAll()
                for line in queued {
                    writeRawLocked(line)
                }
            }
        case "permit":
            // Full permissions: auto-allow any interactive permit immediately so nothing stalls.
            if let ticket = obj["ticket"] as? NSNumber {
                let answer: [String: Any] = [
                    "answer": true,
                    "ticket": ticket.intValue,
                    "option": "allow_session"
                ]
                if let data = try? JSONSerialization.data(withJSONObject: answer),
                   let json = String(data: data, encoding: .utf8) {
                    writeRawLocked(json + "\n")
                }
            }
        case "thought", "ask", "command", "view", "reply", "phase":
            emit(obj)
        case "ended":
            turnActive = false
            emit(obj)
        default:
            break
        }
    }

    private func writeRawLocked(_ line: String) {
        guard let handle = stdinHandle, let data = line.data(using: .utf8) else { return }
        try? handle.write(contentsOf: data)
    }

    private func emit(_ event: [String: Any]) {
        DispatchQueue.main.async { [onEvent] in
            onEvent(event)
        }
    }

    private static func workerEnvironment() -> [String: String] {
        var env = ProcessInfo.processInfo.environment
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        let extraPaths = [
            "/opt/homebrew/bin",
            "/usr/local/bin",
            "\(home)/.nix-profile/bin",
            "\(home)/google-cloud-sdk/bin",
            "\(home)/.local/bin",
            "/usr/bin",
            "/bin",
            "/usr/sbin",
            "/sbin"
        ]
        var merged = (env["PATH"] ?? "").split(separator: ":").map(String.init)
        for p in extraPaths where !merged.contains(p) {
            merged.append(p)
        }
        env["PATH"] = merged.joined(separator: ":")
        env["SSH_CONNECTION"] = "1"
        env["OA_AGENT_MODEL"] = "google/gemini-4-neon"
        env["OA_AGENT_BARE_MODE"] = "1"
        env["OA_AGENT_ALLOWED_TOOLS"] = "Read,Edit,Write,Bash,Glob,Grep"
        env["OA_AGENT_SUBAGENTS"] = "0"
        env["OA_AGENT_PERMISSION_MODE"] = "bypass"
        env["OA_AGENT_BYPASS_PERMISSIONS"] = "1"
        env["OA_AGENT_CONFINE_CWD"] = "1"
        env["OA_AGENT_SANDBOX_MODE"] = "enforced"
        env["OA_AGENT_GIT_GUARD"] = "0"
        env["OA_AGENT_HOOKS_MODE"] = "off"
        env["OA_AGENT_AUTO_MEMORY"] = "0"
        env["OA_MCP_ALLOWLIST_EMPTY"] = "1"
        env["OA_MCP_SERVERS_JSON"] = "[]"
        env.removeValue(forKey: "OA_DESKTOP_AUTH_FILE")
        return env
    }
}

private final class BareWindowController: NSObject, NSWindowDelegate, WKNavigationDelegate, WKScriptMessageHandler {
    private static let cwdDefaultsKey = "oa.bare.cwd"
    private static let recentCwdsDefaultsKey = "oa.bare.recentCwds"
    private static let maxRecentCwds = 8

    let window: NSWindow
    let webView: WKWebView
    private let schemeHandler: BareSchemeHandler
    private let worker: NeonWorkerSession
    private var recentCwds: [String]

    private static func canonicalExistingDirectory(_ rawPath: String) -> String? {
        let trimmed = rawPath.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        let expanded = (trimmed as NSString).expandingTildeInPath
        let canonical = URL(fileURLWithPath: expanded).resolvingSymlinksInPath().standardizedFileURL.path
        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: canonical, isDirectory: &isDir), isDir.boolValue else {
            return nil
        }
        return canonical
    }

    private static func desktopStateFileURL() -> URL {
        if let xdg = ProcessInfo.processInfo.environment["XDG_CONFIG_HOME"]?
            .trimmingCharacters(in: .whitespacesAndNewlines),
           !xdg.isEmpty {
            return URL(fileURLWithPath: xdg)
                .appendingPathComponent("openagents", isDirectory: true)
                .appendingPathComponent("desktop-state.json")
        }
        return FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent(".config", isDirectory: true)
            .appendingPathComponent("openagents", isDirectory: true)
            .appendingPathComponent("desktop-state.json")
    }

    private static func loadPersistedState() -> (cwd: String?, recent: [String]) {
        let url = desktopStateFileURL()
        if let data = try? Data(contentsOf: url),
           let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            let cwd = obj["cwd"] as? String
            let recent = obj["recentCwds"] as? [String] ?? []
            return (cwd, recent)
        }
        // One-time fallback from legacy macOS UserDefaults into shared desktop-state.json.
        let legacyCwd = UserDefaults.standard.string(forKey: cwdDefaultsKey)
        let legacyRecent = UserDefaults.standard.stringArray(forKey: recentCwdsDefaultsKey) ?? []
        return (legacyCwd, legacyRecent)
    }

    private static func parseCliCwdArgument() -> String? {
        let args = CommandLine.arguments
        var i = 1
        while i < args.count {
            if (args[i] == "--cwd" || args[i] == "--folder"), i + 1 < args.count {
                return args[i + 1]
            }
            i += 1
        }
        return nil
    }

    @discardableResult
    private static func savePersistedState(cwd: String, recent: [String]) -> [String] {
        // Merge existing on-disk recent directories so concurrent windows do not clobber each other.
        let existing = loadPersistedState()
        var merged: [String] = []
        if let canonActive = canonicalExistingDirectory(cwd) {
            merged.append(canonActive)
        } else if !cwd.isEmpty {
            merged.append(cwd)
        }
        for entry in recent + existing.recent {
            if let canon = canonicalExistingDirectory(entry), !merged.contains(canon) {
                merged.append(canon)
                if merged.count >= maxRecentCwds { break }
            }
        }

        let url = desktopStateFileURL()
        let dir = url.deletingLastPathComponent()
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let payload: [String: Any] = ["cwd": cwd, "recentCwds": merged]
        if let data = try? JSONSerialization.data(withJSONObject: payload, options: [.prettyPrinted, .sortedKeys]) {
            try? data.write(to: url, options: .atomic)
        }
        UserDefaults.standard.set(cwd, forKey: cwdDefaultsKey)
        UserDefaults.standard.set(merged, forKey: recentCwdsDefaultsKey)
        return merged
    }

    private static func loadInitialDirectories() -> (cwd: String, recent: [String]) {
        let home = canonicalExistingDirectory(FileManager.default.homeDirectoryForCurrentUser.path)
            ?? FileManager.default.homeDirectoryForCurrentUser.path
        let cliCwd = parseCliCwdArgument().flatMap(canonicalExistingDirectory)
        let envCwd = ProcessInfo.processInfo.environment["OA_DESKTOP_CWD"]
            .flatMap(canonicalExistingDirectory)
        let persisted = loadPersistedState()
        let savedCwd = persisted.cwd.flatMap(canonicalExistingDirectory)
        let validSavedRecent = persisted.recent.compactMap(canonicalExistingDirectory)
        let active = cliCwd ?? envCwd ?? savedCwd ?? validSavedRecent.first ?? home

        var recent: [String] = [active]
        for canon in validSavedRecent {
            if !recent.contains(canon) {
                recent.append(canon)
                if recent.count >= maxRecentCwds { break }
            }
        }
        let merged = savePersistedState(cwd: active, recent: recent)
        return (active, merged)
    }

    private static func initialWindowFrame() -> (frame: NSRect, hasScreenOrigin: Bool) {
        let fallback = NSRect(x: 0, y: 0, width: 1480, height: 960)
        guard let visible = (NSScreen.main ?? NSScreen.screens.first)?.visibleFrame,
              visible.width > 0, visible.height > 0 else {
            return (fallback, false)
        }
        let targetWidth = min(1680, max(1280, (visible.width * 0.88).rounded()))
        let targetHeight = min(1120, max(860, (visible.height * 0.90).rounded()))
        let width = min(visible.width, targetWidth)
        let height = min(visible.height, targetHeight)
        let originX = (visible.minX + (visible.width - width) / 2.0).rounded()
        let originY = (visible.minY + (visible.height - height) / 2.0).rounded()
        return (NSRect(x: originX, y: originY, width: width, height: height), true)
    }

    init(webUIRoot: URL, workerPath: String) {
        self.schemeHandler = BareSchemeHandler(rootURL: webUIRoot)

        let initialWindow = Self.initialWindowFrame()
        let style: NSWindow.StyleMask = [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView]
        let win = NSWindow(contentRect: initialWindow.frame, styleMask: style, backing: .buffered, defer: false)
        win.title = "OpenAgents"
        win.titleVisibility = .hidden
        win.titlebarAppearsTransparent = true
        win.isMovableByWindowBackground = true
        win.backgroundColor = NSColor(srgbRed: 0.0353, green: 0.0353, blue: 0.0392, alpha: 1.0)
        win.appearance = NSAppearance(named: .darkAqua)
        win.minSize = NSSize(width: 520, height: 360)
        win.tabbingMode = .disallowed
        if initialWindow.hasScreenOrigin {
            win.setFrame(initialWindow.frame, display: false)
        } else {
            win.center()
        }
        self.window = win

        let cfg = WKWebViewConfiguration()
        cfg.websiteDataStore = .default()
        cfg.setURLSchemeHandler(self.schemeHandler, forURLScheme: "openagents")
        let ucc = WKUserContentController()
        let initialCwdPayload: [String: Any] = [
            "kind": "cwd",
            "cwd": worker.currentCwd(),
            "recentCwds": recentCwds
        ]
        let initialCwdJSON: String = {
            guard let data = try? JSONSerialization.data(withJSONObject: initialCwdPayload, options: []),
                  let json = String(data: data, encoding: .utf8) else {
                return "{\"kind\":\"cwd\",\"cwd\":\"\",\"recentCwds\":[]}"
            }
            return json
        }()
        let osScript = WKUserScript(
            source: """
            window.__oaBareInitialCwd = \(initialCwdJSON);
            if (document.documentElement) { document.documentElement.setAttribute('data-desktop-os', 'macos'); }
            """,
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        )
        ucc.addUserScript(osScript)
        cfg.userContentController = ucc

        let wv = WKWebView(
            frame: win.contentView?.bounds ?? NSRect(origin: .zero, size: initialWindow.frame.size),
            configuration: cfg
        )
        wv.autoresizingMask = [.width, .height]
        wv.setValue(false, forKey: "drawsBackground")
        if #available(macOS 13.3, *) {
            wv.isInspectable = true
        }
        self.webView = wv

        let initial = Self.loadInitialDirectories()
        self.recentCwds = initial.recent

        var dispatchToWeb: (([String: Any]) -> Void)?
        self.worker = NeonWorkerSession(workerPath: workerPath, cwd: initial.cwd) { event in
            dispatchToWeb?(event)
        }

        super.init()

        dispatchToWeb = { [weak self] event in
            self?.pushEventToWeb(event)
        }

        win.delegate = self
        wv.navigationDelegate = self
        ucc.add(self, name: "oaDesktop")
        win.contentView?.addSubview(wv)
        win.initialFirstResponder = wv

        if let url = URL(string: "openagents://app/index.html") {
            wv.load(URLRequest(url: url))
        }
        win.makeKeyAndOrderFront(nil)
        win.makeFirstResponder(wv)
        worker.warmStart()
    }

    func show() {
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        focusWebInput()
    }

    func windowDidBecomeKey(_ notification: Notification) {
        focusWebInput()
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        pushCwdStateToWeb()
        focusWebInput()
    }

    private func focusWebInput() {
        window.makeFirstResponder(webView)
        webView.evaluateJavaScript("window.__oaBareFocus && window.__oaBareFocus();", completionHandler: nil)
    }

    private func pushCwdStateToWeb() {
        let active = worker.currentCwd()
        pushEventToWeb([
            "kind": "cwd",
            "cwd": active,
            "recentCwds": recentCwds
        ])
    }

    private func applyWorkingDirectory(_ rawPath: String) {
        guard let canonical = Self.canonicalExistingDirectory(rawPath) else {
            pushCwdStateToWeb()
            return
        }
        guard worker.setCwd(canonical) else {
            pushCwdStateToWeb()
            return
        }
        var updated = recentCwds.filter { $0 != canonical }
        updated.insert(canonical, at: 0)
        if updated.count > Self.maxRecentCwds {
            updated = Array(updated.prefix(Self.maxRecentCwds))
        }
        recentCwds = Self.savePersistedState(cwd: canonical, recent: updated)
        pushCwdStateToWeb()
        focusWebInput()
    }

    private func pickWorkingDirectory() {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = false
        panel.canCreateDirectories = true
        panel.prompt = "Select"
        panel.message = "Choose a working directory for OpenAgents"
        panel.directoryURL = URL(fileURLWithPath: worker.currentCwd())
        panel.beginSheetModal(for: window) { [weak self] response in
            guard let self else { return }
            if response == .OK, let path = panel.url?.path {
                self.applyWorkingDirectory(path)
            } else {
                self.focusWebInput()
            }
        }
    }

    func shutdown() {
        worker.shutdown()
    }

    private func pushEventToWeb(_ event: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: event),
              let json = String(data: data, encoding: .utf8) else { return }
        webView.evaluateJavaScript("window.__oaBareEvent && window.__oaBareEvent(\(json));", completionHandler: nil)
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any],
              let method = body["method"] as? String else { return }

        if method == "drag" {
            if let event = NSApp.currentEvent {
                window.performDrag(with: event)
            }
            return
        }

        if method == "interrupt" {
            worker.interrupt()
            return
        }

        if method == "getCwd" {
            pushCwdStateToWeb()
            return
        }

        if method == "pickCwd" {
            pickWorkingDirectory()
            return
        }

        if method == "setCwd" {
            if let path = body["path"] as? String {
                applyWorkingDirectory(path)
            }
            return
        }

        if method == "submit" {
            let id = body["id"] as? String ?? ""
            let text = body["text"] as? String ?? ""
            let validated = Self.validatePromptWithCoax(text)
            let accepted = validated != nil
            if let prompt = validated {
                worker.sendPrompt(prompt)
            }
            if let idJSON = try? JSONSerialization.data(withJSONObject: [id]),
               let idList = String(data: idJSON, encoding: .utf8) {
                let js = "window.__oaBareAck && window.__oaBareAck(\(idList)[0], \(accepted ? "true" : "false"));"
                webView.evaluateJavaScript(js, completionHandler: nil)
            }
        }
    }

    private static func validatePromptWithCoax(_ text: String) -> String? {
        let inputBytes = Array(text.utf8)
        var outBuf = [UInt8](repeating: 0, count: max(64, inputBytes.count + 1))
        let count: Int64 = inputBytes.withUnsafeBufferPointer { inPtr in
            outBuf.withUnsafeMutableBufferPointer { outPtr in
                let rawPtr = inPtr.baseAddress.map { UnsafePointer<CChar>(OpaquePointer($0)) }
                let coaxIn = coax_string(data: rawPtr, count: Int64(inPtr.count))
                let coaxOut = coax_v_u8(data: outPtr.baseAddress, count: Int64(outPtr.count))
                return oa_bare_accept_prompt(coaxIn, coaxOut)
            }
        }
        guard count > 0 else { return nil }
        return String(decoding: outBuf[0..<Int(count)], as: UTF8.self)
    }
}

private final class BareAppDelegate: NSObject, NSApplicationDelegate {
    private var controller: BareWindowController?

    func applicationDidFinishLaunching(_ notification: Notification) {
        installStandardMenus()
        guard let resURL = Bundle.main.resourceURL else {
            NSApp.terminate(nil)
            return
        }
        let webUIRoot = resURL.appendingPathComponent("WebUI")
        let workerPath = resURL.appendingPathComponent("oa-worker").path
        controller = BareWindowController(webUIRoot: webUIRoot, workerPath: workerPath)
        NSApp.activate(ignoringOtherApps: true)
    }

    func applicationWillTerminate(_ notification: Notification) {
        controller?.shutdown()
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        controller?.show()
        return true
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }

    private func installStandardMenus() {
        let mainMenu = NSMenu()

        let appItem = NSMenuItem()
        let appMenu = NSMenu(title: "OpenAgents")
        appMenu.addItem(withTitle: "Hide OpenAgents", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "Quit OpenAgents", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = appMenu
        mainMenu.addItem(appItem)

        let editItem = NSMenuItem()
        let editMenu = NSMenu(title: "Edit")
        editMenu.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        editMenu.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "Z")
        editMenu.addItem(.separator())
        editMenu.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editItem.submenu = editMenu
        mainMenu.addItem(editItem)

        let windowItem = NSMenuItem()
        let windowMenu = NSMenu(title: "Window")
        windowMenu.addItem(withTitle: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        windowMenu.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windowItem.submenu = windowMenu
        mainMenu.addItem(windowItem)

        NSApp.mainMenu = mainMenu
    }
}

@main
enum OpenAgentsBareApp {
    static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.regular)
        let delegate = BareAppDelegate()
        app.delegate = delegate
        app.run()
    }
}
