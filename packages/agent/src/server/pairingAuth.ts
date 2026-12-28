/**
 * Mode-1 Host Pairing, Stateless 400-Day HMAC Session Tokens, 1-Hour Exact-Path
 * Media File Tickets, Preview-Bot-Safe Connect Redirects, and `pairedRequest`
 * Principal Classification (`OPC-16`..`OPC-23`).
 *
 * Pure synchronous / Effect-free helpers (`0` interior `Effect.run*`, `0` cloud URLs).
 */
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { validateDevicePushPublicKey } from "@openagentsinc/shared/notify-relay.ts"

export const DEFAULT_SERVICE_PORT_POSIX = 49375 as const // 0xC0DF (+1 from OpenCode 0xC0DE)
export const DEFAULT_SERVICE_PORT_WIN32 = 28895 as const // 0x70DF (avoids WinNAT 44620-65535)
export const PAIRED_SESSION_TTL_SECONDS = 400 * 24 * 60 * 60 // 400 days
export const FILE_TICKET_TTL_SECONDS = 60 * 60 // 1 hour
export const PAIRING_CODE_TTL_MS = 5 * 60 * 1000 // 5 minutes

const SESSION_HMAC_LABEL = "psionic-session-v1"
const FILE_TICKET_HMAC_LABEL = "psionic-file-v1"
const HOST_PROOF_PREFIX = "psionic-host-proof-v1"
const HOST_PROOF_CHALLENGE_RE = /^[A-Za-z0-9_-]{16,64}$/
const ED25519_SPKI_DER_PREFIX = Buffer.from([
  0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00
])
const HUMAN_CONFIRM_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
const COMPARE_KEY = crypto.randomBytes(32)

export type ServerCallerKind = "local_owner" | "paired_remote"

export type VerifiedServerPrincipal =
  | {
      readonly ok: true
      readonly callerKind: "local_owner"
    }
  | {
      readonly ok: true
      readonly callerKind: "paired_remote"
      readonly deviceId: string
      readonly expiresAtMs: number
    }
  | {
      readonly ok: false
      readonly reason: "missing" | "invalid" | "expired" | "revoked"
    }

export type PairingCandidateRouteKind = "lan" | "tailscale" | "blind_tunnel" | "custom"

export interface PairingCandidateUrl {
  readonly kind: PairingCandidateRouteKind
  readonly url: string
}

export interface MintedPairingOffer {
  readonly code: string
  readonly confirmationCode: string
  readonly hostId: string
  readonly hostName: string
  readonly hostPublicKeySpki: string
  readonly expiresAtMs: number
  readonly expiresAt: string
  readonly candidateUrls: ReadonlyArray<PairingCandidateUrl>
  readonly pairUri: string
  readonly webConnectUrl: string
}

export interface PairedDeviceRecord {
  readonly deviceId: string
  readonly deviceName: string
  readonly pairedAt: string
  readonly expiresAt: string
  readonly pushNotifyUrl?: string | undefined
  readonly pushPublicKey?: string | undefined
}

export interface RedeemedPairingResult {
  readonly ok: true
  readonly serverId: string
  readonly hostName: string
  readonly hostPublicKeySpki: string
  readonly platform: string
  readonly version: string
  readonly deviceId: string
  readonly sessionToken: string
  readonly expiresAt: string
  readonly candidateUrls: ReadonlyArray<PairingCandidateUrl>
}

export interface PersistedHostIdentity {
  readonly schemaVersion: 1
  readonly algorithm: "Ed25519"
  readonly publicKeySpkiBase64Url: string
  readonly privateKeyPem: string
  readonly createdAt: string
}

export interface HostIdentityKeyPair {
  readonly publicKeySpkiBase64Url: string
  readonly publicKeyRaw32: Buffer
  readonly privateKeyPem: string
  readonly privateKey: crypto.KeyObject
}

export function resolveDefaultServicePort(platform: NodeJS.Platform = process.platform): number {
  return platform === "win32" ? DEFAULT_SERVICE_PORT_WIN32 : DEFAULT_SERVICE_PORT_POSIX
}

function constantTimeEqualStrings(a: string, b: string): boolean {
  const da = crypto.createHmac("sha256", COMPARE_KEY).update(a, "utf8").digest()
  const db = crypto.createHmac("sha256", COMPARE_KEY).update(b, "utf8").digest()
  return crypto.timingSafeEqual(da, db)
}

function deriveLabeledKey(masterSecret: string, label: string): Buffer {
  return crypto.createHmac("sha256", Buffer.from(masterSecret, "utf8")).update(label, "utf8").digest()
}

/**
 * Strips Unicode Bidi overrides (`U+061C`, `U+200E..200F`, `U+202A..202E`, `U+2066..2069`)
 * and ASCII/C1 control characters so pairing UIs never display spoofed host names (`OPC-17`).
 */
export function sanitizePairingHostName(raw: string | undefined): string {
  const cleaned = (raw ?? "")
    .replace(/[\u0000-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, "")
    .trim()
    .slice(0, 64)
  return cleaned.length > 0 ? cleaned : "Psionic Host"
}

export function issuePairedSessionToken(options: {
  readonly masterSecret: string
  readonly deviceId: string
  readonly nowMs?: number | undefined
  readonly ttlSeconds?: number | undefined
}): { readonly token: string; readonly expiresAtMs: number; readonly expiresAt: string } {
  const secret = options.masterSecret.trim()
  if (secret.length === 0) {
    throw new Error("Master server secret is required to issue paired session tokens")
  }
  const deviceId = options.deviceId.trim()
  if (!/^[a-zA-Z0-9_-]{4,64}$/.test(deviceId)) {
    throw new Error(`Invalid deviceId '${deviceId}'`)
  }
  const nowMs = options.nowMs ?? Date.now()
  const ttlSec = Math.max(60, options.ttlSeconds ?? PAIRED_SESSION_TTL_SECONDS)
  const expSec = Math.floor(nowMs / 1000) + ttlSec
  const expiresAtMs = expSec * 1000
  const key = deriveLabeledKey(secret, SESSION_HMAC_LABEL)
  const mac = crypto
    .createHmac("sha256", key)
    .update(`${expSec}:${deviceId}`, "utf8")
    .digest("base64url")
  return {
    token: `pss1.${expSec}.${deviceId}.${mac}`,
    expiresAtMs,
    expiresAt: new Date(expiresAtMs).toISOString()
  }
}

export function extractBearerValue(authorizationHeader: string | undefined): string | undefined {
  if (!authorizationHeader) return undefined
  const m = /^Bearer\s+(\S+)$/i.exec(authorizationHeader.trim())
  return m?.[1]
}

export function verifyServerBearerToken(options: {
  readonly authorizationHeaderOrToken: string | undefined
  readonly masterSecret: string | undefined
  readonly nowMs?: number | undefined
  readonly revokedDeviceIds?: ReadonlySet<string> | undefined
}): VerifiedServerPrincipal {
  const master = options.masterSecret?.trim()
  if (!master) {
    return { ok: true, callerKind: "local_owner" }
  }
  const raw = options.authorizationHeaderOrToken?.trim() ?? ""
  const candidate = raw.toLowerCase().startsWith("bearer ") ? extractBearerValue(raw) : raw
  if (!candidate) {
    return { ok: false, reason: "missing" }
  }
  if (constantTimeEqualStrings(candidate, master)) {
    return { ok: true, callerKind: "local_owner" }
  }
  if (!candidate.startsWith("pss1.")) {
    return { ok: false, reason: "invalid" }
  }
  const parts = candidate.split(".")
  if (parts.length !== 4) {
    return { ok: false, reason: "invalid" }
  }
  const [, expStr, deviceId, providedMac] = parts as [string, string, string, string]
  if (!/^\d+$/.test(expStr) || !/^[a-zA-Z0-9_-]{4,64}$/.test(deviceId) || !providedMac) {
    return { ok: false, reason: "invalid" }
  }
  const key = deriveLabeledKey(master, SESSION_HMAC_LABEL)
  const expectedMac = crypto
    .createHmac("sha256", key)
    .update(`${expStr}:${deviceId}`, "utf8")
    .digest("base64url")
  if (!constantTimeEqualStrings(providedMac, expectedMac)) {
    return { ok: false, reason: "invalid" }
  }
  if (options.revokedDeviceIds?.has(deviceId)) {
    return { ok: false, reason: "revoked" }
  }
  const expiresAtMs = Number(expStr) * 1000
  const nowMs = options.nowMs ?? Date.now()
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs) {
    return { ok: false, reason: "expired" }
  }
  return {
    ok: true,
    callerKind: "paired_remote",
    deviceId,
    expiresAtMs
  }
}

export function issueSessionFileTicket(options: {
  readonly masterSecret: string
  readonly sessionId: string
  readonly exactPath: string
  readonly nowMs?: number | undefined
  readonly ttlSeconds?: number | undefined
}): { readonly ticket: string; readonly expiresAtMs: number } {
  const nowMs = options.nowMs ?? Date.now()
  const ttlSec = Math.max(30, options.ttlSeconds ?? FILE_TICKET_TTL_SECONDS)
  const expSec = Math.floor(nowMs / 1000) + ttlSec
  const key = deriveLabeledKey(options.masterSecret, FILE_TICKET_HMAC_LABEL)
  const mac = crypto
    .createHmac("sha256", key)
    .update(`${expSec}\n${options.sessionId}\n${options.exactPath}`, "utf8")
    .digest("base64url")
  return {
    ticket: `psf1.${expSec}.${mac}`,
    expiresAtMs: expSec * 1000
  }
}

export function verifySessionFileTicket(options: {
  readonly ticket: string | undefined
  readonly masterSecret: string
  readonly sessionId: string
  readonly exactPath: string
  readonly nowMs?: number | undefined
}): boolean {
  if (!options.ticket || !options.ticket.startsWith("psf1.")) return false
  const parts = options.ticket.split(".")
  if (parts.length !== 3) return false
  const [, expStr, providedMac] = parts as [string, string, string]
  if (!/^\d+$/.test(expStr) || !providedMac) return false
  const key = deriveLabeledKey(options.masterSecret, FILE_TICKET_HMAC_LABEL)
  const expectedMac = crypto
    .createHmac("sha256", key)
    .update(`${expStr}\n${options.sessionId}\n${options.exactPath}`, "utf8")
    .digest("base64url")
  if (!constantTimeEqualStrings(providedMac, expectedMac)) return false
  const nowMs = options.nowMs ?? Date.now()
  return Number(expStr) * 1000 > nowMs
}

function isTailscaleCgnatIpv4(ip: string): boolean {
  const parts = ip.split(".").map((n) => Number.parseInt(n, 10))
  if (parts.length !== 4 || parts.some((p) => Number.isNaN(p) || p < 0 || p > 255)) return false
  return parts[0] === 100 && parts[1]! >= 64 && parts[1]! <= 127
}

function isPrivateLanIpv4(ip: string): boolean {
  const parts = ip.split(".").map((n) => Number.parseInt(n, 10))
  if (parts.length !== 4 || parts.some((p) => Number.isNaN(p) || p < 0 || p > 255)) return false
  if (parts[0] === 10) return true
  if (parts[0] === 192 && parts[1] === 168) return true
  if (parts[0] === 172 && parts[1]! >= 16 && parts[1]! <= 31) return true
  return false
}

export function isAdmittedPushNotifyUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim()
  if (trimmed.length < 16 || trimmed.length > 2048) return false
  if (/[\u0000-\u0020\u007F\\]/.test(trimmed)) return false
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return false
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return false
  if (!parsed.pathname.startsWith("/v2/notify/") || parsed.pathname.length <= "/v2/notify/".length) {
    return false
  }
  const host = parsed.hostname.toLowerCase()
  const bareIpv6 = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : undefined
  const isLoopback = host === "127.0.0.1" || host === "localhost" || host === "[::1]" || host === "::1"
  if (parsed.protocol === "http:") {
    return isLoopback
  }
  if (parsed.protocol !== "https:") {
    return false
  }
  if (isLoopback) return true
  if (bareIpv6 !== undefined) {
    if (
      bareIpv6 === "::" ||
      bareIpv6.startsWith("fe8") ||
      bareIpv6.startsWith("fe9") ||
      bareIpv6.startsWith("fea") ||
      bareIpv6.startsWith("feb") ||
      bareIpv6.startsWith("fc") ||
      bareIpv6.startsWith("fd") ||
      bareIpv6.startsWith("::ffff:")
    ) {
      return false
    }
  }
  if (
    host === "0.0.0.0" ||
    host === "metadata.google.internal" ||
    host.startsWith("169.254.") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    isPrivateLanIpv4(host) ||
    isTailscaleCgnatIpv4(host)
  ) {
    return false
  }
  return true
}

export function classifyCandidateUrlKind(rawUrl: string): PairingCandidateRouteKind {
  try {
    const parsed = new URL(rawUrl)
    const host = parsed.hostname.toLowerCase()
    if (host.endsWith(".ts.net") || isTailscaleCgnatIpv4(host)) return "tailscale"
    if (host.includes(".tunnel.") || host.endsWith(".opentunnel.xyz")) return "blind_tunnel"
    if (
      host === "127.0.0.1" ||
      host === "localhost" ||
      host.endsWith(".local") ||
      isPrivateLanIpv4(host)
    ) {
      return "lan"
    }
    return "custom"
  } catch {
    return "custom"
  }
}

export function readPersistedTunnelPublicUrlSync(
  stateDir: string,
  nowMs: number = Date.now()
): string | undefined {
  try {
    const tunnelJsonPath = path.join(path.resolve(stateDir), "tunnel.json")
    if (!fs.existsSync(tunnelJsonPath)) return undefined
    const raw = JSON.parse(fs.readFileSync(tunnelJsonPath, "utf8")) as Record<string, unknown>
    if (typeof raw["expiresAt"] === "string" && raw["expiresAt"].trim().length > 0) {
      const expMs = Date.parse(raw["expiresAt"])
      if (Number.isFinite(expMs) && expMs <= nowMs) return undefined
    }
    if (typeof raw["publicUrl"] === "string" && raw["publicUrl"].trim().startsWith("https://")) {
      return raw["publicUrl"].trim().replace(/\/+$/, "")
    }
    if (
      typeof raw["routeHostname"] === "string" &&
      /^[a-z0-9.-]+$/.test(raw["routeHostname"].trim().toLowerCase())
    ) {
      return `https://${raw["routeHostname"].trim().toLowerCase()}`
    }
    if (
      typeof raw["subId"] === "string" &&
      typeof raw["routeId"] === "string" &&
      typeof raw["baseDomain"] === "string" &&
      raw["subId"].trim().length > 0 &&
      raw["routeId"].trim().length > 0 &&
      raw["baseDomain"].trim().length > 0
    ) {
      return `https://${raw["subId"].trim().toLowerCase()}.${raw["routeId"].trim().toLowerCase()}.${raw["baseDomain"].trim().toLowerCase()}`
    }
    return undefined
  } catch {
    return undefined
  }
}

function extractLocalMdnsHostLabel(rawHostname: string = os.hostname()): string | undefined {
  let candidate = rawHostname.trim().replace(/\.+$/, "")
  if (candidate.toLowerCase().endsWith(".local")) {
    candidate = candidate.slice(0, -".local".length)
  }
  const firstLabel = candidate.split(".")[0]?.trim().toLowerCase() ?? ""
  if (!firstLabel) return undefined
  if (
    firstLabel === "localhost" ||
    firstLabel === "broadcasthost" ||
    /^\d+$/.test(firstLabel) ||
    !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(firstLabel)
  ) {
    return undefined
  }
  return firstLabel
}

export function discoverHostCandidateUrls(options: {
  readonly port: number
  readonly includeLoopbackFallback?: boolean | undefined
  readonly extraUrls?: ReadonlyArray<string | PairingCandidateUrl> | undefined
  readonly tunnelPublicUrl?: string | undefined
  readonly tunnelStateDir?: string | undefined
  readonly hostnameOverride?: string | undefined
  readonly nowMs?: number | undefined
}): ReadonlyArray<PairingCandidateUrl> {
  const seen = new Set<string>()
  const result: Array<PairingCandidateUrl> = []
  const pushUrl = (kind: PairingCandidateRouteKind, rawUrl: string): void => {
    const normalized = rawUrl.trim().replace(/\/+$/, "")
    if (!normalized || seen.has(normalized)) return
    seen.add(normalized)
    result.push({ kind, url: normalized })
  }

  const ifaces = os.networkInterfaces()
  const tailscaleIps: Array<string> = []
  const lanIps: Array<string> = []
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue
    for (const addr of entries) {
      if (addr.internal || addr.family !== "IPv4") continue
      if (isTailscaleCgnatIpv4(addr.address)) {
        tailscaleIps.push(addr.address)
      } else if (isPrivateLanIpv4(addr.address)) {
        lanIps.push(addr.address)
      }
    }
  }

  for (const ip of lanIps) {
    pushUrl("lan", `http://${ip}:${options.port}`)
  }
  const localLabel = extractLocalMdnsHostLabel(options.hostnameOverride ?? os.hostname())
  if (localLabel && (lanIps.length > 0 || options.hostnameOverride !== undefined)) {
    pushUrl("lan", `http://${localLabel}.local:${options.port}`)
  }
  for (const ip of tailscaleIps) {
    pushUrl("tailscale", `http://${ip}:${options.port}`)
  }
  const explicitTunnelUrl =
    options.tunnelPublicUrl?.trim() ||
    (options.tunnelStateDir
      ? readPersistedTunnelPublicUrlSync(options.tunnelStateDir, options.nowMs)
      : undefined)
  if (explicitTunnelUrl) {
    pushUrl("blind_tunnel", explicitTunnelUrl)
  }
  for (const extra of options.extraUrls ?? []) {
    if (typeof extra === "string") {
      pushUrl(classifyCandidateUrlKind(extra), extra)
    } else {
      pushUrl(extra.kind, extra.url)
    }
  }
  if (result.length === 0 || options.includeLoopbackFallback === true) {
    pushUrl("lan", `http://127.0.0.1:${options.port}`)
  }
  return result
}

/**
 * Preview-bot guard (`OPC-17`): Slack, iMessage, WhatsApp, Discord, and browser
 * link-previewers send `GET /auth/connect/:code` with `Accept: text/html` and
 * without `X-Psionic-Redeem: 1`. Redirecting without spending `:code` ensures shared
 * links are never burned before the user opens them.
 */
export function shouldRedirectConnectPreview(
  acceptHeader: string | undefined,
  redeemHeader: string | undefined
): boolean {
  if (redeemHeader?.trim() === "1") {
    const lower = (acceptHeader ?? "").toLowerCase()
    if (lower.includes("text/html") && !lower.includes("application/json")) {
      return true
    }
    return false
  }
  return true
}

export function extractEd25519PublicKeyRaw32(spkiOrRawBase64Url: string): Buffer | undefined {
  const trimmed = spkiOrRawBase64Url.trim()
  if (!trimmed || !/^[A-Za-z0-9_-]+={0,2}$/.test(trimmed)) return undefined
  try {
    const decoded = Buffer.from(trimmed, "base64url")
    if (
      decoded.byteLength === 44 &&
      decoded.subarray(0, 12).equals(ED25519_SPKI_DER_PREFIX)
    ) {
      return Buffer.from(decoded.subarray(12, 44))
    }
    if (decoded.byteLength === 32) {
      return Buffer.from(decoded)
    }
    return undefined
  } catch {
    return undefined
  }
}

export function generateEphemeralHostIdentity(): HostIdentityKeyPair {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519")
  const spkiDer = Buffer.from(publicKey.export({ type: "spki", format: "der" }))
  const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString()
  const publicKeySpkiBase64Url = spkiDer.toString("base64url")
  const raw32 = extractEd25519PublicKeyRaw32(publicKeySpkiBase64Url)
  if (!raw32) {
    throw new Error("Unexpected Ed25519 SPKI DER layout")
  }
  return {
    publicKeySpkiBase64Url,
    publicKeyRaw32: raw32,
    privateKeyPem,
    privateKey
  }
}

export function loadOrCreateHostIdentitySync(stateDir?: string): HostIdentityKeyPair {
  if (!stateDir || stateDir.trim().length === 0) {
    return generateEphemeralHostIdentity()
  }
  const resolvedDir = path.resolve(stateDir)
  const identityPath = path.join(resolvedDir, "host-identity.json")
  try {
    if (fs.existsSync(identityPath)) {
      const parsed = JSON.parse(fs.readFileSync(identityPath, "utf8")) as Partial<PersistedHostIdentity>
      if (
        typeof parsed.privateKeyPem === "string" &&
        typeof parsed.publicKeySpkiBase64Url === "string"
      ) {
        const priv = crypto.createPrivateKey(parsed.privateKeyPem)
        if (priv.asymmetricKeyType === "ed25519") {
          const derivedPub = crypto.createPublicKey(priv)
          const derivedSpki = Buffer.from(
            derivedPub.export({ type: "spki", format: "der" })
          ).toString("base64url")
          const raw32 = extractEd25519PublicKeyRaw32(derivedSpki)
          if (derivedSpki === parsed.publicKeySpkiBase64Url && raw32) {
            try {
              fs.chmodSync(identityPath, 0o600)
            } catch {
              // Ignore on non-POSIX
            }
            return {
              publicKeySpkiBase64Url: derivedSpki,
              publicKeyRaw32: raw32,
              privateKeyPem: parsed.privateKeyPem,
              privateKey: priv
            }
          }
        }
      }
    }
  } catch {
    // Regenerate cleanly if unreadable or malformed
  }

  const fresh = generateEphemeralHostIdentity()
  try {
    const record: PersistedHostIdentity = {
      schemaVersion: 1,
      algorithm: "Ed25519",
      publicKeySpkiBase64Url: fresh.publicKeySpkiBase64Url,
      privateKeyPem: fresh.privateKeyPem,
      createdAt: new Date().toISOString()
    }
    writeJsonAtomic0600(identityPath, record)
  } catch {
    // Best-effort persistence if stateDir is read-only
  }
  return fresh
}

export function mintHostProofChallengeNonce(): string {
  return crypto.randomBytes(18).toString("base64url")
}

export function createHostProofHeaders(options: {
  readonly identity: HostIdentityKeyPair
  readonly serverId: string
  readonly challengeHeader?: string | undefined
  readonly nowMs?: number | undefined
}): {
  readonly "x-psionic-host-key": string
  readonly "x-psionic-host-proof": string
  readonly "x-psionic-server-id": string
} {
  const rawChallenge = options.challengeHeader?.trim() ?? ""
  const nonce = HOST_PROOF_CHALLENGE_RE.test(rawChallenge)
    ? rawChallenge
    : mintHostProofChallengeNonce()
  const tsUnixSec = Math.floor((options.nowMs ?? Date.now()) / 1000)
  const msg = `${HOST_PROOF_PREFIX}:${options.serverId}:${tsUnixSec}:${nonce}`
  const sig = crypto.sign(null, Buffer.from(msg, "utf8"), options.identity.privateKey)
  return {
    "x-psionic-host-key": options.identity.publicKeySpkiBase64Url,
    "x-psionic-host-proof": `${tsUnixSec}.${nonce}.${sig.toString("base64url")}`,
    "x-psionic-server-id": options.serverId
  }
}

export function verifyHostProofHeaders(options: {
  readonly routeIsRemote: boolean
  readonly pinnedHostKeySpki?: string | undefined
  readonly expectedServerId: string
  readonly actualServerId: string
  readonly expectedChallengeNonce?: string | undefined
  readonly hostProofHeader?: string | undefined
  readonly nowMs?: number | undefined
}): boolean {
  if (!options.expectedServerId || options.actualServerId !== options.expectedServerId) {
    return false
  }
  const hasPinnedKey = Boolean(
    options.pinnedHostKeySpki && options.pinnedHostKeySpki.trim().length > 0
  )
  if (!options.routeIsRemote && !hasPinnedKey) {
    return true
  }
  if (!hasPinnedKey) {
    return false
  }
  const rawPk32 = extractEd25519PublicKeyRaw32(options.pinnedHostKeySpki!)
  if (!rawPk32) return false
  const rawProof = options.hostProofHeader?.trim() ?? ""
  const parts = rawProof.split(".")
  if (parts.length !== 3) return false
  const [tsStr, echoedNonce, sigB64] = parts as [string, string, string]
  if (!/^-?\d+$/.test(tsStr) || !HOST_PROOF_CHALLENGE_RE.test(echoedNonce) || !sigB64) {
    return false
  }
  if (
    options.expectedChallengeNonce !== undefined &&
    echoedNonce !== options.expectedChallengeNonce
  ) {
    return false
  }
  const tsUnixSec = Number.parseInt(tsStr, 10)
  if (!Number.isSafeInteger(tsUnixSec) || tsUnixSec <= 0) return false
  const nowUnixSec = Math.floor((options.nowMs ?? Date.now()) / 1000)
  const proofAgeSec = nowUnixSec - tsUnixSec
  if (!Number.isSafeInteger(proofAgeSec) || proofAgeSec < -30 || proofAgeSec > 120) return false
  const sigBytes = Buffer.from(sigB64, "base64url")
  if (sigBytes.byteLength !== 64) return false
  const spkiDer = Buffer.concat([ED25519_SPKI_DER_PREFIX, rawPk32])
  const pubKey = crypto.createPublicKey({ key: spkiDer, format: "der", type: "spki" })
  const msg = Buffer.from(
    `${HOST_PROOF_PREFIX}:${options.actualServerId}:${tsUnixSec}:${echoedNonce}`,
    "utf8"
  )
  return crypto.verify(null, msg, pubKey, sigBytes)
}

export function buildPairingDeepLinkUri(input: {
  readonly code: string
  readonly confirmationCode: string
  readonly hostId: string
  readonly hostName: string
  readonly candidateUrls: ReadonlyArray<PairingCandidateUrl>
  readonly hostPublicKeySpki?: string | undefined
}): string {
  const params = new URLSearchParams()
  params.set("c", input.code)
  params.set("cc", input.confirmationCode)
  params.set("sid", input.hostId)
  params.set("n", sanitizePairingHostName(input.hostName))
  if (input.hostPublicKeySpki && input.hostPublicKeySpki.trim().length > 0) {
    params.set("hk", input.hostPublicKeySpki.trim())
  }
  for (const cand of input.candidateUrls) {
    params.append("u", cand.url)
  }
  return `psioniccode://pair?${params.toString().replace(/\+/g, "%20")}`
}

function writeJsonAtomic0600(filePath: string, value: unknown): void {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmp = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", mode: 0o600 })
  try {
    fs.chmodSync(tmp, 0o600)
  } catch {
    // Ignore on non-POSIX
  }
  fs.renameSync(tmp, filePath)
}

interface PendingPairingSlot {
  readonly offer: MintedPairingOffer
  consumed: boolean
}

const MAX_SHORT_CODE_FAILURES = 5

export class HostPairingCoordinator {
  private readonly pendingCodes = new Map<string, PendingPairingSlot>()
  private shortCodeFailureStrikes = 0
  private readonly pairedDevices = new Map<string, PairedDeviceRecord>()
  private readonly revokedDevices = new Set<string>()
  private readonly stateDir: string | undefined
  private readonly hostIdentity: HostIdentityKeyPair

  constructor(options?: {
    readonly stateDir?: string | undefined
    readonly hostIdentity?: HostIdentityKeyPair | undefined
  }) {
    this.stateDir = options?.stateDir ? path.resolve(options.stateDir) : undefined
    this.hostIdentity = options?.hostIdentity ?? loadOrCreateHostIdentitySync(this.stateDir)
    this.loadPersistedState()
  }

  getHostIdentity(): HostIdentityKeyPair {
    return this.hostIdentity
  }

  createHealthProofHeaders(options: {
    readonly serverId: string
    readonly challengeHeader?: string | undefined
    readonly nowMs?: number | undefined
  }): {
    readonly "x-psionic-host-key": string
    readonly "x-psionic-host-proof": string
    readonly "x-psionic-server-id": string
  } {
    return createHostProofHeaders({
      identity: this.hostIdentity,
      serverId: options.serverId,
      challengeHeader: options.challengeHeader,
      nowMs: options.nowMs
    })
  }

  private loadPersistedState(): void {
    if (!this.stateDir) return
    try {
      const revokedPath = path.join(this.stateDir, "revoked-devices.json")
      if (fs.existsSync(revokedPath)) {
        const parsed = JSON.parse(fs.readFileSync(revokedPath, "utf8")) as unknown
        if (Array.isArray(parsed)) {
          for (const id of parsed) {
            if (typeof id === "string" && id.trim().length > 0) {
              this.revokedDevices.add(id.trim())
            }
          }
        }
      }
      const devicesPath = path.join(this.stateDir, "paired-devices.json")
      if (fs.existsSync(devicesPath)) {
        const parsed = JSON.parse(fs.readFileSync(devicesPath, "utf8")) as unknown
        if (Array.isArray(parsed)) {
          for (const entry of parsed) {
            if (
              typeof entry === "object" &&
              entry !== null &&
              typeof (entry as PairedDeviceRecord).deviceId === "string"
            ) {
              const rawRec = entry as PairedDeviceRecord
              const notifyUrl =
                typeof rawRec.pushNotifyUrl === "string" ? rawRec.pushNotifyUrl.trim() : undefined
              const pubKey =
                typeof rawRec.pushPublicKey === "string" ? rawRec.pushPublicKey.trim() : undefined
              const validPush =
                Boolean(notifyUrl && pubKey) &&
                isAdmittedPushNotifyUrl(notifyUrl!) &&
                validateDevicePushPublicKey(pubKey!)
              const { pushNotifyUrl: _u, pushPublicKey: _k, ...rest } = rawRec
              const sanitized: PairedDeviceRecord = validPush
                ? { ...rest, pushNotifyUrl: notifyUrl!, pushPublicKey: pubKey! }
                : rest
              this.pairedDevices.set(sanitized.deviceId, sanitized)
            }
          }
        }
      }
    } catch {
      // Best-effort state load
    }
  }

  private persistState(): void {
    if (!this.stateDir) return
    try {
      writeJsonAtomic0600(
        path.join(this.stateDir, "revoked-devices.json"),
        [...this.revokedDevices.values()]
      )
      writeJsonAtomic0600(
        path.join(this.stateDir, "paired-devices.json"),
        [...this.pairedDevices.values()]
      )
    } catch {
      // Best-effort state write
    }
  }

  getRevokedDeviceIds(): ReadonlySet<string> {
    return this.revokedDevices
  }

  listPairedDevices(): ReadonlyArray<PairedDeviceRecord> {
    return [...this.pairedDevices.values()].filter((d) => !this.revokedDevices.has(d.deviceId))
  }

  private pruneExpired(nowMs: number): void {
    for (const [code, slot] of this.pendingCodes.entries()) {
      if (slot.offer.expiresAtMs <= nowMs) {
        this.pendingCodes.delete(code)
      }
    }
  }

  mintOffer(options: {
    readonly hostId: string
    readonly hostName?: string | undefined
    readonly candidateUrls: ReadonlyArray<PairingCandidateUrl>
    readonly nowMs?: number | undefined
    readonly ttlMs?: number | undefined
  }): MintedPairingOffer {
    const nowMs = options.nowMs ?? Date.now()
    this.pruneExpired(nowMs)
    const code = crypto.randomBytes(16).toString("base64url")
    const confirmBytes = crypto.randomBytes(6)
    let confirmationCode = ""
    for (let i = 0; i < 6; i += 1) {
      confirmationCode += HUMAN_CONFIRM_ALPHABET[confirmBytes[i]! % HUMAN_CONFIRM_ALPHABET.length]
    }
    const hostName = sanitizePairingHostName(options.hostName ?? os.hostname())
    const expiresAtMs = nowMs + Math.max(5_000, options.ttlMs ?? PAIRING_CODE_TTL_MS)
    const expiresAt = new Date(expiresAtMs).toISOString()
    const candidateUrls =
      options.candidateUrls.length > 0
        ? options.candidateUrls
        : [{ kind: "lan" as const, url: `http://127.0.0.1:${resolveDefaultServicePort()}` }]
    const primaryUrl =
      candidateUrls.find((c) => c.kind === "blind_tunnel")?.url ??
      candidateUrls.find((c) => c.kind === "tailscale")?.url ??
      candidateUrls[0]!.url
    const hostPublicKeySpki = this.hostIdentity.publicKeySpkiBase64Url
    const pairUri = buildPairingDeepLinkUri({
      code,
      confirmationCode,
      hostId: options.hostId,
      hostName,
      candidateUrls,
      hostPublicKeySpki
    })
    const offer: MintedPairingOffer = {
      code,
      confirmationCode,
      hostId: options.hostId,
      hostName,
      hostPublicKeySpki,
      expiresAtMs,
      expiresAt,
      candidateUrls,
      pairUri,
      webConnectUrl: `${primaryUrl}/auth/connect/${encodeURIComponent(code)}`
    }
    this.pendingCodes.set(code, { offer, consumed: false })
    this.shortCodeFailureStrikes = 0
    return offer
  }

  private resolveSlotByCodeOrConfirmation(
    rawInput: string,
    nowMs: number,
    recordFailureStrike: boolean
  ): { readonly key: string; readonly slot: PendingPairingSlot } | undefined {
    const trimmed = rawInput.trim()
    if (!trimmed) return undefined
    const direct = this.pendingCodes.get(trimmed)
    if (direct) return { key: trimmed, slot: direct }

    // Support 6-character Verify code (`confirmationCode`) printed by `psi pair` when
    // connecting via zero-QR `_psionic._tcp` LAN discovery (`#15048`), guarded by a strict
    // brute-force strike limit.
    const compactUpper = trimmed.replace(/[\s-]+/g, "").toUpperCase()
    if (compactUpper.length !== 6 || !/^[A-Z0-9]{6}$/.test(compactUpper)) {
      return undefined
    }
    if (this.shortCodeFailureStrikes >= MAX_SHORT_CODE_FAILURES) {
      return undefined
    }
    for (const [key, slot] of this.pendingCodes.entries()) {
      if (
        !slot.consumed &&
        slot.offer.expiresAtMs > nowMs &&
        constantTimeEqualStrings(slot.offer.confirmationCode, compactUpper)
      ) {
        return { key, slot }
      }
    }
    if (recordFailureStrike) {
      this.shortCodeFailureStrikes += 1
    }
    return undefined
  }

  peekOffer(code: string, nowMs: number = Date.now()): MintedPairingOffer | undefined {
    const resolved = this.resolveSlotByCodeOrConfirmation(code, nowMs, true)
    if (!resolved || resolved.slot.consumed || resolved.slot.offer.expiresAtMs <= nowMs) {
      return undefined
    }
    return resolved.slot.offer
  }

  redeemOffer(options: {
    readonly code: string
    readonly masterSecret: string
    readonly serverId: string
    readonly version: string
    readonly deviceName?: string | undefined
    readonly pushNotifyUrl?: string | undefined
    readonly pushPublicKey?: string | undefined
    readonly nowMs?: number | undefined
  }):
    | RedeemedPairingResult
    | { readonly ok: false; readonly status: 400 | 404 | 409 | 410; readonly message: string } {
    const notifyUrl = options.pushNotifyUrl?.trim() || undefined
    const pubKey = options.pushPublicKey?.trim() || undefined
    if ((notifyUrl && !pubKey) || (!notifyUrl && pubKey)) {
      return {
        ok: false,
        status: 400,
        message: "Both pushNotifyUrl and pushPublicKey are required when registering push"
      }
    }
    if (notifyUrl && !isAdmittedPushNotifyUrl(notifyUrl)) {
      return {
        ok: false,
        status: 400,
        message: "Invalid pushNotifyUrl: expected an HTTPS (or loopback) /v2/notify/<sealed> URL"
      }
    }
    if (pubKey && !validateDevicePushPublicKey(pubKey)) {
      return {
        ok: false,
        status: 400,
        message: "Invalid pushPublicKey: expected base64url P-256 SPKI DER public key"
      }
    }

    const nowMs = options.nowMs ?? Date.now()
    const resolved = this.resolveSlotByCodeOrConfirmation(options.code, nowMs, true)
    if (!resolved) {
      return { ok: false, status: 404, message: "Unknown pairing code" }
    }
    const { key: matchedCode, slot } = resolved
    if (slot.offer.expiresAtMs <= nowMs) {
      this.pendingCodes.delete(matchedCode)
      return { ok: false, status: 410, message: "Pairing code has expired" }
    }
    if (slot.consumed) {
      return { ok: false, status: 409, message: "Pairing code was already redeemed" }
    }
    // Synchronous single-winner claim
    slot.consumed = true

    const deviceId = `dev_${crypto.randomBytes(8).toString("hex")}`
    const deviceName = sanitizePairingHostName(options.deviceName || "Psionic Mobile")
    const issued = issuePairedSessionToken({
      masterSecret: options.masterSecret,
      deviceId,
      nowMs
    })
    const record: PairedDeviceRecord = {
      deviceId,
      deviceName,
      pairedAt: new Date(nowMs).toISOString(),
      expiresAt: issued.expiresAt,
      ...(notifyUrl && pubKey ? { pushNotifyUrl: notifyUrl, pushPublicKey: pubKey } : {})
    }
    this.pairedDevices.set(deviceId, record)
    this.persistState()

    return {
      ok: true,
      serverId: options.serverId,
      hostName: slot.offer.hostName,
      hostPublicKeySpki: slot.offer.hostPublicKeySpki,
      platform: process.platform,
      version: options.version,
      deviceId,
      sessionToken: issued.token,
      expiresAt: issued.expiresAt,
      candidateUrls: slot.offer.candidateUrls
    }
  }

  updateDevicePushRegistration(options: {
    readonly deviceId: string
    readonly pushNotifyUrl: string | undefined
    readonly pushPublicKey: string | undefined
    readonly expiresAtMs?: number | undefined
    readonly nowMs?: number | undefined
  }):
    | {
        readonly ok: true
        readonly deviceId: string
        readonly updatedAt: string
        readonly record: PairedDeviceRecord
      }
    | { readonly ok: false; readonly status: 400 | 403 | 404; readonly message: string } {
    const deviceId = options.deviceId.trim()
    if (!deviceId || !/^[a-zA-Z0-9_-]{4,64}$/.test(deviceId)) {
      return { ok: false, status: 400, message: "Valid paired deviceId is required" }
    }
    if (this.revokedDevices.has(deviceId)) {
      return { ok: false, status: 403, message: "Paired device has been revoked" }
    }

    const notifyUrl = options.pushNotifyUrl?.trim() || undefined
    const pubKey = options.pushPublicKey?.trim() || undefined
    if ((notifyUrl && !pubKey) || (!notifyUrl && pubKey)) {
      return {
        ok: false,
        status: 400,
        message: "Both pushNotifyUrl and pushPublicKey are required when enabling push"
      }
    }
    if (notifyUrl && !isAdmittedPushNotifyUrl(notifyUrl)) {
      return {
        ok: false,
        status: 400,
        message: "Invalid pushNotifyUrl: expected an HTTPS (or loopback) /v2/notify/<sealed> URL"
      }
    }
    if (pubKey && !validateDevicePushPublicKey(pubKey)) {
      return {
        ok: false,
        status: 400,
        message: "Invalid pushPublicKey: expected base64url P-256 SPKI DER public key"
      }
    }

    const nowMs = options.nowMs ?? Date.now()
    const updatedAt = new Date(nowMs).toISOString()
    const existing = this.pairedDevices.get(deviceId)
    if (!existing && options.expiresAtMs === undefined) {
      return { ok: false, status: 404, message: "Paired device record not found" }
    }

    const baseRecord: PairedDeviceRecord = existing ?? {
      deviceId,
      deviceName: "Psionic Mobile",
      pairedAt: updatedAt,
      expiresAt: new Date(
        options.expiresAtMs ?? nowMs + PAIRED_SESSION_TTL_SECONDS * 1000
      ).toISOString()
    }
    const { pushNotifyUrl: _oldUrl, pushPublicKey: _oldKey, ...rest } = baseRecord
    const updatedRecord: PairedDeviceRecord = {
      ...rest,
      ...(notifyUrl && pubKey ? { pushNotifyUrl: notifyUrl, pushPublicKey: pubKey } : {})
    }
    this.pairedDevices.set(deviceId, updatedRecord)
    this.persistState()
    return {
      ok: true,
      deviceId,
      updatedAt,
      record: updatedRecord
    }
  }

  clearDevicePushNotifyUrl(deviceId: string): void {
    const trimmed = deviceId.trim()
    const existing = this.pairedDevices.get(trimmed)
    if (!existing || (!existing.pushNotifyUrl && !existing.pushPublicKey)) return
    const { pushNotifyUrl: _u, ...rest } = existing
    this.pairedDevices.set(trimmed, rest)
    this.persistState()
  }

  revokeDevice(deviceId: string): boolean {
    const trimmed = deviceId.trim()
    if (!trimmed) return false
    this.revokedDevices.add(trimmed)
    this.pairedDevices.delete(trimmed)
    this.persistState()
    return true
  }
}

const MOBILE_ALLOWED_ORIGINS = new Set([
  "psionic://app",
  "http://127.0.0.1:5184",
  "http://localhost:5184"
])

export function getMobileCorsHeaders(originHeader: string | undefined): Record<string, string> {
  const origin = originHeader?.trim()
  if (!origin || !MOBILE_ALLOWED_ORIGINS.has(origin)) {
    return {}
  }
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "GET, HEAD, POST, PATCH, DELETE, OPTIONS",
    "access-control-allow-headers":
      "authorization, content-type, accept, x-psionic-directory, x-psionic-redeem, x-psionic-challenge, range, x-coalesce-shm-version, x-coalesce-shm-gen, x-coalesce-shm-dtype, x-coalesce-shm-flags, x-coalesce-shm-byte-length",
    "access-control-expose-headers":
      "x-psionic-host-key, x-psionic-host-proof, x-psionic-server-id, x-fenix-overlay-sha256, x-coalesce-shm-version, x-coalesce-shm-gen, x-coalesce-shm-active-gen, x-coalesce-shm-dtype, x-coalesce-shm-flags, x-coalesce-shm-byte-length",
    "access-control-max-age": "86400",
    vary: "Origin"
  }
}
