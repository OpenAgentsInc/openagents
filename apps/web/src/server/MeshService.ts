/**
 * Model Mesh Control-Plane Service (`#14625`, upgraded for 4-Plane `oa-fleet-router` v2 `OO-01` / `#14647`):
 *
 * Bridges Convex (`confect/mesh.{spec,impl}.ts`) with graceful in-memory fallback
 * and composes live `SwarmXpRewardsService`, `CreditLedgerService`, `DesktopHostHub`,
 * `BehavioralSurgeryMarketplaceService`, and dynamic `PLANE_0_OWNED` + `PLANE_3_PYLON_SWARM`
 * (`SignedCacheAffinity`) routing snapshots for `/api/mesh/*`, `/api/v1/inference`, and
 * `oa_live_...` OpenAI-compatible bearer API key authentication.
 *
 * Strict USD-only v1 contract (zero sats/Bitcoin/Lightning/Wallet fields in responses).
 * Strict Effect v4.2.0 (zero `console.*`, zero `Date.now()`, zero `*Unsafe`, zero `new Promise`).
 */
import crypto from "node:crypto"
import { Clock, Config, ConfigProvider, Context, Data, Duration, Effect, Layer, Option, Ref, Semaphore } from "effect"
import { HttpRouter, type HttpServerRequest } from "effect/http"
import { queryNostrFaceRelays } from "./lib/nostrfaceDiscovery.ts"
import type { WebSocketFactory } from "./lib/nostrRelayPublisher.ts"
import {
  normalizeSha256Hex,
  SURGERY_DEFAULT_MAX_REL_DELTA,
  SURGERY_DEFAULT_OBJECTIVE_PROFILE,
  SURGERY_DEFAULT_TARGET_ALLOWLIST,
  SURGERY_GATE3_DEFAULT_MAX_KL_NATS,
  type SurgeryJobSpec
} from "@openagentsinc/shared/behavioral-surgery.ts"
import { formatUsdCredits } from "@openagentsinc/shared/credits.ts"
import type { DesktopHostPresence } from "@openagentsinc/shared/desktop-host.ts"
import {
  DEFAULT_MESH_API_KEY_SCOPES,
  DEFAULT_MESH_EARN_CLASSES,
  MESH_API_KEY_PREFIX,
  PIRATEFACE_BY_SHA256_WEB_MAX_HASHES,
  redactPirateFaceText,
  redactPirateFaceTrackerUrl,
  sanitizePirateFaceMagnet,
  type CreateMeshApiKeyRequest,
  type CreateMeshApiKeyResponse,
  type CreateMeshForgeJobRequest,
  type GatewayPromptCacheMode,
  type MeshAccountOverviewSummary,
  type MeshActivityItem,
  type MeshApiKeyScope,
  type MeshApiKeySummary,
  type MeshComputePlane,
  type MeshEarnClassSummary,
  type MeshEarnClasses,
  type MeshEarnMode,
  type MeshEarnPreferences,
  type MeshEarnPreferencesUpdateResponse,
  type MeshEarnStatus,
  type MeshFleetSummary,
  type MeshForgeJob,
  type MeshForgeJobEvent,
  type MeshForgeJobStatus,
  type MeshForgePublishResponse,
  type MeshHostPosture,
  type MeshHostedPylon,
  type MeshOverview,
  type MeshPirateFaceBySha256Match,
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
  type MeshSwarmCategory,
  type MeshSwarmModel,
  type MeshTopology,
  type MeshTopologyEdge,
  type MeshTopologyNode,
  type UpdateMeshApiKeyRequest,
  type UpdateMeshEarnPreferencesRequest
} from "@openagentsinc/shared/mesh.ts"
import { Auth, type MeshApiKeyAuthRecord, type MeshApiKeyVerifier } from "./Auth.ts"
import { decodeJsonBody, jsonResponse, mapAnyError } from "./http/apiRouteHelpers.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routes/routeAuth.ts"
import {
  BehavioralSurgeryMarketplaceService,
  type BehavioralSurgeryMarketplaceServiceApi
} from "./BehavioralSurgeryMarketplaceService.ts"
import {
  ConvexAdminClient,
  type ConvexAdminClientApi,
  resolveConvexAdminEnv
} from "./ConvexAdminClient.ts"
import { CreditLedgerService, type CreditLedgerServiceApi } from "./CreditLedgerService.ts"
import swarmContent from "../client/content/swarm.json" with { type: "json" }
import { DesktopHostHub, type DesktopHostHubApi } from "./DesktopHostHub.ts"
import {
  listActiveSwarmPylonsFromConvex,
  recordSwarmCacheAffinityInConvex,
  removeSwarmPylonInConvex,
  upsertSwarmPylonInConvex
} from "./lib/meshSwarmPylonStore.ts"
import { makeNostrRelayPublisher, type NostrRelayPublisherApi } from "./lib/nostrRelayPublisher.ts"
import {
  admitSignedCacheAffinity,
  atLevelToMeshTier,
  buildFleetBackendsFromEnv,
  logicalPlaneOfTier,
  projectOwnedHostCandidates,
  type FleetBackendConfig,
  type FleetOwnedNodeCandidate,
  type FleetPylonSwarmCandidate,
  type SignedCacheAffinityHint
} from "./lib/oaFleetRouter.ts"
import {
  makeSwarmDualLedgerSettler,
  type SwarmAccountEarningsSummary,
  type SwarmDualLedgerSettlementError,
  type SwarmTurnSettlementInput,
  type SwarmTurnSettlementResult
} from "./lib/swarmDualLedgerSettlement.ts"
import {
  makeTassadarTraceFactory,
  TassadarRolloutBudgetGrantRequestSchema,
  TassadarRolloutBundleSubmissionSchema,
  TassadarRolloutLeaseRequestSchema,
  TassadarRolloutValidationRequestSchema,
  type TassadarDecontamLedger,
  type TassadarPeerStrikeRecord,
  type TassadarRolloutBudgetGrant,
  type TassadarRolloutBudgetGrantRequest,
  type TassadarRolloutBundleSubmission,
  type TassadarRolloutLease,
  type TassadarRolloutLeaseRequest,
  type TassadarRolloutSubmitResult,
  type TassadarRolloutValidationReceipt,
  type TassadarRolloutValidationRequest,
  type TassadarShardManifest,
  type TassadarShardStager,
  type TassadarTraceFactoryError
} from "./lib/tassadarTraceFactory.ts"
import { SwarmXpRewardsService, type SwarmXpRewardsServiceApi } from "./SwarmXpRewardsService.ts"

export type {
  FleetOwnedNodeCandidate,
  FleetPylonSwarmCandidate,
  SignedCacheAffinityHint,
  SwarmAccountEarningsSummary,
  SwarmTurnSettlementInput,
  SwarmTurnSettlementResult,
  TassadarPeerStrikeRecord,
  TassadarRolloutBudgetGrant,
  TassadarRolloutBudgetGrantRequest,
  TassadarRolloutBundleSubmission,
  TassadarRolloutLease,
  TassadarRolloutLeaseRequest,
  TassadarRolloutSubmitResult,
  TassadarShardManifest
}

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

interface StoredSwarmPylonEntry {
  readonly candidate: FleetPylonSwarmCandidate
  readonly ownerAccountId?: string | undefined
}

interface StoredMeshApiKey {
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

interface StoredMeshEarnPreferencesDoc {
  readonly accountId: string
  readonly enabled: boolean
  readonly mode: MeshEarnMode
  readonly classes: MeshEarnClasses
  readonly updatedAtMs: number
}

interface SwrCacheEntry<T> {
  readonly value: T
  readonly fetchedAtMs: number
}

interface PirateFaceCatalogEntry {
  readonly id: string
  readonly name: string
  readonly repoId: string
  readonly category: "reasoning" | "coding" | "voice" | "adapters"
  readonly btmh: string
  readonly sha256: string
  readonly expectedBytes: number
  readonly seeders: number
  readonly leechers: number
  readonly quants: ReadonlyArray<string>
  readonly psigVerified: boolean
  readonly manifestKind: string | null
}

interface MemoryMeshState {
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
  { id: "confidential/psionic-qwen4", upstreamModel: "qwen4-35b-a3b", label: "Confidential Psionic Qwen 4 Abliterated (TEE)", minTier: "tee", contextWindow: 1_048_576 },
  { id: "psionic-qwen4", upstreamModel: "qwen4-35b-a3b", label: "Psionic Qwen 4 Abliterated (TPU Fleet)", minTier: "private", contextWindow: 1_048_576 },
  { id: "psionic-deepseek-v41", upstreamModel: "deepseek-v4.1-flash-1017", label: "Psionic DeepSeek V4.1 Flash (TPU Fleet)", minTier: "private", contextWindow: 131_072 },
  { id: "inkling-2-mini-64k", upstreamModel: "inkling-2-mini-64k", label: "Inkling 2 Mini 64K", minTier: "private", contextWindow: 65_536 },
  { id: "inkling-2-mini-1m", upstreamModel: "inkling-2-mini-1m", label: "Inkling 2 Mini 1M", minTier: "private", contextWindow: 1_048_576 },
  { id: "inkling-2-mini-base", upstreamModel: "inkling-2-mini-base", label: "Inkling 2 Mini Base (/v1/completions)", minTier: "private", contextWindow: 524_288 },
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
    models: ["confidential/psionic-qwen4", "psionic-qwen4"]
  },
  {
    pylonId: "oa-conf-g4-us-1",
    label: "Confidential GPU TEE (g4-standard-48)",
    region: "us-south1-a",
    hardware: "g4-standard-48 RTX PRO 6000 CC (Plane 1)",
    privacyTier: "tee",
    plane: 1,
    status: "offline",
    models: ["inkling-2-mini-64k", "inkling-2-mini-1m", "inkling-2-mini-base"]
  },
  {
    pylonId: "oa-serve-us",
    label: "Cloud TPU Fleet US",
    region: "us-south1-a",
    hardware: "Cloud TPU v6e-8 (Plane 2)",
    privacyTier: "private",
    plane: 2,
    status: "offline",
    models: ["psionic-qwen4", "openagents"]
  },
  {
    pylonId: "oa-serve-asia",
    label: "Cloud TPU Fleet Asia",
    region: "asia-northeast1-b",
    hardware: "Cloud TPU v6e-8 (Plane 2)",
    privacyTier: "private",
    plane: 2,
    status: "offline",
    models: ["psionic-qwen4", "openagents"]
  },
  {
    pylonId: "oa-serve-deepseek",
    label: "Cloud TPU Fleet DeepSeek V4.1",
    region: "us-east5-a",
    hardware: "Cloud TPU v5p-8 / v6e-16 (Plane 2)",
    privacyTier: "private",
    plane: 2,
    status: "offline",
    models: ["psionic-deepseek-v41"]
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
      : backend.modelFamily === "deepseek_v41"
        ? "Cloud TPU DeepSeek V4.1 (Plane 2)"
        : "Cloud TPU v6e-8 (Plane 2)"
  const models: ReadonlyArray<string> =
    backend.modelFamily === "inkling2_mini_base"
      ? ["inkling-2-mini-base"]
      : backend.modelFamily === "inkling2_mini"
        ? ["inkling-2-mini-64k", "inkling-2-mini-1m"]
        : backend.modelFamily === "deepseek_v41"
          ? ["psionic-deepseek-v41"]
          : plane === 1
            ? ["confidential/psionic-qwen4", "psionic-qwen4"]
            : ["psionic-qwen4", "openagents"]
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
  "OA_TPU_TOKEN",
  "OA_TPU_MAX_CTX_TOKENS",
  "OPENAGENTS_ROLLOUT_SHARD_DIR",
  "VERCEL"
]

const readFleetEnvFromConfigEffect = (): Effect.Effect<Readonly<Record<string, string | undefined>>> =>
  Effect.gen(function*() {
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
  // Ensure Plane 1 and Plane 2 baseline entries remain visible (marked truthful status: "offline")
  // if only one plane is set in env.
  for (const baseline of CANONICAL_4PLANE_CLOUD_BACKENDS) {
    const hasSamePlane = Array.from(byId.values()).some((p) => p.plane === baseline.plane)
    if (!hasSamePlane && !byId.has(baseline.pylonId)) {
      byId.set(baseline.pylonId, baseline)
    }
  }
  return Array.from(byId.values())
}

const PIRATEFACE_DEFAULT_BASE_URL = "https://pirateface.co" as const
const PIRATEFACE_DEFAULT_TIMEOUT_MS = 4_000 as const
const PIRATEFACE_MAX_TIMEOUT_MS = 4_000 as const
const PIRATEFACE_DEFAULT_SWR_FRESH_MS = 60_000 as const
const PIRATEFACE_DEFAULT_SWR_STALE_MS = 300_000 as const
const PIRATEFACE_MAX_CACHE_KEYS = 64 as const
const HEX_64_RE = /^[0-9a-f]{64}$/

const DEFAULT_PUBLIC_PIRATEFACE_TRACKERS: ReadonlyArray<string> = [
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
    name: "Qwen4-35B-A3B v15_L11_24 Q4_K_M",
    repoId: "OpenAgentsInc/Qwen4-35B-A3B-v15-GGUF",
    category: "reasoning",
    btmh: "a70bc8803d3c66faea0e7fded0aa36fb9efcfa61523eeecc06fb1ff6c026560a",
    sha256: "cce1a248ac223b741c02c8acb73d50686ce45b9fd2f6ee803a97900217272569",
    expectedBytes: 36_007_915_136,
    seeders: 0,
    leechers: 0,
    quants: ["Q4_K_M", "UD-IQ2_XS"],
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

const buildMagnetForPiecesRoot = (piecesRoot: string, displayName: string): string => {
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

const catalogEntryToSearchItem = (entry: PirateFaceCatalogEntry): MeshPirateFaceSearchItem => ({
  id: entry.id,
  name: redactPirateFaceText(entry.name),
  repoId: redactPirateFaceText(entry.repoId),
  category: entry.category,
  piecesRoot: entry.btmh.toLowerCase(),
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

interface RawPyramidCategory {
  readonly name: string
  readonly seeders: number
  readonly downloaders: number
  readonly topModels: ReadonlyArray<string>
}

const buildPyramidResponseFromCategories = (input: {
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

const buildFallbackPyramidCategories = (
  catalog: ReadonlyArray<PirateFaceCatalogEntry>
): ReadonlyArray<RawPyramidCategory> => {
  const categoryMeta: ReadonlyArray<{ readonly id: PirateFaceCatalogEntry["category"]; readonly label: string }> = [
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

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const putBoundedCache = <V>(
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

const sha256Hex = (input: string): string =>
  crypto.createHash("sha256").update(input, "utf8").digest("hex")

const formatByteSize = (bytes: number): string => {
  if (bytes >= 1_000_000_000) return `${(bytes / 1_000_000_000).toFixed(1)} GB`
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(0)} MB`
  return `${Math.max(1, Math.round(bytes / 1_000))} KB`
}

const microsToCents = (micros: number): number => Math.round(Math.max(0, micros) / 10_000)

const toApiKeySummary = (doc: StoredMeshApiKey): MeshApiKeySummary => ({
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

const toForgeJob = (doc: MeshForgeJob): MeshForgeJob => ({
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

const toHostPosture = (host: DesktopHostPresence): MeshHostPosture => ({
  hostId: host.id,
  label: host.label || host.hostname || host.id,
  online: host.online,
  platform: host.platform,
  hardware: `${host.platform} (${host.arch})`,
  lastHeartbeatMs: host.lastSeenMs,
  seededCount: host.swarmSummary?.seedingCount ?? 0
})

const defaultPreferences = (nowMs: number): MeshEarnPreferences => ({
  enabled: true,
  mode: "both_me_first",
  classes: { ...DEFAULT_MESH_EARN_CLASSES },
  updatedAtMs: nowMs
})

const estimateJsonlTokens = (jsonl: string): { readonly lines: number; readonly tokens: number } => {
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
  readonly getEarnPreferences: (accountId: string) => Effect.Effect<MeshEarnPreferences, MeshServiceError>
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
  readonly getForgeJob: (accountId: string, jobId: string) => Effect.Effect<MeshForgeJob, MeshServiceError>
  readonly listApiKeys: (accountId: string) => Effect.Effect<ReadonlyArray<MeshApiKeySummary>, MeshServiceError>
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
  readonly revokeApiKey: (accountId: string, keyId: string) => Effect.Effect<MeshApiKeySummary, MeshServiceError>
  readonly verifyBearerApiKey: (rawToken: string) => Effect.Effect<MeshApiKeyAuthRecord | null>
  readonly asApiKeyVerifier: () => MeshApiKeyVerifier
  readonly upsertSwarmPylon: (
    pylon: FleetPylonSwarmCandidate,
    opts?: { readonly ownerAccountId?: string | undefined; readonly beaconEventJson?: string | undefined }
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
  readonly getPirateFacePyramid: () => Effect.Effect<MeshPirateFacePyramidResponse, MeshServiceError>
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

export class MeshService extends Context.Service<MeshService, MeshServiceApi>()(
  "openagents/MeshService"
) {
  static readonly makeEffect = (deps: MeshServiceDependencies): Effect.Effect<MeshServiceApi> =>
    Effect.gen(function*() {
      const convexAdmin = deps.convexAdmin
      const persistenceMode: "convex" | "memory" = convexAdmin ? "convex" : "memory"
      const writeLock = yield* Semaphore.make(1)
      const swarmSettler = yield* makeSwarmDualLedgerSettler(
        deps.creditLedger,
        convexAdmin ? { convexAdmin } : undefined
      )
      const pfBaseUrl = (deps.piratefaceBaseUrl ?? PIRATEFACE_DEFAULT_BASE_URL)
        .trim()
        .replace(/\/+$/, "") || PIRATEFACE_DEFAULT_BASE_URL
      const pfFetch: typeof fetch = deps.piratefaceFetch ?? globalThis.fetch
      const pfTimeoutMs = Math.min(
        PIRATEFACE_MAX_TIMEOUT_MS,
        Math.max(100, Math.trunc(deps.piratefaceTimeoutMs ?? PIRATEFACE_DEFAULT_TIMEOUT_MS))
      )
      const pfSwrFreshMs = Math.max(
        1_000,
        Math.trunc(deps.piratefaceCacheTtlMs ?? PIRATEFACE_DEFAULT_SWR_FRESH_MS)
      )
      const pfSwrStaleMs = Math.max(pfSwrFreshMs * 4, PIRATEFACE_DEFAULT_SWR_STALE_MS)
      const effectiveFleetEnv =
        deps.fleetEnv !== undefined ? deps.fleetEnv : yield* readFleetEnvFromConfigEffect()
      const cloudFleetBackends = resolve4PlaneCloudBackends(effectiveFleetEnv)

      const stateRef = yield* Ref.make<MemoryMeshState>({
        preferencesByAccount: new Map(),
        apiKeysById: new Map(),
        apiKeyIdByHash: new Map(),
        forgeJobsById: new Map(),
        swarmPylonsById: new Map(),
        cacheAffinityByPeerId: new Map(),
        publishedAdaptersByJobId: new Map(),
        pfPyramidCache: null,
        pfSearchCache: new Map(),
        pfBySha256Cache: new Map(),
        pfInflightKeys: new Set()
      })

      const mapSettlementErr = (err: SwarmDualLedgerSettlementError): MeshServiceError =>
        new MeshServiceError(
          err.message,
          err.status,
          err.code === "ledger_unavailable" ? "storage_error" : "invalid_input"
        )

      const settleSwarmTurn: MeshServiceApi["settleSwarmTurn"] = (input) =>
        swarmSettler.settleTurn(input).pipe(Effect.mapError(mapSettlementErr))

      const rolloutStorageDir =
        deps.rolloutStorageDir ?? effectiveFleetEnv["OPENAGENTS_ROLLOUT_SHARD_DIR"]
      const rolloutFactory = yield* makeTassadarTraceFactory({
        ...(rolloutStorageDir ? { storageDir: rolloutStorageDir } : {}),
        ...(deps.rolloutDecontamLedger !== undefined
          ? { decontamLedger: deps.rolloutDecontamLedger }
          : {}),
        ...(deps.rolloutShardStager !== undefined ? { stager: deps.rolloutShardStager } : {}),
        requireSecondPartyValidator: true,
        isRegisteredValidatorPeer: ({ validatorAccountId, validatorDeviceId, validatorPubkey }) =>
          Effect.gen(function*() {
            const s = yield* Ref.get(stateRef)
            const entry = s.swarmPylonsById.get(validatorDeviceId)
            if (
              entry !== undefined &&
              entry.ownerAccountId === validatorAccountId &&
              entry.candidate.healthy &&
              entry.candidate.pylonPubkey?.toLowerCase() === validatorPubkey
            ) {
              return true
            }
            if (!convexAdmin) return false
            const nowMs = yield* Clock.currentTimeMillis
            const convexRows = yield* listActiveSwarmPylonsFromConvex(convexAdmin, nowMs)
            return convexRows.some(
              (r) =>
                r.candidate.pylonId === validatorDeviceId &&
                r.ownerAccountId === validatorAccountId &&
                r.candidate.healthy &&
                r.candidate.pylonPubkey?.toLowerCase() === validatorPubkey
            )
          }),
        ...(convexAdmin ? { convexAdmin } : {}),
        ...(convexAdmin
          ? {
              recordPeerStrikeInConvex: ({ providerPubkey, nowMs, reason, verdictId }) =>
                convexAdmin
                  .mutation("swarmXp:recordPeerStrikeInternal", {
                    providerPubkey,
                    nowMs,
                    cooldownMs: 86_400_000,
                    reason,
                    verdictId
                  })
                  .pipe(Effect.ignore),
              getPeerStrikesFromConvex: (pubkey) =>
                deps.swarmXp.getActivePeerStrikeCooldown(pubkey).pipe(
                  Effect.map((c) =>
                    c !== null
                      ? {
                          pubkey: c.providerPubkey,
                          strikeCount: c.strikes,
                          lastReason: c.lastReason,
                          lastStrikeAtMs: c.lastStrikeAtMs
                        }
                      : null
                  )
                )
            }
          : {}),
        settleSwarmTurn
      })

      const mapRolloutErr = (err: TassadarTraceFactoryError): MeshServiceError =>
        new MeshServiceError(
          err.message,
          err.status,
          err.code === "lease_not_found"
            ? "not_found"
            : err.code === "forbidden" || err.code === "unauthorized_buyer_debit"
              ? "forbidden"
              : err.code === "storage_error"
                ? "storage_error"
                : "invalid_input"
        )

      const authorizeRolloutBudget: MeshServiceApi["authorizeRolloutBudget"] = (
        buyerAccountId,
        input
      ) =>
        rolloutFactory.authorizeBuyerBudget(buyerAccountId, input).pipe(Effect.mapError(mapRolloutErr))

      const leaseRolloutBatch: MeshServiceApi["leaseRolloutBatch"] = (workerAccountId, input) =>
        rolloutFactory.leaseRolloutBatch(workerAccountId, input).pipe(Effect.mapError(mapRolloutErr))

      const validateRolloutBundle: MeshServiceApi["validateRolloutBundle"] = (
        validatorAccountId,
        input
      ) =>
        rolloutFactory
          .validateRolloutBundle(validatorAccountId, input)
          .pipe(Effect.mapError(mapRolloutErr))

      const submitRolloutBundle: MeshServiceApi["submitRolloutBundle"] = (input) =>
        rolloutFactory.submitRolloutBundle(input).pipe(Effect.mapError(mapRolloutErr))

      const getRolloutShardManifest: MeshServiceApi["getRolloutShardManifest"] = (shardId) =>
        rolloutFactory.getShardManifest(shardId)

      const listRolloutShardManifests: MeshServiceApi["listRolloutShardManifests"] = () =>
        rolloutFactory.listShardManifests()

      const getRolloutPeerStrikes: MeshServiceApi["getRolloutPeerStrikes"] = (pubkey) =>
        rolloutFactory.getPeerStrikes(pubkey)

      const getSwarmEarningsSummary: MeshServiceApi["getSwarmEarningsSummary"] = (accountId) =>
        Effect.gen(function*() {
          const clean = accountId.trim()
          if (clean.length === 0) {
            return yield* Effect.fail(
              new MeshServiceError("accountId is required.", 400, "invalid_input")
            )
          }
          return yield* swarmSettler.getAccountEarningsSummary(clean)
        })

      const mapStorageErr =
        (op: string) =>
        (err: unknown): MeshServiceError =>
          new MeshServiceError(
            `Mesh persistence failed during ${op}: ${err instanceof Error ? err.message : String(err)}`,
            503,
            "storage_error"
          )

      const listAccountHostsSafe = (
        accountId: string
      ): Effect.Effect<ReadonlyArray<DesktopHostPresence>> =>
        deps.desktopHostHub.listHosts(accountId).pipe(
          Effect.map((res) => res.hosts),
          Effect.orElseSucceed(() => [] as ReadonlyArray<DesktopHostPresence>)
        )

      const upsertSwarmPylon: MeshServiceApi["upsertSwarmPylon"] = (pylon, opts) =>
        writeLock.withPermits(1)(
          Effect.gen(function*() {
            const nowMs = yield* Clock.currentTimeMillis
            const cur = yield* Ref.get(stateRef)
            const nextPylons = new Map(cur.swarmPylonsById)
            const prevEntry = cur.swarmPylonsById.get(pylon.pylonId)
            const existingAffinity = cur.cacheAffinityByPeerId.get(pylon.pylonId)
            const merged: FleetPylonSwarmCandidate =
              pylon.signedCacheAffinity === undefined && existingAffinity !== undefined
                ? { ...pylon, signedCacheAffinity: existingAffinity }
                : pylon
            const effectiveOwner = opts?.ownerAccountId ?? prevEntry?.ownerAccountId
            nextPylons.set(pylon.pylonId, {
              candidate: merged,
              ...(effectiveOwner !== undefined ? { ownerAccountId: effectiveOwner } : {})
            })
            yield* Ref.set(stateRef, { ...cur, swarmPylonsById: nextPylons })
            if (convexAdmin) {
              yield* upsertSwarmPylonInConvex(convexAdmin, merged, nowMs, {
                ownerAccountId: effectiveOwner,
                beaconEventJson: opts?.beaconEventJson
              })
            }
            return merged
          })
        )

      const removeSwarmPylon: MeshServiceApi["removeSwarmPylon"] = (pylonId, opts) =>
        writeLock.withPermits(1)(
          Effect.gen(function*() {
            const callerId = opts?.callerAccountId?.trim()
            if (convexAdmin) {
              const res = yield* removeSwarmPylonInConvex(convexAdmin, pylonId, callerId)
              if (!res.ok && res.code === "forbidden") {
                return yield* Effect.fail(
                  new MeshServiceError("Forbidden: Pylon belongs to another account.", 403, "forbidden")
                )
              }
              const cur = yield* Ref.get(stateRef)
              const localEntry = cur.swarmPylonsById.get(pylonId)
              if (localEntry && callerId && localEntry.ownerAccountId && localEntry.ownerAccountId !== callerId) {
                return yield* Effect.fail(
                  new MeshServiceError("Forbidden: Pylon belongs to another account.", 403, "forbidden")
                )
              }
              if (localEntry) {
                const nextPylons = new Map(cur.swarmPylonsById)
                nextPylons.delete(pylonId)
                const nextAffinity = new Map(cur.cacheAffinityByPeerId)
                nextAffinity.delete(pylonId)
                yield* Ref.set(stateRef, { ...cur, swarmPylonsById: nextPylons, cacheAffinityByPeerId: nextAffinity })
              }
              return res.removed || Boolean(localEntry)
            }
            const cur = yield* Ref.get(stateRef)
            const localEntry = cur.swarmPylonsById.get(pylonId)
            if (!localEntry) return false
            if (callerId && localEntry.ownerAccountId && localEntry.ownerAccountId !== callerId) {
              return yield* Effect.fail(
                new MeshServiceError("Forbidden: Pylon belongs to another account.", 403, "forbidden")
              )
            }
            const nextPylons = new Map(cur.swarmPylonsById)
            nextPylons.delete(pylonId)
            const nextAffinity = new Map(cur.cacheAffinityByPeerId)
            nextAffinity.delete(pylonId)
            yield* Ref.set(stateRef, { ...cur, swarmPylonsById: nextPylons, cacheAffinityByPeerId: nextAffinity })
            return true
          })
        )

      const recordSwarmCacheAffinity: MeshServiceApi["recordSwarmCacheAffinity"] = (hint) =>
        writeLock.withPermits(1)(
          Effect.gen(function*() {
            const nowMs = yield* Clock.currentTimeMillis
            if (convexAdmin) {
              if (!(yield* recordSwarmCacheAffinityInConvex(convexAdmin, hint, nowMs))) return false
            } else {
              const cur0 = yield* Ref.get(stateRef)
              const prev = cur0.cacheAffinityByPeerId.get(hint.peerId)
              if (!admitSignedCacheAffinity({ hint, nowMs, prevSeq: prev?.seq })) return false
            }
            const cur = yield* Ref.get(stateRef)
            const nextAffinity = new Map(cur.cacheAffinityByPeerId)
            nextAffinity.set(hint.peerId, hint)
            const nextPylons = new Map(cur.swarmPylonsById)
            const existingPylon = nextPylons.get(hint.peerId)
            if (existingPylon) {
              nextPylons.set(hint.peerId, {
                ...existingPylon,
                candidate: { ...existingPylon.candidate, signedCacheAffinity: hint }
              })
            }
            yield* Ref.set(stateRef, { ...cur, swarmPylonsById: nextPylons, cacheAffinityByPeerId: nextAffinity })
            return true
          })
        )

      const listRoutingCandidates: MeshServiceApi["listRoutingCandidates"] = (accountId, opts) =>
        Effect.gen(function*() {
          const nowMs = yield* Clock.currentTimeMillis
          const state = yield* Ref.get(stateRef)

          let ownedNodes: Array<FleetOwnedNodeCandidate> = []
          const cleanAccount = (accountId ?? "").trim()
          if (cleanAccount.length > 0) {
            const accountHosts = yield* listAccountHostsSafe(cleanAccount)
            const hostedCloud = opts?.hostedCloud ?? effectiveFleetEnv["VERCEL"] === "1"
            ownedNodes = [
              ...projectOwnedHostCandidates(accountHosts, cleanAccount, { hostedCloud, nowMs })
            ]

            const targetId = opts?.targetPrivateHostId?.trim() ?? ""
            if (targetId.length > 0 && deps.desktopHostHub.listAllHostsSnapshot) {
              const allSnapshot = yield* deps.desktopHostHub
                .listAllHostsSnapshot()
                .pipe(Effect.orElseSucceed(() => []))
              for (const entry of allSnapshot) {
                if (
                  entry.accountId !== cleanAccount &&
                  (entry.host.id === targetId || `owned:${entry.host.id}` === targetId)
                ) {
                  ownedNodes.push({
                    id: `owned:${entry.host.id}`,
                    accountId: entry.accountId,
                    label: entry.host.label || entry.host.id,
                    endpointUrl:
                      entry.host.tailnet?.httpsServeUrl ??
                      `http://${entry.host.tailnet?.ipv4 ?? "127.0.0.1"}:${entry.host.tailnet?.inferPort ?? 47110}`,
                    healthy: entry.host.online,
                    ownerAllowlisted: false,
                    maxCtxTokens: 32_768
                  })
                }
              }
            }
          }

          const mergedEntries = new Map<string, StoredSwarmPylonEntry>(state.swarmPylonsById)
          if (convexAdmin) {
            const persisted = yield* listActiveSwarmPylonsFromConvex(convexAdmin, nowMs)
            for (const item of persisted) mergedEntries.set(item.candidate.pylonId, item)
          }
          if (deps.nostrPublisher) {
            const relayBeacons = yield* deps.nostrPublisher
              .fetchActivePylonBeacons({ timeoutMs: 1_500 })
              .pipe(Effect.orElseSucceed(() => []))
            for (const b of relayBeacons) {
              if (!mergedEntries.has(b.pylonId)) mergedEntries.set(b.pylonId, { candidate: b })
            }
          }

          const swarmPylons: Array<FleetPylonSwarmCandidate> = []
          for (const entry of mergedEntries.values()) {
            let xpLevel = entry.candidate.pylonXpLevel
            let strikes = entry.candidate.strikes
            const repKey = (
              entry.candidate.pylonPubkey ??
              (/^[0-9a-f]{64}$/i.test(entry.candidate.pylonId) ? entry.candidate.pylonId : "")
            )
              .trim()
              .toLowerCase()
            if (repKey.length === 64) {
              const rep = yield* deps.swarmXp
                .getPylonRouterReputation(repKey, nowMs)
                .pipe(Effect.orElseSucceed(() => null))
              if (rep !== null) {
                strikes = Math.max(strikes, rep.strikes)
                xpLevel = Math.max(xpLevel, rep.pylonXpLevel)
              }
            }
            if (entry.ownerAccountId && entry.ownerAccountId.trim().length > 0) {
              const xpStatus = yield* deps.swarmXp
                .getAccountStatus(entry.ownerAccountId)
                .pipe(Effect.orElseSucceed(() => null))
              if (xpStatus !== null) {
                const derivedLevel = Math.max(1, Math.floor((xpStatus.pylonXp ?? 0) / 250) + 1)
                if (derivedLevel > xpLevel) xpLevel = derivedLevel
              }
            }
            const rawHint =
              state.cacheAffinityByPeerId.get(entry.candidate.pylonId) ??
              entry.candidate.signedCacheAffinity
            const validHint =
              rawHint !== undefined && admitSignedCacheAffinity({ hint: rawHint, nowMs })
                ? rawHint
                : undefined
            const { signedCacheAffinity: _dropped, ...restCandidate } = entry.candidate
            swarmPylons.push({
              ...restCandidate,
              pylonXpLevel: xpLevel,
              strikes,
              ...(validHint !== undefined ? { signedCacheAffinity: validHint } : {})
            })
          }

          return { ownedNodes, swarmPylons }
        })

      const resolveSwarmSettlementParticipants: NonNullable<
        MeshServiceApi["resolveSwarmSettlementParticipants"]
      > = (input) =>
        Effect.gen(function*() {
          const nowMs = yield* Clock.currentTimeMillis
          const state = yield* Ref.get(stateRef)
          let operatorAccountId: string | null = null
          const cleanPylonId = (input.pylonId ?? "").trim()
          const cleanPubkey = (input.pylonPubkey ?? "").trim().toLowerCase()

          if (cleanPylonId.length > 0) {
            const local = state.swarmPylonsById.get(cleanPylonId)
            if (local?.ownerAccountId) operatorAccountId = local.ownerAccountId
          }
          if (operatorAccountId === null && convexAdmin) {
            const persisted = yield* listActiveSwarmPylonsFromConvex(convexAdmin, nowMs)
            const matched = persisted.find(
              (p) =>
                (cleanPylonId.length > 0 && p.candidate.pylonId === cleanPylonId) ||
                (cleanPubkey.length > 0 && p.candidate.pylonPubkey?.toLowerCase() === cleanPubkey)
            )
            if (matched?.ownerAccountId) operatorAccountId = matched.ownerAccountId
          }
          if (operatorAccountId === null && cleanPubkey.length === 64 && deps.swarmXp.resolveAccountIdByPubkey) {
            operatorAccountId = yield* deps.swarmXp
              .resolveAccountIdByPubkey(cleanPubkey)
              .pipe(Effect.orElseSucceed(() => null))
          }

          let loraAuthorAccountId: string | null = null
          let loraRoyaltyBps = 0
          const cleanLoraSha = (input.loraSha256 ?? "").trim().toLowerCase()
          const cleanLoraId = (input.loraId ?? "").trim()
          if (cleanLoraSha.length > 0 || cleanLoraId.length > 0) {
            for (const job of state.forgeJobsById.values()) {
              if (
                (cleanLoraSha.length > 0 && job.adapterSha256?.toLowerCase() === cleanLoraSha) ||
                (cleanLoraId.length > 0 && (job.jobId === cleanLoraId || `ckpt:${job.jobId}` === cleanLoraId))
              ) {
                loraAuthorAccountId = job.accountId
                loraRoyaltyBps = 1_000
                break
              }
            }
            if (loraAuthorAccountId === null && convexAdmin && cleanLoraId.length > 0) {
              const rawJobId = cleanLoraId.startsWith("ckpt:") ? cleanLoraId.slice(5) : cleanLoraId
              const jobDoc = yield* convexAdmin
                .query<{ readonly accountId: string } | null>("mesh:getForgeJobByIdInternal", { jobId: rawJobId })
                .pipe(Effect.orElseSucceed(() => null))
              if (jobDoc?.accountId) {
                loraAuthorAccountId = jobDoc.accountId
                loraRoyaltyBps = 1_000
              }
            }
            if (loraAuthorAccountId === null && deps.surgeryMarketplace) {
              const catalog = yield* deps.surgeryMarketplace.listCatalog().pipe(Effect.orElseSucceed(() => []))
              const foundPkg = catalog.find(
                (pkg) =>
                  (cleanLoraSha.length > 0 && pkg.manifest.adapter_sha256.toLowerCase() === cleanLoraSha) ||
                  (cleanLoraId.length > 0 && pkg.packageId === cleanLoraId)
              )
              if (foundPkg?.ownerAccountId) {
                loraAuthorAccountId = foundPkg.ownerAccountId
                loraRoyaltyBps = 1_000
              }
            }
          }

          return { operatorAccountId, loraAuthorAccountId, loraRoyaltyBps }
        })

      const getEarnPreferences: MeshServiceApi["getEarnPreferences"] = (accountId) =>
        Effect.gen(function*() {
          const nowMs = yield* Clock.currentTimeMillis
          if (convexAdmin) {
            const doc = yield* convexAdmin
              .query<StoredMeshEarnPreferencesDoc | null>("mesh:getEarnPreferencesInternal", {
                accountId
              })
              .pipe(Effect.mapError(mapStorageErr("getEarnPreferences")))
            if (doc !== null) {
              return {
                enabled: doc.enabled,
                mode: doc.mode,
                classes: { ...doc.classes },
                updatedAtMs: doc.updatedAtMs
              }
            }
            return defaultPreferences(nowMs)
          }
          const state = yield* Ref.get(stateRef)
          return state.preferencesByAccount.get(accountId) ?? defaultPreferences(nowMs)
        })

      const updateEarnPreferences: MeshServiceApi["updateEarnPreferences"] = (accountId, patch) =>
        Effect.gen(function*() {
          const nowMs = yield* Clock.currentTimeMillis
          const current = yield* getEarnPreferences(accountId)
          const nextPrefs: MeshEarnPreferences = {
            enabled: patch.enabled ?? current.enabled,
            mode: patch.mode ?? current.mode,
            classes: {
              pirate: patch.classes?.pirate ?? current.classes.pirate,
              pylon: patch.classes?.pylon ?? current.classes.pylon,
              wizard: patch.classes?.wizard ?? current.classes.wizard,
              rogue: patch.classes?.rogue ?? current.classes.rogue,
              builder: patch.classes?.builder ?? current.classes.builder
            },
            updatedAtMs: nowMs
          }

          if (convexAdmin) {
            yield* convexAdmin
              .mutation<StoredMeshEarnPreferencesDoc>("mesh:upsertEarnPreferencesInternal", {
                accountId,
                enabled: nextPrefs.enabled,
                mode: nextPrefs.mode,
                classes: nextPrefs.classes,
                updatedAtMs: nextPrefs.updatedAtMs
              })
              .pipe(Effect.mapError(mapStorageErr("updateEarnPreferences")))
          } else {
            yield* writeLock.withPermits(1)(
              Ref.update(stateRef, (cur) => {
                const nextMap = new Map(cur.preferencesByAccount)
                nextMap.set(accountId, nextPrefs)
                return { ...cur, preferencesByAccount: nextMap }
              })
            )
          }

          const hosts = yield* listAccountHostsSafe(accountId)
          const onlineHosts = hosts.filter((h) => h.online)
          const syncedHostIds: Array<string> = []
          const controlAction =
            nextPrefs.enabled && nextPrefs.mode !== "only_me" ? "resume" : "drain"

          for (const host of onlineHosts) {
            const dispatched = yield* deps.desktopHostHub
              .dispatchControlCommand(accountId, host.id, accountId, {
                action: controlAction,
                manifest: { kind: "mesh_earn_preferences", preferences: nextPrefs },
                reason: "mesh_earn_preferences_sync",
                waitMs: 0
              })
              .pipe(
                Effect.map(() => true),
                Effect.orElseSucceed(() => false)
              )
            if (dispatched) syncedHostIds.push(host.id)
          }

          return { ok: true, preferences: nextPrefs, syncedHostIds }
        })

      const listApiKeys: MeshServiceApi["listApiKeys"] = (accountId) =>
        Effect.gen(function*() {
          if (convexAdmin) {
            const rows = yield* convexAdmin
              .query<ReadonlyArray<StoredMeshApiKey>>("mesh:listApiKeysByAccountInternal", {
                accountId
              })
              .pipe(Effect.mapError(mapStorageErr("listApiKeys")))
            return rows.map(toApiKeySummary)
          }
          const state = yield* Ref.get(stateRef)
          return Array.from(state.apiKeysById.values())
            .filter((k) => k.accountId === accountId)
            .sort((a, b) => b.createdAtMs - a.createdAtMs)
            .map(toApiKeySummary)
        })

      const listForgeJobs: MeshServiceApi["listForgeJobs"] = (accountId, opts) =>
        Effect.gen(function*() {
          if (convexAdmin) {
            const rows = yield* convexAdmin
              .query<ReadonlyArray<MeshForgeJob>>("mesh:listForgeJobsByAccountInternal", {
                accountId,
                ...(opts?.status !== undefined ? { status: opts.status } : {})
              })
              .pipe(Effect.mapError(mapStorageErr("listForgeJobs")))
            return rows.map(toForgeJob)
          }
          const state = yield* Ref.get(stateRef)
          const all = Array.from(state.forgeJobsById.values()).filter(
            (job) => job.accountId === accountId
          )
          const filtered =
            opts?.status !== undefined ? all.filter((j) => j.status === opts.status) : all
          return filtered.sort((a, b) => b.createdAtMs - a.createdAtMs).map(toForgeJob)
        })

      const getEarnStatus: MeshServiceApi["getEarnStatus"] = (accountId) =>
        Effect.gen(function*() {
          const nowMs = yield* Clock.currentTimeMillis
          const [preferences, xpStatus, creditSummary, ledgerPage, hosts, forgeJobs, swarmEarnings] =
            yield* Effect.all([
              getEarnPreferences(accountId),
              deps.swarmXp.getAccountStatus(accountId).pipe(
                Effect.mapError(
                  (err) =>
                    new MeshServiceError(
                      `Failed to load Swarm XP status: ${err.message}`,
                      err.status,
                      "storage_error"
                    )
                )
              ),
              deps.creditLedger.getAccountSummary(accountId, nowMs),
              deps.creditLedger.listLedgerEntries(accountId, { limit: 25 }),
              listAccountHostsSafe(accountId),
              listForgeJobs(accountId),
              swarmSettler.getAccountEarningsSummary(accountId)
            ])

          const hostPostures = hosts.map(toHostPosture)
          const onlineHostsCount = hostPostures.filter((h) => h.online).length
          const totalSeededCount = hostPostures.reduce((acc, h) => acc + h.seededCount, 0)
          const pirateXp = xpStatus.pirateXp ?? xpStatus.totalXp
          const pylonXp = xpStatus.pylonXp ?? 0
          const wizardCount = forgeJobs.length

          const pylonMetric =
            swarmEarnings.workerEarnedMicros > 0
              ? `${swarmEarnings.workerEarnedFormatted} earned`
              : onlineHostsCount > 0
                ? `${onlineHostsCount} online host${onlineHostsCount === 1 ? "" : "s"}`
                : `${xpStatus.pylonAwardsCount ?? 0} verified receipts`
          const wizardMetric =
            swarmEarnings.loraAuthorEarnedMicros > 0
              ? `${swarmEarnings.loraAuthorEarnedFormatted} royalties`
              : `${wizardCount} Forge job${wizardCount === 1 ? "" : "s"}`
          const rogueMetric =
            swarmEarnings.validatorEarnedMicros > 0
              ? `${swarmEarnings.validatorEarnedFormatted} audits`
              : preferences.classes.rogue
                ? "Sandboxed audit active"
                : "Opt-in paused"

          const classes: ReadonlyArray<MeshEarnClassSummary> = [
            { id: "pirate", label: "Pirate", level: Math.max(1, Math.floor(pirateXp / 250) + 1), xp: pirateXp, metric: totalSeededCount > 0 ? `${totalSeededCount} models seeded` : `${xpStatus.quests.length} quests tracked`, enabled: preferences.classes.pirate },
            { id: "pylon", label: "Pylon", level: Math.max(1, Math.floor(pylonXp / 250) + 1), xp: pylonXp, metric: pylonMetric, enabled: preferences.classes.pylon },
            { id: "wizard", label: "Wizard", level: Math.max(1, Math.floor(wizardCount / 2) + 1), xp: wizardCount * 100, metric: wizardMetric, enabled: preferences.classes.wizard },
            { id: "rogue", label: "Rogue", level: 1, xp: 0, metric: rogueMetric, enabled: preferences.classes.rogue },
            { id: "builder", label: "Builder", level: 1, xp: 0, metric: "Reproducible builds", enabled: preferences.classes.builder }
          ]

          const activity: Array<MeshActivityItem> = []
          for (const grant of xpStatus.grants) {
            activity.push({ id: `grant:${grant.grantId}`, kind: "credit_grant", title: "Swarm XP credit grant", summary: grant.reason, atMs: grant.grantedAtMs, state: grant.revoked ? "failed" : "done", amountCents: microsToCents(grant.amountMicros), xpDelta: null, receipt: grant.grantId })
          }
          for (const entry of ledgerPage.entries) {
            const isCredit = entry.deltaMicros >= 0
            const title = isCredit
              ? entry.reason.startsWith("swarm_worker_")
                ? "Swarm operator payout"
                : entry.reason.startsWith("swarm_validator_")
                  ? "Swarm validator payout"
                  : entry.reason.startsWith("swarm_lora_author_")
                    ? "LoRA author royalty"
                    : entry.reason.startsWith("swarm_coordinator_")
                      ? "Swarm coordinator payout"
                      : "Credit added"
              : entry.reason.startsWith("swarm_")
                ? `Swarm inference (${entry.model ?? "mesh"})`
                : `Inference metered (${entry.model ?? "mesh"})`
            activity.push({ id: `ledger:${entry.entryId}`, kind: isCredit ? "credit_grant" : "credit_debit", title, summary: entry.reason, atMs: entry.createdAtMs, state: "done", amountCents: Math.round(entry.deltaMicros / 10_000), xpDelta: null, receipt: entry.entryId })
          }
          for (const job of forgeJobs.slice(0, 10)) {
            const jobState = job.status === "done" ? "done" : job.status === "failed" ? "failed" : job.status === "running" ? "running" : "waiting"
            activity.push({ id: `forge:${job.jobId}`, kind: "forge_job", title: `Forge ${job.name}`, summary: `${job.baseModel} · ${job.mode}`, atMs: job.updatedAtMs, state: jobState, amountCents: null, xpDelta: null, receipt: job.adapterSha256 ?? job.jobId })
          }
          activity.sort((a, b) => b.atMs - a.atMs)

          const earning = preferences.enabled && preferences.mode !== "only_me"
          return {
            accountId,
            preferences,
            earning,
            overallLevel: xpStatus.level,
            totalXp: xpStatus.totalXp,
            weeklyXp: xpStatus.weeklyXp,
            progressRatio: xpStatus.progressRatio,
            balanceUsdMicros: creditSummary.balanceUsdMicros,
            balanceCents: microsToCents(creditSummary.balanceUsdMicros),
            balanceFormatted: formatUsdCredits(creditSummary.balanceUsdMicros),
            claimableRewardMicros: xpStatus.claimableRewardMicros,
            claimableCents: microsToCents(xpStatus.claimableRewardMicros),
            monthlyEarnedMicros: xpStatus.monthlyEarnedMicros,
            monthlyCapMicros: xpStatus.monthlyCapMicros,
            verifiedAwardsCount: xpStatus.verifiedAwardsCount,
            linkedSeederCount: xpStatus.linkedSeederPubkeys.length,
            pairedHostsCount: hostPostures.length,
            onlineHostsCount,
            hosts: hostPostures,
            classes,
            activity: activity.slice(0, 30)
          }
        })

      const getOverview: MeshServiceApi["getOverview"] = (accountId) =>
        Effect.gen(function*() {
          const nowMs = yield* Clock.currentTimeMillis
          const snapshotHosts = deps.desktopHostHub.listAllHostsSnapshot
            ? yield* deps.desktopHostHub.listAllHostsSnapshot().pipe(Effect.orElseSucceed(() => []))
            : []
          const state = yield* Ref.get(stateRef)
          const liveSwarmOnline = Array.from(state.swarmPylonsById.values()).filter(
            (e) => e.candidate.healthy && e.candidate.strikes === 0
          ).length
          const globalOnlineDesktopHosts = snapshotHosts.filter((entry) => entry.host.online).length
          const onlineHostedPylons =
            cloudFleetBackends.filter((p) => p.status === "online").length + liveSwarmOnline
          const seededModels = PIRATEFACE_PINNED_CATALOG.length + state.publishedAdaptersByJobId.size

          let accountSummary: MeshAccountOverviewSummary | null = null
          if (accountId !== null && accountId.trim().length > 0) {
            const [earnStatus, apiKeys, forgeJobs] = yield* Effect.all([
              getEarnStatus(accountId),
              listApiKeys(accountId),
              listForgeJobs(accountId)
            ])
            accountSummary = {
              accountId,
              balanceUsdMicros: earnStatus.balanceUsdMicros,
              balanceCents: earnStatus.balanceCents,
              balanceFormatted: earnStatus.balanceFormatted,
              claimableRewardMicros: earnStatus.claimableRewardMicros,
              claimableCents: earnStatus.claimableCents,
              earning: earnStatus.earning,
              overallLevel: earnStatus.overallLevel,
              totalXp: earnStatus.totalXp,
              pairedHostsCount: earnStatus.pairedHostsCount,
              onlineHostsCount: earnStatus.onlineHostsCount,
              activeApiKeysCount: apiKeys.filter((k) => k.revokedAtMs === null).length,
              activeForgeJobsCount: forgeJobs.filter(
                (j) => j.status === "queued" || j.status === "running"
              ).length
            }
          }

          return {
            authenticated: accountSummary !== null,
            onlineNodes: onlineHostedPylons + globalOnlineDesktopHosts,
            hostedPylons: onlineHostedPylons,
            seededModels,
            supportedModels: [...MESH_SUPPORTED_MODELS],
            account: accountSummary,
            updatedAtMs: nowMs
          }
        })

      const getTopology: MeshServiceApi["getTopology"] = (accountId) =>
        Effect.gen(function*() {
          const nowMs = yield* Clock.currentTimeMillis
          const [hosts, state] = yield* Effect.all([
            listAccountHostsSafe(accountId),
            Ref.get(stateRef)
          ])
          const hostPostures = hosts.map(toHostPosture)

          const seedingBtmhs = new Set<string>()
          const extraHostSeedersByBtmh = new Map<string, number>()
          for (const host of hosts) {
            for (const torrent of host.swarmSummary?.torrents ?? []) {
              const btmh = torrent.btmh?.trim().toLowerCase()
              if (btmh && torrent.state === "seeding") {
                seedingBtmhs.add(btmh)
                extraHostSeedersByBtmh.set(btmh, (extraHostSeedersByBtmh.get(btmh) ?? 0) + 1)
              }
            }
          }

          const combinedCatalog: ReadonlyArray<PirateFaceCatalogEntry> = [
            ...PIRATEFACE_PINNED_CATALOG,
            ...Array.from(state.publishedAdaptersByJobId.values())
          ]

          const swarmModels: ReadonlyArray<MeshSwarmModel> = combinedCatalog.map((entry) => {
            const lowerBtmh = entry.btmh.toLowerCase()
            const hostExtra = extraHostSeedersByBtmh.get(lowerBtmh) ?? 0
            return {
              id: entry.id,
              name: entry.name,
              category: entry.category,
              btmh: entry.btmh,
              sizeLabel: formatByteSize(entry.expectedBytes),
              expectedBytes: entry.expectedBytes,
              seeders: entry.seeders + hostExtra,
              seeding: seedingBtmhs.has(lowerBtmh)
            }
          })

          const categoryMeta: ReadonlyArray<{
            readonly id: PirateFaceCatalogEntry["category"]
            readonly label: string
          }> = [
            { id: "reasoning", label: "Reasoning" },
            { id: "coding", label: "Coding" },
            { id: "voice", label: "Voice & Audio" },
            { id: "adapters", label: "Surgical LoRAs" }
          ]
          const swarmCategories: ReadonlyArray<MeshSwarmCategory> = categoryMeta.map((cat) => {
            const matching = swarmModels.filter((m) => m.category === cat.id)
            return {
              id: cat.id,
              label: cat.label,
              modelsCount: matching.length,
              activeSeeders: matching.reduce((acc, m) => acc + m.seeders, 0),
              verifiedBep52: true
            }
          })

          const dynamicHostedPylons: Array<MeshHostedPylon> = [...cloudFleetBackends]
          for (const entry of state.swarmPylonsById.values()) {
            const p = entry.candidate
            dynamicHostedPylons.push({
              pylonId: p.pylonId,
              label: p.label ?? p.pylonId,
              region: p.region,
              hardware: `NIP-PYLON AtLevel ${p.atLevel} (Plane 3)`,
              privacyTier: atLevelToMeshTier(p.atLevel),
              plane: 3,
              status: !p.healthy || p.strikes > 0 ? "offline" : "online",
              models: ["psionic-qwen4", "mesh-moa"]
            })
          }

          const nodes: Array<MeshTopologyNode> = [
            {
              id: "mesh-hub",
              label: "Model Mesh",
              ring: "current",
              kind: "thing",
              group: "hub",
              stateLabel: "Active 4-plane oa-fleet-router",
              role: "hub",
              online: true,
              privacyTier: "private"
            }
          ]
          const edges: Array<MeshTopologyEdge> = []

          for (const pylon of dynamicHostedPylons) {
            const nodeId = `pylon:${pylon.pylonId}`
            const plane = pylon.plane ?? 2
            const group =
              plane === 1
                ? "plane_1_cloud_tee"
                : plane === 2
                  ? "plane_2_cloud_tpu"
                  : "plane_3_pylon_swarm"
            nodes.push({
              id: nodeId,
              label: pylon.label,
              ring: pylon.status === "online" ? "ok" : "warn",
              kind: "agent",
              group,
              stateLabel: `Plane ${plane} · ${pylon.status} (${pylon.region})`,
              role: "hosted_pylon",
              online: pylon.status === "online",
              plane,
              hardware: pylon.hardware,
              privacyTier: pylon.privacyTier,
              region: pylon.region
            })
            edges.push({ from: "mesh-hub", to: nodeId })
          }
          for (const posture of hostPostures) {
            const nodeId = `host:${posture.hostId}`
            nodes.push({
              id: nodeId,
              label: posture.label,
              ring: posture.online ? "working" : "idle",
              kind: "thing",
              group: "plane_0_owned",
              stateLabel: posture.online ? "Plane 0 · Online workstation" : "Plane 0 · Offline workstation",
              role: "desktop_host",
              online: posture.online,
              plane: 0,
              hardware: posture.hardware,
              privacyTier: "hardened-os",
              seededCount: posture.seededCount,
              hostId: posture.hostId
            })
            edges.push({ from: "mesh-hub", to: nodeId })
          }
          for (const cat of swarmCategories) {
            const nodeId = `swarm:${cat.id}`
            nodes.push({
              id: nodeId,
              label: cat.label,
              ring: cat.activeSeeders > 0 ? "info" : "idle",
              kind: "thing",
              group: "pirateface_swarm",
              stateLabel: `${cat.modelsCount} models · ${cat.activeSeeders} seeders`,
              role: "swarm_category",
              online: cat.activeSeeders > 0,
              seededCount: cat.modelsCount
            })
            edges.push({ from: "mesh-hub", to: nodeId })
          }

          const plane1Pylons = dynamicHostedPylons.filter((p) => p.plane === 1)
          const plane2Pylons = dynamicHostedPylons.filter((p) => p.plane === 2)
          const plane3Pylons = dynamicHostedPylons.filter((p) => p.plane === 3)
          const fleets: ReadonlyArray<MeshFleetSummary> = [
            {
              fleetId: "fleet-plane-0-owned",
              name: "Plane 0 · Paired Devices",
              mode: "paired_workstations",
              hostIds: hostPostures.map((h) => h.hostId),
              onlineHosts: hostPostures.filter((h) => h.online).length,
              totalHosts: hostPostures.length,
              airGapped: false
            },
            {
              fleetId: "fleet-plane-1-tee",
              name: "Plane 1 · Confidential GPU TEE",
              mode: "hosted_mesh",
              hostIds: plane1Pylons.map((p) => p.pylonId),
              onlineHosts: plane1Pylons.filter((p) => p.status === "online").length,
              totalHosts: plane1Pylons.length,
              airGapped: false
            },
            {
              fleetId: "fleet-plane-2-tpu",
              name: "Plane 2 · Cloud TPU Fleet",
              mode: "hosted_mesh",
              hostIds: plane2Pylons.map((p) => p.pylonId),
              onlineHosts: plane2Pylons.filter((p) => p.status === "online").length,
              totalHosts: plane2Pylons.length,
              airGapped: false
            },
            {
              fleetId: "fleet-plane-3-swarm",
              name: "Plane 3 · Community Pylons",
              mode: "hosted_mesh",
              hostIds: plane3Pylons.map((p) => p.pylonId),
              onlineHosts: plane3Pylons.filter((p) => p.status === "online").length,
              totalHosts: plane3Pylons.length,
              airGapped: false
            }
          ]

          return {
            accountId,
            nodes,
            edges,
            hosts: hostPostures,
            hostedPylons: dynamicHostedPylons,
            swarmCategories,
            swarmModels,
            fleets,
            updatedAtMs: nowMs
          }
        })

      const createForgeJob: MeshServiceApi["createForgeJob"] = (accountId, input) =>
        Effect.gen(function*() {
          const nowMs = yield* Clock.currentTimeMillis
          const name = input.name.trim()
          const baseModel = input.baseModel.trim()
          if (name.length === 0 || name.length > 96) {
            return yield* Effect.fail(
              new MeshServiceError("Job name must be 1–96 characters.", 400, "invalid_input")
            )
          }
          if (baseModel.length === 0 || baseModel.length > 128) {
            return yield* Effect.fail(
              new MeshServiceError("baseModel must be 1–128 characters.", 400, "invalid_input")
            )
          }
          const rawEpochs = input.epochs ?? 3
          if (!Number.isFinite(rawEpochs) || rawEpochs < 1 || rawEpochs > 20) {
            return yield* Effect.fail(
              new MeshServiceError("epochs must be between 1 and 20.", 400, "invalid_input")
            )
          }
          const epochs = Math.trunc(rawEpochs)
          const jobId = `forge_${crypto.randomBytes(8).toString("hex")}`
          const manifestName =
            input.manifestName && input.manifestName.trim().length > 0
              ? input.manifestName.trim().slice(0, 128)
              : input.mode === "surgical_lora"
                ? `${name}.surgery.json`
                : `${name}.dataset.jsonl`

          let trainedTokens = 0
          let surgeryJobId: string | null = null
          const events: Array<MeshForgeJobEvent> = [
            {
              atMs: nowMs,
              stage: "validate",
              summary: `Validated ${input.mode} specification for ${baseModel}`,
              state: "done"
            }
          ]

          if (input.mode === "jsonl_finetune") {
            const rawDataset = (input.datasetJsonl ?? "").trim()
            if (rawDataset.length > 0) {
              const lines = rawDataset
                .split("\n")
                .map((l) => l.trim())
                .filter((l) => l.length > 0)
              for (let i = 0; i < Math.min(lines.length, 500); i++) {
                const parsed = yield* Effect.try({
                  try: () => JSON.parse(lines[i]!) as unknown,
                  catch: () =>
                    new MeshServiceError(
                      `datasetJsonl line ${i + 1} is not valid JSON.`,
                      400,
                      "invalid_input"
                    )
                })
                if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
                  return yield* Effect.fail(
                    new MeshServiceError(
                      `datasetJsonl line ${i + 1} must be a JSON object.`,
                      400,
                      "invalid_input"
                    )
                  )
                }
              }
              const est = estimateJsonlTokens(rawDataset)
              trainedTokens = est.tokens
              events.push({
                atMs: nowMs,
                stage: "dataset_ingest",
                summary: `Validated ${est.lines} JSONL training record${est.lines === 1 ? "" : "s"} (~${est.tokens} tokens)`,
                state: "done"
              })
            }
            events.push({
              atMs: nowMs,
              stage: "queue_worker",
              summary: "Queued JSONL fine-tune job on Mesh Forge workers",
              state: "running"
            })
          } else {
            if (deps.surgeryMarketplace) {
              const rolePubkeys = deps.surgeryMarketplace.getDefaultRolePubkeys()
              const normalizedBaseSha =
                normalizeSha256Hex(input.baseModelSha256) ??
                sha256Hex(`openagents:base_model:${baseModel}`)
              const rubricSha = sha256Hex(
                `openagents:surgery_rubric:${name}:${input.targetBehavior ?? "default"}`
              )
              const evalSuiteSha = sha256Hex(`openagents:surgery_eval:${baseModel}:${name}`)
              const spec: SurgeryJobSpec = {
                job_id: jobId,
                base_model_sha256: normalizedBaseSha,
                model_family: baseModel,
                objective_profile: SURGERY_DEFAULT_OBJECTIVE_PROFILE,
                target_allowlist: SURGERY_DEFAULT_TARGET_ALLOWLIST,
                var_keep: 0.85,
                max_rank: 32,
                max_rel_delta: SURGERY_DEFAULT_MAX_REL_DELTA,
                max_kl_nats: SURGERY_GATE3_DEFAULT_MAX_KL_NATS,
                rubric_sha256: rubricSha,
                eval_suite_sha256s: [evalSuiteSha],
                reviewer_pubkeys: [rolePubkeys.checkerPubkey],
                price_msat: 0,
                deadline_unix_s: Math.floor(nowMs / 1_000) + 86_400,
                quorum_threshold: 1
              }
              const order = yield* deps.surgeryMarketplace
                .postOrder({ spec, ownerAccountId: accountId })
                .pipe(
                  Effect.mapError(
                    (err) =>
                      new MeshServiceError(
                        `Behavioral surgery order rejected: ${err.message}`,
                        err.status,
                        "invalid_input"
                      )
                  )
                )
              surgeryJobId = order.jobId
              events.push({
                atMs: nowMs,
                stage: "surgery_order",
                summary: `Published Behavioral Surgery order ${order.jobId} (NIP-MKT 3192)`,
                state: "done"
              })
            }
            events.push({
              atMs: nowMs,
              stage: "attention_lora_train",
              summary: "Awaiting Wizard pylon claim & Gate 1–6 verification",
              state: "running"
            })
          }

          const record: MeshForgeJob = {
            jobId,
            accountId,
            name,
            baseModel,
            mode: input.mode,
            status: "running",
            trainedTokens,
            epochs,
            manifestName,
            adapterSha256: null,
            surgeryJobId,
            events,
            createdAtMs: nowMs,
            updatedAtMs: nowMs
          }

          if (convexAdmin) {
            const saved = yield* convexAdmin
              .mutation<MeshForgeJob>("mesh:createForgeJobInternal", {
                jobId: record.jobId,
                accountId: record.accountId,
                name: record.name,
                baseModel: record.baseModel,
                mode: record.mode,
                status: record.status,
                trainedTokens: record.trainedTokens,
                epochs: record.epochs,
                manifestName: record.manifestName,
                adapterSha256: record.adapterSha256,
                surgeryJobId: record.surgeryJobId,
                events: record.events,
                createdAtMs: record.createdAtMs,
                updatedAtMs: record.updatedAtMs
              })
              .pipe(Effect.mapError(mapStorageErr("createForgeJob")))
            return toForgeJob(saved)
          }

          yield* writeLock.withPermits(1)(
            Ref.update(stateRef, (cur) => {
              const nextMap = new Map(cur.forgeJobsById)
              nextMap.set(record.jobId, record)
              return { ...cur, forgeJobsById: nextMap }
            })
          )
          return record
        })

      const getForgeJob: MeshServiceApi["getForgeJob"] = (accountId, jobId) =>
        Effect.gen(function*() {
          const cleanId = jobId.trim()
          if (cleanId.length === 0) {
            return yield* Effect.fail(
              new MeshServiceError("Forge job ID is required.", 400, "invalid_input")
            )
          }
          let found: MeshForgeJob | null = null
          if (convexAdmin) {
            found = yield* convexAdmin
              .query<MeshForgeJob | null>("mesh:getForgeJobByIdInternal", { jobId: cleanId })
              .pipe(Effect.mapError(mapStorageErr("getForgeJob")))
          } else {
            const state = yield* Ref.get(stateRef)
            found = state.forgeJobsById.get(cleanId) ?? null
          }
          if (found === null) {
            return yield* Effect.fail(
              new MeshServiceError(`Forge job "${cleanId}" not found.`, 404, "not_found")
            )
          }
          if (found.accountId !== accountId) {
            return yield* Effect.fail(
              new MeshServiceError("Forbidden: Forge job belongs to another account.", 403, "forbidden")
            )
          }
          return toForgeJob(found)
        })

      const createApiKey: MeshServiceApi["createApiKey"] = (accountId, input, meta) =>
        Effect.gen(function*() {
          const nowMs = yield* Clock.currentTimeMillis
          const label = input.label.trim()
          if (label.length === 0 || label.length > 80) {
            return yield* Effect.fail(
              new MeshServiceError("API key label must be 1–80 characters.", 400, "invalid_input")
            )
          }
          const minTier: MeshPrivacyTier = input.minTier ?? "auto"
          const rawScopes =
            input.scopes && input.scopes.length > 0
              ? Array.from(new Set(input.scopes))
              : [...DEFAULT_MESH_API_KEY_SCOPES]

          const expiresAtMs =
            input.expiresAtMs !== undefined
              ? input.expiresAtMs === null
                ? null
                : Number.isFinite(input.expiresAtMs) && input.expiresAtMs > nowMs
                  ? Math.trunc(input.expiresAtMs)
                  : undefined
              : undefined
          if (input.expiresAtMs !== undefined && input.expiresAtMs !== null && expiresAtMs === undefined) {
            return yield* Effect.fail(
              new MeshServiceError("API key expiration must be in the future.", 400, "invalid_input")
            )
          }
          const teamId =
            input.teamId !== undefined
              ? input.teamId === null || input.teamId.trim().length === 0
                ? null
                : input.teamId.trim()
              : undefined
          const workspaceName =
            typeof input.workspaceName === "string" && input.workspaceName.trim().length > 0
              ? input.workspaceName.trim().slice(0, 80)
              : undefined
          const createdByName =
            typeof meta?.createdByName === "string" && meta.createdByName.trim().length > 0
              ? meta.createdByName.trim().slice(0, 80)
              : undefined

          const keyId = `mkey_${crypto.randomBytes(8).toString("hex")}`
          const randomSecretHex = crypto.randomBytes(24).toString("hex")
          const secret = `${MESH_API_KEY_PREFIX}${randomSecretHex}`
          const prefix = `${MESH_API_KEY_PREFIX}${randomSecretHex.slice(0, 8)}`
          const keyHashSha256 = sha256Hex(secret)
          const rotateKeyId =
            typeof input.rotateKeyId === "string" && input.rotateKeyId.trim().length > 0
              ? input.rotateKeyId.trim()
              : undefined

          if (convexAdmin) {
            const res = yield* convexAdmin
              .mutation<{
                readonly ok: boolean
                readonly code?: string
                readonly rotatedKeyId: string | null
                readonly key: StoredMeshApiKey | null
              }>("mesh:createApiKeyInternal", {
                keyId,
                accountId,
                ...(teamId !== undefined ? { teamId } : {}),
                ...(workspaceName !== undefined ? { workspaceName } : {}),
                ...(createdByName !== undefined ? { createdByName } : {}),
                label,
                prefix,
                keyHashSha256,
                minTier,
                scopes: rawScopes,
                ...(input.whiteLabel !== undefined ? { whiteLabel: input.whiteLabel } : {}),
                ...(input.promptCacheMode !== undefined
                  ? { promptCacheMode: input.promptCacheMode }
                  : {}),
                ...(expiresAtMs !== undefined ? { expiresAtMs } : {}),
                createdAtMs: nowMs,
                ...(rotateKeyId !== undefined ? { rotateKeyId } : {})
              })
              .pipe(Effect.mapError(mapStorageErr("createApiKey")))

            if (!res.ok || res.key === null) {
              if (res.code === "forbidden") {
                return yield* Effect.fail(
                  new MeshServiceError("Cannot rotate an API key owned by another account.", 403, "forbidden")
                )
              }
              return yield* Effect.fail(
                new MeshServiceError(
                  `Key to rotate "${rotateKeyId ?? ""}" was not found.`,
                  404,
                  "rotate_key_not_found"
                )
              )
            }
            return { key: toApiKeySummary(res.key), secret, rotatedKeyId: res.rotatedKeyId }
          }

          const memOutcome = yield* writeLock.withPermits(1)(
            Effect.gen(function*() {
              const cur = yield* Ref.get(stateRef)
              let rotated: string | null = null
              const nextById = new Map(cur.apiKeysById)
              const nextByHash = new Map(cur.apiKeyIdByHash)

              if (rotateKeyId !== undefined) {
                const prior = nextById.get(rotateKeyId)
                if (!prior) {
                  return yield* Effect.fail(
                    new MeshServiceError(
                      `Key to rotate "${rotateKeyId}" was not found.`,
                      404,
                      "rotate_key_not_found"
                    )
                  )
                }
                if (prior.accountId !== accountId) {
                  return yield* Effect.fail(
                    new MeshServiceError(
                      "Cannot rotate an API key owned by another account.",
                      403,
                      "forbidden"
                    )
                  )
                }
                nextById.set(prior.keyId, { ...prior, revokedAtMs: prior.revokedAtMs ?? nowMs })
                rotated = prior.keyId
              }

              const created: StoredMeshApiKey = {
                keyId,
                accountId,
                ...(teamId !== undefined ? { teamId } : {}),
                ...(workspaceName !== undefined ? { workspaceName } : {}),
                ...(createdByName !== undefined ? { createdByName } : {}),
                label,
                prefix,
                keyHashSha256,
                minTier,
                scopes: rawScopes,
                ...(input.whiteLabel !== undefined ? { whiteLabel: input.whiteLabel } : {}),
                ...(input.promptCacheMode !== undefined
                  ? { promptCacheMode: input.promptCacheMode }
                  : {}),
                ...(expiresAtMs !== undefined ? { expiresAtMs } : {}),
                createdAtMs: nowMs,
                lastUsedAtMs: null,
                revokedAtMs: null
              }
              nextById.set(keyId, created)
              nextByHash.set(keyHashSha256, keyId)
              yield* Ref.set(stateRef, {
                ...cur,
                apiKeysById: nextById,
                apiKeyIdByHash: nextByHash
              })
              return { created, rotated }
            })
          )

          return {
            key: toApiKeySummary(memOutcome.created),
            secret,
            rotatedKeyId: memOutcome.rotated
          }
        })

      const updateApiKey: MeshServiceApi["updateApiKey"] = (accountId, keyId, patch) =>
        Effect.gen(function*() {
          const cleanId = keyId.trim()
          const nextLabel = patch.label !== undefined ? patch.label.trim() : undefined
          if (nextLabel !== undefined && (nextLabel.length === 0 || nextLabel.length > 80)) {
            return yield* Effect.fail(
              new MeshServiceError("API key label must be 1–80 characters.", 400, "invalid_input")
            )
          }
          if (
            nextLabel === undefined &&
            patch.minTier === undefined &&
            patch.whiteLabel === undefined &&
            patch.promptCacheMode === undefined &&
            patch.expiresAtMs === undefined
          ) {
            return yield* Effect.fail(
              new MeshServiceError(
                "Provide label, minTier, whiteLabel, promptCacheMode, or expiresAtMs to update.",
                400,
                "invalid_input"
              )
            )
          }

          if (convexAdmin) {
            const res = yield* convexAdmin
              .mutation<{
                readonly ok: boolean
                readonly code?: string
                readonly key: StoredMeshApiKey | null
              }>("mesh:updateApiKeyInternal", {
                accountId,
                keyId: cleanId,
                ...(nextLabel !== undefined ? { label: nextLabel } : {}),
                ...(patch.minTier !== undefined ? { minTier: patch.minTier } : {}),
                ...(patch.whiteLabel !== undefined ? { whiteLabel: patch.whiteLabel } : {}),
                ...(patch.promptCacheMode !== undefined
                  ? { promptCacheMode: patch.promptCacheMode }
                  : {}),
                ...(patch.expiresAtMs !== undefined ? { expiresAtMs: patch.expiresAtMs } : {})
              })
              .pipe(Effect.mapError(mapStorageErr("updateApiKey")))

            if (!res.ok || res.key === null) {
              if (res.code === "forbidden") {
                return yield* Effect.fail(
                  new MeshServiceError("Forbidden: API key belongs to another account.", 403, "forbidden")
                )
              }
              if (res.code === "key_revoked") {
                return yield* Effect.fail(
                  new MeshServiceError("Cannot update a revoked API key.", 409, "key_revoked")
                )
              }
              return yield* Effect.fail(
                new MeshServiceError(`API key "${cleanId}" not found.`, 404, "not_found")
              )
            }
            return toApiKeySummary(res.key)
          }

          const updated = yield* writeLock.withPermits(1)(
            Effect.gen(function*() {
              const cur = yield* Ref.get(stateRef)
              const existing = cur.apiKeysById.get(cleanId)
              if (!existing) {
                return yield* Effect.fail(
                  new MeshServiceError(`API key "${cleanId}" not found.`, 404, "not_found")
                )
              }
              if (existing.accountId !== accountId) {
                return yield* Effect.fail(
                  new MeshServiceError("Forbidden: API key belongs to another account.", 403, "forbidden")
                )
              }
              if (existing.revokedAtMs !== null) {
                return yield* Effect.fail(
                  new MeshServiceError("Cannot update a revoked API key.", 409, "key_revoked")
                )
              }
              const next: StoredMeshApiKey = {
                ...existing,
                ...(nextLabel !== undefined ? { label: nextLabel } : {}),
                ...(patch.minTier !== undefined ? { minTier: patch.minTier } : {}),
                ...(patch.whiteLabel !== undefined ? { whiteLabel: patch.whiteLabel } : {}),
                ...(patch.promptCacheMode !== undefined
                  ? { promptCacheMode: patch.promptCacheMode }
                  : {}),
                ...(patch.expiresAtMs !== undefined ? { expiresAtMs: patch.expiresAtMs } : {})
              }
              const nextById = new Map(cur.apiKeysById)
              nextById.set(cleanId, next)
              yield* Ref.set(stateRef, { ...cur, apiKeysById: nextById })
              return next
            })
          )
          return toApiKeySummary(updated)
        })

      const revokeApiKey: MeshServiceApi["revokeApiKey"] = (accountId, keyId) =>
        Effect.gen(function*() {
          const nowMs = yield* Clock.currentTimeMillis
          const cleanId = keyId.trim()

          if (convexAdmin) {
            const res = yield* convexAdmin
              .mutation<{
                readonly ok: boolean
                readonly code?: string
                readonly key: StoredMeshApiKey | null
              }>("mesh:revokeApiKeyInternal", {
                accountId,
                keyId: cleanId,
                revokedAtMs: nowMs
              })
              .pipe(Effect.mapError(mapStorageErr("revokeApiKey")))

            if (!res.ok || res.key === null) {
              if (res.code === "forbidden") {
                return yield* Effect.fail(
                  new MeshServiceError("Forbidden: API key belongs to another account.", 403, "forbidden")
                )
              }
              return yield* Effect.fail(
                new MeshServiceError(`API key "${cleanId}" not found.`, 404, "not_found")
              )
            }
            return toApiKeySummary(res.key)
          }

          const revoked = yield* writeLock.withPermits(1)(
            Effect.gen(function*() {
              const cur = yield* Ref.get(stateRef)
              const existing = cur.apiKeysById.get(cleanId)
              if (!existing) {
                return yield* Effect.fail(
                  new MeshServiceError(`API key "${cleanId}" not found.`, 404, "not_found")
                )
              }
              if (existing.accountId !== accountId) {
                return yield* Effect.fail(
                  new MeshServiceError("Forbidden: API key belongs to another account.", 403, "forbidden")
                )
              }
              const next: StoredMeshApiKey = {
                ...existing,
                revokedAtMs: existing.revokedAtMs ?? nowMs
              }
              const nextById = new Map(cur.apiKeysById)
              nextById.set(cleanId, next)
              yield* Ref.set(stateRef, { ...cur, apiKeysById: nextById })
              return next
            })
          )
          return toApiKeySummary(revoked)
        })

      const verifyBearerApiKey: MeshServiceApi["verifyBearerApiKey"] = (rawToken) =>
        Effect.gen(function*() {
          const trimmed = rawToken.trim()
          if (
            !trimmed.startsWith(MESH_API_KEY_PREFIX) ||
            trimmed.length <= MESH_API_KEY_PREFIX.length + 8
          ) {
            return null
          }
          const keyHashSha256 = sha256Hex(trimmed)
          const nowMs = yield* Clock.currentTimeMillis

          if (convexAdmin) {
            const doc = yield* convexAdmin
              .query<StoredMeshApiKey | null>("mesh:getApiKeyByHashInternal", { keyHashSha256 })
              .pipe(Effect.orElseSucceed(() => null))
            if (
              doc === null ||
              doc.revokedAtMs !== null ||
              (doc.expiresAtMs !== undefined && doc.expiresAtMs !== null && nowMs >= doc.expiresAtMs)
            ) {
              return null
            }
            yield* convexAdmin
              .mutation("mesh:touchApiKeyLastUsedInternal", {
                keyId: doc.keyId,
                lastUsedAtMs: nowMs
              })
              .pipe(Effect.ignore)
            return {
              keyId: doc.keyId,
              accountId: doc.accountId,
              label: doc.label,
              prefix: doc.prefix,
              minTier: doc.minTier,
              scopes: [...doc.scopes],
              ...(doc.whiteLabel !== undefined ? { whiteLabel: doc.whiteLabel } : {}),
              ...(doc.promptCacheMode !== undefined
                ? { promptCacheMode: doc.promptCacheMode }
                : {})
            }
          }

          const state = yield* Ref.get(stateRef)
          const keyId = state.apiKeyIdByHash.get(keyHashSha256)
          if (!keyId) return null
          const doc = state.apiKeysById.get(keyId)
          if (
            !doc ||
            doc.revokedAtMs !== null ||
            (doc.expiresAtMs !== undefined && doc.expiresAtMs !== null && nowMs >= doc.expiresAtMs)
          ) {
            return null
          }

          yield* writeLock.withPermits(1)(
            Ref.update(stateRef, (cur) => {
              const latest = cur.apiKeysById.get(keyId)
              if (!latest) return cur
              const nextById = new Map(cur.apiKeysById)
              nextById.set(keyId, { ...latest, lastUsedAtMs: nowMs })
              return { ...cur, apiKeysById: nextById }
            })
          )

          return {
            keyId: doc.keyId,
            accountId: doc.accountId,
            label: doc.label,
            prefix: doc.prefix,
            minTier: doc.minTier,
            scopes: [...doc.scopes],
            ...(doc.whiteLabel !== undefined ? { whiteLabel: doc.whiteLabel } : {}),
            ...(doc.promptCacheMode !== undefined
              ? { promptCacheMode: doc.promptCacheMode }
              : {})
          }
        })

      const fetchPirateFaceJsonBounded = (
        path: string,
        init?: {
          readonly method?: "GET" | "POST"
          readonly body?: string
        }
      ): Effect.Effect<unknown | null> =>
        Effect.suspend(() => {
          const controller = new AbortController()
          const url = `${pfBaseUrl}${path}`
          return Effect.tryPromise({
            try: async () => {
              const res = await pfFetch(url, {
                method: init?.method ?? "GET",
                headers: {
                  accept: "application/json",
                  ...(init?.body !== undefined ? { "content-type": "application/json" } : {})
                },
                ...(init?.body !== undefined ? { body: init.body } : {}),
                redirect: "error",
                signal: controller.signal
              })
              if (!res.ok) return null
              const text = await res.text()
              return JSON.parse(text) as unknown
            },
            catch: () => null
          }).pipe(
            Effect.timeoutOption(Duration.millis(pfTimeoutMs)),
            Effect.onInterrupt(() => Effect.sync(() => controller.abort())),
            Effect.map((opt) => {
              if (Option.isNone(opt)) {
                controller.abort()
                return null
              }
              return opt.value
            }),
            Effect.orElseSucceed(() => null)
          )
        })

      const triggerSwrBackgroundRefresh = (
        inflightKey: string,
        refreshEffect: Effect.Effect<void>
      ): Effect.Effect<void> =>
        Effect.gen(function*() {
          const shouldRun = yield* Ref.modify(stateRef, (cur) => {
            if (cur.pfInflightKeys.has(inflightKey)) {
              return [false, cur] as const
            }
            const nextKeys = new Set(cur.pfInflightKeys)
            nextKeys.add(inflightKey)
            return [true, { ...cur, pfInflightKeys: nextKeys }] as const
          })
          if (!shouldRun) return
          yield* refreshEffect.pipe(
            Effect.ensuring(
              Ref.update(stateRef, (cur) => {
                const nextKeys = new Set(cur.pfInflightKeys)
                nextKeys.delete(inflightKey)
                return { ...cur, pfInflightKeys: nextKeys }
              })
            ),
            Effect.ignore,
            Effect.forkDetach,
            Effect.asVoid
          )
        })

      const fetchLivePirateFacePyramid = (): Effect.Effect<MeshPirateFacePyramidResponse> =>
        Effect.gen(function*() {
          const nowMs = yield* Clock.currentTimeMillis
          const state = yield* Ref.get(stateRef)
          const raw = yield* fetchPirateFaceJsonBounded("/api/swarm/categories")
          if (Array.isArray(raw)) {
            const categories: Array<RawPyramidCategory> = []
            const discoveredTrackers: Array<string> = []
            for (const item of raw) {
              if (!isPlainRecord(item)) continue
              const name = typeof item["name"] === "string" ? item["name"].trim() : ""
              if (name.length === 0) continue
              const seeders = Math.max(0, Math.trunc(Number(item["seeders"] ?? 0) || 0))
              const downloaders = Math.max(0, Math.trunc(Number(item["downloaders"] ?? 0) || 0))
              const topModels = Array.isArray(item["topModels"])
                ? item["topModels"].filter(
                    (m): m is string => typeof m === "string" && m.trim().length > 0
                  )
                : []
              if (Array.isArray(item["trackers"])) {
                for (const t of item["trackers"]) {
                  if (typeof t === "string" && t.trim().length > 0) {
                    discoveredTrackers.push(t.trim())
                  }
                }
              }
              categories.push({ name, seeders, downloaders, topModels })
            }
            if (categories.length > 0) {
              const liveResp = buildPyramidResponseFromCategories({
                categories,
                nowMs,
                source: "live",
                cached: false,
                stale: false,
                trackers:
                  discoveredTrackers.length > 0
                    ? discoveredTrackers
                    : DEFAULT_PUBLIC_PIRATEFACE_TRACKERS
              })
              yield* Ref.update(stateRef, (cur) => ({
                ...cur,
                pfPyramidCache: { value: liveResp, fetchedAtMs: nowMs }
              }))
              return liveResp
            }
          }
          const combinedCatalog: ReadonlyArray<PirateFaceCatalogEntry> = [
            ...PIRATEFACE_PINNED_CATALOG,
            ...Array.from(state.publishedAdaptersByJobId.values())
          ]
          const fallbackResp = buildPyramidResponseFromCategories({
            categories: buildFallbackPyramidCategories(combinedCatalog),
            nowMs,
            source: "fallback",
            cached: false,
            stale: false,
            trackers: DEFAULT_PUBLIC_PIRATEFACE_TRACKERS
          })
          yield* Ref.update(stateRef, (cur) => ({
            ...cur,
            pfPyramidCache: { value: fallbackResp, fetchedAtMs: nowMs }
          }))
          return fallbackResp
        })

      const getPirateFacePyramid: MeshServiceApi["getPirateFacePyramid"] = () =>
        Effect.gen(function*() {
          const nowMs = yield* Clock.currentTimeMillis
          const state = yield* Ref.get(stateRef)
          const cached = state.pfPyramidCache
          if (cached !== null) {
            const ageMs = Math.max(0, nowMs - cached.fetchedAtMs)
            if (ageMs < pfSwrFreshMs) {
              return { ...cached.value, cached: true, stale: false }
            }
            if (ageMs < pfSwrStaleMs) {
              yield* triggerSwrBackgroundRefresh(
                "pyramid",
                fetchLivePirateFacePyramid().pipe(Effect.asVoid)
              )
              return { ...cached.value, cached: true, stale: true }
            }
          }
          return yield* fetchLivePirateFacePyramid()
        })

      const parseUpstreamSearchItems = (
        raw: unknown,
        fallbackCategory: string
      ): ReadonlyArray<MeshPirateFaceSearchItem> => {
        const list: ReadonlyArray<unknown> = Array.isArray(raw)
          ? raw
          : isPlainRecord(raw) && Array.isArray(raw["results"])
            ? raw["results"]
            : isPlainRecord(raw) && Array.isArray(raw["torrents"])
              ? raw["torrents"]
              : isPlainRecord(raw) && typeof raw["repoId"] === "string"
                ? [raw]
                : []
        const out: Array<MeshPirateFaceSearchItem> = []
        for (const item of list) {
          if (!isPlainRecord(item)) continue
          const repoId =
            typeof item["repoId"] === "string" && item["repoId"].trim().length > 0
              ? redactPirateFaceText(item["repoId"].trim())
              : typeof item["name"] === "string" && item["name"].trim().length > 0
                ? redactPirateFaceText(item["name"].trim())
                : ""
          if (repoId.length === 0) continue
          const rawRootCandidate =
            typeof item["piecesRoot"] === "string"
              ? item["piecesRoot"]
              : typeof item["root"] === "string"
                ? item["root"]
                : typeof item["btmh"] === "string"
                  ? item["btmh"]
                  : typeof item["infohashV2"] === "string"
                    ? item["infohashV2"]
                    : ""
          const cleanRoot = rawRootCandidate.trim().toLowerCase().replace(/^urn:btmh:1220/, "")
          const piecesRoot = HEX_64_RE.test(cleanRoot)
            ? cleanRoot
            : sha256Hex(`pirateface:bep52:${repoId}`)
          const name =
            typeof item["name"] === "string" && item["name"].trim().length > 0
              ? redactPirateFaceText(item["name"].trim())
              : repoId
          const category =
            typeof item["category"] === "string" && item["category"].trim().length > 0
              ? redactPirateFaceText(item["category"].trim().toLowerCase())
              : fallbackCategory || "reasoning"
          const expectedBytes =
            typeof item["expectedBytes"] === "number" && Number.isFinite(item["expectedBytes"]) && item["expectedBytes"] > 0
              ? Math.trunc(item["expectedBytes"])
              : typeof item["length"] === "number" && Number.isFinite(item["length"]) && item["length"] > 0
                ? Math.trunc(item["length"])
                : 8_000_000_000
          const seeders = Math.max(0, Math.trunc(Number(item["seeders"] ?? 0) || 0))
          const leechers = Math.max(0, Math.trunc(Number(item["leechers"] ?? 0) || 0))
          const quants = Array.isArray(item["quants"])
            ? item["quants"]
                .map((q) =>
                  typeof q === "string"
                    ? q.trim()
                    : isPlainRecord(q) && typeof q["quant"] === "string"
                      ? q["quant"].trim()
                      : ""
                )
                .filter((q) => q.length > 0)
            : []
          const rawMagnet =
            typeof item["magnet"] === "string" && item["magnet"].trim().length > 0
              ? sanitizePirateFaceMagnet(item["magnet"], piecesRoot)
              : buildMagnetForPiecesRoot(piecesRoot, name)
          const psigVerified =
            item["psigVerified"] === true ||
            item["manifestKind"] === "psionic-tensor-manifest-v1" ||
            repoId.toLowerCase().startsWith("openagentsinc/")
          out.push({
            id:
              typeof item["id"] === "string" && item["id"].trim().length > 0
                ? redactPirateFaceText(item["id"].trim())
                : repoId.toLowerCase().replace(/[^a-z0-9._-]+/g, "-"),
            name,
            repoId,
            category,
            piecesRoot,
            btmh: `urn:btmh:1220${piecesRoot}`,
            magnet: rawMagnet,
            sizeLabel: formatByteSize(expectedBytes),
            expectedBytes,
            seeders,
            leechers,
            listed: true,
            quants,
            psigVerified,
            manifestKind: psigVerified ? "psionic-tensor-manifest-v1" : null
          })
        }
        return out
      }

      const fetchLivePirateFaceSearch = (
        query: string,
        category: string | null,
        cacheKey: string
      ): Effect.Effect<MeshPirateFaceSearchResponse> =>
        Effect.gen(function*() {
          const nowMs = yield* Clock.currentTimeMillis
          const state = yield* Ref.get(stateRef)
          const qs = new URLSearchParams()
          if (query.length > 0) {
            if (query.includes("/")) qs.set("repo", query)
            else qs.set("q", query)
          }
          if (category !== null && category.length > 0) {
            qs.set("category", category)
          }
          const suffix = qs.toString()
          const raw = yield* fetchPirateFaceJsonBounded(
            suffix.length > 0 ? `/api/torrents?${suffix}` : "/api/torrents"
          )
          if (raw !== null) {
            const parsed = parseUpstreamSearchItems(raw, category ?? "reasoning")
            const filtered = parsed.filter((item) => {
              if (category !== null && item.category.toLowerCase() !== category) return false
              if (query.length === 0) return true
              const needle = query.toLowerCase()
              return (
                item.name.toLowerCase().includes(needle) ||
                item.repoId.toLowerCase().includes(needle) ||
                item.btmh.toLowerCase().includes(needle) ||
                item.quants.some((q) => q.toLowerCase().includes(needle))
              )
            })
            if (filtered.length > 0 || (Array.isArray(raw) && raw.length === 0)) {
              const liveResp: MeshPirateFaceSearchResponse = {
                query,
                category,
                source: "live",
                cached: false,
                stale: false,
                updatedAtMs: nowMs,
                results: filtered.slice(0, 40)
              }
              yield* Ref.update(stateRef, (cur) => ({
                ...cur,
                pfSearchCache: putBoundedCache(cur.pfSearchCache, cacheKey, {
                  value: liveResp,
                  fetchedAtMs: nowMs
                })
              }))
              return liveResp
            }
          }

          const combinedCatalog: ReadonlyArray<PirateFaceCatalogEntry> = [
            ...PIRATEFACE_PINNED_CATALOG,
            ...Array.from(state.publishedAdaptersByJobId.values())
          ]
          const needle = query.toLowerCase()
          const fallbackItems = combinedCatalog
            .filter((entry) => {
              if (category !== null && entry.category !== category) return false
              if (needle.length === 0) return true
              return (
                entry.name.toLowerCase().includes(needle) ||
                entry.repoId.toLowerCase().includes(needle) ||
                entry.id.toLowerCase().includes(needle) ||
                entry.category.toLowerCase().includes(needle) ||
                entry.btmh.toLowerCase().includes(needle) ||
                entry.quants.some((q) => q.toLowerCase().includes(needle))
              )
            })
            .map(catalogEntryToSearchItem)

          const fallbackResp: MeshPirateFaceSearchResponse = {
            query,
            category,
            source: "fallback",
            cached: false,
            stale: false,
            updatedAtMs: nowMs,
            results: fallbackItems
          }
          yield* Ref.update(stateRef, (cur) => ({
            ...cur,
            pfSearchCache: putBoundedCache(cur.pfSearchCache, cacheKey, {
              value: fallbackResp,
              fetchedAtMs: nowMs
            })
          }))
          return fallbackResp
        })

      const searchPirateFace: MeshServiceApi["searchPirateFace"] = (input) =>
        Effect.gen(function*() {
          const query = input.query.trim().slice(0, 128)
          const rawCategory = (input.category ?? "").trim().toLowerCase()
          const category = rawCategory.length > 0 && rawCategory !== "all" ? rawCategory.slice(0, 32) : null
          const cacheKey = `${query.toLowerCase()}::${category ?? "*"}`
          const nowMs = yield* Clock.currentTimeMillis
          const state = yield* Ref.get(stateRef)
          const cached = state.pfSearchCache.get(cacheKey)
          if (cached !== undefined) {
            const ageMs = Math.max(0, nowMs - cached.fetchedAtMs)
            if (ageMs < pfSwrFreshMs) {
              return { ...cached.value, cached: true, stale: false }
            }
            if (ageMs < pfSwrStaleMs) {
              yield* triggerSwrBackgroundRefresh(
                `search:${cacheKey}`,
                fetchLivePirateFaceSearch(query, category, cacheKey).pipe(Effect.asVoid)
              )
              return { ...cached.value, cached: true, stale: true }
            }
          }
          return yield* fetchLivePirateFaceSearch(query, category, cacheKey)
        })

      const fetchLivePirateFaceBySha256 = (
        normalizedHashes: ReadonlyArray<string>,
        cacheKey: string
      ): Effect.Effect<MeshPirateFaceBySha256Response> =>
        Effect.gen(function*() {
          const nowMs = yield* Clock.currentTimeMillis
          const state = yield* Ref.get(stateRef)
          const combinedCatalog: ReadonlyArray<PirateFaceCatalogEntry> = [
            ...PIRATEFACE_PINNED_CATALOG,
            ...Array.from(state.publishedAdaptersByJobId.values())
          ]
          const raw = yield* fetchPirateFaceJsonBounded("/api/files/by-sha256", {
            method: "POST",
            body: JSON.stringify({ hashes: normalizedHashes })
          })

          const results: Record<string, Array<MeshPirateFaceBySha256Match>> = {}
          const listedBySha256: Record<string, boolean> = {}
          let source: "live" | "fallback" = "fallback"

          if (isPlainRecord(raw)) {
            source = "live"
            for (const sha of normalizedHashes) {
              const rawRows = raw[sha]
              const matches: Array<MeshPirateFaceBySha256Match> = []
              if (Array.isArray(rawRows)) {
                for (const row of rawRows) {
                  if (!isPlainRecord(row)) continue
                  const repoId =
                    typeof row["repoId"] === "string" ? redactPirateFaceText(row["repoId"].trim()) : ""
                  const path =
                    typeof row["path"] === "string" ? redactPirateFaceText(row["path"].trim()) : ""
                  const rawRoot =
                    typeof row["root"] === "string"
                      ? row["root"].trim().toLowerCase()
                      : typeof row["piecesRoot"] === "string"
                        ? row["piecesRoot"].trim().toLowerCase()
                        : ""
                  const length =
                    typeof row["length"] === "number" && Number.isFinite(row["length"]) && row["length"] > 0
                      ? Math.trunc(row["length"])
                      : 0
                  const seeders = Math.max(0, Math.trunc(Number(row["seeders"] ?? 0) || 0))
                  if (repoId.length === 0 || path.length === 0 || !HEX_64_RE.test(rawRoot) || length <= 0) {
                    continue
                  }
                  matches.push({
                    repoId,
                    path,
                    length,
                    piecesRoot: rawRoot,
                    btmh: `urn:btmh:1220${rawRoot}`,
                    sha256: sha,
                    seeders,
                    listed: true,
                    psigVerified:
                      row["psigVerified"] === true || repoId.toLowerCase().startsWith("openagentsinc/")
                  })
                }
              }
              results[sha] = matches
              listedBySha256[sha] = matches.length > 0
            }
          }

          // Decentralized NostrFace (NIP-35 kind:2003 + kind:2005) fallback when PirateFace is
          // unreachable or has no hits for one or more requested SHA-256 digests (#14704).
          const missingHashes = normalizedHashes.filter((sha) => (results[sha]?.length ?? 0) === 0)
          const configuredNfRelays =
            deps.nostrfaceRelays ??
            (effectiveFleetEnv["OA_NOSTRFACE_RELAYS"]
              ? effectiveFleetEnv["OA_NOSTRFACE_RELAYS"]
                  .split(",")
                  .map((s) => s.trim())
                  .filter((s) => s.length > 0)
              : [])
          if (missingHashes.length > 0 && configuredNfRelays.length > 0) {
            const nfSnapshot = yield* queryNostrFaceRelays({
              relays: configuredNfRelays,
              timeoutMs: pfTimeoutMs,
              trustedPubkeys: deps.nostrfaceTrustedPubkeys,
              webSocketFactory: deps.nostrfaceWebSocketFactory
            })
            if (nfSnapshot.respondedRelays > 0) {
              for (const sha of missingHashes) {
                const nfMatches: Array<MeshPirateFaceBySha256Match> = []
                for (const listing of nfSnapshot.listings) {
                  for (const file of listing.files) {
                    if (file.sha256 !== sha) continue
                    const health = nfSnapshot.healthByBtih.get(listing.btih)
                    const rootHex = file.piecesRoot ?? listing.btmh ?? sha
                    nfMatches.push({
                      repoId: redactPirateFaceText(listing.repoId),
                      path: redactPirateFaceText(file.path),
                      length: file.length,
                      piecesRoot: rootHex,
                      btmh: `urn:btmh:1220${rootHex}`,
                      sha256: sha,
                      seeders: health ? health.report.seeders : 0,
                      listed: true,
                      psigVerified: listing.repoId.toLowerCase().startsWith("openagentsinc/")
                    })
                  }
                }
                if (nfMatches.length > 0) {
                  results[sha] = nfMatches
                  listedBySha256[sha] = true
                  source = "live"
                }
              }
            }
          }

          // Fill any unlisted hashes matched by our pinned OpenAgents catalog or published Forge adapters
          // with truthful `listed: false` and `seeders: 0` (never fabricating live seeders).
          for (const sha of normalizedHashes) {
            if (!results[sha]) results[sha] = []
            if (listedBySha256[sha] === undefined) {
              listedBySha256[sha] = false
            }
            if (results[sha]!.length === 0) {
              const pinned = combinedCatalog.filter(
                (entry) => entry.sha256.toLowerCase() === sha || entry.btmh.toLowerCase() === sha
              )
              for (const entry of pinned) {
                results[sha]!.push({
                  repoId: entry.repoId,
                  path: `${entry.id}.gguf`,
                  length: entry.expectedBytes,
                  piecesRoot: entry.btmh.toLowerCase(),
                  btmh: `urn:btmh:1220${entry.btmh.toLowerCase()}`,
                  sha256: sha,
                  seeders: 0,
                  listed: false,
                  psigVerified: entry.psigVerified
                })
              }
            }
          }

          const resp: MeshPirateFaceBySha256Response = {
            source,
            cached: false,
            stale: false,
            updatedAtMs: nowMs,
            listedBySha256,
            results
          }
          yield* Ref.update(stateRef, (cur) => ({
            ...cur,
            pfBySha256Cache: putBoundedCache(cur.pfBySha256Cache, cacheKey, {
              value: resp,
              fetchedAtMs: nowMs
            })
          }))
          return resp
        })

      const lookupPirateFaceBySha256: MeshServiceApi["lookupPirateFaceBySha256"] = (hashes) =>
        Effect.gen(function*() {
          if (hashes.length === 0) {
            return yield* Effect.fail(
              new MeshServiceError("Provide at least 1 SHA-256 hash.", 400, "invalid_input")
            )
          }
          if (hashes.length > PIRATEFACE_BY_SHA256_WEB_MAX_HASHES) {
            return yield* Effect.fail(
              new MeshServiceError(
                `Too many hashes (${hashes.length}). Maximum ${PIRATEFACE_BY_SHA256_WEB_MAX_HASHES} per request.`,
                400,
                "invalid_input"
              )
            )
          }
          const unique: Array<string> = []
          const seen = new Set<string>()
          for (const raw of hashes) {
            const norm = raw.trim().toLowerCase()
            if (!HEX_64_RE.test(norm)) {
              return yield* Effect.fail(
                new MeshServiceError(
                  `Invalid SHA-256 digest "${raw.slice(0, 24)}": expected 64 lowercase hex characters.`,
                  400,
                  "invalid_input"
                )
              )
            }
            if (!seen.has(norm)) {
              seen.add(norm)
              unique.push(norm)
            }
          }
          const cacheKey = [...unique].sort().join(",")
          const nowMs = yield* Clock.currentTimeMillis
          const state = yield* Ref.get(stateRef)
          const cached = state.pfBySha256Cache.get(cacheKey)
          if (cached !== undefined) {
            const ageMs = Math.max(0, nowMs - cached.fetchedAtMs)
            if (ageMs < pfSwrFreshMs) {
              return { ...cached.value, cached: true, stale: false }
            }
            if (ageMs < pfSwrStaleMs) {
              yield* triggerSwrBackgroundRefresh(
                `sha:${cacheKey}`,
                fetchLivePirateFaceBySha256(unique, cacheKey).pipe(Effect.asVoid)
              )
              return { ...cached.value, cached: true, stale: true }
            }
          }
          return yield* fetchLivePirateFaceBySha256(unique, cacheKey)
        })

      const dispatchRemoteSwarmControl: MeshServiceApi["dispatchRemoteSwarmControl"] = (
        accountId,
        input
      ) =>
        Effect.gen(function*() {
          const cleanHostId = input.hostId.trim()
          if (cleanHostId.length === 0) {
            return yield* Effect.fail(
              new MeshServiceError("hostId is required.", 400, "invalid_input")
            )
          }
          const hosts = yield* listAccountHostsSafe(accountId)
          const targetHost = hosts.find((h) => h.id === cleanHostId)
          if (!targetHost) {
            return yield* Effect.fail(
              new MeshServiceError(
                `Paired Desktop host "${cleanHostId}" not found for this account.`,
                404,
                "not_found"
              )
            )
          }
          const rawBtmh = (input.btmh ?? "").trim().toLowerCase().replace(/^urn:btmh:1220/, "")
          const normalizedBtmh = HEX_64_RE.test(rawBtmh) ? `urn:btmh:1220${rawBtmh}` : null
          const sanitizedMagnet =
            input.magnet && input.magnet.trim().length > 0
              ? sanitizePirateFaceMagnet(input.magnet, rawBtmh)
              : normalizedBtmh !== null
                ? buildMagnetForPiecesRoot(rawBtmh, input.name ?? input.torrentId ?? "openagents-model")
                : undefined
          const controlAction = input.op === "pause" ? "drain" : "resume"
          const dispatched = yield* deps.desktopHostHub
            .dispatchControlCommand(accountId, cleanHostId, accountId, {
              action: controlAction,
              manifest: {
                kind: "pirateface_swarm_control",
                op: input.op,
                ...(input.torrentId ? { torrentId: input.torrentId.trim() } : {}),
                ...(normalizedBtmh !== null ? { btmh: normalizedBtmh } : {}),
                ...(sanitizedMagnet ? { magnet: sanitizedMagnet } : {}),
                ...(input.name ? { name: redactPirateFaceText(input.name.trim()) } : {})
              },
              reason: `pirateface_remote_${input.op}`,
              waitMs: 0
            })
            .pipe(
              Effect.mapError(
                (err) =>
                  new MeshServiceError(
                    `Failed to dispatch remote swarm command: ${err.message}`,
                    err.status,
                    "storage_error"
                  )
              )
            )
          return {
            ok: dispatched.ok,
            hostId: cleanHostId,
            commandId: dispatched.commandId,
            op: input.op,
            status: dispatched.status,
            btmh: normalizedBtmh
          }
        })

      const publishForgeJobToPirateFace: MeshServiceApi["publishForgeJobToPirateFace"] = (
        accountId,
        jobId
      ) =>
        Effect.gen(function*() {
          const nowMs = yield* Clock.currentTimeMillis
          const job = yield* getForgeJob(accountId, jobId)
          if (job.status !== "done") {
            return yield* Effect.fail(
              new MeshServiceError(
                "Only completed Forge jobs can be published to PirateFace.",
                409,
                "invalid_input"
              )
            )
          }
          const piecesRoot =
            job.adapterSha256 !== null && HEX_64_RE.test(job.adapterSha256.trim().toLowerCase())
              ? job.adapterSha256.trim().toLowerCase()
              : sha256Hex(`openagents:bep52:forge:${job.jobId}:${job.name}:${job.baseModel}`)
          const btmh = `urn:btmh:1220${piecesRoot}`
          const psigSha256 = sha256Hex(
            `psionic-tensor-manifest-v1:${job.jobId}:${piecesRoot}:${job.baseModel}`
          )
          const magnet = buildMagnetForPiecesRoot(piecesRoot, job.name)
          const entry: PirateFaceCatalogEntry = {
            id: `ckpt-${job.jobId}`,
            name: `${job.name} (${job.baseModel})`,
            repoId: `OpenAgentsInc/${job.name.replace(/[^A-Za-z0-9._-]+/g, "-")}`,
            category: "adapters",
            btmh: piecesRoot,
            sha256: psigSha256,
            expectedBytes: 90_177_536,
            seeders: 1,
            leechers: 0,
            quants: ["BF16-LoRA"],
            psigVerified: true,
            manifestKind: "psionic-tensor-manifest-v1"
          }
          yield* writeLock.withPermits(1)(
            Ref.update(stateRef, (cur) => {
              const nextAdapters = new Map(cur.publishedAdaptersByJobId)
              nextAdapters.set(job.jobId, entry)
              return { ...cur, publishedAdaptersByJobId: nextAdapters }
            })
          )
          return {
            ok: true,
            jobId: job.jobId,
            checkpointId: `ckpt:${job.jobId}`,
            piecesRoot,
            btmh,
            magnet,
            manifestKind: "psionic-tensor-manifest-v1",
            psigSha256,
            royaltyMaxPct: 25,
            publishedAtMs: nowMs
          }
        })

      const asApiKeyVerifier = (): MeshApiKeyVerifier => ({
        verifyBearerToken: verifyBearerApiKey
      })

      return MeshService.of({
        persistenceMode,
        getOverview,
        getEarnPreferences,
        getEarnStatus,
        updateEarnPreferences,
        getTopology,
        listForgeJobs,
        createForgeJob,
        getForgeJob,
        listApiKeys,
        createApiKey,
        updateApiKey,
        revokeApiKey,
        verifyBearerApiKey,
        asApiKeyVerifier,
        upsertSwarmPylon,
        removeSwarmPylon,
        recordSwarmCacheAffinity,
        listRoutingCandidates,
        resolveSwarmSettlementParticipants,
        settleSwarmTurn,
        getSwarmEarningsSummary,
        getPirateFacePyramid,
        searchPirateFace,
        lookupPirateFaceBySha256,
        dispatchRemoteSwarmControl,
        publishForgeJobToPirateFace,
        authorizeRolloutBudget,
        leaseRolloutBatch,
        validateRolloutBundle,
        submitRolloutBundle,
        getRolloutShardManifest,
        listRolloutShardManifests,
        getRolloutPeerStrikes
      })
    })

  static readonly layerFromEnv: Layer.Layer<
    MeshService,
    never,
    CreditLedgerService | SwarmXpRewardsService | DesktopHostHub | BehavioralSurgeryMarketplaceService
  > = Layer.effect(
    MeshService,
    Effect.gen(function*() {
      const creditLedger = yield* CreditLedgerService
      const swarmXp = yield* SwarmXpRewardsService
      const desktopHostHub = yield* DesktopHostHub
      const surgeryMarketplace = yield* BehavioralSurgeryMarketplaceService
      const convexEnv = resolveConvexAdminEnv()
      const convexAdmin = convexEnv !== null ? ConvexAdminClient.make(convexEnv) : undefined
      const nostrPublisher = yield* makeNostrRelayPublisher()
      return yield* MeshService.makeEffect({
        creditLedger,
        swarmXp,
        desktopHostHub,
        surgeryMarketplace,
        nostrPublisher,
        fleetEnv: process.env,
        ...(process.env["OPENAGENTS_PF_API"]
          ? { piratefaceBaseUrl: process.env["OPENAGENTS_PF_API"] }
          : {}),
        ...(convexAdmin ? { convexAdmin } : {})
      })
    })
  )
}

const ROLLOUT_NO_STORE_HEADERS = { "cache-control": "no-store" } as const

export const MESH_ROLLOUT_ROUTE_SPECS = {
  fundRollout: {
    method: "POST",
    path: "/api/mesh/v1/rollouts/fund",
    authScope: "authenticated",
    summary:
      "Authorize an account-scoped USD-micros budget grant for W4 Tassadar rollout settlement (fail-closed SEC-01)"
  },
  leaseRollout: {
    method: "POST",
    path: "/api/mesh/v1/rollouts/lease",
    authScope: "authenticated",
    summary: "Lease a bounded non-repeating W4 Tassadar rollout batch for an idle Pylon"
  },
  validateRollout: {
    method: "POST",
    path: "/api/mesh/v1/rollouts/validate",
    authScope: "authenticated",
    summary:
      "Record an authenticated second-party validator principal's BIP-340 Schnorr attestation (kind 31934) for a leased rollout batch (SEC-02)"
  },
  submitRollout: {
    method: "POST",
    path: "/api/mesh/v1/rollouts/submit",
    authScope: "authenticated",
    summary:
      "Verify a G=4..8 W4 Tassadar rollout bundle with BIP-340 validator attestation, pack BEP 52 shard, and settle NIP-XP + USD credits"
  }
} as const satisfies Record<string, DeclaredRouteSpec>

const mapRolloutRouteError = (err: unknown) => {
  if (err instanceof MeshServiceError) {
    return jsonResponse({ error: err.message, code: err.code }, err.status, ROLLOUT_NO_STORE_HEADERS)
  }
  return mapAnyError(err)
}

export const MeshRolloutRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const auth = yield* Auth
    const mesh = yield* MeshService

    const authenticate = (req: HttpServerRequest.HttpServerRequest) =>
      auth.resolveHeaders(
        req.headers as Readonly<Record<string, string | undefined>>,
        req.method,
        req.url
      )

    return [
      declareRoute(MESH_ROLLOUT_ROUTE_SPECS.fundRollout, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* decodeJsonBody(TassadarRolloutBudgetGrantRequestSchema, req)
          const grant = yield* mesh.authorizeRolloutBudget(principal.accountId, body)
          return yield* jsonResponse(grant, 201, ROLLOUT_NO_STORE_HEADERS)
        }).pipe(Effect.catch((err) => mapRolloutRouteError(err)))
      ),

      declareRoute(MESH_ROLLOUT_ROUTE_SPECS.leaseRollout, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* decodeJsonBody(TassadarRolloutLeaseRequestSchema, req)
          const lease = yield* mesh.leaseRolloutBatch(principal.accountId, body)
          return yield* jsonResponse(lease, 201, ROLLOUT_NO_STORE_HEADERS)
        }).pipe(Effect.catch((err) => mapRolloutRouteError(err)))
      ),

      declareRoute(MESH_ROLLOUT_ROUTE_SPECS.validateRollout, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* decodeJsonBody(TassadarRolloutValidationRequestSchema, req)
          const receipt = yield* mesh.validateRolloutBundle(principal.accountId, body)
          return yield* jsonResponse(receipt, 201, ROLLOUT_NO_STORE_HEADERS)
        }).pipe(Effect.catch((err) => mapRolloutRouteError(err)))
      ),

      declareRoute(MESH_ROLLOUT_ROUTE_SPECS.submitRollout, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* decodeJsonBody(TassadarRolloutBundleSubmissionSchema, req)
          const result = yield* mesh.submitRolloutBundle({
            ...body,
            callerAccountId: principal.accountId,
            workerAccountId: body.workerAccountId ?? principal.accountId
          })
          const httpStatus = result.ok ? 201 : result.strikeRecorded ? 422 : 400
          return yield* jsonResponse(result, httpStatus, ROLLOUT_NO_STORE_HEADERS)
        }).pipe(Effect.catch((err) => mapRolloutRouteError(err)))
      )
    ]
  })
)
