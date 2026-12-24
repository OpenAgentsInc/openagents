import UIKit
import WebKit

@MainActor
final class MobileWebViewController: UIViewController, WKNavigationDelegate {
    let bridgeHost = MobileBridgeHost()
    private var otaSupervisor: OtaSupervisor?
    private var webView: WKWebView!
    private var deliveryMode: String = "embedded"
    private var lastBackgroundOtaPollAt: Date?

    private static let otaForegroundPollCooldownSeconds: TimeInterval = 60.0

    override var preferredStatusBarStyle: UIStatusBarStyle {
        .lightContent
    }

    private static let voidBackground = UIColor(
        red: 3.0 / 255.0,
        green: 3.0 / 255.0,
        blue: 3.0 / 255.0,
        alpha: 1.0
    )

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Self.voidBackground
        bridgeHost.presentingController = self

        let config = WKWebViewConfiguration()
        let webRoot = Bundle.main.resourceURL?.appendingPathComponent("WebUI")
            ?? Bundle.main.bundleURL.appendingPathComponent("WebUI")
        #if DEBUG
        let defaultOtaFeed: String? = ProcessInfo.processInfo.environment["PSIONIC_OTA_FEED_URL"]
        #else
        let defaultOtaFeed: String? = OtaSupervisor.defaultProductionFeedUrl
        #endif
        let ota = OtaSupervisor(embeddedWebRoot: webRoot, defaultFeedUrl: defaultOtaFeed)
        self.otaSupervisor = ota
        bridgeHost.otaSupervisor = ota

        let (entryURL, deliveryMode) = Self.resolveEntryURL()
        self.deliveryMode = deliveryMode
        if deliveryMode == "embedded" {
            _ = ota.selectAndArmBootSlot()
        }

        ota.onReloadFallbackRequired = { [weak self] _ in
            Task { @MainActor in
                self?.reloadEmbeddedSlot()
            }
        }
        if deliveryMode == "embedded" {
            ota.onBootInteractiveConfirmed = { [weak self] in
                Task { @MainActor in
                    self?.triggerBackgroundOtaCheckIfEligible(respectCooldown: false)
                }
            }
            NotificationCenter.default.addObserver(
                self,
                selector: #selector(handleWillEnterForeground),
                name: UIApplication.willEnterForegroundNotification,
                object: nil
            )
        }
        bridgeHost.onReloadWebUI = { [weak self] in
            self?.reloadEmbeddedSlot()
        }

        config.setURLSchemeHandler(
            MobileWebSchemeHandler(
                rootURLProvider: { [weak ota] in
                    ota?.activeWebRootURL() ?? webRoot
                },
                fallbackRootURL: webRoot
            ),
            forURLScheme: "psionic"
        )

        let contentController = WKUserContentController()
        let snapshot = MobileBridgeHost.makeInitSnapshot(
            delivery: deliveryMode,
            pendingPairUri: bridgeHost.pendingPairUri,
            pendingSessionUri: bridgeHost.pendingSessionUri
        )
        #if DEBUG
        if ProcessInfo.processInfo.environment["PSIONIC_CLEAR_WEB_STORAGE_ON_BOOT"] == "1" {
            let clearStorageScript = WKUserScript(
                source: "try { window.localStorage.clear(); } catch (_) {}",
                injectionTime: .atDocumentStart,
                forMainFrameOnly: true
            )
            contentController.addUserScript(clearStorageScript)
        }
        #endif
        if let snapData = try? JSONSerialization.data(withJSONObject: snapshot, options: []),
           let snapJson = String(data: snapData, encoding: .utf8)
        {
            let bootstrapScript = WKUserScript(
                source: "window.__PSIONIC_MOBILE_INIT__ = \(snapJson);",
                injectionTime: .atDocumentStart,
                forMainFrameOnly: true
            )
            contentController.addUserScript(bootstrapScript)
        }
        contentController.add(bridgeHost, name: MobileBridgeHost.channelName)
        config.userContentController = contentController

        let wv = WKWebView(frame: .zero, configuration: config)
        wv.translatesAutoresizingMaskIntoConstraints = false
        wv.isOpaque = false
        wv.backgroundColor = .clear
        if #available(iOS 15.0, *) {
            wv.underPageBackgroundColor = .clear
        }
        wv.scrollView.backgroundColor = .clear
        wv.scrollView.bounces = false
        wv.scrollView.contentInsetAdjustmentBehavior = .never
        wv.navigationDelegate = self
        #if DEBUG
        if #available(iOS 16.4, *) {
            wv.isInspectable = true
        }
        #endif

        bridgeHost.webView = wv
        webView = wv
        view.addSubview(wv)
        NSLayoutConstraint.activate([
            wv.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            wv.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            wv.topAnchor.constraint(equalTo: view.topAnchor),
            wv.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        ])
        bridgeHost.gpuCompositor.attach(behind: wv, in: view)

        wv.load(URLRequest(url: entryURL))
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
    }

    @objc private func handleWillEnterForeground() {
        guard bridgeHost.markedInteractive else { return }
        triggerBackgroundOtaCheckIfEligible(respectCooldown: true)
    }

    private func triggerBackgroundOtaCheckIfEligible(respectCooldown: Bool) {
        guard deliveryMode == "embedded",
              let ota = otaSupervisor,
              ota.statusSnapshot().feedUrl != nil
        else {
            return
        }
        let now = Date()
        if respectCooldown,
           let last = lastBackgroundOtaPollAt,
           now.timeIntervalSince(last) < Self.otaForegroundPollCooldownSeconds
        {
            return
        }
        lastBackgroundOtaPollAt = now
        Task.detached(priority: .utility) {
            _ = try? await ota.checkAndStage()
        }
    }

    private func reloadEmbeddedSlot() {
        bridgeHost.resetInteractiveBeforeReload()
        guard let url = URL(string: "psionic://app/index.html") else { return }
        webView?.load(URLRequest(url: url))
    }

    func handleIncomingURL(_ url: URL) {
        bridgeHost.forwardIncomingDeepLink(url.absoluteString)
    }

    private static func resolveEntryURL() -> (URL, String) {
        #if DEBUG
        if let rawDev = ProcessInfo.processInfo.environment["PSIONIC_DEV_HMR_URL"],
           let devURL = URL(string: rawDev),
           let scheme = devURL.scheme,
           let host = devURL.host
        {
            let origin = devURL.port.map { "\(scheme)://\(host):\($0)" } ?? "\(scheme)://\(host)"
            let admitted = origin.withCString { pmc_bridge_admit_dev_origin(true, $0) }
            if admitted {
                return (devURL, "hmr")
            }
        }
        if let entryQuery = ProcessInfo.processInfo.environment["PSIONIC_ENTRY_QUERY"],
           !entryQuery.isEmpty,
           let qURL = URL(string: "psionic://app/index.html?\(entryQuery)")
        {
            return (qURL, "embedded")
        }
        #endif
        return (URL(string: "psionic://app/index.html")!, "embedded")
    }
}
