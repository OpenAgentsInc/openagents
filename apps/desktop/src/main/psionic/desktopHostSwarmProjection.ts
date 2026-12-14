// Firm reason: 6 (Desktop host presence, BEP 52 swarm summary, and Pylon 31991 wakeup beacon projection helpers #14372).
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
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { verifyNostrEvent, type SignedNostrEvent } from "@openagentsinc/shared/nip-schnorr.ts"
import type { EarnTomlClasses, EarnTomlMode } from "./earnConfig.ts"

export const SWARM_SUMMARY_FILENAME = "swarm-summary.json" as const
export const DEFAULT_DESKTOP_HOST_LOCAL_KV_RESERVE_PCT = 35 as const
export const DEFAULT_PYLON_WAKEUP_RELAY_URL = "wss://relay.openagents.com" as const
export const NOSTR_PYLON_WAKEUP_BEACON_KIND = 31991 as const
export const PYLON_WAKEUP_BEACON_TAG = "oa:pylon:wakeup:v1" as const
export { PYLON_WAKEUP_BEACON_SCHEMA }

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
    const displayName = sanitizeDesktopHostSwarmBasename(row.displayName || row.filePath, id)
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
      row.totalBytes > 0 && row.verifiedBytes >= row.totalBytes && Boolean(piecesRoot || btmh)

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
  const downloadBytesPerSec = Math.max(Math.floor(sw?.downloadBytesPerSec ?? 0), rowDownloadBps)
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
    connectedPeers: Math.max(sw?.connectedPeers ?? 0, dl.active ? (dl.connectedPeers ?? 0) : 0),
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
  } catch (err) {
    recordNonFatalError("desktopHostSwarmSync", err, "write-sanitized-swarm-summary")
  }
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
