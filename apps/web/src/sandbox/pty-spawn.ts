/**
 * POSIX PTY spawn driver for the ACP client `terminal/*` capability
 * (`src/acp/capabilities/terminalBridge.ts`) and terminal auth
 * (`src/acp/capabilities/terminalAuth.ts`).
 *
 * Spawns a real POSIX PTY through stdlib Python 3 (`pty.openpty()` +
 * `termios.TIOCSWINSZ` + `SIGWINCH` + process-group `SIGTERM`/`SIGKILL`
 * teardown), so it works the same on Linux and macOS without a native addon.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { accessSync, constants as fsConstants } from "node:fs"
import path from "node:path"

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
