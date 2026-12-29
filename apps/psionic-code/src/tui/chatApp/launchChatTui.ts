/**
 * Main fullscreen/split-footer OpenTUI shell orchestrator (`launchChatTui`),
 * wiring layout, `ARC-05` `PluginTuiSlotRegistry`, `chrome`, `transcript`,
 * `modalDispatcher`, `approvalQueue`, `composer`, and shutdown lifecycle.
 */
import * as os from "node:os"
import { performance } from "node:perf_hooks"
import {
  CliRenderEvents,
  createCliRenderer,
  type BoxRenderable,
  type CliRenderer,
  type PasteEvent,
  type Renderable,
  type TextRenderable
} from "@opentui/core"
import { cloudCapabilities } from "#capabilities/cloud"
import { earnCapabilities } from "#capabilities/earn"
import type { SlashActionResult } from "../../chat/commandRegistry.ts"
import { walletCapabilities } from "#capabilities/wallet"
import { DEFAULT_REASONING_EFFORT, readStoredPreferences, resolvePreferenceTuiScreenMode, saveStoredPreferences, tuiScreenModeToLegacyScreenMode, type ReasoningEffortProfile, type ScreenModePreference } from "../../chat/preferences.ts"
import type { ExecutionMode } from "../../chat/provider.ts"
import {
  listSavedSessions,
  type LoadedSession,
  type SavedSessionSummary
} from "../../chat/transcript.ts"
import type { TuiSessionController } from "../../contracts/sessionView.ts"
import { isWorkspaceTrustFeatureEnabled } from "../../features.ts"
import { ensureLoopbackNoProxy, installHardenedNetworkFetch } from "../../runtime/network.ts"
import {
  ShutdownCoordinator,
  applyTerminalFullBleedBackground,
  restoreTerminalSync
} from "../../runtime/shutdown.ts"
import { PSIONIC_CODE_NAME } from "../../version.ts"
import { type ApprovalQueueController, renderApprovalPanel } from "../approvalPanel.ts"
import {
  buildWelcomeHeaderRenderable,
  createChromeController,
  createTuiShellLayout,
  resolveEffectiveReducedMotion
} from "../chromeHelpers.ts"
import type { ClientServerBridgeLike } from "../clientSession.ts"
import { DEFAULT_COMPOSER_PLACEHOLDER, createComposerController } from "../composerController.ts"
import { TranscriptSearchController, type ConfigItemPayload } from "../interactivePickers.ts"
import { formatDisplayPath, getComposerChromeStyle } from "../layout.ts"
import {
  createChatAppModalCoordinator,
  createOverlayPickerController,
  promptQuestionModal,
  type Wave3ModalDispatcher
} from "../modalDispatcher.ts"
import {
  PromptQueue,
  SteerController,
  TurnLifecycleGuard,
  renderPromptQueueBar
} from "../promptQueue.ts"
import { SplitFooterController, buildSplitFooterRendererInit } from "../splitFooter/index.ts"
import * as Context from "effect/Context"
import { RenderSlot } from "../state/renderSlot.ts"
import { TuiSessionStoreService, createTuiSessionStore } from "../state/sessionStore.ts"
import { SubagentViewController, renderSubagentChat } from "../subagentView.ts"
import {
  DesktopNotifier,
  MODIFY_OTHER_KEYS_ENABLE,
  StderrInterceptor,
  TabProgressController,
  TerminalTitleController,
  copyToClipboardUnified,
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
import {
  updateDaemonDayToDayConfig,
  updateSessionAnalysisConfig
} from "../daemonZeratulClient.ts"
import { createUiEffectRunner } from "../uiEffectRunner.ts"
import {
  applyChatAppConfigSettingToggle,
  attachChatAppMcpElicitationHandler,
  createChatAppApprovalQueue,
  createChatAppSuspendAndEditorHandlers,
  createChatAppWave3ModalDispatcher,
  openChatAppRewindModal,
  runInteractiveWorkspaceTrustGateIfNeeded
} from "./configAndModalWiring.ts"
import { createChatAppActionHandlers, type ChatAppActionHandlers } from "./slashAndBashActions.ts"
import {
  createChatAppTurnAndSelectionController,
  type ChatAppTurnAndSelectionController
} from "./turnStreamRunner.ts"
import {
  applyLoadedSessionToChatApp,
  configureBundledOpenTuiRenderLib,
  createChatAppPerfBenchCoordinator,
  createDeferredEndpointHydrationGate,
  createDisabledWorkspaceTrustGate,
  createEarnModeViewportCoordinator,
  createLazyMcpManagerProxy,
  createTBenchAutocompleteCoordinator,
  createWalletFooterCoordinator,
  mountChatAppPluginSlotHost,
  queryGitBranchAsync,
  releaseTtyRawModeAndStdin,
  resolveInitialChatAppTrustGate,
  shutdownRenderer,
  warmTreeSitterMarkdownHighlighter,
  type ChatAppContext,
  type ChatSessionWave2BSeam,
  type EarnModeViewportCoordinator,
  type LaunchChatTuiOptions
} from "./typesAndEnvSetup.ts"

export async function launchChatTui(
  options: LaunchChatTuiOptions = {},
  executeExportOverride?: (
    ctx: ChatAppContext,
    action: Extract<SlashActionResult, { readonly kind: "export" }>,
    opts?: { readonly isMidTurn?: boolean }
  ) => Promise<void>
): Promise<void> {
  const launchStartedAtMs = performance.now()
  const launchEntryHrNs = process.hrtime.bigint()
  const profiler = options.profiler
  const isInjectedRenderer = options.renderer !== undefined
  ensureLoopbackNoProxy()
  installHardenedNetworkFetch()
  if (!isInjectedRenderer) configureBundledOpenTuiRenderLib()
  const initialSavedPrefs = readStoredPreferences()
  let activeThemePreference: ThemePreferenceName =
    options.themeName ?? initialSavedPrefs?.theme ?? "dark"
  const terminalColorDepth = detectTerminalColorDepth(process.env)
  const resolvedTheme = resolveThemePreset(activeThemePreference)
  let theme = options.theme ?? clampThemeToColorDepth(resolvedTheme.tokens, terminalColorDepth)
  let activeThemeName: ThemePresetName = resolvedTheme.name
  let activeMode: ExecutionMode = cloudCapabilities.cloudEnabled
    ? (options.mode ?? initialSavedPrefs?.mode ?? "auto")
    : "local"
  const canonicalInitialTuiScreenMode =
    options.tuiScreenMode ?? resolvePreferenceTuiScreenMode(initialSavedPrefs) ?? "fullscreen"
  let screenModePref: ScreenModePreference = tuiScreenModeToLegacyScreenMode(
    canonicalInitialTuiScreenMode
  )
  const transcriptSearch = new TranscriptSearchController()
  let effectiveReducedMotion = resolveEffectiveReducedMotion(
    options.prefersReducedMotion,
    process.env
  )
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
  let trustGate = workspaceTrustEnabled
    ? await resolveInitialChatAppTrustGate({
        cwd: process.cwd(),
        trustWorkspaceFlag: options.trustWorkspace,
        promptForWorkspaceTrust: options.promptForWorkspaceTrust
      })
    : createDisabledWorkspaceTrustGate(process.cwd())

  const { mcpManager, ensureMcpManager } = createLazyMcpManagerProxy({
    cwd: process.cwd(),
    mcpConfigs: options.mcpConfigs,
    strictMcpConfig: options.strictMcpConfig,
    getInitialTrusted: () => trustGate.trusted
  })

  let activeEffort: ReasoningEffortProfile =
    options.reasoningEffort ?? initialSavedPrefs?.reasoningEffort ?? DEFAULT_REASONING_EFFORT
  if (options.reasoningEffort !== undefined)
    saveStoredPreferences({ reasoningEffort: options.reasoningEffort })
  let activeSubagentModel: string | undefined =
    options.subagentModel ?? initialSavedPrefs?.subagentModel
  if (options.subagentModel !== undefined) {
    const normalized =
      options.subagentModel.trim().toLowerCase() === "inherit" ? "" : options.subagentModel.trim()
    activeSubagentModel = normalized.length > 0 ? normalized : undefined
    saveStoredPreferences({ subagentModel: normalized })
  }
  if (options.subagentEffort !== undefined) {
    saveStoredPreferences({
      subagentEffort: options.subagentEffort === "inherit" ? "" : options.subagentEffort
    })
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
      const injectedScreenMode =
        renderer.screenMode === "split-footer" ? "split-footer" : "alternate-screen"
      resolvedScreenMode = {
        preference: injectedScreenMode === "split-footer" ? "classic" : "fullscreen",
        screenMode: injectedScreenMode,
        source: "cli"
      }
    }
  } else {
    try {
      const createRendererFn = () =>
        createCliRenderer({
          ...buildSplitFooterRendererInit(resolvedScreenMode.screenMode, process.env),
          consoleMode: "disabled",
          backgroundColor: theme.surface.ground,
          exitOnCtrlC: false,
          useKittyKeyboard: keyboardProtocol.useKittyKeyboard
            ? { disambiguate: true, alternateKeys: true }
            : null
        })
      renderer = profiler ? await profiler.measureAsync("tui-renderer-init", createRendererFn) : await createRendererFn()
      applyTerminalFullBleedBackground(theme.surface.ground)
    } catch (err) {
      stderrInterceptor.dispose()
      throw err
    }
  }
  if (!isInjectedRenderer && keyboardProtocol.useModifyOtherKeys && process.stdout.isTTY) {
    try {
      process.stdout.write(MODIFY_OTHER_KEYS_ENABLE)
    } catch {
      /* ignore */
    }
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
  let earnCoordinator!: EarnModeViewportCoordinator
  let panelSelectedIndex: number | undefined
  let lastAutoCopiedSelection = ""
  let welcomeSubtitleText: TextRenderable | undefined
  let welcomeCardModelText: TextRenderable | undefined
  let welcomeCardEndpointText: TextRenderable | undefined
  let resolveExit!: () => void
  const exitPromise = new Promise<void>((resolve) => {
    resolveExit = resolve
  })
  let resolveFirstFrameGate!: () => void
  const firstFrameGate = new Promise<void>((resolve) => {
    resolveFirstFrameGate = resolve
  })

  let approvalQueue!: ApprovalQueueController
  let wave3Modals!: Wave3ModalDispatcher
  let composer!: ReturnType<typeof createComposerController>
  let todoOverlay!: TodoOverlayController
  let actionHandlers!: ChatAppActionHandlers
  let turnController!: ChatAppTurnAndSelectionController

  const onUiRunnerError = (record: import("../uiEffectRunner.ts").UiEffectErrorRecord): void => {
    if (!closing) {
      chrome.pushToast({
        key: `effect-err-${record.label}`,
        tier: "warning",
        message: `${record.label}: ${record.message}`
      })
    }
  }
  const tuiSessionStore = createTuiSessionStore({
    verbose: Boolean(options.verbose),
    showThinking: true
  })
  const tuiStoreCtx = Context.make(TuiSessionStoreService, tuiSessionStore)
  const mergedUiContext = options.context
    ? Context.merge(options.context, tuiStoreCtx)
    : tuiStoreCtx
  const uiEffectRunner = createUiEffectRunner<TuiSessionStoreService>({
    context: mergedUiContext,
    onError: onUiRunnerError
  })
  if (typeof __PSIONIC_FEATURE_WALLET__ !== "undefined" && __PSIONIC_FEATURE_WALLET__) {
    void import("../../wallet/walletRuntime.ts").then(({ registerWalletHostEffectRunner }) => {
      registerWalletHostEffectRunner((eff) => uiEffectRunner.run("wallet-host", eff))
    })
  }

  let firstFrameRecorded = false
  const tbenchCoordinator = createTBenchAutocompleteCoordinator({
    isClosing: () => closing,
    isFirstFrameRecorded: () => firstFrameRecorded,
    getSession: () => session
  })
  const perfBench = createChatAppPerfBenchCoordinator({
    options,
    launchEntryHrNs,
    getRenderer: () => renderer,
    getPlainText: () => input.plainText,
    getScreenMode: () => resolvedScreenMode.screenMode,
    isClosing: () => closing,
    finishAndExit: () => finishAndExit()
  })
  const endpointHydrationGate = createDeferredEndpointHydrationGate(perfBench.active ? 250 : 32)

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
    perfBench.recordFirstFrame({
      inputFocused: Boolean(input.focused),
      isSpinnerRunning: chrome.isSpinnerRunning(),
      isClosing: () => closing,
      isInjectedRenderer,
      setComposerText: (text, cursor) => composer?.setComposerText(text, cursor)
    })
    if (!closing && !perfBench.active) {
      postFrameWarmupTimer = setTimeout(() => {
        postFrameWarmupTimer = undefined
        if (closing) return
        void composer?.workspaceFileIndex.warmAsync()
        void tbenchCoordinator.hydrateTBenchAutocompleteTasksAsync()
        warmTreeSitterMarkdownHighlighter(() => closing, options.warmTreeSitterClient).catch(() => {})
        void walletCoordinator.hydrateWalletFooterBadgeAsync()
      }, 50)
      postFrameWarmupTimer.unref?.()
    }
  }

  const terminalTitle = new TerminalTitleController({
    baseTitle: PSIONIC_CODE_NAME,
    setTitle: (title) => {
      try {
        renderer.setTerminalTitle(title)
      } catch {
        /* ignore */
      }
    }
  })
  const desktopNotifier = new DesktopNotifier({ onlyWhenBlurred: true })
  const tabProgress = new TabProgressController()
  terminalTitle.setState("idle")

  const {
    shell,
    viewportBox,
    scrollBox,
    subagentScrollBox,
    earnScrollBox,
    resumePickerBox,
    overlayPickerBox,
    modalOverlayBox,
    stickyPromptBar,
    stickyPromptText,
    jumpToBottomBar,
    jumpToBottomText,
    toastSlotBox,
    transcriptViewportBox,
    activityText,
    inputBox,
    promptGlyph,
    input,
    footerBar,
    footerLeftText,
    footerRightText,
    footerWalletText,
    footerEarnText,
    statusLineBox,
    agentPanelBox,
    autocompleteBox,
    queueBarBox,
    approvalPanelBox,
    todoStripBox
  } = createTuiShellLayout(renderer, theme, activeMode, DEFAULT_COMPOSER_PLACEHOLDER)
  const viewportSlot = new RenderSlot<Renderable, BoxRenderable>(viewportBox, {
    destroyOnEvict: false
  })
  const { pluginSlots, syncPluginSlotBox, unsubscribePluginSlots } = mountChatAppPluginSlotHost({
    renderer,
    shell,
    inputBox,
    providedSlots: options.pluginSlots,
    getSession: () => session,
    getTheme: () => theme,
    isClosing: () => closing
  })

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
    renderer,
    shell,
    inputBox,
    input,
    promptGlyph,
    activityText,
    footerBar,
    footerLeftText,
    footerRightText,
    footerWalletText,
    footerEarnText,
    statusLineBox,
    agentPanelBox,
    toastSlotBox,
    terminalColorDepth,
    mcpManager,
    workspaceTrustEnabled,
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
    isViewingEarnMode: () => earnCoordinator?.isViewingEarnMode() ?? false,
    getEarnPlaceholder: () =>
      earnCoordinator?.getComposerPlaceholder() ?? DEFAULT_COMPOSER_PLACEHOLDER,
    getPanelSelectedIndex: () => panelSelectedIndex,
    setPanelSelectedIndex: (idx) => {
      panelSelectedIndex = idx
    },
    clearViewingSubagent: () => {
      viewingSubagentId = undefined
      syncActiveViewport()
    },
    onSelectSubagentFromPanel: (id, selectedIndex) => setViewedSubagent(id, { selectedIndex }),
    getTheme: () => theme,
    getThemeName: () => activeThemeName,
    setThemeState: (pref, name, tokens) => {
      activeThemePreference = pref
      activeThemeName = name
      theme = tokens
    },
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
    getWelcomeRefs: () => ({
      subtitleText: welcomeSubtitleText,
      cardModelText: welcomeCardModelText,
      cardEndpointText: welcomeCardEndpointText
    })
  })

  if (typeof __PSIONIC_FEATURE_WALLET__ !== "undefined" && __PSIONIC_FEATURE_WALLET__) {
    footerWalletText.onMouseDown = () => {
      if (closing || !walletCapabilities.walletEnabled) return
      void wave3Modals.openModalAsync("wallet")
    }
  }
  if (typeof __PSIONIC_FEATURE_EARN__ !== "undefined" && __PSIONIC_FEATURE_EARN__) {
    footerEarnText.onMouseDown = () => {
      if (closing || !earnCapabilities.earnEnabled || session?.isPluginEnabled?.("psionic/oa-earn") === false) return
      void turnController.runPrompt("/earn", { displayUserText: false })
    }
  }
  const walletCoordinator = createWalletFooterCoordinator({
    isClosing: () => closing,
    getActiveServerBridge: () => activeServerBridge,
    hasResolveServerBridge: Boolean(options.resolveServerBridge),
    isSovereignPluginEnabled: () => session?.isPluginEnabled?.("psionic/oa-sovereign") !== false,
    isEarnPluginEnabled: () => session?.isPluginEnabled?.("psionic/oa-earn") !== false,
    onBadge: (badge) => chrome.setWalletBalanceText(badge),
    onEarnBadge: (badge) => chrome.setEarnBadgeText(badge)
  })

  let overlayPickersRef: ReturnType<typeof createOverlayPickerController> | undefined
  let baseTranscriptRef: ReturnType<typeof createTranscriptController> | undefined
  const splitFooter = new SplitFooterController({
    renderer,
    initialMode: resolvedScreenMode.screenMode,
    refs: {
      shell,
      viewportBox,
      transcriptViewportBox,
      subagentScrollBox,
      resumePickerBox,
      overlayPickerBox,
      modalOverlayBox,
      input,
      footerBar,
      toastSlotBox,
      statusLineBox,
      agentPanelBox,
      autocompleteBox,
      queueBarBox,
      approvalPanelBox,
      todoStripBox
    },
    probes: {
      isClosing: () => closing,
      hasModalOpen: () => modalCoordinator.isOpen(),
      hasPickerOpen: () =>
        Boolean(
          overlayPickersRef?.getResumePickerState() ||
          overlayPickersRef?.getActivePickerState() ||
          transcriptSearch.isActive()
        ),
      isViewingSubagent: () =>
        viewingSubagentId !== undefined || (earnCoordinator?.isViewingEarnMode() ?? false),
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
    renderer,
    scrollBox,
    stickyPromptBar,
    stickyPromptText,
    jumpToBottomBar,
    jumpToBottomText,
    sessionStore: tuiSessionStore,
    maxMountedTranscriptItems: options.maxMountedTranscriptItems,
    initialVerbose: options.verbose,
    initialShowThinking: true,
    isClosing: () => closing,
    getTheme: () => theme,
    getSession: () => session,
    getBackgroundShortcutLabel: () => {
      const configured = composer?.keymapDispatcher
        .getKeyForCommand("global.backgroundTask")
        ?.toLowerCase()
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
        renderer,
        theme,
        cwd: process.cwd(),
        displayCwd,
        bare: options.bare,
        turnCounter,
        endpoint: session?.getEndpoint(),
        activeEffort,
        gitBranch: cachedGitBranch,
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
    onWelcomeUnmounted: () => {
      welcomeSubtitleText = undefined
    },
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
      viewingSubagentId !== undefined ||
      (earnCoordinator?.isViewingEarnMode() ?? false),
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

  renderer.on("focus", () => {
    transcript.setTerminalFocused(true)
    terminalTitle.setFocused(true)
    desktopNotifier.setFocused(true)
  })
  renderer.on("blur", () => {
    transcript.setTerminalFocused(false)
    terminalTitle.setFocused(false)
    desktopNotifier.setFocused(false)
  })
  renderer.on("selection", (selection) => {
    if (closing || !copyOnSelectEnabled || !selection || selection.isDragging) return
    const text = selection.getSelectedText()
    if (text.length === 0 || text === lastAutoCopiedSelection) return
    lastAutoCopiedSelection = text
    const res = copyToClipboardUnified(text)
    if (res.ok) {
      chrome.pushToast({
        key: "clipboard-copy",
        tier: "info",
        dedupeMode: "replace",
        message: `Copied ${text.length} ${text.length === 1 ? "char" : "chars"} (${res.method})`,
        durationMs: 2_500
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
    else if (overlayPickers.getActivePickerState() || transcriptSearch.isActive())
      overlayPickers.refreshInteractiveOverlay()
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
    if (typingGuardRefreshTimer) {
      clearTimeout(typingGuardRefreshTimer)
      typingGuardRefreshTimer = undefined
    }
    renderApprovalPanel(renderer, approvalPanelBox, theme, approvalQueue, {
      composerText: input.plainText
    })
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
    applyChatAppConfigSettingToggle(payload, {
      turnGuard,
      transcript,
      chrome,
      getTheme: () => theme,
      splitFooter,
      todoOverlay,
      getOverlayPickers: () => overlayPickers,
      getSession: () => session,
      setScreenModePref: (pref) => {
        screenModePref = pref
      },
      setResolvedScreenMode: (res) => {
        resolvedScreenMode = res
      },
      setActiveMode: (mode) => {
        activeMode = mode
      },
      setActiveEffort: (eff) => {
        activeEffort = eff
      },
      syncActiveViewport: () => syncActiveViewport(),
      runPrompt: (raw) => turnController.runPrompt(raw)
    })
  }

  const applyLoadedSession = (loaded: LoadedSession, isAtif: boolean): void =>
    applyLoadedSessionToChatApp({
      session,
      cwd: process.cwd(),
      loaded,
      isAtif,
      todoOverlay,
      composer,
      transcript,
      refreshAgentPanel: chrome.refreshAgentPanel
    })

  const overlayPickers = createOverlayPickerController({
    renderer,
    resumePickerBox,
    overlayPickerBox,
    transcriptSearch,
    mcpManager,
    getTheme: () => theme,
    getThemePreference: () => activeThemePreference,
    getThemeName: () => activeThemeName,
    getSession: () => session,
    isTurnActive: () => turnGuard.isActive(),
    buildConfigSnapshot: buildCurrentConfigSnapshot,
    onApplyThemeLive: (name) => chrome.applyThemeTokensLive(name),
    onSaveThemePreference: (name) => saveStoredPreferences({ theme: name }),
    onApplyConfigToggle: applyConfigSettingToggle,
    onApplyLoadedSession: applyLoadedSession,
    onAppendNotice: (text, color) => transcript.appendNotice(text, color),
    onStopSpinner: chrome.stopSpinner,
    onCloseAutocomplete: () => composer.closeAutocomplete(),
    onClearPanelAndSubagent: (opts) => {
      if (opts?.clearSubagent) {
        viewingSubagentId = undefined
        earnCoordinator?.clearViewingFlag()
      }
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
          : earnCoordinator?.isViewingEarnMode() && earnCoordinator.getController() !== undefined
            ? (["earn", earnScrollBox] as const)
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
    } else if (earnCoordinator?.isViewingEarnMode() && earnCoordinator.getController() !== undefined) {
      earnCoordinator.renderActiveViewport(
        transcript.getSyntaxStyle(),
        theme,
        transcript.getThinkingSyntaxStyle()
      )
    } else if (viewingSubagentId !== undefined) {
      const record = session?.getSubagentRegistry().get(viewingSubagentId)
      if (record) {
        renderSubagentChat(
          renderer,
          subagentScrollBox,
          transcript.getSyntaxStyle(),
          theme,
          record,
          transcript.getThinkingSyntaxStyle(),
          subagentViewController
        )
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
    opts: {
      readonly keepPanelSelection?: boolean | undefined
      readonly selectedIndex?: number | undefined
    } = {}
  ): void => {
    viewingSubagentId = id
    if (id !== undefined) earnCoordinator?.clearViewingFlag()
    if (opts.selectedIndex !== undefined) {
      panelSelectedIndex = opts.selectedIndex
      input.blur()
    } else if (!opts.keepPanelSelection) panelSelectedIndex = undefined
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

  earnCoordinator = createEarnModeViewportCoordinator({
    renderer,
    input,
    earnScrollBox,
    defaultPlaceholder: DEFAULT_COMPOSER_PLACEHOLDER,
    homeDir: os.homedir(),
    cwd: process.cwd(),
    earnSessionOptions: options.earnSessionOptions,
    isClosing: () => closing,
    getTheme: () => theme,
    closeAutocomplete: () => composer.closeAutocomplete(),
    clearSubagentAndPanel: () => {
      viewingSubagentId = undefined
      panelSelectedIndex = undefined
    },
    syncActiveViewport,
    updateChrome: () => chrome.updateChrome(),
    setComposerBusy,
    getActiveAbort: () => activeAbort,
    setActiveAbort: (ab) => {
      activeAbort = ab
    },
    setTurnTokenState: (receivedFirst, tokens) => {
      activeTurnReceivedFirstToken = receivedFirst
      activeTurnStreamTokens = tokens
    },
    chrome,
    terminalTitle,
    tabProgress,
    onSettled: () => {
      void walletCoordinator.hydrateWalletFooterBadgeAsync({ allowLiveSync: true })
    }
  })

  const { runSuspendedExternalEditor, openFileInSuspendedEditor, onSigContResume, suspendToShell } =
    createChatAppSuspendAndEditorHandlers({
      renderer,
      input,
      isInjectedRenderer,
      stderrInterceptor,
      modalCoordinator,
      overlayPickers,
      transcriptSearch,
      chrome,
      terminalTitle,
      tabProgress,
      turnGuard,
      getApprovalQueue: () => approvalQueue,
      getComposer: () => composer,
      getPanelSelectedIndex: () => panelSelectedIndex,
      getTheme: () => theme,
      isClosing: () => closing
    })

  const openRewindModal = (): void => {
    openChatAppRewindModal({
      renderer,
      input,
      modalCoordinator,
      chrome,
      transcript,
      getComposer: () => composer,
      getSession: () => session,
      getTheme: () => theme,
      isClosing: () => closing,
      runPrompt: (raw) => turnController.runPrompt(raw)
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

  attachChatAppMcpElicitationHandler({
    mcpManager,
    modalCoordinator,
    renderer,
    syncActiveViewport,
    rerenderTopModalIfOpen
  })

  approvalQueue = createChatAppApprovalQueue({
    refreshApprovalPanel,
    getSession: () => session,
    chrome,
    terminalTitle,
    tabProgress,
    turnGuard,
    getTheme: () => theme,
    isClosing: () => closing
  })

  if (!isInjectedRenderer) process.on("SIGCONT", onSigContResume)

  composer = createComposerController({
    renderer,
    inputBox,
    promptGlyph,
    input,
    autocompleteBox,
    scrollBox,
    subagentScrollBox,
    earnScrollBox,
    footerRightText,
    promptQueue,
    mcpManager,
    modalCoordinator,
    transcriptSearch,
    getWave3Modals: () => wave3Modals,
    getApprovalQueue: () => approvalQueue,
    getSession: () => session,
    getTheme: () => theme,
    isClosing: () => closing,
    isTurnActive: () => turnGuard.isActive(),
    getActiveAbort: () => activeAbort,
    getTBenchAutocompleteTasks: tbenchCoordinator.getTBenchAutocompleteTasks,
    getSkills: () => session?.getSkills() ?? [],
    getResumePickerState: overlayPickers.getResumePickerState,
    getActivePickerState: overlayPickers.getActivePickerState,
    getViewingSubagentId: () => viewingSubagentId,
    isViewingEarnMode: earnCoordinator.isViewingEarnMode,
    exitEarnMode: earnCoordinator.exitEarnMode,
    getEarnPlaceholder: earnCoordinator.getComposerPlaceholder,
    getPanelSelectedIndex: () => panelSelectedIndex,
    setPanelSelectedIndex: (idx) => {
      panelSelectedIndex = idx
    },
    getVisibleSubagents: chrome.getVisibleSubagents,
    getFooterRightText: chrome.getFooterRightText,
    setViewedSubagent,
    refreshAgentPanel: chrome.refreshAgentPanel,
    refreshPromptQueueBar,
    refreshInteractiveOverlay: overlayPickers.refreshInteractiveOverlay,
    closeInteractiveOverlay: overlayPickers.closeInteractiveOverlay,
    syncActiveViewport,
    updateChrome: () => chrome.updateChrome(),
    stopSpinner: chrome.stopSpinner,
    pushToast: chrome.pushToast,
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
    clearLastAutoCopiedSelection: () => {
      lastAutoCopiedSelection = ""
    },
    dispatchResumePickerKey: overlayPickers.dispatchResumePickerKey,
    dispatchActivePickerKey: overlayPickers.dispatchActivePickerKey,
    runSuspendedExternalEditor,
    suspendToShell: () => suspendToShell(),
    finishAndExit: () => finishAndExit(),
    executeBashEscapePrompt: (rawCmd) => actionHandlers.executeBashEscapePrompt(rawCmd),
    onCancelPendingSteers: () => {
      steerController.clear()
    },
    runPrompt: (raw, opts) => turnController.runPrompt(raw, opts),
    onComposerContentChanged: perfBench.onComposerContentChanged,
    warmWorkspaceIndex: false,
    deferKeymapInit: true,
    persistPromptHistory:
      options.noSessionPersistence !== true && process.env["PSIONIC_NO_SESSION_PERSISTENCE"] !== "1"
  })
  composer.ghostController.setEffectRunner(uiEffectRunner)

  wave3Modals = createChatAppWave3ModalDispatcher({
    renderer,
    input,
    modalOverlayBox,
    modalCoordinator,
    uiEffectRunner,
    mcpManager,
    composer,
    chrome,
    transcript,
    todoOverlay,
    overlayPickers,
    turnGuard,
    getActionHandlers: () => actionHandlers,
    getSession: () => session,
    getTheme: () => theme,
    getThemePreference: () => activeThemePreference,
    getScreenModePref: () => screenModePref,
    getActiveMode: () => activeMode,
    getActiveEffort: () => activeEffort,
    setActiveEffort: (eff) => {
      activeEffort = eff
    },
    setActiveSubagentModel: (model) => {
      activeSubagentModel = model
    },
    getEffectiveReducedMotion: () => effectiveReducedMotion,
    setEffectiveReducedMotion: (val) => {
      effectiveReducedMotion = val
    },
    getCopyOnSelectEnabled: () => copyOnSelectEnabled,
    setCopyOnSelectEnabled: (val) => {
      copyOnSelectEnabled = val
    },
    getCollapsedReadGroupsEnabled: () => collapsedReadGroupsEnabled,
    setCollapsedReadGroupsEnabled: (val) => {
      collapsedReadGroupsEnabled = val
    },
    getDiffContextLinesSetting: () => diffContextLinesSetting,
    setDiffContextLinesSetting: (val) => {
      diffContextLinesSetting = val
    },
    getShowTokenSpeedSetting: () => showTokenSpeedSetting,
    setShowTokenSpeedSetting: (val) => {
      showTokenSpeedSetting = val
    },
    setOsc8HyperlinksEnabled: (val) => {
      osc8HyperlinksEnabled = val
    },
    isWorkspaceTrusted: () => trustGate.trusted,
    getTurnCounter: () => turnCounter,
    isClosing: () => closing,
    openRewindModal,
    onEnterEarnMode: (initialPrompt) => {
      const cmd = initialPrompt ? `/earn ${initialPrompt}` : "/earn"
      void turnController.runPrompt(cmd, { displayUserText: false })
    },
    openFileInSuspendedEditor,
    syncActiveViewport: () => syncActiveViewport(),
    runPrompt: (raw, opts) => turnController.runPrompt(raw, opts)
  })

  let unsubSessionZeratul: Array<() => void> = []
  const bindWave2BSessionHandlers = (target: TuiSessionController): void => {
    for (const unsub of unsubSessionZeratul) unsub()
    unsubSessionZeratul = []
    const seam = target as unknown as ChatSessionWave2BSeam
    seam.setAskUserQuestionHandler?.((request) =>
      promptQuestionModal({
        modalCoordinator,
        request,
        previewViewportLines: Math.max(6, (renderer.height || 30) - 12),
        onOpenInEditor: async (currentText) => {
          const edited = await runSuspendedExternalEditor(currentText)
          return edited.ok ? edited.text : undefined
        },
        onChange: rerenderTopModalIfOpen,
        onFocusInput: () => input.focus()
      })
    )
    const u1 = target.subscribeDayToDay?.((nextState) => {
      chrome.updateZeratulHud({ profile: nextState.profile, budgetCapUsd: nextState.budgetUsd })
      chrome.updateChrome()
    })
    if (u1) unsubSessionZeratul.push(u1)
    const u2 = target.subscribeAnalysis?.((report) => {
      chrome.updateZeratulHud({
        analysisEnabled: report.config.enabled,
        analysisScore: report.contract?.scoreJ ?? report.score,
        ...(report.contract
          ? {
              analysisGatesPassed: report.contract.gatesPassed,
              analysisGatesTotal: report.contract.gatesTotal
            }
          : {})
      })
      chrome.updateChrome()
    })
    if (u2) unsubSessionZeratul.push(u2)
    if (options.profile) {
      chrome.updateZeratulHud({ profile: options.profile })
      void updateDaemonDayToDayConfig({ profile: options.profile }).then((res) => {
        chrome.updateZeratulHud({
          profile: res.state.profile,
          budgetCapUsd: res.state.budgetUsd
        })
        chrome.updateChrome()
      })
    } else {
      const curProfile = target.getDayToDayState?.()
      if (curProfile) {
        chrome.updateZeratulHud({
          profile: curProfile.profile,
          budgetCapUsd: curProfile.budgetUsd
        })
      }
    }
    if (options.analysis) {
      chrome.updateZeratulHud({ analysisEnabled: true })
      const daemonSid = target.getDaemonSessionId?.() ?? String(target.getSessionId())
      void updateSessionAnalysisConfig(daemonSid, { enabled: true }).then((res) => {
        if (res.ok && res.report) {
          chrome.updateZeratulHud({
            analysisEnabled: res.report.config.enabled,
            analysisScore: res.report.contract?.scoreJ ?? res.report.score
          })
          chrome.updateChrome()
        }
      })
    }
  }

  const shutdownCoordinator = new ShutdownCoordinator({
    timeoutMs: 3_000,
    onTimeout: () => {
      if (!isInjectedRenderer) restoreTerminalSync()
    }
  })
  let removeSignalHandlers: (() => void) | undefined
  let endpointPromise!: Promise<unknown>

  const finishAndExit = async (): Promise<void> => {
    if (closing) return
    closing = true
    resolveFirstFrameGate()
    renderer.off(CliRenderEvents.FRAME, onFirstRenderedFrame)
    if (postFrameWarmupTimer) {
      clearTimeout(postFrameWarmupTimer)
      postFrameWarmupTimer = undefined
    }
    if (firstFrameFallbackTimer) {
      clearTimeout(firstFrameFallbackTimer)
      firstFrameFallbackTimer = undefined
    }
    perfBench.clearTimers()
    endpointHydrationGate.release()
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
    if (typingGuardRefreshTimer) {
      clearTimeout(typingGuardRefreshTimer)
      typingGuardRefreshTimer = undefined
    }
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
    earnCoordinator.dispose()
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
      releaseTtyRawModeAndStdin()
    }
    resolveExit()
  }

  const chatAppContext: ChatAppContext = {
    options,
    isInjectedRenderer,
    renderer,
    input,
    subagentScrollBox,
    earnScrollBox,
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
    setActiveMode: (mode) => {
      activeMode = mode
    },
    getActiveEffort: () => activeEffort,
    setActiveEffort: (eff) => {
      activeEffort = eff
    },
    getActiveSubagentModel: () => activeSubagentModel,
    setActiveSubagentModel: (m) => {
      activeSubagentModel = m
    },
    getScreenModePref: () => screenModePref,
    setScreenModePref: (pref) => {
      screenModePref = pref
    },
    getResolvedScreenMode: () => resolvedScreenMode,
    setResolvedScreenMode: (mode) => {
      resolvedScreenMode = mode
    },
    getEffectiveReducedMotion: () => effectiveReducedMotion,
    getShowTokenSpeed: () => showTokenSpeedSetting,
    isWorkspaceTrusted: () => trustGate.trusted,
    getSession: () => session,
    setSession: (next) => {
      session = next
    },
    getActiveServerBridge: () => activeServerBridge,
    setActiveServerBridge: (b) => {
      activeServerBridge = b
    },
    getActiveAbort: () => activeAbort,
    setActiveAbort: (ab) => {
      activeAbort = ab
    },
    getActiveTurnGeneration: () => activeTurnGeneration,
    setActiveTurnGeneration: (gen) => {
      activeTurnGeneration = gen
    },
    getTurnCounter: () => turnCounter,
    incrementTurnCounter: () => ++turnCounter,
    getViewingSubagentId: () => viewingSubagentId,
    isViewingEarnMode: earnCoordinator.isViewingEarnMode,
    exitEarnMode: earnCoordinator.exitEarnMode,
    enterEarnMode: earnCoordinator.enterEarnMode,
    submitEarnPrompt: earnCoordinator.submitEarnPrompt,
    appendEarnLocalNotice: earnCoordinator.appendEarnLocalNotice,
    setActiveTurnReceivedFirstToken: (val) => {
      activeTurnReceivedFirstToken = val
    },
    getActiveTurnReceivedFirstToken: () => activeTurnReceivedFirstToken,
    setActiveTurnStreamTokens: (val) => {
      activeTurnStreamTokens = val
    },
    getActiveTurnStreamTokens: () => activeTurnStreamTokens,
    setComposerBusy,
    syncActiveViewport,
    refreshPromptQueueBar,
    refreshGitBranchAsync,
    applyLoadedSession,
    openRewindModal,
    bindWave2BSessionHandlers,
    hydrateWalletFooterBadgeAsync: walletCoordinator.hydrateWalletFooterBadgeAsync,
    getEndpointPromise: () => {
      endpointHydrationGate.release()
      return endpointPromise
    },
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
    removeSignalHandlers = shutdownCoordinator.installSignalHandlers(
      ["SIGTERM", "SIGHUP"],
      (exitCode) => {
        restoreTerminalSync()
        process.exit(exitCode)
      }
    )
  }

  // Paint immediately before loading `session.ts` or probing `:8093` (zero-loader instant boot, #15119).
  transcript.appendWelcomeHeader()
  input.focus()
  profiler?.mark("tui-shell-mounted")
  renderer.once(CliRenderEvents.FRAME, onFirstRenderedFrame)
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
    workspaceTrustEnabled &&
    !options.promptForWorkspaceTrust &&
    !trustGate.trusted &&
    (trustGate.artifacts.hasRepoMcpConfig ||
      trustGate.artifacts.hasRepoSettings ||
      trustGate.artifacts.hasRepoHooks)
  ) {
    const trustOutcome = await runInteractiveWorkspaceTrustGateIfNeeded({
      workspaceTrustEnabled,
      hasCustomTrustPrompt: Boolean(options.promptForWorkspaceTrust),
      trustGate,
      modalCoordinator,
      mcpManager,
      chrome,
      syncActiveViewport,
      input
    })
    if (trustOutcome.shouldExit) {
      await finishAndExit()
      await exitPromise
      return
    }
    trustGate = trustOutcome.nextGate
  }

  endpointPromise = firstFrameGate
    .then(async () => {
      await endpointHydrationGate.wait()
      if (closing) return
      refreshGitBranchAsync()
      if (!options.bare && turnCounter === 0) {
        try {
          cachedRecentSessions = listSavedSessions({ cwd: process.cwd(), limit: 3 })
          if (cachedRecentSessions.length > 0 && !closing && turnCounter === 0) {
            transcript.transcriptWindow.remountVisible({
              filter: (entry) => entry.kind === "welcome"
            })
          }
        } catch {
          /* ignore */
        }
      }
      return turnController.refreshSelection(activeMode)
    })
    .catch(() => {})

  options.onReady?.({
    finishAndExit,
    runPrompt: turnController.runPrompt,
    setComposerText: (text) => composer.setComposerText(text),
    sessionStore: transcript.sessionStore,
    uiEffectRunner,
    modalCoordinator,
    wave3Modals,
    todoOverlay,
    pluginSlots,
    isViewingEarnMode: earnCoordinator.isViewingEarnMode
  })

  try {
    await exitPromise
  } finally {
    await activeServerBridge?.close()
  }
  perfBench.flushReceiptIfPresent()
}
