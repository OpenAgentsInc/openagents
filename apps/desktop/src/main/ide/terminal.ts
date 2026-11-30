// Firm reason: 6 (Electron main-process interactive workspace shell terminal manager).
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import path from "node:path"
import { getUserShell, resolveLoginShellEnv } from "../shell-env.ts"

const MAX_SCROLLBACK_CHARS = 120_000

// Strip ANSI escape sequences for clean monochrome @effect/ui terminal display while keeping text/newlines crisp.
const ANSI_ESCAPE_RE =
  // eslint-disable-next-line no-control-regex
  /\x1B(?:\][^\x07\x1B]*(?:\x07|\x1B\\)|\[[0-?]*[ -/]*[@-~]|[@-Z\\-_])/g

export function stripTerminalAnsi(raw: string): string {
  return raw.replace(ANSI_ESCAPE_RE, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n")
}

export interface DesktopTerminalCallbacks {
  readonly onData: (chunk: string) => void
  readonly onStatus: (status: {
    readonly running: boolean
    readonly cwd: string
    readonly shell: string
    readonly exitCode?: number | null
  }) => void
}

export class DesktopTerminalManager {
  private proc: ChildProcessWithoutNullStreams | null = null
  private cwd: string
  private shellPath: string
  private scrollback = ""
  private readonly callbacks: DesktopTerminalCallbacks

  constructor(initialCwd: string, callbacks: DesktopTerminalCallbacks) {
    this.cwd = initialCwd
    this.shellPath = getUserShell()
    this.callbacks = callbacks
  }

  getScrollback(): string {
    return this.scrollback
  }

  isRunning(): boolean {
    return this.proc !== null && this.proc.exitCode === null && this.proc.signalCode === null
  }

  getStatus(): { readonly running: boolean; readonly cwd: string; readonly shell: string } {
    return { running: this.isRunning(), cwd: this.cwd, shell: this.shellPath }
  }

  clear(): void {
    this.scrollback = ""
  }

  private pushOutput(raw: string): void {
    const text = stripTerminalAnsi(raw)
    if (!text) return
    this.scrollback += text
    if (this.scrollback.length > MAX_SCROLLBACK_CHARS) {
      this.scrollback = this.scrollback.slice(-MAX_SCROLLBACK_CHARS)
    }
    this.callbacks.onData(text)
  }

  async ensureStarted(cwd?: string): Promise<void> {
    if (cwd && cwd !== this.cwd) {
      this.cwd = cwd
      if (this.isRunning()) {
        this.kill()
      }
    }
    if (this.isRunning()) return

    const env = await resolveLoginShellEnv()
    const shell = getUserShell()
    this.shellPath = shell

    const termEnv: Record<string, string> = {
      ...env,
      TERM: "xterm-256color",
      CLICOLOR: "0",
      NO_COLOR: "1",
      PAGER: "cat"
    }

    let command = shell
    let args: Array<string> = []

    if (process.platform === "win32") {
      command = process.env["COMSPEC"] || "powershell.exe"
      args = command.toLowerCase().includes("powershell") ? ["-NoLogo", "-NoExit"] : []
    } else {
      const base = path.basename(shell).toLowerCase()
      // `-s` reads commands cleanly from piped stdin and flushes stdout/stderr immediately on macOS & Linux.
      args = base === "zsh" || base === "bash" || base === "sh" ? ["-s"] : []
    }

    const child = spawn(command, args, {
      cwd: this.cwd,
      env: termEnv,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true
    })
    this.proc = child
    this.callbacks.onStatus({ running: true, cwd: this.cwd, shell: this.shellPath })

    child.stdout.on("data", (buf: Buffer) => this.pushOutput(buf.toString("utf8")))
    child.stderr.on("data", (buf: Buffer) => this.pushOutput(buf.toString("utf8")))

    child.on("close", (code) => {
      if (this.proc === child) {
        this.proc = null
      }
      this.callbacks.onStatus({ running: false, cwd: this.cwd, shell: this.shellPath, exitCode: code })
    })

    child.on("error", (err) => {
      this.pushOutput(`\n[terminal error: ${err.message}]\n`)
      if (this.proc === child) {
        this.proc = null
      }
      this.callbacks.onStatus({ running: false, cwd: this.cwd, shell: this.shellPath, exitCode: 1 })
    })
  }

  async write(input: string): Promise<void> {
    if (!this.isRunning()) {
      await this.ensureStarted()
    }
    if (this.proc && !this.proc.stdin.destroyed) {
      const trimmed = input.replace(/\r?\n$/, "")
      if (trimmed.length > 0) {
        this.pushOutput(`$ ${trimmed}\n`)
      }
      this.proc.stdin.write(input)
    }
  }

  interrupt(): void {
    if (!this.proc || !this.isRunning()) return
    try {
      this.pushOutput("^C\n")
      if (process.platform !== "win32") {
        this.proc.kill("SIGINT")
      } else if (!this.proc.stdin.destroyed) {
        this.proc.stdin.write("\x03")
      }
    } catch {
      // ignore signal races
    }
  }

  async restart(cwd?: string): Promise<void> {
    this.kill()
    this.clear()
    await this.ensureStarted(cwd ?? this.cwd)
  }

  kill(): void {
    const child = this.proc
    this.proc = null
    if (!child) return
    try {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGTERM")
      }
    } catch {
      // ignore
    }
  }
}
