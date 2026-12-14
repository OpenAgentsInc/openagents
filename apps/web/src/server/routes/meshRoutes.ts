/**
 * Model Mesh HTTP Routes (`/api/mesh/*`, `#14625`).
 *
 * Security & policy invariants:
 *  - Every route declares an explicit static `authScope` in `routeAuth.ts`.
 *  - Every response sets `Cache-Control: no-store`.
 *  - `GET /api/mesh/overview` is `public` and returns `account: null` when unauthenticated;
 *    when authenticated, it enriches the response with account-scoped metrics.
 *  - All other routes require authentication and enforce strict account ownership isolation.
 *  - Strict USD-only v1 responses (zero sats/Bitcoin/Lightning/Wallet fields).
 */
import { Clock, Effect } from "effect"
import { HttpRouter, type HttpServerRequest } from "effect/http"
import {
  CreateMeshApiKeyRequestSchema,
  CreateMeshForgeJobRequestSchema,
  MESH_FORGE_JOB_STATUSES,
  MeshPirateFaceBySha256RequestSchema,
  MeshRemoteSwarmControlRequestSchema,
  UpdateMeshApiKeyRequestSchema,
  UpdateMeshEarnPreferencesRequestSchema,
  type MeshForgeJobStatus
} from "@openagentsinc/shared/mesh.ts"
import { Auth } from "../Auth.ts"
import { decodeJsonBody, jsonResponse, mapAnyError } from "../http/apiRouteHelpers.ts"
import { MeshService, MeshServiceError } from "../MeshService.ts"
import {
  MeshAnnouncePylonRequestSchema,
  MeshRecordCacheAffinityRequestSchema,
  normalizeAnnouncedSwarmPylon,
  normalizeCacheAffinityHint
} from "../lib/meshSwarmPylonStore.ts"
import {
  TassadarRolloutBudgetGrantRequestSchema,
  TassadarRolloutBundleSubmissionSchema,
  TassadarRolloutLeaseRequestSchema,
  TassadarRolloutValidationRequestSchema
} from "../lib/tassadarTraceFactory.ts"
import {
  declareRoute,
  MESH_ROUTE_AUTH_SPECS,
  MESH_ROUTE_SPECS
} from "./routeAuth.ts"

export { MESH_ROUTE_SPECS }

const NO_STORE_HEADERS = { "cache-control": "no-store" } as const
const PIRATEFACE_SWR_HEADERS = {
  "cache-control": "public, max-age=60, stale-while-revalidate=240"
} as const

const mapMeshError = (err: unknown) => {
  if (err instanceof MeshServiceError) {
    return jsonResponse({ error: err.message, code: err.code }, err.status, NO_STORE_HEADERS)
  }
  return mapAnyError(err)
}

const readRequiredParam = (key: string) =>
  HttpRouter.params.pipe(
    Effect.flatMap((params) => {
      const raw = (params[key] ?? "").trim()
      return raw.length > 0
        ? Effect.succeed(raw)
        : Effect.fail(new MeshServiceError(`Missing path parameter "${key}".`, 400, "invalid_input"))
    })
  )

const isMeshForgeJobStatus = (value: string): value is MeshForgeJobStatus =>
  (MESH_FORGE_JOB_STATUSES as ReadonlyArray<string>).includes(value)

export const MeshRoutes = HttpRouter.addAll(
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
      declareRoute(MESH_ROUTE_AUTH_SPECS.overview, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req).pipe(Effect.orElseSucceed(() => null))
          const overview = yield* mesh.getOverview(principal?.accountId ?? null)
          return yield* jsonResponse(overview, 200, NO_STORE_HEADERS)
        }).pipe(Effect.catch((err) => mapMeshError(err)))
      ),

      declareRoute(MESH_ROUTE_AUTH_SPECS.earnStatus, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const status = yield* mesh.getEarnStatus(principal.accountId)
          return yield* jsonResponse(status, 200, NO_STORE_HEADERS)
        }).pipe(Effect.catch((err) => mapMeshError(err)))
      ),

      declareRoute(MESH_ROUTE_AUTH_SPECS.updateEarnPreferences, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* decodeJsonBody(UpdateMeshEarnPreferencesRequestSchema, req)
          const updated = yield* mesh.updateEarnPreferences(principal.accountId, body)
          return yield* jsonResponse(updated, 200, NO_STORE_HEADERS)
        }).pipe(Effect.catch((err) => mapMeshError(err)))
      ),

      declareRoute(MESH_ROUTE_AUTH_SPECS.topology, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const topology = yield* mesh.getTopology(principal.accountId)
          return yield* jsonResponse(topology, 200, NO_STORE_HEADERS)
        }).pipe(Effect.catch((err) => mapMeshError(err)))
      ),

      declareRoute(MESH_ROUTE_AUTH_SPECS.listForgeJobs, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const url = new URL(req.url, "http://localhost")
          const rawStatus = (url.searchParams.get("status") ?? "").trim().toLowerCase()
          let statusFilter: MeshForgeJobStatus | undefined
          if (rawStatus.length > 0 && rawStatus !== "all") {
            if (!isMeshForgeJobStatus(rawStatus)) {
              return yield* Effect.fail(
                new MeshServiceError(
                  `Invalid status filter "${rawStatus}". Expected one of: ${MESH_FORGE_JOB_STATUSES.join(", ")}.`,
                  400,
                  "invalid_input"
                )
              )
            }
            statusFilter = rawStatus
          }
          const jobs = yield* mesh.listForgeJobs(principal.accountId, {
            ...(statusFilter !== undefined ? { status: statusFilter } : {})
          })
          return yield* jsonResponse({ jobs }, 200, NO_STORE_HEADERS)
        }).pipe(Effect.catch((err) => mapMeshError(err)))
      ),

      declareRoute(MESH_ROUTE_AUTH_SPECS.createForgeJob, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* decodeJsonBody(CreateMeshForgeJobRequestSchema, req)
          const created = yield* mesh.createForgeJob(principal.accountId, body)
          return yield* jsonResponse(created, 201, NO_STORE_HEADERS)
        }).pipe(Effect.catch((err) => mapMeshError(err)))
      ),

      declareRoute(MESH_ROUTE_AUTH_SPECS.getForgeJob, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const jobId = yield* readRequiredParam("id")
          const job = yield* mesh.getForgeJob(principal.accountId, jobId)
          return yield* jsonResponse(job, 200, NO_STORE_HEADERS)
        }).pipe(Effect.catch((err) => mapMeshError(err)))
      ),

      declareRoute(MESH_ROUTE_AUTH_SPECS.listApiKeys, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const keys = yield* mesh.listApiKeys(principal.accountId)
          return yield* jsonResponse({ keys }, 200, NO_STORE_HEADERS)
        }).pipe(Effect.catch((err) => mapMeshError(err)))
      ),

      declareRoute(MESH_ROUTE_AUTH_SPECS.createApiKey, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* decodeJsonBody(CreateMeshApiKeyRequestSchema, req)
          const created = yield* mesh.createApiKey(principal.accountId, body, {
            createdByName: principal.label || principal.email || "Member"
          })
          return yield* jsonResponse(created, 201, NO_STORE_HEADERS)
        }).pipe(Effect.catch((err) => mapMeshError(err)))
      ),

      declareRoute(MESH_ROUTE_AUTH_SPECS.updateApiKey, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const keyId = yield* readRequiredParam("id")
          const body = yield* decodeJsonBody(UpdateMeshApiKeyRequestSchema, req)
          const updated = yield* mesh.updateApiKey(principal.accountId, keyId, body)
          return yield* jsonResponse(updated, 200, NO_STORE_HEADERS)
        }).pipe(Effect.catch((err) => mapMeshError(err)))
      ),

      declareRoute(MESH_ROUTE_AUTH_SPECS.revokeApiKey, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const keyId = yield* readRequiredParam("id")
          const revoked = yield* mesh.revokeApiKey(principal.accountId, keyId)
          return yield* jsonResponse(revoked, 200, NO_STORE_HEADERS)
        }).pipe(Effect.catch((err) => mapMeshError(err)))
      ),

      declareRoute(MESH_ROUTE_AUTH_SPECS.piratefacePyramid, () =>
        Effect.gen(function*() {
          const pyramid = yield* mesh.getPirateFacePyramid()
          return yield* jsonResponse(pyramid, 200, PIRATEFACE_SWR_HEADERS)
        }).pipe(Effect.catch((err) => mapMeshError(err)))
      ),

      declareRoute(MESH_ROUTE_AUTH_SPECS.piratefaceSearch, (req) =>
        Effect.gen(function*() {
          const url = new URL(req.url, "http://localhost")
          const query = url.searchParams.get("q") ?? ""
          const category = url.searchParams.get("category") ?? undefined
          const results = yield* mesh.searchPirateFace({ query, category })
          return yield* jsonResponse(results, 200, PIRATEFACE_SWR_HEADERS)
        }).pipe(Effect.catch((err) => mapMeshError(err)))
      ),

      declareRoute(MESH_ROUTE_AUTH_SPECS.piratefaceBySha256, (req) =>
        Effect.gen(function*() {
          const body = yield* decodeJsonBody(MeshPirateFaceBySha256RequestSchema, req)
          const resolved = yield* mesh.lookupPirateFaceBySha256(body.hashes)
          return yield* jsonResponse(resolved, 200, NO_STORE_HEADERS)
        }).pipe(Effect.catch((err) => mapMeshError(err)))
      ),

      declareRoute(MESH_ROUTE_AUTH_SPECS.piratefaceBySha256Query, (req) =>
        Effect.gen(function*() {
          const url = new URL(req.url, "http://localhost")
          const rawSha = (url.searchParams.get("sha256") ?? "").trim().toLowerCase()
          const resolved = yield* mesh.lookupPirateFaceBySha256(rawSha.length > 0 ? [rawSha] : [])
          const rows = resolved.results[rawSha] ?? []
          const first = rows[0] ?? null
          const listed =
            resolved.listedBySha256?.[rawSha] === true ||
            rows.some((row) => row.listed === true)
          return yield* jsonResponse(
            {
              ...resolved,
              sha256: rawSha,
              listed,
              seeders: listed ? (first?.seeders ?? 0) : 0,
              btmh: first?.btmh ?? null,
              piecesRoot: first?.piecesRoot ?? null,
              rows
            },
            200,
            PIRATEFACE_SWR_HEADERS
          )
        }).pipe(Effect.catch((err) => mapMeshError(err)))
      ),

      declareRoute(MESH_ROUTE_AUTH_SPECS.remoteSwarmControl, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* decodeJsonBody(MeshRemoteSwarmControlRequestSchema, req)
          const dispatched = yield* mesh.dispatchRemoteSwarmControl(principal.accountId, body)
          return yield* jsonResponse(dispatched, 200, NO_STORE_HEADERS)
        }).pipe(Effect.catch((err) => mapMeshError(err)))
      ),

      declareRoute(MESH_ROUTE_AUTH_SPECS.publishForgeJob, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const jobId = yield* readRequiredParam("id")
          const published = yield* mesh.publishForgeJobToPirateFace(principal.accountId, jobId)
          return yield* jsonResponse(published, 200, NO_STORE_HEADERS)
        }).pipe(Effect.catch((err) => mapMeshError(err)))
      ),

      declareRoute(MESH_ROUTE_AUTH_SPECS.fundRollout, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* decodeJsonBody(TassadarRolloutBudgetGrantRequestSchema, req)
          const grant = yield* mesh.authorizeRolloutBudget(principal.accountId, body)
          return yield* jsonResponse(grant, 201, NO_STORE_HEADERS)
        }).pipe(Effect.catch((err) => mapMeshError(err)))
      ),

      declareRoute(MESH_ROUTE_AUTH_SPECS.leaseRollout, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* decodeJsonBody(TassadarRolloutLeaseRequestSchema, req)
          const lease = yield* mesh.leaseRolloutBatch(principal.accountId, body)
          return yield* jsonResponse(lease, 201, NO_STORE_HEADERS)
        }).pipe(Effect.catch((err) => mapMeshError(err)))
      ),

      declareRoute(MESH_ROUTE_AUTH_SPECS.validateRollout, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* decodeJsonBody(TassadarRolloutValidationRequestSchema, req)
          const receipt = yield* mesh.validateRolloutBundle(principal.accountId, body)
          return yield* jsonResponse(receipt, 201, NO_STORE_HEADERS)
        }).pipe(Effect.catch((err) => mapMeshError(err)))
      ),

      declareRoute(MESH_ROUTE_AUTH_SPECS.submitRollout, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* decodeJsonBody(TassadarRolloutBundleSubmissionSchema, req)
          const result = yield* mesh.submitRolloutBundle({
            ...body,
            callerAccountId: principal.accountId,
            workerAccountId: body.workerAccountId ?? principal.accountId
          })
          const httpStatus = result.ok ? 201 : result.strikeRecorded ? 422 : 400
          return yield* jsonResponse(result, httpStatus, NO_STORE_HEADERS)
        }).pipe(Effect.catch((err) => mapMeshError(err)))
      ),

      declareRoute(MESH_ROUTE_AUTH_SPECS.announcePylon, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* decodeJsonBody(MeshAnnouncePylonRequestSchema, req)
          const nowMs = yield* Clock.currentTimeMillis
          const normalized = normalizeAnnouncedSwarmPylon(body, nowMs)
          if (!normalized.ok) {
            return yield* Effect.fail(
              new MeshServiceError(normalized.message, 400, "invalid_input")
            )
          }
          const pylon = yield* mesh.upsertSwarmPylon(normalized.candidate, {
            ownerAccountId: principal.accountId,
            ...(normalized.beaconEventJson !== undefined
              ? { beaconEventJson: normalized.beaconEventJson }
              : {})
          })
          return yield* jsonResponse({ ok: true, pylon }, 201, NO_STORE_HEADERS)
        }).pipe(Effect.catch((err) => mapMeshError(err)))
      ),

      declareRoute(MESH_ROUTE_AUTH_SPECS.removePylon, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const pylonId = yield* readRequiredParam("id")
          const removed = yield* mesh.removeSwarmPylon(pylonId, {
            callerAccountId: principal.accountId
          })
          return yield* jsonResponse({ ok: true, pylonId, removed }, 200, NO_STORE_HEADERS)
        }).pipe(Effect.catch((err) => mapMeshError(err)))
      ),

      declareRoute(MESH_ROUTE_AUTH_SPECS.recordCacheAffinity, (req) =>
        Effect.gen(function*() {
          yield* authenticate(req)
          const body = yield* decodeJsonBody(MeshRecordCacheAffinityRequestSchema, req)
          const hint = normalizeCacheAffinityHint(body)
          const accepted = yield* mesh.recordSwarmCacheAffinity(hint)
          return yield* jsonResponse(
            { ok: accepted, accepted, peerId: hint.peerId },
            accepted ? 200 : 422,
            NO_STORE_HEADERS
          )
        }).pipe(Effect.catch((err) => mapMeshError(err)))
      )
    ]
  })
)
