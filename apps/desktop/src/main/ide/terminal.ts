// Firm reason: 6 (Multi-tab interactive workspace shell terminal manager modeled on OpenCode gui-plugins/src/terminal).
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import path from "node:path"
import { getUserShell, resolveLoginShellEnv } from "../shell-env.ts"

const MAX_SCROLLBACK_CHARS = 120_000
const MAX_TABS = 8

// Strip ANSI escape sequences for clean monochrome @effect/ui terminal display while keeping text/newlines crisp.
const ANSI_ESCAPE_RE =
  // eslint-disable-next-line no-control-regex
  /\x1B(?:\][^\x07\x1B]*(?:\x07|\x1B\\)|\[[0-?]*[ -/]*[@-~]|[@-Z\\-_])/g

export function stripTerminalAnsi(raw: string): string {
  return raw.replace(ANSI_ESCAPE_RE, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n")
}

export interface TerminalTabSnapshot {
  readonly id: string
  readonly name: string
  readonly running: boolean
  readonly cwd: string
  readonly shell: string
  readonly scrollback: string
  readonly exitCode?: number | null
}

interface InternalTab {
  readonly id: string
  name: string
  cwd: string
  shell: string
  proc: ChildProcessWithoutNullStreams | null
  scrollback: string
  exitCode: number | null
}

export interface DesktopTerminalCallbacks {
  readonly onData: (chunk: string, tabId: string) => void
  readonly onStatus: (status: {
    readonly tabId: string
    readonly name: string
    readonly running: boolean
    readonly cwd: string
    readonly shell: string
    readonly exitCode?: number | null
  }) => void
}

export class DesktopTerminalManager {
  private readonly tabs = new Map<string, InternalTab>()
  private activeTabId: string | null = null
  private nextTabNum = 1
  private defaultCwd: string
  private readonly callbacks: DesktopTerminalCallbacks

  constructor(initialCwd: string, callbacks: DesktopTerminalCallbacks) {
    this.defaultCwd = initialCwd
    this.callbacks = callbacks
  }

  private resolveTab(tabId?: string): InternalTab | null {
    if (tabId && this.tabs.has(tabId)) return this.tabs.get(tabId)!
    if (this.activeTabId && this.tabs.has(this.activeTabId)) return this.tabs.get(this.activeTabId)!
    const first = this.tabs.values().next().value as InternalTab | undefined
    if (first) {
      this.activeTabId = first.id
      return first
    }
    return null
  }

  private isTabRunning(tab: InternalTab): boolean {
    return tab.proc !== null && tab.proc.exitCode === null && tab.proc.signalCode === null
  }

  private snapshotTab(tab: InternalTab): TerminalTabSnapshot {
    return {
      id: tab.id,
      name: tab.name,
      running: this.isTabRunning(tab),
      cwd: tab.cwd,
      shell: tab.shell,
      scrollback: tab.scrollback,
      exitCode: tab.exitCode
    }
  }

  listTabs(): ReadonlyArray<TerminalTabSnapshot> {
    return Array.from(this.tabs.values()).map((t) => this.snapshotTab(t))
  }

  getActiveTabId(): string | null {
    return this.activeTabId
  }

  getScrollback(tabId?: string): string {
    return this.resolveTab(tabId)?.scrollback ?? ""
  }

  isRunning(tabId?: string): boolean {
    const tab = this.resolveTab(tabId)
    return tab ? this.isTabRunning(tab) : false
  }

  getStatus(tabId?: string): { readonly tabId: string; readonly name: string; readonly running: boolean; readonly cwd: string; readonly shell: string } {
    const tab = this.resolveTab(tabId)
    if (!tab) {
      return { tabId: "", name: "Terminal 1", running: false, cwd: this.defaultCwd, shell: getUserShell() }
    }
    return {
      tabId: tab.id,
      name: tab.name,
      running: this.isTabRunning(tab),
      cwd: tab.cwd,
      shell: tab.shell
    }
  }

  private pushOutput(tab: InternalTab, raw: string): void {
    const text = stripTerminalAnsi(raw)
    if (!text) return
    tab.scrollback += text
    if (tab.scrollback.length > MAX_SCROLLBACK_CHARS) {
      tab.scrollback = tab.scrollback.slice(-MAX_SCROLLBACK_CHARS)
    }
    this.callbacks.onData(text, tab.id)
  }

  async createTab(cwd?: string, name?: string): Promise<TerminalTabSnapshot> {
    if (this.tabs.size >= MAX_TABS) {
      const existing = this.resolveTab()!
      return this.snapshotTab(existing)
    }
    const num = this.nextTabNum++
    const id = `term-${num}`
    const tab: InternalTab = {
      id,
      name: name?.trim() || `Terminal ${num}`,
      cwd: cwd ?? this.defaultCwd,
      shell: getUserShell(),
      proc: null,
      scrollback: "",
      exitCode: null
    }
    this.tabs.set(id, tab)
    this.activeTabId = id
    await this.spawnInTab(tab)
    return this.snapshotTab(tab)
  }

  renameTab(tabId: string, nextName: string): boolean {
    const tab = this.tabs.get(tabId)
    const clean = nextName.trim().slice(0, 32)
    if (!tab || !clean) return false
    tab.name = clean
    this.callbacks.onStatus({
      tabId: tab.id,
      name: tab.name,
      running: this.isTabRunning(tab),
      cwd: tab.cwd,
      shell: tab.shell,
      exitCode: tab.exitCode
    })
    return true
  }

  closeTab(tabId: string): boolean {
    const tab = this.tabs.get(tabId)
    if (!tab) return false
    this.killTabProc(tab)
    this.tabs.delete(tabId)
    if (this.activeTabId === tabId) {
      const next = this.tabs.values().next().value as InternalTab | undefined
      this.activeTabId = next?.id ?? null
    }
    return true
  }

  private killTabProc(tab: InternalTab): void {
    const child = tab.proc
    tab.proc = null
    if (!child) return
    try {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGTERM")
      }
    } catch {
      // ignore
    }
  }

  private async spawnInTab(tab: InternalTab): Promise<void> {
    if (this.isTabRunning(tab)) return
    const env = await resolveLoginShellEnv()
    const shell = getUserShell()
    tab.shell = shell
    tab.exitCode = null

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
      args = base === "zsh" || base === "bash" || base === "sh" ? ["-s"] : []
    }

    const child = spawn(command, args, {
      cwd: tab.cwd,
      env: termEnv,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true
    })
    tab.proc = child
    this.callbacks.onStatus({
      tabId: tab.id,
      name: tab.name,
      running: true,
      cwd: tab.cwd,
      shell: tab.shell
    })

    child.stdout.on("data", (buf: Buffer) => this.pushOutput(tab, buf.toString("utf8")))
    child.stderr.on("data", (buf: Buffer) => this.pushOutput(tab, buf.toString("utf8")))

    child.on("close", (code) => {
      if (tab.proc === child) {
        tab.proc = null
      }
      tab.exitCode = code
      this.callbacks.onStatus({
        tabId: tab.id,
        name: tab.name,
        running: false,
        cwd: tab.cwd,
        shell: tab.shell,
        exitCode: code
      })
    })

    child.on("error", (err) => {
      this.pushOutput(tab, `\n[terminal error: ${err.message}]\n`)
      if (tab.proc === child) {
        tab.proc = null
      }
      tab.exitCode = 1
      this.callbacks.onStatus({
        tabId: tab.id,
        name: tab.name,
        running: false,
        cwd: tab.cwd,
        shell: tab.shell,
        exitCode: 1
      })
    })
  }

  async ensureStarted(cwd?: string, tabId?: string): Promise<TerminalTabSnapshot> {
    if (cwd) this.defaultCwd = cwd
    let tab = this.resolveTab(tabId)
    if (!tab) {
      return this.createTab(cwd ?? this.defaultCwd)
    }
    if (cwd && cwd !== tab.cwd) {
      tab.cwd = cwd
      this.killTabProc(tab)
    }
    this.activeTabId = tab.id
    await this.spawnInTab(tab)
    return this.snapshotTab(tab)
  }

  async write(input: string, tabId?: string): Promise<void> {
    let tab = this.resolveTab(tabId)
    if (!tab) {
      await this.createTab(this.defaultCwd)
      tab = this.resolveTab()
    }
    if (!tab) return
    if (!this.isTabRunning(tab)) {
      await this.spawnInTab(tab)
    }
    if (tab.proc && !tab.proc.stdin.destroyed) {
      const trimmed = input.replace(/\r?\n$/, "")
      if (trimmed.length > 0) {
        this.pushOutput(tab, `$ ${trimmed}\n`)
      }
      tab.proc.stdin.write(input)
    }
  }

  interrupt(tabId?: string): void {
    const tab = this.resolveTab(tabId)
    if (!tab || !tab.proc || !this.isTabRunning(tab)) return
    try {
      this.pushOutput(tab, "^C\n")
      if (process.platform !== "win32") {
        tab.proc.kill("SIGINT")
      } else if (!tab.proc.stdin.destroyed) {
        tab.proc.stdin.write("\x03")
      }
    } catch {
      // ignore signal races
    }
  }

  clear(tabId?: string): void {
    const tab = this.resolveTab(tabId)
    if (tab) tab.scrollback = ""
  }

  async restart(cwd?: string, tabId?: string): Promise<TerminalTabSnapshot> {
    if (cwd) this.defaultCwd = cwd
    const tab = this.resolveTab(tabId)
    if (!tab) {
      return this.createTab(cwd ?? this.defaultCwd)
    }
    this.killTabProc(tab)
    tab.scrollback = ""
    if (cwd) tab.cwd = cwd
    await this.spawnInTab(tab)
    return this.snapshotTab(tab)
  }

  kill(): void {
    for (const tab of this.tabs.values()) {
      this.killTabProc(tab)
    }
    this.tabs.clear()
    this.activeTabId = null
  }
}
