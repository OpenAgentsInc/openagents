/**
 * Persistent session-scoped Host PTY Manager for:
 *   - Cloud Run Sandbox Bridge (`src/sandbox/bridge-server.ts`)
 *   - Local Dev Server (`src/server/TerminalService.ts`)
 *   - Standalone integration tests
 *
 * IMPORTANT: Zero `effect` or `@effect/ui` imports so `Dockerfile.sandbox`
 * runs this natively under `node --experimental-strip-types`.
 *
 * Spawns real POSIX PTYs via zero-dep stdlib Python 3 (`pty.openpty()` +
 * `termios.TIOCSWINSZ` + `SIGWINCH` + process-group `SIGTERM`/`SIGKILL` teardown),
 * working identically on Linux (Cloud Run Debian) and macOS with zero native addon ABI breakage.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { randomBytes } from "node:crypto"
import { accessSync, constants as fsConstants } from "node:fs"
import fs from "node:fs/promises"
import type http from "node:http"
import path from "node:path"
import {
  clampPtyDimensions,
  isValidTerminalId,
  PTY_DEFAULT_IDLE_TIMEOUT_MS,
  PTY_MAX_INPUT_BYTES,
  PTY_MAX_PER_SESSION,
  PTY_MAX_SCROLLBACK_BYTES,
  PTY_MAX_SCROLLBACK_LINES,
  PtyScrollbackBuffer,
  sanitizeTerminalLabel,
  type PtyErrorCode,
  type PtyPlane,
  type PtyPollResponse,
  type PtyScrollbackSnapshot,
  type PtySessionStatus,
  type PtyStreamEvent,
  type PtyTerminalInfo,
  type PtyTerminalListResponse
} from "@openagentsinc/shared/pty-protocol.ts"
import { buildSanitizedChildEnv } from "@openagentsinc/shared/provider-security.ts"
import { isValidWorkspaceSessionId } from "@openagentsinc/shared/workspace-core.ts"
import {
  buildSessionIsolationEnv,
  chownSessionPath,
  type SessionIsolationContext
} from "./session-isolation.ts"
import { rejectRawSessionPathIfInvalid, type LiveSessionWorkspaceHint } from "./workspace.ts"

export class PtyManagerError extends Error {
  readonly status: number
  readonly code: PtyErrorCode

  constructor(message: string, status: number, code: PtyErrorCode) {
    super(message)
    this.name = "PtyManagerError"
    this.status = status
    this.code = code
  }
}

/**
 * Zero-dependency Python 3 POSIX PTY bridge.
 *
 * Protocol:
 *   argv[1] = shell executable path
 *   argv[2] = initial cols (int)
 *   argv[3] = initial rows (int)
 *   argv[4..] = optional shell args (default: ["-i"])
 *   stdin   = newline-delimited JSON control frames:
 *             {"t":"i","b":"<base64>"}  -> raw bytes to PTY master
 *             {"t":"r","c":80,"r":24}   -> TIOCSWINSZ + SIGWINCH to child pgrp
 *             {"t":"k","s":"SIGTERM"}   -> signal child process group
 *   stdout  = raw binary PTY output stream (unframed, UTF-8/binary safe)
 *   exit    = child exit status (or 128 + signal)
 */
export const PYTHON_POSIX_PTY_HELPER = `
import base64, errno, fcntl, json, os, pty, select, signal, struct, sys, termios, time

def set_winsize(fd, rows, cols):
    try:
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
    except OSError:
        pass

def terminate_pgrp(pid, grace=0.5):
    try:
        os.killpg(pid, signal.SIGTERM)
    except OSError:
        try:
            os.kill(pid, signal.SIGTERM)
        except OSError:
            return
    deadline = time.monotonic() + grace
    while time.monotonic() < deadline:
        try:
            wpid, _ = os.waitpid(pid, os.WNOHANG)
            if wpid == pid:
                return
        except ChildProcessError:
            return
        time.sleep(0.02)
    try:
        os.killpg(pid, signal.SIGKILL)
    except OSError:
        try:
            os.kill(pid, signal.SIGKILL)
        except OSError:
            pass

def write_all_nonblocking(fd, data, timeout=2.0):
    view = memoryview(data)
    written = 0
    deadline = time.monotonic() + timeout
    while written < len(view):
        try:
            n = os.write(fd, view[written:])
            if n <= 0:
                break
            written += n
        except BlockingIOError:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            select.select([], [fd], [], min(0.05, remaining))
        except OSError as exc:
            if exc.errno in (errno.EAGAIN, errno.EWOULDBLOCK):
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    break
                select.select([], [fd], [], min(0.05, remaining))
            else:
                break

def write_all_stdout(data):
    view = memoryview(data)
    written = 0
    while written < len(view):
        try:
            n = os.write(1, view[written:])
            if n <= 0:
                break
            written += n
        except InterruptedError:
            continue
        except BrokenPipeError:
            return False
        except OSError:
            return False
    return True

def main():
    shell = sys.argv[1]
    cols = max(10, min(400, int(sys.argv[2])))
    rows = max(4, min(200, int(sys.argv[3])))
    shell_args = sys.argv[4:] if len(sys.argv) > 4 else ["-i"]

    master_fd, slave_fd = pty.openpty()
    set_winsize(slave_fd, rows, cols)
    set_winsize(master_fd, rows, cols)

    pid = os.fork()
    if pid == 0:
        os.close(master_fd)
        os.setsid()
        try:
            fcntl.ioctl(slave_fd, termios.TIOCSCTTY, 0)
        except OSError:
            pass
        os.dup2(slave_fd, 0)
        os.dup2(slave_fd, 1)
        os.dup2(slave_fd, 2)
        if slave_fd > 2:
            os.close(slave_fd)
        for sig in (signal.SIGPIPE, signal.SIGINT, signal.SIGQUIT, signal.SIGTSTP, signal.SIGTTIN, signal.SIGTTOU, signal.SIGTERM):
            try:
                signal.signal(sig, signal.SIG_DFL)
            except (OSError, ValueError):
                pass
        os.execv(shell, [shell] + shell_args)
        os._exit(127)

    os.close(slave_fd)
    flags = fcntl.fcntl(master_fd, fcntl.F_GETFL)
    fcntl.fcntl(master_fd, fcntl.F_SETFL, flags | os.O_NONBLOCK)
    stdin_fd = 0
    in_flags = fcntl.fcntl(stdin_fd, fcntl.F_GETFL)
    fcntl.fcntl(stdin_fd, fcntl.F_SETFL, in_flags | os.O_NONBLOCK)

    stop_requested = [False]
    def on_term(_signum, _frame):
        stop_requested[0] = True
    signal.signal(signal.SIGTERM, on_term)
    signal.signal(signal.SIGINT, on_term)
    signal.signal(signal.SIGHUP, on_term)

    in_buf = bytearray()
    stdin_open = True
    child_status = None
    eof_master = False

    def handle_control_line(raw_line):
        if not raw_line:
            return
        try:
            msg = json.loads(raw_line.decode("utf-8"))
        except Exception:
            return
        kind = msg.get("t")
        if kind == "i":
            b64 = msg.get("b", "")
            if isinstance(b64, str) and b64:
                try:
                    raw = base64.b64decode(b64)
                except Exception:
                    return
                if raw:
                    write_all_nonblocking(master_fd, raw)
        elif kind == "r":
            c = max(10, min(400, int(msg.get("c", cols))))
            r = max(4, min(200, int(msg.get("r", rows))))
            set_winsize(master_fd, r, c)
            try:
                os.killpg(pid, signal.SIGWINCH)
            except OSError:
                pass
        elif kind == "k":
            sig_name = str(msg.get("s", "SIGTERM")).upper()
            sig_map = {
                "SIGTERM": signal.SIGTERM,
                "SIGKILL": signal.SIGKILL,
                "SIGINT": signal.SIGINT,
                "SIGHUP": signal.SIGHUP,
            }
            sig_val = sig_map.get(sig_name, signal.SIGTERM)
            try:
                os.killpg(pid, sig_val)
            except OSError:
                try:
                    os.kill(pid, sig_val)
                except OSError:
                    pass

    try:
        while not stop_requested[0] and not eof_master:
            watch = [master_fd]
            if stdin_open:
                watch.append(stdin_fd)
            try:
                readable, _, _ = select.select(watch, [], [], 0.05)
            except InterruptedError:
                continue
            except OSError:
                break

            if master_fd in readable:
                while True:
                    try:
                        chunk = os.read(master_fd, 16384)
                        if not chunk:
                            eof_master = True
                            break
                        if not write_all_stdout(chunk):
                            stop_requested[0] = True
                            break
                    except BlockingIOError:
                        break
                    except OSError as exc:
                        if exc.errno in (errno.EAGAIN, errno.EWOULDBLOCK):
                            break
                        eof_master = True
                        break

            if stdin_open and stdin_fd in readable:
                while True:
                    try:
                        data = os.read(stdin_fd, 16384)
                        if not data:
                            stdin_open = False
                            stop_requested[0] = True
                            break
                        in_buf.extend(data)
                        while True:
                            nl = in_buf.find(b"\\n")
                            if nl == -1:
                                break
                            line = bytes(in_buf[:nl]).strip()
                            del in_buf[:nl + 1]
                            handle_control_line(line)
                    except BlockingIOError:
                        break
                    except OSError as exc:
                        if exc.errno in (errno.EAGAIN, errno.EWOULDBLOCK):
                            break
                        stdin_open = False
                        stop_requested[0] = True
                        break

            if child_status is None:
                try:
                    wpid, st = os.waitpid(pid, os.WNOHANG)
                    if wpid == pid:
                        child_status = st
                except ChildProcessError:
                    child_status = 0

            if child_status is not None and not eof_master:
                # Drain any remaining buffered bytes after child exited
                drain_end = time.monotonic() + 0.1
                while time.monotonic() < drain_end:
                    r2, _, _ = select.select([master_fd], [], [], 0.02)
                    if not r2:
                        break
                    try:
                        chunk = os.read(master_fd, 16384)
                        if not chunk:
                            break
                        write_all_stdout(chunk)
                    except OSError:
                        break
                eof_master = True
    finally:
        if stop_requested[0] and child_status is None:
            terminate_pgrp(pid)
        try:
            os.close(master_fd)
        except OSError:
            pass
        if child_status is None:
            try:
                _, child_status = os.waitpid(pid, 0)
            except ChildProcessError:
                child_status = 0

    if os.WIFEXITED(child_status):
        sys.exit(os.WEXITSTATUS(child_status))
    if os.WIFSIGNALED(child_status):
        sys.exit(128 + os.WTERMSIG(child_status))
    sys.exit(0)

if __name__ == "__main__":
    main()
`.trim()

const isExecutableFile = (candidate: string): boolean => {
  if (!candidate || !path.isAbsolute(candidate)) return false
  try {
    accessSync(candidate, fsConstants.X_OK)
    return true
  } catch {
    return false
  }
}

export const resolveDefaultInteractiveShell = (
  preferredShell?: string | undefined,
  env: Readonly<Record<string, string | undefined>> = process.env
): string => {
  const candidates = [
    preferredShell?.trim() ?? "",
    (env["SHELL"] ?? "").trim(),
    "/bin/bash",
    "/bin/zsh",
    "/usr/bin/bash",
    "/usr/bin/zsh",
    "/bin/sh"
  ]
  for (const candidate of candidates) {
    if (isExecutableFile(candidate)) return candidate
  }
  return "/bin/sh"
}

export const resolvePython3Binary = (
  preferredPython?: string | undefined
): string => {
  const candidates = [
    preferredPython?.trim() ?? "",
    (process.env["OA_PTY_PYTHON_BIN"] ?? "").trim(),
    "/usr/bin/python3",
    "/opt/homebrew/bin/python3",
    "/usr/local/bin/python3"
  ]
  for (const candidate of candidates) {
    if (isExecutableFile(candidate)) return candidate
  }
  return "python3"
}

/**
 * Builds a strictly sanitized environment for interactive PTY shells.
 * Strips all control-plane, vault, database, cloud ADC, and provider secrets.
 */
export const buildSanitizedPtyEnv = (
  parentEnv: Readonly<Record<string, string | undefined>>,
  opts: {
    readonly cwd: string
    readonly shell: string
    readonly cols: number
    readonly rows: number
    readonly sessionId: string
    readonly terminalId: string
    readonly extraEnv?: Readonly<Record<string, string | undefined>> | undefined
  }
): Record<string, string | undefined> => {
  const sanitized = buildSanitizedChildEnv(
    parentEnv,
    {
      TERM: "xterm-256color",
      COLORTERM: "truecolor",
      LANG: parentEnv["LANG"] || "en_US.UTF-8",
      LC_ALL: parentEnv["LC_ALL"] || undefined,
      SHELL: opts.shell,
      PWD: opts.cwd,
      COLUMNS: String(opts.cols),
      LINES: String(opts.rows),
      SSH_CONNECTION: "1",
      OA_TERMINAL: "1",
      OA_TERMINAL_SESSION_ID: opts.sessionId,
      OA_TERMINAL_ID: opts.terminalId,
      // Explicitly ensure control-plane / loopback / sandbox internal vars never leak
      OA_SANDBOX_BRIDGE_TOKEN: undefined,
      OA_SANDBOX_BRIDGE_URL: undefined,
      OA_SANDBOX_DESKTOP_SECRET: undefined,
      OA_SANDBOX_MCP_SECRET: undefined,
      OA_SANDBOX_GATEWAY_SECRET: undefined,
      OA_SANDBOX_MEMORY_SECRET: undefined,
      OA_SANDBOX_CHATS_SECRET: undefined,
      OA_PROVIDER_PROXY_SECRET: undefined,
      OA_PROVIDER_TOKEN_SECRET: undefined,
      OA_CONVEX_URL: undefined,
      CONVEX_URL: undefined,
      CONVEX_DEPLOY_KEY: undefined,
      OA_CONVEX_DEPLOY_KEY: undefined,
      OA_CONVEX_INTERNAL_SECRET: undefined,
      GOOGLE_APPLICATION_CREDENTIALS: undefined,
      ...(opts.extraEnv ?? {})
    },
    { stripGoogleAppCredentials: true }
  )
  return sanitized
}

export interface PtyProcessDriver {
  readonly pid: number | null
  readonly write: (bytes: Buffer) => void
  readonly resize: (cols: number, rows: number) => void
  readonly kill: (signal?: NodeJS.Signals | undefined) => void
  readonly onData: (listener: (chunk: string) => void) => () => void
  readonly onExit: (listener: (exitCode: number | null, signal: string | null) => void) => () => void
}

export interface PtySpawnParams {
  readonly shell: string
  readonly shellArgs?: ReadonlyArray<string> | undefined
  readonly cwd: string
  readonly cols: number
  readonly rows: number
  readonly env: Readonly<Record<string, string | undefined>>
  readonly uid?: number | undefined
  readonly gid?: number | undefined
}

export type PtySpawnDriverFn = (params: PtySpawnParams) => PtyProcessDriver

export const spawnPythonPosixPty: PtySpawnDriverFn = (params) => {
  const pythonBin = resolvePython3Binary()
  const shellArgs = params.shellArgs ?? ["-i"]
  const child: ChildProcessWithoutNullStreams = spawn(
    pythonBin,
    ["-u", "-c", PYTHON_POSIX_PTY_HELPER, params.shell, String(params.cols), String(params.rows), ...shellArgs],
    {
      cwd: params.cwd,
      env: params.env as NodeJS.ProcessEnv,
      ...(params.uid !== undefined ? { uid: params.uid } : {}),
      ...(params.gid !== undefined ? { gid: params.gid } : {}),
      stdio: ["pipe", "pipe", "pipe"]
    }
  )

  const dataListeners = new Set<(chunk: string) => void>()
  const exitListeners = new Set<(exitCode: number | null, signal: string | null) => void>()
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true })
  let exited = false
  let exitOutcome: { readonly exitCode: number | null; readonly signal: string | null } | null = null

  const emitExit = (exitCode: number | null, signal: string | null) => {
    if (exited) return
    exited = true
    const tail = decoder.decode()
    if (tail.length > 0) {
      for (const listener of dataListeners) listener(tail)
    }
    exitOutcome = { exitCode, signal }
    for (const listener of exitListeners) listener(exitCode, signal)
    dataListeners.clear()
    exitListeners.clear()
  }

  child.stdout.on("data", (buf: Buffer) => {
    const text = decoder.decode(buf, { stream: true })
    if (text.length === 0) return
    for (const listener of dataListeners) {
      listener(text)
    }
  })
  child.stdout.on("error", () => undefined)
  child.stderr.on("error", () => undefined)
  child.stderr.resume()
  child.stdin.on("error", () => undefined)

  child.on("error", () => {
    emitExit(1, null)
  })
  child.on("close", (code, signal) => {
    emitExit(code, signal)
  })

  const sendControl = (payload: Record<string, unknown>) => {
    if (exited || child.stdin.destroyed || !child.stdin.writable) return
    try {
      child.stdin.write(`${JSON.stringify(payload)}\n`)
    } catch {
      // process already closing
    }
  }

  return {
    get pid() {
      return typeof child.pid === "number" ? child.pid : null
    },
    write: (bytes: Buffer) => {
      if (bytes.length === 0) return
      sendControl({ t: "i", b: bytes.toString("base64") })
    },
    resize: (cols: number, rows: number) => {
      sendControl({ t: "r", c: cols, r: rows })
    },
    kill: (signal: NodeJS.Signals = "SIGTERM") => {
      if (exited) return
      sendControl({ t: "k", s: signal })
      try {
        child.kill(signal)
      } catch {
        // already exited
      }
      if (signal === "SIGTERM" || signal === "SIGKILL") {
        try {
          child.stdin.end()
        } catch {
          // ignore
        }
      }
    },
    onData: (listener) => {
      if (exited) return () => undefined
      dataListeners.add(listener)
      return () => {
        dataListeners.delete(listener)
      }
    },
    onExit: (listener) => {
      if (exitOutcome !== null) {
        listener(exitOutcome.exitCode, exitOutcome.signal)
        return () => undefined
      }
      exitListeners.add(listener)
      return () => {
        exitListeners.delete(listener)
      }
    }
  }
}

interface ManagedPtyRecord {
  readonly terminalId: string
  readonly sessionId: string
  readonly label: string
  readonly cwd: string
  readonly shell: string
  readonly plane: PtyPlane
  readonly splitParentId?: string | undefined
  cols: number
  rows: number
  status: PtySessionStatus
  exitCode: number | null
  signal: string | null
  readonly createdAtMs: number
  lastActivityMs: number
  readonly scrollback: PtyScrollbackBuffer
  readonly process: PtyProcessDriver
  readonly listeners: Set<(event: PtyStreamEvent) => void>
  readonly disposeData: () => void
  readonly disposeExit: () => void
  closing: boolean
  killTimer: ReturnType<typeof setTimeout> | null
}

export interface HostPtyManagerOptions {
  readonly plane: PtyPlane
  readonly maxPerSession?: number | undefined
  readonly maxScrollbackLines?: number | undefined
  readonly maxScrollbackBytes?: number | undefined
  readonly idleTimeoutMs?: number | undefined
  readonly killGraceMs?: number | undefined
  readonly reapIntervalMs?: number | undefined
  readonly parentEnv?: Readonly<Record<string, string | undefined>> | undefined
  readonly spawnDriver?: PtySpawnDriverFn | undefined
  readonly defaultShell?: string | undefined
  readonly shellArgs?: ReadonlyArray<string> | undefined
}

export interface CreatePtyTerminalOptions {
  readonly sessionId: string
  readonly terminalId?: string | undefined
  readonly label?: string | undefined
  readonly cwd: string
  readonly cols?: number | undefined
  readonly rows?: number | undefined
  readonly shell?: string | undefined
  readonly splitParentId?: string | undefined
  readonly extraEnv?: Readonly<Record<string, string | undefined>> | undefined
  readonly uid?: number | undefined
  readonly gid?: number | undefined
}

export class HostPtyManager {
  readonly plane: PtyPlane
  private readonly maxPerSession: number
  private readonly maxScrollbackLines: number
  private readonly maxScrollbackBytes: number
  private readonly idleTimeoutMs: number
  private readonly killGraceMs: number
  private readonly parentEnv: Readonly<Record<string, string | undefined>>
  private readonly spawnDriver: PtySpawnDriverFn
  private readonly defaultShell: string | undefined
  private readonly shellArgs: ReadonlyArray<string> | undefined
  private readonly sessions = new Map<string, Map<string, ManagedPtyRecord>>()
  private readonly sessionCounters = new Map<string, number>()
  private reaper: ReturnType<typeof setInterval> | null = null
  private disposed = false

  constructor(opts: HostPtyManagerOptions) {
    this.plane = opts.plane
    this.maxPerSession = Math.max(1, opts.maxPerSession ?? PTY_MAX_PER_SESSION)
    this.maxScrollbackLines = opts.maxScrollbackLines ?? PTY_MAX_SCROLLBACK_LINES
    this.maxScrollbackBytes = opts.maxScrollbackBytes ?? PTY_MAX_SCROLLBACK_BYTES
    this.idleTimeoutMs = opts.idleTimeoutMs ?? PTY_DEFAULT_IDLE_TIMEOUT_MS
    this.killGraceMs = Math.max(50, opts.killGraceMs ?? 750)
    this.parentEnv = opts.parentEnv ?? process.env
    this.spawnDriver = opts.spawnDriver ?? spawnPythonPosixPty
    this.defaultShell = opts.defaultShell
    this.shellArgs = opts.shellArgs

    const reapEvery = opts.reapIntervalMs ?? Math.min(60_000, Math.max(5_000, Math.floor(this.idleTimeoutMs / 4)))
    if (this.idleTimeoutMs > 0 && Number.isFinite(reapEvery) && reapEvery > 0) {
      this.reaper = setInterval(() => {
        void this.reapIdleTerminals()
      }, reapEvery)
      this.reaper.unref?.()
    }
  }

  private toInfo(rec: ManagedPtyRecord): PtyTerminalInfo {
    return {
      terminalId: rec.terminalId,
      sessionId: rec.sessionId,
      label: rec.label,
      cwd: rec.cwd,
      shell: rec.shell,
      cols: rec.cols,
      rows: rec.rows,
      pid: rec.process.pid,
      status: rec.status,
      exitCode: rec.exitCode,
      signal: rec.signal,
      createdAtMs: rec.createdAtMs,
      lastActivityMs: rec.lastActivityMs,
      seq: rec.scrollback.seq,
      plane: rec.plane,
      ...(rec.splitParentId ? { splitParentId: rec.splitParentId } : {})
    }
  }

  private emit(rec: ManagedPtyRecord, event: PtyStreamEvent): void {
    for (const listener of rec.listeners) {
      try {
        listener(event)
      } catch {
        // isolate subscriber errors
      }
    }
  }

  private getRecord(sessionId: string, terminalId: string): ManagedPtyRecord {
    const map = this.sessions.get(sessionId)
    const rec = map?.get(terminalId)
    if (!rec) {
      throw new PtyManagerError(`Terminal "${terminalId}" not found`, 404, "terminal_not_found")
    }
    return rec
  }

  listTerminals(sessionId: string): PtyTerminalListResponse {
    const map = this.sessions.get(sessionId)
    const terminals = map
      ? Array.from(map.values())
          .sort((a, b) => a.createdAtMs - b.createdAtMs)
          .map((r) => this.toInfo(r))
      : []
    return {
      sessionId,
      plane: this.plane,
      terminals
    }
  }

  async createOrGetTerminal(opts: CreatePtyTerminalOptions): Promise<PtyTerminalInfo> {
    if (this.disposed) {
      throw new PtyManagerError("PTY manager is shut down", 503, "pty_unattached")
    }
    if (!isValidWorkspaceSessionId(opts.sessionId)) {
      throw new PtyManagerError("Invalid sessionId", 400, "invalid_request")
    }

    let map = this.sessions.get(opts.sessionId)
    if (!map) {
      map = new Map<string, ManagedPtyRecord>()
      this.sessions.set(opts.sessionId, map)
    }

    const requestedId = opts.terminalId?.trim() ?? ""
    if (requestedId.length > 0) {
      if (!isValidTerminalId(requestedId)) {
        throw new PtyManagerError("Invalid terminalId", 400, "invalid_request")
      }
      const existing = map.get(requestedId)
      if (existing && !existing.closing) {
        existing.lastActivityMs = Date.now()
        return this.toInfo(existing)
      }
    }

    if (map.size >= this.maxPerSession) {
      throw new PtyManagerError(
        `Maximum of ${this.maxPerSession} interactive terminals reached for this session`,
        429,
        "limit_reached"
      )
    }

    // Verify cwd exists and is a directory
    let resolvedCwd: string
    try {
      resolvedCwd = await fs.realpath(opts.cwd)
      const stat = await fs.stat(resolvedCwd)
      if (!stat.isDirectory()) {
        throw new PtyManagerError("Terminal working directory is not a directory", 400, "invalid_request")
      }
    } catch (err) {
      if (err instanceof PtyManagerError) throw err
      throw new PtyManagerError("Terminal working directory does not exist", 400, "invalid_request")
    }

    const { cols, rows } = clampPtyDimensions(opts.cols, opts.rows)
    const counter = (this.sessionCounters.get(opts.sessionId) ?? 0) + 1
    this.sessionCounters.set(opts.sessionId, counter)

    const terminalId =
      requestedId.length > 0
        ? requestedId
        : `pty_${counter}_${randomBytes(4).toString("hex")}`
    const label = sanitizeTerminalLabel(opts.label, `Shell ${counter}`)
    const shell = resolveDefaultInteractiveShell(opts.shell ?? this.defaultShell, this.parentEnv)

    const childEnv = buildSanitizedPtyEnv(this.parentEnv, {
      cwd: resolvedCwd,
      shell,
      cols,
      rows,
      sessionId: opts.sessionId,
      terminalId,
      extraEnv: opts.extraEnv
    })

    let proc: PtyProcessDriver
    try {
      proc = this.spawnDriver({
        shell,
        ...(this.shellArgs ? { shellArgs: this.shellArgs } : {}),
        cwd: resolvedCwd,
        cols,
        rows,
        env: childEnv,
        ...(opts.uid !== undefined ? { uid: opts.uid } : {}),
        ...(opts.gid !== undefined ? { gid: opts.gid } : {})
      })
    } catch (err) {
      throw new PtyManagerError(
        `Failed to spawn interactive terminal: ${err instanceof Error ? err.message : String(err)}`,
        500,
        "pty_spawn_failed"
      )
    }

    const now = Date.now()
    const scrollback = new PtyScrollbackBuffer({
      maxLines: this.maxScrollbackLines,
      maxBytes: this.maxScrollbackBytes
    })

    const rec: ManagedPtyRecord = {
      terminalId,
      sessionId: opts.sessionId,
      label,
      cwd: resolvedCwd,
      shell,
      plane: this.plane,
      ...(opts.splitParentId && isValidTerminalId(opts.splitParentId)
        ? { splitParentId: opts.splitParentId }
        : {}),
      cols,
      rows,
      status: "running",
      exitCode: null,
      signal: null,
      createdAtMs: now,
      lastActivityMs: now,
      scrollback,
      process: proc,
      listeners: new Set(),
      disposeData: () => undefined,
      disposeExit: () => undefined,
      closing: false,
      killTimer: null
    }

    const disposeData = proc.onData((chunk) => {
      rec.lastActivityMs = Date.now()
      const entry = rec.scrollback.append(chunk)
      this.emit(rec, {
        type: "output",
        terminalId: rec.terminalId,
        data: entry.data,
        seq: entry.seq
      })
    })

    const disposeExit = proc.onExit((exitCode, signal) => {
      if (rec.killTimer !== null) {
        clearTimeout(rec.killTimer)
        rec.killTimer = null
      }
      rec.status = "exited"
      rec.exitCode = exitCode
      rec.signal = signal
      rec.lastActivityMs = Date.now()
      const seq = rec.scrollback.nextSeq()
      this.emit(rec, {
        type: "exited",
        terminalId: rec.terminalId,
        exitCode,
        signal,
        seq
      })
    })

    ;(rec as { disposeData: () => void }).disposeData = disposeData
    ;(rec as { disposeExit: () => void }).disposeExit = disposeExit
    map.set(terminalId, rec)

    return this.toInfo(rec)
  }

  getSnapshot(sessionId: string, terminalId: string): PtyScrollbackSnapshot {
    const rec = this.getRecord(sessionId, terminalId)
    const snap = rec.scrollback.snapshot()
    return {
      terminal: this.toInfo(rec),
      history: snap.history,
      seq: snap.seq,
      truncated: snap.truncated,
      totalLines: snap.totalLines,
      totalBytes: snap.totalBytes
    }
  }

  writeInput(
    sessionId: string,
    terminalId: string,
    data: string,
    encoding: "utf8" | "base64" = "utf8"
  ): PtyTerminalInfo {
    const rec = this.getRecord(sessionId, terminalId)
    if (rec.status !== "running" || rec.closing) {
      throw new PtyManagerError("Terminal process has exited", 409, "invalid_request")
    }
    const bytes = encoding === "base64" ? Buffer.from(data, "base64") : Buffer.from(data, "utf8")
    if (bytes.length > PTY_MAX_INPUT_BYTES) {
      throw new PtyManagerError(
        `Terminal input exceeds ${PTY_MAX_INPUT_BYTES} bytes`,
        413,
        "invalid_request"
      )
    }
    rec.lastActivityMs = Date.now()
    if (bytes.length > 0) {
      rec.process.write(bytes)
    }
    return this.toInfo(rec)
  }

  resizeTerminal(sessionId: string, terminalId: string, cols: number, rows: number): PtyTerminalInfo {
    const rec = this.getRecord(sessionId, terminalId)
    const clamped = clampPtyDimensions(cols, rows)
    rec.lastActivityMs = Date.now()
    if (rec.cols !== clamped.cols || rec.rows !== clamped.rows) {
      rec.cols = clamped.cols
      rec.rows = clamped.rows
      if (rec.status === "running" && !rec.closing) {
        rec.process.resize(clamped.cols, clamped.rows)
      }
      const seq = rec.scrollback.nextSeq()
      this.emit(rec, {
        type: "resized",
        terminalId: rec.terminalId,
        cols: clamped.cols,
        rows: clamped.rows,
        seq
      })
    }
    return this.toInfo(rec)
  }

  clearTerminal(sessionId: string, terminalId: string): PtyTerminalInfo {
    const rec = this.getRecord(sessionId, terminalId)
    rec.lastActivityMs = Date.now()
    const seq = rec.scrollback.clear()
    this.emit(rec, {
      type: "cleared",
      terminalId: rec.terminalId,
      seq
    })
    return this.toInfo(rec)
  }

  /**
   * Subscribe to live terminal events with automatic scrollback replay on attach/reconnect.
   * - `afterSeq <= 0` or evicted cursor: emits a single `snapshot` frame containing the full
   *   bounded 5,000-line / 8 MiB ring buffer history, followed by live deltas.
   * - Contiguous `afterSeq > 0`: replays only missed `output` chunks after `afterSeq`.
   */
  subscribe(
    sessionId: string,
    terminalId: string,
    listener: (event: PtyStreamEvent) => void,
    opts?: { readonly afterSeq?: number | undefined }
  ): () => void {
    const rec = this.getRecord(sessionId, terminalId)
    rec.lastActivityMs = Date.now()
    const afterSeq = typeof opts?.afterSeq === "number" && Number.isFinite(opts.afterSeq)
      ? Math.max(0, Math.floor(opts.afterSeq))
      : 0

    if (afterSeq <= 0) {
      const snap = rec.scrollback.snapshot()
      listener({
        type: "snapshot",
        terminal: this.toInfo(rec),
        history: snap.history,
        seq: snap.seq,
        truncated: snap.truncated
      })
    } else {
      const delta = rec.scrollback.sliceAfter(afterSeq)
      if (delta.gap) {
        const snap = rec.scrollback.snapshot()
        listener({
          type: "snapshot",
          terminal: this.toInfo(rec),
          history: snap.history,
          seq: snap.seq,
          truncated: snap.truncated
        })
      } else {
        for (const chunk of delta.chunks) {
          listener({
            type: "output",
            terminalId: rec.terminalId,
            data: chunk.data,
            seq: chunk.seq
          })
        }
        if (rec.status === "exited") {
          listener({
            type: "exited",
            terminalId: rec.terminalId,
            exitCode: rec.exitCode,
            signal: rec.signal,
            seq: rec.scrollback.seq
          })
        }
      }
    }

    rec.listeners.add(listener)
    return () => {
      rec.listeners.delete(listener)
    }
  }

  /**
   * Long-poll helper used by outbound relay bridges (Desktop Host Bridge) and HTTP clients.
   */
  async pollEvents(
    sessionId: string,
    terminalId: string,
    opts?: { readonly afterSeq?: number | undefined; readonly waitMs?: number | undefined }
  ): Promise<PtyPollResponse> {
    const rec = this.getRecord(sessionId, terminalId)
    rec.lastActivityMs = Date.now()
    const afterSeq = typeof opts?.afterSeq === "number" && Number.isFinite(opts.afterSeq)
      ? Math.max(0, Math.floor(opts.afterSeq))
      : 0
    const waitMs = Math.max(0, Math.min(15_000, Math.floor(opts?.waitMs ?? 0)))

    if (afterSeq <= 0) {
      const snap = rec.scrollback.snapshot()
      return {
        terminal: this.toInfo(rec),
        seq: snap.seq,
        events: [
          {
            type: "snapshot",
            terminal: this.toInfo(rec),
            history: snap.history,
            seq: snap.seq,
            truncated: snap.truncated
          }
        ]
      }
    }

    const immediate = rec.scrollback.sliceAfter(afterSeq)
    if (immediate.gap) {
      const snap = rec.scrollback.snapshot()
      return {
        terminal: this.toInfo(rec),
        seq: snap.seq,
        events: [
          {
            type: "snapshot",
            terminal: this.toInfo(rec),
            history: snap.history,
            seq: snap.seq,
            truncated: snap.truncated
          }
        ]
      }
    }

    if (immediate.chunks.length > 0 || rec.status === "exited" || waitMs === 0) {
      const events: Array<PtyStreamEvent> = immediate.chunks.map((c) => ({
        type: "output",
        terminalId: rec.terminalId,
        data: c.data,
        seq: c.seq
      }))
      if (rec.status === "exited" && rec.scrollback.seq > afterSeq) {
        events.push({
          type: "exited",
          terminalId: rec.terminalId,
          exitCode: rec.exitCode,
          signal: rec.signal,
          seq: rec.scrollback.seq
        })
      }
      return {
        terminal: this.toInfo(rec),
        seq: rec.scrollback.seq,
        events
      }
    }

    return await new Promise<PtyPollResponse>((resolve) => {
      const collected: Array<PtyStreamEvent> = []
      let settled = false
      let flushTimer: ReturnType<typeof setTimeout> | null = null

      const finish = () => {
        if (settled) return
        settled = true
        clearTimeout(waitTimer)
        if (flushTimer !== null) clearTimeout(flushTimer)
        rec.listeners.delete(onEvent)
        resolve({
          terminal: this.toInfo(rec),
          seq: rec.scrollback.seq,
          events: collected
        })
      }

      const onEvent = (ev: PtyStreamEvent) => {
        collected.push(ev)
        if (ev.type === "exited" || ev.type === "cleared") {
          finish()
          return
        }
        // Coalesce burst output for 15ms so interactive typing feels snappy without per-byte HTTP churn
        if (flushTimer === null) {
          flushTimer = setTimeout(finish, 15)
        }
      }

      const waitTimer = setTimeout(finish, waitMs)
      rec.listeners.add(onEvent)
    })
  }

  /**
   * Cleanly tears down a single PTY terminal with SIGTERM -> grace period -> SIGKILL escalation.
   */
  async closeTerminal(sessionId: string, terminalId: string): Promise<{ readonly closed: boolean }> {
    const map = this.sessions.get(sessionId)
    const rec = map?.get(terminalId)
    if (!rec) {
      return { closed: false }
    }
    map!.delete(terminalId)
    if (map!.size === 0) {
      this.sessions.delete(sessionId)
    }
    await this.terminateRecord(rec)
    return { closed: true }
  }

  /**
   * Cleanly tears down every interactive PTY terminal owned by `sessionId`.
   */
  async closeSessionTerminals(sessionId: string): Promise<number> {
    const map = this.sessions.get(sessionId)
    if (!map) return 0
    const records = Array.from(map.values())
    this.sessions.delete(sessionId)
    this.sessionCounters.delete(sessionId)
    await Promise.all(records.map((r) => this.terminateRecord(r)))
    return records.length
  }

  async reapIdleTerminals(nowMs = Date.now()): Promise<number> {
    if (this.idleTimeoutMs <= 0) return 0
    const toClose: Array<ManagedPtyRecord> = []
    for (const [sid, map] of this.sessions.entries()) {
      for (const [tid, rec] of map.entries()) {
        if (rec.listeners.size > 0) continue
        if (nowMs - rec.lastActivityMs >= this.idleTimeoutMs) {
          map.delete(tid)
          toClose.push(rec)
        }
      }
      if (map.size === 0) {
        this.sessions.delete(sid)
      }
    }
    await Promise.all(toClose.map((r) => this.terminateRecord(r)))
    return toClose.length
  }

  async disposeAll(): Promise<void> {
    this.disposed = true
    if (this.reaper !== null) {
      clearInterval(this.reaper)
      this.reaper = null
    }
    const all: Array<ManagedPtyRecord> = []
    for (const map of this.sessions.values()) {
      for (const rec of map.values()) {
        all.push(rec)
      }
    }
    this.sessions.clear()
    this.sessionCounters.clear()
    await Promise.all(all.map((r) => this.terminateRecord(r)))
  }

  private async terminateRecord(rec: ManagedPtyRecord): Promise<void> {
    if (rec.closing) return
    rec.closing = true
    if (rec.killTimer !== null) {
      clearTimeout(rec.killTimer)
      rec.killTimer = null
    }

    if (rec.status === "running") {
      await new Promise<void>((resolve) => {
        let done = false
        const finish = () => {
          if (done) return
          done = true
          if (rec.killTimer !== null) {
            clearTimeout(rec.killTimer)
            rec.killTimer = null
          }
          resolve()
        }
        const unsubExit = rec.process.onExit(() => {
          unsubExit()
          finish()
        })
        rec.process.kill("SIGTERM")
        rec.killTimer = setTimeout(() => {
          rec.process.kill("SIGKILL")
          setTimeout(finish, 100).unref?.()
        }, this.killGraceMs)
        rec.killTimer.unref?.()
      })
    }

    rec.disposeData()
    rec.disposeExit()
    rec.listeners.clear()
  }
}

// ---- Cloud Run Sandbox Bridge HTTP Handler (`/sessions/:id/pty*`) ----

const SANDBOX_PTY_COLLECTION_RE = /^\/sessions\/([^/]+)\/pty$/
const SANDBOX_PTY_ITEM_RE = /^\/sessions\/([^/]+)\/pty\/([^/]+)$/
const SANDBOX_PTY_ACTION_RE = /^\/sessions\/([^/]+)\/pty\/([^/]+)\/(stream|poll|input|resize|clear)$/

const sendPtyJson = (res: http.ServerResponse, status: number, body: unknown): void => {
  if (res.writableEnded || res.destroyed) return
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store"
  })
  res.end(JSON.stringify(body))
}

const readJsonBody = async (
  req: http.IncomingMessage,
  maxBytes = 128 * 1024
): Promise<Record<string, unknown>> => {
  const chunks: Array<Buffer> = []
  let total = 0
  for await (const raw of req) {
    const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw)
    total += buf.length
    if (total > maxBytes) {
      throw new PtyManagerError("Request body too large", 413, "invalid_request")
    }
    chunks.push(buf)
  }
  if (total === 0) return {}
  const text = Buffer.concat(chunks, total).toString("utf8").trim()
  if (text.length === 0) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new PtyManagerError("Request body must be valid JSON", 400, "invalid_request")
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new PtyManagerError("Request body must be a JSON object", 400, "invalid_request")
  }
  return parsed as Record<string, unknown>
}

const resolveSandboxPtyCwd = async (opts: {
  readonly workspaceRoot: string
  readonly sessionId: string
  readonly liveCwd?: string | undefined
  readonly isolation?: SessionIsolationContext | undefined
}): Promise<string> => {
  const realRoot = await fs.realpath(opts.workspaceRoot).catch(() => path.resolve(opts.workspaceRoot))
  const candidates: Array<string> = []
  if (opts.isolation?.cwd && opts.isolation.cwd.trim().length > 0) {
    candidates.push(opts.isolation.cwd.trim())
  }
  if (opts.liveCwd && opts.liveCwd.trim().length > 0) {
    candidates.push(opts.liveCwd.trim())
  }
  candidates.push(path.join(realRoot, opts.sessionId))

  for (const candidate of candidates) {
    try {
      const real = await fs.realpath(candidate)
      const stat = await fs.stat(real)
      if (!stat.isDirectory()) continue
      const rel = path.relative(realRoot, real)
      // Strictly inside workspaceRoot — NEVER allow the shared parent root itself.
      const inside = rel !== "" && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
      if (inside) return real
    } catch {
      // try next candidate
    }
  }

  // Ensure session directory exists strictly under workspaceRoot with private permissions
  const sessionDir = path.join(realRoot, opts.sessionId)
  await fs.mkdir(sessionDir, { recursive: true, mode: 0o700 })
  chownSessionPath(opts.isolation, sessionDir, 0o700)
  return await fs.realpath(sessionDir)
}

/**
 * Handles authenticated `/sessions/:id/pty*` requests inside `src/sandbox/bridge-server.ts`.
 * Returns `true` if matched and handled, `false` otherwise.
 */
export const handleSandboxPtyRequest = async (
  req: http.IncomingMessage,
  res: http.ServerResponse,
  opts: {
    readonly workspaceRoot: string
    readonly ptyManager: HostPtyManager
    readonly getLiveSession?: ((sessionId: string) => LiveSessionWorkspaceHint | undefined) | undefined
    readonly getSessionIsolation?: ((sessionId: string) => SessionIsolationContext | undefined) | undefined
    readonly assertSessionAccount?: ((req: http.IncomingMessage, sessionId: string) => { readonly ok: boolean; readonly error?: string }) | undefined
  }
): Promise<boolean> => {
  if (rejectRawSessionPathIfInvalid(req, res)) {
    return true
  }
  const rawUrl = req.url ?? "/"
  let parsed: URL
  try {
    parsed = new URL(rawUrl, "http://localhost")
  } catch {
    sendPtyJson(res, 400, { error: "Invalid request URL", code: "invalid_request" })
    return true
  }

  const pathname = parsed.pathname
  const colMatch = SANDBOX_PTY_COLLECTION_RE.exec(pathname)
  const itemMatch = SANDBOX_PTY_ITEM_RE.exec(pathname)
  const actMatch = SANDBOX_PTY_ACTION_RE.exec(pathname)
  if (!colMatch && !itemMatch && !actMatch) {
    return false
  }

  let sessionId = (colMatch ?? itemMatch ?? actMatch)![1]!
  try {
    sessionId = decodeURIComponent(sessionId)
  } catch {
    sendPtyJson(res, 400, { error: "Invalid sessionId", code: "invalid_request" })
    return true
  }

  try {
    if (!isValidWorkspaceSessionId(sessionId)) {
      throw new PtyManagerError("Invalid sessionId", 400, "invalid_request")
    }
    if (opts.assertSessionAccount) {
      const check = opts.assertSessionAccount(req, sessionId)
      if (!check.ok) {
        sendPtyJson(res, 403, { error: check.error ?? "Session belongs to a different account", code: "forbidden" })
        return true
      }
    }

    // Collection routes: GET /sessions/:id/pty, POST /sessions/:id/pty
    if (colMatch) {
      if (req.method === "GET") {
        sendPtyJson(res, 200, opts.ptyManager.listTerminals(sessionId))
        return true
      }
      if (req.method === "POST") {
        const body = await readJsonBody(req)
        const live = opts.getLiveSession?.(sessionId)
        const iso = opts.getSessionIsolation?.(sessionId)
        const cwd = await resolveSandboxPtyCwd({
          workspaceRoot: opts.workspaceRoot,
          sessionId,
          liveCwd: live?.cwd,
          isolation: iso
        })
        const created = await opts.ptyManager.createOrGetTerminal({
          sessionId,
          terminalId: typeof body["terminalId"] === "string" ? body["terminalId"] : undefined,
          label: typeof body["label"] === "string" ? body["label"] : undefined,
          cwd,
          cols: typeof body["cols"] === "number" ? body["cols"] : undefined,
          rows: typeof body["rows"] === "number" ? body["rows"] : undefined,
          splitParentId: typeof body["splitParentId"] === "string" ? body["splitParentId"] : undefined,
          ...(iso ? { extraEnv: buildSessionIsolationEnv(iso), uid: iso.uid, gid: iso.gid } : {})
        })
        sendPtyJson(res, 201, { terminal: created })
        return true
      }
      sendPtyJson(res, 405, { error: "Method not allowed", code: "invalid_request" })
      return true
    }

    // Item route: DELETE /sessions/:id/pty/:tid
    if (itemMatch) {
      let terminalId = itemMatch[2]!
      try {
        terminalId = decodeURIComponent(terminalId)
      } catch {
        throw new PtyManagerError("Invalid terminalId", 400, "invalid_request")
      }
      if (!isValidTerminalId(terminalId)) {
        throw new PtyManagerError("Invalid terminalId", 400, "invalid_request")
      }
      if (req.method === "DELETE") {
        const result = await opts.ptyManager.closeTerminal(sessionId, terminalId)
        sendPtyJson(res, 200, { ok: true, closed: result.closed, terminalId })
        return true
      }
      if (req.method === "GET") {
        const snap = opts.ptyManager.getSnapshot(sessionId, terminalId)
        sendPtyJson(res, 200, snap)
        return true
      }
      sendPtyJson(res, 405, { error: "Method not allowed", code: "invalid_request" })
      return true
    }

    // Action routes: stream | poll | input | resize | clear
    let terminalId = actMatch![2]!
    try {
      terminalId = decodeURIComponent(terminalId)
    } catch {
      throw new PtyManagerError("Invalid terminalId", 400, "invalid_request")
    }
    if (!isValidTerminalId(terminalId)) {
      throw new PtyManagerError("Invalid terminalId", 400, "invalid_request")
    }
    const action = actMatch![3] as "stream" | "poll" | "input" | "resize" | "clear"

    if (action === "stream") {
      if (req.method !== "GET") {
        sendPtyJson(res, 405, { error: "Method not allowed", code: "invalid_request" })
        return true
      }
      const afterRaw = parsed.searchParams.get("afterSeq") ?? req.headers["last-event-id"]
      const afterSeq =
        typeof afterRaw === "string" && /^\d+$/.test(afterRaw.trim()) ? Number(afterRaw.trim()) : 0

      // Validate terminal exists before writing SSE headers
      opts.ptyManager.getSnapshot(sessionId, terminalId)

      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        "connection": "keep-alive",
        "x-accel-buffering": "no"
      })
      res.flushHeaders?.()

      const writeEvent = (ev: PtyStreamEvent) => {
        if (res.writableEnded || res.destroyed) return
        const idLine = "seq" in ev ? `id: ${ev.seq}\n` : ""
        res.write(`event: ${ev.type}\n${idLine}data: ${JSON.stringify(ev)}\n\n`)
      }

      const unsubscribe = opts.ptyManager.subscribe(sessionId, terminalId, writeEvent, { afterSeq })
      const pingTimer = setInterval(() => {
        if (res.writableEnded || res.destroyed) return
        res.write(": ping\n\n")
      }, 15_000)
      pingTimer.unref?.()

      const cleanup = () => {
        clearInterval(pingTimer)
        unsubscribe()
      }
      req.once("close", cleanup)
      res.once("close", cleanup)
      return true
    }

    if (action === "poll") {
      if (req.method !== "GET") {
        sendPtyJson(res, 405, { error: "Method not allowed", code: "invalid_request" })
        return true
      }
      const afterRaw = parsed.searchParams.get("afterSeq")
      const waitRaw = parsed.searchParams.get("waitMs")
      const afterSeq = afterRaw && /^\d+$/.test(afterRaw) ? Number(afterRaw) : 0
      const waitMs = waitRaw && /^\d+$/.test(waitRaw) ? Number(waitRaw) : 0
      const polled = await opts.ptyManager.pollEvents(sessionId, terminalId, { afterSeq, waitMs })
      sendPtyJson(res, 200, polled)
      return true
    }

    if (req.method !== "POST") {
      sendPtyJson(res, 405, { error: "Method not allowed", code: "invalid_request" })
      return true
    }

    if (action === "input") {
      const body = await readJsonBody(req)
      const data = typeof body["data"] === "string" ? body["data"] : ""
      const encoding = body["encoding"] === "base64" ? "base64" : "utf8"
      const terminal = opts.ptyManager.writeInput(sessionId, terminalId, data, encoding)
      sendPtyJson(res, 200, { ok: true, terminal })
      return true
    }

    if (action === "resize") {
      const body = await readJsonBody(req)
      const cols = typeof body["cols"] === "number" ? body["cols"] : Number(body["cols"])
      const rows = typeof body["rows"] === "number" ? body["rows"] : Number(body["rows"])
      if (!Number.isFinite(cols) || !Number.isFinite(rows)) {
        throw new PtyManagerError("cols and rows must be numbers", 400, "invalid_request")
      }
      const terminal = opts.ptyManager.resizeTerminal(sessionId, terminalId, cols, rows)
      sendPtyJson(res, 200, { ok: true, terminal })
      return true
    }

    // clear
    const terminal = opts.ptyManager.clearTerminal(sessionId, terminalId)
    sendPtyJson(res, 200, { ok: true, terminal })
    return true
  } catch (err) {
    if (err instanceof PtyManagerError) {
      sendPtyJson(res, err.status, { error: err.message, code: err.code })
      return true
    }
    sendPtyJson(res, 500, {
      error: err instanceof Error ? err.message : String(err),
      code: "upstream_error"
    })
    return true
  }
}
