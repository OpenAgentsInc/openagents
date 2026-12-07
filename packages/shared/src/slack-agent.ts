// Firm reason: 1 (Shared Effect v4 schemas, Slack App Manifest builders, Block Kit renderers, sequential handle aliaser, and policy evaluators for OpenAgents Pro Slack Agent).
import { Schema } from "effect"

export const SlackTransportMode = Schema.Literals([
  "socket_and_http",
  "socket_only",
  "http_only"
])
export type SlackTransportMode = typeof SlackTransportMode.Type

export const SlackDmPolicy = Schema.Literals([
  "enabled",
  "team_members_only",
  "disabled"
])
export type SlackDmPolicy = typeof SlackDmPolicy.Type

export const SlackExecutionTarget = Schema.Literals([
  "self_hosted_agent_q",
  "cloud"
])
export type SlackExecutionTarget = typeof SlackExecutionTarget.Type

export const SlackChannelVisibility = Schema.Literals([
  "public",
  "private",
  "slack_connect",
  "dm"
])
export type SlackChannelVisibility = typeof SlackChannelVisibility.Type

export const SlackAmbientMode = Schema.Literals(["active", "mentions_only"])
export type SlackAmbientMode = typeof SlackAmbientMode.Type

export const SlackInvocationPolicy = Schema.Literals([
  "workspace_members",
  "team_members_only",
  "rbac_capability_only"
])
export type SlackInvocationPolicy = typeof SlackInvocationPolicy.Type

export const SlackSurfaceKind = Schema.Literals([
  "channel",
  "thread",
  "dm",
  "assistant",
  "slash_command",
  "ambient"
])
export type SlackSurfaceKind = typeof SlackSurfaceKind.Type

export const SlackActivityStatus = Schema.Literals([
  "running",
  "completed",
  "steered",
  "stopped",
  "approval_required",
  "declined_budget",
  "declined_policy",
  "error"
])
export type SlackActivityStatus = typeof SlackActivityStatus.Type

export const SlackWorkspaceConnection = Schema.Struct({
  connectionId: Schema.String,
  teamId: Schema.String,
  slackTeamId: Schema.String,
  slackTeamName: Schema.String,
  botUserId: Schema.String,
  botUserName: Schema.String,
  botAppId: Schema.optional(Schema.String),
  transportMode: SlackTransportMode,
  socketConnected: Schema.Boolean,
  socketLastError: Schema.optional(Schema.NullOr(Schema.String)),
  hasBotToken: Schema.Boolean,
  hasAppToken: Schema.Boolean,
  hasSigningSecret: Schema.Boolean,
  dmPolicy: SlackDmPolicy,
  defaultExecutionTarget: SlackExecutionTarget,
  defaultModel: Schema.String,
  defaultEnvironmentId: Schema.optional(Schema.String),
  teamMonthlyBudgetUsdMicros: Schema.Number,
  teamSpentMonthUsdMicros: Schema.Number,
  defaultChannelBudgetUsdMicros: Schema.Number,
  createdMs: Schema.Number,
  updatedMs: Schema.Number
})
export type SlackWorkspaceConnection = typeof SlackWorkspaceConnection.Type

export const SlackChannelBinding = Schema.Struct({
  bindingId: Schema.String,
  teamId: Schema.String,
  slackTeamId: Schema.String,
  slackChannelId: Schema.String,
  slackChannelName: Schema.String,
  channelVisibility: SlackChannelVisibility,
  botJoined: Schema.Boolean,
  projectId: Schema.String,
  agentPersonaName: Schema.String,
  executionTarget: SlackExecutionTarget,
  model: Schema.String,
  environmentId: Schema.optional(Schema.String),
  ambientMode: SlackAmbientMode,
  ambientWindowMessages: Schema.Number,
  unmentionedCount: Schema.Number,
  allowSlackConnectReplies: Schema.Boolean,
  allowGuestInvocations: Schema.Boolean,
  allowPersonalConnectors: Schema.Boolean,
  invocationPolicy: SlackInvocationPolicy,
  monthlyBudgetUsdMicros: Schema.Number,
  spentMonthUsdMicros: Schema.Number,
  revision: Schema.Number,
  updatedMs: Schema.Number
})
export type SlackChannelBinding = typeof SlackChannelBinding.Type

export const SlackActivityLogEntry = Schema.Struct({
  activityId: Schema.String,
  teamId: Schema.String,
  slackChannelId: Schema.String,
  slackChannelName: Schema.String,
  threadTs: Schema.String,
  sessionId: Schema.String,
  surface: SlackSurfaceKind,
  actorSlackUserId: Schema.String,
  actorLabel: Schema.String,
  executionTarget: SlackExecutionTarget,
  model: Schema.String,
  tainted: Schema.Boolean,
  status: SlackActivityStatus,
  costUsdMicros: Schema.Number,
  summary: Schema.String,
  createdMs: Schema.Number,
  updatedMs: Schema.Number
})
export type SlackActivityLogEntry = typeof SlackActivityLogEntry.Type

export const SlackAgentQSidecarStatus = Schema.Struct({
  available: Schema.Boolean,
  baseUrl: Schema.NullOr(Schema.String),
  selectedModel: Schema.NullOr(Schema.String),
  activeCwd: Schema.NullOr(Schema.String)
})
export type SlackAgentQSidecarStatus = typeof SlackAgentQSidecarStatus.Type

export const TeamSlackOverviewResponse = Schema.Struct({
  teamId: Schema.String,
  publicOrigin: Schema.String,
  eventsWebhookUrl: Schema.String,
  interactionsWebhookUrl: Schema.String,
  commandsWebhookUrl: Schema.String,
  oauthInstallUrl: Schema.String,
  oauthCallbackUrl: Schema.String,
  connection: Schema.NullOr(SlackWorkspaceConnection),
  channels: Schema.Array(SlackChannelBinding),
  recentActivity: Schema.Array(SlackActivityLogEntry),
  agentQSidecar: SlackAgentQSidecarStatus
})
export type TeamSlackOverviewResponse = typeof TeamSlackOverviewResponse.Type

export const ConnectSlackWorkspaceRequest = Schema.Struct({
  botToken: Schema.optional(Schema.String),
  appToken: Schema.optional(Schema.String),
  signingSecret: Schema.optional(Schema.String),
  transportMode: Schema.optional(SlackTransportMode),
  dmPolicy: Schema.optional(SlackDmPolicy),
  defaultExecutionTarget: Schema.optional(SlackExecutionTarget),
  defaultModel: Schema.optional(Schema.String),
  defaultEnvironmentId: Schema.optional(Schema.String),
  teamMonthlyBudgetUsdMicros: Schema.optional(Schema.Number),
  defaultChannelBudgetUsdMicros: Schema.optional(Schema.Number),
  startSocketMode: Schema.optional(Schema.Boolean)
})
export type ConnectSlackWorkspaceRequest = typeof ConnectSlackWorkspaceRequest.Type

export const SlackSocketControlRequest = Schema.Struct({
  action: Schema.Literals(["start", "stop", "reconnect"])
})
export type SlackSocketControlRequest = typeof SlackSocketControlRequest.Type

export const UpsertSlackChannelBindingRequest = Schema.Struct({
  slackChannelName: Schema.optional(Schema.String),
  channelVisibility: Schema.optional(SlackChannelVisibility),
  botJoined: Schema.optional(Schema.Boolean),
  projectId: Schema.optional(Schema.String),
  agentPersonaName: Schema.optional(Schema.String),
  executionTarget: Schema.optional(SlackExecutionTarget),
  model: Schema.optional(Schema.String),
  environmentId: Schema.optional(Schema.String),
  ambientMode: Schema.optional(SlackAmbientMode),
  ambientWindowMessages: Schema.optional(Schema.Number),
  allowSlackConnectReplies: Schema.optional(Schema.Boolean),
  allowGuestInvocations: Schema.optional(Schema.Boolean),
  allowPersonalConnectors: Schema.optional(Schema.Boolean),
  invocationPolicy: Schema.optional(SlackInvocationPolicy),
  monthlyBudgetUsdMicros: Schema.optional(Schema.Number)
})
export type UpsertSlackChannelBindingRequest = typeof UpsertSlackChannelBindingRequest.Type

export const SendSlackTestMessageRequest = Schema.Struct({
  channel: Schema.String,
  message: Schema.optional(Schema.String)
})
export type SendSlackTestMessageRequest = typeof SendSlackTestMessageRequest.Type

export const SlackManifestResponse = Schema.Struct({
  socketModeYaml: Schema.String,
  socketModeJson: Schema.String,
  httpWebhookYaml: Schema.String,
  httpWebhookJson: Schema.String,
  createAppUrl: Schema.String
})
export type SlackManifestResponse = typeof SlackManifestResponse.Type

// ---- Policy Evaluators (TypeScript Mirror of #authority slack-agent-policy.coax) ----

export const DEFAULT_TEAM_MONTHLY_BUDGET_USD_MICROS = 500_000_000 // $500.00
export const DEFAULT_CHANNEL_MONTHLY_BUDGET_USD_MICROS = 100_000_000 // $100.00
export const DEFAULT_AMBIENT_WINDOW_MESSAGES = 100

export const formatUsdFromMicros = (micros: number): string => {
  const safe = Number.isFinite(micros) ? micros : 0
  return `$${(safe / 1_000_000).toFixed(2)}`
}

export const parseUsdDollarsToMicros = (raw: string | number): number => {
  const num = typeof raw === "number" ? raw : Number(String(raw).replace(/[$,\s]/g, ""))
  if (!Number.isFinite(num) || num < 0) return 0
  return Math.round(num * 1_000_000)
}

export const evaluateSlackInvokeAdmission = (opts: {
  readonly visibility: SlackChannelVisibility
  readonly invocationPolicy: SlackInvocationPolicy
  readonly dmPolicy: SlackDmPolicy
  readonly allowSlackConnectReplies: boolean
  readonly allowGuestInvocations: boolean
  readonly isGuest: boolean
  readonly isTeamMember: boolean
  readonly hasRbacCapability: boolean
}): { readonly allowed: boolean; readonly reason: string } => {
  if (opts.visibility === "dm") {
    if (opts.dmPolicy === "disabled") {
      return { allowed: false, reason: "Direct messages to @OpenAgents are disabled by your Team Owner." }
    }
    if (opts.dmPolicy === "team_members_only" && !opts.isTeamMember) {
      return { allowed: false, reason: "Link your OpenAgents Team account to message @OpenAgents via DM." }
    }
  }
  if (opts.visibility === "slack_connect" && !opts.allowSlackConnectReplies) {
    return {
      allowed: false,
      reason: "Slack Connect external channel replies are disabled by default (Team Owner opt-in required)."
    }
  }
  if (opts.isGuest && !opts.allowGuestInvocations) {
    return {
      allowed: false,
      reason: "Guest invocations are blocked in this channel by policy."
    }
  }
  if (opts.invocationPolicy === "team_members_only" && !opts.isTeamMember) {
    return {
      allowed: false,
      reason: "Only OpenAgents Team members may invoke @OpenAgents in this channel."
    }
  }
  if (opts.invocationPolicy === "rbac_capability_only" && !opts.hasRbacCapability) {
    return {
      allowed: false,
      reason: "Your role does not hold the Slack invocation capability for this channel."
    }
  }
  return { allowed: true, reason: "ok" }
}

export const computeSlackSessionTaint = (opts: {
  readonly priorTainted: boolean
  readonly visibility: SlackChannelVisibility
  readonly isGuest: boolean
  readonly text: string
}): boolean => {
  if (opts.priorTainted || opts.visibility === "slack_connect" || opts.isGuest) {
    return true
  }
  return /https?:\/\/(?!(?:[a-z0-9-]+\.)?(?:slack\.com|github\.com|openagents\.com)\b)/i.test(opts.text)
}

export const evaluateSlackSpendAdmission = (opts: {
  readonly executionTarget: SlackExecutionTarget
  readonly isInFlight: boolean
  readonly teamSpentMicros: number
  readonly teamCapMicros: number
  readonly channelSpentMicros: number
  readonly channelCapMicros: number
}): { readonly allowed: boolean; readonly scope?: "team" | "channel" | undefined } => {
  if (opts.executionTarget === "self_hosted_agent_q" || opts.isInFlight) {
    return { allowed: true }
  }
  if (opts.teamCapMicros > 0 && opts.teamSpentMicros >= opts.teamCapMicros) {
    return { allowed: false, scope: "team" }
  }
  if (opts.channelCapMicros > 0 && opts.channelSpentMicros >= opts.channelCapMicros) {
    return { allowed: false, scope: "channel" }
  }
  return { allowed: true }
}

export const computeSlackSpendAlertLevel = (
  spentMicros: number,
  capMicros: number
): 0 | 75 | 95 => {
  if (capMicros <= 0) return 0
  if (spentMicros * 100 >= capMicros * 95) return 95
  if (spentMicros * 100 >= capMicros * 75) return 75
  return 0
}

// ---- Ambient Channel Gate (100-message hibernate + high-precision triage) ----

export type AmbientTriageDecision =
  | { readonly kind: "silent"; readonly reason: string }
  | { readonly kind: "answer_concise"; readonly reason: string }

export const evaluateAmbientSlackMessage = (opts: {
  readonly ambientMode: SlackAmbientMode
  readonly unmentionedCount: number
  readonly windowCap: number
  readonly text: string
  readonly isThreadReply: boolean
}): AmbientTriageDecision => {
  if (opts.isThreadReply) {
    return { kind: "silent", reason: "handled_by_thread_router" }
  }
  if (
    opts.ambientMode !== "active" ||
    opts.unmentionedCount < 0 ||
    opts.unmentionedCount >= opts.windowCap
  ) {
    return { kind: "silent", reason: "window_hibernating_or_disabled" }
  }
  const clean = opts.text.trim()
  if (clean.length < 18 || clean.length > 1200) {
    return { kind: "silent", reason: "length_out_of_band" }
  }
  // High-precision operational/runbook question detector: only chime in unprompted when a clear
  // question about an incident, outage, deploy, PR, or runbook is asked without addressing a specific human.
  if (/^<@U[A-Z0-9]+>/.test(clean)) {
    return { kind: "silent", reason: "addressed_to_specific_teammate" }
  }
  const looksLikeTeamQuestion =
    /\?\s*$/.test(clean) &&
    /\b(?:runbook|incident|deploy|failing|outage|rollback|status of|anyone know where|which repo|how do we)\b/i.test(
      clean
    )
  if (looksLikeTeamQuestion) {
    return { kind: "answer_concise", reason: "high_confidence_operational_question" }
  }
  return { kind: "silent", reason: "below_ambient_confidence_threshold" }
}

// ---- Model-Facing Short Sequential Handle Aliaser (#14375) ----

export class SlackHandleAliasMap {
  private readonly msgToSlack = new Map<string, string>()
  private readonly slackToMsg = new Map<string, string>()
  private readonly fileToSlack = new Map<string, string>()
  private readonly slackToFile = new Map<string, string>()
  private nextMsg = 1
  private nextFile = 1

  aliasMessageTs(ts: string): string {
    const existing = this.slackToMsg.get(ts)
    if (existing) return existing
    const alias = `msg-${String(this.nextMsg++).padStart(2, "0")}`
    this.slackToMsg.set(ts, alias)
    this.msgToSlack.set(alias, ts)
    return alias
  }

  resolveMessageTs(aliasOrTs: string): string {
    return this.msgToSlack.get(aliasOrTs.trim()) ?? aliasOrTs
  }

  aliasFileId(fileId: string): string {
    const existing = this.slackToFile.get(fileId)
    if (existing) return existing
    const alias = `att-${String(this.nextFile++).padStart(2, "0")}`
    this.slackToFile.set(fileId, alias)
    this.fileToSlack.set(alias, fileId)
    return alias
  }

  resolveFileId(aliasOrId: string): string {
    return this.fileToSlack.get(aliasOrId.trim()) ?? aliasOrId
  }
}

// ---- 1-Click Slack App Manifest Builder (Socket Mode & HTTPS Webhook Mode) ----

const SLACK_BOT_SCOPES = [
  "app_mentions:read",
  "assistant:write",
  "channels:history",
  "channels:join",
  "channels:read",
  "chat:write",
  "commands",
  "dnd:read",
  "files:read",
  "files:write",
  "groups:history",
  "groups:read",
  "im:history",
  "im:read",
  "im:write",
  "links:read",
  "links:write",
  "mpim:history",
  "reactions:write",
  "search:read.files",
  "search:read.public",
  "search:read.users",
  "team:read",
  "users:read"
] as const

const SLACK_BOT_EVENTS = [
  "agent_session_stopped",
  "app_home_opened",
  "app_mention",
  "assistant_thread_context_changed",
  "assistant_thread_started",
  "channel_created",
  "entity_details_requested",
  "link_shared",
  "member_joined_channel",
  "message.channels",
  "message.groups",
  "message.im"
] as const

export const buildOpenAgentsSlackAppManifest = (opts: {
  readonly publicOrigin: string
  readonly appName?: string | undefined
  readonly botDisplayName?: string | undefined
}): SlackManifestResponse => {
  const origin = opts.publicOrigin.replace(/\/+$/, "") || "https://openagents.com"
  const appName = (opts.appName ?? "OpenAgents").trim() || "OpenAgents"
  const botName = (opts.botDisplayName ?? "OpenAgents").trim() || "OpenAgents"

  const makeManifestObject = (socketMode: boolean) => ({
    display_information: {
      name: appName,
      description:
        "Multiplayer OpenAgents team agent (@OpenAgents) powered by Agent Q and OpenAgents Pro",
      background_color: "#09090b"
    },
    features: {
      app_home: {
        home_tab_enabled: true,
        messages_tab_enabled: true,
        messages_tab_read_only_enabled: false
      },
      bot_user: {
        display_name: botName,
        always_online: true
      },
      assistant_view: {
        assistant_description:
          "Private split-view OpenAgents sidecar for channel catch-ups, repo search, and drafting.",
        suggested_prompts: [
          {
            title: "Catch me up on this channel",
            message: "Summarize the key decisions, blockers, and open items in this channel."
          },
          {
            title: "Check channel access & budget",
            message: "What tools, repositories, and USD budget can you access here?"
          },
          {
            title: "Investigate a bug or incident",
            message: "Run Step-0 probes on the latest error in this channel and propose a fix."
          }
        ]
      },
      slash_commands: [
        {
          command: "/openagents",
          ...(socketMode ? {} : { url: `${origin}/api/webhooks/slack/commands` }),
          description: "Inspect channel access, memory, status, model, or reset a thread session",
          usage_hint: "[access | status | memory | restart | help]",
          should_escape: false
        }
      ]
    },
    oauth_config: {
      ...(socketMode ? {} : { redirect_urls: [`${origin}/api/oauth/slack/callback`] }),
      scopes: {
        bot: [...SLACK_BOT_SCOPES]
      }
    },
    settings: {
      event_subscriptions: {
        ...(socketMode ? {} : { request_url: `${origin}/api/webhooks/slack/events` }),
        bot_events: [...SLACK_BOT_EVENTS]
      },
      interactivity: {
        is_enabled: true,
        ...(socketMode ? {} : { request_url: `${origin}/api/webhooks/slack/interactions` })
      },
      org_deploy_enabled: false,
      socket_mode_enabled: socketMode,
      token_rotation_enabled: false
    }
  })

  const toYaml = (socketMode: boolean): string => {
    const lines = [
      `display_information:`,
      `  name: ${JSON.stringify(appName)}`,
      `  description: "Multiplayer OpenAgents team agent (@OpenAgents) powered by Agent Q and OpenAgents Pro"`,
      `  background_color: "#09090b"`,
      `features:`,
      `  app_home:`,
      `    home_tab_enabled: true`,
      `    messages_tab_enabled: true`,
      `    messages_tab_read_only_enabled: false`,
      `  bot_user:`,
      `    display_name: ${JSON.stringify(botName)}`,
      `    always_online: true`,
      `  assistant_view:`,
      `    assistant_description: "Private split-view OpenAgents sidecar for channel catch-ups, repo search, and drafting."`,
      `    suggested_prompts:`,
      `      - title: "Catch me up on this channel"`,
      `        message: "Summarize the key decisions, blockers, and open items in this channel."`,
      `      - title: "Check channel access & budget"`,
      `        message: "What tools, repositories, and USD budget can you access here?"`,
      `  slash_commands:`,
      `    - command: /openagents`,
      ...(socketMode ? [] : [`      url: ${JSON.stringify(`${origin}/api/webhooks/slack/commands`)}`]),
      `      description: "Inspect channel access, memory, status, model, or reset a thread session"`,
      `      usage_hint: "[access | status | memory | restart | help]"`,
      `      should_escape: false`,
      `oauth_config:`,
      ...(socketMode
        ? []
        : [
            `  redirect_urls:`,
            `    - ${JSON.stringify(`${origin}/api/oauth/slack/callback`)}`
          ]),
      `  scopes:`,
      `    bot:`,
      ...SLACK_BOT_SCOPES.map((s) => `      - ${s}`),
      `settings:`,
      `  event_subscriptions:`,
      ...(socketMode ? [] : [`    request_url: ${JSON.stringify(`${origin}/api/webhooks/slack/events`)}`]),
      `    bot_events:`,
      ...SLACK_BOT_EVENTS.map((e) => `      - ${e}`),
      `  interactivity:`,
      `    is_enabled: true`,
      ...(socketMode
        ? []
        : [`    request_url: ${JSON.stringify(`${origin}/api/webhooks/slack/interactions`)}`]),
      `  org_deploy_enabled: false`,
      `  socket_mode_enabled: ${socketMode ? "true" : "false"}`,
      `  token_rotation_enabled: false`
    ]
    return `${lines.join("\n")}\n`
  }

  return {
    socketModeYaml: toYaml(true),
    socketModeJson: JSON.stringify(makeManifestObject(true), null, 2),
    httpWebhookYaml: toYaml(false),
    httpWebhookJson: JSON.stringify(makeManifestObject(false), null, 2),
    createAppUrl: "https://api.slack.com/apps?new_app=1"
  }
}

// ---- Slack Block Kit Renderers ----

export interface SlackSubgoalItem {
  readonly title: string
  readonly status: "pending" | "in_progress" | "verified_locked"
}

export const renderSlackThreadStatusBlocks = (opts: {
  readonly personaName: string
  readonly status: "running" | "completed" | "stopped" | "error"
  readonly replyText: string
  readonly activeToolSummary?: string | undefined
  readonly subgoals?: ReadonlyArray<SlackSubgoalItem> | undefined
  readonly executionTarget: SlackExecutionTarget
  readonly model: string
  readonly tainted: boolean
  readonly costUsdMicros: number
  readonly sessionId: string
  readonly channelId: string
  readonly threadTs: string
}): { readonly text: string; readonly blocks: ReadonlyArray<Record<string, unknown>> } => {
  const headerBadge =
    opts.status === "running"
      ? `Working…${opts.activeToolSummary ? ` · ${opts.activeToolSummary}` : ""}`
      : opts.status === "stopped"
        ? "Stopped (context preserved — reply in thread to continue)"
        : opts.status === "error"
          ? "Turn encountered an error"
          : "Completed"

  const body =
    opts.replyText.trim().length > 0
      ? opts.replyText.trim().slice(0, 2850)
      : opts.status === "running"
        ? "_Orienting workspace and running Step-0 probes…_"
        : "_Done._"

  const blocks: Array<Record<string, unknown>> = [
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: body
      }
    }
  ]

  if (opts.subgoals && opts.subgoals.length > 0) {
    const checklist = opts.subgoals
      .slice(0, 8)
      .map((s) => {
        const mark =
          s.status === "verified_locked" ? "[x]" : s.status === "in_progress" ? "[>]" : "[ ]"
        return `\`${mark}\` ${s.title}`
      })
      .join("\n")
    blocks.push({
      type: "section",
      text: {
        type: "mrkdwn",
        text: `*Live Checklist*\n${checklist}`
      }
    })
  }

  const targetLabel =
    opts.executionTarget === "self_hosted_agent_q"
      ? `Agent Q Self-Hosted ($0.00)`
      : `Cloud · ${formatUsdFromMicros(opts.costUsdMicros)}`
  const taintBadge = opts.tainted ? " · Tainted (writes require approval)" : ""

  blocks.push({
    type: "context",
    elements: [
      {
        type: "mrkdwn",
        text: `*@${opts.personaName}* · ${headerBadge} · \`${opts.model}\` · ${targetLabel}${taintBadge}`
      }
    ]
  })

  const metaValue = JSON.stringify({
    sessionId: opts.sessionId,
    channelId: opts.channelId,
    threadTs: opts.threadTs
  })

  if (opts.status === "running") {
    blocks.push({
      type: "actions",
      elements: [
        {
          type: "button",
          action_id: "oa_slack_stop",
          style: "danger",
          text: { type: "plain_text", text: "Stop", emoji: false },
          value: metaValue
        }
      ]
    })
  } else {
    blocks.push({
      type: "actions",
      elements: [
        {
          type: "button",
          action_id: "oa_slack_restart",
          text: { type: "plain_text", text: "Reset Thread Session", emoji: false },
          value: metaValue
        }
      ]
    })
  }

  return {
    text: `${opts.personaName}: ${body.slice(0, 280)}`,
    blocks
  }
}

export const renderSlackAccessReportBlocks = (opts: {
  readonly channelName: string
  readonly channelVisibility: SlackChannelVisibility
  readonly personaName: string
  readonly projectId: string
  readonly executionTarget: SlackExecutionTarget
  readonly model: string
  readonly ambientMode: SlackAmbientMode
  readonly ambientWindowMessages: number
  readonly allowPersonalConnectors: boolean
  readonly allowSlackConnectReplies: boolean
  readonly tainted: boolean
  readonly channelSpentMicros: number
  readonly channelCapMicros: number
  readonly teamSpentMicros: number
  readonly teamCapMicros: number
}): { readonly text: string; readonly blocks: ReadonlyArray<Record<string, unknown>> } => {
  const crossChannelRule =
    opts.channelVisibility === "public"
      ? "May read joined public channels; cross-posts restricted to allowlisted public channels."
      : "Strict private confinement — cross-channel posting and public-memory writes are blocked."
  const execDesc =
    opts.executionTarget === "self_hosted_agent_q"
      ? "Self-Hosted Enrolled Agent Q (`$0.00` local inference, zero cloud retention)"
      : "OpenAgents Ephemeral Cloud Sandbox (`world.cloud-boat`, zero stored secrets)"
  const summary = [
    `*Channel Access & Governance — #${opts.channelName}*`,
    `• *Identity & Project:* \`@${opts.personaName}\` -> Project \`${opts.projectId || "default"}\``,
    `• *Execution World:* ${execDesc} · Model \`${opts.model}\``,
    `• *Cross-Channel Rule:* ${crossChannelRule}`,
    `• *Ambient Mode:* \`${opts.ambientMode}\` (window: ${opts.ambientWindowMessages} msgs) · *Personal Connectors:* \`${opts.allowPersonalConnectors ? "allowed" : "disabled"}\``,
    `• *Session Security State:* \`${opts.tainted ? "tainted (external/guest guard active)" : "clean"}\` · *Slack Connect Opt-In:* \`${opts.allowSlackConnectReplies ? "yes" : "no"}\``,
    `• *Monthly USD Spend:* Channel \`${formatUsdFromMicros(opts.channelSpentMicros)} / ${formatUsdFromMicros(opts.channelCapMicros)}\` · Team \`${formatUsdFromMicros(opts.teamSpentMicros)} / ${formatUsdFromMicros(opts.teamCapMicros)}\``
  ].join("\n")

  return {
    text: `Channel Access & Governance for #${opts.channelName}`,
    blocks: [
      {
        type: "section",
        text: { type: "mrkdwn", text: summary }
      }
    ]
  }
}

export const renderSlackBudgetDeclinedBlocks = (opts: {
  readonly scope: "team" | "channel"
  readonly channelId: string
  readonly channelName: string
  readonly spentMicros: number
  readonly capMicros: number
  readonly teamId: string
}): { readonly text: string; readonly blocks: ReadonlyArray<Record<string, unknown>> } => {
  const label = opts.scope === "team" ? "Team monthly" : `#${opts.channelName} monthly`
  const msg =
    `*Monthly USD Spend Cap Reached*\n` +
    `New cloud turns are paused because the *${label}* spend limit (\`${formatUsdFromMicros(opts.spentMicros)} / ${formatUsdFromMicros(opts.capMicros)}\`) has been reached. ` +
    `In-flight tasks were allowed to finish cleanly. You can request a cap increase from a Team Owner or switch this channel to a \`$0.00\` Self-Hosted Agent Q host.`
  return {
    text: `Monthly USD spend cap reached (${formatUsdFromMicros(opts.spentMicros)} / ${formatUsdFromMicros(opts.capMicros)})`,
    blocks: [
      {
        type: "section",
        text: { type: "mrkdwn", text: msg }
      },
      {
        type: "actions",
        elements: [
          {
            type: "button",
            action_id: "oa_slack_request_cap_increase",
            style: "primary",
            text: { type: "plain_text", text: "Request Cap Increase", emoji: false },
            value: JSON.stringify({
              teamId: opts.teamId,
              channelId: opts.channelId,
              channelName: opts.channelName,
              scope: opts.scope,
              capMicros: opts.capMicros
            })
          }
        ]
      }
    ]
  }
}
