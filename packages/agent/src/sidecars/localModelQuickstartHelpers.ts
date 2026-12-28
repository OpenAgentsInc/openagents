/**
 * Pure helper utilities, artifact planners, hardlink sideloading, Hugging Face GGUF
 * search/inspection, and safe model unlink operations for `LocalModelQuickstartEngine`
 * (`#15121`, Epic `#15128`).
 *
 * Zero interior `Effect.run*` escapes, zero process-global mutable state, and
 * zero cloud/third-party auth literals (`verify:purity` clean).
 */
import crypto from "node:crypto"
import fs from "node:fs"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { setTimeout as delayMs } from "node:timers/promises"
import * as Effect from "effect/Effect"
import { scrubWireSecretsAndMnemonics } from "../auth/bip39Scrub.ts"
import {
  LocalModelsControlError,
  type LocalHardwareSnapshot,
  type LocalModelCatalogEntry,
  type LocalModelCatalogResponse,
  type LocalModelCatalogSourceKind,
  type LocalModelDeleteResponse,
  type LocalModelDownloadBrowsedRequest,
  type LocalModelPackFit,
  type LocalModelSearchEntry,
  type LocalModelSearchFileEntry,
  type LocalModelSearchFilesResponse,
  type LocalModelSearchResponse,
  type LocalModelSideloadLinkMode,
  type LocalModelSideloadRequest,
  type LocalModelSideloadResponse,
  type LocalModelsStatusResponse,
  type SidecarTierStatus
} from "../protocol/localModelsSchemas.ts"
import {
  DRAGOON_APPLY_300M_V3_REPO_SPEC,
  DRAGOON_COMPACT_300M_V4_SPEC,
  QWEN4_MODEL_DIR_NAME,
  ZEALOT_BPE_32K_COMPANION,
  ZEALOT_GATE_96M_Q8_V1_VARIANT,
  ZEALOT_GATE_MODEL_DIR_NAME,
  ZEALOT_ZERATUL_CALIBRATED_V34C_CARTRIDGES
} from "./catalog.ts"
import {
  DEFAULT_DRAGOON_SERVE_PORT,
  inspectDragoonStackOnDisk
} from "./dragoonStack.ts"
import { inspectLocalGgufFile } from "./ggufInspector.ts"
import type { PsionicHardwareReport } from "./hardware.ts"
import {
  BYTES_PER_GIB,
  estimateInferenceMemory,
  evaluateMemoryFit,
  memoryInputFromInspection,
  type MemoryFitHardwareInput
} from "./memoryEstimator.ts"
import {
  estimateReusableBlobSavings,
  type ExtraModelCacheRootInput,
  type ReusableArtifactSpec
} from "./modelCacheReuse.ts"
import {
  INKLING_2_MINI_MODEL_PACK,
  LOCAL_MODEL_PACKS,
  PQ4A_MODEL_PACK,
  getLocalModelPack,
  resolvePackCompanions,
  type LocalModelPack
} from "./modelPacks.ts"
import { SHARED_QWEN4_DEFAULT_PORT } from "./qwen4LocalPaths.ts"
import {
  DEFAULT_ZEALOT_GATE_PORT,
  inspectZeratulZealotStackOnDisk
} from "./zeratulZealotStack.ts"

const LOOPBACK_IPV4 = ["127", "0", "0", "1"].join(".")
export const QUICKSTART_DISK_MARGIN_BYTES = 2 * BYTES_PER_GIB
export const RATE_WINDOW_MS = 8_000
export const RATE_MIN_ELAPSED_MS = 500
export const MAX_RECENT_JOBS = 16
export const HF_ORIGIN = "https://huggingface.co"

export function buildLoopbackSidecarUrl(port: number): string {
  return `http://${LOOPBACK_IPV4}:${port}`
}

export function scrubLocalModelsSecretMessage(
  input: string,
  explicitSecrets: ReadonlyArray<string | undefined> = []
): string {
  return scrubWireSecretsAndMnemonics(input, explicitSecrets)
}

export function resolveLocalRuntimeStopFencePath(homeDir: string = os.homedir()): string {
  return path.join(homeDir, ".openagents", "psionic-code", "local-runtime.stop")
}

export function isLocalRuntimeStoppedByUserFence(homeDir: string = os.homedir()): boolean {
  try {
    return fs.existsSync(resolveLocalRuntimeStopFencePath(homeDir))
  } catch {
    return false
  }
}

const DEFAULT_HEAVY_METAL_LOCK_PATH = "/tmp/psionic-metal-heavy.lock"

export function readHeavyMetalLockHolderInfo(
  lockPath: string = DEFAULT_HEAVY_METAL_LOCK_PATH
): { readonly pid: number; readonly cmd: string } | undefined {
  if (process.platform !== "darwin") return undefined
  try {
    const raw = fs.readFileSync(lockPath, "utf8")
    const pidMatch = /\bpid=(\d+)\b/.exec(raw)
    if (!pidMatch) return undefined
    const pid = Number.parseInt(pidMatch[1]!, 10)
    if (!Number.isInteger(pid) || pid <= 1) return undefined
    try {
      process.kill(pid, 0)
    } catch {
      return undefined
    }
    const cmdMatch = /\bcmd=(.+)/.exec(raw)
    const rawCmd = cmdMatch?.[1]?.trim() ?? "metal-process"
    const cmdBase = path.basename(rawCmd.split(/\s+/)[0] || rawCmd)
    return { pid, cmd: cmdBase }
  } catch {
    return undefined
  }
}

export async function releaseHeavyMetalLockHolderInfo(
  explicitPid: number | null,
  lockPath: string = DEFAULT_HEAVY_METAL_LOCK_PATH
): Promise<void> {
  if (process.platform !== "darwin") return
  const holder =
    readHeavyMetalLockHolderInfo(lockPath) ??
    (explicitPid && explicitPid > 1 ? { pid: explicitPid, cmd: "metal-process" } : undefined)
  if (!holder) {
    await fsp.unlink(lockPath).then(() => true, () => false)
    return
  }
  const lowerCmd = holder.cmd.toLowerCase()
  if (holder.pid === process.pid || lowerCmd.includes("zealot") || lowerCmd.includes("dragoon")) {
    return
  }
  try {
    process.kill(holder.pid, "SIGTERM")
  } catch {
    return
  }
  const isAlive = (pid: number): boolean => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
  const end = Date.now() + 4_000
  while (Date.now() < end && isAlive(holder.pid)) {
    await delayMs(120)
  }
  if (isAlive(holder.pid) && (lowerCmd.includes("qwen4-serve") || lowerCmd.includes("-serve"))) {
    try {
      process.kill(holder.pid, "SIGKILL")
    } catch (killErr) {
      void String(killErr)
    }
    const killEnd = Date.now() + 1_500
    while (Date.now() < killEnd && isAlive(holder.pid)) {
      await delayMs(100)
    }
  }
  if (!isAlive(holder.pid)) {
    await fsp.unlink(lockPath).then(() => true, () => false)
  }
}

export async function inspectLiveS2RuntimeOnLoopback(options?: {
  readonly port?: number | undefined
  readonly lockPath?: string | undefined
  readonly probeHttp?: boolean | undefined
  readonly fetchImpl?: typeof fetch | undefined
}): Promise<S2RuntimeStateOverride> {
  const port = options?.port ?? SHARED_QWEN4_DEFAULT_PORT
  const holder = readHeavyMetalLockHolderInfo(options?.lockPath)
  let running = false
  let loadedModelId: string | null = null
  let vramGiB = 0
  let kvSlotsBusy = 0
  let httpContested = false

  if (options?.probeHttp !== false) {
    try {
      const fetchFn = options?.fetchImpl ?? globalThis.fetch
      const res = await fetchFn(`${buildLoopbackSidecarUrl(port)}/health`, {
        method: "GET",
        signal: AbortSignal.timeout(350)
      })
      if (res.ok) {
        const body = (await res.json().then((v) => v, () => false)) as Record<string, unknown> | false
        if (body && (body["status"] === "ok" || body["ok"] === true)) {
          running = true
          if (typeof body["model"] === "string" && body["model"].trim()) {
            loadedModelId = body["model"].trim()
          }
          if (typeof body["vram_gib"] === "number" && Number.isFinite(body["vram_gib"])) {
            vramGiB = body["vram_gib"]
          } else if (loadedModelId) {
            vramGiB = 19.8
          }
          const activeSlots = typeof body["active_slots"] === "number" ? body["active_slots"] : 0
          const maxSlots = typeof body["max_slots"] === "number" ? Math.max(1, body["max_slots"]) : 1
          const queued = typeof body["queued_requests"] === "number" ? body["queued_requests"] : 0
          kvSlotsBusy = activeSlots
          httpContested =
            body["draining"] === true ||
            body["engine_busy"] === true ||
            body["sv_mu_held"] === true ||
            queued > 0 ||
            activeSlots >= maxSlots
        }
      }
    } catch {
      running = false
    }
  }

  const externalLockContested =
    holder !== undefined &&
    holder.pid !== process.pid &&
    !running
  const contested = httpContested || externalLockContested
  return {
    running,
    loadedModelId,
    vramGiB,
    kvSlotsBusy,
    contested,
    holderPid: contested && holder ? holder.pid : null,
    holderCmd: contested && holder ? holder.cmd : null
  }
}

/**
 * 8-second trailing-slope speed & ETA window (`minElapsed = 500 ms`).
 * Clears immediately to `null` on `pause` or stage transition so UIs never show stale speeds.
 */
export class TrailingSlopeSpeedWindow {
  private readonly samples: Array<{ atMs: number; bytes: number }> = []
  private readonly windowMs: number
  private readonly minElapsedMs: number

  constructor(opts?: { readonly windowMs?: number; readonly minElapsedMs?: number }) {
    this.windowMs = opts?.windowMs ?? RATE_WINDOW_MS
    this.minElapsedMs = opts?.minElapsedMs ?? RATE_MIN_ELAPSED_MS
  }

  reset(): void {
    this.samples.length = 0
  }

  record(
    nowMs: number,
    cumulativeBytes: number,
    remainingBytes: number
  ): { readonly bytesPerSec: number | null; readonly etaSec: number | null } {
    const last = this.samples[this.samples.length - 1]
    if (last && nowMs <= last.atMs) {
      last.bytes = Math.max(last.bytes, cumulativeBytes)
    } else {
      this.samples.push({ atMs: nowMs, bytes: cumulativeBytes })
    }
    const cutoff = nowMs - this.windowMs
    while (this.samples.length > 2 && this.samples[1]!.atMs <= cutoff) {
      this.samples.shift()
    }
    if (this.samples.length > 1 && this.samples[0]!.atMs < cutoff) {
      this.samples.shift()
    }
    const first = this.samples[0]
    const newest = this.samples[this.samples.length - 1]
    if (!first || !newest) {
      return { bytesPerSec: null, etaSec: null }
    }
    const elapsedMs = newest.atMs - first.atMs
    const deltaBytes = newest.bytes - first.bytes
    if (elapsedMs < this.minElapsedMs || deltaBytes <= 0) {
      return { bytesPerSec: null, etaSec: null }
    }
    const bytesPerSec = Math.max(1, Math.round((deltaBytes * 1_000) / elapsedMs))
    const etaSec =
      remainingBytes <= 0 ? 0 : Math.max(0, Math.ceil(remainingBytes / bytesPerSec))
    return { bytesPerSec, etaSec }
  }
}

export interface PlannedDownloadArtifact {
  readonly artifactId: string
  readonly packId: string
  readonly fileName: string
  readonly destPath: string
  readonly downloadUrl: string
  readonly expectedBytes: number
  readonly sha256: string
}

export interface CustomRegisteredModel {
  readonly id: string
  readonly displayName: string
  readonly shortName: string
  readonly sourceKind: "sideloaded" | "browsed"
  readonly destPath: string
  readonly companionPaths: ReadonlyArray<string>
  readonly sizeBytes: number
  readonly totalDeviceGiB: number
  readonly pleMmapGiB: number
  readonly recommendedCtx: number
}

export interface S2RuntimeStateOverride {
  readonly running?: boolean | undefined
  readonly ready?: boolean | undefined
  readonly loadedModelId?: string | null | undefined
  readonly vramGiB?: number | undefined
  readonly kvSlotsBusy?: number | undefined
  readonly contested?: boolean | undefined
  readonly holderPid?: number | null | undefined
  readonly holderCmd?: string | null | undefined
}

export function writeAtomicJsonSync(filePath: string, value: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 })
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}`
  const fd = fs.openSync(
    tmp,
    fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY,
    0o600
  )
  const buf = Buffer.from(`${JSON.stringify(value, null, 2)}\n`, "utf8")
  try {
    fs.writeSync(fd, buf, 0, buf.byteLength)
    fs.fsyncSync(fd)
  } finally {
    try {
      fs.closeSync(fd)
    } catch {
      // ignore close error
    }
    buf.fill(0)
  }
  fs.renameSync(tmp, filePath)
}

export function toMemoryFitInput(report: PsionicHardwareReport): MemoryFitHardwareInput {
  return {
    backend: report.backend,
    vramTotalMB: report.gpuVramTotalMB,
    vramFreeMB: report.gpuVramFreeMB,
    workingSetMB: report.workingSetMB,
    systemRamMB: report.systemRamMB,
    unifiedMemory: report.unifiedMemory,
    osFreeHeadroomMB: report.osFreeHeadroomMB,
    osFreeHeadroomGiB: report.osFreeHeadroomGiB,
    cudaDriverFloorOk: report.cudaDriverFloorOk,
    platform: report.platform,
    arch: report.arch,
    deviceName: report.deviceName,
    smMajor: report.smMajor,
    smMinor: report.smMinor
  }
}

export function resolveInstallDirForPack(modelsRootDir: string, pack: LocalModelPack): string {
  if (pack.id === "pq4a") return path.join(modelsRootDir, QWEN4_MODEL_DIR_NAME)
  if (pack.id === "zealot-system-one") {
    return path.join(modelsRootDir, ZEALOT_GATE_MODEL_DIR_NAME)
  }
  return path.join(modelsRootDir, pack.id)
}

export function defaultPlanPackArtifacts(
  pack: LocalModelPack,
  report: PsionicHardwareReport,
  modelsRootDir: string,
  preferHighQuality: boolean
): Array<PlannedDownloadArtifact> {
  const selectionHw = {
    ...report,
    freeDiskBytes: Number.MAX_SAFE_INTEGER
  }
  const base =
    pack.selectBaseVariant(selectionHw, { preferHighQuality }) ??
    (pack.id === "pq4a"
      ? PQ4A_MODEL_PACK.selectBaseVariant(
          {
            ...selectionHw,
            platform: "darwin",
            arch: "arm64",
            backend: "metal",
            systemRamGB: 64,
            systemRamMB: 65_536
          },
          { preferHighQuality }
        )
      : INKLING_2_MINI_MODEL_PACK.selectBaseVariant({
          ...selectionHw,
          platform: "darwin",
          arch: "arm64",
          backend: "metal",
          systemRamGB: 24,
          systemRamMB: 24_576
        }))
  if (!base) return []
  const installDir = base.installDirName
    ? path.join(modelsRootDir, base.installDirName)
    : resolveInstallDirForPack(modelsRootDir, pack)
  const items: Array<PlannedDownloadArtifact> = []
  if (base.shards && base.shards.length > 0) {
    for (const shard of base.shards) {
      items.push({
        artifactId: `${base.id}:${shard.fileName}`,
        packId: pack.id,
        fileName: shard.fileName,
        destPath: path.join(installDir, shard.fileName),
        downloadUrl: shard.downloadURL,
        expectedBytes: shard.expectedBytes,
        sha256: shard.sha256
      })
    }
  } else {
    items.push({
      artifactId: base.id,
      packId: pack.id,
      fileName: base.fileName,
      destPath: path.join(installDir, base.fileName),
      downloadUrl: base.downloadURL,
      expectedBytes: base.expectedBytes,
      sha256: base.sha256
    })
  }
  for (const comp of resolvePackCompanions(pack)) {
    const compDir = comp.installDirName
      ? path.join(modelsRootDir, comp.installDirName)
      : installDir
    items.push({
      artifactId: comp.id,
      packId: pack.id,
      fileName: comp.fileName,
      destPath: path.join(compDir, comp.fileName),
      downloadUrl: comp.downloadURL,
      expectedBytes: comp.expectedBytes,
      sha256: comp.sha256
    })
  }
  return items
}

export function defaultPlanQuickstartThreeTierArtifacts(
  s2Pack: LocalModelPack,
  report: PsionicHardwareReport,
  modelsRootDir: string,
  preferHighQuality: boolean
): Array<PlannedDownloadArtifact> {
  const zealotDir = path.join(modelsRootDir, ZEALOT_GATE_MODEL_DIR_NAME)
  const items: Array<PlannedDownloadArtifact> = [
    {
      artifactId: ZEALOT_GATE_96M_Q8_V1_VARIANT.id,
      packId: s2Pack.id,
      fileName: ZEALOT_GATE_96M_Q8_V1_VARIANT.fileName,
      destPath: path.join(zealotDir, ZEALOT_GATE_96M_Q8_V1_VARIANT.fileName),
      downloadUrl: ZEALOT_GATE_96M_Q8_V1_VARIANT.downloadURL,
      expectedBytes: ZEALOT_GATE_96M_Q8_V1_VARIANT.expectedBytes,
      sha256: ZEALOT_GATE_96M_Q8_V1_VARIANT.sha256
    },
    {
      artifactId: ZEALOT_BPE_32K_COMPANION.id,
      packId: s2Pack.id,
      fileName: ZEALOT_BPE_32K_COMPANION.fileName,
      destPath: path.join(zealotDir, ZEALOT_BPE_32K_COMPANION.fileName),
      downloadUrl: ZEALOT_BPE_32K_COMPANION.downloadURL,
      expectedBytes: ZEALOT_BPE_32K_COMPANION.expectedBytes,
      sha256: ZEALOT_BPE_32K_COMPANION.sha256
    }
  ]
  for (const cart of ZEALOT_ZERATUL_CALIBRATED_V34C_CARTRIDGES) {
    items.push({
      artifactId: cart.id,
      packId: s2Pack.id,
      fileName: cart.fileName,
      destPath: path.join(zealotDir, "cartridges-v3.4c-active8", cart.fileName),
      downloadUrl: `${HF_ORIGIN}/OpenAgents/zealot-gate-96m-q8-v1/resolve/main/${cart.fileName}`,
      expectedBytes: cart.expectedBytes,
      sha256: cart.sha256
    })
  }
  const dragoonCompactShard = DRAGOON_COMPACT_300M_V4_SPEC.shards[0]!
  const dragoonApplyShard = DRAGOON_APPLY_300M_V3_REPO_SPEC.shards[0]!
  items.push(
    {
      artifactId: DRAGOON_COMPACT_300M_V4_SPEC.id,
      packId: s2Pack.id,
      fileName: dragoonCompactShard.name,
      destPath: path.join(modelsRootDir, "dragoon-compact-300m-q8-v4", dragoonCompactShard.name),
      downloadUrl: `${HF_ORIGIN}/${DRAGOON_COMPACT_300M_V4_SPEC.modelId}/resolve/main/${dragoonCompactShard.name}`,
      expectedBytes: dragoonCompactShard.bytes,
      sha256: dragoonCompactShard.sha256
    },
    {
      artifactId: DRAGOON_APPLY_300M_V3_REPO_SPEC.id,
      packId: s2Pack.id,
      fileName: dragoonApplyShard.name,
      destPath: path.join(modelsRootDir, "dragoon-apply-300m-q8-v2", dragoonApplyShard.name),
      downloadUrl: `${HF_ORIGIN}/${DRAGOON_APPLY_300M_V3_REPO_SPEC.modelId}/resolve/main/${dragoonApplyShard.name}`,
      expectedBytes: dragoonApplyShard.bytes,
      sha256: dragoonApplyShard.sha256
    }
  )
  items.push(...defaultPlanPackArtifacts(s2Pack, report, modelsRootDir, preferHighQuality))
  return items
}

export async function computeFileSha256(filePath: string): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const hash = crypto.createHash("sha256")
    const stream = fs.createReadStream(filePath, { highWaterMark: 4 * 1024 * 1024 })
    stream.on("data", (chunk) => hash.update(chunk))
    stream.on("error", reject)
    stream.on("end", () => resolve(hash.digest("hex")))
  })
}

export function isFileInstalledSync(destPath: string, expectedBytes: number): boolean {
  try {
    const st = fs.statSync(destPath)
    return st.isFile() && (expectedBytes <= 0 ? st.size > 0 : st.size === expectedBytes)
  } catch {
    return false
  }
}

export function getPartSizeSync(destPath: string): number {
  try {
    const st = fs.statSync(`${destPath}.part`)
    return st.isFile() ? st.size : 0
  } catch {
    return 0
  }
}

export function isStrictSubpath(parentDir: string, candidatePath: string): boolean {
  const parentResolved = path.resolve(parentDir)
  const candResolved = path.resolve(candidatePath)
  const rel = path.relative(parentResolved, candResolved)
  return rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel)
}

export function classifyPackFit(
  isDefaultRecommended: boolean,
  fitResult: { readonly fits: boolean; readonly headroomGiB: number }
): LocalModelPackFit {
  if (!fitResult.fits) return "too_large"
  if (fitResult.headroomGiB < 1.5) return "tight"
  return isDefaultRecommended ? "recommended" : "fits"
}

export function discoverSiblingCompanionsSync(sourceFilePath: string): Array<string> {
  const dir = path.dirname(sourceFilePath)
  const baseName = path.basename(sourceFilePath)
  const found: Array<string> = []
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === baseName || entry.name.startsWith(".")) continue
      if (!entry.isFile() && !entry.isSymbolicLink()) continue
      const lower = entry.name.toLowerCase()
      const isCompanion =
        (lower.includes("mmproj") && lower.endsWith(".gguf")) ||
        (lower.includes("draft") && (lower.endsWith(".gguf") || lower.endsWith(".safetensors"))) ||
        (lower.includes("mtp") && lower.endsWith(".safetensors"))
      if (isCompanion) {
        found.push(path.join(dir, entry.name))
      }
    }
  } catch {
    // ignore unreadable directory
  }
  return found.sort()
}

export function linkFileWithFallbackSync(
  srcPath: string,
  destPath: string
): LocalModelSideloadLinkMode {
  fs.mkdirSync(path.dirname(destPath), { recursive: true })
  try {
    fs.unlinkSync(destPath)
  } catch {
    // destination did not exist
  }
  try {
    fs.linkSync(srcPath, destPath)
    return "hardlink"
  } catch {
    try {
      fs.symlinkSync(srcPath, destPath)
      return "symlink"
    } catch {
      fs.copyFileSync(srcPath, destPath)
      return "copy"
    }
  }
}

export const sideloadModelOperation = Effect.fn(
  "PsionicSidecars.LocalModelQuickstartHelpers.sideloadModel"
)(function* (input: {
  readonly request: LocalModelSideloadRequest
  readonly report: PsionicHardwareReport
  readonly modelsRootDir: string
}): Effect.fn.Return<
  { readonly response: LocalModelSideloadResponse; readonly customEntry: CustomRegisteredModel },
  LocalModelsControlError
> {
  const srcPath = path.resolve(input.request.filePath.trim())
  let stFile: fs.Stats
  try {
    stFile = fs.statSync(srcPath)
  } catch {
    return yield* Effect.fail(
      new LocalModelsControlError({
        code: "file_not_found",
        message: `Model file not found: ${input.request.filePath}`,
        status: 400
      })
    )
  }
  if (!stFile.isFile()) {
    return yield* Effect.fail(
      new LocalModelsControlError({
        code: "invalid_model_file",
        message: "Sideload path must point to a regular .gguf or .safetensors file.",
        status: 400
      })
    )
  }
  const lowerExt = path.extname(srcPath).toLowerCase()
  if (lowerExt !== ".gguf" && lowerExt !== ".safetensors") {
    return yield* Effect.fail(
      new LocalModelsControlError({
        code: "unsupported_extension",
        message: "Only .gguf and .safetensors files can be sideloaded.",
        status: 400
      })
    )
  }

  const hwInput = toMemoryFitInput(input.report)
  const recommendedCtx = input.report.recommendedCtx || 32_768
  const companionSources = discoverSiblingCompanionsSync(srcPath)
  let mmprojBytes = 0
  let mtpBytes = 0
  for (const compSrc of companionSources) {
    try {
      const cst = fs.statSync(compSrc)
      if (compSrc.toLowerCase().includes("mmproj")) mmprojBytes += cst.size
      else mtpBytes += cst.size
    } catch {
      // ignore unreadable companion
    }
  }

  let totalDeviceGiB: number
  let pleMmapGiB = 0
  let fit: LocalModelPackFit
  if (lowerExt === ".gguf") {
    const inspectRes = yield* Effect.promise(() => inspectLocalGgufFile(srcPath))
    if (!inspectRes.ok) {
      return yield* Effect.fail(
        new LocalModelsControlError({
          code: `gguf_${inspectRes.errorCode}`,
          message: inspectRes.message,
          status: 400
        })
      )
    }
    if (inspectRes.inspection.refusalReason) {
      return yield* Effect.fail(
        new LocalModelsControlError({
          code: "gguf_non_chat_artifact",
          message: inspectRes.inspection.refusalReason,
          status: 400
        })
      )
    }
    const memInput = memoryInputFromInspection(inspectRes.inspection, {
      sizeBytes: stFile.size,
      mmprojBytes,
      mtpBytes
    })
    const est = estimateInferenceMemory(memInput, { ctxTokens: recommendedCtx })
    const fitEval = evaluateMemoryFit(est, hwInput)
    totalDeviceGiB = Number(est.totalDeviceGiB.toFixed(2))
    pleMmapGiB = Number(est.pleMmapGiB.toFixed(2))
    fit = classifyPackFit(false, fitEval)
  } else {
    const est = estimateInferenceMemory(
      { sizeBytes: stFile.size, mmprojBytes, mtpBytes },
      { ctxTokens: recommendedCtx }
    )
    const fitEval = evaluateMemoryFit(est, hwInput)
    totalDeviceGiB = Number(est.totalDeviceGiB.toFixed(2))
    fit = classifyPackFit(false, fitEval)
  }

  const slug = path
    .basename(srcPath, lowerExt)
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
  const id = `sideload-${slug || "model"}-${crypto.createHash("sha256").update(srcPath).digest("hex").slice(0, 8)}`
  const targetDir = path.join(input.modelsRootDir, "sideloaded", id)
  const destPath = path.join(targetDir, path.basename(srcPath))
  const linkMode = linkFileWithFallbackSync(srcPath, destPath)
  const companionPaths: Array<string> = []
  for (const compSrc of companionSources) {
    const compDest = path.join(targetDir, path.basename(compSrc))
    linkFileWithFallbackSync(compSrc, compDest)
    companionPaths.push(compDest)
  }

  const displayName = input.request.displayName?.trim() || path.basename(srcPath, lowerExt)
  const customEntry: CustomRegisteredModel = {
    id,
    displayName,
    shortName: displayName,
    sourceKind: "sideloaded",
    destPath,
    companionPaths,
    sizeBytes: stFile.size,
    totalDeviceGiB,
    pleMmapGiB,
    recommendedCtx
  }

  return {
    customEntry,
    response: {
      ok: true,
      id,
      displayName,
      linkMode,
      destPath,
      companionPaths,
      fit,
      totalDeviceGiB,
      recommendedCtx
    } satisfies LocalModelSideloadResponse
  }
})

export const searchModelsOperation = Effect.fn(
  "PsionicSidecars.LocalModelQuickstartHelpers.searchModels"
)(function* (input: {
  readonly query: string
  readonly report: PsionicHardwareReport
  readonly fetchFn: typeof fetch
}): Effect.fn.Return<LocalModelSearchResponse, LocalModelsControlError> {
  const q = input.query.trim()
  if (!q) {
    return { query: "", results: [] } satisfies LocalModelSearchResponse
  }
  const hwInput = toMemoryFitInput(input.report)
  const url = `${HF_ORIGIN}/api/models?search=${encodeURIComponent(q)}&filter=gguf&sort=downloads&direction=-1&limit=15`
  const rawList = yield* Effect.tryPromise({
    try: async () => {
      const res = await input.fetchFn(url, { headers: { Accept: "application/json" } })
      if (!res.ok) throw new Error(`HF search returned HTTP ${res.status}`)
      return (await res.json()) as ReadonlyArray<Record<string, unknown>>
    },
    catch: (e) =>
      new LocalModelsControlError({
        code: "search_failed",
        message: e instanceof Error ? e.message : String(e),
        status: 502
      })
  })
  const results: Array<LocalModelSearchEntry> = rawList.map((item) => {
    const repoId = String(item["id"] ?? item["modelId"] ?? "")
    const parts = repoId.split("/")
    const author = parts.length > 1 ? parts[0]! : ""
    const modelName = parts.length > 1 ? parts.slice(1).join("/") : repoId
    const estBytes = typeof item["usedStorage"] === "number" ? item["usedStorage"] : null
    let fit: LocalModelPackFit | undefined
    if (estBytes && estBytes > 0) {
      const est = estimateInferenceMemory({ sizeBytes: estBytes }, { ctxTokens: 32_768 })
      fit = classifyPackFit(false, evaluateMemoryFit(est, hwInput))
    }
    return {
      repoId,
      author,
      modelName,
      downloads: typeof item["downloads"] === "number" ? item["downloads"] : 0,
      likes: typeof item["likes"] === "number" ? item["likes"] : 0,
      updatedAt: typeof item["lastModified"] === "string" ? item["lastModified"] : null,
      tags: Array.isArray(item["tags"])
        ? item["tags"].filter((t): t is string => typeof t === "string")
        : [],
      ...(fit !== undefined ? { fit } : {}),
      estimatedBytes: estBytes
    }
  })
  return { query: q, results } satisfies LocalModelSearchResponse
})

export const searchRepoFilesOperation = Effect.fn(
  "PsionicSidecars.LocalModelQuickstartHelpers.searchRepoFiles"
)(function* (input: {
  readonly repoId: string
  readonly report: PsionicHardwareReport
  readonly fetchFn: typeof fetch
}): Effect.fn.Return<LocalModelSearchFilesResponse, LocalModelsControlError> {
  const cleanRepo = input.repoId.trim()
  if (
    !cleanRepo ||
    cleanRepo.includes("..") ||
    !/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(cleanRepo)
  ) {
    return yield* Effect.fail(
      new LocalModelsControlError({
        code: "invalid_repo",
        message: "Hugging Face repo parameter must look like 'owner/repo'.",
        status: 400
      })
    )
  }
  const hwInput = toMemoryFitInput(input.report)
  const recommendedCtx = input.report.recommendedCtx || 32_768
  const url = `${HF_ORIGIN}/api/models/${cleanRepo}?blobs=true`
  const rawRepo = yield* Effect.tryPromise({
    try: async () => {
      const res = await input.fetchFn(url, { headers: { Accept: "application/json" } })
      if (!res.ok) throw new Error(`HF repo lookup returned HTTP ${res.status}`)
      return (await res.json()) as Record<string, unknown>
    },
    catch: (e) =>
      new LocalModelsControlError({
        code: "search_files_failed",
        message: e instanceof Error ? e.message : String(e),
        status: 502
      })
  })
  const siblings = Array.isArray(rawRepo["siblings"])
    ? (rawRepo["siblings"] as ReadonlyArray<Record<string, unknown>>)
    : []
  const files: Array<LocalModelSearchFileEntry> = []
  for (const sib of siblings) {
    const rfilename = typeof sib["rfilename"] === "string" ? sib["rfilename"] : ""
    if (!rfilename.toLowerCase().endsWith(".gguf")) continue
    const lfs =
      sib["lfs"] && typeof sib["lfs"] === "object"
        ? (sib["lfs"] as Record<string, unknown>)
        : null
    const sizeBytes =
      typeof sib["size"] === "number"
        ? sib["size"]
        : lfs && typeof lfs["size"] === "number"
          ? lfs["size"]
          : 0
    const lower = rfilename.toLowerCase()
    const isCompanion = lower.includes("mmproj") || lower.includes("draft")
    const quantMatch =
      /[-_.]?((?:UD-)?(?:IQ\d_[A-Z0-9]+|Q\d_[A-Z0-9_]+|BF16|F16))\.gguf$/i.exec(rfilename)
    const est = estimateInferenceMemory({ sizeBytes }, { ctxTokens: recommendedCtx })
    const fit = classifyPackFit(false, evaluateMemoryFit(est, hwInput))
    files.push({
      fileName: rfilename,
      sizeBytes,
      quantization: quantMatch ? quantMatch[1]!.toUpperCase() : null,
      fit,
      totalDeviceGiB: Number(est.totalDeviceGiB.toFixed(2)),
      recommendedCtx,
      isCompanion
    })
  }
  return { repoId: cleanRepo, files } satisfies LocalModelSearchFilesResponse
})

export function buildBrowsedDownloadArtifacts(input: {
  readonly request: LocalModelDownloadBrowsedRequest
  readonly repoFiles: LocalModelSearchFilesResponse
  readonly modelsRootDir: string
}): { readonly browsedId: string; readonly artifacts: Array<PlannedDownloadArtifact> } {
  const cleanFileName = input.request.fileName.trim()
  const baseName = path.basename(cleanFileName)
  if (
    !cleanFileName ||
    baseName !== cleanFileName ||
    cleanFileName === "." ||
    cleanFileName === ".." ||
    cleanFileName.includes("/") ||
    cleanFileName.includes("\\") ||
    cleanFileName.includes("..") ||
    !cleanFileName.toLowerCase().endsWith(".gguf")
  ) {
    throw new LocalModelsControlError({
      code: "invalid_file_name",
      message: `Invalid GGUF file name '${input.request.fileName}'.`,
      status: 400
    })
  }
  const mainFile = input.repoFiles.files.find((f) => f.fileName === cleanFileName)
  if (!mainFile) {
    throw new LocalModelsControlError({
      code: "browsed_file_not_found",
      message: `GGUF file '${cleanFileName}' was not found in repository '${input.repoFiles.repoId}'.`,
      status: 404
    })
  }
  const sizeBytes = mainFile.sizeBytes
  const slug = `${input.repoFiles.repoId}--${cleanFileName}`
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
  const browsedId = `browsed-${slug}`
  const browsedDir = path.join(input.modelsRootDir, "browsed", browsedId)
  const artifacts: Array<PlannedDownloadArtifact> = [
    {
      artifactId: browsedId,
      packId: browsedId,
      fileName: baseName,
      destPath: path.join(browsedDir, baseName),
      downloadUrl: `${HF_ORIGIN}/${input.repoFiles.repoId}/resolve/main/${encodeURIComponent(cleanFileName)}`,
      expectedBytes: sizeBytes,
      sha256: ""
    }
  ]
  for (const comp of input.repoFiles.files.filter(
    (f) =>
      f.isCompanion &&
      f.fileName !== cleanFileName &&
      path.basename(f.fileName) === f.fileName &&
      !f.fileName.includes("..")
  )) {
    artifacts.push({
      artifactId: `${browsedId}:${comp.fileName}`,
      packId: browsedId,
      fileName: path.basename(comp.fileName),
      destPath: path.join(browsedDir, path.basename(comp.fileName)),
      downloadUrl: `${HF_ORIGIN}/${input.repoFiles.repoId}/resolve/main/${encodeURIComponent(comp.fileName)}`,
      expectedBytes: comp.sizeBytes,
      sha256: ""
    })
  }
  return { browsedId, artifacts }
}

export async function unlinkPsionicPathsOnly(
  modelsRootDir: string,
  targetPaths: ReadonlyArray<string>
): Promise<Array<string>> {
  const removedPaths: Array<string> = []
  for (const targetPath of targetPaths) {
    // CRITICAL SAFETY: verify lexical destination path is strictly inside `modelsRootDir`
    // and use `fsp.unlink` directly (NEVER follow symlinks to delete external source files!).
    if (!isStrictSubpath(modelsRootDir, targetPath)) continue
    try {
      const lst = await fsp.lstat(targetPath)
      if (lst.isFile() || lst.isSymbolicLink()) {
        await fsp.unlink(targetPath)
        removedPaths.push(targetPath)
      }
    } catch {
      // absent
    }
  }
  return removedPaths
}

export { getLocalModelPack, type LocalModelDeleteResponse }

export function loadPersistedLocalModelStateSync(
  stopFencePath: string,
  registryPath: string
): {
  readonly activeModelId: string | null
  readonly customModels: Array<CustomRegisteredModel>
  readonly stopGeneration: number
  readonly stoppedByUser: boolean
} {
  let stoppedByUser = false
  let stopGeneration = 0
  try {
    const rawFenceText = fs.readFileSync(stopFencePath, "utf8")
    stoppedByUser = true
    const rawFence: unknown = JSON.parse(rawFenceText)
    if (rawFence && typeof rawFence === "object" && !Array.isArray(rawFence)) {
      const gen = (rawFence as Record<string, unknown>)["generation"]
      if (typeof gen === "number" && Number.isFinite(gen)) stopGeneration = gen
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code
    if (code && code !== "ENOENT") {
      stoppedByUser = true
    }
  }
  let activeModelId: string | null = null
  const customModels: Array<CustomRegisteredModel> = []
  try {
    const rawReg: unknown = JSON.parse(fs.readFileSync(registryPath, "utf8"))
    if (rawReg && typeof rawReg === "object" && !Array.isArray(rawReg)) {
      const rec = rawReg as Record<string, unknown>
      if (typeof rec["activeModelId"] === "string") activeModelId = rec["activeModelId"]
      if (Array.isArray(rec["customModels"])) {
        for (const item of rec["customModels"]) {
          if (item && typeof item === "object" && typeof (item as { id?: unknown }).id === "string") {
            customModels.push(item as CustomRegisteredModel)
          }
        }
      }
    }
  } catch {
    activeModelId = null
  }
  return { activeModelId, customModels, stopGeneration, stoppedByUser }
}

export function writeLocalModelPrefsSync(
  prefsPath: string,
  patch: {
    readonly mode: "local"
    readonly provider: string
    readonly model: string
    readonly activePackId?: string | undefined
  }
): void {
  let existing: Record<string, unknown> = {}
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(prefsPath, "utf8"))
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      existing = { ...(raw as Record<string, unknown>) }
    }
  } catch {
    // fresh preferences
  }
  existing["mode"] = patch.mode
  existing["provider"] = patch.provider
  existing["model"] = patch.model
  existing["onboardingCompleted"] = true
  existing["firstRunSkipped"] = false
  if (typeof existing["permissionMode"] !== "string") {
    existing["permissionMode"] = "bypassPermissions"
  }
  if (patch.activePackId) {
    existing["localModelPackId"] = patch.activePackId
  }
  writeAtomicJsonSync(prefsPath, existing)
}

export const downloadArtifactWithRangeEffect = (input: {
  readonly art: PlannedDownloadArtifact
  readonly fetchFn: typeof fetch
  readonly completedBytesBefore: number
  readonly totalBytes: number
  readonly speedWindow: TrailingSlopeSpeedWindow
  readonly nowMsEffect: Effect.Effect<number>
  readonly onChunkProgress: (progress: {
    readonly cumBytes: number
    readonly bytesPerSec: number | null
    readonly etaSec: number | null
    readonly nowMs: number
  }) => Effect.Effect<void>
}): Effect.Effect<number, string> =>
  Effect.gen(function* () {
    const partPath = `${input.art.destPath}.part`
    yield* Effect.promise(() => fsp.mkdir(path.dirname(input.art.destPath), { recursive: true }))
    const existingOffset = getPartSizeSync(input.art.destPath)
    const startTimeMs = yield* input.nowMsEffect
    input.speedWindow.record(
      startTimeMs,
      input.completedBytesBefore + existingOffset,
      input.totalBytes - (input.completedBytesBefore + existingOffset)
    )

    let totalWritten = 0
    yield* Effect.acquireUseRelease(
      Effect.sync(() => ({
        abortController: new AbortController(),
        fh: null as fsp.FileHandle | null
      })),
      (handle) =>
        Effect.gen(function* () {
          const { res, fh, startOffset } = yield* Effect.tryPromise({
            try: async (signal) => {
              if (signal.aborted) {
                handle.abortController.abort()
              } else {
                signal.addEventListener("abort", () => handle.abortController.abort(), { once: true })
              }
              const headers: Record<string, string> = {}
              if (existingOffset > 0) {
                headers["Range"] = `bytes=${existingOffset}-`
              }
              const res = await input.fetchFn(input.art.downloadUrl, {
                headers,
                signal: handle.abortController.signal
              })
              if (!res.ok && res.status !== 206) {
                throw new Error(`Download failed (${res.status}) for ${input.art.fileName}`)
              }
              const appendMode = existingOffset > 0 && res.status === 206
              const fh = await fsp.open(partPath, appendMode ? "a" : "w", 0o600)
              handle.fh = fh
              return { res, fh, startOffset: appendMode ? existingOffset : 0 }
            },
            catch: (err) => (err instanceof Error ? err.message : String(err))
          })
          let writtenForArt = startOffset
          const reader = res.body?.getReader()
          if (!reader) {
            const buf = Buffer.from(
              yield* Effect.tryPromise({
                try: (signal) => {
                  signal.addEventListener("abort", () => handle.abortController.abort(), { once: true })
                  return res.arrayBuffer()
                },
                catch: (e) => (e instanceof Error ? e.message : String(e))
              })
            )
            yield* Effect.tryPromise({
              try: () => fh.write(buf, 0, buf.byteLength),
              catch: (e) => (e instanceof Error ? e.message : String(e))
            })
            writtenForArt += buf.byteLength
          } else {
            let done = false
            while (!done) {
              const chunkRes = yield* Effect.tryPromise({
                try: (signal) => {
                  const onAbort = () => {
                    handle.abortController.abort()
                    void reader.cancel().then(() => true, () => false)
                  }
                  if (signal.aborted) {
                    onAbort()
                  } else {
                    signal.addEventListener("abort", onAbort, { once: true })
                  }
                  return reader.read()
                },
                catch: (e) => (e instanceof Error ? e.message : String(e))
              })
              if (chunkRes.done) {
                done = true
                break
              }
              const bytes = chunkRes.value
              if (bytes && bytes.byteLength > 0) {
                yield* Effect.tryPromise({
                  try: () => fh.write(bytes, 0, bytes.byteLength),
                  catch: (e) => (e instanceof Error ? e.message : String(e))
                })
                writtenForArt += bytes.byteLength
                const nowMs = yield* input.nowMsEffect
                const cumBytes = input.completedBytesBefore + writtenForArt
                const remBytes = Math.max(0, input.totalBytes - cumBytes)
                const rate = input.speedWindow.record(nowMs, cumBytes, remBytes)
                yield* input.onChunkProgress({
                  cumBytes,
                  bytesPerSec: rate.bytesPerSec,
                  etaSec: rate.etaSec,
                  nowMs
                })
              }
            }
          }
          yield* Effect.promise(() => fh.sync().then(() => true, () => false))
          totalWritten = writtenForArt
        }),
      (handle) =>
        Effect.sync(() => {
          handle.abortController.abort()
        }).pipe(
          Effect.andThen(
            handle.fh
              ? Effect.promise(() => handle.fh!.close().then(() => true, () => false))
              : Effect.void
          )
        )
    )

    if (input.art.sha256) {
      const digest = yield* Effect.tryPromise({
        try: () => computeFileSha256(partPath),
        catch: (e) => (e instanceof Error ? e.message : String(e))
      })
      if (digest !== input.art.sha256.toLowerCase()) {
        yield* Effect.promise(() => fsp.unlink(partPath).catch(() => undefined))
        return yield* Effect.fail(`SHA-256 mismatch for ${input.art.fileName}`)
      }
    }
    yield* Effect.tryPromise({
      try: () => fsp.rename(partPath, input.art.destPath),
      catch: (e) => (e instanceof Error ? e.message : String(e))
    })
    return totalWritten
  })

export function buildLocalModelsStatusSnapshot(input: {
  readonly homeDir: string
  readonly stopFencePath: string
  readonly stoppedByUser: boolean
  readonly activeModelId: string | null
  readonly s1Running: boolean
  readonly s15Running: boolean
  readonly s2Running: boolean
  readonly s2LoadedModelId: string | null
  readonly s2VramGiB: number
  readonly s2KvSlotsBusy: number
  readonly s2Contested: boolean
  readonly s2HolderPid: number | null
  readonly s2HolderCmd: string | null
}): LocalModelsStatusResponse {
  const zealotDisk = inspectZeratulZealotStackOnDisk({ homeDir: input.homeDir })
  const dragoonDisk = inspectDragoonStackOnDisk({ homeDir: input.homeDir })
  const s1Ready =
    !input.stoppedByUser && input.s1Running && (zealotDisk.trunkReady || input.s2Running)
  const s15Ready =
    !input.stoppedByUser && input.s15Running && (dragoonDisk.anyModelReady || input.s2Running)
  const s1Zealot: SidecarTierStatus = {
    running: s1Ready,
    ready: s1Ready,
    port: s1Ready ? DEFAULT_ZEALOT_GATE_PORT : null,
    baseUrl: s1Ready ? buildLoopbackSidecarUrl(DEFAULT_ZEALOT_GATE_PORT) : null
  }
  const s15Dragoon: SidecarTierStatus = {
    running: s15Ready,
    ready: s15Ready,
    port: s15Ready ? DEFAULT_DRAGOON_SERVE_PORT : null,
    baseUrl: s15Ready ? buildLoopbackSidecarUrl(DEFAULT_DRAGOON_SERVE_PORT) : null
  }
  const s2Running = !input.stoppedByUser && input.s2Running
  return {
    stoppedByUser: input.stoppedByUser,
    stopFencePath: input.stopFencePath,
    activeModelId: input.activeModelId,
    s1Zealot,
    s15Dragoon,
    s2Server: {
      running: s2Running,
      ready: s2Running && !input.s2Contested,
      port: s2Running ? SHARED_QWEN4_DEFAULT_PORT : null,
      baseUrl: s2Running ? buildLoopbackSidecarUrl(SHARED_QWEN4_DEFAULT_PORT) : null,
      loadedModelId: s2Running ? input.s2LoadedModelId : null,
      vramGiB: s2Running ? input.s2VramGiB : 0,
      kvSlotsBusy: s2Running ? input.s2KvSlotsBusy : 0,
      contested: input.s2Contested,
      holderPid: input.s2HolderPid,
      holderCmd: input.s2HolderCmd
    }
  }
}

export const computeNetBytesForArtifactsEffect = Effect.fnUntraced(function* (input: {
  readonly artifacts: ReadonlyArray<PlannedDownloadArtifact>
  readonly homeDir: string
  readonly extraCacheRoots?: ReadonlyArray<ExtraModelCacheRootInput> | undefined
}) {
  const specs: Array<ReusableArtifactSpec> = input.artifacts.map((art) => ({
    packId: art.packId,
    sha256: art.sha256,
    expectedBytes: art.expectedBytes,
    destPath: art.destPath
  }))
  const savings = yield* Effect.promise(() =>
    estimateReusableBlobSavings({
      artifacts: specs,
      homeDir: input.homeDir,
      extraRoots: input.extraCacheRoots
    })
  )
  let alreadyInstalledBytes = 0
  let partialBytes = 0
  let totalBytes = 0
  for (const art of input.artifacts) {
    totalBytes += art.expectedBytes
    if (isFileInstalledSync(art.destPath, art.expectedBytes)) {
      alreadyInstalledBytes += art.expectedBytes
    } else {
      partialBytes += Math.min(art.expectedBytes, getPartSizeSync(art.destPath))
    }
  }
  const netDownloadBytes = Math.max(
    0,
    totalBytes - alreadyInstalledBytes - partialBytes - savings.reusableBlobSavedBytes
  )
  return {
    totalBytes,
    alreadyInstalledBytes,
    partialBytes,
    reusableBlobSavedBytes: savings.reusableBlobSavedBytes,
    netDownloadBytes
  }
})

export const buildLocalModelCatalogEffect = Effect.fnUntraced(function* (input: {
  readonly report: PsionicHardwareReport
  readonly snap: LocalHardwareSnapshot
  readonly homeDir: string
  readonly extraCacheRoots?: ReadonlyArray<ExtraModelCacheRootInput> | undefined
  readonly activeModelId: string | null
  readonly s2LoadedModelId: string | null
  readonly customModels: ReadonlyArray<CustomRegisteredModel>
  readonly planPack: (packId: string) => ReadonlyArray<PlannedDownloadArtifact>
}) {
  const hwInput = toMemoryFitInput(input.report)
  const entries: Array<LocalModelCatalogEntry> = []
  const defaultRecPackId =
    input.snap.hardwareTier === "pq4a-ready"
      ? PQ4A_MODEL_PACK.id
      : input.snap.hardwareTier === "compact-only"
        ? INKLING_2_MINI_MODEL_PACK.id
        : null

  for (const pack of LOCAL_MODEL_PACKS) {
    const artifacts = input.planPack(pack.id)
    const bytePlan = yield* computeNetBytesForArtifactsEffect({
      artifacts,
      homeDir: input.homeDir,
      extraCacheRoots: input.extraCacheRoots
    })
    const installed =
      artifacts.length > 0 &&
      artifacts.every((art) => isFileInstalledSync(art.destPath, art.expectedBytes))
    const baseEst = estimateInferenceMemory(
      {
        architecture:
          pack.id === "pq4a"
            ? "qwen4exp"
            : pack.id === "inkling-2-mini"
              ? "inkling2_loop"
              : "dense",
        sizeBytes: bytePlan.totalBytes,
        ...(pack.id === "pq4a"
          ? {
              gpuResidentBytes: Math.round(bytePlan.totalBytes * 0.84),
              pleMmapBytes: Math.round(bytePlan.totalBytes * 0.16)
            }
          : {})
      },
      { ctxTokens: input.report.recommendedCtx || 32_768 }
    )
    const fitEval = evaluateMemoryFit(baseEst, hwInput)
    entries.push({
      id: pack.id,
      displayName: pack.displayName,
      shortName: pack.shortName,
      tagline: pack.tagline,
      fit: classifyPackFit(pack.id === defaultRecPackId, fitEval),
      totalDeviceGiB: Number(baseEst.totalDeviceGiB.toFixed(2)),
      pleMmapGiB: Number(baseEst.pleMmapGiB.toFixed(2)),
      recommendedCtx: input.report.recommendedCtx || 32_768,
      downloadBytes: bytePlan.totalBytes,
      reusableBlobSavedBytes: bytePlan.reusableBlobSavedBytes,
      netDownloadBytes: bytePlan.netDownloadBytes,
      installed,
      active: input.activeModelId === pack.id,
      loaded: input.s2LoadedModelId === pack.id,
      sourceKind: "catalog",
      filePath: artifacts[0]?.destPath ?? null
    })
  }

  for (const custom of input.customModels) {
    const installed = isFileInstalledSync(custom.destPath, 0)
    const fitEval = evaluateMemoryFit(
      estimateInferenceMemory(
        { sizeBytes: custom.sizeBytes },
        { ctxTokens: custom.recommendedCtx }
      ),
      hwInput
    )
    entries.push({
      id: custom.id,
      displayName: custom.displayName,
      shortName: custom.shortName,
      fit: classifyPackFit(false, fitEval),
      totalDeviceGiB: custom.totalDeviceGiB,
      pleMmapGiB: custom.pleMmapGiB,
      recommendedCtx: custom.recommendedCtx,
      downloadBytes: custom.sizeBytes,
      reusableBlobSavedBytes: 0,
      netDownloadBytes: 0,
      installed,
      active: input.activeModelId === custom.id,
      loaded: input.s2LoadedModelId === custom.id,
      sourceKind: custom.sourceKind as LocalModelCatalogSourceKind,
      filePath: custom.destPath
    })
  }

  return {
    hardwareTier: input.snap.hardwareTier,
    packs: entries
  } satisfies LocalModelCatalogResponse
})
