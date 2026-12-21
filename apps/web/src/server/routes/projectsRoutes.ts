/**
 * Lightweight Projects & Public Progress Telemetry API (`/api/projects*`, `#15001`).
 */
import { Effect } from "effect"
import { HttpRouter, type HttpServerRequest } from "effect/http"
import {
  PatchProjectRequest,
  UpsertProjectRequest
} from "@openagentsinc/shared/teams-projects.ts"
import {
  Auth,
  AuthError,
  resolvePrincipalSessionId
} from "../Auth.ts"
import { SyncTokenService } from "../SyncTokenService.ts"
import { TeamProjectStore } from "../TeamProjectStore.ts"
import {
  decodeJsonBody,
  jsonError,
  jsonResponse,
  mapAnyError,
  readSessionId
} from "../http/apiRouteHelpers.ts"
import {
  declareRoute,
  PROJECTS_ROUTE_AUTH_SPECS,
  PROJECTS_ROUTE_SPECS
} from "./routeAuth.ts"

export { PROJECTS_ROUTE_SPECS }

const readQueryParam = (
  req: HttpServerRequest.HttpServerRequest,
  key: string
): string | undefined => {
  try {
    const url = new URL(req.url, "http://localhost")
    const val = url.searchParams.get(key)?.trim()
    return val && val.length > 0 ? val : undefined
  } catch {
    return undefined
  }
}

export const ProjectsRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const auth = yield* Auth
    const teamProjectStore = yield* TeamProjectStore
    const syncTokensOpt = yield* Effect.serviceOption(SyncTokenService)
    const authenticate = (req: HttpServerRequest.HttpServerRequest) =>
      auth.resolveHeaders(req.headers, req.method, req.originalUrl || req.url).pipe(
        Effect.flatMap((principal) => {
          const sid = resolvePrincipalSessionId(principal)
          if (
            principal.authMethod !== "dev_local" &&
            syncTokensOpt._tag === "Some" &&
            syncTokensOpt.value.isSessionRevoked(sid)
          ) {
            return Effect.fail(new AuthError("Session has been revoked", 401))
          }
          return Effect.succeed(principal)
        })
      )

    return [
      declareRoute(PROJECTS_ROUTE_AUTH_SPECS.listProjects, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const teamId = readQueryParam(req, "teamId")
          const includeArchived = readQueryParam(req, "includeArchived") === "true"
          const projects = yield* teamProjectStore.listProjects(principal.accountId, {
            ...(teamId ? { teamId } : {}),
            includeArchived
          })
          return yield* jsonResponse(
            { projects: [...projects], confirmed: true },
            200,
            { "cache-control": "no-store" }
          )
        }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(PROJECTS_ROUTE_AUTH_SPECS.upsertProject, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const payload = yield* decodeJsonBody(UpsertProjectRequest, req)
          const project = yield* teamProjectStore.upsertProject(principal.accountId, payload)
          return yield* jsonResponse({ project }, 201)
        }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(PROJECTS_ROUTE_AUTH_SPECS.getProject, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const id = yield* readSessionId
          const project = yield* teamProjectStore.getProject(principal.accountId, id)
          if (!project) return yield* jsonError(404, "Project not found")
          return yield* jsonResponse({ project }, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(PROJECTS_ROUTE_AUTH_SPECS.patchProject, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const id = yield* readSessionId
          const payload = yield* decodeJsonBody(PatchProjectRequest, req)
          const project = yield* teamProjectStore.patchProject(principal.accountId, id, payload)
          return yield* jsonResponse({ project }, 200)
        }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(PROJECTS_ROUTE_AUTH_SPECS.deleteProject, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const id = yield* readSessionId
          const removed = yield* teamProjectStore.removeProject(principal.accountId, id)
          return yield* jsonResponse({ ok: removed }, 200)
        }).pipe(Effect.catch(mapAnyError))
      )
    ]
  })
)
