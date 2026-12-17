/**
 * Canonical shared workspace tools (`read`, `list`, `glob`, `grep`, `env_info`, `write`, `edit`, `bash`)
 * for OpenAgents agents (Desktop & Psionic Code).
 *
 * Uses the exact OpenAgents Desktop / OpenCode tool names and parameter conventions and
 * reuses the canonical harness guards directly:
 * - `checkBroadOrTccScan` (`harness/tccAndOutput.ts`) for macOS TCC & workspace confinement
 * - `checkEditIntegrity` (`harness/editGrounding.ts`) for `<50ms` post-write/edit syntax checks
 * - `isPotentiallyMutatingShellCommand` (`harness/workingSetRecall.ts`) for shell classification
 */
import { execFile, spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { checkEditIntegrity } from "../harness/editGrounding.ts"
import { checkBroadOrTccScan } from "../harness/tccAndOutput.ts"
import { isPotentiallyMutatingShellCommand } from "../harness/workingSetRecall.ts"
import {
  captureBareGitPreSnapshot,
  DEFAULT_MAX_SHELL_OUTPUT_BYTES,
  detectHostShellSandboxBackend,
  scrubPlantedBareGitEscape,
  wrapShellCreateBeforeInvocation,
  type HostShellSandboxBackend,
  type WrappedShellInvocationReceipt
} from "../sandbox/hostShellSandbox.ts"
import { scrubSubprocessEnv } from "../sandbox/secretScrub.ts"
import { ShellOutputWatchdog } from "../sandbox/shellOutputWatchdog.ts"
import { resolveOpenAgentsSessionsRoot } from "../sessionArtifacts.ts"
import { computeFileContentHash, type FileStateCache } from "./fileStateCache.ts"

const execFileAsync = promisify(execFile)

const MAX_READ_LINES = 250
const MAX_READ_BYTES = 12 * 1024
export const MAX_READ_IMAGE_BYTES = 5_000_000
export const MAX_READ_IMAGE_DIMENSION = 2_000
const MAX_LIST_ENTRIES = 120
const DEFAULT_GLOB_RESULTS = 100
const MAX_GLOB_RESULTS = 500
export const DEFAULT_GREP_HEAD_LIMIT = 250
const MAX_GREP_HEAD_LIMIT = 1_000
const MAX_TOOL_OUTPUT_CHARS = 4_500
const MAX_BASH_OUTPUT_CHARS = 6_000
const MAX_RAW_OUTPUT_CHARS = 256_000
export const DEFAULT_BASH_TIMEOUT_MS = 30_000
export const MAX_BASH_TIMEOUT_MS = 600_000
const PROCESS_GROUP_SIGKILL_DELAY_MS = 250
const SESSION_BASH_CWD_MAX_ENTRIES = 256

export type WorkspaceToolOrigin = "builtin" | "mcp" | "plugin"

export type WorkspaceToolJsonSchemaType =
  | "string"
  | "number"
  | "integer"
  | "boolean"
  | "array"
  | "object"
  | "null"

export interface WorkspaceToolJsonProperty {
  readonly type: WorkspaceToolJsonSchemaType | ReadonlyArray<WorkspaceToolJsonSchemaType>
  readonly description?: string | undefined
  readonly enum?: ReadonlyArray<string | number | boolean | null> | undefined
  readonly items?: WorkspaceToolJsonProperty | undefined
  readonly properties?: Readonly<Record<string, WorkspaceToolJsonProperty>> | undefined
  readonly required?: ReadonlyArray<string> | undefined
  readonly additionalProperties?: boolean | WorkspaceToolJsonProperty | undefined
}

export interface WorkspaceToolParameters {
  readonly type: "object"
  readonly properties: Readonly<Record<string, WorkspaceToolJsonProperty>>
  readonly required: ReadonlyArray<string>
  readonly additionalProperties?: boolean | WorkspaceToolJsonProperty | undefined
}

export interface ToolWireDefinition {
  readonly name: string
  readonly description: string
  readonly parameters: WorkspaceToolParameters
}

export type HostShellSandboxStatus = HostShellSandboxBackend | "off"

export interface HostShellSandboxAuditReceipt {
  readonly receipt: WrappedShellInvocationReceipt
  readonly status: HostShellSandboxStatus
  readonly dangerouslyDisableSandbox: boolean
  readonly auditNote?: string | undefined
  readonly watchdogTriggered: boolean
  readonly watchdogBytesObserved?: number | undefined
  readonly bareGitScrubbed: boolean
  readonly bareGitScrubDetails?: ReadonlyArray<string> | undefined
}

export interface WorkspaceToolSandboxOptions {
  /**
   * Enable OS kernel-enforced host shell sandbox (`sandbox-exec` on macOS, `bwrap` on Linux).
   * Defaults to `process.env["OA_DISABLE_HOST_SANDBOX"] !== "1"` (enabled by default).
   */
  readonly enabled?: boolean | undefined
  /** Override directory for session sandbox profiles, PIDs, watchdog outputs, and temp dirs. */
  readonly sessionsRoot?: string | undefined
  /** Override home directory used to compute sensitive read-deny paths (`~/.ssh`, `~/.aws`, etc.). */
  readonly homeDir?: string | undefined
  /** Additional directories allowed for writes inside the sandbox. */
  readonly extraAllowedWriteDirs?: ReadonlyArray<string> | undefined
  /** Additional directories denied for writes inside the sandbox. */
  readonly extraDeniedWriteDirs?: ReadonlyArray<string> | undefined
  /** Optional platform override (primarily for tests). */
  readonly platform?: NodeJS.Platform | undefined
  /** Optional `/usr/bin/sandbox-exec` binary override (primarily for tests). */
  readonly sandboxExecPath?: string | undefined
  /** Optional `bwrap` binary override (primarily for tests). */
  readonly bwrapPath?: string | undefined
  /** Hard byte ceiling enforced by `ShellOutputWatchdog` (default: `DEFAULT_MAX_SHELL_OUTPUT_BYTES`). */
  readonly maxOutputBytes?: number | undefined
  /** Optional watchdog poll interval in ms (default: 50ms for invocation-local watchdogs). */
  readonly watchdogPollIntervalMs?: number | undefined
  /** Optional shared `ShellOutputWatchdog` instance (caller retains lifecycle ownership). */
  readonly watchdog?: ShellOutputWatchdog | undefined
  /** Optional callback invoked with the `HostShellSandboxAuditReceipt` after each host `bash` call. */
  readonly onReceipt?: ((audit: HostShellSandboxAuditReceipt) => void) | undefined
}

export function resolveHostShellSandboxStatus(
  options?: WorkspaceToolSandboxOptions
): HostShellSandboxStatus {
  const enabled = options?.enabled ?? process.env["OA_DISABLE_HOST_SANDBOX"] !== "1"
  if (!enabled) return "off"
  return detectHostShellSandboxBackend({
    platform: options?.platform,
    sandboxExecPath: options?.sandboxExecPath,
    bwrapPath: options?.bwrapPath
  })
}

function resolveMaxShellOutputBytes(options?: WorkspaceToolSandboxOptions): number {
  if (
    typeof options?.maxOutputBytes === "number" &&
    Number.isFinite(options.maxOutputBytes) &&
    options.maxOutputBytes > 0
  ) {
    return Math.max(4096, Math.floor(options.maxOutputBytes))
  }
  const envRaw = process.env["OA_MAX_SHELL_OUTPUT_BYTES"]?.trim()
  if (envRaw) {
    const parsed = Number.parseInt(envRaw, 10)
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.max(4096, parsed)
    }
  }
  return DEFAULT_MAX_SHELL_OUTPUT_BYTES
}

export interface BackgroundBashRequest {
  readonly command: string
  readonly shell: string
  readonly shellFlag: string
  readonly cwd: string
  readonly env: Readonly<Record<string, string | undefined>>
  readonly timeoutMs: number
  readonly rawCommand: string
  readonly mutated: boolean
  readonly cleanupFilesOnExit?: ReadonlyArray<string> | undefined
}

export interface BackgroundBashLaunchResult {
  readonly taskId: string
  readonly outputFile: string
  readonly status: "running"
  readonly pid?: number | undefined
}

export interface ForegroundBashPromotionTarget {
  readonly taskId: string
  readonly outputFile: string
  readonly appendOutput: (chunk: Buffer | string) => void
  readonly registerProcessControl: (control: {
    readonly pid: number | undefined
    readonly terminate: () => void
  }) => void
  readonly onProcessComplete: (result: {
    readonly exitCode: number | null
    readonly signal: NodeJS.Signals | null
    readonly error?: string | undefined
    readonly watchdogTriggered?: boolean | undefined
  }) => void
}

export interface ForegroundBashHandle {
  readonly command: string
  readonly cwd: string
  readonly getPid: () => number | undefined
  readonly cleanupFilesOnExit?: ReadonlyArray<string> | undefined
  readonly promote: (target: ForegroundBashPromotionTarget) => void
}

export type AllowedRootsOption = ReadonlyArray<string> | (() => ReadonlyArray<string>)

export interface WorkspaceToolContext {
  readonly cwd: string
  readonly sessionId: string
  readonly agentId: string
  readonly model?: string | undefined
  readonly modelLabel?: string | undefined
  readonly provider?: string | undefined
  readonly mode?: string | undefined
  readonly endpointBaseUrl?: string | undefined
  /**
   * When true, strictly confines file/shell tools inside `cwd` (plus `allowedRoots`) and enables
   * the TCC/broad-scan workspace guard. Defaults to `process.env["OA_AGENT_CONFINE_CWD"] === "1"`
   * (false / unconfined).
   */
  readonly confineWorkspace?: boolean | undefined
  /**
   * Additional directories (`--add-dir` / `/add-dir`) allowed alongside `cwd` when
   * `confineWorkspace` is enabled. Accepts a static list or a live getter function.
   */
  readonly allowedRoots?: AllowedRootsOption | undefined
  readonly signal?: AbortSignal | undefined
  /** Optional host shell sandbox & output watchdog settings. */
  readonly sandbox?: WorkspaceToolSandboxOptions | undefined
  /** Optional session FileStateCache for read-before-edit, staleness checks, and unchanged-read dedup. */
  readonly fileStateCache?: FileStateCache | undefined
  /** Strip sensitive parent credentials from child subprocesses (default: `true`). */
  readonly scrubEnv?: boolean | undefined
  /** Explicit parent env variable names permitted through subprocess secret scrubbing. */
  readonly envAllowlist?: ReadonlyArray<string> | undefined
  /** Optional session hook launching a background `bash` task when `run_in_background: true`. */
  readonly backgroundBash?:
    | ((request: BackgroundBashRequest) => Promise<BackgroundBashLaunchResult>)
    | undefined
  /** Optional session hook registering an in-flight foreground `bash` subprocess for `Ctrl+B` promotion. */
  readonly registerForegroundBash?: ((handle: ForegroundBashHandle) => () => void) | undefined
  /**
   * Persist session working directory across foreground `bash` calls via an atomic `O_NOFOLLOW`
   * pwd capture file (default: `true`).
   */
  readonly persistBashCwd?: boolean | undefined
  /** Optional callback notified whenever a foreground `bash` call changes the session working directory. */
  readonly onBashCwdChange?: ((nextCwd: string, prevCwd: string) => void) | undefined
  /** Optional pre-captured login-shell environment snapshot merged beneath `process.env` for `bash`. */
  readonly loginShellEnvSnapshot?: Readonly<Record<string, string>> | undefined
  /** Opt-in automatic startup login-shell environment snapshot capture for `bash` (default: `false`). */
  readonly captureLoginShellEnv?: boolean | undefined
  /** Force the pure-JS `.gitignore`-aware fallback walker in `glob` instead of `rg --files`. */
  readonly disableRipgrepForGlob?: boolean | undefined
}

export interface WorkspaceToolImageAttachment {
  readonly mediaType: string
  readonly dataBase64: string
  readonly label?: string | undefined
}

export interface WorkspaceToolOutput {
  readonly content: string
  readonly preview: string
  readonly ok: boolean
  readonly mutated?: boolean | undefined
  /**
   * Optional untruncated tool output (capped at `MAX_RAW_OUTPUT_CHARS`) preserved
   * when `content` was truncated for direct callers, so `ChatSession` can spill
   * the full output to disk as `<persisted-output>`.
   */
  readonly rawOutput?: string | undefined
  /** Optional host OS shell sandbox & watchdog audit receipt for `bash` invocations. */
  readonly sandboxAudit?: HostShellSandboxAuditReceipt | undefined
  /** Optional multimodal image attachments returned by visual tools (`read_image`, `vnc_screenshot`). */
  readonly images?: ReadonlyArray<WorkspaceToolImageAttachment> | undefined
}

export type WorkspaceToolValidationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: string }

export interface WorkspaceTool {
  readonly name: string
  readonly description: string
  readonly origin: WorkspaceToolOrigin
  readonly parameters: WorkspaceToolParameters
  readonly readOnly: boolean
  readonly concurrencySafe: boolean
  readonly destructive: boolean
  readonly isEnabled: () => boolean
  readonly isReadOnly: (input?: unknown) => boolean
  readonly isConcurrencySafe: (input?: unknown) => boolean
  readonly isDestructive: (input?: unknown) => boolean
  readonly validateInput?: (
    input: unknown,
    context: WorkspaceToolContext
  ) => WorkspaceToolValidationResult
  readonly summarizeArgs: (rawArgs: string) => string
  readonly executeRaw: (
    rawArgs: string,
    context: WorkspaceToolContext
  ) => Effect.Effect<WorkspaceToolOutput>
}

function matchesJsonSchemaType(value: unknown, expected: WorkspaceToolJsonSchemaType): boolean {
  switch (expected) {
    case "string":
      return typeof value === "string"
    case "number":
      return typeof value === "number" && Number.isFinite(value)
    case "integer":
      return typeof value === "number" && Number.isInteger(value)
    case "boolean":
      return typeof value === "boolean"
    case "array":
      return Array.isArray(value)
    case "object":
      return typeof value === "object" && value !== null && !Array.isArray(value)
    case "null":
      return value === null
  }
}

function validateJsonProperty(
  keyPath: string,
  value: unknown,
  schema: WorkspaceToolJsonProperty
): WorkspaceToolValidationResult {
  const allowedTypes = Array.isArray(schema.type) ? schema.type : [schema.type]
  const typeOk = allowedTypes.some((t) => matchesJsonSchemaType(value, t))
  if (!typeOk) {
    return {
      ok: false,
      error: `Invalid parameter '${keyPath}': expected ${allowedTypes.join(" | ")}.`
    }
  }
  if (schema.enum && !schema.enum.includes(value as string | number | boolean | null)) {
    return {
      ok: false,
      error: `Invalid parameter '${keyPath}': must be one of ${schema.enum.map(String).join(", ")}.`
    }
  }
  if (Array.isArray(value) && schema.items) {
    for (let i = 0; i < value.length; i += 1) {
      const itemRes = validateJsonProperty(`${keyPath}[${i}]`, value[i], schema.items)
      if (!itemRes.ok) return itemRes
    }
  }
  if (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    schema.properties
  ) {
    const rec = value as Record<string, unknown>
    if (schema.required) {
      for (const req of schema.required) {
        if (!(req in rec) || rec[req] === undefined) {
          return { ok: false, error: `Missing required parameter '${keyPath}.${req}'.` }
        }
      }
    }
    for (const [k, v] of Object.entries(rec)) {
      if (v === undefined) continue
      const propSchema = schema.properties[k]
      if (propSchema) {
        const sub = validateJsonProperty(`${keyPath}.${k}`, v, propSchema)
        if (!sub.ok) return sub
      } else if (schema.additionalProperties === false) {
        return { ok: false, error: `Unexpected parameter '${keyPath}.${k}'.` }
      }
    }
  }
  return { ok: true }
}

/**
 * Deterministic JSON-Schema validator for tool parameters (runs pre-permission so
 * invalid arguments fail fast without triggering user approval prompts).
 */
export function validateToolParameters(
  parameters: WorkspaceToolParameters,
  input: unknown
): WorkspaceToolValidationResult {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { ok: false, error: "Expected a JSON object for tool arguments." }
  }
  const rec = input as Record<string, unknown>
  for (const req of parameters.required) {
    if (!(req in rec) || rec[req] === undefined) {
      return { ok: false, error: `Missing required parameter '${req}'.` }
    }
  }
  for (const [key, value] of Object.entries(rec)) {
    if (value === undefined) continue
    const propSchema = parameters.properties[key]
    if (propSchema) {
      const propRes = validateJsonProperty(key, value, propSchema)
      if (!propRes.ok) return propRes
    } else if (parameters.additionalProperties === false) {
      return { ok: false, error: `Unexpected parameter '${key}'.` }
    }
  }
  return { ok: true }
}

const SAFE_READ_ONLY_SHELL_BINS = new Set([
  "ls",
  "pwd",
  "cat",
  "head",
  "tail",
  "wc",
  "which",
  "uname",
  "whoami",
  "date",
  "echo",
  "printf",
  "stat",
  "file",
  "rg",
  "grep",
  "tree",
  "dirname",
  "basename",
  "realpath"
])

const SAFE_READ_ONLY_GIT_SUBCOMMANDS = new Set([
  "status",
  "log",
  "diff",
  "show",
  "rev-parse",
  "describe",
  "ls-files",
  "ls-tree",
  "cat-file",
  "blame",
  "shortlog",
  "grep"
])

function tokenizeSimpleShellWords(
  command: string
): { readonly ok: boolean; readonly tokens: ReadonlyArray<string> } {
  const tokens: Array<string> = []
  let i = 0
  while (i < command.length) {
    while (i < command.length && (command[i] === " " || command[i] === "\t")) {
      i += 1
    }
    if (i >= command.length) break
    let current = ""
    let hasContent = false
    while (i < command.length && command[i] !== " " && command[i] !== "\t") {
      const ch = command[i]!
      hasContent = true
      if (ch === "\\") {
        if (i + 1 >= command.length) {
          return { ok: false, tokens: [] }
        }
        current += command[i + 1]!
        i += 2
        continue
      }
      if (ch === "'") {
        const close = command.indexOf("'", i + 1)
        if (close === -1) {
          return { ok: false, tokens: [] }
        }
        current += command.slice(i + 1, close)
        i = close + 1
        continue
      }
      if (ch === "$" && command[i + 1] === "'") {
        i += 2
        let closedAnsi = false
        while (i < command.length) {
          if (command[i] === "\\") {
            if (i + 1 >= command.length) return { ok: false, tokens: [] }
            current += command[i + 1]!
            i += 2
            continue
          }
          if (command[i] === "'") {
            i += 1
            closedAnsi = true
            break
          }
          current += command[i]!
          i += 1
        }
        if (!closedAnsi) return { ok: false, tokens: [] }
        continue
      }
      if (ch === '"') {
        i += 1
        let closedDq = false
        while (i < command.length) {
          const dch = command[i]!
          if (dch === "\\") {
            if (i + 1 >= command.length) return { ok: false, tokens: [] }
            current += command[i + 1]!
            i += 2
            continue
          }
          if (dch === '"') {
            i += 1
            closedDq = true
            break
          }
          current += dch
          i += 1
        }
        if (!closedDq) return { ok: false, tokens: [] }
        continue
      }
      current += ch
      i += 1
    }
    if (hasContent) {
      tokens.push(current)
    }
  }
  return { ok: true, tokens }
}

/**
 * Conservative, fail-closed classifier identifying strictly read-only shell commands
 * (no shell chaining, piping, substitution, process substitution, or redirection) safe
 * for parallel execution and read-only classification.
 */
export function isReadOnlyShellCommand(command: string): boolean {
  const trimmed = command.trim()
  if (trimmed.length === 0) return false
  if (/[\n\r;|&`><()]|\$\(|(?:^|[\s=:])=\(/.test(trimmed)) return false

  const lexed = tokenizeSimpleShellWords(trimmed)
  if (!lexed.ok || lexed.tokens.length === 0) return false

  const tokens = lexed.tokens
  const normalizedJoined = tokens.join(" ")
  if (
    isPotentiallyMutatingShellCommand(trimmed) ||
    isPotentiallyMutatingShellCommand(normalizedJoined)
  ) {
    return false
  }

  const bin = tokens[0]
  if (!bin) return false

  // `env` is ONLY read-only & concurrency-safe with zero flags/args (bare `env`).
  if (bin === "env" || bin === "/usr/bin/env" || bin === "/bin/env") {
    return tokens.length === 1
  }

  if (SAFE_READ_ONLY_SHELL_BINS.has(bin)) {
    if (bin === "rg" || bin === "grep") {
      return !tokens.slice(1).some((t) => t === "--pre" || t.startsWith("--pre="))
    }
    return true
  }

  if (bin === "find") {
    if (/\s-(?:exec|execdir|ok|okdir|delete|fls|fprint|fprint0|fprintf)\b/.test(trimmed)) {
      return false
    }
    return !tokens
      .slice(1)
      .some((t) => /^-(?:exec|execdir|ok|okdir|delete|fls|fprint|fprint0|fprintf)$/.test(t))
  }

  if (bin === "git") {
    // Skip leading `-C <dir>` or `--no-pager` flags before the subcommand
    let idx = 1
    while (idx < tokens.length) {
      const tok = tokens[idx]!
      if (tok === "-C" || tok === "--git-dir" || tok === "--work-tree") {
        idx += 2
        continue
      }
      if (tok.startsWith("-")) {
        idx += 1
        continue
      }
      break
    }
    const sub = tokens[idx]
    if (!sub) return false
    if (SAFE_READ_ONLY_GIT_SUBCOMMANDS.has(sub)) return true
    if (sub === "branch") {
      const rest = tokens.slice(idx + 1)
      return !rest.some((t) => /^-(?:[dDmMcC]|-delete|-move|-copy|-force|-edit-description)$/.test(t))
    }
    if (sub === "remote") {
      const rest = tokens.slice(idx + 1)
      return rest.length === 0 || (rest.length === 1 && (rest[0] === "-v" || rest[0] === "--verbose"))
    }
    return false
  }

  return false
}

export interface CreateWorkspaceToolsOptions {
  /** When true, exposes only read-only tools (`read`, `list`, `glob`, `grep`, `env_info`). */
  readonly readOnly?: boolean | undefined
  /**
   * Optional strict workspace confinement + TCC scan guard.
   * Defaults to `process.env["OA_AGENT_CONFINE_CWD"] === "1"` (disabled by default so explicit
   * absolute or `~/` paths outside the workspace work directly).
   */
  readonly confineWorkspace?: boolean | undefined
  /**
   * Additional canonicalized root directories (`--add-dir` / `/add-dir`) permitted alongside
   * `ctx.cwd` when `confineWorkspace` is enabled. Accepts an array or a live getter function.
   */
  readonly allowedRoots?: AllowedRootsOption | undefined
  /** Optional default host shell sandbox & output watchdog options applied to created tools. */
  readonly sandbox?: WorkspaceToolSandboxOptions | undefined
  /** Strip sensitive parent credentials from child subprocesses (default: `true`). */
  readonly scrubEnv?: boolean | undefined
  /** Explicit parent env variable names permitted through subprocess secret scrubbing. */
  readonly envAllowlist?: ReadonlyArray<string> | undefined
}

export type WorkspaceToolsOptions = CreateWorkspaceToolsOptions

function truncateOutput(text: string, maxChars = MAX_TOOL_OUTPUT_CHARS): string {
  if (text.length <= maxChars) return text
  return `${text.slice(0, maxChars)}\n… [truncated ${text.length - maxChars} chars]`
}

function captureRawOutput(fullText: string, inlineMaxChars: number): string | undefined {
  if (fullText.length <= inlineMaxChars) return undefined
  return fullText.length <= MAX_RAW_OUTPUT_CHARS
    ? fullText
    : fullText.slice(0, MAX_RAW_OUTPUT_CHARS)
}

interface SpawnProcessGroupOptions {
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly cwd: string
  readonly timeoutMs: number
  readonly maxBufferBytes: number
  readonly killOnMaxBuffer?: boolean | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly signal?: AbortSignal | undefined
  readonly onSpawn?: ((pid: number) => void) | undefined
  readonly onOutputChunk?: ((chunk: Buffer) => void) | undefined
  readonly onPromotionReady?:
    | ((promote: (target: ForegroundBashPromotionTarget) => void) => void)
    | undefined
}

interface SpawnProcessGroupResult {
  readonly stdout: string
  readonly stderr: string
  readonly exitCode: number | null
  readonly signal: NodeJS.Signals | null
  readonly timedOut: boolean
  readonly aborted: boolean
  readonly maxBufferExceeded: boolean
  readonly promoted?: boolean | undefined
  readonly error?: Error | undefined
}

function spawnWithProcessGroup(
  options: SpawnProcessGroupOptions
): Promise<SpawnProcessGroupResult> {
  if (options.signal?.aborted) {
    return Promise.resolve({
      stdout: "",
      stderr: "",
      exitCode: null,
      signal: null,
      timedOut: false,
      aborted: true,
      maxBufferExceeded: false
    })
  }

  return new Promise<SpawnProcessGroupResult>((resolve) => {
    const useProcessGroup = process.platform !== "win32"
    const child = spawn(options.command, [...options.args], {
      cwd: options.cwd,
      env: options.env,
      detached: useProcessGroup,
      stdio: ["ignore", "pipe", "pipe"]
    })
    if (child.pid !== undefined) {
      options.onSpawn?.(child.pid)
    }

    const stdoutChunks: Array<Buffer> = []
    const stderrChunks: Array<Buffer> = []
    let collectedBytes = 0
    let settled = false
    let promoted = false
    let promotedTarget: ForegroundBashPromotionTarget | undefined
    let childExited = false
    let timedOut = false
    let aborted = false
    let maxBufferExceeded = false
    let killEscalationTimer: ReturnType<typeof setTimeout> | undefined
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined

    const sendGroupSignal = (sig: NodeJS.Signals): void => {
      const pid = child.pid
      if (pid === undefined) return
      if (useProcessGroup) {
        try {
          process.kill(-pid, sig)
          return
        } catch {
          // Process group already exited or not a leader; fall back to direct child kill
        }
      }
      try {
        child.kill(sig)
      } catch {
        // Already exited
      }
    }

    const terminateProcessGroup = (): void => {
      sendGroupSignal("SIGTERM")
      if (!killEscalationTimer) {
        killEscalationTimer = setTimeout(() => {
          killEscalationTimer = undefined
          sendGroupSignal("SIGKILL")
        }, PROCESS_GROUP_SIGKILL_DELAY_MS)
        killEscalationTimer.unref?.()
      }
    }

    const clearForegroundListeners = (): void => {
      if (timeoutTimer) {
        clearTimeout(timeoutTimer)
        timeoutTimer = undefined
      }
      if (options.signal) {
        options.signal.removeEventListener("abort", onAbort)
      }
    }

    const cleanup = (): void => {
      clearForegroundListeners()
      if (killEscalationTimer) {
        clearTimeout(killEscalationTimer)
        killEscalationTimer = undefined
      }
    }

    const finish = (
      exitCode: number | null,
      exitSignal: NodeJS.Signals | null,
      error?: Error
    ): void => {
      childExited = true
      if (promoted && promotedTarget) {
        if (killEscalationTimer) {
          clearTimeout(killEscalationTimer)
          killEscalationTimer = undefined
        }
        promotedTarget.onProcessComplete({
          exitCode,
          signal: exitSignal,
          ...(error ? { error: error.message } : {})
        })
        return
      }
      if (settled) return
      settled = true
      cleanup()
      resolve({
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
        exitCode,
        signal: exitSignal,
        timedOut,
        aborted,
        maxBufferExceeded,
        ...(error ? { error } : {})
      })
    }

    const onAbort = (): void => {
      if (settled || promoted || aborted) return
      aborted = true
      terminateProcessGroup()
    }

    const promoteToBackground = (target: ForegroundBashPromotionTarget): void => {
      if (settled || promoted || childExited) return
      promoted = true
      settled = true
      promotedTarget = target
      clearForegroundListeners()
      const bufferedOut = Buffer.concat(stdoutChunks)
      const bufferedErr = Buffer.concat(stderrChunks)
      stdoutChunks.length = 0
      stderrChunks.length = 0
      if (bufferedOut.byteLength > 0) {
        target.appendOutput(bufferedOut)
      }
      if (bufferedErr.byteLength > 0) {
        target.appendOutput(bufferedErr)
      }
      target.registerProcessControl({
        pid: child.pid,
        terminate: terminateProcessGroup
      })
      resolve({
        stdout: "",
        stderr: "",
        exitCode: null,
        signal: null,
        timedOut: false,
        aborted: false,
        maxBufferExceeded: false,
        promoted: true
      })
    }

    options.onPromotionReady?.(promoteToBackground)

    const appendChunk = (target: Array<Buffer>, chunk: Buffer): void => {
      if (promoted && promotedTarget) {
        promotedTarget.appendOutput(chunk)
        return
      }
      options.onOutputChunk?.(chunk)
      if (maxBufferExceeded) return
      const remaining = options.maxBufferBytes - collectedBytes
      if (remaining <= 0) {
        maxBufferExceeded = true
        if (options.killOnMaxBuffer !== false) {
          terminateProcessGroup()
        }
        return
      }
      if (chunk.byteLength > remaining) {
        target.push(chunk.subarray(0, remaining))
        collectedBytes += remaining
        maxBufferExceeded = true
        if (options.killOnMaxBuffer !== false) {
          terminateProcessGroup()
        }
        return
      }
      target.push(chunk)
      collectedBytes += chunk.byteLength
    }

    if (options.signal) {
      if (options.signal.aborted) {
        onAbort()
      } else {
        options.signal.addEventListener("abort", onAbort, { once: true })
      }
    }

    timeoutTimer = setTimeout(() => {
      if (settled || promoted) return
      timedOut = true
      terminateProcessGroup()
    }, options.timeoutMs)
    timeoutTimer.unref?.()

    child.stdout?.on("data", (chunk: Buffer | string) => {
      appendChunk(stdoutChunks, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    })

    child.stderr?.on("data", (chunk: Buffer | string) => {
      appendChunk(stderrChunks, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    })

    child.on("error", (err) => {
      finish(null, null, err)
    })

    child.on("close", (code, sig) => {
      finish(code, sig)
    })
  })
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function isWorkspaceConfined(ctx: WorkspaceToolContext): boolean {
  if (typeof ctx.confineWorkspace === "boolean") {
    return ctx.confineWorkspace
  }
  return process.env["OA_AGENT_CONFINE_CWD"] === "1"
}

function expandHomePrefix(rawPath: string): string {
  const home = os.homedir()
  if (rawPath === "~" || rawPath === "~/") return home
  if (rawPath.startsWith("~/")) return path.join(home, rawPath.slice(2))
  if (rawPath === "$HOME" || rawPath === "${HOME}") return home
  if (rawPath.startsWith("$HOME/")) return path.join(home, rawPath.slice(6))
  if (rawPath.startsWith("${HOME}/")) return path.join(home, rawPath.slice(8))
  return rawPath
}

function resolveAllowedRootsList(option?: AllowedRootsOption): ReadonlyArray<string> {
  if (!option) return []
  const raw = typeof option === "function" ? option() : option
  return raw.map((r) => r.trim()).filter((r) => r.length > 0)
}

function isPathInsideCanonicalRoot(candidate: string, canonicalRoot: string): boolean {
  const rel = path.relative(canonicalRoot, candidate)
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))
}

function canonicalizeExistingOrMissingRoot(absPath: string): string {
  if (fs.existsSync(absPath)) {
    return fs.realpathSync(absPath)
  }
  const suffixParts: Array<string> = []
  let cur = absPath
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur)
    if (parent === cur) return absPath
    suffixParts.unshift(path.basename(cur))
    cur = parent
  }
  const realAncestor = fs.realpathSync(cur)
  return suffixParts.length > 0 ? path.join(realAncestor, ...suffixParts) : realAncestor
}

function resolveCanonicalAllowedRoots(
  workspaceRoot: string,
  allowedRoots?: AllowedRootsOption
): ReadonlyArray<string> {
  const rootReal = fs.realpathSync(workspaceRoot)
  const canonicalRoots: Array<string> = [rootReal]
  for (const extra of resolveAllowedRootsList(allowedRoots)) {
    const expanded = expandHomePrefix(extra)
    const abs = path.isAbsolute(expanded)
      ? path.resolve(expanded)
      : path.resolve(rootReal, expanded)
    try {
      const canon = canonicalizeExistingOrMissingRoot(abs)
      if (!canonicalRoots.includes(canon)) {
        canonicalRoots.push(canon)
      }
    } catch {
      // Ignore unreadable or broken allowedRoot entry
    }
  }
  return canonicalRoots
}

function confineTargetAgainstCanonicalRoots(
  lexicalTarget: string,
  requestedLabel: string,
  canonicalRoots: ReadonlyArray<string>,
  depth = 0
): string {
  if (depth > 16) {
    throw new Error(`Symlink loop while resolving workspace path: ${requestedLabel}`)
  }

  if (fs.existsSync(lexicalTarget)) {
    const targetReal = fs.realpathSync(lexicalTarget)
    if (!canonicalRoots.some((root) => isPathInsideCanonicalRoot(targetReal, root))) {
      let isSymlinkEscape = false
      try {
        if (fs.lstatSync(lexicalTarget).isSymbolicLink()) {
          isSymlinkEscape = true
        } else {
          const parentReal = canonicalizeExistingOrMissingRoot(path.dirname(lexicalTarget))
          isSymlinkEscape = canonicalRoots.some((root) =>
            isPathInsideCanonicalRoot(parentReal, root)
          )
        }
      } catch {
        isSymlinkEscape = canonicalRoots.some((root) =>
          isPathInsideCanonicalRoot(lexicalTarget, root)
        )
      }
      throw new Error(
        isSymlinkEscape
          ? `Symlink target escapes workspace root: ${requestedLabel}`
          : `Path escapes workspace root: ${requestedLabel}`
      )
    }
    return targetReal
  }

  // Walk missing suffix segments, catching dangling symlinks at leaf or intermediate ancestors
  const suffixSegments: Array<string> = []
  let cur = lexicalTarget
  while (!fs.existsSync(cur)) {
    let curLstat: fs.Stats | undefined
    try {
      curLstat = fs.lstatSync(cur)
    } catch {
      curLstat = undefined
    }
    if (curLstat?.isSymbolicLink()) {
      const rawLink = fs.readlinkSync(cur)
      const resolvedLink = path.resolve(path.dirname(cur), rawLink)
      const confinedLink = confineTargetAgainstCanonicalRoots(
        resolvedLink,
        requestedLabel,
        canonicalRoots,
        depth + 1
      )
      const combined =
        suffixSegments.length > 0 ? path.join(confinedLink, ...suffixSegments) : confinedLink
      if (!canonicalRoots.some((root) => isPathInsideCanonicalRoot(combined, root))) {
        throw new Error(`Symlink target escapes workspace root: ${requestedLabel}`)
      }
      return combined
    }
    const parent = path.dirname(cur)
    if (parent === cur) break
    suffixSegments.unshift(path.basename(cur))
    cur = parent
  }

  const ancestorReal = fs.existsSync(cur) ? fs.realpathSync(cur) : cur
  const canonicalTarget =
    suffixSegments.length > 0 ? path.join(ancestorReal, ...suffixSegments) : ancestorReal

  if (!canonicalRoots.some((root) => isPathInsideCanonicalRoot(canonicalTarget, root))) {
    const wasLexicallyInAnyRoot = canonicalRoots.some((root) =>
      isPathInsideCanonicalRoot(lexicalTarget, root)
    )
    throw new Error(
      wasLexicallyInAnyRoot
        ? `Parent symlink escapes workspace root: ${requestedLabel}`
        : `Path escapes workspace root: ${requestedLabel}`
    )
  }

  return canonicalTarget
}

/**
 * Resolve a path strictly within `workspaceRoot` OR any canonicalized directory in
 * `allowedRoots`, rejecting `..` traversal and symlink escapes (including dangling symlinks)
 * outside all allowed roots.
 */
export function confineToAllowedRoots(
  workspaceRoot: string,
  requestedPath?: string,
  allowedRoots?: AllowedRootsOption
): string {
  const canonicalRoots = resolveCanonicalAllowedRoots(workspaceRoot, allowedRoots)
  const rootReal = canonicalRoots[0]!
  const raw = requestedPath?.trim()
  if (!raw || raw === ".") return rootReal
  const expanded = expandHomePrefix(raw)
  const lexicalTarget = path.isAbsolute(expanded)
    ? path.resolve(expanded)
    : path.resolve(rootReal, expanded)
  return confineTargetAgainstCanonicalRoots(lexicalTarget, requestedPath ?? ".", canonicalRoots)
}

export const confineToRoot = confineToAllowedRoots

/**
 * Resolve a tool path: strictly confined when `confine === true` (permitting `workspaceRoot`
 * and any `allowedRoots`), or allowing explicit absolute, `~/`, and relative paths anywhere
 * on disk when unconfined (default).
 */
export function resolveToolPath(
  workspaceRoot: string,
  requestedPath?: string,
  confine = false,
  allowedRoots?: AllowedRootsOption
): string {
  if (confine) {
    return confineToAllowedRoots(workspaceRoot, requestedPath, allowedRoots)
  }
  const rootReal = fs.realpathSync(workspaceRoot)
  const raw = requestedPath?.trim()
  if (!raw || raw === ".") return rootReal
  const expanded = expandHomePrefix(raw)
  const target = path.isAbsolute(expanded)
    ? path.resolve(expanded)
    : path.resolve(rootReal, expanded)
  if (fs.existsSync(target)) {
    try {
      return fs.realpathSync(target)
    } catch {
      return target
    }
  }
  return target
}

function formatToolDisplayPath(workspaceRoot: string, resolvedPath: string): string {
  try {
    const rootReal = fs.realpathSync(workspaceRoot)
    const rel = path.relative(rootReal, resolvedPath)
    if (!rel.startsWith("..") && !path.isAbsolute(rel)) {
      return rel || "."
    }
  } catch {
    // fall through to absolute path
  }
  return resolvedPath
}

/**
 * Resolve a path strictly within `workspaceRoot` (and optional `allowedRoots`), rejecting
 * `..` traversal and symlink escapes outside all allowed roots (including for not-yet-created files).
 */
export function resolveWorkspacePath(
  workspaceRoot: string,
  requestedPath?: string,
  allowedRoots?: AllowedRootsOption
): string {
  return confineToAllowedRoots(workspaceRoot, requestedPath, allowedRoots)
}

const MAX_GLOB_BRACE_DEPTH = 16

function findMatchingBraceClose(fragment: string, openIdx: number): number {
  let depth = 0
  for (let i = openIdx; i < fragment.length; i += 1) {
    const ch = fragment[i]
    if (ch === "{") {
      depth += 1
    } else if (ch === "}") {
      depth -= 1
      if (depth === 0) {
        return i
      }
    }
  }
  return -1
}

function splitBraceAlternatives(inner: string): Array<string> {
  const alts: Array<string> = []
  let depth = 0
  let start = 0
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i]
    if (ch === "{") {
      depth += 1
    } else if (ch === "}") {
      if (depth > 0) depth -= 1
    } else if (ch === "," && depth === 0) {
      alts.push(inner.slice(start, i))
      start = i + 1
    }
  }
  alts.push(inner.slice(start))
  return alts
}

function compileGlobFragment(fragment: string, braceDepth = 0): string {
  let out = ""
  for (let i = 0; i < fragment.length; i += 1) {
    const ch = fragment[i]
    const next = fragment[i + 1]
    if (ch === "*" && next === "*") {
      if (fragment[i + 2] === "/") {
        out += "(?:.*/)?"
        i += 2
      } else {
        out += ".*"
        i += 1
      }
    } else if (ch === "*") {
      out += "[^/]*"
    } else if (ch === "?") {
      out += "[^/]"
    } else if (ch === "{") {
      if (braceDepth < MAX_GLOB_BRACE_DEPTH) {
        const closeIdx = findMatchingBraceClose(fragment, i)
        if (closeIdx > i + 1) {
          const inner = fragment.slice(i + 1, closeIdx)
          const alts = splitBraceAlternatives(inner).map((part) =>
            compileGlobFragment(part, braceDepth + 1)
          )
          out += `(?:${alts.join("|")})`
          i = closeIdx
          continue
        }
      }
      out += "\\{"
    } else if (ch && /[.+^${}()|[\]\\]/.test(ch)) {
      out += `\\${ch}`
    } else if (ch) {
      out += ch
    }
  }
  return out
}

export function globToRegExp(pattern: string): RegExp {
  const normalized = pattern.trim().replaceAll("\\", "/").replace(/^\.\//, "")
  return new RegExp(`^${compileGlobFragment(normalized)}$`, "i")
}

// --- Persistent Session Bash CWD & Optional Startup Login-Shell Env Snapshot ---

const sessionBashCwds = new Map<string, string>()

function makeSessionBashCwdKey(sessionId: string, initialCwd: string): string {
  let canonical = initialCwd
  try {
    canonical = fs.realpathSync(initialCwd)
  } catch {
    canonical = path.resolve(initialCwd)
  }
  return `${sessionId}::${canonical}`
}

export function getSessionBashCwd(sessionId: string, initialCwd: string): string {
  const key = makeSessionBashCwdKey(sessionId, initialCwd)
  const stored = sessionBashCwds.get(key)
  if (stored !== undefined) {
    try {
      if (fs.statSync(stored).isDirectory()) {
        // Refresh LRU order
        sessionBashCwds.delete(key)
        sessionBashCwds.set(key, stored)
        return stored
      }
    } catch {
      sessionBashCwds.delete(key)
    }
  }
  try {
    return fs.realpathSync(initialCwd)
  } catch {
    return path.resolve(initialCwd)
  }
}

export function setSessionBashCwd(sessionId: string, initialCwd: string, nextCwd: string): void {
  const key = makeSessionBashCwdKey(sessionId, initialCwd)
  let resolved = nextCwd
  try {
    resolved = fs.realpathSync(nextCwd)
  } catch {
    resolved = path.resolve(nextCwd)
  }
  if (sessionBashCwds.has(key)) {
    sessionBashCwds.delete(key)
  } else if (sessionBashCwds.size >= SESSION_BASH_CWD_MAX_ENTRIES) {
    const oldestKey = sessionBashCwds.keys().next().value
    if (oldestKey !== undefined) {
      sessionBashCwds.delete(oldestKey)
    }
  }
  sessionBashCwds.set(key, resolved)
}

export function resetSessionBashCwd(sessionId: string, initialCwd?: string): void {
  if (initialCwd !== undefined) {
    sessionBashCwds.delete(makeSessionBashCwdKey(sessionId, initialCwd))
    return
  }
  const prefix = `${sessionId}::`
  for (const key of [...sessionBashCwds.keys()]) {
    if (key.startsWith(prefix)) {
      sessionBashCwds.delete(key)
    }
  }
}

/**
 * Safely read a session pwd-capture file using `O_NOFOLLOW` to defeat symlink-swap attacks,
 * falling back cleanly to an `lstatSync().isSymbolicLink()` check on platforms lacking `O_NOFOLLOW`.
 */
export function readPwdFileNoFollow(filePath: string): string | undefined {
  let fd: number | undefined
  try {
    const oNoFollow = typeof fs.constants.O_NOFOLLOW === "number" ? fs.constants.O_NOFOLLOW : 0
    try {
      fd = fs.openSync(filePath, fs.constants.O_RDONLY | oNoFollow)
    } catch (err) {
      const code =
        err && typeof err === "object" && "code" in err
          ? String((err as { readonly code?: unknown }).code)
          : ""
      if (code === "ELOOP" || code === "EMLINK") {
        return undefined
      }
      if (oNoFollow !== 0 && (code === "EINVAL" || code === "ENOSYS")) {
        const lstat = fs.lstatSync(filePath)
        if (lstat.isSymbolicLink() || !lstat.isFile()) return undefined
        fd = fs.openSync(filePath, fs.constants.O_RDONLY)
      } else {
        return undefined
      }
    }
    const stat = fs.fstatSync(fd)
    if (!stat.isFile() || stat.size <= 0 || stat.size > 4096) {
      return undefined
    }
    const buf = Buffer.alloc(stat.size)
    const bytesRead = fs.readSync(fd, buf, 0, stat.size, 0)
    const raw = buf.subarray(0, bytesRead).toString("utf8").trim()
    return raw.length > 0 ? raw : undefined
  } catch {
    return undefined
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd)
      } catch {
        // Ignore close errors
      }
    }
  }
}

function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

function wrapCommandWithPwdCapture(command: string, pwdFilePath: string): string {
  const partFilePath = `${pwdFilePath}.part`
  const qPart = shellSingleQuote(partFilePath)
  const qTarget = shellSingleQuote(pwdFilePath)
  const trapBody = `__oa_ec=$?; trap - EXIT; (pwd -P >| ${qPart} && /bin/mv -f ${qPart} ${qTarget}) 2>/dev/null || pwd -P >| ${qTarget} 2>/dev/null || true; exit $__oa_ec`
  return `trap ${shellSingleQuote(trapBody)} EXIT\n${command}`
}

export interface LoginShellEnvSnapshotOptions {
  /** Override shell binary (defaults to `$SHELL` or `/bin/zsh` on macOS / `/bin/sh` on Linux). */
  readonly shell?: string | undefined
  /** Timeout in milliseconds for capturing the login shell env (default: `3000`). */
  readonly timeoutMs?: number | undefined
}

const TRANSIENT_LOGIN_ENV_KEYS = new Set([
  "_",
  "SHLVL",
  "PWD",
  "OLDPWD",
  "PS1",
  "PS2",
  "PROMPT",
  "RPROMPT",
  "RANDOM",
  "SECONDS",
  "LINENO"
])

function parseNullDelimitedEnv(raw: string): Record<string, string> {
  const result: Record<string, string> = {}
  const entries = raw.includes("\0") ? raw.split("\0") : raw.split(/\r?\n/)
  for (const entry of entries) {
    if (!entry) continue
    const eqIdx = entry.indexOf("=")
    if (eqIdx <= 0) continue
    const key = entry.slice(0, eqIdx)
    const val = entry.slice(eqIdx + 1)
    if (
      TRANSIENT_LOGIN_ENV_KEYS.has(key) ||
      key.startsWith("BASH_FUNC_") ||
      !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)
    ) {
      continue
    }
    result[key] = val
  }
  return result
}

let cachedLoginShellEnvSnapshot: Readonly<Record<string, string>> | undefined

/**
 * Capture a one-time snapshot of the user's login-shell environment (PATH, Homebrew, nvm, cargo,
 * etc.) with a bounded timeout and fail-safe empty fallback.
 */
export async function captureLoginShellEnvSnapshot(
  options?: LoginShellEnvSnapshotOptions
): Promise<Readonly<Record<string, string>>> {
  if (process.platform === "win32") return {}
  const shell =
    options?.shell?.trim() ||
    process.env["SHELL"]?.trim() ||
    (process.platform === "darwin" ? "/bin/zsh" : "/bin/sh")
  const timeoutMs = Math.max(500, Math.min(10_000, Math.floor(options?.timeoutMs ?? 3_000)))
  try {
    const { stdout } = await execFileAsync(shell, ["-l", "-c", "env -0 2>/dev/null || env"], {
      timeout: timeoutMs,
      maxBuffer: 512 * 1024,
      env: { ...process.env, TERM: process.env["TERM"] ?? "dumb" }
    })
    return parseNullDelimitedEnv(stdout)
  } catch {
    return {}
  }
}

export async function getCachedLoginShellEnvSnapshot(
  options?: LoginShellEnvSnapshotOptions
): Promise<Readonly<Record<string, string>>> {
  if (cachedLoginShellEnvSnapshot !== undefined && !options?.shell) {
    return cachedLoginShellEnvSnapshot
  }
  const captured = await captureLoginShellEnvSnapshot(options)
  if (!options?.shell) {
    cachedLoginShellEnvSnapshot = captured
  }
  return captured
}

export function clearLoginShellEnvSnapshotCache(): void {
  cachedLoginShellEnvSnapshot = undefined
}

function mergeLoginShellEnv(
  snapshot: Readonly<Record<string, string>>,
  baseEnv: NodeJS.ProcessEnv
): NodeJS.ProcessEnv {
  const merged: NodeJS.ProcessEnv = { ...snapshot, ...baseEnv }
  const basePath = baseEnv["PATH"] ?? ""
  const snapPath = snapshot["PATH"] ?? ""
  if (basePath && snapPath && basePath !== snapPath) {
    const sep = path.delimiter
    const seen = new Set<string>()
    const combined: Array<string> = []
    for (const seg of [...basePath.split(sep), ...snapPath.split(sep)]) {
      if (seg && !seen.has(seg)) {
        seen.add(seg)
        combined.push(seg)
      }
    }
    merged["PATH"] = combined.join(sep)
  }
  return merged
}

// --- Multimodal Image Read Helpers (PNG / JPEG / GIF / WebP) ---

export type SupportedImageMediaType = "image/png" | "image/jpeg" | "image/gif" | "image/webp"

export interface ImageDimensions {
  readonly width: number
  readonly height: number
}

const IMAGE_EXTENSION_TO_MEDIA_TYPE: Readonly<Record<string, SupportedImageMediaType>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp"
}

/**
 * Detect PNG, JPEG, GIF, or WebP from magic bytes (preferring magic bytes over file extension).
 */
export function detectImageMediaType(
  bytes: Buffer,
  filePath?: string
): SupportedImageMediaType | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png"
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg"
  }
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return "image/gif"
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp"
  }
  // Never misclassify arbitrary non-image files merely by extension if magic bytes don't match
  void filePath
  return null
}

/**
 * Pure-JS binary header parser extracting pixel dimensions for PNG, JPEG, GIF, and WebP.
 */
export function readImageDimensionsFromBuffer(
  bytes: Buffer,
  mediaType: SupportedImageMediaType
): ImageDimensions | undefined {
  if (mediaType === "image/png" && bytes.length >= 24) {
    const width = bytes.readUInt32BE(16)
    const height = bytes.readUInt32BE(20)
    if (width > 0 && height > 0) return { width, height }
    return undefined
  }
  if (mediaType === "image/gif" && bytes.length >= 10) {
    const width = bytes.readUInt16LE(6)
    const height = bytes.readUInt16LE(8)
    if (width > 0 && height > 0) return { width, height }
    return undefined
  }
  if (mediaType === "image/jpeg" && bytes.length >= 4) {
    let offset = 2
    while (offset + 4 < bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset += 1
        continue
      }
      while (offset < bytes.length && bytes[offset] === 0xff) {
        offset += 1
      }
      if (offset >= bytes.length) break
      const marker = bytes[offset]!
      offset += 1
      // Standalone markers without length field (SOI, EOI, RST0..RST7, TEM)
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        continue
      }
      if (offset + 2 > bytes.length) break
      const segmentLen = bytes.readUInt16BE(offset)
      if (segmentLen < 2 || offset + segmentLen > bytes.length) break
      // SOF markers carrying image height & width
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      if (isSof && offset + 7 <= bytes.length) {
        const height = bytes.readUInt16BE(offset + 3)
        const width = bytes.readUInt16BE(offset + 5)
        if (width > 0 && height > 0) return { width, height }
      }
      offset += segmentLen
    }
    return undefined
  }
  if (mediaType === "image/webp" && bytes.length >= 30) {
    const chunk = bytes.subarray(12, 16).toString("ascii")
    if (chunk === "VP8 " && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      const width = bytes.readUInt16LE(26) & 0x3fff
      const height = bytes.readUInt16LE(28) & 0x3fff
      if (width > 0 && height > 0) return { width, height }
    } else if (chunk === "VP8L" && bytes[20] === 0x2f) {
      const bits = bytes.readUInt32LE(21)
      const width = (bits & 0x3fff) + 1
      const height = ((bits >> 14) & 0x3fff) + 1
      if (width > 0 && height > 0) return { width, height }
    } else if (chunk === "VP8X") {
      const width = (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16)) + 1
      const height = (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16)) + 1
      if (width > 0 && height > 0) return { width, height }
    }
  }
  return undefined
}

interface DownscaleImageResult {
  readonly ok: true
  readonly bytes: Buffer
  readonly mediaType: SupportedImageMediaType
  readonly dimensions?: ImageDimensions | undefined
  readonly downscaled: boolean
}

async function tryDownscaleImageWithPlatformTool(
  sourcePath: string,
  targetFormat: "png" | "jpeg",
  maxDim: number,
  jpegQuality: number,
  tmpDir: string
): Promise<Buffer | undefined> {
  const outExt = targetFormat === "png" ? "png" : "jpg"
  const outPath = path.join(tmpDir, `scaled-${maxDim}-${jpegQuality}-${crypto.randomBytes(3).toString("hex")}.${outExt}`)
  const candidates: Array<{ readonly cmd: string; readonly args: ReadonlyArray<string> }> = []

  if (process.platform === "darwin") {
    const sipsArgs =
      targetFormat === "jpeg"
        ? ["-Z", String(maxDim), "-s", "format", "jpeg", "-s", "formatOptions", String(jpegQuality), sourcePath, "--out", outPath]
        : ["-Z", String(maxDim), "-s", "format", "png", sourcePath, "--out", outPath]
    candidates.push({ cmd: "/usr/bin/sips", args: sipsArgs })
  }
  candidates.push(
    {
      cmd: "magick",
      args: [
        `${sourcePath}[0]`,
        "-resize",
        `${maxDim}x${maxDim}>`,
        "-strip",
        ...(targetFormat === "jpeg" ? ["-quality", String(jpegQuality)] : []),
        outPath
      ]
    },
    {
      cmd: "convert",
      args: [
        `${sourcePath}[0]`,
        "-resize",
        `${maxDim}x${maxDim}>`,
        "-strip",
        ...(targetFormat === "jpeg" ? ["-quality", String(jpegQuality)] : []),
        outPath
      ]
    },
    {
      cmd: "ffmpeg",
      args: [
        "-y",
        "-v",
        "error",
        "-i",
        sourcePath,
        "-vf",
        `scale='min(${maxDim},iw)':'min(${maxDim},ih)':force_original_aspect_ratio=decrease`,
        ...(targetFormat === "jpeg" ? ["-q:v", String(Math.max(2, Math.round((100 - jpegQuality) / 3)))] : []),
        outPath
      ]
    }
  )

  for (const cand of candidates) {
    try {
      await execFileAsync(cand.cmd, [...cand.args], { timeout: 10_000 })
      if (fs.existsSync(outPath)) {
        const buf = fs.readFileSync(outPath)
        if (buf.byteLength > 0 && detectImageMediaType(buf) !== null) {
          return buf
        }
      }
    } catch {
      // Try next downscaler
    } finally {
      try {
        fs.rmSync(outPath, { force: true })
      } catch {
        // Best-effort cleanup
      }
    }
  }
  return undefined
}

async function ensureImageWithinMultimodalBudget(
  rawBuf: Buffer,
  mediaType: SupportedImageMediaType,
  sourcePath: string,
  originalDims: ImageDimensions | undefined
): Promise<DownscaleImageResult | { readonly ok: false; readonly error: string }> {
  const exceedsBytes = rawBuf.byteLength >= MAX_READ_IMAGE_BYTES
  const exceedsDims =
    originalDims !== undefined &&
    (originalDims.width > MAX_READ_IMAGE_DIMENSION || originalDims.height > MAX_READ_IMAGE_DIMENSION)

  if (!exceedsBytes && !exceedsDims) {
    return {
      ok: true,
      bytes: rawBuf,
      mediaType,
      ...(originalDims ? { dimensions: originalDims } : {}),
      downscaled: false
    }
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-img-scale-"))
  try {
    const attempts: ReadonlyArray<{
      readonly format: "png" | "jpeg"
      readonly maxDim: number
      readonly quality: number
    }> = [
      ...(mediaType === "image/png" && !exceedsBytes
        ? [{ format: "png" as const, maxDim: MAX_READ_IMAGE_DIMENSION, quality: 90 }]
        : []),
      { format: "jpeg", maxDim: MAX_READ_IMAGE_DIMENSION, quality: 85 },
      { format: "jpeg", maxDim: 1600, quality: 75 },
      { format: "jpeg", maxDim: 1200, quality: 65 },
      { format: "jpeg", maxDim: 800, quality: 55 }
    ]

    for (const attempt of attempts) {
      const scaled = await tryDownscaleImageWithPlatformTool(
        sourcePath,
        attempt.format,
        attempt.maxDim,
        attempt.quality,
        tmpDir
      )
      if (!scaled) continue
      const scaledMime = detectImageMediaType(scaled)
      if (!scaledMime) continue
      const scaledDims = readImageDimensionsFromBuffer(scaled, scaledMime)
      const dimsOk =
        !scaledDims ||
        (scaledDims.width <= MAX_READ_IMAGE_DIMENSION &&
          scaledDims.height <= MAX_READ_IMAGE_DIMENSION)
      if (scaled.byteLength < MAX_READ_IMAGE_BYTES && dimsOk) {
        return {
          ok: true,
          bytes: scaled,
          mediaType: scaledMime,
          ...(scaledDims ? { dimensions: scaledDims } : {}),
          downscaled: true
        }
      }
    }

    const dimLabel = originalDims ? `${originalDims.width}x${originalDims.height}, ` : ""
    return {
      ok: false,
      error: `Image (${dimLabel}${formatByteSize(rawBuf.byteLength)}) exceeds multimodal limits (< ${formatByteSize(MAX_READ_IMAGE_BYTES)} and <= ${MAX_READ_IMAGE_DIMENSION}px) and could not be downscaled automatically.`
    }
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    } catch {
      // Best-effort cleanup
    }
  }
}

// --- `.gitignore`-Aware Pure-JS Fallback Walker for `glob` ---

interface GitignoreRule {
  readonly negated: boolean
  readonly dirOnly: boolean
  readonly regex: RegExp
}

function compileGitignoreLine(rawLine: string, baseRelDir: string): GitignoreRule | undefined {
  let line = rawLine.trim()
  if (!line || line.startsWith("#")) return undefined
  let negated = false
  if (line.startsWith("!")) {
    negated = true
    line = line.slice(1)
  }
  let dirOnly = false
  if (line.endsWith("/")) {
    dirOnly = true
    line = line.slice(0, -1)
  }
  if (!line) return undefined
  const anchored = line.startsWith("/")
  if (anchored) line = line.slice(1)
  const hasSlash = line.includes("/")
  const prefix = baseRelDir ? `${baseRelDir}/` : ""
  const fullPattern =
    anchored || hasSlash ? `${prefix}${line}` : `${prefix}**/${line}`
  return {
    negated,
    dirOnly,
    regex: globToRegExp(fullPattern)
  }
}

function loadGitignoreRules(dir: string, baseRelDir: string): Array<GitignoreRule> {
  const giPath = path.join(dir, ".gitignore")
  if (!fs.existsSync(giPath)) return []
  try {
    const text = fs.readFileSync(giPath, "utf8")
    const out: Array<GitignoreRule> = []
    for (const line of text.split(/\r?\n/)) {
      const compiled = compileGitignoreLine(line, baseRelDir)
      if (compiled) out.push(compiled)
    }
    return out
  } catch {
    return []
  }
}

function isIgnoredByGitignoreRules(
  relPath: string,
  isDir: boolean,
  rules: ReadonlyArray<GitignoreRule>
): boolean {
  let ignored = false
  for (const rule of rules) {
    if (rule.dirOnly && !isDir) continue
    if (rule.regex.test(relPath)) {
      ignored = !rule.negated
    }
  }
  return ignored
}

function walkGlobFallback(
  startDir: string,
  rootReal: string,
  startInsideRoot: boolean,
  regex: RegExp
): Array<{ readonly fullPath: string; readonly displayPath: string }> {
  const collected: Array<{ readonly fullPath: string; readonly displayPath: string }> = []
  let visited = 0
  const MAX_WALK_NODES = 50_000

  // Load ancestor .gitignore files from rootReal down to startDir when inside workspace
  const initialRules: Array<GitignoreRule> = []
  if (startInsideRoot && startDir !== rootReal) {
    const relParts = path.relative(rootReal, startDir).split(path.sep).filter(Boolean)
    let cur = rootReal
    initialRules.push(...loadGitignoreRules(cur, ""))
    let relAccum = ""
    for (const part of relParts.slice(0, -1)) {
      cur = path.join(cur, part)
      relAccum = relAccum ? `${relAccum}/${part}` : part
      initialRules.push(...loadGitignoreRules(cur, relAccum))
    }
  }

  const walk = (dir: string, inheritedRules: ReadonlyArray<GitignoreRule>): void => {
    if (visited >= MAX_WALK_NODES) return
    const relDirFromStart = path.relative(startDir, dir).replaceAll("\\", "/")
    const relDirForGi = startInsideRoot
      ? path.relative(rootReal, dir).replaceAll("\\", "/")
      : relDirFromStart
    const localRules = loadGitignoreRules(dir, relDirForGi === "." ? "" : relDirForGi)
    const activeRules = localRules.length > 0 ? [...inheritedRules, ...localRules] : inheritedRules

    let entries: Array<fs.Dirent>
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (visited >= MAX_WALK_NODES) return
      visited += 1
      if (entry.name === ".git" || entry.name === "node_modules") continue
      const full = path.join(dir, entry.name)
      const relForGi = path
        .relative(startInsideRoot ? rootReal : startDir, full)
        .replaceAll("\\", "/")
      const isDir = entry.isDirectory()
      if (isIgnoredByGitignoreRules(relForGi, isDir, activeRules)) {
        continue
      }
      if (isDir) {
        walk(full, activeRules)
        continue
      }
      const relForPattern = path.relative(startDir, full).replaceAll("\\", "/")
      const relFromRoot = startInsideRoot
        ? path.relative(rootReal, full).replaceAll("\\", "/")
        : relForPattern
      if (regex.test(relForPattern) || regex.test(relFromRoot)) {
        collected.push({
          fullPath: full,
          displayPath: startInsideRoot ? relFromRoot : full
        })
      }
    }
  }

  walk(startDir, initialRules)
  return collected
}

type PureInputSchema = Schema.Top & { readonly DecodingServices: never }

function makeWorkspaceTool<S extends PureInputSchema>(config: {
  readonly name: string
  readonly description: string
  readonly parameters: WorkspaceToolParameters
  readonly inputSchema: S
  readonly readOnly: boolean
  readonly concurrencySafe: boolean
  readonly destructive: boolean
  readonly isReadOnly?: (input?: S["Type"]) => boolean
  readonly isConcurrencySafe?: (input?: S["Type"]) => boolean
  readonly isDestructive?: (input?: S["Type"]) => boolean
  readonly validate?: (input: S["Type"], ctx: WorkspaceToolContext) => WorkspaceToolValidationResult
  readonly summarize: (input: S["Type"]) => string
  readonly run: (input: S["Type"], ctx: WorkspaceToolContext) => Promise<WorkspaceToolOutput>
}): WorkspaceTool {
  const inputJsonSchema = Schema.fromJsonString(config.inputSchema)
  const decodeInput = (input: unknown): Option.Option<S["Type"]> =>
    Schema.decodeUnknownOption(config.inputSchema)(input)

  return {
    name: config.name,
    description: config.description,
    origin: "builtin",
    parameters: config.parameters,
    readOnly: config.readOnly,
    concurrencySafe: config.concurrencySafe,
    destructive: config.destructive,
    isEnabled: () => true,
    isReadOnly: (input?: unknown) => {
      if (input !== undefined && config.isReadOnly) {
        const decoded = decodeInput(input)
        return Option.isSome(decoded) ? config.isReadOnly(decoded.value) : config.readOnly
      }
      return config.readOnly
    },
    isConcurrencySafe: (input?: unknown) => {
      if (input !== undefined && config.isConcurrencySafe) {
        const decoded = decodeInput(input)
        return Option.isSome(decoded)
          ? config.isConcurrencySafe(decoded.value)
          : config.concurrencySafe
      }
      return config.concurrencySafe
    },
    isDestructive: (input?: unknown) => {
      if (input !== undefined && config.isDestructive) {
        const decoded = decodeInput(input)
        return Option.isSome(decoded) ? config.isDestructive(decoded.value) : config.destructive
      }
      return config.destructive
    },
    validateInput(input: unknown, ctx: WorkspaceToolContext): WorkspaceToolValidationResult {
      if (typeof input !== "object" || input === null || Array.isArray(input)) {
        return {
          ok: false,
          error: `Invalid arguments for ${config.name}: expected a JSON object.`
        }
      }
      const decoded = decodeInput(input)
      if (Option.isNone(decoded)) {
        const schemaCheck = validateToolParameters(config.parameters, input)
        if (!schemaCheck.ok) {
          return {
            ok: false,
            error: `Invalid arguments for ${config.name}: ${schemaCheck.error}`
          }
        }
        return {
          ok: false,
          error: `Invalid arguments for ${config.name}: arguments did not match expected schema.`
        }
      }
      if (config.validate) {
        return config.validate(decoded.value, ctx)
      }
      return { ok: true }
    },
    summarizeArgs(rawArgs: string): string {
      const normalized = rawArgs.trim().length > 0 ? rawArgs : "{}"
      const decoded = Schema.decodeOption(inputJsonSchema)(normalized)
      return Option.isSome(decoded) ? config.summarize(decoded.value) : ""
    },
    executeRaw(rawArgs: string, ctx: WorkspaceToolContext): Effect.Effect<WorkspaceToolOutput> {
      const normalized = rawArgs.trim().length > 0 ? rawArgs : "{}"
      const decoded = Schema.decodeOption(inputJsonSchema)(normalized)
      if (Option.isNone(decoded)) {
        return Effect.succeed({
          content: `Invalid arguments for ${config.name}: ${rawArgs || "{}"}`,
          preview: "invalid arguments",
          ok: false
        })
      }

      if (isWorkspaceConfined(ctx)) {
        const extraRoots = resolveAllowedRootsList(ctx.allowedRoots)
        const tccRefusal = checkBroadOrTccScan(config.name, decoded.value, ctx.cwd, os.homedir(), {
          confineCwd: true,
          ...(extraRoots.length > 0
            ? {
                allowedReadPrefixes: extraRoots,
                allowedWritePrefixes: extraRoots
              }
            : {})
        })
        if (tccRefusal) {
          return Effect.succeed({
            content: tccRefusal,
            preview: "blocked by workspace guard",
            ok: false
          })
        }
      }

      if (ctx.signal?.aborted) {
        return Effect.succeed({
          content: `Aborted ${config.name}.`,
          preview: "aborted",
          ok: false
        })
      }

      return Effect.tryPromise({
        try: () => config.run(decoded.value, ctx),
        catch: (error): WorkspaceToolOutput => {
          const message = error instanceof Error ? error.message : String(error)
          return { content: `Error: ${message}`, preview: message, ok: false }
        }
      }).pipe(Effect.catch((failed) => Effect.succeed(failed)))
    }
  }
}

// --- Schemas (aligned with OpenAgents Desktop / OpenCode tool parameter names) ---

const ReadInput = Schema.Struct({
  filePath: Schema.optionalKey(Schema.String),
  path: Schema.optionalKey(Schema.String),
  offset: Schema.optionalKey(Schema.Number),
  limit: Schema.optionalKey(Schema.Number)
})

const ListInput = Schema.Struct({
  path: Schema.optionalKey(Schema.String),
  limit: Schema.optionalKey(Schema.Number)
})

const GlobInput = Schema.Struct({
  pattern: Schema.NonEmptyString,
  path: Schema.optionalKey(Schema.String),
  limit: Schema.optionalKey(Schema.Number)
})

const GrepOutputMode = Schema.Literals(["files_with_matches", "content", "count"])

const GrepInput = Schema.Struct({
  pattern: Schema.optionalKey(Schema.String),
  query: Schema.optionalKey(Schema.String),
  path: Schema.optionalKey(Schema.String),
  include: Schema.optionalKey(Schema.String),
  glob: Schema.optionalKey(Schema.String),
  type: Schema.optionalKey(Schema.String),
  output_mode: Schema.optionalKey(GrepOutputMode),
  "-A": Schema.optionalKey(Schema.Number),
  "-B": Schema.optionalKey(Schema.Number),
  "-C": Schema.optionalKey(Schema.Number),
  after_context: Schema.optionalKey(Schema.Number),
  before_context: Schema.optionalKey(Schema.Number),
  context: Schema.optionalKey(Schema.Number),
  "-n": Schema.optionalKey(Schema.Boolean),
  "-i": Schema.optionalKey(Schema.Boolean),
  case_sensitive: Schema.optionalKey(Schema.Boolean),
  multiline: Schema.optionalKey(Schema.Boolean),
  head_limit: Schema.optionalKey(Schema.Number),
  offset: Schema.optionalKey(Schema.Number),
  max_results: Schema.optionalKey(Schema.Number)
})

const EnvInfoInput = Schema.Struct({})

const WriteInput = Schema.Struct({
  filePath: Schema.optionalKey(Schema.String),
  path: Schema.optionalKey(Schema.String),
  content: Schema.String
})

const EditInput = Schema.Struct({
  filePath: Schema.optionalKey(Schema.String),
  path: Schema.optionalKey(Schema.String),
  oldString: Schema.NonEmptyString,
  newString: Schema.String,
  replaceAll: Schema.optionalKey(Schema.Boolean)
})

const BashInput = Schema.Struct({
  command: Schema.NonEmptyString,
  workdir: Schema.optionalKey(Schema.String),
  timeoutMs: Schema.optionalKey(Schema.Number),
  dangerouslyDisableSandbox: Schema.optionalKey(Schema.Boolean),
  run_in_background: Schema.optionalKey(Schema.Boolean)
})

// --- Read-Only Tools ---

const readTool = makeWorkspaceTool({
  name: "read",
  description:
    "Read a UTF-8 text file (workspace-relative or explicit absolute/`~/` path) with 1-based line numbers (up to 250 lines per call), or read a PNG/JPEG/GIF/WebP image returning a multimodal image attachment (auto-downscaled to <5MB and <=2000px).",
  parameters: {
    type: "object",
    properties: {
      filePath: {
        type: "string",
        description: "Workspace-relative, `~/`, or absolute path to the file or image"
      },
      offset: { type: "number", description: "Optional 1-based starting line number (default: 1)" },
      limit: {
        type: "number",
        description: "Optional maximum number of lines to read (default: 250)"
      }
    },
    required: ["filePath"]
  },
  inputSchema: ReadInput,
  readOnly: true,
  concurrencySafe: true,
  destructive: false,
  validate: (i) =>
    i.filePath?.trim() || i.path?.trim()
      ? { ok: true }
      : { ok: false, error: "Invalid arguments for read: Missing required parameter 'filePath'." },
  summarize: (i) => {
    const target = i.filePath?.trim() || i.path?.trim() || ""
    if (i.offset !== undefined) {
      const end = i.limit !== undefined ? i.offset + i.limit - 1 : undefined
      return `${target}:${i.offset}${end !== undefined ? `-${end}` : ""}`
    }
    return target
  },
  run: async (input, ctx) => {
    const rawPath = input.filePath?.trim() || input.path?.trim()
    if (!rawPath) {
      return { content: "Error: 'filePath' is required.", preview: "missing path", ok: false }
    }
    const resolved = resolveToolPath(
      ctx.cwd,
      rawPath,
      isWorkspaceConfined(ctx),
      ctx.allowedRoots
    )
    const stat = fs.statSync(resolved)
    if (!stat.isFile()) {
      return {
        content: `Error: '${rawPath}' is not a regular file.`,
        preview: "not a file",
        ok: false
      }
    }
    const rawBuf = fs.readFileSync(resolved)
    const displayPath = formatToolDisplayPath(ctx.cwd, resolved)

    // Detect PNG/JPEG/GIF/WebP images before rejecting NUL bytes as binary
    const detectedImageType = detectImageMediaType(rawBuf, resolved)
    if (detectedImageType !== null) {
      const origDims = readImageDimensionsFromBuffer(rawBuf, detectedImageType)
      const prepared = await ensureImageWithinMultimodalBudget(
        rawBuf,
        detectedImageType,
        resolved,
        origDims
      )
      if (!prepared.ok) {
        return {
          content: `Error reading image '${rawPath}': ${prepared.error}`,
          preview: "image too large",
          ok: false
        }
      }
      const dims = prepared.dimensions
      const dimLabel = dims ? ` ${dims.width}x${dims.height}` : ""
      const formatLabel = prepared.mediaType.replace("image/", "").toUpperCase()
      const attachment: WorkspaceToolImageAttachment = {
        mediaType: prepared.mediaType,
        dataBase64: prepared.bytes.toString("base64"),
        label: displayPath
      }
      const detailLines = [
        `Image: ${displayPath} (${prepared.mediaType}${dimLabel}, ${formatByteSize(prepared.bytes.byteLength)})`
      ]
      if (prepared.downscaled) {
        const origDimStr = origDims ? `${origDims.width}x${origDims.height}, ` : ""
        detailLines.push(
          `Downscaled from ${origDimStr}${formatByteSize(rawBuf.byteLength)} to fit multimodal budget (<5MB, <=2000px).`
        )
      }
      detailLines.push("Image attached for multimodal inspection.")
      return {
        content: detailLines.join("\n"),
        preview: `${formatLabel}${dimLabel} · ${formatByteSize(prepared.bytes.byteLength)}${prepared.downscaled ? " (downscaled)" : ""}`,
        ok: true,
        images: [attachment]
      }
    }

    const probeLen = Math.min(rawBuf.length, 4096)
    for (let i = 0; i < probeLen; i += 1) {
      if (rawBuf[i] === 0) {
        const ext = path.extname(resolved).toLowerCase()
        const expectedImageType = IMAGE_EXTENSION_TO_MEDIA_TYPE[ext]
        if (expectedImageType) {
          return {
            content: `Error: '${rawPath}' has image extension '${ext}' (${expectedImageType}) but invalid or unsupported image header (${formatByteSize(stat.size)}).`,
            preview: "invalid image",
            ok: false
          }
        }
        return {
          content: `Error: '${rawPath}' appears to be a binary file (${formatByteSize(stat.size)}).`,
          preview: "binary file",
          ok: false
        }
      }
    }
    const start = Math.max(1, Math.floor(input.offset ?? 1))
    const count = Math.max(1, Math.min(MAX_READ_LINES, Math.floor(input.limit ?? MAX_READ_LINES)))

    if (ctx.fileStateCache) {
      const contentHash = computeFileContentHash(rawBuf)
      if (ctx.fileStateCache.isUnchangedRead(resolved, start, count, stat, contentHash)) {
        const prev = ctx.fileStateCache.peek(resolved)
        ctx.fileStateCache.touch(resolved, Date.now())
        const totalLines = prev?.lineCount ?? rawBuf.toString("utf8").split(/\r?\n/).length
        const endLine = Math.min(totalLines, start + count - 1)
        return {
          content: `[File unchanged since last read: ${displayPath} (${totalLines} lines, ${formatByteSize(stat.size)}, lines ${start}-${endLine}). Refer to earlier read output.]`,
          preview: "unchanged (cached)",
          ok: true
        }
      }

      const allLines = rawBuf.toString("utf8").split(/\r?\n/)
      const end = Math.min(allLines.length, start + count - 1)
      const slice = allLines.slice(start - 1, end)
      const numbered = slice.map((line, idx) => `${String(start + idx).padStart(4, " ")} | ${line}`)
      const body = truncateOutput(numbered.join("\n"), MAX_READ_BYTES)
      ctx.fileStateCache.recordRead({
        path: resolved,
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        offset: start,
        limit: count,
        isPartialView: start > 1 || end < allLines.length,
        contentHash,
        byteLength: rawBuf.byteLength,
        readAtMs: Date.now(),
        lineCount: allLines.length
      })
      return {
        content: `File: ${displayPath} (lines ${start}-${end} of ${allLines.length})\n${body}`,
        preview: `${slice.length} lines`,
        ok: true
      }
    }

    const allLines = rawBuf.toString("utf8").split(/\r?\n/)
    const end = Math.min(allLines.length, start + count - 1)
    const slice = allLines.slice(start - 1, end)
    const numbered = slice.map((line, idx) => `${String(start + idx).padStart(4, " ")} | ${line}`)
    const body = truncateOutput(numbered.join("\n"), MAX_READ_BYTES)
    return {
      content: `File: ${displayPath} (lines ${start}-${end} of ${allLines.length})\n${body}`,
      preview: `${slice.length} lines`,
      ok: true
    }
  }
})

const listTool = makeWorkspaceTool({
  name: "list",
  description: "List files and directories inside a directory (workspace-relative or explicit absolute/`~/` path).",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "Directory path (relative, `~/`, or absolute; default: '.')" },
      limit: { type: "number", description: "Maximum number of entries to return (default: 100)" }
    },
    required: []
  },
  inputSchema: ListInput,
  readOnly: true,
  concurrencySafe: true,
  destructive: false,
  summarize: (i) => i.path?.trim() || ".",
  run: async (input, ctx) => {
    const resolved = resolveToolPath(
      ctx.cwd,
      input.path,
      isWorkspaceConfined(ctx),
      ctx.allowedRoots
    )
    const stat = fs.statSync(resolved)
    if (!stat.isDirectory()) {
      return {
        content: `Error: '${input.path ?? "."}' is not a directory.`,
        preview: "not a directory",
        ok: false
      }
    }
    const limit = Math.max(1, Math.min(MAX_LIST_ENTRIES, Math.floor(input.limit ?? 100)))
    const entries = fs
      .readdirSync(resolved, { withFileTypes: true })
      .filter((e) => e.name !== ".git" && e.name !== "node_modules")
      .sort((a, b) => {
        if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1
        return a.name.localeCompare(b.name)
      })

    const shown = entries.slice(0, limit)
    const lines = shown.map((entry) => {
      if (entry.isDirectory()) return `[dir]  ${entry.name}/`
      try {
        const size = fs.statSync(path.join(resolved, entry.name)).size
        return `[file] ${entry.name} (${formatByteSize(size)})`
      } catch {
        return `[file] ${entry.name}`
      }
    })
    if (entries.length > shown.length) {
      lines.push(`… (${entries.length - shown.length} more entries omitted)`)
    }
    const rel = path.relative(fs.realpathSync(ctx.cwd), resolved) || "."
    return {
      content: `Directory: ${rel} (${entries.length} entries)\n${lines.join("\n")}`,
      preview: `${entries.length} entries`,
      ok: true
    }
  }
})

const globTool = makeWorkspaceTool({
  name: "glob",
  description:
    "Find files matching a glob pattern (e.g. '**/*.ts', 'apps/*/package.json') using ripgrep `--files` honoring `.gitignore`, sorted by modification time descending.",
  parameters: {
    type: "object",
    properties: {
      pattern: { type: "string", description: "Glob pattern to match against relative file paths" },
      path: { type: "string", description: "Optional subdirectory to search (default: '.')" },
      limit: { type: "number", description: "Maximum number of matches (default: 100)" }
    },
    required: ["pattern"]
  },
  inputSchema: GlobInput,
  readOnly: true,
  concurrencySafe: true,
  destructive: false,
  summarize: (i) => i.pattern,
  run: async (input, ctx) => {
    const confine = isWorkspaceConfined(ctx)
    const rootReal = fs.realpathSync(ctx.cwd)
    const startDir = resolveToolPath(ctx.cwd, input.path, confine, ctx.allowedRoots)
    const startInsideRoot =
      startDir === rootReal || startDir.startsWith(`${rootReal}${path.sep}`)
    const limit = Math.max(
      1,
      Math.min(MAX_GLOB_RESULTS, Math.floor(input.limit ?? DEFAULT_GLOB_RESULTS))
    )
    const normalizedPattern = input.pattern.trim().replaceAll("\\", "/").replace(/^\.\//, "")
    const hasSlash = normalizedPattern.includes("/")
    const regex = globToRegExp(hasSlash ? normalizedPattern : `**/${normalizedPattern}`)

    let candidates: Array<{ readonly fullPath: string; readonly displayPath: string }> | undefined

    if (ctx.disableRipgrepForGlob !== true) {
      const rgRes = await spawnWithProcessGroup({
        command: "rg",
        args: [
          "--files",
          "--no-require-git",
          "--color",
          "never",
          "--glob",
          "!.git",
          "--glob",
          "!node_modules"
        ],
        cwd: startDir,
        timeoutMs: 15_000,
        maxBufferBytes: 4 * 1024 * 1024,
        signal: ctx.signal
      })

      if (rgRes.aborted) {
        return { content: "Glob search aborted.", preview: "aborted", ok: false }
      }

      if (!rgRes.error && !rgRes.timedOut && (rgRes.exitCode === 0 || rgRes.exitCode === 1 || rgRes.maxBufferExceeded)) {
        const matched: Array<{ readonly fullPath: string; readonly displayPath: string }> = []
        for (const rawLine of rgRes.stdout.split(/\r?\n/)) {
          const line = rawLine.trim()
          if (!line) continue
          const relFromStart = line.replaceAll("\\", "/").replace(/^\.\//, "")
          const fullPath = path.resolve(startDir, relFromStart)
          const relFromRoot = startInsideRoot
            ? path.relative(rootReal, fullPath).replaceAll("\\", "/")
            : relFromStart
          if (regex.test(relFromStart) || regex.test(relFromRoot)) {
            matched.push({
              fullPath,
              displayPath: startInsideRoot ? relFromRoot : fullPath
            })
          }
        }
        candidates = matched
      }
    }

    if (candidates === undefined) {
      candidates = walkGlobFallback(startDir, rootReal, startInsideRoot, regex)
    }

    if (confine) {
      const canonicalRoots = resolveCanonicalAllowedRoots(ctx.cwd, ctx.allowedRoots)
      candidates = candidates.filter((item) => {
        try {
          const itemReal = fs.realpathSync(item.fullPath)
          return canonicalRoots.some((root) => isPathInsideCanonicalRoot(itemReal, root))
        } catch {
          return false
        }
      })
    }

    const withMtime = candidates.map((item) => {
      let mtimeMs = 0
      try {
        mtimeMs = fs.statSync(item.fullPath).mtimeMs
      } catch {
        mtimeMs = 0
      }
      return { displayPath: item.displayPath, mtimeMs }
    })

    withMtime.sort((a, b) => {
      if (b.mtimeMs !== a.mtimeMs) return b.mtimeMs - a.mtimeMs
      return a.displayPath.localeCompare(b.displayPath)
    })

    const matches = withMtime.slice(0, limit).map((m) => m.displayPath)
    const content =
      matches.length > 0
        ? `Matches for '${input.pattern}' (${matches.length}${withMtime.length > matches.length ? ` of ${withMtime.length}` : ""}):\n${matches.join("\n")}`
        : `No files matched '${input.pattern}'.`
    const rawOutput = captureRawOutput(content, MAX_TOOL_OUTPUT_CHARS)
    return {
      content: truncateOutput(content),
      ...(rawOutput !== undefined ? { rawOutput } : {}),
      preview: `${matches.length} files`,
      ok: true
    }
  }
})

const grepTool = makeWorkspaceTool({
  name: "grep",
  description:
    "Search text across workspace files using ripgrep. Supports output_mode ('content' | 'files_with_matches' | 'count'), -A/-B/-C context lines, multiline (-U --multiline-dotall), --type, glob filters, head_limit (default 250), and offset pagination.",
  parameters: {
    type: "object",
    properties: {
      pattern: { type: "string", description: "Search string or regular expression" },
      path: { type: "string", description: "Optional file or directory to search" },
      include: { type: "string", description: "Optional file glob filter (e.g. '*.ts')" },
      glob: { type: "string", description: "Optional file glob filter alias (e.g. '*.tsx')" },
      type: { type: "string", description: "Optional ripgrep file type filter (e.g. 'ts', 'rust', 'py')" },
      output_mode: {
        type: "string",
        enum: ["content", "files_with_matches", "count"],
        description: "Output mode: 'content' (default), 'files_with_matches', or 'count'"
      },
      "-A": { type: "number", description: "Number of lines to show after each match (content mode)" },
      "-B": { type: "number", description: "Number of lines to show before each match (content mode)" },
      "-C": { type: "number", description: "Number of context lines before and after each match (content mode)" },
      "-n": { type: "boolean", description: "Show line numbers in content mode (default: true)" },
      "-i": { type: "boolean", description: "Case-insensitive search (overrides case_sensitive)" },
      case_sensitive: {
        type: "boolean",
        description: "Whether search is case-sensitive (default: false)"
      },
      multiline: {
        type: "boolean",
        description: "Enable multiline matching (-U --multiline-dotall) where '.' matches newlines"
      },
      head_limit: {
        type: "number",
        description: "Maximum number of result lines/entries to return after offset (default: 250, 0 for max)"
      },
      offset: {
        type: "number",
        description: "Skip the first N result lines/entries before applying head_limit (default: 0)"
      },
      max_results: {
        type: "number",
        description: "Backward-compatible alias for head_limit"
      }
    },
    required: ["pattern"]
  },
  inputSchema: GrepInput,
  readOnly: true,
  concurrencySafe: true,
  destructive: false,
  validate: (i) =>
    i.pattern?.trim() || i.query?.trim()
      ? { ok: true }
      : { ok: false, error: "Invalid arguments for grep: Missing required parameter 'pattern'." },
  summarize: (i) => {
    const q = i.pattern?.trim() || i.query?.trim() || ""
    const filter = i.include?.trim() || i.glob?.trim() || (i.type?.trim() ? `type:${i.type.trim()}` : undefined)
    const parts = [`"${q}"`]
    if (filter) parts.push(filter)
    if (i.path && i.path.trim().length > 0 && i.path.trim() !== ".")
      parts.push(`in ${i.path.trim()}`)
    return parts.join(", ")
  },
  run: async (input, ctx) => {
    const query = input.pattern?.trim() || input.query?.trim()
    if (!query) {
      return { content: "Error: 'pattern' is required.", preview: "missing pattern", ok: false }
    }
    const rootReal = fs.realpathSync(ctx.cwd)
    const searchTarget = resolveToolPath(
      ctx.cwd,
      input.path,
      isWorkspaceConfined(ctx),
      ctx.allowedRoots
    )
    const outputMode = input.output_mode ?? "content"
    const rawLimit =
      input.head_limit !== undefined
        ? input.head_limit === 0
          ? MAX_GREP_HEAD_LIMIT
          : input.head_limit
        : input.max_results !== undefined
          ? input.max_results
          : DEFAULT_GREP_HEAD_LIMIT
    const headLimit = Math.max(1, Math.min(MAX_GREP_HEAD_LIMIT, Math.floor(rawLimit)))
    const offset = Math.max(0, Math.floor(input.offset ?? 0))
    const includeGlob = input.include?.trim() || input.glob?.trim()
    const fileType = input.type?.trim()
    const caseInsensitive =
      input["-i"] !== undefined ? input["-i"] === true : input.case_sensitive !== true

    const args: Array<string> = [
      "--color",
      "never",
      "--glob",
      "!.git",
      "--glob",
      "!node_modules"
    ]

    if (outputMode === "files_with_matches") {
      args.push("--files-with-matches")
    } else if (outputMode === "count") {
      args.push("--count")
    } else {
      args.push(
        input["-n"] === false ? "--no-line-number" : "--line-number",
        "--no-heading",
        "--max-columns",
        "200",
        "--max-columns-preview"
      )
      const ctxBoth = input["-C"] ?? input.context
      const ctxBefore = input["-B"] ?? input.before_context
      const ctxAfter = input["-A"] ?? input.after_context
      if (typeof ctxBoth === "number" && Number.isFinite(ctxBoth) && ctxBoth > 0) {
        args.push("-C", String(Math.floor(ctxBoth)))
      }
      if (typeof ctxBefore === "number" && Number.isFinite(ctxBefore) && ctxBefore > 0) {
        args.push("-B", String(Math.floor(ctxBefore)))
      }
      if (typeof ctxAfter === "number" && Number.isFinite(ctxAfter) && ctxAfter > 0) {
        args.push("-A", String(Math.floor(ctxAfter)))
      }
    }

    if (caseInsensitive) {
      args.push("--ignore-case")
    }
    if (input.multiline === true) {
      args.push("-U", "--multiline-dotall")
    }
    if (fileType) {
      args.push("--type", fileType)
    }
    if (includeGlob) {
      args.push("--glob", includeGlob)
    }
    args.push("--", query, searchTarget)

    const res = await spawnWithProcessGroup({
      command: "rg",
      args,
      cwd: rootReal,
      timeoutMs: 20_000,
      maxBufferBytes: 4 * 1024 * 1024,
      signal: ctx.signal
    })
    if (res.aborted) {
      return { content: "Search aborted.", preview: "aborted", ok: false }
    }
    if (res.error) {
      return { content: `grep failed: ${res.error.message}`, preview: "search error", ok: false }
    }
    if (res.timedOut) {
      return {
        content: "grep failed: timed out after 20000ms",
        preview: "search error",
        ok: false
      }
    }
    if (res.exitCode === 1) {
      return { content: `No matches for '${query}'.`, preview: "0 matches", ok: true }
    }
    if (res.exitCode !== 0 && !res.maxBufferExceeded) {
      const detail = res.stderr.trim() || `exit ${res.exitCode ?? res.signal ?? "error"}`
      return { content: `grep failed: ${detail}`, preview: "search error", ok: false }
    }

    const rootPrefix = `${rootReal}${path.sep}`
    const allLines = res.stdout
      .split(/\r?\n/)
      .filter((l) => l.length > 0)
      .map((line) => {
        if (line.startsWith(rootPrefix)) return line.slice(rootPrefix.length)
        if (line.startsWith(`${rootReal}/`)) return line.slice(rootReal.length + 1)
        return line
      })

    const shown = allLines.slice(offset, offset + headLimit)
    const hasMore = offset + shown.length < allLines.length
    const unitLabel = outputMode === "content" ? "matches" : "files"

    if (shown.length === 0) {
      const emptyMsg =
        offset > 0 && allLines.length > 0
          ? `No matches for '${query}' at offset ${offset} (${allLines.length} total).`
          : `No matches for '${query}'.`
      return { content: emptyMsg, preview: `0 ${unitLabel}`, ok: true }
    }

    const rangeSuffix =
      offset > 0 || hasMore
        ? ` (showing ${offset + 1}-${offset + shown.length} of ${allLines.length})`
        : ` (${shown.length})`
    const fullText = `Matches for '${query}'${rangeSuffix}:\n${shown.join("\n")}`
    const rawOutput = captureRawOutput(fullText, MAX_TOOL_OUTPUT_CHARS)
    return {
      content: truncateOutput(fullText),
      ...(rawOutput !== undefined ? { rawOutput } : {}),
      preview: `${shown.length} ${unitLabel}`,
      ok: true
    }
  }
})

const envInfoTool = makeWorkspaceTool({
  name: "env_info",
  description:
    "Return read-only runtime & environment details: active model/provider/mode, current working directory, OS/architecture, runtime versions, and git HEAD/branch (never exposes secrets).",
  parameters: {
    type: "object",
    properties: {},
    required: []
  },
  inputSchema: EnvInfoInput,
  readOnly: true,
  concurrencySafe: true,
  destructive: false,
  summarize: () => "",
  run: async (_input, ctx) => {
    let gitBranch = "(not a git repo)"
    let gitHead = ""
    try {
      const branchRes = await execFileAsync(
        "git",
        ["-C", ctx.cwd, "rev-parse", "--abbrev-ref", "HEAD"],
        { timeout: 3000 }
      )
      const headRes = await execFileAsync("git", ["-C", ctx.cwd, "rev-parse", "--short", "HEAD"], {
        timeout: 3000
      })
      gitBranch = branchRes.stdout.trim()
      gitHead = headRes.stdout.trim()
    } catch {
      // not a git repo
    }

    const runtime =
      "Bun" in globalThis ? `Bun ${process.versions["bun"] ?? ""}` : `Node ${process.versions.node}`
    const modelLine = ctx.model
      ? `${ctx.model}${ctx.modelLabel && ctx.modelLabel !== ctx.model ? ` — ${ctx.modelLabel}` : ""}`
      : undefined
    const lines: Array<string> = []
    if (modelLine) lines.push(`model:     ${modelLine}`)
    if (ctx.provider) {
      lines.push(`provider:  ${ctx.provider}${ctx.mode ? ` (mode: ${ctx.mode})` : ""}`)
    }
    if (ctx.endpointBaseUrl) lines.push(`endpoint:  ${ctx.endpointBaseUrl}`)
    const sandboxStatus = resolveHostShellSandboxStatus(ctx.sandbox)
    lines.push(
      `cwd:       ${ctx.cwd}`,
      `platform:  ${process.platform} (${os.release()}) · ${process.arch}`,
      `cpus:      ${os.cpus().length}`,
      `runtime:   ${runtime.trim()}`,
      `sandbox:   ${sandboxStatus}`,
      `git:       ${gitBranch}${gitHead ? ` @ ${gitHead}` : ""}`
    )

    return {
      content: lines.join("\n"),
      preview: ctx.model
        ? `${ctx.model} · ${process.platform}/${process.arch}`
        : `${process.platform}/${process.arch}`,
      ok: true
    }
  }
})

// --- Write & Shell Tools (sequential execution, TCC-guarded, post-edit syntax grounded) ---

const writeTool = makeWorkspaceTool({
  name: "write",
  description:
    "Create or overwrite a UTF-8 file inside the workspace (creates parent directories automatically and runs syntax integrity checks on .ts/.json/.py/.coax).",
  parameters: {
    type: "object",
    properties: {
      filePath: {
        type: "string",
        description: "Relative path to create or overwrite inside the workspace"
      },
      content: { type: "string", description: "Full UTF-8 file content to write" }
    },
    required: ["filePath", "content"]
  },
  inputSchema: WriteInput,
  readOnly: false,
  concurrencySafe: false,
  destructive: true,
  validate: (i) =>
    i.filePath?.trim() || i.path?.trim()
      ? { ok: true }
      : { ok: false, error: "Invalid arguments for write: Missing required parameter 'filePath'." },
  summarize: (i) => i.filePath?.trim() || i.path?.trim() || "",
  run: async (input, ctx) => {
    const rawPath = input.filePath?.trim() || input.path?.trim()
    if (!rawPath) {
      return { content: "Error: 'filePath' is required.", preview: "missing path", ok: false }
    }
    const resolved = resolveToolPath(
      ctx.cwd,
      rawPath,
      isWorkspaceConfined(ctx),
      ctx.allowedRoots
    )
    if (ctx.fileStateCache && fs.existsSync(resolved)) {
      const existingStat = fs.statSync(resolved)
      if (!existingStat.isFile()) {
        return {
          content: `Error: '${rawPath}' is not a regular file.`,
          preview: "not a file",
          ok: false
        }
      }
      const freshness = ctx.fileStateCache.checkFreshness(resolved, existingStat)
      if (freshness.status === "unread") {
        return {
          content: `Error: File must be read before editing; call read first on '${rawPath}' before overwriting an existing file.`,
          preview: "read required before write",
          ok: false
        }
      }
      if (freshness.status === "stale") {
        return {
          content: `Error: File modified on disk since last read; re-read before editing '${rawPath}' (${freshness.reason}).`,
          preview: "file modified on disk",
          ok: false
        }
      }
    }
    fs.mkdirSync(path.dirname(resolved), { recursive: true })
    const tmpPath = `${resolved}.${process.pid}.tmp`
    fs.writeFileSync(tmpPath, input.content, "utf8")
    fs.renameSync(tmpPath, resolved)

    const lineCount = input.content.length === 0 ? 0 : input.content.split(/\r?\n/).length
    const postBuf = Buffer.from(input.content, "utf8")
    if (ctx.fileStateCache) {
      const postStat = fs.statSync(resolved)
      ctx.fileStateCache.recordWrite({
        path: resolved,
        mtimeMs: postStat.mtimeMs,
        size: postStat.size,
        contentHash: computeFileContentHash(postBuf),
        byteLength: postBuf.byteLength,
        readAtMs: Date.now(),
        lastOp: "write",
        lineCount
      })
    }
    const displayPath = formatToolDisplayPath(ctx.cwd, resolved)
    const integrityWarning = checkEditIntegrity(ctx.cwd, resolved)
    const message = integrityWarning
      ? `Wrote ${displayPath} (${lineCount} lines, ${formatByteSize(postBuf.byteLength)}).\n${integrityWarning}`
      : `Wrote ${displayPath} (${lineCount} lines, ${formatByteSize(postBuf.byteLength)}).`
    return {
      content: message,
      preview: integrityWarning ? `${lineCount} lines · syntax warning` : `${lineCount} lines`,
      ok: true,
      mutated: true
    }
  }
})

const editTool = makeWorkspaceTool({
  name: "edit",
  description:
    "Perform an exact string replacement inside an existing file (fail-closed if oldString is missing or matches multiple locations unless replaceAll is true; runs syntax integrity checks).",
  parameters: {
    type: "object",
    properties: {
      filePath: { type: "string", description: "Path to the existing file (relative, `~/`, or absolute)" },
      oldString: { type: "string", description: "Exact existing text to replace" },
      newString: { type: "string", description: "Replacement text" },
      replaceAll: {
        type: "boolean",
        description: "Replace all occurrences instead of requiring a unique match (default: false)"
      }
    },
    required: ["filePath", "oldString", "newString"]
  },
  inputSchema: EditInput,
  readOnly: false,
  concurrencySafe: false,
  destructive: true,
  validate: (i) =>
    i.filePath?.trim() || i.path?.trim()
      ? { ok: true }
      : { ok: false, error: "Invalid arguments for edit: Missing required parameter 'filePath'." },
  summarize: (i) => i.filePath?.trim() || i.path?.trim() || "",
  run: async (input, ctx) => {
    const rawPath = input.filePath?.trim() || input.path?.trim()
    if (!rawPath) {
      return { content: "Error: 'filePath' is required.", preview: "missing path", ok: false }
    }
    const resolved = resolveToolPath(
      ctx.cwd,
      rawPath,
      isWorkspaceConfined(ctx),
      ctx.allowedRoots
    )
    const stat = fs.statSync(resolved)
    if (!stat.isFile()) {
      return {
        content: `Error: '${rawPath}' is not a regular file.`,
        preview: "not a file",
        ok: false
      }
    }
    const rawBuf = fs.readFileSync(resolved)
    if (ctx.fileStateCache) {
      const freshness = ctx.fileStateCache.checkFreshness(resolved, stat, rawBuf)
      if (freshness.status === "unread") {
        return {
          content: `Error: File must be read before editing; call read first on '${rawPath}'.`,
          preview: "read required before edit",
          ok: false
        }
      }
      if (freshness.status === "stale") {
        return {
          content: `Error: File modified on disk since last read; re-read before editing '${rawPath}' (${freshness.reason}).`,
          preview: "file modified on disk",
          ok: false
        }
      }
    }
    const original = rawBuf.toString("utf8")
    const occurrences = original.split(input.oldString).length - 1
    if (occurrences === 0) {
      return {
        content: `Error: oldString was not found in '${rawPath}'. Read the file first to get exact text.`,
        preview: "target not found",
        ok: false
      }
    }
    if (occurrences > 1 && input.replaceAll !== true) {
      return {
        content: `Error: oldString matched ${occurrences} locations in '${rawPath}'. Provide more surrounding context or set replaceAll: true.`,
        preview: `ambiguous (${occurrences} matches)`,
        ok: false
      }
    }

    const updated =
      input.replaceAll === true
        ? original.replaceAll(input.oldString, () => input.newString)
        : original.replace(input.oldString, () => input.newString)
    const tmpPath = `${resolved}.${process.pid}.tmp`
    fs.writeFileSync(tmpPath, updated, "utf8")
    fs.renameSync(tmpPath, resolved)

    if (ctx.fileStateCache) {
      const postStat = fs.statSync(resolved)
      const postBuf = Buffer.from(updated, "utf8")
      const lineCount = updated.length === 0 ? 0 : updated.split(/\r?\n/).length
      ctx.fileStateCache.recordWrite({
        path: resolved,
        mtimeMs: postStat.mtimeMs,
        size: postStat.size,
        contentHash: computeFileContentHash(postBuf),
        byteLength: postBuf.byteLength,
        readAtMs: Date.now(),
        lastOp: "edit",
        lineCount
      })
    }

    const rel = formatToolDisplayPath(ctx.cwd, resolved)
    const integrityWarning = checkEditIntegrity(ctx.cwd, resolved)
    const countLabel = occurrences === 1 ? "1 replacement" : `${occurrences} replacements`
    const message = integrityWarning
      ? `Edited ${rel} (${countLabel}).\n${integrityWarning}`
      : `Edited ${rel} (${countLabel}).`
    return {
      content: message,
      preview: integrityWarning ? `${countLabel} · syntax warning` : countLabel,
      ok: true,
      mutated: true
    }
  }
})

const bashTool = makeWorkspaceTool({
  name: "bash",
  description:
    "Run a shell command with persistent session working directory across calls (unsandboxed / full-access by default; optional host OS sandbox when enabled). Bounded timeout (default 30s, max 600s) and output watchdog enforced.",
  parameters: {
    type: "object",
    properties: {
      command: { type: "string", description: "Shell command to execute" },
      workdir: {
        type: "string",
        description: "Optional one-shot working directory override (relative, `~/`, or absolute)"
      },
      timeoutMs: {
        type: "number",
        description: "Optional timeout in milliseconds (default: 30000, max: 600000)"
      },
      dangerouslyDisableSandbox: {
        type: "boolean",
        description:
          "Explicitly disable the host OS shell sandbox for this invocation (audited; requires explicit approval and never bypasses permissions)"
      },
      run_in_background: {
        type: "boolean",
        description:
          "Run the command asynchronously as a background task and return immediately with { taskId, outputFile, status: 'running' }"
      }
    },
    required: ["command"]
  },
  inputSchema: BashInput,
  readOnly: false,
  concurrencySafe: false,
  destructive: true,
  isReadOnly: (i) => (i !== undefined ? isReadOnlyShellCommand(i.command) : false),
  isConcurrencySafe: (i) => (i !== undefined ? isReadOnlyShellCommand(i.command) : false),
  isDestructive: (i) => (i !== undefined ? !isReadOnlyShellCommand(i.command) : true),
  validate: (i) =>
    i.command.trim().length > 0
      ? { ok: true }
      : { ok: false, error: "Invalid arguments for bash: 'command' must be a non-empty string." },
  summarize: (i) => {
    const compact = i.command.replace(/\s+/g, " ").trim()
    const base = compact.length > 64 ? `${compact.slice(0, 61)}…` : compact
    const tags: Array<string> = []
    if (i.run_in_background === true) tags.push("bg")
    if (i.dangerouslyDisableSandbox === true) tags.push("unsandboxed")
    return tags.length > 0 ? `${base} [${tags.join(", ")}]` : base
  },
  run: async (input, ctx) => {
    const confine = isWorkspaceConfined(ctx)
    const extraRoots = resolveAllowedRootsList(ctx.allowedRoots)
    const shouldPersistCwd =
      input.run_in_background !== true &&
      ctx.persistBashCwd !== false &&
      input.workdir === undefined &&
      process.platform !== "win32"

    const prevSessionCwd = shouldPersistCwd
      ? getSessionBashCwd(ctx.sessionId, ctx.cwd)
      : resolveToolPath(ctx.cwd, undefined, confine, extraRoots)

    const workdir =
      input.workdir !== undefined
        ? resolveToolPath(ctx.cwd, input.workdir, confine, extraRoots)
        : confine
          ? resolveToolPath(ctx.cwd, prevSessionCwd, true, extraRoots)
          : prevSessionCwd

    const timeout = Math.max(
      1000,
      Math.min(MAX_BASH_TIMEOUT_MS, Math.floor(input.timeoutMs ?? DEFAULT_BASH_TIMEOUT_MS))
    )
    const shellBin = process.platform === "darwin" ? "/bin/zsh" : "/bin/sh"
    const shellFlag = "-c"
    const mutated =
      isPotentiallyMutatingShellCommand(input.command) ||
      /\bgit\s+(?:pull|stash|checkout|reset|rebase|merge|commit|cherry-pick|fetch)\b/i.test(
        input.command
      )

    const sandboxOpts = ctx.sandbox
    const requestedBypass = input.dangerouslyDisableSandbox === true
    // Unsandboxed / full-access by default when no explicit `ctx.sandbox` config is provided
    const defaultEnabled =
      sandboxOpts?.enabled !== undefined
        ? sandboxOpts.enabled
        : sandboxOpts !== undefined
          ? process.env["OA_DISABLE_HOST_SANDBOX"] !== "1"
          : process.env["OA_ENABLE_HOST_SANDBOX"] === "1" &&
            process.env["OA_DISABLE_HOST_SANDBOX"] !== "1"
    const sandboxEnabled = !requestedBypass && defaultEnabled
    const maxOutputBytes = resolveMaxShellOutputBytes(sandboxOpts)
    const sessionsRoot =
      sandboxOpts?.sessionsRoot ??
      (sandboxOpts?.homeDir
        ? path.join(sandboxOpts.homeDir, ".openagents", "sessions")
        : resolveOpenAgentsSessionsRoot())

    const bareGitSnapshot = captureBareGitPreSnapshot(workdir)

    let effectiveParentEnv: NodeJS.ProcessEnv = process.env
    if (ctx.loginShellEnvSnapshot) {
      effectiveParentEnv = mergeLoginShellEnv(ctx.loginShellEnvSnapshot, process.env)
    } else if (
      ctx.captureLoginShellEnv === true ||
      process.env["OA_BASH_LOGIN_ENV_SNAPSHOT"] === "1"
    ) {
      const snapshot = await getCachedLoginShellEnvSnapshot()
      if (Object.keys(snapshot).length > 0) {
        effectiveParentEnv = mergeLoginShellEnv(snapshot, process.env)
      }
    }

    const childEnv = scrubSubprocessEnv(effectiveParentEnv, {
      scrubEnv: ctx.scrubEnv !== false,
      envAllowlist: ctx.envAllowlist,
      extraEnv: { PAGER: "cat", GIT_TERMINAL_PROMPT: "0" }
    })

    const invocation: {
      command: string
      cwd: string
      timeout: number
      shell: string
      env: Record<string, string | undefined>
    } = {
      command: input.command,
      cwd: workdir,
      timeout,
      shell: shellBin,
      env: childEnv
    }

    // Wrap the inner shell command with `pwd -P` EXIT capture FIRST (before `sandbox-exec`/`bwrap`
    // wrapping) so `pwd -P` executes inside the sandboxed child shell where `cd` occurred rather
    // than in an outer launcher shell. Ensure the pwd capture directory exists and is explicitly
    // writable inside the sandbox profile.
    let pwdFilePath: string | undefined
    let fallbackPwdDir: string | undefined
    if (shouldPersistCwd) {
      const sidSegment =
        (ctx.sessionId || childEnv["OPENCODE_SESSION_ID"] || "default").replace(
          /[^a-zA-Z0-9._-]/g,
          "_"
        ) || "default"
      const preferredPwdDir = path.join(sessionsRoot, sidSegment, "sandbox", "tmp")
      try {
        fs.mkdirSync(preferredPwdDir, { recursive: true, mode: 0o700 })
        const canonicalPwdDir = fs.realpathSync(preferredPwdDir)
        pwdFilePath = path.join(
          canonicalPwdDir,
          `pwd-${Date.now()}-${crypto.randomBytes(6).toString("hex")}.tmp`
        )
      } catch {
        try {
          const baseTmp = fs.realpathSync(os.tmpdir())
          fallbackPwdDir = fs.mkdtempSync(path.join(baseTmp, "oa-bash-pwd-"))
          pwdFilePath = path.join(
            fallbackPwdDir,
            `pwd-${Date.now()}-${crypto.randomBytes(6).toString("hex")}.tmp`
          )
        } catch {
          pwdFilePath = undefined
        }
      }
      if (pwdFilePath) {
        try {
          fs.rmSync(pwdFilePath, { force: true })
          fs.rmSync(`${pwdFilePath}.part`, { force: true })
          invocation.command = wrapCommandWithPwdCapture(invocation.command, pwdFilePath)
        } catch {
          pwdFilePath = undefined
        }
      }
    }

    const combinedExtraAllowedWriteDirs = [
      ...(sandboxOpts?.extraAllowedWriteDirs ?? []),
      ...extraRoots,
      ...(pwdFilePath ? [path.dirname(pwdFilePath)] : [])
    ]

    const receipt = wrapShellCreateBeforeInvocation(invocation, {
      enabled: sandboxEnabled,
      sessionsRoot,
      sessionId: ctx.sessionId,
      workspaceRoot: ctx.cwd,
      ...(combinedExtraAllowedWriteDirs.length > 0
        ? { extraAllowedWriteDirs: combinedExtraAllowedWriteDirs }
        : {}),
      extraDeniedWriteDirs: sandboxOpts?.extraDeniedWriteDirs,
      maxShellOutputBytes: maxOutputBytes,
      homeDir: sandboxOpts?.homeDir,
      platform: sandboxOpts?.platform,
      sandboxExecPath: sandboxOpts?.sandboxExecPath,
      bwrapPath: sandboxOpts?.bwrapPath
    })

    const effectiveStatus: HostShellSandboxStatus = sandboxEnabled ? receipt.backend : "off"
    const auditNote = requestedBypass
      ? "Host OS shell sandbox bypassed via dangerouslyDisableSandbox=true (audited opt-out)."
      : !sandboxEnabled
        ? "Host OS shell sandbox disabled by configuration."
        : receipt.backend === "unsupported"
          ? "Host OS shell sandbox unavailable on this platform (backend=unsupported)."
          : undefined

    const sandboxTempFiles = [receipt.pidFilePath, receipt.profilePath].filter(
      (f): f is string => typeof f === "string" && f.length > 0
    )

    if (input.run_in_background === true) {
      if (!ctx.backgroundBash) {
        for (const tempArtifact of sandboxTempFiles) {
          try {
            fs.rmSync(tempArtifact, { force: true })
          } catch {
            // Best-effort cleanup
          }
        }
        return {
          ok: false,
          preview: "background unavailable",
          content: "Error: background bash execution is not configured in this session."
        }
      }
      const launched = await ctx.backgroundBash({
        command: invocation.command,
        shell: invocation.shell,
        shellFlag,
        cwd: invocation.cwd,
        env: invocation.env,
        timeoutMs: timeout,
        rawCommand: input.command,
        mutated,
        cleanupFilesOnExit: sandboxTempFiles
      })
      const bgAudit: HostShellSandboxAuditReceipt = {
        receipt,
        status: effectiveStatus,
        dangerouslyDisableSandbox: requestedBypass,
        ...(auditNote !== undefined ? { auditNote } : {}),
        watchdogTriggered: false,
        bareGitScrubbed: false
      }
      sandboxOpts?.onReceipt?.(bgAudit)
      return {
        ok: true,
        mutated,
        preview: `backgrounded (${launched.taskId})`,
        content: JSON.stringify({
          taskId: launched.taskId,
          outputFile: launched.outputFile,
          status: launched.status
        }),
        sandboxAudit: bgAudit
      }
    }

    const ownsWatchdog = sandboxOpts?.watchdog === undefined
    const watchdog =
      sandboxOpts?.watchdog ??
      new ShellOutputWatchdog({
        maxOutputBytes,
        pollIntervalMs: sandboxOpts?.watchdogPollIntervalMs ?? 50,
        shellOutputDirs: []
      })
    const effectiveWatchdogMaxBytes = watchdog.getMaxOutputBytes()

    const outDir = path.join(path.dirname(receipt.sessionScopedTmpDir), "out")
    fs.mkdirSync(outDir, { recursive: true })
    const outFilePath = path.join(
      outDir,
      `bash-${Date.now()}-${crypto.randomBytes(4).toString("hex")}.out`
    )
    let outFd: number | null = null
    let writtenOutBytes = 0
    let watchdogTriggered = false
    let watchdogBytesObserved = 0
    let childPid: number | undefined
    let promotedTarget: ForegroundBashPromotionTarget | undefined
    let unregisterForeground: (() => void) | undefined

    try {
      outFd = fs.openSync(outFilePath, "w", 0o600)
      if (receipt.wrapped && receipt.pidFilePath) {
        watchdog.registerPidFile(receipt.pidFilePath)
      }

      const res = await spawnWithProcessGroup({
        command: invocation.shell,
        args: [shellFlag, invocation.command],
        cwd: invocation.cwd,
        timeoutMs: timeout,
        maxBufferBytes: 1024 * 1024,
        killOnMaxBuffer: false,
        env: invocation.env,
        signal: ctx.signal,
        onSpawn: (pid) => {
          childPid = pid
          watchdog.registerOutputFile(outFilePath, pid, (ev) => {
            watchdogTriggered = true
            watchdogBytesObserved = ev.bytesObserved
          })
        },
        onPromotionReady: (promoteFn) => {
          if (!ctx.registerForegroundBash) return
          unregisterForeground = ctx.registerForegroundBash({
            command: input.command,
            cwd: workdir,
            getPid: () => childPid,
            cleanupFilesOnExit: [
              ...sandboxTempFiles,
              ...(pwdFilePath ? [pwdFilePath, `${pwdFilePath}.part`] : [])
            ],
            promote: (target) => {
              promotedTarget = target
              promoteFn(target)
            }
          })
        },
        onOutputChunk: (chunk) => {
          if (watchdogTriggered || outFd === null) return
          try {
            fs.writeSync(outFd, chunk)
            writtenOutBytes += chunk.byteLength
          } catch {
            // Ignore write errors if the fd was closed during teardown
          }
          if (writtenOutBytes > effectiveWatchdogMaxBytes && !watchdogTriggered) {
            watchdog.scanOnce()
          }
        }
      })

      if (res.promoted && promotedTarget) {
        const promotedAudit: HostShellSandboxAuditReceipt = {
          receipt,
          status: effectiveStatus,
          dangerouslyDisableSandbox: requestedBypass,
          ...(auditNote !== undefined ? { auditNote } : {}),
          watchdogTriggered: false,
          bareGitScrubbed: false
        }
        sandboxOpts?.onReceipt?.(promotedAudit)
        return {
          ok: true,
          mutated,
          preview: `backgrounded (${promotedTarget.taskId})`,
          content: JSON.stringify({
            taskId: promotedTarget.taskId,
            outputFile: promotedTarget.outputFile,
            status: "running",
            promoted: true
          }),
          sandboxAudit: promotedAudit
        }
      }

      // Persist updated working directory from atomic O_NOFOLLOW-safe pwd file
      if (shouldPersistCwd && pwdFilePath) {
        const capturedPwd = readPwdFileNoFollow(pwdFilePath)
        if (capturedPwd) {
          try {
            const candidateDir = confine
              ? confineToAllowedRoots(ctx.cwd, capturedPwd, extraRoots)
              : fs.realpathSync(capturedPwd)
            if (fs.statSync(candidateDir).isDirectory()) {
              setSessionBashCwd(ctx.sessionId, ctx.cwd, candidateDir)
              if (candidateDir !== prevSessionCwd) {
                ctx.onBashCwdChange?.(candidateDir, prevSessionCwd)
              }
            }
          } catch {
            // Ignore invalid, vanished, or out-of-workspace pwd captures
          }
        }
      }

      const scrubRes = scrubPlantedBareGitEscape(bareGitSnapshot)
      const sandboxAudit: HostShellSandboxAuditReceipt = {
        receipt,
        status: effectiveStatus,
        dangerouslyDisableSandbox: requestedBypass,
        ...(auditNote !== undefined ? { auditNote } : {}),
        watchdogTriggered,
        ...(watchdogTriggered ? { watchdogBytesObserved } : {}),
        bareGitScrubbed: scrubRes.scrubbed,
        ...(scrubRes.details.length > 0 ? { bareGitScrubDetails: scrubRes.details } : {})
      }
      sandboxOpts?.onReceipt?.(sandboxAudit)

      const combined = [res.stdout.trimEnd(), res.stderr.trimEnd()]
        .filter((s) => s.length > 0)
        .join("\n")

      const trailingNotes: Array<string> = []
      if (requestedBypass && auditNote) {
        trailingNotes.push(`[sandbox audit] ${auditNote}`)
      }
      if (scrubRes.scrubbed) {
        trailingNotes.push(`[sandbox bare-git scrub] ${scrubRes.details.join("; ")}`)
      }
      const appendNotes = (text: string): string =>
        trailingNotes.length > 0 ? `${text}\n${trailingNotes.join("\n")}` : text

      if (res.aborted) {
        const abortedText = appendNotes(
          combined.length > 0 ? `aborted\n${combined}` : "Command aborted."
        )
        const rawOutput = captureRawOutput(abortedText, MAX_BASH_OUTPUT_CHARS)
        return {
          content: truncateOutput(abortedText, MAX_BASH_OUTPUT_CHARS),
          ...(rawOutput !== undefined ? { rawOutput } : {}),
          preview: "aborted",
          ok: false,
          mutated,
          sandboxAudit
        }
      }

      if (watchdogTriggered) {
        const watchdogHeader = `ShellOutputWatchdog terminated runaway process group: output exceeded limit (${effectiveWatchdogMaxBytes} bytes; observed ${watchdogBytesObserved} bytes).`
        const fullText = appendNotes(
          combined.length > 0 ? `${watchdogHeader}\n${combined}` : watchdogHeader
        )
        const rawOutput = captureRawOutput(fullText, MAX_BASH_OUTPUT_CHARS)
        return {
          content: truncateOutput(fullText, MAX_BASH_OUTPUT_CHARS),
          ...(rawOutput !== undefined ? { rawOutput } : {}),
          preview: "output watchdog terminated",
          ok: false,
          mutated,
          sandboxAudit
        }
      }

      if (res.error) {
        return {
          content: appendNotes(`exit error: ${res.error.message}`),
          preview: "exit error",
          ok: false,
          mutated,
          sandboxAudit
        }
      }

      if (res.exitCode === 0 && !res.timedOut) {
        const lineCount = combined.length > 0 ? combined.split(/\r?\n/).length : 0
        const fullText = appendNotes(
          combined.length > 0 ? `exit 0\n${combined}` : "exit 0 (no output)"
        )
        const rawOutput = captureRawOutput(fullText, MAX_BASH_OUTPUT_CHARS)
        return {
          content: truncateOutput(fullText, MAX_BASH_OUTPUT_CHARS),
          ...(rawOutput !== undefined ? { rawOutput } : {}),
          preview: lineCount > 0 ? `exit 0 · ${lineCount} lines` : "exit 0",
          ok: true,
          mutated,
          sandboxAudit
        }
      }

      const statusLabel = res.timedOut
        ? `timed out after ${timeout}ms`
        : `exit ${res.exitCode !== null ? String(res.exitCode) : (res.signal ?? "error")}`
      if (
        receipt.wrapped &&
        !res.timedOut &&
        /Operation not permitted|Read-only file system|Permission denied/i.test(combined)
      ) {
        trailingNotes.unshift(
          `[host sandbox (${receipt.backend})] Blocked by OS sandbox policy (writes confined to ${receipt.canonicalCwd} and ${receipt.sessionScopedTmpDir}; sensitive home paths denied).`
        )
      }
      const fullText = appendNotes(
        combined.length > 0 ? `${statusLabel}\n${combined}` : statusLabel
      )
      const rawOutput = captureRawOutput(fullText, MAX_BASH_OUTPUT_CHARS)
      return {
        content: truncateOutput(fullText, MAX_BASH_OUTPUT_CHARS),
        ...(rawOutput !== undefined ? { rawOutput } : {}),
        preview: statusLabel,
        ok: false,
        mutated,
        sandboxAudit
      }
    } finally {
      unregisterForeground?.()
      if (outFd !== null) {
        try {
          fs.closeSync(outFd)
        } catch {
          // Ignore close errors
        }
      }
      watchdog.unregisterOutputFile(outFilePath)
      if (!promotedTarget && receipt.pidFilePath) {
        watchdog.unregisterPidFile(receipt.pidFilePath)
      }
      if (ownsWatchdog) {
        watchdog.dispose()
      }
      const artifactsToDelete = promotedTarget
        ? [outFilePath]
        : [
            outFilePath,
            receipt.pidFilePath,
            receipt.profilePath,
            pwdFilePath,
            ...(pwdFilePath ? [`${pwdFilePath}.part`] : []),
            fallbackPwdDir
          ]
      for (const tempArtifact of artifactsToDelete) {
        if (tempArtifact) {
          try {
            fs.rmSync(tempArtifact, { recursive: true, force: true })
          } catch {
            // Best-effort cleanup of per-invocation sandbox artifacts
          }
        }
      }
    }
  }
})

const READ_ONLY_TOOLS: ReadonlyArray<WorkspaceTool> = [
  envInfoTool,
  globTool,
  grepTool,
  listTool,
  readTool
]

const WRITE_AND_SHELL_TOOLS: ReadonlyArray<WorkspaceTool> = [bashTool, editTool, writeTool]

/**
 * Return the canonical, deterministically sorted OpenAgents workspace tool pool.
 */
export function createWorkspaceTools(
  options: CreateWorkspaceToolsOptions = {}
): ReadonlyArray<WorkspaceTool> {
  const baseList = options.readOnly
    ? [...READ_ONLY_TOOLS]
    : [...READ_ONLY_TOOLS, ...WRITE_AND_SHELL_TOOLS]
  const sorted = baseList.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  if (
    typeof options.confineWorkspace !== "boolean" &&
    options.allowedRoots === undefined &&
    options.sandbox === undefined &&
    typeof options.scrubEnv !== "boolean" &&
    options.envAllowlist === undefined
  ) {
    return sorted
  }
  const defaultConfine = options.confineWorkspace
  const defaultAllowedRoots = options.allowedRoots
  const defaultSandbox = options.sandbox
  const defaultScrubEnv = options.scrubEnv
  const defaultEnvAllowlist = options.envAllowlist
  return sorted.map((tool) => ({
    ...tool,
    executeRaw(rawArgs: string, ctx: WorkspaceToolContext) {
      const mergedSandbox =
        defaultSandbox !== undefined || ctx.sandbox !== undefined
          ? { ...defaultSandbox, ...ctx.sandbox }
          : undefined
      const mergedAllowedRoots: AllowedRootsOption | undefined =
        defaultAllowedRoots !== undefined && ctx.allowedRoots !== undefined
          ? () => [
              ...resolveAllowedRootsList(defaultAllowedRoots),
              ...resolveAllowedRootsList(ctx.allowedRoots)
            ]
          : (ctx.allowedRoots ?? defaultAllowedRoots)
      return tool.executeRaw(rawArgs, {
        ...ctx,
        ...(defaultConfine !== undefined
          ? { confineWorkspace: ctx.confineWorkspace ?? defaultConfine }
          : {}),
        ...(mergedAllowedRoots !== undefined ? { allowedRoots: mergedAllowedRoots } : {}),
        ...(mergedSandbox !== undefined ? { sandbox: mergedSandbox } : {}),
        ...(defaultScrubEnv !== undefined
          ? { scrubEnv: ctx.scrubEnv ?? defaultScrubEnv }
          : {}),
        ...(defaultEnvAllowlist !== undefined
          ? { envAllowlist: ctx.envAllowlist ?? defaultEnvAllowlist }
          : {})
      })
    }
  }))
}

export function toWireToolDefinitions(
  tools: ReadonlyArray<WorkspaceTool>
): ReadonlyArray<ToolWireDefinition> {
  return tools.map((t) => ({
    name: t.name,
    description: t.description,
    parameters: t.parameters
  }))
}
