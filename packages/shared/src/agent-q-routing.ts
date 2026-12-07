/**
 * Shared Agent Q Split Inference & Tool Execution routing contracts & SSRF-safe
 * target classification (`docs/agent-q/SPLIT_INFERENCE_EXECUTION_SPEC.md`, #14389 Wave S0).
 *
 * Mirrors the `#authority` Coax policy wall in `runtime/agent/q_split_routing.coax`
 * so Desktop, Web, Mobile, CLI, and `@openagentsinc/agent` share identical fail-closed
 * routing schemas and target validation rules.
 */
import { Schema } from "effect"

export const AGENT_Q_SPLIT_ROUTE_SCHEMA_ID = "openagents.agent-q.split-route.v1" as const
export const HOST_INFER_GATEWAY_SCHEMA_ID = "openagents.host.infer-gateway.v1" as const
export const HOST_WORKSPACE_TOOL_SCHEMA_ID = "openagents.host.workspace-tool.v1" as const
export const DEFAULT_HOST_TAILNET_RPC_PORT = 47109 as const
export const DEFAULT_HOST_INFER_GATEWAY_PORT = 47110 as const

export const QInferenceTransportKind = Schema.Literals([
  "local_loopback",
  "tailscale_direct",
  "tailscale_https",
  "host_relay"
])
export type QInferenceTransportKind = typeof QInferenceTransportKind.Type

export const QSplitFailoverPolicy = Schema.Literals([
  "ask",
  "fail_closed",
  "fallback_local"
])
export type QSplitFailoverPolicy = typeof QSplitFailoverPolicy.Type

export const QSecretEgressPolicy = Schema.Literals([
  "scrub_secrets",
  "raw_owner_only"
])
export type QSecretEgressPolicy = typeof QSecretEgressPolicy.Type

export const QInferenceTarget = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("local"),
    variantId: Schema.optional(Schema.String)
  }),
  Schema.Struct({
    kind: Schema.Literal("connected_host"),
    hostId: Schema.String,
    hostLabel: Schema.String,
    modelId: Schema.optional(Schema.String),
    variantId: Schema.optional(Schema.String),
    preferredTransport: Schema.optional(QInferenceTransportKind),
    tailnetAddress: Schema.optional(Schema.String),
    grantId: Schema.optional(Schema.String),
    grantEpoch: Schema.optional(Schema.Number)
  })
])
export type QInferenceTarget = typeof QInferenceTarget.Type

export const QExecutionTarget = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("local"),
    cwd: Schema.String,
    sandbox: Schema.optional(Schema.Literals(["host", "cowork_vm", "tbench_container"]))
  }),
  Schema.Struct({
    kind: Schema.Literal("connected_host"),
    hostId: Schema.String,
    hostLabel: Schema.String,
    cwd: Schema.String,
    grantId: Schema.optional(Schema.String),
    grantEpoch: Schema.optional(Schema.Number),
    sandbox: Schema.optional(Schema.Literals(["host", "tbench_container"]))
  })
])
export type QExecutionTarget = typeof QExecutionTarget.Type

export const QSplitSessionBinding = Schema.Struct({
  version: Schema.Literal(1),
  conversationId: Schema.String,
  inference: QInferenceTarget,
  execution: QExecutionTarget,
  failoverPolicy: QSplitFailoverPolicy,
  secretEgressPolicy: QSecretEgressPolicy,
  updatedAtMs: Schema.Number
})
export type QSplitSessionBinding = typeof QSplitSessionBinding.Type

export type QSplitTargetUrlClass = "deny" | "loopback" | "tailnet_direct" | "tailnet_https"
export type QSplitTrustTier = "local_process" | "owner_tailnet" | "external_cloud"
export type QSplitDecision = "allow" | "ask" | "deny"
export type QSplitEgressVerdict = "deny" | "ask" | "allow_raw" | "allow_scrub"
export type QSplitFailoverAction = "error" | "prompt" | "use_local"

export const isTailscaleIpv4 = (rawIp: string): boolean => {
  const ip = rawIp.trim()
  if (ip.length < 7 || ip.length > 15) return false
  const parts = ip.split(".")
  if (parts.length !== 4) return false
  const octets: Array<number> = []
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return false
    if (part.length > 1 && part.startsWith("0")) return false
    const n = Number.parseInt(part, 10)
    if (!Number.isInteger(n) || n < 0 || n > 255) return false
    octets.push(n)
  }
  return octets[0] === 100 && octets[1]! >= 64 && octets[1]! <= 127
}

export const isTailscaleIpv6 = (rawIp: string): boolean => {
  const clean = rawIp.trim().replace(/^\[/, "").replace(/\]$/, "").toLowerCase()
  if (!clean.includes(":")) return false
  if (!/^[0-9a-f:]+$/.test(clean)) return false
  // Tailscale ULA prefix: fd7a:115c:a1e0::/48
  return clean.startsWith("fd7a:115c:a1e0:")
}

export const isTailscaleMagicDnsHostname = (rawHost: string): boolean => {
  const host = rawHost.trim().toLowerCase().replace(/\.$/, "")
  if (host.length < 8 || host.length > 253) return false
  if (!host.endsWith(".ts.net")) return false
  const labels = host.split(".")
  if (labels.length < 3) return false
  return labels.every((lbl) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(lbl))
}

/**
 * Classifies an inference base URL strictly matching `runtime/agent/q_split_routing.coax`.
 * Fail-closed: rejects credentials/userinfo, link-local (169.254.0.0/16, fe80::/10),
 * 0.0.0.0, RFC1918 LAN, public plaintext HTTP, and malformed URLs.
 */
export const classifyInferenceBaseUrl = (rawBaseUrl: string): QSplitTargetUrlClass => {
  const trimmed = rawBaseUrl.trim()
  if (trimmed.length === 0) return "deny"
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return "deny"
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    return "deny"
  }
  const hostname = parsed.hostname.toLowerCase()
  if (parsed.protocol === "http:") {
    if (hostname === "127.0.0.1" || hostname === "localhost") {
      return "loopback"
    }
    if (isTailscaleIpv4(hostname) || isTailscaleIpv6(hostname)) {
      return "tailnet_direct"
    }
    return "deny"
  }
  if (parsed.protocol === "https:") {
    if (isTailscaleMagicDnsHostname(hostname)) {
      return "tailnet_https"
    }
    return "deny"
  }
  return "deny"
}

export const admitSplitInferenceTarget = (input: {
  readonly targetClass: QSplitTargetUrlClass
  readonly hasVerifiedHostId: boolean
  readonly hasValidInferGrant: boolean
  readonly grantEpochCurrent: boolean
  readonly sameOwnerTailnetPeer: boolean
}): QSplitDecision => {
  if (input.targetClass === "loopback") return "allow"
  if (input.targetClass !== "tailnet_direct" && input.targetClass !== "tailnet_https") {
    return "deny"
  }
  if (
    !input.hasVerifiedHostId ||
    !input.hasValidInferGrant ||
    !input.grantEpochCurrent ||
    !input.sameOwnerTailnetPeer
  ) {
    return "deny"
  }
  return "allow"
}

export const admitSplitEgress = (input: {
  readonly trustTier: QSplitTrustTier
  readonly sessionTainted: boolean
  readonly secretScrubEnabled: boolean
  readonly operatorRawOverride: boolean
}): QSplitEgressVerdict => {
  if (input.trustTier === "local_process") return "allow_raw"
  if (input.trustTier === "owner_tailnet") {
    if (input.secretScrubEnabled) return "allow_scrub"
    if (!input.operatorRawOverride) return "deny"
    return input.sessionTainted ? "ask" : "allow_raw"
  }
  if (input.trustTier === "external_cloud") {
    if (input.sessionTainted) return "ask"
    return input.secretScrubEnabled ? "allow_scrub" : "ask"
  }
  return "deny"
}

export const decideSplitFailover = (input: {
  readonly policy: QSplitFailoverPolicy
  readonly localInstalled: boolean
  readonly tokensEmitted: number
  readonly targetIsPaidCloud: boolean
}): QSplitFailoverAction => {
  if (input.targetIsPaidCloud) return "error"
  if (input.policy === "fail_closed") return "error"
  if (input.policy === "ask") return "prompt"
  if (input.policy === "fallback_local") {
    return input.localInstalled && input.tokensEmitted === 0 ? "use_local" : "prompt"
  }
  return "error"
}

export const makeDefaultSplitSessionBinding = (
  conversationId: string,
  cwd: string,
  nowMs = Date.now()
): QSplitSessionBinding => ({
  version: 1,
  conversationId,
  inference: { kind: "local" },
  execution: { kind: "local", cwd, sandbox: "host" },
  failoverPolicy: "ask",
  secretEgressPolicy: "scrub_secrets",
  updatedAtMs: Math.max(0, Math.floor(nowMs))
})
