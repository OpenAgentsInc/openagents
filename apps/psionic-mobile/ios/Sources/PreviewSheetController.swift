import UIKit
import WebKit

/// Isolated ephemeral localhost dev-server preview sheet (`#15049`).
///
/// Uses `WKWebsiteDataStore.nonPersistent()` and an empty `WKUserContentController()`
/// (`0` native bridge message handlers) so:
/// 1. Top-level navigation to `<host>/_preview/<port>/` treats the paired host as first-party,
///    preserving `HttpOnly; SameSite=Strict; Path=/_preview/<port>` cookies under iOS 18 WebKit ITP.
/// 2. Untrusted dev-server JavaScript has zero access to `psionicMobile`, Keychain `pss1.*` tokens,
///    or persistent cookies/storage, and all ephemeral data is destroyed on sheet dismissal.
@MainActor
final class PreviewSheetController: UIViewController, WKNavigationDelegate {
    private let initialUrl: URL
    private let sheetTitle: String
    private var previewWebView: WKWebView?
    private var dataStore: WKWebsiteDataStore?
    var onClosed: (() -> Void)?

    init(initialUrl: URL, title: String) {
        self.initialUrl = initialUrl
        self.sheetTitle = title
        super.init(nibName: nil, bundle: nil)
        modalPresentationStyle = .pageSheet
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override var preferredStatusBarStyle: UIStatusBarStyle {
        .lightContent
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(red: 3.0 / 255.0, green: 3.0 / 255.0, blue: 3.0 / 255.0, alpha: 1.0)

        let header = UIView()
        header.translatesAutoresizingMaskIntoConstraints = false

        let titleLabel = UILabel()
        titleLabel.text = sheetTitle
        titleLabel.textColor = UIColor(red: 0.96, green: 0.96, blue: 0.97, alpha: 1.0)
        titleLabel.font = UIFont.systemFont(ofSize: 15, weight: .medium)
        titleLabel.lineBreakMode = .byTruncatingTail
        titleLabel.accessibilityIdentifier = "preview-sheet-title"
        titleLabel.translatesAutoresizingMaskIntoConstraints = false

        let reloadBtn = UIButton(type: .system)
        reloadBtn.setTitle("Reload", for: .normal)
        reloadBtn.setTitleColor(UIColor(white: 0.78, alpha: 1.0), for: .normal)
        reloadBtn.titleLabel?.font = UIFont.systemFont(ofSize: 13, weight: .medium)
        reloadBtn.accessibilityIdentifier = "preview-sheet-reload"
        reloadBtn.translatesAutoresizingMaskIntoConstraints = false
        reloadBtn.addTarget(self, action: #selector(reloadTapped), for: .touchUpInside)

        let closeBtn = UIButton(type: .system)
        closeBtn.setTitle("Close", for: .normal)
        closeBtn.setTitleColor(UIColor(white: 0.78, alpha: 1.0), for: .normal)
        closeBtn.titleLabel?.font = UIFont.systemFont(ofSize: 13, weight: .medium)
        closeBtn.accessibilityIdentifier = "preview-sheet-close"
        closeBtn.translatesAutoresizingMaskIntoConstraints = false
        closeBtn.addTarget(self, action: #selector(closeTapped), for: .touchUpInside)

        let divider = UIView()
        divider.backgroundColor = UIColor(white: 1.0, alpha: 0.08)
        divider.translatesAutoresizingMaskIntoConstraints = false

        let ephemeralStore = WKWebsiteDataStore.nonPersistent()
        self.dataStore = ephemeralStore

        let config = WKWebViewConfiguration()
        config.websiteDataStore = ephemeralStore
        config.userContentController = WKUserContentController()
        config.defaultWebpagePreferences.allowsContentJavaScript = true

        let wv = WKWebView(frame: .zero, configuration: config)
        wv.navigationDelegate = self
        wv.isOpaque = false
        wv.backgroundColor = .black
        wv.scrollView.backgroundColor = .black
        wv.accessibilityIdentifier = "preview-sheet-webview"
        wv.translatesAutoresizingMaskIntoConstraints = false
        self.previewWebView = wv

        header.addSubview(titleLabel)
        header.addSubview(reloadBtn)
        header.addSubview(closeBtn)
        view.addSubview(header)
        view.addSubview(divider)
        view.addSubview(wv)

        NSLayoutConstraint.activate([
            header.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            header.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 20),
            header.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -20),
            header.heightAnchor.constraint(equalToConstant: 48),

            titleLabel.centerYAnchor.constraint(equalTo: header.centerYAnchor),
            titleLabel.leadingAnchor.constraint(equalTo: header.leadingAnchor),
            titleLabel.trailingAnchor.constraint(lessThanOrEqualTo: reloadBtn.leadingAnchor, constant: -12),

            reloadBtn.centerYAnchor.constraint(equalTo: header.centerYAnchor),
            reloadBtn.trailingAnchor.constraint(equalTo: closeBtn.leadingAnchor, constant: -16),

            closeBtn.centerYAnchor.constraint(equalTo: header.centerYAnchor),
            closeBtn.trailingAnchor.constraint(equalTo: header.trailingAnchor),

            divider.topAnchor.constraint(equalTo: header.bottomAnchor),
            divider.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            divider.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            divider.heightAnchor.constraint(equalToConstant: 1),

            wv.topAnchor.constraint(equalTo: divider.bottomAnchor),
            wv.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            wv.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            wv.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        ])

        wv.load(URLRequest(url: initialUrl))
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        if isBeingDismissed || parent == nil {
            tearDownWebView()
            onClosed?()
        }
    }

    @objc private func reloadTapped() {
        guard let wv = previewWebView else { return }
        if let current = wv.url, current.absoluteString != "about:blank" {
            wv.reload()
        } else {
            wv.load(URLRequest(url: initialUrl))
        }
    }

    @objc private func closeTapped() {
        dismiss(animated: true)
    }

    func closeProgrammatically() {
        tearDownWebView()
        dismiss(animated: true)
    }

    private func tearDownWebView() {
        previewWebView?.stopLoading()
        previewWebView?.navigationDelegate = nil
        previewWebView?.removeFromSuperview()
        previewWebView = nil
        if let store = dataStore {
            let allTypes = WKWebsiteDataStore.allWebsiteDataTypes()
            store.removeData(ofTypes: allTypes, modifiedSince: .distantPast) {}
        }
        dataStore = nil
    }
}
