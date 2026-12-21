/**
 * Layer 7 — Interactive fullscreen `@opentui/core` chat application for Psionic Code.
 *
 * Orchestrates the TUI shell by composing focused domain controllers:
 * - `chromeHelpers.ts` (shell layout, theme, footer HUD, spinner, toast, status line, subagent panel)
 * - `transcriptController.ts` (virtualized scrollback, `TurnPart[]` `SubscriptionRef` projection, Ctrl+O)
 * - `modalDispatcher.ts` (lazy `import()` modal stack & `RenderSlot` lifecycle)
 * - `composerController.ts` (single-mode readline input, pills, autocomplete, keymaps, !bash)
 * - `uiEffectRunner.ts` (context-bound single-boundary fiber execution & clean TUI exit disposal)
 */
import { execFile } from "node:child_process"
import * as fs from "node:fs"
import * as os from "node:os"
import { performance } from "node:perf_hooks"
import * as path from "node:path"
import {
  BoxRenderable,
  CliRenderEvents,
  createCliRenderer,
  getTreeSitterClient,
  setRenderLibPath,
  type CliRenderer,
  type PasteEvent,
  type Renderable,
  type TextRenderable
} from "@opentui/core"
import type * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { cloudCapabilities } from "#capabilities/cloud"
import { tbenchUiCapabilities } from "#capabilities/tbench-ui"
import { walletCapabilities } from "#capabilities/wallet"
import type { TBenchControllerLike } from "../capabilities/tbench.types.ts"
import type { ComposerTBenchTaskOption } from "@openagentsinc/shared/composer-tbench.ts"
import type { SlashActionResult } from "../chat/commandRegistry.ts"
import {
  formatPermissionModeLabel, persistPermissionRuleToSettings,
  type AgentPermissionMode, type PermissionRule, type PermissionUpdateScope, type StructuredToolApprovalDecision, type ToolApprovalRequest
} from "../chat/permissions.ts"
import {
  DEFAULT_REASONING_EFFORT, legacyScreenModeToTuiScreenMode, readStoredPreferences, resolvePreferenceTuiScreenMode,
  saveStoredPreferences, tuiScreenModeToLegacyScreenMode,
  type PreferenceTuiScreenMode, type ReasoningEffortProfile, type ScreenModePreference
} from "../chat/preferences.ts"
import type { ChatImageAttachment, ExecutionMode } from "../chat/provider.ts"
import {
  createSessionTranscript, listSavedSessions, loadSavedSession, openExistingSessionTranscript,
  type LoadedSession, type PersistedToolDiffMetadata, type SavedSessionSummary
} from "../chat/transcript.ts"
import type { SubagentRecordView, TuiSessionController } from "../contracts/sessionView.ts"
import { isWorkspaceTrustFeatureEnabled } from "../features.ts"
import type { McpElicitationHandler, McpElicitationRequest, McpManager, PluginMcpServerRegistration } from "../mcp/client.ts"
import { ensureLoopbackNoProxy } from "../runtime/network.ts"
import {
  ShutdownCoordinator,
  applyTerminalFullBleedBackground,
  drainTtyInputSync,
  restoreTerminalDefaultBackgroundSync,
  restoreTerminalSync
} from "../runtime/shutdown.ts"
import type { StartupProfiler } from "../telemetry/startupProfiler.ts"
import type { AskUserQuestionRequest, AskUserQuestionResponse } from "../tools/askUserQuestionTool.ts"
import { PSIONIC_CODE_NAME } from "../version.ts"
import { ApprovalQueueController, renderApprovalPanel } from "./approvalPanel.ts"
import {
  buildWelcomeHeaderRenderable, createChromeController, createTuiShellLayout,
  isThemePreferenceName, parseRetryCountdownNotice, resolveEffectiveReducedMotion
} from "./chromeHelpers.ts"
import { DEFAULT_COMPOSER_PLACEHOLDER, createComposerController, executeBashEscapeCommand } from "./composerController.ts"
import { openInExternalEditor, type StoredPasteEntry } from "./composerHelpers.ts"
import { TranscriptSearchController, type ConfigItemPayload, type ConfigSettingKey } from "./interactivePickers.ts"
import { formatDisplayPath, formatDurationHuman, formatTurnMetrics, getComposerChromeStyle, stripBashEscapePrefix } from "./layout.ts"
import { prepareMarkdownForDisplay } from "./markdown.ts"
import {
  createChatAppModalCoordinator, createOverlayPickerController, createWave3ModalDispatcher,
  persistSettingsPatchToScope, promptQuestionModal, promptTrustDialog,
  type Wave3ModalDispatcher
} from "./modalDispatcher.ts"
import {
  PromptQueue, SteerController, TurnLifecycleGuard, isSafeImmediateSlashCommand, renderPromptQueueBar,
  type PromptDeliveryMode, type PromptQueuePriority
} from "./promptQueue.ts"
import { RenderSlot, evictChildFromContainer } from "./state/renderSlot.ts"
import type { TuiSessionStore } from "./state/sessionStore.ts"
import { SubagentViewController, renderSubagentChat } from "./subagentView.ts"
import {
  DesktopNotifier, MODIFY_OTHER_KEYS_ENABLE, StderrInterceptor,
  TabProgressController, TerminalTitleController, copyToClipboardUnified, preferenceToOpenTuiScreenMode,
  resolveKeyboardProtocolConfig, resolveTuiScreenMode, writeOsc52Clipboard,
  type ResolvedTuiScreenMode
} from "./terminalProtocol.ts"
import {
  SplitFooterController, buildSplitFooterRendererInit, shutdownSplitFooterRenderer
} from "./splitFooter/index.ts"
import { clampThemeToColorDepth, detectTerminalColorDepth, resolveThemePreset, type PsionicThemeTokens, type ThemePreferenceName, type ThemePresetName } from "./theme.ts"
import { TodoOverlayController, createTodosModalDescriptor, renderTodosModal } from "./todoOverlay.ts"
import { createToolCallRenderable, renderToolCall, type ToolRenderInput } from "./toolRenderers.ts"
import { ChatAppToolStreamManager, createTranscriptController } from "./transcriptController.ts"
import { connectTuiClientSession, createUnconnectedSlashController, type ClientServerBridgeLike } from "./clientSession.ts"
import { isHostSlashCommandEnabled } from "../plugins/coreCommandContributors.ts"
import { PluginTuiSlotRegistry } from "./pluginSlots.ts"
import { createUiEffectRunner, type UiEffectRunner } from "./uiEffectRunner.ts"

export {
  StalledRetryTracker, applyLiveScreenModeToRenderer, buildAgentAutocompleteOptions, buildHudFooterSnapshot,
  formatJumpToBottomLabel, formatStickyPromptText, isThemePreferenceName, openExternalLinkSafe,
  parseRetryCountdownNotice, resolveEffectiveReducedMotion, resolveLiveThemePreset, resolveSessionColorBorderToken,
  type HudFooterSnapshot, type RetryCountdownSpec, type StalledRetryState
} from "./chromeHelpers.ts"
export {
  SkillSelectionHistory, extractSkillMentionAtCursor, formatSkillSourceBadge,
  type SkillAutocompleteOption, type SkillMentionMatch
} from "./autocomplete.ts"
export {
  applyBackslashEnterContinuation, computeImeCursorParkPosition, dispatchComposerKillRingKey,
  executeBashEscapeCommand, formatBashEscapeContextBlock, handleSelectionAwareCtrlC,
  isComposerAtFirstVisualRow, isComposerAtLastVisualRow,
  type BashEscapeExecutionResult, type ImeCursorParkPosition, type SelectionAwareCtrlCOptions, type SelectionAwareCtrlCOutcome
} from "./composerController.ts"
export { buildContextWindowMeterStyledText, buildPermissionModePillStyledText, formatTurnMetrics } from "./layout.ts"
export {
  WAVE3_MODAL_IDS, createChatAppModalCoordinator, createSearchablePickerModalDescriptor, createWave3ModalDispatcher,
  getLoadedModalModuleKeys, persistHooksToSettingsByScope, persistSettingsPatchToScope, preloadAllModalModules,
  resetModalModuleCacheForTests, resolveScopeSettingsFilePath,
  type ChatAppModalCoordinator, type ModalCustomRenderer, type Wave3ModalDispatcher, type Wave3ModalDispatcherDeps, type Wave3ModalId
} from "./modalDispatcher.ts"
export {
  KeyedListSlot, RenderSlot, createTuiSessionStore, evictChildFromContainer, makeTuiSessionStore,
  projectTurnPartsToSegments, reconstructTurnRecordsFromChatHistory, registerNodeCleanup, replayLoadedSessionToTurnRecords,
  type KeyedChildSpec, type PlannedTurnSegment, type SlotChildLike, type SlotContainerLike,
  type TuiSessionState, type TuiSessionStore, type TurnPart, type TurnRecord
} from "./state/index.ts"
export {
  ChatAppToolStreamManager, planStaticTurnSegments, reconstructTurnsFromChatHistory, restoredToolCallToRenderInput,
  type PlannedStaticTurnSegment, type ReconstructedHistoryTurn, type StaticTurnPreToolStep, type StaticTurnSnapshot
} from "./transcriptController.ts"
export { createUiEffectRunner, type UiEffectErrorRecord, type UiEffectRunner, type UiEffectRunnerOptions } from "./uiEffectRunner.ts"
export { MAX_TUI_SLOT_NODES, MAX_TUI_SLOT_SERIALIZED_BYTES, PluginTuiSlotRegistry } from "./pluginSlots.ts"

export interface ChatTuiRuntimeHandle {
  readonly finishAndExit: () => Promise<void>
  readonly runPrompt: (
    raw: string,
    opts?: {
      readonly displayUserText?: string | false | undefined
      readonly images?: ReadonlyArray<ChatImageAttachment> | undefined
      readonly priority?: PromptQueuePriority | undefined
      readonly delivery?: PromptDeliveryMode | undefined
    }
  ) => Promise<void>
  readonly setComposerText: (text: string) => void
  readonly sessionStore: TuiSessionStore
  readonly uiEffectRunner: UiEffectRunner<never>
  readonly modalCoordinator: ReturnType<typeof createChatAppModalCoordinator>
  readonly wave3Modals: Wave3ModalDispatcher
  readonly todoOverlay: TodoOverlayController
  readonly pluginSlots: PluginTuiSlotRegistry
}

export interface LaunchChatTuiOptions {
  readonly context?: Context.Context<never> | undefined
  readonly profiler?: StartupProfiler | undefined
  readonly renderer?: CliRenderer | undefined
  readonly onReady?: ((handle: ChatTuiRuntimeHandle) => void) | undefined
  readonly onFirstFrame?: ((elapsedMs: number) => void) | undefined
  readonly warmTreeSitterClient?: (() => Promise<void>) | undefined
  readonly mode?: ExecutionMode | undefined; readonly baseUrl?: string | undefined
  readonly model?: string | undefined; readonly fallbackModel?: string | undefined
  readonly subagentModel?: string | undefined; readonly apiKey?: string | undefined
  readonly systemPrompt?: string | undefined; readonly appendSystemPrompt?: string | undefined
  readonly reasoningEffort?: ReasoningEffortProfile | undefined
  readonly subagentEffort?: ReasoningEffortProfile | "inherit" | undefined
  readonly resume?: string | undefined; readonly continueSession?: boolean | undefined
  readonly forkSession?: boolean | undefined; readonly sessionId?: string | undefined
  readonly sessionName?: string | undefined; readonly noSessionPersistence?: boolean | undefined
  readonly themeName?: ThemePreferenceName | undefined; readonly theme?: PsionicThemeTokens | undefined
  readonly tuiScreenMode?: PreferenceTuiScreenMode | undefined
  readonly maxMountedTranscriptItems?: number | undefined
  readonly goal?: string | undefined; readonly goalBudget?: number | undefined
  readonly rsi?: string | undefined; readonly rsiBench?: string | undefined
  readonly rsiCapUsdMicros?: number | undefined; readonly rsiCloud?: boolean | undefined
  readonly maxContinuations?: number | undefined; readonly persistent?: boolean | undefined
  readonly coordinatorMode?: boolean | undefined; readonly trustWorkspace?: boolean | undefined
  readonly permissionMode?: AgentPermissionMode | undefined
  readonly dangerouslySkipPermissions?: boolean | undefined
  readonly allowDangerouslySkipPermissions?: boolean | undefined
  readonly tools?: ReadonlyArray<string> | undefined; readonly additionalDirectories?: ReadonlyArray<string> | undefined
  readonly agent?: string | undefined; readonly agents?: Readonly<Record<string, unknown>> | undefined
  readonly apiTimeoutMs?: number | undefined; readonly mcpServers?: ReadonlyArray<string> | undefined
  readonly mcpConfigs?: ReadonlyArray<string> | undefined; readonly strictMcpConfig?: boolean | undefined
  readonly bare?: boolean | undefined; readonly verbose?: boolean | undefined
  readonly prefersReducedMotion?: boolean | undefined
  readonly promptForWorkspaceTrust?: ((request: { readonly cwd: string; readonly canonicalPath: string }) => Promise<boolean>) | undefined
  readonly serverBridge?: ClientServerBridgeLike | undefined
  readonly resolveServerBridge?: (() => Promise<ClientServerBridgeLike>) | undefined
  readonly bootLocalPsionicModel?: TuiSessionController["bootLocalPsionicModel"] | undefined
  readonly ensureLocalPsionicPort?: TuiSessionController["ensureLocalPsionicPort"] | undefined
  readonly pluginSlots?: PluginTuiSlotRegistry | undefined
}

interface ChatSessionWave2BSeam {
  setAskUserQuestionHandler?: ((handler: ((req: AskUserQuestionRequest) => Promise<AskUserQuestionResponse>) | undefined) => void) | undefined
  appendBashEscapeContext?: ((entry: { readonly command: string; readonly stdout: string; readonly stderr: string; readonly exitCode: number }) => void) | undefined
}

const errorToString = (err: unknown): string => (err instanceof Error ? err.message : String(err))

async function shutdownRenderer(renderer: CliRenderer): Promise<void> {
  await shutdownSplitFooterRenderer(renderer)
}

function configureBundledOpenTuiRenderLib(): void {
  const libName =
    process.platform === "darwin" ? "libopentui.dylib" : process.platform === "win32" ? "opentui.dll" : "libopentui.so"
  const candidates: Array<string> = []
  const bundledDir = process.env["OA_PSIONIC_BUNDLED_BIN_DIR"]?.trim()
  if (bundledDir) candidates.push(path.join(bundledDir, libName))
  if (process.execPath) candidates.push(path.join(path.dirname(process.execPath), libName))
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) {
        setRenderLibPath(candidate)
        return
      }
    } catch { /* ignore missing candidate */ }
  }
}

export async function launchChatTui(options: LaunchChatTuiOptions = {}): Promise<void> {
  const launchStartedAtMs = performance.now()
  const profiler = options.profiler
  const isInjectedRenderer = options.renderer !== undefined
  ensureLoopbackNoProxy()
  if (!isInjectedRenderer) configureBundledOpenTuiRenderLib()
  const systemPrompt = options.systemPrompt
  const initialSavedPrefs = readStoredPreferences()
  let activeThemePreference: ThemePreferenceName = options.themeName ?? initialSavedPrefs?.theme ?? "dark"
  const terminalColorDepth = detectTerminalColorDepth(process.env)
  const resolvedTheme = resolveThemePreset(activeThemePreference)
  let theme = options.theme ?? clampThemeToColorDepth(resolvedTheme.tokens, terminalColorDepth)
  let activeThemeName: ThemePresetName = resolvedTheme.name
  let activeMode: ExecutionMode = cloudCapabilities.cloudEnabled
    ? (options.mode ?? initialSavedPrefs?.mode ?? "auto")
    : "local"
  const canonicalInitialTuiScreenMode =
    options.tuiScreenMode ?? resolvePreferenceTuiScreenMode(initialSavedPrefs) ?? "fullscreen"
  let screenModePref: ScreenModePreference = tuiScreenModeToLegacyScreenMode(canonicalInitialTuiScreenMode)
  const transcriptSearch = new TranscriptSearchController()
  let effectiveReducedMotion = resolveEffectiveReducedMotion(options.prefersReducedMotion, process.env)
  let copyOnSelectEnabled = true
  let collapsedReadGroupsEnabled = true
  let diffContextLinesSetting = 3
  let showTokenSpeedSetting = true
  let osc8HyperlinksEnabled = true
  let cachedGitBranch: string | undefined
  let cachedRecentSessions: ReadonlyArray<SavedSessionSummary> = []
  let activeTurnReceivedFirstToken = false
  let activeTurnStreamTokens = 0
  const displayCwd = formatDisplayPath(process.cwd(), os.homedir())
  const workspaceTrustEnabled = isWorkspaceTrustFeatureEnabled()
  let trustGate: Awaited<ReturnType<typeof import("../runtime/trust.ts")["resolveWorkspaceTrustGate"]>> = workspaceTrustEnabled
    ? await (await import("../runtime/trust.ts")).resolveWorkspaceTrustGate(process.cwd(), {
        trustWorkspaceFlag: options.trustWorkspace,
        headless: false,
        workspaceTrustEnabled,
        promptForTrust:
          options.promptForWorkspaceTrust
            ? (req) => options.promptForWorkspaceTrust!({ cwd: req.cwd, canonicalPath: req.canonicalPath })
            : undefined
      })
    : {
        trusted: true,
        canonicalPath: process.cwd(),
        source: "disabled",
        phase: 2,
        warning: undefined,
        activeEnv: process.env,
        artifacts: { hasRepoMcpConfig: false, hasRepoSettings: false, hasRepoHooks: false, detectedPaths: [] }
      }
  let realMcpManager: McpManager | undefined
  let pendingElicitationHandler: McpElicitationHandler | undefined
  let pendingWorkspaceTrusted: boolean | undefined
  let pendingPluginMcpRegistrations: ReadonlyArray<PluginMcpServerRegistration> | undefined
  const ensureMcpManager = async (): Promise<McpManager> => {
    if (realMcpManager) return realMcpManager
    const resolvedMcpOpts =
      (options.mcpConfigs && options.mcpConfigs.length > 0) || options.strictMcpConfig
        ? (await import("../modes/mcpCli.ts")).resolveMcpManagerConfigOptions({
            cwd: process.cwd(),
            mcpConfigs: options.mcpConfigs,
            strictMcpConfig: options.strictMcpConfig
          })
        : undefined
    const { McpManager: McpManagerCtor } = await import("../mcp/client.ts")
    if (realMcpManager) return realMcpManager
    realMcpManager = new McpManagerCtor({
      cwd: process.cwd(),
      trustedWorkspace: pendingWorkspaceTrusted ?? trustGate.trusted,
      ...(resolvedMcpOpts
        ? { ephemeralServers: resolvedMcpOpts.ephemeralServers, strictMcpConfig: resolvedMcpOpts.strictMcpConfig }
        : {})
    })
    if (pendingElicitationHandler) realMcpManager.setElicitationHandler(pendingElicitationHandler)
    if (pendingPluginMcpRegistrations) realMcpManager.syncPluginMcpServers(pendingPluginMcpRegistrations)
    return realMcpManager
  }
  const mcpManager = new Proxy({} as McpManager, {
    get(_target, prop: keyof McpManager) {
      if (realMcpManager) {
        const val = realMcpManager[prop]
        return typeof val === "function" ? val.bind(realMcpManager) : val
      }
      if (prop === "listServers" || prop === "getWorkspaceTools") return () => []
      if (prop === "formatStatus") return () => "MCP discovery loading…"
      if (prop === "setElicitationHandler") {
        return (h: McpElicitationHandler | undefined) => { pendingElicitationHandler = h }
      }
      if (prop === "setWorkspaceTrusted") {
        return (trusted: boolean) => { pendingWorkspaceTrusted = trusted }
      }
      if (prop === "syncPluginMcpServers") {
        return (regs: ReadonlyArray<PluginMcpServerRegistration>) => {
          pendingPluginMcpRegistrations = regs
          return []
        }
      }
      if (prop === "disconnectAll" || prop === "refreshDiscovery" || prop === "setTaskRuntime") {
        return () => {}
      }
      return undefined
    }
  })
  let activeEffort: ReasoningEffortProfile =
    options.reasoningEffort ?? initialSavedPrefs?.reasoningEffort ?? DEFAULT_REASONING_EFFORT
  if (options.reasoningEffort !== undefined) saveStoredPreferences({ reasoningEffort: options.reasoningEffort })
  let activeSubagentModel: string | undefined = options.subagentModel ?? initialSavedPrefs?.subagentModel
  if (options.subagentModel !== undefined) {
    const normalized = options.subagentModel.trim().toLowerCase() === "inherit" ? "" : options.subagentModel.trim()
    activeSubagentModel = normalized.length > 0 ? normalized : undefined
    saveStoredPreferences({ subagentModel: normalized })
  }
  if (options.subagentEffort !== undefined) {
    saveStoredPreferences({ subagentEffort: options.subagentEffort === "inherit" ? "" : options.subagentEffort })
  }
  if (options.tuiScreenMode !== undefined) {
    saveStoredPreferences({
      tuiScreenMode: options.tuiScreenMode,
      screenMode: tuiScreenModeToLegacyScreenMode(options.tuiScreenMode)
    })
  }
  let resolvedScreenMode: ResolvedTuiScreenMode = resolveTuiScreenMode({
    cliMode: options.tuiScreenMode,
    preferenceMode: resolvePreferenceTuiScreenMode(initialSavedPrefs),
    env: process.env,
    columns: process.stdout.isTTY ? process.stdout.columns : undefined
  })
  const keyboardProtocol = resolveKeyboardProtocolConfig(process.env)

  const stderrInterceptor = new StderrInterceptor()
  if (!isInjectedRenderer) stderrInterceptor.install()
  let renderer: CliRenderer
  if (options.renderer) {
    renderer = options.renderer
    if (options.tuiScreenMode === undefined) {
      const injectedScreenMode = renderer.screenMode === "split-footer" ? "split-footer" : "alternate-screen"
      resolvedScreenMode = {
        preference: injectedScreenMode === "split-footer" ? "classic" : "fullscreen",
        screenMode: injectedScreenMode,
        source: "cli"
      }
    }
  } else {
    try {
      const rendererModeInit = buildSplitFooterRendererInit(resolvedScreenMode.screenMode, process.env)
      renderer = await createCliRenderer({
        ...rendererModeInit,
        consoleMode: "disabled",
        backgroundColor: theme.surface.ground,
        exitOnCtrlC: false,
        useKittyKeyboard: keyboardProtocol.useKittyKeyboard ? { disambiguate: true, alternateKeys: true } : null
      })
      applyTerminalFullBleedBackground(theme.surface.ground)
    } catch (err) {
      stderrInterceptor.dispose()
      throw err
    }
  }
  if (!isInjectedRenderer && keyboardProtocol.useModifyOtherKeys && process.stdout.isTTY) {
    try { process.stdout.write(MODIFY_OTHER_KEYS_ENABLE) } catch { /* ignore */ }
  }

  let session: TuiSessionController | undefined
  let activeServerBridge: ClientServerBridgeLike | undefined = options.serverBridge
  let activeAbort: AbortController | undefined
  const turnGuard = new TurnLifecycleGuard()
  let activeTurnGeneration: number | undefined
  const promptQueue = new PromptQueue()
  const steerController = new SteerController()
  let typingGuardRefreshTimer: ReturnType<typeof setTimeout> | undefined
  let postFrameWarmupTimer: ReturnType<typeof setTimeout> | undefined
  let firstFrameFallbackTimer: ReturnType<typeof setTimeout> | undefined
  let closing = false
  let turnCounter = 0
  let viewingSubagentId: string | undefined
  let panelSelectedIndex: number | undefined
  let unsubscribeSubagents: (() => void) | undefined
  let unsubscribePrewarm: (() => void) | undefined
  let idlePrewarmDelayTimer: ReturnType<typeof setTimeout> | undefined
  let idlePrewarmTickTimer: ReturnType<typeof setInterval> | undefined
  let showingIdlePrewarmSpinner = false
  const clearIdlePrewarmTimers = (stopIfOwned = false): void => {
    if (idlePrewarmDelayTimer !== undefined) {
      clearTimeout(idlePrewarmDelayTimer)
      idlePrewarmDelayTimer = undefined
    }
    if (idlePrewarmTickTimer !== undefined) {
      clearInterval(idlePrewarmTickTimer)
      idlePrewarmTickTimer = undefined
    }
    if (stopIfOwned && showingIdlePrewarmSpinner) {
      showingIdlePrewarmSpinner = false
      if (!closing && activeTurnGeneration === undefined && activeBusyTaskLabel === undefined) {
        chrome.stopSpinner()
      }
    } else if (!stopIfOwned) {
      showingIdlePrewarmSpinner = false
    }
  }
  let appliedInitialResume = false
  let appliedInitialGoal = false
  let lastAutoCopiedSelection = ""
  let welcomeSubtitleText: TextRenderable | undefined
  let welcomeCardModelText: TextRenderable | undefined
  let welcomeCardEndpointText: TextRenderable | undefined
  let resolveExit!: () => void
  const exitPromise = new Promise<void>((resolve) => { resolveExit = resolve })
  let resolveFirstFrameGate!: () => void
  const firstFrameGate = new Promise<void>((resolve) => { resolveFirstFrameGate = resolve })

  const uiEffectRunner = createUiEffectRunner({
    context: options.context,
    onError: (record) => {
      if (!closing) {
        chrome.pushToast({ key: `effect-err-${record.label}`, tier: "warning", message: `${record.label}: ${record.message}` })
      }
    }
  })

  const warmHighlighter = async (): Promise<void> => {
    if (closing) return
    if (options.warmTreeSitterClient) {
      await options.warmTreeSitterClient()
      return
    }
    const client = getTreeSitterClient()
    await client.initialize()
    for (const filetype of ["markdown", "markdown_inline"]) {
      if (closing) return
      await client.preloadParser(filetype)
    }
  }

  let firstFrameRecorded = false
  const onFirstRenderedFrame = (): void => {
    if (firstFrameRecorded) return
    firstFrameRecorded = true
    if (firstFrameFallbackTimer) {
      clearTimeout(firstFrameFallbackTimer)
      firstFrameFallbackTimer = undefined
    }
    const firstFrameMs = Math.max(0, performance.now() - launchStartedAtMs)
    profiler?.mark("tui-first-frame", `${firstFrameMs.toFixed(2)}ms`)
    options.onFirstFrame?.(firstFrameMs)
    if (!closing) {
      composer?.ensureKeymapReady()
    }
    resolveFirstFrameGate()
    if (!closing) {
      postFrameWarmupTimer = setTimeout(() => {
        postFrameWarmupTimer = undefined
        if (closing) return
        void composer?.workspaceFileIndex.warmAsync()
        void hydrateTBenchAutocompleteTasksAsync()
        warmHighlighter().catch(() => {})
        void hydrateWalletFooterBadgeAsync()
      }, 50)
      postFrameWarmupTimer.unref?.()
    }
  }
  renderer.once(CliRenderEvents.FRAME, onFirstRenderedFrame)

  const terminalTitle = new TerminalTitleController({
    baseTitle: PSIONIC_CODE_NAME,
    setTitle: (title) => { try { renderer.setTerminalTitle(title) } catch { /* ignore */ } }
  })
  const desktopNotifier = new DesktopNotifier({ onlyWhenBlurred: true })
  const tabProgress = new TabProgressController()
  terminalTitle.setState("idle")

  const {
    shell, viewportBox, scrollBox, subagentScrollBox, resumePickerBox, overlayPickerBox, modalOverlayBox,
    stickyPromptBar, stickyPromptText, jumpToBottomBar, jumpToBottomText, toastSlotBox, transcriptViewportBox,
    activityText, inputBox, promptGlyph, input, footerBar, footerLeftText, footerRightText, footerWalletText,
    statusLineBox, agentPanelBox, autocompleteBox, queueBarBox, approvalPanelBox, todoStripBox
  } = createTuiShellLayout(renderer, theme, activeMode, DEFAULT_COMPOSER_PLACEHOLDER)
  const viewportSlot = new RenderSlot<Renderable, BoxRenderable>(viewportBox, { destroyOnEvict: false })
  const pluginSlotBox = new BoxRenderable(renderer, {
    id: "psionic-plugin-slots",
    width: "100%",
    visible: false,
    flexDirection: "column",
    paddingLeft: 2,
    paddingRight: 2
  })
  const dockHost = (inputBox.parent as BoxRenderable | null | undefined) ?? shell
  if (typeof dockHost.insertBefore === "function") {
    dockHost.insertBefore(pluginSlotBox, inputBox)
  } else {
    dockHost.add(pluginSlotBox)
  }
  const pluginSlots = options.pluginSlots ?? new PluginTuiSlotRegistry()
  pluginSlots.setModWorker(() => {
    const runtimeSession = session as
      | {
          readonly getPluginRuntime?: () => {
            readonly getModWorkerSupervisor?: () =>
              | import("@openagentsinc/agent/plugin/modWorker.ts").ModWorkerSupervisor
              | undefined
          }
        }
      | undefined
    return runtimeSession?.getPluginRuntime?.()?.getModWorkerSupervisor?.()
  })
  const syncPluginSlotBox = (): void => {
    if (closing) return
    const count = pluginSlots.renderAllSlots(renderer, pluginSlotBox, theme)
    pluginSlotBox.visible = count > 0
    renderer.requestRender()
  }
  const unsubscribePluginSlots = pluginSlots.subscribe(syncPluginSlotBox)
  syncPluginSlotBox()

  let tbenchAutocompleteTasks: ReadonlyArray<ComposerTBenchTaskOption> = []
  let tbenchAutocompleteHydrated = false
  let tbenchController: TBenchControllerLike | undefined
  let tbenchControllerPromise: Promise<TBenchControllerLike> | undefined
  const ensureTBenchController = async (): Promise<TBenchControllerLike> => {
    if (tbenchController) return tbenchController
    if (!tbenchControllerPromise) {
      tbenchControllerPromise = tbenchUiCapabilities.loadTBenchCapabilities().then((caps) => {
        tbenchController = caps.createTBenchController({
          onBindContainer: (binding) => session?.bindContainer(binding),
          onUnbindContainer: () => session?.unbindContainer(),
          onCatalogUpdated: (tasks) => {
            tbenchAutocompleteTasks = tasks
            tbenchAutocompleteHydrated = true
          }
        })
        return tbenchController
      })
    }
    return await tbenchControllerPromise
  }
  const hydrateTBenchAutocompleteTasksAsync = async (): Promise<void> => {
    if (tbenchAutocompleteHydrated || !tbenchUiCapabilities.tbenchEnabled) return
    const ctrl = await ensureTBenchController()
    if (closing || tbenchAutocompleteHydrated) return
    tbenchAutocompleteHydrated = true
    try {
      tbenchAutocompleteTasks = ctrl.listAutocompleteTasks()
    } catch {
      tbenchAutocompleteTasks = []
    }
  }
  const getTBenchAutocompleteTasks = (): ReadonlyArray<ComposerTBenchTaskOption> => {
    if (
      firstFrameRecorded &&
      !tbenchAutocompleteHydrated &&
      tbenchUiCapabilities.tbenchEnabled
    ) {
      if (tbenchController) {
        tbenchAutocompleteHydrated = true
        try {
          tbenchAutocompleteTasks = tbenchController.listAutocompleteTasks()
        } catch {
          tbenchAutocompleteTasks = []
        }
      } else {
        void hydrateTBenchAutocompleteTasksAsync().catch(() => {})
      }
    }
    return tbenchAutocompleteTasks
  }

  let approvalQueue!: ApprovalQueueController
  let wave3Modals!: Wave3ModalDispatcher
  let composer!: ReturnType<typeof createComposerController>
  let todoOverlay!: TodoOverlayController

  const modalCoordinator = createChatAppModalCoordinator({
    onChange: () => {
      if (closing) return
      syncActiveViewport()
      renderer.requestRender()
    }
  })

  const subagentViewController = new SubagentViewController<Renderable>({
    add: (node) => subagentScrollBox.add(node),
    remove: (node) => subagentScrollBox.remove(node),
    getChildren: () => subagentScrollBox.getChildren()
  })

  const chrome = createChromeController({
    renderer, shell, inputBox, input, promptGlyph, activityText, footerBar, footerLeftText, footerRightText, footerWalletText,
    statusLineBox, agentPanelBox, toastSlotBox, terminalColorDepth, mcpManager, workspaceTrustEnabled,
    isClosing: () => closing,
    isTurnActive: () => turnGuard.isActive(),
    hasPendingApproval: () => approvalQueue?.hasPending() ?? false,
    getSession: () => session,
    getActiveMode: () => activeMode,
    getActiveEffort: () => activeEffort,
    getActiveComposerMode: () => composer?.getActiveComposerMode() ?? "prompt",
    getGitBranch: () => cachedGitBranch,
    getTBenchFooterBadge: () => tbenchController?.getFooterBadge(),
    isWorkspaceTrusted: () => trustGate.trusted,
    getReducedMotion: () => effectiveReducedMotion,
    getActiveTurnStreamTokens: () => activeTurnStreamTokens,
    getViewingSubagentId: () => viewingSubagentId,
    getPanelSelectedIndex: () => panelSelectedIndex,
    setPanelSelectedIndex: (idx) => { panelSelectedIndex = idx },
    clearViewingSubagent: () => { viewingSubagentId = undefined; syncActiveViewport() },
    onSelectSubagentFromPanel: (id, selectedIndex) => setViewedSubagent(id, { selectedIndex }),
    getTheme: () => theme,
    getThemeName: () => activeThemeName,
    setThemeState: (pref, name, tokens) => { activeThemePreference = pref; activeThemeName = name; theme = tokens },
    onThemeApplied: () => {
      if (!isInjectedRenderer) applyTerminalFullBleedBackground(theme.surface.ground)
      composer?.syncComposerVisualState()
      transcript.onThemeChanged()
      todoOverlay?.sync()
      syncPluginSlotBox()
      if (modalCoordinator.isOpen()) modalCoordinator.renderTop(renderer, modalOverlayBox, theme)
      refreshPromptQueueBar()
      refreshApprovalPanel()
      composer?.refreshAutocomplete()
    },
    getWelcomeRefs: () => ({ subtitleText: welcomeSubtitleText, cardModelText: welcomeCardModelText, cardEndpointText: welcomeCardEndpointText })
  })

  let unsubscribeWalletRuntime: (() => void) | undefined
  let walletDaemonAttachedUrl: string | undefined
  if (typeof __PSIONIC_FEATURE_WALLET__ !== "undefined" && __PSIONIC_FEATURE_WALLET__) {
    footerWalletText.onMouseDown = () => {
      if (closing || !walletCapabilities.walletEnabled) return
      void wave3Modals.openModalAsync("wallet")
    }
  }
  const hydrateWalletFooterBadgeAsync = async (opts?: { readonly allowLiveSync?: boolean | undefined }): Promise<void> => {
    if (typeof __PSIONIC_FEATURE_WALLET__ === "undefined" || !__PSIONIC_FEATURE_WALLET__) return
    if (session?.isPluginEnabled?.("psionic/oa-sovereign") === false) return
    try {
      const bridgeWithUrl = activeServerBridge as
        | (ClientServerBridgeLike & { readonly url?: string | undefined })
        | undefined
      if (
        bridgeWithUrl &&
        bridgeWithUrl.inProcess === false &&
        typeof bridgeWithUrl.url === "string" &&
        bridgeWithUrl.url.length > 0 &&
        walletDaemonAttachedUrl !== bridgeWithUrl.url
      ) {
        const attached = await walletCapabilities.attachDaemonClient({ url: bridgeWithUrl.url })
        if (attached) {
          walletDaemonAttachedUrl = bridgeWithUrl.url
        }
      }
      const skipLiveSync =
        opts?.allowLiveSync === true
          ? false
          : !activeServerBridge && Boolean(options.resolveServerBridge)
      const unsub = await walletCapabilities.hydrateFooterBadge(
        (badge) => {
          if (!closing) chrome.setWalletBalanceText(badge)
        },
        { skipLiveSync }
      )
      if (closing) {
        unsub()
        return
      }
      unsubscribeWalletRuntime?.()
      unsubscribeWalletRuntime = unsub
    } catch {
      // Wallet badge degrades gracefully when runtime is unavailable.
    }
  }

  let overlayPickersRef: ReturnType<typeof createOverlayPickerController> | undefined
  let baseTranscriptRef: ReturnType<typeof createTranscriptController> | undefined
  const splitFooter = new SplitFooterController({
    renderer,
    initialMode: resolvedScreenMode.screenMode,
    refs: {
      shell, viewportBox, transcriptViewportBox, subagentScrollBox, resumePickerBox,
      overlayPickerBox, modalOverlayBox, input, footerBar, toastSlotBox, statusLineBox,
      agentPanelBox, autocompleteBox, queueBarBox, approvalPanelBox, todoStripBox
    },
    probes: {
      isClosing: () => closing,
      hasModalOpen: () => modalCoordinator.isOpen(),
      hasPickerOpen: () =>
        Boolean(overlayPickersRef?.getResumePickerState() || overlayPickersRef?.getActivePickerState() || transcriptSearch.isActive()),
      isViewingSubagent: () => viewingSubagentId !== undefined,
      hasPendingApproval: () => approvalQueue?.hasPending() ?? false,
      getApprovalPendingCount: () => approvalQueue?.size ?? 0,
      getQueuedPromptCount: () => promptQueue.size,
      getVisibleSubagentCount: () => chrome.getVisibleSubagents().length
    },
    getTheme: () => theme,
    getSession: () => session,
    getCwd: () => session?.getCwd() ?? process.cwd(),
    getHomeDir: () => os.homedir(),
    getGitBranch: () => cachedGitBranch,
    getShowThinking: () => baseTranscriptRef?.getShowThinking() ?? true,
    getShowTokenSpeed: () => showTokenSpeedSetting,
    getCollapsedReadGroups: () => collapsedReadGroupsEnabled,
    getToolRenderContext: () => baseTranscriptRef!.buildToolRenderContext(),
    bare: options.bare,
    env: process.env
  })

  const baseTranscript = createTranscriptController({
    renderer, scrollBox, stickyPromptBar, stickyPromptText, jumpToBottomBar, jumpToBottomText,
    maxMountedTranscriptItems: options.maxMountedTranscriptItems,
    initialVerbose: options.verbose,
    initialShowThinking: true,
    isClosing: () => closing,
    getTheme: () => theme,
    getSession: () => session,
    getBackgroundShortcutLabel: () => {
      const configured = composer?.keymapDispatcher.getKeyForCommand("global.backgroundTask")?.toLowerCase()
      const key = configured && configured.length > 0 ? configured : "ctrl+b"
      return key === "ctrl+b" && Boolean(process.env["TMUX"]) ? "ctrl+b ctrl+b" : key
    },
    getReducedMotion: () => effectiveReducedMotion,
    getCollapsedReadGroups: () => collapsedReadGroupsEnabled,
    getShowTokenSpeed: () => showTokenSpeedSetting,
    getStoredImagePath: (id) => composer?.imageRegistry.getStoredImagePath(id),
    getOsc8HyperlinksEnabled: () => osc8HyperlinksEnabled,
    emitToScrollbackIfSplitFooter: () => {},
    buildWelcomeNode: () => {
      const built = buildWelcomeHeaderRenderable({
        renderer, theme, cwd: process.cwd(), displayCwd, bare: options.bare, turnCounter,
        endpoint: session?.getEndpoint(), activeEffort, gitBranch: cachedGitBranch,
        invalidSettingsCount: session?.getSettingsWarnings().length ?? 0,
        untrustedWorkspaceWarning: trustGate.trusted ? undefined : trustGate.warning,
        failedMcpServers: mcpManager.listServers().filter((s) => s.status === "error").length,
        recentSessions: cachedRecentSessions
      })
      welcomeSubtitleText = built.subtitleText
      welcomeCardModelText = built.cardModelText
      welcomeCardEndpointText = built.cardEndpointText
      return built.node
    },
    onWelcomeUnmounted: () => { welcomeSubtitleText = undefined },
    pushToast: chrome.pushToast,
    updateSpinnerVerb: chrome.updateSpinnerVerb,
    onResetSubagentView: () => {
      viewingSubagentId = undefined
      panelSelectedIndex = undefined
      subagentViewController.dispose()
      syncActiveViewport()
    },
    onChromeUpdated: () => chrome.updateChrome()
  })
  baseTranscriptRef = baseTranscript
  const transcript = splitFooter.bindTranscript(baseTranscript)

  todoOverlay = new TodoOverlayController({
    renderer,
    host: shell,
    splitFooterStripBox: todoStripBox,
    initialScreenMode: resolvedScreenMode.screenMode,
    initialDisplayMode: initialSavedPrefs?.todoOverlayMode ?? "auto",
    getTheme: () => theme,
    isOccluded: () =>
      modalCoordinator.isOpen() ||
      Boolean(
        overlayPickersRef?.getResumePickerState() ||
          overlayPickersRef?.getActivePickerState() ||
          transcriptSearch.isActive()
      ) ||
      viewingSubagentId !== undefined,
    isTurnActive: () => turnGuard.isActive(),
    getReducedMotion: () => effectiveReducedMotion,
    onDisplayModeChanged: (mode) => saveStoredPreferences({ todoOverlayMode: mode }),
    onSyncLayout: () => {
      if (closing) return
      chrome.updateChrome()
      splitFooter.syncStickyFooter()
      renderer.requestRender()
    }
  })

  const refreshGitBranchAsync = (): void => {
    try {
      execFile("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: process.cwd(), timeout: 1_500 }, (err, stdout) => {
        if (closing) return
        const next = !err ? stdout.trim() : ""
        const resolved = next.length > 0 && next !== "HEAD" ? next : undefined
        if (resolved !== cachedGitBranch) {
          cachedGitBranch = resolved
          chrome.updateChrome()
        }
      })
    } catch { /* ignore missing git binary */ }
  }

  renderer.on("focus", () => { transcript.setTerminalFocused(true); terminalTitle.setFocused(true); desktopNotifier.setFocused(true) })
  renderer.on("blur", () => { transcript.setTerminalFocused(false); terminalTitle.setFocused(false); desktopNotifier.setFocused(false) })
  renderer.on("selection", (selection) => {
    if (closing || !copyOnSelectEnabled || !selection || selection.isDragging) return
    const text = selection.getSelectedText()
    if (text.length === 0 || text === lastAutoCopiedSelection) return
    lastAutoCopiedSelection = text
    const res = copyToClipboardUnified(text)
    if (res.ok) {
      chrome.pushToast({
        key: "clipboard-copy", tier: "info", dedupeMode: "replace",
        message: `Copied ${text.length} ${text.length === 1 ? "char" : "chars"} (${res.method})`, durationMs: 2_500
      })
    }
  })
  renderer.on("theme_mode", (mode) => {
    if (closing || activeThemePreference !== "auto") return
    chrome.applyThemeTokensLive("auto", { osColorScheme: mode === "light" ? "light" : "dark" })
  })
  renderer.on("resize", (width, height) => {
    if (closing) return
    modalCoordinator.notifyResize(width, height)
    if (modalCoordinator.isOpen()) modalCoordinator.renderTop(renderer, modalOverlayBox, theme)
    else if (overlayPickers.getResumePickerState()) overlayPickers.refreshResumePicker()
    else if (overlayPickers.getActivePickerState() || transcriptSearch.isActive()) overlayPickers.refreshInteractiveOverlay()
    transcript.syncScrollOverlays()
    transcript.refreshThinkingHeaders(width)
    chrome.refreshAgentPanel()
    refreshPromptQueueBar()
    chrome.updateChrome()
    renderer.requestRender()
  })

  const refreshPromptQueueBar = (): void => {
    const cols = typeof renderer.width === "number" && renderer.width > 20 ? renderer.width : 100
    renderPromptQueueBar(renderer, queueBarBox, theme, promptQueue, { maxWidth: cols - 2 })
    splitFooter.syncStickyFooter()
    renderer.requestRender()
  }

  const refreshApprovalPanel = (): void => {
    if (closing || !approvalQueue) return
    if (typingGuardRefreshTimer) { clearTimeout(typingGuardRefreshTimer); typingGuardRefreshTimer = undefined }
    renderApprovalPanel(renderer, approvalPanelBox, theme, approvalQueue, { composerText: input.plainText })
    if (approvalQueue.hasPending()) {
      composer?.closeAutocomplete()
      const remaining = approvalQueue.getTypingGuardRemainingMs()
      if (remaining > 0 && !closing) {
        typingGuardRefreshTimer = setTimeout(() => {
          typingGuardRefreshTimer = undefined
          if (!closing && approvalQueue.hasPending()) refreshApprovalPanel()
        }, remaining + 10)
      }
    }
    splitFooter.syncStickyFooter()
    renderer.requestRender()
  }

  const buildCurrentConfigSnapshot = () => ({
    theme: activeThemePreference,
    screenMode: screenModePref,
    executionMode: session?.getMode() ?? activeMode,
    permissionMode: session?.getPermissionMode() ?? "bypassPermissions",
    reasoningEffort: session?.getReasoningEffort() ?? activeEffort,
    showThinking: transcript.getShowThinking()
  })

  const applyConfigSettingToggle = (payload: ConfigItemPayload): void => {
    const { key, nextValue } = payload
    const report = (msg: string): void => {
      if (turnGuard.isActive()) transcript.appendNotice(msg, theme.feedback.info)
      else chrome.stopSpinner(msg, theme.feedback.info)
    }
    if (key === "theme") {
      const nextTheme = nextValue as ThemePreferenceName
      saveStoredPreferences({ theme: nextTheme })
      chrome.applyThemeTokensLive(nextTheme)
      report(`Theme: ${nextTheme}`)
    } else if (key === "screenMode") {
      screenModePref = nextValue === "inline" ? "inline" : "alternate-screen"
      const canonical = legacyScreenModeToTuiScreenMode(screenModePref)
      saveStoredPreferences({ tuiScreenMode: canonical, screenMode: screenModePref })
      const nextOpenTuiMode = preferenceToOpenTuiScreenMode(canonical)
      resolvedScreenMode = { preference: canonical, screenMode: nextOpenTuiMode, source: "preference" }
      const switchedLive = splitFooter.switchScreenModeLive(nextOpenTuiMode)
      if (switchedLive) todoOverlay.setScreenMode(nextOpenTuiMode)
      syncActiveViewport()
      report(switchedLive ? `Screen mode: ${canonical} (${nextOpenTuiMode})` : `Screen mode: ${canonical} (applies on next launch)`)
    } else if (key === "executionMode") {
      const nextMode = nextValue as ExecutionMode
      activeMode = nextMode
      saveStoredPreferences({ mode: nextMode })
      void runPrompt(`/mode ${nextMode}`)
    } else if (key === "permissionMode" && session) {
      session.setPermissionMode(nextValue as ReturnType<typeof session.getPermissionMode>)
      report(`Permission mode: ${nextValue}`)
    } else if (key === "reasoningEffort") {
      const eff = nextValue as ReasoningEffortProfile
      activeEffort = eff
      session?.setReasoningEffort(eff)
      saveStoredPreferences({ reasoningEffort: eff })
      report(`Reasoning effort: ${eff}`)
    } else if (key === "showThinking") {
      const nextShow = nextValue === "on"
      transcript.setShowThinking(nextShow, false)
      report(`Thinking traces: ${nextShow ? "on" : "off"}`)
    }
    chrome.updateChrome()
    overlayPickers.refreshConfigPickerIfOpen(key as ConfigSettingKey)
  }

  const applyLoadedSession = (loaded: LoadedSession, isAtif: boolean): void => {
    if (!session) return
    session.getSubagentRegistry().clearAll()
    const writer = isAtif
      ? createSessionTranscript({ cwd: process.cwd(), endpoint: session.getEndpoint() })
      : openExistingSessionTranscript(loaded.summary.filePath, loaded.summary.sessionId)
    session.restoreLoadedSession(loaded, writer)
    todoOverlay.bindStore(session.getTodoStore())
    composer?.bindSession(
      session.getSessionId(),
      [
        ...loaded.history.filter((m) => m.role === "user").map((m) => m.content),
        ...loaded.restoredTurns.map((t) => t.prompt)
      ]
    )
    transcript.replayRestoredSession(loaded)
    chrome.refreshAgentPanel()
  }

  const overlayPickers = createOverlayPickerController({
    renderer, resumePickerBox, overlayPickerBox, transcriptSearch, mcpManager,
    getTheme: () => theme, getThemePreference: () => activeThemePreference, getThemeName: () => activeThemeName,
    getSession: () => session, isTurnActive: () => turnGuard.isActive(),
    buildConfigSnapshot: buildCurrentConfigSnapshot,
    onApplyThemeLive: (name) => chrome.applyThemeTokensLive(name),
    onSaveThemePreference: (name) => saveStoredPreferences({ theme: name }),
    onApplyConfigToggle: applyConfigSettingToggle,
    onApplyLoadedSession: applyLoadedSession,
    onAppendNotice: (text, color) => transcript.appendNotice(text, color),
    onStopSpinner: chrome.stopSpinner,
    onCloseAutocomplete: () => composer.closeAutocomplete(),
    onClearPanelAndSubagent: (opts) => {
      if (opts?.clearSubagent) viewingSubagentId = undefined
      panelSelectedIndex = undefined
    },
    onSyncViewport: () => syncActiveViewport(),
    onFocusInput: () => input.focus(),
    onBlurInput: () => input.blur(),
    onRunPrompt: (raw) => runPrompt(raw)
  })
  overlayPickersRef = overlayPickers
  const { openModelPicker, openThemePicker, openConfigPicker, openMcpPicker, openTranscriptSearch, openResumePicker } = overlayPickers

  const syncActiveViewport = (): void => {
    const hasModal = modalCoordinator.isOpen()
    const activePicker = overlayPickers.getActivePickerState()
    const hasResume = overlayPickers.getResumePickerState() !== undefined
    const hasOverlay = activePicker !== undefined || transcriptSearch.isActive()
    const [targetKey, targetBox] = hasModal
      ? (["modal", modalOverlayBox] as const)
      : hasResume
        ? (["resume", resumePickerBox] as const)
        : hasOverlay
          ? (["overlay", overlayPickerBox] as const)
          : viewingSubagentId !== undefined
            ? (["subagent", subagentScrollBox] as const)
            : (["transcript", transcriptViewportBox] as const)
    viewportSlot.swapPersistent(targetKey, targetBox)
    if (hasModal) {
      modalCoordinator.renderTop(renderer, modalOverlayBox, theme)
      input.placeholder = `${modalCoordinator.stack.top()?.descriptor.title ?? "Dialog"} open — follow modal hints`
      input.blur()
    } else if (hasResume) {
      overlayPickers.refreshResumePicker()
      input.placeholder = "Resume Session open — ↑/↓ navigate · Enter resume · Esc cancel"
    } else if (hasOverlay) {
      overlayPickers.refreshInteractiveOverlay()
      input.placeholder = transcriptSearch.isActive()
        ? "Transcript search open — type to search · Enter/Shift+Enter next/prev · Esc close"
        : `${activePicker?.title ?? "Picker"} open — ↑/↓ move · Enter select · Esc cancel`
    } else if (viewingSubagentId !== undefined) {
      const record = session?.getSubagentRegistry().get(viewingSubagentId)
      if (record) {
        renderSubagentChat(renderer, subagentScrollBox, transcript.getSyntaxStyle(), theme, record, transcript.getThinkingSyntaxStyle(), subagentViewController)
        input.placeholder = `Message ${record.subagentType} subagent… (Esc to return to main)`
      } else {
        viewingSubagentId = undefined
        syncActiveViewport()
        return
      }
    } else {
      const mode = composer?.getActiveComposerMode() ?? "prompt"
      const chromeStyle = getComposerChromeStyle(mode, theme, { focused: !turnGuard.isActive() })
      input.placeholder = mode === "bash" ? chromeStyle.placeholder : DEFAULT_COMPOSER_PLACEHOLDER
    }
    if (
      !hasModal &&
      !hasResume &&
      !hasOverlay &&
      panelSelectedIndex === undefined &&
      !(approvalQueue?.hasPending() && approvalQueue.isPanelFocused()) &&
      !input.focused
    ) {
      input.focus()
    }
    todoOverlay.sync()
    splitFooter.syncStickyFooter()
  }

  const setViewedSubagent = (
    id: string | undefined,
    opts: { readonly keepPanelSelection?: boolean | undefined; readonly selectedIndex?: number | undefined } = {}
  ): void => {
    viewingSubagentId = id
    if (opts.selectedIndex !== undefined) { panelSelectedIndex = opts.selectedIndex; input.blur() }
    else if (!opts.keepPanelSelection) panelSelectedIndex = undefined
    syncActiveViewport()
    chrome.refreshAgentPanel()
    if (panelSelectedIndex === undefined) input.focus()
    renderer.requestRender()
  }

  const setComposerBusy = (busy: boolean): void => {
    if (busy && activeTurnGeneration !== undefined && turnGuard.isDispatching()) {
      turnGuard.markRunning(activeTurnGeneration)
    }
    composer.syncComposerVisualState()
  }

  const runSuspendedExternalEditor = async (
    initialText: string,
    opts?: { readonly expandPasteRegistry?: boolean | undefined }
  ): Promise<ReturnType<typeof openInExternalEditor>> => {
    stderrInterceptor.dispose()
    try { await renderer.suspend() } catch { /* ignore */ }
    if (!isInjectedRenderer) restoreTerminalDefaultBackgroundSync()
    try {
      return openInExternalEditor(initialText, {
        pasteRegistry: opts?.expandPasteRegistry ? composer.pasteRegistry : undefined
      })
    } finally {
      if (!isInjectedRenderer) drainTtyInputSync()
      try { await renderer.resume() } catch { /* ignore */ }
      if (!isInjectedRenderer) {
        applyTerminalFullBleedBackground(theme.surface.ground)
        stderrInterceptor.install()
      }
      if (
        !modalCoordinator.isOpen() &&
        !overlayPickers.getResumePickerState() &&
        !overlayPickers.getActivePickerState() &&
        !transcriptSearch.isActive() &&
        panelSelectedIndex === undefined &&
        !(approvalQueue?.hasPending() && approvalQueue.isPanelFocused())
      ) {
        input.focus()
      }
      renderer.requestRender()
    }
  }

  const openFileInSuspendedEditor = async (filePath: string): Promise<boolean> => {
    let initialContent = ""
    try { if (fs.existsSync(filePath)) initialContent = fs.readFileSync(filePath, "utf8") } catch { initialContent = "" }
    const edited = await runSuspendedExternalEditor(initialContent)
    if (!edited.ok) return false
    if (edited.changed || !fs.existsSync(filePath)) {
      try {
        fs.mkdirSync(path.dirname(filePath), { recursive: true })
        fs.writeFileSync(filePath, edited.text, "utf8")
      } catch { return false }
    }
    return true
  }

  const openRewindModal = (): void => {
    if (!session) {
      chrome.pushToast({ key: "rewind-unavailable", tier: "warning", message: "No active session to rewind yet." })
      return
    }
    const store = session.getTurnSnapshots()
    if (store.listTurns().length === 0) {
      chrome.pushToast({ key: "rewind-empty", tier: "info", message: "No recorded turns yet — send a prompt first." })
      return
    }
    composer.closeAutocomplete()
    const targetSession = session
    void import("./rewindModal.ts").then(({ createRewindModalDescriptor, renderRewindModal }) => {
      if (closing || session !== targetSession) return
      const { descriptor } = createRewindModalDescriptor({
        store, cwd: targetSession.getCwd(),
        onResolve: (result) => {
          if (!session || result.action === "cancel") { input.focus(); renderer.requestRender(); return }
          if (result.action === "summarize") {
            input.focus()
            void runPrompt(`/compact${result.summarizeNote ? ` ${result.summarizeNote}` : ""}`)
            return
          }
          const rewound = session.rewind({ selector: result.selector, mode: result.action })
          if (rewound.rewoundTurns > 0) {
            if (result.action !== "code-only") transcript.rebuildTranscriptFromSession()
            const restoredCount = rewound.restoredFiles.length + rewound.removedFiles.length
            const summary = `Rewound ${rewound.rewoundTurns} turn${rewound.rewoundTurns === 1 ? "" : "s"} (${result.action})${restoredCount > 0 ? ` · ${restoredCount} file${restoredCount === 1 ? "" : "s"} updated` : ""}.`
            transcript.appendNotice(summary, theme.feedback.success)
            chrome.pushToast({ key: "rewind-ok", tier: "success", message: summary })
          } else {
            chrome.pushToast({ key: "rewind-noop", tier: "warning", message: "Nothing to rewind for the selected turn." })
          }
          chrome.updateChrome()
          input.focus()
          renderer.requestRender()
        }
      })
      modalCoordinator.pushDescriptor(descriptor, (r, c, th) => renderRewindModal(r, c, th, descriptor.getState()))
    })
  }

  const rerenderTopModalIfOpen = (): void => {
    if (!closing && modalCoordinator.isOpen()) {
      modalCoordinator.renderTop(renderer, modalOverlayBox, theme)
      renderer.requestRender()
    }
  }

  const onModalRendererPaste = (event: PasteEvent): void => {
    if (closing || event.defaultPrevented || !modalCoordinator.isOpen()) return
    const decoded = new TextDecoder().decode(event.bytes)
    const outcome = modalCoordinator.dispatchPaste(decoded)
    if (outcome.handled) {
      event.preventDefault()
      rerenderTopModalIfOpen()
    }
  }
  renderer.keyInput.on("paste", onModalRendererPaste)

  mcpManager.setElicitationHandler(async (request: McpElicitationRequest) => {
    const { createMcpElicitationHandler, renderElicitationModal } = await import("./elicitationModal.ts")
    const handler = createMcpElicitationHandler({
      pushModal: (descriptor) => {
        modalCoordinator.pushDescriptor(descriptor, (r, c, th) =>
          renderElicitationModal(r, c, th, descriptor.getState())
        )
        syncActiveViewport()
        renderer.requestRender()
      },
      onChange: rerenderTopModalIfOpen
    })
    return handler(request)
  })

  approvalQueue = new ApprovalQueueController({
    cwd: process.cwd(),
    passthroughComposerOnTypingGuard: true,
    persistRulesInternally: false,
    activeRules: () => session?.getPermissionRules() ?? [],
    onChange: refreshApprovalPanel,
    onAllowPatternRule: (rule, spec) => {
      session?.addSessionAllowRule(rule.toolName, rule.pattern)
      chrome.pushToast({ key: "perm-rule", tier: "info", message: `Added session allow rule: ${spec}` })
    },
    onPersistRule: (rule: PermissionRule, scope: PermissionUpdateScope, spec: string) => {
      if (scope === "session") {
        session?.addPermissionRule(rule)
        chrome.pushToast({ key: "perm-rule", tier: "info", message: `Added session rule: ${spec}` })
        return
      }
      try {
        persistPermissionRuleToSettings({ cwd: process.cwd(), scope, rule })
        session?.addPermissionRule(rule)
        chrome.pushToast({ key: "perm-rule-persisted", tier: "success", message: `Saved ${spec} (${scope})` })
      } catch (err) {
        chrome.pushToast({ key: "perm-rule-error", tier: "error", message: `Failed to save rule ${spec}: ${errorToString(err)}` })
      }
    },
    onSwitchPermissionMode: (nextMode: AgentPermissionMode) => {
      if (!session) return
      session.setPermissionMode(nextMode)
      chrome.updateChrome()
      chrome.pushToast({ key: "perm-mode", tier: "info", message: `Permission mode: ${formatPermissionModeLabel(nextMode)}` })
    },
    onDecision: (resolution) => {
      if (resolution.feedback) {
        chrome.pushToast({
          key: "approval-feedback",
          tier: resolution.decision === "deny" ? "warning" : "info",
          message: `${resolution.decision === "deny" ? "Denied" : "Allowed"} ${resolution.request.toolName} with feedback`
        })
      }
      if (approvalQueue.hasPending()) {
        const next = approvalQueue.getCurrent()
        if (next) {
          terminalTitle.setState("waiting-approval", { toolName: next.request.toolName })
          tabProgress.setPaused()
          chrome.stopSpinner(`Awaiting approval (${approvalQueue.size} pending) · ${next.request.toolName}`, theme.feedback.warning)
        }
      } else if (turnGuard.isActive() && !closing) {
        terminalTitle.setState("busy")
        tabProgress.setIndeterminate()
        chrome.startSpinner(resolution.decision === "deny" ? "Working…" : `Running ${resolution.request.toolName}…`, true)
      }
    }
  })

  composer = createComposerController({
    renderer, inputBox, promptGlyph, input, autocompleteBox, scrollBox, subagentScrollBox, footerRightText,
    promptQueue, mcpManager, modalCoordinator, transcriptSearch,
    getWave3Modals: () => wave3Modals, getApprovalQueue: () => approvalQueue,
    getSession: () => session, getTheme: () => theme, isClosing: () => closing,
    isTurnActive: () => turnGuard.isActive(), getActiveAbort: () => activeAbort,
    getTBenchAutocompleteTasks,
    getSkills: () => session?.getSkills() ?? [],
    getResumePickerState: overlayPickers.getResumePickerState, getActivePickerState: overlayPickers.getActivePickerState,
    getViewingSubagentId: () => viewingSubagentId, getPanelSelectedIndex: () => panelSelectedIndex,
    setPanelSelectedIndex: (idx) => { panelSelectedIndex = idx },
    getVisibleSubagents: chrome.getVisibleSubagents, getFooterRightText: chrome.getFooterRightText,
    setViewedSubagent, refreshAgentPanel: chrome.refreshAgentPanel,
    refreshPromptQueueBar, refreshInteractiveOverlay: overlayPickers.refreshInteractiveOverlay,
    closeInteractiveOverlay: overlayPickers.closeInteractiveOverlay, syncActiveViewport,
    updateChrome: () => chrome.updateChrome(), stopSpinner: chrome.stopSpinner, pushToast: chrome.pushToast,
    openModelPicker, openThemePicker, openConfigPicker, openMcpPicker, openTranscriptSearch, openRewindModal,
    toggleTodoOverlay: () => {
      const next = todoOverlay.toggleDisplayMode()
      chrome.pushToast({
        key: "todo-overlay-mode",
        tier: "info",
        dedupeMode: "replace",
        message: `Todo overlay: ${next}`
      })
    },
    toggleVerboseTranscript: transcript.toggleVerboseTranscript,
    getFocusedTranscriptBlockId: transcript.getFocusedBlockId,
    focusNextTranscriptBlock: transcript.focusNextToolBlock,
    focusPrevTranscriptBlock: transcript.focusPrevToolBlock,
    toggleFocusedTranscriptBlock: transcript.toggleFocusedToolBlock,
    clearFocusedTranscriptBlock: transcript.clearFocusedToolBlock,
    checkTranscriptScrollVirtualization: transcript.checkTranscriptScrollVirtualization,
    jumpTranscriptToBottom: transcript.jumpTranscriptToBottom,
    clearLastAutoCopiedSelection: () => { lastAutoCopiedSelection = "" },
    dispatchResumePickerKey: overlayPickers.dispatchResumePickerKey,
    dispatchActivePickerKey: overlayPickers.dispatchActivePickerKey, runSuspendedExternalEditor,
    suspendToShell: () => suspendToShell(), finishAndExit: () => finishAndExit(),
    executeBashEscapePrompt: (rawCmd) => executeBashEscapePrompt(rawCmd),
    onCancelPendingSteers: () => { steerController.clear() },
    runPrompt: (raw, opts) => runPrompt(raw, opts),
    warmWorkspaceIndex: false,
    deferKeymapInit: true,
    persistPromptHistory:
      options.noSessionPersistence !== true &&
      process.env["PSIONIC_NO_SESSION_PERSISTENCE"] !== "1"
  })
  composer.ghostController.setEffectRunner(uiEffectRunner)

  wave3Modals = createWave3ModalDispatcher({
    modalCoordinator,
    effectRunner: uiEffectRunner,
    getSession: () => session,
    getMcpManager: () => mcpManager,
    getKeymapDispatcher: () => composer.keymapDispatcher,
    getCwd: () => process.cwd(),
    getHomeDir: () => os.homedir(),
    getThemeName: () => activeThemePreference,
    getScreenMode: () => (screenModePref === "inline" ? "classic" : "fullscreen"),
    getEffort: () => activeEffort,
    getReducedMotion: () => effectiveReducedMotion,
    getVerboseTranscript: transcript.isVerbose,
    getShowThinking: transcript.getShowThinking,
    getCopyOnSelect: () => copyOnSelectEnabled,
    getCollapsedReadGroups: () => collapsedReadGroupsEnabled,
    getDiffContextLines: () => diffContextLinesSetting,
    getShowTokenSpeed: () => showTokenSpeedSetting,
    getPromptHistoryRecords: () => composer.promptHistory.getRecords(),
    getWorkspaceFiles: () => composer.workspaceFileIndex.getFiles().slice(0, 500),
    onOpenResumePicker: () => openResumePicker(),
    onOpenThemePicker: () => openThemePicker(),
    onOpenRewindModal: () => openRewindModal(),
    onOpenFileInEditor: (filePath) => openFileInSuspendedEditor(filePath),
    onUpdateChrome: () => { composer.syncComposerVisualState(); chrome.updateChrome() },
    onApplyModelSelection: (modelId, effort) => {
      if (effort) {
        activeEffort = effort
        session?.setReasoningEffort(effort)
        saveStoredPreferences({ reasoningEffort: effort })
      }
      void runPrompt(`/model ${modelId}`)
    },
    onApplyLoadedEndpoint: (nextEndpoint) => {
      session?.setEndpoint(nextEndpoint)
      chrome.updateChrome(nextEndpoint)
      if (turnCounter === 0) {
        transcript.transcriptWindow.remountVisible({ filter: (entry) => entry.kind === "welcome" })
      }
      renderer.requestRender()
      void (async () => {
        try {
          const { discoverAvailableModelsDetailed } = await import("../chat/provider.ts")
          const discovered = await discoverAvailableModelsDetailed({ mode: activeMode })
          if (!closing && session) {
            session.updateSelection({
              endpoint: session.getEndpoint(),
              catalog: discovered.models,
              mode: activeMode,
              cloudAuth: discovered.cloudAuth
            })
            chrome.updateChrome()
            renderer.requestRender()
          }
        } catch {
          // Best-effort catalog label refresh after hot-reload/checkpoint upgrade.
        }
      })()
    },
    isTurnActive: () => turnGuard.isActive(),
    onApplyConfigChanges: (changes, scope = "userSettings") => {
      const settingsPatch: Record<string, unknown> = {}
      const prefsPatch: Record<string, unknown> = {}
      let needsTranscriptRemount = false

      if (typeof changes["theme"] === "string") {
        const nextTheme = changes["theme"] as ThemePreferenceName
        chrome.applyThemeTokensLive(nextTheme); prefsPatch["theme"] = nextTheme; settingsPatch["theme"] = nextTheme
      }
      if (typeof changes["tuiScreenMode"] === "string") {
        const nextMode = changes["tuiScreenMode"] as PreferenceTuiScreenMode
        executeTuiModeAction({ kind: "tui-mode", mode: nextMode }); settingsPatch["tuiScreenMode"] = nextMode
      }
      if (typeof changes["permissionMode"] === "string") {
        session?.setPermissionMode(changes["permissionMode"] as AgentPermissionMode); settingsPatch["permissionMode"] = changes["permissionMode"]
      }
      if (typeof changes["reasoningEffort"] === "string") {
        activeEffort = changes["reasoningEffort"] as ReasoningEffortProfile
        session?.setReasoningEffort(activeEffort); prefsPatch["reasoningEffort"] = activeEffort; settingsPatch["reasoningEffort"] = activeEffort
      }
      if (typeof changes["verboseTranscript"] === "boolean") { transcript.setVerbose(changes["verboseTranscript"]); settingsPatch["verboseTranscript"] = changes["verboseTranscript"] }
      if (typeof changes["showThinking"] === "boolean") { transcript.setShowThinking(changes["showThinking"], true); settingsPatch["showThinking"] = changes["showThinking"] }
      if (typeof changes["reduceMotion"] === "boolean") {
        effectiveReducedMotion = changes["reduceMotion"]; session?.setPrefersReducedMotion(effectiveReducedMotion); settingsPatch["reduceMotion"] = effectiveReducedMotion
        todoOverlay.sync()
      }
      if (typeof changes["outputStyle"] === "string") { session?.setOutputStyle(changes["outputStyle"]); settingsPatch["outputStyle"] = changes["outputStyle"] }
      if (typeof changes["defaultSubagentModel"] === "string") {
        const rawSubModel = changes["defaultSubagentModel"].trim()
        const normalized = rawSubModel.length === 0 || rawSubModel.toLowerCase() === "inherit" ? undefined : rawSubModel
        activeSubagentModel = normalized; session?.setSubagentModel(normalized)
        prefsPatch["subagentModel"] = normalized ?? ""; settingsPatch["subagentModel"] = normalized ?? "inherit"
      }
      if (typeof changes["copyOnSelect"] === "boolean") { copyOnSelectEnabled = changes["copyOnSelect"]; settingsPatch["copyOnSelect"] = copyOnSelectEnabled }
      if (typeof changes["collapsedReadGroups"] === "boolean") { collapsedReadGroupsEnabled = changes["collapsedReadGroups"]; needsTranscriptRemount = true; settingsPatch["collapsedReadGroups"] = collapsedReadGroupsEnabled }
      if (typeof changes["diffContextLines"] === "number") { diffContextLinesSetting = changes["diffContextLines"]; settingsPatch["diffContextLines"] = diffContextLinesSetting }
      if (typeof changes["showTokenSpeed"] === "boolean") { showTokenSpeedSetting = changes["showTokenSpeed"]; needsTranscriptRemount = true; settingsPatch["showTokenSpeed"] = showTokenSpeedSetting }
      if (typeof changes["osc8Hyperlinks"] === "boolean") { osc8HyperlinksEnabled = changes["osc8Hyperlinks"]; needsTranscriptRemount = true }
      if (typeof changes["swarmSeeding"] === "boolean") { prefsPatch["swarmSeeding"] = changes["swarmSeeding"]; settingsPatch["swarmSeeding"] = changes["swarmSeeding"] }
      for (const k of ["autoCompact", "autoCompactThresholdPct", "mouseCapture", "osc8Hyperlinks", "desktopNotifications", "notificationChannel", "tabProgressBar", "dynamicWindowTitle"] as const) {
        if (changes[k] !== undefined) settingsPatch[k] = changes[k]
      }
      if (typeof changes["statusLineCommand"] === "string") {
        const nextCmd = changes["statusLineCommand"].trim()
        const slConfig = nextCmd.length > 0 ? { type: "command", command: nextCmd } : undefined
        settingsPatch["statusLine"] = slConfig; chrome.configureStatusLine(slConfig, process.cwd(), trustGate.trusted)
      }
      if (scope !== "session") {
        if (Object.keys(prefsPatch).length > 0) saveStoredPreferences(prefsPatch as Parameters<typeof saveStoredPreferences>[0])
        try { persistSettingsPatchToScope(settingsPatch, scope, { cwd: process.cwd(), homeDir: os.homedir() }); session?.reloadSettingsCascade() } catch (err) {
          chrome.pushToast({ key: "config-save-err", tier: "warning", message: `Could not persist settings (${scope}): ${errorToString(err)}` })
        }
      }
      if (needsTranscriptRemount) transcript.remountVisible()
      chrome.updateChrome()
    },
    onNotice: (text) => transcript.appendNotice(text, theme.feedback.info),
    onInsertPrompt: (text, submit, pastedContents) => {
      if (pastedContents && pastedContents.length > 0) {
        composer.restoreHistoryRecord(text, pastedContents)
      } else {
        composer.setComposerText(text)
      }
      if (submit) {
        const expanded = composer.pasteRegistry.expandText(text)
        const display = composer.pasteRegistry.expandTextForDisplay(text)
        const images = composer.imageRegistry.extractReferencedAttachments(text)
        composer.pasteRegistry.clear()
        composer.imageRegistry.clear()
        composer.setComposerText("")
        void runPrompt(expanded, {
          displayUserText: display,
          images: images.length > 0 ? images : undefined
        })
      } else {
        input.focus()
        renderer.requestRender()
      }
    },
    onRedraw: () => {
      if (closing) return
      syncActiveViewport()
      if (modalCoordinator.isOpen()) modalCoordinator.renderTop(renderer, modalOverlayBox, theme)
      else { input.focus(); composer.refreshAutocomplete() }
      renderer.requestRender()
    }
  })

  const bindWave2BSessionHandlers = (target: TuiSessionController): void => {
    const seam = target as unknown as ChatSessionWave2BSeam
    seam.setAskUserQuestionHandler?.((request) =>
      promptQuestionModal({
        modalCoordinator, request,
        previewViewportLines: Math.max(6, (renderer.height || 30) - 12),
        onOpenInEditor: async (currentText) => {
          const edited = await runSuspendedExternalEditor(currentText)
          return edited.ok ? edited.text : undefined
        },
        onChange: rerenderTopModalIfOpen,
        onFocusInput: () => input.focus()
      })
    )
  }

  const onSigContResume = (): void => {
    if (closing) return
    if (!isInjectedRenderer) drainTtyInputSync()
    void renderer.resume().then(() => {
      if (closing) return
      if (!isInjectedRenderer) {
        applyTerminalFullBleedBackground(theme.surface.ground)
        stderrInterceptor.install()
      }
      terminalTitle.setState(turnGuard.isActive() ? "busy" : "idle")
      chrome.updateChrome()
      renderer.requestRender()
    })
  }
  if (!isInjectedRenderer) process.on("SIGCONT", onSigContResume)

  const suspendToShell = async (): Promise<void> => {
    if (process.platform === "win32") {
      chrome.pushToast({ key: "suspend-win32", tier: "info", message: "Ctrl+Z job suspend is not supported on Windows." })
      return
    }
    tabProgress.clear()
    terminalTitle.reset()
    stderrInterceptor.dispose()
    try { await renderer.suspend() } catch { /* ignore */ }
    if (!isInjectedRenderer) restoreTerminalSync()
    try { process.kill(process.pid, "SIGTSTP") } catch { onSigContResume() }
  }

  const shutdownCoordinator = new ShutdownCoordinator({
    timeoutMs: 3_000,
    onTimeout: () => { if (!isInjectedRenderer) restoreTerminalSync() }
  })
  let removeSignalHandlers: (() => void) | undefined

  const finishAndExit = async (): Promise<void> => {
    if (closing) return
    closing = true
    resolveFirstFrameGate()
    renderer.off(CliRenderEvents.FRAME, onFirstRenderedFrame)
    if (postFrameWarmupTimer) { clearTimeout(postFrameWarmupTimer); postFrameWarmupTimer = undefined }
    if (firstFrameFallbackTimer) { clearTimeout(firstFrameFallbackTimer); firstFrameFallbackTimer = undefined }
    if (!isInjectedRenderer) process.off("SIGCONT", onSigContResume)
    removeSignalHandlers?.()
    removeSignalHandlers = undefined
    renderer.keyInput.off("paste", onModalRendererPaste)
    unsubscribeWalletRuntime?.()
    unsubscribeWalletRuntime = undefined
    unsubscribePluginSlots()
    pluginSlots.clear()
    if (typeof __PSIONIC_FEATURE_WALLET__ !== "undefined" && __PSIONIC_FEATURE_WALLET__) {
      walletCapabilities.detachDaemonClient()
    }
    if (typingGuardRefreshTimer) { clearTimeout(typingGuardRefreshTimer); typingGuardRefreshTimer = undefined }
    approvalQueue.denyAllPending("Session exited")
    modalCoordinator.clear()
    steerController.clear()
    promptQueue.clear()
    turnGuard.forceReset()
    activeTurnGeneration = undefined
    activeAbort?.abort()
    session?.disposeLsp()
    if (session) await session.disposeTasks().catch(() => {})
    if (activeServerBridge && !options.serverBridge) {
      const b = activeServerBridge
      activeServerBridge = undefined
      await b.close().catch(() => {})
    }
    await uiEffectRunner.disposeAll()
    todoOverlay.dispose()
    chrome.dispose()
    transcript.dispose()
    composer.dispose()
    subagentViewController.dispose()
    tabProgress.dispose()
    terminalTitle.dispose()
    clearIdlePrewarmTimers(false)
    unsubscribePrewarm?.()
    unsubscribePrewarm = undefined
    unsubscribeSubagents?.()
    unsubscribeSubagents = undefined
    mcpManager.disconnectAll()
    if (tbenchController) await tbenchController.stopActiveSession().catch(() => {})
    await shutdownRenderer(renderer)
    if (!isInjectedRenderer) {
      stderrInterceptor.dispose()
      restoreTerminalSync()
      if (process.stdin.isTTY && typeof process.stdin.setRawMode === "function") {
        try { process.stdin.setRawMode(false) } catch { /* ignore */ }
      }
      try { process.stdin.pause(); process.stdin.unref?.() } catch { /* ignore */ }
    }
    resolveExit()
  }

  if (!isInjectedRenderer) {
    shutdownCoordinator.register("tui-session", () => finishAndExit())
    removeSignalHandlers = shutdownCoordinator.installSignalHandlers(["SIGTERM", "SIGHUP"], (exitCode) => {
      restoreTerminalSync()
      process.exit(exitCode)
    })
  }

  // Paint immediately before loading `session.ts` or probing `:8093` (deferred paint-before-connect boot).
  transcript.appendWelcomeHeader()
  const initialBootVerb =
    options.model === "local/muse-glimmer-1.5"
      ? "Starting Muse Glimmer 1.5…"
      : options.model === "local/mistral-5-nano"
        ? "Starting Mistral 5 Nano…"
        : options.model === "local/pq4a"
          ? "Starting PQ4A…"
          : "Starting…"
  chrome.startSpinner(initialBootVerb, false)
  input.focus()
  profiler?.mark("tui-shell-mounted")
  renderer.requestRender()

  firstFrameFallbackTimer = setTimeout(() => {
    firstFrameFallbackTimer = undefined
    if (!closing) {
      composer?.ensureKeymapReady()
    }
    resolveFirstFrameGate()
  }, 16)
  firstFrameFallbackTimer.unref?.()

  if (
    workspaceTrustEnabled && !options.promptForWorkspaceTrust && !trustGate.trusted &&
    (trustGate.artifacts.hasRepoMcpConfig || trustGate.artifacts.hasRepoSettings || trustGate.artifacts.hasRepoHooks)
  ) {
    const trustResult = await promptTrustDialog({
      modalCoordinator, cwd: process.cwd(), canonicalPath: trustGate.canonicalPath, artifacts: trustGate.artifacts
    })
    if (trustResult?.action === "exit") { await finishAndExit(); await exitPromise; return }
    if (trustResult?.trusted) {
      if (trustResult.persist) {
        const { trustWorkspace } = await import("../runtime/trust.ts")
        trustWorkspace(trustGate.canonicalPath, { source: "interactive" })
      }
      trustGate = { ...trustGate, trusted: true, source: "interactive", phase: 2 }
      mcpManager.setWorkspaceTrusted(true)
      chrome.pushToast({ key: "workspace-trusted", tier: "success", message: "Workspace trusted — repo MCP, settings, and hooks enabled." })
    } else {
      chrome.pushToast({ key: "workspace-safe-mode", tier: "warning", message: "Running in safe mode (untrusted workspace). Use /trust to trust later." })
    }
    syncActiveViewport()
    input.focus()
    chrome.updateChrome()
  }

  const refreshSelection = async (nextMode: ExecutionMode): Promise<void> => {
    if (closing) return
    activeMode = nextMode
    const [
      {
        resolveChatSelection,
        formatActivePrewarmStatusSummary,
        getActivePsionicPrewarm,
        subscribePsionicPrewarmState
      }
    ] = await Promise.all([
      import("../chat/provider.ts"),
      ensureMcpManager()
    ])
    if (!isInjectedRenderer && unsubscribePrewarm === undefined && !closing) {
      const syncIdlePrewarmSpinner = (): void => {
        if (closing || activeTurnGeneration !== undefined || activeBusyTaskLabel !== undefined) {
          clearIdlePrewarmTimers(false)
          return
        }
        const activeEp = session?.getEndpoint()
        const active = activeEp ? getActivePsionicPrewarm(activeEp.baseUrl) : undefined
        if (!active) {
          clearIdlePrewarmTimers(true)
          return
        }
        if (showingIdlePrewarmSpinner) {
          chrome.startSpinner(formatActivePrewarmStatusSummary(active), false)
          return
        }
        if (idlePrewarmDelayTimer !== undefined) return
        idlePrewarmDelayTimer = setTimeout(() => {
          idlePrewarmDelayTimer = undefined
          if (closing || activeTurnGeneration !== undefined || activeBusyTaskLabel !== undefined) {
            return
          }
          const latestEp = session?.getEndpoint()
          const latest = latestEp ? getActivePsionicPrewarm(latestEp.baseUrl) : undefined
          if (!latest) return
          showingIdlePrewarmSpinner = true
          chrome.startSpinner(formatActivePrewarmStatusSummary(latest), false)
          if (idlePrewarmTickTimer !== undefined) clearInterval(idlePrewarmTickTimer)
          idlePrewarmTickTimer = setInterval(() => {
            if (closing || activeTurnGeneration !== undefined || activeBusyTaskLabel !== undefined) {
              clearIdlePrewarmTimers(false)
              return
            }
            const curEp = session?.getEndpoint()
            const cur = curEp ? getActivePsionicPrewarm(curEp.baseUrl) : undefined
            if (!cur) {
              clearIdlePrewarmTimers(true)
              return
            }
            chrome.startSpinner(formatActivePrewarmStatusSummary(cur), false)
          }, 900)
          idlePrewarmTickTimer.unref?.()
        }, 180)
        idlePrewarmDelayTimer.unref?.()
      }
      unsubscribePrewarm = subscribePsionicPrewarmState(() => {
        syncIdlePrewarmSpinner()
      })
    }
    if (closing || uiEffectRunner.isDisposed()) return
    let resolved:
      | { readonly ok: true; readonly selection: Awaited<ReturnType<typeof resolveChatSelection>> extends Effect.Effect<infer A, unknown, unknown> ? A : never }
      | { readonly ok: false; readonly error: { readonly message: string } }
    try {
      resolved = await uiEffectRunner.run(
        "resolveChatSelection",
        resolveChatSelection({
          mode: nextMode, baseUrl: options.baseUrl, model: options.model, apiKey: options.apiKey,
          onProgress: (msg) => { if (!closing) chrome.updateSpinnerVerb(msg) }
        }).pipe(Effect.match({
          onSuccess: (selection) => ({ ok: true as const, selection }),
          onFailure: (error) => ({ ok: false as const, error })
        }))
      )
    } catch (err) {
      if (closing || uiEffectRunner.isDisposed()) return
      resolved = { ok: false, error: { message: errorToString(err) } }
    }
    if (closing) return
    if (resolved.ok) {
      const { endpoint, catalog, cloudAuth } = resolved.selection
      if (session) {
        session.updateSelection({ endpoint, catalog, mode: nextMode, cloudAuth })
      } else {
        if (!activeServerBridge && options.resolveServerBridge) {
          activeServerBridge = await options.resolveServerBridge()
        }
        const persistEnabled = options.noSessionPersistence !== true && process.env["PSIONIC_NO_SESSION_PERSISTENCE"] !== "1"
        const transcriptWriter = createSessionTranscript({ cwd: process.cwd(), endpoint, sessionId: options.sessionId, enabled: persistEnabled })
        session = await connectTuiClientSession({
          uiEffectRunner,
          cwd: process.cwd(),
          endpoint,
          catalog,
          mode: nextMode,
          cloudAuth,
          systemPrompt,
          appendSystemPrompt: options.appendSystemPrompt,
          reasoningEffort: activeEffort,
          subagentModel: activeSubagentModel,
          permissionMode: options.permissionMode,
          persistentMode: options.persistent === true || options.goal !== undefined || options.rsi !== undefined,
          coordinatorMode: options.coordinatorMode === true,
          maxGoalContinuations: options.maxContinuations,
          sessionId: options.sessionId,
          sessionName: options.sessionName,
          prefersReducedMotion: effectiveReducedMotion,
          trustedWorkspace: trustGate.trusted,
          additionalDirectories: options.additionalDirectories,
          transcriptWriter,
          serverBridge: activeServerBridge,
          bootLocalPsionicModel: options.bootLocalPsionicModel,
          ensureLocalPsionicPort: options.ensureLocalPsionicPort
        })
        void hydrateWalletFooterBadgeAsync({ allowLiveSync: true })
        transcript.sessionStore.setSessionId(session.getSessionId())
        todoOverlay.bindStore(session.getTodoStore())
        bindWave2BSessionHandlers(session)
        chrome.configureStatusLine(session.getSettingsCascade().settings.statusLine, process.cwd(), trustGate.trusted)
        const malformedWarnings = session.getSettingsWarnings().filter((w) => w.code === "malformed_json")
        if (malformedWarnings.length > 0 && !options.bare) void wave3Modals.openSafetyGuardAsync("invalid-settings", malformedWarnings)
        session.prewarmPrefix()
        unsubscribeSubagents?.()
        unsubscribeSubagents = session.getSubagentRegistry().subscribe(() => {
          if (closing) return
          chrome.refreshAgentPanel()
          if (viewingSubagentId !== undefined) {
            const record = session?.getSubagentRegistry().get(viewingSubagentId)
            if (record) {
              renderSubagentChat(renderer, subagentScrollBox, transcript.getSyntaxStyle(), theme, record, transcript.getThinkingSyntaxStyle(), subagentViewController)
              renderer.requestRender()
            }
          }
        })
      }

      const initialResumeTarget = options.resume ?? (options.continueSession ? "latest" : undefined)
      if (initialResumeTarget && !appliedInitialResume && session) {
        appliedInitialResume = true
        const { importAtifFile, resolveAtifFilePath } = await import("../chat/atif.ts")
        const atifFile = resolveAtifFilePath(initialResumeTarget, process.cwd())
        let loaded: LoadedSession | undefined
        if (atifFile) {
          try { loaded = importAtifFile(atifFile) } catch (error) {
            transcript.appendNotice(`Could not import ATIF trajectory ${atifFile}: ${errorToString(error)}`, theme.feedback.error)
          }
        } else {
          loaded = loadSavedSession(initialResumeTarget, { cwd: process.cwd() })
        }
        if (loaded) {
          const persistEnabled = options.noSessionPersistence !== true && process.env["PSIONIC_NO_SESSION_PERSISTENCE"] !== "1"
          const writer = !persistEnabled
            ? undefined
            : atifFile || options.forkSession === true
              ? createSessionTranscript({ cwd: process.cwd(), endpoint: session.getEndpoint(), sessionId: options.sessionId })
              : openExistingSessionTranscript(loaded.summary.filePath, loaded.summary.sessionId)
          session.restoreLoadedSession(loaded, writer)
          todoOverlay.bindStore(session.getTodoStore())
          transcript.replayRestoredSession(loaded)
          composer.bindSession(
            session.getSessionId(),
            [
              ...loaded.history.filter((m) => m.role === "user").map((m) => m.content),
              ...loaded.restoredTurns.map((t) => t.prompt)
            ]
          )
        } else if (!atifFile && options.resume) {
          transcript.appendNotice(`No saved session matched '${options.resume}' for ${process.cwd()}. Started a fresh session.`, theme.feedback.warning)
        }
      }
      composer.bindSession(session.getSessionId())

      chrome.updateChrome(endpoint)
      const activeBootPrewarm = !isInjectedRenderer ? getActivePsionicPrewarm(endpoint.baseUrl) : undefined
      if (activeBootPrewarm) {
        showingIdlePrewarmSpinner = true
        chrome.startSpinner(formatActivePrewarmStatusSummary(activeBootPrewarm), false)
      } else {
        chrome.stopSpinner()
      }
      composer.refreshAutocomplete()
      if (
        !options.bare &&
        !options.goal &&
        !options.rsi &&
        turnCounter === 0 &&
        !isInjectedRenderer &&
        (endpoint.model === "local/pq4a" || endpoint.provider === "psionic-pq4a")
      ) {
        void import("../chat/modelManager.ts")
          .then((mgr) =>
            mgr.inspectLocalModelsCatalog({
              activeModelId: endpoint.model
            })
          )
          .then((snap) => {
            if (closing || turnCounter > 0 || modalCoordinator.isOpen()) return
            const pq4a = snap.models.find((m) => m.id === "local/pq4a")
            if (pq4a?.checkpoint?.upgradeAvailable && !pq4a.checkpoint.ignored) {
              void wave3Modals.openModalAsync("model-upgrade", { payload: snap })
            }
          })
          .catch(() => {})
      }
      if (options.goal && !appliedInitialGoal && session) {
        appliedInitialGoal = true
        void runPrompt(`/goal ${options.goalBudget !== undefined ? `--budget ${options.goalBudget} ` : ""}${options.goal}`)
      } else if (options.rsi && !appliedInitialGoal && session) {
        appliedInitialGoal = true
        const parts: Array<string> = []
        if (options.rsiBench) parts.push(`--bench ${JSON.stringify(options.rsiBench)}`)
        if (options.rsiCapUsdMicros !== undefined) parts.push(`--cap $${(options.rsiCapUsdMicros / 1_000_000).toFixed(2)}`)
        if (options.rsiCloud) parts.push("--cloud")
        parts.push(options.rsi)
        void runPrompt(`/rsi ${parts.join(" ")}`)
      }
    } else {
      chrome.updateChrome(undefined)
      chrome.stopSpinner(
        cloudCapabilities.cloudEnabled
          ? "Run /login for OpenAgents Cloud or /mode local for local Psionic"
          : "No local Psionic server found. Run 'psionic-code setup' or 'psionic-code models install pq4a'.",
        theme.feedback.error
      )
      transcript.appendNotice(resolved.error.message, theme.feedback.error)
    }
    renderer.requestRender()
  }

  const endpointPromise = firstFrameGate.then(async () => {
    await new Promise<void>((r) => {
      const t = setTimeout(r, 0)
      t.unref?.()
    })
    if (closing) return
    refreshGitBranchAsync()
    if (!options.bare && turnCounter === 0) {
      try {
        cachedRecentSessions = listSavedSessions({ cwd: process.cwd(), limit: 3 })
        if (cachedRecentSessions.length > 0 && !closing && turnCounter === 0) {
          transcript.transcriptWindow.remountVisible({ filter: (entry) => entry.kind === "welcome" })
        }
      } catch { /* ignore */ }
    }
    return refreshSelection(activeMode)
  }).catch(() => {})

  let activeBusyTaskLabel: string | undefined
  const runBusyTask = async (spinnerLabel: string, work: () => Promise<void>, opts?: { readonly errorPrefix?: string; readonly stopOnFinish?: boolean }): Promise<void> => {
    activeBusyTaskLabel = spinnerLabel
    setComposerBusy(true)
    chrome.startSpinner(spinnerLabel, false)
    try {
      await work()
      if (opts?.stopOnFinish) chrome.stopSpinner()
    } catch (error) {
      if (opts?.errorPrefix) {
        transcript.appendNotice(`${opts.errorPrefix}: ${errorToString(error)}`, theme.feedback.error)
        chrome.stopSpinner(`${opts.errorPrefix}.`, theme.feedback.error)
      } else {
        throw error
      }
    } finally {
      activeBusyTaskLabel = undefined
      setComposerBusy(false)
      input.focus()
      renderer.requestRender()
    }
  }

  const handleAuthAndModeAction = async (action: SlashActionResult): Promise<boolean> => {
    const localBuildMsg = (subject: string) => `${subject} is not included in Psionic Code v0.2 (local Psionic build).`

    if (action.kind === "login-browser") {
      if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) {
        if (action.notice) {
          transcript.appendNotice(action.notice, theme.feedback.info)
        }
        let loggedIn = false
        await runBusyTask("Starting OpenAgents browser login…", async () => {
          const { loginWithBrowserOAuth } = await import("../auth/openagentsAuth.ts")
          const auth = await uiEffectRunner.run("auth.browserOAuth", loginWithBrowserOAuth({
            provider: action.provider,
            onUrlReady: (url, opened) => {
              transcript.appendNotice(
                `${opened ? "Opened OpenAgents login in your browser.\nURL: " : "Open this URL in your browser to log in:\n"}${url}\nWaiting for browser approval…`,
                theme.feedback.info
              )
              chrome.updateSpinnerVerb("Waiting for browser approval…")
            }
          }))
          loggedIn = true
          transcript.appendNotice(`Logged in to ${auth.origin} as ${auth.email || auth.label}. Refreshing cloud models…`, theme.feedback.success)
          await refreshSelection(activeMode === "local" ? "auto" : activeMode)
        }, { errorPrefix: "Login failed" })
        if (loggedIn && action.postLoginModel && session) {
          await runPrompt(`/model ${action.postLoginModel}`)
        }
      } else {
        transcript.appendNotice(localBuildMsg("Cloud login"), theme.text.secondary)
      }
      return true
    }
    if (action.kind === "login-email-start") {
      if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) {
        await runBusyTask(`Sending 6-digit login code to ${action.email}…`, async () => {
          const { startMagicEmailLogin } = await import("../auth/openagentsAuth.ts")
          await uiEffectRunner.run("auth.emailStart", startMagicEmailLogin(action.email))
          transcript.appendNotice(`Sent 6-digit login code to ${action.email}.\nFinish with: /login code ${action.email} <6-digits>`, theme.feedback.success)
          chrome.stopSpinner(`Check ${action.email}, then run /login code ${action.email} <6-digits>`, theme.feedback.success)
        }, { errorPrefix: "Email login failed" })
      } else {
        transcript.appendNotice(localBuildMsg("Cloud login"), theme.text.secondary)
      }
      return true
    }
    if (action.kind === "login-email-verify") {
      if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) {
        await runBusyTask("Verifying 6-digit login code…", async () => {
          const { verifyMagicEmailLogin } = await import("../auth/openagentsAuth.ts")
          const auth = await uiEffectRunner.run("auth.emailVerify", verifyMagicEmailLogin(action.email, action.code))
          transcript.appendNotice(`Logged in to ${auth.origin} as ${auth.email || auth.label}. Refreshing cloud models…`, theme.feedback.success)
          await refreshSelection(activeMode === "local" ? "auto" : activeMode)
        }, { errorPrefix: "Code verification failed" })
      } else {
        transcript.appendNotice(localBuildMsg("Cloud login"), theme.text.secondary)
      }
      return true
    }
    if (action.kind === "login-api-key") {
      if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) {
        await runBusyTask("Validating OpenAgents API key…", async () => {
          const { loginWithApiKey } = await import("../auth/openagentsAuth.ts")
          const auth = await uiEffectRunner.run("auth.apiKey", loginWithApiKey(action.apiKey))
          transcript.appendNotice(`Saved API key for ${auth.origin} (${auth.email || auth.label}). Refreshing cloud models…`, theme.feedback.success)
          await refreshSelection(activeMode === "local" ? "auto" : activeMode)
        }, { errorPrefix: "API key login failed" })
      } else {
        transcript.appendNotice(localBuildMsg("Cloud login"), theme.text.secondary)
      }
      return true
    }
    if (action.kind === "logout") {
      if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) {
        await runBusyTask("Logging out…", async () => {
          const { logoutOpenAgents } = await import("../auth/openagentsAuth.ts")
          const removed = await logoutOpenAgents()
          transcript.appendNotice(removed ? "Logged out of OpenAgents Cloud." : "Not currently logged in.", theme.feedback.info)
          await refreshSelection(activeMode === "cloud" ? "auto" : activeMode)
        })
      } else {
        transcript.appendNotice(localBuildMsg("Cloud logout"), theme.text.secondary)
      }
      return true
    }
    if (action.kind === "whoami") { await executeWhoamiAction(); return true }
    if (action.kind === "credits") { await executeCreditsAction(); return true }
    if (action.kind === "claim") { await executeClaimAction(); return true }
    if (action.kind === "provider-updated") {
      await runBusyTask("Refreshing model catalog…", async () => {
        const { discoverAvailableModelsDetailed } = await import("../chat/provider.ts")
        const discovered = await discoverAvailableModelsDetailed({ mode: activeMode })
        if (session) session.updateSelection({ endpoint: session.getEndpoint(), catalog: discovered.models, mode: activeMode, cloudAuth: discovered.cloudAuth })
        chrome.stopSpinner()
        transcript.appendNotice(action.text, theme.feedback.success)
        chrome.updateChrome()
      })
      return true
    }
    if (action.kind === "switch-mode") {
      saveStoredPreferences({ mode: action.mode })
      await runBusyTask(`Switching to ${action.mode} mode…`, () => refreshSelection(action.mode))
      return true
    }
    return false
  }

  const schedulePromptQueueDrain = (opts?: { readonly steerOnly?: boolean | undefined }): void => {
    const hasSteer = steerController.hasPending()
    if (closing || turnGuard.isActive() || (!hasSteer && (opts?.steerOnly || promptQueue.isEmpty()))) return
    setTimeout(() => {
      if (closing || turnGuard.isActive()) return
      const nextSteer = steerController.takeNext()
      if (nextSteer) {
        void runPrompt(nextSteer.text, { displayUserText: nextSteer.displayUserText, images: nextSteer.images })
        return
      }
      if (opts?.steerOnly || promptQueue.isEmpty()) return
      const next = promptQueue.dequeue()
      refreshPromptQueueBar()
      if (next) void runPrompt(next.text, { displayUserText: next.displayUserText, images: next.images })
    }, 0)
  }

  const releaseTurnGeneration = (gen: number, opts?: { readonly skipDrain?: boolean | undefined }): void => {
    if (!turnGuard.finish(gen)) return
    steerController.clearGeneration(gen)
    if (activeTurnGeneration === gen) activeTurnGeneration = undefined
    if (!closing) {
      composer.syncComposerVisualState()
      if (steerController.hasPending()) {
        schedulePromptQueueDrain({ steerOnly: opts?.skipDrain })
      } else if (!opts?.skipDrain) {
        schedulePromptQueueDrain()
      }
    }
  }

  const executeWhoamiAction = async (): Promise<void> => {
    if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) {
      const { fetchOpenAgentsWhoami } = await import("../auth/openagentsAuth.ts")
      const whoami = await fetchOpenAgentsWhoami()
      if (!whoami.loggedIn) {
        transcript.appendNotice(`Not logged in to ${whoami.origin}. Run /login (or /login email <you@domain.com>).`, theme.text.secondary)
      } else {
        const credits = whoami.usdCredits !== undefined ? `\nCredits: $${whoami.usdCredits.toFixed(2)}` : ""
        transcript.appendNotice(`Account: ${whoami.email || whoami.label || whoami.accountId}\nOrigin:  ${whoami.origin}\nMode:    ${activeMode}${credits}`, theme.feedback.success)
      }
      return
    }
    transcript.appendNotice("Account status (/whoami) is not included in Psionic Code v0.2 (local Psionic build).", theme.text.secondary)
  }

  const executeCreditsAction = async (): Promise<void> => {
    if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) {
      const { fetchOpenAgentsCreditStatus } = await import("../auth/openagentsAuth.ts")
      const st = await fetchOpenAgentsCreditStatus()
      if (!st.loggedIn) {
        transcript.appendNotice(`Not logged in to ${st.origin}. Run /login, then /claim to get $10 in free credits (requires GitHub).`, theme.text.secondary)
        return
      }
      if (st.error) {
        transcript.appendNotice(`Could not load credits: ${st.error}`, theme.feedback.error)
        return
      }
      const ghLine = st.githubConnected
        ? `GitHub:  @${st.githubLogin ?? "connected"}`
        : `GitHub:  not connected`
      const grantLine = st.starterClaimed
        ? `Grant:   $10 starter credits claimed`
        : st.starterCapReached
          ? `Grant:   all ${st.starterClaimsCap} starter spots claimed`
          : !st.githubConnected
            ? `Grant:   $10 available (${st.starterClaimsRemaining}/${st.starterClaimsCap} left) — run /claim to connect GitHub`
            : st.githubAccountTooNew
              ? `Grant:   GitHub account must be at least 30 days old`
              : st.githubAlreadyClaimedByOther
                ? `Grant:   @${st.githubLogin ?? "this GitHub account"} already claimed its $10 credits`
                : `Grant:   $10 ready to claim (${st.starterClaimsRemaining}/${st.starterClaimsCap} left) — run /claim`
      transcript.appendNotice(`Credits: ${st.balanceFormatted}\nHelium:  Free while logged in (network-wide $1,000/day cap)\n${ghLine}\n${grantLine}`, theme.feedback.success)
      return
    }
    transcript.appendNotice("OpenAgents Cloud credits (/credits) are not included in the local-only build.", theme.text.secondary)
  }

  const executeClaimAction = async (): Promise<void> => {
    if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) {
      const { claimOpenAgentsCredits, openUrlInBrowser } = await import("../auth/openagentsAuth.ts")
      const res = await claimOpenAgentsCredits()
      if (!res.loggedIn) {
        transcript.appendNotice(`Not logged in to ${res.origin}. Run /login first, then /claim to get $10 credits.`, theme.text.secondary)
        return
      }
      if (res.ok) {
        const bal = res.balanceFormatted ? ` Balance: ${res.balanceFormatted}.` : ""
        transcript.appendNotice(
          res.claimed
            ? `Claimed $10.00 in OpenAgents Cloud credits!${bal}`
            : `Your $10.00 starter credits were already claimed.${bal}`,
          theme.feedback.success
        )
        return
      }
      if (res.code === "github_not_connected") {
        const claimUrl = `${res.origin}/claim`
        const opened = openUrlInBrowser(claimUrl)
        transcript.appendNotice(
          opened
            ? `Opened ${claimUrl} in your browser to connect GitHub and claim $10 credits.\nAfter connecting, run /credits to verify your balance.`
            : `Connect GitHub to claim $10 credits:\n  ${claimUrl}\nAfter connecting, run /credits to verify your balance.`,
          theme.feedback.info
        )
        return
      }
      transcript.appendNotice(res.error ?? "Could not claim credits.", theme.feedback.warning)
      return
    }
    transcript.appendNotice("OpenAgents Cloud credit claiming (/claim) is not included in the local-only build.", theme.text.secondary)
  }

  const executeTuiModeAction = (action: Extract<SlashActionResult, { readonly kind: "tui-mode" }>): void => {
    if (!action.mode) {
      const fallbackNote = resolvedScreenMode.fallbackReason ? ` (auto-fallback: ${resolvedScreenMode.fallbackReason})` : ""
      transcript.appendNotice(`TUI screen mode: ${resolvedScreenMode.preference} (${resolvedScreenMode.screenMode})${fallbackNote}\nUsage: /tui fullscreen | classic | split-footer`, theme.text.secondary)
      return
    }
    const nextScreenMode = preferenceToOpenTuiScreenMode(action.mode)
    screenModePref = tuiScreenModeToLegacyScreenMode(action.mode)
    saveStoredPreferences({ tuiScreenMode: action.mode, screenMode: screenModePref })
    resolvedScreenMode = { preference: action.mode, screenMode: nextScreenMode, source: "preference" }
    const switchedLive = splitFooter.switchScreenModeLive(nextScreenMode)
    if (switchedLive) todoOverlay.setScreenMode(nextScreenMode)
    syncActiveViewport()
    transcript.appendNotice(
      switchedLive
        ? `Switched TUI screen mode to ${action.mode} (${nextScreenMode}) and saved preference.`
        : `Saved TUI screen mode preference '${action.mode}' (${nextScreenMode}) for next launch.`,
      theme.feedback.success
    )
    renderer.requestRender()
  }

  const executeExportAction = async (action: Extract<SlashActionResult, { readonly kind: "export" }>, opts: { readonly isMidTurn?: boolean } = {}): Promise<void> => {
    const isMidTurn = opts.isMidTurn ?? (session?.hasActiveTurn() ?? false)
    if (!session) {
      transcript.appendNotice("No active session to export yet.", theme.feedback.warning)
      if (!isMidTurn) chrome.stopSpinner("No active session to export yet.", theme.feedback.warning)
      return
    }
    try {
      const { copyPathToClipboard, exportSession, exportSubagentAtif, formatExportNotice } = await import("../chat/atif.ts")
      const viewedSubagent = viewingSubagentId !== undefined && !action.allSubagents && action.format !== "markdown"
        ? session.getSubagentRegistry().get(viewingSubagentId)
        : undefined
      const exported = viewedSubagent
        ? exportSubagentAtif({
            record: viewedSubagent as any, cwd: process.cwd(), provider: session.getEndpoint().provider,
            format: action.format && action.format !== "markdown" ? action.format : undefined,
            outputPath: action.outputPath, redact: action.redact, force: action.force
          })
        : (() => {
            const stats = session.getExportStats()
            return exportSession({
              sessionId: session.getSessionId(), cwd: process.cwd(), model: session.getEndpoint().model,
              provider: session.getEndpoint().provider, history: session.getExportHistory(),
              startedAt: session.getStartedAt(), executionMode: session.getMode(), reasoningEffort: session.getReasoningEffort(),
              totalInputTokens: stats.totalInputTokens, totalOutputTokens: stats.totalOutputTokens,
              state: isMidTurn ? "interrupted" : "ended", subagents: session.getSubagentRegistry().listAll() as ReadonlyArray<SubagentRecordView> as any,
              goal: session.getGoalStore().getGoal(), persistentMode: session.isPersistentMode(),
              decisionReceipts: session.getDecisionReceipts(), policyManifest: session.getPolicyManifest(),
              componentSpans: session.getComponentSpans(), format: action.format,
              outputPath: action.outputPath, redact: action.redact, force: action.force
            })
          })()
      const copied = copyPathToClipboard(exported.filePath) || writeOsc52Clipboard(exported.filePath)
      transcript.appendNotice(
        formatExportNotice(exported, viewedSubagent ? { copied, subagentLabel: `${viewedSubagent.subagentType} (${viewedSubagent.id})` } : { copied }),
        theme.feedback.success
      )
      if (!isMidTurn) chrome.stopSpinner(`Exported ${path.basename(exported.filePath)}${copied ? " (path copied)" : ""}`, theme.feedback.success)
    } catch (error) {
      const msg = errorToString(error)
      transcript.appendNotice(`Export failed: ${msg}`, theme.feedback.error)
      if (!isMidTurn) chrome.stopSpinner(`Export failed: ${msg}`, theme.feedback.error)
    }
  }

  const executeDiffAction = async (action: Extract<SlashActionResult, { readonly kind: "diff" }>): Promise<void> => {
    const { readWorkspaceGitDiff } = await import("./diff.ts")
    const diffResult = await readWorkspaceGitDiff(process.cwd(), { staged: action.staged })
    transcript.appendNotice(diffResult.summary, diffResult.ok ? theme.text.secondary : theme.feedback.error)
    transcript.appendDiffBlock(diffResult.lines)
  }

  const executeCheckpointListAction = async (): Promise<void> => {
    const { listGitCheckpoints } = await import("@openagentsinc/agent/checkpoints/gitCheckpointer.ts")
    const list = await listGitCheckpoints(process.cwd())
    if (list.length === 0) {
      transcript.appendNotice("No git checkpoints saved for this repository. Create one with `/checkpoint [label]`.", theme.text.secondary)
      return
    }
    transcript.appendNotice(
      [`Saved git checkpoints (${list.length}):`, ...list.slice(0, 15).map((c, idx) => `  ${String(idx + 1).padStart(2, " ")}. ${c.checkpointId} (${c.commitSha.slice(0, 8)})`), "", "Restore with: /undo [checkpoint-id]"].join("\n"),
      theme.text.secondary
    )
  }

  const executeThemeAction = (action: Extract<SlashActionResult, { readonly kind: "theme" }>): void => {
    saveStoredPreferences({ theme: action.name })
    chrome.applyThemeTokensLive(action.name)
    transcript.appendNotice(`Switched theme to '${action.name}' (${activeThemeName}).`, theme.feedback.success)
  }

  const executeConfigAction = async (action: Extract<SlashActionResult, { readonly kind: "config" }>): Promise<void> => {
    if (action.action === "open") { await wave3Modals.openModalAsync("config"); return }
    const key = (action.key ?? "").trim().toLowerCase()
    const val = (action.value ?? "").trim().toLowerCase()
    if (key === "theme" && isThemePreferenceName(val)) {
      saveStoredPreferences({ theme: val })
      chrome.applyThemeTokensLive(val)
      transcript.appendNotice(`Switched theme to '${val}' (${activeThemeName}).`, theme.feedback.success)
      return
    }
    if ((key === "screenmode" || key === "screen" || key === "tuiscreenmode") &&
        (val === "alternate-screen" || val === "inline" || val === "fullscreen" || val === "classic")) {
      executeTuiModeAction({ kind: "tui-mode", mode: val === "fullscreen" || val === "classic" ? val : legacyScreenModeToTuiScreenMode(val) })
      return
    }
    openConfigPicker()
  }

  const executeBashEscapePrompt = async (rawCommand: string): Promise<void> => {
    const cmd = stripBashEscapePrefix(rawCommand).trim()
    if (cmd.length === 0) return
    transcript.appendUserMessage(`! ${cmd}`)
    const bashTurnGen = turnGuard.beginDispatch()
    if (bashTurnGen === undefined) {
      chrome.pushToast({ key: "bash-busy", tier: "warning", message: "Wait for the current action before running !bash." })
      return
    }
    activeTurnGeneration = bashTurnGen
    turnGuard.markRunning(bashTurnGen)
    composer.syncComposerVisualState()

    const bashAbort = new AbortController()
    activeAbort = bashAbort
    const bashCallId = `bash-escape-${Date.now()}`
    const liveTools = new ChatAppToolStreamManager()
    transcript.setActiveTurnLiveTools(liveTools)
    const cardBox = new BoxRenderable(renderer, { id: `psionic-bash-escape-${bashCallId}`, width: "100%", marginTop: 1, flexDirection: "column" })
    const cardItemId = transcript.nextTranscriptItemId("bash-escape")
    let finalToolInput: ToolRenderInput | undefined
    const renderBashCard = (): BoxRenderable => {
      if (!finalToolInput) return transcript.createNoticeNode(`! ${cmd}`, theme.text.secondary)
      return createToolCallRenderable(renderer, renderToolCall(finalToolInput, transcript.buildToolRenderContext()), theme)
        ?? transcript.createNoticeNode(`! ${cmd}`, theme.text.secondary)
    }
    transcript.transcriptWindow.push({ id: cardItemId, kind: "tool", estimatedLines: 4, initialNode: cardBox, pinned: true, createNode: renderBashCard })
    liveTools.startTool(
      { id: bashCallId, name: "bash", summary: cmd, rawArgs: JSON.stringify({ command: cmd }) },
      { renderer, turnContent: cardBox, getContext: transcript.buildToolRenderContext, onGroupChange: () => renderer.requestRender() }
    )
    terminalTitle.setState("busy")
    tabProgress.setIndeterminate()
    chrome.startSpinner(`Running !${cmd.slice(0, 48)}…`, true)

    try {
      const res = await executeBashEscapeCommand(cmd, {
        cwd: session?.getCwd() ?? process.cwd(), signal: bashAbort.signal,
        onOutput: (stream, chunk) => {
          if (closing) return
          liveTools.updateProgress({ id: bashCallId, name: "bash", detail: chunk.trim(), chunk, stream }, { renderer, getContext: transcript.buildToolRenderContext })
          renderer.requestRender()
        }
      })
      const previewFirstLine =
        res.stdout.split("\n").map((l) => l.trim()).find((l) => l.length > 0) ??
        res.stderr.split("\n").map((l) => l.trim()).find((l) => l.length > 0) ??
        (res.aborted ? "Interrupted" : res.exitCode === 0 ? "(no output)" : `exit ${res.exitCode}`)
      finalToolInput = liveTools.finishTool(
        {
          id: bashCallId, name: "bash", summary: cmd, preview: previewFirstLine,
          ok: !res.aborted && res.exitCode === 0, durationMs: res.durationMs,
          stdout: res.stdout, stderr: res.stderr,
          fullOutput: [res.stdout, res.stderr].filter((s) => s.length > 0).join("\n"),
          exitCode: res.exitCode
        },
        { renderer, turnContent: cardBox, getContext: transcript.buildToolRenderContext }
      )
      transcript.transcriptWindow.updateItem(cardItemId, { pinned: false, estimatedLines: Math.max(2, res.stdout.split("\n").length + res.stderr.split("\n").length) })
      if (finalToolInput) splitFooter.emitToolResult(finalToolInput)
      if (session) (session as unknown as ChatSessionWave2BSeam).appendBashEscapeContext?.({ command: cmd, stdout: res.stdout, stderr: res.stderr, exitCode: res.exitCode })
      chrome.stopSpinner(
        res.aborted ? `Interrupted !${cmd.slice(0, 40)}` : `!${cmd.slice(0, 40)} exited ${res.exitCode} (${formatDurationHuman(res.durationMs)})`,
        res.aborted ? theme.feedback.warning : res.exitCode === 0 ? theme.feedback.success : theme.feedback.error
      )
      terminalTitle.setState("idle")
      tabProgress.clear()
      refreshGitBranchAsync()
    } finally {
      activeAbort = undefined
      transcript.setActiveTurnLiveTools(undefined)
      liveTools.dispose()
      releaseTurnGeneration(bashTurnGen)
      if (!closing) { input.focus(); chrome.updateChrome(); renderer.requestRender() }
    }
  }

  const createUnconnectedFallbackSession = async () =>
    createUnconnectedSlashController({ cwd: process.cwd(), mode: activeMode, reasoningEffort: activeEffort })

  const openTodosModal = (store: import("../tools/extraTools.ts").TodoStore): void => {
    composer.closeAutocomplete()
    const { descriptor } = createTodosModalDescriptor({
      getTodoStore: () => session?.getTodoStore() ?? store,
      getOverlayMode: () => todoOverlay.getDisplayMode(),
      onCycleOverlayMode: () => todoOverlay.toggleDisplayMode(),
      onClearTodos: () => {
        ;(session?.getTodoStore() ?? store).clear()
        chrome.pushToast({ key: "todos-cleared", tier: "info", message: "Cleared session todos." })
      },
      onClose: () => {
        syncActiveViewport()
        input.focus()
        renderer.requestRender()
      }
    })
    modalCoordinator.pushDescriptor(descriptor, (r, c, th) => renderTodosModal(r, c, th, descriptor.getState()))
    syncActiveViewport()
    renderer.requestRender()
  }

  const handleOutputActionOverlays = async (action: Extract<SlashActionResult, { readonly kind: "output" }>): Promise<boolean> => {
    if (action.openModal === "todos" && session) { openTodosModal(session.getTodoStore()); return true }
    if (action.openModal && (await wave3Modals.openModalAsync(action.openModal, { args: action.modalArgs, payload: action.modalPayload }))) return true
    if (action.openPicker === "model") return (await wave3Modals.openModalAsync("model")) || (openModelPicker(), true)
    if (action.openPicker === "theme") { openThemePicker(); return true }
    if (action.openPicker === "config") return (await wave3Modals.openModalAsync("config")) || (openConfigPicker(), true)
    if (action.openPicker === "mcp") return (await wave3Modals.openModalAsync("mcp")) || (openMcpPicker(), true)
    if (action.openPicker === "find") { openTranscriptSearch(action.searchQuery ?? ""); return true }
    return false
  }

  const handleSharedSlashAction = async (action: SlashActionResult, isMidTurn: boolean): Promise<boolean> => {
    if (action.kind === "exit") { await finishAndExit(); return true }
    if (action.kind === "tui-mode") { executeTuiModeAction(action); return true }
    if (action.kind === "todos-overlay") {
      if (action.action === "show") todoOverlay.setDisplayMode("auto", true)
      else if (action.action === "compact") todoOverlay.setDisplayMode("compact", true)
      else if (action.action === "hide") todoOverlay.setDisplayMode("hidden", true)
      else if (action.action === "clear") todoOverlay.sync()
      transcript.appendNotice(action.text, theme.feedback.info)
      chrome.pushToast({ key: "todo-overlay-mode", tier: "info", dedupeMode: "replace", message: action.text })
      chrome.updateChrome()
      splitFooter.syncStickyFooter()
      renderer.requestRender()
      return true
    }
    if (action.kind === "export") {
      if (action.openModal === "export" && (await wave3Modals.openModalAsync("export"))) return true
      await executeExportAction(action, { isMidTurn })
      return true
    }
    if (action.kind === "diff") {
      if (await wave3Modals.openModalAsync("diff", { args: action.staged ? "staged" : "" })) return true
      await executeDiffAction(action)
      return true
    }
    if (action.kind === "checkpoint-list") { await executeCheckpointListAction(); return true }
    if (action.kind === "theme") { executeThemeAction(action); return true }
    if (action.kind === "config") { await executeConfigAction(action); return true }
    if (action.kind === "permission-changed") { transcript.appendNotice(action.text, theme.feedback.info); chrome.updateChrome(); return true }
    if (action.kind === "persistent-changed" || action.kind === "coordinator-changed") {
      transcript.appendNotice(action.text, action.enabled ? theme.feedback.success : theme.text.secondary)
      chrome.updateChrome()
      return true
    }
    if (action.kind === "plugin-studio-draft") {
      if (!session?.runPluginStudioWorkflow) {
        transcript.appendNotice("Plugin Studio requires an active local session.", theme.feedback.warning)
        return true
      }
      chrome.startSpinner("Running Psionic Gym in isolated scratch…", false)
      try {
        const outcome = await session.runPluginStudioWorkflow(action.rawInput)
        if (outcome.actionCardTuiNode !== undefined) {
          try {
            pluginSlots.mountSlot("plugin-studio", "action-card", outcome.actionCardTuiNode)
          } catch {
            // Ignore malformed studio card AST
          }
        } else if (outcome.kind === "confirmed") {
          pluginSlots.unmountSlot("plugin-studio", "action-card")
        }
        transcript.appendNotice(
          outcome.text,
          outcome.kind === "error" ? theme.feedback.error : theme.feedback.info
        )
      } finally {
        chrome.stopSpinner()
        chrome.updateChrome()
        splitFooter.syncStickyFooter()
        renderer.requestRender()
      }
      return true
    }
    return false
  }

  const executeSafeImmediateSlashCommand = async (trimmed: string): Promise<void> => {
    if (isHostSlashCommandEnabled("rewind", session) && /^\/(?:rewind|undo)\s*$/i.test(trimmed)) { openRewindModal(); return }
    if (isHostSlashCommandEnabled("status", session) && /^\/status\s*$/i.test(trimmed) && (await wave3Modals.openModalAsync("config", { initialTab: "status" }))) return
    if (isHostSlashCommandEnabled("usage", session) && /^\/usage\s*$/i.test(trimmed) && (await wave3Modals.openModalAsync("config", { initialTab: "usage" }))) return
    const activeOrFallback = session ?? (await createUnconnectedFallbackSession())
    const action = activeOrFallback.handleInput(trimmed)
    if (await handleSharedSlashAction(action, true)) return
    if (action.kind === "whoami") { await executeWhoamiAction(); return }
    if (action.kind === "credits") { await executeCreditsAction(); return }
    if (action.kind === "claim") { await executeClaimAction(); return }
    if (action.kind === "output") {
      if (!(await handleOutputActionOverlays(action))) { transcript.appendNotice(action.text, theme.text.secondary); chrome.updateChrome() }
      return
    }
    if (action.kind === "mcp" && action.action === "status") {
      await ensureMcpManager()
      if (action.interactive) await wave3Modals.openModalAsync("mcp")
      else transcript.appendNotice(mcpManager.formatStatus(), theme.text.secondary)
      return
    }
    if (action.kind === "rsi-cloud-action") {
      if (!session) { transcript.appendNotice("No active session for Cloud RSI action yet.", theme.feedback.warning); return }
      const { invokeOpenAgentsRsiAction } = await import("../chat/rsiMode.ts")
      const rsiInput: Record<string, unknown> = { workspaceDir: process.cwd() }
      if (action.loopRef) rsiInput["loopId"] = action.loopRef
      if (action.capUsdMicros !== undefined) rsiInput["monthlyCapUsdMicros"] = action.capUsdMicros
      const res = await invokeOpenAgentsRsiAction({ verb: action.verb, input: rsiInput, auth: session.getCloudAuth() })
      transcript.appendNotice(
        res.ok ? `Cloud RSI (${res.action}):\n${JSON.stringify(res.result, null, 2)}` : `Cloud RSI (${res.action}) failed: ${res.error}`,
        res.ok ? theme.feedback.success : theme.feedback.error
      )
      chrome.updateChrome()
    }
  }

  const runPrompt = async (
    raw: string,
    opts?: {
      readonly displayUserText?: string | false | undefined
      readonly images?: ReadonlyArray<ChatImageAttachment> | undefined
      readonly pastes?: ReadonlyArray<StoredPasteEntry> | undefined
      readonly priority?: PromptQueuePriority | undefined
      readonly delivery?: PromptDeliveryMode | undefined
    }
  ): Promise<void> => {
    const trimmed = raw.trim()
    if (trimmed.length === 0) return
    const handleBusySubmission = async (): Promise<void> => {
      if (isSafeImmediateSlashCommand(trimmed, session?.getSlashCommandDescriptors())) { await executeSafeImmediateSlashCommand(trimmed); return }
      const delivery: PromptDeliveryMode =
        activeBusyTaskLabel !== undefined ? "queue" : (opts?.delivery ?? "steer")
      if (delivery === "queue") {
        promptQueue.enqueue(trimmed, opts?.priority ?? "next", {
          displayUserText: typeof opts?.displayUserText === "string" ? opts.displayUserText : undefined,
          images: opts?.images,
          pastes: opts?.pastes
        })
        refreshPromptQueueBar()
        return
      }
      // Default ("steer"): interrupt the active turn chain right away and dispatch
      // this message as soon as the interrupted turn finishes unwinding.
      steerController.stage({
        text: trimmed,
        displayUserText: opts?.displayUserText,
        images: opts?.images
      })
      if (activeTurnGeneration !== undefined) {
        steerController.markActiveTurnSteered(activeTurnGeneration)
      }
      approvalQueue.denyAllPending("Steered by user")
      chrome.startSpinner("Steering…", true)
      activeAbort?.abort()
      renderer.requestRender()
    }
    if (turnGuard.isActive()) { await handleBusySubmission(); return }
    const turnGen = turnGuard.beginDispatch()
    if (turnGen === undefined) { await handleBusySubmission(); return }
    activeTurnGeneration = turnGen
    composer.syncComposerVisualState()
    let skipDrain = false
    try {
      skipDrain = (await executePromptBody(trimmed, turnGen, opts))?.wasInterrupted === true
    } finally {
      releaseTurnGeneration(turnGen, { skipDrain })
      if (!closing) { input.focus(); renderer.requestRender() }
    }
  }

  const executePromptBody = async (
    trimmed: string,
    turnGen: number,
    opts?: { readonly displayUserText?: string | false | undefined; readonly images?: ReadonlyArray<ChatImageAttachment> | undefined }
  ): Promise<{ readonly wasInterrupted?: boolean | undefined } | void> => {
    if (!session) await endpointPromise
    if (steerController.isGenerationSteered(turnGen)) return { wasInterrupted: true }
    if (isHostSlashCommandEnabled("rewind", session) && /^\/(?:rewind|undo)\s*$/i.test(trimmed)) { openRewindModal(); return }
    if (session && isHostSlashCommandEnabled("status", session) && /^\/status\s*$/i.test(trimmed) && (await wave3Modals.openModalAsync("config", { initialTab: "status" }))) return
    if (session && isHostSlashCommandEnabled("usage", session) && /^\/usage\s*$/i.test(trimmed) && (await wave3Modals.openModalAsync("config", { initialTab: "usage" }))) return

    const activeOrFallback = session ?? (await createUnconnectedFallbackSession())
    const action = activeOrFallback.handleInput(trimmed)
    if (action.kind === "exit" || action.kind === "tui-mode") { await handleSharedSlashAction(action, false); return }
    if (await handleAuthAndModeAction(action)) return

    if (!session) {
      if (action.kind === "output") {
        if (action.switchedEffort) { activeEffort = action.switchedEffort; saveStoredPreferences({ reasoningEffort: action.switchedEffort }) }
        transcript.appendNotice(action.text, theme.text.secondary)
        return
      }
      transcript.appendNotice(
        cloudCapabilities.cloudEnabled
          ? "No inference endpoint connected yet. Run /login for OpenAgents Cloud or /mode local for local Psionic."
          : "No local Psionic server found. Run 'psionic-code setup' or 'psionic-code models install pq4a'.",
        theme.feedback.error
      )
      return
    }

    if (await handleSharedSlashAction(action, false)) return
    if (action.kind === "clear") {
      session.getSubagentRegistry().clearAll()
      todoOverlay.sync()
      transcript.clearForNewSession()
      chrome.refreshAgentPanel()
      chrome.stopSpinner()
      chrome.updateChrome()
      return
    }
    if (action.kind === "output") {
      if (await handleOutputActionOverlays(action)) return
      if (action.switchedEndpoint) {
        const sw = action.switchedEndpoint
        if (
          sw.provider === "psionic-pq4a" ||
          sw.provider === "psionic-nemochonk" ||
          sw.provider === "psionic-glimmer"
        ) {
          const targetPort =
            sw.provider === "psionic-nemochonk"
              ? 8095
              : sw.provider === "psionic-glimmer"
                ? 8096
                : 8093
          let healthy = false
          try {
            const hRes = await fetch(`http://127.0.0.1:${targetPort}/health`, {
              signal: AbortSignal.timeout(500)
            })
            healthy = hRes.ok
          } catch {
            healthy = false
          }
          if (!healthy && session.ensureLocalPsionicPort) {
            const portModelLabel =
              targetPort === 8096
                ? "Muse Glimmer 1.5"
                : targetPort === 8095
                  ? "Mistral 5 Nano"
                  : "PQ4A"
            await runBusyTask(
              `Starting ${portModelLabel}…`,
              async () => {
                const booted = await session!.ensureLocalPsionicPort!(targetPort, { onProgress: chrome.updateSpinnerVerb })
                if (!booted) return
                const bootedEndpoint = {
                  provider: sw.provider,
                  protocol: "openai" as const,
                  baseUrl: booted.baseUrl,
                  model: booted.id,
                  ...(booted.contextWindowTokens !== undefined
                    ? { contextLimit: booted.contextWindowTokens }
                    : {})
                }
                session!.setEndpoint(bootedEndpoint)
                saveStoredPreferences({ model: booted.id, provider: sw.provider, baseUrl: booted.baseUrl })
                await refreshSelection(activeMode)
                if (
                  session!.getEndpoint().baseUrl !== bootedEndpoint.baseUrl ||
                  session!.getEndpoint().model !== bootedEndpoint.model
                ) {
                  session!.setEndpoint(bootedEndpoint)
                }
                const cleanLabel = booted.label.split(" · ")[0]?.trim() || booted.label
                transcript.appendNotice(`Switched to ${cleanLabel}.`, theme.feedback.success)
                session!.prewarmPrefix()
                chrome.updateChrome()
              },
              { errorPrefix: `Failed to start ${portModelLabel}`, stopOnFinish: true }
            )
            return
          }
        }
        saveStoredPreferences({ model: sw.model, provider: sw.provider, baseUrl: sw.baseUrl })
        session.prewarmPrefix()
      }
      if (action.switchedSubagentModel !== undefined) {
        activeSubagentModel = action.switchedSubagentModel.length > 0 ? action.switchedSubagentModel : undefined
        saveStoredPreferences({ subagentModel: action.switchedSubagentModel })
      }
      if (action.switchedSubagentEffort !== undefined) {
        saveStoredPreferences({ subagentEffort: action.switchedSubagentEffort })
      }
      if (action.switchedEffort) { activeEffort = action.switchedEffort; saveStoredPreferences({ reasoningEffort: action.switchedEffort }) }
      transcript.appendNotice(action.text, theme.text.secondary)
      chrome.updateChrome()
      return
    }
    if (action.kind === "tbench") {
      transcript.appendUserMessage(action.rawCommand)
      setComposerBusy(true)
      chrome.startSpinner("Running Terminal-Bench…", false)
      try {
        const ctrl = await ensureTBenchController()
        const result = await ctrl.executeSlashCommand(action.rawCommand, {
          conversationId: session.getTranscriptSessionId(), progress: transcript.createTBenchProgressCallbacks()
        })
        chrome.updateChrome()
        if (result.kind === "error") { chrome.stopSpinner("Terminal-Bench command failed.", theme.feedback.error); transcript.appendNotice(result.error, theme.feedback.error); return }
        if (result.kind === "markdown") { chrome.stopSpinner(); transcript.appendMarkdownBlock(result.markdown); return }
        chrome.stopSpinner()
        transcript.appendMarkdownBlock(result.headerMarkdown)
        releaseTurnGeneration(turnGen, { skipDrain: true })
        await runPrompt(result.agentPrompt, { displayUserText: false })
        if (!closing && result.shouldAutoVerify && ctrl.getActiveSession() !== null) {
          const verifyGen = turnGuard.beginDispatch()
          if (verifyGen !== undefined) { activeTurnGeneration = verifyGen; turnGuard.markRunning(verifyGen); composer.syncComposerVisualState() }
          chrome.startSpinner(`Verifying ${result.task.slug}…`, false)
          try {
            const verified = await ctrl.verifyActiveSession(transcript.createTBenchProgressCallbacks())
            chrome.stopSpinner()
            if (verified) transcript.appendMarkdownBlock(verified.markdown)
          } finally {
            if (verifyGen !== undefined) releaseTurnGeneration(verifyGen)
            chrome.updateChrome(); input.focus(); renderer.requestRender()
          }
        }
        return
      } finally {
        setComposerBusy(false); chrome.updateChrome(); input.focus(); renderer.requestRender()
      }
    }
    if (action.kind === "resume") {
      if (!action.selector) { openResumePicker(false); return }
      const { importAtifFile, resolveAtifFilePath } = await import("../chat/atif.ts")
      const atifFile = resolveAtifFilePath(action.selector, process.cwd())
      let loaded: LoadedSession | undefined
      if (atifFile) {
        try { loaded = importAtifFile(atifFile) } catch (error) {
          transcript.appendNotice(`Could not import ATIF trajectory ${atifFile}: ${errorToString(error)}`, theme.feedback.error)
          return
        }
      } else {
        loaded = loadSavedSession(action.selector, { cwd: process.cwd() })
      }
      if (!loaded) {
        transcript.appendNotice(`No saved session matched '${action.selector}'. Run /resume to open the interactive session picker.`, theme.feedback.warning)
        return
      }
      applyLoadedSession(loaded, Boolean(atifFile))
      return
    }
    if (action.kind === "fork") {
      const forkedWriter = createSessionTranscript({ cwd: process.cwd(), endpoint: session.getEndpoint() })
      session.forkToTranscript(forkedWriter)
      todoOverlay.sync()
      transcript.sessionStore.setSessionId(session.getSessionId())
      transcript.appendNotice(forkedWriter ? `Forked session into ${forkedWriter.sessionId} (${forkedWriter.filePath}).` : "Forked session in memory.", theme.feedback.success)
      chrome.updateChrome()
      return
    }
    if (action.kind === "compact") {
      setComposerBusy(true)
      activeAbort = new AbortController()
      chrome.startSpinner("Compacting conversation context…", true)
      try {
        const result = await uiEffectRunner.run("session.compactHistory", session.compactHistoryWithDecision(action.focus, { driver: action.driver, signal: activeAbort.signal }))
        transcript.appendNotice(
          result.beforeMessages === 0
            ? result.summary
            : `Compacted ${result.beforeMessages} messages → ${result.afterMessages} (~${result.beforeTokens.toLocaleString("en-US")} → ~${result.afterTokens.toLocaleString("en-US")} est. tok)${result.usedModel ? "" : " [local summary]"}.\n\n${result.summary}`,
          result.beforeMessages === 0 ? theme.text.secondary : theme.feedback.success
        )
        chrome.stopSpinner(); chrome.updateChrome()
      } finally {
        activeAbort = undefined
        if (chrome.isSpinnerRunning()) chrome.stopSpinner()
        setComposerBusy(false); input.focus(); renderer.requestRender()
      }
      return
    }
    if (action.kind === "checkpoint-save") {
      const { saveGitCheckpoint } = await import("@openagentsinc/agent/checkpoints/gitCheckpointer.ts")
      const saved = await saveGitCheckpoint({ cwd: process.cwd(), checkpointId: action.label ?? `manual-${Date.now()}` })
      transcript.appendNotice(saved.ok ? `Saved git checkpoint '${saved.checkpointId}' (${saved.refName})` : `Checkpoint failed: ${saved.error ?? "unknown error"}`, saved.ok ? theme.feedback.success : theme.feedback.error)
      return
    }
    if (action.kind === "rewind") {
      if (action.ok && (action.rewoundTurns ?? 0) > 0 && action.mode !== "code-only") transcript.rebuildTranscriptFromSession()
      transcript.appendNotice(action.text, action.ok ? theme.feedback.success : theme.feedback.warning)
      chrome.updateChrome()
      return
    }
    if (action.kind === "checkpoint-undo") {
      const { listGitCheckpoints, restoreGitCheckpoint } = await import("@openagentsinc/agent/checkpoints/gitCheckpointer.ts")
      const targetCwd = session.getCwd()
      const targetId = action.checkpointId ?? (await listGitCheckpoints(targetCwd))[0]?.checkpointId
      if (!targetId) { transcript.appendNotice("No turn snapshots or git checkpoints available to rewind.", theme.feedback.warning); return }
      const restored = await restoreGitCheckpoint({ cwd: targetCwd, checkpointId: targetId })
      if (restored.ok) {
        session.getFileStateCache().clear()
        transcript.appendNotice(`Restored workspace to git checkpoint '${restored.checkpointId}'.`, theme.feedback.success)
        chrome.updateChrome()
      } else {
        transcript.appendNotice(`Rewind failed: ${restored.error ?? "unknown error"}`, theme.feedback.error)
      }
      return
    }
    if (action.kind === "trust-changed") {
      mcpManager.setWorkspaceTrusted(action.trusted)
      session.setDynamicTools(mcpManager.getWorkspaceTools())
      transcript.appendNotice(action.text, action.trusted ? theme.feedback.success : theme.feedback.warning)
      return
    }
    if (action.kind === "mcp") {
      if (action.action === "status" && action.interactive) { await wave3Modals.openModalAsync("mcp"); return }
      if (action.action === "refresh") { mcpManager.refreshDiscovery(); transcript.appendNotice(mcpManager.formatStatus(), theme.text.secondary); return }
      if (action.action === "status") { transcript.appendNotice(mcpManager.formatStatus(), theme.text.secondary); return }
      if (action.action === "disconnect") {
        const target = action.target ?? "all"
        if (target === "all") {
          mcpManager.disconnectAll(); session.setDynamicTools([])
          transcript.appendNotice("Disconnected all MCP servers.", theme.feedback.info)
        } else {
          const ok = mcpManager.disconnectServer(target)
          session.setDynamicTools(mcpManager.getWorkspaceTools())
          transcript.appendNotice(ok ? `Disconnected MCP server '${target}'.` : `Unknown MCP server '${target}'.`, ok ? theme.feedback.info : theme.feedback.warning)
        }
        return
      }
      if (action.action === "connect") {
        const target = action.target ?? "all"
        await runBusyTask(`Connecting MCP (${target})…`, async () => {
          const targets = target === "all" ? mcpManager.listServers().filter((s) => !s.spec.disabled).map((s) => s.spec.name) : [target]
          if (targets.length === 0) {
            transcript.appendNotice("No enabled MCP servers discovered. Add `.mcp.json` or `~/.openagents/psionic-code/mcp.json`.", theme.feedback.warning)
          } else {
            const results: Array<string> = []
            for (const serverName of targets) {
              chrome.updateSpinnerVerb(`Connecting MCP '${serverName}'…`)
              results.push((await mcpManager.connectServer(serverName)).message)
            }
            session!.setDynamicTools(mcpManager.getWorkspaceTools())
            transcript.appendNotice(results.join("\n"), theme.feedback.success)
          }
        }, { stopOnFinish: true })
        return
      }
    }
    if (action.kind === "boot-local-psionic") {
      await runBusyTask(`Booting ${action.spec.label}…`, async () => {
        if (!session?.bootLocalPsionicModel) {
          throw new Error("Local Psionic sidecar launcher is unavailable in this session.")
        }
        const booted = await session.bootLocalPsionicModel(action.spec, { onProgress: chrome.updateSpinnerVerb })
        const bootedEndpoint = {
          provider: booted.provider,
          protocol: "openai" as const,
          baseUrl: booted.baseUrl,
          model: booted.model,
          ...(booted.contextWindowTokens !== undefined ? { contextLimit: booted.contextWindowTokens } : {})
        }
        session.setEndpoint(bootedEndpoint)
        saveStoredPreferences({ model: booted.model, provider: booted.provider, baseUrl: booted.baseUrl })
        await refreshSelection(activeMode)
        if (
          session.getEndpoint().baseUrl !== bootedEndpoint.baseUrl ||
          session.getEndpoint().model !== bootedEndpoint.model
        ) {
          session.setEndpoint(bootedEndpoint)
        }
        transcript.appendNotice(`Started & switched to ${action.spec.label} (${booted.baseUrl}).`, theme.feedback.success)
        session.prewarmPrefix()
        chrome.updateChrome()
      }, { errorPrefix: `Failed to boot ${action.spec.label}`, stopOnFinish: true })
      return
    }
    if (action.kind === "rsi-cloud-action") {
      await runBusyTask(`Calling OpenAgents Cloud RSI (${action.verb})…`, async () => {
        const { invokeOpenAgentsRsiAction } = await import("../chat/rsiMode.ts")
        const rsiInput: Record<string, unknown> = { workspaceDir: process.cwd() }
        if (action.loopRef) rsiInput["loopId"] = action.loopRef
        if (action.capUsdMicros !== undefined) rsiInput["monthlyCapUsdMicros"] = action.capUsdMicros
        const res = await invokeOpenAgentsRsiAction({ verb: action.verb, input: rsiInput, auth: session!.getCloudAuth() })
        transcript.appendNotice(
          res.ok ? `Cloud RSI (${res.action}):\n${JSON.stringify(res.result, null, 2)}` : `Cloud RSI (${res.action}) failed: ${res.error}`,
          res.ok ? theme.feedback.success : theme.feedback.error
        )
        chrome.updateChrome()
      }, { stopOnFinish: true })
      return
    }
    if (action.kind === "skill-fork") {
      setComposerBusy(true)
      activeAbort = new AbortController()
      chrome.startSpinner(`Running forked skill /${action.skillName}…`, true)
      try {
        const res = await uiEffectRunner.run(
          `skill.fork:${action.skillName}`,
          session.runForkedSkill(action.skillName, action.args, {
            signal: activeAbort.signal, onProgress: (detail) => chrome.updateSpinnerVerb(`/${action.skillName} · ${detail}`)
          })
        )
        transcript.appendNotice(res.content, res.ok ? theme.text.primary : theme.feedback.error)
        chrome.stopSpinner()
      } finally {
        activeAbort = undefined
        if (chrome.isSpinnerRunning()) chrome.stopSpinner()
        setComposerBusy(false); chrome.updateChrome(); input.focus(); renderer.requestRender()
      }
      return
    }
    let effectiveActionPrompt =
      action.kind === "prompt" || action.kind === "goal-run" || action.kind === "rsi-run"
        ? action.prompt
        : ""
    if (action.kind === "goal-run" || action.kind === "rsi-run") {
      transcript.appendNotice(action.notice, theme.feedback.info)
      if (
        action.kind === "rsi-run" &&
        action.loop &&
        action.loop.mode === "local" &&
        action.loop.shiftCount === 0
      ) {
        const { isInferenceOptimizationLoop, materializeRsiInferenceTheoryGate } = await import(
          "../chat/rsiMode.ts"
        )
        if (isInferenceOptimizationLoop(action.loop)) {
          const ep = session.getEndpoint()
          const gated = await materializeRsiInferenceTheoryGate({
            loop: action.loop,
            cwd: session.getCwd(),
            baseUrl: ep.provider.startsWith("psionic") ? ep.baseUrl : undefined
          })
          effectiveActionPrompt = gated.prompt
          if (gated.report.warning) {
            transcript.appendNotice(gated.report.warning, theme.feedback.warning)
          } else if (gated.loop.ceilingTokPerSec !== undefined) {
            transcript.appendNotice(
              `Wrote THEORY.md (${gated.loop.pctOfCeiling?.toFixed(1) ?? "0.0"}% of ${gated.loop.ceilingTokPerSec.toFixed(1)} tok/s ceiling).`,
              theme.feedback.info
            )
          }
        }
      }
      chrome.updateChrome()
    }
    if (action.kind !== "prompt" && action.kind !== "goal-run" && action.kind !== "rsi-run") return

    if (viewingSubagentId !== undefined) {
      const registry = session.getSubagentRegistry()
      const targetRecord = registry.get(viewingSubagentId)
      if (targetRecord) {
        if (targetRecord.status === "running") {
          chrome.stopSpinner("Subagent is still running. Press x in the panel to stop it.", theme.feedback.warning)
          return
        }
        if (!session.sendSubagentFollowUp) {
          chrome.stopSpinner("Subagent follow-up is unavailable on remote sessions.", theme.feedback.warning)
          return
        }
        setComposerBusy(true)
        activeAbort = new AbortController()
        chrome.startSpinner(`Messaging ${targetRecord.subagentType} subagent…`, true)
        try {
          await uiEffectRunner.run(
            `subagent.followUp:${targetRecord.id}`,
            session.sendSubagentFollowUp(targetRecord.id, effectiveActionPrompt, {
              signal: activeAbort.signal, onProgress: (detail) => chrome.updateSpinnerVerb(`Subagent · ${detail}`)
            })
          )
          chrome.stopSpinner()
        } finally {
          activeAbort = undefined
          if (chrome.isSpinnerRunning()) chrome.stopSpinner()
          setComposerBusy(false); input.focus(); renderer.requestRender()
        }
        return
      }
    }

    if (action.kind !== "goal-run" && action.kind !== "rsi-run" && opts?.displayUserText !== false) {
      transcript.appendUserMessage(typeof opts?.displayUserText === "string" ? opts.displayUserText : effectiveActionPrompt)
    }

    todoOverlay.onTurnStarted()
    const { ChatTurnEvent } = await import("../chat/provider.ts")
    let nextLoopPrompt: string | undefined = effectiveActionPrompt
    let anyTurnInterrupted = false
    while (nextLoopPrompt !== undefined && !closing) {
      if (steerController.isGenerationSteered(turnGen)) {
        anyTurnInterrupted = true
        break
      }
      const promptToSend = nextLoopPrompt
      nextLoopPrompt = undefined
      const turnStartedAt = Date.now()
      const statsBefore = session.getStats()
      let wasInterrupted = false
      let hadError = false
      let turnFinalText = ""

      setComposerBusy(true)
      turnCounter += 1
      activeAbort = new AbortController()
      const signal = activeAbort.signal
      activeTurnReceivedFirstToken = false
      activeTurnStreamTokens = 0
      let lastLiveChromeRefreshAt = 0
      const maybeRefreshLiveChrome = (now: number): void => {
        if (now - lastLiveChromeRefreshAt >= 1_000) { lastLiveChromeRefreshAt = now; chrome.updateChrome() }
      }
      chrome.stalledRetryTracker.startTurn(turnStartedAt)
      terminalTitle.setState("busy")
      tabProgress.setIndeterminate()
      const activeEp = session.getEndpoint()
      const isLocalTurnModel =
        activeEp.provider === "psionic-qwen4" ||
        activeEp.provider === "psionic-nemochonk" ||
        activeEp.provider === "psionic-glimmer" ||
        activeEp.model.startsWith("local/")
      const localModelDisplay =
        activeEp.model === "local/muse-glimmer-1.5"
          ? "Muse Glimmer 1.5"
          : activeEp.model === "local/mistral-5-nano"
            ? "Mistral 5 Nano"
            : activeEp.model === "local/pq4a"
              ? "PQ4A"
              : activeEp.model
      const initialVerb =
        session.getGoalStore().getGoal()?.status === "active"
          ? "Pursuing goal…"
          : isLocalTurnModel
            ? `Preparing ${localModelDisplay}…`
            : "Working…"
      clearIdlePrewarmTimers(false)
      chrome.startSpinner(initialVerb, true)

      if (isLocalTurnModel && session.ensureLocalPsionicPort) {
        const localPort =
          activeEp.provider === "psionic-nemochonk" || activeEp.model === "local/mistral-5-nano"
            ? 8095
            : activeEp.provider === "psionic-glimmer" || activeEp.model === "local/muse-glimmer-1.5"
              ? 8096
              : 8093
        let localHealthy = false
        try {
          const hRes = await fetch(`http://127.0.0.1:${localPort}/health`, {
            signal: AbortSignal.timeout(400)
          })
          localHealthy = hRes.ok
        } catch {
          localHealthy = false
        }
        if (!localHealthy && !signal.aborted) {
          chrome.updateSpinnerVerb(`Starting ${localModelDisplay}…`)
          chrome.renderSpinnerFrame()
          renderer.requestRender()
          try {
            await session.ensureLocalPsionicPort(localPort, {
              onProgress: (msg) => {
                chrome.updateSpinnerVerb(msg)
                chrome.renderSpinnerFrame()
                renderer.requestRender()
              }
            })
          } catch {
            // Fall through so streamTurn surfaces the structured provider error
          }
        }
      }

      const liveTurn = transcript.beginLiveTurn(turnCounter, promptToSend)
      const toolRawArgsMap = new Map<string, string>()
      const draftToolCalls = new Map<number, string>()
      let enteredResponse = false
      let hadToolError = false
      const turnEditedFiles: Array<string> = []
      const turnToolNames: Array<string> = []

      const requestToolApprovalStructured = (request: ToolApprovalRequest): Promise<StructuredToolApprovalDecision> => {
        approvalQueue.setComposerText(input.plainText)
        const promise = approvalQueue.enqueueStructured(request)
        const current = approvalQueue.getCurrent()
        if (current) {
          terminalTitle.setState("waiting-approval", { toolName: current.request.toolName })
          tabProgress.setPaused()
          desktopNotifier.notifyApprovalNeeded(current.request.toolName)
          chrome.stopSpinner(`Awaiting approval (${approvalQueue.size} pending) · ${current.request.toolName}`, theme.feedback.warning)
        }
        return promise
      }

      const finalizeReasoningSnapshot = (trimmed: string, writeToBlock: boolean): void => {
        liveTurn.setLiveState({ finalizedReasoningSnapshot: trimmed })
        if (writeToBlock) liveTurn.ensureThinkingBlock().setContent(trimmed)
        liveTurn.finalizeThinkingHeader()
        liveTurn.setLiveState({ finalizedReasoningElapsedMs: liveTurn.getLiveState().currentRoundReasoningElapsedMs })
      }

      try {
        await uiEffectRunner.run(
          `session.streamTurn:${turnCounter}`,
          session.streamTurn(promptToSend, {
            signal, onApprovalRequest: requestToolApprovalStructured,
            images: promptToSend === action.prompt && opts?.images && opts.images.length > 0 ? opts.images : undefined
          }).pipe(
            Stream.runForEach((event) =>
              Effect.sync(() => {
                ChatTurnEvent.match(event, {
                  ReasoningDelta: ({ text }) => {
                    const now = Date.now(), st = liveTurn.getLiveState()
                    activeTurnReceivedFirstToken = true
                    activeTurnStreamTokens += Math.max(1, Math.round(text.length / 4))
                    chrome.stalledRetryTracker.recordStreamActivity(now)
                    const firstChunk = st.reasoningStartedAt === undefined
                    if (firstChunk) { liveTurn.setLiveState({ reasoningStartedAt: now }); chrome.updateSpinnerVerb("Thinking…") }
                    if (transcript.getShowThinking()) liveTurn.ensureThinkingBlock()
                    liveTurn.recordThinkingDelta(text)
                    liveTurn.setLiveState({ accumulatedReasoning: st.accumulatedReasoning + text, reasoningDirty: true })
                    liveTurn.throughputTracker.recordChunk(text.length, now)
                    maybeRefreshLiveChrome(now); liveTurn.scheduleStreamFlush(text.length, firstChunk)
                  },
                  Delta: ({ text }) => {
                    const now = Date.now(), st = liveTurn.getLiveState()
                    activeTurnReceivedFirstToken = true
                    activeTurnStreamTokens += Math.max(1, Math.round(text.length / 4))
                    chrome.stalledRetryTracker.recordStreamActivity(now)
                    const firstReplyChunk = !enteredResponse
                    if (firstReplyChunk) { enteredResponse = true; liveTurn.flushStreamBuffers(); liveTurn.finalizeThinkingHeader(); chrome.updateSpinnerVerb("Streaming…") }
                    liveTurn.ensureReplyBlock()
                    liveTurn.recordProseDelta(text)
                    liveTurn.setLiveState({ accumulated: st.accumulated + text, replyDirty: true })
                    liveTurn.throughputTracker.recordChunk(text.length, now)
                    maybeRefreshLiveChrome(now); liveTurn.scheduleStreamFlush(text.length, firstReplyChunk)
                  },
                  ToolCallDraft: ({ index, name, deltaChars }) => {
                    const now = Date.now()
                    activeTurnReceivedFirstToken = true
                    activeTurnStreamTokens += Math.max(1, Math.round(deltaChars / 4))
                    chrome.stalledRetryTracker.recordStreamActivity(now)
                    liveTurn.flushStreamBuffers(); liveTurn.finalizeThinkingHeader()
                    const md = liveTurn.getLiveMarkdown()
                    if (md && md.streaming) md.streaming = false
                    const isNewCall = !draftToolCalls.has(index)
                    draftToolCalls.set(index, name)
                    liveTurn.throughputTracker.recordChunk(deltaChars, now)
                    if (isNewCall) {
                      const count = draftToolCalls.size
                      const allSame = count > 1 && new Set(draftToolCalls.values()).size === 1
                      chrome.updateSpinnerVerb(
                        count === 1 ? (name === "agent" ? "Preparing subagent delegation…" : `Preparing ${name}…`)
                          : allSame && name === "agent" ? `Preparing ${count} subagent delegations…` : `Preparing ${count} tool calls…`
                      )
                    }
                    liveTurn.updateLiveMetrics(now); renderer.requestRender()
                  },
                  ToolCallReady: () => {
                    chrome.stalledRetryTracker.recordStreamActivity(Date.now())
                  },
                  ToolCallStart: ({ id, name, summary, rawArgs }) => {
                    chrome.stalledRetryTracker.recordStreamActivity(Date.now())
                    activeTurnReceivedFirstToken = true; enteredResponse = false; draftToolCalls.clear()
                    liveTurn.resetRoundBlocksForNextStep()
                    if (rawArgs !== undefined) toolRawArgsMap.set(id, rawArgs)
                    const startedInput = liveTurn.liveToolManager.startTool(
                      { id, name, summary, rawArgs },
                      { renderer, turnContent: liveTurn.turnContent, getContext: transcript.buildToolRenderContext, onGroupChange: () => { if (!closing) renderer.requestRender() } }
                    )
                    liveTurn.recordToolPart(startedInput)
                    const running = liveTurn.liveToolManager.getRunningCount()
                    chrome.stalledRetryTracker.setActiveToolsCount(running)
                    if (running > 0) transcript.blinkController.start()
                    chrome.updateSpinnerVerb(name === "agent" ? "Delegating to subagent…" : `Running ${name}…`)
                    chrome.updateChrome(); renderer.requestRender()
                  },
                  ToolCallProgress: (ev) => {
                    chrome.stalledRetryTracker.recordStreamActivity(Date.now())
                    const ext = ev as unknown as {
                      readonly id: string; readonly name: string; readonly detail: string
                      readonly chunk?: string | undefined; readonly stream?: "stdout" | "stderr" | undefined
                      readonly stdout?: string | undefined; readonly stderr?: string | undefined
                      readonly progressPercent?: number | undefined; readonly elapsedMs?: number | undefined
                      readonly timeoutMs?: number | undefined; readonly totalBytes?: number | undefined
                      readonly totalLines?: number | undefined
                    }
                    const updatedInput = liveTurn.liveToolManager.updateProgress(ext, { renderer, getContext: transcript.buildToolRenderContext })
                    if (updatedInput) liveTurn.recordToolPart(updatedInput)
                    if (ext.name === "agent") chrome.updateSpinnerVerb(`Subagent · ${ext.detail}`)
                    renderer.requestRender()
                  },
                  SystemOneNotice: ({ component, summary, fallback }) => {
                    chrome.stalledRetryTracker.recordStreamActivity(Date.now())
                    if (component === "round_discard") {
                      enteredResponse = false
                      draftToolCalls.clear()
                      liveTurn.discardCurrentRoundBlocks()
                      renderer.requestRender()
                      return
                    }
                    if (component === "round_advance") {
                      enteredResponse = false
                      draftToolCalls.clear()
                      liveTurn.resetRoundBlocksForNextStep()
                      renderer.requestRender()
                      return
                    }
                    const retrySpec = parseRetryCountdownNotice(summary)
                    if (retrySpec) { chrome.stalledRetryTracker.scheduleRetry(retrySpec); chrome.renderSpinnerFrame(); return }
                    if (
                      component === "engine_status" ||
                      (!fallback &&
                        (component === "health_generate" ||
                          component === "compaction" ||
                          component === "ttsr" ||
                          component === "monitor"))
                    ) {
                      if (summary.trim().length > 0) {
                        chrome.updateSpinnerVerb(summary.trim())
                        chrome.renderSpinnerFrame()
                        chrome.updateChrome()
                        renderer.requestRender()
                      }
                      return
                    }
                    if (summary.trim().length > 0) { liveTurn.appendTurnNotice(summary, theme.text.muted); renderer.requestRender() }
                  },
                  ToolCallResult: (ev) => {
                    chrome.stalledRetryTracker.recordStreamActivity(Date.now())
                    const ext = ev as unknown as {
                      readonly id: string; readonly name: string; readonly summary: string; readonly preview: string
                      readonly ok: boolean; readonly durationMs: number; readonly fullOutput?: string | undefined
                      readonly stdout?: string | undefined; readonly stderr?: string | undefined; readonly exitCode?: number | undefined
                      readonly totalBytes?: number | undefined; readonly totalLines?: number | undefined
                      readonly persistedDiff?: PersistedToolDiffMetadata | undefined
                    }
                    const finishedInput = liveTurn.liveToolManager.finishTool(
                      { ...ext, rawArgs: toolRawArgsMap.get(ext.id) },
                      { renderer, turnContent: liveTurn.turnContent, getContext: transcript.buildToolRenderContext }
                    )
                    liveTurn.recordToolPart(finishedInput)
                    turnToolNames.push(ext.name)
                    if (!ext.ok) hadToolError = true
                    if (ext.persistedDiff?.filePath) turnEditedFiles.push(ext.persistedDiff.filePath)
                    const stillRunning = liveTurn.liveToolManager.getRunningCount()
                    chrome.stalledRetryTracker.setActiveToolsCount(stillRunning)
                    if (stillRunning === 0) transcript.blinkController.stop()
                    chrome.updateSpinnerVerb("Working…"); chrome.updateChrome(); renderer.requestRender()
                  },
                  Done: ({ text, reasoning, metrics }) => {
                    liveTurn.clearStreamFlushTimer(); draftToolCalls.clear(); transcript.blinkController.stop(); chrome.stalledRetryTracker.reset()
                    const st = liveTurn.getLiveState()
                    if (
                      transcript.getShowThinking() && reasoning.length > 0 &&
                      (st.accumulatedReasoning.length > 0 || (!liveTurn.getThinkingBlock() && liveTurn.preToolSteps.length === 0 && liveTurn.liveToolManager.getCompletedInputs().length === 0))
                    ) {
                      liveTurn.setLiveState({ accumulatedReasoning: reasoning })
                      finalizeReasoningSnapshot(reasoning.trim(), true)
                    } else if (st.accumulatedReasoning.trim().length > 0) {
                      finalizeReasoningSnapshot(st.accumulatedReasoning.trim(), false)
                    }
                    turnFinalText = text
                    liveTurn.setLiveState({ accumulated: text, turnFinalText: text })
                    const md = liveTurn.ensureReplyBlock()
                    const displayFinal = prepareMarkdownForDisplay(text)
                    md.content = displayFinal.length > 0 ? displayFinal : "(empty response)"; md.streaming = false
                    if (metrics) {
                      liveTurn.setLiveState({ finalizedMetricsSnapshot: metrics })
                      liveTurn.metricsText.content = showTokenSpeedSetting ? formatTurnMetrics(metrics) : ""
                    }
                    const doneState = liveTurn.getLiveState()
                    liveTurn.finalizeTurnItem({
                      reasoning: doneState.finalizedReasoningSnapshot, reasoningElapsedMs: doneState.finalizedReasoningElapsedMs,
                      preToolSteps: liveTurn.preToolSteps.length > 0 ? [...liveTurn.preToolSteps] : undefined,
                      tools: liveTurn.liveToolManager.getCompletedInputs(), reply: turnFinalText, metrics
                    })
                    terminalTitle.setState("idle"); tabProgress.clear()
                    desktopNotifier.notifyTurnComplete(Date.now() - turnStartedAt)
                    const turnProvenance = session?.getLastTurnCapabilityProvenance?.() ?? []
                    if (turnProvenance.length > 0) {
                      splitFooter.emitProvenancePills(turnProvenance)
                    }
                    chrome.stopSpinner(); chrome.updateChrome()
                    void composer.ghostController.requestNextPrompt(
                      { lastUserPrompt: promptToSend, lastAssistantResponse: turnFinalText, editedFiles: turnEditedFiles, toolNames: turnToolNames, hadToolError },
                      { currentInput: input.plainText, isStreaming: false }
                    ).catch(() => {})
                  }
                })
              })
            )
          )
        )
      } catch (error) {
        liveTurn.clearStreamFlushTimer(); draftToolCalls.clear(); transcript.blinkController.stop(); chrome.stalledRetryTracker.reset()
        if (closing) { wasInterrupted = true; break }
        const st = liveTurn.getLiveState()
        const isEmptyTurn =
          transcript.sessionStore.isTurnEmpty(liveTurn.turnItemId) &&
          st.accumulated.length === 0 &&
          st.accumulatedReasoning.length === 0 &&
          liveTurn.preToolSteps.length === 0 &&
          liveTurn.liveToolManager.getCompletedInputs().length === 0
        if (signal.aborted) {
          wasInterrupted = true; terminalTitle.setState("idle"); tabProgress.clear()
          const wasSteered = steerController.isGenerationSteered(turnGen)
          if (wasSteered) {
            if (!activeTurnReceivedFirstToken && isEmptyTurn) {
              liveTurn.removeTurnItem()
            } else {
              if (liveTurn.getThinkingBlock() && st.accumulatedReasoning.length > 0) finalizeReasoningSnapshot(st.accumulatedReasoning.trim(), true)
              const md = liveTurn.ensureReplyBlock()
              turnFinalText = st.accumulated.length > 0 ? `${st.accumulated}\n\n_[steered]_` : "_[steered]_"
              liveTurn.setLiveState({ turnFinalText }); md.content = prepareMarkdownForDisplay(turnFinalText); md.streaming = false
              liveTurn.interruptTurnItem(turnFinalText)
            }
            chrome.stopSpinner("Steering…", theme.text.accent)
          } else if (!activeTurnReceivedFirstToken && isEmptyTurn && composer.restorePreTtftSnapshot()) {
            liveTurn.removeTurnItem()
            chrome.stopSpinner("Cancelled before first token — prompt restored.", theme.feedback.info)
            chrome.pushToast({ key: "pre-ttft-restore", tier: "info", message: "Cancelled before first token — prompt restored to composer." })
          } else {
            if (liveTurn.getThinkingBlock() && st.accumulatedReasoning.length > 0) finalizeReasoningSnapshot(st.accumulatedReasoning.trim(), true)
            const md = liveTurn.ensureReplyBlock()
            turnFinalText = st.accumulated.length > 0 ? `${st.accumulated}\n\n_[cancelled]_` : "_[cancelled]_"
            liveTurn.setLiveState({ turnFinalText }); md.content = prepareMarkdownForDisplay(turnFinalText); md.streaming = false
            liveTurn.interruptTurnItem(turnFinalText); chrome.stopSpinner("Interrupted.", theme.feedback.warning)
          }
          chrome.updateChrome()
        } else {
          hadError = true; terminalTitle.setState("error"); tabProgress.setError()
          if (isEmptyTurn) { liveTurn.removeTurnItem() } else {
            if (liveTurn.getThinkingBlock() && st.accumulatedReasoning.length > 0) finalizeReasoningSnapshot(st.accumulatedReasoning.trim(), false)
            const rb = liveTurn.getReplyBox()
            if (rb && st.accumulated.length === 0) evictChildFromContainer(liveTurn.turnContent, rb)
            turnFinalText = st.accumulated; liveTurn.setLiveState({ turnFinalText }); liveTurn.failTurnItem()
          }
          transcript.appendNotice(`Error: ${errorToString(error)}`, theme.feedback.error)
          chrome.stopSpinner("Turn failed.", theme.feedback.error); chrome.updateChrome()
        }
      } finally {
        liveTurn.dispose(); chrome.stalledRetryTracker.reset(); activeAbort = undefined; activeTurnStreamTokens = 0
        todoOverlay.onTurnSettled()
        if (chrome.isSpinnerRunning()) chrome.stopSpinner()
        if (!closing) refreshGitBranchAsync()
      }

      if (closing) break
      if (steerController.isGenerationSteered(turnGen) || steerController.hasPending()) {
        anyTurnInterrupted = true
        break
      }
      if (hadError) {
        if (session.getGoalStore().getGoal()?.status === "active") { session.getGoalStore().setStatus("blocked"); chrome.updateChrome() }
        break
      }

      const statsAfter = session.getStats()
      const tokensDelta = statsAfter.totalInputTokens + statsAfter.totalOutputTokens - (statsBefore.totalInputTokens + statsBefore.totalOutputTokens)
      if (wasInterrupted) anyTurnInterrupted = true
      const continuation = session.evaluatePostTurnContinuation({
        tokensDelta, elapsedSeconds: Math.max(0, Math.round((Date.now() - turnStartedAt) / 1000)),
        emptyResponse: turnFinalText.trim().length === 0, wasInterrupted
      })
      chrome.updateChrome()

      if (continuation.kind === "goal-continuation") {
        transcript.appendNotice(`Goal continuation #${continuation.goal.continuationTurns} · ${continuation.goal.tokensUsed.toLocaleString("en-US")} tok (esc to pause)`, theme.text.muted)
        nextLoopPrompt = continuation.prompt
      } else if (continuation.kind === "goal-budget-wrapup") {
        transcript.appendNotice("Goal reached token budget — wrapping up…", theme.feedback.warning); nextLoopPrompt = continuation.prompt
      } else if (continuation.kind === "rsi-continuation") {
        transcript.appendNotice(`RSI Shift #${continuation.loop.shiftCount + 1} (${continuation.loop.loopId} · ${continuation.loop.tokensUsed.toLocaleString("en-US")} tok · esc to pause)`, theme.text.muted)
        nextLoopPrompt = continuation.prompt
      } else if (continuation.kind === "rsi-budget-wrapup") {
        transcript.appendNotice("RSI reached shift/token budget — wrapping up…", theme.feedback.warning); nextLoopPrompt = continuation.prompt
      } else if (continuation.kind === "persistent-followup") {
        transcript.appendNotice("Persistent mode follow-up — closing remaining open todos…", theme.text.muted); nextLoopPrompt = continuation.prompt
      } else if ((session.getGoalStore().getGoal() || session.getRsiStore().getLoop()) && continuation.reason !== "Turn finished.") {
        transcript.appendNotice(continuation.reason, theme.feedback.info)
      }
    }

    return { wasInterrupted: anyTurnInterrupted }
  }

  options.onReady?.({
    finishAndExit,
    runPrompt,
    setComposerText: (text) => composer.setComposerText(text),
    sessionStore: transcript.sessionStore,
    uiEffectRunner,
    modalCoordinator,
    wave3Modals,
    todoOverlay,
    pluginSlots
  })

  try {
    await exitPromise
  } finally {
    await activeServerBridge?.close()
  }
}
