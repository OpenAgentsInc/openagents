/**
 * Isomorphic `(pid, pgid, startTimeToken)` Process-Identity Schemas, Parsers & Verifier (`#15044`).
 *
 * Pure zero-Node-import core so `@openagentsinc/shared` browser boundary checks remain 100% clean.
 * Node/Bun live OS kernel probes (`proc_pidinfo`, `/proc/<pid>/stat`, `/bin/ps`, file persistence)
 * live in `@openagentsinc/shared/node/processIdentity.ts`.
 */

export interface ProcessIdentity {
  readonly pid: number
  readonly pgid: number
  /** Kernel start-time token (`darwin-tv:<sec>:<usec>`, `darwin-sec:<sec>`, `linux-ticks:<u64>`, or `pid-only:<pid>`). */
  readonly startTimeToken: string
  /** Coarse start epoch seconds when available (Darwin `pbi_start_tvsec` / `ps lstart`). */
  readonly startTimeSec?: number | undefined
  /** Linux `/proc/<pid>/stat` field-22 clock ticks since boot when available. */
  readonly startTimeTicks?: string | undefined
  readonly capturedAtMs: number
}

export type ProcessPlatform = string

export interface ProcessIdentityProbeDeps {
  readonly platform?: ProcessPlatform | undefined
  readonly selfPid?: number | undefined
  readonly selfPpid?: number | undefined
  readonly nowMs?: (() => number) | undefined
  readonly readFileSync?: ((filePath: string) => string) | undefined
  readonly execFileSync?:
    | ((
        file: string,
        args: ReadonlyArray<string>,
        options: {
          readonly timeout: number
          readonly env: Record<string, string | undefined>
        }
      ) => string)
    | undefined
  readonly kill?: ((pid: number, signal: NodeJS.Signals | number) => void) | undefined
  /** Optional override for live identity lookup in unit / simulated PID-reuse tests. */
  readonly probeIdentity?: ((pid: number) => ProcessIdentity | undefined) | undefined
  /** Optional override returning start epoch seconds of active members in process group `pgid`. */
  readonly listGroupMemberStartSecs?: ((pgid: number) => ReadonlyArray<number>) | undefined
}

export type VerifiedSignalReason =
  | "verified"
  | "orphan_group_members"
  | "invalid_pid"
  | "not_running"
  | "pid_reused"
  | "permission_denied"

export interface VerifiedSignalResult {
  readonly sent: boolean
  readonly target: "process" | "process_group"
  readonly pid: number
  readonly pgid: number
  readonly signal: NodeJS.Signals | number
  readonly reason: VerifiedSignalReason
  readonly expectedStartTimeToken: string
  readonly liveStartTimeToken?: string | undefined
}

export interface PersistedProcessIdentityRecord extends ProcessIdentity {
  readonly executablePath?: string | undefined
}

/**
 * Parse Linux `/proc/<pid>/stat` content safely even when `(comm)` contains spaces or `)`.
 */
export function parseLinuxProcStatIdentity(
  rawStat: string,
  expectedPid: number,
  capturedAtMs: number
): ProcessIdentity | undefined {
  const closeParen = rawStat.lastIndexOf(")")
  if (closeParen <= 0) return undefined
  const pidPart = rawStat.slice(0, rawStat.indexOf("(")).trim()
  const parsedPid = Number.parseInt(pidPart, 10)
  if (!Number.isInteger(parsedPid) || parsedPid !== expectedPid) return undefined

  const after = rawStat
    .slice(closeParen + 1)
    .trim()
    .split(/\s+/)
  // Field 3 = after[0] (state), Field 5 = after[2] (pgrp), Field 22 = after[19] (starttime)
  if (after.length < 20) return undefined
  const state = after[0] ?? ""
  if (state === "Z" || state === "X" || state === "x") {
    return undefined
  }
  const pgid = Number.parseInt(after[2] ?? "", 10)
  const ticks = after[19] ?? ""
  if (!Number.isInteger(pgid) || pgid < 0 || !/^\d+$/.test(ticks)) {
    return undefined
  }
  return {
    pid: expectedPid,
    pgid: pgid > 0 ? pgid : expectedPid,
    startTimeToken: `linux-ticks:${ticks}`,
    startTimeTicks: ticks,
    capturedAtMs
  }
}

/**
 * Parse `LC_ALL=C TZ=UTC ps -o pid=,pgid=,stat=,lstart= -p <pid>` output line.
 */
export function parsePosixPsIdentityLine(
  rawLine: string,
  expectedPid: number,
  capturedAtMs: number
): ProcessIdentity | undefined {
  const trimmed = rawLine.trim()
  if (trimmed.length === 0) return undefined
  const tokens = trimmed.split(/\s+/)
  // Format: <pid> <pgid> <stat> <Dow> <Mon> <DD> <HH:MM:SS> <YYYY>
  if (tokens.length < 8) return undefined
  const pid = Number.parseInt(tokens[0] ?? "", 10)
  const pgid = Number.parseInt(tokens[1] ?? "", 10)
  const stat = tokens[2] ?? ""
  if (pid !== expectedPid || !Number.isInteger(pgid) || pgid < 0) return undefined
  if (stat.startsWith("Z")) return undefined

  const lstartText = tokens.slice(3, 8).join(" ")
  const parsedMs = Date.parse(`${lstartText} UTC`)
  if (Number.isFinite(parsedMs)) {
    const startSec = Math.floor(parsedMs / 1000)
    return {
      pid: expectedPid,
      pgid: pgid > 0 ? pgid : expectedPid,
      startTimeToken: `darwin-sec:${startSec}`,
      startTimeSec: startSec,
      capturedAtMs
    }
  }
  return {
    pid: expectedPid,
    pgid: pgid > 0 ? pgid : expectedPid,
    startTimeToken: `ps-lstart:${lstartText}`,
    capturedAtMs
  }
}

/**
 * Compare a recorded spawn `ProcessIdentity` against a freshly probed live `ProcessIdentity`.
 */
export function doesProcessIdentityMatch(
  expected: ProcessIdentity,
  live: ProcessIdentity
): boolean {
  if (expected.pid !== live.pid) return false

  if (expected.startTimeTicks !== undefined && live.startTimeTicks !== undefined) {
    return expected.startTimeTicks === live.startTimeTicks
  }

  if (expected.startTimeToken === live.startTimeToken) {
    return true
  }

  const bothHighResDarwin =
    expected.startTimeToken.startsWith("darwin-tv:") && live.startTimeToken.startsWith("darwin-tv:")
  if (bothHighResDarwin) {
    return false
  }
  if (expected.startTimeSec !== undefined && live.startTimeSec !== undefined) {
    return expected.startTimeSec === live.startTimeSec
  }

  return false
}

export function decodePersistedProcessIdentityJson(
  rawJson: string
): PersistedProcessIdentityRecord | undefined {
  try {
    const trimmed = rawJson.trim()
    if (!trimmed) return undefined
    const parsed = JSON.parse(trimmed) as Record<string, unknown>
    const pid = parsed["pid"]
    const pgid = parsed["pgid"]
    const startTimeToken = parsed["startTimeToken"]
    const capturedAtMs = parsed["capturedAtMs"]
    if (
      typeof pid !== "number" ||
      !Number.isInteger(pid) ||
      pid <= 1 ||
      typeof pgid !== "number" ||
      !Number.isInteger(pgid) ||
      pgid <= 0 ||
      typeof startTimeToken !== "string" ||
      startTimeToken.length === 0 ||
      typeof capturedAtMs !== "number"
    ) {
      return undefined
    }
    return {
      pid,
      pgid,
      startTimeToken,
      ...(typeof parsed["startTimeSec"] === "number"
        ? { startTimeSec: parsed["startTimeSec"] }
        : {}),
      ...(typeof parsed["startTimeTicks"] === "string"
        ? { startTimeTicks: parsed["startTimeTicks"] }
        : {}),
      capturedAtMs,
      ...(typeof parsed["executablePath"] === "string"
        ? { executablePath: parsed["executablePath"] }
        : {})
    }
  } catch {
    return undefined
  }
}
