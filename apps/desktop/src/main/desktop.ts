// Firm reason: 6 (Electron main desktop controller delegating to ManagedRuntime, DesktopWindowBus, AuthModeCoordinator, runtimeFactory, and domain ipc/* modules #14325 #14507).
import { Effect, Option, Redacted } from "effect"
import { loadDesktopMainEnvConfig } from "./desktopEnvConfig.ts"
import { app, type BrowserWindow, dialog, ipcMain, powerMonitor, powerSaveBlocker, safeStorage } from "electron"
import {
  createSwarmOpenCodePlugin,
  DEFAULT_ERGO_CONTEXT_TOKENS,
  DEFAULT_ERGO_LOCAL_CONTEXT_TOKENS,
  disposeDesktopServerAttachment,
  ERGO_API_KEY_SECRET_NAME,
  FIREWORKS_DEFAULT_BASE_URL,
  makeDefaultErgoEndpointStatus,
  makeDefaultFireworksEndpointStatus,
  OpenAgentsEngine,
  resolveDefaultPsionicSessionsDir,
  resolveEffectiveErgoEndpointUrl,
  resolveFireworksApiKey,
  shouldBypassCloudAuthForSubmit
} from "@openagentsinc/agent"
import { resolveLoginShellEnv } from "./shell-env.ts"
import type { LocalPsionicEndpointInfo } from "@openagentsinc/shared/hybrid-offload.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  OA_IPC,
  validateIdeInvokePayload,
  type DesktopIdeInvokeRequest
} from "../shared/ipc.ts"
import {
  createDesktopSidecarMutualExclusion,
  type DesktopRuntime
} from "./desktopRuntime.ts"
import { getSharedDesktopArtifactStore } from "./artifacts/artifactProtocol.ts"
import { DesktopIpcError } from "./effectErrors.ts"
import {
  createDesktopMainManagedRuntime,
  DesktopMainRuntimeService,
  runDesktopIpcEffect,
  type DesktopMainManagedRuntime
} from "./mainRuntime.ts"
import {
  createDesktopEngineEventHandler,
  createPsionicDaemonServerEventHandler
} from "./engineEventBridge.ts"
import { closeDesktopMobilePairingResources } from "./psionicMobilePairing.ts"
import { syncDesktopMcpServersToEngine } from "./ipc/antigravityAndMcpIpc.ts"
import { handleDesktopMessageWithContext } from "./ipc/desktopMessageRouter.ts"
import { handleIdeInvokeWithContext } from "./ipc/ideInvokeHandlers.ts"
import { registerDesktopSkillsIpcHandlers } from "./ipc/skillsIpc.ts"
import { installApplicationMenu } from "./menu.ts"
import { revealInFileManager } from "./native.ts"
import {
  createLocalModelController,
  type LocalModelController,
  type LocalModelControllerDeps
} from "./psionic/localModelController.ts"
import { createDesktopCollaborators, exportDesktopRuntimeDiagnostics } from "./runtimeFactory.ts"
import {
  evaluatePackagedPsionicSmoke,
  runPackagedSmokeCheck,
  type PsionicSmokeEvaluationInput,
  type PsionicSmokeEvaluationResult
} from "./smoke/desktopSmokeRunner.ts"
import { isSmokeExitEnabled } from "./smoke/smokeEnv.ts"
import { canonicalExistingDirectory, savePersistedCwdState } from "./state.ts"
import {
  checkForUpdatesNow,
  getBuildIdentity,
  getDisplayAppVersion,
  getPendingQuitScope,
  initAutoUpdater,
  isDesktopDevBuild
} from "./updater.ts"
import { createCoworkVmOpenCodePlugin } from "./vm/coworkOpenCodePlugin.ts"
import { setDesktopBadgeCount } from "./windows/attention.ts"
import { currentDesktopOs } from "./windows/defaults.ts"
import {
  createAppBrowserWindow,
  createEarlyWindow,
  getEarlyWindow,
  setAppWindowCreatedListener
} from "./windows/early.ts"
import type { IpcMessageSenderLike } from "./windows/scheme.ts"
import {
  buildWorkingDirectoryConfirmDialogOptions,
  createTrustedIpcHandlers,
  createWorkingDirectorySwitcher,
  type TrustedIpcHandlerDeps,
  type WorkingDirectorySwitchDeps,
  type WorkingDirectorySwitchResult,
  type WorkingDirectorySwitcher
} from "./workspace/workingDirSwitcher.ts"

export * from "./providers/byokDesktopHelpers.ts"
export {
  buildWorkingDirectoryConfirmDialogOptions,
  createLocalModelController,
  createTrustedIpcHandlers,
  createWorkingDirectorySwitcher,
  evaluatePackagedPsionicSmoke,
  type LocalModelController,
  type LocalModelControllerDeps,
  type PsionicSmokeEvaluationInput,
  type PsionicSmokeEvaluationResult,
  type TrustedIpcHandlerDeps,
  type WorkingDirectorySwitchDeps,
  type WorkingDirectorySwitchResult,
  type WorkingDirectorySwitcher
}

let runtime: DesktopRuntime | null = null
let managedRuntime: DesktopMainManagedRuntime | null = null
let releaseSleepBlockerHook: (() => void) | null = null
let resumeAuthListenerAttached = false

async function disposeDesktopRuntimeResources(rt: DesktopRuntime): Promise<void> {
  releaseSleepBlockerHook?.()
  releaseSleepBlockerHook = null
  setDesktopBadgeCount(0)
  rt.authManager.dispose()

  await Promise.allSettled([
    rt.localModels.dispose(),
    rt.ergoLocal.dispose(),
    rt.qwen4Local.dispose(),
    rt.dictation?.dispose(),
    Promise.resolve(rt.desktopHostSwarmSync?.dispose()),
    rt.coworkVmManager?.disposeAll(),
    disposeDesktopServerAttachment(rt.psionicServerAttachment, {
      stopOwnedDaemon: getPendingQuitScope() === "quit"
    }),
    closeDesktopMobilePairingResources(),
    rt.detachedRunner.stop({ scope: getPendingQuitScope() }),
    rt.sessionMcpHost.close(),
    Promise.resolve(rt.skillsBridge?.dispose()),
    rt.engine.close(),
    getSharedDesktopArtifactStore().dispose()
  ])
  rt.localProjectsStore?.close()
  rt.localTranscriptsStore?.close()
  rt.mcpStore.close()
  rt.store.close()
  rt.localKeyManager?.dispose()
}

export function ensureManagedRuntime(): DesktopMainManagedRuntime {
  if (!managedRuntime) {
    managedRuntime = createDesktopMainManagedRuntime({
      acquireRuntime: ensureRuntime,
      releaseRuntime: disposeDesktopRuntimeResources
    })
  }
  return managedRuntime
}

export function getLocalPsionicEndpoint(): LocalPsionicEndpointInfo | null {
  return runtime ? runtime.localModels.getLocalPsionicEndpoint() : null
}

function ensureRuntime(): DesktopRuntime {
  if (runtime) return runtime

  let rt: DesktopRuntime | null = null
  let engineRef: OpenAgentsEngine | null = null

  const c = createDesktopCollaborators({
    getRuntime: () => rt,
    ensureRuntime: () => rt ?? ensureRuntime(),
    getEngine: () => engineRef,
    applyWorkingDirectory
  })
  const {
    authManager,
    windowBus,
    store,
    psionic,
    localModels,
    ergoLocal,
    qwen4Local,
    transcribeLocal,
    dictation,
    qwen4TelemetryHub,
    qwen4Popout,
    surgeryPopout
  } = c
  const sidecarMutex = createDesktopSidecarMutualExclusion({
    psionic,
    localModels,
    ergoLocal,
    qwen4Local
  })

  const engine = new OpenAgentsEngine({
    cwd: c.persistedCwd.cwd,
    sessionsDir: resolveDefaultPsionicSessionsDir(),
    apiOrigin: authManager.apiOrigin,
    requireAuth: true,
    initialAuthHeader: null,
    refreshAuthHeader: ({ force }) => authManager.getFreshAuthHeader({ force }),
    ...(c.localMemoryEncryptionKey !== undefined
      ? { localMemoryEncryptionKey: c.localMemoryEncryptionKey }
      : {}),
    ...(c.localTranscriptEncryptionKey !== undefined
      ? { localTranscriptEncryptionKey: c.localTranscriptEncryptionKey }
      : {}),
    extraPlugins: [
      createSwarmOpenCodePlugin({
        backend: c.hostControlBackend,
        resolveCwd: () => rt?.activeCwd ?? c.persistedCwd.cwd
      }),
      createCoworkVmOpenCodePlugin({
        resolveSessionVm: (sessionId) => c.coworkVmManager.getSessionVm(sessionId)
      })
    ],
    psionic: {
      ensureServerBaseUrl: sidecarMutex.ensureServerBaseUrl,
      restartServer: sidecarMutex.restartServer,
      getContextLimit: () => localModels.getEffectiveContextTokens(),
      getReasoningEffort: () => c.getCurrentPrefs().localModelReasoningEffort,
      getModelDisplayName: () => localModels.getModelDisplayName(),
      isDsparkActive: () => localModels.isDsparkActive(),
      resolveErgoServerBaseUrl: () => resolveEffectiveErgoEndpointUrl(c.getCurrentPrefs()),
      getErgoApiKey: () =>
        store.getSecret(ERGO_API_KEY_SECRET_NAME, safeStorage) ??
        Option.getOrNull(Option.map(loadDesktopMainEnvConfig().ergoApiKey, Redacted.value)),
      getErgoContextLimit: () => rt?.ergoStatus.maxCtx ?? DEFAULT_ERGO_CONTEXT_TOKENS,
      ensureErgoLocalServerBaseUrl: sidecarMutex.ensureErgoLocalServerBaseUrl,
      restartErgoLocalServer: sidecarMutex.restartErgoLocalServer,
      getErgoLocalContextLimit: () => DEFAULT_ERGO_LOCAL_CONTEXT_TOKENS,
      ensureQwen4ServerBaseUrl: sidecarMutex.ensureQwen4ServerBaseUrl,
      restartQwen4Server: sidecarMutex.restartQwen4Server,
      getQwen4ContextLimit: () => qwen4Local.getEffectiveContextTokens(),
      getQwen4ModelDisplayName: () => qwen4Local.getModelDisplayName(),
      getQwen4StartupStatus: () => qwen4Local.getStartupStatus(),
      isQwen4MtpActive: () => qwen4Local.isMtpActive(),
      isQwen4VisionReady: () => qwen4Local.isVisionReady(),
      onBeforeQwen4Request: () => qwen4Local.abortActivePrewarm(),
      onQwen4StreamProgress: (progress) => {
        qwen4TelemetryHub.recordStreamProgress(progress)
      },
      onTelemetry: (telemetry) => {
        localModels.recordTelemetry(telemetry)
        qwen4TelemetryHub.recordTurnTelemetry(telemetry)
        windowBus.pushIdeEventToWeb({ kind: "diagnostics", diagnostics: engine.getDiagnostics() })
      }
    },
    fireworks: {
      getApiKey: () => resolveFireworksApiKey(store, safeStorage).apiKey,
      getBaseUrl: () => FIREWORKS_DEFAULT_BASE_URL,
      onTelemetry: () => {
        windowBus.pushIdeEventToWeb({ kind: "diagnostics", diagnostics: engine.getDiagnostics() })
      }
    },
    onEvent: createDesktopEngineEventHandler({
      logger: c.logger,
      windowBus,
      getRuntime: () => rt,
      getEngine: () => engineRef
    })
  })
  engineRef = engine
  qwen4Local.setTurnActivePredicate(() => engine.getDiagnostics().turnActive)
  qwen4Local.setPrewarmCwdResolver(() => rt?.activeCwd ?? c.persistedCwd.cwd)
  qwen4Local.setPrewarmPayloadProvider(async () => {
    const payload = await engine.buildLocalQwen4PrewarmPayload({
      providerID: "psionic",
      cwd: rt?.activeCwd ?? c.persistedCwd.cwd
    })
    return {
      systemPrompt: payload.systemPrompt,
      tools: payload.tools,
      reasoningEffort: payload.reasoningEffort
    }
  })
  qwen4Local.onStartupStatusChange((status) => {
    if (!status) return
    const diag = engine.getDiagnostics()
    if (!diag.turnActive) return
    const selected = c.getCurrentPrefs().selectedModel
    if (selected !== "psionic/qwen4-35b-a3b") return
    windowBus.pushEventToWeb({
      kind: "turn_status",
      phase: status.phase,
      ...(status.detail !== undefined ? { detail: status.detail } : {}),
      ...(diag.activeSessionId ? { sessionId: diag.activeSessionId } : {}),
      ...(diag.activeConversationId ? { conversationId: diag.activeConversationId } : {})
    })
  })
  authManager.onSessionChange((session) => {
    engine.setAccessToken(session?.accessToken ?? null)
  })

  const fwResolved = resolveFireworksApiKey(store, safeStorage)
  rt = {
    logger: c.logger,
    store,
    windows: c.windows,
    windowBus,
    authCoordinator: c.authCoordinator,
    authManager,
    psionic,
    ergoLocal,
    qwen4Local,
    transcribeLocal,
    dictation,
    qwen4TelemetryHub,
    qwen4Popout,
    surgeryPopout,
    localModels,
    desktopHostSwarmSync: c.desktopHostSwarmSync,
    engine,
    localKeyManager: c.localKeyManager,
    localProjectsStore: c.localProjectsStore,
    localTranscriptsStore: c.localTranscriptsStore,
    localMemoryBridge: c.localMemoryBridge,
    mcpStore: c.mcpStore,
    sessionMcpHost: c.sessionMcpHost,
    skillsBridge: c.skillsBridge,
    psionicServerAttachment: c.psionicServerAttachment,
    detachedRunner: c.detachedRunner,
    coworkVmManager: c.coworkVmManager,
    prefs: c.initialPrefs,
    ergoStatus: makeDefaultErgoEndpointStatus(
      resolveEffectiveErgoEndpointUrl(c.initialPrefs),
      store.hasSecret(ERGO_API_KEY_SECRET_NAME) ||
        Option.isSome(loadDesktopMainEnvConfig().ergoApiKey)
    ),
    fireworksStatus: makeDefaultFireworksEndpointStatus(
      Boolean(fwResolved.apiKey),
      fwResolved.source
    ),
    authVerified: false,
    localOnlyMode: c.initialPrefs.localOnlyMode,
    authCheckInFlight: false,
    activeCwd: c.persistedCwd.cwd,
    recentCwds: c.persistedCwd.recentCwds,
    trustedCwds: c.trustedCwds,
    cwdSwitcher: c.cwdSwitcher,
    lastGitSnapshot: null,
    gitRefreshInFlight: null,
    lastGitRefreshAt: 0,
    replyPreviewByConv: new Map<string, string>(),
    pendingApprovalIds: new Set<string>(),
    pendingQuestions: new Map()
  }

  engine.setModel(rt.prefs.selectedModel)
  c.psionicServerAttachment.registerDialogCloser(() => {
    if (!rt) return
    rt.pendingApprovalIds.clear()
    rt.pendingQuestions?.clear()
    setDesktopBadgeCount(0)
  })
  void c.psionicServerAttachment
    .attach({
      directory: c.persistedCwd.cwd,
      version: getDisplayAppVersion(),
      mismatch: "ignore",
      sessionsDir: resolveDefaultPsionicSessionsDir(),
      autostart: true,
      engine,
      onServerEvent: createPsionicDaemonServerEventHandler({
        logger: c.logger,
        windowBus,
        getRuntime: () => rt
      }),
      onSessionLogEntry: (entry) => {
        windowBus.pushIdeEventToWeb({ kind: "psionic_daemon_session_log", entry })
      }
    })
    .then(async () => {
      if (!rt) return
      const sessions = await c.psionicServerAttachment
        .listSessions({ includeCatalog: false })
        .catch(() => [])
      windowBus.pushIdeEventToWeb({ kind: "psionic_daemon_sessions", sessions })
    })
    .catch((err) => {
      recordNonFatalError("desktop/main", err, "attach-psionic-service-daemon")
    })
  void c.sessionMcpHost
    .start()
    .then(() => {
      if (!rt) return
      syncDesktopMcpServersToEngine(rt)
    })
    .catch((err) => {
      recordNonFatalError("desktop/main", err, "session-mcp-start")
    })

  runtime = rt
  return rt
}

function applyWorkingDirectory(rawPath: string): boolean {
  const rt = ensureRuntime()
  const canonical = canonicalExistingDirectory(rawPath)
  if (!canonical || !rt.engine.setCwd(canonical)) {
    rt.windowBus.pushCwdStateToWeb()
    return false
  }
  rt.trustedCwds.add(canonical)
  rt.activeCwd = canonical
  const updated = [canonical, ...rt.recentCwds.filter((p) => p !== canonical)].slice(0, 8)
  rt.recentCwds = savePersistedCwdState(canonical, updated)
  rt.logger.info("workspace", `Switched cwd to ${canonical}`)
  rt.windowBus.pushCwdStateToWeb()
  syncDesktopMcpServersToEngine(rt, canonical)
  void rt.windowBus.refreshGitStatusAndPush().catch((err) => {
    recordNonFatalError("desktop/main", err, "cwd-refresh-git")
  })
  rt.windowBus.focusWebInput()
  return true
}

async function pickWorkingDirectory(): Promise<void> {
  const rt = ensureRuntime()
  const win = rt.windowBus.primaryWindow()
  const opts: Electron.OpenDialogOptions = {
    title: "Choose OpenAgents folder",
    defaultPath: rt.activeCwd,
    properties: ["openDirectory", "createDirectory"]
  }
  const result = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
  if (!result.canceled && result.filePaths[0]) {
    applyWorkingDirectory(result.filePaths[0])
  } else {
    rt.windowBus.focusWebInput()
  }
}

function attachManagedWindow(win: BrowserWindow): void {
  const rt = ensureRuntime()
  rt.windowBus.attachWindowListeners(win, () => rt.authCoordinator.syncWindowAuthState())
}

export async function handleIdeInvoke(
  req: DesktopIdeInvokeRequest
): Promise<Record<string, unknown>> {
  const validated = validateIdeInvokePayload(req)
  if (!validated.ok) {
    return { ok: false, error: validated.error }
  }
  const method = validated.value.method
  return runDesktopIpcEffect(
    ensureManagedRuntime(),
    method,
    Effect.gen(function* () {
      const rt = yield* DesktopMainRuntimeService
      return yield* Effect.tryPromise({
        try: () =>
          handleIdeInvokeWithContext(
            {
              ensureRuntime: () => rt,
              pushIdeEventToWeb: rt.windowBus.pushIdeEventToWeb,
              refreshGitStatusAndPush: rt.windowBus.refreshGitStatusAndPush,
              applyWorkingDirectory,
              pickWorkingDirectory,
              handleExportDiagnostics: () => exportDesktopRuntimeDiagnostics(rt),
              attachWindowListeners: attachManagedWindow
            },
            validated.value
          ),
        catch: (err) =>
          new DesktopIpcError({
            code: "ipc_invoke_failed",
            method,
            message: err instanceof Error ? err.message : String(err)
          })
      })
    })
  )
}

function handleDesktopMessage(raw: unknown, sender?: IpcMessageSenderLike): void {
  const rt = ensureRuntime()
  handleDesktopMessageWithContext(
    {
      ensureRuntime,
      primaryWindow: rt.windowBus.primaryWindow,
      pushEventToWeb: rt.windowBus.pushEventToWeb,
      pushIdeEventToWeb: rt.windowBus.pushIdeEventToWeb,
      pushRpcReplyToWeb: (id, result) => rt.windowBus.pushRpcReplyToWeb(id, result, sender),
      pushSubmitAckToWeb: (id, accepted) => rt.windowBus.pushSubmitAckToWeb(id, accepted, sender),
      pushAuthLocalOnlyToWeb: rt.authCoordinator.pushAuthLocalOnlyToWeb,
      pushAuthStateToWeb: rt.authCoordinator.pushAuthStateToWeb,
      pushCwdStateToWeb: rt.windowBus.pushCwdStateToWeb,
      verifyAuthStateAsync: rt.authCoordinator.verifyAuthStateAsync,
      pickWorkingDirectory,
      performLogout: rt.authCoordinator.performLogout
    },
    raw,
    sender
  )
}

export function handleIncomingDeepLink(url: string): void {
  const rt = ensureRuntime()
  rt.authManager.handleDeepLink(url)
  const win = rt.windowBus.primaryWindow()
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore()
    win.focus()
  }
}

export function bootstrapDesktop(pendingDeepLinks: ReadonlyArray<string>): void {
  const rt = ensureRuntime()
  const managedRt = ensureManagedRuntime()
  const buildIdentity = getBuildIdentity()
  const isDevBuild = isDesktopDevBuild()
  const appVersionLabel = getDisplayAppVersion()
  rt.logger.info("boot", `OpenAgents Desktop ${appVersionLabel} starting`)
  void managedRt
    .runPromise(
      Effect.gen(function* () {
        yield* DesktopMainRuntimeService
        yield* Effect.logInfo(`OpenAgents Desktop ${appVersionLabel} ManagedRuntime initialized`)
      })
    )
    .catch((err) => {
      recordNonFatalError("desktop/main", err, "main-runtime-init")
    })
  void resolveLoginShellEnv().catch((err) => {
    recordNonFatalError("desktop/main", err, "login-shell-env")
  })

  const ipcHandlers = createTrustedIpcHandlers({
    getInitialState: () => ({
      os: currentDesktopOs(),
      cwd: rt.activeCwd,
      recentCwds: rt.recentCwds,
      version: buildIdentity.version,
      channel: buildIdentity.channel,
      commit: buildIdentity.commit,
      isDevBuild,
      appVersionLabel,
      colorTheme: rt.prefs.colorTheme
    }),
    handleIdeInvoke,
    handleMessage: handleDesktopMessage,
    onUntrustedSender: (channel, senderUrl) => {
      rt.logger.warn(
        "security",
        `Rejected IPC ${channel} from untrusted sender: ${senderUrl ?? "(none)"}`
      )
    }
  })

  ipcMain.removeHandler(OA_IPC.GET_INITIAL_STATE)
  ipcMain.handle(OA_IPC.GET_INITIAL_STATE, (event) => ipcHandlers.getInitialState(event))
  ipcMain.removeHandler(OA_IPC.IDE_INVOKE)
  ipcMain.handle(OA_IPC.IDE_INVOKE, (event, payload: unknown) =>
    ipcHandlers.ideInvoke(event, payload)
  )
  if (rt.skillsBridge) {
    const skillsBridge = rt.skillsBridge
    registerDesktopSkillsIpcHandlers(ipcMain, {
      getBridge: () => skillsBridge,
      onUntrustedSender: (channel, senderUrl) => {
        rt.logger.warn(
          "security",
          `Rejected IPC ${channel} from untrusted sender: ${senderUrl ?? "(none)"}`
        )
      }
    })
  }
  ipcMain.on(OA_IPC.MESSAGE, (event, payload: unknown) => ipcHandlers.message(event, payload))

  installApplicationMenu({
    newChat: () => rt.windowBus.sendToFocusedRenderer(OA_IPC.SHORTCUT, "new-chat"),
    newWindow: () => attachManagedWindow(createAppBrowserWindow({ kind: "additional" })),
    chooseModel: () => rt.windowBus.sendToFocusedRenderer(OA_IPC.SHORTCUT, "choose-model"),
    openSettings: () => rt.windowBus.sendToFocusedRenderer(OA_IPC.SHORTCUT, "open-settings"),
    openBtw: () => rt.windowBus.sendToFocusedRenderer(OA_IPC.SHORTCUT, "open-btw"),
    toggleSidebar: () => rt.windowBus.sendToFocusedRenderer(OA_IPC.SHORTCUT, "toggle-sidebar"),
    toggleQwen4InferenceHud: () => {
      if (rt.qwen4TelemetryHub?.isQwen4Active()) {
        rt.windowBus.pushIdeEventToWeb({ kind: "qwen4_inference_toggle" })
      }
    },
    togglePanel: () => rt.windowBus.sendToFocusedRenderer(OA_IPC.SHORTCUT, "toggle-panel"),
    openPanelTab: (tab) => rt.windowBus.sendToFocusedRenderer(OA_IPC.SHORTCUT, `panel-${tab}`),
    openCommandPalette: () => rt.windowBus.sendToFocusedRenderer(OA_IPC.SHORTCUT, "command-palette"),
    pickFolder: () => {
      if (rt.authVerified || shouldBypassCloudAuthForSubmit(rt.prefs.selectedModel)) {
        void pickWorkingDirectory()
      }
    },
    revealFolder: () => revealInFileManager(rt.activeCwd),
    exportDiagnostics: () => void exportDesktopRuntimeDiagnostics(rt),
    checkForUpdates: () => checkForUpdatesNow(),
    logout: () => void rt.authCoordinator.performLogout()
  })

  rt.authManager.setGitHubCallbackHandler(() => {
    rt.windowBus.pushEventToWeb({ kind: "creditsRefresh" })
  })

  if (!resumeAuthListenerAttached && powerMonitor && typeof powerMonitor.on === "function") {
    resumeAuthListenerAttached = true
    try {
      powerMonitor.on("resume", () => {
        void rt.authCoordinator.verifyAuthStateOnRecovery("resume").catch((err) => {
          recordNonFatalError("desktop/main", err, "power-monitor-resume-auth")
        })
      })
    } catch (err) {
      recordNonFatalError("desktop/main", err, "power-monitor-hook")
    }
  }

  setAppWindowCreatedListener(attachManagedWindow)
  const win = getEarlyWindow() ?? createEarlyWindow()
  attachManagedWindow(win)
  for (const link of pendingDeepLinks) handleIncomingDeepLink(link)

  if (!win.webContents.isLoadingMainFrame()) {
    rt.windowBus.pushCwdStateToWeb()
    void rt.authCoordinator.verifyAuthStateAsync()
    rt.windowBus.focusWebInput()
  }

  if (!isSmokeExitEnabled()) {
    setTimeout(() => {
      void rt.localModels.ensureProbed().catch((err) => {
        recordNonFatalError("desktop/main", err, "startup-local-model-probe")
      })
      void rt.detachedRunner.ensureConnected().catch((err) => {
        recordNonFatalError("desktop/main", err, "startup-detached-runner-connect")
      })
    }, 0)
  }

  let sleepBlockerId: number | null = null
  const syncAgentSleepBlocker = async () => {
    try {
      if (isSmokeExitEnabled()) return
      if (!powerSaveBlocker || typeof powerSaveBlocker.start !== "function") return
      const runnerHealth = await rt.detachedRunner.getHealth().catch((err) => {
        recordNonFatalError("desktop/main", err, "sleep-blocker-runner-health")
        return null
      })
      const hasActiveWork =
        rt.engine.isTurnActive() ||
        (runnerHealth !== null && runnerHealth.activeSessions > 0)
      if (hasActiveWork && sleepBlockerId === null) {
        sleepBlockerId = powerSaveBlocker.start("prevent-app-suspension")
      } else if (!hasActiveWork && sleepBlockerId !== null) {
        if (powerSaveBlocker.isStarted(sleepBlockerId)) {
          powerSaveBlocker.stop(sleepBlockerId)
        }
        sleepBlockerId = null
      }
    } catch (err) {
      recordNonFatalError("desktop/main", err, "power-save-blocker-sync")
    }
  }
  const sleepBlockerTimer = setInterval(() => {
    void syncAgentSleepBlocker()
  }, 5_000)
  sleepBlockerTimer.unref?.()
  const releaseSleepBlocker = () => {
    clearInterval(sleepBlockerTimer)
    if (sleepBlockerId !== null && powerSaveBlocker && typeof powerSaveBlocker.stop === "function") {
      try {
        if (powerSaveBlocker.isStarted(sleepBlockerId)) powerSaveBlocker.stop(sleepBlockerId)
      } catch (err) {
        recordNonFatalError("desktop/main", err, "power-save-blocker-stop")
      }
      sleepBlockerId = null
    }
  }
  releaseSleepBlockerHook = releaseSleepBlocker

  app.on("activate", () => {
    const existing = rt.windowBus.primaryWindow()
    if (existing) {
      existing.show()
      existing.focus()
      rt.windowBus.focusWebInput()
    } else {
      attachManagedWindow(createEarlyWindow())
    }
  })

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit()
  })

  let quitCleanupDone = false
  let quitCleanupInFlight = false
  app.on("before-quit", (event) => {
    if (quitCleanupDone) return
    event.preventDefault()
    if (quitCleanupInFlight) return
    quitCleanupInFlight = true
    const currentManaged = managedRuntime
    managedRuntime = null
    const cleanupPromise = currentManaged
      ? currentManaged.dispose()
      : disposeDesktopRuntimeResources(rt)
    void cleanupPromise.finally(() => {
      quitCleanupDone = true
      app.quit()
    })
  })

  initAutoUpdater((snapshot) => {
    rt.windowBus.pushEventToWeb(snapshot as unknown as Record<string, unknown>)
  })

  if (isSmokeExitEnabled()) {
    void runPackagedSmokeCheck(ensureRuntime(), win)
  }
}
