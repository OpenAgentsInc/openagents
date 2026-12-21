/**
 * ~50-Byte Capability-Token `plugin-shim:` Host UDS CLI Broker & `psi` Wrapper
 * (`PLG-02` `#14929`, `PLG-03` `#14930`, `SPEC.md` §2.3 & §2.4).
 *
 * Projects plugin-declared CLI helpers (`gh`, `linear`, `stripe`, etc.) and the `psi` capability
 * CLI (`psi cap <namespace> <fn>`) into a session-ephemeral `PATH` directory as minimal (~50-byte)
 * capability-token RPC shims (`#!/bin/sh\nexec psi-shim-rpc "<capToken>" "$@"\n`) connected to a
 * `0o600` host Unix domain socket:
 *   1. Verifies `<capToken>` in constant time against admitted `PluginGrantRecord` registrations.
 *   2. Enforces `allowedSubcommands` and canonical `realpath` working-directory confinement.
 *   3. Scrubs 100+ sensitive environment variables (`AWS_*`, `GITHUB_TOKEN`, `OPENAI_*`,
 *      `GOOGLE_*`, `ANTHROPIC_*`, `STRIPE_*`, `NPM_TOKEN`, `NPM_CONFIG__AUTHTOKEN`, `GIT_SSH_COMMAND`,
 *      `SSH_AUTH_SOCK`, `LD_PRELOAD`, `DYLD_INSERT_LIBRARIES`, `NODE_OPTIONS`, `BASH_ENV`, etc.).
 *   4. Streams UNIX stdin/stdout/stderr pipes live without EOF-before-spawn deadlocks while scrubbing
 *      raw, URL-encoded, Base64, Base64url, and Hex secret variants before bytes cross into child `bash`.
 */
import { spawn } from "node:child_process"
import crypto from "node:crypto"
import { once } from "node:events"
import fsp from "node:fs/promises"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { setTimeout as sleepIdleWindow } from "node:timers/promises"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import type { PluginCliShimSlot, PluginGrantRecord } from "@openagentsinc/shared/plugin-vnext.ts"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import * as Scope from "effect/Scope"
import type { PluginAccountBrokerShape } from "./pluginAccountBroker.ts"
import { makeDeferredPromise } from "../sovereign/asyncRuntime.ts"
import { isSensitiveEnvKey } from "./secretScrub.ts"
import { scrubSecretsWithIntervals, type SecretVault } from "./secretScrubber.ts"

const MAX_UNIX_SOCKET_PATH_BYTES = 100
const MAX_SHIM_RPC_HANDSHAKE_BYTES = 256 * 1024 // 256 KiB
const MAX_SHIM_RPC_FRAME_BYTES = 1024 * 1024 // 1 MiB post-header line buffer ceiling
const MAX_SHIM_STDIN_TOTAL_BYTES = 16 * 1024 * 1024 // 16 MiB

const RESERVED_SHIM_BINARY_NAMES: ReadonlySet<string> = new Set([
  "psi",
  "psi-shim-rpc",
  "psionic-code",
  "openagents",
  "sh",
  "bash",
  "zsh",
  "dash",
  "ksh",
  "fish",
  "csh",
  "tcsh",
  "node",
  "nodejs",
  "bun",
  "deno",
  "python",
  "python3",
  "git",
  "rm",
  "mv",
  "cp",
  "chmod",
  "chown",
  "env",
  "sudo",
  "su",
  "doas",
  "exec"
])

export class PluginCliShimError extends Schema.TaggedError<PluginCliShimError>()(
  "PluginCliShimError",
  {
    code: Schema.Literals([
      "invalid_binary_name",
      "startup_failed",
      "token_invalid",
      "subcommand_denied",
      "cwd_outside_workspace",
      "execution_failed",
      "broker_closed"
    ]),
    binaryName: Schema.optionalKey(Schema.String),
    pluginId: Schema.optionalKey(Schema.String),
    message: Schema.String
  }
) {}

/**
 * Explicit 100+ sensitive environment variable denylist scrubbed across all `plugin-shim:` host
 * CLI executions (`SPEC.md` §2.3 — cloud keys, LLM keys, VCS/package tokens, SSH/GPG/Git hooks,
 * dynamic-linker preload hooks, and shell startup injection vectors).
 */
export const PLUGIN_CLI_SHIM_SENSITIVE_ENV_NAMES: ReadonlySet<string> = new Set([
  // Cloud & Infrastructure
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "AWS_SECURITY_TOKEN",
  "AWS_PROFILE",
  "AWS_DEFAULT_PROFILE",
  "AWS_CONFIG_FILE",
  "AWS_SHARED_CREDENTIALS_FILE",
  "AWS_WEB_IDENTITY_TOKEN_FILE",
  "AWS_ROLE_ARN",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_API_KEY",
  "GOOGLE_OAUTH_ACCESS_TOKEN",
  "CLOUDSDK_AUTH_ACCESS_TOKEN",
  "CLOUDSDK_CONFIG",
  "AZURE_CLIENT_SECRET",
  "AZURE_CLIENT_ID",
  "AZURE_TENANT_ID",
  "AZURE_FEDERATED_TOKEN_FILE",
  "DIGITALOCEAN_ACCESS_TOKEN",
  "CLOUDFLARE_API_TOKEN",
  "CLOUDFLARE_API_KEY",
  "FLY_API_TOKEN",
  "VERCEL_TOKEN",
  "NETLIFY_AUTH_TOKEN",
  "RENDER_API_KEY",
  "HEROKU_API_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
  "CONVEX_DEPLOY_KEY",
  // AI / Model API Keys
  "OPENAGENTS_API_KEY",
  "OA_API_KEY",
  "OA_SESSION_TOKEN",
  "OA_SESSION_SECRET",
  "OA_NIP_OPT_SECRET",
  "OA_SANDBOX_BRIDGE_TOKEN",
  "OPENAI_API_KEY",
  "OPENAI_ADMIN_KEY",
  "OPENAI_ORG_ID",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "GEMINI_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "VERTEX_API_KEY",
  "DEEPSEEK_API_KEY",
  "XAI_API_KEY",
  "MISTRAL_API_KEY",
  "COHERE_API_KEY",
  "GROQ_API_KEY",
  "PERPLEXITY_API_KEY",
  "TOGETHER_API_KEY",
  "OPENROUTER_API_KEY",
  "FIREWORKS_API_KEY",
  "HUGGINGFACE_API_KEY",
  "HF_TOKEN",
  "REPLICATE_API_TOKEN",
  "VOYAGE_API_KEY",
  "EXA_API_KEY",
  // Source Control, Registries & SaaS
  "GITHUB_TOKEN",
  "GH_TOKEN",
  "GITHUB_PAT",
  "GH_ENTERPRISE_TOKEN",
  "GITLAB_TOKEN",
  "GLAB_TOKEN",
  "BITBUCKET_TOKEN",
  "NPM_TOKEN",
  "NPM_CONFIG_TOKEN",
  "NPM_CONFIG_AUTHTOKEN",
  "NPM_CONFIG__AUTHTOKEN",
  "NPM_CONFIG_AUTH",
  "NPM_CONFIG__AUTH",
  "NODE_AUTH_TOKEN",
  "YARN_NPM_AUTH_TOKEN",
  "PYPI_API_TOKEN",
  "TWINE_PASSWORD",
  "CARGO_REGISTRY_TOKEN",
  "GEM_HOST_API_KEY",
  "DOCKER_PASSWORD",
  "DOCKER_AUTH_CONFIG",
  "STRIPE_SECRET_KEY",
  "STRIPE_API_KEY",
  "STRIPE_WEBHOOK_SECRET",
  "STRIPE_RESTRICTED_KEY",
  "LINEAR_API_KEY",
  "SLACK_BOT_TOKEN",
  "SLACK_TOKEN",
  "SLACK_APP_TOKEN",
  "DISCORD_TOKEN",
  "TWILIO_AUTH_TOKEN",
  "SENDGRID_API_KEY",
  "RESEND_API_KEY",
  "WORKOS_API_KEY",
  "WORKOS_CLIENT_SECRET",
  "WORKOS_COOKIE_PASSWORD",
  "SENTRY_AUTH_TOKEN",
  "DATADOG_API_KEY",
  "DATADOG_APP_KEY",
  "PAGERDUTY_TOKEN",
  "NOTION_API_KEY",
  "FIGMA_ACCESS_TOKEN",
  // Databases, Vaults & Keys
  "DATABASE_URL",
  "POSTGRES_PASSWORD",
  "PGPASSWORD",
  "MYSQL_PWD",
  "REDIS_PASSWORD",
  "MONGODB_URI",
  "VAULT_TOKEN",
  "OP_SERVICE_ACCOUNT_TOKEN",
  "NOSTR_NSEC",
  "NOSTR_PRIVATE_KEY",
  // SSH / GPG / Git Command Execution & Keyring Sockets
  "SSH_AUTH_SOCK",
  "SSH_AGENT_PID",
  "SSH_ASKPASS",
  "SSH_ASKPASS_REQUIRE",
  "GIT_ASKPASS",
  "GIT_SSH",
  "GIT_SSH_COMMAND",
  "GIT_EXEC_PATH",
  "GIT_TEMPLATE_DIR",
  "GIT_CONFIG_PARAMETERS",
  "GIT_CONFIG_COUNT",
  "GIT_CONFIG_GLOBAL",
  "GIT_CONFIG_SYSTEM",
  "GIT_EXTERNAL_DIFF",
  "GIT_EDITOR",
  "GPG_AGENT_INFO",
  "GNUPGHOME",
  "SECURITYSESSIONID",
  "DBUS_SESSION_BUS_ADDRESS",
  // Dynamic Linker, Runtime Loader & Shell Startup Injection Vectors
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "LD_AUDIT",
  "DYLD_INSERT_LIBRARIES",
  "DYLD_LIBRARY_PATH",
  "DYLD_FRAMEWORK_PATH",
  "DYLD_FALLBACK_LIBRARY_PATH",
  "NODE_OPTIONS",
  "BUN_OPTIONS",
  "PYTHONSTARTUP",
  "PYTHONPATH",
  "RUBYOPT",
  "PERL5OPT",
  "JAVA_TOOL_OPTIONS",
  "BASH_ENV",
  "ENV",
  "ZDOTDIR",
  "PROMPT_COMMAND",
  "SHELLOPTS",
  "BASHOPTS",
  "CDPATH",
  "GLOBIGNORE",
  "IFS"
])

const SENSITIVE_SHIM_ENV_PREFIXES = [
  "AWS_",
  "OPENAI_",
  "ANTHROPIC_",
  "STRIPE_",
  "GITHUB_",
  "GITLAB_",
  "GOOGLE_",
  "GIT_CONFIG_KEY_",
  "GIT_CONFIG_VALUE_",
  "NPM_CONFIG_",
  "DYLD_",
  "LD_",
  "OA_SECRET_",
  "OPENAGENTS_"
] as const

const SENSITIVE_SHIM_ENV_SUBSTRING_RE =
  /(?:TOKEN|SECRET|PASSWORD|PASSWD|PRIVATE_KEY|API_KEY|APIKEY|AUTH|CREDENTIAL|BEARER|COOKIE|SESSION_KEY)$/i

export function isPluginShimSensitiveEnvVar(key: string): boolean {
  const trimmed = key.trim()
  if (trimmed.length === 0) return true
  const upper = trimmed.toUpperCase()
  if (PLUGIN_CLI_SHIM_SENSITIVE_ENV_NAMES.has(upper)) return true
  if (SENSITIVE_SHIM_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix))) return true
  if (SENSITIVE_SHIM_ENV_SUBSTRING_RE.test(upper)) return true
  if (upper.includes("AUTHTOKEN") || upper.includes("_AUTH_")) return true
  return isSensitiveEnvKey(trimmed)
}

export function scrubPluginCliShimHostEnv(
  sourceEnv: Readonly<Record<string, string | undefined>>,
  options?: {
    readonly allowlist?: ReadonlyArray<string> | undefined
    readonly injectedHostEnv?: Readonly<Record<string, string>> | undefined
  }
): {
  readonly env: Record<string, string>
  readonly strippedKeys: ReadonlyArray<string>
} {
  const allowSet = new Set((options?.allowlist ?? []).map((k) => k.trim()))
  const env: Record<string, string> = {}
  const strippedKeys: Array<string> = []

  for (const [key, value] of Object.entries(sourceEnv)) {
    if (typeof value !== "string") continue
    if (allowSet.has(key)) {
      env[key] = value
      continue
    }
    if (isPluginShimSensitiveEnvVar(key)) {
      strippedKeys.push(key)
      continue
    }
    env[key] = value
  }

  // Safe minimal baseline defaults
  env["PATH"] = env["PATH"] ?? "/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin"
  env["GIT_TERMINAL_PROMPT"] = "0"
  env["NO_COLOR"] = env["NO_COLOR"] ?? "1"

  if (options?.injectedHostEnv) {
    for (const [k, v] of Object.entries(options.injectedHostEnv)) {
      env[k] = v
    }
  }

  return { env, strippedKeys }
}

/**
 * Generates the ~50-byte capability-token CLI wrapper script (`#!/bin/sh\nexec psi-shim-rpc "<token>" "$@"\n`).
 * With a 14-char base64url CSPRNG token (84 bits entropy), the exact UTF-8 byte length is 50 bytes!
 */
export function buildMinimalPluginCliShimWrapper(capToken: string): string {
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(capToken)) {
    throw new PluginCliShimError({
      code: "token_invalid",
      message: "Invalid capability token characters for CLI wrapper generation."
    })
  }
  return `#!/bin/sh\nexec psi-shim-rpc "${capToken}" "$@"\n`
}

export function mintCompactCapabilityToken(): string {
  // 14 base64url characters = 84 bits of CSPRNG entropy -> exact 50-byte wrapper script!
  return crypto.randomBytes(12).toString("base64url").slice(0, 14)
}

function buildPsiShimRpcClientScript(socketPath: string, nodeExecPath: string): string {
  const jsSource = [
    `"use strict";`,
    `const net = require("node:net");`,
    `const sockPath = ${JSON.stringify(socketPath)};`,
    `const capToken = process.argv[2] || "";`,
    `const args = process.argv.slice(3);`,
    `const cwd = process.cwd();`,
    `const conn = net.createConnection(sockPath);`,
    `let rxBuf = "";`,
    `let exited = false;`,
    `const finish = (code) => { if (!exited) { exited = true; try { process.stdin.pause(); } catch (e) { void e; } process.exit(code); } };`,
    `process.stdout.on("error", (e) => { if (e && e.code === "EPIPE") finish(0); });`,
    `process.stderr.on("error", (e) => { if (e && e.code === "EPIPE") finish(0); });`,
    `conn.on("connect", () => {`,
    `  conn.write(JSON.stringify({ type: "invoke", capToken, argv: args, cwd }) + "\\n");`,
    `  if (process.stdin.isTTY) {`,
    `    conn.write(JSON.stringify({ type: "eof" }) + "\\n");`,
    `  } else {`,
    `    process.stdin.on("data", (chunk) => {`,
    `      if (!conn.destroyed && conn.writable) {`,
    `        conn.write(JSON.stringify({ type: "stdin", dataB64: Buffer.from(chunk).toString("base64") }) + "\\n");`,
    `      }`,
    `    });`,
    `    process.stdin.on("end", () => {`,
    `      if (!conn.destroyed && conn.writable) conn.write(JSON.stringify({ type: "eof" }) + "\\n");`,
    `    });`,
    `    process.stdin.on("error", () => {`,
    `      if (!conn.destroyed && conn.writable) conn.write(JSON.stringify({ type: "eof" }) + "\\n");`,
    `    });`,
    `  }`,
    `});`,
    `conn.on("data", (chunk) => {`,
    `  rxBuf += chunk.toString("utf8");`,
    `  let nl = rxBuf.indexOf("\\n");`,
    `  while (nl !== -1) {`,
    `    const line = rxBuf.slice(0, nl);`,
    `    rxBuf = rxBuf.slice(nl + 1);`,
    `    if (line.length > 0) {`,
    `      const msg = JSON.parse(line);`,
    `      if (msg.type === "stdout" && msg.dataB64) process.stdout.write(Buffer.from(msg.dataB64, "base64"));`,
    `      else if (msg.type === "stderr" && msg.dataB64) process.stderr.write(Buffer.from(msg.dataB64, "base64"));`,
    `      else if (msg.type === "exit") { conn.end(); finish(typeof msg.code === "number" ? msg.code : 1); return; }`,
    `    }`,
    `    nl = rxBuf.indexOf("\\n");`,
    `  }`,
    `});`,
    `conn.on("error", (err) => {`,
    `  process.stderr.write("[plugin-shim] host RPC failed: " + err.message + "\\n");`,
    `  finish(126);`,
    `});`,
    `conn.on("close", () => finish(126));`
  ].join("\n")

  const sq = (val: string): string => `'${val.replace(/'/g, `'\\''`)}'`
  const b64Payload = Buffer.from(jsSource, "utf8").toString("base64")
  return (
    [
      "#!/bin/sh",
      `HOST_EXEC=${sq(nodeExecPath)}`,
      `SCRIPT_B64=${sq(b64Payload)}`,
      "if command -v node >/dev/null 2>&1; then",
      '  _OA_SHIM_JS="$SCRIPT_B64" exec node -e "eval(Buffer.from(process.env._OA_SHIM_JS, \'base64\').toString(\'utf8\'))" _ "$@"',
      'elif [ -x "$HOST_EXEC" ]; then',
      '  _OA_SHIM_JS="$SCRIPT_B64" BUN_BE_BUN=1 exec "$HOST_EXEC" -e "eval(Buffer.from(process.env._OA_SHIM_JS, \'base64\').toString(\'utf8\'))" _ "$@"',
      "else",
      '  printf "%s\\n" "[plugin-shim] node runtime unavailable" >&2',
      "  exit 127",
      "fi"
    ].join("\n") + "\n"
  )
}

export interface PluginCliShimInvocationContext {
  readonly pluginId: string
  readonly capabilityId: string
  readonly binaryName: string
  readonly argv: ReadonlyArray<string>
  readonly cwd: string
  readonly stdin: Buffer
  readonly scrubbedHostEnv: Readonly<Record<string, string>>
  readonly strippedEnvKeys: ReadonlyArray<string>
}

export interface PluginCliShimExecResult {
  readonly exitCode: number
  readonly stdout: string | Uint8Array
  readonly stderr?: string | Uint8Array | undefined
}

export interface PluginCliShimRegistration {
  readonly pluginId: string
  readonly slot: PluginCliShimSlot
  readonly grant?: PluginGrantRecord | undefined
  /** Host executable path when spawning a real CLI binary on the host. */
  readonly targetExecutable?: string | undefined
  /** Optional host-side in-process handler (e.g. virtual CLI or `psi cap` dispatcher). */
  readonly handler?:
    | ((
        ctx: PluginCliShimInvocationContext
      ) => Promise<PluginCliShimExecResult> | PluginCliShimExecResult)
    | undefined
  /** Optional host-only credential env resolver (never exposed to child `/proc/self/environ`). */
  readonly resolveHostCredentialEnv?:
    | ((ctx: {
        readonly pluginId: string
        readonly binaryName: string
      }) => Readonly<Record<string, string>>)
    | undefined
}

export interface PsiCapCliRequest {
  readonly argv: ReadonlyArray<string>
  readonly cwd: string
  readonly stdin: Buffer
}

export interface PluginCliShimBrokerOptions {
  readonly shimDir: string
  readonly workspaceRoot: string
  readonly additionalDirs?: ReadonlyArray<string> | undefined
  readonly unixSocketPath?: string | undefined
  readonly hostBaseEnv?: Readonly<Record<string, string | undefined>> | undefined
  readonly envAllowlist?: ReadonlyArray<string> | undefined
  readonly vault?: SecretVault | undefined
  readonly accountBroker?: PluginAccountBrokerShape | undefined
  readonly initialShims?: ReadonlyArray<PluginCliShimRegistration> | undefined
  /** Stages a `psi` CLI wrapper in `shimDir` for `psi cap <namespace> <fn>` (`SPEC.md` §2.4, default: `true`). */
  readonly includePsiWrapper?: boolean | undefined
  readonly onPsiInvoke?:
    | ((req: PsiCapCliRequest) => Promise<PluginCliShimExecResult> | PluginCliShimExecResult)
    | undefined
  readonly nodeExecPath?: string | undefined
}

export interface RegisteredShimWrapperInfo {
  readonly pluginId: string
  readonly capabilityId: string
  readonly binaryName: string
  readonly wrapperPath: string
  readonly wrapperByteLength: number
  readonly capToken: string
}

export interface PluginCliShimBrokerMetrics {
  readonly totalInvocations: number
  readonly allowedInvocations: number
  readonly deniedTokenInvocations: number
  readonly deniedSubcommandInvocations: number
  readonly deniedCwdInvocations: number
  readonly redactedOutputCount: number
}

export interface PluginCliShimBrokerHandle {
  readonly shimDir: string
  readonly unixSocketPath: string
  readonly boundUnixSocketPath: string
  readonly psiWrapperPath?: string | undefined
  readonly registerShimEffect: (
    reg: PluginCliShimRegistration
  ) => Effect.Effect<RegisteredShimWrapperInfo, PluginCliShimError>
  readonly registerShim: (reg: PluginCliShimRegistration) => Promise<RegisteredShimWrapperInfo>
  readonly revokePluginShims: (pluginId: string) => number
  readonly listShims: () => ReadonlyArray<RegisteredShimWrapperInfo>
  readonly prependToPath: (existingPath?: string | undefined) => string
  readonly getMetrics: () => PluginCliShimBrokerMetrics
  readonly closeEffect: Effect.Effect<void>
  readonly close: () => Promise<void>
}

interface InternalShimBinding {
  readonly info: RegisteredShimWrapperInfo
  readonly allowedSubcommands: ReadonlyArray<string>
  readonly grant: PluginGrantRecord | undefined
  readonly isBuiltinPsi: boolean
  readonly targetExecutable: string | undefined
  readonly handler: PluginCliShimRegistration["handler"]
  readonly resolveHostCredentialEnv: PluginCliShimRegistration["resolveHostCredentialEnv"]
  revoked: boolean
}

interface StdinStreamController {
  readonly chunks: ReadonlyArray<Buffer>
  readonly isEof: () => boolean
  readonly subscribe: (onChunk: (chunk: Buffer) => void, onEof: () => void) => void
  readonly waitForBufferOrIdle: (idleMs: number) => Promise<Buffer>
}

function constantTimeTokenMatch(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8")
  const bufB = Buffer.from(b, "utf8")
  return bufA.byteLength === bufB.byteLength && crypto.timingSafeEqual(bufA, bufB)
}

function verifyAllowedSubcommand(
  argv: ReadonlyArray<string>,
  allowedSubcommands: ReadonlyArray<string>
): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  if (allowedSubcommands.length === 0) {
    return {
      ok: false,
      reason: "No subcommands are permitted by plugin manifest (allowedSubcommands is empty)."
    }
  }
  const normalizedAllowed = new Set(allowedSubcommands.map((s) => s.trim().toLowerCase()))
  if (normalizedAllowed.has("*")) {
    return { ok: true }
  }

  // Only allow standalone `--help` / `-h` / `--version` / `-V` when `argv.length === 1` (`C3-11`).
  if (
    argv.length === 1 &&
    (argv[0] === "--help" || argv[0] === "-h" || argv[0] === "--version" || argv[0] === "-V")
  ) {
    return { ok: true }
  }

  // Locate first subcommand token; reject any leading flag before subcommand (`-h <host>`, `-V`, `-c`, `--exec`)
  const firstTok = argv[0]
  if (!firstTok) {
    return {
      ok: false,
      reason: `Missing subcommand (allowed: ${allowedSubcommands.join(", ")}).`
    }
  }
  if (firstTok.startsWith("-")) {
    return {
      ok: false,
      reason: `Leading flag '${firstTok}' before subcommand is forbidden (allowed subcommands: ${allowedSubcommands.join(", ")}).`
    }
  }
  const subcmd = firstTok.trim().toLowerCase()
  if (!normalizedAllowed.has(subcmd)) {
    return {
      ok: false,
      reason: `Subcommand '${subcmd}' is not permitted by plugin manifest (allowed: ${allowedSubcommands.join(", ")}).`
    }
  }
  return { ok: true }
}

async function resolveCanonicalPathAsync(rawPath: string): Promise<string> {
  const abs = path.resolve(rawPath)
  try {
    return await fsp.realpath(abs)
  } catch {
    try {
      const parentReal = await fsp.realpath(path.dirname(abs))
      return path.join(parentReal, path.basename(abs))
    } catch {
      return abs
    }
  }
}

async function verifyCwdWithinRootsAsync(
  candidateCwd: string,
  canonicalRoots: ReadonlyArray<string>
): Promise<{ readonly ok: true; readonly canonicalCwd: string } | { readonly ok: false }> {
  const canonicalCwd = await resolveCanonicalPathAsync(candidateCwd)
  const matched = canonicalRoots.some(
    (root) => canonicalCwd === root || canonicalCwd.startsWith(`${root}${path.sep}`)
  )
  return matched ? { ok: true, canonicalCwd } : { ok: false }
}

async function runHostChildProcessStreamingAsync(input: {
  readonly executable: string
  readonly argv: ReadonlyArray<string>
  readonly cwd: string
  readonly env: Record<string, string>
  readonly stdinStream: StdinStreamController
}): Promise<PluginCliShimExecResult> {
  const child = spawn(input.executable, [...input.argv], {
    cwd: input.cwd,
    env: input.env,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true
  })
  const outChunks: Array<Buffer> = []
  const errChunks: Array<Buffer> = []
  child.stdout.on("data", (c: Buffer) => {
    outChunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
  })
  child.stderr.on("data", (c: Buffer) => {
    errChunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
  })
  child.stdin.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code !== "EPIPE" && err.code !== "ERR_STREAM_DESTROYED") {
      recordNonFatalError("pluginCliShim.childStdin", err)
    }
  })
  const closePromise = once(child, "close")

  input.stdinStream.subscribe(
    (chunk) => {
      if (!child.stdin.destroyed && child.stdin.writable) {
        child.stdin.write(chunk)
      }
    },
    () => {
      if (!child.stdin.destroyed && child.stdin.writable) {
        child.stdin.end()
      }
    }
  )

  try {
    const [code] = (await closePromise) as [number | null]
    return {
      exitCode: code ?? 1,
      stdout: Buffer.concat(outChunks),
      stderr: Buffer.concat(errChunks)
    }
  } catch (err) {
    throw new PluginCliShimError({
      code: "execution_failed",
      message: `Host CLI execution failed for '${input.executable}': ${err instanceof Error ? err.message : String(err)}`
    })
  }
}

async function acquirePluginCliShimBrokerAsync(
  options: PluginCliShimBrokerOptions
): Promise<PluginCliShimBrokerHandle> {
  await fsp.mkdir(options.shimDir, { recursive: true, mode: 0o700 })
  const canonicalShimDir = await resolveCanonicalPathAsync(options.shimDir)
  const canonicalWs = await resolveCanonicalPathAsync(options.workspaceRoot)
  const canonicalAllowedRoots: Array<string> = [canonicalWs]
  for (const extra of options.additionalDirs ?? []) {
    if (extra.trim().length > 0) {
      canonicalAllowedRoots.push(await resolveCanonicalPathAsync(extra))
    }
  }

  let defaultSockDir: string | undefined
  const requestedSockPath = options.unixSocketPath
    ? path.resolve(options.unixSocketPath)
    : await (async () => {
        // Place default socket in an isolated `0o700` dir outside `--ro-bind` `canonicalShimDir` (`R5` #2c)
        defaultSockDir = await fsp.mkdtemp(path.join(os.tmpdir(), "oa-psi-sock-"))
        await fsp.chmod(defaultSockDir, 0o700)
        return path.join(defaultSockDir, "psi-shim.sock")
      })()

  await fsp.mkdir(path.dirname(requestedSockPath), { recursive: true, mode: 0o700 })
  await fsp.rm(requestedSockPath, { force: true }).catch((err) => {
    recordNonFatalError("pluginCliShim.rmStaleSock", err)
    return false
  })

  let boundSockPath = requestedSockPath
  let shortSockDir: string | undefined
  if (Buffer.byteLength(requestedSockPath, "utf8") > MAX_UNIX_SOCKET_PATH_BYTES) {
    shortSockDir = await fsp.mkdtemp(path.join("/tmp", "oa-ps-"))
    await fsp.chmod(shortSockDir, 0o700)
    boundSockPath = path.join(shortSockDir, "s.sock")
  }

  const bindings: Array<InternalShimBinding> = []
  const openSockets = new Set<net.Socket>()
  let closed = false

  let totalInvocations = 0
  let allowedInvocations = 0
  let deniedTokenInvocations = 0
  let deniedSubcommandInvocations = 0
  let deniedCwdInvocations = 0
  let redactedOutputCount = 0

  const collectScrubSecrets = (
    extraEnv?: Readonly<Record<string, string>>
  ): ReadonlyArray<string> => {
    const out = new Set<string>()
    if (options.vault && !options.vault.isDisposed()) {
      for (const e of options.vault.getScrubEntries()) {
        if (e.secretValue.length >= 6) out.add(e.secretValue)
      }
    }
    if (options.accountBroker) {
      for (const s of options.accountBroker.getAllScrubSecrets()) {
        if (s.length >= 6) out.add(s)
      }
    }
    if (extraEnv) {
      for (const v of Object.values(extraEnv)) {
        if (typeof v === "string" && v.length >= 6) {
          out.add(v)
        }
      }
    }
    return [...out]
  }

  const scrubTextBytes = (
    raw: string | Uint8Array | undefined,
    extraSecrets: ReadonlyArray<string>
  ): Buffer => {
    if (!raw) return Buffer.alloc(0)
    const str = typeof raw === "string" ? raw : Buffer.from(raw).toString("utf8")
    if (str.length === 0) return Buffer.alloc(0)
    const scrubbed = scrubSecretsWithIntervals(str, {
      secrets: extraSecrets,
      includeBuiltinPatterns: true,
      learnKeyValueTokens: true,
      detectEncodedSecrets: true,
      replacement: "[REDACTED]"
    })
    redactedOutputCount += scrubbed.redactedCount
    return Buffer.from(scrubbed.text, "utf8")
  }

  const sendFrame = (sock: net.Socket, payload: Record<string, unknown>): void => {
    if (!sock.destroyed && sock.writable) {
      sock.write(`${JSON.stringify(payload)}\n`)
    }
  }

  const sendExitWithStderr = (sock: net.Socket, code: number, message: string): void => {
    const errBuf = Buffer.from(`${message}\n`, "utf8")
    sendFrame(sock, { type: "stderr", dataB64: errBuf.toString("base64") })
    sendFrame(sock, { type: "exit", code })
    sock.end()
  }

  const handleRpcConnection = (sock: net.Socket): void => {
    openSockets.add(sock)
    sock.once("close", () => {
      openSockets.delete(sock)
    })
    sock.on("error", () => {
      sock.destroy()
    })

    let lineBuf = ""
    let invokeHeader:
      | {
          readonly capToken: string
          readonly argv: ReadonlyArray<string>
          readonly cwd: string
        }
      | undefined
    const stdinChunks: Array<Buffer> = []
    let stdinBytesTotal = 0
    let stdinEof = false
    let dispatched = false
    const chunkListeners: Array<(chunk: Buffer) => void> = []
    const eofListeners: Array<() => void> = []

    const markEof = (): void => {
      if (stdinEof) return
      stdinEof = true
      for (const fn of eofListeners) fn()
    }

    const stdinStream: StdinStreamController = {
      chunks: stdinChunks,
      isEof: () => stdinEof,
      subscribe: (onChunk, onEof) => {
        for (const existing of stdinChunks) {
          onChunk(existing)
        }
        if (stdinEof) {
          onEof()
          return
        }
        chunkListeners.push(onChunk)
        eofListeners.push(onEof)
      },
      waitForBufferOrIdle: async (idleMs: number): Promise<Buffer> => {
        if (stdinEof) {
          return stdinChunks.length > 0 ? Buffer.concat(stdinChunks) : Buffer.alloc(0)
        }
        let prevCount = stdinChunks.length
        while (!stdinEof) {
          const gate = makeDeferredPromise<void>()
          const abortCtrl = new AbortController()
          const finish = (): void => {
            abortCtrl.abort()
            gate.resolve()
          }
          eofListeners.push(finish)
          void sleepIdleWindow(idleMs, undefined, { signal: abortCtrl.signal, ref: false }).then(
            () => gate.resolve(),
            () => gate.resolve()
          )
          await gate.promise
          if (stdinEof) break
          if (stdinChunks.length === prevCount) {
            // No bytes arrived during the idle window on an unclosed pipe (`C3-12`)
            break
          }
          prevCount = stdinChunks.length
        }
        return stdinChunks.length > 0 ? Buffer.concat(stdinChunks) : Buffer.alloc(0)
      }
    }

    sock.once("end", markEof)
    sock.once("close", markEof)

    const executeInvocation = async (): Promise<void> => {
      if (dispatched || !invokeHeader) return
      dispatched = true
      totalInvocations += 1

      if (closed) {
        sendExitWithStderr(sock, 126, "[plugin-shim] Broker has been closed.")
        return
      }

      const matched = bindings.find(
        (b) => !b.revoked && constantTimeTokenMatch(b.info.capToken, invokeHeader!.capToken)
      )
      if (!matched) {
        deniedTokenInvocations += 1
        sendExitWithStderr(sock, 126, "[plugin-shim] Invalid or revoked capability token.")
        return
      }

      if (!matched.isBuiltinPsi) {
        if (options.accountBroker?.isPluginRevoked?.(matched.info.pluginId)) {
          deniedTokenInvocations += 1
          sendExitWithStderr(
            sock,
            126,
            `[plugin-shim] Plugin '${matched.info.pluginId}' grant has been revoked.`
          )
          return
        }
        const effectiveGrant =
          options.accountBroker?.getPluginGrant(matched.info.pluginId) ?? matched.grant
        if (effectiveGrant) {
          const capKey = `${matched.info.pluginId}:cli-shim:${matched.info.capabilityId}`
          const isApproved =
            effectiveGrant.approvedCapabilities.includes(capKey) ||
            effectiveGrant.approvedCapabilities.includes(matched.info.capabilityId) ||
            effectiveGrant.approvedCapabilities.includes("*")
          if (!isApproved) {
            deniedTokenInvocations += 1
            sendExitWithStderr(
              sock,
              126,
              `[plugin-shim] Capability '${capKey}' is not approved in PluginGrantRecord.`
            )
            return
          }
        }
      }

      const subCheck = verifyAllowedSubcommand(invokeHeader.argv, matched.allowedSubcommands)
      if (!subCheck.ok) {
        deniedSubcommandInvocations += 1
        sendExitWithStderr(sock, 126, `[plugin-shim:${matched.info.binaryName}] ${subCheck.reason}`)
        return
      }

      const cwdCheck = await verifyCwdWithinRootsAsync(invokeHeader.cwd, canonicalAllowedRoots)
      if (!cwdCheck.ok) {
        deniedCwdInvocations += 1
        sendExitWithStderr(
          sock,
          126,
          `[plugin-shim:${matched.info.binaryName}] Working directory '${invokeHeader.cwd}' escapes confined workspace.`
        )
        return
      }

      allowedInvocations += 1
      const injectedHostEnv = matched.resolveHostCredentialEnv
        ? matched.resolveHostCredentialEnv({
            pluginId: matched.info.pluginId,
            binaryName: matched.info.binaryName
          })
        : undefined
      const envScrub = scrubPluginCliShimHostEnv(options.hostBaseEnv ?? {}, {
        allowlist: options.envAllowlist,
        injectedHostEnv
      })
      const extraSecrets = collectScrubSecrets(injectedHostEnv)

      try {
        let execRes: PluginCliShimExecResult
        if (matched.handler) {
          const stdinBuf = await stdinStream.waitForBufferOrIdle(30)
          execRes = await matched.handler({
            pluginId: matched.info.pluginId,
            capabilityId: matched.info.capabilityId,
            binaryName: matched.info.binaryName,
            argv: invokeHeader.argv,
            cwd: cwdCheck.canonicalCwd,
            stdin: stdinBuf,
            scrubbedHostEnv: envScrub.env,
            strippedEnvKeys: envScrub.strippedKeys
          })
        } else if (matched.targetExecutable) {
          execRes = await runHostChildProcessStreamingAsync({
            executable: matched.targetExecutable,
            argv: invokeHeader.argv,
            cwd: cwdCheck.canonicalCwd,
            env: envScrub.env,
            stdinStream
          })
        } else {
          sendExitWithStderr(
            sock,
            127,
            `[plugin-shim:${matched.info.binaryName}] No host executable or RPC handler configured.`
          )
          return
        }

        const safeOut = scrubTextBytes(execRes.stdout, extraSecrets)
        const safeErr = scrubTextBytes(execRes.stderr, extraSecrets)
        if (safeOut.byteLength > 0) {
          sendFrame(sock, { type: "stdout", dataB64: safeOut.toString("base64") })
        }
        if (safeErr.byteLength > 0) {
          sendFrame(sock, { type: "stderr", dataB64: safeErr.toString("base64") })
        }
        sendFrame(sock, { type: "exit", code: execRes.exitCode })
        sock.end()
      } catch (err) {
        const rawMsg = err instanceof Error ? err.message : String(err)
        const safeErr = scrubTextBytes(
          `[plugin-shim:${matched.info.binaryName}] ${rawMsg}\n`,
          extraSecrets
        )
        sendFrame(sock, { type: "stderr", dataB64: safeErr.toString("base64") })
        sendFrame(sock, { type: "exit", code: 1 })
        sock.end()
      }
    }

    sock.on("data", (chunk: Buffer) => {
      lineBuf += chunk.toString("utf8")
      const limit = invokeHeader ? MAX_SHIM_RPC_FRAME_BYTES : MAX_SHIM_RPC_HANDSHAKE_BYTES
      if (lineBuf.length > limit) {
        sendExitWithStderr(sock, 126, "[plugin-shim] RPC frame exceeded limit.")
        return
      }
      let nl = lineBuf.indexOf("\n")
      while (nl !== -1) {
        const rawLine = lineBuf.slice(0, nl).trim()
        lineBuf = lineBuf.slice(nl + 1)
        if (rawLine.length > 0) {
          try {
            const parsed = JSON.parse(rawLine) as Record<string, unknown>
            if (parsed["type"] === "invoke" && !invokeHeader) {
              const capToken = typeof parsed["capToken"] === "string" ? parsed["capToken"] : ""
              const rawArgv = Array.isArray(parsed["argv"]) ? parsed["argv"] : []
              const argv = rawArgv.filter((x): x is string => typeof x === "string")
              const cwd = typeof parsed["cwd"] === "string" ? parsed["cwd"] : canonicalWs
              invokeHeader = { capToken, argv, cwd }
              // Start invocation immediately on `{ type: "invoke" }` without waiting for stdin EOF (`C3-12`)!
              void executeInvocation()
            } else if (parsed["type"] === "stdin" && typeof parsed["dataB64"] === "string") {
              const decoded = Buffer.from(parsed["dataB64"], "base64")
              stdinBytesTotal += decoded.byteLength
              if (stdinBytesTotal <= MAX_SHIM_STDIN_TOTAL_BYTES) {
                stdinChunks.push(decoded)
                for (const fn of chunkListeners) fn(decoded)
              }
            } else if (parsed["type"] === "eof") {
              markEof()
            }
          } catch {
            sendExitWithStderr(sock, 126, "[plugin-shim] Malformed RPC frame.")
            return
          }
        }
        nl = lineBuf.indexOf("\n")
      }
    })
  }

  const server = net.createServer(handleRpcConnection)
  const listeningPromise = once(server, "listening")
  server.listen(boundSockPath)
  await listeningPromise
  if (process.platform !== "win32") {
    await fsp.chmod(boundSockPath, 0o600)
  }
  if (requestedSockPath !== boundSockPath) {
    await fsp.symlink(boundSockPath, requestedSockPath).catch((err) => {
      recordNonFatalError("pluginCliShim.symlinkSock", err)
      return false
    })
  }

  // Materialize `psi-shim-rpc` helper inside `canonicalShimDir`
  const rpcHelperPath = path.join(canonicalShimDir, "psi-shim-rpc")
  const rpcHelperContent = buildPsiShimRpcClientScript(
    boundSockPath,
    options.nodeExecPath ?? process.execPath
  )
  await fsp.writeFile(rpcHelperPath, rpcHelperContent, { encoding: "utf8", mode: 0o555 })
  if (process.platform !== "win32") {
    await fsp.chmod(rpcHelperPath, 0o555)
  }

  const writeWrapperBinary = async (
    binaryName: string,
    capToken: string,
    isBuiltinPsi: boolean,
    pluginId?: string | undefined
  ): Promise<{ readonly wrapperPath: string; readonly wrapperByteLength: number }> => {
    const lowerBin = binaryName.trim().toLowerCase()
    if (
      !/^[a-z0-9][a-z0-9._-]{0,62}$/i.test(binaryName) ||
      binaryName === "psi-shim-rpc" ||
      (!isBuiltinPsi && RESERVED_SHIM_BINARY_NAMES.has(lowerBin))
    ) {
      throw new PluginCliShimError({
        code: "invalid_binary_name",
        binaryName,
        ...(pluginId ? { pluginId } : {}),
        message: `Invalid or reserved CLI shim binaryName '${binaryName}'.`
      })
    }
    const content = buildMinimalPluginCliShimWrapper(capToken)
    const wrapperPath = path.join(canonicalShimDir, binaryName)
    await fsp.chmod(canonicalShimDir, 0o700).catch((err) => {
      recordNonFatalError("pluginCliShim.unsealDir", err)
      return false
    })
    const tmpPath = `${wrapperPath}.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`
    await fsp.writeFile(tmpPath, content, { encoding: "utf8", mode: 0o555 })
    if (process.platform !== "win32") {
      await fsp.chmod(tmpPath, 0o555)
    }
    await fsp.rename(tmpPath, wrapperPath)
    return {
      wrapperPath,
      wrapperByteLength: Buffer.byteLength(content, "utf8")
    }
  }

  const registerShimAsync = async (
    reg: PluginCliShimRegistration
  ): Promise<RegisteredShimWrapperInfo> => {
    if (closed) {
      throw new PluginCliShimError({
        code: "broker_closed",
        message: "Cannot register CLI shim on closed broker."
      })
    }
    const capToken = mintCompactCapabilityToken()
    const written = await writeWrapperBinary(reg.slot.binaryName, capToken, false, reg.pluginId)
    const info: RegisteredShimWrapperInfo = {
      pluginId: reg.pluginId.trim().toLowerCase(),
      capabilityId: reg.slot.id,
      binaryName: reg.slot.binaryName,
      wrapperPath: written.wrapperPath,
      wrapperByteLength: written.wrapperByteLength,
      capToken
    }
    // Revoke any prior binding for the same binaryName
    for (const prev of bindings) {
      if (prev.info.binaryName === reg.slot.binaryName) {
        prev.revoked = true
      }
    }
    bindings.push({
      info,
      allowedSubcommands: reg.slot.allowedSubcommands,
      grant: reg.grant,
      isBuiltinPsi: false,
      targetExecutable: reg.targetExecutable,
      handler: reg.handler,
      resolveHostCredentialEnv: reg.resolveHostCredentialEnv,
      revoked: false
    })
    return info
  }

  let psiWrapperPath: string | undefined
  if (options.includePsiWrapper !== false) {
    const psiToken = mintCompactCapabilityToken()
    const writtenPsi = await writeWrapperBinary("psi", psiToken, true, "psionic/builtin")
    psiWrapperPath = writtenPsi.wrapperPath
    bindings.push({
      info: {
        pluginId: "psionic/builtin",
        capabilityId: "psi",
        binaryName: "psi",
        wrapperPath: writtenPsi.wrapperPath,
        wrapperByteLength: writtenPsi.wrapperByteLength,
        capToken: psiToken
      },
      allowedSubcommands: ["cap", "plugin", "--help", "--version"],
      grant: undefined,
      isBuiltinPsi: true,
      targetExecutable: undefined,
      handler: async (ctx) => {
        if (options.onPsiInvoke) {
          return options.onPsiInvoke({
            argv: ctx.argv,
            cwd: ctx.cwd,
            stdin: ctx.stdin
          })
        }
        return {
          exitCode: 1,
          stdout: "",
          stderr: "[psi] No host psi capability dispatcher attached to this session.\n"
        }
      },
      resolveHostCredentialEnv: undefined,
      revoked: false
    })
  }

  for (const initShim of options.initialShims ?? []) {
    await registerShimAsync(initShim)
  }

  const closeAsync = async (): Promise<void> => {
    if (closed) return
    closed = true
    for (const b of bindings) {
      b.revoked = true
    }
    for (const s of [...openSockets]) {
      s.destroy()
    }
    openSockets.clear()
    const closePromise = once(server, "close")
    server.close()
    await closePromise.catch((err) => {
      recordNonFatalError("pluginCliShim.closeServer", err)
      return false
    })
    await fsp.rm(requestedSockPath, { force: true }).catch((err) => {
      recordNonFatalError("pluginCliShim.rmRequestedSock", err)
      return false
    })
    await fsp.rm(boundSockPath, { force: true }).catch((err) => {
      recordNonFatalError("pluginCliShim.rmBoundSock", err)
      return false
    })
    if (shortSockDir) {
      await fsp.rm(shortSockDir, { recursive: true, force: true }).catch((err) => {
        recordNonFatalError("pluginCliShim.rmShortDir", err)
        return false
      })
    }
    if (defaultSockDir) {
      await fsp.rm(defaultSockDir, { recursive: true, force: true }).catch((err) => {
        recordNonFatalError("pluginCliShim.rmDefaultSockDir", err)
        return false
      })
    }
  }

  return {
    shimDir: canonicalShimDir,
    unixSocketPath: requestedSockPath,
    boundUnixSocketPath: boundSockPath,
    ...(psiWrapperPath ? { psiWrapperPath } : {}),
    registerShimEffect: (reg) =>
      Effect.tryPromise({
        try: () => registerShimAsync(reg),
        catch: (err) =>
          err instanceof PluginCliShimError
            ? err
            : new PluginCliShimError({
                code: "startup_failed",
                binaryName: reg.slot.binaryName,
                pluginId: reg.pluginId,
                message: err instanceof Error ? err.message : String(err)
              })
      }),
    registerShim: registerShimAsync,
    revokePluginShims: (pluginId) => {
      const clean = pluginId.trim().toLowerCase()
      let count = 0
      for (const b of bindings) {
        if (!b.revoked && b.info.pluginId === clean) {
          b.revoked = true
          count += 1
        }
      }
      return count
    },
    listShims: () => bindings.filter((b) => !b.revoked).map((b) => b.info),
    prependToPath: (existingPath) => {
      const fallback =
        existingPath && existingPath.trim().length > 0
          ? existingPath
          : "/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin"
      const parts = fallback
        .split(path.delimiter)
        .map((p) => p.trim())
        .filter((p) => p.length > 0 && p !== canonicalShimDir)
      return [canonicalShimDir, ...parts].join(path.delimiter)
    },
    getMetrics: () => ({
      totalInvocations,
      allowedInvocations,
      deniedTokenInvocations,
      deniedSubcommandInvocations,
      deniedCwdInvocations,
      redactedOutputCount
    }),
    closeEffect: Effect.promise(() => closeAsync()),
    close: closeAsync
  }
}

export class PluginCliShimBroker extends Context.Service<
  PluginCliShimBroker,
  PluginCliShimBrokerHandle
>()("@openagentsinc/agent/sandbox/PluginCliShimBroker") {}

export const makePluginCliShimBrokerEffect = (
  options: PluginCliShimBrokerOptions
): Effect.Effect<PluginCliShimBrokerHandle, PluginCliShimError, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.tryPromise({
      try: () => acquirePluginCliShimBrokerAsync(options),
      catch: (err) =>
        err instanceof PluginCliShimError
          ? err
          : new PluginCliShimError({
              code: "startup_failed",
              message: err instanceof Error ? err.message : String(err)
            })
    }),
    (handle) => handle.closeEffect
  )

export const makePluginCliShimBrokerLayer = (
  options: PluginCliShimBrokerOptions
): Layer.Layer<PluginCliShimBroker, PluginCliShimError> =>
  Layer.effect(PluginCliShimBroker, makePluginCliShimBrokerEffect(options))

export const startPluginCliShimBroker = (
  options: PluginCliShimBrokerOptions
): Promise<PluginCliShimBrokerHandle> => acquirePluginCliShimBrokerAsync(options)
