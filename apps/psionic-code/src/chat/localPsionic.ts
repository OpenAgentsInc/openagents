/**
 * Layer 2 — Local Psionic Metal sidecar discovery, PQ4A surgical LoRA support & on-demand launcher.
 *
 * Discovers installed Psionic PQ4A server in `~/.openagents/bin/` and models in
 * `~/.openagents/models/`:
 * - `local/pq4a`: `psionic-qwen4-serve` + Qwen4-35B-A3B + PQ4A v24_L11_24 surgical LoRA + DFlash2
 *   (`~/.openagents/models/qwen4-35b-a3b/psionic-surgical-lora/adapter_model.safetensors`,
 *   auto-downloaded & SHA-256 verified from `OpenAgents/psionic-qwen4-abliterated` if missing)
 */
import { execFile, spawn, type ChildProcess } from "node:child_process"
import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  ensurePsionicReleaseBinaries,
  resolveBundledPsionicBinDirs,
  resolveExecutableInDirs,
  sanitizeLinuxElfFileInPlace
} from "@openagentsinc/agent/sidecars/binaryResolver.ts"
import {
  QWEN4_PQ4A_LORA_COMPANION,
  type PsionicCompanionFile
} from "@openagentsinc/agent/sidecars/catalog.ts"
import { tryReuseLocalModelBlob } from "@openagentsinc/agent/sidecars/modelCacheReuse.ts"
import type { PlannedLocalModelPack } from "@openagentsinc/agent/sidecars/modelPacks.ts"
import { resolveSharedQwen4Paths } from "@openagentsinc/agent/sidecars/qwen4LocalPaths.ts"
import { PsionicModelStore, type PsionicDownloadProgress } from "@openagentsinc/agent/sidecars/store.ts"
import { resolveSwarmBinaryPath } from "@openagentsinc/agent/sidecars/swarmSeedManager.ts"
import { isExperimentalMistral5NanoEnabled } from "../features.ts"

const execFileAsync = promisify(execFile)

export const PQ4A_LORA_DOWNLOAD_URL =
  "https://huggingface.co/OpenAgents/psionic-qwen4-abliterated/resolve/c7a246f5b6205fe4f47983460d6179618128955c/adapter_model.safetensors" as const
export const PQ4A_LORA_SHA256 =
  "8872c9f5cadfda57e4cd0f9740fbfe5371e10fde0d15f013c13bbf6444bb795a" as const
export const PQ4A_V24_LORA_SHA256 =
  "50236401a20723a7291ce830ea0a22357ec8625dd26fcc4dd7a0a45b0184a62a" as const
export const PQ4A_ADAPTER_CONFIG_URL =
  "https://huggingface.co/OpenAgents/psionic-qwen4-abliterated/resolve/c7a246f5b6205fe4f47983460d6179618128955c/adapter_config.json" as const
export const PQ4A_ADAPTER_CONFIG_SHA256 =
  "359edf960a4d476c7b647f5c03eaf4828f52858e8c61e2210a3e02987765b085" as const

export interface Pq4aLoraCheckpointInfo {
  readonly status: "latest" | "previous-supported" | "custom" | "missing"
  readonly releaseId: string
  readonly releaseLabel: string
  readonly checkpointTag: string
  readonly sha256?: string | undefined
  readonly bytes?: number | undefined
}

const loraShaCache = new Map<string, { readonly mtimeMs: number; readonly size: number; readonly sha256: string }>()

export function inspectInstalledPq4aLoraCheckpoint(loraPath: string | undefined): Pq4aLoraCheckpointInfo {
  if (!loraPath) {
    return {
      status: "missing",
      releaseId: "none",
      releaseLabel: "Not installed",
      checkpointTag: "none"
    }
  }
  try {
    const st = fs.statSync(loraPath)
    if (!st.isFile() || st.size <= 0) {
      return {
        status: "missing",
        releaseId: "none",
        releaseLabel: "Not installed",
        checkpointTag: "none"
      }
    }
    let sha256: string | undefined
    if (st.size <= 256 * 1024 * 1024) {
      const cached = loraShaCache.get(loraPath)
      if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
        sha256 = cached.sha256
      } else {
        sha256 = createHash("sha256").update(fs.readFileSync(loraPath)).digest("hex")
        loraShaCache.set(loraPath, { mtimeMs: st.mtimeMs, size: st.size, sha256 })
      }
    }
    if (sha256 === PQ4A_LORA_SHA256) {
      return {
        status: "latest",
        releaseId: "pq4a-1217-v35",
        releaseLabel: "PQ4A 1217",
        checkpointTag: "v35_L11_24",
        sha256,
        bytes: st.size
      }
    }
    if (sha256 === PQ4A_V24_LORA_SHA256) {
      return {
        status: "previous-supported",
        releaseId: "pq4a-1214-v24",
        releaseLabel: "PQ4A 1214",
        checkpointTag: "v24_L11_24",
        sha256,
        bytes: st.size
      }
    }
    return {
      status: "custom",
      releaseId: "pq4a-custom",
      releaseLabel: "PQ4A Custom LoRA",
      checkpointTag: sha256 ? `sha256:${sha256.slice(0, 8)}` : "custom",
      sha256,
      bytes: st.size
    }
  } catch {
    return {
      status: "missing",
      releaseId: "none",
      releaseLabel: "Not installed",
      checkpointTag: "none"
    }
  }
}

export interface InstalledLocalPsionicModel {
  readonly id: string
  readonly label: string
  readonly binaryPath: string
  readonly kernelsPath: string | undefined
  readonly modelPath: string
  readonly mtpPath: string | undefined
  readonly dflashDir?: string | undefined
  readonly mmprojPath: string | undefined
  readonly loraPath: string | undefined
  readonly loraInstalled: boolean
  readonly loraDownloadUrl?: string | undefined
  readonly loraSha256?: string | undefined
  readonly port: number
  readonly kind: "pq4a" | "nemochonk"
}

const PsionicServerPropsSchema = Schema.Struct({
  ok: Schema.optionalKey(Schema.Boolean),
  status: Schema.optionalKey(Schema.String),
  model: Schema.optionalKey(Schema.NullOr(Schema.String)),
  model_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  active_lora_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  active_lora_path: Schema.optionalKey(Schema.NullOr(Schema.String)),
  dflash_ready: Schema.optionalKey(Schema.Boolean),
  draft_k: Schema.optionalKey(Schema.Number),
  max_slots: Schema.optionalKey(Schema.Number),
  total_slots: Schema.optionalKey(Schema.Number),
  maxSlots: Schema.optionalKey(Schema.Number),
  max_ctx: Schema.optionalKey(Schema.Number),
  maxCtx: Schema.optionalKey(Schema.Number),
  max_ctx_tokens: Schema.optionalKey(Schema.Number),
  n_ctx: Schema.optionalKey(Schema.Number),
  max_seq: Schema.optionalKey(Schema.Number),
  context_length: Schema.optionalKey(Schema.Number),
  max_context_length: Schema.optionalKey(Schema.Number),
  default_generation_settings: Schema.optionalKey(
    Schema.Struct({
      n_ctx: Schema.optionalKey(Schema.Number),
      max_ctx: Schema.optionalKey(Schema.Number)
    })
  )
})

const PsionicServerPropsJson = Schema.fromJsonString(PsionicServerPropsSchema)

export interface PsionicServerProps {
  readonly modelId: string | undefined
  readonly activeLoraId: string | undefined
  readonly activeLoraPath: string | undefined
  readonly dflashReady: boolean
  readonly draftK: number | undefined
  readonly contextWindowTokens?: number | undefined
  readonly maxSlots?: number | undefined
}

function isExecutableFile(filePath: string): boolean {
  try {
    fs.accessSync(filePath, fs.constants.X_OK)
    return fs.statSync(filePath).isFile()
  } catch {
    return false
  }
}

function existingFile(filePath: string): string | undefined {
  try {
    return fs.statSync(filePath).isFile() && fs.statSync(filePath).size > 0 ? filePath : undefined
  } catch {
    return undefined
  }
}

export function localPsionicProviderName(kind: InstalledLocalPsionicModel["kind"]): string {
  return Match.value(kind).pipe(
    Match.when("pq4a", () => "psionic-pq4a"),
    Match.when("nemochonk", () => "psionic-nemochonk"),
    Match.exhaustive
  )
}

export function isPq4aLoraPath(loraPath: string | undefined): boolean {
  if (!loraPath) return false
  const lower = loraPath.toLowerCase()
  return lower.includes("psionic-surgical-lora") || lower.includes("pq4a")
}

/**
 * Discover installed local Psionic models ready to boot on demand.
 * Shares cross-platform Metal/CUDA binary, multi-shard GGUF, MTP (`Q4_0`/`Q4_K_M`),
 * MMPROJ (`Q8_0`/`BF16`), DFlash2, and PQ4A LoRA resolution with `@openagentsinc/agent`.
 */
export function discoverInstalledLocalPsionicModels(
  homeDir: string = os.homedir(),
  env: NodeJS.ProcessEnv = process.env
): ReadonlyArray<InstalledLocalPsionicModel> {
  const bundledBinDirs = resolveBundledPsionicBinDirs({ env })
  const modelsDir = path.join(homeDir, ".openagents", "models")
  const found: Array<InstalledLocalPsionicModel> = []

  const qwen4 = resolveSharedQwen4Paths({
    homeDir,
    env,
    bundledBinDirs
  })
  if (qwen4.binaryPath && isExecutableFile(qwen4.binaryPath) && qwen4.modelPath) {
    const pq4aLoraPath =
      qwen4.pq4aLoraPath ??
      path.join(modelsDir, "qwen4-35b-a3b", "psionic-surgical-lora", "adapter_model.safetensors")
    const pq4aInstalled = qwen4.pq4aLoraPresent
    const ckpt = pq4aInstalled ? inspectInstalledPq4aLoraCheckpoint(pq4aLoraPath) : undefined
    const pq4aLabel = !pq4aInstalled
      ? "PQ4A 1217 — Psionic Qwen 4 Abliterated (Local · downloads 86 MB LoRA)"
      : ckpt?.status === "previous-supported"
        ? "PQ4A 1214 — Psionic Qwen 4 Abliterated (Local · v24_L11_24 · 1217 update in /models)"
        : "PQ4A 1217 — Psionic Qwen 4 Abliterated (Local · v35_L11_24)"

    found.push({
      id: "local/pq4a",
      label: pq4aLabel,
      binaryPath: qwen4.binaryPath,
      kernelsPath: qwen4.kernelsPath ?? undefined,
      modelPath: qwen4.modelPath,
      mtpPath: qwen4.mtpPath ?? undefined,
      dflashDir: qwen4.dflashDir ?? undefined,
      mmprojPath: qwen4.mmprojPath ?? undefined,
      loraPath: pq4aLoraPath,
      loraInstalled: pq4aInstalled,
      loraDownloadUrl: PQ4A_LORA_DOWNLOAD_URL,
      loraSha256: PQ4A_LORA_SHA256,
      port: 8093,
      kind: "pq4a"
    })
  }

  if (isExperimentalMistral5NanoEnabled(env)) {
    const nemoDir = path.join(modelsDir, "mistral-5-nano")
    const nemoParams = existingFile(path.join(nemoDir, "params.json"))
    const nemoTekken = existingFile(path.join(nemoDir, "tekken.json"))
    let nemoHasPartFiles = false
    try {
      nemoHasPartFiles = fs.readdirSync(nemoDir).some((entry) => entry.endsWith(".part"))
    } catch {
      nemoHasPartFiles = false
    }
    const nemoBinName =
      process.platform === "win32" ? "psionic-nemochonk-serve.exe" : "psionic-nemochonk-serve"
    const nemoSearchDirs = [...bundledBinDirs, path.join(homeDir, ".openagents", "bin")]
    const nemoBin = resolveExecutableInDirs(nemoBinName, nemoSearchDirs)
    if (nemoBin && isExecutableFile(nemoBin) && nemoParams && nemoTekken && !nemoHasPartFiles) {
      const kernelNames =
        process.platform === "darwin"
          ? ["nemochonk-kernels.metal", "nemochonk-kernels-cuda.ptxb", "nemochonk-kernels-cuda.cu"]
          : ["nemochonk-kernels-cuda.ptxb", "nemochonk-kernels-cuda.cu", "nemochonk-kernels.metal"]
      const kernelDirs = [path.dirname(nemoBin), path.join(homeDir, ".openagents", "bin")]
      let nemoKernels: string | undefined
      for (const kn of kernelNames) {
        for (const kd of kernelDirs) {
          const hit = existingFile(path.join(kd, kn))
          if (hit) {
            nemoKernels = hit
            break
          }
        }
        if (nemoKernels) break
      }
      const nemoBackend =
        process.platform === "linux"
          ? "Local CUDA"
          : process.platform === "win32"
            ? "Local GPU"
            : "Local Metal"
      found.push({
        id: "local/mistral-5-nano",
        label: `Mistral 5 Nano — NemoChonk 95B-A7B (${nemoBackend})`,
        binaryPath: nemoBin,
        kernelsPath: nemoKernels,
        modelPath: nemoDir,
        mtpPath: undefined,
        mmprojPath: undefined,
        loraPath: undefined,
        loraInstalled: true,
        port: 8095,
        kind: "nemochonk"
      })
    }
  }

  return found
}

export interface LocalPackDownloadProgress {
  readonly stage: "reuse-check" | "base" | "companion" | "verifying" | "done"
  readonly itemLabel: string
  readonly itemIndex: number
  readonly itemTotal: number
  readonly progress?: PsionicDownloadProgress | undefined
  readonly reusedFrom?: string | undefined
}

/**
 * Download and verify a complete `PlannedLocalModelPack` (base shards + LoRA + DFlash2)
 * into `~/.openagents/models/` via `PsionicModelStore` + `openagents-swarm` (PirateFace +
 * NostrFace 6-tracker BEP 52 swarm with Hugging Face HTTP Range fallback and zero-copy
 * local cache reuse).
 */
export async function downloadLocalModelPack(
  planned: PlannedLocalModelPack,
  options: {
    readonly homeDir?: string | undefined
    readonly env?: NodeJS.ProcessEnv | undefined
    readonly fetchImpl?: typeof fetch | undefined
    readonly signal?: AbortSignal | undefined
    readonly onProgress?: ((ev: LocalPackDownloadProgress) => void) | undefined
  } = {}
): Promise<void> {
  const homeDir = options.homeDir ?? os.homedir()
  const env = options.env ?? process.env
  const bundledBinDirs = resolveBundledPsionicBinDirs({ env })
  const swarmBinName = process.platform === "win32" ? "openagents-swarm.exe" : "openagents-swarm"
  const swarmBinaryPath =
    resolveExecutableInDirs(swarmBinName, bundledBinDirs) ??
    resolveSwarmBinaryPath({ env })

  const store = new PsionicModelStore({
    homeDir,
    env,
    ...(options.fetchImpl ? { fetchFn: options.fetchImpl } : {}),
    swarmBinaryPath
  })

  const totalItems = 1 + planned.companions.length

  // 1. Check zero-copy local blob reuse (Ollama / HF cache) for base shards
  options.onProgress?.({
    stage: "reuse-check",
    itemLabel: `Checking local model caches for ${planned.baseVariant.name}…`,
    itemIndex: 1,
    itemTotal: totalItems
  })
  const baseShards = planned.baseVariant.shards ?? [
    {
      fileName: planned.baseVariant.fileName,
      downloadURL: planned.baseVariant.downloadURL,
      expectedBytes: planned.baseVariant.expectedBytes,
      sha256: planned.baseVariant.sha256
    }
  ]
  for (const shard of baseShards) {
    if (options.signal?.aborted) throw new Error("Download aborted.")
    const dest = path.join(store.variantDir(planned.baseVariant), shard.fileName)
    const reused = await tryReuseLocalModelBlob({
      destPath: dest,
      sha256: shard.sha256,
      expectedBytes: shard.expectedBytes,
      homeDir
    })
    if (reused) {
      options.onProgress?.({
        stage: "reuse-check",
        itemLabel: `Reused ${shard.fileName} from ${reused.sourceKind} cache (0 B downloaded)`,
        itemIndex: 1,
        itemTotal: totalItems,
        reusedFrom: reused.sourcePath
      })
    }
  }

  let activeItemIndex = 1
  let activeItemLabel = planned.baseVariant.name
  let activeStage: LocalPackDownloadProgress["stage"] = "base"

  const onStoreProgress = (progress: PsionicDownloadProgress): void => {
    options.onProgress?.({
      stage: progress.phase === "verifying" ? "verifying" : activeStage,
      itemLabel: activeItemLabel,
      itemIndex: activeItemIndex,
      itemTotal: totalItems,
      progress
    })
  }
  store.on("progress", onStoreProgress)

  const onAbort = (): void => {
    store.pause()
  }
  options.signal?.addEventListener("abort", onAbort, { once: true })

  try {
    const baseStatus = store.getStatus(planned.baseVariant.id)
    if (!baseStatus.installed) {
      await store.download(planned.baseVariant.id)
    }

    for (let i = 0; i < planned.companions.length; i += 1) {
      if (options.signal?.aborted) throw new Error("Download aborted.")
      const comp: PsionicCompanionFile = planned.companions[i]!
      activeItemIndex = i + 2
      activeItemLabel = comp.name
      activeStage = "companion"
      const compStatus = store.getCompanionStatus(comp)
      if (!compStatus.installed || !compStatus.verified) {
        await store.downloadCompanion(comp)
      }
    }

    options.onProgress?.({
      stage: "done",
      itemLabel: `${planned.pack.shortName} verified and ready`,
      itemIndex: totalItems,
      itemTotal: totalItems
    })
  } finally {
    options.signal?.removeEventListener("abort", onAbort)
    store.off("progress", onStoreProgress)
  }
}

const managedChildren = new Map<string, ChildProcess>()

function extractContextWindowTokensFromProps(
  props: typeof PsionicServerPropsSchema.Type
): number | undefined {
  const rawCtx =
    props.max_ctx ??
    props.maxCtx ??
    props.max_ctx_tokens ??
    props.n_ctx ??
    props.max_seq ??
    props.context_length ??
    props.max_context_length ??
    props.default_generation_settings?.max_ctx ??
    props.default_generation_settings?.n_ctx
  return rawCtx !== undefined && Number.isFinite(rawCtx) && rawCtx >= 2_048
    ? Math.floor(rawCtx)
    : undefined
}

function extractMaxSlotsFromProps(
  props: typeof PsionicServerPropsSchema.Type
): number | undefined {
  const rawSlots = props.max_slots ?? props.total_slots ?? props.maxSlots
  return rawSlots !== undefined && Number.isFinite(rawSlots) && rawSlots >= 1
    ? Math.floor(rawSlots)
    : undefined
}

export async function probePsionicServerProps(
  port: number,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 700
): Promise<PsionicServerProps | undefined> {
  const fetchJson = async (
    url: string
  ): Promise<typeof PsionicServerPropsSchema.Type | undefined> => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const res = await fetchImpl(url, { signal: controller.signal })
      if (!res.ok) return undefined
      const text = await res.text()
      const decoded = Schema.decodeOption(PsionicServerPropsJson)(text)
      return Option.isSome(decoded) ? decoded.value : undefined
    } catch {
      return undefined
    } finally {
      clearTimeout(timer)
    }
  }

  const propsData = await fetchJson(`http://127.0.0.1:${port}/props`)
  let contextWindowTokens = propsData
    ? extractContextWindowTokensFromProps(propsData)
    : undefined
  let maxSlots = propsData ? extractMaxSlotsFromProps(propsData) : undefined
  let healthData: typeof PsionicServerPropsSchema.Type | undefined
  if (!propsData || contextWindowTokens === undefined || maxSlots === undefined) {
    healthData = await fetchJson(`http://127.0.0.1:${port}/health`)
    if (contextWindowTokens === undefined && healthData) {
      contextWindowTokens = extractContextWindowTokensFromProps(healthData)
    }
    if (maxSlots === undefined && healthData) {
      maxSlots = extractMaxSlotsFromProps(healthData)
    }
  }
  const merged = propsData ?? healthData
  if (!merged) return undefined
  return {
    modelId: (propsData?.model_id ?? propsData?.model ?? healthData?.model_id ?? healthData?.model) ?? undefined,
    activeLoraId: (propsData?.active_lora_id ?? healthData?.active_lora_id) ?? undefined,
    activeLoraPath: (propsData?.active_lora_path ?? healthData?.active_lora_path) ?? undefined,
    dflashReady: (propsData?.dflash_ready ?? healthData?.dflash_ready) === true,
    draftK: propsData?.draft_k ?? healthData?.draft_k,
    ...(contextWindowTokens !== undefined ? { contextWindowTokens } : {}),
    ...(maxSlots !== undefined ? { maxSlots } : {})
  }
}

async function isServerHealthy(port: number, fetchImpl: typeof fetch): Promise<boolean> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 800)
  try {
    const res = await fetchImpl(`http://127.0.0.1:${port}/health`, { signal: controller.signal })
    if (res.ok) return true
    const models = await fetchImpl(`http://127.0.0.1:${port}/v1/models`, {
      signal: controller.signal
    })
    return models.ok
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

function normalizeOptionalPath(value: string | undefined): string | undefined {
  if (!value || value.trim().length === 0) return undefined
  try {
    return fs.realpathSync(value)
  } catch {
    return path.resolve(value)
  }
}

function propsMatchRequestedLora(
  props: PsionicServerProps | undefined,
  requestedLoraPath: string | undefined
): boolean {
  if (!props) return requestedLoraPath === undefined
  const active = normalizeOptionalPath(props.activeLoraPath)
  const wanted = normalizeOptionalPath(requestedLoraPath)
  if (wanted === undefined) return active === undefined
  return active === wanted
}

async function ensureLoraFileOnDisk(
  spec: InstalledLocalPsionicModel,
  options: {
    readonly onProgress?: ((msg: string) => void) | undefined
    readonly fetchImpl: typeof fetch
    readonly homeDir: string
    readonly customFetchProvided: boolean
  }
): Promise<string> {
  if (!spec.loraPath) {
    throw new Error(`No LoRA path defined for ${spec.id}`)
  }
  if (existingFile(spec.loraPath)) {
    return spec.loraPath
  }
  if (!spec.loraDownloadUrl) {
    throw new Error(`Missing LoRA adapter at ${spec.loraPath}`)
  }

  // Use shared PsionicModelStore + openagents-swarm (PirateFace + NostrFace BEP 52)
  // for real downloads; fall back to direct fetch only when a custom test fetchImpl is injected.
  if (!options.customFetchProvided && spec.kind === "pq4a") {
    const bundledBinDirs = resolveBundledPsionicBinDirs()
    const swarmBinName = process.platform === "win32" ? "openagents-swarm.exe" : "openagents-swarm"
    const swarmBinaryPath =
      resolveExecutableInDirs(swarmBinName, bundledBinDirs) ?? resolveSwarmBinaryPath()
    const store = new PsionicModelStore({
      homeDir: options.homeDir,
      swarmBinaryPath
    })
    const onProgress = (ev: PsionicDownloadProgress): void => {
      const pct =
        ev.totalBytes > 0 ? Math.min(100, Math.round((ev.downloadedBytes / ev.totalBytes) * 100)) : 0
      const src = ev.source ? ` · ${ev.source}` : ""
      options.onProgress?.(`Downloading PQ4A surgical LoRA (${pct}%${src})…`)
    }
    store.on("progress", onProgress)
    try {
      await store.downloadCompanion(QWEN4_PQ4A_LORA_COMPANION)
      if (existingFile(spec.loraPath)) {
        return spec.loraPath
      }
    } finally {
      store.off("progress", onProgress)
    }
  }

  options.onProgress?.(`Downloading PQ4A surgical LoRA (86.3 MB) from Hugging Face…`)
  const res = await options.fetchImpl(spec.loraDownloadUrl)
  if (!res.ok) {
    throw new Error(`Failed to download PQ4A LoRA (HTTP ${res.status})`)
  }
  const buf = Buffer.from(await res.arrayBuffer())
  if (spec.loraSha256) {
    const gotHash = createHash("sha256").update(buf).digest("hex")
    if (gotHash !== spec.loraSha256) {
      throw new Error(
        `PQ4A LoRA SHA-256 mismatch (expected ${spec.loraSha256.slice(0, 12)}…, got ${gotHash.slice(0, 12)}…)`
      )
    }
  }
  fs.mkdirSync(path.dirname(spec.loraPath), { recursive: true, mode: 0o755 })
  const tmpPath = `${spec.loraPath}.${process.pid}.tmp`
  fs.writeFileSync(tmpPath, buf)
  fs.renameSync(tmpPath, spec.loraPath)
  return spec.loraPath
}

export interface ListeningProcessInfo {
  readonly pid: number
  readonly executablePath: string
  readonly existsOnDisk: boolean
}

export type StaleServerBinaryReason =
  | "ephemeral-temp-path"
  | "deleted-binary"
  | "binary-path-mismatch"

export interface StaleServerBinaryAssessment {
  readonly stale: boolean
  readonly reason?: StaleServerBinaryReason | undefined
  readonly detail?: string | undefined
  readonly runningPath: string | undefined
  readonly expectedPath: string
}

export interface LocalPsionicProcessProbeDeps {
  readonly execFile?:
    | ((
        command: string,
        args: ReadonlyArray<string>,
        options: { readonly timeout: number }
      ) => Promise<{ readonly stdout: string; readonly stderr?: string | undefined }>)
    | undefined
  readonly readlink?: ((filePath: string) => string) | undefined
  readonly existsSync?: ((filePath: string) => boolean) | undefined
  readonly realpathSync?: ((filePath: string) => string) | undefined
  readonly platform?: NodeJS.Platform | undefined
  readonly tmpDir?: string | undefined
}

const DELETED_SUFFIX = " (deleted)"

function stripDeletedSuffix(rawPath: string): { readonly path: string; readonly deleted: boolean } {
  const trimmed = rawPath.trim()
  if (trimmed.endsWith(DELETED_SUFFIX)) {
    return { path: trimmed.slice(0, -DELETED_SUFFIX.length).trim(), deleted: true }
  }
  return { path: trimmed, deleted: false }
}

function normalizePathPrefixForCompare(p: string, platform: NodeJS.Platform): string {
  const normalized = platform === "win32" ? p.replaceAll("/", "\\").toLowerCase() : p.replaceAll("\\", "/")
  return normalized.endsWith(platform === "win32" ? "\\" : "/")
    ? normalized
    : `${normalized}${platform === "win32" ? "\\" : "/"}`
}

function resolveCanonicalPath(
  filePath: string,
  realpathImpl: (p: string) => string
): string {
  try {
    return realpathImpl(filePath)
  } catch {
    return path.resolve(filePath)
  }
}

/**
 * Return true if `filePath` resides inside an ephemeral OS temporary directory
 * (`/tmp/`, `/private/tmp/`, `/var/folders/`, `/private/var/folders/`, or `os.tmpdir()`).
 */
export function isEphemeralTempPath(
  filePath: string,
  deps: Pick<LocalPsionicProcessProbeDeps, "realpathSync" | "platform" | "tmpDir"> = {}
): boolean {
  const trimmed = stripDeletedSuffix(filePath).path
  if (!trimmed) return false
  const platform = deps.platform ?? process.platform
  const realpathImpl = deps.realpathSync ?? fs.realpathSync
  const tmpDir = deps.tmpDir ?? os.tmpdir()

  const tempRoots = new Set<string>()
  if (platform !== "win32") {
    tempRoots.add("/tmp")
    tempRoots.add("/private/tmp")
    tempRoots.add("/var/folders")
    tempRoots.add("/private/var/folders")
  }
  if (tmpDir && tmpDir.trim().length > 0) {
    tempRoots.add(tmpDir)
    try {
      tempRoots.add(realpathImpl(tmpDir))
    } catch {
      // ignore unresolvable tmpDir
    }
  }

  const candidates = new Set<string>([trimmed, path.resolve(trimmed)])
  try {
    candidates.add(realpathImpl(trimmed))
  } catch {
    // ignore missing/deleted path
  }

  for (const cand of candidates) {
    const normCand =
      platform === "win32" ? cand.replaceAll("/", "\\").toLowerCase() : cand.replaceAll("\\", "/")
    for (const root of tempRoots) {
      const prefix = normalizePathPrefixForCompare(root, platform)
      if (normCand.startsWith(prefix)) {
        return true
      }
    }
  }
  return false
}

function extractExecutableFromPsArgs(argsLine: string): string | undefined {
  const trimmed = argsLine.trim()
  if (!trimmed) return undefined
  if (trimmed.startsWith('"')) {
    const endQuote = trimmed.indexOf('"', 1)
    if (endQuote > 1) return trimmed.slice(1, endQuote)
  }
  if (trimmed.startsWith("'")) {
    const endQuote = trimmed.indexOf("'", 1)
    if (endQuote > 1) return trimmed.slice(1, endQuote)
  }
  const flagIdx = trimmed.search(/\s--?[A-Za-z0-9]/)
  const head = flagIdx > 0 ? trimmed.slice(0, flagIdx).trim() : trimmed
  if (path.isAbsolute(head) && head.includes("psionic-")) {
    return head
  }
  const firstToken = trimmed.split(/\s+/)[0]
  return firstToken && firstToken.length > 0 ? firstToken : undefined
}

/**
 * Probe the listening process on loopback `port` and return its PID, resolved executable path,
 * and whether that executable currently exists on disk. Fails open (`undefined`) when `lsof`/`ps`
 * are unavailable or cannot resolve an absolute executable path.
 */
export async function probeListeningProcessExecutable(
  port: number,
  deps: LocalPsionicProcessProbeDeps = {}
): Promise<ListeningProcessInfo | undefined> {
  const platform = deps.platform ?? process.platform
  const execImpl =
    deps.execFile ??
    (async (
      cmd: string,
      args: ReadonlyArray<string>,
      opts: { readonly timeout: number }
    ): Promise<{ readonly stdout: string; readonly stderr?: string | undefined }> => {
      const res = await execFileAsync(cmd, [...args], {
        timeout: opts.timeout,
        encoding: "utf8",
        maxBuffer: 256 * 1024
      })
      return { stdout: String(res.stdout ?? ""), stderr: String(res.stderr ?? "") }
    })
  const readlinkImpl = deps.readlink ?? fs.readlinkSync
  const existsImpl = deps.existsSync ?? fs.existsSync

  let pids: Array<number> = []
  try {
    const { stdout } = await execImpl("lsof", ["-ti", `tcp:${port}`, "-sTCP:LISTEN"], {
      timeout: 3_000
    })
    pids = stdout
      .split(/\r?\n/)
      .map((line) => Number.parseInt(line.trim(), 10))
      .filter((pid) => Number.isInteger(pid) && pid > 1)
  } catch {
    if (platform === "linux") {
      try {
        const { stdout } = await execImpl("ss", ["-H", "-ltnp", `sport = :${port}`], {
          timeout: 3_000
        })
        const seen = new Set<number>()
        for (const m of stdout.matchAll(/\bpid=(\d+)\b/g)) {
          const pid = Number.parseInt(m[1] ?? "", 10)
          if (Number.isInteger(pid) && pid > 1) seen.add(pid)
        }
        pids = [...seen]
      } catch {
        return undefined
      }
    } else {
      return undefined
    }
  }
  if (pids.length === 0) return undefined

  for (const pid of pids) {
    if (platform === "linux") {
      try {
        const rawTarget = readlinkImpl(`/proc/${pid}/exe`)
        const { path: cleanPath, deleted } = stripDeletedSuffix(rawTarget)
        if (cleanPath && path.isAbsolute(cleanPath)) {
          return {
            pid,
            executablePath: cleanPath,
            existsOnDisk: !deleted && existsImpl(cleanPath)
          }
        }
      } catch {
        // fall through to ps
      }
    }

    try {
      const commRes = await execImpl("ps", ["-ww", "-p", String(pid), "-o", "comm="], {
        timeout: 2_000
      })
      const commRaw = commRes.stdout.split(/\r?\n/)[0] ?? ""
      const { path: commPath, deleted: commDeleted } = stripDeletedSuffix(commRaw)
      if (commPath && path.isAbsolute(commPath)) {
        return {
          pid,
          executablePath: commPath,
          existsOnDisk: !commDeleted && existsImpl(commPath)
        }
      }
    } catch {
      // fall through to ps args=
    }

    try {
      const argsRes = await execImpl("ps", ["-ww", "-p", String(pid), "-o", "args="], {
        timeout: 2_000
      })
      const argsLine = argsRes.stdout.split(/\r?\n/)[0] ?? ""
      const candidate = extractExecutableFromPsArgs(argsLine)
      if (candidate) {
        const { path: cleanPath, deleted } = stripDeletedSuffix(candidate)
        if (cleanPath && path.isAbsolute(cleanPath)) {
          return {
            pid,
            executablePath: cleanPath,
            existsOnDisk: !deleted && existsImpl(cleanPath)
          }
        }
      }
    } catch {
      // try next pid or fail open
    }
  }

  return undefined
}

/**
 * Assess whether a currently listening `psionic-qwen4-serve` binary should be restarted in favor
 * of `expectedBinPath`.
 *
 * Fail-open guarantees:
 * - If `runningBinPath` is unknown (`undefined` / empty), returns `{ stale: false }`.
 * - If `runningBinPath` resolves (`realpathSync`) to the exact same existing binary as
 *   `expectedBinPath` (e.g. explicit `PSIONIC_QWEN4_BIN` override), returns `{ stale: false }`.
 * - Otherwise, if `expectedBinPath` exists on disk, flags `deleted-binary`, `ephemeral-temp-path`
 *   (when `expectedBinPath` is non-temp), or `binary-path-mismatch` (when `expectedBinPath` is non-temp).
 */
export function isStaleOrEphemeralServerBinary(
  runningBinPath: string | undefined,
  expectedBinPath: string,
  deps: Pick<LocalPsionicProcessProbeDeps, "existsSync" | "realpathSync" | "platform" | "tmpDir"> & {
    readonly runningExistsOnDisk?: boolean | undefined
  } = {}
): StaleServerBinaryAssessment {
  const expectedClean = expectedBinPath.trim()
  if (!runningBinPath || runningBinPath.trim().length === 0) {
    return { stale: false, runningPath: undefined, expectedPath: expectedClean }
  }

  const existsImpl = deps.existsSync ?? fs.existsSync
  const realpathImpl = deps.realpathSync ?? fs.realpathSync
  const { path: cleanRunning, deleted: flaggedDeleted } = stripDeletedSuffix(runningBinPath)
  if (!cleanRunning) {
    return { stale: false, runningPath: undefined, expectedPath: expectedClean }
  }

  const runningExists =
    !flaggedDeleted && (deps.runningExistsOnDisk ?? existsImpl(cleanRunning))
  const expectedExists = expectedClean.length > 0 && existsImpl(expectedClean)

  if (!expectedExists) {
    return { stale: false, runningPath: cleanRunning, expectedPath: expectedClean }
  }

  const resolvedRunning = resolveCanonicalPath(cleanRunning, realpathImpl)
  const resolvedExpected = resolveCanonicalPath(expectedClean, realpathImpl)
  const expectedIsTemp = isEphemeralTempPath(resolvedExpected, deps)

  if (runningExists && resolvedRunning === resolvedExpected) {
    return { stale: false, runningPath: cleanRunning, expectedPath: expectedClean }
  }

  if (!runningExists) {
    return {
      stale: true,
      reason: "deleted-binary",
      detail: `running binary no longer exists on disk (${cleanRunning})`,
      runningPath: cleanRunning,
      expectedPath: expectedClean
    }
  }

  if (!expectedIsTemp && isEphemeralTempPath(cleanRunning, deps)) {
    return {
      stale: true,
      reason: "ephemeral-temp-path",
      detail: `running from ephemeral temp path (${cleanRunning}) instead of ${expectedClean}`,
      runningPath: cleanRunning,
      expectedPath: expectedClean
    }
  }

  if (!expectedIsTemp && resolvedRunning !== resolvedExpected) {
    return {
      stale: true,
      reason: "binary-path-mismatch",
      detail: `running binary (${cleanRunning}) differs from expected binary (${expectedClean})`,
      runningPath: cleanRunning,
      expectedPath: expectedClean
    }
  }

  return { stale: false, runningPath: cleanRunning, expectedPath: expectedClean }
}

async function stopExistingPsionicOnPort(
  port: number,
  homeDir: string,
  fetchImpl: typeof fetch
): Promise<void> {
  const pids = new Set<number>()
  const pidFile = path.join(homeDir, ".openagents", "psionic-code", "pids", `port-${port}.pid`)
  try {
    const raw = fs.readFileSync(pidFile, "utf8").trim()
    const parsed = Number.parseInt(raw, 10)
    if (Number.isInteger(parsed) && parsed > 1) pids.add(parsed)
  } catch {
    // ignore missing pid file
  }

  const candPids = new Set<number>()
  try {
    const { stdout } = await execFileAsync("lsof", ["-ti", `tcp:${port}`, "-sTCP:LISTEN"], {
      timeout: 3000
    })
    for (const line of stdout.split(/\r?\n/)) {
      const pid = Number.parseInt(line.trim(), 10)
      if (Number.isInteger(pid) && pid > 1) candPids.add(pid)
    }
  } catch {
    if (process.platform === "linux") {
      try {
        const { stdout } = await execFileAsync("ss", ["-H", "-ltnp", `sport = :${port}`], {
          timeout: 3000
        })
        for (const m of stdout.matchAll(/\bpid=(\d+)\b/g)) {
          const pid = Number.parseInt(m[1] ?? "", 10)
          if (Number.isInteger(pid) && pid > 1) candPids.add(pid)
        }
      } catch {
        // ss not available or port not listening
      }
    }
  }

  for (const pid of candPids) {
    try {
      const commRes = await execFileAsync("ps", ["-ww", "-p", String(pid), "-o", "args="], {
        timeout: 2000
      })
      const cmdline = commRes.stdout.trim()
      if (
        cmdline.includes("psionic-qwen4-serve") ||
        cmdline.includes("psionic-nemochonk-serve") ||
        cmdline.includes("psionic-inkling-serve")
      ) {
        pids.add(pid)
      }
    } catch {
      // ignore vanished pid
    }
  }

  for (const pid of pids) {
    try {
      process.kill(pid, "SIGTERM")
    } catch {
      // already exited
    }
  }

  // Wake any server thread blocked in `accept()` (glibc `SA_RESTART`) so it sees `g_stop`
  // and exits cleanly in milliseconds rather than sitting until SIGKILL escalation.
  if (pids.size > 0) {
    void fetchImpl(`http://127.0.0.1:${port}/health`, {
      signal: AbortSignal.timeout(150)
    }).catch(() => {
      // ignore connection error during shutdown
    })
  }

  const isPidAlive = (pid: number): boolean => {
    if (pid <= 1 || pid === process.pid) return false
    try {
      process.kill(pid, 0)
    } catch {
      return false
    }
    if (process.platform === "linux") {
      try {
        const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8")
        const closeParen = stat.lastIndexOf(")")
        if (closeParen > 0) {
          const state = stat.slice(closeParen + 2, closeParen + 3)
          if (state === "Z" || state === "X") return false
        }
      } catch {
        return false
      }
    }
    return true
  }

  const removePidFile = (): void => {
    try {
      fs.unlinkSync(pidFile)
    } catch {
      // ignore missing pid file
    }
  }

  const sigtermDeadline = Date.now() + 2_500
  while (Date.now() < sigtermDeadline) {
    const anyAlive = [...pids].some(isPidAlive)
    if (!anyAlive && !(await isServerHealthy(port, fetchImpl))) {
      removePidFile()
      if (process.platform === "linux" && pids.size > 0) {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 250)
        })
      }
      return
    }
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 100)
    })
  }

  let sentSigkill = false
  for (const pid of pids) {
    if (isPidAlive(pid)) {
      try {
        process.kill(pid, "SIGKILL")
        sentSigkill = true
      } catch {
        // already exited
      }
    }
  }

  if (sentSigkill) {
    const sigkillDeadline = Date.now() + 5_000
    while (Date.now() < sigkillDeadline) {
      const anyAlive = [...pids].some(isPidAlive)
      if (!anyAlive && !(await isServerHealthy(port, fetchImpl))) {
        break
      }
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 100)
      })
    }
    // Give `nvidia.ko` / OS page-table unmapping a brief window to finish reclaiming
    // multi-GiB VRAM & mmap regions after SIGKILL teardown.
    if (process.platform === "linux") {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 400)
      })
    }
  }
  removePidFile()
}

export interface LocalPsionicLaunchPlan {
  readonly label: string
  readonly args: ReadonlyArray<string>
}

const binaryHelpCache = new Map<string, string | undefined>()

async function probeBinaryHelpText(binaryPath: string): Promise<string | undefined> {
  let cacheKey = binaryPath
  try {
    const st = fs.statSync(binaryPath)
    cacheKey = `${binaryPath}:${st.mtimeMs}:${st.size}`
  } catch {
    // fallback to path-only key
  }
  if (binaryHelpCache.has(cacheKey)) {
    return binaryHelpCache.get(cacheKey)
  }

  let helpText: string | undefined
  try {
    const res = await execFileAsync(binaryPath, ["--help"], {
      timeout: 2_000,
      maxBuffer: 256 * 1024
    })
    const combined = `${res.stdout ?? ""}\n${res.stderr ?? ""}`.trim()
    helpText = combined.length > 0 ? combined : undefined
  } catch (err) {
    const e = err as { readonly stdout?: string | Buffer; readonly stderr?: string | Buffer }
    const out = typeof e.stdout === "string" ? e.stdout : (e.stdout?.toString("utf8") ?? "")
    const errOut = typeof e.stderr === "string" ? e.stderr : (e.stderr?.toString("utf8") ?? "")
    const combined = `${out}\n${errOut}`.trim()
    helpText = combined.length > 0 ? combined : undefined
  }
  binaryHelpCache.set(cacheKey, helpText)
  return helpText
}

/**
 * Build ordered, deduplicated CLI argument plans for `psionic-qwen4-serve` so
 * newer binaries get DFlash2 + single-slot max speed while older installed
 * `~/.openagents/bin/psionic-qwen4-serve` binaries gracefully omit unsupported
 * flags (`--dflash2`, `--max-slots`, etc.) instead of exiting with code 2.
 */
export function buildLocalPsionicLaunchPlans(
  spec: InstalledLocalPsionicModel,
  resolvedLoraPath: string | undefined,
  helpText?: string | undefined
): ReadonlyArray<LocalPsionicLaunchPlan> {
  const supports = (flag: string): boolean => helpText === undefined || helpText.includes(flag)
  const baseArgs: Array<string> = [
    "--model",
    spec.modelPath,
    "--host",
    "127.0.0.1",
    "--port",
    String(spec.port)
  ]
  if (spec.kernelsPath) {
    baseArgs.push("--kernels", spec.kernelsPath)
  }

  if (spec.kind === "nemochonk") {
    const args = [...baseArgs]
    if (supports("--model-id")) args.push("--model-id", spec.id)
    return [{ label: "optimal", args }]
  }

  const candidates: Array<LocalPsionicLaunchPlan> = []
  const optimal = [...baseArgs]
  if (spec.dflashDir && supports("--dflash2")) {
    // Prefer DFlash2 B=8 (K=7) in single-slot mode for 3-4x faster local coding decode.
    optimal.push("--dflash2", spec.dflashDir, "--max-slots", "1")
  } else if (spec.mtpPath && supports("--mtp")) {
    optimal.push("--mtp", spec.mtpPath, "--max-slots", "1")
  }
  if (spec.mmprojPath && supports("--mmproj")) optimal.push("--mmproj", spec.mmprojPath)
  if (resolvedLoraPath && supports("--lora")) optimal.push("--lora", resolvedLoraPath)
  if (supports("--auto-prefix-cache")) optimal.push("--auto-prefix-cache")
  candidates.push({ label: "optimal", args: optimal })

  // Compatibility plan: drop `--dflash2` and `--max-slots` (older psionic-qwen4-serve
  // binaries reject one or both with exit code 2), keeping MTP, vision, LoRA, and prefix cache.
  const compat = [...baseArgs]
  if (spec.mtpPath && supports("--mtp")) compat.push("--mtp", spec.mtpPath)
  if (spec.mmprojPath && supports("--mmproj")) compat.push("--mmproj", spec.mmprojPath)
  if (resolvedLoraPath && supports("--lora")) compat.push("--lora", resolvedLoraPath)
  if (supports("--auto-prefix-cache")) compat.push("--auto-prefix-cache")
  candidates.push({ label: "compat", args: compat })

  // Minimal core plan: model + kernels + LoRA only.
  const minimal = [...baseArgs]
  if (resolvedLoraPath && supports("--lora")) minimal.push("--lora", resolvedLoraPath)
  candidates.push({ label: "minimal", args: minimal })

  // Bare fallback: model + kernels only.
  candidates.push({ label: "bare", args: [...baseArgs] })

  const deduped: Array<LocalPsionicLaunchPlan> = []
  const seen = new Set<string>()
  for (const plan of candidates) {
    const key = plan.args.join("\0")
    if (seen.has(key)) continue
    seen.add(key)
    deduped.push(plan)
  }
  return deduped
}

export function isCliUsageFailure(exitCode: number | null, logContent: string): boolean {
  if (exitCode === 2) return true
  return /\bUsage:\s|\bunknown (?:argument|option|flag)\b|\bunrecognized (?:argument|option|flag)\b/i.test(
    logContent
  )
}

export function isTransientGpuMemoryFailure(
  exitCode: number | null,
  logContent: string
): boolean {
  if (exitCode === 0 || exitCode === 2) return false
  return /\binsufficient GPU VRAM\b|\bCUDA_ERROR_OUT_OF_MEMORY\b|\bout of memory\b|\bpsionic-metal-heavy\.lock\b/i.test(
    logContent
  )
}

/**
 * Compute the minimum CUDA SGMV LoRA VRAM pool size (MiB) required to load `loraPath`
 * cleanly on `psionic-qwen4-serve`. Prevents `qwen4-cuda.c`'s 64 MiB fallback when free
 * VRAM after model + KV + prefix load is < 4 GiB from rejecting the 86.3 MiB PQ4A LoRA.
 */
export function computeLoraPoolVramMb(
  loraPath: string | undefined,
  env: NodeJS.ProcessEnv = process.env
): string | undefined {
  if (!loraPath) return undefined
  let bytes = 96 * 1024 * 1024
  try {
    const st = fs.statSync(loraPath)
    if (st.isFile() && st.size > 0) bytes = st.size
  } catch {
    // use safe 96 MiB fallback estimate
  }
  const neededMb = Math.max(128, Math.ceil((bytes * 1.25) / (1024 * 1024) / 16) * 16)
  const existing = Number.parseInt(env["QWEN4_LORA_VRAM_MB"]?.trim() ?? "", 10)
  if (Number.isFinite(existing) && existing >= neededMb) {
    return String(existing)
  }
  return String(neededMb)
}

export function formatProcessFailureLog(logContent: string): string {
  const trimmed = logContent.trim()
  if (!trimmed) return ""
  const lines = trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  const diagnosticLines = lines.filter((line) => !/^Usage:\s/i.test(line))
  if (diagnosticLines.length > 0) {
    const joined = diagnosticLines.slice(-4).join(" | ")
    return joined.length > 400 ? joined.slice(-400) : joined
  }
  return trimmed.length > 320 ? `${trimmed.slice(0, 320)}…` : trimmed
}

/**
 * Ensure a discovered local Psionic Metal/CUDA server is running with the exact requested
 * base / LoRA variant on its loopback port. Spawns detached with logs in
 * `~/.openagents/psionic-code/logs/` so the warm server stays loaded across `psi` restarts.
 */
export async function ensureLocalPsionicServer(
  spec: InstalledLocalPsionicModel,
  options: {
    readonly onProgress?: ((msg: string) => void) | undefined
    readonly fetchImpl?: typeof fetch | undefined
    readonly timeoutMs?: number | undefined
    readonly homeDir?: string | undefined
    readonly probeListeningProcess?:
      | ((port: number) => Promise<ListeningProcessInfo | undefined>)
      | undefined
    readonly stopExistingOnPort?:
      | ((port: number, homeDir: string, fetchImpl: typeof fetch) => Promise<void>)
      | undefined
    readonly processProbeDeps?:
      | Pick<LocalPsionicProcessProbeDeps, "existsSync" | "realpathSync" | "platform" | "tmpDir">
      | undefined
  } = {}
): Promise<string> {
  const fetchImpl = options.fetchImpl ?? fetch
  const homeDir = options.homeDir ?? os.homedir()
  const baseUrl = `http://127.0.0.1:${spec.port}/v1`
  const stopExisting = options.stopExistingOnPort ?? stopExistingPsionicOnPort

  if (await isServerHealthy(spec.port, fetchImpl)) {
    const runningProc =
      options.probeListeningProcess !== undefined
        ? await options.probeListeningProcess(spec.port)
        : options.fetchImpl === undefined
          ? await probeListeningProcessExecutable(spec.port, options.processProbeDeps)
          : undefined
    const binaryAssessment = isStaleOrEphemeralServerBinary(
      runningProc?.executablePath,
      spec.binaryPath,
      {
        ...options.processProbeDeps,
        ...(runningProc !== undefined ? { runningExistsOnDisk: runningProc.existsOnDisk } : {})
      }
    )

    if (binaryAssessment.stale) {
      const reasonText =
        binaryAssessment.detail ?? `stale binary on port ${spec.port}`
      options.onProgress?.(
        `Restarting local Psionic server on port ${spec.port} (${reasonText}) with ${spec.binaryPath}…`
      )
      await stopExisting(spec.port, homeDir, fetchImpl)
    } else {
      const props = await probePsionicServerProps(spec.port, fetchImpl)
      if (propsMatchRequestedLora(props, spec.loraPath)) {
        return baseUrl
      }
      options.onProgress?.(`Switching local Psionic server on port ${spec.port} to ${spec.label}…`)
      await stopExisting(spec.port, homeDir, fetchImpl)
    }
  }

  // Only one >=4 GiB local GPU/Metal model may hold VRAM or `/tmp/psionic-metal-heavy.lock` at once (#14688).
  // Stop any sibling local Psionic server on the other port before booting `spec`.
  const siblingPort = spec.port === 8093 ? 8095 : spec.port === 8095 ? 8093 : undefined
  if (siblingPort !== undefined && (await isServerHealthy(siblingPort, fetchImpl))) {
    const slotLabel = process.platform === "darwin" ? "Metal slot" : "GPU memory"
    options.onProgress?.(`Stopping sibling local Psionic server on port ${siblingPort} to free ${slotLabel}…`)
    await stopExisting(siblingPort, homeDir, fetchImpl)
  }

  const resolvedLoraPath = spec.loraPath
    ? await ensureLoraFileOnDisk(spec, {
        onProgress: options.onProgress,
        fetchImpl,
        homeDir,
        customFetchProvided: options.fetchImpl !== undefined
      })
    : undefined

  const displayLabel = resolvedLoraPath
    ? spec.label.replace(" · downloads 86 MB LoRA", "")
    : spec.label

  if (process.platform === "linux") {
    sanitizeLinuxElfFileInPlace(spec.binaryPath)
  }
  try {
    fs.chmodSync(spec.binaryPath, 0o755)
  } catch {
    // read-only path (e.g. root-owned global package)
  }

  let helpText = await probeBinaryHelpText(spec.binaryPath)

  // If the resolved `psionic-qwen4-serve` lives in `~/.openagents/bin/` (not the bundled npm
  // platform package) and predates `--dflash2`, force-upgrade `~/.openagents/bin/` from the
  // pinned SHA-256-verified `OpenAgentsInc/psionic` GitHub Release so users always get the
  // matched current binary + kernels instead of running a stale legacy server.
  const userBinDir = path.resolve(homeDir, ".openagents", "bin")
  const resolvedBinDir = path.resolve(path.dirname(spec.binaryPath))
  if (
    spec.kind === "pq4a" &&
    options.fetchImpl === undefined &&
    resolvedBinDir === userBinDir &&
    helpText !== undefined &&
    !helpText.includes("--dflash2")
  ) {
    try {
      const upgraded = await ensurePsionicReleaseBinaries({
        homeDir,
        onProgress: options.onProgress
      })
      if (upgraded.installed) {
        helpText = await probeBinaryHelpText(spec.binaryPath)
      }
    } catch {
      // Offline or release unavailable; fall through to compatible launch plans below.
    }
  }

  const plans = buildLocalPsionicLaunchPlans(spec, resolvedLoraPath, helpText)

  const logDir = path.join(homeDir, ".openagents", "psionic-code", "logs")
  const pidDir = path.join(homeDir, ".openagents", "psionic-code", "pids")
  fs.mkdirSync(logDir, { recursive: true, mode: 0o700 })
  fs.mkdirSync(pidDir, { recursive: true, mode: 0o700 })
  const logPath = path.join(logDir, `${spec.kind}.log`)

  const readFullLog = (): string => {
    try {
      return fs.readFileSync(logPath, "utf8")
    } catch {
      return ""
    }
  }

  const deadline = Date.now() + (options.timeoutMs ?? 60_000)
  let gpuMemRetries = 0
  const maxGpuMemRetries = 4

  for (let planIdx = 0; planIdx < plans.length; planIdx += 1) {
    const plan = plans[planIdx]!
    const logFd = fs.openSync(logPath, "w")

    options.onProgress?.(
      planIdx === 0 && gpuMemRetries === 0
        ? `Booting ${displayLabel} on 127.0.0.1:${spec.port}…`
        : gpuMemRetries > 0
          ? `Booting ${displayLabel} on 127.0.0.1:${spec.port} (GPU memory retry ${gpuMemRetries}/${maxGpuMemRetries})…`
          : `Retrying ${displayLabel} in ${plan.label} mode on 127.0.0.1:${spec.port}…`
    )
    const loraPoolMb = computeLoraPoolVramMb(resolvedLoraPath)
    const spawnEnv: NodeJS.ProcessEnv =
      loraPoolMb !== undefined
        ? { ...process.env, QWEN4_LORA_VRAM_MB: loraPoolMb }
        : process.env
    let child: ChildProcess
    let spawnError: Error | undefined
    try {
      child = spawn(spec.binaryPath, plan.args, {
        detached: true,
        stdio: ["ignore", "ignore", logFd],
        env: spawnEnv
      })
      child.on("error", (err) => {
        spawnError = err
      })
    } finally {
      fs.closeSync(logFd)
    }
    managedChildren.set(spec.id, child)
    if (child.pid !== undefined) {
      try {
        fs.writeFileSync(path.join(pidDir, `port-${spec.port}.pid`), `${child.pid}\n`, {
          mode: 0o600
        })
      } catch {
        // non-fatal
      }
    }

    let exitedEarly = false
    while (Date.now() < deadline) {
      if (spawnError) {
        managedChildren.delete(spec.id)
        throw new Error(
          `Failed to launch ${displayLabel} (${spec.binaryPath}): ${spawnError.message}`
        )
      }
      if (child.exitCode !== null) {
        managedChildren.delete(spec.id)
        const rawLog = readFullLog()
        if (
          gpuMemRetries < maxGpuMemRetries &&
          Date.now() + 1_200 < deadline &&
          isTransientGpuMemoryFailure(child.exitCode, rawLog)
        ) {
          gpuMemRetries += 1
          options.onProgress?.(
            `Waiting for kernel GPU memory reclaim before retrying ${displayLabel} (${gpuMemRetries}/${maxGpuMemRetries})…`
          )
          await new Promise<void>((resolve) => {
            setTimeout(resolve, 900)
          })
          planIdx -= 1
          exitedEarly = true
          break
        }
        if (planIdx + 1 < plans.length && isCliUsageFailure(child.exitCode, rawLog)) {
          exitedEarly = true
          break
        }
        const summary = formatProcessFailureLog(rawLog)
        throw new Error(
          `${displayLabel} exited with code ${child.exitCode}${summary ? `: ${summary}` : ""}`
        )
      }
      if (await isServerHealthy(spec.port, fetchImpl)) {
        child.unref()
        return baseUrl
      }
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 250)
      })
    }

    if (exitedEarly) {
      continue
    }

    child.kill("SIGTERM")
    managedChildren.delete(spec.id)
    throw new Error(`Timed out waiting for ${displayLabel} on 127.0.0.1:${spec.port}`)
  }

  throw new Error(`Failed to start ${displayLabel} on 127.0.0.1:${spec.port}`)
}

export async function stopLocalPsionicServerOnPort(
  port: number,
  homeDir: string = os.homedir(),
  fetchImpl: typeof fetch = fetch
): Promise<void> {
  for (const [key, child] of managedChildren.entries()) {
    if ((port === 8093 && key === "local/pq4a") || (port === 8095 && key === "local/mistral-5-nano")) {
      if (child.exitCode === null) {
        try {
          child.kill("SIGTERM")
        } catch {
          // ignore
        }
      }
      managedChildren.delete(key)
    }
  }
  await stopExistingPsionicOnPort(port, homeDir, fetchImpl)
  const pidFile = path.join(homeDir, ".openagents", "psionic-code", "pids", `port-${port}.pid`)
  try {
    fs.unlinkSync(pidFile)
  } catch {
    // ignore missing pid file
  }
}

export function stopManagedPsionicServers(): void {
  for (const child of managedChildren.values()) {
    if (child.exitCode === null) {
      child.kill("SIGTERM")
    }
  }
  managedChildren.clear()
}

export interface InstalledLocalDecisionServer {
  readonly id: "local/nemotron-3.5-decision-8b"
  readonly label: string
  readonly binaryPath: string
  readonly shaderPath: string | undefined
  readonly modelDir: string
  readonly port: number
}

export function discoverInstalledLocalDecisionServer(
  _homeDir: string = os.homedir(),
  _env: NodeJS.ProcessEnv = process.env
): InstalledLocalDecisionServer | undefined {
  // Decision model support is disabled in Psionic Code v0.2 (PQ4A-only).
  return undefined
}

export async function ensureLocalDecisionServer(
  _spec: InstalledLocalDecisionServer,
  _options: {
    readonly fetchImpl?: typeof fetch | undefined
    readonly timeoutMs?: number | undefined
    readonly layout?: string | undefined
    readonly cpuOnly?: boolean | undefined
    readonly homeDir?: string | undefined
  } = {}
): Promise<string> {
  throw new Error("Decision model is not enabled in Psionic Code v0.2 (PQ4A-only).")
}
