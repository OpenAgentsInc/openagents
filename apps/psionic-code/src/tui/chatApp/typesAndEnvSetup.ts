/**
 * Shared types, environment/render-lib setup, lazy MCP proxy, TBench autocomplete
 * hydration, and wallet footer badge helpers for `chatApp`.
 */
import { execFile } from "node:child_process"
import * as fs from "node:fs"
import * as path from "node:path"
import {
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
import type { LoadedSession } from "../../chat/transcript.ts"
import type { TuiSessionController } from "../../contracts/sessionView.ts"
import type {
  McpElicitationHandler,
  McpManager,
  PluginMcpServerRegistration
} from "../../mcp/client.ts"
import type { StartupProfiler } from "../../telemetry/startupProfiler.ts"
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
import type { PluginTuiSlotRegistry } from "../pluginSlots.ts"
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
}

export interface LaunchChatTuiOptions {
  readonly context?: Context.Context<never> | undefined
  readonly profiler?: StartupProfiler | undefined
  readonly renderer?: CliRenderer | undefined
  readonly onReady?: ((handle: ChatTuiRuntimeHandle) => void) | undefined
  readonly onFirstFrame?: ((elapsedMs: number) => void) | undefined
  readonly warmTreeSitterClient?: (() => Promise<void>) | undefined
  readonly mode?: ExecutionMode | undefined
  readonly baseUrl?: string | undefined
  readonly model?: string | undefined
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
