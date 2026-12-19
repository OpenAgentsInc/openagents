// Firm reason: 6 (Desktop LocalModelController adapter layering PLE-aware hardware admission, Qwen4 variants, & MTP/Vision companions onto @openagentsinc/agent #14325 #14337 #14339).
import {
  createLocalModelController as createAgentLocalModelController,
  type LocalModelController as AgentLocalModelController,
  type LocalModelControllerDeps as AgentLocalModelControllerDeps,
  type LocalModelPrefsSlice
} from "@openagentsinc/agent/sidecars/localModelController.ts"
import { isPsionicQwen4ModelId } from "@openagentsinc/agent"
import {
  estimateInferenceMemory,
  evaluateMemoryFit,
  memoryInputFromInspection
} from "@openagentsinc/agent/sidecars/memoryEstimator.ts"
import {
  ModelProfileStore,
  qualifyLocalModel,
  type ModelQualificationReceipt
} from "@openagentsinc/agent/sidecars/modelQualification.ts"
import { isCanonicalAgentQModelId } from "@openagentsinc/shared/agent-q-routing.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import type {
  LocalModelBootstrapPhase,
  LocalModelBootstrapSnapshot,
  LocalModelRollbackNotice,
  LocalModelSnapshot
} from "@openagentsinc/shared/electron-bridge.ts"
import {
  validateLocalModelBootstrapParams,
  validateLocalModelCompanionParams,
  validateLocalModelEntryConfigParams,
  validateLocalModelPiratefaceKeyParams,
  validateLocalModelSetLoraParams
} from "../../shared/ipc.ts"
import { getLocalModelEntryConfig, type DesktopPrefs } from "../storage.ts"
import {
  INKLING_2_MINI_CUSTOM,
  evaluateHardwarePolicy,
  getVariantById,
  resolveVariantModelFamily,
  selectDefaultQwen4Variant,
  type PsionicDownloadProgress,
  type PsionicLocalModelManager,
  type PsionicModelVariant,
  type PsionicSecretStorage,
  type Qwen4LocalSupervisor,
  type SwarmSeedManager
} from "./index.ts"
import { enrichLocalModelSnapshot } from "./localModelSnapshotEnricher.ts"
import { tryHandleSurgicalLoraIpc } from "./surgicalLoraIpc.ts"
import {
  collectAllSeedablePathsForManager,
  createSwarmControllerBridge
} from "./swarmControllerHandlers.ts"

export type { LocalModelPrefsSlice }

export interface LocalModelControllerDeps
  extends Omit<AgentLocalModelControllerDeps<DesktopPrefs>, "psionic" | "savePrefs"> {
  readonly psionic: PsionicLocalModelManager
  readonly savePrefs: (patch: Partial<DesktopPrefs>) => DesktopPrefs
  readonly qwen4Local?: Qwen4LocalSupervisor | undefined
  readonly swarmSeedManager?: SwarmSeedManager | undefined
  readonly swarmBinaryPath?: string | null | undefined
  readonly swarmEnv?: NodeJS.ProcessEnv | undefined
  readonly piratefaceSecretStorage?: PsionicSecretStorage | undefined
  readonly swarmXpSecretStorage?: PsionicSecretStorage | undefined
  readonly hasPiratefaceKey?: (() => boolean) | undefined
  readonly pickTorrentFile?: (() => Promise<string | null>) | undefined
  readonly pickPublishFiles?: (() => Promise<ReadonlyArray<string>>) | undefined
  readonly revealFile?: ((filePath: string) => boolean) | undefined
  readonly profileStore?: ModelProfileStore | undefined
  readonly qualifyFetchFn?: typeof fetch | undefined
  readonly bootstrapTurnPollMs?: number | undefined
}

export type LocalModelController = AgentLocalModelController<DesktopPrefs>

export function createLocalModelController(deps: LocalModelControllerDeps): LocalModelController {
  const { psionic, qwen4Local, swarmSeedManager } = deps
  const profileStore =
    deps.profileStore ??
    new ModelProfileStore({
      filePath: `${psionic.store.rootDir}/profiles.json`
    })
  const cachedReceiptsByModel = new Map<string, ModelQualificationReceipt>()
  const cachedReceiptsByWeights = new Map<string, ModelQualificationReceipt>()

  const indexReceiptInCache = (receipt: ModelQualificationReceipt): void => {
    cachedReceiptsByModel.set(receipt.modelId, receipt)
    if (receipt.weightsSha256) {
      cachedReceiptsByWeights.set(receipt.weightsSha256.toLowerCase(), receipt)
    }
  }
  void profileStore
    .list()
    .then((list) => {
      for (const r of list) {
        indexReceiptInCache(r)
      }
    })
    .catch((err) => {
      recordNonFatalError("desktop/local-model", err, "profile-store-list")
    })

  let lastProgress: PsionicDownloadProgress | null = null
  let bootstrapPhase: LocalModelBootstrapPhase = "idle"
  let bootstrapStarterId: string | null = null
  let bootstrapTargetId: string | null = null
  let bootstrapStatusText: string | null = null
  let bootstrapError: string | null = null
  let bootstrapSettleTimer: ReturnType<typeof setInterval> | null = null
  let rollbackNotice: LocalModelRollbackNotice | null = null

  const clearBootstrapSettleTimer = (): void => {
    if (bootstrapSettleTimer !== null) {
      clearInterval(bootstrapSettleTimer)
      bootstrapSettleTimer = null
    }
  }

  const onProgress = (progress: PsionicDownloadProgress): void => {
    lastProgress = progress
  }
  const syncSwarmSeeds = (): void => {
    swarmSeedManager?.syncVerifiedFiles(collectAllSeedablePathsForManager(psionic))
  }
  const onIdleCheck = (): void => {
    if (!psionic.store.isBusy()) {
      lastProgress = null
    }
    syncSwarmSeeds()
  }
  psionic.on("download-progress", onProgress)
  psionic.on("status-change", onIdleCheck)
  psionic.on("companion-change", onIdleCheck)
  syncSwarmSeeds()

  const getCatalogQwen4Variants = (): ReadonlyArray<PsionicModelVariant> =>
    psionic.getCatalog().filter((v) => resolveVariantModelFamily(v) === "qwen4-35b-a3b")

  const getCatalogInklingVariants = (): ReadonlyArray<PsionicModelVariant> =>
    psionic.getCatalog().filter((v) => resolveVariantModelFamily(v) !== "qwen4-35b-a3b")

  const isQwen4VariantId = (variantId: string): boolean => {
    const found = getVariantById(variantId, psionic.getCatalog())
    if (found) return resolveVariantModelFamily(found) === "qwen4-35b-a3b"
    return variantId.startsWith("qwen4-")
  }

  const findCachedReceiptForVariant = (variantId: string): ModelQualificationReceipt | null => {
    const status = (() => {
      try {
        return psionic.store.getStatus(variantId)
      } catch {
        return null
      }
    })()
    const sha = status?.manifest?.sha256?.toLowerCase()
    if (sha && cachedReceiptsByWeights.has(sha)) {
      return cachedReceiptsByWeights.get(sha) ?? null
    }
    if (cachedReceiptsByModel.has(variantId)) {
      return cachedReceiptsByModel.get(variantId) ?? null
    }
    if (isQwen4VariantId(variantId)) {
      return (
        cachedReceiptsByModel.get("qwen4-35b-a3b") ??
        cachedReceiptsByModel.get("psionic/qwen4-35b-a3b") ??
        null
      )
    }
    return (
      cachedReceiptsByModel.get("inkling-2-mini") ??
      cachedReceiptsByModel.get("psionic/inkling-2-mini") ??
      null
    )
  }

  const resolveActiveQwen4VariantId = (): string | null => {
    const qwen4Catalog = getCatalogQwen4Variants()
    if (qwen4Catalog.length === 0) return null
    const prefs = deps.getPrefs()
    const explicitQwen4 = prefs.localModelQwen4VariantId?.trim() ?? ""
    if (explicitQwen4 && qwen4Catalog.some((v) => v.id === explicitQwen4)) {
      return explicitQwen4
    }
    const legacySelected = prefs.localModelVariantId.trim()
    if (legacySelected && qwen4Catalog.some((v) => v.id === legacySelected)) {
      return legacySelected
    }
    const resolvedPaths = qwen4Local?.resolvePaths()
    if (resolvedPaths?.variantId && qwen4Catalog.some((v) => v.id === resolvedPaths.variantId)) {
      return resolvedPaths.variantId
    }
    const installedInStore = qwen4Catalog.find((v) => psionic.store.isInstalled(v.id))
    if (installedInStore) {
      return installedInStore.id
    }
    const hwReport = psionic.getLastHardwareReport()
    if (hwReport) {
      const rec = selectDefaultQwen4Variant({
        platform: hwReport.platform,
        ramGB: hwReport.systemRamGB,
        cudaVramGB: hwReport.gpuVramTotalGB
      })
      if (qwen4Catalog.some((v) => v.id === rec.id)) {
        return rec.id
      }
    }
    return qwen4Catalog[0]!.id
  }

  const enrichSnapshot = (raw: LocalModelSnapshot): LocalModelSnapshot => {
    const prefs = deps.getPrefs()
    const bootstrap: LocalModelBootstrapSnapshot = {
      enabled: prefs.localModelBootstrapEnabled !== false,
      phase: bootstrapPhase,
      starterVariantId: bootstrapStarterId,
      targetVariantId: bootstrapTargetId,
      statusText: bootstrapStatusText,
      error: bootstrapError
    }
    const swarmSeeding = swarmSeedManager
      ? swarmSeedManager.getSnapshot()
      : {
          enabled: prefs.localModelSeedSwarm !== false,
          pausedOnBattery: false,
          activeTorrents: 0,
          connectedPeers: 0,
          uploadBytesPerSec: 0,
          uploadedBytesTotal: 0,
          maxUploadMbps: prefs.localModelMaxUploadMbps ?? 10,
          maxDownloadMbps: prefs.localModelMaxDownloadMbps ?? 0,
          hfFirst: prefs.localModelHfFirst === true,
          piratefaceKeyConfigured: deps.hasPiratefaceKey?.() ?? false,
          binaryAvailable: false,
          listenPort: 0,
          lanPeers: 0,
          downloadBytesPerSec: 0,
          pausedAll: false,
          trackers: [],
          torrents: [],
          peers: []
        }
    return enrichLocalModelSnapshot({
      raw,
      psionic,
      qwen4Local,
      prefs,
      qwen4Catalog: getCatalogQwen4Variants(),
      activeQwen4Id: resolveActiveQwen4VariantId(),
      lastProgress,
      findCachedReceiptForVariant,
      bootstrap,
      rollbackNotice,
      swarmSeeding
    })
  }

  const inner = createAgentLocalModelController<DesktopPrefs>({
    ...deps,
    getPrefs: () => {
      const p = deps.getPrefs()
      // Keep Inkling's inner controller bound to an Inkling variant even if legacy prefs held a qwen4-* ID.
      if (p.localModelVariantId && isQwen4VariantId(p.localModelVariantId)) {
        return { ...p, localModelVariantId: "" }
      }
      return p
    },
    psionic: psionic as unknown as AgentLocalModelControllerDeps<DesktopPrefs>["psionic"],
    broadcastLocalModel: (snap) => {
      deps.broadcastLocalModel(enrichSnapshot(snap))
    }
  })

  const buildEnrichedSnapshot = (): LocalModelSnapshot => enrichSnapshot(inner.buildSnapshot())

  const swarmBridge = createSwarmControllerBridge({
    psionic,
    swarmSeedManager,
    swarmBinaryPath: deps.swarmBinaryPath,
    swarmEnv: deps.swarmEnv,
    piratefaceSecretStorage: deps.piratefaceSecretStorage,
    swarmXpSecretStorage: deps.swarmXpSecretStorage,
    getPrefs: deps.getPrefs,
    savePrefs: deps.savePrefs,
    broadcastPrefs: deps.broadcastPrefs,
    broadcastNow: () => inner.broadcastNow(),
    buildSnapshot: buildEnrichedSnapshot,
    syncSwarmSeeds,
    pickTorrentFile: deps.pickTorrentFile,
    pickPublishFiles: deps.pickPublishFiles,
    revealFile: deps.revealFile ?? deps.revealDir
  })

  qwen4Local?.onStartupStatusChange?.(() => {
    inner.broadcastNow()
  })
  const onSwarmChange = (): void => {
    inner.broadcastNow()
  }
  swarmSeedManager?.on("change", onSwarmChange)

  const prewarmIfConfigured = (): void => {
    const current = deps.getPrefs()
    const shouldPrewarmQwen4 =
      isPsionicQwen4ModelId(current.selectedModel) ||
      ((current.localOnlyMode === true || current.openagentsMode === "local") &&
        isCanonicalAgentQModelId(current.selectedModel))
    if (qwen4Local && shouldPrewarmQwen4 && current.localModelPrewarm !== false) {
      if (qwen4Local.resolvePaths().installed) {
        const srv = qwen4Local.getServerSnapshot()
        if (srv.state !== "ready" && srv.state !== "starting") {
          deps.logInfo?.("Prewarming Psionic Qwen4 35B-A3B local server")
          void Promise.resolve()
            .then(async () => {
              if (psionic.getSupervisorSnapshot().state !== "idle") {
                await psionic.stopServer().catch((err) => {
                  recordNonFatalError("desktop/local-model", err, "stop-server-before-qwen4")
                })
              }
              await qwen4Local.prewarm()
            })
            .finally(() => {
              inner.broadcastNow()
            })
        }
      }
      return
    }
    inner.prewarmIfConfigured()
  }

  const probeAndPrewarmIfConfigured = async (): Promise<void> => {
    await inner.ensureProbed()
    prewarmIfConfigured()
  }

  const restartQwen4IfRunning = async (): Promise<void> => {
    if (!qwen4Local) return
    const srv = qwen4Local.getServerSnapshot()
    if (srv.state === "ready" || srv.state === "starting") {
      await qwen4Local.restartServerBaseUrl().catch((err: unknown) => {
        deps.logWarn?.(
          `Failed to restart psionic-qwen4-serve after setting change: ${err instanceof Error ? err.message : String(err)}`
        )
      })
    }
  }

  const recordVerifiedSelection = (variantId: string): DesktopPrefs => {
    const cur = deps.getPrefs()
    const entry = getLocalModelEntryConfig(cur, variantId)
    const ctx = isQwen4VariantId(variantId)
      ? cur.localModelQwen4ContextTokens
      : cur.localModelContextTokens
    const nextPrefs = deps.savePrefs({
      localModelLastVerifiedSelection: {
        variantId,
        contextTokens: ctx,
        activeLoraId: entry.activeLoraId ?? null
      }
    })
    deps.broadcastPrefs?.(nextPrefs)
    return nextPrefs
  }

  const rollbackToLastVerifiedSelection = async (
    failedVariantId: string,
    reason: string
  ): Promise<{
    readonly restoredVariantId: string
    readonly rollbackNotice: LocalModelRollbackNotice
    readonly prefs: DesktopPrefs
  } | null> => {
    const cur = deps.getPrefs()
    const last = cur.localModelLastVerifiedSelection
    if (!last || !last.variantId || last.variantId === failedVariantId) {
      return null
    }
    const restoredId = last.variantId
    const isRestoredQwen4 = isQwen4VariantId(restoredId)
    const nextConfigs = {
      ...cur.localModelConfigs,
      [isRestoredQwen4 ? "qwen4-35b-a3b" : "inkling-2-mini"]: {
        ...cur.localModelConfigs[isRestoredQwen4 ? "qwen4-35b-a3b" : "inkling-2-mini"],
        contextTokens: last.contextTokens,
        ...(last.activeLoraId !== undefined ? { activeLoraId: last.activeLoraId } : {})
      }
    }
    const patch: Partial<DesktopPrefs> = isRestoredQwen4
      ? {
          localModelQwen4VariantId: restoredId,
          localModelQwen4ContextTokens: last.contextTokens,
          localModelConfigs: nextConfigs
        }
      : {
          localModelVariantId: restoredId,
          localModelContextTokens: last.contextTokens,
          localModelConfigs: nextConfigs
        }
    if (!isRestoredQwen4) {
      try {
        psionic.setActiveVariantId(restoredId)
      } catch (err) {
        recordNonFatalError("desktop/local-model", err, "restore-active-variant")
      }
    }
    const nextPrefs = deps.savePrefs(patch)
    deps.broadcastPrefs?.(nextPrefs)

    if (isRestoredQwen4 && qwen4Local && psionic.store.isInstalled(restoredId)) {
      await qwen4Local.restartServerBaseUrl().catch((err) => {
        recordNonFatalError("desktop/local-model", err, "restore-qwen4-restart")
      })
    } else if (!isRestoredQwen4 && psionic.store.isInstalled(restoredId)) {
      await psionic.ensureServerReady(restoredId).catch((err) => {
        recordNonFatalError("desktop/local-model", err, "restore-psionic-ready")
      })
    }

    const notice: LocalModelRollbackNotice = {
      failedVariantId,
      restoredVariantId: restoredId,
      reason,
      atMs: Date.now()
    }
    rollbackNotice = notice
    inner.broadcastNow()
    return { restoredVariantId: restoredId, rollbackNotice: notice, prefs: nextPrefs }
  }

  const runQualifyAndPersist = async (opts?: {
    readonly variantId?: string | undefined
    readonly preferSidecarEndpoint?: boolean | undefined
  }): Promise<ModelQualificationReceipt> => {
    const targetId =
      opts?.variantId ??
      ((isPsionicQwen4ModelId(deps.getPrefs().selectedModel) ||
      isCanonicalAgentQModelId(deps.getPrefs().selectedModel))
        ? resolveActiveQwen4VariantId()
        : null) ??
      resolveActiveQwen4VariantId() ??
      inner.resolveActiveVariantId()

    const hw = psionic.getLastHardwareReport()
    const gpuId = hw?.deviceName?.trim() || "gpu0"
    const curPrefs = deps.getPrefs()
    const entry = getLocalModelEntryConfig(curPrefs, targetId)
    const loraSha = entry.activeLoraId ?? null

    let baseUrl: string
    let engineBuild = "psionic-local"
    let visionReady = false
    if (isQwen4VariantId(targetId) && qwen4Local) {
      baseUrl = await qwen4Local.ensureServerBaseUrl()
      const srv = qwen4Local.getServerSnapshot()
      engineBuild = srv.engine ?? "psionic-qwen4"
      visionReady = qwen4Local.isVisionReady()
    } else {
      const sup = await psionic.ensureServerReady(targetId)
      baseUrl = sup.baseUrl ?? `http://127.0.0.1:${sup.port ?? 8091}`
      engineBuild = sup.engine ?? "psionic-inkling"
    }

    const status = (() => {
      try {
        return psionic.store.getStatus(targetId)
      } catch {
        return null
      }
    })()
    const variantSpec = getVariantById(targetId, psionic.getCatalog())
    const weightsSha256 =
      status?.manifest?.sha256 ||
      variantSpec?.sha256 ||
      targetId

    const receipt = await qualifyLocalModel({
      baseUrl,
      weightsSha256,
      loraSha256: loraSha,
      engineBuild,
      gpuId,
      modelId: targetId,
      visionReady,
      preferSidecarQualifyEndpoint: opts?.preferSidecarEndpoint ?? true,
      ...(deps.qualifyFetchFn !== undefined ? { fetchFn: deps.qualifyFetchFn } : {})
    })
    const saved = await profileStore.put(receipt)
    indexReceiptInCache(saved)
    if (saved.mandatoryPassed) {
      recordVerifiedSelection(targetId)
      rollbackNotice = null
    }
    return saved
  }

  const waitForTurnSettle = (): Promise<void> => {
    if (!deps.isTurnActive()) return Promise.resolve()
    const pollMs = Math.max(20, deps.bootstrapTurnPollMs ?? 200)
    return new Promise<void>((resolve) => {
      clearBootstrapSettleTimer()
      bootstrapSettleTimer = setInterval(() => {
        if (!deps.isTurnActive()) {
          clearBootstrapSettleTimer()
          resolve()
        }
      }, pollMs)
      bootstrapSettleTimer.unref?.()
    })
  }

  const executeBootstrapFlow = async (
    starterId: string | null,
    targetId: string
  ): Promise<void> => {
    try {
      bootstrapError = null
      bootstrapStarterId = starterId
      bootstrapTargetId = targetId

      if (starterId && !psionic.store.isInstalled(starterId)) {
        bootstrapPhase = "downloading_starter"
        bootstrapStatusText = "Downloading fast starter model…"
        inner.broadcastNow()
        await psionic.download(starterId)
      }

      if (starterId && psionic.store.isInstalled(starterId)) {
        psionic.setActiveVariantId(starterId)
        await psionic.ensureServerReady(starterId).catch((err) => {
          recordNonFatalError("desktop/local-model", err, "bootstrap-starter-ready")
        })
        bootstrapPhase = "serving_starter_downloading_target"
        bootstrapStatusText = "Ready now (Starter) · Upgrading to Qwen4 35B-A3B…"
        inner.broadcastNow()
      } else {
        bootstrapPhase = "serving_starter_downloading_target"
        bootstrapStatusText = "Downloading Qwen4 35B-A3B…"
        inner.broadcastNow()
      }

      if (!psionic.store.isInstalled(targetId)) {
        await psionic.download(targetId)
      }

      if (deps.isTurnActive()) {
        bootstrapPhase = "awaiting_turn_settle"
        bootstrapStatusText =
          "Qwen4 35B-A3B verified · Waiting for active turn to finish before swapping…"
        inner.broadcastNow()
        await waitForTurnSettle()
      }

      bootstrapPhase = "swapping_to_target"
      bootstrapStatusText = "Activating Qwen4 35B-A3B…"
      inner.broadcastNow()

      if (psionic.getSupervisorSnapshot().state !== "idle") {
        await psionic.stopServer().catch((err) => {
          recordNonFatalError("desktop/local-model", err, "stop-server-before-bootstrap")
        })
      }
      const nextPrefs = deps.savePrefs({
        localModelQwen4VariantId: targetId,
        selectedModel: "agent-q/agent-q"
      } as Partial<DesktopPrefs>)
      deps.broadcastPrefs?.(nextPrefs)

      if (qwen4Local) {
        await qwen4Local.ensureServerBaseUrl()
      }
      recordVerifiedSelection(targetId)
      rollbackNotice = null
      bootstrapPhase = "ready"
      bootstrapStatusText = "Qwen4 35B-A3B active"
      inner.broadcastNow()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      bootstrapPhase = "failed"
      bootstrapError = msg
      bootstrapStatusText = `Bootstrap upgrade failed: ${msg}`
      deps.logWarn?.(`Bootstrap upgrade failed (${targetId}): ${msg}`)
      inner.broadcastNow()
    }
  }

  return {
    ...inner,
    getEffectiveContextTokens: () => psionic.getActiveContextTokens(inner.resolveActiveVariantId()),
    getModelDisplayName: () => {
      const variant = getVariantById(inner.resolveActiveVariantId(), psionic.getCatalog())
      if (!variant) return "Inkling 2 Mini (Local)"
      if (resolveVariantModelFamily(variant) === "qwen4-35b-a3b") {
        return "Qwen4 35B-A3B"
      }
      return `Inkling 2 Mini (Local · ${variant.quantization})`
    },
    hasAnyInstalledVariant: () =>
      inner.hasAnyInstalledVariant() || Boolean(qwen4Local?.resolvePaths().installed),
    buildSnapshot: buildEnrichedSnapshot,
    getSnapshotAsync: async () => enrichSnapshot(await inner.getSnapshotAsync()),
    getDiagnostics: async () => {
      if (qwen4Local && qwen4Local.getServerSnapshot().state === "ready") {
        await qwen4Local.probeSidecarDiagnostics(800).catch(() => null)
      }
      const baseDiag = await inner.getDiagnostics()
      return {
        ...baseDiag,
        snapshot: enrichSnapshot(await inner.getSnapshotAsync()),
        ...(qwen4Local
          ? { qwen4SidecarDiagnostics: qwen4Local.getSidecarDiagnosticsSnapshot() }
          : {})
      }
    },
    prewarmIfConfigured,
    probeAndPrewarmIfConfigured,
    handlePrefsChanged: (prev, next) => {
      inner.handlePrefsChanged(prev, next)
      if (
        prev.selectedModel !== next.selectedModel &&
        (isPsionicQwen4ModelId(next.selectedModel) || isCanonicalAgentQModelId(next.selectedModel)) &&
        next.localModelPrewarm !== false
      ) {
        prewarmIfConfigured()
      }
      const qwen4Changed =
        prev.localModelQwen4VariantId !== next.localModelQwen4VariantId ||
        prev.localModelQwen4ContextTokens !== next.localModelQwen4ContextTokens ||
        prev.localModelQwen4MtpEnabled !== next.localModelQwen4MtpEnabled ||
        prev.localModelQwen4VisionEnabled !== next.localModelQwen4VisionEnabled
      if (qwen4Changed) {
        void restartQwen4IfRunning().finally(() => {
          inner.broadcastNow()
        })
        inner.broadcastNow()
      }
    },
    handleInvoke: async (method, params) => {
      if (method === "localModelReprobeHardware") {
        const activeQ4 = resolveActiveQwen4VariantId() ?? undefined
        const probeRes = await psionic.probeHardware(activeQ4)
        const snapshot = buildEnrichedSnapshot()
        inner.broadcastNow()
        if (
          !snapshot.hardware.temporarilyBlocked &&
          snapshot.hardware.supported &&
          snapshot.qwen4?.installed &&
          (snapshot.qwen4.server.state === "failed" || snapshot.qwen4.server.state === "idle")
        ) {
          prewarmIfConfigured()
        }
        return {
          ok: true,
          hardware: snapshot.hardware,
          policy: probeRes.policy,
          snapshot
        }
      }

      if (
        (method === "localModelServerStart" || method === "localModelServerRestart") &&
        qwen4Local &&
        (isCanonicalAgentQModelId(deps.getPrefs().selectedModel) ||
          isPsionicQwen4ModelId(deps.getPrefs().selectedModel))
      ) {
        const activeQ4 = resolveActiveQwen4VariantId() ?? undefined
        await psionic.probeHardware(activeQ4).catch((err) => {
          recordNonFatalError("desktop/local-model", err, "probe-hardware-qwen4")
        })
        try {
          if (psionic.getSupervisorSnapshot().state !== "idle") {
            await psionic.stopServer().catch((err) => {
              recordNonFatalError("desktop/local-model", err, "stop-server-before-qwen4-start")
            })
          }
          const baseUrl =
            method === "localModelServerRestart"
              ? await qwen4Local.restartServerBaseUrl()
              : await qwen4Local.ensureServerBaseUrl()
          const snapshot = buildEnrichedSnapshot()
          inner.broadcastNow()
          return { ok: true, baseUrl, snapshot }
        } catch (err) {
          const snapshot = buildEnrichedSnapshot()
          inner.broadcastNow()
          return {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
            snapshot
          }
        }
      }

      if (method === "localModelPreflightHf") {
        await inner.ensureProbed()
        const rawUrl = typeof params["url"] === "string" ? params["url"].trim() : ""
        if (!rawUrl) {
          return {
            ok: false,
            error: "Missing Hugging Face GGUF URL.",
            snapshot: buildEnrichedSnapshot()
          }
        }
        const preflight = await psionic.store.preflightHuggingFaceUrl(rawUrl, {
          supportedArchitectures: ["qwen4exp", "inkling2_loop"]
        })
        const hw = psionic.getLastHardwareReport()
        const contextTiers = [32_768, 65_536, 131_072, 262_144] as const
        const contextEstimates = preflight.ok
          ? contextTiers.map((ctxTokens) => {
              const memInput = memoryInputFromInspection(preflight.inspection, {
                ...(preflight.totalBytes !== null ? { sizeBytes: preflight.totalBytes } : {})
              })
              const estimate = estimateInferenceMemory(memInput, { ctxTokens })
              const fit = hw
                ? evaluateMemoryFit(estimate, {
                    backend: hw.backend,
                    vramTotalMB: hw.gpuVramTotalMB,
                    vramFreeMB: hw.gpuVramFreeMB,
                    workingSetMB: hw.workingSetMB,
                    systemRamMB: hw.systemRamMB,
                    unifiedMemory: hw.unifiedMemory
                  })
                : null
              return { ctxTokens, estimate, fit }
            })
          : []
        const snapshot = buildEnrichedSnapshot()
        return {
          ok: preflight.ok,
          preflight,
          contextEstimates,
          ...(preflight.ok ? {} : { error: preflight.message }),
          snapshot
        }
      }

      if (method === "localModelSetBootstrap") {
        const validated = validateLocalModelBootstrapParams(params)
        if (!validated.ok) {
          return { ok: false, error: validated.error, snapshot: buildEnrichedSnapshot() }
        }
        const nextPrefs = deps.savePrefs({
          localModelBootstrapEnabled: validated.value.enabled
        })
        deps.broadcastPrefs?.(nextPrefs)
        const snapshot = buildEnrichedSnapshot()
        inner.broadcastNow()
        return { ok: true, enabled: validated.value.enabled, snapshot, prefs: nextPrefs }
      }

      if (method === "localModelSetEntryConfig") {
        const validated = validateLocalModelEntryConfigParams(params)
        if (!validated.ok) {
          return { ok: false, error: validated.error, snapshot: buildEnrichedSnapshot() }
        }
        const { modelId, ...restPatch } = validated.value
        const prevPrefs = deps.getPrefs()
        const prevEntry = prevPrefs.localModelConfigs[modelId] ?? {}
        const nextConfigs = {
          ...prevPrefs.localModelConfigs,
          [modelId]: {
            ...prevEntry,
            ...restPatch
          }
        }
        const nextPrefs = deps.savePrefs({ localModelConfigs: nextConfigs })
        deps.broadcastPrefs?.(nextPrefs)
        if (modelId.toLowerCase().includes("qwen4")) {
          await restartQwen4IfRunning()
        }
        const snapshot = buildEnrichedSnapshot()
        inner.broadcastNow()
        return { ok: true, snapshot, prefs: nextPrefs }
      }

      if (method === "localModelSetLora") {
        const validated = validateLocalModelSetLoraParams(params)
        if (!validated.ok) {
          return { ok: false, error: validated.error, snapshot: buildEnrichedSnapshot() }
        }
        const prevPrefs = deps.getPrefs()
        const prevQ4 = prevPrefs.localModelConfigs["qwen4-35b-a3b"] ?? {}
        const nextPrefs = deps.savePrefs({
          localModelConfigs: {
            ...prevPrefs.localModelConfigs,
            "qwen4-35b-a3b": {
              ...prevQ4,
              activeLoraId: validated.value.loraPath
            }
          }
        })
        deps.broadcastPrefs?.(nextPrefs)

        const loraRes = qwen4Local
          ? await qwen4Local.setLora(
              {
                loraPath: validated.value.loraPath,
                ...(validated.value.scale !== undefined ? { scale: validated.value.scale } : {})
              },
              { fallbackRestart: validated.value.fallbackRestart !== false }
            )
          : {
              ok: true,
              activeLoraPath: validated.value.loraPath,
              scale: validated.value.scale ?? 1.0,
              restarted: false,
              error: null
            }
        const snapshot = buildEnrichedSnapshot()
        inner.broadcastNow()
        return {
          ...loraRes,
          snapshot,
          prefs: nextPrefs
        }
      }

      const surgicalHandled = await tryHandleSurgicalLoraIpc({
        method,
        params,
        qwen4Local,
        getPrefs: deps.getPrefs,
        savePrefs: deps.savePrefs,
        broadcastPrefs: deps.broadcastPrefs,
        buildEnrichedSnapshot,
        broadcastNow: () => inner.broadcastNow()
      })
      if (surgicalHandled !== null) {
        return surgicalHandled
      }

      if (method === "localModelQualify") {
        await inner.ensureProbed()
        const requestedVariantId =
          typeof params["variantId"] === "string" && params["variantId"].trim().length > 0
            ? params["variantId"].trim()
            : undefined
        try {
          const receipt = await runQualifyAndPersist({ variantId: requestedVariantId })
          const snapshot = buildEnrichedSnapshot()
          inner.broadcastNow()
          return {
            ok: receipt.mandatoryPassed,
            receipt,
            ...(receipt.mandatoryPassed
              ? {}
              : { error: receipt.failureCode ?? "Qualification mandatory probe failed." }),
            snapshot
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          const snapshot = buildEnrichedSnapshot()
          inner.broadcastNow()
          return { ok: false, error: msg, snapshot }
        }
      }

      if (
        method === "localModelStartBootstrap" ||
        (method === "localModelStartDownload" && params["bootstrap"] === true)
      ) {
        await inner.ensureProbed()
        if (psionic.store.isBusy()) {
          return {
            ok: false,
            error: "A local model download or verification is already in progress.",
            snapshot: buildEnrichedSnapshot()
          }
        }
        const targetId =
          (typeof params["targetVariantId"] === "string" && params["targetVariantId"].trim()) ||
          (typeof params["variantId"] === "string" && params["variantId"].trim()) ||
          resolveActiveQwen4VariantId() ||
          "qwen4-35b-a3b-q4km"
        const targetVariant = getVariantById(targetId, psionic.getCatalog())
        if (!targetVariant) {
          return {
            ok: false,
            error: `Unknown target local model variant: ${targetId}`,
            snapshot: buildEnrichedSnapshot()
          }
        }
        const hw = psionic.getLastHardwareReport()
        if (hw) {
          const policy = evaluateHardwarePolicy(hw, targetVariant)
          if (!policy.supported) {
            return { ok: false, error: policy.reason, snapshot: buildEnrichedSnapshot() }
          }
        }
        const inklingCatalog = getCatalogInklingVariants()
        const starterId =
          (typeof params["starterVariantId"] === "string" && params["starterVariantId"].trim()) ||
          inklingCatalog.find((v) => psionic.store.isInstalled(v.id))?.id ||
          inklingCatalog.find((v) => !v.isCustom && !v.baseVariantId)?.id ||
          null

        bootstrapStarterId = starterId
        bootstrapTargetId = targetVariant.id
        bootstrapError = null
        bootstrapPhase =
          starterId && !psionic.store.isInstalled(starterId)
            ? "downloading_starter"
            : "serving_starter_downloading_target"
        bootstrapStatusText =
          bootstrapPhase === "downloading_starter"
            ? "Downloading fast starter model…"
            : "Ready now (Starter) · Upgrading to Qwen4 35B-A3B…"

        const bootstrapDone = executeBootstrapFlow(starterId, targetVariant.id)
        if (params["awaitCompletion"] === true) {
          await bootstrapDone
        } else {
          void bootstrapDone
        }
        const snapshot = buildEnrichedSnapshot()
        inner.broadcastNow()
        return {
          ok: snapshot.bootstrap?.phase !== "failed",
          started: true,
          starterVariantId: starterId,
          targetVariantId: targetVariant.id,
          snapshot
        }
      }

      if (method === "localModelSelectVariant") {
        const rawVariantId =
          typeof params["variantId"] === "string" ? params["variantId"].trim() : ""
        if (rawVariantId.length > 0 && isQwen4VariantId(rawVariantId)) {
          await inner.ensureProbed()
          const found = getVariantById(rawVariantId, psionic.getCatalog())
          if (!found) {
            return {
              ok: false,
              error: `Unknown local model variant: ${rawVariantId}`,
              snapshot: buildEnrichedSnapshot()
            }
          }
          const prevQwen4Id = resolveActiveQwen4VariantId()
          const nextPrefs = deps.savePrefs({
            localModelQwen4VariantId: found.id
          } as Partial<DesktopPrefs>)
          deps.broadcastPrefs?.(nextPrefs)
          const shouldActivate =
            params["activate"] === true ||
            params["verifyOnActivate"] === true ||
            (prevQwen4Id !== found.id &&
              Boolean(qwen4Local) &&
              (qwen4Local!.getServerSnapshot().state === "ready" ||
                qwen4Local!.getServerSnapshot().state === "starting"))

          if (shouldActivate && qwen4Local) {
            if (psionic.store.isInstalled(found.id) || qwen4Local.resolvePaths().installed) {
              try {
                await qwen4Local.restartServerBaseUrl()
                if (params["verifyOnActivate"] === true) {
                  const receipt = await runQualifyAndPersist({ variantId: found.id })
                  if (!receipt.mandatoryPassed) {
                    throw new Error(
                      `Post-load qualification failed (${receipt.failureCode ?? "mandatory_probe_failed"}).`
                    )
                  }
                } else {
                  recordVerifiedSelection(found.id)
                  rollbackNotice = null
                }
              } catch (err) {
                const reason = err instanceof Error ? err.message : String(err)
                const rb = await rollbackToLastVerifiedSelection(found.id, reason)
                const snapshot = buildEnrichedSnapshot()
                inner.broadcastNow()
                return {
                  ok: false,
                  rolledBack: rb !== null,
                  ...(rb ? { rollbackNotice: rb.rollbackNotice, prefs: rb.prefs } : {}),
                  error: reason,
                  snapshot
                }
              }
            } else {
              await qwen4Local.dispose().catch((err) => {
                recordNonFatalError("desktop/local-model", err, "qwen4-dispose")
              })
            }
          }
          const snapshot = buildEnrichedSnapshot()
          inner.broadcastNow()
          return { ok: true, snapshot, prefs: deps.getPrefs() }
        }
      }

      if (method === "localModelStartDownload") {
        const requestedId =
          typeof params["variantId"] === "string" ? params["variantId"].trim() : ""
        if (requestedId.length > 0 && isQwen4VariantId(requestedId)) {
          await inner.ensureProbed()
          const variant = getVariantById(requestedId, psionic.getCatalog())
          if (!variant) {
            return {
              ok: false,
              error: `Unknown local model variant: ${requestedId}`,
              snapshot: buildEnrichedSnapshot()
            }
          }
          const hasDownloadSource =
            Boolean(variant.downloadURL) || Boolean(variant.shards && variant.shards.length > 0)
          if (variant.isCustom || !hasDownloadSource) {
            return {
              ok: false,
              error: "Custom GGUF variants must be imported from a local file.",
              snapshot: buildEnrichedSnapshot()
            }
          }
          if (psionic.store.isBusy()) {
            return {
              ok: false,
              error: "A local model download or verification is already in progress.",
              snapshot: buildEnrichedSnapshot()
            }
          }
          const hw = psionic.getLastHardwareReport()
          if (hw) {
            const policy = evaluateHardwarePolicy(hw, variant)
            if (!policy.supported) {
              return { ok: false, error: policy.reason, snapshot: buildEnrichedSnapshot() }
            }
          }
          if (deps.getPrefs().localModelQwen4VariantId !== variant.id) {
            const nextPrefs = deps.savePrefs({
              localModelQwen4VariantId: variant.id
            } as Partial<DesktopPrefs>)
            deps.broadcastPrefs?.(nextPrefs)
          }
          void psionic
            .download(variant.id)
            .then(() => {
              deps.logInfo?.(`Downloaded and verified Qwen4 variant ${variant.id}`)
              inner.broadcastNow()
            })
            .catch((err: unknown) => {
              const msg = err instanceof Error ? err.message : String(err)
              if (!/paused|canceled/i.test(msg)) {
                deps.logWarn?.(`Qwen4 download failed for ${variant.id}: ${msg}`)
              }
              inner.broadcastNow()
            })
          const snapshot = buildEnrichedSnapshot()
          inner.broadcastNow()
          return { ok: true, started: true, variantId: variant.id, snapshot }
        }
      }

      if (method === "localModelDelete") {
        const requestedId =
          typeof params["variantId"] === "string" ? params["variantId"].trim() : ""
        if (requestedId.length > 0 && isQwen4VariantId(requestedId)) {
          try {
            await psionic.store.deleteVariant(requestedId, {
              isTurnActive: deps.isTurnActive,
              stopServer: async () => {
                await qwen4Local?.dispose()
              }
            })
            const snapshot = buildEnrichedSnapshot()
            inner.broadcastNow()
            return { ok: true, snapshot }
          } catch (err) {
            const snapshot = buildEnrichedSnapshot()
            inner.broadcastNow()
            return {
              ok: false,
              error: err instanceof Error ? err.message : String(err),
              snapshot
            }
          }
        }
      }

      if (method === "localModelImportGguf") {
        const customVariantId =
          typeof params["customVariantId"] === "string" && params["customVariantId"].trim().length > 0
            ? params["customVariantId"].trim()
            : undefined
        const verifyOnActivate = params["verifyOnActivate"] === true
        const activateAfterImport = params["activate"] === true || verifyOnActivate

        if (customVariantId && isQwen4VariantId(customVariantId)) {
          await inner.ensureProbed()
          const filePath = await deps.pickGgufFile()
          if (!filePath) {
            return { ok: false, canceled: true, snapshot: buildEnrichedSnapshot() }
          }
          try {
            const manifest = await psionic.importCustomModel(filePath, customVariantId)
            const nextPrefs = deps.savePrefs({
              localModelQwen4VariantId: manifest.model_id
            } as Partial<DesktopPrefs>)
            deps.broadcastPrefs?.(nextPrefs)
            if (activateAfterImport && qwen4Local) {
              try {
                await qwen4Local.restartServerBaseUrl()
                if (verifyOnActivate) {
                  const receipt = await runQualifyAndPersist({ variantId: manifest.model_id })
                  if (!receipt.mandatoryPassed) {
                    throw new Error(
                      `Imported model failed qualification (${receipt.failureCode ?? "mandatory_probe_failed"}).`
                    )
                  }
                } else {
                  recordVerifiedSelection(manifest.model_id)
                  rollbackNotice = null
                }
              } catch (actErr) {
                const reason = actErr instanceof Error ? actErr.message : String(actErr)
                const rb = await rollbackToLastVerifiedSelection(manifest.model_id, reason)
                const snapshot = buildEnrichedSnapshot()
                inner.broadcastNow()
                return {
                  ok: false,
                  rolledBack: rb !== null,
                  ...(rb ? { rollbackNotice: rb.rollbackNotice, prefs: rb.prefs } : {}),
                  error: reason,
                  snapshot
                }
              }
            }
            const snapshot = buildEnrichedSnapshot()
            inner.broadcastNow()
            return { ok: true, manifest, snapshot, prefs: deps.getPrefs() }
          } catch (err) {
            const snapshot = buildEnrichedSnapshot()
            inner.broadcastNow()
            return {
              ok: false,
              error: err instanceof Error ? err.message : String(err),
              snapshot
            }
          }
        }
        // Also support auto-detected Qwen4 custom GGUF when customVariantId is omitted.
        if (getCatalogQwen4Variants().length > 0) {
          await inner.ensureProbed()
          const filePath = await deps.pickGgufFile()
          if (!filePath) {
            return { ok: false, canceled: true, snapshot: buildEnrichedSnapshot() }
          }
          try {
            const manifest = await psionic.importCustomModel(filePath)
            const importedQwen4 = isQwen4VariantId(manifest.model_id)
            const nextPrefs = importedQwen4
              ? deps.savePrefs({
                  localModelQwen4VariantId: manifest.model_id
                } as Partial<DesktopPrefs>)
              : (() => {
                  psionic.setActiveVariantId(INKLING_2_MINI_CUSTOM.id)
                  return deps.savePrefs({ localModelVariantId: INKLING_2_MINI_CUSTOM.id })
                })()
            deps.broadcastPrefs?.(nextPrefs)
            if (activateAfterImport && importedQwen4 && qwen4Local) {
              try {
                await qwen4Local.restartServerBaseUrl()
                if (verifyOnActivate) {
                  const receipt = await runQualifyAndPersist({ variantId: manifest.model_id })
                  if (!receipt.mandatoryPassed) {
                    throw new Error(
                      `Imported model failed qualification (${receipt.failureCode ?? "mandatory_probe_failed"}).`
                    )
                  }
                } else {
                  recordVerifiedSelection(manifest.model_id)
                  rollbackNotice = null
                }
              } catch (actErr) {
                const reason = actErr instanceof Error ? actErr.message : String(actErr)
                const rb = await rollbackToLastVerifiedSelection(manifest.model_id, reason)
                const snapshot = buildEnrichedSnapshot()
                inner.broadcastNow()
                return {
                  ok: false,
                  rolledBack: rb !== null,
                  ...(rb ? { rollbackNotice: rb.rollbackNotice, prefs: rb.prefs } : {}),
                  error: reason,
                  snapshot
                }
              }
            }
            const snapshot = buildEnrichedSnapshot()
            inner.broadcastNow()
            return { ok: true, manifest, snapshot, prefs: deps.getPrefs() }
          } catch (err) {
            const snapshot = buildEnrichedSnapshot()
            inner.broadcastNow()
            return {
              ok: false,
              error: err instanceof Error ? err.message : String(err),
              snapshot
            }
          }
        }
      }

      if (method === "localModelDownloadCompanion") {
        await inner.ensureProbed()
        const validated = validateLocalModelCompanionParams(params)
        if (!validated.ok) {
          return { ok: false, error: validated.error, snapshot: buildEnrichedSnapshot() }
        }
        const { companionId } = validated.value
        const hw = psionic.getLastHardwareReport()
        const activeQwen4 = getVariantById(
          resolveActiveQwen4VariantId() ?? "qwen4-35b-a3b-q4km",
          psionic.getCatalog()
        )
        if (hw && activeQwen4) {
          const policy = evaluateHardwarePolicy(hw, activeQwen4)
          if (!policy.supported) {
            return { ok: false, error: policy.reason, snapshot: buildEnrichedSnapshot() }
          }
        }
        if (psionic.store.isBusy()) {
          return {
            ok: false,
            error: "A local model download or verification is already in progress.",
            snapshot: buildEnrichedSnapshot()
          }
        }
        const prefPatch: Partial<DesktopPrefs> =
          companionId === "qwen4-mtp-q4km"
            ? { localModelQwen4MtpEnabled: true }
            : { localModelQwen4VisionEnabled: true }
        const nextPrefs = deps.savePrefs(prefPatch)
        deps.broadcastPrefs?.(nextPrefs)

        void psionic
          .downloadCompanion(companionId)
          .then(async () => {
            deps.logInfo?.(`Downloaded and verified Qwen4 companion ${companionId}`)
            await restartQwen4IfRunning()
            inner.broadcastNow()
          })
          .catch((err: unknown) => {
            const msg = err instanceof Error ? err.message : String(err)
            if (!/paused|canceled/i.test(msg)) {
              deps.logWarn?.(`Qwen4 companion download failed (${companionId}): ${msg}`)
            }
            inner.broadcastNow()
          })

        const snapshot = buildEnrichedSnapshot()
        inner.broadcastNow()
        return { ok: true, started: true, companionId, snapshot, prefs: nextPrefs }
      }

      if (method === "localModelVerifyCompanion") {
        await inner.ensureProbed()
        const validated = validateLocalModelCompanionParams(params)
        if (!validated.ok) {
          return { ok: false, error: validated.error, snapshot: buildEnrichedSnapshot() }
        }
        try {
          const manifest = await psionic.verifyCompanion(validated.value.companionId)
          const snapshot = buildEnrichedSnapshot()
          inner.broadcastNow()
          return { ok: true, manifest, snapshot }
        } catch (err) {
          const snapshot = buildEnrichedSnapshot()
          inner.broadcastNow()
          return {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
            snapshot
          }
        }
      }

      if (method === "localModelDeleteCompanion") {
        const validated = validateLocalModelCompanionParams(params)
        if (!validated.ok) {
          return { ok: false, error: validated.error, snapshot: buildEnrichedSnapshot() }
        }
        try {
          await psionic.deleteCompanion(validated.value.companionId, {
            isTurnActive: deps.isTurnActive,
            stopServer: async () => {
              await restartQwen4IfRunning()
            }
          })
          const snapshot = buildEnrichedSnapshot()
          inner.broadcastNow()
          return { ok: true, snapshot }
        } catch (err) {
          const snapshot = buildEnrichedSnapshot()
          inner.broadcastNow()
          return {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
            snapshot
          }
        }
      }

      if (method === "localModelToggleCompanion") {
        await inner.ensureProbed()
        const validated = validateLocalModelCompanionParams(params)
        if (!validated.ok) {
          return { ok: false, error: validated.error, snapshot: buildEnrichedSnapshot() }
        }
        const { companionId } = validated.value
        const enabled = validated.value.enabled === true
        const autoDownload = validated.value.autoDownload !== false
        const prevPrefs = deps.getPrefs()
        const prefPatch: Partial<DesktopPrefs> =
          companionId === "qwen4-mtp-q4km"
            ? { localModelQwen4MtpEnabled: enabled }
            : { localModelQwen4VisionEnabled: enabled }
        const nextPrefs = deps.savePrefs(prefPatch)
        deps.broadcastPrefs?.(nextPrefs)

        const status =
          companionId === "qwen4-mtp-q4km"
            ? psionic.getQwen4MtpStatus()
            : psionic.getQwen4MmprojStatus()
        const resolvedPaths = qwen4Local?.resolvePaths()
        const alreadyPresent =
          status.installed ||
          (companionId === "qwen4-mtp-q4km"
            ? Boolean(resolvedPaths?.mtpPresent)
            : Boolean(resolvedPaths?.mmprojPresent))

        if (enabled && !alreadyPresent && autoDownload) {
          const hw = psionic.getLastHardwareReport()
          const activeQwen4 = getVariantById(
            resolveActiveQwen4VariantId() ?? "qwen4-35b-a3b-q4km",
            psionic.getCatalog()
          )
          if (hw && activeQwen4) {
            const policy = evaluateHardwarePolicy(hw, activeQwen4)
            if (!policy.supported) {
              const snapshot = buildEnrichedSnapshot()
              inner.broadcastNow()
              return { ok: false, error: policy.reason, snapshot, prefs: nextPrefs }
            }
          }
          if (!psionic.store.isBusy()) {
            void psionic
              .downloadCompanion(companionId)
              .then(async () => {
                deps.logInfo?.(`Downloaded and verified Qwen4 companion ${companionId}`)
                await restartQwen4IfRunning()
                inner.broadcastNow()
              })
              .catch((err: unknown) => {
                const msg = err instanceof Error ? err.message : String(err)
                if (!/paused|canceled/i.test(msg)) {
                  deps.logWarn?.(`Qwen4 companion download failed (${companionId}): ${msg}`)
                }
                inner.broadcastNow()
              })
          }
        } else {
          const prevEnabled =
            companionId === "qwen4-mtp-q4km"
              ? prevPrefs.localModelQwen4MtpEnabled
              : prevPrefs.localModelQwen4VisionEnabled
          if (prevEnabled !== enabled) {
            await restartQwen4IfRunning()
          }
        }

        const snapshot = buildEnrichedSnapshot()
        inner.broadcastNow()
        return { ok: true, snapshot, prefs: nextPrefs }
      }

      const swarmHandled = await swarmBridge.handleInvoke(method, params)
      if (swarmHandled !== null) {
        return swarmHandled
      }

      if (method === "localModelSetPiratefaceKey") {
        const parsed = validateLocalModelPiratefaceKeyParams(params)
        if (!parsed.ok) {
          return { ok: false, error: parsed.error, snapshot: buildEnrichedSnapshot() }
        }
        if (!deps.piratefaceSecretStorage) {
          return {
            ok: false,
            error: "No secret storage configured to persist PirateFace key.",
            snapshot: buildEnrichedSnapshot()
          }
        }
        await deps.piratefaceSecretStorage.save(parsed.value.key)
        await swarmBridge.refreshCachedPiratefaceKey()
        swarmSeedManager?.refreshConfig()
        const snapshot = buildEnrichedSnapshot()
        inner.broadcastNow()
        return { ok: true, snapshot }
      }

      if (method === "localModelClearPiratefaceKey") {
        if (deps.piratefaceSecretStorage) {
          await deps.piratefaceSecretStorage.clear()
        }
        await swarmBridge.refreshCachedPiratefaceKey()
        swarmSeedManager?.refreshConfig()
        const snapshot = buildEnrichedSnapshot()
        inner.broadcastNow()
        return { ok: true, snapshot }
      }

      const res = await inner.handleInvoke(method, params)
      if (!res || typeof res !== "object") return res
      if ("snapshot" in res && res["snapshot"] && typeof res["snapshot"] === "object") {
        const enriched = enrichSnapshot(res["snapshot"] as LocalModelSnapshot)
        return { ...res, snapshot: enriched }
      }
      return res
    },
    dispose: async () => {
      clearBootstrapSettleTimer()
      psionic.off("download-progress", onProgress)
      psionic.off("status-change", onIdleCheck)
      psionic.off("companion-change", onIdleCheck)
      swarmSeedManager?.off("change", onSwarmChange)
      await swarmBridge.stopTransfers()
      await swarmSeedManager?.stop()
      await inner.dispose()
    }
  }
}
