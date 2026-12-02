#!/usr/bin/env node
/**
 * Firm reason: 6 (Desktop-to-Cloud outbound host bridge daemon for NIP-HOST + NIP-REACH + NIP-TERM, #14152).
 *
 * Connects this computer outbound over HTTPS/WSS to OpenAgents so Cloud Sandbox
 * agents (`oa-worker` via `oa-desktop`) can run scoped commands inside admitted
 * NIP-WS workspace roots with audit logging and instant revocation.
 *
 * Transport modes:
 *   1. Reactive Convex WebSocket (default when `/api/auth/sync-token` returns `convexUrl`
 *      and `convex/browser` is installed, unless `--http-only` is passed):
 *        - Exchanges `--token` / session cookie at `POST ${origin}/api/auth/sync-token`
 *          for a short-lived Option A1 RS256 JWT (auto-refreshed before expiry)
 *        - Registers via `desktop:registerHost` + issues grant via `desktop:issueGrant`
 *        - Sends periodic heartbeats via `desktop:heartbeatHost`
 *        - Subscribes reactively to `desktop:pendingForHost` (zero 15s HTTP long-polling)
 *        - Claims via `desktop:claimExec`, executes within admitted NIP-WS roots, and
 *          finishes via `desktop:completeExec` (offloading >256 KiB output to File Storage)
 *   2. HTTP Long-Poll Fallback (automatic when `convexUrl` or `convex/browser` is unavailable,
 *      or forced via `--http-only`):
 *        - Uses `/api/desktop/hosts/register`, `/grants`, `/poll`, `/results/:id`, `/revoke`
 *
 * Usage:
 *   node scripts/desktop-host-bridge.mjs \
 *     --origin https://openagents.com \
 *     --token "$OA_DESKTOP_TOKEN" \
 *     --workspace "$HOME/work/openagents" \
 *     --workspace "$HOME/work/openagents.com"
 *
 * Environment fallbacks:
 *   OA_DESKTOP_ORIGIN     (default https://openagents.com)
 *   OA_DESKTOP_TOKEN      (signed Bearer token from POST /api/desktop/token)
 *   OA_DESKTOP_COOKIE     (optional session cookie header for sync-token exchange)
 *   OA_DESKTOP_WORKSPACES (comma-separated absolute workspace roots)
 *   OA_DESKTOP_HOST_ID    (optional stable host ID; defaults to ~/.openagents/desktop-bridge/host-id)
 *   OA_DESKTOP_LABEL      (optional display label; defaults to os.hostname())
 *   OA_DESKTOP_HTTP_ONLY  (set to "1" to disable Convex reactive WebSocket mode)
 *   OA_CONVEX_URL         (optional Convex URL override)
 *   OA_ALLOW_CHAT_HISTORY (set to "1" or pass --allow-chat-history to opt into read-only local chat history)
 */
import { execFile, execFileSync, spawn } from "node:child_process"
import { createHash, randomBytes, timingSafeEqual } from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { inflateRawSync } from "node:zlib"

export const MAX_OUTPUT_BYTES = 262_144 // 256 KiB inline cap (matches DESKTOP_STDOUT_INLINE_CAP_BYTES)
export const MAX_CONVEX_CAPTURE_BYTES = 8 * 1024 * 1024 // 8 MiB capture cap before Storage offload
export const DESKTOP_CHATS_COMMAND_PREFIX = "__oa_chats__ "
export const DESKTOP_CHATS_CAPABILITY = "chats_read"
export const DESKTOP_CHATS_REFUSAL_CODE = "chats_read_disabled"
export const DESKTOP_CHATS_DISABLED_ERROR =
  "Desktop chat history reading is disabled on this host. Restart desktop-host-bridge.mjs with --allow-chat-history (or OA_ALLOW_CHAT_HISTORY=1) to opt in."
export const DESKTOP_WORKTREE_COMMAND_PREFIX = "__oa_worktree__ "
export const DESKTOP_WORKTREE_CAPABILITY = "worktree_iso"
export const DESKTOP_WORKSPACE_COMMAND_PREFIX = "__oa_workspace__ "
export const DESKTOP_WORKSPACE_CAPABILITY = "workspace_read"
export const DESKTOP_HANDOFF_COMMAND_PREFIX = "__oa_handoff__ "
export const DESKTOP_HANDOFF_CAPABILITY = "git_handoff"
export const DESKTOP_PTY_COMMAND_PREFIX = "__oa_pty__ "
export const DESKTOP_PTY_CAPABILITY = "pty_terminal"
export const DESKTOP_WORKSPACE_WRITE_CAPABILITY = "workspace_write"
export const DESKTOP_WORKSPACE_GIT_CAPABILITY = "workspace_git"
export const DESKTOP_WORKSPACE_CHECKPOINT_CAPABILITY = "workspace_checkpoints"
export const DESKTOP_PREVIEW_COMMAND_PREFIX = "__oa_preview__ "
export const DESKTOP_PREVIEW_CAPABILITY = "preview_tunnel"
// Tracks ephemeral loopback ports opened by this bridge (e.g. local provider proxy) so preview SSRF guard blocks them
const activeDesktopBridgePorts = new Set()
export const DESKTOP_PROVIDER_TURN_COMMAND_PREFIX = "__oa_provider_turn__ "
export const DESKTOP_PROVIDER_TURN_CAPABILITY = "provider_turn"
export const DESKTOP_ACP_RUNTIME_COMMAND_PREFIX = "__oa_acp_runtime__ "
export const DESKTOP_ACP_RUNTIME_CAPABILITY = "acp_runtimes"
const WORKTREE_DEFAULT_BASE_REF = "main"
const WORKTREE_GIT_TIMEOUT_MS = 60_000
const WORKTREE_FETCH_TIMEOUT_MS = 20_000
const INLINE_PREVIEW_BYTES = 4096
const DEFAULT_POLL_WAIT_MS = 15_000
const DEFAULT_HEARTBEAT_MS = 30_000
const DEFAULT_GRANT_TTL_SEC = 7 * 24 * 60 * 60
const SYNC_TOKEN_REFRESH_LEEWAY_MS = 60_000
const STATIC_TELEMETRY_TTL_MS = 5 * 60_000

const computeDefaultMaxRuns = () => {
  const cpus = Math.max(1, os.cpus()?.length || 4)
  return Math.max(2, Math.min(4, Math.floor(cpus / 4) || 2))
}

const utf8ByteLength = (str) => Buffer.byteLength(String(str || ""), "utf8")

const sliceUtf8Bytes = (str, maxBytes) => {
  const input = String(str || "")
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

// ---- Hoisted Child-Process Env Secret Scrubber & Secret Redaction (#28) ----
// Declared above all subprocess helpers (`probeHostGpu`, `probeTmuxPanes`, `execGit`,
// `wsGitEnv`, `executeDesktopProviderTurnCommand`, `runBoundedCommand`) to eliminate TDZ hazards.

export const DESKTOP_SENSITIVE_ENV_KEYS = [
  "OA_SANDBOX_BRIDGE_TOKEN",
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

export const buildSanitizedDesktopChildEnv = (
  parentEnv = process.env,
  overrides = undefined,
  opts = undefined
) => {
  const allowed = new Set((opts?.allowEnvKeys || []).map((k) => String(k).toUpperCase()))
  const out = {}
  for (const [k, v] of Object.entries(parentEnv || {})) {
    if (v === undefined) continue
    const upper = k.toUpperCase()
    if (opts?.stripGoogleAppCredentials === true && upper === "GOOGLE_APPLICATION_CREDENTIALS") {
      continue
    }
    if (!allowed.has(upper) && (DESKTOP_SENSITIVE_ENV_SET.has(upper) || DESKTOP_SENSITIVE_ENV_PATTERN.test(k))) {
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

export const redactDesktopSecrets = (input) => {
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
    /(?<![A-Za-z0-9_])(?:sk-(?:live|proj|ant|or|test|svcacct)-|sk-[A-Za-z0-9]|sk_(?:live|test)_|AIza[0-9A-Za-z_-]{10,}|AKIA[0-9A-Z]{16}|github_pat_|gh[pousr]_|xox[baprs]-|nsec1|oa_(?:sess|lbp|ptk|gtw)_)[A-Za-z0-9._~+/=-]{6,}/gi,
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

export const parseArgs = (argv, env = process.env) => {
  const opts = {
    origin: (env.OA_DESKTOP_ORIGIN || "https://openagents.com").trim().replace(/\/+$/, ""),
    token: (env.OA_DESKTOP_TOKEN || "").trim(),
    cookie: (env.OA_DESKTOP_COOKIE || "").trim(),
    convexUrl: (env.OA_CONVEX_URL || env.CONVEX_URL || "").trim().replace(/\/+$/, ""),
    hostId: (env.OA_DESKTOP_HOST_ID || "").trim(),
    label: (env.OA_DESKTOP_LABEL || os.hostname()).trim(),
    workspaces: [],
    ttlSeconds: DEFAULT_GRANT_TTL_SEC,
    pollWaitMs: DEFAULT_POLL_WAIT_MS,
    heartbeatMs: DEFAULT_HEARTBEAT_MS,
    maxRuns:
      Math.max(1, Math.min(16, Number(env.OA_DESKTOP_MAX_RUNS) || computeDefaultMaxRuns())),
    stateFile: "",
    once: false,
    httpOnly: env.OA_DESKTOP_HTTP_ONLY === "1" || env.OA_DESKTOP_HTTP_ONLY === "true",
    allowChatHistory:
      env.OA_ALLOW_CHAT_HISTORY === "1" || env.OA_ALLOW_CHAT_HISTORY === "true"
  }
  if (env.OA_DESKTOP_WORKSPACES) {
    for (const part of env.OA_DESKTOP_WORKSPACES.split(",")) {
      if (part.trim()) opts.workspaces.push(part.trim())
    }
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if ((a === "--origin" || a === "-o") && i + 1 < argv.length) {
      opts.origin = argv[++i].trim().replace(/\/+$/, "")
    } else if ((a === "--token" || a === "-t") && i + 1 < argv.length) {
      opts.token = argv[++i].trim()
    } else if (a === "--cookie" && i + 1 < argv.length) {
      opts.cookie = argv[++i].trim()
    } else if (a === "--convex-url" && i + 1 < argv.length) {
      opts.convexUrl = argv[++i].trim().replace(/\/+$/, "")
    } else if ((a === "--workspace" || a === "-w") && i + 1 < argv.length) {
      for (const part of argv[++i].split(",")) {
        if (part.trim()) opts.workspaces.push(part.trim())
      }
    } else if (a === "--host-id" && i + 1 < argv.length) {
      opts.hostId = argv[++i].trim()
    } else if (a === "--label" && i + 1 < argv.length) {
      opts.label = argv[++i].trim()
    } else if (a === "--ttl" && i + 1 < argv.length) {
      opts.ttlSeconds = Number(argv[++i]) || DEFAULT_GRANT_TTL_SEC
    } else if (a === "--poll-ms" && i + 1 < argv.length) {
      opts.pollWaitMs = Math.max(500, Math.min(20_000, Number(argv[++i]) || DEFAULT_POLL_WAIT_MS))
    } else if (a === "--heartbeat-ms" && i + 1 < argv.length) {
      opts.heartbeatMs = Math.max(5_000, Math.min(60_000, Number(argv[++i]) || DEFAULT_HEARTBEAT_MS))
    } else if (a === "--max-runs" && i + 1 < argv.length) {
      opts.maxRuns = Math.max(1, Math.min(16, Number(argv[++i]) || computeDefaultMaxRuns()))
    } else if (a === "--state-file" && i + 1 < argv.length) {
      opts.stateFile = argv[++i].trim()
    } else if (a === "--once") {
      opts.once = true
    } else if (a === "--http-only") {
      opts.httpOnly = true
    } else if (a === "--allow-chat-history") {
      opts.allowChatHistory = true
    } else if (a === "-h" || a === "--help") {
      console.log(
        "Usage: node scripts/desktop-host-bridge.mjs --origin URL --token TOKEN --workspace DIR [--workspace DIR2] [--label NAME] [--state-file PATH] [--http-only] [--allow-chat-history]"
      )
      process.exit(0)
    }
  }
  if (opts.workspaces.length === 0) {
    opts.workspaces.push(process.cwd())
  }
  return opts
}

const resolveHostId = (explicit) => {
  if (explicit) return explicit
  const home = os.homedir()
  const coderKeyPath = path.join(home, ".openagents", "coder", "host", "key")
  try {
    const keyHex = fs.readFileSync(coderKeyPath, "utf8").trim()
    if (/^[0-9a-f]{64}$/i.test(keyHex)) {
      // Derive a stable public host identifier without ever transmitting the secret key.
      return createHash("sha256").update(`openagents.desktop.host.v1:${keyHex}`).digest("hex")
    }
  } catch {
    // fall through to dedicated desktop-bridge host-id
  }
  const bridgeDir = path.join(home, ".openagents", "desktop-bridge")
  const idPath = path.join(bridgeDir, "host-id")
  try {
    const existing = fs.readFileSync(idPath, "utf8").trim()
    if (/^[a-zA-Z0-9._-]{6,128}$/.test(existing)) return existing
  } catch {
    // create fresh stable host ID
  }
  fs.mkdirSync(bridgeDir, { recursive: true, mode: 0o700 })
  const fresh = randomBytes(32).toString("hex")
  fs.writeFileSync(idPath, `${fresh}\n`, { mode: 0o600 })
  return fresh
}

const resolveRealWorkspaces = (inputs) => {
  const seen = new Set()
  const out = []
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

const parseGitHubSlugFromGitConfig = (gitConfigPath) => {
  try {
    const raw = fs.readFileSync(gitConfigPath, "utf8")
    // Match `url = https://github.com/Owner/Repo.git` or `git@github.com:Owner/Repo.git`
    const m = raw.match(/^\s*url\s*=\s*(?:https?:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\s*$/m)
    if (m && m[1]) {
      return m[1].trim().toLowerCase()
    }
  } catch {
    // unreadable or missing git config
  }
  return null
}

/**
 * Discovers GitHub repositories strictly inside the admitted NIP-WS workspace roots
 * (depth 0 and immediate child directories only — never walks outside admitted roots).
 */
export const discoverLocalRepos = (realRoots, maxRepos = 12) => {
  const found = []
  const seen = new Set()
  const addRepo = (dirPath) => {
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
    } catch {
      // ignore unreadable workspace root
    }
  }
  return found
}

const probeHostGpu = () => {
  if (process.platform === "linux") {
    try {
      const out = execFileSync(
        "nvidia-smi",
        ["--query-gpu=name,memory.total,utilization.gpu", "--format=csv,noheader,nounits"],
        {
          encoding: "utf8",
          timeout: 1500,
          stdio: ["ignore", "pipe", "ignore"],
          env: buildSanitizedDesktopChildEnv(process.env)
        }
      ).trim()
      const firstLine = out.split("\n")[0]?.trim() || ""
      if (firstLine) {
        const parts = firstLine.split(",").map((p) => p.trim())
        const name = (parts[0] || "").replace(/[\r\n|]+/g, " ").trim().slice(0, 80)
        const vramMib = Number(parts[1])
        const utilPct = Number(parts[2])
        if (name) {
          const vramGb = Number.isFinite(vramMib) && vramMib > 0 ? Math.round(vramMib / 1024) : undefined
          const util = Number.isFinite(utilPct) && utilPct >= 0 ? Math.round(utilPct) : undefined
          return { name, vramGb, utilPct: util, hasCuda: true }
        }
      }
    } catch {
      // no NVIDIA GPU or nvidia-smi unavailable
    }
    return null
  }
  if (process.platform === "darwin" && process.arch === "arm64") {
    const totalGb = Math.round(os.totalmem() / (1024 ** 3))
    return { name: "Apple Silicon Metal", vramGb: totalGb > 0 ? totalGb : undefined, utilPct: undefined, hasCuda: false }
  }
  return null
}

const commandExistsOnPath = (cmd) => {
  const pathEnv = process.env.PATH || ""
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue
    try {
      fs.accessSync(path.join(dir, cmd), fs.constants.X_OK)
      return true
    } catch {
      // not here
    }
  }
  return false
}

const probeInstalledTools = (hasCuda) => {
  const tools = ["node"]
  if (commandExistsOnPath("git")) tools.push("git")
  if (hasCuda) tools.push("cuda")
  if (process.platform === "darwin") {
    if (fs.existsSync("/Applications/Xcode.app") || commandExistsOnPath("xcodebuild")) {
      tools.push("xcode")
    }
    if (commandExistsOnPath("swift")) tools.push("swift")
  }
  const home = os.homedir()
  if (
    fs.existsSync(path.join(home, ".openagents", "bin", "oa-worker")) ||
    fs.existsSync("/Applications/OpenAgents.app/Contents/Resources/oa-worker")
  ) {
    tools.push("oa-worker")
  }
  if (
    commandExistsOnPath("coax") ||
    fs.existsSync(path.join(home, "work", "openagents", "coax", "bin", "coax")) ||
    fs.existsSync(path.join(home, "openagents", "coax", "bin", "coax"))
  ) {
    tools.push("coax")
  }
  const discoveredClis = probeLocalProviderClis({ homeDir: home })
  for (const cliTool of discoveredClis.installedTools) {
    if (!tools.includes(cliTool)) tools.push(cliTool)
  }
  return tools
}

const sanitizeCapField = (raw, maxLen = 72) =>
  String(raw || "").replace(/[\r\n|]+/g, " ").trim().slice(0, maxLen)

const probeTmuxPanes = () => {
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
        env: buildSanitizedDesktopChildEnv(process.env)
      }
    )
    const panes = []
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

const formatHostGpuLabel = (gpu) => {
  if (gpu && gpu.name) {
    return gpu.vramGb !== undefined ? `${gpu.name} (${gpu.vramGb}GB)` : gpu.name
  }
  if (process.platform === "darwin" && process.arch === "arm64") {
    const totalGb = Math.round(os.totalmem() / (1024 ** 3))
    return totalGb > 0 ? `Apple Silicon Metal (${totalGb}GB)` : "Apple Silicon Metal"
  }
  return "CPU"
}

const isLoopbackLocalUrl = (rawUrl) => {
  try {
    const parsed = new URL(String(rawUrl || "").trim())
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false
    const host = parsed.hostname.toLowerCase()
    return host === "127.0.0.1" || host === "localhost" || host === "[::1]" || host === "::1"
  } catch {
    return false
  }
}

const extractModelNamesFromPayload = (runtimeKind, json) => {
  const names = []
  const seen = new Set()
  const pushName = (raw) => {
    const clean = String(raw || "").trim()
    if (clean.length === 0 || clean.length > 120 || seen.has(clean)) return
    seen.add(clean)
    names.push(clean)
  }
  if (json && typeof json === "object") {
    if (Array.isArray(json.models)) {
      for (const m of json.models) {
        if (typeof m === "string") pushName(m)
        else if (m && typeof m === "object") pushName(m.name || m.model || m.id)
      }
    }
    if (Array.isArray(json.data)) {
      for (const m of json.data) {
        if (typeof m === "string") pushName(m)
        else if (m && typeof m === "object") pushName(m.id || m.name || m.model)
      }
    }
  }
  // Keep Inkling models prioritized when discovered on OpenAI-compat / Ollama endpoints.
  if (runtimeKind === "inkling" || runtimeKind === "ollama") {
    names.sort((a, b) => {
      const aInk = /inkling/i.test(a) ? 0 : 1
      const bInk = /inkling/i.test(b) ? 0 : 1
      return aInk - bInk
    })
  }
  return names.slice(0, 24)
}

/**
 * Passive local open-weight model & GPU discovery (ADE-6 / #54).
 * Checks loopback-only Ollama (`/api/tags`) and Inkling / MLX / vLLM / llama.cpp (`/v1/models`)
 * endpoints without ever mutating host state or leaking outbound network traffic.
 */
export const probeLocalOpenWeightModels = async (opts = {}) => {
  const fetchImpl = typeof opts.fetchImpl === "function" ? opts.fetchImpl : fetch
  const timeoutMs = Math.max(100, Math.min(5_000, Number(opts.timeoutMs) || 800))
  const gpu = probeHostGpu()
  const gpuLabel =
    typeof opts.gpuLabel === "string" && opts.gpuLabel.trim().length > 0
      ? opts.gpuLabel.trim().slice(0, 80)
      : formatHostGpuLabel(gpu)

  const env = opts.env || process.env
  const defaultEndpoints = [
    {
      runtimeKind: "ollama",
      baseUrl: String(opts.ollamaBaseUrl || env.OA_OLLAMA_BASE_URL || "http://127.0.0.1:11434").replace(/\/+$/, ""),
      probePath: "/api/tags"
    },
    {
      runtimeKind: "inkling",
      baseUrl: String(opts.inklingBaseUrl || env.OA_INKLING_BASE_URL || "http://127.0.0.1:8080").replace(/\/+$/, ""),
      probePath: "/v1/models"
    },
    {
      runtimeKind: "mlx",
      baseUrl: String(opts.mlxBaseUrl || env.OA_MLX_BASE_URL || "http://127.0.0.1:1234").replace(/\/+$/, ""),
      probePath: "/v1/models"
    },
    {
      runtimeKind: "vllm",
      baseUrl: String(opts.vllmBaseUrl || env.OA_VLLM_BASE_URL || "http://127.0.0.1:8000").replace(/\/+$/, ""),
      probePath: "/v1/models"
    },
    {
      runtimeKind: "llama_cpp",
      baseUrl: String(opts.llamaCppBaseUrl || env.OA_LLAMA_CPP_BASE_URL || "http://127.0.0.1:8081").replace(/\/+$/, ""),
      probePath: "/v1/models"
    }
  ]

  const endpoints =
    Array.isArray(opts.endpoints) && opts.endpoints.length > 0
      ? opts.endpoints.map((e) => ({
          runtimeKind: String(e.runtimeKind || "ollama"),
          baseUrl: String(e.baseUrl || "").replace(/\/+$/, ""),
          probePath: String(e.probePath || (e.runtimeKind === "ollama" ? "/api/tags" : "/v1/models"))
        }))
      : defaultEndpoints

  const runtimes = await Promise.all(
    endpoints.map(async (ep) => {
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
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      timer.unref?.()
      const started = Date.now()
      try {
        const res = await fetchImpl(`${ep.baseUrl}${ep.probePath}`, {
          method: "GET",
          headers: { accept: "application/json" },
          signal: controller.signal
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
        const json = await res.json().catch(() => null)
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
      } finally {
        clearTimeout(timer)
      }
    })
  )

  const capabilityTags = []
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

/**
 * Builds structured NIP-HOST `capabilities` tags containing live spare capacity,
 * CPU/RAM/load, GPU, installed tools, locally checked-out GitHub repos (#14169),
 * live tmux panes (#14180), passive local open-weight models (#54), and opt-in `chats_read`.
 */
export const createHostTelemetryCollector = (realRoots, maxRuns, collectorOpts = {}) => {
  const safeMaxRuns = Math.max(1, Math.min(16, Number(maxRuns) || computeDefaultMaxRuns()))
  const allowChatHistory = Boolean(collectorOpts?.allowChatHistory)
  let cachedAtMs = 0
  let cachedTools = []
  let cachedRepos = []
  let cachedCliCaps = []
  let cachedLocalModelCaps = Array.isArray(collectorOpts?.localModelCapabilityTags)
    ? [...collectorOpts.localModelCapabilityTags]
    : []

  const collect = (activeRuns = 0) => {
    const now = Date.now()
    const gpu = probeHostGpu()
    if (now - cachedAtMs > STATIC_TELEMETRY_TTL_MS || cachedAtMs === 0) {
      cachedTools = probeInstalledTools(Boolean(gpu?.hasCuda))
      cachedRepos = discoverLocalRepos(realRoots)
      cachedCliCaps = probeLocalProviderClis({
        hostId: collectorOpts?.hostId,
        hostLabel: collectorOpts?.hostLabel
      }).capabilityTags
      cachedAtMs = now
    }

    const cpus = Math.max(1, os.cpus()?.length || 1)
    const load1m = Number((os.loadavg?.()[0] ?? 0).toFixed(1))
    const memTotalGb = Number((os.totalmem() / (1024 ** 3)).toFixed(1))
    const memFreeGb = Number((os.freemem() / (1024 ** 3)).toFixed(1))
    const safeActive = Math.max(0, Math.floor(Number(activeRuns) || 0))
    const tmuxPanes = probeTmuxPanes()

    const caps = [
      "terminal",
      DESKTOP_WORKTREE_CAPABILITY,
      DESKTOP_WORKSPACE_CAPABILITY,
      DESKTOP_HANDOFF_CAPABILITY,
      DESKTOP_PTY_CAPABILITY,
      DESKTOP_WORKSPACE_WRITE_CAPABILITY,
      DESKTOP_WORKSPACE_GIT_CAPABILITY,
      DESKTOP_WORKSPACE_CHECKPOINT_CAPABILITY,
      DESKTOP_PREVIEW_CAPABILITY,
      DESKTOP_PROVIDER_TURN_CAPABILITY,
      DESKTOP_ACP_RUNTIME_CAPABILITY,
      ...(allowChatHistory ? [DESKTOP_CHATS_CAPABILITY] : []),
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

  collect.refreshLocalModels = async (probeOpts = {}) => {
    try {
      const discovered = await probeLocalOpenWeightModels({
        ...(collectorOpts?.localModelProbeOpts || {}),
        ...probeOpts
      })
      cachedLocalModelCaps = [...discovered.capabilityTags]
      return discovered
    } catch {
      return { gpuLabel: formatHostGpuLabel(probeHostGpu()), runtimes: [], availableCount: 0, capabilityTags: [] }
    }
  }

  return collect
}

export const isRealPathAllowed = (candidate, realRoots) => {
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

// ---- Opt-in, read-only, in-process Desktop Chat History reader (mirrors src/shared/desktop-chat-history.ts) ----

const CHATS_DEFAULT_LIMIT = 15
const CHATS_MAX_LIMIT = 30
const CHATS_DEFAULT_TAIL = 24
const CHATS_MAX_TAIL = 100
const CHATS_DEFAULT_MAX_CHARS = 12_000
const CHATS_MAX_CHARS = 32_000
const CHATS_DEFAULT_MAX_SCAN_FILES = 150
const CHATS_MAX_MESSAGE_CHARS = 4_000
const CHATS_MAX_ARTIFACT_EXCERPT_CHARS = 500
const CHATS_MAX_PREVIEW_CHARS = 240
const CHATS_MAX_TITLE_CHARS = 120
const CHATS_MAX_READ_BYTES = 8 * 1024 * 1024
const CHATS_MAX_SCAN_FILE_BYTES = 1_536 * 1024
const AJR1_HEADER_BYTES = 57
const AJR1_TRAILER_BYTES = 32
const AJR1_MIN_RECORD_BYTES = AJR1_HEADER_BYTES + AJR1_TRAILER_BYTES
const ANTIGRAVITY_ID_RE = /^[a-zA-Z0-9_-]{4,80}$/
const OPENAGENTS_ID_RE = /^[a-zA-Z0-9._-]{3,120}$/

export const scrubChatSecrets = (input) => {
  if (typeof input !== "string" || input.length === 0) return ""
  let out = input
  out = out.replace(
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    "[REDACTED_PRIVATE_KEY]"
  )
  out = out.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[^\n]*/g, "[REDACTED_PRIVATE_KEY]")
  out = out.replace(
    /\b((?:x-goog-api-key|x-oa-[a-z0-9-]+|x-api-key)\s*[:=]\s*["']?)[^\s"',;}{]{6,}/gi,
    "$1[REDACTED_HEADER_SECRET]"
  )
  out = out.replace(
    /\b((?:OA_[A-Z0-9_]*(?:SECRET|TOKEN|KEY)|CONVEX_DEPLOY_KEY)\s*=\s*["']?)[^\s"'`,;}{]{4,}/g,
    "$1[REDACTED_ENV_SECRET]"
  )
  out = out.replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, "$1[REDACTED_TOKEN]")
  out = out.replace(
    /\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,})\b/g,
    "[REDACTED_GITHUB_TOKEN]"
  )
  out = out.replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, "[REDACTED_GOOGLE_KEY]")
  out = out.replace(
    /(?<![A-Za-z0-9])(?:sk-(?:proj|ant|live|test|svcacct|or)-[A-Za-z0-9._~+/=-]{8,}|sk-[A-Za-z0-9_-]{16,}|sk_(?:live|test)_[A-Za-z0-9._~+/=-]{6,}|oa_sess_[A-Za-z0-9._~+/=-]{6,}|nsec1[A-Za-z0-9]{6,})/gi,
    "[REDACTED_SECRET]"
  )
  out = out.replace(/\bAKIA[0-9A-Z]{16}\b/g, "[REDACTED_AWS_KEY]")
  out = out.replace(/\bxox[baprs]-[A-Za-z0-9-]{6,}\b/g, "[REDACTED_SLACK_TOKEN]")
  out = out.replace(
    /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    "[REDACTED_JWT]"
  )
  return out
}

// ---- Passive, Non-Interactive Local Provider CLI Discovery (#27 / WP-1.1) ----

const LOCAL_DISCOVERY_DEFAULT_MODELS = {
  anthropic: [
    { id: "claude-opus-5-5", label: "Claude Opus 5.5", supportsEffort: true, supportsPlan: true, supportsVision: true, contextWindow: 200_000 },
    { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", supportsEffort: true, supportsPlan: true, supportsVision: true, contextWindow: 200_000 },
    { id: "claude-haiku-5-5", label: "Claude Haiku 5.5", supportsEffort: false, supportsPlan: true, supportsVision: true, contextWindow: 200_000 }
  ],
  openai: [
    { id: "gpt-6.1-sol", label: "GPT-6.1 Sol", supportsEffort: true, supportsPlan: true, supportsVision: true, contextWindow: 272_000 },
    { id: "gpt-6-astra", label: "GPT-6 Astra", supportsEffort: true, supportsPlan: true, supportsVision: true, contextWindow: 272_000 },
    { id: "gpt-6-luna", label: "GPT-6 Luna", supportsEffort: true, supportsPlan: true, supportsVision: true, contextWindow: 272_000 }
  ],
  google: [
    { id: "gemini-4-neon", label: "Gemini 4 Neon", supportsEffort: true, supportsPlan: true, supportsVision: true, contextWindow: 1_000_000 },
    { id: "gemini-4-carbon", label: "Gemini 4 Carbon", supportsEffort: true, supportsPlan: true, supportsVision: true, contextWindow: 1_000_000 },
    { id: "gemini-4-argon", label: "Gemini 4 Argon", supportsEffort: true, supportsPlan: true, supportsVision: true, contextWindow: 1_000_000 }
  ]
}

const CODEX_PLAN_LABELS = {
  free: "Free",
  go: "Go",
  plus: "Plus",
  pro: "Pro",
  prolite: "Pro Lite",
  promax: "Pro Max",
  team: "Team",
  business: "Business",
  enterprise: "Enterprise",
  edu: "Edu"
}

const sanitizeDiscoverySlug = (raw, fallback = "default") => {
  const clean = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
  return clean.length > 0 ? clean : fallback
}

const MAX_DISCOVERY_JSON_BYTES = 2 * 1024 * 1024
const SAFE_DISCOVERY_MODEL_ID_RE = /^[a-zA-Z0-9._:/-]{1,96}$/
const SECRET_DISCOVERY_MODEL_ID_RE =
  /(?<![A-Za-z0-9])(?:sk-(?:proj-|ant-|live-|test-|svcacct-|or-)?[A-Za-z0-9_-]{8,}|sk_(?:live|test)_[A-Za-z0-9_-]{6,}|oa_sess_[A-Za-z0-9_-]{6,}|nsec1[A-Za-z0-9]{6,}|eyJ[A-Za-z0-9_-]{6,}|AIza[0-9A-Za-z_-]{10,}|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{10,}|github_pat_|xox[baprs]-|\bbearer\b)/i

const sanitizeDiscoveryText = (raw, maxLen = 120) =>
  scrubChatSecrets(String(raw || "").replace(/[\r\n\0]+/g, " ").trim()).slice(0, maxLen)

const sanitizeDiscoveredModel = (m) => {
  if (!m || typeof m !== "object") return null
  const rawId =
    typeof m.slug === "string"
      ? m.slug.replace(/[\r\n\0]+/g, " ").trim()
      : typeof m.id === "string"
        ? m.id.replace(/[\r\n\0]+/g, " ").trim()
        : ""
  if (!rawId) return null
  const scrubbedId = sanitizeDiscoveryText(rawId, 96)
  if (
    !scrubbedId ||
    scrubbedId !== rawId ||
    !SAFE_DISCOVERY_MODEL_ID_RE.test(scrubbedId) ||
    SECRET_DISCOVERY_MODEL_ID_RE.test(scrubbedId)
  ) {
    return null
  }
  const rawLabel =
    typeof m.display_name === "string" && m.display_name.trim()
      ? m.display_name.trim()
      : typeof m.label === "string" && m.label.trim()
        ? m.label.trim()
        : scrubbedId
  const scrubbedLabel = sanitizeDiscoveryText(rawLabel, 96)
  const cleanLabel =
    scrubbedLabel.length > 0 &&
    !scrubbedLabel.includes("[REDACTED") &&
    !SECRET_DISCOVERY_MODEL_ID_RE.test(scrubbedLabel)
      ? scrubbedLabel
      : scrubbedId
  const contextWindow =
    typeof m.context_window === "number" && Number.isFinite(m.context_window) && m.context_window > 0
      ? Math.floor(m.context_window)
      : typeof m.contextWindow === "number" && Number.isFinite(m.contextWindow) && m.contextWindow > 0
        ? Math.floor(m.contextWindow)
        : 272_000
  return {
    id: scrubbedId,
    label: cleanLabel,
    supportsEffort: typeof m.supportsEffort === "boolean" ? m.supportsEffort : true,
    supportsPlan: typeof m.supportsPlan === "boolean" ? m.supportsPlan : true,
    supportsVision: typeof m.supportsVision === "boolean" ? m.supportsVision : true,
    contextWindow
  }
}

const sanitizeDiscoveredModels = (list, fallback = [], maxCount = 16) => {
  if (!Array.isArray(list)) return [...fallback]
  const out = []
  const seen = new Set()
  for (const item of list) {
    const clean = sanitizeDiscoveredModel(item)
    if (!clean || seen.has(clean.id)) continue
    seen.add(clean.id)
    out.push(clean)
    if (out.length >= maxCount) break
  }
  return out.length > 0 ? out : [...fallback]
}

const safeReadJsonFile = (filePath, existsFn, readFileFn, statFn) => {
  try {
    if (!existsFn(filePath)) return null
    if (typeof statFn === "function") {
      const st = statFn(filePath)
      if (st && typeof st.isFile === "function" && !st.isFile()) return null
      if (st && typeof st.size === "number" && st.size > MAX_DISCOVERY_JSON_BYTES) return null
    }
    const raw = readFileFn(filePath, "utf8")
    if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_DISCOVERY_JSON_BYTES) return null
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

const extractSafeJwtProfileSummary = (rawJwt) => {
  if (typeof rawJwt !== "string") return null
  const parts = rawJwt.split(".")
  if (parts.length !== 3 || !parts[1]) return null
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"))
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null
    const email = typeof payload.email === "string" ? payload.email.trim() : ""
    const authClaim =
      payload["https://api.openai.com/auth"] && typeof payload["https://api.openai.com/auth"] === "object"
        ? payload["https://api.openai.com/auth"]
        : null
    const rawPlan =
      typeof authClaim?.chatgpt_plan_type === "string"
        ? authClaim.chatgpt_plan_type.trim().toLowerCase()
        : typeof payload.chatgpt_plan_type === "string"
          ? payload.chatgpt_plan_type.trim().toLowerCase()
          : ""
    const planLabel = rawPlan ? (CODEX_PLAN_LABELS[rawPlan] || rawPlan) : ""
    if (!email && !planLabel) return null
    return email && planLabel ? `${email} (${planLabel})` : (email || `ChatGPT ${planLabel}`)
  } catch {
    return null
  }
}

const splitDirList = (raw) =>
  String(raw || "")
    .split(/[,\n]/)
    .flatMap((part) => part.split(path.delimiter))
    .map((s) => s.trim())
    .filter((s) => s.length > 0)

/**
 * Strictly passive, non-interactive local CLI provider discovery (#27).
 *
 * Security invariants:
 *  - NEVER spawns `claude`, `codex`, `agy`, or `gemini` subprocesses.
 *  - NEVER reads macOS Keychain or system credential vaults.
 *  - NEVER reads, stores, or transmits any raw API keys, access tokens, refresh tokens, or JWTs.
 *  - Every discovered account is strictly tagged `authKind: "local_cli_discovered"` and
 *    `executionScope: "local_only"` (including consumer `claude auth login`).
 */
export const probeLocalProviderClis = (probeOpts = {}) => {
  const env = probeOpts.env || process.env
  const homeDir = probeOpts.homeDir !== undefined ? String(probeOpts.homeDir) : os.homedir()
  const hasHomeDir = homeDir.trim().length > 0
  const pathEnv = probeOpts.pathEnv !== undefined ? probeOpts.pathEnv : (env.PATH || "")
  const existsFn = probeOpts.existsSync || fs.existsSync
  const readFileFn = probeOpts.readFileSync || fs.readFileSync
  const statFn = probeOpts.statSync || fs.statSync
  const accessFn = probeOpts.accessSync || fs.accessSync
  const hostSlug = sanitizeDiscoverySlug(probeOpts.hostId || "workstation", "workstation").slice(0, 28)
  const hostLabel = probeOpts.hostLabel ? sanitizeDiscoveryText(probeOpts.hostLabel, 48) : ""

  const isExecutableFile = (candidatePath) => {
    try {
      if (!existsFn(candidatePath)) return false
      const st = statFn(candidatePath)
      if (st && typeof st.isFile === "function" && !st.isFile()) return false
      if (typeof accessFn === "function") {
        accessFn(candidatePath, fs.constants.X_OK)
      }
      return true
    } catch {
      return false
    }
  }

  const findBinary = (name, extraCandidates = []) => {
    const dirs = String(pathEnv || "").split(path.delimiter).filter(Boolean)
    for (const dir of dirs) {
      if (isExecutableFile(path.join(dir, name))) return true
    }
    for (const candidate of extraCandidates) {
      if (isExecutableFile(candidate)) return true
    }
    return false
  }

  const installedTools = []
  const capabilityTags = []
  const accounts = []
  const seenAccountIds = new Set()

  const pushAccount = (entry) => {
    if (!entry.providerAccountId || seenAccountIds.has(entry.providerAccountId)) return
    seenAccountIds.add(entry.providerAccountId)
    const fallbackModels = LOCAL_DISCOVERY_DEFAULT_MODELS[entry.provider] || []
    accounts.push({
      providerAccountId: entry.providerAccountId,
      provider: entry.provider,
      label: sanitizeDiscoveryText(entry.label, 96),
      authKind: "local_cli_discovered",
      executionScope: "local_only",
      identitySummary: sanitizeDiscoveryText(entry.identitySummary, 160),
      availableModels: sanitizeDiscoveredModels(entry.availableModels, fallbackModels, 16),
      status: "connected",
      ...(entry.statusDetail ? { statusDetail: sanitizeDiscoveryText(entry.statusDetail, 200) } : {}),
      cliName: entry.cliName,
      ...(entry.profileHint ? { profileHint: sanitizeDiscoveryText(entry.profileHint, 64) } : {})
    })
  }

  // 1. Claude Code CLI (`claude`, respecting `CLAUDE_CONFIG_DIR` and optional `OA_CLAUDE_CONFIG_DIRS`)
  const claudeInstalled = findBinary("claude", [
    ...(hasHomeDir ? [path.join(homeDir, ".local", "bin", "claude")] : []),
    "/opt/homebrew/bin/claude",
    "/usr/local/bin/claude"
  ])
  if (claudeInstalled) installedTools.push("claude")

  const claudeProfiles = []
  const explicitClaudeDir = typeof env.CLAUDE_CONFIG_DIR === "string" ? env.CLAUDE_CONFIG_DIR.trim() : ""
  if (explicitClaudeDir.length > 0) {
    const resolved = path.resolve(explicitClaudeDir)
    claudeProfiles.push({
      profileName: path.basename(resolved) || "custom",
      configDir: resolved,
      accountJsonPath: path.join(resolved, ".claude.json"),
      isDefault: false
    })
  } else if (hasHomeDir) {
    claudeProfiles.push({
      profileName: "default",
      configDir: path.join(homeDir, ".claude"),
      accountJsonPath: path.join(homeDir, ".claude.json"),
      isDefault: true
    })
  }
  for (const extraDir of splitDirList(env.OA_CLAUDE_CONFIG_DIRS)) {
    const resolved = path.resolve(extraDir)
    if (!claudeProfiles.some((p) => p.configDir === resolved)) {
      claudeProfiles.push({
        profileName: path.basename(resolved) || "profile",
        configDir: resolved,
        accountJsonPath: path.join(resolved, ".claude.json"),
        isDefault: false
      })
    }
  }

  let claudeConnectedCount = 0
  for (const prof of claudeProfiles) {
    const claudeJson = safeReadJsonFile(prof.accountJsonPath, existsFn, readFileFn, statFn)
    const oauthAcc =
      claudeJson && typeof claudeJson.oauthAccount === "object" && claudeJson.oauthAccount !== null
        ? claudeJson.oauthAccount
        : null
    const credsPath = path.join(prof.configDir, ".credentials.json")
    const hasCredsFile = Boolean(existsFn(credsPath))
    const hasSignedInAccount = Boolean(oauthAcc || hasCredsFile)
    if (!hasSignedInAccount) continue

    claudeConnectedCount += 1
    const email = typeof oauthAcc?.emailAddress === "string" ? oauthAcc.emailAddress.trim() : ""
    const displayName = typeof oauthAcc?.displayName === "string" ? oauthAcc.displayName.trim() : ""
    const orgName = typeof oauthAcc?.organizationName === "string" ? oauthAcc.organizationName.trim() : ""
    const billingType = typeof oauthAcc?.billingType === "string" ? oauthAcc.billingType.trim() : ""
    const idParts = [email || displayName || "Claude CLI login", orgName, billingType].filter(Boolean)
    const profileSlug = sanitizeDiscoverySlug(prof.profileName, "default")
    const profileTag = prof.isDefault ? "" : ` (${prof.profileName})`

    pushAccount({
      providerAccountId: `local_${hostSlug}_claude_${profileSlug}`,
      provider: "anthropic",
      label: `Claude CLI${profileTag}${hostLabel ? ` · ${hostLabel}` : ""}`,
      identitySummary: idParts.join(" · "),
      availableModels: [...LOCAL_DISCOVERY_DEFAULT_MODELS.anthropic],
      statusDetail: "Local workstation Claude CLI session (local_only)",
      cliName: "claude",
      profileHint: prof.profileName
    })
  }
  if (claudeInstalled || claudeConnectedCount > 0) {
    capabilityTags.push(`cli_auth:v1:claude:anthropic:${claudeConnectedCount > 0 ? "connected" : "installed"}`)
  }

  // 2. OpenAI Codex CLI (`codex`, respecting `CODEX_HOME` and optional `OA_CODEX_HOMES`)
  const codexInstalled = findBinary("codex", [
    ...(hasHomeDir ? [path.join(homeDir, ".local", "bin", "codex")] : []),
    "/opt/homebrew/bin/codex",
    "/usr/local/bin/codex"
  ])
  if (codexInstalled) installedTools.push("codex")

  const codexHomes = []
  const explicitCodexHome = typeof env.CODEX_HOME === "string" ? env.CODEX_HOME.trim() : ""
  if (explicitCodexHome.length > 0) {
    const primaryCodexHome = path.resolve(explicitCodexHome)
    codexHomes.push({
      profileName: path.basename(primaryCodexHome) || "custom",
      homePath: primaryCodexHome,
      isDefault: false
    })
  } else if (hasHomeDir) {
    codexHomes.push({
      profileName: "default",
      homePath: path.join(homeDir, ".codex"),
      isDefault: true
    })
  }
  for (const extraHome of splitDirList(env.OA_CODEX_HOMES)) {
    const resolved = path.resolve(extraHome)
    if (!codexHomes.some((h) => h.homePath === resolved)) {
      codexHomes.push({
        profileName: path.basename(resolved) || "profile",
        homePath: resolved,
        isDefault: false
      })
    }
  }

  let codexConnectedCount = 0
  for (const home of codexHomes) {
    const authJson = safeReadJsonFile(path.join(home.homePath, "auth.json"), existsFn, readFileFn, statFn)
    if (!authJson) continue
    const tokens =
      authJson.tokens && typeof authJson.tokens === "object" && !Array.isArray(authJson.tokens)
        ? authJson.tokens
        : null
    const hasOAuthTokens = Boolean(
      (typeof tokens?.access_token === "string" && tokens.access_token.trim().length > 0) ||
      (typeof tokens?.refresh_token === "string" && tokens.refresh_token.trim().length > 0) ||
      (typeof tokens?.id_token === "string" && tokens.id_token.trim().length > 0)
    )
    const hasApiKey = Boolean(
      typeof authJson.OPENAI_API_KEY === "string" && authJson.OPENAI_API_KEY.trim().length > 0
    )
    if (!hasOAuthTokens && !hasApiKey) continue

    codexConnectedCount += 1
    // Decode ONLY non-secret profile claims from local JWT; raw token string is immediately discarded.
    const jwtSummary = hasOAuthTokens ? extractSafeJwtProfileSummary(tokens?.id_token) : null
    const modeLabel = hasOAuthTokens ? "ChatGPT OAuth (local CLI)" : "OpenAI API Key (local CLI)"
    const identitySummary = jwtSummary || modeLabel

    let models = [...LOCAL_DISCOVERY_DEFAULT_MODELS.openai]
    const modelsCache = safeReadJsonFile(
      path.join(home.homePath, "models_cache.json"),
      existsFn,
      readFileFn,
      statFn
    )
    if (modelsCache && Array.isArray(modelsCache.models) && modelsCache.models.length > 0) {
      const visible = modelsCache.models.filter(
        (m) => m && typeof m === "object" && (m.visibility === undefined || m.visibility === "list")
      )
      models = sanitizeDiscoveredModels(visible, LOCAL_DISCOVERY_DEFAULT_MODELS.openai, 16)
    }

    const profileSlug = sanitizeDiscoverySlug(home.profileName, "default")
    const profileTag = home.isDefault ? "" : ` (${home.profileName})`
    pushAccount({
      providerAccountId: `local_${hostSlug}_codex_${profileSlug}`,
      provider: "openai",
      label: `Codex CLI${profileTag}${hostLabel ? ` · ${hostLabel}` : ""}`,
      identitySummary,
      availableModels: models,
      statusDetail: "Local workstation Codex CLI session (local_only)",
      cliName: "codex",
      profileHint: home.profileName
    })
  }
  if (codexInstalled || codexConnectedCount > 0) {
    capabilityTags.push(`cli_auth:v1:codex:openai:${codexConnectedCount > 0 ? "connected" : "installed"}`)
  }

  // 3. Antigravity (`agy`) & Gemini CLI (`gemini`), respecting `GEMINI_HOME`
  const explicitGeminiHome = typeof env.GEMINI_HOME === "string" ? env.GEMINI_HOME.trim() : ""
  const geminiHome =
    explicitGeminiHome.length > 0
      ? path.resolve(explicitGeminiHome)
      : hasHomeDir
        ? path.join(homeDir, ".gemini")
        : ""

  const agyInstalled = findBinary("agy", [
    ...(hasHomeDir ? [path.join(homeDir, ".local", "bin", "agy")] : []),
    "/opt/homebrew/bin/agy",
    "/usr/local/bin/agy"
  ])
  if (agyInstalled) installedTools.push("agy")

  const agyTokenExists =
    geminiHome.length > 0 && Boolean(existsFn(path.join(geminiHome, "antigravity-acp", "acp_token.json")))
  const agySettings =
    geminiHome.length > 0
      ? safeReadJsonFile(
          path.join(geminiHome, "antigravity-acp", "settings.json"),
          existsFn,
          readFileFn,
          statFn
        )
      : null
  const agyAuthType =
    typeof agySettings?.auth?.type === "string" ? agySettings.auth.type.trim() : ""
  const agyProject =
    typeof agySettings?.gcp?.project === "string" ? agySettings.gcp.project.trim() : ""
  const agyConnected = agyTokenExists || (agyAuthType.length > 0 && agyAuthType !== "none")
  if (agyConnected) {
    const idSummary = [
      agyAuthType ? `Antigravity (${agyAuthType})` : "Antigravity CLI session",
      agyProject ? `GCP ${agyProject}` : ""
    ].filter(Boolean).join(" · ")
    pushAccount({
      providerAccountId: `local_${hostSlug}_agy_default`,
      provider: "google",
      label: `Antigravity CLI${hostLabel ? ` · ${hostLabel}` : ""}`,
      identitySummary: idSummary,
      availableModels: [...LOCAL_DISCOVERY_DEFAULT_MODELS.google],
      statusDetail: "Local workstation Antigravity CLI session (local_only)",
      cliName: "agy",
      profileHint: "default"
    })
  }
  if (agyInstalled || agyConnected) {
    capabilityTags.push(`cli_auth:v1:agy:google:${agyConnected ? "connected" : "installed"}`)
  }

  const geminiInstalled = findBinary("gemini", [
    ...(hasHomeDir ? [path.join(homeDir, ".local", "bin", "gemini")] : []),
    "/opt/homebrew/bin/gemini",
    "/usr/local/bin/gemini"
  ])
  if (geminiInstalled) installedTools.push("gemini")

  const geminiOAuthExists =
    geminiHome.length > 0 && Boolean(existsFn(path.join(geminiHome, "oauth_creds.json")))
  const geminiAccountsJson =
    geminiHome.length > 0
      ? safeReadJsonFile(
          path.join(geminiHome, "google_accounts.json"),
          existsFn,
          readFileFn,
          statFn
        )
      : null
  const geminiActiveEmail =
    typeof geminiAccountsJson?.active === "string" ? geminiAccountsJson.active.trim() : ""
  // Boolean presence check only — NEVER reads or transmits env secret values!
  const hasGeminiApiKeyEnv =
    typeof env.GEMINI_API_KEY === "string" && env.GEMINI_API_KEY.trim().length > 0
  const hasGoogleAdcEnv =
    typeof env.GOOGLE_APPLICATION_CREDENTIALS === "string" &&
    env.GOOGLE_APPLICATION_CREDENTIALS.trim().length > 0 &&
    Boolean(existsFn(env.GOOGLE_APPLICATION_CREDENTIALS.trim()))
  const geminiConnected =
    geminiOAuthExists || geminiActiveEmail.length > 0 || (geminiInstalled && (hasGeminiApiKeyEnv || hasGoogleAdcEnv))
  if (geminiConnected) {
    const summary =
      geminiActiveEmail ||
      (geminiOAuthExists
        ? "Google OAuth (local Gemini CLI)"
        : hasGoogleAdcEnv
          ? "Google ADC (local Gemini CLI)"
          : "Gemini API Key env (local CLI)")
    pushAccount({
      providerAccountId: `local_${hostSlug}_gemini_default`,
      provider: "google",
      label: `Gemini CLI${hostLabel ? ` · ${hostLabel}` : ""}`,
      identitySummary: summary,
      availableModels: [...LOCAL_DISCOVERY_DEFAULT_MODELS.google],
      statusDetail: "Local workstation Gemini CLI session (local_only)",
      cliName: "gemini",
      profileHint: "default"
    })
  }
  if (geminiInstalled || geminiConnected) {
    capabilityTags.push(`cli_auth:v1:gemini:google:${geminiConnected ? "connected" : "installed"}`)
  }

  return {
    accounts,
    installedTools,
    capabilityTags
  }
}

const isValidAntigravityChatId = (raw) =>
  typeof raw === "string" && ANTIGRAVITY_ID_RE.test(raw) && !raw.includes("..")

const normalizeOpenAgentsSessionFilename = (raw) => {
  if (typeof raw !== "string") return null
  const trimmed = raw.trim()
  if (!OPENAGENTS_ID_RE.test(trimmed)) return null
  if (trimmed.includes("..") || trimmed.startsWith(".") || trimmed.includes("/") || trimmed.includes("\\")) {
    return null
  }
  const filename = trimmed.endsWith(".ajr") ? trimmed : `${trimmed}.ajr`
  if (!OPENAGENTS_ID_RE.test(filename) || filename.length <= 4) return null
  return filename
}

const clipChatText = (text, maxChars) => {
  const cleaned = String(text || "").trim()
  if (cleaned.length <= maxChars) return cleaned
  if (maxChars <= 1) return cleaned.slice(0, Math.max(0, maxChars))
  return `${cleaned.slice(0, maxChars - 1)}…`
}

const collapseChatLine = (text, maxChars) =>
  clipChatText(String(text || "").replace(/\s+/g, " ").trim(), maxChars)

const parseChatTimestampMs = (raw) => {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return raw < 1e12 ? Math.floor(raw * 1000) : Math.floor(raw)
  }
  if (typeof raw === "string" && raw.trim().length > 0) {
    const parsed = Date.parse(raw)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return undefined
}

const resolveContainedChatPath = (baseDir, ...segments) => {
  try {
    const baseReal = fs.realpathSync(path.resolve(baseDir))
    const candidate = path.resolve(baseReal, ...segments)
    if (candidate !== baseReal && !candidate.startsWith(`${baseReal}${path.sep}`)) return null
    const targetReal = fs.realpathSync(candidate)
    if (targetReal !== baseReal && !targetReal.startsWith(`${baseReal}${path.sep}`)) return null
    return targetReal
  } catch {
    return null
  }
}

const readBoundedChatBuffer = (filePath, maxBytes) => {
  try {
    const stat = fs.statSync(filePath)
    if (!stat.isFile() || stat.size <= 0) return null
    if (stat.size <= maxBytes) return fs.readFileSync(filePath)
    const fd = fs.openSync(filePath, "r")
    try {
      const buf = Buffer.allocUnsafe(maxBytes)
      const bytesRead = fs.readSync(fd, buf, 0, maxBytes, 0)
      return buf.subarray(0, bytesRead)
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return null
  }
}

const extractChatContentField = (raw) => {
  if (typeof raw === "string") return raw.trim()
  if (Array.isArray(raw)) {
    const parts = []
    for (const item of raw) {
      if (typeof item === "string") {
        if (item.trim()) parts.push(item.trim())
      } else if (item && typeof item === "object") {
        if (typeof item.text === "string" && item.text.trim()) parts.push(item.text.trim())
        else if (typeof item.content === "string" && item.content.trim()) parts.push(item.content.trim())
      }
    }
    return parts.join("\n").trim()
  }
  return ""
}

const parseAntigravityTranscriptJsonl = (raw) => {
  const messages = []
  if (!raw || raw.length === 0) return messages
  for (const line of raw.split("\n")) {
    const trimmed = line.trim()
    if (!trimmed || trimmed[0] !== "{") continue
    let obj
    try {
      obj = JSON.parse(trimmed)
      if (!obj || typeof obj !== "object" || Array.isArray(obj)) continue
    } catch {
      continue
    }
    const stepType = typeof obj.type === "string" ? obj.type.toUpperCase() : ""
    const rawRole = typeof obj.role === "string" ? obj.role.toLowerCase() : ""
    let role = null
    if (stepType === "USER_INPUT" || rawRole === "user") role = "user"
    else if (
      stepType === "PLANNER_RESPONSE" ||
      stepType === "ASSISTANT_RESPONSE" ||
      stepType === "ASSISTANT" ||
      rawRole === "assistant" ||
      rawRole === "model"
    ) {
      role = "assistant"
    } else {
      continue
    }
    const rawText =
      extractChatContentField(obj.content) ||
      extractChatContentField(obj.text) ||
      extractChatContentField(obj.message)
    if (!rawText) continue
    const scrubbed = clipChatText(scrubChatSecrets(rawText), CHATS_MAX_MESSAGE_CHARS)
    if (!scrubbed) continue
    const timestampMs =
      parseChatTimestampMs(obj.created_at) ??
      parseChatTimestampMs(obj.timestamp) ??
      parseChatTimestampMs(obj.createdAtMs)
    messages.push({
      role,
      text: scrubbed,
      ...(timestampMs !== undefined ? { timestampMs } : {})
    })
  }
  return messages
}

const readAntigravityArtifacts = (brainDirReal) => {
  const artifacts = []
  let entries
  try {
    entries = fs.readdirSync(brainDirReal, { withFileTypes: true })
  } catch {
    return artifacts
  }
  for (const entry of entries) {
    if (!entry.isFile() || entry.name.startsWith(".") || !entry.name.endsWith(".md")) continue
    const realFile = resolveContainedChatPath(brainDirReal, entry.name)
    if (!realFile) continue
    try {
      const stat = fs.statSync(realFile)
      if (!stat.isFile() || stat.size <= 0) continue
      const buf = readBoundedChatBuffer(realFile, 16 * 1024)
      if (!buf) continue
      const rawText = buf.toString("utf8")
      const headingMatch = rawText.match(/^\s*#\s+(.+)$/m)
      const fallbackTitle = entry.name.replace(/\.md$/i, "")
      const title = collapseChatLine(scrubChatSecrets(headingMatch?.[1] ?? fallbackTitle), CHATS_MAX_TITLE_CHARS)
      const bodyLines = rawText
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l.length > 0 && !l.startsWith("#"))
      const excerpt = collapseChatLine(
        scrubChatSecrets(bodyLines.join(" ") || rawText),
        CHATS_MAX_ARTIFACT_EXCERPT_CHARS
      )
      artifacts.push({
        filename: entry.name,
        title: title || fallbackTitle,
        excerpt,
        updatedAtMs: Math.floor(stat.mtimeMs)
      })
    } catch {
      // ignore unreadable artifact
    }
    if (artifacts.length >= 16) break
  }
  artifacts.sort((a, b) => b.updatedAtMs - a.updatedAtMs)
  return artifacts
}

const readAntigravityChat = (baseDir, chatId, opts = {}) => {
  if (!isValidAntigravityChatId(chatId)) return null
  const brainDirReal = resolveContainedChatPath(baseDir, chatId)
  if (!brainDirReal) return null
  let dirStat
  try {
    dirStat = fs.statSync(brainDirReal)
    if (!dirStat.isDirectory()) return null
  } catch {
    return null
  }
  let updatedAtMs = Math.floor(dirStat.mtimeMs)
  let messages = []
  const transcriptReal = resolveContainedChatPath(brainDirReal, ".system_generated", "logs", "transcript.jsonl")
  if (transcriptReal) {
    try {
      const tStat = fs.statSync(transcriptReal)
      if (tStat.mtimeMs > updatedAtMs) updatedAtMs = Math.floor(tStat.mtimeMs)
      const buf = readBoundedChatBuffer(transcriptReal, opts.maxBytes ?? CHATS_MAX_READ_BYTES)
      if (buf) messages = parseAntigravityTranscriptJsonl(buf.toString("utf8"))
    } catch {
      // ignore unreadable transcript
    }
  }
  const artifacts = readAntigravityArtifacts(brainDirReal)
  for (const art of artifacts) {
    if (art.updatedAtMs > updatedAtMs) updatedAtMs = art.updatedAtMs
  }
  for (const msg of messages) {
    if (msg.timestampMs !== undefined && msg.timestampMs > updatedAtMs) updatedAtMs = msg.timestampMs
  }
  if (messages.length === 0 && artifacts.length === 0) return null
  const firstUser = messages.find((m) => m.role === "user")
  const lastMsg = messages[messages.length - 1]
  const title =
    (firstUser ? collapseChatLine(firstUser.text, CHATS_MAX_TITLE_CHARS) : "") ||
    (artifacts[0]?.title ?? "") ||
    `Antigravity ${chatId.slice(0, 8)}`
  const preview =
    (lastMsg ? collapseChatLine(lastMsg.text, CHATS_MAX_PREVIEW_CHARS) : "") ||
    (artifacts[0]?.excerpt ? collapseChatLine(artifacts[0].excerpt, CHATS_MAX_PREVIEW_CHARS) : "")
  return { chatId, source: "antigravity", title, preview, updatedAtMs, artifacts, messages }
}

const isBinaryChatBuffer = (buf) => {
  const sampleLen = Math.min(buf.length, 512)
  for (let i = 0; i < sampleLen; i++) {
    if (buf[i] === 0) return true
  }
  return false
}

const extractAjrPromptMessagesFromRequest = (reqObj) => {
  const prompts = []
  if (Array.isArray(reqObj.contents)) {
    for (const item of reqObj.contents) {
      if (!item || typeof item !== "object") continue
      if (String(item.role || "").toLowerCase() !== "user") continue
      const text = extractChatContentField(item.parts) || extractChatContentField(item.content)
      if (text) prompts.push(text)
    }
  } else if (Array.isArray(reqObj.messages)) {
    for (const item of reqObj.messages) {
      if (!item || typeof item !== "object") continue
      if (String(item.role || "").toLowerCase() !== "user") continue
      const text = extractChatContentField(item.content)
      if (text) prompts.push(text)
    }
  }
  return prompts
}

const extractAjrAssistantReply = (rawPayload) => {
  const trimmed = String(rawPayload || "").trim()
  if (!trimmed) return ""
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed)
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const reply = typeof parsed.reply === "string" ? parsed.reply.trim() : ""
        const ask = typeof parsed.ask === "string" ? parsed.ask.trim() : ""
        if (reply && ask && ask !== reply) return `${reply}\n\n${ask}`
        if (reply) return reply
        if (ask) return ask
        if ("commands" in parsed || "edits" in parsed || "rationale" in parsed || "view" in parsed) {
          return ""
        }
      }
    } catch {
      // fall through as plain text
    }
  }
  return trimmed
}

const parseOpenAgentsAjrBuffer = (buf) => {
  if (!buf || buf.length === 0) return null
  if (
    buf.length >= AJR1_MIN_RECORD_BYTES &&
    buf[0] === 0x41 &&
    buf[1] === 0x4a &&
    buf[2] === 0x52 &&
    buf[3] === 0x31
  ) {
    let off = 0
    const grouped = []
    while (off + AJR1_MIN_RECORD_BYTES <= buf.length) {
      if (buf[off] !== 0x41 || buf[off + 1] !== 0x4a || buf[off + 2] !== 0x52 || buf[off + 3] !== 0x31) {
        break
      }
      const turn = buf.readBigUInt64LE(off + 12)
      const kind = buf.readUInt8(off + 20)
      const payloadLen = buf.readUInt32LE(off + 21)
      const payloadStart = off + AJR1_HEADER_BYTES
      const payloadEnd = payloadStart + payloadLen
      const nextOff = payloadEnd + AJR1_TRAILER_BYTES
      if (nextOff > buf.length) break
      if (kind === 0 || kind === 1 || kind === 3) {
        const chunkStr = buf.subarray(payloadStart, payloadEnd).toString("utf8")
        const prev = grouped[grouped.length - 1]
        if (prev && prev.turn === turn && prev.kind === kind) prev.chunks.push(chunkStr)
        else grouped.push({ turn, kind, chunks: [chunkStr] })
      }
      off = nextOff
    }
    let sessionName = undefined
    let cwd = undefined
    const messages = []
    const seenUserTexts = new Set()
    for (const g of grouped) {
      const payload = g.chunks.join("")
      if (g.kind === 0) {
        try {
          const hdr = JSON.parse(payload)
          if (typeof hdr.session === "string" && hdr.session.trim()) {
            sessionName = collapseChatLine(scrubChatSecrets(hdr.session), 100)
          }
          if (typeof hdr.cwd === "string" && hdr.cwd.trim()) {
            cwd = collapseChatLine(scrubChatSecrets(hdr.cwd), 200)
          }
        } catch {
          // ignore
        }
      } else if (g.kind === 1) {
        if (payload.length > 512 * 1024) continue
        try {
          const reqObj = JSON.parse(payload)
          for (const prompt of extractAjrPromptMessagesFromRequest(reqObj)) {
            const scrubbed = clipChatText(scrubChatSecrets(prompt), CHATS_MAX_MESSAGE_CHARS)
            if (!scrubbed) continue
            const dedupeKey = scrubbed.slice(0, 300)
            if (seenUserTexts.has(dedupeKey)) continue
            seenUserTexts.add(dedupeKey)
            messages.push({ role: "user", text: scrubbed })
          }
        } catch {
          // ignore
        }
      } else if (g.kind === 3) {
        const reply = extractAjrAssistantReply(payload)
        if (!reply) continue
        const scrubbed = clipChatText(scrubChatSecrets(reply), CHATS_MAX_MESSAGE_CHARS)
        if (scrubbed) messages.push({ role: "assistant", text: scrubbed })
      }
    }
    return {
      ...(sessionName ? { sessionName } : {}),
      ...(cwd ? { cwd } : {}),
      messages
    }
  }

  if (isBinaryChatBuffer(buf)) return null
  const text = buf.toString("utf8")
  let sessionName = undefined
  let cwd = undefined
  let title = undefined
  const messages = []
  for (const line of text.split("\n")) {
    const trimmed = line.trim()
    if (!trimmed || trimmed[0] !== "{") continue
    let obj
    try {
      obj = JSON.parse(trimmed)
      if (!obj || typeof obj !== "object" || Array.isArray(obj)) continue
    } catch {
      continue
    }
    if (typeof obj.session === "string" && obj.session.trim() && !sessionName) {
      sessionName = collapseChatLine(scrubChatSecrets(obj.session), 100)
    }
    if (typeof obj.cwd === "string" && obj.cwd.trim() && !cwd) {
      cwd = collapseChatLine(scrubChatSecrets(obj.cwd), 200)
    }
    if (typeof obj.title === "string" && obj.title.trim() && !title) {
      title = collapseChatLine(scrubChatSecrets(obj.title), CHATS_MAX_TITLE_CHARS)
    }
    const kind = String(obj.kind ?? obj.type ?? "").toLowerCase()
    const rawRole = String(obj.role ?? "").toLowerCase()
    let role = null
    if (rawRole === "user" || kind === "user" || kind === "user_message" || kind === "user_input" || kind === "prompt") {
      role = "user"
    } else if (
      rawRole === "assistant" ||
      rawRole === "model" ||
      kind === "assistant" ||
      kind === "assistant_message" ||
      kind === "planner_response" ||
      kind === "completed" ||
      kind === "reply"
    ) {
      role = "assistant"
    } else {
      continue
    }
    const rawText =
      extractChatContentField(obj.text) ||
      extractChatContentField(obj.content) ||
      extractChatContentField(obj.reply) ||
      extractChatContentField(obj.prompt) ||
      extractChatContentField(obj.message)
    if (!rawText) continue
    const scrubbed = clipChatText(scrubChatSecrets(rawText), CHATS_MAX_MESSAGE_CHARS)
    if (!scrubbed) continue
    const timestampMs =
      parseChatTimestampMs(obj.timestampMs) ??
      parseChatTimestampMs(obj.createdAtMs) ??
      parseChatTimestampMs(obj.createdMs) ??
      parseChatTimestampMs(obj.created_at) ??
      parseChatTimestampMs(obj.timestamp)
    messages.push({
      role,
      text: scrubbed,
      ...(timestampMs !== undefined ? { timestampMs } : {})
    })
  }
  return {
    ...(sessionName ? { sessionName } : {}),
    ...(cwd ? { cwd } : {}),
    ...(title ? { title } : {}),
    messages
  }
}

const readOpenAgentsChat = (baseDir, chatIdRaw, opts = {}) => {
  const filename = normalizeOpenAgentsSessionFilename(chatIdRaw)
  if (!filename) return null
  const fileReal = resolveContainedChatPath(baseDir, filename)
  if (!fileReal) return null
  let stat
  try {
    stat = fs.statSync(fileReal)
    if (!stat.isFile() || stat.size <= 0) return null
  } catch {
    return null
  }
  const buf = readBoundedChatBuffer(fileReal, opts.maxBytes ?? CHATS_MAX_READ_BYTES)
  if (!buf) return null
  const parsed = parseOpenAgentsAjrBuffer(buf)
  if (!parsed || parsed.messages.length === 0) return null
  let updatedAtMs = Math.floor(stat.mtimeMs)
  for (const m of parsed.messages) {
    if (m.timestampMs !== undefined && m.timestampMs > updatedAtMs) updatedAtMs = m.timestampMs
  }
  const stem = filename.replace(/\.ajr$/, "")
  const firstUser = parsed.messages.find((m) => m.role === "user")
  const lastMsg = parsed.messages[parsed.messages.length - 1]
  const title =
    parsed.title ||
    (firstUser ? collapseChatLine(firstUser.text, CHATS_MAX_TITLE_CHARS) : "") ||
    parsed.sessionName ||
    stem
  const preview = lastMsg ? collapseChatLine(lastMsg.text, CHATS_MAX_PREVIEW_CHARS) : ""
  return {
    chatId: stem,
    source: "openagents",
    title,
    preview,
    updatedAtMs,
    ...(parsed.sessionName ? { sessionName: parsed.sessionName } : {}),
    ...(parsed.cwd ? { cwd: parsed.cwd } : {}),
    artifacts: [],
    messages: parsed.messages
  }
}

const toChatSummary = (chat) => ({
  chatId: chat.chatId,
  source: chat.source,
  title: chat.title,
  preview: chat.preview,
  updatedAtMs: chat.updatedAtMs,
  messageCount: chat.messages.length,
  ...(chat.artifacts.length > 0 ? { artifactCount: chat.artifacts.length } : {}),
  ...(chat.sessionName ? { sessionName: chat.sessionName } : {}),
  ...(chat.cwd ? { cwd: chat.cwd } : {})
})

const listAntigravityCandidates = (baseDir, maxScan) => {
  let entries
  try {
    entries = fs.readdirSync(baseDir, { withFileTypes: true })
  } catch {
    return []
  }
  const candidates = []
  for (const entry of entries) {
    if (!entry.isDirectory() || !isValidAntigravityChatId(entry.name)) continue
    try {
      const dirPath = path.join(baseDir, entry.name)
      let mtimeMs = fs.statSync(dirPath).mtimeMs
      try {
        const tStat = fs.statSync(path.join(dirPath, ".system_generated", "logs", "transcript.jsonl"))
        if (tStat.mtimeMs > mtimeMs) mtimeMs = tStat.mtimeMs
      } catch {
        // optional
      }
      candidates.push({ id: entry.name, mtimeMs })
    } catch {
      // ignore
    }
  }
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return candidates.slice(0, maxScan)
}

const listOpenAgentsCandidates = (baseDir, maxScan) => {
  let entries
  try {
    entries = fs.readdirSync(baseDir, { withFileTypes: true })
  } catch {
    return []
  }
  const candidates = []
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".ajr")) continue
    if (!normalizeOpenAgentsSessionFilename(entry.name)) continue
    try {
      const stat = fs.statSync(path.join(baseDir, entry.name))
      if (stat.size <= 0) continue
      candidates.push({ filename: entry.name, mtimeMs: stat.mtimeMs })
    } catch {
      // ignore
    }
  }
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return candidates.slice(0, maxScan)
}

const buildChatMatchSnippet = (text, lowerQuery) => {
  const idx = text.toLowerCase().indexOf(lowerQuery)
  if (idx === -1) return collapseChatLine(text, CHATS_MAX_PREVIEW_CHARS)
  const start = Math.max(0, idx - 80)
  const end = Math.min(text.length, idx + lowerQuery.length + 140)
  const slice = text.slice(start, end).replace(/\s+/g, " ").trim()
  return `${start > 0 ? "…" : ""}${slice}${end < text.length ? "…" : ""}`
}

const searchLocalChat = (chat, lowerQuery) => {
  let matchCount = 0
  let firstSnippet = ""
  const checkField = (value) => {
    if (!value) return
    const lower = value.toLowerCase()
    let pos = 0
    while (pos < lower.length) {
      const idx = lower.indexOf(lowerQuery, pos)
      if (idx === -1) break
      matchCount += 1
      if (!firstSnippet) firstSnippet = buildChatMatchSnippet(value, lowerQuery)
      pos = idx + lowerQuery.length
    }
  }
  checkField(chat.title)
  if (chat.sessionName) checkField(chat.sessionName)
  for (const art of chat.artifacts) {
    checkField(art.title)
    checkField(art.excerpt)
  }
  for (const msg of chat.messages) checkField(msg.text)
  if (matchCount === 0) return null
  return { matchCount, matchSnippet: firstSnippet || chat.preview }
}

const clampChatLimit = (raw) => {
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) return CHATS_DEFAULT_LIMIT
  return Math.max(1, Math.min(CHATS_MAX_LIMIT, Math.floor(n)))
}

const clampChatTail = (raw) => {
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) return CHATS_DEFAULT_TAIL
  return Math.max(1, Math.min(CHATS_MAX_TAIL, Math.floor(n)))
}

const clampChatMaxChars = (raw) => {
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) return CHATS_DEFAULT_MAX_CHARS
  return Math.max(256, Math.min(CHATS_MAX_CHARS, Math.floor(n)))
}

const normalizeChatSource = (raw) =>
  raw === "antigravity" || raw === "openagents" || raw === "all" ? raw : "all"

export const handleDesktopChatsRequest = (req, opts = {}) => {
  const home = os.homedir()
  const antigravityDir = opts?.antigravityDir ?? path.join(home, ".gemini", "antigravity", "brain")
  const openagentsDir = opts?.openagentsDir ?? path.join(home, ".openagents", "coder", "sessions")
  const maxScanFiles =
    typeof opts?.maxScanFiles === "number" && Number.isFinite(opts.maxScanFiles) && opts.maxScanFiles > 0
      ? Math.min(500, Math.floor(opts.maxScanFiles))
      : CHATS_DEFAULT_MAX_SCAN_FILES

  if (!req || typeof req !== "object" || Array.isArray(req)) {
    return { ok: false, code: "invalid_request", error: "Desktop chats request must be a JSON object." }
  }

  if (req.action === "list") {
    const source = normalizeChatSource(req.source)
    const limit = clampChatLimit(req.limit)
    const summaries = []
    if (source === "all" || source === "antigravity") {
      let added = 0
      for (const c of listAntigravityCandidates(antigravityDir, Math.max(limit * 3, 40))) {
        const chat = readAntigravityChat(antigravityDir, c.id, { maxBytes: CHATS_MAX_SCAN_FILE_BYTES })
        if (!chat) continue
        summaries.push(toChatSummary(chat))
        added += 1
        if (added >= limit) break
      }
    }
    if (source === "all" || source === "openagents") {
      let added = 0
      for (const c of listOpenAgentsCandidates(openagentsDir, Math.max(limit * 3, 40))) {
        const chat = readOpenAgentsChat(openagentsDir, c.filename, { maxBytes: CHATS_MAX_SCAN_FILE_BYTES })
        if (!chat) continue
        summaries.push(toChatSummary(chat))
        added += 1
        if (added >= limit) break
      }
    }
    summaries.sort((a, b) => b.updatedAtMs - a.updatedAtMs)
    return { ok: true, action: "list", source, chats: summaries.slice(0, limit) }
  }

  if (req.action === "search") {
    const query = typeof req.query === "string" ? req.query.trim().slice(0, 200) : ""
    if (!query) {
      return { ok: false, code: "invalid_request", error: "Search query must be non-empty." }
    }
    const lowerQuery = query.toLowerCase()
    const source = normalizeChatSource(req.source)
    const limit = clampChatLimit(req.limit)
    const hits = []
    if (source === "all" || source === "antigravity") {
      for (const c of listAntigravityCandidates(antigravityDir, maxScanFiles)) {
        const chat = readAntigravityChat(antigravityDir, c.id, { maxBytes: CHATS_MAX_SCAN_FILE_BYTES })
        if (!chat) continue
        const found = searchLocalChat(chat, lowerQuery)
        if (!found) continue
        hits.push({ ...toChatSummary(chat), matchSnippet: found.matchSnippet, matchCount: found.matchCount })
      }
    }
    if (source === "all" || source === "openagents") {
      for (const c of listOpenAgentsCandidates(openagentsDir, maxScanFiles)) {
        const chat = readOpenAgentsChat(openagentsDir, c.filename, { maxBytes: CHATS_MAX_SCAN_FILE_BYTES })
        if (!chat) continue
        const found = searchLocalChat(chat, lowerQuery)
        if (!found) continue
        hits.push({ ...toChatSummary(chat), matchSnippet: found.matchSnippet, matchCount: found.matchCount })
      }
    }
    hits.sort((a, b) => b.updatedAtMs - a.updatedAtMs)
    return { ok: true, action: "search", source, query, hits: hits.slice(0, limit) }
  }

  if (req.action === "read") {
    const rawChatId = typeof req.chatId === "string" ? req.chatId.trim() : ""
    const requestedSource =
      req.source === "antigravity" || req.source === "openagents" ? req.source : undefined
    const validAg = isValidAntigravityChatId(rawChatId)
    const validOa = normalizeOpenAgentsSessionFilename(rawChatId) !== null
    if (
      (requestedSource === "antigravity" && !validAg) ||
      (requestedSource === "openagents" && !validOa) ||
      (!requestedSource && !validAg && !validOa)
    ) {
      return {
        ok: false,
        code: "invalid_chat_id",
        error: `Invalid chat ID "${rawChatId}": illegal characters or path traversal rejected.`
      }
    }
    let chat = null
    if (requestedSource === "antigravity") chat = readAntigravityChat(antigravityDir, rawChatId)
    else if (requestedSource === "openagents") chat = readOpenAgentsChat(openagentsDir, rawChatId)
    else {
      if (validAg) chat = readAntigravityChat(antigravityDir, rawChatId)
      if (!chat && validOa) chat = readOpenAgentsChat(openagentsDir, rawChatId)
    }
    if (!chat) {
      return { ok: false, code: "not_found", error: `Local chat "${rawChatId}" was not found.` }
    }
    const tail = clampChatTail(req.tail)
    const maxChars = clampChatMaxChars(req.maxChars)
    const totalMessages = chat.messages.length
    const tailSlice = totalMessages > tail ? chat.messages.slice(totalMessages - tail) : [...chat.messages]
    let truncated = totalMessages > tail
    const keptReversed = []
    let usedChars = 0
    for (let i = tailSlice.length - 1; i >= 0; i--) {
      const msg = tailSlice[i]
      const cost = msg.text.length + 24
      if (usedChars + cost <= maxChars) {
        keptReversed.push(msg)
        usedChars += cost
      } else {
        const remaining = maxChars - usedChars - 24
        if (keptReversed.length === 0 && remaining >= 64) {
          keptReversed.push({ ...msg, text: clipChatText(msg.text, remaining) })
          usedChars = maxChars
        }
        truncated = true
        break
      }
    }
    const messages = keptReversed.reverse()
    return {
      ok: true,
      action: "read",
      chat: {
        chatId: chat.chatId,
        source: chat.source,
        title: chat.title,
        updatedAtMs: chat.updatedAtMs,
        totalMessages,
        returnedMessages: messages.length,
        truncated,
        ...(chat.sessionName ? { sessionName: chat.sessionName } : {}),
        ...(chat.cwd ? { cwd: chat.cwd } : {}),
        artifacts: chat.artifacts,
        messages
      }
    }
  }

  return { ok: false, code: "invalid_request", error: `Unsupported desktop chats action: ${String(req.action ?? "")}` }
}

/**
 * Intercepts `__oa_chats__ <json>` commands strictly in-process (never via `/bin/sh`).
 * Returns `null` for normal shell commands.
 */
export const executeDesktopChatsCommand = (command, { allowChatHistory = false, chatHistoryOpts = undefined } = {}) => {
  if (typeof command !== "string" || !command.startsWith(DESKTOP_CHATS_COMMAND_PREFIX)) {
    return null
  }
  const startedAt = Date.now()
  if (!allowChatHistory) {
    return {
      refused: true,
      status: "refused",
      refusalCode: DESKTOP_CHATS_REFUSAL_CODE,
      error: DESKTOP_CHATS_DISABLED_ERROR,
      durationMs: Date.now() - startedAt
    }
  }
  const rawJson = command.slice(DESKTOP_CHATS_COMMAND_PREFIX.length).trim()
  let parsed
  try {
    parsed = JSON.parse(rawJson)
  } catch {
    const errRes = { ok: false, code: "invalid_request", error: "Malformed JSON payload for __oa_chats__ command." }
    return {
      refused: false,
      status: "completed",
      exitCode: 1,
      signal: null,
      stdout: `${JSON.stringify(errRes)}\n`,
      stderr: "",
      truncated: false,
      durationMs: Date.now() - startedAt
    }
  }
  const response = handleDesktopChatsRequest(parsed, chatHistoryOpts)
  return {
    refused: false,
    status: "completed",
    exitCode: response.ok ? 0 : 1,
    signal: null,
    stdout: `${JSON.stringify(response)}\n`,
    stderr: "",
    truncated: false,
    durationMs: Date.now() - startedAt
  }
}

// ---- In-process Isolated Per-Thread Git Worktree Manager (mirrors src/shared/desktop-worktree.ts) ----

const WORKTREE_THREAD_ID_RE = /^[a-zA-Z0-9_][a-zA-Z0-9_-]{3,63}$/
const WORKTREE_BRANCH_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,127}$/
const WORKTREE_REPO_SEGMENT_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/

const isValidWorktreeThreadId = (raw) => {
  if (typeof raw !== "string") return false
  if (raw !== raw.trim()) return false
  if (!WORKTREE_THREAD_ID_RE.test(raw)) return false
  if (raw.includes("..") || raw.includes("/") || raw.includes("\\")) return false
  return true
}

const isValidWorktreeBranchName = (raw) => {
  if (typeof raw !== "string") return false
  if (raw !== raw.trim()) return false
  if (!WORKTREE_BRANCH_NAME_RE.test(raw)) return false
  if (raw === "HEAD") return false
  if (raw.includes("..") || raw.includes("//") || raw.includes("@{")) return false
  if (raw.endsWith("/") || raw.endsWith(".") || raw.endsWith(".lock")) return false
  for (const part of raw.split("/")) {
    if (!part) return false
    if (part.startsWith(".") || part.startsWith("-") || part.endsWith(".") || part.endsWith(".lock")) {
      return false
    }
  }
  return true
}

const parseWorktreeRepoSlug = (raw) => {
  if (typeof raw !== "string") {
    return { ok: false, error: "Repository slug must be a string in 'owner/repo' format." }
  }
  const trimmed = raw.trim()
  if (!trimmed || trimmed !== raw) {
    return { ok: false, error: "Repository slug must not have leading or trailing whitespace." }
  }
  if (trimmed.includes("\\") || trimmed.includes("..")) {
    return { ok: false, error: `Invalid repository slug "${raw}": illegal path sequence.` }
  }
  const slashIdx = trimmed.indexOf("/")
  if (slashIdx <= 0 || slashIdx !== trimmed.lastIndexOf("/")) {
    return { ok: false, error: `Invalid repository slug "${raw}": expected 'owner/repo'.` }
  }
  const owner = trimmed.slice(0, slashIdx)
  const repo = trimmed.slice(slashIdx + 1)
  if (!WORKTREE_REPO_SEGMENT_RE.test(owner) || !WORKTREE_REPO_SEGMENT_RE.test(repo)) {
    return { ok: false, error: `Invalid repository slug "${raw}": illegal characters.` }
  }
  if (owner.endsWith(".") || repo.endsWith(".") || repo.endsWith(".git")) {
    return { ok: false, error: `Invalid repository slug "${raw}": must not end with '.' or '.git'.` }
  }
  const normalizedOwner = owner.toLowerCase()
  const normalizedRepo = repo.toLowerCase()
  return {
    ok: true,
    owner: normalizedOwner,
    repo: normalizedRepo,
    slug: `${normalizedOwner}/${normalizedRepo}`,
    repoDir: normalizedRepo
  }
}

const resolveCanonicalWorktreePath = (targetPath) => {
  const abs = path.resolve(targetPath)
  const suffix = []
  let current = abs
  while (true) {
    try {
      const real = fs.realpathSync(current)
      return suffix.length === 0 ? real : path.join(real, ...suffix.reverse())
    } catch {
      const parent = path.dirname(current)
      if (parent === current) return abs
      suffix.push(path.basename(current))
      current = parent
    }
  }
}

export const resolveManagedWorktreeRoot = (worktreeOpts = undefined) => {
  const raw =
    typeof worktreeOpts?.worktreeRoot === "string" && worktreeOpts.worktreeRoot.trim().length > 0
      ? worktreeOpts.worktreeRoot.trim()
      : path.join(os.homedir(), ".openagents", "worktrees")
  return resolveCanonicalWorktreePath(raw)
}

const checkManagedWorktreeContainment = (candidatePath, worktreeRoot, { requireExisting = false } = {}) => {
  const canonicalRoot = resolveCanonicalWorktreePath(worktreeRoot)
  let canonicalTarget = ""
  if (requireExisting) {
    try {
      canonicalTarget = fs.realpathSync(path.resolve(candidatePath))
    } catch {
      return { ok: false, canonicalRoot, canonicalTarget: "", reason: "Worktree path does not exist." }
    }
  } else {
    canonicalTarget = resolveCanonicalWorktreePath(candidatePath)
  }
  const rel = path.relative(canonicalRoot, canonicalTarget)
  if (!rel || rel === "." || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    return {
      ok: false,
      canonicalRoot,
      canonicalTarget,
      reason: `Path "${candidatePath}" escapes managed worktree root "${canonicalRoot}".`
    }
  }
  return { ok: true, canonicalRoot, canonicalTarget }
}

const isDisjointFromMainCheckouts = (candidatePath, realRoots) => {
  const canonicalWt = resolveCanonicalWorktreePath(candidatePath)
  for (const root of realRoots) {
    const canonicalMain = resolveCanonicalWorktreePath(root)
    if (canonicalWt === canonicalMain) return false
    const relWtInMain = path.relative(canonicalMain, canonicalWt)
    if (relWtInMain && !relWtInMain.startsWith("..") && !path.isAbsolute(relWtInMain)) {
      return false
    }
    const relMainInWt = path.relative(canonicalWt, canonicalMain)
    if (relMainInWt && !relMainInWt.startsWith("..") && !path.isAbsolute(relMainInWt)) {
      return false
    }
  }
  return true
}

const execGit = (args, { cwd = undefined, timeoutMs = WORKTREE_GIT_TIMEOUT_MS } = {}) =>
  new Promise((resolve) => {
    execFile(
      "git",
      args,
      {
        ...(cwd ? { cwd } : {}),
        timeout: timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        env: buildSanitizedDesktopChildEnv(process.env, {
          GIT_TERMINAL_PROMPT: "0",
          SSH_CONNECTION: "1"
        })
      },
      (err, stdout, stderr) => {
        if (err) {
          resolve({
            ok: false,
            exitCode: typeof err.code === "number" ? err.code : 1,
            stdout: String(stdout || ""),
            stderr: String(stderr || err.message || "")
          })
          return
        }
        resolve({
          ok: true,
          exitCode: 0,
          stdout: String(stdout || ""),
          stderr: String(stderr || "")
        })
      }
    )
  })

const findBaseRepoForWorktree = (normalizedSlug, repoDir, realRoots) => {
  const localRepos = discoverLocalRepos(realRoots, 64)
  for (const r of localRepos) {
    if (r.slug === normalizedSlug) {
      const allowed = isRealPathAllowed(r.path, realRoots)
      if (allowed.ok) return allowed.realTarget
    }
  }

  // Fallback for admitted local git repos without a GitHub origin URL (e.g. local/bare origins):
  // strictly checks depth 0 and immediate child directories of admitted roots, and skips any repo
  // whose GitHub remote belongs to a different owner/repo slug.
  const checkCandidate = (dirPath) => {
    const allowed = isRealPathAllowed(dirPath, realRoots)
    if (!allowed.ok) return null
    const gitMarker = path.join(allowed.realTarget, ".git")
    if (!fs.existsSync(gitMarker)) return null
    const remoteSlug = parseGitHubSlugFromGitConfig(path.join(allowed.realTarget, ".git", "config"))
    if (remoteSlug && remoteSlug !== normalizedSlug) return null
    if (path.basename(allowed.realTarget).toLowerCase() === repoDir) {
      return allowed.realTarget
    }
    return null
  }

  for (const root of realRoots) {
    const direct = checkCandidate(root)
    if (direct) return direct
    try {
      const entries = fs.readdirSync(root, { withFileTypes: true })
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith(".")) continue
        const matched = checkCandidate(path.join(root, entry.name))
        if (matched) return matched
      }
    } catch {
      // ignore unreadable root
    }
  }
  return null
}

const resolveBaseRepoFromWorktree = async (wtPath) => {
  const res = await execGit(["-C", wtPath, "rev-parse", "--git-common-dir"])
  if (!res.ok) return ""
  const raw = res.stdout.trim()
  if (!raw) return ""
  const abs = path.resolve(wtPath, raw)
  let realCommon = abs
  try {
    realCommon = fs.realpathSync(abs)
  } catch {
    // keep abs
  }
  return path.basename(realCommon) === ".git" ? path.dirname(realCommon) : realCommon
}

const isExistingValidWorktreeForRepo = async (wtPath, baseRepo) => {
  if (!fs.existsSync(path.join(wtPath, ".git"))) return false
  const inside = await execGit(["-C", wtPath, "rev-parse", "--is-inside-work-tree"])
  if (!inside.ok || inside.stdout.trim() !== "true") return false
  const wtCommon = await execGit(["-C", wtPath, "rev-parse", "--git-common-dir"])
  const baseCommon = await execGit(["-C", baseRepo, "rev-parse", "--git-common-dir"])
  if (!wtCommon.ok || !baseCommon.ok) return false
  try {
    const wtReal = fs.realpathSync(path.resolve(wtPath, wtCommon.stdout.trim()))
    const baseReal = fs.realpathSync(path.resolve(baseRepo, baseCommon.stdout.trim()))
    return wtReal === baseReal
  } catch {
    return false
  }
}

const hydrateCoaxBinIntoWorktree = (baseRepo, wtPath) => {
  const baseCoaxExe = path.join(baseRepo, "coax", "bin", "coax")
  const wtCoaxExe = path.join(wtPath, "coax", "bin", "coax")
  if (!fs.existsSync(baseCoaxExe) || fs.existsSync(wtCoaxExe)) {
    return false
  }
  try {
    const baseRepoReal = fs.realpathSync(baseRepo)
    const wtReal = fs.realpathSync(wtPath)
    const baseCoaxBinReal = fs.realpathSync(path.join(baseRepoReal, "coax", "bin"))
    if (baseCoaxBinReal !== baseRepoReal && !baseCoaxBinReal.startsWith(`${baseRepoReal}${path.sep}`)) {
      return false
    }
    const wtCoaxDir = path.join(wtReal, "coax")
    const wtCoaxBin = path.join(wtCoaxDir, "bin")
    fs.mkdirSync(wtCoaxDir, { recursive: true })

    let wtCoaxBinExists = false
    let wtCoaxBinIsDir = false
    try {
      const st = fs.lstatSync(wtCoaxBin)
      wtCoaxBinExists = true
      wtCoaxBinIsDir = st.isDirectory()
    } catch {
      wtCoaxBinExists = false
    }

    if (!wtCoaxBinExists) {
      try {
        fs.symlinkSync(baseCoaxBinReal, wtCoaxBin, "dir")
      } catch {
        fs.cpSync(baseCoaxBinReal, wtCoaxBin, { recursive: true })
      }
      return fs.existsSync(wtCoaxExe)
    }

    if (wtCoaxBinIsDir) {
      const entries = fs.readdirSync(baseCoaxBinReal, { withFileTypes: true })
      for (const entry of entries) {
        const src = path.join(baseCoaxBinReal, entry.name)
        const dst = path.join(wtCoaxBin, entry.name)
        if (fs.existsSync(dst)) continue
        try {
          fs.symlinkSync(src, dst)
        } catch {
          fs.cpSync(src, dst, { recursive: true })
        }
      }
      return fs.existsSync(wtCoaxExe)
    }
  } catch {
    // non-fatal best-effort hydration
  }
  return false
}

const resolveWorktreeStartPoint = async (baseRepo, baseRef) => {
  const cleanRef = baseRef.startsWith("origin/") ? baseRef.slice("origin/".length) : baseRef
  const candidates = baseRef.startsWith("origin/")
    ? [`refs/remotes/${baseRef}`, baseRef, `refs/heads/${cleanRef}`, "HEAD"]
    : [`refs/remotes/origin/${cleanRef}`, `refs/heads/${cleanRef}`, cleanRef, "HEAD"]

  for (const ref of candidates) {
    const check = await execGit(["-C", baseRepo, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`])
    if (check.ok) {
      if (ref.startsWith("refs/remotes/")) return ref.slice("refs/remotes/".length)
      if (ref.startsWith("refs/heads/")) return ref.slice("refs/heads/".length)
      return ref
    }
  }
  return null
}

const inspectManagedWorktree = async (threadId, repoDir, wtPath, worktreeRoot) => {
  const check = checkManagedWorktreeContainment(wtPath, worktreeRoot, { requireExisting: true })
  if (!check.ok) return null
  if (!fs.existsSync(path.join(check.canonicalTarget, ".git"))) return null

  const [branchRes, headRes, statusRes, baseRepo] = await Promise.all([
    execGit(["-C", check.canonicalTarget, "rev-parse", "--abbrev-ref", "HEAD"]),
    execGit(["-C", check.canonicalTarget, "rev-parse", "HEAD"]),
    execGit(["-C", check.canonicalTarget, "status", "--short"]),
    resolveBaseRepoFromWorktree(check.canonicalTarget)
  ])
  if (!headRes.ok) return null

  const remoteSlug = baseRepo
    ? parseGitHubSlugFromGitConfig(path.join(baseRepo, ".git", "config"))
    : null
  let updatedAtMs = Date.now()
  try {
    updatedAtMs = Math.floor(fs.statSync(check.canonicalTarget).mtimeMs)
  } catch {
    // keep fallback
  }
  const statusText = statusRes.ok ? statusRes.stdout.trimEnd() : ""
  return {
    threadId,
    repo: remoteSlug || repoDir,
    repoDir,
    baseRepo,
    worktreePath: check.canonicalTarget,
    branch: branchRes.ok ? branchRes.stdout.trim() : "",
    head: headRes.stdout.trim(),
    dirty: statusText.length > 0,
    status: statusText,
    updatedAtMs
  }
}

export const handleDesktopWorktreeRequest = async (
  req,
  { realRoots = [], worktreeOpts = undefined, onAdmitWorktree = undefined, onRevokeWorktree = undefined } = {}
) => {
  if (!req || typeof req !== "object" || Array.isArray(req)) {
    return { ok: false, code: "invalid_request", error: "Desktop worktree request must be a JSON object." }
  }
  const worktreeRoot = resolveManagedWorktreeRoot(worktreeOpts)

  if (req.action === "ensure") {
    const threadId = typeof req.threadId === "string" ? req.threadId.trim() : ""
    if (!isValidWorktreeThreadId(threadId)) {
      return {
        ok: false,
        code: "invalid_thread_id",
        error: `Invalid threadId "${threadId}": expected UUID or [a-zA-Z0-9_-]{4,64} without leading '-' or path traversal.`
      }
    }
    const rawRepo = typeof req.repo === "string" ? req.repo.trim() : ""
    const parsedRepo = parseWorktreeRepoSlug(rawRepo)
    if (!parsedRepo.ok) {
      return { ok: false, code: "invalid_repo", error: parsedRepo.error }
    }
    const branch = typeof req.branch === "string" ? req.branch.trim() : ""
    if (!isValidWorktreeBranchName(branch)) {
      return {
        ok: false,
        code: "invalid_branch",
        error: `Invalid branch name "${branch}": unsafe git ref or illegal characters.`
      }
    }
    const baseRef =
      typeof req.baseRef === "string" && req.baseRef.trim().length > 0
        ? req.baseRef.trim()
        : WORKTREE_DEFAULT_BASE_REF
    if (!isValidWorktreeBranchName(baseRef)) {
      return {
        ok: false,
        code: "invalid_base_ref",
        error: `Invalid baseRef "${baseRef}": unsafe git ref or illegal characters.`
      }
    }

    const baseRepo = findBaseRepoForWorktree(parsedRepo.slug, parsedRepo.repoDir, realRoots)
    if (!baseRepo) {
      return {
        ok: false,
        code: "repo_not_found",
        error: `Repository "${parsedRepo.slug}" was not found inside this host's admitted workspace roots.`
      }
    }

    const threadDir = path.join(worktreeRoot, threadId)
    const wtPath = path.join(threadDir, parsedRepo.repoDir)
    const threadCheck = checkManagedWorktreeContainment(threadDir, worktreeRoot)
    const wtCheck = checkManagedWorktreeContainment(wtPath, worktreeRoot)
    if (!threadCheck.ok || !wtCheck.ok) {
      return {
        ok: false,
        code: "outside_worktree_root",
        error: wtCheck.reason || threadCheck.reason || "Worktree path escapes managed worktree root."
      }
    }
    if (!isDisjointFromMainCheckouts(wtCheck.canonicalTarget, [...realRoots, baseRepo])) {
      return {
        ok: false,
        code: "outside_worktree_root",
        error: "Worktree path must not overlap admitted main checkout roots."
      }
    }

    // Best-effort non-fatal fetch of origin <baseRef>
    const fetchRef = baseRef.startsWith("origin/") ? baseRef.slice("origin/".length) : baseRef
    const fetchRes = await execGit(
      ["-C", baseRepo, "fetch", "--no-tags", "origin", fetchRef],
      { timeoutMs: WORKTREE_FETCH_TIMEOUT_MS }
    )
    const fetched = fetchRes.ok

    const startPoint = await resolveWorktreeStartPoint(baseRepo, baseRef)
    if (!startPoint) {
      return {
        ok: false,
        code: "git_error",
        error: `Could not resolve a valid git commit for baseRef "${baseRef}" in "${baseRepo}".`
      }
    }

    fs.mkdirSync(worktreeRoot, { recursive: true, mode: 0o700 })
    fs.mkdirSync(threadDir, { recursive: true, mode: 0o700 })

    // Re-check containment after directory creation to defeat symlink races
    const postDirCheck = checkManagedWorktreeContainment(wtPath, worktreeRoot)
    if (!postDirCheck.ok) {
      return {
        ok: false,
        code: "outside_worktree_root",
        error: postDirCheck.reason || "Worktree target escaped managed root."
      }
    }

    let created = false
    let reused = false

    let wtPathExists = false
    try {
      const st = fs.lstatSync(wtPath)
      if (st.isSymbolicLink()) {
        return {
          ok: false,
          code: "outside_worktree_root",
          error: "Refused symlink at managed worktree path."
        }
      }
      wtPathExists = true
    } catch {
      wtPathExists = false
    }

    if (wtPathExists) {
      const validExisting = await isExistingValidWorktreeForRepo(wtPath, baseRepo)
      if (validExisting) {
        reused = true
        const curBranchRes = await execGit(["-C", wtPath, "rev-parse", "--abbrev-ref", "HEAD"])
        const curBranch = curBranchRes.ok ? curBranchRes.stdout.trim() : ""
        if (curBranch !== branch) {
          const sw = await execGit(["-C", wtPath, "checkout", "-B", branch])
          if (!sw.ok) {
            return {
              ok: false,
              code: "git_error",
              error: `Failed switching existing worktree to branch "${branch}": ${sw.stderr.trim() || sw.stdout.trim()}`
            }
          }
        }
      } else {
        await execGit(["-C", baseRepo, "worktree", "prune"])
        fs.rmSync(postDirCheck.canonicalTarget, { recursive: true, force: true })
        wtPathExists = false
      }
    }

    if (!wtPathExists) {
      await execGit(["-C", baseRepo, "worktree", "prune"])
      const addRes = await execGit([
        "-C",
        baseRepo,
        "worktree",
        "add",
        "--force",
        "-B",
        branch,
        wtPath,
        startPoint
      ])
      if (!addRes.ok) {
        return {
          ok: false,
          code: "git_error",
          error: `git worktree add failed: ${addRes.stderr.trim() || addRes.stdout.trim()}`
        }
      }
      created = true
    }

    const finalCheck = checkManagedWorktreeContainment(wtPath, worktreeRoot, { requireExisting: true })
    if (!finalCheck.ok) {
      return {
        ok: false,
        code: "outside_worktree_root",
        error: finalCheck.reason || "Created worktree failed realpath containment check."
      }
    }

    const coaxBinLinked = hydrateCoaxBinIntoWorktree(baseRepo, finalCheck.canonicalTarget)
    const [headRes, branchRes] = await Promise.all([
      execGit(["-C", finalCheck.canonicalTarget, "rev-parse", "HEAD"]),
      execGit(["-C", finalCheck.canonicalTarget, "rev-parse", "--abbrev-ref", "HEAD"])
    ])

    onAdmitWorktree?.(finalCheck.canonicalTarget)

    return {
      ok: true,
      action: "ensure",
      threadId,
      repo: parsedRepo.slug,
      repoDir: parsedRepo.repoDir,
      baseRepo,
      worktreePath: finalCheck.canonicalTarget,
      branch: branchRes.ok ? branchRes.stdout.trim() : branch,
      baseRef,
      startPoint,
      head: headRes.ok ? headRes.stdout.trim() : "",
      created,
      reused,
      fetched,
      coaxBinLinked
    }
  }

  if (req.action === "list") {
    const filterThreadId =
      typeof req.threadId === "string" && req.threadId.trim().length > 0
        ? req.threadId.trim()
        : undefined
    if (filterThreadId !== undefined && !isValidWorktreeThreadId(filterThreadId)) {
      return {
        ok: false,
        code: "invalid_thread_id",
        error: `Invalid threadId "${filterThreadId}".`
      }
    }
    if (!fs.existsSync(worktreeRoot)) {
      return { ok: true, action: "list", worktreeRoot, worktrees: [] }
    }
    const threadDirs = []
    if (filterThreadId) {
      const td = path.join(worktreeRoot, filterThreadId)
      if (fs.existsSync(td)) threadDirs.push({ threadId: filterThreadId, dir: td })
    } else {
      try {
        for (const entry of fs.readdirSync(worktreeRoot, { withFileTypes: true })) {
          if (!entry.isDirectory() || entry.isSymbolicLink()) continue
          if (!isValidWorktreeThreadId(entry.name)) continue
          threadDirs.push({ threadId: entry.name, dir: path.join(worktreeRoot, entry.name) })
        }
      } catch {
        // ignore unreadable root
      }
    }

    const worktrees = []
    for (const td of threadDirs) {
      let repoEntries = []
      try {
        repoEntries = fs.readdirSync(td.dir, { withFileTypes: true })
      } catch {
        continue
      }
      for (const re of repoEntries) {
        if (!re.isDirectory() || re.isSymbolicLink() || re.name.startsWith(".")) continue
        const info = await inspectManagedWorktree(
          td.threadId,
          re.name,
          path.join(td.dir, re.name),
          worktreeRoot
        )
        if (!info) continue
        worktrees.push({
          threadId: info.threadId,
          repo: info.repo,
          repoDir: info.repoDir,
          baseRepo: info.baseRepo,
          worktreePath: info.worktreePath,
          branch: info.branch,
          head: info.head,
          dirty: info.dirty,
          updatedAtMs: info.updatedAtMs
        })
        if (worktrees.length >= 100) break
      }
      if (worktrees.length >= 100) break
    }
    worktrees.sort((a, b) => b.updatedAtMs - a.updatedAtMs)
    return { ok: true, action: "list", worktreeRoot, worktrees }
  }

  if (req.action === "status") {
    const threadId = typeof req.threadId === "string" ? req.threadId.trim() : ""
    if (!isValidWorktreeThreadId(threadId)) {
      return { ok: false, code: "invalid_thread_id", error: `Invalid threadId "${threadId}".` }
    }
    const rawRepo =
      typeof req.repo === "string" && req.repo.trim().length > 0 ? req.repo.trim() : undefined
    let targetRepoDir = ""
    const threadDir = path.join(worktreeRoot, threadId)
    if (rawRepo !== undefined) {
      const parsedRepo = parseWorktreeRepoSlug(rawRepo)
      if (!parsedRepo.ok) return { ok: false, code: "invalid_repo", error: parsedRepo.error }
      targetRepoDir = parsedRepo.repoDir
    } else {
      const tdCheck = checkManagedWorktreeContainment(threadDir, worktreeRoot, { requireExisting: true })
      if (!tdCheck.ok) {
        return { ok: false, code: "not_found", error: `No managed worktree found for thread "${threadId}".` }
      }
      let repoNames = []
      try {
        repoNames = fs
          .readdirSync(tdCheck.canonicalTarget, { withFileTypes: true })
          .filter((e) => !e.name.startsWith(".") && (e.isDirectory() || e.isSymbolicLink()))
          .map((e) => e.name)
      } catch {
        repoNames = []
      }
      if (repoNames.length === 0) {
        return { ok: false, code: "not_found", error: `No managed worktree found for thread "${threadId}".` }
      }
      if (repoNames.length > 1) {
        return {
          ok: false,
          code: "ambiguous_worktree",
          error: `Thread "${threadId}" has multiple worktrees (${repoNames.join(", ")}); specify --repo.`
        }
      }
      targetRepoDir = repoNames[0]
    }

    const candidatePath = path.join(threadDir, targetRepoDir)
    let st
    try {
      st = fs.lstatSync(candidatePath)
    } catch {
      return {
        ok: false,
        code: "not_found",
        error: `Managed worktree not found for thread "${threadId}" (${targetRepoDir}).`
      }
    }
    if (st.isSymbolicLink()) {
      return {
        ok: false,
        code: "outside_worktree_root",
        error: `Refused symlink at managed worktree path for thread "${threadId}".`
      }
    }
    const contain = checkManagedWorktreeContainment(candidatePath, worktreeRoot, { requireExisting: true })
    if (!contain.ok) {
      return {
        ok: false,
        code: "outside_worktree_root",
        error: contain.reason || "Worktree path escapes managed worktree root."
      }
    }
    const info = await inspectManagedWorktree(threadId, targetRepoDir, candidatePath, worktreeRoot)
    if (!info) {
      return {
        ok: false,
        code: "not_found",
        error: `Directory "${candidatePath}" is not a valid git worktree.`
      }
    }
    return {
      ok: true,
      action: "status",
      threadId: info.threadId,
      repo: info.repo,
      repoDir: info.repoDir,
      baseRepo: info.baseRepo,
      worktreePath: info.worktreePath,
      branch: info.branch,
      head: info.head,
      dirty: info.dirty,
      status: info.status
    }
  }

  if (req.action === "remove") {
    const threadId = typeof req.threadId === "string" ? req.threadId.trim() : ""
    if (!isValidWorktreeThreadId(threadId)) {
      return { ok: false, code: "invalid_thread_id", error: `Invalid threadId "${threadId}".` }
    }
    const rawRepo =
      typeof req.repo === "string" && req.repo.trim().length > 0 ? req.repo.trim() : undefined
    const threadDir = path.join(worktreeRoot, threadId)
    let tdStat
    try {
      tdStat = fs.lstatSync(threadDir)
    } catch {
      return { ok: false, code: "not_found", error: `No managed worktree directory found for thread "${threadId}".` }
    }
    if (tdStat.isSymbolicLink() || !tdStat.isDirectory()) {
      return {
        ok: false,
        code: "outside_worktree_root",
        error: `Refused non-directory or symlink thread worktree path for "${threadId}".`
      }
    }
    const tdContain = checkManagedWorktreeContainment(threadDir, worktreeRoot, { requireExisting: true })
    if (!tdContain.ok) {
      return { ok: false, code: "outside_worktree_root", error: tdContain.reason || "Thread dir escaped root." }
    }

    const targets = []
    if (rawRepo !== undefined) {
      const parsedRepo = parseWorktreeRepoSlug(rawRepo)
      if (!parsedRepo.ok) return { ok: false, code: "invalid_repo", error: parsedRepo.error }
      targets.push(parsedRepo.repoDir)
    } else {
      for (const entry of fs.readdirSync(tdContain.canonicalTarget, { withFileTypes: true })) {
        if (entry.name.startsWith(".")) continue
        targets.push(entry.name)
      }
    }

    if (targets.length === 0) {
      return { ok: false, code: "not_found", error: `No managed worktrees found for thread "${threadId}".` }
    }

    const removed = []
    for (const repoDir of targets) {
      const candidatePath = path.join(tdContain.canonicalTarget, repoDir)
      let st
      try {
        st = fs.lstatSync(candidatePath)
      } catch {
        return {
          ok: false,
          code: "not_found",
          error: `Managed worktree not found for thread "${threadId}" (${repoDir}).`
        }
      }
      if (st.isSymbolicLink()) {
        return {
          ok: false,
          code: "outside_worktree_root",
          error: `Refused to remove symlink at "${candidatePath}".`
        }
      }
      const wtContain = checkManagedWorktreeContainment(candidatePath, worktreeRoot, { requireExisting: true })
      if (!wtContain.ok) {
        return {
          ok: false,
          code: "outside_worktree_root",
          error: wtContain.reason || "Worktree target escaped managed root."
        }
      }
      if (!isDisjointFromMainCheckouts(wtContain.canonicalTarget, realRoots)) {
        return {
          ok: false,
          code: "outside_worktree_root",
          error: "Refused to remove a path overlapping an admitted main checkout."
        }
      }

      const baseRepo = await resolveBaseRepoFromWorktree(wtContain.canonicalTarget)
      let gitRemoved = false
      if (baseRepo && fs.existsSync(baseRepo)) {
        const rmRes = await execGit([
          "-C",
          baseRepo,
          "worktree",
          "remove",
          "--force",
          wtContain.canonicalTarget
        ])
        gitRemoved = rmRes.ok
        if (!gitRemoved) {
          await execGit(["-C", baseRepo, "worktree", "prune"])
        }
      }
      if (!gitRemoved && fs.existsSync(wtContain.canonicalTarget)) {
        fs.rmSync(wtContain.canonicalTarget, { recursive: true, force: true })
        if (baseRepo && fs.existsSync(baseRepo)) {
          await execGit(["-C", baseRepo, "worktree", "prune"])
        }
      }
      onRevokeWorktree?.(wtContain.canonicalTarget)
      removed.push({ repoDir, worktreePath: wtContain.canonicalTarget, baseRepo })
    }

    let removedThreadDir = false
    try {
      const remaining = fs.readdirSync(tdContain.canonicalTarget)
      if (remaining.length === 0) {
        fs.rmdirSync(tdContain.canonicalTarget)
        removedThreadDir = true
      }
    } catch {
      // best-effort empty dir cleanup
    }

    return {
      ok: true,
      action: "remove",
      threadId,
      removed,
      removedThreadDir
    }
  }

  return {
    ok: false,
    code: "invalid_request",
    error: `Unsupported desktop worktree action: ${String(req.action ?? "")}`
  }
}

/**
 * Intercepts `__oa_worktree__ <json>` commands strictly in-process (never via `/bin/sh`).
 * Returns `null` for normal shell commands.
 */
export const executeDesktopWorktreeCommand = async (
  command,
  { realRoots = [], worktreeOpts = undefined, onAdmitWorktree = undefined, onRevokeWorktree = undefined } = {}
) => {
  if (typeof command !== "string" || !command.startsWith(DESKTOP_WORKTREE_COMMAND_PREFIX)) {
    return null
  }
  const startedAt = Date.now()
  const rawJson = command.slice(DESKTOP_WORKTREE_COMMAND_PREFIX.length).trim()
  let parsed
  try {
    parsed = JSON.parse(rawJson)
  } catch {
    const errRes = {
      ok: false,
      code: "invalid_request",
      error: "Malformed JSON payload for __oa_worktree__ command."
    }
    return {
      refused: false,
      status: "completed",
      exitCode: 1,
      signal: null,
      stdout: `${JSON.stringify(errRes)}\n`,
      stderr: "",
      truncated: false,
      durationMs: Date.now() - startedAt
    }
  }
  const response = await handleDesktopWorktreeRequest(parsed, {
    realRoots,
    worktreeOpts,
    onAdmitWorktree,
    onRevokeWorktree
  })
  return {
    refused: false,
    status: "completed",
    exitCode: response.ok ? 0 : 1,
    signal: null,
    stdout: `${JSON.stringify(response)}\n`,
    stderr: "",
    truncated: false,
    durationMs: Date.now() - startedAt
  }
}

// ---- In-process Desktop Workspace Inspector reader (read-only, strictly confined to thread worktree / admitted root) ----

const WS_SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  ".vercel",
  ".vite",
  "dist",
  ".next",
  "target"
])
const WS_MAX_TREE_ENTRIES = 200
const WS_MAX_FILE_BYTES = 160 * 1024
const WS_MAX_WRITE_BYTES = 160 * 1024
const WS_MAX_DIFF_BYTES = 192 * 1024
const WS_MAX_COMMITS = 100
const WS_CHECKPOINT_REF_PREFIX = "refs/openagents/checkpoints/"
const WS_CHECKPOINT_BASELINE_TURN = "baseline"
const WS_CHECKPOINT_SEG_RE = /^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,95}$/
const WS_BRANCH_REF_RE = /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,127}$/
const WS_COMMIT_SHA_RE = /^[0-9a-f]{7,64}$/i
const WS_MAX_UNTRACKED_FILES = 100
const WS_MAX_UNTRACKED_FILE_BYTES = 48 * 1024
const WS_MAX_RESPONSE_JSON_BYTES = 240 * 1024
// Leave 1 byte for the trailing `\n` appended by executeDesktopWorkspaceCommand so
// `Buffer.byteLength(outcome.stdout, "utf8") <= WS_MAX_RESPONSE_JSON_BYTES` holds strictly.
const WS_INLINE_JSON_TARGET_BYTES = WS_MAX_RESPONSE_JSON_BYTES - 1
const WS_MAX_REPOS = 16
const WS_GIT_TIMEOUT_MS = 8_000
const WS_GIT_MAX_BUFFER_BYTES = 2 * 1024 * 1024
const WS_GIT_EMPTY_TREE_HASH = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"
const WS_SESSION_ID_RE = /^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,63}$/
const WS_CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/
const WS_DRIVE_PREFIX_RE = /^[a-zA-Z]:/
const WS_CANONICAL_GIT_DIFF_FLAGS = [
  "-c",
  "core.quotepath=false",
  "-c",
  "diff.suppressBlankEmpty=false",
  "-c",
  "core.fsmonitor=false",
  "diff",
  "--find-renames",
  "--no-color",
  "--no-ext-diff",
  "--no-textconv",
  "--submodule=short",
  "--src-prefix=a/",
  "--dst-prefix=b/"
]

const wsIsGitMetadataName = (segment) => {
  const name = (String(segment || "").split(":")[0] ?? "").replace(/[. ]+$/, "").toUpperCase()
  return name === ".GIT" || name === "GIT~1"
}

const wsHasGitMetadataSegment = (posixRel) => {
  if (!posixRel) return false
  for (const seg of posixRel.split("/")) {
    if (seg.length > 0 && wsIsGitMetadataName(seg)) return true
  }
  return false
}

const wsIsValidSessionId = (raw) =>
  typeof raw === "string" && WS_SESSION_ID_RE.test(raw) && !raw.includes("..")

const wsTryDecodeUriOnce = (value) => {
  try {
    return decodeURIComponent(value)
  } catch {
    return null
  }
}

const wsCheckRawPathViolations = (candidate) => {
  if (candidate.includes("\0") || WS_CONTROL_CHAR_RE.test(candidate)) {
    return {
      ok: false,
      status: 400,
      code: "invalid_path",
      error: "Path contains invalid control characters"
    }
  }
  if (candidate.includes("\\")) {
    return {
      ok: false,
      status: 400,
      code: "invalid_path",
      error: "Backslashes are not permitted in workspace paths"
    }
  }
  if (
    candidate.startsWith("/") ||
    WS_DRIVE_PREFIX_RE.test(candidate) ||
    candidate === "~" ||
    candidate.startsWith("~/")
  ) {
    return {
      ok: false,
      status: 403,
      code: "path_forbidden",
      error: "Absolute or home-relative paths are forbidden"
    }
  }
  for (const seg of candidate.split("/")) {
    if (seg === "..") {
      return {
        ok: false,
        status: 403,
        code: "path_forbidden",
        error: "Path traversal ('..') is forbidden"
      }
    }
    if (seg.length > 0 && wsIsGitMetadataName(seg)) {
      return {
        ok: false,
        status: 403,
        code: "path_forbidden",
        error: "Access to .git metadata is forbidden"
      }
    }
  }
  return null
}

const wsValidateRelativePath = (raw, { allowEmpty = false } = {}) => {
  if (typeof raw !== "string") {
    return { ok: false, status: 400, code: "invalid_path", error: "Path must be a string" }
  }
  if (raw.includes("\0") || WS_CONTROL_CHAR_RE.test(raw)) {
    return {
      ok: false,
      status: 400,
      code: "invalid_path",
      error: "Path contains invalid control characters"
    }
  }
  if (raw.includes("\\")) {
    return {
      ok: false,
      status: 400,
      code: "invalid_path",
      error: "Backslashes are not permitted in workspace paths"
    }
  }
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    if (allowEmpty) return { ok: true, path: "" }
    return { ok: false, status: 400, code: "invalid_path", error: "File path is required" }
  }
  const directErr = wsCheckRawPathViolations(trimmed)
  if (directErr) return directErr
  if (trimmed.includes("%")) {
    const decoded = wsTryDecodeUriOnce(trimmed)
    if (decoded !== null && decoded !== trimmed) {
      const decodedErr = wsCheckRawPathViolations(decoded)
      if (decodedErr) return decodedErr
    }
  }
  const segments = trimmed.split("/").filter((s) => s.length > 0 && s !== ".")
  if (segments.length === 0) {
    if (allowEmpty) return { ok: true, path: "" }
    return { ok: false, status: 400, code: "invalid_path", error: "File path is required" }
  }
  return { ok: true, path: segments.join("/") }
}

const wsIsInsideRealRoot = (realRoot, realPath, { allowEqual = false } = {}) => {
  const rel = path.relative(realRoot, realPath)
  if (rel === "") return allowEqual
  return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
}

const wsInferLanguage = (filePath) => {
  const ext = path.extname(filePath).toLowerCase().replace(/^\./, "")
  switch (ext) {
    case "ts":
    case "mts":
    case "cts":
      return "typescript"
    case "js":
    case "mjs":
    case "cjs":
      return "javascript"
    case "json":
      return "json"
    case "css":
      return "css"
    case "html":
      return "html"
    case "md":
    case "mdx":
      return "markdown"
    case "sql":
      return "sql"
    case "sh":
    case "zsh":
      return "bash"
    case "coax":
      return "coax"
    case "yml":
    case "yaml":
      return "yaml"
    case "toml":
      return "toml"
    default:
      return ext || "text"
  }
}

const wsParseGitUnifiedDiff = (raw) => {
  const files = []
  const chunks = String(raw || "")
    .split(/^diff --git /m)
    .filter((c) => c.trim().length > 0)
  for (const chunk of chunks) {
    const fullPatch = `diff --git ${chunk}`.trimEnd()
    const lines = fullPatch.split("\n")
    const header = lines[0] ?? ""
    const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(header)
    let filePath = m ? m[2] : "unknown"
    let status = "modified"
    if (fullPatch.includes("\nnew file mode ")) status = "added"
    else if (fullPatch.includes("\ndeleted file mode ")) status = "deleted"
    else if (fullPatch.includes("\nrename from ")) status = "renamed"

    let plusPath = null
    let minusPath = null
    let renameToPath = null
    let additions = 0
    let deletions = 0
    for (const line of lines) {
      if (line.startsWith("+++ b/")) plusPath = line.slice(6)
      else if (line.startsWith("--- a/")) minusPath = line.slice(6)
      else if (line.startsWith("rename to ")) renameToPath = line.slice(10)
      else if (line.startsWith("+") && !line.startsWith("+++")) additions += 1
      else if (line.startsWith("-") && !line.startsWith("---")) deletions += 1
    }
    if (status === "renamed" && renameToPath) filePath = renameToPath
    else if (status === "deleted" && minusPath) filePath = minusPath
    else if (plusPath) filePath = plusPath
    files.push({ path: filePath, status, additions, deletions, patch: fullPatch })
  }
  return files
}

const wsParseGitNameStatusZ = (raw, truncated = false) => {
  const out = new Map()
  if (!raw) return out
  const tokens = String(raw).split("\0")
  if (tokens.length > 0) tokens.pop()
  if (truncated && tokens.length > 0) tokens.pop()
  let i = 0
  while (i < tokens.length) {
    const code = tokens[i] ?? ""
    i += 1
    if (!code) continue
    if (code.startsWith("R") || code.startsWith("C")) {
      const oldPath = tokens[i]
      const newPath = tokens[i + 1]
      i += 2
      if (oldPath !== undefined && newPath) {
        out.set(newPath, code.startsWith("R") ? "renamed" : "added")
      }
    } else {
      const filePath = tokens[i]
      i += 1
      if (filePath) {
        if (code === "A") out.set(filePath, "added")
        else if (code === "D") out.set(filePath, "deleted")
        else out.set(filePath, "modified")
      }
    }
  }
  return out
}

const wsParseGitNumstatZ = (raw, { truncated = false, statusByPath = null } = {}) => {
  const out = []
  if (!raw) return out
  const tokens = String(raw).split("\0")
  if (tokens.length > 0) tokens.pop()
  if (truncated && tokens.length > 0) tokens.pop()
  let i = 0
  while (i < tokens.length) {
    const token = tokens[i] ?? ""
    i += 1
    const firstTab = token.indexOf("\t")
    if (firstTab < 0) continue
    const secondTab = token.indexOf("\t", firstTab + 1)
    if (secondTab < 0) continue
    const addRaw = token.slice(0, firstTab)
    const delRaw = token.slice(firstTab + 1, secondTab)
    const rest = token.slice(secondTab + 1)
    const additions = addRaw === "-" ? 0 : Number.parseInt(addRaw, 10) || 0
    const deletions = delRaw === "-" ? 0 : Number.parseInt(delRaw, 10) || 0
    if (rest.length > 0) {
      const status = statusByPath?.get(rest) ?? "modified"
      out.push({ path: rest, status, additions, deletions })
    } else {
      const oldPath = tokens[i]
      const newPath = tokens[i + 1]
      i += 2
      if (oldPath !== undefined && newPath) {
        const status = statusByPath?.get(newPath) ?? "renamed"
        out.push({ path: newPath, status, additions, deletions })
      }
    }
  }
  return out
}

const wsBuildSyntheticUntrackedPatch = (relPath, content, truncated = false) => {
  const normalized = content.replace(/\r\n/g, "\n")
  if (normalized.length === 0) {
    return {
      additions: 0,
      patch: [
        `diff --git a/${relPath} b/${relPath}`,
        "new file mode 100644",
        "--- /dev/null",
        `+++ b/${relPath}`
      ].join("\n")
    }
  }
  const hasTrailingNewline = normalized.endsWith("\n")
  const rawLines = hasTrailingNewline
    ? normalized.slice(0, -1).split("\n")
    : normalized.split("\n")
  const header = [
    `diff --git a/${relPath} b/${relPath}`,
    "new file mode 100644",
    "--- /dev/null",
    `+++ b/${relPath}`,
    `@@ -0,0 +1,${rawLines.length} @@`
  ]
  const body = rawLines.map((line) => `+${line}`)
  if (!hasTrailingNewline && !truncated) {
    body.push("\\ No newline at end of file")
  }
  return { additions: rawLines.length, patch: [...header, ...body].join("\n") }
}

const wsBuildBinaryUntrackedPatch = (relPath) =>
  [
    `diff --git a/${relPath} b/${relPath}`,
    "new file mode 100644",
    `Binary files /dev/null and b/${relPath} differ`
  ].join("\n")

const wsPrefixDiffPatch = (repoDir, patch) => {
  if (!repoDir) return patch
  const prefix = `${repoDir}/`
  return patch
    .split("\n")
    .map((line) => {
      if (line.startsWith("diff --git a/")) {
        const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(line)
        return m ? `diff --git a/${prefix}${m[1]} b/${prefix}${m[2]}` : line
      }
      if (line.startsWith("--- a/")) return `--- a/${prefix}${line.slice(6)}`
      if (line.startsWith("+++ b/")) return `+++ b/${prefix}${line.slice(6)}`
      if (line.startsWith("rename from ")) return `rename from ${prefix}${line.slice(12)}`
      if (line.startsWith("rename to ")) return `rename to ${prefix}${line.slice(10)}`
      if (line.startsWith("Binary files ")) {
        const m = /^Binary files (\/dev\/null|a\/.+?) and (\/dev\/null|b\/.+?) differ$/.exec(line)
        if (m) {
          const left = m[1].startsWith("a/") ? `a/${prefix}${m[1].slice(2)}` : m[1]
          const right = m[2].startsWith("b/") ? `b/${prefix}${m[2].slice(2)}` : m[2]
          return `Binary files ${left} and ${right} differ`
        }
      }
      return line
    })
    .join("\n")
}

const wsGitEnv = () =>
  buildSanitizedDesktopChildEnv(process.env, {
    GIT_TERMINAL_PROMPT: "0",
    GIT_ASKPASS: "",
    GCM_INTERACTIVE: "never",
    SSH_ASKPASS: "",
    SSH_ASKPASS_REQUIRE: "never",
    SSH_CONNECTION: "1"
  })

const wsRunGit = (cwd, args, opts = {}) =>
  new Promise((resolve) => {
    execFile(
      "git",
      args,
      {
        cwd,
        timeout: opts.timeoutMs ?? WS_GIT_TIMEOUT_MS,
        maxBuffer: WS_GIT_MAX_BUFFER_BYTES,
        env: opts.env ?? wsGitEnv()
      },
      (err, stdout, stderr) => {
        const out = typeof stdout === "string" ? stdout : String(stdout ?? "")
        const errOut = typeof stderr === "string" ? stderr : String(stderr ?? "")
        if (err) resolve({ ok: false, stdout: out, stderr: errOut || err.message, exitCode: 1 })
        else resolve({ ok: true, stdout: out, stderr: errOut, exitCode: 0 })
      }
    )
  })

const wsIsValidCheckpointSeg = (raw) =>
  typeof raw === "string" && WS_CHECKPOINT_SEG_RE.test(raw) && !raw.includes("..") && !raw.endsWith(".") && !raw.endsWith(".lock")

const wsBuildCheckpointRef = (threadId, turnId) =>
  wsIsValidSessionId(threadId) && wsIsValidCheckpointSeg(turnId)
    ? `${WS_CHECKPOINT_REF_PREFIX}${threadId}/${turnId}`
    : null

const wsParseCheckpointRef = (ref) => {
  if (typeof ref !== "string" || !ref.startsWith(WS_CHECKPOINT_REF_PREFIX)) return null
  const parts = ref.slice(WS_CHECKPOINT_REF_PREFIX.length).split("/")
  if (parts.length !== 2) return null
  if (!wsIsValidSessionId(parts[0]) || !wsIsValidCheckpointSeg(parts[1])) return null
  return { threadId: parts[0], turnId: parts[1] }
}

const wsIsValidGitBranchOrRef = (raw) => {
  if (typeof raw !== "string" || raw !== raw.trim()) return false
  if (raw === "HEAD") return true
  if (raw.startsWith(WS_CHECKPOINT_REF_PREFIX)) return wsParseCheckpointRef(raw) !== null
  if (!WS_BRANCH_REF_RE.test(raw)) return false
  if (raw.includes("..") || raw.includes("//") || raw.includes("@{")) return false
  if (raw.endsWith("/") || raw.endsWith(".") || raw.endsWith(".lock")) return false
  for (const part of raw.split("/")) {
    if (!part || part.startsWith(".") || part.startsWith("-") || part.endsWith(".lock")) return false
  }
  return true
}

const wsRunGitStreaming = (cwd, args, opts = {}) =>
  new Promise((resolve) => {
    const child = spawn("git", [...args], {
      cwd,
      env: opts.env ?? wsGitEnv(),
      stdio: ["ignore", "pipe", "pipe"]
    })
    const lines = []
    const stdoutChunks = []
    const stderrChunks = []
    let stdoutBuf = ""
    let stderrBuf = ""
    let settled = false
    let timedOut = false

    const pushLine = (stream, rawText) => {
      const text = String(rawText || "").replace(/\r$/, "")
      if (!text) return
      const m = /\b(pre-commit|prepare-commit-msg|commit-msg|post-commit|pre-push|pre-rebase|husky)\b/i.exec(text)
      const hookName = m?.[1]?.toLowerCase() ?? opts.defaultHookName
      if (lines.length < 300) {
        lines.push({ stream, text, ...(hookName ? { hookName } : {}), timestampMs: Date.now() })
      }
    }

    const drain = (stream, incoming, buf) => {
      const parts = (buf + incoming).split("\n")
      const rem = parts.pop() ?? ""
      for (const p of parts) pushLine(stream, p)
      return rem
    }

    const timer = setTimeout(() => {
      timedOut = true
      try { child.kill("SIGTERM") } catch { /* ignore */ }
    }, opts.timeoutMs ?? 60_000)
    timer.unref?.()

    child.stdout.on("data", (chunk) => {
      const s = chunk.toString("utf8")
      stdoutChunks.push(s)
      stdoutBuf = drain("stdout", s, stdoutBuf)
    })
    child.stderr.on("data", (chunk) => {
      const s = chunk.toString("utf8")
      stderrChunks.push(s)
      stderrBuf = drain("stderr", s, stderrBuf)
    })

    const finish = (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (stdoutBuf) pushLine("stdout", stdoutBuf)
      if (stderrBuf) pushLine("stderr", stderrBuf)
      resolve({
        ok: !timedOut && code === 0,
        exitCode: timedOut ? 124 : code,
        stdout: stdoutChunks.join(""),
        stderr: timedOut ? `${stderrChunks.join("")}\nGit command timed out.` : stderrChunks.join(""),
        lines
      })
    }

    child.on("error", (err) => {
      pushLine("stderr", err.message)
      finish(1)
    })
    child.on("close", (code, signal) => finish(signal !== null ? 1 : (code ?? 1)))
  })

const wsGetHeadAndBranch = async (realRepoRoot) => {
  const symBranch = await wsRunGit(realRepoRoot, ["symbolic-ref", "--quiet", "--short", "HEAD"])
  let branch = symBranch.ok ? symBranch.stdout.trim() : ""
  if (!branch) {
    const revBranch = await wsRunGit(realRepoRoot, ["rev-parse", "--abbrev-ref", "HEAD"])
    branch = revBranch.ok ? revBranch.stdout.trim() : ""
  }
  const headRes = await wsRunGit(realRepoRoot, ["rev-parse", "--verify", "--quiet", "HEAD"])
  const hasHead = headRes.ok && headRes.stdout.trim().length > 0
  return { branch, headSha: hasHead ? headRes.stdout.trim() : "", hasHead }
}

const wsListRepoCommits = async (realRepoRoot, limit = WS_MAX_COMMITS) => {
  const capped = Math.max(1, Math.min(WS_MAX_COMMITS, limit))
  const res = await wsRunGit(realRepoRoot, [
    "-c", "core.quotepath=false", "log", "-n", String(capped),
    "--format=%H%x1f%h%x1f%s%x1f%an%x1f%at"
  ])
  if (!res.ok || !res.stdout.trim()) return []
  const commits = []
  for (const line of res.stdout.split("\n")) {
    if (!line.trim()) continue
    const parts = line.split("\x1f")
    const sha = (parts[0] || "").trim()
    if (!sha) continue
    commits.push({
      sha,
      shortSha: (parts[1] || sha.slice(0, 7)).trim(),
      subject: (parts[2] || "").trim(),
      authorName: (parts[3] || "").trim(),
      authoredAtMs: (Number.parseInt(parts[4] || "0", 10) || 0) * 1000
    })
  }
  return commits
}

const wsDetectBaseRefs = async (realRepoRoot) => {
  const candidates = []
  const seen = new Set()
  const push = (r) => {
    const c = String(r || "").trim()
    if (c && !seen.has(c)) {
      seen.add(c)
      candidates.push(c)
    }
  }
  let defaultBranch = ""
  const originHead = await wsRunGit(realRepoRoot, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"])
  if (originHead.ok && originHead.stdout.trim()) {
    const full = originHead.stdout.trim()
    push(full)
    defaultBranch = full.startsWith("origin/") ? full.slice(7) : full
    push(defaultBranch)
  }
  for (const probe of ["origin/main", "main", "origin/master", "master", "origin/develop", "develop"]) {
    const exists = await wsRunGit(realRepoRoot, ["rev-parse", "--verify", "--quiet", `${probe}^{commit}`])
    if (exists.ok) {
      push(probe)
      if (!defaultBranch) defaultBranch = probe.startsWith("origin/") ? probe.slice(7) : probe
    }
  }
  const refs = await wsRunGit(realRepoRoot, [
    "for-each-ref", "--count=20", "--sort=-committerdate", "--format=%(refname:short)",
    "refs/heads", "refs/remotes/origin"
  ])
  if (refs.ok) {
    for (const line of refs.stdout.split("\n")) {
      const r = line.trim()
      if (!r || r === "origin/HEAD" || r === "origin") continue
      push(r)
    }
  }
  if (!defaultBranch) {
    const info = await wsGetHeadAndBranch(realRepoRoot)
    defaultBranch = info.branch || "main"
  }
  return { defaultBranch, availableBaseRefs: candidates.slice(0, 20) }
}

const wsCaptureGitCheckpointAtRoot = async (realRoot, { threadId, turnId, isBaseline = false }) => {
  const effectiveTurnId = isBaseline ? WS_CHECKPOINT_BASELINE_TURN : turnId
  const ref = wsBuildCheckpointRef(threadId, effectiveTurnId)
  if (!ref) {
    return { ok: false, status: 400, code: "invalid_path", error: "Invalid threadId or turnId for checkpoint." }
  }
  const baselineRef = wsBuildCheckpointRef(threadId, WS_CHECKPOINT_BASELINE_TURN)
  const repoDirs = await wsDiscoverGitRepos(realRoot)
  const capturedAtMs = Date.now()
  if (repoDirs.length === 0) {
    return {
      ok: true,
      action: "checkpoint_capture",
      data: {
        threadId,
        turnId: effectiveTurnId,
        ref,
        ...(!isBaseline && baselineRef ? { baselineRef } : {}),
        capturedAtMs,
        status: "missing",
        source: "desktop_host",
        repos: []
      }
    }
  }
  const repos = []
  for (const repoDir of repoDirs) {
    const repoPath = repoDir ? path.join(realRoot, repoDir) : realRoot
    let realRepoRoot
    try { realRepoRoot = await fs.promises.realpath(repoPath) } catch { continue }
    if (!wsIsInsideRealRoot(realRoot, realRepoRoot, { allowEqual: repoDir === "" })) continue
    const { branch, headSha, hasHead } = await wsGetHeadAndBranch(realRepoRoot)
    const tmpIndex = path.join(os.tmpdir(), `oa-dckpt-${randomBytes(10).toString("hex")}.idx`)
    const idxEnv = buildSanitizedDesktopChildEnv(process.env, {
      GIT_TERMINAL_PROMPT: "0",
      GIT_ASKPASS: "",
      GCM_INTERACTIVE: "never",
      SSH_CONNECTION: "1",
      GIT_AUTHOR_NAME: "OpenAgents Checkpoint",
      GIT_AUTHOR_EMAIL: "checkpoint@openagents.com",
      GIT_COMMITTER_NAME: "OpenAgents Checkpoint",
      GIT_COMMITTER_EMAIL: "checkpoint@openagents.com",
      GIT_INDEX_FILE: tmpIndex
    })
    try {
      const addRes = await wsRunGit(realRepoRoot, ["-c", "core.fsmonitor=false", "add", "-A"], { env: idxEnv })
      if (!addRes.ok) continue
      const treeRes = await wsRunGit(realRepoRoot, ["write-tree"], { env: idxEnv })
      if (!treeRes.ok || !treeRes.stdout.trim()) continue
      const treeSha = treeRes.stdout.trim()
      const commitArgs = hasHead
        ? ["commit-tree", treeSha, "-p", headSha, "-m", `OpenAgents checkpoint ${threadId}/${effectiveTurnId}`]
        : ["commit-tree", treeSha, "-m", `OpenAgents checkpoint ${threadId}/${effectiveTurnId}`]
      const commitRes = await wsRunGit(realRepoRoot, commitArgs, { env: idxEnv })
      if (!commitRes.ok || !commitRes.stdout.trim()) continue
      const commitSha = commitRes.stdout.trim()
      const upd = await wsRunGit(realRepoRoot, ["update-ref", ref, commitSha])
      if (!upd.ok) continue

      let statBase = hasHead ? headSha : WS_GIT_EMPTY_TREE_HASH
      let repoBaselineRef
      if (!isBaseline && baselineRef) {
        const hasBase = (await wsRunGit(realRepoRoot, ["rev-parse", "--verify", "--quiet", `${baselineRef}^{commit}`])).ok
        if (hasBase) {
          statBase = baselineRef
          repoBaselineRef = baselineRef
        }
      }
      const numstat = await wsRunGit(realRepoRoot, [
        "-c", "core.quotepath=false", "-c", "core.fsmonitor=false",
        "diff", "--numstat", "-z", statBase, commitSha, "--"
      ])
      const entries = numstat.ok ? wsParseGitNumstatZ(numstat.stdout) : []
      let additions = 0
      let deletions = 0
      for (const e of entries) {
        additions += e.additions
        deletions += e.deletions
      }
      repos.push({
        dir: repoDir || ".",
        ref,
        commitSha,
        headSha,
        branch,
        ...(repoBaselineRef ? { baselineRef: repoBaselineRef } : {}),
        fileCount: entries.length,
        additions,
        deletions
      })
    } finally {
      await fs.promises.rm(tmpIndex, { force: true }).catch(() => undefined)
    }
  }
  return {
    ok: true,
    action: "checkpoint_capture",
    data: {
      threadId,
      turnId: effectiveTurnId,
      ref,
      ...(!isBaseline && baselineRef ? { baselineRef } : {}),
      capturedAtMs,
      status: repos.length > 0 ? "ready" : "missing",
      source: "desktop_host",
      repos
    }
  }
}

const wsListGitCheckpointsAtRoot = async (realRoot, threadId) => {
  const repoDirs = await wsDiscoverGitRepos(realRoot)
  if (repoDirs.length === 0) return []
  const prefix = `${WS_CHECKPOINT_REF_PREFIX}${threadId}/`
  const byRef = new Map()
  for (const repoDir of repoDirs) {
    const repoPath = repoDir ? path.join(realRoot, repoDir) : realRoot
    let realRepoRoot
    try { realRepoRoot = await fs.promises.realpath(repoPath) } catch { continue }
    if (!wsIsInsideRealRoot(realRoot, realRepoRoot, { allowEqual: repoDir === "" })) continue
    const { branch, headSha } = await wsGetHeadAndBranch(realRepoRoot)
    const listRes = await wsRunGit(realRepoRoot, [
      "for-each-ref", "--sort=committerdate",
      "--format=%(refname)%09%(objectname)%09%(committerdate:unix)",
      prefix
    ])
    if (!listRes.ok || !listRes.stdout.trim()) continue
    for (const line of listRes.stdout.split("\n")) {
      const trimmed = line.trim()
      if (!trimmed) continue
      const [refName, commitSha, unixStr] = trimmed.split("\t")
      if (!refName || !commitSha) continue
      const parsed = wsParseCheckpointRef(refName)
      if (!parsed || parsed.threadId !== threadId) continue
      const tsMs = (Number.parseInt(unixStr || "0", 10) || 0) * 1000
      let bucket = byRef.get(refName)
      if (!bucket) {
        bucket = { turnId: parsed.turnId, capturedAtMs: tsMs, repos: [] }
        byRef.set(refName, bucket)
      }
      if (tsMs > bucket.capturedAtMs) bucket.capturedAtMs = tsMs
      bucket.repos.push({ dir: repoDir || ".", ref: refName, commitSha, headSha, branch })
    }
  }
  const sorted = Array.from(byRef.entries()).sort((a, b) => {
    if (a[1].turnId === WS_CHECKPOINT_BASELINE_TURN) return -1
    if (b[1].turnId === WS_CHECKPOINT_BASELINE_TURN) return 1
    return a[1].capturedAtMs - b[1].capturedAtMs
  })
  const baseRef = wsBuildCheckpointRef(threadId, WS_CHECKPOINT_BASELINE_TURN)
  const hasBase = baseRef ? byRef.has(baseRef) : false
  let ord = 0
  return sorted.map(([ref, item]) => {
    const isBase = item.turnId === WS_CHECKPOINT_BASELINE_TURN
    const first = item.repos[0]
    return {
      turnId: item.turnId,
      ordinal: isBase ? 0 : ++ord,
      ref,
      ...(hasBase && !isBase && baseRef ? { baselineRef: baseRef } : {}),
      status: "ready",
      capturedAtMs: item.capturedAtMs,
      ...(first?.branch ? { branch: first.branch } : {}),
      ...(first?.headSha ? { headSha: first.headSha } : {}),
      repos: item.repos
    }
  })
}

const wsGetGitStatusAtRoot = async (realRoot, repoDir) => {
  const allRepoDirs = await wsDiscoverGitRepos(realRoot)
  if (allRepoDirs.length === 0) {
    return {
      cwd: realRoot,
      isGitRepo: false,
      branch: "",
      defaultBranch: "main",
      ahead: 0,
      behind: 0,
      aheadOfDefault: 0,
      clean: true,
      hasWorkingTreeChanges: false,
      hasPrimaryRemote: false,
      isDefaultBranch: false,
      isWorktree: false,
      branches: [],
      repos: [],
      source: "desktop_host"
    }
  }
  let targetDir = allRepoDirs[0]
  if (repoDir && repoDir.trim() && repoDir.trim() !== ".") {
    const v = wsValidateRelativePath(repoDir, { allowEmpty: false })
    if (v.ok && allRepoDirs.includes(v.path)) targetDir = v.path
  }
  const repoPath = targetDir ? path.join(realRoot, targetDir) : realRoot
  const realRepoRoot = await fs.promises.realpath(repoPath)
  const { branch, hasHead } = await wsGetHeadAndBranch(realRepoRoot)
  const { defaultBranch } = await wsDetectBaseRefs(realRepoRoot)
  const stRes = await wsRunGit(realRepoRoot, ["-c", "core.quotepath=false", "status", "--porcelain"])
  const hasWorkingTreeChanges = stRes.ok && stRes.stdout.split("\n").some((l) => l.trim().length > 0)
  const upRes = await wsRunGit(realRepoRoot, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"])
  const upstream = upRes.ok && upRes.stdout.trim() ? upRes.stdout.trim() : undefined
  let ahead = 0
  let behind = 0
  if (upstream && hasHead) {
    const ab = await wsRunGit(realRepoRoot, ["rev-list", "--left-right", "--count", `${upstream}...HEAD`])
    if (ab.ok) {
      const parts = ab.stdout.trim().split(/\s+/)
      behind = Number.parseInt(parts[0] || "0", 10) || 0
      ahead = Number.parseInt(parts[1] || "0", 10) || 0
    }
  }
  let aheadOfDefault = 0
  if (hasHead && defaultBranch && branch !== defaultBranch) {
    const baseProbe = (await wsRunGit(realRepoRoot, ["rev-parse", "--verify", "--quiet", `origin/${defaultBranch}^{commit}`])).ok
      ? `origin/${defaultBranch}`
      : (await wsRunGit(realRepoRoot, ["rev-parse", "--verify", "--quiet", `${defaultBranch}^{commit}`])).ok
        ? defaultBranch
        : ""
    if (baseProbe) {
      const cnt = await wsRunGit(realRepoRoot, ["rev-list", "--count", `${baseProbe}..HEAD`])
      if (cnt.ok) aheadOfDefault = Number.parseInt(cnt.stdout.trim(), 10) || 0
    }
  }
  const remRes = await wsRunGit(realRepoRoot, ["remote"])
  const remotes = remRes.ok ? remRes.stdout.split("\n").map((s) => s.trim()).filter(Boolean) : []
  const gitEntry = await wsLstatSafe(path.join(realRepoRoot, ".git"))
  const isWorktree = gitEntry !== null && gitEntry.isFile()

  const branches = []
  const seen = new Set()
  const refRes = await wsRunGit(realRepoRoot, [
    "for-each-ref", "--sort=-committerdate",
    "--format=%(refname:short)%x1f%(refname)%x1f%(HEAD)%x1f%(upstream:short)",
    "refs/heads", "refs/remotes"
  ])
  if (refRes.ok) {
    for (const line of refRes.stdout.split("\n")) {
      if (!line.trim()) continue
      const [shortName, fullName, headMark, up] = line.split("\x1f")
      const name = (shortName || "").trim()
      if (!name || name === "origin/HEAD" || name.endsWith("/HEAD") || seen.has(name)) continue
      seen.add(name)
      const isRemote = (fullName || "").startsWith("refs/remotes/")
      branches.push({
        name,
        current: headMark?.trim() === "*" || (!isRemote && name === branch),
        isRemote,
        isDefault: name === defaultBranch || name === `origin/${defaultBranch}`,
        ...(up && up.trim() ? { upstream: up.trim() } : {})
      })
    }
  }

  const repoSummaries = []
  for (const dir of allRepoDirs) {
    const rPath = dir ? path.join(realRoot, dir) : realRoot
    const rReal = await fs.promises.realpath(rPath).catch(() => null)
    if (!rReal || !wsIsInsideRealRoot(realRoot, rReal, { allowEqual: dir === "" })) continue
    const info = await wsGetHeadAndBranch(rReal)
    const st = await wsRunGit(rReal, ["status", "--porcelain"])
    const count = st.ok ? st.stdout.split("\n").filter((l) => l.trim().length > 0).length : 0
    repoSummaries.push({ dir: dir || ".", branch: info.branch, clean: count === 0, fileCount: count })
  }

  return {
    cwd: realRepoRoot,
    isGitRepo: true,
    branch,
    defaultBranch,
    ...(upstream ? { upstream } : {}),
    ahead,
    behind,
    aheadOfDefault,
    clean: !hasWorkingTreeChanges,
    hasWorkingTreeChanges,
    hasPrimaryRemote: remotes.includes("origin") || remotes.length > 0,
    isDefaultBranch: branch === defaultBranch,
    isWorktree,
    ...(isWorktree ? { worktreePath: realRepoRoot } : {}),
    openPrState: "none",
    branches,
    repos: repoSummaries,
    source: "desktop_host"
  }
}

const wsRunGitBounded = (cwd, args, maxCaptureBytes) =>
  new Promise((resolve) => {
    let settled = false
    let killTimer = null
    const finish = (res) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (killTimer !== null) clearTimeout(killTimer)
      resolve(res)
    }

    const child = spawn("git", [...args], {
      cwd,
      env: wsGitEnv(),
      stdio: ["ignore", "pipe", "pipe"]
    })

    const chunks = []
    let capturedBytes = 0
    let overflowed = false
    let timedOut = false

    const terminateChild = () => {
      try {
        child.kill("SIGTERM")
      } catch {
        // already exited
      }
      if (killTimer === null) {
        killTimer = setTimeout(() => {
          try {
            child.kill("SIGKILL")
          } catch {
            // already exited
          }
        }, 500)
        killTimer.unref?.()
      }
    }

    const timer = setTimeout(() => {
      timedOut = true
      terminateChild()
      finish({ ok: false, stdout: "", overflowed: false })
    }, WS_GIT_TIMEOUT_MS)
    timer.unref?.()

    child.stdout.on("error", () => undefined)
    child.stderr.on("error", () => undefined)
    child.stderr.resume()

    child.stdout.on("data", (chunk) => {
      if (settled || overflowed) return
      const remaining = maxCaptureBytes - capturedBytes
      if (chunk.length <= remaining) {
        chunks.push(chunk)
        capturedBytes += chunk.length
      } else {
        if (remaining > 0) {
          chunks.push(chunk.subarray(0, remaining))
          capturedBytes += remaining
        }
        overflowed = true
        child.stdout.destroy()
        terminateChild()
      }
    })

    child.on("error", () => {
      finish({ ok: false, stdout: "", overflowed: false })
    })

    child.on("close", (code, signal) => {
      if (timedOut) {
        finish({ ok: false, stdout: "", overflowed: false })
        return
      }
      const buf = chunks.length > 0 ? Buffer.concat(chunks, capturedBytes) : Buffer.alloc(0)
      const stdout = new TextDecoder("utf-8").decode(buf, { stream: overflowed })
      if (overflowed) {
        finish({ ok: true, stdout, overflowed: true })
        return
      }
      finish({ ok: code === 0 && signal === null, stdout, overflowed: false })
    })
  })

const wsLstatSafe = async (target) => {
  try {
    return await fs.promises.lstat(target)
  } catch {
    return null
  }
}

const WS_MAX_SYMLINK_EXPANSIONS = 32
const WS_MAX_SYMLINK_WALK_STEPS = 512

const wsSplitSymlinkTargetSegments = (target) => {
  const parts = path.sep === "\\" ? target.split(/[\\/]+/) : target.split("/")
  return parts.filter((s) => s.length > 0 && s !== ".")
}

const wsInspectMissingPathForSymlinkEscape = async (realRoot, relPath) => {
  if (!relPath) return null
  const rootPrefix = path.parse(realRoot).root
  const queue = relPath.split("/").filter((s) => s.length > 0 && s !== ".")
  let cur = realRoot
  let existsOnDisk = true
  let expansions = 0
  let steps = 0

  while (queue.length > 0) {
    steps += 1
    if (steps > WS_MAX_SYMLINK_WALK_STEPS) {
      return { ok: false, status: 403, code: "symlink_escape", error: "Symlink loop detected" }
    }
    const seg = queue.shift()
    if (!seg || seg === ".") continue
    if (seg === "..") {
      if (!wsIsInsideRealRoot(realRoot, cur, { allowEqual: true })) {
        return { ok: false, status: 403, code: "symlink_escape", error: "Symlink escapes workspace root" }
      }
      cur = path.dirname(cur)
      if (!wsIsInsideRealRoot(realRoot, cur, { allowEqual: true })) {
        return { ok: false, status: 403, code: "symlink_escape", error: "Symlink escapes workspace root" }
      }
      continue
    }

    const next = path.join(cur, seg)
    const inRoot = wsIsInsideRealRoot(realRoot, next, { allowEqual: true })
    const isRootAncestor = !inRoot && wsIsInsideRealRoot(next, realRoot, { allowEqual: false })

    if (inRoot && wsIsInsideRealRoot(realRoot, next, { allowEqual: false }) && wsIsGitMetadataName(seg)) {
      return { ok: false, status: 403, code: "path_forbidden", error: "Access to .git metadata is forbidden" }
    }

    if (!existsOnDisk) {
      if (!inRoot) {
        return { ok: false, status: 403, code: "symlink_escape", error: "Symlink escapes workspace root" }
      }
      cur = next
      continue
    }

    const lst = await wsLstatSafe(next)
    if (lst === null) {
      if (!inRoot) {
        return { ok: false, status: 403, code: "symlink_escape", error: "Symlink escapes workspace root" }
      }
      existsOnDisk = false
      cur = next
      continue
    }

    if (lst.isSymbolicLink()) {
      expansions += 1
      if (expansions > WS_MAX_SYMLINK_EXPANSIONS) {
        return { ok: false, status: 403, code: "symlink_escape", error: "Symlink loop detected" }
      }
      let target
      try {
        target = await fs.promises.readlink(next)
      } catch {
        return { ok: false, status: 403, code: "symlink_escape", error: "Symlink escapes workspace root" }
      }
      if (path.isAbsolute(target)) {
        const targetRoot = path.parse(target).root
        if (targetRoot.toLowerCase() !== rootPrefix.toLowerCase()) {
          return { ok: false, status: 403, code: "symlink_escape", error: "Symlink escapes workspace root" }
        }
        cur = targetRoot
        queue.unshift(...wsSplitSymlinkTargetSegments(target.slice(targetRoot.length)))
      } else {
        // Relative symlink resolves against its parent directory (`cur`), NOT `next`.
        queue.unshift(...wsSplitSymlinkTargetSegments(target))
      }
      continue
    }

    if (!inRoot && !isRootAncestor) {
      return { ok: false, status: 403, code: "symlink_escape", error: "Symlink escapes workspace root" }
    }

    if (lst.isDirectory()) {
      cur = next
    } else {
      if (!inRoot) {
        return { ok: false, status: 403, code: "symlink_escape", error: "Symlink escapes workspace root" }
      }
      existsOnDisk = false
      cur = next
    }
  }

  if (!wsIsInsideRealRoot(realRoot, cur, { allowEqual: true })) {
    return { ok: false, status: 403, code: "symlink_escape", error: "Symlink escapes workspace root" }
  }
  return null
}

const wsHasIncompleteOverflowHeader = (file) => {
  if (file.path === "unknown") return true
  const lines = String(file.patch || "").split("\n")
  const hasBody = lines.some(
    (line) =>
      line.startsWith("@@ ") ||
      line.startsWith("Binary files ") ||
      line === "GIT binary patch"
  )
  if (hasBody) return false
  const lastLine = lines[lines.length - 1] ?? ""
  return (
    lastLine.startsWith("diff --git ") ||
    lastLine.startsWith("--- ") ||
    lastLine.startsWith("+++ ") ||
    lastLine.startsWith("rename from ") ||
    lastLine.startsWith("rename to ")
  )
}

const wsResolveSafePath = async (realRoot, relInput, { allowEmpty = false } = {}) => {
  const validated = wsValidateRelativePath(relInput, { allowEmpty })
  if (!validated.ok) return validated
  const candidate = validated.path.length > 0 ? path.resolve(realRoot, validated.path) : realRoot
  if (!wsIsInsideRealRoot(realRoot, candidate, { allowEqual: allowEmpty })) {
    return { ok: false, status: 403, code: "path_forbidden", error: "Path escapes workspace root" }
  }
  let resolved
  try {
    resolved = await fs.promises.realpath(candidate)
  } catch (err) {
    const code = err && typeof err === "object" && typeof err.code === "string" ? err.code : ""
    if (code === "ELOOP") {
      return { ok: false, status: 403, code: "symlink_escape", error: "Symlink loop detected" }
    }
    const ancestorErr = await wsInspectMissingPathForSymlinkEscape(realRoot, validated.path)
    if (ancestorErr) return ancestorErr
    return { ok: false, status: 404, code: "not_found", error: `Path not found: ${validated.path || "."}` }
  }
  if (!wsIsInsideRealRoot(realRoot, resolved, { allowEqual: allowEmpty })) {
    return { ok: false, status: 403, code: "symlink_escape", error: "Symlink escapes workspace root" }
  }
  const rel = path.relative(realRoot, resolved).split(path.sep).join("/")
  if (wsHasGitMetadataSegment(rel)) {
    return { ok: false, status: 403, code: "path_forbidden", error: "Access to .git metadata is forbidden" }
  }
  return { ok: true, abs: resolved, rel }
}

const wsReadBoundedTextFile = async (absPath, maxBytes) => {
  const openFlags = fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0)
  let handle = null
  try {
    try {
      handle = await fs.promises.open(absPath, openFlags)
    } catch (err) {
      const code = err && typeof err === "object" && typeof err.code === "string" ? err.code : ""
      if (code === "EISDIR" || code === "ENXIO" || code === "EOPNOTSUPP" || code === "ENODEV") {
        return { ok: false, status: 400, code: "not_a_file", error: "Path is not a file" }
      }
      if (code === "ELOOP") {
        return { ok: false, status: 403, code: "symlink_escape", error: "Symlink loop detected" }
      }
      if (code === "ENOENT") {
        return { ok: false, status: 404, code: "not_found", error: "File not found" }
      }
      return { ok: false, status: 403, code: "forbidden", error: "Failed to open file" }
    }
    const st = await handle.stat()
    if (!st.isFile()) {
      return { ok: false, status: 400, code: "not_a_file", error: "Path is not a file" }
    }
    const bytes = st.size
    const toRead = Math.min(bytes, maxBytes)
    const buf = Buffer.allocUnsafe(toRead)
    let offset = 0
    while (offset < toRead) {
      const res = await handle.read(buf, offset, toRead - offset, offset)
      if (res.bytesRead <= 0) break
      offset += res.bytesRead
    }
    const slice = buf.subarray(0, offset)
    const truncated = bytes > maxBytes
    if (slice.includes(0)) {
      return { ok: false, status: 415, code: "binary_file", error: "Binary file preview is not supported" }
    }
    let content
    try {
      content = new TextDecoder("utf-8", { fatal: true }).decode(slice, { stream: truncated })
    } catch {
      return { ok: false, status: 415, code: "binary_file", error: "Binary file preview is not supported" }
    }
    return { ok: true, content, truncated, bytes }
  } finally {
    if (handle !== null) {
      await handle.close().catch(() => undefined)
    }
  }
}

const wsDiscoverGitRepos = async (realRoot) => {
  const rootGit = await wsLstatSafe(path.join(realRoot, ".git"))
  if (rootGit !== null && !rootGit.isSymbolicLink()) return [""]
  const repos = []
  try {
    const dirents = await fs.promises.readdir(realRoot, { withFileTypes: true })
    for (const entry of dirents) {
      if (repos.length >= WS_MAX_REPOS) break
      if (
        !entry.isDirectory() ||
        entry.name.startsWith(".") ||
        WS_SKIP_DIRS.has(entry.name) ||
        wsIsGitMetadataName(entry.name) ||
        entry.name.startsWith(".oa-trash-")
      ) {
        continue
      }
      const childPath = path.join(realRoot, entry.name)
      const lst = await wsLstatSafe(childPath)
      if (!lst || lst.isSymbolicLink() || !lst.isDirectory()) continue
      let realChild
      try {
        realChild = await fs.promises.realpath(childPath)
      } catch {
        continue
      }
      if (!wsIsInsideRealRoot(realRoot, realChild)) continue
      const gitEntry = await wsLstatSafe(path.join(realChild, ".git"))
      if (gitEntry !== null && !gitEntry.isSymbolicLink()) {
        repos.push(entry.name)
      }
    }
  } catch {
    // ignore scan failure
  }
  return repos.sort((a, b) => a.localeCompare(b))
}

const resolveDesktopWorkspaceRoot = async (
  req,
  { realRoots = [], admittedWorktreeRoots = [], worktreeOpts = undefined } = {}
) => {
  const threadId = typeof req.threadId === "string" ? req.threadId.trim() : ""
  if (!wsIsValidSessionId(threadId)) {
    return { ok: false, status: 400, code: "invalid_path", error: "Invalid threadId" }
  }

  const managedWorktreeRoot = resolveManagedWorktreeRoot(worktreeOpts)
  const threadDir = path.join(managedWorktreeRoot, threadId)
  const threadLstat = await wsLstatSafe(threadDir)

  // Priority 1: Isolated per-thread managed worktree (~/.openagents/worktrees/<threadId>)
  if (threadLstat !== null) {
    if (threadLstat.isSymbolicLink()) {
      return {
        ok: false,
        status: 403,
        code: "symlink_escape",
        error: "Worktree directory cannot be a symlink."
      }
    }
    if (!threadLstat.isDirectory()) {
      return {
        ok: false,
        status: 400,
        code: "not_a_directory",
        error: "Worktree path is not a directory."
      }
    }
    const containment = checkManagedWorktreeContainment(threadDir, managedWorktreeRoot, {
      requireExisting: true
    })
    if (!containment.ok) {
      return {
        ok: false,
        status: 403,
        code: "symlink_escape",
        error: containment.reason || "Worktree escapes managed worktree root."
      }
    }
    const canonicalThreadDir = containment.canonicalTarget
    const directGit = await wsLstatSafe(path.join(canonicalThreadDir, ".git"))
    if (directGit !== null && !directGit.isSymbolicLink()) {
      return { ok: true, realRoot: canonicalThreadDir, isIsolatedWorktree: true }
    }
    const childRepos = await wsDiscoverGitRepos(canonicalThreadDir)
    if (childRepos.length === 1 && childRepos[0] !== "") {
      const singleRepoPath = path.join(canonicalThreadDir, childRepos[0])
      try {
        const realRepo = await fs.promises.realpath(singleRepoPath)
        if (wsIsInsideRealRoot(canonicalThreadDir, realRepo)) {
          return { ok: true, realRoot: realRepo, isIsolatedWorktree: true }
        }
      } catch {
        // fall through to canonicalThreadDir
      }
    }
    return { ok: true, realRoot: canonicalThreadDir, isIsolatedWorktree: true }
  }

  // Priority 2: Explicit admitted req.cwd (only when no managed worktree exists for threadId).
  // Strictly restricted to user-admitted `realRoots` — excludes sibling threads'
  // `admittedWorktreeRoots` so a non-worktree thread cannot read another thread's worktree.
  const requestedCwd = typeof req.cwd === "string" ? req.cwd.trim() : ""
  if (requestedCwd.length > 0) {
    const check = isRealPathAllowed(requestedCwd, realRoots)
    if (!check.ok) {
      return {
        ok: false,
        status: 403,
        code: "path_forbidden",
        error: "Requested workspace directory is outside admitted desktop host roots."
      }
    }
    try {
      const st = await fs.promises.stat(check.realTarget)
      if (!st.isDirectory()) {
        return { ok: false, status: 400, code: "not_a_directory", error: "Workspace cwd is not a directory." }
      }
      return { ok: true, realRoot: check.realTarget, isIsolatedWorktree: false }
    } catch {
      return { ok: false, status: 404, code: "workspace_not_ready", error: "Workspace directory not found." }
    }
  }

  // Priority 3: Single admitted host root
  if (realRoots.length === 1 && typeof realRoots[0] === "string" && realRoots[0].length > 0) {
    try {
      const realSingle = await fs.promises.realpath(realRoots[0])
      return { ok: true, realRoot: realSingle }
    } catch {
      return { ok: false, status: 404, code: "workspace_not_ready", error: "Admitted root is unavailable." }
    }
  }

  return {
    ok: false,
    status: 404,
    code: "workspace_not_ready",
    error: "No active worktree or workspace directory found for this thread on the desktop host."
  }
}

const wsClampResponseToInlineBudget = (response) => {
  if (!response || !response.ok) return response
  const fits = (obj) => Buffer.byteLength(JSON.stringify(obj), "utf8") <= WS_INLINE_JSON_TARGET_BYTES
  if (fits(response)) return response

  if (response.action === "file" && response.data && typeof response.data.content === "string") {
    const rawContent = response.data.content
    const safeSlice = (len) => {
      let end = len
      if (end > 0) {
        const code = rawContent.charCodeAt(end - 1)
        if (code >= 0xd800 && code <= 0xdbff) {
          end -= 1
        }
      }
      return rawContent.slice(0, end)
    }
    let lo = 0
    let hi = rawContent.length
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2)
      const candidate = {
        ...response,
        data: { ...response.data, content: safeSlice(mid), truncated: true }
      }
      if (fits(candidate)) {
        lo = mid
      } else {
        hi = mid - 1
      }
    }
    return {
      ...response,
      data: { ...response.data, content: safeSlice(lo), truncated: true }
    }
  }

  if (response.action === "tree" && response.data && Array.isArray(response.data.entries)) {
    const allEntries = response.data.entries
    let lo = 0
    let hi = allEntries.length
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2)
      const candidate = {
        ...response,
        data: { ...response.data, entries: allEntries.slice(0, mid), truncated: true }
      }
      if (fits(candidate)) {
        lo = mid
      } else {
        hi = mid - 1
      }
    }
    const out = {
      ...response,
      data: { ...response.data, entries: allEntries.slice(0, lo), truncated: true }
    }
    if (fits(out)) return out
    return {
      ...response,
      data: {
        ...response.data,
        cwd: "",
        entries: [],
        ...(Array.isArray(response.data.repos) ? { repos: [] } : {}),
        truncated: true
      }
    }
  }

  if (response.action === "diff" && response.data && Array.isArray(response.data.files)) {
    const keptFiles = []
    const rawParts = []
    let budgetUsed = 0
    const patchBudget = Math.floor(WS_INLINE_JSON_TARGET_BYTES * 0.42)
    for (const file of response.data.files) {
      const patchBytes = Buffer.byteLength(String(file.patch || ""), "utf8")
      if (budgetUsed + patchBytes <= patchBudget) {
        budgetUsed += patchBytes
        keptFiles.push(file)
        rawParts.push(file.patch)
      } else {
        keptFiles.push({
          ...file,
          patch: `diff --git a/${file.path} b/${file.path}\n... (diff omitted: inline relay budget reached)`
        })
      }
    }
    const candidate = {
      ...response,
      data: {
        ...response.data,
        files: keptFiles,
        rawDiff: rawParts.join("\n"),
        truncated: true
      }
    }
    if (fits(candidate)) {
      return candidate
    }
    const omittedFiles = keptFiles.map((f) => ({
      ...f,
      patch: `diff --git a/${f.path} b/${f.path}\n... (diff omitted: inline relay budget reached)`
    }))
    const omittedCandidate = {
      ...response,
      data: {
        ...response.data,
        files: omittedFiles,
        rawDiff: "",
        truncated: true
      }
    }
    if (fits(omittedCandidate)) {
      return omittedCandidate
    }
    // Binary-search file list length so even 1,000+ modified files fit strictly within inline budget
    let lo = 0
    let hi = omittedFiles.length
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2)
      const slicedCandidate = {
        ...response,
        data: {
          ...response.data,
          files: omittedFiles.slice(0, mid),
          rawDiff: "",
          truncated: true
        }
      }
      if (fits(slicedCandidate)) {
        lo = mid
      } else {
        hi = mid - 1
      }
    }
    const slicedOut = {
      ...response,
      data: {
        ...response.data,
        files: omittedFiles.slice(0, lo),
        rawDiff: "",
        truncated: true
      }
    }
    if (fits(slicedOut)) {
      return slicedOut
    }
    // Extreme guard if long cwd/repos metadata alone exceeds budget
    return {
      ...response,
      data: {
        ...response.data,
        cwd: "",
        files: [],
        rawDiff: "",
        repos: [],
        truncated: true
      }
    }
  }

  return response
}

export const handleDesktopWorkspaceRequest = async (
  req,
  { realRoots = [], admittedWorktreeRoots = [], worktreeOpts = undefined, onAdmitWorktree = undefined } = {}
) => {
  if (!req || typeof req !== "object" || Array.isArray(req)) {
    return { ok: false, status: 400, code: "invalid_path", error: "Invalid workspace request payload." }
  }
  const action = req.action
  const supportedActions = new Set([
    "tree",
    "file",
    "write_file",
    "diff",
    "git_status",
    "git_action",
    "git_generate_text",
    "checkpoint_capture",
    "checkpoint_list",
    "checkpoint_restore"
  ])
  if (!supportedActions.has(action)) {
    return {
      ok: false,
      status: 400,
      code: "invalid_path",
      error: `Unsupported desktop workspace action: ${String(action ?? "")}`
    }
  }

  // Validate relative paths BEFORE root resolution so path traversal always fails 400/403
  let validatedDir = ""
  let validatedPath = ""
  if (action === "tree") {
    const v = wsValidateRelativePath(typeof req.dir === "string" ? req.dir : "", { allowEmpty: true })
    if (!v.ok) return v
    validatedDir = v.path
  } else if (action === "file" || action === "write_file") {
    const v = wsValidateRelativePath(typeof req.path === "string" ? req.path : "", { allowEmpty: false })
    if (!v.ok) return v
    validatedPath = v.path
  }

  const rootRes = await resolveDesktopWorkspaceRoot(req, {
    realRoots,
    admittedWorktreeRoots,
    worktreeOpts
  })
  if (!rootRes.ok) return rootRes
  const realRoot = rootRes.realRoot
  const threadId = typeof req.threadId === "string" ? req.threadId.trim() : ""

  if (action === "tree") {
    const safe = await wsResolveSafePath(realRoot, validatedDir, { allowEmpty: true })
    if (!safe.ok) return safe
    const st = await fs.promises.stat(safe.abs).catch(() => null)
    if (!st || !st.isDirectory()) {
      return { ok: false, status: 400, code: "not_a_directory", error: "Target path is not a directory" }
    }
    const dirents = await fs.promises.readdir(safe.abs, { withFileTypes: true })
    const entries = []
    for (const entry of dirents) {
      if (
        WS_SKIP_DIRS.has(entry.name) ||
        wsIsGitMetadataName(entry.name) ||
        entry.name.startsWith(".oa-trash-")
      ) {
        continue
      }
      if (!entry.isDirectory() && !entry.isFile()) continue
      const entryRel = safe.rel ? `${safe.rel}/${entry.name}` : entry.name
      let size = 0
      if (entry.isFile()) {
        const lst = await wsLstatSafe(path.join(safe.abs, entry.name))
        if (!lst || lst.isSymbolicLink() || !lst.isFile()) continue
        size = lst.size
      }
      entries.push({
        name: entry.name,
        path: entryRel,
        kind: entry.isDirectory() ? "dir" : "file",
        size
      })
    }
    entries.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1
      return a.name.localeCompare(b.name)
    })
    const truncated = entries.length > WS_MAX_TREE_ENTRIES
    const repos =
      safe.rel === ""
        ? (await wsDiscoverGitRepos(realRoot)).filter((r) => r.length > 0)
        : undefined
    return wsClampResponseToInlineBudget({
      ok: true,
      action: "tree",
      data: {
        cwd: realRoot,
        dir: safe.rel,
        entries: truncated ? entries.slice(0, WS_MAX_TREE_ENTRIES) : entries,
        ...(truncated ? { truncated: true } : {}),
        ...(repos !== undefined ? { repos } : {}),
        source: "desktop_host"
      }
    })
  }

  if (action === "file") {
    const safe = await wsResolveSafePath(realRoot, validatedPath, { allowEmpty: false })
    if (!safe.ok) return safe
    const read = await wsReadBoundedTextFile(safe.abs, WS_MAX_FILE_BYTES)
    if (!read.ok) return read
    return wsClampResponseToInlineBudget({
      ok: true,
      action: "file",
      data: {
        path: safe.rel,
        content: read.content,
        truncated: read.truncated,
        bytes: read.bytes,
        language: wsInferLanguage(safe.rel),
        source: "desktop_host"
      }
    })
  }

  if (action === "write_file") {
    if (typeof req.content !== "string") {
      return { ok: false, status: 400, code: "invalid_path", error: "File content must be a string." }
    }
    const byteLength = Buffer.byteLength(req.content, "utf8")
    if (byteLength > WS_MAX_WRITE_BYTES) {
      return {
        ok: false,
        status: 413,
        code: "file_too_large",
        error: `File exceeds maximum writable size (${WS_MAX_WRITE_BYTES} bytes).`
      }
    }
    const symErr = await wsInspectMissingPathForSymlinkEscape(realRoot, validatedPath)
    if (symErr) return symErr

    const candidate = path.resolve(realRoot, validatedPath)
    if (!wsIsInsideRealRoot(realRoot, candidate, { allowEqual: false })) {
      return { ok: false, status: 403, code: "path_forbidden", error: "Path escapes workspace root" }
    }
    let realParent
    try {
      realParent = await fs.promises.realpath(path.dirname(candidate))
    } catch (err) {
      const code = typeof err === "object" && err && "code" in err ? err.code : ""
      if (code === "ELOOP") {
        return { ok: false, status: 403, code: "symlink_escape", error: "Symlink loop detected" }
      }
      return { ok: false, status: 404, code: "not_found", error: "Parent directory not found" }
    }
    if (!wsIsInsideRealRoot(realRoot, realParent, { allowEqual: true })) {
      return { ok: false, status: 403, code: "symlink_escape", error: "Symlink escapes workspace root" }
    }
    const relParent = path.relative(realRoot, realParent).split(path.sep).join("/")
    if (wsHasGitMetadataSegment(relParent)) {
      return { ok: false, status: 403, code: "path_forbidden", error: "Access to .git metadata is forbidden" }
    }
    const baseName = path.basename(validatedPath)
    if (wsIsGitMetadataName(baseName)) {
      return { ok: false, status: 403, code: "path_forbidden", error: "Access to .git metadata is forbidden" }
    }
    const absTarget = path.join(realParent, baseName)
    if (!wsIsInsideRealRoot(realRoot, absTarget, { allowEqual: false })) {
      return { ok: false, status: 403, code: "path_forbidden", error: "Path escapes workspace root" }
    }
    const existing = await wsLstatSafe(absTarget)
    if (existing !== null) {
      if (existing.isSymbolicLink()) {
        return { ok: false, status: 403, code: "symlink_escape", error: "Refusing to write through symbolic link" }
      }
      if (!existing.isFile()) {
        return { ok: false, status: 400, code: "not_a_file", error: "Target path is not a regular file" }
      }
    }
    const tmpPath = path.join(realParent, `.oa-edit-${randomBytes(8).toString("hex")}.tmp`)
    try {
      await fs.promises.writeFile(tmpPath, req.content, {
        encoding: "utf8",
        mode: existing ? existing.mode & 0o777 : 0o644
      })
      await fs.promises.rename(tmpPath, absTarget)
    } catch (err) {
      await fs.promises.rm(tmpPath, { force: true }).catch(() => undefined)
      const code = typeof err === "object" && err && "code" in err ? err.code : ""
      if (code === "EACCES" || code === "EPERM" || code === "EROFS") {
        return { ok: false, status: 403, code: "read_only", error: "Workspace file is read-only" }
      }
      return { ok: false, status: 500, code: "upstream_error", error: err instanceof Error ? err.message : String(err) }
    }
    const finalRel = path.relative(realRoot, absTarget).split(path.sep).join("/")
    return {
      ok: true,
      action: "write_file",
      data: {
        ok: true,
        path: finalRel,
        bytes: byteLength,
        language: wsInferLanguage(finalRel),
        source: "desktop_host"
      }
    }
  }

  if (action === "checkpoint_capture") {
    const turnId = typeof req.turnId === "string" ? req.turnId.trim() : ""
    return wsCaptureGitCheckpointAtRoot(realRoot, {
      threadId,
      turnId,
      isBaseline: req.isBaseline === true
    })
  }

  if (action === "checkpoint_list") {
    const checkpoints = await wsListGitCheckpointsAtRoot(realRoot, threadId)
    return {
      ok: true,
      action: "checkpoint_list",
      data: { checkpoints }
    }
  }

  if (action === "checkpoint_restore") {
    const ref = typeof req.ref === "string" ? req.ref.trim() : ""
    const turnId = typeof req.turnId === "string" ? req.turnId.trim() : ""
    const parsedRef = wsParseCheckpointRef(ref)
    if (!parsedRef || parsedRef.threadId !== threadId) {
      return { ok: false, status: 403, code: "path_forbidden", error: "Checkpoint ref does not belong to this session." }
    }
    const repoDirs = await wsDiscoverGitRepos(realRoot)
    if (repoDirs.length === 0) {
      return { ok: false, status: 404, code: "checkpoint_not_found", error: "No git repositories found in workspace." }
    }
    const requireIsolated = req.requireIsolatedWorktree !== false
    const eligible = []
    for (const repoDir of repoDirs) {
      const repoPath = repoDir ? path.join(realRoot, repoDir) : realRoot
      let realRepoRoot
      try { realRepoRoot = await fs.promises.realpath(repoPath) } catch { continue }
      if (!wsIsInsideRealRoot(realRoot, realRepoRoot, { allowEqual: repoDir === "" })) continue
      if (requireIsolated) {
        const gitEntry = await wsLstatSafe(path.join(realRepoRoot, ".git"))
        const isWt = rootRes.isIsolatedWorktree === true || (gitEntry !== null && gitEntry.isFile())
        if (!isWt) {
          return {
            ok: false,
            status: 409,
            code: "shared_workspace",
            error: "Workspace file rollback requires an isolated worktree so shared local checkouts are never overwritten."
          }
        }
      }
      const verify = await wsRunGit(realRepoRoot, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])
      if (verify.ok) eligible.push({ dir: repoDir || ".", realRepoRoot })
    }
    if (eligible.length === 0) {
      return { ok: false, status: 404, code: "checkpoint_not_found", error: `Checkpoint ref "${ref}" not found.` }
    }
    const safePrunes = Array.isArray(req.pruneRefs)
      ? req.pruneRefs.filter((r) => {
          const p = wsParseCheckpointRef(r)
          return p !== null && p.threadId === threadId && r !== ref
        })
      : []
    const restoredRepos = []
    const prunedSet = new Set()
    for (const repo of eligible) {
      const resetRes = await wsRunGit(repo.realRepoRoot, ["read-tree", "--reset", "-u", ref])
      if (!resetRes.ok) {
        return {
          ok: false,
          status: 500,
          code: "git_error",
          error: `Failed to restore checkpoint in ${repo.dir}: ${resetRes.stderr.trim() || "git read-tree failed"}`
        }
      }
      await wsRunGit(repo.realRepoRoot, ["clean", "-fd"])
      restoredRepos.push(repo.dir)
      for (const pr of safePrunes) {
        const del = await wsRunGit(repo.realRepoRoot, ["update-ref", "-d", pr])
        if (del.ok) prunedSet.add(pr)
      }
    }
    return {
      ok: true,
      action: "checkpoint_restore",
      data: {
        ok: true,
        threadId,
        turnId: turnId || parsedRef.turnId,
        ref,
        restoredRepos,
        prunedRefs: Array.from(prunedSet),
        source: "desktop_host"
      }
    }
  }

  if (action === "git_status") {
    const status = await wsGetGitStatusAtRoot(realRoot, typeof req.repoDir === "string" ? req.repoDir : undefined)
    return { ok: true, action: "git_status", data: status }
  }

  if (action === "git_generate_text") {
    const diffResp = await handleDesktopWorkspaceRequest(
      {
        action: "diff",
        threadId,
        cwd: req.cwd,
        source: "uncommitted",
        ...(typeof req.repoDir === "string" ? { repoDir: req.repoDir } : {})
      },
      { realRoots, admittedWorktreeRoots, worktreeOpts }
    )
    const files = diffResp.ok && diffResp.data?.files?.length > 0 ? diffResp.data.files : []
    const commits = diffResp.ok && Array.isArray(diffResp.data?.commits) ? diffResp.data.commits : []
    const additions = files.reduce((s, f) => s + (f.additions || 0), 0)
    const deletions = files.reduce((s, f) => s + (f.deletions || 0), 0)
    const commitMessage =
      files.length === 0
        ? "chore: update workspace"
        : files.length === 1
          ? `feat: update ${files[0].path}`
          : `feat: update ${files.slice(0, 3).map((f) => f.path.split("/").pop()).join(", ")}${files.length > 3 ? ` (+${files.length - 3} more)` : ""}`
    const prTitle = commits.length === 1 && commits[0].subject ? commits[0].subject : commitMessage
    const prBody = [
      "## Summary",
      ...(commits.length > 0 ? commits.slice(0, 10).map((c) => `- \`${c.shortSha}\` ${c.subject}`) : [`- ${commitMessage}`]),
      ...(files.length > 0
        ? [
            "",
            `## Changed Files (${files.length}, +${additions} / -${deletions})`,
            ...files.slice(0, 20).map((f) => `- \`${f.path}\` (${f.status}, +${f.additions}/-${f.deletions})`)
          ]
        : [])
    ].join("\n")
    return {
      ok: true,
      action: "git_generate_text",
      data: { commitMessage, prTitle, prBody, fileCount: files.length, additions, deletions }
    }
  }

  if (action === "git_action") {
    const gitReq = req.request && typeof req.request === "object" ? req.request : {}
    const gitAction = String(gitReq.action || "")
    const repoDirs = await wsDiscoverGitRepos(realRoot)
    if (repoDirs.length === 0) {
      return { ok: false, status: 400, code: "git_error", error: "Workspace is not a git repository." }
    }
    let targetDir = repoDirs[0]
    if (typeof gitReq.repoDir === "string" && gitReq.repoDir.trim() && gitReq.repoDir.trim() !== ".") {
      const v = wsValidateRelativePath(gitReq.repoDir, { allowEmpty: false })
      if (!v.ok) return v
      if (repoDirs.includes(v.path)) targetDir = v.path
    }
    const realRepoRoot = await fs.promises.realpath(targetDir ? path.join(realRoot, targetDir) : realRoot)
    const outputLines = []
    const pushStatus = (text, hookName) => {
      outputLines.push({ stream: "status", text, ...(hookName ? { hookName } : {}), timestampMs: Date.now() })
    }

    if (gitAction === "switch_branch") {
      const branch = String(gitReq.branch || "").trim()
      if (!branch || !wsIsValidGitBranchOrRef(branch)) {
        return { ok: false, status: 400, code: "invalid_path", error: "Invalid branch name." }
      }
      pushStatus(`Switching to ${branch}…`)
      const localExists = (await wsRunGit(realRepoRoot, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])).ok
      const args =
        !localExists && branch.startsWith("origin/")
          ? ["checkout", "-b", branch.slice(7), "--track", branch]
          : ["checkout", branch]
      const res = await wsRunGitStreaming(realRepoRoot, args)
      outputLines.push(...res.lines)
      const status = await wsGetGitStatusAtRoot(realRoot, gitReq.repoDir)
      return {
        ok: true,
        action: "git_action",
        data: {
          ok: res.ok,
          action: gitAction,
          branch: status.branch,
          outputLines,
          status,
          ...(!res.ok ? { error: res.stderr.trim() || `Failed to switch to ${branch}`, code: "git_error" } : {})
        }
      }
    }

    if (gitAction === "create_branch") {
      const branch = String(gitReq.branch || "").trim()
      if (!branch || !wsIsValidGitBranchOrRef(branch)) {
        return { ok: false, status: 400, code: "invalid_path", error: "Invalid branch name." }
      }
      const baseRef = typeof gitReq.baseRef === "string" ? gitReq.baseRef.trim() : ""
      if (baseRef && !wsIsValidGitBranchOrRef(baseRef)) {
        return { ok: false, status: 400, code: "invalid_path", error: "Invalid baseRef." }
      }
      pushStatus(`Creating branch ${branch}…`)
      const res = await wsRunGitStreaming(
        realRepoRoot,
        baseRef ? ["checkout", "-b", branch, baseRef] : ["checkout", "-b", branch]
      )
      outputLines.push(...res.lines)
      const status = await wsGetGitStatusAtRoot(realRoot, gitReq.repoDir)
      return {
        ok: true,
        action: "git_action",
        data: {
          ok: res.ok,
          action: gitAction,
          branch: status.branch,
          createdBranch: res.ok,
          outputLines,
          status,
          ...(!res.ok ? { error: res.stderr.trim() || `Failed to create ${branch}`, code: "git_error" } : {})
        }
      }
    }

    if (gitAction === "toggle_worktree") {
      const gitEntry = await wsLstatSafe(path.join(realRepoRoot, ".git"))
      const currentlyWt = gitEntry !== null && gitEntry.isFile()
      const wantWt = typeof gitReq.useWorktree === "boolean" ? gitReq.useWorktree : !currentlyWt
      if (!wantWt) {
        const common = await wsRunGit(realRepoRoot, ["rev-parse", "--git-common-dir"])
        const primaryRoot = common.ok
          ? path.dirname(path.resolve(realRepoRoot, common.stdout.trim()))
          : realRepoRoot
        pushStatus("Switched to shared local checkout.")
        const status = await wsGetGitStatusAtRoot(realRoot, gitReq.repoDir)
        return {
          ok: true,
          action: "git_action",
          data: { ok: true, action: gitAction, branch: status.branch, isWorktree: false, worktreePath: primaryRoot, outputLines, status }
        }
      }
      const managedWtRoot = resolveManagedWorktreeRoot(worktreeOpts)
      const safeTid = threadId || String(gitReq.threadId || "").trim()
      if (!wsIsValidSessionId(safeTid)) {
        return { ok: false, status: 400, code: "invalid_path", error: "Invalid threadId for isolated worktree." }
      }
      const repoName = path.basename(realRepoRoot).replace(/[^a-zA-Z0-9._-]/g, "_") || "repo"
      const wtPath = path.join(managedWtRoot, safeTid, repoName)
      const preCheck = checkManagedWorktreeContainment(wtPath, managedWtRoot)
      if (!preCheck.ok) {
        return { ok: false, status: 403, code: "symlink_escape", error: preCheck.reason || "Worktree path escapes managed worktree root." }
      }
      await fs.promises.mkdir(path.dirname(wtPath), { recursive: true })
      const targetBranch =
        typeof gitReq.branch === "string" && wsIsValidGitBranchOrRef(gitReq.branch.trim())
          ? gitReq.branch.trim()
          : `oa/${safeTid}`
      const existingWt = await wsLstatSafe(wtPath)
      if (!existingWt) {
        pushStatus(`Creating isolated worktree on ${targetBranch}…`)
        const brExists = (await wsRunGit(realRepoRoot, ["rev-parse", "--verify", "--quiet", `refs/heads/${targetBranch}`])).ok
        const addArgs = brExists ? ["worktree", "add", wtPath, targetBranch] : ["worktree", "add", "-b", targetBranch, wtPath]
        const addRes = await wsRunGitStreaming(realRepoRoot, addArgs)
        outputLines.push(...addRes.lines)
        if (!addRes.ok) {
          return {
            ok: true,
            action: "git_action",
            data: { ok: false, action: gitAction, isWorktree: currentlyWt, outputLines, error: addRes.stderr.trim() || "Failed to create isolated worktree", code: "git_error" }
          }
        }
      }
      const postCheck = checkManagedWorktreeContainment(wtPath, managedWtRoot, { requireExisting: true })
      if (!postCheck.ok) {
        return { ok: false, status: 403, code: "symlink_escape", error: postCheck.reason || "Created worktree escapes managed root." }
      }
      onAdmitWorktree?.(postCheck.canonicalTarget)
      pushStatus(`Isolated worktree active at ${postCheck.canonicalTarget}.`)
      const status = await wsGetGitStatusAtRoot(postCheck.canonicalTarget)
      return {
        ok: true,
        action: "git_action",
        data: {
          ok: true,
          action: gitAction,
          branch: status.branch,
          isWorktree: true,
          worktreePath: postCheck.canonicalTarget,
          outputLines,
          status
        }
      }
    }

    if (gitAction === "pull") {
      pushStatus("Pulling latest changes (--ff-only)…")
      const res = await wsRunGitStreaming(realRepoRoot, ["pull", "--ff-only"], { defaultHookName: "post-merge" })
      outputLines.push(...res.lines)
      const status = await wsGetGitStatusAtRoot(realRoot, gitReq.repoDir)
      return {
        ok: true,
        action: "git_action",
        data: {
          ok: res.ok,
          action: gitAction,
          branch: status.branch,
          outputLines,
          status,
          ...(!res.ok ? { error: res.stderr.trim() || "git pull failed", code: "git_error" } : {})
        }
      }
    }

    // Stacked actions: commit | push | create_pr | commit_push | commit_push_pr
    let createdBranch = false
    if (gitReq.featureBranch === true) {
      const desired =
        typeof gitReq.branch === "string" && wsIsValidGitBranchOrRef(gitReq.branch.trim())
          ? gitReq.branch.trim()
          : `oa/changes-${Date.now().toString(36)}`
      pushStatus(`Creating feature branch ${desired}…`)
      const br = await wsRunGitStreaming(realRepoRoot, ["checkout", "-b", desired])
      outputLines.push(...br.lines)
      if (!br.ok) {
        const status = await wsGetGitStatusAtRoot(realRoot, gitReq.repoDir)
        return {
          ok: true,
          action: "git_action",
          data: { ok: false, action: gitAction, branch: status.branch, outputLines, status, error: br.stderr.trim() || "Failed to create feature branch", code: "git_error" }
        }
      }
      createdBranch = true
    }

    const wantsCommit = gitAction === "commit" || gitAction === "commit_push" || gitAction === "commit_push_pr"
    const wantsPush = gitAction === "push" || gitAction === "commit_push" || gitAction === "commit_push_pr" || gitAction === "create_pr"
    let commitSha
    let commitMessage
    let pushed = false

    if (wantsCommit) {
      pushStatus("Staging workspace changes…")
      const addArgs =
        Array.isArray(gitReq.filePaths) && gitReq.filePaths.length > 0
          ? ["add", "--", ...gitReq.filePaths.filter((f) => typeof f === "string" && wsValidateRelativePath(f, { allowEmpty: false }).ok)]
          : ["add", "-A"]
      const addRes = await wsRunGitStreaming(realRepoRoot, addArgs)
      outputLines.push(...addRes.lines)
      if (!addRes.ok) {
        const status = await wsGetGitStatusAtRoot(realRoot, gitReq.repoDir)
        return {
          ok: true,
          action: "git_action",
          data: { ok: false, action: gitAction, branch: status.branch, createdBranch, outputLines, status, error: addRes.stderr.trim() || "git add failed", code: "git_error" }
        }
      }
      commitMessage =
        typeof gitReq.commitMessage === "string" && gitReq.commitMessage.trim()
          ? gitReq.commitMessage.trim()
          : "chore: update workspace"
      pushStatus("Running git commit (hooks active)…", "pre-commit")
      const commitRes = await wsRunGitStreaming(realRepoRoot, ["commit", "-m", commitMessage], {
        defaultHookName: "pre-commit"
      })
      outputLines.push(...commitRes.lines)
      if (!commitRes.ok) {
        const status = await wsGetGitStatusAtRoot(realRoot, gitReq.repoDir)
        return {
          ok: true,
          action: "git_action",
          data: {
            ok: false,
            action: gitAction,
            branch: status.branch,
            createdBranch,
            commitMessage,
            outputLines,
            status,
            error: commitRes.stderr.trim() || commitRes.stdout.trim() || "git commit failed",
            code: "git_error"
          }
        }
      }
      const shaRes = await wsRunGit(realRepoRoot, ["rev-parse", "HEAD"])
      commitSha = shaRes.ok ? shaRes.stdout.trim() : undefined
      pushStatus(`Committed ${commitSha ? commitSha.slice(0, 7) : "changes"}.`)
    }

    if (wantsPush) {
      const pre = await wsGetGitStatusAtRoot(realRoot, gitReq.repoDir)
      if (gitAction !== "create_pr" || pre.ahead > 0 || !pre.upstream) {
        const pushArgs = pre.upstream ? ["push"] : ["push", "--set-upstream", "origin", pre.branch]
        pushStatus(`Pushing ${pre.branch} to origin…`, "pre-push")
        const pushRes = await wsRunGitStreaming(realRepoRoot, pushArgs, { defaultHookName: "pre-push" })
        outputLines.push(...pushRes.lines)
        if (!pushRes.ok) {
          const status = await wsGetGitStatusAtRoot(realRoot, gitReq.repoDir)
          return {
            ok: true,
            action: "git_action",
            data: {
              ok: false,
              action: gitAction,
              branch: status.branch,
              createdBranch,
              ...(commitSha ? { commitSha } : {}),
              ...(commitMessage ? { commitMessage } : {}),
              pushed: false,
              outputLines,
              status,
              error: pushRes.stderr.trim() || pushRes.stdout.trim() || "git push failed",
              code: "git_error"
            }
          }
        }
        pushed = true
        pushStatus(`Pushed ${pre.branch} successfully.`)
      }
    }

    const finalStatus = await wsGetGitStatusAtRoot(realRoot, gitReq.repoDir)
    return {
      ok: true,
      action: "git_action",
      data: {
        ok: true,
        action: gitAction,
        branch: finalStatus.branch,
        createdBranch,
        ...(commitSha ? { commitSha } : {}),
        ...(commitMessage ? { commitMessage } : {}),
        pushed,
        ...(finalStatus.upstream ? { upstream: finalStatus.upstream } : {}),
        outputLines,
        status: finalStatus
      }
    }
  }

  // action === "diff" (4-source: turn | uncommitted | branch | commit)
  const diffSource =
    req.source === "turn" || req.source === "uncommitted" || req.source === "branch" || req.source === "commit"
      ? req.source
      : "uncommitted"
  const ignoreWhitespace = req.ignoreWhitespace === true
  const allRepoDirs = await wsDiscoverGitRepos(realRoot)
  if (allRepoDirs.length === 0) {
    return {
      ok: true,
      action: "diff",
      data: {
        cwd: realRoot,
        isGitRepo: false,
        branch: "",
        clean: true,
        files: [],
        rawDiff: "",
        repos: [],
        diffSource,
        ...(ignoreWhitespace ? { ignoreWhitespace: true } : {}),
        source: "desktop_host"
      }
    }
  }

  let activeRepoDir
  let repoDirs = allRepoDirs
  if (typeof req.repoDir === "string" && req.repoDir.trim() && req.repoDir.trim() !== ".") {
    const vRepo = wsValidateRelativePath(req.repoDir, { allowEmpty: false })
    if (!vRepo.ok) return vRepo
    if (allRepoDirs.includes(vRepo.path)) {
      repoDirs = [vRepo.path]
      activeRepoDir = vRepo.path
    }
  } else if (req.repoDir === "." && allRepoDirs.includes("")) {
    repoDirs = [""]
    activeRepoDir = "."
  }

  const diffFlags = ignoreWhitespace ? [...WS_CANONICAL_GIT_DIFF_FLAGS, "-w"] : [...WS_CANONICAL_GIT_DIFF_FLAGS]
  const threadCheckpoints = diffSource === "turn" && threadId ? await wsListGitCheckpointsAtRoot(realRoot, threadId) : []

  const allFiles = []
  const rawDiffParts = []
  const repoSummaries = []
  let aggregateCommits = []
  let aggregateBaseRefs = []
  let resolvedBaseRef
  let resolvedCommitSha
  let resolvedTurnId = typeof req.turnId === "string" ? req.turnId : undefined
  let usedBytes = 0
  let truncated = false

  for (const repoDir of repoDirs) {
    const repoPath = repoDir ? path.join(realRoot, repoDir) : realRoot
    let realRepoRoot
    try {
      realRepoRoot = await fs.promises.realpath(repoPath)
    } catch {
      continue
    }
    if (!wsIsInsideRealRoot(realRoot, realRepoRoot, { allowEqual: repoDir === "" })) continue

    const { branch, hasHead } = await wsGetHeadAndBranch(realRepoRoot)
    const { availableBaseRefs } = await wsDetectBaseRefs(realRepoRoot)
    if (aggregateBaseRefs.length === 0 && availableBaseRefs.length > 0) aggregateBaseRefs = availableBaseRefs
    if (aggregateCommits.length === 0 && hasHead) {
      aggregateCommits = await wsListRepoCommits(realRepoRoot, WS_MAX_COMMITS)
    }

    let diffRangeArgs = []
    let includeUntracked = false

    if (diffSource === "uncommitted") {
      diffRangeArgs = [hasHead ? "HEAD" : WS_GIT_EMPTY_TREE_HASH]
      includeUntracked = true
    } else if (diffSource === "branch") {
      let baseRef = availableBaseRefs[0] || "HEAD"
      if (typeof req.baseRef === "string" && wsIsValidGitBranchOrRef(req.baseRef.trim())) {
        const ok = (await wsRunGit(realRepoRoot, ["rev-parse", "--verify", "--quiet", `${req.baseRef.trim()}^{commit}`])).ok
        if (ok) baseRef = req.baseRef.trim()
      }
      resolvedBaseRef = baseRef
      if (hasHead && baseRef !== "HEAD") {
        const mb = await wsRunGit(realRepoRoot, ["merge-base", baseRef, "HEAD"])
        diffRangeArgs = [mb.ok && mb.stdout.trim() ? mb.stdout.trim() : baseRef]
      } else {
        diffRangeArgs = [hasHead ? "HEAD" : WS_GIT_EMPTY_TREE_HASH]
      }
      includeUntracked = true
    } else if (diffSource === "commit") {
      const repoCommits = aggregateCommits.length > 0 ? aggregateCommits : await wsListRepoCommits(realRepoRoot, WS_MAX_COMMITS)
      if (aggregateCommits.length === 0) aggregateCommits = repoCommits
      let targetSha = typeof req.commitSha === "string" ? req.commitSha.trim() : ""
      if (targetSha) {
        if (!WS_COMMIT_SHA_RE.test(targetSha)) {
          return { ok: false, status: 400, code: "invalid_path", error: "Invalid commit SHA." }
        }
      } else if (repoCommits.length > 0) {
        targetSha = repoCommits[0].sha
      }
      if (targetSha) {
        const ver = await wsRunGit(realRepoRoot, ["rev-parse", "--verify", "--quiet", `${targetSha}^{commit}`])
        if (ver.ok) {
          resolvedCommitSha = ver.stdout.trim() || targetSha
          const hasParent = (await wsRunGit(realRepoRoot, ["rev-parse", "--verify", "--quiet", `${resolvedCommitSha}^`])).ok
          diffRangeArgs = [hasParent ? `${resolvedCommitSha}^` : WS_GIT_EMPTY_TREE_HASH, resolvedCommitSha]
        }
      }
    } else if (diffSource === "turn") {
      let toRef = typeof req.toRef === "string" ? req.toRef.trim() : ""
      let fromRef = typeof req.fromRef === "string" ? req.fromRef.trim() : ""
      if (toRef && !wsIsValidGitBranchOrRef(toRef)) {
        return { ok: false, status: 400, code: "invalid_path", error: "Invalid toRef." }
      }
      if (fromRef && !wsIsValidGitBranchOrRef(fromRef)) {
        return { ok: false, status: 400, code: "invalid_path", error: "Invalid fromRef." }
      }
      if (!toRef && threadId) {
        const nonBase = threadCheckpoints.filter((c) => c.turnId !== WS_CHECKPOINT_BASELINE_TURN)
        const idx = resolvedTurnId ? nonBase.findIndex((c) => c.turnId === resolvedTurnId) : nonBase.length - 1
        if (idx >= 0) {
          toRef = nonBase[idx].ref
          resolvedTurnId = nonBase[idx].turnId
          if (!fromRef) {
            if (idx > 0) fromRef = nonBase[idx - 1].ref
            else {
              const base = threadCheckpoints.find((c) => c.turnId === WS_CHECKPOINT_BASELINE_TURN)
              fromRef = base ? base.ref : ""
            }
          }
        } else if (resolvedTurnId) {
          toRef = wsBuildCheckpointRef(threadId, resolvedTurnId) || ""
        }
      }
      if (toRef) {
        const hasTo = (await wsRunGit(realRepoRoot, ["rev-parse", "--verify", "--quiet", `${toRef}^{commit}`])).ok
        if (hasTo) {
          let resolvedFrom = fromRef
          if (resolvedFrom) {
            const hasFrom = (await wsRunGit(realRepoRoot, ["rev-parse", "--verify", "--quiet", `${resolvedFrom}^{commit}`])).ok
            if (!hasFrom) resolvedFrom = ""
          }
          if (!resolvedFrom) {
            const p = await wsRunGit(realRepoRoot, ["rev-parse", "--verify", "--quiet", `${toRef}^`])
            resolvedFrom = p.ok ? `${toRef}^` : WS_GIT_EMPTY_TREE_HASH
          }
          diffRangeArgs = [resolvedFrom, toRef]
        }
      }
    }

    const repoFiles = []
    if (diffRangeArgs.length > 0) {
      const diffArgs = [...diffFlags, ...diffRangeArgs, "--"]
      const diffCaptureCap = Math.max(WS_MAX_DIFF_BYTES + 64 * 1024, 512 * 1024)
      const diffRes = await wsRunGitBounded(realRepoRoot, diffArgs, diffCaptureCap)
      if (diffRes.ok) repoFiles.push(...wsParseGitUnifiedDiff(diffRes.stdout))
      if (diffRes.overflowed) {
        truncated = true
        let droppedTrailingChunk = false
        while (repoFiles.length > 0 && wsHasIncompleteOverflowHeader(repoFiles[repoFiles.length - 1])) {
          repoFiles.pop()
          droppedTrailingChunk = true
        }
        const [numstatRes, nameStatusRes] = await Promise.all([
          wsRunGitBounded(
            realRepoRoot,
            ["-c", "core.quotepath=false", "-c", "core.fsmonitor=false", "diff", "--find-renames", ...(ignoreWhitespace ? ["-w"] : []), "--numstat", "-z", ...diffRangeArgs, "--"],
            WS_GIT_MAX_BUFFER_BYTES
          ),
          wsRunGitBounded(
            realRepoRoot,
            ["-c", "core.quotepath=false", "-c", "core.fsmonitor=false", "diff", "--find-renames", ...(ignoreWhitespace ? ["-w"] : []), "--name-status", "-z", ...diffRangeArgs, "--"],
            WS_GIT_MAX_BUFFER_BYTES
          )
        ])
        if (numstatRes.ok) {
          const statusByPath = nameStatusRes.ok
            ? wsParseGitNameStatusZ(nameStatusRes.stdout, nameStatusRes.overflowed)
            : new Map()
          const numstatEntries = wsParseGitNumstatZ(numstatRes.stdout, {
            truncated: numstatRes.overflowed,
            statusByPath
          })
          if (numstatEntries.length > 0) {
            const validNumstatPaths = new Set(numstatEntries.map((e) => e.path))
            while (repoFiles.length > 0 && !validNumstatPaths.has(repoFiles[repoFiles.length - 1].path)) {
              repoFiles.pop()
              droppedTrailingChunk = true
            }
          }
          if (!droppedTrailingChunk && repoFiles.length > 0) {
            const last = repoFiles[repoFiles.length - 1]
            if (!last.patch.includes("diff truncated")) {
              repoFiles[repoFiles.length - 1] = {
                ...last,
                patch: `${last.patch}\n... (diff truncated at ${WS_MAX_DIFF_BYTES} byte budget)`
              }
            }
          }
          const indexByPath = new Map()
          for (let idx = 0; idx < repoFiles.length; idx++) indexByPath.set(repoFiles[idx].path, idx)
          for (const entry of numstatEntries) {
            const existingIdx = indexByPath.get(entry.path)
            if (existingIdx !== undefined) {
              repoFiles[existingIdx] = {
                ...repoFiles[existingIdx],
                status: entry.status,
                additions: entry.additions,
                deletions: entry.deletions
              }
            } else {
              indexByPath.set(entry.path, repoFiles.length)
              repoFiles.push({
                path: entry.path,
                status: entry.status,
                additions: entry.additions,
                deletions: entry.deletions,
                patch: `diff --git a/${entry.path} b/${entry.path}\n... (diff omitted: byte budget reached)`
              })
            }
          }
        } else if (!droppedTrailingChunk && repoFiles.length > 0) {
          const last = repoFiles[repoFiles.length - 1]
          if (!last.patch.includes("diff truncated")) {
            repoFiles[repoFiles.length - 1] = {
              ...last,
              patch: `${last.patch}\n... (diff truncated at ${WS_MAX_DIFF_BYTES} byte budget)`
            }
          }
        }
      }
    }

    if (includeUntracked) {
      const seen = new Set(repoFiles.map((f) => f.path))
      const untrackedRes = await wsRunGitBounded(
        realRepoRoot,
        ["-c", "core.quotepath=false", "-c", "core.fsmonitor=false", "ls-files", "--others", "--exclude-standard", "-z"],
        WS_GIT_MAX_BUFFER_BYTES
      )
      if (untrackedRes.ok && untrackedRes.stdout.length > 0) {
        const rawTokens = untrackedRes.stdout.split("\0")
        if (untrackedRes.overflowed) {
          truncated = true
          rawTokens.pop()
        }
        const untrackedPaths = rawTokens.filter((p) => p.length > 0)
        if (untrackedPaths.length > WS_MAX_UNTRACKED_FILES) truncated = true
        for (const rawRel of untrackedPaths.slice(0, WS_MAX_UNTRACKED_FILES)) {
          const v = wsValidateRelativePath(rawRel, { allowEmpty: false })
          if (!v.ok) continue
          const relUntracked = v.path
          if (seen.has(relUntracked) || wsHasGitMetadataSegment(relUntracked)) continue
          const absUntracked = path.resolve(realRepoRoot, relUntracked)
          if (!wsIsInsideRealRoot(realRepoRoot, absUntracked)) continue
          const lst = await wsLstatSafe(absUntracked)
          if (!lst || lst.isSymbolicLink() || !lst.isFile()) continue
          let realFile
          try { realFile = await fs.promises.realpath(absUntracked) } catch { continue }
          if (!wsIsInsideRealRoot(realRepoRoot, realFile)) continue
          const resolvedRel = path.relative(realRepoRoot, realFile).split(path.sep).join("/")
          if (wsHasGitMetadataSegment(resolvedRel)) continue
          seen.add(relUntracked)
          const read = await wsReadBoundedTextFile(realFile, WS_MAX_UNTRACKED_FILE_BYTES)
          if (read.ok) {
            const synth = wsBuildSyntheticUntrackedPatch(relUntracked, read.content, read.truncated)
            if (read.truncated) truncated = true
            repoFiles.push({
              path: relUntracked,
              status: "untracked",
              additions: synth.additions,
              deletions: 0,
              patch: synth.patch
            })
          } else if (read.code === "binary_file") {
            repoFiles.push({
              path: relUntracked,
              status: "untracked",
              additions: 0,
              deletions: 0,
              patch: wsBuildBinaryUntrackedPatch(relUntracked)
            })
          }
        }
      }
    }

    repoSummaries.push({
      dir: repoDir || ".",
      branch,
      clean: repoFiles.length === 0,
      fileCount: repoFiles.length
    })

    for (const file of repoFiles) {
      const prefixedPath = repoDir ? `${repoDir}/${file.path}` : file.path
      const prefixedPatch = repoDir ? wsPrefixDiffPatch(repoDir, file.patch) : file.patch
      const patchBytes = Buffer.byteLength(prefixedPatch, "utf8")
      if (usedBytes + patchBytes <= WS_MAX_DIFF_BYTES) {
        usedBytes += patchBytes + 1
        rawDiffParts.push(prefixedPatch)
        allFiles.push({ ...file, path: prefixedPath, patch: prefixedPatch })
      } else {
        truncated = true
        const remaining = WS_MAX_DIFF_BYTES - usedBytes
        if (remaining > 128) {
          const clipped = new TextDecoder("utf-8").decode(
            Buffer.from(prefixedPatch, "utf8").subarray(0, remaining),
            { stream: true }
          )
          const notice = `${clipped}\n... (diff truncated at ${WS_MAX_DIFF_BYTES} byte budget)`
          usedBytes = WS_MAX_DIFF_BYTES
          rawDiffParts.push(notice)
          allFiles.push({ ...file, path: prefixedPath, patch: notice })
        } else {
          allFiles.push({
            ...file,
            path: prefixedPath,
            patch: `diff --git a/${prefixedPath} b/${prefixedPath}\n... (diff omitted: byte budget reached)`
          })
        }
      }
    }
  }

  let aggregateBranch = ""
  if (repoSummaries.length === 1) {
    aggregateBranch = repoSummaries[0].branch
  } else if (repoSummaries.length > 1) {
    const nonEmpty = repoSummaries.map((r) => r.branch).filter((b) => b.length > 0)
    const unique = new Set(nonEmpty)
    aggregateBranch =
      unique.size === 1
        ? nonEmpty[0]
        : repoSummaries.map((r) => `${r.dir}:${r.branch || "HEAD"}`).join(", ")
  }

  const nonBaselineTurns = threadCheckpoints.filter((c) => c.turnId !== WS_CHECKPOINT_BASELINE_TURN)

  return wsClampResponseToInlineBudget({
    ok: true,
    action: "diff",
    data: {
      cwd: realRoot,
      isGitRepo: true,
      branch: aggregateBranch,
      clean: allFiles.length === 0,
      files: allFiles,
      rawDiff: rawDiffParts.join("\n"),
      ...(truncated ? { truncated: true } : {}),
      repos: repoSummaries,
      diffSource,
      ...(resolvedBaseRef ? { baseRef: resolvedBaseRef } : {}),
      ...(aggregateBaseRefs.length > 0 ? { availableBaseRefs: aggregateBaseRefs } : {}),
      ...(resolvedCommitSha ? { commitSha: resolvedCommitSha } : {}),
      ...(aggregateCommits.length > 0 ? { commits: aggregateCommits } : {}),
      ...(resolvedTurnId ? { turnId: resolvedTurnId } : {}),
      ...(nonBaselineTurns.length > 0 ? { turns: nonBaselineTurns } : {}),
      ...(ignoreWhitespace ? { ignoreWhitespace: true } : {}),
      ...(activeRepoDir ? { activeRepoDir } : {}),
      source: "desktop_host"
    }
  })
}

/**
 * Intercepts `__oa_workspace__ b64:<base64url>` (or plain JSON for unit tests)
 * strictly in-process BEFORE NIP-WS cwd check and BEFORE `/bin/sh`.
 * Returns `null` for normal shell commands.
 */
export const executeDesktopWorkspaceCommand = async (
  command,
  { realRoots = [], admittedWorktreeRoots = [], worktreeOpts = undefined, onAdmitWorktree = undefined } = {}
) => {
  if (typeof command !== "string" || !command.startsWith(DESKTOP_WORKSPACE_COMMAND_PREFIX)) {
    return null
  }
  const startedAt = Date.now()
  const rest = command.slice(DESKTOP_WORKSPACE_COMMAND_PREFIX.length).trim()
  let rawJson = rest
  if (rest.startsWith("b64:")) {
    const encoded = rest.slice(4)
    if (!/^[A-Za-z0-9_-]*$/.test(encoded)) {
      const errRes = {
        ok: false,
        status: 400,
        code: "invalid_path",
        error: "Malformed base64url payload for __oa_workspace__ command."
      }
      return {
        refused: false,
        status: "completed",
        exitCode: 1,
        signal: null,
        stdout: `${JSON.stringify(errRes)}\n`,
        stderr: "",
        truncated: false,
        durationMs: Date.now() - startedAt
      }
    }
    try {
      rawJson = Buffer.from(encoded, "base64url").toString("utf8")
    } catch {
      const errRes = {
        ok: false,
        status: 400,
        code: "invalid_path",
        error: "Malformed base64url payload for __oa_workspace__ command."
      }
      return {
        refused: false,
        status: "completed",
        exitCode: 1,
        signal: null,
        stdout: `${JSON.stringify(errRes)}\n`,
        stderr: "",
        truncated: false,
        durationMs: Date.now() - startedAt
      }
    }
  }

  let parsed
  try {
    parsed = JSON.parse(rawJson)
  } catch {
    const errRes = {
      ok: false,
      status: 400,
      code: "invalid_path",
      error: "Malformed JSON payload for __oa_workspace__ command."
    }
    return {
      refused: false,
      status: "completed",
      exitCode: 1,
      signal: null,
      stdout: `${JSON.stringify(errRes)}\n`,
      stderr: "",
      truncated: false,
      durationMs: Date.now() - startedAt
    }
  }

  let response
  try {
    response = await handleDesktopWorkspaceRequest(parsed, {
      realRoots,
      admittedWorktreeRoots,
      worktreeOpts,
      onAdmitWorktree
    })
  } catch (err) {
    response = {
      ok: false,
      status: 500,
      code: "upstream_error",
      error: err instanceof Error ? err.message : String(err)
    }
  }

  return {
    refused: false,
    status: "completed",
    exitCode: response.ok ? 0 : 1,
    signal: null,
    stdout: `${JSON.stringify(response)}\n`,
    stderr: "",
    truncated: false,
    durationMs: Date.now() - startedAt
  }
}

// ---- Cloud ↔ Local Git Branch & Working-Tree Patch Handoff (`__oa_handoff__` / `git_handoff`) ----

const DESKTOP_HANDOFF_MAX_PATCH_BYTES = 1_500_000
const DESKTOP_HANDOFF_MAX_TOTAL_BYTES = 2_000_000
const DESKTOP_HANDOFF_MAX_UNTRACKED_FILES = 64
const DESKTOP_HANDOFF_MAX_UNTRACKED_FILE_BYTES = 256 * 1024

const isSafeDesktopHandoffRelPath = (relPath) => {
  if (typeof relPath !== "string" || relPath.length === 0 || relPath.length > 512) return false
  if (relPath.startsWith("/") || relPath.startsWith("\\") || relPath.includes("\0")) return false
  for (const part of relPath.split(/[\\/]+/)) {
    if (part === "" || part === "." || part === ".." || part === ".git") return false
  }
  return true
}

const isInsideDesktopRealDir = (realRoot, realTarget, allowEqual = false) => {
  const rel = path.relative(realRoot, realTarget)
  if (rel === "") return allowEqual
  return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
}

const resolveDesktopHandoffRepoDir = (
  req,
  { realRoots = [], admittedWorktreeRoots = [], worktreeOpts = undefined } = {}
) => {
  const worktreeRoot = resolveManagedWorktreeRoot(worktreeOpts)
  const threadId = typeof req.threadId === "string" ? req.threadId.trim() : ""
  const explicitCwd = typeof req.cwd === "string" ? req.cwd.trim() : ""
  const rawRepo = typeof req.repo === "string" && req.repo.trim().length > 0 ? req.repo.trim() : undefined
  const allowedRoots = [...realRoots, ...Array.from(admittedWorktreeRoots)]

  // 1. Prefer an existing managed worktree for threadId
  if (isValidWorktreeThreadId(threadId)) {
    const threadDir = path.join(worktreeRoot, threadId)
    if (fs.existsSync(threadDir)) {
      if (rawRepo) {
        const parsedRepo = parseWorktreeRepoSlug(rawRepo)
        if (parsedRepo.ok) {
          const wtPath = path.join(threadDir, parsedRepo.repoDir)
          const check = checkManagedWorktreeContainment(wtPath, worktreeRoot, { requireExisting: true })
          if (check.ok && fs.existsSync(path.join(check.canonicalTarget, ".git"))) {
            return { ok: true, repoPath: check.canonicalTarget, repoDir: parsedRepo.repoDir }
          }
        }
      } else {
        try {
          for (const entry of fs.readdirSync(threadDir, { withFileTypes: true })) {
            if (!entry.isDirectory() || entry.isSymbolicLink() || entry.name.startsWith(".")) continue
            const wtPath = path.join(threadDir, entry.name)
            const check = checkManagedWorktreeContainment(wtPath, worktreeRoot, { requireExisting: true })
            if (check.ok && fs.existsSync(path.join(check.canonicalTarget, ".git"))) {
              return { ok: true, repoPath: check.canonicalTarget, repoDir: entry.name }
            }
          }
        } catch {
          // fall through
        }
      }
    }
  }

  // 2. Explicit cwd if strictly inside admitted roots or managed worktree root
  if (explicitCwd.length > 0 && fs.existsSync(explicitCwd)) {
    try {
      const realCwd = fs.realpathSync(explicitCwd)
      const inAdmitted = allowedRoots.some((r) => isInsideDesktopRealDir(r, realCwd, true))
      const inWorktree = checkManagedWorktreeContainment(realCwd, worktreeRoot, { requireExisting: true }).ok
      if ((inAdmitted || inWorktree) && fs.existsSync(path.join(realCwd, ".git"))) {
        return { ok: true, repoPath: realCwd, repoDir: path.basename(realCwd) || "." }
      }
    } catch {
      // fall through
    }
  }

  // 3. Match admitted root directly by repo slug or single admitted git repo
  if (rawRepo) {
    const parsedRepo = parseWorktreeRepoSlug(rawRepo)
    if (parsedRepo.ok) {
      const baseRepo = findBaseRepoForWorktree(parsedRepo.slug, parsedRepo.repoDir, realRoots)
      if (baseRepo && fs.existsSync(path.join(baseRepo, ".git"))) {
        return { ok: true, repoPath: baseRepo, repoDir: parsedRepo.repoDir }
      }
    }
  }

  for (const root of realRoots) {
    if (fs.existsSync(path.join(root, ".git"))) {
      return { ok: true, repoPath: root, repoDir: path.basename(root) || "." }
    }
  }

  return {
    ok: false,
    status: 404,
    code: "not_found",
    error: "No admitted git repository or thread worktree found for handoff."
  }
}

export const handleDesktopHandoffRequest = async (
  req,
  {
    realRoots = [],
    admittedWorktreeRoots = [],
    worktreeOpts = undefined,
    onAdmitWorktree = undefined
  } = {}
) => {
  if (!req || typeof req !== "object" || Array.isArray(req)) {
    return { ok: false, status: 400, code: "invalid_request", error: "Desktop handoff request must be a JSON object." }
  }

  if (req.action === "snapshot") {
    const located = resolveDesktopHandoffRepoDir(req, { realRoots, admittedWorktreeRoots, worktreeOpts })
    if (!located.ok) return located

    const repoPath = located.repoPath
    const [branchRes, headRes, remoteRes, diffRes, untrackedRes, namesRes] = await Promise.all([
      execGit(["-C", repoPath, "rev-parse", "--abbrev-ref", "HEAD"]),
      execGit(["-C", repoPath, "rev-parse", "HEAD"]),
      execGit(["-C", repoPath, "remote", "get-url", "origin"]),
      execGit(["-C", repoPath, "-c", "core.quotepath=false", "diff", "--no-color", "--no-ext-diff", "--binary", "HEAD"]),
      execGit(["-C", repoPath, "ls-files", "--others", "--exclude-standard"]),
      execGit(["-C", repoPath, "diff", "--name-only", "HEAD"])
    ])

    const rawBranch = branchRes.ok ? branchRes.stdout.trim() : ""
    const effectiveBranch =
      rawBranch && rawBranch !== "HEAD" && isValidWorktreeBranchName(rawBranch)
        ? rawBranch
        : typeof req.branchName === "string" && isValidWorktreeBranchName(req.branchName.trim())
          ? req.branchName.trim()
          : "main"
    const headSha = headRes.ok ? headRes.stdout.trim() : ""
    const remoteUrl = remoteRes.ok ? remoteRes.stdout.trim() : ""
    const repoSlug = parseGitHubSlugFromGitConfig(path.join(repoPath, ".git", "config")) || undefined

    let pushed = false
    let pushError = undefined
    if (req.pushBranch !== false && remoteUrl.length > 0 && headSha.length > 0 && isValidWorktreeBranchName(effectiveBranch)) {
      const pushRes = await execGit(
        ["-C", repoPath, "push", "-u", "origin", `HEAD:refs/heads/${effectiveBranch}`],
        WORKTREE_FETCH_TIMEOUT_MS
      )
      if (pushRes.ok) {
        pushed = true
      } else {
        pushError = (pushRes.stderr || pushRes.stdout).trim().slice(0, 240) || "git push failed"
      }
    }

    let totalBytes = 0
    let patch = diffRes.ok ? diffRes.stdout : ""
    let truncated = false
    const patchBytes = Buffer.byteLength(patch, "utf8")
    if (patchBytes > DESKTOP_HANDOFF_MAX_PATCH_BYTES || totalBytes + patchBytes > DESKTOP_HANDOFF_MAX_TOTAL_BYTES) {
      patch = ""
      truncated = true
    } else {
      totalBytes += patchBytes
    }

    const dirtyFilesSet = new Set()
    if (namesRes.ok) {
      for (const line of namesRes.stdout.split("\n")) {
        const clean = line.trim()
        if (clean.length > 0) dirtyFilesSet.add(clean)
      }
    }

    const untrackedFiles = []
    if (untrackedRes.ok && untrackedRes.stdout.trim().length > 0) {
      const relPaths = untrackedRes.stdout
        .split("\n")
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
        .slice(0, DESKTOP_HANDOFF_MAX_UNTRACKED_FILES)
      for (const relPath of relPaths) {
        if (!isSafeDesktopHandoffRelPath(relPath)) continue
        dirtyFilesSet.add(relPath)
        const absPath = path.join(repoPath, relPath)
        try {
          const st = fs.lstatSync(absPath)
          if (!st.isFile() || st.isSymbolicLink()) continue
          if (st.size > DESKTOP_HANDOFF_MAX_UNTRACKED_FILE_BYTES) {
            truncated = true
            continue
          }
          const raw = fs.readFileSync(absPath)
          if (raw.includes(0)) continue
          const content = raw.toString("utf8")
          const bytes = Buffer.byteLength(content, "utf8")
          if (totalBytes + bytes > DESKTOP_HANDOFF_MAX_TOTAL_BYTES) {
            truncated = true
            break
          }
          totalBytes += bytes
          untrackedFiles.push({ path: relPath, content })
        } catch {
          // ignore transient unreadable file
        }
      }
    }

    return {
      ok: true,
      action: "snapshot",
      snapshot: {
        version: 1,
        capturedAtMs: Date.now(),
        sessionId: typeof req.threadId === "string" ? req.threadId : "",
        source: "desktop",
        branchName: effectiveBranch,
        headSha,
        repos: [
          {
            repoDir: located.repoDir,
            ...(repoSlug ? { repoSlug } : {}),
            branch: effectiveBranch,
            headSha,
            pushed,
            ...(pushError ? { pushError } : {}),
            patch,
            untrackedFiles,
            dirtyFiles: Array.from(dirtyFilesSet),
            ...(truncated ? { truncated: true } : {})
          }
        ]
      }
    }
  }

  if (req.action === "apply") {
    const snapshot = req.snapshot
    if (!snapshot || typeof snapshot !== "object" || !Array.isArray(snapshot.repos)) {
      return { ok: false, status: 400, code: "invalid_request", error: "Missing git handoff snapshot payload." }
    }
    const threadId = typeof req.threadId === "string" ? req.threadId.trim() : ""
    const requestedBranch =
      typeof req.branchName === "string" && isValidWorktreeBranchName(req.branchName.trim())
        ? req.branchName.trim()
        : isValidWorktreeBranchName(snapshot.branchName)
          ? snapshot.branchName
          : "main"

    let targetRepoPath = null
    let targetRepoDir = "."
    const rawRepo =
      (typeof req.repo === "string" && req.repo.trim().length > 0 ? req.repo.trim() : undefined) ||
      (snapshot.repos[0] && typeof snapshot.repos[0].repoSlug === "string" ? snapshot.repos[0].repoSlug : undefined)

    if (rawRepo && isValidWorktreeThreadId(threadId)) {
      const ensured = await handleDesktopWorktreeRequest(
        {
          action: "ensure",
          threadId,
          repo: rawRepo,
          branch: requestedBranch,
          ...(typeof req.baseRef === "string" && req.baseRef.trim().length > 0 ? { baseRef: req.baseRef.trim() } : {})
        },
        { realRoots, worktreeOpts, onAdmitWorktree }
      )
      if (ensured.ok && ensured.worktreePath) {
        targetRepoPath = ensured.worktreePath
        targetRepoDir = ensured.repoDir || targetRepoDir
      }
    }

    if (!targetRepoPath) {
      const located = resolveDesktopHandoffRepoDir(req, { realRoots, admittedWorktreeRoots, worktreeOpts })
      if (!located.ok) return located
      targetRepoPath = located.repoPath
      targetRepoDir = located.repoDir
    }

    const appliedRepos = []
    const failedRepos = []
    const reposToApply = snapshot.repos.length > 0
      ? snapshot.repos
      : [{ repoDir: targetRepoDir, branch: requestedBranch, headSha: snapshot.headSha || "", patch: "", untrackedFiles: [] }]

    for (const repo of reposToApply) {
      const desiredBranch =
        typeof req.branchName === "string" && isValidWorktreeBranchName(req.branchName.trim())
          ? req.branchName.trim()
          : isValidWorktreeBranchName(repo.branch)
            ? repo.branch
            : requestedBranch

      let fetched = false
      const remoteRes = await execGit(["-C", targetRepoPath, "remote", "get-url", "origin"])
      if (remoteRes.ok && remoteRes.stdout.trim().length > 0) {
        const fetchRes = await execGit(["-C", targetRepoPath, "fetch", "origin", desiredBranch], WORKTREE_FETCH_TIMEOUT_MS)
        fetched = fetchRes.ok
      }

      let checkoutRes
      if (fetched) {
        checkoutRes = await execGit(["-C", targetRepoPath, "checkout", "-B", desiredBranch, "FETCH_HEAD"])
      } else if (typeof repo.headSha === "string" && /^[0-9a-f]{7,40}$/i.test(repo.headSha)) {
        const hasSha = await execGit(["-C", targetRepoPath, "cat-file", "-e", `${repo.headSha}^{commit}`])
        checkoutRes = hasSha.ok
          ? await execGit(["-C", targetRepoPath, "checkout", "-B", desiredBranch, repo.headSha])
          : await execGit(["-C", targetRepoPath, "checkout", "-B", desiredBranch])
      } else {
        checkoutRes = await execGit(["-C", targetRepoPath, "checkout", "-B", desiredBranch])
      }
      if (!checkoutRes.ok) {
        failedRepos.push({
          repoDir: repo.repoDir || targetRepoDir,
          error: `git checkout -B ${desiredBranch} failed: ${(checkoutRes.stderr || checkoutRes.stdout).trim()}`
        })
        continue
      }

      let patchApplied = false
      let patchError = null
      const patchText = typeof repo.patch === "string" ? repo.patch : ""
      if (patchText.length > 0) {
        const patchFile = path.join(os.tmpdir(), `oa-desktop-handoff-${randomBytes(8).toString("hex")}.patch`)
        try {
          fs.writeFileSync(patchFile, patchText, "utf8")
          let applyRes = await execGit(["-C", targetRepoPath, "apply", "--whitespace=nowarn", "--3way", patchFile])
          if (!applyRes.ok) {
            applyRes = await execGit(["-C", targetRepoPath, "apply", "--whitespace=nowarn", patchFile])
          }
          if (applyRes.ok) {
            patchApplied = true
          } else {
            patchError = (applyRes.stderr || applyRes.stdout).trim() || "git apply failed"
          }
        } catch (err) {
          patchError = err instanceof Error ? err.message : String(err)
        } finally {
          try {
            fs.rmSync(patchFile, { force: true })
          } catch {
            // ignore
          }
        }
      }

      let untrackedWritten = 0
      const realRepoPath = fs.realpathSync(targetRepoPath)
      const untracked = Array.isArray(repo.untrackedFiles) ? repo.untrackedFiles : []
      for (const uf of untracked) {
        if (!uf || typeof uf !== "object" || !isSafeDesktopHandoffRelPath(uf.path) || typeof uf.content !== "string") {
          continue
        }
        const targetPath = path.resolve(realRepoPath, uf.path)
        if (!isInsideDesktopRealDir(realRepoPath, targetPath, false)) continue
        try {
          const parentDir = path.dirname(targetPath)
          fs.mkdirSync(parentDir, { recursive: true })
          const realParent = fs.realpathSync(parentDir)
          if (!isInsideDesktopRealDir(realRepoPath, realParent, true)) continue
          let existing = null
          try {
            existing = fs.lstatSync(targetPath)
          } catch {
            existing = null
          }
          if (existing && existing.isSymbolicLink()) continue
          fs.writeFileSync(targetPath, uf.content, "utf8")
          untrackedWritten += 1
        } catch {
          // ignore single file write failure
        }
      }

      if (patchError !== null) {
        failedRepos.push({ repoDir: repo.repoDir || targetRepoDir, error: patchError })
        continue
      }

      const [finalBranchRes, finalHeadRes] = await Promise.all([
        execGit(["-C", targetRepoPath, "rev-parse", "--abbrev-ref", "HEAD"]),
        execGit(["-C", targetRepoPath, "rev-parse", "HEAD"])
      ])
      appliedRepos.push({
        repoDir: repo.repoDir || targetRepoDir,
        branch: finalBranchRes.ok ? finalBranchRes.stdout.trim() : desiredBranch,
        headSha: finalHeadRes.ok ? finalHeadRes.stdout.trim() : (repo.headSha || ""),
        fetched,
        patchApplied,
        untrackedWritten,
        worktreePath: realRepoPath
      })
    }

    const primary = appliedRepos[0]
    return {
      ok: failedRepos.length === 0,
      action: "apply",
      result: {
        ok: failedRepos.length === 0,
        target: "desktop",
        branchName: primary?.branch || requestedBranch,
        headSha: primary?.headSha || snapshot.headSha || "",
        appliedRepos,
        failedRepos
      }
    }
  }

  return {
    ok: false,
    status: 400,
    code: "invalid_request",
    error: `Unsupported desktop handoff action: ${String(req.action ?? "")}`
  }
}

export const executeDesktopHandoffCommand = async (
  command,
  {
    realRoots = [],
    admittedWorktreeRoots = [],
    worktreeOpts = undefined,
    onAdmitWorktree = undefined
  } = {}
) => {
  if (typeof command !== "string" || !command.startsWith(DESKTOP_HANDOFF_COMMAND_PREFIX)) {
    return null
  }
  const startedAt = Date.now()
  const rest = command.slice(DESKTOP_HANDOFF_COMMAND_PREFIX.length).trim()
  let rawJson = rest
  if (rest.startsWith("b64:")) {
    const encoded = rest.slice(4)
    if (!/^[A-Za-z0-9_-]*$/.test(encoded)) {
      const errRes = { ok: false, status: 400, code: "invalid_request", error: "Malformed base64url payload for __oa_handoff__ command." }
      return {
        refused: false,
        status: "completed",
        exitCode: 1,
        signal: null,
        stdout: `${JSON.stringify(errRes)}\n`,
        stderr: "",
        truncated: false,
        durationMs: Date.now() - startedAt
      }
    }
    try {
      rawJson = Buffer.from(encoded, "base64url").toString("utf8")
    } catch {
      const errRes = { ok: false, status: 400, code: "invalid_request", error: "Malformed base64url payload for __oa_handoff__ command." }
      return {
        refused: false,
        status: "completed",
        exitCode: 1,
        signal: null,
        stdout: `${JSON.stringify(errRes)}\n`,
        stderr: "",
        truncated: false,
        durationMs: Date.now() - startedAt
      }
    }
  }

  let parsed
  try {
    parsed = JSON.parse(rawJson)
  } catch {
    const errRes = { ok: false, status: 400, code: "invalid_request", error: "Malformed JSON payload for __oa_handoff__ command." }
    return {
      refused: false,
      status: "completed",
      exitCode: 1,
      signal: null,
      stdout: `${JSON.stringify(errRes)}\n`,
      stderr: "",
      truncated: false,
      durationMs: Date.now() - startedAt
    }
  }

  let response
  try {
    response = await handleDesktopHandoffRequest(parsed, {
      realRoots,
      admittedWorktreeRoots,
      worktreeOpts,
      onAdmitWorktree
    })
  } catch (err) {
    response = {
      ok: false,
      status: 500,
      code: "upstream_error",
      error: err instanceof Error ? err.message : String(err)
    }
  }

  return {
    refused: false,
    status: "completed",
    exitCode: response.ok ? 0 : 1,
    signal: null,
    stdout: `${JSON.stringify(response)}\n`,
    stderr: "",
    truncated: false,
    durationMs: Date.now() - startedAt
  }
}

// ---- Persistent Workstation PTY Manager (`__oa_pty__` / `pty_terminal`) ----

const DESKTOP_PTY_MAX_SCROLLBACK_LINES = 5_000
const DESKTOP_PTY_MAX_SCROLLBACK_BYTES = 8 * 1024 * 1024
const DESKTOP_PTY_MAX_PER_SESSION = 8
const DESKTOP_PTY_MAX_INPUT_BYTES = 64 * 1024
const DESKTOP_PTY_IDLE_TIMEOUT_MS = 30 * 60 * 1000
const DESKTOP_PTY_INLINE_POLL_MAX_BYTES = 180 * 1024
const DESKTOP_PTY_VALID_TID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/

const DESKTOP_PYTHON_PTY_HELPER = `
import base64, errno, fcntl, json, os, pty, select, signal, struct, sys, termios, time

def set_winsize(fd, rows, cols):
    try:
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
    except OSError:
        pass

def terminate_pgrp(pid, grace=0.5):
    try:
        os.killpg(pid, signal.SIGTERM)
    except OSError:
        try:
            os.kill(pid, signal.SIGTERM)
        except OSError:
            return
    deadline = time.monotonic() + grace
    while time.monotonic() < deadline:
        try:
            wpid, _ = os.waitpid(pid, os.WNOHANG)
            if wpid == pid:
                return
        except ChildProcessError:
            return
        time.sleep(0.02)
    try:
        os.killpg(pid, signal.SIGKILL)
    except OSError:
        try:
            os.kill(pid, signal.SIGKILL)
        except OSError:
            pass

def write_all_nonblocking(fd, data, timeout=2.0):
    view = memoryview(data)
    written = 0
    deadline = time.monotonic() + timeout
    while written < len(view):
        try:
            n = os.write(fd, view[written:])
            if n <= 0:
                break
            written += n
        except BlockingIOError:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            select.select([], [fd], [], min(0.05, remaining))
        except OSError as exc:
            if exc.errno in (errno.EAGAIN, errno.EWOULDBLOCK):
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    break
                select.select([], [fd], [], min(0.05, remaining))
            else:
                break

def write_all_stdout(data):
    view = memoryview(data)
    written = 0
    while written < len(view):
        try:
            n = os.write(1, view[written:])
            if n <= 0:
                break
            written += n
        except InterruptedError:
            continue
        except (BrokenPipeError, OSError):
            return False
    return True

def main():
    shell = sys.argv[1]
    cols = max(10, min(400, int(sys.argv[2])))
    rows = max(4, min(200, int(sys.argv[3])))
    shell_args = sys.argv[4:] if len(sys.argv) > 4 else ["-i"]

    master_fd, slave_fd = pty.openpty()
    set_winsize(slave_fd, rows, cols)
    set_winsize(master_fd, rows, cols)

    pid = os.fork()
    if pid == 0:
        os.close(master_fd)
        os.setsid()
        try:
            fcntl.ioctl(slave_fd, termios.TIOCSCTTY, 0)
        except OSError:
            pass
        os.dup2(slave_fd, 0)
        os.dup2(slave_fd, 1)
        os.dup2(slave_fd, 2)
        if slave_fd > 2:
            os.close(slave_fd)
        for sig in (signal.SIGPIPE, signal.SIGINT, signal.SIGQUIT, signal.SIGTSTP, signal.SIGTTIN, signal.SIGTTOU, signal.SIGTERM):
            try:
                signal.signal(sig, signal.SIG_DFL)
            except (OSError, ValueError):
                pass
        os.execv(shell, [shell] + shell_args)
        os._exit(127)

    os.close(slave_fd)
    fcntl.fcntl(master_fd, fcntl.F_SETFL, fcntl.fcntl(master_fd, fcntl.F_GETFL) | os.O_NONBLOCK)
    fcntl.fcntl(0, fcntl.F_SETFL, fcntl.fcntl(0, fcntl.F_GETFL) | os.O_NONBLOCK)

    stop_requested = [False]
    def on_term(_s, _f):
        stop_requested[0] = True
    signal.signal(signal.SIGTERM, on_term)
    signal.signal(signal.SIGINT, on_term)
    signal.signal(signal.SIGHUP, on_term)

    in_buf = bytearray()
    stdin_open = True
    child_status = None
    eof_master = False

    def handle_line(raw_line):
        if not raw_line:
            return
        try:
            msg = json.loads(raw_line.decode("utf-8"))
        except Exception:
            return
        kind = msg.get("t")
        if kind == "i":
            b64 = msg.get("b", "")
            if isinstance(b64, str) and b64:
                try:
                    raw = base64.b64decode(b64)
                except Exception:
                    return
                if raw:
                    write_all_nonblocking(master_fd, raw)
        elif kind == "r":
            c = max(10, min(400, int(msg.get("c", cols))))
            r = max(4, min(200, int(msg.get("r", rows))))
            set_winsize(master_fd, r, c)
            try:
                os.killpg(pid, signal.SIGWINCH)
            except OSError:
                pass
        elif kind == "k":
            s = str(msg.get("s", "SIGTERM")).upper()
            sig_map = {"SIGTERM": signal.SIGTERM, "SIGKILL": signal.SIGKILL, "SIGINT": signal.SIGINT, "SIGHUP": signal.SIGHUP}
            sig_val = sig_map.get(s, signal.SIGTERM)
            try:
                os.killpg(pid, sig_val)
            except OSError:
                try:
                    os.kill(pid, sig_val)
                except OSError:
                    pass

    try:
        while not stop_requested[0] and not eof_master:
            watch = [master_fd] + ([0] if stdin_open else [])
            try:
                readable, _, _ = select.select(watch, [], [], 0.05)
            except InterruptedError:
                continue
            except OSError:
                break
            if master_fd in readable:
                while True:
                    try:
                        chunk = os.read(master_fd, 16384)
                        if not chunk:
                            eof_master = True
                            break
                        if not write_all_stdout(chunk):
                            stop_requested[0] = True
                            break
                    except BlockingIOError:
                        break
                    except OSError as exc:
                        if exc.errno in (errno.EAGAIN, errno.EWOULDBLOCK):
                            break
                        eof_master = True
                        break
            if stdin_open and 0 in readable:
                while True:
                    try:
                        data = os.read(0, 16384)
                        if not data:
                            stdin_open = False
                            stop_requested[0] = True
                            break
                        in_buf.extend(data)
                        while True:
                            nl = in_buf.find(b"\\n")
                            if nl == -1:
                                break
                            line = bytes(in_buf[:nl]).strip()
                            del in_buf[:nl + 1]
                            handle_line(line)
                    except BlockingIOError:
                        break
                    except OSError as exc:
                        if exc.errno in (errno.EAGAIN, errno.EWOULDBLOCK):
                            break
                        stdin_open = False
                        stop_requested[0] = True
                        break
            if child_status is None:
                try:
                    wpid, st = os.waitpid(pid, os.WNOHANG)
                    if wpid == pid:
                        child_status = st
                except ChildProcessError:
                    child_status = 0
            if child_status is not None and not eof_master:
                drain_end = time.monotonic() + 0.1
                while time.monotonic() < drain_end:
                    r2, _, _ = select.select([master_fd], [], [], 0.02)
                    if not r2:
                        break
                    try:
                        chunk = os.read(master_fd, 16384)
                        if not chunk:
                            break
                        write_all_stdout(chunk)
                    except OSError:
                        break
                eof_master = True
    finally:
        if stop_requested[0] and child_status is None:
            terminate_pgrp(pid)
        try:
            os.close(master_fd)
        except OSError:
            pass
        if child_status is None:
            try:
                _, child_status = os.waitpid(pid, 0)
            except ChildProcessError:
                child_status = 0
    if os.WIFEXITED(child_status):
        sys.exit(os.WEXITSTATUS(child_status))
    if os.WIFSIGNALED(child_status):
        sys.exit(128 + os.WTERMSIG(child_status))
    sys.exit(0)

if __name__ == "__main__":
    main()
`.trim()

const desktopPtyCountNewlines = (str) => {
  let n = 0
  for (let i = 0; i < str.length; i += 1) {
    if (str.charCodeAt(i) === 10) n += 1
  }
  return n
}

const desktopPtyDropLeadingLines = (str, drop) => {
  if (drop <= 0) return str
  let rem = drop
  let idx = 0
  while (rem > 0 && idx < str.length) {
    const nl = str.indexOf("\n", idx)
    if (nl === -1) return ""
    idx = nl + 1
    rem -= 1
  }
  return str.slice(idx)
}

const desktopPtyTrimTailBytes = (str, maxBytes) => {
  const buf = Buffer.from(str, "utf8")
  if (buf.length <= maxBytes) return str
  let start = Math.max(0, buf.length - maxBytes)
  while (start < buf.length && (buf[start] & 0xc0) === 0x80) start += 1
  const nl = buf.indexOf(0x0a, start)
  if (nl !== -1 && nl + 1 < buf.length) return buf.subarray(nl + 1).toString("utf8")
  return buf.subarray(start).toString("utf8")
}

const createDesktopPtyScrollback = (
  maxLines = DESKTOP_PTY_MAX_SCROLLBACK_LINES,
  maxBytes = DESKTOP_PTY_MAX_SCROLLBACK_BYTES
) => {
  let chunks = []
  let totalBytes = 0
  let totalNewlines = 0
  let currentSeq = 0
  let truncated = false

  const lineCount = () => {
    if (totalBytes === 0) return 0
    const last = chunks[chunks.length - 1]
    return last && last.data.endsWith("\n") ? totalNewlines : totalNewlines + 1
  }

  const evict = () => {
    while (chunks.length > 0 && lineCount() > maxLines) {
      truncated = true
      const excess = lineCount() - maxLines
      const head = chunks[0]
      if (head.newlines <= excess && chunks.length > 1) {
        chunks.shift()
        totalBytes -= head.bytes
        totalNewlines -= head.newlines
      } else if (head.newlines > 0) {
        const trimmed = desktopPtyDropLeadingLines(head.data, Math.min(head.newlines, excess))
        const nb = Buffer.byteLength(trimmed, "utf8")
        const nn = desktopPtyCountNewlines(trimmed)
        totalBytes -= head.bytes - nb
        totalNewlines -= head.newlines - nn
        if (!trimmed) chunks.shift()
        else {
          head.data = trimmed
          head.bytes = nb
          head.newlines = nn
        }
      } else {
        break
      }
    }
    while (chunks.length > 0 && totalBytes > maxBytes) {
      truncated = true
      const head = chunks[0]
      if (chunks.length > 1) {
        chunks.shift()
        totalBytes -= head.bytes
        totalNewlines -= head.newlines
      } else {
        const trimmed = desktopPtyTrimTailBytes(head.data, maxBytes)
        totalBytes = Buffer.byteLength(trimmed, "utf8")
        totalNewlines = desktopPtyCountNewlines(trimmed)
        if (!trimmed) chunks.shift()
        else {
          head.data = trimmed
          head.bytes = totalBytes
          head.newlines = totalNewlines
        }
        break
      }
    }
  }

  return {
    get seq() {
      return currentSeq
    },
    nextSeq() {
      currentSeq += 1
      return currentSeq
    },
    append(raw) {
      currentSeq += 1
      const seq = currentSeq
      if (!raw) return { seq, data: "" }
      let data = raw
      let bytes = Buffer.byteLength(data, "utf8")
      let newlines = desktopPtyCountNewlines(data)
      if (newlines > maxLines) {
        data = desktopPtyDropLeadingLines(data, newlines - maxLines)
        bytes = Buffer.byteLength(data, "utf8")
        newlines = desktopPtyCountNewlines(data)
        truncated = true
      }
      if (bytes > maxBytes) {
        data = desktopPtyTrimTailBytes(data, maxBytes)
        bytes = Buffer.byteLength(data, "utf8")
        newlines = desktopPtyCountNewlines(data)
        truncated = true
      }
      if (data.length > 0) {
        chunks.push({ seq, data, bytes, newlines })
        totalBytes += bytes
        totalNewlines += newlines
        evict()
      }
      return { seq, data: raw }
    },
    clear() {
      currentSeq += 1
      chunks = []
      totalBytes = 0
      totalNewlines = 0
      truncated = false
      return currentSeq
    },
    snapshot(inlineBudget = DESKTOP_PTY_INLINE_POLL_MAX_BYTES) {
      let history = chunks.map((c) => c.data).join("")
      let snapTruncated = truncated
      if (Buffer.byteLength(history, "utf8") > inlineBudget) {
        history = desktopPtyTrimTailBytes(history, inlineBudget)
        snapTruncated = true
      }
      return { history, seq: currentSeq, truncated: snapTruncated, totalLines: lineCount(), totalBytes }
    },
    sliceAfter(afterSeq) {
      if (afterSeq <= 0 || afterSeq > currentSeq) return { chunks: [], gap: true, seq: currentSeq }
      if (afterSeq === currentSeq) return { chunks: [], gap: false, seq: currentSeq }
      const oldest = chunks[0]
      if (oldest && afterSeq + 1 < oldest.seq && truncated) {
        return { chunks: [], gap: true, seq: currentSeq }
      }
      const out = []
      let bytes = 0
      for (const c of chunks) {
        if (c.seq > afterSeq) {
          bytes += c.bytes
          if (bytes > DESKTOP_PTY_INLINE_POLL_MAX_BYTES && out.length > 0) break
          out.push({ seq: c.seq, data: c.data })
        }
      }
      return { chunks: out, gap: false, seq: currentSeq }
    }
  }
}

const desktopPtyIsExecutable = (p) => {
  if (!p || !path.isAbsolute(p)) return false
  try {
    fs.accessSync(p, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

const desktopPtyResolveShell = () => {
  const candidates = [
    String(process.env.SHELL || "").trim(),
    "/bin/zsh",
    "/bin/bash",
    "/usr/bin/zsh",
    "/usr/bin/bash",
    "/bin/sh"
  ]
  for (const c of candidates) {
    if (desktopPtyIsExecutable(c)) return c
  }
  return "/bin/sh"
}

const desktopPtyResolvePython = () => {
  const candidates = [
    String(process.env.OA_PTY_PYTHON_BIN || "").trim(),
    "/usr/bin/python3",
    "/opt/homebrew/bin/python3",
    "/usr/local/bin/python3"
  ]
  for (const c of candidates) {
    if (desktopPtyIsExecutable(c)) return c
  }
  return "python3"
}

export const createDesktopPtyManager = (opts = {}) => {
  const sessions = new Map()
  const counters = new Map()
  const maxPerSession = opts.maxPerSession || DESKTOP_PTY_MAX_PER_SESSION
  const idleTimeoutMs = opts.idleTimeoutMs ?? DESKTOP_PTY_IDLE_TIMEOUT_MS
  const killGraceMs = opts.killGraceMs ?? 750
  let disposed = false

  const toInfo = (rec) => ({
    terminalId: rec.terminalId,
    sessionId: rec.sessionId,
    label: rec.label,
    cwd: rec.cwd,
    shell: rec.shell,
    cols: rec.cols,
    rows: rec.rows,
    pid: typeof rec.child.pid === "number" ? rec.child.pid : null,
    status: rec.status,
    exitCode: rec.exitCode,
    signal: rec.signal,
    createdAtMs: rec.createdAtMs,
    lastActivityMs: rec.lastActivityMs,
    seq: rec.scrollback.seq,
    plane: "desktop_host",
    ...(rec.splitParentId ? { splitParentId: rec.splitParentId } : {})
  })

  const emit = (rec, ev) => {
    for (const fn of rec.listeners) {
      try {
        fn(ev)
      } catch {
        // isolate listener error
      }
    }
  }

  const sendControl = (rec, msg) => {
    if (rec.status !== "running" || rec.child.stdin.destroyed || !rec.child.stdin.writable) return
    try {
      rec.child.stdin.write(`${JSON.stringify(msg)}\n`)
    } catch {
      // ignore
    }
  }

  const terminateRec = async (rec) => {
    if (rec.closing) return
    rec.closing = true
    if (rec.status === "running") {
      await new Promise((resolve) => {
        let done = false
        let timer = null
        const finish = () => {
          if (done) return
          done = true
          if (timer) clearTimeout(timer)
          resolve()
        }
        rec.exitWaiters.add(finish)
        sendControl(rec, { t: "k", s: "SIGTERM" })
        try {
          rec.child.kill("SIGTERM")
          rec.child.stdin.end()
        } catch {
          // ignore
        }
        timer = setTimeout(() => {
          try {
            rec.child.kill("SIGKILL")
          } catch {
            // ignore
          }
          setTimeout(finish, 80).unref?.()
        }, killGraceMs)
        timer.unref?.()
      })
    }
    rec.listeners.clear()
  }

  const reaper =
    idleTimeoutMs > 0
      ? setInterval(() => {
          const now = Date.now()
          for (const [sid, map] of sessions.entries()) {
            for (const [tid, rec] of map.entries()) {
              if (rec.listeners.size === 0 && now - rec.lastActivityMs >= idleTimeoutMs) {
                map.delete(tid)
                void terminateRec(rec)
              }
            }
            if (map.size === 0) sessions.delete(sid)
          }
        }, Math.min(60_000, Math.max(5_000, Math.floor(idleTimeoutMs / 4))))
      : null
  reaper?.unref?.()

  return {
    list(sessionId) {
      const map = sessions.get(sessionId)
      return {
        sessionId,
        plane: "desktop_host",
        terminals: map
          ? Array.from(map.values())
              .sort((a, b) => a.createdAtMs - b.createdAtMs)
              .map(toInfo)
          : []
      }
    },

    create({ sessionId, terminalId, label, cwd, cols, rows, splitParentId }) {
      if (disposed) {
        return { ok: false, status: 503, code: "pty_unattached", error: "Desktop PTY manager is shut down." }
      }
      let map = sessions.get(sessionId)
      if (!map) {
        map = new Map()
        sessions.set(sessionId, map)
      }
      const reqTid = typeof terminalId === "string" ? terminalId.trim() : ""
      if (reqTid) {
        if (!DESKTOP_PTY_VALID_TID_RE.test(reqTid)) {
          return { ok: false, status: 400, code: "invalid_request", error: "Invalid terminalId." }
        }
        const existing = map.get(reqTid)
        if (existing && !existing.closing) {
          existing.lastActivityMs = Date.now()
          return { ok: true, terminal: toInfo(existing) }
        }
      }
      if (map.size >= maxPerSession) {
        return {
          ok: false,
          status: 429,
          code: "limit_reached",
          error: `Maximum of ${maxPerSession} terminals reached for this session.`
        }
      }
      const c = Math.max(10, Math.min(400, Math.floor(Number(cols) || 80)))
      const r = Math.max(4, Math.min(200, Math.floor(Number(rows) || 24)))
      const counter = (counters.get(sessionId) || 0) + 1
      counters.set(sessionId, counter)
      const tid = reqTid || `pty_${counter}_${randomBytes(4).toString("hex")}`
      const cleanLabel =
        String(label || "")
          .replace(/[\x00-\x1f\x7f]+/g, " ")
          .trim()
          .slice(0, 48) || `Shell ${counter}`
      const shell = desktopPtyResolveShell()
      const baseEnv = opts.parentEnv || process.env
      const childEnv = buildSanitizedDesktopChildEnv(
        baseEnv,
        {
          TERM: "xterm-256color",
          COLORTERM: "truecolor",
          LANG: baseEnv.LANG || "en_US.UTF-8",
          SHELL: shell,
          PWD: cwd,
          COLUMNS: String(c),
          LINES: String(r),
          SSH_CONNECTION: "1",
          OA_TERMINAL: "1",
          OA_TERMINAL_SESSION_ID: sessionId,
          OA_TERMINAL_ID: tid
        },
        { stripGoogleAppCredentials: true }
      )
      const child = spawn(
        desktopPtyResolvePython(),
        ["-u", "-c", DESKTOP_PYTHON_PTY_HELPER, shell, String(c), String(r), "-i"],
        { cwd, env: childEnv, stdio: ["pipe", "pipe", "pipe"] }
      )
      const now = Date.now()
      const rec = {
        terminalId: tid,
        sessionId,
        label: cleanLabel,
        cwd,
        shell,
        cols: c,
        rows: r,
        splitParentId:
          typeof splitParentId === "string" && DESKTOP_PTY_VALID_TID_RE.test(splitParentId)
            ? splitParentId
            : undefined,
        status: "running",
        exitCode: null,
        signal: null,
        createdAtMs: now,
        lastActivityMs: now,
        scrollback: createDesktopPtyScrollback(opts.maxScrollbackLines, opts.maxScrollbackBytes),
        child,
        listeners: new Set(),
        exitWaiters: new Set(),
        closing: false
      }
      const decoder = new TextDecoder("utf-8", { ignoreBOM: true })
      child.stdout.on("data", (buf) => {
        const text = decoder.decode(buf, { stream: true })
        if (!text) return
        rec.lastActivityMs = Date.now()
        const entry = rec.scrollback.append(text)
        emit(rec, { type: "output", terminalId: tid, data: entry.data, seq: entry.seq })
      })
      child.stdout.on("error", () => undefined)
      child.stderr.on("error", () => undefined)
      child.stderr.resume()
      child.stdin.on("error", () => undefined)
      const finishExit = (code, sig) => {
        if (rec.status === "exited") return
        const tail = decoder.decode()
        if (tail) {
          const entry = rec.scrollback.append(tail)
          emit(rec, { type: "output", terminalId: tid, data: entry.data, seq: entry.seq })
        }
        rec.status = "exited"
        rec.exitCode = code
        rec.signal = sig
        rec.lastActivityMs = Date.now()
        const seq = rec.scrollback.nextSeq()
        emit(rec, { type: "exited", terminalId: tid, exitCode: code, signal: sig, seq })
        for (const w of rec.exitWaiters) w()
        rec.exitWaiters.clear()
      }
      child.on("error", () => finishExit(1, null))
      child.on("close", (code, sig) => finishExit(code, sig))
      map.set(tid, rec)
      return { ok: true, terminal: toInfo(rec) }
    },

    async poll({ sessionId, terminalId, afterSeq = 0, waitMs = 0 }) {
      const rec = sessions.get(sessionId)?.get(terminalId)
      if (!rec) {
        return { ok: false, status: 404, code: "terminal_not_found", error: "Terminal not found." }
      }
      rec.lastActivityMs = Date.now()
      const after = Math.max(0, Math.floor(Number(afterSeq) || 0))
      const wait = Math.max(0, Math.min(10_000, Math.floor(Number(waitMs) || 0)))
      if (after <= 0) {
        const snap = rec.scrollback.snapshot()
        return {
          ok: true,
          data: {
            terminal: toInfo(rec),
            seq: snap.seq,
            events: [
              {
                type: "snapshot",
                terminal: toInfo(rec),
                history: snap.history,
                seq: snap.seq,
                truncated: snap.truncated
              }
            ]
          }
        }
      }
      const immediate = rec.scrollback.sliceAfter(after)
      if (immediate.gap) {
        const snap = rec.scrollback.snapshot()
        return {
          ok: true,
          data: {
            terminal: toInfo(rec),
            seq: snap.seq,
            events: [
              {
                type: "snapshot",
                terminal: toInfo(rec),
                history: snap.history,
                seq: snap.seq,
                truncated: snap.truncated
              }
            ]
          }
        }
      }
      if (immediate.chunks.length > 0 || rec.status === "exited" || wait === 0) {
        const events = immediate.chunks.map((c) => ({
          type: "output",
          terminalId: rec.terminalId,
          data: c.data,
          seq: c.seq
        }))
        if (rec.status === "exited" && rec.scrollback.seq > after) {
          events.push({
            type: "exited",
            terminalId: rec.terminalId,
            exitCode: rec.exitCode,
            signal: rec.signal,
            seq: rec.scrollback.seq
          })
        }
        return { ok: true, data: { terminal: toInfo(rec), seq: rec.scrollback.seq, events } }
      }
      const events = await new Promise((resolve) => {
        const out = []
        let settled = false
        let flushTimer = null
        const finish = () => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          if (flushTimer) clearTimeout(flushTimer)
          rec.listeners.delete(onEv)
          resolve(out)
        }
        const onEv = (ev) => {
          out.push(ev)
          if (ev.type === "exited" || ev.type === "cleared") {
            finish()
            return
          }
          if (!flushTimer) flushTimer = setTimeout(finish, 15)
        }
        const timer = setTimeout(finish, wait)
        rec.listeners.add(onEv)
      })
      return { ok: true, data: { terminal: toInfo(rec), seq: rec.scrollback.seq, events } }
    },

    input({ sessionId, terminalId, data, encoding = "utf8" }) {
      const rec = sessions.get(sessionId)?.get(terminalId)
      if (!rec) {
        return { ok: false, status: 404, code: "terminal_not_found", error: "Terminal not found." }
      }
      if (rec.status !== "running" || rec.closing) {
        return { ok: false, status: 409, code: "invalid_request", error: "Terminal process has exited." }
      }
      const raw = typeof data === "string" ? data : ""
      const buf = encoding === "base64" ? Buffer.from(raw, "base64") : Buffer.from(raw, "utf8")
      if (buf.length > DESKTOP_PTY_MAX_INPUT_BYTES) {
        return { ok: false, status: 413, code: "invalid_request", error: "Terminal input too large." }
      }
      rec.lastActivityMs = Date.now()
      if (buf.length > 0) sendControl(rec, { t: "i", b: buf.toString("base64") })
      return { ok: true, terminal: toInfo(rec) }
    },

    resize({ sessionId, terminalId, cols, rows }) {
      const rec = sessions.get(sessionId)?.get(terminalId)
      if (!rec) {
        return { ok: false, status: 404, code: "terminal_not_found", error: "Terminal not found." }
      }
      const c = Math.max(10, Math.min(400, Math.floor(Number(cols) || rec.cols)))
      const r = Math.max(4, Math.min(200, Math.floor(Number(rows) || rec.rows)))
      rec.lastActivityMs = Date.now()
      if (c !== rec.cols || r !== rec.rows) {
        rec.cols = c
        rec.rows = r
        if (rec.status === "running" && !rec.closing) {
          sendControl(rec, { t: "r", c, r })
        }
        const seq = rec.scrollback.nextSeq()
        emit(rec, { type: "resized", terminalId, cols: c, rows: r, seq })
      }
      return { ok: true, terminal: toInfo(rec) }
    },

    clear({ sessionId, terminalId }) {
      const rec = sessions.get(sessionId)?.get(terminalId)
      if (!rec) {
        return { ok: false, status: 404, code: "terminal_not_found", error: "Terminal not found." }
      }
      rec.lastActivityMs = Date.now()
      const seq = rec.scrollback.clear()
      emit(rec, { type: "cleared", terminalId, seq })
      return { ok: true, terminal: toInfo(rec) }
    },

    async close({ sessionId, terminalId }) {
      const map = sessions.get(sessionId)
      const rec = map?.get(terminalId)
      if (!rec) return { ok: true, closed: false }
      map.delete(terminalId)
      if (map.size === 0) sessions.delete(sessionId)
      await terminateRec(rec)
      return { ok: true, closed: true }
    },

    async disposeAll() {
      disposed = true
      if (reaper) clearInterval(reaper)
      const all = []
      for (const map of sessions.values()) {
        for (const rec of map.values()) all.push(rec)
      }
      sessions.clear()
      counters.clear()
      await Promise.all(all.map(terminateRec))
    }
  }
}

const defaultDesktopPtyManager = createDesktopPtyManager()

/**
 * Intercepts `__oa_pty__ b64:<base64url>` (or plain JSON for unit tests)
 * strictly in-process BEFORE NIP-WS cwd check and BEFORE `/bin/sh`.
 * Returns `null` for normal shell commands.
 */
export const executeDesktopPtyCommand = async (
  command,
  { realRoots = [], admittedWorktreeRoots = [], worktreeOpts = undefined, ptyManager = defaultDesktopPtyManager } = {}
) => {
  if (typeof command !== "string" || !command.startsWith(DESKTOP_PTY_COMMAND_PREFIX)) {
    return null
  }
  const startedAt = Date.now()
  const wrap = (res) => ({
    refused: false,
    status: "completed",
    exitCode: res.ok ? 0 : 1,
    signal: null,
    stdout: `${JSON.stringify(res)}\n`,
    stderr: "",
    truncated: false,
    durationMs: Date.now() - startedAt
  })

  const rest = command.slice(DESKTOP_PTY_COMMAND_PREFIX.length).trim()
  let rawJson = rest
  if (rest.startsWith("b64:")) {
    const encoded = rest.slice(4)
    if (!/^[A-Za-z0-9_-]*$/.test(encoded)) {
      return wrap({ ok: false, action: "list", status: 400, code: "invalid_request", error: "Malformed base64url payload for __oa_pty__." })
    }
    try {
      rawJson = Buffer.from(encoded, "base64url").toString("utf8")
    } catch {
      return wrap({ ok: false, action: "list", status: 400, code: "invalid_request", error: "Malformed base64url payload for __oa_pty__." })
    }
  }

  let req
  try {
    req = JSON.parse(rawJson)
  } catch {
    return wrap({ ok: false, action: "list", status: 400, code: "invalid_request", error: "Malformed JSON payload for __oa_pty__." })
  }

  if (!req || typeof req !== "object" || Array.isArray(req)) {
    return wrap({ ok: false, action: "list", status: 400, code: "invalid_request", error: "Invalid __oa_pty__ payload." })
  }

  const action = req.action
  const threadId = typeof req.threadId === "string" ? req.threadId.trim() : ""
  if (!threadId || !wsIsValidSessionId(threadId)) {
    return wrap({ ok: false, action: action || "list", status: 400, code: "invalid_request", error: "Invalid threadId." })
  }

  try {
    if (action === "list") {
      return wrap({ ok: true, action, data: ptyManager.list(threadId) })
    }
    if (action === "create") {
      let resolvedCwd = ""
      if (typeof req.cwd === "string" && req.cwd.trim().length > 0) {
        const requestedCwd = req.cwd.trim()
        const allAllowedRoots = [...realRoots, ...admittedWorktreeRoots]
        let realReq = ""
        try {
          realReq = await fs.promises.realpath(requestedCwd)
        } catch {
          return {
            refused: true,
            refusalCode: "outside_workspace",
            status: "refused",
            exitCode: 1,
            signal: null,
            stdout: `${JSON.stringify({ ok: false, action, status: 403, code: "forbidden", error: "Requested cwd does not exist or is outside allowed workspace roots." })}\n`,
            stderr: "",
            truncated: false,
            durationMs: Date.now() - startedAt
          }
        }
        const insideAny = allAllowedRoots.some((root) => wsIsInsideRealRoot(root, realReq))
        if (!insideAny) {
          return {
            refused: true,
            refusalCode: "outside_workspace",
            status: "refused",
            exitCode: 1,
            signal: null,
            stdout: `${JSON.stringify({ ok: false, action, status: 403, code: "forbidden", error: "Requested cwd is outside allowed workspace roots." })}\n`,
            stderr: "",
            truncated: false,
            durationMs: Date.now() - startedAt
          }
        }
        resolvedCwd = realReq
      } else {
        const target = await resolveDesktopWorkspaceRoot(req, {
          realRoots,
          admittedWorktreeRoots,
          worktreeOpts
        })
        if (!target.ok) {
          return wrap({
            ok: false,
            action,
            status: target.status || 403,
            code: target.code === "path_forbidden" || target.code === "symlink_escape" ? "forbidden" : "invalid_request",
            error: target.error || "Unable to resolve terminal workspace directory."
          })
        }
        resolvedCwd = target.realRoot
      }
      const created = ptyManager.create({
        sessionId: threadId,
        terminalId: req.terminalId,
        label: req.label,
        cwd: resolvedCwd,
        cols: req.cols,
        rows: req.rows,
        splitParentId: req.splitParentId
      })
      if (!created.ok) {
        return wrap({ ok: false, action, status: created.status, code: created.code, error: created.error })
      }
      return wrap({ ok: true, action, data: { terminal: created.terminal } })
    }
    const terminalId = typeof req.terminalId === "string" ? req.terminalId.trim() : ""
    if (!terminalId || !DESKTOP_PTY_VALID_TID_RE.test(terminalId)) {
      return wrap({ ok: false, action: action || "poll", status: 400, code: "invalid_request", error: "Invalid terminalId." })
    }
    if (action === "poll") {
      const polled = await ptyManager.poll({
        sessionId: threadId,
        terminalId,
        afterSeq: req.afterSeq,
        waitMs: req.waitMs
      })
      if (!polled.ok) {
        return wrap({ ok: false, action, status: polled.status, code: polled.code, error: polled.error })
      }
      return wrap({ ok: true, action, data: polled.data })
    }
    if (action === "input") {
      const res = ptyManager.input({
        sessionId: threadId,
        terminalId,
        data: req.data,
        encoding: req.encoding
      })
      if (!res.ok) return wrap({ ok: false, action, status: res.status, code: res.code, error: res.error })
      return wrap({ ok: true, action, data: { ok: true, terminal: res.terminal } })
    }
    if (action === "resize") {
      const res = ptyManager.resize({
        sessionId: threadId,
        terminalId,
        cols: req.cols,
        rows: req.rows
      })
      if (!res.ok) return wrap({ ok: false, action, status: res.status, code: res.code, error: res.error })
      return wrap({ ok: true, action, data: { ok: true, terminal: res.terminal } })
    }
    if (action === "clear") {
      const res = ptyManager.clear({ sessionId: threadId, terminalId })
      if (!res.ok) return wrap({ ok: false, action, status: res.status, code: res.code, error: res.error })
      return wrap({ ok: true, action, data: { ok: true, terminal: res.terminal } })
    }
    if (action === "close") {
      const res = await ptyManager.close({ sessionId: threadId, terminalId })
      return wrap({ ok: true, action, data: { ok: true, closed: res.closed, terminalId } })
    }
    return wrap({ ok: false, action: String(action || ""), status: 400, code: "invalid_request", error: "Unsupported __oa_pty__ action." })
  } catch (err) {
    return wrap({
      ok: false,
      action: String(action || ""),
      status: 500,
      code: "upstream_error",
      error: err instanceof Error ? err.message : String(err)
    })
  }
}

// ---- Local Workstation Outbound Preview Tunnel (`__oa_preview__`, #35) ----

const DESKTOP_PREVIEW_DEFAULT_BLOCKED_PORTS = new Set([
  22, 23, 25, 53, 111, 135, 139, 445,
  2375, 2376, 3210, 3211, 3306, 4774, 4775,
  5432, 6379, 8080, 8787, 9222, 11211, 27017
])
const DESKTOP_PREVIEW_MAX_BODY_BYTES = 160 * 1024
const DESKTOP_PREVIEW_CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/
const DESKTOP_PREVIEW_LSOF_LOCAL_TOKENS = new Set([
  "localhost",
  "127.0.0.1",
  "0.0.0.0",
  "::1",
  "[::1]",
  "*",
  "[::]"
])
const DESKTOP_PREVIEW_STRIPPED_REQ_HEADERS = new Set([
  "host",
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailers",
  "transfer-encoding",
  "upgrade",
  "authorization",
  "cookie",
  "x-oa-sandbox-token",
  "x-oa-session-secret",
  "x-oa-gateway-secret"
])

const isStrictDesktopLoopbackHost = (rawHost) => {
  const lower = String(rawHost || "").trim().toLowerCase()
  if (!lower) return false
  if (lower === "localhost" || lower === "127.0.0.1" || lower === "::1" || lower === "[::1]") {
    return true
  }
  const bare = lower.startsWith("[") && lower.endsWith("]") ? lower.slice(1, -1) : lower
  if (bare === "::1" || bare === "0:0:0:0:0:0:0:1") return true
  return bare.endsWith(".localhost") && /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.localhost$/.test(bare)
}

export const validateDesktopPreviewTarget = ({
  host = "127.0.0.1",
  port,
  path: reqPath = "/",
  extraBlockedPorts = []
} = {}) => {
  const cleanHost = String(host || "127.0.0.1").trim().toLowerCase()
  if (!isStrictDesktopLoopbackHost(cleanHost)) {
    return {
      ok: false,
      status: 403,
      code: "ssrf_blocked",
      error: `Local preview tunnel only allows loopback hosts; "${cleanHost}" is blocked.`
    }
  }
  const portNum = typeof port === "number" ? port : Number(port)
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
    return {
      ok: false,
      status: 400,
      code: "invalid_url",
      error: "Preview tunnel port must be an integer between 1 and 65535."
    }
  }
  const blocked = new Set(DESKTOP_PREVIEW_DEFAULT_BLOCKED_PORTS)
  for (const p of activeDesktopBridgePorts) blocked.add(p)
  for (const p of extraBlockedPorts || []) {
    if (Number.isInteger(p) && p >= 1 && p <= 65535) blocked.add(p)
  }
  if (blocked.has(portNum)) {
    return {
      ok: false,
      status: 403,
      code: "port_blocked",
      error: `Loopback port ${portNum} is a blocked bridge/control-plane port.`
    }
  }
  const cleanPath = String(reqPath || "/").trim() || "/"
  if (
    !cleanPath.startsWith("/") ||
    cleanPath.startsWith("//") ||
    DESKTOP_PREVIEW_CONTROL_CHAR_RE.test(cleanPath)
  ) {
    return {
      ok: false,
      status: 400,
      code: "invalid_url",
      error: "Preview tunnel path must be a relative path starting with '/'."
    }
  }
  const dialHost = cleanHost === "::1" || cleanHost === "[::1]" ? "::1" : "127.0.0.1"
  const hostLiteral = dialHost === "::1" ? "[::1]" : "127.0.0.1"
  return {
    ok: true,
    host: dialHost,
    port: portNum,
    path: cleanPath,
    url: `http://${hostLiteral}:${portNum}${cleanPath}`
  }
}

const parseDesktopLsofListeningPorts = (raw) => {
  const byPort = new Map()
  let pid = null
  let procName = null
  for (const line of String(raw || "").split("\n")) {
    if (!line) continue
    const tag = line[0]
    const val = line.slice(1)
    if (tag === "p") {
      const n = Number.parseInt(val, 10)
      pid = Number.isInteger(n) && n > 0 ? n : null
      procName = null
    } else if (tag === "c") {
      procName = val.trim() || null
    } else if (tag === "n") {
      const trimmed = val.split(" ", 1)[0]?.trim() || ""
      const lastColon = trimmed.lastIndexOf(":")
      if (lastColon < 0) continue
      const hostPart = trimmed.slice(0, lastColon)
      const portNum = Number.parseInt(trimmed.slice(lastColon + 1), 10)
      if (!DESKTOP_PREVIEW_LSOF_LOCAL_TOKENS.has(hostPart)) continue
      if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) continue
      if (!byPort.has(portNum)) {
        byPort.set(portNum, { port: portNum, pid, processName: procName })
      }
    }
  }
  return Array.from(byPort.values()).sort((a, b) => a.port - b.port)
}

const parseDesktopProcTcpListeningPorts = (raw) => {
  const byPort = new Map()
  const lines = String(raw || "").split("\n")
  for (let i = 1; i < lines.length; i += 1) {
    const fields = lines[i].trim().split(/\s+/)
    if (fields.length < 10 || fields[3] !== "0A") continue
    const [addrHex, portHex] = (fields[1] || "").split(":")
    if (!addrHex || !portHex) continue
    const upper = addrHex.toUpperCase()
    const isLocal =
      (upper.length === 8 && (upper === "00000000" || upper === "0100007F")) ||
      (upper.length === 32 &&
        (upper === "0".repeat(32) ||
          upper === `${"0".repeat(24)}01000000` ||
          (upper.startsWith(`${"0".repeat(16)}FFFF0000`) &&
            (upper.slice(24) === "00000000" || upper.slice(24) === "0100007F"))))
    if (!isLocal) continue
    const portNum = Number.parseInt(portHex, 16)
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) continue
    if (!byPort.has(portNum)) {
      byPort.set(portNum, { port: portNum, pid: null, processName: null })
    }
  }
  return Array.from(byPort.values()).sort((a, b) => a.port - b.port)
}

export const discoverDesktopListeningPorts = async ({
  extraBlockedPorts = [],
  probeHttp = true,
  fetchImpl = fetch
} = {}) => {
  const blocked = new Set(DESKTOP_PREVIEW_DEFAULT_BLOCKED_PORTS)
  for (const p of activeDesktopBridgePorts) blocked.add(p)
  for (const p of extraBlockedPorts || []) {
    if (Number.isInteger(p) && p >= 1 && p <= 65535) blocked.add(p)
  }

  let raw = []
  if (process.platform === "linux") {
    const tables = []
    for (const procPath of ["/proc/net/tcp", "/proc/net/tcp6"]) {
      try {
        tables.push(fs.readFileSync(procPath, "utf8"))
      } catch {
        // ignore missing tcp6
      }
    }
    raw = tables.flatMap((t) => parseDesktopProcTcpListeningPorts(t))
  }
  if (raw.length === 0) {
    try {
      const out = execFileSync("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pcn"], {
        encoding: "utf8",
        timeout: 2500,
        maxBuffer: 2 * 1024 * 1024,
        stdio: ["ignore", "pipe", "ignore"],
        env: buildSanitizedDesktopChildEnv(process.env)
      })
      raw = parseDesktopLsofListeningPorts(out)
    } catch {
      raw = []
    }
  }

  const candidates = raw.filter((e) => !blocked.has(e.port)).slice(0, 24)
  if (!probeHttp) {
    return candidates.map((e) => ({
      port: e.port,
      host: "localhost",
      url: `http://localhost:${e.port}`,
      pid: e.pid,
      processName: e.processName,
      protocol: "http",
      source: "desktop_host"
    }))
  }

  const probed = await Promise.all(
    candidates.map(async (e) => {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 900)
      try {
        const res = await fetchImpl(`http://127.0.0.1:${e.port}/`, {
          method: "GET",
          redirect: "manual",
          signal: controller.signal
        })
        const ct = String(res.headers.get("content-type") || "").toLowerCase()
        const isRedirect = res.status >= 300 && res.status < 400 && Boolean(res.headers.get("location"))
        const isWeb =
          isRedirect ||
          ct.includes("text/html") ||
          ct.includes("application/xhtml+xml") ||
          ct.includes("application/json") ||
          ct.includes("text/plain")
        if (!isWeb) return null
        let title
        if (ct.includes("text/html")) {
          const text = (await res.text().catch(() => "")).slice(0, 16_384)
          const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(text)
          if (m && m[1]) title = m[1].replace(/\s+/g, " ").trim().slice(0, 140)
        }
        return {
          port: e.port,
          host: "localhost",
          url: `http://localhost:${e.port}`,
          pid: e.pid,
          processName: e.processName,
          ...(title ? { title } : {}),
          protocol: "http",
          source: "desktop_host"
        }
      } catch {
        return null
      } finally {
        clearTimeout(timer)
      }
    })
  )
  return probed.filter(Boolean).sort((a, b) => a.port - b.port)
}

export const handleDesktopPreviewRequest = async (
  req,
  { extraBlockedPorts = [], fetchImpl = fetch } = {}
) => {
  if (!req || typeof req !== "object") {
    return { ok: false, status: 400, code: "invalid_url", error: "Malformed preview request." }
  }
  const action = req.action
  if (action === "discover_ports") {
    const servers = await discoverDesktopListeningPorts({ extraBlockedPorts, fetchImpl })
    return { ok: true, action: "discover_ports", servers }
  }

  if (action === "proxy_http" || action === "snapshot") {
    const target = validateDesktopPreviewTarget({
      host: req.host,
      port: req.port,
      path: req.path || "/",
      extraBlockedPorts
    })
    if (!target.ok) return target

    const method =
      action === "proxy_http" && (req.method === "HEAD" || req.method === "POST")
        ? req.method
        : "GET"
    const forwardHeaders = {}
    if (req.headers && typeof req.headers === "object") {
      for (const [k, v] of Object.entries(req.headers)) {
        const lower = String(k).toLowerCase()
        if (DESKTOP_PREVIEW_STRIPPED_REQ_HEADERS.has(lower)) continue
        if (typeof v === "string") forwardHeaders[k] = v.slice(0, 1024)
      }
    }
    const bodyBuf =
      method === "POST" && typeof req.bodyBase64 === "string" && req.bodyBase64.length > 0
        ? Buffer.from(req.bodyBase64, "base64").subarray(0, DESKTOP_PREVIEW_MAX_BODY_BYTES)
        : undefined

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 8_000)
    try {
      const res = await fetchImpl(target.url, {
        method,
        headers: forwardHeaders,
        ...(bodyBuf !== undefined ? { body: bodyBuf } : {}),
        redirect: "manual",
        signal: controller.signal
      })
      const rawBuf = Buffer.from(await res.arrayBuffer())
      const truncated = rawBuf.byteLength > DESKTOP_PREVIEW_MAX_BODY_BYTES
      const bounded = truncated ? rawBuf.subarray(0, DESKTOP_PREVIEW_MAX_BODY_BYTES) : rawBuf
      const contentType = String(res.headers.get("content-type") || "application/octet-stream")
      const respHeaders = {}
      res.headers.forEach((v, k) => {
        const lower = k.toLowerCase()
        if (lower === "set-cookie") return
        respHeaders[k] = v
      })

      if (action === "proxy_http") {
        return {
          ok: true,
          action: "proxy_http",
          data: {
            status: res.status,
            contentType,
            headers: respHeaders,
            bodyBase64: bounded.toString("base64"),
            truncated,
            url: target.url
          }
        }
      }

      const htmlText = bounded.toString("utf8")
      const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(htmlText)
      const title =
        titleMatch && titleMatch[1]
          ? titleMatch[1].replace(/\s+/g, " ").trim().slice(0, 140)
          : target.url
      return {
        ok: true,
        action: "snapshot",
        data: {
          url: target.url,
          title,
          status: res.status,
          contentType,
          htmlExcerpt: htmlText.slice(0, 64_000),
          backend: "tunnel"
        }
      }
    } catch (err) {
      return {
        ok: false,
        status: 502,
        code: "navigation_failed",
        error: `Failed to reach loopback server at ${target.url}: ${err instanceof Error ? err.message : String(err)}`
      }
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    ok: false,
    status: 400,
    code: "invalid_url",
    error: `Unsupported desktop preview action: ${String(action || "")}`
  }
}

/**
 * Intercepts `__oa_preview__ b64:<base64url>` (or plain JSON for unit tests)
 * strictly in-process BEFORE NIP-WS cwd check and BEFORE `/bin/sh`.
 * Enforces strict loopback-only & non-control-port SSRF blocking.
 */
export const executeDesktopPreviewCommand = async (
  command,
  { extraBlockedPorts = [], fetchImpl = fetch } = {}
) => {
  if (typeof command !== "string" || !command.startsWith(DESKTOP_PREVIEW_COMMAND_PREFIX)) {
    return null
  }
  const startedAt = Date.now()
  const rest = command.slice(DESKTOP_PREVIEW_COMMAND_PREFIX.length).trim()
  let rawJson = rest
  if (rest.startsWith("b64:")) {
    const encoded = rest.slice(4)
    if (!/^[A-Za-z0-9_-]*$/.test(encoded)) {
      const errRes = {
        ok: false,
        status: 400,
        code: "invalid_url",
        error: "Malformed base64url payload for __oa_preview__ command."
      }
      return {
        refused: false,
        status: "completed",
        exitCode: 1,
        signal: null,
        stdout: `${JSON.stringify(errRes)}\n`,
        stderr: "",
        truncated: false,
        durationMs: Date.now() - startedAt
      }
    }
    try {
      rawJson = Buffer.from(encoded, "base64url").toString("utf8")
    } catch {
      const errRes = {
        ok: false,
        status: 400,
        code: "invalid_url",
        error: "Malformed base64url payload for __oa_preview__ command."
      }
      return {
        refused: false,
        status: "completed",
        exitCode: 1,
        signal: null,
        stdout: `${JSON.stringify(errRes)}\n`,
        stderr: "",
        truncated: false,
        durationMs: Date.now() - startedAt
      }
    }
  }

  let parsed
  try {
    parsed = JSON.parse(rawJson)
  } catch {
    const errRes = {
      ok: false,
      status: 400,
      code: "invalid_url",
      error: "Malformed JSON payload for __oa_preview__ command."
    }
    return {
      refused: false,
      status: "completed",
      exitCode: 1,
      signal: null,
      stdout: `${JSON.stringify(errRes)}\n`,
      stderr: "",
      truncated: false,
      durationMs: Date.now() - startedAt
    }
  }

  let response
  try {
    response = await handleDesktopPreviewRequest(parsed, { extraBlockedPorts, fetchImpl })
  } catch (err) {
    response = {
      ok: false,
      status: 500,
      code: "upstream_error",
      error: err instanceof Error ? err.message : String(err)
    }
  }

  return {
    refused: false,
    status: "completed",
    exitCode: response.ok ? 0 : 1,
    signal: null,
    stdout: `${JSON.stringify(response)}\n`,
    stderr: "",
    truncated: false,
    durationMs: Date.now() - startedAt
  }
}

export const apiJson = async (opts, method, pathname, body, fetchImpl = fetch) => {
  const headers = {
    accept: "application/json",
    ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
    ...(opts.cookie ? { cookie: opts.cookie } : {}),
    ...(body !== undefined ? { "content-type": "application/json" } : {})
  }
  const res = await fetchImpl(`${opts.origin}${pathname}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  })
  const text = await res.text()
  let parsed = null
  try {
    parsed = JSON.parse(text)
  } catch {
    parsed = { error: text || `HTTP ${res.status}` }
  }
  return { ok: res.ok, status: res.status, body: parsed }
}

/**
 * Exchanges `--token` (Bearer) or session `--cookie` at `POST ${origin}/api/auth/sync-token`
 * for a short-lived Option A1 RS256 sync JWT and target `convexUrl`.
 */
export const acquireSyncToken = async (opts, fetchImpl = fetch) => {
  if (opts.httpOnly) {
    return { ok: false, reason: "http_only_requested", status: 0 }
  }
  if (!opts.origin) {
    return { ok: false, reason: "missing_origin", status: 0 }
  }
  try {
    const res = await apiJson(opts, "POST", "/api/auth/sync-token", undefined, fetchImpl)
    if (!res.ok) {
      return {
        ok: false,
        reason: `sync_token_http_${res.status}`,
        status: res.status,
        error: res.body?.error || `HTTP ${res.status}`
      }
    }
    const token = typeof res.body?.token === "string" ? res.body.token.trim() : ""
    const rawConvexUrl =
      (typeof res.body?.convexUrl === "string" ? res.body.convexUrl.trim() : "") ||
      (typeof opts.convexUrl === "string" ? opts.convexUrl.trim() : "")
    const convexUrl = rawConvexUrl.replace(/\/+$/, "")
    if (!token) {
      return { ok: false, reason: "missing_token", status: res.status }
    }
    if (!convexUrl) {
      return { ok: false, reason: "convex_unconfigured", status: res.status }
    }
    const expiresAtMs =
      typeof res.body?.expiresAtMs === "number" && Number.isFinite(res.body.expiresAtMs)
        ? res.body.expiresAtMs
        : Date.now() + 9 * 60_000
    return {
      ok: true,
      token,
      expiresAtMs,
      convexUrl,
      accountId: typeof res.body?.accountId === "string" ? res.body.accountId : "",
      sid: typeof res.body?.sid === "string" ? res.body.sid : ""
    }
  } catch (err) {
    return {
      ok: false,
      reason: "network_error",
      status: 0,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

// ---- Local Multi-Provider Security, Phase A Translation & Protocol Normalizers (#28) ----
// (Env scrubber `DESKTOP_SENSITIVE_ENV_*`, `buildSanitizedDesktopChildEnv`, and
// `redactDesktopSecrets` are hoisted near the top of this file.)

const isDesktopLoopbackAddr = (addr) =>
  addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1"

const safeEqualDesktopSecret = (a, b) => {
  if (typeof a !== "string" || typeof b !== "string" || a.length === 0 || b.length === 0) return false
  const ba = Buffer.from(a, "utf8")
  const bb = Buffer.from(b, "utf8")
  return ba.length === bb.length && timingSafeEqual(ba, bb)
}

const asDesktopRec = (v) =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? v : null

const validateDesktopUpstreamBaseUrl = (raw) => {
  const trimmed = String(raw || "").trim()
  if (!trimmed || trimmed.length > 2048 || /[\x00-\x20\x7f]/.test(trimmed) || trimmed.includes("?") || trimmed.includes("#")) {
    return { ok: false, message: "Base URL must be a valid public HTTPS URL." }
  }
  let parsed
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, message: "Base URL must be a valid public HTTPS URL." }
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search !== "" || parsed.hash !== "") {
    return { ok: false, message: "Base URL must use https:// without credentials, query, or fragment." }
  }
  const host = parsed.hostname.toLowerCase().replace(/\.+$/, "")
  if (
    !host ||
    host.includes(":") ||
    host.startsWith("[") ||
    !host.includes(".") ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".localdomain") ||
    host.endsWith(".home.arpa") ||
    host === "metadata.google.internal" ||
    host === "metadata.goog" ||
    host === "instance-data" ||
    /^(?:0|10|127)\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^192\.0\.0\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^198\.1[89]\./.test(host) ||
    /^172\.(?:1[6-9]|2\d|3[01])\./.test(host) ||
    /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host) ||
    /^(?:22[4-9]|2[3-5]\d)\./.test(host)
  ) {
    return { ok: false, message: "Base URL must target a public HTTPS host." }
  }
  return { ok: true, url: `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}` }
}

const DESKTOP_AWS_REGION_RE = /^[a-z]{2}(?:-[a-z]+)+-\d+$/
const DESKTOP_GCP_LOCATION_RE = /^(?:global|us|eu|[a-z]{2,}(?:-[a-z0-9]+)+\d)$/
const DESKTOP_GCP_PROJECT_RE = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/
const DESKTOP_UPSTREAM_MODEL_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:@-]{0,127}$/

const validateDesktopUpstreamModelId = (raw) => {
  const value = String(raw || "").trim()
  if (
    value.length === 0 ||
    value.length > 128 ||
    value === "." ||
    value === ".." ||
    value.includes("..") ||
    !DESKTOP_UPSTREAM_MODEL_ID_RE.test(value)
  ) {
    return { ok: false, message: "Invalid upstream model identifier." }
  }
  return { ok: true, value }
}

const resolveDesktopUpstreamOrigin = (provider, cred, defaultUpstreamOrigins) => {
  let validatedVertexLocation = ""
  if (cred?.kind === "vertex_adc") {
    const gcpProject = String(cred.gcpProject || "").trim()
    const gcpLocation = String(cred.gcpLocation || "us-central1").trim() || "us-central1"
    if (
      gcpProject.length < 6 ||
      gcpProject.length > 30 ||
      !DESKTOP_GCP_PROJECT_RE.test(gcpProject) ||
      gcpLocation.length === 0 ||
      gcpLocation.length > 40 ||
      !DESKTOP_GCP_LOCATION_RE.test(gcpLocation)
    ) {
      return { ok: false, message: "Invalid Vertex gcpProject or gcpLocation." }
    }
    validatedVertexLocation = gcpLocation
  }
  let validatedAwsRegion = ""
  if (cred?.kind === "bedrock") {
    const region = String(cred.awsRegion || "us-east-1").trim() || "us-east-1"
    if (region.length === 0 || region.length > 32 || !DESKTOP_AWS_REGION_RE.test(region)) {
      return { ok: false, message: "Invalid Bedrock awsRegion." }
    }
    validatedAwsRegion = region
  }
  const customBase = typeof cred?.baseUrl === "string" ? cred.baseUrl.trim() : ""
  if (customBase.length > 0) {
    const validated = validateDesktopUpstreamBaseUrl(customBase)
    if (!validated.ok) return { ok: false, message: validated.message }
    return { ok: true, origin: validated.url }
  }
  if (cred?.kind === "vertex_adc") {
    const defaultOrigin =
      provider === "anthropic" ? defaultUpstreamOrigins?.anthropic : defaultUpstreamOrigins?.google
    if (defaultOrigin) return { ok: true, origin: String(defaultOrigin).replace(/\/+$/, "") }
    const candidate =
      validatedVertexLocation === "global"
        ? "https://aiplatform.googleapis.com"
        : `https://${validatedVertexLocation}-aiplatform.googleapis.com`
    const verified = validateDesktopUpstreamBaseUrl(candidate)
    if (!verified.ok) return { ok: false, message: verified.message }
    return { ok: true, origin: verified.url }
  }
  if (cred?.kind === "bedrock") {
    if (defaultUpstreamOrigins?.anthropic) {
      return { ok: true, origin: String(defaultUpstreamOrigins.anthropic).replace(/\/+$/, "") }
    }
    const candidate = `https://bedrock-runtime.${validatedAwsRegion}.amazonaws.com`
    const verified = validateDesktopUpstreamBaseUrl(candidate)
    if (!verified.ok) return { ok: false, message: verified.message }
    return { ok: true, origin: verified.url }
  }
  const fallback =
    provider === "anthropic"
      ? defaultUpstreamOrigins?.anthropic || "https://api.anthropic.com"
      : provider === "openai"
        ? defaultUpstreamOrigins?.openai || "https://api.openai.com"
        : defaultUpstreamOrigins?.google || "https://generativelanguage.googleapis.com"
  return { ok: true, origin: String(fallback).replace(/\/+$/, "") }
}

const isSafeDesktopRawProxyPath = (rawUrl) => {
  const rawPath = String(rawUrl || "/").split(/[?#]/, 1)[0] || ""
  if (!rawPath.startsWith("/") || rawPath.length > 1024) return false
  if (/[\x00-\x1f\x7f\\@]/.test(rawPath)) return false
  if (rawPath.includes("..") || rawPath.includes("//")) return false
  const lower = rawPath.toLowerCase()
  if (
    lower.includes("%2e") ||
    lower.includes("%2f") ||
    lower.includes("%5c") ||
    lower.includes("%00") ||
    lower.includes("%40")
  ) {
    return false
  }
  return true
}

const isSafeDesktopSubpath = (subpath) => {
  if (typeof subpath !== "string" || !subpath.startsWith("/") || subpath.length > 512) return false
  if (/[\x00-\x1f\x7f\\@]/.test(subpath)) return false
  if (subpath.includes("..") || subpath.includes("//")) return false
  const lower = subpath.toLowerCase()
  if (
    lower.includes("%2e") ||
    lower.includes("%2f") ||
    lower.includes("%5c") ||
    lower.includes("%00") ||
    lower.includes("%40")
  ) {
    return false
  }
  return true
}

const normalizeDesktopPassthroughPath = (provider, subpath) => {
  if (!isSafeDesktopSubpath(subpath)) return null
  if (provider === "anthropic") {
    if (subpath === "/v1/messages" || subpath === "/messages") return "/v1/messages"
    if (subpath === "/v1/messages/count_tokens" || subpath === "/messages/count_tokens") {
      return "/v1/messages/count_tokens"
    }
    if (subpath === "/v1/models" || subpath === "/models") return "/v1/models"
    return null
  }
  if (provider === "openai") {
    if (subpath === "/v1/responses" || subpath === "/responses") return "/v1/responses"
    if (subpath === "/v1/models" || subpath === "/models") return "/v1/models"
    return null
  }
  if (provider === "google") {
    if (subpath.startsWith("/v1beta/") || subpath.startsWith("/v1/")) return subpath
    return null
  }
  return null
}

const DESKTOP_STRIPPED_QUERY_KEYS = new Set([
  "key",
  "api_key",
  "apikey",
  "access_token",
  "auth",
  "token"
])

const sanitizeDesktopUpstreamSearch = (rawSearch) => {
  if (!rawSearch) return ""
  const sp = new URLSearchParams(rawSearch.startsWith("?") ? rawSearch.slice(1) : rawSearch)
  for (const k of Array.from(sp.keys())) {
    if (DESKTOP_STRIPPED_QUERY_KEYS.has(k.toLowerCase())) sp.delete(k)
  }
  const s = sp.toString()
  return s ? `?${s}` : ""
}

const joinDesktopBaseAndPath = (baseOrigin, targetPath) => {
  const cleanBase = String(baseOrigin || "").replace(/\/+$/, "")
  const cleanPath = targetPath.startsWith("/") ? targetPath : `/${targetPath}`
  if (cleanBase.endsWith("/v1") && cleanPath.startsWith("/v1/")) {
    return `${cleanBase}${cleanPath.slice(3)}`
  }
  return `${cleanBase}${cleanPath}`
}

const isSafeLibraryRelativePath = (rel) => {
  if (typeof rel !== "string" || rel.length === 0 || rel.length > 240) return false
  if (rel.startsWith("/") || rel.startsWith("\\") || rel.includes("\\") || /[\x00-\x1f\x7f]/.test(rel)) {
    return false
  }
  const parts = rel.split("/")
  for (const p of parts) {
    if (!p || p === "." || p === ".." || p === ".git" || p === "node_modules") return false
  }
  return true
}

const lstatOrNull = (p) => {
  try {
    return fs.lstatSync(p)
  } catch (err) {
    if (err && err.code === "ENOENT") return null
    throw err
  }
}

export const isSymlinkOrDangling = (p) => {
  const st = lstatOrNull(p)
  return st !== null && st.isSymbolicLink()
}

const ensureSafeDirSegments = (baseRealDir, dirParts) => {
  let cur = baseRealDir
  const rootPrefix = `${baseRealDir}${path.sep}`
  for (const part of dirParts) {
    cur = path.join(cur, part)
    const st = lstatOrNull(cur)
    if (st !== null) {
      if (st.isSymbolicLink()) {
        throw new Error(`Refusing to traverse symlink inside worktree: ${part}`)
      }
      if (!st.isDirectory()) {
        throw new Error(`Expected directory inside worktree, found non-directory: ${part}`)
      }
    } else {
      fs.mkdirSync(cur)
    }
  }
  const realCur = fs.realpathSync(cur)
  if (realCur !== baseRealDir && !realCur.startsWith(rootPrefix)) {
    throw new Error(`Directory path escaped worktree root: ${cur}`)
  }
  return realCur
}

const writeFileNoFollow = (filePath, content, label) => {
  const st = lstatOrNull(filePath)
  if (st !== null) {
    if (st.isSymbolicLink()) {
      throw new Error(`Refusing to write ${label} through symlink.`)
    }
    if (st.isDirectory()) {
      throw new Error(`Refusing to overwrite directory ${label}.`)
    }
  }
  const flags =
    fs.constants.O_WRONLY |
    fs.constants.O_CREAT |
    fs.constants.O_TRUNC |
    (typeof fs.constants.O_NOFOLLOW === "number" ? fs.constants.O_NOFOLLOW : 0)
  let fd
  try {
    fd = fs.openSync(filePath, flags, 0o644)
    fs.writeFileSync(fd, content, "utf8")
  } catch (err) {
    if (err && (err.code === "ELOOP" || err.code === "EMLINK")) {
      throw new Error(`Refusing to write ${label} through symlink (${err.code}).`)
    }
    throw err
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd)
      } catch {
        // ignore close error
      }
    }
  }
}

/**
 * Materializes `MEMORY.md` and `.library/` files strictly inside an isolated thread
 * worktree root with path-traversal, dangling-symlink, ancestor-symlink, and `O_NOFOLLOW` confinement.
 */
export const materializeWorktreeProjectContext = (worktreeDir, { memoryDoc = "", libraryFiles = [] } = {}) => {
  const realRoot = fs.realpathSync(path.resolve(worktreeDir))
  const rootPrefix = `${realRoot}${path.sep}`
  const written = []

  if (typeof memoryDoc === "string" && memoryDoc.trim().length > 0) {
    const memPath = path.resolve(realRoot, "MEMORY.md")
    if (!memPath.startsWith(rootPrefix)) {
      throw new Error("MEMORY.md path escaped worktree root.")
    }
    writeFileNoFollow(memPath, `${memoryDoc.trim()}\n`, "MEMORY.md")
    written.push("MEMORY.md")
  }

  if (Array.isArray(libraryFiles) && libraryFiles.length > 0) {
    const validatedItems = []
    for (const item of libraryFiles.slice(0, 100)) {
      if (!item || typeof item !== "object") continue
      const rel = String(item.relativePath || item.path || "").trim()
      if (!isSafeLibraryRelativePath(rel)) {
        throw new Error(`Unsafe library file path rejected: ${rel}`)
      }
      validatedItems.push({ rel, content: String(item.content ?? "") })
    }
    if (validatedItems.length > 0) {
      const realLibRoot = ensureSafeDirSegments(realRoot, [".library"])
      const libPrefix = `${realLibRoot}${path.sep}`

      for (const { rel, content } of validatedItems) {
        const parts = rel.split("/")
        const dirParts = parts.slice(0, -1)
        const fileName = parts[parts.length - 1]
        const realParent = ensureSafeDirSegments(realLibRoot, dirParts)
        const target = path.join(realParent, fileName)
        if (!target.startsWith(libPrefix)) {
          throw new Error(`Library file path escaped .library root: ${rel}`)
        }
        writeFileNoFollow(target, content, `.library/${rel}`)
        written.push(`.library/${rel}`)
      }
    }
  }
  return { root: realRoot, written }
}

const stripDesktopModelPrefix = (model) => {
  const t = String(model || "").trim()
  const lower = t.toLowerCase()
  for (const p of ["anthropic/", "openai/", "google/"]) {
    if (lower.startsWith(p)) return t.slice(p.length)
  }
  return t
}

// ---- Standalone Usage-Limit Classifier & Duration Parsing (Desktop Parity) ----

const DESKTOP_SIGNED_NUM_RE = /^[+-]?\d+(?:\.\d+)?$/
const DESKTOP_FULL_DURATION_RE =
  /^(?:\d+(?:\.\d+)?\s*(?:ms|milliseconds?|s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?)\s*)+$/i
const DESKTOP_USAGE_LIMIT_TEXT_RE =
  /\b(?:rate[\s_-]*limit(?:ed|s|\s+exceeded|\s+reached)?|too\s+many\s+requests|usage[\s_-]*limit(?:ed|\s+exceeded|\s+reached)?|quota[\s_-]*(?:exceeded|exhausted|limit)|insufficient_quota|resource_exhausted|overloaded_error|capacity\s+exhausted|hit\s+your\s+(?:usage|rate|session|weekly|daily)\s+limit|out\s+of\s+(?:extra\s+)?usage)\b/i
const DESKTOP_HTTP_429_FP_RE =
  /\b(?:line|lines|col|column|port|id|pr|issue|commit|build|run|test|step|code)\s*#?\s*429\b/gi
const DESKTOP_HTTP_429_POS_RE =
  /\b(?:http(?:\/\d(?:\.\d)?)?\s+429|status(?:\s+code)?\s*[:=]?\s*429|error\s+429|\b429\s+(?:too\s+many|rate\s+limit|resource_exhausted))\b/i

const normalizeDesktopEpochMs = (raw) => {
  if (!Number.isFinite(raw) || raw <= 0) return undefined
  return raw < 100_000_000_000 ? Math.round(raw * 1000) : Math.round(raw)
}

const parseDesktopDurationMs = (raw) => {
  const clean = String(raw || "").trim()
  if (clean.length === 0 || clean.startsWith("-")) return undefined
  const plainNumber = /^(\d+(?:\.\d+)?)$/.exec(clean)
  if (plainNumber) {
    const secs = Number(plainNumber[1])
    return Number.isFinite(secs) && secs >= 0 ? Math.round(secs * 1000) : undefined
  }
  if (!DESKTOP_FULL_DURATION_RE.test(clean)) return undefined
  const tokenRe =
    /(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?)(?![a-zA-Z])/gi
  let totalMs = 0
  let matched = false
  let match
  while ((match = tokenRe.exec(clean)) !== null) {
    const num = Number(match[1])
    const unit = match[2].toLowerCase()
    if (!Number.isFinite(num) || num < 0) continue
    matched = true
    if (unit === "ms" || unit.startsWith("millisecond")) totalMs += num
    else if (unit === "s" || unit.startsWith("sec")) totalMs += num * 1000
    else if (unit === "m" || unit.startsWith("min")) totalMs += num * 60_000
    else if (unit === "h" || unit.startsWith("hr") || unit.startsWith("hour")) totalMs += num * 3_600_000
    else if (unit === "d" || unit.startsWith("day")) totalMs += num * 86_400_000
  }
  return matched ? Math.round(totalMs) : undefined
}

const parseDesktopIsoOrHttpDateMs = (raw) => {
  const trimmed = String(raw || "").trim()
  if (!trimmed || DESKTOP_SIGNED_NUM_RE.test(trimmed)) return undefined
  const parsed = Date.parse(trimmed)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined
}

const getDesktopHeader = (headers, name) => {
  if (!headers) return undefined
  const lower = name.toLowerCase()
  if (typeof headers.get === "function") {
    const v = headers.get(lower)
    return v === null ? undefined : v
  }
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) {
      if (typeof v === "string") return v
      if (Array.isArray(v) && typeof v[0] === "string") return v[0]
    }
  }
  return undefined
}

const classifyDesktopUsageLimit = ({
  provider = "unknown",
  providerAccountId = undefined,
  status = undefined,
  headers = undefined,
  body = undefined,
  ending = undefined,
  text = undefined,
  cachedResetAtMs = undefined,
  nowMs = Date.now()
} = {}) => {
  const endingLower = String(ending || "").trim().toLowerCase()
  if (
    (endingLower === "finished" || endingLower === "completed" || endingLower === "end_turn") &&
    status !== 429 &&
    status !== 529
  ) {
    return null
  }
  let bodyObj = null
  let bodyRawText = ""
  if (typeof body === "string") {
    bodyRawText = body
    try {
      bodyObj = asDesktopRec(JSON.parse(body))
    } catch {
      bodyObj = null
    }
  } else if (body && typeof body === "object") {
    bodyObj = asDesktopRec(body)
    try {
      bodyRawText = JSON.stringify(body)
    } catch {
      bodyRawText = ""
    }
  }
  const errObj = asDesktopRec(bodyObj?.error) || bodyObj
  const errType = typeof errObj?.type === "string" ? errObj.type : ""
  const errCode = typeof errObj?.code === "string" ? errObj.code : ""
  const errStatus = typeof errObj?.status === "string" ? errObj.status : ""
  const errNumCode = typeof errObj?.code === "number" ? errObj.code : undefined
  const errMessage = typeof errObj?.message === "string" ? errObj.message.trim() : ""
  const rateLimitInfo =
    asDesktopRec(bodyObj?.rate_limit_info) || asDesktopRec(errObj?.rate_limit_info)
  const rateLimitStatus = typeof rateLimitInfo?.status === "string" ? rateLimitInfo.status : ""
  const rawMessage = String(text || errMessage || bodyRawText || "").trim()
  const combined = [rawMessage, errType, errCode, errStatus].filter(Boolean).join(" ")

  const isStatusLimit = status === 429 || status === 529 || errNumCode === 429
  const isEndingLimit = endingLower === "usage_limit" || endingLower === "no_capacity"
  const isStructuredLimit =
    errType === "rate_limit_error" ||
    errType === "overloaded_error" ||
    errCode === "rate_limit_exceeded" ||
    errCode === "insufficient_quota" ||
    errCode === "usage_limit" ||
    errStatus === "RESOURCE_EXHAUSTED" ||
    rateLimitStatus === "rejected" ||
    bodyObj?.error === "rate_limit"
  const stripped429 = combined.replace(DESKTOP_HTTP_429_FP_RE, "")
  const isTextLimit =
    DESKTOP_USAGE_LIMIT_TEXT_RE.test(combined) ||
    (combined.includes("429") && DESKTOP_HTTP_429_POS_RE.test(stripped429))

  if (!isStatusLimit && !isEndingLimit && !isStructuredLimit && !isTextLimit) return null

  let resetAtMs
  let retryAfterMs

  const epochCandidates = [
    rateLimitInfo?.resetsAt,
    rateLimitInfo?.resets_at,
    bodyObj?.resetsAt,
    bodyObj?.resets_at,
    bodyObj?.reset_at_ms,
    bodyObj?.resetAtMs,
    errObj?.resetsAt,
    errObj?.resets_at,
    errObj?.reset_at_ms,
    errObj?.resetAtMs
  ]
  for (const val of epochCandidates) {
    if (typeof val === "number" && Number.isFinite(val) && val > 0) {
      resetAtMs = normalizeDesktopEpochMs(val)
      if (resetAtMs !== undefined) break
    } else if (typeof val === "string" && val.trim().length > 0) {
      const t = val.trim()
      if (DESKTOP_SIGNED_NUM_RE.test(t)) {
        const n = Number(t)
        if (Number.isFinite(n) && n > 0) resetAtMs = normalizeDesktopEpochMs(n)
      } else {
        resetAtMs = parseDesktopIsoOrHttpDateMs(t)
      }
      if (resetAtMs !== undefined) break
    }
  }

  if (headers) {
    const retryMsHdr = getDesktopHeader(headers, "retry-after-ms")
    if (retryAfterMs === undefined && retryMsHdr !== undefined) {
      const ms = Number(retryMsHdr)
      if (Number.isFinite(ms) && ms > 0) {
        retryAfterMs = Math.round(ms)
        if (resetAtMs === undefined) resetAtMs = nowMs + retryAfterMs
      }
    }
    const retryHdr = getDesktopHeader(headers, "retry-after")
    if (retryHdr !== undefined) {
      const t = retryHdr.trim()
      if (DESKTOP_SIGNED_NUM_RE.test(t)) {
        const secs = Number(t)
        if (Number.isFinite(secs) && secs >= 0) {
          const ms = Math.round(secs * 1000)
          if (retryAfterMs === undefined) retryAfterMs = ms
          if (resetAtMs === undefined) resetAtMs = nowMs + ms
        }
      } else {
        const dateMs = parseDesktopIsoOrHttpDateMs(t)
        if (dateMs !== undefined) {
          if (resetAtMs === undefined) resetAtMs = dateMs
          if (retryAfterMs === undefined) retryAfterMs = Math.max(0, dateMs - nowMs)
        }
      }
    }
    for (const h of [
      "anthropic-ratelimit-unified-reset",
      "anthropic-ratelimit-requests-reset",
      "anthropic-ratelimit-tokens-reset",
      "anthropic-ratelimit-input-tokens-reset",
      "anthropic-ratelimit-output-tokens-reset"
    ]) {
      const raw = getDesktopHeader(headers, h)
      if (!raw) continue
      const t = raw.trim()
      let ms
      if (DESKTOP_SIGNED_NUM_RE.test(t)) {
        const n = Number(t)
        if (Number.isFinite(n) && n > 0) ms = normalizeDesktopEpochMs(n)
      } else {
        ms = parseDesktopIsoOrHttpDateMs(t)
      }
      if (ms !== undefined && (resetAtMs === undefined || ms > resetAtMs)) {
        resetAtMs = ms
        retryAfterMs = Math.max(0, ms - nowMs)
      }
    }
    for (const h of ["x-ratelimit-reset-requests", "x-ratelimit-reset-tokens"]) {
      const raw = getDesktopHeader(headers, h)
      if (!raw) continue
      const durMs = parseDesktopDurationMs(raw)
      if (durMs !== undefined && durMs > 0) {
        const cand = nowMs + durMs
        if (resetAtMs === undefined || cand > resetAtMs) {
          resetAtMs = cand
          retryAfterMs = durMs
        }
      }
    }
    const xReset = getDesktopHeader(headers, "x-ratelimit-reset")
    if (resetAtMs === undefined && xReset !== undefined) {
      const t = xReset.trim()
      if (DESKTOP_SIGNED_NUM_RE.test(t)) {
        const n = Number(t)
        if (Number.isFinite(n) && n > 0) resetAtMs = normalizeDesktopEpochMs(n)
      } else {
        resetAtMs = parseDesktopIsoOrHttpDateMs(t)
      }
    }
  }

  if (resetAtMs === undefined && rawMessage.length > 0) {
    const emb = /reset_at_ms\s*[:=]\s*(\d{10,16})/i.exec(rawMessage)
    if (emb) resetAtMs = normalizeDesktopEpochMs(Number(emb[1]))
  }
  if (resetAtMs === undefined && cachedResetAtMs !== undefined && cachedResetAtMs > 0) {
    resetAtMs = normalizeDesktopEpochMs(cachedResetAtMs)
  }
  if (retryAfterMs === undefined && resetAtMs !== undefined) {
    retryAfterMs = Math.max(0, resetAtMs - nowMs)
  }

  const scope =
    status === 529 || errType === "overloaded_error"
      ? endingLower === "no_capacity"
        ? "capacity"
        : "overloaded"
      : errCode === "insufficient_quota" || errStatus === "RESOURCE_EXHAUSTED"
        ? "quota_exhausted"
        : "rate_limit"

  const message = redactDesktopSecrets(
    (rawMessage || "Provider usage limit exceeded.").replace(/[\r\n\0]+/g, " ").trim()
  ).slice(0, 240)

  return {
    code: "usage_limit",
    provider,
    ...(providerAccountId ? { providerAccountId } : {}),
    scope,
    message,
    retryable: true,
    ...(resetAtMs !== undefined ? { resetAtMs } : {}),
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {})
  }
}

// ---- Standalone Phase A OpenAI <-> Anthropic / Gemini Translators ----

const DESKTOP_SSE_ENCODER = new TextEncoder()
const desktopSseChunk = (payload) =>
  DESKTOP_SSE_ENCODER.encode(`data: ${JSON.stringify(payload)}\n\n`)
const DESKTOP_SSE_DONE_BYTES = DESKTOP_SSE_ENCODER.encode("data: [DONE]\n\n")

const desktopOpenAiContentToText = (content) => {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  const parts = []
  for (const item of content) {
    const rec = asDesktopRec(item)
    if (rec && rec.type === "text" && typeof rec.text === "string") parts.push(rec.text)
    else if (typeof item === "string") parts.push(item)
  }
  return parts.join("\n")
}

const desktopParseToolArgs = (raw) => {
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) return raw
  if (typeof raw === "string") {
    const t = raw.trim()
    if (!t) return {}
    try {
      const parsed = JSON.parse(t)
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed
      return { value: parsed }
    } catch {
      return { raw: t }
    }
  }
  return {}
}

const desktopExtractDataUrlImage = (url) => {
  const m = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(String(url || "").trim())
  if (!m) return null
  return { mediaType: m[1].toLowerCase(), data: m[2].replace(/\s+/g, "") }
}

const normalizeDesktopOpenAiChatRequest = (body) => {
  const out = { ...body }
  const cleanModel = stripDesktopModelPrefix(typeof out.model === "string" ? out.model : "")
  if (cleanModel) out.model = cleanModel
  if (/^(?:o[134]|gpt-5|gpt-6)/i.test(cleanModel)) {
    if (typeof out.max_tokens === "number" && out.max_completion_tokens === undefined) {
      out.max_completion_tokens = out.max_tokens
    }
    delete out.max_tokens
    delete out.temperature
  } else if (/^gpt-4/i.test(cleanModel)) {
    delete out.reasoning_effort
  }
  return out
}

const desktopOpenAiToAnthropicRequest = (body) => {
  const cleanModel = stripDesktopModelPrefix(body.model) || "claude-sonnet-4-6"
  const rawMessages = Array.isArray(body.messages) ? body.messages : []
  const systemParts = []
  const converted = []

  const pushRole = (role, blocks) => {
    if (blocks.length === 0) return
    const prev = converted[converted.length - 1]
    if (prev && prev.role === role) prev.content.push(...blocks)
    else converted.push({ role, content: [...blocks] })
  }

  for (const item of rawMessages) {
    const msg = asDesktopRec(item)
    if (!msg) continue
    const role = typeof msg.role === "string" ? msg.role : ""
    if (role === "system" || role === "developer") {
      const txt = desktopOpenAiContentToText(msg.content).trim()
      if (txt) systemParts.push(txt)
      continue
    }
    if (role === "tool") {
      const callId = typeof msg.tool_call_id === "string" && msg.tool_call_id ? msg.tool_call_id : "tool_call"
      pushRole("user", [
        { type: "tool_result", tool_use_id: callId, content: desktopOpenAiContentToText(msg.content) }
      ])
      continue
    }
    if (role === "assistant") {
      const blocks = []
      const text = desktopOpenAiContentToText(msg.content)
      if (text) blocks.push({ type: "text", text })
      const tcs = Array.isArray(msg.tool_calls) ? msg.tool_calls : []
      for (const rawTc of tcs) {
        const tc = asDesktopRec(rawTc)
        const fn = asDesktopRec(tc?.function)
        if (!tc || !fn) continue
        blocks.push({
          type: "tool_use",
          id: typeof tc.id === "string" && tc.id ? tc.id : `call_${blocks.length}`,
          name: typeof fn.name === "string" && fn.name ? fn.name : "tool",
          input: desktopParseToolArgs(fn.arguments)
        })
      }
      pushRole("assistant", blocks)
      continue
    }
    if (role === "user") {
      const blocks = []
      if (typeof msg.content === "string") {
        if (msg.content) blocks.push({ type: "text", text: msg.content })
      } else if (Array.isArray(msg.content)) {
        for (const p of msg.content) {
          const pr = asDesktopRec(p)
          if (!pr) continue
          if (pr.type === "text" && typeof pr.text === "string" && pr.text) {
            blocks.push({ type: "text", text: pr.text })
          } else if (pr.type === "image_url") {
            const img = desktopExtractDataUrlImage(asDesktopRec(pr.image_url)?.url)
            if (img) {
              blocks.push({
                type: "image",
                source: { type: "base64", media_type: img.mediaType, data: img.data }
              })
            }
          }
        }
      }
      pushRole("user", blocks)
    }
  }

  const tools = []
  if (Array.isArray(body.tools)) {
    for (const rawTool of body.tools) {
      const t = asDesktopRec(rawTool)
      const fn = asDesktopRec(t?.function)
      if (!fn || typeof fn.name !== "string" || !fn.name) continue
      tools.push({
        name: fn.name,
        description: typeof fn.description === "string" ? fn.description : "",
        input_schema: asDesktopRec(fn.parameters) || { type: "object", properties: {} }
      })
    }
  }

  let budgetTokens
  if (typeof body.reasoning_effort === "string") {
    const e = body.reasoning_effort.trim().toLowerCase()
    if (e === "low") budgetTokens = 4096
    else if (e === "medium") budgetTokens = 10240
    else if (e === "high" || e === "xhigh" || e === "max") budgetTokens = 24576
  }
  const reqMax =
    typeof body.max_tokens === "number" && Number.isFinite(body.max_tokens)
      ? Math.floor(body.max_tokens)
      : typeof body.max_completion_tokens === "number" && Number.isFinite(body.max_completion_tokens)
        ? Math.floor(body.max_completion_tokens)
        : 8192
  const cappedMax = Math.min(64_000, Math.max(1024, reqMax))
  const effectiveMax =
    budgetTokens !== undefined ? Math.min(64_000, Math.max(cappedMax, budgetTokens + 4096)) : cappedMax

  const out = {
    model: cleanModel,
    max_tokens: effectiveMax,
    stream: body.stream !== false,
    messages: converted
  }
  if (systemParts.length > 0) out.system = systemParts.join("\n\n")
  if (tools.length > 0) out.tools = tools
  if (budgetTokens !== undefined) out.thinking = { type: "enabled", budget_tokens: budgetTokens }
  else if (typeof body.temperature === "number" && Number.isFinite(body.temperature)) {
    out.temperature = body.temperature
  }
  return out
}

const mapDesktopAnthropicStopReason = (sr) =>
  sr === "tool_use" ? "tool_calls" : sr === "max_tokens" ? "length" : sr === "refusal" ? "refusal" : "stop"

const desktopAnthropicJsonToOpenAiJson = (raw, fallbackModel) => {
  const id = typeof raw?.id === "string" && raw.id.trim() ? raw.id.trim() : "chatcmpl-oa-anthropic"
  const model = typeof raw?.model === "string" && raw.model.trim() ? raw.model.trim() : fallbackModel
  const blocks = Array.isArray(raw?.content) ? raw.content : []
  const texts = []
  const reasonings = []
  const toolCalls = []
  for (const b of blocks) {
    const rec = asDesktopRec(b)
    if (!rec) continue
    if (rec.type === "thinking" && typeof rec.thinking === "string" && rec.thinking) {
      reasonings.push(rec.thinking)
    } else if (rec.type === "text" && typeof rec.text === "string" && rec.text) {
      texts.push(rec.text)
    } else if (rec.type === "tool_use") {
      toolCalls.push({
        id: typeof rec.id === "string" && rec.id ? rec.id : `call_${toolCalls.length}`,
        type: "function",
        function: {
          name: typeof rec.name === "string" && rec.name ? rec.name : "tool",
          arguments: JSON.stringify(rec.input ?? {})
        }
      })
    }
  }
  const stopReason = typeof raw?.stop_reason === "string" ? raw.stop_reason : ""
  const finishReason = stopReason
    ? mapDesktopAnthropicStopReason(stopReason)
    : toolCalls.length > 0
      ? "tool_calls"
      : "stop"
  const usage = asDesktopRec(raw?.usage)
  const inputTokens = typeof usage?.input_tokens === "number" ? usage.input_tokens : 0
  const outputTokens = typeof usage?.output_tokens === "number" ? usage.output_tokens : 0
  const cacheRead = typeof usage?.cache_read_input_tokens === "number" ? usage.cache_read_input_tokens : 0
  const message = {
    role: "assistant",
    content: texts.length > 0 ? texts.join("") : null,
    ...(reasonings.length > 0 ? { reasoning_content: reasonings.join("") } : {}),
    ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {})
  }
  return {
    id,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, message, finish_reason: finishReason }],
    usage: {
      prompt_tokens: inputTokens,
      completion_tokens: outputTokens,
      total_tokens: inputTokens + outputTokens,
      prompt_tokens_details: { cached_tokens: cacheRead }
    }
  }
}

const desktopAnthropicJsonToOpenAiSse = (raw, fallbackModel) => {
  const completion = desktopAnthropicJsonToOpenAiJson(raw, fallbackModel)
  const msg = completion.choices[0]?.message || {}
  const finishReason = completion.choices[0]?.finish_reason || "stop"
  return new ReadableStream({
    start(controller) {
      if (typeof msg.reasoning_content === "string" && msg.reasoning_content) {
        controller.enqueue(desktopSseChunk({ choices: [{ index: 0, delta: { reasoning_content: msg.reasoning_content } }] }))
      }
      if (typeof msg.content === "string" && msg.content) {
        controller.enqueue(desktopSseChunk({ choices: [{ index: 0, delta: { content: msg.content } }] }))
      }
      if (Array.isArray(msg.tool_calls)) {
        for (let i = 0; i < msg.tool_calls.length; i += 1) {
          const tc = msg.tool_calls[i]
          controller.enqueue(
            desktopSseChunk({
              choices: [{ index: 0, delta: { tool_calls: [{ index: i, id: tc.id, type: "function", function: tc.function }] } }]
            })
          )
        }
      }
      controller.enqueue(desktopSseChunk({ choices: [{ index: 0, delta: {}, finish_reason: finishReason }] }))
      controller.enqueue(
        desktopSseChunk({
          id: completion.id,
          object: "chat.completion.chunk",
          model: completion.model,
          choices: [],
          usage: completion.usage
        })
      )
      controller.enqueue(DESKTOP_SSE_DONE_BYTES)
      controller.close()
    }
  })
}

const desktopAnthropicSseToOpenAiSse = (upstream, model) => {
  const decoder = new TextDecoder()
  let buffer = ""
  let inputTokens = 0
  let cacheReadTokens = 0
  let outputTokens = 0
  let nextToolIndex = 0
  const blockIndexToToolIndex = new Map()
  let doneSent = false

  const emitDone = (controller) => {
    if (doneSent) return
    doneSent = true
    controller.enqueue(
      desktopSseChunk({
        id: "chatcmpl-oa-anthropic",
        object: "chat.completion.chunk",
        model,
        choices: [],
        usage: {
          prompt_tokens: inputTokens,
          completion_tokens: outputTokens,
          prompt_tokens_details: { cached_tokens: cacheReadTokens }
        }
      })
    )
    controller.enqueue(DESKTOP_SSE_DONE_BYTES)
  }

  const handleData = (dataStr, controller) => {
    let parsed
    try {
      parsed = asDesktopRec(JSON.parse(dataStr))
    } catch {
      return
    }
    if (!parsed) return
    const evType = typeof parsed.type === "string" ? parsed.type : ""
    if (evType === "message_start") {
      const usage = asDesktopRec(asDesktopRec(parsed.message)?.usage)
      if (usage) {
        if (typeof usage.input_tokens === "number") inputTokens = usage.input_tokens
        if (typeof usage.cache_read_input_tokens === "number") cacheReadTokens = usage.cache_read_input_tokens
      }
      return
    }
    if (evType === "content_block_start") {
      const idx = typeof parsed.index === "number" ? parsed.index : -1
      const block = asDesktopRec(parsed.content_block)
      if (block && block.type === "tool_use") {
        const toolIdx = nextToolIndex++
        if (idx >= 0) blockIndexToToolIndex.set(idx, toolIdx)
        controller.enqueue(
          desktopSseChunk({
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [
                    {
                      index: toolIdx,
                      id: typeof block.id === "string" ? block.id : `call_${toolIdx}`,
                      type: "function",
                      function: {
                        name: typeof block.name === "string" ? block.name : "tool",
                        arguments: ""
                      }
                    }
                  ]
                }
              }
            ]
          })
        )
      }
      return
    }
    if (evType === "content_block_delta") {
      const idx = typeof parsed.index === "number" ? parsed.index : -1
      const delta = asDesktopRec(parsed.delta)
      if (!delta) return
      if (delta.type === "thinking_delta" && typeof delta.thinking === "string" && delta.thinking) {
        controller.enqueue(desktopSseChunk({ choices: [{ index: 0, delta: { reasoning_content: delta.thinking } }] }))
      } else if (delta.type === "text_delta" && typeof delta.text === "string" && delta.text) {
        controller.enqueue(desktopSseChunk({ choices: [{ index: 0, delta: { content: delta.text } }] }))
      } else if (delta.type === "input_json_delta" && typeof delta.partial_json === "string" && delta.partial_json) {
        const toolIdx = blockIndexToToolIndex.get(idx) ?? Math.max(0, nextToolIndex - 1)
        controller.enqueue(
          desktopSseChunk({
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [{ index: toolIdx, function: { arguments: delta.partial_json } }]
                }
              }
            ]
          })
        )
      }
      return
    }
    if (evType === "message_delta") {
      const usage = asDesktopRec(parsed.usage)
      if (usage && typeof usage.output_tokens === "number") outputTokens = usage.output_tokens
      const sr = typeof asDesktopRec(parsed.delta)?.stop_reason === "string" ? parsed.delta.stop_reason : ""
      if (sr) {
        controller.enqueue(
          desktopSseChunk({
            choices: [{ index: 0, delta: {}, finish_reason: mapDesktopAnthropicStopReason(sr) }]
          })
        )
      }
      return
    }
    if (evType === "message_stop") {
      emitDone(controller)
      return
    }
    if (evType === "error") {
      const msg = redactDesktopSecrets(
        typeof asDesktopRec(parsed.error)?.message === "string"
          ? parsed.error.message
          : "Anthropic stream error"
      )
      controller.enqueue(desktopSseChunk({ error: { message: msg } }))
      emitDone(controller)
    }
  }

  const flushLine = (rawLine, controller) => {
    const line = rawLine.replace(/\r$/, "")
    if (line.startsWith("data:")) {
      const payload = line.slice(5).trim()
      if (payload && payload !== "[DONE]") handleData(payload, controller)
    }
  }

  return new ReadableStream({
    async start(controller) {
      const reader = upstream.getReader()
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          let nl = buffer.indexOf("\n")
          while (nl !== -1) {
            flushLine(buffer.slice(0, nl), controller)
            buffer = buffer.slice(nl + 1)
            nl = buffer.indexOf("\n")
          }
        }
        buffer += decoder.decode()
        let nl = buffer.indexOf("\n")
        while (nl !== -1) {
          flushLine(buffer.slice(0, nl), controller)
          buffer = buffer.slice(nl + 1)
          nl = buffer.indexOf("\n")
        }
        if (buffer.trim().length > 0) {
          flushLine(buffer, controller)
          buffer = ""
        }
        emitDone(controller)
        controller.close()
      } catch (err) {
        controller.enqueue(
          desktopSseChunk({ error: { message: redactDesktopSecrets(err instanceof Error ? err.message : String(err)) } })
        )
        emitDone(controller)
        controller.close()
      } finally {
        reader.releaseLock()
      }
    }
  })
}

const desktopOpenAiToGeminiRequest = (body) => {
  const cleanModel = stripDesktopModelPrefix(body.model) || "gemini-2.5-pro"
  const rawMessages = Array.isArray(body.messages) ? body.messages : []
  const toolNameByCallId = new Map()
  for (const item of rawMessages) {
    const msg = asDesktopRec(item)
    if (!msg || msg.role !== "assistant" || !Array.isArray(msg.tool_calls)) continue
    for (const rawTc of msg.tool_calls) {
      const tc = asDesktopRec(rawTc)
      const fn = asDesktopRec(tc?.function)
      if (tc && typeof tc.id === "string" && tc.id && fn && typeof fn.name === "string" && fn.name) {
        toolNameByCallId.set(tc.id, fn.name)
      }
    }
  }
  const systemParts = []
  const contents = []
  const pushContent = (role, parts) => {
    if (parts.length === 0) return
    const prev = contents[contents.length - 1]
    if (prev && prev.role === role) prev.parts.push(...parts)
    else contents.push({ role, parts: [...parts] })
  }

  for (const item of rawMessages) {
    const msg = asDesktopRec(item)
    if (!msg) continue
    const role = typeof msg.role === "string" ? msg.role : ""
    if (role === "system" || role === "developer") {
      const txt = desktopOpenAiContentToText(msg.content).trim()
      if (txt) systemParts.push({ text: txt })
      continue
    }
    if (role === "tool") {
      const callId = typeof msg.tool_call_id === "string" ? msg.tool_call_id : ""
      const explicitName = typeof msg.name === "string" ? msg.name.trim() : ""
      const fnName = explicitName || toolNameByCallId.get(callId) || "tool"
      const outputText = desktopOpenAiContentToText(msg.content)
      pushContent("user", [
        {
          functionResponse: {
            name: fnName,
            ...(callId ? { id: callId } : {}),
            response: { output: outputText }
          }
        }
      ])
      continue
    }
    if (role === "assistant") {
      const parts = []
      const text = desktopOpenAiContentToText(msg.content)
      if (text) parts.push({ text })
      const tcs = Array.isArray(msg.tool_calls) ? msg.tool_calls : []
      for (const rawTc of tcs) {
        const tc = asDesktopRec(rawTc)
        const fn = asDesktopRec(tc?.function)
        if (!tc || !fn || typeof fn.name !== "string" || !fn.name) continue
        parts.push({
          functionCall: {
            ...(typeof tc.id === "string" && tc.id ? { id: tc.id } : {}),
            name: fn.name,
            args: desktopParseToolArgs(fn.arguments)
          }
        })
      }
      pushContent("model", parts)
      continue
    }
    if (role === "user") {
      const parts = []
      if (typeof msg.content === "string") {
        if (msg.content) parts.push({ text: msg.content })
      } else if (Array.isArray(msg.content)) {
        for (const p of msg.content) {
          const pr = asDesktopRec(p)
          if (!pr) continue
          if (pr.type === "text" && typeof pr.text === "string" && pr.text) {
            parts.push({ text: pr.text })
          } else if (pr.type === "image_url") {
            const img = desktopExtractDataUrlImage(asDesktopRec(pr.image_url)?.url)
            if (img) parts.push({ inlineData: { mimeType: img.mediaType, data: img.data } })
          }
        }
      }
      pushContent("user", parts)
    }
  }

  const functionDeclarations = []
  if (Array.isArray(body.tools)) {
    for (const rawTool of body.tools) {
      const fn = asDesktopRec(asDesktopRec(rawTool)?.function)
      if (!fn || typeof fn.name !== "string" || !fn.name) continue
      functionDeclarations.push({
        name: fn.name,
        description: typeof fn.description === "string" ? fn.description : "",
        parameters: asDesktopRec(fn.parameters) || { type: "object", properties: {} }
      })
    }
  }

  const generationConfig = {}
  const maxOut =
    typeof body.max_tokens === "number" && Number.isFinite(body.max_tokens)
      ? Math.floor(body.max_tokens)
      : typeof body.max_completion_tokens === "number" && Number.isFinite(body.max_completion_tokens)
        ? Math.floor(body.max_completion_tokens)
        : undefined
  if (maxOut !== undefined && maxOut > 0) generationConfig.maxOutputTokens = maxOut
  if (typeof body.temperature === "number" && Number.isFinite(body.temperature)) {
    generationConfig.temperature = body.temperature
  }
  if (typeof body.reasoning_effort === "string" && body.reasoning_effort.trim().length > 0) {
    const level = body.reasoning_effort.trim().toLowerCase()
    if (/^gemini-2\.5(?:-|$)/i.test(cleanModel)) {
      const thinkingBudget =
        level === "none" || level === "off"
          ? 0
          : level === "low"
            ? 2048
            : level === "medium"
              ? 8192
              : 24576
      generationConfig.thinkingConfig = {
        includeThoughts: thinkingBudget > 0,
        thinkingBudget
      }
    } else {
      generationConfig.thinkingConfig = {
        includeThoughts: true,
        thinkingLevel: level === "low" ? "LOW" : level === "medium" ? "MEDIUM" : "HIGH"
      }
    }
  }

  const payload = { contents }
  if (systemParts.length > 0) payload.systemInstruction = { parts: systemParts }
  if (functionDeclarations.length > 0) payload.tools = [{ functionDeclarations }]
  if (Object.keys(generationConfig).length > 0) payload.generationConfig = generationConfig
  return { model: cleanModel, payload }
}

const desktopGeminiSseToOpenAiSse = (upstream, model) => {
  const decoder = new TextDecoder()
  let buffer = ""
  let toolIndex = 0
  let emittedToolCall = false
  let promptTokens = 0
  let completionTokens = 0
  let cachedTokens = 0
  let doneSent = false

  const emitDone = (controller) => {
    if (doneSent) return
    doneSent = true
    controller.enqueue(
      desktopSseChunk({
        id: "chatcmpl-oa-google",
        object: "chat.completion.chunk",
        model,
        choices: [],
        usage: {
          prompt_tokens: promptTokens,
          completion_tokens: completionTokens,
          prompt_tokens_details: { cached_tokens: cachedTokens }
        }
      })
    )
    controller.enqueue(DESKTOP_SSE_DONE_BYTES)
  }

  const handleData = (dataStr, controller) => {
    let parsed
    try {
      parsed = asDesktopRec(JSON.parse(dataStr))
    } catch {
      return
    }
    if (!parsed) return
    if (asDesktopRec(parsed.error)) {
      controller.enqueue(
        desktopSseChunk({
          error: {
            message: redactDesktopSecrets(
              typeof parsed.error.message === "string" ? parsed.error.message : "Google stream error"
            )
          }
        })
      )
      return
    }
    const usageMeta = asDesktopRec(parsed.usageMetadata)
    if (usageMeta) {
      if (typeof usageMeta.promptTokenCount === "number") promptTokens = usageMeta.promptTokenCount
      const cand = typeof usageMeta.candidatesTokenCount === "number" ? usageMeta.candidatesTokenCount : 0
      const thoughts = typeof usageMeta.thoughtsTokenCount === "number" ? usageMeta.thoughtsTokenCount : 0
      if (cand + thoughts > 0) completionTokens = cand + thoughts
      if (typeof usageMeta.cachedContentTokenCount === "number") cachedTokens = usageMeta.cachedContentTokenCount
    }
    const first = Array.isArray(parsed.candidates) ? asDesktopRec(parsed.candidates[0]) : null
    if (!first) return
    const parts = Array.isArray(asDesktopRec(first.content)?.parts) ? first.content.parts : []
    for (const rawPart of parts) {
      const part = asDesktopRec(rawPart)
      if (!part) continue
      if (part.thought === true && typeof part.text === "string" && part.text) {
        controller.enqueue(desktopSseChunk({ choices: [{ index: 0, delta: { reasoning_content: part.text } }] }))
      } else if (typeof part.text === "string" && part.text) {
        controller.enqueue(desktopSseChunk({ choices: [{ index: 0, delta: { content: part.text } }] }))
      } else {
        const fc = asDesktopRec(part.functionCall)
        if (fc && typeof fc.name === "string" && fc.name) {
          const idx = toolIndex++
          emittedToolCall = true
          controller.enqueue(
            desktopSseChunk({
              choices: [
                {
                  index: 0,
                  delta: {
                    tool_calls: [
                      {
                        index: idx,
                        id: typeof fc.id === "string" && fc.id ? fc.id : `call_gemini_${idx}`,
                        type: "function",
                        function: { name: fc.name, arguments: JSON.stringify(fc.args ?? {}) }
                      }
                    ]
                  }
                }
              ]
            })
          )
        }
      }
    }
    const fr = typeof first.finishReason === "string" ? first.finishReason : ""
    if (fr) {
      const mapped =
        emittedToolCall && fr === "STOP"
          ? "tool_calls"
          : fr === "MAX_TOKENS"
            ? "length"
            : fr === "SAFETY" || fr === "RECITATION"
              ? "refusal"
              : "stop"
      controller.enqueue(desktopSseChunk({ choices: [{ index: 0, delta: {}, finish_reason: mapped }] }))
    }
  }

  const flushLine = (rawLine, controller) => {
    const line = rawLine.replace(/\r$/, "")
    if (line.startsWith("data:")) {
      const payload = line.slice(5).trim()
      if (payload && payload !== "[DONE]") handleData(payload, controller)
    }
  }

  return new ReadableStream({
    async start(controller) {
      const reader = upstream.getReader()
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          let nl = buffer.indexOf("\n")
          while (nl !== -1) {
            flushLine(buffer.slice(0, nl), controller)
            buffer = buffer.slice(nl + 1)
            nl = buffer.indexOf("\n")
          }
        }
        buffer += decoder.decode()
        let nl = buffer.indexOf("\n")
        while (nl !== -1) {
          flushLine(buffer.slice(0, nl), controller)
          buffer = buffer.slice(nl + 1)
          nl = buffer.indexOf("\n")
        }
        if (buffer.trim().length > 0) {
          flushLine(buffer, controller)
          buffer = ""
        }
        emitDone(controller)
        controller.close()
      } catch (err) {
        controller.enqueue(
          desktopSseChunk({ error: { message: redactDesktopSecrets(err instanceof Error ? err.message : String(err)) } })
        )
        emitDone(controller)
        controller.close()
      } finally {
        reader.releaseLock()
      }
    }
  })
}

const desktopGeminiJsonToOpenAiJson = (raw, fallbackModel) => {
  const first = Array.isArray(raw?.candidates) ? asDesktopRec(raw.candidates[0]) : null
  const parts = Array.isArray(asDesktopRec(first?.content)?.parts) ? first.content.parts : []
  const texts = []
  const reasonings = []
  const toolCalls = []
  for (const rawPart of parts) {
    const part = asDesktopRec(rawPart)
    if (!part) continue
    if (part.thought === true && typeof part.text === "string" && part.text) {
      reasonings.push(part.text)
    } else if (typeof part.text === "string" && part.text) {
      texts.push(part.text)
    } else {
      const fc = asDesktopRec(part.functionCall)
      if (fc && typeof fc.name === "string" && fc.name) {
        const idx = toolCalls.length
        toolCalls.push({
          id: typeof fc.id === "string" && fc.id ? fc.id : `call_gemini_${idx}`,
          type: "function",
          function: { name: fc.name, arguments: JSON.stringify(fc.args ?? {}) }
        })
      }
    }
  }
  const fr = typeof first?.finishReason === "string" ? first.finishReason : ""
  const finishReason =
    toolCalls.length > 0 && (fr === "STOP" || !fr)
      ? "tool_calls"
      : fr === "MAX_TOKENS"
        ? "length"
        : fr === "SAFETY" || fr === "RECITATION"
          ? "refusal"
          : "stop"
  const usageMeta = asDesktopRec(raw?.usageMetadata)
  const promptTokens = typeof usageMeta?.promptTokenCount === "number" ? usageMeta.promptTokenCount : 0
  const completionTokens =
    (typeof usageMeta?.candidatesTokenCount === "number" ? usageMeta.candidatesTokenCount : 0) +
    (typeof usageMeta?.thoughtsTokenCount === "number" ? usageMeta.thoughtsTokenCount : 0)
  const cachedTokens =
    typeof usageMeta?.cachedContentTokenCount === "number" ? usageMeta.cachedContentTokenCount : 0
  const message = {
    role: "assistant",
    content: texts.length > 0 ? texts.join("") : null,
    ...(reasonings.length > 0 ? { reasoning_content: reasonings.join("") } : {}),
    ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {})
  }
  return {
    id: "chatcmpl-oa-google",
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: fallbackModel,
    choices: [{ index: 0, message, finish_reason: finishReason }],
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: promptTokens + completionTokens,
      prompt_tokens_details: { cached_tokens: cachedTokens }
    }
  }
}

// ---- Standalone Terminal Settler & Per-Harness Protocol Normalizers ----

const createDesktopTerminalSettler = () => {
  const openTools = new Map()
  const pendingApprovals = new Map()
  let settled = false

  const flush = (reason, nowMs) => {
    const out = []
    for (const appr of pendingApprovals.values()) {
      out.push({
        kind: "approval",
        approvalStatus: "denied",
        ticket: appr.ticket,
        text: `Settled on turn termination (${reason})`,
        toolArgs: appr.command,
        question: appr.question,
        createdAtMs: nowMs
      })
    }
    pendingApprovals.clear()
    for (const tool of openTools.values()) {
      out.push({
        kind: "tool_result",
        toolId: tool.toolId,
        toolName: tool.toolName,
        toolArgs: tool.toolArgs,
        text: "Interrupted before completion",
        failed: true,
        stopReason: reason,
        createdAtMs: nowMs
      })
    }
    openTools.clear()
    return out
  }

  return {
    observe(ev) {
      if (settled) return []
      const nowMs = ev.createdAtMs || Date.now()
      if (ev.kind === "tool_call" || ev.kind === "tool_progress") {
        const key = ev.toolId || `${ev.toolName || "Bash"}\0${ev.toolArgs || ""}`
        if (!openTools.has(key)) {
          openTools.set(key, {
            toolId: ev.toolId || `local-tool-${openTools.size + 1}`,
            toolName: ev.toolName || "Bash",
            toolArgs: ev.toolArgs || ""
          })
        }
        return [ev]
      }
      if (ev.kind === "tool_result") {
        const directKey = ev.toolId || `${ev.toolName || "Bash"}\0${ev.toolArgs || ""}`
        if (!openTools.delete(directKey)) {
          const fallbackName = ev.toolName || "Bash"
          const fallbackArgs = ev.toolArgs || ""
          for (const [k, v] of openTools.entries()) {
            if (
              (ev.toolId && v.toolId === ev.toolId) ||
              (v.toolName === fallbackName && v.toolArgs === fallbackArgs)
            ) {
              openTools.delete(k)
              break
            }
          }
        }
        return [ev]
      }
      if (ev.kind === "approval") {
        const ticket = ev.ticket || 0
        if (ev.approvalStatus === "requested") {
          pendingApprovals.set(ticket, {
            ticket,
            command: ev.toolArgs || "",
            question: ev.question === true
          })
        } else {
          pendingApprovals.delete(ticket)
        }
        return [ev]
      }
      if (ev.kind === "completed" || ev.kind === "failed" || ev.kind === "cancelled") {
        const pre = flush(ev.stopReason || ev.kind, nowMs)
        settled = true
        return [...pre, ev]
      }
      return [ev]
    },
    settleOnAbort(reason, message = "", nowMs = Date.now()) {
      if (settled) return []
      const pre = flush(reason, nowMs)
      settled = true
      const safeMsg = redactDesktopSecrets(message || "")
      const terminal =
        reason === "stopped" || reason === "cancelled"
          ? { kind: "cancelled", text: safeMsg, stopReason: reason, createdAtMs: nowMs }
          : {
              kind: "failed",
              text: safeMsg || `Terminated (${reason})`,
              failed: true,
              stopReason: reason,
              createdAtMs: nowMs
            }
      return [...pre, terminal]
    },
    isSettled: () => settled
  }
}

const normalizeDesktopOaWorkerLine = (rawLine, { provider = "openagents", providerAccountId = "" } = {}) => {
  const trimmed = String(rawLine || "").trim()
  if (!trimmed.startsWith("{")) return []
  let obj
  try {
    obj = JSON.parse(trimmed)
  } catch {
    return []
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return []
  const nowMs = Date.now()
  switch (obj.kind) {
    case "thought":
      return [{ kind: "thinking_delta", text: String(obj.text || ""), createdAtMs: nowMs }]
    case "reply":
      return [{ kind: "text_delta", text: String(obj.text || ""), createdAtMs: nowMs }]
    case "ask":
      return [{ kind: "tool_progress", toolName: "Bash", toolArgs: String(obj.command || ""), ticket: Number(obj.ticket) || 0, createdAtMs: nowMs }]
    case "command":
      return [{
        kind: "tool_result",
        toolName: "Bash",
        toolArgs: String(obj.command || ""),
        text: String(obj.output || ""),
        failed: (Number(obj.exit) || 0) !== 0 || obj.timed_out === true,
        stopReason: obj.timed_out === true ? "timeout" : String(Number(obj.exit) || 0),
        createdAtMs: nowMs
      }]
    case "view":
      return [{ kind: "tool_result", toolName: "Read", toolArgs: String(obj.path || ""), text: "", failed: obj.found !== true, createdAtMs: nowMs }]
    case "permit":
      return [{
        kind: "approval",
        approvalStatus: "requested",
        ticket: Number(obj.ticket) || 0,
        question: obj.question === true,
        text: String(obj.title || ""),
        toolArgs: String(obj.command || ""),
        options: Array.isArray(obj.options) ? obj.options.map((o) => (typeof o === "string" ? o : String(o?.label || o?.id || ""))) : [],
        createdAtMs: nowMs
      }]
    case "stats":
      return [{
        kind: "usage",
        usage: {
          input: Number(obj.input_tokens) || 0,
          output: Number(obj.output_tokens || obj.outputTokens) || 0,
          cacheRead: Number(obj.cache_read_tokens) || 0,
          cacheWrite: Number(obj.cache_write_tokens) || 0,
          reasoning: Number(obj.reasoning_tokens) || 0,
          ttftMs: Number(obj.ttft_ms || obj.ttftMs) || 0,
          decodeMs: Number(obj.decode_ms || obj.decodeMs) || 0
        },
        createdAtMs: nowMs
      }]
    case "ended": {
      const ending = String(obj.ending || "finished")
      const text = String(obj.text || "")
      if (ending === "stopped" || ending === "cancelled") {
        return [{ kind: "cancelled", text, stopReason: ending, createdAtMs: nowMs }]
      }
      const isLimitOrErrorEnding =
        ending === "usage_limit" ||
        ending === "no_capacity" ||
        ending === "failed" ||
        ending === "bad_replies" ||
        obj.usageLimit !== undefined
      if (isLimitOrErrorEnding) {
        const limit = classifyDesktopUsageLimit({
          provider: provider === "openagents" ? "unknown" : provider,
          providerAccountId,
          ending,
          text,
          body: obj.usageLimit || obj,
          cachedResetAtMs: typeof obj.resetAtMs === "number" ? obj.resetAtMs : typeof obj.reset_at_ms === "number" ? obj.reset_at_ms : undefined,
          nowMs
        })
        if (limit) {
          return [{
            kind: "failed",
            text: limit.message,
            failed: true,
            stopReason: "usage_limit",
            ...(limit.resetAtMs !== undefined ? { resetAtMs: limit.resetAtMs } : {}),
            usageLimit: limit,
            createdAtMs: nowMs
          }]
        }
      }
      if (ending === "failed" || ending === "bad_replies" || ending === "no_capacity") {
        return [{ kind: "failed", text, failed: true, stopReason: ending, createdAtMs: nowMs }]
      }
      return [{ kind: "completed", text, stopReason: ending, createdAtMs: nowMs }]
    }
    default:
      return []
  }
}

const createDesktopClaudeNormalizer = ({ provider = "anthropic", providerAccountId = "" } = {}) => {
  let nextTicket = 1
  const requestIdByTicket = new Map()
  const toolNameById = new Map()
  const emittedTextIds = new Set()
  let sawTextDelta = false
  let cachedResetAtMs

  return {
    resolveControlRequestId: (ticket) => requestIdByTicket.get(ticket),
    push(frame) {
      const obj = asDesktopRec(frame)
      if (!obj) return []
      const nowMs = Date.now()
      const type = typeof obj.type === "string" ? obj.type : ""

      if (type === "stream_event") {
        // Ignore subagent stream events
        if (obj.parent_tool_use_id !== undefined && obj.parent_tool_use_id !== null) return []
        const ev = asDesktopRec(obj.event)
        if (!ev) return []
        if (ev.type === "content_block_delta") {
          const d = asDesktopRec(ev.delta)
          if (!d) return []
          if (d.type === "thinking_delta" && typeof d.thinking === "string" && d.thinking) {
            return [{ kind: "thinking_delta", text: d.thinking, createdAtMs: nowMs }]
          }
          if (d.type === "text_delta" && typeof d.text === "string" && d.text) {
            sawTextDelta = true
            return [{ kind: "text_delta", text: d.text, createdAtMs: nowMs }]
          }
        }
        return []
      }

      if (type === "control_request") {
        const ticket = nextTicket++
        const requestId = typeof obj.request_id === "string" && obj.request_id ? obj.request_id : `req_${ticket}`
        requestIdByTicket.set(ticket, requestId)
        const req = asDesktopRec(obj.request) || {}
        const toolName = typeof req.tool_name === "string" ? req.tool_name : "Tool"
        const input = asDesktopRec(req.input) || {}
        const cmd =
          typeof input.command === "string"
            ? input.command
            : typeof input.file_path === "string"
              ? input.file_path
              : JSON.stringify(input)
        return [{
          kind: "approval",
          approvalStatus: "requested",
          ticket,
          question: req.subtype === "ask_user_question" || toolName === "AskUserQuestion",
          text: typeof req.title === "string" ? req.title : `Approve ${toolName}`,
          toolName,
          toolArgs: cmd,
          options: ["allow_once", "allow_session", "deny"],
          createdAtMs: nowMs
        }]
      }

      if (type === "rate_limit_event") {
        const info = asDesktopRec(obj.rate_limit_info) || {}
        const resetsAt = info.resetsAt ?? info.resets_at
        if (typeof resetsAt === "number" && resetsAt > 0) cachedResetAtMs = normalizeDesktopEpochMs(resetsAt)
        const limit = classifyDesktopUsageLimit({
          provider,
          providerAccountId,
          body: obj,
          cachedResetAtMs,
          nowMs
        })
        if (limit && info.status === "rejected") {
          return [{
            kind: "failed",
            text: limit.message,
            failed: true,
            stopReason: "usage_limit",
            ...(limit.resetAtMs !== undefined ? { resetAtMs: limit.resetAtMs } : {}),
            usageLimit: limit,
            createdAtMs: nowMs
          }]
        }
        return []
      }

      if (type === "assistant" && Array.isArray(obj.message?.content)) {
        const msgId = typeof obj.message.id === "string" ? obj.message.id : ""
        const out = []
        for (const rawB of obj.message.content) {
          const b = asDesktopRec(rawB)
          if (!b) continue
          if (b.type === "tool_use") {
            const toolId = typeof b.id === "string" && b.id ? b.id : `claude-tool-${nextTicket++}`
            const toolName = typeof b.name === "string" && b.name ? b.name : "Bash"
            toolNameById.set(toolId, toolName)
            const inp = asDesktopRec(b.input) || {}
            out.push({
              kind: "tool_call",
              toolId,
              toolName,
              toolArgs: typeof inp.command === "string" ? inp.command : typeof inp.file_path === "string" ? inp.file_path : JSON.stringify(inp),
              createdAtMs: nowMs
            })
          } else if (b.type === "text" && typeof b.text === "string" && b.text && !sawTextDelta) {
            if (!msgId || !emittedTextIds.has(msgId)) {
              if (msgId) emittedTextIds.add(msgId)
              out.push({ kind: "text_delta", text: b.text, createdAtMs: nowMs })
            }
          }
        }
        return out
      }

      if (type === "user" && Array.isArray(obj.message?.content)) {
        const out = []
        for (const rawB of obj.message.content) {
          const b = asDesktopRec(rawB)
          if (!b || b.type !== "tool_result") continue
          const toolId = typeof b.tool_use_id === "string" ? b.tool_use_id : "tool"
          out.push({
            kind: "tool_result",
            toolId,
            toolName: toolNameById.get(toolId) || "Bash",
            text: typeof b.content === "string" ? b.content : JSON.stringify(b.content ?? ""),
            failed: b.is_error === true,
            createdAtMs: nowMs
          })
        }
        return out
      }

      if (type === "result") {
        const out = []
        const usage = asDesktopRec(obj.usage)
        if (usage) {
          out.push({
            kind: "usage",
            usage: {
              input: Number(usage.input_tokens) || 0,
              output: Number(usage.output_tokens) || 0,
              cacheRead: Number(usage.cache_read_input_tokens) || 0,
              cacheWrite: Number(usage.cache_creation_input_tokens) || 0,
              reasoning: 0,
              ttftMs: 0,
              decodeMs: Number(obj.duration_ms) || 0
            },
            createdAtMs: nowMs
          })
        }
        const isErr = obj.is_error === true || (typeof obj.subtype === "string" && obj.subtype !== "success")
        if (isErr) {
          const limit = classifyDesktopUsageLimit({
            provider,
            providerAccountId,
            body: obj,
            text: typeof obj.result === "string" ? obj.result : String(obj.subtype || ""),
            cachedResetAtMs,
            nowMs
          })
          if (limit) {
            out.push({
              kind: "failed",
              text: limit.message,
              failed: true,
              stopReason: "usage_limit",
              ...(limit.resetAtMs !== undefined ? { resetAtMs: limit.resetAtMs } : {}),
              usageLimit: limit,
              createdAtMs: nowMs
            })
            return out
          }
          out.push({
            kind: "failed",
            text: redactDesktopSecrets(String(obj.result || obj.subtype || "Claude Code failed")),
            failed: true,
            stopReason: String(obj.subtype || "failed"),
            createdAtMs: nowMs
          })
          return out
        }
        out.push({
          kind: "completed",
          text: typeof obj.result === "string" ? obj.result : "",
          stopReason: "finished",
          createdAtMs: nowMs
        })
        return out
      }
      return []
    }
  }
}

const DESKTOP_CODEX_APPROVAL_METHODS = new Set([
  "item/commandExecution/requestApproval",
  "item/fileChange/requestApproval",
  "item/fileRead/requestApproval",
  "item/mcpToolCall/requestApproval",
  "item/tool/requestUserInput",
  "applyPatchApproval"
])

const createDesktopCodexNormalizer = ({ provider = "openai", providerAccountId = "" } = {}) => {
  let nextTicket = 1
  const approvalByTicket = new Map()
  const itemToolById = new Map()
  let cachedResetAtMs

  return {
    resolveApprovalRequest: (ticket) => approvalByTicket.get(ticket),
    push(msg) {
      const obj = asDesktopRec(msg)
      if (!obj) return []
      const nowMs = Date.now()
      const method = typeof obj.method === "string" ? obj.method : ""
      const params = asDesktopRec(obj.params) || {}

      if (DESKTOP_CODEX_APPROVAL_METHODS.has(method)) {
        const ticket = nextTicket++
        const rpcId = typeof obj.id === "string" || typeof obj.id === "number" ? obj.id : ticket
        approvalByTicket.set(ticket, { rpcId, method })
        const isQuestion = method === "item/tool/requestUserInput"
        const rawCmd = Array.isArray(params.command)
          ? params.command.join(" ")
          : typeof params.command === "string"
            ? params.command
            : typeof params.path === "string"
              ? params.path
              : typeof params.prompt === "string"
                ? params.prompt
                : JSON.stringify(params)
        return [{
          kind: "approval",
          approvalStatus: "requested",
          ticket,
          question: isQuestion,
          text: typeof params.reason === "string" ? params.reason : typeof params.question === "string" ? params.question : method,
          toolArgs: rawCmd,
          options: isQuestion ? [] : ["allow_once", "allow_session", "deny"],
          createdAtMs: nowMs
        }]
      }

      if (method === "account/rateLimits/updated") {
        const rl = asDesktopRec(params.rateLimits) || params
        const primary = asDesktopRec(rl.primary) || rl
        const resetsAt = primary.resetsAt ?? primary.resets_at
        if (typeof resetsAt === "number" && resetsAt > 0) cachedResetAtMs = normalizeDesktopEpochMs(resetsAt)
        return []
      }

      if (method === "item/reasoning/summaryTextDelta" || method === "item/reasoning/textDelta") {
        return typeof params.delta === "string" && params.delta
          ? [{ kind: "thinking_delta", text: params.delta, createdAtMs: nowMs }]
          : []
      }
      if (method === "item/agentMessage/delta") {
        return typeof params.delta === "string" && params.delta
          ? [{ kind: "text_delta", text: params.delta, createdAtMs: nowMs }]
          : []
      }
      if (method === "item/started" && asDesktopRec(params.item)) {
        const item = params.item
        const toolId = typeof item.id === "string" && item.id ? item.id : `codex-tool-${nextTicket++}`
        const toolName =
          item.type === "fileChange" ? "Edit" : item.type === "mcpToolCall" ? String(item.tool || "MCP") : "Bash"
        const toolArgs = Array.isArray(item.command)
          ? item.command.join(" ")
          : typeof item.command === "string"
            ? item.command
            : typeof item.path === "string"
              ? item.path
              : ""
        itemToolById.set(toolId, { toolName, toolArgs })
        return [{ kind: "tool_call", toolId, toolName, toolArgs, createdAtMs: nowMs }]
      }
      if (method === "item/completed" && asDesktopRec(params.item)) {
        const item = params.item
        const toolId = typeof item.id === "string" && item.id ? item.id : "codex-tool"
        const meta = itemToolById.get(toolId) || {
          toolName: item.type === "fileChange" ? "Edit" : "Bash",
          toolArgs: ""
        }
        return [{
          kind: "tool_result",
          toolId,
          toolName: meta.toolName,
          toolArgs: meta.toolArgs,
          text: String(item.aggregatedOutput || item.output || ""),
          ...(typeof item.diff === "string" && item.diff ? { diff: item.diff } : {}),
          failed: (Number(item.exitCode) || 0) !== 0 || item.status === "failed",
          createdAtMs: nowMs
        }]
      }
      if (method === "thread/tokenUsage/updated") {
        const u = asDesktopRec(params.tokenUsage) || asDesktopRec(params.usage) || params
        return [{
          kind: "usage",
          usage: {
            input: Number(u.inputTokens || u.input_tokens) || 0,
            output: Number(u.outputTokens || u.output_tokens) || 0,
            cacheRead: Number(u.cachedInputTokens || u.cache_read_input_tokens) || 0,
            cacheWrite: 0,
            reasoning: Number(u.reasoningOutputTokens || u.reasoning_tokens) || 0,
            ttftMs: 0,
            decodeMs: 0
          },
          createdAtMs: nowMs
        }]
      }
      if (method === "error") {
        const limit = classifyDesktopUsageLimit({
          provider,
          providerAccountId,
          body: params,
          text: typeof params.message === "string" ? params.message : "",
          cachedResetAtMs,
          nowMs
        })
        if (limit) {
          return [{
            kind: "failed",
            text: limit.message,
            failed: true,
            stopReason: "usage_limit",
            ...(limit.resetAtMs !== undefined ? { resetAtMs: limit.resetAtMs } : {}),
            usageLimit: limit,
            createdAtMs: nowMs
          }]
        }
        return [{
          kind: "failed",
          text: redactDesktopSecrets(String(params.message || "Codex error")),
          failed: true,
          stopReason: "failed",
          createdAtMs: nowMs
        }]
      }
      if (method === "turn/completed") {
        const turn = asDesktopRec(params.turn) || params
        const st = String(turn.status || "completed")
        if (st === "interrupted" || st === "cancelled") {
          return [{ kind: "cancelled", text: "", stopReason: st, createdAtMs: nowMs }]
        }
        if (st === "failed") {
          const errObj = asDesktopRec(turn.error) || {}
          const limit = classifyDesktopUsageLimit({
            provider,
            providerAccountId,
            body: errObj,
            text: typeof errObj.message === "string" ? errObj.message : "",
            cachedResetAtMs,
            nowMs
          })
          if (limit) {
            return [{
              kind: "failed",
              text: limit.message,
              failed: true,
              stopReason: "usage_limit",
              ...(limit.resetAtMs !== undefined ? { resetAtMs: limit.resetAtMs } : {}),
              usageLimit: limit,
              createdAtMs: nowMs
            }]
          }
          return [{
            kind: "failed",
            text: redactDesktopSecrets(String(errObj.message || "Codex turn failed")),
            failed: true,
            stopReason: "failed",
            createdAtMs: nowMs
          }]
        }
        return [{
          kind: "completed",
          text: typeof turn.finalMessage === "string" ? turn.finalMessage : "",
          stopReason: "finished",
          createdAtMs: nowMs
        }]
      }
      return []
    }
  }
}

const createDesktopAcpNormalizer = (harness, { provider = "google", providerAccountId = "" } = {}) => {
  let nextTicket = 1
  const permissionByTicket = new Map()
  const toolMetaById = new Map()

  return {
    resolvePermissionRequest: (ticket) => permissionByTicket.get(ticket),
    push(msg) {
      const obj = asDesktopRec(msg)
      if (!obj) return []
      const nowMs = Date.now()
      const method = typeof obj.method === "string" ? obj.method : ""
      const params = asDesktopRec(obj.params) || {}

      if (method === "session/request_permission") {
        const ticket = nextTicket++
        const rpcId = typeof obj.id === "string" || typeof obj.id === "number" ? obj.id : ticket
        const tc = asDesktopRec(params.toolCall) || {}
        const toolCallId = typeof tc.toolCallId === "string" ? tc.toolCallId : ""
        const rawOpts = Array.isArray(params.options) ? params.options : []
        const options = rawOpts
          .map((o) => asDesktopRec(o))
          .filter(Boolean)
          .map((o) => ({
            optionId: typeof o.optionId === "string" ? o.optionId : "",
            kind: typeof o.kind === "string" ? o.kind : "",
            name: typeof o.name === "string" ? o.name : typeof o.optionId === "string" ? o.optionId : ""
          }))
          .filter((o) => o.optionId.length > 0)
        permissionByTicket.set(ticket, { rpcId, options })
        // Strict ACP purity: `interaction_*` question detection ONLY for `antigravity-acp`, NEVER generic `acp`!
        const isQuestion = harness === "antigravity-acp" && toolCallId.startsWith("interaction_")
        return [{
          kind: "approval",
          approvalStatus: "requested",
          ticket,
          question: isQuestion,
          text: typeof tc.title === "string" ? tc.title : "Permission requested",
          toolArgs: String(tc.rawInput?.command || tc.rawInput?.path || tc.title || ""),
          options: options.map((o) => o.optionId),
          createdAtMs: nowMs
        }]
      }

      if (method === "session/update") {
        const u = asDesktopRec(params.update) || params
        const kind = typeof u.sessionUpdate === "string" ? u.sessionUpdate : ""
        if (kind === "agent_thought_chunk") {
          const text = typeof asDesktopRec(u.content)?.text === "string" ? u.content.text : ""
          return text ? [{ kind: "thinking_delta", text, createdAtMs: nowMs }] : []
        }
        if (kind === "agent_message_chunk") {
          const text = typeof asDesktopRec(u.content)?.text === "string" ? u.content.text : ""
          return text ? [{ kind: "text_delta", text, createdAtMs: nowMs }] : []
        }
        if (kind === "tool_call") {
          const toolId = typeof u.toolCallId === "string" && u.toolCallId ? u.toolCallId : `acp-tool-${nextTicket++}`
          const toolName = u.kind === "read" ? "Read" : u.kind === "edit" ? "Edit" : "Bash"
          const toolArgs = String(u.rawInput?.command || u.rawInput?.path || u.title || "")
          toolMetaById.set(toolId, { toolName, toolArgs })
          return [{ kind: "tool_call", toolId, toolName, toolArgs, createdAtMs: nowMs }]
        }
        if (
          kind === "tool_call_update" &&
          (u.status === "completed" || u.status === "failed" || u.status === "cancelled")
        ) {
          const toolId = typeof u.toolCallId === "string" ? u.toolCallId : "acp-tool"
          const meta = toolMetaById.get(toolId) || { toolName: "Bash", toolArgs: "" }
          return [{
            kind: "tool_result",
            toolId,
            toolName: meta.toolName,
            toolArgs: meta.toolArgs,
            text: typeof u.rawOutput === "string" ? u.rawOutput : JSON.stringify(u.rawOutput ?? ""),
            failed: u.status !== "completed",
            createdAtMs: nowMs
          }]
        }
        return []
      }

      const rpcErr = asDesktopRec(obj.error)
      if (rpcErr) {
        const limit = classifyDesktopUsageLimit({
          provider: harness === "acp" ? "unknown" : provider,
          providerAccountId,
          body: rpcErr,
          text: typeof rpcErr.message === "string" ? rpcErr.message : "",
          nowMs
        })
        if (limit) {
          return [{
            kind: "failed",
            text: limit.message,
            failed: true,
            stopReason: "usage_limit",
            ...(limit.resetAtMs !== undefined ? { resetAtMs: limit.resetAtMs } : {}),
            usageLimit: limit,
            createdAtMs: nowMs
          }]
        }
        return [{
          kind: "failed",
          text: redactDesktopSecrets(String(rpcErr.message || "ACP error")),
          failed: true,
          stopReason: "failed",
          createdAtMs: nowMs
        }]
      }

      const resObj = asDesktopRec(obj.result)
      if (resObj && typeof resObj.stopReason === "string") {
        const sr = resObj.stopReason
        if (sr === "cancelled") return [{ kind: "cancelled", text: "", stopReason: sr, createdAtMs: nowMs }]
        if (sr === "refusal") return [{ kind: "failed", text: "Refused", failed: true, stopReason: sr, createdAtMs: nowMs }]
        return [{ kind: "completed", text: "", stopReason: sr, createdAtMs: nowMs }]
      }
      return []
    }
  }
}

const DESKTOP_STRIPPED_UPSTREAM_HEADERS = new Set([
  "authorization",
  "x-api-key",
  "x-goog-api-key",
  "x-oa-session-secret",
  "x-oa-provider-token-secret",
  "x-oa-gateway-secret",
  "x-oa-mcp-secret",
  "cookie",
  "host",
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailers",
  "transfer-encoding",
  "upgrade",
  "content-length"
])

const DESKTOP_MAX_TOKEN_BROKER_JOBS = 16
const DESKTOP_DEFAULT_UPSTREAM_TIMEOUT_MS = 30_000

const fetchWithDesktopTimeout = async (fetchImpl, targetUrl, init, timeoutMs = DESKTOP_DEFAULT_UPSTREAM_TIMEOUT_MS) => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  if (typeof timer.unref === "function") timer.unref()
  try {
    return await fetchImpl(targetUrl, {
      ...init,
      redirect: "error",
      signal: controller.signal
    })
  } finally {
    clearTimeout(timer)
  }
}

const pipeDesktopWebStreamToNodeResponse = async (stream, res) => {
  if (!stream) {
    if (!res.writableEnded && !res.destroyed) res.end()
    return
  }
  const reader = stream.getReader()
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (res.writableEnded || res.destroyed) {
        await reader.cancel().catch(() => undefined)
        break
      }
      res.write(value)
    }
  } finally {
    reader.releaseLock()
    if (!res.writableEnded && !res.destroyed) res.end()
  }
}

const buildDesktopUpstreamHeaders = (req, provider, cred, forceJsonContentType) => {
  const headers = {}
  for (const [k, v] of Object.entries(req.headers || {})) {
    const lower = k.toLowerCase()
    if (DESKTOP_STRIPPED_UPSTREAM_HEADERS.has(lower)) continue
    if (typeof v === "string") headers[lower] = v
    else if (Array.isArray(v) && typeof v[0] === "string") headers[lower] = v[0]
  }
  if (forceJsonContentType) headers["content-type"] = "application/json"

  if (provider === "anthropic") {
    if (cred?.kind === "vertex_adc" || (cred?.kind === "bedrock" && !cred?.baseUrl)) {
      delete headers["anthropic-version"]
    } else if (!headers["anthropic-version"]) {
      headers["anthropic-version"] = "2023-06-01"
    }
    if (cred?.kind === "api_key" || (!cred?.kind && cred?.apiKey)) {
      headers["x-api-key"] = cred.apiKey
    } else if (cred?.kind === "setup_token" && cred?.accessToken) {
      headers.authorization = `Bearer ${cred.accessToken}`
    } else if (cred?.kind === "bedrock" && cred?.bedrockApiKey) {
      headers.authorization = `Bearer ${cred.bedrockApiKey}`
    } else if (cred?.kind === "vertex_adc" && cred?.accessToken) {
      headers.authorization = `Bearer ${cred.accessToken}`
    } else if (cred?.accessToken) {
      headers.authorization = `Bearer ${cred.accessToken}`
    }
  } else if (provider === "openai") {
    if (cred?.kind === "api_key" || (!cred?.kind && cred?.apiKey)) {
      headers.authorization = `Bearer ${cred.apiKey}`
      if (cred.organizationId) headers["openai-organization"] = cred.organizationId
    } else if (cred?.accessToken) {
      headers.authorization = `Bearer ${cred.accessToken}`
    }
  } else if (provider === "google") {
    if (cred?.kind === "api_key" || (!cred?.kind && cred?.apiKey)) {
      headers["x-goog-api-key"] = cred.apiKey
    } else if (cred?.accessToken) {
      headers.authorization = `Bearer ${cred.accessToken}`
    }
  }
  return headers
}

/**
 * On-demand strictly loopback-only (`127.0.0.1:0`, zero externally exposed ports)
 * local provider proxy, short-lived token broker, and `/local/gateway` MCP bridge
 * for local workstation multi-provider turns (#28).
 */
export const createDesktopLoopbackProviderServer = async ({
  origin = "",
  token = "",
  cookie = "",
  fetchImpl = fetch,
  resolveCredential = undefined,
  defaultUpstreamOrigins = undefined,
  upstreamTimeoutMs = DESKTOP_DEFAULT_UPSTREAM_TIMEOUT_MS,
  onUsageLimit = undefined
} = {}) => {
  const providerProxySecret = `oa_lbp_${randomBytes(24).toString("hex")}`
  const providerTokenSecret = `oa_ptk_${randomBytes(24).toString("hex")}`
  const gatewaySecret = `oa_gtw_${randomBytes(24).toString("hex")}`
  const credCache = new Map()
  let inflightTokenBrokerJobs = 0
  let bindEpoch = 0

  const readJsonBody = (req, limitBytes) =>
    new Promise((resolve, reject) => {
      const chunks = []
      let total = 0
      req.on("data", (c) => {
        const buf = Buffer.isBuffer(c) ? c : Buffer.from(c)
        total += buf.length
        if (total > limitBytes) {
          req.pause()
          reject(Object.assign(new Error("Body too large"), { status: 413 }))
          return
        }
        chunks.push(buf)
      })
      req.on("end", () => resolve(Buffer.concat(chunks)))
      req.on("error", reject)
    })

  const sendJsonRes = (res, status, body) => {
    if (res.headersSent || res.writableEnded) {
      if (!res.writableEnded && !res.destroyed) res.end()
      return
    }
    const payload = JSON.stringify(body)
    res.writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "content-length": String(Buffer.byteLength(payload))
    })
    res.end(payload)
  }

  const parseDesktopJsonObjectOr400 = (raw) => {
    let parsed
    try {
      parsed = JSON.parse(raw.toString("utf8") || "{}")
    } catch {
      throw Object.assign(new Error("Request body must be valid JSON."), { status: 400 })
    }
    const rec = asDesktopRec(parsed)
    if (!rec) throw Object.assign(new Error("Request body must be a JSON object."), { status: 400 })
    return rec
  }

  const parseDesktopUpstreamJsonObjectOr502 = (rawText) => {
    let parsed
    try {
      parsed = JSON.parse(rawText)
    } catch {
      throw Object.assign(new Error("Upstream provider returned malformed JSON."), { status: 502 })
    }
    const rec = asDesktopRec(parsed)
    if (!rec) {
      throw Object.assign(new Error("Upstream provider returned non-object JSON."), { status: 502 })
    }
    return rec
  }

  let activeProviderAccountId = ""
  let activeProvider = "openagents"

  const fetchExecutionLease = async (forceRefresh = false) => {
    const boundId = activeProviderAccountId
    const epoch = bindEpoch
    const cached = credCache.get(boundId)
    if (!forceRefresh && cached && cached.expiresAtMs > Date.now()) {
      return cached
    }
    if (typeof resolveCredential === "function") {
      const fresh = await resolveCredential({
        providerAccountId: boundId,
        provider: activeProvider,
        forceRefresh
      })
      const entry = {
        ...fresh,
        expiresAtMs: fresh.expiresAtMs || Date.now() + 5 * 60_000
      }
      if (activeProviderAccountId === boundId && bindEpoch === epoch) {
        credCache.set(boundId, entry)
      }
      return entry
    }
    if (!origin || !boundId) {
      throw new Error("No control-plane origin configured for provider execution lease.")
    }
    const authHeaders = token
      ? { authorization: `Bearer ${token}` }
      : cookie
        ? { cookie }
        : {}
    const res = await fetchWithDesktopTimeout(
      fetchImpl,
      `${origin.replace(/\/+$/, "")}/api/provider-accounts/${encodeURIComponent(boundId)}/execution-lease`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...authHeaders
        },
        body: JSON.stringify({ target: "local", forceRefresh })
      },
      upstreamTimeoutMs
    )
    const text = await res.text()
    if (!res.ok) {
      throw new Error(
        redactDesktopSecrets(`Execution lease failed (HTTP ${res.status}): ${text.slice(0, 200)}`)
      )
    }
    const parsed = JSON.parse(text)
    const entry = {
      provider: parsed.provider || activeProvider,
      credential: parsed.credential,
      token: parsed.token,
      expiresAtMs: parsed.expiresAtMs || Date.now() + 5 * 60_000
    }
    if (activeProviderAccountId === boundId && bindEpoch === epoch) {
      credCache.set(boundId, entry)
    }
    return entry
  }

  const handleDesktopLoopbackRequest = async (req, res) => {
    if (!isDesktopLoopbackAddr(req.socket.remoteAddress)) {
      sendJsonRes(res, 403, { error: "Loopback access only" })
      return
    }

    const rawUrlPath = String(req.url || "/").split(/[?#]/, 1)[0] || ""
    if (rawUrlPath.startsWith("/local/") && !isSafeDesktopRawProxyPath(req.url)) {
      sendJsonRes(res, 400, { error: "Invalid upstream provider path" })
      return
    }

    let url
    try {
      url = new URL(req.url || "/", "http://127.0.0.1")
    } catch {
      sendJsonRes(res, 400, { error: "Invalid request URL" })
      return
    }
    if (url.pathname.startsWith("/local/") && !isSafeDesktopRawProxyPath(req.url)) {
      sendJsonRes(res, 400, { error: "Invalid upstream provider path" })
      return
    }

    if (url.pathname === "/local/provider-token") {
      if (req.method !== "POST") {
        sendJsonRes(res, 405, { error: "Method not allowed; use POST" })
        return
      }
      const supplied = String(
        req.headers["x-oa-provider-token-secret"] ||
          req.headers["x-oa-session-secret"] ||
          (String(req.headers.authorization || "").toLowerCase().startsWith("bearer ")
            ? String(req.headers.authorization).slice(7)
            : "")
      ).trim()
      if (
        safeEqualDesktopSecret(supplied, providerProxySecret) ||
        safeEqualDesktopSecret(supplied, gatewaySecret) ||
        !safeEqualDesktopSecret(supplied, providerTokenSecret)
      ) {
        sendJsonRes(res, 401, { error: "Invalid provider token secret" })
        return
      }
      if (inflightTokenBrokerJobs >= DESKTOP_MAX_TOKEN_BROKER_JOBS) {
        sendJsonRes(res, 429, { error: "Token broker concurrency limit exceeded" })
        return
      }
      inflightTokenBrokerJobs += 1
      try {
        const raw = await readJsonBody(req, 4096)
        const body = raw.length > 0 ? parseDesktopJsonObjectOr400(raw) : {}
        const leased = await fetchExecutionLease(body.forceRefresh === true)
        const cred = leased.credential || {}
        let accessToken = ""
        if (cred.kind === "oauth_subscription" && cred.accessToken) {
          accessToken = cred.accessToken
        } else if (cred.kind === "setup_token" && cred.accessToken) {
          accessToken = cred.accessToken
        } else if (cred.kind === "vertex_adc" && cred.accessToken) {
          accessToken = cred.accessToken
        } else if (!cred.kind && typeof leased.token === "string" && leased.token) {
          accessToken = leased.token
        } else {
          sendJsonRes(res, 400, {
            error: `Credential kind "${cred.kind || "unknown"}" does not support short-lived access-token brokering.`
          })
          return
        }
        sendJsonRes(res, 200, {
          token: accessToken,
          tokenType: "Bearer",
          ...(leased.expiresAtMs ? { expiresAtMs: leased.expiresAtMs } : {}),
          provider: leased.provider
        })
      } catch (err) {
        if (res.headersSent || res.writableEnded) {
          if (!res.writableEnded && !res.destroyed) res.end()
          return
        }
        sendJsonRes(res, typeof err?.status === "number" ? err.status : 502, {
          error: redactDesktopSecrets(err instanceof Error ? err.message : String(err))
        })
      } finally {
        inflightTokenBrokerJobs = Math.max(0, inflightTokenBrokerJobs - 1)
      }
      return
    }

    const gwRestMatch = /^\/local\/gateway\/(skills|search|describe|call|execute|resource)$/.exec(url.pathname)
    if (url.pathname === "/local/gateway" || gwRestMatch) {
      if (req.method !== "POST") {
        sendJsonRes(res, 405, { error: "Method not allowed; use POST" })
        return
      }
      const rawAuth = String(req.headers.authorization || "").trim()
      const bearerSec = rawAuth.toLowerCase().startsWith("bearer ") ? rawAuth.slice(7).trim() : ""
      const supplied = String(
        req.headers["x-oa-session-secret"] ||
          req.headers["x-oa-gateway-secret"] ||
          req.headers["x-oa-mcp-secret"] ||
          bearerSec
      ).trim()
      if (
        safeEqualDesktopSecret(supplied, providerProxySecret) ||
        safeEqualDesktopSecret(supplied, providerTokenSecret) ||
        !safeEqualDesktopSecret(supplied, gatewaySecret)
      ) {
        sendJsonRes(res, 401, { error: "Invalid gateway secret" })
        return
      }
      if (!origin) {
        sendJsonRes(res, 503, {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32000, message: "No control-plane origin configured for /local/gateway" }
        })
        return
      }
      try {
        const raw = await readJsonBody(req, 4 * 1024 * 1024)
        const targetUrl = gwRestMatch
          ? `${origin.replace(/\/+$/, "")}/api/mcp/gateway/${gwRestMatch[1]}`
          : `${origin.replace(/\/+$/, "")}/mcp/gateway`
        const upHeaders = {
          "content-type": String(req.headers["content-type"] || "application/json"),
          accept: String(req.headers.accept || "application/json, text/event-stream"),
          ...(token ? { authorization: `Bearer ${token}` } : cookie ? { cookie } : {})
        }
        for (const h of ["mcp-protocol-version", "mcp-session-id", "mcp-method", "mcp-name"]) {
          if (typeof req.headers[h] === "string" && req.headers[h].trim()) {
            upHeaders[h] = req.headers[h].trim()
          }
        }
        const upRes = await fetchWithDesktopTimeout(
          fetchImpl,
          targetUrl,
          {
            method: "POST",
            headers: upHeaders,
            body: raw.length > 0 ? raw : undefined
          },
          upstreamTimeoutMs
        )
        if (!upRes.ok) {
          const errText = await upRes.text().catch(() => "")
          sendJsonRes(res, upRes.status >= 400 && upRes.status < 600 ? upRes.status : 502, {
            error: redactDesktopSecrets(errText.trim() || `Gateway failed with HTTP ${upRes.status}`).slice(0, 2048)
          })
          return
        }
        const resHeaders = {
          "content-type": upRes.headers.get("content-type") || "application/json; charset=utf-8",
          "cache-control": "no-store"
        }
        const mcpSid = upRes.headers.get("mcp-session-id")
        if (mcpSid) resHeaders["mcp-session-id"] = mcpSid
        const mcpVer = upRes.headers.get("mcp-protocol-version")
        if (mcpVer) resHeaders["mcp-protocol-version"] = mcpVer
        res.writeHead(upRes.status, resHeaders)
        if (upRes.body) {
          await pipeDesktopWebStreamToNodeResponse(upRes.body, res)
        } else {
          res.end(await upRes.text().catch(() => ""))
        }
      } catch (err) {
        if (res.headersSent || res.writableEnded) {
          if (!res.writableEnded && !res.destroyed) res.end()
          return
        }
        sendJsonRes(res, typeof err?.status === "number" ? err.status : 502, {
          error: redactDesktopSecrets(err instanceof Error ? err.message : String(err))
        })
      }
      return
    }

    const pMatch = /^\/local\/providers\/(anthropic|openai|google)(\/.*)?$/.exec(url.pathname)
    if (pMatch) {
      const provider = pMatch[1]
      const subpath = pMatch[2] || "/"
      if (!isSafeDesktopRawProxyPath(req.url) || !isSafeDesktopSubpath(subpath)) {
        sendJsonRes(res, 400, { error: "Invalid upstream provider path" })
        return
      }
      const supplied = String(
        req.headers["x-oa-session-secret"] ||
          req.headers["x-api-key"] ||
          req.headers["x-goog-api-key"] ||
          (String(req.headers.authorization || "").toLowerCase().startsWith("bearer ")
            ? String(req.headers.authorization).slice(7)
            : "")
      ).trim()
      if (!safeEqualDesktopSecret(supplied, providerProxySecret)) {
        sendJsonRes(res, 401, { error: "Invalid provider proxy secret" })
        return
      }
      if (activeProvider !== "openagents" && activeProvider !== provider) {
        sendJsonRes(res, 403, {
          error: `Session is bound to provider "${activeProvider}" and cannot proxy "${provider}".`
        })
        return
      }

      let rawBody = Buffer.alloc(0)
      if (req.method !== "GET" && req.method !== "HEAD") {
        try {
          rawBody = await readJsonBody(req, 16 * 1024 * 1024)
        } catch (err) {
          sendJsonRes(res, err?.status || 400, {
            error: redactDesktopSecrets(err instanceof Error ? err.message : "Failed to read body")
          })
          return
        }
      }

      const executeUpstream = async (forceRefresh) => {
        const leased = await fetchExecutionLease(forceRefresh)
        if (leased.provider && leased.provider !== "openagents" && leased.provider !== provider) {
          throw Object.assign(
            new Error(`Account is bound to provider "${leased.provider}" and cannot proxy "${provider}".`),
            { status: 403 }
          )
        }
        const cred = leased.credential || {}
        if (cred.kind === "bedrock" && !cred.bedrockApiKey) {
          throw Object.assign(
            new Error(
              "Amazon Bedrock IAM SigV4 signing is not supported by the loopback proxy; provide a Bedrock API key."
            ),
            { status: 501 }
          )
        }
        const originRes = resolveDesktopUpstreamOrigin(provider, cred, defaultUpstreamOrigins)
        if (!originRes.ok) {
          throw Object.assign(new Error(originRes.message), { status: 400 })
        }
        const targetOrigin = originRes.origin
        const requireDesktopSafeModelId = (rawModel) => {
          const check = validateDesktopUpstreamModelId(rawModel)
          if (!check.ok) {
            throw Object.assign(new Error(check.message), { status: 400 })
          }
          return check.value
        }
        const isChatCompletions =
          req.method === "POST" &&
          (subpath === "/chat/completions" || subpath === "/v1/chat/completions")

        if (isChatCompletions && provider === "anthropic") {
          const parsed = parseDesktopJsonObjectOr400(rawBody)
          const wantsStream = parsed.stream !== false
          const anthReq = desktopOpenAiToAnthropicRequest(parsed)
          const model = typeof anthReq.model === "string" ? anthReq.model : "claude"
          const headers = buildDesktopUpstreamHeaders(req, "anthropic", cred, true)
          let targetUrl
          let bodyPayload
          if (cred.kind === "vertex_adc") {
            const safeModel = requireDesktopSafeModelId(model)
            const vBody = { ...anthReq, anthropic_version: "vertex-2023-10-16" }
            delete vBody.model
            const loc = String(cred.gcpLocation || "us-central1").trim() || "us-central1"
            targetUrl = joinDesktopBaseAndPath(
              targetOrigin,
              `/v1/projects/${encodeURIComponent(String(cred.gcpProject || "").trim())}/locations/${encodeURIComponent(loc)}/publishers/anthropic/models/${encodeURIComponent(safeModel)}:${wantsStream ? "streamRawPredict" : "rawPredict"}`
            )
            headers.accept = wantsStream ? "text/event-stream" : "application/json"
            bodyPayload = vBody
          } else if (cred.kind === "bedrock" && !cred.baseUrl) {
            const safeModel = requireDesktopSafeModelId(model)
            const bBody = { ...anthReq, anthropic_version: "bedrock-2023-05-31" }
            delete bBody.model
            delete bBody.stream
            targetUrl = joinDesktopBaseAndPath(targetOrigin, `/model/${encodeURIComponent(safeModel)}/invoke`)
            headers.accept = "application/json"
            bodyPayload = bBody
          } else {
            targetUrl = joinDesktopBaseAndPath(targetOrigin, "/v1/messages")
            headers.accept = wantsStream ? "text/event-stream" : "application/json"
            bodyPayload = anthReq
          }
          const upRes = await fetchWithDesktopTimeout(
            fetchImpl,
            targetUrl,
            { method: "POST", headers, body: JSON.stringify(bodyPayload) },
            upstreamTimeoutMs
          )
          return { upRes, cred, mode: wantsStream ? "anthropic_chat_translate" : "anthropic_chat_json", model }
        }

        if (isChatCompletions && provider === "openai") {
          const parsed = parseDesktopJsonObjectOr400(rawBody)
          const normalized = normalizeDesktopOpenAiChatRequest(parsed)
          const model = typeof normalized.model === "string" ? normalized.model : "gpt-5"
          const targetUrl = joinDesktopBaseAndPath(targetOrigin, "/v1/chat/completions")
          const headers = buildDesktopUpstreamHeaders(req, "openai", cred, true)
          const upRes = await fetchWithDesktopTimeout(
            fetchImpl,
            targetUrl,
            { method: "POST", headers, body: JSON.stringify(normalized) },
            upstreamTimeoutMs
          )
          return { upRes, cred, mode: "passthrough", model }
        }

        if (isChatCompletions && provider === "google") {
          const parsed = parseDesktopJsonObjectOr400(rawBody)
          const wantsStream = parsed.stream !== false
          const { model, payload } = desktopOpenAiToGeminiRequest(parsed)
          const safeModel = requireDesktopSafeModelId(model)
          const loc = cred.kind === "vertex_adc" ? String(cred.gcpLocation || "us-central1").trim() || "us-central1" : ""
          const geminiPath =
            cred.kind === "vertex_adc"
              ? `/v1/projects/${encodeURIComponent(String(cred.gcpProject || "").trim())}/locations/${encodeURIComponent(loc)}/publishers/google/models/${encodeURIComponent(safeModel)}:${wantsStream ? "streamGenerateContent?alt=sse" : "generateContent"}`
              : `/v1beta/models/${encodeURIComponent(safeModel)}:${wantsStream ? "streamGenerateContent?alt=sse" : "generateContent"}`
          const targetUrl = joinDesktopBaseAndPath(targetOrigin, geminiPath)
          const headers = buildDesktopUpstreamHeaders(req, "google", cred, true)
          headers.accept = wantsStream ? "text/event-stream" : "application/json"
          const upRes = await fetchWithDesktopTimeout(
            fetchImpl,
            targetUrl,
            { method: "POST", headers, body: JSON.stringify(payload) },
            upstreamTimeoutMs
          )
          return { upRes, cred, mode: wantsStream ? "google_chat_translate" : "google_chat_json", model: safeModel }
        }

        const normalizedPath = normalizeDesktopPassthroughPath(provider, subpath)
        if (!normalizedPath) {
          throw Object.assign(
            new Error(`Unsupported proxy path "${subpath}" for provider "${provider}".`),
            { status: 404 }
          )
        }

        if (
          provider === "anthropic" &&
          req.method === "POST" &&
          normalizedPath === "/v1/messages" &&
          cred.kind === "vertex_adc"
        ) {
          const parsed = parseDesktopJsonObjectOr400(rawBody)
          const model = requireDesktopSafeModelId(
            stripDesktopModelPrefix(typeof parsed.model === "string" ? parsed.model : "") ||
              "claude-sonnet-4-6"
          )
          const wantsStream = parsed.stream === true
          const vBody = { ...parsed, anthropic_version: "vertex-2023-10-16" }
          delete vBody.model
          const loc = String(cred.gcpLocation || "us-central1").trim() || "us-central1"
          const headers = buildDesktopUpstreamHeaders(req, "anthropic", cred, true)
          const upRes = await fetchWithDesktopTimeout(
            fetchImpl,
            joinDesktopBaseAndPath(
              targetOrigin,
              `/v1/projects/${encodeURIComponent(String(cred.gcpProject || "").trim())}/locations/${encodeURIComponent(loc)}/publishers/anthropic/models/${encodeURIComponent(model)}:${wantsStream ? "streamRawPredict" : "rawPredict"}`
            ),
            { method: "POST", headers, body: JSON.stringify(vBody) },
            upstreamTimeoutMs
          )
          return { upRes, cred, mode: "passthrough", model }
        }

        if (
          provider === "anthropic" &&
          req.method === "POST" &&
          normalizedPath === "/v1/messages" &&
          cred.kind === "bedrock" &&
          !cred.baseUrl
        ) {
          const parsed = parseDesktopJsonObjectOr400(rawBody)
          const model = requireDesktopSafeModelId(
            stripDesktopModelPrefix(typeof parsed.model === "string" ? parsed.model : "") ||
              "claude-sonnet-4-6"
          )
          const bBody = { ...parsed, anthropic_version: "bedrock-2023-05-31" }
          delete bBody.model
          delete bBody.stream
          const headers = buildDesktopUpstreamHeaders(req, "anthropic", cred, true)
          headers.accept = "application/json"
          const upRes = await fetchWithDesktopTimeout(
            fetchImpl,
            joinDesktopBaseAndPath(targetOrigin, `/model/${encodeURIComponent(model)}/invoke`),
            { method: "POST", headers, body: JSON.stringify(bBody) },
            upstreamTimeoutMs
          )
          return { upRes, cred, mode: "passthrough", model }
        }

        const safeSearch = sanitizeDesktopUpstreamSearch(url.search)
        const targetUrl = `${joinDesktopBaseAndPath(targetOrigin, normalizedPath)}${safeSearch}`
        const headers = buildDesktopUpstreamHeaders(req, provider, cred, false)
        const upRes = await fetchWithDesktopTimeout(
          fetchImpl,
          targetUrl,
          {
            method: req.method || "POST",
            headers,
            ...(req.method !== "GET" && req.method !== "HEAD" && rawBody.length > 0 ? { body: rawBody } : {})
          },
          upstreamTimeoutMs
        )
        return { upRes, cred, mode: "passthrough", model: "" }
      }

      try {
        let attempt = await executeUpstream(false)
        if (
          attempt.upRes.status === 401 &&
          (attempt.cred.kind === "oauth_subscription" || attempt.cred.kind === "vertex_adc")
        ) {
          await attempt.upRes.body?.cancel().catch(() => undefined)
          attempt = await executeUpstream(true)
        }
        const { upRes, mode, model } = attempt
        if (!upRes.ok) {
          const rawErr = await upRes.text().catch(() => "")
          const limit = classifyDesktopUsageLimit({
            provider,
            providerAccountId: activeProviderAccountId,
            status: upRes.status,
            headers: upRes.headers,
            body: rawErr,
            text: rawErr
          })
          if (limit) {
            try {
              await onUsageLimit?.(limit)
            } catch {
              // non-fatal callback error
            }
            const msgWithReset =
              limit.resetAtMs !== undefined && !limit.message.includes("reset_at_ms=")
                ? `${limit.message} (reset_at_ms=${limit.resetAtMs})`
                : limit.message
            sendJsonRes(res, 429, {
              error: {
                type: "rate_limit_error",
                code: "usage_limit",
                message: redactDesktopSecrets(msgWithReset),
                ...(limit.resetAtMs !== undefined ? { reset_at_ms: limit.resetAtMs } : {}),
                usage_limit: limit
              },
              ...(limit.resetAtMs !== undefined ? { reset_at_ms: limit.resetAtMs } : {}),
              usage_limit: limit
            })
            return
          }
          sendJsonRes(res, upRes.status >= 400 && upRes.status < 600 ? upRes.status : 502, {
            error: {
              message: redactDesktopSecrets(
                rawErr.trim() || `Upstream ${provider} request failed with HTTP ${upRes.status}`
              ).slice(0, 2048),
              status: upRes.status
            }
          })
          return
        }

        if (mode === "anthropic_chat_json") {
          const rawText = await upRes.text()
          const json = parseDesktopUpstreamJsonObjectOr502(rawText)
          sendJsonRes(res, 200, desktopAnthropicJsonToOpenAiJson(json, model))
          return
        }
        if (mode === "anthropic_chat_translate") {
          const upCt = (upRes.headers.get("content-type") || "").toLowerCase()
          if (upCt.includes("application/json")) {
            const rawText = await upRes.text()
            const json = parseDesktopUpstreamJsonObjectOr502(rawText)
            const sseStream = desktopAnthropicJsonToOpenAiSse(json, model)
            res.writeHead(200, {
              "content-type": "text/event-stream; charset=utf-8",
              "cache-control": "no-store",
              connection: "keep-alive"
            })
            await pipeDesktopWebStreamToNodeResponse(sseStream, res)
            return
          }
          res.writeHead(200, {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-store",
            connection: "keep-alive"
          })
          await pipeDesktopWebStreamToNodeResponse(
            upRes.body ? desktopAnthropicSseToOpenAiSse(upRes.body, model) : null,
            res
          )
          return
        }
        if (mode === "google_chat_json") {
          const rawText = await upRes.text()
          const json = parseDesktopUpstreamJsonObjectOr502(rawText)
          sendJsonRes(res, 200, desktopGeminiJsonToOpenAiJson(json, model))
          return
        }
        if (mode === "google_chat_translate") {
          res.writeHead(200, {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-store",
            connection: "keep-alive"
          })
          await pipeDesktopWebStreamToNodeResponse(
            upRes.body ? desktopGeminiSseToOpenAiSse(upRes.body, model) : null,
            res
          )
          return
        }

        res.writeHead(upRes.status, {
          "content-type": upRes.headers.get("content-type") || "application/json",
          "cache-control": "no-store"
        })
        if (upRes.body) {
          await pipeDesktopWebStreamToNodeResponse(upRes.body, res)
        } else {
          res.end(await upRes.text().catch(() => ""))
        }
      } catch (err) {
        if (res.headersSent || res.writableEnded) {
          if (!res.writableEnded && !res.destroyed) res.end()
          return
        }
        sendJsonRes(res, typeof err?.status === "number" ? err.status : 502, {
          error: { message: redactDesktopSecrets(err instanceof Error ? err.message : String(err)) }
        })
      }
      return
    }

    sendJsonRes(res, 404, { error: "Not found" })
  }

  const server = http.createServer((req, res) => {
    void handleDesktopLoopbackRequest(req, res).catch((err) => {
      if (res.headersSent || res.writableEnded) {
        if (!res.writableEnded && !res.destroyed) {
          try {
            res.end()
          } catch {
            res.destroy()
          }
        }
        return
      }
      sendJsonRes(res, typeof err?.status === "number" ? err.status : 500, {
        error: redactDesktopSecrets(err instanceof Error ? err.message : String(err))
      })
    })
  })

  await new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => resolve())
  })
  const addr = server.address()
  const port = typeof addr === "object" && addr ? addr.port : 0
  if (port > 0) activeDesktopBridgePorts.add(port)
  const baseUrl = `http://127.0.0.1:${port}`

  return {
    baseUrl,
    port,
    providerProxySecret,
    providerTokenSecret,
    gatewaySecret,
    bindAccount(providerAccountId, provider) {
      bindEpoch += 1
      activeProviderAccountId = String(providerAccountId || "")
      activeProvider = String(provider || "openagents")
      credCache.clear()
    },
    async close() {
      bindEpoch += 1
      credCache.clear()
      if (port > 0) activeDesktopBridgePorts.delete(port)
      await new Promise((resolve) => server.close(() => resolve()))
    }
  }
}

// ---- Standalone Native Harness Protocol Helpers for Local Workstation Execution ----

const buildDesktopProjectInstructions = (payload) => {
  const sections = []
  const pinned = typeof payload?.pinnedContext === "string"
    ? payload.pinnedContext.trim()
    : typeof payload?.pinned === "string"
      ? payload.pinned.trim()
      : ""
  if (pinned) sections.push(pinned)
  const mem = typeof payload?.memoryDoc === "string" ? payload.memoryDoc.trim() : ""
  if (mem) sections.push(`## Project Memory (MEMORY.md)\n${mem}`)
  const recall = Array.isArray(payload?.recall) ? payload.recall.slice(-4) : []
  if (recall.length > 0) {
    const lines = ["## Recent Context"]
    for (const pair of recall) {
      if (pair?.task) lines.push(`User: ${String(pair.task).trim()}`)
      if (pair?.reply) lines.push(`Assistant: ${String(pair.reply).trim()}`)
    }
    sections.push(lines.join("\n"))
  }
  return sections.join("\n\n").trim()
}

const splitDesktopCodexAdditionalContext = (text, maxEntryBytes = 4000) => {
  const trimmed = String(text || "").trim()
  if (!trimmed) return {}
  const cap = Math.max(256, Math.min(4000, Math.floor(maxEntryBytes)))
  const out = {}
  let chunkIndex = 1
  let current = ""
  let currentBytes = 0
  for (const ch of trimmed) {
    const chBytes = Buffer.byteLength(ch, "utf8")
    if (currentBytes + chBytes > cap && current.length > 0) {
      out[`oa_context_${String(chunkIndex).padStart(2, "0")}`] = { kind: "application", value: current }
      chunkIndex += 1
      current = ch
      currentBytes = chBytes
    } else {
      current += ch
      currentBytes += chBytes
    }
  }
  if (current.length > 0) {
    out[`oa_context_${String(chunkIndex).padStart(2, "0")}`] = { kind: "application", value: current }
  }
  return out
}

const buildDesktopHarnessMcpGatewayConfig = ({ gatewayUrl, sessionSecret }) => ({
  claudeMcpConfig: {
    mcpServers: {
      "openagents-gateway": {
        type: "http",
        url: gatewayUrl,
        headers: { "x-oa-session-secret": sessionSecret }
      }
    }
  },
  codexMcpServers: {
    "openagents-gateway": {
      url: gatewayUrl,
      http_headers: { "x-oa-session-secret": sessionSecret }
    }
  },
  acpMcpServers: [
    {
      name: "openagents-gateway",
      type: "http",
      url: gatewayUrl,
      headers: [{ name: "x-oa-session-secret", value: sessionSecret }]
    }
  ]
})

const resolveDesktopClaudePermissionArgs = (mode, gated) => {
  const m = String(mode || "").trim().toLowerCase()
  if (!gated && m === "bypass") return ["--permission-mode", "bypassPermissions"]
  if (m === "plan") return ["--permission-mode", "plan"]
  if (m === "auto-accept-edits") return ["--permission-mode", "acceptEdits"]
  return ["--permission-mode", "default"]
}

const fetchDesktopShortLivedToken = async ({
  loopbackBaseUrl,
  providerTokenSecret,
  forceRefresh = false,
  fetchImpl = fetch
}) => {
  const res = await fetchWithDesktopTimeout(
    fetchImpl,
    `${loopbackBaseUrl.replace(/\/+$/, "")}/local/provider-token`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-oa-provider-token-secret": providerTokenSecret
      },
      body: JSON.stringify({ forceRefresh })
    },
    15_000
  )
  const text = await res.text()
  if (!res.ok) {
    throw new Error(
      redactDesktopSecrets(`Token broker failed (HTTP ${res.status}): ${text.slice(0, 200)}`)
    )
  }
  const parsed = JSON.parse(text)
  const tok = typeof parsed?.token === "string" ? parsed.token.trim() : ""
  if (!tok) throw new Error("Token broker returned empty short-lived token.")
  return {
    token: tok,
    expiresAtMs: typeof parsed?.expiresAtMs === "number" ? parsed.expiresAtMs : undefined
  }
}

const safeDesktopUnlink = (targetPath) => {
  if (!targetPath) return
  try {
    fs.rmSync(targetPath, { recursive: true, force: true })
  } catch {
    // ignore cleanup error
  }
}

const killDesktopChildGracefully = (child) => {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  try {
    child.kill("SIGINT")
  } catch {
    // ignore
  }
  const termTimer = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill("SIGTERM")
      } catch {
        // ignore
      }
    }
  }, 250)
  if (typeof termTimer.unref === "function") termTimer.unref()
  const killTimer = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill("SIGKILL")
      } catch {
        // ignore
      }
    }
  }, 1500)
  if (typeof killTimer.unref === "function") killTimer.unref()
  child.once("exit", () => {
    clearTimeout(termTimer)
    clearTimeout(killTimer)
  })
}

const createDesktopJsonRpcLineTransport = (child, onIncoming, timeoutMs = 30_000) => {
  let nextId = 1
  const pending = new Map()

  const writeJson = (payload) => {
    if (child.stdin.destroyed || !child.stdin.writable) return
    child.stdin.write(`${JSON.stringify(payload)}\n`, "utf8")
  }

  const processLine = (rawLine) => {
    const line = String(rawLine || "").trim()
    if (!line.startsWith("{")) return
    try {
      const parsed = JSON.parse(line)
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const hasMethod = typeof parsed.method === "string" && parsed.method.length > 0
        const id = parsed.id
        if (!hasMethod && typeof id === "number" && pending.has(id)) {
          const entry = pending.get(id)
          pending.delete(id)
          clearTimeout(entry.timer)
          entry.resolve(parsed)
        } else {
          onIncoming(parsed)
        }
      }
    } catch {
      // ignore non-json stdout noise
    }
  }

  let buf = ""
  const flushBuffer = () => {
    if (!buf) return
    const rem = buf
    buf = ""
    for (const part of rem.split("\n")) processLine(part)
  }

  child.stdout.setEncoding("utf8")
  child.stdout.on("data", (chunk) => {
    buf += chunk
    let nl = buf.indexOf("\n")
    while (nl !== -1) {
      const line = buf.slice(0, nl)
      buf = buf.slice(nl + 1)
      processLine(line)
      nl = buf.indexOf("\n")
    }
  })
  child.stdout.on("end", flushBuffer)

  const failAllPending = (reason) => {
    for (const [id, entry] of pending.entries()) {
      clearTimeout(entry.timer)
      pending.delete(id)
      entry.reject(new Error(reason))
    }
  }

  return {
    sendRequest: (method, params) =>
      new Promise((resolve, reject) => {
        if (child.killed || child.exitCode !== null || child.stdin.destroyed || !child.stdin.writable) {
          reject(new Error(`Cannot send JSON-RPC "${method}": process stdin is closed`))
          return
        }
        const id = nextId++
        const timer = setTimeout(() => {
          pending.delete(id)
          reject(new Error(`JSON-RPC "${method}" timed out after ${timeoutMs}ms`))
        }, timeoutMs)
        if (typeof timer.unref === "function") timer.unref()
        pending.set(id, { resolve, reject, timer })
        writeJson({
          jsonrpc: "2.0",
          id,
          method,
          ...(params !== undefined ? { params } : {})
        })
      }),
    sendNotification: (method, params) => {
      writeJson({
        jsonrpc: "2.0",
        method,
        ...(params !== undefined ? { params } : {})
      })
    },
    sendResponse: (id, result) => {
      writeJson({ jsonrpc: "2.0", id, result })
    },
    sendErrorResponse: (id, code, message) => {
      writeJson({ jsonrpc: "2.0", id, error: { code, message } })
    },
    flushBuffer,
    failAllPending
  }
}

// ---- Managed ACP Registry Distribution Installer & Multi-Instance Local ACP Probing (#44 / ACP-3) ----

const ACP_KNOWN_LOCAL_BINARIES = [
  { id: "hermes", name: "Hermes Agent", command: "hermes", defaultArgs: ["acp"] },
  { id: "openclaw", name: "OpenClaw", command: "openclaw", defaultArgs: ["acp"] },
  { id: "devin", name: "Devin", command: "devin", defaultArgs: ["acp"] },
  { id: "muse-code", name: "Muse Code", command: "muse", defaultArgs: ["acp"], defaultEnv: { MUSE_EXPERIMENTAL_ACP: "on" } },
  { id: "opencode", name: "OpenCode", command: "opencode", defaultArgs: ["acp"] },
  { id: "cursor", name: "Cursor", command: "cursor-agent", defaultArgs: ["acp"] },
  { id: "goose", name: "goose", command: "goose", defaultArgs: ["acp"] },
  { id: "kiro", name: "Kiro CLI", command: "kiro-cli", defaultArgs: ["acp"] },
  { id: "gemini", name: "Gemini CLI", command: "gemini", defaultArgs: ["--acp"] }
]

const DESKTOP_ACP_MAX_ARCHIVE_BYTES = 512 * 1024 * 1024
const DESKTOP_ACP_MAX_EXTRACTED_ENTRIES = 4096

export const detectDesktopAcpPlatformTarget = (
  platform = process.platform,
  arch = process.arch,
  musl = undefined
) => {
  const isArm = arch === "arm64" || arch === "aarch64"
  if (platform === "darwin") return isArm ? "darwin-aarch64" : "darwin-x86_64"
  if (platform === "win32") return isArm ? "windows-aarch64" : "windows-x86_64"
  let isMusl = musl
  if (isMusl === undefined && platform === "linux") {
    try {
      const report = process.report?.getReport?.()
      if (report && report.header) {
        isMusl = !report.header.glibcVersionRuntime
      }
    } catch {
      isMusl = false
    }
  }
  if (isArm) return isMusl ? "linux-aarch64-musl" : "linux-aarch64"
  return isMusl ? "linux-x86_64-musl" : "linux-x86_64"
}

export const verifyDesktopArchiveSha256 = (bytes, expectedSha256) => {
  const actual = createHash("sha256").update(bytes).digest("hex")
  const expected = String(expectedSha256 || "").trim().toLowerCase()
  const a = Buffer.from(actual, "utf8")
  const b = Buffer.from(expected, "utf8")
  const ok = a.length === 64 && b.length === 64 && timingSafeEqual(a, b)
  return { ok, actualSha256: actual, expectedSha256: expected }
}

const isSafeDesktopArchiveEntry = (rawEntry) => {
  if (!rawEntry || rawEntry.includes("\0")) return false
  const norm = String(rawEntry).replaceAll("\\", "/")
  if (norm.startsWith("/") || /^[a-zA-Z]:/.test(norm)) return false
  return norm.split("/").every((seg) => seg !== "..")
}

const resolveSafeDesktopExtractPath = (baseDir, relPath) => {
  const cleanRel = String(relPath || "").replaceAll("\\", "/").replace(/^\.\//, "")
  if (!isSafeDesktopArchiveEntry(cleanRel)) return null
  const baseResolved = path.resolve(baseDir)
  const targetResolved = path.resolve(baseResolved, cleanRel)
  if (targetResolved === baseResolved || !targetResolved.startsWith(`${baseResolved}${path.sep}`)) {
    return null
  }
  return targetResolved
}

const extractDesktopZipSafely = (zipBuf, destDir) => {
  const minEocd = 22
  const maxSearch = Math.min(zipBuf.length, 65_557)
  let eocdOffset = -1
  for (let i = zipBuf.length - minEocd; i >= zipBuf.length - maxSearch; i--) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i
      break
    }
  }
  if (eocdOffset < 0) {
    throw Object.assign(new Error("Invalid ZIP archive: missing EOCD signature."), { code: "extraction_failed" })
  }
  const totalEntries = zipBuf.readUInt16LE(eocdOffset + 10)
  const cdSize = zipBuf.readUInt32LE(eocdOffset + 12)
  const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16)
  if (totalEntries > DESKTOP_ACP_MAX_EXTRACTED_ENTRIES || cdOffset + cdSize > zipBuf.length) {
    throw Object.assign(new Error("Invalid or oversized ZIP central directory."), { code: "unsafe_archive_path" })
  }
  let offset = cdOffset
  for (let i = 0; i < totalEntries; i++) {
    if (offset + 46 > zipBuf.length || zipBuf.readUInt32LE(offset) !== 0x02014b50) {
      throw Object.assign(new Error("Invalid ZIP central directory entry."), { code: "extraction_failed" })
    }
    const method = zipBuf.readUInt16LE(offset + 10)
    const compSize = zipBuf.readUInt32LE(offset + 20)
    const nameLen = zipBuf.readUInt16LE(offset + 28)
    const extraLen = zipBuf.readUInt16LE(offset + 30)
    const commentLen = zipBuf.readUInt16LE(offset + 32)
    const extAttrs = zipBuf.readUInt32LE(offset + 38)
    const localOffset = zipBuf.readUInt32LE(offset + 42)
    const fileName = zipBuf.subarray(offset + 46, offset + 46 + nameLen).toString("utf8")
    offset += 46 + nameLen + extraLen + commentLen

    const unixMode = (extAttrs >>> 16) & 0xffff
    if ((unixMode & 0o170000) === 0o120000 || !isSafeDesktopArchiveEntry(fileName)) {
      throw Object.assign(new Error(`Unsafe ZIP archive entry blocked: ${fileName}`), { code: "unsafe_archive_path" })
    }
    const cleanName = fileName.replaceAll("\\", "/")
    if (cleanName.endsWith("/")) {
      const dirPath = resolveSafeDesktopExtractPath(destDir, cleanName.slice(0, -1))
      if (!dirPath) throw Object.assign(new Error(`ZIP directory escapes target: ${fileName}`), { code: "unsafe_archive_path" })
      fs.mkdirSync(dirPath, { recursive: true })
      continue
    }
    const targetPath = resolveSafeDesktopExtractPath(destDir, cleanName)
    if (!targetPath) {
      throw Object.assign(new Error(`ZIP file escapes target: ${fileName}`), { code: "unsafe_archive_path" })
    }
    if (localOffset + 30 > zipBuf.length || zipBuf.readUInt32LE(localOffset) !== 0x04034b50) {
      throw Object.assign(new Error("Invalid ZIP local header."), { code: "extraction_failed" })
    }
    const localNameLen = zipBuf.readUInt16LE(localOffset + 26)
    const localExtraLen = zipBuf.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + 30 + localNameLen + localExtraLen
    const slice = zipBuf.subarray(dataStart, dataStart + compSize)
    let outBytes
    if (method === 0) outBytes = slice
    else if (method === 8) outBytes = inflateRawSync(slice)
    else throw Object.assign(new Error(`Unsupported ZIP method ${method}.`), { code: "extraction_failed" })
    fs.mkdirSync(path.dirname(targetPath), { recursive: true })
    fs.writeFileSync(targetPath, outBytes)
    if (process.platform !== "win32" && unixMode !== 0) {
      const perms = unixMode & 0o777
      if (perms !== 0) {
        try { fs.chmodSync(targetPath, perms) } catch { /* ignore */ }
      }
    }
  }
}

const detectDesktopArchiveFormat = (archiveUrl) => {
  let pathname = String(archiveUrl || "")
  try { pathname = new URL(pathname).pathname } catch { /* ignore */ }
  const lower = pathname.toLowerCase()
  if (lower.endsWith(".tar.gz") || lower.endsWith(".tgz")) return "tar.gz"
  if (lower.endsWith(".tar.bz2") || lower.endsWith(".tbz2")) return "tar.bz2"
  if (lower.endsWith(".zip")) return "zip"
  return "raw"
}

/**
 * Strictly passive local ACP runtime CLI probe (NEVER spawns agent binaries or reads secrets).
 */
export const probeLocalAcpRuntimes = (probeOpts = {}) => {
  const env = probeOpts.env || process.env
  const homeDir = probeOpts.homeDir !== undefined ? String(probeOpts.homeDir) : os.homedir()
  const pathEnv = probeOpts.pathEnv !== undefined ? probeOpts.pathEnv : (env.PATH || "")
  const existsFn = probeOpts.existsSync || fs.existsSync
  const statFn = probeOpts.statSync || fs.statSync
  const accessFn = probeOpts.accessSync || fs.accessSync
  const dirs = String(pathEnv || "").split(path.delimiter).filter(Boolean)

  const findExecutable = (cmd) => {
    const candidates = [
      ...dirs.map((d) => path.join(d, cmd)),
      ...(homeDir ? [path.join(homeDir, ".local", "bin", cmd)] : []),
      `/opt/homebrew/bin/${cmd}`,
      `/usr/local/bin/${cmd}`
    ]
    for (const c of candidates) {
      try {
        if (!existsFn(c)) continue
        const st = statFn(c)
        if (st && typeof st.isFile === "function" && !st.isFile()) continue
        if (typeof accessFn === "function") accessFn(c, fs.constants.X_OK)
        return c
      } catch {
        // continue
      }
    }
    return null
  }

  const discovered = []
  for (const entry of ACP_KNOWN_LOCAL_BINARIES) {
    const foundPath = findExecutable(entry.command)
    if (foundPath) {
      discovered.push({
        id: entry.id,
        name: entry.name,
        command: entry.command,
        resolvedPath: foundPath,
        args: [...entry.defaultArgs],
        ...(entry.defaultEnv ? { env: { ...entry.defaultEnv } } : {}),
        installed: true
      })
    }
  }
  return {
    platform: detectDesktopAcpPlatformTarget(),
    runtimes: discovered
  }
}

/**
 * Managed ACP Registry distribution installer on the Desktop Host (#44 / ACP-3).
 * Supports `binary` (with mandatory SHA-256 verification + zip-slip/tar traversal protection),
 * `npx`, `uvx`, and `local` (`hermes acp -p <profile>`, `openclaw acp`, etc.).
 */
export const installDesktopAcpDistribution = async (
  spec,
  {
    installRoot = path.join(os.homedir(), ".openagents", "acp-runtimes"),
    fetchImpl = fetch,
    platform = detectDesktopAcpPlatformTarget()
  } = {}
) => {
  const kind = String(spec?.kind || spec?.distributionKind || "binary")
  const extraArgs = Array.isArray(spec?.args) ? spec.args.map(String) : []
  const env = spec?.env && typeof spec.env === "object" && !Array.isArray(spec.env)
    ? Object.fromEntries(Object.entries(spec.env).map(([k, v]) => [String(k), String(v)]))
    : {}

  if (kind === "npx") {
    const pkg = String(spec?.package || spec?.packageSpec || "").trim()
    if (!pkg) throw Object.assign(new Error("Missing npx package name."), { code: "invalid_request" })
    return {
      ok: true,
      distributionKind: "npx",
      command: "npx",
      args: ["-y", pkg, ...extraArgs],
      env,
      installedPath: null,
      verifiedSha256: null,
      fromCache: false
    }
  }

  if (kind === "uvx") {
    const pkg = String(spec?.package || spec?.packageSpec || "").trim()
    if (!pkg) throw Object.assign(new Error("Missing uvx package name."), { code: "invalid_request" })
    return {
      ok: true,
      distributionKind: "uvx",
      command: "uvx",
      args: [pkg, ...extraArgs],
      env,
      installedPath: null,
      verifiedSha256: null,
      fromCache: false
    }
  }

  if (kind === "local") {
    const cmd = String(spec?.command || "").trim()
    if (!cmd || cmd.includes("\0") || /[\r\n]/.test(cmd)) {
      throw Object.assign(new Error("Invalid local ACP command."), { code: "invalid_request" })
    }
    return {
      ok: true,
      distributionKind: "local",
      command: cmd,
      args: extraArgs,
      ...(spec?.cwd ? { cwd: String(spec.cwd) } : {}),
      env,
      installedPath: null,
      verifiedSha256: null,
      fromCache: false
    }
  }

  // Managed binary distribution with mandatory SHA-256 verification
  const agentId = String(spec?.agentId || spec?.id || "").trim().toLowerCase()
  const version = String(spec?.version || "latest").trim()
  const archiveUrl = String(spec?.archive || spec?.archiveUrl || "").trim()
  const relativeCmd = String(spec?.cmd || spec?.relativeCmd || "").trim()
  const expectedSha256 = spec?.sha256 ? String(spec.sha256).trim().toLowerCase() : undefined
  if (!agentId || !/^[a-z0-9._-]+$/.test(agentId) || !archiveUrl || !relativeCmd) {
    throw Object.assign(
      new Error("Binary ACP distribution requires valid agentId, archiveUrl, and cmd."),
      { code: "invalid_request" }
    )
  }

  const resolvedRoot = path.resolve(installRoot)
  const finalDir = path.join(resolvedRoot, agentId, version, platform)
  const cachedExec = resolveSafeDesktopExtractPath(finalDir, relativeCmd)
  if (!cachedExec) {
    throw Object.assign(new Error(`Unsafe binary cmd path: ${relativeCmd}`), { code: "unsafe_archive_path" })
  }
  if (fs.existsSync(cachedExec) && fs.statSync(cachedExec).isFile()) {
    return {
      ok: true,
      distributionKind: "binary",
      command: cachedExec,
      args: extraArgs,
      env,
      installedPath: cachedExec,
      verifiedSha256: expectedSha256 || null,
      fromCache: true
    }
  }

  fs.mkdirSync(resolvedRoot, { recursive: true })
  const stagingDir = path.join(resolvedRoot, `.staging-${agentId}-${randomBytes(6).toString("hex")}`)
  const extractDir = path.join(stagingDir, "extract")
  fs.mkdirSync(extractDir, { recursive: true })

  try {
    const res = await fetchImpl(archiveUrl, { method: "GET" })
    if (!res.ok) {
      throw Object.assign(
        new Error(`Failed to download ACP binary archive (HTTP ${res.status}).`),
        { code: "download_failed" }
      )
    }
    const arrBuf = await res.arrayBuffer()
    if (arrBuf.byteLength === 0 || arrBuf.byteLength > DESKTOP_ACP_MAX_ARCHIVE_BYTES) {
      throw Object.assign(new Error("Downloaded ACP archive size is out of allowed bounds."), { code: "download_failed" })
    }
    const archiveBytes = Buffer.from(arrBuf)
    let verifiedSha256 = createHash("sha256").update(archiveBytes).digest("hex")

    if (expectedSha256) {
      const check = verifyDesktopArchiveSha256(archiveBytes, expectedSha256)
      if (!check.ok) {
        throw Object.assign(
          new Error(`SHA-256 checksum mismatch for "${agentId}": expected ${check.expectedSha256}, got ${check.actualSha256}.`),
          { code: "checksum_mismatch", expectedSha256: check.expectedSha256, actualSha256: check.actualSha256 }
        )
      }
      verifiedSha256 = check.actualSha256
    }

    const fmt = detectDesktopArchiveFormat(archiveUrl)
    if (fmt === "zip") {
      extractDesktopZipSafely(archiveBytes, extractDir)
    } else if (fmt === "tar.gz" || fmt === "tar.bz2") {
      const ext = fmt === "tar.bz2" ? ".tar.bz2" : ".tar.gz"
      const tmpArchive = path.join(stagingDir, `archive${ext}`)
      fs.writeFileSync(tmpArchive, archiveBytes)
      const listFlag = fmt === "tar.bz2" ? "-tjf" : "-tzf"
      const extractFlag = fmt === "tar.bz2" ? "-xjf" : "-xzf"
      const listed = execFileSync("tar", [listFlag, tmpArchive], {
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024
      })
      const entries = listed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
      if (entries.length > DESKTOP_ACP_MAX_EXTRACTED_ENTRIES) {
        throw Object.assign(new Error("Tar archive exceeds max entry count."), { code: "unsafe_archive_path" })
      }
      for (const entry of entries) {
        if (!isSafeDesktopArchiveEntry(entry)) {
          throw Object.assign(new Error(`Unsafe tar entry blocked: ${entry}`), { code: "unsafe_archive_path" })
        }
      }
      execFileSync("tar", [extractFlag, tmpArchive, "-C", extractDir], { maxBuffer: 16 * 1024 * 1024 })
    } else {
      const rawTarget = resolveSafeDesktopExtractPath(extractDir, relativeCmd)
      if (!rawTarget) {
        throw Object.assign(new Error(`Unsafe raw binary path: ${relativeCmd}`), { code: "unsafe_archive_path" })
      }
      fs.mkdirSync(path.dirname(rawTarget), { recursive: true })
      fs.writeFileSync(rawTarget, archiveBytes)
    }

    const stagedExec = resolveSafeDesktopExtractPath(extractDir, relativeCmd)
    if (!stagedExec || !fs.existsSync(stagedExec) || !fs.statSync(stagedExec).isFile()) {
      throw Object.assign(
        new Error(`Extracted ACP archive did not contain expected binary "${relativeCmd}".`),
        { code: "extraction_failed" }
      )
    }
    const realExtract = fs.realpathSync(extractDir)
    const realExec = fs.realpathSync(stagedExec)
    if (!realExec.startsWith(`${realExtract}${path.sep}`)) {
      throw Object.assign(new Error("Extracted binary escapes extraction directory."), { code: "unsafe_archive_path" })
    }
    if (process.platform !== "win32") {
      fs.chmodSync(stagedExec, 0o755)
    }

    fs.mkdirSync(path.dirname(finalDir), { recursive: true })
    fs.rmSync(finalDir, { recursive: true, force: true })
    fs.renameSync(extractDir, finalDir)
    const finalExec = resolveSafeDesktopExtractPath(finalDir, relativeCmd)
    return {
      ok: true,
      distributionKind: "binary",
      command: finalExec,
      args: extraArgs,
      env,
      installedPath: finalExec,
      verifiedSha256,
      fromCache: false
    }
  } finally {
    try {
      fs.rmSync(stagingDir, { recursive: true, force: true })
    } catch {
      // ignore cleanup error
    }
  }
}

export const executeDesktopAcpRuntimeCommand = async (
  command,
  { fetchImpl = fetch, installRoot = undefined, probeOpts = undefined } = {}
) => {
  if (typeof command !== "string" || !command.startsWith(DESKTOP_ACP_RUNTIME_COMMAND_PREFIX)) {
    return null
  }
  const startedAt = Date.now()
  let payload
  try {
    payload = JSON.parse(command.slice(DESKTOP_ACP_RUNTIME_COMMAND_PREFIX.length).trim())
  } catch {
    return {
      refused: false,
      status: "completed",
      exitCode: 1,
      signal: null,
      stdout: `${JSON.stringify({ ok: false, code: "invalid_request", error: "Malformed JSON for __oa_acp_runtime__." })}\n`,
      stderr: "",
      truncated: false,
      durationMs: Date.now() - startedAt
    }
  }
  const action = String(payload?.action || "probe").trim()
  try {
    if (action === "probe") {
      const probed = probeLocalAcpRuntimes(probeOpts)
      const localModels =
        probeOpts?.skipLocalModels === true
          ? { gpuLabel: formatHostGpuLabel(probeHostGpu()), runtimes: [], availableCount: 0, capabilityTags: [] }
          : await probeLocalOpenWeightModels({
              fetchImpl,
              ...(probeOpts?.localModelProbeOpts || {}),
              ...(payload?.localModels && typeof payload.localModels === "object" ? payload.localModels : {})
            })
      return {
        refused: false,
        status: "completed",
        exitCode: 0,
        signal: null,
        stdout: `${JSON.stringify({
          ok: true,
          ...probed,
          localGpuLabel: localModels.gpuLabel,
          localOpenWeightModels: localModels.runtimes,
          localCapabilityTags: localModels.capabilityTags
        })}\n`,
        stderr: "",
        truncated: false,
        durationMs: Date.now() - startedAt
      }
    }
    if (action === "probe_local_models") {
      const localModels = await probeLocalOpenWeightModels({
        fetchImpl,
        ...(probeOpts?.localModelProbeOpts || {}),
        ...(payload?.localModels && typeof payload.localModels === "object" ? payload.localModels : {})
      })
      return {
        refused: false,
        status: "completed",
        exitCode: 0,
        signal: null,
        stdout: `${JSON.stringify({ ok: true, ...localModels })}\n`,
        stderr: "",
        truncated: false,
        durationMs: Date.now() - startedAt
      }
    }
    if (action === "install" || action === "resolve") {
      const installed = await installDesktopAcpDistribution(payload?.spec || payload, {
        ...(installRoot !== undefined ? { installRoot } : {}),
        fetchImpl
      })
      return {
        refused: false,
        status: "completed",
        exitCode: 0,
        signal: null,
        stdout: `${JSON.stringify(installed)}\n`,
        stderr: "",
        truncated: false,
        durationMs: Date.now() - startedAt
      }
    }
    return {
      refused: false,
      status: "completed",
      exitCode: 1,
      signal: null,
      stdout: `${JSON.stringify({ ok: false, code: "invalid_request", error: `Unsupported __oa_acp_runtime__ action: ${action}` })}\n`,
      stderr: "",
      truncated: false,
      durationMs: Date.now() - startedAt
    }
  } catch (err) {
    return {
      refused: false,
      status: "completed",
      exitCode: 1,
      signal: null,
      stdout: `${JSON.stringify({
        ok: false,
        code: err?.code || "acp_runtime_error",
        error: redactDesktopSecrets(err instanceof Error ? err.message : String(err))
      })}\n`,
      stderr: "",
      truncated: false,
      durationMs: Date.now() - startedAt
    }
  }
}

const activeDesktopProviderTurns = new Map()

/**
 * Intercepts `__oa_provider_turn__ <json>` commands strictly in-process (never via `/bin/sh`)
 * across both Convex WebSocket and HTTP long-poll relay modes (#28).
 *
 * Ensures isolated per-thread worktree (`~/.openagents/worktrees/<threadId>/<repoDir>`),
 * symlink/O_NOFOLLOW-confined `MEMORY.md` & `.library/` materialization, scrubbed child env
 * (zero ambient/bridge secrets), on-demand `127.0.0.1:0` loopback proxy/token-broker/MCP bridge,
 * genuine per-harness stdio protocols (`oa-worker`, `claude-code`, `codex-app-server`,
 * `gemini-acp`, `antigravity-acp`, strict generic `acp`) with live open stdin for
 * `approve`/`steer`/`stop`, and canonical `openagents.chat.event.v2` settlement on `"close"`.
 */
export const executeDesktopProviderTurnCommand = async (
  command,
  {
    realRoots = [],
    admittedWorktreeRoots = undefined,
    worktreeOpts = undefined,
    onAdmitWorktree = undefined,
    onRevokeWorktree = undefined,
    bridgeOpts = undefined,
    fetchImpl = fetch,
    resolveCredential = undefined,
    defaultUpstreamOrigins = undefined,
    onEvent = undefined,
    onUsageLimit = undefined,
    tempRoot = undefined,
    rpcTimeoutMs = 30_000
  } = {}
) => {
  if (typeof command !== "string" || !command.startsWith(DESKTOP_PROVIDER_TURN_COMMAND_PREFIX)) {
    return null
  }
  const startedAt = Date.now()
  const rawJson = command.slice(DESKTOP_PROVIDER_TURN_COMMAND_PREFIX.length).trim()
  let payload
  try {
    payload = JSON.parse(rawJson)
  } catch {
    return {
      refused: false,
      status: "completed",
      exitCode: 1,
      signal: null,
      stdout: `${JSON.stringify({ ok: false, code: "invalid_request", error: "Malformed JSON payload for __oa_provider_turn__." })}\n`,
      stderr: "",
      truncated: false,
      durationMs: Date.now() - startedAt
    }
  }

  const action = String(payload?.action || "start").trim()
  const threadId = String(payload?.threadId || payload?.sessionId || "").trim()
  const turnId = String(payload?.turnId || `trn_${randomBytes(8).toString("hex")}`).trim()

  if (action === "stop" || action === "approve" || action === "steer") {
    const active = activeDesktopProviderTurns.get(threadId)
    if (!active) {
      return {
        refused: false,
        status: "completed",
        exitCode: 1,
        signal: null,
        stdout: `${JSON.stringify({ ok: false, code: "not_found", error: "No active local provider turn for this thread." })}\n`,
        stderr: "",
        truncated: false,
        durationMs: Date.now() - startedAt
      }
    }
    if (action === "stop") {
      await active.stop(payload)
    } else if (action === "approve") {
      await active.approve(payload)
    } else if (action === "steer") {
      await active.steer(payload)
    }
    return {
      refused: false,
      status: "completed",
      exitCode: 0,
      signal: null,
      stdout: `${JSON.stringify({ ok: true, action, threadId })}\n`,
      stderr: "",
      truncated: false,
      durationMs: Date.now() - startedAt
    }
  }

  if (!threadId || !payload?.task) {
    return {
      refused: false,
      status: "completed",
      exitCode: 1,
      signal: null,
      stdout: `${JSON.stringify({ ok: false, code: "invalid_request", error: "threadId and task are required." })}\n`,
      stderr: "",
      truncated: false,
      durationMs: Date.now() - startedAt
    }
  }

  // 1. Resolve or provision isolated per-thread worktree (`~/.openagents/worktrees/<threadId>/<repoDir>`)
  let worktreePath = ""
  const requestedRepoSlug =
    (typeof payload.repo === "string" && payload.repo.trim()) ||
    (typeof payload.repoRoot === "string" && payload.repoRoot.trim()
      ? path.basename(payload.repoRoot.trim())
      : "")
  if (requestedRepoSlug) {
    const requestedBranch =
      (typeof payload.branch === "string" && payload.branch.trim()) ||
      (typeof payload.branchName === "string" && payload.branchName.trim()) ||
      `oa/${threadId}`
    const wtRes = await handleDesktopWorktreeRequest(
      {
        action: "ensure",
        threadId,
        repo: requestedRepoSlug,
        branch: requestedBranch,
        ...(payload.baseRef ? { baseRef: payload.baseRef } : {})
      },
      { realRoots, worktreeOpts, onAdmitWorktree, onRevokeWorktree }
    )
    if (!wtRes.ok || !wtRes.worktreePath) {
      return {
        refused: false,
        status: "completed",
        exitCode: 1,
        signal: null,
        stdout: `${JSON.stringify({ ok: false, code: wtRes.code || "worktree_error", error: wtRes.error || "Failed to create isolated worktree." })}\n`,
        stderr: "",
        truncated: false,
        durationMs: Date.now() - startedAt
      }
    }
    worktreePath = wtRes.worktreePath
  } else if (payload.cwd && typeof payload.cwd === "string") {
    const extraAdmitted =
      admittedWorktreeRoots instanceof Set
        ? Array.from(admittedWorktreeRoots)
        : Array.isArray(admittedWorktreeRoots)
          ? admittedWorktreeRoots
          : []
    const effectiveCwdRoots = extraAdmitted.length > 0 ? [...realRoots, ...extraAdmitted] : realRoots
    const check = isRealPathAllowed(payload.cwd, effectiveCwdRoots)
    if (!check.ok) {
      return {
        refused: true,
        refusalCode: "outside_workspace",
        error: check.reason || "Requested cwd is outside admitted workspace roots."
      }
    }
    worktreePath = check.realTarget
  } else {
    return {
      refused: false,
      status: "completed",
      exitCode: 1,
      signal: null,
      stdout: `${JSON.stringify({ ok: false, code: "invalid_request", error: "Either repoRoot or admitted cwd is required." })}\n`,
      stderr: "",
      truncated: false,
      durationMs: Date.now() - startedAt
    }
  }

  // 2. Materialize MEMORY.md and .library/ strictly inside the thread worktree
  let materialized
  try {
    materialized = materializeWorktreeProjectContext(worktreePath, {
      memoryDoc: payload.memoryDoc || "",
      libraryFiles: payload.libraryFiles || []
    })
  } catch (err) {
    return {
      refused: false,
      status: "completed",
      exitCode: 1,
      signal: null,
      stdout: `${JSON.stringify({ ok: false, code: "unsafe_context_path", error: err instanceof Error ? err.message : String(err) })}\n`,
      stderr: "",
      truncated: false,
      durationMs: Date.now() - startedAt
    }
  }

  const harness = String(payload.harness || "oa-worker")
  const provider = String(payload.provider || "openagents")
  const providerAccountId = String(payload.providerAccountId || "managed_openagents_default")
  const authKind = String(payload.authKind || "managed_credits")
  const rawModel = String(payload.model || "")
  const cleanModel = stripDesktopModelPrefix(rawModel)
  const permissionMode = String(payload.permissionMode || payload.mode || (payload.gated ? "default" : "bypass"))
  const gated = payload.gated === true
  const timeoutMs = Math.max(1000, Math.min(300_000, Number(payload.timeoutMs) || 120_000))
  const effectiveRpcTimeoutMs = Math.min(timeoutMs, Math.max(500, Number(payload.rpcTimeoutMs) || rpcTimeoutMs))
  const instructions = buildDesktopProjectInstructions(payload)
  const tmpBase = tempRoot || os.tmpdir()

  // 3. Spin up on-demand strictly loopback-only (`127.0.0.1:0`) proxy/token-broker/MCP server
  const loopback = await createDesktopLoopbackProviderServer({
    origin: bridgeOpts?.origin || "",
    token: bridgeOpts?.token || "",
    cookie: bridgeOpts?.cookie || "",
    fetchImpl,
    resolveCredential,
    defaultUpstreamOrigins,
    onUsageLimit
  })
  loopback.bindAccount(providerAccountId, provider)

  const mcpCfg = buildDesktopHarnessMcpGatewayConfig({
    gatewayUrl: `${loopback.baseUrl}/local/gateway`,
    sessionSecret: loopback.gatewaySecret
  })

  const settler = createDesktopTerminalSettler()
  const collectedEvents = []
  const emitRaw = (events) => {
    for (const ev of events) {
      collectedEvents.push(ev)
      try {
        onEvent?.(ev)
      } catch {
        // ignore listener failure
      }
    }
  }
  let onTerminalSettled = null
  const emit = (ev) => {
    const wasSettled = settler.isSettled()
    emitRaw(settler.observe(ev))
    if (!wasSettled && settler.isSettled()) {
      onTerminalSettled?.()
    }
  }

  const envOverrides = {
    SSH_CONNECTION: "1",
    GIT_TERMINAL_PROMPT: "0",
    OA_SANDBOX_GATEWAY_URL: `${loopback.baseUrl}/local/gateway`,
    OA_SANDBOX_GATEWAY_SECRET: loopback.gatewaySecret
  }

  let binary = String(payload.binary || "").trim()
  const prefixArgs = Array.isArray(payload.args) ? payload.args.map(String) : []
  const runtimeLaunch =
    payload.runtimeLaunch && typeof payload.runtimeLaunch === "object" && !Array.isArray(payload.runtimeLaunch)
      ? payload.runtimeLaunch
      : null
  const runtimeId =
    typeof runtimeLaunch?.runtimeId === "string" && runtimeLaunch.runtimeId.trim().length > 0
      ? runtimeLaunch.runtimeId.trim()
      : typeof payload.runtimeId === "string" && payload.runtimeId.trim().length > 0
        ? payload.runtimeId.trim()
        : undefined
  const registryAgentId =
    typeof runtimeLaunch?.registryAgentId === "string" && runtimeLaunch.registryAgentId.trim().length > 0
      ? runtimeLaunch.registryAgentId.trim()
      : undefined
  let effectiveSpawnCwd = worktreePath
  if (typeof runtimeLaunch?.cwd === "string" && runtimeLaunch.cwd.trim().length > 0) {
    const extraAdmitted =
      admittedWorktreeRoots instanceof Set
        ? Array.from(admittedWorktreeRoots)
        : Array.isArray(admittedWorktreeRoots)
          ? admittedWorktreeRoots
          : []
    const effectiveCwdRoots = extraAdmitted.length > 0 ? [...realRoots, ...extraAdmitted, worktreePath] : [...realRoots, worktreePath]
    const launchCwdCheck = isRealPathAllowed(runtimeLaunch.cwd.trim(), effectiveCwdRoots)
    if (!launchCwdCheck.ok) {
      await loopback.close()
      return {
        refused: true,
        refusalCode: "outside_workspace",
        error: "Requested runtimeLaunch.cwd is outside admitted workspace roots."
      }
    }
    effectiveSpawnCwd = launchCwdCheck.realTarget
  }
  let spawnArgs = []
  let tempMcpConfigPath = null
  let tempCodexHomeDir = null
  let tempAuthFilePath = null

  const unlinkTempAuthJsonImmediately = () => {
    safeDesktopUnlink(tempAuthFilePath)
    tempAuthFilePath = null
  }
  const cleanupTempFiles = () => {
    safeDesktopUnlink(tempMcpConfigPath)
    tempMcpConfigPath = null
    unlinkTempAuthJsonImmediately()
    safeDesktopUnlink(tempCodexHomeDir)
    tempCodexHomeDir = null
  }

  try {
    if (harness === "oa-worker") {
      binary = binary || process.env.OA_WORKER_BIN || "/Applications/OpenAgents.app/Contents/Resources/oa-worker"
      spawnArgs = [...prefixArgs]
      if (provider === "anthropic" || provider === "openai" || provider === "google") {
        envOverrides.OA_AGENT_BACKEND = "openrouter"
        envOverrides.OA_AGENT_BASE_URL = `${loopback.baseUrl}/local/providers/${provider}`
        envOverrides.OPENROUTER_API_KEY = loopback.providerProxySecret
      }
      envOverrides.OA_AGENT_PERMISSION_MODE = gated ? "default" : "bypass"
    } else if (harness === "claude-code") {
      binary = binary || process.env.OA_CLAUDE_BIN || "claude"
      const mcpPath = path.join(tmpBase, `oa-claude-mcp-${randomBytes(8).toString("hex")}.json`)
      fs.writeFileSync(mcpPath, JSON.stringify(mcpCfg.claudeMcpConfig, null, 2), { mode: 0o600 })
      tempMcpConfigPath = mcpPath
      spawnArgs = [
        ...prefixArgs,
        "--print",
        "--output-format",
        "stream-json",
        "--input-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
        "--mcp-config",
        mcpPath,
        ...resolveDesktopClaudePermissionArgs(permissionMode, gated)
      ]
      if (cleanModel && cleanModel.toLowerCase() !== "default") {
        spawnArgs.push("--model", cleanModel)
      }
      if (instructions) {
        spawnArgs.push("--append-system-prompt", instructions)
      }
      const resumeId = typeof payload.resumeSessionId === "string" ? payload.resumeSessionId.trim() : ""
      if (resumeId) {
        spawnArgs.push("--resume", resumeId)
        if (payload.forkSession === true) spawnArgs.push("--fork-session")
      }
      if (authKind === "local_cli_discovered" && payload.localConfigDir) {
        envOverrides.CLAUDE_CONFIG_DIR = String(payload.localConfigDir)
        envOverrides.ANTHROPIC_API_KEY = undefined
        envOverrides.ANTHROPIC_BASE_URL = undefined
      } else {
        envOverrides.ANTHROPIC_BASE_URL = `${loopback.baseUrl}/local/providers/anthropic`
        envOverrides.ANTHROPIC_API_KEY = loopback.providerProxySecret
      }
    } else if (harness === "codex-app-server") {
      binary = binary || process.env.OA_CODEX_BIN || "codex"
      spawnArgs = prefixArgs.length > 0 ? [...prefixArgs] : ["app-server"]
      if (authKind === "local_cli_discovered" && payload.localConfigDir) {
        envOverrides.CODEX_HOME = String(payload.localConfigDir)
        envOverrides.OPENAI_API_KEY = undefined
        envOverrides.OPENAI_BASE_URL = undefined
      } else if (authKind === "oauth_subscription") {
        const brokered = await fetchDesktopShortLivedToken({
          loopbackBaseUrl: loopback.baseUrl,
          providerTokenSecret: loopback.providerTokenSecret,
          forceRefresh: false,
          fetchImpl
        })
        const homeDir = fs.mkdtempSync(path.join(tmpBase, "oa-codex-home-"))
        fs.chmodSync(homeDir, 0o700)
        tempCodexHomeDir = homeDir
        const authJsonPath = path.join(homeDir, "auth.json")
        fs.writeFileSync(
          authJsonPath,
          JSON.stringify({ auth_mode: "chatgpt", tokens: { access_token: brokered.token } }),
          { mode: 0o600 }
        )
        tempAuthFilePath = authJsonPath
        envOverrides.CODEX_HOME = homeDir
        envOverrides.OPENAI_API_KEY = undefined
      } else {
        envOverrides.OPENAI_BASE_URL = `${loopback.baseUrl}/local/providers/openai`
        envOverrides.OPENAI_API_KEY = loopback.providerProxySecret
      }
    } else {
      const launchCommand =
        typeof runtimeLaunch?.command === "string" && runtimeLaunch.command.trim().length > 0
          ? runtimeLaunch.command.trim()
          : ""
      const launchArgs = Array.isArray(runtimeLaunch?.args)
        ? runtimeLaunch.args.map(String)
        : null
      binary =
        launchCommand ||
        binary ||
        (harness === "gemini-acp"
          ? process.env.OA_GEMINI_BIN || "gemini"
          : harness === "antigravity-acp"
            ? process.env.OA_ANTIGRAVITY_BIN || "agy"
            : process.env.OA_ACP_BIN || "")
      spawnArgs =
        launchArgs !== null
          ? [...launchArgs]
          : prefixArgs.length > 0
            ? [...prefixArgs]
            : harness === "gemini-acp"
              ? ["--experimental-acp"]
              : harness === "antigravity-acp"
                ? ["acp"]
                : []
      if (harness !== "acp") {
        if (authKind === "local_cli_discovered" && payload.localConfigDir) {
          envOverrides.GEMINI_HOME = String(payload.localConfigDir)
        } else {
          envOverrides.GOOGLE_GEMINI_BASE_URL = `${loopback.baseUrl}/local/providers/google`
          envOverrides.GEMINI_API_KEY = loopback.providerProxySecret
        }
      }
      if (runtimeLaunch?.env && typeof runtimeLaunch.env === "object" && !Array.isArray(runtimeLaunch.env)) {
        for (const [k, v] of Object.entries(runtimeLaunch.env)) {
          if (typeof k === "string" && k.trim().length > 0 && v !== undefined && v !== null) {
            envOverrides[k] = String(v)
          }
        }
      }
    }

    const childEnv = buildSanitizedDesktopChildEnv(process.env, envOverrides, {
      stripGoogleAppCredentials: true
    })

    await new Promise((resolve) => {
      let finished = false
      let timer = null
      let postSettleTimer = null
      let turnHandle = null
      const finish = () => {
        if (finished) return
        finished = true
        if (timer) clearTimeout(timer)
        if (postSettleTimer) clearTimeout(postSettleTimer)
        if (turnHandle && activeDesktopProviderTurns.get(threadId) === turnHandle) {
          activeDesktopProviderTurns.delete(threadId)
        }
        cleanupTempFiles()
        resolve()
      }

      if (!binary) {
        emitRaw(settler.settleOnAbort("failed", `No executable configured for harness "${harness}".`))
        finish()
        return
      }

      let child
      try {
        child = spawn(binary, spawnArgs, {
          cwd: effectiveSpawnCwd,
          stdio: ["pipe", "pipe", "pipe"],
          env: childEnv
        })
      } catch (err) {
        emitRaw(
          settler.settleOnAbort(
            "failed",
            `Failed to spawn ${harness} (${binary}): ${err instanceof Error ? err.message : String(err)}`
          )
        )
        finish()
        return
      }

      let stderrTail = ""
      let userStopped = false
      let rpc = null

      child.stderr.setEncoding("utf8")
      child.stderr.on("data", (c) => {
        stderrTail = (stderrTail + c).slice(-4096)
      })

      timer = setTimeout(() => {
        userStopped = true
        emitRaw(settler.settleOnAbort("failed", `Local ${harness} turn timed out after ${timeoutMs}ms.`))
        rpc?.failAllPending(`Local ${harness} turn timed out after ${timeoutMs}ms.`)
        killDesktopChildGracefully(child)
        finish()
      }, timeoutMs)
      if (typeof timer.unref === "function") timer.unref()

      onTerminalSettled = () => {
        if (harness === "oa-worker") {
          try {
            if (!child.stdin.destroyed && child.stdin.writable) {
              child.stdin.write(`${JSON.stringify({ stop: true })}\n`, "utf8")
              child.stdin.end()
            }
          } catch {
            // ignore
          }
          postSettleTimer = setTimeout(() => killDesktopChildGracefully(child), 500)
          if (typeof postSettleTimer.unref === "function") postSettleTimer.unref()
        } else if (harness === "claude-code") {
          try {
            if (!child.stdin.destroyed && child.stdin.writable) child.stdin.end()
          } catch {
            // ignore
          }
        } else {
          // Long-lived JSON-RPC servers (`codex-app-server`, `*acp*`) exit cleanly when stdin ends / SIGINT
          try {
            if (!child.stdin.destroyed && child.stdin.writable) child.stdin.end()
          } catch {
            // ignore
          }
          killDesktopChildGracefully(child)
        }
      }

      if (harness === "oa-worker" || harness === "claude-code") {
        const claudeNormalizer =
          harness === "claude-code"
            ? createDesktopClaudeNormalizer({
                provider: provider === "openagents" ? "anthropic" : provider,
                providerAccountId
              })
            : null

        let stdoutBuf = ""
        const processStdoutLine = (rawLine) => {
          const line = String(rawLine || "").trim()
          if (!line.startsWith("{")) return
          if (harness === "oa-worker") {
            for (const ev of normalizeDesktopOaWorkerLine(line, { provider, providerAccountId })) {
              emit(ev)
            }
          } else if (claudeNormalizer) {
            try {
              const parsed = JSON.parse(line)
              for (const ev of claudeNormalizer.push(parsed)) emit(ev)
            } catch {
              // ignore malformed stdout line
            }
          }
        }
        const flushStdoutBuf = () => {
          if (!stdoutBuf) return
          const rem = stdoutBuf
          stdoutBuf = ""
          for (const part of rem.split("\n")) processStdoutLine(part)
        }

        child.stdout.setEncoding("utf8")
        child.stdout.on("data", (c) => {
          stdoutBuf += c
          let nl = stdoutBuf.indexOf("\n")
          while (nl !== -1) {
            const line = stdoutBuf.slice(0, nl)
            stdoutBuf = stdoutBuf.slice(nl + 1)
            processStdoutLine(line)
            nl = stdoutBuf.indexOf("\n")
          }
        })
        child.stdout.on("end", flushStdoutBuf)

        turnHandle = {
          async approve(req) {
            const ticket = Number(req.ticket) || 0
            const answer = req.answer === true
            emit({
              kind: "approval",
              approvalStatus: answer ? "approved" : "denied",
              ticket,
              text: String(req.why || ""),
              createdAtMs: Date.now()
            })
            if (child.stdin.destroyed || !child.stdin.writable) return
            if (harness === "oa-worker") {
              child.stdin.write(
                `${JSON.stringify({
                  answer,
                  ticket,
                  ...(req.why ? { why: String(req.why) } : {}),
                  ...(req.option ? { option: String(req.option) } : {})
                })}\n`,
                "utf8"
              )
            } else {
              const requestId = claudeNormalizer?.resolveControlRequestId(ticket) || `ticket-${ticket}`
              child.stdin.write(
                `${JSON.stringify({
                  type: "control_response",
                  response: {
                    subtype: "success",
                    request_id: requestId,
                    response: answer
                      ? { behavior: "allow", ...(req.option ? { option: String(req.option) } : {}) }
                      : { behavior: "deny", message: String(req.why || "Denied by user") }
                  }
                })}\n`,
                "utf8"
              )
            }
          },
          async steer(req) {
            if (child.stdin.destroyed || !child.stdin.writable) return
            if (harness === "oa-worker") {
              const turnNum = Number(req.turn) || 0
              child.stdin.write(
                `${JSON.stringify({
                  steer: String(req.steer || ""),
                  id: String(req.id || "steer"),
                  ...(turnNum > 0 ? { turn: turnNum } : {})
                })}\n`,
                "utf8"
              )
            } else {
              child.stdin.write(
                `${JSON.stringify({
                  type: "user",
                  message: { role: "user", content: String(req.steer || "") }
                })}\n`,
                "utf8"
              )
            }
          },
          async stop(req) {
            userStopped = true
            if (harness === "oa-worker" && !child.stdin.destroyed && child.stdin.writable) {
              try {
                child.stdin.write(
                  `${JSON.stringify(req?.interrupt === true ? { interrupt: true, resubmit: req?.resubmit === true } : { stop: true })}\n`,
                  "utf8"
                )
              } catch {
                // ignore
              }
            }
            emitRaw(settler.settleOnAbort("stopped", ""))
            try {
              if (!child.stdin.destroyed && child.stdin.writable) child.stdin.end()
            } catch {
              // ignore
            }
            killDesktopChildGracefully(child)
          }
        }
        activeDesktopProviderTurns.set(threadId, turnHandle)

        child.on("error", (err) => {
          emitRaw(
            settler.settleOnAbort("failed", `Failed to spawn ${harness} (${binary}): ${err.message}`)
          )
          finish()
        })

        child.on("close", (code, signal) => {
          flushStdoutBuf()
          if (!settler.isSettled()) {
            const reason = userStopped ? "stopped" : code === 0 ? "process_exit" : "failed"
            emitRaw(
              settler.settleOnAbort(
                reason,
                userStopped
                  ? ""
                  : stderrTail.trim() || `${harness} exited unexpectedly (code=${String(code)}, signal=${String(signal)})`
              )
            )
          }
          finish()
        })

        // Deliver initial turn input — KEEP STDIN OPEN for live approve/steer/stop!
        if (!child.stdin.destroyed && child.stdin.writable) {
          if (harness === "oa-worker") {
            if (instructions) {
              child.stdin.write(`${JSON.stringify({ pinned: instructions })}\n`, "utf8")
            }
            const prefixedModel =
              rawModel && !rawModel.includes("/") && (provider === "anthropic" || provider === "openai" || provider === "google")
                ? `${provider}/${rawModel}`
                : rawModel
            child.stdin.write(
              `${JSON.stringify({
                task: String(payload.task),
                session: threadId,
                cwd: worktreePath,
                ...(gated ? { gated: true } : {}),
                ...(prefixedModel ? { model: prefixedModel } : {}),
                ...(payload.effort ? { effort: String(payload.effort) } : {})
              })}\n`,
              "utf8"
            )
          } else {
            child.stdin.write(
              `${JSON.stringify({
                type: "user",
                message: { role: "user", content: String(payload.task) }
              })}\n`,
              "utf8"
            )
          }
        }
        return
      }

      if (harness === "codex-app-server") {
        const codexNormalizer = createDesktopCodexNormalizer({
          provider: provider === "openagents" ? "openai" : provider,
          providerAccountId
        })
        let activeThreadId = ""
        let activeTurnId = ""
        let turnStarted = false
        let pendingStopBeforeTurnStart = false

        rpc = createDesktopJsonRpcLineTransport(
          child,
          (msg) => {
            const method = typeof msg.method === "string" ? msg.method : ""
            const rpcId = typeof msg.id === "string" || typeof msg.id === "number" ? msg.id : undefined

            if (method === "account/chatgptAuthTokens/refresh" && rpcId !== undefined) {
              void fetchDesktopShortLivedToken({
                loopbackBaseUrl: loopback.baseUrl,
                providerTokenSecret: loopback.providerTokenSecret,
                forceRefresh: true,
                fetchImpl
              })
                .then((refreshed) => {
                  rpc.sendResponse(rpcId, {
                    access_token: refreshed.token,
                    token_type: "Bearer",
                    ...(refreshed.expiresAtMs !== undefined ? { expires_at_ms: refreshed.expiresAtMs } : {})
                  })
                })
                .catch((err) => {
                  rpc.sendErrorResponse(
                    rpcId,
                    -32000,
                    redactDesktopSecrets(err instanceof Error ? err.message : String(err))
                  )
                })
              return
            }

            if (method === "turn/started") {
              turnStarted = true
              const tId = typeof msg.params?.turnId === "string" ? msg.params.turnId : ""
              if (tId) activeTurnId = tId
              if (pendingStopBeforeTurnStart && activeThreadId) {
                pendingStopBeforeTurnStart = false
                rpc.sendNotification("turn/interrupt", {
                  threadId: activeThreadId,
                  turnId: activeTurnId
                })
              }
            }

            for (const ev of codexNormalizer.push(msg)) emit(ev)
          },
          effectiveRpcTimeoutMs
        )

        // Register BEFORE handshake so early stop() during initialize/thread/start is observed!
        turnHandle = {
          async approve(req) {
            const ticket = Number(req.ticket) || 0
            const answer = req.answer === true
            const pending = codexNormalizer.resolveApprovalRequest(ticket)
            emit({
              kind: "approval",
              approvalStatus: answer ? "approved" : "denied",
              ticket,
              text: String(req.why || ""),
              createdAtMs: Date.now()
            })
            if (!rpc || !pending) return
            if (pending.method === "item/tool/requestUserInput") {
              rpc.sendResponse(pending.rpcId, {
                answer: req.option ?? req.why ?? (answer ? "yes" : "no"),
                approved: answer
              })
              return
            }
            const decision = answer
              ? req.option === "allow_session" || req.option === "acceptForSession"
                ? "acceptForSession"
                : "accept"
              : req.option === "cancel"
                ? "cancel"
                : "decline"
            rpc.sendResponse(pending.rpcId, { decision })
          },
          async steer(req) {
            if (!rpc || !activeThreadId) return
            await rpc.sendRequest("turn/steer", {
              threadId: activeThreadId,
              turnId: activeTurnId,
              input: [{ type: "text", text: String(req.steer || "") }]
            })
          },
          async stop() {
            userStopped = true
            if (rpc && activeThreadId && turnStarted) {
              rpc.sendNotification("turn/interrupt", {
                threadId: activeThreadId,
                turnId: activeTurnId
              })
            } else {
              pendingStopBeforeTurnStart = true
            }
            emitRaw(settler.settleOnAbort("stopped", ""))
            killDesktopChildGracefully(child)
          }
        }
        activeDesktopProviderTurns.set(threadId, turnHandle)

        child.on("error", (err) => {
          rpc.failAllPending(`Failed to spawn codex-app-server: ${err.message}`)
          emitRaw(
            settler.settleOnAbort("failed", `Failed to spawn codex-app-server (${binary}): ${err.message}`)
          )
          finish()
        })

        child.on("close", (code, signal) => {
          rpc.flushBuffer()
          rpc.failAllPending(`Codex exited (code=${String(code)}, signal=${String(signal)})`)
          if (!settler.isSettled()) {
            const reason = userStopped ? "stopped" : code === 0 ? "process_exit" : "failed"
            emitRaw(
              settler.settleOnAbort(
                reason,
                userStopped
                  ? ""
                  : stderrTail.trim() || `Codex app-server exited unexpectedly (code=${String(code)}, signal=${String(signal)})`
              )
            )
          }
          finish()
        })

        void (async () => {
          try {
            try {
              await rpc.sendRequest("initialize", {
                clientInfo: { name: "openagents", version: "1.0.0" }
              })
              rpc.sendNotification("initialized", {})
            } catch (err) {
              killDesktopChildGracefully(child)
              throw err
            } finally {
              // Immediately unlink ephemeral 0600 auth.json right after initialize!
              unlinkTempAuthJsonImmediately()
            }
            if (userStopped || settler.isSettled()) return

            const approvalPolicy =
              !gated && permissionMode === "bypass"
                ? "never"
                : permissionMode === "auto"
                  ? "on-failure"
                  : "on-request"
            const threadRes = await rpc.sendRequest("thread/start", {
              cwd: worktreePath,
              ...(cleanModel && cleanModel.toLowerCase() !== "default" ? { model: cleanModel } : {}),
              approvalPolicy,
              mcp_servers: mcpCfg.codexMcpServers
            })
            activeThreadId =
              (typeof threadRes.result?.threadId === "string" && threadRes.result.threadId) ||
              (typeof threadRes.result?.thread?.id === "string" && threadRes.result.thread.id) ||
              threadId
            if (userStopped || settler.isSettled()) return

            const additionalContext = splitDesktopCodexAdditionalContext(instructions, 4000)
            const turnRes = await rpc.sendRequest("turn/start", {
              threadId: activeThreadId,
              input: [{ type: "text", text: String(payload.task) }],
              ...(cleanModel && cleanModel.toLowerCase() !== "default" ? { model: cleanModel } : {}),
              ...(payload.effort ? { reasoningEffort: String(payload.effort) } : {}),
              ...(Object.keys(additionalContext).length > 0 ? { additionalContext } : {})
            })
            activeTurnId =
              (typeof turnRes.result?.turnId === "string" && turnRes.result.turnId) ||
              (typeof turnRes.result?.turn?.id === "string" && turnRes.result.turn.id) ||
              turnId
            if ((userStopped || pendingStopBeforeTurnStart) && turnStarted && rpc && activeThreadId) {
              pendingStopBeforeTurnStart = false
              rpc.sendNotification("turn/interrupt", {
                threadId: activeThreadId,
                turnId: activeTurnId
              })
            }
          } catch (err) {
            if (!settler.isSettled()) {
              emitRaw(
                settler.settleOnAbort(
                  userStopped ? "stopped" : "failed",
                  userStopped ? "" : err instanceof Error ? err.message : String(err)
                )
              )
            }
            killDesktopChildGracefully(child)
          }
        })()
        return
      }

      // ACP harnesses (`gemini-acp`, `antigravity-acp`, strict generic `acp`)
      const acpNormalizer = createDesktopAcpNormalizer(harness, {
        provider: harness === "acp" ? "unknown" : provider === "openagents" ? "google" : provider,
        providerAccountId
      })
      let acpSessionId = ""
      let supportsAntigravitySystemAppend = false
      let sentInitialContext = false

      rpc = createDesktopJsonRpcLineTransport(
        child,
        (msg) => {
          for (const ev of acpNormalizer.push(msg)) emit(ev)
        },
        effectiveRpcTimeoutMs
      )

      turnHandle = {
        async approve(req) {
          const ticket = Number(req.ticket) || 0
          const answer = req.answer === true
          const pending = acpNormalizer.resolvePermissionRequest(ticket)
          emit({
            kind: "approval",
            approvalStatus: answer ? "approved" : "denied",
            ticket,
            text: String(req.why || ""),
            createdAtMs: Date.now()
          })
          if (!rpc || !pending) return
          if (!answer) {
            const rejectOpt = pending.options.find(
              (o) =>
                (req.option && o.optionId === String(req.option)) ||
                o.kind === "reject_once" ||
                o.kind === "reject_always"
            )
            if (rejectOpt) {
              rpc.sendResponse(pending.rpcId, {
                outcome: { outcome: "selected", optionId: rejectOpt.optionId }
              })
            } else {
              rpc.sendResponse(pending.rpcId, { outcome: { outcome: "cancelled" } })
            }
            return
          }
          const chosen =
            (req.option && pending.options.find((o) => o.optionId === String(req.option))) ||
            pending.options.find((o) => o.kind === "allow_once" || o.kind === "allow_always") ||
            pending.options[0]
          if (chosen) {
            rpc.sendResponse(pending.rpcId, {
              outcome: { outcome: "selected", optionId: chosen.optionId }
            })
          } else {
            rpc.sendResponse(pending.rpcId, { outcome: { outcome: "cancelled" } })
          }
        },
        async steer(req) {
          if (harness !== "antigravity-acp" || !rpc || !acpSessionId) return
          await rpc.sendRequest("session/prompt", {
            sessionId: acpSessionId,
            prompt: [{ type: "text", text: String(req.steer || "") }]
          })
        },
        async stop() {
          userStopped = true
          if (rpc && acpSessionId) {
            rpc.sendNotification("session/cancel", { sessionId: acpSessionId })
          }
          emitRaw(settler.settleOnAbort("stopped", ""))
          killDesktopChildGracefully(child)
        }
      }
      activeDesktopProviderTurns.set(threadId, turnHandle)

      child.on("error", (err) => {
        rpc.failAllPending(`Failed to spawn ${harness}: ${err.message}`)
        emitRaw(
          settler.settleOnAbort("failed", `Failed to spawn ${harness} (${binary}): ${err.message}`)
        )
        finish()
      })

      child.on("close", (code, signal) => {
        rpc.flushBuffer()
        rpc.failAllPending(`ACP process exited (code=${String(code)}, signal=${String(signal)})`)
        if (!settler.isSettled()) {
          const reason = userStopped ? "stopped" : code === 0 ? "process_exit" : "failed"
          emitRaw(
            settler.settleOnAbort(
              reason,
              userStopped
                ? ""
                : stderrTail.trim() || `ACP process (${harness}) exited unexpectedly (code=${String(code)}, signal=${String(signal)})`
            )
          )
        }
        finish()
      })

      void (async () => {
        try {
          const initRes = await rpc.sendRequest("initialize", {
            protocolVersion: 1,
            clientCapabilities: {}
          })
          // Strict ACP purity: vendor extension check ONLY for `antigravity-acp`, NEVER generic `acp`!
          if (harness === "antigravity-acp") {
            supportsAntigravitySystemAppend =
              initRes.result?.agentCapabilities?._meta?.antigravity?.systemPrompt?.append === true
          } else {
            supportsAntigravitySystemAppend = false
          }
          if (userStopped || settler.isSettled()) return

          const sessionNewParams = {
            cwd: worktreePath,
            mcpServers: mcpCfg.acpMcpServers
          }
          if (harness === "antigravity-acp" && supportsAntigravitySystemAppend && instructions) {
            sessionNewParams._meta = {
              antigravity: { systemPrompt: { append: instructions } }
            }
            sentInitialContext = true
          }
          const sessionRes = await rpc.sendRequest("session/new", sessionNewParams)
          acpSessionId =
            (typeof sessionRes.result?.sessionId === "string" && sessionRes.result.sessionId) ||
            threadId
          if (userStopped || settler.isSettled()) return

          const promptText =
            !sentInitialContext && instructions
              ? `${instructions}\n\n---\n\n${String(payload.task)}`
              : String(payload.task)
          sentInitialContext = true
          const promptRes = await rpc.sendRequest("session/prompt", {
            sessionId: acpSessionId,
            prompt: [{ type: "text", text: promptText }]
          })
          for (const ev of acpNormalizer.push(promptRes)) emit(ev)
        } catch (err) {
          if (!settler.isSettled()) {
            emitRaw(
              settler.settleOnAbort(
                userStopped ? "stopped" : "failed",
                userStopped ? "" : err instanceof Error ? err.message : String(err)
              )
            )
          }
          killDesktopChildGracefully(child)
        }
      })()
    })
  } catch (err) {
    cleanupTempFiles()
    if (!settler.isSettled()) {
      emitRaw(
        settler.settleOnAbort("failed", err instanceof Error ? err.message : String(err))
      )
    }
  } finally {
    cleanupTempFiles()
    await loopback.close()
  }

  // Capture per-turn hidden Git ref checkpoint asynchronously (best-effort) after local turn ends.
  let checkpointRef
  let gitCheckpoint
  if (worktreePath && threadId && turnId) {
    try {
      const cap = await wsCaptureGitCheckpointAtRoot(worktreePath, {
        threadId,
        turnId,
        isBaseline: false
      })
      if (cap.ok && cap.data && cap.data.status === "ready") {
        checkpointRef = cap.data.ref
        gitCheckpoint = {
          ref: cap.data.ref,
          ...(cap.data.baselineRef ? { baselineRef: cap.data.baselineRef } : {}),
          capturedAtMs: cap.data.capturedAtMs,
          status: "ready",
          source: "desktop_host",
          repos: cap.data.repos
        }
      }
    } catch {
      // Never fail a completed turn because of checkpoint capture
    }
  }

  const response = {
    ok: true,
    threadId,
    turnId,
    harness,
    provider,
    ...(runtimeId ? { runtimeId } : {}),
    ...(registryAgentId ? { registryAgentId } : {}),
    worktreePath: effectiveSpawnCwd,
    ...(checkpointRef ? { checkpointRef } : {}),
    ...(gitCheckpoint ? { gitCheckpoint } : {}),
    materializedFiles: materialized.written,
    events: collectedEvents
  }
  return {
    refused: false,
    status: "completed",
    exitCode: 0,
    signal: null,
    stdout: `${JSON.stringify(response)}\n`,
    stderr: "",
    truncated: false,
    durationMs: Date.now() - startedAt
  }
}

export const runBoundedCommand = (command, cwd, timeoutMs, maxCaptureBytes = MAX_OUTPUT_BYTES) =>
  new Promise((resolve) => {
    const startedAt = Date.now()
    const isWin = process.platform === "win32"
    const shell = isWin ? (process.env.COMSPEC || "cmd.exe") : "/bin/sh"
    const args = isWin ? ["/d", "/s", "/c", command] : ["-lc", command]

    let stdoutBytes = 0
    let stderrBytes = 0
    const stdoutChunks = []
    const stderrChunks = []
    let truncated = false
    let timedOut = false

    const child = spawn(shell, args, {
      cwd,
      detached: !isWin,
      stdio: ["ignore", "pipe", "pipe"],
      env: buildSanitizedDesktopChildEnv(process.env, {
        SSH_CONNECTION: "1"
      })
    })

    const killTree = (sig) => {
      try {
        if (!isWin && child.pid) process.kill(-child.pid, sig)
        else child.kill(sig)
      } catch {
        // already exited
      }
    }

    const timer = setTimeout(() => {
      timedOut = true
      killTree("SIGTERM")
      setTimeout(() => killTree("SIGKILL"), 2000).unref()
    }, timeoutMs)

    child.stdout.on("data", (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      if (stdoutBytes + buf.length <= maxCaptureBytes) {
        stdoutChunks.push(buf)
        stdoutBytes += buf.length
      } else {
        const remain = maxCaptureBytes - stdoutBytes
        if (remain > 0) {
          stdoutChunks.push(buf.subarray(0, remain))
          stdoutBytes += remain
        }
        truncated = true
      }
    })

    child.stderr.on("data", (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      if (stderrBytes + buf.length <= maxCaptureBytes) {
        stderrChunks.push(buf)
        stderrBytes += buf.length
      } else {
        const remain = maxCaptureBytes - stderrBytes
        if (remain > 0) {
          stderrChunks.push(buf.subarray(0, remain))
          stderrBytes += remain
        }
        truncated = true
      }
    })

    child.on("error", (err) => {
      clearTimeout(timer)
      resolve({
        status: "failed",
        exitCode: null,
        signal: null,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: `${Buffer.concat(stderrChunks).toString("utf8")}\n${err.message}`.trim(),
        truncated,
        durationMs: Date.now() - startedAt,
        error: err.message
      })
    })

    child.on("close", (code, signal) => {
      clearTimeout(timer)
      const stdout = Buffer.concat(stdoutChunks).toString("utf8")
      const stderr = Buffer.concat(stderrChunks).toString("utf8")
      if (timedOut) {
        resolve({
          status: "timeout",
          exitCode: code,
          signal: signal || "SIGTERM",
          stdout,
          stderr: `${stderr}\n[desktop-host-bridge: command timed out after ${timeoutMs}ms]`.trim(),
          truncated,
          durationMs: Date.now() - startedAt,
          error: `Command timed out after ${timeoutMs}ms`
        })
        return
      }
      resolve({
        status: "completed",
        exitCode: code,
        signal: signal || null,
        stdout,
        stderr,
        truncated,
        durationMs: Date.now() - startedAt
      })
    })
  })

/**
 * Uploads oversized desktop exec output (>256 KiB) to Convex File Storage via `events:generateUploadUrl`.
 */
export const uploadDesktopBlobToConvex = async ({
  convexUrl,
  generateUploadUrl,
  payload,
  contentType = "text/plain; charset=utf-8",
  fetchImpl = fetch
}) => {
  const rawUploadUrl = await generateUploadUrl()
  if (typeof rawUploadUrl !== "string" || rawUploadUrl.trim().length === 0) {
    throw new Error("events:generateUploadUrl returned empty URL")
  }
  const uploadUrl =
    rawUploadUrl.startsWith("http://") || rawUploadUrl.startsWith("https://")
      ? rawUploadUrl
      : `${convexUrl.replace(/\/+$/, "")}${rawUploadUrl.startsWith("/") ? "" : "/"}${rawUploadUrl}`

  const bytes = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), "utf8")
  const res = await fetchImpl(uploadUrl, {
    method: "POST",
    headers: { "content-type": contentType },
    body: new Uint8Array(bytes)
  })
  if (!res.ok) {
    throw new Error(`Convex storage upload failed (HTTP ${res.status})`)
  }
  const body = await res.json()
  if (!body || typeof body.storageId !== "string" || body.storageId.length === 0) {
    throw new Error("Convex storage upload response missing storageId")
  }
  return { storageId: body.storageId, byteLength: bytes.byteLength }
}

/**
 * Prepares a `desktop:completeExec` payload, automatically offloading >256 KiB stdout/stderr
 * to Convex File Storage (`stdoutStorageId`) so inline fields always respect Convex's 256 KiB cap.
 */
export const prepareCompleteExecPayload = async ({
  execId,
  result,
  convexUrl,
  generateUploadUrl,
  fetchImpl = fetch
}) => {
  const rawStdout = String(result.stdout || "")
  const rawStderr = String(result.stderr || "")
  const stdoutBytes = utf8ByteLength(rawStdout)
  const stderrBytes = utf8ByteLength(rawStderr)

  let inlineStdout = rawStdout
  let inlineStderr = rawStderr
  let stdoutStorageId = undefined
  let truncated = Boolean(result.truncated)

  if (stdoutBytes > MAX_OUTPUT_BYTES || stderrBytes > MAX_OUTPUT_BYTES) {
    const uploadAsJson = stderrBytes > MAX_OUTPUT_BYTES
    const blobContent = uploadAsJson
      ? JSON.stringify({ stdout: rawStdout, stderr: rawStderr })
      : rawStdout
    const contentType = uploadAsJson
      ? "application/json; charset=utf-8"
      : "text/plain; charset=utf-8"

    try {
      const uploaded = await uploadDesktopBlobToConvex({
        convexUrl,
        generateUploadUrl,
        payload: blobContent,
        contentType,
        fetchImpl
      })
      stdoutStorageId = uploaded.storageId
      if (stdoutBytes > MAX_OUTPUT_BYTES) {
        const notice = `\n[desktop-host-bridge: ${stdoutBytes} bytes offloaded to Convex storage ${uploaded.storageId}]`
        inlineStdout = `${sliceUtf8Bytes(rawStdout, Math.max(512, INLINE_PREVIEW_BYTES - utf8ByteLength(notice)))}${notice}`
      }
      if (stderrBytes > MAX_OUTPUT_BYTES) {
        const notice = `\n[desktop-host-bridge: ${stderrBytes} bytes offloaded to Convex storage ${uploaded.storageId}]`
        inlineStderr = `${sliceUtf8Bytes(rawStderr, Math.max(512, INLINE_PREVIEW_BYTES - utf8ByteLength(notice)))}${notice}`
      }
    } catch {
      // If storage upload fails, fall back safely to strict 256 KiB truncation so mutation never rejects
      if (stdoutBytes > MAX_OUTPUT_BYTES) {
        inlineStdout = sliceUtf8Bytes(rawStdout, MAX_OUTPUT_BYTES)
        truncated = true
      }
      if (stderrBytes > MAX_OUTPUT_BYTES) {
        inlineStderr = sliceUtf8Bytes(rawStderr, MAX_OUTPUT_BYTES)
        truncated = true
      }
    }
  }

  return {
    execId,
    status: result.status === "timeout" ? "timeout" : result.status === "failed" ? "failed" : "completed",
    exitCode: typeof result.exitCode === "number" ? result.exitCode : null,
    signal: typeof result.signal === "string" ? result.signal : null,
    stdout: inlineStdout,
    ...(stdoutStorageId ? { stdoutStorageId } : {}),
    stderr: inlineStderr,
    truncated,
    durationMs: typeof result.durationMs === "number" ? result.durationMs : 0,
    ...(result.error ? { error: String(result.error) } : {})
  }
}

const loadConvexModules = async () => {
  try {
    const [browserMod, serverMod] = await Promise.all([
      import("convex/browser"),
      import("convex/server")
    ])
    if (
      typeof browserMod.ConvexClient === "function" &&
      typeof serverMod.makeFunctionReference === "function"
    ) {
      return {
        ConvexClient: browserMod.ConvexClient,
        makeFunctionReference: serverMod.makeFunctionReference
      }
    }
    return null
  } catch {
    return null
  }
}

const writeStateFileIfConfigured = (opts, payload) => {
  if (!opts.stateFile) return
  fs.writeFileSync(opts.stateFile, JSON.stringify(payload, null, 2), { mode: 0o600 })
}

/**
 * Runs the reactive Convex WebSocket relay:
 *   - Single outbound WebSocket with auto-refreshing Option A1 RS256 JWT
 *   - `desktop:registerHost` + `desktop:issueGrant`
 *   - Periodic `desktop:heartbeatHost`
 *   - Live subscription to `desktop:pendingForHost` -> `desktop:claimExec` -> `desktop:completeExec`
 */
export const runConvexRelay = async ({
  opts,
  syncAuth,
  hostId,
  realRoots,
  generation,
  fetchImpl = fetch,
  createClientImpl = null,
  makeFunctionRefImpl = null,
  runCommandImpl = runBoundedCommand,
  chatHistoryOpts = undefined,
  worktreeOpts = undefined
}) => {
  let ConvexClientCtor = null
  let makeFnRef = makeFunctionRefImpl
  if (!createClientImpl || !makeFnRef) {
    const loaded = await loadConvexModules()
    if (!loaded) {
      return { started: false, reason: "convex_browser_unavailable" }
    }
    ConvexClientCtor = loaded.ConvexClient
    makeFnRef = makeFnRef || loaded.makeFunctionReference
  }

  let cachedToken = syncAuth.token
  let cachedExpiresAtMs = syncAuth.expiresAtMs
  let stopping = false

  const wsCtor = typeof globalThis.WebSocket === "function" ? globalThis.WebSocket : undefined
  const client = createClientImpl
    ? createClientImpl(syncAuth.convexUrl, {
        skipConvexDeploymentUrlCheck: true,
        unsavedChangesWarning: false,
        logger: false,
        ...(wsCtor ? { webSocketConstructor: wsCtor } : {})
      })
    : new ConvexClientCtor(syncAuth.convexUrl, {
        skipConvexDeploymentUrlCheck: true,
        unsavedChangesWarning: false,
        logger: false,
        ...(wsCtor ? { webSocketConstructor: wsCtor } : {})
      })

  const fetchFreshToken = async ({ forceRefreshToken } = {}) => {
    const now = Date.now()
    if (!forceRefreshToken && cachedToken && now < cachedExpiresAtMs - SYNC_TOKEN_REFRESH_LEEWAY_MS) {
      return cachedToken
    }
    const refreshed = await acquireSyncToken(opts, fetchImpl)
    if (!refreshed.ok) {
      console.warn(`[desktop-bridge] sync-token refresh failed (${refreshed.reason})`)
      return null
    }
    cachedToken = refreshed.token
    cachedExpiresAtMs = refreshed.expiresAtMs
    return cachedToken
  }

  let authResolve = null
  const initialAuthPromise = new Promise((resolve) => {
    authResolve = resolve
  })
  let authSettled = false
  client.setAuth(fetchFreshToken, (isAuthenticated) => {
    if (!authSettled) {
      authSettled = true
      authResolve?.(Boolean(isAuthenticated))
    } else if (!isAuthenticated && !stopping) {
      console.warn("[desktop-bridge] Convex auth dropped; awaiting JWT refresh…")
    }
  })

  const authOk = await Promise.race([
    initialAuthPromise,
    new Promise((resolve) => setTimeout(() => resolve(false), 12_000))
  ])
  if (!authOk) {
    await client.close().catch(() => undefined)
    return { started: false, reason: "convex_auth_failed" }
  }

  const refRegisterHost = makeFnRef("desktop:registerHost")
  const refHeartbeatHost = makeFnRef("desktop:heartbeatHost")
  const refIssueGrant = makeFnRef("desktop:issueGrant")
  const refRevokeHost = makeFnRef("desktop:revokeHost")
  const refPendingForHost = makeFnRef("desktop:pendingForHost")
  const refClaimExec = makeFnRef("desktop:claimExec")
  const refCompleteExec = makeFnRef("desktop:completeExec")
  const refGenerateUploadUrl = makeFnRef("events:generateUploadUrl")
  const refSyncLocalDiscovered = makeFnRef("providerAccounts:syncLocalDiscovered")

  const maxRuns = Math.max(1, Math.min(16, Number(opts.maxRuns) || computeDefaultMaxRuns()))
  const collectCapabilities = createHostTelemetryCollector(realRoots, maxRuns, {
    allowChatHistory: Boolean(opts.allowChatHistory),
    hostId,
    hostLabel: opts.label
  })
  const managedWorktreeRoot = resolveManagedWorktreeRoot(worktreeOpts)
  const grantWorkspaceRoots = realRoots.includes(managedWorktreeRoot)
    ? realRoots
    : [...realRoots, managedWorktreeRoot]
  const admittedWorktreeRoots = new Set()
  let activeExecCount = 0
  let lastDiscoveredFingerprint = ""

  const syncDiscoveredLocalAccountsConvex = async () => {
    try {
      const discovered = probeLocalProviderClis({
        hostId,
        hostLabel: opts.label
      })
      const payloadAccounts = discovered.accounts.map((a) => ({
        providerAccountId: a.providerAccountId,
        provider: a.provider,
        label: a.label,
        identitySummary: a.identitySummary,
        availableModels: a.availableModels,
        status: a.status,
        ...(a.statusDetail ? { statusDetail: a.statusDetail } : {})
      }))
      const fingerprint = JSON.stringify(payloadAccounts)
      if (fingerprint === lastDiscoveredFingerprint) return
      await client.mutation(refSyncLocalDiscovered, {
        desktopHostId: hostId,
        hostLabel: opts.label,
        accounts: payloadAccounts
      })
      lastDiscoveredFingerprint = fingerprint
    } catch {
      // Non-fatal: older deployments or transient errors must never block host registration.
    }
  }

  await collectCapabilities.refreshLocalModels?.().catch(() => undefined)
  const hostDoc = await client.mutation(refRegisterHost, {
    hostId,
    label: opts.label,
    hostname: os.hostname(),
    platform: process.platform,
    arch: process.arch,
    generation,
    workspaceRoots: grantWorkspaceRoots,
    capabilities: collectCapabilities(0)
  })

  const grantDoc = await client.mutation(refIssueGrant, {
    hostId,
    rights: ["terminal"],
    workspaceRoots: grantWorkspaceRoots,
    ttlSeconds: opts.ttlSeconds
  })

  await syncDiscoveredLocalAccountsConvex()

  let currentEpoch = typeof grantDoc?.epoch === "number" ? grantDoc.epoch : (hostDoc?.epoch ?? 1)
  const activeGrantId = grantDoc.grantId
  const activeGrantEpoch = grantDoc.epoch

  writeStateFileIfConfigured(opts, {
    transport: "convex",
    convexUrl: syncAuth.convexUrl,
    hostId,
    grantId: activeGrantId,
    epoch: currentEpoch,
    origin: opts.origin,
    workspaceRoots: realRoots,
    startedAtMs: Date.now()
  })

  console.log(
    `[desktop-bridge] connected (convex) url=${syncAuth.convexUrl} host=${hostId.slice(0, 16)}… grant=${activeGrantId} epoch=${currentEpoch}`
  )
  console.log(`[desktop-bridge] admitted NIP-WS roots: ${realRoots.join(", ")}`)
  if (opts.allowChatHistory) {
    console.log(`[desktop-bridge] opt-in read-only chat history enabled (${DESKTOP_CHATS_CAPABILITY})`)
  }

  let unsubPending = null
  let doneResolve = null
  const donePromise = new Promise((resolve) => {
    doneResolve = resolve
  })

  const publishHeartbeat = async () => {
    if (stopping) return
    try {
      await collectCapabilities.refreshLocalModels?.().catch(() => undefined)
      const hb = await client.mutation(refHeartbeatHost, {
        hostId,
        capabilities: collectCapabilities(activeExecCount)
      })
      if (hb && typeof hb.epoch === "number" && hb.epoch > currentEpoch) {
        console.log(
          `[desktop-bridge] host epoch bumped remotely (${currentEpoch} -> ${hb.epoch}); local grant ${activeGrantId} revoked.`
        )
        currentEpoch = hb.epoch
      }
      await syncDiscoveredLocalAccountsConvex()
    } catch (err) {
      if (!stopping) {
        console.warn(
          `[desktop-bridge] heartbeatHost failed:`,
          err instanceof Error ? err.message : String(err)
        )
      }
    }
  }

  const heartbeatTimer = setInterval(() => {
    void publishHeartbeat()
  }, opts.heartbeatMs)
  heartbeatTimer.unref?.()

  const cleanupAndStop = async (reason, exitProcess = false) => {
    if (stopping) return
    stopping = true
    clearInterval(heartbeatTimer)
    await defaultDesktopPtyManager.disposeAll().catch(() => undefined)
    try {
      if (typeof unsubPending === "function") unsubPending()
      else if (unsubPending && typeof unsubPending.unsubscribe === "function") unsubPending.unsubscribe()
    } catch {
      // ignore
    }
    try {
      await client.mutation(refRevokeHost, { hostId, reason })
    } catch {
      // best-effort revoke on exit
    }
    await client.close().catch(() => undefined)
    doneResolve?.()
    if (exitProcess) {
      process.exit(0)
    }
  }

  const onSigInt = () => {
    console.log("\n[desktop-bridge] SIGINT received — revoking NIP-HOST grant and closing Convex socket…")
    void cleanupAndStop("desktop-bridge shutdown (SIGINT)", true)
  }
  const onSigTerm = () => {
    console.log("\n[desktop-bridge] SIGTERM received — revoking NIP-HOST grant and closing Convex socket…")
    void cleanupAndStop("desktop-bridge shutdown (SIGTERM)", true)
  }
  process.on("SIGINT", onSigInt)
  process.on("SIGTERM", onSigTerm)

  const seenExecIds = new Set()
  const execQueue = []
  let inFlightWorkers = 0

  const pumpQueue = () => {
    while (!stopping && inFlightWorkers < maxRuns && execQueue.length > 0) {
      const nextExec = execQueue.shift()
      if (!nextExec) break
      inFlightWorkers += 1
      void processExec(nextExec)
        .catch((err) => {
          console.error(
            `[desktop-bridge] exec processing error:`,
            err instanceof Error ? err.message : String(err)
          )
        })
        .finally(() => {
          inFlightWorkers = Math.max(0, inFlightWorkers - 1)
          if (opts.once && inFlightWorkers === 0 && execQueue.length === 0) {
            void cleanupAndStop("desktop-bridge --once completed", false)
          } else {
            pumpQueue()
          }
        })
    }
  }

  const processExec = async (exec) => {
    if (stopping || !exec || !exec.execId) return
    const execId = exec.execId

    let claimed
    try {
      claimed = await client.mutation(refClaimExec, { execId, claimedBy: hostId })
    } catch (err) {
      // Another worker claimed it or epoch became stale
      console.warn(
        `[desktop-bridge] claimExec skipped exec=${execId}:`,
        err instanceof Error ? err.message : String(err)
      )
      return
    }

    const req = claimed || exec
    // Independent desktop-side NIP-HOST + NIP-WS verification before executing anything
    if (req.grantId !== activeGrantId || req.epoch !== activeGrantEpoch || currentEpoch !== activeGrantEpoch) {
      await client.mutation(refCompleteExec, {
        execId,
        status: "refused",
        refusalCode: currentEpoch !== activeGrantEpoch ? "revoked" : "stale_epoch",
        error: "Desktop host refused request: grant or epoch mismatch."
      })
      return
    }

    // Intercept opt-in read-only __oa_chats__ commands strictly in-process BEFORE NIP-WS cwd check and BEFORE any shell spawn
    const chatsOutcome = executeDesktopChatsCommand(req.command, {
      allowChatHistory: Boolean(opts.allowChatHistory),
      chatHistoryOpts
    })
    if (chatsOutcome !== null) {
      if (chatsOutcome.refused) {
        console.warn(`[desktop-bridge] REFUSED ${chatsOutcome.refusalCode} exec=${execId}`)
        try {
          await client.mutation(refCompleteExec, {
            execId,
            status: "refused",
            refusalCode: chatsOutcome.refusalCode,
            error: chatsOutcome.error
          })
        } catch {
          await client.mutation(refCompleteExec, {
            execId,
            status: "refused",
            refusalCode: "forbidden",
            error: chatsOutcome.error
          })
        }
        return
      }
      console.log(
        `[desktop-bridge] CHATS (convex) exec=${execId} exit=${String(chatsOutcome.exitCode)} duration=${chatsOutcome.durationMs}ms`
      )
      const payload = await prepareCompleteExecPayload({
        execId,
        result: chatsOutcome,
        convexUrl: syncAuth.convexUrl,
        generateUploadUrl: () => client.mutation(refGenerateUploadUrl, {}),
        fetchImpl
      })
      await client.mutation(refCompleteExec, payload)
      return
    }

    // Intercept isolated per-thread __oa_worktree__ commands strictly in-process BEFORE NIP-WS cwd check and BEFORE any shell spawn
    const worktreeOutcome = await executeDesktopWorktreeCommand(req.command, {
      realRoots,
      worktreeOpts,
      onAdmitWorktree: (wtRealPath) => {
        admittedWorktreeRoots.add(wtRealPath)
      },
      onRevokeWorktree: (wtRealPath) => {
        admittedWorktreeRoots.delete(wtRealPath)
      }
    })
    if (worktreeOutcome !== null) {
      console.log(
        `[desktop-bridge] WORKTREE (convex) exec=${execId} exit=${String(worktreeOutcome.exitCode)} duration=${worktreeOutcome.durationMs}ms`
      )
      const payload = await prepareCompleteExecPayload({
        execId,
        result: worktreeOutcome,
        convexUrl: syncAuth.convexUrl,
        generateUploadUrl: () => client.mutation(refGenerateUploadUrl, {}),
        fetchImpl
      })
      await client.mutation(refCompleteExec, payload)
      return
    }

    // Intercept read-only __oa_workspace__ commands strictly in-process BEFORE NIP-WS cwd check and BEFORE any shell spawn
    const workspaceOutcome = await executeDesktopWorkspaceCommand(req.command, {
      realRoots,
      admittedWorktreeRoots,
      worktreeOpts
    })
    if (workspaceOutcome !== null) {
      console.log(
        `[desktop-bridge] WORKSPACE (convex) exec=${execId} exit=${String(workspaceOutcome.exitCode)} duration=${workspaceOutcome.durationMs}ms`
      )
      const payload = await prepareCompleteExecPayload({
        execId,
        result: workspaceOutcome,
        convexUrl: syncAuth.convexUrl,
        generateUploadUrl: () => client.mutation(refGenerateUploadUrl, {}),
        fetchImpl
      })
      await client.mutation(refCompleteExec, payload)
      return
    }

    // Intercept Cloud ↔ Local __oa_handoff__ git snapshot/apply commands strictly in-process BEFORE NIP-WS cwd check and BEFORE any shell spawn
    const handoffOutcome = await executeDesktopHandoffCommand(req.command, {
      realRoots,
      admittedWorktreeRoots,
      worktreeOpts,
      onAdmitWorktree: (wtRealPath) => {
        admittedWorktreeRoots.add(wtRealPath)
      }
    })
    if (handoffOutcome !== null) {
      console.log(
        `[desktop-bridge] HANDOFF (convex) exec=${execId} exit=${String(handoffOutcome.exitCode)} duration=${handoffOutcome.durationMs}ms`
      )
      const payload = await prepareCompleteExecPayload({
        execId,
        result: handoffOutcome,
        convexUrl: syncAuth.convexUrl,
        generateUploadUrl: () => client.mutation(refGenerateUploadUrl, {}),
        fetchImpl
      })
      await client.mutation(refCompleteExec, payload)
      return
    }

    // Intercept interactive __oa_pty__ commands strictly in-process BEFORE NIP-WS cwd check and BEFORE any shell spawn
    const ptyOutcome = await executeDesktopPtyCommand(req.command, {
      realRoots,
      admittedWorktreeRoots,
      worktreeOpts
    })
    if (ptyOutcome !== null) {
      const payload = await prepareCompleteExecPayload({
        execId,
        result: ptyOutcome,
        convexUrl: syncAuth.convexUrl,
        generateUploadUrl: () => client.mutation(refGenerateUploadUrl, {}),
        fetchImpl
      })
      await client.mutation(refCompleteExec, payload)
      return
    }

    // Intercept loopback-only __oa_preview__ commands strictly in-process BEFORE NIP-WS cwd check and BEFORE any shell spawn (#35)
    const previewOutcome = await executeDesktopPreviewCommand(req.command, { fetchImpl })
    if (previewOutcome !== null) {
      console.log(
        `[desktop-bridge] PREVIEW (convex) exec=${execId} exit=${String(previewOutcome.exitCode)} duration=${previewOutcome.durationMs}ms`
      )
      const payload = await prepareCompleteExecPayload({
        execId,
        result: previewOutcome,
        convexUrl: syncAuth.convexUrl,
        generateUploadUrl: () => client.mutation(refGenerateUploadUrl, {}),
        fetchImpl
      })
      await client.mutation(refCompleteExec, payload)
      return
    }

    // Intercept managed ACP Registry install/probe __oa_acp_runtime__ commands strictly in-process (#44)
    const acpRuntimeOutcome = await executeDesktopAcpRuntimeCommand(req.command, { fetchImpl })
    if (acpRuntimeOutcome !== null) {
      console.log(
        `[desktop-bridge] ACP_RUNTIME (convex) exec=${execId} exit=${String(acpRuntimeOutcome.exitCode)} duration=${acpRuntimeOutcome.durationMs}ms`
      )
      const payload = await prepareCompleteExecPayload({
        execId,
        result: acpRuntimeOutcome,
        convexUrl: syncAuth.convexUrl,
        generateUploadUrl: () => client.mutation(refGenerateUploadUrl, {}),
        fetchImpl
      })
      await client.mutation(refCompleteExec, payload)
      return
    }

    // Intercept multi-provider local __oa_provider_turn__ commands strictly in-process BEFORE shell spawn (#28)
    const providerTurnOutcome = await executeDesktopProviderTurnCommand(req.command, {
      realRoots,
      admittedWorktreeRoots,
      worktreeOpts,
      onAdmitWorktree: (wtRealPath) => {
        admittedWorktreeRoots.add(wtRealPath)
      },
      onRevokeWorktree: (wtRealPath) => {
        admittedWorktreeRoots.delete(wtRealPath)
      },
      bridgeOpts: opts,
      fetchImpl
    })
    if (providerTurnOutcome !== null) {
      if (providerTurnOutcome.refused) {
        await client.mutation(refCompleteExec, {
          execId,
          status: "refused",
          refusalCode: providerTurnOutcome.refusalCode || "forbidden",
          error: providerTurnOutcome.error || "Refused local provider turn."
        })
        return
      }
      console.log(
        `[desktop-bridge] PROVIDER_TURN (convex) exec=${execId} exit=${String(providerTurnOutcome.exitCode)} duration=${providerTurnOutcome.durationMs}ms`
      )
      const payload = await prepareCompleteExecPayload({
        execId,
        result: providerTurnOutcome,
        convexUrl: syncAuth.convexUrl,
        generateUploadUrl: () => client.mutation(refGenerateUploadUrl, {}),
        fetchImpl
      })
      await client.mutation(refCompleteExec, payload)
      return
    }

    const effectiveRoots =
      admittedWorktreeRoots.size > 0 ? [...realRoots, ...admittedWorktreeRoots] : realRoots
    const pathCheck = isRealPathAllowed(req.cwd, effectiveRoots)
    if (!pathCheck.ok) {
      console.warn(`[desktop-bridge] REFUSED outside_workspace exec=${execId} cwd=${req.cwd}`)
      await client.mutation(refCompleteExec, {
        execId,
        status: "refused",
        refusalCode: "outside_workspace",
        error: `Desktop host refused cwd outside admitted NIP-WS workspace roots: ${req.cwd}`
      })
      return
    }

    activeExecCount += 1
    if (!opts.once) void publishHeartbeat()
    let result
    try {
      console.log(
        `[desktop-bridge] EXEC (convex) exec=${execId} active=${activeExecCount}/${maxRuns} cwd=${pathCheck.realTarget} cmd=${String(req.command || "").slice(0, 120)}`
      )
      result = await runCommandImpl(
        req.command,
        pathCheck.realTarget,
        req.timeoutMs || 60_000,
        MAX_CONVEX_CAPTURE_BYTES
      )
      console.log(
        `[desktop-bridge] DONE (convex) exec=${execId} status=${result.status} exit=${String(result.exitCode)} duration=${result.durationMs}ms`
      )
    } finally {
      activeExecCount = Math.max(0, activeExecCount - 1)
      if (!opts.once) void publishHeartbeat()
    }

    const payload = await prepareCompleteExecPayload({
      execId,
      result,
      convexUrl: syncAuth.convexUrl,
      generateUploadUrl: () => client.mutation(refGenerateUploadUrl, {}),
      fetchImpl
    })
    await client.mutation(refCompleteExec, payload)
  }

  unsubPending = client.onUpdate(
    refPendingForHost,
    { hostId, limit: 20 },
    (pendingList) => {
      if (stopping) return
      const items = Array.isArray(pendingList) ? pendingList : []
      for (const exec of items) {
        if (!exec || typeof exec.execId !== "string") continue
        if (seenExecIds.has(exec.execId)) continue
        seenExecIds.add(exec.execId)
        execQueue.push(exec)
      }
      pumpQueue()
      if (opts.once && items.length === 0 && inFlightWorkers === 0 && execQueue.length === 0) {
        void cleanupAndStop("desktop-bridge --once idle", false)
      }
    },
    (err) => {
      if (!stopping) {
        console.error(
          "[desktop-bridge] pendingForHost subscription error:",
          err instanceof Error ? err.message : String(err)
        )
      }
    }
  )

  await donePromise
  process.removeListener("SIGINT", onSigInt)
  process.removeListener("SIGTERM", onSigTerm)
  return { started: true, hostId, grantId: activeGrantId, epoch: currentEpoch }
}

/**
 * Legacy / fallback HTTP long-poll relay (`/api/desktop/hosts/:id/poll`).
 */
export const runHttpLongPollRelay = async ({
  opts,
  hostId,
  realRoots,
  generation,
  fetchImpl = fetch,
  runCommandImpl = runBoundedCommand,
  chatHistoryOpts = undefined,
  worktreeOpts = undefined
}) => {
  const maxRuns = Math.max(1, Math.min(16, Number(opts.maxRuns) || computeDefaultMaxRuns()))
  const collectCapabilities = createHostTelemetryCollector(realRoots, maxRuns, {
    allowChatHistory: Boolean(opts.allowChatHistory),
    hostId,
    hostLabel: opts.label
  })
  const managedWorktreeRoot = resolveManagedWorktreeRoot(worktreeOpts)
  const grantWorkspaceRoots = realRoots.includes(managedWorktreeRoot)
    ? realRoots
    : [...realRoots, managedWorktreeRoot]
  const admittedWorktreeRoots = new Set()
  await collectCapabilities.refreshLocalModels?.().catch(() => undefined)
  const reg = await apiJson(
    opts,
    "POST",
    "/api/desktop/hosts/register",
    {
      hostId,
      label: opts.label,
      hostname: os.hostname(),
      platform: process.platform,
      arch: process.arch,
      generation,
      workspaceRoots: grantWorkspaceRoots,
      capabilities: collectCapabilities(0)
    },
    fetchImpl
  )
  if (!reg.ok || !reg.body?.host) {
    throw new Error(`registration failed (${reg.status}): ${JSON.stringify(reg.body)}`)
  }

  const grantRes = await apiJson(
    opts,
    "POST",
    `/api/desktop/hosts/${encodeURIComponent(hostId)}/grants`,
    {
      rights: ["terminal"],
      workspaceRoots: grantWorkspaceRoots,
      ttlSeconds: opts.ttlSeconds
    },
    fetchImpl
  )
  if (!grantRes.ok || !grantRes.body?.grant) {
    throw new Error(`grant issuance failed (${grantRes.status}): ${JSON.stringify(grantRes.body)}`)
  }

  const activeGrant = grantRes.body.grant
  let currentEpoch = activeGrant.epoch
  let stopping = false
  let lastHttpDiscoveredFingerprint = ""
  let lastHttpDiscoveredAtMs = 0

  // Passively sync local CLI provider discovery metadata in HTTP mode with fingerprint caching (non-fatal).
  const syncDiscoveredLocalAccountsHttp = async () => {
    try {
      const discovered = probeLocalProviderClis({
        hostId,
        hostLabel: opts.label
      })
      const payloadAccounts = discovered.accounts.map((a) => ({
        providerAccountId: a.providerAccountId,
        provider: a.provider,
        label: a.label,
        identitySummary: a.identitySummary,
        availableModels: a.availableModels,
        status: a.status,
        ...(a.statusDetail ? { statusDetail: a.statusDetail } : {})
      }))
      lastHttpDiscoveredAtMs = Date.now()
      const fingerprint = JSON.stringify(payloadAccounts)
      if (fingerprint === lastHttpDiscoveredFingerprint) return
      const res = await apiJson(
        opts,
        "POST",
        "/api/provider-accounts/local-discovered",
        {
          desktopHostId: hostId,
          hostLabel: opts.label,
          accounts: payloadAccounts
        },
        fetchImpl
      )
      if (res.ok) {
        lastHttpDiscoveredFingerprint = fingerprint
      }
    } catch {
      // Non-fatal: never block HTTP relay startup or polling if provider-accounts route is unavailable.
    }
  }

  await syncDiscoveredLocalAccountsHttp()

  writeStateFileIfConfigured(opts, {
    transport: "http",
    hostId,
    grantId: activeGrant.id,
    epoch: currentEpoch,
    origin: opts.origin,
    workspaceRoots: realRoots,
    startedAtMs: Date.now()
  })

  console.log(
    `[desktop-bridge] connected (http) origin=${opts.origin} host=${hostId.slice(0, 16)}… grant=${activeGrant.id} epoch=${currentEpoch}`
  )
  console.log(`[desktop-bridge] admitted NIP-WS roots: ${realRoots.join(", ")}`)
  if (opts.allowChatHistory) {
    console.log(`[desktop-bridge] opt-in read-only chat history enabled (${DESKTOP_CHATS_CAPABILITY})`)
  }

  const shutdown = async (sig) => {
    if (stopping) return
    stopping = true
    console.log(`\n[desktop-bridge] ${sig} received — revoking NIP-HOST grant and bumping epoch…`)
    try {
      await apiJson(
        opts,
        "POST",
        `/api/desktop/hosts/${encodeURIComponent(hostId)}/revoke`,
        { reason: `desktop-bridge shutdown (${sig})` },
        fetchImpl
      )
    } catch {
      // best-effort revoke on exit
    }
    process.exit(0)
  }
  const onSigInt = () => void shutdown("SIGINT")
  const onSigTerm = () => void shutdown("SIGTERM")
  process.on("SIGINT", onSigInt)
  process.on("SIGTERM", onSigTerm)

  let backoffMs = 1000
  const discoveryResyncIntervalMs = Math.max(5_000, Number(opts.heartbeatMs) || 30_000)
  try {
    while (!stopping) {
      if (!opts.once && Date.now() - lastHttpDiscoveredAtMs >= discoveryResyncIntervalMs) {
        await syncDiscoveredLocalAccountsHttp()
      }
      try {
        const poll = await apiJson(
          opts,
          "GET",
          `/api/desktop/hosts/${encodeURIComponent(hostId)}/poll?waitMs=${opts.pollWaitMs}`,
          undefined,
          fetchImpl
        )
        if (!poll.ok) {
          console.error(`[desktop-bridge] poll failed (${poll.status}):`, poll.body)
          if (opts.once) break
          await new Promise((r) => setTimeout(r, backoffMs))
          backoffMs = Math.min(15_000, backoffMs * 2)
          continue
        }
        backoffMs = 1000

        if (typeof poll.body?.epoch === "number" && poll.body.epoch > currentEpoch) {
          console.log(
            `[desktop-bridge] host epoch bumped remotely (${currentEpoch} -> ${poll.body.epoch}); local grant ${activeGrant.id} revoked.`
          )
          currentEpoch = poll.body.epoch
        }

        const req = poll.body?.request
        if (!req) {
          if (opts.once) break
          continue
        }

        // Independent desktop-side NIP-HOST + NIP-WS verification before executing anything
        if (req.grantId !== activeGrant.id || req.epoch !== activeGrant.epoch || currentEpoch !== activeGrant.epoch) {
          await apiJson(
            opts,
            "POST",
            `/api/desktop/hosts/${encodeURIComponent(hostId)}/results/${encodeURIComponent(req.requestId)}`,
            {
              status: "refused",
              refusalCode: currentEpoch !== activeGrant.epoch ? "revoked" : "stale_epoch",
              error: "Desktop host refused request: grant or epoch mismatch."
            },
            fetchImpl
          )
          if (opts.once) break
          continue
        }

        // Intercept opt-in read-only __oa_chats__ commands strictly in-process BEFORE NIP-WS cwd check and BEFORE any shell spawn
        const chatsOutcome = executeDesktopChatsCommand(req.command, {
          allowChatHistory: Boolean(opts.allowChatHistory),
          chatHistoryOpts
        })
        if (chatsOutcome !== null) {
          if (chatsOutcome.refused) {
            console.warn(`[desktop-bridge] REFUSED ${chatsOutcome.refusalCode} req=${req.requestId}`)
            const refRes = await apiJson(
              opts,
              "POST",
              `/api/desktop/hosts/${encodeURIComponent(hostId)}/results/${encodeURIComponent(req.requestId)}`,
              {
                status: "refused",
                refusalCode: chatsOutcome.refusalCode,
                error: chatsOutcome.error
              },
              fetchImpl
            )
            if (!refRes.ok && refRes.status === 400) {
              await apiJson(
                opts,
                "POST",
                `/api/desktop/hosts/${encodeURIComponent(hostId)}/results/${encodeURIComponent(req.requestId)}`,
                {
                  status: "refused",
                  refusalCode: "forbidden",
                  error: chatsOutcome.error
                },
                fetchImpl
              )
            }
          } else {
            console.log(
              `[desktop-bridge] CHATS (http) req=${req.requestId} exit=${String(chatsOutcome.exitCode)} duration=${chatsOutcome.durationMs}ms`
            )
            await apiJson(
              opts,
              "POST",
              `/api/desktop/hosts/${encodeURIComponent(hostId)}/results/${encodeURIComponent(req.requestId)}`,
              {
                status: chatsOutcome.status,
                exitCode: chatsOutcome.exitCode,
                signal: chatsOutcome.signal,
                stdout: chatsOutcome.stdout,
                stderr: chatsOutcome.stderr,
                truncated: chatsOutcome.truncated,
                durationMs: chatsOutcome.durationMs
              },
              fetchImpl
            )
          }
          if (opts.once) break
          continue
        }

        // Intercept isolated per-thread __oa_worktree__ commands strictly in-process BEFORE NIP-WS cwd check and BEFORE any shell spawn
        const worktreeOutcome = await executeDesktopWorktreeCommand(req.command, {
          realRoots,
          worktreeOpts,
          onAdmitWorktree: (wtRealPath) => {
            admittedWorktreeRoots.add(wtRealPath)
          },
          onRevokeWorktree: (wtRealPath) => {
            admittedWorktreeRoots.delete(wtRealPath)
          }
        })
        if (worktreeOutcome !== null) {
          console.log(
            `[desktop-bridge] WORKTREE (http) req=${req.requestId} exit=${String(worktreeOutcome.exitCode)} duration=${worktreeOutcome.durationMs}ms`
          )
          await apiJson(
            opts,
            "POST",
            `/api/desktop/hosts/${encodeURIComponent(hostId)}/results/${encodeURIComponent(req.requestId)}`,
            {
              status: worktreeOutcome.status,
              exitCode: worktreeOutcome.exitCode,
              signal: worktreeOutcome.signal,
              stdout: worktreeOutcome.stdout,
              stderr: worktreeOutcome.stderr,
              truncated: worktreeOutcome.truncated,
              durationMs: worktreeOutcome.durationMs
            },
            fetchImpl
          )
          if (opts.once) break
          continue
        }

        // Intercept read-only __oa_workspace__ commands strictly in-process BEFORE NIP-WS cwd check and BEFORE any shell spawn
        const workspaceOutcome = await executeDesktopWorkspaceCommand(req.command, {
          realRoots,
          admittedWorktreeRoots,
          worktreeOpts
        })
        if (workspaceOutcome !== null) {
          console.log(
            `[desktop-bridge] WORKSPACE (http) req=${req.requestId} exit=${String(workspaceOutcome.exitCode)} duration=${workspaceOutcome.durationMs}ms`
          )
          await apiJson(
            opts,
            "POST",
            `/api/desktop/hosts/${encodeURIComponent(hostId)}/results/${encodeURIComponent(req.requestId)}`,
            {
              status: workspaceOutcome.status,
              exitCode: workspaceOutcome.exitCode,
              signal: workspaceOutcome.signal,
              stdout: workspaceOutcome.stdout,
              stderr: workspaceOutcome.stderr,
              truncated: workspaceOutcome.truncated,
              durationMs: workspaceOutcome.durationMs
            },
            fetchImpl
          )
          if (opts.once) break
          continue
        }

        // Intercept Cloud ↔ Local __oa_handoff__ git snapshot/apply commands strictly in-process BEFORE NIP-WS cwd check and BEFORE any shell spawn
        const handoffOutcome = await executeDesktopHandoffCommand(req.command, {
          realRoots,
          admittedWorktreeRoots,
          worktreeOpts,
          onAdmitWorktree: (wtRealPath) => {
            admittedWorktreeRoots.add(wtRealPath)
          }
        })
        if (handoffOutcome !== null) {
          console.log(
            `[desktop-bridge] HANDOFF (http) req=${req.requestId} exit=${String(handoffOutcome.exitCode)} duration=${handoffOutcome.durationMs}ms`
          )
          await apiJson(
            opts,
            "POST",
            `/api/desktop/hosts/${encodeURIComponent(hostId)}/results/${encodeURIComponent(req.requestId)}`,
            {
              status: handoffOutcome.status,
              exitCode: handoffOutcome.exitCode,
              signal: handoffOutcome.signal,
              stdout: handoffOutcome.stdout,
              stderr: handoffOutcome.stderr,
              truncated: handoffOutcome.truncated,
              durationMs: handoffOutcome.durationMs
            },
            fetchImpl
          )
          if (opts.once) break
          continue
        }

        // Intercept interactive __oa_pty__ commands strictly in-process BEFORE NIP-WS cwd check and BEFORE any shell spawn
        const ptyOutcome = await executeDesktopPtyCommand(req.command, {
          realRoots,
          admittedWorktreeRoots,
          worktreeOpts
        })
        if (ptyOutcome !== null) {
          await apiJson(
            opts,
            "POST",
            `/api/desktop/hosts/${encodeURIComponent(hostId)}/results/${encodeURIComponent(req.requestId)}`,
            {
              status: ptyOutcome.status,
              exitCode: ptyOutcome.exitCode,
              signal: ptyOutcome.signal,
              stdout: ptyOutcome.stdout,
              stderr: ptyOutcome.stderr,
              truncated: ptyOutcome.truncated,
              durationMs: ptyOutcome.durationMs
            },
            fetchImpl
          )
          if (opts.once) break
          continue
        }

        // Intercept loopback-only __oa_preview__ commands strictly in-process BEFORE NIP-WS cwd check and BEFORE any shell spawn (#35)
        const previewOutcome = await executeDesktopPreviewCommand(req.command, { fetchImpl })
        if (previewOutcome !== null) {
          console.log(
            `[desktop-bridge] PREVIEW (http) req=${req.requestId} exit=${String(previewOutcome.exitCode)} duration=${previewOutcome.durationMs}ms`
          )
          await apiJson(
            opts,
            "POST",
            `/api/desktop/hosts/${encodeURIComponent(hostId)}/results/${encodeURIComponent(req.requestId)}`,
            {
              status: previewOutcome.status,
              exitCode: previewOutcome.exitCode,
              signal: previewOutcome.signal,
              stdout: previewOutcome.stdout,
              stderr: previewOutcome.stderr,
              truncated: previewOutcome.truncated,
              durationMs: previewOutcome.durationMs
            },
            fetchImpl
          )
          if (opts.once) break
          continue
        }

        // Intercept managed ACP Registry install/probe __oa_acp_runtime__ commands strictly in-process (#44)
        const acpRuntimeOutcome = await executeDesktopAcpRuntimeCommand(req.command, { fetchImpl })
        if (acpRuntimeOutcome !== null) {
          console.log(
            `[desktop-bridge] ACP_RUNTIME (http) req=${req.requestId} exit=${String(acpRuntimeOutcome.exitCode)} duration=${acpRuntimeOutcome.durationMs}ms`
          )
          await apiJson(
            opts,
            "POST",
            `/api/desktop/hosts/${encodeURIComponent(hostId)}/results/${encodeURIComponent(req.requestId)}`,
            {
              status: acpRuntimeOutcome.status,
              exitCode: acpRuntimeOutcome.exitCode,
              signal: acpRuntimeOutcome.signal,
              stdout: acpRuntimeOutcome.stdout,
              stderr: acpRuntimeOutcome.stderr,
              truncated: acpRuntimeOutcome.truncated,
              durationMs: acpRuntimeOutcome.durationMs
            },
            fetchImpl
          )
          if (opts.once) break
          continue
        }

        // Intercept multi-provider local __oa_provider_turn__ commands strictly in-process BEFORE shell spawn (#28)
        const providerTurnOutcome = await executeDesktopProviderTurnCommand(req.command, {
          realRoots,
          admittedWorktreeRoots,
          worktreeOpts,
          onAdmitWorktree: (wtRealPath) => {
            admittedWorktreeRoots.add(wtRealPath)
          },
          onRevokeWorktree: (wtRealPath) => {
            admittedWorktreeRoots.delete(wtRealPath)
          },
          bridgeOpts: opts,
          fetchImpl
        })
        if (providerTurnOutcome !== null) {
          if (providerTurnOutcome.refused) {
            await apiJson(
              opts,
              "POST",
              `/api/desktop/hosts/${encodeURIComponent(hostId)}/results/${encodeURIComponent(req.requestId)}`,
              {
                status: "refused",
                refusalCode: providerTurnOutcome.refusalCode || "forbidden",
                error: providerTurnOutcome.error || "Refused local provider turn."
              },
              fetchImpl
            )
          } else {
            console.log(
              `[desktop-bridge] PROVIDER_TURN (http) req=${req.requestId} exit=${String(providerTurnOutcome.exitCode)} duration=${providerTurnOutcome.durationMs}ms`
            )
            await apiJson(
              opts,
              "POST",
              `/api/desktop/hosts/${encodeURIComponent(hostId)}/results/${encodeURIComponent(req.requestId)}`,
              {
                status: providerTurnOutcome.status,
                exitCode: providerTurnOutcome.exitCode,
                signal: providerTurnOutcome.signal,
                stdout: providerTurnOutcome.stdout,
                stderr: providerTurnOutcome.stderr,
                truncated: providerTurnOutcome.truncated,
                durationMs: providerTurnOutcome.durationMs
              },
              fetchImpl
            )
          }
          if (opts.once) break
          continue
        }

        const effectiveRoots =
          admittedWorktreeRoots.size > 0 ? [...realRoots, ...admittedWorktreeRoots] : realRoots
        const pathCheck = isRealPathAllowed(req.cwd, effectiveRoots)
        if (!pathCheck.ok) {
          console.warn(`[desktop-bridge] REFUSED outside_workspace req=${req.requestId} cwd=${req.cwd}`)
          await apiJson(
            opts,
            "POST",
            `/api/desktop/hosts/${encodeURIComponent(hostId)}/results/${encodeURIComponent(req.requestId)}`,
            {
              status: "refused",
              refusalCode: "outside_workspace",
              error: `Desktop host refused cwd outside admitted NIP-WS workspace roots: ${req.cwd}`
            },
            fetchImpl
          )
          if (opts.once) break
          continue
        }

        console.log(`[desktop-bridge] EXEC req=${req.requestId} cwd=${pathCheck.realTarget} cmd=${req.command.slice(0, 120)}`)
        const result = await runCommandImpl(req.command, pathCheck.realTarget, req.timeoutMs || 60_000, MAX_OUTPUT_BYTES)
        console.log(
          `[desktop-bridge] DONE req=${req.requestId} status=${result.status} exit=${String(result.exitCode)} duration=${result.durationMs}ms`
        )
        const httpResult =
          result.status === "timeout" ? { ...result, status: "failed" } : result
        await apiJson(
          opts,
          "POST",
          `/api/desktop/hosts/${encodeURIComponent(hostId)}/results/${encodeURIComponent(req.requestId)}`,
          httpResult,
          fetchImpl
        )
        if (opts.once) break
      } catch (err) {
        if (stopping) break
        console.error(`[desktop-bridge] poll loop error:`, err instanceof Error ? err.message : String(err))
        if (opts.once) break
        await new Promise((r) => setTimeout(r, backoffMs))
        backoffMs = Math.min(15_000, backoffMs * 2)
      }
    }
  } finally {
    await defaultDesktopPtyManager.disposeAll().catch(() => undefined)
    process.removeListener("SIGINT", onSigInt)
    process.removeListener("SIGTERM", onSigTerm)
  }

  return { transport: "http", hostId, grantId: activeGrant.id, epoch: currentEpoch }
}

/**
 * Starts the desktop host bridge, preferring reactive Convex WebSocket when `/api/auth/sync-token`
 * provides `convexUrl` (and `--http-only` is unset), and falling back cleanly to HTTP long-polling.
 */
export const startDesktopHostBridge = async (
  opts,
  deps = {}
) => {
  const fetchImpl = deps.fetchImpl || fetch
  const runCommandImpl = deps.runCommandImpl || runBoundedCommand
  const hostId = resolveHostId(opts.hostId)
  const realRoots = resolveRealWorkspaces(opts.workspaces)
  const generation = Math.floor(Date.now() / 1000)

  if (!opts.httpOnly) {
    const syncAuth = await acquireSyncToken(opts, fetchImpl)
    if (syncAuth.ok) {
      const convexOutcome = await runConvexRelay({
        opts,
        syncAuth,
        hostId,
        realRoots,
        generation,
        fetchImpl,
        createClientImpl: deps.createClientImpl || null,
        makeFunctionRefImpl: deps.makeFunctionRefImpl || null,
        runCommandImpl,
        chatHistoryOpts: deps.chatHistoryOpts,
        worktreeOpts: deps.worktreeOpts
      })
      if (convexOutcome.started) {
        return { transport: "convex", ...convexOutcome }
      }
      console.log(
        `[desktop-bridge] Convex reactive relay unavailable (${convexOutcome.reason}); falling back to HTTP long-poll.`
      )
    } else if (syncAuth.reason !== "http_only_requested") {
      console.log(
        `[desktop-bridge] sync-token did not return Convex endpoint (${syncAuth.reason}); falling back to HTTP long-poll.`
      )
    }
  }

  return await runHttpLongPollRelay({
    opts,
    hostId,
    realRoots,
    generation,
    fetchImpl,
    runCommandImpl,
    chatHistoryOpts: deps.chatHistoryOpts,
    worktreeOpts: deps.worktreeOpts
  })
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)

if (isDirectRun) {
  const opts = parseArgs(process.argv.slice(2))
  startDesktopHostBridge(opts).catch((err) => {
    console.error("[desktop-bridge] fatal:", err)
    process.exit(1)
  })
}
