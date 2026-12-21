/**
 * Main fullscreen/split-footer OpenTUI shell orchestrator (`launchChatTui`),
 * wiring layout, `ARC-05` `PluginTuiSlotRegistry`, `chrome`, `transcript`,
 * `modalDispatcher`, `approvalQueue`, `composer`, and shutdown lifecycle.
 */
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { performance } from "node:perf_hooks"
import {
  BoxRenderable,
  CliRenderEvents,
  createCliRenderer,
  getTreeSitterClient,
  type CliRenderer,
  type PasteEvent,
  type Renderable,
  type TextRenderable
} from "@opentui/core"
import { cloudCapabilities } from "#capabilities/cloud"
import type { SlashActionResult } from "../../chat/commandRegistry.ts"
import { walletCapabilities } from "#capabilities/wallet"
import {
  formatPermissionModeLabel,
  persistPermissionRuleToSettings,
  type AgentPermissionMode,
  type PermissionRule,
  type PermissionUpdateScope
} from "../../chat/permissions.ts"
import {
  DEFAULT_REASONING_EFFORT,
  legacyScreenModeToTuiScreenMode,
  readStoredPreferences,
  resolvePreferenceTuiScreenMode,
  saveStoredPreferences,
  tuiScreenModeToLegacyScreenMode,
  type PreferenceTuiScreenMode,
  type ReasoningEffortProfile,
  type ScreenModePreference
} from "../../chat/preferences.ts"
import type { ExecutionMode } from "../../chat/provider.ts"
import {
  createSessionTranscript,
  listSavedSessions,
  openExistingSessionTranscript,
  type LoadedSession,
  type SavedSessionSummary
} from "../../chat/transcript.ts"
import type { TuiSessionController } from "../../contracts/sessionView.ts"
import { isWorkspaceTrustFeatureEnabled } from "../../features.ts"
import type { McpElicitationRequest } from "../../mcp/client.ts"
import { ensureLoopbackNoProxy } from "../../runtime/network.ts"
import {
  ShutdownCoordinator,
  applyTerminalFullBleedBackground,
  drainTtyInputSync,
  restoreTerminalDefaultBackgroundSync,
  restoreTerminalSync
} from "../../runtime/shutdown.ts"
import { PSIONIC_CODE_NAME } from "../../version.ts"
import { ApprovalQueueController, renderApprovalPanel } from "../approvalPanel.ts"
import {
  buildWelcomeHeaderRenderable,
  createChromeController,
  createTuiShellLayout,
  resolveEffectiveReducedMotion
} from "../chromeHelpers.ts"
import type { ClientServerBridgeLike } from "../clientSession.ts"
import { DEFAULT_COMPOSER_PLACEHOLDER, createComposerController } from "../composerController.ts"
import { openInExternalEditor } from "../composerHelpers.ts"
import { TranscriptSearchController, type ConfigItemPayload, type ConfigSettingKey } from "../interactivePickers.ts"
import { formatDisplayPath, getComposerChromeStyle } from "../layout.ts"
import {
  createChatAppModalCoordinator,
  createOverlayPickerController,
  createWave3ModalDispatcher,
  persistSettingsPatchToScope,
  promptQuestionModal,
  promptTrustDialog,
  type Wave3ModalDispatcher
} from "../modalDispatcher.ts"
import { PluginTuiSlotRegistry } from "../pluginSlots.ts"
import {
  PromptQueue,
  SteerController,
  TurnLifecycleGuard,
  renderPromptQueueBar
} from "../promptQueue.ts"
import { SplitFooterController, buildSplitFooterRendererInit } from "../splitFooter/index.ts"
import { RenderSlot } from "../state/renderSlot.ts"
import { SubagentViewController, renderSubagentChat } from "../subagentView.ts"
import {
  DesktopNotifier,
  MODIFY_OTHER_KEYS_ENABLE,
  StderrInterceptor,
  TabProgressController,
  TerminalTitleController,
  copyToClipboardUnified,
  preferenceToOpenTuiScreenMode,
  resolveKeyboardProtocolConfig,
  resolveTuiScreenMode,
  type ResolvedTuiScreenMode
} from "../terminalProtocol.ts"
import {
  clampThemeToColorDepth,
  detectTerminalColorDepth,
  resolveThemePreset,
  type ThemePreferenceName,
  type ThemePresetName
} from "../theme.ts"
import { TodoOverlayController } from "../todoOverlay.ts"
import { createTranscriptController } from "../transcriptController.ts"
import { createUiEffectRunner } from "../uiEffectRunner.ts"
import { createChatAppActionHandlers, type ChatAppActionHandlers } from "./slashAndBashActions.ts"
import {
  createChatAppTurnAndSelectionController,
  type ChatAppTurnAndSelectionController
} from "./turnStreamRunner.ts"
import {
  configureBundledOpenTuiRenderLib,
  createLazyMcpManagerProxy,
  createTBenchAutocompleteCoordinator,
  createWalletFooterCoordinator,
  errorToString,
  queryGitBranchAsync,
  shutdownRenderer,
  type ChatAppContext,
  type ChatSessionWave2BSeam,
  type LaunchChatTuiOptions
} from "./typesAndEnvSetup.ts"

export async function launchChatTui(options: LaunchChatTuiOptions = {}, executeExportOverride?: (ctx: ChatAppContext, action: Extract<SlashActionResult, { readonly kind: "export" }>, opts?: { readonly isMidTurn?: boolean }) => Promise<void>): Promise<void> {
  const launchStartedAtMs = performance.now()
  const profiler = options.profiler
  const isInjectedRenderer = options.renderer !== undefined
  ensureLoopbackNoProxy()
  if (!isInjectedRenderer) configureBundledOpenTuiRenderLib()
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
  let trustGate: Awaited<ReturnType<typeof import("../../runtime/trust.ts")["resolveWorkspaceTrustGate"]>> = workspaceTrustEnabled
    ? await (await import("../../runtime/trust.ts")).resolveWorkspaceTrustGate(process.cwd(), {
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

  const { mcpManager, ensureMcpManager } = createLazyMcpManagerProxy({
    cwd: process.cwd(),
    mcpConfigs: options.mcpConfigs,
    strictMcpConfig: options.strictMcpConfig,
    getInitialTrusted: () => trustGate.trusted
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
  let lastAutoCopiedSelection = ""
  let welcomeSubtitleText: TextRenderable | undefined
  let welcomeCardModelText: TextRenderable | undefined
  let welcomeCardEndpointText: TextRenderable | undefined
  let resolveExit!: () => void
  const exitPromise = new Promise<void>((resolve) => { resolveExit = resolve })
  let resolveFirstFrameGate!: () => void
  const firstFrameGate = new Promise<void>((resolve) => { resolveFirstFrameGate = resolve })

  let approvalQueue!: ApprovalQueueController
  let wave3Modals!: Wave3ModalDispatcher
  let composer!: ReturnType<typeof createComposerController>
  let todoOverlay!: TodoOverlayController
  let actionHandlers!: ChatAppActionHandlers
  let turnController!: ChatAppTurnAndSelectionController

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
  const tbenchCoordinator = createTBenchAutocompleteCoordinator({
    isClosing: () => closing,
    isFirstFrameRecorded: () => firstFrameRecorded,
    getSession: () => session
  })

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
        void tbenchCoordinator.hydrateTBenchAutocompleteTasksAsync()
        warmHighlighter().catch(() => {})
        void walletCoordinator.hydrateWalletFooterBadgeAsync()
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
    getTBenchFooterBadge: () => tbenchCoordinator.getLoadedController()?.getFooterBadge(),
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

  if (typeof __PSIONIC_FEATURE_WALLET__ !== "undefined" && __PSIONIC_FEATURE_WALLET__) {
    footerWalletText.onMouseDown = () => {
      if (closing || !walletCapabilities.walletEnabled) return
      void wave3Modals.openModalAsync("wallet")
    }
  }
  const walletCoordinator = createWalletFooterCoordinator({
    isClosing: () => closing,
    getActiveServerBridge: () => activeServerBridge,
    hasResolveServerBridge: Boolean(options.resolveServerBridge),
    isSovereignPluginEnabled: () => session?.isPluginEnabled?.("psionic/oa-sovereign") !== false,
    onBadge: (badge) => chrome.setWalletBalanceText(badge)
  })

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
    queryGitBranchAsync(process.cwd(), (resolved) => {
      if (closing) return
      if (resolved !== cachedGitBranch) {
        cachedGitBranch = resolved
        chrome.updateChrome()
      }
    })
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
      void turnController.runPrompt(`/mode ${nextMode}`)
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
    onRunPrompt: (raw) => turnController.runPrompt(raw)
  })
  overlayPickersRef = overlayPickers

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
    void import("../rewindModal.ts").then(({ createRewindModalDescriptor, renderRewindModal }) => {
      if (closing || session !== targetSession) return
      const { descriptor } = createRewindModalDescriptor({
        store, cwd: targetSession.getCwd(),
        onResolve: (result) => {
          if (!session || result.action === "cancel") { input.focus(); renderer.requestRender(); return }
          if (result.action === "summarize") {
            input.focus()
            void turnController.runPrompt(`/compact${result.summarizeNote ? ` ${result.summarizeNote}` : ""}`)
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
    const { createMcpElicitationHandler, renderElicitationModal } = await import("../elicitationModal.ts")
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

  composer = createComposerController({
    renderer, inputBox, promptGlyph, input, autocompleteBox, scrollBox, subagentScrollBox, footerRightText,
    promptQueue, mcpManager, modalCoordinator, transcriptSearch,
    getWave3Modals: () => wave3Modals, getApprovalQueue: () => approvalQueue,
    getSession: () => session, getTheme: () => theme, isClosing: () => closing,
    isTurnActive: () => turnGuard.isActive(), getActiveAbort: () => activeAbort,
    getTBenchAutocompleteTasks: tbenchCoordinator.getTBenchAutocompleteTasks,
    getSkills: () => session?.getSkills() ?? [],
    getResumePickerState: overlayPickers.getResumePickerState, getActivePickerState: overlayPickers.getActivePickerState,
    getViewingSubagentId: () => viewingSubagentId, getPanelSelectedIndex: () => panelSelectedIndex,
    setPanelSelectedIndex: (idx) => { panelSelectedIndex = idx },
    getVisibleSubagents: chrome.getVisibleSubagents, getFooterRightText: chrome.getFooterRightText,
    setViewedSubagent, refreshAgentPanel: chrome.refreshAgentPanel,
    refreshPromptQueueBar, refreshInteractiveOverlay: overlayPickers.refreshInteractiveOverlay,
    closeInteractiveOverlay: overlayPickers.closeInteractiveOverlay, syncActiveViewport,
    updateChrome: () => chrome.updateChrome(), stopSpinner: chrome.stopSpinner, pushToast: chrome.pushToast,
    openModelPicker: overlayPickers.openModelPicker,
    openThemePicker: overlayPickers.openThemePicker,
    openConfigPicker: overlayPickers.openConfigPicker,
    openMcpPicker: overlayPickers.openMcpPicker,
    openTranscriptSearch: overlayPickers.openTranscriptSearch,
    openRewindModal,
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
    executeBashEscapePrompt: (rawCmd) => actionHandlers.executeBashEscapePrompt(rawCmd),
    onCancelPendingSteers: () => { steerController.clear() },
    runPrompt: (raw, opts) => turnController.runPrompt(raw, opts),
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
    onOpenResumePicker: () => overlayPickers.openResumePicker(),
    onOpenThemePicker: () => overlayPickers.openThemePicker(),
    onOpenRewindModal: () => openRewindModal(),
    onOpenFileInEditor: (filePath) => openFileInSuspendedEditor(filePath),
    onUpdateChrome: () => { composer.syncComposerVisualState(); chrome.updateChrome() },
    onApplyModelSelection: (modelId, effort) => {
      if (effort) {
        activeEffort = effort
        session?.setReasoningEffort(effort)
        saveStoredPreferences({ reasoningEffort: effort })
      }
      void turnController.runPrompt(`/model ${modelId}`)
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
          const { discoverAvailableModelsDetailed } = await import("../../chat/provider.ts")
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
        actionHandlers.executeTuiModeAction({ kind: "tui-mode", mode: nextMode }); settingsPatch["tuiScreenMode"] = nextMode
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
        void turnController.runPrompt(expanded, {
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

  const shutdownCoordinator = new ShutdownCoordinator({
    timeoutMs: 3_000,
    onTimeout: () => { if (!isInjectedRenderer) restoreTerminalSync() }
  })
  let removeSignalHandlers: (() => void) | undefined
  let endpointPromise!: Promise<unknown>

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
    walletCoordinator.disposeWalletSubscription()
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
    turnController.disposePrewarmAndSubagents()
    mcpManager.disconnectAll()
    const loadedTBench = tbenchCoordinator.getLoadedController()
    if (loadedTBench) await loadedTBench.stopActiveSession().catch(() => {})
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

  const chatAppContext: ChatAppContext = {
    options,
    isInjectedRenderer,
    renderer,
    input,
    subagentScrollBox,
    uiEffectRunner,
    modalCoordinator,
    subagentViewController,
    chrome,
    splitFooter,
    transcript,
    baseTranscript,
    todoOverlay,
    overlayPickers,
    approvalQueue,
    composer,
    wave3Modals,
    pluginSlots,
    mcpManager,
    ensureMcpManager,
    ensureTBenchController: tbenchCoordinator.ensureTBenchController,
    terminalTitle,
    desktopNotifier,
    tabProgress,
    turnGuard,
    promptQueue,
    steerController,
    isClosing: () => closing,
    getTheme: () => theme,
    getActiveThemeName: () => activeThemeName,
    getActiveMode: () => activeMode,
    setActiveMode: (mode) => { activeMode = mode },
    getActiveEffort: () => activeEffort,
    setActiveEffort: (eff) => { activeEffort = eff },
    getActiveSubagentModel: () => activeSubagentModel,
    setActiveSubagentModel: (m) => { activeSubagentModel = m },
    getScreenModePref: () => screenModePref,
    setScreenModePref: (pref) => { screenModePref = pref },
    getResolvedScreenMode: () => resolvedScreenMode,
    setResolvedScreenMode: (mode) => { resolvedScreenMode = mode },
    getEffectiveReducedMotion: () => effectiveReducedMotion,
    getShowTokenSpeed: () => showTokenSpeedSetting,
    isWorkspaceTrusted: () => trustGate.trusted,
    getSession: () => session,
    setSession: (next) => { session = next },
    getActiveServerBridge: () => activeServerBridge,
    setActiveServerBridge: (b) => { activeServerBridge = b },
    getActiveAbort: () => activeAbort,
    setActiveAbort: (ab) => { activeAbort = ab },
    getActiveTurnGeneration: () => activeTurnGeneration,
    setActiveTurnGeneration: (gen) => { activeTurnGeneration = gen },
    getTurnCounter: () => turnCounter,
    incrementTurnCounter: () => ++turnCounter,
    getViewingSubagentId: () => viewingSubagentId,
    setActiveTurnReceivedFirstToken: (val) => { activeTurnReceivedFirstToken = val },
    getActiveTurnReceivedFirstToken: () => activeTurnReceivedFirstToken,
    setActiveTurnStreamTokens: (val) => { activeTurnStreamTokens = val },
    getActiveTurnStreamTokens: () => activeTurnStreamTokens,
    setComposerBusy,
    syncActiveViewport,
    refreshPromptQueueBar,
    refreshGitBranchAsync,
    applyLoadedSession,
    openRewindModal,
    bindWave2BSessionHandlers,
    hydrateWalletFooterBadgeAsync: walletCoordinator.hydrateWalletFooterBadgeAsync,
    getEndpointPromise: () => endpointPromise,
    finishAndExit
  }

  turnController = createChatAppTurnAndSelectionController(chatAppContext, () => actionHandlers)
  actionHandlers = createChatAppActionHandlers(chatAppContext, {
    refreshSelection: turnController.refreshSelection,
    runPrompt: turnController.runPrompt,
    releaseTurnGeneration: turnController.releaseTurnGeneration,
    executeExportOverride
  })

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
        const { trustWorkspace } = await import("../../runtime/trust.ts")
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

  endpointPromise = firstFrameGate.then(async () => {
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
    return turnController.refreshSelection(activeMode)
  }).catch(() => {})

  options.onReady?.({
    finishAndExit,
    runPrompt: turnController.runPrompt,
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
