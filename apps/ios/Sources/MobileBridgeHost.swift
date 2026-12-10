// Firm reason: 6 (iOS WKWebView MobileBridge host implementing oa.mobile.bridge.v1: AppAuth-authorized Cloud REST & SSE proxy, native logout/GitHub/sheets, and haptics).
import AVFoundation
import Foundation
import UIKit
import WebKit

/// Weak script-message proxy so WKUserContentController never strongly retains MobileBridgeHost.
private final class WeakMobileScriptMessageHandler: NSObject, WKScriptMessageHandler {
    weak var target: WKScriptMessageHandler?
    init(target: WKScriptMessageHandler) {
        self.target = target
    }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(userContentController, didReceive: message)
    }
}

@MainActor
final class MobileBridgeHost: NSObject, WKScriptMessageHandler {
    static let handlerName = "oaMobile"
    static let bareHandlerName = "oaDesktop"

    private weak var webView: WKWebView?
    private let account: MobileAccountController
    private let shell: MobileShellState
    let sessionBridge: MobileCloudSessionBridge
    let sparkWallet = SparkBridgeHost()
    private var eventSeq: Int = 0
    private var activeSseTasks: [String: Task<Void, Never>] = [:]

    private let lightHaptic = UIImpactFeedbackGenerator(style: .light)
    private let mediumHaptic = UIImpactFeedbackGenerator(style: .medium)
    private let selectionHaptic = UISelectionFeedbackGenerator()
    private let voice = VoiceDictationController()
    private let sarahPsionic = SarahPsionicVoiceBridge()
    private var voiceRateMultiplier: Double = 1.0
    private var updateStatePayload: [String: Any]?
    private var updateCheckInFlight: Bool = false
    private var lastUpdateCheckAt: Date?

    init(
        account: MobileAccountController,
        shell: MobileShellState,
        sessionBridge: MobileCloudSessionBridge? = nil
    ) {
        self.account = account
        self.shell = shell
        self.sessionBridge = sessionBridge ?? MobileCloudSessionBridge(account: account)
        super.init()
        setupVoiceBridge()
        NotificationCenter.default.addObserver(
            forName: .oaPushTokenRotated,
            object: nil,
            queue: .main
        ) { [weak self] note in
            guard let token = note.object as? String, !token.isEmpty else { return }
            Task { @MainActor [weak self] in
                guard let self else { return }
                let deviceId = "ios-\(UIDevice.current.identifierForVendor?.uuidString ?? "device")"
                self.pushEvent(topic: "mobile.pushTokenRotated", payload: [
                    "deviceId": deviceId,
                    "pushToken": token,
                    "apsEnvironment": TurnNotifications.shared.apsEnvironment,
                    "bundleId": Bundle.main.bundleIdentifier ?? "com.openagents.app",
                ])
            }
        }
    }

    func attach(to webView: WKWebView) {
        self.webView = webView
        sessionBridge.onAppEvent = { [weak self] event in
            self?.pushAppEvent(event)
        }
        sessionBridge.onIdeEvent = { [weak self] event in
            self?.pushEvent(topic: "ide.event", payload: event)
        }
        Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 2_000_000_000)
            await self?.checkForIosUpdate(force: false)
        }
    }

    func syncAppAuthIfUnverified() {
        guard !sessionBridge.authVerified else { return }
        Task { @MainActor [weak self] in
            await self?.sessionBridge.verifyOrRefreshAuth()
        }
    }

    func notifyCreditsRefresh() {
        pushAppEvent(["kind": "creditsRefresh"])
    }

    // MARK: - Native iOS Voice & Bi-Directional Duplex Bridge (#14177)

    private func setupVoiceBridge() {
        voice.onStateChanged = { [weak self] in
            self?.pushVoiceState()
        }
        voice.onAudioLevel = { [weak self] lvl in
            self?.pushEvent(topic: "voice.level", payload: ["level": Double(lvl)])
        }
        voice.onOneWayPartial = { [weak self] text in
            self?.pushEvent(topic: "voice.partialTranscript", payload: ["text": text])
        }
        voice.onOneWayFinal = { [weak self] text in
            self?.pushEvent(topic: "voice.finalTranscript", payload: ["text": text])
        }
        sarahPsionic.onStateChanged = { [weak self] payload in
            self?.pushEvent(topic: "voice.stateChanged", payload: payload)
        }
        sarahPsionic.onLevel = { [weak self] inputLevel, outputLevel in
            self?.pushEvent(topic: "voice.level", payload: [
                "mode": "psionic_ios_native",
                "level": max(inputLevel, outputLevel),
                "inputLevel": inputLevel,
                "outputLevel": outputLevel,
            ])
        }
        sarahPsionic.onTurnResult = { [weak self] turn in
            self?.pushEvent(topic: "voice.sarahTurn", payload: turn)
        }
    }

    private func currentVoiceStateString() -> String {
        if let err = voice.errorMessage, !err.isEmpty {
            return "error"
        }
        if voice.isDuplexActive {
            switch voice.duplexState {
            case .off: return "off"
            case .listening: return "listening"
            case .thinking: return "thinking"
            case .speaking: return "speaking"
            }
        }
        if voice.isListening { return "dictating" }
        if voice.isSpeaking { return "speaking" }
        return "off"
    }

    private func buildVoiceStatePayload() -> [String: Any] {
        var payload: [String: Any] = [
            "state": currentVoiceStateString(),
            "duplexActive": voice.isDuplexActive,
            "supported": true,
            "settings": [
                "autoSpeak": voice.autoSpeakEnabled,
                "speechRate": voiceRateMultiplier,
                "vadSilenceCommitMs": Int(voice.vadSilenceCommitMs),
                "bargeInSensitivity": "normal"
            ]
        ]
        if let err = voice.errorMessage, !err.isEmpty {
            payload["error"] = err
        }
        return payload
    }

    private func pushVoiceState() {
        pushEvent(topic: "voice.stateChanged", payload: buildVoiceStatePayload())
    }

    func makeWeakHandler() -> WKScriptMessageHandler {
        WeakMobileScriptMessageHandler(target: self)
    }

    func cancelAllStreams() {
        for (_, task) in activeSseTasks {
            task.cancel()
        }
        activeSseTasks.removeAll()
        sessionBridge.cancelOnTeardown()
        voice.stopLiveVoice()
        voice.stop()
        sarahPsionic.stopSession()
    }

    func pushAppEvent(_ event: [String: Any]) {
        guard let webView,
              JSONSerialization.isValidJSONObject(event),
              let data = try? JSONSerialization.data(withJSONObject: event),
              let jsonStr = String(data: data, encoding: .utf8) else {
            return
        }
        let js = "window.__oaAppEvent && window.__oaAppEvent(\(jsonStr));"
        webView.evaluateJavaScript(js) { _, _ in }
    }

    private func sendAppAck(id: String, accepted: Bool) {
        guard let webView,
              let idData = try? JSONSerialization.data(withJSONObject: [id]),
              let idList = String(data: idData, encoding: .utf8) else {
            return
        }
        let js = "window.__oaAppAck && window.__oaAppAck(\(idList)[0], \(accepted ? "true" : "false"));"
        webView.evaluateJavaScript(js) { _, _ in }
    }

    private func sendAppRpcReply(id: String, payload: [String: Any]) {
        guard let webView,
              JSONSerialization.isValidJSONObject(payload),
              let idData = try? JSONSerialization.data(withJSONObject: [id]),
              let idList = String(data: idData, encoding: .utf8),
              let payloadData = try? JSONSerialization.data(withJSONObject: payload),
              let payloadStr = String(data: payloadData, encoding: .utf8) else {
            return
        }
        let js = "window.__oaAppRpc && window.__oaAppRpc(\(idList)[0], \(payloadStr));"
        webView.evaluateJavaScript(js) { _, _ in }
    }

    private static func keyWindow() -> UIWindow? {
        UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .flatMap { $0.windows }
            .first { $0.isKeyWindow }
    }

    private func presentShareSheet(text: String) {
        guard let window = webView?.window ?? Self.keyWindow(),
              var presenter = window.rootViewController else {
            return
        }
        while let presented = presenter.presentedViewController {
            presenter = presented
        }
        let sheet = UIActivityViewController(activityItems: [text], applicationActivities: nil)
        if let popover = sheet.popoverPresentationController {
            popover.sourceView = presenter.view
            popover.sourceRect = CGRect(
                x: presenter.view.bounds.midX,
                y: presenter.view.bounds.midY,
                width: 1,
                height: 1
            )
            popover.permittedArrowDirections = []
        }
        presenter.present(sheet, animated: true)
    }

    private func buildPushRegistrationPayload(requestPermission: Bool) async -> [String: Any] {
        let status = await TurnNotifications.shared.requestPushRegistration(requestPermission: requestPermission)
        let vendorId = UIDevice.current.identifierForVendor?.uuidString ?? "device"
        let appVersion = (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String) ?? "1.0.0"
        var out: [String: Any] = [
            "deviceId": "ios-\(vendorId)",
            "platform": "ios",
            "deviceName": UIDevice.current.name,
            "appVersion": appVersion,
            "bundleId": Bundle.main.bundleIdentifier ?? "com.openagents.app",
            "apsEnvironment": TurnNotifications.shared.apsEnvironment,
            "permissionStatus": status,
        ]
        if let token = TurnNotifications.shared.apnsDeviceTokenHex, !token.isEmpty {
            out["pushToken"] = token
        }
        return out
    }

    private func presentPairCodeScanner() async -> [String: Any] {
        let authStatus = AVCaptureDevice.authorizationStatus(for: .video)
        if authStatus == .denied || authStatus == .restricted {
            return ["ok": false, "cancelled": false, "error": "Camera permission denied."]
        }
        if authStatus == .notDetermined {
            let granted = await AVCaptureDevice.requestAccess(for: .video)
            if !granted {
                return ["ok": false, "cancelled": false, "error": "Camera permission denied."]
            }
        }
        guard let window = webView?.window ?? Self.keyWindow(),
              var presenter = window.rootViewController else {
            return ["ok": false, "cancelled": false, "error": "No active window."]
        }
        while let presented = presenter.presentedViewController {
            presenter = presented
        }
        return await withCheckedContinuation { continuation in
            let scanner = PairCodeCameraViewController { result in
                switch result {
                case .success(let value):
                    continuation.resume(returning: ["ok": true, "value": value, "cancelled": false])
                case .failure(.cancelled):
                    continuation.resume(returning: ["ok": false, "cancelled": true])
                case .failure(.unavailable(let message)):
                    continuation.resume(returning: ["ok": false, "cancelled": false, "error": message])
                }
            }
            presenter.present(scanner, animated: true)
        }
    }

    func pushEvent(topic: String, payload: [String: Any]) {
        eventSeq += 1
        let envelope: [String: Any] = [
            "v": 1,
            "events": [[
                "topic": topic,
                "seq": eventSeq,
                "payload": payload,
            ]],
        ]
        sendToWebView(envelope)
    }

    // MARK: - WKScriptMessageHandler

    nonisolated static func isTrustedScriptMessageOrigin(
        isMainFrame: Bool,
        securityProtocol: String,
        securityHost: String
    ) -> Bool {
        guard isMainFrame else { return false }
        return securityProtocol.lowercased() == "openagents"
            && securityHost.lowercased() == "app"
    }

    nonisolated func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage
    ) {
        let name = message.name
        guard name == Self.handlerName || name == Self.bareHandlerName else { return }
        let frameInfo = message.frameInfo
        let securityOrigin = frameInfo.securityOrigin
        guard Self.isTrustedScriptMessageOrigin(
            isMainFrame: frameInfo.isMainFrame,
            securityProtocol: securityOrigin.protocol,
            securityHost: securityOrigin.host
        ) else {
            return
        }
        // Copy raw dictionary across isolation boundary safely via JSON serialization.
        guard let body = message.body as? [String: Any],
              JSONSerialization.isValidJSONObject(body),
              let data = try? JSONSerialization.data(withJSONObject: body) else {
            return
        }
        Task { @MainActor [weak self] in
            guard let self,
                  let decoded = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
                return
            }
            if name == Self.bareHandlerName {
                self.handleIncomingBare(decoded)
            } else {
                self.handleIncoming(decoded)
            }
        }
    }

    private func handleIncomingBare(_ msg: [String: Any]) {
        guard let method = msg["method"] as? String else { return }
        switch method {
        case "getAuth":
            Task { @MainActor [weak self] in
                await self?.sessionBridge.verifyOrRefreshAuth()
            }
        case "authMagicStart":
            let id = (msg["id"] as? String) ?? ""
            let email = (msg["email"] as? String) ?? ""
            Task { @MainActor [weak self] in
                guard let self else { return }
                let res = await self.sessionBridge.startMagicAuth(email: email)
                self.sendAppRpcReply(id: id, payload: res)
            }
        case "authMagicVerify":
            let id = (msg["id"] as? String) ?? ""
            let email = (msg["email"] as? String) ?? ""
            let code = (msg["code"] as? String) ?? ""
            Task { @MainActor [weak self] in
                guard let self else { return }
                let res = await self.sessionBridge.verifyMagicAuth(email: email, code: code)
                self.sendAppRpcReply(id: id, payload: res)
            }
        case "authOAuth":
            let id = (msg["id"] as? String) ?? ""
            let provider = (msg["provider"] as? String) ?? "GoogleOAuth"
            let emailHint = msg["emailHint"] as? String
            let anchorWindow = webView?.window ?? Self.keyWindow()
            Task { @MainActor [weak self] in
                guard let self else { return }
                let res = await self.sessionBridge.startOAuth(
                    provider: provider,
                    emailHint: emailHint,
                    anchorWindow: anchorWindow
                )
                self.sendAppRpcReply(id: id, payload: res)
            }
        case "authSyncToken":
            let id = (msg["id"] as? String) ?? ""
            let forceRefresh = (msg["forceRefresh"] as? Bool) ?? false
            Task { @MainActor [weak self] in
                guard let self else { return }
                let res = await self.sessionBridge.getSyncToken(forceRefresh: forceRefresh)
                self.sendAppRpcReply(id: id, payload: res)
            }
        case "authLogout":
            let id = (msg["id"] as? String) ?? ""
            Task { @MainActor [weak self] in
                guard let self else { return }
                let res = await self.sessionBridge.logout()
                self.sendAppRpcReply(id: id, payload: res)
            }
        case "creditsStatus":
            let id = (msg["id"] as? String) ?? ""
            Task { @MainActor [weak self] in
                guard let self else { return }
                let res = await self.sessionBridge.getCreditsStatus()
                self.sendAppRpcReply(id: id, payload: res)
            }
        case "connectGitHub":
            let id = (msg["id"] as? String) ?? ""
            Task { @MainActor [weak self] in
                guard let self else { return }
                let res = await self.sessionBridge.connectGitHub()
                self.sendAppRpcReply(id: id, payload: res)
            }
        case "cloudApi":
            let id = (msg["id"] as? String) ?? ""
            let httpMethod = (msg["httpMethod"] as? String) ?? "GET"
            let path = (msg["path"] as? String) ?? ""
            let reqBody = msg["payload"]
            Task { @MainActor [weak self] in
                guard let self else { return }
                let res = await self.sessionBridge.cloudApiRequest(method: httpMethod, path: path, body: reqBody)
                self.sendAppRpcReply(id: id, payload: res)
            }
        case "setConversation":
            if let conversationId = msg["conversationId"] as? String {
                sessionBridge.setConversation(conversationId)
            }
        case "setModel":
            if let model = msg["model"] as? String {
                sessionBridge.setSelectedModel(model)
            }
        case "setGated":
            if let gated = msg["gated"] as? Bool {
                sessionBridge.setInteractiveApprovals(gated)
            }
        case "setPermissionMode":
            if let mode = msg["permissionMode"] as? String {
                sessionBridge.setPermissionMode(mode)
            }
            if let id = msg["id"] as? String, !id.isEmpty {
                sendAppRpcReply(id: id, payload: ["ok": true, "permissionMode": sessionBridge.permissionMode])
            }
        case "togglePlanMode":
            let nextMode = sessionBridge.togglePlanMode()
            selectionHaptic.selectionChanged()
            if let id = msg["id"] as? String, !id.isEmpty {
                sendAppRpcReply(id: id, payload: ["ok": true, "permissionMode": nextMode])
            }
        case "replyPermit":
            let id = (msg["id"] as? String) ?? ""
            let ticket = (msg["ticket"] as? NSNumber)?.intValue ?? 0
            let approved = (msg["approved"] as? Bool) ?? true
            let option = msg["option"] as? String
            let why = msg["why"] as? String
            let convId = msg["conversationId"] as? String
            Task { @MainActor [weak self] in
                guard let self else { return }
                let ok = await self.sessionBridge.replyPermit(
                    conversationId: convId,
                    ticket: ticket,
                    approved: approved,
                    option: option,
                    why: why
                )
                if !id.isEmpty {
                    self.sendAppRpcReply(id: id, payload: ["ok": ok])
                }
            }
        case "replyQuestion":
            let id = (msg["id"] as? String) ?? ""
            let ticket = (msg["ticket"] as? NSNumber)?.intValue ?? 0
            let selectedOption = msg["selectedOption"] as? String
            let freeText = msg["freeText"] as? String
            let convId = msg["conversationId"] as? String
            Task { @MainActor [weak self] in
                guard let self else { return }
                let ok = await self.sessionBridge.replyQuestion(
                    conversationId: convId,
                    ticket: ticket,
                    selectedOption: selectedOption,
                    freeText: freeText
                )
                if !id.isEmpty {
                    self.sendAppRpcReply(id: id, payload: ["ok": ok])
                }
            }
        case "setColorTheme":
            if let themeId = msg["colorTheme"] as? String {
                shell.setColorTheme(themeId)
                selectionHaptic.selectionChanged()
            }
            if let id = msg["id"] as? String, !id.isEmpty {
                sendAppRpcReply(id: id, payload: ["ok": true, "colorTheme": shell.activeColorTheme.id])
            }
        case "previewColorTheme":
            if let themeId = msg["colorTheme"] as? String {
                shell.previewColorTheme(themeId)
            }
        case "setEnvironment":
            let envId = (msg["environmentId"] as? String) ?? ""
            let target = (msg["executionTarget"] as? String) ?? "cloud"
            let hostId = (msg["desktopHostId"] as? String) ?? ""
            let desktopCwd = (msg["desktopCwd"] as? String) ?? ""
            sessionBridge.setEnvironment(
                environmentId: envId,
                executionTarget: target,
                desktopHostId: hostId,
                desktopCwd: desktopCwd
            )
            if let id = msg["id"] as? String, !id.isEmpty {
                sendAppRpcReply(id: id, payload: ["ok": true])
            }
        case "setLocalPairedHost":
            let origin = (msg["origin"] as? String) ?? ""
            let pairingToken = msg["pairingToken"] as? String
            let prevOrigin = sessionBridge.localPairedOrigin
            sessionBridge.setLocalPairedHost(origin: origin, pairingToken: pairingToken)
            let accepted = sessionBridge.isLocalDirectPaired
                && (sessionBridge.localPairedOrigin != prevOrigin
                    || origin.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix(sessionBridge.localPairedOrigin ?? "__none__"))
            if let id = msg["id"] as? String, !id.isEmpty {
                var reply: [String: Any] = [
                    "ok": accepted,
                    "isLocalDirectPaired": sessionBridge.isLocalDirectPaired,
                    "runtimeTrack": sessionBridge.runtimeTrack,
                ]
                if let paired = sessionBridge.localPairedOrigin {
                    reply["localPairedOrigin"] = paired
                } else {
                    reply["error"] = "Invalid local paired host origin."
                }
                sendAppRpcReply(id: id, payload: reply)
            }
        case "clearLocalPairedHost":
            sessionBridge.clearLocalPairedHost()
            if let id = msg["id"] as? String, !id.isEmpty {
                sendAppRpcReply(id: id, payload: [
                    "ok": true,
                    "isLocalDirectPaired": false,
                    "runtimeTrack": sessionBridge.runtimeTrack,
                ])
            }
        case "getLocalPairedHost":
            if let id = msg["id"] as? String, !id.isEmpty {
                var reply: [String: Any] = [
                    "ok": true,
                    "isLocalDirectPaired": sessionBridge.isLocalDirectPaired,
                    "runtimeTrack": sessionBridge.runtimeTrack,
                ]
                if let paired = sessionBridge.localPairedOrigin {
                    reply["localPairedOrigin"] = paired
                }
                sendAppRpcReply(id: id, payload: reply)
            }
        case "submit":
            let id = (msg["id"] as? String) ?? ""
            let text = (msg["text"] as? String) ?? ""
            let conversationId = msg["conversationId"] as? String
            let attachments = (msg["attachments"] as? [[String: Any]]) ?? []
            let accepted = sessionBridge.submitPrompt(
                text,
                attachments: attachments,
                clientConversationId: conversationId
            )
            if accepted {
                lightHaptic.impactOccurred()
            }
            sendAppAck(id: id, accepted: accepted)
        case "interrupt":
            if sessionBridge.authVerified {
                mediumHaptic.impactOccurred()
            }
            let conversationId = msg["conversationId"] as? String
            sessionBridge.interruptTurn(conversationId: conversationId)
        case "getUpdateState":
            if let payload = updateStatePayload {
                pushAppEvent(payload)
            } else {
                Task { @MainActor [weak self] in
                    await self?.checkForIosUpdate(force: false)
                }
            }
        case "checkForUpdate":
            Task { @MainActor [weak self] in
                await self?.checkForIosUpdate(force: true)
            }
        case "applyUpdate":
            applyIosUpdate()
        case "getCwd", "pickCwd", "setCwd", "drag":
            break
        default:
            break
        }
    }

    private func handleIncoming(_ msg: [String: Any]) {
        guard let id = msg["id"] as? String,
              let method = msg["method"] as? String else {
            return
        }
        let params = (msg["params"] as? [String: Any]) ?? [:]
        Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                let result = try await self.dispatch(method: method, params: params)
                self.sendResponse(id: id, ok: true, result: result, errorMessage: nil)
            } catch {
                self.sendResponse(id: id, ok: false, result: nil, errorMessage: error.localizedDescription)
            }
        }
    }

    private func sendResponse(id: String, ok: Bool, result: Any?, errorMessage: String?) {
        var envelope: [String: Any] = ["v": 1, "id": id, "ok": ok]
        if ok {
            envelope["result"] = result ?? [:]
        } else {
            envelope["error"] = ["message": errorMessage ?? "Bridge request failed"]
        }
        sendToWebView(envelope)
    }

    private func sendToWebView(_ envelope: [String: Any]) {
        guard let webView else { return }
        guard JSONSerialization.isValidJSONObject(envelope),
              let data = try? JSONSerialization.data(withJSONObject: envelope),
              let jsonStr = String(data: data, encoding: .utf8) else {
            return
        }
        let js = "window.__oaMobileRecv && window.__oaMobileRecv(\(jsonStr));"
        webView.evaluateJavaScript(js) { _, _ in }
    }

    // MARK: - RPC Dispatch

    private func dispatch(method: String, params: [String: Any]) async throws -> Any {
        if sparkWallet.canHandle(method: method) {
            return await sparkWallet.handle(method: method, params: params)
        }
        switch method {
        case "http.request":
            return try await handleHttpRequest(params)
        case "http.sseOpen":
            return try await handleSseOpen(params)
        case "http.sseClose":
            if let streamId = params["streamId"] as? String {
                activeSseTasks[streamId]?.cancel()
                activeSseTasks.removeValue(forKey: streamId)
            }
            return ["ok": true]
        case "account.getStatus":
            return [
                "loggedIn": account.isLoggedIn,
                "email": account.email,
                "accountId": account.accountID,
                "githubConnected": account.githubConnected,
                "githubLogin": account.githubLogin,
                "apiOrigin": CloudAPIBase.origin,
            ]
        case "account.logout":
            cancelAllStreams()
            await account.signOut()
            return ["ok": true]
        case "account.connectGitHub":
            await account.connectGitHub()
            return ["ok": true]
        case "account.openSheet":
            // Route all settings/environments/usage sheets directly into unified @effect/ui (#14182)
            // instead of presenting duplicate legacy native Swift sheets.
            let sheet = (params["sheet"] as? String) ?? "account"
            switch sheet {
            case "environments":
                pushEvent(topic: "mobile.openEnvironments", payload: [:])
            case "usage":
                pushEvent(topic: "mobile.openUsage", payload: [:])
            default:
                pushEvent(topic: "mobile.openSettings", payload: [:])
            }
            return ["ok": true]
        case "mobile.haptic":
            let style = (params["style"] as? String) ?? "light"
            switch style {
            case "medium":
                mediumHaptic.impactOccurred()
            case "selection":
                selectionHaptic.selectionChanged()
            default:
                lightHaptic.impactOccurred()
            }
            return ["ok": true]
        case "mobile.openExternal":
            if let raw = params["url"] as? String,
               let url = URL(string: raw),
               let scheme = url.scheme?.lowercased(),
               scheme == "https" || scheme == "http" {
                await UIApplication.shared.open(url)
            }
            return ["ok": true]
        case "mobile.shareText":
            let text = (params["text"] as? String) ?? ""
            guard !text.isEmpty else { return ["ok": false] }
            presentShareSheet(text: text)
            return ["ok": true]
        case "mobile.scanPairQr":
            return await presentPairCodeScanner()
        case "mobile.push.getTokens", "mobile.push.register":
            let requestPermission = method == "mobile.push.register"
                && ((params["requestPermission"] as? Bool) ?? true)
            return await buildPushRegistrationPayload(requestPermission: requestPermission)
        case "app.logError":
            let text = (params["message"] as? String) ?? "Unknown JS error"
            NSLog("[OpenAgents MobileWebUI] %@", text)
            return ["ok": true]
        case "voice.getState":
            if (params["mode"] as? String) == "psionic_sarah" {
                if (params["probe"] as? Bool) == false {
                    return sarahPsionic.statePayload()
                }
                return await sarahPsionic.probeHealth()
            }
            return buildVoiceStatePayload()
        case "voice.startDictation":
            voice.toggle(existingText: "") { _ in }
            return buildVoiceStatePayload()
        case "voice.stopDictation":
            voice.stop()
            return buildVoiceStatePayload()
        case "voice.startDuplex":
            if (params["mode"] as? String) == "psionic_sarah" {
                voice.stopLiveVoice()
                return await sarahPsionic.startSession(
                    voicePreset: params["voicePreset"] as? String,
                    preserveConversation: (params["preserveConversation"] as? Bool) ?? false
                )
            }
            if let rate = params["speechRate"] as? Double {
                voiceRateMultiplier = max(0.65, min(1.8, rate))
                voice.speechRate = Float(0.5 * voiceRateMultiplier)
            }
            if let vadMs = params["vadSilenceCommitMs"] as? Int {
                voice.vadSilenceCommitMs = Int64(max(400, min(3500, vadMs)))
            }
            voice.toggleLiveVoice(
                onPartial: { [weak self] text in
                    self?.pushEvent(topic: "voice.partialTranscript", payload: ["text": text])
                },
                onAutoSend: { [weak self] text in
                    self?.pushEvent(topic: "voice.autoSubmit", payload: ["text": text])
                    self?.pushVoiceState()
                },
                onBargeIn: { [weak self] in
                    self?.pushEvent(topic: "voice.bargeIn", payload: [:])
                    self?.pushVoiceState()
                }
            )
            return buildVoiceStatePayload()
        case "voice.stopDuplex":
            if (params["mode"] as? String) == "psionic_sarah" || sarahPsionic.isActive {
                sarahPsionic.stopSession()
                return sarahPsionic.statePayload()
            }
            voice.stopLiveVoice()
            return buildVoiceStatePayload()
        case "voice.speakText":
            if (params["mode"] as? String) == "psionic_sarah" {
                let text = (params["text"] as? String) ?? ""
                return await sarahPsionic.sendTextTurn(
                    text,
                    voicePreset: params["voicePreset"] as? String
                )
            }
            let text = (params["text"] as? String) ?? ""
            let rate = (params["rate"] as? Double) ?? voiceRateMultiplier
            voice.speakText(text, rateMultiplier: rate)
            return ["ok": true]
        case "voice.feedAssistantStream":
            let itemId = (params["itemId"] as? String) ?? ""
            let fullText = (params["fullText"] as? String) ?? ""
            let complete = (params["complete"] as? Bool) ?? false
            voice.feedAssistantStream(itemID: itemId, fullText: fullText, complete: complete)
            return ["ok": true]
        case "voice.stopSpeaking":
            if (params["mode"] as? String) == "psionic_sarah" || sarahPsionic.isActive {
                sarahPsionic.interrupt()
                return sarahPsionic.statePayload()
            }
            voice.stopSpeakingImmediate()
            pushVoiceState()
            return buildVoiceStatePayload()
        case "voice.saveSettings":
            if (params["mode"] as? String) == "psionic_sarah" {
                if let muted = params["muted"] as? Bool {
                    sarahPsionic.setMuted(muted)
                }
                if let preset = params["voicePreset"] as? String {
                    sarahPsionic.setVoicePreset(preset)
                }
                if let hostUrl = params["hostUrl"] as? String {
                    sarahPsionic.setHostURL(hostUrl)
                }
                if (params["reset"] as? Bool) == true {
                    await sarahPsionic.resetConversation()
                }
                return sarahPsionic.statePayload()
            }
            if let auto = params["autoSpeak"] as? Bool {
                voice.autoSpeakEnabled = auto
            }
            if let rate = params["speechRate"] as? Double {
                voiceRateMultiplier = max(0.65, min(1.8, rate))
                voice.speechRate = Float(0.5 * voiceRateMultiplier)
            }
            if let vadMs = params["vadSilenceCommitMs"] as? Int {
                voice.vadSilenceCommitMs = Int64(max(400, min(3500, vadMs)))
            }
            return buildVoiceStatePayload()
        case "session.setPermissionMode":
            if let mode = params["permissionMode"] as? String {
                sessionBridge.setPermissionMode(mode)
            }
            return ["ok": true, "permissionMode": sessionBridge.permissionMode]
        case "session.togglePlanMode":
            let nextMode = sessionBridge.togglePlanMode()
            selectionHaptic.selectionChanged()
            return ["ok": true, "permissionMode": nextMode]
        case "session.replyPermit":
            let ticket = (params["ticket"] as? NSNumber)?.intValue ?? 0
            let approved = (params["approved"] as? Bool) ?? true
            let option = params["option"] as? String
            let why = params["why"] as? String
            let convId = params["conversationId"] as? String
            let ok = await sessionBridge.replyPermit(
                conversationId: convId,
                ticket: ticket,
                approved: approved,
                option: option,
                why: why
            )
            return ["ok": ok]
        case "session.replyQuestion":
            let ticket = (params["ticket"] as? NSNumber)?.intValue ?? 0
            let selectedOption = params["selectedOption"] as? String
            let freeText = params["freeText"] as? String
            let convId = params["conversationId"] as? String
            let ok = await sessionBridge.replyQuestion(
                conversationId: convId,
                ticket: ticket,
                selectedOption: selectedOption,
                freeText: freeText
            )
            return ["ok": ok]
        default:
            throw NSError(
                domain: "OpenAgentsMobileBridge",
                code: 404,
                userInfo: [NSLocalizedDescriptionKey: "Unknown MobileBridge method: \(method)"]
            )
        }
    }

    // MARK: - Authenticated Cloud HTTP Proxy

    static func validatedApiURL(from rawPath: String) throws -> URL {
        let trimmed = rawPath.trimmingCharacters(in: .whitespacesAndNewlines)
        let hasControlLineBreak = trimmed.unicodeScalars.contains { $0 == "\r" || $0 == "\n" }
        guard trimmed.hasPrefix("/api/"), !trimmed.hasPrefix("//"), !hasControlLineBreak else {
            throw NSError(
                domain: "OpenAgentsMobileBridge",
                code: 400,
                userInfo: [NSLocalizedDescriptionKey: "Only relative /api/ paths are allowed"]
            )
        }
        guard let url = URL(string: CloudAPIBase.origin + trimmed) else {
            throw NSError(
                domain: "OpenAgentsMobileBridge",
                code: 400,
                userInfo: [NSLocalizedDescriptionKey: "Invalid API URL: \(trimmed)"]
            )
        }
        return url
    }

    private func buildAuthorizedRequest(
        method: String,
        path: String,
        headers: [String: String],
        body: String?,
        timeout: TimeInterval
    ) async throws -> URLRequest {
        let url = try Self.validatedApiURL(from: path)
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: timeout)
        req.httpMethod = method
        for (k, v) in headers {
            let lower = k.lowercased()
            // Never allow WebView JS to spoof Host/Cookie/Authorization headers.
            if lower == "authorization" || lower == "cookie" || lower == "host" || lower == "origin" {
                continue
            }
            req.setValue(v, forHTTPHeaderField: k)
        }
        if let body, method != "GET" && method != "HEAD" {
            req.httpBody = Data(body.utf8)
        }
        if account.auth.loggedIn {
            req = try await account.auth.authorize(req)
        }
        return req
    }

    #if DEBUG
    private func debugDemoResponseIfApplicable(method: String, path: String) -> [String: Any]? {
        guard UserDefaults.standard.bool(forKey: "OADemoPreview"), !account.auth.loggedIn else {
            return nil
        }
        let cleanPath = path.split(separator: "?").first.map(String.init) ?? path
        if method == "GET" && cleanPath == "/api/auth/me" {
            let obj: [String: Any] = [
                "authenticated": true,
                "signedIn": true,
                "isAdmin": false,
                "mode": "required",
                "workosEnabled": true,
                "principal": [
                    "accountId": account.accountID.isEmpty ? "acct_demo_preview" : account.accountID,
                    "kind": "person",
                    "authMethod": "bearer",
                    "label": account.email.isEmpty ? "demo@openagents.com" : account.email,
                    "email": account.email.isEmpty ? "demo@openagents.com" : account.email,
                    "workosUserId": "user_demo_preview",
                ],
                "github": [
                    "connected": account.githubConnected,
                    "needsReauth": false,
                    "scopes": ["repo"],
                    "login": account.githubLogin,
                ],
            ]
            if let data = try? JSONSerialization.data(withJSONObject: obj),
               let body = String(data: data, encoding: .utf8) {
                return ["status": 200, "headers": ["content-type": "application/json"], "body": body]
            }
        }
        if method == "GET" && cleanPath == "/api/v1/conversations" {
            return [
                "status": 200,
                "headers": ["content-type": "application/json"],
                "body": "{\"conversations\":[]}",
            ]
        }
        if method == "GET" && (cleanPath == "/api/projects" || cleanPath == "/api/teams" || cleanPath == "/api/environments") {
            let key = cleanPath == "/api/projects" ? "projects" : cleanPath == "/api/teams" ? "teams" : "environments"
            return [
                "status": 200,
                "headers": ["content-type": "application/json"],
                "body": "{\"\(key)\":[],\"pendingInvitations\":[],\"cachedRepos\":[\"OpenAgentsInc/openagents\",\"OpenAgentsInc/openagents.com\"]}",
            ]
        }
        return nil
    }
    #endif

    private func handleHttpRequest(_ params: [String: Any]) async throws -> [String: Any] {
        let method = ((params["method"] as? String) ?? "GET").uppercased()
        guard let path = params["path"] as? String else {
            throw NSError(
                domain: "OpenAgentsMobileBridge",
                code: 400,
                userInfo: [NSLocalizedDescriptionKey: "Missing path"]
            )
        }
        #if DEBUG
        if let mock = debugDemoResponseIfApplicable(method: method, path: path) {
            return mock
        }
        #endif
        let headers = (params["headers"] as? [String: String]) ?? [:]
        let body = params["body"] as? String

        let authedReq = try await buildAuthorizedRequest(
            method: method,
            path: path,
            headers: headers,
            body: body,
            timeout: 60
        )
        let (data, response) = try await URLSession.shared.data(for: authedReq)
        let http = response as? HTTPURLResponse
        let status = http?.statusCode ?? 502
        var respHeaders: [String: String] = [:]
        if let allHeaders = http?.allHeaderFields {
            for (k, v) in allHeaders {
                respHeaders[String(describing: k).lowercased()] = String(describing: v)
            }
        }

        if let utf8 = String(data: data, encoding: .utf8) {
            return [
                "status": status,
                "headers": respHeaders,
                "body": utf8,
            ]
        }
        return [
            "status": status,
            "headers": respHeaders,
            "bodyBase64": data.base64EncodedString(),
        ]
    }

    private func handleSseOpen(_ params: [String: Any]) async throws -> [String: Any] {
        guard let streamId = params["streamId"] as? String, !streamId.isEmpty,
              let path = params["path"] as? String else {
            throw NSError(
                domain: "OpenAgentsMobileBridge",
                code: 400,
                userInfo: [NSLocalizedDescriptionKey: "Missing streamId or path"]
            )
        }
        #if DEBUG
        if UserDefaults.standard.bool(forKey: "OADemoPreview"), !account.auth.loggedIn {
            let sid = path.replacingOccurrences(of: "/api/sessions/", with: "").replacingOccurrences(of: "/stream", with: "")
            let snap = "{\"sessionId\":\"\(sid)\",\"seq\":1,\"status\":\"ready\",\"activeTurn\":0,\"title\":\"\",\"cwd\":\"/workspace\",\"model\":\"google/gemini-4-neon\",\"messages\":[],\"pendingPermit\":null,\"todos\":[],\"stats\":null,\"lastError\":null,\"workerPid\":null}"
            Task { @MainActor [weak self] in
                self?.pushEvent(topic: "http.sseChunk", payload: ["streamId": streamId, "chunk": "data: \(snap)\n\n"])
            }
            return ["status": 200]
        }
        #endif

        let headers = (params["headers"] as? [String: String]) ?? [:]
        let authedReq = try await buildAuthorizedRequest(
            method: "GET",
            path: path,
            headers: headers,
            body: nil,
            timeout: 300
        )

        activeSseTasks[streamId]?.cancel()

        let (bytes, response) = try await URLSession.shared.bytes(for: authedReq)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 200
        guard (200..<300).contains(status) else {
            return ["status": status]
        }

        let task = Task { @MainActor [weak self] in
            defer {
                self?.activeSseTasks.removeValue(forKey: streamId)
            }
            do {
                var chunkBuf = Data()
                var lastFlush = Date()
                for try await byte in bytes {
                    if Task.isCancelled { break }
                    chunkBuf.append(byte)
                    let isNewline = byte == 0x0A
                    let overdue = Date().timeIntervalSince(lastFlush) >= 0.05
                    if (isNewline && chunkBuf.count >= 1) || chunkBuf.count >= 4096 || overdue {
                        if let text = String(data: chunkBuf, encoding: .utf8), !text.isEmpty {
                            self?.pushEvent(topic: "http.sseChunk", payload: ["streamId": streamId, "chunk": text])
                            chunkBuf.removeAll(keepingCapacity: true)
                            lastFlush = Date()
                        }
                    }
                }
                if !chunkBuf.isEmpty, let tail = String(data: chunkBuf, encoding: .utf8), !tail.isEmpty {
                    self?.pushEvent(topic: "http.sseChunk", payload: ["streamId": streamId, "chunk": tail])
                }
                if !Task.isCancelled {
                    self?.pushEvent(topic: "http.sseEnd", payload: ["streamId": streamId])
                }
            } catch {
                if !Task.isCancelled {
                    self?.pushEvent(topic: "http.sseError", payload: [
                        "streamId": streamId,
                        "message": error.localizedDescription,
                    ])
                }
            }
        }
        activeSseTasks[streamId] = task
        return ["status": status]
    }

    // MARK: - Unified Auto-Updater (#14189)

    private static func iosBuildMetadata() -> (channel: String, version: String, build: Int, commit: String) {
        let info = Bundle.main.infoDictionary ?? [:]
        #if DEBUG
        let defaultChannel = "dev"
        #else
        let defaultChannel = "production"
        #endif
        let rawChannel = (info["OAChannel"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? defaultChannel
        let channel = rawChannel == "production" ? "production" : "dev"
        let version = (info["CFBundleShortVersionString"] as? String) ?? "1.0.0"
        let build = Int((info["CFBundleVersion"] as? String) ?? "1") ?? 1
        let commit = ((info["OACommit"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return (channel, version, max(1, build), commit)
    }

    private static func parseIosSemVer(_ raw: String) -> (Int, Int, Int, String)? {
        var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !s.isEmpty else { return nil }
        if s.hasPrefix("v") || s.hasPrefix("V") { s.removeFirst() }
        if let plus = s.firstIndex(of: "+") { s = String(s[..<plus]) }
        let partsDash = s.split(separator: "-", maxSplits: 1, omittingEmptySubsequences: false)
        let core = String(partsDash[0])
        let pre = partsDash.count > 1 ? String(partsDash[1]) : ""
        let segs = core.split(separator: ".", omittingEmptySubsequences: false)
        guard segs.count == 2 || segs.count == 3,
              let maj = Int(segs[0]), maj >= 0,
              let min = Int(segs[1]), min >= 0 else { return nil }
        let pat: Int
        if segs.count == 3 {
            guard let p = Int(segs[2]), p >= 0 else { return nil }
            pat = p
        } else {
            pat = 0
        }
        return (maj, min, pat, pre)
    }

    private static func isIosUpdateAvailable(
        channel: String,
        curVersion: String,
        curBuild: Int,
        curCommit: String,
        remVersion: String,
        remBuild: Int,
        remCommit: String
    ) -> Bool {
        if channel == "dev" {
            let cur = curCommit.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            let rem = remCommit.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            guard cur.count >= 7, rem.count >= 7 else { return false }
            let n = min(cur.count, rem.count)
            return cur.prefix(n) != rem.prefix(n)
        }
        guard let a = parseIosSemVer(curVersion), let b = parseIosSemVer(remVersion) else { return false }
        if (a.0, a.1, a.2) != (b.0, b.1, b.2) {
            return (b.0, b.1, b.2) > (a.0, a.1, a.2)
        }
        if a.3 != b.3 {
            if a.3.isEmpty { return false }
            if b.3.isEmpty { return true }
            return b.3 > a.3
        }
        return curBuild > 0 && remBuild > curBuild
    }

    private func checkForIosUpdate(force: Bool) async {
        guard !updateCheckInFlight else { return }
        if !force, let last = lastUpdateCheckAt, Date().timeIntervalSince(last) < 60 {
            return
        }
        updateCheckInFlight = true
        lastUpdateCheckAt = Date()
        defer { updateCheckInFlight = false }

        let meta = Self.iosBuildMetadata()
        guard let url = URL(string: "https://openagents.com/api/updates/manifest?app=ios&channel=\(meta.channel)&platform=ios&arch=arm64") else {
            return
        }
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 12)
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        guard let (data, resp) = try? await URLSession.shared.data(for: req),
              let http = resp as? HTTPURLResponse, (200..<300).contains(http.statusCode),
              let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let schema = json["schema"] as? String, !schema.isEmpty,
              let latest = json["latest"] as? [String: Any] else {
            return
        }

        let remVersion = (latest["version"] as? String) ?? meta.version
        let remBuild = (latest["build"] as? NSNumber)?.intValue ?? 0
        let remCommit = ((latest["commit"] as? String) ?? "").lowercased()
        let remShort = ((latest["shortCommit"] as? String) ?? String(remCommit.prefix(10))).lowercased()
        let summary = (latest["summary"] as? String) ?? ""

        let hasUpdate = Self.isIosUpdateAvailable(
            channel: meta.channel,
            curVersion: meta.version,
            curBuild: meta.build,
            curCommit: meta.commit,
            remVersion: remVersion,
            remBuild: remBuild,
            remCommit: remCommit
        )
        let isProd = meta.channel == "production"
        let payload: [String: Any] = [
            "kind": "update",
            "status": hasUpdate ? "available" : "up_to_date",
            "channel": meta.channel,
            "currentVersion": meta.version,
            "currentBuild": meta.build,
            "currentCommit": String(meta.commit.prefix(10)),
            "latestVersion": remVersion,
            "latestBuild": remBuild,
            "latestCommit": remShort,
            "summary": summary,
            "canAutoApply": hasUpdate && isProd,
            "autoApplyMode": (hasUpdate && isProd) ? "external_store" : "none",
            "detail": ""
        ]
        updateStatePayload = payload
        pushAppEvent(payload)
    }

    private func applyIosUpdate() {
        let testFlightURL = URL(string: "itms-beta://")!
        let fallbackURL = URL(string: "https://testflight.apple.com")!
        if UIApplication.shared.canOpenURL(testFlightURL) {
            UIApplication.shared.open(testFlightURL, options: [:], completionHandler: nil)
        } else {
            UIApplication.shared.open(fallbackURL, options: [:], completionHandler: nil)
        }
    }
}
