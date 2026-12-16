#!/usr/bin/env bun
/**
 * Layer 8 — Cold-start CLI entrypoint for Psionic Code.
 *
 * Fast-paths (`--version`, `--help`) deliberately avoid importing heavy engine or OpenTUI
 * modules so startup latency stays near zero.
 */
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
import type { HeadlessOutputFormat } from "./modes/headless.ts"
import type { RunnerExecutionMode } from "./remote/runner.ts"
import { isStrictLoopbackUrl } from "./runtime/loopback.ts"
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
  readonly prompt?: string | undefined
  readonly model?: string | undefined
  readonly subagentModel?: string | undefined
  readonly baseUrl?: string | undefined
  readonly systemPrompt?: string | undefined
  readonly decoderHarness?: DecoderHarnessProfile | undefined
  readonly reasoningEffort?: ReasoningEffortProfile | undefined
  readonly subagentEffort?: ReasoningEffortProfile | "inherit" | undefined
  readonly permissionMode?: AgentPermissionMode | undefined
  readonly cwd?: string | undefined
  readonly outputFormat?: HeadlessOutputFormat | undefined
  readonly jsonSchema?: string | undefined
  readonly maxTurns?: number | undefined
  readonly maxBudgetUsd?: number | undefined
  readonly resume?: string | undefined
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
    `  ${PSIONIC_CODE_BIN} models [list|install <pack>]   List or install local Psionic model packs (e.g. pq4a)`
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
    `  ${PSIONIC_CODE_BIN} mcp serve [options]            Run MCP stdio JSON-RPC 2.0 server exposing workspace tools`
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
      : "  -m, --model MODEL       Select local Psionic model ID or alias (e.g. local/pq4a, local/psionic-inkling-2-mini)",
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
    "  --subagent-effort LEVEL Default subagent reasoning level: off, low, medium, high, xhigh, auto, inherit",
    "  --theme NAME            Color theme: dark (default), light, none, or auto",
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
    "  --trust-workspace       Explicitly trust the current workspace (enables repo settings & .mcp.json)",
    "  --system TEXT           Override system prompt",
    "",
    "Output & Export Options:",
    "  -p, --print [TEXT]      Run a non-interactive prompt to stdout (reads piped stdin when non-TTY)",
    "  --output-format FMT     Headless output format: text (default), json (envelope), or stream-json (NDJSON)",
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
    "  --cwd DIR               Working directory override for headless, acp, or mcp serve",
    "  --perm, --permission-mode MODE  Permission mode: auto, plan, ask, manual, acceptEdits, dontAsk, bypassPermissions",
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
    "General:",
    "  --bare                  Minimal fast-path startup (skips non-essential onboarding/discovery)",
    "  -v, --version           Print version and exit",
    "  -h, --help              Print this help message and exit",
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
  let subagentModel: string | undefined
  let baseUrl: string | undefined
  let systemPrompt: string | undefined
  let decoderHarness: DecoderHarnessProfile | undefined
  let reasoningEffort: ReasoningEffortProfile | undefined
  let subagentEffort: ReasoningEffortProfile | "inherit" | undefined
  let permissionMode: AgentPermissionMode | undefined
  let cwd: string | undefined
  let outputFormat: HeadlessOutputFormat | undefined
  let jsonSchema: string | undefined
  let maxTurns: number | undefined
  let maxBudgetUsd: number | undefined
  let resume: string | undefined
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
    } else {
      return {
        mode: "error",
        executionMode,
        explicitMode: false,
        noBrowser: false,
        json: false,
        error: `Unknown mcp subcommand '${mcpSub ?? ""}'. Usage: psionic-code mcp serve [--cwd DIR] [--perm MODE] [--trust-workspace]`
      }
    }
  } else if (
    args[0] === "acp" ||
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
    if (arg === "--resume") {
      const next = args[i + 1]
      if (next && !next.startsWith("-")) {
        resume = next
        i += 1
      } else {
        resume = "latest"
      }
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
    if (arg === "-m" || arg === "--model") {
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
      model = next
      i += 1
      continue
    }
    if (arg === "--subagent-model") {
      const next = args[i + 1]
      if (!next) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "Missing value for --subagent-model"
        }
      }
      subagentModel = next
      i += 1
      continue
    }
    if (arg === "--base-url") {
      const next = args[i + 1]
      if (!next) {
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
      baseUrl = next
      i += 1
      continue
    }
    if (arg === "--system") {
      const next = args[i + 1]
      if (!next) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "Missing value for --system"
        }
      }
      systemPrompt = next
      i += 1
      continue
    }
    if (arg === "--theme") {
      const next = args[i + 1]?.toLowerCase()
      if (next !== "dark" && next !== "light" && next !== "none" && next !== "auto") {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "Invalid --theme value. Expected: dark, light, none, or auto."
        }
      }
      themeName = next
      i += 1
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
    if (arg === "--effort") {
      const next = args[i + 1]?.toLowerCase()
      if (
        next !== "off" &&
        next !== "low" &&
        next !== "medium" &&
        next !== "high" &&
        next !== "xhigh" &&
        next !== "auto"
      ) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error: "Invalid --effort value. Expected: off, low, medium, high, xhigh, or auto."
        }
      }
      reasoningEffort = next
      i += 1
      continue
    }
    if (arg === "--subagent-effort") {
      const next = args[i + 1]?.toLowerCase()
      if (
        next !== "off" &&
        next !== "low" &&
        next !== "medium" &&
        next !== "high" &&
        next !== "xhigh" &&
        next !== "auto" &&
        next !== "inherit"
      ) {
        return {
          mode: "error",
          executionMode,
          explicitMode,
          noBrowser,
          json,
          error:
            "Invalid --subagent-effort value. Expected: off, low, medium, high, xhigh, auto, or inherit."
        }
      }
      subagentEffort = next
      i += 1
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
      noBrowser,
      json
    }
  }

  if (printRequested || (json && (goal !== undefined || rsi !== undefined))) {
    const effectivePrompt = prompt && prompt.trim().length > 0 ? prompt : (goal ?? rsi)
    if (!effectivePrompt || effectivePrompt.trim().length === 0) {
      if (!options.stdinIsPiped) {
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
      executionMode,
      explicitMode,
      bare,
      serverMode,
      standalone,
      daemonDir,
      daemonPort,
      prompt: effectivePrompt,
      model,
      subagentModel,
      baseUrl,
      systemPrompt,
      decoderHarness,
      reasoningEffort,
      subagentEffort,
      permissionMode,
      cwd,
      outputFormat,
      jsonSchema,
      maxTurns,
      maxBudgetUsd,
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
      trustWorkspace,
      noBrowser,
      json
    }
  }

  return {
    mode: "tui",
    executionMode,
    explicitMode,
    bare,
    serverMode,
    standalone,
    daemonDir,
    daemonPort,
    prompt,
    model,
    subagentModel,
    baseUrl,
    systemPrompt,
    decoderHarness,
    reasoningEffort,
    subagentEffort,
    resume,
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
    trustWorkspace,
    noBrowser,
    json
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
  return { exitCode: 0, stdout: "", stderr: "" }
}

function isOpenTuiRuntimeSupported(): boolean {
  if ("Bun" in globalThis) return true
  const parts = process.versions.node.split(".").map((n) => Number.parseInt(n, 10))
  const major = parts[0] ?? 0
  const minor = parts[1] ?? 0
  return major > 26 || (major === 26 && minor >= 4)
}

export async function main(argv: ReadonlyArray<string>): Promise<number> {
  const profiler = new StartupProfiler()
  const stdinIsPiped = process.stdin.isTTY !== true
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
  if (parsed.mode === "acp") {
    const { runAcpServer } = await import("./modes/acp.ts")
    return runAcpServer({
      cwd: parsed.cwd,
      mode: parsed.explicitMode ? parsed.executionMode : undefined,
      baseUrl: parsed.baseUrl,
      model: parsed.model,
      systemPrompt: parsed.systemPrompt,
      decoderHarness: parsed.decoderHarness,
      reasoningEffort: parsed.reasoningEffort,
      permissionMode: parsed.permissionMode,
      trustWorkspace: parsed.trustWorkspace
    })
  }
  if (parsed.mode === "mcp-serve") {
    const { runMcpStdioServer } = await import("./modes/mcpServer.ts")
    return runMcpStdioServer({
      cwd: parsed.cwd,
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
        cwd: parsed.cwd,
        pollIntervalMs: parsed.runnerPollIntervalMs,
        once: parsed.runnerOnce,
        json: parsed.json
      })
    }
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
  if (parsed.mode === "print") {
    const { combinePromptWithStdin, readPipedStdin, runHeadlessPrompt } = await import(
      "./modes/headless.ts"
    )
    const stdinText = stdinIsPiped ? await readPipedStdin() : undefined
    const effectivePrompt = combinePromptWithStdin(parsed.prompt, stdinText)
    if (effectivePrompt.trim().length === 0 && !parsed.goal && !parsed.rsi) {
      process.stderr.write('Missing prompt text for -p/--print. Example: psionic-code -p "hello"\n')
      return 2
    }
    return runHeadlessPrompt({
      mode: parsed.explicitMode ? parsed.executionMode : undefined,
      prompt: effectivePrompt,
      cwd: parsed.cwd,
      baseUrl: parsed.baseUrl,
      model: parsed.model,
      subagentModel: parsed.subagentModel,
      systemPrompt: parsed.systemPrompt,
      decoderHarness: parsed.decoderHarness,
      reasoningEffort: parsed.reasoningEffort,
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
      mcpServers: parsed.mcpServers,
      trustWorkspace: parsed.trustWorkspace,
      json: parsed.json
    })
  }

  if (!isOpenTuiRuntimeSupported()) {
    process.stderr.write(
      `@opentui/core native FFI requires Bun >=1.3.14 or Node >=26.4.0 (detected Node ${process.versions.node}).\n` +
        `Run the interactive TUI with: pnpm --dir apps/psionic-code dev   (or: bun apps/psionic-code/src/cli.ts)\n` +
        `Headless chat works on Node 24 directly: node --experimental-strip-types apps/psionic-code/src/cli.ts -p "hello"\n`
    )
    return 2
  }

  let effectiveMode: ExecutionMode | undefined = parsed.explicitMode
    ? parsed.executionMode
    : undefined
  let effectiveModel: string | undefined = parsed.model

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

  const { launchChatTui } = await profiler.measureAsync("import-tui", () =>
    import("./tui/chatApp.ts")
  )
  profiler.writeReport()
  await launchChatTui({
    mode: effectiveMode,
    baseUrl: parsed.baseUrl,
    model: effectiveModel,
    subagentModel: parsed.subagentModel,
    systemPrompt: parsed.systemPrompt,
    decoderHarness: parsed.decoderHarness,
    reasoningEffort: parsed.reasoningEffort,
    subagentEffort: parsed.subagentEffort,
    resume: parsed.resume,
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
    trustWorkspace: parsed.trustWorkspace
  })
  return 0
}

const isDirectExecution =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href

if (isDirectExecution) {
  void main(process.argv.slice(2)).then((code) => {
    process.exitCode = code
  })
}
