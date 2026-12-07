// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
import { execFile } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import type {
  Options as ClaudeSdkOptions,
  Query as ClaudeSdkQuery
} from "@anthropic-ai/claude-agent-sdk"
import { synthesizeUnifiedDiffFromSnapshots } from "@openagentsinc/shared/provider-adapter-core.ts"
import type {
  EngineSubagentActivityDelta,
  EngineSubagentActivityItem
} from "../engine/engineTypes.ts"
import {
  CLAUDE_DELEGATE_MIN_MCP_INIT_VERSION,
  type ClaudeDelegateConfig
} from "./claudeDelegateTypes.ts"
import { buildAugmentedDeveloperPath } from "./shellEnv.ts"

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

export async function defaultCreateGitWorktree(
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

export const asClaudeRecord = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}

export const summarizeClaudeToolCommand = (
  toolName: string,
  input: Record<string, unknown>
): {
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

export const extractClaudeToolResultText = (content: unknown): string => {
  if (typeof content === "string") return content
  if (Array.isArray(content)) {
    const parts: Array<string> = []
    for (const block of content) {
      const rec = asClaudeRecord(block)
      if (rec["type"] === "text" && typeof rec["text"] === "string") {
        parts.push(rec["text"])
      }
    }
    return parts.join("\n")
  }
  return ""
}

export const defaultLoadClaudeSdk = async (): Promise<ClaudeSdkModuleSubset> => {
  const mod = await import("@anthropic-ai/claude-agent-sdk")
  return {
    query: mod.query as ClaudeSdkModuleSubset["query"],
    startup: mod.startup as ClaudeSdkModuleSubset["startup"]
  }
}

export const defaultExecClaudeVersion = async (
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

const CLAUDE_SKILL_MENTION_RE = /(?:^|\s)\$([a-zA-Z][a-zA-Z0-9_-]*)(?=\s|$|[.,!?;:)])/
const CLAUDE_LEADING_SKILL_RE = /^\$([a-zA-Z][a-zA-Z0-9_-]*)(?=\s|$)/

export const hasClaudeSkillMention = (text: string): boolean => {
  if (!text) return false
  if (text.includes("$$")) {
    const strippedMath = text.replace(/\$\$[\s\S]*?\$\$/g, " ")
    return CLAUDE_SKILL_MENTION_RE.test(strippedMath)
  }
  return CLAUDE_SKILL_MENTION_RE.test(text)
}

export const normalizeClaudeTurnStartSkillPrompt = (text: string): string =>
  text.trim().replace(CLAUDE_LEADING_SKILL_RE, "/$1")

export const isClaudeConversationNotFoundError = (errOrText: unknown): boolean => {
  if (!errOrText) return false
  const msg = errOrText instanceof Error ? errOrText.message : String(errOrText)
  return (
    /\bno\s+conversation\s+found\s+with\s+session\s+id\b/i.test(msg) ||
    /\bconversation\s+not\s+found\b/i.test(msg) ||
    /\bsession\s+(?:id\s+)?not\s+found\b/i.test(msg) ||
    /\bcould\s+not\s+find\s+(?:conversation|session)\b/i.test(msg)
  )
}

export const closeClaudeRunningThoughts = (
  activity: Array<EngineSubagentActivityItem>,
  nowMs: number,
  opts?: { readonly incomplete?: boolean | undefined }
): void => {
  for (let i = 0; i < activity.length; i += 1) {
    const item = activity[i]
    if (item && item.kind === "thought" && item.running === true) {
      const dur =
        item.startedAtMs !== undefined && nowMs >= item.startedAtMs
          ? nowMs - item.startedAtMs
          : undefined
      const markIncomplete = opts?.incomplete === true
      const prevText = item.text ?? ""
      const nextText =
        markIncomplete && !prevText.endsWith("[incomplete]")
          ? `${prevText}${prevText && !/\s$/.test(prevText) ? " " : ""}[incomplete]`
          : prevText
      activity[i] = {
        ...item,
        text: nextText,
        running: false,
        ...(dur !== undefined ? { durationMs: dur } : {}),
        ...(markIncomplete ? ({ incomplete: true } as Partial<EngineSubagentActivityItem>) : {})
      }
    }
  }
}

export const applyClaudeActivityDelta = (
  run: {
    readonly id: string
    readonly activity: Array<EngineSubagentActivityItem>
    nextActSeq: number
    reply: string
  },
  delta: EngineSubagentActivityDelta
): void => {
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
  closeClaudeRunningThoughts(run.activity, now)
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

export const synthesizeClaudeToolUseDiff = (
  toolName: string,
  input: Record<string, unknown>,
  filePath: string,
  runDirectory: string
): string | undefined => {
  const lowerTool = toolName.toLowerCase()
  if (lowerTool === "edit") {
    const oldStr = typeof input["old_string"] === "string" ? input["old_string"] : ""
    const newStr = typeof input["new_string"] === "string" ? input["new_string"] : ""
    if ((oldStr || newStr) && filePath) {
      return synthesizeUnifiedDiffFromSnapshots(filePath, oldStr, newStr)
    }
  } else if (lowerTool === "write" && typeof input["content"] === "string" && filePath) {
    let prevContent: string | null = null
    try {
      const candidate = path.isAbsolute(filePath) ? filePath : path.join(runDirectory, filePath)
      if (fs.existsSync(candidate) && fs.statSync(candidate).size <= 256 * 1024) {
        prevContent = fs.readFileSync(candidate, "utf8")
      }
    } catch {
      prevContent = null
    }
    return synthesizeUnifiedDiffFromSnapshots(filePath, prevContent, input["content"])
  }
  return undefined
}
