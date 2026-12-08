// Firm reason: 6 (iOS WKWebView host serving the bundled @effect/ui static SPA over openagents://app/ WKURLSchemeHandler with pure-black OLED chrome, safe-area inset integration, and MobileBridge).
import Combine
import SwiftUI
import UIKit
import WebKit

extension Notification.Name {
    static let oaMobileDeepLink = Notification.Name("OAMobileDeepLinkNotification")
}

/// Zero-port local bundle scheme handler serving `Bundle.main/WebUI/` over `openagents://app/`.
final class MobileWebSchemeHandler: NSObject, WKURLSchemeHandler {
    private let rootURL: URL

    init(rootURL: URL) {
        self.rootURL = rootURL.standardizedFileURL
        super.init()
    }

    func webView(_ webView: WKWebView, start urlSchemeTask: any WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url else {
            urlSchemeTask.didFailWithError(URLError(.badURL))
            return
        }
        guard (url.host ?? "").lowercased() == "app" else {
            respond(task: urlSchemeTask, url: url, status: 403, mime: "text/plain; charset=utf-8", data: Data("Forbidden".utf8))
            return
        }
        var relPath = url.path
        if relPath.hasPrefix("/") {
            relPath.removeFirst()
        }
        if relPath.isEmpty || relPath == "/" {
            relPath = "index.html"
        }

        let candidate = rootURL.appendingPathComponent(relPath).standardizedFileURL
        let rootPrefix = rootURL.path.hasSuffix("/") ? rootURL.path : rootURL.path + "/"
        guard candidate.path.hasPrefix(rootPrefix) || candidate.path == rootURL.path else {
            respond(task: urlSchemeTask, url: url, status: 403, mime: "text/plain; charset=utf-8", data: Data("Forbidden".utf8))
            return
        }

        let resolvedFile: URL
        if FileManager.default.fileExists(atPath: candidate.path), !isDirectory(candidate) {
            resolvedFile = candidate
        } else if (relPath == "gamebuilder" || relPath.hasPrefix("gamebuilder/")),
                  FileManager.default.fileExists(atPath: rootURL.appendingPathComponent("gamebuilder/index.html").path) {
            // SPA fallback for embedded GameBuilder routes
            resolvedFile = rootURL.appendingPathComponent("gamebuilder/index.html")
        } else {
            // SPA fallback for client routes
            resolvedFile = rootURL.appendingPathComponent("index.html")
        }

        guard let data = try? Data(contentsOf: resolvedFile) else {
            respond(task: urlSchemeTask, url: url, status: 404, mime: "text/plain; charset=utf-8", data: Data("Not Found".utf8))
            return
        }

        respond(
            task: urlSchemeTask,
            url: url,
            status: 200,
            mime: Self.mimeType(for: resolvedFile.pathExtension.lowercased()),
            data: data
        )
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: any WKURLSchemeTask) {
        // Synchronous bundle file reads finish immediately.
    }

    private func isDirectory(_ url: URL) -> Bool {
        var dir: ObjCBool = false
        return FileManager.default.fileExists(atPath: url.path, isDirectory: &dir) && dir.boolValue
    }

    private func respond(task: any WKURLSchemeTask, url: URL, status: Int, mime: String, data: Data) {
        let headers: [String: String] = [
            "Content-Type": mime,
            "Content-Length": "\(data.count)",
            "Cache-Control": "no-cache",
        ]
        if let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers) {
            task.didReceive(response)
            task.didReceive(data)
            task.didFinish()
        } else {
            task.didFailWithError(URLError(.cannotParseResponse))
        }
    }

    static func mimeType(for ext: String) -> String {
        switch ext {
        case "html", "htm": return "text/html; charset=utf-8"
        case "js", "mjs": return "application/javascript; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "json": return "application/json; charset=utf-8"
        case "svg": return "image/svg+xml"
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "webp": return "image/webp"
        case "woff2": return "font/woff2"
        case "woff": return "font/woff"
        case "ttf": return "font/ttf"
        case "ico": return "image/x-icon"
        case "glb": return "model/gltf-binary"
        case "gltf": return "model/gltf+json"
        case "zip": return "application/zip"
        case "wav": return "audio/wav"
        case "mp3": return "audio/mpeg"
        case "ogg": return "audio/ogg"
        default: return "application/octet-stream"
        }
    }
}

struct MobileWebRootView: UIViewControllerRepresentable {
    @ObservedObject var account: MobileAccountController
    @ObservedObject var shell: MobileShellState

    func makeUIViewController(context: Context) -> MobileWebViewController {
        MobileWebViewController(account: account, shell: shell)
    }

    func updateUIViewController(_ uiViewController: MobileWebViewController, context: Context) {
        uiViewController.syncAuthStateIfNeeded()
    }
}

@MainActor
final class MobileWebViewController: UIViewController, WKNavigationDelegate, WKUIDelegate {
    private let account: MobileAccountController
    private let shell: MobileShellState
    private let bridge: MobileBridgeHost
    private let gameBuilderBridge = GameBuilderBridge()

    private var webView: WKWebView?
    private var cancellables: Set<AnyCancellable> = []
    private var lastKnownAccountID: String = ""

    init(
        account: MobileAccountController,
        shell: MobileShellState
    ) {
        self.account = account
        self.shell = shell
        self.bridge = MobileBridgeHost(account: account, shell: shell)
        self.lastKnownAccountID = account.accountID
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) not supported")
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
    }

    override var preferredStatusBarStyle: UIStatusBarStyle {
        .lightContent
    }

    private func applyNativeThemeChrome(_ spec: MobileColorThemeSpec) {
        let bg = spec.uiColor
        overrideUserInterfaceStyle = .dark
        view.backgroundColor = bg
        webView?.backgroundColor = bg
        webView?.scrollView.backgroundColor = bg
        setNeedsStatusBarAppearanceUpdate()
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        overrideUserInterfaceStyle = .dark
        view.backgroundColor = shell.activeColorTheme.uiColor
        view.accessibilityIdentifier = "mobile.webui.root"

        guard let webUIRoot = Bundle.main.resourceURL?.appendingPathComponent("WebUI", isDirectory: true),
              FileManager.default.fileExists(atPath: webUIRoot.appendingPathComponent("index.html").path) else {
            showMissingBundleLabel()
            return
        }

        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.websiteDataStore = .default()
        config.setURLSchemeHandler(MobileWebSchemeHandler(rootURL: webUIRoot), forURLScheme: "openagents")

        let contentController = WKUserContentController()
        let weakHandler = bridge.makeWeakHandler()
        contentController.add(weakHandler, name: MobileBridgeHost.handlerName)
        contentController.add(weakHandler, name: MobileBridgeHost.bareHandlerName)
        contentController.add(gameBuilderBridge.makeWeakHandler(), name: GameBuilderBridge.handlerName)
        contentController.addUserScript(makeBootstrapScript())
        contentController.addUserScript(gameBuilderBridge.makeUserScript())
        config.userContentController = contentController

        let wv = WKWebView(frame: view.bounds, configuration: config)
        wv.translatesAutoresizingMaskIntoConstraints = false
        wv.navigationDelegate = self
        wv.uiDelegate = self
        wv.isOpaque = false
        wv.backgroundColor = shell.activeColorTheme.uiColor
        wv.scrollView.backgroundColor = shell.activeColorTheme.uiColor
        wv.scrollView.contentInsetAdjustmentBehavior = .never
        wv.scrollView.bounces = false
        wv.scrollView.isScrollEnabled = false
        wv.allowsBackForwardNavigationGestures = false
        wv.accessibilityIdentifier = "mobile.webui.webview"
        #if DEBUG
        if #available(iOS 16.4, *) {
            wv.isInspectable = true
        }
        #endif

        view.addSubview(wv)
        view.keyboardLayoutGuide.usesBottomSafeArea = false
        view.keyboardLayoutGuide.followsUndockedKeyboard = false
        NSLayoutConstraint.activate([
            wv.topAnchor.constraint(equalTo: view.topAnchor),
            wv.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
            wv.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            wv.trailingAnchor.constraint(equalTo: view.trailingAnchor),
        ])

        self.webView = wv
        bridge.attach(to: wv)
        gameBuilderBridge.attach(to: wv, presenter: self)

        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleDeepLinkNotification(_:)),
            name: .oaMobileDeepLink,
            object: nil
        )
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleWillEnterForegroundNotification),
            name: UIApplication.willEnterForegroundNotification,
            object: nil
        )

        shell.$activeColorTheme
            .removeDuplicates()
            .sink { [weak self] theme in
                self?.applyNativeThemeChrome(theme)
            }
            .store(in: &cancellables)

        account.$accountID
            .removeDuplicates()
            .sink { [weak self] newID in
                guard let self else { return }
                if !newID.isEmpty, newID != self.lastKnownAccountID {
                    self.lastKnownAccountID = newID
                    self.bridge.pushEvent(topic: "mobile.accountChanged", payload: ["accountId": newID])
                }
            }
            .store(in: &cancellables)

        loadInitialPage()
    }

    func syncAuthStateIfNeeded() {
        let current = account.accountID
        if !current.isEmpty, current != lastKnownAccountID {
            lastKnownAccountID = current
            bridge.pushEvent(topic: "mobile.accountChanged", payload: ["accountId": current])
        }
    }

    private func loadInitialPage() {
        if let url = URL(string: "openagents://app/index.html") {
            webView?.load(URLRequest(url: url))
        }
    }

    private func makeBootstrapScript() -> WKUserScript {
        let version = (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String) ?? "1.0.0"
        let build = (Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String) ?? "1"
        let activeConv = (bridge.sessionBridge.activeConversationID ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        var initMeta: [String: Any] = [
            "os": "ios",
            "appVersion": version,
            "buildNumber": build,
            "apiOrigin": CloudAPIBase.origin,
        ]
        if !activeConv.isEmpty {
            initMeta["initialConversationId"] = activeConv
        }
        let initJson: String
        if let data = try? JSONSerialization.data(withJSONObject: initMeta),
           let str = String(data: data, encoding: .utf8) {
            initJson = str
        } else {
            initJson = "{\"os\":\"ios\",\"appVersion\":\"1.0.0\"}"
        }

        let initialTheme = shell.activeColorTheme
        let localStorageKeyLine: String
        if let keyB64 = LocalWebViewDbKeyKeychainStore.getOrCreateKeyBase64(), !keyB64.isEmpty {
            localStorageKeyLine = "  window.__OA_LOCAL_STORAGE_KEY_B64__ = \"\(keyB64)\";"
        } else {
            localStorageKeyLine = ""
        }
        let source = """
        (function() {
          if (window.__OA_IOS_BOOTSTRAPPED__ === true) return;
          window.__OA_IOS_BOOTSTRAPPED__ = true;
        \(localStorageKeyLine)
          window.__OA_MOBILE_INIT__ = \(initJson);
          window.__OA_MOBILE_HANDLER__ = "oaMobile";
          window.__oaAppInitialColorTheme = "\(initialTheme.id)";
          if (document.documentElement) {
            if (!document.documentElement.getAttribute("data-color-theme")) {
              document.documentElement.setAttribute("data-color-theme", "\(initialTheme.id)");
            }
            if (!document.documentElement.getAttribute("data-theme-mode")) {
              document.documentElement.setAttribute("data-theme", "\(initialTheme.polarity)");
              document.documentElement.setAttribute("data-theme-mode", "\(initialTheme.polarity)");
              document.documentElement.style.colorScheme = "\(initialTheme.polarity)";
            }
          }
        })();
        """
        return WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true)
    }

    @objc private func handleWillEnterForegroundNotification() {
        bridge.syncAppAuthIfUnverified()
        bridge.notifyCreditsRefresh()
    }

    @objc private func handleDeepLinkNotification(_ note: Notification) {
        guard let url = note.object as? URL else { return }
        let host = (url.host ?? "").lowercased()
        let comps = URLComponents(url: url, resolvingAgainstBaseURL: false)
        if host == "github" {
            bridge.notifyCreditsRefresh()
            return
        }
        if host == "ask" {
            if let prompt = comps?.queryItems?.first(where: { $0.name == "prompt" || $0.name == "q" })?.value,
               !prompt.isEmpty {
                bridge.pushEvent(topic: "mobile.prefillPrompt", payload: ["text": prompt])
            }
            return
        }
        if host == "gamebuilder" {
            if let gbUrl = URL(string: "openagents://app/gamebuilder/index.html") {
                webView?.load(URLRequest(url: gbUrl))
            }
            return
        }
        if host == "chat" || host == "c" {
            let convID = url.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            if !convID.isEmpty {
                bridge.pushEvent(topic: "mobile.openConversation", payload: ["id": convID])
            } else {
                bridge.pushEvent(topic: "mobile.newChat", payload: [:])
            }
        }
    }

    private func showMissingBundleLabel() {
        let label = UILabel()
        label.text = "OpenAgents WebUI bundle missing."
        label.textColor = .secondaryLabel
        label.textAlignment = .center
        label.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(label)
        NSLayoutConstraint.activate([
            label.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            label.centerYAnchor.constraint(equalTo: view.centerYAnchor),
        ])
    }

    // MARK: - WKNavigationDelegate

    enum NavigationDecision: Equatable {
        case allow
        case cancel
        case openExternalAndCancel(URL)
    }

    nonisolated static func evaluateNavigationDecision(
        url: URL?,
        isTargetMainFrame: Bool,
        isSourceMainFrame: Bool
    ) -> NavigationDecision {
        guard let url else {
            return .cancel
        }
        let scheme = (url.scheme ?? "").lowercased()
        if scheme == "openagents" {
            return (url.host ?? "").lowercased() == "app" && isTargetMainFrame ? .allow : .cancel
        }
        if scheme == "about" || scheme == "blob" {
            return .allow
        }
        if (scheme == "https" || scheme == "http"), isTargetMainFrame, isSourceMainFrame {
            return .openExternalAndCancel(url)
        }
        return .cancel
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        let isSourceMainFrame = navigationAction.sourceFrame.isMainFrame
        let isTargetMainFrame = navigationAction.targetFrame?.isMainFrame ?? isSourceMainFrame
        switch Self.evaluateNavigationDecision(
            url: navigationAction.request.url,
            isTargetMainFrame: isTargetMainFrame,
            isSourceMainFrame: isSourceMainFrame
        ) {
        case .allow:
            decisionHandler(.allow)
        case .cancel:
            decisionHandler(.cancel)
        case .openExternalAndCancel(let externalURL):
            UIApplication.shared.open(externalURL)
            decisionHandler(.cancel)
        }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        NSLog("[OpenAgents MobileWebUI] WebContent process terminated; reloading cleanly.")
        bridge.cancelAllStreams()
        loadInitialPage()
    }

    // MARK: - WKUIDelegate

    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if navigationAction.sourceFrame.isMainFrame,
           let url = navigationAction.request.url,
           let scheme = url.scheme?.lowercased(),
           scheme == "https" || scheme == "http" {
            UIApplication.shared.open(url)
        }
        return nil
    }
}
