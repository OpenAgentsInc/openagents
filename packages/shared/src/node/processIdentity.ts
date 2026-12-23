/**
 * Node/Bun OS Kernel `(pid, pgid, startTimeToken)` Probe & Verified Signal Guard (`#15044`).
 */
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import {
  decodePersistedProcessIdentityJson,
  doesProcessIdentityMatch,
  parseLinuxProcStatIdentity,
  parsePosixPsIdentityLine,
  type PersistedProcessIdentityRecord,
  type ProcessIdentity,
  type ProcessIdentityProbeDeps,
  type VerifiedSignalReason,
  type VerifiedSignalResult
} from "../processIdentity.ts"

export {
  decodePersistedProcessIdentityJson,
  doesProcessIdentityMatch,
  parseLinuxProcStatIdentity,
  parsePosixPsIdentityLine,
  type PersistedProcessIdentityRecord,
  type ProcessIdentity,
  type ProcessIdentityProbeDeps,
  type VerifiedSignalReason,
  type VerifiedSignalResult
}

interface DarwinBsdInfoFfi {
  readonly query: (
    pid: number
  ) =>
    | {
        readonly status: number
        readonly pgid: number
        readonly startSec: bigint
        readonly startUsec: bigint
      }
    | undefined
}

const PROC_PIDTBSDINFO = 3
const PROC_BSDINFO_BYTES = 136
const DARWIN_SZOMB = 5

let cachedDarwinFfi: DarwinBsdInfoFfi | null | undefined

function getDarwinBsdInfoFfi(): DarwinBsdInfoFfi | null {
  if (cachedDarwinFfi !== undefined) return cachedDarwinFfi
  if (process.platform !== "darwin" || typeof (globalThis as { Bun?: unknown }).Bun === "undefined") {
    cachedDarwinFfi = null
    return null
  }
  try {
    const req = createRequire(import.meta.url)
    const ffi = req("bun:ffi") as {
      dlopen: (
        libPath: string,
        symbols: Record<string, { args: ReadonlyArray<string>; returns: string }>
      ) => {
        symbols: {
          proc_pidinfo: (
            pid: number,
            flavor: number,
            arg: bigint,
            buffer: number,
            buffersize: number
          ) => number
        }
      }
      ptr: (view: Uint8Array) => number
    }
    const lib = ffi.dlopen("/usr/lib/libSystem.B.dylib", {
      proc_pidinfo: {
        args: ["i32", "i32", "u64", "ptr", "i32"],
        returns: "i32"
      }
    })
    const scratch = new Uint8Array(PROC_BSDINFO_BYTES)
    const view = new DataView(scratch.buffer)
    cachedDarwinFfi = {
      query: (pid: number) => {
        scratch.fill(0)
        const rc = lib.symbols.proc_pidinfo(
          pid,
          PROC_PIDTBSDINFO,
          0n,
          ffi.ptr(scratch),
          PROC_BSDINFO_BYTES
        )
        if (rc < PROC_BSDINFO_BYTES) return undefined
        const status = view.getUint32(8, true)
        const pgid = view.getUint32(100, true)
        const startSec = view.getBigUint64(120, true)
        const startUsec = view.getBigUint64(128, true)
        return { status, pgid, startSec, startUsec }
      }
    }
    return cachedDarwinFfi
  } catch {
    cachedDarwinFfi = null
    return null
  }
}

function defaultExecPs(
  file: string,
  args: ReadonlyArray<string>,
  options: { readonly timeout: number; readonly env: Record<string, string | undefined> }
): string {
  return execFileSync(file, [...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout: options.timeout,
    env: options.env as NodeJS.ProcessEnv
  })
}

/**
 * Capture the kernel `(pid, pgid, startTimeToken)` identity for a live OS process.
 * Returns `undefined` when `pid <= 1`, the process has already exited, or is a zombie.
 */
export function captureProcessIdentity(
  pid: number,
  deps: ProcessIdentityProbeDeps = {}
): ProcessIdentity | undefined {
  if (!Number.isInteger(pid) || pid <= 1) return undefined
  if (deps.probeIdentity) {
    return deps.probeIdentity(pid)
  }

  const platform = deps.platform ?? process.platform
  const capturedAtMs = deps.nowMs ? deps.nowMs() : Date.now()

  if (platform === "linux") {
    const readFn = deps.readFileSync ?? ((p: string) => fs.readFileSync(p, "utf8"))
    try {
      const rawStat = readFn(`/proc/${pid}/stat`)
      return parseLinuxProcStatIdentity(rawStat, pid, capturedAtMs)
    } catch {
      return undefined
    }
  }

  if (platform === "darwin") {
    const hasCustomExec = deps.execFileSync !== undefined
    if (!hasCustomExec) {
      const ffi = getDarwinBsdInfoFfi()
      if (ffi) {
        const info = ffi.query(pid)
        if (!info || info.status === DARWIN_SZOMB) return undefined
        const resolvedPgid = info.pgid > 0 ? info.pgid : pid
        return {
          pid,
          pgid: resolvedPgid,
          startTimeToken: `darwin-tv:${info.startSec.toString()}:${info.startUsec.toString()}`,
          startTimeSec: Number(info.startSec),
          capturedAtMs
        }
      }
    }

    const execFn = deps.execFileSync ?? defaultExecPs
    const psBin = fs.existsSync("/bin/ps") ? "/bin/ps" : "ps"
    try {
      const stdout = execFn(psBin, ["-o", "pid=,pgid=,stat=,lstart=", "-p", String(pid)], {
        timeout: 1_500,
        env: { ...process.env, LC_ALL: "C", TZ: "UTC" }
      })
      const firstLine = stdout.split(/\r?\n/).find((l) => l.trim().length > 0) ?? ""
      return parsePosixPsIdentityLine(firstLine, pid, capturedAtMs)
    } catch {
      return undefined
    }
  }

  const killFn =
    deps.kill ??
    ((targetPid: number, sig: NodeJS.Signals | number) => process.kill(targetPid, sig))
  try {
    killFn(pid, 0)
    return {
      pid,
      pgid: pid,
      startTimeToken: `pid-only:${pid}`,
      capturedAtMs
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code
    if (code === "EPERM") {
      return {
        pid,
        pgid: pid,
        startTimeToken: `pid-only:${pid}`,
        capturedAtMs
      }
    }
    return undefined
  }
}

export function isVerifiedProcessAlive(
  expected: ProcessIdentity,
  deps: ProcessIdentityProbeDeps = {}
): boolean {
  const live = captureProcessIdentity(expected.pid, deps)
  if (!live) return false
  return doesProcessIdentityMatch(expected, live)
}

function probeRawSignalZero(
  targetPid: number,
  killFn: (pid: number, signal: NodeJS.Signals | number) => void
): "alive" | "eperm" | "esrch" {
  try {
    killFn(targetPid, 0)
    return "alive"
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code
    return code === "EPERM" ? "eperm" : "esrch"
  }
}

function defaultListGroupMemberStartSecs(
  pgid: number,
  deps: ProcessIdentityProbeDeps
): ReadonlyArray<number> {
  if (deps.listGroupMemberStartSecs) {
    return deps.listGroupMemberStartSecs(pgid)
  }
  const platform = deps.platform ?? process.platform
  if (platform !== "darwin") return []
  const execFn = deps.execFileSync ?? defaultExecPs
  const psBin = fs.existsSync("/bin/ps") ? "/bin/ps" : "ps"
  try {
    const stdout = execFn(psBin, ["-o", "pid=,pgid=,stat=,lstart=", "-g", String(pgid)], {
      timeout: 1_500,
      env: { ...process.env, LC_ALL: "C", TZ: "UTC" }
    })
    const secs: Array<number> = []
    for (const line of stdout.split(/\r?\n/)) {
      const tokens = line.trim().split(/\s+/)
      if (tokens.length < 8) continue
      const rowPgid = Number.parseInt(tokens[1] ?? "", 10)
      const stat = tokens[2] ?? ""
      if (rowPgid !== pgid || stat.startsWith("Z")) continue
      const parsedMs = Date.parse(`${tokens.slice(3, 8).join(" ")} UTC`)
      if (Number.isFinite(parsedMs)) {
        secs.push(Math.floor(parsedMs / 1000))
      }
    }
    return secs
  } catch {
    return []
  }
}

export function killVerifiedProcess(
  identity: ProcessIdentity,
  signal: NodeJS.Signals | number,
  deps: ProcessIdentityProbeDeps = {}
): VerifiedSignalResult {
  const selfPid = deps.selfPid ?? process.pid
  const selfPpid = deps.selfPpid ?? process.ppid
  if (
    !Number.isInteger(identity.pid) ||
    identity.pid <= 1 ||
    identity.pid === selfPid ||
    identity.pid === selfPpid
  ) {
    return {
      sent: false,
      target: "process",
      pid: identity.pid,
      pgid: identity.pgid,
      signal,
      reason: "invalid_pid",
      expectedStartTimeToken: identity.startTimeToken
    }
  }

  const live = captureProcessIdentity(identity.pid, deps)
  if (!live) {
    return {
      sent: false,
      target: "process",
      pid: identity.pid,
      pgid: identity.pgid,
      signal,
      reason: "not_running",
      expectedStartTimeToken: identity.startTimeToken
    }
  }

  if (!doesProcessIdentityMatch(identity, live)) {
    return {
      sent: false,
      target: "process",
      pid: identity.pid,
      pgid: identity.pgid,
      signal,
      reason: "pid_reused",
      expectedStartTimeToken: identity.startTimeToken,
      liveStartTimeToken: live.startTimeToken
    }
  }

  const killFn =
    deps.kill ??
    ((targetPid: number, sig: NodeJS.Signals | number) => process.kill(targetPid, sig))
  try {
    killFn(identity.pid, signal)
    return {
      sent: true,
      target: "process",
      pid: identity.pid,
      pgid: identity.pgid,
      signal,
      reason: "verified",
      expectedStartTimeToken: identity.startTimeToken,
      liveStartTimeToken: live.startTimeToken
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code
    return {
      sent: false,
      target: "process",
      pid: identity.pid,
      pgid: identity.pgid,
      signal,
      reason: code === "EPERM" ? "permission_denied" : "not_running",
      expectedStartTimeToken: identity.startTimeToken,
      liveStartTimeToken: live.startTimeToken
    }
  }
}

export function killVerifiedProcessGroup(
  identity: ProcessIdentity,
  signal: NodeJS.Signals | number,
  deps: ProcessIdentityProbeDeps & {
    readonly maxMemberStartSec?: number | undefined
  } = {}
): VerifiedSignalResult {
  const platform = deps.platform ?? process.platform
  if (platform === "win32") {
    return killVerifiedProcess(identity, signal, deps)
  }

  const selfPid = deps.selfPid ?? process.pid
  const selfPpid = deps.selfPpid ?? process.ppid
  const pgid = identity.pgid
  if (!Number.isInteger(pgid) || pgid <= 1 || pgid === selfPid || pgid === selfPpid) {
    if (
      Number.isInteger(identity.pid) &&
      identity.pid > 1 &&
      identity.pid !== pgid &&
      identity.pid !== selfPid &&
      identity.pid !== selfPpid
    ) {
      return killVerifiedProcess(identity, signal, deps)
    }
    return {
      sent: false,
      target: "process_group",
      pid: identity.pid,
      pgid,
      signal,
      reason: "invalid_pid",
      expectedStartTimeToken: identity.startTimeToken
    }
  }

  const killFn =
    deps.kill ??
    ((targetPid: number, sig: NodeJS.Signals | number) => process.kill(targetPid, sig))

  if (identity.pid === pgid) {
    const liveLeader = captureProcessIdentity(pgid, deps)
    if (liveLeader) {
      if (!doesProcessIdentityMatch(identity, liveLeader)) {
        return {
          sent: false,
          target: "process_group",
          pid: identity.pid,
          pgid,
          signal,
          reason: "pid_reused",
          expectedStartTimeToken: identity.startTimeToken,
          liveStartTimeToken: liveLeader.startTimeToken
        }
      }
      try {
        killFn(-pgid, signal)
        return {
          sent: true,
          target: "process_group",
          pid: identity.pid,
          pgid,
          signal,
          reason: "verified",
          expectedStartTimeToken: identity.startTimeToken,
          liveStartTimeToken: liveLeader.startTimeToken
        }
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | undefined)?.code
        return {
          sent: false,
          target: "process_group",
          pid: identity.pid,
          pgid,
          signal,
          reason: code === "EPERM" ? "permission_denied" : "not_running",
          expectedStartTimeToken: identity.startTimeToken,
          liveStartTimeToken: liveLeader.startTimeToken
        }
      }
    }

    const groupProbe = probeRawSignalZero(-pgid, killFn)
    if (groupProbe === "esrch") {
      return {
        sent: false,
        target: "process_group",
        pid: identity.pid,
        pgid,
        signal,
        reason: "not_running",
        expectedStartTimeToken: identity.startTimeToken
      }
    }
    if (groupProbe === "eperm") {
      return {
        sent: false,
        target: "process_group",
        pid: identity.pid,
        pgid,
        signal,
        reason: "permission_denied",
        expectedStartTimeToken: identity.startTimeToken
      }
    }

    if (deps.maxMemberStartSec !== undefined) {
      const memberSecs = defaultListGroupMemberStartSecs(pgid, deps)
      if (memberSecs.length > 0 && memberSecs.every((sec) => sec > deps.maxMemberStartSec!)) {
        return {
          sent: false,
          target: "process_group",
          pid: identity.pid,
          pgid,
          signal,
          reason: "pid_reused",
          expectedStartTimeToken: identity.startTimeToken,
          liveStartTimeToken: `group-min-sec:${Math.min(...memberSecs)}`
        }
      }
    }

    try {
      killFn(-pgid, signal)
      return {
        sent: true,
        target: "process_group",
        pid: identity.pid,
        pgid,
        signal,
        reason: "orphan_group_members",
        expectedStartTimeToken: identity.startTimeToken
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code
      return {
        sent: false,
        target: "process_group",
        pid: identity.pid,
        pgid,
        signal,
        reason: code === "EPERM" ? "permission_denied" : "not_running",
        expectedStartTimeToken: identity.startTimeToken
      }
    }
  }

  const liveMember = captureProcessIdentity(identity.pid, deps)
  if (!liveMember) {
    return {
      sent: false,
      target: "process_group",
      pid: identity.pid,
      pgid,
      signal,
      reason: "not_running",
      expectedStartTimeToken: identity.startTimeToken
    }
  }
  if (!doesProcessIdentityMatch(identity, liveMember) || liveMember.pgid !== pgid) {
    return {
      sent: false,
      target: "process_group",
      pid: identity.pid,
      pgid,
      signal,
      reason: "pid_reused",
      expectedStartTimeToken: identity.startTimeToken,
      liveStartTimeToken: liveMember.startTimeToken
    }
  }
  try {
    killFn(-pgid, signal)
    return {
      sent: true,
      target: "process_group",
      pid: identity.pid,
      pgid,
      signal,
      reason: "verified",
      expectedStartTimeToken: identity.startTimeToken,
      liveStartTimeToken: liveMember.startTimeToken
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code
    return {
      sent: false,
      target: "process_group",
      pid: identity.pid,
      pgid,
      signal,
      reason: code === "EPERM" ? "permission_denied" : "not_running",
      expectedStartTimeToken: identity.startTimeToken,
      liveStartTimeToken: liveMember.startTimeToken
    }
  }
}

export function writeProcessIdentityFileSync(
  identityFilePath: string,
  record: PersistedProcessIdentityRecord
): void {
  fs.mkdirSync(path.dirname(identityFilePath), { recursive: true, mode: 0o700 })
  const tmpPath = `${identityFilePath}.${process.pid}.tmp`
  fs.writeFileSync(tmpPath, `${JSON.stringify(record)}\n`, { encoding: "utf8", mode: 0o600 })
  fs.renameSync(tmpPath, identityFilePath)
}

export function readProcessIdentityFileSync(
  identityFilePath: string
): PersistedProcessIdentityRecord | undefined {
  try {
    return decodePersistedProcessIdentityJson(fs.readFileSync(identityFilePath, "utf8"))
  } catch {
    return undefined
  }
}
