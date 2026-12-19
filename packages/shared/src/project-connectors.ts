import { Schema } from "effect"

export const ProjectMcpAuthMode = Schema.Literals(["oauth", "bearer", "none"])
export type ProjectMcpAuthMode = typeof ProjectMcpAuthMode.Type

export interface ConnectorCatalogEntry {
  readonly slug: string
  readonly name: string
  readonly provider: string
  readonly category: string
  readonly description: string
  readonly icon: string
  readonly defaultMcpUrl?: string | undefined
  readonly defaultAuthMode?: ProjectMcpAuthMode | undefined
  readonly defaultScopes?: ReadonlyArray<string> | undefined
}

export const ProjectMcpConnectorSummary = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  url: Schema.String,
  enabled: Schema.Boolean,
  authMode: ProjectMcpAuthMode,
  hasToken: Schema.Boolean,
  hasBearerToken: Schema.optional(Schema.Boolean),
  hasOAuthToken: Schema.optional(Schema.Boolean),
  hasRefreshToken: Schema.optional(Schema.Boolean),
  protocolPreference: Schema.optional(Schema.String),
  scopes: Schema.optional(Schema.Array(Schema.String)),
  updatedAtMs: Schema.optional(Schema.Number)
})
export type ProjectMcpConnectorSummary = typeof ProjectMcpConnectorSummary.Type

export const ProjectMcpToolSummary = Schema.Struct({
  connectorId: Schema.String,
  connectorName: Schema.String,
  qualifiedName: Schema.String,
  name: Schema.String,
  description: Schema.optional(Schema.String),
  protocolVersion: Schema.optional(Schema.String)
})
export type ProjectMcpToolSummary = typeof ProjectMcpToolSummary.Type

export const ProjectMcpAuthChallenge = Schema.Struct({
  connectorId: Schema.String,
  connectorName: Schema.String,
  authorizeUrl: Schema.String,
  reason: Schema.String
})
export type ProjectMcpAuthChallenge = typeof ProjectMcpAuthChallenge.Type

export const CONNECTOR_CATEGORIES = [
  "All",
  "Engineering",
  "Logs & errors",
  "Tickets & tasks",
  "Databases",
  "Payments & billing",
  "Designs & media",
  "Communication",
  "Docs & notes"
] as const

export const CONNECTOR_CATALOG: ReadonlyArray<ConnectorCatalogEntry> = [
  {
    slug: "google-drive",
    name: "Google Drive",
    provider: "Google",
    category: "Docs & notes",
    description:
      "Mount a Google Drive folder (My Drive or Shared Drive) with read-write MCP tools and bidirectional Project Library sync.",
    icon: "folder",
    defaultAuthMode: "oauth",
    defaultScopes: ["https://www.googleapis.com/auth/drive", "openid", "email"]
  },
  {
    slug: "sentry",
    name: "Sentry",
    provider: "Sentry.io",
    category: "Logs & errors",
    description: "Search, query, and debug errors, Core Web Vitals, and performance regressions.",
    icon: "activity",
    defaultMcpUrl: "https://mcp.sentry.dev/mcp",
    defaultAuthMode: "oauth"
  },
  {
    slug: "github",
    name: "GitHub",
    provider: "GitHub",
    category: "Engineering",
    description: "Inspect pull requests, CI checks, review comments, issues, and repository metadata.",
    icon: "git-branch",
    defaultMcpUrl: "https://api.githubcopilot.com/mcp/",
    defaultAuthMode: "oauth"
  },
  {
    slug: "linear",
    name: "Linear",
    provider: "Linear",
    category: "Tickets & tasks",
    description: "Sync issues, project milestones, triage queues, and status updates automatically.",
    icon: "layers",
    defaultMcpUrl: "https://mcp.linear.app/mcp",
    defaultAuthMode: "oauth"
  },
  {
    slug: "stripe",
    name: "Stripe",
    provider: "Stripe",
    category: "Payments & billing",
    description: "Replay signed test-mode webhooks, inspect payment intents, and audit checkout retries.",
    icon: "zap",
    defaultMcpUrl: "https://mcp.stripe.com",
    defaultAuthMode: "oauth"
  },
  {
    slug: "vercel",
    name: "Vercel",
    provider: "Vercel",
    category: "Engineering",
    description: "Inspect production deployments, build logs, preview URLs, and runtime metrics.",
    icon: "cloud",
    defaultMcpUrl: "https://mcp.vercel.com",
    defaultAuthMode: "oauth"
  },
  {
    slug: "posthog",
    name: "PostHog",
    provider: "PostHog",
    category: "Logs & errors",
    description: "Query product analytics, conversion funnels, experiments, and feature flags.",
    icon: "bar-chart-2",
    defaultMcpUrl: "https://mcp.posthog.com/mcp",
    defaultAuthMode: "oauth"
  },
  {
    slug: "datadog",
    name: "Datadog",
    provider: "Datadog",
    category: "Logs & errors",
    description: "Query APM traces, latency percentiles, infrastructure monitors, and service logs.",
    icon: "activity",
    defaultAuthMode: "oauth"
  },
  {
    slug: "convex",
    name: "Convex",
    provider: "Convex",
    category: "Databases",
    description: "Inspect live reactive tables, schema indexes, function logs, and cron health.",
    icon: "database",
    defaultAuthMode: "bearer"
  },
  {
    slug: "postgres",
    name: "PostgreSQL",
    provider: "PostgreSQL",
    category: "Databases",
    description: "Run read-only analytical queries, inspect table schemas, and verify migrations.",
    icon: "database",
    defaultAuthMode: "bearer"
  },
  {
    slug: "figma",
    name: "Figma",
    provider: "Figma",
    category: "Designs & media",
    description: "Read design specs, component tokens, and frame screenshots directly into threads.",
    icon: "palette",
    defaultMcpUrl: "https://mcp.figma.com/mcp",
    defaultAuthMode: "oauth"
  },
  {
    slug: "slack",
    name: "Slack",
    provider: "Slack",
    category: "Communication",
    description: "Read support pings, monitor incident channels, and post routine summary updates.",
    icon: "message-square",
    defaultAuthMode: "oauth"
  },
  {
    slug: "notion",
    name: "Notion",
    provider: "Notion",
    category: "Docs & notes",
    description: "Read product specs, runbooks, and team wikis into project context and Library.",
    icon: "file-text",
    defaultMcpUrl: "https://mcp.notion.com/mcp",
    defaultAuthMode: "oauth"
  },
  {
    slug: "health-vietnam",
    name: "Health Vietnam",
    provider: "Health Vietnam",
    category: "Docs & notes",
    description:
      "Search evidence-based multilingual health guides, medical knowledge graphs, and 16 clinical & WHO Asia-Pacific calculators via read-only zero-auth MCP (educational reference only; do not send PHI).",
    icon: "file-text",
    defaultMcpUrl: "https://healthvietnam.com/mcp",
    defaultAuthMode: "none"
  },
  {
    slug: "cloudflare",
    name: "Cloudflare",
    provider: "Cloudflare",
    category: "Engineering",
    description: "Inspect Workers logs, cache headers, DNS records, and edge performance metrics.",
    icon: "globe",
    defaultMcpUrl: "https://docs.mcp.cloudflare.com/mcp",
    defaultAuthMode: "oauth"
  },
  {
    slug: "jira",
    name: "Jira",
    provider: "Atlassian",
    category: "Tickets & tasks",
    description: "Read sprint boards, link pull requests to tickets, and update issue transitions.",
    icon: "check-square",
    defaultMcpUrl: "https://mcp.atlassian.com/v1/mcp",
    defaultAuthMode: "oauth"
  },
  {
    slug: "pagerduty",
    name: "PagerDuty",
    provider: "PagerDuty",
    category: "Logs & errors",
    description: "Track active incidents, on-call schedules, and automated post-mortem triggers.",
    icon: "bell",
    defaultAuthMode: "oauth"
  },
  {
    slug: "custom-mcp",
    name: "Custom MCP Server",
    provider: "OpenAgents",
    category: "Engineering",
    description: "Connect any remote Model Context Protocol (MCP) endpoint with scoped project credentials.",
    icon: "plug",
    defaultAuthMode: "oauth"
  }
]

export const findConnectorCatalogEntry = (slug: string): ConnectorCatalogEntry | undefined =>
  CONNECTOR_CATALOG.find((c) => c.slug === slug)

export const mcpConnectorHasToken = (connector: ProjectMcpConnectorSummary): boolean =>
  connector.hasToken || connector.hasBearerToken === true || connector.hasOAuthToken === true

/**
 * Normalizes a gateway connector response (supporting either `hasToken` or
 * `McpConnectorPublicView`'s `hasBearerToken` / `hasOAuthToken`) into a
 * `ProjectMcpConnectorSummary`.
 */
export const normalizeProjectMcpConnectorSummary = (raw: {
  readonly id: string
  readonly name: string
  readonly url: string
  readonly enabled: boolean
  readonly authMode: ProjectMcpAuthMode
  readonly hasToken?: boolean | undefined
  readonly hasBearerToken?: boolean | undefined
  readonly hasOAuthToken?: boolean | undefined
  readonly hasRefreshToken?: boolean | undefined
  readonly protocolPreference?: string | undefined
  readonly scopes?: ReadonlyArray<string> | undefined
  readonly updatedAtMs?: number | undefined
}): ProjectMcpConnectorSummary => ({
  id: raw.id,
  name: raw.name,
  url: raw.url,
  enabled: raw.enabled,
  authMode: raw.authMode,
  hasToken: Boolean(raw.hasToken ?? (raw.hasBearerToken || raw.hasOAuthToken)),
  ...(raw.hasBearerToken !== undefined ? { hasBearerToken: raw.hasBearerToken } : {}),
  ...(raw.hasOAuthToken !== undefined ? { hasOAuthToken: raw.hasOAuthToken } : {}),
  ...(raw.hasRefreshToken !== undefined ? { hasRefreshToken: raw.hasRefreshToken } : {}),
  ...(raw.protocolPreference !== undefined ? { protocolPreference: raw.protocolPreference } : {}),
  ...(raw.scopes !== undefined ? { scopes: [...raw.scopes] } : {}),
  ...(raw.updatedAtMs !== undefined ? { updatedAtMs: raw.updatedAtMs } : {})
})

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"])

/**
 * Validates a remote MCP server URL client-side to match the MCP 2026-07-28 HTTPS policy:
 * HTTPS is required for all non-loopback hosts; `http://localhost` (and loopback) is permitted
 * for local development.
 */
export const validateMcpEndpointUrl = (
  raw: string
): { readonly ok: true; readonly url: string } | { readonly ok: false; readonly error: string } => {
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    return { ok: false, error: "MCP endpoint URL is required." }
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, error: "Enter a valid MCP endpoint URL starting with https://." }
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: "MCP endpoint URL must not include embedded credentials." }
  }
  if (parsed.hash) {
    return { ok: false, error: "MCP endpoint URL must not include a URL fragment (#)." }
  }
  const hostname = parsed.hostname.toLowerCase()
  const isLoopback = LOOPBACK_HOSTS.has(hostname) || hostname.endsWith(".localhost")
  if (parsed.protocol === "https:") {
    return { ok: true, url: parsed.toString() }
  }
  if (parsed.protocol === "http:" && isLoopback) {
    return { ok: true, url: parsed.toString() }
  }
  return {
    ok: false,
    error: "MCP endpoint URL must use https:// (or http://localhost for local development)."
  }
}

export type ConnectorRuntimeState = "live_connected" | "configured_metadata" | "disconnected"

export interface ConnectorRuntimeCandidate {
  readonly enabled: boolean
  readonly liveToolsMounted?: boolean | undefined
}

/**
 * A Project Connector may only be advertised to an agent runtime when it is both enabled
 * and backed by live mounted MCP tools (preventing phantom-tool hallucinations; #9).
 */
export const connectorHasLiveRuntime = (connector: ConnectorRuntimeCandidate): boolean =>
  connector.enabled && connector.liveToolsMounted === true

export const resolveConnectorRuntimeState = (
  connector: ConnectorRuntimeCandidate
): ConnectorRuntimeState => {
  if (!connector.enabled) return "disconnected"
  return connector.liveToolsMounted === true ? "live_connected" : "configured_metadata"
}

export const filterLiveMountedConnectors = <T extends ConnectorRuntimeCandidate>(
  connectors: ReadonlyArray<T>
): ReadonlyArray<T> => connectors.filter(connectorHasLiveRuntime)
