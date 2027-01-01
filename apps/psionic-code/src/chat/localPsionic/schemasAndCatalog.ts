/**
 * Local Psionic model discovery, PQ4A surgical LoRA metadata, pack downloader,
 * and typed `/server_info` + `/health_generate` wire schemas.
 */
import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Match from "effect/Match"
import * as Schema from "effect/Schema"
import {
  resolveBundledPsionicBinDirs,
  resolveExecutableInDirs
} from "@openagentsinc/agent/sidecars/binaryResolver.ts"
import {
  QWEN4_PQ4A_OCTASOUP_V46_LORA_SHA256,
  QWEN4_PQ4A_ULTRA_V69_LORA_SHA256,
  QWEN4_PQ4A_PENTASOUP_V44_LORA_SHA256,
  QWEN4_PQ4A_QUADSOUP_V43_LORA_SHA256,
  QWEN4_PQ4A_SOUP_V40_V41_LORA_SHA256,
  QWEN4_PQ4A_TRISOUP_V42_LORA_SHA256,
  QWEN4_PQ4A_V37_LORA_SHA256,
  QWEN4_PQ4A_V41_LORA_SHA256,
  QWEN4_PQ4A_V45_LORA_SHA256,
  QWEN4_PQ4A_V45_QUADSOUP_LORA_SHA256,
  type PsionicCompanionFile
} from "@openagentsinc/agent/sidecars/catalog.ts"
import { tryReuseLocalModelBlob } from "@openagentsinc/agent/sidecars/modelCacheReuse.ts"
import type { PlannedLocalModelPack } from "@openagentsinc/agent/sidecars/modelPacks.ts"
import {
  resolveSharedQwen4Paths,
  type InstalledQ4c1CartridgeOnDisk
} from "@openagentsinc/agent/sidecars/qwen4LocalPaths.ts"
import {
  PsionicModelStore,
  type PsionicDownloadProgress
} from "@openagentsinc/agent/sidecars/store.ts"
import {
  buildLoopbackZealotBaseUrl,
  DEFAULT_ZEALOT_GATE_PORT,
  downloadZealotSystemOneStack,
  ensureZeratulStackReady,
  getCachedZeratulZealotBaseUrl,
  inspectZeratulZealotStackOnDisk,
  resolveExistingZealotCartridgePath,
  stopManagedZealotGateServer,
  type EnsureZeratulStackReadyOptions,
  type VerifiedZealotCartridgeOnDisk,
  type ZeratulStackReadyResult,
  type ZeratulZealotDiskInspection
} from "@openagentsinc/agent/sidecars/zeratulZealotStack.ts"
import {
  buildLoopbackDragoonBaseUrl,
  DEFAULT_DRAGOON_SERVE_PORT,
  DRAGOON_APPLY_300M_V43_DIR,
  DRAGOON_APPLY_300M_V43_FILE,
  DRAGOON_COMPACT_300M_V62_DIR,
  DRAGOON_COMPACT_300M_V62_FILE,
  DRAGOON_EVAL_300M_V2_DIR,
  DRAGOON_EVAL_300M_V2_FILE,
  ensureDragoonStackReady,
  getCachedDragoonBaseUrl,
  inspectDragoonStackOnDisk,
  probeDragoonHealth,
  stopManagedDragoonServer,
  type DragoonDiskInspection,
  type DragoonHealthProbe,
  type DragoonStackReadyResult,
  type EnsureDragoonStackReadyOptions
} from "@openagentsinc/agent/sidecars/dragoonStack.ts"
import { resolveSwarmBinaryPath } from "@openagentsinc/agent/sidecars/swarmSeedManager.ts"
import type { PsionicServerSandboxInfo } from "../sidecarConfinement.ts"
import {
  isExperimentalMistral5NanoEnabled,
  isExperimentalMuseGlimmerEnabled
} from "../../features.ts"
import {
  discoverInstalledMuseGlimmerModel,
  resolvePreferredGlimmerBinaryPath
} from "../localPsionicGlimmerPaths.ts"

export const PQ4A_LORA_DOWNLOAD_URL =
  "https://huggingface.co/OpenAgents/psionic-qwen4-abliterated/resolve/c7a246f5b6205fe4f47983460d6179618128955c/adapter_model.safetensors" as const
export const PQ4A_ULTRA_V69_LORA_SHA256 = QWEN4_PQ4A_ULTRA_V69_LORA_SHA256
export const PQ4A_OCTASOUP_V46_LORA_SHA256 = QWEN4_PQ4A_OCTASOUP_V46_LORA_SHA256
export const PQ4A_V45_QUADSOUP_LORA_SHA256 = QWEN4_PQ4A_V45_QUADSOUP_LORA_SHA256
export const PQ4A_V45_LORA_SHA256 = QWEN4_PQ4A_V45_LORA_SHA256
export const PQ4A_PENTASOUP_V44_LORA_SHA256 = QWEN4_PQ4A_PENTASOUP_V44_LORA_SHA256
export const PQ4A_TRISOUP_V42_LORA_SHA256 = QWEN4_PQ4A_TRISOUP_V42_LORA_SHA256
export const PQ4A_QUADSOUP_V43_LORA_SHA256 = QWEN4_PQ4A_QUADSOUP_V43_LORA_SHA256
export const PQ4A_SOUP_V40_V41_LORA_SHA256 = QWEN4_PQ4A_SOUP_V40_V41_LORA_SHA256
export const PQ4A_V41_LORA_SHA256 = QWEN4_PQ4A_V41_LORA_SHA256
export const PQ4A_V37_LORA_SHA256 = QWEN4_PQ4A_V37_LORA_SHA256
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

const loraShaCache = new Map<
  string,
  { readonly mtimeMs: number; readonly size: number; readonly sha256: string }
>()

export function inspectInstalledPq4aLoraCheckpoint(
  loraPath: string | undefined
): Pq4aLoraCheckpointInfo {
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
    if (sha256 === PQ4A_ULTRA_V69_LORA_SHA256) {
      return {
        status: "latest",
        releaseId: "pq4a-1228-ultra-v69",
        releaseLabel: "PQ4A 1228 Ultra v69",
        checkpointTag: "ultra_v69best_55_45_L11_24",
        sha256,
        bytes: st.size
      }
    }
    if (sha256 === PQ4A_OCTASOUP_V46_LORA_SHA256) {
      return {
        status: "latest",
        releaseId: "pq4a-1225-octasoup-v46",
        releaseLabel: "PQ4A 1225 Octa-Soup v46",
        checkpointTag: "octa_b_quad_v46s30_L11_24",
        sha256,
        bytes: st.size
      }
    }
    if (sha256 === PQ4A_V45_QUADSOUP_LORA_SHA256) {
      return {
        status: "latest",
        releaseId: "pq4a-1225-v45-quadsoup",
        releaseLabel: "PQ4A 1225 v45-QuadSoup",
        checkpointTag: "v45_quadsoup_L11_24",
        sha256,
        bytes: st.size
      }
    }
    if (sha256 === PQ4A_V45_LORA_SHA256) {
      return {
        status: "previous-supported",
        releaseId: "pq4a-1225-v45",
        releaseLabel: "PQ4A 1225 v45",
        checkpointTag: "v45_step_015_L11_24",
        sha256,
        bytes: st.size
      }
    }
    if (sha256 === PQ4A_PENTASOUP_V44_LORA_SHA256) {
      return {
        status: "latest",
        releaseId: "pq4a-1225-pentasoup-v44",
        releaseLabel: "PQ4A 1225 Penta-Soup",
        checkpointTag: "pentasoup_v44_L11_24",
        sha256,
        bytes: st.size
      }
    }
    if (sha256 === PQ4A_TRISOUP_V42_LORA_SHA256) {
      return {
        status: "latest",
        releaseId: "pq4a-1225-trisoup-v42",
        releaseLabel: "PQ4A 1225 Tri-Soup",
        checkpointTag: "trisoup_v42_L11_24",
        sha256,
        bytes: st.size
      }
    }
    if (sha256 === PQ4A_QUADSOUP_V43_LORA_SHA256) {
      return {
        status: "previous-supported",
        releaseId: "pq4a-1225-quadsoup-v43",
        releaseLabel: "PQ4A 1225 Quad-Soup",
        checkpointTag: "quadsoup_v43_L11_24",
        sha256,
        bytes: st.size
      }
    }
    if (sha256 === PQ4A_SOUP_V40_V41_LORA_SHA256) {
      return {
        status: "latest",
        releaseId: "pq4a-1225-soup-v40-v41",
        releaseLabel: "PQ4A 1225 Soup",
        checkpointTag: "soup_v40_v41_L11_24",
        sha256,
        bytes: st.size
      }
    }
    if (sha256 === PQ4A_V41_LORA_SHA256) {
      return {
        status: "latest",
        releaseId: "pq4a-1225-v41",
        releaseLabel: "PQ4A 1225 v41",
        checkpointTag: "v41_L11_24",
        sha256,
        bytes: st.size
      }
    }
    if (sha256 === PQ4A_V37_LORA_SHA256) {
      return {
        status: "latest",
        releaseId: "pq4a-1224-v37",
        releaseLabel: "PQ4A 1224",
        checkpointTag: "v37_L11_24",
        sha256,
        bytes: st.size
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
  readonly cartridgesDir?: string | undefined
  readonly installedCartridges?: ReadonlyArray<InstalledQ4c1CartridgeOnDisk> | undefined
  readonly preferredCartridgePath?: string | undefined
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
export interface PsionicAppliedModelDefault extends Schema.Schema.Type<
  typeof PsionicAppliedModelDefaultSchema
> {}

export const PsionicModelDefaultsSchema = Schema.Struct({
  enabled: Schema.Boolean,
  matched_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  file: Schema.optionalKey(Schema.NullOr(Schema.String)),
  reason: Schema.optionalKey(Schema.NullOr(Schema.String)),
  applied: Schema.optionalKey(Schema.Array(PsionicAppliedModelDefaultSchema))
})
export interface PsionicModelDefaults extends Schema.Schema.Type<
  typeof PsionicModelDefaultsSchema
> {}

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
export interface PsionicCapabilities extends Schema.Schema.Type<typeof PsionicCapabilitiesSchema> {}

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
export interface PsionicDefaultGenerationSettings extends Schema.Schema.Type<
  typeof PsionicDefaultGenerationSettingsSchema
> {}

export const PsionicSandboxSchema = Schema.Struct({
  confined: Schema.Boolean,
  mechanism: Schema.optionalKey(Schema.NullOr(Schema.String)),
  trust_manifest_sha256: Schema.optionalKey(Schema.NullOr(Schema.String))
})
export interface PsionicSandboxWire extends Schema.Schema.Type<typeof PsionicSandboxSchema> {}

export const PsionicServerInfoSchema = Schema.Struct({
  ok: Schema.optionalKey(Schema.Boolean),
  status: Schema.optionalKey(Schema.String),
  service: Schema.optionalKey(Schema.NullOr(Schema.String)),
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
  active_cartridge_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  active_cartridge_path: Schema.optionalKey(Schema.NullOr(Schema.String)),
  active_cartridge_profile: Schema.optionalKey(Schema.NullOr(Schema.String)),
  cartridge_only: Schema.optionalKey(Schema.Boolean),
  cartridge_pad_ratio: Schema.optionalKey(Schema.Number),
  cartridge_shard_bytes: Schema.optionalKey(Schema.Number),
  cartridge_has_shared_down_delta: Schema.optionalKey(Schema.Boolean),
  cartridge_last_mount_ms: Schema.optionalKey(Schema.Number),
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
  engine_busy: Schema.optionalKey(Schema.Boolean),
  sv_mu_held: Schema.optionalKey(Schema.Boolean),
  active_slots: Schema.optionalKey(Schema.Number),
  queued_requests: Schema.optionalKey(Schema.Number),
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

export const PsionicServerInfoJson = Schema.fromJsonString(PsionicServerInfoSchema)

export const PsionicHealthGenerateWireSchema = Schema.Struct({
  ok: Schema.optionalKey(Schema.Boolean),
  status: Schema.optionalKey(Schema.String),
  active_backend: Schema.optionalKey(Schema.NullOr(Schema.String)),
  elapsed_ms: Schema.optionalKey(Schema.Number),
  generated_tokens: Schema.optionalKey(Schema.Number),
  queue_state: Schema.optionalKey(Schema.NullOr(Schema.String)),
  error: Schema.optionalKey(Schema.NullOr(Schema.String))
})
export interface PsionicHealthGenerateWire extends Schema.Schema.Type<
  typeof PsionicHealthGenerateWireSchema
> {}

export const PsionicHealthGenerateJson = Schema.fromJsonString(PsionicHealthGenerateWireSchema)

export type PsionicHealthGenerateState = "healthy" | "busy" | "wedged" | "unhealthy" | "unsupported"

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

export interface PsionicServerProps {
  readonly service?: string | undefined
  readonly modelId: string | undefined
  readonly activeLoraId: string | undefined
  readonly activeLoraPath: string | undefined
  readonly activeCartridgeId?: string | undefined
  readonly activeCartridgePath?: string | undefined
  readonly activeCartridgeProfile?: string | undefined
  readonly cartridgeOnly?: boolean | undefined
  readonly cartridgePadRatio?: number | undefined
  readonly cartridgeShardBytes?: number | undefined
  readonly cartridgeLastMountMs?: number | undefined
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

export function isExecutableFile(filePath: string): boolean {
  try {
    fs.accessSync(filePath, fs.constants.X_OK)
    return fs.statSync(filePath).isFile()
  } catch {
    return false
  }
}

export function existingFile(filePath: string): string | undefined {
  try {
    return fs.statSync(filePath).isFile() && fs.statSync(filePath).size > 0 ? filePath : undefined
  } catch {
    return undefined
  }
}

export { resolvePreferredGlimmerBinaryPath }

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
    const isV37 = ckpt?.releaseId === "pq4a-1224-v37"
    const pq4aLabel = !pq4aInstalled
      ? "PQ4A 1217 — Psionic Qwen 4 Abliterated (Local · downloads 86 MB LoRA)"
      : ckpt?.status === "previous-supported"
        ? "PQ4A 1214 — Psionic Qwen 4 Abliterated (Local · v24_L11_24 · 1217 update in /models)"
        : isV37
          ? "PQ4A 1224 — Psionic Qwen 4 Abliterated (Local · v37_L11_24)"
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
      loraSha256: isV37 ? PQ4A_V37_LORA_SHA256 : PQ4A_LORA_SHA256,
      ...(qwen4.cartridgesDir ? { cartridgesDir: qwen4.cartridgesDir } : {}),
      ...(qwen4.installedCartridges && qwen4.installedCartridges.length > 0
        ? { installedCartridges: qwen4.installedCartridges }
        : {}),
      ...(qwen4.preferredCartridgePath
        ? { preferredCartridgePath: qwen4.preferredCartridgePath }
        : {}),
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
      const explicitNemoKernels =
        env["OA_PSIONIC_NEMOCHONK_KERNELS"]?.trim() || env["NEMOCHONK_KERNELS_PATH"]?.trim()
      const kernelNames =
        process.platform === "darwin"
          ? ["nemochonk-kernels.metal", "nemochonk-kernels-cuda.ptxb", "nemochonk-kernels-cuda.cu"]
          : ["nemochonk-kernels-cuda.ptxb", "nemochonk-kernels-cuda.cu", "nemochonk-kernels.metal"]
      const psionicDir = env["PSIONIC_DIR"]?.trim()
      const prebuiltDir = env["OA_PSIONIC_PREBUILT_DIR"]?.trim()
      const slug = `${process.platform}-${process.arch}`
      const kernelDirs = [
        ...(psionicDir
          ? [
              psionicDir,
              path.join(psionicDir, slug),
              path.join(psionicDir, "psionic", "build"),
              path.join(psionicDir, "psionic", "build", `stage-${slug}`),
              path.join(psionicDir, "build")
            ]
          : []),
        ...(prebuiltDir ? [prebuiltDir, path.join(prebuiltDir, slug)] : []),
        path.dirname(nemoBin),
        ...bundledBinDirs,
        path.join(homeDir, ".openagents", "bin")
      ]
      let nemoKernels: string | undefined = explicitNemoKernels
        ? existingFile(explicitNemoKernels)
        : undefined
      if (!nemoKernels) {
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
    const glimmerFound = discoverInstalledMuseGlimmerModel({
      homeDir,
      modelsDir,
      env,
      bundledBinDirs
    })
    if (glimmerFound) found.push(glimmerFound)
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
    resolveExecutableInDirs(swarmBinName, bundledBinDirs) ?? resolveSwarmBinaryPath({ env })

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

export {
  buildLoopbackZealotBaseUrl,
  DEFAULT_ZEALOT_GATE_PORT,
  downloadZealotSystemOneStack,
  ensureZeratulStackReady,
  getCachedZeratulZealotBaseUrl,
  inspectZeratulZealotStackOnDisk,
  resolveExistingZealotCartridgePath,
  stopManagedZealotGateServer,
  type EnsureZeratulStackReadyOptions,
  type VerifiedZealotCartridgeOnDisk,
  type ZeratulStackReadyResult,
  type ZeratulZealotDiskInspection,
  buildLoopbackDragoonBaseUrl,
  DEFAULT_DRAGOON_SERVE_PORT,
  DRAGOON_APPLY_300M_V43_DIR,
  DRAGOON_APPLY_300M_V43_FILE,
  DRAGOON_COMPACT_300M_V62_DIR,
  DRAGOON_COMPACT_300M_V62_FILE,
  DRAGOON_EVAL_300M_V2_DIR,
  DRAGOON_EVAL_300M_V2_FILE,
  ensureDragoonStackReady,
  getCachedDragoonBaseUrl,
  inspectDragoonStackOnDisk,
  probeDragoonHealth,
  stopManagedDragoonServer,
  type DragoonDiskInspection,
  type DragoonHealthProbe,
  type DragoonStackReadyResult,
  type EnsureDragoonStackReadyOptions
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
  return Promise.reject(
    new Error("Decision model is not enabled in Psionic Code v0.2 (PQ4A-only).")
  )
}
