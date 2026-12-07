import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import fs from "node:fs"
import process from "node:process"

export interface ProcessIdentity {
  readonly pid: number
  readonly ppid: number
  readonly platform: NodeJS.Platform
  /** Deterministic non-zero 32-bit signed integer hash (`hs_auth_verify_process_signal`). */
  readonly startHash: number
  /** 64-char hex SHA-256 token over `(platform, pid, ppid, startFingerprint)`. */
  readonly startToken: string
  readonly startFingerprint: string
  readonly executablePath?: string | undefined
  readonly capturedAtMs: number
}

export interface ProcessProbeSnapshot {
  readonly ppid: number
  readonly startFingerprint: string
  readonly state?: string | undefined
  readonly executablePath?: string | undefined
}

export interface ProcessIdentityProbeOptions {
  readonly platform?: NodeJS.Platform | undefined
  /** Optional deterministic probe override for cross-platform & PID-reuse tests. */
  readonly probeSnapshot?: ((pid: number) => ProcessProbeSnapshot | null) | undefined
  readonly readProcStat?: ((pid: number) => string | null) | undefined
  readonly readProcExe?: ((pid: number) => string | undefined) | undefined
  readonly runMacPs?: ((pid: number) => string | null) | undefined
  readonly nowMs?: number | undefined
}

export type SignalVerifiedProcessResult =
  | {
      readonly signalled: true
      readonly pid: number
      readonly signal: NodeJS.Signals | number
    }
  | {
      readonly signalled: false
      readonly reason: "pid_reused_or_exited" | "invalid_pid"
    }

/**
 * Exact TypeScript mirror of `hs_auth_verify_process_signal` in
 * `runtime/agent/host-safety-policy.coax` (`#authority`, 0 surviving mutants).
 */
export const verifyProcessSignalPolicy = (
  expectedPid: number,
  actualPid: number,
  expectedStartHash: number,
  actualStartHash: number
): boolean => {
  if (!Number.isInteger(expectedPid) || expectedPid <= 1) {
    return false
  }
  if (expectedPid !== actualPid) {
    return false
  }
  if (!Number.isInteger(expectedStartHash) || expectedStartHash === 0) {
    return false
  }
  return expectedStartHash === actualStartHash
}

export const deriveProcessStartIdentity = (input: {
  readonly platform: NodeJS.Platform
  readonly pid: number
  readonly ppid: number
  readonly startFingerprint: string
}): { readonly startToken: string; readonly startHash: number } => {
  const digest = createHash("sha256")
    .update(`${input.platform}:${input.pid}:${input.ppid}:${input.startFingerprint}`, "utf8")
    .digest()
  const rawInt = digest.readInt32BE(0)
  const startHash = rawInt === 0 ? 1 : rawInt
  return {
    startToken: digest.toString("hex"),
    startHash
  }
}

/**
 * Parses Linux `/proc/<pid>/stat` (field 4 `ppid`, field 22 `starttime` clock ticks since boot).
 * Rejects zombie (`Z`) processes because they hold no resources and cannot handle signals.
 */
export const parseLinuxProcStat = (rawStat: string): ProcessProbeSnapshot | null => {
  const closeParen = rawStat.lastIndexOf(")")
  if (closeParen <= 0 || closeParen + 2 >= rawStat.length) {
    return null
  }
  const pidPart = rawStat.slice(0, rawStat.indexOf("(")).trim()
  if (!/^\d+$/.test(pidPart)) {
    return null
  }
  const fields = rawStat
    .slice(closeParen + 2)
    .trim()
    .split(/\s+/)
  const state = fields[0]
  const ppidRaw = fields[1]
  // Field 22 in proc(5) is index 19 after `(comm) ` ( since field 3 `state` is index 0 ).
  const startTimeTicks = fields[19]
  if (!state || state === "Z" || !ppidRaw || !/^\d+$/.test(ppidRaw) || !startTimeTicks || !/^\d+$/.test(startTimeTicks)) {
    return null
  }
  const ppid = Number(ppidRaw)
  if (!Number.isSafeInteger(ppid) || ppid < 0) {
    return null
  }
  return {
    ppid,
    state,
    startFingerprint: `linux-starttime:${startTimeTicks}:ppid:${ppid}`
  }
}

/**
 * Parses macOS `ps -p <pid> -o ppid=,lstart=,comm=` output line.
 * Example: `  1234 Sun Dec  7 00:10:00 2026 /usr/bin/true`
 */
export const parseMacPsIdentityLine = (rawOutput: string): ProcessProbeSnapshot | null => {
  const line = rawOutput
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0)
  if (!line) {
    return null
  }
  const match =
    /^(\d+)\s+([A-Za-z]{3}\s+[A-Za-z]{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.+)$/.exec(
      line
    )
  if (!match?.[1] || !match[2] || !match[3]) {
    return null
  }
  const ppid = Number(match[1])
  if (!Number.isSafeInteger(ppid) || ppid < 0) {
    return null
  }
  const lstart = match[2].replace(/\s+/g, " ").trim()
  const comm = match[3].trim()
  return {
    ppid,
    startFingerprint: `darwin-lstart:${lstart}:ppid:${ppid}:comm:${comm}`,
    ...(comm.startsWith("/") ? { executablePath: comm } : {})
  }
}

const probeLinuxProcess = (
  pid: number,
  opts?: ProcessIdentityProbeOptions
): ProcessProbeSnapshot | null => {
  let rawStat: string | null = null
  if (opts?.readProcStat) {
    rawStat = opts.readProcStat(pid)
  } else {
    try {
      rawStat = fs.readFileSync(`/proc/${pid}/stat`, "utf8")
    } catch {
      return null
    }
  }
  if (!rawStat) return null
  const parsed = parseLinuxProcStat(rawStat)
  if (!parsed) return null

  let exePath: string | undefined
  if (opts?.readProcExe) {
    exePath = opts.readProcExe(pid)
  } else {
    try {
      exePath = fs.readlinkSync(`/proc/${pid}/exe`)
    } catch {
      exePath = undefined
    }
  }
  return {
    ...parsed,
    ...(exePath ? { executablePath: exePath } : {})
  }
}

const probeMacProcess = (
  pid: number,
  opts?: ProcessIdentityProbeOptions
): ProcessProbeSnapshot | null => {
  let rawPs: string | null = null
  if (opts?.runMacPs) {
    rawPs = opts.runMacPs(pid)
  } else {
    try {
      rawPs = execFileSync("ps", ["-p", String(pid), "-o", "ppid=,lstart=,comm="], {
        encoding: "utf8",
        timeout: 2_500,
        stdio: ["ignore", "pipe", "ignore"]
      })
    } catch {
      return null
    }
  }
  if (!rawPs) return null
  return parseMacPsIdentityLine(rawPs)
}

/**
 * Captures unforgeable OS process start identity on spawn so recycled PIDs
 * cannot be killed by stale handles. Returns `null` if `pid <= 1` or exited.
 */
export const captureProcessIdentity = (
  pid: number,
  opts?: ProcessIdentityProbeOptions
): ProcessIdentity | null => {
  if (!Number.isInteger(pid) || pid <= 1) {
    return null
  }
  const platform = opts?.platform ?? process.platform
  const snapshot = opts?.probeSnapshot
    ? opts.probeSnapshot(pid)
    : platform === "linux"
      ? probeLinuxProcess(pid, opts)
      : platform === "darwin"
        ? probeMacProcess(pid, opts)
        : null

  if (!snapshot || !snapshot.startFingerprint) {
    return null
  }

  const { startToken, startHash } = deriveProcessStartIdentity({
    platform,
    pid,
    ppid: snapshot.ppid,
    startFingerprint: snapshot.startFingerprint
  })

  return {
    pid,
    ppid: snapshot.ppid,
    platform,
    startHash,
    startToken,
    startFingerprint: snapshot.startFingerprint,
    ...(snapshot.executablePath ? { executablePath: snapshot.executablePath } : {}),
    capturedAtMs: opts?.nowMs ?? Date.now()
  }
}

/**
 * Re-probes live `(pid, startToken, startHash)` immediately before signalling.
 * Refuses to signal if `pid <= 1`, the process has exited, or the OS recycled
 * `pid` to a new process (`actual.startToken !== identity.startToken`).
 */
export const signalVerifiedProcess = (
  identity: ProcessIdentity,
  signal: NodeJS.Signals | number = "SIGTERM",
  opts?: ProcessIdentityProbeOptions & {
    readonly killFn?: ((pid: number, signal: NodeJS.Signals | number) => boolean) | undefined
  }
): SignalVerifiedProcessResult => {
  if (
    !Number.isInteger(identity.pid) ||
    identity.pid <= 1 ||
    !identity.startToken ||
    identity.startHash === 0
  ) {
    return { signalled: false, reason: "invalid_pid" }
  }

  const actual = captureProcessIdentity(identity.pid, {
    ...opts,
    platform: opts?.platform ?? identity.platform
  })
  if (!actual) {
    return { signalled: false, reason: "pid_reused_or_exited" }
  }

  const verifiedByAuthority = verifyProcessSignalPolicy(
    identity.pid,
    actual.pid,
    identity.startHash,
    actual.startHash
  )
  if (!verifiedByAuthority || actual.startToken !== identity.startToken) {
    return { signalled: false, reason: "pid_reused_or_exited" }
  }

  const killImpl = opts?.killFn ?? process.kill.bind(process)
  try {
    killImpl(identity.pid, signal)
    return { signalled: true, pid: identity.pid, signal }
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ESRCH") {
      return { signalled: false, reason: "pid_reused_or_exited" }
    }
    throw err
  }
}
