// Firm reason: 6 (Multi-tab interactive workspace shell terminal manager backed by crash-isolated pty-host process #14271).
import path from "node:path"
import {
  removeTerminalMirror,
  resolveOpenAgentsSessionsRoot,
  writeTerminalMirror
} from "@openagentsinc/agent/sessionArtifacts.ts"
import { getUserShell, resolveLoginShellEnv } from "../shell-env.ts"
import { PtyHostSupervisor } from "./ptyHostProcess.ts"

const MAX_SCROLLBACK_CHARS = 120_000
const MAX_TABS = 8

// Hidden OSC 777 telemetry emitted after interactive POSIX commands so `last_exit_code` and `cwd`
// stay live on `terminals/<tabId>.txt` without polluting visible terminal scrollback (#14255).
const OSC_777_TELEMETRY_RE =
  // eslint-disable-next-line no-control-regex
  /\x1B\]777;oa_rc=(-?\d+);cwd=([^\x07\x1B]*)(?:\x07|\x1B\\)/g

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
  readonly pid?: number | null
  readonly lastCommand?: string
  readonly startedAt?: string
  readonly exitCode?: number | null
}

interface InternalTab {
  readonly id: string
  name: string
  cwd: string
  shell: string
  running: boolean
  pid: number | null
  scrollback: string
  lastCommand: string
  startedAt: string
  exitCode: number | null
}

export interface DesktopTerminalMirrorOptions {
  readonly getSessionId?: (() => string | null) | undefined
  readonly sessionsDir?: string | undefined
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
  private readonly mirrorOptions?: DesktopTerminalMirrorOptions | undefined
  private readonly ptyHost: PtyHostSupervisor

  constructor(
    initialCwd: string,
    callbacks: DesktopTerminalCallbacks,
    mirrorOptions?: DesktopTerminalMirrorOptions
  ) {
    this.defaultCwd = initialCwd
    this.callbacks = callbacks
    this.mirrorOptions = mirrorOptions
    this.ptyHost = new PtyHostSupervisor({
      onData: (tabId, chunk) => {
        const tab = this.tabs.get(tabId)
        if (tab) this.pushOutput(tab, chunk)
      },
      onExit: (tabId, code) => {
        const tab = this.tabs.get(tabId)
        if (!tab) return
        tab.running = false
        tab.pid = null
        tab.exitCode = code
        this.syncTabMirror(tab)
        this.callbacks.onStatus({
          tabId: tab.id,
          name: tab.name,
          running: false,
          cwd: tab.cwd,
          shell: tab.shell,
          exitCode: code
        })
      },
      onHostCrash: () => {
        for (const tab of this.tabs.values()) {
          if (!tab.running) continue
          tab.running = false
          tab.pid = null
          tab.exitCode = -1
          this.syncTabMirror(tab)
          this.callbacks.onStatus({
            tabId: tab.id,
            name: tab.name,
            running: false,
            cwd: tab.cwd,
            shell: tab.shell,
            exitCode: -1
          })
        }
      }
    })
  }

  getPtyHostPid(): number | null {
    return this.ptyHost.getHostPid()
  }

  getPtyHostCrashCount(): number {
    return this.ptyHost.getCrashCount()
  }

  async pingPtyHost(): Promise<{ readonly pong: boolean; readonly pid: number }> {
    return await this.ptyHost.ping()
  }

  private resolveMirrorSessionId(explicitSessionId?: string): string {
    const cleanExplicit = explicitSessionId?.trim()
    if (cleanExplicit && cleanExplicit.length > 0) return cleanExplicit
    const dynamic = this.mirrorOptions?.getSessionId?.()?.trim()
    return dynamic && dynamic.length > 0 ? dynamic : "desktop"
  }

  private syncTabMirror(tab: InternalTab, explicitSessionId?: string): void {
    try {
      writeTerminalMirror({
        sessionId: this.resolveMirrorSessionId(explicitSessionId),
        shellId: tab.id,
        pid: tab.pid,
        cwd: tab.cwd,
        active: tab.running,
        lastCommand: tab.lastCommand,
        lastExitCode: tab.exitCode,
        startedAt: tab.startedAt,
        scrollback: tab.scrollback,
        sessionsRoot: resolveOpenAgentsSessionsRoot(this.mirrorOptions?.sessionsDir)
      })
    } catch {
      // Mirror I/O errors must never disrupt interactive terminal usage.
    }
  }

  syncAllMirrors(explicitSessionId?: string): void {
    for (const tab of this.tabs.values()) {
      this.syncTabMirror(tab, explicitSessionId)
    }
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

  private snapshotTab(tab: InternalTab): TerminalTabSnapshot {
    return {
      id: tab.id,
      name: tab.name,
      running: tab.running,
      cwd: tab.cwd,
      shell: tab.shell,
      scrollback: tab.scrollback,
      pid: tab.pid,
      lastCommand: tab.lastCommand,
      startedAt: tab.startedAt,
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
    return tab ? tab.running : false
  }

  getStatus(tabId?: string): { readonly tabId: string; readonly name: string; readonly running: boolean; readonly cwd: string; readonly shell: string } {
    const tab = this.resolveTab(tabId)
    if (!tab) {
      return { tabId: "", name: "Terminal 1", running: false, cwd: this.defaultCwd, shell: getUserShell() }
    }
    return {
      tabId: tab.id,
      name: tab.name,
      running: tab.running,
      cwd: tab.cwd,
      shell: tab.shell
    }
  }

  private pushOutput(tab: InternalTab, raw: string): void {
    let sawTelemetry = false
    let m: RegExpExecArray | null
    OSC_777_TELEMETRY_RE.lastIndex = 0
    while ((m = OSC_777_TELEMETRY_RE.exec(raw)) !== null) {
      const rc = Number.parseInt(m[1] ?? "", 10)
      if (Number.isFinite(rc)) {
        tab.exitCode = rc
        sawTelemetry = true
      }
      const nextCwd = (m[2] ?? "").trim()
      if (nextCwd.length > 0) {
        tab.cwd = nextCwd
        sawTelemetry = true
      }
    }
    const text = stripTerminalAnsi(raw)
    if (!text) {
      if (sawTelemetry) this.syncTabMirror(tab)
      return
    }
    tab.scrollback += text
    if (tab.scrollback.length > MAX_SCROLLBACK_CHARS) {
      tab.scrollback = tab.scrollback.slice(-MAX_SCROLLBACK_CHARS)
    }
    this.syncTabMirror(tab)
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
      running: false,
      pid: null,
      scrollback: "",
      lastCommand: "",
      startedAt: new Date().toISOString(),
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
      running: tab.running,
      cwd: tab.cwd,
      shell: tab.shell,
      exitCode: tab.exitCode
    })
    return true
  }

  closeTab(tabId: string): boolean {
    const tab = this.tabs.get(tabId)
    if (!tab) return false
    tab.running = false
    tab.pid = null
    void this.ptyHost.killSession(tabId)
    removeTerminalMirror(
      this.resolveMirrorSessionId(),
      tabId,
      resolveOpenAgentsSessionsRoot(this.mirrorOptions?.sessionsDir)
    )
    this.tabs.delete(tabId)
    if (this.activeTabId === tabId) {
      const next = this.tabs.values().next().value as InternalTab | undefined
      this.activeTabId = next?.id ?? null
    }
    return true
  }

  private async spawnInTab(tab: InternalTab): Promise<void> {
    if (tab.running) return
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

    const spawned = await this.ptyHost.spawnSession({
      tabId: tab.id,
      command,
      args,
      cwd: tab.cwd,
      env: termEnv
    })
    tab.running = true
    tab.pid = spawned.pid
    tab.startedAt = new Date().toISOString()
    this.syncTabMirror(tab)
    this.callbacks.onStatus({
      tabId: tab.id,
      name: tab.name,
      running: true,
      cwd: tab.cwd,
      shell: tab.shell
    })
  }

  async ensureStarted(cwd?: string, tabId?: string): Promise<TerminalTabSnapshot> {
    if (cwd) this.defaultCwd = cwd
    const tab = this.resolveTab(tabId)
    if (!tab) {
      return this.createTab(cwd ?? this.defaultCwd)
    }
    if (cwd && cwd !== tab.cwd) {
      tab.cwd = cwd
      tab.running = false
      tab.pid = null
      await this.ptyHost.killSession(tab.id)
    }
    this.activeTabId = tab.id
    await this.spawnInTab(tab)
    return this.snapshotTab(tab)
  }

  async resize(cols: number, rows: number, tabId?: string): Promise<void> {
    const tab = this.resolveTab(tabId)
    if (!tab || !tab.running) return
    await this.ptyHost.resize(tab.id, cols, rows)
  }

  async write(input: string, tabId?: string): Promise<void> {
    let tab = this.resolveTab(tabId)
    if (!tab) {
      await this.createTab(this.defaultCwd)
      tab = this.resolveTab()
    }
    if (!tab) return
    if (!tab.running) {
      await this.spawnInTab(tab)
    }
    const trimmed = input.replace(/\r?\n$/, "")
    if (trimmed.length > 0) {
      tab.lastCommand = trimmed
      this.pushOutput(tab, `$ ${trimmed}\n`)
    }
    const shellBase = path.basename(tab.shell).toLowerCase()
    const isPosixShell = shellBase === "zsh" || shellBase === "bash" || shellBase === "sh"
    const canProbeExit =
      process.platform !== "win32" &&
      isPosixShell &&
      /\r?\n$/.test(input) &&
      trimmed.length > 0 &&
      !trimmed.includes("\n") &&
      !/[\\'"]$/.test(trimmed) &&
      !/<<|^\s*exit\b/.test(trimmed)
    const wireInput = canProbeExit
      ? `${trimmed}\n__oa_rc=$?; printf '\\033]777;oa_rc=%d;cwd=%s\\007' "$__oa_rc" "$PWD"; (exit "$__oa_rc")\n`
      : input
    await this.ptyHost.write(tab.id, wireInput)
  }

  interrupt(tabId?: string): void {
    const tab = this.resolveTab(tabId)
    if (!tab || !tab.running) return
    this.pushOutput(tab, "^C\n")
    void this.ptyHost.interrupt(tab.id)
  }

  clear(tabId?: string): void {
    const tab = this.resolveTab(tabId)
    if (tab) {
      tab.scrollback = ""
      this.syncTabMirror(tab)
    }
  }

  async restart(cwd?: string, tabId?: string): Promise<TerminalTabSnapshot> {
    if (cwd) this.defaultCwd = cwd
    const tab = this.resolveTab(tabId)
    if (!tab) {
      return this.createTab(cwd ?? this.defaultCwd)
    }
    tab.running = false
    tab.pid = null
    await this.ptyHost.killSession(tab.id)
    tab.scrollback = ""
    if (cwd) tab.cwd = cwd
    await this.spawnInTab(tab)
    return this.snapshotTab(tab)
  }

  async kill(): Promise<void> {
    const sid = this.resolveMirrorSessionId()
    const root = resolveOpenAgentsSessionsRoot(this.mirrorOptions?.sessionsDir)
    for (const tab of this.tabs.values()) {
      tab.running = false
      tab.pid = null
      removeTerminalMirror(sid, tab.id, root)
    }
    this.tabs.clear()
    this.activeTabId = null
    await this.ptyHost.shutdown()
  }
}
