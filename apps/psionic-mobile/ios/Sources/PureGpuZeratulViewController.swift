import AuthenticationServices
import Foundation
import Metal
import MetalKit
import SafariServices
import UIKit

/// Full Pure-GPU 3D **Zeratul Mode** (`MTKView` only — zero `WKWebView`, zero
/// `com.apple.WebKit.WebContent` process, `0 MB` WebKit RAM).
///
/// Reuses `CoalesceSceneHost`, `Cui3dGlyphAtlas` (`Psionic Sans` + `Psionic Mono`),
/// `PureGpuComponentLibraryShaders.metal`, and `#authority` Coax `fenwick.coax` +
/// `zeratul_scene.coax` (`cui3d_bridge_zeratul_*`), wired straight to real
/// `ServerLinkManager` daemon RPCs, live SSE streaming, and in-process `pmc_voice`.
@MainActor
final class PureGpuZeratulViewController: UIViewController, MTKViewDelegate, UITextViewDelegate, UITextFieldDelegate, ASWebAuthenticationPresentationContextProviding {
    struct Uniforms {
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

    struct SlabInstance {
        var rect: SIMD4<Float>
        var clipRect: SIMD4<Float>
        var fillColor: SIMD4<Float>
        var accentColor: SIMD4<Float>
        var params: SIMD4<Float>
        var extra: SIMD4<Float>
    }

    struct GlyphInstance {
        var dstRect: SIMD4<Float>
        var uvRect: SIMD4<Float>
        var color: SIMD4<Float>
        var clipRect: SIMD4<Float>
    }

    enum ItemKind {
        case user
        case thinking
        case assistant
        case tool
        case diff
        case system
        case error
    }

    struct PlacedGlyph {
        let scalar: Unicode.Scalar
        let style: Cui3dGlyphAtlas.Style
        let color: SIMD4<Float>
        let x: Float
        let y: Float
        let isCode: Bool
        let arrivedAt: CFTimeInterval
    }

    struct CodeSpan {
        let rect: SIMD4<Float>
        let arrivedAt: CFTimeInterval
    }

    struct TableSlab {
        let rect: SIMD4<Float>
        let fill: SIMD4<Float>
        let accent: SIMD4<Float>
        let radius: Float
        let border: Float
        let arrivedAt: CFTimeInterval
    }

    struct MessageMetrics {
        var model: String = ""
        var ttftMs: Double? = nil
        var tokensPerSecond: Double? = nil
        var inputTokens: Int? = nil
        var outputTokens: Int? = nil
        var elapsedMs: Double? = nil

        var hasAny: Bool {
            !model.isEmpty || ttftMs != nil || tokensPerSecond != nil || inputTokens != nil || outputTokens != nil || elapsedMs != nil
        }

        func summaryLine(fallbackModel: String) -> String {
            var parts: [String] = []
            let m = model.isEmpty ? fallbackModel : model
            if !m.isEmpty {
                let short = m.components(separatedBy: "/").last ?? m
                parts.append(short)
            }
            if let tps = tokensPerSecond, tps > 0.05 {
                parts.append(String(format: "%.1f tok/s", tps))
            }
            if let ttft = ttftMs, ttft > 0 {
                if ttft >= 1000 {
                    parts.append(String(format: "%.2fs TTFT", ttft / 1000.0))
                } else {
                    parts.append("\(Int(ttft.rounded()))ms TTFT")
                }
            }
            if let outTok = outputTokens, outTok > 0 {
                if let inTok = inputTokens, inTok > 0 {
                    parts.append("\(inTok) in / \(outTok) out")
                } else {
                    parts.append("\(outTok) tok")
                }
            }
            if let el = elapsedMs, el > 0 {
                if el >= 1000 {
                    parts.append(String(format: "%.1fs", el / 1000.0))
                } else {
                    parts.append("\(Int(el.rounded()))ms")
                }
            }
            return parts.isEmpty ? "No telemetry captured for this message" : parts.joined(separator: " · ")
        }
    }

    struct TranscriptNode {
        let id: String
        var kind: ItemKind
        var text: String
        var toolName: String = ""
        var toolSummary: String = ""
        var toolOutput: String = ""
        var toolStatus: String = "ok"
        var burstCount: Int = 1
        var burstSteps: [String] = []
        var diffFilePath: String = ""
        var diffAdded: Int = 0
        var diffRemoved: Int = 0
        var expanded: Bool = false
        var expandAnim: Float = 0
        var expandVel: Float = 0
        var streaming: Bool = false
        var userToggledThinking: Bool = false
        var thinkingDurationSec: Double? = nil
        var metrics = MessageMetrics()
        var infoExpanded: Bool = false
        var infoExpandAnim: Float = 0
        var infoExpandVel: Float = 0
        var firstDeltaTsMs: Double = 0
        var lastDeltaTsMs: Double = 0
        var deltaChunkCount: Int = 0
        var firstSeenAt: CFTimeInterval = CACurrentMediaTime()
        var layoutWidth: Float = 0
        var layoutTextLen: Int = -1
        var layoutExpanded: Bool = false
        var layoutStreaming: Bool = false
        var placed: [PlacedGlyph] = []
        var codePills: [CodeSpan] = []
        var tableSlabs: [TableSlab] = []
        var expandedHeight: Float = 52
        var height: Float = 52
    }

    struct PendingApproval {
        let approvalId: String
        let numericId: UInt64
        let toolName: String
        let summary: String
        let command: String
        var broker: cui3d_zeratul_approval_broker_t
    }

    struct SessionSummary {
        let sessionId: String
        let title: String
        let status: String
        let updatedMs: Double
    }

    struct HostRow {
        let hostId: String
        let name: String
        let reachability: String
        let rttMs: Int?
    }

    enum HitTarget: Equatable {
        case none
        case newThreadBtn
        case menuBtn
        case composerInput
        case sendOrStopBtn
        case latestPill
        case thinkingToggle(Int)
        case toolToggle(Int)
        case copyMsg(Int)
        case infoMsg(Int)
        case acceptSuggestionBtn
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
        case menuBackdrop
        case menuClose
        case menuCloudLogin
        case menuReconnect
        case menuPairNew
        case menuUnpair
        case menuComputeAuto
        case menuComputeLocal
        case menuComputeCloud
        case menuComputeTee
        case menuVoiceModel
        case menuVoiceSecondaryChip
        case menuVoiceStyle
        case menuVoiceSendOnRelease
        case menuSelectSession(Int)
        case menuOpenLocalModels
        case menuOpenZealotGym
        case menuOpenVoiceCall
        case menuOpenLab
        case menuOpenClassicWeb
        case modelsSheetClose
        case modelsSheetBackdrop
        case modelsSheetPackAction(Int)
        case modelsSheetDownloadAll
        case welcomeLocalModelsBtn
        case gymSheetClose
        case gymSheetRunBench
        case gymSheetBackdrop
        case voiceCallMuteBtn
        case voiceCallVisualBtn
        case voiceCallEndBtn
        case voiceCallConsentShareOnce
        case voiceCallConsentDecline
        case jarvisFloorSlot(Int)
        case jarvisConfirmAccept
        case jarvisConfirmCancel
        case jarvisUndoBtn
        case demoChip(Int)
    }

    // Canonical Zeron-Psionic OLED palette (1:1 parity with Coax `tokens.coax` `ui3d_palette_psionic`)
    let cCard         = SIMD4<Float>(0.059, 0.059, 0.075, 0.98)
    let cCardUser     = SIMD4<Float>(0.106, 0.106, 0.129, 0.97)
    let cWell         = SIMD4<Float>(0.035, 0.035, 0.051, 0.98)
    let cBtn          = SIMD4<Float>(0.086, 0.086, 0.106, 0.96)
    let cBtnPrim      = SIMD4<Float>(0.063, 0.155, 0.195, 0.96)
    let cPrimarySolid = SIMD4<Float>(0.420, 0.765, 0.847, 1.00)
    let cPrimaryInk   = SIMD4<Float>(0.020, 0.043, 0.059, 1.00)
    let cBtnDanger    = SIMD4<Float>(0.195, 0.055, 0.062, 0.96)
    let cInk          = SIMD4<Float>(0.953, 0.953, 0.961, 1.00)
    let cMuted        = SIMD4<Float>(0.478, 0.478, 0.510, 1.00)
    let cAccent       = SIMD4<Float>(0.420, 0.765, 0.847, 1.00)
    let cIce          = SIMD4<Float>(0.498, 0.847, 1.000, 1.00)
    let cOk           = SIMD4<Float>(0.290, 0.871, 0.502, 1.00)
    let cWarn         = SIMD4<Float>(0.918, 0.702, 0.310, 1.00)
    let cAlert        = SIMD4<Float>(0.941, 0.392, 0.345, 1.00)

    static let zeratulModelId = "psionic/zeratul"
    static let cloudFastPq4aModelId = "openagents/pq4a"
    static let cloudPq4aModelId = "openagents/pq4a-confidential"
    static let voiceStyleDefaultsKey = "psionic.zeratul.voiceStyle"
    static let voiceSendDefaultsKey = "psionic.zeratul.voiceSendOnRelease"
    static let computeTargetDefaultsKey = "psionic.zeratul.computeTarget"

    let serverLink: ServerLinkManager
    let localDaemonHost = ZeratulLocalDaemonHost()
    let voiceHost = PsionicVoiceHost()
    let duplexHost = AudioDuplexHost()
    let liveActivityCoordinator = LiveActivityCoordinator()
    var onRequirePairRoot: (() -> Void)?
    var onOpenClassicWeb: (() -> Void)?

    private(set) var sceneHost: CoalesceSceneHost?
    private(set) var metalView: MTKView?
    var device: MTLDevice?
    var commandQueue: MTLCommandQueue?
    var bgPipeline: MTLRenderPipelineState?
    var slabPipeline: MTLRenderPipelineState?
    var glyphPipeline: MTLRenderPipelineState?
    var atlas: Cui3dGlyphAtlas?
    var slabBuffer: MTLBuffer?
    var glyphBuffer: MTLBuffer?
    var cjkGlyphBuffer: MTLBuffer?
    let maxSlabs = 1536
    let maxGlyphs = 32768
    let maxCjkGlyphs = 512
    var isAppActive = true
    var staticFrameAllowance: Int = 3

    static let fenwickCapacity = 16_384
    var zeratulState: cui3d_zeratul_state_t = cui3d_bridge_zeratul_init(0)
    var lastCoaxSlabHeader = cui3d_slab_header_t()
    var coaxSlabInstances = [cui3d_instance_t](repeating: cui3d_instance_t(), count: 128)
    var coaxSlabA11y = [cui3d_a11y_node_rect_t](repeating: cui3d_a11y_node_rect_t(), count: 32)
    var coaxSlabLabels = [UInt8](repeating: 0, count: 1024)
    var coaxTurnItems = [cui3d_zeratul_turn_item_t](repeating: cui3d_zeratul_turn_item_t(), count: 16_384)
    var fenwickTree = [Int64](repeating: 0, count: 16_385)
    var fenwickHeights = [Int64](repeating: 0, count: 16_385)
    var fenwickSyncedCount: Int = 0
    var nextApprovalSeq: UInt64 = 1
    var nextApprovalEpoch: UInt64 = 1

    let composerTextView = UITextView()
    let legacyVoiceTestField = UITextField()
    var hasLegacyVoiceFixtureEnv = false
    var composerText: String = ""
    var composerMarkedImeText: String = ""
    var composerSuggestion: String = ""
    var suggestionTask: Task<Void, Never>?
    var lastSuggestedNodeId: String = ""
    var currentTurnStartTsMs: Double = 0
    var currentTurnFirstTokenTsMs: Double = 0
    var isComposerFocused = false
    var keyboardHeight: CGFloat = 0
    var dictationDraftBytes = [UInt8](repeating: 0, count: 8192)
    var dictationBackupBytes = [UInt8](repeating: 0, count: 8192)
    var dictationUndoState = cui3d_zeratul_dictation_undo_t()

    let localModelsCoordinator = LocalModelsCoordinator.shared
    var modelsSheetOpen = false
    var modelsAnim: Float = 0, modelsVel: Float = 0
    var modelsCardRect: CGRect = .zero
    var hitMenuLocalModelsRect: CGRect = .zero
    var hitModelsCloseRect: CGRect = .zero
    var hitModelsPackActionRects: [(idx: Int, rect: CGRect)] = []
    var hitModelsDownloadAllRect: CGRect = .zero
    var hitWelcomeLocalModelsRect: CGRect = .zero

    let zealotGymHost = ZealotGymHost.shared
    var zealotGymSheetOpen = false
    var gymAnim: Float = 0, gymVel: Float = 0
    var gymStage: UInt32 = 0
    var gymProgressPct: UInt32 = 0
    var gymJetsamPct: UInt32 = 0
    var gymThermalCode: UInt32 = 0
    var gymAvailMb: Int = 0
    var gymThermalLabel: String = "Nominal"
    var gymStageNote: String = ""
    var gymLastSampleTime: CFTimeInterval = 0
    var gymRunningBench = false
    var hitMenuZealotGymRect: CGRect = .zero
    var hitGymCloseRect: CGRect = .zero
    var hitGymRunRect: CGRect = .zero
    var gymCardRect: CGRect = .zero

    var hosts: [HostRow] = []
    var activeHostId: String?
    var isStandaloneMode: Bool = false
    var activeSessionId: String?
    var activeSessionTitle: String = "Zeratul"
    var sessionStatus: String = "idle"
    var activeActivity: String = ""
    var turnStartedAt: CFTimeInterval?
    var activeStreamId: String?
    var lastSeq: Int = 0
    var lastUserPrompt: String = ""
    var pendingPromptQueue: [String] = []
    var isDrainingPrompts = false
    var isBusyBoot = false
    var computeTarget: String = "auto"
    var activeSessionUsingCloud = false
    var activeCloudModelId: String = PureGpuZeratulViewController.cloudFastPq4aModelId
    var didAutoFallbackCurrentTurn = false
    var idleSessionPrewarmTask: Task<Void, Never>?

    var nodes: [TranscriptNode] = []
    var approvals: [PendingApproval] = []
    var recentSessions: [SessionSummary] = []

    var startTime: CFTimeInterval = CACurrentMediaTime()
    var lastFrameTime: CFTimeInterval = CACurrentMediaTime()
    var reducedMotion = false
    var scrollY: Float = 0
    var scrollVel: Float = 0
    var maxScrollY: Float = 0
    var isDraggingScroll = false
    var isFollowingTail = true
    var scrollToBottomActive = false
    var panStartScrollY: Float = 0

    var menuOpen = false
    var menuAnim: Float = 0, menuVel: Float = 0
    var voiceCardAnim: Float = 0, voiceCardVel: Float = 0
    var pressVoiceModeHdr: Float = 0, pressVoiceModeHdrT: Float = 0, pressVoiceModeHdrV: Float = 0
    var pressNew: Float = 0, pressNewT: Float = 0, pressNewV: Float = 0
    var pressMenu: Float = 0, pressMenuT: Float = 0, pressMenuV: Float = 0
    var pressSend: Float = 0, pressSendT: Float = 0, pressSendV: Float = 0
    var pressMic: Float = 0, pressMicT: Float = 0, pressMicV: Float = 0
    var pressVoiceCancel: Float = 0, pressVoiceCancelT: Float = 0, pressVoiceCancelV: Float = 0
    var pressVoiceDone: Float = 0, pressVoiceDoneT: Float = 0, pressVoiceDoneV: Float = 0
    var pressUndo: Float = 0, pressUndoT: Float = 0, pressUndoV: Float = 0
    var pressLatest: Float = 0, pressLatestT: Float = 0, pressLatestV: Float = 0
    var copiedMsgId: String?
    var copiedAt: CFTimeInterval = 0

    var voiceModePinned = false
    var voiceState: String = "idle"
    var voiceMode: String = "hold"
    var voiceEpoch: UInt64 = 0
    var lastConsumedResultEpoch: UInt64 = 0
    var voiceStartGen: UInt64 = 0
    var voiceElapsedMs: Int64 = 0
    var voiceListeningStartedAt: CFTimeInterval = 0
    var voiceLastSpeechAt: CFTimeInterval = 0
    var voiceHeardSpeechInEpoch = false
    var voiceActiveModelId: String = "apple-speech-ondevice"
    var voiceActiveModelShort: String = "On-device"
    var voiceDowngradeRecommended: Bool = false
    var voiceWaitingCellularModelId: String?
    var voiceLastDecodeMs: Int = 0
    var voiceDownloadPct: Int?
    var voicePartialPreview: String = ""
    var voiceStyle: String = "code"
    var voiceSendOnRelease: Bool = false
    var voiceBarsTarget: [Float] = Array(repeating: 0, count: 16)
    var voiceBarsSmooth: [Float] = Array(repeating: 0, count: 16)
    var voiceEnergyLive: Float = 0
    var voicePressDownAt: CFTimeInterval?
    var voicePendingReleaseHeldMs: Int64?
    var voiceSlideCancelled = false
    var undoSnapshot: (previousText: String, expiresAt: CFTimeInterval)?
    var lastA11ySignature: String = ""

    var hitVoiceModeHdrRect: CGRect = .zero
    var hitVoiceRibbonRect: CGRect = .zero
    var hitNewRect: CGRect = .zero
    var hitMenuRect: CGRect = .zero
    var hitSendRect: CGRect = .zero
    var hitMicRect: CGRect = .zero
    var hitVoiceCancelRect: CGRect = .zero
    var hitVoiceDoneRect: CGRect = .zero
    var hitUndoRect: CGRect = .zero
    var hitComposerRect: CGRect = .zero
    var hitLatestRect: CGRect = .zero
    var hitThinkingRects: [(idx: Int, rect: CGRect)] = []
    var hitToolRects: [(idx: Int, rect: CGRect)] = []
    var hitCopyRects: [(idx: Int, rect: CGRect)] = []
    var hitInfoRects: [(idx: Int, rect: CGRect)] = []
    var hitDemoChipRects: [(idx: Int, prompt: String, rect: CGRect)] = []
    var hitSuggestionAcceptRect: CGRect = .zero
    var hitRetryRect: CGRect = .zero
    var hitFallbackCloudRects: [(idx: Int, rect: CGRect)] = []
    var hitDismissRects: [(idx: Int, rect: CGRect)] = []
    var hitAllowRects: [(idx: Int, rect: CGRect)] = []
    var hitDenyRects: [(idx: Int, rect: CGRect)] = []
    var hitMenuCloseRect: CGRect = .zero
    var hitMenuCloudLoginRect: CGRect = .zero
    var hitMenuReconnectRect: CGRect = .zero
    var activeCloudAuthSession: ASWebAuthenticationSession?
    var hitMenuPairNewRect: CGRect = .zero
    var hitMenuUnpairRect: CGRect = .zero
    var hitMenuComputeAutoRect: CGRect = .zero
    var hitMenuComputeLocalRect: CGRect = .zero
    var hitMenuComputeCloudRect: CGRect = .zero
    var hitMenuComputeTeeRect: CGRect = .zero
    var hitMenuVoiceModelRect: CGRect = .zero
    var hitMenuVoiceSecondaryChipRect: CGRect = .zero
    var hitMenuVoiceStyleRect: CGRect = .zero
    var hitMenuVoiceSendRect: CGRect = .zero
    var hitMenuVoiceCallRect: CGRect = .zero

    // Wave V4 (#15076) Full-Screen 120 Hz Pure-OLED `#000000` Zeratul Voice Call State
    final class NativeMcpVisualConsentCoordinator {
        private(set) var approvedEpoch: Int64 = 0
        private(set) var consumed: Bool = false
        private(set) var lastCapturedPngBytes: Int = 0
        private(set) var lastCapturedBase64: String?

        func resetForCall(epoch: Int64) {
            approvedEpoch = 0
            consumed = false
            lastCapturedPngBytes = 0
            lastCapturedBase64 = nil
            _ = epoch
        }

        func approveShareOnce(kind: String, callEpoch: Int64, pngData: Data) -> Bool {
            guard !pngData.isEmpty else { return false }
            guard pmc_voice_admit_visual_share_once(true, consumed, callEpoch, callEpoch) else {
                return false
            }
            approvedEpoch = callEpoch
            consumed = true
            lastCapturedPngBytes = pngData.count
            lastCapturedBase64 = pngData.base64EncodedString()
            _ = kind
            return true
        }

        func decline() {
            approvedEpoch = 0
            consumed = false
        }
    }

    let mcpConsentCoordinator = NativeMcpVisualConsentCoordinator()
    var voiceCallOpen = false
    var voiceCallAnim: Float = 0, voiceCallVel: Float = 0
    var voiceCallPhase: String = "listening" // listening | thinking | speaking
    var voiceCallAwaitingReply = false
    var voiceCallMuted = false
    var voiceCallEpoch: Int64 = 0
    var voiceCallTurnEpoch: Int64 = 0
    var voiceCallUserCaption: String = ""
    var voiceCallAssistantCaption: String = ""
    var voiceCallSpecWords: Int = 0
    var voiceCallSpecText: String = ""
    var voiceCallSpecPrefillTask: Task<Void, Never>?
    var voiceCallLastVisualPngBytes: Int = 0
    var voiceCallBargeCount: Int = 0
    var voiceCallVisualConsentKind: String?
    var voiceCallApprovedOnceEpoch: Int64 = 0
    var voiceCallApprovedConsumed = false
    var voiceCallLastLiveActivityMs: Int64 = -1
    var voiceCallLastLiveActivityPhase: String = ""
    var voiceCallLongPressTimer: DispatchSourceTimer?
    var hitCallMuteRect: CGRect = .zero
    var hitCallVisualRect: CGRect = .zero
    var hitCallEndRect: CGRect = .zero
    var hitCallShareOnceRect: CGRect = .zero
    var hitCallDeclineRect: CGRect = .zero
    var hitMenuSessionRects: [(idx: Int, rect: CGRect)] = []
    var hitMenuLabRect: CGRect = .zero
    var hitMenuClassicRect: CGRect = .zero
    var menuPanelRect: CGRect = .zero
    var hitJarvisFloorRects: [(idx: Int, rect: CGRect)] = []
    var hitJarvisConfirmAcceptRect: CGRect = .zero
    var hitJarvisConfirmCancelRect: CGRect = .zero
    var hitJarvisUndoRect: CGRect = .zero
    var activeHit: HitTarget = .none

    var isVoiceDictating: Bool {
        voiceState == "opening" || voiceState == "listening" || voiceState == "transcribing"
    }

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
        self.sceneHost = CoalesceSceneHost(device: dev)
        self.atlas = Cui3dGlyphAtlas(device: dev, dpr: view.traitCollection.displayScale)
        self.zeratulState = cui3d_bridge_zeratul_init(reducedMotion ? 1 : 0)
        self.bootstrapJarvisIfConfigured()
        self.localModelsCoordinator.onChange = { [weak self] in
            self?.wakeRenderLoop()
        }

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
        cjkGlyphBuffer = dev.makeBuffer(length: maxCjkGlyphs * MemoryLayout<cui3d_glyph_quad_t>.stride, options: .storageModeShared)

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

        composerTextView.delegate = self
        composerTextView.backgroundColor = .clear
        composerTextView.textColor = .clear
        composerTextView.tintColor = UIColor(red: 0.420, green: 0.765, blue: 0.847, alpha: 0.9)
        composerTextView.font = UIFont.systemFont(ofSize: 15)
        composerTextView.textContainerInset = UIEdgeInsets(top: 10, left: 10, bottom: 10, right: 10)
        composerTextView.textContainer.lineFragmentPadding = 0
        composerTextView.isScrollEnabled = true
        composerTextView.showsVerticalScrollIndicator = false
        composerTextView.returnKeyType = .default
        composerTextView.autocapitalizationType = .sentences
        composerTextView.accessibilityLabel = "Message composer"
        composerTextView.accessibilityIdentifier = "zeratul-composer-input"
        view.addSubview(composerTextView)

        hasLegacyVoiceFixtureEnv = ProcessInfo.processInfo.environment["PSIONIC_AUDIO_FIXTURE"] != nil
        if hasLegacyVoiceFixtureEnv {
            legacyVoiceTestField.delegate = self
            legacyVoiceTestField.backgroundColor = .clear
            legacyVoiceTestField.textColor = .clear
            legacyVoiceTestField.tintColor = .clear
            legacyVoiceTestField.isUserInteractionEnabled = false
            legacyVoiceTestField.accessibilityLabel = "Message composer"
            legacyVoiceTestField.accessibilityIdentifier = "zeratul-composer-legacy-field"
            view.addSubview(legacyVoiceTestField)
        }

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
        duplexHost.onVoiceEvent = { [weak self] ev in
            Task { @MainActor in
                self?.handleDuplexVoiceCallEvent(ev)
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
        if ProcessInfo.processInfo.environment["PSIONIC_OPEN_ZERATUL_GYM_SHEET"] == "1" {
            zealotGymSheetOpen = true
            gymAnim = 1.0
        }
        if ProcessInfo.processInfo.environment["PSIONIC_OPEN_ZERATUL_VOICE_CALL"] == "1" {
            voiceCallOpen = true
            voiceCallAnim = 1.0
            voiceCallEpoch = 1
            voiceCallTurnEpoch = 1
            voiceCallPhase = ProcessInfo.processInfo.environment["PSIONIC_VOICE_CALL_PHASE"] ?? "listening"
            voiceCallUserCaption = ProcessInfo.processInfo.environment["PSIONIC_VOICE_CALL_CAPTION"] ?? "Explain Fenwick virtual list layout"
            if ProcessInfo.processInfo.environment["PSIONIC_OPEN_ZERATUL_VISUAL_CONSENT"] == "1" {
                voiceCallVisualConsentKind = "screen"
            }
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
        if ProcessInfo.processInfo.environment["PSIONIC_ZERATUL_DEMO_WORKBENCH"] == "1" {
            populateSyntheticTurnsForBenchmark(count: 1000)
            ingestExploratoryToolStep(id: "tb_1", name: "Read", summary: "fenwick.coax", output: "1..120 lines")
            ingestExploratoryToolStep(id: "tb_2", name: "Grep", summary: "scroll_follow_next", output: "4 matches")
            ingestExploratoryToolStep(id: "tb_3", name: "Bash", summary: "coax test", output: "22 checks passed")
            ingestDiffCard(
                id: "diff_1",
                filePath: "ui3d/zeratul_scene.coax",
                added: 14,
                removed: 2,
                patch: "+ scroll_follow_next(is_following_tail, at_bottom, evt)\n+ zeratul_approval_settle(broker, id, decision, epoch)\n- legacy_full_mode_toggle()"
            )
            enqueueApprovalForTest(
                approvalId: "apr_e2e_1",
                toolName: "Bash",
                summary: "git status --short",
                riskBps: 1200
            )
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
        let env = ProcessInfo.processInfo.environment
        if env["PSIONIC_PREVIEW_LOCAL_ERROR"] != "1"
            && env["PSIONIC_PREVIEW_MD_BASH"] != "1"
            && env["PSIONIC_PREVIEW_THINKING_TRACE"] != "1"
            && env["PSIONIC_ZERATUL_DEMO_WORKBENCH"] != "1"
            && env["PSIONIC_FORCE_ZERATUL_PREVIEW"] != "1"
            && env["PSIONIC_OPEN_ZERATUL_VOICE_CALL"] != "1"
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
        idleSessionPrewarmTask?.cancel()
        if let sid = activeStreamId {
            let link = serverLink
            Task { @MainActor in
                link.closeSseStream(streamId: sid)
            }
        }
    }

    @objc func handleWillResignActive() {
        isAppActive = false
        cancelMicLongPressTimer()
        if isVoiceDictating {
            cancelDictation(reason: "resign_active")
        }
        metalView?.isPaused = true
        _ = sceneHost?.drainGate.suspendAndDrain(maxWaitMs: CoalesceMetalDrainGate.maxBackgroundDrainMs)
    }

    @objc func handleDidBecomeActive() {
        isAppActive = true
        sceneHost?.drainGate.resumeSubmissions()
        wakeRenderLoop()
        if !isStandaloneMode {
            Task { @MainActor in
                await self.refreshHostsAndSessions(preserveCurrent: true)
            }
        }
    }

    func wakeRenderLoop() {
        staticFrameAllowance = 3
        if isAppActive, sceneHost?.drainGate.isSubmissionOpen != false {
            metalView?.isPaused = false
        }
    }

    func openExternalOAuthOrPreview(url: URL) {
        guard let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http" else { return }
        let safari = SFSafariViewController(url: url)
        safari.modalPresentationStyle = .pageSheet
        present(safari, animated: true)
    }

    // MARK: - On-Device Voice Dictation (`pmc_voice` + `setRangeText` + 1-Tap Undo)

    func applyVoiceStatusModelBadge(_ status: [String: Any]) {
        let mid = (status["activeModelId"] as? String) ?? ""
        if !mid.isEmpty {
            voiceActiveModelId = mid
        }
        voiceDowngradeRecommended = (status["modelChoiceDowngradeRecommended"] as? Bool) ?? false
        switch mid {
        case "psionic-parakeet-tdt-110m-q8": voiceActiveModelShort = "Parakeet 110M"
        case "psionic-parakeet-tdt-0.6b-v3-q8": voiceActiveModelShort = "Parakeet 0.6B"
        case "psionic-nemotron-streaming-en-q8": voiceActiveModelShort = "Nemotron Q8"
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

    func handleVoiceEvent(_ ev: [String: Any]) {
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
            wakeRenderLoop()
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
            var barsU8 = [UInt8](repeating: 0, count: 16)
            var rmsU32: UInt32 = 0
            if let rawBars = ev["barsQ8"] as? [NSNumber], rawBars.count == 16 {
                for i in 0..<16 {
                    barsU8[i] = UInt8(min(max(rawBars[i].intValue, 0), 255))
                }
            }
            if let rms = (ev["micRmsQ15"] as? NSNumber)?.intValue {
                rmsU32 = UInt32(max(0, rms))
                voiceEnergyLive = min(max(Float(rms) / 8192.0, 0), 1)
                if rms >= 900 {
                    voiceHeardSpeechInEpoch = true
                    voiceLastSpeechAt = CACurrentMediaTime()
                }
            }
            let orbCode: UInt32 = (voiceState == "transcribing")
                ? CUI3D_ZVOICE_THINKING
                : (isVoiceDictating ? CUI3D_ZVOICE_LISTENING : CUI3D_ZVOICE_IDLE)
            feedVoicePcmDirect(
                rmsQ15: rmsU32,
                barsQ8: barsU8,
                orbState: orbCode,
                isOpen: voiceModePinned || isVoiceDictating
            )
            updateComposerFrame()
            wakeRenderLoop()
        } else if kind == "dictation_result" {
            if let ep = (ev["epoch"] as? NSNumber)?.uint64Value, voiceEpoch > 0, ep == voiceEpoch {
                voiceState = "idle"
                voiceEpoch = 0
                voiceEnergyLive = 0
                voicePartialPreview = ""
                if let text = ev["text"] as? String {
                    consumeDictationResultOnce(epoch: ep, text: text)
                }
                updateComposerFrame()
                wakeRenderLoop()
            }
        }
    }

    func feedVoicePcmDirect(rmsQ15: UInt32, barsQ8: [UInt8], orbState: UInt32, isOpen: Bool) {
        barsQ8.withUnsafeBufferPointer { buf in
            cui3d_bridge_zeratul_ingest_voice_pcm(
                &zeratulState,
                rmsQ15,
                buf.baseAddress,
                buf.count,
                orbState,
                isOpen ? 1 : 0
            )
        }
        voiceEnergyLive = zeratulState.voice.rms_level
        withUnsafeBytes(of: zeratulState.voice.bars) { raw in
            let floats = raw.bindMemory(to: Float.self)
            for i in 0..<min(16, floats.count) {
                voiceBarsTarget[i] = floats[i]
            }
        }
        wakeRenderLoop()
    }

    func currentNowMs() -> UInt64 {
        UInt64(max(0, Int64((CACurrentMediaTime() * 1000.0).rounded())))
    }

    func syncComposerMirrors(cursorUtf16: Int? = nil) {
        if composerTextView.text != composerText {
            composerTextView.text = composerText
        }
        if let utf16Pos = cursorUtf16 {
            let safe = min(max(0, utf16Pos), (composerText as NSString).length)
            composerTextView.selectedRange = NSRange(location: safe, length: 0)
        }
        if hasLegacyVoiceFixtureEnv {
            legacyVoiceTestField.text = composerText
        }
    }

    func consumeDictationResultOnce(epoch: UInt64, text: String) {
        guard epoch > 0, epoch != lastConsumedResultEpoch else { return }
        lastConsumedResultEpoch = epoch
        insertDictatedText(text)
    }

    func toggleVoiceModePinned() {
        composerTextView.resignFirstResponder()
        if voiceModePinned {
            voiceModePinned = false
            if isVoiceDictating {
                cancelDictation(reason: "exit_voice_mode")
            }
            isFollowingTail = true
            scrollToBottomActive = true
            updateComposerFrame()
            wakeRenderLoop()
        } else {
            voiceModePinned = true
            isFollowingTail = true
            scrollToBottomActive = true
            wakeRenderLoop()
            if !isVoiceDictating {
                beginDictationSession(initialGesture: "tap")
            }
        }
    }

    nonisolated static func voiceModelCycleOrder(appleSpeechAvailable: Bool) -> [String] {
        var ids = [
            PsionicVoiceHost.recommendedParakeetModelId,
            PsionicVoiceHost.proParakeetModelId,
            "psionic-whisper-small-q5_1",
            PsionicVoiceHost.nemotronStreamingModelId,
            PsionicVoiceHost.defaultWhisperFallbackModelId
        ]
        if appleSpeechAvailable {
            ids.append(PsionicVoiceHost.appleSpeechModelId)
        }
        return ids
    }

    func switchOrPrepareVoiceModel(allowCellularOverride: Bool = false, explicitTargetId: String? = nil) {
        let cycle = Self.voiceModelCycleOrder(appleSpeechAvailable: AppleOnDeviceSpeechBootstrap.isAvailable())
        let targetId: String
        if let exp = explicitTargetId, !exp.isEmpty {
            targetId = exp
        } else if let idx = cycle.firstIndex(of: voiceActiveModelId) {
            targetId = cycle[(idx + 1) % cycle.count]
        } else {
            targetId = cycle[0]
        }
        Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                let status = try await self.voiceHost.prepareModel(
                    modelId: targetId,
                    preferredBackendOverride: nil,
                    seedLocalPath: nil,
                    baseUrlOverride: nil,
                    allowCellular: allowCellularOverride
                )
                self.voiceWaitingCellularModelId = nil
                self.applyVoiceStatusModelBadge(status)
                self.wakeRenderLoop()
            } catch {
                let status = await self.voiceHost.getStatus()
                if ((status["meteredNetwork"] as? Bool) ?? false) && !allowCellularOverride {
                    self.voiceWaitingCellularModelId = targetId
                }
                self.applyVoiceStatusModelBadge(status)
                self.wakeRenderLoop()
            }
        }
    }

    func handleVoiceSecondaryMenuAction() {
        if let blockedModel = voiceWaitingCellularModelId {
            switchOrPrepareVoiceModel(allowCellularOverride: true, explicitTargetId: blockedModel)
        } else if voiceDowngradeRecommended {
            switchOrPrepareVoiceModel(allowCellularOverride: false, explicitTargetId: PsionicVoiceHost.recommendedParakeetModelId)
        }
    }

    func triggerVoiceAutostart(callMode: Bool = false) {
        loadViewIfNeeded()
        if menuOpen { menuOpen = false }
        if modelsSheetOpen { modelsSheetOpen = false }
        if zealotGymSheetOpen { zealotGymSheetOpen = false }
        if callMode {
            startZeratulVoiceCall(trigger: "quick_url", heldMs: 700)
            return
        }
        if voiceState == "idle" && !voiceCallOpen {
            beginDictationSession(initialGesture: "tap")
        }
    }

    func armMicLongPressForVoiceCall() {
        cancelMicLongPressTimer()
        let t = DispatchSource.makeTimerSource(queue: .main)
        t.schedule(deadline: .now() + .milliseconds(650))
        t.setEventHandler { [weak self] in
            guard let self else { return }
            self.cancelMicLongPressTimer()
            guard self.activeHit == .micBtn, !self.voiceSlideCancelled, !self.voiceCallOpen else { return }
            self.activeHit = .none
            self.pressMicT = 0
            UIImpactFeedbackGenerator(style: .heavy).impactOccurred()
            self.cancelDictation(reason: "promoted_to_voice_call")
            self.startZeratulVoiceCall(trigger: "long_press_mic", heldMs: 650)
        }
        voiceCallLongPressTimer = t
        t.resume()
    }

    func cancelMicLongPressTimer() {
        voiceCallLongPressTimer?.cancel()
        voiceCallLongPressTimer = nil
    }

    func startZeratulVoiceCall(trigger: String, heldMs: Int64 = 650) {
        if trigger == "long_press_mic" && !pmc_voice_admit_long_press_call_ms(heldMs) {
            return
        }
        composerTextView.resignFirstResponder()
        menuOpen = false
        modelsSheetOpen = false
        zealotGymSheetOpen = false
        voiceCallOpen = true
        voiceCallEpoch &+= 1
        voiceCallTurnEpoch &+= 1
        voiceCallPhase = "listening"
        voiceCallAwaitingReply = false
        voiceCallMuted = false
        voiceCallSpecWords = 0
        voiceCallSpecText = ""
        voiceCallSpecPrefillTask?.cancel()
        voiceCallSpecPrefillTask = nil
        voiceCallLastVisualPngBytes = 0
        voiceCallVisualConsentKind = nil
        voiceCallApprovedOnceEpoch = 0
        voiceCallApprovedConsumed = false
        mcpConsentCoordinator.resetForCall(epoch: voiceCallEpoch)
        if voiceCallUserCaption.isEmpty {
            voiceCallUserCaption = ""
            voiceCallAssistantCaption = ""
        }
        metalView?.preferredFramesPerSecond = reducedMotion ? 30 : 120
        updateComposerFrame()
        wakeRenderLoop()
        syncVoiceCallLiveActivity(phase: "running", stepLabel: "Voice call · Listening")

        let storedHosts = KeychainHostVault.shared.loadHosts()
        let pairedUrls = storedHosts.flatMap { $0.candidateUrls.map { $0.url } }
        let cloudToken = KeychainHostVault.shared.loadCloudVault()?.accessToken
        let pairedToken = (storedHosts.first(where: { $0.hostId == activeHostId }) ?? storedHosts.first)?.sessionToken
        let resolvedAuthToken = (cloudToken?.isEmpty == false ? cloudToken : pairedToken)
        let startedCallEpoch = voiceCallEpoch
        Task { @MainActor [weak self] in
            guard let self, self.voiceCallOpen else { return }
            _ = try? await self.duplexHost.startDuplex(
                gatewayUrl: AudioDuplexHost.defaultGatewayUrl,
                pairedCandidateUrls: pairedUrls,
                authToken: resolvedAuthToken,
                echoTailMs: 180,
                noiseFloorRms: 492
            )
            #if targetEnvironment(simulator)
            if ProcessInfo.processInfo.environment["PSIONIC_SIM_VOICE_CALL_DEMO_TURN"] == "1" {
                try? await Task.sleep(nanoseconds: 1_800_000_000)
                guard self.voiceCallOpen, self.voiceCallEpoch == startedCallEpoch else { return }
                self.handleDuplexVoiceCallEvent([
                    "type": "partial_transcript",
                    "text": "Audit CoalesceGpuCompositor and FeZealotQ8"
                ])
                try? await Task.sleep(nanoseconds: 500_000_000)
                guard self.voiceCallOpen, self.voiceCallEpoch == startedCallEpoch else { return }
                self.handleDuplexVoiceCallEvent([
                    "type": "final_transcript",
                    "text": "Audit CoalesceGpuCompositor and FeZealotQ8"
                ])
                // Wait for Speaking caption turn (paired SSE or demo fallback), then exercise real #authority echo barge-in
                for _ in 0..<20 {
                    try? await Task.sleep(nanoseconds: 150_000_000)
                    guard self.voiceCallOpen, self.voiceCallEpoch == startedCallEpoch else { return }
                    if self.voiceCallPhase == "speaking" { break }
                }
                guard self.voiceCallOpen, self.voiceCallEpoch == startedCallEpoch else { return }
                if self.voiceCallPhase != "speaking" {
                    self.voiceCallPhase = "speaking"
                    self.voiceCallAssistantCaption = "CoalesceGpuCompositor and FeZealotQ8 verified clean."
                    self.duplexHost.recordSpeakerPlaybackRmsQ15(2400)
                    self.wakeRenderLoop()
                }
                // Hold Speaking long enough for XCUITest assertion & screenshot, then drive real PCM16 barge-in frames
                try? await Task.sleep(nanoseconds: 1_500_000_000)
                guard self.voiceCallOpen, self.voiceCallEpoch == startedCallEpoch, self.voiceCallPhase == "speaking" else { return }
                let nowMs = AudioDuplexHost.uptimeMs()
                self.duplexHost.recordSpeakerPlaybackRmsQ15(2400, nowUptimeMs: nowMs)
                var loudBytes = [UInt8](repeating: 0, count: 640)
                for i in 0..<320 {
                    let s: Int16 = (i % 2 == 0) ? 12000 : -12000
                    let u = UInt16(bitPattern: s)
                    loudBytes[i * 2] = UInt8(truncatingIfNeeded: u)
                    loudBytes[i * 2 + 1] = UInt8(truncatingIfNeeded: u >> 8)
                }
                loudBytes.withUnsafeBufferPointer { ptr in
                    _ = self.duplexHost.processPcm16LeFrame(ptr, sampleCount: 320, nowUptimeMs: nowMs + 20)
                    _ = self.duplexHost.processPcm16LeFrame(ptr, sampleCount: 320, nowUptimeMs: nowMs + 40)
                }
            }
            #endif
        }
    }

    func endZeratulVoiceCall() {
        cancelMicLongPressTimer()
        guard voiceCallOpen else { return }
        voiceCallOpen = false
        voiceCallAwaitingReply = false
        voiceCallTurnEpoch &+= 1
        voiceCallMuted = false
        voiceCallSpecWords = 0
        voiceCallSpecText = ""
        voiceCallSpecPrefillTask?.cancel()
        voiceCallSpecPrefillTask = nil
        voiceCallVisualConsentKind = nil
        voiceCallApprovedOnceEpoch = 0
        voiceCallApprovedConsumed = false
        mcpConsentCoordinator.decline()
        voiceEnergyLive = 0
        voiceBarsTarget = Array(repeating: 0, count: 16)
        duplexHost.stopDuplex()
        syncVoiceCallLiveActivity(phase: "dismiss", stepLabel: nil)
        updateComposerFrame()
        wakeRenderLoop()
    }

    func toggleZeratulVoiceCallMute() {
        guard voiceCallOpen else { return }
        voiceCallMuted.toggle()
        if voiceCallMuted {
            voiceEnergyLive = 0
        }
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        wakeRenderLoop()
    }

    func requestZeratulVisualConsent(kind: String = "screen") {
        guard voiceCallOpen else { return }
        voiceCallVisualConsentKind = kind
        voiceCallApprovedOnceEpoch = 0
        voiceCallApprovedConsumed = false
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        wakeRenderLoop()
    }

    func captureCurrentScreenSnapshotPng() -> Data {
        loadViewIfNeeded()
        let rawBounds = view.bounds
        let captureRect = (rawBounds.width >= 16 && rawBounds.height >= 16)
            ? rawBounds
            : CGRect(x: 0, y: 0, width: 390, height: 844)
        let format = UIGraphicsImageRendererFormat.default()
        format.scale = 1.0
        format.opaque = true
        let renderer = UIGraphicsImageRenderer(bounds: captureRect, format: format)
        return renderer.pngData { ctx in
            UIColor.black.setFill()
            ctx.fill(captureRect)
            if view.window != nil {
                _ = view.drawHierarchy(in: captureRect, afterScreenUpdates: false)
            } else {
                view.layer.render(in: ctx.cgContext)
            }
        }
    }

    func respondZeratulVisualConsent(shareOnce: Bool) {
        let pendingKind = voiceCallVisualConsentKind
        voiceCallVisualConsentKind = nil
        if shareOnce, let kind = pendingKind, voiceCallOpen {
            let pngData = captureCurrentScreenSnapshotPng()
            if !pngData.isEmpty,
               mcpConsentCoordinator.approveShareOnce(kind: kind, callEpoch: voiceCallEpoch, pngData: pngData),
               duplexHost.sendVisualFrameOnce(kind: kind, pngData: pngData, callEpoch: voiceCallEpoch)
            {
                voiceCallApprovedOnceEpoch = voiceCallEpoch
                voiceCallApprovedConsumed = true
                voiceCallLastVisualPngBytes = pngData.count
                voiceCallUserCaption = kind == "camera" ? "Shared camera frame once" : "Shared screen once"
            } else {
                voiceCallApprovedOnceEpoch = 0
                voiceCallApprovedConsumed = false
                voiceCallLastVisualPngBytes = 0
                mcpConsentCoordinator.decline()
                voiceCallUserCaption = "Capture unavailable"
            }
        } else {
            voiceCallApprovedOnceEpoch = 0
            voiceCallApprovedConsumed = false
            voiceCallLastVisualPngBytes = 0
            mcpConsentCoordinator.decline()
        }
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        wakeRenderLoop()
    }

    private func startOrCancelSpeculativePrefill(action: Int32, text: String, turnEpoch: Int64) {
        if action == 1 {
            voiceCallSpecPrefillTask?.cancel()
            guard let hostId = activeHostId, let sessionId = activeSessionId else { return }
            let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else { return }
            voiceCallSpecPrefillTask = Task { @MainActor [weak self] in
                guard let self else { return }
                let safe = await self.scrubPromptViaZealot(trimmed)
                guard !Task.isCancelled, self.voiceCallOpen, self.voiceCallTurnEpoch == turnEpoch else { return }
                let bodyObj: [String: Any] = [
                    "prompt": safe,
                    "speculative": true,
                    "allowSideEffectTools": false,
                    "turnEpoch": turnEpoch
                ]
                guard let bodyData = try? JSONSerialization.data(withJSONObject: bodyObj),
                      let bodyStr = String(data: bodyData, encoding: .utf8)
                else { return }
                _ = try? await self.serverLink.performAuthenticatedRequest(
                    hostId: hostId,
                    method: "POST",
                    path: "/api/session/\(sessionId)/prefill",
                    query: nil,
                    body: bodyStr,
                    timeoutMs: 4000
                )
            }
        } else if action == 3 {
            voiceCallSpecPrefillTask?.cancel()
            voiceCallSpecPrefillTask = nil
            if let hostId = activeHostId, let sessionId = activeSessionId {
                Task { @MainActor [weak self] in
                    _ = try? await self?.serverLink.performAuthenticatedRequest(
                        hostId: hostId,
                        method: "POST",
                        path: "/api/session/\(sessionId)/prefill/cancel",
                        query: nil,
                        body: "{}",
                        timeoutMs: 2500
                    )
                }
            }
        }
    }

    func handleDuplexVoiceCallEvent(_ ev: [String: Any]) {
        guard voiceCallOpen else { return }
        let type = (ev["type"] as? String) ?? (ev["kind"] as? String) ?? ""
        if type == "vad" {
            if !voiceCallMuted, let rms = (ev["micRms"] as? NSNumber)?.intValue {
                voiceEnergyLive = min(max(Float(rms) / 8192.0, 0), 1)
                wakeRenderLoop()
            }
        } else if type == "barge_in" {
            if pmc_voice_barge_cutoff_admit(120, 2, true) {
                voiceCallBargeCount += 1
                voiceCallTurnEpoch &+= 1
                voiceCallAwaitingReply = false
                voiceCallSpecWords = 0
                voiceCallSpecText = ""
                startOrCancelSpeculativePrefill(action: 3, text: "", turnEpoch: voiceCallTurnEpoch)
                voiceCallPhase = "listening"
                voiceCallAssistantCaption = ""
                Task { @MainActor in await self.abortActiveTurn() }
                syncVoiceCallLiveActivity(phase: "running", stepLabel: "Voice call · Listening")
                wakeRenderLoop()
            }
        } else if type == "partial_transcript", let txt = ev["text"] as? String {
            voiceCallUserCaption = txt
            let words = txt.split(whereSeparator: { $0.isWhitespace }).count
            var allowTools = false
            var wasted: Int32 = 0
            let act = pmc_voice_speculative_prefill_decide(360, Int32(words), true, false, Int32(voiceCallSpecWords), false, &allowTools, &wasted)
            if act == 1 {
                voiceCallSpecWords = words
                voiceCallSpecText = txt
                startOrCancelSpeculativePrefill(action: 1, text: txt, turnEpoch: voiceCallTurnEpoch)
            } else if act == 3 {
                voiceCallSpecWords = 0
                voiceCallSpecText = ""
                voiceCallTurnEpoch &+= 1
                startOrCancelSpeculativePrefill(action: 3, text: "", turnEpoch: voiceCallTurnEpoch)
            }
            wakeRenderLoop()
        } else if type == "final_transcript", let txt = ev["text"] as? String {
            let trimmed = txt.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else { return }
            voiceCallUserCaption = trimmed
            let words = trimmed.split(whereSeparator: { $0.isWhitespace }).count
            var allowTools = false
            var wasted: Int32 = 0
            let act = pmc_voice_speculative_prefill_decide(480, Int32(words), true, true, Int32(voiceCallSpecWords), true, &allowTools, &wasted)
            voiceCallSpecPrefillTask?.cancel()
            voiceCallSpecPrefillTask = nil
            voiceCallSpecWords = 0
            voiceCallSpecText = ""
            if act == 4 || act == 5 {
                voiceCallPhase = "thinking"
                voiceCallAwaitingReply = true
                Task { @MainActor in await self.sendPromptToActiveSession(trimmed) }
            }
            wakeRenderLoop()
        }
    }

    private func syncVoiceCallLiveActivity(phase: String, stepLabel: String?) {
        let nowMs = Int64((ProcessInfo.processInfo.systemUptime * 1000.0).rounded())
        let phaseChanged = phase != voiceCallLastLiveActivityPhase
        guard pmc_voice_live_activity_should_emit(voiceCallLastLiveActivityMs, nowMs, phaseChanged) else {
            return
        }
        voiceCallLastLiveActivityMs = nowMs
        voiceCallLastLiveActivityPhase = phase
        let sid = activeSessionId ?? "zeratul-voice-call"
        let hid = activeHostId
        Task { @MainActor in
            _ = await self.liveActivityCoordinator.update(
                sessionID: sid,
                hostId: hid,
                title: "Zeratul Voice Call",
                phase: phase,
                stepLabel: stepLabel,
                stepNumber: 1,
                totalSteps: 1,
                deepLinkUrl: "psionic://voice?mode=call"
            )
        }
    }

    func beginDictationPress() {
        armMicLongPressForVoiceCall()
        beginDictationSession(initialGesture: "hold")
    }

    func collectActiveWorkspaceVocab() -> (repoTerms: [String], workspacePaths: [String]) {
        var terms: [String] = []
        var paths: [String] = []
        var seenTerms = Set<String>()
        var seenPaths = Set<String>()

        func addTerm(_ raw: String) {
            let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty, terms.count < 64 else { return }
            let termKey = (trimmed.components(separatedBy: "\t").first ?? trimmed).lowercased()
            guard !termKey.isEmpty, !seenTerms.contains(termKey) else { return }
            seenTerms.insert(termKey)
            terms.append(trimmed)
        }

        func addPath(_ raw: String) {
            let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty, !seenPaths.contains(trimmed), paths.count < 128 else { return }
            seenPaths.insert(trimmed)
            paths.append(trimmed)
        }

        // 1. Harvest touched/diffed filenames and code identifiers from active Zeratul session
        for node in nodes.suffix(32).reversed() {
            if !node.diffFilePath.isEmpty {
                addPath(node.diffFilePath)
                let base = (node.diffFilePath as NSString).lastPathComponent
                addTerm(base)
            }
            for token in node.text.split(whereSeparator: { !$0.isLetter && !$0.isNumber && $0 != "_" && $0 != "." }) {
                let s = String(token)
                guard s.count >= 4 && s.count <= 48 else { continue }
                let hasCamel = s.contains(where: { $0.isUppercase }) && s.contains(where: { $0.isLowercase })
                if hasCamel || s.contains("_") || s.hasSuffix(".coax") || s.hasSuffix(".ts") || s.hasSuffix(".swift") || s.hasSuffix(".kt") {
                    addTerm(s)
                }
            }
        }

        // 2. Core Psionic/Zeratul workspace vocabulary with sounds-like hints for 4-nat TDT rescoring (`vocab.coax` pkv_term_ok: no digits)
        let coreTerms: [String] = [
            "Coax\tcokes|cox|coaks|coke",
            "Psionic\tsionic|cyonic|sigh onic|sonic",
            "Fenwick\tfen wick|fenwick|fen wick tree",
            "Coalesce\tco less|coal s|coalesce",
            "CoalesceGpuCompositor\tcoalesce gpu compositor|co less gpu compositor",
            "zeratul_scene.coax\tzeratul scene coax|zeratul scene cokes",
            "Zeratul\tzera tool|zeratul"
        ]
        for entry in coreTerms {
            addTerm(entry)
        }
        return (terms, paths)
    }

    func beginDictationSession(initialGesture: String) {
        composerTextView.resignFirstResponder()
        wakeRenderLoop()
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
        let vocabSnap = collectActiveWorkspaceVocab()
        Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                let started = try await self.voiceHost.dictationStart(
                    requestedEpoch: nil,
                    gesture: initialGesture,
                    language: "en",
                    voiceStyle: style,
                    audioCues: false,
                    repoTerms: vocabSnap.repoTerms,
                    workspacePaths: vocabSnap.workspacePaths,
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

    func finishDictation(heldMs: Int64?, expectedGen: UInt64? = nil) async {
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

    func cancelDictation(reason: String) {
        voiceStartGen &+= 1
        let ep = voiceEpoch
        voicePressDownAt = nil
        voicePendingReleaseHeldMs = nil
        voiceState = "idle"
        voiceEpoch = 0
        voiceEnergyLive = 0
        voicePartialPreview = ""
        voiceBarsTarget = Array(repeating: 0, count: 16)
        updateComposerFrame()
        if ep > 0 {
            Task {
                _ = await voiceHost.dictationCancel(epoch: ep, reason: reason)
            }
        }
    }

    func applyDictationAtSelection(_ rawText: String, nowMs: UInt64? = nil) {
        let clean = rawText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else { return }
        let ts = nowMs ?? currentNowMs()
        let prev = composerText
        let nsPrev = prev as NSString
        let sel = composerTextView.selectedRange
        let safeLoc = min(max(0, sel.location), nsPrev.length)
        let safeEnd = min(max(safeLoc, safeLoc + max(0, sel.length)), nsPrev.length)
        let prefixStr = nsPrev.substring(to: safeLoc)
        let rangeStr = nsPrev.substring(with: NSRange(location: safeLoc, length: safeEnd - safeLoc))
        let startByte = prefixStr.utf8.count
        let endByte = startByte + rangeStr.utf8.count

        let curBytes = Array(prev.utf8)
        let copyLen = min(curBytes.count, dictationDraftBytes.count)
        for i in 0..<copyLen { dictationDraftBytes[i] = curBytes[i] }

        let nextLen = clean.withCString { cStr -> Int64 in
            let insLen = clean.utf8.count
            return cui3d_bridge_zeratul_apply_dictation_range(
                &dictationDraftBytes,
                dictationDraftBytes.count,
                Int64(copyLen),
                Int64(startByte),
                Int64(endByte),
                cStr,
                insLen,
                ts,
                &dictationUndoState,
                &dictationBackupBytes,
                dictationBackupBytes.count
            )
        }
        guard nextLen >= 0 else { return }
        let finalByteLen = Int(max(0, min(Int64(dictationDraftBytes.count), nextLen)))
        let updated = String(decoding: dictationDraftBytes.prefix(finalByteLen), as: UTF8.self)
        let cursorByte = Int(min(UInt32(finalByteLen), dictationUndoState.cursor_after))
        let cursorPrefix = String(decoding: dictationDraftBytes.prefix(cursorByte), as: UTF8.self)
        composerText = updated
        syncComposerMirrors(cursorUtf16: (cursorPrefix as NSString).length)
        undoSnapshot = (previousText: prev, expiresAt: CACurrentMediaTime() + 8.0)
        updateComposerFrame()
        wakeRenderLoop()
    }

    @discardableResult
    func undoLastDictation(nowMs: UInt64? = nil) -> Bool {
        let ts = nowMs ?? currentNowMs()
        guard dictationUndoState.active != 0, ts <= dictationUndoState.expires_ms else {
            undoSnapshot = nil
            dictationUndoState.active = 0
            return false
        }
        let curBytes = Array(composerText.utf8)
        let copyLen = min(curBytes.count, dictationDraftBytes.count)
        for i in 0..<copyLen { dictationDraftBytes[i] = curBytes[i] }
        let restoredLen = cui3d_bridge_zeratul_undo_dictation(
            &dictationDraftBytes,
            dictationDraftBytes.count,
            Int64(copyLen),
            ts,
            &dictationUndoState,
            &dictationBackupBytes,
            dictationBackupBytes.count
        )
        let finalByteLen = Int(max(0, min(Int64(dictationDraftBytes.count), restoredLen)))
        let restored = String(decoding: dictationDraftBytes.prefix(finalByteLen), as: UTF8.self)
        composerText = restored
        syncComposerMirrors(cursorUtf16: (restored as NSString).length)
        undoSnapshot = nil
        updateComposerFrame()
        wakeRenderLoop()
        return true
    }

    private static func formatVoiceRewriteIfMatched(_ utterance: String) -> String {
        let utf8 = Array(utterance.utf8)
        var ts: Int64 = 0
        var te: Int64 = 0
        var insS: Int64 = 0
        var insE: Int64 = 0
        let matched = utterance.withCString { cStr in
            pmc_voice_split_rewrite_this(cStr, &ts, &te, &insS, &insE)
        }
        guard matched else { return utterance }
        let count = utf8.count
        let s0 = max(0, min(count, Int(ts)))
        let e0 = max(s0, min(count, Int(te)))
        let s1 = max(e0, min(count, Int(insS)))
        let e1 = max(s1, min(count, Int(insE)))
        let body = String(decoding: utf8[s0..<e0], as: UTF8.self)
        let instr = String(decoding: utf8[s1..<e1], as: UTF8.self)
        guard !body.isEmpty, !instr.isEmpty else { return utterance }
        return "Rewrite the following text (\(instr)):\n\n\(body)"
    }

    func insertDictatedText(_ rawText: String) {
        let rawTrimmed = rawText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !rawTrimmed.isEmpty else { return }
        let clean = Self.formatVoiceRewriteIfMatched(rawTrimmed)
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
            syncComposerMirrors(cursorUtf16: 0)
            undoSnapshot = nil
            dictationUndoState.active = 0
            updateComposerFrame()
            wakeRenderLoop()
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            Task { @MainActor in
                await self.sendPromptToActiveSession(combined)
            }
        } else {
            applyDictationAtSelection(clean)
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
        }
    }

    func cycleVoiceStyle() {
        switch voiceStyle {
        case "code": voiceStyle = "prose"
        case "prose": voiceStyle = "verbatim"
        default: voiceStyle = "code"
        }
        UserDefaults.standard.set(voiceStyle, forKey: Self.voiceStyleDefaultsKey)
    }

    func toggleVoiceSendOnRelease() {
        voiceSendOnRelease.toggle()
        UserDefaults.standard.set(voiceSendOnRelease, forKey: Self.voiceSendDefaultsKey)
    }

    // MARK: - UIResponder Touch Forwarding (`PureGpuZeratulInteractionSupport.swift`)

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        handleTouchesBegan(touches)
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
        handleTouchesMoved(touches)
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        handleTouchesEnded(touches)
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
        handleTouchesCancelled(touches)
    }

    // MARK: - Unit-Test & E2E Inspection Surface (#15080 & Thinking Trace)

    var transcriptNodeCount: Int { nodes.count }
    var pendingApprovalCount: Int { approvals.count }
    var isFollowingTailState: Bool { isFollowingTail }
    var currentScrollYPt: Float { scrollY }
    var maxScrollYPt: Float { maxScrollY }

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
            case .diff: k = "diff"
            case .system: k = "system"
            case .error: k = "error"
            }
            return (kind: k, text: n.text, expanded: n.expanded, streaming: n.streaming)
        }
    }

    func transcriptBurstCount(at index: Int) -> Int {
        guard index >= 0 && index < nodes.count else { return 0 }
        return nodes[index].burstCount
    }

    func transcriptExpanded(at index: Int) -> Bool {
        guard index >= 0 && index < nodes.count else { return false }
        return nodes[index].expanded
    }

    func toggleTranscriptNodeExpanded(at index: Int) {
        guard index >= 0 && index < nodes.count else { return }
        nodes[index].expanded.toggle()
        nodes[index].expandAnim = nodes[index].expanded ? 1.0 : 0.0
        nodes[index].expandVel = 0.0
        nodes[index].layoutExpanded = !nodes[index].expanded
        wakeRenderLoop()
    }

    func toggleTranscriptNodeInfoExpanded(at index: Int, immediate: Bool = false) {
        guard index >= 0 && index < nodes.count, nodes[index].kind == .assistant else { return }
        nodes[index].infoExpanded.toggle()
        if immediate {
            nodes[index].infoExpandAnim = nodes[index].infoExpanded ? 1.0 : 0.0
            nodes[index].infoExpandVel = 0.0
        }
        wakeRenderLoop()
    }

    @discardableResult
    func acceptComposerSuggestionIfPresent() -> Bool {
        let trimmed = composerText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.isEmpty, !composerSuggestion.isEmpty else { return false }
        let accepted = composerSuggestion
        clearComposerSuggestion()
        composerText = accepted
        let endLoc = (accepted as NSString).length
        syncComposerMirrors(cursorUtf16: endLoc)
        updateComposerFrame()
        wakeRenderLoop()
        return true
    }

    func clearComposerSuggestion() {
        suggestionTask?.cancel()
        suggestionTask = nil
        composerSuggestion = ""
    }

    func populateSyntheticTurnsForBenchmark(count: Int) {
        nodes.removeAll(keepingCapacity: true)
        resetFenwickIndex()
        let safeCount = min(max(0, count), Self.fenwickCapacity - 64)
        let now = CACurrentMediaTime() - 30
        for i in 0..<safeCount {
            let isUser = (i % 2 == 0)
            nodes.append(TranscriptNode(
                id: "bench_\(i)",
                kind: isUser ? .user : .assistant,
                text: isUser ? "Inspect Fenwick turn #\(i)" : "Verified O(log N) prefix sum at turn #\(i) with `fenwick.coax`.",
                firstSeenAt: now
            ))
        }
        isFollowingTail = true
        scrollToBottomActive = true
        wakeRenderLoop()
    }

    func fenwickTotalHeightPt(viewportWidthPt: Float = 390) -> Float {
        let fullW = max(viewportWidthPt - 28, 220)
        return syncFenwickHeights(fullW: fullW, gap: 10).totalHeightPt
    }

    func fenwickFirstVisibleTurnIndex(scrollTopPt: Float, viewportWidthPt: Float = 390) -> Int {
        let fullW = max(viewportWidthPt - 28, 220)
        let (_, nodeCap, _, _) = syncFenwickHeights(fullW: fullW, gap: 10)
        guard nodeCap > 0 else { return 0 }
        let idx1 = cui3d_bridge_zeratul_fenwick_first_visible(
            &fenwickTree,
            fenwickTree.count,
            Int64(nodeCap),
            max(0, Int64(scrollTopPt))
        )
        return max(0, Int(idx1) - 1)
    }

    func simulateUserScrollUp(toScrollY nextY: Float, viewportHeightPt: Float = 844) {
        let total = fenwickTotalHeightPt()
        let visH = max(120, viewportHeightPt - 160)
        maxScrollY = max(0, total + 20 - visH)
        scrollY = max(0, min(maxScrollY, nextY))
        scrollToBottomActive = false
        let atBottom = (maxScrollY - scrollY) <= 48
        isFollowingTail = cui3d_bridge_zeratul_scroll_follow_next(isFollowingTail, atBottom, CUI3D_SCROLL_EVT_USER_SCROLL_UP)
        wakeRenderLoop()
    }

    func tapScrollToLatest() {
        isFollowingTail = cui3d_bridge_zeratul_scroll_follow_next(isFollowingTail, false, CUI3D_SCROLL_EVT_USER_SCROLL_TO_BOTTOM)
        scrollY = maxScrollY
        scrollVel = 0
        scrollToBottomActive = true
        wakeRenderLoop()
    }

    func enqueueApprovalForTest(approvalId: String, toolName: String, summary: String, riskBps: UInt32 = 1200) {
        approvals.append(makePendingApproval(approvalId: approvalId, toolName: toolName, summary: summary, riskBps: riskBps))
        sessionStatus = "waiting_approval"
        activeActivity = "Needs approval"
        wakeRenderLoop()
    }

    func setComposerDraftAndSelection(_ text: String, selectedRange: NSRange) {
        composerText = text
        composerTextView.text = text
        composerTextView.selectedRange = selectedRange
        if hasLegacyVoiceFixtureEnv {
            legacyVoiceTestField.text = text
        }
        updateComposerFrame()
        wakeRenderLoop()
    }

    func hasActiveDictationUndo(nowMs: UInt64? = nil) -> Bool {
        let ts = nowMs ?? currentNowMs()
        return dictationUndoState.active != 0 && ts <= dictationUndoState.expires_ms
    }
}
