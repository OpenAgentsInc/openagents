import { Query } from "effect/ui"
import { Effect, Layer, Option, Schema } from "effect"
import { defaultApiHttpBoundary } from "@openagentsinc/shared/effect-http-client.ts"
import {
  normalizeProjectMcpConnectorSummary,
  ProjectMcpAuthChallenge,
  ProjectMcpConnectorSummary,
  ProjectMcpToolSummary
} from "@openagentsinc/shared/project-connectors.ts"
import {
  EMPTY_PROJECT_WORKFLOWS_SNAPSHOT,
  ProjectWorkflowsSnapshot
} from "@openagentsinc/shared/workflows.ts"
import {
  ProjectMcpConnectorRawWireSchema,
  ProjectMcpConnectorsWireSchema,
  ProjectMcpToolsWireSchema,
  ProjectWorkflowsPartialWireSchema
} from "../services/clientWireSchemas.ts"
import { decodeResponseJsonOrElse } from "../services/fetchSchemaJson.ts"
import { WorkspaceQueryError } from "./WorkspaceQueryError.ts"

export const ProjectMcpStateResult = Schema.Struct({
  connectors: Schema.Array(ProjectMcpConnectorSummary),
  tools: Schema.Array(ProjectMcpToolSummary),
  authChallenges: Schema.Array(ProjectMcpAuthChallenge),
  error: Schema.NullOr(Schema.String)
})
export type ProjectMcpStateResult = typeof ProjectMcpStateResult.Type

const EMPTY_PROJECT_MCP_STATE: ProjectMcpStateResult = {
  connectors: [],
  tools: [],
  authChallenges: [],
  error: null
}

export class ProjectMcpStateQuery extends Query.Service<ProjectMcpStateQuery>()(
  "openagents/ProjectMcpStateQuery",
  {
    args: {
      projectId: Schema.String,
      refresh: Schema.optional(Schema.Number),
      refreshTools: Schema.optional(Schema.Boolean)
    },
    success: ProjectMcpStateResult,
    error: WorkspaceQueryError,
    staleTime: "15 seconds"
  }
) {
  static readonly makeLayerBrowser = (opts?: {
    readonly isSignedOut?: (() => Effect.Effect<boolean>) | undefined
  }): Layer.Layer<ProjectMcpStateQuery> =>
    this.toLayer(({ projectId, refreshTools }) =>
      Effect.gen(function*() {
        const clean = projectId.trim()
        if (clean.length === 0) return EMPTY_PROJECT_MCP_STATE
        if (opts?.isSignedOut !== undefined && (yield* opts.isSignedOut())) {
          return {
            ...EMPTY_PROJECT_MCP_STATE,
            error: "Log in to load project connectors."
          }
        }
        return yield* Effect.promise(async (): Promise<ProjectMcpStateResult> => {
          try {
            const enc = encodeURIComponent(clean)
            const connRes = await defaultApiHttpBoundary.fetch(
              `/api/projects/${enc}/mcp/connectors`,
              { cache: "no-store" }
            )
            if (!connRes.ok) {
              return {
                ...EMPTY_PROJECT_MCP_STATE,
                error:
                  connRes.status === 401 || connRes.status === 403
                    ? "Log in to load project connectors."
                    : `Could not load connectors (HTTP ${connRes.status}).`
              }
            }
            const connData = await decodeResponseJsonOrElse(
              connRes,
              ProjectMcpConnectorsWireSchema,
              () => ({})
            )
            const rawConns = connData.connectors ?? []
            const connectors: Array<ProjectMcpConnectorSummary> = rawConns
              .map((item) => Schema.decodeUnknownOption(ProjectMcpConnectorRawWireSchema)(item))
              .filter(Option.isSome)
              .map((opt) => normalizeProjectMcpConnectorSummary(opt.value))

            if (connectors.length === 0) {
              return { connectors: [], tools: [], authChallenges: [], error: null }
            }

            const toolsUrl = refreshTools
              ? `/api/projects/${enc}/mcp/tools?refresh=1`
              : `/api/projects/${enc}/mcp/tools`
            const toolsRes = await defaultApiHttpBoundary
              .fetch(toolsUrl, { cache: "no-store" })
              .catch(() => null)
            if (!toolsRes || !toolsRes.ok) {
              return { connectors, tools: [], authChallenges: [], error: null }
            }
            const toolsData = await decodeResponseJsonOrElse(
              toolsRes,
              ProjectMcpToolsWireSchema,
              () => ({})
            )
            const tools: Array<ProjectMcpToolSummary> = (
              Array.isArray(toolsData.tools) ? toolsData.tools : []
            )
              .filter(
                (t): t is Record<string, unknown> =>
                  typeof t === "object" &&
                  t !== null &&
                  typeof t["connectorId"] === "string" &&
                  typeof t["name"] === "string"
              )
              .map((t) => ({
                connectorId: String(t["connectorId"]),
                connectorName:
                  typeof t["connectorName"] === "string"
                    ? t["connectorName"]
                    : String(t["connectorId"]),
                qualifiedName:
                  typeof t["qualifiedName"] === "string"
                    ? t["qualifiedName"]
                    : `${String(t["connectorId"])}__${String(t["name"])}`,
                name: String(t["name"]),
                ...(typeof t["description"] === "string" ? { description: t["description"] } : {}),
                ...(typeof t["protocolVersion"] === "string"
                  ? { protocolVersion: t["protocolVersion"] }
                  : {})
              }))
            const authChallenges: Array<ProjectMcpAuthChallenge> = (
              Array.isArray(toolsData.authRequired) ? toolsData.authRequired : []
            )
              .filter(
                (c): c is Record<string, unknown> =>
                  typeof c === "object" &&
                  c !== null &&
                  typeof c["connectorId"] === "string" &&
                  typeof c["authorizeUrl"] === "string"
              )
              .map((c) => ({
                connectorId: String(c["connectorId"]),
                connectorName:
                  typeof c["connectorName"] === "string"
                    ? c["connectorName"]
                    : String(c["connectorId"]),
                authorizeUrl: String(c["authorizeUrl"]),
                reason:
                  typeof c["reason"] === "string" ? c["reason"] : "OAuth authorization required"
              }))
            const firstErr =
              Array.isArray(toolsData.errors) && toolsData.errors.length > 0
                ? toolsData.errors
                    .map((e) => e.message)
                    .filter((m): m is string => typeof m === "string" && m.trim().length > 0)[0] ??
                  null
                : null
            return {
              connectors,
              tools,
              authChallenges,
              error: firstErr
            }
          } catch {
            return {
              ...EMPTY_PROJECT_MCP_STATE,
              error: "Unable to reach OpenAgents Cloud to load connectors."
            }
          }
        })
      })
    )

  static readonly layerBrowser = ProjectMcpStateQuery.makeLayerBrowser()

  static readonly layerSsr = this.toLayer(() => Effect.succeed(EMPTY_PROJECT_MCP_STATE))
}

export class ProjectWorkflowsQuery extends Query.Service<ProjectWorkflowsQuery>()(
  "openagents/ProjectWorkflowsQuery",
  {
    args: {
      projectId: Schema.String,
      refresh: Schema.optional(Schema.Number)
    },
    success: ProjectWorkflowsSnapshot,
    error: WorkspaceQueryError,
    staleTime: "5 seconds"
  }
) {
  static readonly makeLayerBrowser = (opts?: {
    readonly isSignedOut?: (() => Effect.Effect<boolean>) | undefined
  }): Layer.Layer<ProjectWorkflowsQuery> =>
    this.toLayer(({ projectId }) =>
      Effect.gen(function*() {
        const clean = projectId.trim()
        if (clean.length === 0) return EMPTY_PROJECT_WORKFLOWS_SNAPSHOT("")
        if (opts?.isSignedOut !== undefined && (yield* opts.isSignedOut())) {
          return {
            ...EMPTY_PROJECT_WORKFLOWS_SNAPSHOT(clean),
            error: "Log in to load durable workflows."
          }
        }
        return yield* Effect.promise(async (): Promise<ProjectWorkflowsSnapshot> => {
          try {
            const res = await defaultApiHttpBoundary.fetch(
              `/api/projects/${encodeURIComponent(clean)}/workflows`,
              { cache: "no-store" }
            )
            if (!res.ok) {
              return {
                ...EMPTY_PROJECT_WORKFLOWS_SNAPSHOT(clean),
                error:
                  res.status === 401 || res.status === 403
                    ? "Log in to load durable workflows."
                    : `Could not load workflows (HTTP ${res.status}).`
              }
            }
            const raw = await decodeResponseJsonOrElse(
              res,
              Schema.NullOr(ProjectWorkflowsPartialWireSchema),
              () => null
            )
            if (!raw || typeof raw !== "object") {
              return EMPTY_PROJECT_WORKFLOWS_SNAPSHOT(clean)
            }
            return {
              projectId: typeof raw.projectId === "string" ? raw.projectId : clean,
              workflows: Array.isArray(raw.workflows) ? [...raw.workflows] : [],
              runs: Array.isArray(raw.runs) ? [...raw.runs] : [],
              openQuestions: Array.isArray(raw.openQuestions) ? [...raw.openQuestions] : [],
              deliveries: Array.isArray(raw.deliveries) ? [...raw.deliveries] : [],
              error: typeof raw.error === "string" ? raw.error : null
            }
          } catch {
            return {
              ...EMPTY_PROJECT_WORKFLOWS_SNAPSHOT(clean),
              error: "Unable to reach OpenAgents Cloud to load workflows."
            }
          }
        })
      })
    )

  static readonly layerBrowser = ProjectWorkflowsQuery.makeLayerBrowser()

  static readonly layerSsr = this.toLayer(({ projectId }) =>
    Effect.succeed(EMPTY_PROJECT_WORKFLOWS_SNAPSHOT(projectId))
  )
}
