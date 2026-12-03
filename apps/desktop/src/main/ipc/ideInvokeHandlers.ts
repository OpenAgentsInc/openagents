// Firm reason: 6 (Electron main IDE IPC invoke handler for files, git, terminal, BYOK settings, voice, updates, and window controls).
import { BrowserWindow, clipboard, safeStorage, shell } from "electron"
import {
  DEFAULT_SUBQ_BASE_URL,
  FIREWORKS_DEFAULT_BASE_URL,
  resolveSubqBaseUrl
} from "@openagentsinc/agent"
import type {
  DesktopIdeInvokeRequest,
  LocalModelReasoningEffort
} from "../../shared/ipc.ts"
import type { DesktopRuntime } from "../desktopRuntime.ts"
import { detectInstalledExternalApps, openPathInExternalApp } from "../files/apps.ts"
import {
  listWorkspaceDirectory,
  readWorkspaceFile,
  resolveWorkspaceAbsolutePath,
  searchWorkspaceFiles,
  writeWorkspaceFile
} from "../ide/files.ts"
import {
  commitGitChanges,
  createGitWorktree,
  discardGitFile,
  getGitFileDiff,
  initGitRepository,
  listGitWorktreesAndBranches,
  stageAllGitFiles,
  stageGitFile,
  switchGitBranch,
  unstageAllGitFiles,
  unstageGitFile,
  type GitReviewSnapshot
} from "../ide/git.ts"
import { revealInFileManager } from "../native.ts"
import { syncClaudeDelegateDynamicNamespace } from "../delegates/claudeDelegatePlugin.ts"
import { CLAUDE_DELEGATE_API_KEY_SECRET_NAME } from "../delegates/claudeDelegateTypes.ts"
import {
  ERGO_API_KEY_SECRET_NAME,
  FIREWORKS_API_KEY_SECRET_NAME,
  SUBQ_API_KEY_SECRET_NAME,
  buildDesktopModelsList,
  makeDefaultErgoEndpointStatus,
  makeDefaultFireworksEndpointStatus,
  makeDefaultSubqEndpointStatus,
  probeErgoEndpoint,
  probeFireworksEndpoint,
  probeSubqEndpoint,
  resolveEffectiveErgoEndpointUrl,
  resolveFireworksApiKey,
  shouldBypassCloudAuthForSubmit
} from "../providers/byokDesktopHelpers.ts"
import { savePersistedCwdState } from "../state.ts"
import type { DesktopPanelTab, DesktopPrefs } from "../storage.ts"
import {
  applyDownloadedUpdateNow,
  checkForUpdatesNow,
  getBuildIdentity,
  getDisplayAppVersion,
  getUpdateSnapshot,
  isDesktopDevBuild
} from "../updater.ts"
import {
  VOICE_GEMINI_API_KEY_SECRET_NAME,
  getDesktopVoiceConfig,
  mintDesktopVoiceSessionToken
} from "../voice.ts"
import { setDesktopBadgeCount } from "../windows/attention.ts"
import {
  applyColorThemeToAllWindows,
  currentDesktopOs,
  isValidDesktopColorTheme
} from "../windows/defaults.ts"
import { createAdditionalWindow } from "../windows/early.ts"
import {
  formatArtifactPreviewUrl,
  getSharedDesktopArtifactStore,
  type DesktopArtifactKind
} from "../artifacts/artifactProtocol.ts"
import { getSharedDesktopMcpAppRegistry } from "../mcp/mcpAppProtocol.ts"
import {
  evaluateComputerUseSafety,
  type ComputerUseActionProposal,
  type ComputerUseEnvironmentSnapshot
} from "../computer-use/computerUseGate.ts"

export interface IdeInvokeContext {
  readonly ensureRuntime: () => DesktopRuntime
  readonly pushIdeEventToWeb: (event: Record<string, unknown>) => void
  readonly refreshGitStatusAndPush: (opts?: { readonly minIntervalMs?: number }) => Promise<GitReviewSnapshot>
  readonly applyWorkingDirectory: (rawPath: string) => boolean
  readonly pickWorkingDirectory: () => Promise<void>
  readonly handleExportDiagnostics: (params?: Record<string, unknown>) => Promise<Record<string, unknown>>
  readonly attachWindowListeners: (win: BrowserWindow) => void
}

export async function handleIdeInvokeWithContext(
  ctx: IdeInvokeContext,
  req: DesktopIdeInvokeRequest
): Promise<Record<string, unknown>> {
  const rt = ctx.ensureRuntime()
  const method = typeof req?.method === "string" ? req.method : ""
  const params = req?.params ?? {}

  const localResult = await rt.localModels.handleInvoke(method, params)
  if (localResult !== null) {
    return localResult
  }

  switch (method) {
    case "ideGetState": {
      const ergoUrl = resolveEffectiveErgoEndpointUrl(rt.prefs)
      const ergoKey =
        rt.store.getSecret(ERGO_API_KEY_SECRET_NAME, safeStorage) ??
        process.env["OA_PSIONIC_ERGO_API_KEY"] ??
        null
      const subqKey =
        rt.store.getSecret(SUBQ_API_KEY_SECRET_NAME, safeStorage) ??
        process.env["SUBQ_API_KEY"] ??
        null
      const fwKey = resolveFireworksApiKey(rt.store, safeStorage)
      const [
        git,
        worktreeInfo,
        localModel,
        ergoStatus,
        subqStatus,
        fireworksStatus,
        claudeDelegateStatus
      ] =
        await Promise.all([
          ctx.refreshGitStatusAndPush(),
          listGitWorktreesAndBranches(rt.activeCwd),
          rt.localModels.getSnapshotAsync(),
          ergoUrl.length > 0
            ? probeErgoEndpoint(ergoUrl, {
                apiKey: ergoKey,
                hasApiKey: Boolean(ergoKey && ergoKey.trim().length > 0)
              })
            : Promise.resolve(
                makeDefaultErgoEndpointStatus(
                  "",
                  Boolean(ergoKey && ergoKey.trim().length > 0)
                )
              ),
          subqKey && subqKey.trim().length > 0
            ? probeSubqEndpoint(subqKey)
            : Promise.resolve(makeDefaultSubqEndpointStatus(false)),
          fwKey.apiKey
            ? probeFireworksEndpoint({
                apiKey: fwKey.apiKey,
                keySource: fwKey.source
              })
            : Promise.resolve(makeDefaultFireworksEndpointStatus(false, "none")),
          rt.claudeDelegate.probeStatus().catch(() => null)
        ])
      rt.ergoStatus = ergoStatus
      rt.subqStatus = subqStatus
      rt.fireworksStatus = fireworksStatus
      rt.claudeDelegateStatus = claudeDelegateStatus
      return {
        platform: "electron",
        cwd: rt.activeCwd,
        recentCwds: rt.recentCwds,
        prefs: rt.prefs,
        ergoStatus,
        subqStatus,
        fireworksStatus,
        claudeDelegateStatus,
        models: buildDesktopModelsList(localModel, ergoStatus, subqStatus, fireworksStatus),
        localModel,
        git,
        worktrees: worktreeInfo.worktrees,
        branches: worktreeInfo.branches,
        externalApps: detectInstalledExternalApps(),
        diagnostics: rt.engine.getDiagnostics(),
        terminalTabs: rt.terminalManager.listTabs(),
        activeTerminalId: rt.terminalManager.getActiveTabId(),
        terminalStatus: rt.terminalManager.getStatus(),
        terminalScrollback: rt.terminalManager.getScrollback(),
        updater: getUpdateSnapshot(),
        version: getBuildIdentity().version,
        channel: getBuildIdentity().channel,
        commit: getBuildIdentity().commit,
        isDevBuild: isDesktopDevBuild(),
        appVersionLabel: getDisplayAppVersion(),
        os: currentDesktopOs(),
        versions: {
          electron: process.versions.electron,
          node: process.versions.node,
          chrome: process.versions.chrome
        },
        windowCount: rt.windows.all().length
      }
    }

    case "ergoGetStatus": {
      const ergoUrl = resolveEffectiveErgoEndpointUrl(rt.prefs)
      const ergoKey =
        rt.store.getSecret(ERGO_API_KEY_SECRET_NAME, safeStorage) ??
        process.env["OA_PSIONIC_ERGO_API_KEY"] ??
        null
      const status = await probeErgoEndpoint(ergoUrl, {
        apiKey: ergoKey,
        hasApiKey: Boolean(ergoKey && ergoKey.trim().length > 0)
      })
      rt.ergoStatus = status
      ctx.pushIdeEventToWeb({
        kind: "ergo_status",
        ergoStatus: status,
        models: buildDesktopModelsList(
          rt.localModels.buildSnapshot(),
          status,
          rt.subqStatus,
          rt.fireworksStatus
        )
      })
      return { ok: true, ergoStatus: status }
    }

    case "ergoSetEndpoint": {
      const nextUrl = typeof params["url"] === "string" ? params["url"].trim() : rt.prefs.ergoEndpointUrl
      if (typeof params["apiKey"] === "string") {
        const trimmedKey = params["apiKey"].trim()
        if (trimmedKey.length > 0) {
          rt.store.setSecret(ERGO_API_KEY_SECRET_NAME, trimmedKey, safeStorage)
        } else {
          rt.store.deleteSecret(ERGO_API_KEY_SECRET_NAME)
        }
      }
      rt.prefs = rt.store.savePrefs({ ergoEndpointUrl: nextUrl })
      const effectiveUrl = resolveEffectiveErgoEndpointUrl(rt.prefs)
      const ergoKey =
        rt.store.getSecret(ERGO_API_KEY_SECRET_NAME, safeStorage) ??
        process.env["OA_PSIONIC_ERGO_API_KEY"] ??
        null
      const status = await probeErgoEndpoint(effectiveUrl, {
        apiKey: ergoKey,
        hasApiKey: Boolean(ergoKey && ergoKey.trim().length > 0)
      })
      rt.ergoStatus = status
      const models = buildDesktopModelsList(
        rt.localModels.buildSnapshot(),
        status,
        rt.subqStatus,
        rt.fireworksStatus
      )
      ctx.pushIdeEventToWeb({ kind: "prefs", prefs: rt.prefs })
      ctx.pushIdeEventToWeb({ kind: "ergo_status", ergoStatus: status, models })
      return {
        ok: true,
        prefs: rt.prefs,
        ergoStatus: status,
        models
      }
    }

    case "fireworksGetStatus": {
      const fwKey = resolveFireworksApiKey(rt.store, safeStorage)
      const status = fwKey.apiKey
        ? await probeFireworksEndpoint({ apiKey: fwKey.apiKey, keySource: fwKey.source })
        : { ...makeDefaultFireworksEndpointStatus(false, "none"), checkedAtMs: Date.now() }
      rt.fireworksStatus = status
      const models = buildDesktopModelsList(
        rt.localModels.buildSnapshot(),
        rt.ergoStatus,
        rt.subqStatus,
        status
      )
      ctx.pushIdeEventToWeb({
        kind: "fireworks_status",
        fireworksStatus: status,
        models
      })
      return { ok: true, fireworksStatus: status, models }
    }

    case "fireworksSetApiKey": {
      const trimmedKey = typeof params["apiKey"] === "string" ? params["apiKey"].trim() : ""
      if (trimmedKey.length > 0) {
        rt.store.setSecret(FIREWORKS_API_KEY_SECRET_NAME, trimmedKey, safeStorage)
      } else {
        rt.store.deleteSecret(FIREWORKS_API_KEY_SECRET_NAME)
      }
      const fwKey = resolveFireworksApiKey(rt.store, safeStorage)
      const status = fwKey.apiKey
        ? await probeFireworksEndpoint({ apiKey: fwKey.apiKey, keySource: fwKey.source })
        : { ...makeDefaultFireworksEndpointStatus(false, "none"), checkedAtMs: Date.now() }
      rt.fireworksStatus = status
      const models = buildDesktopModelsList(
        rt.localModels.buildSnapshot(),
        rt.ergoStatus,
        rt.subqStatus,
        status
      )
      ctx.pushIdeEventToWeb({
        kind: "fireworks_status",
        fireworksStatus: status,
        models
      })
      return { ok: true, fireworksStatus: status, models }
    }

    case "fireworksClearApiKey": {
      rt.store.deleteSecret(FIREWORKS_API_KEY_SECRET_NAME)
      const fwKey = resolveFireworksApiKey(rt.store, safeStorage)
      const status = fwKey.apiKey
        ? await probeFireworksEndpoint({ apiKey: fwKey.apiKey, keySource: fwKey.source })
        : { ...makeDefaultFireworksEndpointStatus(false, "none"), checkedAtMs: Date.now() }
      rt.fireworksStatus = status
      const models = buildDesktopModelsList(
        rt.localModels.buildSnapshot(),
        rt.ergoStatus,
        rt.subqStatus,
        status
      )
      ctx.pushIdeEventToWeb({
        kind: "fireworks_status",
        fireworksStatus: status,
        models
      })
      return { ok: true, fireworksStatus: status, models }
    }

    case "delegateClaudeGetStatus": {
      const status = await rt.claudeDelegate.probeStatus()
      rt.claudeDelegateStatus = status
      ctx.pushIdeEventToWeb({
        kind: "claude_delegate_status",
        claudeDelegateStatus: status,
        prefs: rt.prefs
      })
      return { ok: true, claudeDelegateStatus: status, prefs: rt.prefs }
    }

    case "delegateClaudeSetConfig": {
      const patch: Partial<typeof rt.prefs> = {}
      if (typeof params["enabled"] === "boolean") {
        (patch as Record<string, unknown>)["claudeDelegateEnabled"] = params["enabled"]
      }
      if (typeof params["binaryPath"] === "string") {
        (patch as Record<string, unknown>)["claudeDelegateBinaryPath"] = params["binaryPath"].trim()
      }
      if (params["authMode"] === "local_cli" || params["authMode"] === "api_key") {
        (patch as Record<string, unknown>)["claudeDelegateAuthMode"] = params["authMode"]
      }
      if (typeof params["model"] === "string") {
        (patch as Record<string, unknown>)["claudeDelegateModel"] = params["model"].trim()
      }
      if (
        params["permissionMode"] === "default" ||
        params["permissionMode"] === "acceptEdits" ||
        params["permissionMode"] === "plan"
      ) {
        (patch as Record<string, unknown>)["claudeDelegatePermissionMode"] = params["permissionMode"]
      }
      if (typeof params["maxBudgetUsd"] === "number" && Number.isFinite(params["maxBudgetUsd"])) {
        (patch as Record<string, unknown>)["claudeDelegateMaxBudgetUsd"] = params["maxBudgetUsd"]
      }
      if (typeof params["worktreeByDefault"] === "boolean") {
        (patch as Record<string, unknown>)["claudeDelegateWorktreeByDefault"] =
          params["worktreeByDefault"]
      }
      rt.prefs = rt.store.savePrefs(patch)
      await syncClaudeDelegateDynamicNamespace(rt.engine, rt.claudeDelegate).catch(() => undefined)
      const status = await rt.claudeDelegate.probeStatus()
      rt.claudeDelegateStatus = status
      ctx.pushIdeEventToWeb({ kind: "prefs", prefs: rt.prefs })
      ctx.pushIdeEventToWeb({
        kind: "claude_delegate_status",
        claudeDelegateStatus: status,
        prefs: rt.prefs
      })
      return { ok: true, claudeDelegateStatus: status, prefs: rt.prefs }
    }

    case "delegateClaudeSetApiKey": {
      const trimmedKey = typeof params["apiKey"] === "string" ? params["apiKey"].trim() : ""
      if (trimmedKey.length > 0) {
        rt.store.setSecret(CLAUDE_DELEGATE_API_KEY_SECRET_NAME, trimmedKey, safeStorage)
      } else {
        rt.store.deleteSecret(CLAUDE_DELEGATE_API_KEY_SECRET_NAME)
      }
      const status = await rt.claudeDelegate.probeStatus()
      rt.claudeDelegateStatus = status
      ctx.pushIdeEventToWeb({
        kind: "claude_delegate_status",
        claudeDelegateStatus: status,
        prefs: rt.prefs
      })
      return { ok: true, claudeDelegateStatus: status, prefs: rt.prefs }
    }

    case "delegateClaudeClearApiKey": {
      rt.store.deleteSecret(CLAUDE_DELEGATE_API_KEY_SECRET_NAME)
      const status = await rt.claudeDelegate.probeStatus()
      rt.claudeDelegateStatus = status
      ctx.pushIdeEventToWeb({
        kind: "claude_delegate_status",
        claudeDelegateStatus: status,
        prefs: rt.prefs
      })
      return { ok: true, claudeDelegateStatus: status, prefs: rt.prefs }
    }

    case "delegateClaudeTest": {
      const status = await rt.claudeDelegate.probeStatus({ runLiveStartupProbe: true })
      rt.claudeDelegateStatus = status
      ctx.pushIdeEventToWeb({
        kind: "claude_delegate_status",
        claudeDelegateStatus: status,
        prefs: rt.prefs
      })
      return { ok: status.ready, claudeDelegateStatus: status, prefs: rt.prefs }
    }

    case "voiceGetConfig": {
      const config = await getDesktopVoiceConfig(rt.store)
      return { ok: true, ...config }
    }

    case "voiceMintSessionToken": {
      const requestMicPermission = params["requestMicPermission"] !== false
      return await mintDesktopVoiceSessionToken(rt.store, { requestMicPermission })
    }

    case "voiceSetApiKey": {
      const trimmedKey = typeof params["apiKey"] === "string" ? params["apiKey"].trim() : ""
      if (trimmedKey.length > 0) {
        rt.store.setSecret(VOICE_GEMINI_API_KEY_SECRET_NAME, trimmedKey, safeStorage)
      } else {
        rt.store.deleteSecret(VOICE_GEMINI_API_KEY_SECRET_NAME)
      }
      const config = await getDesktopVoiceConfig(rt.store)
      return { ok: true, ...config }
    }

    case "voiceClearApiKey": {
      rt.store.deleteSecret(VOICE_GEMINI_API_KEY_SECRET_NAME)
      const config = await getDesktopVoiceConfig(rt.store)
      return { ok: true, ...config }
    }

    case "subqGetStatus": {
      const subqKey =
        rt.store.getSecret(SUBQ_API_KEY_SECRET_NAME, safeStorage) ??
        process.env["SUBQ_API_KEY"] ??
        null
      const status = await probeSubqEndpoint(subqKey)
      rt.subqStatus = status
      const models = buildDesktopModelsList(
        rt.localModels.buildSnapshot(),
        rt.ergoStatus,
        status,
        rt.fireworksStatus
      )
      ctx.pushIdeEventToWeb({
        kind: "subq_status",
        subqStatus: status,
        models
      })
      return { ok: true, subqStatus: status, models }
    }

    case "subqSetConfig": {
      if (typeof params["apiKey"] === "string") {
        const trimmedKey = params["apiKey"].trim()
        if (trimmedKey.length > 0) {
          rt.store.setSecret(SUBQ_API_KEY_SECRET_NAME, trimmedKey, safeStorage)
        } else {
          rt.store.deleteSecret(SUBQ_API_KEY_SECRET_NAME)
        }
      }
      const subqKey =
        rt.store.getSecret(SUBQ_API_KEY_SECRET_NAME, safeStorage) ??
        process.env["SUBQ_API_KEY"] ??
        null
      const status = await probeSubqEndpoint(subqKey)
      rt.subqStatus = status
      const models = buildDesktopModelsList(
        rt.localModels.buildSnapshot(),
        rt.ergoStatus,
        status,
        rt.fireworksStatus
      )
      ctx.pushIdeEventToWeb({ kind: "subq_status", subqStatus: status, models })
      return {
        ok: true,
        subqStatus: status,
        models
      }
    }

    case "idePreviewTheme": {
      if (isValidDesktopColorTheme(params["colorTheme"])) {
        applyColorThemeToAllWindows(params["colorTheme"])
      }
      return { ok: true }
    }

    case "ideSetPrefs":
    case "ideSetPreferences": {
      const prevPrefs = rt.prefs
      const effort = params["localModelReasoningEffort"]
      const patch: Partial<DesktopPrefs> = {
        ...(typeof params["selectedModel"] === "string"
          ? { selectedModel: params["selectedModel"] }
          : {}),
        ...(isValidDesktopColorTheme(params["colorTheme"])
          ? { colorTheme: params["colorTheme"] }
          : {}),
        ...(typeof params["ergoEndpointUrl"] === "string"
          ? { ergoEndpointUrl: params["ergoEndpointUrl"] }
          : {}),
        ...(typeof params["panelOpen"] === "boolean"
          ? { panelOpen: params["panelOpen"] }
          : {}),
        ...(params["activePanelTab"] === "files" ||
        params["activePanelTab"] === "review" ||
        params["activePanelTab"] === "terminal" ||
        params["activePanelTab"] === "context"
          ? { activePanelTab: params["activePanelTab"] as DesktopPanelTab }
          : {}),
        ...(typeof params["panelWidth"] === "number"
          ? { panelWidth: params["panelWidth"] }
          : {}),
        ...(typeof params["notificationsEnabled"] === "boolean"
          ? { notificationsEnabled: params["notificationsEnabled"] }
          : {}),
        ...(typeof params["preferredEditor"] === "string"
          ? { preferredEditor: params["preferredEditor"] }
          : {}),
        ...(typeof params["fontSize"] === "number"
          ? { fontSize: params["fontSize"] }
          : {}),
        ...(typeof params["localModelVariantId"] === "string"
          ? { localModelVariantId: params["localModelVariantId"] }
          : {}),
        ...(typeof params["localModelContextTokens"] === "number"
          ? { localModelContextTokens: params["localModelContextTokens"] }
          : {}),
        ...(effort === "low" || effort === "medium" || effort === "high"
          ? { localModelReasoningEffort: effort as LocalModelReasoningEffort }
          : {}),
        ...(typeof params["localModelPrewarm"] === "boolean"
          ? { localModelPrewarm: params["localModelPrewarm"] }
          : {}),
        ...(typeof params["localModelDsparkEnabled"] === "boolean"
          ? { localModelDsparkEnabled: params["localModelDsparkEnabled"] }
          : {})
      }
      rt.prefs = rt.store.savePrefs(patch)
      if (prevPrefs.colorTheme !== rt.prefs.colorTheme) {
        applyColorThemeToAllWindows(rt.prefs.colorTheme)
      }
      rt.engine.setModel(rt.prefs.selectedModel)
      rt.localModels.handlePrefsChanged(prevPrefs, rt.prefs)
      ctx.pushIdeEventToWeb({ kind: "prefs", prefs: rt.prefs })
      return {
        ok: true,
        prefs: rt.prefs,
        localModel: rt.localModels.buildSnapshot()
      }
    }

    case "ideListDir": {
      const relDir = typeof params["relDir"] === "string" ? params["relDir"] : ""
      return listWorkspaceDirectory(rt.activeCwd, relDir)
    }

    case "ideSearchFiles": {
      const query = typeof params["query"] === "string" ? params["query"] : ""
      const limit =
        typeof params["limit"] === "number" ? Math.max(1, Math.min(200, params["limit"])) : 60
      return { ok: true, files: searchWorkspaceFiles(rt.activeCwd, query, limit) }
    }

    case "ideReadFile": {
      const relPath = typeof params["relPath"] === "string" ? params["relPath"] : ""
      return readWorkspaceFile(rt.activeCwd, relPath) as unknown as Record<string, unknown>
    }

    case "ideWriteFile": {
      const relPath = typeof params["relPath"] === "string" ? params["relPath"] : ""
      const content = typeof params["content"] === "string" ? params["content"] : ""
      const res = writeWorkspaceFile(rt.activeCwd, relPath, content)
      if (res.ok) {
        void ctx.refreshGitStatusAndPush().catch(() => undefined)
      }
      return res as unknown as Record<string, unknown>
    }

    case "ideRevealPath": {
      const relPath = typeof params["relPath"] === "string" ? params["relPath"] : ""
      const abs = relPath ? resolveWorkspaceAbsolutePath(rt.activeCwd, relPath) : rt.activeCwd
      return { ok: abs ? revealInFileManager(abs) : false }
    }

    case "ideDetectApps": {
      return { ok: true, apps: detectInstalledExternalApps() }
    }

    case "ideOpenInApp": {
      const appId =
        typeof params["appId"] === "string" ? params["appId"] : rt.prefs.preferredEditor
      const relPath = typeof params["relPath"] === "string" ? params["relPath"] : ""
      const abs = relPath ? resolveWorkspaceAbsolutePath(rt.activeCwd, relPath) : rt.activeCwd
      if (!abs) return { ok: false, error: "Path not found in workspace." }
      return openPathInExternalApp(appId, abs)
    }

    case "ideGitStatus": {
      const git = await ctx.refreshGitStatusAndPush()
      return { ok: true, git }
    }

    case "ideGitDiff": {
      const filePath = typeof params["path"] === "string" ? params["path"] : ""
      const mode = params["mode"] === "staged" ? "staged" : "working"
      return getGitFileDiff(rt.activeCwd, filePath, mode)
    }

    case "ideGitStage": {
      const filePath = typeof params["path"] === "string" ? params["path"] : ""
      const res = await stageGitFile(rt.activeCwd, filePath)
      const git = await ctx.refreshGitStatusAndPush()
      return { ...res, git }
    }

    case "ideGitUnstage": {
      const filePath = typeof params["path"] === "string" ? params["path"] : ""
      const res = await unstageGitFile(rt.activeCwd, filePath)
      const git = await ctx.refreshGitStatusAndPush()
      return { ...res, git }
    }

    case "ideGitStageAll": {
      const res = await stageAllGitFiles(rt.activeCwd)
      const git = await ctx.refreshGitStatusAndPush()
      return { ...res, git }
    }

    case "ideGitUnstageAll": {
      const res = await unstageAllGitFiles(rt.activeCwd)
      const git = await ctx.refreshGitStatusAndPush()
      return { ...res, git }
    }

    case "ideGitDiscard": {
      const filePath = typeof params["path"] === "string" ? params["path"] : ""
      const status = typeof params["status"] === "string" ? params["status"] : "modified"
      const res = await discardGitFile(rt.activeCwd, filePath, status)
      const git = await ctx.refreshGitStatusAndPush()
      return { ...res, git }
    }

    case "ideGitCommit": {
      const message = typeof params["message"] === "string" ? params["message"] : ""
      const res = await commitGitChanges(rt.activeCwd, message)
      const git = await ctx.refreshGitStatusAndPush()
      return { ...res, git }
    }

    case "ideGitInit": {
      const res = await initGitRepository(rt.activeCwd)
      const git = await ctx.refreshGitStatusAndPush()
      return { ...res, git }
    }

    case "ideGitWorktrees": {
      const info = await listGitWorktreesAndBranches(rt.activeCwd)
      return { ok: true, ...info }
    }

    case "ideGitSwitchBranch": {
      const branch = typeof params["branch"] === "string" ? params["branch"] : ""
      const res = await switchGitBranch(rt.activeCwd, branch)
      const git = await ctx.refreshGitStatusAndPush()
      const info = await listGitWorktreesAndBranches(rt.activeCwd)
      return { ...res, git, ...info }
    }

    case "ideGitCreateWorktree": {
      const branch = typeof params["branch"] === "string" ? params["branch"] : ""
      const res = await createGitWorktree(rt.activeCwd, branch)
      if (res.ok && res.path) {
        ctx.applyWorkingDirectory(res.path)
      }
      const info = await listGitWorktreesAndBranches(rt.activeCwd)
      return { ...res, ...info }
    }

    case "ideTermList": {
      return {
        ok: true,
        tabs: rt.terminalManager.listTabs(),
        activeTabId: rt.terminalManager.getActiveTabId()
      }
    }

    case "ideTermCreate": {
      const name = typeof params["name"] === "string" ? params["name"] : undefined
      const tab = await rt.terminalManager.createTab(rt.activeCwd, name)
      return { ok: true, tab, tabs: rt.terminalManager.listTabs() }
    }

    case "ideTermClose": {
      const tabId = typeof params["tabId"] === "string" ? params["tabId"] : ""
      const ok = rt.terminalManager.closeTab(tabId)
      return {
        ok,
        tabs: rt.terminalManager.listTabs(),
        activeTabId: rt.terminalManager.getActiveTabId()
      }
    }

    case "ideTermRename": {
      const tabId = typeof params["tabId"] === "string" ? params["tabId"] : ""
      const name = typeof params["name"] === "string" ? params["name"] : ""
      const ok = rt.terminalManager.renameTab(tabId, name)
      return { ok, tabs: rt.terminalManager.listTabs() }
    }

    case "ideTermStart": {
      const tabId = typeof params["tabId"] === "string" ? params["tabId"] : undefined
      const tab = await rt.terminalManager.ensureStarted(rt.activeCwd, tabId)
      return {
        ok: true,
        tab,
        tabs: rt.terminalManager.listTabs(),
        status: rt.terminalManager.getStatus(tab.id),
        scrollback: tab.scrollback
      }
    }

    case "ideTermWrite": {
      const data = typeof params["data"] === "string" ? params["data"] : ""
      const tabId = typeof params["tabId"] === "string" ? params["tabId"] : undefined
      if (data.length > 0) {
        await rt.terminalManager.write(data, tabId)
      }
      return { ok: true }
    }

    case "ideTermInterrupt": {
      const tabId = typeof params["tabId"] === "string" ? params["tabId"] : undefined
      rt.terminalManager.interrupt(tabId)
      return { ok: true }
    }

    case "ideTermClear": {
      const tabId = typeof params["tabId"] === "string" ? params["tabId"] : undefined
      rt.terminalManager.clear(tabId)
      return { ok: true }
    }

    case "ideTermRestart": {
      const tabId = typeof params["tabId"] === "string" ? params["tabId"] : undefined
      const tab = await rt.terminalManager.restart(rt.activeCwd, tabId)
      return { ok: true, tab, tabs: rt.terminalManager.listTabs() }
    }

    case "ideReplyPermission": {
      const id = typeof params["id"] === "string" ? params["id"] : ""
      const sessionId =
        typeof params["sessionId"] === "string" ? params["sessionId"] : undefined
      const decision =
        params["decision"] === "always" || params["decision"] === "reject"
          ? params["decision"]
          : "once"
      const ok = await rt.engine.replyPermission(id, decision, sessionId)
      if (ok) {
        rt.pendingApprovalIds.delete(id)
        setDesktopBadgeCount(rt.pendingApprovalIds.size)
      }
      return { ok }
    }

    case "ideSavedPermissions": {
      const permissions = await rt.engine.listSavedPermissions()
      return { ok: true, permissions }
    }

    case "ideRemovePermission": {
      const id = typeof params["id"] === "string" ? params["id"] : ""
      const ok = await rt.engine.removeSavedPermission(id)
      const permissions = await rt.engine.listSavedPermissions()
      return { ok, permissions }
    }

    case "ideMcpStatus": {
      const servers = await rt.engine.listMcpServers()
      return { ok: true, servers, configPath: rt.engine.getConfigFilePath() }
    }

    case "ideMcpToggle": {
      const name = typeof params["name"] === "string" ? params["name"] : ""
      const connect = params["connect"] === true
      const res = await rt.engine.toggleMcpServer(name, connect)
      const servers = await rt.engine.listMcpServers()
      return { ...res, servers }
    }

    case "ideOpenConfig": {
      const configPath = rt.engine.getConfigFilePath()
      await shell.openPath(configPath)
      return { ok: true, path: configPath }
    }

    case "ideCompactSession": {
      return rt.engine.compactSession()
    }

    case "ideForkSession": {
      return rt.engine.forkSession()
    }

    case "ideRevertSession": {
      const includeFiles = params["files"] !== false
      const res = await rt.engine.revertLastTurn(includeFiles)
      if (res.ok) {
        void ctx.refreshGitStatusAndPush().catch(() => undefined)
      }
      return res
    }

    case "ideExportTranscript": {
      const res = await rt.engine.exportSessionMarkdown()
      if (res.ok && res.markdown) {
        clipboard.writeText(res.markdown)
      }
      return res as unknown as Record<string, unknown>
    }

    case "ideAskBtw": {
      const question = typeof params["question"] === "string" ? params["question"] : ""
      return rt.engine.askSideQuestion(question)
    }

    case "ideNewWindow": {
      const extra = createAdditionalWindow()
      ctx.attachWindowListeners(extra)
      rt.logger.info("window", `Opened additional window (total: ${rt.windows.all().length})`)
      return { ok: true, windowCount: rt.windows.all().length }
    }

    case "idePickFolder": {
      if (rt.authVerified || rt.localOnlyMode || shouldBypassCloudAuthForSubmit(rt.prefs.selectedModel)) {
        await ctx.pickWorkingDirectory()
      }
      return { ok: true, cwd: rt.activeCwd }
    }

    case "ideSwitchFolder": {
      const target = typeof params["path"] === "string" ? params["path"] : ""
      if (!target) {
        return { ok: false, error: "Folder path is required.", cwd: rt.activeCwd }
      }
      if (!(rt.authVerified || rt.localOnlyMode || shouldBypassCloudAuthForSubmit(rt.prefs.selectedModel))) {
        return { ok: false, error: "Authentication required.", cwd: rt.activeCwd }
      }
      const res = await rt.cwdSwitcher.requestSwitch(target)
      if (!res.ok) {
        return {
          ok: false,
          canceled: res.reason === "canceled",
          error:
            res.reason === "invalid"
              ? "Folder does not exist."
              : res.reason === "canceled"
                ? "Workspace switch canceled."
                : "Could not switch workspace folder.",
          cwd: rt.activeCwd
        }
      }
      return { ok: true, cwd: rt.activeCwd }
    }

    case "ideCheckUpdate": {
      checkForUpdatesNow()
      return { ok: true }
    }

    case "ideExportDiagnostics": {
      return ctx.handleExportDiagnostics(params)
    }

    case "ideLogs": {
      return { ok: true, logPath: rt.logger.getLogFilePath(), entries: rt.logger.getRecentEntries() }
    }

    case "artifactCreateOrUpdate": {
      const id = typeof params["id"] === "string" ? params["id"] : ""
      const title = typeof params["title"] === "string" ? params["title"] : id
      const rawKind = typeof params["kind"] === "string" ? params["kind"] : "html"
      const kind: DesktopArtifactKind =
        rawKind === "svg" || rawKind === "mermaid" || rawKind === "markdown" || rawKind === "code"
          ? rawKind
          : "html"
      const rawSource = typeof params["rawSource"] === "string" ? params["rawSource"] : ""
      const language = typeof params["language"] === "string" ? params["language"] : undefined
      if (!id.trim()) {
        return { ok: false, error: "Artifact id is required." }
      }
      const created = await getSharedDesktopArtifactStore().createOrUpdate({
        id,
        title,
        kind,
        rawSource,
        language
      })
      return {
        ok: true,
        id: created.record.id,
        latestVersion: created.record.latestVersion,
        version: created.version.version,
        previewUrl: created.previewUrl,
        versions: created.record.versions.map((v) => ({
          version: v.version,
          title: v.title,
          kind: v.kind,
          previewUrl: formatArtifactPreviewUrl(created.record.id, v.version),
          createdAtMs: v.createdAtMs
        }))
      }
    }

    case "artifactGet": {
      const id = typeof params["id"] === "string" ? params["id"] : ""
      const version = typeof params["version"] === "number" ? params["version"] : undefined
      const hit = getSharedDesktopArtifactStore().getVersion(id, version)
      const rec = getSharedDesktopArtifactStore().getRecord(id)
      if (!hit || !rec) {
        return { ok: false, error: "Artifact not found." }
      }
      return {
        ok: true,
        id: rec.id,
        latestVersion: rec.latestVersion,
        version: hit.version,
        title: hit.title,
        kind: hit.kind,
        rawSource: hit.rawSource,
        previewUrl: formatArtifactPreviewUrl(rec.id, hit.version)
      }
    }

    case "mcpPanelRegister": {
      const namespace = typeof params["namespace"] === "string" ? params["namespace"] : ""
      const panelId = typeof params["panelId"] === "string" ? params["panelId"] : ""
      const title = typeof params["title"] === "string" ? params["title"] : panelId
      const htmlBody = typeof params["htmlBody"] === "string" ? params["htmlBody"] : ""
      if (!namespace.trim() || !panelId.trim()) {
        return { ok: false, error: "namespace and panelId are required." }
      }
      const frameUrl = getSharedDesktopMcpAppRegistry().registerPanel({
        namespace,
        panelId,
        title,
        htmlBody
      })
      return { ok: true, frameUrl }
    }

    case "mcpPanelValidatePostMessage": {
      const origin = typeof params["origin"] === "string" ? params["origin"] : ""
      const verifiedFrameSource = params["verifiedFrameSource"] === true
      const verdict = getSharedDesktopMcpAppRegistry().receivePostMessage(
        origin,
        params["payload"],
        { verifiedFrameSource }
      )
      return { ok: verdict.ok, verdict }
    }

    case "computerUseEvaluate": {
      const proposal = params["proposal"] as ComputerUseActionProposal | undefined
      const snapshot = params["snapshot"] as ComputerUseEnvironmentSnapshot | undefined
      const grantedPids = Array.isArray(params["grantedPids"])
        ? new Set(params["grantedPids"].filter((p): p is number => typeof p === "number"))
        : new Set<number>()
      const sessionHaloActive = params["sessionHaloActive"] === true
      if (!proposal || !snapshot) {
        return { ok: false, error: "proposal and snapshot are required." }
      }
      const decision = evaluateComputerUseSafety({
        proposal,
        snapshot,
        grantedPids,
        sessionHaloActive
      })
      return { ok: true, decision }
    }

    default:
      return { ok: false, error: `Unknown IDE method: ${method}` }
  }
}

