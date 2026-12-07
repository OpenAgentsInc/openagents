import { Schema } from "effect"

export const ConversationLifecycleState = Schema.Literals([
  "working",
  "needs_input",
  "failed",
  "idle",
  "done",
  "stopped"
])
export type ConversationLifecycleState = typeof ConversationLifecycleState.Type

export interface ConversationTreeNode {
  readonly id: string
  readonly status: ConversationLifecycleState
  readonly archived?: boolean | undefined
  readonly children?: ReadonlyArray<ConversationTreeNode> | undefined
}

/**
 * Deterministic conversation tree roll-up lattice:
 * `needs_input` > `failed` > `working` > `idle` > (`stopped` if root stopped, else `done`).
 * Archived child conversations are excluded from roll-ups.
 */
export const computeConversationTreeRollup = (
  root: ConversationTreeNode
): ConversationLifecycleState => {
  const seenStates = new Set<ConversationLifecycleState>()
  const visit = (node: ConversationTreeNode, isRoot: boolean): void => {
    if (!isRoot && node.archived) return
    seenStates.add(node.status)
    for (const child of node.children ?? []) {
      visit(child, false)
    }
  }
  visit(root, true)

  if (seenStates.has("needs_input")) return "needs_input"
  if (seenStates.has("failed")) return "failed"
  if (seenStates.has("working")) return "working"
  if (seenStates.has("idle")) return "idle"
  return root.status === "stopped" ? "stopped" : "done"
}

export const resolveConversationConfigValue = (
  key: string,
  layers: {
    readonly explicitRequest?: Readonly<Record<string, string | undefined>> | undefined
    readonly spaceConfig?: Readonly<Record<string, string | undefined>> | undefined
    readonly channelConfig?: Readonly<Record<string, string | undefined>> | undefined
    readonly workspaceDefaults?: Readonly<Record<string, string | undefined>> | undefined
  }
): string | undefined =>
  layers.explicitRequest?.[key] ??
  layers.spaceConfig?.[key] ??
  layers.channelConfig?.[key] ??
  layers.workspaceDefaults?.[key]

const transformOutsideMarkdownCode = (
  raw: string,
  fn: (proseSegment: string) => string
): string => {
  const parts = raw.split(/(```[\s\S]*?```|`[^`]*`)/g)
  return parts
    .map((seg, idx) => (idx % 2 === 1 ? seg : fn(seg)))
    .join("")
}

export interface LinkedProviderIdentity {
  readonly slackUserId: string
  readonly displayName: string
  readonly providerHandles: Readonly<Record<string, string>> // e.g. { github: "octocat", linear: "alice" }
}

/**
 * Rewrites Slack `<@U123>` / `<@U123|name>` syntax in tool arguments into `@providerHandle`
 * (or displayName if unlinked), leaving Markdown code blocks and inline code untouched.
 */
export const rewriteOutboundSlackMentions = (
  text: string,
  provider: string,
  identitiesBySlackId: ReadonlyMap<string, LinkedProviderIdentity>
): string =>
  transformOutsideMarkdownCode(text, (segment) =>
    segment.replace(/<@([A-Z0-9_]+)(?:\|([^>]+))?>/g, (_m, uid: string, fallbackLabel?: string) => {
      const linked = identitiesBySlackId.get(uid)
      if (!linked) {
        return fallbackLabel ? fallbackLabel : uid
      }
      const handle = linked.providerHandles[provider.toLowerCase()]
      return handle ? `@${handle}` : linked.displayName
    })
  )

/**
 * Rewrites provider `@login` into `<@U123>` when linked, expands bare `#123` into
 * `owner/repo#123` using the nearest preceding repository reference or `defaultRepo`,
 * and links Sentry short IDs (`PROJ-3ZK`) when `sentryOrg` + `sentryProject` are set.
 */
export const rewriteInboundReferencesForSlack = (
  text: string,
  opts: {
    readonly defaultGithubOrg?: string | undefined
    readonly defaultGithubRepo?: string | undefined
    readonly sentryOrg?: string | undefined
    readonly sentryProject?: string | undefined
    readonly slackIdByGithubHandle?: ReadonlyMap<string, string> | undefined
  }
): string =>
  transformOutsideMarkdownCode(text, (segment) => {
    let out = segment

    // 1. Expand bare #123 using last named owner/repo before it, else defaultGithubRepo
    const repoMentionRe = /\b([a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+)(?:#\d+)?\b/g
    const repoPositions: Array<{ index: number; repo: string }> = []
    let rm: RegExpExecArray | null
    while ((rm = repoMentionRe.exec(out)) !== null) {
      repoPositions.push({ index: rm.index, repo: rm[1]! })
    }

    out = out.replace(/(^|[^a-zA-Z0-9_/-])#(\d+)\b/g, (full, prefix: string, num: string, offset: number) => {
      let chosenRepo = opts.defaultGithubRepo?.trim()
      for (const rp of repoPositions) {
        if (rp.index < offset) {
          chosenRepo = rp.repo
        }
      }
      if (!chosenRepo) return full
      return `${prefix}<https://github.com/${chosenRepo}/issues/${num}|${chosenRepo}#${num}>`
    })

    // 2. Rewrite @githubLogin -> <@U123> when linked
    if (opts.slackIdByGithubHandle && opts.slackIdByGithubHandle.size > 0) {
      out = out.replace(/(^|[^a-zA-Z0-9_/-])@([a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?)\b/g, (full, prefix: string, login: string) => {
        const slackId = opts.slackIdByGithubHandle!.get(login.toLowerCase())
        if (!slackId) return full
        return `${prefix}<@${slackId}>`
      })
    }

    // 3. Link Sentry short IDs (e.g. JUNIOR-3ZK) when sentryOrg + sentryProject are configured
    if (opts.sentryOrg && opts.sentryProject) {
      const projPrefix = opts.sentryProject.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "")
      if (projPrefix.length > 0) {
        const sentryRe = new RegExp(`\\b(${projPrefix}-[A-Z0-9]{2,8})\\b`, "g")
        out = out.replace(
          sentryRe,
          `<https://${opts.sentryOrg}.sentry.io/issues/?query=$1|$1>`
        )
      }
    }

    return out
  })

export interface CuratedSlackProviderManifest {
  readonly pluginName: string
  readonly displayName: string
  readonly category: "engineering" | "observability" | "analytics" | "knowledge" | "media" | "ops"
  readonly authModel: "github_app" | "mcp_oauth" | "mcp_oauth_cimd" | "host_api_key" | "service_account_only" | "none"
  readonly readOnlyByDefault: boolean
  readonly domains: ReadonlyArray<string>
  readonly configKeys: ReadonlyArray<string>
  readonly bundledSkills: ReadonlyArray<string>
  readonly skipReviewTools: ReadonlyArray<string>
  readonly allowedTools?: ReadonlyArray<string> | undefined
  readonly summary: string
}

export const AMPLITUDE_READONLY_MCP_TOOLS: ReadonlyArray<string> = [
  "search",
  "get_from_url",
  "get_context",
  "get_project_context",
  "get_workspace_context",
  "get_charts",
  "get_dashboard",
  "get_cohorts",
  "get_experiments",
  "get_users",
  "get_flags",
  "get_deployments",
  "get_agent_results",
  "get_events",
  "get_properties",
  "get_custom_or_labeled_events",
  "get_transformations",
  "get_group_types",
  "get_session_replays",
  "list_session_replays",
  "get_session_replay_events",
  "query_chart",
  "query_charts",
  "query_amplitude_data",
  "query_experiment",
  "get_cohort_sync_destinations",
  "get_cohort_syncs",
  "get_cohort_sync_history",
  "get_branches",
  "list_guides_surveys",
  "get_guide_or_survey",
  "get_feedback_insights",
  "get_feedback_comments",
  "get_feedback_mentions",
  "get_feedback_sources",
  "get_feedback_trends",
  "query_agent_analytics_metrics",
  "query_agent_analytics_sessions",
  "query_agent_analytics_spans",
  "get_agent_analytics_conversation",
  "search_agent_analytics_conversations",
  "get_agent_analytics_schema"
]

export const SLACK_CURATED_PROVIDER_CATALOG: ReadonlyArray<CuratedSlackProviderManifest> = [
  {
    pluginName: "github",
    displayName: "GitHub",
    category: "engineering",
    authModel: "github_app",
    readOnlyByDefault: false,
    domains: ["api.github.com", "github.com"],
    configKeys: ["github.org", "github.repo"],
    bundledSkills: ["github-code"],
    skipReviewTools: ["github_getIssue", "github_getPullRequest", "github_getDeployment"],
    summary: "Repository, issue, draft PR, stack restack, workflow dispatch, and auto-watch workflows via GitHub App."
  },
  {
    pluginName: "sentry",
    displayName: "Sentry",
    category: "observability",
    authModel: "mcp_oauth",
    readOnlyByDefault: false,
    domains: ["sentry.io", "*.sentry.io"],
    configKeys: ["sentry.org", "sentry.project"],
    bundledSkills: ["sentry-triage"],
    skipReviewTools: ["sentry_getIssue", "sentry_searchEvents"],
    summary: "Issue, span/trace Explore queries, org read token for crons, and signed issue/metric-alert webhooks."
  },
  {
    pluginName: "linear",
    displayName: "Linear",
    category: "engineering",
    authModel: "mcp_oauth",
    readOnlyByDefault: false,
    domains: ["mcp.linear.app", "api.linear.app"],
    configKeys: ["linear.team", "linear.project"],
    bundledSkills: ["linear-triage"],
    skipReviewTools: ["get_issue", "list_issues", "list_teams"],
    summary: "Issue lookup, triage, creation with requester attribution, optional shared service account, and team webhooks."
  },
  {
    pluginName: "notion",
    displayName: "Notion",
    category: "knowledge",
    authModel: "mcp_oauth",
    readOnlyByDefault: true,
    domains: ["mcp.notion.com"],
    configKeys: [],
    bundledSkills: ["notion-search"],
    skipReviewTools: ["notion-search", "notion-fetch", "notion-query-data-sources"],
    summary: "Page/database search, summarization, gated writes, viewer-authorized link cards, and optional service account."
  },
  {
    pluginName: "datadog",
    displayName: "Datadog",
    category: "observability",
    authModel: "host_api_key",
    readOnlyByDefault: true,
    domains: [
      "api.datadoghq.com",
      "us3.datadoghq.com",
      "us5.datadoghq.com",
      "datadoghq.eu",
      "ap1.datadoghq.com",
      "ap2.datadoghq.com",
      "ddog-gov.com"
    ],
    configKeys: ["datadog.env", "datadog.service"],
    bundledSkills: ["datadog-pup-readonly"],
    skipReviewTools: ["datadog_query"],
    summary: "Strictly read-only Pup CLI (`pup --read-only --agent`) across logs, APM spans, metrics, monitors, and RUM."
  },
  {
    pluginName: "pagerduty",
    displayName: "PagerDuty",
    category: "ops",
    authModel: "host_api_key",
    readOnlyByDefault: true,
    domains: ["api.pagerduty.com", "api.eu.pagerduty.com"],
    configKeys: [],
    bundledSkills: ["pagerduty-oncall"],
    skipReviewTools: ["pagerduty_oncall"],
    summary: "Read-only on-call responder lookup, next rotation handoff times, escalation paths, and open incidents."
  },
  {
    pluginName: "cloudflare",
    displayName: "Cloudflare",
    category: "ops",
    authModel: "mcp_oauth",
    readOnlyByDefault: true,
    domains: ["mcp.cloudflare.com"],
    configKeys: ["cloudflare.account.id", "cloudflare.zone.id", "cloudflare.worker.name"],
    bundledSkills: ["cloudflare-workers"],
    skipReviewTools: ["workers_list", "dns_list", "logs_query"],
    summary: "Workers errors/CPU, build logs, DNS inspection, load-balancer health, Zero Trust tunnels, and gated rollbacks."
  },
  {
    pluginName: "vercel",
    displayName: "Vercel",
    category: "engineering",
    authModel: "host_api_key",
    readOnlyByDefault: false,
    domains: ["api.vercel.com"],
    configKeys: ["vercel.project", "vercel.team"],
    bundledSkills: ["vercel-deployments"],
    skipReviewTools: ["vercel_deploymentInspect", "vercel_aliasInspect"],
    summary: "Runtime/build log inspection, preview-by-default deployments, alias inspection, and signed deployment watches."
  },
  {
    pluginName: "amplitude",
    displayName: "Amplitude",
    category: "analytics",
    authModel: "mcp_oauth",
    readOnlyByDefault: true,
    domains: ["mcp.amplitude.com", "mcp.eu.amplitude.com"],
    configKeys: [],
    bundledSkills: ["amplitude-analytics"],
    skipReviewTools: AMPLITUDE_READONLY_MCP_TOOLS,
    allowedTools: AMPLITUDE_READONLY_MCP_TOOLS,
    summary: "Fixed 42-tool read-only analytics allowlist (DAU/WAU/MAU, funnels, retention, experiments, session replay)."
  },
  {
    pluginName: "hex",
    displayName: "Hex",
    category: "analytics",
    authModel: "mcp_oauth",
    readOnlyByDefault: true,
    domains: ["app.hex.tech", "eu.hex.tech", "hc.hex.tech"],
    configKeys: [],
    bundledSkills: ["hex"],
    skipReviewTools: [
      "create_thread",
      "get_thread",
      "continue_thread",
      "search_projects",
      "get_me",
      "get_project",
      "list_cells",
      "get_cell",
      "get_cell_image",
      "get_cell_output",
      "get_run",
      "list_data_connections"
    ],
    summary: "Read-only data-warehouse SQL & natural-language analytical threads across US, EU, and HIPAA Hex instances."
  },
  {
    pluginName: "figma",
    displayName: "Figma",
    category: "knowledge",
    authModel: "host_api_key",
    readOnlyByDefault: true,
    domains: ["api.figma.com"],
    configKeys: [],
    bundledSkills: ["figma-inspect"],
    skipReviewTools: ["figma_getFrame"],
    summary: "Read-only Figma REST frame layout, spacing, color, typography, variables, comments, and PNG rendering."
  },
  {
    pluginName: "excalidraw",
    displayName: "Excalidraw",
    category: "knowledge",
    authModel: "mcp_oauth_cimd",
    readOnlyByDefault: false,
    domains: ["api.excalidraw.com"],
    configKeys: [],
    bundledSkills: ["excalidraw-diagram"],
    skipReviewTools: ["read_scene", "list_scenes", "screenshot_scene"],
    summary: "Editable architecture diagrams, charts, sticky boards, and slides via zero-secret OAuth 2.1 CIMD."
  },
  {
    pluginName: "agent-browser",
    displayName: "Agent Browser & Visual QA",
    category: "engineering",
    authModel: "none",
    readOnlyByDefault: true,
    domains: [],
    configKeys: [],
    bundledSkills: ["agent-browser", "visual-web-qa", "demo-video"],
    skipReviewTools: [],
    summary: "Isolated sandbox browser interaction (`$agent-browser`), evidence-driven `$visual-web-qa`, and `$demo-video` walkthroughs."
  },
  {
    pluginName: "tts",
    displayName: "Voice Narration (TTS)",
    category: "media",
    authModel: "host_api_key",
    readOnlyByDefault: true,
    domains: ["ai-gateway.vercel.sh"],
    configKeys: [],
    bundledSkills: ["tts"],
    skipReviewTools: [],
    summary: "WAV speech synthesis (`1-5000` chars, character or plain incident delivery) with WAV integrity verification."
  },
  {
    pluginName: "vimeo",
    displayName: "Vimeo Private Embeds",
    category: "media",
    authModel: "service_account_only",
    readOnlyByDefault: false,
    domains: ["api.vimeo.com"],
    configKeys: [],
    bundledSkills: ["vimeo-upload"],
    skipReviewTools: ["vimeo_status", "vimeo_listFolder", "vimeo_listFolders"],
    summary: "Admin service-account upload (`<= 200 MB`) with mandatory non-public privacy and `embedDomains` lock."
  },
  {
    pluginName: "restream",
    displayName: "Restream",
    category: "media",
    authModel: "mcp_oauth",
    readOnlyByDefault: false,
    domains: ["mcp.restream.io"],
    configKeys: [],
    bundledSkills: ["restream-events"],
    skipReviewTools: ["list_events", "get_chat_analytics", "list_recordings"],
    summary: "Live/upcoming stream health, chat exports, viewer analytics, and recordings (stream keys never exposed)."
  },
  {
    pluginName: "xdotcom",
    displayName: "X (Read-Only)",
    category: "analytics",
    authModel: "host_api_key",
    readOnlyByDefault: true,
    domains: ["api.x.com"],
    configKeys: [],
    bundledSkills: ["x-search"],
    skipReviewTools: ["x_searchRecent"],
    summary: "App-only read-only X API v2 search, post/reply inspection, and volume counts with minimum page-size guard."
  },
  {
    pluginName: "maintenance",
    displayName: "Self-Update & Maintenance",
    category: "ops",
    authModel: "none",
    readOnlyByDefault: false,
    domains: [],
    configKeys: [],
    bundledSkills: ["self-update"],
    skipReviewTools: [],
    summary: "Explicit `$self-update` maintainer workflow (`disableModelInvocation: true`) opening verified upgrade PRs."
  }
]
