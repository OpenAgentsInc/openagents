import os from "node:os"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { checkBroadOrTccScan } from "../../harness/tccAndOutput.ts"
import type {
  EngineSecurityAuditEvent,
  HostSandboxPolicy,
  SandboxNetworkPolicy
} from "../../psionic-engine/PermissionService.ts"
import type { BinaryPinDriftError } from "../../sandbox/binaryPins.ts"
import type {
  HostShellSandboxBackend,
  WrappedShellInvocationReceipt
} from "../../sandbox/hostShellSandbox.ts"
import type { LastHopCredentialProxyHandle } from "../../sandbox/lastHopCredentialProxy.ts"
import type { SecretVault } from "../../sandbox/secretScrubber.ts"
import type { ShellOutputWatchdog } from "../../sandbox/shellOutputWatchdog.ts"
import type { FileStateCache } from "../fileStateCache.ts"
import { inlineNonRecursiveJsonSchemaDefs } from "../inlineJsonSchema.ts"
import {
  isWorkspaceConfined,
  resolveAllowedRootsList,
  type AllowedRootsOption
} from "./pathConfinement.ts"

export { isWorkspaceConfined, resolveAllowedRootsList, type AllowedRootsOption }

export const MAX_READ_LINES = 250
export const MAX_READ_BYTES = 12 * 1024
export const MAX_READ_IMAGE_BYTES = 5_000_000
export const MAX_READ_IMAGE_DIMENSION = 2_000
export const MAX_LIST_ENTRIES = 120
export const DEFAULT_GLOB_RESULTS = 100
export const MAX_GLOB_RESULTS = 500
export const DEFAULT_GREP_HEAD_LIMIT = 250
export const MAX_GREP_HEAD_LIMIT = 1_000
export const MAX_TOOL_OUTPUT_CHARS = 4_500
export const MAX_BASH_OUTPUT_CHARS = 6_000
export const MAX_RAW_OUTPUT_CHARS = 256_000
export const DEFAULT_BASH_TIMEOUT_MS = 30_000
export const MAX_BASH_TIMEOUT_MS = 600_000
export const PROCESS_GROUP_SIGKILL_DELAY_MS = 250
export const SESSION_BASH_CWD_MAX_ENTRIES = 256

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
  readonly required?: ReadonlyArray<string> | undefined
  readonly additionalProperties?: boolean | WorkspaceToolJsonProperty | undefined
}

export type ToolReplaySafety = "never" | "safe"

export type WorkspaceToolModelOutput =
  | string
  | {
      readonly content: string
      readonly preview?: string | undefined
    }

export interface ToolWireDefinition {
  readonly name: string
  readonly description: string
  readonly parameters: WorkspaceToolParameters
  readonly strict?: boolean | undefined
  readonly inputExamples?: ReadonlyArray<Record<string, unknown>> | undefined
}

export type HostShellSandboxStatus = HostShellSandboxBackend | "off"

export interface HostShellSandboxAuditReceipt {
  readonly receipt: WrappedShellInvocationReceipt
  readonly status: HostShellSandboxStatus
  readonly hostSandboxPolicy?: HostSandboxPolicy | undefined
  readonly sandboxNetworkPolicy?: SandboxNetworkPolicy | undefined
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
   * Enforced by default unless `hostSandboxPolicy === "audited_off"` or `enabled === false`.
   */
  readonly enabled?: boolean | undefined
  /** Audited PermissionService host-sandbox policy tier (`"enforced"` default, or `"audited_off"`). */
  readonly hostSandboxPolicy?: HostSandboxPolicy | undefined
  /** Tiered network confinement policy (`"default"` or `"isolated"`). */
  readonly sandboxNetworkPolicy?: SandboxNetworkPolicy | undefined
  /** Alias for `sandboxNetworkPolicy` (`"default"` or `"isolated"`). */
  readonly sandboxNetwork?: SandboxNetworkPolicy | undefined
  /** True only when an explicit one-shot `PermissionService` owner approval authorized `dangerouslyDisableSandbox`. */
  readonly allowAuditedBypass?: boolean | undefined
  /** Enforce `GIT_CONFIG_NOSYSTEM=1` inside child `git` shim and default `sandboxNetwork` to `"isolated"` for untrusted workspaces. */
  readonly untrustedWorkspace?: boolean | undefined
  /** Mark invocation as running inside `WebCloudSandbox` (defaults `sandboxNetwork` to `"isolated"`). */
  readonly webCloudSandbox?: boolean | undefined
  /** Active `LastHopCredentialProxy` instance providing zero-plaintext-secret child env and loopback forwarding. */
  readonly lastHopProxy?: LastHopCredentialProxyHandle | undefined
  /** Explicit loopback TCP port of `LastHopCredentialProxy` (`127.0.0.1:<port>`). */
  readonly lastHopProxyPort?: number | undefined
  /** Explicit Unix domain socket path of `LastHopCredentialProxy` (`<sessionScopedTmpDir>/lasthop.sock`). */
  readonly lastHopUnixSocket?: string | undefined
  /** Explicit `0o444` ephemeral CA PEM bundle path (`lasthop-ca.pem`) for loopback `CONNECT` TLS termination. */
  readonly lastHopCaCertPath?: string | undefined
  /** Explicit child environment overrides for `LastHopCredentialProxy` (`HTTP_PROXY`, `⟦secret:...⟧` placeholders, etc.). */
  readonly lastHopProxyEnv?: Readonly<Record<string, string | undefined>> | undefined
  /** Session-ephemeral `plugin-shim:` + `psi` CLI wrapper directory prepended to child `PATH` (`PLG-02`, `#14945`). */
  readonly pluginShimDir?: string | undefined
  /** Host `0o600` Unix domain socket for `plugin-shim:` & `psi` RPC allowed under `sandboxNetwork: "isolated"`. */
  readonly pluginShimUnixSocket?: string | undefined
  /** Strip 95+ sensitive credentials/loader env vars from child `invocation.env` (`PLG-02`, `#14945`). */
  readonly scrubPluginSensitiveEnv?: boolean | undefined
  /**
   * Keep `git`/`rm` POSIX `PATH` shims and `< 1ms` `binaryPins` TOFU active even when full
   * Seatbelt/`bwrap` isolation is off (`enabled === false`), unless disabled via `OA_DISABLE_SHELL_SHIMS=1`.
   */
  readonly enableShellShims?: boolean | undefined
  /** Session-scoped RAM secret vault exporting `⟦secret:<sessionNonce>:<name>⟧` placeholders into child `env`. */
  readonly secretVault?: SecretVault | undefined
  /** Optional override path for the `0o600` TOFU SHA-256 binary pin store (`binary-pins.json`). */
  readonly pinsFilePath?: string | undefined
  /** Optional one-shot approval token file path authorizing a single destructive `git` operation. */
  readonly destructiveGitApprovalTokenFile?: string | undefined
  /** Keep `<shimDir>` sealed at `0o500` even after all foreground `bash` calls in the session exit. */
  readonly keepShimDirSealed?: boolean | undefined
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
  /** Optional callback invoked when `binaryPins.ts` detects TOFU binary drift or `$PATH` spoofing. */
  readonly onBinaryPinDrift?: ((error: BinaryPinDriftError) => void) | undefined
  /** Optional callback invoked when host sandboxing is disabled via audited policy (`security.host_sandbox_audited_off`). */
  readonly onSecurityAuditEvent?: ((event: EngineSecurityAuditEvent) => void) | undefined
  /** Optional callback invoked with the `HostShellSandboxAuditReceipt` after each host `bash` call. */
  readonly onReceipt?: ((audit: HostShellSandboxAuditReceipt) => void) | undefined
}

export interface BackgroundBashRequest {
  readonly command: string
  readonly shell: string
  readonly shellFlag: string
  readonly shellArgs?: ReadonlyArray<string> | undefined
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
  readonly toolCallId?: string | undefined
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
  /** Additional environment variables merged into `bash` subprocesses (e.g. from `shell.create.before` hooks). */
  readonly extraEnv?: Readonly<Record<string, string>> | undefined
  /** Optional shell binary override (e.g. from `shell.create.before` hooks). */
  readonly shellOverride?: string | undefined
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
  /**
   * Optional opt-in to set `NO_COLOR=1` and `FORCE_COLOR=0` on `bash` child processes
   * (default `false` so live TUI streaming retains rich ANSI SGR colors while model-facing
   * payloads are sanitized via `stripAnsiAndControlNoise`).
   */
  readonly noColorEnv?: boolean | undefined
  /**
   * Strip ANSI/OSC/CSI escape sequences and `\r` progress noise from model-facing `bash`
   * `content` and `rawOutput` while preserving `rawDisplayOutput` for TUI rendering (default `true`).
   */
  readonly stripAnsiForModel?: boolean | undefined
  /**
   * Emit compact `<line>#<2-char-hash> | <content>` Hashline anchors on `read` output (default `true`).
   */
  readonly enableHashlines?: boolean | undefined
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
  /**
   * Optional ANSI/control-bearing raw output preserved for rich TUI rendering (`BashTailBuffer` /
   * `parseAnsiSgrSpans`) when `content` and `rawOutput` have been sanitized for LLM context.
   */
  readonly rawDisplayOutput?: string | undefined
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
  /** Whether a persisted call to this tool may be automatically re-executed on crash recovery (`"never"` by default). */
  readonly replay?: ToolReplaySafety | undefined
  /** Concrete JSON argument examples surfaced via `addToolInputExamplesMiddleware` or prompt builders. */
  readonly inputExamples?: ReadonlyArray<Record<string, unknown>> | undefined
  /**
   * Optional dual-output projector (`#14924` / `VAI-04`): produces a compact `role: "tool"`
   * string for the LLM context window while preserving full `WorkspaceToolOutput` (`content` /
   * `rawOutput`) on `EngineTurnEvent.ToolCallResult` for TUI and session logs.
   */
  readonly toModelOutput?:
    | ((output: WorkspaceToolOutput, rawArgs: string) => WorkspaceToolModelOutput)
    | undefined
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
  /** Additional environment variables merged into `bash` subprocesses (e.g. from `shell.create.before` hooks). */
  readonly extraEnv?: Readonly<Record<string, string>> | undefined
  /** Optional shell binary override (e.g. from `shell.create.before` hooks). */
  readonly shellOverride?: string | undefined
  /** Emit compact `<line>#<2-char-hash> | <content>` Hashline anchors on `read` output (default `true`). */
  readonly enableHashlines?: boolean | undefined
}

export type WorkspaceToolsOptions = CreateWorkspaceToolsOptions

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
  if (schema.type !== undefined) {
    const allowedTypes = Array.isArray(schema.type) ? schema.type : [schema.type]
    const typeOk = allowedTypes.some((t) => matchesJsonSchemaType(value, t))
    if (!typeOk) {
      return {
        ok: false,
        error: `Invalid parameter '${keyPath}': expected ${allowedTypes.join(" | ")}.`
      }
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
    (schema.properties || Array.isArray(schema.required) || schema.additionalProperties === false)
  ) {
    const rec = value as Record<string, unknown>
    if (Array.isArray(schema.required)) {
      for (const req of schema.required) {
        if (!(req in rec) || rec[req] === undefined) {
          return { ok: false, error: `Missing required parameter '${keyPath}.${req}'.` }
        }
      }
    }
    for (const [k, v] of Object.entries(rec)) {
      if (v === undefined) continue
      const propSchema = schema.properties?.[k]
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
  parameters: WorkspaceToolParameters | undefined,
  input: unknown
): WorkspaceToolValidationResult {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { ok: false, error: "Expected a JSON object for tool arguments." }
  }
  if (!parameters || typeof parameters !== "object") {
    return { ok: true }
  }
  const rec = input as Record<string, unknown>
  const required = Array.isArray(parameters.required) ? parameters.required : []
  for (const req of required) {
    if (!(req in rec) || rec[req] === undefined) {
      return { ok: false, error: `Missing required parameter '${req}'.` }
    }
  }
  const properties = parameters.properties
  for (const [key, value] of Object.entries(rec)) {
    if (value === undefined) continue
    const propSchema = properties?.[key]
    if (propSchema) {
      const propRes = validateJsonProperty(key, value, propSchema)
      if (!propRes.ok) return propRes
    } else if (parameters.additionalProperties === false) {
      return { ok: false, error: `Unexpected parameter '${key}'.` }
    }
  }
  return { ok: true }
}

export function truncateOutput(text: string, maxChars = MAX_TOOL_OUTPUT_CHARS): string {
  if (text.length <= maxChars) return text
  return `${text.slice(0, maxChars)}\n… [truncated ${text.length - maxChars} chars]`
}

export function captureRawOutput(fullText: string, inlineMaxChars: number): string | undefined {
  if (fullText.length <= inlineMaxChars) return undefined
  return fullText.length <= MAX_RAW_OUTPUT_CHARS
    ? fullText
    : fullText.slice(0, MAX_RAW_OUTPUT_CHARS)
}

export function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export type PureInputSchema = Schema.Top & { readonly DecodingServices: never }

export function makeWorkspaceTool<S extends PureInputSchema>(config: {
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

export function toWireToolDefinitions(
  tools: ReadonlyArray<WorkspaceTool>
): ReadonlyArray<ToolWireDefinition> {
  return tools.map((t) => {
    const rawParams = t.parameters as unknown as Record<string, unknown>
    const parameters =
      Object.hasOwn(rawParams, "$defs") || Object.hasOwn(rawParams, "definitions")
        ? (inlineNonRecursiveJsonSchemaDefs(rawParams) as unknown as WorkspaceToolParameters)
        : t.parameters
    return {
      name: t.name,
      description: t.description,
      parameters,
      ...(t.inputExamples !== undefined && t.inputExamples.length > 0
        ? { inputExamples: t.inputExamples }
        : {})
    }
  })
}

export interface DynamicToolEntry {
  readonly namespace: string
  readonly toolName: string
  readonly description: string
  readonly inputSchema: Readonly<Record<string, unknown>>
  /** Canonical OpenCode tool ID passed to `toolCtx.tool.call(targetId, args)`. */
  readonly targetId: string
  readonly source: "opencode" | "external"
  readonly readOnly?: boolean | undefined
  readonly requiresApproval?: boolean | undefined
  readonly explicitlyDenied?: boolean | undefined
}

export interface DynamicExternalToolSpec {
  readonly name: string
  readonly description: string
  readonly inputSchema?: Readonly<Record<string, unknown>> | Schema.Top | undefined
  readonly permission?: string | undefined
  /** Mark tool explicitly read-only (`true`) or mutating (`false`) for Two-Step Smart Mode MCP gating (#14264). */
  readonly readOnly?: boolean | undefined
  /** Require Two-Step Smart Mode confirmation + OpenCode interactive permission approval (#14264). */
  readonly requiresApproval?: boolean | undefined
  readonly execute: (
    args: Record<string, unknown>,
    ctx: { readonly sessionID: string; readonly cwd: string }
  ) =>
    | Promise<
        | string
        | { readonly text: string; readonly metadata?: Readonly<Record<string, unknown>> | undefined }
      >
    | string
    | { readonly text: string; readonly metadata?: Readonly<Record<string, unknown>> | undefined }
}

export interface DynamicNamespaceRegistration {
  readonly namespace: string
  readonly description?: string | undefined
  readonly instructions?: string | undefined
  /** Enforce Two-Step Smart Mode approval on non-readOnly tools in this namespace (#14264). */
  readonly requireApprovalByDefault?: boolean | undefined
  /** Explicit deny list of tool names in this namespace (`inc-4788`: always fails closed immediately). */
  readonly deniedTools?: ReadonlyArray<string> | undefined
  readonly tools: ReadonlyArray<DynamicExternalToolSpec>
}

export interface DynamicNamespaceSummary {
  readonly namespace: string
  readonly note: string
  readonly tools: ReadonlyArray<DynamicToolEntry>
}

export interface DynamicToolRegistryLike {
  syncOpenCodeTools(
    allTools: ReadonlyArray<any>,
    options?: { readonly suppressOpenCodeSessionSearch?: boolean | undefined }
  ): void
  listNamespaces(): ReadonlyArray<DynamicNamespaceSummary>
}
