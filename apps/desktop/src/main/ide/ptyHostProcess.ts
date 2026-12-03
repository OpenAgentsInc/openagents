// Firm reason: 6 (Crash-isolated pty-host child process supervisor for interactive Desktop terminals #14271).
/**
 * Crash-Isolated `pty-host` Process Supervisor (`#14271`).
 *
 * Runs interactive terminal child shells inside a dedicated out-of-process worker
 * (`ELECTRON_RUN_AS_NODE=1`) communicating via NDJSON RPC (`spawn`, `write`, `resize`,
 * `interrupt`, `kill`, `ping`, `shutdown`). Killing or crashing `pty-host` never crashes
 * the Electron main process and automatically recovers on subsequent terminal operations.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"

export interface PtyHostSpawnParams {
  readonly tabId: string
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly cwd: string
  readonly env: Readonly<Record<string, string>>
  readonly cols?: number | undefined
  readonly rows?: number | undefined
}

export interface PtyHostCallbacks {
  readonly onData: (tabId: string, chunk: string) => void
  readonly onExit: (tabId: string, code: number | null) => void
  readonly onHostCrash?: ((info: { readonly pid: number | null; readonly code: number | null; readonly signal: NodeJS.Signals | null }) => void) | undefined
}

const PTY_HOST_DAEMON_SOURCE = `
const { spawn } = require("node:child_process");
const readline = require("node:readline");

const sessions = new Map();
let daemonClosing = false;

function send(frame) {
  try {
    process.stdout.write(JSON.stringify(frame) + "\\n");
  } catch (_) {}
}

function isGroupAlive(pid) {
  if (process.platform === "win32" || typeof pid !== "number" || pid <= 1) return false;
  try {
    process.kill(-pid, 0);
    return true;
  } catch (_) {
    return false;
  }
}

function signalProcessGroup(child, sig) {
  if (!child) return;
  const pid = child.pid;
  if (process.platform !== "win32" && typeof pid === "number" && pid > 1) {
    try {
      process.kill(-pid, sig);
      return;
    } catch (_) {}
  }
  try {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill(sig);
    }
  } catch (_) {}
}

function terminateEntry(tabId, graceMs) {
  const entry = sessions.get(tabId);
  if (!entry) return Promise.resolve(false);
  sessions.delete(tabId);
  const child = entry.child;
  const pid = child.pid;
  signalProcessGroup(child, "SIGTERM");
  const waitMs = typeof graceMs === "number" ? graceMs : 150;
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (isGroupAlive(pid) || (child.exitCode === null && child.signalCode === null)) {
        signalProcessGroup(child, "SIGKILL");
      }
      resolve(true);
    };
    const timer = setTimeout(() => {
      signalProcessGroup(child, "SIGKILL");
      finish();
    }, waitMs);
    if (timer.unref) timer.unref();
    if ((child.exitCode !== null || child.signalCode !== null) && !isGroupAlive(pid)) {
      clearTimeout(timer);
      settled = true;
      resolve(true);
      return;
    }
    child.once("close", () => {
      if (!isGroupAlive(pid)) {
        clearTimeout(timer);
        settled = true;
        resolve(true);
      }
    });
  });
}

function terminateAllAndExit() {
  if (daemonClosing) return;
  daemonClosing = true;
  const tabIds = Array.from(sessions.keys());
  Promise.allSettled(tabIds.map((tabId) => terminateEntry(tabId, 150))).finally(() => {
    process.exit(0);
  });
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("close", terminateAllAndExit);
process.stdin.on("end", terminateAllAndExit);

rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req;
  try {
    req = JSON.parse(trimmed);
  } catch (_) {
    return;
  }
  const { id, op } = req;
  try {
    if (op === "ping") {
      send({ type: "res", id, ok: true, result: { pong: true, pid: process.pid } });
      return;
    }
    if (op === "spawn") {
      void terminateEntry(req.tabId, 100).then(() => {
        try {
          const child = spawn(req.command, Array.isArray(req.args) ? req.args : [], {
            cwd: req.cwd,
            env: req.env,
            stdio: ["pipe", "pipe", "pipe"],
            detached: process.platform !== "win32",
            windowsHide: true
          });
          const entry = { child, cols: req.cols || 120, rows: req.rows || 32 };
          sessions.set(req.tabId, entry);
          child.stdout.on("data", (buf) => {
            send({ type: "data", tabId: req.tabId, chunk: buf.toString("utf8") });
          });
          child.stderr.on("data", (buf) => {
            send({ type: "data", tabId: req.tabId, chunk: buf.toString("utf8") });
          });
          child.on("close", (code) => {
            if (sessions.get(req.tabId) === entry) {
              sessions.delete(req.tabId);
            }
            send({ type: "exit", tabId: req.tabId, code: typeof code === "number" ? code : null });
          });
          child.on("error", (err) => {
            send({ type: "data", tabId: req.tabId, chunk: "\\n[terminal error: " + err.message + "]\\n" });
            if (sessions.get(req.tabId) === entry) {
              sessions.delete(req.tabId);
            }
            send({ type: "exit", tabId: req.tabId, code: 1 });
          });
          send({ type: "res", id, ok: true, result: { pid: child.pid ?? null } });
        } catch (spawnErr) {
          send({ type: "res", id, ok: false, error: spawnErr && spawnErr.message ? spawnErr.message : String(spawnErr) });
        }
      });
      return;
    }
    if (op === "write") {
      const entry = sessions.get(req.tabId);
      if (entry && !entry.child.stdin.destroyed) {
        entry.child.stdin.write(String(req.data || ""));
        send({ type: "res", id, ok: true, result: { written: true } });
      } else {
        send({ type: "res", id, ok: false, error: "Tab not running" });
      }
      return;
    }
    if (op === "resize") {
      const entry = sessions.get(req.tabId);
      if (entry) {
        entry.cols = Number(req.cols) || entry.cols;
        entry.rows = Number(req.rows) || entry.rows;
      }
      send({ type: "res", id, ok: true, result: { resized: Boolean(entry) } });
      return;
    }
    if (op === "interrupt") {
      const entry = sessions.get(req.tabId);
      if (entry && entry.child.exitCode === null && entry.child.signalCode === null) {
        if (process.platform !== "win32") {
          signalProcessGroup(entry.child, "SIGINT");
        } else if (!entry.child.stdin.destroyed) {
          entry.child.stdin.write("\\x03");
        }
      }
      send({ type: "res", id, ok: true, result: { interrupted: true } });
      return;
    }
    if (op === "kill") {
      void terminateEntry(req.tabId, 150).then((existed) => {
        send({ type: "res", id, ok: true, result: { killed: existed } });
      });
      return;
    }
    if (op === "shutdown") {
      daemonClosing = true;
      const tabIds = Array.from(sessions.keys());
      void Promise.allSettled(tabIds.map((tabId) => terminateEntry(tabId, 150))).finally(() => {
        send({ type: "res", id, ok: true, result: { shutdown: true } });
        setImmediate(() => process.exit(0));
      });
      return;
    }
    send({ type: "res", id, ok: false, error: "Unknown op: " + String(op) });
  } catch (err) {
    send({ type: "res", id, ok: false, error: err && err.message ? err.message : String(err) });
  }
});
`

export class PtyHostSupervisor {
  private proc: ChildProcessWithoutNullStreams | null = null
  private stdoutBuffer = ""
  private nextReqId = 1
  private shuttingDown = false
  private crashCount = 0
  private readonly callbacks: PtyHostCallbacks
  private readonly pending = new Map<
    number,
    {
      readonly resolve: (res: Record<string, unknown>) => void
      readonly reject: (err: Error) => void
      readonly timer: ReturnType<typeof setTimeout>
    }
  >()

  constructor(callbacks: PtyHostCallbacks) {
    this.callbacks = callbacks
  }

  getHostPid(): number | null {
    return this.proc?.pid ?? null
  }

  getCrashCount(): number {
    return this.crashCount
  }

  private ensureProcess(): ChildProcessWithoutNullStreams {
    if (this.proc && this.proc.exitCode === null && this.proc.signalCode === null) {
      return this.proc
    }
    this.shuttingDown = false
    const child = spawn(process.execPath, ["-e", PTY_HOST_DAEMON_SOURCE], {
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: "1"
      },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true
    })
    child.unref()
    this.proc = child
    this.stdoutBuffer = ""

    child.stdout.on("data", (chunk: Buffer) => {
      this.stdoutBuffer += chunk.toString("utf8")
      let nl = this.stdoutBuffer.indexOf("\n")
      while (nl >= 0) {
        const line = this.stdoutBuffer.slice(0, nl).trim()
        this.stdoutBuffer = this.stdoutBuffer.slice(nl + 1)
        if (line.length > 0) {
          this.handleDaemonFrame(line)
        }
        nl = this.stdoutBuffer.indexOf("\n")
      }
    })

    child.on("close", (code, signal) => {
      const wasActive = this.proc === child
      const crashedUnexpectedly = !this.shuttingDown
      if (wasActive) {
        this.proc = null
      }
      for (const [, waiter] of this.pending.entries()) {
        clearTimeout(waiter.timer)
        waiter.reject(
          new Error(`pty-host exited (code=${String(code)}, signal=${String(signal)})`)
        )
      }
      this.pending.clear()
      if (crashedUnexpectedly) {
        this.crashCount += 1
        this.callbacks.onHostCrash?.({
          pid: child.pid ?? null,
          code,
          signal
        })
      }
    })

    child.on("error", () => {
      if (this.proc === child) {
        this.proc = null
      }
    })

    return child
  }

  private handleDaemonFrame(rawLine: string): void {
    let msg: Record<string, unknown>
    try {
      msg = JSON.parse(rawLine) as Record<string, unknown>
    } catch {
      return
    }
    const frameType = msg["type"]
    if (frameType === "res" && typeof msg["id"] === "number") {
      const waiter = this.pending.get(msg["id"])
      if (!waiter) return
      this.pending.delete(msg["id"])
      clearTimeout(waiter.timer)
      if (msg["ok"] === true) {
        waiter.resolve((msg["result"] as Record<string, unknown>) ?? {})
      } else {
        waiter.reject(new Error(String(msg["error"] ?? "pty-host RPC failed")))
      }
      return
    }
    if (frameType === "data" && typeof msg["tabId"] === "string" && typeof msg["chunk"] === "string") {
      this.callbacks.onData(msg["tabId"], msg["chunk"])
      return
    }
    if (frameType === "exit" && typeof msg["tabId"] === "string") {
      const code = typeof msg["code"] === "number" ? msg["code"] : null
      this.callbacks.onExit(msg["tabId"], code)
    }
  }

  private request(payload: Record<string, unknown>, timeoutMs = 5_000): Promise<Record<string, unknown>> {
    const child = this.ensureProcess()
    const id = this.nextReqId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`pty-host request "${String(payload["op"])}" timed out after ${timeoutMs} ms.`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      child.stdin.write(`${JSON.stringify({ ...payload, id })}\n`, (err) => {
        if (err) {
          this.pending.delete(id)
          clearTimeout(timer)
          reject(err)
        }
      })
    })
  }

  async ping(): Promise<{ readonly pong: boolean; readonly pid: number }> {
    const res = await this.request({ op: "ping" }, 3_000)
    return {
      pong: Boolean(res["pong"]),
      pid: typeof res["pid"] === "number" ? res["pid"] : -1
    }
  }

  async spawnSession(params: PtyHostSpawnParams): Promise<{ readonly pid: number | null }> {
    const res = await this.request({
      op: "spawn",
      tabId: params.tabId,
      command: params.command,
      args: params.args,
      cwd: params.cwd,
      env: params.env,
      cols: params.cols ?? 120,
      rows: params.rows ?? 32
    })
    return {
      pid: typeof res["pid"] === "number" ? res["pid"] : null
    }
  }

  async write(tabId: string, data: string): Promise<void> {
    await this.request({ op: "write", tabId, data })
  }

  async resize(tabId: string, cols: number, rows: number): Promise<void> {
    await this.request({ op: "resize", tabId, cols, rows })
  }

  async interrupt(tabId: string): Promise<void> {
    await this.request({ op: "interrupt", tabId }).catch(() => undefined)
  }

  async killSession(tabId: string): Promise<void> {
    if (!this.proc) return
    await this.request({ op: "kill", tabId }).catch(() => undefined)
  }

  closeHostStdinForTests(): void {
    this.shuttingDown = true
    if (this.proc && !this.proc.stdin.destroyed) {
      this.proc.stdin.end()
    }
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true
    const child = this.proc
    this.proc = null
    for (const [, waiter] of this.pending.entries()) {
      clearTimeout(waiter.timer)
      waiter.reject(new Error("pty-host supervisor shutdown"))
    }
    this.pending.clear()
    if (!child || child.exitCode !== null || child.signalCode !== null) return

    await new Promise<void>((resolve) => {
      let settled = false
      const done = () => {
        if (settled) return
        settled = true
        clearTimeout(termTimer)
        clearTimeout(killTimer)
        resolve()
      }
      const termTimer = setTimeout(() => {
        try {
          if (child.exitCode === null && child.signalCode === null) {
            child.kill("SIGTERM")
          }
        } catch {
          // ignore
        }
      }, 300)
      termTimer.unref?.()
      const killTimer = setTimeout(() => {
        try {
          if (child.exitCode === null && child.signalCode === null) {
            child.kill("SIGKILL")
          }
        } catch {
          // ignore
        }
        done()
      }, 600)
      killTimer.unref?.()
      child.once("close", done)
      try {
        if (!child.stdin.destroyed) {
          child.stdin.write(`${JSON.stringify({ id: 0, op: "shutdown" })}\n`)
          child.stdin.end()
        } else {
          child.kill("SIGTERM")
        }
      } catch {
        try {
          child.kill("SIGTERM")
        } catch {
          // ignore
        }
        done()
      }
    })
  }
}
