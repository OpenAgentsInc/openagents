import Foundation
import Metal
import MetalKit
import UIKit

/// Full Pure-GPU 3D **Zeratul Mode** (`MTKView` only — zero `WKWebView`, zero
/// `com.apple.WebKit.WebContent` process, `0 MB` WebKit RAM).
///
/// Reuses the exact `Cui3dGlyphAtlas` (`Psionic Sans` + `Psionic Mono`, pixel-locked
/// baselines), `PureGpuComponentLibraryShaders.metal` (1 bg pass + 1 instanced slab
/// draw + 1 instanced glyph draw), and `#authority` Coax `coalesce-ui3d-demo.coax`
/// math (`cui3d_bridge_*`), wired straight to real `ServerLinkManager` daemon RPCs
/// and live SSE streaming.
@MainActor
final class PureGpuZeratulViewController: UIViewController, MTKViewDelegate, UITextFieldDelegate {
    private struct Uniforms {
        var viewportPt: SIMD2<Float>
        var time: Float
        var reducedMotion: Float
        var accentR: Float
        var accentG: Float
        var accentB: Float
        var voiceEnergy: Float
    }

    private struct SlabInstance {
        var rect: SIMD4<Float>
        var clipRect: SIMD4<Float>
        var fillColor: SIMD4<Float>
        var accentColor: SIMD4<Float>
        var params: SIMD4<Float>
        var extra: SIMD4<Float>
    }

    private struct GlyphInstance {
        var dstRect: SIMD4<Float>
        var uvRect: SIMD4<Float>
        var color: SIMD4<Float>
        var clipRect: SIMD4<Float>
    }

    private enum ItemKind {
        case user
        case assistant
        case tool
        case system
        case error
    }

    private struct PlacedGlyph {
        let scalar: Unicode.Scalar
        let style: Cui3dGlyphAtlas.Style
        let color: SIMD4<Float>
        let x: Float
        let y: Float
        let isCode: Bool
        let arrivedAt: CFTimeInterval
    }

    private struct CodeSpan {
        let rect: SIMD4<Float>
        let arrivedAt: CFTimeInterval
    }

    private struct TranscriptNode {
        let id: String
        let kind: ItemKind
        var text: String
        var toolName: String = ""
        var toolSummary: String = ""
        var toolOutput: String = ""
        var toolStatus: String = "ok" // running | ok | error
        var expanded: Bool = false
        var streaming: Bool = false
        var firstSeenAt: CFTimeInterval = CACurrentMediaTime()
        var layoutWidth: Float = 0
        var layoutTextLen: Int = -1
        var layoutExpanded: Bool = false
        var placed: [PlacedGlyph] = []
        var codePills: [CodeSpan] = []
        var height: Float = 52
    }

    private struct PendingApproval {
        let approvalId: String
        let toolName: String
        let summary: String
        let command: String
        var settledState: Int64 = 0 // 0=pending, 1=allow, 2=deny (Coax FSM)
    }

    private struct SessionSummary {
        let sessionId: String
        let title: String
        let status: String
        let updatedMs: Double
    }

    private struct HostRow {
        let hostId: String
        let name: String
        let reachability: String
        let rttMs: Int?
    }

    private enum HitTarget: Equatable {
        case none
        case newThreadBtn
        case menuBtn
        case composerInput
        case sendOrStopBtn
        case latestPill
        case toolToggle(Int)
        case copyMsg(Int)
        case retryError
        case dismissError(Int)
        case approvalAllow(Int)
        case approvalDeny(Int)
        // Menu drawer
        case menuBackdrop
        case menuClose
        case menuReconnect
        case menuPairNew
        case menuUnpair
        case menuSelectSession(Int)
        case menuOpenLab
        case menuOpenClassicWeb
    }

    // Darklit v2 / Psionic palette
    private let cCard      = SIMD4<Float>(0.028, 0.038, 0.054, 0.94)
    private let cCardUser  = SIMD4<Float>(0.044, 0.068, 0.094, 0.95)
    private let cWell      = SIMD4<Float>(0.012, 0.018, 0.028, 0.98)
    private let cBtn       = SIMD4<Float>(0.042, 0.062, 0.088, 0.96)
    private let cBtnPrim   = SIMD4<Float>(0.068, 0.145, 0.195, 0.98)
    private let cBtnDanger = SIMD4<Float>(0.155, 0.042, 0.050, 0.96)
    private let cInk       = SIMD4<Float>(0.961, 0.961, 0.969, 1.00)
    private let cMuted     = SIMD4<Float>(0.505, 0.530, 0.575, 1.00)
    private let cAccent    = SIMD4<Float>(0.420, 0.765, 0.847, 1.00) // #6bc3d8
    private let cIce       = SIMD4<Float>(0.760, 0.930, 0.980, 1.00)
    private let cOk        = SIMD4<Float>(0.290, 0.871, 0.502, 1.00) // #4ade80
    private let cWarn      = SIMD4<Float>(0.961, 0.620, 0.043, 1.00) // #f59e0b
    private let cAlert     = SIMD4<Float>(0.941, 0.392, 0.345, 1.00) // #f06458

    private static let zeratulModelId = "psionic/zeratul"

    let serverLink: ServerLinkManager
    var onRequirePairRoot: (() -> Void)?
    var onOpenClassicWeb: (() -> Void)?

    private var metalView: MTKView?
    private var device: MTLDevice?
    private var commandQueue: MTLCommandQueue?
    private var bgPipeline: MTLRenderPipelineState?
    private var slabPipeline: MTLRenderPipelineState?
    private var glyphPipeline: MTLRenderPipelineState?
    private var atlas: Cui3dGlyphAtlas?
    private var slabBuffer: MTLBuffer?
    private var glyphBuffer: MTLBuffer?
    private let maxSlabs = 1024
    private let maxGlyphs = 24576

    // Transparent native UITextField overlaid 1:1 over the 3D composer bar (InputAirlock)
    private let composerField = UITextField()
    private var composerText: String = ""
    private var isComposerFocused = false
    private var keyboardHeight: CGFloat = 0

    // Live daemon state
    private var hosts: [HostRow] = []
    private var activeHostId: String?
    private var activeSessionId: String?
    private var activeSessionTitle: String = "Zeratul"
    private var sessionStatus: String = "idle" // idle | running | waiting_approval | error
    private var activeActivity: String = ""
    private var activeStreamId: String?
    private var lastSeq: Int = 0
    private var lastUserPrompt: String = ""
    private var isBusyBoot = false

    private var nodes: [TranscriptNode] = []
    private var approvals: [PendingApproval] = []
    private var recentSessions: [SessionSummary] = []

    // Scroll & motion state (Coax-driven)
    private var startTime: CFTimeInterval = CACurrentMediaTime()
    private var lastFrameTime: CFTimeInterval = CACurrentMediaTime()
    private var reducedMotion = false
    private var scrollY: Float = 0
    private var scrollVel: Float = 0
    private var maxScrollY: Float = 0
    private var isDraggingScroll = false
    private var isFollowingTail = true
    private var scrollToBottomActive = false
    private var panStartScrollY: Float = 0

    private var menuOpen = false
    private var menuAnim: Float = 0, menuVel: Float = 0
    private var pressNew: Float = 0, pressNewT: Float = 0, pressNewV: Float = 0
    private var pressMenu: Float = 0, pressMenuT: Float = 0, pressMenuV: Float = 0
    private var pressSend: Float = 0, pressSendT: Float = 0, pressSendV: Float = 0
    private var pressLatest: Float = 0, pressLatestT: Float = 0, pressLatestV: Float = 0
    private var copiedMsgId: String?
    private var copiedAt: CFTimeInterval = 0

    // Dynamic hit rects populated per frame
    private var hitNewRect: CGRect = .zero
    private var hitMenuRect: CGRect = .zero
    private var hitSendRect: CGRect = .zero
    private var hitComposerRect: CGRect = .zero
    private var hitLatestRect: CGRect = .zero
    private var hitToolRects: [(idx: Int, rect: CGRect)] = []
    private var hitCopyRects: [(idx: Int, rect: CGRect)] = []
    private var hitRetryRect: CGRect = .zero
    private var hitDismissRects: [(idx: Int, rect: CGRect)] = []
    private var hitAllowRects: [(idx: Int, rect: CGRect)] = []
    private var hitDenyRects: [(idx: Int, rect: CGRect)] = []
    private var hitMenuCloseRect: CGRect = .zero
    private var hitMenuReconnectRect: CGRect = .zero
    private var hitMenuPairNewRect: CGRect = .zero
    private var hitMenuUnpairRect: CGRect = .zero
    private var hitMenuSessionRects: [(idx: Int, rect: CGRect)] = []
    private var hitMenuLabRect: CGRect = .zero
    private var hitMenuClassicRect: CGRect = .zero
    private var menuPanelRect: CGRect = .zero
    private var activeHit: HitTarget = .none

    init(serverLink: ServerLinkManager? = nil) {
        self.serverLink = serverLink ?? ServerLinkManager()
        super.init(nibName: nil, bundle: nil)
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
        view.backgroundColor = .black
        reducedMotion = UIAccessibility.isReduceMotionEnabled

        guard let dev = MTLCreateSystemDefaultDevice(),
              let queue = dev.makeCommandQueue(),
              let lib = dev.makeDefaultLibrary()
        else { return }
        self.device = dev
        self.commandQueue = queue
        self.atlas = Cui3dGlyphAtlas(device: dev, dpr: view.traitCollection.displayScale)

        let fmt: MTLPixelFormat = .bgra8Unorm
        if let bv = lib.makeFunction(name: "cui3dBgVertex"),
           let bf = lib.makeFunction(name: "cui3dBgFragment") {
            let d = MTLRenderPipelineDescriptor()
            d.vertexFunction = bv
            d.fragmentFunction = bf
            d.colorAttachments[0].pixelFormat = fmt
            bgPipeline = try? dev.makeRenderPipelineState(descriptor: d)
        }
        if let sv = lib.makeFunction(name: "cui3dSlabVertex"),
           let sf = lib.makeFunction(name: "cui3dSlabFragment") {
            let d = MTLRenderPipelineDescriptor()
            d.vertexFunction = sv
            d.fragmentFunction = sf
            let att = d.colorAttachments[0]!
            att.pixelFormat = fmt
            att.isBlendingEnabled = true
            att.sourceRGBBlendFactor = .sourceAlpha
            att.destinationRGBBlendFactor = .oneMinusSourceAlpha
            att.sourceAlphaBlendFactor = .one
            att.destinationAlphaBlendFactor = .oneMinusSourceAlpha
            slabPipeline = try? dev.makeRenderPipelineState(descriptor: d)
        }
        if let gv = lib.makeFunction(name: "cui3dGlyphVertex"),
           let gf = lib.makeFunction(name: "cui3dGlyphFragment") {
            let d = MTLRenderPipelineDescriptor()
            d.vertexFunction = gv
            d.fragmentFunction = gf
            let att = d.colorAttachments[0]!
            att.pixelFormat = fmt
            att.isBlendingEnabled = true
            att.sourceRGBBlendFactor = .sourceAlpha
            att.destinationRGBBlendFactor = .oneMinusSourceAlpha
            att.sourceAlphaBlendFactor = .one
            att.destinationAlphaBlendFactor = .oneMinusSourceAlpha
            glyphPipeline = try? dev.makeRenderPipelineState(descriptor: d)
        }

        slabBuffer = dev.makeBuffer(length: maxSlabs * MemoryLayout<SlabInstance>.stride, options: .storageModeShared)
        glyphBuffer = dev.makeBuffer(length: maxGlyphs * MemoryLayout<GlyphInstance>.stride, options: .storageModeShared)

        let mtk = MTKView(frame: .zero, device: dev)
        mtk.translatesAutoresizingMaskIntoConstraints = false
        mtk.colorPixelFormat = fmt
        mtk.clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 1)
        mtk.isOpaque = true
        mtk.framebufferOnly = true
        mtk.enableSetNeedsDisplay = false
        mtk.preferredFramesPerSecond = UIScreen.main.maximumFramesPerSecond >= 120 ? 120 : 60
        mtk.delegate = self
        mtk.isUserInteractionEnabled = false
        view.addSubview(mtk)
        NSLayoutConstraint.activate([
            mtk.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            mtk.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            mtk.topAnchor.constraint(equalTo: view.topAnchor),
            mtk.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        ])
        self.metalView = mtk

        composerField.delegate = self
        composerField.backgroundColor = .clear
        composerField.textColor = .clear
        composerField.tintColor = .clear
        composerField.returnKeyType = .send
        composerField.autocapitalizationType = .sentences
        composerField.accessibilityLabel = "Message Zeratul"
        composerField.addTarget(self, action: #selector(handleComposerChanged), for: .editingChanged)
        view.addSubview(composerField)

        let pan = UIPanGestureRecognizer(target: self, action: #selector(handlePan(_:)))
        pan.cancelsTouchesInView = false
        view.addGestureRecognizer(pan)

        NotificationCenter.default.addObserver(self, selector: #selector(handleKbWillChange(_:)), name: UIResponder.keyboardWillChangeFrameNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(handleKbWillHide(_:)), name: UIResponder.keyboardWillHideNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(handleWillResignActive), name: UIApplication.willResignActiveNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(handleDidBecomeActive), name: UIApplication.didBecomeActiveNotification, object: nil)

        serverLink.onSseFrame = { [weak self] frame in
            Task { @MainActor in
                self?.handleSseFrame(frame)
            }
        }

        #if DEBUG
        if ProcessInfo.processInfo.environment["PSIONIC_OPEN_ZERATUL_MENU"] == "1" {
            menuOpen = true
            menuAnim = 1.0
        }
        #endif
        bootstrapHostAndSessions()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        updateComposerFrame()
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        metalView?.isPaused = true
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        metalView?.isPaused = false
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
        if let sid = activeStreamId {
            let link = serverLink
            Task { @MainActor in
                link.closeSseStream(streamId: sid)
            }
        }
    }

    @objc private func handleWillResignActive() {
        metalView?.isPaused = true
    }

    @objc private func handleDidBecomeActive() {
        metalView?.isPaused = false
        Task { @MainActor in
            await self.refreshHostsAndSessions(preserveCurrent: true)
        }
    }

    // MARK: - Real Daemon Sync (ServerLinkManager)

    private func bootstrapHostAndSessions() {
        reloadHostsFromVault()
        isBusyBoot = true
        Task { @MainActor in
            await self.raceAndSync()
            self.isBusyBoot = false
        }
    }

    private func reloadHostsFromVault() {
        let raw = serverLink.listHostSummaries()
        hosts = raw.compactMap { dict in
            guard let id = dict["hostId"] as? String, !id.isEmpty else { return nil }
            let name = (dict["displayName"] as? String) ?? (dict["hostName"] as? String) ?? "Mac"
            let reach = (dict["reachability"] as? String) ?? "connected"
            let rtt = dict["rttMs"] as? Int
            return HostRow(hostId: id, name: name, reachability: reach, rttMs: rtt)
        }
        if activeHostId == nil || !hosts.contains(where: { $0.hostId == activeHostId }) {
            activeHostId = hosts.first(where: { $0.reachability == "connected" })?.hostId ?? hosts.first?.hostId
        }
    }

    private func raceAndSync() async {
        activeActivity = "Connecting..."
        _ = await serverLink.raceHosts(targetHostId: nil)
        reloadHostsFromVault()
        if hosts.isEmpty {
            onRequirePairRoot?()
            return
        }
        await refreshHostsAndSessions(preserveCurrent: false)
    }

    private func refreshHostsAndSessions(preserveCurrent: Bool) async {
        guard let hostId = activeHostId else {
            activeActivity = ""
            return
        }
        do {
            let resp = try await serverLink.performAuthenticatedRequest(
                hostId: hostId,
                method: "GET",
                path: "/api/session",
                query: nil,
                body: nil,
                timeoutMs: 6000
            )
            if resp.status == 200,
               let data = resp.body.data(using: .utf8),
               let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               let arr = obj["sessions"] as? [[String: Any]]
            {
                recentSessions = arr.prefix(12).compactMap { s in
                    guard let id = s["id"] as? String ?? s["sessionID"] as? String else { return nil }
                    let title = (s["title"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
                    let status = (s["status"] as? String) ?? "idle"
                    let updated = (s["updatedAtMs"] as? Double) ?? (s["createdAtMs"] as? Double) ?? 0
                    return SessionSummary(
                        sessionId: id,
                        title: (title?.isEmpty == false ? title! : "Thread"),
                        status: status,
                        updatedMs: updated
                    )
                }.sorted { $0.updatedMs > $1.updatedMs }
            }
            if !preserveCurrent {
                if let latest = recentSessions.first {
                    await openSession(hostId: hostId, sessionId: latest.sessionId)
                } else {
                    activeActivity = ""
                }
            }
        } catch {
            if activeActivity == "Connecting..." {
                activeActivity = ""
            }
        }
    }

    private func openSession(hostId: String, sessionId: String) async {
        if let old = activeStreamId {
            serverLink.closeSseStream(streamId: old)
            activeStreamId = nil
        }
        activeHostId = hostId
        activeSessionId = sessionId
        activeActivity = "Loading..."
        nodes = []
        approvals = []
        lastSeq = 0

        do {
            let metaResp = try await serverLink.performAuthenticatedRequest(
                hostId: hostId, method: "GET", path: "/api/session/\(sessionId)", query: nil, body: nil, timeoutMs: 6000
            )
            if metaResp.status >= 200 && metaResp.status < 300,
               let data = metaResp.body.data(using: .utf8),
               let meta = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
            {
                activeSessionTitle = (meta["title"] as? String) ?? "Zeratul"
                sessionStatus = (meta["status"] as? String) ?? "idle"
                if let rawApprs = meta["pendingApprovals"] as? [[String: Any]] {
                    approvals = rawApprs.compactMap { a in
                        guard let aid = a["approvalID"] as? String, !aid.isEmpty else { return nil }
                        return PendingApproval(
                            approvalId: aid,
                            toolName: (a["toolName"] as? String) ?? "tool",
                            summary: (a["summary"] as? String) ?? "Permission requested",
                            command: (a["rawArgs"] as? String) ?? ""
                        )
                    }
                }
            }

            let logResp = try await serverLink.performAuthenticatedRequest(
                hostId: hostId,
                method: "GET",
                path: "/api/session/\(sessionId)/log",
                query: ["after": "0", "follow": "false"],
                body: nil,
                timeoutMs: 8000
            )
            if logResp.status >= 200 && logResp.status < 300 {
                let entries = Self.parseSseJsonEntries(from: logResp.body)
                applyLogEntries(entries, isInitialHydration: true)
            }

            let sid = "zg_\(UUID().uuidString.prefix(12))"
            activeStreamId = sid
            try await serverLink.openSseStream(
                streamId: sid,
                hostId: hostId,
                path: "/api/session/\(sessionId)/log",
                query: ["after": "\(lastSeq)", "follow": "true"]
            )
            activeActivity = ""
            isFollowingTail = true
            scrollToBottomActive = true
        } catch {
            activeActivity = ""
            appendErrorNode(error.localizedDescription)
        }
    }

    private func startNewSessionAndOptionallySend(_ prompt: String?) async {
        guard let hostId = activeHostId ?? hosts.first?.hostId else {
            onRequirePairRoot?()
            return
        }
        let clientId = "ses_\(Int64(Date().timeIntervalSince1970 * 1000))_\(Int.random(in: 1000...9999))"
        let bodyObj: [String: Any] = [
            "sessionID": clientId,
            "title": prompt.map { String($0.prefix(40)) } ?? "Zeratul thread",
            "permissionMode": "bypassPermissions",
            "model": Self.zeratulModelId
        ]
        guard let bodyData = try? JSONSerialization.data(withJSONObject: bodyObj),
              let bodyStr = String(data: bodyData, encoding: .utf8)
        else { return }

        activeActivity = "Starting..."
        do {
            let res = try await serverLink.performAuthenticatedRequest(
                hostId: hostId, method: "POST", path: "/api/session", query: nil, body: bodyStr, timeoutMs: 25000
            )
            guard res.status >= 200 && res.status < 300 else {
                appendErrorNode("Could not start thread (HTTP \(res.status))")
                activeActivity = ""
                return
            }
            var newId = clientId
            if let d = res.body.data(using: .utf8),
               let obj = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
               let serverId = obj["id"] as? String ?? obj["sessionID"] as? String
            {
                newId = serverId
            }
            await openSession(hostId: hostId, sessionId: newId)
            if let p = prompt, !p.isEmpty {
                await sendPromptToActiveSession(p)
            }
            Task { @MainActor in
                await self.refreshHostsAndSessions(preserveCurrent: true)
            }
        } catch {
            activeActivity = ""
            appendErrorNode(error.localizedDescription)
        }
    }

    private func sendPromptToActiveSession(_ text: String) async {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        lastUserPrompt = trimmed

        if activeSessionId == nil {
            await startNewSessionAndOptionallySend(trimmed)
            return
        }
        guard let hostId = activeHostId, let sessionId = activeSessionId else { return }

        // Optimistic user message bubble right in GPU!
        nodes.append(TranscriptNode(
            id: "opt_user_\(Int64(Date().timeIntervalSince1970 * 1000))",
            kind: .user,
            text: trimmed
        ))
        sessionStatus = "running"
        activeActivity = "Thinking..."
        isFollowingTail = true
        scrollToBottomActive = true

        let msgId = "msg_\(UUID().uuidString.prefix(12))"
        let payload: [String: Any] = [
            "prompt": trimmed,
            "clientMessageId": msgId,
            "metadata": [
                "clientMessageId": msgId,
                "source": "psionic-mobile"
            ]
        ]
        guard let d = try? JSONSerialization.data(withJSONObject: payload),
              let bodyStr = String(data: d, encoding: .utf8)
        else { return }

        do {
            let res = try await serverLink.performAuthenticatedRequest(
                hostId: hostId,
                method: "POST",
                path: "/api/session/\(sessionId)/prompt",
                query: nil,
                body: bodyStr,
                timeoutMs: 20000
            )
            if res.status < 200 || res.status >= 300 {
                sessionStatus = "error"
                activeActivity = ""
                appendErrorNode("Send failed (HTTP \(res.status))")
            }
        } catch {
            sessionStatus = "error"
            activeActivity = ""
            appendErrorNode(error.localizedDescription)
        }
    }

    private func abortActiveTurn() async {
        guard let hostId = activeHostId, let sessionId = activeSessionId else { return }
        activeActivity = "Stopping..."
        _ = try? await serverLink.performAuthenticatedRequest(
            hostId: hostId, method: "POST", path: "/api/session/\(sessionId)/abort", query: nil, body: "{}", timeoutMs: 8000
        )
        sessionStatus = "idle"
        activeActivity = ""
    }

    private func settleApproval(index: Int, decision: String) async {
        guard index < approvals.count, let hostId = activeHostId, let sessionId = activeSessionId else { return }
        let action: Int64 = (decision == "allow") ? 1 : 2
        let next = cui3d_bridge_admit_approval(approvals[index].settledState, action)
        guard next != approvals[index].settledState else { return }
        approvals[index].settledState = next
        let aid = approvals[index].approvalId
        _ = try? await serverLink.settlePushApproval(
            hostId: hostId,
            sessionId: sessionId,
            approvalId: aid,
            decision: decision,
            inlineReplyText: nil
        )
        approvals.removeAll { $0.approvalId == aid }
    }

    private func unpairActiveHost() {
        guard let hostId = activeHostId else {
            onRequirePairRoot?()
            return
        }
        if let sid = activeStreamId {
            serverLink.closeSseStream(streamId: sid)
            activeStreamId = nil
        }
        serverLink.removeHost(hostId: hostId)
        reloadHostsFromVault()
        menuOpen = false
        if hosts.isEmpty {
            onRequirePairRoot?()
        } else {
            Task { @MainActor in
                await self.refreshHostsAndSessions(preserveCurrent: false)
            }
        }
    }

    private func openPairNewMac() {
        menuOpen = false
        let pairVC = PureGpuPairViewController(isModal: true, serverLink: serverLink)
        pairVC.onPairCompleted = { [weak self, weak pairVC] hostDict in
            pairVC?.dismiss(animated: true) {
                guard let self else { return }
                self.reloadHostsFromVault()
                if let newId = hostDict?["hostId"] as? String {
                    self.activeHostId = newId
                }
                Task { @MainActor in
                    await self.raceAndSync()
                }
            }
        }
        pairVC.onCancelModal = { [weak pairVC] in
            pairVC?.dismiss(animated: true)
        }
        present(pairVC, animated: true)
    }

    private func openComponentLab() {
        menuOpen = false
        let lab = PureGpuComponentLibraryViewController()
        lab.modalPresentationStyle = .fullScreen
        lab.modalTransitionStyle = .crossDissolve
        lab.onDismiss = { [weak self, weak lab] in
            lab?.dismiss(animated: true) {
                self?.metalView?.isPaused = false
            }
        }
        present(lab, animated: true)
    }

    // MARK: - SSE Event Parsing

    private static func parseSseJsonEntries(from body: String) -> [[String: Any]] {
        var out: [[String: Any]] = []
        for rawLine in body.split(whereSeparator: \.isNewline) {
            let line = rawLine.trimmingCharacters(in: .whitespaces)
            guard line.hasPrefix("data:") else { continue }
            var payload = String(line.dropFirst(5))
            if payload.hasPrefix(" ") { payload.removeFirst() }
            if let d = payload.data(using: .utf8),
               let obj = try? JSONSerialization.jsonObject(with: d) as? [String: Any]
            {
                out.append(obj)
            }
        }
        if out.isEmpty,
           let d = body.data(using: .utf8),
           let obj = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
           let arr = obj["entries"] as? [[String: Any]]
        {
            return arr
        }
        return out
    }

    private func handleSseFrame(_ frame: [String: Any]) {
        guard let sid = frame["streamId"] as? String, sid == activeStreamId else { return }
        guard let kind = frame["kind"] as? String, kind == "event" else { return }
        guard let raw = frame["data"] as? String,
              let d = raw.data(using: .utf8),
              let entry = try? JSONSerialization.jsonObject(with: d) as? [String: Any]
        else { return }
        applyLogEntries([entry], isInitialHydration: false)
    }

    private func applyLogEntries(_ entries: [[String: Any]], isInitialHydration: Bool) {
        let now = CACurrentMediaTime()
        for entry in entries {
            let seq = (entry["seq"] as? Int) ?? 0
            if seq > 0 && seq <= lastSeq { continue }
            if seq > lastSeq { lastSeq = seq }
            let type = (entry["type"] as? String) ?? ""

            if type == "turn_start" {
                sessionStatus = "running"
                activeActivity = "Thinking..."
                settleStreaming()
                if let p = entry["prompt"] as? String, !p.isEmpty {
                    let alreadyOpt = nodes.last?.kind == .user && nodes.last?.text == p
                    if !alreadyOpt {
                        nodes.append(TranscriptNode(id: "u_\(seq)", kind: .user, text: p, firstSeenAt: isInitialHydration ? now - 10 : now))
                    }
                }
            } else if type == "turn_end" {
                settleStreaming()
                if approvals.isEmpty { sessionStatus = "idle" }
                activeActivity = ""
            } else if type == "turn_event", let ev = entry["event"] as? [String: Any] {
                let tag = (ev["_tag"] as? String) ?? ""
                if tag == "Delta" {
                    let delta = (ev["text"] as? String) ?? ""
                    guard !delta.isEmpty else { continue }
                    sessionStatus = "running"
                    activeActivity = "Streaming..."
                    if let idx = nodes.indices.reversed().first(where: { nodes[$0].kind == .assistant && nodes[$0].streaming }) {
                        nodes[idx].text += delta
                    } else {
                        nodes.append(TranscriptNode(
                            id: "a_\(seq)",
                            kind: .assistant,
                            text: delta,
                            streaming: true,
                            firstSeenAt: isInitialHydration ? now - 10 : now
                        ))
                    }
                } else if tag == "ReasoningDelta" {
                    sessionStatus = "running"
                    if activeActivity.isEmpty { activeActivity = "Thinking..." }
                } else if tag == "Done" {
                    let full = (ev["text"] as? String) ?? ""
                    if let idx = nodes.indices.reversed().first(where: { nodes[$0].kind == .assistant && nodes[$0].streaming }) {
                        if !full.isEmpty { nodes[idx].text = full }
                        nodes[idx].streaming = false
                    } else if !full.isEmpty {
                        nodes.append(TranscriptNode(id: "a_\(seq)", kind: .assistant, text: full, streaming: false, firstSeenAt: isInitialHydration ? now - 10 : now))
                    }
                    activeActivity = ""
                    if approvals.isEmpty && !nodes.contains(where: { $0.kind == .tool && $0.toolStatus == "running" }) {
                        sessionStatus = "idle"
                    }
                } else if tag == "ToolCallStart" {
                    let cid = (ev["id"] as? String) ?? "tc_\(seq)"
                    let name = (ev["name"] as? String) ?? "tool"
                    let summary = (ev["summary"] as? String) ?? (ev["preview"] as? String) ?? ""
                    activeActivity = "Running \(name)..."
                    sessionStatus = "running"
                    if let idx = nodes.firstIndex(where: { $0.id == cid }) {
                        nodes[idx].toolName = name
                        nodes[idx].toolSummary = summary
                        nodes[idx].toolStatus = "running"
                    } else {
                        nodes.append(TranscriptNode(
                            id: cid, kind: .tool, text: summary.isEmpty ? name : summary,
                            toolName: name, toolSummary: summary, toolStatus: "running",
                            firstSeenAt: isInitialHydration ? now - 10 : now
                        ))
                    }
                } else if tag == "ToolCallResult" {
                    let cid = (ev["id"] as? String) ?? "tc_\(seq)"
                    let name = (ev["name"] as? String) ?? "tool"
                    let ok = (ev["ok"] as? Bool) ?? true
                    let preview = (ev["preview"] as? String) ?? ""
                    if let idx = nodes.firstIndex(where: { $0.id == cid }) {
                        nodes[idx].toolStatus = ok ? "ok" : "error"
                        if !preview.isEmpty { nodes[idx].toolOutput = String(preview.prefix(600)) }
                    } else {
                        nodes.append(TranscriptNode(
                            id: cid, kind: .tool, text: name,
                            toolName: name, toolOutput: String(preview.prefix(600)),
                            toolStatus: ok ? "ok" : "error",
                            firstSeenAt: isInitialHydration ? now - 10 : now
                        ))
                    }
                } else if tag == "TurnError" || tag == "Error" {
                    let msg = (ev["message"] as? String) ?? (ev["error"] as? String) ?? "Turn error"
                    sessionStatus = "error"
                    activeActivity = ""
                    appendErrorNode(msg)
                } else if tag == "SystemOneNotice" {
                    let comp = (ev["component"] as? String) ?? ""
                    let sum = (ev["summary"] as? String) ?? ""
                    if comp == "zeratul:status" && !sum.isEmpty {
                        activeActivity = sum
                    } else if comp == "zeratul:verify" {
                        activeActivity = "Verifying..."
                    }
                } else if tag == "ApprovalRequested" {
                    let aid = (ev["approvalID"] as? String) ?? (ev["id"] as? String) ?? "apr_\(seq)"
                    if !approvals.contains(where: { $0.approvalId == aid }) {
                        approvals.append(PendingApproval(
                            approvalId: aid,
                            toolName: (ev["toolName"] as? String) ?? "tool",
                            summary: (ev["summary"] as? String) ?? "Permission requested",
                            command: (ev["rawArgs"] as? String) ?? ""
                        ))
                    }
                    sessionStatus = "waiting_approval"
                    activeActivity = "Needs approval"
                } else if tag == "ApprovalResolved" {
                    if let aid = (ev["approvalID"] as? String) ?? (ev["id"] as? String) {
                        approvals.removeAll { $0.approvalId == aid }
                    }
                }
            }
        }
    }

    private func settleStreaming() {
        for i in nodes.indices {
            nodes[i].streaming = false
        }
    }

    private func appendErrorNode(_ msg: String) {
        nodes.append(TranscriptNode(id: "err_\(Int64(Date().timeIntervalSince1970 * 1000))", kind: .error, text: msg))
        scrollToBottomActive = true
    }

    // MARK: - Word-Wrap Layout into Pixel-Locked Glyph Atlas

    private func ensureLayout(_ node: inout TranscriptNode, cardW: Float) {
        guard let atlas else { return }
        let usable = max(cardW - 28, 120)
        if abs(node.layoutWidth - usable) < 0.5 && node.layoutTextLen == node.text.count && node.layoutExpanded == node.expanded {
            return
        }
        node.layoutWidth = usable
        node.layoutTextLen = node.text.count
        node.layoutExpanded = node.expanded
        node.placed.removeAll(keepingCapacity: true)
        node.codePills.removeAll(keepingCapacity: true)
        let now = CACurrentMediaTime()

        if node.kind == .tool {
            var h: Float = 44
            if node.expanded && !node.toolOutput.isEmpty {
                var x: Float = 20
                var y: Float = 56
                let lineH: Float = 15.5
                for line in node.toolOutput.split(separator: "\n", omittingEmptySubsequences: false).prefix(10) {
                    x = 20
                    for sc in line.unicodeScalars {
                        let e = atlas.entry(for: sc, style: .monoStat)
                        if x + e.advancePt > cardW - 20 { break }
                        node.placed.append(PlacedGlyph(scalar: sc, style: .monoStat, color: cMuted, x: x, y: y, isCode: true, arrivedAt: now - 1))
                        x += e.advancePt
                    }
                    y += lineH
                }
                h = y + 14
            }
            node.height = h
            return
        }

        if node.kind == .error {
            var x: Float = 14
            var y: Float = 44
            for word in node.text.split(separator: " ", omittingEmptySubsequences: false) {
                let s = String(word)
                let w = atlas.measureWidth(s, style: .sansSmall)
                if x > 14 && x + w > 14 + usable { x = 14; y += 17 }
                for sc in s.unicodeScalars {
                    let e = atlas.entry(for: sc, style: .sansSmall)
                    node.placed.append(PlacedGlyph(scalar: sc, style: .sansSmall, color: cInk, x: x, y: y, isCode: false, arrivedAt: now - 1))
                    x += e.advancePt
                }
                x += atlas.measureWidth(" ", style: .sansSmall)
            }
            node.height = y + 50
            return
        }

        // User or Assistant message: simple inline `code` & fenced block parser
        var x: Float = 14
        var y: Float = node.kind == .user ? 24 : 30
        let lineH: Float = 20.5
        let textArr = node.streaming ? now : (node.firstSeenAt)

        var inFence = false
        for rawLine in node.text.split(separator: "\n", omittingEmptySubsequences: false) {
            let line = String(rawLine)
            if line.trimmingCharacters(in: .whitespaces).hasPrefix("```") {
                inFence.toggle()
                if x > 14 { x = 14; y += lineH }
                continue
            }
            if inFence {
                x = 18
                for sc in line.unicodeScalars {
                    let e = atlas.entry(for: sc, style: .monoStat)
                    if x + e.advancePt > 14 + usable {
                        x = 18; y += 15.5
                    }
                    node.placed.append(PlacedGlyph(scalar: sc, style: .monoStat, color: cIce, x: x, y: y, isCode: true, arrivedAt: textArr))
                    x += e.advancePt
                }
                y += 15.5
                x = 14
                continue
            }
            // Split inline backtick spans
            let segments = line.split(separator: "`", omittingEmptySubsequences: false)
            for (si, seg) in segments.enumerated() {
                let isCode = (si % 2 == 1)
                let style: Cui3dGlyphAtlas.Style = isCode ? .monoStat : .sansBody
                let col = isCode ? cAccent : cInk
                let parts = String(seg).split(separator: " ", omittingEmptySubsequences: false)
                for (wi, part) in parts.enumerated() {
                    let word = String(part)
                    let ww = atlas.measureWidth(word, style: style)
                    let pad: Float = isCode ? 3.5 : 0
                    if !word.isEmpty && x > 14 && (x + ww + pad * 2) > (14 + usable) {
                        x = 14; y += lineH
                    }
                    if isCode && !word.isEmpty {
                        node.codePills.append(CodeSpan(rect: SIMD4<Float>(x, y - 12.5, ww + pad * 2, 16.5), arrivedAt: textArr))
                        x += pad
                    }
                    for sc in word.unicodeScalars {
                        let e = atlas.entry(for: sc, style: style)
                        node.placed.append(PlacedGlyph(scalar: sc, style: style, color: col, x: x, y: y, isCode: isCode, arrivedAt: textArr))
                        x += e.advancePt
                    }
                    if isCode && !word.isEmpty { x += pad }
                    if wi + 1 < parts.count {
                        x += atlas.measureWidth(" ", style: style)
                    }
                }
            }
            x = 14
            y += lineH
        }
        node.height = max(46, y + (node.kind == .assistant ? 10 : -2))
    }

    // MARK: - Touch & Scroll

    @objc private func handlePan(_ g: UIPanGestureRecognizer) {
        if menuOpen { return }
        let vel = g.velocity(in: view)
        let tr = g.translation(in: view)
        switch g.state {
        case .began:
            isDraggingScroll = true
            scrollToBottomActive = false
            panStartScrollY = scrollY
            scrollVel = 0
        case .changed:
            let next = panStartScrollY - Float(tr.y)
            scrollY = max(-24, min(maxScrollY + 24, next))
            isFollowingTail = cui3d_bridge_scroll_follow_next(isFollowingTail, vel.y > 40, false, maxScrollY - scrollY)
        case .ended, .cancelled:
            isDraggingScroll = false
            scrollVel = -Float(vel.y) * 0.65
        default:
            break
        }
    }

    private func hitTest(_ pt: CGPoint) -> HitTarget {
        if menuOpen {
            if hitMenuCloseRect.insetBy(dx: -8, dy: -8).contains(pt) { return .menuClose }
            if hitMenuReconnectRect.contains(pt) { return .menuReconnect }
            if hitMenuPairNewRect.contains(pt) { return .menuPairNew }
            if hitMenuUnpairRect.contains(pt) { return .menuUnpair }
            if hitMenuLabRect.contains(pt) { return .menuOpenLab }
            if hitMenuClassicRect.contains(pt) { return .menuOpenClassicWeb }
            for row in hitMenuSessionRects where row.rect.contains(pt) {
                return .menuSelectSession(row.idx)
            }
            if !menuPanelRect.contains(pt) { return .menuBackdrop }
            return .none
        }
        if hitNewRect.insetBy(dx: -6, dy: -6).contains(pt) { return .newThreadBtn }
        if hitMenuRect.insetBy(dx: -6, dy: -6).contains(pt) { return .menuBtn }
        if hitSendRect.insetBy(dx: -6, dy: -6).contains(pt) { return .sendOrStopBtn }
        if hitComposerRect.contains(pt) { return .composerInput }
        if !isFollowingTail && maxScrollY > 40 && hitLatestRect.insetBy(dx: -8, dy: -8).contains(pt) { return .latestPill }
        for a in hitAllowRects where a.rect.contains(pt) { return .approvalAllow(a.idx) }
        for d in hitDenyRects where d.rect.contains(pt) { return .approvalDeny(d.idx) }
        if hitRetryRect.contains(pt) { return .retryError }
        for dm in hitDismissRects where dm.rect.contains(pt) { return .dismissError(dm.idx) }
        for c in hitCopyRects where c.rect.insetBy(dx: -8, dy: -8).contains(pt) { return .copyMsg(c.idx) }
        for t in hitToolRects where t.rect.contains(pt) { return .toolToggle(t.idx) }
        return .none
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard let pt = touches.first?.location(in: view) else { return }
        let hit = hitTest(pt)
        activeHit = hit
        switch hit {
        case .newThreadBtn: pressNewT = 1; UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .menuBtn: pressMenuT = 1; UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .sendOrStopBtn: pressSendT = 1; UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .latestPill: pressLatestT = 1; UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .composerInput: composerField.becomeFirstResponder()
        case .none:
            if isComposerFocused { composerField.resignFirstResponder() }
        default:
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
        }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        let hit = activeHit
        activeHit = .none
        pressNewT = 0; pressMenuT = 0; pressSendT = 0; pressLatestT = 0

        switch hit {
        case .newThreadBtn:
            composerField.resignFirstResponder()
            Task { @MainActor in await self.startNewSessionAndOptionallySend(nil) }
        case .menuBtn:
            composerField.resignFirstResponder()
            menuOpen = true
            Task { @MainActor in await self.refreshHostsAndSessions(preserveCurrent: true) }
        case .menuBackdrop, .menuClose:
            menuOpen = false
        case .menuReconnect:
            menuOpen = false
            Task { @MainActor in await self.raceAndSync() }
        case .menuPairNew:
            openPairNewMac()
        case .menuUnpair:
            unpairActiveHost()
        case .menuSelectSession(let idx):
            menuOpen = false
            if idx < recentSessions.count, let hid = activeHostId {
                let s = recentSessions[idx]
                Task { @MainActor in await self.openSession(hostId: hid, sessionId: s.sessionId) }
            }
        case .menuOpenLab:
            openComponentLab()
        case .menuOpenClassicWeb:
            menuOpen = false
            onOpenClassicWeb?()
        case .sendOrStopBtn:
            if sessionStatus == "running" && composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                Task { @MainActor in await self.abortActiveTurn() }
            } else {
                let msg = composerText
                composerText = ""
                composerField.text = ""
                composerField.resignFirstResponder()
                Task { @MainActor in await self.sendPromptToActiveSession(msg) }
            }
        case .latestPill:
            isFollowingTail = cui3d_bridge_scroll_follow_next(isFollowingTail, false, true, maxScrollY - scrollY)
            scrollVel = 0
            scrollToBottomActive = true
        case .toolToggle(let idx):
            if idx < nodes.count { nodes[idx].expanded.toggle() }
        case .copyMsg(let idx):
            if idx < nodes.count {
                UIPasteboard.general.string = nodes[idx].text
                copiedMsgId = nodes[idx].id
                copiedAt = CACurrentMediaTime()
                UINotificationFeedbackGenerator().notificationOccurred(.success)
            }
        case .retryError:
            let p = lastUserPrompt
            if !p.isEmpty {
                Task { @MainActor in await self.sendPromptToActiveSession(p) }
            }
        case .dismissError(let idx):
            if idx < nodes.count { nodes.remove(at: idx) }
        case .approvalAllow(let idx):
            Task { @MainActor in await self.settleApproval(index: idx, decision: "allow") }
        case .approvalDeny(let idx):
            Task { @MainActor in await self.settleApproval(index: idx, decision: "deny") }
        case .composerInput, .none:
            break
        }
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
        activeHit = .none
        pressNewT = 0; pressMenuT = 0; pressSendT = 0; pressLatestT = 0
    }

    @objc private func handleComposerChanged() {
        composerText = composerField.text ?? ""
    }

    func textFieldDidBeginEditing(_ textField: UITextField) { isComposerFocused = true }
    func textFieldDidEndEditing(_ textField: UITextField) { isComposerFocused = false }

    func textFieldShouldReturn(_ textField: UITextField) -> Bool {
        let msg = composerText
        composerText = ""
        textField.text = ""
        textField.resignFirstResponder()
        Task { @MainActor in await self.sendPromptToActiveSession(msg) }
        return true
    }

    @objc private func handleKbWillChange(_ note: Notification) {
        guard let frame = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect else { return }
        let local = view.convert(frame, from: nil)
        keyboardHeight = max(0, view.bounds.height - local.minY)
        updateComposerFrame()
    }

    @objc private func handleKbWillHide(_ note: Notification) {
        keyboardHeight = 0
        updateComposerFrame()
    }

    private func updateComposerFrame() {
        let vw = view.bounds.width
        let vh = view.bounds.height
        let bottomInset = max(view.safeAreaInsets.bottom, 10)
        let barBottom = vh - (keyboardHeight > 0 ? keyboardHeight + 6 : bottomInset + 6)
        hitComposerRect = CGRect(x: 16, y: barBottom - 46, width: vw - 86, height: 44)
        composerField.frame = hitComposerRect
        composerField.isHidden = menuOpen
    }

    // MARK: - MTKViewDelegate

    func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) {}

    private func stepSpring(_ p: inout Float, _ v: inout Float, target: Float, k: Float = 320, c: Float = 28, dt: Float) {
        let r = cui3d_bridge_spring_step(p, v, target, k, c, dt)
        p = r.pos; v = r.vel
    }

    func draw(in mtkView: MTKView) {
        guard let queue = commandQueue,
              let atlas,
              let bgPipeline,
              let slabPipeline,
              let glyphPipeline,
              let slabBuffer,
              let glyphBuffer,
              let rpd = mtkView.currentRenderPassDescriptor,
              let drawable = mtkView.currentDrawable,
              let cmd = queue.makeCommandBuffer(),
              let enc = cmd.makeRenderCommandEncoder(descriptor: rpd)
        else { return }

        let now = CACurrentMediaTime()
        let dt = Float(max(min(now - lastFrameTime, 0.05), 0.001))
        lastFrameTime = now
        let elapsed = Float(now - startTime)
        let vw = Float(max(view.bounds.width, 1))
        let vh = Float(max(view.bounds.height, 1))
        let dpr = Float(atlas.dpr)
        let topSafe = Float(max(view.safeAreaInsets.top, 44))
        let bottomSafe = Float(max(view.safeAreaInsets.bottom, 12))
        let kb = Float(keyboardHeight)

        stepSpring(&menuAnim, &menuVel, target: menuOpen ? 1 : 0, k: 280, c: 28, dt: dt)
        stepSpring(&pressNew, &pressNewV, target: pressNewT, dt: dt)
        stepSpring(&pressMenu, &pressMenuV, target: pressMenuT, dt: dt)
        stepSpring(&pressSend, &pressSendV, target: pressSendT, dt: dt)
        stepSpring(&pressLatest, &pressLatestV, target: pressLatestT, dt: dt)

        let slabPtr = slabBuffer.contents().bindMemory(to: SlabInstance.self, capacity: maxSlabs)
        let glyphPtr = glyphBuffer.contents().bindMemory(to: GlyphInstance.self, capacity: maxGlyphs)
        var sCount = 0
        var gCount = 0

        let fullClip = SIMD4<Float>(0, 0, vw, vh)
        let headerBottom = topSafe + 52
        let composerTop = vh - (kb > 0 ? kb + 6 : bottomSafe + 6) - 46
        let scrollClip = SIMD4<Float>(0, headerBottom, vw, composerTop - 8)
        let scrollVisH = max(scrollClip.w - scrollClip.y, 120)

        @inline(__always) func pushSlab(
            x: Float, y: Float, w: Float, h: Float,
            clip: SIMD4<Float>, fill: SIMD4<Float>, accent: SIMD4<Float>,
            radius: Float = 14, bevel: Float = 0.85, press: Float = 0,
            kind: Float = 0, morph: Float = 0, sheen: Float = 0, border: Float = -1, ringProg: Float = 0.72
        ) {
            guard sCount < maxSlabs else { return }
            slabPtr[sCount] = SlabInstance(
                rect: SIMD4<Float>(x, y, w, h), clipRect: clip,
                fillColor: fill, accentColor: accent,
                params: SIMD4<Float>(radius, bevel, press, kind),
                extra: SIMD4<Float>(morph, sheen, border, ringProg)
            )
            sCount += 1
        }

        @inline(__always) func pushText(
            _ text: String, x: Float, baselineY: Float,
            style: Cui3dGlyphAtlas.Style, color: SIMD4<Float>, clip: SIMD4<Float>
        ) {
            let sy = (baselineY * dpr).rounded() / dpr
            var cx = x
            for sc in text.unicodeScalars {
                let e = atlas.entry(for: sc, style: style)
                if e.sizePt.x > 0 && gCount < maxGlyphs {
                    let gx = ((cx + e.bearingPt.x) * dpr).rounded() / dpr
                    let gy = sy - e.bearingPt.y
                    glyphPtr[gCount] = GlyphInstance(
                        dstRect: SIMD4<Float>(gx, gy, e.sizePt.x, e.sizePt.y),
                        uvRect: e.uvRect, color: color, clipRect: clip
                    )
                    gCount += 1
                }
                cx += e.advancePt
            }
        }

        // Layout transcript via Coax Fenwick VList
        let cardX: Float = 14
        let fullW: Float = max(vw - 28, 220)
        let gap: Float = 10
        var heights: [Int64] = []
        for i in nodes.indices {
            let w = (nodes[i].kind == .user) ? min(fullW * 0.82, fullW - 28) : fullW
            ensureLayout(&nodes[i], cardW: w)
            heights.append(Int64(ceil(nodes[i].height + gap)))
        }
        for _ in approvals { heights.append(120) }

        let totalH = Float(heights.isEmpty ? 0 : cui3d_bridge_vlist_prefix(heights, heights.count, Int64(heights.count)))
        maxScrollY = max(0, totalH + 20 - scrollVisH)

        if !isDraggingScroll {
            if scrollToBottomActive || (isFollowingTail && sessionStatus == "running") {
                let diff = maxScrollY - scrollY
                if abs(diff) < 0.5 {
                    scrollY = maxScrollY; scrollVel = 0; scrollToBottomActive = false
                } else {
                    scrollY += diff * min(dt * 12.0, 1.0)
                }
            } else {
                scrollY += scrollVel * dt
                scrollVel *= pow(0.05, dt)
                if scrollY < 0 { scrollY += (0 - scrollY) * min(dt * 14, 1); scrollVel *= 0.6 }
                if scrollY > maxScrollY { scrollY += (maxScrollY - scrollY) * min(dt * 14, 1); scrollVel *= 0.6 }
            }
        }

        hitToolRects.removeAll(keepingCapacity: true)
        hitCopyRects.removeAll(keepingCapacity: true)
        hitDismissRects.removeAll(keepingCapacity: true)
        hitAllowRects.removeAll(keepingCapacity: true)
        hitDenyRects.removeAll(keepingCapacity: true)
        hitRetryRect = .zero

        // Empty state
        if nodes.isEmpty && approvals.isEmpty {
            let cy = scrollClip.y + scrollVisH * 0.44
            pushSlab(x: vw * 0.5 - 16, y: cy - 36, w: 32, h: 32, clip: scrollClip, fill: cWell, accent: cAccent, kind: 3, morph: elapsed * (isBusyBoot ? 3.5 : 0.8), ringProg: isBusyBoot ? 0.58 : 0.99)
            let msg = isBusyBoot ? "Connecting..." : "Speak, and Zeratul shall act."
            let mw = atlas.measureWidth(msg, style: .sansBody)
            pushText(msg, x: (vw - mw) * 0.5, baselineY: cy + 16, style: .sansBody, color: cMuted, clip: scrollClip)
        } else {
            var curY: Float = headerBottom + 10 - scrollY
            for i in nodes.indices {
                let n = nodes[i]
                let h = n.height
                let top = curY
                curY += h + gap
                if top + h < scrollClip.y - 20 || top > scrollClip.w + 20 { continue }

                if n.kind == .user {
                    let textW = atlas.measureWidth(n.text.trimmingCharacters(in: .whitespacesAndNewlines), style: .sansBody)
                    let uw = min(max(textW + 30, 68), fullW * 0.82)
                    let ux = vw - 14 - uw
                    pushSlab(x: ux, y: top, w: uw, h: h, clip: scrollClip, fill: cCardUser, accent: cIce, radius: 14, bevel: 0.7, kind: 0, border: 0.28)
                    for pg in n.placed {
                        let e = atlas.entry(for: pg.scalar, style: pg.style)
                        if e.sizePt.x > 0 && gCount < maxGlyphs {
                            let sy = ((top + pg.y) * dpr).rounded() / dpr
                            glyphPtr[gCount] = GlyphInstance(
                                dstRect: SIMD4<Float>(((ux + pg.x + e.bearingPt.x) * dpr).rounded() / dpr, sy - e.bearingPt.y, e.sizePt.x, e.sizePt.y),
                                uvRect: e.uvRect, color: pg.color, clipRect: scrollClip
                            )
                            gCount += 1
                        }
                    }
                } else if n.kind == .assistant {
                    pushSlab(x: cardX, y: top, w: fullW, h: h, clip: scrollClip, fill: cCard, accent: cAccent, radius: 14, bevel: 0.85, kind: 0, border: n.streaming ? 0.50 : 0.20)
                    for cp in n.codePills {
                        let ageMs = Float((now - cp.arrivedAt) * 1000)
                        let a = n.streaming ? cui3d_bridge_stream_token_alpha(ageMs) : 1.0
                        pushSlab(x: cardX + cp.rect.x, y: top + cp.rect.y, w: cp.rect.z, h: cp.rect.w, clip: scrollClip, fill: SIMD4<Float>(0.015, 0.026, 0.040, 0.94 * a), accent: SIMD4<Float>(cAccent.x, cAccent.y, cAccent.z, a), radius: 4, kind: 6, border: 0.35 * a)
                    }
                    var cxEnd: Float = cardX + 14
                    var cyEnd: Float = top + 30
                    for pg in n.placed {
                        let e = atlas.entry(for: pg.scalar, style: pg.style)
                        if e.sizePt.x > 0 && gCount < maxGlyphs {
                            let sy = ((top + pg.y) * dpr).rounded() / dpr
                            glyphPtr[gCount] = GlyphInstance(
                                dstRect: SIMD4<Float>(((cardX + pg.x + e.bearingPt.x) * dpr).rounded() / dpr, sy - e.bearingPt.y, e.sizePt.x, e.sizePt.y),
                                uvRect: e.uvRect, color: pg.color, clipRect: scrollClip
                            )
                            gCount += 1
                        }
                        cxEnd = cardX + pg.x + e.advancePt
                        cyEnd = ((top + pg.y) * dpr).rounded() / dpr
                    }
                    if n.streaming {
                        let pulse = 0.5 + 0.5 * sin(elapsed * 9.0)
                        pushSlab(x: cxEnd + 1.5, y: cyEnd - 12.5, w: 3.0, h: 15.5, clip: scrollClip, fill: SIMD4<Float>(cAccent.x, cAccent.y, cAccent.z, pulse), accent: cIce, radius: 1.5, kind: 6, border: 0)
                    } else {
                        let isCopied = copiedMsgId == n.id && (now - copiedAt) < 1.5
                        let label = isCopied ? "Copied" : "Copy"
                        let lw = atlas.measureWidth(label, style: .monoStat)
                        let lx = cardX + fullW - 14 - lw
                        pushText(label, x: lx, baselineY: top + h - 10, style: .monoStat, color: isCopied ? cOk : cMuted, clip: scrollClip)
                        hitCopyRects.append((i, CGRect(x: CGFloat(lx - 8), y: CGFloat(top + h - 24), width: CGFloat(lw + 16), height: 22)))
                    }
                } else if n.kind == .tool {
                    let ringCol = n.toolStatus == "running" ? cAccent : (n.toolStatus == "error" ? cAlert : cOk)
                    pushSlab(x: cardX, y: top, w: fullW, h: h, clip: scrollClip, fill: cWell, accent: ringCol, radius: 11, bevel: 0.5, kind: 1, border: 0.24)
                    pushSlab(x: cardX + 12, y: top + 15, w: 13, h: 13, clip: scrollClip, fill: cWell, accent: ringCol, kind: 3, morph: elapsed * (n.toolStatus == "running" ? 4.0 : 0), ringProg: n.toolStatus == "running" ? 0.62 : 1.0)
                    let title = n.toolSummary.isEmpty ? n.toolName : "\(n.toolName) · \(String(n.toolSummary.prefix(30)))"
                    pushText(title, x: cardX + 32, baselineY: top + 26, style: .monoStat, color: cInk, clip: scrollClip)
                    let toggleLbl = n.toolOutput.isEmpty ? "" : (n.expanded ? "Hide" : "Show")
                    if !toggleLbl.isEmpty {
                        pushText(toggleLbl, x: cardX + fullW - 14 - atlas.measureWidth(toggleLbl, style: .monoStat), baselineY: top + 26, style: .monoStat, color: cAccent, clip: scrollClip)
                        hitToolRects.append((i, CGRect(x: CGFloat(cardX), y: CGFloat(top), width: CGFloat(fullW), height: 42)))
                    }
                    if n.expanded {
                        for pg in n.placed {
                            let e = atlas.entry(for: pg.scalar, style: pg.style)
                            if e.sizePt.x > 0 && gCount < maxGlyphs {
                                let sy = ((top + pg.y) * dpr).rounded() / dpr
                                glyphPtr[gCount] = GlyphInstance(
                                    dstRect: SIMD4<Float>(((cardX + pg.x + e.bearingPt.x) * dpr).rounded() / dpr, sy - e.bearingPt.y, e.sizePt.x, e.sizePt.y),
                                    uvRect: e.uvRect, color: pg.color, clipRect: scrollClip
                                )
                                gCount += 1
                            }
                        }
                    }
                } else if n.kind == .error {
                    pushSlab(x: cardX, y: top, w: fullW, h: h, clip: scrollClip, fill: cCard, accent: cAlert, radius: 14, bevel: 0.7, kind: 0, border: 0.42)
                    pushSlab(x: cardX + 12, y: top + 13, w: 13, h: 13, clip: scrollClip, fill: cWell, accent: cAlert, kind: 3, ringProg: 1.0)
                    pushText("Turn error", x: cardX + 32, baselineY: top + 24, style: .sansBold, color: cInk, clip: scrollClip)
                    for pg in n.placed {
                        let e = atlas.entry(for: pg.scalar, style: pg.style)
                        if e.sizePt.x > 0 && gCount < maxGlyphs {
                            let sy = ((top + pg.y) * dpr).rounded() / dpr
                            glyphPtr[gCount] = GlyphInstance(
                                dstRect: SIMD4<Float>(((cardX + pg.x + e.bearingPt.x) * dpr).rounded() / dpr, sy - e.bearingPt.y, e.sizePt.x, e.sizePt.y),
                                uvRect: e.uvRect, color: pg.color, clipRect: scrollClip
                            )
                            gCount += 1
                        }
                    }
                    let by = top + h - 38
                    pushSlab(x: cardX + 12, y: by, w: 72, h: 28, clip: scrollClip, fill: cBtnPrim, accent: cAccent, radius: 8, kind: 2, border: 0.55)
                    pushText("Retry", x: cardX + 12 + (72 - atlas.measureWidth("Retry", style: .sansSmall)) * 0.5, baselineY: by + 18, style: .sansSmall, color: cIce, clip: scrollClip)
                    hitRetryRect = CGRect(x: CGFloat(cardX + 12), y: CGFloat(by), width: 72, height: 28)

                    pushSlab(x: cardX + 92, y: by, w: 78, h: 28, clip: scrollClip, fill: cBtn, accent: cMuted, radius: 8, kind: 2, border: 0.30)
                    pushText("Dismiss", x: cardX + 92 + (78 - atlas.measureWidth("Dismiss", style: .sansSmall)) * 0.5, baselineY: by + 18, style: .sansSmall, color: cInk, clip: scrollClip)
                    hitDismissRects.append((i, CGRect(x: CGFloat(cardX + 92), y: CGFloat(by), width: 78, height: 28)))
                }
            }

            // Pending live approvals
            for (ai, apr) in approvals.enumerated() {
                let h: Float = 110
                let top = curY
                curY += h + gap
                pushSlab(x: cardX, y: top, w: fullW, h: h, clip: scrollClip, fill: cCard, accent: cWarn, radius: 14, bevel: 0.85, kind: 0, border: 0.45)
                pushSlab(x: cardX + 12, y: top + 12, w: 13, h: 13, clip: scrollClip, fill: cWell, accent: cWarn, kind: 3, morph: elapsed * 2.5, ringProg: 0.65)
                pushText("Approval · \(apr.toolName)", x: cardX + 32, baselineY: top + 23, style: .sansBold, color: cInk, clip: scrollClip)
                pushSlab(x: cardX + 12, y: top + 33, w: fullW - 24, h: 28, clip: scrollClip, fill: cWell, accent: cAccent, radius: 8, kind: 1, border: 0.20)
                pushText(String(apr.summary.prefix(44)), x: cardX + 20, baselineY: top + 51, style: .monoStat, color: cIce, clip: scrollClip)

                let bw = (fullW - 32) * 0.5
                let by = top + 69
                pushSlab(x: cardX + 12, y: by, w: bw, h: 30, clip: scrollClip, fill: cBtnPrim, accent: cOk, radius: 8, kind: 2, border: 0.60)
                pushText("Allow", x: cardX + 12 + (bw - atlas.measureWidth("Allow", style: .sansButton)) * 0.5, baselineY: by + 19.5, style: .sansButton, color: cOk, clip: scrollClip)
                hitAllowRects.append((ai, CGRect(x: CGFloat(cardX + 12), y: CGFloat(by), width: CGFloat(bw), height: 30)))

                let dx = cardX + 20 + bw
                pushSlab(x: dx, y: by, w: bw, h: 30, clip: scrollClip, fill: cBtnDanger, accent: cAlert, radius: 8, kind: 2, border: 0.55)
                pushText("Deny", x: dx + (bw - atlas.measureWidth("Deny", style: .sansButton)) * 0.5, baselineY: by + 19.5, style: .sansButton, color: cAlert, clip: scrollClip)
                hitDenyRects.append((ai, CGRect(x: CGFloat(dx), y: CGFloat(by), width: CGFloat(bw), height: 30)))
            }
        }

        // Sticky Top Header Bar
        pushSlab(x: 0, y: 0, w: vw, h: headerBottom, clip: fullClip, fill: SIMD4<Float>(0, 0, 0, 0.86), accent: cAccent, radius: 0, bevel: 0, kind: 6, border: 0)
        pushSlab(x: 0, y: headerBottom - 1, w: vw, h: 1, clip: fullClip, fill: SIMD4<Float>(cAccent.x, cAccent.y, cAccent.z, 0.20), accent: cAccent, radius: 0, kind: 6, border: 0)

        let hdrY = topSafe + 25
        let hostConnected = hosts.first(where: { $0.hostId == activeHostId })?.reachability == "connected"
        let hdrRingCol = sessionStatus == "running" ? cAccent : (sessionStatus == "waiting_approval" ? cWarn : (hostConnected ? cOk : cMuted))
        pushSlab(x: 16, y: hdrY - 7, w: 14, h: 14, clip: fullClip, fill: cWell, accent: hdrRingCol, kind: 3, morph: elapsed * (sessionStatus == "running" ? 4.2 : 0), ringProg: sessionStatus == "running" ? 0.62 : 1.0)
        pushText("Zeratul", x: 38, baselineY: hdrY + 6, style: .sansTitle, color: cInk, clip: fullClip)
        if !activeActivity.isEmpty {
            pushText(activeActivity, x: 118, baselineY: hdrY + 5, style: .monoStat, color: cAccent, clip: fullClip)
        }

        // Right header buttons: "+" (New) and "•••" (Menu)
        let newX = vw - 92
        let menuX = vw - 50
        pushSlab(x: newX, y: hdrY - 17, w: 34, h: 34, clip: fullClip, fill: cBtn, accent: cAccent, radius: 10, press: pressNew, kind: 2, border: 0.42)
        pushSlab(x: newX + 10, y: hdrY - 1, w: 14, h: 2, clip: fullClip, fill: cInk, accent: cInk, radius: 1, kind: 6, border: 0)
        pushSlab(x: newX + 16, y: hdrY - 7, w: 2, h: 14, clip: fullClip, fill: cInk, accent: cInk, radius: 1, kind: 6, border: 0)
        hitNewRect = CGRect(x: CGFloat(newX), y: CGFloat(hdrY - 17), width: 34, height: 34)

        pushSlab(x: menuX, y: hdrY - 17, w: 34, h: 34, clip: fullClip, fill: cBtn, accent: cAccent, radius: 10, press: pressMenu, kind: 2, border: 0.42)
        for dx: Float in [-7, 0, 7] {
            pushSlab(x: menuX + 15.5 + dx, y: hdrY - 1.5, w: 3, h: 3, clip: fullClip, fill: cInk, accent: cInk, radius: 1.5, kind: 6, border: 0)
        }
        hitMenuRect = CGRect(x: CGFloat(menuX), y: CGFloat(hdrY - 17), width: 34, height: 34)

        // Optional "↓ Latest" floating pill
        if !isFollowingTail && maxScrollY > 40 && !menuOpen {
            let lw: Float = 88
            let lx = (vw - lw) * 0.5
            let ly = composerTop - 38
            pushSlab(x: lx, y: ly, w: lw, h: 28, clip: fullClip, fill: cBtnPrim, accent: cAccent, radius: 14, press: pressLatest, kind: 2, border: 0.72)
            pushText("↓ Latest", x: lx + (lw - atlas.measureWidth("↓ Latest", style: .sansSmall)) * 0.5, baselineY: ly + 18, style: .sansSmall, color: cIce, clip: fullClip)
            hitLatestRect = CGRect(x: CGFloat(lx), y: CGFloat(ly), width: CGFloat(lw), height: 28)
        } else {
            hitLatestRect = .zero
        }

        // Bottom Pinned 3D Composer Bar (transparent native UITextField airlock)
        pushSlab(x: 0, y: composerTop - 8, w: vw, h: vh - (composerTop - 8), clip: fullClip, fill: SIMD4<Float>(0, 0, 0, 0.90), accent: cAccent, radius: 0, bevel: 0, kind: 6, border: 0)
        let inpW = vw - 86
        pushSlab(x: 16, y: composerTop, w: inpW, h: 44, clip: fullClip, fill: cWell, accent: cAccent, radius: 22, kind: 1, border: isComposerFocused ? 0.78 : 0.28)
        let shown = composerText.isEmpty ? "Message Zeratul" : (composerText.count > 28 ? "…" + String(composerText.suffix(27)) : composerText)
        pushText(shown, x: 32, baselineY: composerTop + 27, style: .sansBody, color: composerText.isEmpty ? cMuted : cInk, clip: SIMD4<Float>(28, composerTop, 16 + inpW - 14, composerTop + 44))
        if isComposerFocused && sin(elapsed * 6.5) > 0 {
            let cx = 32 + (composerText.isEmpty ? 0 : atlas.measureWidth(shown, style: .sansBody)) + 2
            pushSlab(x: min(cx, 16 + inpW - 16), y: composerTop + 13, w: 1.8, h: 18, clip: fullClip, fill: cAccent, accent: cIce, radius: 1, kind: 6, border: 0)
        }

        let sendX = vw - 60
        let showStop = (sessionStatus == "running" && composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        pushSlab(x: sendX, y: composerTop, w: 44, h: 44, clip: fullClip, fill: showStop ? cBtnDanger : cBtnPrim, accent: showStop ? cAlert : cAccent, radius: 22, press: pressSend, kind: 2, border: 0.70)
        if showStop {
            pushSlab(x: sendX + 15.5, y: composerTop + 15.5, w: 13, h: 13, clip: fullClip, fill: cAlert, accent: cAlert, radius: 3, kind: 6, border: 0)
        } else {
            let aw = atlas.measureWidth("↑", style: .sansTitle)
            pushText("↑", x: sendX + (44 - aw) * 0.5, baselineY: composerTop + 28.5, style: .sansTitle, color: cIce, clip: fullClip)
        }
        hitSendRect = CGRect(x: CGFloat(sendX), y: CGFloat(composerTop), width: 44, height: 44)
        hitComposerRect = CGRect(x: 16, y: CGFloat(composerTop), width: CGFloat(inpW), height: 44)

        // Slide-over 3D Menu Drawer ("•••") — rendered in a second top layer pass
        // so underlying chat/header glyphs NEVER bleed through the drawer panel.
        let menuSlabStart = sCount
        let menuGlyphStart = gCount
        hitMenuSessionRects.removeAll(keepingCapacity: true)
        if menuAnim > 0.01 {
            pushSlab(x: 0, y: 0, w: vw, h: vh, clip: fullClip, fill: SIMD4<Float>(0, 0, 0, 0.68 * menuAnim), accent: cAccent, radius: 0, kind: 6, border: 0)
            let pw: Float = min(vw * 0.82, 320)
            let px: Float = vw - pw * menuAnim
            menuPanelRect = CGRect(x: CGFloat(px), y: 0, width: CGFloat(pw), height: CGFloat(vh))
            pushSlab(x: px, y: 0, w: pw + 2, h: vh, clip: fullClip, fill: SIMD4<Float>(0.016, 0.022, 0.032, 0.99), accent: cAccent, radius: 0, bevel: 0, kind: 6, border: 0)
            pushSlab(x: px, y: 0, w: 1, h: vh, clip: fullClip, fill: SIMD4<Float>(cAccent.x, cAccent.y, cAccent.z, 0.28), accent: cAccent, radius: 0, bevel: 0, kind: 6, border: 0)

            let mx = px + 18
            let mw = pw - 36
            var my = topSafe + 16
            pushText("Menu", x: mx, baselineY: my + 20, style: .sansTitle, color: cInk, clip: fullClip)
            let closeX = px + pw - 56
            pushSlab(x: closeX, y: my, w: 38, h: 28, clip: fullClip, fill: cBtn, accent: cMuted, radius: 8, kind: 2, border: 0.32)
            pushText("Done", x: closeX + 5.5, baselineY: my + 18, style: .monoStat, color: cInk, clip: fullClip)
            hitMenuCloseRect = CGRect(x: CGFloat(closeX), y: CGFloat(my), width: 38, height: 28)

            my += 44
            // Host card
            let curHost = hosts.first(where: { $0.hostId == activeHostId })
            pushSlab(x: mx, y: my, w: mw, h: 108, clip: fullClip, fill: cWell, accent: cAccent, radius: 12, kind: 1, border: 0.28)
            pushText(curHost?.name ?? "No Mac paired", x: mx + 12, baselineY: my + 24, style: .sansBold, color: cInk, clip: fullClip)
            let hStat = curHost.map { "\($0.reachability)\($0.rttMs.map { " · \($0)ms" } ?? "")" } ?? "unpaired"
            pushText(hStat, x: mx + 12, baselineY: my + 42, style: .monoStat, color: cAccent, clip: fullClip)

            let hbY = my + 58
            let hbW = (mw - 32) / 3
            pushSlab(x: mx + 8, y: hbY, w: hbW, h: 32, clip: fullClip, fill: cBtn, accent: cAccent, radius: 8, kind: 2, border: 0.38)
            pushText("Retry", x: mx + 8 + (hbW - atlas.measureWidth("Retry", style: .monoStat)) * 0.5, baselineY: hbY + 19.5, style: .monoStat, color: cInk, clip: fullClip)
            hitMenuReconnectRect = CGRect(x: CGFloat(mx + 8), y: CGFloat(hbY), width: CGFloat(hbW), height: 32)

            pushSlab(x: mx + 16 + hbW, y: hbY, w: hbW, h: 32, clip: fullClip, fill: cBtnPrim, accent: cAccent, radius: 8, kind: 2, border: 0.52)
            pushText("Pair", x: mx + 16 + hbW + (hbW - atlas.measureWidth("Pair", style: .monoStat)) * 0.5, baselineY: hbY + 19.5, style: .monoStat, color: cIce, clip: fullClip)
            hitMenuPairNewRect = CGRect(x: CGFloat(mx + 16 + hbW), y: CGFloat(hbY), width: CGFloat(hbW), height: 32)

            pushSlab(x: mx + 24 + hbW * 2, y: hbY, w: hbW, h: 32, clip: fullClip, fill: cBtnDanger, accent: cAlert, radius: 8, kind: 2, border: 0.45)
            pushText("Unpair", x: mx + 24 + hbW * 2 + (hbW - atlas.measureWidth("Unpair", style: .monoStat)) * 0.5, baselineY: hbY + 19.5, style: .monoStat, color: cAlert, clip: fullClip)
            hitMenuUnpairRect = CGRect(x: CGFloat(mx + 24 + hbW * 2), y: CGFloat(hbY), width: CGFloat(hbW), height: 32)

            my += 126
            pushText("Recent chats", x: mx, baselineY: my + 12, style: .sansSmall, color: cMuted, clip: fullClip)
            my += 22
            for (si, s) in recentSessions.prefix(6).enumerated() {
                let isSel = s.sessionId == activeSessionId
                pushSlab(x: mx, y: my, w: mw, h: 36, clip: fullClip, fill: isSel ? cBtnPrim : cWell, accent: isSel ? cAccent : cMuted, radius: 9, kind: 1, border: isSel ? 0.55 : 0.16)
                pushText(String(s.title.prefix(26)), x: mx + 12, baselineY: my + 22.5, style: .sansSmall, color: isSel ? cIce : cInk, clip: fullClip)
                hitMenuSessionRects.append((si, CGRect(x: CGFloat(mx), y: CGFloat(my), width: CGFloat(mw), height: 36)))
                my += 42
            }

            // Bottom menu actions: 3D UI Lab + Classic Web fallback
            let labY = vh - bottomSafe - 96
            pushSlab(x: mx, y: labY, w: mw, h: 38, clip: fullClip, fill: cBtnPrim, accent: cAccent, radius: 10, kind: 2, border: 0.60)
            pushText("3D UI Lab", x: mx + (mw - atlas.measureWidth("3D UI Lab", style: .sansButton)) * 0.5, baselineY: labY + 23.5, style: .sansButton, color: cIce, clip: fullClip)
            hitMenuLabRect = CGRect(x: CGFloat(mx), y: CGFloat(labY), width: CGFloat(mw), height: 38)

            let classicY = vh - bottomSafe - 50
            pushSlab(x: mx, y: classicY, w: mw, h: 36, clip: fullClip, fill: cBtn, accent: cMuted, radius: 10, kind: 2, border: 0.28)
            pushText("Open classic web", x: mx + (mw - atlas.measureWidth("Open classic web", style: .sansSmall)) * 0.5, baselineY: classicY + 22, style: .sansSmall, color: cMuted, clip: fullClip)
            hitMenuClassicRect = CGRect(x: CGFloat(mx), y: CGFloat(classicY), width: CGFloat(mw), height: 36)
        }

        var uniforms = Uniforms(
            viewportPt: SIMD2<Float>(vw, vh),
            time: elapsed,
            reducedMotion: reducedMotion ? 1.0 : 0.0,
            accentR: cAccent.x, accentG: cAccent.y, accentB: cAccent.z,
            voiceEnergy: sessionStatus == "running" ? 0.30 : 0.06
        )

        enc.setRenderPipelineState(bgPipeline)
        enc.setFragmentBytes(&uniforms, length: MemoryLayout<Uniforms>.stride, index: 0)
        enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)

        // Layer 1: Background chat/header/composer slabs + glyphs
        if menuSlabStart > 0 {
            enc.setRenderPipelineState(slabPipeline)
            enc.setVertexBytes(&uniforms, length: MemoryLayout<Uniforms>.stride, index: 0)
            enc.setVertexBuffer(slabBuffer, offset: 0, index: 1)
            enc.setFragmentBytes(&uniforms, length: MemoryLayout<Uniforms>.stride, index: 0)
            enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6, instanceCount: menuSlabStart)
        }
        if menuGlyphStart > 0 {
            enc.setRenderPipelineState(glyphPipeline)
            enc.setVertexBytes(&uniforms, length: MemoryLayout<Uniforms>.stride, index: 0)
            enc.setVertexBuffer(glyphBuffer, offset: 0, index: 1)
            enc.setFragmentTexture(atlas.texture, index: 0)
            enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6, instanceCount: menuGlyphStart)
        }

        // Layer 2: Slide-over Menu Drawer slabs + glyphs cleanly on top (zero text bleed!)
        let menuSlabs = sCount - menuSlabStart
        let menuGlyphs = gCount - menuGlyphStart
        if menuSlabs > 0 {
            enc.setRenderPipelineState(slabPipeline)
            enc.setVertexBytes(&uniforms, length: MemoryLayout<Uniforms>.stride, index: 0)
            enc.setVertexBuffer(slabBuffer, offset: menuSlabStart * MemoryLayout<SlabInstance>.stride, index: 1)
            enc.setFragmentBytes(&uniforms, length: MemoryLayout<Uniforms>.stride, index: 0)
            enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6, instanceCount: menuSlabs)
        }
        if menuGlyphs > 0 {
            enc.setRenderPipelineState(glyphPipeline)
            enc.setVertexBytes(&uniforms, length: MemoryLayout<Uniforms>.stride, index: 0)
            enc.setVertexBuffer(glyphBuffer, offset: menuGlyphStart * MemoryLayout<GlyphInstance>.stride, index: 1)
            enc.setFragmentTexture(atlas.texture, index: 0)
            enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6, instanceCount: menuGlyphs)
        }

        enc.endEncoding()
        cmd.present(drawable)
        cmd.commit()
    }
}
