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
export const HOST_INFER_TUNNEL_SCHEMA_ID = "openagents.host.infer-tunnel.v1" as const
export const DEFAULT_HOST_TAILNET_RPC_PORT = 47109 as const
export const DEFAULT_HOST_INFER_GATEWAY_PORT = 47110 as const
export const CLOUD_TUNNEL_INVITE_PREFIX = "oat1_" as const

/**
 * Product-wide Agent Q lock (#14457): keep the agent picker visible, disable
 * every non-Agent-Q model/agent option, and coerce all chat selection paths
 * to `agent-q/agent-q`.
 */
export const AGENT_Q_ONLY_MODE = true as const
export const CANONICAL_AGENT_Q_MODEL_ID = "agent-q/agent-q" as const

export const isCanonicalAgentQModelId = (raw: string | null | undefined): boolean => {
  const lower = (raw ?? "").trim().toLowerCase()
  return (
    lower === "q" ||
    lower === "oa:q" ||
    lower === "agent-q" ||
    lower === "agent q" ||
    lower === CANONICAL_AGENT_Q_MODEL_ID ||
    lower.startsWith("agent-q/")
  )
}

export const coerceToAgentQModel = (_raw?: string | null | undefined): string =>
  CANONICAL_AGENT_Q_MODEL_ID

export const QInferenceTransportKind = Schema.Literals([
  "local_loopback",
  "tailscale_direct",
  "tailscale_https",
  "host_relay",
  "e2ee_tunnel",
  "direct_https_pinned"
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

export const QSplitTrustTier = Schema.Literals([
  "local_process",
  "owner_tailnet",
  "external_cloud"
])
export type QSplitTrustTier = typeof QSplitTrustTier.Type

export const QCloudAttestationKind = Schema.Literals([
  "none",
  "tdx",
  "sev_snp",
  "nvidia_cc"
])
export type QCloudAttestationKind = typeof QCloudAttestationKind.Type

export const QCloudTunnelInvite = Schema.Struct({
  v: Schema.Literal(1),
  /** Stateless rendezvous relay origin (`https://<fqdn>` or local loopback test relay). */
  r: Schema.String,
  /** 128-bit lowercase hex session routing ID. */
  s: Schema.String,
  /** 32-byte X25519 host public key (64 lowercase hex chars). */
  h: Schema.String,
  /** 256-bit one-time Phase-1 claim secret (64 lowercase hex chars, burned on first claim). */
  k: Schema.String,
  /** Claim window expiration timestamp in epoch milliseconds. */
  exp: Schema.Number,
  label: Schema.optional(Schema.String),
  zdr: Schema.optional(Schema.Boolean),
  att: Schema.optional(QCloudAttestationKind),
  /** Optional base64url-encoded 1184-byte FIPS 203 ML-KEM-768 encapsulation key for hybrid PQ KEX (#14442 Wave P2). */
  pq: Schema.optional(Schema.String),
  /** If true, host refuses classical X25519-only v1 downgrade and requires hybrid X25519+ML-KEM-768. */
  pqRequired: Schema.optional(Schema.Boolean)
})
export type QCloudTunnelInvite = typeof QCloudTunnelInvite.Type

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
    tunnelRelayOrigin: Schema.optional(Schema.String),
    tlsSpkiSha256: Schema.optional(Schema.String),
    trustTier: Schema.optional(QSplitTrustTier),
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

export type QSplitTargetUrlClass =
  | "deny"
  | "loopback"
  | "tailnet_direct"
  | "tailnet_https"
  | "e2ee_tunnel"
  | "direct_https_pinned"
export type QSplitDecision = "allow" | "ask" | "deny"
export type QSplitEgressVerdict = "deny" | "ask" | "allow_raw" | "allow_scrub"
export type QSplitFailoverAction = "error" | "prompt" | "use_local"

export interface ClassifyInferenceBaseUrlOptions {
  /** Admits public non-Tailscale `https://<fqdn>` origins as `"direct_https_pinned"` (still rejects IPs, private/internal domains, userinfo, and HTTP). */
  readonly allowPinnedHttps?: boolean | undefined
  /** Admits RFC-2606 non-routable virtual E2EE tunnel origins (`https://<32-hex-sid>.oa-tunnel.invalid`) as `"e2ee_tunnel"`. */
  readonly allowE2eeTunnel?: boolean | undefined
}

export const E2EE_TUNNEL_VIRTUAL_HOST_SUFFIX = ".oa-tunnel.invalid" as const

export const makeE2eeTunnelVirtualOrigin = (sessionId: string): string => {
  const clean = sessionId.trim().toLowerCase()
  if (!/^[0-9a-f]{32}$/.test(clean)) {
    throw new Error("E2EE tunnel session ID must be 32 lowercase hex characters.")
  }
  return `https://${clean}${E2EE_TUNNEL_VIRTUAL_HOST_SUFFIX}`
}

export const isE2eeTunnelVirtualHostname = (rawHost: string): boolean => {
  const host = rawHost.trim().toLowerCase().replace(/\.$/, "")
  return /^[0-9a-f]{32}\.oa-tunnel\.invalid$/.test(host)
}

const RESERVED_PRIVATE_DOMAIN_SUFFIXES = [
  ".local",
  ".localhost",
  ".internal",
  ".localdomain",
  ".lan",
  ".home.arpa",
  ".invalid",
  ".example",
  ".test",
  ".ts.net"
] as const

/**
 * Returns true strictly for public internet DNS hostnames suitable for pinned HTTPS
 * cloud GPU endpoints or relay origins. Rejects IPv4/IPv6 literals, single-label
 * intranet names, cloud metadata hostnames (`metadata.google.internal`), `.local`,
 * `.internal`, and `.ts.net` (which is classified separately as `tailnet_https`).
 */
export const isPublicHttpsHostname = (rawHost: string): boolean => {
  const host = rawHost.trim().toLowerCase().replace(/\.$/, "")
  if (host.length < 4 || host.length > 253) return false
  if (host.includes(":") || host.includes("[") || host.includes("]")) return false
  if (host === "localhost" || host === "metadata" || host === "metadata.google.internal") return false
  for (const suffix of RESERVED_PRIVATE_DOMAIN_SUFFIXES) {
    if (host.endsWith(suffix)) return false
  }
  const labels = host.split(".")
  if (labels.length < 2) return false
  // Reject IPv4 literals (all-numeric TLD or dotted quads)
  const tld = labels[labels.length - 1]!
  if (!/^[a-z]{2,63}$/.test(tld)) return false
  return labels.every((lbl) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(lbl))
}

export const isValidTunnelRelayOrigin = (
  rawOrigin: string,
  opts?: { readonly allowLoopback?: boolean | undefined }
): boolean => {
  const trimmed = rawOrigin.trim()
  if (trimmed.length === 0 || trimmed.length > 256) return false
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return false
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) return false
  if (parsed.search.length > 0 || parsed.hash.length > 0) return false
  if (parsed.pathname !== "" && parsed.pathname !== "/") return false
  const hostname = parsed.hostname.toLowerCase()
  if (parsed.protocol === "https:") {
    return isPublicHttpsHostname(hostname) || isTailscaleMagicDnsHostname(hostname)
  }
  if (parsed.protocol === "http:" && opts?.allowLoopback !== false) {
    return hostname === "127.0.0.1" || hostname === "localhost"
  }
  return false
}

const bytesToBase64Url = (bytes: Uint8Array): string => {
  let binary = ""
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!)
  }
  const b64 =
    typeof Buffer !== "undefined"
      ? Buffer.from(bytes).toString("base64")
      : btoa(binary)
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "")
}

const base64UrlToBytes = (raw: string): Uint8Array | null => {
  if (!/^[A-Za-z0-9_-]+$/.test(raw)) return null
  const padLen = (4 - (raw.length % 4)) % 4
  const b64 = raw.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat(padLen)
  try {
    if (typeof Buffer !== "undefined") {
      return new Uint8Array(Buffer.from(b64, "base64"))
    }
    const bin = atob(b64)
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out
  } catch {
    return null
  }
}

export const validateCloudTunnelInvite = (
  invite: QCloudTunnelInvite,
  opts?: { readonly allowLoopbackRelay?: boolean | undefined }
): QCloudTunnelInvite => {
  if (invite.v !== 1) {
    throw new Error(`Unsupported cloud tunnel invite version: ${String(invite.v)}`)
  }
  const normalizedOrigin = invite.r.trim().replace(/\/+$/, "")
  if (!isValidTunnelRelayOrigin(normalizedOrigin, { allowLoopback: opts?.allowLoopbackRelay })) {
    throw new Error(`Disallowed tunnel relay origin: ${invite.r}`)
  }
  const s = invite.s.trim().toLowerCase()
  if (!/^[0-9a-f]{32}$/.test(s)) {
    throw new Error("Invalid tunnel invite sessionId (expected 32 lowercase hex chars).")
  }
  const h = invite.h.trim().toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(h)) {
    throw new Error("Invalid tunnel invite hostPubkey (expected 64 lowercase hex chars).")
  }
  const k = invite.k.trim().toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(k)) {
    throw new Error("Invalid tunnel invite claimSecret (expected 64 lowercase hex chars).")
  }
  if (!Number.isSafeInteger(invite.exp) || invite.exp <= 0) {
    throw new Error("Invalid tunnel invite expiration timestamp.")
  }
  const label =
    typeof invite.label === "string" && invite.label.trim().length > 0
      ? invite.label.trim().slice(0, 128)
      : undefined
  return {
    v: 1,
    r: normalizedOrigin,
    s,
    h,
    k,
    exp: invite.exp,
    ...(label !== undefined ? { label } : {}),
    ...(typeof invite.zdr === "boolean" ? { zdr: invite.zdr } : {}),
    ...(invite.att !== undefined ? { att: invite.att } : {}),
    ...(typeof invite.pq === "string" && invite.pq.trim().length > 0 ? { pq: invite.pq.trim() } : {}),
    ...(typeof invite.pqRequired === "boolean" ? { pqRequired: invite.pqRequired } : {})
  }
}

export const encodeCloudTunnelInvite = (
  invite: QCloudTunnelInvite,
  opts?: { readonly allowLoopbackRelay?: boolean | undefined }
): string => {
  const valid = validateCloudTunnelInvite(invite, opts)
  const json = JSON.stringify(valid)
  const bytes = new TextEncoder().encode(json)
  return `${CLOUD_TUNNEL_INVITE_PREFIX}${bytesToBase64Url(bytes)}`
}

export const decodeCloudTunnelInvite = (
  rawInvite: string,
  opts?: { readonly allowLoopbackRelay?: boolean | undefined }
): QCloudTunnelInvite => {
  const trimmed = rawInvite.trim()
  if (trimmed.length <= CLOUD_TUNNEL_INVITE_PREFIX.length || trimmed.length > 4096) {
    throw new Error("Invalid oat1_ cloud tunnel invite length.")
  }
  if (!trimmed.startsWith(CLOUD_TUNNEL_INVITE_PREFIX)) {
    throw new Error(`Cloud tunnel invite must start with "${CLOUD_TUNNEL_INVITE_PREFIX}".`)
  }
  const payloadBytes = base64UrlToBytes(trimmed.slice(CLOUD_TUNNEL_INVITE_PREFIX.length))
  if (!payloadBytes || payloadBytes.length === 0) {
    throw new Error("Malformed base64url payload in oat1_ cloud tunnel invite.")
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder().decode(payloadBytes))
  } catch {
    throw new Error("Malformed JSON payload in oat1_ cloud tunnel invite.")
  }
  const decoded = Schema.decodeUnknownSync(QCloudTunnelInvite)(parsed)
  return validateCloudTunnelInvite(decoded, opts)
}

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
 * Non-Tailscale cloud endpoints (`direct_https_pinned`, `e2ee_tunnel`) are ONLY admitted
 * when explicitly enabled via `opts`.
 */
export const classifyInferenceBaseUrl = (
  rawBaseUrl: string,
  opts?: ClassifyInferenceBaseUrlOptions
): QSplitTargetUrlClass => {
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
    if (opts?.allowE2eeTunnel === true && isE2eeTunnelVirtualHostname(hostname)) {
      return "e2ee_tunnel"
    }
    if (opts?.allowPinnedHttps === true && isPublicHttpsHostname(hostname)) {
      return "direct_https_pinned"
    }
    return "deny"
  }
  return "deny"
}

export interface QCloudAttestationClaim {
  readonly kind: QCloudAttestationKind
  readonly reportDataSha256?: string | undefined
  readonly quoteBase64?: string | undefined
}

export type QCloudTrustTierClassification = "deny" | "external_cloud" | "confidential_cloud"

/**
 * Mirrors `runtime/agent/q_split_routing.coax::q_split_admit_cloud_attestation` (#14414 Wave C4).
 * Never silently downgrades a forged/unbound hardware attestation claim — strictly denies it.
 */
export const admitCloudAttestation = (input: {
  readonly attKind: QCloudAttestationKind
  readonly quotePresent: boolean
  readonly reportDataBoundToHostSid: boolean
  readonly hwSigVerified: boolean
  readonly zdrVerified: boolean
}): QCloudTrustTierClassification => {
  if (input.attKind === "none") {
    if (input.quotePresent) return "deny"
    return "external_cloud"
  }
  if (input.attKind === "tdx" || input.attKind === "sev_snp" || input.attKind === "nvidia_cc") {
    if (
      !input.quotePresent ||
      !input.reportDataBoundToHostSid ||
      !input.hwSigVerified ||
      !input.zdrVerified
    ) {
      return "deny"
    }
    return "confidential_cloud"
  }
  return "deny"
}

export const defaultTrustTierForTargetClass = (
  targetClass: QSplitTargetUrlClass
): QSplitTrustTier | null => {
  if (targetClass === "loopback") return "local_process"
  if (targetClass === "tailnet_direct" || targetClass === "tailnet_https") return "owner_tailnet"
  if (targetClass === "e2ee_tunnel" || targetClass === "direct_https_pinned") return "external_cloud"
  return null
}

export const admitCloudSplitInferenceTarget = (input: {
  readonly targetClass: QSplitTargetUrlClass
  readonly hasVerifiedHostId: boolean
  readonly hasValidInferGrant: boolean
  readonly grantEpochCurrent: boolean
  readonly sameOwnerTailnetPeer: boolean
  readonly hasPinnedTunnelClaim: boolean
  readonly hasPinnedTlsSpki: boolean
  readonly zdrVerified: boolean
}): QSplitDecision => {
  if (input.targetClass === "loopback") return "allow"
  if (input.targetClass === "tailnet_direct" || input.targetClass === "tailnet_https") {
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
  if (input.targetClass === "e2ee_tunnel") {
    if (
      !input.hasVerifiedHostId ||
      !input.hasValidInferGrant ||
      !input.grantEpochCurrent ||
      !input.hasPinnedTunnelClaim
    ) {
      return "deny"
    }
    return input.zdrVerified ? "allow" : "ask"
  }
  if (input.targetClass === "direct_https_pinned") {
    if (
      !input.hasVerifiedHostId ||
      !input.hasValidInferGrant ||
      !input.grantEpochCurrent ||
      !input.hasPinnedTlsSpki
    ) {
      return "deny"
    }
    return input.zdrVerified ? "allow" : "ask"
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

export const REDACTED_CLOUD_INVITE_PLACEHOLDER = "[REDACTED_CLOUD_INVITE]"

/** Strips any `oat1_<payload>` single-use cloud GPU invite token before logs/history/titles. */
export const redactCloudTunnelInvitesInText = (text: string): string =>
  text.replace(/\boat1_[A-Za-z0-9_-]{12,}\b/g, REDACTED_CLOUD_INVITE_PLACEHOLDER)

export type ParsedInferSlashCommand =
  | { readonly action: "status" }
  | { readonly action: "list" }
  | { readonly action: "help" }
  | { readonly action: "qualify"; readonly target?: string | undefined }
  | { readonly action: "connect"; readonly invite: string; readonly redactedCommand: string }
  | { readonly action: "disconnect" }
  | { readonly action: "set"; readonly target: string }

/**
 * Parses `/infer [list | status | local | auto | <host> | qualify [host] | connect <oat1_...> | disconnect | help]`
 * (#14393 Wave S4 + #14413 Wave C3).
 */
export const parseInferSlashCommand = (rawText: string): ParsedInferSlashCommand | null => {
  const trimmed = rawText.trim()
  if (!/^\/infer(?:\s|$)/i.test(trimmed)) return null
  const rest = trimmed.slice("/infer".length).trim()
  if (!rest || /^status$/i.test(rest)) return { action: "status" }
  if (/^list$/i.test(rest) || /^hosts$/i.test(rest)) return { action: "list" }
  if (/^(?:help|\?)$/i.test(rest)) return { action: "help" }
  if (/^(?:disconnect|off|stop)$/i.test(rest)) return { action: "disconnect" }
  if (/^oat1_[A-Za-z0-9_-]{12,}$/.test(rest)) {
    return {
      action: "connect",
      invite: rest,
      redactedCommand: `/infer connect ${REDACTED_CLOUD_INVITE_PLACEHOLDER}`
    }
  }
  const connectMatch = /^connect(?:\s+(.*))?$/i.exec(rest)
  if (connectMatch) {
    const invite = (connectMatch[1] ?? "").trim()
    return {
      action: "connect",
      invite,
      redactedCommand: invite
        ? `/infer connect ${REDACTED_CLOUD_INVITE_PLACEHOLDER}`
        : "/infer connect"
    }
  }
  const qualMatch = /^qualify(?:\s+(.+))?$/i.exec(rest)
  if (qualMatch) {
    const t = qualMatch[1]?.trim()
    return { action: "qualify", ...(t ? { target: t } : {}) }
  }
  return { action: "set", target: rest }
}

export type ParsedExecSlashCommand =
  | { readonly action: "status" }
  | { readonly action: "list" }
  | { readonly action: "set"; readonly target: string; readonly cwd?: string | undefined }

/** Parses `/exec [list | status | local | <host> [path]]` (#14393 Wave S4). */
export const parseExecSlashCommand = (rawText: string): ParsedExecSlashCommand | null => {
  const trimmed = rawText.trim()
  if (!/^\/exec(?:\s|$)/i.test(trimmed)) return null
  const rest = trimmed.slice("/exec".length).trim()
  if (!rest || /^status$/i.test(rest)) return { action: "status" }
  if (/^list$/i.test(rest) || /^hosts$/i.test(rest)) return { action: "list" }
  const firstSpace = rest.search(/\s+/)
  if (firstSpace < 0) {
    return { action: "set", target: rest }
  }
  const target = rest.slice(0, firstSpace).trim()
  const cwd = rest.slice(firstSpace).trim()
  return { action: "set", target, ...(cwd ? { cwd } : {}) }
}
