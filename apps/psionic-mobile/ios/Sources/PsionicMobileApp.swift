import SwiftUI
import UIKit
import UserNotifications

enum PsionicNotificationCategories {
    static let approvalInline = "PSIONIC_APPROVAL_INLINE"
    static let questionInline = "PSIONIC_QUESTION_INLINE"
    static let openOnly = "PSIONIC_OPEN_ONLY"

    static let actionAllowOnce = "ALLOW_ONCE"
    static let actionDeny = "DENY"
    static let actionInlineReply = "INLINE_REPLY"
    static let actionOpenInApp = "OPEN_IN_APP"

    static func registerCategories() {
        let allowAction = UNNotificationAction(
            identifier: actionAllowOnce,
            title: "Allow",
            options: [.authenticationRequired]
        )
        let denyAction = UNNotificationAction(
            identifier: actionDeny,
            title: "Deny",
            options: [.destructive, .authenticationRequired]
        )
        let inlineReplyAction = UNTextInputNotificationAction(
            identifier: actionInlineReply,
            title: "Reply",
            options: [.authenticationRequired],
            textInputButtonTitle: "Send",
            textInputPlaceholder: "Reply"
        )
        let openAction = UNNotificationAction(
            identifier: actionOpenInApp,
            title: "Open in Psionic Code",
            options: [.foreground]
        )

        let approvalCategory = UNNotificationCategory(
            identifier: approvalInline,
            actions: [allowAction, denyAction],
            intentIdentifiers: [],
            options: []
        )
        let questionCategory = UNNotificationCategory(
            identifier: questionInline,
            actions: [inlineReplyAction, allowAction, denyAction],
            intentIdentifiers: [],
            options: []
        )
        let openOnlyCategory = UNNotificationCategory(
            identifier: openOnly,
            actions: [openAction],
            intentIdentifiers: [],
            options: []
        )

        UNUserNotificationCenter.current().setNotificationCategories([
            approvalCategory,
            questionCategory,
            openOnlyCategory
        ])
    }
}

@MainActor
final class PsionicPushDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    private lazy var backgroundServerLink = ServerLinkManager()
    var onDeepLinkUrl: ((URL) -> Void)?

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        PureGpuMobilePerfBench.didFinishLaunchingNs = psionicMobileMonotonicRawNs()
        if PureGpuMobilePerfBench.isEnabled() {
            return true
        }
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        PsionicNotificationCategories.registerCategories()
        #if targetEnvironment(simulator)
        configureSimulatorPushEnvHooksIfPresent()
        #endif
        Self.requestRemotePushRegistrationIfOptedIn()
        return true
    }

    static func requestRemotePushRegistrationIfOptedIn() {
        guard let optInOrigin = KeychainHostVault.shared.getPushOptInRelayOrigin()?
            .trimmingCharacters(in: .whitespacesAndNewlines),
              !optInOrigin.isEmpty
        else {
            return
        }
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { granted, _ in
            guard granted else { return }
            DispatchQueue.main.async {
                UIApplication.shared.registerForRemoteNotifications()
            }
        }
    }

    func application(
        _ application: UIApplication,
        didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data
    ) {
        let hexToken = deviceToken.map { String(format: "%02x", $0) }.joined()
        #if DEBUG
        let apnsEnv = "sandbox"
        #else
        let apnsEnv = "production"
        #endif
        KeychainHostVault.shared.setCachedPushDeviceToken(tokenHex: hexToken, env: apnsEnv)
        Task { @MainActor in
            await self.backgroundServerLink.rotatePushDeviceTokenIfOptedIn(
                apnsDeviceTokenHex: hexToken,
                apnsEnv: apnsEnv
            )
        }
    }

    func application(
        _ application: UIApplication,
        didReceiveRemoteNotification userInfo: [AnyHashable: Any],
        fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void
    ) {
        let handled = Self.handleSilentClearNotification(
            userInfo: userInfo,
            vault: KeychainHostVault.shared
        )
        completionHandler(handled ? .newData : .noData)
    }

    nonisolated static func handleSilentClearNotification(
        userInfo: [AnyHashable: Any],
        vault: KeychainHostVault
    ) -> Bool {
        guard let fields = PushE2eeCrypto.extractEnvelopeFields(from: userInfo) else {
            return false
        }
        let keyPair = vault.getOrCreatePushKeyPair()
        guard let payload = try? PushE2eeCrypto.decryptPayloadV2(
            privateKeyPkcs8Base64Url: keyPair.privateKeyPkcs8Base64Url,
            epkBase64Url: fields.epk,
            ivBase64Url: fields.iv,
            boxBase64Url: fields.box
        ),
            payload.kind == "clear" || fields.silent
        else {
            return false
        }

        let targetCollapse = (payload.collapseId ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let targetSession = payload.sessionId
        let targetApproval = payload.approvalId ?? ""
        let center = UNUserNotificationCenter.current()
        center.getDeliveredNotifications { delivered in
            var idsToRemove: [String] = []
            for note in delivered {
                if !targetCollapse.isEmpty && note.request.identifier == targetCollapse {
                    idsToRemove.append(note.request.identifier)
                    continue
                }
                if let ctx = note.request.content.userInfo["psionicActionContext"] as? [String: Any] {
                    let cCollapse = (ctx["collapseId"] as? String) ?? ""
                    let cSession = (ctx["sessionId"] as? String) ?? ""
                    let cApproval = (ctx["approvalId"] as? String) ?? ""
                    if (!targetCollapse.isEmpty && cCollapse == targetCollapse)
                        || (!targetApproval.isEmpty && cSession == targetSession && cApproval == targetApproval)
                    {
                        idsToRemove.append(note.request.identifier)
                    }
                }
            }
            if !idsToRemove.isEmpty {
                center.removeDeliveredNotifications(withIdentifiers: idsToRemove)
            }
        }
        return true
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        completionHandler([.banner, .list, .sound])
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        let userInfo = response.notification.request.content.userInfo
        let actionId = response.actionIdentifier
        let inlineText = (response as? UNTextInputNotificationResponse)?.userText

        Task { @MainActor in
            defer { completionHandler() }
            await self.dispatchNotificationAction(
                actionIdentifier: actionId,
                userInfo: userInfo,
                inlineText: inlineText
            )
        }
    }

    func dispatchNotificationAction(
        actionIdentifier: String,
        userInfo: [AnyHashable: Any],
        inlineText: String?
    ) async {
        let ctx = self.resolveActionContext(userInfo: userInfo)
        guard let hostId = ctx["hostId"] as? String, !hostId.isEmpty,
              let sessionId = ctx["sessionId"] as? String, !sessionId.isEmpty
        else {
            return
        }
        let approvalId = (ctx["approvalId"] as? String) ?? ""
        let truncated = (ctx["truncated"] as? Bool) ?? true

        switch actionIdentifier {
        case PsionicNotificationCategories.actionAllowOnce:
            guard pmc_bridge_can_inline_approve(truncated, !approvalId.isEmpty) else {
                return
            }
            _ = try? await backgroundServerLink.settlePushApproval(
                hostId: hostId,
                sessionId: sessionId,
                approvalId: approvalId,
                decision: "allow",
                inlineReplyText: nil
            )

        case PsionicNotificationCategories.actionDeny:
            guard !approvalId.isEmpty else { return }
            _ = try? await backgroundServerLink.settlePushApproval(
                hostId: hostId,
                sessionId: sessionId,
                approvalId: approvalId,
                decision: "deny",
                inlineReplyText: nil
            )

        case PsionicNotificationCategories.actionInlineReply:
            guard pmc_bridge_can_inline_approve(truncated, !approvalId.isEmpty) else {
                return
            }
            _ = try? await backgroundServerLink.settlePushApproval(
                hostId: hostId,
                sessionId: sessionId,
                approvalId: approvalId,
                decision: "allow",
                inlineReplyText: inlineText
            )

        default:
            var comps = URLComponents()
            comps.scheme = "psioniccode"
            comps.host = "session"
            comps.queryItems = [
                URLQueryItem(name: "hostId", value: hostId),
                URLQueryItem(name: "sessionId", value: sessionId)
            ]
            if let url = comps.url {
                onDeepLinkUrl?(url)
            }
        }
    }

    private func resolveActionContext(userInfo: [AnyHashable: Any]) -> [String: Any] {
        if let ctx = userInfo["psionicActionContext"] as? [String: Any] {
            return ctx
        }
        guard let fields = PushE2eeCrypto.extractEnvelopeFields(from: userInfo) else {
            return [:]
        }
        let keyPair = KeychainHostVault.shared.getOrCreatePushKeyPair()
        guard let payload = try? PushE2eeCrypto.decryptPayloadV2(
            privateKeyPkcs8Base64Url: keyPair.privateKeyPkcs8Base64Url,
            epkBase64Url: fields.epk,
            ivBase64Url: fields.iv,
            boxBase64Url: fields.box
        ) else {
            return [:]
        }
        return [
            "hostId": payload.hostId,
            "sessionId": payload.sessionId,
            "approvalId": payload.approvalId ?? "",
            "collapseId": payload.collapseId ?? "",
            "truncated": payload.truncated
        ]
    }

    #if targetEnvironment(simulator)
    private func configureSimulatorPushEnvHooksIfPresent() {
        let env = ProcessInfo.processInfo.environment
        if let pub = env["PSIONIC_SIM_PUSH_PUB_KEY"],
           let priv = env["PSIONIC_SIM_PUSH_PRIV_KEY"],
           !pub.isEmpty,
           !priv.isEmpty
        {
            KeychainHostVault.shared.setExplicitPushKeyPair(
                PushKeyPairRecord(publicKeySpkiBase64Url: pub, privateKeyPkcs8Base64Url: priv)
            )
        }
        if let rawShareJson = env["PSIONIC_SIM_STAGE_PENDING_SHARE_JSON"],
           !rawShareJson.isEmpty,
           let data = rawShareJson.data(using: .utf8),
           let record = try? JSONDecoder().decode(PendingShareRecord.self, from: data)
        {
            _ = try? PendingShareQueueStore.stagePendingShare(record)
        }
    }
    #endif
}

@main
struct PsionicMobileApp: App {
    @UIApplicationDelegateAdaptor(PsionicPushDelegate.self) private var pushDelegate
    @State private var incomingUrl: URL?

    var body: some Scene {
        WindowGroup {
            MobileWebRootView(incomingUrl: $incomingUrl)
                .ignoresSafeArea()
                .background(Color.black)
                .preferredColorScheme(.dark)
                .onAppear {
                    pushDelegate.onDeepLinkUrl = { url in
                        incomingUrl = url
                    }
                }
                .onOpenURL { url in
                    incomingUrl = url
                }
        }
    }
}

struct MobileWebRootView: UIViewControllerRepresentable {
    @Binding var incomingUrl: URL?

    func makeUIViewController(context: Context) -> PsionicRootContainerViewController {
        PsionicRootContainerViewController()
    }

    func updateUIViewController(_ uiViewController: PsionicRootContainerViewController, context: Context) {
        if let url = incomingUrl {
            DispatchQueue.main.async {
                incomingUrl = nil
                uiViewController.handleIncomingURL(url)
            }
        }
    }
}

extension Notification.Name {
    static let psionicSwitchToRootPureGpuPair = Notification.Name("com.openagents.psionic.switchToRootPureGpuPair")
}

/// Hosts zero-WebKit Pure-GPU root screens (`PureGpuPairViewController` when unpaired,
/// `PureGpuZeratulViewController` when paired — `0 MB` `WebContent` RAM across both),
/// lazily instantiating `MobileWebViewController` only for deep links or explicit
/// "Open classic web" fallback from the Zeratul menu.
@MainActor
final class PsionicRootContainerViewController: UIViewController {
    private var pairVC: PureGpuPairViewController?
    private var zeratulVC: PureGpuZeratulViewController?
    private var webVC: MobileWebViewController?
    private var pendingUrl: URL?

    var hasWebViewMounted: Bool { webVC != nil }
    var hasPairViewMounted: Bool { pairVC != nil }

    deinit {
        NotificationCenter.default.removeObserver(self)
    }

    override var preferredStatusBarStyle: UIStatusBarStyle {
        .lightContent
    }

    override func viewDidLoad() {
        let tRootStartNs = psionicMobileMonotonicRawNs()
        defer {
            PureGpuMobilePerfBench.recordRootViewDidLoad(
                startNs: tRootStartNs,
                endNs: psionicMobileMonotonicRawNs()
            )
        }
        super.viewDidLoad()
        view.backgroundColor = .black

        let env = ProcessInfo.processInfo.environment
        if env["PSIONIC_CLEAR_KEYCHAIN_ON_BOOT"] == "1" {
            KeychainHostVault.shared.clearAll()
        }

        let forcePureGpuPair = env["PSIONIC_PURE_GPU_PAIR"] == "1"
        let pendingVoiceRoute = pendingUrl.map { PsionicVoiceQuickEntry.parseVoiceURL($0) }
        let isVoiceQuickLaunch = pendingVoiceRoute?.isVoice == true
        let hasDeepLink = (!isVoiceQuickLaunch && pendingUrl != nil)
            || !(env["PSIONIC_INITIAL_PAIR_URI"] ?? "").isEmpty
            || !(env["PSIONIC_INITIAL_SESSION_URI"] ?? "").isEmpty

        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleSwitchToRootPureGpuPair),
            name: .psionicSwitchToRootPureGpuPair,
            object: nil
        )
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleStartVoiceAutostartNotification(_:)),
            name: .psionicStartVoiceAutostart,
            object: nil
        )

        #if DEBUG
        if env["PSIONIC_FORCE_ZERATUL_PREVIEW"] == "1" {
            showPureGpuZeratul(animated: false)
            return
        }
        if let pureGpuPairUri = env["PSIONIC_PURE_GPU_ZERATUL_PAIR_URI"]?
            .trimmingCharacters(in: .whitespacesAndNewlines),
           !pureGpuPairUri.isEmpty
        {
            Task { @MainActor in
                _ = try? await ServerLinkManager().redeemPair(rawInput: pureGpuPairUri, deviceName: "Psionic Sim")
                self.showPureGpuZeratul(animated: false)
            }
            return
        }
        #endif

        if isVoiceQuickLaunch, let voiceRoute = pendingVoiceRoute {
            pendingUrl = nil
            showPureGpuZeratul(animated: false)
            if voiceRoute.autostart {
                zeratulVC?.triggerVoiceAutostart(callMode: voiceRoute.callMode)
            }
            return
        }

        if forcePureGpuPair {
            showPureGpuPair()
        } else if hasDeepLink {
            showWebWorkbench(animated: false)
        } else {
            // Standalone iOS Zeratul boots immediately with zero pairing required;
            // pairing a Mac (PureGpuPairViewController) is an optional 1-tap upgrade.
            showPureGpuZeratul(animated: false)
        }
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        PureGpuMobilePerfBench.notifyRootDidAppear(rootVC: self, zeratulVC: zeratulVC)
    }

    @objc private func handleSwitchToRootPureGpuPair() {
        guard pairVC == nil else { return }
        if let presented = presentedViewController {
            presented.dismiss(animated: false)
        }
        showPureGpuPair(replacingCurrent: true)
    }

    @objc private func handleStartVoiceAutostartNotification(_ note: Notification) {
        let callMode = (note.userInfo?["callMode"] as? Bool) ?? false
        if zeratulVC == nil {
            showPureGpuZeratul(animated: true)
        }
        zeratulVC?.triggerVoiceAutostart(callMode: callMode)
    }

    func handleIncomingURL(_ url: URL) {
        let voiceRoute = PsionicVoiceQuickEntry.parseVoiceURL(url)
        if voiceRoute.isVoice {
            if zeratulVC == nil {
                showPureGpuZeratul(animated: true)
            }
            if voiceRoute.autostart {
                zeratulVC?.triggerVoiceAutostart(callMode: voiceRoute.callMode)
            }
            return
        }
        if let webVC {
            webVC.handleIncomingURL(url)
        } else {
            pendingUrl = url
            showWebWorkbench(animated: false)
        }
    }

    private func showPureGpuPair(replacingCurrent: Bool = false) {
        let oldWeb = webVC
        let oldZeratul = zeratulVC
        if replacingCurrent {
            webVC = nil
            zeratulVC = nil
        }
        let vc = PureGpuPairViewController(isModal: false)
        vc.onPairCompleted = { [weak self] _ in
            self?.showPureGpuZeratul(animated: true)
        }
        addChild(vc)
        vc.view.translatesAutoresizingMaskIntoConstraints = false
        vc.view.alpha = (replacingCurrent && (oldWeb != nil || oldZeratul != nil)) ? 0.0 : 1.0
        view.addSubview(vc.view)
        NSLayoutConstraint.activate([
            vc.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            vc.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            vc.view.topAnchor.constraint(equalTo: view.topAnchor),
            vc.view.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        ])
        vc.didMove(toParent: self)
        pairVC = vc

        if replacingCurrent && (oldWeb != nil || oldZeratul != nil) {
            UIView.animate(withDuration: 0.24, delay: 0, options: [.curveEaseOut]) {
                vc.view.alpha = 1.0
            } completion: { _ in
                oldWeb?.willMove(toParent: nil)
                oldWeb?.view.removeFromSuperview()
                oldWeb?.removeFromParent()
                oldZeratul?.willMove(toParent: nil)
                oldZeratul?.view.removeFromSuperview()
                oldZeratul?.removeFromParent()
            }
        }
    }

    private func showPureGpuZeratul(animated: Bool) {
        guard zeratulVC == nil else { return }
        let oldPair = pairVC
        let oldWeb = webVC
        pairVC = nil
        webVC = nil

        let vc = PureGpuZeratulViewController()
        vc.onRequirePairRoot = { [weak self] in
            self?.showPureGpuPair(replacingCurrent: true)
        }
        vc.onOpenClassicWeb = { [weak self] in
            self?.showWebWorkbench(animated: true)
        }
        addChild(vc)
        vc.view.translatesAutoresizingMaskIntoConstraints = false
        vc.view.alpha = animated ? 0.0 : 1.0
        view.addSubview(vc.view)
        NSLayoutConstraint.activate([
            vc.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            vc.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            vc.view.topAnchor.constraint(equalTo: view.topAnchor),
            vc.view.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        ])
        vc.didMove(toParent: self)
        zeratulVC = vc

        if animated && (oldPair != nil || oldWeb != nil) {
            UIView.animate(withDuration: 0.26, delay: 0, options: [.curveEaseOut]) {
                vc.view.alpha = 1.0
            } completion: { _ in
                oldPair?.willMove(toParent: nil)
                oldPair?.view.removeFromSuperview()
                oldPair?.removeFromParent()
                oldWeb?.willMove(toParent: nil)
                oldWeb?.view.removeFromSuperview()
                oldWeb?.removeFromParent()
            }
        } else {
            oldPair?.willMove(toParent: nil)
            oldPair?.view.removeFromSuperview()
            oldPair?.removeFromParent()
            oldWeb?.willMove(toParent: nil)
            oldWeb?.view.removeFromSuperview()
            oldWeb?.removeFromParent()
        }
    }

    private func showWebWorkbench(animated: Bool) {
        guard webVC == nil else { return }
        let vc = MobileWebViewController()
        addChild(vc)
        vc.view.translatesAutoresizingMaskIntoConstraints = false
        vc.view.alpha = animated ? 0.0 : 1.0
        view.addSubview(vc.view)
        NSLayoutConstraint.activate([
            vc.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            vc.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            vc.view.topAnchor.constraint(equalTo: view.topAnchor),
            vc.view.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        ])
        vc.didMove(toParent: self)
        webVC = vc

        if let url = pendingUrl {
            pendingUrl = nil
            vc.handleIncomingURL(url)
        }

        let oldPair = pairVC
        let oldZeratul = zeratulVC
        pairVC = nil
        zeratulVC = nil

        if animated && (oldPair != nil || oldZeratul != nil) {
            UIView.animate(withDuration: 0.28, delay: 0, options: [.curveEaseOut]) {
                vc.view.alpha = 1.0
            } completion: { _ in
                oldPair?.willMove(toParent: nil)
                oldPair?.view.removeFromSuperview()
                oldPair?.removeFromParent()
                oldZeratul?.willMove(toParent: nil)
                oldZeratul?.view.removeFromSuperview()
                oldZeratul?.removeFromParent()
            }
        } else {
            oldPair?.willMove(toParent: nil)
            oldPair?.view.removeFromSuperview()
            oldPair?.removeFromParent()
            oldZeratul?.willMove(toParent: nil)
            oldZeratul?.view.removeFromSuperview()
            oldZeratul?.removeFromParent()
        }
    }
}
