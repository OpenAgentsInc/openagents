// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
import fs from "node:fs"
import type {
  LocalModelDownloadSnapshot,
  LocalModelHardwareSnapshot,
  LocalModelReasoningEffort,
  LocalModelSnapshot,
  LocalModelTelemetrySnapshot,
  LocalModelVariantSnapshot
} from "@openagentsinc/shared/desktop-host-bridge.ts"
import type { LocalPsionicEndpointInfo } from "@openagentsinc/shared/hybrid-offload.ts"
import { isLocalModelSelection } from "../providers/byokDesktopHelpers.ts"
import type { PsionicTurnTelemetry } from "../psionicProviderPlugin.ts"
import {
  INKLING_2_MINI_CUSTOM,
  PsionicLocalModelManager,
  evaluateHardwarePolicy,
  getVariantById,
  readLogTail,
  selectDefaultVariant,
  type PsionicDownloadProgress,
  type PsionicHardwareProbeResult
} from "./psionicManager.ts"

export interface LocalModelPrefsSlice {
  readonly selectedModel: string
  readonly localModelVariantId: string
  readonly localModelContextTokens: number
  readonly localModelReasoningEffort: LocalModelReasoningEffort
  readonly localModelPrewarm: boolean
  readonly localModelDsparkEnabled: boolean
}

export interface LocalModelControllerDeps<
  TPrefs extends LocalModelPrefsSlice = LocalModelPrefsSlice
> {
  readonly psionic: PsionicLocalModelManager
  readonly getPrefs: () => TPrefs
  readonly savePrefs: (patch: Partial<LocalModelPrefsSlice>) => TPrefs
  readonly isTurnActive: () => boolean
  readonly broadcastLocalModel: (snapshot: LocalModelSnapshot) => void
  readonly broadcastPrefs?: ((prefs: TPrefs) => void) | undefined
  readonly pickGgufFile: () => Promise<string | null>
  readonly revealDir: (dirPath: string) => boolean
  readonly openLog: (logPath: string) => Promise<boolean>
  readonly throttleMs?: number | undefined
  readonly logInfo?: ((message: string) => void) | undefined
  readonly logWarn?: ((message: string) => void) | undefined
}

export interface LocalModelController<
  TPrefs extends LocalModelPrefsSlice = LocalModelPrefsSlice
> {
  readonly resolveActiveVariantId: () => string
  readonly getEffectiveContextTokens: () => number
  readonly getModelDisplayName: () => string
  readonly isDsparkActive: () => boolean
  readonly hasAnyInstalledVariant: () => boolean
  readonly recordTelemetry: (telemetry: LocalModelTelemetrySnapshot | PsionicTurnTelemetry) => void
  readonly getLastTelemetry: () => LocalModelTelemetrySnapshot | null
  readonly getLocalPsionicEndpoint: () => LocalPsionicEndpointInfo | null
  readonly ensureServerBaseUrl: () => Promise<string>
  readonly restartServerBaseUrl: () => Promise<string>
  readonly ensureProbed: () => Promise<PsionicHardwareProbeResult | null>
  readonly buildSnapshot: () => LocalModelSnapshot
  readonly getSnapshotAsync: () => Promise<LocalModelSnapshot>
  readonly broadcastNow: () => void
  readonly probeAndPrewarmIfConfigured: () => Promise<void>
  readonly prewarmIfConfigured: () => void
  readonly handlePrefsChanged: (prev: TPrefs, next: TPrefs) => void
  readonly handleInvoke: (
    method: string,
    params: Record<string, unknown>
  ) => Promise<Record<string, unknown> | null>
  readonly getDiagnostics: () => Promise<Record<string, unknown>>
  readonly dispose: () => Promise<void>
}

export function createLocalModelController<
  TPrefs extends LocalModelPrefsSlice = LocalModelPrefsSlice
>(deps: LocalModelControllerDeps<TPrefs>): LocalModelController<TPrefs> {
  const { psionic } = deps
  const throttleMs = deps.throttleMs ?? 250

  let lastProbe: PsionicHardwareProbeResult | null = null
  let probeInFlight: Promise<PsionicHardwareProbeResult | null> | null = null
  let lastProgress: PsionicDownloadProgress | null = null
  let lastTelemetry: LocalModelTelemetrySnapshot | null = null
  let hfTokenConfigured = false
  let lastBroadcastAt = 0
  let throttleTimer: ReturnType<typeof setTimeout> | null = null
  let disposed = false

  const resolveActiveVariantId = (): string => {
    const configured = deps.getPrefs().localModelVariantId.trim()
    if (configured.length > 0 && getVariantById(configured, psionic.getCatalog())) {
      return configured
    }
    if (lastProbe && getVariantById(lastProbe.recommendedVariant.id, psionic.getCatalog())) {
      return lastProbe.recommendedVariant.id
    }
    return psionic.getActiveVariantId()
  }

  const getEffectiveContextTokens = (): number => {
    const activeId = resolveActiveVariantId()
    const override = deps.getPrefs().localModelContextTokens
    if (Number.isFinite(override) && override > 0) {
      return Math.max(4096, Math.min(65536, Math.round(override)))
    }
    const hw = lastProbe?.report ?? psionic.getLastHardwareReport()
    if (hw) {
      const variant = getVariantById(activeId, psionic.getCatalog())
      return evaluateHardwarePolicy(hw, variant).recommendedCtx
    }
    return 32768
  }

  const getModelDisplayName = (): string => {
    const activeId = resolveActiveVariantId()
    const variant = getVariantById(activeId, psionic.getCatalog())
    if (!variant) return "Inkling 2 Mini (Local)"
    return `Inkling 2 Mini (Local · ${variant.quantization})`
  }

  const buildHardwareSnapshot = (): LocalModelHardwareSnapshot => {
    const report = lastProbe?.report ?? psionic.getLastHardwareReport()
    if (!report) {
      return {
        probed: false,
        supported: false,
        verdict: "LM_HW_NO_GPU",
        reason: "Checking local GPU and memory capabilities…",
        backend: "none",
        deviceName: "",
        unifiedMemory: false,
        systemRamGB: 0,
        gpuVramTotalGB: 0,
        appleFamily: 0,
        smMajor: 0,
        smMinor: 0,
        recommendedCtx: 32768,
        recommendedVariantId: psionic.getActiveVariantId(),
        freeDiskBytes: 0,
        binaryAvailable: false,
        probeError: null
      }
    }
    const policy = evaluateHardwarePolicy(report)
    const recommended =
      lastProbe?.recommendedVariant ??
      selectDefaultVariant({
        platform: report.platform,
        ramGB: report.systemRamGB,
        cudaVramGB: report.gpuVramTotalGB
      })
    return {
      probed: true,
      supported: policy.supported,
      verdict: policy.verdict,
      reason: policy.reason,
      backend: report.backend,
      deviceName: report.deviceName,
      unifiedMemory: report.unifiedMemory,
      systemRamGB: report.systemRamGB,
      gpuVramTotalGB: report.gpuVramTotalGB,
      appleFamily: report.appleFamily,
      smMajor: report.smMajor,
      smMinor: report.smMinor,
      recommendedCtx: policy.recommendedCtx,
      recommendedVariantId: recommended.id,
      freeDiskBytes: report.freeDiskBytes,
      binaryAvailable: report.binaryPath !== null,
      probeError: report.probeError
    }
  }

  const buildSnapshot = (): LocalModelSnapshot => {
    const currentPrefs = deps.getPrefs()
    const activeVariantId = resolveActiveVariantId()
    const hardware = buildHardwareSnapshot()
    const hwReport = lastProbe?.report ?? psionic.getLastHardwareReport()

    const variants: Array<LocalModelVariantSnapshot> = psionic.getCatalog().map((variant) => {
      const status = psionic.getStatus(variant.id)
      const variantPolicy = hwReport ? evaluateHardwarePolicy(hwReport, variant) : null
      return {
        id: variant.id,
        name: variant.name,
        shortLabel: variant.shortLabel,
        quantization: variant.quantization,
        fileName: variant.fileName,
        expectedBytes: variant.expectedBytes,
        minRamGB: variant.minRamGB,
        minVramGB: variant.minVramGB,
        isCustom: variant.isCustom,
        baseVariantId: variant.baseVariantId,
        requiresHFToken: variant.requiresHFToken,
        overlayKind: variant.overlayKind,
        state: status.state,
        installed: status.installed,
        supportedOnHardware: variantPolicy ? variantPolicy.supported : false,
        hardwareReason: variantPolicy ? variantPolicy.reason : hardware.reason,
        downloadedBytes: status.downloadedBytes,
        totalBytes: status.totalBytes,
        verifyPct: status.verifyPct,
        error: status.error
      }
    })

    const activeDownloading = variants.find(
      (v) => v.state === "downloading" || v.state === "verifying"
    )
    const activePaused = variants.find((v) => v.state === "paused")
    const activeVariantSnap = variants.find((v) => v.id === activeVariantId) ?? variants[0] ?? null
    const dsparkStatus = psionic.getDsparkStatus()
    const dsparkDownloading =
      dsparkStatus.state === "downloading" || dsparkStatus.state === "verifying"
    const dsparkPaused = dsparkStatus.state === "paused"

    let download: LocalModelDownloadSnapshot
    if (activeDownloading) {
      const prog =
        lastProgress && lastProgress.variantId === activeDownloading.id ? lastProgress : null
      const downloadedBytes = prog ? prog.downloadedBytes : activeDownloading.downloadedBytes
      const totalBytes = prog ? prog.totalBytes : activeDownloading.totalBytes
      const pct =
        activeDownloading.state === "verifying"
          ? prog?.verifyPct ?? activeDownloading.verifyPct
          : totalBytes > 0
            ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100))
            : 0
      download = {
        active: true,
        variantId: activeDownloading.id,
        phase: activeDownloading.state === "verifying" ? "verifying" : "downloading",
        downloadedBytes,
        totalBytes,
        pct,
        bytesPerSec: prog?.bytesPerSec ?? 0,
        etaSeconds: prog?.etaSeconds ?? null,
        verifyPct: prog?.verifyPct ?? activeDownloading.verifyPct
      }
    } else if (dsparkDownloading) {
      const prog = lastProgress && lastProgress.variantId === dsparkStatus.id ? lastProgress : null
      const downloadedBytes = prog ? prog.downloadedBytes : dsparkStatus.downloadedBytes
      const totalBytes = prog ? prog.totalBytes : dsparkStatus.expectedBytes
      const pct =
        dsparkStatus.state === "verifying"
          ? prog?.verifyPct ?? dsparkStatus.verifyPct
          : totalBytes > 0
            ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100))
            : 0
      download = {
        active: true,
        variantId: dsparkStatus.id,
        phase: dsparkStatus.state === "verifying" ? "verifying" : "downloading",
        downloadedBytes,
        totalBytes,
        pct,
        bytesPerSec: prog?.bytesPerSec ?? 0,
        etaSeconds: prog?.etaSeconds ?? null,
        verifyPct: prog?.verifyPct ?? dsparkStatus.verifyPct
      }
    } else if (activePaused) {
      const pct =
        activePaused.totalBytes > 0
          ? Math.min(100, Math.round((activePaused.downloadedBytes / activePaused.totalBytes) * 100))
          : 0
      download = {
        active: false,
        variantId: activePaused.id,
        phase: "paused",
        downloadedBytes: activePaused.downloadedBytes,
        totalBytes: activePaused.totalBytes,
        pct,
        bytesPerSec: 0,
        etaSeconds: null,
        verifyPct: activePaused.verifyPct
      }
    } else if (dsparkPaused) {
      const pct =
        dsparkStatus.expectedBytes > 0
          ? Math.min(
              100,
              Math.round((dsparkStatus.downloadedBytes / dsparkStatus.expectedBytes) * 100)
            )
          : 0
      download = {
        active: false,
        variantId: dsparkStatus.id,
        phase: "paused",
        downloadedBytes: dsparkStatus.downloadedBytes,
        totalBytes: dsparkStatus.expectedBytes,
        pct,
        bytesPerSec: 0,
        etaSeconds: null,
        verifyPct: dsparkStatus.verifyPct
      }
    } else {
      download = {
        active: false,
        variantId: null,
        phase: "idle",
        downloadedBytes: 0,
        totalBytes: 0,
        pct: 0,
        bytesPerSec: 0,
        etaSeconds: null,
        verifyPct: activeVariantSnap?.verifyPct ?? 0
      }
    }

    const sup = psionic.getSupervisorSnapshot()
    const dsparkActive = sup.state === "ready" && sup.dsparkActive && dsparkStatus.installed
    return {
      hardware,
      activeVariantId,
      selectedVariantId: currentPrefs.localModelVariantId,
      contextTokens: currentPrefs.localModelContextTokens,
      effectiveContextTokens: getEffectiveContextTokens(),
      reasoningEffort: currentPrefs.localModelReasoningEffort,
      prewarm: currentPrefs.localModelPrewarm,
      variants,
      download,
      verifyPct: download.verifyPct,
      dspark: {
        enabled: currentPrefs.localModelDsparkEnabled,
        installed: dsparkStatus.installed,
        active: dsparkActive,
        state: dsparkStatus.state,
        fileName: dsparkStatus.fileName,
        expectedBytes: dsparkStatus.expectedBytes,
        downloadedBytes: dsparkStatus.downloadedBytes,
        verifyPct: dsparkStatus.verifyPct,
        sha256: dsparkStatus.sha256,
        description: dsparkStatus.description,
        error: dsparkStatus.error
      },
      server: {
        state: sup.state,
        port: sup.port,
        baseUrl: sup.baseUrl,
        engine: sup.engine,
        ctx: sup.ctx,
        modelId: sup.modelId,
        modelFile: sup.modelFile,
        loraFile: sup.loraFile,
        dsparkActive,
        error: sup.error
      },
      telemetry: lastTelemetry,
      logPath: psionic.supervisor.logFilePath,
      modelsRootDir: psionic.store.rootDir,
      hfTokenConfigured
    }
  }

  const broadcastNow = (): void => {
    if (disposed) return
    if (throttleTimer !== null) {
      clearTimeout(throttleTimer)
      throttleTimer = null
    }
    lastBroadcastAt = Date.now()
    deps.broadcastLocalModel(buildSnapshot())
  }

  const broadcastThrottled = (): void => {
    if (disposed) return
    const elapsed = Date.now() - lastBroadcastAt
    if (elapsed >= throttleMs) {
      broadcastNow()
      return
    }
    if (throttleTimer === null) {
      throttleTimer = setTimeout(() => {
        throttleTimer = null
        if (!disposed) {
          lastBroadcastAt = Date.now()
          deps.broadcastLocalModel(buildSnapshot())
        }
      }, Math.max(10, throttleMs - elapsed))
    }
  }

  const onProgress = (progress: PsionicDownloadProgress): void => {
    lastProgress = progress
    broadcastThrottled()
  }

  const onStatusChange = (): void => {
    if (!psionic.store.isBusy()) {
      lastProgress = null
    }
    broadcastNow()
  }

  const onSupervisorState = (): void => {
    broadcastNow()
  }

  psionic.on("download-progress", onProgress)
  psionic.on("status-change", onStatusChange)
  psionic.on("companion-change", onStatusChange)
  psionic.on("supervisor-state", onSupervisorState)

  const isDsparkActive = (): boolean => {
    const sup = psionic.getSupervisorSnapshot()
    return sup.state === "ready" && sup.dsparkActive && psionic.store.hasCompanionFile()
  }

  const hasAnyInstalledVariant = (): boolean =>
    psionic.getCatalog().some((variant) => psionic.store.isInstalled(variant.id))

  const recordTelemetry = (telemetry: LocalModelTelemetrySnapshot | PsionicTurnTelemetry): void => {
    lastTelemetry = {
      decodeTokPerSec: telemetry.decodeTokPerSec,
      promptTokens: telemetry.promptTokens,
      cachedTokens: telemetry.cachedTokens,
      cacheHitRate: telemetry.cacheHitRate,
      completionTokens: telemetry.completionTokens,
      reasoningTokens: telemetry.reasoningTokens,
      prefillMs: telemetry.prefillMs,
      decodeMs: telemetry.decodeMs,
      elapsedMs: telemetry.elapsedMs,
      dsparkActive: telemetry.dsparkActive,
      costUsd: 0,
      atMs: telemetry.atMs
    }
    broadcastNow()
  }

  const getLastTelemetry = (): LocalModelTelemetrySnapshot | null => lastTelemetry

  const getLocalPsionicEndpoint = (): LocalPsionicEndpointInfo | null => {
    const sup = psionic.getSupervisorSnapshot()
    if (sup.state !== "ready" || !sup.baseUrl) return null
    const hw = buildHardwareSnapshot()
    return {
      baseUrl: sup.baseUrl,
      modelLabel: getModelDisplayName(),
      gpuLabel:
        hw.deviceName || (sup.engine === "psionic-cuda" ? "Psionic CUDA" : "Psionic Metal"),
      psionicLocalModels: true,
      desktopHostId: "electron-local"
    }
  }

  const ensureProbed = async (): Promise<PsionicHardwareProbeResult | null> => {
    if (lastProbe) return lastProbe
    if (probeInFlight) return probeInFlight
    probeInFlight = (async () => {
      try {
        const result = await psionic.probeHardware()
        lastProbe = result
        hfTokenConfigured = await psionic.hasHFToken().catch(() => false)
        const configured = deps.getPrefs().localModelVariantId.trim()
        if (!configured) {
          try {
            psionic.setActiveVariantId(result.recommendedVariant.id)
          } catch {
            // ignore if catalog overridden in tests
          }
        } else if (getVariantById(configured, psionic.getCatalog())) {
          psionic.setActiveVariantId(configured)
        }
        broadcastNow()
        return result
      } catch (err) {
        deps.logWarn?.(
          `Hardware probe failed: ${err instanceof Error ? err.message : String(err)}`
        )
        return null
      } finally {
        probeInFlight = null
      }
    })()
    return probeInFlight
  }

  const getSnapshotAsync = async (): Promise<LocalModelSnapshot> => {
    await ensureProbed()
    hfTokenConfigured = await psionic.hasHFToken().catch(() => false)
    return buildSnapshot()
  }

  const prewarmIfConfigured = (): void => {
    const current = deps.getPrefs()
    if (!isLocalModelSelection(current.selectedModel) || !current.localModelPrewarm) {
      return
    }
    const activeId = resolveActiveVariantId()
    if (!psionic.store.isInstalled(activeId)) {
      return
    }
    const hw = lastProbe?.report ?? psionic.getLastHardwareReport()
    const variant = getVariantById(activeId, psionic.getCatalog())
    if (hw && variant && !evaluateHardwarePolicy(hw, variant).supported) {
      return
    }
    deps.logInfo?.(`Prewarming Psionic local server for ${activeId}`)
    void psionic.prewarm(activeId)
  }

  const probeAndPrewarmIfConfigured = async (): Promise<void> => {
    await ensureProbed()
    prewarmIfConfigured()
  }

  const ensureServerBaseUrl = async (): Promise<string> => {
    await ensureProbed()
    const activeId = resolveActiveVariantId()
    const snap = await psionic.ensureServerReady(activeId)
    if (!snap.baseUrl) {
      throw new Error(snap.error ?? "Psionic local server failed to start.")
    }
    return `${snap.baseUrl}/v1`
  }

  const restartServerBaseUrl = async (): Promise<string> => {
    await ensureProbed()
    const activeId = resolveActiveVariantId()
    const snap = await psionic.restartForVariant(activeId)
    if (!snap.baseUrl) {
      throw new Error(snap.error ?? "Psionic local server failed to restart.")
    }
    return `${snap.baseUrl}/v1`
  }

  const handlePrefsChanged = (prev: TPrefs, next: TPrefs): void => {
    const localPrefsChanged =
      prev.localModelVariantId !== next.localModelVariantId ||
      prev.localModelContextTokens !== next.localModelContextTokens ||
      prev.localModelReasoningEffort !== next.localModelReasoningEffort ||
      prev.localModelPrewarm !== next.localModelPrewarm ||
      prev.localModelDsparkEnabled !== next.localModelDsparkEnabled

    if (prev.localModelVariantId !== next.localModelVariantId) {
      const resolved = resolveActiveVariantId()
      if (getVariantById(resolved, psionic.getCatalog())) {
        psionic.setActiveVariantId(resolved)
      }
    }

    const restartRunningServerForActive = () => {
      const sup = psionic.getSupervisorSnapshot()
      if (sup.state === "ready" || sup.state === "starting") {
        const activeId = resolveActiveVariantId()
        if (psionic.store.isInstalled(activeId)) {
          void psionic.restartForVariant(activeId).catch((err: unknown) => {
            deps.logWarn?.(
              `Restart after local model setting change failed: ${err instanceof Error ? err.message : String(err)}`
            )
          })
        }
      }
    }

    if (
      prev.localModelContextTokens !== next.localModelContextTokens ||
      prev.localModelDsparkEnabled !== next.localModelDsparkEnabled
    ) {
      restartRunningServerForActive()
    }

    const switchedToLocal =
      !isLocalModelSelection(prev.selectedModel) && isLocalModelSelection(next.selectedModel)
    const enabledPrewarmOnLocal =
      isLocalModelSelection(next.selectedModel) && !prev.localModelPrewarm && next.localModelPrewarm

    if (switchedToLocal || enabledPrewarmOnLocal) {
      prewarmIfConfigured()
    }

    if (localPrefsChanged) {
      broadcastNow()
    }
  }

  const handleInvoke = async (
    method: string,
    params: Record<string, unknown>
  ): Promise<Record<string, unknown> | null> => {
    switch (method) {
      case "localModelGetState": {
        const snapshot = await getSnapshotAsync()
        return { ok: true, snapshot, ...snapshot }
      }

      case "localModelSelectVariant": {
        await ensureProbed()
        const rawVariantId = typeof params["variantId"] === "string" ? params["variantId"].trim() : ""
        let targetId: string
        if (rawVariantId.length === 0) {
          targetId = lastProbe?.recommendedVariant.id ?? psionic.getActiveVariantId()
        } else {
          const found = getVariantById(rawVariantId, psionic.getCatalog())
          if (!found) {
            return {
              ok: false,
              error: `Unknown local model variant: ${rawVariantId}`,
              snapshot: buildSnapshot()
            }
          }
          targetId = found.id
        }

        const prevActive = resolveActiveVariantId()
        psionic.setActiveVariantId(targetId)
        const nextPrefs = deps.savePrefs({ localModelVariantId: rawVariantId })
        deps.broadcastPrefs?.(nextPrefs)

        const sup = psionic.getSupervisorSnapshot()
        if (prevActive !== targetId && (sup.state === "ready" || sup.state === "starting")) {
          if (psionic.store.isInstalled(targetId)) {
            await psionic.restartForVariant(targetId).catch((err: unknown) => {
              deps.logWarn?.(
                `Failed to restart local server for ${targetId}: ${err instanceof Error ? err.message : String(err)}`
              )
            })
          } else {
            await psionic.stopServer().catch(() => undefined)
          }
        }

        const snapshot = buildSnapshot()
        broadcastNow()
        return { ok: true, snapshot, prefs: nextPrefs }
      }

      case "localModelStartDownload": {
        await ensureProbed()
        if (typeof params["includeDspark"] === "boolean") {
          const nextPrefs = deps.savePrefs({ localModelDsparkEnabled: params["includeDspark"] })
          deps.broadcastPrefs?.(nextPrefs)
        }
        const requestedId =
          typeof params["variantId"] === "string" && params["variantId"].trim().length > 0
            ? params["variantId"].trim()
            : resolveActiveVariantId()
        const variant = getVariantById(requestedId, psionic.getCatalog())
        if (!variant) {
          return {
            ok: false,
            error: `Unknown local model variant: ${requestedId}`,
            snapshot: buildSnapshot()
          }
        }
        if (variant.isCustom || !variant.downloadURL) {
          return {
            ok: false,
            error: "Custom GGUF variants must be imported from a local file.",
            snapshot: buildSnapshot()
          }
        }
        if (psionic.store.isBusy()) {
          return {
            ok: false,
            error: "A local model download or verification is already in progress.",
            snapshot: buildSnapshot()
          }
        }
        const hw = lastProbe?.report ?? psionic.getLastHardwareReport()
        if (hw) {
          const policy = evaluateHardwarePolicy(hw, variant)
          if (!policy.supported) {
            return { ok: false, error: policy.reason, snapshot: buildSnapshot() }
          }
        }
        if (variant.requiresHFToken) {
          const hasToken = await psionic.hasHFToken()
          hfTokenConfigured = hasToken
          if (!hasToken) {
            return {
              ok: false,
              error: `${variant.name} requires a Hugging Face token. Save a token in Advanced settings first.`,
              snapshot: buildSnapshot()
            }
          }
        }

        psionic.setActiveVariantId(variant.id)
        if (deps.getPrefs().localModelVariantId !== variant.id) {
          const nextPrefs = deps.savePrefs({ localModelVariantId: variant.id })
          deps.broadcastPrefs?.(nextPrefs)
        }

        void psionic
          .download(variant.id)
          .then(() => {
            deps.logInfo?.(`Downloaded and verified local model ${variant.id}`)
            broadcastNow()
            prewarmIfConfigured()
          })
          .catch((err: unknown) => {
            const msg = err instanceof Error ? err.message : String(err)
            if (!/paused|canceled/i.test(msg)) {
              deps.logWarn?.(`Download failed for ${variant.id}: ${msg}`)
            }
            broadcastNow()
          })

        const snapshot = buildSnapshot()
        broadcastNow()
        return { ok: true, started: true, variantId: variant.id, snapshot }
      }

      case "localModelPauseDownload": {
        psionic.pauseDownload()
        const snapshot = buildSnapshot()
        broadcastNow()
        return { ok: true, snapshot }
      }

      case "localModelCancelDownload": {
        await psionic.cancelDownload()
        lastProgress = null
        const snapshot = buildSnapshot()
        broadcastNow()
        return { ok: true, snapshot }
      }

      case "localModelVerify": {
        await ensureProbed()
        const requestedId =
          typeof params["variantId"] === "string" && params["variantId"].trim().length > 0
            ? params["variantId"].trim()
            : resolveActiveVariantId()
        try {
          const manifest = await psionic.verify(requestedId)
          const snapshot = buildSnapshot()
          broadcastNow()
          return { ok: true, manifest, snapshot }
        } catch (err) {
          const snapshot = buildSnapshot()
          broadcastNow()
          return {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
            snapshot
          }
        }
      }

      case "localModelImportGguf": {
        await ensureProbed()
        const filePath = await deps.pickGgufFile()
        if (!filePath) {
          return { ok: false, canceled: true, snapshot: buildSnapshot() }
        }
        try {
          const manifest = await psionic.importCustomModel(filePath)
          psionic.setActiveVariantId(INKLING_2_MINI_CUSTOM.id)
          const nextPrefs = deps.savePrefs({ localModelVariantId: INKLING_2_MINI_CUSTOM.id })
          deps.broadcastPrefs?.(nextPrefs)
          const snapshot = buildSnapshot()
          broadcastNow()
          return { ok: true, manifest, snapshot, prefs: nextPrefs }
        } catch (err) {
          const snapshot = buildSnapshot()
          broadcastNow()
          return {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
            snapshot
          }
        }
      }

      case "localModelDelete": {
        const requestedId =
          typeof params["variantId"] === "string" && params["variantId"].trim().length > 0
            ? params["variantId"].trim()
            : resolveActiveVariantId()
        try {
          await psionic.deleteVariant(requestedId, {
            isTurnActive: deps.isTurnActive
          })
          const snapshot = buildSnapshot()
          broadcastNow()
          return { ok: true, snapshot }
        } catch (err) {
          const snapshot = buildSnapshot()
          broadcastNow()
          return {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
            snapshot
          }
        }
      }

      case "localModelSetHfToken": {
        const token = typeof params["token"] === "string" ? params["token"] : ""
        try {
          await psionic.setHFToken(token)
          hfTokenConfigured = await psionic.hasHFToken()
          const snapshot = buildSnapshot()
          broadcastNow()
          return { ok: true, snapshot }
        } catch (err) {
          return {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
            snapshot: buildSnapshot()
          }
        }
      }

      case "localModelClearHfToken": {
        await psionic.clearHFToken()
        hfTokenConfigured = await psionic.hasHFToken().catch(() => false)
        const snapshot = buildSnapshot()
        broadcastNow()
        return { ok: true, snapshot }
      }

      case "localModelServerStart": {
        await ensureProbed()
        const activeId = resolveActiveVariantId()
        try {
          await psionic.ensureServerReady(activeId)
          const snapshot = buildSnapshot()
          broadcastNow()
          return { ok: true, snapshot }
        } catch (err) {
          const snapshot = buildSnapshot()
          broadcastNow()
          return {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
            snapshot
          }
        }
      }

      case "localModelServerStop": {
        await psionic.stopServer()
        const snapshot = buildSnapshot()
        broadcastNow()
        return { ok: true, snapshot }
      }

      case "localModelServerRestart": {
        await ensureProbed()
        const activeId = resolveActiveVariantId()
        try {
          await psionic.restartForVariant(activeId)
          const snapshot = buildSnapshot()
          broadcastNow()
          return { ok: true, snapshot }
        } catch (err) {
          const snapshot = buildSnapshot()
          broadcastNow()
          return {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
            snapshot
          }
        }
      }

      case "localModelRevealDir": {
        const dir = psionic.store.rootDir
        try {
          fs.mkdirSync(dir, { recursive: true })
        } catch {
          // ignore mkdir errors
        }
        const ok = deps.revealDir(dir)
        return { ok, path: dir }
      }

      case "localModelOpenLog": {
        const logPath = psionic.supervisor.logFilePath
        const ok = await deps.openLog(logPath)
        return {
          ok,
          path: logPath,
          ...(ok ? {} : { error: "Psionic server log file has not been created yet." })
        }
      }

      case "localModelToggleDspark": {
        await ensureProbed()
        const enabled = params["enabled"] === true
        const autoDownload = params["autoDownload"] !== false
        const prevPrefs = deps.getPrefs()
        const nextPrefs = deps.savePrefs({ localModelDsparkEnabled: enabled })
        deps.broadcastPrefs?.(nextPrefs)

        const sup = psionic.getSupervisorSnapshot()
        const activeId = resolveActiveVariantId()

        if (enabled && !psionic.store.hasCompanionFile() && autoDownload) {
          const hw = lastProbe?.report ?? psionic.getLastHardwareReport()
          if (hw && !evaluateHardwarePolicy(hw).supported) {
            const snapshot = buildSnapshot()
            broadcastNow()
            return {
              ok: false,
              error: evaluateHardwarePolicy(hw).reason,
              snapshot,
              prefs: nextPrefs
            }
          }
          if (!psionic.store.isBusy()) {
            void psionic
              .downloadDspark()
              .then(() => {
                deps.logInfo?.("Downloaded and verified DSpark mtp.safetensors")
                broadcastNow()
                const curSup = psionic.getSupervisorSnapshot()
                if (
                  (curSup.state === "ready" || curSup.state === "starting") &&
                  psionic.store.isInstalled(activeId)
                ) {
                  void psionic.restartForVariant(activeId).catch((err: unknown) => {
                    deps.logWarn?.(
                      `Failed to restart local server after DSpark download: ${err instanceof Error ? err.message : String(err)}`
                    )
                  })
                }
              })
              .catch((err: unknown) => {
                const msg = err instanceof Error ? err.message : String(err)
                if (!/paused|canceled/i.test(msg)) {
                  deps.logWarn?.(`DSpark download failed: ${msg}`)
                }
                broadcastNow()
              })
          }
        } else if (
          prevPrefs.localModelDsparkEnabled !== enabled &&
          (sup.state === "ready" || sup.state === "starting") &&
          psionic.store.isInstalled(activeId)
        ) {
          await psionic.restartForVariant(activeId).catch((err: unknown) => {
            deps.logWarn?.(
              `Failed to restart local server after DSpark toggle: ${err instanceof Error ? err.message : String(err)}`
            )
          })
        }

        const snapshot = buildSnapshot()
        broadcastNow()
        return { ok: true, snapshot, prefs: nextPrefs }
      }

      case "localModelDownloadDspark": {
        await ensureProbed()
        const hw = lastProbe?.report ?? psionic.getLastHardwareReport()
        if (hw && !evaluateHardwarePolicy(hw).supported) {
          return {
            ok: false,
            error: evaluateHardwarePolicy(hw).reason,
            snapshot: buildSnapshot()
          }
        }
        if (psionic.store.isBusy()) {
          return {
            ok: false,
            error: "A local model download or verification is already in progress.",
            snapshot: buildSnapshot()
          }
        }
        const nextPrefs = deps.savePrefs({ localModelDsparkEnabled: true })
        deps.broadcastPrefs?.(nextPrefs)
        const activeId = resolveActiveVariantId()

        void psionic
          .downloadDspark()
          .then(() => {
            deps.logInfo?.("Downloaded and verified DSpark mtp.safetensors")
            broadcastNow()
            const sup = psionic.getSupervisorSnapshot()
            if (
              (sup.state === "ready" || sup.state === "starting") &&
              psionic.store.isInstalled(activeId)
            ) {
              void psionic.restartForVariant(activeId).catch((err: unknown) => {
                deps.logWarn?.(
                  `Failed to restart local server after DSpark download: ${err instanceof Error ? err.message : String(err)}`
                )
              })
            }
          })
          .catch((err: unknown) => {
            const msg = err instanceof Error ? err.message : String(err)
            if (!/paused|canceled/i.test(msg)) {
              deps.logWarn?.(`DSpark download failed: ${msg}`)
            }
            broadcastNow()
          })

        const snapshot = buildSnapshot()
        broadcastNow()
        return { ok: true, started: true, snapshot, prefs: nextPrefs }
      }

      case "localModelVerifyDspark": {
        try {
          const manifest = await psionic.verifyDspark()
          const snapshot = buildSnapshot()
          broadcastNow()
          return { ok: true, manifest, snapshot }
        } catch (err) {
          const snapshot = buildSnapshot()
          broadcastNow()
          return {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
            snapshot
          }
        }
      }

      case "localModelDeleteDspark": {
        try {
          await psionic.deleteDspark({ isTurnActive: deps.isTurnActive })
          const snapshot = buildSnapshot()
          broadcastNow()
          return { ok: true, snapshot }
        } catch (err) {
          const snapshot = buildSnapshot()
          broadcastNow()
          return {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
            snapshot
          }
        }
      }

      default:
        return null
    }
  }

  const getDiagnostics = async (): Promise<Record<string, unknown>> => {
    const snapshot = await getSnapshotAsync()
    const sidecarDiagnostics =
      snapshot.server.state === "ready"
        ? await psionic.supervisor.probeDiagnostics(800)
        : psionic.supervisor.getDiagnosticsSnapshot()
    const logTail = await readLogTail(psionic.supervisor.logFilePath, 40)
    return {
      snapshot,
      telemetry: lastTelemetry,
      sidecarDiagnostics,
      localPsionicEndpoint: getLocalPsionicEndpoint(),
      logPath: psionic.supervisor.logFilePath,
      logTail
    }
  }

  const dispose = async (): Promise<void> => {
    disposed = true
    if (throttleTimer !== null) {
      clearTimeout(throttleTimer)
      throttleTimer = null
    }
    psionic.off("download-progress", onProgress)
    psionic.off("status-change", onStatusChange)
    psionic.off("companion-change", onStatusChange)
    psionic.off("supervisor-state", onSupervisorState)
    await psionic.dispose()
  }

  return {
    resolveActiveVariantId,
    getEffectiveContextTokens,
    getModelDisplayName,
    isDsparkActive,
    hasAnyInstalledVariant,
    recordTelemetry,
    getLastTelemetry,
    getLocalPsionicEndpoint,
    ensureServerBaseUrl,
    restartServerBaseUrl,
    ensureProbed,
    buildSnapshot,
    getSnapshotAsync,
    broadcastNow,
    probeAndPrewarmIfConfigured,
    prewarmIfConfigured,
    handlePrefsChanged,
    handleInvoke,
    getDiagnostics,
    dispose
  }
}

export {
  LocalModelQuickstartEngine,
  TrailingSlopeSpeedWindow,
  buildLoopbackSidecarUrl,
  makeLocalModelQuickstartEngine,
  makeLocalModelQuickstartEngineLayer,
  type LocalModelQuickstartEngineShape,
  type MakeLocalModelQuickstartEngineOptions,
  type PlannedDownloadArtifact,
  type S2RuntimeStateOverride
} from "./localModelQuickstartEngine.ts"


