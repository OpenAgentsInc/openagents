// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
import { execFile } from "node:child_process"
import { randomUUID } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import type {
  CanUseTool,
  Options as ClaudeSdkOptions,
  PermissionResult,
  Query as ClaudeSdkQuery,
  SDKMessage
} from "@anthropic-ai/claude-agent-sdk"
import {
  synthesizeUnifiedDiffFromSnapshots
} from "@openagentsinc/shared/provider-adapter-core.ts"
import type {
  EngineSubagentActivityDelta,
  EngineSubagentActivityItem,
  EngineSubagentDetail,
  EngineSubagentSnapshot,
  EngineSubagentStatus,
  ExternalSubagentAdapter,
  ExternalSubagentEvent
} from "../engine/engineTypes.ts"
import {
  buildAugmentedDeveloperPath,
  getFastFallbackShellEnv,
  resolveLoginShellEnv
} from "./shellEnv.ts"
import {
  CLAUDE_DELEGATE_MIN_MCP_INIT_VERSION,
  CLAUDE_DELEGATE_PERMISSION_PREFIX,
  CLAUDE_DELEGATE_RUNTIME_TAG,
  CLAUDE_DELEGATE_SUBAGENT_PREFIX,
  DEFAULT_CLAUDE_DELEGATE_CONFIG,
  DEFAULT_CLAUDE_DELEGATE_MAX_BUDGET_USD,
  DEFAULT_CLAUDE_DELEGATE_MAX_TURNS,
  type ClaudeDelegateConfig,
  type ClaudeDelegatePermissionMode,
  type ClaudeDelegateRunOutcome,
  type ClaudeDelegateRunRequest,
  type ClaudeDelegateStatus
} from "./claudeDelegateTypes.ts"

const execFileAsync = promisify(execFile)

export type CreateGitWorktreeFn = (
  cwd: string,
  branchName: string
) => Promise<{
  readonly ok: boolean
  readonly path?: string
  readonly branch?: string
  readonly error?: string
}>

async function defaultCreateGitWorktree(
  cwd: string,
  branchName: string
): Promise<{
  readonly ok: boolean
  readonly path?: string
  readonly branch?: string
  readonly error?: string
}> {
  const trimmed = branchName.trim()
  if (trimmed.startsWith("-")) {
    return { ok: false, error: "Worktree branch name cannot start with '-'." }
  }
  const clean = trimmed.replace(/[^a-zA-Z0-9._/-]/g, "-")
  if (!clean) return { ok: false, error: "Worktree branch name is required." }
  const slug = clean.replace(/[/]+/g, "-").slice(0, 48)
  const canonRoot = (() => {
    try {
      return fs.realpathSync(path.resolve(cwd))
    } catch {
      return path.resolve(cwd)
    }
  })()
  const parent = path.dirname(canonRoot)
  const base = path.basename(canonRoot)
  const targetDir = path.join(parent, `${base}-wt-${slug}`)
  if (fs.existsSync(targetDir)) {
    return { ok: false, error: `Worktree directory already exists: ${targetDir}` }
  }
  try {
    await execFileAsync(
      "git",
      [
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "filter.lfs.process=",
        "-c",
        "filter.lfs.smudge=",
        "-c",
        "filter.lfs.clean=",
        "worktree",
        "add",
        "-b",
        clean,
        targetDir
      ],
      {
        cwd: canonRoot,
        timeout: 8_000,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", SSH_CONNECTION: "1" }
      }
    )
    return { ok: true, path: targetDir, branch: clean }
  } catch (err) {
    const stderr =
      err && typeof err === "object" && "stderr" in err && typeof err.stderr === "string"
        ? err.stderr.trim()
        : ""
    return {
      ok: false,
      error: stderr || (err instanceof Error ? err.message : "git worktree add failed")
    }
  }
}

const NESTED_CLAUDE_ENV_KEYS = [
  "CLAUDECODE",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_SSE_PORT"
] as const

export interface ClaudeSdkModuleSubset {
  readonly query: (params: {
    prompt: string
    options?: ClaudeSdkOptions
  }) => ClaudeSdkQuery
  readonly startup?:
    | ((params?: {
        options?: ClaudeSdkOptions
        initializeTimeoutMs?: number
      }) => Promise<{
        readonly initializationResult?: (() => Promise<Record<string, unknown>>) | undefined
        readonly close?: (() => void) | undefined
      }>)
    | undefined
}

interface PendingPermissionEntry {
  readonly requestId: string
  readonly subagentId: string
  readonly toolName: string
  readonly input: Record<string, unknown>
  readonly suggestions: ReadonlyArray<unknown> | undefined
  readonly suppressAlwaysAllowRule: boolean
  readonly resolve: (result: PermissionResult) => void
}

interface TrackedClaudeRun {
  readonly id: string
  readonly conversationId: string
  readonly parentSessionId: string
  readonly description: string
  readonly prompt: string
  readonly directory: string
  readonly worktreePath: string | undefined
  readonly startedAtMs: number
  endedAtMs: number | null
  status: EngineSubagentStatus
  claudeSessionId: string | null
  toolCount: number
  currentAction: string
  waitingPermission: boolean
  reply: string
  errorText: string
  costUsd: number | undefined
  turns: number | undefined
  activity: Array<EngineSubagentActivityItem>
  nextActSeq: number
  sawStreamText: boolean
  sawStreamThinking: boolean
  readonly trackedToolNames: Map<
    string,
    {
      readonly name: string
      readonly command: string
      readonly synthesizedDiff?: string | undefined
    }
  >
  abortController: AbortController | null
  activeQuery: ClaudeSdkQuery | null
}

export interface ClaudeDelegateManagerDeps {
  readonly appVersion?: string | undefined
  readonly getConfig: () => ClaudeDelegateConfig
  readonly getApiKey: () => string | null
  readonly getDefaultCwd: () => string
  readonly getActiveConversationId: () => string
  readonly getActiveSessionId: () => string | null
  readonly getMcpServers?:
    | ((opts: {
        readonly repoRoot: string
        readonly parentSessionId: string
      }) => Readonly<Record<string, Record<string, unknown>>>)
    | undefined
  readonly nextTicket: () => number
  readonly emitEvent: (event: ExternalSubagentEvent) => void
  readonly onRunCompleted?: ((outcome: ClaudeDelegateRunOutcome, req: ClaudeDelegateRunRequest) => void) | undefined
  readonly resolveEnv?: (() => Promise<Record<string, string>>) | undefined
  readonly execVersion?: ((binaryPath: string, env: Record<string, string>) => Promise<string>) | undefined
  readonly createWorktree?: CreateGitWorktreeFn | undefined
  readonly loadSdk?: (() => Promise<ClaudeSdkModuleSubset>) | undefined
  readonly log?: ((level: "info" | "warn" | "error", message: string) => void) | undefined
}

export function parseSemverTriplet(raw: string | null | undefined): [number, number, number] | null {
  if (!raw) return null
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(raw)
  if (!match) return null
  return [
    Number.parseInt(match[1]!, 10),
    Number.parseInt(match[2]!, 10),
    Number.parseInt(match[3]!, 10)
  ]
}

export function isClaudeVersionAtLeast(
  version: string | null | undefined,
  minimum: string = CLAUDE_DELEGATE_MIN_MCP_INIT_VERSION
): boolean {
  const actual = parseSemverTriplet(version)
  const min = parseSemverTriplet(minimum)
  if (!actual || !min) return false
  if (actual[0] !== min[0]) return actual[0] > min[0]
  if (actual[1] !== min[1]) return actual[1] > min[1]
  return actual[2] >= min[2]
}

export function isExecutableFile(filePath: string): boolean {
  try {
    const stat = fs.statSync(filePath)
    if (!stat.isFile()) return false
    fs.accessSync(filePath, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

export function resolveClaudeBinaryPath(
  configuredPath: string | undefined,
  envPath: string | undefined,
  homeDir = os.homedir(),
  checkExecutable: (candidate: string) => boolean = isExecutableFile
): string | null {
  const custom = configuredPath?.trim() ?? ""
  if (custom.length > 0) {
    const expanded = custom.startsWith("~/") ? path.join(homeDir, custom.slice(2)) : custom
    if (checkExecutable(expanded)) return expanded
    return null
  }
  const binaryName = process.platform === "win32" ? "claude.exe" : "claude"
  const augmented = buildAugmentedDeveloperPath(envPath, homeDir)
  const sep = process.platform === "win32" ? ";" : ":"
  const seen = new Set<string>()
  const candidateDirs = [
    ...augmented.split(sep).map((s) => s.trim()).filter(Boolean),
    path.join(homeDir, ".claude", "local")
  ]
  for (const dir of candidateDirs) {
    if (seen.has(dir)) continue
    seen.add(dir)
    const candidate = path.join(dir, binaryName)
    if (checkExecutable(candidate)) return candidate
  }
  return null
}

export function detectLocalClaudeCliAuth(
  env: Record<string, string>,
  homeDir = os.homedir(),
  existsFn: (p: string) => boolean = (p) => fs.existsSync(p)
): boolean {
  const configDir = (env["CLAUDE_CONFIG_DIR"] ?? "").trim() || path.join(homeDir, ".claude")
  const candidates = [
    path.join(configDir, ".credentials.json"),
    path.join(configDir, "credentials.json"),
    path.join(configDir, "settings.json"),
    path.join(homeDir, ".claude.json")
  ]
  return candidates.some((candidate) => existsFn(candidate))
}

export function buildClaudeSubprocessEnv(opts: {
  readonly baseEnv: Record<string, string>
  readonly authMode: ClaudeDelegateConfig["authMode"]
  readonly apiKey: string | null
  readonly appVersion: string
  readonly disableNonessentialTraffic: boolean
}): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(opts.baseEnv)) {
    if (typeof v === "string") env[k] = v
  }
  for (const nestedKey of NESTED_CLAUDE_ENV_KEYS) {
    delete env[nestedKey]
  }
  env["CLAUDE_AGENT_SDK_CLIENT_APP"] = `openagents-desktop/${opts.appVersion}`
  if (opts.disableNonessentialTraffic) {
    env["CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"] = "1"
    env["DISABLE_TELEMETRY"] = "1"
  }
  if (opts.authMode === "api_key") {
    const cleanKey = opts.apiKey?.trim() ?? ""
    if (cleanKey.length > 0) {
      env["ANTHROPIC_API_KEY"] = cleanKey
    }
  } else {
    delete env["ANTHROPIC_API_KEY"]
    delete env["ANTHROPIC_BASE_URL"]
  }
  return env
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}

const summarizeToolCommand = (toolName: string, input: Record<string, unknown>): {
  readonly isView: boolean
  readonly command: string
  readonly filePath: string
} => {
  const lower = toolName.trim().toLowerCase()
  const filePath =
    (typeof input["file_path"] === "string" && input["file_path"].trim()) ||
    (typeof input["path"] === "string" && input["path"].trim()) ||
    (typeof input["pattern"] === "string" && input["pattern"].trim()) ||
    ""
  if (lower === "read" || lower === "glob" || lower === "grep") {
    return {
      isView: true,
      command: filePath ? `${toolName} ${filePath}` : toolName,
      filePath: filePath || "."
    }
  }
  if (lower === "bash" || lower === "powershell") {
    const cmd = typeof input["command"] === "string" ? input["command"].trim() : ""
    return {
      isView: false,
      command: cmd || toolName,
      filePath
    }
  }
  if (lower === "edit" || lower === "write" || lower === "notebookedit") {
    return {
      isView: false,
      command: filePath ? `${toolName} ${filePath}` : toolName,
      filePath
    }
  }
  const summary =
    (typeof input["description"] === "string" && input["description"].trim()) ||
    filePath ||
    toolName
  return {
    isView: false,
    command: summary.slice(0, 220),
    filePath
  }
}

const extractToolResultText = (content: unknown): string => {
  if (typeof content === "string") return content
  if (Array.isArray(content)) {
    const parts: Array<string> = []
    for (const block of content) {
      const rec = asRecord(block)
      if (rec["type"] === "text" && typeof rec["text"] === "string") {
        parts.push(rec["text"])
      }
    }
    return parts.join("\n")
  }
  return ""
}

const defaultLoadSdk = async (): Promise<ClaudeSdkModuleSubset> => {
  const mod = await import("@anthropic-ai/claude-agent-sdk")
  return {
    query: mod.query as ClaudeSdkModuleSubset["query"],
    startup: mod.startup as ClaudeSdkModuleSubset["startup"]
  }
}

const defaultExecVersion = async (
  binaryPath: string,
  env: Record<string, string>
): Promise<string> => {
  const { stdout, stderr } = await execFileAsync(binaryPath, ["--version"], {
    env,
    timeout: 8_000,
    maxBuffer: 256 * 1024,
    windowsHide: true
  })
  return (stdout || stderr || "").trim()
}

export class ClaudeDelegateManager implements ExternalSubagentAdapter {
  readonly idPrefix = CLAUDE_DELEGATE_SUBAGENT_PREFIX
  private readonly deps: ClaudeDelegateManagerDeps
  private readonly runs = new Map<string, TrackedClaudeRun>()
  private readonly pendingPermissions = new Map<string, PendingPermissionEntry>()
  private nextPermissionSeq = 1
  private closed = false

  constructor(deps: ClaudeDelegateManagerDeps) {
    this.deps = deps
  }

  getConfig(): ClaudeDelegateConfig {
    return {
      ...DEFAULT_CLAUDE_DELEGATE_CONFIG,
      ...this.deps.getConfig()
    }
  }

  getActiveRunCount(): number {
    let active = 0
    for (const run of this.runs.values()) {
      if (run.status === "running") active += 1
    }
    return active
  }

  private async resolveBaseEnv(): Promise<Record<string, string>> {
    if (this.deps.resolveEnv) return await this.deps.resolveEnv()
    try {
      return await resolveLoginShellEnv()
    } catch {
      return getFastFallbackShellEnv()
    }
  }

  async probe(opts?: { readonly runLiveStartupProbe?: boolean | undefined }): Promise<ClaudeDelegateStatus> {
    return await this.probeStatus(opts)
  }

  async probeStatus(opts?: { readonly runLiveStartupProbe?: boolean | undefined }): Promise<ClaudeDelegateStatus> {
    const checkedAtMs = Date.now()
    const cfg = this.getConfig()
    const baseEnv = await this.resolveBaseEnv()
    const apiKey = this.deps.getApiKey()?.trim() || ""
    const hasApiKey = apiKey.length > 0
    const hasLocalCliAuth = detectLocalClaudeCliAuth(baseEnv)
    const binaryPath = resolveClaudeBinaryPath(cfg.binaryPath, baseEnv["PATH"])
    const activeRuns = this.getActiveRunCount()

    if (!binaryPath) {
      return {
        enabled: cfg.enabled,
        configured: false,
        ready: false,
        binaryPath: null,
        detectedVersion: null,
        minMcpInitializeVersionMet: false,
        authMode: cfg.authMode,
        hasApiKey,
        hasLocalCliAuth,
        activeRuns,
        error: cfg.binaryPath.trim()
          ? `Configured Claude Code binary is not executable: ${cfg.binaryPath.trim()}`
          : "Claude Code CLI (`claude`) was not found in PATH. Install Claude Code or set a custom binary path.",
        checkedAtMs
      }
    }

    const authConfigured = cfg.authMode === "api_key" ? hasApiKey : hasLocalCliAuth
    let detectedVersion: string | null = null
    let versionError: string | null = null
    try {
      const env = buildClaudeSubprocessEnv({
        baseEnv,
        authMode: cfg.authMode,
        apiKey: apiKey || null,
        appVersion: this.deps.appVersion ?? "1.0.0",
        disableNonessentialTraffic: cfg.disableNonessentialTraffic !== false
      })
      const execVer = this.deps.execVersion ?? defaultExecVersion
      const rawVersion = await execVer(binaryPath, env)
      const parsed = parseSemverTriplet(rawVersion)
      detectedVersion = parsed ? `${parsed[0]}.${parsed[1]}.${parsed[2]}` : rawVersion || null
    } catch (err) {
      versionError = err instanceof Error ? err.message : String(err)
    }

    const minMcpInitializeVersionMet = isClaudeVersionAtLeast(detectedVersion)
    if (versionError) {
      return {
        enabled: cfg.enabled,
        configured: authConfigured,
        ready: false,
        binaryPath,
        detectedVersion,
        minMcpInitializeVersionMet,
        authMode: cfg.authMode,
        hasApiKey,
        hasLocalCliAuth,
        activeRuns,
        error: `Failed to execute Claude CLI (--version): ${versionError}`,
        checkedAtMs
      }
    }

    if (cfg.authMode === "api_key" && !hasApiKey) {
      return {
        enabled: cfg.enabled,
        configured: false,
        ready: false,
        binaryPath,
        detectedVersion,
        minMcpInitializeVersionMet,
        authMode: cfg.authMode,
        hasApiKey,
        hasLocalCliAuth,
        activeRuns,
        error: "API key mode selected, but no Anthropic API key is saved.",
        checkedAtMs
      }
    }

    if (opts?.runLiveStartupProbe) {
      try {
        const sdk = await (this.deps.loadSdk ?? defaultLoadSdk)()
        if (sdk.startup) {
          const env = buildClaudeSubprocessEnv({
            baseEnv,
            authMode: cfg.authMode,
            apiKey: apiKey || null,
            appVersion: this.deps.appVersion ?? "1.0.0",
            disableNonessentialTraffic: cfg.disableNonessentialTraffic !== false
          })
          const warm = await sdk.startup({
            initializeTimeoutMs: 12_000,
            options: {
              pathToClaudeCodeExecutable: binaryPath,
              cwd: this.deps.getDefaultCwd(),
              env,
              permissionMode: cfg.permissionMode,
              mcpServersDelivery: minMcpInitializeVersionMet ? "initialize" : "argv"
            }
          })
          try {
            if (warm.initializationResult) {
              await warm.initializationResult()
            }
          } finally {
            warm.close?.()
          }
        }
      } catch (err) {
        return {
          enabled: cfg.enabled,
          configured: authConfigured,
          ready: false,
          binaryPath,
          detectedVersion,
          minMcpInitializeVersionMet,
          authMode: cfg.authMode,
          hasApiKey,
          hasLocalCliAuth,
          activeRuns,
          error: `Claude Agent SDK startup probe failed: ${err instanceof Error ? err.message : String(err)}`,
          checkedAtMs
        }
      }
    }

    return {
      enabled: cfg.enabled,
      configured: authConfigured,
      ready: authConfigured,
      binaryPath,
      detectedVersion,
      minMcpInitializeVersionMet,
      authMode: cfg.authMode,
      hasApiKey,
      hasLocalCliAuth,
      activeRuns,
      error: authConfigured
        ? null
        : "Local Claude Code CLI login was not detected (~/.claude). Run `claude` once to sign in, or switch to API Key mode.",
      checkedAtMs
    }
  }

  snapshotRun(run: TrackedClaudeRun): EngineSubagentSnapshot {
    return {
      id: run.id,
      parentSessionId: run.parentSessionId,
      agent: "claude",
      title: run.description,
      description: run.description,
      prompt: run.prompt,
      directory: run.directory,
      status: run.status,
      startedAtMs: run.startedAtMs,
      endedAtMs: run.endedAtMs,
      toolCount: run.toolCount,
      currentAction: run.currentAction,
      waitingPermission: run.waitingPermission,
      reply: run.reply,
      errorText: run.errorText,
      runtime: CLAUDE_DELEGATE_RUNTIME_TAG,
      ...(run.costUsd !== undefined ? { costUsd: run.costUsd } : {}),
      ...(run.turns !== undefined ? { turns: run.turns } : {}),
      ...(run.worktreePath ? { worktreePath: run.worktreePath } : {})
    }
  }

  detailRun(run: TrackedClaudeRun): EngineSubagentDetail {
    return {
      ...this.snapshotRun(run),
      activity: [...run.activity]
    }
  }

  private emitActivity(run: TrackedClaudeRun, delta: EngineSubagentActivityDelta): void {
    this.applyDeltaToActivity(run, delta)
    this.deps.emitEvent({
      kind: "subagent_activity",
      subagentId: run.id,
      delta
    })
  }

  private emitUpdate(run: TrackedClaudeRun): void {
    this.deps.emitEvent({
      kind: "subagent_update",
      subagent: this.snapshotRun(run)
    })
  }

  private closeRunningThoughts(run: TrackedClaudeRun, nowMs: number): void {
    for (let i = 0; i < run.activity.length; i += 1) {
      const item = run.activity[i]
      if (item && item.kind === "thought" && item.running === true) {
        const dur =
          item.startedAtMs !== undefined && nowMs >= item.startedAtMs
            ? nowMs - item.startedAtMs
            : undefined
        run.activity[i] = {
          ...item,
          running: false,
          ...(dur !== undefined ? { durationMs: dur } : {})
        }
      }
    }
  }

  private applyDeltaToActivity(run: TrackedClaudeRun, delta: EngineSubagentActivityDelta): void {
    const now = Date.now()
    if (delta.kind === "thought") {
      const last = run.activity[run.activity.length - 1]
      if (last && last.kind === "thought" && last.running === true) {
        run.activity[run.activity.length - 1] = {
          ...last,
          text: `${last.text ?? ""}${delta.text}`
        }
      } else {
        run.nextActSeq += 1
        run.activity.push({
          id: `${run.id}-thought-${run.nextActSeq}`,
          kind: "thought",
          text: delta.text,
          running: true,
          startedAtMs: now
        })
      }
      return
    }
    this.closeRunningThoughts(run, now)
    if (delta.kind === "ask") {
      run.activity.push({
        id: delta.id,
        kind: "command",
        command: delta.command,
        path: delta.filePath || undefined,
        running: true,
        startedAtMs: now
      })
      return
    }
    if (delta.kind === "command") {
      const idx = run.activity.findIndex((item) => item.id === delta.id)
      const finished: EngineSubagentActivityItem = {
        id: delta.id,
        kind: "command",
        command: delta.command,
        exit: delta.exit,
        timedOut: delta.timed_out,
        output: delta.output,
        running: false
      }
      if (idx >= 0) run.activity[idx] = finished
      else run.activity.push(finished)
      return
    }
    if (delta.kind === "view") {
      run.activity.push({
        id: delta.id,
        kind: "view",
        path: delta.path,
        found: delta.found,
        running: false
      })
      return
    }
    if (delta.kind === "reply") {
      run.reply += delta.text
    }
  }

  /**
   * Projects a single `SDKMessage` emitted by `@anthropic-ai/claude-agent-sdk` into
   * OpenAgents `subagent_activity` / `subagent_update` events.
   */
  projectSdkMessage(run: TrackedClaudeRun, rawMessage: SDKMessage | Record<string, unknown>): void {
    const msg = asRecord(rawMessage)
    const msgType = typeof msg["type"] === "string" ? msg["type"] : ""
    const sid = typeof msg["session_id"] === "string" ? msg["session_id"].trim() : ""
    if (sid.length > 0 && !run.claudeSessionId) {
      run.claudeSessionId = sid
    }

    if (msgType === "system") {
      const subtype = typeof msg["subtype"] === "string" ? msg["subtype"] : ""
      if (subtype === "task_started") {
        const desc = typeof msg["description"] === "string" ? msg["description"].trim() : ""
        if (desc) {
          run.currentAction = desc.slice(0, 140)
          this.emitUpdate(run)
        }
      } else if (subtype === "task_notification") {
        const summary = typeof msg["summary"] === "string" ? msg["summary"].trim() : ""
        if (summary) {
          run.currentAction = summary.slice(0, 140)
          this.emitUpdate(run)
        }
      }
      return
    }

    if (msgType === "stream_event") {
      const ev = asRecord(msg["event"])
      if (ev["type"] === "content_block_delta") {
        const delta = asRecord(ev["delta"])
        if (delta["type"] === "thinking_delta" && typeof delta["thinking"] === "string" && delta["thinking"].length > 0) {
          run.sawStreamThinking = true
          run.currentAction = "Thinking…"
          this.emitActivity(run, { kind: "thought", text: delta["thinking"] })
          this.emitUpdate(run)
        } else if (delta["type"] === "text_delta" && typeof delta["text"] === "string" && delta["text"].length > 0) {
          run.sawStreamText = true
          run.currentAction = "Responding…"
          this.emitActivity(run, { kind: "reply", text: delta["text"] })
          this.emitUpdate(run)
        }
      }
      return
    }

    if (msgType === "tool_progress") {
      const toolName = typeof msg["tool_name"] === "string" ? msg["tool_name"] : "Tool"
      const desc = typeof msg["description"] === "string" ? msg["description"].trim() : ""
      run.currentAction = desc ? `${toolName}: ${desc.slice(0, 120)}` : `Running ${toolName}…`
      this.emitUpdate(run)
      return
    }

    if (msgType === "assistant") {
      const inner = asRecord(msg["message"])
      const blocks = Array.isArray(inner["content"]) ? inner["content"] : []
      let updated = false
      for (const block of blocks) {
        const rec = asRecord(block)
        const blockType = typeof rec["type"] === "string" ? rec["type"] : ""
        if (blockType === "thinking" && typeof rec["thinking"] === "string" && rec["thinking"].trim().length > 0) {
          if (!run.sawStreamThinking) {
            this.emitActivity(run, { kind: "thought", text: rec["thinking"] })
            updated = true
          }
        } else if (blockType === "text" && typeof rec["text"] === "string" && rec["text"].length > 0) {
          if (!run.sawStreamText) {
            this.emitActivity(run, { kind: "reply", text: rec["text"] })
            updated = true
          }
        } else if (blockType === "tool_use") {
          const toolId =
            (typeof rec["id"] === "string" && rec["id"].trim()) ||
            `${run.id}-tool-${++run.nextActSeq}`
          const toolName = typeof rec["name"] === "string" ? rec["name"].trim() : "Tool"
          const input = asRecord(rec["input"])
          const summary = summarizeToolCommand(toolName, input)
          let synthesizedDiff: string | undefined
          const lowerTool = toolName.toLowerCase()
          if (lowerTool === "edit") {
            const oldStr = typeof input["old_string"] === "string" ? input["old_string"] : ""
            const newStr = typeof input["new_string"] === "string" ? input["new_string"] : ""
            if ((oldStr || newStr) && summary.filePath) {
              synthesizedDiff = synthesizeUnifiedDiffFromSnapshots(summary.filePath, oldStr, newStr)
            }
          } else if (lowerTool === "write" && typeof input["content"] === "string" && summary.filePath) {
            let prevContent: string | null = null
            try {
              const candidate = path.isAbsolute(summary.filePath)
                ? summary.filePath
                : path.join(run.directory, summary.filePath)
              if (fs.existsSync(candidate) && fs.statSync(candidate).size <= 256 * 1024) {
                prevContent = fs.readFileSync(candidate, "utf8")
              }
            } catch {
              prevContent = null
            }
            synthesizedDiff = synthesizeUnifiedDiffFromSnapshots(
              summary.filePath,
              prevContent,
              input["content"]
            )
          }
          run.toolCount += 1
          run.currentAction = summary.command.slice(0, 140)
          run.trackedToolNames.set(toolId, {
            name: toolName,
            command: summary.command,
            ...(synthesizedDiff ? { synthesizedDiff } : {})
          })
          if (summary.isView) {
            this.emitActivity(run, {
              kind: "view",
              id: toolId,
              path: summary.filePath,
              found: true
            })
          } else {
            this.emitActivity(run, {
              kind: "ask",
              id: toolId,
              command: summary.command,
              filePath: summary.filePath
            })
          }
          updated = true
        }
      }
      run.sawStreamText = false
      run.sawStreamThinking = false
      if (updated) this.emitUpdate(run)
      return
    }

    if (msgType === "user") {
      const inner = asRecord(msg["message"])
      const blocks = Array.isArray(inner["content"]) ? inner["content"] : []
      let updated = false
      for (const block of blocks) {
        const rec = asRecord(block)
        if (rec["type"] !== "tool_result") continue
        const toolUseId = typeof rec["tool_use_id"] === "string" ? rec["tool_use_id"].trim() : ""
        const tracked = toolUseId ? run.trackedToolNames.get(toolUseId) : undefined
        if (!tracked) continue
        const isErr = rec["is_error"] === true
        const rawOut = extractToolResultText(rec["content"]).slice(0, 8000)
        const output = tracked.synthesizedDiff
          ? [rawOut, tracked.synthesizedDiff].filter(Boolean).join("\n")
          : rawOut
        if (tracked.name.toLowerCase() !== "read" && tracked.name.toLowerCase() !== "glob" && tracked.name.toLowerCase() !== "grep") {
          this.emitActivity(run, {
            kind: "command",
            id: toolUseId,
            command: tracked.command,
            exit: isErr ? 1 : 0,
            timed_out: false,
            output
          })
          updated = true
        }
      }
      if (updated) this.emitUpdate(run)
      return
    }

    if (msgType === "result") {
      const subtype = typeof msg["subtype"] === "string" ? msg["subtype"] : ""
      const isErr = msg["is_error"] === true || (subtype.length > 0 && subtype !== "success")
      const totalCost = typeof msg["total_cost_usd"] === "number" && Number.isFinite(msg["total_cost_usd"])
        ? msg["total_cost_usd"]
        : undefined
      const numTurns = typeof msg["num_turns"] === "number" && Number.isFinite(msg["num_turns"])
        ? msg["num_turns"]
        : undefined
      if (totalCost !== undefined) run.costUsd = (run.costUsd ?? 0) + totalCost
      if (numTurns !== undefined) run.turns = (run.turns ?? 0) + numTurns

      if (typeof msg["result"] === "string" && msg["result"].trim().length > 0) {
        if (run.reply.trim().length === 0) {
          this.emitActivity(run, { kind: "reply", text: msg["result"] })
        }
      }
      if (isErr) {
        const errs = Array.isArray(msg["errors"])
          ? msg["errors"].filter((v): v is string => typeof v === "string" && v.trim().length > 0)
          : []
        run.errorText = errs.join("; ") || (typeof msg["result"] === "string" ? msg["result"] : subtype || "Claude delegate run failed.")
        run.status = run.status === "stopped" ? "stopped" : "failed"
      } else if (run.status !== "stopped") {
        run.status = "completed"
      }
      run.endedAtMs = Date.now()
      run.currentAction = ""
      run.waitingPermission = false
      this.closeRunningThoughts(run, run.endedAtMs)
      this.emitActivity(run, {
        kind: "status",
        status: run.status,
        ...(run.errorText ? { errorText: run.errorText } : {})
      })
      this.emitUpdate(run)
    }
  }

  private createCanUseToolHandler(run: TrackedClaudeRun): CanUseTool {
    return async (toolName, input, options) => {
      if (options.signal.aborted || run.status === "stopped") {
        return { behavior: "deny", message: "Delegated Claude run was stopped." }
      }
      const requestId = `${CLAUDE_DELEGATE_PERMISSION_PREFIX}${this.nextPermissionSeq++}`
      const summary = summarizeToolCommand(toolName, input)
      const resources: Array<string> = []
      if (options.blockedPath) resources.push(options.blockedPath)
      else if (summary.filePath) resources.push(summary.filePath)
      else if (summary.command) resources.push(summary.command)

      const promptMessage =
        options.title?.trim() ||
        options.description?.trim() ||
        options.decisionReason?.trim() ||
        `Claude delegate requests ${toolName}: ${summary.command}`

      run.waitingPermission = true
      run.currentAction = `Waiting for approval (${toolName})…`
      this.emitUpdate(run)

      return await new Promise<PermissionResult>((resolve) => {
        const onAbort = () => {
          if (this.pendingPermissions.delete(requestId)) {
            run.waitingPermission = false
            this.emitUpdate(run)
            resolve({ behavior: "deny", message: "Aborted while waiting for approval." })
          }
        }
        options.signal.addEventListener("abort", onAbort, { once: true })

        this.pendingPermissions.set(requestId, {
          requestId,
          subagentId: run.id,
          toolName,
          input,
          suggestions: options.suggestions,
          suppressAlwaysAllowRule: options.suppressAlwaysAllowRule === true,
          resolve: (result) => {
            options.signal.removeEventListener("abort", onAbort)
            run.waitingPermission = false
            if (run.status === "running") {
              run.currentAction = `Running ${toolName}…`
            }
            this.emitUpdate(run)
            resolve(result)
          }
        })

        this.deps.emitEvent({
          kind: "permission_asked",
          id: requestId,
          sessionId: run.parentSessionId,
          action: options.displayName?.trim() || `claude:${toolName}`,
          resources: resources.length > 0 ? resources : [toolName],
          message: promptMessage,
          ...(run.conversationId ? { conversationId: run.conversationId } : {}),
          ...(options.defaultToNo === true ? { defaultToNo: true } : {}),
          ...(options.suppressAlwaysAllowRule === true ? { suppressAlwaysAllowRule: true } : {})
        })
      })
    }
  }

  private rejectPendingPermissionsForRun(subagentId: string, reason: string): void {
    for (const [reqId, entry] of [...this.pendingPermissions.entries()]) {
      if (entry.subagentId !== subagentId) continue
      this.pendingPermissions.delete(reqId)
      entry.resolve({ behavior: "deny", message: reason })
    }
  }

  async runTask(req: ClaudeDelegateRunRequest): Promise<ClaudeDelegateRunOutcome> {
    if (this.closed) {
      return {
        ok: false,
        subagentId: "",
        claudeSessionId: null,
        status: "failed",
        reply: "",
        errorText: "Claude delegate manager is closed.",
        cwd: req.cwd || this.deps.getDefaultCwd()
      }
    }

    const cfg = this.getConfig()
    if (!cfg.enabled) {
      return {
        ok: false,
        subagentId: "",
        claudeSessionId: null,
        status: "failed",
        reply: "",
        errorText: "Claude Code delegate is disabled. Enable it in Settings → External Delegates.",
        cwd: req.cwd || this.deps.getDefaultCwd()
      }
    }

    const baseCwd = (req.cwd?.trim() || this.deps.getDefaultCwd()).trim()
    const baseEnv = await this.resolveBaseEnv()
    const mergedBaseEnv = req.envOverrides ? { ...baseEnv, ...req.envOverrides } : baseEnv
    const apiKey = req.envOverrides?.["ANTHROPIC_API_KEY"]?.trim() || this.deps.getApiKey()?.trim() || ""
    const binaryPath = resolveClaudeBinaryPath(cfg.binaryPath, mergedBaseEnv["PATH"])
    if (!binaryPath) {
      return {
        ok: false,
        subagentId: "",
        claudeSessionId: null,
        status: "failed",
        reply: "",
        errorText:
          "Claude Code CLI (`claude`) was not found. Install Claude Code or configure its path in Settings → External Delegates.",
        cwd: baseCwd
      }
    }
    if (cfg.authMode === "api_key" && apiKey.length === 0) {
      return {
        ok: false,
        subagentId: "",
        claudeSessionId: null,
        status: "failed",
        reply: "",
        errorText:
          "Claude Code delegate is set to API Key mode, but no API key is configured in Settings → External Delegates.",
        cwd: baseCwd
      }
    }

    const env = {
      ...buildClaudeSubprocessEnv({
        baseEnv: mergedBaseEnv,
        authMode: cfg.authMode,
        apiKey: apiKey || null,
        appVersion: this.deps.appVersion ?? "1.0.0",
        disableNonessentialTraffic: cfg.disableNonessentialTraffic !== false
      }),
      SSH_CONNECTION: "1",
      GIT_TERMINAL_PROMPT: "0",
      ...(req.envOverrides ?? {})
    }

    let detectedVersion: string | null = null
    try {
      const rawVer = await (this.deps.execVersion ?? defaultExecVersion)(binaryPath, env)
      const parsed = parseSemverTriplet(rawVer)
      detectedVersion = parsed ? `${parsed[0]}.${parsed[1]}.${parsed[2]}` : null
    } catch {
      detectedVersion = null
    }
    const mcpServersDelivery = isClaudeVersionAtLeast(detectedVersion) ? "initialize" : "argv"

    // Optional git worktree isolation
    const useWorktree =
      req.worktree === true ||
      (typeof req.worktree === "string" && req.worktree.trim().length > 0) ||
      (req.worktree === undefined && cfg.worktreeByDefault)
    let effectiveCwd = baseCwd
    let worktreePath: string | undefined
    let projectConfigRoot: string | undefined
    if (useWorktree && !req.sessionId) {
      const branchSlug =
        typeof req.worktree === "string" && req.worktree.trim().length > 0
          ? req.worktree.trim()
          : `claude-delegate-${Date.now().toString(36)}`
      const wtFn = this.deps.createWorktree ?? defaultCreateGitWorktree
      const wtRes = await wtFn(baseCwd, branchSlug)
      if (wtRes.ok && wtRes.path) {
        effectiveCwd = wtRes.path
        worktreePath = wtRes.path
        projectConfigRoot = baseCwd
      } else {
        this.deps.log?.("warn", `Worktree creation skipped (${wtRes.error ?? "unknown"}); running in ${baseCwd}`)
      }
    }

    const conversationId = req.conversationId?.trim() || this.deps.getActiveConversationId()
    const parentSessionId =
      req.parentSessionId?.trim() ||
      this.deps.getActiveSessionId() ||
      conversationId

    // Check if resuming an existing tracked ext_claude_* subagent
    let run: TrackedClaudeRun
    let resumeClaudeSessionId: string | undefined
    const requestedSubagentId = req.sessionId?.trim() ?? ""
    if (requestedSubagentId.length > 0 && this.runs.has(requestedSubagentId)) {
      const existing = this.runs.get(requestedSubagentId)!
      if (!existing.claudeSessionId) {
        return {
          ok: false,
          subagentId: existing.id,
          claudeSessionId: null,
          status: "failed",
          reply: existing.reply,
          errorText: "Cannot resume Claude delegate run before its session ID was established.",
          cwd: existing.directory,
          worktreePath: existing.worktreePath
        }
      }
      run = existing
      resumeClaudeSessionId = existing.claudeSessionId
      effectiveCwd = existing.directory
      worktreePath = existing.worktreePath
      if (run.reply.trim().length > 0) {
        run.nextActSeq += 1
        run.activity.push({
          id: `${run.id}-said-${run.nextActSeq}`,
          kind: "said",
          text: run.reply.trim()
        })
        run.reply = ""
      }
      run.status = "running"
      run.endedAtMs = null
      run.errorText = ""
      run.currentAction = "Resuming Claude…"
      this.emitActivity(run, { kind: "status", status: "running" })
      this.emitUpdate(run)
    } else {
      const id = `${CLAUDE_DELEGATE_SUBAGENT_PREFIX}${randomUUID().slice(0, 12)}`
      run = {
        id,
        conversationId,
        parentSessionId,
        description: req.description.trim() || "Claude Code delegate",
        prompt: req.prompt.trim(),
        directory: effectiveCwd,
        worktreePath,
        startedAtMs: Date.now(),
        endedAtMs: null,
        status: "running",
        claudeSessionId: null,
        toolCount: 0,
        currentAction: "Starting Claude Code…",
        waitingPermission: false,
        reply: "",
        errorText: "",
        costUsd: undefined,
        turns: undefined,
        activity: [],
        nextActSeq: 0,
        sawStreamText: false,
        sawStreamThinking: false,
        trackedToolNames: new Map(),
        abortController: null,
        activeQuery: null
      }
      this.runs.set(id, run)
      this.deps.emitEvent({
        kind: "subagent_spawned",
        ticket: this.deps.nextTicket(),
        id: run.id,
        parentSessionId: run.parentSessionId,
        agent: "claude",
        description: run.description,
        prompt: run.prompt,
        directory: run.directory,
        status: "running",
        ...(conversationId ? { conversationId } : {})
      })
      this.emitUpdate(run)
    }

    const abortController = new AbortController()
    run.abortController = abortController

    const permissionMode: ClaudeDelegatePermissionMode = req.permissionMode ?? cfg.permissionMode
    const maxBudgetUsd =
      typeof req.maxBudgetUsd === "number" && Number.isFinite(req.maxBudgetUsd) && req.maxBudgetUsd > 0
        ? req.maxBudgetUsd
        : cfg.maxBudgetUsd > 0
          ? cfg.maxBudgetUsd
          : DEFAULT_CLAUDE_DELEGATE_MAX_BUDGET_USD
    const maxTurns =
      typeof req.maxTurns === "number" && Number.isFinite(req.maxTurns) && req.maxTurns > 0
        ? Math.floor(req.maxTurns)
        : cfg.maxTurns && cfg.maxTurns > 0
          ? Math.floor(cfg.maxTurns)
          : DEFAULT_CLAUDE_DELEGATE_MAX_TURNS
    const model = (req.model?.trim() || cfg.model.trim()) || undefined
    const resolvedMcpServers =
      req.mcpServers ??
      this.deps.getMcpServers?.({
        repoRoot: effectiveCwd,
        parentSessionId: run.parentSessionId
      })
    const disallowedSet = new Set<string>([
      "mcp__openagents__CreateSession",
      "mcp__openagents__CreateWorkspace",
      "mcp__openagents__DelegateToExternalAgent",
      ...(req.disallowedTools ?? [])
    ])
    if (permissionMode === "plan") {
      disallowedSet.add("Edit")
      disallowedSet.add("Write")
      disallowedSet.add("NotebookEdit")
    }

    const sdkOptions: ClaudeSdkOptions = {
      pathToClaudeCodeExecutable: binaryPath,
      cwd: effectiveCwd,
      ...(projectConfigRoot ? { projectConfigRoot } : {}),
      ...(req.additionalDirectories && req.additionalDirectories.length > 0
        ? { additionalDirectories: [...req.additionalDirectories] }
        : {}),
      env,
      abortController,
      permissionMode,
      maxBudgetUsd,
      maxTurns,
      includePartialMessages: true,
      mcpServersDelivery,
      ...(resolvedMcpServers && Object.keys(resolvedMcpServers).length > 0
        ? { mcpServers: resolvedMcpServers as NonNullable<ClaudeSdkOptions["mcpServers"]> }
        : {}),
      ...(req.systemPromptAppend
        ? {
            systemPrompt: {
              type: "preset",
              preset: "claude_code",
              append: req.systemPromptAppend
            }
          }
        : {}),
      ...(req.effort ? { effort: req.effort } : {}),
      disallowedTools: [...disallowedSet],
      ...(model ? { model } : {}),
      ...(resumeClaudeSessionId ? { resume: resumeClaudeSessionId } : {}),
      canUseTool: this.createCanUseToolHandler(run)
    }

    try {
      const sdk = await (this.deps.loadSdk ?? defaultLoadSdk)()
      const q = sdk.query({
        prompt: req.prompt.trim(),
        options: sdkOptions
      })
      run.activeQuery = q
      for await (const message of q) {
        this.projectSdkMessage(run, message)
      }
      if (run.status === "running") {
        run.status = "completed"
        run.endedAtMs = Date.now()
        run.currentAction = ""
        this.closeRunningThoughts(run, run.endedAtMs)
        this.emitActivity(run, { kind: "status", status: "completed" })
        this.emitUpdate(run)
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err)
      if (abortController.signal.aborted || run.status === "stopped") {
        run.status = "stopped"
        run.endedAtMs = Date.now()
        run.currentAction = ""
      } else {
        run.status = "failed"
        run.errorText = errMsg
        run.endedAtMs = Date.now()
        run.currentAction = ""
      }
      run.waitingPermission = false
      this.closeRunningThoughts(run, run.endedAtMs)
      this.emitActivity(run, {
        kind: "status",
        status: run.status,
        ...(run.errorText ? { errorText: run.errorText } : {})
      })
      this.emitUpdate(run)
    } finally {
      this.rejectPendingPermissionsForRun(run.id, "Delegated Claude run ended.")
      try {
        run.activeQuery?.close()
      } catch {
        // Ignore close errors
      }
      run.activeQuery = null
      run.abortController = null
      this.resolveIdleWaiters(run.id)
    }

    const finalStatus: "completed" | "failed" | "stopped" =
      run.status === "failed" ? "failed" : run.status === "stopped" ? "stopped" : "completed"
    const outcome: ClaudeDelegateRunOutcome = {
      ok: finalStatus === "completed",
      subagentId: run.id,
      claudeSessionId: run.claudeSessionId,
      status: finalStatus,
      reply: run.reply.trim(),
      errorText: run.errorText,
      cwd: run.directory,
      ...(run.worktreePath ? { worktreePath: run.worktreePath } : {}),
      ...(run.costUsd !== undefined ? { costUsd: run.costUsd } : {}),
      ...(run.turns !== undefined ? { turns: run.turns } : {})
    }

    this.deps.onRunCompleted?.(outcome, req)
    return outcome
  }

  // ---- ExternalSubagentAdapter Implementation ----

  listForConversation(conversationId: string): ReadonlyArray<EngineSubagentDetail> {
    const cleanConv = conversationId.trim()
    const items: Array<EngineSubagentDetail> = []
    for (const run of this.runs.values()) {
      if (cleanConv.length === 0 || run.conversationId === cleanConv) {
        items.push(this.detailRun(run))
      }
    }
    items.sort((a, b) => a.startedAtMs - b.startedAtMs)
    return items
  }

  getDetail(subagentId: string): EngineSubagentDetail | null {
    const run = this.runs.get(subagentId.trim())
    return run ? this.detailRun(run) : null
  }

  private readonly idleWaitersByRunId = new Map<string, Set<() => void>>()

  private resolveIdleWaiters(runId: string): void {
    const set = this.idleWaitersByRunId.get(runId)
    if (!set) return
    this.idleWaitersByRunId.delete(runId)
    for (const fn of set) fn()
  }

  async awaitIdle(subagentId: string): Promise<void> {
    const run = this.runs.get(subagentId.trim())
    if (!run || run.status !== "running") return
    await new Promise<void>((resolve) => {
      let set = this.idleWaitersByRunId.get(run.id)
      if (!set) {
        set = new Set()
        this.idleWaitersByRunId.set(run.id, set)
      }
      set.add(resolve)
    })
  }

  async stop(subagentId: string): Promise<{ readonly ok: boolean; readonly error?: string }> {
    const run = this.runs.get(subagentId.trim())
    if (!run) return { ok: false, error: `Unknown Claude delegate subagent: ${subagentId}` }
    run.status = "stopped"
    run.endedAtMs = Date.now()
    run.currentAction = ""
    run.waitingPermission = false
    this.rejectPendingPermissionsForRun(run.id, "Stopped by user.")
    try {
      await run.activeQuery?.interrupt().catch(() => undefined)
    } catch {
      // Ignore interrupt errors
    }
    try {
      run.abortController?.abort()
    } catch {
      // Ignore abort errors
    }
    try {
      run.activeQuery?.close()
    } catch {
      // Ignore close errors
    }
    this.closeRunningThoughts(run, run.endedAtMs)
    this.emitActivity(run, { kind: "status", status: "stopped" })
    this.emitUpdate(run)
    return { ok: true }
  }

  async sendMessage(
    subagentId: string,
    text: string
  ): Promise<{ readonly ok: boolean; readonly error?: string }> {
    const run = this.runs.get(subagentId.trim())
    if (!run) return { ok: false, error: `Unknown Claude delegate subagent: ${subagentId}` }
    const cleanText = text.trim()
    if (cleanText.length === 0) return { ok: false, error: "Message is required." }
    if (run.status === "running") {
      return { ok: false, error: "Claude delegate is currently running; wait for completion or stop it first." }
    }
    if (!run.claudeSessionId) {
      return { ok: false, error: "Claude session ID is unavailable for follow-up resume." }
    }
    void this.runTask({
      conversationId: run.conversationId,
      parentSessionId: run.parentSessionId,
      description: run.description,
      prompt: cleanText,
      cwd: run.directory,
      sessionId: run.id
    }).catch((err: unknown) => {
      this.deps.log?.(
        "error",
        `Claude delegate resume failed (${run.id}): ${err instanceof Error ? err.message : String(err)}`
      )
    })
    return { ok: true }
  }

  replyPermission(
    requestId: string,
    decision: "once" | "always" | "reject",
    _sessionId?: string,
    message?: string
  ): boolean {
    const entry = this.pendingPermissions.get(requestId.trim())
    if (!entry) return false
    this.pendingPermissions.delete(entry.requestId)
    if (decision === "reject") {
      entry.resolve({
        behavior: "deny",
        message: message?.trim() || "Denied by user in OpenAgents Desktop."
      })
      return true
    }
    const allowResult: PermissionResult =
      decision === "always" &&
      !entry.suppressAlwaysAllowRule &&
      entry.suggestions &&
      entry.suggestions.length > 0
        ? {
            behavior: "allow",
            updatedInput: entry.input,
            updatedPermissions: [...(entry.suggestions as NonNullable<Extract<PermissionResult, { behavior: "allow" }>["updatedPermissions"]>)]
          }
        : {
            behavior: "allow",
            updatedInput: entry.input
          }
    entry.resolve(allowResult)
    return true
  }

  async close(): Promise<void> {
    this.closed = true
    const runningIds = [...this.runs.values()]
      .filter((run) => run.status === "running")
      .map((run) => run.id)
    await Promise.allSettled(runningIds.map((id) => this.stop(id)))
    for (const [reqId, entry] of [...this.pendingPermissions.entries()]) {
      this.pendingPermissions.delete(reqId)
      entry.resolve({ behavior: "deny", message: "Application closing." })
    }
  }
}
