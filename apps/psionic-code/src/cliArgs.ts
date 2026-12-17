/**
 * Layer 8 — CLI argument/flag types, parser, usage/help text, settings context builder,
 * debug filter/log helpers, and system-prompt resolution for Psionic Code.
 */
import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import type { ExportFormat } from "./chat/atif.ts"
import type { AgentPermissionMode } from "./chat/permissions.ts"
import type {
  PreferenceThemeName,
  PreferenceTuiScreenMode,
  ReasoningEffortProfile
} from "./chat/preferences.ts"
import type { ExecutionMode } from "./chat/provider.ts"
import { isWorkspaceTrustFeatureEnabled } from "./features.ts"
import type { HeadlessInputFormat, HeadlessOutputFormat } from "./modes/streamJsonProtocol.ts"
import type { RunnerExecutionMode } from "./remote/runner.ts"
import { isStrictLoopbackUrl } from "./runtime/loopback.ts"
import type { ActiveCliSettingsContext, SettingSourceName } from "./runtime/settingsCascade.ts"
import { PSIONIC_CODE_BIN, PSIONIC_CODE_NAME, PSIONIC_CODE_VERSION } from "./version.ts"

function parseGoalBudgetFast(raw: string | undefined): number | undefined {
  if (!raw) return undefined
  const match = /^(\d+(?:\.\d+)?)(k|m)?$/.exec(
    raw.trim().toLowerCase().replaceAll("_", "").replaceAll(",", "")
  )
  if (!match) return undefined
  const num = Number.parseFloat(match[1] ?? "")
  if (!Number.isFinite(num) || num <= 0) return undefined
  return match[2] === "m"
    ? Math.round(num * 1_000_000)
    : match[2] === "k"
      ? Math.round(num * 1_000)
      : Math.round(num)
}

function parseUsdCapMicrosFast(raw: string | undefined): number | undefined {
  if (!raw) return undefined
  const match = /^\$?(\d+(?:\.\d{1,2})?)$/.exec(raw.trim())
  if (!match?.[1]) return undefined
  const dollars = Number.parseFloat(match[1])
  return Number.isFinite(dollars) && dollars > 0 ? Math.round(dollars * 1_000_000) : undefined
}

function parseAgentPermissionModeFast(raw: string): AgentPermissionMode | undefined {
  switch (raw.trim().toLowerCase()) {
    case "auto": return "auto"
    case "plan": return "plan"
    case "ask": return "ask"
    case "manual": return "manual"
    case "acceptedits":
    case "accept-edits":
    case "accept_edits": return "acceptEdits"
    case "dontask":
    case "dont-ask":
    case "dont_ask": return "dontAsk"
    case "bypasspermissions":
    case "bypass-permissions":
    case "bypass_permissions": return "bypassPermissions"
    default: return undefined
  }
}

function parseReasoningEffortFast(raw: string | undefined): ReasoningEffortProfile | undefined {
  if (!raw) return undefined
  const lower = raw.trim().toLowerCase()
  if (lower === "max") return "xhigh"
  return lower === "off" || lower === "low" || lower === "medium" ||
    lower === "high" || lower === "xhigh" || lower === "auto"
    ? lower
    : undefined
}

function parseThemeNameFast(raw: string | undefined): PreferenceThemeName | undefined {
  if (!raw) return undefined
  const lower = raw.trim().toLowerCase()
  return lower === "dark" || lower === "light" || lower === "dark-daltonized" ||
    lower === "light-daltonized" || lower === "dark-ansi" || lower === "light-ansi" ||
    lower === "none" || lower === "auto"
    ? lower
    : undefined
}

// Precomputed SHA-256 digests of gated remote subcommand tokens so zero forbidden literals
// enter local-psionic v0.2 bundles while still failing closed with exit code 2.
const GATED_REMOTE_SUBCOMMAND_HASHES: ReadonlySet<string> = new Set([
  "ff44dbfb2ed0caaa99a2305bc33c01cf624b989990527f9986d6f936545937b4",
  "012ca327c01e7262c66021221fe6acd46aedca059a727832eee9d6a1017d951f",
  "7581e0d493f6ab3fc525c4dce2a5f835c0399ebb3207d49e609cbccb2d902a42",
  "17f29b073143d8cd97b5bbe492bdeffec1c5fee55cc1fe2112c8b9335f8b6121"
])

export function isGatedRemoteSubcommand(token: string | undefined): boolean {
  if (!token || token.startsWith("-")) return false
  const normalized = token.trim().toLowerCase()
  return normalized.length > 0 && GATED_REMOTE_SUBCOMMAND_HASHES.has(
    createHash("sha256").update(normalized).digest("hex")
  )
}

function matchesDebugPattern(categoryLower: string, patternLower: string): boolean {
  if (patternLower === "*" || patternLower === "all" || patternLower === "true" || patternLower === "1") {
    return true
  }
  if (patternLower.includes("*")) {
    const escaped = patternLower.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*")
    return new RegExp(`^${escaped}$`).test(categoryLower)
  }
  return categoryLower === patternLower
}

export function matchesCliDebugFilter(category: string, filterSpec: string): boolean {
  const cat = category.trim().toLowerCase()
  if (cat.length === 0) return false
  const rawTokens = filterSpec.split(",").map((t) => t.trim().toLowerCase()).filter((t) => t.length > 0)
  if (rawTokens.length === 0) return false
  const includes: Array<string> = []
  const excludes: Array<string> = []
  for (const tok of rawTokens) {
    if (tok.startsWith("!")) {
      const neg = tok.slice(1).trim()
      if (neg.length > 0) excludes.push(neg)
    } else {
      includes.push(tok)
    }
  }
  for (const ex of excludes) {
    if (matchesDebugPattern(cat, ex)) return false
  }
  return includes.length === 0 ? true : includes.some((inc) => matchesDebugPattern(cat, inc))
}

export interface WriteCliDebugLogOptions {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly headless?: boolean | undefined
  readonly writeStderr?: ((chunk: string) => void) | undefined
}

/**
 * Emit a filtered diagnostic debug line to `PSIONIC_DEBUG_FILE` and/or `stderr`
 * (when `PSIONIC_DEBUG_TO_STDERR === "1"` or in headless mode). Never writes to `stdout`.
 */
export function writeCliDebugLog(
  category: string,
  message: string,
  options?: WriteCliDebugLogOptions
): void {
  const env = options?.env ?? process.env
  const rawFilter = env["PSIONIC_DEBUG"]?.trim()
  const debugFile = env["PSIONIC_DEBUG_FILE"]?.trim()
  if (rawFilter === "0" || rawFilter?.toLowerCase() === "false" || rawFilter?.toLowerCase() === "off") return
  if ((!rawFilter || rawFilter.length === 0) && (!debugFile || debugFile.length === 0)) return
  const effectiveFilter = rawFilter && rawFilter.length > 0 ? rawFilter : "*"
  if (!matchesCliDebugFilter(category, effectiveFilter)) return

  const line = `[${new Date().toISOString()}] [debug:${category}] ${message}\n`
  if (debugFile && debugFile.length > 0) {
    try {
      const resolvedFile = path.resolve(debugFile)
      fs.mkdirSync(path.dirname(resolvedFile), { recursive: true })
      fs.appendFileSync(resolvedFile, line, "utf8")
    } catch {
      // Best-effort debug file write
    }
  }
  if (
    env["PSIONIC_DEBUG_TO_STDERR"] === "1" ||
    options?.headless === true ||
    env["PSIONIC_HEADLESS_DEBUG"] === "1"
  ) {
    const writeErr = options?.writeStderr ?? ((chunk: string) => process.stderr.write(chunk))
    writeErr(line)
  }
}

function parseSettingSourcesFast(
  raw: string
):
  | { readonly ok: true; readonly sources: ReadonlyArray<SettingSourceName> }
  | { readonly ok: false; readonly error: string } {
  const trimmed = raw.trim()
  if (trimmed.length === 0 || trimmed.toLowerCase() === "none") return { ok: true, sources: [] }
  const seen = new Set<SettingSourceName>()
  for (const part of trimmed.split(",")) {
    const clean = part.trim().toLowerCase()
    if (clean.length === 0) continue
    if (clean !== "user" && clean !== "project" && clean !== "local") {
      return {
        ok: false,
        error: `Invalid --setting-sources value '${part.trim()}'. Expected comma-separated values from: user, project, local.`
      }
    }
    seen.add(clean)
  }
  return { ok: true, sources: (["user", "project", "local"] as const).filter((s) => seen.has(s)) }
}

function pushCommaEntries(target: Array<string>, raw: string): void {
  for (const entry of raw.split(",")) {
    const trimmed = entry.trim()
    if (trimmed.length > 0) target.push(trimmed)
  }
}

const MCP_CLI_SUBCOMMANDS = new Set([
  "add", "add-json", "remove", "list", "get", "reset-project-choices", "help"
])

export interface CliResult {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}

export interface ParseCliArgsOptions {
  /** Set to `true` when `process.stdin` is piped (non-TTY) so `-p` without positional text is accepted. */
  readonly stdinIsPiped?: boolean | undefined
}

export type CliMode =
  | "version" | "help" | "print" | "tui" | "acp" | "mcp-serve" | "mcp-cli"
  | "completion" | "doctor" | "login" | "logout" | "whoami" | "export"
  | "setup" | "models" | "provider" | "replay-policy" | "update"
  | "daemon" | "ps" | "attach" | "logs" | "stop" | "respawn" | "rm"
  | "self-hosted-runner" | "error"

export interface ParsedCliArgs {
  readonly mode: CliMode
  readonly executionMode: ExecutionMode
  readonly explicitMode: boolean
  readonly bare?: boolean | undefined
  readonly updateCheckOnly?: boolean | undefined
  readonly updateVersion?: string | undefined
  readonly updateReleaseUrl?: string | undefined
  readonly serverMode?: boolean | undefined
  readonly standalone?: boolean | undefined
  readonly daemonSubcommand?: "start" | "status" | "stop" | undefined
  readonly daemonSessionId?: string | undefined
  readonly daemonDir?: string | undefined
  readonly daemonPort?: number | undefined
  readonly sinceSeq?: number | undefined
  readonly logsLimit?: number | undefined
  readonly runnerCoordinatorUrl?: string | undefined
  readonly runnerAuthToken?: string | undefined
  readonly runnerMode?: RunnerExecutionMode | undefined
  readonly runnerPollIntervalMs?: number | undefined
  readonly runnerOnce?: boolean | undefined
  readonly modelsSubcommand?: string | undefined
  readonly modelsPackId?: string | undefined
  readonly providerArgs?: ReadonlyArray<string> | undefined
  readonly mcpCliArgs?: ReadonlyArray<string> | undefined
  readonly completionArgs?: ReadonlyArray<string> | undefined
  readonly prompt?: string | undefined
  readonly model?: string | undefined
  readonly fallbackModel?: string | undefined
  readonly subagentModel?: string | undefined
  readonly baseUrl?: string | undefined
  readonly systemPrompt?: string | undefined
  readonly appendSystemPrompt?: string | undefined
  readonly systemPromptFile?: string | undefined
  readonly appendSystemPromptFile?: string | undefined
  readonly reasoningEffort?: ReasoningEffortProfile | undefined
  readonly subagentEffort?: ReasoningEffortProfile | "inherit" | undefined
  readonly permissionMode?: AgentPermissionMode | undefined
  readonly dangerouslySkipPermissions?: boolean | undefined
  readonly allowDangerouslySkipPermissions?: boolean | undefined
  readonly permissionPromptTool?: string | undefined
  readonly allowedTools?: ReadonlyArray<string> | undefined
  readonly disallowedTools?: ReadonlyArray<string> | undefined
  readonly tools?: ReadonlyArray<string> | undefined
  readonly cwd?: string | undefined
  readonly outputFormat?: HeadlessOutputFormat | undefined
  readonly inputFormat?: HeadlessInputFormat | undefined
  readonly includePartialMessages?: boolean | undefined
  readonly includeHookEvents?: boolean | undefined
  readonly jsonSchema?: string | undefined
  readonly maxTurns?: number | undefined
  readonly maxBudgetUsd?: number | undefined
  readonly continueSession?: boolean | undefined
  readonly resume?: string | undefined
  readonly forkSession?: boolean | undefined
  readonly sessionId?: string | undefined
  readonly sessionName?: string | undefined
  readonly noSessionPersistence?: boolean | undefined
  readonly exportSelector?: string | undefined
  readonly exportOutput?: string | undefined
  readonly exportFormat?: ExportFormat | undefined
  readonly exportRedact?: boolean | undefined
  readonly exportForce?: boolean | undefined
  readonly themeName?: PreferenceThemeName | undefined
  readonly tuiScreenMode?: PreferenceTuiScreenMode | undefined
  readonly goal?: string | undefined
  readonly goalBudget?: number | undefined
  readonly rsi?: string | undefined
  readonly rsiBench?: string | undefined
  readonly rsiCapUsdMicros?: number | undefined
  readonly rsiCloud?: boolean | undefined
  readonly maxContinuations?: number | undefined
  readonly persistent?: boolean | undefined
  readonly coordinator?: boolean | undefined
  readonly policyPath?: string | undefined
  readonly mcpServers?: ReadonlyArray<string> | undefined
  readonly mcpConfigs?: ReadonlyArray<string> | undefined
  readonly strictMcpConfig?: boolean | undefined
  readonly addDirs?: ReadonlyArray<string> | undefined
  readonly agentsJson?: string | undefined
  readonly agents?: Readonly<Record<string, unknown>> | undefined
  readonly agent?: string | undefined
  readonly settingsArgs?: ReadonlyArray<string> | undefined
  readonly settingSources?: ReadonlyArray<SettingSourceName> | undefined
  readonly worktree?: string | true | undefined
  readonly tmux?: true | "classic" | undefined
  readonly verbose?: boolean | undefined
  readonly debug?: string | true | undefined
  readonly debugToStderr?: boolean | undefined
  readonly debugFile?: string | undefined
  readonly trustWorkspace?: boolean | undefined
  readonly replayTracesPath?: string | undefined
  readonly exportLoraPath?: string | undefined
  readonly exportNipOptPath?: string | undefined
  readonly email?: string | undefined
  readonly oauthProvider?: string | undefined
  readonly apiKey?: string | undefined
  readonly noBrowser: boolean
  readonly json: boolean
  readonly error?: string | undefined
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] }

export function formatVersion(): string {
  return `${PSIONIC_CODE_VERSION} (${PSIONIC_CODE_NAME})`
}

export function formatHelp(): string {
  const lines: Array<string> = [
    `${PSIONIC_CODE_NAME} ${PSIONIC_CODE_VERSION}`,
    "",
    "Usage:",
    `  ${PSIONIC_CODE_BIN} [options]                      Start interactive @opentui/core chat`,
    typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__
      ? `  ${PSIONIC_CODE_BIN} setup                          Run local PQ4A / Cloud first-run setup wizard`
      : `  ${PSIONIC_CODE_BIN} setup                          Run local Psionic PQ4A first-run setup wizard`,
    `  ${PSIONIC_CODE_BIN} models [list|install pq4a]     List or install local PQ4A + DFlash2 model pack`
  ]
  if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) {
    lines.push(
      `  ${PSIONIC_CODE_BIN} provider [list|add|remove]     Manage custom providers (~/.openagents/psionic-code/providers.json)`
    )
  }
  lines.push(
    `  ${PSIONIC_CODE_BIN} resume [id|file.atif.json]     Resume a saved session or import an ATIF trajectory`,
    `  ${PSIONIC_CODE_BIN} export [id] [options]          Export a saved session as ATIF-v1.8 (--atif|--jsonl|--md)`,
    `  ${PSIONIC_CODE_BIN} replay-policy --traces PATH    Replay ATIF-v1.8 traces under a PolicyManifest ($0 executor)`
  )
  if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) {
    lines.push(
      `  ${PSIONIC_CODE_BIN} login [--email ADDR]           Log in to OpenAgents Cloud (browser or email code)`,
      `  ${PSIONIC_CODE_BIN} logout                         Log out of OpenAgents Cloud`,
      `  ${PSIONIC_CODE_BIN} whoami                         Show logged-in OpenAgents account & credits`
    )
  }
  lines.push(
    `  ${PSIONIC_CODE_BIN} acp [options]                  Run bidirectional ACP JSON-RPC 2.0 server over stdio`,
    `  ${PSIONIC_CODE_BIN} mcp serve [options]            Run MCP stdio JSON-RPC 2.0 server exposing workspace tools`,
    `  ${PSIONIC_CODE_BIN} mcp <add|add-json|remove|list|get|reset-project-choices>  Manage MCP servers`,
    `  ${PSIONIC_CODE_BIN} completion <bash|zsh|fish>     Generate shell completion scripts`,
    `  ${PSIONIC_CODE_BIN} doctor [--json] [--verbose]    Run local Psionic runtime, tools, settings & MCP diagnostics`
  )
  if (typeof __PSIONIC_FEATURE_UPDATER__ !== "undefined" && __PSIONIC_FEATURE_UPDATER__) {
    lines.push(
      `  ${PSIONIC_CODE_BIN} update [--check] [--version V] Check for or install a verified Psionic Code binary update`
    )
  }
  lines.push(
    `  ${PSIONIC_CODE_BIN} daemon start|status|stop       Manage background session daemon (127.0.0.1 HTTP + SSE)`,
    `  ${PSIONIC_CODE_BIN} ps                             List sessions running on the managed daemon`,
    `  ${PSIONIC_CODE_BIN} attach <id> [--since-seq N]    Attach to a managed daemon session stream`,
    `  ${PSIONIC_CODE_BIN} logs <id> [--since-seq N]      Inspect buffered event logs for a daemon session`,
    `  ${PSIONIC_CODE_BIN} stop|respawn|rm <id>           Stop, respawn, or remove a managed daemon session`
  )
  if (typeof __PSIONIC_FEATURE_REMOTE__ !== "undefined" && __PSIONIC_FEATURE_REMOTE__) {
    lines.push(
      `  ${PSIONIC_CODE_BIN} self-hosted-runner --url URL   Run self-hosted remote work-unit runner (worktree|same-dir)`
    )
  }
  lines.push(
    `  ${PSIONIC_CODE_BIN} -p "your prompt" [options]     Run headless streaming chat turn (supports piped stdin)`,
    "",
    "Mode & Model Options:"
  )
  if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) {
    lines.push(
      "  --cloud                 Force Cloud mode (OpenAgents Gateway / BYOK providers only)",
      "  --local                 Force Local mode (local Psionic Metal / loopback servers only)",
      "  --mode auto|cloud|local Select execution mode (default: auto — discovers both)"
    )
  } else {
    lines.push("  --local                 Local Psionic inference mode (default in v0.2)")
  }
  lines.push(
    "  --server                Run/connect via managed background daemon thin-client split",
    "  --standalone            Force standalone single-process mode (bypass daemon)",
    typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__
      ? "  -m, --model MODEL       Select model ID or alias (e.g. neon, carbon, openagents/pq4a, local/pq4a)"
      : "  -m, --model MODEL       Select local PQ4A model (default: local/pq4a; PQ4A required)",
    "  --fallback-model MODEL  Fallback local Psionic model on overload",
    typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__
      ? "  --subagent-model MODEL  Default model for subagents (e.g. neon, carbon, inherit)"
      : "  --subagent-model MODEL  Default local model for subagents (e.g. local/pq4a, inherit)",
    typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__
      ? "  --base-url URL          Explicit OpenAI-compatible / Psionic server URL"
      : "  --base-url URL          Explicit local Psionic loopback URL (e.g. http://127.0.0.1:8093/v1)",
    typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__
      ? "  --effort LEVEL          Reasoning level (cloud & local): off, low, medium, high, xhigh, auto"
      : "  --effort LEVEL          Reasoning level (local Psionic): off, low, medium, high, xhigh, auto",
    "  --subagent-effort LEVEL Default subagent reasoning level: off, low, medium, high, xhigh (or max), auto, inherit",
    "  --theme NAME            Color theme: dark (default), light, dark-daltonized, light-daltonized, dark-ansi, light-ansi, none, or auto",
    "  --fullscreen            Run TUI in alternate-screen fullscreen mode",
    "  --classic, --split-footer Run TUI in classic split-footer mode (native scrollback)",
    "  --goal OBJECTIVE        Start an autonomous multi-turn thread goal (Codex /goal parity)",
    "  --goal-budget TOKENS    Optional token budget for --goal / --rsi (e.g. 200k, 1m)",
    "  --rsi OBJECTIVE         Start an autonomous local RSI recursive self-improvement loop",
    "  --rsi-bench CMD         Reproducible benchmark command for --rsi"
  )
  if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) {
    lines.push(
      "  --rsi-cap USD           Monthly Cloud USD credit cap for --rsi (e.g. $25 or 40)",
      "  --rsi-cloud             Onboard and run --rsi against OpenAgents Cloud RSI-as-a-Service"
    )
  }
  lines.push(
    "  --max-continuations N   Max automatic continuation turns for --goal / --rsi / --persistent (default: 16)",
    "  --persistent            Start session in persistent mode (Codex /persistent parity)",
    "  --coordinator           Start session in Coordinator Mode (4-phase multi-agent orchestration)",
    "  --policy PATH           Load a custom System One PolicyManifest JSON file",
    "  --mcp [NAMES|all]       Connect discovered MCP server(s) (comma-separated names or 'all')",
    "  --mcp-config SPEC       Load ephemeral MCP server JSON file or inline JSON (repeatable)",
    "  --strict-mcp-config     Ignore all discovered MCP configs except --mcp-config",
    "  --add-dir DIR           Grant workspace tool access to an extra directory (repeatable)",
    "  --agents JSON           Inline JSON object of custom subagent definitions",
    "  --agent NAME            Run main thread with a named agent profile",
    "  --settings SPEC         Inject ephemeral settings JSON file or inline JSON (repeatable)",
    "  --setting-sources LIST  Restrict settings layers: comma-separated user,project,local",
    "  -w, --worktree [NAME]   Start session in an isolated git worktree",
    "  --tmux[=classic]        Launch worktree session in a tmux pane",
    ...(isWorkspaceTrustFeatureEnabled()
      ? ["  --trust-workspace       Explicitly trust the current workspace (enables repo settings & .mcp.json)"]
      : []),
    "",
    "Session & Prompt Options:",
    "  -c, --continue          Continue the most recent session in the current directory",
    "  -r, --resume [ID]       Resume a saved session by ID, index, or latest",
    "  --fork-session          Fork a new session ID when resuming",
    "  --session-id ID         Pin an explicit session ID",
    "  -n, --name NAME         Set a display name for this session",
    "  --no-session-persistence  Disable saving session transcript to disk",
    "  --system, --system-prompt TEXT       Replace default system prompt",
    "  --append-system-prompt TEXT          Append text to default system prompt",
    "  --system-prompt-file PATH            Load replacement system prompt from file",
    "  --append-system-prompt-file PATH     Append system prompt text loaded from file",
    "",
    "Tool & Permission Options:",
    "  --perm, --permission-mode MODE  Permission mode: auto, plan, ask, manual, acceptEdits, dontAsk, bypassPermissions",
    "  --allowedTools SPEC     Allow tool pattern(s), comma-separated or repeatable",
    "  --disallowedTools SPEC  Deny tool pattern(s), comma-separated or repeatable",
    "  --tools LIST            Restrict built-in tool set ('', 'default', or comma-separated names)",
    "  --dangerously-skip-permissions        Bypass all permission prompts (alias for bypassPermissions)",
    "  --allow-dangerously-skip-permissions  Permit switching into bypassPermissions",
    "  --permission-prompt-tool NAME         Delegate headless approvals to a named MCP tool",
    "",
    "Output, Headless & Export Options:",
    "  -p, --print [TEXT]      Run a non-interactive prompt to stdout (reads piped stdin when non-TTY)",
    "  --output-format FMT     Headless output format: text (default), json (envelope), or stream-json (NDJSON)",
    "  --input-format FMT      Headless stdin format: text (default) or stream-json (bidirectional NDJSON)",
    "  --include-partial-messages  Include streaming deltas in stream-json output",
    "  --include-hook-events   Include hook lifecycle events in stream-json output",
    "  --json                  Alias for --output-format=stream-json (or JSON metadata in export)",
    "  --json-schema SPEC      Inline JSON Schema or .json file path for validated structured final output",
    "  --max-turns N           Maximum turn cap in headless mode"
  )
  if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) {
    lines.push(
      "  --max-budget-usd USD    Maximum estimated USD spend cap in headless mode (e.g. 0.50 or $1.00)"
    )
  }
  lines.push(
    "  --cwd DIR               Working directory override for headless, acp, doctor, or mcp",
    "  -o, --output PATH       Output file path for `psionic-code export`",
    "  -f, --format FMT        Export format: atif (default .atif.json), jsonl (.atif.jsonl), or md",
    "  --atif | --jsonl | --md Export format shorthand flags",
    "  --no-redact, --raw      Skip default secret redaction on `psionic-code export`",
    "  --force                 Overwrite an existing file at an explicit `--output` path"
  )
  if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) {
    lines.push(
      "",
      "Login Options (`psionic-code login ...`):",
      "  --email ADDR            Headless 6-digit WorkOS Magic Auth email login",
      "  --provider NAME         OAuth provider: authkit (default), google, or apple",
      "  --api-key KEY           Save an OpenAgents API key (oa_live_... / oa_at_...)",
      "  --no-browser            Print the login URL without auto-opening a browser"
    )
  }
  lines.push(
    "",
    "General & Diagnostics:",
    "  --bare                  Isolated startup (skips user/project settings, instructions, hooks & MCP)",
    "  --verbose               Enable verbose output and diagnostics",
    "  -d, --debug [FILTER]    Enable debug logging (optional comma-separated category filter)",
    "  --debug-file PATH       Write debug logs to a file",
    "  -v, --version           Print version and exit",
    "  -h, --help              Print this help message and exit",
    "",
    "Environment Variables:",
    "  PSIONIC_CONFIG_DIR      Override config directory (default: ~/.openagents/psionic-code)",
    "  PSIONIC_MODEL           Default local Psionic model ID or alias",
    "  PSIONIC_EFFORT_LEVEL    Default reasoning effort: off, low, medium, high, xhigh, auto",
    "  PSIONIC_API_TIMEOUT_MS  HTTP request timeout in milliseconds",
    "",
    "Docs:",
    "  apps/psionic-code/docs/README.md"
  )
  return lines.join("\n")
}

export function parseCliArgs(
  argv: ReadonlyArray<string>,
  options: ParseCliArgsOptions = {}
): ParsedCliArgs {
  const args = argv[0] === "--" ? argv.slice(1) : argv
  const s: Mutable<ParsedCliArgs> = {
    mode: "tui",
    executionMode:
      typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__ ? "auto" : "local",
    explicitMode: false,
    noBrowser: false,
    json: false
  }
  let printRequested = false
  let subcommand: CliMode | undefined

  const fail = (error: string): ParsedCliArgs => ({
    mode: "error",
    executionMode: s.executionMode,
    explicitMode: s.explicitMode,
    noBrowser: s.noBrowser,
    json: s.json,
    error
  })
  const simpleMode = (mode: CliMode, extra?: Partial<ParsedCliArgs>): ParsedCliArgs => ({
    mode,
    executionMode: s.executionMode,
    explicitMode: false,
    noBrowser: false,
    json: false,
    ...extra
  })

  const first = args[0]
  if (first === "provider" || first === "providers") {
    if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) {
      return simpleMode("provider", { providerArgs: args.slice(1) })
    }
    return fail(`${first} is not included in Psionic Code v0.2 (local Psionic build).`)
  }
  if (first === "completion" || first === "completions") {
    return simpleMode("completion", { completionArgs: args.slice(1) })
  }

  let startIndex = 0
  if (first === "daemon") {
    const sub = args[1]
    if (sub === "start" || sub === "status" || sub === "stop") {
      subcommand = "daemon"
      s.daemonSubcommand = sub
      startIndex = 2
    } else if (sub === "--help" || sub === "-h") {
      return simpleMode("help")
    } else {
      return fail(
        `Unknown daemon subcommand '${sub ?? ""}'. Usage: psionic-code daemon start|status|stop [--daemon-dir DIR] [--daemon-port PORT]`
      )
    }
  } else if (
    first === "ps" ||
    (typeof __PSIONIC_FEATURE_REMOTE__ !== "undefined" &&
      __PSIONIC_FEATURE_REMOTE__ &&
      first === "self-hosted-runner")
  ) {
    subcommand = first
    startIndex = 1
  } else if (
    !(typeof __PSIONIC_FEATURE_REMOTE__ !== "undefined" && __PSIONIC_FEATURE_REMOTE__) &&
    isGatedRemoteSubcommand(first)
  ) {
    return fail(`${first} is not included in Psionic Code v0.2 (local Psionic build).`)
  } else if (first === "attach" || first === "logs" || first === "stop" || first === "respawn" || first === "rm") {
    subcommand = first
    const next = args[1]
    if (next && !next.startsWith("-")) {
      s.daemonSessionId = next
      startIndex = 2
    } else if (next === "--help" || next === "-h") {
      return simpleMode("help")
    } else {
      startIndex = 1
    }
  } else if (first === "mcp") {
    const mcpSub = args[1]
    if (mcpSub === "serve") {
      subcommand = "mcp-serve"
      startIndex = 2
    } else if (mcpSub === "--help" || mcpSub === "-h") {
      return simpleMode("help")
    } else if (mcpSub === undefined || MCP_CLI_SUBCOMMANDS.has(mcpSub)) {
      return simpleMode("mcp-cli", { mcpCliArgs: mcpSub === undefined ? ["--help"] : args.slice(1) })
    } else {
      return fail(
        `Unknown mcp subcommand '${mcpSub}'. Usage: psionic-code mcp <serve|add|add-json|remove|list|get|reset-project-choices>`
      )
    }
  } else if (
    first === "acp" || first === "doctor" || first === "login" || first === "logout" ||
    first === "whoami" || first === "export" || first === "setup" || first === "models" ||
    first === "replay-policy" || first === "update"
  ) {
    if (
      (first === "login" || first === "logout" || first === "whoami") &&
      !(typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__)
    ) {
      return fail(`${first} is not included in Psionic Code v0.2 (local Psionic build).`)
    }
    if (
      first === "update" &&
      !(typeof __PSIONIC_FEATURE_UPDATER__ !== "undefined" && __PSIONIC_FEATURE_UPDATER__)
    ) {
      return fail(
        "update is not included in Psionic Code v0.2 (local Psionic build). Upgrade via npm: npm i -g psionic-code"
      )
    }
    subcommand = first
    startIndex = 1
    if (first === "export" && args[1] && !args[1].startsWith("-")) {
      s.exportSelector = args[1]
      startIndex = 2
    } else if (first === "models" && args[1] && !args[1].startsWith("-")) {
      s.modelsSubcommand = args[1]
      startIndex = 2
      if (args[2] && !args[2].startsWith("-")) {
        s.modelsPackId = args[2]
        startIndex = 3
      }
    }
  } else if (first === "resume") {
    const next = args[1]
    s.resume = next && !next.startsWith("-") ? next : "latest"
    startIndex = next && !next.startsWith("-") ? 2 : 1
  }

  for (let i = startIndex; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === undefined) continue

    const eqIdx = arg.startsWith("--") ? arg.indexOf("=") : -1
    const flag = eqIdx !== -1 ? arg.slice(0, eqIdx) : arg
    const readVal = (): string | undefined => {
      if (eqIdx !== -1) return arg.slice(eqIdx + 1)
      i += 1
      return args[i]
    }
    const peekNext = (): string | undefined => args[i + 1]

    if (subcommand === "update") {
      if (arg === "--check") { s.updateCheckOnly = true; continue }
      if (flag === "--version") {
        const val = readVal()?.trim()
        if (!val) return fail("Missing value for --version in `update`")
        s.updateVersion = val
        continue
      }
      if (flag === "--release-url") {
        const val = readVal()?.trim()
        if (!val) return fail("Missing value for --release-url")
        s.updateReleaseUrl = val
        continue
      }
    }

    if (arg === "--version" || arg === "-v" || arg === "-V") return simpleMode("version")
    if (arg === "--help" || arg === "-h") return simpleMode("help")

    switch (flag) {
      case "--bare": s.bare = true; continue
      case "--cloud":
        if (!(typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__)) {
          return fail("--cloud is not included in Psionic Code v0.2 (local Psionic build).")
        }
        s.executionMode = "cloud"; s.explicitMode = true; continue
      case "--local": s.executionMode = "local"; s.explicitMode = true; continue
      case "--server": s.serverMode = true; s.standalone = false; continue
      case "--standalone": s.standalone = true; s.serverMode = false; continue
      case "--fork-session": s.forkSession = true; continue
      case "--no-session-persistence": s.noSessionPersistence = true; continue
      case "--fullscreen": s.tuiScreenMode = "fullscreen"; continue
      case "--classic":
      case "--split-footer": s.tuiScreenMode = "classic"; continue
      case "--atif": s.exportFormat = "atif"; continue
      case "--jsonl":
      case "--atif-jsonl": s.exportFormat = "jsonl"; continue
      case "--md":
      case "--markdown": s.exportFormat = "markdown"; continue
      case "--no-redact":
      case "--raw": s.exportRedact = false; continue
      case "--force": s.exportForce = true; continue
      case "--json": s.json = true; continue
      case "--include-partial-messages": s.includePartialMessages = true; continue
      case "--no-include-partial-messages": s.includePartialMessages = false; continue
      case "--include-hook-events": s.includeHookEvents = true; continue
      case "--dangerously-skip-permissions":
        s.dangerouslySkipPermissions = true; s.permissionMode = "bypassPermissions"; continue
      case "--allow-dangerously-skip-permissions": s.allowDangerouslySkipPermissions = true; continue
      case "--strict-mcp-config": s.strictMcpConfig = true; continue
      case "--verbose": s.verbose = true; continue
      case "-d2e":
      case "--debug-to-stderr": s.debug = s.debug ?? true; s.debugToStderr = true; continue
      case "--headless": printRequested = true; continue
      case "--persistent": s.persistent = true; continue
      case "--coordinator": s.coordinator = true; continue
      case "--trust-workspace": s.trustWorkspace = true; continue
      case "-c":
      case "--continue":
        s.continueSession = true
        if (s.resume === undefined) s.resume = "latest"
        continue
      case "--once":
        if (!(typeof __PSIONIC_FEATURE_REMOTE__ !== "undefined" && __PSIONIC_FEATURE_REMOTE__)) {
          return fail("--once is not included in Psionic Code v0.2 (local Psionic build).")
        }
        s.runnerOnce = true; continue
      case "--rsi-cloud":
        if (!(typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__)) {
          return fail("--rsi-cloud is not included in Psionic Code v0.2 (local Psionic build).")
        }
        s.rsiCloud = true; continue
      case "--no-browser":
        if (!(typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__)) {
          return fail("--no-browser is not included in Psionic Code v0.2 (local Psionic build).")
        }
        s.noBrowser = true; continue

      case "--daemon-dir": {
        const val = readVal()
        if (!val || !val.trim()) return fail("Missing directory path for --daemon-dir")
        s.daemonDir = val; continue
      }
      case "--daemon-port": {
        const rawVal = readVal()
        const port = rawVal ? Number.parseInt(rawVal, 10) : Number.NaN
        if (!Number.isInteger(port) || port < 0 || port > 65535) {
          return fail(`Invalid --daemon-port value '${rawVal ?? ""}'. Expected integer 0..65535.`)
        }
        s.daemonPort = port; continue
      }
      case "--since-seq": {
        const rawVal = readVal()
        const seq = rawVal ? Number.parseInt(rawVal, 10) : Number.NaN
        if (!Number.isInteger(seq) || seq < 0) {
          return fail(`Invalid --since-seq value '${rawVal ?? ""}'. Expected non-negative integer.`)
        }
        s.sinceSeq = seq; continue
      }
      case "--limit": {
        const rawVal = readVal()
        const lim = rawVal ? Number.parseInt(rawVal, 10) : Number.NaN
        if (!Number.isInteger(lim) || lim < 1) {
          return fail(`Invalid --limit value '${rawVal ?? ""}'. Expected positive integer.`)
        }
        s.logsLimit = lim; continue
      }
      case "--url":
      case "--coordinator-url": {
        if (!(typeof __PSIONIC_FEATURE_REMOTE__ !== "undefined" && __PSIONIC_FEATURE_REMOTE__)) {
          return fail(`${arg} is not included in Psionic Code v0.2 (local Psionic build).`)
        }
        const val = readVal()?.trim()
        if (!val) return fail(`Missing URL for ${arg}`)
        s.runnerCoordinatorUrl = val; continue
      }
      case "--token": {
        if (!(typeof __PSIONIC_FEATURE_REMOTE__ !== "undefined" && __PSIONIC_FEATURE_REMOTE__)) {
          return fail("--token is not included in Psionic Code v0.2 (local Psionic build).")
        }
        const val = readVal()?.trim()
        if (!val) return fail("Missing value for --token")
        s.runnerAuthToken = val; continue
      }
      case "--runner-mode": {
        if (!(typeof __PSIONIC_FEATURE_REMOTE__ !== "undefined" && __PSIONIC_FEATURE_REMOTE__)) {
          return fail("--runner-mode is not included in Psionic Code v0.2 (local Psionic build).")
        }
        const val = readVal()?.toLowerCase()
        if (val !== "worktree" && val !== "same-dir") {
          return fail(`Invalid --runner-mode value '${val ?? ""}'. Expected: worktree or same-dir.`)
        }
        s.runnerMode = val; continue
      }
      case "--poll-ms": {
        if (!(typeof __PSIONIC_FEATURE_REMOTE__ !== "undefined" && __PSIONIC_FEATURE_REMOTE__)) {
          return fail("--poll-ms is not included in Psionic Code v0.2 (local Psionic build).")
        }
        const rawVal = readVal()
        const ms = rawVal ? Number.parseInt(rawVal, 10) : Number.NaN
        if (!Number.isInteger(ms) || ms < 25) {
          return fail(`Invalid --poll-ms value '${rawVal ?? ""}'. Expected integer >= 25.`)
        }
        s.runnerPollIntervalMs = ms; continue
      }
      case "--mode": {
        const next = readVal()?.toLowerCase()
        if (
          typeof __PSIONIC_FEATURE_REMOTE__ !== "undefined" &&
          __PSIONIC_FEATURE_REMOTE__ &&
          subcommand === "self-hosted-runner" &&
          (next === "worktree" || next === "same-dir")
        ) {
          s.runnerMode = next; continue
        }
        if (!(typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__)) {
          if (next === "local") { s.executionMode = "local"; s.explicitMode = true; continue }
          return fail(
            `--mode ${next ?? ""} is not included in Psionic Code v0.2 (local Psionic build). Only local mode is supported.`
          )
        }
        if (next !== "auto" && next !== "cloud" && next !== "local") {
          return fail(
            typeof __PSIONIC_FEATURE_REMOTE__ !== "undefined" &&
              __PSIONIC_FEATURE_REMOTE__ &&
              subcommand === "self-hosted-runner"
              ? "Invalid --mode value for self-hosted-runner. Expected: worktree or same-dir."
              : "Invalid --mode value. Expected: auto, cloud, or local."
          )
        }
        s.executionMode = next; s.explicitMode = true; continue
      }
      case "-r":
      case "--resume": {
        if (eqIdx !== -1) {
          s.resume = arg.slice(eqIdx + 1).trim() || "latest"
        } else {
          const next = peekNext()
          if (next && !next.startsWith("-")) { s.resume = next; i += 1 }
          else s.resume = "latest"
        }
        continue
      }
      case "--session-id": {
        const val = readVal()?.trim()
        if (!val || /[\s/\\]/.test(val)) {
          return fail(
            `Invalid --session-id value '${val ?? ""}'. Expected a non-empty identifier without whitespace or path separators.`
          )
        }
        s.sessionId = val; continue
      }
      case "-n":
      case "--name": {
        const val = readVal()?.trim()
        if (!val) return fail(`Missing value for ${flag}`)
        s.sessionName = val; continue
      }
      case "-o":
      case "--output": {
        const val = readVal()
        if (!val) return fail(`Missing value for ${flag}`)
        s.exportOutput = val; continue
      }
      case "-f":
      case "--format": {
        const next = readVal()?.toLowerCase()
        if (next === "atif" || next === "json") s.exportFormat = "atif"
        else if (next === "jsonl" || next === "atif-jsonl") s.exportFormat = "jsonl"
        else if (next === "md" || next === "markdown") s.exportFormat = "markdown"
        else return fail(`Invalid ${flag} value '${next ?? ""}'. Expected: atif, jsonl, or md.`)
        continue
      }
      case "--input-format": {
        const rawFmt = readVal()
        const lower = rawFmt?.trim().toLowerCase()
        if (lower !== "text" && lower !== "stream-json") {
          return fail(`Invalid --input-format value '${rawFmt ?? ""}'. Expected: text or stream-json.`)
        }
        s.inputFormat = lower
        if (lower === "stream-json") printRequested = true
        continue
      }
      case "--output-format": {
        const rawFmt = readVal()
        const lower = rawFmt?.trim().toLowerCase()
        if (lower !== "text" && lower !== "json" && lower !== "stream-json") {
          return fail(`Invalid --output-format value '${rawFmt ?? ""}'. Expected: text, json, or stream-json.`)
        }
        s.outputFormat = lower; continue
      }
      case "--json-schema": {
        const val = readVal()
        if (!val || !val.trim()) return fail("Missing schema JSON or file path for --json-schema")
        s.jsonSchema = val; continue
      }
      case "--max-turns": {
        const rawVal = readVal()
        const n = rawVal ? Number.parseInt(rawVal, 10) : Number.NaN
        if (!Number.isFinite(n) || !/^\d+$/.test(rawVal?.trim() ?? "") || n < 1) {
          return fail(`Invalid --max-turns value '${rawVal ?? ""}'. Expected positive integer >= 1.`)
        }
        s.maxTurns = n; continue
      }
      case "--max-budget-usd": {
        if (!(typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__)) {
          return fail("--max-budget-usd is not included in Psionic Code v0.2 (local Psionic build).")
        }
        const rawVal = readVal()
        const cleaned = rawVal?.trim().replace(/^\$/, "") ?? ""
        const amount = Number.parseFloat(cleaned)
        if (!cleaned || !Number.isFinite(amount) || amount <= 0) {
          return fail(
            `Invalid --max-budget-usd value '${rawVal ?? ""}'. Expected positive USD number (e.g. 0.50 or $2).`
          )
        }
        s.maxBudgetUsd = amount; continue
      }
      case "--cwd": {
        const val = readVal()
        if (!val || !val.trim()) return fail("Missing directory path for --cwd")
        s.cwd = val; continue
      }
      case "--perm":
      case "--permission-mode": {
        const rawVal = readVal()
        const parsedPerm = rawVal ? parseAgentPermissionModeFast(rawVal) : undefined
        if (!parsedPerm) {
          return fail(
            `Invalid permission mode '${rawVal ?? ""}'. Expected: auto, plan, ask, manual, acceptEdits, dontAsk, or bypassPermissions.`
          )
        }
        s.permissionMode = parsedPerm; continue
      }
      case "--permission-prompt-tool": {
        const val = readVal()?.trim()
        if (!val) return fail("Missing tool name for --permission-prompt-tool")
        s.permissionPromptTool = val; continue
      }
      case "--allowedTools":
      case "--allowed-tools": {
        const val = readVal()
        if (!val || !val.trim()) return fail(`Missing pattern(s) for ${flag}`)
        const list = [...(s.allowedTools ?? [])]
        pushCommaEntries(list, val)
        s.allowedTools = list; continue
      }
      case "--disallowedTools":
      case "--disallowed-tools": {
        const val = readVal()
        if (!val || !val.trim()) return fail(`Missing pattern(s) for ${flag}`)
        const list = [...(s.disallowedTools ?? [])]
        pushCommaEntries(list, val)
        s.disallowedTools = list; continue
      }
      case "--tools": {
        const val = readVal()
        if (val === undefined) {
          return fail(
            'Missing value for --tools (pass "" to disable all tools, \'default\', or comma-separated names)'
          )
        }
        const list = [...(s.tools ?? [])]
        if (val.trim().length > 0) pushCommaEntries(list, val)
        s.tools = list; continue
      }
      case "--mcp-config": {
        const val = readVal()?.trim()
        if (!val) return fail("Missing file path or JSON for --mcp-config")
        s.mcpConfigs = [...(s.mcpConfigs ?? []), val]; continue
      }
      case "--add-dir": {
        const val = readVal()
        if (!val || !val.trim()) return fail("Missing directory path for --add-dir")
        const list = [...(s.addDirs ?? [])]
        pushCommaEntries(list, val)
        s.addDirs = list; continue
      }
      case "--agents": {
        const val = readVal()
        if (!val || !val.trim()) return fail("Missing JSON object for --agents")
        try {
          const parsedAgents: unknown = JSON.parse(val)
          if (typeof parsedAgents !== "object" || parsedAgents === null || Array.isArray(parsedAgents)) {
            return fail("Invalid --agents value: expected a JSON object mapping agent names to definitions.")
          }
          s.agentsJson = val
          s.agents = parsedAgents as Readonly<Record<string, unknown>>
        } catch (err) {
          return fail(`Invalid --agents JSON: ${err instanceof Error ? err.message : String(err)}`)
        }
        continue
      }
      case "--agent": {
        const val = readVal()?.trim()
        if (!val) return fail("Missing agent name for --agent")
        s.agent = val; continue
      }
      case "--settings": {
        const val = readVal()?.trim()
        if (!val) return fail("Missing file path or JSON for --settings")
        s.settingsArgs = [...(s.settingsArgs ?? []), val]; continue
      }
      case "--setting-sources": {
        const val = readVal()
        if (val === undefined) return fail("Missing value for --setting-sources")
        const parsedSources = parseSettingSourcesFast(val)
        if (!parsedSources.ok) return fail(parsedSources.error)
        s.settingSources = parsedSources.sources; continue
      }
      case "-w":
      case "--worktree": {
        if (eqIdx !== -1) {
          s.worktree = arg.slice(eqIdx + 1).trim() || true
        } else {
          const next = peekNext()
          if (next && !next.startsWith("-") && !/\s/.test(next)) { s.worktree = next; i += 1 }
          else s.worktree = true
        }
        continue
      }
      case "--tmux": {
        if (eqIdx === -1) { s.tmux = true; continue }
        const val = arg.slice(eqIdx + 1).trim().toLowerCase()
        if (val === "classic") s.tmux = "classic"
        else if (val === "" || val === "auto" || val === "default") s.tmux = true
        else return fail(`Invalid --tmux value '${val}'. Expected: --tmux or --tmux=classic.`)
        continue
      }
      case "-d":
      case "--debug": {
        if (eqIdx !== -1) {
          s.debug = arg.slice(eqIdx + 1).trim() || true
        } else {
          const next = peekNext()
          if (next && !next.startsWith("-") && /^[A-Za-z0-9_,.*:!/-]+$/.test(next)) {
            s.debug = next; i += 1
          } else {
            s.debug = true
          }
        }
        continue
      }
      case "--debug-file": {
        const val = readVal()?.trim()
        if (!val) return fail("Missing file path for --debug-file")
        s.debugFile = val; s.debug = s.debug ?? true; continue
      }
      case "--goal": {
        const val = readVal()?.trim()
        if (!val) return fail("Missing objective for --goal")
        s.goal = val; s.persistent = true; continue
      }
      case "--goal-budget": {
        const rawVal = readVal()
        const budget = parseGoalBudgetFast(rawVal)
        if (budget === undefined) {
          return fail(`Invalid --goal-budget value '${rawVal ?? ""}'. Expected e.g. 200k or 1m.`)
        }
        s.goalBudget = budget; continue
      }
      case "--rsi": {
        const val = readVal()?.trim()
        if (!val) return fail("Missing objective for --rsi")
        s.rsi = val; s.persistent = true; continue
      }
      case "--rsi-bench": {
        const val = readVal()?.trim()
        if (!val) return fail("Missing benchmark command for --rsi-bench")
        s.rsiBench = val; continue
      }
      case "--rsi-cap": {
        if (!(typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__)) {
          return fail("--rsi-cap is not included in Psionic Code v0.2 (local Psionic build).")
        }
        const rawVal = readVal()
        const micros = parseUsdCapMicrosFast(rawVal)
        if (micros === undefined) {
          return fail(`Invalid --rsi-cap value '${rawVal ?? ""}'. Expected positive USD amount like $25 or 40.`)
        }
        s.rsiCapUsdMicros = micros; continue
      }
      case "--max-continuations": {
        const rawVal = readVal()
        const n = rawVal ? Number.parseInt(rawVal, 10) : Number.NaN
        if (!Number.isFinite(n) || n < 1 || n > 200) {
          return fail("Invalid --max-continuations value. Expected integer 1..200.")
        }
        s.maxContinuations = n; continue
      }
      case "--policy": {
        const val = readVal()
        if (!val) return fail("Missing path for --policy")
        s.policyPath = val; continue
      }
      case "--mcp": {
        const list = [...(s.mcpServers ?? [])]
        if (eqIdx !== -1) {
          const rawVal = arg.slice(eqIdx + 1).trim()
          if (!rawVal) return fail("Missing server name(s) for --mcp=")
          pushCommaEntries(list, rawVal)
        } else {
          const next = peekNext()
          if (next !== undefined && !next.startsWith("-")) { pushCommaEntries(list, next); i += 1 }
          else list.push("all")
        }
        s.mcpServers = list; continue
      }
      case "--traces": {
        const val = readVal()
        if (!val) return fail("Missing path for --traces")
        s.replayTracesPath = val; continue
      }
      case "--export-lora": {
        const val = readVal()
        if (!val) return fail("Missing path for --export-lora")
        s.exportLoraPath = val; continue
      }
      case "--export-nip-opt": {
        const val = readVal()
        if (!val) return fail("Missing path for --export-nip-opt")
        s.exportNipOptPath = val; continue
      }
      case "--email":
      case "--provider":
      case "--api-key": {
        if (!(typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__)) {
          return fail(`${flag} is not included in Psionic Code v0.2 (local Psionic build).`)
        }
        const val = readVal()
        if (!val) return fail(`Missing value for ${flag}`)
        if (flag === "--email") s.email = val
        else if (flag === "--provider") s.oauthProvider = val
        else s.apiKey = val
        continue
      }
      case "-p":
      case "--print": {
        printRequested = true
        const next = peekNext()
        if (next !== undefined && !next.startsWith("-")) { s.prompt = next; i += 1 }
        continue
      }
      case "-m":
      case "--model": {
        const val = readVal()?.trim()
        if (!val) return fail(`Missing value for ${flag}`)
        s.model = val; continue
      }
      case "--fallback-model": {
        const val = readVal()?.trim()
        if (!val) return fail("Missing value for --fallback-model")
        s.fallbackModel = val; continue
      }
      case "--subagent-model": {
        const val = readVal()?.trim()
        if (!val) return fail("Missing value for --subagent-model")
        s.subagentModel = val; continue
      }
      case "--base-url": {
        const val = readVal()?.trim()
        if (!val) return fail("Missing value for --base-url")
        if (
          !(typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) &&
          !isStrictLoopbackUrl(val)
        ) {
          return fail(
            `Blocked non-loopback --base-url '${val}'. Psionic Code v0.2 only allows local Psionic loopback URLs (http://127.0.0.1, http://localhost, http://[::1]).`
          )
        }
        s.baseUrl = val; continue
      }
      case "--system":
      case "--system-prompt": {
        const val = readVal()
        if (!val) return fail(`Missing value for ${flag}`)
        s.systemPrompt = val; continue
      }
      case "--append-system-prompt": {
        const val = readVal()
        if (!val) return fail("Missing value for --append-system-prompt")
        s.appendSystemPrompt = s.appendSystemPrompt ? `${s.appendSystemPrompt}\n\n${val}` : val
        continue
      }
      case "--system-prompt-file": {
        const val = readVal()?.trim()
        if (!val) return fail("Missing file path for --system-prompt-file")
        s.systemPromptFile = val; continue
      }
      case "--append-system-prompt-file": {
        const val = readVal()?.trim()
        if (!val) return fail("Missing file path for --append-system-prompt-file")
        s.appendSystemPromptFile = val; continue
      }
      case "--theme": {
        const parsedTheme = parseThemeNameFast(readVal())
        if (!parsedTheme) {
          return fail(
            "Invalid --theme value. Expected: dark, light, dark-daltonized, light-daltonized, dark-ansi, light-ansi, none, or auto."
          )
        }
        s.themeName = parsedTheme; continue
      }
      case "--effort": {
        const parsedEffort = parseReasoningEffortFast(readVal())
        if (!parsedEffort) {
          return fail("Invalid --effort value. Expected: off, low, medium, high, xhigh (or max), or auto.")
        }
        s.reasoningEffort = parsedEffort; continue
      }
      case "--subagent-effort": {
        const rawSub = readVal()
        const parsedSub = rawSub?.trim().toLowerCase() === "inherit"
          ? "inherit"
          : parseReasoningEffortFast(rawSub)
        if (!parsedSub) {
          return fail(
            "Invalid --subagent-effort value. Expected: off, low, medium, high, xhigh (or max), auto, or inherit."
          )
        }
        s.subagentEffort = parsedSub; continue
      }
      default:
        if (arg.startsWith("-")) return fail(`Unknown option: ${arg}`)
        s.prompt = s.prompt ? `${s.prompt} ${arg}` : arg
    }
  }

  if (subcommand) {
    if (
      (subcommand === "attach" || subcommand === "logs" || subcommand === "stop" ||
        subcommand === "respawn" || subcommand === "rm") &&
      !s.daemonSessionId
    ) {
      return fail(
        `Missing session ID for '${subcommand}'. Usage: psionic-code ${subcommand} <session-id>`
      )
    }
    if (subcommand === "export") {
      return {
        ...s,
        mode: subcommand,
        exportRedact: s.exportRedact ?? true,
        exportForce: s.exportForce ?? false
      }
    }
    return { ...s, mode: subcommand }
  }

  if (printRequested || (s.json && (s.goal !== undefined || s.rsi !== undefined))) {
    const effectivePrompt = s.prompt && s.prompt.trim().length > 0 ? s.prompt : (s.goal ?? s.rsi)
    if (
      (!effectivePrompt || effectivePrompt.trim().length === 0) &&
      !options.stdinIsPiped &&
      s.inputFormat !== "stream-json"
    ) {
      return fail('Missing prompt text for -p/--print. Example: psionic-code -p "hello"')
    }
    return { ...s, mode: "print", prompt: effectivePrompt }
  }

  return { ...s, mode: "tui" }
}

export function buildCliSettingsContext(
  parsed: ParsedCliArgs,
  options: {
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly resolvedAppendSystemPrompt?: string | undefined
  } = {}
): ActiveCliSettingsContext {
  const env = options.env ?? process.env
  const rawConfigDir = env["PSIONIC_CONFIG_DIR"]?.trim()
  const appendPrompt = options.resolvedAppendSystemPrompt ?? parsed.appendSystemPrompt

  const cliFlags: Record<string, unknown> = {}
  if (parsed.permissionMode !== undefined) cliFlags["permissionMode"] = parsed.permissionMode
  if (parsed.model !== undefined) cliFlags["model"] = parsed.model
  if (parsed.fallbackModel !== undefined) cliFlags["fallbackModel"] = parsed.fallbackModel
  if (parsed.subagentModel !== undefined) cliFlags["subagentModel"] = parsed.subagentModel
  if (parsed.subagentEffort !== undefined) cliFlags["subagentEffort"] = parsed.subagentEffort
  if (parsed.baseUrl !== undefined) cliFlags["baseUrl"] = parsed.baseUrl
  if (parsed.reasoningEffort !== undefined) cliFlags["reasoningEffort"] = parsed.reasoningEffort
  if (parsed.themeName !== undefined) cliFlags["theme"] = parsed.themeName
  if (parsed.allowedTools !== undefined) cliFlags["allowedTools"] = [...parsed.allowedTools]
  if (parsed.disallowedTools !== undefined) cliFlags["disallowedTools"] = [...parsed.disallowedTools]
  if (parsed.tools !== undefined) cliFlags["tools"] = [...parsed.tools]
  if (parsed.allowDangerouslySkipPermissions !== undefined) {
    cliFlags["allowDangerouslySkipPermissions"] = parsed.allowDangerouslySkipPermissions
  }
  if (parsed.permissionPromptTool !== undefined) {
    cliFlags["permissionPromptTool"] = parsed.permissionPromptTool
  }
  if (appendPrompt !== undefined) cliFlags["appendSystemPrompt"] = appendPrompt
  if (parsed.addDirs !== undefined) cliFlags["additionalDirectories"] = [...parsed.addDirs]
  if (parsed.agent !== undefined) cliFlags["agent"] = parsed.agent
  if (parsed.agents !== undefined) cliFlags["agents"] = parsed.agents
  if (parsed.verbose !== undefined) {
    cliFlags["verbose"] = parsed.verbose
    if (parsed.verbose === true) cliFlags["verboseTranscript"] = true
  }
  if (parsed.debug !== undefined) cliFlags["debug"] = parsed.debug
  if (parsed.debugFile !== undefined) cliFlags["debugFile"] = parsed.debugFile

  return {
    ...(Object.keys(cliFlags).length > 0 ? { cliFlags } : {}),
    ...(parsed.settingsArgs && parsed.settingsArgs.length > 0
      ? { extraSettings: [...parsed.settingsArgs] }
      : {}),
    ...(parsed.settingSources !== undefined ? { settingSources: [...parsed.settingSources] } : {}),
    ...(parsed.bare !== undefined ? { bare: parsed.bare } : {}),
    ...(rawConfigDir && rawConfigDir.length > 0 ? { configDir: rawConfigDir } : {}),
    ...(parsed.mcpConfigs && parsed.mcpConfigs.length > 0
      ? { mcpConfigs: [...parsed.mcpConfigs] }
      : {}),
    ...(parsed.strictMcpConfig !== undefined ? { strictMcpConfig: parsed.strictMcpConfig } : {})
  }
}

export async function resolveEffectiveSystemPrompt(
  parsed: Pick<
    ParsedCliArgs,
    "systemPrompt" | "appendSystemPrompt" | "systemPromptFile" | "appendSystemPromptFile"
  >,
  cwd: string = process.cwd()
): Promise<
  | {
      readonly ok: true
      readonly systemPrompt?: string | undefined
      readonly baseSystemPrompt?: string | undefined
      readonly appendSystemPrompt?: string | undefined
    }
  | { readonly ok: false; readonly error: string }
> {
  let replacement = parsed.systemPrompt
  let appended = parsed.appendSystemPrompt

  if (parsed.systemPromptFile) {
    const resolvedPath = path.isAbsolute(parsed.systemPromptFile)
      ? parsed.systemPromptFile
      : path.resolve(cwd, parsed.systemPromptFile)
    if (!fs.existsSync(resolvedPath)) {
      return { ok: false, error: `--system-prompt-file not found: '${resolvedPath}'.` }
    }
    try {
      replacement = fs.readFileSync(resolvedPath, "utf8")
    } catch (err) {
      return {
        ok: false,
        error: `Failed to read --system-prompt-file '${resolvedPath}': ${err instanceof Error ? err.message : String(err)}`
      }
    }
  }
  if (parsed.appendSystemPromptFile) {
    const resolvedPath = path.isAbsolute(parsed.appendSystemPromptFile)
      ? parsed.appendSystemPromptFile
      : path.resolve(cwd, parsed.appendSystemPromptFile)
    if (!fs.existsSync(resolvedPath)) {
      return { ok: false, error: `--append-system-prompt-file not found: '${resolvedPath}'.` }
    }
    try {
      const fileText = fs.readFileSync(resolvedPath, "utf8")
      appended = appended ? `${appended}\n\n${fileText}` : fileText
    } catch (err) {
      return {
        ok: false,
        error: `Failed to read --append-system-prompt-file '${resolvedPath}': ${err instanceof Error ? err.message : String(err)}`
      }
    }
  }

  if (replacement !== undefined && appended !== undefined) {
    return {
      ok: true,
      systemPrompt: `${replacement}\n\n${appended}`,
      baseSystemPrompt: replacement,
      appendSystemPrompt: appended
    }
  }
  return {
    ok: true,
    ...(replacement !== undefined ? { systemPrompt: replacement, baseSystemPrompt: replacement } : {}),
    ...(appended !== undefined ? { appendSystemPrompt: appended } : {})
  }
}
