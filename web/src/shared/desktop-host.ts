import { Schema } from "effect"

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

export const DesktopHostRight = Schema.Literals(["observe", "operate", "terminal"])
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
  maxRuns: Schema.optional(Schema.Number)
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
  maxRuns: Schema.optional(Schema.Number)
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
  maxRuns: Schema.optional(Schema.Number)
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
