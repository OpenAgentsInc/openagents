/**
 * Cloud Conversation Sync, Internal Sandbox Callback/Recovery, Usage Summary, Credit Ledger, and Account SSE routes.
 */
import { Duration, Effect, Layer, Schedule, Schema, Stream } from "effect"
import { HttpRouter, HttpServerResponse } from "effect/http"
import {
  CC_CONV_DETAIL_SCHEMA,
  CC_CONV_LIST_SCHEMA,
  CloudSyncEventInput,
  CloudSyncRequest,
  CreateConversationRequest,
  foldCloudEventsToSnapshot,
  UpdateConversationMetaRequest
} from "@openagentsinc/shared/cloud-wire.ts"
import {
  computeCloudTurnCostBreakdown,
  isManagedProviderAccountId,
  resolveBillingAccountId,
  teamCreditAccountId,
  usdMicrosToCostMsat
} from "@openagentsinc/shared/credits.ts"
import { parseUsageLimitFromCloudEvent } from "@openagentsinc/shared/provider-adapter-core.ts"
import {
  isConversationRunning,
  isNonEmptyConversation,
  parseWorkspaceCheckpoint
} from "@openagentsinc/shared/turn-recovery.ts"
import {
  ImportConversationFormatSchema,
  type ImportConversationFormat
} from "@openagentsinc/shared/atif-conversation-import.ts"
import {
  ConversationAccessSchema,
  type ConversationAccess
} from "@openagentsinc/shared/conversation-access.ts"
import {
  ConversationImportError,
  decodeImportContent,
  importConversationFromRaw,
  importConversationsBatch,
  MAX_DECODED_IMPORT_CONTENT_BYTES,
  previewConversationImportOnServer,
  validateImportTargetScope
} from "../ConversationImportService.ts"
import { loadAllConversationEvents } from "../SessionEventStore.ts"
import {
  ApiRouteSharedContext,
  ApiRouteSharedContextLive,
  decodeJsonBody,
  encodeSseFrame,
  jsonError,
  jsonResponse,
  mapAnyError,
  parseCursor,
  readSessionId,
  reapStaleConversations,
  resolveSandboxCallbackUrl,
  sanitizeStaleConversation,
  sseHeaders,
  ssePing,
  verifySandboxBridgeToken
} from "../http/apiRouteHelpers.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

const ROUTE_LIST_CONVERSATIONS: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/v1/conversations",
  authScope: "authenticated",
  summary: "List account or team/project conversations with stale-turn reaping"
}

const ROUTE_CREATE_CONVERSATION: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/v1/conversations",
  authScope: "authenticated",
  summary: "Create a new cloud-synced conversation record"
}

const ROUTE_IMPORT_CONVERSATION: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/v1/conversations/import",
  authScope: "authenticated",
  summary: "Import an ATIF-v1.8 or multi-harness conversation into Convex for OpenAgents Cloud continuation"
}

const ROUTE_IMPORT_CONVERSATIONS_BATCH: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/v1/conversations/import/batch",
  authScope: "authenticated",
  summary: "Batch-import or dry-run preview multiple local coding conversations with KMS/CMEK encryption and team ACLs"
}

const ROUTE_START_CONVERSATION_IMPORT_UPLOAD: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/v1/conversations/import/uploads",
  authScope: "authenticated",
  summary: "Start an account-scoped, encrypted multi-part conversation import upload session"
}

const ROUTE_PUT_CONVERSATION_IMPORT_UPLOAD_PART: DeclaredRouteSpec = {
  method: "PUT",
  path: "/api/v1/conversations/import/uploads/:uploadId/parts/:index",
  authScope: "authenticated",
  summary: "Idempotently upload one encrypted part of a multi-part conversation import"
}

const ROUTE_COMPLETE_CONVERSATION_IMPORT_UPLOAD: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/v1/conversations/import/uploads/:uploadId/complete",
  authScope: "authenticated",
  summary: "Join encrypted parts, decode content, run single-conversation import or dry-run preview, and delete parts"
}

const ROUTE_ABORT_CONVERSATION_IMPORT_UPLOAD: DeclaredRouteSpec = {
  method: "DELETE",
  path: "/api/v1/conversations/import/uploads/:uploadId",
  authScope: "authenticated",
  summary: "Abort an in-progress multi-part conversation import upload and delete its parts"
}

const ROUTE_SANDBOX_EVENTS: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/internal/sandbox/events",
  authScope: "internal_secret",
  summary: "Ingest sandbox turn event batches and apply managed cloud turn metering"
}

const ROUTE_SANDBOX_CHECKPOINT: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/internal/sandbox/checkpoint",
  authScope: "internal_secret",
  summary: "Persist a sandbox workspace git checkpoint for durable turn recovery"
}

const ROUTE_SANDBOX_RECOVER: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/internal/sandbox/recover",
  authScope: "internal_secret",
  summary: "Trigger active turn recovery when a sandbox bridge starts or reconnects"
}

const ROUTE_GET_CONVERSATION: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/v1/conversations/:id",
  authScope: "authenticated",
  summary: "Fetch conversation metadata, event log, and folded session snapshot"
}

const ROUTE_PATCH_CONVERSATION_META: DeclaredRouteSpec = {
  method: "PATCH",
  path: "/api/v1/conversations/:id/meta",
  authScope: "authenticated",
  summary: "Update conversation title, pin/archive flags, or workspace metadata"
}

const ROUTE_LIST_CONVERSATION_EVENTS: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/v1/conversations/:id/events",
  authScope: "authenticated",
  summary: "List incremental conversation events after a cursor event id"
}

const ROUTE_STREAM_CONVERSATION: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/v1/conversations/:id/stream",
  authScope: "authenticated",
  summary: "Stream incremental conversation events over Server-Sent Events"
}

const ROUTE_APPLY_SYNC: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/v1/sync",
  authScope: "authenticated",
  summary: "Apply an idempotent client cloud-sync event batch"
}

const ROUTE_USAGE_SUMMARY: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/v1/usage/summary",
  authScope: "authenticated",
  summary: "Fetch daily/monthly token & USD usage summary, credit balance, and active run count"
}

const ROUTE_CREDITS_LEDGER: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/v1/credits/ledger",
  authScope: "authenticated",
  summary: "List paginated USD credit ledger entries and account balance"
}

const ROUTE_ACCOUNT_STREAM: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/v1/account/stream",
  authScope: "authenticated",
  summary: "Stream account-wide conversation and state change notifications over SSE"
}

export const CONVERSATION_SYNC_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_LIST_CONVERSATIONS,
  ROUTE_CREATE_CONVERSATION,
  ROUTE_IMPORT_CONVERSATION,
  ROUTE_IMPORT_CONVERSATIONS_BATCH,
  ROUTE_START_CONVERSATION_IMPORT_UPLOAD,
  ROUTE_PUT_CONVERSATION_IMPORT_UPLOAD_PART,
  ROUTE_COMPLETE_CONVERSATION_IMPORT_UPLOAD,
  ROUTE_ABORT_CONVERSATION_IMPORT_UPLOAD,
  ROUTE_SANDBOX_EVENTS,
  ROUTE_SANDBOX_CHECKPOINT,
  ROUTE_SANDBOX_RECOVER,
  ROUTE_GET_CONVERSATION,
  ROUTE_PATCH_CONVERSATION_META,
  ROUTE_LIST_CONVERSATION_EVENTS,
  ROUTE_STREAM_CONVERSATION,
  ROUTE_APPLY_SYNC,
  ROUTE_USAGE_SUMMARY,
  ROUTE_CREDITS_LEDGER,
  ROUTE_ACCOUNT_STREAM
]

const SandboxEventsIngestRequest = Schema.Struct({
  accountId: Schema.String,
  conversation: Schema.String,
  turn: Schema.String,
  operation: Schema.String,
  model: Schema.optional(Schema.String),
  workspace: Schema.optional(Schema.String),
  providerAccountId: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
  events: Schema.Array(CloudSyncEventInput)
})

const SandboxCheckpointRequest = Schema.Struct({
  accountId: Schema.String,
  conversation: Schema.String,
  turn: Schema.String,
  checkpoint: Schema.Unknown
})

const ImportContentEncodingSchema = Schema.Literals(["identity", "gzip+base64"])

const ImportConversationEnvelopeRequest = Schema.Struct({
  content: Schema.String,
  contentEncoding: Schema.optional(ImportContentEncodingSchema),
  format: Schema.optional(ImportConversationFormatSchema),
  source: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
  projectId: Schema.optional(Schema.String),
  teamId: Schema.optional(Schema.String),
  access: Schema.optional(ConversationAccessSchema),
  memberAccountIds: Schema.optional(Schema.Array(Schema.String)),
  tags: Schema.optional(Schema.Array(Schema.String)),
  workspace: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  redact: Schema.optional(Schema.Boolean),
  archiveTrace: Schema.optional(Schema.Boolean),
  dryRun: Schema.optional(Schema.Boolean)
})

const ImportConversationsBatchEnvelopeRequest = Schema.Struct({
  items: Schema.Array(ImportConversationEnvelopeRequest),
  teamId: Schema.optional(Schema.String),
  projectId: Schema.optional(Schema.String),
  access: Schema.optional(ConversationAccessSchema),
  memberAccountIds: Schema.optional(Schema.Array(Schema.String)),
  tags: Schema.optional(Schema.Array(Schema.String)),
  redact: Schema.optional(Schema.Boolean),
  archiveTrace: Schema.optional(Schema.Boolean),
  dryRun: Schema.optional(Schema.Boolean)
})

const StartConversationImportUploadRequest = Schema.Struct({
  contentEncoding: Schema.optional(ImportContentEncodingSchema),
  format: Schema.optional(ImportConversationFormatSchema),
  source: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
  projectId: Schema.optional(Schema.String),
  teamId: Schema.optional(Schema.String),
  access: Schema.optional(ConversationAccessSchema),
  memberAccountIds: Schema.optional(Schema.Array(Schema.String)),
  tags: Schema.optional(Schema.Array(Schema.String)),
  workspace: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  redact: Schema.optional(Schema.Boolean),
  archiveTrace: Schema.optional(Schema.Boolean)
})

const CompleteConversationImportUploadRequest = Schema.Struct({
  partCount: Schema.Number,
  sha256: Schema.optional(Schema.String),
  dryRun: Schema.optional(Schema.Boolean),
  contentEncoding: Schema.optional(ImportContentEncodingSchema),
  format: Schema.optional(ImportConversationFormatSchema),
  source: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
  projectId: Schema.optional(Schema.String),
  teamId: Schema.optional(Schema.String),
  access: Schema.optional(ConversationAccessSchema),
  memberAccountIds: Schema.optional(Schema.Array(Schema.String)),
  tags: Schema.optional(Schema.Array(Schema.String)),
  workspace: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  redact: Schema.optional(Schema.Boolean),
  archiveTrace: Schema.optional(Schema.Boolean)
})

const SandboxRecoverRequest = Schema.Struct({
  reason: Schema.optional(Schema.String)
})

export const ConversationSyncRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const {
      store,
      traceStore,
      importUploadStore,
      hub,
      teamProjectStore,
      creditLedger,
      providerAccountServiceOpt,
      authenticate
    } = yield* ApiRouteSharedContext

    return [
      declareRoute(
        ROUTE_LIST_CONVERSATIONS,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const url = new URL(req.url, "http://localhost")
            const archivedParam = url.searchParams.get("archived")
            const includeArchivedParam = url.searchParams.get("includeArchived")
            const includeArchived =
              archivedParam === "true" ||
              archivedParam === "1" ||
              includeArchivedParam === "true" ||
              includeArchivedParam === "1"
            const nonEmptyOnly = url.searchParams.get("nonEmpty") === "true"
            const limitRaw = Number(url.searchParams.get("limit") ?? "100")
            const limit =
              Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.floor(limitRaw), 500) : 100
            const teamId =
              (url.searchParams.get("teamId") ?? "").trim() ||
              principal.defaultTeamId ||
              undefined
            const projectId =
              (url.searchParams.get("projectId") ?? "").trim() ||
              (url.searchParams.has("teamId") ? undefined : principal.defaultProjectId) ||
              undefined
            if (teamId !== undefined && store.mode === "memory") {
              const team = yield* teamProjectStore.getTeam(principal.accountId, teamId)
              if (team === null) {
                return yield* jsonResponse({
                  schema: CC_CONV_LIST_SCHEMA,
                  conversations: []
                })
              }
            }
            const fetchLimit = nonEmptyOnly ? Math.min(250, Math.max(limit * 2, 100)) : limit
            const conversations = yield* store.listConversations(principal.accountId, {
              includeArchived,
              limit: fetchLimit,
              teamId,
              projectId
            })
            const nowMs = Date.now()
            yield* reapStaleConversations(store, principal.accountId, conversations, nowMs)
            const sanitized = conversations.map((c) => sanitizeStaleConversation(c, nowMs))
            const cleanedConversations = nonEmptyOnly
              ? sanitized.filter((c) => isNonEmptyConversation(c, { nowMs })).slice(0, limit)
              : sanitized
            return yield* jsonResponse({
              schema: CC_CONV_LIST_SCHEMA,
              conversations: cleanedConversations
            })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_CREATE_CONVERSATION,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const payload = yield* decodeJsonBody(CreateConversationRequest, req).pipe(
              Effect.orElseSucceed(() => ({}) as CreateConversationRequest)
            )
            const mergedPayload: CreateConversationRequest = {
              ...payload,
              ...(payload.teamId === undefined &&
              payload.projectId === undefined &&
              principal.defaultTeamId !== undefined
                ? { teamId: principal.defaultTeamId }
                : {}),
              ...(payload.projectId === undefined && principal.defaultProjectId !== undefined
                ? { projectId: principal.defaultProjectId }
                : {}),
              ...(payload.access === undefined && principal.defaultAccess !== undefined
                ? { access: principal.defaultAccess }
                : {})
            }
            const conversation = yield* store.createConversation(principal.accountId, mergedPayload)
            return yield* jsonResponse({ schema: CC_CONV_DETAIL_SCHEMA, conversation }, 201)
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_IMPORT_CONVERSATION,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const url = new URL(req.url, "http://localhost")
            const ct = (req.headers["content-type"] ?? "").toLowerCase()
            const rawText = yield* req.text.pipe(
              Effect.mapError(
                () => new ConversationImportError("Failed to read import body.", 400, "invalid_body")
              )
            )

            let content = rawText
            let format: ImportConversationFormat | undefined =
              (url.searchParams.get("format")?.trim() as ImportConversationFormat | undefined) || undefined
            let source = url.searchParams.get("source")?.trim() || undefined
            let title = url.searchParams.get("title")?.trim() || undefined
            let projectId = url.searchParams.get("projectId")?.trim() || undefined
            let teamId = url.searchParams.get("teamId")?.trim() || undefined
            const rawAccessParam = url.searchParams.get("access")?.trim()
            let access: ConversationAccess | undefined =
              rawAccessParam === "private" || rawAccessParam === "people" || rawAccessParam === "team"
                ? rawAccessParam
                : undefined
            const rawMembersParam = url.searchParams.get("memberAccountIds")?.trim()
            let memberAccountIds: ReadonlyArray<string> | undefined =
              rawMembersParam && rawMembersParam.length > 0
                ? rawMembersParam.split(",").map((s) => s.trim()).filter((s) => s.length > 0)
                : undefined
            const rawTagsParam = url.searchParams.get("tags")?.trim()
            let tags: ReadonlyArray<string> | undefined =
              rawTagsParam && rawTagsParam.length > 0
                ? rawTagsParam.split(",").map((s) => s.trim()).filter((s) => s.length > 0)
                : undefined
            let workspace = url.searchParams.get("workspace")?.trim() || undefined
            let model = url.searchParams.get("model")?.trim() || undefined
            let redact =
              url.searchParams.get("redact") === "false" || url.searchParams.get("redact") === "0"
                ? false
                : undefined
            let archiveTrace =
              url.searchParams.get("archiveTrace") === "false" || url.searchParams.get("archiveTrace") === "0"
                ? false
                : undefined
            let dryRun =
              url.searchParams.get("dryRun") === "true" || url.searchParams.get("dryRun") === "1"

            if (ct.includes("application/json")) {
              const parsed = yield* Effect.try({
                try: () => JSON.parse(rawText) as unknown,
                catch: () => null
              })
              if (
                typeof parsed === "object" &&
                parsed !== null &&
                !Array.isArray(parsed) &&
                "content" in parsed &&
                typeof (parsed as Record<string, unknown>)["content"] === "string"
              ) {
                const env = yield* Schema.decodeUnknownEffect(ImportConversationEnvelopeRequest)(parsed).pipe(
                  Effect.mapError(
                    () => new ConversationImportError("Invalid import request envelope.", 400, "invalid_envelope")
                  )
                )
                content = yield* decodeImportContent(env.content, env.contentEncoding)
                if (env.format !== undefined) format = env.format
                if (env.source !== undefined) source = env.source
                if (env.title !== undefined) title = env.title
                if (env.projectId !== undefined) projectId = env.projectId
                if (env.teamId !== undefined) teamId = env.teamId
                if (env.access !== undefined) access = env.access
                if (env.memberAccountIds !== undefined) memberAccountIds = env.memberAccountIds
                if (env.tags !== undefined) tags = env.tags
                if (env.workspace !== undefined) workspace = env.workspace
                if (env.model !== undefined) model = env.model
                if (env.redact !== undefined) redact = env.redact
                if (env.archiveTrace !== undefined) archiveTrace = env.archiveTrace
                if (env.dryRun !== undefined) dryRun = env.dryRun
              }
            }

            if (teamId === undefined && projectId === undefined && principal.defaultTeamId !== undefined) {
              teamId = principal.defaultTeamId
            }
            if (projectId === undefined && principal.defaultProjectId !== undefined) {
              projectId = principal.defaultProjectId
            }
            if (access === undefined && principal.defaultAccess !== undefined) {
              access = principal.defaultAccess
            }

            if (dryRun) {
              const preview = yield* previewConversationImportOnServer({
                content,
                ...(format !== undefined ? { format } : {}),
                ...(redact !== undefined ? { redact } : {})
              })
              return yield* jsonResponse(
                {
                  ok: true,
                  dryRun: true,
                  preview,
                  effectiveScope: {
                    ...(teamId !== undefined ? { teamId } : {}),
                    ...(projectId !== undefined ? { projectId } : {}),
                    ...(access !== undefined ? { access } : {})
                  }
                },
                200,
                { "cache-control": "no-store" }
              )
            }

            const result = yield* importConversationFromRaw(
              { store, traceStore, teamProjectStore },
              principal.accountId,
              {
                content,
                ...(format !== undefined ? { format } : {}),
                ...(source !== undefined ? { source } : {}),
                ...(title !== undefined ? { title } : {}),
                ...(projectId !== undefined ? { projectId } : {}),
                ...(teamId !== undefined ? { teamId } : {}),
                ...(access !== undefined ? { access } : {}),
                ...(memberAccountIds !== undefined ? { memberAccountIds } : {}),
                ...(tags !== undefined ? { tags } : {}),
                ...(workspace !== undefined ? { workspace } : {}),
                ...(model !== undefined ? { model } : {}),
                ...(redact !== undefined ? { redact } : {}),
                ...(archiveTrace !== undefined ? { archiveTrace } : {})
              }
            )
            return yield* jsonResponse(
              { ok: true, schema: CC_CONV_DETAIL_SCHEMA, ...result },
              201,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_IMPORT_CONVERSATIONS_BATCH,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const body = yield* decodeJsonBody(ImportConversationsBatchEnvelopeRequest, req)
            const effectiveTeamId =
              body.teamId?.trim() ||
              (body.projectId ? undefined : principal.defaultTeamId) ||
              undefined
            const effectiveProjectId =
              body.projectId?.trim() || principal.defaultProjectId || undefined
            const effectiveAccess = body.access ?? principal.defaultAccess

            const decodedContents = yield* Effect.forEach(body.items, (item) =>
              decodeImportContent(item.content, item.contentEncoding)
            )
            const batchItems = body.items.map((item, index) => {
              const itemProjectId = item.projectId?.trim() || effectiveProjectId
              const itemTeamId =
                item.teamId?.trim() || (itemProjectId ? undefined : effectiveTeamId)
              const itemAccess = item.access ?? effectiveAccess
              const itemMembers = item.memberAccountIds ?? body.memberAccountIds
              const itemTags = item.tags ?? body.tags
              const itemRedact = item.redact ?? body.redact
              const itemArchive = item.archiveTrace ?? body.archiveTrace
              return {
                content: decodedContents[index] ?? item.content,
                ...(item.format !== undefined ? { format: item.format } : {}),
                ...(item.source !== undefined ? { source: item.source } : {}),
                ...(item.title !== undefined ? { title: item.title } : {}),
                ...(itemProjectId !== undefined ? { projectId: itemProjectId } : {}),
                ...(itemTeamId !== undefined ? { teamId: itemTeamId } : {}),
                ...(itemAccess !== undefined ? { access: itemAccess } : {}),
                ...(itemMembers !== undefined ? { memberAccountIds: itemMembers } : {}),
                ...(itemTags !== undefined ? { tags: itemTags } : {}),
                ...(item.workspace !== undefined ? { workspace: item.workspace } : {}),
                ...(item.model !== undefined ? { model: item.model } : {}),
                ...(itemRedact !== undefined ? { redact: itemRedact } : {}),
                ...(itemArchive !== undefined ? { archiveTrace: itemArchive } : {})
              }
            })

            const batchRes = yield* importConversationsBatch(
              { store, traceStore, teamProjectStore },
              principal.accountId,
              batchItems,
              { ...(body.dryRun !== undefined ? { dryRun: body.dryRun } : {}) }
            )
            return yield* jsonResponse(
              { ok: true, ...batchRes },
              body.dryRun ? 200 : 201,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_START_CONVERSATION_IMPORT_UPLOAD,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const rawText = yield* req.text.pipe(
              Effect.mapError(
                () =>
                  new ConversationImportError(
                    "Failed to read upload start request body.",
                    400,
                    "invalid_body"
                  )
              )
            )
            let metadata: typeof StartConversationImportUploadRequest.Type = {}
            if (rawText.trim().length > 0) {
              const parsed = yield* Effect.try({
                try: () => JSON.parse(rawText) as unknown,
                catch: () =>
                  new ConversationImportError("Request body must be valid JSON.", 400, "invalid_json")
              })
              metadata = yield* Schema.decodeUnknownEffect(StartConversationImportUploadRequest)(
                parsed
              ).pipe(
                Effect.mapError(
                  () =>
                    new ConversationImportError(
                      "Invalid multi-part upload start request.",
                      400,
                      "invalid_request"
                    )
                )
              )
            }
            if (metadata.teamId !== undefined || metadata.projectId !== undefined) {
              yield* validateImportTargetScope(teamProjectStore, principal.accountId, {
                teamId: metadata.teamId,
                projectId: metadata.projectId
              })
            }
            const receipt = yield* importUploadStore.startUpload(principal.accountId, metadata)
            return yield* jsonResponse(
              { ok: true, ...receipt },
              201,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_PUT_CONVERSATION_IMPORT_UPLOAD_PART,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const params = yield* HttpRouter.params
            const uploadId = (params["uploadId"] ?? "").trim()
            const rawIndex = (params["index"] ?? "").trim()
            if (uploadId.length === 0) {
              return yield* Effect.fail(
                new ConversationImportError("Invalid uploadId.", 400, "invalid_upload_id")
              )
            }
            if (!/^\d+$/.test(rawIndex)) {
              return yield* Effect.fail(
                new ConversationImportError(
                  `Invalid part index "${rawIndex}". Expected a non-negative integer.`,
                  400,
                  "invalid_part_index"
                )
              )
            }
            const partIndex = Number(rawIndex)
            const arrayBuf = yield* req.arrayBuffer.pipe(
              Effect.mapError(
                () =>
                  new ConversationImportError(
                    "Failed to read upload part body.",
                    400,
                    "invalid_body"
                  )
              )
            )
            const expectedShaHeader =
              typeof req.headers["x-part-sha256"] === "string"
                ? req.headers["x-part-sha256"].trim()
                : undefined
            const receipt = yield* importUploadStore.putPart(
              principal.accountId,
              uploadId,
              partIndex,
              new Uint8Array(arrayBuf),
              expectedShaHeader && expectedShaHeader.length > 0 ? expectedShaHeader : undefined
            )
            return yield* jsonResponse(receipt, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_COMPLETE_CONVERSATION_IMPORT_UPLOAD,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const params = yield* HttpRouter.params
            const uploadId = (params["uploadId"] ?? "").trim()
            if (uploadId.length === 0) {
              return yield* Effect.fail(
                new ConversationImportError("Invalid uploadId.", 400, "invalid_upload_id")
              )
            }
            const rawText = yield* req.text.pipe(
              Effect.mapError(
                () =>
                  new ConversationImportError(
                    "Failed to read upload completion body.",
                    400,
                    "invalid_body"
                  )
              )
            )
            const parsed = yield* Effect.try({
              try: () => JSON.parse(rawText) as unknown,
              catch: () =>
                new ConversationImportError("Request body must be valid JSON.", 400, "invalid_json")
            })
            const body = yield* Schema.decodeUnknownEffect(CompleteConversationImportUploadRequest)(
              parsed
            ).pipe(
              Effect.mapError(
                () =>
                  new ConversationImportError(
                    "Invalid multi-part upload completion request.",
                    400,
                    "invalid_request"
                  )
              )
            )

            const assembled = yield* importUploadStore.assembleUpload(
              principal.accountId,
              uploadId,
              body.partCount,
              body.sha256
            )
            const startMeta = assembled.metadata
            const contentEncoding = body.contentEncoding ?? startMeta.contentEncoding
            const format = body.format ?? startMeta.format
            const source = body.source ?? startMeta.source
            const title = body.title ?? startMeta.title
            let projectId = body.projectId?.trim() || startMeta.projectId?.trim() || undefined
            let teamId = body.teamId?.trim() || startMeta.teamId?.trim() || undefined
            let access = body.access ?? startMeta.access
            const memberAccountIds = body.memberAccountIds ?? startMeta.memberAccountIds
            const tags = body.tags ?? startMeta.tags
            const workspace = body.workspace ?? startMeta.workspace
            const model = body.model ?? startMeta.model
            const redact = body.redact ?? startMeta.redact
            const archiveTrace = body.archiveTrace ?? startMeta.archiveTrace
            const dryRun = body.dryRun === true

            if (teamId === undefined && projectId === undefined && principal.defaultTeamId !== undefined) {
              teamId = principal.defaultTeamId
            }
            if (projectId === undefined && principal.defaultProjectId !== undefined) {
              projectId = principal.defaultProjectId
            }
            if (access === undefined && principal.defaultAccess !== undefined) {
              access = principal.defaultAccess
            }

            const resolvedScope = yield* validateImportTargetScope(
              teamProjectStore,
              principal.accountId,
              { teamId, projectId }
            )
            teamId = resolvedScope.effectiveTeamId
            projectId = resolvedScope.effectiveProjectId

            if (
              contentEncoding !== "gzip+base64" &&
              assembled.joinedBytes.byteLength > MAX_DECODED_IMPORT_CONTENT_BYTES
            ) {
              return yield* Effect.fail(
                new ConversationImportError(
                  `Transcript is larger than ${MAX_DECODED_IMPORT_CONTENT_BYTES / (1024 * 1024)} MB.`,
                  413,
                  "content_too_large"
                )
              )
            }

            const content = yield* decodeImportContent(
              assembled.joinedBytes.toString("utf8"),
              contentEncoding
            )

            if (dryRun) {
              const preview = yield* previewConversationImportOnServer({
                content,
                ...(format !== undefined ? { format } : {}),
                ...(source !== undefined ? { source } : {}),
                ...(title !== undefined ? { title } : {}),
                ...(workspace !== undefined ? { workspace } : {}),
                ...(model !== undefined ? { model } : {}),
                ...(redact !== undefined ? { redact } : {})
              })
              yield* importUploadStore.cleanupUpload(principal.accountId, uploadId)
              return yield* jsonResponse(
                {
                  ok: true,
                  dryRun: true,
                  preview,
                  effectiveScope: {
                    ...(teamId !== undefined ? { teamId } : {}),
                    ...(projectId !== undefined ? { projectId } : {}),
                    ...(access !== undefined ? { access } : {})
                  }
                },
                200,
                { "cache-control": "no-store" }
              )
            }

            const result = yield* importConversationFromRaw(
              { store, traceStore, teamProjectStore },
              principal.accountId,
              {
                content,
                ...(format !== undefined ? { format } : {}),
                ...(source !== undefined ? { source } : {}),
                ...(title !== undefined ? { title } : {}),
                ...(projectId !== undefined ? { projectId } : {}),
                ...(teamId !== undefined ? { teamId } : {}),
                ...(access !== undefined ? { access } : {}),
                ...(memberAccountIds !== undefined ? { memberAccountIds } : {}),
                ...(tags !== undefined ? { tags } : {}),
                ...(workspace !== undefined ? { workspace } : {}),
                ...(model !== undefined ? { model } : {}),
                ...(redact !== undefined ? { redact } : {}),
                ...(archiveTrace !== undefined ? { archiveTrace } : {})
              }
            )
            yield* importUploadStore.cleanupUpload(principal.accountId, uploadId)
            return yield* jsonResponse(
              { ok: true, schema: CC_CONV_DETAIL_SCHEMA, ...result },
              201,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_ABORT_CONVERSATION_IMPORT_UPLOAD,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const params = yield* HttpRouter.params
            const uploadId = (params["uploadId"] ?? "").trim()
            if (uploadId.length === 0) {
              return yield* Effect.fail(
                new ConversationImportError("Invalid uploadId.", 400, "invalid_upload_id")
              )
            }
            const res = yield* importUploadStore.abortUpload(principal.accountId, uploadId)
            return yield* jsonResponse(res, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_SANDBOX_EVENTS,
        (req) =>
          Effect.gen(function*() {
            if (!verifySandboxBridgeToken(req)) {
              return yield* jsonError(401, "Unauthorized sandbox callback")
            }
            const payload = yield* decodeJsonBody(SandboxEventsIngestRequest, req)
            const accountId = payload.accountId.trim()
            const conversation = payload.conversation.trim()
            const turn = payload.turn.trim()
            const operation = payload.operation.trim()
            if (
              accountId.length === 0 ||
              conversation.length === 0 ||
              !/^[a-zA-Z0-9._-]{1,64}$/.test(conversation) ||
              turn.length === 0 ||
              operation.length === 0
            ) {
              return yield* jsonError(400, "Invalid sandbox event ingest payload")
            }
            const reply = yield* store.applySync(accountId, {
              operation,
              conversation,
              turn,
              compute: "sandbox",
              costMsat: 0,
              model: payload.model,
              sourceDevice: "sandbox",
              workspace: payload.workspace,
              title: payload.title,
              events: [...payload.events]
            })
            if (
              !reply.replayed &&
              creditLedger.mode === "memory" &&
              isManagedProviderAccountId(payload.providerAccountId)
            ) {
              const terminalEv = payload.events.find(
                (ev) =>
                  (ev.kind === "completed" && ev.failed !== true) ||
                  ev.kind === "cancelled"
              )
              if (terminalEv) {
                const convHistory = yield* store
                  .listEvents(accountId, conversation, 0, 500)
                  .pipe(Effect.orElseSucceed(() => []))
                const turnRows = convHistory.filter((row) => row.turn === turn)
                const usageEvents: Array<{
                  readonly input: number
                  readonly output: number
                  readonly cacheRead?: number | undefined
                  readonly reasoning?: number | undefined
                }> = []
                let streamedTextChars = 0
                let completionText = ""
                let userPromptChars = 0
                for (const row of turnRows.length > 0 ? turnRows : payload.events) {
                  if (row.usage) {
                    usageEvents.push(row.usage)
                  }
                  const rowText = row.text ?? ""
                  if (row.kind === "user_message" && rowText.length > userPromptChars) {
                    userPromptChars = rowText.length
                  } else if (row.kind === "text_delta" || row.kind === "thinking_delta") {
                    streamedTextChars += rowText.length
                  } else if (row.kind === "completed" && rowText.length > completionText.length) {
                    completionText = rowText
                  }
                }
                const effModel = payload.model || "google/gemini-4-neon"
                const stopReason =
                  terminalEv.stopReason ||
                  (terminalEv.kind === "cancelled" ? "stopped" : "finished")
                const breakdown = computeCloudTurnCostBreakdown({
                  model: effModel,
                  usageEvents,
                  completionText,
                  streamedTextChars,
                  userPromptChars,
                  isCancelled: terminalEv.kind === "cancelled"
                })
                if (breakdown.costMicros > 0) {
                  const convForBilling = yield* store
                    .getConversation(accountId, conversation)
                    .pipe(Effect.orElseSucceed(() => null))
                  let billingTeamId =
                    convForBilling?.teamId && convForBilling.teamId.trim().length > 0
                      ? convForBilling.teamId.trim()
                      : undefined
                  if (!billingTeamId && convForBilling?.projectId) {
                    const proj = yield* teamProjectStore
                      .getProject(accountId, convForBilling.projectId)
                      .pipe(Effect.orElseSucceed(() => null))
                    if (proj?.teamId && proj.teamId.trim().length > 0) {
                      billingTeamId = proj.teamId.trim()
                    }
                  }
                  const deductRes = yield* creditLedger
                    .deduct({
                      accountId: resolveBillingAccountId(accountId, billingTeamId),
                      ...(billingTeamId ? { teamId: billingTeamId, actorAccountId: accountId } : {}),
                      amountMicros: breakdown.costMicros,
                      reason: `sandbox_turn:${turn}`,
                      model: effModel,
                      conversationId: conversation,
                      turnId: turn,
                      stopReason,
                      inputTokens: breakdown.inputTokens,
                      outputTokens: breakdown.outputTokens,
                      cachedTokens: breakdown.cachedTokens,
                      reasoningTokens: breakdown.reasoningTokens
                    })
                    .pipe(Effect.orElseSucceed(() => null))
                  if (deductRes && deductRes.deductedMicros > 0 && !breakdown.hadUsageEvents) {
                    yield* store
                      .appendEvent(accountId, {
                        conversation,
                        turn,
                        event: {
                          kind: "usage",
                          usage: {
                            input: breakdown.inputTokens,
                            output: breakdown.outputTokens,
                            cacheRead: breakdown.cachedTokens,
                            cacheWrite: 0,
                            reasoning: breakdown.reasoningTokens,
                            costUsdMicros: deductRes.deductedMicros
                          },
                          stopReason:
                            terminalEv.kind === "cancelled" ? stopReason : undefined
                        },
                        compute: "sandbox",
                        model: effModel,
                        costMsat: usdMicrosToCostMsat(deductRes.deductedMicros),
                        sourceDevice: "sandbox",
                        workspace: payload.workspace
                      })
                      .pipe(Effect.ignore)
                  }
                }
              }
            }
            if (providerAccountServiceOpt._tag === "Some") {
              for (const ev of payload.events) {
                if (ev.kind !== "failed") continue
                const limit = parseUsageLimitFromCloudEvent(ev)
                if (limit?.providerAccountId) {
                  yield* providerAccountServiceOpt.value
                    .markAccountStatus(accountId, limit.providerAccountId, {
                      status: "rate_limited",
                      statusDetail: limit.message,
                      ...(limit.resetAtMs !== undefined ? { resetAtMs: limit.resetAtMs } : {})
                    })
                    .pipe(Effect.ignore)
                }
              }
            }
            return yield* jsonResponse({
              ok: true,
              lastEventId: reply.lastEventId,
              replayed: reply.replayed
            })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_SANDBOX_CHECKPOINT,
        (req) =>
          Effect.gen(function*() {
            if (!verifySandboxBridgeToken(req)) {
              return yield* jsonError(401, "Unauthorized sandbox checkpoint")
            }
            const payload = yield* decodeJsonBody(SandboxCheckpointRequest, req)
            const accountId = payload.accountId.trim()
            const conversation = payload.conversation.trim()
            const turn = payload.turn.trim()
            const checkpoint = parseWorkspaceCheckpoint(payload.checkpoint)
            if (
              accountId.length === 0 ||
              conversation.length === 0 ||
              !/^[a-zA-Z0-9._-]{1,64}$/.test(conversation) ||
              turn.length === 0 ||
              checkpoint === undefined
            ) {
              return yield* jsonError(400, "Invalid sandbox checkpoint payload")
            }
            const saved = yield* store.saveTurnCheckpoint(accountId, turn, checkpoint)
            return yield* jsonResponse({ ok: true, saved, repos: checkpoint.repos.length })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_SANDBOX_RECOVER,
        (req) =>
          Effect.gen(function*() {
            if (!verifySandboxBridgeToken(req)) {
              return yield* jsonError(401, "Unauthorized sandbox recovery")
            }
            const payload = yield* decodeJsonBody(SandboxRecoverRequest, req).pipe(
              Effect.orElseSucceed(() => ({}) as typeof SandboxRecoverRequest.Type)
            )
            const callbackUrl = resolveSandboxCallbackUrl(req)
            const summary = yield* hub.recoverActiveTurns({
              reason: payload.reason ?? "bridge_startup",
              callbackUrl
            })
            return yield* jsonResponse({
              ok: true,
              recovered: summary.recovered,
              skipped: summary.skipped
            })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_GET_CONVERSATION,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const conversation = yield* store.getConversation(principal.accountId, id)
            if (!conversation) return yield* jsonError(404, "Conversation not found")
            const events = yield* loadAllConversationEvents(store, principal.accountId, id)
            const snapshot = foldCloudEventsToSnapshot(id, conversation, events, {
              nowMs: Date.now()
            })
            return yield* jsonResponse({
              schema: CC_CONV_DETAIL_SCHEMA,
              conversation,
              events,
              snapshot
            })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_PATCH_CONVERSATION_META,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const payload = yield* decodeJsonBody(UpdateConversationMetaRequest, req)
            const conversation = yield* store.updateConversationMeta(
              principal.accountId,
              id,
              payload
            )
            return yield* jsonResponse({ schema: CC_CONV_DETAIL_SCHEMA, conversation })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_LIST_CONVERSATION_EVENTS,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const after = parseCursor(req)
            const events = yield* store.listEvents(principal.accountId, id, after, 512)
            return yield* jsonResponse({
              conversation: id,
              afterEventId: after,
              events
            })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_STREAM_CONVERSATION,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const after = parseCursor(req)
            const events = yield* store.subscribeConversation(principal.accountId, id, after)
            const dataFrames = events.pipe(
              Stream.map((ev) => encodeSseFrame("chat_event", ev.eventId, ev))
            )
            const pings = Stream.fromSchedule(Schedule.spaced(Duration.seconds(15))).pipe(
              Stream.map(() => ssePing)
            )
            return HttpServerResponse.stream(Stream.merge(dataFrames, pings), {
              status: 200,
              headers: sseHeaders
            })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_APPLY_SYNC,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const payload = yield* decodeJsonBody(CloudSyncRequest, req)
            const reply = yield* store.applySync(principal.accountId, payload)
            return yield* jsonResponse(reply, 200)
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_USAGE_SUMMARY,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const nowMs = Date.now()
            const url = new URL(req.url, "http://localhost")
            const rawTeamId = (url.searchParams.get("teamId") ?? url.searchParams.get("team_id") ?? "").trim()
            const rawTimeZone = (url.searchParams.get("tz") ?? url.searchParams.get("timeZone") ?? "").trim()
            let billingAccountId = principal.accountId
            let activeTeamId: string | undefined
            if (rawTeamId.length > 0) {
              const teamDetails = yield* teamProjectStore
                .getTeam(principal.accountId, rawTeamId)
                .pipe(Effect.catch(() => Effect.succeed(null)))
              if (teamDetails === null) {
                return yield* jsonError(403, `You do not have access to team ${rawTeamId}.`)
              }
              activeTeamId = rawTeamId
              billingAccountId = teamCreditAccountId(rawTeamId)
            }
            const convs = yield* store
              .listConversations(principal.accountId, activeTeamId ? { teamId: activeTeamId } : {})
              .pipe(Effect.catch(() => Effect.succeed([])))
            yield* reapStaleConversations(store, principal.accountId, convs, nowMs)
            let activeRuns = 0
            for (const conv of convs) {
              if (isConversationRunning(conv, { nowMs })) {
                activeRuns += 1
              }
            }
            const [creditSummary, usageAgg, recentLedger] = yield* Effect.all([
              creditLedger.getAccountSummary(billingAccountId, nowMs),
              creditLedger.getUsageSummary(
                billingAccountId,
                nowMs,
                rawTimeZone.length > 0 ? rawTimeZone : undefined
              ),
              creditLedger
                .listLedgerEntries(billingAccountId, { limit: 200 })
                .pipe(Effect.orElseSucceed(() => ({ accountId: billingAccountId, entries: [], hasMore: false, nextBeforeMs: null })))
            ])
            const modelMap = new Map<
              string,
              {
                model: string
                inputTokens: number
                outputTokens: number
                cachedTokens: number
                reasoningTokens: number
                totalTokens: number
                requests: number
                usdMicros: number
              }
            >()
            for (const entry of recentLedger.entries) {
              if (entry.kind !== "debit") continue
              const modelName = (entry.model ?? "").trim() || "OpenAgents Cloud"
              const outAndReason = entry.outputTokens + entry.reasoningTokens
              const total = entry.inputTokens + outAndReason
              const cur = modelMap.get(modelName) ?? {
                model: modelName,
                inputTokens: 0,
                outputTokens: 0,
                cachedTokens: 0,
                reasoningTokens: 0,
                totalTokens: 0,
                requests: 0,
                usdMicros: 0
              }
              cur.inputTokens += entry.inputTokens
              cur.outputTokens += outAndReason
              cur.cachedTokens += entry.cachedTokens
              cur.reasoningTokens += entry.reasoningTokens
              cur.totalTokens += total
              cur.requests += 1
              cur.usdMicros += entry.amountMicros
              modelMap.set(modelName, cur)
            }
            const byModel = [...modelMap.values()].sort(
              (a, b) => b.usdMicros - a.usdMicros || b.totalTokens - a.totalTokens
            )
            return yield* jsonResponse(
              {
                updatedAtMs: nowMs,
                source: "cloud",
                todayTokens: usageAgg.todayTokens,
                todayInputTokens: usageAgg.todayInputTokens,
                todayOutputTokens: usageAgg.todayOutputTokens,
                todayCachedTokens: usageAgg.todayCachedTokens,
                todayReasoningTokens: usageAgg.todayReasoningTokens ?? 0,
                todayUsdMicros: usageAgg.todayUsdMicros,
                monthUsdMicros: usageAgg.monthUsdMicros,
                lifetimeTokens: usageAgg.lifetimeTokens ?? usageAgg.todayTokens,
                lifetimeInputTokens: usageAgg.lifetimeInputTokens ?? usageAgg.todayInputTokens,
                lifetimeOutputTokens: usageAgg.lifetimeOutputTokens ?? usageAgg.todayOutputTokens,
                lifetimeCachedTokens: usageAgg.lifetimeCachedTokens ?? usageAgg.todayCachedTokens,
                lifetimeReasoningTokens:
                  usageAgg.lifetimeReasoningTokens ?? usageAgg.todayReasoningTokens ?? 0,
                lifetimeRequests: usageAgg.lifetimeRequests ?? 0,
                lifetimeUsdMicros: usageAgg.lifetimeUsdMicros ?? usageAgg.monthUsdMicros,
                hourlySeries: usageAgg.hourlySeries ?? [],
                dailySeries: usageAgg.dailySeries ?? [],
                byModel,
                usdCreditsMicros: creditSummary.balanceUsdMicros,
                creditsExpiresAtMs: creditSummary.nearestExpiryMs,
                starterClaimed: creditSummary.starterClaimed,
                starterCapReached: creditSummary.starterCapReached,
                activeRuns,
                activeSessionContextPct: 0,
                providers: []
              },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_CREDITS_LEDGER,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const nowMs = Date.now()
            const url = new URL(req.url, "http://localhost")
            const rawTeamId = (url.searchParams.get("teamId") ?? url.searchParams.get("team_id") ?? "").trim()
            let billingAccountId = principal.accountId
            let activeTeamId: string | null = null
            if (rawTeamId.length > 0) {
              const teamDetails = yield* teamProjectStore
                .getTeam(principal.accountId, rawTeamId)
                .pipe(Effect.catch(() => Effect.succeed(null)))
              if (teamDetails === null) {
                return yield* jsonError(403, `You do not have access to team ${rawTeamId}.`)
              }
              activeTeamId = rawTeamId
              billingAccountId = teamCreditAccountId(rawTeamId)
            }
            const rawLimit = url.searchParams.get("limit")
            const rawBefore = url.searchParams.get("beforeMs") ?? url.searchParams.get("before_ms")
            const parsedLimit =
              rawLimit !== null && rawLimit.trim().length > 0 ? Number(rawLimit) : undefined
            const parsedBefore =
              rawBefore !== null && rawBefore.trim().length > 0 ? Number(rawBefore) : undefined
            const limit =
              parsedLimit !== undefined && Number.isFinite(parsedLimit) && parsedLimit > 0
                ? Math.min(200, Math.max(1, Math.trunc(parsedLimit)))
                : undefined
            const beforeMs =
              parsedBefore !== undefined && Number.isFinite(parsedBefore) && parsedBefore > 0
                ? Math.trunc(parsedBefore)
                : undefined
            const [creditSummary, page] = yield* Effect.all([
              creditLedger.getAccountSummary(billingAccountId, nowMs),
              creditLedger.listLedgerEntries(billingAccountId, {
                ...(limit !== undefined ? { limit } : {}),
                ...(beforeMs !== undefined ? { beforeMs } : {})
              })
            ])
            return yield* jsonResponse(
              {
                accountId: billingAccountId,
                scope: activeTeamId ? "team" : "personal",
                teamId: activeTeamId,
                balanceUsdMicros: creditSummary.balanceUsdMicros,
                nearestExpiryMs: creditSummary.nearestExpiryMs,
                entries: page.entries,
                hasMore: page.hasMore,
                nextBeforeMs: page.nextBeforeMs
              },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_ACCOUNT_STREAM,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const after = parseCursor(req)
            const feed = yield* store.subscribeAccount(principal.accountId, after)
            const dataFrames = feed.pipe(
              Stream.map((ev) => encodeSseFrame("account_event", ev.id, ev))
            )
            const pings = Stream.fromSchedule(Schedule.spaced(Duration.seconds(15))).pipe(
              Stream.map(() => ssePing)
            )
            return HttpServerResponse.stream(Stream.merge(dataFrames, pings), {
              status: 200,
              headers: sseHeaders
            })
          }).pipe(Effect.catch(mapAnyError))
      )
    ]
  })
).pipe(Layer.provide(ApiRouteSharedContextLive))
