// Firm reason: 6 (Electron main desktop controller wiring WorkOS Auth, OpenCode v2 Effect SDK, Psionic local inference, SQLite store, multi-window, and full IDE panels).
import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell } from "electron"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  DEFAULT_ERGO_CONTEXT_TOKENS,
  DEFAULT_ERGO_LOCAL_CONTEXT_TOKENS,
  DEFAULT_SUBQ_BASE_URL,
  FIREWORKS_DEFAULT_BASE_URL,
  OPENAGENTS_NEON_MODELS,
  OpenAgentsEngine,
  resolveSubqBaseUrl
} from "@openagentsinc/agent"
import type { LocalPsionicEndpointInfo } from "@openagentsinc/shared/hybrid-offload.ts"
import {
  OA_IPC,
  type DesktopIdeInvokeRequest,
  type DesktopInitialState
} from "../shared/ipc.ts"
import { BareAuthManager, type BareAuthSession } from "./auth.ts"
import type { DesktopRuntime } from "./desktopRuntime.ts"
import { getGitReviewSnapshot, type GitReviewSnapshot } from "./ide/git.ts"
import { DesktopTerminalManager } from "./ide/terminal.ts"
import { handleDesktopMessageWithContext } from "./ipc/desktopMessageRouter.ts"
import { handleIdeInvokeWithContext } from "./ipc/ideInvokeHandlers.ts"
import { getDesktopLogger } from "./logging.ts"
import { installApplicationMenu } from "./menu.ts"
import {
  exportDiagnosticsBundle,
  revealInFileManager,
  showBackgroundNotification
} from "./native.ts"
import {
  ERGO_API_KEY_SECRET_NAME,
  ERGO_LOCAL_MODEL_OPTION_ID,
  ERGO_MODEL_OPTION_ID,
  FIREWORKS_API_KEY_SECRET_NAME,
  FIREWORKS_MODEL_OPTION_ID,
  LOCAL_MODEL_OPTION_ID,
  SUBQ_API_KEY_SECRET_NAME,
  SUBQ_MODEL_OPTION_ID,
  buildDesktopModelsList,
  isErgoLocalModelSelection,
  isErgoModelSelection,
  isFireworksModelSelection,
  isLocalModelSelection,
  isSubqModelSelection,
  isTextOnlyModelSelection,
  makeDefaultErgoEndpointStatus,
  makeDefaultFireworksEndpointStatus,
  makeDefaultSubqEndpointStatus,
  probeErgoEndpoint,
  probeFireworksEndpoint,
  probeSubqEndpoint,
  resolveEffectiveErgoEndpointUrl,
  resolveFireworksApiKey,
  shouldBypassCloudAuthForSubmit,
  shouldEnterOfflineLocalOnlyMode
} from "./providers/byokDesktopHelpers.ts"
import { ErgoLocalSupervisor } from "./psionic/ergo-local.ts"
import { PsionicLocalModelManager } from "./psionic/index.ts"
import { createCoworkVmOpenCodePlugin } from "./vm/coworkOpenCodePlugin.ts"
import { CoworkVmManager } from "./vm/coworkVmManager.ts"
import { ClaudeDelegateManager } from "./delegates/claudeDelegateManager.ts"
import {
  createClaudeDelegatePlugin,
  formatClaudeDelegateHandoffNote,
  syncClaudeDelegateDynamicNamespace
} from "./delegates/claudeDelegatePlugin.ts"
import {
  CLAUDE_DELEGATE_API_KEY_SECRET_NAME,
  DEFAULT_CLAUDE_DELEGATE_CONFIG
} from "./delegates/claudeDelegateTypes.ts"
import {
  createLocalModelController,
  type LocalModelController,
  type LocalModelControllerDeps
} from "./psionic/localModelController.ts"
import { resolveLoginShellEnv } from "./shell-env.ts"
import {
  canonicalExistingDirectory,
  loadPersistedCwdState,
  savePersistedCwdState
} from "./state.ts"
import {
  createDesktopSecretStorage,
  getSharedDesktopStore,
  type DesktopPrefs
} from "./storage.ts"
import {
  evaluatePackagedPsionicSmoke,
  runPackagedSmokeCheck,
  type PsionicSmokeEvaluationInput,
  type PsionicSmokeEvaluationResult
} from "./smoke/desktopSmokeRunner.ts"
import {
  checkForUpdatesNow,
  getBuildIdentity,
  getDisplayAppVersion,
  getUpdateSnapshot,
  initAutoUpdater,
  isDesktopDevBuild
} from "./updater.ts"
import { requestWindowAttention, setDesktopBadgeCount } from "./windows/attention.ts"
import { currentDesktopOs } from "./windows/defaults.ts"
import {
  createAdditionalWindow,
  createEarlyWindow,
  getEarlyWindow
} from "./windows/early.ts"
import { DesktopWindowRegistry } from "./windows/registry.ts"
import {
  buildWorkingDirectoryConfirmDialogOptions,
  createTrustedIpcHandlers,
  createWorkingDirectorySwitcher,
  resolveDevRepoRoot,
  type TrustedIpcHandlerDeps,
  type WorkingDirectorySwitchDeps,
  type WorkingDirectorySwitchResult,
  type WorkingDirectorySwitcher
} from "./workspace/workingDirSwitcher.ts"

export {
  ERGO_LOCAL_MODEL_OPTION_ID,
  ERGO_MODEL_OPTION_ID,
  FIREWORKS_API_KEY_SECRET_NAME,
  FIREWORKS_MODEL_OPTION_ID,
  LOCAL_MODEL_OPTION_ID,
  SUBQ_API_KEY_SECRET_NAME,
  SUBQ_MODEL_OPTION_ID,
  buildDesktopModelsList,
  buildWorkingDirectoryConfirmDialogOptions,
  createLocalModelController,
  createTrustedIpcHandlers,
  createWorkingDirectorySwitcher,
  evaluatePackagedPsionicSmoke,
  isErgoLocalModelSelection,
  isErgoModelSelection,
  isFireworksModelSelection,
  isLocalModelSelection,
  isSubqModelSelection,
  isTextOnlyModelSelection,
  makeDefaultErgoEndpointStatus,
  makeDefaultFireworksEndpointStatus,
  makeDefaultSubqEndpointStatus,
  probeErgoEndpoint,
  probeFireworksEndpoint,
  probeSubqEndpoint,
  resolveEffectiveErgoEndpointUrl,
  resolveFireworksApiKey,
  shouldBypassCloudAuthForSubmit,
  shouldEnterOfflineLocalOnlyMode,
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

/**
 * Returns the live loopback Psionic server endpoint (`http://127.0.0.1:<port>`) when
 * Electron's `PsionicProcessSupervisor` is ready, for `HybridOffloadRouter` System-One offloading.
 */
export function getLocalPsionicEndpoint(): LocalPsionicEndpointInfo | null {
  return runtime ? runtime.localModels.getLocalPsionicEndpoint() : null
}

function ensureRuntime(): DesktopRuntime {
  if (runtime) return runtime

  const logger = getDesktopLogger()
  const store = getSharedDesktopStore()
  const windows = new DesktopWindowRegistry()
  const initialPrefs = store.getPrefs()
  const authManager = new BareAuthManager()
  const persistedCwd = loadPersistedCwdState()
  const repoRoot = resolveDevRepoRoot()

  const primaryWindow = (): BrowserWindow | null => windows.getPrimary() ?? getEarlyWindow()

  const sendToAllRenderers = (channel: string, payload?: unknown): void => {
    const all = windows.all()
    if (all.length > 0) {
      windows.broadcast(channel, payload)
      return
    }
    const fallback = getEarlyWindow()
    if (fallback && !fallback.isDestroyed()) {
      fallback.webContents.send(channel, payload)
    }
  }

  const pushEventToWeb = (event: Record<string, unknown>): void => {
    sendToAllRenderers(OA_IPC.EVENT, event)
  }

  const pushIdeEventToWeb = (event: Record<string, unknown>): void => {
    sendToAllRenderers(OA_IPC.IDE_EVENT, event)
  }

  const hfSecretStorage = createDesktopSecretStorage(store, "psionic.hf_token", safeStorage)

  let rt: DesktopRuntime | null = null
  let engineRef: OpenAgentsEngine | null = null

  const getCurrentPrefs = (): DesktopPrefs => (rt ? rt.prefs : initialPrefs)

  const psionic = new PsionicLocalModelManager({
    ...(initialPrefs.localModelVariantId ? { defaultVariantId: initialPrefs.localModelVariantId } : {}),
    store: {
      secretStorage: hfSecretStorage
    },
    hardware: {
      resourcesPath: process.resourcesPath,
      isPackaged: app.isPackaged,
      repoRoot
    },
    supervisor: {
      resourcesPath: process.resourcesPath,
      isPackaged: app.isPackaged,
      repoRoot
    },
    getContextOverride: () => getCurrentPrefs().localModelContextTokens,
    getDsparkEnabled: () => getCurrentPrefs().localModelDsparkEnabled
  })

  const localModels = createLocalModelController({
    psionic,
    getPrefs: () => getCurrentPrefs(),
    savePrefs: (patch) => {
      const next = store.savePrefs(patch)
      if (rt) rt.prefs = next
      return next
    },
    isTurnActive: () => engineRef?.isTurnActive() ?? false,
    broadcastLocalModel: (snapshot) => {
      pushIdeEventToWeb({ kind: "local_model", snapshot })
    },
    broadcastPrefs: (nextPrefs) => {
      pushIdeEventToWeb({ kind: "prefs", prefs: nextPrefs })
    },
    pickGgufFile: async () => {
      const win = primaryWindow()
      const opts: Electron.OpenDialogOptions = {
        title: "Import Inkling 2 Mini GGUF Checkpoint",
        filters: [{ name: "GGUF Models", extensions: ["gguf"] }],
        properties: ["openFile"]
      }
      const res = win
        ? await dialog.showOpenDialog(win, opts)
        : await dialog.showOpenDialog(opts)
      if (res.canceled || !res.filePaths[0]) return null
      return res.filePaths[0]
    },
    revealDir: (dirPath) => revealInFileManager(dirPath),
    openLog: async (logPath) => {
      if (!fs.existsSync(logPath)) return false
      const errMsg = await shell.openPath(logPath)
      return errMsg.length === 0
    },
    logInfo: (msg) => logger.info("psionic", msg),
    logWarn: (msg) => logger.warn("psionic", msg)
  })

  const ergoLocal = new ErgoLocalSupervisor({
    resourcesPath: process.resourcesPath,
    isPackaged: app.isPackaged,
    repoRoot,
    logInfo: (msg) => logger.info("psionic", msg),
    logWarn: (msg) => logger.warn("psionic", msg)
  })

  const terminalManager = new DesktopTerminalManager(
    persistedCwd.cwd,
    {
      onData: (chunk, tabId) => {
        pushIdeEventToWeb({ kind: "term_data", tabId, chunk })
      },
      onStatus: (status) => {
        pushIdeEventToWeb({ kind: "term_status", status })
      }
    },
    {
      getSessionId: () => rt?.engine.getDiagnostics().activeSessionId ?? null
    }
  )

  const refreshGitStatusAndPush = (opts?: { readonly minIntervalMs?: number }): Promise<GitReviewSnapshot> => {
    const curRt = rt!
    if (curRt.gitRefreshInFlight) return curRt.gitRefreshInFlight
    const minIntervalMs = opts?.minIntervalMs ?? 0
    if (
      minIntervalMs > 0 &&
      curRt.lastGitSnapshot &&
      Date.now() - curRt.lastGitRefreshAt < minIntervalMs
    ) {
      return Promise.resolve(curRt.lastGitSnapshot)
    }
    const cwd = curRt.activeCwd
    const pending = getGitReviewSnapshot(cwd)
      .then((snapshot) => {
        curRt.lastGitSnapshot = snapshot
        curRt.lastGitRefreshAt = Date.now()
        pushIdeEventToWeb({ kind: "git", snapshot })
        return snapshot
      })
      .finally(() => {
        if (curRt.gitRefreshInFlight === pending) {
          curRt.gitRefreshInFlight = null
        }
      })
    curRt.gitRefreshInFlight = pending
    return pending
  }

  const coworkVmManager = new CoworkVmManager()

  const claudeDelegate = new ClaudeDelegateManager({
    appVersion: getDisplayAppVersion(),
    getConfig: () => {
      const p = getCurrentPrefs() as unknown as Record<string, unknown>
      return {
        ...DEFAULT_CLAUDE_DELEGATE_CONFIG,
        enabled: p["claudeDelegateEnabled"] === true,
        binaryPath: typeof p["claudeDelegateBinaryPath"] === "string" ? p["claudeDelegateBinaryPath"] : "",
        authMode: p["claudeDelegateAuthMode"] === "api_key" ? "api_key" : "local_cli",
        model: typeof p["claudeDelegateModel"] === "string" ? p["claudeDelegateModel"] : "",
        permissionMode:
          p["claudeDelegatePermissionMode"] === "acceptEdits" ||
          p["claudeDelegatePermissionMode"] === "plan"
            ? p["claudeDelegatePermissionMode"]
            : "default",
        maxBudgetUsd:
          typeof p["claudeDelegateMaxBudgetUsd"] === "number" &&
          Number.isFinite(p["claudeDelegateMaxBudgetUsd"]) &&
          p["claudeDelegateMaxBudgetUsd"] > 0
            ? p["claudeDelegateMaxBudgetUsd"]
            : DEFAULT_CLAUDE_DELEGATE_CONFIG.maxBudgetUsd,
        worktreeByDefault: p["claudeDelegateWorktreeByDefault"] === true
      }
    },
    getApiKey: () =>
      store.getSecret(CLAUDE_DELEGATE_API_KEY_SECRET_NAME, safeStorage) ?? null,
    getDefaultCwd: () => rt?.activeCwd ?? persistedCwd.cwd,
    getActiveConversationId: () => engineRef?.getActiveConversationId() ?? "",
    getActiveSessionId: () => engineRef?.getActiveSessionId() ?? null,
    nextTicket: () => engineRef?.nextExternalTicket() ?? Date.now(),
    emitEvent: (ev) => {
      engineRef?.emitExternalSubagentEvent(ev)
    },
    onRunCompleted: (outcome, req) => {
      if (req.direct === true && engineRef) {
        const convId = req.conversationId?.trim() || engineRef.getActiveConversationId()
        engineRef.queueConversationContextNote(convId, formatClaudeDelegateHandoffNote(outcome, req))
        void refreshGitStatusAndPush().catch(() => undefined)
      }
    },
    log: (level, message) => {
      if (level === "error") logger.error("claude-delegate", message)
      else if (level === "warn") logger.warn("claude-delegate", message)
      else logger.info("claude-delegate", message)
    }
  })

  const engine = new OpenAgentsEngine({
    cwd: persistedCwd.cwd,
    apiOrigin: authManager.apiOrigin,
    requireAuth: true,
    initialAuthHeader: null,
    refreshAuthHeader: ({ force }) => authManager.getFreshAuthHeader({ force }),
    extraPlugins: [
      createCoworkVmOpenCodePlugin({
        resolveSessionVm: (sessionId) => coworkVmManager.getSessionVm(sessionId)
      }),
      createClaudeDelegatePlugin({
        manager: claudeDelegate,
        resolveCwd: () => rt?.activeCwd ?? persistedCwd.cwd,
        managedByDynamicNamespace: true
      })
    ],
    externalSubagentAdapters: [claudeDelegate],
    psionic: {
      ensureServerBaseUrl: async () => {
        await ergoLocal.dispose().catch(() => undefined)
        return await localModels.ensureServerBaseUrl()
      },
      restartServer: async () => {
        await ergoLocal.dispose().catch(() => undefined)
        return await localModels.restartServerBaseUrl()
      },
      getContextLimit: () => localModels.getEffectiveContextTokens(),
      getReasoningEffort: () => getCurrentPrefs().localModelReasoningEffort,
      getModelDisplayName: () => localModels.getModelDisplayName(),
      isDsparkActive: () => localModels.isDsparkActive(),
      resolveErgoServerBaseUrl: () => resolveEffectiveErgoEndpointUrl(getCurrentPrefs()),
      getErgoApiKey: () =>
        store.getSecret(ERGO_API_KEY_SECRET_NAME, safeStorage) ??
        process.env["OA_PSIONIC_ERGO_API_KEY"] ??
        null,
      getErgoContextLimit: () => rt?.ergoStatus.maxCtx ?? DEFAULT_ERGO_CONTEXT_TOKENS,
      ensureErgoLocalServerBaseUrl: async () => {
        await psionic.stopServer().catch(() => undefined)
        return await ergoLocal.ensureServerBaseUrl()
      },
      restartErgoLocalServer: async () => {
        await psionic.stopServer().catch(() => undefined)
        return await ergoLocal.restartServerBaseUrl()
      },
      getErgoLocalContextLimit: () => DEFAULT_ERGO_LOCAL_CONTEXT_TOKENS,
      onTelemetry: (telemetry) => {
        localModels.recordTelemetry(telemetry)
        pushIdeEventToWeb({ kind: "diagnostics", diagnostics: engine.getDiagnostics() })
      }
    },
    subq: {
      getApiKey: () =>
        store.getSecret(SUBQ_API_KEY_SECRET_NAME, safeStorage) ??
        process.env["SUBQ_API_KEY"]?.trim() ??
        null,
      getBaseUrl: () => process.env["SUBQ_BASE_URL"]?.trim() || DEFAULT_SUBQ_BASE_URL,
      onTelemetry: () => {
        pushIdeEventToWeb({ kind: "diagnostics", diagnostics: engine.getDiagnostics() })
      }
    },
    fireworks: {
      getApiKey: () => resolveFireworksApiKey(store, safeStorage).apiKey,
      getBaseUrl: () => FIREWORKS_DEFAULT_BASE_URL,
      onTelemetry: () => {
        pushIdeEventToWeb({ kind: "diagnostics", diagnostics: engine.getDiagnostics() })
      }
    },
    onEvent: (event) => {
      if (event.kind === "ready") {
        logger.info("engine", "OpenCode v2 Effect SDK engine ready")
        return
      }
      const curRt = rt!
      if (event.kind === "turn_started") {
        curRt.replyPreviewByConv.delete(event.conversationId || "__default__")
        curRt.terminalManager.syncAllMirrors(event.sessionId)
        pushEventToWeb(event as unknown as Record<string, unknown>)
        return
      }
      if (event.kind === "session_wakeups_sync") {
        if (event.notify === true && event.wakeups.length > 0) {
          const latest = event.wakeups[event.wakeups.length - 1]
          const preview = (latest?.text || latest?.errorText || "Subagent update ready.").slice(0, 240)
          showBackgroundNotification(
            primaryWindow(),
            curRt.prefs.notificationsEnabled,
            "OpenAgents finished",
            preview
          )
        }
        pushEventToWeb(event as unknown as Record<string, unknown>)
        return
      }
      if (event.kind === "reply") {
        const previewKey = event.conversationId || "__default__"
        curRt.replyPreviewByConv.set(
          previewKey,
          ((curRt.replyPreviewByConv.get(previewKey) ?? "") + event.text).slice(0, 240)
        )
      }
      if (event.kind === "permission_asked") {
        curRt.pendingApprovalIds.add(event.id)
        setDesktopBadgeCount(curRt.pendingApprovalIds.size)
        requestWindowAttention(primaryWindow())
        pushIdeEventToWeb({ kind: "permission_asked", request: event })
        showBackgroundNotification(
          primaryWindow(),
          curRt.prefs.notificationsEnabled,
          "OpenAgents needs approval",
          event.message || `${event.action}: ${event.resources.join(", ")}`
        )
        logger.info("permission", `Asked ${event.action} (${event.id})`)
        return
      }
      if (event.kind === "permission_replied") {
        curRt.pendingApprovalIds.delete(event.id)
        setDesktopBadgeCount(curRt.pendingApprovalIds.size)
        pushIdeEventToWeb({ kind: "permission_replied", id: event.id, reply: event.reply })
        logger.info("permission", `Replied ${event.reply} (${event.id})`)
        return
      }
      if (event.kind === "usage") {
        pushIdeEventToWeb({ kind: "usage", usage: event })
        return
      }
      if (event.kind === "fire_loop_halted") {
        logger.warn("engine", `FireLoop halted (${event.triggerKind}): ${event.reason}`)
      }
      if (event.kind === "ended") {
        const previewKey = event.conversationId || "__default__"
        const finishedPreview = curRt.replyPreviewByConv.get(previewKey) ?? ""
        curRt.replyPreviewByConv.delete(previewKey)
        if (!engine.isTurnActive()) {
          curRt.pendingApprovalIds.clear()
          setDesktopBadgeCount(0)
        }
        if (event.ending === "finished") {
          showBackgroundNotification(
            primaryWindow(),
            curRt.prefs.notificationsEnabled,
            "OpenAgents finished",
            finishedPreview.trim() || "Turn completed."
          )
        }
        logger.info("engine", `Turn ended (${event.ending})`)
        void refreshGitStatusAndPush().catch(() => undefined)
        pushIdeEventToWeb({ kind: "diagnostics", diagnostics: engine.getDiagnostics() })
      }
      pushEventToWeb(event as unknown as Record<string, unknown>)
    }
  })
  engineRef = engine
  authManager.onSessionChange((session) => {
    engine.setAccessToken(session?.accessToken ?? null)
  })

  const trustedCwds = new Set<string>()
  const initCanonical = canonicalExistingDirectory(persistedCwd.cwd)
  if (initCanonical) trustedCwds.add(initCanonical)
  for (const recent of persistedCwd.recentCwds) {
    const canonicalRecent = canonicalExistingDirectory(recent)
    if (canonicalRecent) trustedCwds.add(canonicalRecent)
  }

  const cwdSwitcher = createWorkingDirectorySwitcher({
    getActiveCwd: () => ensureRuntime().activeCwd,
    getRecentCwds: () => ensureRuntime().recentCwds,
    trustedCwds,
    confirmNewDirectory: async (canonicalPath) => confirmWorkingDirectorySwitchDialog(canonicalPath),
    applyDirectory: (canonicalPath) => applyWorkingDirectory(canonicalPath),
    onRejected: (pathOrRaw, reason) => {
      if (reason === "canceled") {
        logger.warn("security", `User declined workspace re-root to ${pathOrRaw}`)
      } else if (reason === "busy") {
        logger.warn("security", `Ignored concurrent workspace re-root request to ${pathOrRaw}`)
      }
      pushCwdStateToWeb()
    }
  })

  rt = {
    logger,
    store,
    windows,
    authManager,
    terminalManager,
    psionic,
    ergoLocal,
    localModels,
    engine,
    claudeDelegate,
    coworkVmManager,
    prefs: initialPrefs,
    ergoStatus: makeDefaultErgoEndpointStatus(
      resolveEffectiveErgoEndpointUrl(initialPrefs),
      store.hasSecret(ERGO_API_KEY_SECRET_NAME) ||
        Boolean(process.env["OA_PSIONIC_ERGO_API_KEY"]?.trim())
    ),
    subqStatus: makeDefaultSubqEndpointStatus(
      store.hasSecret(SUBQ_API_KEY_SECRET_NAME) ||
        Boolean(process.env["SUBQ_API_KEY"]?.trim()),
      process.env["SUBQ_BASE_URL"]?.trim() || DEFAULT_SUBQ_BASE_URL
    ),
    fireworksStatus: (() => {
      const resolved = resolveFireworksApiKey(store, safeStorage)
      return makeDefaultFireworksEndpointStatus(Boolean(resolved.apiKey), resolved.source)
    })(),
    claudeDelegateStatus: null,
    authVerified: false,
    localOnlyMode: initialPrefs.localOnlyMode,
    authCheckInFlight: false,
    activeCwd: persistedCwd.cwd,
    recentCwds: persistedCwd.recentCwds,
    trustedCwds,
    cwdSwitcher,
    lastGitSnapshot: null,
    gitRefreshInFlight: null,
    lastGitRefreshAt: 0,
    replyPreviewByConv: new Map<string, string>(),
    pendingApprovalIds: new Set<string>()
  }

  engine.setModel(rt.prefs.selectedModel)
  void syncClaudeDelegateDynamicNamespace(engine, claudeDelegate).catch(() => undefined)
  runtime = rt
  return rt
}

function primaryWindow(): BrowserWindow | null {
  const rt = ensureRuntime()
  return rt.windows.getPrimary() ?? getEarlyWindow()
}

function sendToAllRenderers(channel: string, payload?: unknown): void {
  const rt = ensureRuntime()
  const all = rt.windows.all()
  if (all.length > 0) {
    rt.windows.broadcast(channel, payload)
    return
  }
  const fallback = getEarlyWindow()
  if (fallback && !fallback.isDestroyed()) {
    fallback.webContents.send(channel, payload)
  }
}

function sendToFocusedRenderer(channel: string, payload?: unknown): void {
  const win = primaryWindow()
  if (!win || win.isDestroyed()) return
  win.webContents.send(channel, payload)
}

function pushEventToWeb(event: Record<string, unknown>): void {
  sendToAllRenderers(OA_IPC.EVENT, event)
}

function pushIdeEventToWeb(event: Record<string, unknown>): void {
  sendToAllRenderers(OA_IPC.IDE_EVENT, event)
}

function pushRpcReplyToWeb(id: string, result: Record<string, unknown>): void {
  if (!id) return
  sendToAllRenderers(OA_IPC.RPC, { id, result })
}

function pushSubmitAckToWeb(id: string, accepted: boolean): void {
  if (!id) return
  sendToAllRenderers(OA_IPC.ACK, { id, accepted })
}

function focusWebInput(): void {
  sendToFocusedRenderer(OA_IPC.FOCUS)
  if (
    runtime &&
    runtime.authVerified &&
    !runtime.localOnlyMode &&
    process.env["OA_SMOKE_EXIT"] !== "1"
  ) {
    void runtime.engine.prewarmInferenceConnection().catch(() => undefined)
  }
}

function pushAuthLocalOnlyToWeb(): void {
  pushEventToWeb({
    kind: "auth",
    state: "local_only",
    accountId: "",
    email: "",
    label: "Local Mode"
  })
}

function pushAuthStateToWeb(session: BareAuthSession | null): void {
  if (session) {
    pushEventToWeb({
      kind: "auth",
      state: "signed_in",
      accountId: session.accountId,
      email: session.email,
      label: session.label
    })
  } else {
    pushEventToWeb({
      kind: "auth",
      state: "signed_out",
      accountId: "",
      email: "",
      label: ""
    })
  }
}

function pushCwdStateToWeb(): void {
  const rt = ensureRuntime()
  pushEventToWeb({
    kind: "cwd",
    cwd: rt.activeCwd,
    recentCwds: rt.recentCwds
  })
  pushIdeEventToWeb({
    kind: "cwd",
    cwd: rt.activeCwd,
    recentCwds: rt.recentCwds
  })
}

async function refreshGitStatusAndPush(opts?: {
  readonly minIntervalMs?: number
}): Promise<GitReviewSnapshot> {
  const rt = ensureRuntime()
  if (rt.gitRefreshInFlight) return rt.gitRefreshInFlight
  const minIntervalMs = opts?.minIntervalMs ?? 0
  if (minIntervalMs > 0 && rt.lastGitSnapshot && Date.now() - rt.lastGitRefreshAt < minIntervalMs) {
    return rt.lastGitSnapshot
  }
  const cwd = rt.activeCwd
  const pending = getGitReviewSnapshot(cwd)
    .then((snapshot) => {
      rt.lastGitSnapshot = snapshot
      rt.lastGitRefreshAt = Date.now()
      pushIdeEventToWeb({ kind: "git", snapshot })
      return snapshot
    })
    .finally(() => {
      if (rt.gitRefreshInFlight === pending) {
        rt.gitRefreshInFlight = null
      }
    })
  rt.gitRefreshInFlight = pending
  return pending
}

async function verifyAuthStateAsync(): Promise<void> {
  const rt = ensureRuntime()
  if (rt.authCheckInFlight) return
  rt.authCheckInFlight = true
  try {
    const { session: verified, offline } = await rt.authManager.verifyOrRefreshSessionWithStatus()
    if (verified) {
      rt.authVerified = true
      rt.localOnlyMode = false
      if (rt.prefs.localOnlyMode) {
        rt.prefs = rt.store.savePrefs({ localOnlyMode: false })
        pushIdeEventToWeb({ kind: "prefs", prefs: rt.prefs })
      }
      rt.engine.setAccessToken(verified.accessToken)
      pushAuthStateToWeb(verified)
      rt.logger.info("auth", `Session verified (${verified.email || verified.accountId})`)
      void rt.engine
        .start()
        .then(() => rt.engine.hydrateJobsForConversation())
        .catch((err: unknown) => {
          rt.logger.warn(
            "engine",
            `Warm start failed: ${err instanceof Error ? err.message : String(err)}`
          )
        })
    } else if (rt.localOnlyMode) {
      rt.authVerified = false
      rt.engine.setAccessToken(null)
      if (!shouldBypassCloudAuthForSubmit(rt.prefs.selectedModel)) {
        const prevPrefs = rt.prefs
        const defaultLocalModel =
          !rt.localModels.hasAnyInstalledVariant() && rt.ergoLocal.resolvePaths().installed
            ? ERGO_LOCAL_MODEL_OPTION_ID
            : LOCAL_MODEL_OPTION_ID
        rt.prefs = rt.store.savePrefs({ selectedModel: defaultLocalModel })
        rt.engine.setModel(rt.prefs.selectedModel)
        rt.localModels.handlePrefsChanged(prevPrefs, rt.prefs)
        pushIdeEventToWeb({ kind: "prefs", prefs: rt.prefs })
      }
      pushAuthLocalOnlyToWeb()
      void rt.engine
        .start()
        .then(() => rt.engine.hydrateJobsForConversation())
        .catch((err: unknown) => {
          rt.logger.warn(
            "engine",
            `Local-only warm start failed: ${err instanceof Error ? err.message : String(err)}`
          )
        })
      void rt.localModels.probeAndPrewarmIfConfigured().catch(() => undefined)
    } else if (offline) {
      await rt.localModels.ensureProbed().catch(() => null)
      const ergoLocalInstalled = rt.ergoLocal.resolvePaths().installed
      const useLocalOffline = shouldEnterOfflineLocalOnlyMode({
        offline: true,
        selectedModel: rt.prefs.selectedModel,
        hasInstalledLocalWeights: rt.localModels.hasAnyInstalledVariant() || ergoLocalInstalled
      })
      rt.authVerified = false
      rt.engine.setAccessToken(null)
      if (useLocalOffline) {
        rt.localOnlyMode = true
        if (!shouldBypassCloudAuthForSubmit(rt.prefs.selectedModel)) {
          const prevPrefs = rt.prefs
          const defaultLocalModel =
            !rt.localModels.hasAnyInstalledVariant() && ergoLocalInstalled
              ? ERGO_LOCAL_MODEL_OPTION_ID
              : LOCAL_MODEL_OPTION_ID
          rt.prefs = rt.store.savePrefs({ selectedModel: defaultLocalModel })
          rt.engine.setModel(rt.prefs.selectedModel)
          rt.localModels.handlePrefsChanged(prevPrefs, rt.prefs)
          pushIdeEventToWeb({ kind: "prefs", prefs: rt.prefs })
        }
        pushAuthLocalOnlyToWeb()
        rt.logger.info(
          "auth",
          "Offline (WorkOS unreachable) — keeping local Inkling 2 Mini usable in local_only mode"
        )
        void rt.engine.start().catch((err: unknown) => {
          rt.logger.warn(
            "engine",
            `Offline local warm start failed: ${err instanceof Error ? err.message : String(err)}`
          )
        })
        rt.localModels.prewarmIfConfigured()
      } else {
        pushAuthStateToWeb(null)
      }
    } else {
      rt.authVerified = false
      rt.engine.setAccessToken(null)
      pushAuthStateToWeb(null)
    }
    focusWebInput()
  } finally {
    rt.authCheckInFlight = false
  }
}


async function confirmWorkingDirectorySwitchDialog(canonicalPath: string): Promise<boolean> {
  const win = primaryWindow()
  const options = buildWorkingDirectoryConfirmDialogOptions(canonicalPath)
  const result =
    win && !win.isDestroyed()
      ? await dialog.showMessageBox(win, options)
      : await dialog.showMessageBox(options)
  return result.response === 1
}

function applyWorkingDirectory(rawPath: string): boolean {
  const rt = ensureRuntime()
  const canonical = canonicalExistingDirectory(rawPath)
  if (!canonical) {
    pushCwdStateToWeb()
    return false
  }
  if (!rt.engine.setCwd(canonical)) {
    pushCwdStateToWeb()
    return false
  }
  rt.trustedCwds.add(canonical)
  rt.activeCwd = canonical
  const updated = [canonical, ...rt.recentCwds.filter((p) => p !== canonical)].slice(0, 8)
  rt.recentCwds = savePersistedCwdState(canonical, updated)
  rt.logger.info("workspace", `Switched cwd to ${canonical}`)
  pushCwdStateToWeb()
  void refreshGitStatusAndPush().catch(() => undefined)
  if (rt.terminalManager.isRunning()) {
    void rt.terminalManager.restart(canonical).catch(() => undefined)
  }
  focusWebInput()
  return true
}

async function pickWorkingDirectory(): Promise<void> {
  const rt = ensureRuntime()
  const win = primaryWindow()
  const result = win
    ? await dialog.showOpenDialog(win, {
        title: "Choose a working directory for OpenAgents",
        defaultPath: rt.activeCwd,
        properties: ["openDirectory", "createDirectory"]
      })
    : await dialog.showOpenDialog({
        title: "Choose a working directory for OpenAgents",
        defaultPath: rt.activeCwd,
        properties: ["openDirectory", "createDirectory"]
      })
  if (!result.canceled && result.filePaths[0]) {
    applyWorkingDirectory(result.filePaths[0])
  } else {
    focusWebInput()
  }
}

async function performLogout(): Promise<void> {
  const rt = ensureRuntime()
  rt.authVerified = false
  rt.localOnlyMode = false
  if (rt.prefs.localOnlyMode) {
    rt.prefs = rt.store.savePrefs({ localOnlyMode: false })
    pushIdeEventToWeb({ kind: "prefs", prefs: rt.prefs })
  }
  rt.engine.setAccessToken(null)
  await rt.engine.interruptAll()
  rt.replyPreviewByConv.clear()
  pushAuthStateToWeb(null)
  await rt.authManager.logout()
  pushAuthStateToWeb(null)
  rt.logger.info("auth", "Signed out")
  focusWebInput()
}

async function handleExportDiagnostics(
  params?: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const rt = ensureRuntime()
  const [git, psionicDiag] = await Promise.all([
    rt.lastGitSnapshot
      ? Promise.resolve(rt.lastGitSnapshot)
      : getGitReviewSnapshot(rt.activeCwd).catch(() => null),
    rt.localModels.getDiagnostics().catch((err: unknown) => ({
      error: err instanceof Error ? err.message : String(err)
    }))
  ])
  const outputPath =
    typeof params?.["outputPath"] === "string" && params["outputPath"].trim().length > 0
      ? params["outputPath"].trim()
      : undefined
  const result = await exportDiagnosticsBundle(
    primaryWindow(),
    () => ({
      workspace: {
        cwd: rt.activeCwd,
        recentCount: rt.recentCwds.length,
        gitBranch: git?.branch ?? "",
        gitChangedFiles: git?.files.length ?? 0
      },
      prefs: rt.prefs,
      engine: rt.engine.getDiagnostics(),
      psionic: psionicDiag,
      updater: getUpdateSnapshot(),
      terminalTabs: rt.terminalManager.listTabs().map((t) => ({
        id: t.id,
        name: t.name,
        running: t.running,
        cwd: t.cwd,
        shell: t.shell
      })),
      logs: rt.logger.getRecentEntries()
    }),
    outputPath ? { outputPath, reveal: false } : undefined
  )
  return result as unknown as Record<string, unknown>
}


export async function handleIdeInvoke(req: DesktopIdeInvokeRequest): Promise<Record<string, unknown>> {
  return handleIdeInvokeWithContext(
    {
      ensureRuntime,
      pushIdeEventToWeb,
      refreshGitStatusAndPush,
      applyWorkingDirectory,
      pickWorkingDirectory,
      handleExportDiagnostics,
      attachWindowListeners
    },
    req
  )
}

function handleDesktopMessage(raw: unknown): void {
  handleDesktopMessageWithContext(
    {
      ensureRuntime,
      primaryWindow,
      pushEventToWeb,
      pushIdeEventToWeb,
      pushRpcReplyToWeb,
      pushSubmitAckToWeb,
      pushAuthLocalOnlyToWeb,
      pushAuthStateToWeb,
      pushCwdStateToWeb,
      verifyAuthStateAsync,
      pickWorkingDirectory,
      performLogout
    },
    raw
  )
}

function attachWindowListeners(win: BrowserWindow): void {
  const rt = ensureRuntime()
  rt.windows.register(win)
  win.on("focus", () => {
    focusWebInput()
    void refreshGitStatusAndPush({ minIntervalMs: 3_000 }).catch(() => undefined)
  })
  win.on("enter-full-screen", () => {
    void win.webContents.executeJavaScript(
      `document.documentElement.setAttribute("data-desktop-fullscreen", "true");`
    )
  })
  win.on("leave-full-screen", () => {
    void win.webContents.executeJavaScript(
      `document.documentElement.removeAttribute("data-desktop-fullscreen");`
    )
  })
  win.webContents.on("did-finish-load", () => {
    pushCwdStateToWeb()
    if (rt.authVerified && rt.authManager.currentSession) {
      pushAuthStateToWeb(rt.authManager.currentSession)
    } else if (rt.localOnlyMode) {
      pushAuthLocalOnlyToWeb()
    } else {
      void verifyAuthStateAsync()
    }
    focusWebInput()
  })
}

export function handleIncomingDeepLink(url: string): void {
  const rt = ensureRuntime()
  rt.authManager.handleDeepLink(url)
  const win = primaryWindow()
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore()
    win.focus()
  }
}

export function bootstrapDesktop(pendingDeepLinks: ReadonlyArray<string>): void {
  const rt = ensureRuntime()
  const buildIdentity = getBuildIdentity()
  const isDevBuild = isDesktopDevBuild()
  const appVersionLabel = getDisplayAppVersion()
  rt.logger.info("boot", `OpenAgents Desktop ${appVersionLabel} starting`)
  void resolveLoginShellEnv().catch(() => undefined)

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
  ipcMain.handle(OA_IPC.IDE_INVOKE, (event, payload: DesktopIdeInvokeRequest) =>
    ipcHandlers.ideInvoke(event, payload)
  )

  ipcMain.on(OA_IPC.MESSAGE, (event, payload: unknown) => {
    ipcHandlers.message(event, payload)
  })

  installApplicationMenu({
    newChat: () => sendToFocusedRenderer(OA_IPC.SHORTCUT, "new-chat"),
    newWindow: () => {
      const extra = createAdditionalWindow()
      attachWindowListeners(extra)
    },
    chooseModel: () => sendToFocusedRenderer(OA_IPC.SHORTCUT, "choose-model"),
    openSettings: () => sendToFocusedRenderer(OA_IPC.SHORTCUT, "open-settings"),
    openBtw: () => sendToFocusedRenderer(OA_IPC.SHORTCUT, "open-btw"),
    toggleSidebar: () => sendToFocusedRenderer(OA_IPC.SHORTCUT, "toggle-sidebar"),
    togglePanel: () => sendToFocusedRenderer(OA_IPC.SHORTCUT, "toggle-panel"),
    openPanelTab: (tab) => sendToFocusedRenderer(OA_IPC.SHORTCUT, `panel-${tab}`),
    openCommandPalette: () => sendToFocusedRenderer(OA_IPC.SHORTCUT, "command-palette"),
    pickFolder: () => {
      if (rt.authVerified || shouldBypassCloudAuthForSubmit(rt.prefs.selectedModel)) {
        void pickWorkingDirectory()
      }
    },
    revealFolder: () => {
      revealInFileManager(rt.activeCwd)
    },
    exportDiagnostics: () => {
      void handleExportDiagnostics()
    },
    checkForUpdates: () => checkForUpdatesNow(),
    logout: () => {
      void performLogout()
    }
  })

  rt.authManager.setGitHubCallbackHandler(() => {
    pushEventToWeb({ kind: "creditsRefresh", autoClaim: true })
  })

  const win = getEarlyWindow() ?? createEarlyWindow()
  attachWindowListeners(win)

  for (const link of pendingDeepLinks) {
    handleIncomingDeepLink(link)
  }

  if (!win.webContents.isLoadingMainFrame()) {
    pushCwdStateToWeb()
    void verifyAuthStateAsync()
    focusWebInput()
  }

  // Non-blocking hardware probe and optional local-model prewarm strictly after renderer assets served.
  // Skip background prewarm during OA_SMOKE_EXIT=1 so smoke verification probes cleanly and exits with zero spawned servers.
  if (process.env["OA_SMOKE_EXIT"] !== "1") {
    setTimeout(() => {
      void rt.localModels.probeAndPrewarmIfConfigured().catch(() => undefined)
    }, 0)
  }

  app.on("activate", () => {
    const existing = primaryWindow()
    if (existing) {
      existing.show()
      existing.focus()
      focusWebInput()
    } else {
      const recreated = createEarlyWindow()
      attachWindowListeners(recreated)
    }
  })

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      app.quit()
    }
  })

  let quitCleanupDone = false
  let quitCleanupInFlight = false
  app.on("before-quit", (event) => {
    if (quitCleanupDone) return
    event.preventDefault()
    if (quitCleanupInFlight) return
    quitCleanupInFlight = true
    setDesktopBadgeCount(0)
    rt.terminalManager.kill()
    void Promise.allSettled([
      rt.localModels.dispose(),
      rt.ergoLocal.dispose(),
      rt.coworkVmManager?.disposeAll(),
      rt.claudeDelegate.close(),
      rt.engine.close()
    ]).finally(() => {
      rt.store.close()
      quitCleanupDone = true
      app.quit()
    })
  })

  initAutoUpdater((snapshot) => {
    pushEventToWeb(snapshot as unknown as Record<string, unknown>)
  })

  if (process.env["OA_SMOKE_EXIT"] === "1") {
    void runPackagedSmokeCheck(ensureRuntime(), win)
  }
}
