// Firm reason: 6 (AppKit frameless NSWindow + WKWebView + WKURLSchemeHandler host for the shared @effect/ui Desktop frontend; GitHub #14167).
import AppKit
import Foundation
import WebKit

/// Serves the bundled static `@effect/ui` SPA (`Contents/Resources/WebUI/`) over
/// `openagents://app/...` with zero open localhost TCP ports and proper ES-module MIME/CORS headers.
final class DesktopWebSchemeHandler: NSObject, WKURLSchemeHandler {
    private let rootURL: URL

    init(rootURL: URL) {
        self.rootURL = rootURL.standardizedFileURL
        super.init()
    }

    private static func mimeType(for pathExtension: String) -> String {
        switch pathExtension.lowercased() {
        case "html", "htm": return "text/html; charset=utf-8"
        case "js", "mjs", "cjs": return "application/javascript; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "json": return "application/json; charset=utf-8"
        case "svg": return "image/svg+xml"
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "webp": return "image/webp"
        case "woff2": return "font/woff2"
        case "woff": return "font/woff"
        case "wasm": return "application/wasm"
        case "txt", "md": return "text/plain; charset=utf-8"
        default: return "application/octet-stream"
        }
    }

    private func resolveFileURL(for requestURL: URL) -> URL {
        var rel = requestURL.path
        while rel.hasPrefix("/") { rel.removeFirst() }
        if rel.isEmpty { rel = "index.html" }
        let candidate = rootURL.appendingPathComponent(rel).standardizedFileURL
        // Strict path-confinement guard: never serve outside Contents/Resources/WebUI/.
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
            urlSchemeTask.didFailWithError(NSError(domain: "OpenAgentsDesktop", code: 400))
            return
        }
        let fileURL = resolveFileURL(for: url)
        guard let data = try? Data(contentsOf: fileURL) else {
            let notFound = HTTPURLResponse(
                url: url,
                statusCode: 404,
                httpVersion: "HTTP/1.1",
                headerFields: ["Content-Type": "text/plain; charset=utf-8"]
            )!
            urlSchemeTask.didReceive(notFound)
            urlSchemeTask.didReceive(Data("Not found".utf8))
            urlSchemeTask.didFinish()
            return
        }
        let headers: [String: String] = [
            "Content-Type": Self.mimeType(for: fileURL.pathExtension),
            "Content-Length": String(data.count),
            "Access-Control-Allow-Origin": "*",
            "Cache-Control": fileURL.pathExtension.lowercased() == "html" ? "no-cache" : "public, max-age=3600"
        ]
        let response = HTTPURLResponse(
            url: url,
            statusCode: 200,
            httpVersion: "HTTP/1.1",
            headerFields: headers
        )!
        urlSchemeTask.didReceive(response)
        urlSchemeTask.didReceive(data)
        urlSchemeTask.didFinish()
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: any WKURLSchemeTask) {}
}

/// Native macOS frameless window hosting the shared `@effect/ui` frontend inside `WKWebView`,
/// wired to `DesktopBridgeHost` for Psionic local ML, local `oa-worker`/`claudeworker`/`coder-host`
/// coding agents, git worktrees, local diffs/files, and native account/window controls.
final class DesktopWebWindow: NSObject, NSWindowDelegate, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
    let window: NSWindow
    let webView: WKWebView
    let bridge: DesktopBridgeHost
    private let schemeHandler: DesktopWebSchemeHandler?
    private let devURL: URL?
    private var pendingEvents: [[String: Any]] = []
    private var flushTimer: DispatchSourceTimer?
    private var eventSeq: Int = 0
    private var isFullscreen: Bool = false

    var runningCount: Int { bridge.runningCount }
    var runsOutliveQuit: Bool { bridge.runsOutliveQuit }

    init?(webUIRoot: URL?) {
        let envDev = ProcessInfo.processInfo.environment["OA_WEB_UI_DEV_URL"]?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let resolvedDevURL: URL? = !envDev.isEmpty ? URL(string: envDev) : nil
        if resolvedDevURL == nil && webUIRoot == nil {
            return nil
        }
        self.devURL = resolvedDevURL
        self.schemeHandler = webUIRoot.map { DesktopWebSchemeHandler(rootURL: $0) }
        self.bridge = DesktopBridgeHost()

        let frame = NSRect(x: 0, y: 0, width: 1340, height: 860)
        let style: NSWindow.StyleMask = [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView]
        let win = NSWindow(contentRect: frame, styleMask: style, backing: .buffered, defer: false)
        win.title = "OpenAgents"
        win.titleVisibility = .hidden
        win.titlebarAppearsTransparent = true
        win.isMovableByWindowBackground = false
        win.backgroundColor = NSColor(srgbRed: 0.035, green: 0.035, blue: 0.043, alpha: 1.0)
        win.appearance = NSAppearance(named: .darkAqua)
        win.minSize = NSSize(width: 780, height: 520)
        win.tabbingMode = .disallowed
        win.center()
        win.setFrameAutosaveName("OpenAgentsEffectWindow")
        self.window = win

        let cfg = WKWebViewConfiguration()
        cfg.websiteDataStore = .default()
        if let handler = self.schemeHandler {
            cfg.setURLSchemeHandler(handler, forURLScheme: "openagents")
        }
        let ucc = WKUserContentController()
        let appVer = BundleMetadata.currentUpdateIdentifier
        let initJSON = """
        window.__OA_DESKTOP_INIT__ = {
          os: "macos",
          appVersion: "\(appVer.replacingOccurrences(of: "\"", with: "\\\""))",
          fullscreen: false
        };
        if (document.documentElement) {
          document.documentElement.setAttribute("data-desktop-os", "macos");
        }
        window.addEventListener("error", function(ev) {
          try {
            window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.oaDesktop &&
              window.webkit.messageHandlers.oaDesktop.postMessage({
                v: 1, id: "log_err", method: "app.logError",
                params: { message: String(ev.message || ev.error || "unknown error"), filename: String(ev.filename || ""), lineno: Number(ev.lineno || 0) }
              });
          } catch (_) {}
        });
        window.addEventListener("unhandledrejection", function(ev) {
          try {
            window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.oaDesktop &&
              window.webkit.messageHandlers.oaDesktop.postMessage({
                v: 1, id: "log_rej", method: "app.logError",
                params: { message: "unhandledrejection: " + String(ev.reason || "unknown") }
              });
          } catch (_) {}
        });
        """
        ucc.addUserScript(WKUserScript(source: initJSON, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        cfg.userContentController = ucc
        cfg.preferences.setValue(true, forKey: "developerExtrasEnabled")

        let wv = WKWebView(frame: win.contentView?.bounds ?? frame, configuration: cfg)
        wv.autoresizingMask = [.width, .height]
        wv.setValue(false, forKey: "drawsBackground")
        if #available(macOS 13.3, *) {
            wv.isInspectable = true
        }
        self.webView = wv

        super.init()

        win.delegate = self
        wv.navigationDelegate = self
        wv.uiDelegate = self
        ucc.add(self, name: "oaDesktop")
        win.contentView?.addSubview(wv)

        bridge.ownerWindow = self
        bridge.onPushEvent = { [weak self] topic, payload in
            self?.enqueueEvent(topic: topic, payload: payload)
        }
        bridge.onUpdateDockBadge = { count in
            DispatchQueue.main.async {
                NSApp.dockTile.badgeLabel = count > 0 ? String(count) : nil
            }
        }
        bridge.start()

        loadApp()
        win.makeKeyAndOrderFront(nil)
    }

    private func loadApp() {
        if let devURL {
            webView.load(URLRequest(url: devURL))
            return
        }
        if let url = URL(string: "openagents://app/index.html#/chat") {
            webView.load(URLRequest(url: url))
        }
    }

    func show() {
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    func retire() {
        flushTimer?.cancel()
        flushTimer = nil
        webView.configuration.userContentController.removeScriptMessageHandler(forName: "oaDesktop")
        bridge.retire()
    }

    // MARK: - AppKit Menu / Delegate Forwarding

    func newChat() {
        enqueueEvent(topic: "menu.action", payload: ["action": "new-chat"])
    }

    func toggleSidebar() {
        enqueueEvent(topic: "menu.action", payload: ["action": "toggle-sidebar"])
    }

    func togglePalette() {
        enqueueEvent(topic: "menu.action", payload: ["action": "toggle-palette"])
    }

    func openSettings() {
        enqueueEvent(topic: "menu.action", payload: ["action": "open-settings"])
    }

    func openLogin() {
        show()
        enqueueEvent(topic: "menu.action", payload: ["action": "open-login"])
    }

    func openModels() {
        enqueueEvent(topic: "menu.action", payload: ["action": "open-models"])
    }

    func openAgents() {
        enqueueEvent(topic: "menu.action", payload: ["action": "open-agents"])
    }

    func backToChats() {
        enqueueEvent(topic: "menu.action", payload: ["action": "back-to-chat"])
    }

    func chooseFolder() {
        bridge.presentFolderPicker { _ in }
    }

    func openFolderURL(_ url: URL) {
        bridge.setFolder(url, persist: true)
    }

    func stopAllChats() {
        bridge.stopAllRuns()
    }

    func submitQuickAccessPrompt(_ prompt: String) {
        show()
        bridge.submitQuickAccessPrompt(prompt)
    }

    func syncAccountSettings() {
        enqueueEvent(topic: "account.changed", payload: [:])
    }

    func performStartWindowDrag() {
        DispatchQueue.main.async { [weak self] in
            guard let self, let ev = NSApp.currentEvent else { return }
            self.window.performDrag(with: ev)
        }
    }

    func performTitlebarDoubleClick() {
        DispatchQueue.main.async { [weak self] in
            self?.window.performZoom(nil)
        }
    }

    // MARK: - NSWindowDelegate

    func windowDidEnterFullScreen(_ notification: Notification) {
        isFullscreen = true
        enqueueEvent(topic: "window.fullscreenChanged", payload: ["fullscreen": true])
    }

    func windowDidExitFullScreen(_ notification: Notification) {
        isFullscreen = false
        enqueueEvent(topic: "window.fullscreenChanged", payload: ["fullscreen": false])
    }

    // MARK: - WKNavigationDelegate

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.cancel)
            return
        }
        if url.scheme?.lowercased() == "openagents" {
            decisionHandler(.allow)
            return
        }
        if let devURL,
           url.scheme == devURL.scheme,
           url.host == devURL.host,
           url.port == devURL.port {
            decisionHandler(.allow)
            return
        }
        if url.scheme == "http" || url.scheme == "https" || url.scheme == "mailto" {
            NSWorkspace.shared.open(url)
        }
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        NSLog("OpenAgents DesktopWebWindow: loaded %@", webView.url?.absoluteString ?? "(nil)")
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        NSLog("OpenAgents DesktopWebWindow: navigation failed: %@", error.localizedDescription)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        NSLog("OpenAgents DesktopWebWindow: provisional navigation failed: %@", error.localizedDescription)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        NSLog("OpenAgents DesktopWebWindow: WebContent process terminated; reloading UI cleanly while daemon runs continue.")
        loadApp()
    }

    // MARK: - WKUIDelegate (Native file open panel for <input type="file">)

    func webView(
        _ webView: WKWebView,
        runOpenPanelWith parameters: WKOpenPanelParameters,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping ([URL]?) -> Void
    ) {
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.beginSheetModal(for: window) { response in
            completionHandler(response == .OK ? panel.urls : nil)
        }
    }

    // MARK: - WKScriptMessageHandler (JS -> Native RPC)

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "oaDesktop",
              let body = message.body as? [String: Any],
              let reqId = body["id"] as? String,
              let method = body["method"] as? String else { return }
        let params = (body["params"] as? [String: Any]) ?? [:]
        bridge.handleRPC(method: method, params: params, isFullscreen: isFullscreen) { [weak self] result in
            guard let self else { return }
            switch result {
            case .success(let value):
                self.postJSONToJS(["v": 1, "id": reqId, "ok": true, "result": value])
            case .failure(let err):
                self.postJSONToJS([
                    "v": 1,
                    "id": reqId,
                    "ok": false,
                    "error": [
                        "code": "BRIDGE_ERROR",
                        "message": err.localizedDescription,
                        "retryable": false
                    ]
                ])
            }
        }
    }

    // MARK: - Native -> JS Coalesced Event Delivery (16ms batch cadence)

    private func enqueueEvent(topic: String, payload: [String: Any]) {
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.eventSeq += 1
            self.pendingEvents.append([
                "topic": topic,
                "seq": self.eventSeq,
                "payload": payload
            ])
            if self.flushTimer == nil {
                let timer = DispatchSource.makeTimerSource(queue: .main)
                timer.schedule(deadline: .now() + .milliseconds(16))
                timer.setEventHandler { [weak self] in
                    self?.flushPendingEvents()
                }
                self.flushTimer = timer
                timer.resume()
            }
        }
    }

    private func flushPendingEvents() {
        flushTimer?.cancel()
        flushTimer = nil
        guard !pendingEvents.isEmpty else { return }
        let batch = pendingEvents
        pendingEvents.removeAll(keepingCapacity: true)
        postJSONToJS(["v": 1, "events": batch])
    }

    private func postJSONToJS(_ payload: [String: Any]) {
        DispatchQueue.main.async { [weak self] in
            guard let self,
                  let data = try? JSONSerialization.data(withJSONObject: payload, options: []),
                  let json = String(data: data, encoding: .utf8) else { return }
            let js = "window.__oaDesktopRecv && window.__oaDesktopRecv(\(json));"
            self.webView.evaluateJavaScript(js, completionHandler: nil)
        }
    }
}
