import AuthenticationServices
#if canImport(Contacts)
import Contacts
#endif
#if canImport(CoreLocation)
import CoreLocation
#endif
import CryptoKit
#if canImport(EventKit)
import EventKit
#endif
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
    lazy var voiceHost = PsionicVoiceHost(audioDuplex: audioDuplex)
    let liveActivity = LiveActivityCoordinator()
    let zealotGym = ZealotGymHost()
    let appleFmHost = AppleFmRecapHost()
    var edgeDecoderHost = EdgeDecoderHost()
    let gpuCompositor = CoalesceGpuCompositor()
    private(set) var markedInteractive = false
    var pendingPairUri: String?
    var pendingSessionUri: String?
    private var activeWebAuthSession: ASWebAuthenticationSession?
    private var pendingOAuthCallId: String?
    private var activePasskeyPrfCoordinator: AnyObject?
    private var personalTimers: [[String: Any]] = []

    override init() {
        super.init()
        if ProcessInfo.processInfo.environment["PSIONIC_CLEAR_KEYCHAIN_ON_BOOT"] == "1" {
            KeychainHostVault.shared.clearAll()
        }
        if let envSession = ProcessInfo.processInfo.environment["PSIONIC_INITIAL_SESSION_URI"]?
            .trimmingCharacters(in: .whitespacesAndNewlines),
           !envSession.isEmpty
        {
            pendingSessionUri = envSession
        }
        if let envPair = ProcessInfo.processInfo.environment["PSIONIC_INITIAL_PAIR_URI"]?
            .trimmingCharacters(in: .whitespacesAndNewlines),
           !envPair.isEmpty
        {
            if Self.isSessionDeepLinkUri(envPair) {
                pendingSessionUri = envPair
            } else {
                pendingPairUri = envPair
            }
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
        voiceHost.onVoiceEvent = { [weak self] ev in
            Task { @MainActor in
                self?.emitWindowEvent(fnName: "__psionicMobileVoiceEvent", payload: ev)
            }
        }
        zealotGym.onProgress = { [weak self] ev in
            Task { @MainActor in
                self?.emitWindowEvent(fnName: "__psionicMobileZealotProgress", payload: ev)
            }
        }
        #if targetEnvironment(simulator)
        if let cmdFile = ProcessInfo.processInfo.environment["PSIONIC_SIM_CMD_FILE"],
           !cmdFile.isEmpty
        {
            let center = CFNotificationCenterGetDarwinNotifyCenter()
            let observer = Unmanaged.passUnretained(self).toOpaque()
            CFNotificationCenterAddObserver(
                center,
                observer,
                { _, obs, _, _, _ in
                    guard let obs else { return }
                    let host = Unmanaged<MobileBridgeHost>.fromOpaque(obs).takeUnretainedValue()
                    Task { @MainActor in
                        if let path = ProcessInfo.processInfo.environment["PSIONIC_SIM_CMD_FILE"],
                           let raw = try? String(contentsOfFile: path, encoding: .utf8)
                        {
                            host.forwardIncomingDeepLink(raw)
                        }
                    }
                },
                "com.openagents.psioniccode.sim.cmd" as CFString,
                nil,
                .deliverImmediately
            )
        }
        #endif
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
        if Self.isSessionDeepLinkUri(trimmed) {
            pendingSessionUri = trimmed
            emitWindowEvent(fnName: "__psionicMobileOpenSessionUri", payload: ["uri": trimmed])
            return
        }
        if lower.hasPrefix("psioniccode://gym") || lower.hasPrefix("openagents://gym") {
            emitWindowEvent(fnName: "__psionicMobileOpenPairUri", payload: ["uri": trimmed])
            return
        }
        pendingPairUri = trimmed
        emitWindowEvent(fnName: "__psionicMobileOpenPairUri", payload: ["uri": trimmed])
    }

    private func recordSimZealotReceipt(method: String, payload: [String: Any]) {
        #if targetEnvironment(simulator)
        guard let outPath = ProcessInfo.processInfo.environment["PSIONIC_SIM_RECEIPT_JSONL"],
              !outPath.isEmpty
        else { return }
        let entry: [String: Any] = [
            "ts": ISO8601DateFormatter().string(from: Date()),
            "method": method,
            "payload": payload
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: entry, options: []),
              var line = String(data: data, encoding: .utf8)
        else { return }
        line.append("\n")
        let url = URL(fileURLWithPath: outPath)
        if FileManager.default.fileExists(atPath: outPath),
           let fh = try? FileHandle(forWritingTo: url)
        {
            _ = try? fh.seekToEnd()
            try? fh.write(contentsOf: Data(line.utf8))
            try? fh.close()
        } else {
            try? Data(line.utf8).write(to: url, options: .atomic)
        }
        #endif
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
            var snap = Self.makeInitSnapshot(
                delivery: "embedded",
                pendingPairUri: pendingPairUri,
                pendingSessionUri: pendingSessionUri
            )
            if let restoredPsb1 = otaSupervisor?.restorePsb1Continuation() {
                snap["psb1Continuation"] = restoredPsb1.toDictionary()
            }
            pendingPairUri = nil
            pendingSessionUri = nil
            sendReply(id: callId, ok: true, result: snap, error: nil)

        case "boot.markInteractive":
            if let wgslOk = params["wgslCompileOk"] as? Bool {
                if let ota = otaSupervisor {
                    let shaderSha = params["shaderSha256"] as? String
                    let shaderErr = params["shaderError"] as? String
                    let elapsed = (params["elapsedMs"] as? NSNumber)?.int64Value ?? 0
                    let rep = ota.reportShaderCompilationResult(
                        ok: wgslOk,
                        shaderSha256: shaderSha,
                        errorMessage: shaderErr,
                        elapsedMs: elapsed
                    )
                    let promotedNow = wgslOk && rep.status.bootSlot == "active_ota"
                    if !rep.rolledBack && rep.status.bootSlot != "staged_ota" {
                        ota.clearPsb1Continuation()
                    }
                    sendReply(
                        id: callId,
                        ok: true,
                        result: [
                            "ok": true,
                            "otaShaderReport": [
                                "promoted": promotedNow,
                                "rolledBack": rep.rolledBack,
                                "quarantined": rep.quarantined,
                                "activeGeneration": rep.status.activeGeneration,
                                "status": rep.status.toDictionary()
                            ]
                        ],
                        error: nil
                    )
                    if rep.rolledBack && rep.fallbackRoot != nil {
                        markedInteractive = false
                        onReloadWebUI?()
                    }
                } else {
                    sendReply(id: callId, ok: true, result: ["ok": true], error: nil)
                }
            } else {
                markedInteractive = true
                otaSupervisor?.markInteractive()
                if let ota = otaSupervisor, ota.statusSnapshot().bootSlot != "staged_ota" {
                    ota.clearPsb1Continuation()
                }
                sendReply(id: callId, ok: true, result: ["ok": true], error: nil)
            }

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
            if let personalCap = (params["personalCapability"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
               !personalCap.isEmpty
            {
                Task { @MainActor in
                    do {
                        let capResult = try await self.handlePersonalCapability(capability: personalCap, params: params)
                        self.sendReply(
                            id: callId,
                            ok: true,
                            result: ["ok": true, "personalCapabilityResult": capResult],
                            error: nil
                        )
                    } catch {
                        self.sendReply(id: callId, ok: false, result: nil, error: error.localizedDescription)
                    }
                }
                return
            }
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
            let remaining = serverLink.listHostSummaries()
            sendReply(
                id: callId,
                ok: true,
                result: ["ok": true, "hosts": remaining],
                error: nil
            )
            if remaining.isEmpty && KeychainHostVault.shared.loadCloudVault() == nil {
                DispatchQueue.main.async {
                    NotificationCenter.default.post(name: .psionicSwitchToRootPureGpuPair, object: nil)
                }
            }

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

        case "media.listRecentPhotos":
            let limit = (params["limit"] as? NSNumber)?.intValue ?? 8
            let requestAccess = (params["requestAccess"] as? Bool) ?? false
            Task { @MainActor [weak self] in
                let res = await MediaPickerCoordinator.listRecentPhotos(
                    limit: limit,
                    requestAccess: requestAccess
                )
                self?.sendReply(
                    id: callId,
                    ok: true,
                    result: [
                        "photoPermission": res.permission,
                        "recentPhotos": res.photos
                    ],
                    error: nil
                )
            }

        case "media.pickRecentPhoto":
            let assetId = (params["assetId"] as? String) ?? ""
            Task { @MainActor [weak self] in
                if let item = await MediaPickerCoordinator.pickRecentPhoto(assetId: assetId) {
                    self?.sendReply(
                        id: callId,
                        ok: true,
                        result: ["attachments": [item.toBridgeDict()]],
                        error: nil
                    )
                } else {
                    self?.sendReply(
                        id: callId,
                        ok: true,
                        result: ["attachments": []],
                        error: nil
                    )
                }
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
            if let psb1 = params["psb1Continuation"] as? [String: Any] {
                let draft = (psb1["composerDraft"] as? String) ?? ""
                let scrollPt = (psb1["scrollOffsetPt"] as? NSNumber)?.int64Value ?? 0
                let followTail = (psb1["isFollowingTail"] as? Bool) ?? true
                let cursor = (psb1["activeSessionCursor"] as? String) ?? ""
                _ = try? ota.savePsb1Continuation(
                    composerDraft: draft,
                    scrollOffsetPt: scrollPt,
                    isFollowingTail: followTail,
                    activeSessionCursor: cursor
                )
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
            let rpId = (params["rpId"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "openagents.com"
            let saltB64Url = (params["prfSaltBase64Url"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let credentialId = (params["credentialId"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "client-vault-secret-v1"
            let preferHardwarePasskey = (params["preferHardwarePasskey"] as? Bool) ?? false
            let overrideSecretB64 = (params["clientSyncSecretBase64Url"] as? String)?
                .trimmingCharacters(in: .whitespacesAndNewlines)

            guard !accountId.isEmpty, let saltData = Self.decodeBase64Url(saltB64Url), saltData.count >= 16 else {
                sendReply(id: callId, ok: false, result: nil, error: "Missing accountId or valid prfSaltBase64Url")
                return
            }

            let replyWithClientVaultSecret = { [weak self] in
                guard let self else { return }
                var importedSecret: Data? = nil
                if let overrideSecretB64, !overrideSecretB64.isEmpty,
                   let decoded = Self.decodeBase64Url(overrideSecretB64), decoded.count == 32
                {
                    importedSecret = decoded
                } else if let vaultSecret = KeychainHostVault.shared.loadCloudVault()?.clientSyncSecretBase64Url,
                          let decoded = Self.decodeBase64Url(vaultSecret), decoded.count == 32
                {
                    importedSecret = decoded
                }
                let secret32 = KeychainHostVault.shared.getOrCreateClientSyncSecret(importedSecret: importedSecret)
                var msg = Data("oa-client-prf-v2:".utf8)
                msg.append(saltData)
                let mac = HMAC<SHA256>.authenticationCode(for: msg, using: SymmetricKey(data: secret32))
                let prfOut = Self.encodeBase64Url(Data(mac))
                self.sendReply(
                    id: callId,
                    ok: true,
                    result: [
                        "ok": true,
                        "prfOutputBase64Url": prfOut,
                        "credentialId": "client-vault-secret-v1"
                    ],
                    error: nil
                )
            }

            let shouldTryPasskey = preferHardwarePasskey ||
                (!credentialId.isEmpty && credentialId != "client-vault-secret-v1" && credentialId != "account-hkdf-v1")

            if #available(iOS 18.0, *), shouldTryPasskey, let anchor = presentingController?.view.window {
                let credData = (credentialId != "client-vault-secret-v1" && credentialId != "account-hkdf-v1")
                    ? Self.decodeBase64Url(credentialId)
                    : nil
                let coordinator = PasskeyPrfCoordinator(anchor: anchor) { [weak self] outcome in
                    guard let self else { return }
                    self.activePasskeyPrfCoordinator = nil
                    switch outcome {
                    case let .success(res):
                        self.sendReply(
                            id: callId,
                            ok: true,
                            result: [
                                "ok": true,
                                "prfOutputBase64Url": Self.encodeBase64Url(res.prfBytes),
                                "credentialId": res.credentialId
                            ],
                            error: nil
                        )
                    case .failure:
                        // Headless Simulator or no platform passkey enrolled: fall back to 256-bit Keychain secret
                        replyWithClientVaultSecret()
                    }
                }
                activePasskeyPrfCoordinator = coordinator
                coordinator.startAssertion(
                    rpId: rpId.isEmpty ? "openagents.com" : rpId,
                    saltData: saltData,
                    credentialIdData: credData
                )
                return
            }

            replyWithClientVaultSecret()

        case "auth.cloudVault":
            let action = (params["vaultAction"] as? String) ?? "get"
            if action == "clear" {
                KeychainHostVault.shared.clearCloudVault()
                KeychainHostVault.shared.setPushOptInRelayOrigin(nil)
                UIApplication.shared.unregisterForRemoteNotifications()
                sendReply(id: callId, ok: true, result: ["ok": true, "cloudVault": NSNull()], error: nil)
                if serverLink.listHostSummaries().isEmpty {
                    DispatchQueue.main.async {
                        NotificationCenter.default.post(name: .psionicSwitchToRootPureGpuPair, object: nil)
                    }
                }
                return
            }
            if action == "set" {
                guard let rawVault = params["cloudVault"] as? [String: Any],
                      let parsed = StoredCloudVault.fromBridgeDictionary(rawVault)
                else {
                    sendReply(id: callId, ok: false, result: nil, error: "Invalid cloudVault payload")
                    return
                }
                if let secretB64 = parsed.clientSyncSecretBase64Url,
                   let decoded = Self.decodeBase64Url(secretB64),
                   decoded.count == 32
                {
                    _ = KeychainHostVault.shared.getOrCreateClientSyncSecret(importedSecret: decoded)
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
                    if let cached = KeychainHostVault.shared.getCachedPushDeviceToken() {
                        Task { @MainActor in
                            await self.serverLink.rotatePushDeviceTokenIfOptedIn(
                                apnsDeviceTokenHex: cached.tokenHex,
                                apnsEnv: cached.env
                            )
                        }
                    }
                } else {
                    KeychainHostVault.shared.setPushOptInRelayOrigin(nil)
                    UIApplication.shared.unregisterForRemoteNotifications()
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
                    await self.voiceHost.cancelIfActive(reason: "duplex_started")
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

        case "voice.getStatus":
            let pref = params["preferredBackend"] as? String
            Task { @MainActor in
                let status = await self.voiceHost.getStatus(preferredBackendOverride: pref)
                self.recordSimZealotReceipt(method: "voice.getStatus", payload: status)
                self.sendReply(id: callId, ok: true, result: ["ok": true, "voiceStatus": status], error: nil)
            }

        case "voice.prepareModel":
            let modelId = params["modelId"] as? String
            let pref = params["preferredBackend"] as? String
            let seedPath = params["seedLocalPath"] as? String
            let baseUrl = params["baseUrlOverride"] as? String
            let allowCellular = params["allowCellular"] as? Bool
            Task { @MainActor in
                do {
                    let status = try await self.voiceHost.prepareModel(
                        modelId: modelId,
                        preferredBackendOverride: pref,
                        seedLocalPath: seedPath,
                        baseUrlOverride: baseUrl,
                        allowCellular: allowCellular
                    )
                    self.recordSimZealotReceipt(method: "voice.prepareModel", payload: status)
                    self.sendReply(id: callId, ok: true, result: ["ok": true, "voiceStatus": status], error: nil)
                } catch {
                    self.sendReply(id: callId, ok: false, result: nil, error: error.localizedDescription)
                }
            }

        case "voice.deleteModel":
            let modelId = params["modelId"] as? String
            Task { @MainActor in
                let status = await self.voiceHost.deleteModel(modelId: modelId)
                self.recordSimZealotReceipt(method: "voice.deleteModel", payload: status)
                self.sendReply(id: callId, ok: true, result: ["ok": true, "voiceStatus": status], error: nil)
            }

        case "voice.dictationStart":
            let reqEpoch = (params["epoch"] as? NSNumber)?.uint64Value
            let gesture = params["gesture"] as? String
            let language = params["language"] as? String
            let voiceStyle = params["voiceStyle"] as? String
            let audioCues = params["audioCues"] as? Bool
            let repoTerms = params["repoTerms"] as? [String]
            let workspacePaths = params["workspacePaths"] as? [String]
            let modelId = params["modelId"] as? String
            Task { @MainActor in
                do {
                    let started = try await self.voiceHost.dictationStart(
                        requestedEpoch: reqEpoch,
                        gesture: gesture,
                        language: language,
                        voiceStyle: voiceStyle,
                        audioCues: audioCues,
                        repoTerms: repoTerms,
                        workspacePaths: workspacePaths,
                        modelIdOverride: modelId
                    )
                    let reply: [String: Any] = [
                        "ok": true,
                        "epoch": started.epoch,
                        "dictationMode": started.dictationMode,
                        "voiceStatus": started.status
                    ]
                    self.recordSimZealotReceipt(method: "voice.dictationStart", payload: reply)
                    self.sendReply(id: callId, ok: true, result: reply, error: nil)
                } catch {
                    self.recordSimZealotReceipt(
                        method: "voice.dictationStart.error",
                        payload: ["error": error.localizedDescription]
                    )
                    self.sendReply(id: callId, ok: false, result: nil, error: error.localizedDescription)
                }
            }

        case "voice.dictationFinish":
            let epoch = (params["epoch"] as? NSNumber)?.uint64Value
            let heldMs = (params["heldMs"] as? NSNumber)?.int64Value
            let voiceStyle = params["voiceStyle"] as? String
            let noiseFloorRms = (params["noiseFloorRms"] as? NSNumber)?.int64Value
            Task { @MainActor in
                do {
                    let finished = try await self.voiceHost.dictationFinish(
                        epoch: epoch,
                        heldMs: heldMs,
                        voiceStyle: voiceStyle,
                        noiseFloorRms: noiseFloorRms
                    )
                    var reply: [String: Any] = [
                        "ok": true,
                        "epoch": finished.epoch,
                        "dictationMode": finished.dictationMode,
                        "voiceStatus": finished.status
                    ]
                    if let dict = finished.dictation {
                        reply["dictation"] = dict
                    }
                    self.recordSimZealotReceipt(method: "voice.dictationFinish", payload: reply)
                    self.sendReply(id: callId, ok: true, result: reply, error: nil)
                } catch {
                    self.recordSimZealotReceipt(
                        method: "voice.dictationFinish.error",
                        payload: ["error": error.localizedDescription]
                    )
                    self.sendReply(id: callId, ok: false, result: nil, error: error.localizedDescription)
                }
            }

        case "voice.dictationCancel":
            let epoch = (params["epoch"] as? NSNumber)?.uint64Value
            let reason = params["reason"] as? String
            Task { @MainActor in
                let status = await self.voiceHost.dictationCancel(epoch: epoch, reason: reason)
                let reply: [String: Any] = [
                    "ok": true,
                    "epoch": epoch ?? 0,
                    "voiceStatus": status
                ]
                self.recordSimZealotReceipt(method: "voice.dictationCancel", payload: reply)
                self.sendReply(id: callId, ok: true, result: reply, error: nil)
            }

        case "voice.setVocabulary":
            let vocabTsv = params["vocabularyTsv"] as? String
            let repoTerms = params["repoTerms"] as? [String]
            let workspacePaths = params["workspacePaths"] as? [String]
            Task { @MainActor in
                let status = await self.voiceHost.setVocabulary(
                    vocabularyTsv: vocabTsv,
                    repoTerms: repoTerms,
                    workspacePaths: workspacePaths
                )
                self.recordSimZealotReceipt(method: "voice.setVocabulary", payload: status)
                self.sendReply(id: callId, ok: true, result: ["ok": true, "voiceStatus": status], error: nil)
            }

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

        case "zealot.getStatus":
            let pref = params["preferredBackend"] as? String
            let status = zealotGym.getStatus(preferredBackend: pref)
            recordSimZealotReceipt(method: "zealot.getStatus", payload: status)
            sendReply(id: callId, ok: true, result: ["ok": true, "zealotStatus": status], error: nil)

        case "zealot.download":
            let seedPath = params["seedLocalPath"] as? String
            let baseUrl = params["baseUrlOverride"] as? String
            Task { @MainActor in
                do {
                    let status = try await self.zealotGym.downloadBundle(
                        seedLocalPath: seedPath,
                        baseUrlOverride: baseUrl
                    )
                    self.recordSimZealotReceipt(method: "zealot.download", payload: status)
                    self.sendReply(id: callId, ok: true, result: ["ok": true, "zealotStatus": status], error: nil)
                } catch {
                    self.sendReply(id: callId, ok: false, result: nil, error: error.localizedDescription)
                }
            }

        case "zealot.load":
            let pref = params["preferredBackend"] as? String
            let seedPath = params["seedLocalPath"] as? String
            Task { @MainActor in
                do {
                    let status = try await self.zealotGym.load(
                        preferredBackend: pref,
                        seedLocalPath: seedPath
                    )
                    self.recordSimZealotReceipt(method: "zealot.load", payload: status)
                    self.sendReply(id: callId, ok: true, result: ["ok": true, "zealotStatus": status], error: nil)
                } catch {
                    self.sendReply(id: callId, ok: false, result: nil, error: error.localizedDescription)
                }
            }

        case "zealot.unload":
            Task { @MainActor in
                let status = await self.zealotGym.unload()
                self.recordSimZealotReceipt(method: "zealot.unload", payload: status)
                self.sendReply(id: callId, ok: true, result: ["ok": true, "zealotStatus": status], error: nil)
            }

        case "zealot.deleteModel":
            Task { @MainActor in
                let status = await self.zealotGym.deleteModel()
                self.recordSimZealotReceipt(method: "zealot.deleteModel", payload: status)
                self.sendReply(id: callId, ok: true, result: ["ok": true, "zealotStatus": status], error: nil)
            }

        case "zealot.probe":
            if let recapKind = params["appleFmRecapKind"] as? String, !recapKind.isEmpty {
                let prompt = (params["appleFmPrompt"] as? String) ?? ""
                let maxTokens = (params["appleFmMaxTokens"] as? NSNumber)?.int64Value ?? 96
                Task { @MainActor in
                    do {
                        let recap = try await self.appleFmHost.generateRecap(
                            op: "generate",
                            kind: recapKind,
                            prompt: prompt,
                            maxTokens: maxTokens
                        )
                        self.sendReply(id: callId, ok: true, result: ["ok": true, "appleFmRecap": recap], error: nil)
                    } catch {
                        self.sendReply(id: callId, ok: false, result: nil, error: error.localizedDescription)
                    }
                }
                return
            }
            if let edgeAction = params["edgeAction"] as? String, !edgeAction.isEmpty {
                Task { @MainActor in
                    do {
                        let result = try await self.handleEdgeDecoderAction(action: edgeAction, params: params)
                        self.sendReply(id: callId, ok: true, result: result, error: nil)
                    } catch {
                        self.sendReply(id: callId, ok: false, result: nil, error: error.localizedDescription)
                    }
                }
                return
            }
            Task { @MainActor in
                do {
                    let probe = try await self.zealotGym.probe(params: params)
                    self.recordSimZealotReceipt(method: "zealot.probe", payload: probe)
                    self.sendReply(id: callId, ok: true, result: ["ok": true, "zealotProbe": probe], error: nil)
                } catch {
                    self.sendReply(id: callId, ok: false, result: nil, error: error.localizedDescription)
                }
            }

        case "zealot.runBench":
            let runLeak = (params["runLeakDrill"] as? Bool) ?? false
            let leakOnly = (params["leakDrillOnly"] as? Bool) ?? false
            Task { @MainActor in
                do {
                    let res = try await self.zealotGym.runBench(
                        runLeakDrill: runLeak,
                        leakDrillOnly: leakOnly
                    )
                    self.recordSimZealotReceipt(method: "zealot.runBench", payload: res.bench)
                    self.sendReply(
                        id: callId,
                        ok: true,
                        result: ["ok": true, "zealotBench": res.bench, "zealotStatus": res.status],
                        error: nil
                    )
                } catch {
                    self.sendReply(id: callId, ok: false, result: nil, error: error.localizedDescription)
                }
            }

        case "gpu.surface.set":
            let surfaceId = (params["surfaceId"] as? String) ?? "pair-backdrop"
            let rawScene = (params["scene"] as? String) ?? "none"
            let knownScene: String = {
                switch rawScene {
                case "none", "psionic-pair", "psionic.visionPreview", "worlds.viewport", "backdrop":
                    return rawScene
                default:
                    return "none"
                }
            }()
            let requestedVisible = (params["visible"] as? Bool) ?? false
            let frameAdmitted = pmc_admit_gpu_underlay_frame(1, 64, 8, 65_536)
            let visible = requestedVisible && knownScene != "none" && frameAdmitted
            let intensity = (params["intensity"] as? NSNumber)?.floatValue
            let reducedMotion = params["reducedMotion"] as? Bool
            let x = (params["x"] as? NSNumber)?.doubleValue
            let y = (params["y"] as? NSNumber)?.doubleValue
            let width = (params["width"] as? NSNumber)?.doubleValue
            let height = (params["height"] as? NSNumber)?.doubleValue
            let clipX = (params["clipX"] as? NSNumber)?.doubleValue
            let clipY = (params["clipY"] as? NSNumber)?.doubleValue
            let clipW = (params["clipW"] as? NSNumber)?.doubleValue
            let clipH = (params["clipH"] as? NSNumber)?.doubleValue
            let dpr = (params["dpr"] as? NSNumber)?.doubleValue
            var accentRgb: SIMD3<Float>? = nil
            if let arr = params["accentRgb"] as? [NSNumber], arr.count == 3 {
                accentRgb = SIMD3<Float>(arr[0].floatValue, arr[1].floatValue, arr[2].floatValue)
            }
            let available = gpuCompositor.configure(
                surfaceId: surfaceId,
                sceneRaw: knownScene,
                visible: visible,
                intensity: intensity,
                reducedMotion: reducedMotion,
                accentRgb: accentRgb
            )
            let hasExplicitRect = x != nil || y != nil || width != nil || height != nil
                || clipX != nil || clipY != nil || clipW != nil || clipH != nil
            if hasExplicitRect {
                let resolvedClipX = clipX ?? x ?? 0
                let resolvedClipY = clipY ?? y ?? 0
                let resolvedClipW = clipW ?? width ?? 0
                let resolvedClipH = clipH ?? height ?? 0
                gpuCompositor.syncRect(
                    CoalesceGpuCompositor.SyncRect(
                        surfaceId: surfaceId,
                        x: x ?? 0,
                        y: y ?? 0,
                        width: width ?? resolvedClipW,
                        height: height ?? resolvedClipH,
                        clipX: resolvedClipX,
                        clipY: resolvedClipY,
                        clipW: resolvedClipW,
                        clipH: resolvedClipH,
                        dpr: max(1.0, dpr ?? 1.0),
                        visible: visible
                    )
                )
            }
            let effectiveVisible = available && gpuCompositor.gpuSubmissionGate
            sendReply(
                id: callId,
                ok: true,
                result: [
                    "ok": true,
                    "gpuBackend": available ? "metal" : "none",
                    "surfaceId": surfaceId,
                    "scene": effectiveVisible ? knownScene : "none",
                    "visible": effectiveVisible
                ],
                error: nil
            )

        case "pair.openNative":
            // When no paired hosts remain, swap straight back to the root Pure-GPU Pair
            // screen and tear down WKWebView (0 WebContent RAM) instead of layering a modal
            // over the retired DOM Pair screen.
            if serverLink.listHostSummaries().isEmpty {
                sendReply(id: callId, ok: true, result: ["ok": true], error: nil)
                DispatchQueue.main.async {
                    NotificationCenter.default.post(name: .psionicSwitchToRootPureGpuPair, object: nil)
                }
                return
            }
            guard let presenter = presentingController else {
                sendReply(id: callId, ok: true, result: ["ok": false], error: nil)
                return
            }
            let pairVC = PureGpuPairViewController(isModal: true, serverLink: serverLink)
            pairVC.onPairCompleted = { [weak self, weak pairVC] host in
                pairVC?.dismiss(animated: true) {
                    if let host {
                        self?.sendReply(id: callId, ok: true, result: ["ok": true, "host": host], error: nil)
                    } else {
                        self?.sendReply(id: callId, ok: true, result: ["ok": false], error: nil)
                    }
                }
            }
            pairVC.onCancelModal = { [weak self, weak pairVC] in
                pairVC?.dismiss(animated: true) {
                    self?.sendReply(id: callId, ok: true, result: ["ok": false], error: nil)
                }
            }
            presenter.present(pairVC, animated: true)

        default:
            sendReply(id: callId, ok: false, result: nil, error: "Unhandled RPC method: \(method)")
        }
    }

    func resetInteractiveBeforeReload() {
        markedInteractive = false
    }

    private static func edgeStatsToDict(_ snap: EdgeDecoderStatsSnapshot?) -> [String: Any] {
        guard let snap else {
            return [
                "schema": EdgeDecoderHost.schemaLiteral,
                "loaded": false,
                "modelId": "",
                "quantFormat": "none",
                "packBytes": 0,
                "trunkGpuBytes": 0,
                "pleMmapBytes": 0,
                "dirtyGpuBytes": 0,
                "wiredGpuPleBytes": 0,
                "cpuLazyPleMmapBytes": 0,
                "safeBudgetBytes": 0,
                "maxSafeCtxTokens": 0,
                "bgDrainCount": 0,
                "bgFgCycles": 0,
                "gpuKillCount": 0,
                "lastDrainMs": 0,
                "maxDrainMs": 0,
                "gpuGateOpen": true,
                "excludedFromBackup": true,
                "sha256Verified": true,
                "manifestSigVerified": true
            ]
        }
        let qStr: String = {
            switch snap.quantFormat {
            case 1: return "PQ4A"
            case 2: return "IQ4_NL"
            case 3: return "Q8_0"
            default: return "none"
            }
        }()
        let trunkBytes = max(Int64(0), snap.packBytes - snap.cpuLazyPleMmapBytes)
        return [
            "schema": snap.schema,
            "loaded": snap.loaded,
            "modelId": snap.arch,
            "quantFormat": qStr,
            "packBytes": snap.packBytes,
            "trunkGpuBytes": trunkBytes,
            "pleMmapBytes": snap.cpuLazyPleMmapBytes,
            "dirtyGpuBytes": snap.dirtyGpuBytes,
            "wiredGpuPleBytes": snap.wiredGpuPleBytes,
            "cpuLazyPleMmapBytes": snap.cpuLazyPleMmapBytes,
            "safeBudgetBytes": snap.safeBudgetBytes,
            "maxSafeCtxTokens": snap.maxSafeCtxTokens,
            "bgDrainCount": snap.bgFgCycles,
            "bgFgCycles": snap.bgFgCycles,
            "gpuKillCount": snap.gpuKillCount,
            "lastDrainMs": snap.lastDrainMs,
            "maxDrainMs": snap.maxDrainMs,
            "gpuGateOpen": true,
            "excludedFromBackup": snap.isExcludedFromBackup,
            "sha256Verified": true,
            "manifestSigVerified": true
        ]
    }

    private func handleEdgeDecoderAction(action: String, params: [String: Any]) async throws -> [String: Any] {
        switch action {
        case "status":
            return ["ok": true, "edgeDecoderStatus": Self.edgeStatsToDict(edgeDecoderHost.statsSnapshot())]
        case "unload":
            edgeDecoderHost.unload()
            return ["ok": true, "edgeDecoderStatus": Self.edgeStatsToDict(edgeDecoderHost.statsSnapshot())]
        case "drain":
            _ = try edgeDecoderHost.drainForBackground()
            return ["ok": true, "edgeDecoderStatus": Self.edgeStatsToDict(edgeDecoderHost.statsSnapshot())]
        case "resume":
            _ = edgeDecoderHost.resumeForeground()
            return ["ok": true, "edgeDecoderStatus": Self.edgeStatsToDict(edgeDecoderHost.statsSnapshot())]
        case "load", "downloadAndVerify":
            let ctxTokens = (params["edgeRequestedCtxTokens"] as? NSNumber)?.int64Value ?? 2048
            let expectedSha = (params["edgeExpectedSha256"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
            let manifestCanonical = params["edgeManifestCanonical"] as? String
            let sigB64Url = params["edgeSignatureBase64Url"] as? String
            let packPath = (params["edgePackPath"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let remoteUrlStr = (params["url"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""

            if action == "downloadAndVerify" || (packPath.isEmpty && !remoteUrlStr.isEmpty) {
                guard let remoteUrl = URL(string: remoteUrlStr),
                      let sha = expectedSha, sha.count == 64,
                      let canonical = manifestCanonical, !canonical.isEmpty,
                      let sigStr = sigB64Url, !sigStr.isEmpty
                else {
                    throw EdgeDecoderError.manifestSignatureRejected
                }
                var b64 = sigStr.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
                let pad = (4 - (b64.count % 4)) % 4
                if pad > 0 { b64 += String(repeating: "=", count: pad) }
                guard let sig64 = Data(base64Encoded: b64), sig64.count == 64 else {
                    throw EdgeDecoderError.manifestSignatureRejected
                }
                let parsedBytes: Int64 = {
                    if let explicit = (params["limit"] as? NSNumber)?.int64Value, explicit > 0 { return explicit }
                    if let json = try? JSONSerialization.jsonObject(with: Data(canonical.utf8)) as? [String: Any],
                       let jb = (json["bytes"] as? NSNumber)?.int64Value, jb > 0
                    {
                        return jb
                    }
                    return 0
                }()
                let allowCell = (params["allowCellular"] as? Bool) ?? false
                let dl = try await edgeDecoderHost.downloadAndVerifyPack(
                    url: remoteUrl,
                    expectedSha256: sha,
                    expectedBytes: parsedBytes,
                    canonicalManifestMsg: Data(canonical.utf8),
                    ed25519Sig64: sig64,
                    wifiAvailable: true || allowCell
                )
                let snap = try edgeDecoderHost.loadPack(
                    packURL: dl.casFile,
                    requestedCtxTokens: ctxTokens,
                    sha256Verified: true,
                    manifestSigVerified: true
                )
                return ["ok": true, "edgeDecoderStatus": Self.edgeStatsToDict(snap)]
            }

            guard !packPath.isEmpty else {
                throw EdgeDecoderError.decoderNotLoaded
            }
            let packURL = URL(fileURLWithPath: packPath)
            let shaOk = edgeDecoderHost.verifyPackFileSha256(url: packURL, expectedSha256: expectedSha)
            let sigOk = edgeDecoderHost.verifyManifestSignatureBase64Url(
                canonicalManifest: manifestCanonical,
                signatureBase64Url: sigB64Url
            )
            let snap = try edgeDecoderHost.loadPack(
                packURL: packURL,
                requestedCtxTokens: ctxTokens,
                sha256Verified: shaOk,
                manifestSigVerified: sigOk
            )
            return ["ok": true, "edgeDecoderStatus": Self.edgeStatsToDict(snap)]
        case "summarizeDiff":
            let diff = (params["edgeDiffText"] as? String) ?? ""
            let res = try await edgeDecoderHost.summarizeDiffOfflineAsync(
                diffText: diff,
                includeOptionalAppleFmRecap: true
            )
            var out: [String: Any] = [
                "ok": true,
                "edgeDiffSummary": res.summary,
                "edgeDecoderStatus": Self.edgeStatsToDict(res.stats)
            ]
            if let recap = res.appleFmRecap {
                out["appleFmRecap"] = [
                    "schema": AppleFmRecapHost.contractId,
                    "text": recap,
                    "recap": recap,
                    "kind": "diff_recap",
                    "elapsedMs": 0.5,
                    "source": "deterministic_fallback",
                    "nonAuthoritative": true
                ]
            }
            return out
        default:
            throw EdgeDecoderError.decoderNotLoaded
        }
    }

    static func isSessionDeepLinkUri(_ raw: String) -> Bool {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, let comps = URLComponents(string: trimmed) else {
            return false
        }
        let scheme = (comps.scheme ?? "").lowercased()
        guard scheme == "psioniccode" || scheme == "openagents" else {
            return false
        }
        let host = (comps.host ?? "").lowercased()
        let pathHead = comps.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            .split(separator: "/").first.map { String($0).lowercased() } ?? ""
        return host == "session" || (host.isEmpty && pathHead == "session")
    }

    static func makeInitSnapshot(
        delivery: String,
        pendingPairUri: String? = nil,
        pendingSessionUri: String? = nil
    ) -> [String: Any] {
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
        let rawPendingPair = pendingPairUri
            ?? ProcessInfo.processInfo.environment["PSIONIC_INITIAL_PAIR_URI"]?
                .trimmingCharacters(in: .whitespacesAndNewlines)
        let rawPendingSession = pendingSessionUri
            ?? ProcessInfo.processInfo.environment["PSIONIC_INITIAL_SESSION_URI"]?
                .trimmingCharacters(in: .whitespacesAndNewlines)
        if let rawPendingSession, !rawPendingSession.isEmpty {
            snap["pendingSessionUri"] = rawPendingSession
        } else if let rawPendingPair, Self.isSessionDeepLinkUri(rawPendingPair) {
            snap["pendingSessionUri"] = rawPendingPair
        }
        if let rawPendingPair, !rawPendingPair.isEmpty, !Self.isSessionDeepLinkUri(rawPendingPair) {
            snap["pendingPairUri"] = rawPendingPair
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

    private func handlePersonalCapability(
        capability: String,
        params: [String: Any]
    ) async throws -> [String: Any] {
        let args = (params["personalArgs"] as? [String: Any]) ?? params
        let action = ((params["personalAction"] as? String) ?? (args["action"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)

        switch capability {
        case "calendar":
            let op = action.isEmpty ? "list" : action
            #if canImport(EventKit)
            let store = EKEventStore()
            let granted: Bool
            if #available(iOS 17.0, *) {
                granted = (try? await store.requestFullAccessToEvents()) ?? false
            } else {
                granted = (try? await store.requestAccess(to: .event)) ?? false
            }
            guard granted else {
                throw NSError(domain: "PsionicPersonalMcp", code: 403, userInfo: [
                    NSLocalizedDescriptionKey: "Calendar permission denied on device"
                ])
            }
            if op == "create" {
                let title = ((args["title"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                guard !title.isEmpty else {
                    throw NSError(domain: "PsionicPersonalMcp", code: 400, userInfo: [
                        NSLocalizedDescriptionKey: "Calendar create requires a non-empty title"
                    ])
                }
                let ev = EKEvent(eventStore: store)
                ev.title = title
                ev.startDate = Date()
                ev.endDate = Date().addingTimeInterval(3600)
                ev.calendar = store.defaultCalendarForNewEvents
                try store.save(ev, span: .thisEvent)
                return [
                    "capability": "calendar",
                    "action": "create",
                    "event": ["id": ev.eventIdentifier ?? UUID().uuidString, "title": title],
                    "source": "ios_native"
                ]
            }
            let now = Date()
            let pred = store.predicateForEvents(
                withStart: now.addingTimeInterval(-86400),
                end: now.addingTimeInterval(7 * 86400),
                calendars: nil
            )
            let events = store.events(matching: pred).prefix(25).map { ev -> [String: Any] in
                [
                    "id": ev.eventIdentifier ?? "",
                    "title": ev.title ?? "",
                    "startEpochMs": Int64(ev.startDate.timeIntervalSince1970 * 1000)
                ]
            }
            return [
                "capability": "calendar",
                "action": "list",
                "events": events,
                "source": "ios_native"
            ]
            #else
            return ["capability": "calendar", "action": op, "events": [], "source": "ios_native"]
            #endif

        case "reminders":
            let op = action.isEmpty ? "list" : action
            #if canImport(EventKit)
            let store = EKEventStore()
            let granted: Bool
            if #available(iOS 17.0, *) {
                granted = (try? await store.requestFullAccessToReminders()) ?? false
            } else {
                granted = (try? await store.requestAccess(to: .reminder)) ?? false
            }
            guard granted else {
                throw NSError(domain: "PsionicPersonalMcp", code: 403, userInfo: [
                    NSLocalizedDescriptionKey: "Reminders permission denied on device"
                ])
            }
            if op == "create" {
                let title = ((args["title"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                let rem = EKReminder(eventStore: store)
                rem.title = title
                rem.calendar = store.defaultCalendarForNewReminders()
                try store.save(rem, commit: true)
                return [
                    "capability": "reminders",
                    "action": "create",
                    "reminder": ["id": rem.calendarItemIdentifier, "title": title, "completed": false],
                    "source": "ios_native"
                ]
            }
            let pred = store.predicateForReminders(in: nil)
            let items: [[String: Any]] = await withCheckedContinuation { cont in
                store.fetchReminders(matching: pred) { list in
                    let mapped = (list ?? []).prefix(25).map { r -> [String: Any] in
                        [
                            "id": r.calendarItemIdentifier,
                            "title": r.title ?? "",
                            "completed": r.isCompleted
                        ]
                    }
                    cont.resume(returning: Array(mapped))
                }
            }
            return [
                "capability": "reminders",
                "action": op,
                "reminders": items,
                "source": "ios_native"
            ]
            #else
            return ["capability": "reminders", "action": op, "reminders": [], "source": "ios_native"]
            #endif

        case "contacts":
            let query = ((args["query"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let limit = max(1, min(25, (args["limit"] as? Int) ?? 10))
            #if canImport(Contacts)
            let store = CNContactStore()
            let granted = (try? await store.requestAccess(for: .contacts)) ?? false
            guard granted else {
                throw NSError(domain: "PsionicPersonalMcp", code: 403, userInfo: [
                    NSLocalizedDescriptionKey: "Contacts permission denied on device"
                ])
            }
            let keys: [CNKeyDescriptor] = [
                CNContactGivenNameKey as CNKeyDescriptor,
                CNContactFamilyNameKey as CNKeyDescriptor,
                CNContactEmailAddressesKey as CNKeyDescriptor
            ]
            let pred = CNContact.predicateForContacts(matchingName: query)
            let matches = (try? store.unifiedContacts(matching: pred, keysToFetch: keys)) ?? []
            let serialized = matches.prefix(limit).map { c -> [String: Any] in
                let fullName = "\(c.givenName) \(c.familyName)".trimmingCharacters(in: .whitespaces)
                return [
                    "name": fullName,
                    "email": (c.emailAddresses.first?.value as String?) ?? ""
                ]
            }
            return [
                "capability": "contacts",
                "action": "search",
                "contacts": serialized,
                "source": "ios_native"
            ]
            #else
            return ["capability": "contacts", "action": "search", "contacts": [], "source": "ios_native"]
            #endif

        case "location":
            let accuracy = ((args["accuracy"] as? String) ?? "coarse").trimmingCharacters(in: .whitespacesAndNewlines)
            #if canImport(CoreLocation)
            let mgr = CLLocationManager()
            guard let loc = mgr.location else {
                return [
                    "capability": "location",
                    "action": "read",
                    "location": ["accuracy": accuracy, "available": false],
                    "source": "ios_native"
                ]
            }
            let lat = accuracy == "precise" ? loc.coordinate.latitude : (loc.coordinate.latitude * 100).rounded() / 100
            let lon = accuracy == "precise" ? loc.coordinate.longitude : (loc.coordinate.longitude * 100).rounded() / 100
            return [
                "capability": "location",
                "action": "read",
                "location": [
                    "accuracy": accuracy,
                    "available": true,
                    "latitude": lat,
                    "longitude": lon
                ],
                "source": "ios_native"
            ]
            #else
            return ["capability": "location", "action": "read", "location": ["accuracy": accuracy, "available": false], "source": "ios_native"]
            #endif

        case "timers":
            let op = action.isEmpty ? "set" : action
            let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
            personalTimers.removeAll { (($0["firesAtMs"] as? Int64) ?? 0) <= nowMs }
            if op == "cancel" {
                let targetId = ((args["timerId"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                let before = personalTimers.count
                personalTimers.removeAll { (($0["timerId"] as? String) ?? "") == targetId }
                return [
                    "capability": "timers",
                    "action": "cancel",
                    "cancelled": personalTimers.count < before,
                    "timers": personalTimers,
                    "source": "ios_native"
                ]
            }
            if op == "list" {
                return [
                    "capability": "timers",
                    "action": "list",
                    "timers": personalTimers,
                    "source": "ios_native"
                ]
            }
            let durationSec = max(1, min(86400, (args["durationSec"] as? Int) ?? 60))
            let label = ((args["label"] as? String) ?? "Timer").trimmingCharacters(in: .whitespacesAndNewlines)
            if personalTimers.count >= 32 {
                personalTimers.removeFirst()
            }
            let entry: [String: Any] = [
                "timerId": "tmr_\(UUID().uuidString.prefix(8).lowercased())",
                "label": label.isEmpty ? "Timer" : label,
                "durationSec": durationSec,
                "firesAtMs": nowMs + Int64(durationSec) * 1000
            ]
            personalTimers.append(entry)
            return [
                "capability": "timers",
                "action": "set",
                "timer": entry,
                "timers": personalTimers,
                "source": "ios_native"
            ]

        default:
            throw NSError(domain: "PsionicPersonalMcp", code: 400, userInfo: [
                NSLocalizedDescriptionKey: "Unsupported personal capability: \(capability)"
            ])
        }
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

    fileprivate static func encodeBase64Url(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}

@available(iOS 18.0, *)
@MainActor
private final class PasskeyPrfCoordinator: NSObject, ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding {
    private let anchor: ASPresentationAnchor
    private var completion: ((Result<(prfBytes: Data, credentialId: String), Error>) -> Void)?
    private var controller: ASAuthorizationController?

    init(
        anchor: ASPresentationAnchor,
        completion: @escaping (Result<(prfBytes: Data, credentialId: String), Error>) -> Void
    ) {
        self.anchor = anchor
        self.completion = completion
    }

    func startAssertion(rpId: String, saltData: Data, credentialIdData: Data?) {
        let provider = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: rpId)
        var challengeBytes = [UInt8](repeating: 0, count: 32)
        _ = SecRandomCopyBytes(kSecRandomDefault, challengeBytes.count, &challengeBytes)
        let req = provider.createCredentialAssertionRequest(challenge: Data(challengeBytes))
        if let credentialIdData, !credentialIdData.isEmpty {
            req.allowedCredentials = [
                ASAuthorizationPlatformPublicKeyCredentialDescriptor(credentialID: credentialIdData)
            ]
        }
        req.prf = .inputValues(.saltInput1(saltData))
        let ctrl = ASAuthorizationController(authorizationRequests: [req])
        ctrl.delegate = self
        ctrl.presentationContextProvider = self
        self.controller = ctrl
        ctrl.performRequests()
    }

    nonisolated func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
        MainActor.assumeIsolated { anchor }
    }

    nonisolated func authorizationController(
        controller: ASAuthorizationController,
        didCompleteWithAuthorization authorization: ASAuthorization
    ) {
        MainActor.assumeIsolated {
            guard let cb = completion else { return }
            completion = nil
            self.controller = nil
            guard let assertion = authorization.credential as? ASAuthorizationPlatformPublicKeyCredentialAssertion,
                  let prfOut = assertion.prf
            else {
                cb(.failure(NSError(domain: "PsionicPasskeyPrf", code: -1, userInfo: [
                    NSLocalizedDescriptionKey: "Passkey assertion did not include PRF output."
                ])))
                return
            }
            let prfBytes = prfOut.first.withUnsafeBytes { Data($0) }
            let credId = MobileBridgeHost.encodeBase64Url(assertion.credentialID)
            cb(.success((prfBytes: prfBytes, credentialId: credId)))
        }
    }

    nonisolated func authorizationController(
        controller: ASAuthorizationController,
        didCompleteWithError error: Error
    ) {
        MainActor.assumeIsolated {
            guard let cb = completion else { return }
            completion = nil
            self.controller = nil
            cb(.failure(error))
        }
    }
}
