/**
 * Domain D4 SQL Codecs, Admission Validation & Pure Helpers (`#15133`).
 */
import {
  isPathWithinWorkspaceRoots,
  NIP_HOST_DEFAULT_GRANT_TTL_MS,
  NIP_HOST_MAX_GRANT_TTL_MS,
  NIP_REACH_PRESENCE_TTL_MS,
  NIP_TERM_DEFAULT_TIMEOUT_MS,
  NIP_TERM_MAX_OUTPUT_BYTES,
  NIP_TERM_MAX_TIMEOUT_MS,
  type DesktopGrantRecord,
  type DesktopHostControlAction,
  type DesktopHostControlAuditEntry,
  type DesktopHostControlCommand,
  type DesktopHostControlResult,
  type DesktopHostControlStatus,
  type DesktopHostDrainState,
  type DesktopHostPresence,
  type DesktopHostRight,
  type DesktopHostSwarmSummary,
  type DesktopHostUpdateStatus,
  type DesktopRefusalCode
} from "@openagentsinc/shared/desktop-host.ts"
import {
  decodeRowFromSql,
  desktopControlCommandsTable,
  desktopGrantsTable
} from "../../db/index.ts"
import type { DesktopHostHubApi } from "../../DesktopHostHub.ts"

export const CONTROL_LOGS_MAX_BYTES = 64 * 1024

export type CoreDesktopHostHubMethods = Omit<
  DesktopHostHubApi,
  | "readWorkspaceTree"
  | "readWorkspaceFile"
  | "writeWorkspaceFile"
  | "readWorkspaceDiff"
  | "readWorkspaceGitStatus"
  | "runWorkspaceGitAction"
  | "generateWorkspaceGitText"
  | "captureWorkspaceCheckpoint"
  | "listWorkspaceCheckpoints"
  | "restoreWorkspaceCheckpoint"
  | "captureGitHandoff"
  | "applyGitHandoff"
  | "invokePreview"
  | "invokeConsultRead"
  | "proxyLocalModelsDaemon"
  | "registerPairedDaemonTunnel"
>

export interface HostDoc {
  readonly [key: string]: unknown
  readonly _id: string
  readonly _creationTime: number
  readonly accountId: string
  readonly hostId: string
  readonly label: string
  readonly hostname: string
  readonly platform: string
  readonly arch: string
  readonly generation: number
  readonly epoch: number
  readonly workspaceRoots: ReadonlyArray<string>
  readonly capabilities: ReadonlyArray<string>
  readonly lastSeenMs: number
  readonly updatedMs: number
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
}

export const clampText = (
  raw: string | undefined,
  maxBytes = NIP_TERM_MAX_OUTPUT_BYTES
): { readonly text: string; readonly truncated: boolean } => {
  const s = raw ?? ""
  if (Buffer.byteLength(s, "utf8") <= maxBytes) {
    return { text: s, truncated: false }
  }
  const buf = Buffer.from(s, "utf8").subarray(0, maxBytes)
  return { text: buf.toString("utf8"), truncated: true }
}

export const canonicalizeRights = (
  raw: ReadonlyArray<DesktopHostRight> | undefined
): ReadonlyArray<DesktopHostRight> => {
  const input = raw && raw.length > 0 ? raw : (["terminal"] as const)
  const order: ReadonlyArray<DesktopHostRight> = ["observe", "consult_read", "operate", "terminal"]
  const set = new Set<DesktopHostRight>(input)
  return order.filter((r) => set.has(r))
}

export const clampTtlMs = (ttlSeconds: number | undefined): number => {
  if (ttlSeconds === undefined || !Number.isFinite(ttlSeconds)) {
    return NIP_HOST_DEFAULT_GRANT_TTL_MS
  }
  const ms = Math.floor(ttlSeconds * 1000)
  return Math.max(1_000, Math.min(NIP_HOST_MAX_GRANT_TTL_MS, ms))
}

export const clampExecTimeoutMs = (timeoutMs: number | undefined): number => {
  if (timeoutMs === undefined || !Number.isFinite(timeoutMs)) {
    return NIP_TERM_DEFAULT_TIMEOUT_MS
  }
  return Math.max(1_000, Math.min(NIP_TERM_MAX_TIMEOUT_MS, Math.floor(timeoutMs)))
}

export const clampDetachedTimeoutMs = (timeoutMs: number | undefined): number | undefined => {
  if (timeoutMs === undefined || !Number.isFinite(timeoutMs) || timeoutMs < 0) {
    return undefined
  }
  return Math.min(24 * 60 * 60 * 1000, Math.floor(timeoutMs))
}

export const isDrainingControlAction = (action: DesktopHostControlAction): boolean =>
  action === "drain" ||
  action === "upgrade_now" ||
  action === "rollback" ||
  action === "restart_daemon"

export const normalizeRefusalCode = (raw: string | null | undefined): DesktopRefusalCode => {
  switch (raw) {
    case "forbidden":
    case "revoked":
    case "expired":
    case "stale_epoch":
    case "missing_right":
    case "outside_workspace":
    case "chats_read_disabled":
    case "offline":
    case "timeout":
    case "malformed":
    case "not_found":
    case "draining":
      return raw
    default:
      return "forbidden"
  }
}

export const validateGrantAdmission = (opts: {
  readonly hostEpoch: number
  readonly hostLastSeenMs: number
  readonly hostRoots: ReadonlyArray<string>
  readonly grant: DesktopGrantRecord | null
  readonly requestedEpoch: number | undefined
  readonly cwd: string
  readonly nowMs: number
  readonly requiredRight?: DesktopHostRight | undefined
  readonly skipWorkspaceRootCheck?: boolean | undefined
}):
  | { readonly ok: true }
  | {
      readonly ok: false
      readonly code: DesktopRefusalCode
      readonly status: number
      readonly message: string
    } => {
  const requiredRight: DesktopHostRight = opts.requiredRight ?? "terminal"
  if (!opts.grant) {
    return {
      ok: false,
      code: "forbidden",
      status: 403,
      message: "No matching NIP-HOST grant found for this desktop host."
    }
  }
  if (opts.grant.revokedAtMs !== null) {
    return { ok: false, code: "revoked", status: 403, message: "NIP-HOST grant has been revoked." }
  }
  if (opts.nowMs > opts.grant.expiresAtMs) {
    return { ok: false, code: "expired", status: 403, message: "NIP-HOST grant has expired." }
  }
  if (
    opts.grant.epoch !== opts.hostEpoch ||
    (opts.requestedEpoch !== undefined && opts.requestedEpoch !== opts.hostEpoch)
  ) {
    return {
      ok: false,
      code: "stale_epoch",
      status: 403,
      message: `Stale NIP-HOST epoch (host epoch ${opts.hostEpoch}, grant epoch ${opts.grant.epoch}).`
    }
  }
  if (!opts.grant.rights.includes(requiredRight)) {
    return {
      ok: false,
      code: "missing_right",
      status: 403,
      message: `NIP-HOST grant lacks required '${requiredRight}' right.`
    }
  }
  if (!opts.skipWorkspaceRootCheck) {
    const grantRoots =
      opts.grant.workspaceRoots.length > 0 ? opts.grant.workspaceRoots : opts.hostRoots
    const effectiveRoots = grantRoots.filter((r) => isPathWithinWorkspaceRoots(r, opts.hostRoots))
    if (effectiveRoots.length === 0 || !isPathWithinWorkspaceRoots(opts.cwd, effectiveRoots)) {
      return {
        ok: false,
        code: "outside_workspace",
        status: 403,
        message: `Working directory '${opts.cwd}' is outside admitted NIP-WS workspace roots.`
      }
    }
  }
  if (opts.nowMs - opts.hostLastSeenMs > NIP_REACH_PRESENCE_TTL_MS) {
    return {
      ok: false,
      code: "offline",
      status: 503,
      message: "Desktop host presence is stale / offline."
    }
  }
  return { ok: true }
}

export const decodeGrantDoc = (raw: Record<string, unknown>): DesktopGrantRecord => {
  const d = decodeRowFromSql<Record<string, unknown>>(desktopGrantsTable, raw)
  return {
    id: String(d["grantId"]),
    accountId: String(d["accountId"]),
    hostId: String(d["hostId"]),
    rights: Array.isArray(d["rights"]) ? (d["rights"] as ReadonlyArray<DesktopHostRight>) : [],
    workspaceRoots: Array.isArray(d["workspaceRoots"])
      ? (d["workspaceRoots"] as ReadonlyArray<string>)
      : [],
    epoch: Number(d["epoch"]),
    issuedAtMs: Number(d["issuedMs"]),
    expiresAtMs: Number(d["expiresMs"]),
    revokedAtMs:
      d["revokedMs"] === undefined || d["revokedMs"] === null ? null : Number(d["revokedMs"])
  }
}

export const decodeControlDoc = (raw: Record<string, unknown>) =>
  decodeRowFromSql<Record<string, unknown>>(desktopControlCommandsTable, raw)

export const docToControlCommand = (d: Record<string, unknown>): DesktopHostControlCommand => {
  let manifest: unknown = undefined
  if (typeof d["manifestJson"] === "string") {
    if (d["manifestIsString"] === true) {
      manifest = d["manifestJson"]
    } else {
      try {
        manifest = JSON.parse(d["manifestJson"])
      } catch {
        manifest = d["manifestJson"]
      }
    }
  }
  const reason = typeof d["reason"] === "string" ? d["reason"] : ""
  return {
    commandId: String(d["commandId"]),
    action: d["action"] as DesktopHostControlAction,
    actor: String(d["actor"]),
    ...(manifest !== undefined ? { manifest } : {}),
    ...(typeof d["manifestUrl"] === "string" ? { manifestUrl: d["manifestUrl"] } : {}),
    ...(typeof d["maxBytes"] === "number" ? { maxBytes: Number(d["maxBytes"]) } : {}),
    ...(typeof d["drainTimeoutMs"] === "number"
      ? { drainTimeoutMs: Number(d["drainTimeoutMs"]) }
      : {}),
    ...(reason.length > 0 ? { reason } : {})
  }
}

export const docToControlAudit = (d: Record<string, unknown>): DesktopHostControlAuditEntry => ({
  commandId: String(d["commandId"]),
  hostId: String(d["hostId"]),
  accountId: String(d["accountId"]),
  actor: String(d["actor"]),
  action: d["action"] as DesktopHostControlAction,
  reason: String(d["reason"] ?? ""),
  requestedAt: Number(d["requestedAt"]),
  status: d["status"] as DesktopHostControlStatus,
  ...(typeof d["dispatchedAt"] === "number" ? { dispatchedAt: Number(d["dispatchedAt"]) } : {}),
  ...(typeof d["completedAt"] === "number" ? { completedAt: Number(d["completedAt"]) } : {}),
  ...(typeof d["outcome"] === "string" ? { outcome: d["outcome"] } : {}),
  ...(typeof d["error"] === "string" ? { error: d["error"] } : {}),
  ...(typeof d["logs"] === "string" ? { logs: d["logs"] } : {}),
  ...(typeof d["auditTs"] === "number" ? { auditTs: Number(d["auditTs"]) } : {})
})

export const docToControlResult = (d: Record<string, unknown>): DesktopHostControlResult => ({
  ok: typeof d["ok"] === "boolean" ? d["ok"] : d["status"] === "completed",
  commandId: String(d["commandId"]),
  action: d["action"] as DesktopHostControlAction,
  ...(typeof d["outcome"] === "string" ? { outcome: d["outcome"] } : {}),
  ...(typeof d["daemonVersion"] === "string" ? { daemonVersion: d["daemonVersion"] } : {}),
  ...(typeof d["stagedVersion"] === "string" ? { stagedVersion: d["stagedVersion"] } : {}),
  ...(typeof d["drainState"] === "string"
    ? { drainState: d["drainState"] as DesktopHostDrainState }
    : {}),
  ...(typeof d["updateStatus"] === "string"
    ? { updateStatus: d["updateStatus"] as DesktopHostUpdateStatus }
    : {}),
  ...(typeof d["lastCrashSummary"] === "string"
    ? { lastCrashSummary: d["lastCrashSummary"] }
    : {}),
  ...(typeof d["logs"] === "string" ? { logs: d["logs"] } : {}),
  ...(typeof d["error"] === "string" ? { error: d["error"] } : {}),
  ...(typeof d["auditTs"] === "number" ? { auditTs: Number(d["auditTs"]) } : {})
})

export const hostDocToPresence = (
  h: HostDoc,
  nowMs: number,
  activeGrants: ReadonlyArray<DesktopGrantRecord>
): DesktopHostPresence => ({
  id: h.hostId,
  accountId: h.accountId,
  label: h.label,
  hostname: h.hostname,
  platform: h.platform,
  arch: h.arch,
  generation: h.generation,
  epoch: h.epoch,
  workspaceRoots: [...h.workspaceRoots],
  capabilities: [...h.capabilities],
  online: nowMs - h.lastSeenMs <= NIP_REACH_PRESENCE_TTL_MS,
  lastSeenMs: h.lastSeenMs,
  updatedAtMs: h.updatedMs,
  activeGrants,
  ...(h.daemonVersion !== undefined ? { daemonVersion: h.daemonVersion } : {}),
  ...(h.workerVersion !== undefined ? { workerVersion: h.workerVersion } : {}),
  ...(h.stagedVersion !== undefined ? { stagedVersion: h.stagedVersion } : {}),
  ...(h.drainState !== undefined ? { drainState: h.drainState } : {}),
  ...(h.diskFreeGb !== undefined ? { diskFreeGb: h.diskFreeGb } : {}),
  ...(h.uptimeMs !== undefined ? { uptimeMs: h.uptimeMs } : {}),
  ...(h.lastCrashSummary !== undefined ? { lastCrashSummary: h.lastCrashSummary } : {}),
  ...(h.updateStatus !== undefined ? { updateStatus: h.updateStatus } : {}),
  ...(h.activeRuns !== undefined ? { activeRuns: h.activeRuns } : {}),
  ...(h.maxRuns !== undefined ? { maxRuns: h.maxRuns } : {}),
  ...(h.swarmSummary !== undefined ? { swarmSummary: h.swarmSummary } : {})
})
