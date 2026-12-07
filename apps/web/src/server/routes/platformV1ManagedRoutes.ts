// Firm reason: 1 (Modular HTTP routes for Wave 5 Managed Agents, Managed Sessions, Events/SSE, Threads, Resources, Environments, and Deployments/Runs).
import { Effect } from "effect"
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http"
import {
  V1AppendManagedEventsRequestSchema,
  V1CreateManagedSessionRequestSchema,
  V1UpdateManagedSessionRequestSchema,
  V1UpsertAgentRequestSchema,
  V1UpsertDeploymentRequestSchema,
  V1UpsertEnvironmentRequestSchema,
  V1UpsertSessionResourceRequestSchema
} from "@openagentsinc/shared/platform-v1.ts"
import { Auth } from "../Auth.ts"
import { decodeJsonBody, jsonResponse } from "../http/apiRouteHelpers.ts"
import { PlatformV1ManagedService } from "../PlatformV1ManagedService.ts"
import {
  assertPlatformVersionHeader,
  mapPlatformV1Error
} from "./platformV1CoreRoutes.ts"
import { normalizeV1AuthHeaders } from "./proContextRoutes.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

const R_AGENTS_CREATE: DeclaredRouteSpec = { method: "POST", path: "/v1/agents", authScope: "authenticated", summary: "Create a versioned /v1/agents Managed Agent" }
const R_AGENTS_LIST: DeclaredRouteSpec = { method: "GET", path: "/v1/agents", authScope: "authenticated", summary: "List /v1/agents Managed Agents" }
const R_AGENTS_GET: DeclaredRouteSpec = { method: "GET", path: "/v1/agents/:id", authScope: "authenticated", summary: "Get a /v1/agents Managed Agent" }
const R_AGENTS_UPDATE: DeclaredRouteSpec = { method: "POST", path: "/v1/agents/:id", authScope: "authenticated", summary: "Create a new immutable version on a /v1/agents Managed Agent" }
const R_AGENTS_ARCHIVE: DeclaredRouteSpec = { method: "POST", path: "/v1/agents/:id/archive", authScope: "authenticated", summary: "Archive a /v1/agents Managed Agent" }
const R_AGENTS_VERSIONS: DeclaredRouteSpec = { method: "GET", path: "/v1/agents/:id/versions", authScope: "authenticated", summary: "List immutable versions of a /v1/agents Managed Agent" }

const R_SES_CREATE: DeclaredRouteSpec = { method: "POST", path: "/v1/sessions", authScope: "authenticated", summary: "Create a /v1/sessions Managed Session" }
const R_SES_LIST: DeclaredRouteSpec = { method: "GET", path: "/v1/sessions", authScope: "authenticated", summary: "List /v1/sessions Managed Sessions" }
const R_SES_GET: DeclaredRouteSpec = { method: "GET", path: "/v1/sessions/:id", authScope: "authenticated", summary: "Get a /v1/sessions Managed Session" }
const R_SES_UPDATE: DeclaredRouteSpec = { method: "POST", path: "/v1/sessions/:id", authScope: "authenticated", summary: "Update /v1/sessions Managed Session metadata or budget" }
const R_SES_DELETE: DeclaredRouteSpec = { method: "DELETE", path: "/v1/sessions/:id", authScope: "authenticated", summary: "Delete a /v1/sessions Managed Session" }
const R_SES_ARCHIVE: DeclaredRouteSpec = { method: "POST", path: "/v1/sessions/:id/archive", authScope: "authenticated", summary: "Archive a /v1/sessions Managed Session" }

const R_SES_EVENTS_POST: DeclaredRouteSpec = { method: "POST", path: "/v1/sessions/:id/events", authScope: "authenticated", summary: "Append events to a Managed Session and bridge human questions/approvals" }
const R_SES_EVENTS_LIST: DeclaredRouteSpec = { method: "GET", path: "/v1/sessions/:id/events", authScope: "authenticated", summary: "List events for a Managed Session" }
const R_SES_EVENTS_STREAM: DeclaredRouteSpec = { method: "GET", path: "/v1/sessions/:id/events/stream", authScope: "authenticated", summary: "Stream Managed Session events over SSE" }
const R_SES_THREADS_LIST: DeclaredRouteSpec = { method: "GET", path: "/v1/sessions/:id/threads", authScope: "authenticated", summary: "List multiagent threads in a Managed Session" }
const R_SES_THREADS_GET: DeclaredRouteSpec = { method: "GET", path: "/v1/sessions/:id/threads/:tid", authScope: "authenticated", summary: "Get a Managed Session thread" }
const R_SES_THREADS_ARCHIVE: DeclaredRouteSpec = { method: "POST", path: "/v1/sessions/:id/threads/:tid/archive", authScope: "authenticated", summary: "Archive a Managed Session thread" }
const R_SES_THREADS_EVENTS: DeclaredRouteSpec = { method: "GET", path: "/v1/sessions/:id/threads/:tid/events", authScope: "authenticated", summary: "List events for a specific Managed Session thread" }
const R_SES_THREADS_STREAM: DeclaredRouteSpec = { method: "GET", path: "/v1/sessions/:id/threads/:tid/stream", authScope: "authenticated", summary: "Stream events for a specific Managed Session thread over SSE" }

const R_SES_RES_CREATE: DeclaredRouteSpec = { method: "POST", path: "/v1/sessions/:id/resources", authScope: "authenticated", summary: "Mount a resource into a Managed Session" }
const R_SES_RES_LIST: DeclaredRouteSpec = { method: "GET", path: "/v1/sessions/:id/resources", authScope: "authenticated", summary: "List mounted Managed Session resources" }
const R_SES_RES_GET: DeclaredRouteSpec = { method: "GET", path: "/v1/sessions/:id/resources/:rid", authScope: "authenticated", summary: "Get a mounted Managed Session resource" }
const R_SES_RES_UPDATE: DeclaredRouteSpec = { method: "POST", path: "/v1/sessions/:id/resources/:rid", authScope: "authenticated", summary: "Update a mounted Managed Session resource" }
const R_SES_RES_DELETE: DeclaredRouteSpec = { method: "DELETE", path: "/v1/sessions/:id/resources/:rid", authScope: "authenticated", summary: "Unmount a Managed Session resource" }

const R_ENV_CREATE: DeclaredRouteSpec = { method: "POST", path: "/v1/environments", authScope: "authenticated", summary: "Create a cloud or self-hosted /v1/environments runtime" }
const R_ENV_LIST: DeclaredRouteSpec = { method: "GET", path: "/v1/environments", authScope: "authenticated", summary: "List /v1/environments runtimes" }
const R_ENV_GET: DeclaredRouteSpec = { method: "GET", path: "/v1/environments/:id", authScope: "authenticated", summary: "Get a /v1/environments runtime" }
const R_ENV_UPDATE: DeclaredRouteSpec = { method: "POST", path: "/v1/environments/:id", authScope: "authenticated", summary: "Update a /v1/environments runtime" }
const R_ENV_DELETE: DeclaredRouteSpec = { method: "DELETE", path: "/v1/environments/:id", authScope: "authenticated", summary: "Delete a /v1/environments runtime" }
const R_ENV_ARCHIVE: DeclaredRouteSpec = { method: "POST", path: "/v1/environments/:id/archive", authScope: "authenticated", summary: "Archive a /v1/environments runtime" }
const R_ENV_WORK_LIST: DeclaredRouteSpec = { method: "GET", path: "/v1/environments/:id/work", authScope: "authenticated", summary: "List active and completed work items on an environment" }
const R_ENV_WORK_STATS: DeclaredRouteSpec = { method: "GET", path: "/v1/environments/:id/work/stats", authScope: "authenticated", summary: "Get work statistics for an environment" }
const R_ENV_WORK_STOP: DeclaredRouteSpec = { method: "POST", path: "/v1/environments/:id/work/:wid/stop", authScope: "authenticated", summary: "Stop a running environment work item" }

const R_DEPL_CREATE: DeclaredRouteSpec = { method: "POST", path: "/v1/deployments", authScope: "authenticated", summary: "Create a /v1/deployments scheduled or webhook agent deployment" }
const R_DEPL_LIST: DeclaredRouteSpec = { method: "GET", path: "/v1/deployments", authScope: "authenticated", summary: "List /v1/deployments" }
const R_DEPL_GET: DeclaredRouteSpec = { method: "GET", path: "/v1/deployments/:id", authScope: "authenticated", summary: "Get a /v1/deployments record" }
const R_DEPL_UPDATE: DeclaredRouteSpec = { method: "POST", path: "/v1/deployments/:id", authScope: "authenticated", summary: "Update a /v1/deployments record" }
const R_DEPL_PAUSE: DeclaredRouteSpec = { method: "POST", path: "/v1/deployments/:id/pause", authScope: "authenticated", summary: "Pause a /v1/deployments record" }
const R_DEPL_UNPAUSE: DeclaredRouteSpec = { method: "POST", path: "/v1/deployments/:id/unpause", authScope: "authenticated", summary: "Unpause a /v1/deployments record" }
const R_DEPL_RUN: DeclaredRouteSpec = { method: "POST", path: "/v1/deployments/:id/run", authScope: "authenticated", summary: "Trigger an immediate /v1/deployments run and spawn a Managed Session" }
const R_DEPL_ARCHIVE: DeclaredRouteSpec = { method: "POST", path: "/v1/deployments/:id/archive", authScope: "authenticated", summary: "Archive a /v1/deployments record" }
const R_DRUN_LIST: DeclaredRouteSpec = { method: "GET", path: "/v1/deployment_runs", authScope: "authenticated", summary: "List /v1/deployment_runs records" }
const R_DRUN_GET: DeclaredRouteSpec = { method: "GET", path: "/v1/deployment_runs/:id", authScope: "authenticated", summary: "Get a /v1/deployment_runs record" }

export const PLATFORM_V1_MANAGED_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  R_AGENTS_CREATE,
  R_AGENTS_LIST,
  R_AGENTS_GET,
  R_AGENTS_UPDATE,
  R_AGENTS_ARCHIVE,
  R_AGENTS_VERSIONS,
  R_SES_CREATE,
  R_SES_LIST,
  R_SES_GET,
  R_SES_UPDATE,
  R_SES_DELETE,
  R_SES_ARCHIVE,
  R_SES_EVENTS_POST,
  R_SES_EVENTS_LIST,
  R_SES_EVENTS_STREAM,
  R_SES_THREADS_LIST,
  R_SES_THREADS_GET,
  R_SES_THREADS_ARCHIVE,
  R_SES_THREADS_EVENTS,
  R_SES_THREADS_STREAM,
  R_SES_RES_CREATE,
  R_SES_RES_LIST,
  R_SES_RES_GET,
  R_SES_RES_UPDATE,
  R_SES_RES_DELETE,
  R_ENV_CREATE,
  R_ENV_LIST,
  R_ENV_GET,
  R_ENV_UPDATE,
  R_ENV_DELETE,
  R_ENV_ARCHIVE,
  R_ENV_WORK_LIST,
  R_ENV_WORK_STATS,
  R_ENV_WORK_STOP,
  R_DEPL_CREATE,
  R_DEPL_LIST,
  R_DEPL_GET,
  R_DEPL_UPDATE,
  R_DEPL_PAUSE,
  R_DEPL_UNPAUSE,
  R_DEPL_RUN,
  R_DEPL_ARCHIVE,
  R_DRUN_LIST,
  R_DRUN_GET
]

export const PlatformV1ManagedRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const auth = yield* Auth
    const managed = yield* PlatformV1ManagedService

    const authenticate = (req: HttpServerRequest.HttpServerRequest) =>
      Effect.gen(function*() {
        yield* assertPlatformVersionHeader(req)
        return yield* auth.resolveHeaders(
          normalizeV1AuthHeaders(req.headers as Readonly<Record<string, string | undefined>>),
          req.method
        )
      })

    return [
      declareRoute(R_AGENTS_CREATE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* decodeJsonBody(V1UpsertAgentRequestSchema, req)
          const agent = yield* managed.createAgent(principal.accountId, body)
          return yield* jsonResponse(agent, 201, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_AGENTS_LIST, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const url = new URL(req.url, "http://localhost")
          const includeArchived = url.searchParams.get("include_archived") === "true"
          const data = yield* managed.listAgents(principal.accountId, includeArchived)
          return yield* jsonResponse({ data, has_more: false }, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_AGENTS_GET, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const agent = yield* managed.getAgent(principal.accountId, params["id"] ?? "")
          return yield* jsonResponse(agent, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_AGENTS_UPDATE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const body = yield* decodeJsonBody(V1UpsertAgentRequestSchema, req)
          const agent = yield* managed.updateAgent(principal.accountId, params["id"] ?? "", body)
          return yield* jsonResponse(agent, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_AGENTS_ARCHIVE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const agent = yield* managed.archiveAgent(principal.accountId, params["id"] ?? "")
          return yield* jsonResponse(agent, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_AGENTS_VERSIONS, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const data = yield* managed.listAgentVersions(principal.accountId, params["id"] ?? "")
          return yield* jsonResponse({ data, has_more: false }, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_SES_CREATE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* decodeJsonBody(V1CreateManagedSessionRequestSchema, req)
          const session = yield* managed.createSession(principal.accountId, body)
          return yield* jsonResponse(session, 201, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_SES_LIST, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const url = new URL(req.url, "http://localhost")
          const includeArchived = url.searchParams.get("include_archived") === "true"
          const data = yield* managed.listSessions(principal.accountId, includeArchived)
          return yield* jsonResponse({ data, has_more: false }, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_SES_GET, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const session = yield* managed.getSession(principal.accountId, params["id"] ?? "")
          return yield* jsonResponse(session, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_SES_UPDATE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const body = yield* decodeJsonBody(V1UpdateManagedSessionRequestSchema, req)
          const session = yield* managed.updateSession(principal.accountId, params["id"] ?? "", body)
          return yield* jsonResponse(session, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_SES_DELETE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const out = yield* managed.deleteSession(principal.accountId, params["id"] ?? "")
          return yield* jsonResponse(out, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_SES_ARCHIVE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const session = yield* managed.archiveSession(principal.accountId, params["id"] ?? "")
          return yield* jsonResponse(session, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_SES_EVENTS_POST, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const body = yield* decodeJsonBody(V1AppendManagedEventsRequestSchema, req)
          const out = yield* managed.appendSessionEvents(principal.accountId, params["id"] ?? "", body)
          return yield* jsonResponse(out, 201, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_SES_EVENTS_LIST, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const data = yield* managed.listSessionEvents(principal.accountId, params["id"] ?? "")
          return yield* jsonResponse({ data, has_more: false }, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_SES_EVENTS_STREAM, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const sse = yield* managed.formatSessionEventsSse(principal.accountId, params["id"] ?? "")
          return HttpServerResponse.text(sse, {
            status: 200,
            contentType: "text/event-stream; charset=utf-8",
            headers: { "cache-control": "no-cache, no-transform" }
          })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_SES_THREADS_LIST, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const data = yield* managed.listSessionThreads(principal.accountId, params["id"] ?? "")
          return yield* jsonResponse({ data, has_more: false }, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_SES_THREADS_GET, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const thread = yield* managed.getSessionThread(
            principal.accountId,
            params["id"] ?? "",
            params["tid"] ?? ""
          )
          return yield* jsonResponse(thread, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_SES_THREADS_ARCHIVE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const thread = yield* managed.archiveSessionThread(
            principal.accountId,
            params["id"] ?? "",
            params["tid"] ?? ""
          )
          return yield* jsonResponse(thread, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_SES_THREADS_EVENTS, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const data = yield* managed.listSessionEvents(
            principal.accountId,
            params["id"] ?? "",
            params["tid"] ?? ""
          )
          return yield* jsonResponse({ data, has_more: false }, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_SES_THREADS_STREAM, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const sse = yield* managed.formatSessionEventsSse(
            principal.accountId,
            params["id"] ?? "",
            params["tid"] ?? ""
          )
          return HttpServerResponse.text(sse, {
            status: 200,
            contentType: "text/event-stream; charset=utf-8",
            headers: { "cache-control": "no-cache, no-transform" }
          })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_SES_RES_CREATE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const body = yield* decodeJsonBody(V1UpsertSessionResourceRequestSchema, req)
          const res = yield* managed.upsertSessionResource(
            principal.accountId,
            params["id"] ?? "",
            body
          )
          return yield* jsonResponse(res, 201, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_SES_RES_LIST, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const data = yield* managed.listSessionResources(principal.accountId, params["id"] ?? "")
          return yield* jsonResponse({ data, has_more: false }, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_SES_RES_GET, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const res = yield* managed.getSessionResource(
            principal.accountId,
            params["id"] ?? "",
            params["rid"] ?? ""
          )
          return yield* jsonResponse(res, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_SES_RES_UPDATE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const body = yield* decodeJsonBody(V1UpsertSessionResourceRequestSchema, req)
          const res = yield* managed.upsertSessionResource(
            principal.accountId,
            params["id"] ?? "",
            body,
            params["rid"] ?? ""
          )
          return yield* jsonResponse(res, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_SES_RES_DELETE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const out = yield* managed.deleteSessionResource(
            principal.accountId,
            params["id"] ?? "",
            params["rid"] ?? ""
          )
          return yield* jsonResponse(out, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_ENV_CREATE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* decodeJsonBody(V1UpsertEnvironmentRequestSchema, req)
          const env = yield* managed.createEnvironment(principal.accountId, body)
          return yield* jsonResponse(env, 201, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_ENV_LIST, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const url = new URL(req.url, "http://localhost")
          const includeArchived = url.searchParams.get("include_archived") === "true"
          const data = yield* managed.listEnvironments(principal.accountId, includeArchived)
          return yield* jsonResponse({ data, has_more: false }, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_ENV_GET, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const env = yield* managed.getEnvironment(principal.accountId, params["id"] ?? "")
          return yield* jsonResponse(env, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_ENV_UPDATE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const body = yield* decodeJsonBody(V1UpsertEnvironmentRequestSchema, req)
          const env = yield* managed.updateEnvironment(
            principal.accountId,
            params["id"] ?? "",
            body
          )
          return yield* jsonResponse(env, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_ENV_DELETE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const out = yield* managed.deleteEnvironment(principal.accountId, params["id"] ?? "")
          return yield* jsonResponse(out, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_ENV_ARCHIVE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const env = yield* managed.archiveEnvironment(principal.accountId, params["id"] ?? "")
          return yield* jsonResponse(env, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_ENV_WORK_LIST, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const data = yield* managed.listEnvironmentWork(principal.accountId, params["id"] ?? "")
          return yield* jsonResponse({ data, has_more: false }, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_ENV_WORK_STATS, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const stats = yield* managed.getEnvironmentWorkStats(
            principal.accountId,
            params["id"] ?? ""
          )
          return yield* jsonResponse(stats, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_ENV_WORK_STOP, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const out = yield* managed.stopEnvironmentWork(
            principal.accountId,
            params["id"] ?? "",
            params["wid"] ?? ""
          )
          return yield* jsonResponse(out, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_DEPL_CREATE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* decodeJsonBody(V1UpsertDeploymentRequestSchema, req)
          const depl = yield* managed.createDeployment(principal.accountId, body)
          return yield* jsonResponse(depl, 201, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_DEPL_LIST, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const url = new URL(req.url, "http://localhost")
          const includeArchived = url.searchParams.get("include_archived") === "true"
          const data = yield* managed.listDeployments(principal.accountId, includeArchived)
          return yield* jsonResponse({ data, has_more: false }, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_DEPL_GET, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const depl = yield* managed.getDeployment(principal.accountId, params["id"] ?? "")
          return yield* jsonResponse(depl, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_DEPL_UPDATE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const body = yield* decodeJsonBody(V1UpsertDeploymentRequestSchema, req)
          const depl = yield* managed.updateDeployment(
            principal.accountId,
            params["id"] ?? "",
            body
          )
          return yield* jsonResponse(depl, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_DEPL_PAUSE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const depl = yield* managed.setDeploymentStatus(
            principal.accountId,
            params["id"] ?? "",
            "paused"
          )
          return yield* jsonResponse(depl, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_DEPL_UNPAUSE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const depl = yield* managed.setDeploymentStatus(
            principal.accountId,
            params["id"] ?? "",
            "active"
          )
          return yield* jsonResponse(depl, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_DEPL_RUN, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const run = yield* managed.triggerDeploymentRun(principal.accountId, params["id"] ?? "")
          return yield* jsonResponse(run, 201, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_DEPL_ARCHIVE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const depl = yield* managed.setDeploymentStatus(
            principal.accountId,
            params["id"] ?? "",
            "archived"
          )
          return yield* jsonResponse(depl, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_DRUN_LIST, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const url = new URL(req.url, "http://localhost")
          const deplId = (url.searchParams.get("deployment_id") ?? "").trim() || undefined
          const data = yield* managed.listDeploymentRuns(principal.accountId, deplId)
          return yield* jsonResponse({ data, has_more: false }, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      ),

      declareRoute(R_DRUN_GET, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const run = yield* managed.getDeploymentRun(principal.accountId, params["id"] ?? "")
          return yield* jsonResponse(run, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapPlatformV1Error))
      )
    ]
  })
)
