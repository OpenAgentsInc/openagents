/**
 * Shared types, environment/render-lib setup, lazy MCP proxy, TBench autocomplete
 * hydration, and wallet footer badge helpers for `chatApp`.
 */
import { execFile } from "node:child_process"
import * as fs from "node:fs"
import * as path from "node:path"
import { performance } from "node:perf_hooks"
import {
  BoxRenderable,
  CliRenderEvents,
  getTreeSitterClient,
  setRenderLibPath,
  type CliRenderer,
  type Renderable,
  type ScrollBoxRenderable,
  type TextareaRenderable
} from "@opentui/core"
import type * as Context from "effect/Context"
import type { ComposerTBenchTaskOption } from "@openagentsinc/shared/composer-tbench.ts"
import { earnCapabilities } from "#capabilities/earn"
import { tbenchUiCapabilities } from "#capabilities/tbench-ui"
import { walletCapabilities } from "#capabilities/wallet"
import type { TBenchControllerLike } from "../../capabilities/tbench.types.ts"
import type { AgentPermissionMode } from "../../chat/permissions.ts"
import type {
  PreferenceTuiScreenMode,
  ReasoningEffortProfile,
  ScreenModePreference
} from "../../chat/preferences.ts"
import type { ChatImageAttachment, ExecutionMode } from "../../chat/provider.ts"
import {
  createSessionTranscript,
  openExistingSessionTranscript,
  type LoadedSession
} from "../../chat/transcript.ts"
import type { TuiSessionController } from "../../contracts/sessionView.ts"
import type {
  McpElicitationHandler,
  McpManager,
  PluginMcpServerRegistration
} from "../../mcp/client.ts"
import type { StartupProfiler } from "../../telemetry/startupProfiler.ts"
import type { DayToDayProfileName } from "../zeratulHud.ts"
import type {
  AskUserQuestionRequest,
  AskUserQuestionResponse
} from "../../tools/askUserQuestionTool.ts"
import type { ApprovalQueueController } from "../approvalPanel.ts"
import type { createChromeController } from "../chromeHelpers.ts"
import type { ClientServerBridgeLike } from "../clientSession.ts"
import type { createComposerController } from "../composerController.ts"
import type { StoredPasteEntry } from "../composerHelpers.ts"
import type {
  ChatAppModalCoordinator,
  OverlayPickerController,
  Wave3ModalDispatcher
} from "../modalDispatcher.ts"
import { PluginTuiSlotRegistry } from "../pluginSlots.ts"
import type {
  PromptDeliveryMode,
  PromptQueue,
  PromptQueuePriority,
  SteerController,
  TurnLifecycleGuard
} from "../promptQueue.ts"
import { shutdownSplitFooterRenderer, type SplitFooterController } from "../splitFooter/index.ts"
import type { TuiSessionStore, TuiSessionStoreService } from "../state/sessionStore.ts"
import type { SubagentViewController } from "../subagentView.ts"
import type {
  DesktopNotifier,
  ResolvedTuiScreenMode,
  TabProgressController,
  TerminalTitleController
} from "../terminalProtocol.ts"
import type { PsionicThemeTokens, ThemePreferenceName, ThemePresetName } from "../theme.ts"
import type { TodoOverlayController } from "../todoOverlay.ts"
import type { createTranscriptController } from "../transcriptController.ts"
import type { UiEffectRunner } from "../uiEffectRunner.ts"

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
  readonly uiEffectRunner: UiEffectRunner<TuiSessionStoreService>
  readonly modalCoordinator: ChatAppModalCoordinator
  readonly wave3Modals: Wave3ModalDispatcher
  readonly todoOverlay: TodoOverlayController
  readonly pluginSlots: PluginTuiSlotRegistry
  readonly isViewingEarnMode: () => boolean
}

export interface LaunchChatTuiOptions {
  readonly context?: Context.Context<never> | undefined
  readonly profiler?: StartupProfiler | undefined
  readonly perfBench?: boolean | undefined
  readonly perfBenchOut?: string | undefined
  readonly renderer?: CliRenderer | undefined
  readonly onReady?: ((handle: ChatTuiRuntimeHandle) => void) | undefined
  readonly onFirstFrame?: ((elapsedMs: number) => void) | undefined
  readonly onFirstKeystrokeEcho?: ((elapsedMs: number) => void) | undefined
  readonly warmTreeSitterClient?: (() => Promise<void>) | undefined
  readonly mode?: ExecutionMode | undefined
  readonly baseUrl?: string | undefined
  readonly model?: string | undefined
  readonly executionStrategy?: "kv-append" | "zeratul-crafted" | undefined
  readonly profile?: DayToDayProfileName | undefined
  readonly analysis?: boolean | undefined
  readonly fallbackModel?: string | undefined
  readonly subagentModel?: string | undefined
  readonly apiKey?: string | undefined
  readonly systemPrompt?: string | undefined
  readonly appendSystemPrompt?: string | undefined
  readonly reasoningEffort?: ReasoningEffortProfile | undefined
  readonly subagentEffort?: ReasoningEffortProfile | "inherit" | undefined
  readonly resume?: string | undefined
  readonly continueSession?: boolean | undefined
  readonly forkSession?: boolean | undefined
  readonly sessionId?: string | undefined
  readonly sessionName?: string | undefined
  readonly noSessionPersistence?: boolean | undefined
  readonly themeName?: ThemePreferenceName | undefined
  readonly theme?: PsionicThemeTokens | undefined
  readonly tuiScreenMode?: PreferenceTuiScreenMode | undefined
  readonly maxMountedTranscriptItems?: number | undefined
  readonly goal?: string | undefined
  readonly goalBudget?: number | undefined
  readonly rsi?: string | undefined
  readonly rsiBench?: string | undefined
  readonly rsiCapUsdMicros?: number | undefined
  readonly rsiCloud?: boolean | undefined
  readonly maxContinuations?: number | undefined
  readonly persistent?: boolean | undefined
  readonly coordinatorMode?: boolean | undefined
  readonly trustWorkspace?: boolean | undefined
  readonly permissionMode?: AgentPermissionMode | undefined
  readonly dangerouslySkipPermissions?: boolean | undefined
  readonly allowDangerouslySkipPermissions?: boolean | undefined
  readonly tools?: ReadonlyArray<string> | undefined
  readonly additionalDirectories?: ReadonlyArray<string> | undefined
  readonly agent?: string | undefined
  readonly agents?: Readonly<Record<string, unknown>> | undefined
  readonly apiTimeoutMs?: number | undefined
  readonly mcpServers?: ReadonlyArray<string> | undefined
  readonly mcpConfigs?: ReadonlyArray<string> | undefined
  readonly strictMcpConfig?: boolean | undefined
  readonly bare?: boolean | undefined
  readonly verbose?: boolean | undefined
  readonly prefersReducedMotion?: boolean | undefined
  readonly promptForWorkspaceTrust?:
    | ((request: { readonly cwd: string; readonly canonicalPath: string }) => Promise<boolean>)
    | undefined
  readonly serverBridge?: ClientServerBridgeLike | undefined
  readonly resolveServerBridge?: (() => Promise<ClientServerBridgeLike>) | undefined
  readonly bootLocalPsionicModel?: TuiSessionController["bootLocalPsionicModel"] | undefined
  readonly ensureLocalPsionicPort?: TuiSessionController["ensureLocalPsionicPort"] | undefined
  readonly pluginSlots?: PluginTuiSlotRegistry | undefined
  readonly earnSessionOptions?: Readonly<Record<string, unknown>> | undefined
}

export interface ChatSessionWave2BSeam {
  setAskUserQuestionHandler?:
    | ((
        handler: ((req: AskUserQuestionRequest) => Promise<AskUserQuestionResponse>) | undefined
      ) => void)
    | undefined
  appendBashEscapeContext?:
    | ((entry: {
        readonly command: string
        readonly stdout: string
        readonly stderr: string
        readonly exitCode: number
      }) => void)
    | undefined
}

export interface RunPromptOptions {
  readonly displayUserText?: string | false | undefined
  readonly images?: ReadonlyArray<ChatImageAttachment> | undefined
  readonly pastes?: ReadonlyArray<StoredPasteEntry> | undefined
  readonly priority?: PromptQueuePriority | undefined
  readonly delivery?: PromptDeliveryMode | undefined
}

export interface ChatAppContext {
  readonly options: LaunchChatTuiOptions
  readonly isInjectedRenderer: boolean
  readonly renderer: CliRenderer
  readonly input: TextareaRenderable
  readonly subagentScrollBox: ScrollBoxRenderable
  readonly earnScrollBox: ScrollBoxRenderable
  readonly uiEffectRunner: UiEffectRunner<TuiSessionStoreService>
  readonly modalCoordinator: ChatAppModalCoordinator
  readonly subagentViewController: SubagentViewController<Renderable>
  readonly chrome: ReturnType<typeof createChromeController>
  readonly splitFooter: SplitFooterController
  readonly transcript: ReturnType<SplitFooterController["bindTranscript"]>
  readonly baseTranscript: ReturnType<typeof createTranscriptController>
  readonly todoOverlay: TodoOverlayController
  readonly overlayPickers: OverlayPickerController
  readonly approvalQueue: ApprovalQueueController
  readonly composer: ReturnType<typeof createComposerController>
  readonly wave3Modals: Wave3ModalDispatcher
  readonly pluginSlots: PluginTuiSlotRegistry
  readonly mcpManager: McpManager
  readonly ensureMcpManager: () => Promise<McpManager>
  readonly ensureTBenchController: () => Promise<TBenchControllerLike>
  readonly terminalTitle: TerminalTitleController
  readonly desktopNotifier: DesktopNotifier
  readonly tabProgress: TabProgressController
  readonly turnGuard: TurnLifecycleGuard
  readonly promptQueue: PromptQueue
  readonly steerController: SteerController
  readonly isClosing: () => boolean
  readonly getTheme: () => PsionicThemeTokens
  readonly getActiveThemeName: () => ThemePresetName
  readonly getActiveMode: () => ExecutionMode
  readonly setActiveMode: (mode: ExecutionMode) => void
  readonly getActiveEffort: () => ReasoningEffortProfile
  readonly setActiveEffort: (effort: ReasoningEffortProfile) => void
  readonly getActiveSubagentModel: () => string | undefined
  readonly setActiveSubagentModel: (model: string | undefined) => void
  readonly getScreenModePref: () => ScreenModePreference
  readonly setScreenModePref: (pref: ScreenModePreference) => void
  readonly getResolvedScreenMode: () => ResolvedTuiScreenMode
  readonly setResolvedScreenMode: (mode: ResolvedTuiScreenMode) => void
  readonly getEffectiveReducedMotion: () => boolean
  readonly getShowTokenSpeed: () => boolean
  readonly isWorkspaceTrusted: () => boolean
  readonly getSession: () => TuiSessionController | undefined
  readonly setSession: (next: TuiSessionController | undefined) => void
  readonly getActiveServerBridge: () => ClientServerBridgeLike | undefined
  readonly setActiveServerBridge: (bridge: ClientServerBridgeLike | undefined) => void
  readonly getActiveAbort: () => AbortController | undefined
  readonly setActiveAbort: (abort: AbortController | undefined) => void
  readonly getActiveTurnGeneration: () => number | undefined
  readonly setActiveTurnGeneration: (gen: number | undefined) => void
  readonly getTurnCounter: () => number
  readonly incrementTurnCounter: () => number
  readonly getViewingSubagentId: () => string | undefined
  readonly isViewingEarnMode: () => boolean
  readonly exitEarnMode: () => void
  readonly enterEarnMode: (initialPrompt?: string) => Promise<void>
  readonly submitEarnPrompt: (promptText: string) => Promise<void>
  readonly appendEarnLocalNotice: (text: string) => void
  readonly setActiveTurnReceivedFirstToken: (val: boolean) => void
  readonly getActiveTurnReceivedFirstToken: () => boolean
  readonly setActiveTurnStreamTokens: (val: number) => void
  readonly getActiveTurnStreamTokens: () => number
  readonly setComposerBusy: (busy: boolean) => void
  readonly syncActiveViewport: () => void
  readonly refreshPromptQueueBar: () => void
  readonly refreshGitBranchAsync: () => void
  readonly applyLoadedSession: (loaded: LoadedSession, isAtif: boolean) => void
  readonly openRewindModal: () => void
  readonly bindWave2BSessionHandlers: (target: TuiSessionController) => void
  readonly hydrateWalletFooterBadgeAsync: (opts?: {
    readonly allowLiveSync?: boolean | undefined
  }) => Promise<void>
  readonly getEndpointPromise: () => Promise<unknown>
  readonly finishAndExit: () => Promise<void>
}

export const errorToString = (err: unknown): string =>
  err instanceof Error ? err.message : String(err)

export async function shutdownRenderer(renderer: CliRenderer): Promise<void> {
  await shutdownSplitFooterRenderer(renderer)
}

export function configureBundledOpenTuiRenderLib(): void {
  const libName =
    process.platform === "darwin"
      ? "libopentui.dylib"
      : process.platform === "win32"
        ? "opentui.dll"
        : "libopentui.so"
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
    } catch {
      /* ignore missing candidate */
    }
  }
}

export function createLazyMcpManagerProxy(options: {
  readonly cwd: string
  readonly mcpConfigs?: ReadonlyArray<string> | undefined
  readonly strictMcpConfig?: boolean | undefined
  readonly getInitialTrusted: () => boolean
}): {
  readonly mcpManager: McpManager
  readonly ensureMcpManager: () => Promise<McpManager>
} {
  let realMcpManager: McpManager | undefined
  let pendingElicitationHandler: McpElicitationHandler | undefined
  let pendingWorkspaceTrusted: boolean | undefined
  let pendingPluginMcpRegistrations: ReadonlyArray<PluginMcpServerRegistration> | undefined

  const ensureMcpManager = async (): Promise<McpManager> => {
    if (realMcpManager) return realMcpManager
    const resolvedMcpOpts =
      (options.mcpConfigs && options.mcpConfigs.length > 0) || options.strictMcpConfig
        ? (await import("../../modes/mcpCli.ts")).resolveMcpManagerConfigOptions({
            cwd: options.cwd,
            mcpConfigs: options.mcpConfigs,
            strictMcpConfig: options.strictMcpConfig
          })
        : undefined
    const { McpManager: McpManagerCtor } = await import("../../mcp/client.ts")
    if (realMcpManager) return realMcpManager
    realMcpManager = new McpManagerCtor({
      cwd: options.cwd,
      trustedWorkspace: pendingWorkspaceTrusted ?? options.getInitialTrusted(),
      ...(resolvedMcpOpts
        ? {
            ephemeralServers: resolvedMcpOpts.ephemeralServers,
            strictMcpConfig: resolvedMcpOpts.strictMcpConfig
          }
        : {})
    })
    if (pendingElicitationHandler) realMcpManager.setElicitationHandler(pendingElicitationHandler)
    if (pendingPluginMcpRegistrations)
      realMcpManager.syncPluginMcpServers(pendingPluginMcpRegistrations)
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
        return (h: McpElicitationHandler | undefined) => {
          pendingElicitationHandler = h
        }
      }
      if (prop === "setWorkspaceTrusted") {
        return (trusted: boolean) => {
          pendingWorkspaceTrusted = trusted
        }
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

  return { mcpManager, ensureMcpManager }
}

export function createTBenchAutocompleteCoordinator(deps: {
  readonly isClosing: () => boolean
  readonly isFirstFrameRecorded: () => boolean
  readonly getSession: () => TuiSessionController | undefined
}): {
  readonly ensureTBenchController: () => Promise<TBenchControllerLike>
  readonly hydrateTBenchAutocompleteTasksAsync: () => Promise<void>
  readonly getTBenchAutocompleteTasks: () => ReadonlyArray<ComposerTBenchTaskOption>
  readonly getLoadedController: () => TBenchControllerLike | undefined
} {
  let tbenchAutocompleteTasks: ReadonlyArray<ComposerTBenchTaskOption> = []
  let tbenchAutocompleteHydrated = false
  let tbenchController: TBenchControllerLike | undefined
  let tbenchControllerPromise: Promise<TBenchControllerLike> | undefined

  const ensureTBenchController = async (): Promise<TBenchControllerLike> => {
    if (tbenchController) return tbenchController
    if (!tbenchControllerPromise) {
      tbenchControllerPromise = tbenchUiCapabilities.loadTBenchCapabilities().then((caps) => {
        tbenchController = caps.createTBenchController({
          onBindContainer: (binding) => deps.getSession()?.bindContainer(binding),
          onUnbindContainer: () => deps.getSession()?.unbindContainer(),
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
    if (deps.isClosing() || tbenchAutocompleteHydrated) return
    tbenchAutocompleteHydrated = true
    try {
      tbenchAutocompleteTasks = ctrl.listAutocompleteTasks()
    } catch {
      tbenchAutocompleteTasks = []
    }
  }

  const getTBenchAutocompleteTasks = (): ReadonlyArray<ComposerTBenchTaskOption> => {
    if (
      deps.isFirstFrameRecorded() &&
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

  return {
    ensureTBenchController,
    hydrateTBenchAutocompleteTasksAsync,
    getTBenchAutocompleteTasks,
    getLoadedController: () => tbenchController
  }
}

export function createWalletFooterCoordinator(deps: {
  readonly isClosing: () => boolean
  readonly getActiveServerBridge: () => ClientServerBridgeLike | undefined
  readonly hasResolveServerBridge: boolean
  readonly isSovereignPluginEnabled?: (() => boolean) | undefined
  readonly isEarnPluginEnabled?: (() => boolean) | undefined
  readonly onBadge: (badge: string) => void
  readonly onEarnBadge?: ((badge: string) => void) | undefined
}): {
  readonly hydrateWalletFooterBadgeAsync: (opts?: {
    readonly allowLiveSync?: boolean | undefined
  }) => Promise<void>
  readonly disposeWalletSubscription: () => void
} {
  let unsubscribeWalletRuntime: (() => void) | undefined
  let unsubscribeEarnRuntime: (() => void) | undefined
  let walletDaemonAttachedUrl: string | undefined

  const hydrateEarnFooterBadgeAsync = async (): Promise<void> => {
    if (typeof __PSIONIC_FEATURE_EARN__ === "undefined" || !__PSIONIC_FEATURE_EARN__ || !deps.onEarnBadge) {
      return
    }
    try {
      const unsub = await earnCapabilities.hydrateFooterBadge(
        (badge) => {
          if (!deps.isClosing()) deps.onEarnBadge?.(badge)
        },
        { isPluginEnabled: deps.isEarnPluginEnabled }
      )
      if (deps.isClosing()) {
        unsub()
        return
      }
      unsubscribeEarnRuntime?.()
      unsubscribeEarnRuntime = unsub
    } catch {
      // Earn badge degrades gracefully when unavailable.
    }
  }

  const hydrateWalletFooterBadgeAsync = async (opts?: {
    readonly allowLiveSync?: boolean | undefined
  }): Promise<void> => {
    void hydrateEarnFooterBadgeAsync()
    if (typeof __PSIONIC_FEATURE_WALLET__ === "undefined" || !__PSIONIC_FEATURE_WALLET__) {
      return
    }
    if (deps.isSovereignPluginEnabled && !deps.isSovereignPluginEnabled()) {
      return
    }
    try {
      const bridgeWithUrl = deps.getActiveServerBridge() as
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
          : !deps.getActiveServerBridge() && deps.hasResolveServerBridge
      const unsub = await walletCapabilities.hydrateFooterBadge(
        (badge) => {
          if (!deps.isClosing()) deps.onBadge(badge)
        },
        { skipLiveSync }
      )
      if (deps.isClosing()) {
        unsub()
        return
      }
      unsubscribeWalletRuntime?.()
      unsubscribeWalletRuntime = unsub
    } catch {
      // Wallet badge degrades gracefully when runtime is unavailable.
    }
  }

  return {
    hydrateWalletFooterBadgeAsync,
    disposeWalletSubscription: () => {
      unsubscribeWalletRuntime?.()
      unsubscribeWalletRuntime = undefined
      unsubscribeEarnRuntime?.()
      unsubscribeEarnRuntime = undefined
    }
  }
}

export interface EarnModeViewportCoordinator {
  readonly isViewingEarnMode: () => boolean
  readonly getController: () =>
    | import("../earnTranscriptView.ts").EarnTranscriptController
    | undefined
  readonly getComposerPlaceholder: () => string
  readonly clearViewingFlag: () => void
  readonly exitEarnMode: () => void
  readonly enterEarnMode: (initialPrompt?: string) => Promise<void>
  readonly submitEarnPrompt: (promptText: string) => Promise<void>
  readonly appendEarnLocalNotice: (text: string) => void
  readonly renderActiveViewport: (
    syntaxStyle: import("@opentui/core").SyntaxStyle,
    theme: PsionicThemeTokens,
    thinkingSyntaxStyle: import("@opentui/core").SyntaxStyle
  ) => void
  readonly dispose: () => void
}

export function createEarnModeViewportCoordinator(deps: {
  readonly renderer: CliRenderer
  readonly input: TextareaRenderable
  readonly earnScrollBox: ScrollBoxRenderable
  readonly defaultPlaceholder: string
  readonly homeDir: string
  readonly cwd: string
  readonly earnSessionOptions?: Readonly<Record<string, unknown>> | undefined
  readonly isClosing: () => boolean
  readonly getTheme: () => PsionicThemeTokens
  readonly closeAutocomplete: () => void
  readonly clearSubagentAndPanel: () => void
  readonly syncActiveViewport: () => void
  readonly updateChrome: () => void
  readonly setComposerBusy: (busy: boolean) => void
  readonly getActiveAbort: () => AbortController | undefined
  readonly setActiveAbort: (ab: AbortController | undefined) => void
  readonly setTurnTokenState: (receivedFirst: boolean, tokens: number) => void
  readonly chrome: ReturnType<typeof createChromeController>
  readonly terminalTitle: TerminalTitleController
  readonly tabProgress: TabProgressController
  readonly onSettled: () => void
}): EarnModeViewportCoordinator {
  let viewingEarnMode = false
  let earnViewController:
    | import("../earnTranscriptView.ts").EarnTranscriptController
    | undefined

  const ensureControllerSync = ():
    | import("../earnTranscriptView.ts").EarnTranscriptController
    | undefined => {
    if (earnViewController) return earnViewController
    if (typeof __PSIONIC_FEATURE_EARN__ === "undefined" || !__PSIONIC_FEATURE_EARN__) {
      return undefined
    }
    const created = earnCapabilities.createEarnTranscriptControllerSync(deps.earnScrollBox, {
      homeDir: deps.homeDir,
      cwd: deps.cwd,
      ...(deps.earnSessionOptions ?? {}),
      onRender: () => {
        if (deps.isClosing() || !viewingEarnMode) return
        deps.syncActiveViewport()
        deps.updateChrome()
        deps.renderer.requestRender()
      },
      onSettled: deps.onSettled
    }) as import("../earnTranscriptView.ts").EarnTranscriptController | undefined
    earnViewController = created
    return created
  }

  const runWithEarnTurnChrome = async (
    work: (ui: import("../earnTranscriptView.ts").EarnTurnUiCallbacks) => Promise<void>,
    initialSpinnerVerb = "Earn Concierge · Gemini Helium ($0.00)…"
  ): Promise<void> => {
    deps.setComposerBusy(true)
    const earnAbort = new AbortController()
    deps.setActiveAbort(earnAbort)
    deps.setTurnTokenState(false, 0)
    deps.chrome.stalledRetryTracker.startTurn(Date.now())
    deps.terminalTitle.setState("busy")
    deps.tabProgress.setIndeterminate()
    deps.chrome.startSpinner(initialSpinnerVerb, true)
    try {
      await work({
        signal: earnAbort.signal,
        onSpinnerVerb: (verb) => deps.chrome.updateSpinnerVerb(verb),
        onStreamTokens: (tokens) => {
          deps.setTurnTokenState(true, tokens)
          deps.chrome.stalledRetryTracker.recordStreamActivity()
        }
      })
      if (earnAbort.signal.aborted) {
        deps.chrome.stopSpinner("Interrupted.", deps.getTheme().feedback.warning)
      } else {
        deps.chrome.stopSpinner()
      }
    } finally {
      if (deps.getActiveAbort() === earnAbort) deps.setActiveAbort(undefined)
      if (deps.chrome.isSpinnerRunning()) deps.chrome.stopSpinner()
      deps.terminalTitle.setState("idle")
      deps.tabProgress.clear()
      deps.setComposerBusy(false)
      if (!deps.isClosing()) {
        deps.syncActiveViewport()
        deps.updateChrome()
        deps.input.focus()
        deps.renderer.requestRender()
      }
    }
  }

  return {
    isViewingEarnMode: () => viewingEarnMode,
    getController: () => earnViewController,
    getComposerPlaceholder: () =>
      earnViewController?.getComposerPlaceholder() ?? deps.defaultPlaceholder,
    clearViewingFlag: () => {
      viewingEarnMode = false
    },
    exitEarnMode: () => {
      if (!viewingEarnMode) return
      viewingEarnMode = false
      deps.syncActiveViewport()
      deps.updateChrome()
      if (!deps.isClosing()) {
        deps.input.focus()
        deps.renderer.requestRender()
      }
    },
    enterEarnMode: async (initialPrompt?: string) => {
      const ctrl = ensureControllerSync()
      if (!ctrl || deps.isClosing()) return
      // Flip to the Earn viewport synchronously BEFORE any async disk trace scan or
      // network call so typing `/earn` switches screens on frame 0 (< 5 ms).
      deps.closeAutocomplete()
      deps.clearSubagentAndPanel()
      viewingEarnMode = true
      const fastOverview = ctrl.hydrateFastOverview()
      deps.syncActiveViewport()
      deps.updateChrome()
      deps.input.focus()
      deps.renderer.requestRender()

      const trimmedPrompt = initialPrompt?.trim() || undefined
      if (!fastOverview.cloudAuthenticated || (!trimmedPrompt && ctrl.session.hasStarted())) {
        await ctrl.enter(trimmedPrompt)
        deps.syncActiveViewport()
        deps.updateChrome()
        deps.renderer.requestRender()
        return
      }
      await runWithEarnTurnChrome(
        (ui) => ctrl.enter(trimmedPrompt, ui),
        fastOverview.scanPending
          ? "Earn Concierge · Scanning local traces…"
          : "Earn Concierge · Gemini Helium ($0.00)…"
      )
    },
    submitEarnPrompt: async (promptText: string) => {
      const ctrl = ensureControllerSync()
      if (!ctrl || deps.isClosing()) return
      const trimmed = promptText.trim()
      if (!trimmed) return
      if ((ctrl.getPendingOffer() || ctrl.getPendingRefund()) && /^(?:n|no|cancel|decline)$/i.test(trimmed)) {
        await ctrl.submitUserPrompt(trimmed)
        deps.syncActiveViewport()
        deps.updateChrome()
        deps.renderer.requestRender()
        return
      }
      await runWithEarnTurnChrome((ui) => ctrl.submitUserPrompt(trimmed, ui))
    },
    appendEarnLocalNotice: (text: string) => {
      if (!earnViewController) return
      earnViewController.appendLocalMarkdownNotice(text)
      void earnViewController.refreshOverview()
    },
    renderActiveViewport: (syntaxStyle, theme, thinkingSyntaxStyle) => {
      if (!earnViewController) return
      earnViewController.render(
        deps.renderer,
        deps.earnScrollBox,
        syntaxStyle,
        theme,
        thinkingSyntaxStyle
      )
      deps.input.placeholder = earnViewController.getComposerPlaceholder()
    },
    dispose: () => {
      earnViewController?.dispose()
    }
  }
}

export function mountChatAppPluginSlotHost(opts: {
  readonly renderer: CliRenderer
  readonly shell: BoxRenderable
  readonly inputBox: BoxRenderable
  readonly providedSlots?: PluginTuiSlotRegistry | undefined
  readonly getSession: () => TuiSessionController | undefined
  readonly getTheme: () => PsionicThemeTokens
  readonly isClosing: () => boolean
}): {
  readonly pluginSlots: PluginTuiSlotRegistry
  readonly syncPluginSlotBox: () => void
  readonly unsubscribePluginSlots: () => void
} {
  const pluginSlotBox = new BoxRenderable(opts.renderer, {
    id: "psionic-plugin-slots",
    width: "100%",
    visible: false,
    flexDirection: "column",
    paddingLeft: 2,
    paddingRight: 2
  })
  const dockHost = (opts.inputBox.parent as BoxRenderable | null | undefined) ?? opts.shell
  if (typeof dockHost.insertBefore === "function") {
    dockHost.insertBefore(pluginSlotBox, opts.inputBox)
  } else {
    dockHost.add(pluginSlotBox)
  }
  const pluginSlots = opts.providedSlots ?? new PluginTuiSlotRegistry()
  pluginSlots.setModWorker(() => {
    const runtimeSession = opts.getSession() as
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
    if (opts.isClosing()) return
    const count = pluginSlots.renderAllSlots(opts.renderer, pluginSlotBox, opts.getTheme())
    pluginSlotBox.visible = count > 0
    opts.renderer.requestRender()
  }
  const unsubscribePluginSlots = pluginSlots.subscribe(syncPluginSlotBox)
  syncPluginSlotBox()
  return { pluginSlots, syncPluginSlotBox, unsubscribePluginSlots }
}

export function applyLoadedSessionToChatApp(opts: {
  readonly session: TuiSessionController | undefined
  readonly cwd: string
  readonly loaded: LoadedSession
  readonly isAtif: boolean
  readonly todoOverlay: TodoOverlayController
  readonly composer: ReturnType<typeof createComposerController> | undefined
  readonly transcript: ReturnType<SplitFooterController["bindTranscript"]>
  readonly refreshAgentPanel: () => void
}): void {
  const { session, loaded, isAtif } = opts
  if (!session) return
  session.getSubagentRegistry().clearAll()
  const writer = isAtif
    ? createSessionTranscript({ cwd: opts.cwd, endpoint: session.getEndpoint() })
    : openExistingSessionTranscript(loaded.summary.filePath, loaded.summary.sessionId)
  session.restoreLoadedSession(loaded, writer)
  opts.todoOverlay.bindStore(session.getTodoStore())
  opts.composer?.bindSession(session.getSessionId(), [
    ...loaded.history.filter((m) => m.role === "user").map((m) => m.content),
    ...loaded.restoredTurns.map((t) => t.prompt)
  ])
  opts.transcript.replayRestoredSession(loaded)
  opts.refreshAgentPanel()
}

export function createDisabledWorkspaceTrustGate(cwd: string) {
  return {
    trusted: true,
    canonicalPath: cwd,
    source: "disabled" as const,
    phase: 2 as const,
    warning: undefined,
    activeEnv: process.env,
    artifacts: {
      hasRepoMcpConfig: false,
      hasRepoSettings: false,
      hasRepoHooks: false,
      detectedPaths: [] as ReadonlyArray<string>
    }
  }
}

export async function resolveInitialChatAppTrustGate(opts: {
  readonly cwd: string
  readonly trustWorkspaceFlag?: boolean | undefined
  readonly promptForWorkspaceTrust?: LaunchChatTuiOptions["promptForWorkspaceTrust"]
}) {
  const { resolveWorkspaceTrustGate } = await import("../../runtime/trust.ts")
  return resolveWorkspaceTrustGate(opts.cwd, {
    trustWorkspaceFlag: opts.trustWorkspaceFlag,
    headless: false,
    workspaceTrustEnabled: true,
    promptForTrust: opts.promptForWorkspaceTrust
      ? (req) => opts.promptForWorkspaceTrust!({ cwd: req.cwd, canonicalPath: req.canonicalPath })
      : undefined
  })
}

export function releaseTtyRawModeAndStdin(): void {
  if (process.stdin.isTTY && typeof process.stdin.setRawMode === "function") {
    try {
      process.stdin.setRawMode(false)
    } catch {
      /* ignore */
    }
  }
  try {
    process.stdin.pause()
    process.stdin.unref?.()
  } catch {
    /* ignore */
  }
}

export function queryGitBranchAsync(
  cwd: string,
  onBranch: (resolved: string | undefined) => void
): void {
  try {
    execFile(
      "git",
      ["rev-parse", "--abbrev-ref", "HEAD"],
      { cwd, timeout: 1_500 },
      (err, stdout) => {
        const next = !err ? stdout.trim() : ""
        const resolved = next.length > 0 && next !== "HEAD" ? next : undefined
        onBranch(resolved)
      }
    )
  } catch {
    /* ignore missing git binary */
  }
}

export interface ChatAppPerfBenchCoordinator {
  readonly active: boolean
  readonly recordFirstFrame: (deps: {
    readonly inputFocused: boolean
    readonly isSpinnerRunning: boolean
    readonly isClosing: () => boolean
    readonly isInjectedRenderer: boolean
    readonly setComposerText: (text: string, cursorOffset?: number) => void
  }) => void
  readonly onComposerContentChanged?: ((text: string) => void) | undefined
  readonly clearTimers: () => void
  readonly flushReceiptIfPresent: () => void
}

export function createChatAppPerfBenchCoordinator(deps: {
  readonly options: LaunchChatTuiOptions
  readonly launchEntryHrNs: bigint
  readonly getRenderer: () => CliRenderer
  readonly getPlainText: () => string
  readonly getScreenMode: () => string
  readonly isClosing: () => boolean
  readonly finishAndExit: () => Promise<void>
}): ChatAppPerfBenchCoordinator {
  const { options, launchEntryHrNs } = deps
  const profiler = options.profiler
  const active = Boolean(options.perfBench || process.env["PSIONIC_PERF_BENCH"] === "1")
  const outPath = options.perfBenchOut ?? process.env["PSIONIC_PERF_BENCH_OUT"]?.trim()
  const externalKeys = process.env["PSIONIC_PERF_BENCH_EXTERNAL_KEYS"] === "1"
  const roundPerfMs = (v: number): number => Math.round(v * 1000) / 1000

  const spawnHrNs = (() => {
    if ("Bun" in globalThis) {
      const rawEpoch = process.env["PSIONIC_BENCH_SPAWN_EPOCH_MS"]?.trim()
      if (rawEpoch) {
        const parsedEpoch = Number.parseFloat(rawEpoch)
        const nowEpoch = performance.timeOrigin + performance.now()
        if (Number.isFinite(parsedEpoch) && parsedEpoch > 0 && nowEpoch >= parsedEpoch) {
          const nowHrNs = process.hrtime.bigint()
          const totalElapsedNs = BigInt(Math.max(0, Math.round((nowEpoch - parsedEpoch) * 1_000_000)))
          return nowHrNs - totalElapsedNs
        }
      }
      return 0n
    }
    const raw = process.env["PSIONIC_BENCH_SPAWN_NS"]?.trim()
    if (raw && /^\d+$/.test(raw)) {
      try {
        const parsed = BigInt(raw)
        if (parsed > 0n && parsed <= launchEntryHrNs) return parsed
      } catch {
        /* ignore */
      }
    }
    const priorNs = BigInt(Math.max(0, Math.round((profiler?.getTotalMs() ?? 0) * 1_000_000)))
    return launchEntryHrNs > priorNs ? launchEntryHrNs - priorNs : launchEntryHrNs
  })()

  let receiptToEmit: Record<string, unknown> | undefined
  let firstFrameHrNs = 0n
  let promptReadyMs = 0
  let initialFocused = false
  let loadingIndicators = 0
  let echoArmed = false
  let injectKeyTimer: ReturnType<typeof setTimeout> | undefined
  let echoFallbackTimer: ReturnType<typeof setTimeout> | undefined

  const clearTimers = (): void => {
    if (injectKeyTimer) {
      clearTimeout(injectKeyTimer)
      injectKeyTimer = undefined
    }
    if (echoFallbackTimer) {
      clearTimeout(echoFallbackTimer)
      echoFallbackTimer = undefined
    }
  }

  const handleEcho = (text: string): void => {
    if (!active || deps.isClosing() || echoArmed || !text.includes("p")) return
    echoArmed = true
    const acceptedHrNs = process.hrtime.bigint()
    let keyStartHrNs = acceptedHrNs
    const keyEpochFile = process.env["PSIONIC_PERF_BENCH_KEY_EPOCH_FILE"]?.trim()
    if (keyEpochFile) {
      try {
        const rawKeyEpoch = Number.parseFloat(fs.readFileSync(keyEpochFile, "utf8").trim())
        const nowEpoch = performance.timeOrigin + performance.now()
        if (Number.isFinite(rawKeyEpoch) && rawKeyEpoch > 0 && nowEpoch >= rawKeyEpoch) {
          const deltaNs = BigInt(Math.round((nowEpoch - rawKeyEpoch) * 1_000_000))
          const candidate = acceptedHrNs > deltaNs ? acceptedHrNs - deltaNs : firstFrameHrNs
          if (candidate >= firstFrameHrNs && candidate <= acceptedHrNs) {
            keyStartHrNs = candidate
          }
        }
      } catch {
        /* ignore */
      }
    }
    const renderer = deps.getRenderer()
    let settled = false
    const finalizeEcho = (): void => {
      if (settled) return
      settled = true
      if (echoFallbackTimer) {
        clearTimeout(echoFallbackTimer)
        echoFallbackTimer = undefined
      }
      renderer.off(CliRenderEvents.FRAME, finalizeEcho)
      const echoHrNs = process.hrtime.bigint()
      const echoMs = roundPerfMs(Math.max(0.001, Number(echoHrNs - keyStartHrNs) / 1_000_000))
      const ttftMs = roundPerfMs(Number(echoHrNs - spawnHrNs) / 1_000_000)
      options.onFirstKeystrokeEcho?.(echoMs)
      const composerReadyOnFirstFrame = initialFocused && loadingIndicators === 0
      const firstKeystrokeVerified = deps.getPlainText() === "p"
      const phasesMs = profiler
        ? { ...profiler.toPhasesRecord(), "tui-first-keystroke-echo": echoMs }
        : { "tui-first-keystroke-echo": echoMs }
      receiptToEmit = {
        schema: "psionic.perf-receipt.v1",
        surface: "tui",
        ok: composerReadyOnFirstFrame && firstKeystrokeVerified && promptReadyMs > 0,
        platform: `${process.platform}-${process.arch}`,
        runtime: "Bun" in globalThis ? "bun" : "node",
        screenMode: deps.getScreenMode(),
        permissionMode: options.permissionMode ?? "bypassPermissions",
        initialScreen: "chat",
        initialRevealAnim: 1.0,
        initialComposerFocused: initialFocused,
        composerReadyOnFirstFrame,
        loadingIndicatorsVisible: loadingIndicators,
        firstKeystrokeVerified,
        interactivePromptReadyMs: promptReadyMs,
        firstKeystrokeEchoMs: echoMs,
        ttffMs: promptReadyMs,
        ttftMs,
        phasesMs
      }
      void deps.finishAndExit()
    }
    renderer.once(CliRenderEvents.FRAME, finalizeEcho)
    renderer.requestRender()
    if (options.renderer !== undefined) {
      echoFallbackTimer = setTimeout(finalizeEcho, 20)
      echoFallbackTimer.unref?.()
    }
  }

  return {
    active,
    recordFirstFrame: (frameDeps) => {
      clearTimers()
      firstFrameHrNs = process.hrtime.bigint()
      promptReadyMs = roundPerfMs(Number(firstFrameHrNs - spawnHrNs) / 1_000_000)
      initialFocused = frameDeps.inputFocused
      loadingIndicators = frameDeps.isSpinnerRunning ? 1 : 0
      if (!active || frameDeps.isClosing()) return
      const readyFile = process.env["PSIONIC_PERF_BENCH_READY_FILE"]?.trim()
      if (readyFile) {
        try {
          const tmpReady = `${readyFile}.tmp`
          fs.writeFileSync(tmpReady, `${firstFrameHrNs.toString()}\n`, "utf8")
          fs.renameSync(tmpReady, readyFile)
        } catch {
          /* ignore */
        }
      }
      if (!externalKeys) {
        injectKeyTimer = setTimeout(() => {
          injectKeyTimer = undefined
          if (frameDeps.isClosing() || echoArmed) return
          if (!frameDeps.isInjectedRenderer && process.stdin.listenerCount("data") > 0) {
            process.stdin.emit("data", Buffer.from("p"))
          } else {
            frameDeps.setComposerText("p", 1)
            handleEcho("p")
          }
        }, 0)
        injectKeyTimer.unref?.()
      }
    },
    onComposerContentChanged: active ? handleEcho : undefined,
    clearTimers,
    flushReceiptIfPresent: () => {
      if (!receiptToEmit) return
      const payload = `${JSON.stringify(receiptToEmit, null, 2)}\n`
      if (outPath) {
        fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true })
        fs.writeFileSync(outPath, payload, "utf8")
      } else {
        process.stdout.write(payload)
      }
    }
  }
}

export function createDeferredEndpointHydrationGate(delayMs: number): {
  readonly wait: () => Promise<void>
  readonly release: () => void
} {
  let released = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let releaseFn: (() => void) | undefined
  return {
    wait: () => {
      if (released) return Promise.resolve()
      return new Promise<void>((resolve) => {
        let done = false
        const finish = (): void => {
          if (done) return
          done = true
          if (timer) {
            clearTimeout(timer)
            timer = undefined
          }
          resolve()
        }
        releaseFn = finish
        timer = setTimeout(finish, delayMs)
        timer.unref?.()
      })
    },
    release: () => {
      released = true
      if (timer) {
        clearTimeout(timer)
        timer = undefined
      }
      releaseFn?.()
    }
  }
}

export async function warmTreeSitterMarkdownHighlighter(
  isClosing: () => boolean,
  customWarm?: (() => Promise<void>) | undefined
): Promise<void> {
  if (isClosing()) return
  if (customWarm) {
    await customWarm()
    return
  }
  const client = getTreeSitterClient()
  await client.initialize()
  for (const filetype of ["markdown", "markdown_inline"]) {
    if (isClosing()) return
    await client.preloadParser(filetype)
  }
}
