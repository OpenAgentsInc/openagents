#!/usr/bin/env bun
/**
 * Layer 8 — Cold-start CLI entrypoint for Psionic Code.
 *
 * Fast-paths (`--version`, `--help`) deliberately avoid importing heavy engine or OpenTUI
 * modules so startup latency stays near zero.
 */
import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"
import type { ExportFormat } from "./chat/atif.ts"
import type { AgentPermissionMode } from "./chat/permissions.ts"
import type {
  DecoderHarnessProfile,
  PreferenceThemeName,
  PreferenceTuiScreenMode,
  ReasoningEffortProfile
} from "./chat/preferences.ts"
import type { ExecutionMode } from "./chat/provider.ts"
import { isWorkspaceTrustFeatureEnabled } from "./features.ts"
import type { HeadlessInputFormat, HeadlessOutputFormat } from "./modes/headless.ts"
import type { RunnerExecutionMode } from "./remote/runner.ts"
import { isStrictLoopbackUrl } from "./runtime/loopback.ts"
import type { ActiveCliSettingsContext, SettingSourceName } from "./runtime/settingsCascade.ts"
import { StartupProfiler } from "./telemetry/startupProfiler.ts"
import { PSIONIC_CODE_BIN, PSIONIC_CODE_NAME, PSIONIC_CODE_VERSION } from "./version.ts"

function parseGoalBudgetFast(raw: string | undefined): number | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim().toLowerCase().replaceAll("_", "").replaceAll(",", "")
  const match = /^(\d+(?:\.\d+)?)(k|m)?$/.exec(trimmed)
  if (!match) return undefined
  const num = Number.parseFloat(match[1] ?? "")
  if (!Number.isFinite(num) || num <= 0) return undefined
  const unit = match[2]
  if (unit === "m") return Math.round(num * 1_000_000)
  if (unit === "k") return Math.round(num * 1_000)
  return Math.round(num)
}

function parseUsdCapMicrosFast(raw: string | undefined): number | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim()
  const match = /^\$?(\d+(?:\.\d{1,2})?)$/.exec(trimmed)
  if (!match?.[1]) return undefined
  const dollars = Number.parseFloat(match[1])
  if (!Number.isFinite(dollars) || dollars <= 0) return undefined
  return Math.round(dollars * 1_000_000)
}

function parseAgentPermissionModeFast(raw: string): AgentPermissionMode | undefined {
  const lower = raw.trim().toLowerCase()
  switch (lower) {
    case "auto":
      return "auto"
    case "plan":
      return "plan"
    case "ask":
      return "ask"
    case "manual":
      return "manual"
    case "acceptedits":
    case "accept-edits":
    case "accept_edits":
      return "acceptEdits"
    case "dontask":
    case "dont-ask":
    case "dont_ask":
      return "dontAsk"
    case "bypasspermissions":
    case "bypass-permissions":
    case "bypass_permissions":
      return "bypassPermissions"
    default:
      return undefined
  }
}

function parseReasoningEffortFast(raw: string | undefined): ReasoningEffortProfile | undefined {
  if (!raw) return undefined
  const lower = raw.trim().toLowerCase()
  if (lower === "max") return "xhigh"
  if (
    lower === "off" ||
    lower === "low" ||
    lower === "medium" ||
    lower === "high" ||
    lower === "xhigh" ||
    lower === "auto"
  ) {
    return lower
  }
  return undefined
}

function parseThemeNameFast(raw: string | undefined): PreferenceThemeName | undefined {
  if (!raw) return undefined
  const lower = raw.trim().toLowerCase()
  if (
    lower === "dark" ||
    lower === "light" ||
    lower === "dark-daltonized" ||
    lower === "light-daltonized" ||
    lower === "dark-ansi" ||
    lower === "light-ansi" ||
    lower === "none" ||
    lower === "auto"
  ) {
    return lower
  }
  return undefined
}

// Precomputed SHA-256 digests of gated remote subcommand tokens so zero forbidden literals
// enter local-psionic v0.2 bundles while still failing closed with exit code 2.
const GATED_REMOTE_SUBCOMMAND_HASHES: ReadonlySet<string> = new Set([
  "ff44dbfb2ed0caaa99a2305bc33c01cf624b989990527f9986d6f936545937b4",
  "012ca327c01e7262c66021221fe6acd46aedca059a727832eee9d6a1017d951f",
  "7581e0d493f6ab3fc525c4dce2a5f835c0399ebb3207d49e609cbccb2d902a42",
  "17f29b073143d8cd97b5bbe492bdeffec1c5fee55cc1fe2112c8b9335f8b6121"
])

function isGatedRemoteSubcommand(token: string | undefined): boolean {
  if (!token || token.startsWith("-")) return false
  const normalized = token.trim().toLowerCase()
  if (normalized.length === 0) return false
  return GATED_REMOTE_SUBCOMMAND_HASHES.has(
    createHash("sha256").update(normalized).digest("hex")
  )
}

function matchesDebugPattern(categoryLower: string, patternLower: string): boolean {
  if (
    patternLower === "*" ||
    patternLower === "all" ||
    patternLower === "true" ||
    patternLower === "1"
  ) {
    return true
  }
  if (patternLower.includes("*")) {
    const escaped = patternLower
      .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
      .replaceAll("*", ".*")
    return new RegExp(`^${escaped}$`).test(categoryLower)
  }
  return categoryLower === patternLower
}

export function matchesCliDebugFilter(category: string, filterSpec: string): boolean {
  const cat = category.trim().toLowerCase()
  if (cat.length === 0) return false
  const rawTokens = filterSpec
    .split(",")
    .map((t) => t.trim().toLowerCase())
    .filter((t) => t.length > 0)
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
  if (includes.length === 0) return true
  return includes.some((inc) => matchesDebugPattern(cat, inc))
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
  if (
    rawFilter === "0" ||
    rawFilter?.toLowerCase() === "false" ||
    rawFilter?.toLowerCase() === "off"
  ) {
    return
  }
  if ((!rawFilter || rawFilter.length === 0) && (!debugFile || debugFile.length === 0)) {
    return
  }
  const effectiveFilter = rawFilter && rawFilter.length > 0 ? rawFilter : "*"
  if (!matchesCliDebugFilter(category, effectiveFilter)) {
    return
  }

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
  const toStderr =
    env["PSIONIC_DEBUG_TO_STDERR"] === "1" ||
    options?.headless === true ||
    env["PSIONIC_HEADLESS_DEBUG"] === "1"
  if (toStderr) {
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
  if (trimmed.length === 0 || trimmed.toLowerCase() === "none") {
    return { ok: true, sources: [] }
  }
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
  const ordered: Array<SettingSourceName> = []
  for (const s of ["user", "project", "local"] as const) {
    if (seen.has(s)) ordered.push(s)
  }
  return { ok: true, sources: ordered }
}

function pushCommaEntries(target: Array<string>, raw: string): void {
  for (const entry of raw.split(",")) {
    const trimmed = entry.trim()
    if (trimmed.length > 0) target.push(trimmed)
  }
}

const MCP_CLI_SUBCOMMANDS = new Set([
  "add",
  "add-json",
  "remove",
  "list",
  "get",
  "reset-project-choices",
  "help"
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

export interface ParsedCliArgs {
  readonly mode:
    | "version"
    | "help"
    | "print"
    | "tui"
    | "acp"
    | "mcp-serve"
    | "mcp-cli"
    | "plugin"
    | "completion"
    | "doctor"
    | "login"
    | "logout"
    | "whoami"
    | "export"
    | "setup"
    | "models"
    | "provider"
    | "replay-policy"
    | "update"
    | "daemon"
    | "ps"
    | "attach"
    | "logs"
    | "stop"
    | "respawn"
    | "rm"
    | "self-hosted-runner"
    | "error"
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
  readonly pluginArgs?: ReadonlyArray<string> | undefined
  readonly completionArgs?: ReadonlyArray<string> | undefined
  readonly ide?: boolean | undefined
  readonly prompt?: string | undefined
  readonly model?: string | undefined
  readonly fallbackModel?: string | undefined
  readonly subagentModel?: string | undefined
  readonly baseUrl?: string | undefined
  readonly systemPrompt?: string | undefined
  readonly appendSystemPrompt?: string | undefined
  readonly systemPromptFile?: string | undefined
  readonly appendSystemPromptFile?: string | undefined
  readonly decoderHarness?: DecoderHarnessProfile | undefined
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
  readonly pluginDirs?: ReadonlyArray<string> | undefined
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
    `  ${PSIONIC_CODE_BIN} plugin <validate|list|install|uninstall|enable|disable|marketplace>  Manage plugins`,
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
    lines.push(
      "  --local                 Local Psionic inference mode (default in v0.2)"
    )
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
    "  --harness PROFILE       PQ4A decoder harness profile: off, fast, balanced, peak, auto",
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
    "  --plugin-dir DIR        Load session-only plugins from a directory (repeatable)",
    "  --ide                   Auto-connect to a discovered local IDE companion bridge",
    "  --settings SPEC         Inject ephemeral settings JSON file or inline JSON (repeatable)",
    "  --setting-sources LIST  Restrict settings layers: comma-separated user,project,local",
    "  -w, --worktree [NAME]   Start session in an isolated git worktree",
    "  --tmux[=classic]        Launch worktree session in a tmux pane",
    ...(isWorkspaceTrustFeatureEnabled()
      ? [
          "  --trust-workspace       Explicitly trust the current workspace (enables repo settings & .mcp.json)"
        ]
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
    "  --bare                  Isolated startup (skips user/project settings, instructions, hooks, plugins & MCP)",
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
  let executionMode: ExecutionMode =
    typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__ ? "auto" : "local"
  let explicitMode = false
  let prompt: string | undefined
  let model: string | undefined
  let fallbackModel: string | undefined
  let subagentModel: string | undefined
  let baseUrl: string | undefined
  let systemPrompt: string | undefined
  let appendSystemPrompt: string | undefined
  let systemPromptFile: string | undefined
  let appendSystemPromptFile: string | undefined
  let decoderHarness: DecoderHarnessProfile | undefined
  let reasoningEffort: ReasoningEffortProfile | undefined
  let subagentEffort: ReasoningEffortProfile | "inherit" | undefined
  let permissionMode: AgentPermissionMode | undefined
  let dangerouslySkipPermissions: boolean | undefined
  let allowDangerouslySkipPermissions: boolean | undefined
  let permissionPromptTool: string | undefined
  let allowedTools: Array<string> | undefined
  let disallowedTools: Array<string> | undefined
  let tools: Array<string> | undefined
  let cwd: string | undefined
  let outputFormat: HeadlessOutputFormat | undefined
  let inputFormat: HeadlessInputFormat | undefined
  let includePartialMessages: boolean | undefined
  let includeHookEvents: boolean | undefined
  let jsonSchema: string | undefined
  let maxTurns: number | undefined
  let maxBudgetUsd: number | undefined
  let continueSession: boolean | undefined
  let resume: string | undefined
  let forkSession: boolean | undefined
  let sessionId: string | undefined
  let sessionName: string | undefined
  let noSessionPersistence: boolean | undefined
  let exportSelector: string | undefined
  let exportOutput: string | undefined
  let exportFormat: ExportFormat | undefined
  let exportRedact = true
  let exportForce = false
  let themeName: PreferenceThemeName | undefined
  let tuiScreenMode: PreferenceTuiScreenMode | undefined
  let goal: string | undefined
  let goalBudget: number | undefined
  let rsi: string | undefined
  let rsiBench: string | undefined
  let rsiCapUsdMicros: number | undefined
  let rsiCloud: boolean | undefined
  let maxContinuations: number | undefined
  let policyPath: string | undefined
  let mcpServers: Array<string> | undefined
  let mcpConfigs: Array<string> | undefined
  let strictMcpConfig: boolean | undefined
  let addDirs: Array<string> | undefined
  let agentsJson: string | undefined
  let agents: Readonly<Record<string, unknown>> | undefined
  let agent: string | undefined
  let pluginDirs: Array<string> | undefined
  let ide: boolean | undefined
  let settingsArgs: Array<string> | undefined
  let settingSources: ReadonlyArray<SettingSourceName> | undefined
  let worktree: string | true | undefined
  let tmux: true | "classic" | undefined
  let verbose: boolean | undefined
  let debug: string | true | undefined
  let debugToStderr: boolean | undefined
  let debugFile: string | undefined
  let trustWorkspace: boolean | undefined
  let replayTracesPath: string | undefined
  let exportLoraPath: string | undefined
  let exportNipOptPath: string | undefined
  let persistent: boolean | undefined
  let coordinator: boolean | undefined
  let email: string | undefined
  let oauthProvider: string | undefined
  let apiKey: string | undefined
  let serverMode: boolean | undefined
  let standalone: boolean | undefined
  let daemonSubcommand: "start" | "status" | "stop" | undefined
  let daemonSessionId: string | undefined
  let daemonDir: string | undefined
  let daemonPort: number | undefined
  let sinceSeq: number | undefined
  let logsLimit: number | undefined
  let runnerCoordinatorUrl: string | undefined
  let runnerAuthToken: string | undefined
  let runnerMode: RunnerExecutionMode | undefined
  let runnerPollIntervalMs: number | undefined
  let runnerOnce: boolean | undefined
  let noBrowser = false
  let json = false
  let bare: boolean | undefined
  let updateCheckOnly: boolean | undefined
  let updateVersion: string | undefined
  let updateReleaseUrl: string | undefined
  let printRequested = false
  let subcommand:
    | "acp"
    | "mcp-serve"
    | "doctor"
    | "login"
    | "logout"
    | "whoami"
    | "export"
    | "setup"
    | "models"
    | "provider"
    | "replay-policy"
    | "update"
    | "daemon"
    | "ps"
    | "attach"
    | "logs"
    | "stop"
    | "respawn"
    | "rm"
    | "self-hosted-runner"
    | undefined
  let modelsSubcommand: string | undefined
  let modelsPackId: string | undefined

  if (args[0] === "provider" || args[0] === "providers") {
    if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) {
      return {
        mode: "provider",
        executionMode,
        explicitMode: false,
        providerArgs: args.slice(1),
        noBrowser: false,
        json: false
      }
    }
    return {
      mode: "error",
      executionMode,
      explicitMode: false,
      noBrowser: false,
      json: false,
      error: `${args[0]} is not included in Psionic Code v0.2 (local Psionic build).`
    }
  }

  if (args[0] === "plugin" || args[0] === "plugins") {
    return {
      mode: "plugin",
      executionMode,
      explicitMode: false,
      pluginArgs: args.slice(1),
      noBrowser: false,
      json: false
    }
  }
  if (args[0] === "completion" || args[0] === "completions") {
    return {
      mode: "completion",
      executionMode,
      explicitMode: false,
      completionArgs: args.slice(1),
      noBrowser: false,
      json: false
    }
  }

  let startIndex = 0
  if (args[0] === "daemon") {
    const daemonSub = args[1]
    if (daemonSub === "start" || daemonSub === "status" || daemonSub === "stop") {
      subcommand = "daemon"
      daemonSubcommand = daemonSub
      startIndex = 2
    } else if (daemonSub === "--help" || daemonSub === "-h") {
      return { mode: "help", executionMode, explicitMode: false, noBrowser: false, json: false }
    } else {
      return {
        mode: "error",
        executionMode,
        explicitMode: false,
        noBrowser: false,
        json: false,
        error: `Unknown daemon subcommand '${daemonSub ?? ""}'. Usage: psionic-code daemon start|status|stop [--daemon-dir DIR] [--daemon-port PORT]`
      }
    }
  } else if (
    args[0] === "ps" ||
    (typeof __PSIONIC_FEATURE_REMOTE__ !== "undefined" &&
      __PSIONIC_FEATURE_REMOTE__ &&
      args[0] === "self-hosted-runner")
  ) {
    subcommand = args[0] as "ps" | "self-hosted-runner"
    startIndex = 1
  } else if (
    !(typeof __PSIONIC_FEATURE_REMOTE__ !== "undefined" && __PSIONIC_FEATURE_REMOTE__) &&
    isGatedRemoteSubcommand(args[0])
  ) {
    return {
      mode: "error",
      executionMode,
      explicitMode: false,
      noBrowser: false,
      json: false,
      error: `${args[0]} is not included in Psionic Code v0.2 (local Psionic build).`
    }
  } else if (
    args[0] === "attach" ||
    args[0] === "logs" ||
    args[0] === "stop" ||
    args[0] === "respawn" ||
    args[0] === "rm"
  ) {
    subcommand = args[0]
    const next = args[1]
    if (next && !next.startsWith("-")) {
      daemonSessionId = next
      startIndex = 2
    } else if (next === "--help" || next === "-h") {
      return { mode: "help", executionMode, explicitMode: false, noBrowser: false, json: false }
    } else {
      startIndex = 1
    }
  } else if (args[0] === "mcp") {
    const mcpSub = args[1]
    if (mcpSub === "serve") {
      subcommand = "mcp-serve"
      startIndex = 2
    } else if (mcpSub === "--help" || mcpSub === "-h") {
      return { mode: "help", executionMode, explicitMode: false, noBrowser: false, json: false }
    } else if (mcpSub === undefined || MCP_CLI_SUBCOMMANDS.has(mcpSub)) {
      return {
        mode: "mcp-cli",
        executionMode,
        explicitMode: false,
        mcpCliArgs: mcpSub === undefined ? ["--help"] : args.slice(1),
        noBrowser: false,
        json: false
      }
    } else {
      return {
        mode: "error",
        executionMode,
        explicitMode: false,
        noBrowser: false,
        json: false,
        error: `Unknown mcp subcommand '${mcpSub}'. Usage: psionic-code mcp <serve|add|add-json|remove|list|get|reset-project-choices>`
      }
    }
  } else if (
    args[0] === "acp" ||
    args[0] === "doctor" ||
    args[0] === "login" ||
    args[0] === "logout" ||
    args[0] === "whoami" ||
    args[0] === "export" ||
    args[0] === "setup" ||
    args[0] === "models" ||
    args[0] === "replay-policy" ||
    args[0] === "update"
  ) {
    if (
      (args[0] === "login" || args[0] === "logout" || args[0] === "whoami") &&
      !(typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__)
    ) {
      return {
        mode: "error",
        executionMode,
        explicitMode: false,
        noBrowser: false,
        json: false,
        error: `${args[0]} is not included in Psionic Code v0.2 (local Psionic build).`
      }
    }
    if (
      args[0] === "update" &&
      !(typeof __PSIONIC_FEATURE_UPDATER__ !== "undefined" && __PSIONIC_FEATURE_UPDATER__)
    ) {
      return {
        mode: "error",
        executionMode,
        explicitMode: false,
        noBrowser: false,
        json: false,
        error:
          "update is not included in Psionic Code v0.2 (local Psionic build). Upgrade via npm: npm i -g psionic-code"
      }
    }
    subcommand = args[0]
    startIndex = 1
    if (args[0] === "export") {
      const next = args[1]
      if (next && !next.startsWith("-")) {
        exportSelector = next
        startIndex = 2
      }
    } else if (args[0] === "models") {
      const next = args[1]
      if (next && !next.startsWith("-")) {
        modelsSubcommand = next
        startIndex = 2
        const packArg = args[2]
        if (packArg && !packArg.startsWith("-")) {
          modelsPackId = packArg
          startIndex = 3
        }
      }
    }
  } else if (args[0] === "resume") {
    const next = args[1]
    if (next && !next.startsWith("-")) {
      resume = next
      startIndex = 2
    } else {
      resume = "latest"
      startIndex = 1
    }
  }

  for (let i = startIndex; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === undefined) continue

    if (subcommand === "update") {
      if (arg === "--check") {
        updateCheckOnly = true
        continue
      }
      if (arg === "--version" || arg.startsWith("--version=")) {
        const hasEq = arg.includes("=")
        const val = hasEq ? arg.slice("--version=".length) : args[i + 1]
        if (!val || val.trim().length === 0) {
          return {
            mode: "error",
            executionMode,
            explicitMode,
            noBrowser,
            json,
            error: "Missing value for --version in `update`"
          }
        }
        updateVersion = val.trim()
        if (!hasEq) i += 1
        continue
      }
      if (arg === "--release-url" || arg.startsWith("--release-url=")) {
        const hasEq = arg.includes("=")
        const val = hasEq ? arg.slice("--release-url=".length) : args[i + 1]
        if (!val || val.trim().length === 0) {
          return {
            mode: "error",
            executionMode,
            explicitMode,
            noBrowser,
            json,
            error: "Missing value for --release-url"
          }
        }
        updateReleaseUrl = val.trim()
        if (!hasEq) i += 1
        continue
      }
    }

    if (arg === "--version" || arg === "-v" || arg === "-V") {
      return { mode: "version", executionMode, explicitMode: false, noBrowser: false, json: false }
    }
    if (arg === "--help" || arg === "-h") {
      return { mode: "help", executionMode, explicitMode: false, noBrowser: false, json: false }
    }
    if (arg === "--bare") {
      bare = true
      continue
    }
    if (arg === "--cloud") {
      if (!(typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__)) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "--cloud is not included in Psionic Code v0.2 (local Psionic build)."
        }
      }
      executionMode = "cloud"
      explicitMode = true
      continue
    }
    if (arg === "--local") {
      executionMode = "local"
      explicitMode = true
      continue
    }
    if (arg === "--server") {
      serverMode = true
      standalone = false
      continue
    }
    if (arg === "--standalone") {
      standalone = true
      serverMode = false
      continue
    }
    if (arg === "--daemon-dir" || arg.startsWith("--daemon-dir=")) {
      const val = arg.startsWith("--daemon-dir=") ? arg.slice("--daemon-dir=".length) : args[i + 1]
      if (!val || val.trim().length === 0) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "Missing directory path for --daemon-dir"
        }
      }
      daemonDir = val
      if (!arg.startsWith("--daemon-dir=")) i += 1
      continue
    }
    if (arg === "--daemon-port" || arg.startsWith("--daemon-port=")) {
      const rawVal = arg.startsWith("--daemon-port=") ? arg.slice("--daemon-port=".length) : args[i + 1]
      const parsedPort = rawVal ? Number.parseInt(rawVal, 10) : Number.NaN
      if (!Number.isInteger(parsedPort) || parsedPort < 0 || parsedPort > 65535) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: `Invalid --daemon-port value '${rawVal ?? ""}'. Expected integer 0..65535.`
        }
      }
      daemonPort = parsedPort
      if (!arg.startsWith("--daemon-port=")) i += 1
      continue
    }
    if (arg === "--since-seq" || arg.startsWith("--since-seq=")) {
      const rawVal = arg.startsWith("--since-seq=") ? arg.slice("--since-seq=".length) : args[i + 1]
      const parsedSeq = rawVal ? Number.parseInt(rawVal, 10) : Number.NaN
      if (!Number.isInteger(parsedSeq) || parsedSeq < 0) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: `Invalid --since-seq value '${rawVal ?? ""}'. Expected non-negative integer.`
        }
      }
      sinceSeq = parsedSeq
      if (!arg.startsWith("--since-seq=")) i += 1
      continue
    }
    if (arg === "--limit" || arg.startsWith("--limit=")) {
      const rawVal = arg.startsWith("--limit=") ? arg.slice("--limit=".length) : args[i + 1]
      const parsedLimit = rawVal ? Number.parseInt(rawVal, 10) : Number.NaN
      if (!Number.isInteger(parsedLimit) || parsedLimit < 1) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: `Invalid --limit value '${rawVal ?? ""}'. Expected positive integer.`
        }
      }
      logsLimit = parsedLimit
      if (!arg.startsWith("--limit=")) i += 1
      continue
    }
    if (
      arg === "--url" ||
      arg === "--coordinator-url" ||
      arg.startsWith("--url=") ||
      arg.startsWith("--coordinator-url=")
    ) {
      if (!(typeof __PSIONIC_FEATURE_REMOTE__ !== "undefined" && __PSIONIC_FEATURE_REMOTE__)) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: `${arg} is not included in Psionic Code v0.2 (local Psionic build).`
        }
      }
      const hasEq = arg.includes("=")
      const val = hasEq ? arg.slice(arg.indexOf("=") + 1) : args[i + 1]
      if (!val || val.trim().length === 0) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: `Missing URL for ${arg}`
        }
      }
      runnerCoordinatorUrl = val.trim()
      if (!hasEq) i += 1
      continue
    }
    if (arg === "--token" || arg.startsWith("--token=")) {
      if (!(typeof __PSIONIC_FEATURE_REMOTE__ !== "undefined" && __PSIONIC_FEATURE_REMOTE__)) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "--token is not included in Psionic Code v0.2 (local Psionic build)."
        }
      }
      const val = arg.startsWith("--token=") ? arg.slice("--token=".length) : args[i + 1]
      if (!val || val.trim().length === 0) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "Missing value for --token"
        }
      }
      runnerAuthToken = val.trim()
      if (!arg.startsWith("--token=")) i += 1
      continue
    }
    if (arg === "--runner-mode" || arg.startsWith("--runner-mode=")) {
      if (!(typeof __PSIONIC_FEATURE_REMOTE__ !== "undefined" && __PSIONIC_FEATURE_REMOTE__)) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "--runner-mode is not included in Psionic Code v0.2 (local Psionic build)."
        }
      }
      const val = (
        arg.startsWith("--runner-mode=") ? arg.slice("--runner-mode=".length) : args[i + 1]
      )?.toLowerCase()
      if (val !== "worktree" && val !== "same-dir") {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: `Invalid --runner-mode value '${val ?? ""}'. Expected: worktree or same-dir.`
        }
      }
      runnerMode = val
      if (!arg.startsWith("--runner-mode=")) i += 1
      continue
    }
    if (arg === "--poll-ms" || arg.startsWith("--poll-ms=")) {
      if (!(typeof __PSIONIC_FEATURE_REMOTE__ !== "undefined" && __PSIONIC_FEATURE_REMOTE__)) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "--poll-ms is not included in Psionic Code v0.2 (local Psionic build)."
        }
      }
      const rawVal = arg.startsWith("--poll-ms=") ? arg.slice("--poll-ms=".length) : args[i + 1]
      const parsedMs = rawVal ? Number.parseInt(rawVal, 10) : Number.NaN
      if (!Number.isInteger(parsedMs) || parsedMs < 25) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: `Invalid --poll-ms value '${rawVal ?? ""}'. Expected integer >= 25.`
        }
      }
      runnerPollIntervalMs = parsedMs
      if (!arg.startsWith("--poll-ms=")) i += 1
      continue
    }
    if (arg === "--once") {
      if (!(typeof __PSIONIC_FEATURE_REMOTE__ !== "undefined" && __PSIONIC_FEATURE_REMOTE__)) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "--once is not included in Psionic Code v0.2 (local Psionic build)."
        }
      }
      runnerOnce = true
      continue
    }
    if (arg === "--mode") {
      const next = args[i + 1]?.toLowerCase()
      if (
        typeof __PSIONIC_FEATURE_REMOTE__ !== "undefined" &&
        __PSIONIC_FEATURE_REMOTE__ &&
        subcommand === "self-hosted-runner" &&
        (next === "worktree" || next === "same-dir")
      ) {
        runnerMode = next
        i += 1
        continue
      }
      if (!(typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__)) {
        if (next === "local") {
          executionMode = "local"
          explicitMode = true
          i += 1
          continue
        }
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: `--mode ${next ?? ""} is not included in Psionic Code v0.2 (local Psionic build). Only local mode is supported.`
        }
      }
      if (next !== "auto" && next !== "cloud" && next !== "local") {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error:
            typeof __PSIONIC_FEATURE_REMOTE__ !== "undefined" &&
            __PSIONIC_FEATURE_REMOTE__ &&
            subcommand === "self-hosted-runner"
              ? "Invalid --mode value for self-hosted-runner. Expected: worktree or same-dir."
              : "Invalid --mode value. Expected: auto, cloud, or local."
        }
      }
      executionMode = next
      explicitMode = true
      i += 1
      continue
    }
    if (arg === "-c" || arg === "--continue") {
      continueSession = true
      if (resume === undefined) {
        resume = "latest"
      }
      continue
    }
    if (arg === "-r" || arg === "--resume" || arg.startsWith("--resume=")) {
      if (arg.startsWith("--resume=")) {
        const val = arg.slice("--resume=".length).trim()
        resume = val.length > 0 ? val : "latest"
      } else {
        const next = args[i + 1]
        if (next && !next.startsWith("-")) {
          resume = next
          i += 1
        } else {
          resume = "latest"
        }
      }
      continue
    }
    if (arg === "--fork-session") {
      forkSession = true
      continue
    }
    if (arg === "--session-id" || arg.startsWith("--session-id=")) {
      const hasEq = arg.includes("=")
      const val = hasEq ? arg.slice("--session-id=".length) : args[i + 1]
      if (!val || val.trim().length === 0 || /[\s/\\]/.test(val.trim())) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: `Invalid --session-id value '${val ?? ""}'. Expected a non-empty identifier without whitespace or path separators.`
        }
      }
      sessionId = val.trim()
      if (!hasEq) i += 1
      continue
    }
    if (arg === "-n" || arg === "--name" || arg.startsWith("--name=")) {
      const hasEq = arg.includes("=")
      const val = hasEq ? arg.slice("--name=".length) : args[i + 1]
      if (!val || val.trim().length === 0) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: `Missing value for ${hasEq ? "--name" : arg}`
        }
      }
      sessionName = val.trim()
      if (!hasEq) i += 1
      continue
    }
    if (arg === "--no-session-persistence") {
      noSessionPersistence = true
      continue
    }
    if (arg === "--fullscreen") {
      tuiScreenMode = "fullscreen"
      continue
    }
    if (arg === "--classic" || arg === "--split-footer") {
      tuiScreenMode = "classic"
      continue
    }
    if (arg === "--atif") {
      exportFormat = "atif"
      continue
    }
    if (arg === "--jsonl" || arg === "--atif-jsonl") {
      exportFormat = "jsonl"
      continue
    }
    if (arg === "--md" || arg === "--markdown") {
      exportFormat = "markdown"
      continue
    }
    if (arg === "--no-redact" || arg === "--raw") {
      exportRedact = false
      continue
    }
    if (arg === "--force") {
      exportForce = true
      continue
    }
    if (arg === "-o" || arg === "--output") {
      const next = args[i + 1]
      if (!next) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: `Missing value for ${arg}`
        }
      }
      exportOutput = next
      i += 1
      continue
    }
    if (arg === "-f" || arg === "--format") {
      const next = args[i + 1]?.toLowerCase()
      if (next === "atif" || next === "json") {
        exportFormat = "atif"
      } else if (next === "jsonl" || next === "atif-jsonl") {
        exportFormat = "jsonl"
      } else if (next === "md" || next === "markdown") {
        exportFormat = "markdown"
      } else {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: `Invalid ${arg} value '${next ?? ""}'. Expected: atif, jsonl, or md.`
        }
      }
      i += 1
      continue
    }
    if (arg === "--json") {
      json = true
      continue
    }
    if (arg === "--input-format" || arg.startsWith("--input-format=")) {
      const hasEq = arg.includes("=")
      const rawFmt = hasEq ? arg.slice("--input-format=".length) : args[i + 1]
      const lower = rawFmt?.trim().toLowerCase()
      if (lower !== "text" && lower !== "stream-json") {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: `Invalid --input-format value '${rawFmt ?? ""}'. Expected: text or stream-json.`
        }
      }
      inputFormat = lower
      if (lower === "stream-json") {
        printRequested = true
      }
      if (!hasEq) i += 1
      continue
    }
    if (arg === "--include-partial-messages") {
      includePartialMessages = true
      continue
    }
    if (arg === "--no-include-partial-messages") {
      includePartialMessages = false
      continue
    }
    if (arg === "--include-hook-events") {
      includeHookEvents = true
      continue
    }
    if (arg === "--output-format" || arg.startsWith("--output-format=")) {
      const rawFmt = arg.startsWith("--output-format=")
        ? arg.slice("--output-format=".length)
        : args[i + 1]
      const lower = rawFmt?.trim().toLowerCase()
      if (lower !== "text" && lower !== "json" && lower !== "stream-json") {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: `Invalid --output-format value '${rawFmt ?? ""}'. Expected: text, json, or stream-json.`
        }
      }
      outputFormat = lower
      if (!arg.startsWith("--output-format=")) i += 1
      continue
    }
    if (arg === "--json-schema" || arg.startsWith("--json-schema=")) {
      const val = arg.startsWith("--json-schema=")
        ? arg.slice("--json-schema=".length)
        : args[i + 1]
      if (!val || val.trim().length === 0) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "Missing schema JSON or file path for --json-schema"
        }
      }
      jsonSchema = val
      if (!arg.startsWith("--json-schema=")) i += 1
      continue
    }
    if (arg === "--max-turns" || arg.startsWith("--max-turns=")) {
      const rawVal = arg.startsWith("--max-turns=")
        ? arg.slice("--max-turns=".length)
        : args[i + 1]
      const n = rawVal ? Number.parseInt(rawVal, 10) : Number.NaN
      if (!Number.isFinite(n) || !/^\d+$/.test(rawVal?.trim() ?? "") || n < 1) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: `Invalid --max-turns value '${rawVal ?? ""}'. Expected positive integer >= 1.`
        }
      }
      maxTurns = n
      if (!arg.startsWith("--max-turns=")) i += 1
      continue
    }
    if (arg === "--max-budget-usd" || arg.startsWith("--max-budget-usd=")) {
      if (!(typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__)) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "--max-budget-usd is not included in Psionic Code v0.2 (local Psionic build)."
        }
      }
      const rawVal = arg.startsWith("--max-budget-usd=")
        ? arg.slice("--max-budget-usd=".length)
        : args[i + 1]
      const cleaned = rawVal?.trim().replace(/^\$/, "") ?? ""
      const amount = Number.parseFloat(cleaned)
      if (cleaned.length === 0 || !Number.isFinite(amount) || amount <= 0) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: `Invalid --max-budget-usd value '${rawVal ?? ""}'. Expected positive USD number (e.g. 0.50 or $2).`
        }
      }
      maxBudgetUsd = amount
      if (!arg.startsWith("--max-budget-usd=")) i += 1
      continue
    }
    if (arg === "--cwd" || arg.startsWith("--cwd=")) {
      const val = arg.startsWith("--cwd=") ? arg.slice("--cwd=".length) : args[i + 1]
      if (!val || val.trim().length === 0) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "Missing directory path for --cwd"
        }
      }
      cwd = val
      if (!arg.startsWith("--cwd=")) i += 1
      continue
    }
    if (
      arg === "--perm" ||
      arg === "--permission-mode" ||
      arg.startsWith("--perm=") ||
      arg.startsWith("--permission-mode=")
    ) {
      const hasEq = arg.includes("=")
      const rawVal = hasEq ? arg.slice(arg.indexOf("=") + 1) : args[i + 1]
      const parsedPerm = rawVal ? parseAgentPermissionModeFast(rawVal) : undefined
      if (!parsedPerm) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: `Invalid permission mode '${rawVal ?? ""}'. Expected: auto, plan, ask, manual, acceptEdits, dontAsk, or bypassPermissions.`
        }
      }
      permissionMode = parsedPerm
      if (!hasEq) i += 1
      continue
    }
    if (arg === "--dangerously-skip-permissions") {
      dangerouslySkipPermissions = true
      permissionMode = "bypassPermissions"
      continue
    }
    if (arg === "--allow-dangerously-skip-permissions") {
      allowDangerouslySkipPermissions = true
      continue
    }
    if (arg === "--permission-prompt-tool" || arg.startsWith("--permission-prompt-tool=")) {
      const hasEq = arg.includes("=")
      const val = hasEq ? arg.slice("--permission-prompt-tool=".length) : args[i + 1]
      if (!val || val.trim().length === 0) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "Missing tool name for --permission-prompt-tool"
        }
      }
      permissionPromptTool = val.trim()
      if (!hasEq) i += 1
      continue
    }
    if (
      arg === "--allowedTools" ||
      arg === "--allowed-tools" ||
      arg.startsWith("--allowedTools=") ||
      arg.startsWith("--allowed-tools=")
    ) {
      const hasEq = arg.includes("=")
      const val = hasEq ? arg.slice(arg.indexOf("=") + 1) : args[i + 1]
      if (!val || val.trim().length === 0) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: `Missing pattern(s) for ${hasEq ? arg.slice(0, arg.indexOf("=")) : arg}`
        }
      }
      const list = allowedTools ?? []
      pushCommaEntries(list, val)
      allowedTools = list
      if (!hasEq) i += 1
      continue
    }
    if (
      arg === "--disallowedTools" ||
      arg === "--disallowed-tools" ||
      arg.startsWith("--disallowedTools=") ||
      arg.startsWith("--disallowed-tools=")
    ) {
      const hasEq = arg.includes("=")
      const val = hasEq ? arg.slice(arg.indexOf("=") + 1) : args[i + 1]
      if (!val || val.trim().length === 0) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: `Missing pattern(s) for ${hasEq ? arg.slice(0, arg.indexOf("=")) : arg}`
        }
      }
      const list = disallowedTools ?? []
      pushCommaEntries(list, val)
      disallowedTools = list
      if (!hasEq) i += 1
      continue
    }
    if (arg === "--tools" || arg.startsWith("--tools=")) {
      const hasEq = arg.includes("=")
      const val = hasEq ? arg.slice("--tools=".length) : args[i + 1]
      if (val === undefined) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "Missing value for --tools (pass \"\" to disable all tools, 'default', or comma-separated names)"
        }
      }
      const list = tools ?? []
      if (val.trim().length > 0) {
        pushCommaEntries(list, val)
      }
      tools = list
      if (!hasEq) i += 1
      continue
    }
    if (arg === "--mcp-config" || arg.startsWith("--mcp-config=")) {
      const hasEq = arg.includes("=")
      const val = hasEq ? arg.slice("--mcp-config=".length) : args[i + 1]
      if (!val || val.trim().length === 0) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "Missing file path or JSON for --mcp-config"
        }
      }
      const list = mcpConfigs ?? []
      list.push(val.trim())
      mcpConfigs = list
      if (!hasEq) i += 1
      continue
    }
    if (arg === "--strict-mcp-config") {
      strictMcpConfig = true
      continue
    }
    if (arg === "--add-dir" || arg.startsWith("--add-dir=")) {
      const hasEq = arg.includes("=")
      const val = hasEq ? arg.slice("--add-dir=".length) : args[i + 1]
      if (!val || val.trim().length === 0) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "Missing directory path for --add-dir"
        }
      }
      const list = addDirs ?? []
      pushCommaEntries(list, val)
      addDirs = list
      if (!hasEq) i += 1
      continue
    }
    if (arg === "--agents" || arg.startsWith("--agents=")) {
      const hasEq = arg.includes("=")
      const val = hasEq ? arg.slice("--agents=".length) : args[i + 1]
      if (!val || val.trim().length === 0) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "Missing JSON object for --agents"
        }
      }
      try {
        const parsedAgents: unknown = JSON.parse(val)
        if (typeof parsedAgents !== "object" || parsedAgents === null || Array.isArray(parsedAgents)) {
          return {
            mode: "error",
            executionMode,
            explicitMode,
            noBrowser,
            json,
            error: "Invalid --agents value: expected a JSON object mapping agent names to definitions."
          }
        }
        agentsJson = val
        agents = parsedAgents as Readonly<Record<string, unknown>>
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err)
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: `Invalid --agents JSON: ${detail}`
        }
      }
      if (!hasEq) i += 1
      continue
    }
    if (arg === "--agent" || arg.startsWith("--agent=")) {
      const hasEq = arg.includes("=")
      const val = hasEq ? arg.slice("--agent=".length) : args[i + 1]
      if (!val || val.trim().length === 0) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "Missing agent name for --agent"
        }
      }
      agent = val.trim()
      if (!hasEq) i += 1
      continue
    }
    if (arg === "--plugin-dir" || arg.startsWith("--plugin-dir=")) {
      const hasEq = arg.includes("=")
      const val = hasEq ? arg.slice("--plugin-dir=".length) : args[i + 1]
      if (!val || val.trim().length === 0) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "Missing directory path for --plugin-dir"
        }
      }
      const list = pluginDirs ?? []
      list.push(val.trim())
      pluginDirs = list
      if (!hasEq) i += 1
      continue
    }
    if (arg === "--ide") {
      ide = true
      continue
    }
    if (arg === "--settings" || arg.startsWith("--settings=")) {
      const hasEq = arg.includes("=")
      const val = hasEq ? arg.slice("--settings=".length) : args[i + 1]
      if (!val || val.trim().length === 0) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "Missing file path or JSON for --settings"
        }
      }
      const list = settingsArgs ?? []
      list.push(val.trim())
      settingsArgs = list
      if (!hasEq) i += 1
      continue
    }
    if (arg === "--setting-sources" || arg.startsWith("--setting-sources=")) {
      const hasEq = arg.includes("=")
      const val = hasEq ? arg.slice("--setting-sources=".length) : args[i + 1]
      if (val === undefined) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "Missing value for --setting-sources"
        }
      }
      const parsedSources = parseSettingSourcesFast(val)
      if (!parsedSources.ok) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: parsedSources.error
        }
      }
      settingSources = parsedSources.sources
      if (!hasEq) i += 1
      continue
    }
    if (arg === "-w" || arg === "--worktree" || arg.startsWith("--worktree=")) {
      if (arg.startsWith("--worktree=")) {
        const val = arg.slice("--worktree=".length).trim()
        worktree = val.length > 0 ? val : true
      } else {
        const next = args[i + 1]
        if (next && !next.startsWith("-") && !/\s/.test(next)) {
          worktree = next
          i += 1
        } else {
          worktree = true
        }
      }
      continue
    }
    if (arg === "--tmux" || arg.startsWith("--tmux=")) {
      if (arg === "--tmux") {
        tmux = true
      } else {
        const val = arg.slice("--tmux=".length).trim().toLowerCase()
        if (val === "classic") {
          tmux = "classic"
        } else if (val.length === 0 || val === "auto" || val === "default") {
          tmux = true
        } else {
          return {
            mode: "error",
            executionMode,
            explicitMode,
            noBrowser,
            json,
            error: `Invalid --tmux value '${val}'. Expected: --tmux or --tmux=classic.`
          }
        }
      }
      continue
    }
    if (arg === "--verbose") {
      verbose = true
      continue
    }
    if (arg === "-d2e" || arg === "--debug-to-stderr") {
      debug = debug ?? true
      debugToStderr = true
      continue
    }
    if (arg === "-d" || arg === "--debug" || arg.startsWith("--debug=")) {
      if (arg.startsWith("--debug=")) {
        const val = arg.slice("--debug=".length).trim()
        debug = val.length > 0 ? val : true
      } else {
        const next = args[i + 1]
        if (next && !next.startsWith("-") && /^[A-Za-z0-9_,.*:!/-]+$/.test(next)) {
          debug = next
          i += 1
        } else {
          debug = true
        }
      }
      continue
    }
    if (arg === "--debug-file" || arg.startsWith("--debug-file=")) {
      const hasEq = arg.includes("=")
      const val = hasEq ? arg.slice("--debug-file=".length) : args[i + 1]
      if (!val || val.trim().length === 0) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "Missing file path for --debug-file"
        }
      }
      debugFile = val.trim()
      debug = debug ?? true
      if (!hasEq) i += 1
      continue
    }
    if (arg === "--headless") {
      printRequested = true
      continue
    }
    if (arg === "--persistent") {
      persistent = true
      continue
    }
    if (arg === "--coordinator") {
      coordinator = true
      continue
    }
    if (arg === "--trust-workspace") {
      trustWorkspace = true
      continue
    }
    if (arg === "--goal") {
      const next = args[i + 1]
      if (!next || next.trim().length === 0) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "Missing objective for --goal"
        }
      }
      goal = next.trim()
      persistent = true
      i += 1
      continue
    }
    if (arg === "--goal-budget") {
      const next = args[i + 1]
      const parsedBudget = parseGoalBudgetFast(next)
      if (parsedBudget === undefined) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: `Invalid --goal-budget value '${next ?? ""}'. Expected e.g. 200k or 1m.`
        }
      }
      goalBudget = parsedBudget
      i += 1
      continue
    }
    if (arg === "--rsi") {
      const next = args[i + 1]
      if (!next || next.trim().length === 0) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "Missing objective for --rsi"
        }
      }
      rsi = next.trim()
      persistent = true
      i += 1
      continue
    }
    if (arg === "--rsi-bench") {
      const next = args[i + 1]
      if (!next || next.trim().length === 0) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "Missing benchmark command for --rsi-bench"
        }
      }
      rsiBench = next.trim()
      i += 1
      continue
    }
    if (arg === "--rsi-cap") {
      if (!(typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__)) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "--rsi-cap is not included in Psionic Code v0.2 (local Psionic build)."
        }
      }
      const next = args[i + 1]
      const micros = parseUsdCapMicrosFast(next)
      if (micros === undefined) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: `Invalid --rsi-cap value '${next ?? ""}'. Expected positive USD amount like $25 or 40.`
        }
      }
      rsiCapUsdMicros = micros
      i += 1
      continue
    }
    if (arg === "--rsi-cloud") {
      if (!(typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__)) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "--rsi-cloud is not included in Psionic Code v0.2 (local Psionic build)."
        }
      }
      rsiCloud = true
      continue
    }
    if (arg === "--max-continuations") {
      const next = args[i + 1]
      const n = next ? Number.parseInt(next, 10) : Number.NaN
      if (!Number.isFinite(n) || n < 1 || n > 200) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "Invalid --max-continuations value. Expected integer 1..200."
        }
      }
      maxContinuations = n
      i += 1
      continue
    }
    if (arg === "--policy") {
      const next = args[i + 1]
      if (!next) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "Missing path for --policy"
        }
      }
      policyPath = next
      i += 1
      continue
    }
    if (arg === "--mcp" || arg.startsWith("--mcp=")) {
      const list = mcpServers ?? []
      if (arg.startsWith("--mcp=")) {
        const rawVal = arg.slice("--mcp=".length).trim()
        if (rawVal.length === 0) {
          return {
            mode: "error",
            executionMode,
            explicitMode,
            noBrowser,
            json,
            error: "Missing server name(s) for --mcp="
          }
        }
        for (const entry of rawVal.split(",")) {
          const trimmed = entry.trim()
          if (trimmed.length > 0) list.push(trimmed)
        }
      } else {
        const next = args[i + 1]
        if (next !== undefined && !next.startsWith("-")) {
          for (const entry of next.split(",")) {
            const trimmed = entry.trim()
            if (trimmed.length > 0) list.push(trimmed)
          }
          i += 1
        } else {
          list.push("all")
        }
      }
      mcpServers = list
      continue
    }
    if (arg === "--traces") {
      const next = args[i + 1]
      if (!next) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "Missing path for --traces"
        }
      }
      replayTracesPath = next
      i += 1
      continue
    }
    if (arg === "--export-lora") {
      const next = args[i + 1]
      if (!next) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "Missing path for --export-lora"
        }
      }
      exportLoraPath = next
      i += 1
      continue
    }
    if (arg === "--export-nip-opt") {
      const next = args[i + 1]
      if (!next) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "Missing path for --export-nip-opt"
        }
      }
      exportNipOptPath = next
      i += 1
      continue
    }
    if (arg === "--no-browser") {
      if (!(typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__)) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "--no-browser is not included in Psionic Code v0.2 (local Psionic build)."
        }
      }
      noBrowser = true
      continue
    }
    if (arg === "--email") {
      if (!(typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__)) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "--email is not included in Psionic Code v0.2 (local Psionic build)."
        }
      }
      const next = args[i + 1]
      if (!next) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "Missing value for --email"
        }
      }
      email = next
      i += 1
      continue
    }
    if (arg === "--provider") {
      if (!(typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__)) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "--provider is not included in Psionic Code v0.2 (local Psionic build)."
        }
      }
      const next = args[i + 1]
      if (!next) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "Missing value for --provider"
        }
      }
      oauthProvider = next
      i += 1
      continue
    }
    if (arg === "--api-key") {
      if (!(typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__)) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "--api-key is not included in Psionic Code v0.2 (local Psionic build)."
        }
      }
      const next = args[i + 1]
      if (!next) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "Missing value for --api-key"
        }
      }
      apiKey = next
      i += 1
      continue
    }
    if (arg === "-p" || arg === "--print") {
      printRequested = true
      const next = args[i + 1]
      if (next !== undefined && !next.startsWith("-")) {
        prompt = next
        i += 1
      }
      continue
    }
    if (arg === "-m" || arg === "--model" || arg.startsWith("--model=")) {
      const hasEq = arg.includes("=")
      const next = hasEq ? arg.slice("--model=".length) : args[i + 1]
      if (!next || next.trim().length === 0) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: `Missing value for ${hasEq ? "--model" : arg}`
        }
      }
      model = next.trim()
      if (!hasEq) i += 1
      continue
    }
    if (arg === "--fallback-model" || arg.startsWith("--fallback-model=")) {
      const hasEq = arg.includes("=")
      const next = hasEq ? arg.slice("--fallback-model=".length) : args[i + 1]
      if (!next || next.trim().length === 0) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "Missing value for --fallback-model"
        }
      }
      fallbackModel = next.trim()
      if (!hasEq) i += 1
      continue
    }
    if (arg === "--subagent-model" || arg.startsWith("--subagent-model=")) {
      const hasEq = arg.includes("=")
      const next = hasEq ? arg.slice("--subagent-model=".length) : args[i + 1]
      if (!next || next.trim().length === 0) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "Missing value for --subagent-model"
        }
      }
      subagentModel = next.trim()
      if (!hasEq) i += 1
      continue
    }
    if (arg === "--base-url" || arg.startsWith("--base-url=")) {
      const hasEq = arg.includes("=")
      const next = hasEq ? arg.slice("--base-url=".length) : args[i + 1]
      if (!next || next.trim().length === 0) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "Missing value for --base-url"
        }
      }
      if (
        !(typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) &&
        !isStrictLoopbackUrl(next)
      ) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: `Blocked non-loopback --base-url '${next}'. Psionic Code v0.2 only allows local Psionic loopback URLs (http://127.0.0.1, http://localhost, http://[::1]).`
        }
      }
      baseUrl = next.trim()
      if (!hasEq) i += 1
      continue
    }
    if (
      arg === "--system" ||
      arg === "--system-prompt" ||
      arg.startsWith("--system=") ||
      arg.startsWith("--system-prompt=")
    ) {
      const hasEq = arg.includes("=")
      const next = hasEq ? arg.slice(arg.indexOf("=") + 1) : args[i + 1]
      if (!next) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: `Missing value for ${hasEq ? arg.slice(0, arg.indexOf("=")) : arg}`
        }
      }
      systemPrompt = next
      if (!hasEq) i += 1
      continue
    }
    if (arg === "--append-system-prompt" || arg.startsWith("--append-system-prompt=")) {
      const hasEq = arg.includes("=")
      const next = hasEq ? arg.slice("--append-system-prompt=".length) : args[i + 1]
      if (!next) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "Missing value for --append-system-prompt"
        }
      }
      appendSystemPrompt = appendSystemPrompt ? `${appendSystemPrompt}\n\n${next}` : next
      if (!hasEq) i += 1
      continue
    }
    if (arg === "--system-prompt-file" || arg.startsWith("--system-prompt-file=")) {
      const hasEq = arg.includes("=")
      const next = hasEq ? arg.slice("--system-prompt-file=".length) : args[i + 1]
      if (!next || next.trim().length === 0) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "Missing file path for --system-prompt-file"
        }
      }
      systemPromptFile = next.trim()
      if (!hasEq) i += 1
      continue
    }
    if (arg === "--append-system-prompt-file" || arg.startsWith("--append-system-prompt-file=")) {
      const hasEq = arg.includes("=")
      const next = hasEq ? arg.slice("--append-system-prompt-file=".length) : args[i + 1]
      if (!next || next.trim().length === 0) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "Missing file path for --append-system-prompt-file"
        }
      }
      appendSystemPromptFile = next.trim()
      if (!hasEq) i += 1
      continue
    }
    if (arg === "--theme" || arg.startsWith("--theme=")) {
      const hasEq = arg.includes("=")
      const rawTheme = hasEq ? arg.slice("--theme=".length) : args[i + 1]
      const parsedTheme = parseThemeNameFast(rawTheme)
      if (!parsedTheme) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error:
            "Invalid --theme value. Expected: dark, light, dark-daltonized, light-daltonized, dark-ansi, light-ansi, none, or auto."
        }
      }
      themeName = parsedTheme
      if (!hasEq) i += 1
      continue
    }
    if (arg === "--harness") {
      const next = args[i + 1]?.toLowerCase()
      if (
        next !== "off" &&
        next !== "fast" &&
        next !== "balanced" &&
        next !== "peak" &&
        next !== "auto"
      ) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "Invalid --harness value. Expected: off, fast, balanced, peak, or auto."
        }
      }
      decoderHarness = next
      i += 1
      continue
    }
    if (arg === "--effort" || arg.startsWith("--effort=")) {
      const hasEq = arg.includes("=")
      const rawEffort = hasEq ? arg.slice("--effort=".length) : args[i + 1]
      const parsedEffort = parseReasoningEffortFast(rawEffort)
      if (!parsedEffort) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "Invalid --effort value. Expected: off, low, medium, high, xhigh (or max), or auto."
        }
      }
      reasoningEffort = parsedEffort
      if (!hasEq) i += 1
      continue
    }
    if (arg === "--subagent-effort" || arg.startsWith("--subagent-effort=")) {
      const hasEq = arg.includes("=")
      const rawSubEffort = hasEq ? arg.slice("--subagent-effort=".length) : args[i + 1]
      const lowerSubEffort = rawSubEffort?.trim().toLowerCase()
      const parsedSubEffort: ReasoningEffortProfile | "inherit" | undefined =
        lowerSubEffort === "inherit" ? "inherit" : parseReasoningEffortFast(rawSubEffort)
      if (!parsedSubEffort) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error:
            "Invalid --subagent-effort value. Expected: off, low, medium, high, xhigh (or max), auto, or inherit."
        }
      }
      subagentEffort = parsedSubEffort
      if (!hasEq) i += 1
      continue
    }
    if (arg.startsWith("-")) {
      return {
        mode: "error",
        executionMode,
        explicitMode,
        noBrowser,
        json,
        error: `Unknown option: ${arg}`
      }
    }
    prompt = prompt ? `${prompt} ${arg}` : arg
  }

  if (subcommand) {
    if (
      (subcommand === "attach" ||
        subcommand === "logs" ||
        subcommand === "stop" ||
        subcommand === "respawn" ||
        subcommand === "rm") &&
      !daemonSessionId
    ) {
      return {
        mode: "error",
        executionMode,
        explicitMode,
        noBrowser,
        json,
        error: `Missing session ID for '${subcommand}'. Usage: psionic-code ${subcommand} <session-id>`
      }
    }
    return {
      mode: subcommand,
      executionMode,
      explicitMode,
      bare,
      updateCheckOnly,
      updateVersion,
      updateReleaseUrl,
      serverMode,
      standalone,
      daemonSubcommand,
      daemonSessionId,
      daemonDir,
      daemonPort,
      sinceSeq,
      logsLimit,
      runnerCoordinatorUrl,
      runnerAuthToken,
      runnerMode,
      runnerPollIntervalMs,
      runnerOnce,
      modelsSubcommand,
      modelsPackId,
      model,
      baseUrl,
      systemPrompt,
      decoderHarness,
      reasoningEffort,
      permissionMode,
      cwd,
      trustWorkspace,
      email,
      oauthProvider,
      apiKey,
      exportSelector,
      exportOutput,
      exportFormat,
      exportRedact,
      exportForce,
      policyPath,
      replayTracesPath,
      exportLoraPath,
      exportNipOptPath,
      verbose,
      debug,
      debugToStderr,
      debugFile,
      settingsArgs,
      settingSources,
      noBrowser,
      json
    }
  }

  const sharedSessionFields = {
    executionMode,
    explicitMode,
    bare,
    serverMode,
    standalone,
    daemonDir,
    daemonPort,
    model,
    fallbackModel,
    subagentModel,
    baseUrl,
    systemPrompt,
    appendSystemPrompt,
    systemPromptFile,
    appendSystemPromptFile,
    decoderHarness,
    reasoningEffort,
    subagentEffort,
    permissionMode,
    dangerouslySkipPermissions,
    allowDangerouslySkipPermissions,
    permissionPromptTool,
    allowedTools,
    disallowedTools,
    tools,
    cwd,
    outputFormat,
    inputFormat,
    includePartialMessages,
    includeHookEvents,
    jsonSchema,
    maxTurns,
    maxBudgetUsd,
    continueSession,
    resume,
    forkSession,
    sessionId,
    sessionName,
    noSessionPersistence,
    themeName,
    tuiScreenMode,
    goal,
    goalBudget,
    rsi,
    rsiBench,
    rsiCapUsdMicros,
    rsiCloud,
    maxContinuations,
    persistent,
    coordinator,
    policyPath,
    mcpServers,
    mcpConfigs,
    strictMcpConfig,
    addDirs,
    agentsJson,
    agents,
    agent,
    pluginDirs,
    ide,
    settingsArgs,
    settingSources,
    worktree,
    tmux,
    verbose,
    debug,
    debugToStderr,
    debugFile,
    trustWorkspace,
    noBrowser,
    json
  }

  if (printRequested || (json && (goal !== undefined || rsi !== undefined))) {
    const effectivePrompt = prompt && prompt.trim().length > 0 ? prompt : (goal ?? rsi)
    if (!effectivePrompt || effectivePrompt.trim().length === 0) {
      if (!options.stdinIsPiped && inputFormat !== "stream-json") {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: 'Missing prompt text for -p/--print. Example: psionic-code -p "hello"'
        }
      }
    }
    return {
      mode: "print",
      ...sharedSessionFields,
      prompt: effectivePrompt
    }
  }

  return {
    mode: "tui",
    ...sharedSessionFields,
    prompt
  }
}

/**
 * Synchronous fast-path evaluator for `--version`, `--help`, and argument validation.
 */
export function runCli(argv: ReadonlyArray<string>): CliResult {
  const parsed = parseCliArgs(argv)
  if (parsed.mode === "version") {
    return { exitCode: 0, stdout: `${formatVersion()}\n`, stderr: "" }
  }
  if (parsed.mode === "help") {
    return { exitCode: 0, stdout: `${formatHelp()}\n`, stderr: "" }
  }
  if (parsed.mode === "error") {
    return { exitCode: 2, stdout: "", stderr: `${parsed.error ?? "Invalid arguments"}\n` }
  }
  if (typeof __PSIONIC_FEATURE_REMOTE__ !== "undefined" && __PSIONIC_FEATURE_REMOTE__) {
    return { exitCode: 0, stdout: "", stderr: "" }
  }
  if (isGatedRemoteSubcommand(parsed.mode)) {
    return {
      exitCode: 2,
      stdout: "",
      stderr: `${parsed.mode} is not included in Psionic Code v0.2 (local Psionic build).\n`
    }
  }
  return { exitCode: 0, stdout: "", stderr: "" }
}

function isOpenTuiRuntimeSupported(): boolean {
  if ("Bun" in globalThis) return true
  const parts = process.versions.node.split(".").map((n) => Number.parseInt(n, 10))
  const major = parts[0] ?? 0
  const minor = parts[1] ?? 0
  return major > 26 || (major === 26 && minor >= 4)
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
  if (parsed.decoderHarness !== undefined) cliFlags["decoderHarness"] = parsed.decoderHarness
  if (parsed.reasoningEffort !== undefined) cliFlags["reasoningEffort"] = parsed.reasoningEffort
  if (parsed.themeName !== undefined) cliFlags["theme"] = parsed.themeName
  if (parsed.allowedTools !== undefined) cliFlags["allowedTools"] = [...parsed.allowedTools]
  if (parsed.disallowedTools !== undefined) {
    cliFlags["disallowedTools"] = [...parsed.disallowedTools]
  }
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
  if (parsed.pluginDirs !== undefined) cliFlags["pluginDirs"] = [...parsed.pluginDirs]
  if (parsed.verbose !== undefined) {
    cliFlags["verbose"] = parsed.verbose
    if (parsed.verbose === true) {
      cliFlags["verboseTranscript"] = true
    }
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

  if (parsed.systemPromptFile || parsed.appendSystemPromptFile) {
    if (parsed.systemPromptFile) {
      const resolvedPath = path.isAbsolute(parsed.systemPromptFile)
        ? parsed.systemPromptFile
        : path.resolve(cwd, parsed.systemPromptFile)
      if (!fs.existsSync(resolvedPath)) {
        return {
          ok: false,
          error: `--system-prompt-file not found: '${resolvedPath}'.`
        }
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
        return {
          ok: false,
          error: `--append-system-prompt-file not found: '${resolvedPath}'.`
        }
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
    ...(replacement !== undefined
      ? { systemPrompt: replacement, baseSystemPrompt: replacement }
      : {}),
    ...(appended !== undefined ? { appendSystemPrompt: appended } : {})
  }
}

export interface CreateCliWorkspaceTrustPrompterOptions {
  readonly write?: ((chunk: string) => void) | undefined
  readonly readLine?: ((prompt: string) => Promise<string>) | undefined
  readonly allowSafeMode?: boolean | undefined
  readonly onDecision?:
    | ((result: {
        readonly trusted: boolean
        readonly action: "trust" | "safe-mode" | "exit"
        readonly canonicalPath: string
      }) => void)
    | undefined
}

/**
 * Creates a `promptForWorkspaceTrust` callback backed by `inspectTrustDialogRisks` and
 * `createWorkspaceTrustPrompter` from `src/tui/trustDialog.ts`.
 */
export function createCliWorkspaceTrustPrompter(
  options: CreateCliWorkspaceTrustPrompterOptions = {}
): (request: { readonly cwd: string; readonly canonicalPath: string }) => Promise<boolean> {
  return async (request: {
    readonly cwd: string
    readonly canonicalPath: string
  }): Promise<boolean> => {
    const { createWorkspaceTrustPrompter, inspectTrustDialogRisks } = await import(
      "./tui/trustDialog.ts"
    )
    const inspection = inspectTrustDialogRisks(request.canonicalPath)
    const write = options.write ?? ((chunk: string) => process.stderr.write(chunk))
    const readLine =
      options.readLine ??
      (async (promptText: string): Promise<string> => {
        const readline = await import("node:readline/promises")
        const rl = readline.createInterface({
          input: process.stdin,
          output: process.stderr
        })
        try {
          return await rl.question(promptText)
        } finally {
          rl.close()
        }
      })

    const prompter = createWorkspaceTrustPrompter(
      async (descriptor, controller) => {
        const state = controller.getState()
        write(`\n${descriptor.title}\n`)
        write(`Workspace: ${state.canonicalPath}\n`)
        if (state.inspection.items.length > 0) {
          write("Detected workspace files:\n")
          for (const item of state.inspection.items.slice(0, state.maxVisibleRiskItems)) {
            const detail = item.detail ? ` (${item.detail})` : ""
            write(`  - [${item.category.toUpperCase()}] ${item.relativePath}${detail}\n`)
          }
          if (state.inspection.items.length > state.maxVisibleRiskItems) {
            write(
              `  ... and ${state.inspection.items.length - state.maxVisibleRiskItems} more item(s)\n`
            )
          }
        }
        write("\n")
        for (const opt of state.options) {
          write(`  [${opt.index}] ${opt.label} — ${opt.description}\n`)
        }
        const answer = (await readLine(`\nSelect [1-${state.options.length}] (default 1): `))
          .trim()
          .toLowerCase()
        let keyInput: {
          readonly name: string
          readonly sequence: string
          readonly ctrl: boolean
          readonly meta: boolean
          readonly shift: boolean
        }
        if (answer === "" || answer === "1" || answer === "y" || answer === "yes") {
          keyInput = { name: "1", sequence: "1", ctrl: false, meta: false, shift: false }
        } else if (
          (answer === "2" || answer === "s" || answer === "safe") &&
          state.options.length >= 2
        ) {
          keyInput = { name: "2", sequence: "2", ctrl: false, meta: false, shift: false }
        } else if (answer === "3" || answer === "n" || answer === "no" || answer === "q") {
          const exitIndex = String(state.options.length)
          keyInput = { name: exitIndex, sequence: exitIndex, ctrl: false, meta: false, shift: false }
        } else {
          keyInput = { name: "escape", sequence: "\x1b", ctrl: false, meta: false, shift: false }
        }
        const handled = controller.handleKey(keyInput)
        const result = handled.handled && handled.close ? handled.result : undefined
        if (result) {
          options.onDecision?.({
            trusted: result.trusted,
            action: result.action,
            canonicalPath: result.canonicalPath
          })
        }
        return result
      },
      { allowSafeMode: options.allowSafeMode ?? true }
    )

    return prompter({
      cwd: request.cwd,
      canonicalPath: request.canonicalPath,
      artifacts: inspection.artifacts
    })
  }
}

function applyCliRuntimeEnv(
  parsed: ParsedCliArgs,
  resolvedAppendSystemPrompt?: string
): void {
  if (parsed.bare) {
    process.env["PSIONIC_BARE"] = "1"
  }
  if (parsed.verbose) {
    process.env["PSIONIC_VERBOSE"] = "1"
  }
  if (parsed.debug !== undefined) {
    process.env["PSIONIC_DEBUG"] = parsed.debug === true ? "*" : parsed.debug
  }
  if (parsed.debugToStderr) {
    process.env["PSIONIC_DEBUG_TO_STDERR"] = "1"
  }
  if (parsed.debugFile) {
    process.env["PSIONIC_DEBUG_FILE"] = parsed.debugFile
  }
  if (resolvedAppendSystemPrompt !== undefined) {
    process.env["PSIONIC_APPEND_SYSTEM_PROMPT"] = resolvedAppendSystemPrompt
  }
  if (parsed.fallbackModel) {
    process.env["PSIONIC_FALLBACK_MODEL"] = parsed.fallbackModel
  }
  if (parsed.sessionId) {
    process.env["PSIONIC_SESSION_ID"] = parsed.sessionId
  }
  if (parsed.sessionName) {
    process.env["PSIONIC_SESSION_NAME"] = parsed.sessionName
  }
  if (parsed.forkSession) {
    process.env["PSIONIC_FORK_SESSION"] = "1"
  }
  if (parsed.noSessionPersistence) {
    process.env["PSIONIC_NO_SESSION_PERSISTENCE"] = "1"
  }
  if (parsed.tmux) {
    process.env["PSIONIC_TMUX"] = parsed.tmux === "classic" ? "classic" : "1"
  }
}

export async function main(argv: ReadonlyArray<string>): Promise<number> {
  const profiler = new StartupProfiler()
  const stdinIsPiped = process.stdin.isTTY !== true
  const stdoutIsTTY = process.stdout.isTTY === true
  const parsed = profiler.measureSync("parse-args", () => parseCliArgs(argv, { stdinIsPiped }))
  if (parsed.mode === "version") {
    profiler.measureSync("version-fast-path", () => {
      process.stdout.write(`${formatVersion()}\n`)
    })
    profiler.writeReport()
    return 0
  }
  if (parsed.mode === "help") {
    profiler.measureSync("help-fast-path", () => {
      process.stdout.write(`${formatHelp()}\n`)
    })
    profiler.writeReport()
    return 0
  }
  if (parsed.mode === "error") {
    process.stderr.write(`${parsed.error ?? "Invalid arguments"}\n`)
    profiler.writeReport()
    return 2
  }
  if (parsed.verbose) {
    process.env["PSIONIC_VERBOSE"] = "1"
  }
  if (parsed.debug !== undefined) {
    process.env["PSIONIC_DEBUG"] = parsed.debug === true ? "*" : parsed.debug
  }
  if (parsed.debugToStderr) {
    process.env["PSIONIC_DEBUG_TO_STDERR"] = "1"
  }
  if (parsed.debugFile) {
    process.env["PSIONIC_DEBUG_FILE"] = parsed.debugFile
  }
  const headlessDebug = parsed.mode === "print"
  writeCliDebugLog(
    "startup",
    `parsed mode=${parsed.mode} executionMode=${parsed.executionMode} cwd=${parsed.cwd ?? process.cwd()}`,
    { headless: headlessDebug }
  )
  if (parsed.mode === "update") {
    if (typeof __PSIONIC_FEATURE_UPDATER__ !== "undefined" && __PSIONIC_FEATURE_UPDATER__) {
      const { runUpdateCli } = await profiler.measureAsync(
        "import-update-cli",
        () => import("./modes/updateCli.ts")
      )
      const code = await runUpdateCli({
        checkOnly: parsed.updateCheckOnly,
        targetVersion: parsed.updateVersion,
        releaseUrl: parsed.updateReleaseUrl,
        json: parsed.json
      })
      profiler.writeReport()
      return code
    }
    process.stderr.write(
      "update is not included in Psionic Code v0.2 (local Psionic build). Upgrade via npm: npm i -g psionic-code\n"
    )
    profiler.writeReport()
    return 2
  }
  await profiler.measureAsync("network-init", async () => {
    const { ensureLoopbackNoProxy } = await import("./runtime/network.ts")
    ensureLoopbackNoProxy()
    if (!(typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__)) {
      const { installLocalInferenceFetchGuard } = await import("./runtime/localInferenceGuard.ts")
      installLocalInferenceFetchGuard()
    }
  })
  if (parsed.mode === "mcp-cli") {
    const { runMcpCli } = await import("./modes/mcpCli.ts")
    return runMcpCli(parsed.mcpCliArgs ?? [], {
      cwd: parsed.cwd
    })
  }
  if (parsed.mode === "plugin") {
    const { runPluginCli } = await import("./modes/pluginCli.ts")
    return runPluginCli(parsed.pluginArgs ?? [], {
      cwd: parsed.cwd
    })
  }
  if (parsed.mode === "completion") {
    const { runCompletionCli } = await import("./modes/completionCli.ts")
    return runCompletionCli(parsed.completionArgs ?? [], {
      cwd: parsed.cwd
    })
  }
  if (parsed.mode === "doctor") {
    const { runDoctorCli } = await import("./modes/doctorCli.ts")
    return runDoctorCli({
      cwd: parsed.cwd,
      json: parsed.json,
      verbose: parsed.verbose,
      trustWorkspace: parsed.trustWorkspace
    })
  }
  if (parsed.mode === "login") {
    if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) {
      const { runLoginCli } = await import("./modes/authCli.ts")
      return runLoginCli({
        email: parsed.email,
        provider: parsed.oauthProvider,
        apiKey: parsed.apiKey,
        noBrowser: parsed.noBrowser
      })
    }
    process.stderr.write("login is not included in Psionic Code v0.2 (local Psionic build).\n")
    return 2
  }
  if (parsed.mode === "logout") {
    if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) {
      const { runLogoutCli } = await import("./modes/authCli.ts")
      return runLogoutCli()
    }
    process.stderr.write("logout is not included in Psionic Code v0.2 (local Psionic build).\n")
    return 2
  }
  if (parsed.mode === "whoami") {
    if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) {
      const { runWhoamiCli } = await import("./modes/authCli.ts")
      return runWhoamiCli()
    }
    process.stderr.write("whoami is not included in Psionic Code v0.2 (local Psionic build).\n")
    return 2
  }
  if (parsed.mode === "export") {
    const { runExportCli } = await import("./modes/exportCli.ts")
    return runExportCli({
      selector: parsed.exportSelector,
      outputPath: parsed.exportOutput,
      format: parsed.exportFormat,
      redact: parsed.exportRedact,
      force: parsed.exportForce,
      json: parsed.json
    })
  }
  if (parsed.mode === "replay-policy") {
    if (!parsed.replayTracesPath) {
      process.stderr.write("Usage: psionic-code replay-policy --traces <file|dir> [--policy <file>] [--export-lora <file.jsonl>] [--export-nip-opt <file.json>] [--json]\n")
      return 2
    }
    const fsMod = await import("node:fs")
    const { buildDefaultPolicyManifest, loadPolicyManifestFile } = await import("./systemone/manifest.ts")
    const {
      buildSignedNipOptRecord,
      exportCalibrationLoraRows,
      loadSpansFromAtifPath,
      replayPolicyOverAtifTraces
    } = await import("./systemone/replayOptimizer.ts")
    let candidate = buildDefaultPolicyManifest()
    if (parsed.policyPath) {
      const loaded = loadPolicyManifestFile(parsed.policyPath)
      if (!loaded.ok) {
        process.stderr.write(`${loaded.error}\n`)
        return 2
      }
      candidate = loaded.manifest
    }
    const report = replayPolicyOverAtifTraces(parsed.replayTracesPath, candidate)
    if (parsed.exportLoraPath) {
      const loadedSpans = loadSpansFromAtifPath(parsed.replayTracesPath)
      const rows = exportCalibrationLoraRows(loadedSpans.items)
      fsMod.writeFileSync(
        parsed.exportLoraPath,
        rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length > 0 ? "\n" : ""),
        "utf8"
      )
    }
    const nipOpt = buildSignedNipOptRecord(report, process.env.OA_NIP_OPT_SECRET)
    if (parsed.exportNipOptPath) {
      fsMod.writeFileSync(parsed.exportNipOptPath, `${JSON.stringify(nipOpt, null, 2)}\n`, "utf8")
    }
    if (parsed.json) {
      process.stdout.write(`${JSON.stringify({ report, nipOpt })}\n`)
    } else {
      process.stdout.write(
        `Offline Policy Replay ($0 executor): scanned ${report.traceFilesScanned} trace(s), replayed ${report.spansReplayed} span(s), flips=${report.verdictFlips}, brier=${report.baselineBrier.toFixed(4)} -> ${report.candidateBrier.toFixed(4)} (${report.accepted ? "ACCEPTED" : "REJECTED"})\n`
      )
    }
    return report.accepted ? 0 : 1
  }
  if (parsed.mode === "setup") {
    const { runFirstRunOnboarding } = await import("./modes/setupCli.ts")
    const outcome = await runFirstRunOnboarding({
      force: true,
      requestedMode: parsed.explicitMode ? parsed.executionMode : undefined
    })
    return outcome.action === "cancelled" ? 1 : 0
  }
  if (parsed.mode === "models") {
    const { runModelsCli } = await import("./modes/setupCli.ts")
    return runModelsCli({
      subcommand: parsed.modelsSubcommand,
      packId: parsed.modelsPackId
    })
  }
  if (parsed.mode === "provider") {
    if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) {
      const { executeCustomProviderCommand } = await import("./chat/customProviders.ts")
      const result = executeCustomProviderCommand(parsed.providerArgs ?? [])
      const stream = result.ok ? process.stdout : process.stderr
      stream.write(`${result.output}\n`)
      return result.ok ? 0 : 2
    }
    process.stderr.write("provider is not included in Psionic Code v0.2 (local Psionic build).\n")
    return 2
  }

  // Load settings cascade env overrides (`PSIONIC_CONFIG_DIR`, `PSIONIC_MODEL`, `PSIONIC_EFFORT_LEVEL`, `PSIONIC_API_TIMEOUT_MS`)
  const { readPsionicEnvOverrides, setActiveCliSettingsContext } = await import(
    "./runtime/settingsCascade.ts"
  )
  const envOverrides = readPsionicEnvOverrides(process.env)
  const effectiveModelFromEnvOrCli = parsed.model ?? envOverrides.model
  const effectiveEffortFromEnvOrCli = parsed.reasoningEffort ?? envOverrides.effortLevel

  let effectiveCwd = parsed.cwd ?? process.cwd()
  if (parsed.worktree !== undefined) {
    const { createIsolatedWorktree } = await import("./chat/worktreeIsolation.ts")
    const wt = createIsolatedWorktree({
      parentCwd: effectiveCwd,
      subagentId: typeof parsed.worktree === "string" ? parsed.worktree : "cli-session"
    })
    if (!wt.ok) {
      process.stderr.write(`${wt.error}\n`)
      return 2
    }
    effectiveCwd = wt.worktree.childCwd
  }

  const promptResolution = await resolveEffectiveSystemPrompt(parsed, effectiveCwd)
  if (!promptResolution.ok) {
    process.stderr.write(`${promptResolution.error}\n`)
    return 2
  }

  applyCliRuntimeEnv(parsed, promptResolution.appendSystemPrompt)
  setActiveCliSettingsContext(
    buildCliSettingsContext(parsed, {
      env: process.env,
      resolvedAppendSystemPrompt: promptResolution.appendSystemPrompt
    })
  )
  writeCliDebugLog(
    "session",
    `configured context cwd=${effectiveCwd} bare=${Boolean(parsed.bare)} continue=${Boolean(parsed.continueSession)} resume=${parsed.resume ?? "none"}`,
    { headless: headlessDebug }
  )

  if (parsed.mode === "acp") {
    writeCliDebugLog("mode", "dispatching acp server", { headless: true })
    const { runAcpServer } = await import("./modes/acp.ts")
    return runAcpServer({
      cwd: effectiveCwd,
      mode: parsed.explicitMode ? parsed.executionMode : undefined,
      baseUrl: parsed.baseUrl,
      model: effectiveModelFromEnvOrCli,
      systemPrompt: promptResolution.baseSystemPrompt,
      decoderHarness: parsed.decoderHarness,
      reasoningEffort: effectiveEffortFromEnvOrCli,
      permissionMode: parsed.permissionMode,
      trustWorkspace: parsed.trustWorkspace
    })
  }
  if (parsed.mode === "mcp-serve") {
    const { runMcpStdioServer } = await import("./modes/mcpServer.ts")
    return runMcpStdioServer({
      cwd: effectiveCwd,
      permissionMode: parsed.permissionMode,
      trustWorkspace: parsed.trustWorkspace
    })
  }
  if (parsed.mode === "daemon") {
    const { runDaemonCliCommand } = await import("./daemon/client.ts")
    return runDaemonCliCommand({
      action: parsed.daemonSubcommand ?? "status",
      daemonDir: parsed.daemonDir,
      port: parsed.daemonPort,
      json: parsed.json
    })
  }
  if (
    parsed.mode === "ps" ||
    parsed.mode === "attach" ||
    parsed.mode === "logs" ||
    parsed.mode === "stop" ||
    parsed.mode === "respawn" ||
    parsed.mode === "rm"
  ) {
    const { runDaemonCliCommand } = await import("./daemon/client.ts")
    return runDaemonCliCommand({
      action: parsed.mode === "stop" ? "stop-session" : parsed.mode,
      sessionId: parsed.daemonSessionId,
      daemonDir: parsed.daemonDir,
      sinceSeq: parsed.sinceSeq,
      limit: parsed.logsLimit,
      json: parsed.json
    })
  }
  if (typeof __PSIONIC_FEATURE_REMOTE__ !== "undefined" && __PSIONIC_FEATURE_REMOTE__) {
    if (parsed.mode === "self-hosted-runner") {
      const { runSelfHostedRunnerCli } = await import("./remote/runner.ts")
      return runSelfHostedRunnerCli({
        coordinatorUrl: parsed.runnerCoordinatorUrl,
        authToken: parsed.runnerAuthToken,
        mode: parsed.runnerMode,
        cwd: effectiveCwd,
        pollIntervalMs: parsed.runnerPollIntervalMs,
        once: parsed.runnerOnce,
        json: parsed.json
      })
    }
  } else if (isGatedRemoteSubcommand(parsed.mode)) {
    process.stderr.write(
      `${parsed.mode} is not included in Psionic Code v0.2 (local Psionic build).\n`
    )
    return 2
  }
  if (parsed.mode === "tui" && parsed.serverMode === true && parsed.standalone !== true) {
    const { runDaemonCliCommand } = await import("./daemon/client.ts")
    return runDaemonCliCommand({
      action: "start",
      daemonDir: parsed.daemonDir,
      port: parsed.daemonPort,
      json: parsed.json
    })
  }

  const executeHeadlessMode = async (preReadStdinText?: string): Promise<number> => {
    let customMcpManager: import("./mcp/client.ts").McpManager | undefined
    let effectiveMcpServers: ReadonlyArray<string> | undefined = parsed.bare
      ? undefined
      : parsed.mcpServers

    if ((parsed.mcpConfigs && parsed.mcpConfigs.length > 0) || parsed.strictMcpConfig) {
      const { resolveMcpManagerConfigOptions } = await import("./modes/mcpCli.ts")
      const resolvedMcp = resolveMcpManagerConfigOptions({
        cwd: effectiveCwd,
        mcpConfigs: parsed.mcpConfigs,
        strictMcpConfig: parsed.strictMcpConfig
      })
      if (resolvedMcp.errors.length > 0) {
        for (const err of resolvedMcp.errors) {
          process.stderr.write(`${err}\n`)
        }
        return 2
      }
      const { McpManager } = await import("./mcp/client.ts")
      customMcpManager = new McpManager({
        cwd: effectiveCwd,
        trustedWorkspace: !isWorkspaceTrustFeatureEnabled() || (parsed.trustWorkspace ?? false),
        ephemeralServers: resolvedMcp.ephemeralServers,
        strictMcpConfig: resolvedMcp.strictMcpConfig
      })
      if (parsed.mcpServers && parsed.mcpServers.length > 0) {
        effectiveMcpServers = parsed.mcpServers
      } else if (resolvedMcp.ephemeralServers.length > 0) {
        effectiveMcpServers = resolvedMcp.ephemeralServers.map((s) => s.name)
      }
    }

    const { combinePromptWithStdin, detectNonTtyAutoPrint, runHeadlessPrompt } = await import(
      "./modes/headless.ts"
    )
    const isStreamJsonInput = parsed.inputFormat === "stream-json"
    let stdinText = preReadStdinText
    if (!isStreamJsonInput && stdinText === undefined && stdinIsPiped) {
      const hasExplicitPrompt = Boolean(parsed.prompt && parsed.prompt.trim().length > 0)
      const detected = await detectNonTtyAutoPrint({
        stdinIsTTY: false,
        stdoutIsTTY,
        hasPositionalPrompt: hasExplicitPrompt,
        explicitPrintFlag: true,
        inputFormat: parsed.inputFormat,
        ...(hasExplicitPrompt ? { peekTimeoutMs: 120 } : {}),
        writeStderr: hasExplicitPrompt
          ? undefined
          : (chunk) => {
              process.stderr.write(chunk)
            }
      })
      stdinText = detected.stdinText
    }
    const effectivePrompt = isStreamJsonInput
      ? (parsed.prompt ?? "")
      : combinePromptWithStdin(parsed.prompt, stdinText)
    if (
      !isStreamJsonInput &&
      effectivePrompt.trim().length === 0 &&
      !parsed.goal &&
      !parsed.rsi
    ) {
      process.stderr.write('Missing prompt text for -p/--print. Example: psionic-code -p "hello"\n')
      return 2
    }

    writeCliDebugLog(
      "mode",
      `dispatching headless mode outputFormat=${parsed.outputFormat ?? (parsed.json ? "stream-json" : "text")}`,
      { headless: true }
    )
    return runHeadlessPrompt({
      mode: parsed.explicitMode ? parsed.executionMode : undefined,
      prompt: effectivePrompt,
      inputFormat: parsed.inputFormat,
      includePartialMessages: parsed.includePartialMessages,
      includeHookEvents: parsed.includeHookEvents,
      stdinStream: isStreamJsonInput ? process.stdin : undefined,
      resumeSessionId: parsed.resume,
      continueSession: parsed.continueSession,
      forkSession: parsed.forkSession,
      sessionId: parsed.sessionId,
      sessionName: parsed.sessionName,
      noSessionPersistence: parsed.noSessionPersistence,
      cwd: effectiveCwd,
      baseUrl: parsed.baseUrl,
      model: effectiveModelFromEnvOrCli,
      subagentModel: parsed.subagentModel,
      systemPrompt: promptResolution.baseSystemPrompt,
      appendSystemPrompt: promptResolution.appendSystemPrompt,
      decoderHarness: parsed.decoderHarness,
      reasoningEffort: effectiveEffortFromEnvOrCli,
      subagentEffort: parsed.subagentEffort,
      permissionMode: parsed.permissionMode,
      goal: parsed.goal,
      goalBudget: parsed.goalBudget,
      rsi: parsed.rsi,
      rsiBench: parsed.rsiBench,
      rsiCapUsdMicros: parsed.rsiCapUsdMicros,
      rsiCloud: parsed.rsiCloud,
      maxContinuations: parsed.maxContinuations,
      maxTurns: parsed.maxTurns,
      maxBudgetUsd: parsed.maxBudgetUsd,
      jsonSchema: parsed.jsonSchema,
      outputFormat: parsed.outputFormat,
      persistent: parsed.persistent,
      coordinatorMode: parsed.coordinator,
      policyPath: parsed.policyPath,
      mcpServers: effectiveMcpServers,
      mcpManager: customMcpManager,
      hooks: parsed.bare ? [] : undefined,
      trustWorkspace: parsed.trustWorkspace,
      json: parsed.json
    })
  }

  if (parsed.mode === "print") {
    return executeHeadlessMode()
  }

  // Non-TTY piped stdin / non-TTY stdout auto-print detection (R2-06)
  if (stdinIsPiped || !stdoutIsTTY) {
    const { detectNonTtyAutoPrint } = await import("./modes/headless.ts")
    const detection = await detectNonTtyAutoPrint({
      stdinIsTTY: !stdinIsPiped,
      stdoutIsTTY,
      hasPositionalPrompt: Boolean(parsed.prompt && parsed.prompt.trim().length > 0),
      explicitPrintFlag: false,
      inputFormat: parsed.inputFormat,
      writeStderr: (chunk) => {
        process.stderr.write(chunk)
      }
    })
    if (
      detection.shouldAutoPrint &&
      (parsed.inputFormat === "stream-json" ||
        (detection.stdinText && detection.stdinText.trim().length > 0) ||
        (parsed.prompt && parsed.prompt.trim().length > 0) ||
        parsed.goal !== undefined ||
        parsed.rsi !== undefined)
    ) {
      return executeHeadlessMode(detection.stdinText)
    }
  }

  if (!isOpenTuiRuntimeSupported()) {
    process.stderr.write(
      `@opentui/core native FFI requires Bun >=1.3.14 or Node >=26.4.0 (detected Node ${process.versions.node}).\n` +
        `Run the interactive TUI with: pnpm --dir apps/psionic-code dev   (or: bun apps/psionic-code/src/cli.ts)\n` +
        `Headless chat works on Node 24 directly: node --experimental-strip-types apps/psionic-code/src/cli.ts -p "hello"\n`
    )
    return 2
  }

  if (effectiveCwd !== process.cwd()) {
    process.chdir(effectiveCwd)
  }

  let effectiveMode: ExecutionMode | undefined = parsed.explicitMode
    ? parsed.executionMode
    : undefined
  let effectiveModel: string | undefined = effectiveModelFromEnvOrCli

  if (!parsed.bare) {
    const { needsFirstRunOnboarding, runFirstRunOnboarding } = await profiler.measureAsync(
      "import-setup-cli",
      () => import("./modes/setupCli.ts")
    )
    if (
      needsFirstRunOnboarding({
        explicitMode: parsed.explicitMode,
        executionMode: parsed.executionMode,
        baseUrl: parsed.baseUrl
      })
    ) {
      const onboarding = await runFirstRunOnboarding({
        requestedMode: parsed.explicitMode ? parsed.executionMode : undefined
      })
      if (onboarding.action === "cancelled") {
        profiler.writeReport()
        return 0
      }
      if (onboarding.mode && !effectiveMode) {
        effectiveMode = onboarding.mode
      }
      if (onboarding.model && !effectiveModel) {
        effectiveModel = onboarding.model
      }
    }
  }

  let trustDialogRequestedExit = false
  const promptForWorkspaceTrust =
    isWorkspaceTrustFeatureEnabled() &&
    !stdinIsPiped &&
    stdoutIsTTY &&
    !parsed.trustWorkspace &&
    !parsed.bare
      ? createCliWorkspaceTrustPrompter({
          onDecision: (decision) => {
            if (decision.action === "exit") {
              trustDialogRequestedExit = true
            }
          }
        })
      : undefined

  let preferredIdeCompanion: import("./ide/lockfileDiscovery.ts").DiscoveredIdeCompanion | undefined
  if (parsed.ide) {
    const { discoverIdeCompanions, selectPreferredIdeCompanion } = await import(
      "./ide/lockfileDiscovery.ts"
    )
    const discovered = discoverIdeCompanions({ cwd: effectiveCwd })
    preferredIdeCompanion = selectPreferredIdeCompanion(discovered)
  }

  const { launchChatTui } = await profiler.measureAsync("import-tui", () =>
    import("./tui/chatApp.ts")
  )
  profiler.writeReport()
  writeCliDebugLog(
    "mode",
    `dispatching interactive tui model=${effectiveModel ?? "default"} verbose=${Boolean(parsed.verbose)}`
  )
  await launchChatTui({
    mode: effectiveMode,
    baseUrl: parsed.baseUrl,
    model: effectiveModel,
    fallbackModel: parsed.fallbackModel,
    subagentModel: parsed.subagentModel,
    systemPrompt: promptResolution.baseSystemPrompt,
    appendSystemPrompt: promptResolution.appendSystemPrompt,
    decoderHarness: parsed.decoderHarness,
    reasoningEffort: effectiveEffortFromEnvOrCli,
    subagentEffort: parsed.subagentEffort,
    permissionMode: parsed.permissionMode,
    dangerouslySkipPermissions: parsed.dangerouslySkipPermissions,
    allowDangerouslySkipPermissions: parsed.allowDangerouslySkipPermissions,
    tools: parsed.tools,
    additionalDirectories: parsed.addDirs,
    agent: parsed.agent,
    agents: parsed.agents,
    pluginDirs: parsed.pluginDirs,
    apiTimeoutMs: envOverrides.apiTimeoutMs,
    mcpServers: parsed.mcpServers,
    mcpConfigs: parsed.mcpConfigs,
    strictMcpConfig: parsed.strictMcpConfig,
    bare: parsed.bare,
    ide: parsed.ide,
    preferredIdeCompanion,
    verbose: parsed.verbose,
    continueSession: parsed.continueSession,
    resume: parsed.resume,
    forkSession: parsed.forkSession,
    sessionId: parsed.sessionId,
    sessionName: parsed.sessionName,
    noSessionPersistence: parsed.noSessionPersistence,
    themeName: parsed.themeName,
    tuiScreenMode: parsed.tuiScreenMode,
    goal: parsed.goal,
    goalBudget: parsed.goalBudget,
    rsi: parsed.rsi,
    rsiBench: parsed.rsiBench,
    rsiCapUsdMicros: parsed.rsiCapUsdMicros,
    rsiCloud: parsed.rsiCloud,
    maxContinuations: parsed.maxContinuations,
    persistent: parsed.persistent,
    coordinatorMode: parsed.coordinator,
    trustWorkspace: parsed.trustWorkspace,
    promptForWorkspaceTrust
  })
  return trustDialogRequestedExit ? 0 : 0
}

const isDirectExecution =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href

if (isDirectExecution) {
  void main(process.argv.slice(2)).then((code) => {
    process.exitCode = code
    const exitNow = (): void => {
      process.exit(code)
    }
    if (process.stdout.writableLength > 0 || process.stderr.writableLength > 0) {
      const timer = setTimeout(exitNow, 250)
      timer.unref?.()
      process.stdout.write("", () => {
        process.stderr.write("", exitNow)
      })
    } else {
      exitNow()
    }
  })
}
