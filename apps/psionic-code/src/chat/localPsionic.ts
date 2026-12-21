/**
 * Layer 2 — Local Psionic Metal sidecar discovery, PQ4A surgical LoRA support & on-demand launcher.
 *
 * Discovers installed Psionic PQ4A server in `~/.openagents/bin/` and models in
 * `~/.openagents/models/`:
 * - `local/pq4a`: `psionic-qwen4-serve` + Qwen4-35B-A3B + PQ4A v24_L11_24 surgical LoRA + DFlash2
 *   (`~/.openagents/models/qwen4-35b-a3b/psionic-surgical-lora/adapter_model.safetensors`,
 *   auto-downloaded & SHA-256 verified from `OpenAgents/psionic-qwen4-abliterated` if missing)
 */
import { execFile, execFileSync, spawn, type ChildProcess } from "node:child_process"
import { createHash } from "node:crypto"
import { setTimeout as delayMs } from "node:timers/promises"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  DEFAULT_SIDECAR_ABORT_TIMEOUT_MS,
  DEFAULT_SIDECAR_DRAIN_POLL_MS,
  DEFAULT_SIDECAR_DRAIN_TIMEOUT_MS,
  DEFAULT_SIDECAR_SIGTERM_TIMEOUT_MS,
  gracefulStopSidecar,
  type GracefulStopSidecarResult
} from "@openagentsinc/agent/sidecars/HttpSidecarSupervisor.ts"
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
import {
  clearLocalPsionicCapabilityCachesForTests,
  setCachedLocalPsionicServerCapabilities
} from "@openagentsinc/agent/psionic-engine/providers/localPsionicWireHelpers.ts"
import {
  auditSidecarConfinement,
  SIDECAR_CONFINEMENT_CONTRACT,
  extractPsionicSidecarConfinement,
  formatBytesHumanCompact,
  formatPsionicResidencySummary,
  formatPsionicSandboxSummary,
  isStrictSidecarConfinementEnabled,
  isValidTrustManifestSha256,
  supportsPsionicWireV2FromServerInfo,
  type PsionicServerSandboxInfo,
  type SidecarConfinementAuditOptions,
  type SidecarConfinementAuditResult,
  type SidecarConfinementVerdict
} from "./sidecarConfinement.ts"
import { resolveSwarmBinaryPath } from "@openagentsinc/agent/sidecars/swarmSeedManager.ts"
import {
  isCloudFeatureEnabled,
  isExperimentalMistral5NanoEnabled,
  isExperimentalMuseGlimmerEnabled
} from "../features.ts"
import {
  CloudEndpointBlockedError,
  assertLocalPsionicEndpointUrl,
  isForbiddenCloudEndpointUrl
} from "../runtime/localInferenceGuard.ts"
import { isStrictLoopbackUrl } from "../runtime/loopback.ts"
import {
  acquireLocalPsionicParentBinding,
  isLocalPsionicParentBindingActive
} from "../runtime/parentBinding.ts"

export { acquireLocalPsionicParentBinding, isLocalPsionicParentBindingActive }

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
  readonly kind: "pq4a" | "nemochonk" | "glimmer"
}

export const PsionicActiveBackendSchema = Schema.Literals(["metal", "cuda", "tpu", "cpu"])
export type PsionicActiveBackend = typeof PsionicActiveBackendSchema.Type

export const PsionicAppliedModelDefaultSchema = Schema.Struct({
  flag: Schema.String,
  value: Schema.Union([Schema.String, Schema.Number, Schema.Boolean]),
  entry_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  file: Schema.optionalKey(Schema.NullOr(Schema.String))
})
export interface PsionicAppliedModelDefault
  extends Schema.Schema.Type<typeof PsionicAppliedModelDefaultSchema> {}

export const PsionicModelDefaultsSchema = Schema.Struct({
  enabled: Schema.Boolean,
  matched_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  file: Schema.optionalKey(Schema.NullOr(Schema.String)),
  reason: Schema.optionalKey(Schema.NullOr(Schema.String)),
  applied: Schema.optionalKey(Schema.Array(PsionicAppliedModelDefaultSchema))
})
export interface PsionicModelDefaults
  extends Schema.Schema.Type<typeof PsionicModelDefaultsSchema> {}

export const PsionicCapacitiesSchema = Schema.Struct({
  max_ctx: Schema.optionalKey(Schema.Number),
  max_slots: Schema.optionalKey(Schema.Number),
  kv_cache_tokens: Schema.optionalKey(Schema.Number),
  qsa_slots: Schema.optionalKey(Schema.Number),
  gdn_slots: Schema.optionalKey(Schema.Number),
  swa_slots: Schema.optionalKey(Schema.Number),
  prefix_slots: Schema.optionalKey(Schema.Number)
})
export interface PsionicCapacities extends Schema.Schema.Type<typeof PsionicCapacitiesSchema> {}

export const PsionicCapabilitiesSchema = Schema.Struct({
  strict_tools: Schema.optionalKey(Schema.Boolean),
  structural_tag: Schema.optionalKey(Schema.Boolean),
  external_corpus: Schema.optionalKey(Schema.Boolean),
  max_new_tokens_zero: Schema.optionalKey(Schema.Boolean),
  responses_api: Schema.optionalKey(Schema.Boolean),
  health_generate: Schema.optionalKey(Schema.Boolean),
  tiered_cache_telemetry: Schema.optionalKey(Schema.Boolean),
  vision: Schema.optionalKey(Schema.Boolean),
  speculative_decoding: Schema.optionalKey(Schema.Boolean),
  psionic_wire_v2: Schema.optionalKey(Schema.Boolean)
})
export interface PsionicCapabilities
  extends Schema.Schema.Type<typeof PsionicCapabilitiesSchema> {}

export const PsionicCacheStatsSchema = Schema.Struct({
  device_hits: Schema.optionalKey(Schema.Number),
  host_hits: Schema.optionalKey(Schema.Number),
  l3_hits: Schema.optionalKey(Schema.Number),
  device_tokens: Schema.optionalKey(Schema.Number),
  host_tokens: Schema.optionalKey(Schema.Number),
  l3_tokens: Schema.optionalKey(Schema.Number),
  evictions: Schema.optionalKey(Schema.Number),
  num_retractions_total: Schema.optionalKey(Schema.Number)
})
export interface PsionicCacheStats extends Schema.Schema.Type<typeof PsionicCacheStatsSchema> {}

export const PsionicDefaultGenerationSettingsSchema = Schema.Struct({
  n_ctx: Schema.optionalKey(Schema.Number),
  max_ctx: Schema.optionalKey(Schema.Number)
})
export interface PsionicDefaultGenerationSettings
  extends Schema.Schema.Type<typeof PsionicDefaultGenerationSettingsSchema> {}

export const PsionicSandboxSchema = Schema.Struct({
  confined: Schema.Boolean,
  mechanism: Schema.optionalKey(Schema.NullOr(Schema.String)),
  trust_manifest_sha256: Schema.optionalKey(Schema.NullOr(Schema.String))
})
export interface PsionicSandboxWire extends Schema.Schema.Type<typeof PsionicSandboxSchema> {}

export const PsionicServerInfoSchema = Schema.Struct({
  ok: Schema.optionalKey(Schema.Boolean),
  status: Schema.optionalKey(Schema.String),
  engine_build: Schema.optionalKey(Schema.NullOr(Schema.String)),
  backend: Schema.optionalKey(Schema.NullOr(Schema.String)),
  active_backend: Schema.optionalKey(Schema.NullOr(PsionicActiveBackendSchema)),
  model: Schema.optionalKey(Schema.NullOr(Schema.String)),
  model_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  model_family: Schema.optionalKey(Schema.NullOr(Schema.String)),
  architecture: Schema.optionalKey(Schema.NullOr(Schema.String)),
  weights_sha256: Schema.optionalKey(Schema.NullOr(Schema.String)),
  manifest_root: Schema.optionalKey(Schema.NullOr(Schema.String)),
  lora_manifest_root: Schema.optionalKey(Schema.NullOr(Schema.String)),
  active_lora_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  active_lora_path: Schema.optionalKey(Schema.NullOr(Schema.String)),
  max_ctx: Schema.optionalKey(Schema.Number),
  maxCtx: Schema.optionalKey(Schema.Number),
  max_ctx_tokens: Schema.optionalKey(Schema.Number),
  n_ctx: Schema.optionalKey(Schema.Number),
  max_seq: Schema.optionalKey(Schema.Number),
  context_length: Schema.optionalKey(Schema.Number),
  max_context_length: Schema.optionalKey(Schema.Number),
  kv_dtype: Schema.optionalKey(Schema.NullOr(Schema.String)),
  mtp_ready: Schema.optionalKey(Schema.Boolean),
  dflash_ready: Schema.optionalKey(Schema.Boolean),
  draft_k: Schema.optionalKey(Schema.Number),
  vision_ready: Schema.optionalKey(Schema.Boolean),
  template_sha256: Schema.optionalKey(Schema.NullOr(Schema.String)),
  chat_template_override: Schema.optionalKey(Schema.NullOr(Schema.String)),
  thinking_control: Schema.optionalKey(Schema.NullOr(Schema.String)),
  max_slots: Schema.optionalKey(Schema.Number),
  total_slots: Schema.optionalKey(Schema.Number),
  maxSlots: Schema.optionalKey(Schema.Number),
  supports_tools: Schema.optionalKey(Schema.Boolean),
  decoder_harness: Schema.optionalKey(Schema.Union([Schema.Boolean, Schema.String])),
  zdr: Schema.optionalKey(Schema.Boolean),
  cache_ttl_sec: Schema.optionalKey(Schema.Number),
  disk_cache_encrypted: Schema.optionalKey(Schema.Boolean),
  gpu_allocated_mb: Schema.optionalKey(Schema.Number),
  ple_mmap_mb: Schema.optionalKey(Schema.Number),
  estimated_device_inf_mb: Schema.optionalKey(Schema.Number),
  estimated_host_inf_mb: Schema.optionalKey(Schema.Number),
  in_flight_requests: Schema.optionalKey(Schema.Number),
  draining: Schema.optionalKey(Schema.Boolean),
  gpu_resident_bytes: Schema.optionalKey(Schema.Number),
  host_anon_bytes: Schema.optionalKey(Schema.Number),
  peak_footprint_bytes: Schema.optionalKey(Schema.Number),
  kernel_cache_hit: Schema.optionalKey(Schema.Boolean),
  compile_ms: Schema.optionalKey(Schema.Number),
  kernel_cache_timeout_fallbacks: Schema.optionalKey(Schema.Number),
  psionic_wire_versions: Schema.optionalKey(Schema.Array(Schema.Number)),
  confined: Schema.optionalKey(Schema.Boolean),
  mechanism: Schema.optionalKey(Schema.NullOr(Schema.String)),
  trust_manifest_sha256: Schema.optionalKey(Schema.NullOr(Schema.String)),
  sandbox: Schema.optionalKey(Schema.NullOr(PsionicSandboxSchema)),
  default_generation_settings: Schema.optionalKey(
    Schema.NullOr(PsionicDefaultGenerationSettingsSchema)
  ),
  capacities: Schema.optionalKey(Schema.NullOr(PsionicCapacitiesSchema)),
  capabilities: Schema.optionalKey(Schema.NullOr(PsionicCapabilitiesSchema)),
  model_defaults: Schema.optionalKey(Schema.NullOr(PsionicModelDefaultsSchema)),
  cache_stats: Schema.optionalKey(Schema.NullOr(PsionicCacheStatsSchema))
})
export interface PsionicServerInfo extends Schema.Schema.Type<typeof PsionicServerInfoSchema> {}

const PsionicServerInfoJson = Schema.fromJsonString(PsionicServerInfoSchema)

export const PsionicHealthGenerateWireSchema = Schema.Struct({
  ok: Schema.optionalKey(Schema.Boolean),
  status: Schema.optionalKey(Schema.String),
  active_backend: Schema.optionalKey(Schema.NullOr(Schema.String)),
  elapsed_ms: Schema.optionalKey(Schema.Number),
  generated_tokens: Schema.optionalKey(Schema.Number),
  queue_state: Schema.optionalKey(Schema.NullOr(Schema.String)),
  error: Schema.optionalKey(Schema.NullOr(Schema.String))
})
export interface PsionicHealthGenerateWire
  extends Schema.Schema.Type<typeof PsionicHealthGenerateWireSchema> {}

const PsionicHealthGenerateJson = Schema.fromJsonString(PsionicHealthGenerateWireSchema)

export type PsionicHealthGenerateState =
  | "healthy"
  | "busy"
  | "wedged"
  | "unhealthy"
  | "unsupported"

export interface PsionicHealthGenerateResult {
  readonly ok: boolean
  readonly state: PsionicHealthGenerateState
  readonly httpStatus?: number | undefined
  readonly timedOut: boolean
  readonly supported: boolean
  readonly activeBackend?: string | undefined
  readonly elapsedMs: number
  readonly generatedTokens?: number | undefined
  readonly queueState?: string | undefined
  readonly error?: string | undefined
  readonly guidance: string
  readonly checkedAtMs: number
}

export {
  auditSidecarConfinement,
  SIDECAR_CONFINEMENT_CONTRACT,
  extractPsionicSidecarConfinement,
  formatBytesHumanCompact,
  formatPsionicResidencySummary,
  formatPsionicSandboxSummary,
  isStrictSidecarConfinementEnabled,
  isValidTrustManifestSha256,
  supportsPsionicWireV2FromServerInfo,
  type PsionicServerSandboxInfo,
  type SidecarConfinementAuditOptions,
  type SidecarConfinementAuditResult,
  type SidecarConfinementVerdict
}

export interface PsionicServerProps {
  readonly modelId: string | undefined
  readonly activeLoraId: string | undefined
  readonly activeLoraPath: string | undefined
  readonly dflashReady: boolean
  readonly draftK: number | undefined
  readonly contextWindowTokens?: number | undefined
  readonly maxSlots?: number | undefined
  readonly inFlightRequests?: number | undefined
  readonly draining?: boolean | undefined
  readonly gpuResidentBytes?: number | undefined
  readonly hostAnonBytes?: number | undefined
  readonly peakFootprintBytes?: number | undefined
  readonly kernelCacheHit?: boolean | undefined
  readonly compileMs?: number | undefined
  readonly kernelCacheTimeoutFallbacks?: number | undefined
  readonly sandbox?: PsionicServerSandboxInfo | undefined
  readonly psionicWireVersions?: ReadonlyArray<number> | undefined
}

export interface PsionicProbedServerInfo {
  readonly source: "server_info" | "props" | "health"
  readonly info: PsionicServerInfo
  readonly props: PsionicServerProps
  readonly probedAtMs: number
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

export function resolvePreferredGlimmerBinaryPath(opts: {
  readonly homeDir?: string | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly bundledBinDirs?: readonly string[] | undefined
  readonly platform?: NodeJS.Platform | undefined
}): string | null {
  const platform = opts.platform ?? process.platform
  const homeDir = opts.homeDir ?? os.homedir()
  const env = opts.env ?? process.env
  const explicit =
    env.OA_PSIONIC_GLIMMER_BIN?.trim() ||
    env.PSIONIC_GLIMMER_SERVE_BIN?.trim() ||
    env.PSIONIC_GLIMMER_BIN?.trim()
  if (explicit && isExecutableFile(explicit)) {
    return path.resolve(explicit)
  }
  const binName = platform === "win32" ? "psionic-glimmer-serve.exe" : "psionic-glimmer-serve"
  const bundledDirs = opts.bundledBinDirs ?? resolveBundledPsionicBinDirs({ env, platform })
  const bundledHit = resolveExecutableInDirs(binName, bundledDirs)
  const userHit = resolveExecutableInDirs(binName, [path.join(homeDir, ".openagents", "bin")])
  if (bundledHit && userHit) {
    try {
      const bMtime = fs.statSync(bundledHit).mtimeMs
      const uMtime = fs.statSync(userHit).mtimeMs
      return uMtime >= bMtime ? userHit : bundledHit
    } catch {
      return userHit
    }
  }
  return userHit ?? bundledHit
}

export function localPsionicProviderName(kind: InstalledLocalPsionicModel["kind"]): string {
  return Match.value(kind).pipe(
    Match.when("pq4a", () => "psionic-pq4a"),
    Match.when("nemochonk", () => "psionic-nemochonk"),
    Match.when("glimmer", () => "psionic-glimmer"),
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

  if (isExperimentalMuseGlimmerEnabled(env)) {
    const glimmerDir = path.join(modelsDir, "muse-glimmer-1.5")
    const glimmerInt4Dir = path.join(modelsDir, "muse-glimmer-1.5-int4")
    const glimmerNvfp4Dir = path.join(modelsDir, "muse-glimmer-1.5-nvfp4")

    const dirHasPartFiles = (dir: string): boolean => {
      try {
        return fs.readdirSync(dir).some((entry) => entry.endsWith(".part"))
      } catch {
        return false
      }
    }
    const resolveSafetensorsTrunkDir = (dir: string, shardCount: number): string | undefined => {
      if (dirHasPartFiles(dir)) return undefined
      if (
        !existingFile(path.join(dir, "model.safetensors.index.json")) &&
        !existingFile(path.join(dir, "model.safetensors"))
      ) {
        return undefined
      }
      if (!existingFile(path.join(dir, "tokenizer.json"))) return undefined
      for (let i = 1; i <= shardCount; i++) {
        const shardName = `model-${String(i).padStart(5, "0")}-of-${String(shardCount).padStart(5, "0")}.safetensors`
        if (!existingFile(path.join(dir, shardName))) return undefined
      }
      return dir
    }

    const glimmerGgufReady =
      !dirHasPartFiles(glimmerDir) &&
      existingFile(path.join(glimmerDir, "Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf"))
    const glimmerInt4Ready = resolveSafetensorsTrunkDir(glimmerInt4Dir, 4)
    const glimmerNvfp4Ready = resolveSafetensorsTrunkDir(glimmerNvfp4Dir, 5)

    const glimmerBase = glimmerGgufReady || glimmerInt4Ready || glimmerNvfp4Ready
    const activeRootDir =
      glimmerBase === glimmerInt4Dir
        ? glimmerInt4Dir
        : glimmerBase === glimmerNvfp4Dir
          ? glimmerNvfp4Dir
          : glimmerDir

    const glimmerDflash =
      glimmerBase === glimmerInt4Dir
        ? (existingFile(path.join(glimmerInt4Dir, "dflash2", "model.safetensors"))
            ? path.join(glimmerInt4Dir, "dflash2")
            : existingFile(path.join(modelsDir, "muse-glimmer-1.5-int4-assistant", "model.safetensors"))
              ? path.join(modelsDir, "muse-glimmer-1.5-int4-assistant")
              : undefined)
        : glimmerBase === glimmerNvfp4Dir
          ? (existingFile(path.join(glimmerNvfp4Dir, "dflash2", "model.safetensors"))
              ? path.join(glimmerNvfp4Dir, "dflash2")
              : existingFile(path.join(modelsDir, "muse-glimmer-1.5-nvfp4-assistant", "model.safetensors"))
                ? path.join(modelsDir, "muse-glimmer-1.5-nvfp4-assistant")
                : undefined)
          : existingFile(path.join(glimmerDir, "dflash-Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf"))
    const glimmerMmproj = existingFile(
      path.join(glimmerDir, "mmproj-Muse-Glimmer-1.5-30B-INT4.gguf")
    )
    const glimmerLora =
      existingFile(
        path.join(activeRootDir, "psionic-glimmer-1.5-surgical-lora", "adapter_model.safetensors")
      ) ??
      existingFile(
        path.join(glimmerDir, "psionic-glimmer-1.5-surgical-lora", "adapter_model.safetensors")
      ) ??
      existingFile(path.join(activeRootDir, "adapter_model.safetensors"))

    const glimmerBin = resolvePreferredGlimmerBinaryPath({
      homeDir,
      env,
      bundledBinDirs
    })
    if (glimmerBin && isExecutableFile(glimmerBin) && glimmerBase) {
      const kernelNames =
        process.platform === "darwin"
          ? ["glimmer-kernels.metal", "glimmer-kernels-cuda.ptxb", "glimmer-kernels-cuda.cu"]
          : ["glimmer-kernels-cuda.ptxb", "glimmer-kernels-cuda.cu", "glimmer-kernels.metal"]
      const kernelDirs = [path.dirname(glimmerBin), path.join(homeDir, ".openagents", "bin")]
      let glimmerKernels: string | undefined
      for (const kn of kernelNames) {
        for (const kd of kernelDirs) {
          const hit = existingFile(path.join(kd, kn))
          if (hit) {
            glimmerKernels = hit
            break
          }
        }
        if (glimmerKernels) break
      }
      const glimmerBackend =
        process.platform === "linux"
          ? "Local CUDA"
          : process.platform === "win32"
            ? "Local GPU"
            : "Local Metal"
      const quantSuffix =
        glimmerBase === glimmerInt4Dir
          ? " · fractional_q4 W4A8"
          : glimmerBase === glimmerNvfp4Dir
            ? " · NVFP4"
            : ""
      found.push({
        id: "local/muse-glimmer-1.5",
        label: glimmerDflash
          ? `Muse Glimmer 1.5 — 30B + DFlash2 (${glimmerBackend}${quantSuffix})`
          : `Muse Glimmer 1.5 — 30B (${glimmerBackend}${quantSuffix})`,
        binaryPath: glimmerBin,
        kernelsPath: glimmerKernels,
        modelPath: glimmerBase,
        mtpPath: undefined,
        dflashDir: glimmerDflash,
        mmprojPath: glimmerMmproj,
        loraPath: glimmerLora,
        loraInstalled: true,
        port: 8096,
        kind: "glimmer"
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

const MAX_PROBE_CACHE_ENTRIES = 64
const serverInfoCache = new Map<string, PsionicProbedServerInfo>()
const healthGenerateCache = new Map<string, PsionicHealthGenerateResult>()
const binaryServerInfoCache = new Map<string, PsionicServerInfo>()

function setBoundedMapEntry<V>(map: Map<string, V>, key: string, value: V, limit: number): void {
  if (map.has(key)) map.delete(key)
  map.set(key, value)
  while (map.size > limit) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

export function resolvePsionicServerRootUrl(baseUrlOrPort: string | number): string {
  if (typeof baseUrlOrPort === "number") {
    return `http://127.0.0.1:${baseUrlOrPort}`
  }
  const clean = baseUrlOrPort.trim().replace(/\/+$/, "")
  return clean.replace(/\/v1$/i, "")
}

export function normalizePsionicProbeCacheKey(baseUrlOrPort: string | number): string {
  const root = resolvePsionicServerRootUrl(baseUrlOrPort)
  try {
    const parsed = new URL(root)
    const rawHost = parsed.hostname.toLowerCase().replace(/\.+$/, "")
    const host =
      rawHost === "localhost" || rawHost === "::1" || rawHost === "[::1]" ? "127.0.0.1" : rawHost
    const port = parsed.port ? `:${parsed.port}` : ""
    const pathname = parsed.pathname.replace(/\/+$/, "").toLowerCase()
    return `${parsed.protocol.toLowerCase()}//${host}${port}${pathname}`
  } catch {
    return root.toLowerCase()
  }
}

export function getCachedPsionicServerInfo(
  baseUrlOrPort: string | number
): PsionicProbedServerInfo | undefined {
  return serverInfoCache.get(normalizePsionicProbeCacheKey(baseUrlOrPort))
}

export function setCachedPsionicServerInfo(
  baseUrlOrPort: string | number,
  probed: PsionicProbedServerInfo
): void {
  const key = normalizePsionicProbeCacheKey(baseUrlOrPort)
  setBoundedMapEntry(serverInfoCache, key, probed, MAX_PROBE_CACHE_ENTRIES)
  const caps = probed.info.capabilities
  const wireVersions = probed.info.psionic_wire_versions
  if (
    caps?.strict_tools !== undefined ||
    caps?.structural_tag !== undefined ||
    wireVersions !== undefined
  ) {
    setCachedLocalPsionicServerCapabilities(key, {
      ...(caps?.strict_tools !== undefined ? { strictTools: caps.strict_tools } : {}),
      ...(caps?.structural_tag !== undefined ? { structuralTag: caps.structural_tag } : {}),
      ...(wireVersions !== undefined ? { psionicWireVersions: wireVersions } : {})
    })
  }
}

export function getCachedPsionicHealthGenerate(
  baseUrlOrPort: string | number
): PsionicHealthGenerateResult | undefined {
  return healthGenerateCache.get(normalizePsionicProbeCacheKey(baseUrlOrPort))
}

export function clearPsionicServerProbeCachesForTests(): void {
  serverInfoCache.clear()
  healthGenerateCache.clear()
  binaryServerInfoCache.clear()
  clearLocalPsionicCapabilityCachesForTests()
}

export function decodePsionicServerInfoText(text: string): PsionicServerInfo | undefined {
  const decoded = Schema.decodeUnknownOption(PsionicServerInfoJson)(text)
  return Option.isSome(decoded) ? decoded.value : undefined
}

function extractContextWindowTokensFromProps(info: PsionicServerInfo): number | undefined {
  const rawCtx =
    info.max_ctx ??
    info.capacities?.max_ctx ??
    info.maxCtx ??
    info.max_ctx_tokens ??
    info.n_ctx ??
    info.max_seq ??
    info.context_length ??
    info.max_context_length ??
    info.default_generation_settings?.max_ctx ??
    info.default_generation_settings?.n_ctx
  return rawCtx !== undefined && Number.isFinite(rawCtx) && rawCtx >= 2_048
    ? Math.floor(rawCtx)
    : undefined
}

function extractMaxSlotsFromProps(info: PsionicServerInfo): number | undefined {
  const rawSlots =
    info.max_slots ?? info.capacities?.max_slots ?? info.total_slots ?? info.maxSlots
  return rawSlots !== undefined && Number.isFinite(rawSlots) && rawSlots >= 1
    ? Math.floor(rawSlots)
    : undefined
}

function buildServerPropsFromInfo(
  primary: PsionicServerInfo | undefined,
  fallbackHealth: PsionicServerInfo | undefined,
  contextWindowTokens: number | undefined,
  maxSlots: number | undefined
): PsionicServerProps | undefined {
  const merged = primary ?? fallbackHealth
  if (!merged) return undefined
  const dflashReady =
    (primary?.dflash_ready ?? fallbackHealth?.dflash_ready) === true
  const draftK = primary?.draft_k ?? fallbackHealth?.draft_k
  const inFlightRequests =
    primary?.in_flight_requests ?? fallbackHealth?.in_flight_requests
  const draining = primary?.draining ?? fallbackHealth?.draining
  const gpuResidentBytes =
    primary?.gpu_resident_bytes ?? fallbackHealth?.gpu_resident_bytes
  const hostAnonBytes =
    primary?.host_anon_bytes ?? fallbackHealth?.host_anon_bytes
  const peakFootprintBytes =
    primary?.peak_footprint_bytes ?? fallbackHealth?.peak_footprint_bytes
  const kernelCacheHit =
    primary?.kernel_cache_hit ?? fallbackHealth?.kernel_cache_hit
  const compileMs = primary?.compile_ms ?? fallbackHealth?.compile_ms
  const rawTimeoutFallbacks =
    primary?.kernel_cache_timeout_fallbacks ?? fallbackHealth?.kernel_cache_timeout_fallbacks
  const kernelCacheTimeoutFallbacks =
    typeof rawTimeoutFallbacks === "number" &&
    Number.isFinite(rawTimeoutFallbacks) &&
    rawTimeoutFallbacks >= 0
      ? Math.trunc(rawTimeoutFallbacks)
      : undefined
  const sandbox =
    extractPsionicSidecarConfinement(primary) ??
    extractPsionicSidecarConfinement(fallbackHealth)
  const psionicWireVersions =
    primary?.psionic_wire_versions ?? fallbackHealth?.psionic_wire_versions
  return {
    modelId:
      (primary?.model_id ??
        primary?.model ??
        fallbackHealth?.model_id ??
        fallbackHealth?.model) ??
      undefined,
    activeLoraId:
      (primary?.active_lora_id ?? fallbackHealth?.active_lora_id) ?? undefined,
    activeLoraPath:
      (primary?.active_lora_path ?? fallbackHealth?.active_lora_path) ?? undefined,
    dflashReady,
    draftK,
    ...(contextWindowTokens !== undefined ? { contextWindowTokens } : {}),
    ...(maxSlots !== undefined ? { maxSlots } : {}),
    ...(inFlightRequests !== undefined ? { inFlightRequests } : {}),
    ...(draining !== undefined ? { draining } : {}),
    ...(gpuResidentBytes !== undefined ? { gpuResidentBytes } : {}),
    ...(hostAnonBytes !== undefined ? { hostAnonBytes } : {}),
    ...(peakFootprintBytes !== undefined ? { peakFootprintBytes } : {}),
    ...(kernelCacheHit !== undefined ? { kernelCacheHit } : {}),
    ...(compileMs !== undefined ? { compileMs } : {}),
    ...(kernelCacheTimeoutFallbacks !== undefined ? { kernelCacheTimeoutFallbacks } : {}),
    ...(sandbox !== undefined ? { sandbox } : {}),
    ...(psionicWireVersions !== undefined ? { psionicWireVersions } : {})
  }
}

export interface ProbePsionicServerInfoOptions {
  readonly fetchImpl?: typeof fetch | undefined
  readonly timeoutMs?: number | undefined
  readonly apiKey?: string | undefined
  readonly extraHeaders?: Readonly<Record<string, string>> | undefined
  readonly enforceLocalOnly?: boolean | undefined
}

function guardPsionicProbeUrl(
  rawUrl: string,
  context: string,
  enforceLocalOnly: boolean
): "allowed" | "unsupported" {
  assertLocalPsionicEndpointUrl(rawUrl, {
    context,
    enforceLocalOnly
  })
  if (isForbiddenCloudEndpointUrl(rawUrl)) {
    if (enforceLocalOnly) {
      throw new CloudEndpointBlockedError(rawUrl, "forbidden-cloud-host")
    }
    return "unsupported"
  }
  return "allowed"
}

export function makeUnsupportedPsionicHealthGenerateResult(
  guidance = "Psionic /health_generate probe is only supported on Psionic sidecar and self-hosted endpoints."
): PsionicHealthGenerateResult {
  return {
    ok: false,
    state: "unsupported",
    timedOut: false,
    supported: false,
    elapsedMs: 0,
    guidance,
    checkedAtMs: Date.now()
  }
}

/**
 * Typed Psionic server discovery (`#14825` / `psionic#1272`).
 * Queries `GET /server_info` first, falling back to `GET /props` -> `GET /health`
 * for pre-`#1272` sidecars, enforcing `assertLocalPsionicEndpointUrl` on every probe.
 */
export async function probePsionicServerInfo(
  baseUrlOrPort: string | number,
  options: ProbePsionicServerInfoOptions = {}
): Promise<PsionicProbedServerInfo | undefined> {
  const enforceLocalOnly = options.enforceLocalOnly ?? !isCloudFeatureEnabled()
  if (typeof baseUrlOrPort === "string") {
    const rawTrimmed = baseUrlOrPort.trim()
    if (rawTrimmed.length === 0) return undefined
    if (
      guardPsionicProbeUrl(rawTrimmed, "Psionic server_info probe", enforceLocalOnly) ===
      "unsupported"
    ) {
      return undefined
    }
  }
  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? 700
  const root = resolvePsionicServerRootUrl(baseUrlOrPort)
  if (root.length === 0) return undefined
  if (guardPsionicProbeUrl(root, "Psionic server_info probe", enforceLocalOnly) === "unsupported") {
    return undefined
  }

  const headers = new Headers({ accept: "application/json" })
  if (options.extraHeaders) {
    for (const [k, v] of Object.entries(options.extraHeaders)) {
      headers.set(k, v)
    }
  }
  if (options.apiKey) {
    headers.set("authorization", `Bearer ${options.apiKey}`)
  }

  const fetchDecoded = async (url: string): Promise<PsionicServerInfo | undefined> => {
    if (
      guardPsionicProbeUrl(url, "Psionic server_info probe", enforceLocalOnly) === "unsupported"
    ) {
      return undefined
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const res = await fetchImpl(url, { method: "GET", headers, signal: controller.signal })
      if (!res.ok) return undefined
      const text = await res.text()
      return decodePsionicServerInfoText(text)
    } catch (err) {
      if (err instanceof CloudEndpointBlockedError) throw err
      return undefined
    } finally {
      clearTimeout(timer)
    }
  }

  const serverInfoData = await fetchDecoded(`${root}/server_info`)
  if (serverInfoData) {
    const contextWindowTokens = extractContextWindowTokensFromProps(serverInfoData)
    const maxSlots = extractMaxSlotsFromProps(serverInfoData)
    const props = buildServerPropsFromInfo(
      serverInfoData,
      undefined,
      contextWindowTokens,
      maxSlots
    )
    if (props) {
      const result: PsionicProbedServerInfo = {
        source: "server_info",
        info: serverInfoData,
        props,
        probedAtMs: Date.now()
      }
      setCachedPsionicServerInfo(root, result)
      return result
    }
  }

  const propsData = await fetchDecoded(`${root}/props`)
  let contextWindowTokens = propsData ? extractContextWindowTokensFromProps(propsData) : undefined
  let maxSlots = propsData ? extractMaxSlotsFromProps(propsData) : undefined
  let healthData: PsionicServerInfo | undefined
  if (!propsData || contextWindowTokens === undefined || maxSlots === undefined) {
    healthData = await fetchDecoded(`${root}/health`)
    if (contextWindowTokens === undefined && healthData) {
      contextWindowTokens = extractContextWindowTokensFromProps(healthData)
    }
    if (maxSlots === undefined && healthData) {
      maxSlots = extractMaxSlotsFromProps(healthData)
    }
  }
  const mergedInfo = propsData
    ? {
        ...(healthData ?? {}),
        ...propsData,
        ...(contextWindowTokens !== undefined && propsData.max_ctx === undefined
          ? { max_ctx: contextWindowTokens }
          : {}),
        ...(maxSlots !== undefined && propsData.max_slots === undefined
          ? { max_slots: maxSlots }
          : {})
      }
    : healthData
  const props = buildServerPropsFromInfo(propsData, healthData, contextWindowTokens, maxSlots)
  if (!mergedInfo || !props) return undefined

  const result: PsionicProbedServerInfo = {
    source: propsData ? "props" : "health",
    info: mergedInfo,
    props,
    probedAtMs: Date.now()
  }
  setCachedPsionicServerInfo(root, result)
  return result
}

export async function probePsionicServerProps(
  port: number,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 700
): Promise<PsionicServerProps | undefined> {
  const probed = await probePsionicServerInfo(port, {
    fetchImpl,
    timeoutMs,
    enforceLocalOnly: true
  })
  return probed?.props
}

async function isServerHealthy(port: number, fetchImpl: typeof fetch): Promise<boolean> {
  const healthUrl = `http://127.0.0.1:${port}/health`
  const modelsUrl = `http://127.0.0.1:${port}/v1/models`
  assertLocalPsionicEndpointUrl(healthUrl, {
    context: "localPsionic health probe",
    enforceLocalOnly: true
  })
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 800)
  try {
    const res = await fetchImpl(healthUrl, { signal: controller.signal })
    if (res.ok) return true
    assertLocalPsionicEndpointUrl(modelsUrl, {
      context: "localPsionic models probe",
      enforceLocalOnly: true
    })
    const models = await fetchImpl(modelsUrl, {
      signal: controller.signal
    })
    return models.ok
  } catch (err) {
    if (err instanceof CloudEndpointBlockedError) throw err
    return false
  } finally {
    clearTimeout(timer)
  }
}

function clampHealthGenerateTimeoutMs(timeoutMs: number | undefined): number {
  if (timeoutMs === undefined || !Number.isFinite(timeoutMs)) return 5_000
  return Math.max(100, Math.min(30_000, Math.floor(timeoutMs)))
}

function buildHealthGenerateGuidance(
  state: PsionicHealthGenerateState,
  root: string,
  timeoutMs: number,
  detail?: string
): string {
  if (state === "unsupported") {
    return (
      detail ??
      "Psionic /health_generate probe is only supported on Psionic sidecar and self-hosted endpoints."
    )
  }
  const isLoopback = isStrictLoopbackUrl(root)
  if (state === "healthy") {
    return detail
      ? `GPU inference queue healthy (${detail}).`
      : "GPU inference queue verified healthy (1-token forward step succeeded)."
  }
  if (state === "busy") {
    return "GPU queue is actively advancing an in-flight turn (heartbeat unstuck); wait for completion or press Esc to cancel."
  }
  if (state === "wedged") {
    return isLoopback
      ? `GPU queue wedged (no forward-step heartbeat within ${timeoutMs}ms on ${root}). Recovery: switch/restart via '/model local/pq4a' (or stop the stalled psionic-qwen4-serve process and inspect /tmp/psionic-metal-heavy.lock).`
      : `Remote Psionic GPU queue timed out on /health_generate (${timeoutMs}ms at ${root}). Recovery: retry shortly or switch models via '/model'.`
  }
  return isLoopback
    ? `Local Psionic sidecar unhealthy${detail ? ` (${detail})` : ""} on ${root}. Recovery: run '/model local/pq4a' or 'psionic-code doctor' to relaunch.`
    : `Psionic endpoint unhealthy${detail ? ` (${detail})` : ""} at ${root}. Recovery: verify endpoint status or switch models via '/model'.`
}

function classifyHealthGenerateOutcome(input: {
  readonly root: string
  readonly httpStatus: number | undefined
  readonly bodyText: string
  readonly elapsedMs: number
  readonly timeoutMs: number
  readonly timedOut: boolean
  readonly networkError?: string | undefined
}): PsionicHealthGenerateResult {
  const checkedAtMs = Date.now()
  const safeElapsed = Math.max(0, Math.round(input.elapsedMs * 10) / 10)
  const decodedOpt =
    input.bodyText.trim().length > 0
      ? Schema.decodeUnknownOption(PsionicHealthGenerateJson)(input.bodyText)
      : Option.none()
  const wire = Option.isSome(decodedOpt) ? decodedOpt.value : undefined
  const reportedElapsed =
    wire?.elapsed_ms !== undefined && Number.isFinite(wire.elapsed_ms) && wire.elapsed_ms >= 0
      ? Math.round(wire.elapsed_ms * 10) / 10
      : safeElapsed
  const activeBackend = wire?.active_backend ?? undefined
  const generatedTokens = wire?.generated_tokens
  const queueState = wire?.queue_state ?? undefined
  const wireError = wire?.error ?? undefined

  if (input.timedOut || input.httpStatus === 504 || wire?.status === "wedged") {
    const errCode = wireError ?? (input.timedOut ? "health_generate_timeout" : "gpu_queue_timeout")
    return {
      ok: false,
      state: "wedged",
      httpStatus: input.httpStatus ?? 504,
      timedOut: true,
      supported: true,
      ...(activeBackend !== undefined ? { activeBackend } : {}),
      elapsedMs: reportedElapsed,
      ...(generatedTokens !== undefined ? { generatedTokens } : {}),
      ...(queueState !== undefined ? { queueState } : {}),
      error: errCode,
      guidance: buildHealthGenerateGuidance("wedged", input.root, input.timeoutMs, errCode),
      checkedAtMs
    }
  }

  if (input.httpStatus === 200) {
    const isBusyHeartbeat =
      wire?.status === "busy" ||
      (queueState === "active" && (generatedTokens ?? 0) === 0)
    const state: PsionicHealthGenerateState = isBusyHeartbeat ? "busy" : "healthy"
    return {
      ok: true,
      state,
      httpStatus: 200,
      timedOut: false,
      supported: true,
      ...(activeBackend !== undefined ? { activeBackend } : {}),
      elapsedMs: reportedElapsed,
      ...(generatedTokens !== undefined ? { generatedTokens } : {}),
      ...(queueState !== undefined ? { queueState } : {}),
      guidance: buildHealthGenerateGuidance(state, input.root, input.timeoutMs),
      checkedAtMs
    }
  }

  if (
    input.httpStatus === 429 ||
    (input.httpStatus === 503 &&
      /busy|slot|queue_full|in_progress/i.test(`${wireError ?? ""} ${input.bodyText}`))
  ) {
    return {
      ok: false,
      state: "busy",
      httpStatus: input.httpStatus,
      timedOut: false,
      supported: true,
      ...(activeBackend !== undefined ? { activeBackend } : {}),
      elapsedMs: reportedElapsed,
      ...(queueState !== undefined ? { queueState } : {}),
      ...(wireError !== undefined ? { error: wireError } : {}),
      guidance: buildHealthGenerateGuidance("busy", input.root, input.timeoutMs),
      checkedAtMs
    }
  }

  const errSummary =
    wireError ??
    input.networkError ??
    (input.httpStatus !== undefined ? `HTTP ${input.httpStatus}` : "unreachable")
  return {
    ok: false,
    state: "unhealthy",
    ...(input.httpStatus !== undefined ? { httpStatus: input.httpStatus } : {}),
    timedOut: false,
    supported: input.httpStatus !== 404,
    ...(activeBackend !== undefined ? { activeBackend } : {}),
    elapsedMs: reportedElapsed,
    ...(wireError !== undefined ? { error: wireError } : { error: errSummary }),
    guidance: buildHealthGenerateGuidance("unhealthy", input.root, input.timeoutMs, errSummary),
    checkedAtMs
  }
}

export interface ProbePsionicHealthGenerateOptions {
  readonly timeoutMs?: number | undefined
  readonly requireStep?: boolean | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly apiKey?: string | undefined
  readonly extraHeaders?: Readonly<Record<string, string>> | undefined
  readonly enforceLocalOnly?: boolean | undefined
}

/**
 * Bounded `/health_generate` forward-step watchdog (`#14825` / `psionic#1272`).
 * Distinguishes `"healthy"` (200 1-token step), `"busy"` (200 active step heartbeat / 429),
 * `"wedged"` (504 / client timeout past `timeoutMs`), and `"unhealthy"` (503 / unreachable).
 */
export async function probePsionicHealthGenerate(
  baseUrlOrPort: string | number,
  options: ProbePsionicHealthGenerateOptions = {}
): Promise<PsionicHealthGenerateResult> {
  const enforceLocalOnly = options.enforceLocalOnly ?? !isCloudFeatureEnabled()
  if (typeof baseUrlOrPort === "string") {
    const rawTrimmed = baseUrlOrPort.trim()
    if (rawTrimmed.length === 0) {
      return makeUnsupportedPsionicHealthGenerateResult()
    }
    if (
      guardPsionicProbeUrl(rawTrimmed, "Psionic health_generate probe", enforceLocalOnly) ===
      "unsupported"
    ) {
      return makeUnsupportedPsionicHealthGenerateResult()
    }
  }
  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = clampHealthGenerateTimeoutMs(options.timeoutMs)
  const root = resolvePsionicServerRootUrl(baseUrlOrPort)
  if (
    root.length === 0 ||
    guardPsionicProbeUrl(root, "Psionic health_generate probe", enforceLocalOnly) === "unsupported"
  ) {
    return makeUnsupportedPsionicHealthGenerateResult()
  }
  const url = `${root}/health_generate?timeout_ms=${timeoutMs}${options.requireStep ? "&require_step=1" : ""}`
  if (
    guardPsionicProbeUrl(url, "Psionic health_generate probe", enforceLocalOnly) === "unsupported"
  ) {
    return makeUnsupportedPsionicHealthGenerateResult()
  }

  const headers = new Headers({ accept: "application/json" })
  if (options.extraHeaders) {
    for (const [k, v] of Object.entries(options.extraHeaders)) {
      headers.set(k, v)
    }
  }
  if (options.apiKey) {
    headers.set("authorization", `Bearer ${options.apiKey}`)
  }

  const startedAt = performance.now()
  const controller = new AbortController()
  const clientBudgetMs = timeoutMs + 120
  const timer = setTimeout(() => controller.abort(), clientBudgetMs)
  try {
    const res = await fetchImpl(url, { method: "GET", headers, signal: controller.signal })
    const bodyText = await res.text().catch(() => "")
    const elapsedMs = performance.now() - startedAt
    if (res.status === 404) {
      const healthUrl = `${root}/health`
      if (
        guardPsionicProbeUrl(healthUrl, "Psionic health fallback probe", enforceLocalOnly) ===
        "unsupported"
      ) {
        return makeUnsupportedPsionicHealthGenerateResult()
      }
      const healthRes = await fetchImpl(healthUrl, {
        method: "GET",
        headers,
        signal: controller.signal
      }).catch(() => undefined)
      const fallbackResult: PsionicHealthGenerateResult =
        healthRes && healthRes.ok
          ? {
              ok: true,
              state: "healthy",
              httpStatus: 200,
              timedOut: false,
              supported: false,
              elapsedMs: Math.max(0, Math.round((performance.now() - startedAt) * 10) / 10),
              guidance:
                "HTTP /health OK (sidecar predates /health_generate 1-token GPU queue probe).",
              checkedAtMs: Date.now()
            }
          : classifyHealthGenerateOutcome({
              root,
              httpStatus: healthRes?.status ?? 404,
              bodyText,
              elapsedMs,
              timeoutMs,
              timedOut: false
            })
      setBoundedMapEntry(
        healthGenerateCache,
        normalizePsionicProbeCacheKey(root),
        fallbackResult,
        MAX_PROBE_CACHE_ENTRIES
      )
      return fallbackResult
    }

    const result = classifyHealthGenerateOutcome({
      root,
      httpStatus: res.status,
      bodyText,
      elapsedMs,
      timeoutMs,
      timedOut: false
    })
    setBoundedMapEntry(
      healthGenerateCache,
      normalizePsionicProbeCacheKey(root),
      result,
      MAX_PROBE_CACHE_ENTRIES
    )
    return result
  } catch (err) {
    if (err instanceof CloudEndpointBlockedError) throw err
    const elapsedMs = performance.now() - startedAt
    const isAbort =
      controller.signal.aborted ||
      (err instanceof Error &&
        (err.name === "AbortError" || /aborted|timed?\s*out/i.test(err.message)))
    const result = classifyHealthGenerateOutcome({
      root,
      httpStatus: isAbort ? 504 : undefined,
      bodyText: "",
      elapsedMs,
      timeoutMs,
      timedOut: isAbort,
      networkError: err instanceof Error ? err.message : String(err)
    })
    setBoundedMapEntry(
      healthGenerateCache,
      normalizePsionicProbeCacheKey(root),
      result,
      MAX_PROBE_CACHE_ENTRIES
    )
    return result
  } finally {
    clearTimeout(timer)
  }
}

function curlGetSync(
  url: string,
  timeoutMs: number,
  apiKey?: string,
  extraHeaders?: Readonly<Record<string, string>>
): {
  readonly ok: boolean
  readonly httpStatus?: number | undefined
  readonly bodyText: string
  readonly timedOut: boolean
  readonly error?: string | undefined
} {
  const maxSec = Math.max(1, Math.ceil((timeoutMs + 250) / 1000))
  const args: Array<string> = [
    "-sS",
    "--connect-timeout",
    "1",
    "--max-time",
    String(maxSec),
    "-H",
    "Accept: application/json"
  ]
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      args.push("-H", `${k}: ${v}`)
    }
  }
  if (apiKey) {
    args.push("-H", `Authorization: Bearer ${apiKey}`)
  }
  args.push("-w", "\n__OA_HTTP_STATUS__:%{http_code}", url)
  try {
    const raw = execFileSync("curl", args, {
      encoding: "utf8",
      timeout: timeoutMs + 1_000,
      stdio: ["ignore", "pipe", "pipe"]
    })
    const markerIdx = raw.lastIndexOf("\n__OA_HTTP_STATUS__:")
    if (markerIdx === -1) {
      return { ok: true, httpStatus: 200, bodyText: raw, timedOut: false }
    }
    const bodyText = raw.slice(0, markerIdx)
    const statusStr = raw.slice(markerIdx + "\n__OA_HTTP_STATUS__:".length).trim()
    const code = Number.parseInt(statusStr, 10)
    return {
      ok: code >= 200 && code < 300,
      httpStatus: Number.isFinite(code) && code > 0 ? code : undefined,
      bodyText,
      timedOut: false
    }
  } catch (err) {
    const e = err as {
      readonly status?: number | null
      readonly signal?: string | null
      readonly stderr?: string | Buffer
      readonly message?: string
    }
    const timedOut = e.status === 28 || e.signal === "SIGTERM" || e.signal === "SIGKILL"
    const stderr =
      typeof e.stderr === "string"
        ? e.stderr.trim()
        : e.stderr
          ? e.stderr.toString("utf8").trim()
          : ""
    return {
      ok: false,
      bodyText: "",
      timedOut,
      error: stderr || e.message || "probe failed"
    }
  }
}

export function probePsionicServerInfoSync(
  baseUrlOrPort: string | number,
  options: Omit<ProbePsionicServerInfoOptions, "fetchImpl"> = {}
): PsionicProbedServerInfo | undefined {
  const enforceLocalOnly = options.enforceLocalOnly ?? !isCloudFeatureEnabled()
  if (typeof baseUrlOrPort === "string") {
    const rawTrimmed = baseUrlOrPort.trim()
    if (rawTrimmed.length === 0) return undefined
    if (
      guardPsionicProbeUrl(rawTrimmed, "Psionic server_info sync probe", enforceLocalOnly) ===
      "unsupported"
    ) {
      return undefined
    }
  }
  const timeoutMs = options.timeoutMs ?? 800
  const root = resolvePsionicServerRootUrl(baseUrlOrPort)
  if (!/^https?:\/\//i.test(root)) return undefined
  if (
    guardPsionicProbeUrl(root, "Psionic server_info sync probe", enforceLocalOnly) === "unsupported"
  ) {
    return undefined
  }
  for (const [source, suffix] of [
    ["server_info", "/server_info"],
    ["props", "/props"],
    ["health", "/health"]
  ] as const) {
    const url = `${root}${suffix}`
    if (
      guardPsionicProbeUrl(url, "Psionic server_info sync probe", enforceLocalOnly) ===
      "unsupported"
    ) {
      return undefined
    }
    const res = curlGetSync(url, timeoutMs, options.apiKey, options.extraHeaders)
    if (!res.ok || res.httpStatus !== 200) continue
    const decoded = decodePsionicServerInfoText(res.bodyText)
    if (!decoded) continue
    const ctx = extractContextWindowTokensFromProps(decoded)
    const slots = extractMaxSlotsFromProps(decoded)
    const props = buildServerPropsFromInfo(decoded, undefined, ctx, slots)
    if (!props) continue
    const probed: PsionicProbedServerInfo = {
      source,
      info: decoded,
      props,
      probedAtMs: Date.now()
    }
    setCachedPsionicServerInfo(root, probed)
    return probed
  }
  return undefined
}

export function probePsionicHealthGenerateSync(
  baseUrlOrPort: string | number,
  options: Omit<ProbePsionicHealthGenerateOptions, "fetchImpl"> = {}
): PsionicHealthGenerateResult | undefined {
  const enforceLocalOnly = options.enforceLocalOnly ?? !isCloudFeatureEnabled()
  if (typeof baseUrlOrPort === "string") {
    const rawTrimmed = baseUrlOrPort.trim()
    if (rawTrimmed.length === 0) {
      return makeUnsupportedPsionicHealthGenerateResult()
    }
    if (
      guardPsionicProbeUrl(rawTrimmed, "Psionic health_generate sync probe", enforceLocalOnly) ===
      "unsupported"
    ) {
      return makeUnsupportedPsionicHealthGenerateResult()
    }
  }
  const timeoutMs = clampHealthGenerateTimeoutMs(options.timeoutMs)
  const root = resolvePsionicServerRootUrl(baseUrlOrPort)
  if (!/^https?:\/\//i.test(root)) return undefined
  if (
    guardPsionicProbeUrl(root, "Psionic health_generate sync probe", enforceLocalOnly) ===
    "unsupported"
  ) {
    return makeUnsupportedPsionicHealthGenerateResult()
  }
  const url = `${root}/health_generate?timeout_ms=${timeoutMs}${options.requireStep ? "&require_step=1" : ""}`
  if (
    guardPsionicProbeUrl(url, "Psionic health_generate sync probe", enforceLocalOnly) ===
    "unsupported"
  ) {
    return makeUnsupportedPsionicHealthGenerateResult()
  }
  const startedAt = performance.now()
  const res = curlGetSync(url, timeoutMs, options.apiKey, options.extraHeaders)
  const elapsedMs = performance.now() - startedAt
  if (res.httpStatus === 404) {
    const healthUrl = `${root}/health`
    if (
      guardPsionicProbeUrl(healthUrl, "Psionic health sync fallback", enforceLocalOnly) ===
      "unsupported"
    ) {
      return makeUnsupportedPsionicHealthGenerateResult()
    }
    const health = curlGetSync(healthUrl, Math.min(1_000, timeoutMs), options.apiKey, options.extraHeaders)
    if (health.ok && health.httpStatus === 200) {
      const okFallback: PsionicHealthGenerateResult = {
        ok: true,
        state: "healthy",
        httpStatus: 200,
        timedOut: false,
        supported: false,
        elapsedMs: Math.max(0, Math.round((performance.now() - startedAt) * 10) / 10),
        guidance: "HTTP /health OK (sidecar predates /health_generate 1-token GPU queue probe).",
        checkedAtMs: Date.now()
      }
      setBoundedMapEntry(
        healthGenerateCache,
        normalizePsionicProbeCacheKey(root),
        okFallback,
        MAX_PROBE_CACHE_ENTRIES
      )
      return okFallback
    }
  }
  const result = classifyHealthGenerateOutcome({
    root,
    httpStatus: res.httpStatus ?? (res.timedOut ? 504 : undefined),
    bodyText: res.bodyText,
    elapsedMs,
    timeoutMs,
    timedOut: res.timedOut,
    networkError: res.error
  })
  setBoundedMapEntry(
    healthGenerateCache,
    normalizePsionicProbeCacheKey(root),
    result,
    MAX_PROBE_CACHE_ENTRIES
  )
  return result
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

export interface StopExistingPsionicOnPortOptions {
  readonly extraPids?: ReadonlyArray<number> | undefined
  readonly abortTimeoutMs?: number | undefined
  readonly drainTimeoutMs?: number | undefined
  readonly drainPollMs?: number | undefined
  readonly sigtermTimeoutMs?: number | undefined
  readonly sigkillWaitMs?: number | undefined
  readonly skipProcessScan?: boolean | undefined
}

/**
 * Gracefully drains and stops any existing local Psionic sidecar on `port` (`#14881`, `SYB-06`):
 *   1. `POST /v1/abort` (`{"abort_all": true}`, default `1.5s` timeout); if `404` / unreachable, skip drain.
 *   2. Poll `GET /health` until `in_flight_requests === 0` (or socket closes), bounded by `drainTimeoutMs` (`10s` default).
 *   3. Send `SIGTERM` (+ `accept()` wakeup) and wait up to `sigtermTimeoutMs` (`5s` default) for clean exit.
 *   4. Escalate to `SIGKILL` strictly as final fallback if wedged past `sigtermTimeoutMs`.
 */
export async function stopExistingPsionicOnPort(
  port: number,
  homeDir: string,
  fetchImpl: typeof fetch = fetch,
  options: StopExistingPsionicOnPortOptions = {}
): Promise<GracefulStopSidecarResult> {
  assertLocalPsionicEndpointUrl(`http://127.0.0.1:${port}`, {
    context: "localPsionic abort/drain",
    enforceLocalOnly: true
  })

  const pids = new Set<number>()
  if (options.extraPids) {
    for (const pid of options.extraPids) {
      if (Number.isInteger(pid) && pid > 1) pids.add(pid)
    }
  }
  const pidFile = path.join(homeDir, ".openagents", "psionic-code", "pids", `port-${port}.pid`)
  try {
    const raw = fs.readFileSync(pidFile, "utf8").trim()
    const parsed = Number.parseInt(raw, 10)
    if (Number.isInteger(parsed) && parsed > 1) pids.add(parsed)
  } catch {
    // ignore missing pid file
  }

  const skipProcessScan = options.skipProcessScan ?? fetchImpl !== fetch
  if (!skipProcessScan) {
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
          cmdline.includes("psionic-glimmer-serve") ||
          cmdline.includes("psionic-inkling-serve") ||
          cmdline.includes("deepseek-serve")
        ) {
          pids.add(pid)
        }
      } catch {
        // ignore vanished pid
      }
    }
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

  const sigtermTimeoutMs = options.sigtermTimeoutMs ?? DEFAULT_SIDECAR_SIGTERM_TIMEOUT_MS
  const result = await gracefulStopSidecar({
    name: `localPsionic(:${port})`,
    port,
    pids: [...pids],
    fetchFn: fetchImpl,
    abortTimeoutMs: options.abortTimeoutMs ?? DEFAULT_SIDECAR_ABORT_TIMEOUT_MS,
    drainTimeoutMs: options.drainTimeoutMs ?? DEFAULT_SIDECAR_DRAIN_TIMEOUT_MS,
    drainPollMs: options.drainPollMs ?? DEFAULT_SIDECAR_DRAIN_POLL_MS,
    sigtermTimeoutMs,
    sigkillWaitMs: options.sigkillWaitMs ?? 5_000,
    wakeAcceptOnSigterm: true,
    isPidAlive
  })

  if (pids.size > 0) {
    const portReleaseDeadline = Date.now() + Math.min(1_000, sigtermTimeoutMs)
    while (Date.now() < portReleaseDeadline && (await isServerHealthy(port, fetchImpl))) {
      await delayMs(50)
    }
    if (process.platform === "linux") {
      await delayMs(result.sigkillSent ? 400 : 250)
    }
  }
  removePidFile()
  return result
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

function binaryFingerprintKey(binaryPath: string): string {
  try {
    const st = fs.statSync(binaryPath)
    return `${binaryPath}:${st.mtimeMs}:${st.size}`
  } catch {
    return binaryPath
  }
}

function supportsFlagViaServerInfo(
  flag: string,
  serverInfo: PsionicServerInfo | undefined
): boolean | undefined {
  if (!serverInfo) return undefined
  // Any #1272+ sidecar serving typed `/server_info` (carrying `capabilities`, `capacities`,
  // or `model_defaults`) supports all current Psionic CLI launch flags natively.
  const isModernServerInfo =
    serverInfo.capabilities !== undefined ||
    serverInfo.capacities !== undefined ||
    serverInfo.model_defaults !== undefined
  if (!isModernServerInfo) return undefined
  if (
    flag === "--dflash2" ||
    flag === "--mtp" ||
    flag === "--max-slots" ||
    flag === "--mmproj" ||
    flag === "--lora" ||
    flag === "--auto-prefix-cache" ||
    flag === "--model-id"
  ) {
    return true
  }
  return undefined
}

export interface BuildLocalPsionicLaunchPlanOptions {
  readonly bindToParentProcess?: boolean | undefined
  readonly parentPid?: number | undefined
}

/**
 * Build ordered, deduplicated CLI argument plans for `psionic-qwen4-serve` so
 * newer binaries get DFlash2 + single-slot max speed (inferred from typed `/server_info`
 * when available, falling back to legacy `--help` text only for pre-`#1272` sidecars).
 */
export function buildLocalPsionicLaunchPlans(
  spec: InstalledLocalPsionicModel,
  resolvedLoraPath: string | undefined,
  helpText?: string | undefined,
  serverInfo?: PsionicServerInfo | undefined,
  options?: BuildLocalPsionicLaunchPlanOptions | undefined
): ReadonlyArray<LocalPsionicLaunchPlan> {
  const supports = (flag: string): boolean => {
    const fromInfo = supportsFlagViaServerInfo(flag, serverInfo)
    if (fromInfo !== undefined) return fromInfo
    return helpText === undefined || helpText.includes(flag)
  }
  const effectiveParentPid = options?.parentPid ?? process.pid
  const shouldPassParentPid =
    options?.bindToParentProcess === true &&
    Number.isInteger(effectiveParentPid) &&
    effectiveParentPid > 0 &&
    supports("--parent-pid")
  const parentPidArgs = shouldPassParentPid ? ["--parent-pid", String(effectiveParentPid)] : []
  const bareIncludesParentPid =
    shouldPassParentPid && typeof helpText === "string" && helpText.includes("--parent-pid")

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
    if (parentPidArgs.length > 0) args.push(...parentPidArgs)
    if (parentPidArgs.length > 0 && !bareIncludesParentPid) {
      const fallback = [...baseArgs]
      if (supports("--model-id")) fallback.push("--model-id", spec.id)
      return [
        { label: "optimal", args },
        { label: "bare", args: fallback }
      ]
    }
    return [{ label: "optimal", args }]
  }

  if (spec.kind === "glimmer") {
    const args = [...baseArgs]
    if (spec.dflashDir && (supports("--dflash2") || supports("--dflash"))) {
      args.push(supports("--dflash2") ? "--dflash2" : "--dflash", spec.dflashDir)
    }
    if (spec.mmprojPath && supports("--mmproj")) args.push("--mmproj", spec.mmprojPath)
    if (resolvedLoraPath && supports("--lora")) args.push("--lora", resolvedLoraPath)
    if (supports("--max-slots")) args.push("--max-slots", "1")
    if (supports("--auto-prefix-cache")) args.push("--auto-prefix-cache")
    if (supports("--model-id")) args.push("--model-id", spec.id)
    if (parentPidArgs.length > 0) args.push(...parentPidArgs)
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
  if (parentPidArgs.length > 0) optimal.push(...parentPidArgs)
  candidates.push({ label: "optimal", args: optimal })

  // Compatibility plan: drop `--dflash2` and `--max-slots` (older psionic-qwen4-serve
  // binaries reject one or both with exit code 2), keeping MTP, vision, LoRA, and prefix cache.
  const compat = [...baseArgs]
  if (spec.mtpPath && supports("--mtp")) compat.push("--mtp", spec.mtpPath)
  if (spec.mmprojPath && supports("--mmproj")) compat.push("--mmproj", spec.mmprojPath)
  if (resolvedLoraPath && supports("--lora")) compat.push("--lora", resolvedLoraPath)
  if (supports("--auto-prefix-cache")) compat.push("--auto-prefix-cache")
  if (parentPidArgs.length > 0) compat.push(...parentPidArgs)
  candidates.push({ label: "compat", args: compat })

  // Minimal core plan: model + kernels + LoRA only.
  const minimal = [...baseArgs]
  if (resolvedLoraPath && supports("--lora")) minimal.push("--lora", resolvedLoraPath)
  if (parentPidArgs.length > 0) minimal.push(...parentPidArgs)
  candidates.push({ label: "minimal", args: minimal })

  // Bare fallback: model + kernels only (plus --parent-pid when explicitly verified via --help).
  candidates.push({
    label: "bare",
    args: bareIncludesParentPid ? [...baseArgs, ...parentPidArgs] : [...baseArgs]
  })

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
      | ((port: number, homeDir: string, fetchImpl: typeof fetch) => Promise<unknown>)
      | undefined
    readonly processProbeDeps?:
      | Pick<LocalPsionicProcessProbeDeps, "existsSync" | "realpathSync" | "platform" | "tmpDir">
      | undefined
    readonly probeBinaryHelp?:
      | ((binaryPath: string) => Promise<string | undefined>)
      | undefined
    readonly bindToParentProcess?: boolean | undefined
    readonly parentPid?: number | undefined
  } = {}
): Promise<string> {
  const fetchImpl = options.fetchImpl ?? fetch
  const homeDir = options.homeDir ?? os.homedir()
  const baseUrl = `http://127.0.0.1:${spec.port}/v1`
  const stopExisting = options.stopExistingOnPort ?? stopExistingPsionicOnPort
  const readHelpText = options.probeBinaryHelp ?? probeBinaryHelpText
  const bindToParentProcess =
    options.bindToParentProcess ?? isLocalPsionicParentBindingActive()
  const parentPid = options.parentPid ?? process.pid
  const binKey = binaryFingerprintKey(spec.binaryPath)
  const shortModelLabel =
    spec.label.split(" (")[0]?.split(" · ")[0]?.trim() || spec.label
  let discoveredModernInfo: PsionicServerInfo | undefined = binaryServerInfoCache.get(binKey)

  const initialProbed = await probePsionicServerInfo(spec.port, {
    fetchImpl,
    enforceLocalOnly: true
  })
  const initiallyHealthy =
    initialProbed !== undefined || (await isServerHealthy(spec.port, fetchImpl))

  if (initiallyHealthy) {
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
        reasonText.includes("ephemeral temp path")
          ? `Restarting local Psionic server (${shortModelLabel} · ${reasonText})…`
          : `Updating ${shortModelLabel} engine…`
      )
      await stopExisting(spec.port, homeDir, fetchImpl)
    } else {
      const probed =
        initialProbed ??
        (await probePsionicServerInfo(spec.port, {
          fetchImpl,
          enforceLocalOnly: true
        }))
      if (probed?.source === "server_info") {
        discoveredModernInfo = probed.info
        setBoundedMapEntry(binaryServerInfoCache, binKey, probed.info, MAX_PROBE_CACHE_ENTRIES)
      }
      if (propsMatchRequestedLora(probed?.props, spec.loraPath)) {
        return baseUrl
      }
      options.onProgress?.(`Switching to ${shortModelLabel}…`)
      await stopExisting(spec.port, homeDir, fetchImpl)
    }
  }

  // Only one >=4 GiB local GPU/Metal model may hold VRAM or `/tmp/psionic-metal-heavy.lock` at once (#14688).
  // Stop any sibling local Psionic server on other ports before booting `spec`.
  for (const siblingPort of [8093, 8095, 8096]) {
    if (siblingPort !== spec.port && (await isServerHealthy(siblingPort, fetchImpl))) {
      const slotLabel = process.platform === "darwin" ? "Metal memory" : "GPU memory"
      options.onProgress?.(`Unloading previous model from ${slotLabel}…`)
      await stopExisting(siblingPort, homeDir, fetchImpl)
    }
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

  // Only fall back to legacy `--help` scraping when no live/cached `#1272` `/server_info`
  // is available yet, OR when `bindToParentProcess` requires verifying `--parent-pid`
  // capability on `#1272` binaries that may predate AC-04 (`#14852`).
  let helpText =
    discoveredModernInfo !== undefined && !bindToParentProcess
      ? undefined
      : await readHelpText(spec.binaryPath)

  // If the resolved `psionic-qwen4-serve` lives in `~/.openagents/bin/` (not the bundled npm
  // platform package) and predates `--dflash2`, force-upgrade `~/.openagents/bin/` from the
  // pinned SHA-256-verified `OpenAgentsInc/psionic` GitHub Release so users always get the
  // matched current binary + kernels instead of running a stale legacy server.
  const userBinDir = path.resolve(homeDir, ".openagents", "bin")
  const resolvedBinDir = path.resolve(path.dirname(spec.binaryPath))
  if (
    spec.kind === "pq4a" &&
    discoveredModernInfo === undefined &&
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
        helpText = await readHelpText(spec.binaryPath)
      }
    } catch {
      // Offline or release unavailable; fall through to compatible launch plans below.
    }
  }

  const plans = buildLocalPsionicLaunchPlans(
    spec,
    resolvedLoraPath,
    helpText,
    discoveredModernInfo,
    { bindToParentProcess, parentPid }
  )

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
        ? `Starting ${shortModelLabel}…`
        : gpuMemRetries > 0
          ? `Starting ${shortModelLabel} (GPU memory retry ${gpuMemRetries}/${maxGpuMemRetries})…`
          : `Starting ${shortModelLabel} (${plan.label} mode)…`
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
        detached: !bindToParentProcess,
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
    const spawnStartedAt = Date.now()
    let bootStage = 0
    const gpuAccelLabel = process.platform === "darwin" ? "Metal" : "GPU"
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
            `Reclaiming ${gpuAccelLabel} memory before retrying ${shortModelLabel} (${gpuMemRetries}/${maxGpuMemRetries})…`
          )
          await delayMs(900)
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
        const bootedInfo = await probePsionicServerInfo(spec.port, {
          fetchImpl,
          timeoutMs: 800,
          enforceLocalOnly: true
        })
        if (bootedInfo?.source === "server_info") {
          setBoundedMapEntry(
            binaryServerInfoCache,
            binaryFingerprintKey(spec.binaryPath),
            bootedInfo.info,
            MAX_PROBE_CACHE_ENTRIES
          )
        }
        child.unref()
        return baseUrl
      }
      const bootElapsedMs = Date.now() - spawnStartedAt
      if (bootElapsedMs >= 5_500 && bootStage < 2) {
        bootStage = 2
        options.onProgress?.(
          `Preparing ${shortModelLabel} ${gpuAccelLabel} kernels & KV cache…`
        )
      } else if (bootElapsedMs >= 1_500 && bootStage < 1) {
        bootStage = 1
        options.onProgress?.(
          `Loading ${shortModelLabel} weights into ${gpuAccelLabel} memory…`
        )
      }
      await delayMs(250)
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
  fetchImpl: typeof fetch = fetch,
  options: StopExistingPsionicOnPortOptions = {}
): Promise<GracefulStopSidecarResult> {
  const managedPids: Array<number> = []
  for (const [key, child] of managedChildren.entries()) {
    if (
      (port === 8093 && key === "local/pq4a") ||
      (port === 8095 && key === "local/mistral-5-nano") ||
      (port === 8096 && key === "local/muse-glimmer-1.5")
    ) {
      if (child.exitCode === null && child.pid !== undefined) {
        managedPids.push(child.pid)
      }
      managedChildren.delete(key)
    }
  }
  const extraPids = [...(options.extraPids ?? []), ...managedPids]
  const res = await stopExistingPsionicOnPort(port, homeDir, fetchImpl, {
    ...options,
    ...(extraPids.length > 0 ? { extraPids } : {})
  })
  const pidFile = path.join(homeDir, ".openagents", "psionic-code", "pids", `port-${port}.pid`)
  try {
    fs.unlinkSync(pidFile)
  } catch {
    // ignore missing pid file
  }
  return res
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

export function ensureLocalDecisionServer(
  _spec: InstalledLocalDecisionServer,
  _options: {
    readonly fetchImpl?: typeof fetch | undefined
    readonly timeoutMs?: number | undefined
    readonly layout?: string | undefined
    readonly cpuOnly?: boolean | undefined
    readonly homeDir?: string | undefined
  } = {}
): Promise<string> {
  return Promise.reject(new Error("Decision model is not enabled in Psionic Code v0.2 (PQ4A-only)."))
}

// ---------------------------------------------------------------------------
// First-Party Qwen4-35B (PQ4A) Wire Guards & Malformed Tool-JSON Replay Legalization (#14902)
// ---------------------------------------------------------------------------

export const QWEN4_NATIVE_EFFORT_TIERS = ["low", "high", "xhigh"] as const
export type Qwen4NativeActiveEffort = (typeof QWEN4_NATIVE_EFFORT_TIERS)[number]
export type Qwen4NormalizedEffort = Qwen4NativeActiveEffort | "off"

export const QWEN4_MIN_THINKING_BUDGET_TOKENS = 1_024 as const
export const QWEN4_DEFAULT_ANSWER_ROOM_TOKENS = 1_024 as const
export const QWEN4_NON_THINKING_MAX_TOKENS = 131_072 as const

const LocalWireJsonObjectFromString = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Unknown)
)
const decodeLocalWireJsonObject = Schema.decodeUnknownOption(LocalWireJsonObjectFromString)

const isPlainObjectRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/**
 * Clamps user/config reasoning effort onto Qwen4-35B / Qwen4-Max's native 3-tier active ladder
 * `['low', 'high', 'xhigh']` (mapping `'medium'` and `'auto'` -> `'high'`), or `'off'` when
 * thinking is explicitly disabled (`'off'`, `'none'`, `'minimal'`, `'disabled'`, `'false'`, `false`).
 */
export function clampQwen4NativeReasoningEffort(
  rawEffort: unknown,
  fallback: Qwen4NormalizedEffort = "high"
): Qwen4NormalizedEffort {
  if (rawEffort === false) return "off"
  if (typeof rawEffort !== "string") return fallback
  const normalized = rawEffort.trim().toLowerCase()
  if (normalized.length === 0 || normalized === "auto") return fallback
  if (
    normalized === "off" ||
    normalized === "none" ||
    normalized === "minimal" ||
    normalized === "disabled" ||
    normalized === "false"
  ) {
    return "off"
  }
  if (normalized === "low") return "low"
  if (normalized === "medium" || normalized === "high") return "high"
  if (normalized === "xhigh" || normalized === "max") return "xhigh"
  return fallback
}

export interface ClampQwen4ThinkingBudgetOptions {
  readonly answerRoomTokens?: number | undefined
}

/**
 * Clamps Qwen4 `thinking_budget` strictly within `[1024, max_tokens - answerRoom]` where
 * `answerRoom >= 1024`, preventing server HTTP 400 rejections when `thinking_budget > max_tokens`
 * or starves visible answer output (`#14902`, `qwen-code` `#17258`).
 * Returns `undefined` when `max_tokens` cannot accommodate both `answerRoom` and `>= 1024` thinking.
 */
export function clampQwen4ThinkingBudget(
  requestedBudget: number,
  maxTokens: number,
  options?: ClampQwen4ThinkingBudgetOptions | undefined
): number | undefined {
  if (!Number.isFinite(requestedBudget) || requestedBudget <= 0) return undefined
  if (!Number.isFinite(maxTokens) || maxTokens <= 0) return undefined
  const rawRoom = options?.answerRoomTokens ?? QWEN4_DEFAULT_ANSWER_ROOM_TOKENS
  const answerRoom =
    Number.isFinite(rawRoom) && rawRoom >= QWEN4_MIN_THINKING_BUDGET_TOKENS
      ? Math.floor(rawRoom)
      : QWEN4_DEFAULT_ANSWER_ROOM_TOKENS
  const maxAllowed = Math.floor(maxTokens) - answerRoom
  if (maxAllowed < QWEN4_MIN_THINKING_BUDGET_TOKENS) {
    return undefined
  }
  return Math.max(
    QWEN4_MIN_THINKING_BUDGET_TOKENS,
    Math.min(Math.floor(requestedBudget), maxAllowed)
  )
}

/**
 * Resolves `tool_choice` under Qwen thinking rules (`#14902`, `qwen-code/02` §2.2):
 * Qwen backends reject forced tool choice (`"required"` or `{ type: "function", ... }`) when
 * thinking is active (`effort !== "off"`). Omits forced `tool_choice` (or downgrades to `"auto"`
 * when `mode === "downgrade-auto"`) while preserving `"auto"` and `"none"` verbatim.
 */
export function sanitizeQwen4ToolChoiceForThinking(
  toolChoice: unknown,
  thinkingActive: boolean,
  options?: { readonly mode?: "omit" | "downgrade-auto" | undefined } | undefined
): unknown {
  if (!thinkingActive || toolChoice === undefined) return toolChoice
  const isForcedChoice =
    toolChoice === "required" ||
    (isPlainObjectRecord(toolChoice) &&
      (toolChoice["type"] === "function" ||
        toolChoice["type"] === "tool" ||
        isPlainObjectRecord(toolChoice["function"])))
  if (!isForcedChoice) return toolChoice
  return options?.mode === "downgrade-auto" ? "auto" : undefined
}

/**
 * Ensures `tool_calls[].function.arguments` on replayed OpenAI-compatible wire messages is
 * guaranteed to be a valid JSON object string (`"{...}"`).
 *
 * - Valid JSON object strings are returned byte-for-byte unchanged (preserving key order for KV cache).
 * - Plain JS object records are serialized via `JSON.stringify`.
 * - Empty, truncated, malformed, or non-object JSON values (`"null"`, `"[]"`, `"42"`, `'"str"'`)
 *   normalize to `"{}"` so strict Jinja `fromjson` chat templates never return HTTP 400 (`kimi-code/02`).
 */
export function legalizeLocalOpenAiToolArgumentsJson(rawArguments: unknown): string {
  if (typeof rawArguments === "string") {
    const trimmed = rawArguments.trim()
    if (trimmed.length === 0) return "{}"
    const decoded = decodeLocalWireJsonObject(trimmed)
    return Option.isSome(decoded) ? rawArguments : "{}"
  }
  if (isPlainObjectRecord(rawArguments)) {
    return JSON.stringify(rawArguments)
  }
  return "{}"
}

export interface SanitizeLocalOpenAiWireMessagesOptions {
  /**
   * When `true` (default), preserves valid string `reasoning_content` on historical assistant
   * messages and emits `reasoning_content: ""` on think-free assistant turns so `<think></think>`
   * Jinja chat templates remain prefix-stable (`kimi-code/02`, `#14902`).
   * When `false`, strips `reasoning_content` (and never emits `null` `reasoning_content`).
   */
  readonly preserveThinking?: boolean | undefined
}

/**
 * Sanitizes historical OpenAI-compatible `/v1/chat/completions` messages before wire dispatch:
 * 1. Normalizes any malformed/truncated/non-object `tool_calls[].function.arguments` to `"{}"`.
 * 2. Never emits `reasoning_content: null`; emits `reasoning_content: ""` on think-free assistant
 *    turns when `preserveThinking` is active, or omits `reasoning_content` when disabled.
 */
export function sanitizeLocalOpenAiWireMessages(
  messages: ReadonlyArray<Record<string, unknown>>,
  options?: SanitizeLocalOpenAiWireMessagesOptions | undefined
): ReadonlyArray<Record<string, unknown>> {
  const preserveThinking = options?.preserveThinking !== false
  let anyChanged = false

  const out = messages.map((msg): Record<string, unknown> => {
    if (!isPlainObjectRecord(msg) || msg["role"] !== "assistant") {
      return msg
    }

    let msgChanged = false
    const copy: Record<string, unknown> = { ...msg }

    // Support both wire `tool_calls` and camelCase `toolCalls` inputs cleanly.
    const rawWireCalls = Array.isArray(msg["tool_calls"]) ? msg["tool_calls"] : undefined
    const rawDomainCalls =
      rawWireCalls === undefined && Array.isArray(msg["toolCalls"])
        ? msg["toolCalls"]
        : undefined

    let hasWireToolCalls = false
    if (rawWireCalls !== undefined) {
      hasWireToolCalls = rawWireCalls.length > 0
      let callsChanged = false
      const sanitizedCalls = rawWireCalls.map((entry, idx) => {
        if (!isPlainObjectRecord(entry)) return entry
        const fnRec = isPlainObjectRecord(entry["function"]) ? entry["function"] : undefined
        const rawName =
          typeof fnRec?.["name"] === "string"
            ? fnRec["name"]
            : typeof entry["name"] === "string"
              ? entry["name"]
              : ""
        const rawArgs = fnRec ? fnRec["arguments"] : entry["arguments"]
        const legalArgs = legalizeLocalOpenAiToolArgumentsJson(rawArgs)
        const nextId =
          typeof entry["id"] === "string" && entry["id"].length > 0 ? entry["id"] : `call_${idx}`
        const needsUpdate =
          !fnRec ||
          fnRec["arguments"] !== legalArgs ||
          fnRec["name"] !== rawName ||
          entry["type"] !== "function" ||
          entry["id"] !== nextId
        if (!needsUpdate) return entry
        callsChanged = true
        return {
          ...entry,
          id: nextId,
          type: "function",
          function: {
            ...(fnRec ?? {}),
            name: rawName,
            arguments: legalArgs
          }
        }
      })
      if (callsChanged) {
        copy["tool_calls"] = sanitizedCalls
        msgChanged = true
      }
    } else if (rawDomainCalls !== undefined && rawDomainCalls.length > 0) {
      hasWireToolCalls = true
      delete copy["toolCalls"]
      copy["tool_calls"] = rawDomainCalls.map((entry, idx) => {
        const rec = isPlainObjectRecord(entry) ? entry : {}
        const id =
          typeof rec["id"] === "string" && rec["id"].length > 0 ? rec["id"] : `call_${idx}`
        const name = typeof rec["name"] === "string" ? rec["name"] : ""
        return {
          id,
          type: "function",
          function: {
            name,
            arguments: legalizeLocalOpenAiToolArgumentsJson(rec["arguments"])
          }
        }
      })
      msgChanged = true
    }

    const rawReasoning =
      typeof msg["reasoning_content"] === "string"
        ? msg["reasoning_content"]
        : typeof msg["reasoningContent"] === "string"
          ? msg["reasoningContent"]
          : undefined
    if ("reasoningContent" in copy) {
      delete copy["reasoningContent"]
      msgChanged = true
    }

    if (preserveThinking) {
      const normalizedReasoning = rawReasoning ?? ""
      if (copy["reasoning_content"] !== normalizedReasoning) {
        copy["reasoning_content"] = normalizedReasoning
        msgChanged = true
      }
      // Local Jinja servers (Ollama / vLLM) reject `content: null` on non-tool-call assistant turns
      if (!hasWireToolCalls && (copy["content"] === null || copy["content"] === undefined)) {
        copy["content"] = ""
        msgChanged = true
      }
    } else if ("reasoning_content" in copy) {
      delete copy["reasoning_content"]
      msgChanged = true
    }

    if (msgChanged) {
      anyChanged = true
      return copy
    }
    return msg
  })

  return anyChanged ? out : messages
}

export interface NormalizeLocalQwen4WireRequestOptions {
  readonly effort?: string | boolean | null | undefined
  readonly thinkingBudget?: number | undefined
  readonly answerRoomTokens?: number | undefined
  readonly preserveThinking?: boolean | undefined
  readonly toolChoiceConflictMode?: "omit" | "downgrade-auto" | undefined
}

/**
 * Enforces all first-party `Qwen4-35B` (`PQ4A`) & local Qwen3.5/Qwen4 OpenAI-compatible wire
 * invariants on an outbound `/v1/chat/completions` request body (`#14902`):
 * - Clamps active effort onto `['low', 'high', 'xhigh']` (`'medium'` -> `'high'`).
 * - When `effort === 'off'` (`'off' | 'none' | 'minimal'` or `enable_thinking: false`), sends
 *   `chat_template_kwargs: { enable_thinking: false }`, sets `reasoning_effort: "none"`, removes
 *   conflicting top-level `enable_thinking` / `thinking_budget`, and caps `max_tokens <= 131072`.
 * - When thinking is active, clamps `thinking_budget <= max_tokens - answerRoom` (`>= 1024`) and
 *   omits forced `tool_choice` (`'required'` or `{ type: 'function', ... }`).
 * - Sanitizes historical `messages[]` so malformed `tool_calls[].function.arguments` become `"{}"`
 *   and think-free assistant turns carry `reasoning_content: ""` when thinking passback is active.
 */
export function normalizeLocalQwen4WireRequest(
  payload: Readonly<Record<string, unknown>>,
  options?: NormalizeLocalQwen4WireRequestOptions | undefined
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...payload }
  const existingKwargs = isPlainObjectRecord(payload["chat_template_kwargs"])
    ? { ...payload["chat_template_kwargs"] }
    : undefined

  const explicitCallerEffort = options?.effort
  const payloadDisablesThinking =
    explicitCallerEffort === undefined &&
    (payload["enable_thinking"] === false || existingKwargs?.["enable_thinking"] === false)

  const resolvedEffort = payloadDisablesThinking
    ? "off"
    : clampQwen4NativeReasoningEffort(
        explicitCallerEffort !== undefined ? explicitCallerEffort : payload["reasoning_effort"],
        "high"
      )
  const thinkingActive = resolvedEffort !== "off"

  // Local OpenAI-compatible servers evaluate `chat_template_kwargs`, not top-level `enable_thinking`.
  delete next["enable_thinking"]

  const rawMaxTokens =
    typeof next["max_tokens"] === "number" && Number.isFinite(next["max_tokens"])
      ? Math.floor(next["max_tokens"])
      : undefined

  if (!thinkingActive) {
    next["reasoning_effort"] = "none"
    next["chat_template_kwargs"] = {
      ...(existingKwargs ?? {}),
      enable_thinking: false
    }
    delete next["thinking_budget"]
    if (rawMaxTokens !== undefined && rawMaxTokens > QWEN4_NON_THINKING_MAX_TOKENS) {
      next["max_tokens"] = QWEN4_NON_THINKING_MAX_TOKENS
    }
  } else {
    next["reasoning_effort"] = resolvedEffort
    if (existingKwargs !== undefined) {
      if (explicitCallerEffort !== undefined && existingKwargs["enable_thinking"] === false) {
        delete existingKwargs["enable_thinking"]
      }
      if (Object.keys(existingKwargs).length > 0) {
        next["chat_template_kwargs"] = existingKwargs
      } else {
        delete next["chat_template_kwargs"]
      }
    }

    const rawBudget =
      options?.thinkingBudget ??
      (typeof next["thinking_budget"] === "number" ? next["thinking_budget"] : undefined)
    if (rawBudget !== undefined) {
      const effectiveMaxTokens = rawMaxTokens ?? 16_384
      const clampedBudget = clampQwen4ThinkingBudget(rawBudget, effectiveMaxTokens, {
        answerRoomTokens: options?.answerRoomTokens
      })
      if (clampedBudget !== undefined) {
        next["thinking_budget"] = clampedBudget
      } else {
        delete next["thinking_budget"]
      }
    }

    const sanitizedChoice = sanitizeQwen4ToolChoiceForThinking(
      next["tool_choice"],
      true,
      { mode: options?.toolChoiceConflictMode }
    )
    if (sanitizedChoice === undefined) {
      delete next["tool_choice"]
    } else {
      next["tool_choice"] = sanitizedChoice
    }
  }

  const preserveThinking =
    options?.preserveThinking ??
    (thinkingActive && payload["preserve_thinking"] !== false)

  if (Array.isArray(next["messages"])) {
    const recordMessages = next["messages"].filter(isPlainObjectRecord)
    if (recordMessages.length === next["messages"].length) {
      next["messages"] = sanitizeLocalOpenAiWireMessages(recordMessages, {
        preserveThinking
      })
    }
  }

  return next
}
