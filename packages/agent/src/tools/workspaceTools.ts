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
const MAX_LIST_ENTRIES = 120
const MAX_GLOB_RESULTS = 80
const MAX_GREP_RESULTS = 20
const MAX_TOOL_OUTPUT_CHARS = 4_500
const MAX_BASH_OUTPUT_CHARS = 6_000
const MAX_RAW_OUTPUT_CHARS = 256_000
const DEFAULT_BASH_TIMEOUT_MS = 30_000
const MAX_BASH_TIMEOUT_MS = 120_000
const PROCESS_GROUP_SIGKILL_DELAY_MS = 250

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "target",
  ".next",
  ".turbo",
  ".cache"
])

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
   * When true, strictly confines file/shell tools inside `cwd` and enables the TCC/broad-scan
   * workspace guard. Defaults to `process.env["OA_AGENT_CONFINE_CWD"] === "1"` (false / unconfined).
   */
  readonly confineWorkspace?: boolean | undefined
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
  "env",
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

/**
 * Conservative, fail-closed classifier identifying strictly read-only shell commands
 * (no shell chaining, piping, substitution, or redirection) safe for parallel execution
 * and read-only classification.
 */
export function isReadOnlyShellCommand(command: string): boolean {
  const trimmed = command.trim()
  if (trimmed.length === 0) return false
  if (/[\n\r;|&`><]|\$\(/.test(trimmed)) return false
  if (isPotentiallyMutatingShellCommand(trimmed)) return false

  const tokens = trimmed.split(/\s+/)
  const bin = tokens[0]
  if (!bin) return false
  if (SAFE_READ_ONLY_SHELL_BINS.has(bin)) return true

  if (bin === "find") {
    return !/\s-(?:exec|execdir|ok|okdir|delete|fls|fprint|fprintf)\b/.test(trimmed)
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
  /** Optional default host shell sandbox & output watchdog options applied to created tools. */
  readonly sandbox?: WorkspaceToolSandboxOptions | undefined
  /** Strip sensitive parent credentials from child subprocesses (default: `true`). */
  readonly scrubEnv?: boolean | undefined
  /** Explicit parent env variable names permitted through subprocess secret scrubbing. */
  readonly envAllowlist?: ReadonlyArray<string> | undefined
}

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

/**
 * Resolve a tool path: strictly confined when `confine === true`, or allowing explicit
 * absolute, `~/`, and relative paths anywhere on disk when unconfined (default).
 */
export function resolveToolPath(
  workspaceRoot: string,
  requestedPath?: string,
  confine = false
): string {
  if (confine) {
    return resolveWorkspacePath(workspaceRoot, requestedPath)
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
 * Resolve a path strictly within `workspaceRoot`, rejecting `..` traversal and
 * symlink escapes outside the workspace root (including for not-yet-created files).
 */
export function resolveWorkspacePath(workspaceRoot: string, requestedPath?: string): string {
  const rootReal = fs.realpathSync(workspaceRoot)
  const raw = requestedPath?.trim()
  const target = !raw || raw === "." ? rootReal : path.resolve(rootReal, raw)
  const rel = path.relative(rootReal, target)
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Path escapes workspace root: ${requestedPath ?? "."}`)
  }
  if (fs.existsSync(target)) {
    const targetReal = fs.realpathSync(target)
    const realRel = path.relative(rootReal, targetReal)
    if (realRel.startsWith("..") || path.isAbsolute(realRel)) {
      throw new Error(`Symlink target escapes workspace root: ${requestedPath ?? "."}`)
    }
    return targetReal
  }
  // Verify deepest existing ancestor doesn't symlink outside workspaceRoot
  let ancestor = path.dirname(target)
  while (!fs.existsSync(ancestor)) {
    const parent = path.dirname(ancestor)
    if (parent === ancestor) break
    ancestor = parent
  }
  if (fs.existsSync(ancestor)) {
    const ancestorReal = fs.realpathSync(ancestor)
    const ancRel = path.relative(rootReal, ancestorReal)
    if (ancRel.startsWith("..") || path.isAbsolute(ancRel)) {
      throw new Error(`Parent symlink escapes workspace root: ${requestedPath ?? "."}`)
    }
  }
  return target
}

function globToRegExp(pattern: string): RegExp {
  const normalized = pattern.trim().replaceAll("\\", "/")
  let out = "^"
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i]
    const next = normalized[i + 1]
    if (ch === "*" && next === "*") {
      if (normalized[i + 2] === "/") {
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
    } else if (ch && /[.+^${}()|[\]\\]/.test(ch)) {
      out += `\\${ch}`
    } else if (ch) {
      out += ch
    }
  }
  out += "$"
  return new RegExp(out, "i")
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
        const tccRefusal = checkBroadOrTccScan(config.name, decoded.value, ctx.cwd, os.homedir(), {
          confineCwd: true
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

const GrepInput = Schema.Struct({
  pattern: Schema.optionalKey(Schema.String),
  query: Schema.optionalKey(Schema.String),
  path: Schema.optionalKey(Schema.String),
  include: Schema.optionalKey(Schema.String),
  glob: Schema.optionalKey(Schema.String),
  case_sensitive: Schema.optionalKey(Schema.Boolean),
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
    "Read a UTF-8 text file (workspace-relative or explicit absolute/`~/` path) with 1-based line numbers (up to 250 lines per call).",
  parameters: {
    type: "object",
    properties: {
      filePath: {
        type: "string",
        description: "Workspace-relative, `~/`, or absolute path to the file"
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
    const resolved = resolveToolPath(ctx.cwd, rawPath, isWorkspaceConfined(ctx))
    const stat = fs.statSync(resolved)
    if (!stat.isFile()) {
      return {
        content: `Error: '${rawPath}' is not a regular file.`,
        preview: "not a file",
        ok: false
      }
    }
    const rawBuf = fs.readFileSync(resolved)
    const probeLen = Math.min(rawBuf.length, 4096)
    for (let i = 0; i < probeLen; i += 1) {
      if (rawBuf[i] === 0) {
        return {
          content: `Error: '${rawPath}' appears to be a binary file (${formatByteSize(stat.size)}).`,
          preview: "binary file",
          ok: false
        }
      }
    }
    const start = Math.max(1, Math.floor(input.offset ?? 1))
    const count = Math.max(1, Math.min(MAX_READ_LINES, Math.floor(input.limit ?? MAX_READ_LINES)))
    const displayPath = formatToolDisplayPath(ctx.cwd, resolved)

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
    const resolved = resolveToolPath(ctx.cwd, input.path, isWorkspaceConfined(ctx))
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
    "Find files inside the workspace whose relative path matches a glob pattern (e.g. '**/*.ts', 'apps/*/package.json').",
  parameters: {
    type: "object",
    properties: {
      pattern: { type: "string", description: "Glob pattern to match against relative file paths" },
      path: { type: "string", description: "Optional subdirectory to search (default: '.')" },
      limit: { type: "number", description: "Maximum number of matches (default: 80)" }
    },
    required: ["pattern"]
  },
  inputSchema: GlobInput,
  readOnly: true,
  concurrencySafe: true,
  destructive: false,
  summarize: (i) => i.pattern,
  run: async (input, ctx) => {
    const rootReal = fs.realpathSync(ctx.cwd)
    const startDir = resolveToolPath(ctx.cwd, input.path, isWorkspaceConfined(ctx))
    const startInsideRoot =
      startDir === rootReal || startDir.startsWith(`${rootReal}${path.sep}`)
    const limit = Math.max(1, Math.min(MAX_GLOB_RESULTS, Math.floor(input.limit ?? 80)))
    const hasSlash = input.pattern.includes("/")
    const regex = globToRegExp(hasSlash ? input.pattern : `**/${input.pattern}`)
    const matches: Array<string> = []
    let visited = 0
    const MAX_WALK_NODES = 15_000

    const walk = (dir: string): void => {
      if (matches.length >= limit || visited >= MAX_WALK_NODES) return
      let entries: Array<fs.Dirent>
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true })
      } catch {
        return
      }
      entries.sort((a, b) => a.name.localeCompare(b.name))
      for (const entry of entries) {
        if (matches.length >= limit || visited >= MAX_WALK_NODES) return
        visited += 1
        if (entry.isDirectory()) {
          if (SKIP_DIRS.has(entry.name)) continue
          walk(path.join(dir, entry.name))
          continue
        }
        const full = path.join(dir, entry.name)
        const rel = path.relative(startInsideRoot ? rootReal : startDir, full).replaceAll("\\", "/")
        if (regex.test(rel)) {
          matches.push(startInsideRoot ? rel : full)
        }
      }
    }

    walk(startDir)
    const content =
      matches.length > 0
        ? `Matches for '${input.pattern}' (${matches.length}):\n${matches.join("\n")}`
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
    "Search text across workspace files using ripgrep (returns file:line:text matches, bounded to 20 matches).",
  parameters: {
    type: "object",
    properties: {
      pattern: { type: "string", description: "Search string or regular expression" },
      path: { type: "string", description: "Optional relative file or directory to search" },
      include: { type: "string", description: "Optional file glob filter (e.g. '*.ts')" },
      case_sensitive: {
        type: "boolean",
        description: "Whether search is case-sensitive (default: false)"
      },
      max_results: { type: "number", description: "Maximum number of matching lines (default: 20)" }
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
    const filter = i.include?.trim() || i.glob?.trim()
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
    const searchTarget = resolveToolPath(ctx.cwd, input.path, isWorkspaceConfined(ctx))
    const maxResults = Math.max(1, Math.min(MAX_GREP_RESULTS, Math.floor(input.max_results ?? 20)))
    const includeGlob = input.include?.trim() || input.glob?.trim()

    const args: Array<string> = [
      "--line-number",
      "--no-heading",
      "--color",
      "never",
      "--max-columns",
      "200",
      "--max-columns-preview",
      "--max-count",
      "5",
      "--glob",
      "!.git",
      "--glob",
      "!node_modules"
    ]
    if (!input.case_sensitive) {
      args.push("--ignore-case")
    }
    if (includeGlob) {
      args.push("--glob", includeGlob)
    }
    args.push("--", query, searchTarget)

    const res = await spawnWithProcessGroup({
      command: "rg",
      args,
      cwd: rootReal,
      timeoutMs: 10_000,
      maxBufferBytes: 512 * 1024,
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
        content: "grep failed: timed out after 10000ms",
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
    const lines = res.stdout
      .split(/\r?\n/)
      .filter((l) => l.length > 0)
      .slice(0, maxResults)
      .map((line) => (line.startsWith(`${rootReal}/`) ? line.slice(rootReal.length + 1) : line))
    const fullText =
      lines.length > 0
        ? `Matches for '${query}' (${lines.length}):\n${lines.join("\n")}`
        : `No matches for '${query}'.`
    const rawOutput = captureRawOutput(fullText, MAX_TOOL_OUTPUT_CHARS)
    return {
      content: truncateOutput(fullText),
      ...(rawOutput !== undefined ? { rawOutput } : {}),
      preview: `${lines.length} matches`,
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
    const resolved = resolveToolPath(ctx.cwd, rawPath, isWorkspaceConfined(ctx))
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
    const resolved = resolveToolPath(ctx.cwd, rawPath, isWorkspaceConfined(ctx))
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

    const rel = path.relative(fs.realpathSync(ctx.cwd), resolved)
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
    "Run a shell command inside the workspace (confined by the host OS sandbox on macOS/Linux by default; e.g. git status/pull/stash, pnpm test, build scripts). Bounded timeout (default 30s, max 120s) and output watchdog enforced.",
  parameters: {
    type: "object",
    properties: {
      command: { type: "string", description: "Shell command to execute" },
      workdir: {
        type: "string",
        description: "Optional relative working directory inside the workspace"
      },
      timeoutMs: {
        type: "number",
        description: "Optional timeout in milliseconds (default: 30000, max: 120000)"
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
    const workdir = resolveToolPath(ctx.cwd, input.workdir, isWorkspaceConfined(ctx))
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
    const defaultEnabled = sandboxOpts?.enabled ?? process.env["OA_DISABLE_HOST_SANDBOX"] !== "1"
    const sandboxEnabled = !requestedBypass && defaultEnabled
    const maxOutputBytes = resolveMaxShellOutputBytes(sandboxOpts)
    const sessionsRoot =
      sandboxOpts?.sessionsRoot ??
      (sandboxOpts?.homeDir
        ? path.join(sandboxOpts.homeDir, ".openagents", "sessions")
        : resolveOpenAgentsSessionsRoot())

    const bareGitSnapshot = captureBareGitPreSnapshot(workdir)

    const childEnv = scrubSubprocessEnv(process.env, {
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

    const receipt = wrapShellCreateBeforeInvocation(invocation, {
      enabled: sandboxEnabled,
      sessionsRoot,
      sessionId: ctx.sessionId,
      workspaceRoot: ctx.cwd,
      extraAllowedWriteDirs: sandboxOpts?.extraAllowedWriteDirs,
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
            cleanupFilesOnExit: sandboxTempFiles,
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
        : [outFilePath, receipt.pidFilePath, receipt.profilePath]
      for (const tempArtifact of artifactsToDelete) {
        if (tempArtifact) {
          try {
            fs.rmSync(tempArtifact, { force: true })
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
    options.sandbox === undefined &&
    typeof options.scrubEnv !== "boolean" &&
    options.envAllowlist === undefined
  ) {
    return sorted
  }
  const defaultConfine = options.confineWorkspace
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
      return tool.executeRaw(rawArgs, {
        ...ctx,
        ...(defaultConfine !== undefined
          ? { confineWorkspace: ctx.confineWorkspace ?? defaultConfine }
          : {}),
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
