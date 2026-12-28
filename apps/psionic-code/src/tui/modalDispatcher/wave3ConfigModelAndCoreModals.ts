/**
 * Safety guard dialogs and core config/model/permissions/tasks/diff/copy/resume/context/doctor
 * Wave 3 modal mounters.
 */
import { execFileSync } from "node:child_process"
import * as path from "node:path"
import { ensureCloudPrimaryModelsInCatalog } from "../../chat/primaryModelCycle.ts"
import { readStoredPreferences } from "../../chat/preferences.ts"
import { withDownloadableLocalModelsForPicker } from "../../chat/provider.ts"
import { PSIONIC_CODE_VERSION } from "../../version.ts"
import {
  createConfigModalDescriptor,
  createModelPickerModalDescriptor,
  renderConfigModal,
  renderInteractivePicker,
  type ConfigModalTabId,
  type ConfigModalValues
} from "../interactivePickers.ts"
import {
  extractStatusLineCommandFromSetting,
  loadModalModuleSync,
  type ChatSessionRc09Seam,
  type LazyModalModuleMap,
  type OpenModalOptions,
  type SafetyGuardId,
  type Wave3MountHelpers
} from "./lazyModalRegistryAndCoordinator.ts"

export function mountSafetyGuardWithMod(
  ctx: Pick<Wave3MountHelpers, "deps" | "redraw" | "pushWithRedraw">,
  mod: LazyModalModuleMap["safetyGuards"],
  guard: SafetyGuardId,
  payload?: unknown
): boolean {
  const { deps, redraw, pushWithRedraw } = ctx
  const session = deps.getSession()
  if (guard === "bypass-permissions") {
    const { descriptor } = mod.createBypassPermissionsDialogDescriptor({
      currentMode: session?.getPermissionMode() ?? "ask", cwd: deps.getCwd(),
      onResolve: (res) => {
        if (res.confirmed) {
          session?.setPermissionMode("bypassPermissions")
          deps.onUpdateChrome?.()
          deps.onNotice?.("Permission mode set to bypassPermissions.")
        }
        redraw()
      }
    })
    pushWithRedraw(descriptor, (r, c, th) => mod.renderBypassPermissionsDialog(r, c, th, descriptor.getState()))
    return true
  }
  if (guard === "invalid-settings") {
    const warnings = (Array.isArray(payload) ? payload : session?.getSettingsWarnings()) ?? []
    const { descriptor } = mod.createInvalidSettingsDialogDescriptor({
      warnings: warnings as ReadonlyArray<import("../../runtime/settingsCascade.ts").SettingsWarning>,
      onResolve: redraw
    })
    pushWithRedraw(descriptor, (r, c, th) => mod.renderInvalidSettingsDialog(r, c, th, descriptor.getState()))
    return true
  }
  if (guard === "mcp-multiselect") {
    const servers = deps.getMcpManager().listServers().map((s) => ({
      name: s.spec.name,
      transport: (s.spec.transport === "http" ? "http" : "stdio") as "stdio" | "http" | "sse",
      target: s.spec.command ?? s.spec.url ?? s.spec.name,
      sourcePath: s.spec.sources[0]?.filePath ?? deps.getCwd(),
      preselected: s.status === "connected"
    }))
    const { descriptor } = mod.createMCPServerMultiselectDialogDescriptor({
      servers, configPath: path.join(deps.getCwd(), ".mcp.json"), onResolve: redraw
    })
    pushWithRedraw(descriptor, (r, c, th) => mod.renderMCPServerMultiselectDialog(r, c, th, descriptor.getState()))
    return true
  }
  if (guard === "worktree-exit") {
    const meta =
      typeof payload === "object" && payload !== null
        ? (payload as { readonly branchName?: string; readonly worktreePath?: string; readonly statusLines?: ReadonlyArray<string> })
        : {}
    const { descriptor } = mod.createWorktreeExitDialogDescriptor({
      branchLabel: meta.branchName ?? "worktree",
      worktreePath: meta.worktreePath ?? deps.getCwd(),
      statusLines: meta.statusLines ?? [],
      onResolve: redraw
    })
    pushWithRedraw(descriptor, (r, c, th) => mod.renderWorktreeExitDialog(r, c, th, descriptor.getState()))
    return true
  }
  return false
}

/**
 * Handles core config, model, permissions, tasks, diff, copy, resume, context, and doctor
 * Wave 3 modal IDs. Returns `undefined` when `id` is not handled here.
 */
export function mountCoreWave3Modal(
  ctx: Wave3MountHelpers,
  id: string,
  modalOpts: OpenModalOptions
): boolean | undefined {
  const { deps, effectRunner, redraw, vp, pushWithRedraw, openModal, remountLoadedModal } = ctx
  const session = deps.getSession()
  const mcpManager = deps.getMcpManager()
  const cwd = deps.getCwd()
  const homeDir = deps.getHomeDir?.()

  switch (id) {
    case "status":
    case "usage":
    case "config": {
      const ep = session?.getEndpoint()
      const stats = session?.getStats()
      const cachedInput = session?.getCachedInputTokens() ?? 0
      const cs = session?.getSettingsCascade().settings
      const storedPrefs = readStoredPreferences(homeDir)
      const argLower = modalOpts.args?.trim().toLowerCase()
      const initialTab: ConfigModalTabId =
        modalOpts.initialTab ?? (id === "status" || argLower === "status" ? "status" : id === "usage" || argLower === "usage" ? "usage" : "config")
      const rawNotif = cs?.["notificationChannel"]
      const notificationChannel: ConfigModalValues["notificationChannel"] =
        rawNotif === "iterm2" || rawNotif === "kitty" || rawNotif === "ghostty" || rawNotif === "terminal_bell" || rawNotif === "disabled"
          ? rawNotif
          : "auto"
      const boolSetting = (k: string, fallback: boolean): boolean =>
        typeof cs?.[k] === "boolean" ? (cs[k] as boolean) : fallback

      const { controller, descriptor } = createConfigModalDescriptor({
        initialTab, ...(modalOpts.scope ? { scope: modalOpts.scope } : {}),
        values: {
          theme: deps.getThemeName(),
          tuiScreenMode: deps.getScreenMode(),
          permissionMode: session?.getPermissionMode() ?? cs?.permissionMode ?? "bypassPermissions",
          reasoningEffort: session?.getReasoningEffort() ?? deps.getEffort(),
          verboseTranscript: deps.getVerboseTranscript?.() ?? Boolean(cs?.verboseTranscript ?? cs?.verbose ?? false),
          showThinking: deps.getShowThinking?.() ?? boolSetting("showThinking", true),
          autoCompact: typeof cs?.autoCompact === "boolean" ? cs.autoCompact : true,
          autoCompactThresholdPct: typeof cs?.autoCompactThresholdPct === "number" ? cs.autoCompactThresholdPct : 80,
          copyOnSelect: deps.getCopyOnSelect?.() ?? boolSetting("copyOnSelect", true),
          mouseCapture: boolSetting("mouseCapture", true),
          osc8Hyperlinks: boolSetting("osc8Hyperlinks", true),
          desktopNotifications: boolSetting("desktopNotifications", true),
          notificationChannel,
          tabProgressBar: boolSetting("tabProgressBar", true),
          dynamicWindowTitle: boolSetting("dynamicWindowTitle", true),
          reduceMotion: session?.getPrefersReducedMotion() ?? deps.getReducedMotion(),
          showTokenSpeed: deps.getShowTokenSpeed?.() ?? boolSetting("showTokenSpeed", true),
          collapsedReadGroups: deps.getCollapsedReadGroups?.() ?? boolSetting("collapsedReadGroups", true),
          swarmSeeding: typeof storedPrefs?.swarmSeeding === "boolean" ? storedPrefs.swarmSeeding : boolSetting("swarmSeeding", false),
          diffContextLines: deps.getDiffContextLines?.() ?? (typeof cs?.["diffContextLines"] === "number" ? (cs["diffContextLines"] as number) : 3),
          defaultSubagentModel: session?.getSubagentModel() || cs?.subagentModel || storedPrefs?.subagentModel || "inherit",
          statusLineCommand: extractStatusLineCommandFromSetting(cs?.statusLine)
        },
        statusInfo: {
          version: PSIONIC_CODE_VERSION, sessionId: session?.getSessionId() ?? "session",
          model: ep?.model ?? "local/pq4a", provider: ep?.provider ?? "psionic-pq4a",
          endpoint: ep?.baseUrl ?? "http://127.0.0.1:8093/v1", cwd,
          permissionMode: session?.getPermissionMode() ?? "ask",
          mcpConnectedCount: mcpManager.listServers().filter((s) => s.status === "connected").length,
          mcpTotalCount: mcpManager.listServers().length,
          activeSkillsCount: session?.getSkills().length ?? 0,
          workspaceTrusted: session?.isWorkspaceTrusted()
        },
        usageInfo: {
          turns: stats?.turns ?? 0, toolCalls: 0,
          inputTokens: stats?.totalInputTokens ?? 0, outputTokens: stats?.totalOutputTokens ?? 0,
          cachedInputTokens: cachedInput, contextUsedTokens: session?.getEstimatedContextTokens(),
          contextWindowTokens: session?.getEffectiveContextWindowTokens(),
          sessionDurationMs: session?.getSessionDurationMs() ?? 0,
          models: ep ? [{ model: ep.model, provider: ep.provider, inputTokens: stats?.totalInputTokens ?? 0, outputTokens: stats?.totalOutputTokens ?? 0, cachedInputTokens: cachedInput, turns: stats?.turns ?? 0 }] : []
        },
        onChange: redraw,
        onResolve: (result) => {
          if (result.applied && Object.keys(result.changes).length > 0) {
            deps.onApplyConfigChanges?.(result.changes, result.scope)
          }
          redraw()
        }
      })
      pushWithRedraw(descriptor, (r, c, th) => renderConfigModal(r, c, th, { controller, ...vp(r) }))
      return true
    }

    case "model": {
      const ep = session?.getEndpoint()
      const pickerModels = withDownloadableLocalModelsForPicker(
        ensureCloudPrimaryModelsInCatalog(session?.getCatalog() ?? [], session?.getCloudAuth()),
        { homeDir, cloudAuth: session?.getCloudAuth() }
      )
      const { controller, descriptor } = createModelPickerModalDescriptor({
        models: pickerModels,
        activeModel: ep ? { id: ep.model, baseUrl: ep.baseUrl } : undefined,
        reasoningEffort: deps.getEffort(),
        onChange: redraw,
        onResolve: (result) => {
          if (!result.cancelled && result.selectedModel) {
            deps.onApplyModelSelection?.(result.selectedModel.id, result.reasoningEffort)
          }
          redraw()
        }
      })
      pushWithRedraw(descriptor, (r, c, th) =>
        renderInteractivePicker(r, c, th, {
          state: controller.getState(), ...vp(r),
          onSelectItem: (item) => {
            const opt = item.payload as { readonly id?: string } | undefined
            if (opt?.id) deps.onApplyModelSelection?.(opt.id)
          }
        })
      )
      return true
    }

    case "models": {
      const mod = loadModalModuleSync("modelsManager")
      if (!mod) return false
      const initialCatalog = modalOpts.payload as import("../../chat/modelManager.ts").LocalModelsCatalogSnapshot | undefined
      if (!initialCatalog) {
        void (async () => {
          const mgr = await import("../../chat/modelManager.ts")
          const snap = await mgr.inspectLocalModelsCatalog({
            homeDir,
            activeModelId: session?.getEndpoint().model
          })
          remountLoadedModal("models", { ...modalOpts, payload: snap })
        })()
        return true
      }
      const argTarget = (modalOpts.args ?? "").trim().toLowerCase()
      const initialModelId: import("../../chat/modelManager.ts").ManagedModelId | undefined =
        argTarget.includes("mistral") || argTarget.includes("nemochonk")
          ? "local/mistral-5-nano"
          : argTarget.includes("glimmer") || argTarget.includes("muse")
            ? "local/muse-glimmer-1.5"
            : argTarget.includes("pq4a")
              ? "local/pq4a"
              : undefined

      let unsubscribeUpdates: (() => void) | undefined
      let activeDaemonJobId: string | undefined
      const daemonStreamAbort = new AbortController()
      const refreshCatalogInto = async (
        ctrl: import("../modals/modelsManagerModal.ts").ModelsManagerModalController,
        statusMessage?: string,
        statusTone?: import("../modals/modelsManagerModal.ts").ModelsManagerModalState["statusTone"]
      ): Promise<void> => {
        const mgr = await import("../../chat/modelManager.ts")
        const snap = await mgr.inspectLocalModelsCatalog({
          homeDir,
          activeModelId: deps.getSession()?.getEndpoint().model
        })
        ctrl.updateCatalog(snap, {
          busyMessage: undefined,
          ...(statusMessage !== undefined ? { statusMessage } : {}),
          ...(statusTone !== undefined ? { statusTone } : {})
        })
        redraw()
      }

      const { controller, descriptor } = mod.createModelsManagerModalDescriptor({
        catalog: initialCatalog,
        initialModelId,
        onCommand: async (cmd, ctrl) => {
          if (cmd.type === "close") {
            daemonStreamAbort.abort()
            unsubscribeUpdates?.()
            unsubscribeUpdates = undefined
            redraw()
            return
          }
          const mgr = await import("../../chat/modelManager.ts")
          try {
            if (cmd.type === "refresh") {
              await refreshCatalogInto(ctrl, "Refreshed model status.", "info")
              return
            }
            if (cmd.type === "load-and-switch") {
              ctrl.setStatus(undefined, "info", `Loading ${cmd.modelId} into memory…`)
              redraw()
              const nextEp = await mgr.loadManagedLocalModel(cmd.modelId, {
                homeDir,
                onProgress: (msg) => {
                  ctrl.setStatus(undefined, "info", msg)
                  redraw()
                }
              })
              deps.onApplyLoadedEndpoint?.(nextEp)
              await refreshCatalogInto(ctrl, `Loaded & switched to ${cmd.modelId} (${nextEp.baseUrl}).`, "success")
              return
            }
            if (cmd.type === "unload") {
              ctrl.setStatus(undefined, "info", `Unloading ${cmd.modelId} from memory…`)
              redraw()
              await mgr.unloadManagedLocalModel(cmd.modelId, { homeDir })
              await refreshCatalogInto(ctrl, `Unloaded ${cmd.modelId} from RAM/Metal.`, "success")
              return
            }
            if (cmd.type === "download-or-resume") {
              const daemonMod = await import("../daemonSetupClient.ts")
              const daemonEp = await daemonMod.resolveActiveDaemonEndpoint({ homeDir })
              if (daemonEp) {
                if (activeDaemonJobId) {
                  await daemonMod.controlDaemonLocalJob(daemonEp, activeDaemonJobId, "resume")
                } else {
                  const res = await daemonMod.startDaemonLocalQuickstart(daemonEp, { packId: cmd.modelId })
                  if (res.job) activeDaemonJobId = res.job.jobId
                }
                await refreshCatalogInto(
                  ctrl,
                  `Downloading ${cmd.modelId} in daemon (Esc closes while transfer continues).`,
                  "info"
                )
                return
              }
              mgr.startBackgroundModelPackDownload(cmd.modelId, {
                homeDir,
                onCompleted: async () => {
                  deps.onNotice?.(`${cmd.modelId} download verified and ready in /models.`)
                  await refreshCatalogInto(ctrl, `${cmd.modelId} verified and ready to load.`, "success")
                }
              })
              await refreshCatalogInto(
                ctrl,
                `Downloading ${cmd.modelId} in background (Esc closes while transfer continues).`,
                "info"
              )
              return
            }
            if (cmd.type === "pause-download") {
              const daemonMod = await import("../daemonSetupClient.ts")
              const daemonEp = await daemonMod.resolveActiveDaemonEndpoint({ homeDir })
              if (daemonEp && activeDaemonJobId) {
                await daemonMod.controlDaemonLocalJob(daemonEp, activeDaemonJobId, "pause")
              }
              mgr.pauseBackgroundModelDownload(cmd.modelId)
              await refreshCatalogInto(
                ctrl,
                `Paused ${cmd.modelId} download (.part saved for HTTP Range resume).`,
                "warning"
              )
              return
            }
            if (cmd.type === "upgrade-checkpoint") {
              mgr.startBackgroundPq4aLoraUpgrade({
                homeDir,
                onCompleted: async () => {
                  if (!deps.isTurnActive?.()) {
                    try {
                      const reloaded = await mgr.loadManagedLocalModel("local/pq4a", {
                        homeDir,
                        forceRestart: true
                      })
                      deps.onApplyLoadedEndpoint?.(reloaded)
                      deps.onNotice?.("Upgraded & reloaded PQ4A 1217 (v35_L11_24) on 127.0.0.1:8093.")
                    } catch {
                      deps.onNotice?.("PQ4A 1217 (v35_L11_24) verified on disk; activates on next reload.")
                    }
                  } else {
                    deps.onNotice?.("PQ4A 1217 (v35_L11_24) verified on disk; reload anytime in /models.")
                  }
                  await refreshCatalogInto(ctrl, "Upgraded to PQ4A 1217 (v35_L11_24).", "success")
                }
              })
              await refreshCatalogInto(
                ctrl,
                "Downloading PQ4A 1217 (86.3 MB) in background…",
                "info"
              )
              return
            }
            if (cmd.type === "toggle-ignore-upgrade") {
              const cur = ctrl.getSelectedModel()
              const nextIgnore = cur?.checkpoint?.ignored ? undefined : "pq4a-1217-v35"
              mgr.setIgnoredModelUpgrade(nextIgnore, homeDir)
              await refreshCatalogInto(
                ctrl,
                nextIgnore
                  ? "Ignored startup prompts for PQ4A 1217."
                  : "Re-enabled startup prompts for PQ4A 1217.",
                "info"
              )
              return
            }
            if (cmd.type === "redownload-verify" || cmd.type === "redownload-clean") {
              await mgr.redownloadManagedLocalModel(cmd.modelId, {
                homeDir,
                cleanAll: cmd.type === "redownload-clean",
                onCompleted: async () => {
                  await refreshCatalogInto(ctrl, `${cmd.modelId} re-verified and ready.`, "success")
                }
              })
              await refreshCatalogInto(
                ctrl,
                `Started ${cmd.type === "redownload-clean" ? "clean re-download" : "re-verification"} for ${cmd.modelId}…`,
                "info"
              )
              return
            }
            if (cmd.type === "delete-model") {
              ctrl.setStatus(undefined, "warning", `Deleting ${cmd.modelId} from disk…`)
              redraw()
              await mgr.deleteManagedLocalModel(cmd.modelId, { homeDir })
              await refreshCatalogInto(ctrl, `Deleted ${cmd.modelId} weights & partial files.`, "warning")
              return
            }
          } catch (err) {
            ctrl.setStatus(err instanceof Error ? err.message : String(err), "error")
            redraw()
          }
        }
      })

      void import("../../chat/modelManager.ts").then((mgr) => {
        let lastTick = 0
        unsubscribeUpdates = mgr.subscribeModelDownloadUpdates(() => {
          const now = Date.now()
          if (now - lastTick < 120) return
          lastTick = now
          void refreshCatalogInto(controller)
        })
      })
      void import("../daemonSetupClient.ts").then(async (daemonMod) => {
        const daemonEp = await daemonMod.resolveActiveDaemonEndpoint({ homeDir })
        if (!daemonEp || daemonStreamAbort.signal.aborted) return
        const jobs = await daemonMod.fetchDaemonLocalJobs(daemonEp)
        if (jobs?.activeJob) {
          activeDaemonJobId = jobs.activeJob.jobId
          await daemonMod.streamDaemonLocalJobEvents(
            daemonEp,
            jobs.activeJob.jobId,
            (job) => {
              activeDaemonJobId = job.jobId
              const mbps =
                typeof job.bytesPerSec === "number" && job.bytesPerSec > 0
                  ? `${(job.bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`
                  : "preparing"
              const eta =
                typeof job.etaSec === "number" && job.etaSec > 0
                  ? ` (${Math.ceil(job.etaSec)}s left)`
                  : ""
              controller.setStatus(
                `[${job.stage.toUpperCase()}] ${job.percent.toFixed(0)}% · ${mbps}${eta}`,
                job.stage === "failed" ? "error" : job.stage === "paused" ? "warning" : "info"
              )
              redraw()
            },
            daemonStreamAbort.signal
          )
        }
      })

      const wrappedDescriptor: typeof descriptor = {
        ...descriptor,
        onClose: (res) => {
          unsubscribeUpdates?.()
          unsubscribeUpdates = undefined
          descriptor.onClose?.(res)
        }
      }
      pushWithRedraw(wrappedDescriptor, (r, c, th) =>
        mod.renderModelsManagerModal(r, c, th, controller.getState())
      )
      return true
    }

    case "model-upgrade": {
      const mod = loadModalModuleSync("modelUpgrade")
      if (!mod) return false
      const initialSnap = modalOpts.payload as import("../../chat/modelManager.ts").LocalModelsCatalogSnapshot | undefined
      if (!initialSnap) {
        void (async () => {
          const mgr = await import("../../chat/modelManager.ts")
          const snap = await mgr.inspectLocalModelsCatalog({
            homeDir,
            activeModelId: session?.getEndpoint().model
          })
          remountLoadedModal("model-upgrade", { ...modalOpts, payload: snap })
        })()
        return true
      }
      const pq4a = initialSnap.models.find((m) => m.id === "local/pq4a")
      const ck = pq4a?.checkpoint
      if (!pq4a || !ck) return false
      let unsubscribe: (() => void) | undefined
      const { controller, descriptor } = mod.createModelUpgradeModalDescriptor({
        state: {
          phase:
            pq4a.state === "downloading"
              ? "downloading"
              : ck.upgradeAvailable
                ? "upgrade-available"
                : pq4a.state === "not-installed"
                  ? "not-installed"
                  : "up-to-date",
          installedReleaseLabel: ck.installedLabel,
          installedCheckpointTag: ck.installedTag,
          installedSha256Prefix: ck.installedShaPrefix,
          installedSupportNote: ck.supportNote,
          latestReleaseId: ck.latestReleaseId,
          latestReleaseLabel: ck.latestLabel,
          latestCheckpointTag: ck.latestTag,
          latestSha256Prefix: ck.latestShaPrefix,
          downloadSizeLabel: "86.3 MB",
          baseModelSummary: pq4a.disk.shardSummary,
          companionSummary: pq4a.disk.companionSummary,
          ignored: ck.ignored
        },
        onAction: async (res, ctrl) => {
          const mgr = await import("../../chat/modelManager.ts")
          if (res.action === "ignore-release") {
            mgr.setIgnoredModelUpgrade("pq4a-1217-v35", homeDir)
            deps.onNotice?.("Ignored PQ4A 1217 update prompt. Open /models anytime to upgrade.")
          } else if (res.action === "unignore-release") {
            mgr.setIgnoredModelUpgrade(undefined, homeDir)
            ctrl.updateState({ ignored: false })
            redraw()
          } else if (res.action === "cancel-download") {
            mgr.pauseBackgroundModelDownload("local/pq4a")
            deps.onNotice?.("Paused background download (.part saved for resume in /models).")
          } else if (res.action === "reload-now") {
            try {
              const nextEp = await mgr.loadManagedLocalModel("local/pq4a", {
                homeDir,
                forceRestart: true
              })
              deps.onApplyLoadedEndpoint?.(nextEp)
              deps.onNotice?.("Activated PQ4A 1217 (v35_L11_24) on 127.0.0.1:8093.")
            } catch (err) {
              deps.onNotice?.(`Reload failed: ${err instanceof Error ? err.message : String(err)}`)
            }
          } else if (res.action === "start-background-upgrade") {
            ctrl.updateState({
              phase: "downloading",
              progress: { downloadedBytes: 0, totalBytes: ck.upgradeBytes, sourceLabel: "Hugging Face CDN" }
            })
            redraw()
            unsubscribe?.()
            unsubscribe = mgr.subscribeModelDownloadUpdates((ev) => {
              if (ev.targetId !== "local/pq4a") return
              if (ev.phase === "downloading" || ev.phase === "verifying") {
                ctrl.updateState({
                  phase: ev.phase,
                  progress: {
                    downloadedBytes: ev.downloadedBytes,
                    totalBytes: ev.totalBytes,
                    bytesPerSecond: ev.bytesPerSec,
                    sourceLabel: ev.source ?? "Hugging Face CDN"
                  }
                })
                redraw()
              } else if (ev.phase === "error") {
                ctrl.updateState({ phase: "error", errorMessage: ev.errorMessage })
                redraw()
              }
            })
            mgr.startBackgroundPq4aLoraUpgrade({
              homeDir,
              onCompleted: async () => {
                unsubscribe?.()
                unsubscribe = undefined
                if (!deps.isTurnActive?.()) {
                  try {
                    const nextEp = await mgr.loadManagedLocalModel("local/pq4a", {
                      homeDir,
                      forceRestart: true
                    })
                    deps.onApplyLoadedEndpoint?.(nextEp)
                    ctrl.updateState({
                      phase: "up-to-date",
                      installedReleaseLabel: "PQ4A 1217",
                      installedCheckpointTag: "v35_L11_24",
                      installedSha256Prefix: ck.latestShaPrefix,
                      installedSupportNote: "Latest default model"
                    })
                    deps.onNotice?.("Upgraded & reloaded PQ4A 1217 (v35_L11_24) on 127.0.0.1:8093.")
                    redraw()
                    return
                  } catch {
                    // fall through to ready-to-reload
                  }
                }
                ctrl.updateState({ phase: "ready-to-reload" })
                deps.onNotice?.("PQ4A 1217 verified on disk — activate anytime in /models.")
                redraw()
              }
            })
          }
        }
      })
      const wrapped: typeof descriptor = {
        ...descriptor,
        onClose: (r) => {
          unsubscribe?.()
          unsubscribe = undefined
          descriptor.onClose?.(r)
        }
      }
      pushWithRedraw(wrapped, (r, c, th) =>
        mod.renderModelUpgradeModal(r, c, th, controller.getState())
      )
      return true
    }

    case "permissions": {
      const mod = loadModalModuleSync("permissions")
      if (!mod) return false
      const { controller, descriptor } = mod.createPermissionsModalDescriptor({
        cwd, homeDir, currentMode: session?.getPermissionMode() ?? "ask",
        rules: session?.getPermissionRules() ?? [], additionalDirectories: session?.getAdditionalDirs() ?? [],
        onMutation: (mutation) => {
          const seam = session as unknown as ChatSessionRc09Seam | undefined
          if (mutation.kind === "set-mode" && mutation.mode) session?.setPermissionMode(mutation.mode)
          else if (mutation.kind === "add-rule" && mutation.rule) session?.addPermissionRule(mutation.rule)
          else if (mutation.kind === "edit-rule") {
            if (mutation.previousRule) seam?.removePermissionRule?.(mutation.previousRule)
            if (mutation.rule) session?.addPermissionRule(mutation.rule)
            if (!seam?.removePermissionRule && mutation.scope && mutation.scope !== "session") session?.reloadSettingsCascade()
          } else if (mutation.kind === "delete-rule" && mutation.rule) {
            if (seam?.removePermissionRule) seam.removePermissionRule(mutation.rule)
            else if (mutation.scope && mutation.scope !== "session") session?.reloadSettingsCascade()
          } else if (mutation.kind === "add-dir" && mutation.directory) session?.addDirectory(mutation.directory)
          else if (mutation.kind === "remove-dir" && mutation.directory) seam?.removeDirectory?.(mutation.directory)
          deps.onUpdateChrome?.()
          redraw()
        },
        onChange: redraw,
        onResolve: () => { deps.onUpdateChrome?.(); redraw() }
      })
      pushWithRedraw(descriptor, (r, c, th) => mod.renderPermissionsModal(r, c, th, { controller, ...vp(r) }))
      return true
    }

    case "tasks": {
      const mod = loadModalModuleSync("tasks")
      if (!mod) return false
      const runtime = session?.getTaskRuntime()
      const listEntries = () => (runtime?.listTasks() ?? []).map((task) => mod.taskStateToModalEntry(task))
      const { controller, descriptor } = mod.createTasksModalDescriptor({
        entries: listEntries(),
        onKillTask: (entry) => {
          if (!runtime) return
          void effectRunner.run(`tasksModal.stopTask:${entry.id}`, runtime.stopTask(entry.id)).then(() => {
            controller.refresh(); deps.onUpdateChrome?.(); redraw()
          }).catch(() => {})
        },
        onRefreshEntries: listEntries,
        onChange: redraw,
        onResolve: () => { deps.onUpdateChrome?.(); redraw() }
      })
      pushWithRedraw(descriptor, (r, c, th) => mod.renderTasksModal(r, c, th, { controller, ...vp(r) }))
      return true
    }

    case "diff": {
      const mod = loadModalModuleSync("diff")
      if (!mod) return false
      const runGitDiff = (gitArgs: ReadonlyArray<string>): string => {
        try {
          return execFileSync("git", gitArgs, { cwd, encoding: "utf8", timeout: 3_000, stdio: ["ignore", "pipe", "pipe"] })
        } catch { return "" }
      }
      const { controller, descriptor } = mod.createDiffModalDescriptor({
        sources: [
          { id: "uncommitted", label: "Uncommitted", kind: "uncommitted", files: mod.parseGitDiffIntoFileEntries(runGitDiff(["diff"])) },
          { id: "staged", label: "Staged", kind: "staged", files: mod.parseGitDiffIntoFileEntries(runGitDiff(["diff", "--cached"])) }
        ],
        initialSourceId: modalOpts.args?.toLowerCase().includes("staged") ? "staged" : "uncommitted",
        onChange: redraw, onResolve: redraw
      })
      pushWithRedraw(descriptor, (r, c, th) => mod.renderDiffModal(r, c, th, { controller, ...vp(r) }))
      return true
    }

    case "copy": {
      const mod = loadModalModuleSync("copy")
      if (!mod) return false
      const { controller, descriptor } = mod.createCopyPickerModalDescriptor({
        entries: mod.extractCopyableEntries(session?.getExportHistory() ?? []),
        onChange: redraw,
        onResolve: (result) => {
          if (result.copied && result.entry) deps.onNotice?.(`Copied ${result.entry.content.length} chars to clipboard.`)
          redraw()
        }
      })
      pushWithRedraw(descriptor, (r, c, th) => mod.renderCopyPickerModal(r, c, th, { controller, ...vp(r) }))
      return true
    }

    case "resume":
      if (deps.onOpenResumePicker) { deps.onOpenResumePicker(); return true }
      return false

    case "context": {
      const mod = loadModalModuleSync("context")
      if (!mod) return false
      const report = session?.getContextBreakdown()
      const fallback = {
        contextWindowTokens: 128_000, usedTokens: 0, usedPercent: 0, freeTokens: 128_000,
        autocompactThresholdTokens: 102_400, untilAutocompactTokens: 102_400,
        gridCols: 10, gridRows: 10, grid: [], categories: [], advisories: []
      }
      const { descriptor } = mod.createContextModalDescriptor({
        report, onRefresh: () => session?.getContextBreakdown() ?? report ?? fallback, onChange: redraw,
        onClose: (res) => {
          if (res.action === "compact") deps.onInsertPrompt?.("/compact", true)
          else if (res.action === "open-mcp") { openModal("mcp"); return }
          redraw()
        }
      })
      pushWithRedraw(descriptor, (r, c, th) => mod.renderContextModal(r, c, th, descriptor.getState()))
      return true
    }

    case "doctor": {
      const mod = loadModalModuleSync("doctor")
      if (!mod) return false
      const cached = session?.getLastDoctorReport() ?? {
        ok: true, version: PSIONIC_CODE_VERSION, cwd, generatedAt: new Date().toISOString(),
        durationMs: 0, counts: { pass: 0, warn: 0, fail: 0, total: 0 }, checks: []
      }
      const { controller, descriptor } = mod.createDoctorModalDescriptor({
        initialReport: cached,
        runChecks: async () => {
          if (session) return (await session.runDoctorDiagnostics()).report
          const { runDoctorChecks } = await import("../../modes/doctorCli.ts")
          return runDoctorChecks({ cwd })
        },
        onChange: redraw, onClose: redraw
      })
      pushWithRedraw(descriptor, (r, c, th) => mod.renderDoctorModal(r, c, th, descriptor.getState()))
      if (cached.checks.length === 0) void controller.rerun().catch(() => {})
      return true
    }

    default:
      return undefined
  }
}
