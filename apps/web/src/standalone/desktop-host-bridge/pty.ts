// Firm reason: 6 (Approved apps/web strict TypeScript standalone desktop-host-bridge module: pty, #14322).
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { randomBytes } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { isObj } from "./bridge-types.ts"
import { DESKTOP_PTY_COMMAND_PREFIX, buildSanitizedDesktopChildEnv } from "./constants-and-env.ts"
import { wsIsInsideRealRoot, wsIsValidSessionId } from "./workspace-git.ts"
import { resolveDesktopWorkspaceRoot } from "./workspace-fs.ts"
import type { WorktreeOptions } from "./worktree.ts"

const DESKTOP_PTY_MAX_SCROLLBACK_LINES = 5_000

const DESKTOP_PTY_MAX_SCROLLBACK_BYTES = 8 * 1024 * 1024

const DESKTOP_PTY_MAX_PER_SESSION = 8

const DESKTOP_PTY_MAX_INPUT_BYTES = 64 * 1024

const DESKTOP_PTY_IDLE_TIMEOUT_MS = 30 * 60 * 1000

const DESKTOP_PTY_INLINE_POLL_MAX_BYTES = 180 * 1024

const DESKTOP_PTY_VALID_TID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/

const DESKTOP_PYTHON_PTY_HELPER = `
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
        except (BrokenPipeError, OSError):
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
    fcntl.fcntl(master_fd, fcntl.F_SETFL, fcntl.fcntl(master_fd, fcntl.F_GETFL) | os.O_NONBLOCK)
    fcntl.fcntl(0, fcntl.F_SETFL, fcntl.fcntl(0, fcntl.F_GETFL) | os.O_NONBLOCK)

    stop_requested = [False]
    def on_term(_s, _f):
        stop_requested[0] = True
    signal.signal(signal.SIGTERM, on_term)
    signal.signal(signal.SIGINT, on_term)
    signal.signal(signal.SIGHUP, on_term)

    in_buf = bytearray()
    stdin_open = True
    child_status = None
    eof_master = False

    def handle_line(raw_line):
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
            s = str(msg.get("s", "SIGTERM")).upper()
            sig_map = {"SIGTERM": signal.SIGTERM, "SIGKILL": signal.SIGKILL, "SIGINT": signal.SIGINT, "SIGHUP": signal.SIGHUP}
            sig_val = sig_map.get(s, signal.SIGTERM)
            try:
                os.killpg(pid, sig_val)
            except OSError:
                try:
                    os.kill(pid, sig_val)
                except OSError:
                    pass

    try:
        while not stop_requested[0] and not eof_master:
            watch = [master_fd] + ([0] if stdin_open else [])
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
            if stdin_open and 0 in readable:
                while True:
                    try:
                        data = os.read(0, 16384)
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
                            handle_line(line)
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

interface PtyScrollbackChunk {
  seq: number
  data: string
  bytes: number
  newlines: number
}

interface PtyScrollbackBuffer {
  readonly seq: number
  nextSeq(): number
  append(raw: string): { readonly seq: number; readonly data: string }
  clear(): number
  snapshot(inlineBudget?: number): {
    readonly history: string
    readonly seq: number
    readonly truncated: boolean
    readonly totalLines: number
    readonly totalBytes: number
  }
  sliceAfter(afterSeq: number): {
    readonly chunks: ReadonlyArray<{ readonly seq: number; readonly data: string }>
    readonly gap: boolean
    readonly seq: number
  }
}

export interface DesktopPtyTerminalInfo {
  readonly terminalId: string
  readonly sessionId: string
  readonly label: string
  readonly cwd: string
  readonly shell: string
  readonly cols: number
  readonly rows: number
  readonly pid: number | null
  readonly status: "running" | "exited"
  readonly exitCode: number | null
  readonly signal: string | null
  readonly createdAtMs: number
  readonly lastActivityMs: number
  readonly seq: number
  readonly plane: "desktop_host"
  readonly splitParentId?: string | undefined
}

export type DesktopPtyEvent =
  | {
      readonly type: "output"
      readonly terminalId: string
      readonly data: string
      readonly seq: number
    }
  | {
      readonly type: "exited"
      readonly terminalId: string
      readonly exitCode: number | null
      readonly signal: string | null
      readonly seq: number
    }
  | {
      readonly type: "resized"
      readonly terminalId: string
      readonly cols: number
      readonly rows: number
      readonly seq: number
    }
  | {
      readonly type: "cleared"
      readonly terminalId: string
      readonly seq: number
    }
  | {
      readonly type: "snapshot"
      readonly terminal: DesktopPtyTerminalInfo
      readonly history: string
      readonly seq: number
      readonly truncated: boolean
    }

interface InternalPtyRecord {
  readonly terminalId: string
  readonly sessionId: string
  readonly label: string
  readonly cwd: string
  readonly shell: string
  cols: number
  rows: number
  readonly splitParentId: string | undefined
  status: "running" | "exited"
  exitCode: number | null
  signal: string | null
  readonly createdAtMs: number
  lastActivityMs: number
  readonly scrollback: PtyScrollbackBuffer
  readonly child: ChildProcessWithoutNullStreams
  readonly listeners: Set<(ev: DesktopPtyEvent) => void>
  readonly exitWaiters: Set<() => void>
  closing: boolean
}

export interface DesktopPtyManagerOptions {
  readonly maxPerSession?: number | undefined
  readonly idleTimeoutMs?: number | undefined
  readonly killGraceMs?: number | undefined
  readonly parentEnv?: NodeJS.ProcessEnv | undefined
  readonly maxScrollbackLines?: number | undefined
  readonly maxScrollbackBytes?: number | undefined
}

export type DesktopPtyTerminalResult =
  | {
      readonly ok: false
      readonly status: number
      readonly code: string
      readonly error: string
    }
  | {
      readonly ok: true
      readonly terminal: DesktopPtyTerminalInfo
    }

export type DesktopPtyPollResult =
  | {
      readonly ok: false
      readonly status: number
      readonly code: string
      readonly error: string
    }
  | {
      readonly ok: true
      readonly data: {
        readonly terminal: DesktopPtyTerminalInfo
        readonly seq: number
        readonly events: ReadonlyArray<DesktopPtyEvent>
      }
    }

export interface DesktopPtyManager {
  list(sessionId: string): {
    readonly sessionId: string
    readonly plane: "desktop_host"
    readonly terminals: ReadonlyArray<DesktopPtyTerminalInfo>
  }
  create(params: {
    readonly sessionId: string
    readonly terminalId?: unknown
    readonly label?: unknown
    readonly cwd: string
    readonly cols?: unknown
    readonly rows?: unknown
    readonly splitParentId?: unknown
  }): DesktopPtyTerminalResult
  poll(params: {
    readonly sessionId: string
    readonly terminalId: string
    readonly afterSeq?: unknown
    readonly waitMs?: unknown
  }): Promise<DesktopPtyPollResult>
  input(params: {
    readonly sessionId: string
    readonly terminalId: string
    readonly data?: unknown
    readonly encoding?: unknown
  }): DesktopPtyTerminalResult
  resize(params: {
    readonly sessionId: string
    readonly terminalId: string
    readonly cols?: unknown
    readonly rows?: unknown
  }): DesktopPtyTerminalResult
  clear(params: {
    readonly sessionId: string
    readonly terminalId: string
  }): DesktopPtyTerminalResult
  close(params: {
    readonly sessionId: string
    readonly terminalId: string
  }): Promise<{ readonly ok: true; readonly closed: boolean }>
  disposeAll(): Promise<void>
}

export interface ExecuteDesktopPtyCommandOptions {
  readonly realRoots?: ReadonlyArray<string> | undefined
  readonly admittedWorktreeRoots?: Iterable<string> | undefined
  readonly worktreeOpts?: WorktreeOptions | undefined
  readonly ptyManager?: DesktopPtyManager | undefined
}

export type DesktopPtyCommandOutcome =
  | {
      readonly refused: false
      readonly status: "completed"
      readonly exitCode: number
      readonly signal: null
      readonly stdout: string
      readonly stderr: string
      readonly truncated: false
      readonly durationMs: number
    }
  | {
      readonly refused: true
      readonly refusalCode: "outside_workspace"
      readonly status: "refused"
      readonly exitCode: 1
      readonly signal: null
      readonly stdout: string
      readonly stderr: string
      readonly truncated: false
      readonly durationMs: number
    }

const desktopPtyCountNewlines = (str: string): number => {
  let n = 0
  for (let i = 0; i < str.length; i += 1) {
    if (str.charCodeAt(i) === 10) n += 1
  }
  return n
}

const desktopPtyDropLeadingLines = (str: string, drop: number): string => {
  if (drop <= 0) return str
  let rem = drop
  let idx = 0
  while (rem > 0 && idx < str.length) {
    const nl = str.indexOf("\n", idx)
    if (nl === -1) return ""
    idx = nl + 1
    rem -= 1
  }
  return str.slice(idx)
}

const desktopPtyTrimTailBytes = (str: string, maxBytes: number): string => {
  const buf = Buffer.from(str, "utf8")
  if (buf.length <= maxBytes) return str
  let start = Math.max(0, buf.length - maxBytes)
  while (start < buf.length && ((buf[start] ?? 0) & 0xc0) === 0x80) start += 1
  const nl = buf.indexOf(0x0a, start)
  if (nl !== -1 && nl + 1 < buf.length) return buf.subarray(nl + 1).toString("utf8")
  return buf.subarray(start).toString("utf8")
}

const createDesktopPtyScrollback = (
  maxLines = DESKTOP_PTY_MAX_SCROLLBACK_LINES,
  maxBytes = DESKTOP_PTY_MAX_SCROLLBACK_BYTES
): PtyScrollbackBuffer => {
  let chunks: PtyScrollbackChunk[] = []
  let totalBytes = 0
  let totalNewlines = 0
  let currentSeq = 0
  let truncated = false

  const lineCount = (): number => {
    if (totalBytes === 0) return 0
    const last = chunks[chunks.length - 1]
    return last && last.data.endsWith("\n") ? totalNewlines : totalNewlines + 1
  }

  const evict = (): void => {
    while (chunks.length > 0 && lineCount() > maxLines) {
      truncated = true
      const excess = lineCount() - maxLines
      const head = chunks[0]
      if (!head) break
      if (head.newlines <= excess && chunks.length > 1) {
        chunks.shift()
        totalBytes -= head.bytes
        totalNewlines -= head.newlines
      } else if (head.newlines > 0) {
        const trimmed = desktopPtyDropLeadingLines(head.data, Math.min(head.newlines, excess))
        const nb = Buffer.byteLength(trimmed, "utf8")
        const nn = desktopPtyCountNewlines(trimmed)
        totalBytes -= head.bytes - nb
        totalNewlines -= head.newlines - nn
        if (!trimmed) chunks.shift()
        else {
          head.data = trimmed
          head.bytes = nb
          head.newlines = nn
        }
      } else {
        break
      }
    }
    while (chunks.length > 0 && totalBytes > maxBytes) {
      truncated = true
      const head = chunks[0]
      if (!head) break
      if (chunks.length > 1) {
        chunks.shift()
        totalBytes -= head.bytes
        totalNewlines -= head.newlines
      } else {
        const trimmed = desktopPtyTrimTailBytes(head.data, maxBytes)
        totalBytes = Buffer.byteLength(trimmed, "utf8")
        totalNewlines = desktopPtyCountNewlines(trimmed)
        if (!trimmed) chunks.shift()
        else {
          head.data = trimmed
          head.bytes = totalBytes
          head.newlines = totalNewlines
        }
        break
      }
    }
  }

  return {
    get seq() {
      return currentSeq
    },
    nextSeq() {
      currentSeq += 1
      return currentSeq
    },
    append(raw: string) {
      currentSeq += 1
      const seq = currentSeq
      if (!raw) return { seq, data: "" }
      let data = raw
      let bytes = Buffer.byteLength(data, "utf8")
      let newlines = desktopPtyCountNewlines(data)
      if (newlines > maxLines) {
        data = desktopPtyDropLeadingLines(data, newlines - maxLines)
        bytes = Buffer.byteLength(data, "utf8")
        newlines = desktopPtyCountNewlines(data)
        truncated = true
      }
      if (bytes > maxBytes) {
        data = desktopPtyTrimTailBytes(data, maxBytes)
        bytes = Buffer.byteLength(data, "utf8")
        newlines = desktopPtyCountNewlines(data)
        truncated = true
      }
      if (data.length > 0) {
        chunks.push({ seq, data, bytes, newlines })
        totalBytes += bytes
        totalNewlines += newlines
        evict()
      }
      return { seq, data: raw }
    },
    clear() {
      currentSeq += 1
      chunks = []
      totalBytes = 0
      totalNewlines = 0
      truncated = false
      return currentSeq
    },
    snapshot(inlineBudget = DESKTOP_PTY_INLINE_POLL_MAX_BYTES) {
      let history = chunks.map((c) => c.data).join("")
      let snapTruncated = truncated
      if (Buffer.byteLength(history, "utf8") > inlineBudget) {
        history = desktopPtyTrimTailBytes(history, inlineBudget)
        snapTruncated = true
      }
      return { history, seq: currentSeq, truncated: snapTruncated, totalLines: lineCount(), totalBytes }
    },
    sliceAfter(afterSeq: number) {
      if (afterSeq <= 0 || afterSeq > currentSeq) return { chunks: [], gap: true, seq: currentSeq }
      if (afterSeq === currentSeq) return { chunks: [], gap: false, seq: currentSeq }
      const oldest = chunks[0]
      if (oldest && afterSeq + 1 < oldest.seq && truncated) {
        return { chunks: [], gap: true, seq: currentSeq }
      }
      const out: Array<{ readonly seq: number; readonly data: string }> = []
      let bytes = 0
      for (const c of chunks) {
        if (c.seq > afterSeq) {
          bytes += c.bytes
          if (bytes > DESKTOP_PTY_INLINE_POLL_MAX_BYTES && out.length > 0) break
          out.push({ seq: c.seq, data: c.data })
        }
      }
      return { chunks: out, gap: false, seq: currentSeq }
    }
  }
}

const desktopPtyIsExecutable = (p: string): boolean => {
  if (!p || !path.isAbsolute(p)) return false
  try {
    fs.accessSync(p, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

const desktopPtyResolveShell = (): string => {
  const candidates = [
    String(process.env.SHELL || "").trim(),
    "/bin/zsh",
    "/bin/bash",
    "/usr/bin/zsh",
    "/usr/bin/bash",
    "/bin/sh"
  ]
  for (const c of candidates) {
    if (desktopPtyIsExecutable(c)) return c
  }
  return "/bin/sh"
}

const desktopPtyResolvePython = (): string => {
  const candidates = [
    String(process.env.OA_PTY_PYTHON_BIN || "").trim(),
    "/usr/bin/python3",
    "/opt/homebrew/bin/python3",
    "/usr/local/bin/python3"
  ]
  for (const c of candidates) {
    if (desktopPtyIsExecutable(c)) return c
  }
  return "python3"
}

export const createDesktopPtyManager = (opts: DesktopPtyManagerOptions = {}): DesktopPtyManager => {
  const sessions = new Map<string, Map<string, InternalPtyRecord>>()
  const counters = new Map<string, number>()
  const maxPerSession = opts.maxPerSession || DESKTOP_PTY_MAX_PER_SESSION
  const idleTimeoutMs = opts.idleTimeoutMs ?? DESKTOP_PTY_IDLE_TIMEOUT_MS
  const killGraceMs = opts.killGraceMs ?? 750
  let disposed = false

  const toInfo = (rec: InternalPtyRecord): DesktopPtyTerminalInfo => ({
    terminalId: rec.terminalId,
    sessionId: rec.sessionId,
    label: rec.label,
    cwd: rec.cwd,
    shell: rec.shell,
    cols: rec.cols,
    rows: rec.rows,
    pid: typeof rec.child.pid === "number" ? rec.child.pid : null,
    status: rec.status,
    exitCode: rec.exitCode,
    signal: rec.signal,
    createdAtMs: rec.createdAtMs,
    lastActivityMs: rec.lastActivityMs,
    seq: rec.scrollback.seq,
    plane: "desktop_host",
    ...(rec.splitParentId ? { splitParentId: rec.splitParentId } : {})
  })

  const emit = (rec: InternalPtyRecord, ev: DesktopPtyEvent): void => {
    for (const fn of rec.listeners) {
      try {
        fn(ev)
      } catch {
        // isolate listener error
      }
    }
  }

  const sendControl = (rec: InternalPtyRecord, msg: Record<string, unknown>): void => {
    if (rec.status !== "running" || rec.child.stdin.destroyed || !rec.child.stdin.writable) return
    try {
      rec.child.stdin.write(`${JSON.stringify(msg)}\n`)
    } catch {
      // ignore
    }
  }

  const terminateRec = async (rec: InternalPtyRecord): Promise<void> => {
    if (rec.closing) return
    rec.closing = true
    if (rec.status === "running") {
      await new Promise<void>((resolve) => {
        let done = false
        let timer: ReturnType<typeof setTimeout> | null = null
        const finish = (): void => {
          if (done) return
          done = true
          if (timer) clearTimeout(timer)
          resolve()
        }
        rec.exitWaiters.add(finish)
        sendControl(rec, { t: "k", s: "SIGTERM" })
        try {
          rec.child.kill("SIGTERM")
          rec.child.stdin.end()
        } catch {
          // ignore
        }
        timer = setTimeout(() => {
          try {
            rec.child.kill("SIGKILL")
          } catch {
            // ignore
          }
          setTimeout(finish, 80).unref?.()
        }, killGraceMs)
        timer.unref?.()
      })
    }
    rec.listeners.clear()
  }

  const reaper =
    idleTimeoutMs > 0
      ? setInterval(() => {
          const now = Date.now()
          for (const [sid, map] of sessions.entries()) {
            for (const [tid, rec] of map.entries()) {
              if (rec.listeners.size === 0 && now - rec.lastActivityMs >= idleTimeoutMs) {
                map.delete(tid)
                void terminateRec(rec)
              }
            }
            if (map.size === 0) sessions.delete(sid)
          }
        }, Math.min(60_000, Math.max(5_000, Math.floor(idleTimeoutMs / 4))))
      : null
  reaper?.unref?.()

  return {
    list(sessionId: string) {
      const map = sessions.get(sessionId)
      return {
        sessionId,
        plane: "desktop_host",
        terminals: map
          ? Array.from(map.values())
              .sort((a, b) => a.createdAtMs - b.createdAtMs)
              .map(toInfo)
          : []
      }
    },

    create({ sessionId, terminalId, label, cwd, cols, rows, splitParentId }) {
      if (disposed) {
        return { ok: false, status: 503, code: "pty_unattached", error: "Desktop PTY manager is shut down." }
      }
      let map = sessions.get(sessionId)
      if (!map) {
        map = new Map<string, InternalPtyRecord>()
        sessions.set(sessionId, map)
      }
      const reqTid = typeof terminalId === "string" ? terminalId.trim() : ""
      if (reqTid) {
        if (!DESKTOP_PTY_VALID_TID_RE.test(reqTid)) {
          return { ok: false, status: 400, code: "invalid_request", error: "Invalid terminalId." }
        }
        const existing = map.get(reqTid)
        if (existing && !existing.closing) {
          existing.lastActivityMs = Date.now()
          return { ok: true, terminal: toInfo(existing) }
        }
      }
      if (map.size >= maxPerSession) {
        return {
          ok: false,
          status: 429,
          code: "limit_reached",
          error: `Maximum of ${maxPerSession} terminals reached for this session.`
        }
      }
      const c = Math.max(10, Math.min(400, Math.floor(Number(cols) || 80)))
      const r = Math.max(4, Math.min(200, Math.floor(Number(rows) || 24)))
      const counter = (counters.get(sessionId) || 0) + 1
      counters.set(sessionId, counter)
      const tid = reqTid || `pty_${counter}_${randomBytes(4).toString("hex")}`
      const cleanLabel =
        String(label || "")
          .replace(/[\x00-\x1f\x7f]+/g, " ")
          .trim()
          .slice(0, 48) || `Shell ${counter}`
      const shell = desktopPtyResolveShell()
      const baseEnv: NodeJS.ProcessEnv = opts.parentEnv || process.env
      const childEnv = buildSanitizedDesktopChildEnv(
        baseEnv,
        {
          TERM: "xterm-256color",
          COLORTERM: "truecolor",
          LANG: baseEnv.LANG || "en_US.UTF-8",
          SHELL: shell,
          PWD: cwd,
          COLUMNS: String(c),
          LINES: String(r),
          SSH_CONNECTION: "1",
          OA_TERMINAL: "1",
          OA_TERMINAL_SESSION_ID: sessionId,
          OA_TERMINAL_ID: tid
        },
        { stripGoogleAppCredentials: true }
      )
      const child = spawn(
        desktopPtyResolvePython(),
        ["-u", "-c", DESKTOP_PYTHON_PTY_HELPER, shell, String(c), String(r), "-i"],
        { cwd, env: childEnv, stdio: ["pipe", "pipe", "pipe"] }
      )
      const now = Date.now()
      const rec: InternalPtyRecord = {
        terminalId: tid,
        sessionId,
        label: cleanLabel,
        cwd,
        shell,
        cols: c,
        rows: r,
        splitParentId:
          typeof splitParentId === "string" && DESKTOP_PTY_VALID_TID_RE.test(splitParentId)
            ? splitParentId
            : undefined,
        status: "running",
        exitCode: null,
        signal: null,
        createdAtMs: now,
        lastActivityMs: now,
        scrollback: createDesktopPtyScrollback(opts.maxScrollbackLines, opts.maxScrollbackBytes),
        child,
        listeners: new Set(),
        exitWaiters: new Set(),
        closing: false
      }
      const decoder = new TextDecoder("utf-8", { ignoreBOM: true })
      child.stdout.on("data", (buf: Buffer) => {
        const text = decoder.decode(buf, { stream: true })
        if (!text) return
        rec.lastActivityMs = Date.now()
        const entry = rec.scrollback.append(text)
        emit(rec, { type: "output", terminalId: tid, data: entry.data, seq: entry.seq })
      })
      child.stdout.on("error", () => undefined)
      child.stderr.on("error", () => undefined)
      child.stderr.resume()
      child.stdin.on("error", () => undefined)
      const finishExit = (code: number | null, sig: string | null): void => {
        if (rec.status === "exited") return
        const tail = decoder.decode()
        if (tail) {
          const entry = rec.scrollback.append(tail)
          emit(rec, { type: "output", terminalId: tid, data: entry.data, seq: entry.seq })
        }
        rec.status = "exited"
        rec.exitCode = code
        rec.signal = sig
        rec.lastActivityMs = Date.now()
        const seq = rec.scrollback.nextSeq()
        emit(rec, { type: "exited", terminalId: tid, exitCode: code, signal: sig, seq })
        for (const w of rec.exitWaiters) w()
        rec.exitWaiters.clear()
      }
      child.on("error", () => finishExit(1, null))
      child.on("close", (code: number | null, sig: NodeJS.Signals | null) => finishExit(code, sig))
      map.set(tid, rec)
      return { ok: true, terminal: toInfo(rec) }
    },

    async poll({ sessionId, terminalId, afterSeq = 0, waitMs = 0 }) {
      const rec = sessions.get(sessionId)?.get(terminalId)
      if (!rec) {
        return { ok: false, status: 404, code: "terminal_not_found", error: "Terminal not found." }
      }
      rec.lastActivityMs = Date.now()
      const after = Math.max(0, Math.floor(Number(afterSeq) || 0))
      const wait = Math.max(0, Math.min(10_000, Math.floor(Number(waitMs) || 0)))
      if (after <= 0) {
        const snap = rec.scrollback.snapshot()
        return {
          ok: true,
          data: {
            terminal: toInfo(rec),
            seq: snap.seq,
            events: [
              {
                type: "snapshot",
                terminal: toInfo(rec),
                history: snap.history,
                seq: snap.seq,
                truncated: snap.truncated
              }
            ]
          }
        }
      }
      const immediate = rec.scrollback.sliceAfter(after)
      if (immediate.gap) {
        const snap = rec.scrollback.snapshot()
        return {
          ok: true,
          data: {
            terminal: toInfo(rec),
            seq: snap.seq,
            events: [
              {
                type: "snapshot",
                terminal: toInfo(rec),
                history: snap.history,
                seq: snap.seq,
                truncated: snap.truncated
              }
            ]
          }
        }
      }
      if (immediate.chunks.length > 0 || rec.status === "exited" || wait === 0) {
        const events: DesktopPtyEvent[] = immediate.chunks.map((c) => ({
          type: "output",
          terminalId: rec.terminalId,
          data: c.data,
          seq: c.seq
        }))
        if (rec.status === "exited" && rec.scrollback.seq > after) {
          events.push({
            type: "exited",
            terminalId: rec.terminalId,
            exitCode: rec.exitCode,
            signal: rec.signal,
            seq: rec.scrollback.seq
          })
        }
        return { ok: true, data: { terminal: toInfo(rec), seq: rec.scrollback.seq, events } }
      }
      const events = await new Promise<DesktopPtyEvent[]>((resolve) => {
        const out: DesktopPtyEvent[] = []
        let settled = false
        let flushTimer: ReturnType<typeof setTimeout> | null = null
        const finish = (): void => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          if (flushTimer) clearTimeout(flushTimer)
          rec.listeners.delete(onEv)
          resolve(out)
        }
        const onEv = (ev: DesktopPtyEvent): void => {
          out.push(ev)
          if (ev.type === "exited" || ev.type === "cleared") {
            finish()
            return
          }
          if (!flushTimer) flushTimer = setTimeout(finish, 15)
        }
        const timer = setTimeout(finish, wait)
        rec.listeners.add(onEv)
      })
      return { ok: true, data: { terminal: toInfo(rec), seq: rec.scrollback.seq, events } }
    },

    input({ sessionId, terminalId, data, encoding = "utf8" }) {
      const rec = sessions.get(sessionId)?.get(terminalId)
      if (!rec) {
        return { ok: false, status: 404, code: "terminal_not_found", error: "Terminal not found." }
      }
      if (rec.status !== "running" || rec.closing) {
        return { ok: false, status: 409, code: "invalid_request", error: "Terminal process has exited." }
      }
      const raw = typeof data === "string" ? data : ""
      const buf = encoding === "base64" ? Buffer.from(raw, "base64") : Buffer.from(raw, "utf8")
      if (buf.length > DESKTOP_PTY_MAX_INPUT_BYTES) {
        return { ok: false, status: 413, code: "invalid_request", error: "Terminal input too large." }
      }
      rec.lastActivityMs = Date.now()
      if (buf.length > 0) sendControl(rec, { t: "i", b: buf.toString("base64") })
      return { ok: true, terminal: toInfo(rec) }
    },

    resize({ sessionId, terminalId, cols, rows }) {
      const rec = sessions.get(sessionId)?.get(terminalId)
      if (!rec) {
        return { ok: false, status: 404, code: "terminal_not_found", error: "Terminal not found." }
      }
      const c = Math.max(10, Math.min(400, Math.floor(Number(cols) || rec.cols)))
      const r = Math.max(4, Math.min(200, Math.floor(Number(rows) || rec.rows)))
      rec.lastActivityMs = Date.now()
      if (c !== rec.cols || r !== rec.rows) {
        rec.cols = c
        rec.rows = r
        if (rec.status === "running" && !rec.closing) {
          sendControl(rec, { t: "r", c, r })
        }
        const seq = rec.scrollback.nextSeq()
        emit(rec, { type: "resized", terminalId, cols: c, rows: r, seq })
      }
      return { ok: true, terminal: toInfo(rec) }
    },

    clear({ sessionId, terminalId }) {
      const rec = sessions.get(sessionId)?.get(terminalId)
      if (!rec) {
        return { ok: false, status: 404, code: "terminal_not_found", error: "Terminal not found." }
      }
      rec.lastActivityMs = Date.now()
      const seq = rec.scrollback.clear()
      emit(rec, { type: "cleared", terminalId, seq })
      return { ok: true, terminal: toInfo(rec) }
    },

    async close({ sessionId, terminalId }) {
      const map = sessions.get(sessionId)
      const rec = map?.get(terminalId)
      if (!rec) return { ok: true, closed: false }
      map?.delete(terminalId)
      if (map && map.size === 0) sessions.delete(sessionId)
      await terminateRec(rec)
      return { ok: true, closed: true }
    },

    async disposeAll() {
      disposed = true
      if (reaper) clearInterval(reaper)
      const all: InternalPtyRecord[] = []
      for (const map of sessions.values()) {
        for (const rec of map.values()) all.push(rec)
      }
      sessions.clear()
      counters.clear()
      await Promise.all(all.map(terminateRec))
    }
  }
}

export const defaultDesktopPtyManager: DesktopPtyManager = createDesktopPtyManager()

export const executeDesktopPtyCommand = async (
  command: unknown,
  {
    realRoots = [],
    admittedWorktreeRoots = [],
    worktreeOpts = undefined,
    ptyManager = defaultDesktopPtyManager
  }: ExecuteDesktopPtyCommandOptions = {}
): Promise<DesktopPtyCommandOutcome | null> => {
  if (typeof command !== "string" || !command.startsWith(DESKTOP_PTY_COMMAND_PREFIX)) {
    return null
  }
  const startedAt = Date.now()
  const wrap = (res: { readonly ok: boolean } & Record<string, unknown>): DesktopPtyCommandOutcome => ({
    refused: false,
    status: "completed",
    exitCode: res.ok ? 0 : 1,
    signal: null,
    stdout: `${JSON.stringify(res)}\n`,
    stderr: "",
    truncated: false,
    durationMs: Date.now() - startedAt
  })

  const rest = command.slice(DESKTOP_PTY_COMMAND_PREFIX.length).trim()
  let rawJson = rest
  if (rest.startsWith("b64:")) {
    const encoded = rest.slice(4)
    if (!/^[A-Za-z0-9_-]*$/.test(encoded)) {
      return wrap({ ok: false, action: "list", status: 400, code: "invalid_request", error: "Malformed base64url payload for __oa_pty__." })
    }
    try {
      rawJson = Buffer.from(encoded, "base64url").toString("utf8")
    } catch {
      return wrap({ ok: false, action: "list", status: 400, code: "invalid_request", error: "Malformed base64url payload for __oa_pty__." })
    }
  }

  let req: unknown
  try {
    req = JSON.parse(rawJson)
  } catch {
    return wrap({ ok: false, action: "list", status: 400, code: "invalid_request", error: "Malformed JSON payload for __oa_pty__." })
  }

  if (!isObj(req)) {
    return wrap({ ok: false, action: "list", status: 400, code: "invalid_request", error: "Invalid __oa_pty__ payload." })
  }

  const action = req.action
  const threadId = typeof req.threadId === "string" ? req.threadId.trim() : ""
  if (!threadId || !wsIsValidSessionId(threadId)) {
    return wrap({ ok: false, action: action || "list", status: 400, code: "invalid_request", error: "Invalid threadId." })
  }

  try {
    if (action === "list") {
      return wrap({ ok: true, action, data: ptyManager.list(threadId) })
    }
    if (action === "create") {
      let resolvedCwd = ""
      if (typeof req.cwd === "string" && req.cwd.trim().length > 0) {
        const requestedCwd = req.cwd.trim()
        const allAllowedRoots = [...realRoots, ...Array.from(admittedWorktreeRoots)]
        let realReq = ""
        try {
          realReq = await fs.promises.realpath(requestedCwd)
        } catch {
          return {
            refused: true,
            refusalCode: "outside_workspace",
            status: "refused",
            exitCode: 1,
            signal: null,
            stdout: `${JSON.stringify({ ok: false, action, status: 403, code: "forbidden", error: "Requested cwd does not exist or is outside allowed workspace roots." })}\n`,
            stderr: "",
            truncated: false,
            durationMs: Date.now() - startedAt
          }
        }
        const insideAny = allAllowedRoots.some((root) => wsIsInsideRealRoot(root, realReq))
        if (!insideAny) {
          return {
            refused: true,
            refusalCode: "outside_workspace",
            status: "refused",
            exitCode: 1,
            signal: null,
            stdout: `${JSON.stringify({ ok: false, action, status: 403, code: "forbidden", error: "Requested cwd is outside allowed workspace roots." })}\n`,
            stderr: "",
            truncated: false,
            durationMs: Date.now() - startedAt
          }
        }
        resolvedCwd = realReq
      } else {
        const target = await resolveDesktopWorkspaceRoot(req, {
          realRoots,
          admittedWorktreeRoots,
          worktreeOpts
        })
        if (!target.ok) {
          return wrap({
            ok: false,
            action,
            status: target.status || 403,
            code: target.code === "path_forbidden" || target.code === "symlink_escape" ? "forbidden" : "invalid_request",
            error: target.error || "Unable to resolve terminal workspace directory."
          })
        }
        resolvedCwd = target.realRoot
      }
      const created = ptyManager.create({
        sessionId: threadId,
        terminalId: req.terminalId,
        label: req.label,
        cwd: resolvedCwd,
        cols: req.cols,
        rows: req.rows,
        splitParentId: req.splitParentId
      })
      if (!created.ok) {
        return wrap({ ok: false, action, status: created.status, code: created.code, error: created.error })
      }
      return wrap({ ok: true, action, data: { terminal: created.terminal } })
    }
    const terminalId = typeof req.terminalId === "string" ? req.terminalId.trim() : ""
    if (!terminalId || !DESKTOP_PTY_VALID_TID_RE.test(terminalId)) {
      return wrap({ ok: false, action: action || "poll", status: 400, code: "invalid_request", error: "Invalid terminalId." })
    }
    if (action === "poll") {
      const polled = await ptyManager.poll({
        sessionId: threadId,
        terminalId,
        afterSeq: req.afterSeq,
        waitMs: req.waitMs
      })
      if (!polled.ok) {
        return wrap({ ok: false, action, status: polled.status, code: polled.code, error: polled.error })
      }
      return wrap({ ok: true, action, data: polled.data })
    }
    if (action === "input") {
      const res = ptyManager.input({
        sessionId: threadId,
        terminalId,
        data: req.data,
        encoding: req.encoding
      })
      if (!res.ok) return wrap({ ok: false, action, status: res.status, code: res.code, error: res.error })
      return wrap({ ok: true, action, data: { ok: true, terminal: res.terminal } })
    }
    if (action === "resize") {
      const res = ptyManager.resize({
        sessionId: threadId,
        terminalId,
        cols: req.cols,
        rows: req.rows
      })
      if (!res.ok) return wrap({ ok: false, action, status: res.status, code: res.code, error: res.error })
      return wrap({ ok: true, action, data: { ok: true, terminal: res.terminal } })
    }
    if (action === "clear") {
      const res = ptyManager.clear({ sessionId: threadId, terminalId })
      if (!res.ok) return wrap({ ok: false, action, status: res.status, code: res.code, error: res.error })
      return wrap({ ok: true, action, data: { ok: true, terminal: res.terminal } })
    }
    if (action === "close") {
      const res = await ptyManager.close({ sessionId: threadId, terminalId })
      return wrap({ ok: true, action, data: { ok: true, closed: res.closed, terminalId } })
    }
    return wrap({ ok: false, action: String(action || ""), status: 400, code: "invalid_request", error: "Unsupported __oa_pty__ action." })
  } catch (err) {
    return wrap({
      ok: false,
      action: String(action || ""),
      status: 500,
      code: "upstream_error",
      error: err instanceof Error ? err.message : String(err)
    })
  }
}
