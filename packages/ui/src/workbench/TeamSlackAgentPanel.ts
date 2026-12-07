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
import { ExecutionRail, type RailStepState } from "../ExecutionRail.ts"
import { Icon } from "../icons/index.ts"
import { InlinePair } from "../InlinePair.ts"
import { MoreMenu } from "../Menu.ts"
import { RingGlyph, type RingGlyphOptions } from "../RingGlyph.ts"
import { ValueChip } from "../ValueChip.ts"
import {
  Button,
  CodeBlock,
  Input,
  LoadingIndicator,
  SegmentedControl,
  Select
} from "../primitives/index.ts"
import {
  SettingsAdvanced,
  SettingsNote,
  SettingsRow,
  toggleSettingsAdvanced
} from "./SettingsSection.ts"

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
  newChannelCapDollars: Schema.String,
  /** Open `Advanced` folds, by id. */
  advancedOpen: Schema.Array(Schema.String),
  /** The token fields show again on a paired workspace to rotate them. */
  rotatingTokens: Schema.Boolean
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
  ClickedExportCompliance: {},
  ToggledAdvanced: { id: Schema.String, open: Schema.Boolean },
  PickedMenuAction: { value: Schema.String }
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

/** The id of the panel's one `Advanced` fold. Its trigger is `advanced-slack-agent`. */
export const TEAM_SLACK_ADVANCED_ID = "slack-agent"
const ADVANCED_ID = TEAM_SLACK_ADVANCED_ID

const TRANSPORT_ITEMS = [
  { value: "socket_and_http", label: "Socket and webhooks" },
  { value: "socket_only", label: "Socket only" },
  { value: "http_only", label: "Webhooks only" }
] as const

const TARGET_ITEMS = [
  { value: "self_hosted_agent_q", label: "Agent Q" },
  { value: "cloud", label: "Cloud" }
] as const

const DM_POLICY_ITEMS = [
  { value: "enabled", label: "Everyone" },
  { value: "team_members_only", label: "Team members" },
  { value: "disabled", label: "Off" }
] as const

const VISIBILITY_ITEMS = [
  { value: "public", label: "Public" },
  { value: "private", label: "Private" },
  { value: "slack_connect", label: "Slack Connect" }
] as const

type PanelState = "offline" | "waiting" | "connected" | "failed"

const HEADER_WORD: Record<PanelState, string> = {
  offline: "Offline",
  waiting: "Waiting",
  connected: "Connected",
  failed: "Failed"
}

const headerRing = (state: PanelState, busy: boolean): RingGlyphOptions => {
  if (busy) return { state: "working", size: 12, decorative: true }
  switch (state) {
    case "offline":
      return { size: 12, decorative: true }
    case "waiting":
      return { state: "semantic", tone: "warn", size: 12, decorative: true }
    case "connected":
      return { state: "semantic", tone: "ok", size: 12, decorative: true }
    case "failed":
      return { state: "semantic", tone: "alert", size: 12, decorative: true }
  }
}

const activityRing = (status: string): RingGlyphOptions =>
  status === "completed"
    ? { state: "semantic", tone: "ok", label: status }
    : status === "running" || status === "steered"
      ? { state: "working", label: status }
      : status === "error" || status.startsWith("declined")
        ? { state: "semantic", tone: "alert", label: status }
        : { state: "semantic", tone: "warn", label: status }

const dmWord = (policy: SlackDmPolicy): string =>
  policy === "disabled" ? "DMs off" : policy === "team_members_only" ? "DMs team" : "DMs on"

const capWord = (micros: number): string => `Cap ${formatUsdFromMicros(micros).replace(/\.00$/, "")}/mo`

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
    newChannelCapDollars: "100.00",
    advancedOpen: [],
    rotatingTokens: false
  }),

  update: {
    PickedManifestMode: ($, { mode }) => $.evolve({ manifestMode: mode }),
    ToggledManifestYaml: ($) => {
      const show = !$.model.showManifestYaml
      // The manifest lives in the fold, so showing it opens the fold.
      return $.evolve({
        showManifestYaml: show,
        advancedOpen: show
          ? toggleSettingsAdvanced($.model.advancedOpen, ADVANCED_ID, true)
          : $.model.advancedOpen
      })
    },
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
      return $.evolve({ botToken: "", appToken: "", signingSecret: "", rotatingTokens: false }).emit(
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
      $.emit(TeamSlackAgentPanelEvents.RequestedExportCompliance()),
    ToggledAdvanced: ($, { id, open }) =>
      $.evolve({ advancedOpen: toggleSettingsAdvanced($.model.advancedOpen, id, open) }),
    PickedMenuAction: ($, { value }) => {
      const conn = $.props.overview?.connection ?? null
      switch (value) {
        case "rotate":
          return $.evolve({ rotatingTokens: !$.model.rotatingTokens })
        case "socket":
          return conn
            ? $.emit(
              TeamSlackAgentPanelEvents.RequestedSocketControl({
                action: conn.socketConnected ? "stop" : "start"
              })
            )
            : $.model
        case "sync":
          return $.emit(TeamSlackAgentPanelEvents.RequestedSyncChannels())
        case "export":
          return $.emit(TeamSlackAgentPanelEvents.RequestedExportCompliance())
        case "disconnect":
          return $.emit(TeamSlackAgentPanelEvents.RequestedDisconnectWorkspace())
        case "manifest":
          return $.evolve({
            showManifestYaml: true,
            advancedOpen: toggleSettingsAdvanced($.model.advancedOpen, ADVANCED_ID, true)
          })
        case "settings":
          return $.evolve({
            advancedOpen: toggleSettingsAdvanced($.model.advancedOpen, ADVANCED_ID, true)
          })
        default:
          return $.model
      }
    }
  },

  view: (h, model) => {
    const props = h.props
    if (props.loading && !props.overview) {
      return h.div
        .class("oa-slack-agent")
        .attrs({ "data-testid": "team-slack-agent-panel" })
        .children(
          h.div.class("oa-slack-agent-loading").children(
            LoadingIndicator(h, { size: 16, label: "Loading Slack agent" })
          )
        )
    }

    const overview = props.overview
    const conn = overview?.connection ?? null
    const sidecar = overview?.agentQSidecar ?? null
    const manifestYaml =
      model.manifestMode === "socket"
        ? (props.manifest?.socketModeYaml ?? "")
        : (props.manifest?.httpWebhookYaml ?? "")
    const tokensTyped = model.botToken.trim() !== "" || model.appToken.trim() !== ""
    const live = conn !== null && (conn.socketConnected || conn.transportMode === "http_only")
    const state: PanelState =
      conn === null
        ? props.error !== null
          ? "failed"
          : "offline"
        : live
          ? "connected"
          : conn.socketLastError
            ? "failed"
            : "waiting"

    // Rail: step 1 is done once tokens exist, step 2 shows the pairing state.
    const createState: RailStepState =
      conn !== null || tokensTyped || state === "failed" ? "done" : "current"
    const pairState: RailStepState =
      state === "failed"
        ? "failed"
        : state === "connected"
          ? "done"
          : state === "waiting"
            ? "waiting"
            : createState === "done"
              ? "current"
              : "pending"
    const showTokenFields = props.canManage && (conn === null || model.rotatingTokens)

    const menuItems = [
      { value: "manifest", label: "Show manifest" },
      { value: "settings", label: "Settings" },
      ...(conn !== null && props.canManage
        ? [
          {
            value: "rotate",
            label: model.rotatingTokens ? "Keep tokens" : "Rotate tokens",
            testId: "slack-rotate-tokens-btn"
          },
          ...(conn.hasAppToken
            ? [
              {
                value: "socket",
                label: conn.socketConnected ? "Pause agent" : "Start agent",
                testId: "slack-socket-toggle-btn"
              }
            ]
            : []),
          { value: "sync", label: "Sync channels", testId: "slack-sync-channels-btn" },
          { value: "export", label: "Export log", testId: "slack-export-compliance-btn" },
          {
            value: "disconnect",
            label: "Disconnect",
            danger: true,
            separatorBefore: true,
            testId: "slack-disconnect-btn"
          }
        ]
        : [])
    ]

    const header = h.header.class("oa-slack-agent-header").children(
      RingGlyph(h, headerRing(state, props.busy)),
      h.h3.class("oa-slack-agent-name").children(`@${conn?.botUserName ?? "OpenAgents"}`),
      h.span
        .class("oa-slack-agent-state")
        .attrs({ "data-testid": "slack-agent-state" })
        .children(HEADER_WORD[state]),
      h.span.class("oa-slack-agent-actions").children(
        Button(h, {
          color: "secondary",
          variant: "ghost",
          size: "xs",
          uniform: true,
          loading: props.busy,
          attrs: { "data-testid": "slack-refresh-btn", "aria-label": "Refresh" },
          onClick: TeamSlackAgentPanelMessage.ClickedRefresh(),
          children: Icon(h, { name: "refresh", size: 14 })
        }),
        // The closed menu's items are in the DOM but not on screen.
        h.span.attrs({ "data-words": "skip" }).children(MoreMenu(h, {
          key: "slack-agent-more",
          label: "Slack agent actions",
          size: "xs",
          align: "end",
          testId: "slack-agent-more",
          items: menuItems,
          onPick: (value) => TeamSlackAgentPanelMessage.PickedMenuAction({ value })
        }))
      )
    )

    const rail = ExecutionRail(h, {
      label: "Slack setup",
      testId: "slack-setup",
      items: [
        {
          id: "create",
          title: "Create app",
          state: createState,
          action: Button(h, {
            color: "secondary",
            variant: "outline",
            size: "xs",
            attrs: { "data-testid": "slack-open-builder-btn" },
            onClick: TeamSlackAgentPanelMessage.ClickedOpenAppBuilder(),
            children: [h.span("Open Slack"), Icon(h, { name: "external-link", size: 14 })]
          })
        },
        {
          id: "pair",
          title: "Pair tokens",
          state: pairState,
          body: showTokenFields
            ? h.div.class("oa-slack-agent-tokens").children(
              Input(h, {
                type: "password",
                value: model.botToken,
                placeholder: "xoxb-…",
                size: "sm",
                ariaLabel: "Bot token",
                testId: "slack-bot-token-input",
                onInput: (value) => TeamSlackAgentPanelMessage.UpdatedBotToken({ value })
              }),
              Input(h, {
                type: "password",
                value: model.appToken,
                placeholder: "xapp-1-…",
                size: "sm",
                ariaLabel: "App token",
                testId: "slack-app-token-input",
                onInput: (value) => TeamSlackAgentPanelMessage.UpdatedAppToken({ value })
              }),
              Button(h, {
                color: "primary",
                variant: "solid",
                size: "sm",
                loading: props.busy,
                attrs: { "data-testid": "slack-connect-submit-btn" },
                onClick: TeamSlackAgentPanelMessage.ClickedSaveWorkspace(),
                children: conn !== null ? "Update" : "Connect"
              })
            )
            : undefined
        }
      ]
    })

    const openFold = TeamSlackAgentPanelMessage.ToggledAdvanced({ id: ADVANCED_ID, open: true })
    const capMicros = conn?.teamMonthlyBudgetUsdMicros ?? parseUsdDollarsToMicros(model.teamCapDollars)
    const target = conn?.defaultExecutionTarget ?? model.defaultTarget
    const footer = h.footer.class("oa-slack-agent-footer").children(
      h.span.class("oa-slack-agent-values").children(
        ValueChip(h, {
          value: capWord(capMicros),
          label: "Monthly cap",
          onPress: openFold,
          testId: "slack-cap-chip"
        }),
        ValueChip(h, {
          value: target === "cloud" ? "Cloud" : "Agent Q",
          label: "Runs on",
          onPress: openFold,
          testId: "slack-target-chip"
        }),
        ValueChip(h, {
          value: dmWord(conn?.dmPolicy ?? model.dmPolicy),
          label: "Direct messages",
          onPress: openFold,
          testId: "slack-dm-chip"
        })
      ),
      Button(h, {
        color: "secondary",
        variant: "ghost",
        size: "xs",
        className: "oa-slack-agent-link",
        attrs: {
          "aria-expanded": model.showManifestYaml ? "true" : "false",
          "data-testid": "slack-toggle-manifest-btn"
        },
        onClick: TeamSlackAgentPanelMessage.ToggledManifestYaml(),
        children: "Manifest"
      })
    )

    const subhead = (text: string) => h.h4.class("oa-slack-agent-subhead").children(text)

    const settingsRows = props.canManage
      ? [
        SettingsRow(h, {
          key: "slack-row-team-cap",
          label: "Monthly cap",
          hint: { id: "slack-hint-team-cap", sentence: "The most the team spends in Slack each month." },
          control: Input(h, {
            value: model.teamCapDollars,
            placeholder: "500.00",
            size: "sm",
            className: "oa-slack-agent-field",
            ariaLabel: "Team monthly USD spend cap",
            testId: "slack-team-cap-input",
            onInput: (value) => TeamSlackAgentPanelMessage.UpdatedTeamCapDollars({ value })
          })
        }),
        SettingsRow(h, {
          key: "slack-row-channel-cap",
          label: "Channel cap",
          control: Input(h, {
            value: model.channelCapDollars,
            placeholder: "100.00",
            size: "sm",
            className: "oa-slack-agent-field",
            ariaLabel: "Default channel monthly USD spend cap",
            testId: "slack-channel-cap-input",
            onInput: (value) => TeamSlackAgentPanelMessage.UpdatedChannelCapDollars({ value })
          })
        }),
        SettingsRow(h, {
          key: "slack-row-target",
          label: "Runs on",
          control: Select(h, {
            key: "slack-default-target-select",
            props: {
              value: model.defaultTarget,
              items: [...TARGET_ITEMS],
              size: "sm",
              className: "oa-slack-agent-field",
              ariaLabel: "Default execution target",
              testId: "slack-default-target-select"
            },
            onEmit: {
              Picked: ({ value }) => TeamSlackAgentPanelMessage.PickedDefaultTarget({ value })
            }
          })
        }),
        SettingsRow(h, {
          key: "slack-row-model",
          label: "Model",
          control: Input(h, {
            value: model.defaultModel,
            placeholder: "agent-q/agent-q",
            size: "sm",
            className: "oa-slack-agent-field",
            ariaLabel: "Default model",
            testId: "slack-default-model-input",
            onInput: (value) => TeamSlackAgentPanelMessage.UpdatedDefaultModel({ value })
          })
        }),
        SettingsRow(h, {
          key: "slack-row-dm",
          label: "Direct messages",
          control: Select(h, {
            key: "slack-dm-policy-select",
            props: {
              value: model.dmPolicy,
              items: [...DM_POLICY_ITEMS],
              size: "sm",
              className: "oa-slack-agent-field",
              ariaLabel: "Slack DM policy",
              testId: "slack-dm-policy-select"
            },
            onEmit: {
              Picked: ({ value }) => TeamSlackAgentPanelMessage.PickedDmPolicy({ value })
            }
          })
        }),
        SettingsRow(h, {
          key: "slack-row-transport",
          label: "Connection",
          hint: {
            id: "slack-hint-transport",
            sentence: "Socket Mode needs no public URL; webhooks need one."
          },
          control: Select(h, {
            key: "slack-transport-select",
            props: {
              value: model.transportMode,
              items: [...TRANSPORT_ITEMS],
              size: "sm",
              className: "oa-slack-agent-field",
              ariaLabel: "Slack transport mode",
              testId: "slack-transport-select"
            },
            onEmit: {
              Picked: ({ value }) => TeamSlackAgentPanelMessage.PickedTransportMode({ value })
            }
          })
        }),
        SettingsRow(h, {
          key: "slack-row-signing",
          label: "Signing secret",
          hint: {
            id: "slack-hint-signing",
            sentence: "Needed for webhooks; we store tokens encrypted and never show them."
          },
          control: Input(h, {
            type: "password",
            value: model.signingSecret,
            placeholder: conn?.hasSigningSecret ? "Saved" : "Optional",
            size: "sm",
            className: "oa-slack-agent-field",
            ariaLabel: "Slack Signing Secret",
            testId: "slack-signing-secret-input",
            onInput: (value) => TeamSlackAgentPanelMessage.UpdatedSigningSecret({ value })
          })
        })
      ]
      : []

    const sidecarRow = SettingsRow(h, {
      key: "slack-row-sidecar",
      ring: sidecar?.available
        ? { state: "semantic", tone: "ok", size: 12 }
        : { size: 12 },
      pair: { primary: "Agent Q", muted: sidecar?.available ? "Online" : "Offline, using Cloud" },
      hint: { id: "slack-hint-sidecar", sentence: "Agent Q runs on your machine at no cost." },
      testId: sidecar?.available ? "slack-sidecar-online-badge" : "slack-sidecar-offline"
    })

    const channels = overview?.channels ?? []
    const projectSelectItems = [
      { value: "__none__", label: "No project" },
      ...props.projects.map((p) => ({ value: p.id, label: p.name }))
    ]

    const channelRows = channels.map((ch) =>
      SettingsRow(h, {
        key: ch.bindingId,
        ring: ch.botJoined
          ? { state: "semantic", tone: "ok", size: 12, label: "Joined" }
          : { size: 12, label: "Not joined" },
        pair: {
          primary: `#${ch.slackChannelName}`,
          muted: `${formatUsdFromMicros(ch.spentMonthUsdMicros)} of ${formatUsdFromMicros(ch.monthlyBudgetUsdMicros)}`
        },
        testId: `slack-channel-row-${ch.slackChannelId}`,
        control: props.canManage
          ? MoreMenu(h, {
            key: `slack-channel-more-${ch.bindingId}`,
            label: `#${ch.slackChannelName} actions`,
            align: "end",
            items: [
              {
                value: "target",
                label: "Run on Agent Q",
                checked: ch.executionTarget === "self_hosted_agent_q"
              },
              { value: "ambient", label: "Reply unmentioned", checked: ch.ambientMode === "active" }
            ],
            onPick: (value) =>
              value === "target"
                ? TeamSlackAgentPanelMessage.ClickedQuickToggleChannelTarget({ channel: ch })
                : value === "ambient"
                  ? TeamSlackAgentPanelMessage.ClickedQuickToggleChannelAmbient({ channel: ch })
                  : undefined
          })
          : undefined
      })
    )

    const bindFields = conn !== null && props.canManage
      ? h.div.class("oa-slack-agent-grid").children(
        Input(h, {
          value: model.newChannelId,
          placeholder: "C0123ABC",
          size: "sm",
          ariaLabel: "Slack Channel ID",
          testId: "slack-bind-channel-id",
          onInput: (value) => TeamSlackAgentPanelMessage.UpdatedNewChannelId({ value })
        }),
        Input(h, {
          value: model.newChannelName,
          placeholder: "#eng-bugs",
          size: "sm",
          ariaLabel: "Slack Channel Name",
          testId: "slack-bind-channel-name",
          onInput: (value) => TeamSlackAgentPanelMessage.UpdatedNewChannelName({ value })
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
            Picked: ({ value }) => TeamSlackAgentPanelMessage.PickedNewChannelProject({ value })
          }
        }),
        Input(h, {
          value: model.newChannelPersona,
          placeholder: "Q-Eng",
          size: "sm",
          ariaLabel: "Persona handle",
          testId: "slack-bind-persona",
          onInput: (value) => TeamSlackAgentPanelMessage.UpdatedNewChannelPersona({ value })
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
            Picked: ({ value }) => TeamSlackAgentPanelMessage.PickedNewChannelVisibility({ value })
          }
        }),
        Button(h, {
          color: "secondary",
          variant: "outline",
          size: "sm",
          loading: props.busy,
          attrs: { "data-testid": "slack-bind-save-btn" },
          onClick: TeamSlackAgentPanelMessage.ClickedSaveChannelBinding(),
          children: "Add channel"
        })
      )
      : null

    const testFields = conn !== null && props.canManage
      ? h.div.class("oa-slack-agent-grid").children(
        Input(h, {
          value: model.testChannel,
          placeholder: "#general",
          size: "sm",
          ariaLabel: "Target Slack channel",
          testId: "slack-test-channel-input",
          onInput: (value) => TeamSlackAgentPanelMessage.UpdatedTestChannel({ value })
        }),
        Input(h, {
          value: model.testMessage,
          placeholder: "Hello from OpenAgents",
          size: "sm",
          ariaLabel: "Optional test message",
          testId: "slack-test-message-input",
          onInput: (value) => TeamSlackAgentPanelMessage.UpdatedTestMessage({ value })
        }),
        Button(h, {
          color: "secondary",
          variant: "outline",
          size: "sm",
          loading: props.busy,
          attrs: { "data-testid": "slack-send-test-btn" },
          onClick: TeamSlackAgentPanelMessage.ClickedSendTest(),
          children: "Send test"
        })
      )
      : null

    const activity = conn !== null ? (overview?.recentActivity ?? []).slice(0, 12) : []
    const activityRows = activity.map((act) =>
      SettingsRow(h, {
        key: act.activityId,
        ring: { ...activityRing(act.status), size: 12 },
        pair: {
          primary: `#${act.slackChannelName}`,
          muted: act.summary.slice(0, 96)
        },
        control: h.span
          .class("oa-slack-agent-cost")
          .children(
            act.executionTarget === "self_hosted_agent_q"
              ? "$0.00"
              : formatUsdFromMicros(act.costUsdMicros)
          )
      })
    )

    const fold = SettingsAdvanced(h, {
      id: ADVANCED_ID,
      openIds: model.advancedOpen,
      onToggle: (id, open) => TeamSlackAgentPanelMessage.ToggledAdvanced({ id, open }),
      rows: [sidecarRow, ...settingsRows],
      children: [
        subhead("Manifest"),
        h.div.class("oa-slack-agent-inline").children(
          SegmentedControl(h, {
            value: model.manifestMode,
            size: "sm",
            ariaLabel: "Slack manifest mode",
            options: [
              { value: "socket", label: "Socket Mode" },
              { value: "http", label: "Webhooks" }
            ],
            onChange: (raw) =>
              TeamSlackAgentPanelMessage.PickedManifestMode({
                mode: raw === "http" ? "http" : "socket"
              })
          }),
          Button(h, {
            color: "secondary",
            variant: "ghost",
            size: "xs",
            onClick: TeamSlackAgentPanelMessage.ToggledManifestYaml(),
            children: model.showManifestYaml ? "Hide" : "Show"
          })
        ),
        model.showManifestYaml && manifestYaml
          ? CodeBlock(h, {
            code: manifestYaml,
            language: "yaml",
            keyPrefix: `slack-manifest-${model.manifestMode}`,
            testId: "slack-manifest-codeblock"
          })
          : null,
        conn !== null ? subhead("Channels") : null,
        channelRows.length > 0
          ? h.div.class("oa-slack-agent-list").children(...channelRows)
          : conn !== null
            ? SettingsNote(h, { text: "Invite @OpenAgents to a channel to add it." })
            : null,
        bindFields,
        testFields !== null ? subhead("Test message") : null,
        testFields,
        activityRows.length > 0 ? subhead("Activity") : null,
        activityRows.length > 0 ? h.div.class("oa-slack-agent-list").children(...activityRows) : null
      ]
    })

    return h.div
      .attrs({ "data-testid": "team-slack-agent-panel", "data-state": state })
      .class("oa-slack-agent")
      .children(
        header,
        h.div.class("oa-slack-agent-body").children(
          InlinePair(h, {
            primary: "Slack agent",
            muted: "mention @OpenAgents in any channel"
          }),
          rail,
          props.error
            ? SettingsNote(h, { text: props.error, tone: "alert", testId: "slack-agent-error" })
            : props.notice
              ? SettingsNote(h, { text: props.notice, testId: "slack-agent-notice" })
              : null
        ),
        footer,
        h.div.class("oa-slack-agent-advanced").children(fold)
      )
  }
})
