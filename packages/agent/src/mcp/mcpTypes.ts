// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 types & recommended catalog for centralized local MCP manager & diff comments #14345 / #14780).
import type * as Schema from "effect/Schema"

export type ManagedMcpTransportKind = "stdio" | "http" | "sse"

export interface RecommendedMcpCatalogEntry {
  readonly catalogId: string
  readonly name: string
  readonly displayName: string
  readonly description: string
  readonly transport: ManagedMcpTransportKind
  readonly command?: string | undefined
  readonly args?: ReadonlyArray<string> | undefined
  readonly url?: string | undefined
  readonly supportsOAuth: boolean
  readonly oauthScopes?: ReadonlyArray<string> | undefined
}

export const RECOMMENDED_LOCAL_MCP_CATALOG: ReadonlyArray<RecommendedMcpCatalogEntry> = [
  {
    catalogId: "openagents",
    name: "openagents",
    displayName: "OpenAgents Cloud",
    description: "Team Docs, projects, memory, and cloud control-plane tools.",
    transport: "http",
    url: "https://openagents.com/mcp/gateway",
    supportsOAuth: true,
    oauthScopes: ["mcp:read", "mcp:write"]
  },
  {
    catalogId: "github",
    name: "github",
    displayName: "GitHub",
    description: "Pull requests, issues, code search, and repository workflows.",
    transport: "http",
    url: "https://api.githubcopilot.com/mcp/",
    supportsOAuth: true,
    oauthScopes: ["repo", "read:org"]
  },
  {
    catalogId: "linear",
    name: "linear",
    displayName: "Linear",
    description: "Issues, cycles, projects, and engineering triage.",
    transport: "http",
    url: "https://mcp.linear.app/mcp",
    supportsOAuth: true,
    oauthScopes: ["read", "write"]
  },
  {
    catalogId: "sentry",
    name: "sentry",
    displayName: "Sentry",
    description: "Production stack traces, error groups, and release health.",
    transport: "http",
    url: "https://mcp.sentry.dev/mcp",
    supportsOAuth: true,
    oauthScopes: ["org:read", "project:read", "event:read"]
  },
  {
    catalogId: "notion",
    name: "notion",
    displayName: "Notion",
    description: "Workspace docs, specs, and knowledge bases.",
    transport: "http",
    url: "https://mcp.notion.com/mcp",
    supportsOAuth: true
  },
  {
    catalogId: "figma",
    name: "figma",
    displayName: "Figma",
    description: "Design inspection, layout tokens, and Code Connect mapping.",
    transport: "http",
    url: "https://mcp.figma.com/mcp",
    supportsOAuth: true
  },
  {
    catalogId: "context7",
    name: "context7",
    displayName: "Context7 Docs",
    description: "Up-to-date library & framework reference documentation.",
    transport: "http",
    url: "https://mcp.context7.com/mcp",
    supportsOAuth: false
  },
  {
    catalogId: "playwright",
    name: "playwright",
    displayName: "Playwright",
    description: "Headless browser automation and accessibility snapshots.",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@playwright/mcp@latest", "--headless"],
    supportsOAuth: false
  }
]

export interface ManagedMcpOAuthMetadata {
  readonly issuer?: string | undefined
  readonly authorizationEndpoint?: string | undefined
  readonly tokenEndpoint?: string | undefined
  readonly registrationEndpoint?: string | undefined
  readonly redirectUri?: string | undefined
  readonly resourceUri?: string | undefined
  readonly clientId?: string | undefined
  readonly hasClientSecret?: boolean | undefined
  readonly scopes?: ReadonlyArray<string> | undefined
  readonly organizationId?: string | null | undefined
  readonly userId?: string | null | undefined
  readonly connectedAtMs?: number | null | undefined
  readonly expiresAtMs?: number | null | undefined
}

export interface ManagedMcpServerRecord {
  readonly id: string
  readonly name: string
  readonly displayName: string
  readonly transport: ManagedMcpTransportKind
  readonly command?: string | undefined
  readonly args?: ReadonlyArray<string> | undefined
  readonly url?: string | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly env?: Readonly<Record<string, string>> | undefined
  readonly enabled: boolean
  readonly catalogId?: string | undefined
  readonly oauth?: ManagedMcpOAuthMetadata | undefined
  readonly hasAccessToken: boolean
  readonly signInRequired?: boolean | undefined
  readonly secretHeaderKeys?: ReadonlyArray<string> | undefined
  readonly secretEnvKeys?: ReadonlyArray<string> | undefined
  readonly createdAtMs: number
  readonly updatedAtMs: number
}

/**
 * Returns `true` when a managed remote MCP server requires OAuth or bearer
 * authentication that is not yet configured (or has been flagged as expired).
 * Never reports an unauthenticated OAuth server (like Linear before OAuth) as connected.
 */
export const mcpServerNeedsAuth = (
  srv: Pick<
    ManagedMcpServerRecord,
    | "transport"
    | "hasAccessToken"
    | "signInRequired"
    | "secretHeaderKeys"
    | "headers"
    | "oauth"
    | "catalogId"
    | "url"
  >
): boolean => {
  if (srv.signInRequired === true) return true
  if (srv.transport === "stdio") return false
  if (srv.hasAccessToken) return false
  if (
    srv.secretHeaderKeys?.some((k) => k.trim().toLowerCase() === "authorization")
  ) {
    return false
  }
  if (
    srv.headers !== undefined &&
    Object.entries(srv.headers).some(
      ([k, v]) => k.trim().toLowerCase() === "authorization" && v.trim().length > 0
    )
  ) {
    return false
  }
  if (srv.oauth !== undefined) return true
  if (srv.catalogId) {
    const byCatalog = RECOMMENDED_LOCAL_MCP_CATALOG.find(
      (entry) => entry.catalogId === srv.catalogId
    )
    if (byCatalog?.supportsOAuth) return true
  }
  const cleanUrl = (srv.url ?? "").trim().toLowerCase().replace(/\/+$/, "")
  if (cleanUrl) {
    const byUrl = RECOMMENDED_LOCAL_MCP_CATALOG.find(
      (entry) =>
        entry.supportsOAuth &&
        entry.url !== undefined &&
        cleanUrl.startsWith(entry.url.toLowerCase().replace(/\/+$/, ""))
    )
    if (byUrl) return true
  }
  return false
}

export interface SessionMcpToolOverrides {
  /** Server IDs or names explicitly enabled for this session (overrides repo exclusions). */
  readonly enabledServerIds?: ReadonlyArray<string> | undefined
  /** Server IDs or names explicitly disabled for this session. */
  readonly disabledServerIds?: ReadonlyArray<string> | undefined
  /** Skill names disabled for this session. */
  readonly disabledSkillNames?: ReadonlyArray<string> | undefined
}

export interface ScopedMcpGatewayBinding {
  readonly credentialId: string
  readonly bearerToken: string
  readonly sessionId: string
  readonly harness: string
  readonly repoRoot: string
  readonly allowedServerIds: ReadonlyArray<string> | null
  readonly overrides?: SessionMcpToolOverrides | undefined
  readonly createdAtMs: number
}

export interface DiscoveredMcpVariable {
  readonly name: string
  readonly value: string
  readonly sensitive: boolean
}

export type LocalMcpSourceAgent =
  | "claude"
  | "antigravity"
  | "gemini"
  | "cursor"
  | "codex"
  | "workspace"

export interface DiscoveredMcpSource {
  readonly agent: LocalMcpSourceAgent
  readonly filePath: string
  readonly displayPath: string
  readonly project?: string | undefined
  readonly disabled?: boolean | undefined
}

export interface DiscoveredLocalMcpServer {
  readonly key: string
  readonly name: string
  readonly transport?: "stdio" | "http" | undefined
  readonly unsupported?: "sse" | undefined
  readonly command?: string | undefined
  readonly args?: ReadonlyArray<string> | undefined
  readonly env?: ReadonlyArray<DiscoveredMcpVariable> | undefined
  readonly url?: string | undefined
  readonly headers?: ReadonlyArray<DiscoveredMcpVariable> | undefined
  readonly valuesToEnter: ReadonlyArray<string>
  readonly dropped: ReadonlyArray<string>
  readonly disabled: boolean
  readonly sources: ReadonlyArray<DiscoveredMcpSource>
}

export interface McpPkceStateBinding {
  readonly state: string
  readonly serverId: string
  readonly organizationId: string | null
  readonly userId: string | null
  readonly codeVerifier: string
  readonly codeChallenge: string
  readonly redirectUri: string
  readonly resource?: string | undefined
  readonly createdAtMs: number
  readonly expiresAtMs: number
}

export interface McpRepositoryExclusion {
  readonly repoRoot: string
  readonly serverId: string
  readonly excludedAtMs: number
}

export interface DiffCommentRecord {
  readonly id: string
  readonly repoRoot: string
  readonly workspaceId: string
  readonly filePath: string
  readonly line: number
  readonly side: "LEFT" | "RIGHT"
  readonly body: string
  readonly author: "user" | "agent" | "github"
  readonly authorName: string
  readonly resolved: boolean
  readonly prNumber?: number | null | undefined
  readonly createdAtMs: number
}

export interface DiscoveredSkillEntry {
  readonly name: string
  readonly description: string
  readonly skillPath: string
  readonly scope: "workspace" | "global"
  readonly sourceDir: ".agents/skills" | ".claude/skills" | ".opencode/skills"
}

// --- Shared MCP Client Protocol, Resource, Prompt, Elicitation & OAuth Grant Types (#14780) ---

export type McpJsonObject = Readonly<Record<string, Schema.Json>>

export type McpServerStatus = "disconnected" | "connected" | "error" | "disabled"

export interface McpConnectResult {
  readonly ok: boolean
  readonly message: string
}

export interface StoredMcpOAuthGrant {
  readonly serverKey: string
  readonly resourceUrl: string
  readonly issuer: string
  readonly authorizationEndpoint: string
  readonly tokenEndpoint: string
  readonly clientId: string
  readonly clientSecret?: string | undefined
  readonly redirectUri: string
  readonly scopes: ReadonlyArray<string>
  readonly resourceUri: string
  readonly accessToken: string
  readonly refreshToken?: string | undefined
  readonly tokenType: string
  readonly expiresAtMs?: number | undefined
  readonly updatedAtMs: number
}

export interface McpToolAnnotations {
  readonly title?: string | undefined
  readonly readOnlyHint?: boolean | undefined
  readonly destructiveHint?: boolean | undefined
  readonly idempotentHint?: boolean | undefined
  readonly openWorldHint?: boolean | undefined
}

export interface McpToolSchema {
  readonly name: string
  readonly description?: string | undefined
  readonly inputSchema?: McpJsonObject | undefined
  readonly annotations?: McpToolAnnotations | undefined
}

export interface McpServerCapabilities {
  readonly tools?: boolean | undefined
  readonly resources?: boolean | undefined
  readonly prompts?: boolean | undefined
  readonly logging?: boolean | undefined
}

export interface McpResourceSchema {
  readonly serverName: string
  readonly uri: string
  readonly name: string
  readonly description?: string | undefined
  readonly mimeType?: string | undefined
  readonly size?: number | undefined
}

export interface McpResourceTemplateSchema {
  readonly serverName: string
  readonly uriTemplate: string
  readonly name: string
  readonly description?: string | undefined
  readonly mimeType?: string | undefined
}

export interface McpResourceContentItem {
  readonly uri: string
  readonly kind: "text" | "blob"
  readonly mimeType?: string | undefined
  readonly text?: string | undefined
  readonly blob?: string | undefined
  readonly spilledFilePath?: string | undefined
  readonly byteLength: number
  readonly sha256?: string | undefined
  readonly truncated?: boolean | undefined
}

export interface McpReadResourceResult {
  readonly serverName: string
  readonly uri: string
  readonly contents: ReadonlyArray<McpResourceContentItem>
}

export interface ReadMcpResourceOptions {
  readonly maxInlineTextBytes?: number | undefined
  readonly maxInlineBlobBytes?: number | undefined
  readonly blobSpillDir?: string | undefined
  readonly timeoutMs?: number | undefined
}

export interface McpPromptArgumentSchema {
  readonly name: string
  readonly description?: string | undefined
  readonly required?: boolean | undefined
}

export interface McpPromptSchema {
  readonly serverName: string
  readonly name: string
  readonly description?: string | undefined
  readonly arguments?: ReadonlyArray<McpPromptArgumentSchema> | undefined
}

export interface McpPromptMessage {
  readonly role: "user" | "assistant"
  readonly content: string
  readonly rawContent?: Schema.Json | undefined
}

export interface McpGetPromptResult {
  readonly serverName: string
  readonly promptName: string
  readonly description?: string | undefined
  readonly messages: ReadonlyArray<McpPromptMessage>
}

export type McpElicitationAction = "accept" | "decline" | "cancel"

export interface McpElicitationRequest {
  readonly serverName: string
  readonly mode: "form" | "url"
  readonly message: string
  readonly requestedSchema?: McpJsonObject | undefined
  readonly url?: string | undefined
  readonly elicitationId?: string | undefined
}

export interface McpElicitationResponse {
  readonly action: McpElicitationAction
  readonly content?: Readonly<Record<string, Schema.Json>> | undefined
}

export type McpElicitationHandler = (
  request: McpElicitationRequest
) => Promise<McpElicitationResponse>

export interface McpServerState {
  readonly spec: DiscoveredLocalMcpServer
  status: McpServerStatus
  tools: ReadonlyArray<McpToolSchema>
  resources?: ReadonlyArray<McpResourceSchema> | undefined
  resourceTemplates?: ReadonlyArray<McpResourceTemplateSchema> | undefined
  prompts?: ReadonlyArray<McpPromptSchema> | undefined
  instructions?: string | undefined
  capabilities?: McpServerCapabilities | undefined
  error?: string | undefined
}
