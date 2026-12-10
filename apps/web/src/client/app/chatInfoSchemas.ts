import { Schema } from "effect"

export const AppMcpConnectorInfo = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  displayName: Schema.optional(Schema.String),
  catalogId: Schema.optional(Schema.String),
  url: Schema.optional(Schema.String),
  transport: Schema.optional(Schema.String),
  enabled: Schema.Boolean,
  hasAccessToken: Schema.optional(Schema.Boolean),
  needsAuth: Schema.optional(Schema.Boolean)
})
export type AppMcpConnectorInfo = typeof AppMcpConnectorInfo.Type

const KNOWN_OAUTH_MCP_IDS = new Set([
  "linear",
  "github",
  "sentry",
  "notion",
  "figma",
  "openagents"
])

const KNOWN_OAUTH_MCP_URL_PREFIXES = [
  "https://mcp.linear.app/",
  "https://api.githubcopilot.com/mcp",
  "https://mcp.sentry.dev/",
  "https://mcp.notion.com/",
  "https://mcp.figma.com/",
  "https://openagents.com/mcp"
]

const inferConnectorNeedsAuth = (rec: Record<string, unknown>, hasAccessToken: boolean): boolean => {
  if (typeof rec["needsAuth"] === "boolean") return rec["needsAuth"]
  if (rec["signInRequired"] === true) return true
  const transport = typeof rec["transport"] === "string" ? rec["transport"].trim().toLowerCase() : ""
  if (transport === "stdio") return false
  if (hasAccessToken) return false
  if (Array.isArray(rec["secretHeaderKeys"])) {
    const hasSecretAuth = rec["secretHeaderKeys"].some(
      (k) => typeof k === "string" && k.trim().toLowerCase() === "authorization"
    )
    if (hasSecretAuth) return false
  }
  if (rec["headers"] && typeof rec["headers"] === "object" && !Array.isArray(rec["headers"])) {
    const hasHeaderAuth = Object.entries(rec["headers"] as Record<string, unknown>).some(
      ([k, v]) => k.trim().toLowerCase() === "authorization" && typeof v === "string" && v.trim().length > 0
    )
    if (hasHeaderAuth) return false
  }
  if (rec["oauth"] !== undefined && rec["oauth"] !== null) return true
  const catalogId = typeof rec["catalogId"] === "string" ? rec["catalogId"].trim().toLowerCase() : ""
  const name = typeof rec["name"] === "string" ? rec["name"].trim().toLowerCase() : ""
  if (KNOWN_OAUTH_MCP_IDS.has(catalogId) || KNOWN_OAUTH_MCP_IDS.has(name)) return true
  const url = typeof rec["url"] === "string" ? rec["url"].trim().toLowerCase() : ""
  if (url && KNOWN_OAUTH_MCP_URL_PREFIXES.some((prefix) => url.startsWith(prefix))) return true
  return false
}

export const parseAppMcpConnectors = (raw: unknown): ReadonlyArray<AppMcpConnectorInfo> => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return []
  const servers = (raw as Record<string, unknown>)["servers"]
  if (!Array.isArray(servers)) return []
  const out: Array<AppMcpConnectorInfo> = []
  for (const entry of servers) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) continue
    const rec = entry as Record<string, unknown>
    const id = typeof rec["id"] === "string" ? rec["id"].trim() : ""
    const name = typeof rec["name"] === "string" ? rec["name"].trim() : id
    if (!id) continue
    const displayName =
      typeof rec["displayName"] === "string" && rec["displayName"].trim().length > 0
        ? rec["displayName"].trim()
        : undefined
    const catalogId =
      typeof rec["catalogId"] === "string" && rec["catalogId"].trim().length > 0
        ? rec["catalogId"].trim()
        : undefined
    const url =
      typeof rec["url"] === "string" && rec["url"].trim().length > 0
        ? rec["url"].trim()
        : undefined
    const transport =
      typeof rec["transport"] === "string" && rec["transport"].trim().length > 0
        ? rec["transport"].trim()
        : undefined
    const hasAccessToken = rec["hasAccessToken"] === true
    const needsAuth = inferConnectorNeedsAuth(rec, hasAccessToken)
    out.push({
      id,
      name: name || id,
      ...(displayName !== undefined ? { displayName } : {}),
      ...(catalogId !== undefined ? { catalogId } : {}),
      ...(url !== undefined ? { url } : {}),
      ...(transport !== undefined ? { transport } : {}),
      enabled: rec["enabled"] !== false,
      hasAccessToken,
      needsAuth
    })
  }
  return out
}

export const AppChatInfoDiffFile = Schema.Struct({
  path: Schema.String,
  additions: Schema.Number,
  deletions: Schema.Number,
  patch: Schema.NullOr(Schema.String)
})
export type AppChatInfoDiffFile = typeof AppChatInfoDiffFile.Type

export const AppChatInfoPreview = Schema.Struct({
  path: Schema.String,
  name: Schema.String,
  mode: Schema.Literals(["diff", "file"]),
  loading: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  additions: Schema.optional(Schema.Number),
  deletions: Schema.optional(Schema.Number),
  patch: Schema.NullOr(Schema.String),
  content: Schema.NullOr(Schema.String),
  truncated: Schema.Boolean
})
export type AppChatInfoPreview = typeof AppChatInfoPreview.Type
