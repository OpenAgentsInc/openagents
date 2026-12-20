/**
 * Layer 3 — `openagents_cloud` WorkspaceTool for cloud-enabled Psionic Code sessions (`#14942`).
 *
 * Strictly instantiated via `cloudCapabilities.createCloudApiTool(...)` (`#capabilities/cloud`)
 * so local-only (`v0.2` / `local-psionic`) bundles never pull in cloud API endpoints.
 */
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type { OpenAgentsStoredAuth } from "../auth/openagentsAuth.ts"
import {
  bindWorkspaceToCloudTeam,
  callOpenAgentsApi,
  fetchCloudStatusSummary,
  getCloudEnvironment,
  getCloudTeam,
  listCloudConversations,
  listCloudEnvironments,
  listCloudHostEnvironments,
  listCloudTeams,
  type CloudApiClientOptions
} from "../cloud/openagentsApi.ts"
import type { WorkspaceTool } from "../tools/workspaceTools.ts"

export const OPENAGENTS_CLOUD_TOOL_NAME = "openagents_cloud" as const

const ACTIONS = [
  "status",
  "teams",
  "team",
  "envs",
  "env",
  "hosts",
  "conversations",
  "use",
  "api"
] as const

const METHODS = ["GET", "POST", "PATCH", "PUT", "DELETE"] as const

const OpenAgentsCloudInputSchema = Schema.Struct({
  action: Schema.Literals(ACTIONS),
  team: Schema.optionalKey(Schema.String),
  env: Schema.optionalKey(Schema.String),
  method: Schema.optionalKey(Schema.Literals(METHODS)),
  path: Schema.optionalKey(Schema.String),
  body: Schema.optionalKey(Schema.Unknown),
  limit: Schema.optionalKey(Schema.Number)
})

const OpenAgentsCloudInputJson = Schema.fromJsonString(OpenAgentsCloudInputSchema)

export interface CreateOpenAgentsCloudToolOptions {
  readonly getCloudAuth?: (() => OpenAgentsStoredAuth | undefined) | undefined
  readonly getCwd: () => string
  readonly getHomeDir?: (() => string | undefined) | undefined
  readonly getFetchImpl?: (() => typeof fetch | undefined) | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
}

export function createOpenAgentsCloudTool(
  options: CreateOpenAgentsCloudToolOptions
): WorkspaceTool {
  const getClientOpts = (): CloudApiClientOptions => ({
    cloudAuth: options.getCloudAuth?.(),
    homeDir: options.getHomeDir?.(),
    fetchImpl: options.getFetchImpl?.(),
    env: options.env
  })

  return {
    name: OPENAGENTS_CLOUD_TOOL_NAME,
    description:
      "Interact directly with the authenticated OpenAgents Cloud Control-Plane API: inspect account status/credits, list or inspect teams (e.g. graphene-grotto), sandbox environments and repos, connected hosts, conversations, bind the workspace (.openagents/cloud.json), or invoke relative /api/* endpoints.",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: [...ACTIONS],
          description:
            "Operation: status | teams | team | envs | env | hosts | conversations | use | api"
        },
        team: {
          type: "string",
          description: "Team slug or UUID (required for action='team' or action='use')"
        },
        env: {
          type: "string",
          description: "Environment name or UUID (for action='env' or optional override on action='use')"
        },
        method: {
          type: "string",
          enum: [...METHODS],
          description: "HTTP method for action='api' (default: GET)"
        },
        path: {
          type: "string",
          description: "Relative OpenAgents API path starting with '/' for action='api' (e.g. '/api/teams')"
        },
        body: {
          type: "object",
          description: "Optional JSON object payload for POST/PATCH/PUT on action='api'"
        },
        limit: {
          type: "number",
          description: "Optional max items for action='conversations' (default 20)"
        }
      },
      required: ["action"]
    },
    origin: "builtin",
    readOnly: false,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => false,
    isConcurrencySafe: () => true,
    isDestructive: () => false,
    summarizeArgs: (rawArgs) => {
      const decoded = Schema.decodeOption(OpenAgentsCloudInputJson)(rawArgs.trim() || "{}")
      if (Option.isSome(decoded)) {
        const v = decoded.value
        if (v.action === "api" && v.path) return `${v.method ?? "GET"} ${v.path}`
        if (v.team) return `${v.action} ${v.team}`
        if (v.env) return `${v.action} ${v.env}`
        return v.action
      }
      return "cloud"
    },
    executeRaw: (rawInput) =>
      Effect.promise(async () => {
        const decoded = Schema.decodeOption(OpenAgentsCloudInputJson)(rawInput)
        if (Option.isNone(decoded)) {
          return {
            ok: false,
            content: JSON.stringify({
              ok: false,
              error:
                "Invalid openagents_cloud input. Expected JSON with { action: 'status'|'teams'|'team'|'envs'|'env'|'hosts'|'conversations'|'use'|'api', ... }."
            }),
            preview: "invalid openagents_cloud input"
          }
        }
        const args = decoded.value
        const clientOpts = getClientOpts()
        const cwd = options.getCwd()

        const run = async <A>(
          eff: Effect.Effect<A, { readonly code: string; readonly message: string; readonly status?: number | undefined }>
        ) =>
          Effect.runPromise(
            eff.pipe(
              Effect.match({
                onSuccess: (value) => ({ ok: true as const, value }),
                onFailure: (error) => ({ ok: false as const, error })
              })
            )
          )

        if (args.action === "status") {
          const summary = await fetchCloudStatusSummary(cwd, clientOpts)
          return {
            ok: summary.whoami.loggedIn,
            content: JSON.stringify(summary, null, 2),
            preview: summary.whoami.loggedIn
              ? `${summary.whoami.email ?? summary.whoami.accountId ?? "logged-in"}${summary.binding ? ` · ${summary.binding.teamSlug}` : ""}`
              : "not logged in"
          }
        }

        if (args.action === "teams") {
          const res = await run(listCloudTeams(clientOpts))
          if (!res.ok) {
            return { ok: false, content: JSON.stringify(res, null, 2), preview: res.error.message }
          }
          return {
            ok: true,
            content: JSON.stringify({ ok: true, teams: res.value }, null, 2),
            preview: `${res.value.length} team(s)`
          }
        }

        if (args.action === "team") {
          if (!args.team) {
            return { ok: false, content: JSON.stringify({ ok: false, error: "team is required" }), preview: "missing team" }
          }
          const res = await run(getCloudTeam(args.team, clientOpts))
          if (!res.ok) {
            return { ok: false, content: JSON.stringify(res, null, 2), preview: res.error.message }
          }
          return {
            ok: true,
            content: JSON.stringify({ ok: true, ...res.value }, null, 2),
            preview: `${res.value.team.slug} (${res.value.members.length} members)`
          }
        }

        if (args.action === "envs") {
          const res = await run(listCloudEnvironments(clientOpts))
          if (!res.ok) {
            return { ok: false, content: JSON.stringify(res, null, 2), preview: res.error.message }
          }
          return {
            ok: true,
            content: JSON.stringify({ ok: true, environments: res.value }, null, 2),
            preview: `${res.value.length} environment(s)`
          }
        }

        if (args.action === "env") {
          if (!args.env) {
            return { ok: false, content: JSON.stringify({ ok: false, error: "env is required" }), preview: "missing env" }
          }
          const res = await run(getCloudEnvironment(args.env, clientOpts))
          if (!res.ok) {
            return { ok: false, content: JSON.stringify(res, null, 2), preview: res.error.message }
          }
          return {
            ok: true,
            content: JSON.stringify({ ok: true, environment: res.value }, null, 2),
            preview: `${res.value.name} (${res.value.repos.length} repos)`
          }
        }

        if (args.action === "hosts") {
          const res = await run(listCloudHostEnvironments(clientOpts))
          if (!res.ok) {
            return { ok: false, content: JSON.stringify(res, null, 2), preview: res.error.message }
          }
          return {
            ok: true,
            content: JSON.stringify({ ok: true, hosts: res.value }, null, 2),
            preview: `${res.value.length} host(s)`
          }
        }

        if (args.action === "conversations") {
          const res = await run(listCloudConversations({ limit: args.limit }, clientOpts))
          if (!res.ok) {
            return { ok: false, content: JSON.stringify(res, null, 2), preview: res.error.message }
          }
          return {
            ok: true,
            content: JSON.stringify({ ok: true, conversations: res.value }, null, 2),
            preview: `${res.value.length} conversation(s)`
          }
        }

        if (args.action === "use") {
          if (!args.team) {
            return { ok: false, content: JSON.stringify({ ok: false, error: "team is required" }), preview: "missing team" }
          }
          const res = await run(
            bindWorkspaceToCloudTeam({ cwd, teamSelector: args.team, envSelector: args.env }, clientOpts)
          )
          if (!res.ok) {
            return { ok: false, content: JSON.stringify(res, null, 2), preview: res.error.message }
          }
          return {
            ok: true,
            content: JSON.stringify({ ok: true, ...res.value }, null, 2),
            preview: `bound ${res.value.binding.teamSlug}`
          }
        }

        // action === "api"
        if (!args.path) {
          return { ok: false, content: JSON.stringify({ ok: false, error: "path is required for action='api'" }), preview: "missing path" }
        }
        const method = args.method ?? "GET"
        const res = await run(callOpenAgentsApi({ method, path: args.path, body: args.body }, clientOpts))
        if (!res.ok) {
          return { ok: false, content: JSON.stringify(res, null, 2), preview: res.error.message }
        }
        return {
          ok: res.value.ok,
          content: JSON.stringify(res.value, null, 2),
          preview: `HTTP ${res.value.status} ${method} ${res.value.path}`
        }
      })
  }
}
