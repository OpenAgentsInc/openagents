import { Effect } from "effect"
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http"
import {
  CANONICAL_ZEALOT_PROJECT_SLUG,
  renderPublicGraphMarkdown,
  renderPublicProjectMarkdown
} from "@openagentsinc/shared/public-projects.ts"
import { PublicProjectService } from "../PublicProjectService.ts"
import {
  declareRoute,
  PUBLIC_PROJECT_ROUTE_AUTH_SPECS,
  PUBLIC_PROJECT_ROUTE_SPECS
} from "./routeAuth.ts"

export { PUBLIC_PROJECT_ROUTE_SPECS }

const PUBLIC_CACHE_HEADERS = {
  "cache-control": "public, max-age=30, stale-while-revalidate=120"
} as const

const jsonOk = (body: unknown) =>
  HttpServerResponse.json(body, {
    status: 200,
    headers: PUBLIC_CACHE_HEADERS
  }).pipe(Effect.orDie)

const jsonError = (message: string, status: number, code: string) =>
  HttpServerResponse.json(
    { error: message, code },
    {
      status,
      headers: { "cache-control": "no-store" }
    }
  ).pipe(Effect.orDie)

const markdownOk = (body: string) =>
  HttpServerResponse.text(body, {
    status: 200,
    contentType: "text/markdown; charset=utf-8",
    headers: PUBLIC_CACHE_HEADERS
  })

const parseQueryParam = (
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

export const PublicProjectRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const publicProjects = yield* PublicProjectService

    const handleGetGraph = (req: HttpServerRequest.HttpServerRequest) =>
      Effect.gen(function*() {
        const teamSlug = parseQueryParam(req, "team")
        const focusProjectSlug = parseQueryParam(req, "focus")
        const payload = yield* publicProjects.getGraph({ teamSlug, focusProjectSlug })
        return yield* jsonOk(payload)
      }).pipe(
        Effect.catch(() =>
          jsonError("Failed to load public project graph.", 500, "public_graph_error")
        )
      )

    return [
      declareRoute(PUBLIC_PROJECT_ROUTE_AUTH_SPECS.getProjectsGraph, handleGetGraph),
      declareRoute(PUBLIC_PROJECT_ROUTE_AUTH_SPECS.getGraphAlias, handleGetGraph),

      declareRoute(PUBLIC_PROJECT_ROUTE_AUTH_SPECS.getTeam, () =>
        Effect.gen(function*() {
          const params = yield* HttpRouter.params
          const teamSlug = (params["teamSlug"] ?? "").trim()
          const detail = yield* publicProjects.getTeam(teamSlug)
          if (!detail) {
            return yield* jsonError("Public team not found.", 404, "not_found")
          }
          return yield* jsonOk(detail)
        }).pipe(
          Effect.catch(() => jsonError("Failed to load public team.", 500, "public_team_error"))
        )
      ),

      declareRoute(PUBLIC_PROJECT_ROUTE_AUTH_SPECS.getProject, () =>
        Effect.gen(function*() {
          const params = yield* HttpRouter.params
          const teamSlug = (params["teamSlug"] ?? "").trim()
          const projectSlug = (params["projectSlug"] ?? "").trim()
          const detail = yield* publicProjects.getProject(teamSlug, projectSlug)
          if (!detail) {
            return yield* jsonError("Public project not found.", 404, "not_found")
          }
          return yield* jsonOk(detail)
        }).pipe(
          Effect.catch(() =>
            jsonError("Failed to load public project.", 500, "public_project_error")
          )
        )
      ),

      declareRoute(PUBLIC_PROJECT_ROUTE_AUTH_SPECS.getDirectoryMarkdown, () =>
        Effect.gen(function*() {
          const graph = yield* publicProjects.getGraph()
          return markdownOk(renderPublicGraphMarkdown(graph))
        }).pipe(
          Effect.catch(() =>
            jsonError("Failed to render public directory markdown.", 500, "public_md_error")
          )
        )
      ),

      declareRoute(PUBLIC_PROJECT_ROUTE_AUTH_SPECS.getZealotsAliasMarkdown, () =>
        Effect.gen(function*() {
          const detail = yield* publicProjects.getProject("openagents", CANONICAL_ZEALOT_PROJECT_SLUG)
          if (!detail) {
            return yield* jsonError("Public project not found.", 404, "not_found")
          }
          return markdownOk(renderPublicProjectMarkdown(detail))
        }).pipe(
          Effect.catch(() =>
            jsonError("Failed to render Zealot project markdown.", 500, "public_md_error")
          )
        )
      ),

      declareRoute(PUBLIC_PROJECT_ROUTE_AUTH_SPECS.getProjectMarkdown, () =>
        Effect.gen(function*() {
          const params = yield* HttpRouter.params
          const teamSlug = (params["teamSlug"] ?? "").trim()
          const projectSlug = (params["projectSlug"] ?? "").trim()
          const detail = yield* publicProjects.getProject(teamSlug, projectSlug)
          if (!detail) {
            return yield* jsonError("Public project not found.", 404, "not_found")
          }
          return markdownOk(renderPublicProjectMarkdown(detail))
        }).pipe(
          Effect.catch(() =>
            jsonError("Failed to render public project markdown.", 500, "public_md_error")
          )
        )
      ),

      declareRoute(PUBLIC_PROJECT_ROUTE_AUTH_SPECS.getOpenAgentsProjectMarkdown, () =>
        Effect.gen(function*() {
          const params = yield* HttpRouter.params
          const projectSlug = (params["projectSlug"] ?? "").trim()
          const detail = yield* publicProjects.getProject("openagents", projectSlug)
          if (!detail) {
            return yield* jsonError("Public project not found.", 404, "not_found")
          }
          return markdownOk(renderPublicProjectMarkdown(detail))
        }).pipe(
          Effect.catch(() =>
            jsonError("Failed to render OpenAgents project markdown.", 500, "public_md_error")
          )
        )
      )
    ]
  })
)
