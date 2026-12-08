// Firm reason: 1 (Dependency-free RFC 8707 audience-bound scoped MCP & REST API v1 token codec shared by Auth.ts and OAuthServer.ts with zero circular imports #14514).
import { createHmac, timingSafeEqual } from "node:crypto"
import type { ConversationAccess } from "@openagentsinc/shared/conversation-access.ts"

export const MCP_TOKEN_PREFIX = "oa_mcp1"

export const resolveMcpSigningSecret = (sessionSecret: string): string => {
  const trimmed = sessionSecret.trim()
  if (trimmed.length > 0) return trimmed
  if (process.env["NODE_ENV"] === "production" || process.env["VERCEL"] === "1") {
    return ""
  }
  return "oa-dev-local-mcp-secret-v1"
}

export interface ScopedMcpTokenPayload {
  readonly v: 1
  readonly accountId: string
  readonly kind: "person" | "dev"
  readonly label: string
  readonly email?: string | undefined
  readonly sessionId: string
  readonly aud: string
  readonly audiences?: ReadonlyArray<string> | undefined
  readonly defaultTeamId?: string | undefined
  readonly defaultProjectId?: string | undefined
  readonly defaultAccess?: ConversationAccess | undefined
  readonly scopes: ReadonlyArray<string>
  readonly iat: number
  readonly exp: number
}

export const canonicalizeForAudience = (rawUrl: string): string => {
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
 * Signs an RFC 8707 audience-bound, scope-limited MCP/API access token (`oa_mcp1.<payload>.<sig>`).
 */
export const signMcpAccessToken = (
  input: {
    readonly accountId: string
    readonly kind?: "person" | "dev" | undefined
    readonly label?: string | undefined
    readonly email?: string | undefined
    readonly sessionId?: string | undefined
    readonly aud: string
    readonly audiences?: ReadonlyArray<string> | undefined
    readonly defaultTeamId?: string | undefined
    readonly defaultProjectId?: string | undefined
    readonly defaultAccess?: ConversationAccess | undefined
    readonly scopes: ReadonlyArray<string>
    readonly ttlSeconds?: number | undefined
  },
  secret: string,
  nowMs = Date.now()
): string => {
  const ttlSec = Math.max(10, Math.floor(input.ttlSeconds ?? 3600))
  const canonicalAud = canonicalizeForAudience(input.aud)
  const extraAuds =
    input.audiences && input.audiences.length > 0
      ? Array.from(new Set(input.audiences.map(canonicalizeForAudience)))
      : undefined
  const payload: ScopedMcpTokenPayload = {
    v: 1,
    accountId: input.accountId,
    kind: input.kind ?? "person",
    label: input.label ?? input.accountId,
    ...(input.email !== undefined ? { email: input.email } : {}),
    sessionId: input.sessionId ?? `mcp_${input.accountId}`,
    aud: canonicalAud,
    ...(extraAuds !== undefined ? { audiences: extraAuds } : {}),
    ...(input.defaultTeamId ? { defaultTeamId: input.defaultTeamId } : {}),
    ...(input.defaultProjectId ? { defaultProjectId: input.defaultProjectId } : {}),
    ...(input.defaultAccess ? { defaultAccess: input.defaultAccess } : {}),
    scopes: [...input.scopes],
    iat: Math.floor(nowMs / 1000),
    exp: Math.floor(nowMs / 1000) + ttlSec
  }
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")
  const sig = createHmac("sha256", secret)
    .update(`${MCP_TOKEN_PREFIX}.${encoded}`)
    .digest("base64url")
  return `${MCP_TOKEN_PREFIX}.${encoded}.${sig}`
}

/**
 * Verifies an RFC 8707 audience-bound MCP/API access token (`oa_mcp1.<payload>.<sig>`).
 */
export const verifyMcpAccessToken = (
  rawToken: string,
  secret: string,
  expectedAudience?: string | ReadonlyArray<string> | undefined,
  nowMs = Date.now()
):
  | { readonly status: "not_mcp_token" }
  | { readonly status: "invalid"; readonly reason: string }
  | { readonly status: "ok"; readonly payload: ScopedMcpTokenPayload } => {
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
    const parsed = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8")
    ) as Partial<ScopedMcpTokenPayload>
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
    const tokenAudList = Array.from(
      new Set([
        canonicalizeForAudience(parsed.aud),
        ...(Array.isArray(parsed.audiences)
          ? parsed.audiences
              .filter((x): x is string => typeof x === "string")
              .map(canonicalizeForAudience)
          : [])
      ])
    )
    if (expectedAudience !== undefined) {
      const expectedList = (Array.isArray(expectedAudience)
        ? expectedAudience
        : [expectedAudience]
      ).map(canonicalizeForAudience)
      const matched = expectedList.some((expAud) => tokenAudList.includes(expAud))
      if (!matched) {
        return {
          status: "invalid",
          reason: `Token audience '${tokenAudList.join(",")}' does not match resource '${expectedList.join(",")}'`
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
        sessionId:
          typeof parsed.sessionId === "string" ? parsed.sessionId : `mcp_${parsed.accountId}`,
        aud: parsed.aud,
        ...(Array.isArray(parsed.audiences)
          ? {
              audiences: parsed.audiences.filter((x): x is string => typeof x === "string")
            }
          : {}),
        ...(typeof parsed.defaultTeamId === "string"
          ? { defaultTeamId: parsed.defaultTeamId }
          : {}),
        ...(typeof parsed.defaultProjectId === "string"
          ? { defaultProjectId: parsed.defaultProjectId }
          : {}),
        ...(parsed.defaultAccess === "private" ||
        parsed.defaultAccess === "people" ||
        parsed.defaultAccess === "team"
          ? { defaultAccess: parsed.defaultAccess }
          : {}),
        scopes: parsed.scopes.filter((s): s is string => typeof s === "string"),
        iat: typeof parsed.iat === "number" ? parsed.iat : 0,
        exp: parsed.exp
      }
    }
  } catch {
    return { status: "invalid", reason: "Unparseable MCP access token payload" }
  }
}
