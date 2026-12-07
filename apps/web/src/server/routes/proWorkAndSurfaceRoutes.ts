// Firm reason: 1 (Modular HTTP routes for Wave 4 Project Work Graph, capacity settings, conditional library DocumentReplacement, artv_ revisions, and MCP Apps bridge).
import { Effect } from "effect"
import { HttpRouter, type HttpServerRequest } from "effect/http"
import {
  LibraryBridgeActionRequestSchema,
  ProjectCapacitySettingsSchema,
  ReplaceLibraryDocumentRequestSchema,
  UpsertWorkItemRequestSchema,
  type WorkItemDisposition,
  type WorkItemKind,
  type WorkItemState
} from "@openagentsinc/shared/pro-work-and-surfaces.ts"
import { Auth } from "../Auth.ts"
import {
  decodeJsonBody,
  jsonError,
  jsonResponse,
  mapAnyError
} from "../http/apiRouteHelpers.ts"
import {
  ProWorkAndSurfaceError,
  ProWorkAndSurfaceService
} from "../ProWorkAndSurfaceService.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

const ROUTE_GET_PROJECT_WORK: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/projects/:id/work",
  authScope: "team_member",
  summary: "List project openagents.work.v1 items and capacity rollup"
}

const ROUTE_UPSERT_PROJECT_WORK: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:id/work",
  authScope: "team_member",
  summary: "Create or replace a project work item with optimistic expectedRevision"
}

const ROUTE_PUT_PROJECT_CAPACITY: DeclaredRouteSpec = {
  method: "PUT",
  path: "/api/projects/:id/work/capacity",
  authScope: "team_member",
  summary: "Update project launch target, engineer-days capacity, and risk buffer percentage"
}

const ROUTE_REPLACE_LIBRARY_DOCUMENT: DeclaredRouteSpec = {
  method: "PUT",
  path: "/api/projects/:id/library/:itemId",
  authScope: "team_member",
  summary: "Conditional DocumentReplacement (expectedRevision) writing immutable artv_ library revisions"
}

const ROUTE_LIST_LIBRARY_REVISIONS: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/projects/:id/library/:itemId/revisions",
  authScope: "team_member",
  summary: "List immutable artv_ revisions for a Project Library item"
}

const ROUTE_LIBRARY_BRIDGE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:id/library/:itemId/bridge",
  authScope: "team_member",
  summary: "Execute io.modelcontextprotocol/ui host bridge actions (resolve_interactions | submit_turn | patch_work_items) and emit revision + 1"
}

export const PRO_WORK_AND_SURFACE_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_GET_PROJECT_WORK,
  ROUTE_UPSERT_PROJECT_WORK,
  ROUTE_PUT_PROJECT_CAPACITY,
  ROUTE_REPLACE_LIBRARY_DOCUMENT,
  ROUTE_LIST_LIBRARY_REVISIONS,
  ROUTE_LIBRARY_BRIDGE
]

const mapWorkSurfaceError = (err: unknown) => {
  if (err instanceof ProWorkAndSurfaceError) {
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

export const ProWorkAndSurfaceRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const auth = yield* Auth
    const svc = yield* ProWorkAndSurfaceService

    const authenticate = (req: HttpServerRequest.HttpServerRequest) =>
      auth.resolveHeaders(
        req.headers as Readonly<Record<string, string | undefined>>,
        req.method
      )

    return [
      declareRoute(ROUTE_GET_PROJECT_WORK, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = (params["id"] ?? "").trim()
          if (!projectId) return yield* jsonError(400, "Missing project id.")
          const url = new URL(req.url, "http://localhost")
          const kind = (url.searchParams.get("kind") ?? "").trim() as WorkItemKind | ""
          const state = (url.searchParams.get("state") ?? "").trim() as WorkItemState | ""
          const disposition = (url.searchParams.get("disposition") ?? "").trim() as
            | WorkItemDisposition
            | ""
          const graph = yield* svc.listProjectWorkGraph(principal.accountId, projectId, {
            ...(kind ? { kind } : {}),
            ...(state ? { state } : {}),
            ...(disposition ? { disposition } : {})
          })
          return yield* jsonResponse(graph, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapWorkSurfaceError))
      ),

      declareRoute(ROUTE_UPSERT_PROJECT_WORK, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = (params["id"] ?? "").trim()
          if (!projectId) return yield* jsonError(400, "Missing project id.")
          const body = yield* decodeJsonBody(UpsertWorkItemRequestSchema, req)
          const out = yield* svc.upsertProjectWorkItem(principal.accountId, projectId, body)
          return yield* jsonResponse(out, body.workItemId ? 200 : 201, {
            "cache-control": "no-store"
          })
        }).pipe(Effect.catch(mapWorkSurfaceError))
      ),

      declareRoute(ROUTE_PUT_PROJECT_CAPACITY, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = (params["id"] ?? "").trim()
          if (!projectId) return yield* jsonError(400, "Missing project id.")
          const body = yield* decodeJsonBody(ProjectCapacitySettingsSchema, req)
          const graph = yield* svc.updateProjectCapacity(principal.accountId, projectId, body)
          return yield* jsonResponse(graph, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapWorkSurfaceError))
      ),

      declareRoute(ROUTE_REPLACE_LIBRARY_DOCUMENT, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = (params["id"] ?? "").trim()
          const itemId = (params["itemId"] ?? "").trim()
          if (!projectId || !itemId) return yield* jsonError(400, "Missing project or item id.")
          const body = yield* decodeJsonBody(ReplaceLibraryDocumentRequestSchema, req)
          const out = yield* svc.replaceLibraryDocument(
            principal.accountId,
            projectId,
            itemId,
            body
          )
          return yield* jsonResponse(out, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapWorkSurfaceError))
      ),

      declareRoute(ROUTE_LIST_LIBRARY_REVISIONS, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = (params["id"] ?? "").trim()
          const itemId = (params["itemId"] ?? "").trim()
          if (!projectId || !itemId) return yield* jsonError(400, "Missing project or item id.")
          const revisions = yield* svc.listLibraryRevisions(
            principal.accountId,
            projectId,
            itemId
          )
          return yield* jsonResponse({ itemId, revisions }, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapWorkSurfaceError))
      ),

      declareRoute(ROUTE_LIBRARY_BRIDGE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = (params["id"] ?? "").trim()
          const itemId = (params["itemId"] ?? "").trim()
          if (!projectId || !itemId) return yield* jsonError(400, "Missing project or item id.")
          const body = yield* decodeJsonBody(LibraryBridgeActionRequestSchema, req)
          const out = yield* svc.executeLibraryBridgeAction(
            principal.accountId,
            projectId,
            itemId,
            body
          )
          return yield* jsonResponse(out, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapWorkSurfaceError))
      )
    ]
  })
)
