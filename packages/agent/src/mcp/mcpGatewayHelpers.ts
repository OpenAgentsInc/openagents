// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 MCP gateway admission, PKCE OAuth, and per-session override helpers #14345 #14417).
import { createHash, randomBytes, timingSafeEqual } from "node:crypto"
import net from "node:net"
import { filterEffectiveMcpServersForHarness } from "./harnessCollisionAndSkills.ts"
import type {
  ManagedMcpServerRecord,
  McpPkceStateBinding,
  SessionMcpToolOverrides
} from "./mcpTypes.ts"

export const MCP_GATEWAY_UPSTREAM_PREFIX = "/mcp/up/"
export const DEFAULT_MCP_OAUTH_CLIENT_ID = "openagents-desktop"
export const MAX_MCP_REQUEST_BYTES = 8 * 1024 * 1024
export const MAX_OAUTH_TOKEN_RESPONSE_BYTES = 256 * 1024
export const MCP_SESSION_ID_HEADER = "mcp-session-id"

/**
 * Mirrors `#authority` return codes in `runtime/cloud/agent-proxy-policy.coax`
 * (`ap_admit_mcp_gateway_route`).
 */
export const MCP_GATEWAY_ADMISSION = {
  AP_INJECT: 0,
  AP_DENY_MCP_INVALID_SESSION_CRED: 10,
  AP_DENY_MCP_ROUTE_REVOKED: 11,
  AP_DENY_MCP_REPO_EXCLUDED: 12,
  AP_DENY_MCP_INSECURE_UPSTREAM: 13,
  AP_DENY_MCP_SIGN_IN_REQUIRED: 14
} as const

export function admitMcpGatewayRoute(input: {
  readonly sessionCredValid: boolean
  readonly routeActive: boolean
  readonly repoExcluded: boolean
  readonly upstreamHttpsOrLoopback: boolean
  readonly hasUpstreamGrant: boolean
}): number {
  if (!input.sessionCredValid) return MCP_GATEWAY_ADMISSION.AP_DENY_MCP_INVALID_SESSION_CRED
  if (!input.routeActive) return MCP_GATEWAY_ADMISSION.AP_DENY_MCP_ROUTE_REVOKED
  if (input.repoExcluded) return MCP_GATEWAY_ADMISSION.AP_DENY_MCP_REPO_EXCLUDED
  if (!input.upstreamHttpsOrLoopback) return MCP_GATEWAY_ADMISSION.AP_DENY_MCP_INSECURE_UPSTREAM
  if (!input.hasUpstreamGrant) return MCP_GATEWAY_ADMISSION.AP_DENY_MCP_SIGN_IN_REQUIRED
  return MCP_GATEWAY_ADMISSION.AP_INJECT
}

export function isLoopbackHostname(hostname: string): boolean {
  const host =
    hostname.startsWith("[") && hostname.endsWith("]")
      ? hostname.slice(1, -1).toLowerCase()
      : hostname.toLowerCase()
  if (host === "localhost" || host.endsWith(".localhost")) return true
  if (net.isIPv4(host)) return host.startsWith("127.")
  return host === "::1"
}

/**
 * Validates where OpenAgents may send an upstream MCP credential on the last hop:
 * HTTPS anywhere, or plain HTTP strictly to local loopback. Rejects embedded userinfo.
 */
export function parseSafeMcpUpstreamUrl(rawUrl: string): URL | null {
  const trimmed = rawUrl.trim()
  if (!trimmed || !URL.canParse(trimmed)) return null
  const parsed = new URL(trimmed)
  if (parsed.username !== "" || parsed.password !== "") return null
  if (parsed.protocol === "https:") return parsed
  if (parsed.protocol === "http:" && isLoopbackHostname(parsed.hostname)) return parsed
  return null
}

const base64Url = (buf: Buffer): string =>
  buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "")

export const constantTimeStringEqual = (a: string, b: string): boolean => {
  const bufA = Buffer.from(a, "utf8")
  const bufB = Buffer.from(b, "utf8")
  if (bufA.length !== bufB.length) return false
  return timingSafeEqual(bufA, bufB)
}

/**
 * Resolves effective OAuth `clientId` and `scopes` for a `ManagedMcpServerRecord`,
 * honoring user-registered custom OAuth `clientId` and `scopes` (#46510).
 */
export function resolveMcpOAuthClientConfig(opts: {
  readonly server?: Pick<ManagedMcpServerRecord, "oauth"> | undefined
  readonly clientId?: string | undefined
  readonly scopes?: ReadonlyArray<string> | undefined
}): {
  readonly clientId: string
  readonly scopes: ReadonlyArray<string>
  readonly configuredCustomClient: boolean
} {
  const explicitClient = opts.clientId?.trim()
  const serverClient = opts.server?.oauth?.clientId?.trim()
  const clientId = explicitClient || serverClient || DEFAULT_MCP_OAUTH_CLIENT_ID
  const configuredCustomClient = Boolean(
    (explicitClient && explicitClient !== DEFAULT_MCP_OAUTH_CLIENT_ID) ||
      (serverClient && serverClient !== DEFAULT_MCP_OAUTH_CLIENT_ID)
  )
  const rawScopes = opts.scopes ?? opts.server?.oauth?.scopes ?? []
  const scopes = rawScopes.map((s) => s.trim()).filter((s) => s.length > 0)
  return { clientId, scopes, configuredCustomClient }
}

/**
 * Generates an OAuth 2.0 PKCE S256 state binding pinned to `(organizationId, userId)`
 * so cloud/organization MCP sign-ins never cross-bind or fail when the system browser
 * holds cookies for another account.
 */
export function createMcpOAuthPkceBinding(opts: {
  readonly serverId: string
  readonly organizationId?: string | null | undefined
  readonly userId?: string | null | undefined
  readonly redirectUri: string
  readonly nowMs?: number | undefined
  readonly ttlMs?: number | undefined
}): McpPkceStateBinding {
  const nowMs = opts.nowMs ?? Date.now()
  const ttlMs = opts.ttlMs ?? 10 * 60_000
  const verifier = base64Url(randomBytes(32))
  const challenge = base64Url(createHash("sha256").update(verifier, "utf8").digest())
  const nonce = base64Url(randomBytes(24))
  const orgPart = (opts.organizationId ?? "personal").trim() || "personal"
  const userPart = (opts.userId ?? "local").trim() || "local"
  const statePayload = base64Url(
    Buffer.from(JSON.stringify({ n: nonce, o: orgPart, u: userPart, s: opts.serverId }), "utf8")
  )
  return {
    state: statePayload,
    serverId: opts.serverId,
    organizationId: opts.organizationId ?? null,
    userId: opts.userId ?? null,
    codeVerifier: verifier,
    codeChallenge: challenge,
    redirectUri: opts.redirectUri,
    createdAtMs: nowMs,
    expiresAtMs: nowMs + ttlMs
  }
}

export function buildMcpOAuthAuthorizeUrl(opts: {
  readonly authorizationEndpoint?: string | undefined
  readonly server?: Pick<ManagedMcpServerRecord, "oauth"> | undefined
  readonly clientId?: string | undefined
  readonly scopes?: ReadonlyArray<string> | undefined
  readonly binding: McpPkceStateBinding
}): string {
  const endpoint =
    opts.authorizationEndpoint?.trim() || opts.server?.oauth?.authorizationEndpoint?.trim() || ""
  if (!endpoint) {
    throw new Error("MCP OAuth authorizationEndpoint is required.")
  }
  const parsed = parseSafeMcpUpstreamUrl(endpoint)
  if (!parsed) {
    throw new Error("MCP OAuth authorizationEndpoint must use HTTPS (or loopback HTTP).")
  }
  const { clientId, scopes } = resolveMcpOAuthClientConfig({
    server: opts.server,
    clientId: opts.clientId,
    scopes: opts.scopes
  })
  parsed.searchParams.set("response_type", "code")
  parsed.searchParams.set("client_id", clientId)
  parsed.searchParams.set("redirect_uri", opts.binding.redirectUri)
  parsed.searchParams.set("code_challenge", opts.binding.codeChallenge)
  parsed.searchParams.set("code_challenge_method", "S256")
  parsed.searchParams.set("state", opts.binding.state)
  if (scopes.length > 0) {
    parsed.searchParams.set("scope", scopes.join(" "))
  }
  if (opts.binding.organizationId) {
    parsed.searchParams.set("organization_id", opts.binding.organizationId)
  }
  return parsed.toString()
}

export function verifyMcpOAuthCallbackBinding(opts: {
  readonly binding: McpPkceStateBinding
  readonly returnedState: string
  readonly expectedOrganizationId?: string | null | undefined
  readonly expectedUserId?: string | null | undefined
  readonly nowMs?: number | undefined
}): McpPkceStateBinding {
  const now = opts.nowMs ?? Date.now()
  if (now > opts.binding.expiresAtMs) {
    throw new Error("MCP OAuth PKCE session expired. Start sign-in again.")
  }
  if (!constantTimeStringEqual(opts.binding.state, opts.returnedState.trim())) {
    throw new Error("MCP OAuth state mismatch.")
  }
  if (
    opts.expectedOrganizationId !== undefined &&
    (opts.binding.organizationId ?? null) !== (opts.expectedOrganizationId ?? null)
  ) {
    throw new Error(
      `MCP OAuth organization mismatch: callback belonged to ${opts.binding.organizationId ?? "personal"}, expected ${opts.expectedOrganizationId ?? "personal"}.`
    )
  }
  if (
    opts.expectedUserId !== undefined &&
    (opts.binding.userId ?? null) !== (opts.expectedUserId ?? null)
  ) {
    throw new Error("MCP OAuth user identity mismatch across browser accounts.")
  }
  return opts.binding
}

export interface ExchangeMcpOAuthCodeOptions {
  readonly server?: Pick<ManagedMcpServerRecord, "id" | "name" | "url" | "oauth"> | undefined
  readonly binding: McpPkceStateBinding
  readonly code: string
  readonly returnedState: string
  readonly tokenEndpoint?: string | undefined
  readonly clientId?: string | undefined
  readonly clientSecret?: string | undefined
  readonly scopes?: ReadonlyArray<string> | undefined
  readonly expectedOrganizationId?: string | null | undefined
  readonly expectedUserId?: string | null | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly nowMs?: number | undefined
}

export interface ExchangedMcpOAuthGrant {
  readonly accessToken: string
  readonly refreshToken?: string | undefined
  readonly tokenType: string
  readonly clientId: string
  readonly scopes: ReadonlyArray<string>
  readonly expiresAtMs?: number | undefined
}

const SAFE_OAUTH_ERRORS = new Set([
  "invalid_request",
  "invalid_client",
  "invalid_grant",
  "unauthorized_client",
  "unsupported_grant_type",
  "invalid_scope",
  "access_denied",
  "server_error",
  "temporarily_unavailable"
])

/**
 * Exchanges an OAuth 2.0 PKCE authorization code for an MCP token grant, using the
 * server's custom `oauth.clientId` and `oauth.scopes` when configured (#46510).
 */
export async function exchangeMcpOAuthAuthorizationCode(
  opts: ExchangeMcpOAuthCodeOptions
): Promise<ExchangedMcpOAuthGrant> {
  const now = opts.nowMs ?? Date.now()
  verifyMcpOAuthCallbackBinding({
    binding: opts.binding,
    returnedState: opts.returnedState,
    ...(opts.expectedOrganizationId !== undefined
      ? { expectedOrganizationId: opts.expectedOrganizationId }
      : {}),
    ...(opts.expectedUserId !== undefined ? { expectedUserId: opts.expectedUserId } : {}),
    nowMs: now
  })

  const rawTokenEndpoint =
    opts.tokenEndpoint?.trim() || opts.server?.oauth?.tokenEndpoint?.trim() || ""
  const tokenUrl = parseSafeMcpUpstreamUrl(rawTokenEndpoint)
  if (!tokenUrl) {
    throw new Error("MCP OAuth tokenEndpoint must use HTTPS (or loopback HTTP).")
  }

  const code = opts.code.trim()
  if (!code) {
    throw new Error("MCP OAuth authorization code is required.")
  }

  const { clientId, scopes } = resolveMcpOAuthClientConfig({
    server: opts.server,
    clientId: opts.clientId,
    scopes: opts.scopes
  })

  const form = new URLSearchParams()
  form.set("grant_type", "authorization_code")
  form.set("code", code)
  form.set("redirect_uri", opts.binding.redirectUri)
  form.set("code_verifier", opts.binding.codeVerifier)
  form.set("client_id", clientId)
  if (scopes.length > 0) {
    form.set("scope", scopes.join(" "))
  }
  if (opts.clientSecret && opts.clientSecret.trim().length > 0) {
    form.set("client_secret", opts.clientSecret.trim())
  }

  const doFetch = opts.fetchImpl ?? fetch
  const resp = await doFetch(tokenUrl.toString(), {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/x-www-form-urlencoded"
    },
    body: form.toString(),
    redirect: "manual",
    signal: AbortSignal.timeout(15_000)
  })

  if (resp.status >= 300 && resp.status < 400) {
    throw new Error("MCP OAuth token endpoint redirected unexpectedly.")
  }

  const rawBytes = new Uint8Array(await resp.arrayBuffer())
  if (rawBytes.byteLength > MAX_OAUTH_TOKEN_RESPONSE_BYTES) {
    throw new Error("MCP OAuth token response exceeded maximum allowed size.")
  }

  let bodyObj: Record<string, unknown> | null = null
  try {
    const parsed = JSON.parse(Buffer.from(rawBytes).toString("utf8")) as unknown
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      bodyObj = parsed as Record<string, unknown>
    }
  } catch {
    bodyObj = null
  }

  if (!resp.ok || !bodyObj) {
    const rawErr = typeof bodyObj?.["error"] === "string" ? bodyObj["error"].trim() : ""
    const safeCode = SAFE_OAUTH_ERRORS.has(rawErr) ? rawErr : `http_${resp.status}`
    throw new Error(`MCP OAuth token exchange failed (${safeCode}).`)
  }

  const accessToken =
    typeof bodyObj["access_token"] === "string" ? bodyObj["access_token"].trim() : ""
  if (!accessToken) {
    throw new Error("MCP OAuth token response did not include an access_token.")
  }
  const refreshToken =
    typeof bodyObj["refresh_token"] === "string" && bodyObj["refresh_token"].trim().length > 0
      ? bodyObj["refresh_token"].trim()
      : undefined
  const tokenType =
    typeof bodyObj["token_type"] === "string" && bodyObj["token_type"].trim().length > 0
      ? bodyObj["token_type"].trim()
      : "Bearer"
  const expiresInSec =
    typeof bodyObj["expires_in"] === "number" && Number.isFinite(bodyObj["expires_in"])
      ? bodyObj["expires_in"]
      : undefined
  const returnedScope =
    typeof bodyObj["scope"] === "string" && bodyObj["scope"].trim().length > 0
      ? bodyObj["scope"]
          .trim()
          .split(/\s+/)
          .filter((s) => s.length > 0)
      : scopes

  return {
    accessToken,
    ...(refreshToken !== undefined ? { refreshToken } : {}),
    tokenType,
    clientId,
    scopes: returnedScope,
    ...(expiresInSec !== undefined && expiresInSec > 0
      ? { expiresAtMs: now + Math.round(expiresInSec * 1000) }
      : {})
  }
}

/**
 * Computes effective managed MCP servers for `(repoRoot, harness, overrides)`,
 * applying per-session overrides (#45175) on top of repository exclusions.
 */
export function resolveEffectiveMcpServersForSession(opts: {
  readonly servers: ReadonlyArray<ManagedMcpServerRecord>
  readonly repoRoot?: string | undefined
  readonly excludedServerIdsForRepo?: ReadonlySet<string> | undefined
  readonly nativeHarnessMcpNames?: ReadonlySet<string> | undefined
  readonly overrides?: SessionMcpToolOverrides | undefined
}): ReadonlyArray<ManagedMcpServerRecord> {
  const baseExcluded = opts.excludedServerIdsForRepo ?? new Set<string>()
  const forceEnabled = new Set(
    (opts.overrides?.enabledServerIds ?? []).map((s) => s.trim()).filter(Boolean)
  )
  const forceDisabled = new Set(
    (opts.overrides?.disabledServerIds ?? []).map((s) => s.trim()).filter(Boolean)
  )

  const matchesOverrideSet = (set: ReadonlySet<string>, srv: ManagedMcpServerRecord): boolean =>
    set.has(srv.id) || set.has(srv.name) || set.has(srv.name.trim().toLowerCase())

  const adjustedExcluded = new Set<string>()
  for (const id of baseExcluded) {
    adjustedExcluded.add(id)
  }

  const candidateServers = opts.servers.map((srv) => {
    if (matchesOverrideSet(forceDisabled, srv)) {
      adjustedExcluded.add(srv.id)
      return srv
    }
    if (matchesOverrideSet(forceEnabled, srv)) {
      adjustedExcluded.delete(srv.id)
      return srv.enabled ? srv : { ...srv, enabled: true }
    }
    return srv
  })

  return filterEffectiveMcpServersForHarness({
    servers: candidateServers,
    repoRoot: opts.repoRoot,
    excludedServerIdsForRepo: adjustedExcluded,
    nativeHarnessMcpNames: opts.nativeHarnessMcpNames
  })
}
