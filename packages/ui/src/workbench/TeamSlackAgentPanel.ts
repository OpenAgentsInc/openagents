// Firm reason: 1 (Monochrome @effect/ui workbench panel for pairing, configuring, testing, and auditing the OpenAgents Pro Slack Agent).
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import {
  formatUsdFromMicros,
  parseUsdDollarsToMicros,
  SlackAmbientMode,
  SlackChannelBinding,
  SlackChannelVisibility,
  SlackDmPolicy,
  SlackExecutionTarget,
  SlackManifestResponse,
  SlackTransportMode,
  TeamSlackOverviewResponse
} from "@openagentsinc/shared/slack-agent.ts"
import { Icon } from "../icons/index.ts"
import {
  Alert,
  Badge,
  Button,
  CodeBlock,
  EmptyMessage,
  Input,
  LoadingIndicator,
  SegmentedControl,
  Select
} from "../primitives/index.ts"

export const SlackBindableProjectItem = Schema.Struct({
  id: Schema.String,
  name: Schema.String
})
export type SlackBindableProjectItem = typeof SlackBindableProjectItem.Type

export const TeamSlackAgentPanelProps = Schema.Struct({
  teamId: Schema.String,
  teamName: Schema.String,
  canManage: Schema.Boolean,
  overview: Schema.NullOr(TeamSlackOverviewResponse),
  manifest: Schema.NullOr(SlackManifestResponse),
  projects: Schema.Array(SlackBindableProjectItem),
  loading: Schema.Boolean,
  busy: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  notice: Schema.NullOr(Schema.String)
})
export type TeamSlackAgentPanelProps = typeof TeamSlackAgentPanelProps.Type

export const TeamSlackAgentPanelModel = Schema.Struct({
  manifestMode: Schema.Literals(["socket", "http"]),
  showManifestYaml: Schema.Boolean,
  botToken: Schema.String,
  appToken: Schema.String,
  signingSecret: Schema.String,
  transportMode: SlackTransportMode,
  defaultTarget: SlackExecutionTarget,
  defaultModel: Schema.String,
  dmPolicy: SlackDmPolicy,
  teamCapDollars: Schema.String,
  channelCapDollars: Schema.String,
  testChannel: Schema.String,
  testMessage: Schema.String,
  newChannelId: Schema.String,
  newChannelName: Schema.String,
  newChannelVisibility: SlackChannelVisibility,
  newChannelProjectId: Schema.String,
  newChannelPersona: Schema.String,
  newChannelTarget: SlackExecutionTarget,
  newChannelAmbient: SlackAmbientMode,
  newChannelCapDollars: Schema.String
})
export type TeamSlackAgentPanelModel = typeof TeamSlackAgentPanelModel.Type

export const TeamSlackAgentPanelMessage = UiSchema.TaggedEnum({
  PickedManifestMode: { mode: Schema.Literals(["socket", "http"]) },
  ToggledManifestYaml: {},
  ClickedOpenAppBuilder: {},
  UpdatedBotToken: { value: Schema.String },
  UpdatedAppToken: { value: Schema.String },
  UpdatedSigningSecret: { value: Schema.String },
  PickedTransportMode: { value: Schema.String },
  PickedDefaultTarget: { value: Schema.String },
  UpdatedDefaultModel: { value: Schema.String },
  PickedDmPolicy: { value: Schema.String },
  UpdatedTeamCapDollars: { value: Schema.String },
  UpdatedChannelCapDollars: { value: Schema.String },
  ClickedSaveWorkspace: {},
  ClickedSocketControl: { action: Schema.Literals(["start", "stop", "reconnect"]) },
  ClickedDisconnect: {},
  UpdatedTestChannel: { value: Schema.String },
  UpdatedTestMessage: { value: Schema.String },
  ClickedSendTest: {},
  ClickedSyncChannels: {},
  UpdatedNewChannelId: { value: Schema.String },
  UpdatedNewChannelName: { value: Schema.String },
  PickedNewChannelVisibility: { value: Schema.String },
  PickedNewChannelProject: { value: Schema.String },
  UpdatedNewChannelPersona: { value: Schema.String },
  PickedNewChannelTarget: { value: Schema.String },
  PickedNewChannelAmbient: { value: Schema.String },
  UpdatedNewChannelCapDollars: { value: Schema.String },
  ClickedSaveChannelBinding: {},
  ClickedQuickToggleChannelTarget: { channel: SlackChannelBinding },
  ClickedQuickToggleChannelAmbient: { channel: SlackChannelBinding },
  ClickedRefresh: {},
  ClickedExportCompliance: {}
})
export type TeamSlackAgentPanelMessage = typeof TeamSlackAgentPanelMessage.Type

export const TeamSlackAgentPanelEvents = UiSchema.TaggedEnum({
  RequestedOpenExternalUrl: { url: Schema.String },
  RequestedConnectWorkspace: {
    botToken: Schema.optional(Schema.String),
    appToken: Schema.optional(Schema.String),
    signingSecret: Schema.optional(Schema.String),
    transportMode: SlackTransportMode,
    dmPolicy: SlackDmPolicy,
    defaultExecutionTarget: SlackExecutionTarget,
    defaultModel: Schema.String,
    teamMonthlyBudgetUsdMicros: Schema.Number,
    defaultChannelBudgetUsdMicros: Schema.Number,
    startSocketMode: Schema.Boolean
  },
  RequestedSocketControl: { action: Schema.Literals(["start", "stop", "reconnect"]) },
  RequestedDisconnectWorkspace: {},
  RequestedSendTestMessage: { channel: Schema.String, message: Schema.optional(Schema.String) },
  RequestedSyncChannels: {},
  RequestedUpsertChannel: {
    slackChannelId: Schema.String,
    slackChannelName: Schema.String,
    channelVisibility: SlackChannelVisibility,
    projectId: Schema.String,
    agentPersonaName: Schema.String,
    executionTarget: SlackExecutionTarget,
    ambientMode: SlackAmbientMode,
    monthlyBudgetUsdMicros: Schema.Number
  },
  RequestedRefresh: {},
  RequestedExportCompliance: {}
})
export type TeamSlackAgentPanelEvents = typeof TeamSlackAgentPanelEvents.Type

const TRANSPORT_ITEMS = [
  { value: "socket_and_http", label: "Socket Mode + HTTPS Webhooks (Recommended)" },
  { value: "socket_only", label: "Socket Mode Only (Local / Behind Firewall)" },
  { value: "http_only", label: "HTTPS Webhooks Only (Cloud Production)" }
] as const

const TARGET_ITEMS = [
  { value: "self_hosted_agent_q", label: "Self-Hosted Agent Q ($0.00 local inference)" },
  { value: "cloud", label: "OpenAgents Cloud Sandbox" }
] as const

const DM_POLICY_ITEMS = [
  { value: "enabled", label: "Enabled for workspace members" },
  { value: "team_members_only", label: "Linked OpenAgents Team seats only" },
  { value: "disabled", label: "Disabled" }
] as const

const VISIBILITY_ITEMS = [
  { value: "public", label: "Public channel" },
  { value: "private", label: "Private channel" },
  { value: "slack_connect", label: "Slack Connect (external taint guard)" }
] as const

export const TeamSlackAgentPanel = Html.component({
  name: "TeamSlackAgentPanel",
  props: TeamSlackAgentPanelProps,
  model: TeamSlackAgentPanelModel,
  message: TeamSlackAgentPanelMessage,
  events: TeamSlackAgentPanelEvents
}).make({
  init: () => ({
    manifestMode: "socket" as const,
    showManifestYaml: false,
    botToken: "",
    appToken: "",
    signingSecret: "",
    transportMode: "socket_and_http" as const,
    defaultTarget: "self_hosted_agent_q" as const,
    defaultModel: "agent-q/agent-q",
    dmPolicy: "enabled" as const,
    teamCapDollars: "500.00",
    channelCapDollars: "100.00",
    testChannel: "#general",
    testMessage: "",
    newChannelId: "",
    newChannelName: "",
    newChannelVisibility: "public" as const,
    newChannelProjectId: "",
    newChannelPersona: "OpenAgents",
    newChannelTarget: "self_hosted_agent_q" as const,
    newChannelAmbient: "active" as const,
    newChannelCapDollars: "100.00"
  }),

  update: {
    PickedManifestMode: ($, { mode }) => $.evolve({ manifestMode: mode }),
    ToggledManifestYaml: ($) => $.evolve({ showManifestYaml: !$.model.showManifestYaml }),
    ClickedOpenAppBuilder: ($) =>
      $.emit(
        TeamSlackAgentPanelEvents.RequestedOpenExternalUrl({
          url: $.props.manifest?.createAppUrl ?? "https://api.slack.com/apps?new_app=1"
        })
      ),
    UpdatedBotToken: ($, { value }) => $.evolve({ botToken: value }),
    UpdatedAppToken: ($, { value }) => $.evolve({ appToken: value }),
    UpdatedSigningSecret: ($, { value }) => $.evolve({ signingSecret: value }),
    PickedTransportMode: ($, { value }) =>
      $.evolve({
        transportMode:
          value === "socket_only" || value === "http_only" ? value : "socket_and_http"
      }),
    PickedDefaultTarget: ($, { value }) => {
      const nextTarget: SlackExecutionTarget =
        value === "cloud" ? "cloud" : "self_hosted_agent_q"
      const nextModel =
        nextTarget === "self_hosted_agent_q"
          ? "agent-q/agent-q"
          : $.model.defaultModel === "agent-q/agent-q"
            ? "google/gemini-4-neon"
            : $.model.defaultModel
      return $.evolve({ defaultTarget: nextTarget, defaultModel: nextModel })
    },
    UpdatedDefaultModel: ($, { value }) => $.evolve({ defaultModel: value }),
    PickedDmPolicy: ($, { value }) =>
      $.evolve({
        dmPolicy: value === "team_members_only" || value === "disabled" ? value : "enabled"
      }),
    UpdatedTeamCapDollars: ($, { value }) => $.evolve({ teamCapDollars: value }),
    UpdatedChannelCapDollars: ($, { value }) => $.evolve({ channelCapDollars: value }),
    ClickedSaveWorkspace: ($) => {
      const bot = $.model.botToken.trim()
      const app = $.model.appToken.trim()
      const sig = $.model.signingSecret.trim()
      return $.evolve({ botToken: "", appToken: "", signingSecret: "" }).emit(
        TeamSlackAgentPanelEvents.RequestedConnectWorkspace({
          ...(bot ? { botToken: bot } : {}),
          ...(app ? { appToken: app } : {}),
          ...(sig ? { signingSecret: sig } : {}),
          transportMode: $.model.transportMode,
          dmPolicy: $.model.dmPolicy,
          defaultExecutionTarget: $.model.defaultTarget,
          defaultModel: $.model.defaultModel.trim() || "agent-q/agent-q",
          teamMonthlyBudgetUsdMicros: parseUsdDollarsToMicros($.model.teamCapDollars),
          defaultChannelBudgetUsdMicros: parseUsdDollarsToMicros($.model.channelCapDollars),
          startSocketMode: $.model.transportMode !== "http_only"
        })
      )
    },
    ClickedSocketControl: ($, { action }) =>
      $.emit(TeamSlackAgentPanelEvents.RequestedSocketControl({ action })),
    ClickedDisconnect: ($) =>
      $.emit(TeamSlackAgentPanelEvents.RequestedDisconnectWorkspace()),
    UpdatedTestChannel: ($, { value }) => $.evolve({ testChannel: value }),
    UpdatedTestMessage: ($, { value }) => $.evolve({ testMessage: value }),
    ClickedSendTest: ($) => {
      const channel = $.model.testChannel.trim()
      if (!channel) return $.model
      const message = $.model.testMessage.trim()
      return $.emit(
        TeamSlackAgentPanelEvents.RequestedSendTestMessage({
          channel,
          ...(message ? { message } : {})
        })
      )
    },
    ClickedSyncChannels: ($) =>
      $.emit(TeamSlackAgentPanelEvents.RequestedSyncChannels()),
    UpdatedNewChannelId: ($, { value }) => $.evolve({ newChannelId: value }),
    UpdatedNewChannelName: ($, { value }) => $.evolve({ newChannelName: value }),
    PickedNewChannelVisibility: ($, { value }) =>
      $.evolve({
        newChannelVisibility:
          value === "private" || value === "slack_connect" ? value : "public"
      }),
    PickedNewChannelProject: ($, { value }) =>
      $.evolve({ newChannelProjectId: value === "__none__" ? "" : value }),
    UpdatedNewChannelPersona: ($, { value }) => $.evolve({ newChannelPersona: value }),
    PickedNewChannelTarget: ($, { value }) =>
      $.evolve({
        newChannelTarget: value === "cloud" ? "cloud" : "self_hosted_agent_q"
      }),
    PickedNewChannelAmbient: ($, { value }) =>
      $.evolve({
        newChannelAmbient: value === "mentions_only" ? "mentions_only" : "active"
      }),
    UpdatedNewChannelCapDollars: ($, { value }) => $.evolve({ newChannelCapDollars: value }),
    ClickedSaveChannelBinding: ($) => {
      const cleanId =
        $.model.newChannelId.trim() || $.model.newChannelName.trim().replace(/^#/, "")
      if (!cleanId) return $.model
      const cleanName = $.model.newChannelName.trim().replace(/^#/, "") || cleanId
      return $.evolve({ newChannelId: "", newChannelName: "" }).emit(
        TeamSlackAgentPanelEvents.RequestedUpsertChannel({
          slackChannelId: cleanId,
          slackChannelName: cleanName,
          channelVisibility: $.model.newChannelVisibility,
          projectId: $.model.newChannelProjectId || ($.props.projects[0]?.id ?? ""),
          agentPersonaName: $.model.newChannelPersona.trim() || "OpenAgents",
          executionTarget: $.model.newChannelTarget,
          ambientMode: $.model.newChannelAmbient,
          monthlyBudgetUsdMicros: parseUsdDollarsToMicros($.model.newChannelCapDollars)
        })
      )
    },
    ClickedQuickToggleChannelTarget: ($, { channel }) => {
      const nextTarget: SlackExecutionTarget =
        channel.executionTarget === "self_hosted_agent_q" ? "cloud" : "self_hosted_agent_q"
      return $.emit(
        TeamSlackAgentPanelEvents.RequestedUpsertChannel({
          slackChannelId: channel.slackChannelId,
          slackChannelName: channel.slackChannelName,
          channelVisibility: channel.channelVisibility,
          projectId: channel.projectId,
          agentPersonaName: channel.agentPersonaName,
          executionTarget: nextTarget,
          ambientMode: channel.ambientMode,
          monthlyBudgetUsdMicros: channel.monthlyBudgetUsdMicros
        })
      )
    },
    ClickedQuickToggleChannelAmbient: ($, { channel }) => {
      const nextAmbient: SlackAmbientMode =
        channel.ambientMode === "active" ? "mentions_only" : "active"
      return $.emit(
        TeamSlackAgentPanelEvents.RequestedUpsertChannel({
          slackChannelId: channel.slackChannelId,
          slackChannelName: channel.slackChannelName,
          channelVisibility: channel.channelVisibility,
          projectId: channel.projectId,
          agentPersonaName: channel.agentPersonaName,
          executionTarget: channel.executionTarget,
          ambientMode: nextAmbient,
          monthlyBudgetUsdMicros: channel.monthlyBudgetUsdMicros
        })
      )
    },
    ClickedRefresh: ($) => $.emit(TeamSlackAgentPanelEvents.RequestedRefresh()),
    ClickedExportCompliance: ($) =>
      $.emit(TeamSlackAgentPanelEvents.RequestedExportCompliance())
  },

  view: (h, model) => {
    const props = h.props
    if (props.loading && !props.overview) {
      return h.div
        .class("flex items-center justify-center py-10")
        .children(LoadingIndicator(h, { size: 16, label: "Loading Slack Agent configuration" }))
    }

    const overview = props.overview
    const conn = overview?.connection ?? null
    const sidecar = overview?.agentQSidecar ?? null
    const manifestYaml =
      model.manifestMode === "socket"
        ? (props.manifest?.socketModeYaml ?? "")
        : (props.manifest?.httpWebhookYaml ?? "")

    const projectSelectItems = [
      { value: "__none__", label: "Unbound (workspace default)" },
      ...props.projects.map((p) => ({ value: p.id, label: p.name }))
    ]

    return h.div
      .attrs({ "data-testid": "team-slack-agent-panel" })
      .class("flex flex-col gap-5")
      .children(
        props.error
          ? Alert(h, { color: "danger", variant: "soft", description: props.error })
          : null,
        props.notice
          ? Alert(h, { color: "success", variant: "soft", description: props.notice })
          : null,

        // Header & Live Status Strip
        h.div
          .class(
            "flex flex-col gap-3 rounded-xl border border-subtle bg-surface-secondary p-4"
          )
          .children(
            h.div.class("flex flex-wrap items-center justify-between gap-2").children(
              h.div.class("flex flex-wrap items-center gap-2").children(
                Icon(h, { name: "bot", size: 16 }),
                h.span.class("text-sm font-semibold text-primary").children(
                  `OpenAgents in Slack (@${conn?.botUserName ?? "OpenAgents"})`
                ),
                conn
                  ? Badge(h, {
                      color: conn.socketConnected || conn.transportMode === "http_only" ? "success" : "warning",
                      variant: "soft",
                      size: "sm",
                      children: conn.socketConnected
                        ? `Live Socket (${conn.slackTeamName})`
                        : `Paired (${conn.slackTeamName})`
                    })
                  : Badge(h, {
                      color: "secondary",
                      variant: "soft",
                      size: "sm",
                      children: "Not Paired"
                    }),
                sidecar?.available
                  ? Badge(h, {
                      color: "info",
                      variant: "soft",
                      size: "sm",
                      attrs: { "data-testid": "slack-sidecar-online-badge" },
                      children: "Agent Q Sidecar Online ($0.00)"
                    })
                  : Badge(h, {
                      color: "secondary",
                      variant: "outline",
                      size: "sm",
                      children: "Agent Q Sidecar Offline (Cloud Fallback)"
                    })
              ),
              h.div.class("flex flex-wrap items-center gap-2").children(
                Button(h, {
                  color: "secondary",
                  variant: "outline",
                  size: "xs",
                  loading: props.busy,
                  attrs: { "data-testid": "slack-refresh-btn" },
                  onClick: TeamSlackAgentPanelMessage.ClickedRefresh(),
                  children: [Icon(h, { name: "refresh", size: 12 }), h.span("Refresh")]
                }),
                conn && props.canManage
                  ? Button(h, {
                      color: "secondary",
                      variant: "outline",
                      size: "xs",
                      attrs: { "data-testid": "slack-export-compliance-btn" },
                      onClick: TeamSlackAgentPanelMessage.ClickedExportCompliance(),
                      children: [
                        Icon(h, { name: "file-text", size: 12 }),
                        h.span("Compliance JSONL")
                      ]
                    })
                  : null
              )
            ),
            h.p.class("text-xs text-secondary").children(
              "Multiplayer team agent for Slack channels, threads, DMs, and Slack's split-view AI Assistant. Tag @OpenAgents to delegate coding, analytics, or ops work, or reply in any active thread without re-tagging to steer in < 5 ms."
            ),
            conn
              ? h.div.class("flex flex-wrap items-center gap-3 text-xs text-tertiary").children(
                  h.span(
                    `Team Monthly USD Spend: ${formatUsdFromMicros(conn.teamSpentMonthUsdMicros)} / ${formatUsdFromMicros(conn.teamMonthlyBudgetUsdMicros)}`
                  ),
                  h.span("·"),
                  h.span(
                    `Default Channel Cap: ${formatUsdFromMicros(conn.defaultChannelBudgetUsdMicros)}`
                  ),
                  h.span("·"),
                  h.span(
                    `Credentials: ${[
                      conn.hasBotToken ? "Bot Token" : null,
                      conn.hasAppToken ? "App Token" : null,
                      conn.hasSigningSecret ? "Signing Secret" : null
                    ]
                      .filter(Boolean)
                      .join(", ") || "None"}`
                  )
                )
              : null
          ),

        // Step 1: 1-Click Slack App Manifest
        h.div
          .class("flex flex-col gap-3 rounded-xl border border-subtle bg-surface-secondary p-4")
          .children(
            h.div.class("flex flex-wrap items-center justify-between gap-2").children(
              h.div.class("flex flex-col gap-0.5").children(
                h.span.class("text-xs font-semibold text-primary").children(
                  "Step 1 — Create Your Slack App from Manifest (60 Seconds)"
                ),
                h.span.class("text-xs text-tertiary").children(
                  "Socket Mode works immediately from localhost or OpenAgents Desktop with zero public URLs or tunnels."
                )
              ),
              SegmentedControl(h, {
                value: model.manifestMode,
                size: "sm",
                ariaLabel: "Slack manifest mode",
                options: [
                  { value: "socket", label: "Socket Mode (Instant)" },
                  { value: "http", label: "HTTPS Webhooks" }
                ],
                onChange: (raw) =>
                  TeamSlackAgentPanelMessage.PickedManifestMode({
                    mode: raw === "http" ? "http" : "socket"
                  })
              })
            ),
            h.div.class("flex flex-wrap items-center gap-2").children(
              Button(h, {
                color: "primary",
                variant: "solid",
                size: "xs",
                attrs: { "data-testid": "slack-open-builder-btn" },
                onClick: TeamSlackAgentPanelMessage.ClickedOpenAppBuilder(),
                children: [
                  Icon(h, { name: "external-link", size: 12 }),
                  h.span("1. Open Slack App Builder (From Manifest)")
                ]
              }),
              Button(h, {
                color: "secondary",
                variant: "outline",
                size: "xs",
                attrs: { "data-testid": "slack-toggle-manifest-btn" },
                onClick: TeamSlackAgentPanelMessage.ToggledManifestYaml(),
                children: model.showManifestYaml
                  ? "Hide Manifest YAML"
                  : "2. View & Copy Manifest YAML"
              })
            ),
            model.showManifestYaml && manifestYaml
              ? CodeBlock(h, {
                  code: manifestYaml,
                  language: "yaml",
                  keyPrefix: `slack-manifest-${model.manifestMode}`,
                  testId: "slack-manifest-codeblock"
                })
              : null
          ),

        // Step 2: Pair Workspace Credentials & Defaults
        props.canManage
          ? h.div
              .class(
                "flex flex-col gap-3 rounded-xl border border-subtle bg-surface-secondary p-4"
              )
              .children(
                h.span.class("text-xs font-semibold text-primary").children(
                  "Step 2 — Pair Workspace Tokens (AES-256-GCM Encrypted, Write-Only)"
                ),
                h.div.class("grid grid-cols-1 gap-3 sm:grid-cols-3").children(
                  h.div.class("flex flex-col gap-1").children(
                    h.span.class("text-xs text-secondary").children("Bot User OAuth Token"),
                    Input(h, {
                      type: "password",
                      value: model.botToken,
                      placeholder: conn?.hasBotToken
                        ? "Saved (enter new xoxb-... to rotate)"
                        : "xoxb-...",
                      size: "sm",
                      ariaLabel: "Slack Bot User OAuth Token",
                      testId: "slack-bot-token-input",
                      onInput: (value) => TeamSlackAgentPanelMessage.UpdatedBotToken({ value })
                    })
                  ),
                  h.div.class("flex flex-col gap-1").children(
                    h.span.class("text-xs text-secondary").children(
                      "App-Level Token (Socket Mode)"
                    ),
                    Input(h, {
                      type: "password",
                      value: model.appToken,
                      placeholder: conn?.hasAppToken
                        ? "Saved (enter new xapp-... to rotate)"
                        : "xapp-1-...",
                      size: "sm",
                      ariaLabel: "Slack App-Level Token",
                      testId: "slack-app-token-input",
                      onInput: (value) => TeamSlackAgentPanelMessage.UpdatedAppToken({ value })
                    })
                  ),
                  h.div.class("flex flex-col gap-1").children(
                    h.span.class("text-xs text-secondary").children(
                      "Signing Secret (HTTPS Webhooks)"
                    ),
                    Input(h, {
                      type: "password",
                      value: model.signingSecret,
                      placeholder: conn?.hasSigningSecret
                        ? "Saved (enter to rotate)"
                        : "Optional in Socket Mode",
                      size: "sm",
                      ariaLabel: "Slack Signing Secret",
                      testId: "slack-signing-secret-input",
                      onInput: (value) =>
                        TeamSlackAgentPanelMessage.UpdatedSigningSecret({ value })
                    })
                  )
                ),
                h.div.class("grid grid-cols-1 gap-3 sm:grid-cols-3").children(
                  h.div.class("flex flex-col gap-1").children(
                    h.span.class("text-xs text-secondary").children("Transport Mode"),
                    Select(h, {
                      key: "slack-transport-select",
                      props: {
                        value: model.transportMode,
                        items: [...TRANSPORT_ITEMS],
                        size: "sm",
                        block: true,
                        ariaLabel: "Slack transport mode",
                        testId: "slack-transport-select"
                      },
                      onEmit: {
                        Picked: ({ value }) =>
                          TeamSlackAgentPanelMessage.PickedTransportMode({ value })
                      }
                    })
                  ),
                  h.div.class("flex flex-col gap-1").children(
                    h.span.class("text-xs text-secondary").children("Default Execution World"),
                    Select(h, {
                      key: "slack-default-target-select",
                      props: {
                        value: model.defaultTarget,
                        items: [...TARGET_ITEMS],
                        size: "sm",
                        block: true,
                        ariaLabel: "Default execution target",
                        testId: "slack-default-target-select"
                      },
                      onEmit: {
                        Picked: ({ value }) =>
                          TeamSlackAgentPanelMessage.PickedDefaultTarget({ value })
                      }
                    })
                  ),
                  h.div.class("flex flex-col gap-1").children(
                    h.span.class("text-xs text-secondary").children("Direct Message Policy"),
                    Select(h, {
                      key: "slack-dm-policy-select",
                      props: {
                        value: model.dmPolicy,
                        items: [...DM_POLICY_ITEMS],
                        size: "sm",
                        block: true,
                        ariaLabel: "Slack DM policy",
                        testId: "slack-dm-policy-select"
                      },
                      onEmit: {
                        Picked: ({ value }) =>
                          TeamSlackAgentPanelMessage.PickedDmPolicy({ value })
                      }
                    })
                  )
                ),
                h.div.class("grid grid-cols-1 gap-3 sm:grid-cols-3").children(
                  h.div.class("flex flex-col gap-1").children(
                    h.span.class("text-xs text-secondary").children("Default Model ID"),
                    Input(h, {
                      value: model.defaultModel,
                      placeholder: "agent-q/agent-q",
                      size: "sm",
                      ariaLabel: "Default model",
                      testId: "slack-default-model-input",
                      onInput: (value) =>
                        TeamSlackAgentPanelMessage.UpdatedDefaultModel({ value })
                    })
                  ),
                  h.div.class("flex flex-col gap-1").children(
                    h.span.class("text-xs text-secondary").children("Team Monthly Cap ($ USD)"),
                    Input(h, {
                      value: model.teamCapDollars,
                      placeholder: "500.00",
                      size: "sm",
                      ariaLabel: "Team monthly USD spend cap",
                      testId: "slack-team-cap-input",
                      onInput: (value) =>
                        TeamSlackAgentPanelMessage.UpdatedTeamCapDollars({ value })
                    })
                  ),
                  h.div.class("flex flex-col gap-1").children(
                    h.span.class("text-xs text-secondary").children(
                      "Default Channel Cap ($ USD)"
                    ),
                    Input(h, {
                      value: model.channelCapDollars,
                      placeholder: "100.00",
                      size: "sm",
                      ariaLabel: "Default channel monthly USD spend cap",
                      testId: "slack-channel-cap-input",
                      onInput: (value) =>
                        TeamSlackAgentPanelMessage.UpdatedChannelCapDollars({ value })
                    })
                  )
                ),
                h.div.class("flex flex-wrap items-center justify-between gap-2 pt-1").children(
                  h.div.class("flex flex-wrap items-center gap-2").children(
                    Button(h, {
                      color: "primary",
                      variant: "solid",
                      size: "sm",
                      loading: props.busy,
                      attrs: { "data-testid": "slack-connect-submit-btn" },
                      onClick: TeamSlackAgentPanelMessage.ClickedSaveWorkspace(),
                      children: [
                        Icon(h, { name: "check", size: 13 }),
                        h.span(conn ? "Update & Reconnect" : "Connect & Start Live Agent")
                      ]
                    }),
                    conn && conn.hasAppToken
                      ? Button(h, {
                          color: "secondary",
                          variant: "outline",
                          size: "sm",
                          loading: props.busy,
                          attrs: { "data-testid": "slack-socket-toggle-btn" },
                          onClick: TeamSlackAgentPanelMessage.ClickedSocketControl({
                            action: conn.socketConnected ? "stop" : "start"
                          }),
                          children: conn.socketConnected
                            ? "Pause Socket Mode"
                            : "Start Socket Mode"
                        })
                      : null
                  ),
                  conn
                    ? Button(h, {
                        color: "danger",
                        variant: "ghost",
                        size: "xs",
                        loading: props.busy,
                        attrs: { "data-testid": "slack-disconnect-btn" },
                        onClick: TeamSlackAgentPanelMessage.ClickedDisconnect(),
                        children: [Icon(h, { name: "trash", size: 12 }), h.span("Disconnect")]
                      })
                    : null
                )
              )
          : null,

        // Step 3: Live Test Ping
        conn && props.canManage
          ? h.div
              .class(
                "flex flex-col gap-2 rounded-xl border border-subtle bg-surface-secondary p-4"
              )
              .children(
                h.span.class("text-xs font-semibold text-primary").children(
                  "Step 3 — Send a Live Verification Ping to Slack"
                ),
                h.div.class("flex flex-wrap items-center gap-2").children(
                  h.div.class("w-48").children(
                    Input(h, {
                      value: model.testChannel,
                      placeholder: "#general or C0123...",
                      size: "sm",
                      ariaLabel: "Target Slack channel",
                      testId: "slack-test-channel-input",
                      onInput: (value) => TeamSlackAgentPanelMessage.UpdatedTestChannel({ value })
                    })
                  ),
                  h.div.class("min-w-[14rem] flex-1").children(
                    Input(h, {
                      value: model.testMessage,
                      placeholder: "Optional custom message (leave blank for status card)",
                      size: "sm",
                      ariaLabel: "Optional test message",
                      testId: "slack-test-message-input",
                      onInput: (value) => TeamSlackAgentPanelMessage.UpdatedTestMessage({ value })
                    })
                  ),
                  Button(h, {
                    color: "primary",
                    variant: "solid",
                    size: "sm",
                    loading: props.busy,
                    attrs: { "data-testid": "slack-send-test-btn" },
                    onClick: TeamSlackAgentPanelMessage.ClickedSendTest(),
                    children: [Icon(h, { name: "send", size: 13 }), h.span("Send Test Ping")]
                  })
                ),
                h.p.class("text-xs text-tertiary").children(
                  "Invite the bot to your channel first (`/invite @OpenAgents`), then click Send Test Ping or tag `@OpenAgents what can you access here?`."
                )
              )
          : null,

        // Step 4: Pre-Join & Active Channel Bindings
        conn
          ? h.div
              .class(
                "flex flex-col gap-3 rounded-xl border border-subtle bg-surface-secondary p-4"
              )
              .children(
                h.div.class("flex flex-wrap items-center justify-between gap-2").children(
                  h.div.class("flex flex-col gap-0.5").children(
                    h.span.class("text-xs font-semibold text-primary").children(
                      `Channel Bindings & Pre-Join Governance (${overview?.channels.length ?? 0})`
                    ),
                    h.span.class("text-xs text-tertiary").children(
                      "Configure Project bindings, department personas (@Q-Eng, @Q-Ops), Agent Q ($0.00) vs Cloud execution, and spend caps even before inviting @OpenAgents."
                    )
                  ),
                  props.canManage
                    ? Button(h, {
                        color: "secondary",
                        variant: "outline",
                        size: "xs",
                        loading: props.busy,
                        attrs: { "data-testid": "slack-sync-channels-btn" },
                        onClick: TeamSlackAgentPanelMessage.ClickedSyncChannels(),
                        children: [
                          Icon(h, { name: "refresh", size: 12 }),
                          h.span("Sync Workspace Channels")
                        ]
                      })
                    : null
                ),
                props.canManage
                  ? h.div.class("grid grid-cols-1 gap-2 sm:grid-cols-6").children(
                      Input(h, {
                        value: model.newChannelId,
                        placeholder: "Channel ID (C...)",
                        size: "sm",
                        ariaLabel: "Slack Channel ID",
                        testId: "slack-bind-channel-id",
                        onInput: (value) =>
                          TeamSlackAgentPanelMessage.UpdatedNewChannelId({ value })
                      }),
                      Input(h, {
                        value: model.newChannelName,
                        placeholder: "#eng-bugs",
                        size: "sm",
                        ariaLabel: "Slack Channel Name",
                        testId: "slack-bind-channel-name",
                        onInput: (value) =>
                          TeamSlackAgentPanelMessage.UpdatedNewChannelName({ value })
                      }),
                      Select(h, {
                        key: "slack-bind-project-select",
                        props: {
                          value: model.newChannelProjectId || "__none__",
                          items: projectSelectItems,
                          size: "sm",
                          block: true,
                          ariaLabel: "Bound Project",
                          testId: "slack-bind-project-select"
                        },
                        onEmit: {
                          Picked: ({ value }) =>
                            TeamSlackAgentPanelMessage.PickedNewChannelProject({ value })
                        }
                      }),
                      Input(h, {
                        value: model.newChannelPersona,
                        placeholder: "Q-Eng",
                        size: "sm",
                        ariaLabel: "Persona handle",
                        testId: "slack-bind-persona",
                        onInput: (value) =>
                          TeamSlackAgentPanelMessage.UpdatedNewChannelPersona({ value })
                      }),
                      Select(h, {
                        key: "slack-bind-vis-select",
                        props: {
                          value: model.newChannelVisibility,
                          items: [...VISIBILITY_ITEMS],
                          size: "sm",
                          block: true,
                          ariaLabel: "Channel visibility",
                          testId: "slack-bind-vis-select"
                        },
                        onEmit: {
                          Picked: ({ value }) =>
                            TeamSlackAgentPanelMessage.PickedNewChannelVisibility({ value })
                        }
                      }),
                      Button(h, {
                        color: "primary",
                        variant: "outline",
                        size: "sm",
                        loading: props.busy,
                        attrs: { "data-testid": "slack-bind-save-btn" },
                        onClick: TeamSlackAgentPanelMessage.ClickedSaveChannelBinding(),
                        children: [Icon(h, { name: "plus", size: 12 }), h.span("Bind Channel")]
                      })
                    )
                  : null,
                (overview?.channels.length ?? 0) === 0
                  ? EmptyMessage(h, {
                      icon: "message-square",
                      title: "No channel bindings yet",
                      description:
                        "Click Sync Workspace Channels or invite @OpenAgents to any Slack channel to create a binding automatically."
                    })
                  : h.div.class("flex flex-col gap-2").children(
                      ...(overview?.channels ?? []).map((ch) =>
                        h.div
                          .key(ch.bindingId)
                          .attrs({ "data-testid": `slack-channel-row-${ch.slackChannelId}` })
                          .class(
                            "flex flex-wrap items-center justify-between gap-2 rounded-lg border border-subtle bg-surface-primary px-3 py-2"
                          )
                          .children(
                            h.div.class("flex flex-wrap items-center gap-2").children(
                              h.span.class("text-xs font-medium text-primary").children(
                                `#${ch.slackChannelName}`
                              ),
                              Badge(h, {
                                color: ch.botJoined ? "success" : "secondary",
                                variant: "soft",
                                size: "sm",
                                children: ch.botJoined ? "Joined" : "Pre-configured"
                              }),
                              Badge(h, {
                                color:
                                  ch.channelVisibility === "slack_connect"
                                    ? "warning"
                                    : "secondary",
                                variant: "outline",
                                size: "sm",
                                children: ch.channelVisibility
                              }),
                              h.span.class("text-xs text-tertiary").children(
                                `@${ch.agentPersonaName} · ${formatUsdFromMicros(ch.spentMonthUsdMicros)} / ${formatUsdFromMicros(ch.monthlyBudgetUsdMicros)}`
                              )
                            ),
                            props.canManage
                              ? h.div.class("flex flex-wrap items-center gap-1.5").children(
                                  Button(h, {
                                    color: "secondary",
                                    variant: "outline",
                                    size: "2xs",
                                    onClick:
                                      TeamSlackAgentPanelMessage.ClickedQuickToggleChannelTarget({
                                        channel: ch
                                      }),
                                    children:
                                      ch.executionTarget === "self_hosted_agent_q"
                                        ? "Agent Q ($0.00)"
                                        : "Cloud Sandbox"
                                  }),
                                  Button(h, {
                                    color: "secondary",
                                    variant: "ghost",
                                    size: "2xs",
                                    onClick:
                                      TeamSlackAgentPanelMessage.ClickedQuickToggleChannelAmbient({
                                        channel: ch
                                      }),
                                    children:
                                      ch.ambientMode === "active"
                                        ? "Ambient: On"
                                        : "Mentions Only"
                                  })
                                )
                              : null
                          )
                      )
                    )
              )
          : null,

        // Step 5: Live Activity Log
        conn && (overview?.recentActivity.length ?? 0) > 0
          ? h.div
              .class(
                "flex flex-col gap-2 rounded-xl border border-subtle bg-surface-secondary p-4"
              )
              .children(
                h.span.class("text-xs font-semibold text-primary").children(
                  `Recent Slack Agent Activity (${overview?.recentActivity.length ?? 0})`
                ),
                ...(overview?.recentActivity ?? []).slice(0, 12).map((act) =>
                  h.div
                    .key(act.activityId)
                    .class(
                      "flex flex-wrap items-center justify-between gap-2 rounded-lg border border-subtle bg-surface-primary px-3 py-2 text-xs"
                    )
                    .children(
                      h.div.class("flex flex-wrap items-center gap-2").children(
                        Badge(h, {
                          color:
                            act.status === "completed"
                              ? "success"
                              : act.status === "running" || act.status === "steered"
                                ? "info"
                                : act.status === "error"
                                  ? "danger"
                                  : "warning",
                          variant: "soft",
                          size: "sm",
                          children: act.status
                        }),
                        h.span.class("font-medium text-primary").children(
                          `#${act.slackChannelName}`
                        ),
                        h.span.class("text-secondary").children(`(${act.actorLabel})`),
                        act.tainted
                          ? Badge(h, {
                              color: "warning",
                              variant: "outline",
                              size: "sm",
                              children: "tainted"
                            })
                          : null,
                        h.span.class("text-tertiary").children(act.summary.slice(0, 96))
                      ),
                      h.span.class("text-tertiary").children(
                        act.executionTarget === "self_hosted_agent_q"
                          ? "$0.00 (Agent Q)"
                          : formatUsdFromMicros(act.costUsdMicros)
                      )
                    )
                )
              )
          : null
      )
  }
})
