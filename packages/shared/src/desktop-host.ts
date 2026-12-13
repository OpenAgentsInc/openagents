import { Schema } from "effect"
import { parseDesktopHostTelemetry, redactFleetSecrets } from "./desktop-host-telemetry.ts"

/**
 * Shared NIP-HOST + NIP-REACH + NIP-TERM + NIP-WS contract types and
 * deterministic workspace containment rules for Cloud-to-Desktop execution (#14152).
 */

export const NIP_HOST_MAX_GRANT_TTL_MS = 30 * 24 * 60 * 60 * 1000 // 30 days per NIP-HOST
export const NIP_HOST_DEFAULT_GRANT_TTL_MS = 7 * 24 * 60 * 60 * 1000 // 7 days default
export const NIP_REACH_PRESENCE_TTL_MS = 90_000 // 90s freshness window (poll every ~15-20s)
export const NIP_TERM_DEFAULT_TIMEOUT_MS = 60_000
export const NIP_TERM_MAX_TIMEOUT_MS = 180_000
export const NIP_TERM_MAX_OUTPUT_BYTES = 262_144

export const DesktopHostRight = Schema.Literals(["observe", "consult_read", "operate", "terminal", "infer"])
export type DesktopHostRight = typeof DesktopHostRight.Type

export const DesktopRefusalCode = Schema.Literals([
  "forbidden",
  "revoked",
  "expired",
  "stale_epoch",
  "missing_right",
  "outside_workspace",
  "chats_read_disabled",
  "offline",
  "timeout",
  "malformed",
  "not_found",
  "draining"
])
export type DesktopRefusalCode = typeof DesktopRefusalCode.Type

export const DesktopHostDrainState = Schema.Literals(["active", "draining", "drained"])
export type DesktopHostDrainState = typeof DesktopHostDrainState.Type

export const DesktopHostUpdateStatus = Schema.Literals([
  "idle",
  "staged",
  "draining",
  "pending_health",
  "rolled_back"
])
export type DesktopHostUpdateStatus = typeof DesktopHostUpdateStatus.Type

export const DesktopExecOpKind = Schema.Literals([
  "start_exec",
  "poll_exec",
  "stream_exec",
  "kill_exec"
])
export type DesktopExecOpKind = typeof DesktopExecOpKind.Type

export const DesktopHostControlAction = Schema.Literals([
  "drain",
  "resume",
  "upgrade_now",
  "rollback",
  "restart_daemon",
  "fetch_logs"
])
export type DesktopHostControlAction = typeof DesktopHostControlAction.Type

export const DesktopHostControlStatus = Schema.Literals([
  "queued",
  "dispatched",
  "completed",
  "failed"
])
export type DesktopHostControlStatus = typeof DesktopHostControlStatus.Type

export const DesktopGrantRecord = Schema.Struct({
  id: Schema.String,
  accountId: Schema.String,
  hostId: Schema.String,
  rights: Schema.Array(DesktopHostRight),
  workspaceRoots: Schema.Array(Schema.String),
  epoch: Schema.Number,
  issuedAtMs: Schema.Number,
  expiresAtMs: Schema.Number,
  revokedAtMs: Schema.NullOr(Schema.Number)
})
export type DesktopGrantRecord = typeof DesktopGrantRecord.Type

export const MAX_DESKTOP_HOST_SWARM_TORRENTS = 24 as const

export const DesktopHostSwarmSourceMix = Schema.Literals([
  "lan",
  "swarm",
  "swarm+hf",
  "hf"
])
export type DesktopHostSwarmSourceMix = typeof DesktopHostSwarmSourceMix.Type

export const DesktopHostSwarmEdition = Schema.Literals(["v1", "v2", "hybrid"])
export type DesktopHostSwarmEdition = typeof DesktopHostSwarmEdition.Type

export const DesktopHostSwarmTorrentState = Schema.Literals([
  "downloading",
  "seeding",
  "verifying",
  "paused",
  "error"
])
export type DesktopHostSwarmTorrentState = typeof DesktopHostSwarmTorrentState.Type

export const DesktopHostSwarmTorrentRow = Schema.Struct({
  id: Schema.String,
  displayName: Schema.String,
  edition: DesktopHostSwarmEdition,
  state: DesktopHostSwarmTorrentState,
  totalBytes: Schema.Number,
  verifiedBytes: Schema.Number,
  downloadBytesPerSec: Schema.Number,
  uploadBytesPerSec: Schema.Number,
  uploadedBytes: Schema.Number,
  seeders: Schema.Number,
  connectedPeers: Schema.Number,
  sourceMix: DesktopHostSwarmSourceMix,
  btmh: Schema.optional(Schema.String),
  btih: Schema.optional(Schema.String),
  piecesRoot: Schema.optional(Schema.String),
  pieceCount: Schema.optional(Schema.Number),
  merkleVerified: Schema.optional(Schema.Boolean)
})
export type DesktopHostSwarmTorrentRow = typeof DesktopHostSwarmTorrentRow.Type

export const DesktopHostSwarmSummary = Schema.Struct({
  enabled: Schema.Boolean,
  pausedOnBattery: Schema.Boolean,
  pausedAll: Schema.Boolean,
  activeTorrents: Schema.Number,
  downloadingCount: Schema.Number,
  seedingCount: Schema.Number,
  connectedPeers: Schema.Number,
  lanPeers: Schema.Number,
  downloadBytesPerSec: Schema.Number,
  uploadBytesPerSec: Schema.Number,
  uploadedBytesTotal: Schema.Number,
  listenPort: Schema.Number,
  dhtNodes: Schema.Number,
  lsdPeerHits: Schema.Number,
  nipPylonPeerHits: Schema.optional(Schema.Number),
  trackersOk: Schema.Number,
  trackersTotal: Schema.Number,
  updatedAtMs: Schema.Number,
  torrents: Schema.Array(DesktopHostSwarmTorrentRow)
})
export type DesktopHostSwarmSummary = typeof DesktopHostSwarmSummary.Type

const HEX_40_RE = /^[0-9a-f]{40}$/i
const HEX_64_RE = /^[0-9a-f]{64}$/i
const SAFE_SWARM_ID_RE = /^[A-Za-z0-9._-]{1,96}$/
const SECRET_SWARM_TOKEN_RE = /pfct_[A-Za-z0-9._~+=-]*/gi
const SCHEME_PREFIX_RE = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//
const TRACKER_PASSKEY_RE = /:6970\/[^\s/?#]+\/announce/gi

export const sanitizeDesktopHostSwarmBasename = (
  raw: string | null | undefined,
  fallback = "model-shard"
): string => {
  if (!raw || typeof raw !== "string") return fallback
  let cleaned = raw
    .replace(/[\r\n\0]+/g, " ")
    .replace(TRACKER_PASSKEY_RE, "")
    .replace(SECRET_SWARM_TOKEN_RE, "")
    .trim()
  if (SCHEME_PREFIX_RE.test(cleaned)) {
    cleaned = cleaned.replace(SCHEME_PREFIX_RE, "")
  }
  const qIdx = cleaned.search(/[?#]/)
  if (qIdx >= 0) cleaned = cleaned.slice(0, qIdx)
  cleaned = cleaned.replace(/\\/g, "/").replace(/^[A-Za-z]:\//, "/")
  const segments = cleaned
    .split("/")
    .map((s) => s.trim())
    .filter(
      (s) =>
        s.length > 0 &&
        s !== "." &&
        s !== ".." &&
        s.toLowerCase() !== "announce" &&
        !/^pfct_/i.test(s) &&
        !/:6970\b/.test(s)
    )
  const base = (segments[segments.length - 1] ?? "")
    .replace(SECRET_SWARM_TOKEN_RE, "")
    .replace(/[/:\\]+/g, "_")
    .trim()
    .slice(0, 128)
  if (!base || base === "." || base === "..") return fallback
  return base
}

export const sanitizeDesktopHostSwarmHash = (
  raw: string | null | undefined,
  expectedHexLen: 40 | 64
): string | undefined => {
  if (!raw || typeof raw !== "string") return undefined
  const trimmed = raw.trim().toLowerCase()
  const ok = expectedHexLen === 64 ? HEX_64_RE.test(trimmed) : HEX_40_RE.test(trimmed)
  return ok ? trimmed : undefined
}

export const sanitizeDesktopHostSwarmId = (
  rawId: string | null | undefined,
  btmh: string | undefined,
  btih: string | undefined,
  fallbackIndex: number
): string => {
  if (btmh) return btmh
  if (btih) return btih
  const base = sanitizeDesktopHostSwarmBasename(rawId, "")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 96)
  if (base.length > 0 && SAFE_SWARM_ID_RE.test(base) && !/^pfct_/i.test(base)) {
    return base
  }
  return `swarm-${fallbackIndex + 1}`
}

const clampNonNegInt = (v: unknown): number => {
  const n = typeof v === "number" ? v : Number(v)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
}

const swarmStateSortRank = (state: DesktopHostSwarmTorrentState): number => {
  if (state === "downloading") return 0
  if (state === "verifying") return 1
  if (state === "seeding") return 2
  if (state === "paused") return 3
  return 4
}

export const sanitizeDesktopHostSwarmSummary = (
  input: DesktopHostSwarmSummary | null | undefined
): DesktopHostSwarmSummary | undefined => {
  if (!input || typeof input !== "object") return undefined
  const rawRows = Array.isArray(input.torrents) ? input.torrents : []
  const cleanedRows: Array<DesktopHostSwarmTorrentRow> = rawRows.map((row, idx) => {
    const btmh = sanitizeDesktopHostSwarmHash(row.btmh, 64)
    const btih = sanitizeDesktopHostSwarmHash(row.btih, 40)
    const piecesRoot = sanitizeDesktopHostSwarmHash(row.piecesRoot, 64)
    const id = sanitizeDesktopHostSwarmId(row.id, btmh, btih, idx)
    const displayName = sanitizeDesktopHostSwarmBasename(row.displayName, id)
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
    const sourceMix: DesktopHostSwarmSourceMix =
      row.sourceMix === "lan" ||
      row.sourceMix === "swarm" ||
      row.sourceMix === "swarm+hf" ||
      row.sourceMix === "hf"
        ? row.sourceMix
        : "swarm"
    const totalBytes = clampNonNegInt(row.totalBytes)
    const verifiedBytes = Math.min(
      totalBytes > 0 ? totalBytes : clampNonNegInt(row.verifiedBytes),
      clampNonNegInt(row.verifiedBytes)
    )
    const pieceCount =
      row.pieceCount !== undefined ? clampNonNegInt(row.pieceCount) : undefined
    return {
      id,
      displayName,
      edition,
      state,
      totalBytes,
      verifiedBytes,
      downloadBytesPerSec: clampNonNegInt(row.downloadBytesPerSec),
      uploadBytesPerSec: clampNonNegInt(row.uploadBytesPerSec),
      uploadedBytes: clampNonNegInt(row.uploadedBytes),
      seeders: clampNonNegInt(row.seeders),
      connectedPeers: clampNonNegInt(row.connectedPeers),
      sourceMix,
      ...(btmh ? { btmh } : {}),
      ...(btih ? { btih } : {}),
      ...(piecesRoot ? { piecesRoot } : {}),
      ...(pieceCount !== undefined && pieceCount > 0 ? { pieceCount } : {}),
      ...(typeof row.merkleVerified === "boolean"
        ? { merkleVerified: row.merkleVerified }
        : {})
    }
  })

  cleanedRows.sort((a, b) => {
    const rankDiff = swarmStateSortRank(a.state) - swarmStateSortRank(b.state)
    if (rankDiff !== 0) return rankDiff
    if (a.state === "downloading" || a.state === "verifying") {
      if (b.downloadBytesPerSec !== a.downloadBytesPerSec) {
        return b.downloadBytesPerSec - a.downloadBytesPerSec
      }
    } else if (b.uploadBytesPerSec !== a.uploadBytesPerSec) {
      return b.uploadBytesPerSec - a.uploadBytesPerSec
    }
    if (b.totalBytes !== a.totalBytes) return b.totalBytes - a.totalBytes
    return a.displayName.localeCompare(b.displayName)
  })

  const boundedRows = cleanedRows.slice(0, MAX_DESKTOP_HOST_SWARM_TORRENTS)
  const nipPylonPeerHits =
    input.nipPylonPeerHits !== undefined
      ? clampNonNegInt(input.nipPylonPeerHits)
      : undefined

  return {
    enabled: Boolean(input.enabled),
    pausedOnBattery: Boolean(input.pausedOnBattery),
    pausedAll: Boolean(input.pausedAll),
    activeTorrents: clampNonNegInt(input.activeTorrents),
    downloadingCount: clampNonNegInt(input.downloadingCount),
    seedingCount: clampNonNegInt(input.seedingCount),
    connectedPeers: clampNonNegInt(input.connectedPeers),
    lanPeers: clampNonNegInt(input.lanPeers),
    downloadBytesPerSec: clampNonNegInt(input.downloadBytesPerSec),
    uploadBytesPerSec: clampNonNegInt(input.uploadBytesPerSec),
    uploadedBytesTotal: clampNonNegInt(input.uploadedBytesTotal),
    listenPort: clampNonNegInt(input.listenPort),
    dhtNodes: clampNonNegInt(input.dhtNodes),
    lsdPeerHits: clampNonNegInt(input.lsdPeerHits),
    ...(nipPylonPeerHits !== undefined ? { nipPylonPeerHits } : {}),
    trackersOk: clampNonNegInt(input.trackersOk),
    trackersTotal: clampNonNegInt(input.trackersTotal),
    updatedAtMs: clampNonNegInt(input.updatedAtMs),
    torrents: boundedRows
  }
}

export const DesktopHostTailnetInfo = Schema.Struct({
  ipv4: Schema.optional(Schema.String),
  ipv6: Schema.optional(Schema.String),
  magicDnsName: Schema.optional(Schema.String),
  rpcPort: Schema.Number,
  inferPort: Schema.optional(Schema.Number),
  httpsServeUrl: Schema.optional(Schema.String)
})
export type DesktopHostTailnetInfo = typeof DesktopHostTailnetInfo.Type

export const DesktopHostInferenceState = Schema.Literals([
  "stopped",
  "starting",
  "ready",
  "busy",
  "idle_unloaded",
  "draining",
  "error"
])
export type DesktopHostInferenceState = typeof DesktopHostInferenceState.Type

export const DesktopHostInferenceBackend = Schema.Literals(["metal", "cuda", "none"])
export type DesktopHostInferenceBackend = typeof DesktopHostInferenceBackend.Type

export const DesktopHostInferenceModelSummary = Schema.Struct({
  id: Schema.String,
  variantId: Schema.optional(Schema.String),
  displayName: Schema.String,
  quantization: Schema.optional(Schema.String),
  contextTokens: Schema.Number,
  mtpReady: Schema.Boolean,
  visionReady: Schema.Boolean,
  measuredTokPerSec: Schema.optional(Schema.Number)
})
export type DesktopHostInferenceModelSummary = typeof DesktopHostInferenceModelSummary.Type

export const DesktopHostInferenceSummary = Schema.Struct({
  enabled: Schema.Boolean,
  state: DesktopHostInferenceState,
  backend: DesktopHostInferenceBackend,
  gpuName: Schema.optional(Schema.String),
  vramTotalGb: Schema.optional(Schema.Number),
  vramFreeGb: Schema.optional(Schema.Number),
  activeModelId: Schema.optional(Schema.String),
  queueDepth: Schema.Number,
  models: Schema.Array(DesktopHostInferenceModelSummary),
  updatedAtMs: Schema.Number
})
export type DesktopHostInferenceSummary = typeof DesktopHostInferenceSummary.Type

export const DesktopHostPresence = Schema.Struct({
  id: Schema.String,
  accountId: Schema.String,
  label: Schema.String,
  hostname: Schema.String,
  platform: Schema.String,
  arch: Schema.String,
  generation: Schema.Number,
  epoch: Schema.Number,
  workspaceRoots: Schema.Array(Schema.String),
  capabilities: Schema.Array(Schema.String),
  online: Schema.Boolean,
  lastSeenMs: Schema.Number,
  updatedAtMs: Schema.Number,
  activeGrants: Schema.Array(DesktopGrantRecord),
  daemonVersion: Schema.optional(Schema.String),
  workerVersion: Schema.optional(Schema.String),
  stagedVersion: Schema.optional(Schema.String),
  drainState: Schema.optional(DesktopHostDrainState),
  diskFreeGb: Schema.optional(Schema.Number),
  uptimeMs: Schema.optional(Schema.Number),
  lastCrashSummary: Schema.optional(Schema.String),
  updateStatus: Schema.optional(DesktopHostUpdateStatus),
  activeRuns: Schema.optional(Schema.Number),
  maxRuns: Schema.optional(Schema.Number),
  swarmSummary: Schema.optional(DesktopHostSwarmSummary),
  tailnet: Schema.optional(DesktopHostTailnetInfo),
  inference: Schema.optional(DesktopHostInferenceSummary)
})
export type DesktopHostPresence = typeof DesktopHostPresence.Type

export const DesktopAuditEntry = Schema.Struct({
  id: Schema.Number,
  accountId: Schema.String,
  hostId: Schema.String,
  grantId: Schema.String,
  requestId: Schema.String,
  action: Schema.String,
  command: Schema.String,
  cwd: Schema.String,
  outcome: Schema.String,
  refusalCode: Schema.String,
  exitCode: Schema.NullOr(Schema.Number),
  durationMs: Schema.NullOr(Schema.Number),
  createdAtMs: Schema.Number
})
export type DesktopAuditEntry = typeof DesktopAuditEntry.Type

export const DesktopPendingExec = Schema.Struct({
  requestId: Schema.String,
  hostId: Schema.String,
  grantId: Schema.String,
  epoch: Schema.Number,
  command: Schema.String,
  cwd: Schema.String,
  timeoutMs: Schema.Number,
  createdAtMs: Schema.Number
})
export type DesktopPendingExec = typeof DesktopPendingExec.Type

export const DesktopExecResult = Schema.Struct({
  requestId: Schema.String,
  hostId: Schema.String,
  grantId: Schema.String,
  epoch: Schema.Number,
  status: Schema.Literals(["completed", "failed", "refused", "timeout"]),
  exitCode: Schema.NullOr(Schema.Number),
  signal: Schema.NullOr(Schema.String),
  stdout: Schema.String,
  stderr: Schema.String,
  truncated: Schema.Boolean,
  durationMs: Schema.Number,
  refusalCode: Schema.optional(Schema.NullOr(DesktopRefusalCode)),
  error: Schema.optional(Schema.NullOr(Schema.String))
})
export type DesktopExecResult = typeof DesktopExecResult.Type

export const RegisterDesktopHostRequest = Schema.Struct({
  hostId: Schema.String,
  label: Schema.optional(Schema.String),
  hostname: Schema.optional(Schema.String),
  platform: Schema.optional(Schema.String),
  arch: Schema.optional(Schema.String),
  generation: Schema.optional(Schema.Number),
  workspaceRoots: Schema.Array(Schema.String),
  capabilities: Schema.optional(Schema.Array(Schema.String)),
  daemonVersion: Schema.optional(Schema.String),
  workerVersion: Schema.optional(Schema.String),
  stagedVersion: Schema.optional(Schema.String),
  drainState: Schema.optional(DesktopHostDrainState),
  diskFreeGb: Schema.optional(Schema.Number),
  uptimeMs: Schema.optional(Schema.Number),
  lastCrashSummary: Schema.optional(Schema.String),
  updateStatus: Schema.optional(DesktopHostUpdateStatus),
  activeRuns: Schema.optional(Schema.Number),
  maxRuns: Schema.optional(Schema.Number),
  swarmSummary: Schema.optional(DesktopHostSwarmSummary),
  tailnet: Schema.optional(DesktopHostTailnetInfo),
  inference: Schema.optional(DesktopHostInferenceSummary)
})
export type RegisterDesktopHostRequest = typeof RegisterDesktopHostRequest.Type

export const HeartbeatDesktopHostRequest = Schema.Struct({
  hostId: Schema.optional(Schema.String),
  label: Schema.optional(Schema.String),
  hostname: Schema.optional(Schema.String),
  platform: Schema.optional(Schema.String),
  arch: Schema.optional(Schema.String),
  generation: Schema.optional(Schema.Number),
  workspaceRoots: Schema.optional(Schema.Array(Schema.String)),
  capabilities: Schema.optional(Schema.Array(Schema.String)),
  daemonVersion: Schema.optional(Schema.String),
  workerVersion: Schema.optional(Schema.String),
  stagedVersion: Schema.optional(Schema.String),
  drainState: Schema.optional(DesktopHostDrainState),
  diskFreeGb: Schema.optional(Schema.Number),
  uptimeMs: Schema.optional(Schema.Number),
  lastCrashSummary: Schema.optional(Schema.String),
  updateStatus: Schema.optional(DesktopHostUpdateStatus),
  activeRuns: Schema.optional(Schema.Number),
  maxRuns: Schema.optional(Schema.Number),
  swarmSummary: Schema.optional(DesktopHostSwarmSummary),
  tailnet: Schema.optional(DesktopHostTailnetInfo),
  inference: Schema.optional(DesktopHostInferenceSummary)
})
export type HeartbeatDesktopHostRequest = typeof HeartbeatDesktopHostRequest.Type

export const DesktopPendingExecOp = Schema.Struct({
  requestId: Schema.String,
  op: DesktopExecOpKind,
  grantId: Schema.String,
  epoch: Schema.Number,
  command: Schema.optional(Schema.String),
  cwd: Schema.optional(Schema.String),
  timeoutMs: Schema.optional(Schema.Number),
  handle: Schema.optional(Schema.String),
  cursor: Schema.optional(Schema.Number),
  stderrCursor: Schema.optional(Schema.Number),
  maxBytes: Schema.optional(Schema.Number)
})
export type DesktopPendingExecOp = typeof DesktopPendingExecOp.Type

export const StartDesktopExecOpRequest = Schema.Struct({
  command: Schema.String,
  cwd: Schema.optional(Schema.String),
  timeoutMs: Schema.optional(Schema.Number),
  handle: Schema.optional(Schema.String),
  grantId: Schema.optional(Schema.String),
  epoch: Schema.optional(Schema.Number),
  waitMs: Schema.optional(Schema.Number)
})
export type StartDesktopExecOpRequest = typeof StartDesktopExecOpRequest.Type

export const PollDesktopExecOpRequest = Schema.Struct({
  handle: Schema.String,
  cursor: Schema.optional(Schema.Number),
  stderrCursor: Schema.optional(Schema.Number),
  maxBytes: Schema.optional(Schema.Number),
  stream: Schema.optional(Schema.Boolean),
  grantId: Schema.optional(Schema.String),
  epoch: Schema.optional(Schema.Number),
  waitMs: Schema.optional(Schema.Number)
})
export type PollDesktopExecOpRequest = typeof PollDesktopExecOpRequest.Type

export const KillDesktopExecOpRequest = Schema.Struct({
  handle: Schema.String,
  grantId: Schema.optional(Schema.String),
  epoch: Schema.optional(Schema.Number),
  waitMs: Schema.optional(Schema.Number)
})
export type KillDesktopExecOpRequest = typeof KillDesktopExecOpRequest.Type

export const SubmitDesktopExecOpResultRequest = Schema.Struct({
  ok: Schema.Boolean,
  handle: Schema.optional(Schema.String),
  status: Schema.String,
  running: Schema.optional(Schema.Boolean),
  exitCode: Schema.optional(Schema.NullOr(Schema.Number)),
  stdout: Schema.optional(Schema.String),
  stderr: Schema.optional(Schema.String),
  cursor: Schema.optional(Schema.Number),
  stderrCursor: Schema.optional(Schema.Number),
  logHead: Schema.optional(Schema.Number),
  stderrHead: Schema.optional(Schema.Number),
  hasMore: Schema.optional(Schema.Boolean),
  eof: Schema.optional(Schema.Boolean),
  reset: Schema.optional(Schema.Boolean),
  pid: Schema.optional(Schema.Number),
  startedAtMs: Schema.optional(Schema.Number),
  endedAtMs: Schema.optional(Schema.Number),
  durationMs: Schema.optional(Schema.Number),
  refusalCode: Schema.optional(Schema.NullOr(Schema.String)),
  error: Schema.optional(Schema.NullOr(Schema.String))
})
export type SubmitDesktopExecOpResultRequest = typeof SubmitDesktopExecOpResultRequest.Type

export const DesktopExecOpResult = Schema.Struct({
  ok: Schema.Boolean,
  requestId: Schema.String,
  hostId: Schema.String,
  op: DesktopExecOpKind,
  handle: Schema.String,
  status: Schema.String,
  running: Schema.Boolean,
  exitCode: Schema.NullOr(Schema.Number),
  stdout: Schema.String,
  stderr: Schema.String,
  cursor: Schema.Number,
  stderrCursor: Schema.Number,
  logHead: Schema.Number,
  stderrHead: Schema.Number,
  hasMore: Schema.Boolean,
  eof: Schema.Boolean,
  reset: Schema.Boolean,
  pid: Schema.Number,
  startedAtMs: Schema.Number,
  endedAtMs: Schema.Number,
  durationMs: Schema.Number,
  refusalCode: Schema.optional(Schema.NullOr(Schema.String)),
  error: Schema.optional(Schema.NullOr(Schema.String))
})
export type DesktopExecOpResult = typeof DesktopExecOpResult.Type

export const DesktopHostControlCommand = Schema.Struct({
  commandId: Schema.String,
  action: DesktopHostControlAction,
  actor: Schema.String,
  manifest: Schema.optional(Schema.Unknown),
  manifestUrl: Schema.optional(Schema.String),
  maxBytes: Schema.optional(Schema.Number),
  drainTimeoutMs: Schema.optional(Schema.Number),
  reason: Schema.optional(Schema.String)
})
export type DesktopHostControlCommand = typeof DesktopHostControlCommand.Type

export const DesktopHostControlRequest = Schema.Struct({
  action: DesktopHostControlAction,
  manifest: Schema.optional(Schema.Unknown),
  manifestUrl: Schema.optional(Schema.String),
  maxBytes: Schema.optional(Schema.Number),
  drainTimeoutMs: Schema.optional(Schema.Number),
  reason: Schema.optional(Schema.String),
  waitMs: Schema.optional(Schema.Number)
})
export type DesktopHostControlRequest = typeof DesktopHostControlRequest.Type

export const SubmitDesktopHostControlResultRequest = Schema.Struct({
  ok: Schema.Boolean,
  commandId: Schema.optional(Schema.String),
  action: Schema.optional(DesktopHostControlAction),
  outcome: Schema.optional(Schema.String),
  daemonVersion: Schema.optional(Schema.String),
  stagedVersion: Schema.optional(Schema.String),
  drainState: Schema.optional(DesktopHostDrainState),
  updateStatus: Schema.optional(DesktopHostUpdateStatus),
  lastCrashSummary: Schema.optional(Schema.String),
  logs: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
  auditTs: Schema.optional(Schema.Number)
})
export type SubmitDesktopHostControlResultRequest = typeof SubmitDesktopHostControlResultRequest.Type

export const DesktopHostControlResult = Schema.Struct({
  ok: Schema.Boolean,
  commandId: Schema.String,
  action: DesktopHostControlAction,
  outcome: Schema.optional(Schema.String),
  daemonVersion: Schema.optional(Schema.String),
  stagedVersion: Schema.optional(Schema.String),
  drainState: Schema.optional(DesktopHostDrainState),
  updateStatus: Schema.optional(DesktopHostUpdateStatus),
  lastCrashSummary: Schema.optional(Schema.String),
  logs: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
  auditTs: Schema.optional(Schema.Number)
})
export type DesktopHostControlResult = typeof DesktopHostControlResult.Type

export const DesktopHostControlAuditEntry = Schema.Struct({
  commandId: Schema.String,
  hostId: Schema.String,
  accountId: Schema.String,
  actor: Schema.String,
  action: DesktopHostControlAction,
  reason: Schema.String,
  requestedAt: Schema.Number,
  status: DesktopHostControlStatus,
  dispatchedAt: Schema.optional(Schema.Number),
  completedAt: Schema.optional(Schema.Number),
  outcome: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
  logs: Schema.optional(Schema.String),
  auditTs: Schema.optional(Schema.Number)
})
export type DesktopHostControlAuditEntry = typeof DesktopHostControlAuditEntry.Type

export const IssueDesktopGrantRequest = Schema.Struct({
  rights: Schema.optional(Schema.Array(DesktopHostRight)),
  workspaceRoots: Schema.optional(Schema.Array(Schema.String)),
  ttlSeconds: Schema.optional(Schema.Number)
})
export type IssueDesktopGrantRequest = typeof IssueDesktopGrantRequest.Type

export const RevokeDesktopHostRequest = Schema.Struct({
  grantId: Schema.optional(Schema.String),
  reason: Schema.optional(Schema.String)
})
export type RevokeDesktopHostRequest = typeof RevokeDesktopHostRequest.Type

export const SubmitDesktopExecResultRequest = Schema.Struct({
  status: Schema.Literals(["completed", "failed", "refused"]),
  exitCode: Schema.optional(Schema.NullOr(Schema.Number)),
  signal: Schema.optional(Schema.NullOr(Schema.String)),
  stdout: Schema.optional(Schema.String),
  stderr: Schema.optional(Schema.String),
  truncated: Schema.optional(Schema.Boolean),
  durationMs: Schema.optional(Schema.Number),
  refusalCode: Schema.optional(Schema.NullOr(DesktopRefusalCode)),
  error: Schema.optional(Schema.NullOr(Schema.String))
})
export type SubmitDesktopExecResultRequest = typeof SubmitDesktopExecResultRequest.Type

export const ExecDesktopCommandRequest = Schema.Struct({
  accountId: Schema.optional(Schema.String),
  hostId: Schema.optional(Schema.String),
  grantId: Schema.optional(Schema.String),
  epoch: Schema.optional(Schema.Number),
  command: Schema.String,
  cwd: Schema.optional(Schema.String),
  timeoutMs: Schema.optional(Schema.Number),
  conversationId: Schema.optional(Schema.String),
  turnId: Schema.optional(Schema.String),
  toolCallId: Schema.optional(Schema.String),
  idempotencyKey: Schema.optional(Schema.String),
  verifiedRetry: Schema.optional(Schema.Boolean),
  confirmationToken: Schema.optional(Schema.String),
  readOnly: Schema.optional(Schema.Boolean)
})
export type ExecDesktopCommandRequest = typeof ExecDesktopCommandRequest.Type

export const DesktopHostsResponse = Schema.Struct({
  hosts: Schema.Array(DesktopHostPresence),
  audit: Schema.Array(DesktopAuditEntry)
})
export type DesktopHostsResponse = typeof DesktopHostsResponse.Type

export const DesktopTokenResponse = Schema.Struct({
  token: Schema.String,
  origin: Schema.String,
  expiresAtMs: Schema.Number,
  command: Schema.String
})
export type DesktopTokenResponse = typeof DesktopTokenResponse.Type

/**
 * Validates host/grant/request identifiers (64-hex Nostr pubkeys or safe IDs).
 */
export const isValidHostId = (raw: string): boolean =>
  /^[a-zA-Z0-9._-]{6,128}$/.test(raw.trim())

/**
 * Pure POSIX path normalizer (browser + Node safe, zero node:path dependency).
 * Rejects NUL bytes, empty paths, and non-absolute paths.
 */
export const normalizePosixPath = (raw: string): string | null => {
  const trimmed = raw.trim()
  if (trimmed.length === 0 || trimmed.includes("\0") || !trimmed.startsWith("/")) {
    return null
  }
  const parts: Array<string> = []
  for (const seg of trimmed.split("/")) {
    if (seg === "" || seg === ".") continue
    if (seg === "..") {
      if (parts.length === 0) return null
      parts.pop()
      continue
    }
    parts.push(seg)
  }
  return "/" + parts.join("/")
}

/**
 * Normalizes and deduplicates admitted NIP-WS workspace roots.
 */
export const normalizeWorkspaceRoots = (roots: ReadonlyArray<string>): ReadonlyArray<string> => {
  const seen = new Set<string>()
  const out: Array<string> = []
  for (const r of roots) {
    const norm = normalizePosixPath(r)
    if (norm && norm !== "/" && !seen.has(norm)) {
      seen.add(norm)
      out.push(norm)
    }
    if (out.length >= 16) break
  }
  return out
}

/**
 * Enforces NIP-WS workspace containment: `targetPath` must be an absolute path
 * equal to or strictly inside one of the admitted `workspaceRoots` after normalization.
 */
export const isPathWithinWorkspaceRoots = (
  targetPath: string,
  workspaceRoots: ReadonlyArray<string>
): boolean => {
  const normTarget = normalizePosixPath(targetPath)
  if (!normTarget || normTarget === "/") return false
  for (const rawRoot of workspaceRoots) {
    const normRoot = normalizePosixPath(rawRoot)
    if (!normRoot || normRoot === "/") continue
    if (normTarget === normRoot || normTarget.startsWith(`${normRoot}/`)) {
      return true
    }
  }
  return false
}

export interface DesktopHostTargetCandidate {
  readonly id: string
  readonly label: string
  readonly hostname: string
  readonly platform?: string | undefined
  readonly online: boolean
  readonly lastSeenMs: number
}

export type ResolveDesktopHostResult<T extends DesktopHostTargetCandidate> =
  | { readonly ok: true; readonly host: T }
  | { readonly ok: false; readonly reason: "not_found" | "ambiguous"; readonly candidates: ReadonlyArray<T> }

/**
 * Resolves a human or agent host selector (`--host`) against an account's registered desktops:
 *   1. Exact host ID match
 *   2. Exact case-insensitive `label` or `hostname` match (preferring online hosts)
 *   3. Unique ID prefix match (>= 6 chars, preferring online hosts)
 *   4. Unambiguous case-insensitive substring match on `label` or `hostname` (preferring online hosts)
 */
export const resolveDesktopHostSelector = <T extends DesktopHostTargetCandidate>(
  hosts: ReadonlyArray<T>,
  rawSelector: string | undefined
): ResolveDesktopHostResult<T> => {
  const sorted = [...hosts].sort((a, b) => {
    if (a.online !== b.online) return a.online ? -1 : 1
    return b.lastSeenMs - a.lastSeenMs
  })
  const sel = (rawSelector ?? "").trim()
  if (sel.length === 0) {
    const online = sorted.filter((h) => h.online)
    if (online.length === 1) return { ok: true, host: online[0]! }
    if (online.length > 1) return { ok: true, host: online[0]! }
    if (sorted.length > 0) return { ok: true, host: sorted[0]! }
    return { ok: false, reason: "not_found", candidates: [] }
  }

  const lower = sel.toLowerCase()
  const pickUniqueOrPreferOnline = (matches: ReadonlyArray<T>): ResolveDesktopHostResult<T> | null => {
    if (matches.length === 0) return null
    if (matches.length === 1) return { ok: true, host: matches[0]! }
    const online = matches.filter((m) => m.online)
    if (online.length === 1) return { ok: true, host: online[0]! }
    return { ok: false, reason: "ambiguous", candidates: online.length > 1 ? online : matches }
  }

  // 1. Exact ID
  const exactId = sorted.find((h) => h.id === sel)
  if (exactId) return { ok: true, host: exactId }

  // 2. Exact case-insensitive label or hostname
  const exactName = pickUniqueOrPreferOnline(
    sorted.filter((h) => h.label.toLowerCase() === lower || h.hostname.toLowerCase() === lower)
  )
  if (exactName) return exactName

  // 3. ID prefix (>= 6 chars)
  if (sel.length >= 6) {
    const byPrefix = pickUniqueOrPreferOnline(
      sorted.filter((h) => h.id.toLowerCase().startsWith(lower))
    )
    if (byPrefix) return byPrefix
  }

  // 4. Substring on label or hostname (e.g. "coderos", "mbp", "mac")
  const bySub = pickUniqueOrPreferOnline(
    sorted.filter(
      (h) =>
        h.label.toLowerCase().includes(lower) ||
        h.hostname.toLowerCase().includes(lower)
    )
  )
  if (bySub) return bySub

  return { ok: false, reason: "not_found", candidates: sorted }
}

export interface ResolvedFleetTelemetryPatch {
  readonly daemonVersion?: string
  readonly workerVersion?: string
  readonly stagedVersion?: string
  readonly drainState?: DesktopHostDrainState
  readonly diskFreeGb?: number
  readonly uptimeMs?: number
  readonly lastCrashSummary?: string
  readonly updateStatus?: DesktopHostUpdateStatus
  readonly activeRuns?: number
  readonly maxRuns?: number
  readonly swarmSummary?: DesktopHostSwarmSummary
}

export const resolveFleetTelemetryFields = (input: {
  readonly capabilities?: ReadonlyArray<string> | undefined
  readonly daemonVersion?: string | undefined
  readonly workerVersion?: string | undefined
  readonly stagedVersion?: string | undefined
  readonly drainState?: DesktopHostDrainState | undefined
  readonly diskFreeGb?: number | undefined
  readonly uptimeMs?: number | undefined
  readonly lastCrashSummary?: string | undefined
  readonly updateStatus?: DesktopHostUpdateStatus | undefined
  readonly activeRuns?: number | undefined
  readonly maxRuns?: number | undefined
  readonly swarmSummary?: DesktopHostSwarmSummary | undefined
}): ResolvedFleetTelemetryPatch => {
  const parsed =
    input.capabilities !== undefined ? parseDesktopHostTelemetry(input.capabilities) : undefined
  const hasSysTag = (input.capabilities ?? []).some(
    (c) => typeof c === "string" && c.trim().startsWith("sys:v1:")
  )
  const daemonVersion =
    input.daemonVersion !== undefined
      ? input.daemonVersion.trim().slice(0, 64)
      : parsed?.daemonVersion !== undefined
        ? parsed.daemonVersion.slice(0, 64)
        : undefined
  const workerVersion =
    input.workerVersion !== undefined
      ? input.workerVersion.trim().slice(0, 64)
      : parsed?.workerVersion !== undefined
        ? parsed.workerVersion.slice(0, 64)
        : undefined
  const stagedVersion =
    input.stagedVersion !== undefined
      ? input.stagedVersion.trim().slice(0, 64)
      : parsed?.stagedVersion !== undefined
        ? parsed.stagedVersion.slice(0, 64)
        : undefined
  const drainState = input.drainState !== undefined ? input.drainState : parsed?.drainState
  const diskFreeGb =
    input.diskFreeGb !== undefined && Number.isFinite(input.diskFreeGb) && input.diskFreeGb >= 0
      ? input.diskFreeGb
      : parsed?.diskFreeGb
  const uptimeMs =
    input.uptimeMs !== undefined && Number.isFinite(input.uptimeMs) && input.uptimeMs >= 0
      ? Math.floor(input.uptimeMs)
      : parsed?.uptimeMs
  const lastCrashSummary =
    input.lastCrashSummary !== undefined
      ? redactFleetSecrets(input.lastCrashSummary.trim()).slice(0, 2048)
      : undefined
  const updateStatus = input.updateStatus !== undefined ? input.updateStatus : parsed?.updateStatus
  const activeRuns =
    input.activeRuns !== undefined && Number.isFinite(input.activeRuns) && input.activeRuns >= 0
      ? Math.floor(input.activeRuns)
      : hasSysTag
        ? parsed!.activeRuns
        : undefined
  const maxRuns =
    input.maxRuns !== undefined && Number.isFinite(input.maxRuns) && input.maxRuns >= 1
      ? Math.floor(input.maxRuns)
      : hasSysTag
        ? parsed!.maxRuns
        : undefined
  const swarmSummary = sanitizeDesktopHostSwarmSummary(input.swarmSummary)
  return {
    ...(daemonVersion !== undefined ? { daemonVersion } : {}),
    ...(workerVersion !== undefined ? { workerVersion } : {}),
    ...(stagedVersion !== undefined ? { stagedVersion } : {}),
    ...(drainState !== undefined ? { drainState } : {}),
    ...(diskFreeGb !== undefined ? { diskFreeGb } : {}),
    ...(uptimeMs !== undefined ? { uptimeMs } : {}),
    ...(lastCrashSummary !== undefined ? { lastCrashSummary } : {}),
    ...(updateStatus !== undefined ? { updateStatus } : {}),
    ...(activeRuns !== undefined ? { activeRuns } : {}),
    ...(maxRuns !== undefined ? { maxRuns } : {}),
    ...(swarmSummary !== undefined ? { swarmSummary } : {})
  }
}

export const DESKTOP_CONSULT_READ_CAPABILITY = "consult_read" as const
export const DESKTOP_CONSULT_READ_COMMAND_PREFIX = "__oa_consult_read__ " as const

export interface DesktopConsultReadRequest {
  readonly action: "search" | "list" | "read"
  readonly query?: string | undefined
  readonly source?: "all" | "antigravity" | "openagents" | undefined
  readonly limit?: number | undefined
  readonly chatId?: string | undefined
  readonly tail?: number | undefined
  readonly maxChars?: number | undefined
}

export interface DesktopConsultReadHit {
  readonly chatId: string
  readonly source: "antigravity" | "openagents"
  readonly title: string
  readonly preview: string
  readonly matchSnippet: string
  readonly matchCount: number
  readonly updatedAtMs: number
  readonly cwd?: string | undefined
}

export interface DesktopConsultReadResponse {
  readonly ok: boolean
  readonly action?: "search" | "list" | "read" | undefined
  readonly hits?: ReadonlyArray<DesktopConsultReadHit> | undefined
  readonly chats?: ReadonlyArray<{
    readonly chatId: string
    readonly source: "antigravity" | "openagents"
    readonly title: string
    readonly preview: string
    readonly updatedAtMs: number
    readonly cwd?: string | undefined
  }> | undefined
  readonly code?: string | undefined
  readonly error?: string | undefined
}

export const encodeDesktopConsultReadCommand = (req: DesktopConsultReadRequest): string =>
  `${DESKTOP_CONSULT_READ_COMMAND_PREFIX}${JSON.stringify(req)}`

export const PYLON_WAKEUP_BEACON_SCHEMA = "openagents.pylon.wakeup-beacon.v1" as const
export type PylonWakeupBeaconSchema = typeof PYLON_WAKEUP_BEACON_SCHEMA

export {
  encodeDesktopHostTelemetry,
  formatDesktopGpuSummary,
  matchHostLocalRepos,
  parseDesktopHostTelemetry,
  redactFleetSecrets,
  type DesktopHostFleetTelemetryFields,
  type DesktopHostGpuInfo,
  type DesktopHostLocalRepo,
  type DesktopHostTelemetry,
  type DesktopHostTelemetryInput
} from "./desktop-host-telemetry.ts"
