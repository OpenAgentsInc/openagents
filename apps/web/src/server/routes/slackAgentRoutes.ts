// Firm reason: 1 (Effect v4 HTTP route module for OpenAgents Pro Slack Agent: team pairing, Socket Mode control, pre-join channel bindings, compliance export, OAuth v2, and v0 HMAC-SHA256 webhooks).
import { Effect } from "effect"
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http"
import {
  parseSlackFormParams,
  parseSlackInteractivePayload
} from "@openagentsinc/shared/node/slack-signature.ts"
import {
  ConnectSlackWorkspaceRequest,
  SendSlackTestMessageRequest,
  SlackSocketControlRequest,
  UpsertSlackChannelBindingRequest
} from "@openagentsinc/shared/slack-agent.ts"
import { Auth } from "../Auth.ts"
import {
  decodeJsonBody,
  jsonError,
  jsonResponse,
  mapAnyError,
  readSessionId,
  resolveRequestOrigin
} from "../http/apiRouteHelpers.ts"
import { SlackAgentService, SlackAgentServiceError } from "../slack/SlackAgentService.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

const ROUTE_GET_TEAM_SLACK: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/teams/:id/slack",
  authScope: "team_member",
  summary: "Fetch Team Slack Agent connection status, Socket Mode state, channel bindings, Agent Q sidecar status, and activity log"
}

const ROUTE_GET_TEAM_SLACK_MANIFEST: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/teams/:id/slack/manifest",
  authScope: "team_member",
  summary: "Generate ready-to-import Slack App Manifest YAML and JSON for Socket Mode or HTTPS Webhooks"
}

const ROUTE_CONNECT_TEAM_SLACK: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/teams/:id/slack/connect",
  authScope: "team_member",
  summary: "Pair or update a Team Slack workspace with encrypted Vault credentials and optionally start Socket Mode"
}

const ROUTE_CONTROL_TEAM_SLACK_SOCKET: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/teams/:id/slack/socket",
  authScope: "team_member",
  summary: "Start, stop, or reconnect outbound Slack Socket Mode for a Team"
}

const ROUTE_DISCONNECT_TEAM_SLACK: DeclaredRouteSpec = {
  method: "DELETE",
  path: "/api/teams/:id/slack",
  authScope: "team_member",
  summary: "Disconnect a Team Slack workspace and stop active Socket Mode sessions"
}

const ROUTE_SYNC_TEAM_SLACK_CHANNELS: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/teams/:id/slack/sync-channels",
  authScope: "team_member",
  summary: "Sync public and private Slack channels for pre-join and active channel configuration"
}

const ROUTE_UPSERT_TEAM_SLACK_CHANNEL: DeclaredRouteSpec = {
  method: "PUT",
  path: "/api/teams/:id/slack/channels/:channelId",
  authScope: "team_member",
  summary: "Create or update a Slack channel binding (Project, persona, Agent Q vs Cloud, ambient mode, taint & USD cap)"
}

const ROUTE_TEST_TEAM_SLACK_MESSAGE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/teams/:id/slack/test-message",
  authScope: "team_member",
  summary: "Send a live verification message to a Slack channel using the Team's paired bot identity"
}

const ROUTE_EXPORT_TEAM_SLACK_COMPLIANCE: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/teams/:id/slack/compliance/export",
  authScope: "team_member",
  summary: "Export Team Slack Agent session and turn activity records as JSONL for compliance"
}

const ROUTE_SLACK_OAUTH_INSTALL: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/oauth/slack/install",
  authScope: "authenticated",
  summary: "Start Slack OAuth v2 workspace installation for a Team"
}

const ROUTE_SLACK_OAUTH_CALLBACK: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/oauth/slack/callback",
  authScope: "public",
  summary: "Handle Slack OAuth v2 callback with HMAC-verified state and bind workspace to Team"
}

const ROUTE_WEBHOOK_SLACK_EVENTS: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/webhooks/slack/events",
  authScope: "public",
  summary: "Ingest Slack Events API callbacks and url_verification challenges verified with v0 HMAC-SHA256"
}

const ROUTE_WEBHOOK_SLACK_INTERACTIONS: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/webhooks/slack/interactions",
  authScope: "public",
  summary: "Ingest Slack Block Kit interactive actions (Stop, Reset, Cap Request, [ASK] choices) verified with v0 HMAC-SHA256"
}

const ROUTE_WEBHOOK_SLACK_COMMANDS: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/webhooks/slack/commands",
  authScope: "public",
  summary: "Handle /openagents Slack slash commands verified with v0 HMAC-SHA256"
}

export const SLACK_AGENT_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_GET_TEAM_SLACK,
  ROUTE_GET_TEAM_SLACK_MANIFEST,
  ROUTE_CONNECT_TEAM_SLACK,
  ROUTE_CONTROL_TEAM_SLACK_SOCKET,
  ROUTE_DISCONNECT_TEAM_SLACK,
  ROUTE_SYNC_TEAM_SLACK_CHANNELS,
  ROUTE_UPSERT_TEAM_SLACK_CHANNEL,
  ROUTE_TEST_TEAM_SLACK_MESSAGE,
  ROUTE_EXPORT_TEAM_SLACK_COMPLIANCE,
  ROUTE_SLACK_OAUTH_INSTALL,
  ROUTE_SLACK_OAUTH_CALLBACK,
  ROUTE_WEBHOOK_SLACK_EVENTS,
  ROUTE_WEBHOOK_SLACK_INTERACTIONS,
  ROUTE_WEBHOOK_SLACK_COMMANDS
]

const mapSlackError = (err: unknown) => {
  if (err instanceof SlackAgentServiceError) {
    return jsonError(err.status, err.message)
  }
  return mapAnyError(err)
}

const readPathParam = (name: string) =>
  Effect.gen(function*() {
    const params = yield* HttpRouter.params
    const val = params[name]
    if (!val || val.trim().length === 0) {
      return yield* Effect.fail(new SlackAgentServiceError(`Missing path parameter :${name}`, 400))
    }
    return decodeURIComponent(val.trim())
  })

const readSlackSignatureHeaders = (req: HttpServerRequest.HttpServerRequest) => ({
  timestampHeader: req.headers["x-slack-request-timestamp"],
  signatureHeader: req.headers["x-slack-signature"]
})

export const SlackAgentRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const auth = yield* Auth
    const slackService = yield* SlackAgentService
    const authenticate = (req: HttpServerRequest.HttpServerRequest) =>
      auth.resolveHeaders(req.headers, req.method)

    return [
      declareRoute(
        ROUTE_GET_TEAM_SLACK,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const teamId = yield* readSessionId
            const origin = resolveRequestOrigin(req)
            const res = yield* slackService.getTeamOverview(principal.accountId, teamId, origin)
            return yield* jsonResponse(res, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapSlackError))
      ),

      declareRoute(
        ROUTE_GET_TEAM_SLACK_MANIFEST,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const teamId = yield* readSessionId
            const origin = resolveRequestOrigin(req)
            const res = yield* slackService.getAppManifest(principal.accountId, teamId, origin)
            return yield* jsonResponse(res, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapSlackError))
      ),

      declareRoute(
        ROUTE_CONNECT_TEAM_SLACK,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const teamId = yield* readSessionId
            const payload = yield* decodeJsonBody(ConnectSlackWorkspaceRequest, req)
            const origin = resolveRequestOrigin(req)
            const res = yield* slackService.connectWorkspace(
              principal.accountId,
              teamId,
              payload,
              origin
            )
            return yield* jsonResponse(res, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapSlackError))
      ),

      declareRoute(
        ROUTE_CONTROL_TEAM_SLACK_SOCKET,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const teamId = yield* readSessionId
            const payload = yield* decodeJsonBody(SlackSocketControlRequest, req)
            const origin = resolveRequestOrigin(req)
            const res = yield* slackService.controlSocketMode(
              principal.accountId,
              teamId,
              payload,
              origin
            )
            return yield* jsonResponse(res, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapSlackError))
      ),

      declareRoute(
        ROUTE_DISCONNECT_TEAM_SLACK,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const teamId = yield* readSessionId
            const res = yield* slackService.disconnectWorkspace(principal.accountId, teamId)
            return yield* jsonResponse(res, 200)
          }).pipe(Effect.catch(mapSlackError))
      ),

      declareRoute(
        ROUTE_SYNC_TEAM_SLACK_CHANNELS,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const teamId = yield* readSessionId
            const origin = resolveRequestOrigin(req)
            const res = yield* slackService.syncChannels(principal.accountId, teamId, origin)
            return yield* jsonResponse(res, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapSlackError))
      ),

      declareRoute(
        ROUTE_UPSERT_TEAM_SLACK_CHANNEL,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const teamId = yield* readPathParam("id")
            const channelId = yield* readPathParam("channelId")
            const payload = yield* decodeJsonBody(UpsertSlackChannelBindingRequest, req)
            const binding = yield* slackService.upsertChannelBinding(
              principal.accountId,
              teamId,
              channelId,
              payload
            )
            return yield* jsonResponse({ binding }, 200)
          }).pipe(Effect.catch(mapSlackError))
      ),

      declareRoute(
        ROUTE_TEST_TEAM_SLACK_MESSAGE,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const teamId = yield* readSessionId
            const payload = yield* decodeJsonBody(SendSlackTestMessageRequest, req)
            const res = yield* slackService.sendTestMessage(principal.accountId, teamId, payload)
            return yield* jsonResponse(res, 200)
          }).pipe(Effect.catch(mapSlackError))
      ),

      declareRoute(
        ROUTE_EXPORT_TEAM_SLACK_COMPLIANCE,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const teamId = yield* readSessionId
            const jsonl = yield* slackService.exportComplianceJsonl(principal.accountId, teamId)
            return HttpServerResponse.text(jsonl, {
              status: 200,
              headers: {
                "content-type": "application/x-ndjson; charset=utf-8",
                "content-disposition": `attachment; filename="slack-compliance-${teamId}.jsonl"`,
                "cache-control": "no-store"
              }
            })
          }).pipe(Effect.catch(mapSlackError))
      ),

      declareRoute(
        ROUTE_SLACK_OAUTH_INSTALL,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const url = new URL(req.url, "http://localhost")
            const teamId = (url.searchParams.get("teamId") ?? "").trim()
            if (!teamId) {
              return yield* jsonError(400, "Missing teamId query parameter")
            }
            const authorizeUrl = yield* slackService.buildOAuthInstallUrl(
              principal.accountId,
              teamId,
              resolveRequestOrigin(req)
            )
            return HttpServerResponse.redirect(authorizeUrl, { status: 302 })
          }).pipe(Effect.catch(mapSlackError))
      ),

      declareRoute(
        ROUTE_SLACK_OAUTH_CALLBACK,
        (req) =>
          Effect.gen(function*() {
            const url = new URL(req.url, "http://localhost")
            const code = (url.searchParams.get("code") ?? "").trim()
            const state = (url.searchParams.get("state") ?? "").trim()
            if (!code || !state) {
              return yield* jsonError(400, "Missing Slack OAuth code or state")
            }
            const res = yield* slackService.handleOAuthCallback(
              code,
              state,
              resolveRequestOrigin(req)
            )
            return HttpServerResponse.redirect(
              `/teams?tab=slack&team=${encodeURIComponent(res.teamId)}`,
              { status: 302 }
            )
          }).pipe(Effect.catch(mapSlackError))
      ),

      declareRoute(
        ROUTE_WEBHOOK_SLACK_EVENTS,
        (req) =>
          Effect.gen(function*() {
            const rawBody = yield* req.text
            const sig = readSlackSignatureHeaders(req)
            const res = yield* slackService.handleSignedEventsWebhook({
              rawBody,
              ...sig
            })
            return yield* jsonResponse(res, 200)
          }).pipe(Effect.catch(mapSlackError))
      ),

      declareRoute(
        ROUTE_WEBHOOK_SLACK_INTERACTIONS,
        (req) =>
          Effect.gen(function*() {
            const rawBody = yield* req.text
            const payload = parseSlackInteractivePayload(rawBody)
            if (!payload) {
              return yield* jsonError(400, "Invalid Slack interactive payload")
            }
            const sig = readSlackSignatureHeaders(req)
            const res = yield* slackService.handleSignedInteractiveWebhook({
              rawBody,
              payload,
              ...sig
            })
            return yield* jsonResponse(res, 200)
          }).pipe(Effect.catch(mapSlackError))
      ),

      declareRoute(
        ROUTE_WEBHOOK_SLACK_COMMANDS,
        (req) =>
          Effect.gen(function*() {
            const rawBody = yield* req.text
            const params = parseSlackFormParams(rawBody)
            const sig = readSlackSignatureHeaders(req)
            const res = yield* slackService.handleSignedSlashCommandWebhook({
              rawBody,
              params,
              ...sig
            })
            return yield* jsonResponse(res, 200)
          }).pipe(Effect.catch(mapSlackError))
      )
    ]
  })
)
