// Firm reason: 6 (Desktop LocalModelController adapter layering PLE-aware hardware admission, Qwen4 variants, & MTP/Vision companions onto @openagentsinc/agent #14325 #14337 #14339).
import {
  createLocalModelController as createAgentLocalModelController,
  type LocalModelController as AgentLocalModelController,
  type LocalModelControllerDeps as AgentLocalModelControllerDeps,
  type LocalModelPrefsSlice
} from "@openagentsinc/agent/sidecars/localModelController.ts"
import { isPsionicQwen4ModelId } from "@openagentsinc/agent"
import type {
  LocalModelCompanionSnapshot,
  LocalModelDownloadSnapshot,
  LocalModelQwen4ServerSnapshot,
  LocalModelQwen4Snapshot,
  LocalModelSnapshot,
  Qwen4CompanionId
} from "@openagentsinc/shared/electron-bridge.ts"
import { validateLocalModelCompanionParams } from "../../shared/ipc.ts"
import type { DesktopPrefs } from "../storage.ts"
import {
  INKLING_2_MINI_CUSTOM,
  QWEN4_MMPROJ_BF16_COMPANION,
  QWEN4_MTP_Q4KM_COMPANION,
  evaluateHardwarePolicy,
  getVariantById,
  maxAllowedQwen4ContextTokens,
  recommendQwen4ContextTokens,
  resolveVariantModelFamily,
  selectDefaultQwen4Variant,
  type PsionicCompanionStatus,
  type PsionicDownloadProgress,
  type PsionicLocalModelManager,
  type PsionicModelVariant,
  type Qwen4LocalSupervisor
} from "./index.ts"

export type { LocalModelPrefsSlice }

export interface LocalModelControllerDeps
  extends Omit<AgentLocalModelControllerDeps<DesktopPrefs>, "psionic"> {
  readonly psionic: PsionicLocalModelManager
  readonly qwen4Local?: Qwen4LocalSupervisor | undefined
}

export type LocalModelController = AgentLocalModelController<DesktopPrefs>

function toCompanionSnapshot(input: {
  readonly id: Qwen4CompanionId
  readonly name: string
  readonly status: PsionicCompanionStatus
  readonly diskPresent: boolean
  readonly enabled: boolean
  readonly active: boolean
}): LocalModelCompanionSnapshot {
  const installed = input.status.installed || input.diskPresent
  const state =
    input.status.state === "not_installed" && installed ? "ready" : input.status.state
  return {
    id: input.id,
    name: input.name,
    enabled: input.enabled,
    installed,
    active: input.active,
    state,
    fileName: input.status.fileName,
    expectedBytes: input.status.expectedBytes,
    downloadedBytes: installed && input.status.downloadedBytes === 0
      ? input.status.expectedBytes
      : input.status.downloadedBytes,
    verifyPct: installed && input.status.verifyPct === 0 ? 100 : input.status.verifyPct,
    sha256: input.status.sha256,
    description: input.status.description,
    error: input.status.error
  }
}

function buildCompanionDownloadSnapshot(
  status: PsionicCompanionStatus,
  lastProgress: PsionicDownloadProgress | null
): LocalModelDownloadSnapshot | null {
  if (status.state === "downloading" || status.state === "verifying") {
    const prog = lastProgress && lastProgress.variantId === status.id ? lastProgress : null
    const downloadedBytes = prog ? prog.downloadedBytes : status.downloadedBytes
    const totalBytes = prog ? prog.totalBytes : status.expectedBytes
    const pct =
      status.state === "verifying"
        ? (prog?.verifyPct ?? status.verifyPct)
        : totalBytes > 0
          ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100))
          : 0
    return {
      active: true,
      variantId: status.id,
      phase: status.state === "verifying" ? "verifying" : "downloading",
      downloadedBytes,
      totalBytes,
      pct,
      bytesPerSec: prog?.bytesPerSec ?? 0,
      etaSeconds: prog?.etaSeconds ?? null,
      verifyPct: prog?.verifyPct ?? status.verifyPct
    }
  }
  if (status.state === "paused") {
    const pct =
      status.expectedBytes > 0
        ? Math.min(100, Math.round((status.downloadedBytes / status.expectedBytes) * 100))
        : 0
    return {
      active: false,
      variantId: status.id,
      phase: "paused",
      downloadedBytes: status.downloadedBytes,
      totalBytes: status.expectedBytes,
      pct,
      bytesPerSec: 0,
      etaSeconds: null,
      verifyPct: status.verifyPct
    }
  }
  return null
}

export function createLocalModelController(deps: LocalModelControllerDeps): LocalModelController {
  const { psionic, qwen4Local } = deps
  let lastProgress: PsionicDownloadProgress | null = null

  const onProgress = (progress: PsionicDownloadProgress): void => {
    lastProgress = progress
  }
  const onIdleCheck = (): void => {
    if (!psionic.store.isBusy()) {
      lastProgress = null
    }
  }
  psionic.on("download-progress", onProgress)
  psionic.on("status-change", onIdleCheck)
  psionic.on("companion-change", onIdleCheck)

  const getCatalogQwen4Variants = (): ReadonlyArray<PsionicModelVariant> =>
    psionic.getCatalog().filter((v) => resolveVariantModelFamily(v) === "qwen4-35b-a3b")

  const isQwen4VariantId = (variantId: string): boolean => {
    const found = getVariantById(variantId, psionic.getCatalog())
    if (found) return resolveVariantModelFamily(found) === "qwen4-35b-a3b"
    return variantId.startsWith("qwen4-")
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
    const hwReport = psionic.getLastHardwareReport()
    const catalog = psionic.getCatalog()
    const qwen4Catalog = getCatalogQwen4Variants()
    const resolvedPaths = qwen4Local?.resolvePaths() ?? null

    const variants = raw.variants.map((vSnap) => {
      const variant = getVariantById(vSnap.id, catalog)
      if (!variant) return vSnap
      const family = resolveVariantModelFamily(variant)
      const policy = hwReport ? evaluateHardwarePolicy(hwReport, variant) : null
      const diskRecognized =
        family === "qwen4-35b-a3b" &&
        !vSnap.installed &&
        vSnap.state === "not_installed" &&
        resolvedPaths !== null &&
        resolvedPaths.modelPath !== null &&
        resolvedPaths.variantId === variant.id
      return {
        ...vSnap,
        modelFamily: family,
        ...(variant.gpuResidentBytes !== undefined
          ? { gpuResidentBytes: variant.gpuResidentBytes }
          : {}),
        ...(variant.pleMmapBytes !== undefined ? { pleMmapBytes: variant.pleMmapBytes } : {}),
        ...(variant.shards ? { shardCount: variant.shards.length } : {}),
        ...(policy
          ? {
              supportedOnHardware: policy.supported,
              hardwareReason: policy.reason
            }
          : {}),
        ...(diskRecognized
          ? {
              installed: true,
              state: "ready" as const,
              verifyPct: 100
            }
          : {})
      }
    })

    const effectiveContextTokens = psionic.getActiveContextTokens(raw.activeVariantId)
    const activeQwen4Id = resolveActiveQwen4VariantId()

    let download = raw.download
    let qwen4: LocalModelQwen4Snapshot | undefined
    if (activeQwen4Id !== null && qwen4Catalog.length > 0) {
      const prefs = deps.getPrefs()
      const mtpStatus = psionic.getQwen4MtpStatus()
      const mmprojStatus = psionic.getQwen4MmprojStatus()
      if (download.phase === "idle") {
        download =
          buildCompanionDownloadSnapshot(mtpStatus, lastProgress) ??
          buildCompanionDownloadSnapshot(mmprojStatus, lastProgress) ??
          download
      }

      const activeQwen4Snap = variants.find((v) => v.id === activeQwen4Id) ?? null
      const activeQwen4Variant = getVariantById(activeQwen4Id, catalog)
      const qwen4Policy =
        hwReport && activeQwen4Variant ? evaluateHardwarePolicy(hwReport, activeQwen4Variant) : null
      const backend = resolvedPaths?.backend ?? raw.hardware.backend
      const systemRamGB = hwReport?.systemRamGB ?? raw.hardware.systemRamGB
      const gpuVramTotalGB = hwReport?.gpuVramTotalGB ?? raw.hardware.gpuVramTotalGB
      const qwen4Supported =
        (resolvedPaths ? resolvedPaths.supported : raw.hardware.supported) &&
        (qwen4Policy ? qwen4Policy.supported : raw.hardware.supported)
      const recommendedCtx =
        qwen4Policy?.recommendedCtx ??
        recommendQwen4ContextTokens(backend, systemRamGB, gpuVramTotalGB)
      const maxContextTokens = maxAllowedQwen4ContextTokens(
        backend,
        systemRamGB,
        gpuVramTotalGB,
        resolvedPaths ? resolvedPaths.supported : raw.hardware.supported
      )
      const rawQwen4CtxOverride = prefs.localModelQwen4ContextTokens ?? 0
      const qwen4EffectiveCtx =
        rawQwen4CtxOverride > 0
          ? Math.max(4096, Math.min(maxContextTokens, Math.round(rawQwen4CtxOverride)))
          : recommendedCtx

      const binaryAvailable = qwen4Local
        ? Boolean(resolvedPaths?.binaryPath && resolvedPaths?.kernelsPath)
        : raw.hardware.binaryAvailable
      const weightsInstalled = Boolean(
        activeQwen4Snap?.installed ||
          (resolvedPaths?.modelPath !== null && resolvedPaths?.modelPath !== undefined)
      )
      const qwen4Installed = Boolean(
        (resolvedPaths ? resolvedPaths.supported : raw.hardware.supported) &&
          binaryAvailable &&
          weightsInstalled
      )

      const mtpEnabled = prefs.localModelQwen4MtpEnabled !== false
      const mmprojEnabled = prefs.localModelQwen4VisionEnabled !== false
      const mtpDiskPresent = Boolean(resolvedPaths?.mtpPresent)
      const mmprojDiskPresent = Boolean(resolvedPaths?.mmprojPresent)
      const mtpInstalled = mtpStatus.installed || mtpDiskPresent
      const mmprojInstalled = mmprojStatus.installed || mmprojDiskPresent

      const rawSrv = qwen4Local?.getServerSnapshot()
      const mtpActive = Boolean(
        qwen4Installed &&
          mtpEnabled &&
          mtpInstalled &&
          (rawSrv?.state === "ready" ? rawSrv.mtpActive : true)
      )
      const visionReady = Boolean(
        qwen4Installed &&
          mmprojEnabled &&
          mmprojInstalled &&
          (rawSrv?.state === "ready" ? rawSrv.visionReady : true)
      )

      const server: LocalModelQwen4ServerSnapshot = rawSrv
        ? {
            ...rawSrv,
            mtpActive,
            visionReady
          }
        : {
            state: "idle",
            port: null,
            baseUrl: null,
            engine: null,
            ctx: null,
            modelFile: null,
            mtpActive,
            visionReady,
            error: null
          }

      qwen4 = {
        supported: qwen4Supported,
        binaryAvailable,
        activeVariantId: activeQwen4Id,
        selectedVariantId: prefs.localModelQwen4VariantId ?? "",
        contextTokens: rawQwen4CtxOverride,
        effectiveContextTokens: qwen4EffectiveCtx,
        recommendedCtx,
        maxContextTokens,
        installed: qwen4Installed,
        mtp: toCompanionSnapshot({
          id: "qwen4-mtp-q4km",
          name: QWEN4_MTP_Q4KM_COMPANION.name,
          status: mtpStatus,
          diskPresent: mtpDiskPresent,
          enabled: mtpEnabled,
          active: mtpActive
        }),
        mmproj: toCompanionSnapshot({
          id: "qwen4-mmproj-bf16",
          name: QWEN4_MMPROJ_BF16_COMPANION.name,
          status: mmprojStatus,
          diskPresent: mmprojDiskPresent,
          enabled: mmprojEnabled,
          active: visionReady
        }),
        server
      }
    }

    return {
      ...raw,
      effectiveContextTokens,
      variants,
      download,
      verifyPct: download.verifyPct,
      ...(qwen4 !== undefined ? { qwen4 } : {})
    }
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

  qwen4Local?.onStartupStatusChange?.(() => {
    inner.broadcastNow()
  })

  const prewarmIfConfigured = (): void => {
    const current = deps.getPrefs()
    if (
      qwen4Local &&
      isPsionicQwen4ModelId(current.selectedModel) &&
      current.localModelPrewarm !== false
    ) {
      if (qwen4Local.resolvePaths().installed) {
        const srv = qwen4Local.getServerSnapshot()
        if (srv.state !== "ready" && srv.state !== "starting") {
          deps.logInfo?.("Prewarming Psionic Qwen4 35B-A3B local server")
          void Promise.resolve()
            .then(async () => {
              if (psionic.getSupervisorSnapshot().state !== "idle") {
                await psionic.stopServer().catch(() => undefined)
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

  return {
    ...inner,
    getEffectiveContextTokens: () => psionic.getActiveContextTokens(inner.resolveActiveVariantId()),
    getModelDisplayName: () => {
      const variant = getVariantById(inner.resolveActiveVariantId(), psionic.getCatalog())
      if (!variant) return "Inkling 2 Mini (Local)"
      if (resolveVariantModelFamily(variant) === "qwen4-35b-a3b") {
        return `Qwen4 35B-A3B (Local · ${variant.quantization})`
      }
      return `Inkling 2 Mini (Local · ${variant.quantization})`
    },
    hasAnyInstalledVariant: () =>
      inner.hasAnyInstalledVariant() || Boolean(qwen4Local?.resolvePaths().installed),
    buildSnapshot: buildEnrichedSnapshot,
    getSnapshotAsync: async () => enrichSnapshot(await inner.getSnapshotAsync()),
    prewarmIfConfigured,
    probeAndPrewarmIfConfigured,
    handlePrefsChanged: (prev, next) => {
      inner.handlePrefsChanged(prev, next)
      if (
        prev.selectedModel !== next.selectedModel &&
        isPsionicQwen4ModelId(next.selectedModel) &&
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
          if (prevQwen4Id !== found.id && qwen4Local) {
            const srv = qwen4Local.getServerSnapshot()
            if (srv.state === "ready" || srv.state === "starting") {
              if (psionic.store.isInstalled(found.id)) {
                await restartQwen4IfRunning()
              } else {
                await qwen4Local.dispose().catch(() => undefined)
              }
            }
          }
          const snapshot = buildEnrichedSnapshot()
          inner.broadcastNow()
          return { ok: true, snapshot, prefs: nextPrefs }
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
            const snapshot = buildEnrichedSnapshot()
            inner.broadcastNow()
            return { ok: true, manifest, snapshot, prefs: nextPrefs }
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
            const nextPrefs = isQwen4VariantId(manifest.model_id)
              ? deps.savePrefs({
                  localModelQwen4VariantId: manifest.model_id
                } as Partial<DesktopPrefs>)
              : (() => {
                  psionic.setActiveVariantId(INKLING_2_MINI_CUSTOM.id)
                  return deps.savePrefs({ localModelVariantId: INKLING_2_MINI_CUSTOM.id })
                })()
            deps.broadcastPrefs?.(nextPrefs)
            const snapshot = buildEnrichedSnapshot()
            inner.broadcastNow()
            return { ok: true, manifest, snapshot, prefs: nextPrefs }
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

      const res = await inner.handleInvoke(method, params)
      if (!res || typeof res !== "object") return res
      if ("snapshot" in res && res["snapshot"] && typeof res["snapshot"] === "object") {
        const enriched = enrichSnapshot(res["snapshot"] as LocalModelSnapshot)
        return { ...res, snapshot: enriched }
      }
      return res
    },
    dispose: async () => {
      psionic.off("download-progress", onProgress)
      psionic.off("status-change", onIdleCheck)
      psionic.off("companion-change", onIdleCheck)
      await inner.dispose()
    }
  }
}
