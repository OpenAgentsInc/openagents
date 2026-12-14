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
import { Clock, Context, Effect, Layer, Ref, Semaphore } from "effect"
import { HttpRouter, type HttpServerRequest } from "effect/http"
import { formatUsdCredits } from "@openagentsinc/shared/credits.ts"
import type { DesktopHostPresence } from "@openagentsinc/shared/desktop-host.ts"
import type {
  MeshAccountOverviewSummary,
  MeshActivityItem,
  MeshEarnClassSummary,
  MeshEarnPreferences,
  MeshFleetSummary,
  MeshHostedPylon,
  MeshSwarmCategory,
  MeshSwarmModel,
  MeshTopologyEdge,
  MeshTopologyNode
} from "@openagentsinc/shared/mesh.ts"
import { Auth } from "./Auth.ts"
import { decodeJsonBody, jsonResponse, mapAnyError } from "./http/apiRouteHelpers.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routes/routeAuth.ts"
import { BehavioralSurgeryMarketplaceService } from "./BehavioralSurgeryMarketplaceService.ts"
import { ConvexAdminClient, resolveConvexAdminEnv } from "./ConvexAdminClient.ts"
import { CreditLedgerService } from "./CreditLedgerService.ts"
import { DesktopHostHub } from "./DesktopHostHub.ts"
import {
  listActiveSwarmPylonsFromConvex,
  recordSwarmCacheAffinityInConvex,
  removeSwarmPylonInConvex,
  upsertSwarmPylonInConvex
} from "./lib/meshSwarmPylonStore.ts"
import { makeNostrRelayPublisher } from "./lib/nostrRelayPublisher.ts"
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
import {
  makeTassadarTraceFactory,
  TassadarRolloutBudgetGrantRequestSchema,
  TassadarRolloutBundleSubmissionSchema,
  TassadarRolloutLeaseRequestSchema,
  TassadarRolloutValidationRequestSchema,
  type TassadarPeerStrikeRecord,
  type TassadarRolloutBudgetGrant,
  type TassadarRolloutBudgetGrantRequest,
  type TassadarRolloutBundleSubmission,
  type TassadarRolloutLease,
  type TassadarRolloutLeaseRequest,
  type TassadarRolloutSubmitResult,
  type TassadarShardManifest,
  type TassadarTraceFactoryError
} from "./lib/tassadarTraceFactory.ts"
import { createMeshApiKeysAndForgeHandlers } from "./mesh/meshApiKeysAndForgeHandlers.ts"
import { createMeshPirateFaceAndControlHandlers } from "./mesh/meshPirateFaceHandlers.ts"
import {
  defaultPreferences,
  formatByteSize,
  MESH_SUPPORTED_MODELS,
  MeshServiceError,
  microsToCents,
  PIRATEFACE_DEFAULT_BASE_URL,
  PIRATEFACE_DEFAULT_SWR_FRESH_MS,
  PIRATEFACE_DEFAULT_SWR_STALE_MS,
  PIRATEFACE_DEFAULT_TIMEOUT_MS,
  PIRATEFACE_MAX_TIMEOUT_MS,
  PIRATEFACE_PINNED_CATALOG,
  readFleetEnvFromConfigEffect,
  resolve4PlaneCloudBackends,
  toHostPosture,
  type MemoryMeshState,
  type MeshRoutingCandidatesSnapshot,
  type MeshServiceApi,
  type MeshServiceDependencies,
  type MeshServiceErrorCode,
  type PirateFaceCatalogEntry,
  type StoredMeshEarnPreferencesDoc,
  type StoredSwarmPylonEntry
} from "./mesh/meshTypesAndCatalog.ts"
import { buildChildProcessEnv } from "./ServerEnvConfig.ts"
import { SwarmXpRewardsService } from "./SwarmXpRewardsService.ts"

export {
  MESH_SUPPORTED_MODELS,
  MeshServiceError,
  PIRATEFACE_PINNED_CATALOG,
  resolve4PlaneCloudBackends,
  type MeshRoutingCandidatesSnapshot,
  type MeshServiceApi,
  type MeshServiceDependencies,
  type MeshServiceErrorCode
}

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

      const {
        listApiKeys,
        listForgeJobs,
        createForgeJob,
        getForgeJob,
        createApiKey,
        updateApiKey,
        revokeApiKey,
        verifyBearerApiKey,
        asApiKeyVerifier
      } = createMeshApiKeysAndForgeHandlers({
        deps,
        convexAdmin,
        writeLock,
        stateRef,
        mapStorageErr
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
              models: ["openagents/pq4a", "mesh-moa"]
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

      const {
        getPirateFacePyramid,
        searchPirateFace,
        lookupPirateFaceBySha256,
        dispatchRemoteSwarmControl,
        publishForgeJobToPirateFace
      } = createMeshPirateFaceAndControlHandlers({
        deps,
        writeLock,
        stateRef,
        pfBaseUrl,
        pfFetch,
        pfTimeoutMs,
        pfSwrFreshMs,
        pfSwrStaleMs,
        effectiveFleetEnv,
        listAccountHostsSafe,
        getForgeJob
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
      const procEnv = buildChildProcessEnv()
      return yield* MeshService.makeEffect({
        creditLedger,
        swarmXp,
        desktopHostHub,
        surgeryMarketplace,
        nostrPublisher,
        fleetEnv: procEnv,
        ...(procEnv["OPENAGENTS_PF_API"]
          ? { piratefaceBaseUrl: procEnv["OPENAGENTS_PF_API"] }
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
