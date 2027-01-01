/**
 * Unified Local Model Lifecycle Manager (`src/chat/modelManager.ts`).
 *
 * Powers `/models`, `/upgrade-model`, `psionic-code models`, and startup
 * checkpoint-upgrade detection with real disk/shard/.part inspection,
 * background Range-resumable downloads, pause, re-download/verify, load,
 * unload (Metal single-slot handoff), checkpoint upgrade (`PQ4A 1214 -> 1217`),
 * and safe model deletion.
 */
import { createHash } from "node:crypto"
import fs from "node:fs"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import {
  ensurePsionicCudaKernel,
  ensurePsionicReleaseBinaries,
  kernelKindForEngineBinary,
  resolveBundledPsionicBinDirs,
  resolveExecutableInDirs,
  resolveLocalCudaKernelPath
} from "@openagentsinc/agent/sidecars/binaryResolver.ts"
import {
  MISTRAL_5_NANO_COMPANIONS,
  MISTRAL_5_NANO_MODEL_DIR_NAME,
  MISTRAL_5_NANO_MXFP4_SHARDS,
  MISTRAL_5_NANO_MXFP4_VARIANT,
  MUSE_GLIMMER_1_5_DFLASH2_COMPANION,
  MUSE_GLIMMER_1_5_MODEL_DIR_NAME,
  MUSE_GLIMMER_1_5_Q4K_COMPANIONS,
  MUSE_GLIMMER_1_5_Q4K_VARIANT,
  QWEN4_DFLASH2_COMPANION,
  QWEN4_MODEL_DIR_NAME,
  QWEN4_PQ4A_LORA_COMPANION,
  type PsionicHardwareSelectionReport
} from "@openagentsinc/agent/sidecars/catalog.ts"
import { probeHardware } from "@openagentsinc/agent/sidecars/hardware.ts"
import { isExperimentalMistral5NanoEnabled, isExperimentalMuseGlimmerEnabled } from "../features.ts"
import {
  MISTRAL_5_NANO_MODEL_PACK,
  MUSE_GLIMMER_1_5_MODEL_PACK,
  PQ4A_MODEL_PACK,
  buildPlannedPack,
  formatGiB,
  planZealotSystemOnePack,
  type PlannedLocalModelPack
} from "@openagentsinc/agent/sidecars/modelPacks.ts"
import {
  ensurePq4aDflash2Companion,
  resolveSharedQwen4Paths
} from "@openagentsinc/agent/sidecars/qwen4LocalPaths.ts"
import {
  PQ4A_ADAPTER_CONFIG_SHA256,
  PQ4A_ADAPTER_CONFIG_URL,
  PQ4A_LORA_DOWNLOAD_URL,
  PQ4A_LORA_SHA256,
  discoverInstalledLocalPsionicModels,
  downloadLocalModelPack,
  ensureLocalPsionicServer,
  resolvePreferredGlimmerBinaryPath,
  inspectInstalledPq4aLoraCheckpoint,
  localPsionicProviderName,
  probePsionicServerProps,
  stopLocalPsionicServerOnPort,
  type LocalPackDownloadProgress,
  type PsionicServerProps
} from "./localPsionic.ts"
import { readStoredPreferences, saveStoredPreferences } from "./preferences.ts"
import type { ChatEndpoint } from "./provider.ts"

export type ManagedModelId = "local/pq4a" | "local/mistral-5-nano" | "local/muse-glimmer-1.5"

export type ManagedModelLifecycleState =
  | "loaded"
  | "installed"
  | "partial"
  | "downloading"
  | "not-installed"

export interface ActiveModelDownloadSnapshot {
  readonly targetId: ManagedModelId
  readonly kind: "pack" | "lora-upgrade"
  readonly phase: "downloading" | "verifying" | "done" | "error"
  readonly itemLabel: string
  readonly itemIndex: number
  readonly itemTotal: number
  readonly downloadedBytes: number
  readonly totalBytes: number
  readonly bytesPerSec: number
  readonly source?: string | undefined
  readonly errorMessage?: string | undefined
}

export interface ManagedModelCheckpointView {
  readonly installedLabel: string
  readonly installedTag: string
  readonly installedShaPrefix?: string | undefined
  readonly supportNote: string
  readonly latestReleaseId: string
  readonly latestLabel: string
  readonly latestTag: string
  readonly latestShaPrefix: string
  readonly upgradeAvailable: boolean
  readonly upgradeBytes: number
  readonly ignored: boolean
}

export interface ManagedModelDiskView {
  readonly dirPath: string
  readonly onDiskBytes: number
  readonly expectedBytes: number
  readonly partialBytes: number
  readonly partFileCount: number
  readonly shardSummary: string
  readonly companionSummary?: string | undefined
}

export interface ManagedLocalModelEntry {
  readonly id: ManagedModelId
  readonly packId: "pq4a" | "mistral-5-nano" | "muse-glimmer-1.5"
  readonly displayName: string
  readonly shortName: string
  readonly architectureSummary: string
  readonly port: number
  readonly provider: string
  readonly state: ManagedModelLifecycleState
  readonly isActiveInSession: boolean
  readonly binaryReady: boolean
  readonly loadedProps?: PsionicServerProps | undefined
  readonly checkpoint?: ManagedModelCheckpointView | undefined
  readonly disk: ManagedModelDiskView
  readonly hardwareFit: {
    readonly compatible: boolean
    readonly summary: string
  }
  readonly activeDownload?: ActiveModelDownloadSnapshot | undefined
}

export interface LocalModelsCatalogSnapshot {
  readonly hardware: PsionicHardwareSelectionReport
  readonly hardwareSummary: string
  readonly freeDiskBytes: number
  readonly models: ReadonlyArray<ManagedLocalModelEntry>
}

interface RunningJobRecord {
  readonly controller: AbortController
  snapshot: ActiveModelDownloadSnapshot
  readonly promise: Promise<void>
}

const activeJobs = new Map<ManagedModelId, RunningJobRecord>()
const jobListeners = new Set<(snapshot: ActiveModelDownloadSnapshot) => void>()

export function subscribeModelDownloadUpdates(
  listener: (snapshot: ActiveModelDownloadSnapshot) => void
): () => void {
  jobListeners.add(listener)
  return () => {
    jobListeners.delete(listener)
  }
}

function emitJobUpdate(snapshot: ActiveModelDownloadSnapshot): void {
  for (const listener of jobListeners) {
    try {
      listener(snapshot)
    } catch {
      // ignore UI listener errors
    }
  }
}

export function getActiveModelDownload(
  id: ManagedModelId
): ActiveModelDownloadSnapshot | undefined {
  return activeJobs.get(id)?.snapshot
}

function walkDirectoryBytes(dirPath: string): {
  readonly totalBytes: number
  readonly partBytes: number
  readonly partFiles: Array<string>
} {
  let totalBytes = 0
  let partBytes = 0
  const partFiles: Array<string> = []
  const visit = (cur: string): void => {
    let entries: Array<fs.Dirent> = []
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.name === ".cache" || entry.name === ".git") continue
      const full = path.join(cur, entry.name)
      if (entry.isDirectory()) {
        visit(full)
      } else if (entry.isFile()) {
        try {
          const sz = fs.statSync(full).size
          totalBytes += sz
          if (entry.name.endsWith(".part") || entry.name.endsWith(".tmp")) {
            partBytes += sz
            partFiles.push(full)
          }
        } catch {
          // ignore transient unlink
        }
      }
    }
  }
  visit(dirPath)
  return { totalBytes, partBytes, partFiles }
}

export function formatHardwareSummaryLine(hw: PsionicHardwareSelectionReport): string {
  const backend =
    hw.platform === "darwin" && hw.arch === "arm64"
      ? "Apple Metal"
      : hw.gpuVramTotalGB > 0
        ? `CUDA ${hw.gpuVramTotalGB} GB VRAM`
        : `${hw.platform}-${hw.arch}`
  const ram = `${hw.systemRamGB} GB RAM`
  const disk = hw.freeDiskBytes > 0 ? `${formatGiB(hw.freeDiskBytes)} free disk` : "disk ready"
  return `${backend} · ${ram} · ${disk}`
}

function isDragoonSidecarProps(props: PsionicServerProps | undefined): boolean {
  if (!props) return false
  const service = props.service?.trim().toLowerCase() ?? ""
  const modelId = props.modelId?.trim().toLowerCase() ?? ""
  return (
    service === "psionic-dragoon-serve" ||
    service.includes("dragoon") ||
    modelId.includes("dragoon")
  )
}

export async function inspectLocalModelsCatalog(
  options: {
    readonly homeDir?: string | undefined
    readonly env?: NodeJS.ProcessEnv | undefined
    readonly fetchImpl?: typeof fetch | undefined
    readonly activeModelId?: string | undefined
    readonly probeHardwareFn?: (() => Promise<PsionicHardwareSelectionReport>) | undefined
  } = {}
): Promise<LocalModelsCatalogSnapshot> {
  const homeDir = options.homeDir ?? os.homedir()
  const env = options.env ?? process.env
  const fetchImpl = options.fetchImpl ?? fetch
  const hw = options.probeHardwareFn
    ? await options.probeHardwareFn()
    : await probeHardware({ homeDir, env })

  const [pq4aProps, rawNemoProps, glimmerProps] = await Promise.all([
    probePsionicServerProps(8093, fetchImpl, 350),
    probePsionicServerProps(8095, fetchImpl, 350),
    probePsionicServerProps(8096, fetchImpl, 350)
  ])
  // Port 8095 is shared with lightweight System 1.5 Dragoon (`psionic-dragoon-serve`).
  // Never report `local/mistral-5-nano` as loaded when Dragoon is the service listening on :8095.
  const nemoProps = isDragoonSidecarProps(rawNemoProps) ? undefined : rawNemoProps

  const prefs = readStoredPreferences(homeDir)
  const activeLower = (options.activeModelId ?? prefs?.model ?? "").trim().toLowerCase()
  const bundledBinDirs = resolveBundledPsionicBinDirs({ env })
  const modelsRoot = path.join(homeDir, ".openagents", "models")

  // 1. Inspect PQ4A (Qwen4-35B-A3B + Surgical L11-L24 LoRA + DFlash2)
  const qwen4Dir = path.join(modelsRoot, QWEN4_MODEL_DIR_NAME)
  const qwen4Paths = resolveSharedQwen4Paths({ homeDir, env, bundledBinDirs })
  const qwen4Walk = walkDirectoryBytes(qwen4Dir)
  const pq4aBaseVariant = PQ4A_MODEL_PACK.selectBaseVariant(hw)
  const pq4aPlanned = pq4aBaseVariant
    ? buildPlannedPack(PQ4A_MODEL_PACK, pq4aBaseVariant)
    : undefined
  const pq4aExpectedBytes = pq4aPlanned?.totalBytes ?? 36_300_000_000

  const loraPath =
    qwen4Paths.pq4aLoraPath ??
    path.join(qwen4Dir, "psionic-surgical-lora", "adapter_model.safetensors")
  const ckpt = inspectInstalledPq4aLoraCheckpoint(loraPath)
  const pq4aJob = activeJobs.get("local/pq4a")?.snapshot

  const pq4aBaseReady = Boolean(qwen4Paths.modelPath)
  const pq4aLoaded = pq4aProps !== undefined
  const pq4aState: ManagedModelLifecycleState =
    pq4aJob && (pq4aJob.phase === "downloading" || pq4aJob.phase === "verifying")
      ? "downloading"
      : pq4aLoaded
        ? "loaded"
        : pq4aBaseReady && qwen4Walk.partFiles.length === 0
          ? "installed"
          : qwen4Walk.totalBytes > 0 || qwen4Walk.partFiles.length > 0
            ? "partial"
            : "not-installed"

  const upgradeAvailable =
    (pq4aState === "loaded" || pq4aState === "installed") && ckpt.status !== "latest"
  const ignoredUpgrade = prefs?.ignoredModelUpgradeId === "pq4a-1217-v35"

  const pq4aEntry: ManagedLocalModelEntry = {
    id: "local/pq4a",
    packId: "pq4a",
    displayName: "PQ4A — Psionic Qwen 4 Abliterated",
    shortName: "PQ4A 1217",
    architectureSummary: "Qwen4-35B-A3B MoE + L11–L24 Surgical LoRA + DFlash2 B=8",
    port: 8093,
    provider: "psionic-pq4a",
    state: pq4aState,
    isActiveInSession:
      activeLower === "local/pq4a" || activeLower === "pq4a" || (activeLower === "" && pq4aLoaded),
    binaryReady: Boolean(qwen4Paths.binaryPath),
    loadedProps: pq4aProps,
    checkpoint: {
      installedLabel:
        ckpt.status === "missing"
          ? pq4aBaseReady
            ? "Base Qwen4 (LoRA pending)"
            : "Not installed"
          : ckpt.releaseLabel,
      installedTag: ckpt.checkpointTag,
      installedShaPrefix: ckpt.sha256?.slice(0, 12),
      supportNote:
        ckpt.status === "latest"
          ? "Latest default model"
          : ckpt.status === "previous-supported"
            ? "Previous supported model"
            : ckpt.status === "custom"
              ? "Custom surgical adapter"
              : "86.3 MB adapter downloads automatically",
      latestReleaseId: "pq4a-1217-v35",
      latestLabel: "PQ4A 1217",
      latestTag: "v35_L11_24",
      latestShaPrefix: PQ4A_LORA_SHA256.slice(0, 12),
      upgradeAvailable,
      upgradeBytes: QWEN4_PQ4A_LORA_COMPANION.expectedBytes,
      ignored: ignoredUpgrade
    },
    disk: {
      dirPath: qwen4Dir,
      onDiskBytes: qwen4Walk.totalBytes,
      expectedBytes: Math.max(qwen4Walk.totalBytes, pq4aExpectedBytes),
      partialBytes: pq4aState === "partial" ? qwen4Walk.totalBytes : qwen4Walk.partBytes,
      partFileCount: qwen4Walk.partFiles.length,
      shardSummary: pq4aBaseReady
        ? `Base GGUF verified (${path.basename(qwen4Paths.modelPath!)})`
        : qwen4Walk.partFiles.length > 0
          ? `${qwen4Walk.partFiles.length} partial .part file(s) resumable`
          : pq4aBaseVariant
            ? `${pq4aBaseVariant.quantization} (${formatGiB(pq4aExpectedBytes)})`
            : "Not on disk",
      companionSummary: qwen4Paths.dflashDir
        ? qwen4Paths.dflashLegacyBase
          ? "DFlash2 B=8 (base · PQ4A update in Re-verify)"
          : "DFlash2 B=8 ready"
        : `DFlash2 (${formatGiB(QWEN4_DFLASH2_COMPANION.expectedBytes)})`
    },
    hardwareFit: pq4aBaseVariant
      ? {
          compatible: true,
          summary: `Recommended (${pq4aBaseVariant.quantization} · ${formatGiB(pq4aExpectedBytes)})`
        }
      : {
          compatible: false,
          summary: "Requires >= 24 GB Apple Silicon RAM or >= 16 GB NVIDIA VRAM"
        },
    ...(pq4aJob ? { activeDownload: pq4aJob } : {})
  }

  // 2. Inspect Mistral 5 Nano (NemoChonk 95B-A7B MXFP4)
  const nemoDir = path.join(modelsRoot, MISTRAL_5_NANO_MODEL_DIR_NAME)
  const nemoWalk = walkDirectoryBytes(nemoDir)
  const nemoExpectedBytes =
    MISTRAL_5_NANO_MXFP4_VARIANT.expectedBytes +
    MISTRAL_5_NANO_COMPANIONS.reduce((s, c) => s + c.expectedBytes, 0)
  const nemoBinName =
    process.platform === "win32" ? "psionic-nemochonk-serve.exe" : "psionic-nemochonk-serve"
  const nemoBin = resolveExecutableInDirs(nemoBinName, [
    ...bundledBinDirs,
    path.join(homeDir, ".openagents", "bin")
  ])

  let completedNemoShards = 0
  for (const shard of MISTRAL_5_NANO_MXFP4_SHARDS) {
    try {
      const st = fs.statSync(path.join(nemoDir, shard.fileName))
      if (st.isFile() && st.size === shard.expectedBytes) {
        completedNemoShards += 1
      }
    } catch {
      // missing shard
    }
  }
  const hasNemoParams = fs.existsSync(path.join(nemoDir, "params.json"))
  const hasNemoTekken = fs.existsSync(path.join(nemoDir, "tekken.json"))
  const nemoComplete =
    completedNemoShards === MISTRAL_5_NANO_MXFP4_SHARDS.length &&
    hasNemoParams &&
    hasNemoTekken &&
    nemoWalk.partFiles.length === 0
  const nemoLoaded = nemoProps !== undefined
  const nemoJob = activeJobs.get("local/mistral-5-nano")?.snapshot

  const nemoState: ManagedModelLifecycleState =
    nemoJob && (nemoJob.phase === "downloading" || nemoJob.phase === "verifying")
      ? "downloading"
      : nemoLoaded
        ? "loaded"
        : nemoComplete
          ? "installed"
          : nemoWalk.totalBytes > 0 || nemoWalk.partFiles.length > 0
            ? "partial"
            : "not-installed"

  const nemoMacOk =
    hw.platform === "darwin" &&
    hw.arch === "arm64" &&
    hw.systemRamGB >= MISTRAL_5_NANO_MXFP4_VARIANT.minRamGB
  const nemoLinuxCudaOk =
    hw.platform === "linux" &&
    hw.arch === "x64" &&
    hw.systemRamGB >= MISTRAL_5_NANO_MXFP4_VARIANT.minRamGB &&
    hw.gpuVramTotalGB >= MISTRAL_5_NANO_MXFP4_VARIANT.minVramGB
  const nemoHardwareOk = nemoMacOk || nemoLinuxCudaOk

  const nemoEntry: ManagedLocalModelEntry = {
    id: "local/mistral-5-nano",
    packId: "mistral-5-nano",
    displayName: "Mistral 5 Nano — NemoChonk 95B-A7B",
    shortName: "Mistral 5 Nano",
    architectureSummary: "95B total / 7B active MXFP4 Shortcut MoE · 32 GDP + 8 Sparse MQA",
    port: 8095,
    provider: "psionic-nemochonk",
    state: nemoState,
    isActiveInSession:
      activeLower === "local/mistral-5-nano" ||
      activeLower === "mistral-5-nano" ||
      activeLower === "nemochonk",
    binaryReady: Boolean(nemoBin),
    loadedProps: nemoProps,
    disk: {
      dirPath: nemoDir,
      onDiskBytes: nemoWalk.totalBytes,
      expectedBytes: nemoExpectedBytes,
      partialBytes: nemoState === "partial" ? nemoWalk.totalBytes : nemoWalk.partBytes,
      partFileCount: nemoWalk.partFiles.length,
      shardSummary: nemoComplete
        ? `4/4 MXFP4 safetensors shards + Tekken v15 verified`
        : nemoState === "partial"
          ? `${completedNemoShards}/4 shards complete · ${formatGiB(nemoWalk.totalBytes)} / ${formatGiB(nemoExpectedBytes)} on disk (resumable)`
          : `4 MXFP4 safetensors shards (${formatGiB(nemoExpectedBytes)})`,
      companionSummary:
        hw.platform === "linux"
          ? "262K Tekken v15 · CUDA + DDR5 GDP"
          : "262K Tekken v15 · Metal 4 GDP"
    },
    hardwareFit: nemoHardwareOk
      ? {
          compatible: true,
          summary: nemoLinuxCudaOk
            ? `Fits ${hw.gpuVramTotalGB} GB CUDA + ${hw.systemRamGB} GB RAM (${formatGiB(nemoExpectedBytes)})`
            : `Fits ${hw.systemRamGB} GB Apple Metal (${formatGiB(nemoExpectedBytes)})`
        }
      : {
          compatible: false,
          summary: "Requires >= 64 GB Apple Silicon Mac or >= 16 GB NVIDIA CUDA + >= 64 GB RAM"
        },
    ...(nemoJob ? { activeDownload: nemoJob } : {})
  }

  // 3. Inspect Meta Muse Glimmer 1.5 (30B Q4_K + DFlash-2 B=16 + MMPROJ)
  const glimmerDir = path.join(modelsRoot, MUSE_GLIMMER_1_5_MODEL_DIR_NAME)
  const glimmerWalk = walkDirectoryBytes(glimmerDir)
  const glimmerExpectedBytes =
    MUSE_GLIMMER_1_5_Q4K_VARIANT.expectedBytes +
    MUSE_GLIMMER_1_5_Q4K_COMPANIONS.reduce((s, c) => s + c.expectedBytes, 0)
  const glimmerBin = resolvePreferredGlimmerBinaryPath({
    homeDir,
    env,
    bundledBinDirs
  })

  let glimmerBaseReady = false
  let glimmerDflashReady = false
  let glimmerPg15aReady = false
  try {
    const stBase = fs.statSync(path.join(glimmerDir, MUSE_GLIMMER_1_5_Q4K_VARIANT.fileName))
    glimmerBaseReady = stBase.isFile() && stBase.size === MUSE_GLIMMER_1_5_Q4K_VARIANT.expectedBytes
  } catch {
    glimmerBaseReady = false
  }
  try {
    const stDflash = fs.statSync(path.join(glimmerDir, MUSE_GLIMMER_1_5_DFLASH2_COMPANION.fileName))
    glimmerDflashReady =
      stDflash.isFile() && stDflash.size === MUSE_GLIMMER_1_5_DFLASH2_COMPANION.expectedBytes
  } catch {
    glimmerDflashReady = false
  }
  try {
    const stLora = fs.statSync(
      path.join(glimmerDir, "psionic-glimmer-1.5-surgical-lora", "adapter_model.safetensors")
    )
    glimmerPg15aReady = stLora.isFile() && stLora.size > 0
  } catch {
    glimmerPg15aReady = false
  }
  const glimmerComplete = glimmerBaseReady && glimmerWalk.partFiles.length === 0
  const glimmerLoaded = glimmerProps !== undefined
  const glimmerJob = activeJobs.get("local/muse-glimmer-1.5")?.snapshot

  const glimmerState: ManagedModelLifecycleState =
    glimmerJob && (glimmerJob.phase === "downloading" || glimmerJob.phase === "verifying")
      ? "downloading"
      : glimmerLoaded
        ? "loaded"
        : glimmerComplete
          ? "installed"
          : glimmerWalk.totalBytes > 0 || glimmerWalk.partFiles.length > 0
            ? "partial"
            : "not-installed"

  const glimmerMacOk =
    hw.platform === "darwin" &&
    hw.arch === "arm64" &&
    hw.systemRamGB >= MUSE_GLIMMER_1_5_Q4K_VARIANT.minRamGB
  const glimmerLinuxCudaOk =
    hw.platform === "linux" &&
    hw.arch === "x64" &&
    hw.systemRamGB >= MUSE_GLIMMER_1_5_Q4K_VARIANT.minRamGB &&
    hw.gpuVramTotalGB >= MUSE_GLIMMER_1_5_Q4K_VARIANT.minVramGB
  const glimmerHardwareOk = glimmerMacOk || glimmerLinuxCudaOk

  const glimmerEntry: ManagedLocalModelEntry = {
    id: "local/muse-glimmer-1.5",
    packId: "muse-glimmer-1.5",
    displayName: "Muse Glimmer 1.5 — Meta 30B + DFlash2",
    shortName: "Muse Glimmer 1.5",
    architectureSummary: "30B Dense [SWA-2048×3, Global]×13 Q4_K + DFlash-2 B=16",
    port: 8096,
    provider: "psionic-glimmer",
    state: glimmerState,
    isActiveInSession:
      activeLower === "local/muse-glimmer-1.5" ||
      activeLower === "muse-glimmer-1.5" ||
      activeLower === "muse-glimmer" ||
      activeLower === "glimmer-1.5" ||
      activeLower === "glimmer",
    binaryReady: Boolean(glimmerBin),
    loadedProps: glimmerProps,
    disk: {
      dirPath: glimmerDir,
      onDiskBytes: glimmerWalk.totalBytes,
      expectedBytes: Math.max(glimmerWalk.totalBytes, glimmerExpectedBytes),
      partialBytes: glimmerState === "partial" ? glimmerWalk.totalBytes : glimmerWalk.partBytes,
      partFileCount: glimmerWalk.partFiles.length,
      shardSummary: glimmerComplete
        ? `Q4_K GGUF verified (${MUSE_GLIMMER_1_5_Q4K_VARIANT.fileName})`
        : glimmerState === "partial"
          ? `${formatGiB(glimmerWalk.totalBytes)} / ${formatGiB(glimmerExpectedBytes)} on disk (resumable)`
          : `Q4_K GGUF + DFlash-2 (${formatGiB(glimmerExpectedBytes)})`,
      companionSummary: glimmerDflashReady
        ? glimmerPg15aReady
          ? "PG15A LoRA · DFlash2 B=16 · 201K ATEM"
          : "DFlash2 B=16 ready · 201K ATEM"
        : `DFlash2 B=16 (${formatGiB(MUSE_GLIMMER_1_5_DFLASH2_COMPANION.expectedBytes)})`
    },
    hardwareFit: glimmerHardwareOk
      ? {
          compatible: true,
          summary: glimmerLinuxCudaOk
            ? `Fits ${hw.gpuVramTotalGB} GB CUDA + ${hw.systemRamGB} GB RAM (${formatGiB(glimmerExpectedBytes)})`
            : `Fits ${hw.systemRamGB} GB Apple Metal (${formatGiB(glimmerExpectedBytes)})`
        }
      : {
          compatible: false,
          summary: "Requires >= 24 GB Apple Silicon Mac or >= 20 GB NVIDIA CUDA + >= 24 GB RAM"
        },
    ...(glimmerJob ? { activeDownload: glimmerJob } : {})
  }

  return {
    hardware: hw,
    hardwareSummary: formatHardwareSummaryLine(hw),
    freeDiskBytes: hw.freeDiskBytes,
    models: [
      pq4aEntry,
      ...(isExperimentalMistral5NanoEnabled(env) ? [nemoEntry] : []),
      ...(isExperimentalMuseGlimmerEnabled(env) ? [glimmerEntry] : [])
    ]
  }
}

export function setIgnoredModelUpgrade(
  releaseId: string | undefined,
  homeDir: string = os.homedir()
): void {
  saveStoredPreferences({ ignoredModelUpgradeId: releaseId ?? "" }, homeDir)
}

/**
 * Download & SHA-256 verify the latest PQ4A 1217 (`v35_L11_24`) surgical LoRA
 * in the background while keeping any running `PQ4A 1214` server active until
 * verification succeeds.
 */
export function startBackgroundPq4aLoraUpgrade(
  options: {
    readonly homeDir?: string | undefined
    readonly fetchImpl?: typeof fetch | undefined
    readonly onCompleted?: ((loraPath: string) => void | Promise<void>) | undefined
  } = {}
): { readonly snapshot: ActiveModelDownloadSnapshot; readonly promise: Promise<void> } {
  const existing = activeJobs.get("local/pq4a")
  if (
    existing &&
    (existing.snapshot.phase === "downloading" || existing.snapshot.phase === "verifying")
  ) {
    return { snapshot: existing.snapshot, promise: existing.promise }
  }

  const homeDir = options.homeDir ?? os.homedir()
  const fetchImpl = options.fetchImpl ?? fetch
  const controller = new AbortController()
  const loraDir = path.join(
    homeDir,
    ".openagents",
    "models",
    QWEN4_MODEL_DIR_NAME,
    "psionic-surgical-lora"
  )
  const loraPath = path.join(loraDir, "adapter_model.safetensors")
  const partPath = `${loraPath}.part`
  const configPath = path.join(loraDir, "adapter_config.json")

  const initial: ActiveModelDownloadSnapshot = {
    targetId: "local/pq4a",
    kind: "lora-upgrade",
    phase: "downloading",
    itemLabel: "PQ4A 1217 Surgical LoRA (v35_L11_24)",
    itemIndex: 1,
    itemTotal: 1,
    downloadedBytes: 0,
    totalBytes: QWEN4_PQ4A_LORA_COMPANION.expectedBytes,
    bytesPerSec: 0,
    source: "Hugging Face CDN"
  }

  const promise = (async (): Promise<void> => {
    try {
      await fsp.mkdir(loraDir, { recursive: true, mode: 0o755 })
      let resumeOffset = 0
      try {
        const st = await fsp.stat(partPath)
        if (st.isFile() && st.size > 0 && st.size < QWEN4_PQ4A_LORA_COMPANION.expectedBytes) {
          resumeOffset = st.size
        }
      } catch {
        resumeOffset = 0
      }

      const headers: Record<string, string> = {}
      if (resumeOffset > 0) {
        headers["Range"] = `bytes=${resumeOffset}-`
      }

      const res = await fetchImpl(PQ4A_LORA_DOWNLOAD_URL, {
        headers,
        signal: controller.signal
      })
      if (!res.ok && res.status !== 206) {
        throw new Error(`HTTP ${res.status} downloading PQ4A 1217 LoRA`)
      }

      const effectiveResume = res.status === 206 ? resumeOffset : 0
      const fh = await fsp.open(partPath, effectiveResume > 0 ? "a" : "w", 0o644)
      let downloaded = effectiveResume
      const startedAt = Date.now()
      try {
        if (res.body) {
          const reader = res.body.getReader()
          while (true) {
            const { done, value } = await reader.read()
            if (done) break
            if (controller.signal.aborted) throw new Error("Download paused")
            if (value && value.byteLength > 0) {
              await fh.write(value)
              downloaded += value.byteLength
              const elapsedSec = Math.max(0.05, (Date.now() - startedAt) / 1000)
              const rec = activeJobs.get("local/pq4a")
              if (rec) {
                rec.snapshot = {
                  ...rec.snapshot,
                  phase: "downloading",
                  downloadedBytes: downloaded,
                  bytesPerSec: (downloaded - effectiveResume) / elapsedSec
                }
                emitJobUpdate(rec.snapshot)
              }
            }
          }
        } else {
          const buf = Buffer.from(await res.arrayBuffer())
          await fh.write(buf)
          downloaded = effectiveResume + buf.byteLength
        }
      } finally {
        await fh.close()
      }

      const recVerify = activeJobs.get("local/pq4a")
      if (recVerify) {
        recVerify.snapshot = {
          ...recVerify.snapshot,
          phase: "verifying",
          downloadedBytes: QWEN4_PQ4A_LORA_COMPANION.expectedBytes
        }
        emitJobUpdate(recVerify.snapshot)
      }

      const fullBuf = await fsp.readFile(partPath)
      const gotSha = createHash("sha256").update(fullBuf).digest("hex")
      if (gotSha !== PQ4A_LORA_SHA256) {
        await fsp.unlink(partPath).catch(() => {})
        throw new Error(
          `SHA-256 mismatch (expected ${PQ4A_LORA_SHA256.slice(0, 12)}…, got ${gotSha.slice(0, 12)}…)`
        )
      }

      // Best-effort fetch of adapter_config.json
      try {
        const cfgRes = await fetchImpl(PQ4A_ADAPTER_CONFIG_URL, { signal: controller.signal })
        if (cfgRes.ok) {
          const cfgBuf = Buffer.from(await cfgRes.arrayBuffer())
          const cfgSha = createHash("sha256").update(cfgBuf).digest("hex")
          if (cfgSha === PQ4A_ADAPTER_CONFIG_SHA256) {
            const cfgTmp = `${configPath}.${process.pid}.tmp`
            await fsp.writeFile(cfgTmp, cfgBuf)
            await fsp.rename(cfgTmp, configPath)
          }
        }
      } catch {
        // non-fatal if offline or mock fetch omits adapter_config.json
      }

      await fsp.rename(partPath, loraPath)
      const manifestPath = path.join(loraDir, `${QWEN4_PQ4A_LORA_COMPANION.id}.manifest.json`)
      const stat = await fsp.stat(loraPath)
      const manifestJson = JSON.stringify(
        {
          model_id: QWEN4_PQ4A_LORA_COMPANION.id,
          weights: QWEN4_PQ4A_LORA_COMPANION.fileName,
          bytes: stat.size,
          sha256: PQ4A_LORA_SHA256,
          mtime: Math.floor(stat.mtimeMs / 1000),
          verified: true,
          loops: 3,
          verified_at: Math.floor(Date.now() / 1000)
        },
        null,
        2
      )
      await fsp.writeFile(manifestPath, `${manifestJson}\n`)

      // Clear any outdated ignore flag now that latest is installed
      const prefs = readStoredPreferences(homeDir)
      if (prefs?.ignoredModelUpgradeId === "pq4a-1217-v35") {
        setIgnoredModelUpgrade(undefined, homeDir)
      }

      const doneSnap: ActiveModelDownloadSnapshot = {
        targetId: "local/pq4a",
        kind: "lora-upgrade",
        phase: "done",
        itemLabel: "PQ4A 1217 (v35_L11_24) verified",
        itemIndex: 1,
        itemTotal: 1,
        downloadedBytes: stat.size,
        totalBytes: stat.size,
        bytesPerSec: 0,
        source: "Hugging Face CDN"
      }
      activeJobs.delete("local/pq4a")
      emitJobUpdate(doneSnap)
      await options.onCompleted?.(loraPath)
    } catch (err) {
      const aborted = controller.signal.aborted
      activeJobs.delete("local/pq4a")
      if (!aborted) {
        emitJobUpdate({
          targetId: "local/pq4a",
          kind: "lora-upgrade",
          phase: "error",
          itemLabel: "PQ4A 1217 Surgical LoRA",
          itemIndex: 1,
          itemTotal: 1,
          downloadedBytes: 0,
          totalBytes: QWEN4_PQ4A_LORA_COMPANION.expectedBytes,
          bytesPerSec: 0,
          errorMessage: err instanceof Error ? err.message : String(err)
        })
      }
    }
  })()

  const record: RunningJobRecord = { controller, snapshot: initial, promise }
  activeJobs.set("local/pq4a", record)
  emitJobUpdate(initial)
  return { snapshot: initial, promise }
}

/**
 * Start or resume a full background model-pack download (`local/pq4a` or `local/mistral-5-nano`),
 * preserving `.part` files on pause so HTTP `Range` resumes cleanly.
 */
export function startBackgroundModelPackDownload(
  modelId: ManagedModelId,
  options: {
    readonly homeDir?: string | undefined
    readonly env?: NodeJS.ProcessEnv | undefined
    readonly fetchImpl?: typeof fetch | undefined
    readonly onCompleted?: (() => void | Promise<void>) | undefined
  } = {}
): { readonly snapshot: ActiveModelDownloadSnapshot; readonly promise: Promise<void> } {
  const existing = activeJobs.get(modelId)
  if (
    existing &&
    (existing.snapshot.phase === "downloading" || existing.snapshot.phase === "verifying")
  ) {
    return { snapshot: existing.snapshot, promise: existing.promise }
  }

  const homeDir = options.homeDir ?? os.homedir()
  const env = options.env ?? process.env
  const controller = new AbortController()

  const initial: ActiveModelDownloadSnapshot = {
    targetId: modelId,
    kind: "pack",
    phase: "downloading",
    itemLabel:
      modelId === "local/mistral-5-nano"
        ? "Mistral 5 Nano"
        : modelId === "local/muse-glimmer-1.5"
          ? "Muse Glimmer 1.5 + DFlash2"
          : "PQ4A 1217 + DFlash2",
    itemIndex: 1,
    itemTotal: 1,
    downloadedBytes: 0,
    totalBytes:
      modelId === "local/mistral-5-nano"
        ? MISTRAL_5_NANO_MXFP4_VARIANT.expectedBytes
        : modelId === "local/muse-glimmer-1.5"
          ? MUSE_GLIMMER_1_5_Q4K_VARIANT.expectedBytes +
            MUSE_GLIMMER_1_5_Q4K_COMPANIONS.reduce((s, c) => s + c.expectedBytes, 0)
          : 36_300_000_000,
    bytesPerSec: 0
  }

  const promise = (async (): Promise<void> => {
    try {
      const hw = await probeHardware({ homeDir, env })
      let planned: PlannedLocalModelPack
      if (modelId === "local/mistral-5-nano") {
        planned = buildPlannedPack(MISTRAL_5_NANO_MODEL_PACK, MISTRAL_5_NANO_MXFP4_VARIANT)
      } else if (modelId === "local/muse-glimmer-1.5") {
        planned = buildPlannedPack(MUSE_GLIMMER_1_5_MODEL_PACK, MUSE_GLIMMER_1_5_Q4K_VARIANT)
      } else {
        const base =
          PQ4A_MODEL_PACK.selectBaseVariant(hw) ??
          PQ4A_MODEL_PACK.selectBaseVariant({
            ...hw,
            platform: "darwin",
            arch: "arm64",
            systemRamGB: Math.max(36, hw.systemRamGB),
            freeDiskBytes: 0
          })!
        planned = buildPlannedPack(PQ4A_MODEL_PACK, base)
      }

      const bundledBinDirs = resolveBundledPsionicBinDirs({ env })
      const userBinDir = path.join(homeDir, ".openagents", "bin")
      const exeSuffix = process.platform === "win32" ? ".exe" : ""
      const packKind = kernelKindForEngineBinary(planned.pack.engineBinary)
      const resolvedBin =
        planned.pack.engineBinary === "psionic-qwen4-serve"
          ? resolveSharedQwen4Paths({ homeDir, env, bundledBinDirs }).binaryPath
          : resolveExecutableInDirs(`${planned.pack.engineBinary}${exeSuffix}`, [
              ...bundledBinDirs,
              userBinDir
            ])
      if (!resolvedBin && options.fetchImpl === undefined) {
        await ensurePsionicReleaseBinaries({
          homeDir,
          env,
          ...(packKind ? { onlyKernelKinds: [packKind] } : {})
        }).catch(() => {})
      } else if (
        process.platform !== "darwin" &&
        packKind !== undefined &&
        options.fetchImpl === undefined &&
        resolveLocalCudaKernelPath(packKind, {
          homeDir,
          env,
          binaryPath: resolvedBin ?? undefined,
          bundledBinDirs
        }) === null
      ) {
        await ensurePsionicCudaKernel(packKind, {
          homeDir,
          env,
          binaryPath: resolvedBin ?? undefined,
          bundledBinDirs,
          onProgress: (msg) => {
            const rec = activeJobs.get(modelId)
            if (!rec) return
            rec.snapshot = {
              ...rec.snapshot,
              phase: "downloading",
              itemLabel: msg
            }
            emitJobUpdate(rec.snapshot)
          }
        }).catch(() => {})
      }

      await downloadLocalModelPack(planned, {
        homeDir,
        env,
        fetchImpl: options.fetchImpl,
        signal: controller.signal,
        onProgress: (ev: LocalPackDownloadProgress) => {
          const rec = activeJobs.get(modelId)
          if (!rec) return
          const p = ev.progress
          rec.snapshot = {
            targetId: modelId,
            kind: "pack",
            phase:
              ev.stage === "verifying" || p?.phase === "verifying" ? "verifying" : "downloading",
            itemLabel: ev.itemLabel,
            itemIndex: ev.itemIndex,
            itemTotal: ev.itemTotal,
            downloadedBytes: p?.downloadedBytes ?? rec.snapshot.downloadedBytes,
            totalBytes: p?.totalBytes ?? planned.totalBytes,
            bytesPerSec: p?.bytesPerSec ?? 0,
            source: p?.source
          }
          emitJobUpdate(rec.snapshot)
        }
      })

      if (modelId === "local/pq4a" && !controller.signal.aborted) {
        const zealotPlan = planZealotSystemOnePack(hw, planned.totalBytes)
        if (zealotPlan) {
          await downloadLocalModelPack(zealotPlan, {
            homeDir,
            env,
            fetchImpl: options.fetchImpl,
            signal: controller.signal
          }).catch(() => {
            // Non-fatal: Zeratul degrades gracefully to Layer-1 + crafted context if Zealot download fails
          })
        }
      }

      activeJobs.delete(modelId)
      emitJobUpdate({
        targetId: modelId,
        kind: "pack",
        phase: "done",
        itemLabel: `${planned.pack.shortName} verified and ready`,
        itemIndex: 1,
        itemTotal: 1,
        downloadedBytes: planned.totalBytes,
        totalBytes: planned.totalBytes,
        bytesPerSec: 0
      })
      await options.onCompleted?.()
    } catch (err) {
      const aborted = controller.signal.aborted
      activeJobs.delete(modelId)
      if (!aborted) {
        emitJobUpdate({
          targetId: modelId,
          kind: "pack",
          phase: "error",
          itemLabel: modelId,
          itemIndex: 1,
          itemTotal: 1,
          downloadedBytes: 0,
          totalBytes: 0,
          bytesPerSec: 0,
          errorMessage: err instanceof Error ? err.message : String(err)
        })
      }
    }
  })()

  const record: RunningJobRecord = { controller, snapshot: initial, promise }
  activeJobs.set(modelId, record)
  emitJobUpdate(initial)
  return { snapshot: initial, promise }
}

/**
 * Pause an active background download while keeping `.part` files intact on disk
 * so future downloads resume cleanly via HTTP `Range`.
 */
export function pauseBackgroundModelDownload(modelId: ManagedModelId): boolean {
  const job = activeJobs.get(modelId)
  if (!job) return false
  job.controller.abort()
  activeJobs.delete(modelId)
  return true
}

/**
 * Load a local model into Metal/CUDA memory (stopping any sibling heavy Metal server first
 * per `#14688`) and return its live `ChatEndpoint`.
 */
export async function loadManagedLocalModel(
  modelId: ManagedModelId,
  options: {
    readonly homeDir?: string | undefined
    readonly env?: NodeJS.ProcessEnv | undefined
    readonly fetchImpl?: typeof fetch | undefined
    readonly onProgress?: ((msg: string) => void) | undefined
    readonly forceRestart?: boolean | undefined
  } = {}
): Promise<ChatEndpoint> {
  const homeDir = options.homeDir ?? os.homedir()
  const env = options.env ?? process.env
  const fetchImpl = options.fetchImpl ?? fetch
  const installed = discoverInstalledLocalPsionicModels(homeDir, env)
  const spec = installed.find((m) => m.id === modelId)
  if (!spec) {
    throw new Error(
      `${modelId} is not completely installed on disk yet. Download or resume it first in /models.`
    )
  }

  for (const siblingPort of [8093, 8095, 8096]) {
    if (siblingPort !== spec.port) {
      await stopLocalPsionicServerOnPort(siblingPort, homeDir, fetchImpl)
    }
  }
  if (options.forceRestart) {
    await stopLocalPsionicServerOnPort(spec.port, homeDir, fetchImpl)
  }

  const baseUrl = await ensureLocalPsionicServer(spec, {
    homeDir,
    fetchImpl,
    onProgress: options.onProgress
  })
  const props = await probePsionicServerProps(spec.port, fetchImpl, 500)
  saveStoredPreferences({ model: modelId }, homeDir)
  return {
    provider: localPsionicProviderName(spec.kind),
    protocol: "openai",
    baseUrl,
    model: modelId,
    ...(props?.contextWindowTokens !== undefined
      ? { contextLimit: props.contextWindowTokens }
      : {}),
    ...(props?.maxSlots !== undefined ? { maxSlots: props.maxSlots } : {})
  }
}

export async function unloadManagedLocalModel(
  modelId: ManagedModelId,
  options: {
    readonly homeDir?: string | undefined
    readonly fetchImpl?: typeof fetch | undefined
  } = {}
): Promise<void> {
  const port =
    modelId === "local/mistral-5-nano" ? 8095 : modelId === "local/muse-glimmer-1.5" ? 8096 : 8093
  await stopLocalPsionicServerOnPort(
    port,
    options.homeDir ?? os.homedir(),
    options.fetchImpl ?? fetch
  )
}

export async function deleteManagedLocalModel(
  modelId: ManagedModelId,
  options: {
    readonly homeDir?: string | undefined
    readonly fetchImpl?: typeof fetch | undefined
  } = {}
): Promise<{ readonly deletedDir: string }> {
  const homeDir = options.homeDir ?? os.homedir()
  pauseBackgroundModelDownload(modelId)
  await unloadManagedLocalModel(modelId, options)
  const dirName =
    modelId === "local/mistral-5-nano"
      ? MISTRAL_5_NANO_MODEL_DIR_NAME
      : modelId === "local/muse-glimmer-1.5"
        ? MUSE_GLIMMER_1_5_MODEL_DIR_NAME
        : QWEN4_MODEL_DIR_NAME
  const targetDir = path.join(homeDir, ".openagents", "models", dirName)
  await fsp.rm(targetDir, { recursive: true, force: true })
  return { deletedDir: targetDir }
}

/**
 * Re-verify / re-download a model:
 * - For `local/pq4a` when base GGUF is already present, refreshes the latest `PQ4A 1217`
 *   surgical LoRA (`v35_L11_24`) cleanly without wiping 33 GB of intact base shards unless
 *   `cleanAll` is true; otherwise clears manifests and starts/resumes full pack download.
 */
export async function redownloadManagedLocalModel(
  modelId: ManagedModelId,
  options: {
    readonly homeDir?: string | undefined
    readonly env?: NodeJS.ProcessEnv | undefined
    readonly fetchImpl?: typeof fetch | undefined
    readonly cleanAll?: boolean | undefined
    readonly onCompleted?: (() => void | Promise<void>) | undefined
  } = {}
): Promise<{ readonly snapshot: ActiveModelDownloadSnapshot; readonly promise: Promise<void> }> {
  const homeDir = options.homeDir ?? os.homedir()
  pauseBackgroundModelDownload(modelId)

  if (options.cleanAll) {
    await deleteManagedLocalModel(modelId, { homeDir, fetchImpl: options.fetchImpl })
    return startBackgroundModelPackDownload(modelId, options)
  }

  const dirName =
    modelId === "local/mistral-5-nano"
      ? MISTRAL_5_NANO_MODEL_DIR_NAME
      : modelId === "local/muse-glimmer-1.5"
        ? MUSE_GLIMMER_1_5_MODEL_DIR_NAME
        : QWEN4_MODEL_DIR_NAME
  const targetDir = path.join(homeDir, ".openagents", "models", dirName)

  if (modelId === "local/pq4a") {
    const bundledBinDirs = resolveBundledPsionicBinDirs({ env: options.env })
    const qwenPaths = resolveSharedQwen4Paths({ homeDir, env: options.env, bundledBinDirs })
    if (qwenPaths.modelPath) {
      const loraDir = path.join(targetDir, "psionic-surgical-lora")
      await fsp.rm(loraDir, { recursive: true, force: true }).catch(() => {})
      return startBackgroundPq4aLoraUpgrade({
        homeDir,
        fetchImpl: options.fetchImpl,
        onCompleted: async () => {
          if (options.fetchImpl === undefined) {
            await ensurePq4aDflash2Companion({ homeDir, env: options.env }).catch(() => {})
          }
          await options.onCompleted?.()
        }
      })
    }
  }

  // Remove any stale `.manifest.json` files so `PsionicModelStore` re-verifies every shard & companion
  try {
    const entries = await fsp.readdir(targetDir)
    for (const entry of entries) {
      if (entry.endsWith("manifest.json")) {
        await fsp.unlink(path.join(targetDir, entry)).catch(() => {})
      }
    }
  } catch {
    // targetDir may not exist yet
  }
  return startBackgroundModelPackDownload(modelId, options)
}
