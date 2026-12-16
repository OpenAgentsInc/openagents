/**
 * Types, 4-Plane Cloud Backend Catalog, and PirateFace Pyramid/Catalog Helpers for `MeshService` (`#14625`, `#14647`).
 */
import crypto from "node:crypto"
import { Config, ConfigProvider, Data, Effect } from "effect"
import type { DesktopHostPresence } from "@openagentsinc/shared/desktop-host.ts"
import {
  DEFAULT_MESH_EARN_CLASSES,
  redactPirateFaceText,
  redactPirateFaceTrackerUrl,
  type CreateMeshApiKeyRequest,
  type CreateMeshApiKeyResponse,
  type CreateMeshForgeJobRequest,
  type GatewayPromptCacheMode,
  type MeshApiKeyScope,
  type MeshApiKeySummary,
  type MeshComputePlane,
  type MeshEarnClasses,
  type MeshEarnMode,
  type MeshEarnPreferences,
  type MeshEarnPreferencesUpdateResponse,
  type MeshEarnStatus,
  type MeshForgeJob,
  type MeshForgeJobStatus,
  type MeshForgePublishResponse,
  type MeshHostPosture,
  type MeshHostedPylon,
  type MeshOverview,
  type MeshPirateFaceBySha256Response,
  type MeshPirateFacePyramidFlow,
  type MeshPirateFacePyramidGroup,
  type MeshPirateFacePyramidResponse,
  type MeshPirateFaceSearchItem,
  type MeshPirateFaceSearchResponse,
  type MeshPrivacyTier,
  type MeshRemoteSwarmControlRequest,
  type MeshRemoteSwarmControlResponse,
  type MeshSupportedModel,
  type MeshTopology,
  type UpdateMeshApiKeyRequest,
  type UpdateMeshEarnPreferencesRequest
} from "@openagentsinc/shared/mesh.ts"
import swarmContent from "../../client/content/swarm.json" with { type: "json" }
import type { MeshApiKeyAuthRecord, MeshApiKeyVerifier } from "../Auth.ts"
import type { BehavioralSurgeryMarketplaceServiceApi } from "../BehavioralSurgeryMarketplaceService.ts"
import type { ConvexAdminClientApi } from "../ConvexAdminClient.ts"
import type { CreditLedgerServiceApi } from "../CreditLedgerService.ts"
import type { DesktopHostHubApi } from "../DesktopHostHub.ts"
import type { NostrRelayPublisherApi, WebSocketFactory } from "../lib/nostrRelayPublisher.ts"
import {
  buildFleetBackendsFromEnv,
  logicalPlaneOfTier,
  type FleetBackendConfig,
  type FleetOwnedNodeCandidate,
  type FleetPylonSwarmCandidate,
  type SignedCacheAffinityHint
} from "../lib/oaFleetRouter.ts"
import type {
  SwarmAccountEarningsSummary,
  SwarmTurnSettlementInput,
  SwarmTurnSettlementResult
} from "../lib/swarmDualLedgerSettlement.ts"
import type {
  TassadarDecontamLedger,
  TassadarPeerStrikeRecord,
  TassadarRolloutBudgetGrant,
  TassadarRolloutBudgetGrantRequest,
  TassadarRolloutBundleSubmission,
  TassadarRolloutLease,
  TassadarRolloutLeaseRequest,
  TassadarRolloutSubmitResult,
  TassadarRolloutValidationReceipt,
  TassadarRolloutValidationRequest,
  TassadarShardManifest,
  TassadarShardStager
} from "../lib/tassadarTraceFactory.ts"
import type { SwarmXpRewardsServiceApi } from "../SwarmXpRewardsService.ts"

export type MeshServiceErrorCode =
  | "invalid_input"
  | "not_found"
  | "forbidden"
  | "key_revoked"
  | "rotate_key_not_found"
  | "storage_error"

export class MeshServiceError extends Data.TaggedError("MeshServiceError")<{
  readonly code: MeshServiceErrorCode
  readonly status: number
  readonly message: string
}> {
  constructor(message: string, status = 400, code: MeshServiceErrorCode = "invalid_input") {
    super({ message, status, code })
  }
}

export interface MeshRoutingCandidatesSnapshot {
  readonly ownedNodes: ReadonlyArray<FleetOwnedNodeCandidate>
  readonly swarmPylons: ReadonlyArray<FleetPylonSwarmCandidate>
}

export interface StoredSwarmPylonEntry {
  readonly candidate: FleetPylonSwarmCandidate
  readonly ownerAccountId?: string | undefined
}

export interface StoredMeshApiKey {
  readonly keyId: string
  readonly accountId: string
  readonly teamId?: string | null | undefined
  readonly workspaceName?: string | undefined
  readonly createdByName?: string | undefined
  readonly label: string
  readonly prefix: string
  readonly keyHashSha256: string
  readonly minTier: MeshPrivacyTier
  readonly scopes: ReadonlyArray<MeshApiKeyScope>
  readonly whiteLabel?: boolean | undefined
  readonly promptCacheMode?: GatewayPromptCacheMode | undefined
  readonly expiresAtMs?: number | null | undefined
  readonly createdAtMs: number
  readonly lastUsedAtMs: number | null
  readonly revokedAtMs: number | null
}

export interface StoredMeshEarnPreferencesDoc {
  readonly accountId: string
  readonly enabled: boolean
  readonly mode: MeshEarnMode
  readonly classes: MeshEarnClasses
  readonly updatedAtMs: number
}

export interface SwrCacheEntry<T> {
  readonly value: T
  readonly fetchedAtMs: number
}

export interface PirateFaceCatalogEntry {
  readonly id: string
  readonly name: string
  readonly repoId: string
  readonly category: "reasoning" | "coding" | "voice" | "adapters"
  readonly btmh: string
  readonly piecesRoot?: string | undefined
  readonly fileName?: string | undefined
  readonly sha256: string
  readonly expectedBytes: number
  readonly seeders: number
  readonly leechers: number
  readonly quants: ReadonlyArray<string>
  readonly psigVerified: boolean
  readonly manifestKind: string | null
}

export interface MemoryMeshState {
  readonly preferencesByAccount: ReadonlyMap<string, MeshEarnPreferences>
  readonly apiKeysById: ReadonlyMap<string, StoredMeshApiKey>
  readonly apiKeyIdByHash: ReadonlyMap<string, string>
  readonly forgeJobsById: ReadonlyMap<string, MeshForgeJob>
  readonly swarmPylonsById: ReadonlyMap<string, StoredSwarmPylonEntry>
  readonly cacheAffinityByPeerId: ReadonlyMap<string, SignedCacheAffinityHint>
  readonly publishedAdaptersByJobId: ReadonlyMap<string, PirateFaceCatalogEntry>
  readonly pfPyramidCache: SwrCacheEntry<MeshPirateFacePyramidResponse> | null
  readonly pfSearchCache: ReadonlyMap<string, SwrCacheEntry<MeshPirateFaceSearchResponse>>
  readonly pfBySha256Cache: ReadonlyMap<string, SwrCacheEntry<MeshPirateFaceBySha256Response>>
  readonly pfInflightKeys: ReadonlySet<string>
}

export const MESH_SUPPORTED_MODELS: ReadonlyArray<MeshSupportedModel> = [
  { id: "openagents/pq4a-confidential", upstreamModel: "qwen4-35b-a3b", label: "Confidential PQ4A (TEE)", minTier: "tee", contextWindow: 1_048_576 },
  { id: "openagents/pq4a", upstreamModel: "qwen4-35b-a3b", label: "PQ4A (TPU Fleet)", minTier: "private", contextWindow: 1_048_576 },
  { id: "openagents/psionic-deepseek-v41-1214", upstreamModel: "deepseek-v4.1-flash-1214", label: "DeepSeek V4.1 Flash 1214 (TPU Fleet)", minTier: "private", contextWindow: 1_048_576 },
  { id: "openagents/psionic-deepseek-v41-1214-uncensored", upstreamModel: "deepseek-v4.1-flash-1214", label: "DeepSeek V4.1 Flash 1214 Uncensored (TPU Fleet)", minTier: "private", contextWindow: 1_048_576 },
  { id: "openagents/inkling-2-mini-64k", upstreamModel: "inkling-2-mini-64k", label: "Inkling 2 Mini 64K", minTier: "private", contextWindow: 65_536 },
  { id: "openagents/inkling-2-mini-1m", upstreamModel: "inkling-2-mini-1m", label: "Inkling 2 Mini 1M", minTier: "private", contextWindow: 1_048_576 },
  { id: "openagents/inkling-2-mini-base", upstreamModel: "inkling-2-mini-base", label: "Inkling 2 Mini Base (/v1/completions)", minTier: "private", contextWindow: 524_288 },
  { id: "mesh-moa", upstreamModel: "mesh-moa", label: "Mesh MoA (Mode S3 WAN)", minTier: "auto", contextWindow: 1_048_576 },
  { id: "openagents", upstreamModel: "google/gemini-4-neon", label: "OpenAgents Cloud (Auto)", minTier: "private", contextWindow: 1_048_576 },
  { id: "google/gemini-4-neon", upstreamModel: "google/gemini-4-neon", label: "Gemini 4 Neon", minTier: "private", contextWindow: 1_048_576 },
  { id: "google/gemini-4-carbon", upstreamModel: "google/gemini-4-carbon", label: "Gemini 4 Carbon", minTier: "private", contextWindow: 1_048_576 },
  { id: "google/gemini-4-hydrogen", upstreamModel: "google/gemini-4-hydrogen", label: "Gemini 4 Hydrogen", minTier: "private", contextWindow: 1_048_576 },
  { id: "google/gemini-4-argon", upstreamModel: "google/gemini-4-argon", label: "Gemini 4 Argon", minTier: "private", contextWindow: 1_048_576 },
  { id: "google/gemini-3.8-flash", upstreamModel: "google/gemini-3.8-flash", label: "Gemini 3.8 Flash", minTier: "private", contextWindow: 1_048_576 }
]

const CANONICAL_4PLANE_CLOUD_BACKENDS: ReadonlyArray<MeshHostedPylon> = [
  {
    pylonId: "oa-conf-h100-us-1",
    label: "Confidential GPU TEE (H100)",
    region: "us-central1-a",
    hardware: "Intel TDX + H100 CC (Plane 1)",
    privacyTier: "tee",
    plane: 1,
    status: "offline",
    models: ["openagents/pq4a-confidential", "openagents/pq4a"]
  },
  {
    pylonId: "oa-conf-g4-us-1",
    label: "Confidential GPU TEE (g4-standard-48)",
    region: "us-south1-a",
    hardware: "g4-standard-48 RTX PRO 6000 CC (Plane 1)",
    privacyTier: "tee",
    plane: 1,
    status: "offline",
    models: ["openagents/inkling-2-mini-64k", "openagents/inkling-2-mini-1m", "openagents/inkling-2-mini-base"]
  },
  {
    pylonId: "oa-serve-us",
    label: "Cloud TPU Fleet US",
    region: "us-south1-a",
    hardware: "Cloud TPU v6e-8 (Plane 2)",
    privacyTier: "private",
    plane: 2,
    status: "offline",
    models: ["openagents/pq4a", "openagents"]
  },
  {
    pylonId: "oa-serve-asia",
    label: "Cloud TPU Fleet Asia",
    region: "asia-northeast1-b",
    hardware: "Cloud TPU v6e-8 (Plane 2)",
    privacyTier: "private",
    plane: 2,
    status: "offline",
    models: ["openagents/pq4a", "openagents"]
  },
  {
    pylonId: "oa-serve-deepseek",
    label: "Cloud TPU Fleet DeepSeek V4.1",
    region: "us-east5-a",
    hardware: "Cloud TPU v5p-8 / v6e-16 (Plane 2)",
    privacyTier: "private",
    plane: 2,
    status: "offline",
    models: ["openagents/psionic-deepseek-v41-1214", "psionic-deepseek-v41-1214", "openagents/psionic-deepseek-v41", "psionic-deepseek-v41"]
  }
]

const projectFleetBackendToPylon = (backend: FleetBackendConfig): MeshHostedPylon => {
  const plane: MeshComputePlane = logicalPlaneOfTier(backend.tier) === 1 ? 1 : 2
  const privacyTier: MeshPrivacyTier = plane === 1 ? "tee" : "private"
  const hardware =
    plane === 1
      ? backend.gpuProfile === "g4-sev"
        ? "g4-standard-48 RTX PRO 6000 CC (Plane 1)"
        : "Intel TDX + H100 CC (Plane 1)"
      : backend.modelFamily === "deepseek_v41" || backend.modelFamily === "deepseek_v41_uncensored"
        ? "Cloud TPU DeepSeek V4.1 (Plane 2)"
        : "Cloud TPU v6e-8 (Plane 2)"
  const models: ReadonlyArray<string> =
    backend.modelFamily === "inkling2_mini_base"
      ? ["openagents/inkling-2-mini-base"]
      : backend.modelFamily === "inkling2_mini"
        ? ["openagents/inkling-2-mini-64k", "openagents/inkling-2-mini-1m"]
        : backend.modelFamily === "deepseek_v41_maya"
          ? [
              "openagents/psionic-deepseek-v41-1214-maya-confidential",
              "psionic-deepseek-v41-1214-maya-confidential",
              "confidential/psionic-deepseek-v41-1214-maya"
            ]
          : backend.modelFamily === "deepseek_v41_uncensored"
            ? [
                "openagents/psionic-deepseek-v41-1214-uncensored",
                "psionic-deepseek-v41-1214-uncensored",
                "deepseek-v4.1-flash-1214-uncensored",
                "benthecarman/DeepSeek-V4.1-Flash-1214-uncensored"
              ]
            : backend.modelFamily === "deepseek_v41"
            ? plane === 1
              ? [
                  "openagents/psionic-deepseek-v41-1214-confidential",
                  "psionic-deepseek-v41-1214-confidential",
                  "openagents/psionic-deepseek-v41-1214",
                  "psionic-deepseek-v41-1214"
                ]
              : [
                  "openagents/psionic-deepseek-v41-1214",
                  "psionic-deepseek-v41-1214",
                  "openagents/psionic-deepseek-v41",
                  "psionic-deepseek-v41"
                ]
            : plane === 1
            ? ["openagents/pq4a-confidential", "openagents/pq4a"]
            : ["openagents/pq4a", "openagents"]
  const label =
    plane === 1
      ? backend.gpuProfile === "g4-sev"
        ? `Confidential TEE (${backend.id})`
        : `Confidential H100 TEE (${backend.id})`
      : `Cloud TPU (${backend.id})`
  return {
    pylonId: backend.id,
    label,
    region: backend.zone,
    hardware,
    privacyTier,
    plane,
    status: "online",
    models: [...models]
  }
}

const FLEET_ENV_CONFIG_KEYS: ReadonlyArray<string> = [
  "OA_CONFIDENTIAL_QWEN4_URLS",
  "OA_CONFIDENTIAL_QWEN4_URL",
  "OA_CONFIDENTIAL_QWEN4_TOKEN",
  "OA_CONFIDENTIAL_DEEPSEEK_URLS",
  "OA_CONFIDENTIAL_DEEPSEEK_URL",
  "OA_CONFIDENTIAL_DEEPSEEK_TOKEN",
  "OA_CONFIDENTIAL_DEEPSEEK_MAYA_URLS",
  "OA_CONFIDENTIAL_DEEPSEEK_MAYA_URL",
  "OA_CONFIDENTIAL_DEEPSEEK_MAYA_TOKEN",
  "OA_CONFIDENTIAL_DEEPSEEK_UNCENSORED_URLS",
  "OA_CONFIDENTIAL_DEEPSEEK_UNCENSORED_URL",
  "OA_CONFIDENTIAL_DEEPSEEK_UNCENSORED_TOKEN",
  "PSIONIC_INKLING_MINI_URLS",
  "PSIONIC_INKLING_MINI_URL",
  "PSIONIC_INKLING_URLS",
  "PSIONIC_INKLING_URL",
  "OA_INKLING_MINI_URLS",
  "OA_INKLING_MINI_URL",
  "OA_INKLING_URLS",
  "OA_INKLING_URL",
  "OA_CONFIDENTIAL_INKLING_URL",
  "PSIONIC_INKLING_BASE_URLS",
  "PSIONIC_INKLING_BASE_URL",
  "OA_INKLING_BASE_URLS",
  "OA_INKLING_BASE_URL",
  "PSIONIC_INKLING_FLEET_REPLICAS",
  "OA_INKLING_FLEET_REPLICAS",
  "PSIONIC_INKLING_TOKEN",
  "OA_INKLING_TOKEN",
  "OA_CONFIDENTIAL_INKLING_TOKEN",
  "OA_TPU_US_URLS",
  "OA_TPU_US_URL",
  "OA_TPU_US_TOKEN",
  "OA_TPU_ASIA_URLS",
  "OA_TPU_ASIA_URL",
  "OA_TPU_ASIA_TOKEN",
  "OA_TPU_DEEPSEEK_URLS",
  "OA_TPU_DEEPSEEK_URL",
  "OA_TPU_DEEPSEEK_TOKEN",
  "OA_TPU_DEEPSEEK_UNCENSORED_URLS",
  "OA_TPU_DEEPSEEK_UNCENSORED_URL",
  "OA_TPU_DEEPSEEK_UNCENSORED_TOKEN",
  "OA_TPU_TOKEN",
  "OA_TPU_MAX_CTX_TOKENS",
  "OPENAGENTS_ROLLOUT_SHARD_DIR",
  "VERCEL"
]

export const readFleetEnvFromConfigEffect = (): Effect.Effect<
  Readonly<Record<string, string | undefined>>
> =>
  Effect.gen(function* () {
    const out: Record<string, string | undefined> = {}
    for (const key of FLEET_ENV_CONFIG_KEYS) {
      const val = yield* Effect.suspend(() =>
        Config.withDefault(Config.String(key), "").parse(ConfigProvider.fromEnv())
      ).pipe(Effect.orElseSucceed(() => ""))
      if (val.trim().length > 0) {
        out[key] = val.trim()
      }
    }
    return out
  })

export const resolve4PlaneCloudBackends = (
  fleetEnv?: Readonly<Record<string, string | undefined>>
): ReadonlyArray<MeshHostedPylon> => {
  const configured = fleetEnv ? buildFleetBackendsFromEnv(fleetEnv) : []
  if (configured.length === 0) {
    return CANONICAL_4PLANE_CLOUD_BACKENDS
  }
  const byId = new Map<string, MeshHostedPylon>()
  for (const backend of configured) {
    byId.set(backend.id, projectFleetBackendToPylon(backend))
  }
  for (const baseline of CANONICAL_4PLANE_CLOUD_BACKENDS) {
    const hasSamePlane = Array.from(byId.values()).some((p) => p.plane === baseline.plane)
    if (!hasSamePlane && !byId.has(baseline.pylonId)) {
      byId.set(baseline.pylonId, baseline)
    }
  }
  return Array.from(byId.values())
}

export const PIRATEFACE_DEFAULT_BASE_URL = "https://pirateface.co" as const
export const PIRATEFACE_DEFAULT_TIMEOUT_MS = 4_000 as const
export const PIRATEFACE_MAX_TIMEOUT_MS = 4_000 as const
export const PIRATEFACE_DEFAULT_SWR_FRESH_MS = 60_000 as const
export const PIRATEFACE_DEFAULT_SWR_STALE_MS = 300_000 as const
export const PIRATEFACE_MAX_CACHE_KEYS = 64 as const
export const HEX_64_RE = /^[0-9a-f]{64}$/

export const DEFAULT_PUBLIC_PIRATEFACE_TRACKERS: ReadonlyArray<string> = [
  "udp://tracker.pirateface.co:6969/announce",
  "http://tracker.pirateface.co:6969/announce"
]

const PIRATEFACE_PYRAMID_COLORS = {
  tracker: swarmContent.baselinePyramid.legend[0]?.color ?? "var(--oa-sem-warn)",
  dht: swarmContent.baselinePyramid.legend[1]?.color ?? "var(--oa-sem-info)",
  seeder: swarmContent.baselinePyramid.legend[2]?.color ?? "var(--oa-sem-ok)",
  downloading: swarmContent.baselinePyramid.legend[3]?.color ?? "var(--oa-sem-info)",
  category: swarmContent.baselinePyramid.legend[4]?.color ?? "var(--oa-ink-primary)"
} as const

export const PIRATEFACE_PINNED_CATALOG: ReadonlyArray<PirateFaceCatalogEntry> = [
  {
    id: "qwen4-35b-a3b-q4",
    name: "Psionic Qwen 4 Abliterated (PQ4A) Q4_K_M",
    repoId: "OpenAgents/psionic-qwen4-abliterated",
    category: "reasoning",
    btmh: "a70bc8803d3c66faea0e7fded0aa36fb9efcfa61523eeecc06fb1ff6c026560a",
    piecesRoot: "4ed7fffbcfad2109049cc95793d623f4616a538e3900d0d7421fc8d84ab7f3ac",
    fileName: "Qwen4-35B-A3B-UD-IQ2_XS-00001-of-00002.gguf",
    sha256: "cce1a248ac223b741c02c8acb73d50686ce45b9fd2f6ee803a97900217272569",
    expectedBytes: 36_007_915_136,
    seeders: 0,
    leechers: 0,
    quants: ["Q4_K_M", "UD-IQ2_XS"],
    psigVerified: true,
    manifestKind: "psionic-tensor-manifest-v1"
  },
  {
    id: "pq4a-v24-lora",
    name: "PQ4A v24_L11_24 Surgical LoRA",
    repoId: "OpenAgents/psionic-qwen4-abliterated",
    category: "adapters",
    btmh: "83c7d4d1b7ead2946fe14d65f3878fc3a9c390078cdc19bd6efbfdd46444850c",
    piecesRoot: "f6ffa31b9c0af088746d0aeaa7a626aeca7a63201011f2521dfce3759527c215",
    fileName: "adapter_model.safetensors",
    sha256: "50236401a20723a7291ce830ea0a22357ec8625dd26fcc4dd7a0a45b0184a62a",
    expectedBytes: 90_470_232,
    seeders: 0,
    leechers: 0,
    quants: ["F32-LoRA", "L11-L24"],
    psigVerified: true,
    manifestKind: "psionic-tensor-manifest-v1"
  },
  {
    id: "inkling-2-mini-iq4",
    name: "Inkling-2-Mini IQ4_NL",
    repoId: "OpenAgentsInc/Inkling-2-Mini-GGUF",
    category: "coding",
    btmh: "d42ed89f2fcc53c10eb110b9f240b3a651f45c0ecf316181e31a040a73744727",
    sha256: "cbdf3fa9dc50a4124977980f37da4f1fa764b0cfe800d275cd43d26ce2a81af4",
    expectedBytes: 17_627_940_768,
    seeders: 0,
    leechers: 0,
    quants: ["IQ4_NL", "Q8_0"],
    psigVerified: true,
    manifestKind: "psionic-tensor-manifest-v1"
  },
  {
    id: "inkling-2-mini-base-q4",
    name: "Inkling-2-Mini-Base Q4_K_M",
    repoId: "OpenAgentsInc/Inkling-2-Mini-Base-GGUF",
    category: "coding",
    btmh: "7bd0deeda4cb5707672b8e696c427e10c8322bae8c56b416ff1fd32b68335351",
    sha256: "36e99f1f56ca33cb356f19d7e3822938f65af1cde978ad13170238928d4c955f",
    expectedBytes: 16_940_000_000,
    seeders: 0,
    leechers: 0,
    quants: ["Q4_K_M"],
    psigVerified: true,
    manifestKind: "psionic-tensor-manifest-v1"
  },
  {
    id: "parakeet-tdt-0.6b-v3",
    name: "Parakeet TDT 0.6B v3",
    repoId: "OpenAgentsInc/Parakeet-TDT-0.6B-v3",
    category: "voice",
    btmh: "c45e82eef22177cd4689736b18cb45291bb85217a07074e5de390fe24843d899",
    sha256: "3a2026366188c8c68598edbbff92f8d11590a08e0ae2e6775544e7b07d6a5e11",
    expectedBytes: 2_510_000_000,
    seeders: 0,
    leechers: 0,
    quants: ["FP16"],
    psigVerified: true,
    manifestKind: "psionic-tensor-manifest-v1"
  },
  {
    id: "inkling-2-mini-lora",
    name: "Inkling-2-Mini Surgical LoRA",
    repoId: "OpenAgentsInc/Inkling-2-Mini-Surgical-LoRA",
    category: "adapters",
    btmh: "b8d92ba54506a467f8f6aef7d5dfe8666397bb1c5de214ad1dc21cb783274c2a",
    sha256: "42914b85c874e7fe249e93f0ac6e8abf08dc0bdf32aa1ec46c72714e64808f12",
    expectedBytes: 90_177_536,
    seeders: 0,
    leechers: 0,
    quants: ["BF16-LoRA"],
    psigVerified: true,
    manifestKind: "psionic-tensor-manifest-v1"
  },
  {
    id: "dspark-mtp",
    name: "DSpark MTP Adapter",
    repoId: "OpenAgentsInc/DSpark-MTP",
    category: "adapters",
    btmh: "70d5f2014a192ce27f0a266f096401748d5407f856d2868e55dccaec59aa551b",
    sha256: "7c3b651317f01f73bcf4e1dceba66ef8b7e1a1eac6bc171e882e690a4b10a1d2",
    expectedBytes: 86_000_000,
    seeders: 0,
    leechers: 0,
    quants: ["BF16-MTP"],
    psigVerified: true,
    manifestKind: "psionic-tensor-manifest-v1"
  }
]

export const sha256Hex = (input: string): string =>
  crypto.createHash("sha256").update(input, "utf8").digest("hex")

export const formatByteSize = (bytes: number): string => {
  if (bytes >= 1_000_000_000) return `${(bytes / 1_000_000_000).toFixed(1)} GB`
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(0)} MB`
  return `${Math.max(1, Math.round(bytes / 1_000))} KB`
}

export const microsToCents = (micros: number): number => Math.round(Math.max(0, micros) / 10_000)

export const buildMagnetForPiecesRoot = (piecesRoot: string, displayName: string): string => {
  const cleanRoot = piecesRoot.trim().toLowerCase().replace(/^urn:btmh:1220/, "")
  const params = new URLSearchParams()
  params.append("xt", `urn:btmh:1220${cleanRoot}`)
  if (displayName.trim().length > 0) {
    params.append("dn", redactPirateFaceText(displayName.trim()))
  }
  for (const tracker of DEFAULT_PUBLIC_PIRATEFACE_TRACKERS) {
    params.append("tr", redactPirateFaceTrackerUrl(tracker))
  }
  return `magnet:?${params.toString()}`
}

export const catalogEntryToSearchItem = (entry: PirateFaceCatalogEntry): MeshPirateFaceSearchItem => ({
  id: entry.id,
  name: redactPirateFaceText(entry.name),
  repoId: redactPirateFaceText(entry.repoId),
  category: entry.category,
  piecesRoot: (entry.piecesRoot ?? entry.btmh).toLowerCase(),
  btmh: `urn:btmh:1220${entry.btmh.toLowerCase()}`,
  magnet: buildMagnetForPiecesRoot(entry.btmh, entry.name),
  sizeLabel: formatByteSize(entry.expectedBytes),
  expectedBytes: entry.expectedBytes,
  seeders: entry.seeders,
  leechers: entry.leechers,
  listed: false,
  quants: [...entry.quants],
  psigVerified: entry.psigVerified,
  manifestKind: entry.manifestKind
})

export interface RawPyramidCategory {
  readonly name: string
  readonly seeders: number
  readonly downloaders: number
  readonly topModels: ReadonlyArray<string>
}

export const buildPyramidResponseFromCategories = (input: {
  readonly categories: ReadonlyArray<RawPyramidCategory>
  readonly nowMs: number
  readonly source: "live" | "fallback"
  readonly cached: boolean
  readonly stale: boolean
  readonly trackers?: ReadonlyArray<string> | undefined
}): MeshPirateFacePyramidResponse => {
  const sanitizedCategories = input.categories.map((cat) => ({
    name: redactPirateFaceText(cat.name),
    seeders: Math.max(0, Math.trunc(cat.seeders)),
    downloaders: Math.max(0, Math.trunc(cat.downloaders)),
    topModels: cat.topModels.map((m) => redactPirateFaceText(m)).filter((m) => m.length > 0)
  }))

  const totalSeeders = sanitizedCategories.reduce((sum, c) => sum + c.seeders, 0)
  const totalDownloaders = sanitizedCategories.reduce((sum, c) => sum + c.downloaders, 0)
  const uniqueModels = new Set<string>()
  for (const c of sanitizedCategories) {
    for (const m of c.topModels) uniqueModels.add(m)
  }

  const fixedGroups: Array<MeshPirateFacePyramidGroup> = [
    {
      id: "tracker",
      kind: "tracker",
      label: "Pirate Face",
      x: 120,
      y: 0,
      color: PIRATEFACE_PYRAMID_COLORS.tracker,
      details: { lines: ["Public BEP 52 tracker announcements."] }
    },
    {
      id: "b:0",
      kind: "dht-band",
      label: "DHT: far",
      x: -120,
      y: 0,
      color: PIRATEFACE_PYRAMID_COLORS.dht,
      details: { lines: ["Mainline DHT routing table — far XOR band."] }
    },
    {
      id: "b:1",
      kind: "dht-band",
      label: "DHT: middle",
      x: -120,
      y: 90,
      color: PIRATEFACE_PYRAMID_COLORS.dht,
      details: { lines: ["Mainline DHT routing table — middle XOR band."] }
    },
    {
      id: "b:2",
      kind: "dht-band",
      label: "DHT: near",
      x: -120,
      y: 180,
      color: PIRATEFACE_PYRAMID_COLORS.dht,
      details: { lines: ["Mainline DHT routing table — near XOR band."] }
    },
    {
      id: "b:3",
      kind: "dht-band",
      label: "DHT: closest",
      x: -120,
      y: 270,
      color: PIRATEFACE_PYRAMID_COLORS.dht,
      details: { lines: ["Mainline DHT routing table — closest peers to infohash."] }
    },
    {
      id: "s:downloading",
      kind: "peer-state",
      label: "Downloading",
      x: -95,
      y: 360,
      color: PIRATEFACE_PYRAMID_COLORS.downloading,
      details: {
        lines: [`${totalDownloaders} active downloaders across ${sanitizedCategories.length} categories.`]
      }
    },
    {
      id: "s:seeder",
      kind: "peer-state",
      label: "Seeding",
      x: 95,
      y: 360,
      color: PIRATEFACE_PYRAMID_COLORS.seeder,
      details: {
        lines: [
          "Has every verified piece of the model.",
          `${totalSeeders} active seeders across ${sanitizedCategories.length} categories.`
        ]
      }
    }
  ]

  const categoryY = 495
  const categoryStepX = 70
  const categoryX = (idx: number) => categoryStepX * (idx % 2 ? Math.ceil(idx / 2) : -idx / 2)

  const categoryGroups: Array<MeshPirateFacePyramidGroup> = sanitizedCategories.map((cat, idx) => ({
    id: `c:${cat.name}`,
    kind: "category",
    label: cat.name,
    x: categoryX(idx),
    y: categoryY,
    color: PIRATEFACE_PYRAMID_COLORS.category,
    details: {
      lines: [
        `${cat.seeders} ${cat.seeders === 1 ? "seeder" : "seeders"} · ${cat.downloaders} downloading`
      ],
      topModels: [...cat.topModels],
      models: cat.topModels.length
    }
  }))

  const trackerSeedShare = totalSeeders > 0 ? Math.max(1, Math.round(totalSeeders * 0.65)) : 0
  const trackerDownShare =
    totalDownloaders > 0 ? Math.max(1, Math.round(totalDownloaders * 0.7)) : 0
  const dhtSeedNear = totalSeeders > 0 ? Math.max(1, Math.round(totalSeeders * 0.3)) : 0
  const dhtSeedClose = totalSeeders > 0 ? Math.max(1, Math.round(totalSeeders * 0.05)) : 0
  const dhtDownNear =
    totalDownloaders > 0 ? Math.max(1, Math.round(totalDownloaders * 0.25)) : 0
  const dhtDownClose =
    totalDownloaders > 0 ? Math.max(1, Math.round(totalDownloaders * 0.05)) : 0

  const fixedFlows: Array<MeshPirateFacePyramidFlow> = [
    { from: "tracker", to: "s:seeder", kind: "tracker", count: trackerSeedShare, color: PIRATEFACE_PYRAMID_COLORS.tracker },
    { from: "tracker", to: "s:downloading", kind: "tracker", count: trackerDownShare, color: PIRATEFACE_PYRAMID_COLORS.tracker },
    { from: "b:0", to: "b:1", kind: "dht", count: 7_327_949, color: PIRATEFACE_PYRAMID_COLORS.dht },
    { from: "b:1", to: "b:2", kind: "dht", count: 5_538_701, color: PIRATEFACE_PYRAMID_COLORS.dht },
    { from: "b:2", to: "b:3", kind: "dht", count: 305_965, color: PIRATEFACE_PYRAMID_COLORS.dht },
    {
      from: "b:1",
      to: "s:seeder",
      kind: "dht",
      count: totalSeeders > 0 ? Math.max(1, Math.round(totalSeeders * 0.01)) : 0,
      color: PIRATEFACE_PYRAMID_COLORS.dht
    },
    { from: "b:2", to: "s:seeder", kind: "dht", count: dhtSeedNear, color: PIRATEFACE_PYRAMID_COLORS.dht },
    { from: "b:3", to: "s:seeder", kind: "dht", count: dhtSeedClose, color: PIRATEFACE_PYRAMID_COLORS.dht },
    { from: "b:2", to: "s:downloading", kind: "dht", count: dhtDownNear, color: PIRATEFACE_PYRAMID_COLORS.dht },
    { from: "b:3", to: "s:downloading", kind: "dht", count: dhtDownClose, color: PIRATEFACE_PYRAMID_COLORS.dht }
  ]

  const categoryFlows: Array<MeshPirateFacePyramidFlow> = sanitizedCategories.flatMap((cat) => {
    const out: Array<MeshPirateFacePyramidFlow> = []
    if (cat.seeders > 0) {
      out.push({ from: "s:seeder", to: `c:${cat.name}`, kind: "swarm", count: cat.seeders, color: PIRATEFACE_PYRAMID_COLORS.seeder })
    }
    if (cat.downloaders > 0) {
      out.push({ from: "s:downloading", to: `c:${cat.name}`, kind: "swarm", count: cat.downloaders, color: PIRATEFACE_PYRAMID_COLORS.downloading })
    }
    return out
  })

  const sanitizedTrackers = (input.trackers ?? DEFAULT_PUBLIC_PIRATEFACE_TRACKERS)
    .map(redactPirateFaceTrackerUrl)
    .filter((t) => t.length > 0 && t !== "<redacted>")

  return {
    version: 1,
    generatedAt: new Date(input.nowMs).toISOString(),
    hours: 24,
    totals: {
      models: uniqueModels.size,
      peers: totalSeeders + totalDownloaders,
      categories: sanitizedCategories.length
    },
    groups: [...fixedGroups, ...categoryGroups],
    flows: [...fixedFlows, ...categoryFlows],
    legend: [
      { color: PIRATEFACE_PYRAMID_COLORS.tracker, label: "Tracker" },
      { color: PIRATEFACE_PYRAMID_COLORS.dht, label: "DHT bands" },
      { color: PIRATEFACE_PYRAMID_COLORS.seeder, label: "Seeding" },
      { color: PIRATEFACE_PYRAMID_COLORS.downloading, label: "Downloading" },
      { color: PIRATEFACE_PYRAMID_COLORS.category, label: "Model categories" }
    ],
    source: input.source,
    cached: input.cached,
    stale: input.stale,
    updatedAtMs: input.nowMs,
    trackers: sanitizedTrackers.length > 0 ? sanitizedTrackers : [...DEFAULT_PUBLIC_PIRATEFACE_TRACKERS]
  }
}

export const buildFallbackPyramidCategories = (
  catalog: ReadonlyArray<PirateFaceCatalogEntry>
): ReadonlyArray<RawPyramidCategory> => {
  const categoryMeta: ReadonlyArray<{
    readonly id: PirateFaceCatalogEntry["category"]
    readonly label: string
  }> = [
    { id: "reasoning", label: "Reasoning" },
    { id: "coding", label: "Coding" },
    { id: "voice", label: "Voice" },
    { id: "adapters", label: "Surgical LoRAs" }
  ]
  return categoryMeta.map((cat) => {
    const items = catalog.filter((c) => c.category === cat.id)
    return {
      name: cat.label,
      seeders: items.reduce((sum, item) => sum + item.seeders, 0),
      downloaders: items.reduce((sum, item) => sum + item.leechers, 0),
      topModels: items.map((item) => item.repoId)
    }
  })
}

export const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

export const putBoundedCache = <V>(
  map: ReadonlyMap<string, SwrCacheEntry<V>>,
  key: string,
  entry: SwrCacheEntry<V>
): Map<string, SwrCacheEntry<V>> => {
  const next = new Map(map)
  next.delete(key)
  next.set(key, entry)
  while (next.size > PIRATEFACE_MAX_CACHE_KEYS) {
    const oldest = next.keys().next().value
    if (oldest === undefined) break
    next.delete(oldest)
  }
  return next
}

export const toApiKeySummary = (doc: StoredMeshApiKey): MeshApiKeySummary => ({
  keyId: doc.keyId,
  accountId: doc.accountId,
  ...(doc.teamId !== undefined ? { teamId: doc.teamId } : {}),
  ...(doc.workspaceName !== undefined ? { workspaceName: doc.workspaceName } : {}),
  ...(doc.createdByName !== undefined ? { createdByName: doc.createdByName } : {}),
  label: doc.label,
  prefix: doc.prefix,
  minTier: doc.minTier,
  scopes: [...doc.scopes],
  ...(doc.whiteLabel !== undefined ? { whiteLabel: doc.whiteLabel } : {}),
  ...(doc.promptCacheMode !== undefined ? { promptCacheMode: doc.promptCacheMode } : {}),
  ...(doc.expiresAtMs !== undefined ? { expiresAtMs: doc.expiresAtMs } : {}),
  createdAtMs: doc.createdAtMs,
  lastUsedAtMs: doc.lastUsedAtMs,
  revokedAtMs: doc.revokedAtMs
})

export const toForgeJob = (doc: MeshForgeJob): MeshForgeJob => ({
  jobId: doc.jobId,
  accountId: doc.accountId,
  name: doc.name,
  baseModel: doc.baseModel,
  mode: doc.mode,
  status: doc.status,
  trainedTokens: doc.trainedTokens,
  epochs: doc.epochs,
  manifestName: doc.manifestName,
  adapterSha256: doc.adapterSha256,
  surgeryJobId: doc.surgeryJobId,
  events: doc.events.map((ev) => ({
    atMs: ev.atMs,
    stage: ev.stage,
    summary: ev.summary,
    state: ev.state
  })),
  createdAtMs: doc.createdAtMs,
  updatedAtMs: doc.updatedAtMs
})

export const toHostPosture = (host: DesktopHostPresence): MeshHostPosture => ({
  hostId: host.id,
  label: host.label || host.hostname || host.id,
  online: host.online,
  platform: host.platform,
  hardware: `${host.platform} (${host.arch})`,
  lastHeartbeatMs: host.lastSeenMs,
  seededCount: host.swarmSummary?.seedingCount ?? 0
})

export const defaultPreferences = (nowMs: number): MeshEarnPreferences => ({
  enabled: true,
  mode: "both_me_first",
  classes: { ...DEFAULT_MESH_EARN_CLASSES },
  updatedAtMs: nowMs
})

export const estimateJsonlTokens = (
  jsonl: string
): { readonly lines: number; readonly tokens: number } => {
  const nonEmpty = jsonl
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  let totalChars = 0
  for (const line of nonEmpty) totalChars += line.length
  return { lines: nonEmpty.length, tokens: Math.max(0, Math.round(totalChars / 4)) }
}

export interface MeshServiceApi {
  readonly persistenceMode: "convex" | "memory"
  readonly getOverview: (accountId: string | null) => Effect.Effect<MeshOverview, MeshServiceError>
  readonly getEarnPreferences: (
    accountId: string
  ) => Effect.Effect<MeshEarnPreferences, MeshServiceError>
  readonly getEarnStatus: (accountId: string) => Effect.Effect<MeshEarnStatus, MeshServiceError>
  readonly updateEarnPreferences: (
    accountId: string,
    patch: UpdateMeshEarnPreferencesRequest
  ) => Effect.Effect<MeshEarnPreferencesUpdateResponse, MeshServiceError>
  readonly getTopology: (accountId: string) => Effect.Effect<MeshTopology, MeshServiceError>
  readonly listForgeJobs: (
    accountId: string,
    opts?: { readonly status?: MeshForgeJobStatus | undefined }
  ) => Effect.Effect<ReadonlyArray<MeshForgeJob>, MeshServiceError>
  readonly createForgeJob: (
    accountId: string,
    input: CreateMeshForgeJobRequest
  ) => Effect.Effect<MeshForgeJob, MeshServiceError>
  readonly getForgeJob: (
    accountId: string,
    jobId: string
  ) => Effect.Effect<MeshForgeJob, MeshServiceError>
  readonly listApiKeys: (
    accountId: string
  ) => Effect.Effect<ReadonlyArray<MeshApiKeySummary>, MeshServiceError>
  readonly createApiKey: (
    accountId: string,
    input: CreateMeshApiKeyRequest,
    meta?: { readonly createdByName?: string | undefined }
  ) => Effect.Effect<CreateMeshApiKeyResponse, MeshServiceError>
  readonly updateApiKey: (
    accountId: string,
    keyId: string,
    patch: UpdateMeshApiKeyRequest
  ) => Effect.Effect<MeshApiKeySummary, MeshServiceError>
  readonly revokeApiKey: (
    accountId: string,
    keyId: string
  ) => Effect.Effect<MeshApiKeySummary, MeshServiceError>
  readonly verifyBearerApiKey: (rawToken: string) => Effect.Effect<MeshApiKeyAuthRecord | null>
  readonly asApiKeyVerifier: () => MeshApiKeyVerifier
  readonly upsertSwarmPylon: (
    pylon: FleetPylonSwarmCandidate,
    opts?: {
      readonly ownerAccountId?: string | undefined
      readonly beaconEventJson?: string | undefined
    }
  ) => Effect.Effect<FleetPylonSwarmCandidate>
  readonly removeSwarmPylon: (
    pylonId: string,
    opts?: { readonly callerAccountId?: string | undefined }
  ) => Effect.Effect<boolean, MeshServiceError>
  readonly recordSwarmCacheAffinity: (hint: SignedCacheAffinityHint) => Effect.Effect<boolean>
  readonly listRoutingCandidates: (
    accountId: string | null,
    opts?: {
      readonly targetPrivateHostId?: string | undefined
      readonly hostedCloud?: boolean | undefined
    }
  ) => Effect.Effect<MeshRoutingCandidatesSnapshot>
  readonly resolveSwarmSettlementParticipants?: (input: {
    readonly pylonId?: string | undefined
    readonly pylonPubkey?: string | undefined
    readonly loraId?: string | null | undefined
    readonly loraSha256?: string | null | undefined
  }) => Effect.Effect<{
    readonly operatorAccountId: string | null
    readonly loraAuthorAccountId: string | null
    readonly loraRoyaltyBps: number
  }>
  readonly settleSwarmTurn: (
    input: SwarmTurnSettlementInput
  ) => Effect.Effect<SwarmTurnSettlementResult, MeshServiceError>
  readonly getSwarmEarningsSummary: (
    accountId: string
  ) => Effect.Effect<SwarmAccountEarningsSummary, MeshServiceError>
  readonly getPirateFacePyramid: () => Effect.Effect<
    MeshPirateFacePyramidResponse,
    MeshServiceError
  >
  readonly searchPirateFace: (input: {
    readonly query: string
    readonly category?: string | undefined
  }) => Effect.Effect<MeshPirateFaceSearchResponse, MeshServiceError>
  readonly lookupPirateFaceBySha256: (
    hashes: ReadonlyArray<string>
  ) => Effect.Effect<MeshPirateFaceBySha256Response, MeshServiceError>
  readonly dispatchRemoteSwarmControl: (
    accountId: string,
    input: MeshRemoteSwarmControlRequest
  ) => Effect.Effect<MeshRemoteSwarmControlResponse, MeshServiceError>
  readonly publishForgeJobToPirateFace: (
    accountId: string,
    jobId: string
  ) => Effect.Effect<MeshForgePublishResponse, MeshServiceError>
  readonly authorizeRolloutBudget: (
    buyerAccountId: string,
    input: TassadarRolloutBudgetGrantRequest
  ) => Effect.Effect<TassadarRolloutBudgetGrant, MeshServiceError>
  readonly leaseRolloutBatch: (
    workerAccountId: string,
    input: TassadarRolloutLeaseRequest
  ) => Effect.Effect<TassadarRolloutLease, MeshServiceError>
  readonly validateRolloutBundle: (
    validatorAccountId: string,
    input: TassadarRolloutValidationRequest
  ) => Effect.Effect<TassadarRolloutValidationReceipt, MeshServiceError>
  readonly submitRolloutBundle: (
    input: TassadarRolloutBundleSubmission
  ) => Effect.Effect<TassadarRolloutSubmitResult, MeshServiceError>
  readonly getRolloutShardManifest: (
    shardId: string
  ) => Effect.Effect<TassadarShardManifest | null>
  readonly listRolloutShardManifests: () => Effect.Effect<ReadonlyArray<TassadarShardManifest>>
  readonly getRolloutPeerStrikes: (
    pubkey: string
  ) => Effect.Effect<TassadarPeerStrikeRecord | null>
}

export interface MeshServiceDependencies {
  readonly creditLedger: CreditLedgerServiceApi
  readonly swarmXp: SwarmXpRewardsServiceApi
  readonly desktopHostHub: DesktopHostHubApi
  readonly surgeryMarketplace?: BehavioralSurgeryMarketplaceServiceApi | undefined
  readonly convexAdmin?: ConvexAdminClientApi | undefined
  readonly nostrPublisher?: NostrRelayPublisherApi | undefined
  readonly fleetEnv?: Readonly<Record<string, string | undefined>> | undefined
  readonly piratefaceBaseUrl?: string | undefined
  readonly piratefaceFetch?: typeof fetch | undefined
  readonly piratefaceTimeoutMs?: number | undefined
  readonly piratefaceCacheTtlMs?: number | undefined
  readonly nostrfaceRelays?: ReadonlyArray<string> | undefined
  readonly nostrfaceTrustedPubkeys?: ReadonlySet<string> | undefined
  readonly nostrfaceWebSocketFactory?: WebSocketFactory | undefined
  readonly rolloutStorageDir?: string | undefined
  readonly rolloutDecontamLedger?: TassadarDecontamLedger | undefined
  readonly rolloutShardStager?: TassadarShardStager | undefined
}
