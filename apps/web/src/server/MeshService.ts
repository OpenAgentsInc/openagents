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
import { Clock, Context, Data, Effect, Layer, Ref, Semaphore } from "effect"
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
  type CreateMeshApiKeyRequest,
  type CreateMeshApiKeyResponse,
  type CreateMeshForgeJobRequest,
  type MeshAccountOverviewSummary,
  type MeshActivityItem,
  type MeshApiKeyScope,
  type MeshApiKeySummary,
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
  type MeshHostPosture,
  type MeshHostedPylon,
  type MeshOverview,
  type MeshPrivacyTier,
  type MeshSupportedModel,
  type MeshSwarmCategory,
  type MeshSwarmModel,
  type MeshTopology,
  type MeshTopologyEdge,
  type MeshTopologyNode,
  type UpdateMeshApiKeyRequest,
  type UpdateMeshEarnPreferencesRequest
} from "@openagentsinc/shared/mesh.ts"
import type { MeshApiKeyAuthRecord, MeshApiKeyVerifier } from "./Auth.ts"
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
import { DesktopHostHub, type DesktopHostHubApi } from "./DesktopHostHub.ts"
import {
  admitSignedCacheAffinity,
  atLevelToMeshTier,
  projectOwnedHostCandidates,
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
import { SwarmXpRewardsService, type SwarmXpRewardsServiceApi } from "./SwarmXpRewardsService.ts"

export type {
  FleetOwnedNodeCandidate,
  FleetPylonSwarmCandidate,
  SignedCacheAffinityHint,
  SwarmAccountEarningsSummary,
  SwarmTurnSettlementInput,
  SwarmTurnSettlementResult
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
  readonly label: string
  readonly prefix: string
  readonly keyHashSha256: string
  readonly minTier: MeshPrivacyTier
  readonly scopes: ReadonlyArray<MeshApiKeyScope>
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

interface MemoryMeshState {
  readonly preferencesByAccount: ReadonlyMap<string, MeshEarnPreferences>
  readonly apiKeysById: ReadonlyMap<string, StoredMeshApiKey>
  readonly apiKeyIdByHash: ReadonlyMap<string, string>
  readonly forgeJobsById: ReadonlyMap<string, MeshForgeJob>
  readonly swarmPylonsById: ReadonlyMap<string, StoredSwarmPylonEntry>
  readonly cacheAffinityByPeerId: ReadonlyMap<string, SignedCacheAffinityHint>
}

export const MESH_SUPPORTED_MODELS: ReadonlyArray<MeshSupportedModel> = [
  { id: "openagents", upstreamModel: "google/gemini-4-neon", label: "OpenAgents Cloud (Auto)", minTier: "private", contextWindow: 1_048_576 },
  { id: "psionic-qwen4", upstreamModel: "qwen4-35b-a3b", label: "Psionic Qwen 4 35B (4-Plane Fleet)", minTier: "private", contextWindow: 1_048_576 },
  { id: "confidential/psionic-qwen4", upstreamModel: "qwen4-35b-a3b", label: "Confidential Psionic Qwen 4 (TEE)", minTier: "tee", contextWindow: 1_048_576 },
  { id: "google/gemini-4-neon", upstreamModel: "google/gemini-4-neon", label: "Gemini 4 Neon", minTier: "private", contextWindow: 1_048_576 },
  { id: "google/gemini-4-carbon", upstreamModel: "google/gemini-4-carbon", label: "Gemini 4 Carbon", minTier: "private", contextWindow: 1_048_576 },
  { id: "google/gemini-4-hydrogen", upstreamModel: "google/gemini-4-hydrogen", label: "Gemini 4 Hydrogen", minTier: "private", contextWindow: 1_048_576 },
  { id: "google/gemini-4-argon", upstreamModel: "google/gemini-4-argon", label: "Gemini 4 Argon", minTier: "private", contextWindow: 1_048_576 },
  { id: "google/gemini-3.8-flash", upstreamModel: "google/gemini-3.8-flash", label: "Gemini 3.8 Flash", minTier: "private", contextWindow: 1_048_576 }
]

const HOSTED_OPENAGENTS_PYLONS: ReadonlyArray<MeshHostedPylon> = [
  {
    pylonId: "pylon-us-central-01",
    label: "OpenAgents US Central",
    region: "us-central",
    hardware: "Hosted Cloud Pylon",
    privacyTier: "private",
    status: "online",
    models: ["psionic-qwen4", "google/gemini-4-neon", "google/gemini-4-carbon", "google/gemini-3.8-flash"]
  },
  {
    pylonId: "pylon-global-edge-01",
    label: "OpenAgents Global Edge",
    region: "global",
    hardware: "Hosted Cloud Pylon",
    privacyTier: "private",
    status: "online",
    models: ["psionic-qwen4", "google/gemini-4-neon", "google/gemini-4-hydrogen", "google/gemini-4-argon"]
  }
]

interface PirateFaceCatalogEntry {
  readonly id: string
  readonly name: string
  readonly category: "reasoning" | "coding" | "voice" | "adapters"
  readonly btmh: string
  readonly expectedBytes: number
  readonly seeders: number
}

const PIRATEFACE_PINNED_CATALOG: ReadonlyArray<PirateFaceCatalogEntry> = [
  { id: "qwen4-35b-a3b-q4", name: "Qwen4-35B-A3B Q4_K_M", category: "reasoning", btmh: "d30bc8b84bbc05d88bded31c856bb75260608c24f26e2ef253946a7f351ffa6c", expectedBytes: 36_007_915_136, seeders: 4 },
  { id: "inkling-2-mini-iq4", name: "Inkling-2-Mini IQ4_NL", category: "coding", btmh: "d42ed89f2fcc53c10eb110b9f240b3a651f45c0ecf316181e31a040a73744727", expectedBytes: 17_627_940_768, seeders: 3 },
  { id: "parakeet-tdt-0.6b-v3", name: "Parakeet TDT 0.6B v3", category: "voice", btmh: "c45e82eef22177cd4689736b18cb45291bb85217a07074e5de390fe24843d899", expectedBytes: 2_510_000_000, seeders: 2 }
]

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
  label: doc.label,
  prefix: doc.prefix,
  minTier: doc.minTier,
  scopes: [...doc.scopes],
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
    input: CreateMeshApiKeyRequest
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
    opts?: { readonly ownerAccountId?: string | undefined }
  ) => Effect.Effect<FleetPylonSwarmCandidate>
  readonly removeSwarmPylon: (pylonId: string) => Effect.Effect<boolean>
  readonly recordSwarmCacheAffinity: (hint: SignedCacheAffinityHint) => Effect.Effect<boolean>
  readonly listRoutingCandidates: (
    accountId: string | null,
    opts?: { readonly targetPrivateHostId?: string | undefined }
  ) => Effect.Effect<MeshRoutingCandidatesSnapshot>
  readonly settleSwarmTurn: (
    input: SwarmTurnSettlementInput
  ) => Effect.Effect<SwarmTurnSettlementResult, MeshServiceError>
  readonly getSwarmEarningsSummary: (
    accountId: string
  ) => Effect.Effect<SwarmAccountEarningsSummary, MeshServiceError>
}

export interface MeshServiceDependencies {
  readonly creditLedger: CreditLedgerServiceApi
  readonly swarmXp: SwarmXpRewardsServiceApi
  readonly desktopHostHub: DesktopHostHubApi
  readonly surgeryMarketplace?: BehavioralSurgeryMarketplaceServiceApi | undefined
  readonly convexAdmin?: ConvexAdminClientApi | undefined
}

export class MeshService extends Context.Service<MeshService, MeshServiceApi>()(
  "openagents/MeshService"
) {
  static readonly makeEffect = (deps: MeshServiceDependencies): Effect.Effect<MeshServiceApi> =>
    Effect.gen(function*() {
      const convexAdmin = deps.convexAdmin
      const persistenceMode: "convex" | "memory" = convexAdmin ? "convex" : "memory"
      const writeLock = yield* Semaphore.make(1)
      const swarmSettler = yield* makeSwarmDualLedgerSettler(deps.creditLedger)
      const stateRef = yield* Ref.make<MemoryMeshState>({
        preferencesByAccount: new Map(),
        apiKeysById: new Map(),
        apiKeyIdByHash: new Map(),
        forgeJobsById: new Map(),
        swarmPylonsById: new Map(),
        cacheAffinityByPeerId: new Map()
      })

      const mapSettlementErr = (err: SwarmDualLedgerSettlementError): MeshServiceError =>
        new MeshServiceError(
          err.message,
          err.status,
          err.code === "ledger_unavailable" ? "storage_error" : "invalid_input"
        )

      const settleSwarmTurn: MeshServiceApi["settleSwarmTurn"] = (input) =>
        swarmSettler.settleTurn(input).pipe(Effect.mapError(mapSettlementErr))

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
            const cur = yield* Ref.get(stateRef)
            const nextPylons = new Map(cur.swarmPylonsById)
            const existingAffinity = cur.cacheAffinityByPeerId.get(pylon.pylonId)
            const merged: FleetPylonSwarmCandidate =
              pylon.signedCacheAffinity === undefined && existingAffinity !== undefined
                ? { ...pylon, signedCacheAffinity: existingAffinity }
                : pylon
            nextPylons.set(pylon.pylonId, {
              candidate: merged,
              ...(opts?.ownerAccountId !== undefined ? { ownerAccountId: opts.ownerAccountId } : {})
            })
            yield* Ref.set(stateRef, { ...cur, swarmPylonsById: nextPylons })
            return merged
          })
        )

      const removeSwarmPylon: MeshServiceApi["removeSwarmPylon"] = (pylonId) =>
        writeLock.withPermits(1)(
          Effect.gen(function*() {
            const cur = yield* Ref.get(stateRef)
            if (!cur.swarmPylonsById.has(pylonId)) return false
            const nextPylons = new Map(cur.swarmPylonsById)
            nextPylons.delete(pylonId)
            const nextAffinity = new Map(cur.cacheAffinityByPeerId)
            nextAffinity.delete(pylonId)
            yield* Ref.set(stateRef, {
              ...cur,
              swarmPylonsById: nextPylons,
              cacheAffinityByPeerId: nextAffinity
            })
            return true
          })
        )

      const recordSwarmCacheAffinity: MeshServiceApi["recordSwarmCacheAffinity"] = (hint) =>
        writeLock.withPermits(1)(
          Effect.gen(function*() {
            const nowMs = yield* Clock.currentTimeMillis
            const cur = yield* Ref.get(stateRef)
            const prev = cur.cacheAffinityByPeerId.get(hint.peerId)
            if (!admitSignedCacheAffinity({ hint, nowMs, prevSeq: prev?.seq })) {
              return false
            }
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
            yield* Ref.set(stateRef, {
              ...cur,
              swarmPylonsById: nextPylons,
              cacheAffinityByPeerId: nextAffinity
            })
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
            ownedNodes = [...projectOwnedHostCandidates(accountHosts, cleanAccount)]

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

          const swarmPylons: Array<FleetPylonSwarmCandidate> = []
          for (const entry of state.swarmPylonsById.values()) {
            let xpLevel = entry.candidate.pylonXpLevel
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
              ...(validHint !== undefined ? { signedCacheAffinity: validHint } : {})
            })
          }

          return { ownedNodes, swarmPylons }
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
            HOSTED_OPENAGENTS_PYLONS.filter((p) => p.status === "online").length + liveSwarmOnline
          const seededModels = PIRATEFACE_PINNED_CATALOG.length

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

          const swarmModels: ReadonlyArray<MeshSwarmModel> = PIRATEFACE_PINNED_CATALOG.map(
            (entry) => {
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
            }
          )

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

          const dynamicHostedPylons: Array<MeshHostedPylon> = [...HOSTED_OPENAGENTS_PYLONS]
          for (const entry of state.swarmPylonsById.values()) {
            const p = entry.candidate
            dynamicHostedPylons.push({
              pylonId: p.pylonId,
              label: p.label ?? p.pylonId,
              region: p.region,
              hardware: `NIP-PYLON AtLevel ${p.atLevel}`,
              privacyTier: atLevelToMeshTier(p.atLevel),
              status: !p.healthy || p.strikes > 0 ? "offline" : "online",
              models: ["psionic-qwen4"]
            })
          }

          const nodes: Array<MeshTopologyNode> = [
            {
              id: "mesh-hub",
              label: "Model Mesh",
              ring: "current",
              kind: "thing",
              group: "hub",
              stateLabel: "Active 4-plane mesh router",
              role: "hub",
              online: true,
              privacyTier: "private"
            }
          ]
          const edges: Array<MeshTopologyEdge> = []

          for (const pylon of dynamicHostedPylons) {
            const nodeId = `pylon:${pylon.pylonId}`
            nodes.push({ id: nodeId, label: pylon.label, ring: pylon.status === "online" ? "ok" : "warn", kind: "agent", group: "hosted_pylons", stateLabel: `${pylon.status} (${pylon.region})`, role: "hosted_pylon", online: pylon.status === "online", hardware: pylon.hardware, privacyTier: pylon.privacyTier, region: pylon.region })
            edges.push({ from: "mesh-hub", to: nodeId })
          }
          for (const posture of hostPostures) {
            const nodeId = `host:${posture.hostId}`
            nodes.push({ id: nodeId, label: posture.label, ring: posture.online ? "working" : "idle", kind: "thing", group: "paired_hosts", stateLabel: posture.online ? "Online workstation" : "Offline workstation", role: "desktop_host", online: posture.online, hardware: posture.hardware, privacyTier: "hardened-os", seededCount: posture.seededCount, hostId: posture.hostId })
            edges.push({ from: "mesh-hub", to: nodeId })
          }
          for (const cat of swarmCategories) {
            const nodeId = `swarm:${cat.id}`
            nodes.push({ id: nodeId, label: cat.label, ring: cat.activeSeeders > 0 ? "info" : "idle", kind: "thing", group: "pirateface_swarm", stateLabel: `${cat.modelsCount} models · ${cat.activeSeeders} seeders`, role: "swarm_category", online: cat.activeSeeders > 0, seededCount: cat.modelsCount })
            edges.push({ from: "mesh-hub", to: nodeId })
          }

          const fleets: ReadonlyArray<MeshFleetSummary> = [
            {
              fleetId: "fleet-paired-workstations",
              name: "Paired Workstations",
              mode: "paired_workstations",
              hostIds: hostPostures.map((h) => h.hostId),
              onlineHosts: hostPostures.filter((h) => h.online).length,
              totalHosts: hostPostures.length,
              airGapped: false
            },
            {
              fleetId: "fleet-hosted-pylons",
              name: "OpenAgents Hosted Pylons",
              mode: "hosted_mesh",
              hostIds: dynamicHostedPylons.map((p) => p.pylonId),
              onlineHosts: dynamicHostedPylons.filter((p) => p.status === "online").length,
              totalHosts: dynamicHostedPylons.length,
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

      const createApiKey: MeshServiceApi["createApiKey"] = (accountId, input) =>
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
                label,
                prefix,
                keyHashSha256,
                minTier,
                scopes: rawScopes,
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
                label,
                prefix,
                keyHashSha256,
                minTier,
                scopes: rawScopes,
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
          if (nextLabel === undefined && patch.minTier === undefined) {
            return yield* Effect.fail(
              new MeshServiceError("Provide label or minTier to update.", 400, "invalid_input")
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
                ...(patch.minTier !== undefined ? { minTier: patch.minTier } : {})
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
                ...(patch.minTier !== undefined ? { minTier: patch.minTier } : {})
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
            if (doc === null || doc.revokedAtMs !== null) return null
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
              scopes: [...doc.scopes]
            }
          }

          const state = yield* Ref.get(stateRef)
          const keyId = state.apiKeyIdByHash.get(keyHashSha256)
          if (!keyId) return null
          const doc = state.apiKeysById.get(keyId)
          if (!doc || doc.revokedAtMs !== null) return null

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
            scopes: [...doc.scopes]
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
        settleSwarmTurn,
        getSwarmEarningsSummary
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
      return yield* MeshService.makeEffect({
        creditLedger,
        swarmXp,
        desktopHostHub,
        surgeryMarketplace,
        ...(convexAdmin ? { convexAdmin } : {})
      })
    })
  )
}
