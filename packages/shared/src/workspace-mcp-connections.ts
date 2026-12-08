/**
 * Shared types, Effect Schemas, and `#authority` policy mirror (`runtime/cloud/workspace-mcp-proxy-policy.coax`)
 * for the Sealed Remote MCP Connection Proxy (`openagents.connection.mcp.*`, `#14528`).
 */
import type { ActionEffectKind, ActionScopeKind } from "./action-catalog.ts"

export const MCP_EFFECT_READ = 1
export const MCP_EFFECT_USE = 2
export const MCP_EFFECT_MANAGE = 3

export const MCP_ARGS_MAX_BYTES = 262_144
export const MCP_RESP_MAX_BYTES = 1_048_576

export interface WorkspaceMcpConnectionSummary {
  readonly connection_id: string
  readonly scope: ActionScopeKind
  readonly scope_id: string
  readonly name: string
  readonly url: string
  readonly enabled: boolean
  readonly auth_mode: "oauth" | "bearer" | "none"
  readonly has_bearer_token: boolean
  readonly has_oauth_token: boolean
  readonly visibility: "workspace" | "protected"
  readonly owner_account_id: string
  readonly tool_allowlist: ReadonlyArray<string>
  readonly tool_denylist: ReadonlyArray<string>
  readonly require_manage_for_destructive: boolean
  readonly cached_tool_count: number
  readonly created_at_ms: number
  readonly updated_at_ms: number
}

export type McpProxyPolicyDecision =
  | { readonly ok: true }
  | {
      readonly ok: false
      readonly code:
        | "insecure_scheme"
        | "ssrf_blocked"
        | "credentials_blocked"
        | "arguments_too_large"
        | "response_too_large"
        | "tool_forbidden"
        | "connection_disabled"
        | "invalid_url"
      readonly status: number
      readonly message: string
    }

const isPrivateOrMetadataHost = (hostname: string): boolean => {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "")
  if (
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h === "127.0.0.1" ||
    h === "::1" ||
    h === "0.0.0.0" ||
    h === "169.254.169.254" ||
    h === "metadata.google.internal" ||
    h.endsWith(".internal") ||
    h.endsWith(".local")
  ) {
    return true
  }
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h)
  if (v4) {
    const a = Number(v4[1])
    const b = Number(v4[2])
    if (a === 10 || a === 127 || a === 0) return true
    if (a === 169 && b === 254) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && b === 168) return true
    if (a === 100 && b >= 64 && b <= 127) return true
  }
  if (h.startsWith("fc") || h.startsWith("fd") || h.startsWith("fe80:")) {
    return true
  }
  return false
}

const isLoopbackHost = (hostname: string): boolean => {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "")
  return h === "127.0.0.1" || h === "localhost" || h === "::1"
}

export const admitMcpEndpointUrl = (params: {
  readonly rawUrl: string
  readonly allowLoopbackDev: boolean
}): McpProxyPolicyDecision & { readonly normalizedUrl?: string | undefined } => {
  const trimmed = params.rawUrl.trim()
  if (trimmed.length === 0 || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    return {
      ok: false,
      code: "invalid_url",
      status: 400,
      message: "MCP server URL must be a valid non-empty URL without control characters."
    }
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return {
      ok: false,
      code: "invalid_url",
      status: 400,
      message: "Invalid MCP server URL."
    }
  }

  const hasEmbeddedCredentials = parsed.username.length > 0 || parsed.password.length > 0
  if (hasEmbeddedCredentials) {
    return {
      ok: false,
      code: "credentials_blocked",
      status: 400,
      message: "MCP server URL must not contain embedded username or password credentials."
    }
  }

  const isHttps = parsed.protocol === "https:"
  const isHttp = parsed.protocol === "http:"
  const loopback = isLoopbackHost(parsed.hostname)
  const isHttpLoopback = isHttp && loopback
  const privateOrMeta = isPrivateOrMetadataHost(parsed.hostname)

  if (privateOrMeta && !isHttpLoopback) {
    return {
      ok: false,
      code: "ssrf_blocked",
      status: 403,
      message: `MCP endpoint host '${parsed.hostname}' is blocked by SSRF policy.`
    }
  }
  if (isHttps) {
    if (privateOrMeta) {
      return {
        ok: false,
        code: "ssrf_blocked",
        status: 403,
        message: `MCP endpoint host '${parsed.hostname}' is blocked by SSRF policy.`
      }
    }
    return { ok: true, normalizedUrl: parsed.toString() }
  }
  if (isHttpLoopback && params.allowLoopbackDev) {
    return { ok: true, normalizedUrl: parsed.toString() }
  }
  return {
    ok: false,
    code: "insecure_scheme",
    status: 400,
    message: "Remote MCP server URL must use https:// (loopback http:// allowed only in dev/test)."
  }
}

export const resolveMcpToolRequiredEffect = (params: {
  readonly readOnlyHint: boolean
  readonly destructiveHint: boolean
  readonly requireManageForDestructive: boolean
}): ActionEffectKind => {
  if (params.destructiveHint && params.requireManageForDestructive) {
    return "manage"
  }
  if (params.readOnlyHint && !params.destructiveHint) {
    return "read"
  }
  return "use"
}

export const admitMcpToolCall = (params: {
  readonly connectionEnabled: boolean
  readonly toolName: string
  readonly toolAllowlist: ReadonlyArray<string>
  readonly toolDenylist: ReadonlyArray<string>
  readonly argumentsBytes: number
}): McpProxyPolicyDecision => {
  if (!params.connectionEnabled) {
    return {
      ok: false,
      code: "connection_disabled",
      status: 403,
      message: "MCP connection is disabled."
    }
  }
  const inDenylist = params.toolDenylist.includes(params.toolName)
  const inAllowlist =
    params.toolAllowlist.length === 0 || params.toolAllowlist.includes(params.toolName)
  if (inDenylist || !inAllowlist) {
    return {
      ok: false,
      code: "tool_forbidden",
      status: 403,
      message: `Tool '${params.toolName}' is not permitted by this MCP connection's policy.`
    }
  }
  if (params.argumentsBytes < 0 || params.argumentsBytes > MCP_ARGS_MAX_BYTES) {
    return {
      ok: false,
      code: "arguments_too_large",
      status: 413,
      message: `Tool arguments exceed maximum size (${MCP_ARGS_MAX_BYTES} bytes).`
    }
  }
  return { ok: true }
}

export const admitMcpResponseSize = (respBytes: number): McpProxyPolicyDecision => {
  if (respBytes < 0 || respBytes > MCP_RESP_MAX_BYTES) {
    return {
      ok: false,
      code: "response_too_large",
      status: 502,
      message: `Remote MCP tool response exceeded maximum size (${MCP_RESP_MAX_BYTES} bytes).`
    }
  }
  return { ok: true }
}
