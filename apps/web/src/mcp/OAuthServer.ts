import { createHmac, timingSafeEqual } from "node:crypto"
import { Context, Data, Effect, Schema } from "effect"
import { McpSchema, McpServer } from "effect/ai"
import type { ActionEffectKind, ActionScopeKind } from "@openagentsinc/shared/action-catalog.ts"
import type { Auth as AuthService, AuthPrincipal } from "../server/Auth.ts"
import {
  type ClientIdMetadataDocument,
  DESKTOP_MCP_SCOPE,
  formatWwwAuthenticateBearer,
  hasRequiredScopes,
  type ProtectedResourceMetadata
} from "./OAuthPolicy.ts"

/**
 * MCP `2026-07-28` Server OAuth 2.1 / RFC 9728 / CIMD enforcement & middleware.
 *
 * Supports:
 *  - RFC 9728 Protected Resource Metadata (`/.well-known/oauth-protected-resource/mcp`)
 *  - OpenAgents Client ID Metadata Document (`/.well-known/oauth-client.json`)
 *  - RFC 8707 audience-bound scoped MCP access tokens (`oa_mcp1.<payload>.<sig>`)
 *  - Existing OpenAgents Bearer & HttpOnly session tokens (via `Auth.resolveHeaders`)
 *  - Step-up `403 insufficient_scope` challenges with `WWW-Authenticate: Bearer`
 *  - Request-scoped `McpCurrentAccount` service discharged by `McpServer.middleware`
 */

export const ALL_MCP_SCOPES = ["mcp:read", "mcp:write", DESKTOP_MCP_SCOPE] as const

export interface McpAccountContext {
  readonly accountId: string
  readonly kind: "person" | "dev"
  readonly label: string
  readonly email?: string | undefined
  readonly sessionId: string
  readonly scopes: ReadonlyArray<string>
  readonly origin: string
  readonly credentialId?: string | undefined
  readonly maxEffect?: ActionEffectKind | undefined
  readonly allowedActions?: ReadonlyArray<string> | undefined
  readonly allowedTags?: ReadonlyArray<string> | undefined
  readonly pinnedScope?: {
    readonly scope: ActionScopeKind
    readonly scopeId: string
  } | undefined
}

export class McpCurrentAccount extends Context.Service<McpCurrentAccount, McpAccountContext>()(
  "openagents/mcp/CurrentAccount"
) {}

export class McpUnauthorizedError extends Schema.Error<McpUnauthorizedError>(
  "McpUnauthorizedError"
)({
  ...McpSchema.McpErrorBase.fields,
  _tag: Schema.tag("McpUnauthorizedError"),
  code: Schema.tag(-32001)
}) {}

export class McpInsufficientScopeError extends Schema.Error<McpInsufficientScopeError>(
  "McpInsufficientScopeError"
)({
  ...McpSchema.McpErrorBase.fields,
  _tag: Schema.tag("McpInsufficientScopeError"),
  code: Schema.tag(-32003)
}) {}

export class McpHttpAuthFailure extends Data.TaggedError("McpHttpAuthFailure")<{
  readonly status: 401 | 403
  readonly wwwAuthenticate: string
  readonly error: "invalid_token" | "insufficient_scope" | "unauthorized"
  readonly errorDescription: string
}> {}

export interface ScopedMcpTokenPayload {
  readonly v: 1
  readonly accountId: string
  readonly kind: "person" | "dev"
  readonly label: string
  readonly email?: string | undefined
  readonly sessionId: string
  readonly aud: string
  readonly scopes: ReadonlyArray<string>
  readonly iat: number
  readonly exp: number
}

const MCP_TOKEN_PREFIX = "oa_mcp1"

const canonicalizeForAudience = (rawUrl: string): string => {
  try {
    const parsed = new URL(rawUrl)
    const scheme = parsed.protocol.toLowerCase()
    const host = parsed.hostname.toLowerCase()
    const defaultPort = scheme === "https:" ? "443" : "80"
    const port = parsed.port && parsed.port !== defaultPort ? `:${parsed.port}` : ""
    let pathname = parsed.pathname || "/"
    if (pathname.length > 1 && pathname.endsWith("/")) {
      pathname = pathname.replace(/\/+$/, "")
    }
    const pathPart = pathname === "/" ? "" : pathname
    return `${scheme}//${host}${port}${pathPart}`
  } catch {
    return rawUrl.trim().replace(/\/+$/, "")
  }
}

/**
 * Signs an RFC 8707 audience-bound, scope-limited MCP access token (`oa_mcp1.<payload>.<sig>`).
 */
export const signMcpAccessToken = (
  input: {
    readonly accountId: string
    readonly kind?: "person" | "dev" | undefined
    readonly label?: string | undefined
    readonly email?: string | undefined
    readonly sessionId?: string | undefined
    readonly aud: string
    readonly scopes: ReadonlyArray<string>
    readonly ttlSeconds?: number | undefined
  },
  secret: string,
  nowMs = Date.now()
): string => {
  const ttlSec = Math.max(10, Math.floor(input.ttlSeconds ?? 3600))
  const payload: ScopedMcpTokenPayload = {
    v: 1,
    accountId: input.accountId,
    kind: input.kind ?? "person",
    label: input.label ?? input.accountId,
    ...(input.email !== undefined ? { email: input.email } : {}),
    sessionId: input.sessionId ?? `mcp_${input.accountId}`,
    aud: canonicalizeForAudience(input.aud),
    scopes: [...input.scopes],
    iat: Math.floor(nowMs / 1000),
    exp: Math.floor(nowMs / 1000) + ttlSec
  }
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")
  const sig = createHmac("sha256", secret).update(`${MCP_TOKEN_PREFIX}.${encoded}`).digest("base64url")
  return `${MCP_TOKEN_PREFIX}.${encoded}.${sig}`
}

/**
 * Verifies an RFC 8707 audience-bound MCP access token (`oa_mcp1.<payload>.<sig>`).
 * Returns `null` if the token is not an `oa_mcp1` token or fails signature/expiry/audience validation.
 */
export const verifyMcpAccessToken = (
  rawToken: string,
  secret: string,
  expectedAudience?: string | undefined,
  nowMs = Date.now()
): { readonly status: "not_mcp_token" } | { readonly status: "invalid"; readonly reason: string } | { readonly status: "ok"; readonly payload: ScopedMcpTokenPayload } => {
  if (!rawToken.startsWith(`${MCP_TOKEN_PREFIX}.`)) {
    return { status: "not_mcp_token" }
  }
  if (!secret || secret.length === 0) {
    return { status: "invalid", reason: "Server secret not configured for MCP access tokens" }
  }
  const parts = rawToken.split(".")
  if (parts.length !== 3 || parts[0] !== MCP_TOKEN_PREFIX) {
    return { status: "invalid", reason: "Malformed MCP access token" }
  }
  const encoded = parts[1]!
  const actualSig = parts[2]!
  const expectedSig = createHmac("sha256", secret)
    .update(`${MCP_TOKEN_PREFIX}.${encoded}`)
    .digest("base64url")
  const a = Buffer.from(actualSig)
  const b = Buffer.from(expectedSig)
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { status: "invalid", reason: "Invalid MCP access token signature" }
  }
  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as Partial<ScopedMcpTokenPayload>
    if (
      parsed.v !== 1 ||
      typeof parsed.accountId !== "string" ||
      parsed.accountId.length === 0 ||
      typeof parsed.aud !== "string" ||
      typeof parsed.exp !== "number" ||
      !Array.isArray(parsed.scopes)
    ) {
      return { status: "invalid", reason: "Invalid MCP access token claims" }
    }
    const nowSec = Math.floor(nowMs / 1000)
    if (nowSec >= parsed.exp) {
      return { status: "invalid", reason: "MCP access token has expired" }
    }
    if (expectedAudience !== undefined) {
      const expectedAud = canonicalizeForAudience(expectedAudience)
      const tokenAud = canonicalizeForAudience(parsed.aud)
      if (tokenAud !== expectedAud) {
        return {
          status: "invalid",
          reason: `Token audience '${tokenAud}' does not match MCP resource '${expectedAud}'`
        }
      }
    }
    return {
      status: "ok",
      payload: {
        v: 1,
        accountId: parsed.accountId,
        kind: parsed.kind === "dev" ? "dev" : "person",
        label: typeof parsed.label === "string" ? parsed.label : parsed.accountId,
        ...(typeof parsed.email === "string" ? { email: parsed.email } : {}),
        sessionId: typeof parsed.sessionId === "string" ? parsed.sessionId : `mcp_${parsed.accountId}`,
        aud: parsed.aud,
        scopes: parsed.scopes.filter((s): s is string => typeof s === "string"),
        iat: typeof parsed.iat === "number" ? parsed.iat : 0,
        exp: parsed.exp
      }
    }
  } catch {
    return { status: "invalid", reason: "Unparseable MCP access token payload" }
  }
}

export const resolveRequestOrigin = (
  headers: Readonly<Record<string, string | undefined>>,
  fallbackOrigin?: string | undefined
): string => {
  const configured = (process.env["OA_PUBLIC_ORIGIN"] ?? "").trim().replace(/\/+$/, "")
  const fwdHost = headers["x-forwarded-host"]?.split(",")[0]?.trim()
  const host = fwdHost || headers["host"]?.trim()
  if (host && host.length > 0) {
    const fwdProto = headers["x-forwarded-proto"]?.split(",")[0]?.trim()
    const isLocal =
      host.startsWith("127.0.0.1") || host.startsWith("localhost") || host.startsWith("[::1]")
    const proto = fwdProto || (isLocal ? "http" : "https")
    return `${proto}://${host}`
  }
  if (fallbackOrigin && fallbackOrigin.trim().length > 0) {
    return fallbackOrigin.trim().replace(/\/+$/, "")
  }
  if (configured.length > 0) return configured
  return "https://openagents.com"
}

export const buildProtectedResourceMetadata = (origin: string): ProtectedResourceMetadata => {
  const cleanOrigin = origin.replace(/\/+$/, "")
  const explicitAs = (process.env["OA_MCP_AUTH_SERVER"] ?? "").trim().replace(/\/+$/, "")
  const workosDomain = (process.env["WORKOS_AUTHKIT_DOMAIN"] ?? "").trim().replace(/\/+$/, "")
  const authServers: Array<string> = []
  if (explicitAs.length > 0) {
    authServers.push(explicitAs)
  } else if (workosDomain.length > 0) {
    authServers.push(workosDomain.startsWith("http") ? workosDomain : `https://${workosDomain}`)
  } else {
    authServers.push(cleanOrigin)
  }
  return {
    resource: `${cleanOrigin}/mcp`,
    authorization_servers: authServers,
    jwks_uri: `${cleanOrigin}/.well-known/jwks.json`,
    scopes_supported: [...ALL_MCP_SCOPES],
    bearer_methods_supported: ["header"],
    resource_name: "OpenAgents Control Plane MCP",
    resource_documentation: `${cleanOrigin}/docs/mcp`,
    resource_policy_uri: `${cleanOrigin}/privacy`,
    resource_tos_uri: `${cleanOrigin}/terms`
  }
}

export const buildApiV1ProtectedResourceMetadata = (origin: string): ProtectedResourceMetadata => {
  const cleanOrigin = origin.replace(/\/+$/, "")
  const base = buildProtectedResourceMetadata(cleanOrigin)
  return {
    ...base,
    resource: `${cleanOrigin}/api/v1`,
    resource_name: "OpenAgents Control Plane REST API v1",
    resource_documentation: `${cleanOrigin}/docs/api`
  }
}

export const buildClientIdMetadataDocument = (origin: string): ClientIdMetadataDocument => {
  const cleanOrigin = origin.replace(/\/+$/, "")
  return {
    client_id: `${cleanOrigin}/.well-known/oauth-client.json`,
    client_name: "OpenAgents",
    client_uri: cleanOrigin,
    redirect_uris: [
      `${cleanOrigin}/api/mcp/oauth/callback`,
      "http://127.0.0.1:4775/callback"
    ],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
    scope: ALL_MCP_SCOPES.join(" ")
  }
}

export const PROJECTS_MCP_WRITE_TOOLS = new Set<string>([
  "create_project",
  "update_project",
  "delete_project",
  "project_coordinator_message",
  "project_launch_plan",
  "answer_project_thread",
  "update_project_thread",
  "sync_project_prs",
  "merge_project_pr",
  "add_project_library_item",
  "comment_project_library_item",
  "delete_project_library_item",
  "create_project_routine",
  "update_project_routine",
  "run_project_routine",
  "delete_project_routine",
  "update_project_memory",
  "upsert_memory_fact",
  "delete_memory_fact",
  "call_project_connector_tool",
  "preview_navigate",
  "preview_click",
  "preview_type",
  "preview_control",
  "html_render"
])

export const RUNTIMES_MCP_WRITE_TOOLS = new Set<string>([
  "runtimes_register",
  "runtimes_install",
  "runtimes_authenticate",
  "runtimes_disconnect",
  "runtimes_import_sessions",
  "runtimes_configure_offload",
  "runtimes_attach_model_endpoint"
])

export const CAPABILITIES_MCP_WRITE_TOOLS = new Set<string>([
  "capabilities_draft",
  "capabilities_run_evals",
  "capabilities_request_admission",
  "capabilities_revoke"
])

export const BROWSER_MCP_WRITE_TOOLS = new Set<string>([
  "browser_open_signin",
  "browser_revoke_session",
  "browser_navigate",
  "browser_act"
])

export const PERSONAL_CONNECTORS_MCP_WRITE_TOOLS = new Set<string>([
  "mail_create_draft",
  "mail_send_draft",
  "calendar_create_event",
  "notes_append"
])

export const BRIEFINGS_MCP_WRITE_TOOLS = new Set<string>([
  "briefings_subscribe",
  "briefings_mute",
  "briefings_run_now",
  "briefings_mark_read"
])

export const DOCS_MCP_WRITE_TOOLS = new Set<string>([
  "docs_create",
  "docs_edit",
  "docs_update"
])

export const INTERACTIONS_MCP_WRITE_TOOLS = new Set<string>([
  "create_project_interaction",
  "resolve_project_interaction"
])

export const PRO_PRIMITIVES_MCP_WRITE_TOOLS = new Set<string>([
  "pro_memory_mutate",
  "pro_work_upsert",
  "pro_surface_publish",
  "pro_acp_consult"
])

export const ACTION_BUS_MCP_WRITE_TOOLS = new Set<string>([
  "tag_assign",
  "tag_unassign",
  "tag_rename",
  "tag_delete",
  "invoke_workspace_action"
])

/**
 * Determines minimum required OAuth scopes for an MCP JSON-RPC method + target name.
 */
export const requiredScopesForMcpCall = (
  method: string | undefined,
  targetName?: string | undefined
): ReadonlyArray<string> => {
  const m = (method ?? "").trim()
  const target = (targetName ?? "").trim()

  if (m === "tools/call") {
    if (target === "desktop_exec" || target === "revoke_desktop_host") {
      return [DESKTOP_MCP_SCOPE]
    }
    if (
      target === "create_conversation" ||
      target === "send_message" ||
      target === "steer_or_stop" ||
      target === "delete_trace" ||
      PROJECTS_MCP_WRITE_TOOLS.has(target) ||
      RUNTIMES_MCP_WRITE_TOOLS.has(target) ||
      CAPABILITIES_MCP_WRITE_TOOLS.has(target) ||
      BROWSER_MCP_WRITE_TOOLS.has(target) ||
      PERSONAL_CONNECTORS_MCP_WRITE_TOOLS.has(target) ||
      BRIEFINGS_MCP_WRITE_TOOLS.has(target) ||
      DOCS_MCP_WRITE_TOOLS.has(target) ||
      INTERACTIONS_MCP_WRITE_TOOLS.has(target) ||
      PRO_PRIMITIVES_MCP_WRITE_TOOLS.has(target) ||
      ACTION_BUS_MCP_WRITE_TOOLS.has(target)
    ) {
      return ["mcp:write"]
    }
    return ["mcp:read"]
  }
  if (
    m === "tasks/update" ||
    m === "tasks/cancel" ||
    m === "events/subscribe" ||
    m === "events/unsubscribe"
  ) {
    return ["mcp:write"]
  }
  return ["mcp:read"]
}

const principalToMcpAccount = (
  principal: AuthPrincipal,
  origin: string,
  scopes: ReadonlyArray<string>
): McpAccountContext => ({
  accountId: principal.accountId,
  kind: principal.kind,
  label: principal.label,
  ...(principal.email !== undefined ? { email: principal.email } : {}),
  sessionId: principal.sessionId ?? `mcp_${principal.accountId}`,
  scopes,
  origin
})

/**
 * Resolves an `McpAccountContext` from HTTP headers (checking audience-bound `oa_mcp1`
 * tokens first, then standard `Auth.resolveHeaders`), and enforces required scopes.
 * On failure, produces a spec-compliant HTTP `401` or `403` `McpHttpAuthFailure` with
 * an RFC 9728 `WWW-Authenticate: Bearer` header.
 */
export const authenticateMcpHttpRequest = (options: {
  readonly auth: AuthService["Service"]
  readonly headers: Readonly<Record<string, string | undefined>>
  readonly httpMethod: string
  readonly origin: string
  readonly resourcePath?: "/mcp" | "/mcp/gateway" | undefined
  readonly mcpMethod?: string | undefined
  readonly mcpTarget?: string | undefined
  readonly isSessionRevoked?: ((sid: string) => boolean) | undefined
  readonly resolveCollaboratorToken?:
    | ((rawToken: string, origin: string) => Effect.Effect<McpAccountContext | null>)
    | undefined
}): Effect.Effect<McpAccountContext, McpHttpAuthFailure> =>
  Effect.gen(function*() {
    const cleanOrigin = options.origin.replace(/\/+$/, "")
    const resourcePath = options.resourcePath ?? "/mcp"
    const resourceUrl = `${cleanOrigin}${resourcePath}`
    const resourceMetadataUrl = `${cleanOrigin}/.well-known/oauth-protected-resource${resourcePath}`
    const requiredScopes = requiredScopesForMcpCall(options.mcpMethod, options.mcpTarget)

    // 1. Check RFC 8707 audience-bound scoped MCP token (`oa_mcp1.*`) or accountless `oa_collab1.*` key if provided.
    const authHeader = options.headers["authorization"]
    if (authHeader && authHeader.startsWith("Bearer ")) {
      const rawToken = authHeader.slice(7).trim()
      if (rawToken.startsWith("oa_collab1.")) {
        const collabAcc = options.resolveCollaboratorToken
          ? yield* options.resolveCollaboratorToken(rawToken, cleanOrigin)
          : null
        if (!collabAcc) {
          const reason = "Invalid, expired, or revoked collaborator credential"
          return yield* Effect.fail(
            new McpHttpAuthFailure({
              status: 401,
              error: "invalid_token",
              errorDescription: reason,
              wwwAuthenticate: formatWwwAuthenticateBearer({
                realm: "openagents-mcp",
                resourceMetadata: resourceMetadataUrl,
                scope: requiredScopes,
                error: "invalid_token",
                errorDescription: reason
              })
            })
          )
        }
        if (!hasRequiredScopes(collabAcc.scopes, requiredScopes)) {
          const desc = `Required scope(s): ${requiredScopes.join(" ")}`
          return yield* Effect.fail(
            new McpHttpAuthFailure({
              status: 403,
              error: "insufficient_scope",
              errorDescription: desc,
              wwwAuthenticate: formatWwwAuthenticateBearer({
                realm: "openagents-mcp",
                resourceMetadata: resourceMetadataUrl,
                scope: requiredScopes,
                error: "insufficient_scope",
                errorDescription: desc
              })
            })
          )
        }
        return collabAcc
      }
      let mcpCheck = verifyMcpAccessToken(rawToken, options.auth.sessionSecret, resourceUrl)
      if (mcpCheck.status === "invalid" && resourcePath === "/mcp/gateway") {
        // Also accept tokens minted for parent `${origin}/mcp` on `/mcp/gateway`
        const parentCheck = verifyMcpAccessToken(rawToken, options.auth.sessionSecret, `${cleanOrigin}/mcp`)
        if (parentCheck.status === "ok") mcpCheck = parentCheck
      }
      if (mcpCheck.status === "invalid") {
        return yield* Effect.fail(
          new McpHttpAuthFailure({
            status: 401,
            error: "invalid_token",
            errorDescription: mcpCheck.reason,
            wwwAuthenticate: formatWwwAuthenticateBearer({
              realm: "openagents-mcp",
              resourceMetadata: resourceMetadataUrl,
              scope: requiredScopes,
              error: "invalid_token",
              errorDescription: mcpCheck.reason
            })
          })
        )
      }
      if (mcpCheck.status === "ok") {
        if (options.isSessionRevoked && options.isSessionRevoked(mcpCheck.payload.sessionId)) {
          const reason = "Token has been revoked"
          return yield* Effect.fail(
            new McpHttpAuthFailure({
              status: 401,
              error: "invalid_token",
              errorDescription: reason,
              wwwAuthenticate: formatWwwAuthenticateBearer({
                realm: "openagents-mcp",
                resourceMetadata: resourceMetadataUrl,
                scope: requiredScopes,
                error: "invalid_token",
                errorDescription: reason
              })
            })
          )
        }
        const account: McpAccountContext = {
          accountId: mcpCheck.payload.accountId,
          kind: mcpCheck.payload.kind,
          label: mcpCheck.payload.label,
          ...(mcpCheck.payload.email !== undefined ? { email: mcpCheck.payload.email } : {}),
          sessionId: mcpCheck.payload.sessionId,
          scopes: mcpCheck.payload.scopes,
          origin: cleanOrigin
        }
        if (!hasRequiredScopes(account.scopes, requiredScopes)) {
          const desc = `Required scope(s): ${requiredScopes.join(" ")}`
          return yield* Effect.fail(
            new McpHttpAuthFailure({
              status: 403,
              error: "insufficient_scope",
              errorDescription: desc,
              wwwAuthenticate: formatWwwAuthenticateBearer({
                realm: "openagents-mcp",
                resourceMetadata: resourceMetadataUrl,
                scope: requiredScopes,
                error: "insufficient_scope",
                errorDescription: desc
              })
            })
          )
        }
        return account
      }
    }

    // 2. Fallback to standard OpenAgents Auth (`Bearer` session token / `OA_API_TOKENS` / cookie / dev mode).
    const principal = yield* options.auth
      .resolveHeaders(options.headers, options.httpMethod)
      .pipe(
        Effect.mapError(() =>
          new McpHttpAuthFailure({
            status: 401,
            error: "unauthorized",
            errorDescription: "Authentication required for OpenAgents MCP endpoint",
            wwwAuthenticate: formatWwwAuthenticateBearer({
              realm: "openagents-mcp",
              resourceMetadata: resourceMetadataUrl,
              scope: requiredScopes
            })
          })
        )
      )

    const account = principalToMcpAccount(principal, cleanOrigin, ALL_MCP_SCOPES)
    if (
      principal.authMethod !== "dev_local" &&
      options.isSessionRevoked &&
      options.isSessionRevoked(account.sessionId)
    ) {
      const reason = "Session has been revoked"
      return yield* Effect.fail(
        new McpHttpAuthFailure({
          status: 401,
          error: "invalid_token",
          errorDescription: reason,
          wwwAuthenticate: formatWwwAuthenticateBearer({
            realm: "openagents-mcp",
            resourceMetadata: resourceMetadataUrl,
            scope: requiredScopes,
            error: "invalid_token",
            errorDescription: reason
          })
        })
      )
    }
    if (!hasRequiredScopes(account.scopes, requiredScopes)) {
      const desc = `Required scope(s): ${requiredScopes.join(" ")}`
      return yield* Effect.fail(
        new McpHttpAuthFailure({
          status: 403,
          error: "insufficient_scope",
          errorDescription: desc,
          wwwAuthenticate: formatWwwAuthenticateBearer({
            realm: "openagents-mcp",
            resourceMetadata: resourceMetadataUrl,
            scope: requiredScopes,
            error: "insufficient_scope",
            errorDescription: desc
          })
        })
      )
    }
    return account
  })

/**
 * Builds an Effect `McpServer.middleware` that discharges `McpCurrentAccount` per MCP request.
 * Works across HTTP (`McpServer.layerHttpRequestScoped`), stdio (`McpServer.layerStdio`),
 * and in-memory `McpTest.makeClient` (via optional `fallbackAccount`).
 */
export const makeMcpAuthMiddleware = (
  auth: AuthService["Service"],
  options?: {
    readonly fallbackAccount?: McpAccountContext | undefined
    readonly fallbackOrigin?: string | undefined
    readonly resourcePath?: "/mcp" | "/mcp/gateway" | undefined
    readonly resolveCollaboratorToken?:
      | ((rawToken: string, origin: string) => Effect.Effect<McpAccountContext | null>)
      | undefined
  }
) =>
  McpServer.middleware<{ provides: McpCurrentAccount }>()((effect, { headers, method, target }) =>
    Effect.gen(function*() {
      const normalizedHeaders: Record<string, string | undefined> = {}
      for (const [k, v] of Object.entries(headers)) {
        normalizedHeaders[k.toLowerCase()] = v
      }
      const hasHttpHeaders =
        normalizedHeaders["authorization"] !== undefined ||
        normalizedHeaders["cookie"] !== undefined ||
        normalizedHeaders["host"] !== undefined ||
        normalizedHeaders["x-forwarded-host"] !== undefined

      if (!hasHttpHeaders && options?.fallbackAccount !== undefined) {
        const required = requiredScopesForMcpCall(method, target)
        if (!hasRequiredScopes(options.fallbackAccount.scopes, required)) {
          return yield* Effect.fail(
            new McpInsufficientScopeError({
              message: `Insufficient scope; requires ${required.join(" ")}`
            })
          )
        }
        return yield* Effect.provideService(effect, McpCurrentAccount, options.fallbackAccount)
      }

      const origin = resolveRequestOrigin(normalizedHeaders, options?.fallbackOrigin)
      const account = yield* authenticateMcpHttpRequest({
        auth,
        headers: normalizedHeaders,
        httpMethod: "POST",
        origin,
        resourcePath: options?.resourcePath,
        mcpMethod: method,
        mcpTarget: target,
        resolveCollaboratorToken: options?.resolveCollaboratorToken
      }).pipe(
        Effect.mapError((err) =>
          err.status === 403
            ? new McpInsufficientScopeError({ message: err.errorDescription })
            : new McpUnauthorizedError({ message: err.errorDescription })
        )
      )

      return yield* Effect.provideService(effect, McpCurrentAccount, account)
    })
  )
