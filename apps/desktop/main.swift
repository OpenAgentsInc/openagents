// Firm reason: 6 (macOS AppKit NSWindow + WKWebView + WKURLSchemeHandler host for the bare Coax + @effect/ui desktop app).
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

private final class BareWindowController: NSObject, NSWindowDelegate, WKScriptMessageHandler {
    let window: NSWindow
    let webView: WKWebView
    private let schemeHandler: BareSchemeHandler

    init(webUIRoot: URL) {
        self.schemeHandler = BareSchemeHandler(rootURL: webUIRoot)

        let frame = NSRect(x: 0, y: 0, width: 960, height: 640)
        let style: NSWindow.StyleMask = [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView]
        let win = NSWindow(contentRect: frame, styleMask: style, backing: .buffered, defer: false)
        win.title = "OpenAgents"
        win.titleVisibility = .hidden
        win.titlebarAppearsTransparent = true
        win.isMovableByWindowBackground = true
        win.backgroundColor = NSColor(srgbRed: 0.0353, green: 0.0353, blue: 0.0392, alpha: 1.0)
        win.appearance = NSAppearance(named: .darkAqua)
        win.minSize = NSSize(width: 520, height: 360)
        win.tabbingMode = .disallowed
        win.center()
        self.window = win

        let cfg = WKWebViewConfiguration()
        cfg.websiteDataStore = .default()
        cfg.setURLSchemeHandler(self.schemeHandler, forURLScheme: "openagents")
        let ucc = WKUserContentController()
        cfg.userContentController = ucc

        let wv = WKWebView(frame: win.contentView?.bounds ?? frame, configuration: cfg)
        wv.autoresizingMask = [.width, .height]
        wv.setValue(false, forKey: "drawsBackground")
        if #available(macOS 13.3, *) {
            wv.isInspectable = true
        }
        self.webView = wv

        super.init()

        win.delegate = self
        ucc.add(self, name: "oaDesktop")
        win.contentView?.addSubview(wv)

        if let url = URL(string: "openagents://app/index.html") {
            wv.load(URLRequest(url: url))
        }
        win.makeKeyAndOrderFront(nil)
    }

    func show() {
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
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

        if method == "submit" {
            let id = body["id"] as? String ?? ""
            let text = body["text"] as? String ?? ""
            let accepted = Self.validatePromptWithCoax(text) != nil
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
        guard let webUIRoot = Bundle.main.resourceURL?.appendingPathComponent("WebUI") else {
            NSApp.terminate(nil)
            return
        }
        controller = BareWindowController(webUIRoot: webUIRoot)
        NSApp.activate(ignoringOtherApps: true)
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
