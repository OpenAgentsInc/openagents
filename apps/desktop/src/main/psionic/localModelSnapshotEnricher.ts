// Firm reason: 6 (Extracted LocalModelSnapshot enrichment for hardware v2, memory estimates, receipts, & companions #14358 #14359 #14360)
import { isPsionicQwen4ModelId } from "@openagentsinc/agent"
import { estimateInferenceMemory } from "@openagentsinc/agent/sidecars/memoryEstimator.ts"
import { isCanonicalAgentQModelId } from "@openagentsinc/shared/agent-q-routing.ts"
import type { ModelQualificationReceipt } from "@openagentsinc/agent/sidecars/modelQualification.ts"
import type {
  LocalModelBootstrapSnapshot,
  LocalModelCompanionSnapshot,
  LocalModelDownloadSnapshot,
  LocalModelGpuDeviceBridgeSnapshot,
  LocalModelHardwareVerdict,
  LocalModelQwen4ServerSnapshot,
  LocalModelQwen4Snapshot,
  LocalModelRollbackNotice,
  LocalModelSnapshot,
  LocalModelSwarmSeedingSnapshot,
  Qwen4CompanionId
} from "@openagentsinc/shared/electron-bridge.ts"
import type { DesktopPrefs } from "../storage.ts"
import {
  QWEN4_MMPROJ_BF16_COMPANION,
  QWEN4_MTP_Q4KM_COMPANION,
  evaluateHardwarePolicy,
  getVariantById,
  maxAllowedQwen4ContextTokens,
  recommendQwen4ContextTokens,
  resolveVariantModelFamily,
  type PsionicCompanionStatus,
  type PsionicDownloadProgress,
  type PsionicLocalModelManager,
  type PsionicModelVariant,
  type Qwen4LocalSupervisor
} from "./index.ts"

export function toCompanionSnapshot(input: {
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

export function buildCompanionDownloadSnapshot(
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
      verifyPct: prog?.verifyPct ?? status.verifyPct,
      ...(prog?.source !== undefined ? { source: prog.source } : {}),
      ...(prog?.connectedPeers !== undefined ? { connectedPeers: prog.connectedPeers } : {}),
      ...(prog?.lanPeers !== undefined ? { lanPeers: prog.lanPeers } : {}),
      ...(prog?.seeders !== undefined ? { seeders: prog.seeders } : {}),
      ...(prog?.swarmBytes !== undefined ? { swarmBytes: prog.swarmBytes } : {}),
      ...(prog?.hfBytes !== undefined ? { hfBytes: prog.hfBytes } : {})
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

export interface EnrichLocalModelSnapshotParams {
  readonly raw: LocalModelSnapshot
  readonly psionic: PsionicLocalModelManager
  readonly qwen4Local?: Qwen4LocalSupervisor | undefined
  readonly prefs: DesktopPrefs
  readonly qwen4Catalog: ReadonlyArray<PsionicModelVariant>
  readonly activeQwen4Id: string | null
  readonly lastProgress: PsionicDownloadProgress | null
  readonly findCachedReceiptForVariant: (variantId: string) => ModelQualificationReceipt | null
  readonly bootstrap: LocalModelBootstrapSnapshot
  readonly rollbackNotice: LocalModelRollbackNotice | null
  readonly swarmSeeding?: LocalModelSwarmSeedingSnapshot | undefined
}

export function enrichLocalModelSnapshot(params: EnrichLocalModelSnapshotParams): LocalModelSnapshot {
  const {
    raw,
    psionic,
    qwen4Local,
    prefs,
    qwen4Catalog,
    activeQwen4Id,
    lastProgress,
    findCachedReceiptForVariant,
    bootstrap,
    rollbackNotice,
    swarmSeeding
  } = params
  const hwReport = psionic.getLastHardwareReport()
  const catalog = psionic.getCatalog()
  const resolvedPaths = qwen4Local?.resolvePaths() ?? null

  const mtpStatusTop = psionic.getQwen4MtpStatus()
  const mmprojStatusTop = psionic.getQwen4MmprojStatus()
  const mtpBytesActive =
    prefs.localModelQwen4MtpEnabled !== false &&
    (mtpStatusTop.installed || Boolean(resolvedPaths?.mtpPresent))
      ? QWEN4_MTP_Q4KM_COMPANION.expectedBytes
      : 0
  const mmprojBytesActive =
    prefs.localModelQwen4VisionEnabled !== false &&
    (mmprojStatusTop.installed || Boolean(resolvedPaths?.mmprojPresent))
      ? QWEN4_MMPROJ_BF16_COMPANION.expectedBytes
      : 0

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

    const estCtx =
      family === "qwen4-35b-a3b"
        ? (prefs.localModelQwen4ContextTokens > 0
            ? prefs.localModelQwen4ContextTokens
            : (policy?.recommendedCtx ?? 32_768))
        : (prefs.localModelContextTokens > 0
            ? prefs.localModelContextTokens
            : (policy?.recommendedCtx ?? 32_768))
    const memEst = estimateInferenceMemory(
      {
        architecture: family === "qwen4-35b-a3b" ? "qwen4exp" : "inkling2_loop",
        expectedBytes: variant.expectedBytes,
        ...(variant.gpuResidentBytes !== undefined
          ? { gpuResidentBytes: variant.gpuResidentBytes }
          : {}),
        ...(variant.pleMmapBytes !== undefined ? { pleMmapBytes: variant.pleMmapBytes } : {}),
        ...(family === "qwen4-35b-a3b"
          ? { mtpBytes: mtpBytesActive, mmprojBytes: mmprojBytesActive }
          : {})
      },
      { ctxTokens: estCtx }
    )
    const receipt = findCachedReceiptForVariant(variant.id)

    return {
      ...vSnap,
      modelFamily: family,
      ...(variant.gpuResidentBytes !== undefined
        ? { gpuResidentBytes: variant.gpuResidentBytes }
        : {}),
      ...(variant.pleMmapBytes !== undefined ? { pleMmapBytes: variant.pleMmapBytes } : {}),
      ...(variant.shards ? { shardCount: variant.shards.length } : {}),
      estimatedDeviceGiB: Number(memEst.totalDeviceGiB.toFixed(2)),
      estimatedHostGiB: Number(memEst.totalHostGiB.toFixed(2)),
      ...(receipt
        ? {
            measuredTokPerSec: receipt.metrics.decodeTokPerSec,
            verifiedTools: receipt.capabilities.toolsVerified,
            verifiedVision: receipt.capabilities.visionVerified,
            qualificationPassed: receipt.mandatoryPassed
          }
        : {}),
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

  const activeEvalVariant =
    ((isPsionicQwen4ModelId(prefs.selectedModel) || isCanonicalAgentQModelId(prefs.selectedModel)) &&
    activeQwen4Id
      ? getVariantById(activeQwen4Id, catalog)
      : getVariantById(raw.activeVariantId, catalog)) ?? undefined
  const hwPolicy = hwReport ? evaluateHardwarePolicy(hwReport, activeEvalVariant) : null
  const mappedDevices: ReadonlyArray<LocalModelGpuDeviceBridgeSnapshot> | undefined =
    hwReport?.devices?.map((d) => ({
      index: d.index,
      vendor: d.vendor,
      name: d.name,
      ...(d.pciDeviceId !== undefined ? { pciDeviceId: d.pciDeviceId } : {}),
      memoryType: d.memoryType,
      vramTotalMB: d.vramTotalMB,
      vramFreeMB: d.vramFreeMB,
      vramUsedByOthersMB: d.vramUsedByOthersMB,
      contentionWarning: d.contentionWarning,
      smMajor: d.smMajor,
      smMinor: d.smMinor,
      appleFamily: d.appleFamily,
      integratedIgpu: d.integratedIgpu,
      interconnectRank: d.interconnectRank,
      supportedByEngine: d.supportedByEngine,
      diagnosticCode: d.diagnosticCode ?? null
    }))
  const enrichedHardware = {
    ...raw.hardware,
    ...(hwPolicy
      ? {
          verdict: hwPolicy.verdict as LocalModelHardwareVerdict,
          reason: hwPolicy.reason,
          supported: hwPolicy.supported,
          ...(hwPolicy.temporarilyBlocked !== undefined
            ? { temporarilyBlocked: hwPolicy.temporarilyBlocked }
            : {}),
          ...(hwPolicy.usableDeviceBytes !== undefined
            ? { usableDeviceBytes: hwPolicy.usableDeviceBytes }
            : {}),
          ...(hwPolicy.displayMarginBytes !== undefined
            ? { displayMarginBytes: hwPolicy.displayMarginBytes }
            : {}),
          diagnosticCode: hwPolicy.diagnosticCode ?? null
        }
      : {}),
    ...(hwReport
      ? {
          schemaVersion: 2 as const,
          driverVersion: hwReport.driverVersion ?? null,
          ...(hwReport.cudaDriverFloorOk !== undefined
            ? { cudaDriverFloorOk: hwReport.cudaDriverFloorOk }
            : {}),
          gpuVramFreeMB: hwReport.gpuVramFreeMB,
          ...(mappedDevices !== undefined ? { devices: mappedDevices } : {})
        }
      : {})
  }

  let download: LocalModelDownloadSnapshot =
    raw.download.active && lastProgress && lastProgress.variantId === raw.download.variantId
      ? {
          ...raw.download,
          ...(lastProgress.source !== undefined ? { source: lastProgress.source } : {}),
          ...(lastProgress.connectedPeers !== undefined
            ? { connectedPeers: lastProgress.connectedPeers }
            : {}),
          ...(lastProgress.lanPeers !== undefined ? { lanPeers: lastProgress.lanPeers } : {}),
          ...(lastProgress.seeders !== undefined ? { seeders: lastProgress.seeders } : {}),
          ...(lastProgress.swarmBytes !== undefined ? { swarmBytes: lastProgress.swarmBytes } : {}),
          ...(lastProgress.hfBytes !== undefined ? { hfBytes: lastProgress.hfBytes } : {})
        }
      : raw.download
  let qwen4: LocalModelQwen4Snapshot | undefined
  if (activeQwen4Id !== null && qwen4Catalog.length > 0) {
    const mtpStatus = mtpStatusTop
    const mmprojStatus = mmprojStatusTop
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
      recommendQwen4ContextTokens(backend, systemRamGB, gpuVramTotalGB, undefined, {
        unifiedMemory: hwReport?.unifiedMemory ?? raw.hardware.unifiedMemory,
        ...(hwReport?.workingSetMB ? { workingSetMB: hwReport.workingSetMB } : {})
      })
    const maxContextTokens = maxAllowedQwen4ContextTokens(
      backend,
      systemRamGB,
      gpuVramTotalGB,
      resolvedPaths ? resolvedPaths.supported : raw.hardware.supported,
      {
        unifiedMemory: hwReport?.unifiedMemory ?? raw.hardware.unifiedMemory,
        ...(hwReport?.workingSetMB ? { workingSetMB: hwReport.workingSetMB } : {})
      }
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
    hardware: enrichedHardware,
    effectiveContextTokens,
    variants,
    download,
    verifyPct: download.verifyPct,
    bootstrap,
    rollbackNotice,
    ...(qwen4 !== undefined ? { qwen4 } : {}),
    ...(swarmSeeding !== undefined ? { swarmSeeding } : {})
  }
}
