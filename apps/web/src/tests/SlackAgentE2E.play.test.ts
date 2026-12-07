// Firm reason: 1 (End-to-end integration, Socket Mode WebSocket, signed v0 HMAC-SHA256 webhook, and @effect/ui HtmlPlay test suite for OpenAgents Pro Slack Agent).
// @vitest-environment happy-dom
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { Context, Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { signSlackRequestBody } from "@openagentsinc/shared/node/slack-signature.ts"
import type {
  SlackManifestResponse,
  TeamSlackOverviewResponse
} from "@openagentsinc/shared/slack-agent.ts"
import { TeamSlackAgentPanel } from "@openagentsinc/ui/workbench"
import { Auth } from "../server/Auth.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { EnvironmentStore } from "../server/EnvironmentStore.ts"
import { GitHubConnectionStore } from "../server/GitHubConnectionStore.ts"
import { GitHubPrService } from "../server/GitHubPrService.ts"
import { GoalVerifier } from "../server/GoalVerifier.ts"
import { InteractionService } from "../server/InteractionService.ts"
import { MemoryLedgerStore } from "../server/MemoryLedgerStore.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { ApiRoutes } from "../server/apiRoutes.ts"
import { InteractionsRoutes } from "../server/routes/interactionsRoutes.ts"
import { ProjectsRoutes } from "../server/routes/projectsRoutes.ts"
import { SlackAgentRoutes } from "../server/routes/slackAgentRoutes.ts"
import { TeamsRoutes } from "../server/routes/teamsRoutes.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { SlackAgentService } from "../server/slack/SlackAgentService.ts"
import type { MinimalWebSocket } from "../server/slack/SlackSocketModeManager.ts"
import type { SlackWebApiClient } from "../server/slack/SlackWebApiClient.ts"
import { SyncTokenService } from "../server/SyncTokenService.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { WorkOSService } from "../server/WorkOSContract.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"

const TEST_SIGNING_SECRET = "8f742231b10e8888abcd99yyyzzz85a5"
const TEST_BOT_TOKEN = "xoxb-test-openagents-bot-token"
const TEST_APP_TOKEN = "xapp-1-A0123456789-999999-testapptoken"

class FakeSocket implements MinimalWebSocket {
  onopen: ((ev: unknown) => void) | null = null
  onmessage: ((ev: { readonly data: unknown }) => void) | null = null
  onerror: ((ev: unknown) => void) | null = null
  onclose: ((ev: { readonly code?: number; readonly reason?: string }) => void) | null = null
  readyState = 1
  readonly sentFrames: Array<Record<string, unknown>> = []

  send(data: string) {
    this.sentFrames.push(JSON.parse(data) as Record<string, unknown>)
  }

  close() {
    this.readyState = 3
    this.onclose?.({ code: 1000 })
  }

  pushServerFrame(frame: Record<string, unknown>) {
    this.onmessage?.({ data: JSON.stringify(frame) })
  }
}

const flushMicrotasks = async () => {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve()
  }
}

const makeSlackTestHarness = (defaultAccountId = "acct_owner") => {
  const postedMessages: Array<{
    readonly channel: string
    readonly text: string
    readonly threadTs?: string | undefined
    readonly blocks?: ReadonlyArray<Record<string, unknown>> | undefined
    readonly ts: string
  }> = []
  const updatedMessages: Array<{
    readonly channel: string
    readonly ts: string
    readonly text: string
    readonly blocks?: ReadonlyArray<Record<string, unknown>> | undefined
  }> = []
  const sockets: Array<FakeSocket> = []
  const executedPrompts: Array<{ readonly sessionId: string; readonly prompt: string }> = []
  let nextTsCounter = 100

  const fakeSlackApi: SlackWebApiClient = {
    authTest: async (token) => {
      if (token !== TEST_BOT_TOKEN) {
        throw new Error("invalid_auth")
      }
      return {
        slackTeamId: "T_OPENAGENTS",
        slackTeamName: "OpenAgents HQ",
        botUserId: "U_OA_BOT",
        botUserName: "OpenAgents",
        botAppId: "A_OA_APP"
      }
    },
    openSocketConnection: async () => "wss://wss-primary.slack.test/link",
    exchangeOAuthV2Code: async () => ({
      botToken: TEST_BOT_TOKEN,
      slackTeamId: "T_OPENAGENTS",
      slackTeamName: "OpenAgents HQ",
      botUserId: "U_OA_BOT",
      appId: "A_OA_APP"
    }),
    listConversations: async () => [
      { channelId: "C_ENG", name: "eng-bugs", visibility: "public", isMember: true },
      { channelId: "G_SEC", name: "sec-private", visibility: "private", isMember: false }
    ],
    getConversationInfo: async (_tok, channelId) => ({
      channelId,
      name: channelId === "C_ENG" ? "eng-bugs" : "general",
      visibility: channelId.startsWith("G") ? "private" : "public",
      isMember: true
    }),
    getUserInfo: async (_tok, userId) => ({
      userId,
      displayName: userId === "U_CHRIS" ? "chris" : "alice",
      email: userId === "U_CHRIS" ? "chris@openagents.com" : "alice@openagents.com",
      isGuest: userId === "U_GUEST",
      isBot: false
    }),
    postMessage: async (_tok, payload) => {
      const ts = `1796574000.${String(nextTsCounter++).padStart(6, "0")}`
      postedMessages.push({ ...payload, ts })
      return { channel: payload.channel, ts }
    },
    updateMessage: async (_tok, payload) => {
      updatedMessages.push(payload)
      return { channel: payload.channel, ts: payload.ts }
    },
    postEphemeral: async () => undefined,
    setAssistantThreadStatus: async () => undefined,
    setAssistantSuggestedPrompts: async () => undefined,
    publishAppHomeView: async () => undefined,
    unfurlSharedLinks: async () => undefined,
    joinPublicChannel: async () => true,
    getUserDndInfo: async () => ({ snoozeEnabled: false, dndEnabled: false })
  }

  const syncLayer = Layer.sync(SyncTokenService, () => SyncTokenService.makeEphemeral())
  const baseStores = Layer.mergeAll(
    Auth.layerDev(defaultAccountId),
    GoalVerifier.layerFromEnv,
    SessionEventStore.layerMemory,
    EnvironmentStore.layerMemory,
    GitHubConnectionStore.layerMemory,
    CreditLedgerService.layerFromEnv,
    MemoryLedgerStore.layerMemory,
    WorkOSService.layerDisabled,
    WorkerBackend.layerUnattached(),
    ProjectWorkspaceStore.layerMemory.pipe(Layer.provideMerge(TeamProjectStore.layerMemory))
  )
  const withGitHub = GitHubPrService.layer.pipe(Layer.provideMerge(baseStores))
  const coreHub = SessionHub.layer.pipe(Layer.provideMerge(withGitHub))
  const interactionLayer = InteractionService.layerMemory({
    publicOrigin: "http://localhost"
  }).pipe(Layer.provideMerge(coreHub))

  let slackServiceInstance: SlackAgentService["Service"] | null = null

  const slackLayer = Layer.tap(
    SlackAgentService.layerMemory({
      publicOrigin: "https://openagents.com",
      slackApi: fakeSlackApi,
      autoReconnectSocket: false,
      webSocketFactory: () => {
        const ws = new FakeSocket()
        sockets.push(ws)
        queueMicrotask(() => ws.onopen?.({}))
        return ws
      },
      customTurnRunner: async (input) => {
        executedPrompts.push({ sessionId: input.sessionId, prompt: input.prompt })
        return {
          status: "completed",
          replyText: `Fixed and verified: ${input.prompt}`,
          costUsdMicros: input.executionTarget === "self_hosted_agent_q" ? 0 : 25_000,
          effectiveTarget: input.executionTarget
        }
      }
    }),
    (ctx) =>
      Effect.sync(() => {
        slackServiceInstance = Context.get(ctx, SlackAgentService)
      })
  ).pipe(Layer.provideMerge(interactionLayer))

  const serverLayer = Layer.mergeAll(
    slackLayer,
    DesktopHostHub.layerMemory.pipe(Layer.provideMerge(syncLayer)),
    WorkspaceService.layerFromEnv,
    HttpServer.layerServices
  )

  const routes = Layer.mergeAll(
    ApiRoutes,
    TeamsRoutes,
    ProjectsRoutes,
    InteractionsRoutes,
    SlackAgentRoutes
  )

  const webApp = HttpRouter.toWebHandler(routes.pipe(Layer.provide(serverLayer)))
  const waitIdle = async () => {
    await flushMicrotasks()
    if (slackServiceInstance) {
      await slackServiceInstance.flushPendingEvents()
    }
    await flushMicrotasks()
  }

  return {
    fetchReq: (req: Request) => webApp.handler(req),
    waitIdle,
    postedMessages,
    updatedMessages,
    sockets,
    executedPrompts
  }
}

describe("OpenAgents Pro Slack Agent — End-to-End Socket Mode, Signed Webhooks & UI", () => {
  it("pairs a Slack workspace, opens Socket Mode, runs multiplayer zero-mention thread replies, and keeps secrets write-only", async () => {
    const h = makeSlackTestHarness()

    // 1. Create Team + Project
    const teamRes = await h.fetchReq(
      new Request("http://localhost/api/teams", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "OpenAgents Core", plan: "pro" })
      })
    )
    expect(teamRes.status).toBe(201)
    const { team } = (await teamRes.json()) as { team: { id: string } }

    const prjRes = await h.fetchReq(
      new Request("http://localhost/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "openagents-monorepo",
          teamId: team.id,
          githubRepo: "OpenAgentsInc/openagents"
        })
      })
    )
    expect(prjRes.status).toBe(200)

    // 2. Pair Slack workspace with Bot Token + App Token + Signing Secret
    const connectRes = await h.fetchReq(
      new Request(`http://localhost/api/teams/${team.id}/slack/connect`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          botToken: TEST_BOT_TOKEN,
          appToken: TEST_APP_TOKEN,
          signingSecret: TEST_SIGNING_SECRET,
          transportMode: "socket_and_http",
          defaultExecutionTarget: "self_hosted_agent_q",
          defaultModel: "agent-q/agent-q"
        })
      })
    )
    expect(connectRes.status).toBe(200)
    const overview = (await connectRes.json()) as TeamSlackOverviewResponse
    const rawOverviewStr = JSON.stringify(overview)
    expect(rawOverviewStr).not.toContain(TEST_BOT_TOKEN)
    expect(rawOverviewStr).not.toContain(TEST_APP_TOKEN)
    expect(rawOverviewStr).not.toContain(TEST_SIGNING_SECRET)
    expect(overview.connection?.slackTeamName).toBe("OpenAgents HQ")
    expect(overview.connection?.socketConnected).toBe(true)
    expect(h.sockets.length).toBe(1)

    // 3. Sync channels (pre-join configuration)
    const syncRes = await h.fetchReq(
      new Request(`http://localhost/api/teams/${team.id}/slack/sync-channels`, {
        method: "POST"
      })
    )
    expect(syncRes.status).toBe(200)
    const synced = (await syncRes.json()) as TeamSlackOverviewResponse
    expect(synced.channels.map((c) => c.slackChannelName)).toContain("eng-bugs")

    // 4. Deliver `@OpenAgents` mention over live Socket Mode WebSocket
    const ws = h.sockets[0]!
    ws.pushServerFrame({
      envelope_id: "env_001",
      type: "events_api",
      payload: {
        team_id: "T_OPENAGENTS",
        event_id: "Ev_001",
        event: {
          type: "app_mention",
          user: "U_CHRIS",
          channel: "C_ENG",
          ts: "1796574010.000001",
          text: "<@U_OA_BOT> Fix checkout retry race"
        }
      }
    })
    await h.waitIdle()

    expect(ws.sentFrames).toContainEqual({ envelope_id: "env_001" })
    expect(h.executedPrompts.length).toBe(1)
    expect(h.executedPrompts[0]?.prompt).toBe("Fix checkout retry race")
    expect(h.updatedMessages.length).toBeGreaterThanOrEqual(1)
    expect(h.updatedMessages[h.updatedMessages.length - 1]?.text).toContain(
      "Fixed and verified: Fix checkout retry race"
    )

    // 5. Second teammate replies in the SAME thread WITHOUT mentioning @OpenAgents -> multiplayer continuation!
    const firstSessionId = h.executedPrompts[0]!.sessionId
    ws.pushServerFrame({
      envelope_id: "env_002",
      type: "events_api",
      payload: {
        team_id: "T_OPENAGENTS",
        event_id: "Ev_002",
        event: {
          type: "message",
          user: "U_ALICE",
          channel: "C_ENG",
          ts: "1796574020.000002",
          thread_ts: "1796574010.000001",
          text: "Also add an idempotency key test"
        }
      }
    })
    await h.waitIdle()

    expect(h.executedPrompts.length).toBe(2)
    expect(h.executedPrompts[1]?.sessionId).toBe(firstSessionId)
    expect(h.executedPrompts[1]?.prompt).toBe("Also add an idempotency key test")

    // 6. Slash command over Socket Mode (`/openagents access`)
    ws.pushServerFrame({
      envelope_id: "env_003",
      type: "slash_commands",
      payload: {
        team_id: "T_OPENAGENTS",
        channel_id: "C_ENG",
        user_id: "U_CHRIS",
        command: "/openagents",
        text: "access"
      }
    })
    await h.waitIdle()

    const slashAck = ws.sentFrames.find((f) => f["envelope_id"] === "env_003")
    expect(JSON.stringify(slashAck)).toContain("Access in #eng-bugs")
    // Slack replies carry no record IDs, model names or engine names.
    expect(JSON.stringify(slashAck)).not.toMatch(/prj_|agent-q|world\./)
  })

  it("verifies v0 HMAC-SHA256 HTTPS webhooks, blocks tampering, and routes Cap-Increase requests into Attention Inbox", async () => {
    const h = makeSlackTestHarness()

    const teamRes = await h.fetchReq(
      new Request("http://localhost/api/teams", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Cloud Team", plan: "pro" })
      })
    )
    const { team } = (await teamRes.json()) as { team: { id: string } }

    const prjRes = await h.fetchReq(
      new Request("http://localhost/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "web-api", teamId: team.id })
      })
    )
    const { project } = (await prjRes.json()) as { project: { id: string } }

    await h.fetchReq(
      new Request(`http://localhost/api/teams/${team.id}/slack/connect`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          botToken: TEST_BOT_TOKEN,
          signingSecret: TEST_SIGNING_SECRET,
          transportMode: "http_only",
          defaultExecutionTarget: "cloud",
          defaultModel: "google/gemini-4-neon",
          defaultChannelBudgetUsdMicros: 10_000 // $0.01 cap to test cap-reached flow
        })
      })
    )

    // Bind C_ENG to project
    await h.fetchReq(
      new Request(`http://localhost/api/teams/${team.id}/slack/channels/C_ENG`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          slackChannelName: "eng-bugs",
          projectId: project.id,
          executionTarget: "cloud",
          monthlyBudgetUsdMicros: 10_000
        })
      })
    )

    // Reject forged webhook signature
    const badRes = await h.fetchReq(
      new Request("http://localhost/api/webhooks/slack/events", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-slack-request-timestamp": String(Math.floor(Date.now() / 1000)),
          "x-slack-signature": "v0=0000000000000000000000000000000000000000000000000000000000000000"
        },
        body: JSON.stringify({ type: "event_callback", team_id: "T_OPENAGENTS", event: {} })
      })
    )
    expect(badRes.status).toBe(401)

    // Valid signed turn 1 (consumes 25,000 micros > 10,000 cap, finishes cleanly!)
    const nowSec = String(Math.floor(Date.now() / 1000))
    const evBody1 = JSON.stringify({
      type: "event_callback",
      team_id: "T_OPENAGENTS",
      event_id: "Ev_http_1",
      event: {
        type: "app_mention",
        user: "U_CHRIS",
        channel: "C_ENG",
        ts: "1796575000.000100",
        text: "<@U_OA_BOT> Summarize latest deploy"
      }
    })
    const okRes1 = await h.fetchReq(
      new Request("http://localhost/api/webhooks/slack/events", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-slack-request-timestamp": nowSec,
          "x-slack-signature": signSlackRequestBody(TEST_SIGNING_SECRET, nowSec, evBody1)
        },
        body: evBody1
      })
    )
    expect(okRes1.status).toBe(200)
    await h.waitIdle()

    // Turn 2 hits channel cap -> posts Request Cap Increase Block Kit card
    const evBody2 = JSON.stringify({
      type: "event_callback",
      team_id: "T_OPENAGENTS",
      event_id: "Ev_http_2",
      event: {
        type: "app_mention",
        user: "U_CHRIS",
        channel: "C_ENG",
        ts: "1796575010.000200",
        text: "<@U_OA_BOT> Run second cloud job"
      }
    })
    await h.fetchReq(
      new Request("http://localhost/api/webhooks/slack/events", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-slack-request-timestamp": nowSec,
          "x-slack-signature": signSlackRequestBody(TEST_SIGNING_SECRET, nowSec, evBody2)
        },
        body: evBody2
      })
    )
    await h.waitIdle()

    const capCard = h.postedMessages.find((m) =>
      JSON.stringify(m.blocks ?? []).includes("oa_slack_request_cap_increase")
    )
    expect(capCard).toBeDefined()

    // Click `[Request Cap Increase]` interactive button -> creates Project Interaction (`ixn_`)
    const interactiveRaw = `payload=${encodeURIComponent(
      JSON.stringify({
        type: "block_actions",
        team: { id: "T_OPENAGENTS" },
        user: { username: "chris" },
        actions: [
          {
            action_id: "oa_slack_request_cap_increase",
            value: JSON.stringify({
              teamId: team.id,
              channelId: "C_ENG",
              channelName: "eng-bugs",
              scope: "channel",
              capMicros: 10_000
            })
          }
        ]
      })
    )}`
    const intRes = await h.fetchReq(
      new Request("http://localhost/api/webhooks/slack/interactions", {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "x-slack-request-timestamp": nowSec,
          "x-slack-signature": signSlackRequestBody(TEST_SIGNING_SECRET, nowSec, interactiveRaw)
        },
        body: interactiveRaw
      })
    )
    expect(intRes.status).toBe(200)
    await h.waitIdle()

    const inboxRes = await h.fetchReq(new Request("http://localhost/api/projections/attention"))
    const inbox = (await inboxRes.json()) as { interactions: Array<{ title: string }> }
    expect(inbox.interactions.some((i) => i.title.includes("spend limit"))).toBe(true)
  })

  it.effect(
    "renders TeamSlackAgentPanel via @effect/ui HtmlPlay and emits pairing + manifest actions",
    () =>
      Effect.gen(function*() {
        const manifest: SlackManifestResponse = {
          socketModeYaml:
            "display_information:\n  name: OpenAgents\nsettings:\n  socket_mode_enabled: true\n",
          socketModeJson: "{}",
          httpWebhookYaml: "display_information:\n  name: OpenAgents\n",
          httpWebhookJson: "{}",
          createAppUrl: "https://api.slack.com/apps?new_app=1"
        }
        const play = yield* HtmlPlay.make(TeamSlackAgentPanel, {
          teamId: "team_1",
          teamName: "OpenAgents",
          canManage: true,
          overview: {
            teamId: "team_1",
            publicOrigin: "https://openagents.com",
            eventsWebhookUrl: "https://openagents.com/api/webhooks/slack/events",
            interactionsWebhookUrl: "https://openagents.com/api/webhooks/slack/interactions",
            commandsWebhookUrl: "https://openagents.com/api/webhooks/slack/commands",
            oauthInstallUrl: "https://openagents.com/api/oauth/slack/install?teamId=team_1",
            oauthCallbackUrl: "https://openagents.com/api/oauth/slack/callback",
            connection: null,
            channels: [],
            recentActivity: [],
            agentQSidecar: {
              available: true,
              baseUrl: "http://127.0.0.1:54192",
              selectedModel: "agent-q/agent-q",
              activeCwd: "/work/openagents"
            }
          },
          manifest,
          projects: [{ id: "prj_1", name: "openagents" }],
          loading: false,
          busy: false,
          error: null,
          notice: null
        })

        yield* play.expect(Locator.testId("team-slack-agent-panel")).toExist()
        // At rest: one ring and one word, a two-step rail, and the footer values.
        yield* play.expect(Locator.testId("slack-agent-state")).toHaveText("Offline")
        yield* play
          .expect(Locator.testId("slack-setup-step-create"))
          .toHaveAttribute("data-state", "current")
        yield* play.expect(Locator.testId("slack-setup-step-pair")).toHaveAttribute("data-state", "pending")
        yield* play.expect(Locator.testId("slack-cap-chip")).toHaveText(/Cap \$500\/mo/)
        // The sidecar and every technical field sit in the closed Advanced fold.
        yield* play.expect(Locator.testId("slack-sidecar-online-badge")).toBeAbsent()
        yield* play.expect(Locator.testId("slack-manifest-codeblock")).toBeAbsent()

        // Typing a token finishes step 1 and makes pairing the current step.
        yield* play.type(Locator.testId("slack-bot-token-input"), "xoxb-test")
        yield* play.expect(Locator.testId("slack-setup-step-create")).toHaveAttribute("data-state", "done")
        yield* play.expect(Locator.testId("slack-setup-step-pair")).toHaveAttribute("data-state", "current")

        // The footer Manifest link opens the fold with the YAML in it.
        yield* play.click(Locator.testId("slack-toggle-manifest-btn"))
        yield* play.expect(Locator.testId("slack-manifest-codeblock")).toExist()
        yield* play.expect(Locator.testId("slack-sidecar-online-badge")).toHaveText(/Agent Q\s*Online/)
        yield* play.expect(Locator.testId("slack-team-cap-input")).toExist()
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  )
})
