/**
 * OpenAgents P2P Endpoint Addressing, Biased RTT Path Selection, Bilateral EndpointHooks
 * & Untrusted Sandbox TransferPermit Parity (`@openagentsinc/shared`).
 *
 * Mirrors:
 *   - `vendor/coax/coax/lib/p2p/endpoint_addr.coax`
 *   - `vendor/coax/coax/lib/p2p/path_selector.coax` (#authority, 0 surviving mutants)
 *   - `vendor/coax/coax/lib/p2p/hooks_policy.coax` (#authority, 0 surviving mutants)
 *   - `runtime/cloud/sandbox-p2p-policy.coax` (#authority, 0 surviving mutants)
 *   - `protocols/proto/p2p/*.json`
 */
import { Schema } from "effect"

export const P2P_IPV6_RTT_ADVANTAGE_US = 3_000
export const P2P_RTT_SWITCHING_MIN_US = 5_000
export const P2P_GOOD_ENOUGH_RTT_US = 10_000
export const P2P_HOLEPUNCH_COOLDOWN_MS = 5_000
export const P2P_MAX_TRANSFER_BYTES = 8_589_934_592 // 8 GiB
export const P2P_MAX_PERMIT_TTL_MS = 300_000 // 5 min

export const P2P_ALPN = {
  INFER: "/openagents/infer/1",
  BLOB: "/openagents/blob/1",
  WORKSPACE: "/openagents/workspace/1",
  ACP: "/openagents/acp/1",
  PYLON_DILOCO: "/openagents/pylon-diloco/1",
  GIT_SYNC: "/openagents/git-sync/1",
  HOST_CTL: "/openagents/host-ctl/1",
  PSIONIC_BLOB: "/openagents/psionic-blob/1"
} as const

export type P2pAlpn = (typeof P2P_ALPN)[keyof typeof P2P_ALPN]

export const P2pAlpnSchema = Schema.Literals([
  P2P_ALPN.INFER,
  P2P_ALPN.BLOB,
  P2P_ALPN.WORKSPACE,
  P2P_ALPN.ACP,
  P2P_ALPN.PYLON_DILOCO,
  P2P_ALPN.GIT_SYNC,
  P2P_ALPN.HOST_CTL,
  P2P_ALPN.PSIONIC_BLOB
])

export const P2pTransportAddrKindSchema = Schema.Literals(["ipv4", "ipv6", "relay", "custom"])
export type P2pTransportAddrKind = typeof P2pTransportAddrKindSchema.Type

export const P2pTransportAddrSchema = Schema.Struct({
  kind: P2pTransportAddrKindSchema,
  ip: Schema.optional(Schema.String),
  port: Schema.optional(Schema.Number),
  relayUrl: Schema.optional(Schema.String),
  customAddr: Schema.optional(Schema.String)
})
export type P2pTransportAddr = typeof P2pTransportAddrSchema.Type

export const P2pEndpointAddrSchema = Schema.Struct({
  schema: Schema.Literal("openagents.p2p.endpoint-addr.v1"),
  version: Schema.Literal(1),
  endpointIdHex: Schema.String,
  pqKemSha256Hex: Schema.optional(Schema.String),
  addrs: Schema.Array(P2pTransportAddrSchema)
})
export type P2pEndpointAddr = typeof P2pEndpointAddrSchema.Type

export const P2pTransferRoleSchema = Schema.Literals(["send", "recv"])
export type P2pTransferRole = typeof P2pTransferRoleSchema.Type

export const P2pTransferPermitSchema = Schema.Struct({
  schema: Schema.Literal("openagents.p2p.transfer-permit.v1"),
  version: Schema.Literal(1),
  permitId: Schema.String,
  projectId: Schema.String,
  role: P2pTransferRoleSchema,
  alpn: Schema.Literal(P2P_ALPN.BLOB),
  localEndpointIdHex: Schema.String,
  peerEndpointIdHex: Schema.String,
  bep52RootHex: Schema.String,
  maxBytes: Schema.Number,
  issuedAtMs: Schema.Number,
  expiresAtMs: Schema.Number,
  brainPubkeyHex: Schema.String,
  brainSigHex: Schema.String
})
export type P2pTransferPermit = typeof P2pTransferPermitSchema.Type

export const P2pBlobStreamManifestSchema = Schema.Struct({
  schema: Schema.Literal("openagents.p2p.blob-stream.v1"),
  version: Schema.Literal(1),
  hashKind: Schema.Literals(["bep52_sha256", "blake3_bao"]),
  rootHex: Schema.String,
  totalBytes: Schema.Number,
  chunkBytes: Schema.Literals([1024, 16384]),
  chunkCount: Schema.Number,
  fileName: Schema.optional(Schema.String)
})
export type P2pBlobStreamManifest = typeof P2pBlobStreamManifestSchema.Type

const HEX64_RE = /^[0-9a-f]{64}$/
const ZERO64 = "0".repeat(64)
const CUSTOM_ADDR_RE = /^([0-9a-f]{1,16})_([0-9a-f]{0,60})$/

export const isValidEndpointIdHex = (hex: string): boolean =>
  HEX64_RE.test(hex) && hex !== ZERO64

export const parseCustomAddr = (
  text: string
): { readonly transportId: bigint; readonly dataHex: string } | null => {
  const m = CUSTOM_ADDR_RE.exec(text)
  if (!m) return null
  const idHex = m[1]
  const dataHex = m[2]
  if (!idHex || dataHex === undefined || (dataHex.length & 1) !== 0) return null
  return { transportId: BigInt(`0x${idHex}`), dataHex }
}

export const formatCustomAddr = (transportId: bigint, dataHex: string): string => {
  if (transportId < 0n) throw new Error("CustomAddr transportId must be non-negative")
  const norm = dataHex.toLowerCase()
  if ((norm.length & 1) !== 0 || norm.length > 60 || (norm.length > 0 && !/^[0-9a-f]+$/.test(norm))) {
    throw new Error("Invalid CustomAddr dataHex")
  }
  return `${transportId.toString(16)}_${norm}`
}

export interface P2pPathCandidate {
  readonly active: boolean
  readonly kind: P2pTransportAddrKind | "invalid"
  readonly rttUs: number
}

export type P2pPathTier = 0 | 1 | 2 // 0=Primary, 1=Backup, 2=Invalid

export const classifyPathTier = (kind: P2pPathCandidate["kind"]): P2pPathTier => {
  if (kind === "ipv4" || kind === "ipv6" || kind === "custom") return 0
  if (kind === "relay") return 1
  return 2
}

export const computeBiasedRttUs = (kind: P2pPathCandidate["kind"], rttUs: number): number =>
  kind === "ipv6" ? rttUs - P2P_IPV6_RTT_ADVANTAGE_US : rttUs

export const shouldSwitchPath = (
  hasCurrent: boolean,
  curTier: P2pPathTier,
  curBiasedUs: number,
  candTier: P2pPathTier,
  candBiasedUs: number
): boolean => {
  if (candTier >= 2 || candTier < 0) return false
  if (!hasCurrent) return true
  if (candTier < curTier) return true
  if (candTier > curTier) return false
  return candBiasedUs + P2P_RTT_SWITCHING_MIN_US <= curBiasedUs
}

export const selectBestP2pPath = (
  paths: ReadonlyArray<P2pPathCandidate>,
  currentIdx: number
): number => {
  let bestIdx = -1
  let bestTier: P2pPathTier = 2
  let bestBiased = 0

  for (let i = 0; i < paths.length; i++) {
    const p = paths[i]
    if (!p || !p.active || p.rttUs < 0) continue
    const t = classifyPathTier(p.kind)
    if (t === 2) continue
    const b = computeBiasedRttUs(p.kind, p.rttUs)
    if (bestIdx < 0 || t < bestTier || (t === bestTier && b < bestBiased)) {
      bestIdx = i
      bestTier = t
      bestBiased = b
    }
  }
  if (bestIdx < 0) return -1

  let hasCur = false
  let curTier: P2pPathTier = 2
  let curBiased = 0
  if (currentIdx >= 0 && currentIdx < paths.length) {
    const cp = paths[currentIdx]
    if (cp && cp.active && cp.rttUs >= 0) {
      hasCur = true
      curTier = classifyPathTier(cp.kind)
      curBiased = computeBiasedRttUs(cp.kind, cp.rttUs)
    }
  }
  if (!hasCur) return bestIdx
  if (bestIdx === currentIdx) return currentIdx
  return shouldSwitchPath(true, curTier, curBiased, bestTier, bestBiased) ? bestIdx : currentIdx
}

export const shouldTriggerHolepunch = (opts: {
  readonly hasSelectedPrimary: boolean
  readonly selectedRttUs: number
  readonly candidatesChanged: boolean
  readonly hasLastAttempt: boolean
  readonly nowMs: number
  readonly lastAttemptMs: number
}): boolean => {
  if (
    opts.hasSelectedPrimary &&
    opts.selectedRttUs >= 0 &&
    opts.selectedRttUs <= P2P_GOOD_ENOUGH_RTT_US
  ) {
    return false
  }
  if (opts.candidatesChanged || !opts.hasLastAttempt) return true
  return opts.nowMs - opts.lastAttemptMs >= P2P_HOLEPUNCH_COOLDOWN_MS
}

export type P2pHookDecision = "accept" | "reject"
export type P2pIncomingFilterDecision = "accept" | "retry" | "reject" | "ignore"
export type P2pTransferDecision = "allow" | "ask" | "deny"

const KNOWN_ALPNS: ReadonlySet<string> = new Set(Object.values(P2P_ALPN))

export const evaluateBeforeConnectHook = (opts: {
  readonly alpn: string
  readonly hasValidRemoteId: boolean
  readonly hasAnyTransportAddr: boolean
  readonly requirePeerAllowlist: boolean
  readonly peerInAllowlist: boolean
  readonly peerBlocklisted: boolean
}): P2pHookDecision => {
  if (!KNOWN_ALPNS.has(opts.alpn)) return "reject"
  if (!opts.hasValidRemoteId || !opts.hasAnyTransportAddr || opts.peerBlocklisted) return "reject"
  if (opts.requirePeerAllowlist && !opts.peerInAllowlist) return "reject"
  return "accept"
}

export const evaluateAfterHandshakeHook = (opts: {
  readonly alpn: string
  readonly alpnSupportedByRouter: boolean
  readonly remoteIdVerified: boolean
  readonly peerBlocklisted: boolean
  readonly requirePqKex: boolean
  readonly pqKexVerified: boolean
  readonly requireBilateralPermit: boolean
  readonly bilateralPermitValid: boolean
  readonly requirePeerAllowlist: boolean
  readonly peerInAllowlist: boolean
}): P2pHookDecision => {
  if (!KNOWN_ALPNS.has(opts.alpn)) return "reject"
  if (!opts.alpnSupportedByRouter || !opts.remoteIdVerified || opts.peerBlocklisted) return "reject"
  if (opts.requirePqKex && !opts.pqKexVerified) return "reject"
  if (opts.requireBilateralPermit && !opts.bilateralPermitValid) return "reject"
  if (opts.requirePeerAllowlist && !opts.peerInAllowlist) return "reject"
  return "accept"
}

export const evaluateIncomingFilter = (opts: {
  readonly sourceBlocklisted: boolean
  readonly activeConns: number
  readonly maxConns: number
  readonly underLoadPressure: boolean
  readonly requireAddrValidation: boolean
  readonly remoteAddrValidated: boolean
}): P2pIncomingFilterDecision => {
  if (opts.sourceBlocklisted) return "ignore"
  if (opts.activeConns < 0 || opts.activeConns >= opts.maxConns) return "reject"
  if ((opts.underLoadPressure || opts.requireAddrValidation) && !opts.remoteAddrValidated) {
    return "retry"
  }
  return "accept"
}

/**
 * Exact TypeScript parity with `#authority runtime/cloud/sandbox-p2p-policy.coax::sp2p_admit_transfer_permit`.
 */
export const admitSandboxTransferPermit = (opts: {
  readonly brainSigValid: boolean
  readonly sameProjectScope: boolean
  readonly peerIdMatchesPermit: boolean
  readonly permitRole: P2pTransferRole | string
  readonly expectedRole: P2pTransferRole
  readonly alpnIsBlob: boolean
  readonly hasValidBep52Root: boolean
  readonly requestedBytes: number
  readonly permitMaxBytes: number
  readonly nowMs: number
  readonly issuedMs: number
  readonly expiresMs: number
  readonly sessionTainted: boolean
  readonly containsSecretFiles: boolean
  readonly taintExplicitlyApproved: boolean
}): P2pTransferDecision => {
  if (!opts.brainSigValid || !opts.sameProjectScope || !opts.peerIdMatchesPermit) return "deny"
  if (opts.expectedRole !== "send" && opts.expectedRole !== "recv") return "deny"
  if (opts.permitRole !== opts.expectedRole) return "deny"
  if (!opts.alpnIsBlob || !opts.hasValidBep52Root || opts.containsSecretFiles) return "deny"
  if (opts.permitMaxBytes <= 0 || opts.permitMaxBytes > P2P_MAX_TRANSFER_BYTES) return "deny"
  if (opts.requestedBytes <= 0 || opts.requestedBytes > opts.permitMaxBytes) return "deny"
  if (opts.issuedMs <= 0 || opts.expiresMs <= opts.issuedMs) return "deny"
  if (opts.expiresMs - opts.issuedMs > P2P_MAX_PERMIT_TTL_MS) return "deny"
  if (opts.nowMs < opts.issuedMs || opts.nowMs > opts.expiresMs) return "deny"
  if (opts.sessionTainted && !opts.taintExplicitlyApproved) return "ask"
  return "allow"
}

/**
 * Canonical signing payload for Brain-signed `openagents.p2p.transfer-permit.v1`.
 * Shared between Brain (`TransferCoordinator`) and both untrusted sandboxes.
 */
export const canonicalTransferPermitMessage = (
  permit: Omit<P2pTransferPermit, "brainSigHex">
): string =>
  [
    "openagents.p2p.transfer-permit.v1",
    permit.permitId,
    permit.projectId,
    permit.role,
    permit.alpn,
    permit.localEndpointIdHex.toLowerCase(),
    permit.peerEndpointIdHex.toLowerCase(),
    permit.bep52RootHex.toLowerCase(),
    String(permit.maxBytes),
    String(permit.issuedAtMs),
    String(permit.expiresAtMs),
    permit.brainPubkeyHex.toLowerCase()
  ].join("\n")
