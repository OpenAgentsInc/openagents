// Firm reason: 6 (Desktop host heartbeat & sanitized BEP 52 swarmSummary Convex sync with ~3s debounce #14372).
import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  PYLON_WAKEUP_BEACON_SCHEMA,
  sanitizeDesktopHostSwarmBasename,
  sanitizeDesktopHostSwarmHash,
  sanitizeDesktopHostSwarmId,
  sanitizeDesktopHostSwarmSummary,
  type DesktopHostInferenceBackend,
  type DesktopHostInferenceModelSummary,
  type DesktopHostInferenceState,
  type DesktopHostInferenceSummary,
  type DesktopHostPresence,
  type DesktopHostSwarmEdition,
  type DesktopHostSwarmSourceMix,
  type DesktopHostSwarmSummary,
  type DesktopHostSwarmTorrentRow,
  type DesktopHostSwarmTorrentState
} from "@openagentsinc/shared/desktop-host.ts"
import type {
  LocalModelDownloadSnapshot,
  LocalModelSnapshot,
  SwarmTorrentRowSnapshot
} from "@openagentsinc/shared/electron-bridge.ts"
import { verifyNostrEvent, type SignedNostrEvent } from "@openagentsinc/shared/nip-schnorr.ts"
import { isSmokeExitEnabled } from "../smoke/smokeEnv.ts"
import {
  isEarnPirateEnabled,
  isEarnPylonEnabled,
  syncEarnTomlPatch,
  type EarnTomlClasses,
  type EarnTomlConfig,
  type EarnTomlMode
} from "./earnConfig.ts"

export const SWARM_SUMMARY_FILENAME = "swarm-summary.json" as const
export const DEFAULT_DESKTOP_HOST_LOCAL_KV_RESERVE_PCT = 35 as const
export const DEFAULT_PYLON_WAKEUP_RELAY_URL = "wss://relay.openagents.com" as const
export const NOSTR_PYLON_WAKEUP_BEACON_KIND = 31991 as const
export const PYLON_WAKEUP_BEACON_TAG = "oa:pylon:wakeup:v1" as const
export { PYLON_WAKEUP_BEACON_SCHEMA }
const DEFAULT_DEBOUNCE_MS = 3_000
const DEFAULT_HEARTBEAT_INTERVAL_MS = 30_000
const DEFAULT_WAKEUP_RECONNECT_BASE_MS = 2_000
const MAX_WAKEUP_RECONNECT_MS = 60_000
const MAX_SEEN_WAKEUP_EVENTS = 256
const REQUEST_TIMEOUT_MS = 10_000

export interface PylonWakeupBeaconPayload {
  readonly schema: typeof PYLON_WAKEUP_BEACON_SCHEMA
  readonly model_merkle_root: string
  readonly min_at_level: number
  readonly offered_usd_micros_per_1m: number
  readonly ttl_sec: number
  readonly cloud_util_bps?: number | undefined
  readonly queue_depth?: number | undefined
  readonly priority?: string | undefined
  readonly issued_at_sec?: number | undefined
  readonly expires_at_sec: number
}

export interface VerifiedPylonWakeupBeacon {
  readonly event: SignedNostrEvent
  readonly payload: PylonWakeupBeaconPayload
}

export type VerifyPylonWakeupBeaconResult =
  | { readonly ok: true; readonly beacon: VerifiedPylonWakeupBeacon }
  | { readonly ok: false; readonly reason: string }

export function verifyPylonWakeupBeaconEvent(
  rawEvent: unknown,
  nowSec = Math.floor(Date.now() / 1000)
): VerifyPylonWakeupBeaconResult {
  if (!rawEvent || typeof rawEvent !== "object" || Array.isArray(rawEvent)) {
    return { ok: false, reason: "invalid_event_object" }
  }
  const ev = rawEvent as Record<string, unknown>
  if (ev["kind"] !== NOSTR_PYLON_WAKEUP_BEACON_KIND) {
    return { ok: false, reason: "wrong_kind" }
  }
  const sigCheck = verifyNostrEvent(rawEvent)
  if (!sigCheck.ok) {
    return { ok: false, reason: "invalid_signature" }
  }
  const signedEvent = rawEvent as SignedNostrEvent
  const hasWakeupTag = signedEvent.tags.some(
    (tag) => tag.length >= 2 && tag[0] === "t" && tag[1] === PYLON_WAKEUP_BEACON_TAG
  )
  if (!hasWakeupTag) {
    return { ok: false, reason: "missing_wakeup_tag" }
  }

  const expirationTag = signedEvent.tags.find((tag) => tag.length >= 2 && tag[0] === "expiration")
  if (expirationTag) {
    const tagExp = Number(expirationTag[1])
    if (!Number.isFinite(tagExp) || tagExp <= nowSec) {
      return { ok: false, reason: "expired_tag" }
    }
  }

  let parsedContent: unknown
  try {
    parsedContent = JSON.parse(signedEvent.content)
  } catch {
    return { ok: false, reason: "invalid_json" }
  }
  if (!parsedContent || typeof parsedContent !== "object" || Array.isArray(parsedContent)) {
    return { ok: false, reason: "invalid_payload" }
  }
  const body = parsedContent as Record<string, unknown>
  if (body["schema"] !== PYLON_WAKEUP_BEACON_SCHEMA) {
    return { ok: false, reason: "invalid_schema" }
  }
  if (
    typeof body["model_merkle_root"] !== "string" ||
    body["model_merkle_root"].trim().length === 0
  ) {
    return { ok: false, reason: "invalid_model_merkle_root" }
  }
  const minAtLevel = Number(body["min_at_level"])
  const offeredUsd = Number(body["offered_usd_micros_per_1m"])
  const ttlSec = Number(body["ttl_sec"])
  const expiresAtSec = Number(body["expires_at_sec"])
  if (
    !Number.isInteger(minAtLevel) ||
    minAtLevel < 1 ||
    minAtLevel > 4 ||
    !Number.isInteger(offeredUsd) ||
    offeredUsd < 0 ||
    !Number.isInteger(ttlSec) ||
    ttlSec <= 0 ||
    !Number.isInteger(expiresAtSec)
  ) {
    return { ok: false, reason: "invalid_numeric_fields" }
  }
  if (expiresAtSec <= nowSec) {
    return { ok: false, reason: "expired" }
  }

  return {
    ok: true,
    beacon: {
      event: signedEvent,
      payload: body as unknown as PylonWakeupBeaconPayload
    }
  }
}

export interface WakeupWebSocketLike {
  readonly readyState?: number | undefined
  send(data: string): void
  close(code?: number, reason?: string): void
  addEventListener?: ((type: string, listener: (ev: unknown) => void) => void) | undefined
  removeEventListener?: ((type: string, listener: (ev: unknown) => void) => void) | undefined
  onopen?: ((ev: unknown) => void) | null | undefined
  onmessage?: ((ev: unknown) => void) | null | undefined
  onclose?: ((ev: unknown) => void) | null | undefined
  onerror?: ((ev: unknown) => void) | null | undefined
}

export type WakeupWebSocketFactory = (url: string) => WakeupWebSocketLike

export interface PylonWakeupQwen4SupervisorPort {
  readonly ensureServerBaseUrl: () => Promise<string>
  readonly getServerSnapshot?: (() => { readonly port: number | null }) | undefined
}

export interface PylonWakeupHostInferSupervisorPort {
  readonly ensureRunning: (opts?: { readonly upstreamPort?: number | undefined }) => Promise<string>
  readonly getGatewayOrigin?: (() => string | null) | undefined
  readonly controlPylon?:
    | ((patch: {
        readonly earnEnabled?: boolean | undefined
        readonly paused?: boolean | undefined
        readonly onlyOnAc?: boolean | undefined
      }) => Promise<unknown>)
    | undefined
}

export interface DesktopHostActiveTierCounts {
  readonly local: number
  readonly trusted: number
  readonly mesh: number
}

export interface DesktopHostPylonReadiness {
  readonly earnEnabled: boolean
  readonly paused: boolean
  readonly onlyOnAc: boolean
  readonly onAcPower: boolean
  readonly localKvReservePct: number
  readonly oaciReady: boolean
  readonly activeTierCounts: DesktopHostActiveTierCounts
  readonly ctxTokens: number
  readonly measuredTokPerSec?: number | undefined
}

export interface DesktopHostGatewayPylonTelemetry {
  readonly earnEnabled?: boolean | undefined
  readonly paused?: boolean | undefined
  readonly onlyOnAc?: boolean | undefined
  readonly onAcPower?: boolean | undefined
  readonly localKvReservePct?: number | undefined
  readonly oaciReady?: boolean | undefined
  readonly queueDepth?: number | undefined
  readonly activeTierCounts?: Partial<DesktopHostActiveTierCounts> | undefined
  readonly measuredTokPerSec?: number | undefined
}

const clampReservePct = (raw: unknown): number => {
  const n = typeof raw === "number" ? raw : Number(raw)
  if (!Number.isFinite(n)) return DEFAULT_DESKTOP_HOST_LOCAL_KV_RESERVE_PCT
  return Math.max(10, Math.min(80, Math.round(n)))
}

const clampTierCount = (raw: unknown): number => {
  const n = typeof raw === "number" ? raw : Number(raw)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
}

export function projectDesktopHostPylonReadiness(
  snapshot: LocalModelSnapshot,
  gateway?: DesktopHostGatewayPylonTelemetry
): DesktopHostPylonReadiness {
  const earnEnabled = Boolean(gateway?.earnEnabled)
  const paused = Boolean(gateway?.paused)
  const onlyOnAc = gateway?.onlyOnAc ?? true
  const onAcPower = gateway?.onAcPower ?? !(snapshot.swarmSeeding?.pausedOnBattery ?? false)
  const serverRunning = snapshot.server.state === "ready"
  const ctxTokens = Math.max(
    4_096,
    Math.floor(
      snapshot.server.ctx ?? snapshot.effectiveContextTokens ?? snapshot.contextTokens ?? 32_768
    )
  )
  const telemetryTps = snapshot.telemetry?.decodeTokPerSec
  const rawTps = gateway?.measuredTokPerSec ?? telemetryTps
  const measuredTokPerSec =
    typeof rawTps === "number" && Number.isFinite(rawTps) && rawTps > 0
      ? Math.round(rawTps * 10) / 10
      : undefined
  const activeTierCounts: DesktopHostActiveTierCounts = {
    local: clampTierCount(gateway?.activeTierCounts?.local),
    trusted: clampTierCount(gateway?.activeTierCounts?.trusted),
    mesh: clampTierCount(gateway?.activeTierCounts?.mesh)
  }
  const oaciReady =
    gateway?.oaciReady !== undefined
      ? Boolean(gateway.oaciReady)
      : serverRunning && earnEnabled && !paused && (!onlyOnAc || onAcPower)
  return {
    earnEnabled,
    paused,
    onlyOnAc,
    onAcPower,
    localKvReservePct: clampReservePct(gateway?.localKvReservePct),
    oaciReady,
    activeTierCounts,
    ctxTokens,
    ...(measuredTokPerSec !== undefined ? { measuredTokPerSec } : {})
  }
}

export function projectLocalModelToDesktopInferenceSummary(
  snapshot: LocalModelSnapshot,
  gateway?: DesktopHostGatewayPylonTelemetry,
  nowMs = Date.now()
): DesktopHostInferenceSummary {
  const hw = snapshot.hardware
  const backend: DesktopHostInferenceBackend =
    hw.backend === "metal" || hw.backend === "cuda" ? hw.backend : "none"
  const pylon = projectDesktopHostPylonReadiness(snapshot, gateway)
  const totalActive =
    pylon.activeTierCounts.local + pylon.activeTierCounts.trusted + pylon.activeTierCounts.mesh
  let state: DesktopHostInferenceState = "stopped"
  if (snapshot.server.state === "starting") {
    state = "starting"
  } else if (snapshot.server.state === "failed") {
    state = "error"
  } else if (snapshot.server.state === "ready") {
    state = totalActive > 0 ? "busy" : "ready"
  }

  const readyVariants = snapshot.variants.filter((v) => v.installed || v.state === "ready")
  const models: Array<DesktopHostInferenceModelSummary> = readyVariants.map((v) => ({
    id: "qwen4-35b-a3b",
    variantId: sanitizeDesktopHostSwarmBasename(v.id, "qwen4-35b-a3b-q4km").slice(0, 96),
    displayName: v.name.slice(0, 96),
    ...(v.quantization ? { quantization: v.quantization.slice(0, 32) } : {}),
    contextTokens: pylon.ctxTokens,
    mtpReady: Boolean(snapshot.dspark.active || snapshot.server.dsparkActive),
    visionReady: false,
    ...(pylon.measuredTokPerSec !== undefined
      ? { measuredTokPerSec: pylon.measuredTokPerSec }
      : {})
  }))

  const cleanGpuName = hw.deviceName
    ? sanitizeDesktopHostSwarmBasename(hw.deviceName, "").slice(0, 96)
    : ""

  return {
    enabled: hw.supported && models.length > 0,
    state,
    backend,
    ...(cleanGpuName ? { gpuName: cleanGpuName } : {}),
    ...(hw.gpuVramTotalGB > 0 ? { vramTotalGb: Math.round(hw.gpuVramTotalGB * 10) / 10 } : {}),
    ...(snapshot.activeVariantId ? { activeModelId: "qwen4-35b-a3b" } : {}),
    queueDepth: Math.max(0, Math.floor(gateway?.queueDepth ?? 0)),
    models,
    updatedAtMs: Math.max(0, Math.floor(nowMs))
  }
}

export function deriveDesktopHostCapabilities(
  snapshot: LocalModelSnapshot,
  pylon: DesktopHostPylonReadiness
): Array<string> {
  const caps = ["local_swarm"]
  const hasReadyVariant = snapshot.variants.some((v) => v.installed || v.state === "ready")
  if (snapshot.hardware.supported && (hasReadyVariant || snapshot.server.state === "ready")) {
    caps.push("local_infer")
  }
  if (pylon.oaciReady) {
    caps.push("pylon_oaci_s1")
  }
  return caps
}

export function projectLocalModelToDesktopHostPresence(input: {
  readonly snapshot: LocalModelSnapshot
  readonly accountId: string
  readonly daemonVersion: string
  readonly hostId?: string | undefined
  readonly hostLabel?: string | undefined
  readonly hostname?: string | undefined
  readonly platform?: string | undefined
  readonly arch?: string | undefined
  readonly gatewayTelemetry?: DesktopHostGatewayPylonTelemetry | undefined
  readonly nowMs?: number | undefined
}): DesktopHostPresence & { readonly pylon: DesktopHostPylonReadiness } {
  const nowMs = Math.max(0, Math.floor(input.nowMs ?? Date.now()))
  const ident = deriveDesktopHostIdentity({
    hostname: input.hostname,
    platform: input.platform,
    arch: input.arch,
    deviceName: input.snapshot.hardware.deviceName
  })
  const swarmSummary = projectLocalModelToDesktopSwarmSummary(input.snapshot, nowMs)
  const pylon = projectDesktopHostPylonReadiness(input.snapshot, input.gatewayTelemetry)
  const inference = projectLocalModelToDesktopInferenceSummary(
    input.snapshot,
    input.gatewayTelemetry,
    nowMs
  )
  const capabilities = deriveDesktopHostCapabilities(input.snapshot, pylon)
  const diskFreeGb =
    input.snapshot.hardware.freeDiskBytes > 0
      ? Math.round((input.snapshot.hardware.freeDiskBytes / 1_073_741_824) * 10) / 10
      : undefined
  return {
    id: input.hostId ?? ident.hostId,
    accountId: input.accountId,
    label: input.hostLabel ?? ident.hostLabel,
    hostname: input.hostname ?? ident.cleanHostname,
    platform: input.platform ?? process.platform,
    arch: input.arch ?? process.arch,
    generation: 1,
    epoch: 1,
    workspaceRoots: [],
    capabilities,
    online: true,
    lastSeenMs: nowMs,
    updatedAtMs: nowMs,
    activeGrants: [],
    daemonVersion: input.daemonVersion.trim().slice(0, 64),
    ...(diskFreeGb !== undefined ? { diskFreeGb } : {}),
    swarmSummary,
    inference,
    pylon
  }
}

const deriveRowSourceMix = (row: SwarmTorrentRowSnapshot): DesktopHostSwarmSourceMix => {
  const lan = row.lanBytes || 0
  const swarm = row.swarmBytes || 0
  const hf = row.hfBytes || 0
  if (hf > 0 && (swarm > 0 || lan > 0)) return "swarm+hf"
  if (hf > 0 && swarm === 0 && lan === 0) return "hf"
  if (
    (lan > 0 && swarm <= lan && hf === 0) ||
    (row.lanPeers > 0 && row.connectedPeers > 0 && row.lanPeers >= row.connectedPeers && hf === 0)
  ) {
    return "lan"
  }
  return "swarm"
}

const mapDownloadSourceMix = (
  src: LocalModelDownloadSnapshot["source"]
): DesktopHostSwarmSourceMix => {
  if (src === "lan") return "lan"
  if (src === "swarm+hf") return "swarm+hf"
  if (src === "huggingface") return "hf"
  return "swarm"
}

export function projectLocalModelToDesktopSwarmSummary(
  snapshot: LocalModelSnapshot,
  nowMs = Date.now()
): DesktopHostSwarmSummary {
  const sw = snapshot.swarmSeeding
  const rawTorrents = sw?.torrents ?? []
  const mappedRows: Array<DesktopHostSwarmTorrentRow> = rawTorrents.map((row, idx) => {
    const btmh = sanitizeDesktopHostSwarmHash(row.btmh, 64)
    const btih = sanitizeDesktopHostSwarmHash(row.btih, 40)
    const piecesRoot = sanitizeDesktopHostSwarmHash(row.piecesRoot, 64)
    const id = sanitizeDesktopHostSwarmId(row.id, btmh, btih, idx)
    const displayName = sanitizeDesktopHostSwarmBasename(
      row.displayName || row.filePath,
      id
    )
    const edition: DesktopHostSwarmEdition =
      row.edition === "v1" || row.edition === "v2" || row.edition === "hybrid"
        ? row.edition
        : "v2"
    const state: DesktopHostSwarmTorrentState =
      row.state === "downloading" ||
      row.state === "seeding" ||
      row.state === "verifying" ||
      row.state === "paused" ||
      row.state === "error"
        ? row.state
        : "seeding"
    const merkleVerified =
      row.totalBytes > 0 &&
      row.verifiedBytes >= row.totalBytes &&
      Boolean(piecesRoot || btmh)

    return {
      id,
      displayName,
      edition,
      state,
      totalBytes: Math.max(0, Math.floor(row.totalBytes || 0)),
      verifiedBytes: Math.max(0, Math.floor(row.verifiedBytes || 0)),
      downloadBytesPerSec: Math.max(0, Math.floor(row.downloadBytesPerSec || 0)),
      uploadBytesPerSec: Math.max(0, Math.floor(row.uploadBytesPerSec || 0)),
      uploadedBytes: Math.max(0, Math.floor(row.uploadedBytes || 0)),
      seeders: Math.max(0, Math.floor(row.seeders || 0)),
      connectedPeers: Math.max(0, Math.floor(row.connectedPeers || 0)),
      sourceMix: deriveRowSourceMix(row),
      ...(btmh ? { btmh } : {}),
      ...(btih ? { btih } : {}),
      ...(piecesRoot ? { piecesRoot } : {}),
      ...(row.pieceCount > 0 ? { pieceCount: Math.floor(row.pieceCount) } : {}),
      merkleVerified
    }
  })

  const dl = snapshot.download
  if (dl.active && (dl.phase === "downloading" || dl.phase === "verifying")) {
    const matchedVariant = snapshot.variants.find((v) => v.id === dl.variantId)
    const candidateName = sanitizeDesktopHostSwarmBasename(
      matchedVariant?.fileName || dl.variantId || "local-model.gguf",
      "local-model.gguf"
    )
    const alreadyPresent = mappedRows.some(
      (r) =>
        (r.state === "downloading" || r.state === "verifying") &&
        r.displayName.toLowerCase() === candidateName.toLowerCase()
    )
    if (!alreadyPresent) {
      mappedRows.push({
        id: sanitizeDesktopHostSwarmId(dl.variantId, undefined, undefined, mappedRows.length),
        displayName: candidateName,
        edition: "v2",
        state: dl.phase === "verifying" ? "verifying" : "downloading",
        totalBytes: Math.max(0, Math.floor(dl.totalBytes || 0)),
        verifiedBytes: Math.max(0, Math.floor(dl.downloadedBytes || 0)),
        downloadBytesPerSec: Math.max(0, Math.floor(dl.bytesPerSec || 0)),
        uploadBytesPerSec: 0,
        uploadedBytes: 0,
        seeders: Math.max(0, Math.floor(dl.seeders ?? 0)),
        connectedPeers: Math.max(0, Math.floor(dl.connectedPeers ?? 0)),
        sourceMix: mapDownloadSourceMix(dl.source),
        merkleVerified: false
      })
    }
  }

  const downloadingCount = mappedRows.filter(
    (r) => r.state === "downloading" || r.state === "verifying"
  ).length
  const seedingCount = mappedRows.filter((r) => r.state === "seeding").length
  const trackers = sw?.trackers ?? []
  const trackersOk = trackers.filter((t) => t.status === "ok").length
  const trackersTotal = trackers.length
  const rowDownloadBps = mappedRows.reduce((acc, r) => acc + r.downloadBytesPerSec, 0)
  const downloadBytesPerSec = Math.max(
    Math.floor(sw?.downloadBytesPerSec ?? 0),
    rowDownloadBps
  )
  const rawDiscovery = sw?.discovery as
    | (NonNullable<typeof sw>["discovery"] & { readonly nipPylonPeerHits?: number })
    | undefined

  const rawSummary: DesktopHostSwarmSummary = {
    enabled: sw?.enabled ?? false,
    pausedOnBattery: sw?.pausedOnBattery ?? false,
    pausedAll: sw?.pausedAll ?? false,
    activeTorrents: Math.max(sw?.activeTorrents ?? 0, mappedRows.length),
    downloadingCount,
    seedingCount,
    connectedPeers: Math.max(
      sw?.connectedPeers ?? 0,
      dl.active ? (dl.connectedPeers ?? 0) : 0
    ),
    lanPeers: Math.max(sw?.lanPeers ?? 0, dl.active ? (dl.lanPeers ?? 0) : 0),
    downloadBytesPerSec,
    uploadBytesPerSec: Math.max(0, Math.floor(sw?.uploadBytesPerSec ?? 0)),
    uploadedBytesTotal: Math.max(0, Math.floor(sw?.uploadedBytesTotal ?? 0)),
    listenPort: Math.max(0, Math.floor(sw?.listenPort ?? 0)),
    dhtNodes: Math.max(0, Math.floor(rawDiscovery?.dhtNodes ?? 0)),
    lsdPeerHits: Math.max(0, Math.floor(rawDiscovery?.lsdPeerHits ?? 0)),
    ...(typeof rawDiscovery?.nipPylonPeerHits === "number"
      ? { nipPylonPeerHits: Math.max(0, Math.floor(rawDiscovery.nipPylonPeerHits)) }
      : {}),
    trackersOk,
    trackersTotal,
    updatedAtMs: Math.max(0, Math.floor(nowMs)),
    torrents: mappedRows
  }

  return sanitizeDesktopHostSwarmSummary(rawSummary) ?? rawSummary
}

export function deriveDesktopHostIdentity(opts?: {
  readonly hostname?: string | undefined
  readonly platform?: string | undefined
  readonly arch?: string | undefined
  readonly deviceName?: string | null | undefined
}): {
  readonly hostId: string
  readonly hostLabel: string
  readonly cleanHostname: string
} {
  const rawHost = (opts?.hostname ?? os.hostname() ?? "desktop").trim()
  const cleanHostname = sanitizeDesktopHostSwarmBasename(
    rawHost.replace(/\.local$/i, ""),
    "desktop"
  ).slice(0, 64)
  const platform = (opts?.platform ?? process.platform).trim()
  const arch = (opts?.arch ?? process.arch).trim()
  const digest = createHash("sha256")
    .update(`oa-desktop-host:v1:${cleanHostname.toLowerCase()}:${platform}:${arch}`)
    .digest("hex")
    .slice(0, 24)
  const hostId = `host-${digest}`
  const cleanDevice = opts?.deviceName
    ? sanitizeDesktopHostSwarmBasename(opts.deviceName, "").slice(0, 36)
    : ""
  const hostLabel = cleanDevice
    ? `${cleanHostname} (${cleanDevice})`.slice(0, 80)
    : cleanHostname.slice(0, 80)
  return { hostId, hostLabel, cleanHostname }
}

export function writeSanitizedSwarmSummaryFile(
  modelsRootDir: string | null | undefined,
  summary: DesktopHostSwarmSummary
): void {
  if (!modelsRootDir || typeof modelsRootDir !== "string") return
  try {
    if (!fs.existsSync(modelsRootDir)) return
    const targetPath = path.join(modelsRootDir, SWARM_SUMMARY_FILENAME)
    const tmpPath = `${targetPath}.tmp-${process.pid}`
    fs.writeFileSync(tmpPath, JSON.stringify(summary), { mode: 0o600 })
    fs.renameSync(tmpPath, targetPath)
  } catch {
    // Non-fatal best-effort mirror for standalone desktop-host-bridge processes.
  }
}

export interface DesktopHostSwarmSyncAuthPort {
  readonly apiOrigin?: string | undefined
  readonly currentSession: {
    readonly accountId: string
    readonly email: string
    readonly label: string
    readonly accessToken?: string | undefined
  } | null
  readonly getSyncToken: (forceRefresh: boolean) => Promise<Record<string, unknown>>
  readonly getFreshAuthHeader?: ((opts?: { readonly force?: boolean }) => Promise<string | null>) | undefined
  readonly onSessionChange: (
    listener: (
      session: {
        readonly accountId: string
        readonly email: string
        readonly label: string
      } | null
    ) => void
  ) => () => void
}

export interface MeshEarnPreferencesControlPayload {
  readonly enabled: boolean
  readonly mode: EarnTomlMode
  readonly classes: EarnTomlClasses
}

export interface ParsedMeshEarnPreferencesCommand {
  readonly commandId: string
  readonly action: string
  readonly preferences: MeshEarnPreferencesControlPayload
}

export interface ApplyRemoteControlResult {
  readonly handled: boolean
  readonly ok: boolean
  readonly status: "succeeded" | "failed"
  readonly output?: string | undefined
  readonly error?: string | undefined
}

const VALID_EARN_MODES = new Set<EarnTomlMode>([
  "only_me",
  "both_me_first",
  "dedicated",
  "overnight_bare"
])

export function parseMeshEarnPreferencesControlCommand(
  raw: unknown
): ParsedMeshEarnPreferencesCommand | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  const cmd = raw as Record<string, unknown>
  const commandId = typeof cmd["commandId"] === "string" ? cmd["commandId"].trim() : ""
  const action = typeof cmd["action"] === "string" ? cmd["action"].trim() : ""
  const manifest = cmd["manifest"]
  if (!commandId || !manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    return null
  }
  const mf = manifest as Record<string, unknown>
  if (mf["kind"] !== "mesh_earn_preferences") return null
  const prefs = mf["preferences"]
  if (!prefs || typeof prefs !== "object" || Array.isArray(prefs)) return null
  const p = prefs as Record<string, unknown>
  const modeRaw = typeof p["mode"] === "string" ? p["mode"] : ""
  if (typeof p["enabled"] !== "boolean" || !VALID_EARN_MODES.has(modeRaw as EarnTomlMode)) {
    return null
  }
  const classesRaw = p["classes"]
  if (!classesRaw || typeof classesRaw !== "object" || Array.isArray(classesRaw)) return null
  const c = classesRaw as Record<string, unknown>
  if (
    typeof c["pirate"] !== "boolean" ||
    typeof c["pylon"] !== "boolean" ||
    typeof c["wizard"] !== "boolean" ||
    typeof c["rogue"] !== "boolean" ||
    typeof c["builder"] !== "boolean"
  ) {
    return null
  }
  return {
    commandId,
    action,
    preferences: {
      enabled: p["enabled"],
      mode: modeRaw as EarnTomlMode,
      classes: {
        pirate: c["pirate"],
        pylon: c["pylon"],
        wizard: c["wizard"],
        rogue: c["rogue"],
        builder: c["builder"]
      }
    }
  }
}

export interface DesktopHostSwarmSyncOptions {
  readonly authManager: DesktopHostSwarmSyncAuthPort
  readonly getSnapshot: () => LocalModelSnapshot
  readonly isLocalOnlyMode: () => boolean
  readonly getAppVersion: () => string
  readonly getGatewayTelemetry?:
    | (() => DesktopHostGatewayPylonTelemetry | null | undefined)
    | undefined
  readonly getPylonPolicy?:
    | (() => Partial<
        Pick<
          DesktopHostGatewayPylonTelemetry,
          "earnEnabled" | "paused" | "onlyOnAc" | "onAcPower" | "localKvReservePct"
        >
      >)
    | undefined
  readonly getCloudBaseUrl?: (() => string | null | undefined) | undefined
  readonly getCloudAuthToken?:
    | (() => Promise<string | null | undefined> | string | null | undefined)
    | undefined
  readonly getPylonEndpointUrl?: (() => string | null | undefined) | undefined
  readonly summaryFileDir?: (() => string | null) | undefined
  readonly enabled?: boolean | undefined
  readonly wakeupEnabled?: boolean | undefined
  readonly relayUrl?: string | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly webSocketFactory?: WakeupWebSocketFactory | undefined
  readonly wakeupReconnectBaseMs?: number | undefined
  readonly nowSec?: (() => number) | undefined
  readonly qwen4LocalSupervisor?: PylonWakeupQwen4SupervisorPort | undefined
  readonly hostInferSupervisor?: PylonWakeupHostInferSupervisorPort | undefined
  readonly onWakeupVerified?: ((beacon: VerifiedPylonWakeupBeacon) => Promise<void> | void) | undefined
  readonly onApplyEarnPreferences?:
    | ((input: {
        readonly preferences: MeshEarnPreferencesControlPayload
        readonly earnConfig: EarnTomlConfig
        readonly pirateEnabled: boolean
        readonly pylonEnabled: boolean
      }) => Promise<void> | void)
    | undefined
  readonly earnTomlPath?: string | undefined
  readonly hostId?: string | undefined
  readonly hostLabel?: string | undefined
  readonly hostname?: string | undefined
  readonly platform?: string | undefined
  readonly arch?: string | undefined
  readonly debounceMs?: number | undefined
  readonly heartbeatIntervalMs?: number | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly logWarn?: ((msg: string) => void) | undefined
}

const computeSwarmFingerprint = (summary: DesktopHostSwarmSummary): string => {
  const { updatedAtMs: _ignored, ...rest } = summary
  return JSON.stringify(rest)
}

function extractWsMessageString(ev: unknown): string | null {
  if (typeof ev === "string") return ev
  if (Buffer.isBuffer(ev)) return ev.toString("utf8")
  if (ev instanceof Uint8Array) return Buffer.from(ev).toString("utf8")
  if (ev && typeof ev === "object" && "data" in ev) {
    const data = (ev as { readonly data?: unknown }).data
    if (typeof data === "string") return data
    if (Buffer.isBuffer(data)) return data.toString("utf8")
    if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8")
    if (ArrayBuffer.isView(data)) {
      return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("utf8")
    }
  }
  return null
}

export class DesktopHostSwarmSync {
  private readonly opts: DesktopHostSwarmSyncOptions
  private readonly enabled: boolean
  private readonly debounceMs: number
  private readonly heartbeatIntervalMs: number
  private readonly fetchImpl: typeof fetch
  private readonly wakeupReconnectBaseMs: number
  private unsubSession: (() => void) | null = null
  private debounceTimer: ReturnType<typeof setTimeout> | null = null
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private wakeupSocket: WakeupWebSocketLike | null = null
  private wakeupDetach: (() => void) | null = null
  private wakeupReconnectTimer: ReturnType<typeof setTimeout> | null = null
  private wakeupReconnectAttempt = 0
  private wakeupSubscribed = false
  private wakeupSubId = ""
  private wakeupActionInFlight: Promise<void> | null = null
  private readonly seenWakeupEventIds = new Set<string>()
  private inFlight = false
  private pendingPush = false
  private disposed = false
  private lastPushedFingerprint = ""

  constructor(opts: DesktopHostSwarmSyncOptions) {
    this.opts = opts
    this.enabled =
      opts.enabled ??
      (!isSmokeExitEnabled() &&
        process.env["NODE_ENV"] !== "test" &&
        process.env["VITEST"] !== "true")
    this.debounceMs = Math.max(250, Math.floor(opts.debounceMs ?? DEFAULT_DEBOUNCE_MS))
    this.heartbeatIntervalMs = Math.max(
      5_000,
      Math.floor(opts.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS)
    )
    this.wakeupReconnectBaseMs = Math.max(
      50,
      Math.floor(opts.wakeupReconnectBaseMs ?? DEFAULT_WAKEUP_RECONNECT_BASE_MS)
    )
    this.fetchImpl = opts.fetchImpl ?? fetch
  }

  private resolveEffectiveGatewayTelemetry(): DesktopHostGatewayPylonTelemetry | undefined {
    const basePolicy = this.opts.getPylonPolicy?.()
    const live = this.opts.getGatewayTelemetry?.() ?? undefined
    if (!basePolicy && !live) return undefined
    return {
      ...basePolicy,
      ...(live !== undefined
        ? Object.fromEntries(Object.entries(live).filter(([, v]) => v !== undefined))
        : {})
    } as DesktopHostGatewayPylonTelemetry
  }

  start(): void {
    if (!this.enabled || this.disposed) return
    if (!this.unsubSession) {
      this.unsubSession = this.opts.authManager.onSessionChange((session) => {
        if (this.disposed) return
        if (session && !this.opts.isLocalOnlyMode()) {
          this.ensurePeriodicTimer()
          void this.pushNow()
        } else {
          this.clearTimers()
          this.lastPushedFingerprint = ""
        }
      })
    }
    if (this.opts.authManager.currentSession && !this.opts.isLocalOnlyMode()) {
      this.ensurePeriodicTimer()
      void this.pushNow()
    }
    const shouldStartWakeup =
      this.opts.wakeupEnabled ??
      Boolean(
        this.opts.webSocketFactory ||
          this.opts.qwen4LocalSupervisor ||
          this.opts.hostInferSupervisor
      )
    if (shouldStartWakeup && !this.opts.isLocalOnlyMode()) {
      this.startWakeupSubscription()
    }
  }

  private resolveRelayUrl(): string {
    const explicit = this.opts.relayUrl?.trim()
    if (explicit) return explicit
    const env = this.opts.env ?? process.env
    const envRelay = env["OPENAGENTS_NIP_HOST_RELAY"]?.trim()
    return envRelay && envRelay.length > 0 ? envRelay : DEFAULT_PYLON_WAKEUP_RELAY_URL
  }

  startWakeupSubscription(): void {
    if (this.disposed || this.wakeupSubscribed) return
    this.wakeupSubscribed = true
    this.wakeupReconnectAttempt = 0
    this.openWakeupSocket()
  }

  stopWakeupSubscription(): void {
    this.wakeupSubscribed = false
    if (this.wakeupReconnectTimer !== null) {
      clearTimeout(this.wakeupReconnectTimer)
      this.wakeupReconnectTimer = null
    }
    this.closeCurrentWakeupSocket(true)
  }

  private closeCurrentWakeupSocket(sendCloseFrame: boolean): void {
    const detach = this.wakeupDetach
    this.wakeupDetach = null
    if (detach) {
      try {
        detach()
      } catch {
        // Ignore listener detach errors
      }
    }
    const ws = this.wakeupSocket
    this.wakeupSocket = null
    const subId = this.wakeupSubId
    this.wakeupSubId = ""
    if (!ws) return
    if (sendCloseFrame && subId && (ws.readyState === undefined || ws.readyState === 1)) {
      try {
        ws.send(JSON.stringify(["CLOSE", subId]))
      } catch {
        // Ignore close-frame write errors
      }
    }
    try {
      ws.close()
    } catch {
      // Ignore socket close errors
    }
  }

  private scheduleWakeupReconnect(): void {
    if (this.disposed || !this.wakeupSubscribed || this.wakeupReconnectTimer !== null) return
    const exp = Math.min(6, this.wakeupReconnectAttempt)
    this.wakeupReconnectAttempt += 1
    const delayMs = Math.min(MAX_WAKEUP_RECONNECT_MS, this.wakeupReconnectBaseMs * 2 ** exp)
    this.wakeupReconnectTimer = setTimeout(() => {
      this.wakeupReconnectTimer = null
      if (!this.disposed && this.wakeupSubscribed) {
        this.openWakeupSocket()
      }
    }, delayMs)
    this.wakeupReconnectTimer.unref?.()
  }

  private openWakeupSocket(): void {
    if (this.disposed || !this.wakeupSubscribed) return
    this.closeCurrentWakeupSocket(false)

    const relayUrl = this.resolveRelayUrl()
    const factory: WakeupWebSocketFactory | undefined =
      this.opts.webSocketFactory ??
      (typeof globalThis.WebSocket === "function"
        ? (url: string) => new globalThis.WebSocket(url) as unknown as WakeupWebSocketLike
        : undefined)
    if (!factory) return

    let ws: WakeupWebSocketLike
    try {
      ws = factory(relayUrl)
    } catch (err) {
      this.opts.logWarn?.(
        `DesktopHostSwarmSync wakeup relay connect failed: ${err instanceof Error ? err.message : String(err)}`
      )
      this.scheduleWakeupReconnect()
      return
    }

    const subId = `oa-wakeup-${createHash("sha256")
      .update(`${Date.now()}:${Math.random()}`)
      .digest("hex")
      .slice(0, 12)}`
    this.wakeupSocket = ws
    this.wakeupSubId = subId

    const handleOpen = () => {
      if (this.wakeupSocket !== ws || !this.wakeupSubscribed || this.disposed) return
      this.wakeupReconnectAttempt = 0
      try {
        ws.send(
          JSON.stringify([
            "REQ",
            subId,
            {
              kinds: [NOSTR_PYLON_WAKEUP_BEACON_KIND],
              "#t": [PYLON_WAKEUP_BEACON_TAG],
              limit: 1
            }
          ])
        )
      } catch (err) {
        this.opts.logWarn?.(
          `DesktopHostSwarmSync wakeup REQ failed: ${err instanceof Error ? err.message : String(err)}`
        )
      }
    }

    const handleMessage = (rawEv: unknown) => {
      if (this.wakeupSocket !== ws || !this.wakeupSubscribed || this.disposed) return
      const text = extractWsMessageString(rawEv)
      if (!text) return
      void this.handleWakeupWireFrame(text)
    }

    const handleCloseOrError = () => {
      if (this.wakeupSocket !== ws) return
      this.closeCurrentWakeupSocket(false)
      this.scheduleWakeupReconnect()
    }

    if (typeof ws.addEventListener === "function") {
      ws.addEventListener("open", handleOpen)
      ws.addEventListener("message", handleMessage)
      ws.addEventListener("close", handleCloseOrError)
      ws.addEventListener("error", handleCloseOrError)
      this.wakeupDetach = () => {
        ws.removeEventListener?.("open", handleOpen)
        ws.removeEventListener?.("message", handleMessage)
        ws.removeEventListener?.("close", handleCloseOrError)
        ws.removeEventListener?.("error", handleCloseOrError)
      }
    } else {
      ws.onopen = handleOpen
      ws.onmessage = handleMessage
      ws.onclose = handleCloseOrError
      ws.onerror = handleCloseOrError
      this.wakeupDetach = () => {
        ws.onopen = null
        ws.onmessage = null
        ws.onclose = null
        ws.onerror = null
      }
    }
  }

  private async handleWakeupWireFrame(rawText: string): Promise<void> {
    if (this.disposed || !this.wakeupSubscribed || this.opts.isLocalOnlyMode()) return
    let frame: unknown
    try {
      frame = JSON.parse(rawText)
    } catch {
      return
    }
    if (!Array.isArray(frame) || frame.length < 3 || frame[0] !== "EVENT") return

    const nowSec = this.opts.nowSec
      ? Math.floor(this.opts.nowSec())
      : Math.floor(Date.now() / 1000)
    const verified = verifyPylonWakeupBeaconEvent(frame[2], nowSec)
    if (!verified.ok) {
      this.opts.logWarn?.(`Rejected 31991 Pylon wakeup beacon (${verified.reason})`)
      return
    }

    const eventId = verified.beacon.event.id
    if (this.seenWakeupEventIds.has(eventId)) return
    if (this.seenWakeupEventIds.size >= MAX_SEEN_WAKEUP_EVENTS) {
      const oldest = this.seenWakeupEventIds.values().next().value
      if (oldest) this.seenWakeupEventIds.delete(oldest)
    }
    this.seenWakeupEventIds.add(eventId)

    const snap = this.opts.getSnapshot()
    const pylon = projectDesktopHostPylonReadiness(snap, this.resolveEffectiveGatewayTelemetry())
    if (!pylon.earnEnabled || pylon.paused || (pylon.onlyOnAc && !pylon.onAcPower)) {
      return
    }

    if (this.wakeupActionInFlight) {
      await this.wakeupActionInFlight
      return
    }

    let task: Promise<void> | null = null
    task = (async () => {
      try {
        let upstreamPort: number | undefined
        if (this.opts.qwen4LocalSupervisor) {
          const baseUrl = await this.opts.qwen4LocalSupervisor.ensureServerBaseUrl()
          const snapPort = this.opts.qwen4LocalSupervisor.getServerSnapshot?.().port ?? null
          if (snapPort && snapPort > 0) {
            upstreamPort = snapPort
          } else {
            try {
              const parsedPort = Number.parseInt(new URL(baseUrl).port, 10)
              if (Number.isInteger(parsedPort) && parsedPort > 0) {
                upstreamPort = parsedPort
              }
            } catch {
              // Ignore URL parse error
            }
          }
        }
        if (this.opts.hostInferSupervisor) {
          await this.opts.hostInferSupervisor.ensureRunning(
            upstreamPort !== undefined ? { upstreamPort } : undefined
          )
        }
        await this.opts.onWakeupVerified?.(verified.beacon)
        await this.pushNow()
      } catch (err) {
        this.opts.logWarn?.(
          `Standby Pylon 31991 wakeup failed: ${err instanceof Error ? err.message : String(err)}`
        )
      } finally {
        if (this.wakeupActionInFlight === task) {
          this.wakeupActionInFlight = null
        }
      }
    })()

    this.wakeupActionInFlight = task
    await task
  }

  notifySwarmChanged(): void {
    const snap = this.opts.getSnapshot()
    const summary = projectLocalModelToDesktopSwarmSummary(snap)
    const dir = this.opts.summaryFileDir?.() ?? null
    if (dir) {
      writeSanitizedSwarmSummaryFile(dir, summary)
    }

    if (!this.enabled || this.disposed) return
    if (!this.opts.authManager.currentSession || this.opts.isLocalOnlyMode()) return

    const fp = computeSwarmFingerprint(summary)
    if (fp === this.lastPushedFingerprint) return

    if (this.debounceTimer !== null) return
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null
      void this.pushNow()
    }, this.debounceMs)
    this.debounceTimer.unref?.()
  }

  dispose(): void {
    this.disposed = true
    this.stopWakeupSubscription()
    this.clearTimers()
    if (this.unsubSession) {
      this.unsubSession()
      this.unsubSession = null
    }
  }

  getHostPresence(nowMs = Date.now()): DesktopHostPresence & { readonly pylon: DesktopHostPylonReadiness } {
    return projectLocalModelToDesktopHostPresence({
      snapshot: this.opts.getSnapshot(),
      accountId: this.opts.authManager.currentSession?.accountId ?? "local",
      daemonVersion: this.opts.getAppVersion(),
      hostId: this.opts.hostId,
      hostLabel: this.opts.hostLabel,
      hostname: this.opts.hostname,
      platform: this.opts.platform,
      arch: this.opts.arch,
      gatewayTelemetry: this.resolveEffectiveGatewayTelemetry(),
      nowMs
    })
  }

  private ensurePeriodicTimer(): void {
    if (this.heartbeatTimer !== null || this.disposed) return
    this.heartbeatTimer = setInterval(() => {
      if (this.disposed || !this.opts.authManager.currentSession || this.opts.isLocalOnlyMode()) {
        this.clearTimers()
        return
      }
      void this.pushNow()
    }, this.heartbeatIntervalMs)
    this.heartbeatTimer.unref?.()
  }

  private clearTimers(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
  }

  private resolveCloudBaseUrl(): string | null {
    const fromOpt = this.opts.getCloudBaseUrl?.()?.trim()
    if (fromOpt) return fromOpt.replace(/\/+$/, "")
    const fromAuth = this.opts.authManager.apiOrigin?.trim()
    if (fromAuth) return fromAuth.replace(/\/+$/, "")
    return null
  }

  private async resolveCloudAuthToken(): Promise<string | null> {
    if (this.opts.getCloudAuthToken) {
      const tok = await this.opts.getCloudAuthToken()
      const clean = tok?.replace(/^Bearer\s+/i, "").trim()
      if (clean) return clean
    }
    if (this.opts.authManager.getFreshAuthHeader) {
      const hdr = await this.opts.authManager.getFreshAuthHeader({ force: false })
      const clean = hdr?.replace(/^Bearer\s+/i, "").trim()
      if (clean) return clean
    }
    const sessTok = this.opts.authManager.currentSession?.accessToken?.trim()
    if (sessTok) return sessTok
    const grant = await this.opts.authManager.getSyncToken(false).catch(() => null)
    if (grant && grant["ok"] === true && typeof grant["token"] === "string" && grant["token"].trim()) {
      return grant["token"].trim()
    }
    return null
  }

  private async announcePlane3PylonIfReady(input: {
    readonly snap: LocalModelSnapshot
    readonly summary: DesktopHostSwarmSummary
    readonly gwTelemetry: DesktopHostGatewayPylonTelemetry | undefined
    readonly pylon: DesktopHostPylonReadiness
    readonly hostId: string
    readonly hostLabel: string
    readonly cleanHostname: string
    readonly platform: string
    readonly arch: string
    readonly daemonVersion: string
  }): Promise<void> {
    const { pylon } = input
    if (!pylon.oaciReady || !pylon.earnEnabled || pylon.paused) return

    const cloudBaseUrl = this.resolveCloudBaseUrl()
    if (!cloudBaseUrl) return
    const authToken = await this.resolveCloudAuthToken()
    if (!authToken) return

    const inference = projectLocalModelToDesktopInferenceSummary(input.snap, input.gwTelemetry)
    const endpointUrl =
      this.opts.getPylonEndpointUrl?.()?.trim() ||
      this.opts.hostInferSupervisor?.getGatewayOrigin?.()?.trim() ||
      "http://127.0.0.1:47110"
    const seededQwen = input.summary.torrents.find((t) =>
      t.displayName.toLowerCase().includes("qwen4")
    )
    const modelMerkleRoot =
      seededQwen?.piecesRoot ||
      seededQwen?.btmh ||
      createHash("sha256").update("qwen4-35b-a3b").digest("hex")

    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), REQUEST_TIMEOUT_MS)
    timer.unref?.()
    try {
      const res = await this.fetchImpl(`${cloudBaseUrl}/api/mesh/v1/pylons/announce`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${authToken}`
        },
        body: JSON.stringify({
          pylonId: input.hostId,
          hostId: input.hostId,
          label: input.hostLabel,
          hostname: input.cleanHostname,
          platform: input.platform,
          arch: input.arch,
          daemonVersion: input.daemonVersion,
          endpointUrl,
          oaciKeysUrl: `${endpointUrl.replace(/\/+$/, "")}/v1/oaci/keys`,
          oaciEnabled: true,
          oaciReady: true,
          healthy: true,
          atLevel: "open",
          zdrCapable: true,
          maxCtxTokens: pylon.ctxTokens,
          localKvReservePct: pylon.localKvReservePct,
          modelId: "qwen4-35b-a3b",
          modelFamily: "qwen4",
          modelMerkleRoot,
          queueDepth: inference.queueDepth,
          activeTierCounts: pylon.activeTierCounts,
          ...(pylon.measuredTokPerSec !== undefined
            ? { measuredTokPerSec: pylon.measuredTokPerSec }
            : {})
        }),
        signal: ac.signal
      })
      if (!res.ok) {
        this.opts.logWarn?.(
          `DesktopHostSwarmSync PLANE_3 pylon announce returned HTTP ${res.status} (non-fatal)`
        )
      }
    } catch (err) {
      this.opts.logWarn?.(
        `DesktopHostSwarmSync PLANE_3 pylon announce skipped (offline/dev): ${
          err instanceof Error ? err.message : String(err)
        }`
      )
    } finally {
      clearTimeout(timer)
    }
  }

  async pushNow(): Promise<void> {
    if (!this.enabled || this.disposed) return
    if (!this.opts.authManager.currentSession || this.opts.isLocalOnlyMode()) return
    if (this.inFlight) {
      this.pendingPush = true
      return
    }
    this.inFlight = true
    try {
      const snap = this.opts.getSnapshot()
      const summary = projectLocalModelToDesktopSwarmSummary(snap)
      const dir = this.opts.summaryFileDir?.() ?? null
      if (dir) {
        writeSanitizedSwarmSummaryFile(dir, summary)
      }

      const ident = deriveDesktopHostIdentity({
        hostname: this.opts.hostname,
        platform: this.opts.platform,
        arch: this.opts.arch,
        deviceName: snap.hardware.deviceName
      })
      const hostId = this.opts.hostId ?? ident.hostId
      const hostLabel = this.opts.hostLabel ?? ident.hostLabel
      const cleanHostname = this.opts.hostname ?? ident.cleanHostname
      const platform = this.opts.platform ?? process.platform
      const arch = this.opts.arch ?? process.arch
      const daemonVersion = this.opts.getAppVersion().trim().slice(0, 64)

      const gwTelemetry = this.resolveEffectiveGatewayTelemetry()
      const pylon = projectDesktopHostPylonReadiness(snap, gwTelemetry)
      const capabilities = deriveDesktopHostCapabilities(snap, pylon)

      const hbOutcome = await this.callConvexMutation("desktop:heartbeatHost", {
        hostId,
        daemonVersion,
        capabilities,
        swarmSummary: summary
      })
      if (hbOutcome === "not_found") {
        const regOutcome = await this.callConvexMutation("desktop:registerHost", {
          hostId,
          label: hostLabel,
          hostname: cleanHostname,
          platform,
          arch,
          workspaceRoots: [],
          capabilities,
          daemonVersion,
          swarmSummary: summary
        })
        if (regOutcome === "ok") {
          this.lastPushedFingerprint = computeSwarmFingerprint(summary)
        }
      } else if (hbOutcome === "ok") {
        this.lastPushedFingerprint = computeSwarmFingerprint(summary)
      }

      await this.announcePlane3PylonIfReady({
        snap,
        summary,
        gwTelemetry,
        pylon,
        hostId,
        hostLabel,
        cleanHostname,
        platform,
        arch,
        daemonVersion
      })

      await this.pollAndExecutePendingControlCommand(hostId)
    } catch (err: unknown) {
      this.opts.logWarn?.(
        `DesktopHostSwarmSync push failed: ${err instanceof Error ? err.message : String(err)}`
      )
    } finally {
      this.inFlight = false
      if (this.pendingPush && !this.disposed) {
        this.pendingPush = false
        this.notifySwarmChanged()
      }
    }
  }

  async applyRemoteControlCommand(rawCommand: unknown): Promise<ApplyRemoteControlResult> {
    const parsed = parseMeshEarnPreferencesControlCommand(rawCommand)
    if (!parsed) {
      return { handled: false, ok: false, status: "failed", error: "unhandled_control_command" }
    }
    try {
      const nextCfg = syncEarnTomlPatch(
        {
          enabled: parsed.preferences.enabled,
          mode: parsed.preferences.mode,
          classes: parsed.preferences.classes
        },
        this.opts.earnTomlPath
      )
      const pirateEnabled = isEarnPirateEnabled(nextCfg)
      const pylonEnabled = isEarnPylonEnabled(nextCfg)

      await this.opts.onApplyEarnPreferences?.({
        preferences: parsed.preferences,
        earnConfig: nextCfg,
        pirateEnabled,
        pylonEnabled
      })

      let hostInferSynced = false
      if (this.opts.hostInferSupervisor?.controlPylon) {
        try {
          await this.opts.hostInferSupervisor.controlPylon({
            earnEnabled: pylonEnabled,
            paused: !nextCfg.enabled || nextCfg.mode === "only_me",
            onlyOnAc: nextCfg.only_on_ac
          })
          hostInferSynced = true
        } catch (err) {
          this.opts.logWarn?.(
            `DesktopHostSwarmSync mesh_earn_preferences host-infer sync skipped: ${
              err instanceof Error ? err.message : String(err)
            }`
          )
        }
      }

      return {
        handled: true,
        ok: true,
        status: "succeeded",
        output: JSON.stringify({
          kind: "mesh_earn_preferences",
          earnTomlUpdated: true,
          pirateEnabled,
          pylonEnabled,
          hostInferSynced
        })
      }
    } catch (err) {
      return {
        handled: true,
        ok: false,
        status: "failed",
        error: err instanceof Error ? err.message : String(err)
      }
    }
  }

  private async pollAndExecutePendingControlCommand(hostId: string): Promise<void> {
    const cloudBaseUrl = this.resolveCloudBaseUrl()
    if (!cloudBaseUrl) return
    const authToken = await this.resolveCloudAuthToken()
    if (!authToken) return

    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), REQUEST_TIMEOUT_MS)
    timer.unref?.()
    try {
      const pollRes = await this.fetchImpl(
        `${cloudBaseUrl}/api/desktop/hosts/${encodeURIComponent(hostId)}/poll?waitMs=0`,
        {
          method: "GET",
          headers: { authorization: `Bearer ${authToken}` },
          signal: ac.signal
        }
      )
      if (!pollRes.ok) return
      const payload = (await pollRes.json().catch(() => null)) as Record<string, unknown> | null
      const control = payload?.["control"]
      if (!control || typeof control !== "object") return

      const parsed = parseMeshEarnPreferencesControlCommand(control)
      if (!parsed) return

      const outcome = await this.applyRemoteControlCommand(control)
      await this.fetchImpl(
        `${cloudBaseUrl}/api/desktop/hosts/${encodeURIComponent(hostId)}/control-results/${encodeURIComponent(parsed.commandId)}`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${authToken}`
          },
          body: JSON.stringify({
            status: outcome.status,
            ...(outcome.output ? { output: outcome.output } : {}),
            ...(outcome.error ? { error: outcome.error } : {})
          }),
          signal: ac.signal
        }
      ).catch(() => undefined)
    } catch {
      // Non-fatal in offline/dev environments
    } finally {
      clearTimeout(timer)
    }
  }

  private async callConvexMutation(
    fnPath: string,
    args: Record<string, unknown>
  ): Promise<"ok" | "not_found" | "error"> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const grant = await this.opts.authManager.getSyncToken(attempt > 0)
      if (!grant || grant["ok"] !== true) return "error"
      const token = typeof grant["token"] === "string" ? grant["token"] : ""
      const convexUrl =
        typeof grant["convexUrl"] === "string" && grant["convexUrl"].length > 0
          ? grant["convexUrl"].replace(/\/+$/, "")
          : "https://convex.openagents.com"
      if (!token) return "error"

      const ac = new AbortController()
      const timer = setTimeout(() => ac.abort(), REQUEST_TIMEOUT_MS)
      timer.unref?.()
      let res: Response
      try {
        res = await this.fetchImpl(`${convexUrl}/api/mutation`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${token}`
          },
          body: JSON.stringify({
            path: fnPath,
            args,
            format: "json"
          }),
          signal: ac.signal
        })
      } finally {
        clearTimeout(timer)
      }

      if (res.status === 401 || res.status === 403) {
        if (attempt === 0) continue
        return "error"
      }
      if (!res.ok) return "error"

      const body = (await res.json().catch(() => null)) as Record<string, unknown> | null
      if (!body) return "error"
      if (body["status"] === "success") return "ok"

      const errData =
        typeof body["errorData"] === "object" && body["errorData"] !== null
          ? (body["errorData"] as Record<string, unknown>)
          : null
      const errMsg = typeof body["errorMessage"] === "string" ? body["errorMessage"] : ""
      if (
        errData?.["code"] === "not_found" ||
        errMsg.toLowerCase().includes("not registered") ||
        errMsg.toLowerCase().includes("not_found")
      ) {
        return "not_found"
      }
      return "error"
    }
    return "error"
  }
}
