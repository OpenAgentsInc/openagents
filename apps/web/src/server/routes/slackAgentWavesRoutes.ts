// Firm reason: 1 (Effect v4 HTTP routes for Slack Agent Phases S2-S8: Action Review, Watches & Automations, Service Accounts, OAuth CIMD, Workspace Snapshots, Scoped Memories, Object Links, and /code Analytics).
import { Effect, Schema } from "effect"
import { HttpRouter, type HttpServerRequest } from "effect/http"
import { SLACK_CURATED_PROVIDER_CATALOG } from "@openagentsinc/shared/slack-provider-catalog.ts"
import { Auth } from "../Auth.ts"
import {
  decodeJsonBody,
  jsonError,
  jsonResponse,
  mapAnyError,
  resolveRequestOrigin
} from "../http/apiRouteHelpers.ts"
import { SlackAgentService, SlackAgentServiceError } from "../slack/SlackAgentService.ts"
import { buildMcpPluginClientMetadataDocument } from "../slack/SlackCredentialProxy.ts"
import { TeamProjectStore } from "../TeamProjectStore.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

const ROUTE_GET_MCP_PLUGIN_CIMD: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/oauth/client-metadata/mcp/:provider",
  authScope: "public",
  summary: "Publish OAuth 2.1 Client ID Metadata Document (CIMD) for zero-secret MCP provider authorization"
}

const ROUTE_GET_TEAM_SLACK_OPERATIONS: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/teams/:id/slack/operations",
  authScope: "team_member",
  summary: "Fetch consolidated Team Slack Agent S2-S8 operations state (Action Review, Watches, Automations, Service Accounts, Snapshots, Memories, /code Analytics, and 18-Provider Catalog)"
}

const ROUTE_POST_TEAM_SLACK_WATCH: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/teams/:id/slack/watches",
  authScope: "team_member",
  summary: "Create an ephemeral thread-bound resource watch (14d default / 30d max TTL)"
}

const ROUTE_DELETE_TEAM_SLACK_WATCH: DeclaredRouteSpec = {
  method: "DELETE",
  path: "/api/teams/:id/slack/watches/:watchId",
  authScope: "team_member",
  summary: "Cancel an active resource watch"
}

const ROUTE_POST_TEAM_SLACK_AUTOMATION: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/teams/:id/slack/automations",
  authScope: "team_member",
  summary: "Create a scheduled or event automation for a Slack channel or DM"
}

const ROUTE_PATCH_TEAM_SLACK_AUTOMATION: DeclaredRouteSpec = {
  method: "PATCH",
  path: "/api/teams/:id/slack/automations/:automationId",
  authScope: "team_member",
  summary: "Update automation instruction, schedule, or lifecycle status with automatic non-creator credential downgrade"
}

const ROUTE_DELETE_TEAM_SLACK_AUTOMATION: DeclaredRouteSpec = {
  method: "DELETE",
  path: "/api/teams/:id/slack/automations/:automationId",
  authScope: "team_member",
  summary: "Delete a scheduled or event automation"
}

const ROUTE_POST_TEAM_SLACK_SERVICE_ACCOUNT: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/teams/:id/slack/service-accounts",
  authScope: "team_member",
  summary: "Connect an organization-owned shared service account for a provider plugin"
}

const ROUTE_DELETE_TEAM_SLACK_SERVICE_ACCOUNT: DeclaredRouteSpec = {
  method: "DELETE",
  path: "/api/teams/:id/slack/service-accounts/:pluginName",
  authScope: "team_member",
  summary: "Disconnect an organization-owned shared service account"
}

const ROUTE_POST_TEAM_SLACK_WORKSPACE_RECIPE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/teams/:id/slack/workspaces",
  authScope: "team_member",
  summary: "Create or update a multi-repository Workspace snapshot recipe with credential-free snapshot warmup"
}

const ROUTE_POST_TEAM_SLACK_MEMORY: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/teams/:id/slack/memories",
  authScope: "team_member",
  summary: "Store or consolidate a scoped memory with automatic contradiction retirement"
}

const ROUTE_FORGET_TEAM_SLACK_MEMORY: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/teams/:id/slack/memories/:memoryId/forget",
  authScope: "team_member",
  summary: "Archive (forget) an active memory"
}

const ROUTE_RESTORE_TEAM_SLACK_MEMORY: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/teams/:id/slack/memories/:memoryId/restore",
  authScope: "team_member",
  summary: "Restore an archived memory back into active recall"
}

const ROUTE_RESOLVE_TEAM_SLACK_OBJECT_LINKS: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/teams/:id/slack/object-links/resolve",
  authScope: "team_member",
  summary: "Resolve viewer-authorized object link cards with cacheOnlyReads support"
}

export const SLACK_AGENT_WAVES_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_GET_MCP_PLUGIN_CIMD,
  ROUTE_GET_TEAM_SLACK_OPERATIONS,
  ROUTE_POST_TEAM_SLACK_WATCH,
  ROUTE_DELETE_TEAM_SLACK_WATCH,
  ROUTE_POST_TEAM_SLACK_AUTOMATION,
  ROUTE_PATCH_TEAM_SLACK_AUTOMATION,
  ROUTE_DELETE_TEAM_SLACK_AUTOMATION,
  ROUTE_POST_TEAM_SLACK_SERVICE_ACCOUNT,
  ROUTE_DELETE_TEAM_SLACK_SERVICE_ACCOUNT,
  ROUTE_POST_TEAM_SLACK_WORKSPACE_RECIPE,
  ROUTE_POST_TEAM_SLACK_MEMORY,
  ROUTE_FORGET_TEAM_SLACK_MEMORY,
  ROUTE_RESTORE_TEAM_SLACK_MEMORY,
  ROUTE_RESOLVE_TEAM_SLACK_OBJECT_LINKS
]

const CreateWatchBody = Schema.Struct({
  channelId: Schema.String,
  threadTs: Schema.optional(Schema.String),
  provider: Schema.Literals(["github", "sentry", "linear", "vercel", "slack"]),
  resourceId: Schema.String,
  events: Schema.Array(Schema.String),
  intent: Schema.String
})

const CreateAutomationBody = Schema.Struct({
  title: Schema.String,
  triggerKind: Schema.Literals(["schedule", "event"]),
  cronOrOnceSpec: Schema.optional(Schema.String),
  eventProvider: Schema.optional(Schema.Literals(["github", "sentry", "linear", "vercel", "slack"])),
  eventName: Schema.optional(Schema.String),
  includeFilters: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  excludeFilters: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  instruction: Schema.String,
  destinationChannelId: Schema.String,
  destinationVisibility: Schema.optional(Schema.Literals(["public", "private", "slack_connect", "dm"])),
  credentialMode: Schema.optional(Schema.Literals(["bot_service_account", "creator_delegated"]))
})

const PatchAutomationBody = Schema.Struct({
  expectedRevision: Schema.Number,
  instruction: Schema.optional(Schema.String),
  cronOrOnceSpec: Schema.optional(Schema.String),
  lifecycleStatus: Schema.optional(
    Schema.Literals(["active", "paused", "blocked_rate_limit", "blocked_misconfigured", "completed"])
  )
})

const ConnectServiceAccountBody = Schema.Struct({
  pluginName: Schema.String,
  accessToken: Schema.String
})

const UpsertWorkspaceRecipeBody = Schema.Struct({
  name: Schema.String,
  repositories: Schema.Array(
    Schema.Struct({
      provider: Schema.Literals(["github", "gitlab"]),
      identifier: Schema.String
    })
  ),
  setupScript: Schema.String,
  vcpus: Schema.optional(Schema.Number)
})

const StoreMemoryBody = Schema.Struct({
  subjectKey: Schema.String,
  text: Schema.String,
  contradictAndRetireExistingSubject: Schema.optional(Schema.Boolean)
})

const ResolveObjectLinksBody = Schema.Struct({
  urls: Schema.Array(Schema.String),
  cacheOnly: Schema.optional(Schema.Boolean)
})

const mapErr = (err: unknown) => {
  if (err instanceof SlackAgentServiceError) {
    return jsonError(err.status, err.message)
  }
  return mapAnyError(err)
}

const readParam = (name: string) =>
  Effect.gen(function*() {
    const params = yield* HttpRouter.params
    const val = params[name]
    if (!val || val.trim().length === 0) {
      return yield* Effect.fail(new SlackAgentServiceError(`Missing path parameter :${name}`, 400))
    }
    return decodeURIComponent(val.trim())
  })

export const SlackAgentWavesRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const auth = yield* Auth
    const teamStore = yield* TeamProjectStore
    const slackService = yield* SlackAgentService

    const requireMember = (req: HttpServerRequest.HttpServerRequest) =>
      Effect.gen(function*() {
        const principal = yield* auth.resolveHeaders(req.headers, req.method)
        const teamId = yield* readParam("id")
        const team = yield* teamStore.getTeam(principal.accountId, teamId)
        return { principal, teamId, team }
      })

    const buildOperationsSnapshot = (teamId: string, accountId: string) => {
      const prs = slackService.codeUpkeep.listPullRequests(teamId)
      const codeAnalytics = slackService.objectLinksAndAnalytics.computeCodeAnalytics(prs)
      return {
        checkpoints: slackService.actionReviewer.listCheckpointsForTeam(teamId),
        inboxItems: slackService.codeUpkeep.listInboxItems(teamId, "open"),
        watches: slackService.watchesAndAutomations.listWatches(teamId),
        automations: slackService.watchesAndAutomations.listAutomations(teamId),
        serviceAccounts: slackService.credentialProxy.listServiceAccounts(teamId),
        workspaceRecipes: slackService.snapshotsAndCache.listWorkspaceRecipes(teamId),
        cacheHealth: slackService.snapshotsAndCache.getCacheHealthSummary(),
        activeMemories: slackService.memoryLifecycle.listMemories({
          teamId,
          archived: false,
          viewerAccountId: accountId
        }),
        archivedMemories: slackService.memoryLifecycle.listMemories({
          teamId,
          archived: true,
          viewerAccountId: accountId
        }),
        codeAnalytics,
        providerCatalog: SLACK_CURATED_PROVIDER_CATALOG
      }
    }

    return [
      declareRoute(
        ROUTE_GET_MCP_PLUGIN_CIMD,
        (req) =>
          Effect.gen(function*() {
            const provider = yield* readParam("provider")
            const origin = resolveRequestOrigin(req) ?? "https://openagents.com"
            const doc = buildMcpPluginClientMetadataDocument({
              publicOrigin: origin,
              pluginName: provider
            })
            return yield* jsonResponse(doc, 200, { "cache-control": "public, max-age=300" })
          }).pipe(Effect.catch(mapErr))
      ),

      declareRoute(
        ROUTE_GET_TEAM_SLACK_OPERATIONS,
        (req) =>
          Effect.gen(function*() {
            const { principal, teamId } = yield* requireMember(req)
            return yield* jsonResponse(
              buildOperationsSnapshot(teamId, principal.accountId),
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapErr))
      ),

      declareRoute(
        ROUTE_POST_TEAM_SLACK_WATCH,
        (req) =>
          Effect.gen(function*() {
            const { principal, teamId } = yield* requireMember(req)
            const body = yield* decodeJsonBody(CreateWatchBody, req)
            const threadTs = body.threadTs ?? `${Math.floor(Date.now() / 1000)}.000000`
            const created = slackService.watchesAndAutomations.createWatch({
              teamId,
              conversationKey: `${teamId}:${body.channelId}:${threadTs}`,
              channelId: body.channelId,
              threadTs,
              provider: body.provider,
              resourceId: body.resourceId,
              events: body.events,
              intent: body.intent,
              requesterAccountId: principal.accountId,
              requesterSlackUserId: principal.accountId
            })
            return yield* jsonResponse({ watch: created }, 201)
          }).pipe(Effect.catch(mapErr))
      ),

      declareRoute(
        ROUTE_DELETE_TEAM_SLACK_WATCH,
        (req) =>
          Effect.gen(function*() {
            yield* requireMember(req)
            const watchId = yield* readParam("watchId")
            const cancelled = slackService.watchesAndAutomations.cancelWatch(watchId)
            return yield* jsonResponse({ cancelled }, 200)
          }).pipe(Effect.catch(mapErr))
      ),

      declareRoute(
        ROUTE_POST_TEAM_SLACK_AUTOMATION,
        (req) =>
          Effect.gen(function*() {
            const { principal, teamId } = yield* requireMember(req)
            const body = yield* decodeJsonBody(CreateAutomationBody, req)
            const res = slackService.watchesAndAutomations.createAutomation({
              teamId,
              title: body.title,
              triggerKind: body.triggerKind,
              cronOrOnceSpec: body.cronOrOnceSpec,
              eventProvider: body.eventProvider,
              eventName: body.eventName,
              includeFilters: body.includeFilters,
              excludeFilters: body.excludeFilters,
              instruction: body.instruction,
              destinationChannelId: body.destinationChannelId,
              destinationVisibility: body.destinationVisibility ?? "public",
              creatorAccountId: principal.accountId,
              creatorSlackUserId: principal.accountId,
              credentialMode: body.credentialMode
            })
            if (!res.ok) {
              return yield* jsonError(400, res.error ?? "Invalid automation specification.")
            }
            return yield* jsonResponse({ automation: res.automation }, 201)
          }).pipe(Effect.catch(mapErr))
      ),

      declareRoute(
        ROUTE_PATCH_TEAM_SLACK_AUTOMATION,
        (req) =>
          Effect.gen(function*() {
            const { principal } = yield* requireMember(req)
            const automationId = yield* readParam("automationId")
            const body = yield* decodeJsonBody(PatchAutomationBody, req)
            const res = slackService.watchesAndAutomations.updateAutomation({
              automationId,
              actorAccountId: principal.accountId,
              expectedRevision: body.expectedRevision,
              instruction: body.instruction,
              cronOrOnceSpec: body.cronOrOnceSpec,
              lifecycleStatus: body.lifecycleStatus
            })
            if (!res.ok) {
              return yield* jsonError(res.conflict ? 409 : 400, res.error ?? "Automation update failed.")
            }
            return yield* jsonResponse({ automation: res.automation }, 200)
          }).pipe(Effect.catch(mapErr))
      ),

      declareRoute(
        ROUTE_DELETE_TEAM_SLACK_AUTOMATION,
        (req) =>
          Effect.gen(function*() {
            const { principal } = yield* requireMember(req)
            const automationId = yield* readParam("automationId")
            const deleted = slackService.watchesAndAutomations.deleteAutomation(
              automationId,
              principal.accountId
            )
            return yield* jsonResponse({ deleted }, 200)
          }).pipe(Effect.catch(mapErr))
      ),

      declareRoute(
        ROUTE_POST_TEAM_SLACK_SERVICE_ACCOUNT,
        (req) =>
          Effect.gen(function*() {
            const { principal, teamId } = yield* requireMember(req)
            const body = yield* decodeJsonBody(ConnectServiceAccountBody, req)
            const info = slackService.credentialProxy.connectServiceAccount({
              teamId,
              pluginName: body.pluginName,
              connectedByAdminEmail: principal.email ?? principal.accountId,
              accessToken: body.accessToken
            })
            return yield* jsonResponse({ serviceAccount: info }, 201)
          }).pipe(Effect.catch(mapErr))
      ),

      declareRoute(
        ROUTE_DELETE_TEAM_SLACK_SERVICE_ACCOUNT,
        (req) =>
          Effect.gen(function*() {
            const { teamId } = yield* requireMember(req)
            const pluginName = yield* readParam("pluginName")
            const disconnected = slackService.credentialProxy.disconnectServiceAccount(
              teamId,
              pluginName
            )
            return yield* jsonResponse({ disconnected }, 200)
          }).pipe(Effect.catch(mapErr))
      ),

      declareRoute(
        ROUTE_POST_TEAM_SLACK_WORKSPACE_RECIPE,
        (req) =>
          Effect.gen(function*() {
            const { teamId } = yield* requireMember(req)
            const body = yield* decodeJsonBody(UpsertWorkspaceRecipeBody, req)
            const recipe = slackService.snapshotsAndCache.upsertWorkspaceRecipe({
              teamId,
              name: body.name,
              repositories: body.repositories,
              setupScript: body.setupScript,
              vcpus: body.vcpus
            })
            return yield* jsonResponse({ workspace: recipe }, 201)
          }).pipe(Effect.catch(mapErr))
      ),

      declareRoute(
        ROUTE_POST_TEAM_SLACK_MEMORY,
        (req) =>
          Effect.gen(function*() {
            const { teamId } = yield* requireMember(req)
            const body = yield* decodeJsonBody(StoreMemoryBody, req)
            const res = slackService.memoryLifecycle.storeOrConsolidateMemory({
              teamId,
              scope: "public",
              ownerScopeId: teamId,
              conversationVisibility: "public",
              subjectKey: body.subjectKey,
              text: body.text,
              learnedMode: "explicit",
              sourceConversationKey: `console:${teamId}`,
              contradictAndRetireExistingSubject: body.contradictAndRetireExistingSubject ?? true
            })
            if (!res.allowed) {
              return yield* jsonError(400, res.error ?? "Memory write denied.")
            }
            return yield* jsonResponse(res, 201)
          }).pipe(Effect.catch(mapErr))
      ),

      declareRoute(
        ROUTE_FORGET_TEAM_SLACK_MEMORY,
        (req) =>
          Effect.gen(function*() {
            yield* requireMember(req)
            const memoryId = yield* readParam("memoryId")
            const archived = slackService.memoryLifecycle.forgetMemory(memoryId)
            if (!archived) return yield* jsonError(404, "Memory not found.")
            return yield* jsonResponse({ memory: archived }, 200)
          }).pipe(Effect.catch(mapErr))
      ),

      declareRoute(
        ROUTE_RESTORE_TEAM_SLACK_MEMORY,
        (req) =>
          Effect.gen(function*() {
            yield* requireMember(req)
            const memoryId = yield* readParam("memoryId")
            const restored = slackService.memoryLifecycle.restoreArchivedMemory(memoryId)
            if (!restored) return yield* jsonError(404, "Archived memory not found.")
            return yield* jsonResponse({ memory: restored }, 200)
          }).pipe(Effect.catch(mapErr))
      ),

      declareRoute(
        ROUTE_RESOLVE_TEAM_SLACK_OBJECT_LINKS,
        (req) =>
          Effect.gen(function*() {
            const { principal } = yield* requireMember(req)
            const body = yield* decodeJsonBody(ResolveObjectLinksBody, req)
            const resolved = yield* Effect.tryPromise({
              try: () =>
                slackService.objectLinksAndAnalytics.resolveObjectCards({
                  viewerAccountId: principal.accountId,
                  urls: body.urls,
                  cacheOnly: body.cacheOnly
                }),
              catch: (e) =>
                new SlackAgentServiceError(
                  e instanceof Error ? e.message : String(e),
                  500
                )
            })
            return yield* jsonResponse(
              { cards: Object.fromEntries(resolved.entries()) },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapErr))
      )
    ]
  })
)
