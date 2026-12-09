// Firm reason: 1 (Modular HTTP routes for Wave 5 /v1 Messages, Responses, Models, Batches, Files, Skills, Profiles, Webhook Endpoints, and Workspaces).
import { Effect, Schema } from "effect"
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http"
import {
  validatePlatformVersionHeader,
  V1ChatCompletionsRequestSchema,
  V1CountTokensRequestSchema,
  V1CreateBatchRequestSchema,
  V1CreateFileRequestSchema,
  V1CreateSkillVersionRequestSchema,
  V1MessagesRequestSchema,
  V1ResponsesRequestSchema,
  V1UpsertSkillRequestSchema,
  V1UpsertUserProfileRequestSchema,
  V1UpsertWebhookEndpointRequestSchema
} from "@openagentsinc/shared/platform-v1.ts"
import { Auth } from "../Auth.ts"
import {
  decodeJsonBody,
  jsonResponse,
  mapAnyError
} from "../http/apiRouteHelpers.ts"
import {
  PlatformV1CoreService,
  PlatformV1Error
} from "../PlatformV1CoreService.ts"
import { normalizeV1AuthHeaders } from "./proContextRoutes.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

const WorkspaceInviteSchema = Schema.Struct({
  email: Schema.String,
  role: Schema.optional(Schema.String)
})

const WebhookDisableSchema = Schema.Struct({
  reason: Schema.optional(Schema.String)
})

const WebhookPatchSchema = Schema.Struct({
  url: Schema.optional(Schema.String),
  event_types: Schema.optional(Schema.Array(Schema.String))
})

const R_CHAT_COMPLETIONS: DeclaredRouteSpec = { method: "POST", path: "/v1/chat/completions", authScope: "authenticated", summary: "Create an OpenAI-compatible /v1/chat/completions turn (supports model: openagents Cloud Router)" }
const R_MESSAGES: DeclaredRouteSpec = { method: "POST", path: "/v1/messages", authScope: "authenticated", summary: "Create a /v1/messages turn (JSON or SSE stream)" }
const R_MESSAGES_COUNT: DeclaredRouteSpec = { method: "POST", path: "/v1/messages/count_tokens", authScope: "authenticated", summary: "Count input tokens for a /v1/messages payload" }
const R_RESPONSES: DeclaredRouteSpec = { method: "POST", path: "/v1/responses", authScope: "authenticated", summary: "Create a /v1/responses turn (JSON or SSE stream)" }
const R_RESPONSES_COUNT: DeclaredRouteSpec = { method: "POST", path: "/v1/responses/count", authScope: "authenticated", summary: "Count input tokens for a /v1/responses payload" }
const R_MODELS_LIST: DeclaredRouteSpec = { method: "GET", path: "/v1/models", authScope: "authenticated", summary: "List available /v1/models descriptors" }
const R_MODELS_GET: DeclaredRouteSpec = { method: "GET", path: "/v1/models/:id", authScope: "authenticated", summary: "Retrieve a single /v1/models descriptor" }

const R_MSG_BATCH_CREATE: DeclaredRouteSpec = { method: "POST", path: "/v1/messages/batches", authScope: "authenticated", summary: "Create an async /v1/messages/batches job" }
const R_MSG_BATCH_LIST: DeclaredRouteSpec = { method: "GET", path: "/v1/messages/batches", authScope: "authenticated", summary: "List async /v1/messages/batches jobs" }
const R_MSG_BATCH_GET: DeclaredRouteSpec = { method: "GET", path: "/v1/messages/batches/:id", authScope: "authenticated", summary: "Get async /v1/messages/batches job status" }
const R_MSG_BATCH_RESULTS: DeclaredRouteSpec = { method: "GET", path: "/v1/messages/batches/:id/results", authScope: "authenticated", summary: "Download JSONL results for a /v1/messages/batches job" }
const R_MSG_BATCH_CANCEL: DeclaredRouteSpec = { method: "POST", path: "/v1/messages/batches/:id/cancel", authScope: "authenticated", summary: "Cancel a /v1/messages/batches job" }

const R_RESP_BATCH_CREATE: DeclaredRouteSpec = { method: "POST", path: "/v1/responses/batches", authScope: "authenticated", summary: "Create an async /v1/responses/batches job" }
const R_RESP_BATCH_LIST: DeclaredRouteSpec = { method: "GET", path: "/v1/responses/batches", authScope: "authenticated", summary: "List async /v1/responses/batches jobs" }
const R_RESP_BATCH_GET: DeclaredRouteSpec = { method: "GET", path: "/v1/responses/batches/:id", authScope: "authenticated", summary: "Get async /v1/responses/batches job status" }
const R_RESP_BATCH_RESULTS: DeclaredRouteSpec = { method: "GET", path: "/v1/responses/batches/:id/results", authScope: "authenticated", summary: "Download JSONL results for a /v1/responses/batches job" }
const R_RESP_BATCH_CANCEL: DeclaredRouteSpec = { method: "POST", path: "/v1/responses/batches/:id/cancel", authScope: "authenticated", summary: "Cancel a /v1/responses/batches job" }

const R_FILES_CREATE: DeclaredRouteSpec = { method: "POST", path: "/v1/files", authScope: "authenticated", summary: "Upload a /v1/files workspace or session file" }
const R_FILES_LIST: DeclaredRouteSpec = { method: "GET", path: "/v1/files", authScope: "authenticated", summary: "List /v1/files metadata" }
const R_FILES_GET: DeclaredRouteSpec = { method: "GET", path: "/v1/files/:id", authScope: "authenticated", summary: "Retrieve /v1/files metadata" }
const R_FILES_CONTENT: DeclaredRouteSpec = { method: "GET", path: "/v1/files/:id/content", authScope: "authenticated", summary: "Download raw /v1/files content" }
const R_FILES_DELETE: DeclaredRouteSpec = { method: "DELETE", path: "/v1/files/:id", authScope: "authenticated", summary: "Delete a /v1/files object" }

const R_SKILLS_CREATE: DeclaredRouteSpec = { method: "POST", path: "/v1/skills", authScope: "authenticated", summary: "Create a versioned /v1/skills bundle" }
const R_SKILLS_LIST: DeclaredRouteSpec = { method: "GET", path: "/v1/skills", authScope: "authenticated", summary: "List /v1/skills bundles" }
const R_SKILLS_GET: DeclaredRouteSpec = { method: "GET", path: "/v1/skills/:id", authScope: "authenticated", summary: "Get a /v1/skills bundle" }
const R_SKILLS_DELETE: DeclaredRouteSpec = { method: "DELETE", path: "/v1/skills/:id", authScope: "authenticated", summary: "Delete a /v1/skills bundle" }
const R_SKILL_VER_CREATE: DeclaredRouteSpec = { method: "POST", path: "/v1/skills/:id/versions", authScope: "authenticated", summary: "Create a new /v1/skills version" }
const R_SKILL_VER_LIST: DeclaredRouteSpec = { method: "GET", path: "/v1/skills/:id/versions", authScope: "authenticated", summary: "List /v1/skills versions" }
const R_SKILL_VER_GET: DeclaredRouteSpec = { method: "GET", path: "/v1/skills/:id/versions/:version", authScope: "authenticated", summary: "Get a /v1/skills version" }
const R_SKILL_VER_DELETE: DeclaredRouteSpec = { method: "DELETE", path: "/v1/skills/:id/versions/:version", authScope: "authenticated", summary: "Delete a /v1/skills version" }

const R_PROFILES_CREATE: DeclaredRouteSpec = { method: "POST", path: "/v1/user_profiles", authScope: "authenticated", summary: "Create a /v1/user_profiles record" }
const R_PROFILES_LIST: DeclaredRouteSpec = { method: "GET", path: "/v1/user_profiles", authScope: "authenticated", summary: "List /v1/user_profiles records" }
const R_PROFILES_GET: DeclaredRouteSpec = { method: "GET", path: "/v1/user_profiles/:id", authScope: "authenticated", summary: "Get a /v1/user_profiles record" }
const R_PROFILES_UPDATE: DeclaredRouteSpec = { method: "POST", path: "/v1/user_profiles/:id", authScope: "authenticated", summary: "Update a /v1/user_profiles record" }
const R_PROFILES_DELETE: DeclaredRouteSpec = { method: "DELETE", path: "/v1/user_profiles/:id", authScope: "authenticated", summary: "Delete a /v1/user_profiles record" }

const R_WHK_CREATE: DeclaredRouteSpec = { method: "POST", path: "/v1/webhook_endpoints", authScope: "authenticated", summary: "Create an HMAC-signed /v1/webhook_endpoints target" }
const R_WHK_LIST: DeclaredRouteSpec = { method: "GET", path: "/v1/webhook_endpoints", authScope: "authenticated", summary: "List /v1/webhook_endpoints metadata" }
const R_WHK_GET: DeclaredRouteSpec = { method: "GET", path: "/v1/webhook_endpoints/:id", authScope: "authenticated", summary: "Get /v1/webhook_endpoints metadata" }
const R_WHK_UPDATE: DeclaredRouteSpec = { method: "POST", path: "/v1/webhook_endpoints/:id", authScope: "authenticated", summary: "Update /v1/webhook_endpoints metadata" }
const R_WHK_DELETE: DeclaredRouteSpec = { method: "DELETE", path: "/v1/webhook_endpoints/:id", authScope: "authenticated", summary: "Delete a /v1/webhook_endpoints target" }
const R_WHK_ROTATE: DeclaredRouteSpec = { method: "POST", path: "/v1/webhook_endpoints/:id/rotate_secret", authScope: "authenticated", summary: "Rotate a /v1/webhook_endpoints signing secret" }
const R_WHK_DISABLE: DeclaredRouteSpec = { method: "POST", path: "/v1/webhook_endpoints/:id/disable", authScope: "authenticated", summary: "Disable a /v1/webhook_endpoints target" }
const R_WHK_ENABLE: DeclaredRouteSpec = { method: "POST", path: "/v1/webhook_endpoints/:id/enable", authScope: "authenticated", summary: "Enable a /v1/webhook_endpoints target" }

const R_WS_MEMBERS: DeclaredRouteSpec = { method: "GET", path: "/v1/workspaces/:ws/members", authScope: "authenticated", summary: "List workspace members" }
const R_WS_INVITES_LIST: DeclaredRouteSpec = { method: "GET", path: "/v1/workspaces/:ws/invitations", authScope: "authenticated", summary: "List workspace invitations" }
const R_WS_INVITES_CREATE: DeclaredRouteSpec = { method: "POST", path: "/v1/workspaces/:ws/invitations", authScope: "authenticated", summary: "Create a workspace invitation" }
const R_WS_KEYS: DeclaredRouteSpec = { method: "GET", path: "/v1/workspaces/:ws/keys", authScope: "authenticated", summary: "List workspace API key metadata" }
const R_WS_LIMITS: DeclaredRouteSpec = { method: "GET", path: "/v1/workspaces/:ws/limits", authScope: "authenticated", summary: "Inspect USD credit limits and rate limits for a workspace" }
const R_WS_AUDIT: DeclaredRouteSpec = { method: "GET", path: "/v1/workspaces/:ws/audit", authScope: "authenticated", summary: "List workspace audit events" }

export const PLATFORM_V1_CORE_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  R_CHAT_COMPLETIONS,
  R_MESSAGES,
  R_MESSAGES_COUNT,
  R_RESPONSES,
  R_RESPONSES_COUNT,
  R_MODELS_LIST,
  R_MODELS_GET,
  R_MSG_BATCH_CREATE,
  R_MSG_BATCH_LIST,
  R_MSG_BATCH_GET,
  R_MSG_BATCH_RESULTS,
  R_MSG_BATCH_CANCEL,
  R_RESP_BATCH_CREATE,
  R_RESP_BATCH_LIST,
  R_RESP_BATCH_GET,
  R_RESP_BATCH_RESULTS,
  R_RESP_BATCH_CANCEL,
  R_FILES_CREATE,
  R_FILES_LIST,
  R_FILES_GET,
  R_FILES_CONTENT,
  R_FILES_DELETE,
  R_SKILLS_CREATE,
  R_SKILLS_LIST,
  R_SKILLS_GET,
  R_SKILLS_DELETE,
  R_SKILL_VER_CREATE,
  R_SKILL_VER_LIST,
  R_SKILL_VER_GET,
  R_SKILL_VER_DELETE,
  R_PROFILES_CREATE,
  R_PROFILES_LIST,
  R_PROFILES_GET,
  R_PROFILES_UPDATE,
  R_PROFILES_DELETE,
  R_WHK_CREATE,
  R_WHK_LIST,
  R_WHK_GET,
  R_WHK_UPDATE,
  R_WHK_DELETE,
  R_WHK_ROTATE,
  R_WHK_DISABLE,
  R_WHK_ENABLE,
  R_WS_MEMBERS,
  R_WS_INVITES_LIST,
  R_WS_INVITES_CREATE,
  R_WS_KEYS,
  R_WS_LIMITS,
  R_WS_AUDIT
]

export const assertPlatformVersionHeader = (
  req: HttpServerRequest.HttpServerRequest
): Effect.Effect<string, PlatformV1Error> => {
  const raw =
    (req.headers["anthropic-version"] ?? req.headers["openagents-version"] ?? "").trim() ||
    undefined
  const res = validatePlatformVersionHeader(raw)
  if (!res.ok) {
    return Effect.fail(new PlatformV1Error(res.reason, 400, "invalid_request_error"))
  }
  return Effect.succeed(res.effectiveVersion)
}

export const mapPlatformV1Error = (err: unknown) => {
  if (err instanceof PlatformV1Error) {
    return jsonResponse(
      {
        type: "error",
        error: {
          type: err.code,
          code: err.code,
          message: err.message
        }
      },
      err.status
    )
  }
  return mapAnyError(err)
}

export const PlatformV1CoreRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const auth = yield* Auth
    const core = yield* PlatformV1CoreService

    const authenticate = (req: HttpServerRequest.HttpServerRequest) =>
      Effect.gen(function*() {
        yield* assertPlatformVersionHeader(req)
        return yield* auth.resolveHeaders(
          normalizeV1AuthHeaders(req.headers as Readonly<Record<string, string | undefined>>),
          req.method
        )
      })

    return [
      declareRoute(R_CHAT_COMPLETIONS, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* decodeJsonBody(V1ChatCompletionsRequestSchema, req)
          const out = yield* core.createChatCompletion(principal.accountId, body)
          const routeHeaders = out.routeReceipt
            ? { "x-openagents-route": out.routeReceipt }
            : {}
          if (out.sseFrames) {
            return HttpServerResponse.text(out.sseFrames.join(""), {
              status: 200,
              contentType: "text/event-stream; charset=utf-8",
              headers: { "cache-control": "no-cache, no-transform", ...routeHeaders }
            })
          }
          return yield* jsonResponse(out.completion, 200, {
            "cache-control": "no-store",
            ...routeHeaders
          })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_MESSAGES, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* decodeJsonBody(V1MessagesRequestSchema, req)
          const out = yield* core.createMessage(principal.accountId, body)
          const routeHeaders = out.routeReceipt
            ? { "x-openagents-route": out.routeReceipt }
            : {}
          if (out.sseFrames) {
            return HttpServerResponse.text(out.sseFrames.join(""), {
              status: 200,
              contentType: "text/event-stream; charset=utf-8",
              headers: { "cache-control": "no-cache, no-transform", ...routeHeaders }
            })
          }
          return yield* jsonResponse(out.message, 200, {
            "cache-control": "no-store",
            ...routeHeaders
          })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_MESSAGES_COUNT, (req) =>
        Effect.gen(function*() {
          yield* authenticate(req)
          const body = yield* decodeJsonBody(V1CountTokensRequestSchema, req)
          const out = yield* core.countTokens(body)
          return yield* jsonResponse(out, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_RESPONSES, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* decodeJsonBody(V1ResponsesRequestSchema, req)
          const out = yield* core.createResponse(principal.accountId, body)
          const routeHeaders = out.routeReceipt
            ? { "x-openagents-route": out.routeReceipt }
            : {}
          if (out.sseFrames) {
            return HttpServerResponse.text(out.sseFrames.join(""), {
              status: 200,
              contentType: "text/event-stream; charset=utf-8",
              headers: { "cache-control": "no-cache, no-transform", ...routeHeaders }
            })
          }
          return yield* jsonResponse(out.response, 200, {
            "cache-control": "no-store",
            ...routeHeaders
          })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_RESPONSES_COUNT, (req) =>
        Effect.gen(function*() {
          yield* authenticate(req)
          const body = yield* decodeJsonBody(V1CountTokensRequestSchema, req)
          const out = yield* core.countTokens(body)
          return yield* jsonResponse(out, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_MODELS_LIST, (req) =>
        Effect.gen(function*() {
          yield* authenticate(req)
          const data = yield* core.listModels()
          return yield* jsonResponse(
            { data, has_more: false, first_id: data[0]?.["id"] ?? null, last_id: data[data.length - 1]?.["id"] ?? null },
            200,
            { "cache-control": "no-store" }
          )
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_MODELS_GET, (req) =>
        Effect.gen(function*() {
          yield* authenticate(req)
          const params = yield* HttpRouter.params
          const model = yield* core.getModel(params["id"] ?? "")
          return yield* jsonResponse(model, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_MSG_BATCH_CREATE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* decodeJsonBody(V1CreateBatchRequestSchema, req)
          const idem = (req.headers["idempotency-key"] ?? "").trim() || undefined
          const batch = yield* core.createBatch(principal.accountId, "messages", body, idem)
          return yield* jsonResponse(batch, 201, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_MSG_BATCH_LIST, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const data = yield* core.listBatches(principal.accountId, "messages")
          return yield* jsonResponse({ data, has_more: false }, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_MSG_BATCH_GET, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const batch = yield* core.getBatch(principal.accountId, params["id"] ?? "")
          return yield* jsonResponse(batch, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_MSG_BATCH_RESULTS, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const jsonl = yield* core.getBatchResultsJsonl(principal.accountId, params["id"] ?? "")
          return HttpServerResponse.text(jsonl, {
            status: 200,
            contentType: "application/x-jsonl; charset=utf-8",
            headers: { "cache-control": "no-store" }
          })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_MSG_BATCH_CANCEL, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const batch = yield* core.cancelBatch(principal.accountId, params["id"] ?? "")
          return yield* jsonResponse(batch, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_RESP_BATCH_CREATE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* decodeJsonBody(V1CreateBatchRequestSchema, req)
          const idem = (req.headers["idempotency-key"] ?? "").trim() || undefined
          const batch = yield* core.createBatch(principal.accountId, "responses", body, idem)
          return yield* jsonResponse(batch, 201, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_RESP_BATCH_LIST, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const data = yield* core.listBatches(principal.accountId, "responses")
          return yield* jsonResponse({ data, has_more: false }, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_RESP_BATCH_GET, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const batch = yield* core.getBatch(principal.accountId, params["id"] ?? "")
          return yield* jsonResponse(batch, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_RESP_BATCH_RESULTS, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const jsonl = yield* core.getBatchResultsJsonl(principal.accountId, params["id"] ?? "")
          return HttpServerResponse.text(jsonl, {
            status: 200,
            contentType: "application/x-jsonl; charset=utf-8",
            headers: { "cache-control": "no-store" }
          })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_RESP_BATCH_CANCEL, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const batch = yield* core.cancelBatch(principal.accountId, params["id"] ?? "")
          return yield* jsonResponse(batch, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_FILES_CREATE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* decodeJsonBody(V1CreateFileRequestSchema, req)
          const file = yield* core.createFile(principal.accountId, body)
          return yield* jsonResponse(file, 201, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_FILES_LIST, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const url = new URL(req.url, "http://localhost")
          const scopeId = (url.searchParams.get("scope_id") ?? "").trim() || undefined
          const data = yield* core.listFiles(principal.accountId, scopeId)
          return yield* jsonResponse({ data, has_more: false }, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_FILES_GET, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const file = yield* core.getFile(principal.accountId, params["id"] ?? "")
          return yield* jsonResponse(file, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_FILES_CONTENT, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const out = yield* core.getFileContent(principal.accountId, params["id"] ?? "")
          return HttpServerResponse.uint8Array(out.bytes, {
            status: 200,
            contentType: out.mimeType,
            headers: {
              "cache-control": "no-store",
              "content-disposition": `attachment; filename="${out.filename.replace(/"/g, "")}"`
            }
          })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_FILES_DELETE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const out = yield* core.deleteFile(principal.accountId, params["id"] ?? "")
          return yield* jsonResponse(out, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_SKILLS_CREATE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* decodeJsonBody(V1UpsertSkillRequestSchema, req)
          const skill = yield* core.createSkill(principal.accountId, body)
          return yield* jsonResponse(skill, 201, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_SKILLS_LIST, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const data = yield* core.listSkills(principal.accountId)
          return yield* jsonResponse({ data, has_more: false }, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_SKILLS_GET, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const skill = yield* core.getSkill(principal.accountId, params["id"] ?? "")
          return yield* jsonResponse(skill, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_SKILLS_DELETE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const out = yield* core.deleteSkill(principal.accountId, params["id"] ?? "")
          return yield* jsonResponse(out, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_SKILL_VER_CREATE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const body = yield* decodeJsonBody(V1CreateSkillVersionRequestSchema, req)
          const ver = yield* core.createSkillVersion(principal.accountId, params["id"] ?? "", body)
          return yield* jsonResponse(ver, 201, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_SKILL_VER_LIST, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const data = yield* core.listSkillVersions(principal.accountId, params["id"] ?? "")
          return yield* jsonResponse({ data, has_more: false }, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_SKILL_VER_GET, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const ver = yield* core.getSkillVersion(
            principal.accountId,
            params["id"] ?? "",
            params["version"] ?? ""
          )
          return yield* jsonResponse(ver, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_SKILL_VER_DELETE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const out = yield* core.deleteSkillVersion(
            principal.accountId,
            params["id"] ?? "",
            params["version"] ?? ""
          )
          return yield* jsonResponse(out, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_PROFILES_CREATE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* decodeJsonBody(V1UpsertUserProfileRequestSchema, req)
          const profile = yield* core.createUserProfile(principal.accountId, body)
          return yield* jsonResponse(profile, 201, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_PROFILES_LIST, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const data = yield* core.listUserProfiles(principal.accountId)
          return yield* jsonResponse({ data, has_more: false }, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_PROFILES_GET, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const profile = yield* core.getUserProfile(principal.accountId, params["id"] ?? "")
          return yield* jsonResponse(profile, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_PROFILES_UPDATE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const body = yield* decodeJsonBody(V1UpsertUserProfileRequestSchema, req)
          const profile = yield* core.updateUserProfile(
            principal.accountId,
            params["id"] ?? "",
            body
          )
          return yield* jsonResponse(profile, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_PROFILES_DELETE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const out = yield* core.deleteUserProfile(principal.accountId, params["id"] ?? "")
          return yield* jsonResponse(out, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_WHK_CREATE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* decodeJsonBody(V1UpsertWebhookEndpointRequestSchema, req)
          const whk = yield* core.createWebhookEndpoint(principal.accountId, body)
          return yield* jsonResponse(whk, 201, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_WHK_LIST, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const data = yield* core.listWebhookEndpoints(principal.accountId)
          return yield* jsonResponse({ data, has_more: false }, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_WHK_GET, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const whk = yield* core.getWebhookEndpoint(principal.accountId, params["id"] ?? "")
          return yield* jsonResponse(whk, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_WHK_UPDATE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const body = yield* decodeJsonBody(WebhookPatchSchema, req)
          const whk = yield* core.updateWebhookEndpoint(
            principal.accountId,
            params["id"] ?? "",
            body
          )
          return yield* jsonResponse(whk, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_WHK_DELETE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const out = yield* core.deleteWebhookEndpoint(principal.accountId, params["id"] ?? "")
          return yield* jsonResponse(out, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_WHK_ROTATE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const whk = yield* core.rotateWebhookSecret(principal.accountId, params["id"] ?? "")
          return yield* jsonResponse(whk, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_WHK_DISABLE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const body = yield* decodeJsonBody(WebhookDisableSchema, req).pipe(
            Effect.orElseSucceed(() => ({ reason: undefined }))
          )
          const whk = yield* core.setWebhookEndpointStatus(
            principal.accountId,
            params["id"] ?? "",
            "disabled",
            body.reason
          )
          return yield* jsonResponse(whk, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_WHK_ENABLE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const whk = yield* core.setWebhookEndpointStatus(
            principal.accountId,
            params["id"] ?? "",
            "enabled"
          )
          return yield* jsonResponse(whk, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_WS_MEMBERS, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const out = yield* core.getWorkspaceMembers(principal.accountId, params["ws"] ?? "")
          return yield* jsonResponse(out, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_WS_INVITES_LIST, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const out = yield* core.getWorkspaceInvitations(principal.accountId, params["ws"] ?? "")
          return yield* jsonResponse(out, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_WS_INVITES_CREATE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const body = yield* decodeJsonBody(WorkspaceInviteSchema, req)
          const out = yield* core.createWorkspaceInvitation(
            principal.accountId,
            params["ws"] ?? "",
            body.email,
            body.role ?? "member"
          )
          return yield* jsonResponse(out, 201, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_WS_KEYS, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const out = yield* core.getWorkspaceKeys(principal.accountId, params["ws"] ?? "")
          return yield* jsonResponse(out, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_WS_LIMITS, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const out = yield* core.getWorkspaceLimits(principal.accountId, params["ws"] ?? "")
          return yield* jsonResponse(out, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_WS_AUDIT, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const out = yield* core.getWorkspaceAudit(principal.accountId, params["ws"] ?? "")
          return yield* jsonResponse(out, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      )
    ]
  })
)
