/**
 * Model Mesh Control-Plane Service (`#14625`, upgraded for 4-Plane `oa-fleet-router` v2 `OO-01` / `#14647`):
 *
 * Bridges Convex (`confect/mesh.{spec,impl}.ts`) with graceful in-memory fallback
 * and composes live `CreditLedgerService`, `DesktopHostHub`, and dynamic
 * `PLANE_0_OWNED` + `PLANE_3_PYLON_SWARM` (`SignedCacheAffinity`) routing snapshots
 * for `/api/mesh/*`, `/api/v1/inference`, and `oa_live_...` OpenAI-compatible
 * bearer API key authentication.
 *
 * Strict USD-only v1 contract (zero sats/Bitcoin/Lightning/Wallet fields in responses).
 * Strict Effect v4.2.0 (zero `console.*`, zero `Date.now()`, zero `*Unsafe`, zero `new Promise`).
 */
import { Clock, Context, Effect, Layer, Ref, Semaphore } from "effect"
import { formatUsdCredits } from "@openagentsinc/shared/credits.ts"
import type { DesktopHostPresence } from "@openagentsinc/shared/desktop-host.ts"
import type {
  MeshAccountOverviewSummary,
  MeshFleetSummary,
  MeshHostedPylon,
  MeshSwarmCategory,
  MeshSwarmModel,
  MeshTopologyEdge,
  MeshTopologyNode
} from "@openagentsinc/shared/mesh.ts"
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
import { createMeshApiKeysAndForgeHandlers } from "./mesh/meshApiKeysAndForgeHandlers.ts"
import { createMeshPirateFaceAndControlHandlers } from "./mesh/meshPirateFaceHandlers.ts"
import {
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
  type StoredSwarmPylonEntry
} from "./mesh/meshTypesAndCatalog.ts"
import { buildChildProcessEnv } from "./ServerEnvConfig.ts"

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
  SwarmTurnSettlementResult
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
        apiKeysById: new Map(),
        apiKeyIdByHash: new Map(),
        swarmPylonsById: new Map(),
        cacheAffinityByPeerId: new Map(),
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

          return { operatorAccountId, loraAuthorAccountId: null, loraRoyaltyBps: 0 }
        })

      const {
        listApiKeys,
        createApiKey,
        updateApiKey,
        revokeApiKey,
        verifyBearerApiKey,
        asApiKeyVerifier
      } = createMeshApiKeysAndForgeHandlers({
        convexAdmin,
        writeLock,
        stateRef,
        mapStorageErr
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
          const seededModels = PIRATEFACE_PINNED_CATALOG.length

          let accountSummary: MeshAccountOverviewSummary | null = null
          if (accountId !== null && accountId.trim().length > 0) {
            const [creditSummary, apiKeys, accountHosts] = yield* Effect.all([
              deps.creditLedger.getAccountSummary(accountId, nowMs),
              listApiKeys(accountId),
              deps.desktopHostHub.listAllHostsSnapshot
                ? Effect.succeed(
                    snapshotHosts
                      .filter((entry) => entry.accountId === accountId)
                      .map((entry) => entry.host)
                  )
                : listAccountHostsSafe(accountId)
            ])
            const hostPostures = accountHosts.map(toHostPosture)
            accountSummary = {
              accountId,
              balanceUsdMicros: creditSummary.balanceUsdMicros,
              balanceCents: microsToCents(creditSummary.balanceUsdMicros),
              balanceFormatted: formatUsdCredits(creditSummary.balanceUsdMicros),
              claimableRewardMicros: 0,
              claimableCents: 0,
              earning: false,
              overallLevel: 1,
              totalXp: 0,
              pairedHostsCount: hostPostures.length,
              onlineHostsCount: hostPostures.filter((h) => h.online).length,
              activeApiKeysCount: apiKeys.filter((k) => k.revokedAtMs === null).length,
              activeForgeJobsCount: 0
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

          const combinedCatalog: ReadonlyArray<PirateFaceCatalogEntry> = PIRATEFACE_PINNED_CATALOG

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
        dispatchRemoteSwarmControl
      } = createMeshPirateFaceAndControlHandlers({
        deps,
        stateRef,
        pfBaseUrl,
        pfFetch,
        pfTimeoutMs,
        pfSwrFreshMs,
        pfSwrStaleMs,
        effectiveFleetEnv,
        listAccountHostsSafe
      })

      return MeshService.of({
        persistenceMode,
        getOverview,
        getTopology,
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
        dispatchRemoteSwarmControl
      })
    })

  static readonly layerFromEnv: Layer.Layer<
    MeshService,
    never,
    CreditLedgerService | DesktopHostHub
  > = Layer.effect(
    MeshService,
    Effect.gen(function*() {
      const creditLedger = yield* CreditLedgerService
      const desktopHostHub = yield* DesktopHostHub
      const convexEnv = resolveConvexAdminEnv()
      const convexAdmin = convexEnv !== null ? ConvexAdminClient.make(convexEnv) : undefined
      const nostrPublisher = yield* makeNostrRelayPublisher()
      const procEnv = buildChildProcessEnv()
      return yield* MeshService.makeEffect({
        creditLedger,
        desktopHostHub,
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
