import {
  CLIENT_VAULT_SECRET_CREDENTIAL_ID,
  decodeMirrorBase64Url,
  derivePrfOutputFromClientVaultSecret,
  encodeMirrorBase64Url
} from "@openagentsinc/shared/cloud-mirror.ts"
import {
  type CandidateRouteKind,
  type CandidateRouteUrl,
  type DiscoveredLanHost,
  type DoctorCheckProbe,
  type HostDoctorReport,
  type LiveActivityTurnPhase,
  type MobileBridgeRpcMethod,
  type MobileBridgeRpcParams,
  type MobileBridgeRpcResult,
  type MobileFuzzyMatch,
  type MobileCloudVaultRecord,
  type MobileInitSnapshot,
  type MobileNetworkChangeEvent,
  type MobileOtaApplyResult,
  type MobileOtaStageResult,
  type MobileOtaStatus,
  type MobilePendingShareItem,
  type MobilePickedAttachment,
  type MobileRecentPhotoThumb,
  type MobileAttachmentSourceKind,
  type MobileSessionDeepLink,
  type MobileSseFrameEvent,
  type MobileVoiceDictationMode,
  type MobileVoiceDictationResult,
  type MobileVoiceDictationState,
  type MobileVoiceDuplexEvent,
  type MobileVoiceMicPermission,
  type MobileVoiceModelPackSummary,
  type MobileVoicePackLifecycleState,
  type MobileVoiceStatus,
  type MobileVoiceStyle,
  type MobileZealotBackendMode,
  type MobileZealotBenchReceipt,
  type MobileZealotCandidateOptionResult,
  type MobileZealotChunkBreakdown,
  type MobileZealotDownloadProgressEvent,
  type MobileZealotLifecycleState,
  type MobileZealotPolicyGateResult,
  type MobileZealotProbeResult,
  type MobileZealotRedactSpan,
  type MobileZealotStatus,
  type MobileZealotSweepPoint,
  type MobileZealotThermalState,
  type MobileZealotTokenPiece,
  type PairedHostSummary,
  type PendingPairPreview,
  PSIONIC_MOBILE_BRIDGE_SCHEMA_V1,
  PSIONIC_MOBILE_PMU1_SCHEMA_V1,
  PSIONIC_MOBILE_RPC_METHODS
} from "@openagentsinc/shared/mobile-bridge.ts"
import {
  COALESCE_ANDROID_SHM_URL_PREFIX,
  COALESCE_IOS_SHM_SCHEME_PREFIX,
  CSHM_DTYPE_F32,
  type CoalesceBinarySlotSnapshot,
  type CoalesceShmDtypeCode,
  dtypeByteStride,
  formatCoalesceShmUrl,
  isValidCoalesceShmSlotId,
  viewSlotAsFloat32Array
} from "@openagentsinc/coalesce"
import { normalizeBrowserPickedFile } from "./attachmentHelpers.ts"
import {
  getLatestBrowserZealotBenchForTests,
  handleBrowserZealotRpc,
  resetBrowserZealotFallback,
  triggerBrowserZealotBackgroundDrainForTests,
  triggerBrowserZealotForegroundResumeForTests
} from "./zealotBrowserFallback.ts"
import {
  type BrowserVoiceTestFixture,
  buildBrowserVoiceStatus,
  classifyVoiceReleaseGesture,
  cleanVoiceDictationText,
  DEFAULT_VOICE_NOISE_FLOOR_Q15,
  handleBrowserVoiceRpc,
  isVoiceCappedAt60s,
  isVoiceEpochAdmitted,
  isVoiceLevelGateAdmitted,
  isVoiceSurfaceLocked,
  resetBrowserVoiceFallback,
  setBrowserVoiceFixtureForTests,
  VOICE_HOLD_THRESHOLD_MS,
  VOICE_LEVEL_GATE_MARGIN_Q15,
  VOICE_MAX_UTTERANCE_MS,
  VOICE_MODEL_APPLE_SPEECH_ID,
  VOICE_MODEL_AUTO_ID,
  VOICE_MODEL_WHISPER_BASE_ID,
  VOICE_MODEL_WHISPER_SMALL_ID,
  VOICE_MODEL_WHISPER_TINY_ID
} from "./voiceBrowserFallback.ts"

export {
  getLatestBrowserZealotBenchForTests,
  resetBrowserZealotFallback,
  triggerBrowserZealotBackgroundDrainForTests,
  triggerBrowserZealotForegroundResumeForTests,
  type BrowserVoiceTestFixture,
  buildBrowserVoiceStatus,
  classifyVoiceReleaseGesture,
  cleanVoiceDictationText,
  DEFAULT_VOICE_NOISE_FLOOR_Q15,
  isVoiceCappedAt60s,
  isVoiceEpochAdmitted,
  isVoiceLevelGateAdmitted,
  isVoiceSurfaceLocked,
  resetBrowserVoiceFallback,
  setBrowserVoiceFixtureForTests,
  VOICE_HOLD_THRESHOLD_MS,
  VOICE_LEVEL_GATE_MARGIN_Q15,
  VOICE_MAX_UTTERANCE_MS,
  VOICE_MODEL_APPLE_SPEECH_ID,
  VOICE_MODEL_AUTO_ID,
  VOICE_MODEL_WHISPER_BASE_ID,
  VOICE_MODEL_WHISPER_SMALL_ID,
  VOICE_MODEL_WHISPER_TINY_ID
}

export {
  PSIONIC_MOBILE_BRIDGE_SCHEMA_V1,
  PSIONIC_MOBILE_PMU1_SCHEMA_V1,
  PSIONIC_MOBILE_RPC_METHODS,
  type CandidateRouteKind,
  type CandidateRouteUrl,
  type DiscoveredLanHost,
  type DoctorCheckProbe,
  type HostDoctorReport,
  type LiveActivityTurnPhase,
  type MobileAttachmentSourceKind,
  type MobileBridgeRpcMethod,
  type MobileBridgeRpcParams,
  type MobileBridgeRpcResult,
  type MobileFuzzyMatch,
  type MobileCloudVaultRecord,
  type MobileInitSnapshot,
  type MobileNetworkChangeEvent,
  type MobileOtaApplyResult,
  type MobileOtaStageResult,
  type MobileOtaStatus,
  type MobilePendingShareItem,
  type MobilePickedAttachment,
  type MobileRecentPhotoThumb,
  type MobileSessionDeepLink,
  type MobileSseFrameEvent,
  type MobileVoiceDictationMode,
  type MobileVoiceDictationResult,
  type MobileVoiceDictationState,
  type MobileVoiceDuplexEvent,
  type MobileVoiceMicPermission,
  type MobileVoiceModelPackSummary,
  type MobileVoicePackLifecycleState,
  type MobileVoiceStatus,
  type MobileVoiceStyle,
  type MobileZealotBackendMode,
  type MobileZealotBenchReceipt,
  type MobileZealotCandidateOptionResult,
  type MobileZealotChunkBreakdown,
  type MobileZealotDownloadProgressEvent,
  type MobileZealotLifecycleState,
  type MobileZealotPolicyGateResult,
  type MobileZealotProbeResult,
  type MobileZealotRedactSpan,
  type MobileZealotStatus,
  type MobileZealotSweepPoint,
  type MobileZealotThermalState,
  type MobileZealotTokenPiece,
  type PairedHostSummary,
  type PendingPairPreview
}

interface BridgeReplyEnvelope {
  readonly id: string
  readonly ok: boolean
  readonly result?: unknown
  readonly error?: string
}

interface PsionicMobileWindow extends Window {
  __PSIONIC_MOBILE_INIT__?: Partial<MobileInitSnapshot>
  __psionicMobileRecv?: (payload: BridgeReplyEnvelope) => void
  __psionicMobileSseFrame?: (payload: MobileSseFrameEvent) => void
  __psionicMobileNetworkChanged?: (payload: MobileNetworkChangeEvent) => void
  __psionicMobileOpenPairUri?: (payload: { readonly uri?: string }) => void
  __psionicMobileOpenSessionUri?: (payload: { readonly uri?: string }) => void
  __psionicMobilePendingShare?: () => void
  __psionicMobileVoiceEvent?: (payload: MobileVoiceDuplexEvent) => void
  __psionicMobileZealotProgress?: (payload: MobileZealotDownloadProgressEvent) => void
  webkit?: {
    readonly messageHandlers?: {
      readonly psionicMobile?: {
        readonly postMessage: (msg: unknown) => void
      }
    }
  }
  psionicMobileAndroid?: {
    readonly postMessage?: (rawJson: string) => void
    readonly getInitSnapshotJson?: () => string
  }
}

const pendingCalls = new Map<
  string,
  {
    readonly resolve: (value: unknown) => void
    readonly reject: (reason: Error) => void
    readonly timer: ReturnType<typeof setTimeout>
  }
>()

const sseListeners = new Set<(frame: MobileSseFrameEvent) => void>()
const networkListeners = new Set<(event: MobileNetworkChangeEvent) => void>()
const pairUriListeners = new Set<(uri: string) => void>()
const sessionUriListeners = new Set<(uri: string) => void>()
const pendingShareListeners = new Set<() => void>()
const voiceEventListeners = new Set<(event: MobileVoiceDuplexEvent) => void>()
const zealotProgressListeners = new Set<(event: MobileZealotDownloadProgressEvent) => void>()

let browserMockPickedAttachments: ReadonlyArray<MobilePickedAttachment> | undefined
let browserMockRecentPhotos:
  | {
      readonly permission: "authorized" | "limited" | "prompt" | "denied"
      readonly photos: ReadonlyArray<MobileRecentPhotoThumb>
      readonly pickByAssetId?: Readonly<Record<string, MobilePickedAttachment>> | undefined
    }
  | undefined
const browserPendingSharesQueue: Array<MobilePendingShareItem> = []
const DEV_PENDING_SHARES_KEY = "oa_mobile_dev_pending_shares"

export function setBrowserFallbackPickedAttachments(
  items: ReadonlyArray<MobilePickedAttachment> | undefined
): void {
  browserMockPickedAttachments = items ? [...items] : undefined
}

export function setBrowserFallbackRecentPhotos(
  mock:
    | {
        readonly permission: "authorized" | "limited" | "prompt" | "denied"
        readonly photos: ReadonlyArray<MobileRecentPhotoThumb>
        readonly pickByAssetId?: Readonly<Record<string, MobilePickedAttachment>> | undefined
      }
    | undefined
): void {
  browserMockRecentPhotos = mock
}

export function stageBrowserFallbackPendingShare(item: MobilePendingShareItem): void {
  browserPendingSharesQueue.push(item)
  if (typeof localStorage !== "undefined") {
    try {
      const existingRaw = localStorage.getItem(DEV_PENDING_SHARES_KEY)
      const existing = existingRaw ? (JSON.parse(existingRaw) as Array<MobilePendingShareItem>) : []
      localStorage.setItem(DEV_PENDING_SHARES_KEY, JSON.stringify([...existing, item]))
    } catch {
      // Ignore ephemeral storage errors
    }
  }
  for (const fn of pendingShareListeners) fn()
}

let nextCallCounter = 0

// Browser/Vitest dev-mode fallback state (never used inside native WKWebView Keychain).
interface BrowserFallbackHostRecord extends PairedHostSummary {
  readonly token: string
  readonly pinnedHostKey?: string | undefined
}

const DEV_STORAGE_KEY = "oa_mobile_dev_hosts"
const DEV_CLOUD_VAULT_KEY = "oa_mobile_dev_cloud_vault"
const DEV_CLIENT_SYNC_SECRET_KEY = "oa_mobile_dev_client_sync_secret_v1"
let inMemoryFallbackClientSecret32: Uint8Array | undefined
const browserFallbackStreams = new Map<string, AbortController>()
let browserLanDiscoveryProvider:
  | ((timeoutMs?: number) => Promise<ReadonlyArray<DiscoveredLanHost>>)
  | undefined

export const setBrowserLanDiscoveryProvider = (
  provider: ((timeoutMs?: number) => Promise<ReadonlyArray<DiscoveredLanHost>>) | undefined
): void => {
  browserLanDiscoveryProvider = provider
}

let lastBrowserPreviewUrl: string | undefined
let browserPendingPsb1Continuation: MobileBridgeRpcResult["psb1Continuation"] | undefined

export const getLastBrowserPreviewUrlForTests = (): string | undefined => lastBrowserPreviewUrl

function loadBrowserFallbackCloudVault(): MobileCloudVaultRecord | null {
  if (typeof localStorage === "undefined") return null
  try {
    const raw = localStorage.getItem(DEV_CLOUD_VAULT_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as unknown
    return typeof parsed === "object" && parsed !== null
      ? (parsed as MobileCloudVaultRecord)
      : null
  } catch {
    return null
  }
}

function resolveOrCreateBrowserClientSecret32(overrideB64Url?: string | undefined): Uint8Array {
  if (overrideB64Url && overrideB64Url.trim().length > 0) {
    const decoded = decodeMirrorBase64Url(overrideB64Url.trim())
    if (decoded.byteLength === 32) {
      inMemoryFallbackClientSecret32 = decoded
      if (typeof localStorage !== "undefined") {
        try {
          localStorage.setItem(DEV_CLIENT_SYNC_SECRET_KEY, encodeMirrorBase64Url(decoded))
        } catch {
          // Ignore storage quota errors
        }
      }
      return decoded
    }
  }
  const vaultSecret = loadBrowserFallbackCloudVault()?.clientSyncSecretBase64Url
  if (vaultSecret) {
    try {
      const decoded = decodeMirrorBase64Url(vaultSecret)
      if (decoded.byteLength === 32) return decoded
    } catch {
      // Fall through
    }
  }
  if (typeof localStorage !== "undefined") {
    try {
      const stored = localStorage.getItem(DEV_CLIENT_SYNC_SECRET_KEY)
      if (stored) {
        const decoded = decodeMirrorBase64Url(stored)
        if (decoded.byteLength === 32) return decoded
      }
    } catch {
      // Fall through
    }
  }
  if (inMemoryFallbackClientSecret32 && inMemoryFallbackClientSecret32.byteLength === 32) {
    return inMemoryFallbackClientSecret32
  }
  const generated = globalThis.crypto.getRandomValues(new Uint8Array(32))
  inMemoryFallbackClientSecret32 = generated
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(DEV_CLIENT_SYNC_SECRET_KEY, encodeMirrorBase64Url(generated))
    } catch {
      // Ignore storage quota errors
    }
  }
  return generated
}

function saveBrowserFallbackCloudVault(record: MobileCloudVaultRecord | null): void {
  if (record?.clientSyncSecretBase64Url) {
    try {
      resolveOrCreateBrowserClientSecret32(record.clientSyncSecretBase64Url)
    } catch {
      // Ignore invalid override
    }
  }
  if (typeof localStorage === "undefined") return
  try {
    if (record === null) {
      localStorage.removeItem(DEV_CLOUD_VAULT_KEY)
    } else {
      localStorage.setItem(DEV_CLOUD_VAULT_KEY, JSON.stringify(record))
    }
  } catch {
    // ignore storage quota errors in ephemeral browser contexts
  }
}

function loadBrowserFallbackHosts(): Array<BrowserFallbackHostRecord> {
  if (typeof localStorage === "undefined") return []
  try {
    const raw = localStorage.getItem(DEV_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? (parsed as Array<BrowserFallbackHostRecord>) : []
  } catch {
    return []
  }
}

function saveBrowserFallbackHosts(hosts: ReadonlyArray<BrowserFallbackHostRecord>): void {
  if (typeof localStorage === "undefined") return
  try {
    localStorage.setItem(DEV_STORAGE_KEY, JSON.stringify(hosts))
  } catch {
    // ignore storage quota errors in ephemeral browser contexts
  }
}

function stripBidiControls(raw: string): string {
  let out = ""
  for (const ch of raw) {
    const cp = ch.codePointAt(0) ?? 0
    if (cp < 32 || (cp >= 0x7f && cp <= 0x9f)) continue
    if (cp === 0x061c || cp === 0x200e || cp === 0x200f) continue
    if ((cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2066 && cp <= 0x2069)) continue
    out += ch
  }
  const trimmed = out.trim().slice(0, 64)
  return trimmed.length > 0 ? trimmed : "Psionic Host"
}

const ED25519_SPKI_PREFIX = new Uint8Array([
  0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00
])
const BROWSER_CHALLENGE_RE = /^[A-Za-z0-9_-]{8,128}$/

function decodeBase64UrlBytes(raw: string): Uint8Array | null {
  try {
    const padded = raw.replaceAll("-", "+").replaceAll("_", "/")
    const padLen = (4 - (padded.length % 4)) % 4
    const bin = atob(padded + "=".repeat(padLen))
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i += 1) {
      out[i] = bin.charCodeAt(i)
    }
    return out
  } catch {
    return null
  }
}

function mintBrowserChallengeNonce(): string {
  const bytes = new Uint8Array(18)
  globalThis.crypto.getRandomValues(bytes)
  let raw = ""
  for (let i = 0; i < bytes.byteLength; i += 1) {
    raw += String.fromCharCode(bytes[i]!)
  }
  return btoa(raw).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "")
}

export async function verifyBrowserHostProofHeader(options: {
  readonly routeKind: CandidateRouteKind
  readonly pinnedHostKey?: string | undefined
  readonly expectedServerId: string
  readonly actualServerId: string
  readonly expectedChallenge: string
  readonly hostProofHeader?: string | null | undefined
  readonly nowUnixSec?: number | undefined
}): Promise<boolean> {
  const routeIsRemote = options.routeKind === "blind_tunnel" || options.routeKind === "custom"
  const trimmedPinned = options.pinnedHostKey?.trim() ?? ""
  const hasPinnedKey = trimmedPinned.length > 0
  if (!options.expectedServerId || options.actualServerId !== options.expectedServerId) {
    return false
  }
  if (!routeIsRemote && !hasPinnedKey) {
    return true
  }
  if (!hasPinnedKey) {
    return false
  }
  const spkiCandidate = decodeBase64UrlBytes(trimmedPinned)
  if (!spkiCandidate) return false
  let spkiBytes: Uint8Array
  if (
    spkiCandidate.byteLength === 44 &&
    ED25519_SPKI_PREFIX.every((b, idx) => spkiCandidate[idx] === b)
  ) {
    spkiBytes = spkiCandidate
  } else if (spkiCandidate.byteLength === 32) {
    spkiBytes = new Uint8Array(44)
    spkiBytes.set(ED25519_SPKI_PREFIX, 0)
    spkiBytes.set(spkiCandidate, 12)
  } else {
    return false
  }
  const rawProof = options.hostProofHeader?.trim() ?? ""
  const parts = rawProof.split(".")
  if (parts.length !== 3) return false
  const [tsStr, echoedChallenge, sigB64] = parts as [string, string, string]
  if (
    !/^-?\d+$/.test(tsStr) ||
    !BROWSER_CHALLENGE_RE.test(echoedChallenge) ||
    echoedChallenge !== options.expectedChallenge ||
    !sigB64
  ) {
    return false
  }
  const tsSec = Number.parseInt(tsStr, 10)
  if (!Number.isSafeInteger(tsSec) || tsSec <= 0) {
    return false
  }
  const nowSec = options.nowUnixSec ?? Math.floor(Date.now() / 1000)
  const proofAgeSec = nowSec - tsSec
  if (!Number.isSafeInteger(proofAgeSec) || proofAgeSec < -30 || proofAgeSec > 120) {
    return false
  }
  const sigBytes = decodeBase64UrlBytes(sigB64)
  if (!sigBytes || sigBytes.byteLength !== 64) {
    return false
  }
  try {
    const pubKey = await globalThis.crypto.subtle.importKey(
      "spki",
      spkiBytes.buffer.slice(
        spkiBytes.byteOffset,
        spkiBytes.byteOffset + spkiBytes.byteLength
      ) as ArrayBuffer,
      { name: "Ed25519" },
      false,
      ["verify"]
    )
    const msg = new TextEncoder().encode(
      `psionic-host-proof-v1:${options.actualServerId}:${tsSec}:${options.expectedChallenge}`
    )
    return await globalThis.crypto.subtle.verify(
      "Ed25519",
      pubKey,
      sigBytes.buffer.slice(
        sigBytes.byteOffset,
        sigBytes.byteOffset + sigBytes.byteLength
      ) as ArrayBuffer,
      msg.buffer as ArrayBuffer
    )
  } catch {
    return false
  }
}

async function probeBrowserCandidateWithHostProof(
  cand: CandidateRouteUrl,
  rec: BrowserFallbackHostRecord
): Promise<{
  readonly ok: boolean
  readonly rttMs: number
  readonly status: "ok" | "auth_failed" | "unreachable"
  readonly detail: string
}> {
  const routeIsRemote = cand.kind === "blind_tunnel" || cand.kind === "custom"
  const hasPinnedKey = Boolean(rec.pinnedHostKey && rec.pinnedHostKey.trim().length > 0)
  if (routeIsRemote && !hasPinnedKey) {
    return {
      ok: false,
      rttMs: 0,
      status: "auth_failed",
      detail: "Missing pinned host key for remote route"
    }
  }
  const started = Date.now()
  if (routeIsRemote || hasPinnedKey) {
    // Zero-bearer cryptographic preflight: never transmit `Authorization: Bearer pss1.*`
    // before verifying Ed25519 X-Psionic-Host-Proof!
    const preChallenge = mintBrowserChallengeNonce()
    let preRes: Response
    try {
      preRes = await fetch(`${cand.url}/api/health`, {
        headers: {
          Accept: "application/json",
          "X-Psionic-Challenge": preChallenge
        }
      })
    } catch (err) {
      return {
        ok: false,
        rttMs: Math.max(1, Date.now() - started),
        status: "unreachable",
        detail: err instanceof Error ? err.message : "Unreachable"
      }
    }
    const headerSid = preRes.headers.get("x-psionic-server-id")?.trim() ?? ""
    let bodySid = ""
    if (!headerSid && preRes.ok) {
      const preJson = (await preRes.json().catch(() => ({}))) as { id?: string }
      if (typeof preJson.id === "string") bodySid = preJson.id
    }
    const preProofOk = await verifyBrowserHostProofHeader({
      routeKind: cand.kind,
      pinnedHostKey: rec.pinnedHostKey,
      expectedServerId: rec.hostId,
      actualServerId: headerSid || bodySid,
      expectedChallenge: preChallenge,
      hostProofHeader: preRes.headers.get("x-psionic-host-proof")
    })
    if (!preProofOk) {
      return {
        ok: false,
        rttMs: Math.max(1, Date.now() - started),
        status: "auth_failed",
        detail: "Host identity proof rejected"
      }
    }
  }
  const challenge = mintBrowserChallengeNonce()
  try {
    const res = await fetch(`${cand.url}/api/health`, {
      headers: {
        Authorization: `Bearer ${rec.token}`,
        Accept: "application/json",
        "X-Psionic-Challenge": challenge
      }
    })
    const rttMs = Math.max(1, Date.now() - started)
    if (!res.ok) {
      return {
        ok: false,
        rttMs,
        status: res.status === 401 || res.status === 403 ? "auth_failed" : "unreachable",
        detail: `HTTP ${res.status}`
      }
    }
    const healthJson = (await res.json().catch(() => ({}))) as { id?: string }
    const actualId = typeof healthJson.id === "string" ? healthJson.id : rec.hostId
    if (healthJson.id && healthJson.id !== rec.hostId) {
      return { ok: false, rttMs, status: "auth_failed", detail: "Server ID mismatch" }
    }
    const proofOk = await verifyBrowserHostProofHeader({
      routeKind: cand.kind,
      pinnedHostKey: rec.pinnedHostKey,
      expectedServerId: rec.hostId,
      actualServerId: actualId,
      expectedChallenge: challenge,
      hostProofHeader: res.headers.get("x-psionic-host-proof")
    })
    if (!proofOk) {
      return { ok: false, rttMs, status: "auth_failed", detail: "Host identity proof rejected" }
    }
    return { ok: true, rttMs, status: "ok", detail: `HTTP ${res.status}` }
  } catch (err) {
    return {
      ok: false,
      rttMs: Math.max(1, Date.now() - started),
      status: "unreachable",
      detail: err instanceof Error ? err.message : "Unreachable"
    }
  }
}

function classifyCandidateUrl(rawUrl: string): CandidateRouteKind {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase()
    if (host.endsWith(".ts.net") || host.startsWith("100.")) return "tailscale"
    if (host.includes(".tunnel.") || host.endsWith(".opentunnel.xyz")) return "blind_tunnel"
    if (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host.endsWith(".local") ||
      host.startsWith("192.168.") ||
      host.startsWith("10.")
    ) {
      return "lan"
    }
    return "custom"
  } catch {
    return "custom"
  }
}

export function isSessionDeepLinkUri(rawInput: string): boolean {
  const trimmed = rawInput.trim()
  if (!trimmed) return false
  try {
    const parsed = new URL(trimmed)
    const scheme = parsed.protocol.replace(":", "").toLowerCase()
    if (scheme !== "psioniccode" && scheme !== "openagents") return false
    const host = parsed.hostname.toLowerCase()
    const pathHead = parsed.pathname.replace(/^\/+/, "").split("/")[0]?.toLowerCase() ?? ""
    return host === "session" || (host === "" && pathHead === "session")
  } catch {
    return false
  }
}

export function parseSessionDeepLinkUri(rawInput: string): MobileSessionDeepLink | undefined {
  const trimmed = rawInput.trim()
  if (!isSessionDeepLinkUri(trimmed)) return undefined
  try {
    const parsed = new URL(trimmed)
    const sessionId =
      (
        parsed.searchParams.get("sessionId") ??
        parsed.searchParams.get("sessionID") ??
        parsed.searchParams.get("id")
      )?.trim() ?? ""
    if (!sessionId) return undefined
    const hostId =
      (
        parsed.searchParams.get("hostId") ??
        parsed.searchParams.get("hostID") ??
        parsed.searchParams.get("serverId")
      )?.trim() || undefined
    return {
      uri: trimmed,
      ...(hostId ? { hostId } : {}),
      sessionId
    }
  } catch {
    return undefined
  }
}

export function parsePairInputClient(rawInput: string): PendingPairPreview {
  const trimmed = rawInput.trim()
  if (!trimmed) {
    throw new Error("Enter a pairing link or URL")
  }
  const parsed = new URL(trimmed)
  const scheme = parsed.protocol.replace(":", "").toLowerCase()
  if (scheme === "psioniccode" || scheme === "openagents") {
    const code =
      (parsed.searchParams.get("c") ?? parsed.searchParams.get("code"))?.trim() ?? ""
    const rawUrls = [
      ...parsed.searchParams.getAll("u"),
      ...parsed.searchParams.getAll("url"),
      ...parsed.searchParams.getAll("relay"),
      ...(parsed.searchParams.get("urls")?.split(",") ?? [])
    ]
      .map((u) => u.trim().replace(/\/+$/, ""))
      .filter((u) => u.startsWith("http://") || u.startsWith("https://"))
    if (!code || rawUrls.length === 0) {
      throw new Error("Pairing link is missing code or host URL")
    }
    const primary = new URL(rawUrls[0]!)
    const candidates: Array<CandidateRouteUrl> = rawUrls.map((url) => ({
      kind: classifyCandidateUrl(url),
      url
    }))
    const hostPublicKeySpki =
      (parsed.searchParams.get("hk") ?? parsed.searchParams.get("hostKey"))?.trim() || undefined
    return {
      rawInput: trimmed,
      authority: primary.host,
      sanitizedName: stripBidiControls(
        parsed.searchParams.get("n") ?? parsed.searchParams.get("name") ?? primary.hostname
      ),
      code,
      confirmationCode:
        parsed.searchParams.get("cc") ?? parsed.searchParams.get("confirm") ?? undefined,
      candidateUrls: candidates,
      redeemUrl: rawUrls[0]!,
      ...(hostPublicKeySpki ? { hostPublicKeySpki } : {})
    }
  }
  if (scheme === "http" || scheme === "https") {
    const origin = `${parsed.protocol}//${parsed.host}`
    let code = parsed.searchParams.get("code")?.trim() ?? ""
    if (!code && parsed.pathname.startsWith("/auth/connect/")) {
      code = decodeURIComponent(parsed.pathname.slice("/auth/connect/".length)).trim()
    }
    if (!code && parsed.hash.startsWith("#pair=")) {
      code = decodeURIComponent(parsed.hash.slice("#pair=".length)).trim()
    }
    if (!code) {
      throw new Error("Pairing URL does not contain a pairing code")
    }
    return {
      rawInput: trimmed,
      authority: parsed.host,
      sanitizedName: stripBidiControls(parsed.hostname),
      code,
      candidateUrls: [{ kind: classifyCandidateUrl(origin), url: origin }],
      redeemUrl: origin
    }
  }
  throw new Error(`Unsupported pairing scheme: ${scheme}`)
}

const ensureReceiverInstalled = (): void => {
  if (typeof window === "undefined") return
  const w = window as PsionicMobileWindow
  if (
    typeof w.__psionicMobileRecv === "function" &&
    typeof w.__psionicMobileOpenSessionUri === "function" &&
    typeof w.__psionicMobileZealotProgress === "function"
  ) {
    return
  }
  w.__psionicMobileRecv = (payload: BridgeReplyEnvelope) => {
    const entry = pendingCalls.get(payload.id)
    if (!entry) return
    pendingCalls.delete(payload.id)
    clearTimeout(entry.timer)
    if (payload.ok) {
      entry.resolve(payload.result)
    } else {
      entry.reject(new Error(payload.error ?? "Native bridge call failed"))
    }
  }
  w.__psionicMobileSseFrame = (frame: MobileSseFrameEvent) => {
    for (const fn of sseListeners) fn(frame)
  }
  w.__psionicMobileNetworkChanged = (ev: MobileNetworkChangeEvent) => {
    for (const fn of networkListeners) fn(ev)
  }
  w.__psionicMobileOpenPairUri = (payload: { readonly uri?: string }) => {
    const uri = payload?.uri?.trim()
    if (!uri) return
    if (isSessionDeepLinkUri(uri)) {
      for (const fn of sessionUriListeners) fn(uri)
      return
    }
    for (const fn of pairUriListeners) fn(uri)
  }
  w.__psionicMobileOpenSessionUri = (payload: { readonly uri?: string }) => {
    const uri = payload?.uri?.trim()
    if (!uri) return
    for (const fn of sessionUriListeners) fn(uri)
  }
  w.__psionicMobilePendingShare = () => {
    for (const fn of pendingShareListeners) fn()
  }
  w.__psionicMobileVoiceEvent = (ev: MobileVoiceDuplexEvent) => {
    for (const fn of voiceEventListeners) fn(ev)
  }
  w.__psionicMobileZealotProgress = (ev: MobileZealotDownloadProgressEvent) => {
    for (const fn of zealotProgressListeners) fn(ev)
  }
}

export const subscribeMobileSseFrames = (
  listener: (frame: MobileSseFrameEvent) => void
): (() => void) => {
  ensureReceiverInstalled()
  sseListeners.add(listener)
  return () => {
    sseListeners.delete(listener)
  }
}

export const subscribeMobileNetworkChanges = (
  listener: (event: MobileNetworkChangeEvent) => void
): (() => void) => {
  ensureReceiverInstalled()
  networkListeners.add(listener)
  return () => {
    networkListeners.delete(listener)
  }
}

export const subscribeIncomingPairUris = (listener: (uri: string) => void): (() => void) => {
  ensureReceiverInstalled()
  pairUriListeners.add(listener)
  return () => {
    pairUriListeners.delete(listener)
  }
}

export const subscribeIncomingSessionUris = (listener: (uri: string) => void): (() => void) => {
  ensureReceiverInstalled()
  sessionUriListeners.add(listener)
  return () => {
    sessionUriListeners.delete(listener)
  }
}

export const subscribePendingSharesAvailable = (listener: () => void): (() => void) => {
  ensureReceiverInstalled()
  pendingShareListeners.add(listener)
  return () => {
    pendingShareListeners.delete(listener)
  }
}

export const subscribeMobileVoiceEvents = (
  listener: (event: MobileVoiceDuplexEvent) => void
): (() => void) => {
  ensureReceiverInstalled()
  voiceEventListeners.add(listener)
  return () => {
    voiceEventListeners.delete(listener)
  }
}

export const subscribeMobileZealotProgress = (
  listener: (event: MobileZealotDownloadProgressEvent) => void
): (() => void) => {
  ensureReceiverInstalled()
  zealotProgressListeners.add(listener)
  return () => {
    zealotProgressListeners.delete(listener)
  }
}

export const isNativeIosBridgeAvailable = (): boolean =>
  typeof window !== "undefined" &&
  typeof (window as PsionicMobileWindow).webkit?.messageHandlers?.psionicMobile?.postMessage ===
    "function"

export const isNativeAndroidBridgeAvailable = (): boolean =>
  typeof window !== "undefined" &&
  typeof (window as PsionicMobileWindow).psionicMobileAndroid?.postMessage === "function"

export const isNativeMobileBridgeAvailable = (): boolean =>
  isNativeIosBridgeAvailable() || isNativeAndroidBridgeAvailable()

function readAndroidSyncInitSnapshot(): Partial<MobileInitSnapshot> | undefined {
  if (typeof window === "undefined") return undefined
  const getter = (window as PsionicMobileWindow).psionicMobileAndroid?.getInitSnapshotJson
  if (typeof getter !== "function") return undefined
  try {
    const parsed = JSON.parse(getter()) as unknown
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Partial<MobileInitSnapshot>)
      : undefined
  } catch {
    return undefined
  }
}

export const readMobileInitSnapshot = (): MobileInitSnapshot => {
  const raw =
    typeof window !== "undefined"
      ? ((window as PsionicMobileWindow).__PSIONIC_MOBILE_INIT__ ?? readAndroidSyncInitSnapshot())
      : undefined
  const hasIosHandler = isNativeIosBridgeAvailable()
  const hasAndroidHandler = isNativeAndroidBridgeAvailable()
  const hashPair =
    typeof window !== "undefined" && window.location.hash.startsWith("#pair=")
      ? `${window.location.origin}/auth/connect/${window.location.hash.slice("#pair=".length)}`
      : undefined
  const hashSession =
    typeof window !== "undefined" && window.location.hash.startsWith("#session=")
      ? decodeURIComponent(window.location.hash.slice("#session=".length)).trim()
      : undefined
  const rawPendingPair =
    typeof raw?.pendingPairUri === "string" && raw.pendingPairUri.trim().length > 0
      ? raw.pendingPairUri.trim()
      : undefined
  const rawPendingSession =
    typeof raw?.pendingSessionUri === "string" && raw.pendingSessionUri.trim().length > 0
      ? raw.pendingSessionUri.trim()
      : undefined
  const pendingPairIsSession = rawPendingPair !== undefined && isSessionDeepLinkUri(rawPendingPair)
  const pendingSessionUri =
    rawPendingSession ?? (pendingPairIsSession ? rawPendingPair : undefined) ?? hashSession
  const pendingPairUri = pendingPairIsSession ? hashPair : (rawPendingPair ?? hashPair)
  return {
    schema: PSIONIC_MOBILE_BRIDGE_SCHEMA_V1,
    os:
      raw?.os === "ios" || hasIosHandler
        ? "ios"
        : raw?.os === "android" || hasAndroidHandler
          ? "android"
          : "web",
    appVersion: typeof raw?.appVersion === "string" ? raw.appVersion : "0.6.0",
    buildNumber: typeof raw?.buildNumber === "string" ? raw.buildNumber : "2",
    delivery:
      raw?.delivery === "embedded" || raw?.delivery === "hmr"
        ? raw.delivery
        : hasIosHandler || hasAndroidHandler
          ? "embedded"
          : "browser",
    initialSeq: typeof raw?.initialSeq === "number" ? raw.initialSeq : 1,
    pendingPairUri,
    ...(pendingSessionUri ? { pendingSessionUri } : {})
  }
}

const parseBridgeRpcResult = (raw: unknown): MobileBridgeRpcResult => {
  if (typeof raw !== "object" || raw === null) return {}
  const r = raw as Record<string, unknown>
  return {
    ok: typeof r["ok"] === "boolean" ? r["ok"] : undefined,
    seq: typeof r["seq"] === "number" ? r["seq"] : undefined,
    source: typeof r["source"] === "string" ? r["source"] : undefined,
    hosts: Array.isArray(r["hosts"]) ? (r["hosts"] as ReadonlyArray<PairedHostSummary>) : undefined,
    preview:
      typeof r["preview"] === "object" && r["preview"] !== null
        ? (r["preview"] as PendingPairPreview)
        : undefined,
    host:
      typeof r["host"] === "object" && r["host"] !== null
        ? (r["host"] as PairedHostSummary)
        : undefined,
    doctor:
      typeof r["doctor"] === "object" && r["doctor"] !== null
        ? (r["doctor"] as HostDoctorReport)
        : undefined,
    discoveredHosts: Array.isArray(r["discoveredHosts"])
      ? (r["discoveredHosts"] as ReadonlyArray<DiscoveredLanHost>)
      : undefined,
    qrUri: typeof r["qrUri"] === "string" ? r["qrUri"] : undefined,
    status: typeof r["status"] === "number" ? r["status"] : undefined,
    body: typeof r["body"] === "string" ? r["body"] : undefined,
    streamId: typeof r["streamId"] === "string" ? r["streamId"] : undefined,
    matches: Array.isArray(r["matches"])
      ? (r["matches"] as ReadonlyArray<MobileFuzzyMatch>)
      : undefined,
    ota:
      typeof r["ota"] === "object" && r["ota"] !== null
        ? (r["ota"] as MobileOtaStatus)
        : undefined,
    otaStage:
      typeof r["otaStage"] === "object" && r["otaStage"] !== null
        ? (r["otaStage"] as MobileOtaStageResult)
        : undefined,
    otaApply:
      typeof r["otaApply"] === "object" && r["otaApply"] !== null
        ? (r["otaApply"] as MobileOtaApplyResult)
        : undefined,
    attachments: Array.isArray(r["attachments"])
      ? (r["attachments"] as ReadonlyArray<MobilePickedAttachment>)
      : undefined,
    shares: Array.isArray(r["shares"])
      ? (r["shares"] as ReadonlyArray<MobilePendingShareItem>)
      : undefined,
    callbackUrl: typeof r["callbackUrl"] === "string" ? r["callbackUrl"] : undefined,
    prfOutputBase64Url:
      typeof r["prfOutputBase64Url"] === "string" ? r["prfOutputBase64Url"] : undefined,
    credentialId: typeof r["credentialId"] === "string" ? r["credentialId"] : undefined,
    cloudVault:
      r["cloudVault"] === null
        ? null
        : typeof r["cloudVault"] === "object" && r["cloudVault"] !== null
          ? (r["cloudVault"] as MobileCloudVaultRecord)
          : undefined,
    active: typeof r["active"] === "boolean" ? r["active"] : undefined,
    aecEnabled: typeof r["aecEnabled"] === "boolean" ? r["aecEnabled"] : undefined,
    sampleRateHz: typeof r["sampleRateHz"] === "number" ? r["sampleRateHz"] : undefined,
    endpoint: typeof r["endpoint"] === "string" ? r["endpoint"] : undefined,
    activityActive: typeof r["activityActive"] === "boolean" ? r["activityActive"] : undefined,
    throttled: typeof r["throttled"] === "boolean" ? r["throttled"] : undefined,
    openedUrl: typeof r["openedUrl"] === "string" ? r["openedUrl"] : undefined,
    shared: typeof r["shared"] === "boolean" ? r["shared"] : undefined,
    pendingPairUri:
      typeof r["pendingPairUri"] === "string" ? r["pendingPairUri"] : undefined,
    pendingSessionUri:
      typeof r["pendingSessionUri"] === "string" ? r["pendingSessionUri"] : undefined,
    zealotStatus:
      typeof r["zealotStatus"] === "object" && r["zealotStatus"] !== null
        ? (r["zealotStatus"] as MobileZealotStatus)
        : undefined,
    zealotProbe:
      typeof r["zealotProbe"] === "object" && r["zealotProbe"] !== null
        ? (r["zealotProbe"] as MobileZealotProbeResult)
        : undefined,
    zealotBench:
      typeof r["zealotBench"] === "object" && r["zealotBench"] !== null
        ? (r["zealotBench"] as MobileZealotBenchReceipt)
        : undefined,
    gpuBackend: r["gpuBackend"] === "metal" || r["gpuBackend"] === "none" ? r["gpuBackend"] : undefined,
    surfaceId: typeof r["surfaceId"] === "string" ? r["surfaceId"] : undefined,
    scene: r["scene"] === "none" || r["scene"] === "psionic-pair" ? r["scene"] : undefined,
    visible: typeof r["visible"] === "boolean" ? r["visible"] : undefined,
    voiceStatus:
      typeof r["voiceStatus"] === "object" && r["voiceStatus"] !== null
        ? (r["voiceStatus"] as MobileVoiceStatus)
        : undefined,
    dictation:
      typeof r["dictation"] === "object" && r["dictation"] !== null
        ? (r["dictation"] as MobileVoiceDictationResult)
        : undefined,
    epoch: typeof r["epoch"] === "number" ? r["epoch"] : undefined,
    dictationMode:
      r["dictationMode"] === "hold" || r["dictationMode"] === "tap"
        ? r["dictationMode"]
        : undefined
  }
}

function asciiLowerCode(code: number): number {
  return code >= 65 && code <= 90 ? code + 32 : code
}

function isWordSepCode(code: number): boolean {
  return code === 47 || code === 95 || code === 45 || code === 46
}

function fuzzyScanFromClient(
  candidate: string,
  query: string,
  startIdx: number,
  basenameStart: number
): number {
  let qi = 0
  let score = 0
  let prevMatch = -2
  for (let ci = startIdx; ci < candidate.length; ci += 1) {
    if (qi < query.length) {
      const origC = candidate.charCodeAt(ci)
      const origQ = query.charCodeAt(qi)
      if (asciiLowerCode(origC) === asciiLowerCode(origQ)) {
        score += 10
        if (origC === origQ) score += 2
        if (ci === prevMatch + 1) score += 12
        if (ci === 0) score += 20
        if (ci === basenameStart) score += 28
        if (ci >= basenameStart) score += 8
        if (ci > 0) {
          const prevC = candidate.charCodeAt(ci - 1)
          if (isWordSepCode(prevC)) {
            score += 16
          } else if (prevC >= 97 && prevC <= 122 && origC >= 65 && origC <= 90) {
            score += 14
          }
        }
        prevMatch = ci
        qi += 1
      }
    }
  }
  if (qi < query.length) return -1
  const penalty = candidate.length - query.length
  return score <= penalty ? 1 : score - penalty
}

export function fuzzyScoreClient(candidate: string, query: string): number {
  if (candidate.length === 0 || candidate.length > 1024 || query.length > 256) return -1
  if (query.length === 0) return 0
  if (query.length > candidate.length) return -1
  let basenameStart = 0
  for (let i = 0; i < candidate.length; i += 1) {
    if (candidate.charCodeAt(i) === 47) basenameStart = i + 1
  }
  const fullScore = fuzzyScanFromClient(candidate, query, 0, basenameStart)
  const baseScore = fuzzyScanFromClient(candidate, query, basenameStart, basenameStart)
  return baseScore > fullScore ? baseScore : fullScore
}

export function rankFuzzyMatchesClient(
  candidates: ReadonlyArray<string>,
  query: string,
  limit = 20
): ReadonlyArray<MobileFuzzyMatch> {
  const maxItems = Math.max(1, Math.min(200, Math.trunc(limit)))
  const scored: Array<MobileFuzzyMatch> = []
  for (let i = 0; i < candidates.length; i += 1) {
    const value = candidates[i] ?? ""
    const score = fuzzyScoreClient(value, query)
    if (score >= 0) {
      scored.push({ value, index: i, score })
    }
  }
  scored.sort((a, b) => b.score - a.score || a.value.length - b.value.length || a.index - b.index)
  return scored.slice(0, maxItems)
}

async function runBrowserBridgeFallback(
  method: MobileBridgeRpcMethod,
  params: MobileBridgeRpcParams
): Promise<MobileBridgeRpcResult> {
  switch (method) {
    case "boot.getInitSnapshot": {
      const snap = readMobileInitSnapshot()
      return {
        ok: true,
        seq: snap.initialSeq,
        source: snap.delivery,
        ...(browserPendingPsb1Continuation
          ? { psb1Continuation: browserPendingPsb1Continuation }
          : snap.psb1Continuation
            ? { psb1Continuation: snap.psb1Continuation }
            : {})
      }
    }
    case "boot.markInteractive": {
      if (typeof params.wgslCompileOk === "boolean") {
        const ota: MobileOtaStatus = {
          schema: PSIONIC_MOBILE_PMU1_SCHEMA_V1,
          bootSlot: params.wgslCompileOk ? "active_ota" : "embedded",
          embeddedGeneration: 1,
          activeGeneration: params.wgslCompileOk ? 1 : 0,
          stagedGeneration: 0,
          stagedStrikes: params.wgslCompileOk ? 0 : 1,
          quarantinedGenerations: [],
          runtimeFingerprint: "0".repeat(64)
        }
        return {
          ok: true,
          otaShaderReport: {
            promoted: params.wgslCompileOk,
            rolledBack: !params.wgslCompileOk,
            quarantined: false,
            activeGeneration: ota.activeGeneration,
            status: ota
          }
        }
      }
      browserPendingPsb1Continuation = undefined
      return { ok: true }
    }
    case "device.haptic":
      return { ok: true }
    case "core.ping": {
      const seq = typeof params.seq === "number" ? params.seq : 0
      const nextSeq = seq >= 0 && seq < 1_000_000 ? seq + 1 : -1
      return { seq: nextSeq, source: "ts-dev-fallback" }
    }
    case "hosts.list": {
      const hosts = loadBrowserFallbackHosts().map(({ token: _t, ...summary }) => summary)
      return { hosts }
    }
    case "hosts.previewPair": {
      const preview = parsePairInputClient(params.rawInput ?? "")
      try {
        const res = await fetch(
          `${preview.redeemUrl}/auth/connect/${encodeURIComponent(preview.code)}`,
          {
            method: "GET",
            headers: {
              Accept: "application/json",
              "X-Psionic-Redeem": "1"
            }
          }
        )
        if (res.ok) {
          const json = (await res.json()) as Record<string, unknown>
          return {
            preview: {
              ...preview,
              sanitizedName:
                typeof json["hostName"] === "string"
                  ? stripBidiControls(json["hostName"])
                  : preview.sanitizedName,
              confirmationCode:
                typeof json["confirmationCode"] === "string"
                  ? json["confirmationCode"]
                  : preview.confirmationCode,
              ...(typeof json["hostPublicKeySpki"] === "string" && !preview.hostPublicKeySpki
                ? { hostPublicKeySpki: json["hostPublicKeySpki"] }
                : {})
            }
          }
        }
      } catch {
        // Return local parsed preview if offline preflight fails
      }
      return { preview }
    }
    case "hosts.redeemPair": {
      const preview = parsePairInputClient(params.rawInput ?? "")
      const res = await fetch(`${preview.redeemUrl}/api/pair/redeem`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          code: preview.code,
          deviceName: params.deviceName ?? "Psionic Mobile Web"
        })
      })
      const text = await res.text()
      if (!res.ok) {
        throw new Error(`Pair redeem failed (${res.status}): ${text}`)
      }
      const json = JSON.parse(text) as Record<string, unknown>
      const token =
        typeof json["sessionToken"] === "string"
          ? json["sessionToken"]
          : typeof json["token"] === "string"
            ? json["token"]
            : ""
      if (!token) throw new Error("Missing sessionToken in redeem response")
      const hostId =
        typeof json["serverId"] === "string"
          ? json["serverId"]
          : typeof json["hostId"] === "string"
            ? json["hostId"]
            : preview.authority
      const candidateUrls = Array.isArray(json["candidateUrls"])
        ? (json["candidateUrls"] as ReadonlyArray<CandidateRouteUrl>)
        : preview.candidateUrls
      const serverHostKey =
        typeof json["hostPublicKeySpki"] === "string" && json["hostPublicKeySpki"].trim().length > 0
          ? json["hostPublicKeySpki"].trim()
          : undefined
      if (preview.hostPublicKeySpki && serverHostKey && preview.hostPublicKeySpki !== serverHostKey) {
        throw new Error("Host identity key mismatch during pairing")
      }
      const pinnedHostKey = preview.hostPublicKeySpki ?? serverHostKey
      const redeemRouteKind = classifyCandidateUrl(preview.redeemUrl)
      const requiresHostProof =
        redeemRouteKind === "blind_tunnel" ||
        redeemRouteKind === "custom" ||
        Boolean(pinnedHostKey && pinnedHostKey.trim().length > 0)
      const record: BrowserFallbackHostRecord = {
        hostId,
        displayName: stripBidiControls(
          typeof json["hostName"] === "string" ? json["hostName"] : preview.sanitizedName
        ),
        authority: preview.authority,
        platform: typeof json["platform"] === "string" ? json["platform"] : "darwin",
        version: typeof json["version"] === "string" ? json["version"] : "0.6.0",
        deviceId: typeof json["deviceId"] === "string" ? json["deviceId"] : "dev_browser",
        expiresAt: typeof json["expiresAt"] === "string" ? json["expiresAt"] : "",
        candidateUrls,
        ...(requiresHostProof
          ? { reachability: "offline" as const }
          : {
              activeUrl: preview.redeemUrl,
              activeRouteKind: redeemRouteKind,
              rttMs: 4,
              reachability: "connected" as const
            }),
        lastSeenAt: new Date().toISOString(),
        token,
        ...(pinnedHostKey ? { pinnedHostKey } : {})
      }
      const existing = loadBrowserFallbackHosts().filter((h) => h.hostId !== hostId)
      existing.push(record)
      saveBrowserFallbackHosts(existing)
      if (requiresHostProof) {
        await runBrowserBridgeFallback("hosts.race", { hostId })
        const raced = loadBrowserFallbackHosts().find((h) => h.hostId === hostId) ?? record
        const { token: _omitRaced, pinnedHostKey: _pkRaced, ...racedSummary } = raced
        return { host: racedSummary }
      }
      const { token: _omit, pinnedHostKey: _pk, ...summary } = record
      return { host: summary }
    }
    case "hosts.remove": {
      const remaining = loadBrowserFallbackHosts().filter((h) => h.hostId !== params.hostId)
      saveBrowserFallbackHosts(remaining)
      return {
        ok: true,
        hosts: remaining.map(({ token: _t, ...s }) => s)
      }
    }
    case "hosts.race": {
      const records = loadBrowserFallbackHosts()
      const updated: Array<BrowserFallbackHostRecord> = []
      for (const rec of records) {
        if (params.hostId && rec.hostId !== params.hostId) {
          updated.push(rec)
          continue
        }
        let won: { url: string; kind: CandidateRouteKind; rttMs: number } | undefined
        let anyAuthFailed = false
        let sawUnpinnedLanMock404 = false
        const requiresProofForHost =
          Boolean(rec.pinnedHostKey && rec.pinnedHostKey.trim().length > 0) ||
          rec.candidateUrls.some((c) => c.kind === "blind_tunnel" || c.kind === "custom")
        for (const cand of rec.candidateUrls) {
          const outcome = await probeBrowserCandidateWithHostProof(cand, rec)
          if (outcome.ok) {
            won = { url: cand.url, kind: cand.kind, rttMs: outcome.rttMs }
            break
          }
          if (outcome.status === "auth_failed") {
            anyAuthFailed = true
          } else if (!requiresProofForHost && cand.kind === "lan" && outcome.detail === "HTTP 404") {
            sawUnpinnedLanMock404 = true
          }
        }
        let nextCandidateUrls = rec.candidateUrls
        if (!won && browserLanDiscoveryProvider) {
          const discovered = await browserLanDiscoveryProvider(params.timeoutMs).catch(() => [])
          for (const lanHost of discovered) {
            if (lanHost.serverId !== rec.hostId) continue
            const cleanUrl = lanHost.url.trim().replace(/\/+$/, "")
            if (!cleanUrl.startsWith("http://") && !cleanUrl.startsWith("https://")) continue
            const lanCand: CandidateRouteUrl = { kind: "lan", url: cleanUrl }
            const outcome = await probeBrowserCandidateWithHostProof(lanCand, rec)
            if (!outcome.ok) continue
            const verifyIdRes = await fetch(`${cleanUrl}/api/health`, {
              headers: { Authorization: `Bearer ${rec.token}` }
            }).catch(() => null)
            if (!verifyIdRes || !verifyIdRes.ok) continue
            const healthJson = (await verifyIdRes.json().catch(() => ({}))) as { id?: string }
            if (healthJson.id !== rec.hostId) continue
            won = { url: cleanUrl, kind: "lan", rttMs: outcome.rttMs }
            if (!nextCandidateUrls.some((c) => c.url === cleanUrl)) {
              nextCandidateUrls = [{ kind: "lan", url: cleanUrl }, ...nextCandidateUrls]
            }
            break
          }
        }
        if (won) {
          updated.push({
            ...rec,
            candidateUrls: nextCandidateUrls,
            activeUrl: won.url,
            activeRouteKind: won.kind,
            rttMs: won.rttMs,
            reachability: "connected",
            lastSeenAt: new Date().toISOString()
          })
        } else if (!requiresProofForHost && !anyAuthFailed && sawUnpinnedLanMock404 && rec.activeUrl) {
          updated.push({
            ...rec,
            reachability: "offline"
          })
        } else {
          const {
            activeUrl: _clearActiveUrl,
            activeRouteKind: _clearRouteKind,
            rttMs: _clearRtt,
            ...restRec
          } = rec
          updated.push({
            ...restRec,
            reachability: "offline"
          })
        }
      }
      saveBrowserFallbackHosts(updated)
      return { hosts: updated.map(({ token: _t, ...s }) => s) }
    }
    case "hosts.diagnose": {
      const rec = loadBrowserFallbackHosts().find((h) => h.hostId === params.hostId)
      if (!rec) throw new Error("Host not found")
      const probes: Array<DoctorCheckProbe> = []
      for (const cand of rec.candidateUrls) {
        const outcome = await probeBrowserCandidateWithHostProof(cand, rec)
        probes.push({
          url: cand.url,
          kind: cand.kind,
          status: outcome.status,
          rttMs: outcome.rttMs,
          detail: outcome.detail
        })
      }
      return {
        doctor: {
          hostId: rec.hostId,
          stage1Issues: [],
          vpnActive: false,
          networkType: "wifi",
          probes
        }
      }
    }
    case "hosts.discoverLan": {
      const found = browserLanDiscoveryProvider
        ? await browserLanDiscoveryProvider(params.timeoutMs)
        : []
      const sanitized = found.map((h) => ({
        ...h,
        hostName: stripBidiControls(h.hostName)
      }))
      return { discoveredHosts: sanitized }
    }
    case "pair.scanQr":
      throw new Error("Camera QR scan requires native iOS or Android app")
    case "media.listRecentPhotos": {
      if (browserMockRecentPhotos !== undefined) {
        return {
          photoPermission: browserMockRecentPhotos.permission,
          recentPhotos: browserMockRecentPhotos.photos.slice(0, params.limit ?? 8)
        }
      }
      return { photoPermission: "denied", recentPhotos: [] }
    }
    case "media.pickRecentPhoto": {
      const assetId = params.assetId ?? ""
      const picked = browserMockRecentPhotos?.pickByAssetId?.[assetId]
      return { attachments: picked ? [picked] : [] }
    }
    case "media.pickAttachments": {
      if (browserMockPickedAttachments !== undefined) {
        const next = [...browserMockPickedAttachments]
        browserMockPickedAttachments = undefined
        return { attachments: next }
      }
      if (typeof document === "undefined") {
        return { attachments: [] }
      }
      const maxItems = Math.max(1, Math.min(8, params.maxItems ?? 4))
      return await new Promise<MobileBridgeRpcResult>((resolve) => {
        const input = document.createElement("input")
        input.type = "file"
        input.multiple = params.source !== "camera" && maxItems > 1
        if (params.source === "camera") {
          input.accept = "image/*"
          input.setAttribute("capture", "environment")
        } else if (params.source === "library") {
          input.accept = "image/png,image/jpeg,image/webp,image/gif"
        } else {
          input.accept =
            "image/png,image/jpeg,image/webp,image/gif,application/pdf,text/plain,text/markdown,text/csv,application/json"
        }
        let settled = false
        const finish = (attachments: ReadonlyArray<MobilePickedAttachment>) => {
          if (settled) return
          settled = true
          resolve({ attachments })
        }
        input.addEventListener("change", () => {
          void (async () => {
            const files = Array.from(input.files ?? []).slice(0, maxItems)
            const out: Array<MobilePickedAttachment> = []
            for (const [idx, f] of files.entries()) {
              out.push(await normalizeBrowserPickedFile(f, `att_${Date.now()}_${idx}`))
            }
            finish(out)
          })().catch(() => finish([]))
        })
        input.addEventListener("cancel", () => finish([]))
        input.click()
      })
    }
    case "share.drainPending": {
      const drained: Array<MobilePendingShareItem> = [...browserPendingSharesQueue]
      browserPendingSharesQueue.length = 0
      if (typeof localStorage !== "undefined") {
        try {
          const raw = localStorage.getItem(DEV_PENDING_SHARES_KEY)
          if (raw) {
            localStorage.removeItem(DEV_PENDING_SHARES_KEY)
            const parsed = JSON.parse(raw) as unknown
            if (Array.isArray(parsed)) {
              for (const item of parsed as Array<MobilePendingShareItem>) {
                if (!drained.some((d) => d.shareId === item.shareId)) {
                  drained.push(item)
                }
              }
            }
          }
        } catch {
          // Ignore malformed dev queue
        }
      }
      return { shares: drained }
    }
    case "search.fuzzyRank": {
      const candidates = Array.isArray(params.candidates) ? params.candidates : []
      const query = typeof params.query === "string" ? params.query : ""
      const matches = rankFuzzyMatchesClient(candidates, query, params.limit ?? 20)
      return { matches }
    }
    case "transport.request": {
      let rec = loadBrowserFallbackHosts().find((h) => h.hostId === params.hostId)
      if (!rec) throw new Error("Paired host not found")
      let base = rec.activeUrl
      if (!base) {
        await runBrowserBridgeFallback("hosts.race", { hostId: rec.hostId })
        rec = loadBrowserFallbackHosts().find((h) => h.hostId === params.hostId)
        base = rec?.activeUrl
      }
      if (!rec || !base) throw new Error("Host is offline or failed host identity verification")
      const url = new URL(`${base.replace(/\/+$/, "")}${params.path ?? "/api/health"}`)
      if (params.query && typeof params.query === "object") {
        for (const [k, v] of Object.entries(params.query)) url.searchParams.set(k, v)
      }
      const res = await fetch(url.toString(), {
        method: params.method ?? "GET",
        headers: {
          Authorization: `Bearer ${rec.token}`,
          Accept: "application/json",
          ...(params.body ? { "Content-Type": "application/json" } : {})
        },
        ...(params.body ? { body: params.body } : {})
      })
      return { status: res.status, body: await res.text() }
    }
    case "transport.openSse": {
      let rec = loadBrowserFallbackHosts().find((h) => h.hostId === params.hostId)
      if (!rec) throw new Error("Paired host not found")
      let base = rec.activeUrl
      if (!base) {
        await runBrowserBridgeFallback("hosts.race", { hostId: rec.hostId })
        rec = loadBrowserFallbackHosts().find((h) => h.hostId === params.hostId)
        base = rec?.activeUrl
      }
      if (!rec || !base) throw new Error("Host is offline or failed host identity verification")
      const activeRec = rec
      const streamId = params.streamId ?? `sse_${Date.now()}`
      browserFallbackStreams.get(streamId)?.abort()
      const ctl = new AbortController()
      browserFallbackStreams.set(streamId, ctl)
      const url = new URL(`${base.replace(/\/+$/, "")}${params.path ?? "/api/event"}`)
      if (params.query && typeof params.query === "object") {
        for (const [k, v] of Object.entries(params.query)) url.searchParams.set(k, v)
      }
      void (async () => {
        try {
          const res = await fetch(url.toString(), {
            headers: { Authorization: `Bearer ${activeRec.token}`, Accept: "text/event-stream" },
            signal: ctl.signal
          })
          if (!res.ok || !res.body) {
            for (const fn of sseListeners) {
              fn({ streamId, hostId: activeRec.hostId, kind: "error", error: `SSE HTTP ${res.status}` })
            }
            return
          }
          for (const fn of sseListeners) fn({ streamId, hostId: activeRec.hostId, kind: "open" })
          const reader = res.body.getReader()
          const decoder = new TextDecoder()
          let buf = ""
          let evType = "message"
          let evId = ""
          let dataLines: Array<string> = []
          while (true) {
            const { done, value } = await reader.read()
            if (done) break
            buf += decoder.decode(value, { stream: true })
            let idx = buf.indexOf("\n")
            while (idx >= 0) {
              const line = buf.slice(0, idx).replace(/\r$/, "")
              buf = buf.slice(idx + 1)
              if (line === "") {
                if (dataLines.length > 0) {
                  for (const fn of sseListeners) {
                    fn({
                      streamId,
                      hostId: activeRec.hostId,
                      kind: "event",
                      eventType: evType,
                      ...(evId ? { lastEventId: evId } : {}),
                      data: dataLines.join("\n")
                    })
                  }
                }
                evType = "message"
                dataLines = []
              } else if (line.startsWith("event:")) {
                evType = line.slice(6).trim()
              } else if (line.startsWith("id:")) {
                evId = line.slice(3).trim()
              } else if (line.startsWith("data:")) {
                dataLines.push(line.slice(5).replace(/^ /, ""))
              }
              idx = buf.indexOf("\n")
            }
          }
          for (const fn of sseListeners) fn({ streamId, hostId: activeRec.hostId, kind: "closed" })
        } catch (err) {
          if (!ctl.signal.aborted) {
            for (const fn of sseListeners) {
              fn({
                streamId,
                hostId: activeRec.hostId,
                kind: "error",
                error: err instanceof Error ? err.message : "SSE error"
              })
            }
          }
        }
      })()
      return { streamId }
    }
    case "transport.closeSse": {
      if (params.streamId) {
        browserFallbackStreams.get(params.streamId)?.abort()
        browserFallbackStreams.delete(params.streamId)
      }
      return { ok: true }
    }
    case "ota.getStatus": {
      const ota: MobileOtaStatus = {
        schema: PSIONIC_MOBILE_PMU1_SCHEMA_V1,
        bootSlot: "embedded",
        embeddedGeneration: 1,
        activeGeneration: 0,
        stagedGeneration: 0,
        stagedStrikes: 0,
        quarantinedGenerations: [],
        runtimeFingerprint: "0".repeat(64)
      }
      return { ota }
    }
    case "ota.checkAndStage": {
      const ota: MobileOtaStatus = {
        schema: PSIONIC_MOBILE_PMU1_SCHEMA_V1,
        bootSlot: "embedded",
        embeddedGeneration: 1,
        activeGeneration: 0,
        stagedGeneration: 0,
        stagedStrikes: 0,
        quarantinedGenerations: [],
        runtimeFingerprint: "0".repeat(64),
        ...(params.feedUrl ? { feedUrl: params.feedUrl } : {})
      }
      return {
        otaStage: {
          updated: false,
          stagedGeneration: 0,
          downloadedBlobs: 0,
          reusedCachedBlobs: 0,
          downloadedBytes: 0,
          status: ota
        }
      }
    }
    case "ota.applyStaged": {
      if (params.psb1Continuation) {
        browserPendingPsb1Continuation = params.psb1Continuation
      }
      const unprotectedDraft =
        params.hasUnsentDraft === true && browserPendingPsb1Continuation === undefined
      const busy =
        params.voiceActive === true ||
        params.turnActive === true ||
        params.approvalPending === true ||
        unprotectedDraft
      const ota: MobileOtaStatus = {
        schema: PSIONIC_MOBILE_PMU1_SCHEMA_V1,
        bootSlot: "embedded",
        embeddedGeneration: 1,
        activeGeneration: 0,
        stagedGeneration: 0,
        stagedStrikes: 0,
        quarantinedGenerations: [],
        runtimeFingerprint: "0".repeat(64)
      }
      return {
        otaApply: {
          applied: false,
          activeGeneration: 0,
          deferredReason: busy ? "session_busy_or_draft_unsent" : "no_staged_update",
          status: ota
        }
      }
    }
    case "auth.startOAuthPkce": {
      throw new Error("WorkOS PKCE custom-scheme auth requires native iOS or Android app")
    }
    case "auth.passkeyPrf": {
      const accountId = (params.accountId ?? "").trim()
      const saltB64 = (params.prfSaltBase64Url ?? "").trim()
      if (!accountId || !saltB64) {
        throw new Error("Missing accountId or prfSaltBase64Url for auth.passkeyPrf")
      }
      const saltBytes = decodeMirrorBase64Url(saltB64)
      if (saltBytes.byteLength < 16) {
        throw new Error("Invalid prfSaltBase64Url length for auth.passkeyPrf")
      }

      // Attempt real browser WebAuthn Passkey PRF assertion when available & requested
      if (
        params.preferHardwarePasskey === true &&
        typeof navigator !== "undefined" &&
        typeof navigator.credentials?.get === "function"
      ) {
        try {
          const challenge = globalThis.crypto.getRandomValues(new Uint8Array(32))
          const allowCredentials: Array<PublicKeyCredentialDescriptor> = []
          if (
            params.credentialId &&
            params.credentialId !== CLIENT_VAULT_SECRET_CREDENTIAL_ID &&
            params.credentialId !== "account-hkdf-v1"
          ) {
            const credBytes = decodeMirrorBase64Url(params.credentialId)
            if (credBytes.byteLength > 0) {
              const credBuf = new Uint8Array(credBytes.byteLength)
              credBuf.set(credBytes)
              allowCredentials.push({ type: "public-key", id: credBuf.buffer })
            }
          }
          const saltBuf = new Uint8Array(saltBytes.byteLength)
          saltBuf.set(saltBytes)
          const assertion = (await navigator.credentials.get({
            publicKey: {
              challenge: challenge.buffer,
              rpId: params.rpId || "openagents.com",
              userVerification: "preferred",
              ...(allowCredentials.length > 0 ? { allowCredentials } : {}),
              extensions: {
                prf: { eval: { first: saltBuf.buffer } }
              } as AuthenticationExtensionsClientInputs
            }
          })) as PublicKeyCredential | null
          const extResults = assertion?.getClientExtensionResults() as {
            readonly prf?: { readonly results?: { readonly first?: ArrayBuffer } }
          } | undefined
          const prfFirst = extResults?.prf?.results?.first
          if (assertion && prfFirst && prfFirst.byteLength >= 16) {
            return {
              ok: true,
              prfOutputBase64Url: encodeMirrorBase64Url(new Uint8Array(prfFirst)),
              credentialId: encodeMirrorBase64Url(new Uint8Array(assertion.rawId))
            }
          }
        } catch {
          // Fall through to 256-bit client-only device vault secret
        }
      }

      const clientSecret32 = resolveOrCreateBrowserClientSecret32(params.clientSyncSecretBase64Url)
      const prfBytes = await derivePrfOutputFromClientVaultSecret(clientSecret32, saltBytes)
      return {
        ok: true,
        prfOutputBase64Url: encodeMirrorBase64Url(prfBytes),
        credentialId: CLIENT_VAULT_SECRET_CREDENTIAL_ID
      }
    }
    case "auth.cloudVault": {
      const action = params.vaultAction ?? "get"
      if (action === "clear") {
        saveBrowserFallbackCloudVault(null)
        return { ok: true, cloudVault: null }
      }
      if (action === "set") {
        const next = params.cloudVault ?? null
        saveBrowserFallbackCloudVault(next)
        return { ok: true, cloudVault: next }
      }
      return { ok: true, cloudVault: loadBrowserFallbackCloudVault() }
    }
    case "preview.open": {
      const rawTicketUrl = params.ticketUrl?.trim() ?? ""
      if (!rawTicketUrl) throw new Error("Missing preview ticketUrl")
      let resolvedUrl = rawTicketUrl
      if (rawTicketUrl.startsWith("/")) {
        if (rawTicketUrl.startsWith("//")) throw new Error("Invalid preview ticket path")
        let rec = loadBrowserFallbackHosts().find((h) => h.hostId === params.hostId)
        let base = rec?.activeUrl
        if (rec && !base) {
          await runBrowserBridgeFallback("hosts.race", { hostId: rec.hostId })
          rec = loadBrowserFallbackHosts().find((h) => h.hostId === params.hostId)
          base = rec?.activeUrl
        }
        if (!base) throw new Error("Paired host is offline or failed host identity verification")
        resolvedUrl = `${base.replace(/\/+$/, "")}${rawTicketUrl}`
      }
      lastBrowserPreviewUrl = resolvedUrl
      if (typeof window !== "undefined" && typeof window.open === "function") {
        window.open(resolvedUrl, "_blank", "noopener,noreferrer")
      }
      return { ok: true }
    }
    case "preview.close": {
      lastBrowserPreviewUrl = undefined
      return { ok: true }
    }
    case "voice.startDuplex": {
      const endpoint = (params.gatewayUrl ?? "https://openagents.com/api/v1").trim()
      const matchedHost = params.hostId
        ? loadBrowserFallbackHosts().find((h) => h.hostId === params.hostId)
        : undefined
      const pairedUrls = matchedHost
        ? [
            ...(matchedHost.activeUrl ? [matchedHost.activeUrl] : []),
            ...matchedHost.candidateUrls.map((c) => c.url)
          ]
        : []
      if (!isAdmittedVoiceBridgeEndpointUrl(endpoint, pairedUrls)) {
        throw new Error(
          "Voice endpoint must route through https://openagents.com/api/v1 or an active paired host"
        )
      }
      return {
        ok: true,
        active: true,
        aecEnabled: true,
        sampleRateHz: 16_000,
        endpoint
      }
    }
    case "voice.stopDuplex":
      return { ok: true, active: false }
    case "liveActivity.update":
      return {
        ok: true,
        activityActive: params.phase !== "dismiss"
      }
    case "device.openExternalUrl": {
      const rawUrl = (params.url ?? "").trim()
      const parsed = new URL(rawUrl)
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new Error("Only http and https URLs may be opened externally")
      }
      if (typeof window !== "undefined" && typeof window.open === "function") {
        window.open(rawUrl, "_blank", "noopener,noreferrer")
      }
      return { ok: true, openedUrl: rawUrl }
    }
    case "device.shareFile": {
      if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
        await navigator.share({
          ...(params.title ? { title: params.title } : {}),
          ...(params.text ? { text: params.text } : {}),
          ...(params.url ? { url: params.url } : {})
        })
      }
      return { ok: true, shared: true }
    }
    case "zealot.getStatus":
    case "zealot.download":
    case "zealot.load":
    case "zealot.unload":
    case "zealot.deleteModel":
    case "zealot.probe":
    case "zealot.runBench": {
      return await handleBrowserZealotRpc(method, params, (ev) => {
        for (const fn of zealotProgressListeners) fn(ev)
      })
    }
    case "gpu.surface.set": {
      return {
        ok: true,
        gpuBackend: "none",
        surfaceId: params.surfaceId ?? "pair-backdrop",
        scene: params.scene ?? "none",
        visible: params.visible ?? false
      }
    }
    case "pair.openNative": {
      return { ok: false }
    }
    case "voice.getStatus":
    case "voice.prepareModel":
    case "voice.deleteModel":
    case "voice.dictationStart":
    case "voice.dictationFinish":
    case "voice.dictationCancel":
    case "voice.setVocabulary": {
      return await handleBrowserVoiceRpc(method, params, (ev) => {
        for (const fn of voiceEventListeners) fn(ev)
      })
    }
  }
}

const FORBIDDEN_DIRECT_VOICE_UPSTREAM_HOSTS = [
  "generativelanguage.googleapis.com",
  "aiplatform.googleapis.com",
  "googleapis.com",
  "api.openai.com",
  "api.elevenlabs.io",
  "api.deepgram.com"
] as const

function toCanonicalHttpOrigin(rawUrl: string): string | undefined {
  try {
    const parsed = new URL(rawUrl.trim())
    const proto =
      parsed.protocol === "wss:"
        ? "https:"
        : parsed.protocol === "ws:"
          ? "http:"
          : parsed.protocol
    if (proto !== "https:" && proto !== "http:") return undefined
    const host = parsed.hostname.toLowerCase()
    const port = parsed.port ? `:${parsed.port}` : ""
    return `${proto}//${host}${port}`
  } catch {
    return undefined
  }
}

export function isAdmittedVoiceBridgeEndpointUrl(
  rawUrl: string,
  pairedCandidateUrls: ReadonlyArray<string> = [],
  allowLoopback = false
): boolean {
  const trimmed = rawUrl.trim()
  if (!trimmed || trimmed.length > 2048) return false
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return false
  }
  const proto = parsed.protocol.toLowerCase()
  if (proto !== "https:" && proto !== "http:" && proto !== "wss:" && proto !== "ws:") {
    return false
  }
  const host = parsed.hostname.toLowerCase()
  for (const forbidden of FORBIDDEN_DIRECT_VOICE_UPSTREAM_HOSTS) {
    if (host === forbidden || host.endsWith(`.${forbidden}`)) {
      return false
    }
  }
  if (
    (proto === "https:" || proto === "wss:") &&
    (host === "openagents.com" || host === "staging.openagents.com") &&
    (parsed.pathname === "/api/v1" || parsed.pathname.startsWith("/api/v1/"))
  ) {
    return true
  }
  if (
    allowLoopback &&
    (host === "127.0.0.1" || host === "localhost" || host === "[::1]" || host === "::1")
  ) {
    return true
  }
  const targetOrigin = toCanonicalHttpOrigin(trimmed)
  if (!targetOrigin) return false
  for (const cand of pairedCandidateUrls) {
    const candOrigin = toCanonicalHttpOrigin(cand)
    if (candOrigin && candOrigin === targetOrigin) {
      return true
    }
  }
  return false
}

export const invokeMobileBridgeRpc = (
  method: MobileBridgeRpcMethod,
  params: MobileBridgeRpcParams = {}
): Promise<MobileBridgeRpcResult> => {
  ensureReceiverInstalled()
  const useIos = isNativeIosBridgeAvailable()
  const useAndroid = !useIos && isNativeAndroidBridgeAvailable()
  if (!useIos && !useAndroid) {
    return runBrowserBridgeFallback(method, params)
  }

  if (method === "voice.startDuplex" && params.gatewayUrl !== undefined) {
    const rawGw = params.gatewayUrl.trim()
    let parsedGw: URL | undefined
    try {
      parsedGw = new URL(rawGw)
    } catch {
      return Promise.reject(new Error("Malformed voice gatewayUrl"))
    }
    const gwProto = parsedGw.protocol.toLowerCase()
    const gwHost = parsedGw.hostname.toLowerCase()
    if (gwProto !== "https:" && gwProto !== "http:" && gwProto !== "wss:" && gwProto !== "ws:") {
      return Promise.reject(new Error(`Unsupported voice protocol: ${gwProto}`))
    }
    for (const forbidden of FORBIDDEN_DIRECT_VOICE_UPSTREAM_HOSTS) {
      if (gwHost === forbidden || gwHost.endsWith(`.${forbidden}`)) {
        return Promise.reject(
          new Error(
            `Direct upstream host '${gwHost}' is forbidden; route via https://openagents.com/api/v1`
          )
        )
      }
    }
    if (!params.hostId && !isAdmittedVoiceBridgeEndpointUrl(rawGw, [], true)) {
      return Promise.reject(
        new Error("Voice endpoint must route through https://openagents.com/api/v1 or a paired host")
      )
    }
  }

  const w = window as PsionicMobileWindow
  const id = `pmc-${++nextCallCounter}`
  const timeoutMs =
    method === "zealot.download" || method === "pair.openNative" || method === "voice.prepareModel"
      ? 300_000
      : method === "pair.scanQr" ||
          method === "media.pickAttachments" ||
          method === "auth.startOAuthPkce"
        ? 180_000
        : method === "zealot.runBench"
          ? 120_000
          : method === "zealot.load" || method === "zealot.probe" || method === "voice.dictationFinish"
            ? 30_000
            : method === "hosts.discoverLan"
              ? Math.max(10_000, (params.timeoutMs ?? 1_500) + 3_000)
              : method === "hosts.race" || method === "hosts.diagnose" || method === "hosts.redeemPair"
                ? 15_000
                : (params.timeoutMs ?? 12_000)

  return new Promise<MobileBridgeRpcResult>((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingCalls.delete(id)
      reject(new Error(`Mobile bridge timeout on ${method}`))
    }, timeoutMs)

    pendingCalls.set(id, {
      resolve: (val) => resolve(parseBridgeRpcResult(val)),
      reject,
      timer
    })

    if (useIos) {
      w.webkit?.messageHandlers?.psionicMobile?.postMessage({ id, method, params })
    } else {
      w.psionicMobileAndroid?.postMessage?.(JSON.stringify({ id, method, params }))
    }
  })
}

export const pingCoaxNative = async (
  currentSeq: number
): Promise<{ readonly seq: number; readonly source: string }> => {
  const res = await invokeMobileBridgeRpc("core.ping", { seq: currentSeq })
  const seq = typeof res.seq === "number" && res.seq > 0 ? res.seq : currentSeq + 1
  const source = typeof res.source === "string" ? res.source : "coax-c11"
  void invokeMobileBridgeRpc("device.haptic", { style: "light" }).catch(() => undefined)
  return { seq, source }
}

export const discoverLanHosts = async (
  timeoutMs: number = 1_500
): Promise<ReadonlyArray<DiscoveredLanHost>> => {
  const res = await invokeMobileBridgeRpc("hosts.discoverLan", { timeoutMs })
  return res.discoveredHosts ?? []
}

export async function requestHostJson<T>(
  hostId: string,
  method: "GET" | "POST" | "DELETE",
  path: string,
  options?: {
    readonly query?: Readonly<Record<string, string>> | undefined
    readonly body?: unknown
    readonly timeoutMs?: number | undefined
  }
): Promise<{ readonly status: number; readonly data: T | undefined; readonly rawBody: string }> {
  const res = await invokeMobileBridgeRpc("transport.request", {
    hostId,
    method,
    path,
    ...(options?.query ? { query: options.query } : {}),
    ...(options?.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {})
  })
  const status = res.status ?? 0
  const rawBody = res.body ?? ""
  let data: T | undefined
  if (rawBody.length > 0) {
    try {
      data = JSON.parse(rawBody) as T
    } catch {
      data = undefined
    }
  }
  return { status, data, rawBody }
}

export async function rankFuzzyCandidates(
  candidates: ReadonlyArray<string>,
  query: string,
  limit = 20
): Promise<ReadonlyArray<MobileFuzzyMatch>> {
  const res = await invokeMobileBridgeRpc("search.fuzzyRank", {
    candidates,
    query,
    limit
  })
  return res.matches ?? rankFuzzyMatchesClient(candidates, query, limit)
}

export async function openRemotePreviewSheet(options: {
  readonly hostId: string
  readonly ticketUrl: string
  readonly title?: string | undefined
}): Promise<void> {
  await invokeMobileBridgeRpc("preview.open", {
    hostId: options.hostId,
    ticketUrl: options.ticketUrl,
    ...(options.title ? { title: options.title } : {})
  })
}

export async function closeRemotePreviewSheet(): Promise<void> {
  await invokeMobileBridgeRpc("preview.close", {})
}

export async function startVoiceSession(options: {
  readonly hostId?: string | undefined
  readonly gatewayUrl?: string | undefined
  readonly pairedCandidateUrls?: ReadonlyArray<string> | undefined
  readonly echoTailMs?: number | undefined
  readonly noiseFloorRms?: number | undefined
}): Promise<MobileBridgeRpcResult> {
  const endpoint = (options.gatewayUrl ?? "https://openagents.com/api/v1").trim()
  if (!isAdmittedVoiceBridgeEndpointUrl(endpoint, options.pairedCandidateUrls ?? [], true)) {
    throw new Error(
      "Voice endpoint must route through https://openagents.com/api/v1 or an active paired host"
    )
  }
  return await invokeMobileBridgeRpc("voice.startDuplex", {
    ...(options.hostId ? { hostId: options.hostId } : {}),
    gatewayUrl: endpoint,
    ...(options.echoTailMs !== undefined ? { echoTailMs: options.echoTailMs } : {}),
    ...(options.noiseFloorRms !== undefined ? { noiseFloorRms: options.noiseFloorRms } : {})
  })
}

export async function otaGetStatus(): Promise<MobileOtaStatus | undefined> {
  const res = await invokeMobileBridgeRpc("ota.getStatus")
  return res.ota
}

export async function otaApplyStaged(options?: {
  readonly voiceActive?: boolean | undefined
  readonly turnActive?: boolean | undefined
  readonly approvalPending?: boolean | undefined
  readonly hasUnsentDraft?: boolean | undefined
}): Promise<MobileOtaApplyResult | undefined> {
  const res = await invokeMobileBridgeRpc("ota.applyStaged", {
    voiceActive: options?.voiceActive ?? false,
    turnActive: options?.turnActive ?? false,
    approvalPending: options?.approvalPending ?? false,
    hasUnsentDraft: options?.hasUnsentDraft ?? false
  })
  return res.otaApply
}

export async function otaCheckAndStage(feedUrl?: string): Promise<MobileOtaStageResult | undefined> {
  try {
    const status = await otaGetStatus().catch(() => undefined)
    const effectiveFeed = feedUrl ?? status?.feedUrl
    const stageRes = await invokeMobileBridgeRpc(
      "ota.checkAndStage",
      effectiveFeed ? { feedUrl: effectiveFeed } : {}
    )
    const stagedGen = stageRes.otaStage?.stagedGeneration ?? status?.stagedGeneration ?? 0
    if (stageRes.otaStage?.updated && stagedGen > 0) {
      await otaApplyStaged({
        voiceActive: false,
        turnActive: false,
        approvalPending: false,
        hasUnsentDraft: false
      }).catch(() => undefined)
    }
    return stageRes.otaStage
  } catch {
    return undefined
  }
}

export async function getVoiceStatus(
  preferredBackend?: MobileZealotBackendMode
): Promise<MobileVoiceStatus> {
  const res = await invokeMobileBridgeRpc(
    "voice.getStatus",
    preferredBackend ? { preferredBackend } : {}
  )
  return res.voiceStatus ?? buildBrowserVoiceStatus()
}

export async function prepareVoiceModel(params: {
  readonly modelId: string
  readonly allowCellular?: boolean | undefined
  readonly preferredBackend?: MobileZealotBackendMode | undefined
  readonly baseUrlOverride?: string | undefined
}): Promise<MobileVoiceStatus> {
  const res = await invokeMobileBridgeRpc("voice.prepareModel", {
    modelId: params.modelId,
    ...(params.allowCellular !== undefined ? { allowCellular: params.allowCellular } : {}),
    ...(params.preferredBackend ? { preferredBackend: params.preferredBackend } : {}),
    ...(params.baseUrlOverride ? { baseUrlOverride: params.baseUrlOverride } : {})
  })
  return res.voiceStatus ?? buildBrowserVoiceStatus()
}

export async function deleteVoiceModel(modelId: string): Promise<MobileVoiceStatus> {
  const res = await invokeMobileBridgeRpc("voice.deleteModel", { modelId })
  return res.voiceStatus ?? buildBrowserVoiceStatus()
}

export async function startVoiceDictation(
  params: {
    readonly gesture?: "press" | "tap" | undefined
    readonly modelId?: string | undefined
    readonly language?: string | undefined
    readonly voiceStyle?: MobileVoiceStyle | undefined
    readonly audioCues?: boolean | undefined
    readonly repoTerms?: ReadonlyArray<string> | undefined
    readonly workspacePaths?: ReadonlyArray<string> | undefined
    readonly epoch?: number | undefined
  } = {}
): Promise<{
  readonly ok: boolean
  readonly epoch: number
  readonly dictationMode: MobileVoiceDictationMode
  readonly voiceStatus?: MobileVoiceStatus | undefined
}> {
  const res = await invokeMobileBridgeRpc("voice.dictationStart", {
    gesture: params.gesture ?? "press",
    ...(params.modelId ? { modelId: params.modelId } : {}),
    ...(params.language ? { language: params.language } : {}),
    ...(params.voiceStyle ? { voiceStyle: params.voiceStyle } : {}),
    ...(params.audioCues !== undefined ? { audioCues: params.audioCues } : {}),
    ...(params.repoTerms ? { repoTerms: params.repoTerms } : {}),
    ...(params.workspacePaths ? { workspacePaths: params.workspacePaths } : {}),
    ...(params.epoch !== undefined ? { epoch: params.epoch } : {})
  })
  return {
    ok: res.ok !== false,
    epoch: res.epoch ?? params.epoch ?? 1,
    dictationMode: res.dictationMode ?? (params.gesture === "tap" ? "tap" : "hold"),
    ...(res.voiceStatus ? { voiceStatus: res.voiceStatus } : {})
  }
}

export async function finishVoiceDictation(params: {
  readonly epoch: number
  readonly heldMs?: number | undefined
  readonly voiceStyle?: MobileVoiceStyle | undefined
  readonly noiseFloorRms?: number | undefined
}): Promise<{
  readonly ok: boolean
  readonly epoch: number
  readonly dictationMode?: MobileVoiceDictationMode | undefined
  readonly dictation?: MobileVoiceDictationResult | undefined
  readonly voiceStatus?: MobileVoiceStatus | undefined
}> {
  const res = await invokeMobileBridgeRpc("voice.dictationFinish", {
    epoch: params.epoch,
    ...(params.heldMs !== undefined ? { heldMs: params.heldMs } : {}),
    ...(params.voiceStyle ? { voiceStyle: params.voiceStyle } : {}),
    ...(params.noiseFloorRms !== undefined ? { noiseFloorRms: params.noiseFloorRms } : {})
  })
  return {
    ok: res.ok !== false,
    epoch: res.epoch ?? params.epoch,
    ...(res.dictationMode ? { dictationMode: res.dictationMode } : {}),
    ...(res.dictation ? { dictation: res.dictation } : {}),
    ...(res.voiceStatus ? { voiceStatus: res.voiceStatus } : {})
  }
}

export async function cancelVoiceDictation(
  epoch: number,
  reason?: string
): Promise<{
  readonly ok: boolean
  readonly epoch: number
  readonly voiceStatus?: MobileVoiceStatus | undefined
}> {
  const res = await invokeMobileBridgeRpc("voice.dictationCancel", {
    epoch,
    ...(reason ? { reason } : {})
  })
  return {
    ok: res.ok !== false,
    epoch: res.epoch ?? epoch,
    ...(res.voiceStatus ? { voiceStatus: res.voiceStatus } : {})
  }
}

export async function setVoiceVocabulary(vocabularyTsv: string): Promise<MobileVoiceStatus> {
  const res = await invokeMobileBridgeRpc("voice.setVocabulary", { vocabularyTsv })
  return res.voiceStatus ?? buildBrowserVoiceStatus()
}

export const mobileBridge = {
  invoke: invokeMobileBridgeRpc,
  subscribeVoiceEvents: subscribeMobileVoiceEvents,
  getVoiceStatus,
  prepareVoiceModel,
  deleteVoiceModel,
  startVoiceDictation,
  finishVoiceDictation,
  cancelVoiceDictation,
  setVoiceVocabulary
} as const

export {
  COALESCE_ANDROID_SHM_URL_PREFIX,
  COALESCE_IOS_SHM_SCHEME_PREFIX,
  formatCoalesceShmUrl,
  isValidCoalesceShmSlotId,
  viewSlotAsFloat32Array
}

export async function readMobileBinarySlot(
  slotId: string,
  expectedGen: bigint = 0n,
  fetchImpl: typeof fetch = globalThis.fetch
): Promise<CoalesceBinarySlotSnapshot> {
  if (!isValidCoalesceShmSlotId(slotId)) {
    throw Object.assign(new Error(`Invalid Coalesce SHM slotId: ${slotId}`), { status: 400 })
  }
  const snap = readMobileInitSnapshot()
  const os = snap?.os === "android" ? "android" : "ios"
  const url = formatCoalesceShmUrl(os, slotId, expectedGen, false)
  const response = await fetchImpl(url, { method: "GET", cache: "no-store" })
  if (!response.ok) {
    const activeHdr = response.headers.get("X-Coalesce-Shm-Gen")
    throw Object.assign(
      new Error(`Coalesce SHM read HTTP ${response.status} for ${slotId}`),
      {
        status: response.status,
        ...(activeHdr && /^[0-9]+$/.test(activeHdr) ? { activeGen: BigInt(activeHdr) } : {})
      }
    )
  }
  const buffer = await response.arrayBuffer()
  const genRaw = response.headers.get("X-Coalesce-Shm-Gen") ?? "1"
  const dtypeNum = Number(response.headers.get("X-Coalesce-Shm-Dtype") ?? "0")
  const dtype: CoalesceShmDtypeCode =
    dtypeByteStride(dtypeNum) > 0 ? (dtypeNum as CoalesceShmDtypeCode) : 0
  return {
    slotId,
    generation: /^[0-9]+$/.test(genRaw) ? BigInt(genRaw) : 1n,
    dtype,
    flags: Number(response.headers.get("X-Coalesce-Shm-Flags") ?? "0") || 0,
    dim0: Number(response.headers.get("X-Coalesce-Shm-Dim0") ?? "0") || 0,
    dim1: Number(response.headers.get("X-Coalesce-Shm-Dim1") ?? "0") || 0,
    buffer
  }
}

export async function readMobileFloat32Slot(
  slotId: string,
  expectedGen: bigint = 0n,
  fetchImpl: typeof fetch = globalThis.fetch
): Promise<{ readonly generation: bigint; readonly values: Float32Array }> {
  const slot = await readMobileBinarySlot(slotId, expectedGen, fetchImpl)
  if (slot.dtype !== CSHM_DTYPE_F32) {
    throw new TypeError(`Expected f32 binary slot (${CSHM_DTYPE_F32}), got dtype=${slot.dtype}`)
  }
  return {
    generation: slot.generation,
    values: viewSlotAsFloat32Array(slot)
  }
}
