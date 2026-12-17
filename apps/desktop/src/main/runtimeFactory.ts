// Firm reason: 6 (Electron main DesktopRuntime collaborator assembly for sidecars, Claude delegate, VM, WindowBus, AuthModeCoordinator, and diagnostics #14325).
import { app, dialog, safeStorage, shell } from "electron"
import fs from "node:fs"
import path from "node:path"
import {
  ANTIGRAVITY_DELEGATE_API_KEY_SECRET_NAME,
  AntigravityDelegateManager,
  CLAUDE_DELEGATE_API_KEY_SECRET_NAME,
  ClaudeDelegateManager,
  DEFAULT_ANTIGRAVITY_DELEGATE_CONFIG,
  DEFAULT_CLAUDE_DELEGATE_CONFIG,
  DesktopPsionicServerAttachment,
  DetachedAgentRunnerClient,
  detectOpenAgentsOs,
  ErgoLocalSupervisor,
  formatAntigravityDelegateHandoffNote,
  formatClaudeDelegateHandoffNote,
  SessionMcpHost,
  type OpenAgentsEngine
} from "@openagentsinc/agent"
import { ChatTemplateOverrideIndex } from "@openagentsinc/agent/sidecars/chatTemplateOverrides.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { DesktopAuthManager } from "./auth.ts"
import { createAuthModeCoordinator } from "./authModeCoordinator.ts"
import type { DesktopRuntime } from "./desktopRuntime.ts"
import { getGitReviewSnapshot } from "./ide/git.ts"
import { mcpTokenSecretKey } from "./ipc/antigravityAndMcpIpc.ts"
import { getDesktopLogger } from "./logging.ts"
import { DesktopLocalKeyManager } from "./localEncryptionKeyManager.ts"
import { createLocalMemoryBridge } from "./localMemoryBridge.ts"
import { createLocalProjectsStore, defaultLocalProjectsDbPath } from "./localProjectsStore.ts"
import { createLocalTranscriptsStore, defaultLocalTranscriptsDbPath } from "./localTranscriptsStore.ts"
import { createDesktopHostControlBackend } from "./mcp/desktopHostControlBackend.ts"
import { DesktopMcpAndReviewStore } from "./mcp/desktopMcpStore.ts"
import { exportDiagnosticsBundle, revealInFileManager } from "./native.ts"
import {
  isEarnPirateEnabled,
  isEarnPylonEnabled,
  readEarnTomlIfPresent
} from "./psionic/earnConfig.ts"
import {
  PsionicLocalModelManager,
  SwarmSeedManager,
  hasPiratefaceConfigKeyOnDisk,
  resolveSwarmBinaryPath
} from "./psionic/index.ts"
import { createLocalModelController } from "./psionic/localModelController.ts"
import {
  DEFAULT_DESKTOP_HOST_LOCAL_KV_RESERVE_PCT,
  DesktopHostSwarmSync
} from "./psionic/desktopHostSwarmSync.ts"
import { HostInferLocalSupervisor } from "./psionic/host-infer-local.ts"
import { DEFAULT_QWEN4_LOCAL_PORT, Qwen4LocalSupervisor } from "./psionic/qwen4-local.ts"
import { TranscribeLocalSupervisor } from "./psionic/transcribe-local.ts"
import { DesktopDictationController } from "./dictation.ts"
import { Qwen4TelemetryHub } from "./psionic/qwen4-telemetry-hub.ts"
import { canonicalExistingDirectory, loadPersistedCwdState } from "./state.ts"
import {
  createDesktopSecretStorage,
  getLocalModelEntryConfig,
  getSharedDesktopStore,
  type DesktopPrefs
} from "./storage.ts"
import { getDisplayAppVersion, getUpdateSnapshot } from "./updater.ts"
import { CoworkVmManager } from "./vm/coworkVmManager.ts"
import { createQwen4InferencePopoutController } from "./windows/qwen4-inference-window.ts"
import { createSurgeryStudioPopoutController } from "./windows/surgery-studio-window.ts"
import { DesktopWindowRegistry } from "./windows/registry.ts"
import { createDesktopWindowBus } from "./windows/windowBus.ts"
import {
  buildWorkingDirectoryConfirmDialogOptions,
  createWorkingDirectorySwitcher,
  resolveDevRepoRoot
} from "./workspace/workingDirSwitcher.ts"

export interface DesktopCollaboratorsOptions {
  readonly getRuntime: () => DesktopRuntime | null
  readonly ensureRuntime: () => DesktopRuntime
  readonly getEngine: () => OpenAgentsEngine | null
  readonly applyWorkingDirectory: (canonicalPath: string) => boolean
}

export function createDesktopCollaborators(opts: DesktopCollaboratorsOptions) {
  const logger = getDesktopLogger()
  const store = getSharedDesktopStore()
  const windows = new DesktopWindowRegistry()
  const initialPrefs = store.getPrefs()
  const authManager = new DesktopAuthManager({ store })
  const persistedCwd = loadPersistedCwdState()
  const repoRoot = resolveDevRepoRoot()

  const windowBus = createDesktopWindowBus({
    windows,
    getRuntime: opts.getRuntime
  })
  const authCoordinator = createAuthModeCoordinator({
    ensureRuntime: opts.ensureRuntime,
    getRuntime: opts.getRuntime,
    windowBus,
    authManager
  })

  const hfSecretStorage = createDesktopSecretStorage(store, "psionic.hf_token", safeStorage)
  const piratefaceSecretStorage = createDesktopSecretStorage(
    store,
    "psionic.pirateface_key",
    safeStorage
  )
  const swarmXpSecretStorage = createDesktopSecretStorage(
    store,
    "psionic.swarm_seeder_nsec",
    safeStorage
  )
  const getCurrentPrefs = (): DesktopPrefs => opts.getRuntime()?.prefs ?? initialPrefs
  const swarmBinaryPath = resolveSwarmBinaryPath({
    resourcesPath: process.resourcesPath,
    isPackaged: app.isPackaged,
    repoRoot
  })
  const hasAnyPiratefaceKey = (): boolean =>
    store.hasSecret("psionic.pirateface_key") || hasPiratefaceConfigKeyOnDisk()
  const parsedSwarmPort = Number(process.env["OPENAGENTS_SWARM_PORT"] ?? "")
  const swarmBindPort =
    Number.isInteger(parsedSwarmPort) && parsedSwarmPort > 0 && parsedSwarmPort <= 65535
      ? parsedSwarmPort
      : 6881
  const resolvePirateSeedEnabled = (): boolean => {
    const earnCfg = readEarnTomlIfPresent()
    if (earnCfg) return isEarnPirateEnabled(earnCfg)
    return getCurrentPrefs().localModelSeedSwarm !== false
  }
  const resolvePylonEarnEnabled = (): boolean => {
    const earnCfg = readEarnTomlIfPresent()
    if (earnCfg) return isEarnPylonEnabled(earnCfg)
    return getCurrentPrefs().tailnetInferenceShareEnabled === true
  }

  const swarmSeedManager = new SwarmSeedManager({
    binaryPath: swarmBinaryPath,
    bindPort: swarmBindPort,
    getEnabled: resolvePirateSeedEnabled,
    getMaxUploadMbps: () => getCurrentPrefs().localModelMaxUploadMbps ?? 10,
    getMaxDownloadMbps: () => getCurrentPrefs().localModelMaxDownloadMbps ?? 0,
    getHfFirst: () => getCurrentPrefs().localModelHfFirst === true,
    hasPiratefaceKey: hasAnyPiratefaceKey,
    getPiratefaceKey: () => store.getSecret("psionic.pirateface_key", safeStorage),
    logInfo: (msg) => logger.info("psionic", msg),
    logWarn: (msg) => logger.warn("psionic", msg)
  })

  const psionic = new PsionicLocalModelManager({
    ...(initialPrefs.localModelVariantId && !initialPrefs.localModelVariantId.startsWith("qwen4-")
      ? { defaultVariantId: initialPrefs.localModelVariantId }
      : {}),
    store: {
      secretStorage: hfSecretStorage,
      swarmBinaryPath,
      getHfFirst: () => getCurrentPrefs().localModelHfFirst === true,
      onBeforeUnlinkPaths: (paths) => swarmSeedManager.detachPaths(paths)
    },
    hardware: { resourcesPath: process.resourcesPath, isPackaged: app.isPackaged, repoRoot },
    supervisor: { resourcesPath: process.resourcesPath, isPackaged: app.isPackaged, repoRoot },
    getContextOverride: () => getCurrentPrefs().localModelContextTokens,
    getDsparkEnabled: () => getCurrentPrefs().localModelDsparkEnabled
  })

  const ergoLocal = new ErgoLocalSupervisor({
    resourcesPath: process.resourcesPath,
    isPackaged: app.isPackaged,
    repoRoot,
    logInfo: (msg) => logger.info("psionic", msg),
    logWarn: (msg) => logger.warn("psionic", msg)
  })

  const transcribeLocal = new TranscribeLocalSupervisor({
    resourcesPath: process.resourcesPath,
    appPath: app.getAppPath(),
    isPackaged: app.isPackaged,
    repoRoot,
    logInfo: (msg) => logger.info("psionic", msg),
    logWarn: (msg) => logger.warn("psionic", msg)
  })

  const dictation = new DesktopDictationController({
    supervisor: transcribeLocal,
    pushEvent: (event) => {
      windowBus.pushIdeEventToWeb({ kind: "dictation_event", event })
    }
  })

  const templateOverrideIndex = new ChatTemplateOverrideIndex()
  let resolvedChatTemplateOverridePath: string | null = null
  void templateOverrideIndex.loadIndex().catch((err) => {
    recordNonFatalError("desktop/runtime-factory", err, "template-override-load")
  })

  const qwen4Local = new Qwen4LocalSupervisor({
    resourcesPath: process.resourcesPath,
    isPackaged: app.isPackaged,
    repoRoot,
    getContextOverride: () =>
      getCurrentPrefs().localModelQwen4ContextTokens || getCurrentPrefs().localModelContextTokens,
    getPreferredVariantId: () =>
      getCurrentPrefs().localModelQwen4VariantId || getCurrentPrefs().localModelVariantId,
    getMtpEnabled: () => getCurrentPrefs().localModelQwen4MtpEnabled,
    getMmprojEnabled: () => getCurrentPrefs().localModelQwen4VisionEnabled,
    getLocalKvReservePct: () => DEFAULT_DESKTOP_HOST_LOCAL_KV_RESERVE_PCT,
    getChatTemplateFile: () => resolvedChatTemplateOverridePath,
    getLoraPath: () => {
      const prefs = getCurrentPrefs()
      const variantId = prefs.localModelQwen4VariantId || "qwen4-35b-a3b"
      const entry = getLocalModelEntryConfig(prefs, variantId)
      return entry.activeLoraId ?? null
    },
    logInfo: (msg) => logger.info("psionic", msg),
    logWarn: (msg) => logger.warn("psionic", msg)
  })

  // Refresh verified local Jinja template override path asynchronously whenever Qwen4 manifest exists.
  const refreshQwen4TemplateOverride = async (): Promise<void> => {
    const resolved = qwen4Local.resolvePaths()
    if (!resolved.variantId) {
      resolvedChatTemplateOverridePath = null
      return
    }
    const status = psionic.store.getStatus(resolved.variantId)
    const tplSha = status.manifest?.gguf_meta?.template_sha256 ?? null
    const override = await templateOverrideIndex.resolve({
      embeddedTemplateSha256: tplSha
    })
    resolvedChatTemplateOverridePath =
      override.status === "applied" ? override.templatePath : null
  }
  void refreshQwen4TemplateOverride().catch((err) => {
    recordNonFatalError("desktop/runtime-factory", err, "qwen4-template-override-init")
  })
  psionic.on("status-change", () => {
    void refreshQwen4TemplateOverride().catch((err) => {
      recordNonFatalError("desktop/runtime-factory", err, "qwen4-template-override-refresh")
    })
  })

  let qwen4PopoutRef: ReturnType<typeof createQwen4InferencePopoutController> | null = null
  const qwen4TelemetryHub = new Qwen4TelemetryHub({
    getSelectedModel: () => getCurrentPrefs().selectedModel,
    psionic,
    qwen4Local,
    pushFrame: (frame) => windowBus.pushIdeEventToWeb({ kind: "qwen4_inference_telemetry", frame }),
    onNonQwen4ModelSelected: () => qwen4PopoutRef?.closeIfOpen()
  })
  const qwen4Popout = createQwen4InferencePopoutController({
    isQwen4Active: () => qwen4TelemetryHub.isQwen4Active(),
    onPopoutStateChanged: (poppedOut) =>
      windowBus.pushIdeEventToWeb({ kind: "qwen4_inference_popout", poppedOut })
  })
  qwen4PopoutRef = qwen4Popout

  const surgeryPopout = createSurgeryStudioPopoutController({
    onPopoutStateChanged: (poppedOut) =>
      windowBus.pushIdeEventToWeb({ kind: "surgery_studio_popout", poppedOut })
  })

  let hostSwarmSyncRef: DesktopHostSwarmSync | null = null
  const localModels = createLocalModelController({
    psionic,
    qwen4Local,
    swarmSeedManager,
    swarmBinaryPath,
    piratefaceSecretStorage,
    swarmXpSecretStorage,
    hasPiratefaceKey: hasAnyPiratefaceKey,
    getPrefs: () => getCurrentPrefs(),
    savePrefs: (patch) => {
      const next = store.savePrefs(patch)
      const rt = opts.getRuntime()
      if (rt) rt.prefs = next
      return next
    },
    isTurnActive: () => opts.getEngine()?.isTurnActive() ?? false,
    broadcastLocalModel: (snapshot) => {
      windowBus.pushIdeEventToWeb({ kind: "local_model", snapshot })
      hostSwarmSyncRef?.notifySwarmChanged()
    },
    broadcastPrefs: (nextPrefs) => windowBus.pushIdeEventToWeb({ kind: "prefs", prefs: nextPrefs }),
    pickGgufFile: async () => {
      const win = windowBus.primaryWindow()
      const dialogOpts: Electron.OpenDialogOptions = {
        title: "Import Local GGUF Checkpoint",
        filters: [{ name: "GGUF Models", extensions: ["gguf"] }],
        properties: ["openFile"]
      }
      const res = win
        ? await dialog.showOpenDialog(win, dialogOpts)
        : await dialog.showOpenDialog(dialogOpts)
      return res.canceled || !res.filePaths[0] ? null : res.filePaths[0]
    },
    pickTorrentFile: async () => {
      const win = windowBus.primaryWindow()
      const dialogOpts: Electron.OpenDialogOptions = {
        title: "Select BitTorrent Metainfo (.torrent)",
        filters: [{ name: "BitTorrent Metainfo", extensions: ["torrent"] }],
        properties: ["openFile"]
      }
      const res = win
        ? await dialog.showOpenDialog(win, dialogOpts)
        : await dialog.showOpenDialog(dialogOpts)
      return res.canceled || !res.filePaths[0] ? null : res.filePaths[0]
    },
    pickPublishFiles: async () => {
      const win = windowBus.primaryWindow()
      const dialogOpts: Electron.OpenDialogOptions = {
        title: "Select Local Model Weights to Publish",
        defaultPath: psionic.store.rootDir,
        filters: [
          {
            name: "Model Checkpoints",
            extensions: ["gguf", "safetensors", "bin", "onnx"]
          }
        ],
        properties: ["openFile", "multiSelections"]
      }
      const res = win
        ? await dialog.showOpenDialog(win, dialogOpts)
        : await dialog.showOpenDialog(dialogOpts)
      return res.canceled ? [] : res.filePaths
    },
    revealFile: (filePath) => revealInFileManager(filePath),
    revealDir: (dirPath) => revealInFileManager(dirPath),
    openLog: async (logPath) => {
      if (!fs.existsSync(logPath)) return false
      return (await shell.openPath(logPath)).length === 0
    },
    logInfo: (msg) => logger.info("psionic", msg),
    logWarn: (msg) => logger.warn("psionic", msg)
  })

  const hostInferSupervisor = new HostInferLocalSupervisor({
    resourcesPath: process.resourcesPath,
    isPackaged: app.isPackaged,
    repoRoot,
    getUpstreamPort: () => qwen4Local.getServerSnapshot().port ?? DEFAULT_QWEN4_LOCAL_PORT,
    getEarnEnabled: resolvePylonEarnEnabled,
    getLocalKvReservePct: () => DEFAULT_DESKTOP_HOST_LOCAL_KV_RESERVE_PCT,
    logInfo: (msg) => logger.info("psionic", msg),
    logWarn: (msg) => logger.warn("psionic", msg)
  })

  const desktopHostSwarmSync = new DesktopHostSwarmSync({
    authManager,
    getSnapshot: () => localModels.buildSnapshot(),
    isLocalOnlyMode: () => Boolean(opts.getRuntime()?.localOnlyMode || getCurrentPrefs().localOnlyMode),
    getAppVersion: () => getDisplayAppVersion(),
    getGatewayTelemetry: () => hostInferSupervisor.getLatestGatewayTelemetry(),
    getPylonPolicy: () => ({
      earnEnabled: resolvePylonEarnEnabled(),
      localKvReservePct: DEFAULT_DESKTOP_HOST_LOCAL_KV_RESERVE_PCT
    }),
    qwen4LocalSupervisor: qwen4Local,
    hostInferSupervisor,
    onApplyEarnPreferences: ({ pirateEnabled, pylonEnabled }) => {
      const nextPrefs = store.savePrefs({
        localModelSeedSwarm: pirateEnabled,
        tailnetInferenceShareEnabled: pylonEnabled
      })
      const rt = opts.getRuntime()
      if (rt) rt.prefs = nextPrefs
      windowBus.pushIdeEventToWeb({ kind: "prefs", prefs: nextPrefs })
      swarmSeedManager.refreshConfig()
    },
    summaryFileDir: () => psionic.store.rootDir,
    logWarn: (msg) => logger.warn("psionic", msg)
  })
  hostSwarmSyncRef = desktopHostSwarmSync
  desktopHostSwarmSync.start()

  const coworkVmManager = new CoworkVmManager()

  const detachedRunner = new DetachedAgentRunnerClient({
    version: getDisplayAppVersion(),
    onEvent: (event) => {
      windowBus.pushIdeEventToWeb({ kind: "runner_event", event })
    }
  })

  const claudeDelegate = new ClaudeDelegateManager({
    appVersion: getDisplayAppVersion(),
    getConfig: () => {
      const p = getCurrentPrefs()
      return {
        ...DEFAULT_CLAUDE_DELEGATE_CONFIG,
        enabled: p.claudeDelegateEnabled,
        binaryPath: p.claudeDelegateBinaryPath,
        authMode: p.claudeDelegateAuthMode,
        model: p.claudeDelegateModel,
        permissionMode: p.claudeDelegatePermissionMode,
        maxBudgetUsd: p.claudeDelegateMaxBudgetUsd,
        worktreeByDefault: p.claudeDelegateWorktreeByDefault
      }
    },
    getApiKey: () => store.getSecret(CLAUDE_DELEGATE_API_KEY_SECRET_NAME, safeStorage) ?? null,
    getDefaultCwd: () => opts.getRuntime()?.activeCwd ?? persistedCwd.cwd,
    getActiveConversationId: () => opts.getEngine()?.getActiveConversationId() ?? "",
    getActiveSessionId: () => opts.getEngine()?.getActiveSessionId() ?? null,
    getMcpServers: ({ repoRoot, parentSessionId }) =>
      sessionMcpHostRef && sessionMcpHostRef.getPort() > 0
        ? sessionMcpHostRef.getClaudeSdkMcpServersForWorkspace({
            repoRoot,
            delegateDepth: 1,
            parentSessionId
          })
        : {},
    nextTicket: () => opts.getEngine()?.nextExternalTicket() ?? Date.now(),
    emitEvent: (ev) => opts.getEngine()?.emitExternalSubagentEvent(ev),
    onRunCompleted: (outcome, req) => {
      const eng = opts.getEngine()
      if (req.direct === true && eng) {
        const convId = req.conversationId?.trim() || eng.getActiveConversationId()
        eng.queueConversationContextNote(convId, formatClaudeDelegateHandoffNote(outcome, req))
        void windowBus.refreshGitStatusAndPush().catch((err) => {
          recordNonFatalError("desktop/runtime-factory", err, "claude-delegate-git-refresh")
        })
      }
    },
    log: (level, message) => {
      if (level === "error") logger.error("claude-delegate", message)
      else if (level === "warn") logger.warn("claude-delegate", message)
      else logger.info("claude-delegate", message)
    }
  })

  let localKeyManager: DesktopLocalKeyManager | null = null
  try {
    localKeyManager = new DesktopLocalKeyManager({ safeStorage })
  } catch (err) {
    logger.warn(
      "security",
      `Local DLMK at-rest encryption unavailable (safeStorage inactive): ${
        err instanceof Error ? err.message : String(err)
      }`
    )
  }
  const mcpLocalKey = localKeyManager?.deriveStoreKey("mcp-and-reviews.sqlite")
  const projectsLocalKey = localKeyManager?.deriveStoreKey("projects.sqlite")
  const transcriptsLocalKey = localKeyManager?.deriveStoreKey("transcripts.sqlite")
  const localMemoryEncryptionKey = localKeyManager?.deriveStoreKey("memory/events.jsonl")
  const localTranscriptEncryptionKey = localKeyManager?.deriveStoreKey("transcripts/mirrors.jsonl")

  const mcpDbPath =
    store.dbPath === ":memory:"
      ? ":memory:"
      : path.join(path.dirname(store.dbPath), "mcp-and-reviews.sqlite")
  const mcpStore = new DesktopMcpAndReviewStore({
    dbPath: mcpDbPath,
    cipher: safeStorage,
    localKey: mcpLocalKey
  })
  const localProjectsStore = createLocalProjectsStore(
    store.dbPath === ":memory:" ? ":memory:" : defaultLocalProjectsDbPath(),
    { localKey: projectsLocalKey }
  )
  const localTranscriptsStore = createLocalTranscriptsStore(
    store.dbPath === ":memory:" ? ":memory:" : defaultLocalTranscriptsDbPath(),
    { localKey: transcriptsLocalKey }
  )
  const localMemoryBridge = createLocalMemoryBridge(undefined, {
    localEncryptionKey: localMemoryEncryptionKey
  })
  let sessionMcpHostRef: SessionMcpHost | null = null

  const antigravityDelegate = new AntigravityDelegateManager({
    appVersion: getDisplayAppVersion(),
    getConfig: () => {
      const p = getCurrentPrefs()
      return {
        ...DEFAULT_ANTIGRAVITY_DELEGATE_CONFIG,
        enabled: p.antigravityDelegateEnabled,
        binaryPath: p.antigravityDelegateBinaryPath,
        authMode: p.antigravityDelegateAuthMode,
        profileMode: p.antigravityDelegateProfileMode,
        model: p.antigravityDelegateModel,
        effort: p.antigravityDelegateEffort,
        executionMode: p.antigravityDelegateExecutionMode,
        enableSandbox: p.antigravityDelegateEnableSandbox,
        gcpProject: p.antigravityDelegateGcpProject,
        gcpLocation: p.antigravityDelegateGcpLocation,
        shareMcpServers: p.antigravityDelegateShareMcpServers,
        worktreeByDefault: p.antigravityDelegateWorktreeByDefault,
        autoResumeAfterUsageLimit: p.antigravityDelegateAutoResumeAfterUsageLimit,
        disableTelemetry: p.antigravityDelegateDisableTelemetry
      }
    },
    getApiKey: () => store.getSecret(ANTIGRAVITY_DELEGATE_API_KEY_SECRET_NAME, safeStorage) ?? null,
    getDefaultCwd: () => opts.getRuntime()?.activeCwd ?? persistedCwd.cwd,
    getActiveConversationId: () => opts.getEngine()?.getActiveConversationId() ?? "",
    getActiveSessionId: () => opts.getEngine()?.getActiveSessionId() ?? null,
    getMcpServers: (srvOpts) =>
      sessionMcpHostRef && sessionMcpHostRef.getPort() > 0
        ? sessionMcpHostRef.getAcpMcpDeclarationsForWorkspace({
            repoRoot: srvOpts?.repoRoot ?? opts.getRuntime()?.activeCwd ?? persistedCwd.cwd,
            harness: "antigravity",
            delegateDepth: 1,
            parentSessionId: srvOpts?.parentSessionId,
            geminiHome: srvOpts?.geminiHome
          })
        : [],
    nextTicket: () => opts.getEngine()?.nextExternalTicket() ?? Date.now(),
    emitEvent: (ev) => opts.getEngine()?.emitExternalSubagentEvent(ev),
    openExternalUrl: async (url) => {
      if (process.env["SSH_CONNECTION"] !== "1") {
        await shell.openExternal(url)
      }
    },
    onRunCompleted: (outcome, req) => {
      const eng = opts.getEngine()
      if (req.direct === true && eng) {
        const convId = req.conversationId?.trim() || eng.getActiveConversationId()
        eng.queueConversationContextNote(convId, formatAntigravityDelegateHandoffNote(outcome, req))
        void windowBus.refreshGitStatusAndPush().catch((err) => {
          recordNonFatalError("desktop/runtime-factory", err, "antigravity-delegate-git-refresh")
        })
      }
    },
    log: (level, message) => {
      if (level === "error") logger.error("antigravity-delegate", message)
      else if (level === "warn") logger.warn("antigravity-delegate", message)
      else logger.info("antigravity-delegate", message)
    }
  })

  const hostControlBackend = createDesktopHostControlBackend({
    getActiveCwd: () => opts.getRuntime()?.activeCwd ?? persistedCwd.cwd,
    getRecentCwds: () => opts.getRuntime()?.recentCwds ?? persistedCwd.recentCwds,
    authManager,
    mcpStore,
    windowBus,
    getNotificationsEnabled: () => getCurrentPrefs().notificationsEnabled,
    getEngine: opts.getEngine,
    getAgentQControl: () => opts.getRuntime()?.agentQControl ?? null,
    antigravityDelegate,
    claudeDelegate,
    localModels
  })

  const sessionMcpHost = new SessionMcpHost({
    hostBackend: hostControlBackend,
    getWorkspaceDir: () => opts.getRuntime()?.activeCwd ?? persistedCwd.cwd,
    getManagedServers: () => mcpStore.listServers(),
    getExcludedServerIdsForRepo: (repo) => mcpStore.getExcludedServerIdsForRepo(repo),
    getAccessTokenForServer: (serverId) => store.getSecret(mcpTokenSecretKey(serverId), safeStorage),
    httpControlHandler: async (req, res) => {
      const ctrl = opts.getRuntime()?.agentQControl
      if (!ctrl) return false
      return await ctrl.handleHttpRequest(req, res)
    }
  })
  sessionMcpHostRef = sessionMcpHost
  const psionicServerAttachment = new DesktopPsionicServerAttachment()
  psionicServerAttachment.registerMcpCloser(() => sessionMcpHost.close())

  const trustedCwds = new Set<string>()
  for (const candidate of [persistedCwd.cwd, ...persistedCwd.recentCwds]) {
    const canon = canonicalExistingDirectory(candidate)
    if (canon) trustedCwds.add(canon)
  }

  const cwdSwitcher = createWorkingDirectorySwitcher({
    getActiveCwd: () => opts.ensureRuntime().activeCwd,
    getRecentCwds: () => opts.ensureRuntime().recentCwds,
    trustedCwds,
    confirmNewDirectory: async (canonicalPath) => {
      const win = windowBus.primaryWindow()
      const boxOpts = buildWorkingDirectoryConfirmDialogOptions(canonicalPath)
      const result =
        win && !win.isDestroyed()
          ? await dialog.showMessageBox(win, boxOpts)
          : await dialog.showMessageBox(boxOpts)
      return result.response === 1
    },
    applyDirectory: (canonicalPath) => opts.applyWorkingDirectory(canonicalPath),
    onRejected: (pathOrRaw, reason) => {
      if (reason === "canceled") {
        logger.warn("security", `User declined workspace re-root to ${pathOrRaw}`)
      } else if (reason === "busy") {
        logger.warn("security", `Ignored concurrent workspace re-root request to ${pathOrRaw}`)
      }
      windowBus.pushCwdStateToWeb()
    }
  })

  return {
    logger,
    store,
    windows,
    windowBus,
    authCoordinator,
    authManager,
    persistedCwd,
    initialPrefs,
    getCurrentPrefs,
    psionic,
    localModels,
    desktopHostSwarmSync,
    hostInferLocal: hostInferSupervisor,
    ergoLocal,
    qwen4Local,
    transcribeLocal,
    dictation,
    qwen4TelemetryHub,
    qwen4Popout,
    surgeryPopout,
    coworkVmManager,
    claudeDelegate,
    antigravityDelegate,
    localKeyManager,
    localProjectsStore,
    localTranscriptsStore,
    localMemoryBridge,
    localMemoryEncryptionKey,
    localTranscriptEncryptionKey,
    mcpStore,
    hostControlBackend,
    sessionMcpHost,
    psionicServerAttachment,
    detachedRunner,
    trustedCwds,
    cwdSwitcher
  }
}

export async function exportDesktopRuntimeDiagnostics(
  rt: DesktopRuntime,
  params?: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const [git, psionicDiag, openAgentsOs] = await Promise.all([
    rt.lastGitSnapshot
      ? Promise.resolve(rt.lastGitSnapshot)
      : getGitReviewSnapshot(rt.activeCwd).catch((err) => {
          recordNonFatalError("desktop/runtime-factory", err, "diagnostics-git-snapshot")
          return null
        }),
    rt.localModels.getDiagnostics().catch((err: unknown) => ({
      error: err instanceof Error ? err.message : String(err)
    })),
    detectOpenAgentsOs().catch((err) => {
      recordNonFatalError("desktop/runtime-factory", err, "diagnostics-detect-os")
      return null
    })
  ])
  const outputPath =
    typeof params?.["outputPath"] === "string" && params["outputPath"].trim().length > 0
      ? params["outputPath"].trim()
      : undefined
  const result = await exportDiagnosticsBundle(
    rt.windowBus.primaryWindow(),
    () => ({
      workspace: {
        cwd: rt.activeCwd,
        recentCount: rt.recentCwds.length,
        gitBranch: git?.branch ?? "",
        gitChangedFiles: git?.files.length ?? 0
      },
      prefs: rt.prefs,
      engine: rt.engine.getDiagnostics(),
      psionicDaemon: rt.psionicServerAttachment?.getSnapshot() ?? null,
      psionic: psionicDiag,
      openAgentsOs,
      updater: getUpdateSnapshot(),
      logs: rt.logger.getRecentEntries()
    }),
    outputPath ? { outputPath, reveal: false } : undefined
  )
  return result as unknown as Record<string, unknown>
}
