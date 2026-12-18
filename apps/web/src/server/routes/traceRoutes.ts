/**
 * Historical ATIF-v2.0 Trace Archive & Data-Mining HTTP routes (`/api/v1/traces*`).
 */
import { Effect, Layer, Schema } from "effect"
import { HttpRouter, HttpServerResponse } from "effect/http"
import {
  ATIF_TRACE_SOURCES,
  computeSha256Hex,
  upgradeAnyAtifToV2Jsonl,
  type AtifTraceSource
} from "@openagentsinc/shared/atif-traces.ts"
import {
  ConversationAccessSchema,
  isConversationAccess,
  type ConversationAccess
} from "@openagentsinc/shared/conversation-access.ts"
import { importConversationFromTraceId } from "../ConversationImportService.ts"
import { TraceArchiveStoreError } from "../TraceArchiveStore.ts"
import {
  ApiRouteSharedContext,
  ApiRouteSharedContextLive,
  decodeJsonBody,
  jsonError,
  jsonResponse,
  mapAnyError
} from "../http/apiRouteHelpers.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

const ROUTE_CHECK_TRACES: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/v1/traces/check",
  authScope: "authenticated",
  summary: "Check which ATIF trace digests already exist in the account trace archive"
}

const ROUTE_START_TRACE_UPLOAD: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/v1/traces/uploads",
  authScope: "authenticated",
  summary: "Initialize a chunked ATIF trace archive upload session"
}

const ROUTE_PUT_TRACE_CHUNK: DeclaredRouteSpec = {
  method: "PUT",
  path: "/api/v1/traces/uploads/:uploadId/chunks/:index",
  authScope: "authenticated",
  summary: "Upload an indexed chunk for an in-progress ATIF trace upload"
}

const ROUTE_COMPLETE_TRACE_UPLOAD: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/v1/traces/uploads/:uploadId/complete",
  authScope: "authenticated",
  summary: "Assemble, verify SHA-256/steps digest, and commit a chunked ATIF trace upload"
}

const ROUTE_INGEST_TRACE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/v1/traces",
  authScope: "authenticated",
  summary: "Ingest a raw JSONL or JSON-wrapped ATIF-v2.0 trace (auto-upgrading ATIF-v1.x) into the archive"
}

const ROUTE_UPGRADE_TRACES_V2: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/v1/traces/upgrade-v2",
  authScope: "authenticated",
  summary: "Upgrade legacy ATIF-v1.x archived traces owned by the account to ATIF-v2.0"
}

const ROUTE_SEARCH_TRACES: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/v1/traces/search",
  authScope: "authenticated",
  summary: "Full-text search across archived ATIF traces and step payloads"
}

const ROUTE_TRACE_STATS: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/v1/traces/stats",
  authScope: "authenticated",
  summary: "Compute aggregate ATIF trace archive counts, token usage, and error rates"
}

const ROUTE_LIST_TRACES: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/v1/traces",
  authScope: "authenticated",
  summary: "List archived ATIF traces filtered by source, project, model, tool, tag, or time range"
}

const ROUTE_GET_TRACE_RAW: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/v1/traces/:id/raw",
  authScope: "authenticated",
  summary: "Download raw JSONL ATIF trace artifact with digest headers"
}

const ROUTE_GET_TRACE_STEPS: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/v1/traces/:id/steps",
  authScope: "authenticated",
  summary: "Fetch paginated, filterable steps from an archived ATIF trace"
}

const ROUTE_GET_TRACE: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/v1/traces/:id",
  authScope: "authenticated",
  summary: "Fetch metadata summary for an archived ATIF trace"
}

const ROUTE_DELETE_TRACE: DeclaredRouteSpec = {
  method: "DELETE",
  path: "/api/v1/traces/:id",
  authScope: "authenticated",
  summary: "Delete an archived ATIF trace from the account archive"
}

const ROUTE_IMPORT_TRACE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/v1/traces/:id/import",
  authScope: "authenticated",
  summary: "Promote an archived ATIF trace into a live continuable cloud conversation in Convex"
}

export const TRACE_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_CHECK_TRACES,
  ROUTE_START_TRACE_UPLOAD,
  ROUTE_PUT_TRACE_CHUNK,
  ROUTE_COMPLETE_TRACE_UPLOAD,
  ROUTE_INGEST_TRACE,
  ROUTE_UPGRADE_TRACES_V2,
  ROUTE_SEARCH_TRACES,
  ROUTE_TRACE_STATS,
  ROUTE_LIST_TRACES,
  ROUTE_GET_TRACE_RAW,
  ROUTE_GET_TRACE_STEPS,
  ROUTE_GET_TRACE,
  ROUTE_DELETE_TRACE,
  ROUTE_IMPORT_TRACE
]

const parseAtifSourceParam = (raw: string | null): AtifTraceSource | undefined | "invalid" => {
  if (raw === null || raw.trim().length === 0 || raw.trim().toLowerCase() === "all") {
    return undefined
  }
  const v = raw.trim().toLowerCase()
  if ((ATIF_TRACE_SOURCES as ReadonlyArray<string>).includes(v)) {
    return v as AtifTraceSource
  }
  return "invalid"
}

const parseOptionalIntParam = (raw: string | null): number | undefined => {
  if (raw === null || raw.trim().length === 0) return undefined
  const n = Number(raw.trim())
  return Number.isFinite(n) ? Math.floor(n) : undefined
}

const parseOptionalBoolParam = (raw: string | null): boolean | undefined => {
  if (raw === null || raw.trim().length === 0) return undefined
  const v = raw.trim().toLowerCase()
  if (v === "true" || v === "1" || v === "yes") return true
  if (v === "false" || v === "0" || v === "no") return false
  return undefined
}

const parseTagsHeaderOrParam = (
  raw: string | null | undefined
): ReadonlyArray<string> | undefined => {
  if (!raw || raw.trim().length === 0) return undefined
  const list = raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
  return list.length > 0 ? list : undefined
}

export const TraceRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const {
      store,
      traceStore,
      authenticate
    } = yield* ApiRouteSharedContext

    return [
      declareRoute(
        ROUTE_CHECK_TRACES,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const body = yield* decodeJsonBody(
              Schema.Struct({ digests: Schema.Array(Schema.String) }),
              req
            )
            const existing = yield* traceStore.checkDigests(principal.accountId, body.digests)
            return yield* jsonResponse(
              { ok: true, existing },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_START_TRACE_UPLOAD,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const body = yield* decodeJsonBody(
              Schema.Struct({
                totalChunks: Schema.Number,
                totalBytes: Schema.Number,
                sha256: Schema.String,
                source: Schema.optional(Schema.String),
                externalSessionId: Schema.optional(Schema.String),
                project: Schema.optional(Schema.String),
                teamId: Schema.optional(Schema.String),
                access: Schema.optional(ConversationAccessSchema),
                memberAccountIds: Schema.optional(Schema.Array(Schema.String)),
                title: Schema.optional(Schema.String),
                tags: Schema.optional(Schema.Array(Schema.String))
              }),
              req
            )
            const receipt = yield* traceStore.startChunkedUpload(principal.accountId, {
              totalChunks: body.totalChunks,
              totalBytes: body.totalBytes,
              sha256: body.sha256,
              ...(body.source !== undefined ? { source: body.source } : {}),
              ...(body.externalSessionId !== undefined
                ? { externalSessionId: body.externalSessionId }
                : {}),
              ...(body.project !== undefined ? { project: body.project } : {}),
              ...(body.teamId !== undefined ? { teamId: body.teamId } : {}),
              ...(body.access !== undefined ? { access: body.access } : {}),
              ...(body.memberAccountIds !== undefined
                ? { memberAccountIds: body.memberAccountIds }
                : {}),
              ...(body.title !== undefined ? { title: body.title } : {}),
              ...(body.tags !== undefined ? { tags: body.tags } : {})
            })
            return yield* jsonResponse(
              { ok: true, ...receipt },
              201,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_PUT_TRACE_CHUNK,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const params = yield* HttpRouter.params
            const uploadId = (params["uploadId"] ?? "").trim()
            const rawIndex = (params["index"] ?? "").trim()
            const chunkIndex = /^\d+$/.test(rawIndex) ? Number(rawIndex) : -1
            if (uploadId.length === 0 || chunkIndex < 0) {
              return yield* jsonError(400, "Invalid uploadId or chunk index")
            }
            const data = yield* req.text.pipe(
              Effect.mapError(
                () => new TraceArchiveStoreError("Failed to read chunk body.", 400, "invalid_body")
              )
            )
            const expectedSha =
              typeof req.headers["x-chunk-sha256"] === "string"
                ? req.headers["x-chunk-sha256"].trim()
                : undefined
            const res = yield* traceStore.putUploadChunk(
              principal.accountId,
              uploadId,
              chunkIndex,
              data,
              expectedSha && expectedSha.length > 0 ? expectedSha : undefined
            )
            return yield* jsonResponse(res, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_COMPLETE_TRACE_UPLOAD,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const params = yield* HttpRouter.params
            const uploadId = (params["uploadId"] ?? "").trim()
            if (uploadId.length === 0) return yield* jsonError(400, "Invalid uploadId")
            const rawText = yield* req.text.pipe(Effect.orElseSucceed(() => ""))
            let expectedStepsDigest: string | undefined
            if (rawText.trim().length > 0) {
              try {
                const parsed = JSON.parse(rawText) as Record<string, unknown>
                if (typeof parsed["expectedStepsDigest"] === "string") {
                  expectedStepsDigest = parsed["expectedStepsDigest"]
                } else if (typeof parsed["stepsDigest"] === "string") {
                  expectedStepsDigest = parsed["stepsDigest"]
                }
              } catch {
                return yield* jsonError(400, "Invalid JSON body")
              }
            }
            const receipt = yield* traceStore.completeChunkedUpload(
              principal.accountId,
              uploadId,
              ...(expectedStepsDigest !== undefined ? [{ expectedStepsDigest }] : [])
            )
            return yield* jsonResponse(
              { ok: true, created: receipt.created, trace: receipt.trace },
              receipt.created ? 201 : 200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_INGEST_TRACE,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const url = new URL(req.url, "http://localhost")
            const contentType = (req.headers["content-type"] ?? "").toLowerCase()
            const rawText = yield* req.text.pipe(
              Effect.mapError(
                () => new TraceArchiveStoreError("Failed to read trace body.", 400, "invalid_body")
              )
            )

            const headerStr = (name: string): string | undefined => {
              const v = req.headers[name]
              return typeof v === "string" && v.trim().length > 0 ? v.trim() : undefined
            }

            let rawAtif = rawText
            let source = url.searchParams.get("source") ?? headerStr("x-atif-source")
            let externalSessionId =
              url.searchParams.get("external_session_id") ??
              url.searchParams.get("session_id") ??
              headerStr("x-atif-session-id")
            let project = url.searchParams.get("project") ?? headerStr("x-atif-project")
            let teamId =
              url.searchParams.get("teamId") ??
              url.searchParams.get("team_id") ??
              headerStr("x-atif-team-id")
            const rawAccessParam =
              url.searchParams.get("access") ?? headerStr("x-atif-access")
            let access: ConversationAccess | undefined = isConversationAccess(rawAccessParam)
              ? rawAccessParam
              : undefined
            let memberAccountIds = parseTagsHeaderOrParam(
              url.searchParams.get("memberAccountIds") ??
                url.searchParams.get("member_account_ids") ??
                headerStr("x-atif-members")
            )
            let title = url.searchParams.get("title") ?? headerStr("x-atif-title")
            let tags = parseTagsHeaderOrParam(
              url.searchParams.get("tags") ?? headerStr("x-atif-tags")
            )
            let expectedStepsDigest =
              url.searchParams.get("steps_digest") ?? headerStr("x-atif-steps-digest")
            let expectedArtifactSha256 =
              url.searchParams.get("artifact_sha256") ?? headerStr("x-atif-sha256")

            const isSingleJsonBody =
              /^application\/(?:[a-z0-9.+-]+\+)?json(?:\s*;|$)/.test(contentType) &&
              !contentType.includes("jsonl") &&
              !contentType.includes("ndjson")

            if (isSingleJsonBody) {
              let parsed: unknown
              try {
                parsed = JSON.parse(rawText)
              } catch {
                return yield* jsonError(400, "Invalid JSON request body")
              }
              if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
                const rec = parsed as Record<string, unknown>
                if (typeof rec["atif"] === "string") {
                  rawAtif = rec["atif"]
                  if (typeof rec["source"] === "string") source = rec["source"]
                  if (typeof rec["externalSessionId"] === "string") {
                    externalSessionId = rec["externalSessionId"]
                  }
                  if (typeof rec["project"] === "string") project = rec["project"]
                  if (typeof rec["teamId"] === "string") teamId = rec["teamId"]
                  else if (typeof rec["team_id"] === "string") teamId = rec["team_id"]
                  if (isConversationAccess(rec["access"])) access = rec["access"]
                  if (Array.isArray(rec["memberAccountIds"])) {
                    memberAccountIds = rec["memberAccountIds"].filter(
                      (m): m is string => typeof m === "string"
                    )
                  } else if (Array.isArray(rec["member_account_ids"])) {
                    memberAccountIds = rec["member_account_ids"].filter(
                      (m): m is string => typeof m === "string"
                    )
                  }
                  if (typeof rec["title"] === "string") title = rec["title"]
                  if (Array.isArray(rec["tags"])) {
                    tags = rec["tags"].filter((t): t is string => typeof t === "string")
                  }
                  if (typeof rec["expectedStepsDigest"] === "string") {
                    expectedStepsDigest = rec["expectedStepsDigest"]
                  }
                  if (typeof rec["expectedArtifactSha256"] === "string") {
                    expectedArtifactSha256 = rec["expectedArtifactSha256"]
                  }
                }
              }
            }

            const receipt = yield* traceStore.ingestTrace(principal.accountId, {
              rawAtif,
              ...(source ? { source } : {}),
              ...(externalSessionId ? { externalSessionId } : {}),
              ...(project ? { project } : {}),
              ...(teamId ? { teamId } : {}),
              ...(access !== undefined ? { access } : {}),
              ...(memberAccountIds ? { memberAccountIds } : {}),
              ...(title ? { title } : {}),
              ...(tags ? { tags } : {}),
              ...(expectedStepsDigest ? { expectedStepsDigest } : {}),
              ...(expectedArtifactSha256 ? { expectedArtifactSha256 } : {})
            })
            return yield* jsonResponse(
              { ok: true, created: receipt.created, trace: receipt.trace },
              receipt.created ? 201 : 200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_UPGRADE_TRACES_V2,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const body = yield* decodeJsonBody(
              Schema.Struct({
                teamId: Schema.optional(Schema.String),
                limit: Schema.optional(Schema.Number)
              }),
              req
            ).pipe(Effect.orElseSucceed(() => ({} as { teamId?: string; limit?: number })))
            if (!traceStore.upgradeLegacyTracesToV2) {
              return yield* jsonResponse(
                { ok: true, scanned: 0, upgraded: 0, alreadyV2: 0 },
                200,
                { "cache-control": "no-store" }
              )
            }
            const res = yield* traceStore.upgradeLegacyTracesToV2(principal.accountId, {
              ...(body.teamId !== undefined ? { teamId: body.teamId } : {}),
              ...(body.limit !== undefined ? { limit: body.limit } : {})
            })
            return yield* jsonResponse(
              { ok: true, ...res },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_SEARCH_TRACES,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const url = new URL(req.url, "http://localhost")
            const q = (url.searchParams.get("q") ?? url.searchParams.get("query") ?? "").trim()
            if (q.length === 0) {
              return yield* jsonError(400, "Query parameter 'q' is required")
            }
            const source = parseAtifSourceParam(url.searchParams.get("source"))
            if (source === "invalid") {
              return yield* jsonError(400, "Invalid source filter")
            }
            const project = url.searchParams.get("project") ?? undefined
            const teamId =
              url.searchParams.get("teamId") ?? url.searchParams.get("team_id") ?? undefined
            const model = url.searchParams.get("model") ?? undefined
            const tool = url.searchParams.get("tool") ?? undefined
            const tag = url.searchParams.get("tag") ?? undefined
            const errorsOnly = parseOptionalBoolParam(
              url.searchParams.get("errorsOnly") ?? url.searchParams.get("errors_only")
            )
            const limit = parseOptionalIntParam(url.searchParams.get("limit"))
            const maxMatchesPerTrace = parseOptionalIntParam(url.searchParams.get("maxMatches"))
            const result = yield* traceStore.searchTraces(principal.accountId, {
              query: q,
              ...(source !== undefined ? { source } : {}),
              ...(project ? { project } : {}),
              ...(teamId ? { teamId } : {}),
              ...(model ? { model } : {}),
              ...(tool ? { tool } : {}),
              ...(tag ? { tag } : {}),
              ...(errorsOnly !== undefined ? { errorsOnly } : {}),
              ...(limit !== undefined ? { limit } : {}),
              ...(maxMatchesPerTrace !== undefined ? { maxMatchesPerTrace } : {})
            })
            return yield* jsonResponse(
              { ok: true, ...result },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_TRACE_STATS,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const url = new URL(req.url, "http://localhost")
            const source = parseAtifSourceParam(url.searchParams.get("source"))
            if (source === "invalid") {
              return yield* jsonError(400, "Invalid source filter")
            }
            const project = url.searchParams.get("project") ?? undefined
            const stats = yield* traceStore.getTraceStats(principal.accountId, {
              ...(source !== undefined ? { source } : {}),
              ...(project ? { project } : {})
            })
            return yield* jsonResponse(
              { ok: true, stats },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_LIST_TRACES,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const url = new URL(req.url, "http://localhost")
            const source = parseAtifSourceParam(url.searchParams.get("source"))
            if (source === "invalid") {
              return yield* jsonError(400, "Invalid source filter")
            }
            const project = url.searchParams.get("project") ?? undefined
            const teamId =
              url.searchParams.get("teamId") ?? url.searchParams.get("team_id") ?? undefined
            const model = url.searchParams.get("model") ?? undefined
            const tool = url.searchParams.get("tool") ?? undefined
            const tag = url.searchParams.get("tag") ?? undefined
            const hasErrors = parseOptionalBoolParam(
              url.searchParams.get("hasErrors") ?? url.searchParams.get("has_errors")
            )
            const sinceMs = parseOptionalIntParam(url.searchParams.get("sinceMs"))
            const untilMs = parseOptionalIntParam(url.searchParams.get("untilMs"))
            const limit = parseOptionalIntParam(url.searchParams.get("limit"))
            const traces = yield* traceStore.listTraces(principal.accountId, {
              ...(source !== undefined ? { source } : {}),
              ...(project ? { project } : {}),
              ...(teamId ? { teamId } : {}),
              ...(model ? { model } : {}),
              ...(tool ? { tool } : {}),
              ...(tag ? { tag } : {}),
              ...(hasErrors !== undefined ? { hasErrors } : {}),
              ...(sinceMs !== undefined ? { sinceMs } : {}),
              ...(untilMs !== undefined ? { untilMs } : {}),
              ...(limit !== undefined ? { limit } : {})
            })
            return yield* jsonResponse(
              { ok: true, traces },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_GET_TRACE_RAW,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const params = yield* HttpRouter.params
            const traceId = (params["id"] ?? "").trim()
            if (traceId.length === 0) return yield* jsonError(400, "Invalid trace id")
            const url = new URL(req.url, "http://localhost")
            const wantV2 = (url.searchParams.get("format") ?? "").trim().toLowerCase() === "v2"
            const found = yield* traceStore.getTraceRaw(principal.accountId, traceId)
            if (!found) return yield* jsonError(404, "Trace not found")
            let bodyText = found.rawAtif
            let shaHeader = found.trace.artifactSha256
            if (wantV2) {
              const up = upgradeAnyAtifToV2Jsonl(found.rawAtif)
              if (up.ok) {
                bodyText = up.jsonl
                shaHeader = computeSha256Hex(bodyText)
              }
            }
            return HttpServerResponse.text(bodyText, {
              status: 200,
              headers: {
                "content-type": "application/jsonl; charset=utf-8",
                "cache-control": "private, no-store",
                "x-atif-sha256": shaHeader,
                "x-atif-steps-digest": found.trace.stepsDigest
              }
            })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_GET_TRACE_STEPS,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const params = yield* HttpRouter.params
            const traceId = (params["id"] ?? "").trim()
            if (traceId.length === 0) return yield* jsonError(400, "Invalid trace id")
            const url = new URL(req.url, "http://localhost")
            const offset = parseOptionalIntParam(url.searchParams.get("offset"))
            const limit = parseOptionalIntParam(url.searchParams.get("limit"))
            const rawStepSrc = (url.searchParams.get("source") ?? "").trim()
            const stepSource =
              rawStepSrc === "system" || rawStepSrc === "user" || rawStepSrc === "agent"
                ? rawStepSrc
                : undefined
            const tool = url.searchParams.get("tool") ?? undefined
            const errorsOnly = parseOptionalBoolParam(
              url.searchParams.get("errorsOnly") ?? url.searchParams.get("errors_only")
            )
            const query = url.searchParams.get("q") ?? url.searchParams.get("query") ?? undefined
            const page = yield* traceStore.getTraceSteps(principal.accountId, traceId, {
              ...(offset !== undefined ? { offset } : {}),
              ...(limit !== undefined ? { limit } : {}),
              ...(stepSource !== undefined ? { source: stepSource } : {}),
              ...(tool ? { tool } : {}),
              ...(errorsOnly !== undefined ? { errorsOnly } : {}),
              ...(query ? { query } : {})
            })
            if (!page) return yield* jsonError(404, "Trace not found")
            return yield* jsonResponse(
              { ok: true, ...page },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_GET_TRACE,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const params = yield* HttpRouter.params
            const traceId = (params["id"] ?? "").trim()
            if (traceId.length === 0) return yield* jsonError(400, "Invalid trace id")
            const trace = yield* traceStore.getTrace(principal.accountId, traceId)
            if (!trace) return yield* jsonError(404, "Trace not found")
            return yield* jsonResponse(
              { ok: true, trace },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_DELETE_TRACE,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const params = yield* HttpRouter.params
            const traceId = (params["id"] ?? "").trim()
            if (traceId.length === 0) return yield* jsonError(400, "Invalid trace id")
            const res = yield* traceStore.deleteTrace(principal.accountId, traceId)
            if (!res.deleted) return yield* jsonError(404, "Trace not found")
            return yield* jsonResponse(
              { ok: true, deleted: true, id: traceId },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_IMPORT_TRACE,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const params = yield* HttpRouter.params
            const traceId = (params["id"] ?? "").trim()
            if (traceId.length === 0) return yield* jsonError(400, "Invalid trace id")
            const body = yield* decodeJsonBody(
              Schema.Struct({
                title: Schema.optional(Schema.String),
                projectId: Schema.optional(Schema.String),
                teamId: Schema.optional(Schema.String),
                access: Schema.optional(ConversationAccessSchema),
                memberAccountIds: Schema.optional(Schema.Array(Schema.String)),
                workspace: Schema.optional(Schema.String),
                model: Schema.optional(Schema.String)
              }),
              req
            ).pipe(Effect.orElseSucceed(() => ({})))
            const imported = yield* importConversationFromTraceId(
              { store, traceStore },
              principal.accountId,
              traceId,
              body
            )
            return yield* jsonResponse(
              { ok: true, ...imported },
              201,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      )
    ]
  })
).pipe(Layer.provide(ApiRouteSharedContextLive))
