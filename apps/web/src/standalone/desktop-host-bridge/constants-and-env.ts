// Firm reason: 6 (Approved apps/web strict TypeScript standalone desktop-host-bridge module: constants-and-env, #14322).
import { execFileSync } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Effect } from "effect"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { desktopBridgeRuntime } from "./bridge-runtime.ts"
import { isObj } from "./bridge-types.ts"
import {
  DESKTOP_CHATS_COMMAND_PREFIX,
  DESKTOP_CHATS_DISABLED_ERROR,
  DESKTOP_CHATS_REFUSAL_CODE,
  DESKTOP_CONSULT_READ_CAPABILITY,
  DESKTOP_CONSULT_READ_COMMAND_PREFIX,
  probeLocalProviderClis
} from "./cli-and-chats.ts"

export const MAX_OUTPUT_BYTES = 262_144

export const MAX_SYNC_CAPTURE_BYTES = 8 * 1024 * 1024

export const MAX_CONVEX_CAPTURE_BYTES = MAX_SYNC_CAPTURE_BYTES

export {
  DESKTOP_CHATS_COMMAND_PREFIX,
  DESKTOP_CHATS_DISABLED_ERROR,
  DESKTOP_CHATS_REFUSAL_CODE,
  DESKTOP_CONSULT_READ_CAPABILITY,
  DESKTOP_CONSULT_READ_COMMAND_PREFIX
}

export const DESKTOP_CHATS_CAPABILITY = "chats_read"

export const DESKTOP_WORKTREE_COMMAND_PREFIX = "__oa_worktree__ "

export const DESKTOP_WORKTREE_CAPABILITY = "worktree_iso"

export const DESKTOP_WORKSPACE_COMMAND_PREFIX = "__oa_workspace__ "

export const DESKTOP_WORKSPACE_CAPABILITY = "workspace_read"

export const DESKTOP_HANDOFF_COMMAND_PREFIX = "__oa_handoff__ "

export const DESKTOP_HANDOFF_CAPABILITY = "git_handoff"

export const DESKTOP_WORKSPACE_WRITE_CAPABILITY = "workspace_write"

export const DESKTOP_WORKSPACE_GIT_CAPABILITY = "workspace_git"

export const DESKTOP_WORKSPACE_CHECKPOINT_CAPABILITY = "workspace_checkpoints"

export const DESKTOP_PREVIEW_COMMAND_PREFIX = "__oa_preview__ "

export const DESKTOP_PREVIEW_CAPABILITY = "preview_tunnel"

export const activeDesktopBridgePorts = new Set<number>()

export const DESKTOP_PROVIDER_TURN_COMMAND_PREFIX = "__oa_provider_turn__ "

export const DESKTOP_PROVIDER_TURN_CAPABILITY = "provider_turn"

export const DESKTOP_ACP_RUNTIME_COMMAND_PREFIX = "__oa_acp_runtime__ "

export const DESKTOP_ACP_RUNTIME_CAPABILITY = "acp_runtimes"

export const WORKTREE_DEFAULT_BASE_REF = "main"

export const WORKTREE_GIT_TIMEOUT_MS = 60_000

export const WORKTREE_FETCH_TIMEOUT_MS = 20_000

export const INLINE_PREVIEW_BYTES = 4096

const DEFAULT_POLL_WAIT_MS = 15_000

const DEFAULT_HEARTBEAT_MS = 30_000

const DEFAULT_GRANT_TTL_SEC = 7 * 24 * 60 * 60

export const SYNC_TOKEN_REFRESH_LEEWAY_MS = 60_000

const STATIC_TELEMETRY_TTL_MS = 5 * 60_000

export const computeDefaultMaxRuns = (): number => {
  const cpus = Math.max(1, os.cpus()?.length || 4)
  return Math.max(2, Math.min(4, Math.floor(cpus / 4) || 2))
}

export const utf8ByteLength = (str: unknown): number =>
  Buffer.byteLength(String(str ?? ""), "utf8")

export const sliceUtf8Bytes = (str: unknown, maxBytes: number): string => {
  const input = String(str ?? "")
  if (maxBytes <= 0 || input.length === 0) return ""
  if (utf8ByteLength(input) <= maxBytes) return input
  let lo = 0
  let hi = input.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (utf8ByteLength(input.slice(0, mid)) <= maxBytes) lo = mid
    else hi = mid - 1
  }
  return input.slice(0, lo)
}

export const DESKTOP_SENSITIVE_ENV_KEYS: ReadonlyArray<string> = [
  "OA_SANDBOX_BRIDGE_TOKEN",
  "OA_CLOUD_SYNC_TOKEN",
  "OA_SYNC_TOKEN",
  "OA_SYNC_INTERNAL_SECRET",
  "OA_API_TOKEN",
  "OA_OA3E_TOKEN",
  "CONVEX_DEPLOY_KEY",
  "OA_CONVEX_INTERNAL_SECRET",
  "OA_GEMINI_DECISIONS_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_OAUTH_ACCESS_TOKEN",
  "GOOGLE_OAUTH_CLIENT_SECRET",
  "GOOGLE_CLIENT_SECRET",
  "OA_GOOGLE_CLIENT_SECRET",
  "VERTEX_ACCESS_TOKEN",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "OPENAI_API_KEY",
  "OPENAI_OAUTH_CLIENT_SECRET",
  "OA_OPENAI_CLIENT_SECRET",
  "CODEX_API_KEY",
  "OPENROUTER_API_KEY",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "AWS_BEARER_TOKEN_BEDROCK",
  "OA_PROVIDER_VAULT_KEY",
  "OA_PROVIDER_VAULT_KEY_VERSION",
  "OA_PROVIDER_VAULT_KEYS_JSON",
  "OA_MCP_VAULT_SECRET",
  "OA_MCP_VAULT_PATH",
  "OA_SESSION_SECRET",
  "OA_SYNC_TOKEN_PRIVATE_KEY",
  "WORKOS_API_KEY",
  "WORKOS_CLIENT_SECRET",
  "WORKOS_COOKIE_PASSWORD",
  "OA_GITHUB_CLIENT_SECRET",
  "GITHUB_TOKEN",
  "GH_TOKEN",
  "EXA_API_KEY",
  "X_BEARER_TOKEN",
  "OA_CLOUD_TOKEN",
  "OA_CLOUD_AUTH_HEADER",
  "OA_DESKTOP_TOKEN",
  "OA_DESKTOP_COOKIE",
  "DATABASE_URL",
  "POSTGRES_URL"
]

const DESKTOP_SENSITIVE_ENV_SET = new Set(DESKTOP_SENSITIVE_ENV_KEYS.map((k) => k.toUpperCase()))

export const DESKTOP_SENSITIVE_ENV_PATTERN =
  /(?:_API_KEY|_SECRET|_PRIVATE_KEY|_AUTH_TOKEN|_OAUTH_TOKEN|_BEARER_TOKEN|_REFRESH_TOKEN|_ACCESS_TOKEN|_TOKEN|_COOKIE_PASSWORD|_PASSWORD|_DEPLOY_KEY)$/i

export interface SanitizeDesktopEnvOptions {
  readonly allowEnvKeys?: ReadonlyArray<string> | undefined
  readonly stripGoogleAppCredentials?: boolean | undefined
}

const BRIDGE_HOST_ENV: NodeJS.ProcessEnv = process.env

export const buildSanitizedDesktopChildEnv = (
  parentEnv: Readonly<Record<string, string | undefined>> = BRIDGE_HOST_ENV,
  overrides: Readonly<Record<string, string | undefined>> | undefined = undefined,
  opts: SanitizeDesktopEnvOptions | undefined = undefined
): Record<string, string> => {
  const allowed = new Set((opts?.allowEnvKeys ?? []).map((k) => String(k).toUpperCase()))
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(parentEnv ?? {})) {
    if (v === undefined) continue
    const upper = k.toUpperCase()
    if (opts?.stripGoogleAppCredentials === true && upper === "GOOGLE_APPLICATION_CREDENTIALS") {
      continue
    }
    if (
      !allowed.has(upper) &&
      (DESKTOP_SENSITIVE_ENV_SET.has(upper) || DESKTOP_SENSITIVE_ENV_PATTERN.test(k))
    ) {
      continue
    }
    out[k] = v
  }
  if (overrides && typeof overrides === "object") {
    for (const [k, v] of Object.entries(overrides)) {
      if (v === undefined) delete out[k]
      else out[k] = v
    }
  }
  return out
}

export const redactDesktopSecrets = (input: unknown): string => {
  const raw = typeof input === "string" ? input : String(input ?? "")
  if (!raw) return raw
  let out = raw
  out = out.replace(
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gi,
    "[REDACTED_PEM_KEY]"
  )
  out = out.replace(/(authorization\s*:\s*(?:\\+"|["'])?)[^\r\n",}'\\]+/gi, "$1[REDACTED]")
  out = out.replace(/((?:set-)?cookie\s*:\s*(?:\\+"|["'])?)[^\r\n",}'\\]+/gi, "$1[REDACTED]")
  out = out.replace(
    /((?:x-(?:goog-)?api-key|x-oa-[a-z0-9-]+)\s*:\s*(?:\\+"|["'])?)[^\s\r\n",}'\\]+/gi,
    "$1[REDACTED]"
  )
  out = out.replace(/([?&]key=(?:\\+"|["'])?)[^\s&"';\r\n\\]+/gi, "$1[REDACTED]")
  out = out.replace(/(bearer\s+)[A-Za-z0-9._~+/=-]{4,}/gi, "$1[REDACTED]")
  out = out.replace(
    /(?<![A-Za-z0-9_])(?:pss1\.[A-Za-z0-9._~+/=-]{6,}|(?:sk-(?:live|proj|ant|or|test|svcacct)-|sk-[A-Za-z0-9]|sk_(?:live|test)_|AIza[0-9A-Za-z_-]{10,}|AKIA[0-9A-Z]{16}|github_pat_|gh[pousr]_|xox[baprs]-|nsec1|oa_(?:sess|lbp|ptk|gtw|pat|sync)_)[A-Za-z0-9._~+/=-]{6,})/gi,
    "[REDACTED]"
  )
  out = out.replace(
    /(?<![A-Za-z0-9_])eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}/g,
    "[REDACTED]"
  )
  out = out.replace(
    /(\b(?:[A-Z0-9_]*?(?:token|api_key|apikey|secret|private_key|privatekey|password|cookie))\s*=\s*(?:\\+"|["'])?)[^\s&"';\r\n\\]+/gi,
    "$1[REDACTED]"
  )
  out = out.replace(
    /(\\"(?:token|secret|apiKey|api_key|x-api-key|x-goog-api-key|client_secret|clientSecret|private_key|privateKey|bedrockApiKey|awsSecretAccessKey|awsSessionToken|setupToken|setup_token|password|cookie|authorization|accessToken|refreshToken|access_token|refresh_token)\\"\s*:\s*\\")((?:\\\\.|[^"\\])*)(\\")/gi,
    "$1[REDACTED]$3"
  )
  out = out.replace(
    /("(?:token|secret|apiKey|api_key|x-api-key|x-goog-api-key|client_secret|clientSecret|private_key|privateKey|bedrockApiKey|awsSecretAccessKey|awsSessionToken|setupToken|setup_token|password|cookie|authorization|accessToken|refreshToken|access_token|refresh_token)"\s*:\s*")((?:\\.|[^"\\])*)(")/gi,
    "$1[REDACTED]$3"
  )
  return out
}

export interface DesktopBridgeParsedArgs {
  origin: string
  token: string
  cookie: string
  syncUrl: string
  /** @deprecated Compatibility alias for `syncUrl` */
  convexUrl: string
  hostId: string
  label: string
  workspaces: Array<string>
  ttlSeconds: number
  pollWaitMs: number
  heartbeatMs: number
  maxRuns: number
  stateFile: string
  once: boolean
  httpOnly: boolean
  allowChatHistory: boolean
}

export const parseArgs = (
  argv: ReadonlyArray<string>,
  env: Readonly<Record<string, string | undefined>> = BRIDGE_HOST_ENV
): DesktopBridgeParsedArgs => {
  const initialSyncUrl = (
    env["OA_CLOUD_SYNC_URL"] ||
    env["OA_API_URL"] ||
    env["OA_CONVEX_URL"] ||
    env["CONVEX_URL"] ||
    ""
  )
    .trim()
    .replace(/\/+$/, "")
  const opts: DesktopBridgeParsedArgs = {
    origin: (env["OA_DESKTOP_ORIGIN"] || "https://openagents.com").trim().replace(/\/+$/, ""),
    token: (env["OA_DESKTOP_TOKEN"] || "").trim(),
    cookie: (env["OA_DESKTOP_COOKIE"] || "").trim(),
    syncUrl: initialSyncUrl,
    convexUrl: initialSyncUrl,
    hostId: (env["OA_DESKTOP_HOST_ID"] || "").trim(),
    label: (env["OA_DESKTOP_LABEL"] || os.hostname()).trim(),
    workspaces: [],
    ttlSeconds: DEFAULT_GRANT_TTL_SEC,
    pollWaitMs: DEFAULT_POLL_WAIT_MS,
    heartbeatMs: DEFAULT_HEARTBEAT_MS,
    maxRuns: Math.max(
      1,
      Math.min(16, Number(env["OA_DESKTOP_MAX_RUNS"]) || computeDefaultMaxRuns())
    ),
    stateFile: "",
    once: false,
    httpOnly: env["OA_DESKTOP_HTTP_ONLY"] === "1" || env["OA_DESKTOP_HTTP_ONLY"] === "true",
    allowChatHistory:
      env["OA_ALLOW_CHAT_HISTORY"] === "1" ||
      env["OA_ALLOW_CHAT_HISTORY"] === "true" ||
      env["OA_ALLOW_CONSULT_READ"] === "1" ||
      env["OA_ALLOW_CONSULT_READ"] === "true"
  }
  if (env["OA_DESKTOP_WORKSPACES"]) {
    for (const part of env["OA_DESKTOP_WORKSPACES"].split(",")) {
      if (part.trim()) opts.workspaces.push(part.trim())
    }
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if ((a === "--origin" || a === "-o") && i + 1 < argv.length) {
      opts.origin = (argv[++i] ?? "").trim().replace(/\/+$/, "")
    } else if ((a === "--token" || a === "-t") && i + 1 < argv.length) {
      opts.token = (argv[++i] ?? "").trim()
    } else if (a === "--cookie" && i + 1 < argv.length) {
      opts.cookie = (argv[++i] ?? "").trim()
    } else if (
      (a === "--sync-url" || a === "--api-url" || a === "--convex-url") &&
      i + 1 < argv.length
    ) {
      const parsedSyncUrl = (argv[++i] ?? "").trim().replace(/\/+$/, "")
      opts.syncUrl = parsedSyncUrl
      opts.convexUrl = parsedSyncUrl
    } else if ((a === "--workspace" || a === "-w") && i + 1 < argv.length) {
      for (const part of (argv[++i] ?? "").split(",")) {
        if (part.trim()) opts.workspaces.push(part.trim())
      }
    } else if (a === "--host-id" && i + 1 < argv.length) {
      opts.hostId = (argv[++i] ?? "").trim()
    } else if (a === "--label" && i + 1 < argv.length) {
      opts.label = (argv[++i] ?? "").trim()
    } else if (a === "--ttl" && i + 1 < argv.length) {
      opts.ttlSeconds = Number(argv[++i]) || DEFAULT_GRANT_TTL_SEC
    } else if (a === "--poll-ms" && i + 1 < argv.length) {
      opts.pollWaitMs = Math.max(500, Math.min(20_000, Number(argv[++i]) || DEFAULT_POLL_WAIT_MS))
    } else if (a === "--heartbeat-ms" && i + 1 < argv.length) {
      opts.heartbeatMs = Math.max(
        5_000,
        Math.min(60_000, Number(argv[++i]) || DEFAULT_HEARTBEAT_MS)
      )
    } else if (a === "--max-runs" && i + 1 < argv.length) {
      opts.maxRuns = Math.max(1, Math.min(16, Number(argv[++i]) || computeDefaultMaxRuns()))
    } else if (a === "--state-file" && i + 1 < argv.length) {
      opts.stateFile = (argv[++i] ?? "").trim()
    } else if (a === "--once") {
      opts.once = true
    } else if (a === "--http-only") {
      opts.httpOnly = true
    } else if (a === "--allow-chat-history" || a === "--allow-consult-read") {
      opts.allowChatHistory = true
    } else if (a === "-h" || a === "--help") {
      desktopBridgeRuntime.runSync(
        Effect.logInfo(
          "Usage: node scripts/desktop-host-bridge.mjs --origin URL --token TOKEN --workspace DIR [--workspace DIR2] [--label NAME] [--state-file PATH] [--http-only] [--allow-chat-history]"
        )
      )
      process.exit(0)
    }
  }
  if (opts.workspaces.length === 0) {
    opts.workspaces.push(process.cwd())
  }
  return opts
}

export const resolveHostId = (explicit?: string | undefined): string => {
  if (explicit) return explicit
  const home = os.homedir()
  const coderKeyPath = path.join(home, ".openagents", "coder", "host", "key")
  try {
    const keyHex = fs.readFileSync(coderKeyPath, "utf8").trim()
    if (/^[0-9a-f]{64}$/i.test(keyHex)) {
      return createHash("sha256").update(`openagents.desktop.host.v1:${keyHex}`).digest("hex")
    }
  } catch (err) {
    recordNonFatalError("desktop-host-bridge/env", err, "read-coder-host-key")
  }
  const bridgeDir = path.join(home, ".openagents", "desktop-bridge")
  const idPath = path.join(bridgeDir, "host-id")
  try {
    const existing = fs.readFileSync(idPath, "utf8").trim()
    if (/^[a-zA-Z0-9._-]{6,128}$/.test(existing)) return existing
  } catch (err) {
    recordNonFatalError("desktop-host-bridge/env", err, "read-bridge-host-id")
  }
  fs.mkdirSync(bridgeDir, { recursive: true, mode: 0o700 })
  const fresh = randomBytes(32).toString("hex")
  fs.writeFileSync(idPath, `${fresh}\n`, { mode: 0o600 })
  return fresh
}

export const resolveRealWorkspaces = (inputs: ReadonlyArray<string>): Array<string> => {
  const seen = new Set<string>()
  const out: Array<string> = []
  for (const raw of inputs) {
    const abs = path.resolve(raw)
    const real = fs.realpathSync(abs)
    const stat = fs.statSync(real)
    if (!stat.isDirectory()) {
      throw new Error(`Workspace root is not a directory: ${real}`)
    }
    if (!seen.has(real)) {
      seen.add(real)
      out.push(real)
    }
  }
  return out
}

export const parseGitHubSlugFromGitConfig = (gitConfigPath: string): string | null => {
  try {
    const raw = fs.readFileSync(gitConfigPath, "utf8")
    const m = raw.match(
      /^\s*url\s*=\s*(?:https?:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\s*$/m
    )
    if (m && m[1]) {
      return m[1].trim().toLowerCase()
    }
  } catch (err) {
    recordNonFatalError("desktop-host-bridge/env", err, "parseGitHubSlugFromGitConfig")
  }
  return null
}

export interface DiscoveredLocalRepo {
  readonly slug: string
  readonly path: string
}

export const discoverLocalRepos = (
  realRoots: ReadonlyArray<string>,
  maxRepos = 12
): Array<DiscoveredLocalRepo> => {
  const found: Array<DiscoveredLocalRepo> = []
  const seen = new Set<string>()
  const addRepo = (dirPath: string): void => {
    if (found.length >= maxRepos) return
    const gitConfig = path.join(dirPath, ".git", "config")
    const slug = parseGitHubSlugFromGitConfig(gitConfig)
    if (!slug) return
    const key = `${slug}=${dirPath}`
    if (!seen.has(key)) {
      seen.add(key)
      found.push({ slug, path: dirPath })
    }
  }

  for (const root of realRoots) {
    if (found.length >= maxRepos) break
    addRepo(root)
    try {
      const entries = fs.readdirSync(root, { withFileTypes: true })
      for (const entry of entries) {
        if (found.length >= maxRepos) break
        if (!entry.isDirectory() || entry.name.startsWith(".")) continue
        addRepo(path.join(root, entry.name))
      }
    } catch (err) {
      recordNonFatalError("desktop-host-bridge/env", err, "discoverLocalRepos")
    }
  }
  return found
}

export interface ProbedHostGpu {
  readonly name: string
  readonly vramGb: number | undefined
  readonly utilPct: number | undefined
  readonly hasCuda: boolean
}

export const probeHostGpu = (): ProbedHostGpu | null => {
  if (process.platform === "linux") {
    try {
      const out = execFileSync(
        "nvidia-smi",
        ["--query-gpu=name,memory.total,utilization.gpu", "--format=csv,noheader,nounits"],
        {
          encoding: "utf8",
          timeout: 1500,
          stdio: ["ignore", "pipe", "ignore"],
          env: buildSanitizedDesktopChildEnv(BRIDGE_HOST_ENV)
        }
      ).trim()
      const firstLine = out.split("\n")[0]?.trim() || ""
      if (firstLine) {
        const parts = firstLine.split(",").map((p) => p.trim())
        const name = (parts[0] || "").replace(/[\r\n|]+/g, " ").trim().slice(0, 80)
        const vramMib = Number(parts[1])
        const utilPct = Number(parts[2])
        if (name) {
          const vramGb =
            Number.isFinite(vramMib) && vramMib > 0 ? Math.round(vramMib / 1024) : undefined
          const util =
            Number.isFinite(utilPct) && utilPct >= 0 ? Math.round(utilPct) : undefined
          return { name, vramGb, utilPct: util, hasCuda: true }
        }
      }
    } catch (err) {
      recordNonFatalError("desktop-host-bridge/env", err, "probeHostGpu-nvidia-smi")
    }
    return null
  }
  if (process.platform === "darwin" && process.arch === "arm64") {
    const totalGb = Math.round(os.totalmem() / 1024 ** 3)
    return {
      name: "Apple Silicon Metal",
      vramGb: totalGb > 0 ? totalGb : undefined,
      utilPct: undefined,
      hasCuda: false
    }
  }
  return null
}

const pathExistsSync = (targetPath: string): boolean => fs.existsSync(targetPath)

const commandExistsOnPath = (cmd: string): boolean => {
  const pathEnv = BRIDGE_HOST_ENV["PATH"] || ""
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue
    try {
      fs.accessSync(path.join(dir, cmd), fs.constants.X_OK)
      return true
    } catch (err) {
      recordNonFatalError("desktop-host-bridge/env", err, `accessSync:${cmd}`)
    }
  }
  return false
}

const probeInstalledTools = (hasCuda: boolean): Array<string> => {
  const tools = ["node"]
  if (commandExistsOnPath("git")) tools.push("git")
  if (hasCuda) tools.push("cuda")
  if (process.platform === "darwin") {
    if (pathExistsSync("/Applications/Xcode.app") || commandExistsOnPath("xcodebuild")) {
      tools.push("xcode")
    }
    if (commandExistsOnPath("swift")) tools.push("swift")
  }
  const home = os.homedir()
  if (
    pathExistsSync(path.join(home, ".openagents", "bin", "oa-worker")) ||
    pathExistsSync("/Applications/OpenAgents.app/Contents/Resources/oa-worker")
  ) {
    tools.push("oa-worker")
  }
  if (
    commandExistsOnPath("coax") ||
    pathExistsSync(path.join(home, "work", "openagents", "coax", "bin", "coax")) ||
    pathExistsSync(path.join(home, "openagents", "coax", "bin", "coax"))
  ) {
    tools.push("coax")
  }
  const discoveredClis = probeLocalProviderClis({ homeDir: home })
  for (const cliTool of discoveredClis.installedTools) {
    if (!tools.includes(cliTool)) tools.push(cliTool)
  }
  return tools
}

const sanitizeCapField = (raw: unknown, maxLen = 72): string =>
  String(raw ?? "")
    .replace(/[\r\n|]+/g, " ")
    .trim()
    .slice(0, maxLen)

interface TmuxPaneInfo {
  readonly target: string
  readonly command: string
  readonly cwd: string
  readonly active: boolean
}

const probeTmuxPanes = (): Array<TmuxPaneInfo> => {
  try {
    const out = execFileSync(
      "tmux",
      [
        "list-panes",
        "-a",
        "-F",
        "#{session_name}:#{window_index}.#{pane_index}\t#{pane_current_command}\t#{pane_current_path}\t#{pane_active}"
      ],
      {
        encoding: "utf8",
        timeout: 1200,
        stdio: ["ignore", "pipe", "ignore"],
        env: buildSanitizedDesktopChildEnv(BRIDGE_HOST_ENV)
      }
    )
    const panes: Array<TmuxPaneInfo> = []
    for (const line of out.split("\n")) {
      const trimmed = line.trim()
      if (!trimmed) continue
      const [target, command, cwd, active] = trimmed.split("\t")
      if (!target) continue
      panes.push({
        target: sanitizeCapField(target, 48),
        command: sanitizeCapField(command || "shell", 32),
        cwd: sanitizeCapField(cwd || "", 72),
        active: active === "1"
      })
      if (panes.length >= 12) break
    }
    return panes
  } catch {
    return []
  }
}

export const LOCAL_LLM_CAPABILITY_PREFIX = "local_llm:v1:"

export const formatHostGpuLabel = (gpu: ProbedHostGpu | null | undefined): string => {
  if (gpu && gpu.name) {
    return gpu.vramGb !== undefined ? `${gpu.name} (${gpu.vramGb}GB)` : gpu.name
  }
  if (process.platform === "darwin" && process.arch === "arm64") {
    const totalGb = Math.round(os.totalmem() / 1024 ** 3)
    return totalGb > 0 ? `Apple Silicon Metal (${totalGb}GB)` : "Apple Silicon Metal"
  }
  return "CPU"
}

const isLoopbackLocalUrl = (rawUrl: unknown): boolean => {
  try {
    const parsed = new URL(String(rawUrl ?? "").trim())
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false
    const host = parsed.hostname.toLowerCase()
    return host === "127.0.0.1" || host === "localhost" || host === "[::1]" || host === "::1"
  } catch {
    return false
  }
}

const extractModelNamesFromPayload = (runtimeKind: string, json: unknown): Array<string> => {
  const names: Array<string> = []
  const seen = new Set<string>()
  const pushName = (raw: unknown): void => {
    const clean = String(raw ?? "").trim()
    if (clean.length === 0 || clean.length > 120 || seen.has(clean)) return
    seen.add(clean)
    names.push(clean)
  }
  if (isObj(json)) {
    if (Array.isArray(json["models"])) {
      for (const m of json["models"]) {
        if (typeof m === "string") pushName(m)
        else if (isObj(m)) pushName(m["name"] || m["model"] || m["id"])
      }
    }
    if (Array.isArray(json["data"])) {
      for (const m of json["data"]) {
        if (typeof m === "string") pushName(m)
        else if (isObj(m)) pushName(m["id"] || m["name"] || m["model"])
      }
    }
  }
  if (runtimeKind === "inkling" || runtimeKind === "ollama") {
    names.sort((a, b) => {
      const aInk = /inkling/i.test(a) ? 0 : 1
      const bInk = /inkling/i.test(b) ? 0 : 1
      return aInk - bInk
    })
  }
  return names.slice(0, 24)
}

export interface LocalModelEndpointInput {
  readonly runtimeKind?: string | undefined
  readonly baseUrl?: string | undefined
  readonly probePath?: string | undefined
}

export interface ProbeLocalOpenWeightModelsOptions {
  readonly fetchImpl?: typeof fetch | undefined
  readonly timeoutMs?: number | undefined
  readonly gpuLabel?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly ollamaBaseUrl?: string | undefined
  readonly inklingBaseUrl?: string | undefined
  readonly mlxBaseUrl?: string | undefined
  readonly vllmBaseUrl?: string | undefined
  readonly llamaCppBaseUrl?: string | undefined
  readonly endpoints?: ReadonlyArray<LocalModelEndpointInput> | undefined
}

export interface ProbedLocalRuntime {
  readonly runtimeKind: string
  readonly baseUrl: string
  readonly models: ReadonlyArray<string>
  readonly gpuLabel: string
  readonly available: boolean
  readonly latencyMs?: number | undefined
  readonly checkedAtMs: number
}

export interface ProbeLocalOpenWeightModelsResult {
  readonly gpuLabel: string
  readonly runtimes: ReadonlyArray<ProbedLocalRuntime>
  readonly availableCount: number
  readonly capabilityTags: ReadonlyArray<string>
}

export const probeLocalOpenWeightModels = async (
  opts: ProbeLocalOpenWeightModelsOptions = {}
): Promise<ProbeLocalOpenWeightModelsResult> => {
  const fetchImpl = typeof opts.fetchImpl === "function" ? opts.fetchImpl : fetch
  const timeoutMs = Math.max(100, Math.min(5_000, Number(opts.timeoutMs) || 800))
  const gpu = probeHostGpu()
  const gpuLabel =
    typeof opts.gpuLabel === "string" && opts.gpuLabel.trim().length > 0
      ? opts.gpuLabel.trim().slice(0, 80)
      : formatHostGpuLabel(gpu)

  const env = opts.env ?? BRIDGE_HOST_ENV
  const defaultEndpoints = [
    {
      runtimeKind: "ollama",
      baseUrl: String(
        opts.ollamaBaseUrl || env["OA_OLLAMA_BASE_URL"] || "http://127.0.0.1:11434"
      ).replace(/\/+$/, ""),
      probePath: "/api/tags"
    },
    {
      runtimeKind: "inkling",
      baseUrl: String(
        opts.inklingBaseUrl || env["OA_INKLING_BASE_URL"] || "http://127.0.0.1:8080"
      ).replace(/\/+$/, ""),
      probePath: "/v1/models"
    },
    {
      runtimeKind: "mlx",
      baseUrl: String(
        opts.mlxBaseUrl || env["OA_MLX_BASE_URL"] || "http://127.0.0.1:1234"
      ).replace(/\/+$/, ""),
      probePath: "/v1/models"
    },
    {
      runtimeKind: "vllm",
      baseUrl: String(
        opts.vllmBaseUrl || env["OA_VLLM_BASE_URL"] || "http://127.0.0.1:8000"
      ).replace(/\/+$/, ""),
      probePath: "/v1/models"
    },
    {
      runtimeKind: "llama_cpp",
      baseUrl: String(
        opts.llamaCppBaseUrl || env["OA_LLAMA_CPP_BASE_URL"] || "http://127.0.0.1:8081"
      ).replace(/\/+$/, ""),
      probePath: "/v1/models"
    }
  ]

  const endpoints =
    Array.isArray(opts.endpoints) && opts.endpoints.length > 0
      ? opts.endpoints.map((e) => ({
          runtimeKind: String(e.runtimeKind || "ollama"),
          baseUrl: String(e.baseUrl || "").replace(/\/+$/, ""),
          probePath: String(
            e.probePath || (e.runtimeKind === "ollama" ? "/api/tags" : "/v1/models")
          )
        }))
      : defaultEndpoints

  const runtimes: Array<ProbedLocalRuntime> = await Promise.all(
    endpoints.map(async (ep): Promise<ProbedLocalRuntime> => {
      const checkedAtMs = Date.now()
      if (!isLoopbackLocalUrl(ep.baseUrl)) {
        return {
          runtimeKind: ep.runtimeKind,
          baseUrl: ep.baseUrl,
          models: [],
          gpuLabel,
          available: false,
          checkedAtMs
        }
      }
      const started = Date.now()
      try {
        const res = await fetchImpl(`${ep.baseUrl}${ep.probePath}`, {
          method: "GET",
          headers: { accept: "application/json" },
          signal: AbortSignal.timeout(timeoutMs)
        })
        const latencyMs = Math.max(0, Date.now() - started)
        if (!res.ok) {
          return {
            runtimeKind: ep.runtimeKind,
            baseUrl: ep.baseUrl,
            models: [],
            gpuLabel,
            available: false,
            latencyMs,
            checkedAtMs
          }
        }
        const json: unknown = await res.json().catch((err) => {
          recordNonFatalError("desktop-host-bridge/env", err, "probeLocalOpenWeightModels-json")
          return null
        })
        const models = extractModelNamesFromPayload(ep.runtimeKind, json)
        return {
          runtimeKind: ep.runtimeKind,
          baseUrl: ep.baseUrl,
          models,
          gpuLabel,
          available: models.length > 0,
          latencyMs,
          checkedAtMs
        }
      } catch {
        return {
          runtimeKind: ep.runtimeKind,
          baseUrl: ep.baseUrl,
          models: [],
          gpuLabel,
          available: false,
          checkedAtMs
        }
      }
    })
  )

  const capabilityTags: Array<string> = []
  for (const rt of runtimes) {
    if (!rt.available || rt.models.length === 0) continue
    const modelsCsv = rt.models
      .slice(0, 8)
      .map((m) => sanitizeCapField(m, 48).replace(/,/g, ""))
      .filter(Boolean)
      .join(",")
    if (!modelsCsv) continue
    capabilityTags.push(
      `${LOCAL_LLM_CAPABILITY_PREFIX}${rt.runtimeKind}|${sanitizeCapField(rt.baseUrl, 96)}|${sanitizeCapField(rt.gpuLabel, 48)}|${modelsCsv}`
    )
  }

  return {
    gpuLabel,
    runtimes,
    availableCount: runtimes.filter((r) => r.available).length,
    capabilityTags
  }
}

export interface HostTelemetryCollectorOptions {
  readonly allowChatHistory?: boolean | undefined
  readonly hostId?: string | undefined
  readonly hostLabel?: string | undefined
  readonly localModelCapabilityTags?: ReadonlyArray<string> | undefined
  readonly localModelProbeOpts?: ProbeLocalOpenWeightModelsOptions | undefined
}

export interface HostTelemetryCollector {
  (activeRuns?: number): Array<string>
  refreshLocalModels: (
    probeOpts?: ProbeLocalOpenWeightModelsOptions
  ) => Promise<ProbeLocalOpenWeightModelsResult>
}

export const createHostTelemetryCollector = (
  realRoots: ReadonlyArray<string>,
  maxRuns: number,
  collectorOpts: HostTelemetryCollectorOptions = {}
): HostTelemetryCollector => {
  const safeMaxRuns = Math.max(1, Math.min(16, Number(maxRuns) || computeDefaultMaxRuns()))
  const allowChatHistory = Boolean(collectorOpts.allowChatHistory)
  let cachedAtMs = 0
  let cachedTools: Array<string> = []
  let cachedRepos: Array<DiscoveredLocalRepo> = []
  let cachedCliCaps: ReadonlyArray<string> = []
  let cachedLocalModelCaps: Array<string> = Array.isArray(collectorOpts.localModelCapabilityTags)
    ? [...collectorOpts.localModelCapabilityTags]
    : []

  const collectFn = (activeRuns = 0): Array<string> => {
    const now = Date.now()
    const gpu = probeHostGpu()
    if (now - cachedAtMs > STATIC_TELEMETRY_TTL_MS || cachedAtMs === 0) {
      cachedTools = probeInstalledTools(Boolean(gpu?.hasCuda))
      cachedRepos = discoverLocalRepos(realRoots)
      cachedCliCaps = probeLocalProviderClis({
        hostId: collectorOpts.hostId,
        hostLabel: collectorOpts.hostLabel
      }).capabilityTags
      cachedAtMs = now
    }

    const cpus = Math.max(1, os.cpus()?.length || 1)
    const load1m = Number((os.loadavg?.()[0] ?? 0).toFixed(1))
    const memTotalGb = Number((os.totalmem() / 1024 ** 3).toFixed(1))
    const memFreeGb = Number((os.freemem() / 1024 ** 3).toFixed(1))
    const safeActive = Math.max(0, Math.floor(Number(activeRuns) || 0))
    const tmuxPanes = probeTmuxPanes()

    const caps = [
      "terminal",
      DESKTOP_WORKTREE_CAPABILITY,
      DESKTOP_WORKSPACE_CAPABILITY,
      DESKTOP_HANDOFF_CAPABILITY,
      DESKTOP_WORKSPACE_WRITE_CAPABILITY,
      DESKTOP_WORKSPACE_GIT_CAPABILITY,
      DESKTOP_WORKSPACE_CHECKPOINT_CAPABILITY,
      DESKTOP_PREVIEW_CAPABILITY,
      DESKTOP_PROVIDER_TURN_CAPABILITY,
      DESKTOP_ACP_RUNTIME_CAPABILITY,
      ...(allowChatHistory ? [DESKTOP_CHATS_CAPABILITY, DESKTOP_CONSULT_READ_CAPABILITY] : []),
      `sys:v1:cpus=${cpus},load1m=${load1m.toFixed(1)},memFreeGb=${memFreeGb.toFixed(1)},memTotalGb=${memTotalGb.toFixed(1)},activeRuns=${safeActive},maxRuns=${safeMaxRuns}`
    ]
    if (gpu && gpu.name) {
      const vram = gpu.vramGb !== undefined ? String(gpu.vramGb) : ""
      const util = gpu.utilPct !== undefined ? String(gpu.utilPct) : ""
      caps.push(`gpu:${gpu.name}|${vram}|${util}`)
    }
    for (const tool of cachedTools) {
      caps.push(`tool:${tool}`)
    }
    for (const repo of cachedRepos) {
      caps.push(`repo:${repo.slug}=${repo.path}`)
    }
    for (const pane of tmuxPanes) {
      caps.push(`tmux:${pane.target}|${pane.command}|${pane.cwd}|${pane.active ? "1" : "0"}`)
    }
    for (const cliTag of cachedCliCaps) {
      caps.push(cliTag)
    }
    for (const localLlmTag of cachedLocalModelCaps) {
      caps.push(localLlmTag)
    }
    return caps
  }

  const refreshLocalModels = async (
    probeOpts: ProbeLocalOpenWeightModelsOptions = {}
  ): Promise<ProbeLocalOpenWeightModelsResult> => {
    try {
      const discovered = await probeLocalOpenWeightModels({
        ...(collectorOpts.localModelProbeOpts ?? {}),
        ...probeOpts
      })
      cachedLocalModelCaps = [...discovered.capabilityTags]
      return discovered
    } catch {
      return {
        gpuLabel: formatHostGpuLabel(probeHostGpu()),
        runtimes: [],
        availableCount: 0,
        capabilityTags: []
      }
    }
  }

  return Object.assign(collectFn, { refreshLocalModels })
}

export const isRealPathAllowed = (
  candidate: string,
  realRoots: ReadonlyArray<string>
): { readonly ok: boolean; readonly realTarget: string } => {
  try {
    const realTarget = fs.realpathSync(path.resolve(candidate))
    for (const root of realRoots) {
      if (realTarget === root || realTarget.startsWith(`${root}${path.sep}`)) {
        return { ok: true, realTarget }
      }
    }
    return { ok: false, realTarget }
  } catch {
    return { ok: false, realTarget: "" }
  }
}
