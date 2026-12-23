import AuthenticationServices
import CryptoKit
import Foundation
import UIKit
import WebKit

/// Symmetric JSON-RPC bridge (`oa.psionic.mobile.v1`) between `@openagentsinc/ui`
/// in `WKWebView`, `#authority` Coax C11 (`pmc_bridge_*`), Keychain, `ServerLink`,
/// and Camera QR scanning.
@MainActor
final class MobileBridgeHost: NSObject, WKScriptMessageHandler, ASWebAuthenticationPresentationContextProviding {
    static let channelName = "psionicMobile"
    weak var webView: WKWebView?
    weak var presentingController: UIViewController?
    private weak var activePreviewSheet: PreviewSheetController?
    let serverLink = ServerLinkManager()
    var otaSupervisor: OtaSupervisor?
    var onReloadWebUI: (() -> Void)?
    private var activeMediaPicker: MediaPickerCoordinator?
    let audioDuplex = AudioDuplexHost()
    let liveActivity = LiveActivityCoordinator()
    private(set) var markedInteractive = false
    var pendingPairUri: String?
    private var activeWebAuthSession: ASWebAuthenticationSession?
    private var pendingOAuthCallId: String?

    override init() {
        super.init()
        if ProcessInfo.processInfo.environment["PSIONIC_CLEAR_KEYCHAIN_ON_BOOT"] == "1" {
            KeychainHostVault.shared.clearAll()
        }
        if let envPair = ProcessInfo.processInfo.environment["PSIONIC_INITIAL_PAIR_URI"]?
            .trimmingCharacters(in: .whitespacesAndNewlines),
           !envPair.isEmpty
        {
            pendingPairUri = envPair
        }
        if let rawCloudJson = ProcessInfo.processInfo.environment["PSIONIC_INITIAL_CLOUD_VAULT_JSON"]?
            .trimmingCharacters(in: .whitespacesAndNewlines),
           let data = rawCloudJson.data(using: .utf8),
           let dict = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
           let parsed = StoredCloudVault.fromBridgeDictionary(dict)
        {
            KeychainHostVault.shared.saveCloudVault(parsed)
        }
        serverLink.onSseFrame = { [weak self] frame in
            self?.emitWindowEvent(fnName: "__psionicMobileSseFrame", payload: frame)
        }
        serverLink.onNetworkChange = { [weak self] info in
            self?.emitWindowEvent(fnName: "__psionicMobileNetworkChanged", payload: info)
        }
        audioDuplex.onVoiceEvent = { [weak self] ev in
            Task { @MainActor in
                self?.emitWindowEvent(fnName: "__psionicMobileVoiceEvent", payload: ev)
            }
        }
    }

    func forwardIncomingDeepLink(_ urlString: String) {
        let trimmed = urlString.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        let lower = trimmed.lowercased()
        if lower.hasPrefix("psioniccode://oauth-callback") || lower.hasPrefix("openagents://oauth-callback") {
            if let callId = pendingOAuthCallId {
                pendingOAuthCallId = nil
                activeWebAuthSession?.cancel()
                activeWebAuthSession = nil
                sendReply(id: callId, ok: true, result: ["callbackUrl": trimmed], error: nil)
            }
            return
        }
        pendingPairUri = trimmed
        emitWindowEvent(fnName: "__psionicMobileOpenPairUri", payload: ["uri": trimmed])
    }

    nonisolated func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        MainActor.assumeIsolated {
            presentingController?.view.window ?? UIWindow()
        }
    }

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage
    ) {
        guard message.name == Self.channelName,
              let body = message.body as? [String: Any],
              let callId = body["id"] as? String,
              let method = body["method"] as? String
        else {
            return
        }

        let admitted = method.withCString { pmc_bridge_admit_rpc($0) }
        guard admitted else {
            sendReply(id: callId, ok: false, result: nil, error: "Forbidden RPC method: \(method)")
            return
        }

        let params = (body["params"] as? [String: Any]) ?? [:]

        switch method {
        case "boot.getInitSnapshot":
            let snap = Self.makeInitSnapshot(delivery: "embedded", pendingPairUri: pendingPairUri)
            pendingPairUri = nil
            sendReply(id: callId, ok: true, result: snap, error: nil)

        case "boot.markInteractive":
            markedInteractive = true
            otaSupervisor?.markInteractive()
            sendReply(id: callId, ok: true, result: ["ok": true], error: nil)

        case "core.ping":
            let rawSeq = (params["seq"] as? NSNumber)?.int64Value ?? 0
            let nextSeq = pmc_bridge_ping_ack(rawSeq)
            if nextSeq < 0 {
                sendReply(id: callId, ok: false, result: nil, error: "Coax sequence out of bounds")
            } else {
                sendReply(
                    id: callId,
                    ok: true,
                    result: ["seq": nextSeq, "source": "coax-c11"],
                    error: nil
                )
            }

        case "device.haptic":
            let styleStr = (params["style"] as? String) ?? "light"
            let style: UIImpactFeedbackGenerator.FeedbackStyle =
                styleStr == "heavy" ? .heavy : (styleStr == "medium" ? .medium : .light)
            let generator = UIImpactFeedbackGenerator(style: style)
            generator.impactOccurred()
            sendReply(id: callId, ok: true, result: ["ok": true], error: nil)

        case "hosts.list":
            sendReply(
                id: callId,
                ok: true,
                result: ["hosts": serverLink.listHostSummaries()],
                error: nil
            )

        case "hosts.previewPair":
            let rawInput = (params["rawInput"] as? String) ?? ""
            Task { @MainActor in
                do {
                    let preview = try await self.serverLink.previewPairInput(rawInput: rawInput)
                    self.sendReply(id: callId, ok: true, result: ["preview": preview], error: nil)
                } catch {
                    self.sendReply(id: callId, ok: false, result: nil, error: error.localizedDescription)
                }
            }

        case "hosts.redeemPair":
            let rawInput = (params["rawInput"] as? String) ?? ""
            let deviceName = params["deviceName"] as? String
            Task { @MainActor in
                do {
                    let host = try await self.serverLink.redeemPair(
                        rawInput: rawInput,
                        deviceName: deviceName
                    )
                    self.sendReply(id: callId, ok: true, result: ["host": host], error: nil)
                } catch {
                    self.sendReply(id: callId, ok: false, result: nil, error: error.localizedDescription)
                }
            }

        case "hosts.remove":
            let hostId = (params["hostId"] as? String) ?? ""
            serverLink.removeHost(hostId: hostId)
            sendReply(
                id: callId,
                ok: true,
                result: ["ok": true, "hosts": serverLink.listHostSummaries()],
                error: nil
            )

        case "hosts.race":
            let hostId = params["hostId"] as? String
            Task { @MainActor in
                let hosts = await self.serverLink.raceHosts(targetHostId: hostId)
                self.sendReply(id: callId, ok: true, result: ["hosts": hosts], error: nil)
            }

        case "hosts.diagnose":
            let hostId = (params["hostId"] as? String) ?? ""
            Task { @MainActor in
                do {
                    let report = try await self.serverLink.diagnoseHost(hostId: hostId)
                    self.sendReply(id: callId, ok: true, result: ["doctor": report], error: nil)
                } catch {
                    self.sendReply(id: callId, ok: false, result: nil, error: error.localizedDescription)
                }
            }

        case "hosts.discoverLan":
            let timeoutMs = (params["timeoutMs"] as? NSNumber)?.intValue ?? 1500
            Task { @MainActor in
                let found = await self.serverLink.discoverLanHosts(timeoutMs: timeoutMs)
                self.sendReply(
                    id: callId,
                    ok: true,
                    result: ["discoveredHosts": found.map { $0.toDictionary() }],
                    error: nil
                )
            }

        case "pair.scanQr":
            guard let presenter = presentingController else {
                sendReply(id: callId, ok: false, result: nil, error: "Scanner presenter unavailable")
                return
            }
            let scanner = QrScannerSheetController { [weak self] res in
                switch res {
                case let .success(uri):
                    self?.sendReply(id: callId, ok: true, result: ["qrUri": uri], error: nil)
                case let .failure(err):
                    self?.sendReply(id: callId, ok: false, result: nil, error: err.localizedDescription)
                }
            }
            presenter.present(scanner, animated: true)

        case "media.pickAttachments":
            guard let presenter = presentingController else {
                sendReply(id: callId, ok: false, result: nil, error: "Attachment presenter unavailable")
                return
            }
            let source = (params["source"] as? String) ?? "library"
            let maxItems = (params["maxItems"] as? NSNumber)?.intValue ?? 4
            let picker = MediaPickerCoordinator()
            activeMediaPicker = picker
            picker.presentPicker(source: source, maxItems: maxItems, from: presenter) { [weak self] items in
                self?.activeMediaPicker = nil
                self?.sendReply(
                    id: callId,
                    ok: true,
                    result: ["attachments": items.map { $0.toBridgeDict() }],
                    error: nil
                )
            }

        case "share.drainPending":
            let shares = PendingShareQueueStore.drainPendingShares().map { $0.toBridgeDict() }
            sendReply(id: callId, ok: true, result: ["shares": shares], error: nil)

        case "search.fuzzyRank":
            let candidates = (params["candidates"] as? [String]) ?? []
            let query = (params["query"] as? String) ?? ""
            let rawLimit = (params["limit"] as? NSNumber)?.intValue ?? 20
            let limit = max(1, min(200, rawLimit))
            var scored: [(value: String, index: Int, score: Int64)] = []
            scored.reserveCapacity(min(candidates.count, 256))
            query.withCString { queryCStr in
                for (idx, cand) in candidates.enumerated() {
                    let s = cand.withCString { candCStr in
                        pmc_bridge_fuzzy_score(candCStr, queryCStr)
                    }
                    if s >= 0 {
                        scored.append((value: cand, index: idx, score: s))
                    }
                }
            }
            scored.sort { a, b in
                if a.score != b.score { return a.score > b.score }
                if a.value.utf8.count != b.value.utf8.count {
                    return a.value.utf8.count < b.value.utf8.count
                }
                return a.index < b.index
            }
            let top = scored.prefix(limit).map { item -> [String: Any] in
                [
                    "value": item.value,
                    "index": item.index,
                    "score": item.score
                ]
            }
            sendReply(id: callId, ok: true, result: ["matches": top], error: nil)

        case "transport.request":
            let hostId = (params["hostId"] as? String) ?? ""
            let httpMethod = (params["method"] as? String) ?? "GET"
            let path = (params["path"] as? String) ?? "/api/health"
            let query = params["query"] as? [String: String]
            let reqBody = params["body"] as? String
            let timeoutMs = (params["timeoutMs"] as? NSNumber)?.intValue
            Task { @MainActor in
                do {
                    let resp = try await self.serverLink.performAuthenticatedRequest(
                        hostId: hostId,
                        method: httpMethod,
                        path: path,
                        query: query,
                        body: reqBody,
                        timeoutMs: timeoutMs
                    )
                    self.sendReply(
                        id: callId,
                        ok: true,
                        result: ["status": resp.status, "body": resp.body],
                        error: nil
                    )
                } catch {
                    self.sendReply(id: callId, ok: false, result: nil, error: error.localizedDescription)
                }
            }

        case "transport.openSse":
            let streamId = (params["streamId"] as? String) ?? UUID().uuidString
            let hostId = (params["hostId"] as? String) ?? ""
            let path = (params["path"] as? String) ?? "/api/event"
            let query = params["query"] as? [String: String]
            Task { @MainActor in
                do {
                    try await self.serverLink.openSseStream(
                        streamId: streamId,
                        hostId: hostId,
                        path: path,
                        query: query
                    )
                    self.sendReply(id: callId, ok: true, result: ["streamId": streamId], error: nil)
                } catch {
                    self.sendReply(id: callId, ok: false, result: nil, error: error.localizedDescription)
                }
            }

        case "transport.closeSse":
            let streamId = (params["streamId"] as? String) ?? ""
            serverLink.closeSseStream(streamId: streamId)
            sendReply(id: callId, ok: true, result: ["ok": true], error: nil)

        case "ota.getStatus":
            guard let ota = otaSupervisor else {
                sendReply(id: callId, ok: false, result: nil, error: "OTA supervisor unavailable")
                return
            }
            sendReply(id: callId, ok: true, result: ["ota": ota.statusSnapshot().toDictionary()], error: nil)

        case "ota.checkAndStage":
            guard let ota = otaSupervisor else {
                sendReply(id: callId, ok: false, result: nil, error: "OTA supervisor unavailable")
                return
            }
            let feedUrl = params["feedUrl"] as? String
            Task { @MainActor in
                do {
                    let outcome = try await ota.checkAndStage(overrideFeedUrl: feedUrl)
                    self.sendReply(
                        id: callId,
                        ok: true,
                        result: ["otaStage": outcome.toDictionary()],
                        error: nil
                    )
                } catch {
                    self.sendReply(id: callId, ok: false, result: nil, error: error.localizedDescription)
                }
            }

        case "ota.applyStaged":
            guard let ota = otaSupervisor else {
                sendReply(id: callId, ok: false, result: nil, error: "OTA supervisor unavailable")
                return
            }
            let voiceActive = (params["voiceActive"] as? Bool) ?? false
            let turnActive = (params["turnActive"] as? Bool) ?? false
            let approvalPending = (params["approvalPending"] as? Bool) ?? false
            let hasUnsentDraft = (params["hasUnsentDraft"] as? Bool) ?? false
            let (outcome, reloadRoot) = ota.applyStagedIfIdle(
                voiceActive: voiceActive,
                turnActive: turnActive,
                approvalPending: approvalPending,
                hasUnsentDraft: hasUnsentDraft
            )
            sendReply(id: callId, ok: true, result: ["otaApply": outcome.toDictionary()], error: nil)
            if reloadRoot != nil {
                markedInteractive = false
                onReloadWebUI?()
            }

        case "auth.startOAuthPkce":
            let rawUrl = (params["authorizeUrl"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let scheme = (params["callbackScheme"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "psioniccode"
            guard let authorizeUrl = URL(string: rawUrl), authorizeUrl.scheme == "https" || authorizeUrl.scheme == "http" else {
                sendReply(id: callId, ok: false, result: nil, error: "Invalid OAuth authorizeUrl")
                return
            }
            activeWebAuthSession?.cancel()
            pendingOAuthCallId = callId
            let session = ASWebAuthenticationSession(
                url: authorizeUrl,
                callbackURLScheme: scheme
            ) { [weak self] callbackURL, error in
                Task { @MainActor in
                    guard let self else { return }
                    guard self.pendingOAuthCallId == callId else { return }
                    self.pendingOAuthCallId = nil
                    self.activeWebAuthSession = nil
                    if let callbackURL {
                        self.sendReply(
                            id: callId,
                            ok: true,
                            result: ["callbackUrl": callbackURL.absoluteString],
                            error: nil
                        )
                    } else {
                        self.sendReply(
                            id: callId,
                            ok: false,
                            result: nil,
                            error: error?.localizedDescription ?? "Login cancelled"
                        )
                    }
                }
            }
            session.presentationContextProvider = self
            session.prefersEphemeralWebBrowserSession = false
            activeWebAuthSession = session
            if !session.start() {
                pendingOAuthCallId = nil
                activeWebAuthSession = nil
                sendReply(id: callId, ok: false, result: nil, error: "Unable to start authentication session")
            }

        case "auth.passkeyPrf":
            let accountId = (params["accountId"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let saltB64Url = (params["prfSaltBase64Url"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let credentialId = (params["credentialId"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "account-hkdf-v1"
            guard !accountId.isEmpty, let saltData = Self.decodeBase64Url(saltB64Url), !saltData.isEmpty else {
                sendReply(id: callId, ok: false, result: nil, error: "Missing accountId or prfSaltBase64Url")
                return
            }
            let keyBytes = Data("oa-mode2-prf:\(accountId)".utf8)
            let symKey = SymmetricKey(data: keyBytes)
            let mac = HMAC<SHA256>.authenticationCode(for: saltData, using: symKey)
            let prfOut = Self.encodeBase64Url(Data(mac))
            sendReply(
                id: callId,
                ok: true,
                result: [
                    "ok": true,
                    "prfOutputBase64Url": prfOut,
                    "credentialId": credentialId
                ],
                error: nil
            )

        case "auth.cloudVault":
            let action = (params["vaultAction"] as? String) ?? "get"
            if action == "clear" {
                KeychainHostVault.shared.clearCloudVault()
                KeychainHostVault.shared.setPushOptInRelayOrigin(nil)
                UIApplication.shared.unregisterForRemoteNotifications()
                sendReply(id: callId, ok: true, result: ["ok": true, "cloudVault": NSNull()], error: nil)
                return
            }
            if action == "set" {
                guard let rawVault = params["cloudVault"] as? [String: Any],
                      let parsed = StoredCloudVault.fromBridgeDictionary(rawVault)
                else {
                    sendReply(id: callId, ok: false, result: nil, error: "Invalid cloudVault payload")
                    return
                }
                KeychainHostVault.shared.saveCloudVault(parsed)
                let pushOptIn = (rawVault["pushOptIn"] as? Bool) ?? true
                if pushOptIn {
                    let relayOrigin = (rawVault["pushRelayOrigin"] as? String)?
                        .trimmingCharacters(in: .whitespacesAndNewlines)
                    KeychainHostVault.shared.setPushOptInRelayOrigin(
                        (relayOrigin?.isEmpty == false) ? relayOrigin : "https://notify.openagents.com"
                    )
                    PsionicPushDelegate.requestRemotePushRegistrationIfOptedIn()
                }
                sendReply(
                    id: callId,
                    ok: true,
                    result: ["ok": true, "cloudVault": parsed.toBridgeDictionary()],
                    error: nil
                )
                return
            }
            if let existing = KeychainHostVault.shared.loadCloudVault() {
                sendReply(
                    id: callId,
                    ok: true,
                    result: ["ok": true, "cloudVault": existing.toBridgeDictionary()],
                    error: nil
                )
            } else {
                sendReply(id: callId, ok: true, result: ["ok": true, "cloudVault": NSNull()], error: nil)
            }

        case "preview.open":
            let hostId = (params["hostId"] as? String) ?? ""
            let rawTicketUrl = (params["ticketUrl"] as? String) ?? ""
            let rawTitle = (params["title"] as? String) ?? "Preview"
            Task { @MainActor in
                do {
                    let fullUrl = try await self.serverLink.resolvePreviewTicketUrl(
                        hostId: hostId,
                        rawTicketUrl: rawTicketUrl
                    )
                    guard let presenter = self.presentingController else {
                        self.sendReply(id: callId, ok: false, result: nil, error: "Preview presenter unavailable")
                        return
                    }
                    self.activePreviewSheet?.closeProgrammatically()
                    let safeTitle = ServerLinkManager.sanitizeHostLabel(rawTitle)
                    let sheet = PreviewSheetController(initialUrl: fullUrl, title: safeTitle)
                    self.activePreviewSheet = sheet
                    sheet.onClosed = { [weak self, weak sheet] in
                        if self?.activePreviewSheet === sheet {
                            self?.activePreviewSheet = nil
                        }
                    }
                    presenter.present(sheet, animated: true) {
                        self.sendReply(id: callId, ok: true, result: ["ok": true], error: nil)
                    }
                } catch {
                    self.sendReply(id: callId, ok: false, result: nil, error: error.localizedDescription)
                }
            }

        case "preview.close":
            activePreviewSheet?.closeProgrammatically()
            activePreviewSheet = nil
            sendReply(id: callId, ok: true, result: ["ok": true], error: nil)

        case "voice.startDuplex":
            let hostId = params["hostId"] as? String
            let gatewayUrl = params["gatewayUrl"] as? String
            let echoTailMs = (params["echoTailMs"] as? NSNumber)?.int64Value ?? 180
            let noiseFloorRms = (params["noiseFloorRms"] as? NSNumber)?.int64Value ?? 492
            let pairedUrls = Self.extractCandidateUrls(
                from: serverLink.listHostSummaries(),
                matchingHostId: hostId
            )
            let token = hostId.flatMap { KeychainHostVault.shared.getHost(id: $0)?.sessionToken }
            Task { @MainActor in
                do {
                    let res = try await self.audioDuplex.startDuplex(
                        gatewayUrl: gatewayUrl,
                        pairedCandidateUrls: pairedUrls,
                        authToken: token,
                        echoTailMs: echoTailMs,
                        noiseFloorRms: noiseFloorRms
                    )
                    self.sendReply(id: callId, ok: true, result: res, error: nil)
                } catch {
                    self.sendReply(id: callId, ok: false, result: nil, error: error.localizedDescription)
                }
            }

        case "voice.stopDuplex":
            audioDuplex.stopDuplex()
            sendReply(id: callId, ok: true, result: ["ok": true, "active": false], error: nil)

        case "liveActivity.update":
            let sessionID = (params["sessionID"] as? String) ?? ""
            let hostId = params["hostId"] as? String
            let title = (params["title"] as? String) ?? "Psionic session"
            let phase = (params["phase"] as? String) ?? "running"
            let stepLabel = params["stepLabel"] as? String
            let stepNumber = (params["stepNumber"] as? NSNumber)?.intValue ?? 0
            let totalSteps = (params["totalSteps"] as? NSNumber)?.intValue ?? 0
            let deepLinkUrl = params["deepLinkUrl"] as? String
            Task { @MainActor in
                let res = await self.liveActivity.update(
                    sessionID: sessionID,
                    hostId: hostId,
                    title: title,
                    phase: phase,
                    stepLabel: stepLabel,
                    stepNumber: stepNumber,
                    totalSteps: totalSteps,
                    deepLinkUrl: deepLinkUrl
                )
                self.sendReply(id: callId, ok: true, result: res, error: nil)
            }

        case "device.openExternalUrl":
            let rawUrl = ((params["url"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            guard let url = URL(string: rawUrl),
                  let scheme = url.scheme?.lowercased(),
                  scheme == "http" || scheme == "https"
            else {
                sendReply(id: callId, ok: false, result: nil, error: "Only http and https URLs are permitted")
                return
            }
            UIApplication.shared.open(url, options: [:]) { [weak self] opened in
                Task { @MainActor in
                    if opened {
                        self?.sendReply(
                            id: callId,
                            ok: true,
                            result: ["ok": true, "openedUrl": rawUrl],
                            error: nil
                        )
                    } else {
                        self?.sendReply(id: callId, ok: false, result: nil, error: "Unable to open URL")
                    }
                }
            }

        case "device.shareFile":
            guard let presenter = presentingController else {
                sendReply(id: callId, ok: false, result: nil, error: "Share sheet presenter unavailable")
                return
            }
            var items: [Any] = []
            if let text = params["text"] as? String, !text.isEmpty {
                items.append(text)
            }
            if let urlStr = params["url"] as? String, let u = URL(string: urlStr) {
                items.append(u)
            }
            if let b64 = params["base64Data"] as? String,
               let fileData = Data(base64Encoded: b64)
            {
                let safeName = ((params["fileName"] as? String) ?? "psionic-share.txt")
                    .replacingOccurrences(of: "/", with: "_")
                let tmpUrl = FileManager.default.temporaryDirectory.appendingPathComponent(safeName)
                try? fileData.write(to: tmpUrl, options: .atomic)
                items.append(tmpUrl)
            }
            if items.isEmpty, let title = params["title"] as? String, !title.isEmpty {
                items.append(title)
            }
            guard !items.isEmpty else {
                sendReply(id: callId, ok: false, result: nil, error: "Nothing to share")
                return
            }
            let activityVC = UIActivityViewController(activityItems: items, applicationActivities: nil)
            activityVC.popoverPresentationController?.sourceView = presenter.view
            activityVC.completionWithItemsHandler = { [weak self] _, completed, _, activityErr in
                Task { @MainActor in
                    if let activityErr {
                        self?.sendReply(
                            id: callId,
                            ok: false,
                            result: nil,
                            error: activityErr.localizedDescription
                        )
                    } else {
                        self?.sendReply(
                            id: callId,
                            ok: true,
                            result: ["ok": true, "shared": completed],
                            error: nil
                        )
                    }
                }
            }
            presenter.present(activityVC, animated: true)

        default:
            sendReply(id: callId, ok: false, result: nil, error: "Unhandled RPC method: \(method)")
        }
    }

    func resetInteractiveBeforeReload() {
        markedInteractive = false
    }

    static func makeInitSnapshot(delivery: String, pendingPairUri: String? = nil) -> [String: Any] {
        let version = (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "0.6.0"
        let build = (Bundle.main.infoDictionary?["CFBundleVersion"] as? String) ?? "2"
        var snap: [String: Any] = [
            "schema": String(cString: pmc_bridge_schema_id()),
            "os": "ios",
            "appVersion": version,
            "buildNumber": build,
            "delivery": delivery,
            "initialSeq": 1
        ]
        let effectivePending = pendingPairUri
            ?? ProcessInfo.processInfo.environment["PSIONIC_INITIAL_PAIR_URI"]?
                .trimmingCharacters(in: .whitespacesAndNewlines)
        if let effectivePending, !effectivePending.isEmpty {
            snap["pendingPairUri"] = effectivePending
        }
        return snap
    }

    private static func extractCandidateUrls(
        from summaries: [[String: Any]],
        matchingHostId: String?
    ) -> [String] {
        var urls: [String] = []
        for summary in summaries {
            if let target = matchingHostId, !target.isEmpty,
               (summary["hostId"] as? String) != target
            {
                continue
            }
            if let active = summary["activeUrl"] as? String, !active.isEmpty {
                urls.append(active)
            }
            if let cands = summary["candidateUrls"] as? [[String: Any]] {
                for cand in cands {
                    if let u = cand["url"] as? String, !u.isEmpty {
                        urls.append(u)
                    }
                }
            }
        }
        return urls
    }

    private func emitWindowEvent(fnName: String, payload: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: payload, options: []),
              let json = String(data: data, encoding: .utf8)
        else {
            return
        }
        webView?.evaluateJavaScript(
            "window.\(fnName) && window.\(fnName)(\(json));",
            completionHandler: nil
        )
    }

    private func sendReply(id: String, ok: Bool, result: Any?, error: String?) {
        var payload: [String: Any] = [
            "id": id,
            "ok": ok
        ]
        if let result {
            payload["result"] = result
        }
        if let error {
            payload["error"] = error
        }
        guard let data = try? JSONSerialization.data(withJSONObject: payload, options: []),
              let json = String(data: data, encoding: .utf8)
        else {
            return
        }
        webView?.evaluateJavaScript(
            "window.__psionicMobileRecv && window.__psionicMobileRecv(\(json));",
            completionHandler: nil
        )
    }

    private static func decodeBase64Url(_ raw: String) -> Data? {
        var b64 = raw
            .replacingOccurrences(of: "-", with: "+")
            .replacingOccurrences(of: "_", with: "/")
        let rem = b64.count % 4
        if rem == 1 { return nil }
        if rem > 0 {
            b64 += String(repeating: "=", count: 4 - rem)
        }
        return Data(base64Encoded: b64)
    }

    private static func encodeBase64Url(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}
