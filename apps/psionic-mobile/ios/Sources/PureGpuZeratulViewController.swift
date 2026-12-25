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
        var voiceBars0: SIMD4<Float> = SIMD4<Float>(-1, -1, -1, -1)
        var voiceBars1: SIMD4<Float> = SIMD4<Float>(-1, -1, -1, -1)
        var voiceBars2: SIMD4<Float> = SIMD4<Float>(-1, -1, -1, -1)
        var voiceBars3: SIMD4<Float> = SIMD4<Float>(-1, -1, -1, -1)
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
        case thinking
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

    private struct TableSlab {
        let rect: SIMD4<Float>
        let fill: SIMD4<Float>
        let accent: SIMD4<Float>
        let radius: Float
        let border: Float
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
        var userToggledThinking: Bool = false
        var thinkingDurationSec: Double? = nil
        var firstSeenAt: CFTimeInterval = CACurrentMediaTime()
        var layoutWidth: Float = 0
        var layoutTextLen: Int = -1
        var layoutExpanded: Bool = false
        var layoutStreaming: Bool = false
        var placed: [PlacedGlyph] = []
        var codePills: [CodeSpan] = []
        var tableSlabs: [TableSlab] = []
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
        case thinkingToggle(Int)
        case toolToggle(Int)
        case copyMsg(Int)
        case retryError
        case fallbackCloudError(Int)
        case dismissError(Int)
        case approvalAllow(Int)
        case approvalDeny(Int)
        case voiceModeHeaderBtn
        case voiceRibbonCard
        case micBtn
        case voiceCancelBtn
        case voiceDoneBtn
        case voiceUndoPill
        // Menu drawer
        case menuBackdrop
        case menuClose
        case menuReconnect
        case menuPairNew
        case menuUnpair
        case menuComputeAuto
        case menuComputeLocal
        case menuComputeCloud
        case menuComputeTee
        case menuVoiceModel
        case menuVoiceStyle
        case menuVoiceSendOnRelease
        case menuSelectSession(Int)
        case menuOpenLab
        case menuOpenClassicWeb
    }

    // UNN (Agatha King / Hand Terminal) electrochromic Darklit palette
    private let cCard      = SIMD4<Float>(0.031, 0.063, 0.118, 0.86) // rgba(8, 16, 30, 0.86)
    private let cCardUser  = SIMD4<Float>(0.051, 0.098, 0.180, 0.90) // rgba(13, 25, 46, 0.90)
    private let cWell      = SIMD4<Float>(0.020, 0.039, 0.078, 0.88) // rgba(5, 10, 20, 0.88)
    private let cBtn       = SIMD4<Float>(0.045, 0.090, 0.165, 0.92)
    private let cBtnPrim   = SIMD4<Float>(0.055, 0.165, 0.275, 0.95)
    private let cBtnDanger = SIMD4<Float>(0.175, 0.042, 0.055, 0.94)
    private let cInk       = SIMD4<Float>(0.945, 0.961, 0.976, 1.00) // #f1f5f9
    private let cMuted     = SIMD4<Float>(0.420, 0.545, 0.695, 1.00)
    private let cAccent    = SIMD4<Float>(0.220, 0.741, 0.973, 1.00) // UNN #38bdf8
    private let cIce       = SIMD4<Float>(0.729, 0.902, 0.992, 1.00) // UNN #bae6fd
    private let cOk        = SIMD4<Float>(0.204, 0.827, 0.600, 1.00) // #34d399
    private let cWarn      = SIMD4<Float>(0.961, 0.620, 0.043, 1.00) // #f59e0b
    private let cAlert     = SIMD4<Float>(0.937, 0.267, 0.267, 1.00) // #ef4444

    static let zeratulModelId = "psionic/zeratul"
    static let cloudFastPq4aModelId = "openagents/pq4a"
    static let cloudPq4aModelId = "openagents/pq4a-confidential"
    private static let voiceStyleDefaultsKey = "psionic.zeratul.voiceStyle"
    private static let voiceSendDefaultsKey = "psionic.zeratul.voiceSendOnRelease"
    private static let computeTargetDefaultsKey = "psionic.zeratul.computeTarget"

    let serverLink: ServerLinkManager
    private let voiceHost = PsionicVoiceHost()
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
    private var turnStartedAt: CFTimeInterval?
    private var activeStreamId: String?
    private var lastSeq: Int = 0
    private var lastUserPrompt: String = ""
    private var pendingPromptQueue: [String] = []
    private var isDrainingPrompts = false
    private var isBusyBoot = false
    private var computeTarget: String = "auto" // auto | local | cloud | tee
    private var activeSessionUsingCloud = false
    private var activeCloudModelId: String = PureGpuZeratulViewController.cloudFastPq4aModelId
    private var didAutoFallbackCurrentTurn = false
    private var idleSessionPrewarmTask: Task<Void, Never>?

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
    private var voiceCardAnim: Float = 0, voiceCardVel: Float = 0
    private var pressVoiceModeHdr: Float = 0, pressVoiceModeHdrT: Float = 0, pressVoiceModeHdrV: Float = 0
    private var pressNew: Float = 0, pressNewT: Float = 0, pressNewV: Float = 0
    private var pressMenu: Float = 0, pressMenuT: Float = 0, pressMenuV: Float = 0
    private var pressSend: Float = 0, pressSendT: Float = 0, pressSendV: Float = 0
    private var pressMic: Float = 0, pressMicT: Float = 0, pressMicV: Float = 0
    private var pressVoiceCancel: Float = 0, pressVoiceCancelT: Float = 0, pressVoiceCancelV: Float = 0
    private var pressVoiceDone: Float = 0, pressVoiceDoneT: Float = 0, pressVoiceDoneV: Float = 0
    private var pressUndo: Float = 0, pressUndoT: Float = 0, pressUndoV: Float = 0
    private var pressLatest: Float = 0, pressLatestT: Float = 0, pressLatestV: Float = 0
    private var copiedMsgId: String?
    private var copiedAt: CFTimeInterval = 0

    // Native on-device voice dictation & 3D Voice Mode state (Wave V1 #15073)
    private var voiceModePinned = false
    private var voiceState: String = "idle" // idle | opening | listening | transcribing
    private var voiceMode: String = "hold"  // hold | tap
    private var voiceEpoch: UInt64 = 0
    private var lastConsumedResultEpoch: UInt64 = 0
    private var voiceStartGen: UInt64 = 0
    private var voiceElapsedMs: Int64 = 0
    private var voiceListeningStartedAt: CFTimeInterval = 0
    private var voiceLastSpeechAt: CFTimeInterval = 0
    private var voiceHeardSpeechInEpoch = false
    private var voiceActiveModelShort: String = "On-device"
    private var voiceLastDecodeMs: Int = 0
    private var voiceDownloadPct: Int?
    private var voicePartialPreview: String = ""
    private var voiceStyle: String = "code" // code | prose | verbatim
    private var voiceSendOnRelease: Bool = false
    private var voiceBarsTarget: [Float] = Array(repeating: 0, count: 16)
    private var voiceBarsSmooth: [Float] = Array(repeating: 0, count: 16)
    private var voiceEnergyLive: Float = 0
    private var voicePressDownAt: CFTimeInterval?
    private var voicePendingReleaseHeldMs: Int64?
    private var voiceSlideCancelled = false
    private var undoSnapshot: (previousText: String, expiresAt: CFTimeInterval)?
    private var lastA11ySignature: String = ""

    // Dynamic hit rects populated per frame
    private var hitVoiceModeHdrRect: CGRect = .zero
    private var hitVoiceRibbonRect: CGRect = .zero
    private var hitNewRect: CGRect = .zero
    private var hitMenuRect: CGRect = .zero
    private var hitSendRect: CGRect = .zero
    private var hitMicRect: CGRect = .zero
    private var hitVoiceCancelRect: CGRect = .zero
    private var hitVoiceDoneRect: CGRect = .zero
    private var hitUndoRect: CGRect = .zero
    private var hitComposerRect: CGRect = .zero
    private var hitLatestRect: CGRect = .zero
    private var hitThinkingRects: [(idx: Int, rect: CGRect)] = []
    private var hitToolRects: [(idx: Int, rect: CGRect)] = []
    private var hitCopyRects: [(idx: Int, rect: CGRect)] = []
    private var hitRetryRect: CGRect = .zero
    private var hitFallbackCloudRects: [(idx: Int, rect: CGRect)] = []
    private var hitDismissRects: [(idx: Int, rect: CGRect)] = []
    private var hitAllowRects: [(idx: Int, rect: CGRect)] = []
    private var hitDenyRects: [(idx: Int, rect: CGRect)] = []
    private var hitMenuCloseRect: CGRect = .zero
    private var hitMenuReconnectRect: CGRect = .zero
    private var hitMenuPairNewRect: CGRect = .zero
    private var hitMenuUnpairRect: CGRect = .zero
    private var hitMenuComputeAutoRect: CGRect = .zero
    private var hitMenuComputeLocalRect: CGRect = .zero
    private var hitMenuComputeCloudRect: CGRect = .zero
    private var hitMenuComputeTeeRect: CGRect = .zero
    private var hitMenuVoiceModelRect: CGRect = .zero
    private var hitMenuVoiceStyleRect: CGRect = .zero
    private var hitMenuVoiceSendRect: CGRect = .zero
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
        composerField.accessibilityLabel = "Message composer"
        composerField.accessibilityIdentifier = "zeratul-composer-input"
        composerField.addTarget(self, action: #selector(handleComposerChanged), for: .editingChanged)
        view.addSubview(composerField)

        #if DEBUG
        if ProcessInfo.processInfo.environment["PSIONIC_CLEAR_WEB_STORAGE_ON_BOOT"] == "1" {
            UserDefaults.standard.removeObject(forKey: Self.voiceStyleDefaultsKey)
            UserDefaults.standard.removeObject(forKey: Self.voiceSendDefaultsKey)
            UserDefaults.standard.removeObject(forKey: Self.computeTargetDefaultsKey)
        }
        #endif
        if let savedStyle = UserDefaults.standard.string(forKey: Self.voiceStyleDefaultsKey),
           ["code", "prose", "verbatim"].contains(savedStyle)
        {
            voiceStyle = savedStyle
        }
        if let savedCompute = UserDefaults.standard.string(forKey: Self.computeTargetDefaultsKey),
           ["auto", "local", "cloud", "tee"].contains(savedCompute)
        {
            computeTarget = savedCompute
        }
        activeSessionUsingCloud = (computeTarget == "cloud" || computeTarget == "tee")
        activeCloudModelId = (computeTarget == "tee") ? Self.cloudPq4aModelId : Self.cloudFastPq4aModelId
        voiceSendOnRelease = UserDefaults.standard.bool(forKey: Self.voiceSendDefaultsKey)

        voiceHost.onVoiceEvent = { [weak self] ev in
            Task { @MainActor in
                self?.handleVoiceEvent(ev)
            }
        }
        Task { @MainActor [weak self] in
            guard let self else { return }
            let status = await self.voiceHost.getStatus()
            self.applyVoiceStatusModelBadge(status)
        }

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
        if let previewTarget = ProcessInfo.processInfo.environment["PSIONIC_PREVIEW_COMPUTE_TARGET"],
           ["auto", "local", "cloud", "tee"].contains(previewTarget)
        {
            computeTarget = previewTarget
            activeSessionUsingCloud = (previewTarget == "cloud" || previewTarget == "tee")
            activeCloudModelId = (previewTarget == "tee") ? Self.cloudPq4aModelId : Self.cloudFastPq4aModelId
        }
        if ProcessInfo.processInfo.environment["PSIONIC_OPEN_ZERATUL_MENU"] == "1" {
            menuOpen = true
            menuAnim = 1.0
        }
        if ProcessInfo.processInfo.environment["PSIONIC_OPEN_ZERATUL_VOICE_MODE"] == "1" {
            voiceModePinned = true
            voiceCardAnim = 1.0
        }
        if ProcessInfo.processInfo.environment["PSIONIC_PREVIEW_MD_BASH"] == "1" {
            let now = CACurrentMediaTime() - 10
            let rawCmd1 = "cd /Users/christopherdavid/work/openagents && git pull --ff-only origin main"
            let rawCmd2 = "cd /Users/christopherdavid/work/openagents && git status --short"
            nodes = [
                TranscriptNode(
                    id: "prev_t1", kind: .tool, text: rawCmd1,
                    toolName: "bash",
                    toolSummary: Self.formatToolSummary(name: "bash", summary: rawCmd1),
                    toolOutput: "Updating a1b2c3d..c1b0433\nFast-forward\n154 files changed, 4820 insertions(+)",
                    toolStatus: "ok", expanded: true, firstSeenAt: now
                ),
                TranscriptNode(
                    id: "prev_t2", kind: .tool, text: rawCmd2,
                    toolName: "bash",
                    toolSummary: Self.formatToolSummary(name: "bash", summary: rawCmd2),
                    toolOutput: "M apps/storybook/.storybook/preview.ts",
                    toolStatus: "ok", expanded: false, firstSeenAt: now
                ),
                TranscriptNode(
                    id: "prev_a1", kind: .assistant,
                    text: "This is a **lockfile for agent skills** — the same idea as `package-lock.json`, but for AI skill definitions instead of npm packages.\n\nWhat it pins:\n\n| Field | Purpose |\n|---|---|\n| `source` / `sourceType` | Where the skill comes from (GitHub repos: `kitlangton/skills`, `vercel-labs/ui`) |\n| `commit` | Exact git commit hash — freezes the skill to a known-good revision |\n| `computedHash` | SHA-256 integrity check so the skill content can't silently drift |\n| `skillPath` | Where the skill's `SKILL.md` lives in the fetched repo |\n\nCurrently it locks two skills:\n- **effect** — from `kitlangton/skills`\n- **ui-sdk** — from `vercel-labs/ui`",
                    firstSeenAt: now
                )
            ]
        }
        if ProcessInfo.processInfo.environment["PSIONIC_PREVIEW_LOCAL_ERROR"] == "1" {
            lastUserPrompt = "Explain the active Metal pipeline state."
            nodes.append(TranscriptNode(id: "u_prev", kind: .user, text: lastUserPrompt))
            nodes.append(TranscriptNode(
                id: "err_prev",
                kind: .error,
                text: "Local Metal GPU busy: psionic-qwen4-serve (pid 77244) is using the single heavy-model slot."
            ))
        }
        if ProcessInfo.processInfo.environment["PSIONIC_PREVIEW_THINKING_TRACE"] == "1" {
            activeSessionUsingCloud = true
            activeCloudModelId = Self.cloudFastPq4aModelId
            nodes.append(TranscriptNode(id: "u_1", kind: .user, text: "U there?"))
            nodes.append(TranscriptNode(
                id: "th_1",
                kind: .thinking,
                text: "Quick availability ping from paired iPhone. Route effort low and answer concisely.",
                expanded: false,
                streaming: false,
                thinkingDurationSec: 0.7
            ))
            nodes.append(TranscriptNode(id: "a_1", kind: .assistant, text: "Yes — right here on Cloud PQ4A. What are we shipping?"))
            nodes.append(TranscriptNode(id: "u_2", kind: .user, text: "Trace why Zeratul stays under 4K tokens."))
            let liveStream = ProcessInfo.processInfo.environment["PSIONIC_PREVIEW_THINKING_STREAMING"] == "1"
            nodes.append(TranscriptNode(
                id: "th_2",
                kind: .thinking,
                text: "Checking Zeratul S1 controller invariants:\n1. GoalSpec + bounded Evidence recall replace 30K raw chat history.\n2. Concurrent Zealot RLM ranking + route triage keep Round 0 sub-second.\n3. Dynamic reasoning effort stays auto -> low on quick turns.",
                expanded: true,
                streaming: liveStream,
                thinkingDurationSec: liveStream ? nil : 0.9
            ))
            if liveStream {
                sessionStatus = "running"
                activeActivity = "Thinking..."
            } else {
                nodes.append(TranscriptNode(
                    id: "a_2",
                    kind: .assistant,
                    text: "Zeratul compiles a fresh `<4K` `[GoalSpec]` micro-context each round instead of re-sending full transcript history, hitting `~745ms` TTFT on `openagents/pq4a`."
                ))
            }
        }
        #endif
        if ProcessInfo.processInfo.environment["PSIONIC_PREVIEW_LOCAL_ERROR"] != "1"
            && ProcessInfo.processInfo.environment["PSIONIC_PREVIEW_MD_BASH"] != "1"
            && ProcessInfo.processInfo.environment["PSIONIC_PREVIEW_THINKING_TRACE"] != "1"
        {
            bootstrapHostAndSessions()
        }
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
        if isVoiceDictating {
            cancelDictation(reason: "resign_active")
        }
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
        reloadHostsFromVault()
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
                    ensureIdleSessionPrewarmed()
                }
            }
        } catch {
            if activeActivity == "Connecting..." {
                activeActivity = ""
            }
        }
    }

    private func connectFreshSessionStream(
        hostId: String,
        sessionId: String,
        title: String,
        usingCloud: Bool,
        preserveOptimisticNodes: Bool = false
    ) async {
        if let old = activeStreamId {
            serverLink.closeSseStream(streamId: old)
            activeStreamId = nil
        }
        activeHostId = hostId
        activeSessionId = sessionId
        activeSessionTitle = title
        activeSessionUsingCloud = usingCloud
        if !preserveOptimisticNodes {
            nodes = []
        }
        approvals = []
        lastSeq = 0
        sessionStatus = "idle"
        turnStartedAt = nil

        let sid = "zg_\(UUID().uuidString.prefix(12))"
        activeStreamId = sid
        do {
            try await serverLink.openSseStream(
                streamId: sid,
                hostId: hostId,
                path: "/api/session/\(sessionId)/log",
                query: ["after": "0", "follow": "true"]
            )
            activeActivity = ""
            isFollowingTail = true
            scrollToBottomActive = true
        } catch {
            activeActivity = ""
            appendErrorNode(error.localizedDescription)
        }
    }

    private func ensureIdleSessionPrewarmed() {
        guard activeSessionId == nil,
              idleSessionPrewarmTask == nil,
              !hosts.isEmpty
        else { return }
        let env = ProcessInfo.processInfo.environment
        if env["PSIONIC_PREVIEW_LOCAL_ERROR"] == "1"
            || env["PSIONIC_PREVIEW_MD_BASH"] == "1"
            || env["PSIONIC_PREVIEW_THINKING_TRACE"] == "1"
        {
            return
        }
        let task = Task { @MainActor [weak self] in
            guard let self else { return }
            defer { self.idleSessionPrewarmTask = nil }
            await self.startNewSessionAndOptionallySend(nil)
        }
        idleSessionPrewarmTask = task
    }

    private func openSession(hostId: String, sessionId: String) async {
        idleSessionPrewarmTask?.cancel()
        idleSessionPrewarmTask = nil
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
            var serverMetaStatus: String?
            async let metaReq = serverLink.performAuthenticatedRequest(
                hostId: hostId, method: "GET", path: "/api/session/\(sessionId)", query: nil, body: nil, timeoutMs: 6000
            )
            async let logReq = serverLink.performAuthenticatedRequest(
                hostId: hostId,
                method: "GET",
                path: "/api/session/\(sessionId)/log",
                query: ["after": "0", "follow": "false"],
                body: nil,
                timeoutMs: 8000
            )
            let (metaResp, logResp) = try await (metaReq, logReq)
            if metaResp.status >= 200 && metaResp.status < 300,
               let data = metaResp.body.data(using: .utf8),
               let meta = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
            {
                activeSessionTitle = (meta["title"] as? String) ?? "Zeratul"
                let st = (meta["status"] as? String) ?? "idle"
                serverMetaStatus = st
                sessionStatus = st
                let metaIsCloud = Self.isCloudModelMetadata(meta)
                let wantCloud = metaIsCloud || computeTarget == "cloud" || computeTarget == "tee"
                activeSessionUsingCloud = wantCloud
                let metaModel = ((meta["model"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                if computeTarget == "tee" {
                    activeCloudModelId = Self.cloudPq4aModelId
                } else if computeTarget == "cloud" {
                    activeCloudModelId = Self.cloudFastPq4aModelId
                } else if metaModel == Self.cloudPq4aModelId || metaModel == Self.cloudFastPq4aModelId {
                    // Upgrade legacy auto-fallback sessions onto fast Cloud TPU PQ4A unless TEE was pinned
                    activeCloudModelId = Self.cloudFastPq4aModelId
                }
                turnStartedAt = (sessionStatus == "running") ? CACurrentMediaTime() : nil
                // Repair/upgrade existing sessions asynchronously so opening a thread never blocks on a 2nd sequential RPC
                if sessionStatus != "running" {
                    let metaStrategy = ((meta["executionStrategy"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                    let metaEffort = ((meta["reasoningEffort"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                    let targetModel = wantCloud ? activeCloudModelId : Self.zeratulModelId
                    let needsRepair = (metaModel != targetModel)
                        || (metaStrategy != "zeratul-crafted")
                        || (metaEffort == "xhigh" || metaEffort == "high" || metaEffort.isEmpty)
                    if needsRepair {
                        var repairCfg: [String: Any] = [
                            "model": targetModel,
                            "provider": wantCloud ? "openagents" : "psionic-local",
                            "executionStrategy": "zeratul-crafted"
                        ]
                        if metaEffort == "xhigh" || metaEffort.isEmpty {
                            repairCfg["reasoningEffort"] = "auto"
                        }
                        if let rd = try? JSONSerialization.data(withJSONObject: repairCfg),
                           let rs = String(data: rd, encoding: .utf8)
                        {
                            let link = serverLink
                            Task {
                                _ = try? await link.performAuthenticatedRequest(
                                    hostId: hostId,
                                    method: "POST",
                                    path: "/api/session/\(sessionId)/config",
                                    query: nil,
                                    body: rs,
                                    timeoutMs: 6000
                                )
                            }
                        }
                    }
                }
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

            if logResp.status >= 200 && logResp.status < 300 {
                let entries = Self.parseSseJsonEntries(from: logResp.body)
                applyLogEntries(entries, isInitialHydration: true)
            }
            if let st = serverMetaStatus, st == "idle" || st == "error" || st == "stopped" {
                settleStreaming()
                sessionStatus = st
                turnStartedAt = nil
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

    private static func extractServerErrorMessage(from body: String) -> String? {
        guard let data = body.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { return nil }
        for key in ["message", "error", "detail"] {
            if let s = (obj[key] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty {
                return s.count > 260 ? String(s.prefix(257)) + "..." : s
            }
        }
        return nil
    }

    private func truncatedText(_ text: String, style: Cui3dGlyphAtlas.Style, maxWidth: Float) -> String {
        guard maxWidth > 12, let atlas else { return maxWidth > 12 ? text : "" }
        if atlas.measureWidth(text, style: style) <= maxWidth { return text }
        let ellipsis = "..."
        let ellW = atlas.measureWidth(ellipsis, style: style)
        var out = ""
        var width: Float = 0
        for ch in text {
            let s = String(ch)
            let cw = atlas.measureWidth(s, style: style)
            if width + cw + ellW > maxWidth { break }
            out.append(ch)
            width += cw
        }
        return out.isEmpty ? ellipsis : out + ellipsis
    }

    static func shouldFallbackLocalToCloudPq4a(status: Int, detail: String?) -> Bool {
        if status == 401 || status == 403 || status == 409 { return false }
        let lower = (detail ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if lower.contains("unauthorized")
            || lower.contains("invalid bearer")
            || lower.contains("not paired")
            || lower.contains("already exists")
            || lower.contains("servershuttingdown")
        {
            return false
        }
        if status == 400 || status == 408 || status == 429 || status >= 500 || status == 0 {
            if lower.isEmpty {
                return status >= 500 || status == 408 || status == 0
            }
            let markers = [
                "local metal gpu busy",
                "heavy metal lock",
                "psionic-metal-heavy.lock",
                "no local psionic model",
                "gpu queue wedged",
                "failed to launch",
                "insufficient gpu vram",
                "cuda_error_out_of_memory",
                "out of memory",
                "econnrefused",
                "connection refused",
                "127.0.0.1:8093",
                "localhost:8093",
                "fetch failed",
                "timed out",
                "timeout",
                "local psionic server",
                "psionic-qwen4-serve"
            ]
            if markers.contains(where: { lower.contains($0) }) {
                return true
            }
            if status == 502 || status == 503 || status == 504 {
                return true
            }
        }
        return false
    }

    static func buildSessionCreatePayload(
        sessionId: String,
        title: String,
        useCloud: Bool,
        cloudModel: String = PureGpuZeratulViewController.cloudFastPq4aModelId
    ) -> [String: Any] {
        if useCloud {
            return [
                "sessionID": sessionId,
                "title": title,
                "permissionMode": "bypassPermissions",
                "reasoningEffort": "auto",
                "model": cloudModel,
                "provider": "openagents",
                "executionStrategy": "zeratul-crafted"
            ]
        }
        return [
            "sessionID": sessionId,
            "title": title,
            "permissionMode": "bypassPermissions",
            "reasoningEffort": "auto",
            "model": Self.zeratulModelId,
            "executionStrategy": "zeratul-crafted"
        ]
    }

    static func isCloudModelMetadata(_ meta: [String: Any]) -> Bool {
        let model = ((meta["model"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let provider = ((meta["provider"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if model.hasPrefix("openagents/") || model.hasPrefix("confidential/") || model == "pq4a-confidential" {
            return true
        }
        return provider == "openagents"
    }

    private var preferredCloudModelForTarget: String {
        (computeTarget == "tee") ? Self.cloudPq4aModelId : Self.cloudFastPq4aModelId
    }

    private func setComputeTarget(_ next: String) {
        guard ["auto", "local", "cloud", "tee"].contains(next) else { return }
        computeTarget = next
        UserDefaults.standard.set(next, forKey: Self.computeTargetDefaultsKey)
        if next == "cloud" {
            activeSessionUsingCloud = true
            activeCloudModelId = Self.cloudFastPq4aModelId
        } else if next == "tee" {
            activeSessionUsingCloud = true
            activeCloudModelId = Self.cloudPq4aModelId
        } else if next == "local" {
            activeSessionUsingCloud = false
        }
        if let hid = activeHostId, let sid = activeSessionId {
            let wantCloud = (next == "cloud" || next == "tee")
            let targetCloudModel = (next == "tee") ? Self.cloudPq4aModelId : Self.cloudFastPq4aModelId
            Task { @MainActor in
                if wantCloud {
                    _ = await self.switchActiveSessionToCloudPq4a(
                        hostId: hid,
                        sessionId: sid,
                        preferredModel: targetCloudModel,
                        allowSecondaryTierFallback: next != "tee"
                    )
                } else if next == "local" {
                    let cfg: [String: Any] = [
                        "model": Self.zeratulModelId,
                        "provider": "psionic-local",
                        "executionStrategy": "zeratul-crafted",
                        "reasoningEffort": "auto"
                    ]
                    if let d = try? JSONSerialization.data(withJSONObject: cfg),
                       let s = String(data: d, encoding: .utf8)
                    {
                        _ = try? await self.serverLink.performAuthenticatedRequest(
                            hostId: hid,
                            method: "POST",
                            path: "/api/session/\(sid)/config",
                            query: nil,
                            body: s,
                            timeoutMs: 12000
                        )
                    }
                    self.activeSessionUsingCloud = false
                }
            }
        }
    }

    private func switchActiveSessionToCloudPq4a(
        hostId: String,
        sessionId: String,
        preferredModel: String? = nil,
        allowSecondaryTierFallback: Bool = true
    ) async -> Bool {
        let primaryModel = preferredModel ?? preferredCloudModelForTarget
        let candidates: [String] = (allowSecondaryTierFallback && primaryModel != Self.cloudPq4aModelId)
            ? [primaryModel, Self.cloudPq4aModelId]
            : [primaryModel]

        for candidate in candidates {
            let cfg: [String: Any] = [
                "model": candidate,
                "provider": "openagents",
                "executionStrategy": "zeratul-crafted",
                "reasoningEffort": "auto"
            ]
            if let d = try? JSONSerialization.data(withJSONObject: cfg),
               let s = String(data: d, encoding: .utf8),
               let res = try? await serverLink.performAuthenticatedRequest(
                   hostId: hostId,
                   method: "POST",
                   path: "/api/session/\(sessionId)/config",
                   query: nil,
                   body: s,
                   timeoutMs: 12000
               ),
               res.status >= 200 && res.status < 300
            {
                activeSessionUsingCloud = true
                activeCloudModelId = candidate
                return true
            }
        }
        // Fallback if /config is unsupported or session vanished: create fresh cloud PQ4A session
        for candidate in candidates {
            let clientId = "ses_\(Int64(Date().timeIntervalSince1970 * 1000))_\(Int.random(in: 1000...9999))"
            let createObj = Self.buildSessionCreatePayload(
                sessionId: clientId,
                title: activeSessionTitle.isEmpty ? "Zeratul thread" : activeSessionTitle,
                useCloud: true,
                cloudModel: candidate
            )
            if let cd = try? JSONSerialization.data(withJSONObject: createObj),
               let cs = String(data: cd, encoding: .utf8),
               let cres = try? await serverLink.performAuthenticatedRequest(
                   hostId: hostId,
                   method: "POST",
                   path: "/api/session",
                   query: nil,
                   body: cs,
                   timeoutMs: 18000
               ),
               cres.status >= 200 && cres.status < 300
            {
                var newId = clientId
                if let d = cres.body.data(using: .utf8),
                   let obj = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
                   let serverId = obj["id"] as? String ?? obj["sessionID"] as? String
                {
                    newId = serverId
                }
                activeCloudModelId = candidate
                await connectFreshSessionStream(
                    hostId: hostId,
                    sessionId: newId,
                    title: activeSessionTitle.isEmpty ? "Zeratul thread" : activeSessionTitle,
                    usingCloud: true,
                    preserveOptimisticNodes: true
                )
                return true
            }
        }
        return false
    }

    private func startNewSessionAndOptionallySend(_ prompt: String?) async {
        reloadHostsFromVault()
        guard let hostId = activeHostId ?? hosts.first?.hostId else {
            sessionStatus = "error"
            turnStartedAt = nil
            activeActivity = ""
            appendErrorNode("No Mac paired. Open Menu -> Pair to connect.")
            return
        }
        if hosts.first(where: { $0.hostId == hostId })?.reachability != "connected" {
            activeActivity = "Connecting..."
            _ = await serverLink.raceHosts(targetHostId: hostId)
            reloadHostsFromVault()
        }
        if prompt == nil {
            if let old = activeStreamId {
                serverLink.closeSseStream(streamId: old)
                activeStreamId = nil
            }
            activeSessionId = nil
            activeSessionTitle = "Zeratul"
            activeSessionUsingCloud = (computeTarget == "cloud" || computeTarget == "tee")
            activeCloudModelId = preferredCloudModelForTarget
            nodes = []
            approvals = []
            lastSeq = 0
            scrollY = 0
            scrollVel = 0
            sessionStatus = "idle"
            turnStartedAt = nil
        }
        let clientId = "ses_\(Int64(Date().timeIntervalSince1970 * 1000))_\(Int.random(in: 1000...9999))"
        let titleStr = prompt.map { String($0.prefix(40)) } ?? "Zeratul thread"
        let preferCloudInitially = (computeTarget == "cloud" || computeTarget == "tee")
        let initialCloudModel = preferredCloudModelForTarget
        let initialBodyObj = Self.buildSessionCreatePayload(
            sessionId: clientId,
            title: titleStr,
            useCloud: preferCloudInitially,
            cloudModel: initialCloudModel
        )
        guard let bodyData = try? JSONSerialization.data(withJSONObject: initialBodyObj),
              let bodyStr = String(data: bodyData, encoding: .utf8)
        else { return }

        activeActivity = preferCloudInitially ? "Connecting Cloud PQ4A..." : "Starting..."
        var usedCloudFallback = preferCloudInitially
        var finalRes: (status: Int, body: String)?
        do {
            let res = try await serverLink.performAuthenticatedRequest(
                hostId: hostId, method: "POST", path: "/api/session", query: nil, body: bodyStr, timeoutMs: 25000
            )
            if res.status >= 200 && res.status < 300 {
                if preferCloudInitially { activeCloudModelId = initialCloudModel }
                finalRes = (res.status, res.body)
            } else {
                let detail = Self.extractServerErrorMessage(from: res.body)
                if !preferCloudInitially && computeTarget == "auto" && Self.shouldFallbackLocalToCloudPq4a(status: res.status, detail: detail) {
                    activeActivity = "Local busy · Switching to Cloud PQ4A..."
                    for candidate in [Self.cloudFastPq4aModelId, Self.cloudPq4aModelId] {
                        let cloudId = "ses_\(Int64(Date().timeIntervalSince1970 * 1000))_\(Int.random(in: 1000...9999))"
                        let fbObj = Self.buildSessionCreatePayload(sessionId: cloudId, title: titleStr, useCloud: true, cloudModel: candidate)
                        if let fbData = try? JSONSerialization.data(withJSONObject: fbObj),
                           let fbStr = String(data: fbData, encoding: .utf8),
                           let fbRes = try? await serverLink.performAuthenticatedRequest(
                               hostId: hostId, method: "POST", path: "/api/session", query: nil, body: fbStr, timeoutMs: 20000
                           ),
                           fbRes.status >= 200 && fbRes.status < 300
                        {
                            usedCloudFallback = true
                            activeCloudModelId = candidate
                            finalRes = (fbRes.status, fbRes.body)
                            break
                        }
                    }
                    if finalRes == nil { finalRes = (res.status, res.body) }
                } else if preferCloudInitially && computeTarget == "cloud" {
                    // Secondary failover from Cloud TPU -> Confidential H100 TEE if TPU returns non-2xx
                    let teeId = "ses_\(Int64(Date().timeIntervalSince1970 * 1000))_\(Int.random(in: 1000...9999))"
                    let teeObj = Self.buildSessionCreatePayload(sessionId: teeId, title: titleStr, useCloud: true, cloudModel: Self.cloudPq4aModelId)
                    if let td = try? JSONSerialization.data(withJSONObject: teeObj),
                       let ts = String(data: td, encoding: .utf8),
                       let tRes = try? await serverLink.performAuthenticatedRequest(
                           hostId: hostId, method: "POST", path: "/api/session", query: nil, body: ts, timeoutMs: 20000
                       ),
                       tRes.status >= 200 && tRes.status < 300
                    {
                        activeCloudModelId = Self.cloudPq4aModelId
                        finalRes = (tRes.status, tRes.body)
                    } else {
                        finalRes = (res.status, res.body)
                    }
                } else {
                    finalRes = (res.status, res.body)
                }
            }
        } catch {
            if !preferCloudInitially && computeTarget == "auto" && Self.shouldFallbackLocalToCloudPq4a(status: 0, detail: error.localizedDescription) {
                activeActivity = "Local unreachable · Switching to Cloud PQ4A..."
                for candidate in [Self.cloudFastPq4aModelId, Self.cloudPq4aModelId] {
                    let cloudId = "ses_\(Int64(Date().timeIntervalSince1970 * 1000))_\(Int.random(in: 1000...9999))"
                    let fbObj = Self.buildSessionCreatePayload(sessionId: cloudId, title: titleStr, useCloud: true, cloudModel: candidate)
                    if let fbData = try? JSONSerialization.data(withJSONObject: fbObj),
                       let fbStr = String(data: fbData, encoding: .utf8),
                       let fbRes = try? await serverLink.performAuthenticatedRequest(
                           hostId: hostId, method: "POST", path: "/api/session", query: nil, body: fbStr, timeoutMs: 20000
                       ),
                       fbRes.status >= 200 && fbRes.status < 300
                    {
                        usedCloudFallback = true
                        activeCloudModelId = candidate
                        finalRes = (fbRes.status, fbRes.body)
                        break
                    }
                }
            }
            if finalRes == nil {
                sessionStatus = "idle"
                turnStartedAt = nil
                activeActivity = ""
                appendErrorNode(error.localizedDescription)
                return
            }
        }

        guard let settled = finalRes else { return }
        guard settled.status >= 200 && settled.status < 300 else {
            sessionStatus = "idle"
            turnStartedAt = nil
            activeActivity = ""
            if let detail = Self.extractServerErrorMessage(from: settled.body) {
                appendErrorNode("Could not start thread (HTTP \(settled.status)): \(detail)")
            } else {
                appendErrorNode("Could not start thread (HTTP \(settled.status))")
            }
            return
        }
        var newId = clientId
        var serverReportedCloud = usedCloudFallback
        var resolvedTitle = titleStr
        if let d = settled.body.data(using: .utf8),
           let obj = try? JSONSerialization.jsonObject(with: d) as? [String: Any]
        {
            if let serverId = obj["id"] as? String ?? obj["sessionID"] as? String {
                newId = serverId
            }
            if let serverTitle = (obj["title"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
               !serverTitle.isEmpty
            {
                resolvedTitle = serverTitle
            }
            if Self.isCloudModelMetadata(obj) {
                serverReportedCloud = true
            }
        }
        await connectFreshSessionStream(
            hostId: hostId,
            sessionId: newId,
            title: resolvedTitle,
            usingCloud: serverReportedCloud
        )
        if let p = prompt, !p.isEmpty {
            await dispatchSinglePromptSerial(p)
        }
        Task { @MainActor in
            await self.refreshHostsAndSessions(preserveCurrent: true)
        }
    }

    private func sendPromptToActiveSession(_ text: String) async {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        pendingPromptQueue.append(trimmed)
        guard !isDrainingPrompts else { return }
        isDrainingPrompts = true
        defer { isDrainingPrompts = false }

        while !pendingPromptQueue.isEmpty {
            let nextPrompt = pendingPromptQueue.removeFirst()
            await dispatchSinglePromptSerial(nextPrompt)
        }
    }

    private func dispatchSinglePromptSerial(_ trimmed: String) async {
        lastUserPrompt = trimmed
        didAutoFallbackCurrentTurn = false

        if activeSessionId == nil, let inFlight = idleSessionPrewarmTask {
            await inFlight.value
        }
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
        turnStartedAt = CACurrentMediaTime()
        activeActivity = activeSessionUsingCloud ? "Thinking · Cloud PQ4A..." : "Thinking..."
        isFollowingTail = true
        scrollToBottomActive = true

        let wireModel = activeSessionUsingCloud ? activeCloudModelId : Self.zeratulModelId
        let makeBody = { (targetModel: String) -> String? in
            let msgId = "msg_\(UUID().uuidString.prefix(12))"
            let payload: [String: Any] = [
                "prompt": trimmed,
                "model": targetModel,
                "permissionMode": "bypassPermissions",
                "clientMessageId": msgId,
                "metadata": [
                    "clientMessageId": msgId,
                    "source": "psionic-mobile",
                    "model": targetModel
                ]
            ]
            guard let d = try? JSONSerialization.data(withJSONObject: payload) else { return nil }
            return String(data: d, encoding: .utf8)
        }
        guard let bodyStr = makeBody(wireModel) else { return }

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
                let detail = Self.extractServerErrorMessage(from: res.body)
                if !activeSessionUsingCloud && computeTarget == "auto" && Self.shouldFallbackLocalToCloudPq4a(status: res.status, detail: detail) {
                    didAutoFallbackCurrentTurn = true
                    activeActivity = "Switching to Cloud PQ4A..."
                    if await switchActiveSessionToCloudPq4a(hostId: hostId, sessionId: sessionId),
                       let activeSid = activeSessionId,
                       let retryBody = makeBody(activeCloudModelId),
                       let retryRes = try? await serverLink.performAuthenticatedRequest(
                           hostId: hostId,
                           method: "POST",
                           path: "/api/session/\(activeSid)/prompt",
                           query: nil,
                           body: retryBody,
                           timeoutMs: 20000
                       ),
                       retryRes.status >= 200 && retryRes.status < 300
                    {
                        activeActivity = "Thinking · Cloud PQ4A..."
                        return
                    }
                }
                sessionStatus = "error"
                turnStartedAt = nil
                activeActivity = ""
                if let detail {
                    appendErrorNode("Send failed (HTTP \(res.status)): \(detail)")
                } else {
                    appendErrorNode("Send failed (HTTP \(res.status))")
                }
            }
        } catch {
            if !activeSessionUsingCloud && computeTarget == "auto" && Self.shouldFallbackLocalToCloudPq4a(status: 0, detail: error.localizedDescription) {
                didAutoFallbackCurrentTurn = true
                activeActivity = "Switching to Cloud PQ4A..."
                if await switchActiveSessionToCloudPq4a(hostId: hostId, sessionId: sessionId),
                   let activeSid = activeSessionId,
                   let retryBody = makeBody(activeCloudModelId),
                   let retryRes = try? await serverLink.performAuthenticatedRequest(
                       hostId: hostId,
                       method: "POST",
                       path: "/api/session/\(activeSid)/prompt",
                       query: nil,
                       body: retryBody,
                       timeoutMs: 20000
                   ),
                   retryRes.status >= 200 && retryRes.status < 300
                {
                    activeActivity = "Thinking · Cloud PQ4A..."
                    return
                }
            }
            sessionStatus = "error"
            turnStartedAt = nil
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
        turnStartedAt = nil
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
                if turnStartedAt == nil { turnStartedAt = CACurrentMediaTime() }
                activeActivity = "Thinking..."
                settleStreaming()
                if let p = entry["prompt"] as? String, !p.isEmpty {
                    lastUserPrompt = p
                    let alreadyOpt = nodes.last?.kind == .user && nodes.last?.text == p
                    if !alreadyOpt {
                        nodes.append(TranscriptNode(id: "u_\(seq)", kind: .user, text: p, firstSeenAt: isInitialHydration ? now - 10 : now))
                    }
                }
            } else if type == "turn_end" || type == "turn_complete" || type == "turn_aborted" {
                settleStreaming()
                if approvals.isEmpty {
                    sessionStatus = "idle"
                    turnStartedAt = nil
                }
                activeActivity = ""
            } else if type == "turn_error" {
                settleStreaming()
                let msg = (entry["error"] as? String) ?? (entry["message"] as? String) ?? "Turn error"
                let hasStreamingAssistant = nodes.contains(where: { $0.kind == .assistant && !$0.text.isEmpty })
                if !isInitialHydration,
                   !hasStreamingAssistant,
                   !activeSessionUsingCloud,
                   computeTarget == "auto",
                   !didAutoFallbackCurrentTurn,
                   !lastUserPrompt.isEmpty,
                   let hid = activeHostId,
                   let sid = activeSessionId,
                   Self.shouldFallbackLocalToCloudPq4a(status: 503, detail: msg)
                {
                    didAutoFallbackCurrentTurn = true
                    activeActivity = "Local busy · Switching to Cloud PQ4A..."
                    let retryPrompt = lastUserPrompt
                    Task { @MainActor in
                        if await self.switchActiveSessionToCloudPq4a(hostId: hid, sessionId: sid) {
                            if self.nodes.last?.kind == .user && self.nodes.last?.text == retryPrompt {
                                self.nodes.removeLast()
                            }
                            await self.sendPromptToActiveSession(retryPrompt)
                        } else {
                            self.sessionStatus = "error"
                            self.turnStartedAt = nil
                            self.activeActivity = ""
                            self.appendErrorNode(msg)
                        }
                    }
                    continue
                }
                sessionStatus = "error"
                turnStartedAt = nil
                activeActivity = ""
                if !nodes.contains(where: { $0.kind == .error && $0.text == msg }) {
                    appendErrorNode(msg)
                }
            } else if type == "turn_event", let ev = entry["event"] as? [String: Any] {
                let tag = (ev["_tag"] as? String) ?? ""
                if tag == "Delta" {
                    let delta = (ev["text"] as? String) ?? ""
                    guard !delta.isEmpty else { continue }
                    settleStreamingThinking(now: now, isInitialHydration: isInitialHydration)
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
                    let rDelta = (ev["text"] as? String) ?? ""
                    sessionStatus = "running"
                    activeActivity = "Thinking..."
                    guard !rDelta.isEmpty else { continue }
                    let lastBoundary = nodes.indices.reversed().first(where: { nodes[$0].kind == .user || nodes[$0].kind == .tool }) ?? -1
                    if let idx = nodes.indices.reversed().first(where: { $0 > lastBoundary && nodes[$0].kind == .thinking && nodes[$0].streaming }) {
                        nodes[idx].text += rDelta
                    } else {
                        nodes.append(TranscriptNode(
                            id: "th_\(seq)",
                            kind: .thinking,
                            text: rDelta,
                            expanded: !isInitialHydration,
                            streaming: true,
                            firstSeenAt: isInitialHydration ? now - 10 : now
                        ))
                    }
                } else if tag == "Done" {
                    settleStreamingThinking(now: now, isInitialHydration: isInitialHydration)
                    let fullReasoning = ((ev["reasoning"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                    let full = (ev["text"] as? String) ?? ""
                    let lastBoundary = nodes.indices.reversed().first(where: { nodes[$0].kind == .user || nodes[$0].kind == .tool }) ?? -1
                    if !fullReasoning.isEmpty {
                        if let thIdx = nodes.indices.reversed().first(where: { $0 > lastBoundary && nodes[$0].kind == .thinking }) {
                            if nodes[thIdx].text.count < fullReasoning.count {
                                nodes[thIdx].text = fullReasoning
                            }
                            nodes[thIdx].streaming = false
                            if !nodes[thIdx].userToggledThinking { nodes[thIdx].expanded = false }
                        } else {
                            let thNode = TranscriptNode(
                                id: "th_done_\(seq)",
                                kind: .thinking,
                                text: fullReasoning,
                                expanded: false,
                                streaming: false,
                                firstSeenAt: isInitialHydration ? now - 10 : now
                            )
                            if let aIdx = nodes.indices.reversed().first(where: { $0 > lastBoundary && nodes[$0].kind == .assistant }) {
                                nodes.insert(thNode, at: aIdx)
                            } else {
                                nodes.append(thNode)
                            }
                        }
                    }
                    if let idx = nodes.indices.reversed().first(where: { nodes[$0].kind == .assistant && nodes[$0].streaming }) {
                        if !full.isEmpty { nodes[idx].text = full }
                        nodes[idx].streaming = false
                    } else if !full.isEmpty {
                        nodes.append(TranscriptNode(id: "a_\(seq)", kind: .assistant, text: full, streaming: false, firstSeenAt: isInitialHydration ? now - 10 : now))
                    }
                    activeActivity = ""
                    if approvals.isEmpty && !nodes.contains(where: { $0.kind == .tool && $0.toolStatus == "running" }) {
                        sessionStatus = "idle"
                        turnStartedAt = nil
                    }
                } else if tag == "ToolCallStart" {
                    settleStreamingThinking(now: now, isInitialHydration: isInitialHydration)
                    let cid = (ev["id"] as? String) ?? "tc_\(seq)"
                    let name = (ev["name"] as? String) ?? "tool"
                    let rawSummary = (ev["summary"] as? String) ?? (ev["preview"] as? String) ?? ""
                    let cmdFromArgs = Self.extractCommandFromRawArgs(ev["rawArgs"] as? String)
                    let displaySum = Self.formatToolSummary(name: name, summary: cmdFromArgs ?? rawSummary)
                    activeActivity = displaySum.isEmpty ? "Running \(name)..." : "Running \(name) · \(String(displaySum.prefix(24)))..."
                    sessionStatus = "running"
                    if let idx = nodes.firstIndex(where: { $0.id == cid }) {
                        nodes[idx].toolName = name
                        nodes[idx].toolSummary = displaySum
                        nodes[idx].toolStatus = "running"
                        if let fullCmd = cmdFromArgs, !fullCmd.isEmpty {
                            nodes[idx].text = fullCmd
                        }
                    } else {
                        nodes.append(TranscriptNode(
                            id: cid, kind: .tool, text: cmdFromArgs ?? (displaySum.isEmpty ? name : displaySum),
                            toolName: name, toolSummary: displaySum, toolStatus: "running",
                            firstSeenAt: isInitialHydration ? now - 10 : now
                        ))
                    }
                } else if tag == "ToolCallResult" {
                    let cid = (ev["id"] as? String) ?? "tc_\(seq)"
                    let name = (ev["name"] as? String) ?? "tool"
                    let ok = (ev["ok"] as? Bool) ?? true
                    let preview = ((ev["preview"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                    let fullContent = ((ev["content"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                    let cmdFromArgs = Self.extractCommandFromRawArgs(ev["rawArgs"] as? String)
                    let combinedOut: String = {
                        if !fullContent.isEmpty {
                            return String(fullContent.prefix(1200))
                        }
                        return String(preview.prefix(600))
                    }()
                    if let idx = nodes.firstIndex(where: { $0.id == cid }) {
                        nodes[idx].toolStatus = ok ? "ok" : "error"
                        if let fullCmd = cmdFromArgs, !fullCmd.isEmpty {
                            nodes[idx].toolSummary = Self.formatToolSummary(name: name, summary: fullCmd)
                            nodes[idx].text = fullCmd
                        }
                        if !combinedOut.isEmpty {
                            nodes[idx].toolOutput = combinedOut
                        }
                        // Force re-layout on result arrival
                        nodes[idx].layoutWidth = 0
                    } else {
                        let sum = Self.formatToolSummary(name: name, summary: cmdFromArgs ?? preview)
                        nodes.append(TranscriptNode(
                            id: cid, kind: .tool, text: cmdFromArgs ?? name,
                            toolName: name, toolSummary: sum, toolOutput: combinedOut,
                            toolStatus: ok ? "ok" : "error",
                            firstSeenAt: isInitialHydration ? now - 10 : now
                        ))
                    }
                } else if tag == "TurnError" || tag == "Error" {
                    let msg = (ev["message"] as? String) ?? (ev["error"] as? String) ?? "Turn error"
                    let hasStreamingAssistant = nodes.contains(where: { $0.kind == .assistant && $0.streaming })
                    if !isInitialHydration,
                       !hasStreamingAssistant,
                       !activeSessionUsingCloud,
                       computeTarget == "auto",
                       !didAutoFallbackCurrentTurn,
                       !lastUserPrompt.isEmpty,
                       let hid = activeHostId,
                       let sid = activeSessionId,
                       Self.shouldFallbackLocalToCloudPq4a(status: 503, detail: msg)
                    {
                        didAutoFallbackCurrentTurn = true
                        activeActivity = "Local busy · Switching to Cloud PQ4A..."
                        let retryPrompt = lastUserPrompt
                        Task { @MainActor in
                            if await self.switchActiveSessionToCloudPq4a(hostId: hid, sessionId: sid) {
                                if self.nodes.last?.kind == .user && self.nodes.last?.text == retryPrompt {
                                    self.nodes.removeLast()
                                }
                                await self.sendPromptToActiveSession(retryPrompt)
                            } else {
                                self.sessionStatus = "error"
                                self.turnStartedAt = nil
                                self.activeActivity = ""
                                self.appendErrorNode(msg)
                            }
                        }
                        continue
                    }
                    sessionStatus = "error"
                    turnStartedAt = nil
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

    private func settleStreamingThinking(now: CFTimeInterval, isInitialHydration: Bool) {
        for i in nodes.indices where nodes[i].kind == .thinking && nodes[i].streaming {
            nodes[i].streaming = false
            if !isInitialHydration && nodes[i].thinkingDurationSec == nil {
                nodes[i].thinkingDurationSec = max(0.1, now - nodes[i].firstSeenAt)
            }
            if !nodes[i].userToggledThinking {
                nodes[i].expanded = false
            }
        }
    }

    private func settleStreaming() {
        let now = CACurrentMediaTime()
        settleStreamingThinking(now: now, isInitialHydration: false)
        for i in nodes.indices {
            nodes[i].streaming = false
        }
    }

    func ingestTestLogEntries(_ entries: [[String: Any]], isInitialHydration: Bool) {
        applyLogEntries(entries, isInitialHydration: isInitialHydration)
    }

    func debugTranscriptSnapshot() -> [(kind: String, text: String, expanded: Bool, streaming: Bool)] {
        nodes.map { n in
            let k: String
            switch n.kind {
            case .user: k = "user"
            case .thinking: k = "thinking"
            case .assistant: k = "assistant"
            case .tool: k = "tool"
            case .system: k = "system"
            case .error: k = "error"
            }
            return (kind: k, text: n.text, expanded: n.expanded, streaming: n.streaming)
        }
    }

    private func appendErrorNode(_ msg: String) {
        nodes.append(TranscriptNode(id: "err_\(Int64(Date().timeIntervalSince1970 * 1000))", kind: .error, text: msg))
        scrollToBottomActive = true
    }

    // MARK: - Word-Wrap Layout into Pixel-Locked Glyph Atlas

    private static func extractCommandFromRawArgs(_ rawArgs: String?) -> String? {
        guard let rawArgs, let d = rawArgs.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: d) as? [String: Any]
        else { return nil }
        for key in ["command", "cmd", "path", "file_path", "pattern", "query"] {
            if let s = (obj[key] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty {
                return s
            }
        }
        return nil
    }

    private static func formatToolSummary(name: String, summary: String) -> String {
        var s = summary
            .replacingOccurrences(of: "\r\n", with: " ")
            .replacingOccurrences(of: "\n", with: " ")
            .replacingOccurrences(of: "\t", with: " ")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        while s.contains("  ") {
            s = s.replacingOccurrences(of: "  ", with: " ")
        }
        // Strip repetitive leading `cd <dir> && ` / `cd <dir>; ` boilerplate on bash calls
        let lowerName = name.lowercased()
        if lowerName == "bash" || lowerName == "shell" || lowerName == "exec" {
            for _ in 0..<3 {
                if s.hasPrefix("cd "), let r = s.range(of: " && ") {
                    s = String(s[r.upperBound...]).trimmingCharacters(in: .whitespaces)
                } else if s.hasPrefix("cd "), let r = s.range(of: "; ") {
                    s = String(s[r.upperBound...]).trimmingCharacters(in: .whitespaces)
                } else {
                    break
                }
            }
        }
        // Shorten /Users/<name>/... to ~/... and strip repo cwd prefix
        if let homeRange = s.range(of: #"/Users/[^/\s]+/"#, options: .regularExpression) {
            s = s.replacingCharacters(in: homeRange, with: "~/")
        }
        s = s.replacingOccurrences(of: "~/work/openagents/", with: "")
        return s
    }

    private static func parseInlineMarkdownSpans(_ line: String) -> [(text: String, isCode: Bool, isBold: Bool)] {
        var out: [(text: String, isCode: Bool, isBold: Bool)] = []
        let chars = Array(line)
        var i = 0
        var buf = ""
        var inCode = false
        var inBold = false

        func flush() {
            if !buf.isEmpty {
                out.append((buf, inCode, inBold))
                buf = ""
            }
        }

        while i < chars.count {
            if chars[i] == "`" {
                flush()
                inCode.toggle()
                i += 1
                continue
            }
            if !inCode && i + 1 < chars.count && chars[i] == "*" && chars[i + 1] == "*" {
                flush()
                if inBold {
                    inBold = false
                    i += 2
                    continue
                }
                // Only open bold if a closing `**` exists later on the line (avoids dangling `**`)
                var hasClose = false
                var j = i + 2
                while j + 1 < chars.count {
                    if chars[j] == "`" { break }
                    if chars[j] == "*" && chars[j + 1] == "*" {
                        hasClose = true
                        break
                    }
                    j += 1
                }
                if hasClose {
                    inBold = true
                    i += 2
                    continue
                }
            }
            buf.append(chars[i])
            i += 1
        }
        flush()
        return out
    }

    private static func parseMarkdownTableCells(_ line: String) -> [String] {
        var s = line.trimmingCharacters(in: .whitespaces)
        if s.hasPrefix("|") { s.removeFirst() }
        if s.hasSuffix("|") && !s.hasSuffix("\\|") { s.removeLast() }
        var cells: [String] = []
        var buf = ""
        var inCode = false
        var escaped = false
        for ch in s {
            if escaped {
                buf.append(ch)
                escaped = false
                continue
            }
            if ch == "\\" {
                escaped = true
                continue
            }
            if ch == "`" {
                inCode.toggle()
                buf.append(ch)
                continue
            }
            if ch == "|" && !inCode {
                cells.append(buf.trimmingCharacters(in: .whitespaces))
                buf = ""
                continue
            }
            buf.append(ch)
        }
        cells.append(buf.trimmingCharacters(in: .whitespaces))
        return cells
    }

    private static func parseMarkdownTableSeparator(_ line: String, expectedCols: Int) -> [Int]? {
        guard line.contains("|") else { return nil }
        let cells = parseMarkdownTableCells(line)
        guard cells.count >= 2, cells.count == expectedCols else { return nil }
        var aligns: [Int] = []
        for c in cells {
            let t = c.trimmingCharacters(in: .whitespaces)
            guard !t.isEmpty else { return nil }
            let leftColon = t.hasPrefix(":")
            let rightColon = t.hasSuffix(":")
            var core = t
            if leftColon { core.removeFirst() }
            if rightColon && !core.isEmpty { core.removeLast() }
            guard !core.isEmpty && core.allSatisfy({ $0 == "-" }) else { return nil }
            if leftColon && rightColon { aligns.append(1) } // center
            else if rightColon { aligns.append(2) } // right
            else { aligns.append(0) } // left
        }
        return aligns
    }

    private static func measureRichLineWidth(
        _ text: String,
        atlas: Cui3dGlyphAtlas,
        defaultBold: Bool
    ) -> Float {
        let spans = parseInlineMarkdownSpans(text)
        var w: Float = 0
        for span in spans {
            let style: Cui3dGlyphAtlas.Style = span.isCode ? .monoStat : ((span.isBold || defaultBold) ? .sansBold : .sansBody)
            w += atlas.measureWidth(span.text, style: style)
            if span.isCode && !span.text.trimmingCharacters(in: .whitespaces).isEmpty {
                let words = span.text.split(separator: " ", omittingEmptySubsequences: true).count
                w += Float(words) * 7.0
            }
        }
        return w
    }

    private func ensureLayout(_ node: inout TranscriptNode, cardW: Float) {
        guard let atlas else { return }
        let usable = max(cardW - 28, 120)
        if abs(node.layoutWidth - usable) < 0.5
            && node.layoutTextLen == node.text.count
            && node.layoutExpanded == node.expanded
            && node.layoutStreaming == node.streaming
        {
            return
        }
        node.layoutWidth = usable
        node.layoutTextLen = node.text.count
        node.layoutExpanded = node.expanded
        node.layoutStreaming = node.streaming
        node.placed.removeAll(keepingCapacity: true)
        node.codePills.removeAll(keepingCapacity: true)
        node.tableSlabs.removeAll(keepingCapacity: true)
        let now = CACurrentMediaTime()

        if node.kind == .thinking {
            let showBody = node.expanded || node.streaming
            if !showBody {
                node.height = 38
                return
            }
            let clean = node.text.trimmingCharacters(in: .whitespacesAndNewlines)
            if clean.isEmpty {
                node.height = 42
                return
            }
            let lineH: Float = 16.5
            let leftX: Float = 22
            let maxLineW: Float = max(100, cardW - leftX - 14)
            var wrappedLines: [String] = []
            let spaceW = atlas.measureWidth(" ", style: .sansSmall)
            for rawLine in clean.split(separator: "\n", omittingEmptySubsequences: false) {
                let words = String(rawLine).split(separator: " ", omittingEmptySubsequences: false)
                var current = ""
                var currentW: Float = 0
                for wSub in words {
                    let word = String(wSub)
                    let ww = atlas.measureWidth(word, style: .sansSmall)
                    if !current.isEmpty && currentW + spaceW + ww > maxLineW {
                        wrappedLines.append(current)
                        current = word
                        currentW = ww
                    } else if current.isEmpty {
                        current = word
                        currentW = ww
                    } else {
                        current += " " + word
                        currentW += spaceW + ww
                    }
                }
                wrappedLines.append(current)
            }
            let maxLines = node.streaming ? 8 : 48
            let visibleLines: ArraySlice<String> = wrappedLines.count > maxLines
                ? wrappedLines.suffix(maxLines)
                : wrappedLines[...]
            var y: Float = 46
            let glyphCol = node.streaming ? cIce : cMuted
            let arr = node.streaming ? now : (node.firstSeenAt - 1)
            for line in visibleLines {
                var x = leftX
                for sc in line.unicodeScalars {
                    let e = atlas.entry(for: sc, style: .sansSmall)
                    if x + e.advancePt > leftX + maxLineW + 4 { break }
                    node.placed.append(PlacedGlyph(scalar: sc, style: .sansSmall, color: glyphCol, x: x, y: y, isCode: false, arrivedAt: arr))
                    x += e.advancePt
                }
                y += lineH
            }
            node.height = max(56, y + 8)
            return
        }

        if node.kind == .tool {
            var h: Float = 36
            if node.expanded && (!node.toolOutput.isEmpty || !node.text.isEmpty) {
                var y: Float = 52
                let lineH: Float = 15.0
                let isBash = (node.toolName.lowercased() == "bash" || node.toolName.lowercased() == "shell")
                let fullCmd = Self.formatToolSummary(name: node.toolName, summary: node.text)
                if isBash && !fullCmd.isEmpty {
                    let cmdText = "$ " + fullCmd
                    var x: Float = 16
                    for sc in cmdText.unicodeScalars {
                        let e = atlas.entry(for: sc, style: .monoStat)
                        if x + e.advancePt > cardW - 16 {
                            x = 24; y += lineH
                            if y > 52 + lineH * 3 { break }
                        }
                        node.placed.append(PlacedGlyph(scalar: sc, style: .monoStat, color: cIce, x: x, y: y, isCode: true, arrivedAt: now - 1))
                        x += e.advancePt
                    }
                    y += lineH + 6
                }
                if !node.toolOutput.isEmpty {
                    for line in node.toolOutput.split(separator: "\n", omittingEmptySubsequences: false).prefix(12) {
                        var x: Float = 16
                        for sc in line.unicodeScalars {
                            let e = atlas.entry(for: sc, style: .monoStat)
                            if x + e.advancePt > cardW - 16 { break }
                            node.placed.append(PlacedGlyph(scalar: sc, style: .monoStat, color: cMuted, x: x, y: y, isCode: true, arrivedAt: now - 1))
                            x += e.advancePt
                        }
                        y += lineH
                    }
                }
                h = y + 10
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

        let cBold = SIMD4<Float>(1.00, 1.00, 1.00, 1.00)
        let lines = node.text.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        var inFence = false
        var lineIdx = 0

        func layoutWrappedRichText(
            _ text: String,
            leftX: Float,
            startBaselineY: Float,
            maxW: Float,
            lineStep: Float,
            forceHeading: Bool,
            defaultBold: Bool,
            defaultColor: SIMD4<Float>
        ) -> Float {
            var cx = leftX
            var cy = startBaselineY
            let maxRight = leftX + maxW
            let spans = Self.parseInlineMarkdownSpans(text)
            for span in spans {
                let isCode = span.isCode
                let isBold = span.isBold || forceHeading || defaultBold
                let style: Cui3dGlyphAtlas.Style = isCode ? .monoStat : (isBold ? .sansBold : .sansBody)
                let col = isCode ? cAccent : (forceHeading ? cIce : (isBold ? (defaultColor == cIce ? cIce : cBold) : defaultColor))
                let parts = span.text.split(separator: " ", omittingEmptySubsequences: false)
                for (wi, part) in parts.enumerated() {
                    let word = String(part)
                    let ww = atlas.measureWidth(word, style: style)
                    let pad: Float = isCode ? 3.5 : 0
                    if !word.isEmpty && cx > leftX && (cx + ww + pad * 2) > maxRight {
                        cx = leftX; cy += lineStep
                    }
                    if isCode && !word.isEmpty {
                        if (ww + pad * 2) <= maxW {
                            node.codePills.append(CodeSpan(rect: SIMD4<Float>(cx, cy - 12.0, ww + pad * 2, 16.0), arrivedAt: textArr))
                            cx += pad
                            for sc in word.unicodeScalars {
                                let e = atlas.entry(for: sc, style: style)
                                node.placed.append(PlacedGlyph(scalar: sc, style: style, color: col, x: cx, y: cy, isCode: true, arrivedAt: textArr))
                                cx += e.advancePt
                            }
                            cx += pad
                        } else {
                            // Long inline code token inside a narrow table cell: wrap per character cleanly
                            var segStart = cx
                            var segW: Float = 0
                            for sc in word.unicodeScalars {
                                let e = atlas.entry(for: sc, style: style)
                                if cx > leftX && (cx + e.advancePt + pad * 2) > maxRight {
                                    if segW > 0 {
                                        node.codePills.append(CodeSpan(rect: SIMD4<Float>(segStart, cy - 12.0, segW + pad * 2, 16.0), arrivedAt: textArr))
                                    }
                                    cx = leftX; cy += lineStep
                                    segStart = cx; segW = 0
                                }
                                if segW == 0 { cx += pad }
                                node.placed.append(PlacedGlyph(scalar: sc, style: style, color: col, x: cx, y: cy, isCode: true, arrivedAt: textArr))
                                cx += e.advancePt
                                segW += e.advancePt
                            }
                            if segW > 0 {
                                node.codePills.append(CodeSpan(rect: SIMD4<Float>(segStart, cy - 12.0, segW + pad * 2, 16.0), arrivedAt: textArr))
                                cx += pad
                            }
                        }
                    } else if !word.isEmpty {
                        if ww <= maxW {
                            for sc in word.unicodeScalars {
                                let e = atlas.entry(for: sc, style: style)
                                node.placed.append(PlacedGlyph(scalar: sc, style: style, color: col, x: cx, y: cy, isCode: false, arrivedAt: textArr))
                                cx += e.advancePt
                            }
                        } else {
                            for sc in word.unicodeScalars {
                                let e = atlas.entry(for: sc, style: style)
                                if cx > leftX && (cx + e.advancePt) > maxRight {
                                    cx = leftX; cy += lineStep
                                }
                                node.placed.append(PlacedGlyph(scalar: sc, style: style, color: col, x: cx, y: cy, isCode: false, arrivedAt: textArr))
                                cx += e.advancePt
                            }
                        }
                    }
                    if wi + 1 < parts.count {
                        let spW = atlas.measureWidth(" ", style: style)
                        if cx > leftX && (cx + spW) <= maxRight {
                            cx += spW
                        } else if cx > leftX {
                            cx = leftX; cy += lineStep
                        }
                    }
                }
            }
            return cy + lineStep
        }

        while lineIdx < lines.count {
            let line = lines[lineIdx]
            if line.trimmingCharacters(in: .whitespaces).hasPrefix("```") {
                inFence.toggle()
                if x > 14 { x = 14; y += lineH }
                lineIdx += 1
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
                lineIdx += 1
                continue
            }

            // GFM Markdown Table block (`| H1 | H2 |` + `|---|---|` + rows)
            if node.kind == .assistant,
               line.contains("|"),
               lineIdx + 1 < lines.count,
               case let headerCells = Self.parseMarkdownTableCells(line),
               headerCells.count >= 2,
               let _ = Self.parseMarkdownTableSeparator(lines[lineIdx + 1], expectedCols: headerCells.count)
            {
                let colCount = headerCells.count
                var bodyRows: [[String]] = []
                var scan = lineIdx + 2
                while scan < lines.count {
                    let rl = lines[scan]
                    let tr = rl.trimmingCharacters(in: .whitespaces)
                    if tr.isEmpty || !tr.contains("|") { break }
                    var cells = Self.parseMarkdownTableCells(rl)
                    while cells.count < colCount { cells.append("") }
                    if cells.count > colCount { cells = Array(cells.prefix(colCount)) }
                    bodyRows.append(cells)
                    scan += 1
                }

                // Compute mobile-friendly column widths within `usable`
                let padX: Float = 8
                let tblW = usable
                var natW = Array(repeating: Float(0), count: colCount)
                for c in 0..<colCount {
                    natW[c] = max(natW[c], Self.measureRichLineWidth(headerCells[c], atlas: atlas, defaultBold: true) + padX * 2)
                }
                for row in bodyRows {
                    for c in 0..<colCount {
                        natW[c] = max(natW[c], Self.measureRichLineWidth(row[c], atlas: atlas, defaultBold: false) + padX * 2)
                    }
                }
                let sumNat = natW.reduce(0, +)
                var colW = Array(repeating: Float(0), count: colCount)
                if sumNat <= tblW {
                    let extra = (tblW - sumNat) / Float(colCount)
                    for c in 0..<colCount { colW[c] = natW[c] + extra }
                } else {
                    let minW = min(Float(64), tblW / Float(colCount))
                    let equalShare = tblW / Float(colCount)
                    var locked = Array(repeating: false, count: colCount)
                    var remW = tblW
                    // Keep naturally compact columns intact (e.g. "Field", "Type", "Status")
                    for c in 0..<colCount {
                        let capW = min(equalShare * 0.92, tblW * 0.42)
                        if natW[c] <= capW {
                            colW[c] = max(minW, natW[c])
                            locked[c] = true
                            remW -= colW[c]
                        }
                    }
                    let openIdx = (0..<colCount).filter { !locked[$0] }
                    if openIdx.isEmpty {
                        let scale = tblW / max(colW.reduce(0, +), 1)
                        for c in 0..<colCount { colW[c] *= scale }
                    } else {
                        let openNatSum = openIdx.reduce(Float(0)) { $0 + max(natW[$1], minW) }
                        for c in openIdx {
                            let share = (max(natW[c], minW) / max(openNatSum, 1)) * remW
                            colW[c] = max(minW, share)
                        }
                        // Normalize to fit `tblW` exactly
                        let totalNow = colW.reduce(0, +)
                        if totalNow > tblW {
                            let excess = totalNow - tblW
                            let wideSum = openIdx.reduce(Float(0)) { $0 + max(colW[$1] - minW, 0) }
                            if wideSum > 0 {
                                for c in openIdx {
                                    colW[c] -= excess * (max(colW[c] - minW, 0) / wideSum)
                                }
                            }
                        }
                    }
                }

                var colX = Array(repeating: Float(0), count: colCount)
                var accX: Float = 14
                for c in 0..<colCount {
                    colX[c] = accX
                    accX += colW[c]
                }

                let tblTop = y - 12.5
                var rowY = tblTop
                let tblLineH: Float = 18.0
                let rowPadTop: Float = 7
                let rowPadBot: Float = 6
                var rowBounds: [(y: Float, h: Float)] = []

                // Header row
                let hdrStartY = rowY
                var hdrEndY = hdrStartY + 18
                for c in 0..<colCount {
                    let nextY = layoutWrappedRichText(
                        headerCells[c],
                        leftX: colX[c] + padX,
                        startBaselineY: hdrStartY + rowPadTop + 11.5,
                        maxW: max(colW[c] - padX * 2, 24),
                        lineStep: tblLineH,
                        forceHeading: false,
                        defaultBold: true,
                        defaultColor: cIce
                    )
                    hdrEndY = max(hdrEndY, nextY - tblLineH + 4.5 + rowPadBot)
                }
                let hdrH = max(30, hdrEndY - hdrStartY)
                node.tableSlabs.append(TableSlab(
                    rect: SIMD4<Float>(15, hdrStartY + 1, tblW - 2, hdrH - 1),
                    fill: SIMD4<Float>(0.048, 0.135, 0.215, 0.56),
                    accent: cAccent, radius: 6, border: 0, arrivedAt: textArr
                ))
                // Crisp cyan rule under header
                node.tableSlabs.append(TableSlab(
                    rect: SIMD4<Float>(15, hdrStartY + hdrH - 1, tblW - 2, 1),
                    fill: SIMD4<Float>(cAccent.x, cAccent.y, cAccent.z, 0.52),
                    accent: cAccent, radius: 0, border: 0, arrivedAt: textArr
                ))
                rowY = hdrStartY + hdrH

                // Body rows
                for (ri, row) in bodyRows.enumerated() {
                    let rStart = rowY
                    var rEnd = rStart + 18
                    for c in 0..<colCount {
                        let nextY = layoutWrappedRichText(
                            row[c],
                            leftX: colX[c] + padX,
                            startBaselineY: rStart + rowPadTop + 11.5,
                            maxW: max(colW[c] - padX * 2, 24),
                            lineStep: tblLineH,
                            forceHeading: false,
                            defaultBold: false,
                            defaultColor: cInk
                        )
                        rEnd = max(rEnd, nextY - tblLineH + 4.5 + rowPadBot)
                    }
                    let rH = max(28, rEnd - rStart)
                    if ri % 2 == 1 {
                        node.tableSlabs.append(TableSlab(
                            rect: SIMD4<Float>(15, rStart, tblW - 2, rH - (ri + 1 == bodyRows.count ? 1 : 0)),
                            fill: SIMD4<Float>(0.035, 0.075, 0.125, 0.30),
                            accent: cAccent, radius: (ri + 1 == bodyRows.count ? 5 : 0), border: 0, arrivedAt: textArr
                        ))
                    }
                    if ri + 1 < bodyRows.count {
                        node.tableSlabs.append(TableSlab(
                            rect: SIMD4<Float>(15, rStart + rH - 0.75, tblW - 2, 0.75),
                            fill: SIMD4<Float>(cAccent.x, cAccent.y, cAccent.z, 0.16),
                            accent: cAccent, radius: 0, border: 0, arrivedAt: textArr
                        ))
                    }
                    rowBounds.append((rStart, rH))
                    rowY = rStart + rH
                }

                let tblH = rowY - tblTop
                // Insert outer recessed frame slab at the front (draws behind header/zebra/lines)
                node.tableSlabs.insert(TableSlab(
                    rect: SIMD4<Float>(14, tblTop, tblW, tblH),
                    fill: SIMD4<Float>(0.012, 0.022, 0.038, 0.94),
                    accent: cAccent, radius: 8, border: 0.32, arrivedAt: textArr
                ), at: 0)
                // Vertical column hairlines
                for c in 1..<colCount {
                    node.tableSlabs.append(TableSlab(
                        rect: SIMD4<Float>(colX[c], tblTop + 1, 0.75, max(0, tblH - 2)),
                        fill: SIMD4<Float>(cAccent.x, cAccent.y, cAccent.z, 0.16),
                        accent: cAccent, radius: 0, border: 0, arrivedAt: textArr
                    ))
                }

                _ = rowBounds
                x = 14
                y = tblTop + tblH + 22
                lineIdx = scan
                continue
            }

            // Heading lines (`# `, `## `, `### `) render in bold ice-cyan
            var renderLine = line
            var forceHeading = false
            var lineIndent: Float = 14
            let trimmedLead = renderLine.trimmingCharacters(in: .whitespaces)
            if trimmedLead.hasPrefix("### ") || trimmedLead.hasPrefix("## ") || trimmedLead.hasPrefix("# ") {
                if let sp = trimmedLead.firstIndex(of: " ") {
                    renderLine = String(trimmedLead[trimmedLead.index(after: sp)...])
                    forceHeading = true
                }
            } else if trimmedLead.hasPrefix("- ") || trimmedLead.hasPrefix("* ") {
                let bulletPrefix = "• "
                let bw = atlas.measureWidth(bulletPrefix, style: .sansBold)
                var bx: Float = 18
                for sc in bulletPrefix.unicodeScalars {
                    let e = atlas.entry(for: sc, style: .sansBold)
                    node.placed.append(PlacedGlyph(scalar: sc, style: .sansBold, color: cAccent, x: bx, y: y, isCode: false, arrivedAt: textArr))
                    bx += e.advancePt
                }
                lineIndent = 18 + bw
                x = lineIndent
                renderLine = String(trimmedLead.dropFirst(2))
            }

            y = layoutWrappedRichText(
                renderLine,
                leftX: lineIndent,
                startBaselineY: y,
                maxW: max(14 + usable - lineIndent, 40),
                lineStep: lineH,
                forceHeading: forceHeading,
                defaultBold: false,
                defaultColor: cInk
            )
            x = 14
            lineIdx += 1
        }
        node.height = max(46, y + (node.kind == .assistant ? 10 : -2))
    }

    private var isVoiceDictating: Bool {
        voiceState == "opening" || voiceState == "listening" || voiceState == "transcribing"
    }

    private func applyVoiceStatusModelBadge(_ status: [String: Any]) {
        let mid = (status["activeModelId"] as? String) ?? ""
        switch mid {
        case "psionic-whisper-tiny-en": voiceActiveModelShort = "Tiny.en"
        case "psionic-whisper-tiny-q5_1": voiceActiveModelShort = "Tiny Q5"
        case "psionic-whisper-base-q5_1": voiceActiveModelShort = "Base Q5"
        case "psionic-whisper-small-q5_1": voiceActiveModelShort = "Small Q5"
        case "apple-speech-ondevice": voiceActiveModelShort = "Apple Speech"
        default:
            if !mid.isEmpty { voiceActiveModelShort = String(mid.prefix(14)) }
        }
        if let ms = (status["lastDecodeMs"] as? NSNumber)?.doubleValue, ms > 0 {
            voiceLastDecodeMs = max(1, Int(ms.rounded()))
        }
    }

    private func handleVoiceEvent(_ ev: [String: Any]) {
        guard let kind = ev["kind"] as? String else { return }
        if kind == "model_progress" {
            let dl = (ev["downloadedBytes"] as? NSNumber)?.doubleValue ?? 0
            let tot = (ev["totalBytes"] as? NSNumber)?.doubleValue ?? 0
            let verified = (ev["sha256Verified"] as? Bool) ?? false
            if verified || (tot > 0 && dl >= tot) {
                voiceDownloadPct = nil
            } else if tot > 0 {
                voiceDownloadPct = min(99, max(1, Int(((dl / tot) * 100.0).rounded())))
            }
            return
        }
        if kind == "dictation_partial" {
            if let ep = (ev["epoch"] as? NSNumber)?.uint64Value, voiceEpoch > 0, ep != voiceEpoch {
                return
            }
            let st = (ev["stable"] as? String) ?? ""
            let tent = (ev["tentative"] as? String) ?? ""
            voicePartialPreview = (st + " " + tent).trimmingCharacters(in: .whitespacesAndNewlines)
            return
        }
        if kind == "dictation_state" {
            if let ep = (ev["epoch"] as? NSNumber)?.uint64Value, voiceEpoch > 0, ep != voiceEpoch {
                return
            }
            if let st = ev["state"] as? String {
                if st == "listening" && voiceState != "listening" {
                    voiceListeningStartedAt = CACurrentMediaTime()
                    voiceLastSpeechAt = CACurrentMediaTime()
                    voiceHeardSpeechInEpoch = false
                    voiceDownloadPct = nil
                }
                if st == "error" {
                    if let errMsg = ev["error"] as? String, !errMsg.isEmpty {
                        appendErrorNode(errMsg)
                    }
                    voiceState = "idle"
                    voiceEpoch = 0
                    voiceEnergyLive = 0
                    voicePartialPreview = ""
                    voiceDownloadPct = nil
                } else {
                    voiceState = st
                }
            }
            if let mode = ev["dictationMode"] as? String {
                voiceMode = mode
            }
            if let ms = (ev["elapsedMs"] as? NSNumber)?.int64Value {
                voiceElapsedMs = ms
            }
            if let rawBars = ev["barsQ8"] as? [NSNumber], rawBars.count == 16 {
                for i in 0..<16 {
                    voiceBarsTarget[i] = min(max(Float(rawBars[i].intValue) / 255.0, 0), 1)
                }
            }
            if let rms = (ev["micRmsQ15"] as? NSNumber)?.intValue {
                voiceEnergyLive = min(max(Float(rms) / 8192.0, 0), 1)
                if rms >= 900 {
                    voiceHeardSpeechInEpoch = true
                    voiceLastSpeechAt = CACurrentMediaTime()
                }
            }
            updateComposerFrame()
        } else if kind == "dictation_result" {
            // Auto-capped 60s or audio-interruption finish-so-far path (idempotent per epoch)
            if let ep = (ev["epoch"] as? NSNumber)?.uint64Value, voiceEpoch > 0, ep == voiceEpoch {
                voiceState = "idle"
                voiceEpoch = 0
                voiceEnergyLive = 0
                voicePartialPreview = ""
                if let text = ev["text"] as? String {
                    consumeDictationResultOnce(epoch: ep, text: text)
                }
                updateComposerFrame()
            }
        }
    }

    private func consumeDictationResultOnce(epoch: UInt64, text: String) {
        guard epoch > 0, epoch != lastConsumedResultEpoch else { return }
        lastConsumedResultEpoch = epoch
        insertDictatedText(text)
    }

    private func toggleVoiceModePinned() {
        composerField.resignFirstResponder()
        if voiceModePinned {
            voiceModePinned = false
            if isVoiceDictating {
                cancelDictation(reason: "exit_voice_mode")
            }
            isFollowingTail = true
            scrollToBottomActive = true
            updateComposerFrame()
        } else {
            voiceModePinned = true
            isFollowingTail = true
            scrollToBottomActive = true
            if !isVoiceDictating {
                beginDictationSession(initialGesture: "tap")
            }
        }
    }

    private func switchOrPrepareVoiceModel() {
        let targetId = (voiceActiveModelShort == "Apple Speech")
            ? PsionicVoiceHost.defaultWhisperFallbackModelId
            : (AppleOnDeviceSpeechBootstrap.isAvailable() ? PsionicVoiceHost.appleSpeechModelId : PsionicVoiceHost.defaultWhisperFallbackModelId)
        Task { @MainActor [weak self] in
            guard let self else { return }
            if let status = try? await self.voiceHost.prepareModel(
                modelId: targetId,
                preferredBackendOverride: nil,
                seedLocalPath: nil,
                baseUrlOverride: nil,
                allowCellular: true
            ) {
                self.applyVoiceStatusModelBadge(status)
            }
        }
    }

    private func beginDictationPress() {
        beginDictationSession(initialGesture: "hold")
    }

    private func beginDictationSession(initialGesture: String) {
        composerField.resignFirstResponder()
        voiceStartGen &+= 1
        let myGen = voiceStartGen
        voicePressDownAt = initialGesture == "hold" ? CACurrentMediaTime() : nil
        voicePendingReleaseHeldMs = nil
        voiceSlideCancelled = false
        voiceState = "opening"
        voiceMode = initialGesture
        voiceElapsedMs = 0
        voicePartialPreview = ""
        voiceHeardSpeechInEpoch = false
        voiceListeningStartedAt = CACurrentMediaTime()
        voiceLastSpeechAt = CACurrentMediaTime()
        voiceBarsTarget = Array(repeating: 0, count: 16)
        updateComposerFrame()

        let style = voiceStyle
        Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                let started = try await self.voiceHost.dictationStart(
                    requestedEpoch: nil,
                    gesture: initialGesture,
                    language: "en",
                    voiceStyle: style,
                    audioCues: false,
                    repoTerms: nil,
                    workspacePaths: nil,
                    modelIdOverride: nil
                )
                guard self.voiceStartGen == myGen else {
                    _ = await self.voiceHost.dictationCancel(epoch: started.epoch, reason: "cancelled_during_open")
                    return
                }
                self.voiceEpoch = started.epoch
                self.voiceMode = started.dictationMode
                self.voiceState = "listening"
                self.voiceDownloadPct = nil
                self.voiceListeningStartedAt = CACurrentMediaTime()
                self.voiceLastSpeechAt = CACurrentMediaTime()
                self.applyVoiceStatusModelBadge(started.status)
                self.updateComposerFrame()

                if let pendingHeld = self.voicePendingReleaseHeldMs {
                    self.voicePendingReleaseHeldMs = nil
                    await self.finishDictation(heldMs: pendingHeld, expectedGen: myGen)
                }
            } catch {
                guard self.voiceStartGen == myGen else { return }
                self.voiceState = "idle"
                self.voiceEpoch = 0
                self.voiceEnergyLive = 0
                self.voiceDownloadPct = nil
                self.updateComposerFrame()
                self.appendErrorNode(error.localizedDescription)
            }
        }
    }

    private func finishDictation(heldMs: Int64?, expectedGen: UInt64? = nil) async {
        let myGen = expectedGen ?? voiceStartGen
        let ep = voiceEpoch
        guard ep > 0 else { return }
        do {
            let res = try await voiceHost.dictationFinish(
                epoch: ep,
                heldMs: heldMs,
                voiceStyle: voiceStyle,
                noiseFloorRms: nil
            )
            guard voiceStartGen == myGen else { return }
            applyVoiceStatusModelBadge(res.status)
            if res.dictationMode == "tap" && res.dictation == nil {
                // Quick tap (< 300ms) latched hands-free listening!
                voiceMode = "tap"
                voiceState = "listening"
                updateComposerFrame()
                return
            }
            voiceState = "idle"
            voiceEpoch = 0
            voiceEnergyLive = 0
            voicePartialPreview = ""
            voiceBarsTarget = Array(repeating: 0, count: 16)
            if let dict = res.dictation {
                if let ms = (dict["decodeMs"] as? NSNumber)?.doubleValue, ms > 0 {
                    voiceLastDecodeMs = max(1, Int(ms.rounded()))
                }
                if let text = dict["text"] as? String {
                    consumeDictationResultOnce(epoch: res.epoch, text: text)
                }
            }
            updateComposerFrame()
        } catch {
            guard voiceStartGen == myGen else { return }
            voiceState = "idle"
            voiceEpoch = 0
            voiceEnergyLive = 0
            updateComposerFrame()
            if case PsionicVoiceError.invalidReleaseGesture = error {
                return
            }
            appendErrorNode(error.localizedDescription)
        }
    }

    private func cancelDictation(reason: String) {
        voiceStartGen &+= 1
        let ep = voiceEpoch
        voicePressDownAt = nil
        voicePendingReleaseHeldMs = nil
        voiceState = "idle"
        voiceEpoch = 0
        voiceEnergyLive = 0
        voiceBarsTarget = Array(repeating: 0, count: 16)
        updateComposerFrame()
        Task {
            _ = await voiceHost.dictationCancel(epoch: ep > 0 ? ep : nil, reason: reason)
        }
    }

    private func insertDictatedText(_ rawText: String) {
        let clean = rawText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else { return }
        let prev = composerText
        let combined: String
        if prev.isEmpty {
            combined = clean
        } else if prev.last?.isWhitespace == true {
            combined = prev + clean
        } else {
            combined = prev + " " + clean
        }

        let autoSendNow = voiceSendOnRelease || voiceModePinned
        if autoSendNow {
            composerText = ""
            composerField.text = ""
            undoSnapshot = nil
            updateComposerFrame()
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            Task { @MainActor in
                await self.sendPromptToActiveSession(combined)
            }
        } else {
            composerText = combined
            composerField.text = combined
            undoSnapshot = (previousText: prev, expiresAt: CACurrentMediaTime() + 8.0)
            updateComposerFrame()
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
        }
    }

    private func cycleVoiceStyle() {
        switch voiceStyle {
        case "code": voiceStyle = "prose"
        case "prose": voiceStyle = "verbatim"
        default: voiceStyle = "code"
        }
        UserDefaults.standard.set(voiceStyle, forKey: Self.voiceStyleDefaultsKey)
    }

    private func toggleVoiceSendOnRelease() {
        voiceSendOnRelease.toggle()
        UserDefaults.standard.set(voiceSendOnRelease, forKey: Self.voiceSendDefaultsKey)
    }

    // MARK: - Touch & Scroll

    @objc private func handlePan(_ g: UIPanGestureRecognizer) {
        if menuOpen || activeHit == .micBtn || isVoiceDictating { return }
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
            if hitMenuComputeAutoRect.contains(pt) { return .menuComputeAuto }
            if hitMenuComputeLocalRect.contains(pt) { return .menuComputeLocal }
            if hitMenuComputeCloudRect.contains(pt) { return .menuComputeCloud }
            if hitMenuComputeTeeRect.contains(pt) { return .menuComputeTee }
            if hitMenuVoiceModelRect.contains(pt) { return .menuVoiceModel }
            if hitMenuVoiceStyleRect.contains(pt) { return .menuVoiceStyle }
            if hitMenuVoiceSendRect.contains(pt) { return .menuVoiceSendOnRelease }
            if hitMenuLabRect.contains(pt) { return .menuOpenLab }
            if hitMenuClassicRect.contains(pt) { return .menuOpenClassicWeb }
            for row in hitMenuSessionRects where row.rect.contains(pt) {
                return .menuSelectSession(row.idx)
            }
            if !menuPanelRect.contains(pt) { return .menuBackdrop }
            return .none
        }
        if hitVoiceModeHdrRect.insetBy(dx: -6, dy: -6).contains(pt) { return .voiceModeHeaderBtn }
        if isVoiceDictating {
            if hitVoiceCancelRect.insetBy(dx: -8, dy: -8).contains(pt) { return .voiceCancelBtn }
            if hitVoiceDoneRect.insetBy(dx: -8, dy: -8).contains(pt) { return .voiceDoneBtn }
            if !hitVoiceRibbonRect.isEmpty && hitVoiceRibbonRect.contains(pt) { return .voiceRibbonCard }
            return .none
        }
        if !hitVoiceRibbonRect.isEmpty && hitVoiceRibbonRect.contains(pt) { return .voiceRibbonCard }
        if hitNewRect.insetBy(dx: -6, dy: -6).contains(pt) { return .newThreadBtn }
        if hitMenuRect.insetBy(dx: -6, dy: -6).contains(pt) { return .menuBtn }
        if !hitMicRect.isEmpty && hitMicRect.insetBy(dx: -6, dy: -6).contains(pt) { return .micBtn }
        if !hitSendRect.isEmpty && hitSendRect.insetBy(dx: -6, dy: -6).contains(pt) { return .sendOrStopBtn }
        if !hitUndoRect.isEmpty && hitUndoRect.insetBy(dx: -6, dy: -6).contains(pt) { return .voiceUndoPill }
        if hitComposerRect.contains(pt) { return .composerInput }
        if !isFollowingTail && maxScrollY > 40 && hitLatestRect.insetBy(dx: -8, dy: -8).contains(pt) { return .latestPill }
        for a in hitAllowRects where a.rect.contains(pt) { return .approvalAllow(a.idx) }
        for d in hitDenyRects where d.rect.contains(pt) { return .approvalDeny(d.idx) }
        if hitRetryRect.contains(pt) { return .retryError }
        for fb in hitFallbackCloudRects where fb.rect.contains(pt) { return .fallbackCloudError(fb.idx) }
        for dm in hitDismissRects where dm.rect.contains(pt) { return .dismissError(dm.idx) }
        for c in hitCopyRects where c.rect.insetBy(dx: -8, dy: -8).contains(pt) { return .copyMsg(c.idx) }
        for th in hitThinkingRects where th.rect.contains(pt) { return .thinkingToggle(th.idx) }
        for t in hitToolRects where t.rect.contains(pt) { return .toolToggle(t.idx) }
        return .none
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard let pt = touches.first?.location(in: view) else { return }
        let hit = hitTest(pt)
        activeHit = hit
        switch hit {
        case .voiceModeHeaderBtn: pressVoiceModeHdrT = 1; UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        case .newThreadBtn: pressNewT = 1; UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .menuBtn: pressMenuT = 1; UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .micBtn:
            pressMicT = 1
            UIImpactFeedbackGenerator(style: .medium).impactOccurred()
            beginDictationPress()
        case .voiceCancelBtn:
            pressVoiceCancelT = 1
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .voiceDoneBtn:
            pressVoiceDoneT = 1
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .voiceUndoPill:
            pressUndoT = 1
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .sendOrStopBtn: pressSendT = 1; UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .latestPill: pressLatestT = 1; UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .composerInput: composerField.becomeFirstResponder()
        case .none:
            if isComposerFocused { composerField.resignFirstResponder() }
        default:
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
        }
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard activeHit == .micBtn, !voiceSlideCancelled, let pt = touches.first?.location(in: view) else { return }
        if pt.x < hitMicRect.minX - 60 {
            voiceSlideCancelled = true
            pressMicT = 0
            UINotificationFeedbackGenerator().notificationOccurred(.warning)
            cancelDictation(reason: "slide_cancel")
        }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        let hit = activeHit
        activeHit = .none
        pressNewT = 0; pressMenuT = 0; pressSendT = 0; pressMicT = 0; pressVoiceModeHdrT = 0
        pressVoiceCancelT = 0; pressVoiceDoneT = 0; pressUndoT = 0; pressLatestT = 0

        switch hit {
        case .voiceModeHeaderBtn:
            toggleVoiceModePinned()
        case .voiceRibbonCard:
            if isVoiceDictating {
                let myGen = voiceStartGen
                Task { @MainActor in await self.finishDictation(heldMs: nil, expectedGen: myGen) }
            } else {
                beginDictationSession(initialGesture: "tap")
            }
        case .newThreadBtn:
            composerField.resignFirstResponder()
            idleSessionPrewarmTask?.cancel()
            idleSessionPrewarmTask = nil
            if let old = activeStreamId {
                serverLink.closeSseStream(streamId: old)
                activeStreamId = nil
            }
            activeSessionId = nil
            activeSessionTitle = "Zeratul"
            activeSessionUsingCloud = (computeTarget == "cloud" || computeTarget == "tee")
            activeCloudModelId = preferredCloudModelForTarget
            nodes = []
            approvals = []
            lastSeq = 0
            scrollY = 0
            scrollVel = 0
            sessionStatus = "idle"
            turnStartedAt = nil
            ensureIdleSessionPrewarmed()
        case .menuBtn:
            composerField.resignFirstResponder()
            reloadHostsFromVault()
            menuOpen = true
            Task { @MainActor in
                let cur = self.hosts.first(where: { $0.hostId == self.activeHostId }) ?? self.hosts.first
                if cur == nil || cur?.reachability != "connected" {
                    _ = await self.serverLink.raceHosts(targetHostId: nil)
                    self.reloadHostsFromVault()
                }
                await self.refreshHostsAndSessions(preserveCurrent: true)
            }
        case .menuBackdrop, .menuClose:
            menuOpen = false
        case .menuReconnect:
            menuOpen = false
            Task { @MainActor in await self.raceAndSync() }
        case .menuPairNew:
            openPairNewMac()
        case .menuUnpair:
            unpairActiveHost()
        case .menuComputeAuto:
            setComputeTarget("auto")
        case .menuComputeLocal:
            setComputeTarget("local")
        case .menuComputeCloud:
            setComputeTarget("cloud")
        case .menuComputeTee:
            setComputeTarget("tee")
        case .menuVoiceModel:
            switchOrPrepareVoiceModel()
        case .menuVoiceStyle:
            cycleVoiceStyle()
        case .menuVoiceSendOnRelease:
            toggleVoiceSendOnRelease()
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
        case .micBtn:
            if !voiceSlideCancelled {
                let downAt = voicePressDownAt ?? CACurrentMediaTime()
                let heldMs = max(1, Int64(((CACurrentMediaTime() - downAt) * 1000.0).rounded()))
                voicePressDownAt = nil
                if voiceEpoch == 0 && voiceState == "opening" {
                    voicePendingReleaseHeldMs = heldMs
                } else {
                    let myGen = voiceStartGen
                    Task { @MainActor in await self.finishDictation(heldMs: heldMs, expectedGen: myGen) }
                }
            }
        case .voiceCancelBtn:
            cancelDictation(reason: "user_cancel")
        case .voiceDoneBtn:
            if voiceEpoch == 0 && voiceState == "opening" {
                voicePendingReleaseHeldMs = 350
            } else {
                let myGen = voiceStartGen
                Task { @MainActor in await self.finishDictation(heldMs: nil, expectedGen: myGen) }
            }
        case .voiceUndoPill:
            if let snap = undoSnapshot {
                composerText = snap.previousText
                composerField.text = snap.previousText
                undoSnapshot = nil
                updateComposerFrame()
            }
        case .sendOrStopBtn:
            if sessionStatus == "running" && composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                Task { @MainActor in await self.abortActiveTurn() }
            } else {
                let msg = composerText
                composerText = ""
                composerField.text = ""
                undoSnapshot = nil
                composerField.resignFirstResponder()
                Task { @MainActor in await self.sendPromptToActiveSession(msg) }
            }
        case .latestPill:
            isFollowingTail = cui3d_bridge_scroll_follow_next(isFollowingTail, false, true, maxScrollY - scrollY)
            scrollVel = 0
            scrollToBottomActive = true
        case .thinkingToggle(let idx):
            if idx < nodes.count {
                nodes[idx].userToggledThinking = true
                nodes[idx].expanded.toggle()
            }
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
        case .fallbackCloudError(let idx):
            if idx < nodes.count { nodes.remove(at: idx) }
            if computeTarget == "local" {
                computeTarget = "auto"
                UserDefaults.standard.set("auto", forKey: Self.computeTargetDefaultsKey)
            }
            activeSessionUsingCloud = true
            let p = lastUserPrompt
            Task { @MainActor in
                if let hid = self.activeHostId, let sid = self.activeSessionId {
                    _ = await self.switchActiveSessionToCloudPq4a(hostId: hid, sessionId: sid)
                }
                if !p.isEmpty {
                    await self.sendPromptToActiveSession(p)
                }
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
        let wasMic = (activeHit == .micBtn)
        activeHit = .none
        pressNewT = 0; pressMenuT = 0; pressSendT = 0; pressMicT = 0
        pressVoiceCancelT = 0; pressVoiceDoneT = 0; pressUndoT = 0; pressLatestT = 0
        if wasMic && isVoiceDictating {
            cancelDictation(reason: "touch_cancelled")
        }
    }

    @objc private func handleComposerChanged() {
        composerText = composerField.text ?? ""
    }

    func textFieldDidBeginEditing(_ textField: UITextField) {
        isComposerFocused = true
        if activeSessionId == nil {
            ensureIdleSessionPrewarmed()
        }
    }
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
        let hasText = !composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        let trailingReserve: CGFloat = (hasText && sessionStatus != "running") ? 132 : 86
        hitComposerRect = CGRect(x: 16, y: barBottom - 46, width: max(120, vw - trailingReserve), height: 44)
        composerField.frame = hitComposerRect
        composerField.isHidden = menuOpen || isVoiceDictating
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

        let showVoiceCard = (voiceModePinned || isVoiceDictating)
        stepSpring(&menuAnim, &menuVel, target: menuOpen ? 1 : 0, k: 280, c: 28, dt: dt)
        stepSpring(&voiceCardAnim, &voiceCardVel, target: showVoiceCard ? 1 : 0, k: 300, c: 28, dt: dt)
        stepSpring(&pressVoiceModeHdr, &pressVoiceModeHdrV, target: pressVoiceModeHdrT, dt: dt)
        stepSpring(&pressNew, &pressNewV, target: pressNewT, dt: dt)
        stepSpring(&pressMenu, &pressMenuV, target: pressMenuT, dt: dt)
        stepSpring(&pressSend, &pressSendV, target: pressSendT, dt: dt)
        stepSpring(&pressMic, &pressMicV, target: pressMicT, dt: dt)
        stepSpring(&pressVoiceCancel, &pressVoiceCancelV, target: pressVoiceCancelT, dt: dt)
        stepSpring(&pressVoiceDone, &pressVoiceDoneV, target: pressVoiceDoneT, dt: dt)
        stepSpring(&pressUndo, &pressUndoV, target: pressUndoT, dt: dt)
        stepSpring(&pressLatest, &pressLatestV, target: pressLatestT, dt: dt)
        for b in 0..<16 {
            let tgt: Float
            if voiceState == "transcribing" || voiceState == "opening" {
                tgt = 0.28 + 0.35 * (0.5 + 0.5 * sin(elapsed * 8.5 + Float(b) * 0.48))
            } else if voiceState == "listening" {
                let live = voiceBarsTarget[b]
                tgt = live > 0.02 ? live : (0.14 + 0.14 * (0.5 + 0.5 * sin(elapsed * 5.2 + Float(b) * 0.55)))
            } else {
                tgt = 0
            }
            voiceBarsSmooth[b] += (tgt - voiceBarsSmooth[b]) * min(dt * 18.0, 1.0)
        }
        if let snap = undoSnapshot, now >= snap.expiresAt {
            undoSnapshot = nil
        }

        let slabPtr = slabBuffer.contents().bindMemory(to: SlabInstance.self, capacity: maxSlabs)
        let glyphPtr = glyphBuffer.contents().bindMemory(to: GlyphInstance.self, capacity: maxGlyphs)
        var sCount = 0
        var gCount = 0

        let fullClip = SIMD4<Float>(0, 0, vw, vh)
        let headerBottom = topSafe + 52
        let composerTop = vh - (kb > 0 ? kb + 6 : bottomSafe + 6) - 46
        let voiceCardH: Float = 92
        let voiceDockOffset: Float = voiceCardAnim * (voiceCardH + 10)
        let scrollClip = SIMD4<Float>(0, headerBottom, vw, composerTop - 8 - voiceDockOffset)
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
        let hasActiveStream = nodes.contains(where: {
            ($0.kind == .assistant || $0.kind == .thinking) && $0.streaming && !$0.text.isEmpty
        })
        let showWaitCard = (sessionStatus == "running" && !hasActiveStream)
        if showWaitCard { heights.append(54) }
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

        hitThinkingRects.removeAll(keepingCapacity: true)
        hitToolRects.removeAll(keepingCapacity: true)
        hitCopyRects.removeAll(keepingCapacity: true)
        hitDismissRects.removeAll(keepingCapacity: true)
        hitFallbackCloudRects.removeAll(keepingCapacity: true)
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
                } else if n.kind == .thinking {
                    let showBody = n.expanded || n.streaming
                    pushSlab(x: cardX, y: top, w: fullW, h: h, clip: scrollClip, fill: cWell, accent: cAccent, radius: 11, bevel: 0.45, kind: 1, border: n.streaming ? 0.46 : 0.20)
                    pushSlab(x: cardX + 12, y: top + 12.5, w: 12, h: 12, clip: scrollClip, fill: cWell, accent: cAccent, kind: 3, morph: elapsed * (n.streaming ? 4.2 : 0), ringProg: n.streaming ? 0.62 : 1.0)

                    let toggleLbl = showBody ? "Hide" : "Show"
                    let toggleW = atlas.measureWidth(toggleLbl, style: .sansSmall)
                    let toggleX = cardX + fullW - 14 - toggleW
                    pushText(toggleLbl, x: toggleX, baselineY: top + 23, style: .sansSmall, color: cAccent, clip: scrollClip)
                    hitThinkingRects.append((i, CGRect(x: CGFloat(cardX), y: CGFloat(top), width: CGFloat(fullW), height: CGFloat(showBody ? 38 : h))))

                    let hdrPrefix: String
                    if n.streaming {
                        let liveSec = max(0.1, now - n.firstSeenAt)
                        hdrPrefix = String(format: "Thinking · %.1fs", liveSec)
                    } else if let dur = n.thinkingDurationSec {
                        hdrPrefix = String(format: "Thought · %.1fs", dur)
                    } else {
                        hdrPrefix = "Thought"
                    }
                    pushText(hdrPrefix, x: cardX + 30, baselineY: top + 23, style: .sansSmall, color: n.streaming ? cIce : cInk, clip: scrollClip)

                    if !showBody {
                        let flatPreview = n.text
                            .replacingOccurrences(of: "\n", with: " ")
                            .trimmingCharacters(in: .whitespacesAndNewlines)
                        if !flatPreview.isEmpty {
                            let prefixW = atlas.measureWidth(hdrPrefix, style: .sansSmall)
                            let previewX = cardX + 30 + prefixW + 8
                            let availW = toggleX - previewX - 10
                            if availW > 36 {
                                let snippet = truncatedText(flatPreview, style: .sansSmall, maxWidth: availW)
                                pushText(snippet, x: previewX, baselineY: top + 23, style: .sansSmall, color: cMuted, clip: scrollClip)
                            }
                        }
                    } else {
                        let barH = max(12, h - 44)
                        pushSlab(x: cardX + 14, y: top + 34, w: 2, h: barH, clip: scrollClip, fill: SIMD4<Float>(cAccent.x, cAccent.y, cAccent.z, n.streaming ? 0.72 : 0.35), accent: cAccent, radius: 1, kind: 6, border: 0)
                        var cxEnd: Float = cardX + 22
                        var cyEnd: Float = top + 46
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
                            let pulse = 0.45 + 0.55 * sin(elapsed * 9.0)
                            pushSlab(x: cxEnd + 2, y: cyEnd - 10.5, w: 2.5, h: 12.5, clip: scrollClip, fill: SIMD4<Float>(cAccent.x, cAccent.y, cAccent.z, pulse), accent: cIce, radius: 1.2, kind: 6, border: 0)
                        }
                    }
                } else if n.kind == .assistant {
                    pushSlab(x: cardX, y: top, w: fullW, h: h, clip: scrollClip, fill: cCard, accent: cAccent, radius: 14, bevel: 0.85, kind: 0, border: n.streaming ? 0.50 : 0.20)
                    for ts in n.tableSlabs {
                        let ageMs = Float((now - ts.arrivedAt) * 1000)
                        let a = n.streaming ? cui3d_bridge_stream_token_alpha(ageMs) : 1.0
                        pushSlab(
                            x: cardX + ts.rect.x, y: top + ts.rect.y, w: ts.rect.z, h: ts.rect.w,
                            clip: scrollClip,
                            fill: SIMD4<Float>(ts.fill.x, ts.fill.y, ts.fill.z, ts.fill.w * a),
                            accent: SIMD4<Float>(ts.accent.x, ts.accent.y, ts.accent.z, ts.accent.w * a),
                            radius: ts.radius, bevel: 0, kind: 6, border: ts.border * a
                        )
                    }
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
                    pushSlab(x: cardX, y: top, w: fullW, h: h, clip: scrollClip, fill: cWell, accent: ringCol, radius: 9, bevel: 0.45, kind: 1, border: n.expanded ? 0.36 : 0.22)
                    pushSlab(x: cardX + 11, y: top + 11.5, w: 12, h: 12, clip: scrollClip, fill: cWell, accent: ringCol, kind: 3, morph: elapsed * (n.toolStatus == "running" ? 4.0 : 0), ringProg: n.toolStatus == "running" ? 0.62 : 1.0)
                    let canExpand = !n.toolOutput.isEmpty || !n.text.isEmpty
                    let toggleLbl = canExpand ? (n.expanded ? "Hide" : "Show") : ""
                    let rightReserve: Float = toggleLbl.isEmpty ? 14 : (atlas.measureWidth(toggleLbl, style: .monoStat) + 22)
                    let isBash = (n.toolName.lowercased() == "bash" || n.toolName.lowercased() == "shell")
                    let cleaned = Self.formatToolSummary(name: n.toolName, summary: n.toolSummary.isEmpty ? n.text : n.toolSummary)
                    let rawTitle = cleaned.isEmpty ? n.toolName : (isBash ? "$ \(cleaned)" : "\(n.toolName) · \(cleaned)")
                    let title = truncatedText(rawTitle, style: .monoStat, maxWidth: max(80, fullW - 30 - rightReserve))
                    pushText(title, x: cardX + 30, baselineY: top + 22, style: .monoStat, color: isBash ? cIce : cInk, clip: scrollClip)
                    if !toggleLbl.isEmpty {
                        pushText(toggleLbl, x: cardX + fullW - 12 - atlas.measureWidth(toggleLbl, style: .monoStat), baselineY: top + 22, style: .monoStat, color: cAccent, clip: scrollClip)
                        hitToolRects.append((i, CGRect(x: CGFloat(cardX), y: CGFloat(top), width: CGFloat(fullW), height: 36)))
                    }
                    if n.expanded {
                        pushSlab(x: cardX + 12, y: top + 34, w: fullW - 24, h: 1, clip: scrollClip, fill: SIMD4<Float>(cAccent.x, cAccent.y, cAccent.z, 0.16), accent: cAccent, radius: 0, kind: 6, border: 0)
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
                    let retryW: Float = 66
                    pushSlab(x: cardX + 12, y: by, w: retryW, h: 28, clip: scrollClip, fill: cBtnPrim, accent: cAccent, radius: 8, kind: 2, border: 0.55)
                    pushText("Retry", x: cardX + 12 + (retryW - atlas.measureWidth("Retry", style: .sansSmall)) * 0.5, baselineY: by + 18, style: .sansSmall, color: cIce, clip: scrollClip)
                    hitRetryRect = CGRect(x: CGFloat(cardX + 12), y: CGFloat(by), width: CGFloat(retryW), height: 28)

                    var dismissX: Float = cardX + 86
                    if !activeSessionUsingCloud {
                        let cloudW: Float = 96
                        pushSlab(x: dismissX, y: by, w: cloudW, h: 28, clip: scrollClip, fill: cBtnPrim, accent: cOk, radius: 8, kind: 2, border: 0.62)
                        pushText("Cloud PQ4A", x: dismissX + (cloudW - atlas.measureWidth("Cloud PQ4A", style: .sansSmall)) * 0.5, baselineY: by + 18, style: .sansSmall, color: cOk, clip: scrollClip)
                        hitFallbackCloudRects.append((i, CGRect(x: CGFloat(dismissX), y: CGFloat(by), width: CGFloat(cloudW), height: 28)))
                        dismissX += cloudW + 8
                    }

                    let dismissW: Float = 72
                    pushSlab(x: dismissX, y: by, w: dismissW, h: 28, clip: scrollClip, fill: cBtn, accent: cMuted, radius: 8, kind: 2, border: 0.30)
                    pushText("Dismiss", x: dismissX + (dismissW - atlas.measureWidth("Dismiss", style: .sansSmall)) * 0.5, baselineY: by + 18, style: .sansSmall, color: cInk, clip: scrollClip)
                    hitDismissRects.append((i, CGRect(x: CGFloat(dismissX), y: CGFloat(by), width: CGFloat(dismissW), height: 28)))
                }
            }

            // Live waiting status card while waiting for first token / queued GPU slot
            if showWaitCard {
                let h: Float = 44
                let top = curY
                curY += h + gap
                let elapsedSec = max(0, Int((CACurrentMediaTime() - (turnStartedAt ?? CACurrentMediaTime())).rounded(.down)))
                let baseStatus = activeActivity.isEmpty ? "Thinking..." : activeActivity
                let waitSuffix = elapsedSec >= 12 ? " · \(elapsedSec)s (GPU may be busy)" : (elapsedSec >= 2 ? " · \(elapsedSec)s" : "")
                let waitText = truncatedText(baseStatus + waitSuffix, style: .monoStat, maxWidth: fullW - 50)
                pushSlab(x: cardX, y: top, w: fullW, h: h, clip: scrollClip, fill: cCard, accent: cAccent, radius: 12, bevel: 0.55, kind: 0, border: 0.34)
                pushSlab(x: cardX + 12, y: top + 15.5, w: 13, h: 13, clip: scrollClip, fill: cWell, accent: cAccent, kind: 3, morph: elapsed * 4.2, ringProg: 0.62)
                pushText(waitText, x: cardX + 34, baselineY: top + 26, style: .monoStat, color: cIce, clip: scrollClip)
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
        let hdrRingCol = isVoiceDictating ? cAccent : (sessionStatus == "running" ? cAccent : (sessionStatus == "waiting_approval" ? cWarn : (hostConnected ? cOk : cMuted)))
        let hdrSpin = (sessionStatus == "running" || isVoiceDictating)
        pushSlab(x: 16, y: hdrY - 7, w: 14, h: 14, clip: fullClip, fill: cWell, accent: hdrRingCol, kind: 3, morph: elapsed * (hdrSpin ? 4.2 : 0), ringProg: hdrSpin ? 0.62 : 1.0)
        pushText("Zeratul", x: 38, baselineY: hdrY + 6, style: .sansTitle, color: cInk, clip: fullClip)
        // Right header 3D buttons: Voice Mode (soundwave), "+" (New), and "•••" (Menu)
        let voiceHdrX = vw - 134
        let newX = vw - 92
        let menuX = vw - 50

        let idleCloudLabel: String = {
            guard activeSessionUsingCloud || computeTarget == "cloud" || computeTarget == "tee" else { return "" }
            return (computeTarget == "tee" || activeCloudModelId == Self.cloudPq4aModelId) ? "Cloud TEE" : "Cloud PQ4A"
        }()
        let hdrStatus = isVoiceDictating
            ? (voiceState == "transcribing" ? "Decoding..." : "Listening...")
            : (!activeActivity.isEmpty ? activeActivity : idleCloudLabel)
        if !hdrStatus.isEmpty {
            let statusMaxW = max(0, voiceHdrX - 118)
            let clippedStatus = truncatedText(hdrStatus, style: .monoStat, maxWidth: statusMaxW)
            let hdrStatusClip = SIMD4<Float>(110, 0, max(118, voiceHdrX - 6), headerBottom)
            if !clippedStatus.isEmpty {
                pushText(clippedStatus, x: 112, baselineY: hdrY + 5, style: .monoStat, color: cAccent, clip: hdrStatusClip)
            }
        }
        let vmActive = (voiceModePinned || isVoiceDictating)
        pushSlab(x: voiceHdrX, y: hdrY - 17, w: 34, h: 34, clip: fullClip, fill: vmActive ? cBtnPrim : cBtn, accent: vmActive ? cIce : cAccent, radius: 10, press: pressVoiceModeHdr, kind: 2, border: vmActive ? 0.68 : 0.42)
        pushSlab(x: voiceHdrX + 8, y: hdrY - 9, w: 18, h: 18, clip: fullClip, fill: vmActive ? cIce : cInk, accent: vmActive ? cIce : cInk, kind: 8, morph: 3.0, sheen: isVoiceDictating ? 1.0 : 0.0)
        hitVoiceModeHdrRect = CGRect(x: CGFloat(voiceHdrX), y: CGFloat(hdrY - 17), width: 34, height: 34)

        pushSlab(x: newX, y: hdrY - 17, w: 34, h: 34, clip: fullClip, fill: cBtn, accent: cAccent, radius: 10, press: pressNew, kind: 2, border: 0.42)
        pushSlab(x: newX + 10, y: hdrY - 1, w: 14, h: 2, clip: fullClip, fill: cInk, accent: cInk, radius: 1, kind: 6, border: 0)
        pushSlab(x: newX + 16, y: hdrY - 7, w: 2, h: 14, clip: fullClip, fill: cInk, accent: cInk, radius: 1, kind: 6, border: 0)
        hitNewRect = CGRect(x: CGFloat(newX), y: CGFloat(hdrY - 17), width: 34, height: 34)

        pushSlab(x: menuX, y: hdrY - 17, w: 34, h: 34, clip: fullClip, fill: cBtn, accent: cAccent, radius: 10, press: pressMenu, kind: 2, border: 0.42)
        for dx: Float in [-7, 0, 7] {
            pushSlab(x: menuX + 15.5 + dx, y: hdrY - 1.5, w: 3, h: 3, clip: fullClip, fill: cInk, accent: cInk, radius: 1.5, kind: 6, border: 0)
        }
        hitMenuRect = CGRect(x: CGFloat(menuX), y: CGFloat(hdrY - 17), width: 34, height: 34)

        let pillAnchorTop = composerTop - voiceDockOffset

        // Optional "↓ Latest" floating pill
        if !isFollowingTail && maxScrollY > 40 && !menuOpen {
            let lw: Float = 88
            let lx = (vw - lw) * 0.5
            let ly = pillAnchorTop - 38
            pushSlab(x: lx, y: ly, w: lw, h: 28, clip: fullClip, fill: cBtnPrim, accent: cAccent, radius: 14, press: pressLatest, kind: 2, border: 0.72)
            pushText("↓ Latest", x: lx + (lw - atlas.measureWidth("↓ Latest", style: .sansSmall)) * 0.5, baselineY: ly + 18, style: .sansSmall, color: cIce, clip: fullClip)
            hitLatestRect = CGRect(x: CGFloat(lx), y: CGFloat(ly), width: CGFloat(lw), height: 28)
        } else {
            hitLatestRect = .zero
        }

        // Optional 1-tap "Undo" floating pill after voice dictation insertion
        if let snap = undoSnapshot, now < snap.expiresAt, !menuOpen, !isVoiceDictating {
            let uw: Float = 70
            let ux = vw - 16 - uw
            let uy = pillAnchorTop - 38
            pushSlab(x: ux, y: uy, w: uw, h: 28, clip: fullClip, fill: cBtn, accent: cAccent, radius: 14, press: pressUndo, kind: 2, border: 0.58)
            pushText("Undo", x: ux + (uw - atlas.measureWidth("Undo", style: .sansSmall)) * 0.5, baselineY: uy + 18, style: .sansSmall, color: cIce, clip: fullClip)
            hitUndoRect = CGRect(x: CGFloat(ux), y: CGFloat(uy), width: CGFloat(uw), height: 28)
        } else {
            hitUndoRect = .zero
        }

        // Bottom Pinned Backdrop + 3D Voice Waveform Ribbon Card (Kind 0 + Kind 3 + Kind 5)
        let barBackdropTop = composerTop - 8 - voiceDockOffset
        pushSlab(x: 0, y: barBackdropTop, w: vw, h: vh - barBackdropTop, clip: fullClip, fill: SIMD4<Float>(0, 0, 0, 0.90), accent: cAccent, radius: 0, bevel: 0, kind: 6, border: 0)

        let liveSecs = max(Int(voiceElapsedMs / 1000), voiceState == "listening" ? Int(max(0, now - voiceListeningStartedAt)) : 0)
        let timeStr = String(format: "%d:%02d", liveSecs / 60, liveSecs % 60)

        if voiceCardAnim > 0.02 {
            let vcTop = composerTop - voiceDockOffset + 2
            let vcClip = SIMD4<Float>(0, headerBottom, vw, composerTop - 2)
            let vcAccent = (voiceState == "transcribing") ? cIce : (isVoiceDictating ? cAccent : cOk)
            pushSlab(
                x: cardX, y: vcTop, w: fullW, h: voiceCardH,
                clip: vcClip, fill: cCard, accent: vcAccent,
                radius: 16, bevel: 0.9, kind: 0, border: isVoiceDictating ? 0.54 : 0.28
            )
            pushSlab(
                x: cardX + 12, y: vcTop + 11, w: 14, h: 14,
                clip: vcClip, fill: cWell, accent: vcAccent,
                kind: 3, morph: elapsed * (isVoiceDictating ? 4.4 : 0),
                ringProg: isVoiceDictating ? 0.64 : 1.0
            )
            let vcTitle: String
            if let pct = voiceDownloadPct {
                vcTitle = "Preparing Whisper · \(pct)%"
            } else if voiceState == "transcribing" {
                vcTitle = "Decoding · On-device"
            } else if isVoiceDictating {
                vcTitle = voiceModePinned
                    ? "Voice Mode · Listening"
                    : (voiceMode == "tap" ? "Listening · Hands-free" : "Listening · Hold")
            } else {
                vcTitle = "Voice Mode · Tap to speak"
            }
            pushText(vcTitle, x: cardX + 32, baselineY: vcTop + 22.5, style: .sansBold, color: cInk, clip: vcClip)

            let badgeStr: String
            if isVoiceDictating {
                badgeStr = "\(timeStr) · \(voiceActiveModelShort)"
            } else if voiceLastDecodeMs > 0 {
                badgeStr = "\(voiceActiveModelShort) · \(voiceLastDecodeMs)ms"
            } else {
                badgeStr = "\(voiceActiveModelShort) · GPU"
            }
            let bw = atlas.measureWidth(badgeStr, style: .monoStat)
            pushSlab(x: cardX + fullW - 12 - bw - 12, y: vcTop + 8, w: bw + 12, h: 20, clip: vcClip, fill: cWell, accent: cAccent, radius: 6, kind: 6, border: 0.36)
            pushText(badgeStr, x: cardX + fullW - 12 - bw - 6, baselineY: vcTop + 21.5, style: .monoStat, color: cAccent, clip: vcClip)

            // Signature 120 Hz 16-bar Glowing Ice-Cyan Voice Waveform Ribbon (Kind 5)
            pushSlab(
                x: cardX + 12, y: vcTop + 34, w: fullW - 24, h: 46,
                clip: vcClip, fill: cWell, accent: cAccent, radius: 10, kind: 5,
                morph: isVoiceDictating ? 0.88 : 0.34, border: 0.24
            )
            hitVoiceRibbonRect = CGRect(x: CGFloat(cardX), y: CGFloat(vcTop), width: CGFloat(fullW), height: CGFloat(voiceCardH))
        } else {
            hitVoiceRibbonRect = .zero
        }

        if isVoiceDictating {
            hitMicRect = .zero
            hitSendRect = .zero
            hitComposerRect = .zero

            // Left 44x44 3D Bevel Cancel ("✕" via Analytic SDF Kind 8)
            let cancelX: Float = 16
            pushSlab(x: cancelX, y: composerTop, w: 44, h: 44, clip: fullClip, fill: cBtnDanger, accent: cAlert, radius: 22, press: pressVoiceCancel, kind: 2, border: 0.65)
            pushSlab(x: cancelX + 12, y: composerTop + 12, w: 20, h: 20, clip: fullClip, fill: cAlert, accent: cAlert, kind: 8, morph: 2.0)
            hitVoiceCancelRect = CGRect(x: CGFloat(cancelX), y: CGFloat(composerTop), width: 44, height: 44)

            // Center Recessed Well: live partial transcript or gesture hint
            let centerPillX: Float = 68
            let centerPillW: Float = max(140, vw - 136)
            pushSlab(x: centerPillX, y: composerTop, w: centerPillW, h: 44, clip: fullClip, fill: cWell, accent: cAccent, radius: 22, kind: 1, border: 0.56)

            let hintText: String
            let hintCol: SIMD4<Float>
            if !voicePartialPreview.isEmpty {
                var tail = voicePartialPreview
                let maxW = max(80, centerPillW - 32)
                while tail.count > 6 && atlas.measureWidth("…" + tail, style: .sansBody) > maxW {
                    tail.removeFirst()
                }
                hintText = (tail.count < voicePartialPreview.count) ? ("…" + tail) : tail
                hintCol = cIce
            } else if voiceState == "transcribing" {
                hintText = "Transcribing on-device…"
                hintCol = cIce
            } else if voiceMode == "hold" {
                hintText = "← Slide left to cancel"
                hintCol = cMuted
            } else if voiceModePinned || voiceSendOnRelease {
                hintText = "Tap ✓ to send to Zeratul"
                hintCol = cAccent
            } else {
                hintText = "Tap ✓ to insert"
                hintCol = cAccent
            }
            let hw = atlas.measureWidth(hintText, style: .sansSmall)
            pushText(hintText, x: centerPillX + max(16, (centerPillW - hw) * 0.5), baselineY: composerTop + 26.5, style: .sansSmall, color: hintCol, clip: SIMD4<Float>(centerPillX + 12, composerTop, centerPillX + centerPillW - 12, composerTop + 44))

            // Right 44x44 3D Bevel Done ("✓" via Analytic SDF Kind 8)
            let doneX = vw - 60
            pushSlab(x: doneX, y: composerTop, w: 44, h: 44, clip: fullClip, fill: cBtnPrim, accent: cOk, radius: 22, press: pressVoiceDone, kind: 2, border: 0.72)
            pushSlab(x: doneX + 11, y: composerTop + 11, w: 22, h: 22, clip: fullClip, fill: cOk, accent: cOk, kind: 8, morph: 1.0)
            hitVoiceDoneRect = CGRect(x: CGFloat(doneX), y: CGFloat(composerTop), width: 44, height: 44)
        } else {
            hitVoiceCancelRect = .zero
            hitVoiceDoneRect = .zero

            let trimmedEmpty = composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            let isRunning = (sessionStatus == "running")
            let showGhostMic = (!trimmedEmpty && !isRunning)
            let inpW = vw - (showGhostMic ? 132 : 86)

            pushSlab(x: 16, y: composerTop, w: inpW, h: 44, clip: fullClip, fill: cWell, accent: cAccent, radius: 22, kind: 1, border: isComposerFocused ? 0.78 : 0.28)
            let shown: String
            if composerText.isEmpty {
                shown = "Message Zeratul"
            } else {
                let maxTextW = max(80, inpW - 34)
                if atlas.measureWidth(composerText, style: .sansBody) <= maxTextW {
                    shown = composerText
                } else {
                    var tail = composerText
                    while tail.count > 4 && atlas.measureWidth("…" + tail, style: .sansBody) > maxTextW {
                        tail.removeFirst()
                    }
                    shown = "…" + tail
                }
            }
            pushText(shown, x: 32, baselineY: composerTop + 27, style: .sansBody, color: composerText.isEmpty ? cMuted : cInk, clip: SIMD4<Float>(28, composerTop, 16 + inpW - 14, composerTop + 44))
            if isComposerFocused && sin(elapsed * 6.5) > 0 {
                let cx = 32 + (composerText.isEmpty ? 0 : atlas.measureWidth(shown, style: .sansBody)) + 2
                pushSlab(x: min(cx, 16 + inpW - 16), y: composerTop + 13, w: 1.8, h: 18, clip: fullClip, fill: cAccent, accent: cIce, radius: 1, kind: 6, border: 0)
            }
            hitComposerRect = CGRect(x: 16, y: CGFloat(composerTop), width: CGFloat(inpW), height: 44)

            if trimmedEmpty && !isRunning {
                // Empty draft & idle: primary 44x44 3D bevel button is Studio Mic (Analytic SDF Kind 8)
                let micX = vw - 60
                pushSlab(x: micX, y: composerTop, w: 44, h: 44, clip: fullClip, fill: cBtnPrim, accent: cAccent, radius: 22, press: pressMic, kind: 2, border: 0.72)
                pushSlab(x: micX + 10, y: composerTop + 10, w: 24, h: 24, clip: fullClip, fill: cIce, accent: cIce, kind: 8, morph: 0.0)
                hitMicRect = CGRect(x: CGFloat(micX), y: CGFloat(composerTop), width: 44, height: 44)
                hitSendRect = .zero
            } else {
                if showGhostMic {
                    let ghostX = vw - 106
                    pushSlab(x: ghostX, y: composerTop, w: 40, h: 44, clip: fullClip, fill: cBtn, accent: cAccent, radius: 20, press: pressMic, kind: 2, border: 0.42)
                    pushSlab(x: ghostX + 9, y: composerTop + 11, w: 22, h: 22, clip: fullClip, fill: cAccent, accent: cAccent, kind: 8, morph: 0.0)
                    hitMicRect = CGRect(x: CGFloat(ghostX), y: CGFloat(composerTop), width: 40, height: 44)
                } else {
                    hitMicRect = .zero
                }
                let sendX = vw - 60
                let showStop = (isRunning && trimmedEmpty)
                pushSlab(x: sendX, y: composerTop, w: 44, h: 44, clip: fullClip, fill: showStop ? cBtnDanger : cBtnPrim, accent: showStop ? cAlert : cAccent, radius: 22, press: pressSend, kind: 2, border: 0.70)
                if showStop {
                    pushSlab(x: sendX + 15.5, y: composerTop + 15.5, w: 13, h: 13, clip: fullClip, fill: cAlert, accent: cAlert, radius: 3, kind: 6, border: 0)
                } else {
                    let aw = atlas.measureWidth("↑", style: .sansTitle)
                    pushText("↑", x: sendX + (44 - aw) * 0.5, baselineY: composerTop + 28.5, style: .sansTitle, color: cIce, clip: fullClip)
                }
                hitSendRect = CGRect(x: CGFloat(sendX), y: CGFloat(composerTop), width: 44, height: 44)
            }
        }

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
            let curHost = hosts.first(where: { $0.hostId == activeHostId }) ?? hosts.first
            pushSlab(x: mx, y: my, w: mw, h: 108, clip: fullClip, fill: cWell, accent: cAccent, radius: 12, kind: 1, border: 0.28)
            pushText(truncatedText(curHost?.name ?? "No Mac paired", style: .sansBold, maxWidth: mw - 24), x: mx + 12, baselineY: my + 24, style: .sansBold, color: cInk, clip: fullClip)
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

            my += 114
            // Inference compute target card: Auto | Local | Cloud (fast TPU) | TEE (H100 CC)
            let usingCloudBadge = activeSessionUsingCloud || computeTarget == "cloud" || computeTarget == "tee"
            let isTeeBadge = usingCloudBadge && (computeTarget == "tee" || activeCloudModelId == Self.cloudPq4aModelId)
            pushSlab(x: mx, y: my, w: mw, h: 68, clip: fullClip, fill: cWell, accent: usingCloudBadge ? cOk : cAccent, radius: 12, kind: 1, border: 0.28)
            pushText("Inference", x: mx + 12, baselineY: my + 21, style: .sansBold, color: cInk, clip: fullClip)
            let infBadgeLbl = usingCloudBadge ? (isTeeBadge ? "Cloud TEE" : "Cloud TPU") : "Local GPU"
            let infBadgeW = atlas.measureWidth(infBadgeLbl, style: .monoStat)
            let infPillW = infBadgeW + 14
            let infPillX = mx + mw - 8 - infPillW
            pushSlab(x: infPillX, y: my + 7, w: infPillW, h: 20, clip: fullClip, fill: cBtn, accent: usingCloudBadge ? cOk : cAccent, radius: 6, kind: 2, border: 0.38)
            pushText(infBadgeLbl, x: infPillX + 7, baselineY: my + 20.5, style: .monoStat, color: usingCloudBadge ? cOk : cAccent, clip: fullClip)

            let cbY = my + 33
            let cbW = (mw - 34) / 4
            let computeTabs: [(key: String, label: String)] = [
                ("auto", "Auto"),
                ("local", "Local"),
                ("cloud", "Cloud"),
                ("tee", "TEE")
            ]
            for (ti, tab) in computeTabs.enumerated() {
                let tx = mx + 8 + Float(ti) * (cbW + 6)
                let sel = (computeTarget == tab.key)
                let isCloudTab = (tab.key == "cloud" || tab.key == "tee")
                let tabAcc = (isCloudTab && sel) ? cOk : (sel ? cAccent : cMuted)
                pushSlab(x: tx, y: cbY, w: cbW, h: 28, clip: fullClip, fill: sel ? cBtnPrim : cBtn, accent: tabAcc, radius: 8, kind: 2, border: sel ? 0.62 : 0.28)
                let tw = atlas.measureWidth(tab.label, style: .monoStat)
                pushText(tab.label, x: tx + (cbW - tw) * 0.5, baselineY: cbY + 18, style: .monoStat, color: sel ? (isCloudTab ? cOk : cIce) : cInk, clip: fullClip)
                let rect = CGRect(x: CGFloat(tx), y: CGFloat(cbY), width: CGFloat(cbW), height: 28)
                if tab.key == "auto" { hitMenuComputeAutoRect = rect }
                else if tab.key == "local" { hitMenuComputeLocalRect = rect }
                else if tab.key == "cloud" { hitMenuComputeCloudRect = rect }
                else { hitMenuComputeTeeRect = rect }
            }

            my += 76
            // On-device Voice card (Darklit v2 <= 10 words, 0 ALL-CAPS)
            pushSlab(x: mx, y: my, w: mw, h: 72, clip: fullClip, fill: cWell, accent: cAccent, radius: 12, kind: 1, border: 0.28)
            pushText("Voice", x: mx + 12, baselineY: my + 21, style: .sansBold, color: cInk, clip: fullClip)
            let mBadgeLbl = voiceDownloadPct.map { "Whisper \($0)%" } ?? voiceActiveModelShort
            let modelBadgeW = atlas.measureWidth(mBadgeLbl, style: .monoStat)
            let mPillW = modelBadgeW + 14
            let mPillX = mx + mw - 8 - mPillW
            pushSlab(x: mPillX, y: my + 7, w: mPillW, h: 20, clip: fullClip, fill: cBtn, accent: cAccent, radius: 6, kind: 2, border: 0.36)
            pushText(mBadgeLbl, x: mPillX + 7, baselineY: my + 20.5, style: .monoStat, color: cAccent, clip: fullClip)
            hitMenuVoiceModelRect = CGRect(x: CGFloat(mPillX), y: CGFloat(my + 7), width: CGFloat(mPillW), height: 20)

            let vbY = my + 33
            let styleW = (mw - 24) * 0.44
            let autoW = (mw - 24) * 0.56
            let styleTitle = voiceStyle == "prose" ? "Style: Prose" : (voiceStyle == "verbatim" ? "Style: Raw" : "Style: Code")
            pushSlab(x: mx + 8, y: vbY, w: styleW, h: 29, clip: fullClip, fill: cBtn, accent: cAccent, radius: 8, kind: 2, border: 0.38)
            pushText(styleTitle, x: mx + 8 + (styleW - atlas.measureWidth(styleTitle, style: .monoStat)) * 0.5, baselineY: vbY + 18.5, style: .monoStat, color: cInk, clip: fullClip)
            hitMenuVoiceStyleRect = CGRect(x: CGFloat(mx + 8), y: CGFloat(vbY), width: CGFloat(styleW), height: 29)

            let sendXMenu = mx + 16 + styleW
            let sendLbl = voiceSendOnRelease ? "Send on release · On" : "Send on release"
            pushSlab(x: sendXMenu, y: vbY, w: autoW, h: 29, clip: fullClip, fill: voiceSendOnRelease ? cBtnPrim : cBtn, accent: voiceSendOnRelease ? cOk : cMuted, radius: 8, kind: 2, border: voiceSendOnRelease ? 0.62 : 0.30)
            pushText(sendLbl, x: sendXMenu + (autoW - atlas.measureWidth(sendLbl, style: .monoStat)) * 0.5, baselineY: vbY + 18.5, style: .monoStat, color: voiceSendOnRelease ? cOk : cInk, clip: fullClip)
            hitMenuVoiceSendRect = CGRect(x: CGFloat(sendXMenu), y: CGFloat(vbY), width: CGFloat(autoW), height: 29)

            let labY = vh - bottomSafe - 96
            my += 80
            if my + 58 < labY {
                pushText("Recent chats", x: mx, baselineY: my + 12, style: .sansSmall, color: cMuted, clip: fullClip)
                my += 20
                let maxSessions = max(0, min(4, Int((labY - my - 6) / 39)))
                for (si, s) in recentSessions.prefix(maxSessions).enumerated() {
                    let isSel = s.sessionId == activeSessionId
                    pushSlab(x: mx, y: my, w: mw, h: 34, clip: fullClip, fill: isSel ? cBtnPrim : cWell, accent: isSel ? cAccent : cMuted, radius: 9, kind: 1, border: isSel ? 0.55 : 0.16)
                    pushText(String(s.title.prefix(26)), x: mx + 12, baselineY: my + 21.5, style: .sansSmall, color: isSel ? cIce : cInk, clip: fullClip)
                    hitMenuSessionRects.append((si, CGRect(x: CGFloat(mx), y: CGFloat(my), width: CGFloat(mw), height: 34)))
                    my += 39
                }
            }

            // Bottom menu actions: 3D UI Lab + Classic Web fallback
            pushSlab(x: mx, y: labY, w: mw, h: 38, clip: fullClip, fill: cBtnPrim, accent: cAccent, radius: 10, kind: 2, border: 0.60)
            pushText("3D UI Lab", x: mx + (mw - atlas.measureWidth("3D UI Lab", style: .sansButton)) * 0.5, baselineY: labY + 23.5, style: .sansButton, color: cIce, clip: fullClip)
            hitMenuLabRect = CGRect(x: CGFloat(mx), y: CGFloat(labY), width: CGFloat(mw), height: 38)

            let classicY = vh - bottomSafe - 50
            pushSlab(x: mx, y: classicY, w: mw, h: 36, clip: fullClip, fill: cBtn, accent: cMuted, radius: 10, kind: 2, border: 0.28)
            pushText("Open classic web", x: mx + (mw - atlas.measureWidth("Open classic web", style: .sansSmall)) * 0.5, baselineY: classicY + 22, style: .sansSmall, color: cMuted, clip: fullClip)
            hitMenuClassicRect = CGRect(x: CGFloat(mx), y: CGFloat(classicY), width: CGFloat(mw), height: 36)
        }

        let uniformVoiceEnergy: Float = isVoiceDictating
            ? max(0.24, min(0.95, 0.24 + voiceEnergyLive * 0.72))
            : (voiceModePinned ? 0.16 : (sessionStatus == "running" ? 0.30 : 0.06))
        let useLiveSpectrum = isVoiceDictating
        var uniforms = Uniforms(
            viewportPt: SIMD2<Float>(vw, vh),
            time: elapsed,
            reducedMotion: reducedMotion ? 1.0 : 0.0,
            accentR: cAccent.x, accentG: cAccent.y, accentB: cAccent.z,
            voiceEnergy: uniformVoiceEnergy,
            voiceBars0: useLiveSpectrum ? SIMD4<Float>(voiceBarsSmooth[0], voiceBarsSmooth[1], voiceBarsSmooth[2], voiceBarsSmooth[3]) : SIMD4<Float>(-1, -1, -1, -1),
            voiceBars1: useLiveSpectrum ? SIMD4<Float>(voiceBarsSmooth[4], voiceBarsSmooth[5], voiceBarsSmooth[6], voiceBarsSmooth[7]) : SIMD4<Float>(-1, -1, -1, -1),
            voiceBars2: useLiveSpectrum ? SIMD4<Float>(voiceBarsSmooth[8], voiceBarsSmooth[9], voiceBarsSmooth[10], voiceBarsSmooth[11]) : SIMD4<Float>(-1, -1, -1, -1),
            voiceBars3: useLiveSpectrum ? SIMD4<Float>(voiceBarsSmooth[12], voiceBarsSmooth[13], voiceBarsSmooth[14], voiceBarsSmooth[15]) : SIMD4<Float>(-1, -1, -1, -1)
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

        syncAccessibilityOverlay(vw: vw, vh: vh, headerBottom: headerBottom)
    }

    private func syncAccessibilityOverlay(vw: Float, vh: Float, headerBottom: Float) {
        let hasUndo = (undoSnapshot != nil && !menuOpen && !isVoiceDictating)
        let lastNodeText = nodes.last?.text ?? ""
        let sig = "\(Int(vw))x\(Int(vh))|\(menuOpen)|\(Int((menuAnim * 20).rounded()))|\(computeTarget)|\(activeSessionUsingCloud)|\(activeCloudModelId)|\(voiceModePinned)|\(Int((voiceCardAnim * 20).rounded()))|\(voiceState)|\(voiceStyle)|\(voiceSendOnRelease)|\(composerText.isEmpty)|\(sessionStatus)|\(hasUndo)|\(nodes.count)|\(lastNodeText.count)|\(hitThinkingRects.count)"
        guard sig != lastA11ySignature else { return }
        lastA11ySignature = sig

        var els: [Any] = []
        func makeEl(label: String, id: String, rect: CGRect, traits: UIAccessibilityTraits = .button, value: String? = nil) -> UIAccessibilityElement {
            let el = UIAccessibilityElement(accessibilityContainer: view as Any)
            el.accessibilityLabel = label
            el.accessibilityIdentifier = id
            el.accessibilityTraits = traits
            el.accessibilityFrameInContainerSpace = rect
            el.accessibilityValue = value
            return el
        }

        if menuOpen {
            els.append(makeEl(label: "Menu", id: "zeratul-menu-heading", rect: CGRect(x: menuPanelRect.minX + 18, y: 54, width: 100, height: 28), traits: .header))
            els.append(makeEl(label: "Close sheet", id: "zeratul-menu-close", rect: hitMenuCloseRect))
            els.append(makeEl(label: "Inference Auto", id: "zeratul-compute-auto", rect: hitMenuComputeAutoRect, value: computeTarget == "auto" ? "1" : "0"))
            els.append(makeEl(label: "Inference Local", id: "zeratul-compute-local", rect: hitMenuComputeLocalRect, value: computeTarget == "local" ? "1" : "0"))
            els.append(makeEl(label: "Inference Cloud PQ4A", id: "zeratul-compute-cloud", rect: hitMenuComputeCloudRect, value: computeTarget == "cloud" ? "1" : "0"))
            els.append(makeEl(label: "Inference Cloud TEE", id: "zeratul-compute-tee", rect: hitMenuComputeTeeRect, value: computeTarget == "tee" ? "1" : "0"))
            els.append(makeEl(label: "Voice model \(voiceActiveModelShort)", id: "zeratul-voice-model", rect: hitMenuVoiceModelRect))
            let styleTitle = voiceStyle == "prose" ? "Style: Prose" : (voiceStyle == "verbatim" ? "Style: Raw" : "Style: Code")
            els.append(makeEl(label: styleTitle, id: "zeratul-voice-style", rect: hitMenuVoiceStyleRect))
            els.append(makeEl(label: "Send on release", id: "zeratul-voice-send-on-release", rect: hitMenuVoiceSendRect, value: voiceSendOnRelease ? "1" : "0"))
            els.append(makeEl(label: "Reconnect", id: "zeratul-menu-reconnect", rect: hitMenuReconnectRect))
            els.append(makeEl(label: "Pair new Mac", id: "zeratul-menu-pair", rect: hitMenuPairNewRect))
            els.append(makeEl(label: "Unpair", id: "zeratul-menu-unpair", rect: hitMenuUnpairRect))
            els.append(makeEl(label: "3D UI Lab", id: "zeratul-menu-lab", rect: hitMenuLabRect))
            els.append(makeEl(label: "Open classic web", id: "zeratul-menu-classic-web", rect: hitMenuClassicRect))
            view.accessibilityElements = els
            return
        }

        els.append(makeEl(label: "Zeratul", id: "zeratul-header-title", rect: CGRect(x: 34, y: CGFloat(headerBottom - 40), width: 110, height: 30), traits: .staticText))
        els.append(makeEl(label: "Voice mode", id: "zeratul-voice-mode-btn", rect: hitVoiceModeHdrRect, value: voiceModePinned ? "1" : "0"))
        els.append(makeEl(label: "New chat", id: "zeratul-new-chat", rect: hitNewRect))
        els.append(makeEl(label: "Menu", id: "zeratul-menu-btn", rect: hitMenuRect))

        if let last = nodes.last {
            els.append(makeEl(label: last.text, id: "zeratul-last-message", rect: CGRect(x: 16, y: CGFloat(headerBottom + 16), width: CGFloat(vw - 32), height: 64), traits: .staticText))
        }
        if let th = hitThinkingRects.last, th.idx < nodes.count {
            let expanded = nodes[th.idx].expanded || nodes[th.idx].streaming
            els.append(makeEl(
                label: expanded ? "Hide thinking trace" : "Show thinking trace",
                id: "zeratul-thinking-toggle",
                rect: th.rect,
                value: expanded ? "1" : "0"
            ))
        }
        if let fb = hitFallbackCloudRects.last {
            els.append(makeEl(label: "Cloud PQ4A", id: "zeratul-error-cloud-fallback", rect: fb.rect))
        }

        if hasUndo && !hitUndoRect.isEmpty {
            els.append(makeEl(label: "Undo", id: "zeratul-voice-undo", rect: hitUndoRect))
        }

        if isVoiceDictating {
            els.append(makeEl(label: "Cancel", id: "zeratul-voice-cancel", rect: hitVoiceCancelRect))
            els.append(makeEl(label: "Done", id: "zeratul-voice-done", rect: hitVoiceDoneRect))
        } else {
            els.append(composerField)
            if !hitMicRect.isEmpty {
                els.append(makeEl(label: "Dictate", id: "zeratul-composer-mic", rect: hitMicRect))
            }
            if !hitSendRect.isEmpty {
                let lbl = (sessionStatus == "running" && composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    ? "Stop generation"
                    : "Send message"
                els.append(makeEl(label: lbl, id: "zeratul-composer-send", rect: hitSendRect))
            }
        }
        view.accessibilityElements = els
    }
}
