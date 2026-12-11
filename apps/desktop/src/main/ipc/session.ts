// Firm reason: 6 (Electron main IDE state, preferences, session lifecycle, MCP, artifacts, and diagnostics IPC domain handlers #14325).
import { clipboard, safeStorage, shell } from "electron"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import type {
  DesktopSessionIdeMethod,
  LocalModelReasoningEffort
} from "@openagentsinc/shared/electron-bridge.ts"
import {
  formatArtifactPreviewUrl,
  getSharedDesktopArtifactStore,
  type DesktopArtifactKind
} from "../artifacts/artifactProtocol.ts"
import { detectInstalledExternalApps } from "../files/apps.ts"
import { listGitWorktreesAndBranches } from "../ide/git.ts"
import {
  ERGO_API_KEY_SECRET_NAME,
  SUBQ_API_KEY_SECRET_NAME,
  buildDesktopModelsList,
  makeDefaultErgoEndpointStatus,
  makeDefaultFireworksEndpointStatus,
  makeDefaultSubqEndpointStatus,
  probeErgoEndpoint,
  probeFireworksEndpoint,
  probeSubqEndpoint,
  resolveEffectiveErgoEndpointUrl,
  resolveFireworksApiKey
} from "../providers/byokDesktopHelpers.ts"
import type { DesktopPanelTab, DesktopPrefs } from "../storage.ts"
import {
  checkForUpdatesNow,
  getBuildIdentity,
  getDisplayAppVersion,
  getUpdateSnapshot,
  isDesktopDevBuild
} from "../updater.ts"
import {
  applyColorThemeToAllWindows,
  currentDesktopOs,
  isValidDesktopColorTheme
} from "../windows/defaults.ts"
import { createAppBrowserWindow } from "../windows/early.ts"
import {
  buildMcpStateSnapshot,
  handleMcpOrReviewSessionInvoke,
  isMcpOrReviewSessionMethod
} from "./antigravityAndMcpIpc.ts"
import type { IdeInvokeContext } from "./ipcTypes.ts"

const SESSION_METHODS = new Set<DesktopSessionIdeMethod>([
  "ideGetState",
  "idePreviewTheme",
  "ideSetPrefs",
  "ideSetPreferences",
  "ideMcpStatus",
  "ideMcpToggle",
  "mcpListState",
  "mcpAddFromCatalog",
  "mcpUpsertServer",
  "mcpRemoveServer",
  "mcpSetRepoEnabled",
  "mcpStartOAuth",
  "mcpCompleteOAuth",
  "diffCommentsList",
  "diffCommentsAdd",
  "diffCommentsResolve",
  "ideOpenConfig",
  "ideCompactSession",
  "ideForkSession",
  "ideRevertSession",
  "ideExportTranscript",
  "ideAskBtw",
  "ideNewWindow",
  "ideCheckUpdate",
  "ideExportDiagnostics",
  "ideLogs",
  "artifactCreateOrUpdate",
  "artifactGet",
  "artifactVerifyFrameIsolation",
  "tbenchListTasks"
])

export function isSessionIdeMethod(method: string): method is DesktopSessionIdeMethod {
  return SESSION_METHODS.has(method as DesktopSessionIdeMethod)
}

export async function handleSessionIdeInvoke(
  ctx: IdeInvokeContext,
  method: DesktopSessionIdeMethod,
  params: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const rt = ctx.ensureRuntime()
  if (isMcpOrReviewSessionMethod(method)) {
    return await handleMcpOrReviewSessionInvoke(ctx, method, params)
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
        claudeDelegateStatus,
        antigravityDelegateStatus
      ] = await Promise.all([
        ctx.refreshGitStatusAndPush(),
        listGitWorktreesAndBranches(rt.activeCwd),
        rt.localModels.getSnapshotAsync(),
        ergoUrl.length > 0
          ? probeErgoEndpoint(ergoUrl, {
              apiKey: ergoKey,
              hasApiKey: Boolean(ergoKey && ergoKey.trim().length > 0)
            })
          : Promise.resolve(
              makeDefaultErgoEndpointStatus("", Boolean(ergoKey && ergoKey.trim().length > 0))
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
        rt.claudeDelegate.probeStatus().catch((err) => {
          recordNonFatalError("desktop/ipc-session", err, "probe-claude-delegate")
          return null
        }),
        rt.antigravityDelegate.probe().catch((err) => {
          recordNonFatalError("desktop/ipc-session", err, "probe-antigravity-delegate")
          return null
        })
      ])
      rt.ergoStatus = ergoStatus
      rt.subqStatus = subqStatus
      rt.fireworksStatus = fireworksStatus
      rt.claudeDelegateStatus = claudeDelegateStatus
      rt.antigravityDelegateStatus = antigravityDelegateStatus
      const initialTBenchTasks = rt.agentQControl?.tbench.listAutocompleteTasks() ?? []
      if (initialTBenchTasks.length === 0 && rt.agentQControl?.tbench) {
        void rt.agentQControl.tbench.ensureCatalogReady().catch((err) => {
          recordNonFatalError("desktop/ipc-session", err, "tbench-catalog-warmup")
        })
      }
      return {
        platform: "electron",
        cwd: rt.activeCwd,
        recentCwds: rt.recentCwds,
        prefs: rt.prefs,
        ergoStatus,
        subqStatus,
        fireworksStatus,
        claudeDelegateStatus,
        antigravityDelegateStatus,
        tbenchTasks: initialTBenchTasks,
        mcpState: buildMcpStateSnapshot(ctx, rt.activeCwd),
        diffComments: rt.mcpStore.listDiffComments({ repoRoot: rt.activeCwd }),
        models: buildDesktopModelsList(localModel, ergoStatus, subqStatus, fireworksStatus),
        localModel,
        git,
        worktrees: worktreeInfo.worktrees,
        branches: worktreeInfo.branches,
        externalApps: detectInstalledExternalApps(),
        pendingQuestions: Array.from(rt.pendingQuestions?.values() ?? []),
        diagnostics: rt.engine.getDiagnostics(),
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
        ...(typeof params["selectedModel"] === "string" && params["selectedModel"].trim().length > 0
          ? { selectedModel: params["selectedModel"].trim() }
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
        ...(typeof params["fontSize"] === "number" ? { fontSize: params["fontSize"] } : {}),
        ...(typeof params["localModelVariantId"] === "string"
          ? { localModelVariantId: params["localModelVariantId"] }
          : {}),
        ...(typeof params["localModelContextTokens"] === "number"
          ? { localModelContextTokens: params["localModelContextTokens"] }
          : {}),
        ...(typeof params["localModelQwen4VariantId"] === "string"
          ? { localModelQwen4VariantId: params["localModelQwen4VariantId"] }
          : {}),
        ...(typeof params["localModelQwen4ContextTokens"] === "number"
          ? { localModelQwen4ContextTokens: params["localModelQwen4ContextTokens"] }
          : {}),
        ...(effort === "low" || effort === "medium" || effort === "high"
          ? { localModelReasoningEffort: effort as LocalModelReasoningEffort }
          : {}),
        ...(typeof params["localModelPrewarm"] === "boolean"
          ? { localModelPrewarm: params["localModelPrewarm"] }
          : {}),
        ...(typeof params["localModelDsparkEnabled"] === "boolean"
          ? { localModelDsparkEnabled: params["localModelDsparkEnabled"] }
          : {}),
        ...(typeof params["localModelQwen4MtpEnabled"] === "boolean"
          ? { localModelQwen4MtpEnabled: params["localModelQwen4MtpEnabled"] }
          : {}),
        ...(typeof params["localModelQwen4VisionEnabled"] === "boolean"
          ? { localModelQwen4VisionEnabled: params["localModelQwen4VisionEnabled"] }
          : {})
      }
      rt.prefs = rt.store.savePrefs(patch)
      if (prevPrefs.colorTheme !== rt.prefs.colorTheme) {
        applyColorThemeToAllWindows(rt.prefs.colorTheme)
      }
      rt.engine.setModel(rt.prefs.selectedModel)
      rt.localModels.handlePrefsChanged(prevPrefs, rt.prefs)
      rt.qwen4TelemetryHub?.notifySelectedModelChanged(rt.prefs.selectedModel)
      ctx.pushIdeEventToWeb({ kind: "prefs", prefs: rt.prefs })
      return {
        ok: true,
        prefs: rt.prefs,
        localModel: rt.localModels.buildSnapshot()
      }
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

    case "ideCompactSession":
      return await rt.engine.compactSession()

    case "ideForkSession":
      return await rt.engine.forkSession()

    case "ideRevertSession": {
      const includeFiles = params["files"] !== false
      const res = await rt.engine.revertLastTurn(includeFiles)
      if (res.ok) {
        void ctx.refreshGitStatusAndPush().catch((err) => {
          recordNonFatalError("desktop/ipc-session", err, "revert-refresh-git")
        })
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
      return await rt.engine.askSideQuestion(question)
    }

    case "ideNewWindow": {
      const extra = createAppBrowserWindow({ kind: "additional" })
      ctx.attachWindowListeners(extra)
      rt.logger.info("window", `Opened additional window (total: ${rt.windows.all().length})`)
      return { ok: true, windowCount: rt.windows.all().length }
    }

    case "ideCheckUpdate": {
      checkForUpdatesNow()
      return { ok: true }
    }

    case "ideExportDiagnostics":
      return await ctx.handleExportDiagnostics()

    case "ideLogs":
      return {
        ok: true,
        logPath: rt.logger.getLogFilePath(),
        entries: rt.logger.getRecentEntries()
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

    case "tbenchListTasks": {
      const forceRefresh = params["forceRefresh"] === true
      let tbenchTasks = rt.agentQControl?.tbench.listAutocompleteTasks(forceRefresh) ?? []
      if (tbenchTasks.length === 0 && rt.agentQControl?.tbench) {
        await rt.agentQControl.tbench.ensureCatalogReady().catch((err) => {
          recordNonFatalError("desktop/ipc-session", err, "tbench-catalog-ensure")
        })
        tbenchTasks = rt.agentQControl.tbench.listAutocompleteTasks(true)
      }
      return {
        ok: true,
        tbenchTasks
      }
    }

    default:
      return { ok: false, error: `Unknown session IDE method: ${String(method)}` }
  }
}
