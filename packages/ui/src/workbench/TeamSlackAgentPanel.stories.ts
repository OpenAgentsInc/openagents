import type {
  SlackManifestResponse,
  SlackWorkspaceConnection,
  TeamSlackOverviewResponse
} from "@openagentsinc/shared/slack-agent.ts"
import { Effect } from "effect"
import { control, defineStories } from "../library/story.ts"
import { TeamSlackAgentPanel } from "./TeamSlackAgentPanel.ts"

const manifest: SlackManifestResponse = {
  socketModeYaml: "display_information:\n  name: OpenAgents\nsettings:\n  socket_mode_enabled: true\n",
  socketModeJson: "{}",
  httpWebhookYaml: "display_information:\n  name: OpenAgents\n",
  httpWebhookJson: "{}",
  createAppUrl: "https://api.slack.com/apps?new_app=1"
}

const connection: SlackWorkspaceConnection = {
  connectionId: "conn_1",
  teamId: "team_1",
  slackTeamId: "T0001",
  slackTeamName: "Acme",
  botUserId: "U0001",
  botUserName: "OpenAgents",
  transportMode: "socket_and_http",
  socketConnected: true,
  socketLastError: null,
  hasBotToken: true,
  hasAppToken: true,
  hasSigningSecret: false,
  dmPolicy: "enabled",
  defaultExecutionTarget: "self_hosted_agent_q",
  defaultModel: "agent-q/agent-q",
  teamMonthlyBudgetUsdMicros: 500_000_000,
  teamSpentMonthUsdMicros: 12_400_000,
  defaultChannelBudgetUsdMicros: 100_000_000,
  createdMs: 1,
  updatedMs: 2
}

const overview = (
  conn: SlackWorkspaceConnection | null
): TeamSlackOverviewResponse => ({
  teamId: "team_1",
  publicOrigin: "https://openagents.com",
  eventsWebhookUrl: "https://openagents.com/api/webhooks/slack/events",
  interactionsWebhookUrl: "https://openagents.com/api/webhooks/slack/interactions",
  commandsWebhookUrl: "https://openagents.com/api/webhooks/slack/commands",
  oauthInstallUrl: "https://openagents.com/api/oauth/slack/install?teamId=team_1",
  oauthCallbackUrl: "https://openagents.com/api/oauth/slack/callback",
  connection: conn,
  channels: [],
  recentActivity: [],
  agentQSidecar: {
    available: false,
    baseUrl: null,
    selectedModel: null,
    activeCwd: null
  }
})

/**
 * The Slack agent: one ring for its state, a two-step rail to pair it, and the
 * user-set values in the footer. Everything technical sits in `Advanced`.
 */
export default defineStories({
  group: "Screens",
  title: "TeamSlackAgentPanel",
  spec: "COMPONENT-LIBRARY.md#422-executionrail",
  status: "stable",
  tokens: [
    "--oa-hairline",
    "--oa-hairline-subtle",
    "--oa-ink-primary",
    "--oa-ink-muted",
    "--oa-sem-ok",
    "--oa-sem-alert",
    "--oa-radius-card"
  ],
  args: {
    state: control.select(["offline", "connected", "failed"], "offline")
  },
  render: (h, args, ctx) =>
    h.div.style({ maxWidth: "680px" }).children(
      TeamSlackAgentPanel(h, {
        key: `${ctx.key}-${args.state}`,
        props: {
          teamId: "team_1",
          teamName: "Acme",
          canManage: true,
          overview: overview(args.state === "connected" ? connection : null),
          manifest,
          projects: [{ id: "prj_1", name: "openagents" }],
          loading: false,
          busy: false,
          error: args.state === "failed" ? "Slack rejected the bot token." : null,
          notice: null
        },
        onEmit: {
          RequestedOpenExternalUrl: () => ctx.action("Opened Slack"),
          RequestedConnectWorkspace: () => ctx.action("Connected"),
          RequestedSocketControl: () => ctx.action("Socket"),
          RequestedDisconnectWorkspace: () => ctx.action("Disconnected"),
          RequestedSendTestMessage: () => ctx.action("Sent test"),
          RequestedSyncChannels: () => ctx.action("Synced"),
          RequestedUpsertChannel: () => ctx.action("Saved channel"),
          RequestedRefresh: () => ctx.action("Refreshed"),
          RequestedExportCompliance: () => ctx.action("Exported")
        }
      })
    ),
  stories: {
    NotPaired: {
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("slack-agent-state")).toHaveText("Offline").pipe(
          Effect.andThen(play.expect(Locator.testId("slack-setup-step-create")).toHaveAttribute("data-state", "current")),
          Effect.andThen(play.expect(Locator.testId("slack-bot-token-input")).toExist())
        )
    },
    Pairing: {
      play: ({ play, Locator }) =>
        play.type(Locator.testId("slack-bot-token-input"), "xoxb-1").pipe(
          Effect.andThen(play.expect(Locator.testId("slack-setup-step-create")).toHaveAttribute("data-state", "done")),
          Effect.andThen(play.expect(Locator.testId("slack-setup-step-pair")).toHaveAttribute("data-state", "current")),
          Effect.andThen(play.type(Locator.testId("slack-app-token-input"), "xapp-1-1")),
          Effect.andThen(play.click(Locator.testId("slack-connect-submit-btn"))),
          Effect.andThen(
            play.expect(Locator.testId("library-story")).toHaveAttribute("data-last-action", "Connected")
          )
        )
    },
    Connected: {
      args: { state: "connected" },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("slack-agent-state")).toHaveText("Connected").pipe(
          Effect.andThen(play.expect(Locator.testId("slack-bot-token-input")).toBeAbsent()),
          Effect.andThen(play.click(Locator.testId("slack-agent-more"))),
          Effect.andThen(play.click(Locator.testId("slack-disconnect-btn"))),
          Effect.andThen(
            play.expect(Locator.testId("library-story")).toHaveAttribute("data-last-action", "Disconnected")
          ),
          Effect.andThen(play.click(Locator.testId("slack-agent-more"))),
          Effect.andThen(play.click(Locator.testId("slack-rotate-tokens-btn"))),
          Effect.andThen(play.expect(Locator.testId("slack-bot-token-input")).toExist())
        )
    },
    Failed: {
      args: { state: "failed" },
      budget: { words: 30 },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("slack-setup-step-pair")).toHaveAttribute("data-state", "failed")
    },
    Advanced: {
      play: ({ play, Locator }) =>
        play.click(
          Locator.inside(Locator.testId("advanced-slack-agent"), Locator.className("oa-advanced-trigger"))
        ).pipe(
          Effect.andThen(play.expect(Locator.testId("slack-team-cap-input")).toExist())
        )
    }
  },
  // Header, one line, two steps and their actions, and the footer values.
  budget: { words: 24 }
})
