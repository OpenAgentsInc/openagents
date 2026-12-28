import AppKit
import CoreGraphics
import Foundation
import Metal
import QuartzCore

// MARK: - Pure-GPU Desktop Engine (Metal 3-Pass + CoreText Atlas + #authority Coax C11)

@MainActor
final class PureGpuDesktopEngine {
    enum DesktopTheme: UInt32, CaseIterable {
        case psionic = 2
        case darklit = 0
        case arcade = 1

        var label: String {
            switch self {
            case .psionic: return "Psionic"
            case .darklit: return "Darklit"
            case .arcade: return "Arcade"
            }
        }
    }

    enum PermissionMode: String, CaseIterable {
        case bypassPermissions = "bypassPermissions"
        case autoEdit = "autoEdit"
        case plan = "plan"
        case ask = "ask"

        var uiLabel: String {
            switch self {
            case .bypassPermissions: return "Allow all"
            case .autoEdit: return "Auto-edit"
            case .plan: return "Plan"
            case .ask: return "Ask"
            }
        }

        func next() -> PermissionMode {
            let all = Self.allCases
            guard let idx = all.firstIndex(of: self) else { return .bypassPermissions }
            return all[(idx + 1) % all.count]
        }
    }

    enum HitTarget: Equatable, Hashable {
        case none
        case themePsionic
        case themeDarklit
        case themeArcade
        case permissionChip
        case sidebarToggle
        case newSessionButton
        case stopTurnButton
        case refreshStackButton
        case replayButton
        case pauseButton
        case demoPromptButton
        case diffToggle
        case copyCodeButton
        case allowButton
        case denyButton
        case resetApprovalButton
        case voiceRibbonCard
        case latestPill
        case sendButton
        case composerInput
        case starterPrompt(Int)
        case sessionRow(Int)
        case zeratulToggle(Int)
        case zeratulCopy(Int)
        case zeratulInfo(Int)
        case liveApprove(Int)
        case liveDeny(Int)
        case lockUseCloud
        case lockWaitLocal
        case lockTakeOver
        case jarvisFloorSlot(Int)
        case jarvisConfirmAccept
        case jarvisConfirmCancel
        case jarvisUndo
        case onboardingStep
        case onboardingAutoToggle
        case onboardingReplay
        case onboardingModeToggle
        case onboardingEnterWorkbench
        case minimalChatReplay
        case minimalChatCopyCode(Int)
        case fenixRepoBadge
        case fenixDiffButton
        case fenixResetButton
        case fenixDemoChip(Int)
        case zeronComposerAdd
        case zeronComposerVoice
        case zeronComposerModel
        case zeronComposerPermission
        case zeronComposerContext
        case zeronJumpLatest
        case zeronPopoverAction(Int)
        case zeronSlashCommandRow(Int)
        case pluginsOpenButton
        case pluginsModalClose
        case pluginsDisableAll
        case pluginsResetDefaults
        case pluginsFilterTab(Int)
        case pluginToggleRow(String)
        case zeronCodeWrap(Int)
        case zeronActivityGroup(String)
        case tbenchChip
        case tbenchTab(Int)
        case tbenchTaskRow(Int)
        case tbenchPrewarmButton
        case tbenchClosePicker
        case tbenchQuickVerify
        case tbenchQuickStop
        case tbenchTaskBriefToggle
        case minimalSidebarToggle
        case minimalSidebarResizeSash
        case minimalSidebarNav(Int)
        case minimalSidebarTriage(Int)
        case minimalSidebarRepoToggle(String)
        case minimalSidebarMockRow(String)
        case minimalSidebarThemeCycle
        case zeronCmdScopeTab(Int)
        case zeronCmdPaletteRow(Int)
        case zeronSidebarTab(Int)
        case zeronFileTreeRow(Int)
        case zeronDiffToggleButton
        case zeronDiffModeToggle
        case zeronDiffClose
        case zeronSplitToggleButton
        case zeronSplitSash(Int)
        case zeronSplitPaneFocus(Int)
        case ergoRailButton(Int)
        case ergoHistoryBack
        case ergoHistoryForward
        case ergoModeSwitch(Int)
        case ergoRowOverflowBtn(String)
        case ergoRowOverflowAct(Int, String)
        case ergoSettingsItem(Int)
        case ergoSettingsClose

        var a11yId: String {
            switch self {
            case .none: return "none"
            case .themePsionic: return "themePsionic"
            case .themeDarklit: return "themeDarklit"
            case .themeArcade: return "themeArcade"
            case .permissionChip: return "permissionChip"
            case .sidebarToggle: return "sidebarToggle"
            case .newSessionButton: return "newSessionButton"
            case .stopTurnButton: return "stopTurnButton"
            case .refreshStackButton: return "refreshStackButton"
            case .replayButton: return "replayButton"
            case .pauseButton: return "pauseButton"
            case .demoPromptButton: return "demoPromptButton"
            case .diffToggle: return "diffToggle"
            case .copyCodeButton: return "copyCodeButton"
            case .allowButton: return "allowButton"
            case .denyButton: return "denyButton"
            case .resetApprovalButton: return "resetApprovalButton"
            case .voiceRibbonCard: return "voiceRibbonCard"
            case .latestPill: return "latestPill"
            case .sendButton: return "sendButton"
            case .composerInput: return "composerInput"
            case .starterPrompt(let i): return "starterPrompt_\(i)"
            case .sessionRow(let i): return "sessionRow_\(i)"
            case .zeratulToggle(let i): return "zeratulToggle_\(i)"
            case .zeratulCopy(let i): return "zeratulCopy_\(i)"
            case .zeratulInfo(let i): return "zeratulInfo_\(i)"
            case .liveApprove(let i): return "liveApprove_\(i)"
            case .liveDeny(let i): return "liveDeny_\(i)"
            case .lockUseCloud: return "lockUseCloud"
            case .lockWaitLocal: return "lockWaitLocal"
            case .lockTakeOver: return "lockTakeOver"
            case .jarvisFloorSlot(let i): return "jarvisFloorSlot_\(i)"
            case .jarvisConfirmAccept: return "jarvisConfirmAccept"
            case .jarvisConfirmCancel: return "jarvisConfirmCancel"
            case .jarvisUndo: return "jarvisUndo"
            case .onboardingStep: return "onboardingStep"
            case .onboardingAutoToggle: return "onboardingAutoToggle"
            case .onboardingReplay: return "onboardingReplay"
            case .onboardingModeToggle: return "onboardingModeToggle"
            case .onboardingEnterWorkbench: return "onboardingEnterWorkbench"
            case .minimalChatReplay: return "minimalChatReplay"
            case .minimalChatCopyCode(let i): return "minimalChatCopyCode_\(i)"
            case .fenixRepoBadge: return "fenixRepoBadge"
            case .fenixDiffButton: return "fenixDiffButton"
            case .fenixResetButton: return "fenixResetButton"
            case .fenixDemoChip(let i): return "fenixDemoChip_\(i)"
            case .zeronComposerAdd: return "zeronComposerAdd"
            case .zeronComposerVoice: return "zeronComposerVoice"
            case .zeronComposerModel: return "zeronComposerModel"
            case .zeronComposerPermission: return "zeronComposerPermission"
            case .zeronComposerContext: return "zeronComposerContext"
            case .zeronJumpLatest: return "zeronJumpLatest"
            case .zeronPopoverAction(let i): return "zeronPopoverAction_\(i)"
            case .zeronSlashCommandRow(let i): return "zeronSlashCommandRow_\(i)"
            case .pluginsOpenButton: return "pluginsOpenButton"
            case .pluginsModalClose: return "pluginsModalClose"
            case .pluginsDisableAll: return "pluginsDisableAll"
            case .pluginsResetDefaults: return "pluginsResetDefaults"
            case .pluginsFilterTab(let i): return "pluginsFilterTab_\(i)"
            case .pluginToggleRow(let id): return "pluginToggleRow_\(id)"
            case .zeronCodeWrap(let i): return "zeronCodeWrap_\(i)"
            case .zeronActivityGroup(let k): return "zeronActivityGroup_\(k)"
            case .tbenchChip: return "tbenchChip"
            case .tbenchTab(let i): return "tbenchTab_\(i)"
            case .tbenchTaskRow(let i): return "tbenchTaskRow_\(i)"
            case .tbenchPrewarmButton: return "tbenchPrewarmButton"
            case .tbenchClosePicker: return "tbenchClosePicker"
            case .tbenchQuickVerify: return "tbenchQuickVerify"
            case .tbenchQuickStop: return "tbenchQuickStop"
            case .tbenchTaskBriefToggle: return "tbenchTaskBriefToggle"
            case .minimalSidebarToggle: return "minimalSidebarToggle"
            case .minimalSidebarResizeSash: return "minimalSidebarResizeSash"
            case .minimalSidebarNav(let i): return "minimalSidebarNav_\(i)"
            case .minimalSidebarTriage(let i): return "minimalSidebarTriage_\(i)"
            case .minimalSidebarRepoToggle(let r): return "minimalSidebarRepoToggle_\(r)"
            case .minimalSidebarMockRow(let id): return "minimalSidebarMockRow_\(id)"
            case .minimalSidebarThemeCycle: return "minimalSidebarThemeCycle"
            case .zeronCmdScopeTab(let i): return "zeronCmdScopeTab_\(i)"
            case .zeronCmdPaletteRow(let i): return "zeronCmdPaletteRow_\(i)"
            case .zeronSidebarTab(let i): return "zeronSidebarTab_\(i)"
            case .zeronFileTreeRow(let i): return "zeronFileTreeRow_\(i)"
            case .zeronDiffToggleButton: return "zeronDiffToggleButton"
            case .zeronDiffModeToggle: return "zeronDiffModeToggle"
            case .zeronDiffClose: return "zeronDiffClose"
            case .zeronSplitToggleButton: return "zeronSplitToggleButton"
            case .zeronSplitSash(let i): return "zeronSplitSash_\(i)"
            case .zeronSplitPaneFocus(let i): return "zeronSplitPaneFocus_\(i)"
            case .ergoRailButton(let i): return "ergoRailButton_\(i)"
            case .ergoHistoryBack: return "ergoHistoryBack"
            case .ergoHistoryForward: return "ergoHistoryForward"
            case .ergoModeSwitch(let i): return "ergoModeSwitch_\(i)"
            case .ergoRowOverflowBtn(let id): return "ergoRowOverflowBtn_\(id)"
            case .ergoRowOverflowAct(let i, let id): return "ergoRowOverflowAct_\(i)_\(id)"
            case .ergoSettingsItem(let i): return "ergoSettingsItem_\(i)"
            case .ergoSettingsClose: return "ergoSettingsClose"
            }
        }
    }

    struct A11yMirrorItem {
        let id: String
        let role: NSAccessibility.Role
        let label: String
        let framePt: CGRect
    }

    struct Uniforms {
        var viewportPt: SIMD2<Float>
        var time: Float
        var reducedMotion: Float
        var accentR: Float
        var accentG: Float
        var accentB: Float
        var voiceEnergy: Float
        var groundR: Float
        var groundG: Float
        var groundB: Float
        var themeCode: Float
        var voiceBars0: SIMD4<Float>
        var voiceBars1: SIMD4<Float>
        var voiceBars2: SIMD4<Float>
        var voiceBars3: SIMD4<Float>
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

    struct StyledToken {
        let text: String
        let style: Cui3dGlyphAtlas.Style
        let colorKind: TokenColorKind
        let isPill: Bool
        let isNewline: Bool
    }

    enum TokenColorKind {
        case ink
        case muted
        case accent
        case ice
        case ok
        case warn
    }

    struct PlacedGlyph {
        let scalar: Unicode.Scalar
        let style: Cui3dGlyphAtlas.Style
        let colorKind: TokenColorKind
        let x: Float
        let y: Float
        let tokenIndex: Int
    }

    struct ChatStreamCard {
        let isUser: Bool
        let label: String
        let tokens: [StyledToken]
        var revealedTokens: Int
        var tokenTimes: [Double]
        var isStreaming: Bool
        var layoutWidth: Float = 0
        var placed: [PlacedGlyph] = []
        var pillRects: [(rect: SIMD4<Float>, tokenIndex: Int)] = []
        var contentHeight: Float = 88
        var streamStart: Double
    }

    struct TelemetrySnapshot: Codable {
        let appName: String
        let bundleIdentifier: String
        let coaxSchemaId: String
        let theme: String
        let permissionMode: String
        let permissionLabel: String
        let viewportWidthPt: Int
        let viewportHeightPt: Int
        let dpr: Double
        let renderPasses: Int
        let slabCount: Int
        let glyphCount: Int
        let atlasCachedGlyphs: Int
        let atlasFillPercent: Int
        let loadedPsionicSans: Bool
        let loadedPsionicMono: Bool
        let approvalState: Int64
        let diffExpanded: Bool
        let voiceSpectrumLive: Bool
        let cardCount: Int
        let fenwickTotalHeightPt: Int64
        let a11yNodeCount: Int
    }

    let device: MTLDevice
    let commandQueue: MTLCommandQueue
    let atlas: Cui3dGlyphAtlas
    private let shaderLibrary: MTLLibrary
    private let bgPipeline: MTLRenderPipelineState
    private var onboardingBgPipeline: MTLRenderPipelineState?
    private(set) var onboardingBgTexture: MTLTexture?
    private var onboardingResourcesLoaded: Bool = false
    private var hasSeededWorkbenchStream: Bool = false
    private var deferredLiveHydrationTask: Task<Void, Never>? = nil
    private let slabPipeline: MTLRenderPipelineState
    private let glyphPipeline: MTLRenderPipelineState
    private let slabBuffer: MTLBuffer
    private let glyphBuffer: MTLBuffer
    private let maxSlabs = 2048
    private let maxGlyphs = 32768

    // Screen & feature-flag router state
    var launchConfig = DesktopLaunchConfig()
    var activeScreen: DesktopScreen = .workbench
    let onboarding = PureGpuOnboardingState()
    let minimalChat = PureGpuMinimalChatState()
    let minimalChatSidebar = PureGpuZeronSidebarState()
    let sidebarErgo = PureGpuSidebarErgonomicsState()
    let zeronSuite = PureGpuZeronSuiteState()
    var windowIsActive: Bool = true
    var lastStaticPauseEligible: Bool = false
    var lastDirtyFlags: UInt32 = CUI3D_DIRTY_NEEDS_REDRAW
    /// Invoked whenever async background hydration, daemon SSE, or stack updates dirty the GPU scene.
    var onNeedsRedraw: (() -> Void)? = nil
    let tbenchWorkbench = TBenchWorkbenchPickerState()
    let pluginRegistry = PureGpuPluginRegistryState()
    let slashMenu = PureGpuSlashMenuState()
    var bootPhaseTimings = DesktopBootPhaseTimings()
    let loadedPrecompiledMetallib: Bool
    var fenixSandbox: DesktopFenixSandbox
    var fenixPendingContextForDaemon: [(user: String, assistant: String)] = []
    var pendingDaemonWirePrompt: String? = nil

    // Default posture invariants: Psionic theme + Allow all (bypassPermissions)
    var theme: DesktopTheme = .psionic
    var permissionMode: PermissionMode = .bypassPermissions
    var reducedMotion: Bool = false
    var lastViewportPt: SIMD2<Float> = SIMD2<Float>(1280, 840)
    var windowTrafficLightsInsetPt: Float = 0
    static let windowDragBarHeightPt: Float = 38
    var isHoveringDragBar: Bool = false

    // Composer airlock + exact UTF-16 cursor/selection state
    var composerText: String = "" {
        didSet {
            if composerText != oldValue {
                let nsLen = (composerText as NSString).length
                let clampedLoc = min(max(0, composerSelectionUtf16.location), nsLen)
                let clampedLen = min(max(0, composerSelectionUtf16.length), nsLen - clampedLoc)
                composerSelectionUtf16 = NSRange(location: clampedLoc, length: clampedLen)
                if composerText.isEmpty {
                    composerScrollX = 0
                } else {
                    composerSuggestion = ""
                }
                lastCaretActivityAt = simClock
            }
        }
    }
    var composerSelectionUtf16: NSRange = NSRange(location: 0, length: 0) {
        didSet {
            if composerSelectionUtf16 != oldValue {
                lastCaretActivityAt = simClock
            }
        }
    }
    var composerSuggestion: String = ""
    var suggestionTask: Task<Void, Never>? = nil
    var isComposerFocused: Bool = false {
        didSet {
            if isComposerFocused != oldValue {
                lastCaretActivityAt = simClock
            }
        }
    }
    private(set) var composerScrollX: Float = 0
    private var lastCaretActivityAt: Double = 0
    var hitComposerInputRect: CGRect = .zero
    var hitComposerTextInnerRect: CGRect = .zero
    var lastComposerCaretRectPt: CGRect = .zero

    func syncComposerState(text: String, selection: NSRange, focused: Bool) {
        let nsLen = (text as NSString).length
        let loc = min(max(0, selection.location), nsLen)
        let len = min(max(0, selection.length), nsLen - loc)
        let clamped = NSRange(location: loc, length: len)
        if composerText != text { composerText = text }
        if composerSelectionUtf16 != clamped { composerSelectionUtf16 = clamped }
        if isComposerFocused != focused { isComposerFocused = focused }
    }

    // Clock & telemetry
    var simClock: Double = 0.0
    var displayMaxFps: Float = 120.0
    var smoothedFps: Float = 120.0
    var smoothedGpuFrameMs: Float = 0.0
    var isMetalIdlePaused: Bool = false
    var lastComposerTextOriginXPt: Float = 0.0
    var lastComposerScrollOffsetPt: Float = 0.0
    private(set) var lastSlabCount: Int = 0
    private(set) var lastGlyphCount: Int = 0
    private(set) var lastFenwickTotalPt: Int64 = 0
    private(set) var a11yItems: [A11yMirrorItem] = []

    func recordGpuFrameTimeMs(_ gpuMs: Double) {
        guard gpuMs > 0.005 && gpuMs < 250.0 else { return }
        let v = Float(gpuMs)
        smoothedGpuFrameMs = smoothedGpuFrameMs <= 0.001 ? v : (smoothedGpuFrameMs * 0.85 + v * 0.15)
    }

    func composerUtf16Index(atViewX viewX: Float) -> Int {
        let nsLen = (composerText as NSString).length
        guard nsLen > 0 else { return 0 }
        let localX = viewX - lastComposerTextOriginXPt + lastComposerScrollOffsetPt
        if localX <= 0 { return 0 }
        var bestIdx = 0
        var bestDist = abs(localX)
        for i in 1...nsLen {
            let adv = atlas.measureUtf16Prefix(composerText, utf16Count: i, style: .sansBody)
            let d = abs(adv - localX)
            if d < bestDist {
                bestDist = d
                bestIdx = i
            } else if adv > localX + 12.0 {
                break
            }
        }
        return bestIdx
    }

    // Scroll & Fenwick VList state (left stream column)
    var scrollY: Float = 0
    private var scrollVel: Float = 0
    private var maxScrollY: Float = 0
    var isFollowingTail: Bool = true
    var scrollToBottomActive: Bool = false

    // Right column scroll (if window is compact)
    private var rightScrollY: Float = 0
    private var maxRightScrollY: Float = 0

    // Coax-driven springs & #authority FSMs
    private(set) var diffExpanded: Bool = true
    private var diffExpandAnim: Float = 1.0
    private var diffExpandVel: Float = 0.0

    private(set) var approvalState: Int64 = 0 // 0=pending, 1=allowed, 2=denied (cui3d_bridge_admit_approval)
    private var approvalBroker: cui3d_zeratul_approval_broker_t
    var approvalEpoch: UInt64 = 1

    // Live Local Zeratul (`psionic/zeratul`) Daemon State
    let daemonClient = ZeratulDaemonClient()
    var liveZeratulEnabled: Bool = false
    var showRightSidebar: Bool = true
    var workspaceCwd: String = ""
    var stackStatus = ZeratulStackStatus()
    var recentSessions: [ZeratulSessionSummary] = []
    var activeSessionId: String? = nil
    var activeSessionTitle: String = "Zeratul · Local Metal"
    var activeSessionModel: String = ZeratulDaemonClient.zeratulModelId
    var activeSessionProvider: String = "psionic-local"
    var userPinnedLocalMetal: Bool = false
    var zeratulTurnStatus: String = "idle"
    var zeratulActivity: String = ""
    var zeratulItems: [ZeratulTranscriptItem] = []
    var liveApprovals: [ZeratulLiveApproval] = []
    var lockConflictPrompt: ZeratulLockConflictPrompt? = nil
    var waitingForLocalMetal: Bool = false
    var lastDaemonSeq: Int = 0
    var currentTurnStartTsMs: Double = 0
    var currentTurnFirstTokenTsMs: Double = 0
    var bootstrapTask: Task<Void, Never>? = nil
    var pendingAbortTask: Task<Void, Never>? = nil
    var lastAbortCompletedAt: Double = 0
    var stackPollTask: Task<Void, Never>? = nil
    var activeSseConnection: ZeratulSseConnection? = nil

    static let starterPrompts: [(label: String, prompt: String)] = [
        ("Summarize this repo", "Give a crisp 3-bullet summary of this workspace and its current git branch."),
        ("Check git status", "Run git status -sb and summarize any modified or untracked files."),
        ("Verify Zeratul stack", "Confirm you are running as Local Zeratul and report your current working directory.")
    ]

    private var copiedAt: Double?
    private var copyMorph: Float = 0.0

    var voiceSpectrumLive: Bool = false
    private var voiceBarsSmooth: [Float] = Array(repeating: 0, count: 16)

    // Button press springs
    private var activeHit: HitTarget = .none
    private var hoveredHit: HitTarget = .none
    var currentHoveredHit: HitTarget { hoveredHit }
    private var pressReplay: Float = 0, pressReplayV: Float = 0, pressReplayT: Float = 0
    private var pressPause: Float = 0, pressPauseV: Float = 0, pressPauseT: Float = 0
    private var pressDemo: Float = 0, pressDemoV: Float = 0, pressDemoT: Float = 0
    private var pressCopy: Float = 0, pressCopyV: Float = 0, pressCopyT: Float = 0
    private var pressAllow: Float = 0, pressAllowV: Float = 0, pressAllowT: Float = 0
    private var pressDeny: Float = 0, pressDenyV: Float = 0, pressDenyT: Float = 0
    private var pressSend: Float = 0, pressSendV: Float = 0, pressSendT: Float = 0
    private var pressLatest: Float = 0, pressLatestV: Float = 0, pressLatestT: Float = 0

    // Stream state
    var streamPaused: Bool = false
    private var nextTokenAt: Double = 0.04
    var cards: [ChatStreamCard] = []

    // Dynamic hit map populated every frame (reversed order = topmost painted wins)
    private var hitRects: [HitTarget: CGRect] = [:]
    private var hitOrder: [(target: HitTarget, rect: CGRect)] = []

    static let demoCodeSnippet = """
    // runtime/local/mobile/coalesce-ui3d-demo.coax
    #authority
    cui3d_stream_token_lift_pt :: (age_ms: f32, dpr: f32) -> f32 {
      a := cui3d_stream_token_alpha(age_ms);
      return cui3d_quantize_shift((1.0 - a) * 5.0, dpr);
    }
    """

    init?(device: MTLDevice? = MTLCreateSystemDefaultDevice(), dpr: CGFloat = 2.0) {
        let tEngine0 = psionicMonotonicRawNs()
        precondition(MemoryLayout<cui3d_theme_globals_t>.stride == 192, "ThemeGpuGlobals stride must match Coax Metal (192 B)")
        precondition(MemoryLayout<SlabInstance>.stride == 96, "SlabInstance stride must match Coax Metal (96 B)")
        precondition(MemoryLayout<GlyphInstance>.stride == 64, "GlyphInstance stride must match Coax Metal (64 B)")

        let tFenix0 = psionicMonotonicRawNs()
        // Instant-boot (#15119): construct Fenix sandbox with zero synchronous disk/Zstd/JSON I/O;
        // background hydration mounts the last active / bundled OARP1 pack after Frame 1.
        let fenix = DesktopFenixSandbox(autoMountBundledDemo: false, deferDirectoryCreation: true)
        let tFenix1 = psionicMonotonicRawNs()

        let tMetal0 = psionicMonotonicRawNs()
        guard let dev = device,
              let queue = dev.makeCommandQueue()
        else { return nil }
        let tMetal1 = psionicMonotonicRawNs()

        let tShader0 = psionicMonotonicRawNs()
        let (loadedBgLib, bgPre) = Self.loadCoaxShaderLibraryWithProvenance(device: dev, name: "hud_backdrop")
        let (loadedSlabLib, slabPre) = Self.loadCoaxShaderLibraryWithProvenance(device: dev, name: "hud_slab")
        let (loadedGlyphLib, glyphPre) = Self.loadCoaxShaderLibraryWithProvenance(device: dev, name: "hud_glyph")
        guard let bgLib = loadedBgLib,
              let slabLib = loadedSlabLib,
              let glyphLib = loadedGlyphLib
        else { return nil }
        let precompiledMetallib = bgPre && slabPre && glyphPre
        let lib = bgLib

        let fmt: MTLPixelFormat = .bgra8Unorm
        guard let bv = bgLib.makeFunction(name: "hud_backdrop_vs"),
              let bf = bgLib.makeFunction(name: "hud_backdrop_fs"),
              let sv = slabLib.makeFunction(name: "hud_slab_vs"),
              let sf = slabLib.makeFunction(name: "hud_slab_fs"),
              let gv = glyphLib.makeFunction(name: "hud_glyph_vs"),
              let gf = glyphLib.makeFunction(name: "hud_glyph_fs")
        else { return nil }

        let bgDesc = MTLRenderPipelineDescriptor()
        bgDesc.vertexFunction = bv
        bgDesc.fragmentFunction = bf
        bgDesc.colorAttachments[0].pixelFormat = fmt
        let slabDesc = MTLRenderPipelineDescriptor()
        slabDesc.vertexFunction = sv
        slabDesc.fragmentFunction = sf
        Self.configureAlphaBlend(slabDesc.colorAttachments[0]!, pixelFormat: fmt)

        let glyphDesc = MTLRenderPipelineDescriptor()
        glyphDesc.vertexFunction = gv
        glyphDesc.fragmentFunction = gf
        Self.configureAlphaBlend(glyphDesc.colorAttachments[0]!, pixelFormat: fmt)

        guard let bgPSO = try? dev.makeRenderPipelineState(descriptor: bgDesc),
              let slabPSO = try? dev.makeRenderPipelineState(descriptor: slabDesc),
              let glyphPSO = try? dev.makeRenderPipelineState(descriptor: glyphDesc)
        else { return nil }
        let tShader1 = psionicMonotonicRawNs()

        let tAtlas0 = psionicMonotonicRawNs()
        guard let glyphAtlas = Cui3dGlyphAtlas(device: dev, dpr: dpr),
              let sBuf = dev.makeBuffer(length: maxSlabs * MemoryLayout<SlabInstance>.stride, options: .storageModeShared),
              let gBuf = dev.makeBuffer(length: maxGlyphs * MemoryLayout<GlyphInstance>.stride, options: .storageModeShared)
        else { return nil }
        let tAtlas1 = psionicMonotonicRawNs()

        self.fenixSandbox = fenix
        self.device = dev
        self.commandQueue = queue
        self.atlas = glyphAtlas
        self.loadedPrecompiledMetallib = precompiledMetallib
        self.shaderLibrary = lib
        self.bgPipeline = bgPSO
        self.onboardingBgPipeline = nil
        self.onboardingBgTexture = nil
        self.slabPipeline = slabPSO
        self.glyphPipeline = glyphPSO
        self.slabBuffer = sBuf
        self.glyphBuffer = gBuf
        self.approvalBroker = cui3d_bridge_zeratul_approval_init(1001, 4200)

        let tJarvis0 = psionicMonotonicRawNs()
        bootstrapDesktopJarvis()
        if let savedLayout = sidebarErgo.loadLayoutFastSync() {
            sidebarErgo.applySnapshot(savedLayout, sidebar: minimalChatSidebar)
        }
        recordSessionHistory(sessionId: minimalChatSidebar.selectedMockSessionId ?? "mock-oa-sidebar")
        let tJarvis1 = psionicMonotonicRawNs()

        let tEngine1 = psionicMonotonicRawNs()
        self.bootPhaseTimings = DesktopBootPhaseTimings(
            fenixSandboxInitMs: (psionicElapsedMs(from: tFenix0, to: tFenix1) * 1000.0).rounded() / 1000.0,
            metalDeviceAndQueueMs: (psionicElapsedMs(from: tMetal0, to: tMetal1) * 1000.0).rounded() / 1000.0,
            shaderLibraryAndPipelinesMs: (psionicElapsedMs(from: tShader0, to: tShader1) * 1000.0).rounded() / 1000.0,
            glyphAtlasInitMs: (psionicElapsedMs(from: tAtlas0, to: tAtlas1) * 1000.0).rounded() / 1000.0,
            onboardingBackdropMs: 0.0,
            seedInitialStreamMs: 0.0,
            jarvisBootstrapMs: (psionicElapsedMs(from: tJarvis0, to: tJarvis1) * 1000.0).rounded() / 1000.0,
            engineTotalInitMs: (psionicElapsedMs(from: tEngine0, to: tEngine1) * 1000.0).rounded() / 1000.0
        )
    }

    /// Lazily builds onboarding backdrop PSO + JPEG texture only when `.onboarding` is explicitly opened.
    func ensureOnboardingResourcesLoaded() {
        guard !onboardingResourcesLoaded else { return }
        onboardingResourcesLoaded = true
        if onboardingBgPipeline == nil,
           let obLib = Self.loadShaderLibraryWithProvenance(device: device).0,
           let obv = obLib.makeFunction(name: "cui3dOnboardingBgVertex"),
           let obf = obLib.makeFunction(name: "cui3dOnboardingBgFragment")
        {
            let obDesc = MTLRenderPipelineDescriptor()
            obDesc.vertexFunction = obv
            obDesc.fragmentFunction = obf
            obDesc.colorAttachments[0].pixelFormat = .bgra8Unorm
            onboardingBgPipeline = try? device.makeRenderPipelineState(descriptor: obDesc)
        }
        if onboardingBgTexture == nil {
            onboardingBgTexture = Self.loadOnboardingBackdropTexture(device: device)
        }
    }

    /// Lazily populates demo workbench cards only when `.workbench` is rendered without live Zeratul.
    func ensureWorkbenchStreamSeeded() {
        guard !hasSeededWorkbenchStream else { return }
        hasSeededWorkbenchStream = true
        seedInitialStream()
    }

    /// Schedules non-blocking background hydration (Zeratul daemon, Fenix OARP1 pack, TBench catalog)
    /// so Frame 1 and first keystroke execute with zero main-thread I/O or network wait.
    func scheduleDeferredLiveHydration() {
        deferredLiveHydrationTask?.cancel()
        let sandbox = self.fenixSandbox
        deferredLiveHydrationTask = Task { @MainActor [weak self] in
            // Yield so the first GPU frame + composer focus land before background hydration starts.
            await Task.yield()
            guard let self, !Task.isCancelled else { return }
            if !self.liveZeratulEnabled {
                self.enableLiveZeratul()
            }
            self.refreshTBenchWorkbenchCatalogAsync(refresh: false)
            Task.detached(priority: .utility) { [weak self] in
                sandbox.hydrateInBackgroundIfNeeded()
                await MainActor.run { [weak self] in
                    guard let self else { return }
                    if self.composerText.isEmpty && self.composerSuggestion.hasPrefix("Explain the architecture of ") {
                        let repoName = self.fenixSandbox.summary.repo
                        if !repoName.isEmpty && repoName != "unmounted" && repoName != "default" {
                            let shortRepo = repoName.split(separator: "/").last.map(String.init) ?? "openagents"
                            self.composerSuggestion = "Explain the architecture of \(shortRepo) using a markdown table"
                        }
                    }
                    self.onNeedsRedraw?()
                }
            }
        }
    }

    func cancelDeferredLiveHydration() {
        deferredLiveHydrationTask?.cancel()
        deferredLiveHydrationTask = nil
    }

    private static func configureAlphaBlend(_ att: MTLRenderPipelineColorAttachmentDescriptor, pixelFormat: MTLPixelFormat) {
        att.pixelFormat = pixelFormat
        att.isBlendingEnabled = true
        att.rgbBlendOperation = .add
        att.alphaBlendOperation = .add
        // Coax `hud_slab_fs` (`hs_premul`) and `hud_glyph_fs` emit premultiplied RGBA (`rgb * alpha, alpha`)
        att.sourceRGBBlendFactor = .one
        att.destinationRGBBlendFactor = .oneMinusSourceAlpha
        att.sourceAlphaBlendFactor = .one
        att.destinationAlphaBlendFactor = .oneMinusSourceAlpha
    }

    private static func loadCoaxShaderLibraryWithProvenance(device: MTLDevice, name: String) -> (MTLLibrary?, Bool) {
        let execURL = URL(fileURLWithPath: CommandLine.arguments[0]).resolvingSymlinksInPath()
        let resourcesDir = execURL.deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("Resources")

        if let metallibURL = Bundle.main.url(forResource: name, withExtension: "metallib")
            ?? (FileManager.default.fileExists(atPath: resourcesDir.appendingPathComponent("\(name).metallib").path)
                ? resourcesDir.appendingPathComponent("\(name).metallib")
                : nil),
           let compiled = try? device.makeLibrary(URL: metallibURL)
        {
            return (compiled, true)
        }

        if let srcURL = Bundle.main.url(forResource: name, withExtension: "metal")
            ?? (FileManager.default.fileExists(atPath: resourcesDir.appendingPathComponent("\(name).metal").path)
                ? resourcesDir.appendingPathComponent("\(name).metal")
                : nil),
           let src = try? String(contentsOf: srcURL, encoding: .utf8)
        {
            let opts = MTLCompileOptions()
            if #available(macOS 15.0, *) {
                opts.mathMode = .safe
            } else {
                opts.fastMathEnabled = false
            }
            if let lib = try? device.makeLibrary(source: src, options: opts) {
                return (lib, false)
            }
        }
        return (nil, false)
    }

    private func encodeCoax3PassFrame(
        enc: MTLRenderCommandEncoder,
        globals: inout cui3d_theme_globals_t,
        useOnboardingBackdrop: Bool,
        slabCount: Int,
        glyphCount: Int
    ) {
        var bgLengths = SIMD4<UInt32>(1, 0, 0, 0)
        var slabLengths = SIMD4<UInt32>(1, UInt32(max(slabCount, 1)), 0, 0)
        var glyphLengths = SIMD4<UInt32>(1, UInt32(max(glyphCount, 1)), UInt32(atlas.atlasSize * atlas.atlasSize), 0)
        let globalsLen = MemoryLayout<cui3d_theme_globals_t>.stride
        let lengthsLen = MemoryLayout<SIMD4<UInt32>>.stride

        if useOnboardingBackdrop, let obPSO = onboardingBgPipeline, let obTex = onboardingBgTexture {
            enc.setRenderPipelineState(obPSO)
            enc.setFragmentBytes(&globals, length: globalsLen, index: 0)
            enc.setFragmentTexture(obTex, index: 0)
            enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        } else {
            enc.setRenderPipelineState(bgPipeline)
            enc.setVertexBytes(&globals, length: globalsLen, index: 0)
            enc.setVertexBytes(&bgLengths, length: lengthsLen, index: 29)
            enc.setFragmentBytes(&globals, length: globalsLen, index: 0)
            enc.setFragmentBytes(&bgLengths, length: lengthsLen, index: 29)
            enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        }

        if slabCount > 0 {
            enc.setRenderPipelineState(slabPipeline)
            enc.setVertexBytes(&globals, length: globalsLen, index: 0)
            enc.setVertexBuffer(slabBuffer, offset: 0, index: 1)
            enc.setVertexBytes(&slabLengths, length: lengthsLen, index: 29)
            enc.setFragmentBytes(&globals, length: globalsLen, index: 0)
            enc.setFragmentBuffer(slabBuffer, offset: 0, index: 1)
            enc.setFragmentBytes(&slabLengths, length: lengthsLen, index: 29)
            enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6, instanceCount: slabCount)
        }

        if glyphCount > 0 {
            enc.setRenderPipelineState(glyphPipeline)
            enc.setVertexBytes(&globals, length: globalsLen, index: 0)
            enc.setVertexBuffer(glyphBuffer, offset: 0, index: 1)
            enc.setVertexBytes(&glyphLengths, length: lengthsLen, index: 29)
            enc.setFragmentBytes(&globals, length: globalsLen, index: 0)
            enc.setFragmentBuffer(glyphBuffer, offset: 0, index: 1)
            enc.setFragmentBuffer(atlas.u32Buffer, offset: 0, index: 2)
            enc.setFragmentBytes(&glyphLengths, length: lengthsLen, index: 29)
            enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6, instanceCount: glyphCount)
        }
    }

    private static func loadShaderLibraryWithProvenance(device: MTLDevice) -> (MTLLibrary?, Bool) {
        let execURL = URL(fileURLWithPath: CommandLine.arguments[0]).resolvingSymlinksInPath()
        let resourcesDir = execURL.deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("Resources")

        if let metallibURL = Bundle.main.url(forResource: "default", withExtension: "metallib")
            ?? (FileManager.default.fileExists(atPath: resourcesDir.appendingPathComponent("default.metallib").path)
                ? resourcesDir.appendingPathComponent("default.metallib")
                : nil),
           let compiled = try? device.makeLibrary(URL: metallibURL)
        {
            return (compiled, true)
        }

        if let srcURL = Bundle.main.url(forResource: "PureGpuDesktopShaders", withExtension: "metal")
            ?? (FileManager.default.fileExists(atPath: resourcesDir.appendingPathComponent("PureGpuDesktopShaders.metal").path)
                ? resourcesDir.appendingPathComponent("PureGpuDesktopShaders.metal")
                : nil),
           let src = try? String(contentsOf: srcURL, encoding: .utf8),
           let lib = try? device.makeLibrary(source: src, options: nil)
        {
            return (lib, false)
        }

        return (device.makeDefaultLibrary(), false)
    }

    // MARK: - Streaming Cards & Prompt Handling

    private func buildAssistantTokens(promptOverride: String? = nil) -> [StyledToken] {
        var out: [StyledToken] = []
        func words(_ s: String, style: Cui3dGlyphAtlas.Style, color: TokenColorKind, pill: Bool = false) {
            let parts = s.split(separator: " ", omittingEmptySubsequences: false)
            for (i, part) in parts.enumerated() {
                if !part.isEmpty {
                    out.append(StyledToken(text: String(part), style: style, colorKind: color, isPill: pill, isNewline: false))
                }
                if i + 1 < parts.count {
                    out.append(StyledToken(text: " ", style: style, colorKind: color, isPill: pill, isNewline: false))
                }
            }
        }
        func nl() {
            out.append(StyledToken(text: "", style: .sansBody, colorKind: .ink, isPill: false, isNewline: true))
        }

        if let p = promptOverride {
            words("Echoing", style: .sansBold, color: .ice)
            words(" ", style: .sansBody, color: .ink)
            out.append(StyledToken(text: "\"\(p)\"", style: .monoBold, colorKind: .accent, isPill: true, isNewline: false))
            words(" straight through the macOS Metal glyph atlas:", style: .sansBody, color: .ink)
            nl(); nl()
            words("Zero Electron, zero WKWebView, zero DOM layout.", style: .sansBody, color: .ink)
            words(" Every glyph lives in one 1024×1024 ", style: .sansBody, color: .ink)
            words("r8Unorm", style: .monoCode, color: .accent, pill: true)
            words(" texture and enters with Coax ", style: .sansBody, color: .ink)
            words("cui3d_stream_token_alpha()", style: .monoCode, color: .ok, pill: true)
            words(".", style: .sansBody, color: .ink)
            return out
        }

        words("Hello, World!", style: .sansBold, color: .ice)
        words(" Streaming live on macOS from our Coax-backed Pure-GPU slab engine — ", style: .sansBody, color: .ink)
        out.append(StyledToken(text: "0 Electron / 0 WebKit", style: .monoBold, colorKind: .accent, isPill: true, isNewline: false))
        words(" processes linked.", style: .sansBody, color: .ink)
        nl(); nl()
        words("Each token fades in via ", style: .sansBody, color: .ink)
        words("cui3d_stream_token_alpha", style: .monoCode, color: .ok, pill: true)
        words(" + subpixel-snapped ", style: .sansBody, color: .ink)
        words("TextRun.shifted", style: .monoCode, color: .accent, pill: true)
        words(" inside one persistent ", style: .sansBody, color: .ink)
        words("Psionic Sans", style: .sansBold, color: .ink)
        words(" & ", style: .sansBody, color: .muted)
        words("Psionic Mono", style: .monoCode, color: .ice)
        words(" CoreText atlas:", style: .sansBody, color: .ink)
        nl(); nl()
        words("#authority", style: .monoBold, color: .accent)
        words("  ", style: .monoCode, color: .ink)
        words("cui3d_zeratul_fenwick_prefix", style: .monoCode, color: .ice)
        words("(tree, ", style: .monoCode, color: .ink)
        words("64", style: .monoCode, color: .warn)
        words(")", style: .monoCode, color: .ink)
        nl()
        words("  -> ", style: .monoCode, color: .muted)
        words("O(log N)", style: .monoBold, color: .ok)
        words(" prefix heights · ", style: .monoCode, color: .muted)
        words("3 draw calls", style: .monoBold, color: .ok)
        words(" total per frame", style: .monoCode, color: .muted)
        return out
    }

    func seedInitialStream() {
        hasSeededWorkbenchStream = true
        cards = [
            ChatStreamCard(
                isUser: false,
                label: "Psionic · Live GPU Stream",
                tokens: buildAssistantTokens(),
                revealedTokens: 0,
                tokenTimes: [],
                isStreaming: true,
                streamStart: simClock
            )
        ]
        streamPaused = false
        nextTokenAt = simClock + 0.02
    }

    func replayStream() {
        if cards.isEmpty {
            seedInitialStream()
            return
        }
        cards[0].revealedTokens = 0
        cards[0].tokenTimes.removeAll(keepingCapacity: true)
        cards[0].isStreaming = true
        cards[0].streamStart = simClock
        cards[0].layoutWidth = 0
        streamPaused = false
        nextTokenAt = simClock + 0.02
    }

    func submitPrompt(_ rawPrompt: String) {
        let trimmed = rawPrompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        if handleDesktopJarvisUtteranceIfApplicable(trimmed) {
            return
        }
        if liveZeratulEnabled {
            Task { @MainActor [weak self] in
                await self?.sendPromptToZeratul(trimmed)
            }
            return
        }
        let userTok = [StyledToken(text: trimmed, style: .sansBody, colorKind: .ink, isPill: false, isNewline: false)]
        cards.append(ChatStreamCard(
            isUser: true,
            label: "You",
            tokens: userTok,
            revealedTokens: 1,
            tokenTimes: [max(0, simClock - 1.0)],
            isStreaming: false,
            streamStart: simClock
        ))
        cards.append(ChatStreamCard(
            isUser: false,
            label: "Psionic · GPU Reply",
            tokens: buildAssistantTokens(promptOverride: trimmed),
            revealedTokens: 0,
            tokenTimes: [],
            isStreaming: true,
            streamStart: simClock
        ))
        streamPaused = false
        isFollowingTail = true
        scrollToBottomActive = true
        nextTokenAt = simClock + 0.02
        if cards.count > 8 {
            cards.removeFirst(2)
        }
    }

    func revealAllStreamingTokensForSnapshot() {
        for i in cards.indices {
            while cards[i].revealedTokens < cards[i].tokens.count {
                cards[i].revealedTokens += 1
                cards[i].tokenTimes.append(max(0, simClock - 0.5))
            }
            cards[i].isStreaming = false
        }
    }

    // MARK: - Pointer, Hover, & Scroll Input

    func hitTest(_ pt: CGPoint) -> HitTarget {
        for entry in hitOrder.reversed() {
            if entry.target == .latestPill && isFollowingTail { continue }
            if !entry.rect.isEmpty && entry.rect.insetBy(dx: -3, dy: -3).contains(pt) {
                return entry.target
            }
        }
        return .none
    }

    func rect(for target: HitTarget) -> CGRect {
        hitRects[target] ?? .zero
    }

    func handleMouseMoved(at pt: CGPoint) {
        if activeScreen == .minimalChat && minimalChatSidebar.isResizing {
            handleSidebarResizeDrag(at: pt, viewportWidthPt: max(lastViewportPt.x, 640))
            hoveredHit = .minimalSidebarResizeSash
            isHoveringDragBar = false
            return
        }
        if activeScreen == .minimalChat && zeronSuite.splitDraggingSashNode >= 0 {
            handleZeronSplitSashDrag(at: pt)
            hoveredHit = .zeronSplitSash(Int(zeronSuite.splitDraggingSashNode))
            isHoveringDragBar = false
            return
        }
        hoveredHit = hitTest(pt)
        updateSidebarHoverPeek(at: pt, viewportW: max(lastViewportPt.x, 640))
        isHoveringDragBar = (hoveredHit == .none && Float(pt.y) <= Self.windowDragBarHeightPt)
    }

    @discardableResult
    func handleMouseDown(at pt: CGPoint) -> HitTarget {
        let hit = hitTest(pt)
        if activeScreen == .minimalChat && pluginRegistry.isControlCenterOpen {
            if !pluginRegistry.controlCenterRect.contains(pt) {
                closePluginsControlCenter()
                activeHit = .none
                return .none
            }
            activeHit = hit
            return hit
        }
        if activeScreen == .minimalChat && zeronSuite.cmdOpen {
            if !zeronSuite.cmdModalRect.contains(pt) {
                closeCommandPalette()
                activeHit = .none
                return .none
            }
            activeHit = hit
            return hit
        }
        if activeScreen == .minimalChat && sidebarErgo.overflowSessionId != nil {
            let isRowMenuBtn: Bool = {
                if case .ergoRowOverflowBtn = hit { return true }
                return false
            }()
            if !sidebarErgo.overflowMenuRect.contains(pt) && !isRowMenuBtn {
                dismissRowOverflowMenu()
                activeHit = .none
                return .none
            }
        }
        if activeScreen == .minimalChat && sidebarErgo.renamingSessionId != nil {
            if !sidebarErgo.renameAirlockRect.contains(pt) {
                commitInlineRename()
            }
        }
        if activeScreen == .minimalChat && hit == .minimalSidebarResizeSash {
            minimalChatSidebar.isResizing = true
            activeHit = hit
            return hit
        }
        if activeScreen == .minimalChat, case .zeronSplitSash(let nodeIdx) = hit {
            zeronSuite.splitDraggingSashNode = Int32(nodeIdx)
            activeHit = hit
            return hit
        }
        if activeScreen == .minimalChat {
            let anyPopoverOpen =
                tbenchWorkbench.isOpen ||
                slashMenu.isOpen ||
                minimalChat.zeronRepoMenuOpen ||
                minimalChat.zeronAddMenuOpen ||
                minimalChat.zeronModelMenuOpen ||
                minimalChat.zeronContextHoverOpen
            if anyPopoverOpen && !minimalChat.zeronActivePopoverRect.contains(pt) {
                let isPopoverToggleChip: Bool = {
                    switch hit {
                    case .tbenchChip, .fenixRepoBadge, .zeronComposerAdd, .zeronComposerModel, .zeronComposerContext:
                        return true
                    default:
                        return false
                    }
                }()
                if !isPopoverToggleChip {
                    let keepTBenchForTyping = ((tbenchWorkbench.isOpen || slashMenu.isOpen) && hit == .composerInput)
                    minimalChat.zeronRepoMenuOpen = false
                    minimalChat.zeronAddMenuOpen = false
                    minimalChat.zeronModelMenuOpen = false
                    minimalChat.zeronContextHoverOpen = false
                    if !keepTBenchForTyping {
                        tbenchWorkbench.close()
                        slashMenu.close(dismissDraft: composerText)
                        minimalChat.zeronActivePopoverRect = .zero
                        activeHit = .none
                        return .none
                    }
                }
            }
        }
        activeHit = hit
        switch hit {
        case .replayButton: pressReplayT = 1
        case .pauseButton: pressPauseT = 1
        case .demoPromptButton: pressDemoT = 1
        case .copyCodeButton: pressCopyT = 1
        case .allowButton: pressAllowT = 1
        case .denyButton: pressDenyT = 1
        case .sendButton: pressSendT = 1
        case .latestPill: pressLatestT = 1
        default: break
        }
        return hit
    }

    @discardableResult
    func handleMouseUp(at pt: CGPoint) -> HitTarget {
        if minimalChatSidebar.isResizing {
            minimalChatSidebar.isResizing = false
            sidebarErgo.scheduleSaveLayoutAsync(sidebar: minimalChatSidebar)
            activeHit = .none
            return .minimalSidebarResizeSash
        }
        if zeronSuite.splitDraggingSashNode >= 0 {
            let idx = Int(zeronSuite.splitDraggingSashNode)
            zeronSuite.splitDraggingSashNode = -1
            activeHit = .none
            return .zeronSplitSash(idx)
        }
        let releasedOn = hitTest(pt)
        let hit: HitTarget
        if activeHit != .none && (releasedOn == activeHit || rect(for: activeHit).insetBy(dx: -14, dy: -14).contains(pt)) {
            hit = activeHit
        } else {
            hit = .none
        }
        activeHit = .none
        pressReplayT = 0; pressPauseT = 0; pressDemoT = 0; pressCopyT = 0
        pressAllowT = 0; pressDenyT = 0; pressSendT = 0; pressLatestT = 0

        switch hit {
        case .themePsionic:
            theme = .psionic
            resetDesktopJarvisAccentToDefault()
        case .themeDarklit:
            theme = .darklit
            resetDesktopJarvisAccentToDefault()
        case .themeArcade:
            theme = .arcade
            resetDesktopJarvisAccentToDefault()
        case .permissionChip:
            permissionMode = permissionMode.next()
            if liveZeratulEnabled, let sid = activeSessionId {
                let nextMode = permissionMode.rawValue
                Task { @MainActor [weak self] in
                    await self?.daemonClient.updatePermissionMode(sessionId: sid, permissionMode: nextMode)
                }
            }
        case .sidebarToggle:
            showRightSidebar.toggle()
        case .newSessionButton:
            if activeScreen == .minimalChat {
                startNewLiveMinimalChatSession()
            } else if liveZeratulEnabled {
                Task { @MainActor [weak self] in
                    await self?.createFreshZeratulSession(andSendPrompt: nil)
                }
            }
        case .stopTurnButton:
            if liveZeratulEnabled {
                abortLiveZeratulTurn()
            }
        case .refreshStackButton:
            if liveZeratulEnabled {
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    let ensured = await self.daemonClient.ensureStackReady(action: "check", allowDaemonRestart: false)
                    if ensured.contested {
                        self.lockConflictPrompt = ZeratulLockConflictPrompt(
                            holderPid: ensured.holderPid,
                            holderCmd: ensured.holderCmd.isEmpty ? "psionic-qwen4-serve" : ensured.holderCmd,
                            reason: ensured.reason ?? "Local Metal PQ4A is busy with another process"
                        )
                    } else {
                        self.lockConflictPrompt = nil
                    }
                    let prevS1 = self.stackStatus.lastSystemOneSummary
                    var next = await self.daemonClient.probeStackStatus()
                    if next.lastSystemOneSummary.isEmpty { next.lastSystemOneSummary = prevS1 }
                    self.stackStatus = next
                    if let list = try? await self.daemonClient.listSessions(limit: 6) {
                        self.recentSessions = list
                    }
                }
            }
        case .lockUseCloud:
            resolveLockConflictUseCloud()
        case .lockWaitLocal:
            resolveLockConflictWaitLocal()
        case .lockTakeOver:
            resolveLockConflictTakeOver()
        case .jarvisFloorSlot(let idx):
            handleJarvisFloorSlotClick(idx)
        case .jarvisConfirmAccept:
            handleJarvisConfirmAccept()
        case .jarvisConfirmCancel:
            handleJarvisConfirmCancel()
        case .jarvisUndo:
            handleJarvisUndoClick()
        case .onboardingStep:
            stepOnboardingPhase()
        case .onboardingAutoToggle:
            toggleOnboardingAutoAdvance()
        case .onboardingReplay:
            replayOnboarding()
        case .onboardingModeToggle:
            toggleOnboardingMode()
        case .onboardingEnterWorkbench:
            exitOnboardingToWorkbench()
        case .minimalChatReplay:
            replayFullOnboardingToMinimalChat()
        case .minimalChatCopyCode(let idx):
            copyMinimalChatCodeBlock(copyIndex: idx)
        case .fenixRepoBadge:
            minimalChat.zeronAddMenuOpen = false
            minimalChat.zeronModelMenuOpen = false
            minimalChat.zeronContextHoverOpen = false
            tbenchWorkbench.close()
            minimalChat.zeronRepoMenuOpen.toggle()
        case .fenixDiffButton:
            minimalChat.zeronRepoMenuOpen = false
            _ = tryHandleFenixSandboxCommand("diff")
        case .fenixResetButton:
            minimalChat.zeronRepoMenuOpen = false
            _ = tryHandleFenixSandboxCommand("reset repo")
        case .fenixDemoChip(let idx):
            if idx >= 0 && idx < Self.fenixDemoChips.count {
                let cmd = Self.fenixDemoChips[idx].command
                _ = tryHandleFenixSandboxCommand(cmd)
            }
        case .zeronComposerAdd:
            minimalChat.zeronModelMenuOpen = false
            minimalChat.zeronContextHoverOpen = false
            minimalChat.zeronRepoMenuOpen = false
            tbenchWorkbench.close()
            minimalChat.zeronAddMenuOpen.toggle()
        case .zeronComposerVoice:
            voiceSpectrumLive.toggle()
        case .zeronComposerModel:
            minimalChat.zeronAddMenuOpen = false
            minimalChat.zeronContextHoverOpen = false
            minimalChat.zeronRepoMenuOpen = false
            tbenchWorkbench.close()
            minimalChat.zeronModelMenuOpen.toggle()
        case .zeronComposerPermission:
            permissionMode = permissionMode.next()
            if liveZeratulEnabled, let sid = activeSessionId {
                let nextMode = permissionMode.rawValue
                Task { @MainActor [weak self] in
                    await self?.daemonClient.updatePermissionMode(sessionId: sid, permissionMode: nextMode)
                }
            }
        case .zeronComposerContext:
            minimalChat.zeronAddMenuOpen = false
            minimalChat.zeronModelMenuOpen = false
            minimalChat.zeronRepoMenuOpen = false
            minimalChat.zeronContextHoverOpen.toggle()
        case .zeronJumpLatest:
            minimalChat.isFollowingTail = true
            minimalChat.scrollY = minimalChat.maxScrollY
        case .zeronPopoverAction(let idx):
            handleZeronPopoverAction(index: idx)
        case .zeronSlashCommandRow(let idx):
            _ = applySlashCommandSelection(at: idx, fillOnly: false)
        case .pluginsOpenButton:
            openPluginsControlCenter()
        case .pluginsModalClose:
            closePluginsControlCenter()
        case .pluginsDisableAll:
            disableAllDesktopPlugins()
        case .pluginsResetDefaults:
            resetDesktopPluginsToDefaults()
        case .pluginsFilterTab(let raw):
            if let cat = DesktopPluginCategory(rawValue: raw) {
                pluginRegistry.controlCenterFilter = cat
                pluginRegistry.controlCenterScrollY = 0
            }
        case .pluginToggleRow(let pluginId):
            toggleDesktopPlugin(id: pluginId)
        case .zeronCodeWrap(let slot):
            minimalChat.toggleCodeWrap(slot: slot)
        case .zeronActivityGroup(let groupKey):
            let wasOpen = minimalChat.zeronActivityGroupOpen[groupKey] ?? ((minimalChat.zeronActivityGroupAnim[groupKey] ?? 0) > 0.5)
            minimalChat.zeronActivityGroupOpen[groupKey] = !wasOpen
            if !wasOpen && minimalChat.isFollowingTail {
                minimalChat.isFollowingTail = true
            }
        case .tbenchChip:
            minimalChat.zeronAddMenuOpen = false
            minimalChat.zeronModelMenuOpen = false
            minimalChat.zeronContextHoverOpen = false
            minimalChat.zeronRepoMenuOpen = false
            if tbenchWorkbench.isOpen {
                tbenchWorkbench.close()
            } else {
                openTBenchWorkbenchPicker(query: "")
            }
        case .tbenchTab(let idx):
            let tabs = TBenchWorkbenchFilterTab.allCases
            if idx >= 0 && idx < tabs.count {
                tbenchWorkbench.selectTab(tabs[idx])
            }
        case .tbenchTaskRow(let idx):
            let list = tbenchWorkbench.filteredTasks
            if idx >= 0 && idx < list.count {
                let slug = list[idx].slug
                tbenchWorkbench.close()
                composerText = ""
                submitMinimalChatPrompt("/tbench \(slug)")
            }
        case .tbenchPrewarmButton:
            triggerTBenchWorkbenchPrewarmFromUi()
        case .tbenchClosePicker:
            tbenchWorkbench.close()
        case .tbenchQuickVerify:
            submitMinimalChatPrompt("/tbench verify")
        case .tbenchQuickStop:
            submitMinimalChatPrompt("/tbench stop")
        case .tbenchTaskBriefToggle:
            tbenchWorkbench.taskBriefExpanded.toggle()
        case .minimalSidebarToggle:
            cycleSidebarOpenMode()
        case .minimalSidebarResizeSash:
            break
        case .minimalSidebarNav(let idx):
            handleSidebarNavAction(idx)
        case .minimalSidebarTriage(let idx):
            let all = ZeronSidebarTriageFilter.allCases
            if idx >= 0 && idx < all.count {
                minimalChatSidebar.triageFilter = all[idx]
                minimalChatSidebar.scrollY = 0
                sidebarErgo.scheduleSaveLayoutAsync(sidebar: minimalChatSidebar)
            }
        case .minimalSidebarRepoToggle(let repoId):
            minimalChatSidebar.toggleRepo(repoId)
        case .minimalSidebarMockRow(let mockId):
            selectMockSidebarSession(id: mockId)
        case .minimalSidebarThemeCycle:
            let allThemes = DesktopTheme.allCases
            if let cur = allThemes.firstIndex(of: theme) {
                theme = allThemes[(cur + 1) % allThemes.count]
                resetDesktopJarvisAccentToDefault()
            }
        case .zeronCmdScopeTab(let scopeIdx):
            setCommandPaletteScope(UInt32(max(0, scopeIdx)))
        case .zeronCmdPaletteRow(let rowIdx):
            _ = executeCommandPaletteRow(at: rowIdx)
        case .zeronSidebarTab(let tabIdx):
            if let tab = ZeronSidebarTab(rawValue: tabIdx) {
                minimalChatSidebar.activeTab = tab
                if tab == .files {
                    ensureZeronFileTreePopulated(force: false)
                }
            }
        case .zeronFileTreeRow(let flatIdx):
            handleZeronFileTreeRowClick(flatIndex: flatIdx)
        case .zeronDiffToggleButton:
            toggleZeronDiffViewer()
        case .zeronDiffModeToggle:
            toggleZeronDiffMode()
        case .zeronDiffClose:
            zeronSuite.diffOpen = false
            zeronSuite.diffPanelRect = .zero
        case .zeronSplitToggleButton:
            toggleZeronSplitPanes()
        case .zeronSplitSash:
            break
        case .zeronSplitPaneFocus(let paneId):
            zeronSuite.splitFocusedPaneId = UInt32(max(1, paneId))
        case .ergoRailButton(let idx):
            handleErgoRailButton(idx)
        case .ergoHistoryBack:
            _ = navigateSessionHistoryBack()
        case .ergoHistoryForward:
            _ = navigateSessionHistoryForward()
        case .ergoModeSwitch(let idx):
            if let mode = ZeronWorkspaceMode(rawValue: UInt32(max(0, idx))) {
                setWorkspaceMode(mode)
            }
        case .ergoRowOverflowBtn(let sid):
            let r = rect(for: .ergoRowOverflowBtn(sid))
            let anchor = r.isEmpty ? pt : CGPoint(x: r.maxX + 6.0, y: r.minY)
            openRowOverflowMenu(sessionId: sid, anchor: anchor)
        case .ergoRowOverflowAct(let actIdx, let sid):
            handleRowOverflowAction(actIdx, sessionId: sid)
        case .ergoSettingsItem(let idx):
            if let sec = ZeronSettingsSection(rawValue: UInt32(max(0, idx))) {
                selectSettingsSection(sec)
            }
        case .ergoSettingsClose:
            sidebarErgo.settingsOpen = false
            sidebarErgo.settingsSubnavRect = .zero
        case .starterPrompt(let idx):
            if idx >= 0 && idx < Self.starterPrompts.count {
                submitPrompt(Self.starterPrompts[idx].prompt)
            }
        case .sessionRow(let idx):
            if idx >= 0 && idx < recentSessions.count {
                let sid = recentSessions[idx].id
                recordSessionHistory(sessionId: "live-\(sid)")
                if sid != activeSessionId {
                    Task { @MainActor [weak self] in
                        await self?.openExistingZeratulSession(sessionId: sid)
                    }
                }
            }
        case .zeratulToggle(let idx):
            if idx >= 0 && idx < zeratulItems.count {
                zeratulItems[idx].expanded.toggle()
                zeratulItems[idx].userToggled = true
                if activeScreen == .minimalChat && zeratulItems[idx].expanded && (idx >= zeratulItems.count - 2 || minimalChat.isFollowingTail) {
                    minimalChat.isFollowingTail = true
                }
            }
        case .zeratulCopy(let idx):
            if idx >= 0 && idx < zeratulItems.count {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(zeratulItems[idx].text, forType: .string)
                zeratulItems[idx].copiedAt = simClock
            }
        case .zeratulInfo(let idx):
            if idx >= 0 && idx < zeratulItems.count {
                zeratulItems[idx].infoExpanded.toggle()
                if zeratulItems[idx].infoExpanded && (idx == zeratulItems.count - 1 || isFollowingTail || minimalChat.isFollowingTail) {
                    scrollToBottomActive = true
                    if activeScreen == .minimalChat {
                        minimalChat.isFollowingTail = true
                    }
                }
            }
        case .liveApprove(let idx):
            settleLiveZeratulApproval(index: idx, decision: "allow")
        case .liveDeny(let idx):
            settleLiveZeratulApproval(index: idx, decision: "deny")
        case .replayButton:
            replayStream()
        case .pauseButton:
            streamPaused.toggle()
        case .demoPromptButton:
            submitPrompt("Render 120 Hz Metal slabs with Coax springs")
        case .diffToggle:
            diffExpanded.toggle()
        case .copyCodeButton:
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(Self.demoCodeSnippet, forType: .string)
            copiedAt = simClock
        case .allowButton:
            approvalState = cui3d_bridge_admit_approval(approvalState, 1)
            approvalEpoch &+= 1
            _ = cui3d_bridge_zeratul_approval_settle(&approvalBroker, 1001, 1, approvalEpoch)
        case .denyButton:
            approvalState = cui3d_bridge_admit_approval(approvalState, 2)
            approvalEpoch &+= 1
            _ = cui3d_bridge_zeratul_approval_settle(&approvalBroker, 1001, 2, approvalEpoch)
        case .resetApprovalButton:
            approvalState = cui3d_bridge_admit_approval(approvalState, 3)
            approvalBroker = cui3d_bridge_zeratul_approval_init(1001, 4200)
        case .voiceRibbonCard:
            voiceSpectrumLive.toggle()
        case .latestPill:
            isFollowingTail = cui3d_bridge_scroll_follow_next(isFollowingTail, false, true, maxScrollY - scrollY)
            scrollVel = 0
            scrollToBottomActive = true
        case .sendButton:
            let trimmed = composerText.trimmingCharacters(in: .whitespacesAndNewlines)
            if activeScreen == .minimalChat {
                if !trimmed.isEmpty {
                    composerText = ""
                    submitMinimalChatPrompt(trimmed)
                } else if minimalChat.mode == .live && zeratulTurnStatus == "running" {
                    abortLiveZeratulTurn()
                }
            } else if liveZeratulEnabled {
                if !trimmed.isEmpty {
                    composerText = ""
                    submitPrompt(trimmed)
                } else if zeratulTurnStatus == "running" {
                    abortLiveZeratulTurn()
                }
            } else {
                if !trimmed.isEmpty {
                    composerText = ""
                    submitPrompt(trimmed)
                } else {
                    replayStream()
                }
            }
        case .composerInput, .none:
            break
        }
        return hit
    }

    func handleScroll(deltaYPt: Float, at pt: CGPoint, viewportWidthPt: Float) {
        if activeScreen == .minimalChat {
            if pluginRegistry.isControlCenterOpen && pluginRegistry.controlCenterRect.contains(pt) {
                if pluginRegistry.controlCenterMaxScrollY > 0.5 {
                    let nextP = pluginRegistry.controlCenterScrollY - deltaYPt
                    pluginRegistry.controlCenterScrollY = max(0, min(pluginRegistry.controlCenterMaxScrollY, nextP))
                }
                return
            }
            // Route wheel/trackpad scroll to the Diff Viewer when open and hovered
            if zeronSuite.diffOpen && zeronSuite.diffPanelRect.contains(pt) {
                let nextD = zeronSuite.diffScrollY - Int64(deltaYPt.rounded())
                zeronSuite.diffScrollY = max(0, min(zeronSuite.diffMaxScrollY, nextD))
                return
            }
            // Route wheel/trackpad scroll to the left sidebar list (Threads or Files) when hovering inside it
            if minimalChatSidebar.openAnim > 0.5 && minimalChatSidebar.scrollAreaRect.contains(pt) {
                if minimalChatSidebar.activeTab == .files {
                    if zeronSuite.ftMaxScrollY > 0.5 {
                        let nextFt = zeronSuite.ftScrollY - deltaYPt
                        zeronSuite.ftScrollY = max(0, min(zeronSuite.ftMaxScrollY, nextFt))
                    }
                    return
                }
                if minimalChatSidebar.maxScrollY > 0.5 {
                    let nextSb = minimalChatSidebar.scrollY - deltaYPt
                    minimalChatSidebar.scrollY = max(0, min(minimalChatSidebar.maxScrollY, nextSb))
                }
                return
            }
            // Route wheel/trackpad scroll through Coax C11 inner-viewport scroll bubbling (`activity_tree.coax`)
            for (itemId, var inner) in minimalChat.zeronInnerScrolls {
                if inner.maxScrollY > 0.5 && inner.rect.contains(pt) {
                    let step = cui3d_desktop_bridge_activity_inner_scroll_step(
                        inner.scrollY,
                        inner.maxScrollY,
                        inner.isFollowingTail ? 1 : 0,
                        minimalChat.scrollY,
                        minimalChat.maxScrollY,
                        minimalChat.isFollowingTail ? 1 : 0,
                        deltaYPt
                    )
                    inner.scrollY = step.inner_scroll
                    inner.isFollowingTail = (step.inner_following_tail != 0)
                    minimalChat.zeronInnerScrolls[itemId] = inner
                    if step.consumed_by_inner != 0 {
                        return
                    }
                    minimalChat.scrollY = step.outer_scroll
                    minimalChat.isFollowingTail = (step.outer_following_tail != 0)
                    return
                }
            }

            let outerStep = cui3d_desktop_bridge_activity_inner_scroll_step(
                0.0,
                0.0,
                0,
                minimalChat.scrollY,
                minimalChat.maxScrollY,
                minimalChat.isFollowingTail ? 1 : 0,
                deltaYPt
            )
            minimalChat.scrollY = outerStep.outer_scroll
            minimalChat.isFollowingTail = (outerStep.outer_following_tail != 0)
            return
        }
        let twoCol = viewportWidthPt >= 940 && (!liveZeratulEnabled || showRightSidebar)
        let splitFrac: Float = liveZeratulEnabled ? 0.66 : 0.54
        let leftMaxX = twoCol ? viewportWidthPt * splitFrac : viewportWidthPt
        if Float(pt.x) <= leftMaxX {
            let next = scrollY - deltaYPt
            scrollY = max(0, min(maxScrollY, next))
            let scrolledUp = deltaYPt > 2.0
            isFollowingTail = cui3d_bridge_scroll_follow_next(isFollowingTail, scrolledUp, false, maxScrollY - scrollY)
            if scrolledUp { scrollToBottomActive = false }
        } else {
            rightScrollY = max(0, min(maxRightScrollY, rightScrollY - deltaYPt))
        }
    }

    // MARK: - Word-Wrap Card Layout

    private func ensureCardLayout(_ card: inout ChatStreamCard, maxWidth: Float) {
        let usable = max(maxWidth - 28, 160)
        if abs(card.layoutWidth - usable) < 0.5 && !card.placed.isEmpty { return }
        card.layoutWidth = usable
        card.placed.removeAll(keepingCapacity: true)
        card.pillRects.removeAll(keepingCapacity: true)

        var x: Float = 14
        var y: Float = 44
        let lineH: Float = 20.5

        for (ti, tok) in card.tokens.enumerated() {
            if tok.isNewline {
                x = 14
                y += lineH
                continue
            }
            let tw = atlas.measureWidth(tok.text, style: tok.style)
            let padX: Float = tok.isPill ? 4.5 : 0.0
            let isSpace = tok.text.trimmingCharacters(in: .whitespaces).isEmpty
            if !isSpace && x > 14 && (x + tw + padX * 2) > (14 + usable) {
                x = 14
                y += lineH
            }
            if isSpace && x == 14 { continue }
            if tok.isPill && !isSpace {
                x += padX
                card.pillRects.append((
                    rect: SIMD4<Float>(x - padX, y - 13.0, tw + padX * 2, 17.5),
                    tokenIndex: ti
                ))
            }
            var cx = x
            for sc in tok.text.unicodeScalars {
                let entry = atlas.entry(for: sc, style: tok.style)
                card.placed.append(PlacedGlyph(
                    scalar: sc,
                    style: tok.style,
                    colorKind: tok.colorKind,
                    x: cx,
                    y: y,
                    tokenIndex: ti
                ))
                cx += entry.advancePt
            }
            x = cx + (tok.isPill && !isSpace ? padX : 0)
        }
        card.contentHeight = y + 20
    }

    private func stepSpring(_ pos: inout Float, _ vel: inout Float, target: Float, k: Float = 320, c: Float = 28, dt: Float) {
        let r = cui3d_bridge_spring_step(pos, vel, target, k, c, dt)
        pos = r.pos
        vel = r.vel
    }

    // MARK: - Single-Command-Buffer 3-Pass Metal Render

    func encodeFrame(
        into rpd: MTLRenderPassDescriptor,
        commandBuffer cmd: MTLCommandBuffer,
        viewportPt: CGSize,
        dt rawDtInput: Float
    ) {
        let rawDt = max(min(rawDtInput, 0.05), 0.001)
        simClock += Double(rawDt)
        if !isMetalIdlePaused {
            let instFps = min(displayMaxFps, max(1.0, 1.0 / max(rawDt, 1.0 / max(displayMaxFps, 60.0))))
            smoothedFps = smoothedFps * 0.86 + instFps * 0.14
        }

        let vw = Float(max(viewportPt.width, 320))
        let vh = Float(max(viewportPt.height, 240))
        lastViewportPt = SIMD2<Float>(vw, vh)
        let dpr = Float(atlas.dpr)

        // Pull canonical theme colors from #authority Coax C11!
        let tg = cui3d_bridge_theme_globals(
            theme.rawValue,
            vw * dpr,
            vh * dpr,
            dpr,
            Float(simClock),
            rawDt,
            reducedMotion ? 1 : 0,
            voiceSpectrumLive ? 0.82 : 0.12
        )

        let cGround: SIMD4<Float>
        let cCard: SIMD4<Float>
        let cCardUser: SIMD4<Float>
        let cWell: SIMD4<Float>
        let cBtn: SIMD4<Float>
        let cBtnPrim: SIMD4<Float>
        let cBtnDanger = SIMD4<Float>(0.185, 0.045, 0.058, 0.94)
        let cInk = SIMD4<Float>(tg.ink_primary.x, tg.ink_primary.y, tg.ink_primary.z, 1.0)
        let cMuted = SIMD4<Float>(tg.ink_muted.x, tg.ink_muted.y, tg.ink_muted.z, 1.0)
        let baseAccent = SIMD4<Float>(tg.accent_tint.x, tg.accent_tint.y, tg.accent_tint.z, 1.0)
        let cAccent = activeDesktopJarvisAccentColor(base: baseAccent)
        let cIce: SIMD4<Float>
        let cOk = SIMD4<Float>(tg.sem_ok.x, tg.sem_ok.y, tg.sem_ok.z, 1.0)
        let cWarn = SIMD4<Float>(tg.sem_warn.x, tg.sem_warn.y, tg.sem_warn.z, 1.0)
        let cAlert = SIMD4<Float>(tg.sem_alert.x, tg.sem_alert.y, tg.sem_alert.z, 1.0)

        switch theme {
        case .psionic:
            cGround   = SIMD4<Float>(0.000, 0.000, 0.000, 1.00) // Obsidian #000000
            cCard     = SIMD4<Float>(0.043, 0.046, 0.054, 0.94) // Darklit #0B0C0E
            cCardUser = SIMD4<Float>(0.064, 0.068, 0.078, 0.95) // Elevated graphite #101114
            cWell     = SIMD4<Float>(0.018, 0.020, 0.024, 0.96) // Deep black well #050506
            cBtn      = SIMD4<Float>(0.066, 0.070, 0.080, 0.95) // Charcoal control #111214
            cBtnPrim  = SIMD4<Float>(0.046, 0.094, 0.136, 0.96) // Focused cyan-obsidian primary CTA
            cIce      = SIMD4<Float>(0.915, 0.935, 0.960, 1.00) // Crisp off-white ink
        case .darklit:
            cGround   = SIMD4<Float>(0.000, 0.000, 0.000, 1.00) // Pure #000000
            cCard     = SIMD4<Float>(0.042, 0.044, 0.049, 0.95)
            cCardUser = SIMD4<Float>(0.062, 0.065, 0.072, 0.96)
            cWell     = SIMD4<Float>(0.016, 0.017, 0.020, 0.96)
            cBtn      = SIMD4<Float>(0.062, 0.065, 0.072, 0.95)
            cBtnPrim  = SIMD4<Float>(0.088, 0.096, 0.112, 0.96)
            cIce      = SIMD4<Float>(0.930, 0.940, 0.955, 1.00)
        case .arcade:
            cGround   = SIMD4<Float>(0.028, 0.016, 0.058, 1.00)
            cCard     = SIMD4<Float>(0.062, 0.036, 0.118, 0.89)
            cCardUser = SIMD4<Float>(0.095, 0.055, 0.175, 0.92)
            cWell     = SIMD4<Float>(0.034, 0.020, 0.070, 0.92)
            cBtn      = SIMD4<Float>(0.088, 0.050, 0.160, 0.93)
            cBtnPrim  = SIMD4<Float>(0.155, 0.082, 0.255, 0.95)
            cIce      = SIMD4<Float>(0.960, 0.850, 0.990, 1.00)
        }

        func resolveTokenColor(_ kind: TokenColorKind) -> SIMD4<Float> {
            switch kind {
            case .ink: return cInk
            case .muted: return cMuted
            case .accent: return cAccent
            case .ice: return cIce
            case .ok: return cOk
            case .warn: return cWarn
            }
        }

        // Advance active streaming card tokens (demo mode) or check live Zeratul stream
        var anyStreaming = liveZeratulEnabled && (zeratulTurnStatus == "running" || zeratulItems.contains(where: { $0.isStreaming }))
        if !liveZeratulEnabled && !streamPaused {
            for i in cards.indices where cards[i].isStreaming {
                anyStreaming = true
                if simClock >= nextTokenAt {
                    let prev = cards[i].revealedTokens
                    if prev < cards[i].tokens.count {
                        cards[i].revealedTokens = prev + 1
                        cards[i].tokenTimes.append(simClock)
                        let tok = cards[i].tokens[prev]
                        let step: Double = tok.isNewline ? 0.055 : (tok.text.trimmingCharacters(in: .whitespaces).isEmpty ? 0.006 : 0.024)
                        nextTokenAt = simClock + step
                    } else {
                        cards[i].isStreaming = false
                    }
                }
            }
        }

        // Step Coax damped springs (critically damped k=260, c=32.5 -> smooth zero-overshoot expand/collapse)
        stepSpring(&diffExpandAnim, &diffExpandVel, target: diffExpanded ? 1.0 : 0.0, k: 260, c: 32.5, dt: rawDt)
        diffExpandAnim = min(1.0, max(0.0, diffExpandAnim))
        var anyZeratulSpringAnimating = false
        if liveZeratulEnabled {
            for i in zeratulItems.indices {
                let isCollapsible = (zeratulItems[i].kind == .thinking || zeratulItems[i].kind == .tool || zeratulItems[i].kind == .diff)
                let target: Float = (!isCollapsible || zeratulItems[i].expanded) ? 1.0 : 0.0
                if reducedMotion {
                    zeratulItems[i].expandAnim = target
                    zeratulItems[i].expandVel = 0
                } else if abs(zeratulItems[i].expandAnim - target) > 0.0005 || abs(zeratulItems[i].expandVel) > 0.0005 {
                    let sr = cui3d_bridge_spring_step(zeratulItems[i].expandAnim, zeratulItems[i].expandVel, target, 260, 32.5, rawDt)
                    zeratulItems[i].expandAnim = min(1.0, max(0.0, sr.pos))
                    zeratulItems[i].expandVel = sr.vel
                    anyZeratulSpringAnimating = true
                } else {
                    zeratulItems[i].expandAnim = target
                    zeratulItems[i].expandVel = 0
                }
                if zeratulItems[i].kind == .assistant {
                    let infoTarget: Float = zeratulItems[i].infoExpanded ? 1.0 : 0.0
                    if reducedMotion {
                        zeratulItems[i].infoExpandAnim = infoTarget
                        zeratulItems[i].infoExpandVel = 0
                    } else if abs(zeratulItems[i].infoExpandAnim - infoTarget) > 0.0005 || abs(zeratulItems[i].infoExpandVel) > 0.0005 {
                        let isr = cui3d_bridge_spring_step(zeratulItems[i].infoExpandAnim, zeratulItems[i].infoExpandVel, infoTarget, 260, 32.5, rawDt)
                        zeratulItems[i].infoExpandAnim = min(1.0, max(0.0, isr.pos))
                        zeratulItems[i].infoExpandVel = isr.vel
                        anyZeratulSpringAnimating = true
                    } else {
                        zeratulItems[i].infoExpandAnim = infoTarget
                        zeratulItems[i].infoExpandVel = 0
                    }
                }
            }
        }
        stepSpring(&pressReplay, &pressReplayV, target: pressReplayT, dt: rawDt)
        stepSpring(&pressPause, &pressPauseV, target: pressPauseT, dt: rawDt)
        stepSpring(&pressDemo, &pressDemoV, target: pressDemoT, dt: rawDt)
        stepSpring(&pressCopy, &pressCopyV, target: pressCopyT, dt: rawDt)
        stepSpring(&pressAllow, &pressAllowV, target: pressAllowT, dt: rawDt)
        stepSpring(&pressDeny, &pressDenyV, target: pressDenyT, dt: rawDt)
        stepSpring(&pressSend, &pressSendV, target: pressSendT, dt: rawDt)
        stepSpring(&pressLatest, &pressLatestV, target: pressLatestT, dt: rawDt)

        var copySweep: Float = 0
        if let ct = copiedAt {
            let dtc = Float(simClock - ct)
            if dtc < 0.45 { copySweep = dtc / 0.45 }
            if dtc < 1.65 {
                copyMorph = min(1.0, copyMorph + rawDt * 8.0)
            } else {
                copyMorph = max(0.0, copyMorph - rawDt * 6.0)
                if copyMorph <= 0.01 { copiedAt = nil; copyMorph = 0 }
            }
        }

        for b in 0..<16 {
            let phase = Float(simClock) * 5.4 + Float(b) * 0.62
            let tgt: Float = voiceSpectrumLive ? (0.30 + 0.62 * (0.5 + 0.5 * sin(phase))) : 0.0
            voiceBarsSmooth[b] += (tgt - voiceBarsSmooth[b]) * min(rawDt * 18.0, 1.0)
        }

        // Populate instance buffers directly
        let slabPtr = slabBuffer.contents().bindMemory(to: SlabInstance.self, capacity: maxSlabs)
        let glyphPtr = glyphBuffer.contents().bindMemory(to: GlyphInstance.self, capacity: maxGlyphs)
        var sCount = 0
        var gCount = 0
        hitRects.removeAll(keepingCapacity: true)
        hitOrder.removeAll(keepingCapacity: true)
        a11yItems.removeAll(keepingCapacity: true)

        @inline(__always) func pushSlab(
            x: Float, y: Float, w: Float, h: Float,
            clip: SIMD4<Float>,
            fill: SIMD4<Float>,
            accent: SIMD4<Float>,
            radius: Float = 14,
            bevel: Float = 0.85,
            press: Float = 0,
            kind: Float = 0,
            morph: Float = 0,
            sheen: Float = 0,
            border: Float = -1,
            ringProg: Float = 0.72
        ) {
            guard sCount < maxSlabs, clip.z > clip.x, clip.w > clip.y else { return }
            slabPtr[sCount] = SlabInstance(
                rect: SIMD4<Float>(x, y, w, h),
                clipRect: clip,
                fillColor: fill,
                accentColor: accent,
                params: SIMD4<Float>(radius, bevel, press, kind),
                extra: SIMD4<Float>(morph, sheen, border, ringProg)
            )
            sCount += 1
        }

        @inline(__always) func pushText(
            _ text: String,
            x: Float,
            baselineY: Float,
            style: Cui3dGlyphAtlas.Style,
            color: SIMD4<Float>,
            clip: SIMD4<Float>,
            yShiftPt: Float = 0
        ) {
            guard clip.z > clip.x, clip.w > clip.y else { return }
            let snappedBaseY = ((baselineY + yShiftPt) * dpr).rounded() / dpr
            var cx = x
            for sc in text.unicodeScalars {
                let e = atlas.entry(for: sc, style: style)
                if e.sizePt.x > 0 && gCount < maxGlyphs {
                    let gx = ((cx + e.bearingPt.x) * dpr).rounded() / dpr
                    let gy = snappedBaseY - e.bearingPt.y
                    glyphPtr[gCount] = GlyphInstance(
                        dstRect: SIMD4<Float>(gx, gy, e.sizePt.x, e.sizePt.y),
                        uvRect: e.uvRect,
                        color: color,
                        clipRect: clip
                    )
                    gCount += 1
                }
                cx += e.advancePt
            }
        }

        func registerHit(_ target: HitTarget, x: Float, y: Float, w: Float, h: Float, role: NSAccessibility.Role, label: String) {
            let r = CGRect(x: CGFloat(x), y: CGFloat(y), width: CGFloat(w), height: CGFloat(h))
            hitRects[target] = r
            hitOrder.append((target: target, rect: r))
            a11yItems.append(A11yMirrorItem(id: target.a11yId, role: role, label: label, framePt: r))
        }

        let fullClip = SIMD4<Float>(0, 0, vw, vh)

        if activeScreen == .onboarding {
            tickOnboarding(dt: rawDt)
            hitComposerInputRect = .zero
            hitComposerTextInnerRect = .zero
            renderOnboardingScreen(
                vw: vw,
                vh: vh,
                fullClip: fullClip,
                cAccent: cAccent,
                cIce: cIce,
                cInk: cInk,
                cMuted: cMuted,
                cOk: cOk,
                cWarn: cWarn,
                cBtn: cBtn,
                cBtnPrim: cBtnPrim,
                pushSlab: { x, y, w, h, clip, fill, accent, radius, bevel, press, kind, morph, sheen, border in
                    pushSlab(x: x, y: y, w: w, h: h, clip: clip, fill: fill, accent: accent, radius: radius, bevel: bevel, press: press, kind: kind, morph: morph, sheen: sheen, border: border)
                },
                pushText: { text, x, baselineY, style, color, clip in
                    pushText(text, x: x, baselineY: baselineY, style: style, color: color, clip: clip)
                },
                registerHit: { target, x, y, w, h, role, label in
                    registerHit(target, x: x, y: y, w: w, h: h, role: role, label: label)
                }
            )

            lastSlabCount = sCount
            lastGlyphCount = gCount

            var obGlobals = cui3d_bridge_theme_globals(
                theme.rawValue,
                vw * dpr,
                vh * dpr,
                dpr,
                Float(simClock),
                rawDt,
                reducedMotion ? 1 : 0,
                0.18
            )

            guard let enc = cmd.makeRenderCommandEncoder(descriptor: rpd) else { return }
            enc.label = "PsionicDesktopOnboarding3PassEncoder"
            // Lazily load onboarding backdrop PSO + JPEG texture only when `.onboarding` is rendered (#15119)
            ensureOnboardingResourcesLoaded()
            encodeCoax3PassFrame(
                enc: enc,
                globals: &obGlobals,
                useOnboardingBackdrop: true,
                slabCount: sCount,
                glyphCount: gCount
            )
            enc.endEncoding()
            computeStaticPauseEligibility()
            return
        }

        if activeScreen == .minimalChat {
            tickMinimalChat(dt: rawDt)
            renderMinimalChatScreen(
                vw: vw,
                vh: vh,
                dpr: dpr,
                fullClip: fullClip,
                cAccent: cAccent,
                cIce: cIce,
                cInk: cInk,
                cMuted: cMuted,
                cOk: cOk,
                cWarn: cWarn,
                cAlert: cAlert,
                cWell: cWell,
                cBtn: cBtn,
                cBtnPrim: cBtnPrim,
                pushSlab: { x, y, w, h, clip, fill, accent, radius, bevel, press, kind, morph, sheen, border, ringProg in
                    pushSlab(x: x, y: y, w: w, h: h, clip: clip, fill: fill, accent: accent, radius: radius, bevel: bevel, press: press, kind: kind, morph: morph, sheen: sheen, border: border, ringProg: ringProg)
                },
                pushText: { text, x, baselineY, style, color, clip, yShiftPt in
                    pushText(text, x: x, baselineY: baselineY, style: style, color: color, clip: clip, yShiftPt: yShiftPt)
                },
                registerHit: { target, x, y, w, h, role, label in
                    registerHit(target, x: x, y: y, w: w, h: h, role: role, label: label)
                }
            )

            lastSlabCount = sCount
            lastGlyphCount = gCount

            var mcGlobals = cui3d_bridge_theme_globals(
                theme.rawValue,
                vw * dpr,
                vh * dpr,
                dpr,
                Float(simClock),
                rawDt,
                reducedMotion ? 1 : 0,
                0.06
            )
            if theme == .psionic {
                let unnPal = cui3d_desktop_bridge_palette(CUI3D_CORE_THEME_PSIONIC_UNN)
                mcGlobals.canvas_ground = cui3d_v4_t(x: unnPal.window.x, y: unnPal.window.y, z: unnPal.window.z, w: unnPal.window.w)
            }

            guard let enc = cmd.makeRenderCommandEncoder(descriptor: rpd) else { return }
            enc.label = "PsionicDesktopMinimalChat3PassEncoder"
            encodeCoax3PassFrame(
                enc: enc,
                globals: &mcGlobals,
                useOnboardingBackdrop: false,
                slabCount: sCount,
                glyphCount: gCount
            )
            enc.endEncoding()
            computeStaticPauseEligibility()
            return
        }

        if !liveZeratulEnabled {
            ensureWorkbenchStreamSeeded()
        }

        let headerH: Float = 56
        let composerBarH: Float = 62
        let composerTop = vh - composerBarH
        let jarvisDockH = currentDesktopJarvisDockHeightPt
        let bodyTop = headerH + 12
        let bodyBottom = composerTop - 10 - jarvisDockH
        let bodyH = max(bodyBottom - bodyTop, 160)

        let twoCol = vw >= 940 && (!liveZeratulEnabled || showRightSidebar)
        let outerPad: Float = 20
        let colGap: Float = 16
        let leftColX = outerPad
        let splitFrac: Float = liveZeratulEnabled ? 0.66 : 0.54
        let leftColW = twoCol ? floor((vw - outerPad * 2 - colGap) * splitFrac) : (vw - outerPad * 2)
        let rightColX = twoCol ? (leftColX + leftColW + colGap) : outerPad
        let rightColW = twoCol ? (vw - outerPad - rightColX) : leftColW

        let leftClip = SIMD4<Float>(leftColX - 8, bodyTop - 4, leftColX + leftColW + 8, bodyBottom + 4)
        let rightClip = SIMD4<Float>(rightColX - 8, bodyTop - 4, rightColX + rightColW + 8, bodyBottom + 4)

        let gap: Float = 12
        if liveZeratulEnabled {
            // =========================================================================
            // LIVE LOCAL ZERATUL WORKBENCH (Real PsionicDaemonServer + Qwen4 + Zealot)
            // =========================================================================
            let zHeroH: Float = 104
            let lockCardH: Float = lockConflictPrompt != nil ? 116 : 0
            let starterH: Float = zeratulItems.isEmpty ? 96 : 0
            let approvalCardH: Float = 114
            for i in zeratulItems.indices {
                ensureZeratulItemLayout(&zeratulItems[i], maxWidth: leftColW)
            }

            let fenwickSlots = max(64, zeratulItems.count + liveApprovals.count + 10)
            var fenwickTree = [Int64](repeating: 0, count: fenwickSlots)
            var fenwickHeights = [Int64](repeating: 0, count: fenwickSlots)
            cui3d_bridge_zeratul_fenwick_clear(&fenwickTree, fenwickTree.count, &fenwickHeights, fenwickHeights.count)

            var fIdx: Int64 = 1
            cui3d_bridge_zeratul_fenwick_set_height(&fenwickTree, fenwickTree.count, &fenwickHeights, fenwickHeights.count, fIdx, Int64(ceil(zHeroH + gap)))
            if lockCardH > 0 {
                fIdx += 1
                cui3d_bridge_zeratul_fenwick_set_height(&fenwickTree, fenwickTree.count, &fenwickHeights, fenwickHeights.count, fIdx, Int64(ceil(lockCardH + gap)))
            }
            if starterH > 0 {
                fIdx += 1
                cui3d_bridge_zeratul_fenwick_set_height(&fenwickTree, fenwickTree.count, &fenwickHeights, fenwickHeights.count, fIdx, Int64(ceil(starterH + gap)))
            }
            for item in zeratulItems {
                fIdx += 1
                cui3d_bridge_zeratul_fenwick_set_height(&fenwickTree, fenwickTree.count, &fenwickHeights, fenwickHeights.count, fIdx, Int64(ceil(item.contentHeight + gap)))
            }
            for _ in liveApprovals {
                fIdx += 1
                cui3d_bridge_zeratul_fenwick_set_height(&fenwickTree, fenwickTree.count, &fenwickHeights, fenwickHeights.count, fIdx, Int64(ceil(approvalCardH + gap)))
            }
            let totalLeftH = cui3d_bridge_zeratul_fenwick_prefix(&fenwickTree, fenwickTree.count, fIdx, fIdx)
            lastFenwickTotalPt = totalLeftH
            maxScrollY = max(0, Float(totalLeftH) - bodyH)

            if scrollToBottomActive || (isFollowingTail && anyStreaming) {
                if scrollY > maxScrollY {
                    // When a collapsible Reasoning card shrinks maxScrollY, stay firmly anchored to bottom without bouncing
                    scrollY = maxScrollY
                } else {
                    let diff = maxScrollY - scrollY
                    if abs(diff) < 0.5 {
                        scrollY = maxScrollY
                        if !anyZeratulSpringAnimating {
                            scrollToBottomActive = false
                        }
                    } else {
                        scrollY += diff * min(rawDt * 14.0, 1.0)
                    }
                }
            } else {
                scrollY = max(0, min(maxScrollY, scrollY))
            }

            var leftY = bodyTop - scrollY

            // 1. Live Zeratul Session Status Card
            let zTop = leftY
            leftY += zHeroH + gap
            if zTop + zHeroH >= leftClip.y && zTop <= leftClip.w {
                let statusCol: SIMD4<Float> =
                    zeratulTurnStatus == "running" ? cAccent :
                    zeratulTurnStatus == "waiting_approval" ? cWarn :
                    zeratulTurnStatus == "error" ? cAlert :
                    (stackStatus.daemonConnected ? cOk : cWarn)
                pushSlab(
                    x: leftColX, y: zTop, w: leftColW, h: zHeroH,
                    clip: leftClip, fill: cCard, accent: statusCol,
                    radius: 15, bevel: 0.95, kind: 0, border: zeratulTurnStatus == "running" ? 0.62 : 0.36
                )
                pushSlab(
                    x: leftColX + 14, y: zTop + 14, w: 15, h: 15,
                    clip: leftClip, fill: cWell, accent: statusCol,
                    kind: 3, morph: Float(simClock) * (zeratulTurnStatus == "running" ? 4.2 : 0.0),
                    ringProg: zeratulTurnStatus == "running" ? 0.64 : 1.0
                )
                let clippedTitle = String(activeSessionTitle.prefix(46))
                pushText(clippedTitle, x: leftColX + 35, baselineY: zTop + 26.5, style: .sansBold, color: cInk, clip: leftClip)

                // Right-aligned session controls: + New (and Stop when running)
                var ctrlX = leftColX + leftColW - 14
                let newLabel = "+ New"
                let newW = atlas.measureWidth(newLabel, style: .sansSmall) + 20
                ctrlX -= newW
                let hovNew: Float = hoveredHit == .newSessionButton ? 0.25 : 0
                pushSlab(x: ctrlX, y: zTop + 10, w: newW, h: 24, clip: leftClip, fill: cBtnPrim, accent: cAccent, radius: 7, press: hovNew, kind: 2, border: 0.52)
                pushText(newLabel, x: ctrlX + 10, baselineY: zTop + 26, style: .sansSmall, color: cIce, clip: leftClip)
                registerHit(.newSessionButton, x: ctrlX, y: zTop + 10, w: newW, h: 24, role: .button, label: "New Zeratul session")

                if zeratulTurnStatus == "running" {
                    let stopLabel = "Stop"
                    let stopW = atlas.measureWidth(stopLabel, style: .sansSmall) + 20
                    ctrlX -= (stopW + 8)
                    let hovStop: Float = hoveredHit == .stopTurnButton ? 0.25 : 0
                    pushSlab(x: ctrlX, y: zTop + 10, w: stopW, h: 24, clip: leftClip, fill: cBtnDanger, accent: cAlert, radius: 7, press: hovStop, kind: 2, border: 0.62)
                    pushText(stopLabel, x: ctrlX + 10, baselineY: zTop + 26, style: .sansSmall, color: cAlert, clip: leftClip)
                    registerHit(.stopTurnButton, x: ctrlX, y: zTop + 10, w: stopW, h: 24, role: .button, label: "Stop active turn")
                }

                // Live Local + Cloud Fallback Stack Pills
                let isCloudFallback = activeSessionProvider == "openagents" || activeSessionModel.hasPrefix("openagents/")
                let daemonPortStr: String = {
                    if let urlObj = URL(string: stackStatus.daemonUrl), let p = urlObj.port {
                        return "Daemon :\(p)"
                    }
                    return stackStatus.daemonConnected ? "Daemon Live" : "Daemon Offline"
                }()
                let qwenLabel: String
                let qwenCol: SIMD4<Float>
                if isCloudFallback {
                    qwenLabel = activeSessionModel.contains("confidential") ? "Cloud PQ4A (TEE)" : "Cloud PQ4A"
                    qwenCol = cAccent
                } else if stackStatus.qwen4Contested {
                    qwenLabel = "PQ4A :8093 Busy → Cloud"
                    qwenCol = cWarn
                } else if stackStatus.qwen4WarmOn8093 {
                    qwenLabel = "Qwen4 :8093 Warm"
                    qwenCol = cOk
                } else {
                    qwenLabel = "Qwen4 :8093"
                    qwenCol = cMuted
                }
                let zealotLabel = stackStatus.zealotGateReadyOn8094
                    ? "Zealot :8094 (\(stackStatus.zealotCartridgeCount))"
                    : "Zealot :8094"
                let dragoonCount = (stackStatus.dragoonCompactLoaded ? 1 : 0) + (stackStatus.dragoonApplyLoaded ? 1 : 0)
                let dragoonLabel = stackStatus.dragoonReadyOn8095
                    ? "Dragoon :8095 (\(dragoonCount))"
                    : "Dragoon :8095"
                let cwdShort = (workspaceCwd as NSString).lastPathComponent
                let stackBadges: [(String, SIMD4<Float>)] = [
                    (activeSessionModel.replacingOccurrences(of: "openagents/", with: ""), cAccent),
                    (daemonPortStr, stackStatus.daemonConnected ? cOk : cWarn),
                    (qwenLabel, qwenCol),
                    (zealotLabel, stackStatus.zealotGateReadyOn8094 ? cOk : cMuted),
                    (dragoonLabel, stackStatus.dragoonReadyOn8095 ? cOk : cMuted),
                    (cwdShort.isEmpty ? "workspace" : cwdShort, cIce)
                ]
                var px = leftColX + 14
                for (text, col) in stackBadges {
                    let pw = atlas.measureWidth(text, style: .monoStat) + 14
                    if px + pw < leftColX + leftColW - 14 {
                        pushSlab(x: px, y: zTop + 42, w: pw, h: 20, clip: leftClip, fill: cWell, accent: col, radius: 6, kind: 6, border: 0.34)
                        pushText(text, x: px + 7, baselineY: zTop + 55.5, style: .monoStat, color: col, clip: leftClip)
                        px += pw + 7
                    }
                }

                let activityLine: String
                if !zeratulActivity.isEmpty {
                    activityLine = zeratulActivity
                } else if !stackStatus.lastSystemOneSummary.isEmpty {
                    let s1 = stackStatus.lastSystemOneSummary
                    activityLine = s1.hasPrefix("S1") ? s1 : "S1 · \(s1)"
                } else if let sid = activeSessionId {
                    activityLine = "Connected · \(sid) · \(workspaceCwd)"
                } else {
                    activityLine = "Ready · Local Metal Zeratul (`psionic/zeratul`)"
                }
                pushText(String(activityLine.prefix(96)), x: leftColX + 14, baselineY: zTop + 86, style: .monoStat, color: zeratulTurnStatus == "running" ? cIce : cMuted, clip: leftClip)
            }

            // 1b. Interactive Metal GPU Lock Conflict Prompt (never interferes with running benchmark without consent)
            if let conflict = lockConflictPrompt, lockCardH > 0 {
                let cTop = leftY
                leftY += lockCardH + gap
                if cTop + lockCardH >= leftClip.y && cTop <= leftClip.w {
                    pushSlab(x: leftColX, y: cTop, w: leftColW, h: lockCardH, clip: leftClip, fill: cCard, accent: cWarn, radius: 15, bevel: 0.92, kind: 0, border: 0.62)
                    pushSlab(x: leftColX + 14, y: cTop + 14, w: 14, h: 14, clip: leftClip, fill: cWell, accent: cWarn, kind: 3, morph: Float(simClock) * 2.4, ringProg: 0.68)
                    pushText("Another Local Metal Process Is Running", x: leftColX + 34, baselineY: cTop + 25.5, style: .sansBold, color: cInk, clip: leftClip)

                    let holderTag = conflict.holderPid > 0 ? "pid \(conflict.holderPid) (\(conflict.holderCmd))" : conflict.holderCmd
                    let detailLine = conflict.inProgress
                        ? conflict.progressLabel
                        : "\(holderTag) holds Metal GPU (\(conflict.reason)). Keep it untouched or take over:"
                    pushText(String(detailLine.prefix(96)), x: leftColX + 14, baselineY: cTop + 50, style: .sansSmall, color: cMuted, clip: leftClip)

                    let by = cTop + 68
                    let btnGap: Float = 10
                    let bw = (leftColW - 28 - btnGap * 2) / 3.0

                    let hovCloud: Float = hoveredHit == .lockUseCloud ? 0.25 : 0
                    pushSlab(x: leftColX + 14, y: by, w: bw, h: 32, clip: leftClip, fill: cBtnPrim, accent: cAccent, radius: 9, press: hovCloud, kind: 2, border: 0.64)
                    let lblCloud = "Use Cloud PQ4A"
                    pushText(lblCloud, x: leftColX + 14 + (bw - atlas.measureWidth(lblCloud, style: .sansSmall)) * 0.5, baselineY: by + 20.5, style: .sansSmall, color: cIce, clip: leftClip)
                    registerHit(.lockUseCloud, x: leftColX + 14, y: by, w: bw, h: 32, role: .button, label: "Use Cloud PQ4A without disturbing benchmark")

                    let waitX = leftColX + 14 + bw + btnGap
                    let hovWait: Float = hoveredHit == .lockWaitLocal ? 0.25 : 0
                    pushSlab(x: waitX, y: by, w: bw, h: 32, clip: leftClip, fill: cBtn, accent: cOk, radius: 9, press: hovWait, kind: 2, border: 0.46)
                    let lblWait = "Wait for Local"
                    pushText(lblWait, x: waitX + (bw - atlas.measureWidth(lblWait, style: .sansSmall)) * 0.5, baselineY: by + 20.5, style: .sansSmall, color: cOk, clip: leftClip)
                    registerHit(.lockWaitLocal, x: waitX, y: by, w: bw, h: 32, role: .button, label: "Wait for running Metal process to finish")

                    let takeX = waitX + bw + btnGap
                    let hovTake: Float = hoveredHit == .lockTakeOver ? 0.25 : 0
                    pushSlab(x: takeX, y: by, w: bw, h: 32, clip: leftClip, fill: cBtnDanger, accent: cAlert, radius: 9, press: hovTake, kind: 2, border: 0.58)
                    let lblTake = conflict.inProgress ? "Taking over..." : "Take Over Lock"
                    pushText(lblTake, x: takeX + (bw - atlas.measureWidth(lblTake, style: .sansSmall)) * 0.5, baselineY: by + 20.5, style: .sansSmall, color: cAlert, clip: leftClip)
                    registerHit(.lockTakeOver, x: takeX, y: by, w: bw, h: 32, role: .button, label: "Stop conflicting Metal process and take over lock")
                }
            }

            // 2. Starter Quick-Prompts Card when transcript is empty
            if starterH > 0 {
                let sTop = leftY
                leftY += starterH + gap
                if sTop + starterH >= leftClip.y && sTop <= leftClip.w {
                    pushSlab(x: leftColX, y: sTop, w: leftColW, h: starterH, clip: leftClip, fill: cCard, accent: cAccent, radius: 15, bevel: 0.85, kind: 0, border: 0.28)
                    pushText("Local Zeratul is warm — type a prompt below or click a quick probe:", x: leftColX + 14, baselineY: sTop + 26, style: .sansBody, color: cInk, clip: leftClip)
                    var chipX = leftColX + 14
                    let chipY = sTop + 46
                    for (pi, sp) in Self.starterPrompts.enumerated() {
                        let cw = atlas.measureWidth(sp.label, style: .sansSmall) + 22
                        if chipX + cw < leftColX + leftColW - 14 {
                            let target = HitTarget.starterPrompt(pi)
                            let hov: Float = hoveredHit == target ? 0.28 : 0
                            pushSlab(x: chipX, y: chipY, w: cw, h: 30, clip: leftClip, fill: cBtn, accent: cAccent, radius: 9, press: hov, kind: 2, border: 0.44)
                            pushText(sp.label, x: chipX + 11, baselineY: chipY + 19.5, style: .sansSmall, color: cIce, clip: leftClip)
                            registerHit(target, x: chipX, y: chipY, w: cw, h: 30, role: .button, label: sp.label)
                            chipX += cw + 10
                        }
                    }
                }
            }

            // 3. Live Transcript Cards (User / Thinking / Assistant / Tool Burst / Diff / Error)
            for idx in zeratulItems.indices {
                let item = zeratulItems[idx]
                let ch = item.contentHeight
                let cardTop = leftY
                leftY += ch + gap
                if cardTop + ch < leftClip.y - 20 || cardTop > leftClip.w + 20 { continue }

                let cardFill: SIMD4<Float> = item.kind == .user ? cCardUser : cCard
                let cardAccent: SIMD4<Float> = {
                    switch item.kind {
                    case .user: return cIce
                    case .thinking: return cMuted
                    case .assistant: return cAccent
                    case .tool: return item.toolStatus == "error" ? cAlert : (item.toolStatus == "running" ? cAccent : cOk)
                    case .diff: return cOk
                    case .error: return cAlert
                    }
                }()

                let isCollapsible = (item.kind == .thinking || item.kind == .tool || item.kind == .diff)
                let animClamped = min(1.0, max(0.0, item.expandAnim))
                let baseBorder: Float = item.isStreaming ? 0.58 : (item.kind == .error ? 0.52 : (isCollapsible ? (0.24 + 0.16 * animClamped) : 0.26))

                pushSlab(
                    x: leftColX, y: cardTop, w: leftColW, h: ch,
                    clip: leftClip, fill: cardFill, accent: cardAccent,
                    radius: 14, bevel: 0.88, kind: 0,
                    border: baseBorder
                )

                // Status ring & header
                if item.kind != .user {
                    let isSpinning = item.isStreaming || (item.kind == .tool && item.toolStatus == "running")
                    pushSlab(
                        x: leftColX + 12, y: cardTop + 12, w: 14, h: 14,
                        clip: leftClip, fill: cWell, accent: cardAccent,
                        kind: 3, morph: Float(simClock) * (isSpinning ? 4.4 : 0.0),
                        ringProg: isSpinning ? 0.62 : 1.0
                    )
                }
                let headerTitleX = leftColX + (item.kind == .user ? 14 : 32)
                pushText(
                    String(item.title.prefix(64)),
                    x: headerTitleX,
                    baselineY: cardTop + 23,
                    style: (item.kind == .tool || item.kind == .diff) ? .sansBold : .sansSmall,
                    color: item.kind == .user ? cIce : (item.kind == .error ? cAlert : cInk),
                    clip: leftClip
                )

                // Collapsible toggle for thinking / tool / diff
                if item.kind == .thinking || item.kind == .tool || item.kind == .diff {
                    let badgeText: String
                    if item.kind == .diff {
                        badgeText = "+\(item.diffAdded) -\(item.diffRemoved)  \(item.expanded ? "[-]" : "[+]")"
                    } else if item.kind == .tool && item.burstCount > 1 {
                        badgeText = "\(item.burstCount) calls  \(item.expanded ? "[-]" : "[+]")"
                    } else {
                        badgeText = item.expanded ? "[-]" : "[+]"
                    }
                    let bw = atlas.measureWidth(badgeText, style: .monoStat)
                    pushText(badgeText, x: leftColX + leftColW - 14 - bw, baselineY: cardTop + 23, style: .monoStat, color: cardAccent, clip: leftClip)
                    registerHit(.zeratulToggle(idx), x: leftColX, y: cardTop, w: leftColW, h: 38, role: .button, label: "Toggle \(item.title)")
                } else if item.kind == .assistant && !item.text.isEmpty {
                    let copiedRecently = item.copiedAt.map { simClock - $0 < 1.5 } ?? false
                    let cLabel = copiedRecently ? "Copied" : "Copy"
                    let cw: Float = 56
                    let cx = leftColX + leftColW - 12 - cw

                    // Collapsible per-message Info toggle (hidden by default; click Info pill or assistant header bar)
                    let infoW: Float = 52
                    let infoX = cx - 8 - infoW
                    let hovI: Float = (activeHit == .zeratulInfo(idx)) ? 0.55 : (hoveredHit == .zeratulInfo(idx) ? 0.28 : 0)
                    let infoOpen = item.infoExpanded
                    pushSlab(
                        x: infoX, y: cardTop + 7, w: infoW, h: 24,
                        clip: leftClip,
                        fill: infoOpen ? cBtnPrim : cBtn,
                        accent: cAccent,
                        radius: 6,
                        press: max(infoOpen ? 0.30 : 0, hovI),
                        kind: 2,
                        border: infoOpen ? 0.72 : (hovI > 0 ? 0.55 : 0.32)
                    )
                    let infoLbl = "Info"
                    pushText(
                        infoLbl,
                        x: infoX + (infoW - atlas.measureWidth(infoLbl, style: .monoStat)) * 0.5,
                        baselineY: cardTop + 22.5,
                        style: .monoStat,
                        color: (infoOpen || hovI > 0) ? cIce : cMuted,
                        clip: leftClip
                    )
                    // Register full header bar (left of Copy) + Info pill as Info toggle, then Copy on top!
                    registerHit(.zeratulInfo(idx), x: leftColX, y: cardTop, w: max(infoW, cx - leftColX - 4), h: 36, role: .button, label: "Toggle message info metadata")

                    let hovC: Float = (activeHit == .zeratulCopy(idx)) ? 0.55 : (hoveredHit == .zeratulCopy(idx) ? 0.25 : 0)
                    pushSlab(x: cx, y: cardTop + 7, w: cw, h: 24, clip: leftClip, fill: cBtn, accent: copiedRecently ? cOk : cAccent, radius: 6, press: hovC, kind: 2, border: copiedRecently ? 0.65 : 0.34)
                    pushText(cLabel, x: cx + (cw - atlas.measureWidth(cLabel, style: .monoStat)) * 0.5, baselineY: cardTop + 22.5, style: .monoStat, color: copiedRecently ? cOk : cMuted, clip: leftClip)
                    registerHit(.zeratulCopy(idx), x: cx, y: cardTop + 7, w: cw, h: 24, role: .button, label: "Copy assistant response")
                }

                // Body content (spring-clipped & opacity-faded for collapsible Reasoning/Tool/Diff cards)
                if item.kind == .diff {
                    if item.expandAnim > 0.08 {
                        let da = min(1.0, max(0.0, (item.expandAnim - 0.08) / 0.92))
                        let slideY: Float = reducedMotion ? 0.0 : (1.0 - animClamped) * -6.0
                        let lines = item.text.split(separator: "\n", omittingEmptySubsequences: false).prefix(14)
                        let wellH = Float(max(lines.count, 1)) * 17.5 + 14
                        let wellClip = SIMD4<Float>(
                            max(leftClip.x, leftColX + 12),
                            max(leftClip.y, cardTop + 38),
                            min(leftClip.z, leftColX + leftColW - 12),
                            min(leftClip.w, cardTop + ch - 8)
                        )
                        if wellClip.w > wellClip.y + 2 {
                            pushSlab(x: leftColX + 12, y: cardTop + 40 + slideY, w: leftColW - 24, h: wellH, clip: wellClip, fill: SIMD4<Float>(cWell.x, cWell.y, cWell.z, cWell.w * da), accent: cOk, radius: 9, kind: 1, border: 0.22 * da)
                            for (li, rawLn) in lines.enumerated() {
                                let ln = String(rawLn)
                                let ly = cardTop + 48 + Float(li) * 17.5 + slideY
                                let isAdd = ln.hasPrefix("+") && !ln.hasPrefix("+++")
                                let isDel = ln.hasPrefix("-") && !ln.hasPrefix("---")
                                let rowCol = isAdd ? cOk : (isDel ? cAlert : cMuted)
                                if isAdd || isDel {
                                    let bg = isAdd ? SIMD4<Float>(0.05, 0.20, 0.10, 0.52 * da) : SIMD4<Float>(0.24, 0.05, 0.06, 0.52 * da)
                                    pushSlab(x: leftColX + 16, y: ly - 2.5, w: leftColW - 32, h: 16, clip: wellClip, fill: bg, accent: rowCol, radius: 3, kind: 6, border: 0)
                                    pushSlab(x: leftColX + 16, y: ly - 2.5, w: 2.5, h: 16, clip: wellClip, fill: SIMD4<Float>(rowCol.x, rowCol.y, rowCol.z, rowCol.w * da), accent: rowCol, radius: 1, kind: 6, border: 0)
                                }
                                pushText(ln, x: leftColX + 24, baselineY: ly + 9.5, style: .monoStat, color: SIMD4<Float>(rowCol.x, rowCol.y, rowCol.z, rowCol.w * da), clip: wellClip)
                            }
                        }
                    }
                } else if !isCollapsible || item.expandAnim > 0.06 {
                    let revealAlpha: Float = isCollapsible ? min(1.0, max(0.0, (item.expandAnim - 0.06) / 0.94)) : 1.0
                    let slideY: Float = (isCollapsible && !reducedMotion) ? (1.0 - animClamped) * -6.0 : 0.0
                    let bodyClip: SIMD4<Float> = isCollapsible
                        ? SIMD4<Float>(
                            max(leftClip.x, leftColX + 8),
                            max(leftClip.y, cardTop + 34),
                            min(leftClip.z, leftColX + leftColW - 8),
                            min(leftClip.w, cardTop + ch - 6)
                        )
                        : leftClip

                    if !isCollapsible || bodyClip.w > bodyClip.y + 2 {
                        if item.kind == .thinking {
                            let railH = max(0, ch - 46)
                            if railH > 4 {
                                pushSlab(
                                    x: leftColX + 15, y: cardTop + 36, w: 2.0, h: railH,
                                    clip: bodyClip,
                                    fill: SIMD4<Float>(cAccent.x, cAccent.y, cAccent.z, (item.isStreaming ? 0.72 : 0.36) * revealAlpha),
                                    accent: cAccent, radius: 1.0, kind: 6, border: 0
                                )
                            }
                        } else if item.kind == .tool {
                            pushSlab(
                                x: leftColX + 12, y: cardTop + 35, w: leftColW - 24, h: 1.0,
                                clip: bodyClip,
                                fill: SIMD4<Float>(cAccent.x, cAccent.y, cAccent.z, 0.18 * revealAlpha),
                                accent: cAccent, radius: 0, kind: 6, border: 0
                            )
                        }

                        emitGpuMarkdownTableSlabs(
                            item.tableDecorRects,
                            offsetX: leftColX,
                            offsetY: cardTop + slideY,
                            clip: bodyClip,
                            cAccent: cAccent,
                            alphaForToken: { tokIdx in
                                let arr = tokIdx < item.tokenArrivalTimes.count ? item.tokenArrivalTimes[tokIdx] : 0
                                let arrMs = Float(max(0, (simClock - arr) * 1000.0))
                                return cui3d_bridge_stream_token_alpha(arrMs) * revealAlpha
                            },
                            pushSlab: { x, y, w, h, clip, fill, accent, radius, bevel, press, kind, morph, sheen, border, ringProg in
                                pushSlab(x: x, y: y, w: w, h: h, clip: clip, fill: fill, accent: accent, radius: radius, bevel: bevel, press: press, kind: kind, morph: morph, sheen: sheen, border: border, ringProg: ringProg)
                            }
                        )

                        for pr in item.pillRects {
                            let arr = pr.tokenIndex < item.tokenArrivalTimes.count ? item.tokenArrivalTimes[pr.tokenIndex] : 0
                            let arrMs = Float(max(0, (simClock - arr) * 1000.0))
                            let a = cui3d_bridge_stream_token_alpha(arrMs) * revealAlpha
                            let pf = PureGpuTableTheme.codePillFill
                            let pa = PureGpuTableTheme.codePillAccent
                            pushSlab(
                                x: leftColX + pr.rect.x, y: cardTop + pr.rect.y + slideY, w: pr.rect.z, h: pr.rect.w,
                                clip: bodyClip,
                                fill: SIMD4<Float>(pf.x, pf.y, pf.z, pf.w * a),
                                accent: SIMD4<Float>(pa.x, pa.y, pa.z, a),
                                radius: PureGpuTableTheme.codePillRadius, kind: 6, border: PureGpuTableTheme.codePillBorder * a
                            )
                        }
                        var cursorX: Float = leftColX + 14
                        var cursorY: Float = cardTop + 44 + slideY
                        for pg in item.placed {
                            let e = atlas.entry(for: pg.scalar, style: pg.style)
                            let arr = pg.tokenIndex < item.tokenArrivalTimes.count ? item.tokenArrivalTimes[pg.tokenIndex] : 0
                            let arrMs = Float(max(0, (simClock - arr) * 1000.0))
                            let alpha = cui3d_bridge_stream_token_alpha(arrMs) * revealAlpha
                            let liftPt = reducedMotion ? 0.0 : cui3d_bridge_stream_token_lift_pt(arrMs, dpr)
                            let baseCol = resolveTokenColor(pg.colorKind)
                            let snappedBaseY = ((cardTop + pg.y + slideY + liftPt) * dpr).rounded() / dpr
                            let gx = ((leftColX + pg.x + e.bearingPt.x) * dpr).rounded() / dpr
                            let gy = snappedBaseY - e.bearingPt.y
                            if e.sizePt.x > 0 && gCount < maxGlyphs {
                                glyphPtr[gCount] = GlyphInstance(
                                    dstRect: SIMD4<Float>(gx, gy, e.sizePt.x, e.sizePt.y),
                                    uvRect: e.uvRect,
                                    color: SIMD4<Float>(baseCol.x, baseCol.y, baseCol.z, baseCol.w * alpha),
                                    clipRect: bodyClip
                                )
                                gCount += 1
                            }
                            cursorX = leftColX + pg.x + e.advancePt
                            cursorY = snappedBaseY
                        }
                        if item.isStreaming {
                            let pulse = 0.55 + 0.45 * sin(Float(simClock) * 9.0)
                            pushSlab(
                                x: cursorX + 1.5, y: cursorY - 12.5, w: 3.0, h: 15.5,
                                clip: bodyClip,
                                fill: SIMD4<Float>(cAccent.x, cAccent.y, cAccent.z, pulse * revealAlpha),
                                accent: cIce, radius: 1.5, kind: 6, border: 0.0
                            )
                        }

                        // Per-message collapsible Info metadata drawer (TTFT, tok/s, tokens, model — hidden by default)
                        if item.kind == .assistant && item.infoExpandAnim > 0.04 {
                            let ia = min(1.0, max(0.0, (item.infoExpandAnim - 0.04) / 0.96))
                            let infoH: Float = 26
                            let infoY = cardTop + ch - infoH - 8
                            let infoClip = SIMD4<Float>(
                                max(leftClip.x, leftColX + 12),
                                max(leftClip.y, cardTop + item.expandedContentHeight - 6),
                                min(leftClip.z, leftColX + leftColW - 12),
                                min(leftClip.w, cardTop + ch - 6)
                            )
                            if infoClip.w > infoClip.y + 2 {
                                pushSlab(
                                    x: leftColX + 12, y: infoY, w: leftColW - 24, h: infoH,
                                    clip: infoClip,
                                    fill: SIMD4<Float>(cWell.x, cWell.y, cWell.z, cWell.w * ia),
                                    accent: cAccent,
                                    radius: 7, kind: 1, border: 0.28 * ia
                                )
                                let metaLine = item.metrics.formattedSummary()
                                pushText(
                                    String(metaLine.prefix(112)),
                                    x: leftColX + 22,
                                    baselineY: infoY + 16.5,
                                    style: .monoStat,
                                    color: SIMD4<Float>(cIce.x, cIce.y, cIce.z, 0.90 * ia),
                                    clip: infoClip
                                )
                            }
                        }
                    }
                }
            }

            // 4. Inline Live #authority Approval Cards (if session is in Ask/Auto-edit mode)
            for (ai, appr) in liveApprovals.enumerated() {
                let aTop = leftY
                leftY += approvalCardH + gap
                if aTop + approvalCardH < leftClip.y - 20 || aTop > leftClip.w + 20 { continue }
                pushSlab(x: leftColX, y: aTop, w: leftColW, h: approvalCardH, clip: leftClip, fill: cCard, accent: cWarn, radius: 15, bevel: 0.9, kind: 0, border: 0.56)
                pushSlab(x: leftColX + 12, y: aTop + 12, w: 14, h: 14, clip: leftClip, fill: cWell, accent: cWarn, kind: 3, morph: Float(simClock) * 2.5, ringProg: 0.68)
                pushText("Approval Required · \(appr.toolName)", x: leftColX + 32, baselineY: aTop + 23.5, style: .sansBold, color: cInk, clip: leftClip)
                pushSlab(x: leftColX + 12, y: aTop + 34, w: leftColW - 24, h: 28, clip: leftClip, fill: cWell, accent: cWarn, radius: 8, kind: 1, border: 0.24)
                let preview = appr.command.isEmpty ? appr.summary : appr.command
                pushText(String(preview.prefix(88)), x: leftColX + 20, baselineY: aTop + 52, style: .monoStat, color: cIce, clip: leftClip)

                let by = aTop + 70
                let bw = (leftColW - 34) * 0.5
                let hovA: Float = hoveredHit == .liveApprove(ai) ? 0.25 : 0
                pushSlab(x: leftColX + 12, y: by, w: bw, h: 31, clip: leftClip, fill: cBtnPrim, accent: cOk, radius: 9, press: hovA, kind: 2, border: 0.62)
                pushText("Allow", x: leftColX + 12 + (bw - atlas.measureWidth("Allow", style: .sansButton)) * 0.5, baselineY: by + 20, style: .sansButton, color: cOk, clip: leftClip)
                registerHit(.liveApprove(ai), x: leftColX + 12, y: by, w: bw, h: 31, role: .button, label: "Allow \(appr.toolName)")

                let dx = leftColX + 22 + bw
                let hovD: Float = hoveredHit == .liveDeny(ai) ? 0.25 : 0
                pushSlab(x: dx, y: by, w: bw, h: 31, clip: leftClip, fill: cBtnDanger, accent: cAlert, radius: 9, press: hovD, kind: 2, border: 0.58)
                pushText("Deny", x: dx + (bw - atlas.measureWidth("Deny", style: .sansButton)) * 0.5, baselineY: by + 20, style: .sansButton, color: cAlert, clip: leftClip)
                registerHit(.liveDeny(ai), x: dx, y: by, w: bw, h: 31, role: .button, label: "Deny \(appr.toolName)")
            }

            // ---- RIGHT SIDEBAR (Live Sessions + Local Zeratul Stack + Voice Ribbon) ----
            if twoCol {
                let rowCount = max(1, min(recentSessions.count, 6))
                let sessionsCardH: Float = 44 + Float(rowCount) * 44 + 12
                // Sidebar Card 2: Local Zeratul Stack Telemetry
                let stackCardH: Float = 176
                let voiceH: Float = 84
                let totalRightH = sessionsCardH + stackCardH + voiceH + gap * 2
                maxRightScrollY = max(0, totalRightH - bodyH)
                rightScrollY = max(0, min(maxRightScrollY, rightScrollY))
                var rightY = bodyTop - rightScrollY

                // Sidebar Card 1: Recent Daemon Sessions
                let sTop = rightY
                rightY += sessionsCardH + gap
                if sTop + sessionsCardH >= rightClip.y && sTop <= rightClip.w {
                    pushSlab(x: rightColX, y: sTop, w: rightColW, h: sessionsCardH, clip: rightClip, fill: cCard, accent: cAccent, radius: 15, bevel: 0.9, kind: 0, border: 0.30)
                    pushText("Daemon Sessions", x: rightColX + 14, baselineY: sTop + 24, style: .sansBold, color: cInk, clip: rightClip)

                    let refLabel = "Refresh"
                    let refW = atlas.measureWidth(refLabel, style: .monoStat) + 14
                    let refX = rightColX + rightColW - 12 - refW
                    let hovRef: Float = hoveredHit == .refreshStackButton ? 0.25 : 0
                    pushSlab(x: refX, y: sTop + 9, w: refW, h: 22, clip: rightClip, fill: cBtn, accent: cAccent, radius: 6, press: hovRef, kind: 2, border: 0.36)
                    pushText(refLabel, x: refX + 7, baselineY: sTop + 23.5, style: .monoStat, color: cMuted, clip: rightClip)
                    registerHit(.refreshStackButton, x: refX, y: sTop + 9, w: refW, h: 22, role: .button, label: "Refresh sessions")

                    if recentSessions.isEmpty {
                        pushSlab(x: rightColX + 12, y: sTop + 42, w: rightColW - 24, h: 38, clip: rightClip, fill: cWell, accent: cAccent, radius: 9, kind: 1, border: 0.18)
                        pushText("Starting local Zeratul session...", x: rightColX + 20, baselineY: sTop + 65, style: .sansSmall, color: cMuted, clip: rightClip)
                    } else {
                        for (si, sess) in recentSessions.prefix(6).enumerated() {
                            let ry = sTop + 42 + Float(si) * 44
                            let isActive = (sess.id == activeSessionId)
                            let target = HitTarget.sessionRow(si)
                            let hov: Float = hoveredHit == target ? 0.22 : 0
                            pushSlab(
                                x: rightColX + 12, y: ry, w: rightColW - 24, h: 38,
                                clip: rightClip, fill: isActive ? cBtnPrim : cWell, accent: isActive ? cAccent : cMuted,
                                radius: 9, press: hov, kind: isActive ? 2 : 1, border: isActive ? 0.65 : 0.20
                            )
                            let dotCol = sess.status == "running" ? cAccent : (isActive ? cOk : cMuted)
                            pushSlab(x: rightColX + 20, y: ry + 13, w: 11, h: 11, clip: rightClip, fill: cWell, accent: dotCol, kind: 3, morph: sess.status == "running" ? Float(simClock) * 3.5 : 0, ringProg: sess.status == "running" ? 0.65 : 1.0)
                            pushText(String(sess.title.prefix(28)), x: rightColX + 37, baselineY: ry + 18, style: .sansSmall, color: isActive ? cIce : cInk, clip: rightClip)
                            let shortModel = sess.model.replacingOccurrences(of: "openagents/", with: "")
                            let sub = "\(shortModel) · \(sess.turns)t · \(sess.status)"
                            pushText(String(sub.prefix(38)), x: rightColX + 37, baselineY: ry + 32, style: .monoStat, color: cMuted, clip: rightClip)
                            registerHit(target, x: rightColX + 12, y: ry, w: rightColW - 24, h: 38, role: .button, label: "Open session \(sess.title)")
                        }
                    }
                }

                // Sidebar Card 2: Local Zeratul Stack Telemetry
                let stTop = rightY
                rightY += stackCardH + gap
                if stTop + stackCardH >= rightClip.y && stTop <= rightClip.w {
                    let isCloudFallback = activeSessionProvider == "openagents" || activeSessionModel.hasPrefix("openagents/")
                    pushSlab(x: rightColX, y: stTop, w: rightColW, h: stackCardH, clip: rightClip, fill: cCard, accent: isCloudFallback ? cAccent : cOk, radius: 15, bevel: 0.9, kind: 0, border: 0.30)
                    pushText("Zeratul Hybrid Stack", x: rightColX + 14, baselineY: stTop + 24, style: .sansBold, color: cInk, clip: rightClip)
                    let modeTag = isCloudFallback ? "Cloud PQ4A + Local S1" : "100% Local Metal"
                    pushText(modeTag, x: rightColX + rightColW - 14 - atlas.measureWidth(modeTag, style: .monoStat), baselineY: stTop + 24, style: .monoStat, color: isCloudFallback ? cAccent : cOk, clip: rightClip)

                    pushSlab(x: rightColX + 12, y: stTop + 34, w: rightColW - 24, h: 130, clip: rightClip, fill: cWell, accent: cAccent, radius: 10, kind: 1, border: 0.20)
                    let homePrefix = FileManager.default.homeDirectoryForCurrentUser.path
                    let displayCwd = workspaceCwd.hasPrefix(homePrefix)
                        ? "~" + String(workspaceCwd.dropFirst(homePrefix.count))
                        : workspaceCwd
                    let s2Desc: String
                    let s2Col: SIMD4<Float>
                    if isCloudFallback {
                        s2Desc = activeSessionModel.contains("confidential")
                            ? "openagents/pq4a-confidential (TEE)"
                            : "openagents/pq4a (Cloud)"
                        s2Col = cAccent
                    } else if stackStatus.qwen4Contested {
                        s2Desc = ":8093 busy (\(stackStatus.qwen4BusyDetail)) → Cloud"
                        s2Col = cWarn
                    } else if stackStatus.qwen4WarmOn8093 {
                        s2Desc = "qwen4-35b-a3b · :8093 warm"
                        s2Col = cOk
                    } else {
                        s2Desc = ":8093 offline → Cloud PQ4A"
                        s2Col = cMuted
                    }
                    let dragoonParts = [
                        stackStatus.dragoonCompactLoaded ? "compact" : nil,
                        stackStatus.dragoonApplyLoaded ? "apply" : nil
                    ].compactMap { $0 }
                    let dragoonDesc = stackStatus.dragoonReadyOn8095
                        ? "300m-q8 · :8095 (\(dragoonParts.joined(separator: "+")))"
                        : ":8095 offline"
                    let rows: [(String, String, SIMD4<Float>)] = [
                        ("Daemon", stackStatus.daemonConnected ? "\(stackStatus.daemonUrl) (pid \(stackStatus.daemonPid))" : "offline", stackStatus.daemonConnected ? cOk : cWarn),
                        ("S2 PQ4A", s2Desc, s2Col),
                        ("S1 Zealot", stackStatus.zealotGateReadyOn8094 ? "96m-q8 · :8094 (\(stackStatus.zealotCartridgeCount) carts)" : ":8094 offline", stackStatus.zealotGateReadyOn8094 ? cOk : cMuted),
                        ("S1.5 Drag", dragoonDesc, stackStatus.dragoonReadyOn8095 ? cOk : cMuted),
                        ("Workspace", String(displayCwd.suffix(34)), cIce)
                    ]
                    for (ri, r) in rows.enumerated() {
                        let ry = stTop + 53 + Float(ri) * 23
                        pushText(r.0, x: rightColX + 20, baselineY: ry, style: .monoStat, color: cMuted, clip: rightClip)
                        pushText(String(r.1.prefix(34)), x: rightColX + 94, baselineY: ry, style: .monoStat, color: r.2, clip: rightClip)
                    }
                }

                // Sidebar Card 3: 120 Hz Voice & Activity Spectrum Ribbon
                let voiceTop = rightY
                if voiceTop + voiceH >= rightClip.y && voiceTop <= rightClip.w {
                    pushSlab(x: rightColX, y: voiceTop, w: rightColW, h: voiceH, clip: rightClip, fill: cCard, accent: voiceSpectrumLive ? cOk : cAccent, radius: 15, bevel: 0.9, kind: 0, border: voiceSpectrumLive ? 0.55 : 0.26)
                    let vTitle = voiceSpectrumLive ? "Spectrum Ribbon · Active" : "Zeratul · 120 Hz Carrier"
                    pushText(vTitle, x: rightColX + 14, baselineY: voiceTop + 22, style: .sansBold, color: cInk, clip: rightClip)
                    let vRight = anyStreaming ? "Streaming" : (voiceSpectrumLive ? "Live · GPU" : "Click to test")
                    pushText(vRight, x: rightColX + rightColW - 14 - atlas.measureWidth(vRight, style: .monoStat), baselineY: voiceTop + 22, style: .monoStat, color: anyStreaming ? cAccent : (voiceSpectrumLive ? cOk : cMuted), clip: rightClip)
                    pushSlab(
                        x: rightColX + 12, y: voiceTop + 31, w: rightColW - 24, h: 41,
                        clip: rightClip, fill: cWell, accent: voiceSpectrumLive ? cOk : cAccent, radius: 10, kind: 5,
                        morph: voiceSpectrumLive ? 0.90 : (anyStreaming ? 0.78 : 0.42), border: 0.22
                    )
                    registerHit(.voiceRibbonCard, x: rightColX, y: voiceTop, w: rightColW, h: voiceH, role: .button, label: "Toggle 120 Hz voice spectrum")
                }
            }
        } else {
        // ---- SHOWCASE / SELF-TEST MODE: Hello World Hero + Component Library ----
        let heroH: Float = 132
        for i in cards.indices {
            ensureCardLayout(&cards[i], maxWidth: leftColW)
        }

        var fenwickTree = [Int64](repeating: 0, count: 32)
        var fenwickHeights = [Int64](repeating: 0, count: 32)
        cui3d_bridge_zeratul_fenwick_clear(&fenwickTree, fenwickTree.count, &fenwickHeights, fenwickHeights.count)

        var itemIdx: Int64 = 1
        cui3d_bridge_zeratul_fenwick_set_height(&fenwickTree, fenwickTree.count, &fenwickHeights, fenwickHeights.count, itemIdx, Int64(ceil(heroH + gap)))
        for c in cards {
            itemIdx += 1
            cui3d_bridge_zeratul_fenwick_set_height(&fenwickTree, fenwickTree.count, &fenwickHeights, fenwickHeights.count, itemIdx, Int64(ceil(c.contentHeight + gap)))
        }
        let totalLeftH = cui3d_bridge_zeratul_fenwick_prefix(&fenwickTree, fenwickTree.count, itemIdx, itemIdx)
        lastFenwickTotalPt = totalLeftH
        maxScrollY = max(0, Float(totalLeftH) - bodyH)

        if scrollToBottomActive || (isFollowingTail && anyStreaming && cards.count > 1) {
            let diff = maxScrollY - scrollY
            if abs(diff) < 0.5 {
                scrollY = maxScrollY
                scrollToBottomActive = false
            } else {
                scrollY += diff * min(rawDt * 12.0, 1.0)
            }
        } else {
            scrollY = max(0, min(maxScrollY, scrollY))
        }

        var leftY = bodyTop - scrollY

        // 1. Hello World & Architecture Hero Card
        let heroTop = leftY
        leftY += heroH + gap
        if heroTop + heroH >= leftClip.y && heroTop <= leftClip.w {
            pushSlab(
                x: leftColX, y: heroTop, w: leftColW, h: heroH,
                clip: leftClip, fill: cCard, accent: cAccent,
                radius: 16, bevel: 0.95, kind: 0, border: 0.54
            )
            pushSlab(
                x: leftColX + 14, y: heroTop + 14, w: 16, h: 16,
                clip: leftClip, fill: cWell, accent: cOk,
                kind: 3, morph: Float(simClock) * 2.4, ringProg: 1.0
            )
            pushText(
                "Hello, World — Psionic Code Pure-GPU",
                x: leftColX + 36, baselineY: heroTop + 28,
                style: .sansHero, color: cInk, clip: leftClip
            )
            pushText(
                "Coalesce Tier-3 native macOS workbench · Metal + CoreText glyph atlas + #authority Coax C11",
                x: leftColX + 16, baselineY: heroTop + 52,
                style: .sansSmall, color: cMuted, clip: leftClip
            )

            // Telemetry & Architecture Pills inside Hero
            let badges = ["Metal 3-Pass", "1024px r8Unorm Atlas", "0 Electron / 0 WebKit"]
            var bx = leftColX + 16
            for b in badges {
                let bw = atlas.measureWidth(b, style: .monoStat) + 14
                if bx + bw < leftColX + leftColW - 14 {
                    pushSlab(x: bx, y: heroTop + 62, w: bw, h: 20, clip: leftClip, fill: cWell, accent: cAccent, radius: 6, kind: 6, border: 0.34)
                    pushText(b, x: bx + 7, baselineY: heroTop + 75.5, style: .monoStat, color: cIce, clip: leftClip)
                    bx += bw + 8
                }
            }

            // Action Buttons inside Hero Card: Replay, Pause/Resume, Send Demo Prompt
            let btnY = heroTop + 94
            let repW: Float = 82
            let hovReplay: Float = hoveredHit == .replayButton ? 0.25 : 0
            pushSlab(x: leftColX + 16, y: btnY, w: repW, h: 26, clip: leftClip, fill: cBtnPrim, accent: cAccent, radius: 8, press: max(pressReplay, hovReplay), kind: 2, border: 0.64)
            pushText("Replay", x: leftColX + 16 + (repW - atlas.measureWidth("Replay", style: .sansSmall)) * 0.5, baselineY: btnY + 17.5, style: .sansSmall, color: cIce, clip: leftClip)
            registerHit(.replayButton, x: leftColX + 16, y: btnY, w: repW, h: 26, role: .button, label: "Replay stream")

            let pLabel = streamPaused ? "Resume" : "Pause"
            let pauseX = leftColX + 16 + repW + 8
            let pauseW: Float = 76
            let hovPause: Float = hoveredHit == .pauseButton ? 0.25 : 0
            pushSlab(x: pauseX, y: btnY, w: pauseW, h: 26, clip: leftClip, fill: cBtn, accent: cAccent, radius: 8, press: max(pressPause, hovPause), kind: 2, border: 0.38)
            pushText(pLabel, x: pauseX + (pauseW - atlas.measureWidth(pLabel, style: .sansSmall)) * 0.5, baselineY: btnY + 17.5, style: .sansSmall, color: cInk, clip: leftClip)
            registerHit(.pauseButton, x: pauseX, y: btnY, w: pauseW, h: 26, role: .button, label: pLabel)

            let demoLabel = "Stream demo reply"
            let demoX = pauseX + pauseW + 8
            let demoW = atlas.measureWidth(demoLabel, style: .sansSmall) + 22
            if demoX + demoW < leftColX + leftColW - 12 {
                let hovDemo: Float = hoveredHit == .demoPromptButton ? 0.25 : 0
                pushSlab(x: demoX, y: btnY, w: demoW, h: 26, clip: leftClip, fill: cBtn, accent: cOk, radius: 8, press: max(pressDemo, hovDemo), kind: 2, border: 0.42)
                pushText(demoLabel, x: demoX + 11, baselineY: btnY + 17.5, style: .sansSmall, color: cOk, clip: leftClip)
                registerHit(.demoPromptButton, x: demoX, y: btnY, w: demoW, h: 26, role: .button, label: demoLabel)
            }
        }

        // 2. Live Streaming Token Cards
        for i in cards.indices {
            let card = cards[i]
            let ch = card.contentHeight
            let cardTop = leftY
            leftY += ch + gap

            if cardTop + ch < leftClip.y - 20 || cardTop > leftClip.w + 20 { continue }

            pushSlab(
                x: leftColX, y: cardTop, w: leftColW, h: ch,
                clip: leftClip,
                fill: card.isUser ? cCardUser : cCard,
                accent: card.isUser ? cIce : cAccent,
                radius: 15, bevel: 0.9, kind: 0, border: card.isStreaming ? 0.56 : 0.26
            )

            if !card.isUser {
                pushSlab(
                    x: leftColX + 12, y: cardTop + 11, w: 14, h: 14,
                    clip: leftClip, fill: cWell,
                    accent: card.isStreaming ? cAccent : cOk,
                    kind: 3, morph: Float(simClock) * (card.isStreaming ? 4.4 : 0.0),
                    ringProg: card.isStreaming ? 0.62 : 1.0
                )
            }
            pushText(
                card.label,
                x: leftColX + (card.isUser ? 14 : 32),
                baselineY: cardTop + 22,
                style: .sansSmall,
                color: card.isUser ? cIce : cMuted,
                clip: leftClip
            )

            if !card.isUser {
                let dtStream = Float(max(simClock - card.streamStart, 0.05))
                let tps = card.revealedTokens > 0 ? Int(min(999, Float(card.revealedTokens) / dtStream)) : 0
                let stat = card.isStreaming ? "\(card.revealedTokens)/\(card.tokens.count) tok · \(tps)/s" : "\(card.tokens.count) tok · ready"
                let sw = atlas.measureWidth(stat, style: .monoStat)
                pushText(stat, x: leftColX + leftColW - 14 - sw, baselineY: cardTop + 22, style: .monoStat, color: card.isStreaming ? cAccent : cOk, clip: leftClip)
            }

            for pr in card.pillRects where pr.tokenIndex < card.revealedTokens {
                let arrMs = Float((simClock - card.tokenTimes[pr.tokenIndex]) * 1000.0)
                let a = cui3d_bridge_stream_token_alpha(arrMs)
                pushSlab(
                    x: leftColX + pr.rect.x, y: cardTop + pr.rect.y, w: pr.rect.z, h: pr.rect.w,
                    clip: leftClip,
                    fill: SIMD4<Float>(cWell.x, cWell.y, cWell.z, 0.95 * a),
                    accent: SIMD4<Float>(cAccent.x, cAccent.y, cAccent.z, a),
                    radius: 5, kind: 6, border: 0.42 * a
                )
            }

            var cursorX: Float = leftColX + 14
            var cursorY: Float = cardTop + 44
            for pg in card.placed where pg.tokenIndex < card.revealedTokens {
                let e = atlas.entry(for: pg.scalar, style: pg.style)
                let arrMs = Float((simClock - card.tokenTimes[pg.tokenIndex]) * 1000.0)
                let alpha = cui3d_bridge_stream_token_alpha(arrMs)
                let liftPt = reducedMotion ? 0.0 : cui3d_bridge_stream_token_lift_pt(arrMs, dpr)
                let baseCol = resolveTokenColor(pg.colorKind)
                let snappedBaseY = ((cardTop + pg.y + liftPt) * dpr).rounded() / dpr
                let gx = ((leftColX + pg.x + e.bearingPt.x) * dpr).rounded() / dpr
                let gy = snappedBaseY - e.bearingPt.y
                if e.sizePt.x > 0 && gCount < maxGlyphs {
                    glyphPtr[gCount] = GlyphInstance(
                        dstRect: SIMD4<Float>(gx, gy, e.sizePt.x, e.sizePt.y),
                        uvRect: e.uvRect,
                        color: SIMD4<Float>(baseCol.x, baseCol.y, baseCol.z, baseCol.w * alpha),
                        clipRect: leftClip
                    )
                    gCount += 1
                }
                cursorX = leftColX + pg.x + e.advancePt
                cursorY = snappedBaseY
            }

            if card.isStreaming {
                let pulse = 0.55 + 0.45 * sin(Float(simClock) * 9.0)
                pushSlab(
                    x: cursorX + 1.5, y: cursorY - 12.5, w: 3.0, h: 15.5,
                    clip: leftClip,
                    fill: SIMD4<Float>(cAccent.x, cAccent.y, cAccent.z, pulse),
                    accent: cIce, radius: 1.5, kind: 6, border: 0.0
                )
            }
        }

        // ---- RIGHT COLUMN: Interactive Pure-GPU Component Library ----
        let ringGalleryH: Float = 86
        let diffH: Float = 46 + diffExpandAnim * 112
        let codeH: Float = 128
        let approvalH: Float = 112
        let voiceH: Float = 84
        let totalRightH = ringGalleryH + diffH + codeH + approvalH + voiceH + gap * 4
        maxRightScrollY = max(0, totalRightH - bodyH)
        rightScrollY = max(0, min(maxRightScrollY, rightScrollY))

        var rightY = (twoCol ? bodyTop : leftY + 8) - (twoCol ? rightScrollY : 0)
        let activeRightClip = twoCol ? rightClip : leftClip

        // Component 1: SDF RingGlyph & Vector Icon Primitives Showcase
        let rgTop = rightY
        rightY += ringGalleryH + gap
        if rgTop + ringGalleryH >= activeRightClip.y && rgTop <= activeRightClip.w {
            pushSlab(
                x: rightColX, y: rgTop, w: rightColW, h: ringGalleryH,
                clip: activeRightClip, fill: cCard, accent: cAccent,
                radius: 15, bevel: 0.9, kind: 0, border: 0.30
            )
            pushSlab(x: rightColX + 12, y: rgTop + 12, w: 14, h: 14, clip: activeRightClip, fill: cAccent, accent: cAccent, kind: 7, morph: 0.0)
            pushText("Component Library · SDF Rings & Icons", x: rightColX + 32, baselineY: rgTop + 23.5, style: .sansBold, color: cInk, clip: activeRightClip)
            let zeroPng = "0 PNGs"
            pushText(zeroPng, x: rightColX + rightColW - 14 - atlas.measureWidth(zeroPng, style: .monoStat), baselineY: rgTop + 23.5, style: .monoStat, color: cAccent, clip: activeRightClip)

            pushSlab(x: rightColX + 12, y: rgTop + 34, w: rightColW - 24, h: 40, clip: activeRightClip, fill: cWell, accent: cAccent, radius: 10, kind: 1, border: 0.20)
            let ringSpecs: [(String, SIMD4<Float>, Float, Float)] = [
                ("Active", cAccent, Float(simClock) * 3.8, 0.64),
                ("Ready", cOk, 0.0, 1.0),
                ("Warn", cWarn, 0.0, 0.78),
                ("Alert", cAlert, 0.0, 1.0)
            ]
            var rx = rightColX + 22
            for (lbl, col, ph, prog) in ringSpecs {
                pushSlab(x: rx, y: rgTop + 46, w: 15, h: 15, clip: activeRightClip, fill: cWell, accent: col, kind: 3, morph: ph, ringProg: prog)
                pushText(lbl, x: rx + 20, baselineY: rgTop + 58, style: .monoStat, color: cInk, clip: activeRightClip)
                rx += 22 + atlas.measureWidth(lbl, style: .monoStat) + 14
            }
            // Analytic SDF Icons on right side of gallery well (Mic, Check, Cross, Wave)
            let iconBaseX = rightColX + rightColW - 108
            if iconBaseX > rx - 6 {
                for iconIdx in 0..<4 {
                    let ix = iconBaseX + Float(iconIdx) * 22
                    pushSlab(
                        x: ix, y: rgTop + 46, w: 16, h: 16,
                        clip: activeRightClip, fill: cMuted, accent: iconIdx == 1 ? cOk : (iconIdx == 2 ? cAlert : cIce),
                        kind: 8, morph: Float(iconIdx), sheen: 1.0
                    )
                }
            }
        }

        // Component 2: Collapsible 3D Diff Inspector Card
        let diffTop = rightY
        rightY += diffH + gap
        if diffTop + diffH >= activeRightClip.y - 20 && diffTop <= activeRightClip.w + 20 {
            pushSlab(
                x: rightColX, y: diffTop, w: rightColW, h: diffH,
                clip: activeRightClip, fill: cCard, accent: cAccent,
                radius: 15, bevel: 0.9, kind: 0, border: 0.28
            )
            pushSlab(x: rightColX + 12, y: diffTop + 15, w: 14, h: 14, clip: activeRightClip, fill: cWell, accent: cOk, kind: 3, ringProg: 1.0)
            pushText("Edit · ui3d/motion.coax", x: rightColX + 32, baselineY: diffTop + 27, style: .sansBold, color: cInk, clip: activeRightClip)
            let diffStat = "+2  -1  \(diffExpanded ? "[-]" : "[+]")"
            pushText(diffStat, x: rightColX + rightColW - 14 - atlas.measureWidth(diffStat, style: .monoStat), baselineY: diffTop + 27, style: .monoStat, color: cAccent, clip: activeRightClip)
            registerHit(.diffToggle, x: rightColX, y: diffTop, w: rightColW, h: 44, role: .button, label: "Toggle diff preview")

            if diffExpandAnim > 0.12 {
                let da = min(1.0, (diffExpandAnim - 0.12) / 0.88)
                let wellClip = SIMD4<Float>(
                    max(activeRightClip.x, rightColX + 12),
                    max(activeRightClip.y, diffTop + 42),
                    min(activeRightClip.z, rightColX + rightColW - 12),
                    min(activeRightClip.w, diffTop + diffH - 8)
                )
                pushSlab(x: rightColX + 12, y: diffTop + 44, w: rightColW - 24, h: 102, clip: wellClip, fill: cWell, accent: cAccent, radius: 10, kind: 1, border: 0.22 * da)
                let diffLines: [(String, SIMD4<Float>, SIMD4<Float>?)] = [
                    ("  fn quantize(x: f32, dpr: f32) {", cMuted, nil),
                    ("-   return x;", cAlert, SIMD4<Float>(0.24, 0.05, 0.06, 0.55 * da)),
                    ("+   if abs(x) < 0.05 { return 0.0; }", cOk, SIMD4<Float>(0.05, 0.20, 0.10, 0.55 * da)),
                    ("+   return round(x * dpr) / dpr;", cOk, SIMD4<Float>(0.05, 0.20, 0.10, 0.55 * da)),
                    ("  }", cMuted, nil)
                ]
                for (li, row) in diffLines.enumerated() {
                    let ly = diffTop + 53 + Float(li) * 18.0
                    if let bg = row.2 {
                        pushSlab(x: rightColX + 16, y: ly - 3, w: rightColW - 32, h: 16.5, clip: wellClip, fill: bg, accent: row.1, radius: 4, kind: 6, border: 0)
                        pushSlab(x: rightColX + 16, y: ly - 3, w: 2.5, h: 16.5, clip: wellClip, fill: row.1, accent: row.1, radius: 1, kind: 6, border: 0)
                    }
                    pushText(row.0, x: rightColX + 24, baselineY: ly + 9.5, style: .monoStat, color: SIMD4<Float>(row.1.x, row.1.y, row.1.z, row.1.w * da), clip: wellClip)
                }
            }
        }

        // Component 3: Recessed 3D Code Block + SDF Copy -> Checkmark Morph
        let codeTop = rightY
        rightY += codeH + gap
        if codeTop + codeH >= activeRightClip.y - 20 && codeTop <= activeRightClip.w + 20 {
            pushSlab(
                x: rightColX, y: codeTop, w: rightColW, h: codeH,
                clip: activeRightClip, fill: cCard, accent: cAccent,
                radius: 15, bevel: 0.9, kind: 0, sheen: copySweep, border: 0.28 + 0.45 * copyMorph
            )
            pushText("coalesce-ui3d-demo.coax", x: rightColX + 14, baselineY: codeTop + 23.5, style: .monoBold, color: cIce, clip: activeRightClip)

            let copyBtnX = rightColX + rightColW - 88
            let hovCopy: Float = hoveredHit == .copyCodeButton ? 0.25 : 0
            pushSlab(
                x: copyBtnX, y: codeTop + 8, w: 76, h: 24,
                clip: activeRightClip, fill: cBtn, accent: copyMorph > 0.2 ? cOk : cAccent,
                radius: 7, press: max(pressCopy, hovCopy), kind: 2, border: 0.45 + 0.4 * copyMorph
            )
            pushSlab(x: copyBtnX + 6, y: codeTop + 13, w: 14, h: 14, clip: activeRightClip, fill: cMuted, accent: cOk, kind: 4, morph: copyMorph)
            let copyLabel = copyMorph > 0.4 ? "Copied" : "Copy"
            pushText(copyLabel, x: copyBtnX + 24, baselineY: codeTop + 24, style: .monoStat, color: copyMorph > 0.4 ? cOk : cInk, clip: activeRightClip)
            registerHit(.copyCodeButton, x: copyBtnX, y: codeTop + 8, w: 76, h: 24, role: .button, label: "Copy Coax snippet")

            let wellClip = SIMD4<Float>(
                max(activeRightClip.x, rightColX + 16),
                max(activeRightClip.y, codeTop + 37),
                min(activeRightClip.z, rightColX + rightColW - 16),
                min(activeRightClip.w, codeTop + 118)
            )
            pushSlab(x: rightColX + 12, y: codeTop + 37, w: rightColW - 24, h: 79, clip: activeRightClip, fill: cWell, accent: cAccent, radius: 10, kind: 1, border: 0.22)
            pushText("#authority  #export_c", x: rightColX + 22, baselineY: codeTop + 55, style: .monoStat, color: cAccent, clip: wellClip)
            pushText("cui3d_token_lift :: (age: f32, dpr: f32) -> f32", x: rightColX + 22, baselineY: codeTop + 73, style: .monoStat, color: cInk, clip: wellClip)
            pushText("  a := cui3d_stream_token_alpha(age);", x: rightColX + 22, baselineY: codeTop + 91, style: .monoStat, color: cMuted, clip: wellClip)
            pushText("  return cui3d_quantize_shift((1 - a) * 5, dpr);", x: rightColX + 22, baselineY: codeTop + 108, style: .monoStat, color: cOk, clip: wellClip)
        }

        // Component 4: #authority Single-Winner Approval Card (cui3d_bridge_admit_approval)
        let appTop = rightY
        rightY += approvalH + gap
        if appTop + approvalH >= activeRightClip.y - 20 && appTop <= activeRightClip.w + 20 {
            let ringCol = approvalState == 0 ? cWarn : (approvalState == 1 ? cOk : cAlert)
            pushSlab(
                x: rightColX, y: appTop, w: rightColW, h: approvalH,
                clip: activeRightClip, fill: cCard, accent: ringCol,
                radius: 15, bevel: 0.9, kind: 0, border: 0.34
            )
            pushSlab(
                x: rightColX + 12, y: appTop + 12, w: 14, h: 14,
                clip: activeRightClip, fill: cWell, accent: ringCol,
                kind: 3, morph: Float(simClock) * (approvalState == 0 ? 2.2 : 0),
                ringProg: approvalState == 0 ? 0.68 : 1.0
            )
            let stateLabel = approvalState == 0 ? "Approval broker demo" : (approvalState == 1 ? "Allowed · single-winner locked" : "Denied · single-winner locked")
            pushText(stateLabel, x: rightColX + 32, baselineY: appTop + 23.5, style: .sansBold, color: cInk, clip: activeRightClip)

            pushSlab(x: rightColX + 12, y: appTop + 33, w: rightColW - 24, h: 28, clip: activeRightClip, fill: cWell, accent: cAccent, radius: 8, kind: 1, border: 0.18)
            pushText("$ git push origin HEAD:main", x: rightColX + 22, baselineY: appTop + 51, style: .monoStat, color: cIce, clip: activeRightClip)

            let by = appTop + 69
            if approvalState == 0 {
                let bw = (rightColW - 34) * 0.5
                let hovAllow: Float = hoveredHit == .allowButton ? 0.25 : 0
                pushSlab(x: rightColX + 12, y: by, w: bw, h: 31, clip: activeRightClip, fill: cBtnPrim, accent: cOk, radius: 9, press: max(pressAllow, hovAllow), kind: 2, border: 0.60)
                pushText("Allow", x: rightColX + 12 + (bw - atlas.measureWidth("Allow", style: .sansButton)) * 0.5, baselineY: by + 20, style: .sansButton, color: cOk, clip: activeRightClip)
                registerHit(.allowButton, x: rightColX + 12, y: by, w: bw, h: 31, role: .button, label: "Allow tool demo")

                let dx = rightColX + 22 + bw
                let hovDeny: Float = hoveredHit == .denyButton ? 0.25 : 0
                pushSlab(x: dx, y: by, w: bw, h: 31, clip: activeRightClip, fill: cBtnDanger, accent: cAlert, radius: 9, press: max(pressDeny, hovDeny), kind: 2, border: 0.55)
                pushText("Deny", x: dx + (bw - atlas.measureWidth("Deny", style: .sansButton)) * 0.5, baselineY: by + 20, style: .sansButton, color: cAlert, clip: activeRightClip)
                registerHit(.denyButton, x: dx, y: by, w: bw, h: 31, role: .button, label: "Deny tool demo")
            } else {
                pushSlab(x: rightColX + 12, y: by, w: 96, h: 30, clip: activeRightClip, fill: cBtn, accent: cAccent, radius: 8, kind: 2, border: 0.38)
                pushText("Reset demo", x: rightColX + 22, baselineY: by + 19.5, style: .sansSmall, color: cInk, clip: activeRightClip)
                registerHit(.resetApprovalButton, x: rightColX + 12, y: by, w: 96, h: 30, role: .button, label: "Reset approval demo")
            }
        }

        // Component 5: 120 Hz Voice & Telemetry Spectrum Ribbon
        let voiceTop = rightY
        if voiceTop + voiceH >= activeRightClip.y - 20 && voiceTop <= activeRightClip.w + 20 {
            pushSlab(
                x: rightColX, y: voiceTop, w: rightColW, h: voiceH,
                clip: activeRightClip, fill: cCard, accent: voiceSpectrumLive ? cOk : cAccent,
                radius: 15, bevel: 0.9, kind: 0, border: voiceSpectrumLive ? 0.55 : 0.26
            )
            let vTitle = voiceSpectrumLive ? "Spectrum Ribbon · Active PCM" : "Native Voice · 120 Hz Ribbon"
            pushText(vTitle, x: rightColX + 14, baselineY: voiceTop + 22, style: .sansBold, color: cInk, clip: activeRightClip)
            let vRight = voiceSpectrumLive ? "Live · GPU" : "Click to test"
            pushText(vRight, x: rightColX + rightColW - 14 - atlas.measureWidth(vRight, style: .monoStat), baselineY: voiceTop + 22, style: .monoStat, color: voiceSpectrumLive ? cOk : cAccent, clip: activeRightClip)
            pushSlab(
                x: rightColX + 12, y: voiceTop + 31, w: rightColW - 24, h: 41,
                clip: activeRightClip, fill: cWell, accent: voiceSpectrumLive ? cOk : cAccent, radius: 10, kind: 5,
                morph: voiceSpectrumLive ? 0.90 : (anyStreaming ? 0.76 : 0.48), border: 0.22
            )
            registerHit(.voiceRibbonCard, x: rightColX, y: voiceTop, w: rightColW, h: voiceH, role: .button, label: "Toggle 120 Hz voice spectrum")
        }
        } // end else (showcase vs live Zeratul)

        // ---- STICKY TOP HEADER BAR ----
        pushSlab(x: 0, y: 0, w: vw, h: headerH, clip: fullClip, fill: SIMD4<Float>(0.014, 0.015, 0.018, 0.94), accent: cAccent, radius: 0, bevel: 0, kind: 6, border: 0)
        pushSlab(x: 0, y: headerH - 1, w: vw, h: 1, clip: fullClip, fill: SIMD4<Float>(1.0, 1.0, 1.0, 0.09), accent: cAccent, radius: 0, kind: 6, border: 0)

        // App glyph + Title (shifted cleanly past macOS traffic lights when hosted in fullSizeContentView)
        let brandX: Float = 20 + windowTrafficLightsInsetPt
        pushSlab(x: brandX, y: 14, w: 28, h: 28, clip: fullClip, fill: cGround, accent: cAccent, radius: 7.5, kind: 9, border: 0.42)
        pushText("Psionic Code", x: brandX + 36, baselineY: 34, style: .sansTitle, color: cInk, clip: fullClip)

        let titleW = atlas.measureWidth("Psionic Code", style: .sansTitle)
        let isCloudZeratul = liveZeratulEnabled && (activeSessionProvider == "openagents" || activeSessionModel.hasPrefix("openagents/"))
        let subTag = liveZeratulEnabled ? (isCloudZeratul ? "Zeratul · Cloud PQ4A" : "Zeratul · Metal") : "Coalesce Pure-GPU"
        let subW = atlas.measureWidth(subTag, style: .monoStat) + 14
        let subX = brandX + 36 + titleW + 10
        pushSlab(x: subX, y: 17, w: subW, h: 22, clip: fullClip, fill: cWell, accent: liveZeratulEnabled ? (stackStatus.daemonConnected ? cOk : cWarn) : cAccent, radius: 6, kind: 6, border: 0.36)
        pushText(subTag, x: subX + 7, baselineY: 31.5, style: .monoStat, color: liveZeratulEnabled ? (stackStatus.daemonConnected ? cOk : cWarn) : cAccent, clip: fullClip)

        // Right-aligned HUD Stat + Split/Focus toggle + Permission Mode Chip + Theme Switcher Pills
        let hudStat = "\(Int(min(120, max(1, smoothedFps))))fps · 3p · \(atlas.glyphCount)g"
        let hudW = atlas.measureWidth(hudStat, style: .monoStat) + 16
        var cursorRight = vw - 20 - hudW
        pushSlab(x: cursorRight, y: 16, w: hudW, h: 24, clip: fullClip, fill: cWell, accent: SIMD4<Float>(0.42, 0.45, 0.52, 1.0), radius: 7, kind: 6, border: 0.24)
        pushText(hudStat, x: cursorRight + 8, baselineY: 31.5, style: .monoStat, color: cMuted, clip: fullClip)

        if liveZeratulEnabled {
            let sLabel = showRightSidebar ? "Split" : "Focus"
            let sW = atlas.measureWidth(sLabel, style: .sansSmall) + 20
            cursorRight -= (sW + 8)
            if cursorRight > 340 {
                pushSlab(x: cursorRight, y: 15, w: sW, h: 26, clip: fullClip, fill: cBtn, accent: cAccent, radius: 8, press: hoveredHit == .sidebarToggle ? 0.25 : 0, kind: 2, border: 0.34)
                pushText(sLabel, x: cursorRight + 10, baselineY: 32, style: .sansSmall, color: showRightSidebar ? cInk : cMuted, clip: fullClip)
                registerHit(.sidebarToggle, x: cursorRight, y: 15, w: sW, h: 26, role: .button, label: "Toggle sidebar layout")
            }
        }

        // Permission posture chip (Default: "Allow all" / bypassPermissions)
        let permLabel = permissionMode.uiLabel
        let permW = atlas.measureWidth(permLabel, style: .sansSmall) + 32
        cursorRight -= (permW + 10)
        if cursorRight > 310 {
            let permCol = permissionMode == .bypassPermissions ? cOk : cWarn
            pushSlab(x: cursorRight, y: 15, w: permW, h: 26, clip: fullClip, fill: cBtn, accent: permCol, radius: 8, press: hoveredHit == .permissionChip ? 0.25 : 0, kind: 2, border: 0.48)
            pushSlab(x: cursorRight + 8, y: 21, w: 13, h: 13, clip: fullClip, fill: cWell, accent: permCol, kind: 3, ringProg: 1.0)
            pushText(permLabel, x: cursorRight + 25, baselineY: 32, style: .sansSmall, color: cInk, clip: fullClip)
            registerHit(.permissionChip, x: cursorRight, y: 15, w: permW, h: 26, role: .button, label: "Permission mode: \(permLabel)")
        }

        // Theme switcher pills: Psionic · Darklit · Arcade
        let themeButtons: [(DesktopTheme, HitTarget)] = [
            (.arcade, .themeArcade),
            (.darklit, .themeDarklit),
            (.psionic, .themePsionic)
        ]
        cursorRight -= 8
        for (th, target) in themeButtons {
            let tw = atlas.measureWidth(th.label, style: .sansSmall) + 20
            cursorRight -= (tw + 6)
            if cursorRight > 300 {
                let isSel = (theme == th)
                pushSlab(
                    x: cursorRight, y: 15, w: tw, h: 26,
                    clip: fullClip, fill: isSel ? cBtnPrim : cBtn, accent: cAccent,
                    radius: 8, press: isSel ? 0.35 : (hoveredHit == target ? 0.2 : 0),
                    kind: 2, border: isSel ? 0.72 : 0.30
                )
                pushText(th.label, x: cursorRight + 10, baselineY: 32, style: .sansSmall, color: isSel ? cIce : cMuted, clip: fullClip)
                registerHit(target, x: cursorRight, y: 15, w: tw, h: 26, role: .button, label: "Theme: \(th.label)")
            }
        }

        // Optional Pure-GPU 3D JARVIS Floor Grid Dock right above the composer
        if jarvisDockH > 0 {
            renderDesktopJarvisFloorDock(
                dockX: leftColX,
                dockTop: bodyBottom + 8,
                dockW: leftColW,
                fullClip: fullClip,
                cCard: cCard,
                cWell: cWell,
                cBtn: cBtn,
                cBtnPrim: cBtnPrim,
                cInk: cInk,
                cMuted: cMuted,
                cWarn: cWarn,
                pushSlab: { x, y, w, h, clip, fill, accent, radius, bevel, press, kind, morph, border, ringProg in
                    pushSlab(x: x, y: y, w: w, h: h, clip: clip, fill: fill, accent: accent, radius: radius, bevel: bevel, press: press, kind: kind, morph: morph, border: border, ringProg: ringProg)
                },
                pushText: { text, x, baselineY, style, color, clip in
                    pushText(text, x: x, baselineY: baselineY, style: style, color: color, clip: clip)
                },
                registerHit: { target, x, y, w, h, role, label in
                    registerHit(target, x: x, y: y, w: w, h: h, role: role, label: label)
                }
            )
        }

        // Optional "↓ Latest" floating pill when scrolled up
        if !isFollowingTail {
            let lw: Float = 94
            let lx = leftColX + (leftColW - lw) * 0.5
            let ly = bodyBottom - 34
            pushSlab(x: lx, y: ly, w: lw, h: 28, clip: fullClip, fill: cBtnPrim, accent: cAccent, radius: 14, press: pressLatest, kind: 2, border: 0.72)
            pushText("↓ Latest", x: lx + (lw - atlas.measureWidth("↓ Latest", style: .sansSmall)) * 0.5, baselineY: ly + 18.5, style: .sansSmall, color: cIce, clip: fullClip)
            registerHit(.latestPill, x: lx, y: ly, w: lw, h: 28, role: .button, label: "Jump to latest message")
        }

        // ---- BOTTOM PINNED 3D COMPOSER BAR + INPUT AIRLOCK ----
        pushSlab(x: 0, y: composerTop, w: vw, h: composerBarH, clip: fullClip, fill: SIMD4<Float>(0.014, 0.015, 0.018, 0.96), accent: cAccent, radius: 0, bevel: 0, kind: 6, border: 0)
        pushSlab(x: 0, y: composerTop, w: vw, h: 1, clip: fullClip, fill: SIMD4<Float>(1.0, 1.0, 1.0, 0.09), accent: cAccent, radius: 0, kind: 6, border: 0)

        let inputX: Float = 20
        let inputY: Float = composerTop + 10
        let sendW: Float = 84
        let inputW: Float = vw - 40 - sendW - 10
        let inputH: Float = 42
        let textPadX: Float = 14
        let textOriginX: Float = inputX + textPadX
        let usableTextW: Float = max(inputW - textPadX * 2, 60)

        let bodyMetrics = atlas.verticalMetrics(for: .sansBody)
        let composerBaselineY: Float = ((inputY + (inputH + bodyMetrics.capHeight) * 0.5) * dpr).rounded() / dpr
        let caretH: Float = ((bodyMetrics.ascent + bodyMetrics.descent + 2.0) * dpr).rounded() / dpr
        let caretY: Float = ((composerBaselineY - bodyMetrics.ascent - 1.0) * dpr).rounded() / dpr

        pushSlab(
            x: inputX, y: inputY, w: inputW, h: inputH,
            clip: fullClip, fill: cWell, accent: cAccent,
            radius: 12, kind: 1, border: isComposerFocused ? 0.76 : 0.30
        )

        let textClip = SIMD4<Float>(inputX + 10, inputY + 2, inputX + inputW - 10, inputY + inputH - 2)
        let nsDraftLen = (composerText as NSString).length
        let selLoc = min(max(0, composerSelectionUtf16.location), nsDraftLen)
        let selLen = min(max(0, composerSelectionUtf16.length), nsDraftLen - selLoc)
        let caretUtf16 = selLoc + selLen
        let caretAdvancePt = composerText.isEmpty ? 0 : atlas.measureUtf16Prefix(composerText, utf16Count: caretUtf16, style: .sansBody)
        let totalDraftW = composerText.isEmpty ? 0 : atlas.measureWidth(composerText, style: .sansBody)

        if totalDraftW <= usableTextW - 4 {
            composerScrollX = 0
        } else {
            if caretAdvancePt - composerScrollX > usableTextW - 4 {
                composerScrollX = caretAdvancePt - (usableTextW - 4)
            } else if caretAdvancePt - composerScrollX < 0 {
                composerScrollX = max(0, caretAdvancePt)
            }
            composerScrollX = min(max(0, composerScrollX), max(0, totalDraftW - (usableTextW - 4)))
        }

        // Render selection highlight slab behind glyphs when text is selected (e.g. Cmd+A or drag)
        if isComposerFocused && selLen > 0 && !composerText.isEmpty {
            let selStartX = textOriginX + atlas.measureUtf16Prefix(composerText, utf16Count: selLoc, style: .sansBody) - composerScrollX
            let selEndX = textOriginX + atlas.measureUtf16Prefix(composerText, utf16Count: selLoc + selLen, style: .sansBody) - composerScrollX
            let sx = max(textClip.x, selStartX)
            let ex = min(textClip.z, selEndX)
            if ex > sx + 0.5 {
                pushSlab(
                    x: sx, y: caretY, w: ex - sx, h: caretH,
                    clip: textClip,
                    fill: SIMD4<Float>(cAccent.x, cAccent.y, cAccent.z, 0.28),
                    accent: cAccent, radius: 3, kind: 6, border: 0.35
                )
            }
        }

        let placeholder = liveZeratulEnabled
            ? "Ask Local Zeratul (psionic/zeratul)..."
            : "Ask Psionic Code or stream a GPU prompt..."
        if composerText.isEmpty {
            let hasGhost = !composerSuggestion.isEmpty
            let ghostText = hasGhost ? composerSuggestion : placeholder
            let tabBadgeW: Float = hasGhost ? 48 : 0
            let ghostClip = hasGhost
                ? SIMD4<Float>(textClip.x, textClip.y, max(textClip.x + 20, inputX + inputW - tabBadgeW - 14), textClip.w)
                : textClip
            pushText(
                ghostText,
                x: textOriginX,
                baselineY: composerBaselineY,
                style: .sansBody,
                color: hasGhost ? SIMD4<Float>(cMuted.x, cMuted.y, cMuted.z, 0.78) : cMuted,
                clip: ghostClip
            )
            if hasGhost {
                let badgeX = inputX + inputW - tabBadgeW - 8
                let badgeY = inputY + (inputH - 22) * 0.5
                pushSlab(
                    x: badgeX, y: badgeY, w: tabBadgeW, h: 22,
                    clip: fullClip,
                    fill: cBtn,
                    accent: SIMD4<Float>(0.50, 0.54, 0.62, 1.0),
                    radius: 6, kind: 6, border: 0.24
                )
                let tabLbl = "Tab ⇥"
                pushText(
                    tabLbl,
                    x: badgeX + (tabBadgeW - atlas.measureWidth(tabLbl, style: .monoStat)) * 0.5,
                    baselineY: badgeY + 14.5,
                    style: .monoStat,
                    color: cMuted,
                    clip: fullClip
                )
            }
        } else {
            pushText(
                composerText,
                x: textOriginX - composerScrollX,
                baselineY: composerBaselineY,
                style: .sansBody,
                color: cInk,
                clip: textClip
            )
        }

        let snappedCaretX = ((textOriginX + caretAdvancePt - composerScrollX) * dpr).rounded() / dpr
        let clampedCaretX = min(max(snappedCaretX, textOriginX), inputX + inputW - textPadX)
        lastComposerCaretRectPt = CGRect(x: CGFloat(clampedCaretX), y: CGFloat(caretY), width: 1.8, height: CGFloat(caretH))

        if isComposerFocused && selLen == 0 {
            let idleSec = Float(max(0, simClock - lastCaretActivityAt))
            let blinkVisible = reducedMotion || (idleSec < 0.48) || (sin((idleSec - 0.48) * 6.0) >= -0.15)
            if blinkVisible {
                pushSlab(
                    x: clampedCaretX, y: caretY, w: 1.8, h: caretH,
                    clip: textClip, fill: cAccent, accent: cIce, radius: 0.9, kind: 6, border: 0
                )
            }
        }

        registerHit(.composerInput, x: inputX, y: inputY, w: inputW, h: inputH, role: .textField, label: "Prompt composer")
        hitComposerInputRect = CGRect(x: CGFloat(inputX), y: CGFloat(inputY), width: CGFloat(inputW), height: CGFloat(inputH))
        let editorHeight: Float = max(ceil(bodyMetrics.ascent + bodyMetrics.descent + 4.0), 20.0)
        let editorY: Float = inputY + (inputH - editorHeight) * 0.5
        hitComposerTextInnerRect = CGRect(
            x: CGFloat(textOriginX),
            y: CGFloat(editorY),
            width: CGFloat(usableTextW),
            height: CGFloat(editorHeight)
        )

        let sendX = inputX + inputW + 10
        let hovSend: Float = hoveredHit == .sendButton ? 0.25 : 0
        let showStopBtn = liveZeratulEnabled && zeratulTurnStatus == "running" && composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        let sendLabel = showStopBtn ? "Stop" : "Send"
        pushSlab(
            x: sendX, y: inputY, w: sendW, h: inputH,
            clip: fullClip,
            fill: showStopBtn ? cBtnDanger : cBtnPrim,
            accent: showStopBtn ? cAlert : cAccent,
            radius: 12, press: max(pressSend, hovSend), kind: 2, border: 0.68
        )
        pushText(
            sendLabel,
            x: sendX + (sendW - atlas.measureWidth(sendLabel, style: .sansButton)) * 0.5,
            baselineY: inputY + 26.5,
            style: .sansButton,
            color: showStopBtn ? cAlert : cIce,
            clip: fullClip
        )
        registerHit(.sendButton, x: sendX, y: inputY, w: sendW, h: inputH, role: .button, label: showStopBtn ? "Stop active turn" : "Send prompt")

        lastSlabCount = sCount
        lastGlyphCount = gCount

        var wbGlobals = cui3d_bridge_theme_globals(
            theme.rawValue,
            vw * dpr,
            vh * dpr,
            dpr,
            Float(simClock),
            rawDt,
            reducedMotion ? 1 : 0,
            voiceSpectrumLive ? 0.65 : (anyStreaming ? 0.24 : 0.06)
        )

        guard let enc = cmd.makeRenderCommandEncoder(descriptor: rpd) else { return }
        enc.label = "PsionicDesktop3PassEncoder"
        encodeCoax3PassFrame(
            enc: enc,
            globals: &wbGlobals,
            useOnboardingBackdrop: false,
            slabCount: sCount,
            glyphCount: gCount
        )
        enc.endEncoding()
    }

    func snapshot(viewportPt: CGSize) -> TelemetrySnapshot {
        let schemaStr = String(cString: cui3d_bridge_schema_id())
        return TelemetrySnapshot(
            appName: "Psionic Code",
            bundleIdentifier: "com.openagents.psionic-desktop",
            coaxSchemaId: schemaStr,
            theme: theme.label.lowercased(),
            permissionMode: permissionMode.rawValue,
            permissionLabel: permissionMode.uiLabel,
            viewportWidthPt: Int(viewportPt.width),
            viewportHeightPt: Int(viewportPt.height),
            dpr: Double(atlas.dpr),
            renderPasses: 3,
            slabCount: lastSlabCount,
            glyphCount: lastGlyphCount,
            atlasCachedGlyphs: atlas.glyphCount,
            atlasFillPercent: atlas.fillPercent,
            loadedPsionicSans: atlas.loadedPsionicSans,
            loadedPsionicMono: atlas.loadedPsionicMono,
            approvalState: approvalState,
            diffExpanded: diffExpanded,
            voiceSpectrumLive: voiceSpectrumLive,
            cardCount: cards.count,
            fenwickTotalHeightPt: lastFenwickTotalPt,
            a11yNodeCount: a11yItems.count
        )
    }
}
