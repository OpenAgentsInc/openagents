/**
 * Declarative `effect/cli` command & flag specification for Psionic Code.
 * Adapted from `anomalyco/opencode` (`packages/cli/src/commands/commands.ts` @ `611984b651`, MIT).
 */
import type * as Option from "effect/Option"
import * as Argument from "effect/cli/Argument"
import * as Flag from "effect/cli/Flag"
import * as GlobalFlag from "effect/cli/GlobalFlag"
import type * as HelpDoc from "effect/cli/HelpDoc"
import type { ExportFormat } from "../chat/atif.ts"
import type { AgentPermissionMode } from "../chat/permissions.ts"
import type { PreferenceThemeName, ReasoningEffortProfile } from "../chat/preferences.ts"
import type { ExecutionMode } from "../chat/provider.ts"
import { isWorkspaceTrustFeatureEnabled } from "../features.ts"
import type { HeadlessInputFormat, HeadlessOutputFormat } from "../modes/streamJsonProtocol.ts"
import type { RunnerExecutionMode } from "../remote/runner.ts"
import { isStrictLoopbackUrl } from "../runtime/loopback.ts"
import type { SettingSourceName } from "../runtime/settingsCascade.ts"
import type { DayToDayProfileName } from "../tui/zeratulHud.ts"
import { PSIONIC_CODE_BIN, PSIONIC_CODE_NAME } from "../version.ts"
import { CliFlag } from "./flag.ts"
import { Spec } from "./spec.ts"

const errMsg = (err: unknown): string => (err instanceof Error ? err.message : String(err))
const intOpt = (name: string, check: (n: number) => boolean, expected: string, desc: string, hidden = false) => {
  const f = Flag.Int(name).pipe(Flag.mapTryCatch((n) => { if (!Number.isInteger(n) || !check(n)) throw new Error(expected); return n }, errMsg), Flag.withDescription(desc), Flag.optional)
  return hidden ? f.pipe(Flag.withHidden) : f
}
const choiceOpt = <A extends string>(name: string, allowed: ReadonlySet<A>, expected: string, desc: string, alias?: string) =>
  CliFlag.parsedOpt(name, (raw): A => { const l = raw.trim().toLowerCase() as A; if (allowed.has(l)) return l; throw new Error(expected) }, desc, alias)

export const PrintLogs = GlobalFlag.Setting("print-logs")({ flag: CliFlag.boolDef("print-logs", "Print diagnostic logs to stderr") })

export const CLI_EFFORT_VALUES: ReadonlyArray<ReasoningEffortProfile> = [
  "off",
  "low",
  "medium",
  "high",
  "xhigh",
  "auto"
]
export const CLI_DAYTODAY_PROFILE_VALUES: ReadonlyArray<DayToDayProfileName> = [
  "frugal",
  "balanced",
  "max-speed"
]
export const CLI_SUBAGENT_EFFORT_VALUES: ReadonlyArray<ReasoningEffortProfile | "inherit"> = [
  ...CLI_EFFORT_VALUES,
  "inherit"
]
export const CLI_THEME_VALUES: ReadonlyArray<PreferenceThemeName> = [
  "dark",
  "light",
  "dark-daltonized",
  "light-daltonized",
  "dark-ansi",
  "light-ansi",
  "none",
  "auto"
]
export const CLI_PERMISSION_MODE_VALUES: ReadonlyArray<AgentPermissionMode> = [
  "auto",
  "ask",
  "manual",
  "acceptEdits",
  "dontAsk",
  "plan",
  "bypassPermissions"
]
export const CLI_OUTPUT_FORMAT_VALUES: ReadonlyArray<HeadlessOutputFormat> = [
  "text",
  "json",
  "stream-json"
]
export const CLI_INPUT_FORMAT_VALUES: ReadonlyArray<HeadlessInputFormat> = [
  "text",
  "stream-json"
]
export const CLI_EXPORT_FORMAT_VALUES: ReadonlyArray<ExportFormat | "md"> = [
  "atif",
  "jsonl",
  "events",
  "atif-v1",
  "md"
]
export const CLI_SANDBOX_NET_VALUES = ["default", "isolated"] as const
export const CLI_SETTING_SOURCE_VALUES = [
  "user",
  "project",
  "local",
  "user,project",
  "user,project,local"
] as const
export const CLI_MODE_VALUES: ReadonlyArray<ExecutionMode> =
  typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__
    ? ["auto", "cloud", "local"]
    : ["local"]

const PERM_MAP: Readonly<Record<string, AgentPermissionMode>> = {
  auto: "auto", ask: "ask", manual: "manual",
  acceptedits: "acceptEdits", "accept-edits": "acceptEdits", accept_edits: "acceptEdits",
  dontask: "dontAsk", "dont-ask": "dontAsk", dont_ask: "dontAsk",
  plan: "plan",
  bypasspermissions: "bypassPermissions", "bypass-permissions": "bypassPermissions", bypass_permissions: "bypassPermissions"
}
const EFFORT_SET = new Set<ReasoningEffortProfile>(CLI_EFFORT_VALUES)
const THEME_SET = new Set<PreferenceThemeName>(CLI_THEME_VALUES)
const MCP_PASSTHROUGH = new Set(["add", "add-json", "remove", "list", "get", "reset-project-choices"])
const PLUGIN_SUB_ALIAS: Readonly<Record<string, string>> = {
  list: "list", ls: "list",
  inspect: "inspect", get: "inspect", show: "inspect",
  install: "install", add: "install",
  enable: "enable", disable: "disable", approve: "approve",
  remove: "remove", uninstall: "remove", rm: "remove",
  validate: "validate", test: "test", eval: "eval"
}
const MODELS_SUB_ALIAS: Readonly<Record<string, string>> = {
  list: "list", status: "list",
  check: "check",
  upgrade: "upgrade",
  install: "install", download: "install",
  unload: "unload",
  delete: "delete", remove: "delete", rm: "delete"
}
const COMPLETION_SUB_ALIAS: Readonly<Record<string, string>> = {
  bash: "bash", zsh: "zsh", fish: "fish"
}
const MODULE_SUB_ALIAS: Readonly<Record<string, string>> = {
  ls: "ls", list: "ls", status: "ls",
  inspect: "inspect", get: "inspect", show: "inspect",
  mount: "mount", add: "mount",
  unmount: "unmount", remove: "unmount", rm: "unmount",
  eval: "eval", quarantine: "eval",
  publish: "publish",
  install: "install"
}
const DECISION_SUB_ALIAS: Readonly<Record<string, string>> = {
  probe: "probe",
  manifest: "manifest",
  trace: "trace",
  status: "status"
}
const DECLAUDE_SUB_ALIAS: Readonly<Record<string, string>> = {
  audit: "audit",
  scan: "audit",
  check: "audit",
  migrate: "migrate"
}
const SERVICE_SUB_ALIAS: Readonly<Record<string, string>> = {
  install: "install",
  uninstall: "uninstall",
  remove: "uninstall",
  rm: "uninstall",
  start: "start",
  stop: "stop",
  status: "status",
  logs: "logs"
}
const CLOUD_SUB_ALIAS: Readonly<Record<string, string>> =
  typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__
    ? {
        whoami: "whoami", status: "status", teams: "teams", team: "team",
        envs: "envs", environments: "envs", env: "env", environment: "env",
        hosts: "hosts", conversations: "conversations", sessions: "conversations",
        use: "use", unbind: "unbind", sync: "sync", api: "api"
      }
    : {}
const PROVIDER_SUB_ALIAS: Readonly<Record<string, string>> =
  typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__
    ? { list: "list", ls: "list", presets: "presets", add: "add", set: "add", remove: "remove", rm: "remove", delete: "remove", test: "test" }
    : {}
const WALLET_SUB_ALIAS: Readonly<Record<string, string>> =
  typeof __PSIONIC_FEATURE_WALLET__ !== "undefined" && __PSIONIC_FEATURE_WALLET__
    ? {
        status: "status", balance: "status", create: "create", init: "create",
        import: "import", receive: "receive", recv: "receive", invoice: "receive",
        send: "send", pay: "send", history: "history", deposits: "deposits", policy: "policy"
      }
    : {}
const EARN_SUB_ALIAS: Readonly<Record<string, string>> =
  typeof __PSIONIC_FEATURE_EARN__ === "undefined" || __PSIONIC_FEATURE_EARN__
    ? {
        status: "status",
        on: "on",
        off: "off",
        scan: "scan",
        import: "import",
        sell: "sell",
        compute: "compute",
        refund: "refund",
        history: "history",
        ask: "ask"
      }
    : {}

function parseEffort(raw: string): ReasoningEffortProfile {
  const norm = (raw.trim().toLowerCase() === "max" ? "xhigh" : raw.trim().toLowerCase()) as ReasoningEffortProfile
  if (EFFORT_SET.has(norm)) return norm
  throw new Error("off, low, medium, high, xhigh (or max), or auto")
}

export const splitCommaEntries = (values: ReadonlyArray<string>): Array<string> =>
  values.flatMap((raw) => raw.split(",").map((s) => s.trim()).filter(Boolean))

function splitPassthroughTail(prefix: ReadonlyArray<string>, rest: ReadonlyArray<string>, extractCwd: boolean): ReadonlyArray<string> {
  if (rest.length === 1 && (rest[0] === "--help" || rest[0] === "-h")) return [...prefix, rest[0]]
  if (!extractCwd) return [...prefix, "--", ...rest]
  const kept: Array<string> = []
  let cwdOpt: string | undefined
  for (let i = 0; i < rest.length; i += 1) {
    const tok = rest[i]!
    if (tok === "--cwd" && rest[i + 1] && !rest[i + 1]!.startsWith("-")) cwdOpt = `--cwd=${rest[++i]!}`
    else if (tok.startsWith("--cwd=")) cwdOpt = tok
    else kept.push(tok)
  }
  return [...prefix, ...(cwdOpt ? [cwdOpt] : []), "--", ...kept]
}

function normalizeSubcommandGroup(
  canonicalName: string,
  rest: ReadonlyArray<string>,
  aliasMap: Readonly<Record<string, string>>,
  extractCwd: boolean
): ReadonlyArray<string> {
  const rawSub = rest[0]?.trim().toLowerCase() ?? ""
  if (rawSub === "help") return [canonicalName, "--help"]
  if (rawSub === "--help" || rawSub === "-h") return [canonicalName, rawSub]
  const canonicalSub = aliasMap[rawSub]
  if (canonicalSub) return splitPassthroughTail([canonicalName, canonicalSub], rest.slice(1), extractCwd)
  if (rawSub.length > 0 && !rawSub.startsWith("-")) return splitPassthroughTail([canonicalName], rest, extractCwd)
  if (rest.length === 0) return [canonicalName]
  return splitPassthroughTail([canonicalName], rest, extractCwd)
}

export function normalizeCliArgv(argv: ReadonlyArray<string>): ReadonlyArray<string> {
  const args = argv[0] === "--" ? argv.slice(1) : argv, first = args[0]
  if (first === "mcp" && args[1] && MCP_PASSTHROUGH.has(args[1])) return splitPassthroughTail(["mcp", args[1]], args.slice(2), true)
  if (first === "models") {
    const rawSub = args[1]?.trim().toLowerCase() ?? ""
    if (rawSub === "help") return ["models", "--help"]
    const canonicalSub = MODELS_SUB_ALIAS[rawSub]
    if (canonicalSub) return ["models", canonicalSub, ...args.slice(2)]
    return args
  }
  if (first === "plugin" || first === "plugins") {
    const rawSub = args[1]?.trim().toLowerCase() ?? ""
    if (rawSub === "help") return ["plugin", "--help"]
    const canonicalSub = PLUGIN_SUB_ALIAS[rawSub]
    if (canonicalSub) return splitPassthroughTail(["plugin", canonicalSub], args.slice(2), true)
    if (rawSub.length > 0 && !rawSub.startsWith("-")) return splitPassthroughTail(["plugin"], args.slice(1), true)
    return ["plugin", ...args.slice(1)]
  }
  if (first === "cap") {
    const rawSub = args[1]?.trim().toLowerCase() ?? ""
    if (rawSub === "help") return ["cap", "--help"]
    if (rawSub === "list" || rawSub === "ls") return splitPassthroughTail(["cap", "list"], args.slice(2), true)
    if (rawSub === "schema") return splitPassthroughTail(["cap", "schema"], args.slice(2), true)
    if (rawSub.length > 0 && rawSub !== "--help" && rawSub !== "-h") return splitPassthroughTail(["cap"], args.slice(1), true)
    return args
  }
  if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__ && (first === "provider" || first === "providers")) {
    return normalizeSubcommandGroup("provider", args.slice(1), PROVIDER_SUB_ALIAS, false)
  }
  if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__ && first === "cloud") {
    return normalizeSubcommandGroup("cloud", args.slice(1), CLOUD_SUB_ALIAS, true)
  }
  if (typeof __PSIONIC_FEATURE_WALLET__ !== "undefined" && __PSIONIC_FEATURE_WALLET__ && first === "wallet") {
    return normalizeSubcommandGroup("wallet", args.slice(1), WALLET_SUB_ALIAS, true)
  }
  if ((typeof __PSIONIC_FEATURE_EARN__ === "undefined" || __PSIONIC_FEATURE_EARN__) && first === "earn") {
    return normalizeSubcommandGroup("earn", args.slice(1), EARN_SUB_ALIAS, true)
  }
  if (first === "completion" || first === "completions") {
    return normalizeSubcommandGroup("completion", args.slice(1), COMPLETION_SUB_ALIAS, true)
  }
  if (first === "module" || first === "modules") {
    return normalizeSubcommandGroup("module", args.slice(1), MODULE_SUB_ALIAS, true)
  }
  if (first === "decision") {
    return normalizeSubcommandGroup("decision", args.slice(1), DECISION_SUB_ALIAS, true)
  }
  if (first === "declaude") {
    return normalizeSubcommandGroup("declaude", args.slice(1), DECLAUDE_SUB_ALIAS, true)
  }
  if (first === "service") {
    const rawSub = args[1]?.trim().toLowerCase() ?? ""
    if (rawSub === "help") return ["service", "--help"]
    const canonicalSub = SERVICE_SUB_ALIAS[rawSub]
    if (canonicalSub) return ["service", canonicalSub, ...args.slice(2)]
    return args
  }
  const isRunner = typeof __PSIONIC_FEATURE_REMOTE__ !== "undefined" && __PSIONIC_FEATURE_REMOTE__ && first === "self-hosted-runner"
  const out: Array<string> = []
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i]!, next = args[i + 1]
    if (tok === "--") { out.push(...args.slice(i)); break }
    if (tok === "-V") { out.push("--version"); continue }
    if (tok === "-d2e") { out.push("--debug-to-stderr"); continue }
    if (isRunner && (tok === "--mode" || tok.startsWith("--mode="))) { out.push(tok === "--mode" ? "--runner-mode" : `--runner-mode=${tok.slice(7)}`); continue }
    if ((tok === "-r" || tok === "--resume") && next !== undefined && !next.startsWith("-")) { out.push(`--resume=${next}`); i += 1; continue }
    if (tok === "--server" && next !== undefined && /^https?:\/\//i.test(next)) { out.push(`--server=${next}`); i += 1; continue }
    if ((tok === "-w" || tok === "--worktree") && next !== undefined && !next.startsWith("-") && !/\s/.test(next)) { out.push(`--worktree=${next}`); i += 1; continue }
    if ((tok === "-d" || tok === "--debug") && next !== undefined && !next.startsWith("-") && /^[A-Za-z0-9_,.*:!/-]+$/.test(next)) { out.push(`--debug=${next}`); i += 1; continue }
    if (tok === "--mcp" && next !== undefined && !next.startsWith("-")) { out.push(`--mcp=${next}`); i += 1; continue }
    out.push(tok)
  }
  return out
}

interface CloudOnlyFlagTypes {
  readonly cloud: Flag.Flag<boolean>; readonly rsiCap: Flag.Flag<Option.Option<number>>; readonly rsiCloud: Flag.Flag<Option.Option<boolean>>
  readonly maxBudgetUsd: Flag.Flag<Option.Option<number>>; readonly email: Flag.Flag<Option.Option<string>>
  readonly oauthProvider: Flag.Flag<Option.Option<string>>; readonly apiKey: Flag.Flag<Option.Option<string>>; readonly noBrowser: Flag.Flag<boolean>
}

const trustFlag = CliFlag.boolOpt("trust-workspace", "Explicitly trust the current workspace")
const modeFlag = CliFlag.parsedOpt("mode", (raw): ExecutionMode => {
  const l = raw.trim().toLowerCase()
  if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) {
    if (l === "auto" || l === "cloud" || l === "local") return l
    throw new Error("auto, cloud, or local")
  }
  if (l === "local") return "local"
  throw new Error(`--mode ${raw} is not included in Psionic Code v0.2 (local Psionic build). Only local mode is supported.`)
}, "Select execution mode")

export const SharedFlags = {
  local: CliFlag.boolDef("local", "Local Psionic inference mode"),
  mode: typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__ ? modeFlag : modeFlag.pipe(Flag.withHidden),
  ...(typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__
    ? {
        cloud: CliFlag.boolDef("cloud", "Force Cloud mode (OpenAgents Gateway / BYOK providers)"),
        rsiCap: CliFlag.parsedOpt("rsi-cap", (raw) => {
          const m = /^\$?(\d+(?:\.\d{1,2})?)$/.exec(raw.trim()), d = m?.[1] ? Number.parseFloat(m[1]) : Number.NaN
          if (!Number.isFinite(d) || d <= 0) throw new Error("positive USD amount like $25 or 40")
          return Math.round(d * 1_000_000)
        }, "Monthly Cloud USD credit cap for --rsi"),
        rsiCloud: CliFlag.boolOpt("rsi-cloud", "Run --rsi against OpenAgents Cloud RSI-as-a-Service"),
        maxBudgetUsd: CliFlag.parsedOpt("max-budget-usd", (raw) => {
          const d = Number.parseFloat(raw.trim().replace(/^\$/, ""))
          if (!Number.isFinite(d) || d <= 0) throw new Error("positive USD number (e.g. 0.50 or $2)")
          return d
        }, "Max estimated USD spend in headless mode: refuses pre-flight (0 calls, no stdout) or aborts mid-stream (~10% est. tolerance, partial stdout) with exit 1; --output-format json includes budget.{maxUsd,spentUsd,estimatedUsd,exceeded,abortedAt}"),
        email: CliFlag.rawOpt("email", "Headless 6-digit Magic Auth email login"),
        oauthProvider: CliFlag.rawOpt("provider", "OAuth provider: authkit, google, or apple"),
        apiKey: CliFlag.rawOpt("api-key", "Save an OpenAgents API key"),
        noBrowser: CliFlag.boolDef("no-browser", "Print the login URL without auto-opening a browser")
      }
    : ({} as CloudOnlyFlagTypes)),
  server: CliFlag.optionalValue("server", "url").pipe(Flag.withDescription("Run or connect via managed background daemon")),
  serve: CliFlag.boolOpt("serve", "Start unified 127.0.0.1 daemon with Web UI and /mcp"),
  noWeb: CliFlag.boolOpt("no-web", "Disable --serve browser UI and session cookies"),
  allowHost: CliFlag.trimmedList("allow-host", "Allow extra Host header for --serve"),
  standalone: CliFlag.boolOpt("standalone", "Force standalone single-process mode (bypass daemon)"),
  bare: CliFlag.boolOpt("bare", "Isolated startup (skips user/project settings, instructions, hooks & MCP)"),
  model: CliFlag.trimmedOpt("model", "Select local PQ4A model (default: local/pq4a)", "m"),
  fallbackModel: CliFlag.trimmedOpt("fallback-model", "Fallback local Psionic model on overload"),
  subagentModel: CliFlag.trimmedOpt("subagent-model", "Default model for subagents (e.g. local/pq4a, inherit)"),
  baseUrl: CliFlag.parsedOpt("base-url", (raw) => {
    const val = raw.trim()
    if (!val) throw new Error("non-empty URL")
    if (!(typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) && !isStrictLoopbackUrl(val)) {
      throw new Error(`Blocked non-loopback --base-url '${val}'. Psionic Code v0.2 only allows local Psionic loopback URLs (http://127.0.0.1, http://localhost, http://[::1]).`)
    }
    return val
  }, "Explicit local Psionic loopback URL (e.g. http://127.0.0.1:8093/v1)"),
  effort: CliFlag.parsedOpt("effort", parseEffort, `Reasoning level: ${CLI_EFFORT_VALUES.join(", ")}`),
  profile: CliFlag.parsedOpt(
    "profile",
    (raw): DayToDayProfileName => {
      const norm = raw.trim().toLowerCase()
      if (norm === "frugal") return "frugal"
      if (norm === "balanced") return "balanced"
      if (norm === "max-speed" || norm === "max_speed" || norm === "maxspeed") return "max-speed"
      throw new Error("frugal, balanced, or max-speed")
    },
    `Zeratul Day-to-Day escalation & GA budget profile: ${CLI_DAYTODAY_PROFILE_VALUES.join(", ")}`
  ),
  analysis: CliFlag.boolOpt("analysis", "Enable Zeratul Live Analysis Mode & Golden Trace Contract auditing"),
  subagentEffort: CliFlag.parsedOpt("subagent-effort", (raw): ReasoningEffortProfile | "inherit" => raw.trim().toLowerCase() === "inherit" ? "inherit" : parseEffort(raw), `Subagent reasoning level: ${CLI_SUBAGENT_EFFORT_VALUES.join(", ")}`),
  theme: choiceOpt("theme", THEME_SET, "dark, light, dark-daltonized, light-daltonized, dark-ansi, light-ansi, none, or auto", "Color theme preset"),
  fullscreen: CliFlag.boolDef("fullscreen", "Run TUI in alternate-screen fullscreen mode"),
  classic: CliFlag.boolDef("classic", "Run TUI in classic split-footer mode", "split-footer"),
  goal: CliFlag.trimmedOpt("goal", "Start an autonomous multi-turn thread goal"),
  goalBudget: CliFlag.parsedOpt("goal-budget", (raw) => {
    const m = /^(\d+(?:\.\d+)?)(k|m)?$/.exec(raw.trim().toLowerCase().replaceAll("_", "").replaceAll(",", "")), n = m?.[1] ? Number.parseFloat(m[1]) : Number.NaN
    if (!m || !Number.isFinite(n) || n <= 0) throw new Error("token budget like 200k or 1m")
    return m[2] === "m" ? Math.round(n * 1_000_000) : m[2] === "k" ? Math.round(n * 1_000) : Math.round(n)
  }, "Token budget for --goal / --rsi (e.g. 200k, 1m)"),
  rsi: CliFlag.trimmedOpt("rsi", "Start an autonomous local RSI loop"),
  rsiBench: CliFlag.trimmedOpt("rsi-bench", "Reproducible benchmark command for --rsi"),
  maxRounds: CliFlag.parsedOpt("max-rounds", (raw) => {
    const l = raw.trim().toLowerCase()
    if (l === "0" || l === "infinite" || l === "unlimited" || l === "inf") return Number.POSITIVE_INFINITY
    const n = Number(l)
    if (!Number.isSafeInteger(n) || n < 1) throw new Error("positive integer >= 1, 0, or infinite")
    return n
  }, "Max tool rounds per turn (0 or infinite = unlimited; default: infinite)"),
  maxContinuations: CliFlag.parsedOpt("max-continuations", (raw) => {
    const l = raw.trim().toLowerCase()
    if (l === "0" || l === "infinite" || l === "unlimited" || l === "inf") return Number.POSITIVE_INFINITY
    const n = Number(l)
    if (!Number.isSafeInteger(n) || n < 1) throw new Error("positive integer >= 1, 0, or infinite")
    return n
  }, "Max automatic continuation turns (0 or infinite = unlimited; default: infinite)"),
  persistent: CliFlag.boolOpt("persistent", "Start session in persistent mode"),
  coordinator: CliFlag.boolOpt("coordinator", "Start session in Coordinator Mode"),
  policy: CliFlag.rawOpt("policy", "Load a custom System One PolicyManifest JSON file"),
  mcp: Flag.String("mcp").pipe(Flag.withOptionalValue("all"), Flag.mapTryCatch((v) => { const t = v.trim(); if (!t) throw new Error("MCP server name(s)"); return t }, errMsg), Flag.withMetavar("names|all"), Flag.withDescription("Connect discovered MCP server(s)"), Flag.atMost(256)),
  mcpConfig: CliFlag.trimmedList("mcp-config", "Load ephemeral MCP server JSON file or inline JSON"),
  strictMcpConfig: CliFlag.boolOpt("strict-mcp-config", "Ignore discovered MCP configs except --mcp-config"),
  addDir: CliFlag.trimmedList("add-dir", "Grant workspace tool access to an extra directory"),
  agents: CliFlag.parsedOpt("agents", (raw) => {
    const trimmed = raw.trim(), parsed: unknown = JSON.parse(trimmed)
    if (!trimmed || typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("JSON object mapping agent names to definitions")
    return { raw, parsed: parsed as Readonly<Record<string, unknown>> }
  }, "Inline JSON object of custom subagent definitions"),
  agent: CliFlag.trimmedOpt("agent", "Run main thread with a named agent profile"),
  settings: CliFlag.trimmedList("settings", "Inject ephemeral settings JSON file or inline JSON"),
  settingSources: CliFlag.parsedOpt("setting-sources", (raw): ReadonlyArray<SettingSourceName> => {
    const trimmed = raw.trim()
    if (!trimmed || trimmed.toLowerCase() === "none") return []
    const seen = new Set<SettingSourceName>()
    for (const p of trimmed.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean)) {
      if (p !== "user" && p !== "project" && p !== "local") throw new Error("comma-separated values from: user, project, local")
      seen.add(p)
    }
    return (["user", "project", "local"] as const).filter((s) => seen.has(s))
  }, "Restrict settings layers: user,project,local"),
  worktree: CliFlag.optionalValue("worktree", "name").pipe(Flag.withAlias("w"), Flag.withDescription("Start session in an isolated git worktree (headless runs report path, branch & merge/cleanup commands)")),
  worktreeCleanup: CliFlag.boolOpt("worktree-cleanup", "Remove an isolated --worktree and branch on clean exit if no changes remain"),
  tmux: Flag.String("tmux").pipe(Flag.withOptionalValue(""), Flag.withMetavar("classic"), Flag.mapTryCatch((raw): true | "classic" => {
    const val = raw.trim().toLowerCase()
    if (val === "classic") return "classic"
    if (!val || val === "auto" || val === "default") return true
    throw new Error("--tmux or --tmux=classic")
  }, errMsg), Flag.withDescription("Launch worktree session in a tmux pane"), Flag.optional),
  trustWorkspace: isWorkspaceTrustFeatureEnabled() ? trustFlag : trustFlag.pipe(Flag.withHidden),
  sandboxNet: choiceOpt(
    "sandbox-net",
    new Set<"default" | "isolated">(["default", "isolated"]),
    "default or isolated",
    "Sandbox outbound network policy: default or isolated"
  ),
  experimentalMistral5Nano: CliFlag.boolOpt(
    "experimental-mistral-5-nano",
    "Enable Mistral 5 Nano (NemoChonk) local model option (enabled by default; retained for compatibility)"
  ).pipe(Flag.withHidden),
  continueSession: CliFlag.boolOpt("continue", "Continue the most recent session in the current directory", "c"),
  resume: CliFlag.optionalValue("resume", "id").pipe(Flag.withAlias("r"), Flag.withDescription("Resume a saved session by ID, index, or latest")),
  forkSession: CliFlag.boolOpt("fork-session", "Fork a new session ID when resuming"),
  sessionId: CliFlag.parsedOpt("session-id", (raw) => {
    const val = raw.trim()
    if (!val || /[\s/\\]/.test(val)) throw new Error("non-empty identifier without whitespace or path separators")
    return val
  }, "Pin an explicit session ID"),
  sessionName: CliFlag.trimmedOpt("name", "Set a display name for this session", "n"),
  noSessionPersistence: CliFlag.boolOpt("no-session-persistence", "Disable saving session transcript to disk"),
  systemPrompt: CliFlag.rawOpt("system-prompt", "Replace default system prompt", "system"),
  appendSystemPrompt: Flag.String("append-system-prompt").pipe(Flag.mapTryCatch((raw) => { if (!raw) throw new Error("non-empty value"); return raw }, errMsg), Flag.withDescription("Append text to default system prompt"), Flag.atMost(256)),
  systemPromptFile: CliFlag.trimmedOpt("system-prompt-file", "Load replacement system prompt from file"),
  appendSystemPromptFile: CliFlag.trimmedOpt("append-system-prompt-file", "Append system prompt text loaded from file"),
  permissionMode: CliFlag.parsedOpt("permission-mode", (raw) => {
    const m = PERM_MAP[raw.trim().toLowerCase()]
    if (!m) throw new Error("auto, ask, manual, acceptEdits, dontAsk, plan, or bypassPermissions")
    return m
  }, "Permission mode (auto|ask|manual|acceptEdits|dontAsk|plan|bypassPermissions)", "perm"),
  allowedTools: CliFlag.trimmedList(
    "allowedTools",
    "Allow tool pattern(s), e.g. 'Bash(node:*)', 'Bash(npm test:*)', 'Edit', or 'mcp__server__*'",
    "allowed-tools"
  ),
  disallowedTools: CliFlag.trimmedList(
    "disallowedTools",
    "Deny tool pattern(s), e.g. 'Bash(rm:*)', 'WebFetch', or 'mcp__server__*'",
    "disallowed-tools"
  ),
  tools: Flag.String("tools").pipe(Flag.withDescription("Restrict built-in tool set ('', 'default', or comma-separated names)"), Flag.atMost(256)),
  dangerouslySkipPermissions: CliFlag.boolOpt("dangerously-skip-permissions", "Bypass all permission prompts"),
  allowDangerouslySkipPermissions: CliFlag.boolOpt("allow-dangerously-skip-permissions", "Permit switching into bypassPermissions"),
  permissionPromptTool: CliFlag.trimmedOpt("permission-prompt-tool", "Delegate headless approvals to a named MCP tool"),
  print: Flag.Boolean("print").pipe(Flag.withAlias("p"), Flag.withAlias("headless"), Flag.withDescription("Run a non-interactive prompt to stdout (reads piped stdin when non-TTY)"), Flag.withoutNegation, Flag.withDefault(false)),
  outputFormat: choiceOpt("output-format", new Set<HeadlessOutputFormat>(["text", "json", "stream-json"]), "text, json, or stream-json", "Headless output format: text, json, or stream-json"),
  inputFormat: choiceOpt("input-format", new Set<HeadlessInputFormat>(["text", "stream-json"]), "text or stream-json", "Headless stdin format: text or stream-json"),
  includePartialMessages: Flag.Boolean("include-partial-messages").pipe(Flag.withDescription("Include streaming deltas in stream-json output"), Flag.optional),
  includeHookEvents: CliFlag.boolOpt("include-hook-events", "Include hook lifecycle events in stream-json output"),
  json: CliFlag.boolDef("json", "Structured JSON / stream-json output"),
  jsonSchema: CliFlag.trimmedOpt("json-schema", "Inline JSON Schema or .json file path for validated output"),
  maxTurns: intOpt("max-turns", (n) => n >= 1, "positive integer >= 1", "Maximum turn cap in headless mode"),
  cwd: CliFlag.trimmedOpt("cwd", "Working directory override"),
  output: CliFlag.rawOpt("output", "Output file path for export", "o"),
  format: CliFlag.parsedOpt("format", (raw): ExportFormat => {
    const l = raw.trim().toLowerCase()
    if (l === "atif" || l === "atif-v2" || l === "v2") return "atif"
    if (l === "jsonl" || l === "atif-jsonl") return "jsonl"
    if (l === "events" || l === "atif-e" || l === "stream") return "events"
    if (l === "atif-v1" || l === "v1" || l === "json") return "atif-v1"
    if (l === "md" || l === "markdown") return "markdown"
    throw new Error("atif, jsonl, events, atif-v1, or md")
  }, "Export format: atif, jsonl, events, atif-v1, or md", "f"),
  atif: CliFlag.boolDef("atif", "ATIF-v2.0 JSONL export").pipe(Flag.withHidden),
  jsonl: CliFlag.boolDef("jsonl", "ATIF-v2.0 JSONL export", "atif-jsonl").pipe(Flag.withHidden),
  events: CliFlag.boolDef("events", "ATIF-v2.0 event stream export", "atif-e").pipe(Flag.withHidden),
  atifV1: CliFlag.boolDef("atif-v1", "Legacy ATIF-v1.8 JSON export").pipe(Flag.withHidden),
  md: CliFlag.boolDef("md", "Markdown export", "markdown").pipe(Flag.withHidden),
  upgradeAtif: CliFlag.rawOpt("upgrade", "Upgrade an ATIF file or directory in place to ATIF-v2.0"),
  noRedact: CliFlag.boolDef("no-redact", "Skip default secret redaction on export", "raw"),
  force: CliFlag.boolDef("force", "Overwrite an existing file at an explicit --output path"),
  daemonDir: CliFlag.trimmedOpt("daemon-dir", "Managed daemon state directory"),
  port: intOpt("port", (n) => n >= 0 && n <= 65535, "integer 0..65535", "Loopback HTTP port for --serve or daemon"),
  daemonPort: intOpt("daemon-port", (n) => n >= 0 && n <= 65535, "integer 0..65535", "Managed daemon loopback HTTP port"),
  sinceSeq: intOpt("since-seq", (n) => n >= 0, "non-negative integer", "Event sequence cursor", true),
  limit: intOpt("limit", (n) => n >= 1, "positive integer", "Maximum log entries", true),
  verbose: CliFlag.boolOpt("verbose", "Enable verbose output and diagnostics"),
  debug: CliFlag.optionalValue("debug", "filter").pipe(Flag.withAlias("d"), Flag.withDescription("Enable debug logging (optional comma-separated category filter)")),
  debugToStderr: CliFlag.boolOpt("debug-to-stderr", "Mirror debug log lines to stderr").pipe(Flag.withHidden),
  debugFile: CliFlag.trimmedOpt("debug-file", "Write debug logs to a file")
} as const

const mcpSub = <const Name extends string>(name: Name, description: string) => Spec.make(name, { description, params: { args: Argument.String("args").pipe(Argument.variadic()) } })
const daemonSessionSub = <const Name extends string>(name: Name, description: string) => Spec.make(name, { description, params: { sessionId: Argument.String("session-id").pipe(Argument.withDescription("Managed daemon session ID")) } })
const leafSub = <const Name extends string>(name: Name, description: string) => Spec.make(name, { description })
const modelsPackArg = (desc: string) => ({ packId: Argument.String("pack").pipe(Argument.withDescription(desc), Argument.optional) })
const modelsSubcommands = [
  leafSub("list", "List installed and available local Psionic model packs (default; alias: status)"),
  leafSub("check", "Inspect hardware compatibility and local checkpoint status"),
  leafSub("upgrade", "Download and SHA-256 verify the latest PQ4A checkpoint upgrade"),
  Spec.make("install", { description: "Download and install a local model pack (alias: download)", params: modelsPackArg("Model pack: pq4a | mistral-5-nano | muse-glimmer-1.5 | all (default: pq4a)") }),
  Spec.make("unload", { description: "Stop a running local Psionic model server", params: modelsPackArg("Model pack or 'all' (default: all)") }),
  Spec.make("delete", { description: "Delete a managed local model pack from disk (aliases: remove, rm)", params: modelsPackArg("Model pack: pq4a | mistral-5-nano | muse-glimmer-1.5") })
] as const
const completionSubcommands = [
  mcpSub("bash", "Generate bash shell completion script ([--output PATH] [--bin NAME])"),
  mcpSub("zsh", "Generate zsh shell completion script ([--output PATH] [--bin NAME])"),
  mcpSub("fish", "Generate fish shell completion script ([--output PATH] [--bin NAME])")
] as const
const pluginSubcommands = [
  mcpSub("list", "List installed and workspace-discovered plugins"),
  Spec.make("inspect", {
    description: "Inspect an installed or bundled plugin's manifest tier, token budget, and quarantine state",
    params: {
      args: Argument.String("plugin-id").pipe(
        Argument.withDescription("Installed or bundled plugin ID (<namespace>/<name>, e.g. psionic/core-filesystem)"),
        Argument.variadic()
      )
    },
    examples: [
      { command: `${PSIONIC_CODE_BIN} plugin inspect psionic/core-filesystem`, description: "Inspect a bundled or installed plugin by ID" },
      { command: `${PSIONIC_CODE_BIN} plugin inspect acme/linter --json`, description: "Emit machine-readable plugin metadata JSON" }
    ]
  }),
  mcpSub("install", "Verify and unpack a plugin bundle into the local blob store"),
  mcpSub("enable", "Enable an installed plugin for a configuration scope"),
  mcpSub("disable", "Disable a plugin for a configuration scope"),
  mcpSub("approve", "Approve a quarantined hook, MCP stdio server, shim, or mod"),
  mcpSub("remove", "Uninstall a plugin and prune unreferenced blobs"),
  Spec.make("validate", {
    description: "Validate a local plugin directory path or installed plugin ID (Manifest v2, SkillScan, skills-guard-v19, and sandbox smoke checks)",
    params: {
      args: Argument.String("path-or-plugin-id").pipe(
        Argument.withDescription("Plugin directory path (default: .) or installed/bundled plugin ID (<namespace>/<name>)"),
        Argument.variadic()
      )
    },
    examples: [
      { command: `${PSIONIC_CODE_BIN} plugin validate ./my-plugin`, description: "Validate a local candidate plugin directory" },
      { command: `${PSIONIC_CODE_BIN} plugin validate psionic/core-filesystem`, description: "Validate an installed or bundled plugin by ID" },
      { command: `${PSIONIC_CODE_BIN} plugin validate ./my-plugin --json`, description: "Emit machine-readable validation report JSON" }
    ]
  }),
  mcpSub("test", "Run candidate plugin contract and rollback assertions"),
  mcpSub("eval", "Run Psionic Gym paired with-without ablation benchmark")
] as const
const capSubcommands = [
  mcpSub("list", "List admitted capability namespaces and function signatures"),
  mcpSub("schema", "Print JSON Schema for an admitted capability")
] as const
const moduleSubcommands = [
  mcpSub("ls", "List shared ZTR1 trunk mmap residency, mounted ZCT1/ZEG1/Wasm pins, Null(U) cross-talk & p99 latency ([--manifest PATH] [--json])"),
  mcpSub("inspect", "Inspect a trunk, ZCT1 cartridge, ZEG1 overlay, or Class-E Wasm core (<id> [--manifest PATH] [--json])"),
  mcpSub("mount", "Mount a ZCT1 cartridge, ZEG1 overlay, or Class-E Wasm core (<id> [--manifest PATH] [--sha256 HEX] [--cartridge-kind KIND] [--json])"),
  mcpSub("unmount", "Unmount a mounted cartridge, overlay, or Wasm core (<id> [--manifest PATH] [--json])"),
  mcpSub("eval", "Run <20s 3-stage StackQuarantineGate, LOCO 10,000-bps Shapley attribution & ext-eval-v2 Restraint check ([target] [--manifest PATH] [--json])"),
  mcpSub("publish", "Sign & publish Class-C/M/E modular manifest (kind:30212 + BEP-52 btmh), pass StackQuarantineGate & sweep 0-dust royalties (<id-or-path> [--class C|M|E] [--price-msat N] [--json])"),
  mcpSub("install", "Verify & mount a kind:30212 + BEP-52 modular artifact (<id-or-event> [--manifest PATH] [--json])")
] as const
const decisionSubcommands = [
  mcpSub("probe", "Evaluate Layer-1 + Class-E Wasm + mounted ZCT1 cartridges and emit ComponentTraceSpans ([--manifest PATH] [--input TEXT] [--json])"),
  mcpSub("manifest", "Display active System One PolicyManifest and ModuleStackPin digests ([--manifest PATH] [--json])"),
  mcpSub("trace", "Display ComponentTraceSpans stamped with activeCartridgeDigests ([--manifest PATH] [--json])"),
  mcpSub("status", "Show System One modular decision gate status ([--manifest PATH] [--json])")
] as const
const declaudeSubcommands = [
  mcpSub("audit", "Scan a Claude Code repository and print a readiness report ([dir] [--json] [--strict])"),
  mcpSub("migrate", "Generate side-by-side AGENTS.md, .agents/rules, and .psionic config ([dir] [--dry-run] [--apply] [--json] [--force])")
] as const
const serviceSubcommands = [
  Spec.make("install", {
    description: "Install and start user-level background service (LaunchAgent on macOS, systemd --user on Linux, Scheduled Task on Windows)"
  }),
  Spec.make("uninstall", {
    description: "Stop and remove the user-level background service definition"
  }),
  Spec.make("start", {
    description: "Start the user-level background service and mobile gateway",
    params: {
      foreground: CliFlag.boolDef("foreground", "Run service host in the foreground")
    }
  }),
  Spec.make("stop", {
    description: "Stop the running user-level background service"
  }),
  Spec.make("status", {
    description: "Inspect service installation, daemon health, and mobile gateway port ([--json])"
  }),
  Spec.make("logs", {
    description: "Show recent user-level service log lines ([--lines N] [--json])",
    params: {
      lines: intOpt("lines", (n) => n >= 1, "integer >= 1", "Maximum trailing log lines to display")
    }
  })
] as const

const SUBCOMMAND_RELEVANT_INHERITED_FLAGS: Readonly<Record<string, ReadonlyArray<string>>> = {
  setup: ["local", ...(typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__ ? ["cloud", "mode"] : [])],
  models: ["local"],
  ...(typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__
    ? {
        login: ["email", "provider", "api-key", "no-browser"],
        whoami: ["json"],
        cloud: ["json", "cwd"],
        "cloud whoami": ["json"],
        "cloud status": ["json", "cwd"],
        "cloud teams": ["json"],
        "cloud team": ["json"],
        "cloud envs": ["json"],
        "cloud env": ["json"],
        "cloud hosts": ["json"],
        "cloud conversations": ["json"],
        "cloud use": ["json", "cwd"],
        "cloud unbind": ["json", "cwd"],
        "cloud api": ["json"],
        share: ["cwd", "json"]
      }
    : {}),
  ...(typeof __PSIONIC_FEATURE_WALLET__ !== "undefined" && __PSIONIC_FEATURE_WALLET__
    ? {
        wallet: ["json"],
        "wallet status": ["json"],
        "wallet create": ["force", "json"],
        "wallet import": ["force", "json"],
        "wallet receive": ["json"],
        "wallet send": ["json"],
        "wallet history": ["json"],
        "wallet deposits": ["json"],
        "wallet policy": ["json"]
      }
    : {}),
  ...(typeof __PSIONIC_FEATURE_EARN__ === "undefined" || __PSIONIC_FEATURE_EARN__
    ? {
        earn: ["json"],
        "earn status": ["json"],
        "earn on": ["json"],
        "earn off": ["json"],
        "earn scan": ["json"],
        "earn import": ["json"],
        "earn sell": ["json"],
        "earn compute": ["json"],
        "earn refund": ["json"],
        "earn history": ["json"],
        "earn ask": ["json"]
      }
    : {}),
  resume: ["model", "effort", "fork-session", "print", "cwd", "local", ...(typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__ ? ["cloud"] : [])],
  export: ["output", "format", "upgrade", "no-redact", "force", "cwd", "json"],
  "replay-policy": ["policy", "json"],
  acp: ["cwd", "model", "effort", "permission-mode", "server", "standalone", "local", ...(typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__ ? ["cloud"] : [])],
  completion: ["output", "cwd"],
  doctor: ["cwd", "json", "verbose", "trust-workspace"],
  plugin: ["json", "cwd"],
  "plugin list": ["json", "cwd"],
  "plugin inspect": ["json", "cwd"],
  "plugin validate": ["json", "cwd"],
  module: ["policy", "json", "cwd"],
  "module ls": ["policy", "json", "cwd"],
  "module inspect": ["policy", "json", "cwd"],
  "module mount": ["policy", "json", "cwd"],
  "module unmount": ["policy", "json", "cwd"],
  "module eval": ["policy", "json", "cwd"],
  "module publish": ["policy", "json", "cwd"],
  "module install": ["policy", "json", "cwd"],
  decision: ["policy", "json", "cwd"],
  "decision probe": ["policy", "json", "cwd"],
  "decision manifest": ["policy", "json", "cwd"],
  "decision trace": ["policy", "json", "cwd"],
  "decision status": ["policy", "json", "cwd"],
  declaude: ["json", "cwd"],
  "declaude audit": ["json", "cwd"],
  "declaude migrate": ["json", "cwd", "force"],
  daemon: ["daemon-dir", "port", "daemon-port", "json"],
  "daemon start": ["daemon-dir", "port", "daemon-port", "json"],
  "daemon status": ["daemon-dir", "json"],
  "daemon stop": ["daemon-dir", "json"],
  service: ["daemon-dir", "port", "json"],
  "service install": ["daemon-dir", "port", "json"],
  "service uninstall": ["daemon-dir", "json"],
  "service start": ["daemon-dir", "port", "json"],
  "service stop": ["daemon-dir", "json"],
  "service status": ["daemon-dir", "json"],
  "service logs": ["daemon-dir", "json"],
  pair: ["daemon-dir", "port", "cwd", "json"],
  ps: ["daemon-dir", "json"],
  attach: ["daemon-dir", "since-seq", "json"],
  logs: ["daemon-dir", "since-seq", "limit", "json"],
  stop: ["daemon-dir", "json"],
  respawn: ["daemon-dir", "json"],
  rm: ["daemon-dir", "json"]
}

/**
 * Promotes subcommand-relevant inherited flags from `helpDoc.inheritedFlags` into
 * `helpDoc.flags` so `<subcommand> --help` is self-contained without needing root `--help`.
 */
export function enrichSubcommandHelpDoc(helpDoc: HelpDoc.HelpDoc): HelpDoc.HelpDoc {
  const pathParts = helpDoc.commandPath?.slice(1) ?? []
  if (pathParts.length === 0 || !helpDoc.inheritedFlags || helpDoc.inheritedFlags.length === 0) {
    return helpDoc
  }
  const key = pathParts.join(" ")
  const relevant = SUBCOMMAND_RELEVANT_INHERITED_FLAGS[key]
  if (!relevant || relevant.length === 0) return helpDoc
  const existing = new Set(helpDoc.flags.map((f) => f.name))
  const byName = new Map(helpDoc.inheritedFlags.map((f) => [f.name, f]))
  const promoted: Array<HelpDoc.FlagDoc> = []
  for (const name of relevant) {
    if (existing.has(name)) continue
    const found = byName.get(name)
    if (found) promoted.push(found)
  }
  if (promoted.length === 0) return helpDoc
  return { ...helpDoc, flags: [...helpDoc.flags, ...promoted] }
}

/**
 * Optimal string alignment (Damerau-Levenshtein) edit distance where adjacent
 * transpositions (e.g. `modles` <-> `models`) cost 1 edit.
 */
export function damerauLevenshteinDistance(a: string, b: string): number {
  const m = a.length
  const n = b.length
  if (m === 0) return n
  if (n === 0) return m
  const dp: Array<Array<number>> = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0))
  for (let i = 0; i <= m; i += 1) dp[i]![0] = i
  for (let j = 0; j <= n; j += 1) dp[0]![j] = j
  for (let i = 1; i <= m; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      let best = Math.min(
        dp[i - 1]![j]! + 1,
        dp[i]![j - 1]! + 1,
        dp[i - 1]![j - 1]! + cost
      )
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        best = Math.min(best, dp[i - 2]![j - 2]! + 1)
      }
      dp[i]![j] = best
    }
  }
  return dp[m]![n]!
}

function isAdjacentTransposition(a: string, b: string): boolean {
  if (a.length !== b.length || a.length < 2) return false
  const diffs: Array<number> = []
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) diffs.push(i)
  }
  return (
    diffs.length === 2 &&
    diffs[1] === diffs[0]! + 1 &&
    a[diffs[0]!] === b[diffs[1]!] &&
    a[diffs[1]!] === b[diffs[0]!]
  )
}

const SINGLE_COMMAND_TOKEN_RE = /^[A-Za-z][A-Za-z0-9_-]*$/

function collectKnownSubcommandEntries(): ReadonlyArray<readonly [string, string]> {
  const entries: Array<readonly [string, string]> = []
  for (const child of Object.values(Commands.commands)) {
    entries.push([child.name, child.name])
    for (const alias of child.aliases) {
      entries.push([alias.name, child.name])
    }
  }
  // Include first alias registered via Command.withAlias on Commands children
  if ("plugin" in Commands.commands) entries.push(["plugins", "plugin"])
  if ("module" in Commands.commands) entries.push(["modules", "module"])
  if ("completion" in Commands.commands) entries.push(["completions", "completion"])
  if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) {
    if ("provider" in Commands.commands) entries.push(["providers", "provider"])
  }
  if (typeof __PSIONIC_FEATURE_TRACE_SELLER__ !== "undefined" && __PSIONIC_FEATURE_TRACE_SELLER__) {
    entries.push(["trace-seller", "trace-seller"])
  }
  return entries
}

/**
 * Returns the canonical subcommand name if `token` is a single-word typo / near-miss
 * of an enabled top-level subcommand, or `undefined` if `token` is an exact command
 * or looks like ordinary prompt text.
 */
export function suggestNearMissSubcommand(token: string): string | undefined {
  const trimmed = token.trim()
  if (!trimmed || !SINGLE_COMMAND_TOKEN_RE.test(trimmed)) return undefined
  const lower = trimmed.toLowerCase()
  const entries = collectKnownSubcommandEntries()
  for (const [alias] of entries) {
    if (alias === lower) return undefined
  }

  let best: {
    readonly canonical: string
    readonly dist: number
    readonly sameFirst: boolean
    readonly lenDiff: number
  } | undefined

  for (const [candidate, canonical] of entries) {
    if (candidate.length <= 2) continue
    let matchedDist: number | undefined
    if (candidate.length === 3) {
      if (isAdjacentTransposition(lower, candidate) || lower === `${candidate}s`) {
        matchedDist = 1
      }
    } else if (candidate.length === 4) {
      if (lower.length >= 3) {
        const d = damerauLevenshteinDistance(lower, candidate)
        if (d <= 1) matchedDist = d
      }
    } else {
      const d = damerauLevenshteinDistance(lower, candidate)
      if (d <= 1 && lower.length >= 3) {
        matchedDist = d
      } else if (
        d <= 2 &&
        lower.length >= 5 &&
        Math.abs(lower.length - candidate.length) <= 2 &&
        (lower[0] === candidate[0] ||
          lower[lower.length - 1] === candidate[candidate.length - 1])
      ) {
        matchedDist = d
      }
    }

    if (matchedDist === undefined) continue
    const sameFirst = lower[0] === candidate[0]
    const lenDiff = Math.abs(lower.length - candidate.length)
    if (
      !best ||
      matchedDist < best.dist ||
      (matchedDist === best.dist && sameFirst && !best.sameFirst) ||
      (matchedDist === best.dist && sameFirst === best.sameFirst && lenDiff < best.lenDiff)
    ) {
      best = { canonical, dist: matchedDist, sameFirst, lenDiff }
    }
  }

  return best?.canonical
}

export const Commands = Spec.make(PSIONIC_CODE_BIN, {
  description: `${PSIONIC_CODE_NAME} — Effect v4 terminal coding agent`,
  params: { prompt: Argument.String("prompt").pipe(Argument.withDescription("Prompt text to run"), Argument.variadic({ min: 0 })) },
  sharedFlags: SharedFlags,
  examples: [
    { command: `${PSIONIC_CODE_BIN} -p "explain this module"`, description: "Run a non-interactive streaming chat turn" },
    { command: `PSIONIC_CONFIG_DIR=~/.openagents/psionic-code PSIONIC_MODEL=local/pq4a PSIONIC_EFFORT_LEVEL=high PSIONIC_API_TIMEOUT_MS=120000 ${PSIONIC_CODE_BIN}`, description: "Environment variable overrides" }
  ],
  commands: [
    Spec.make("setup", {
      description:
        typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__
          ? "Run first-run setup wizard (theme preview, terminal check, local PQ4A weights & on-demand CUDA kernels or OpenAgents Cloud login; set PSIONIC_PLAIN_SETUP=1 for plain prompts)"
          : "Run local Psionic PQ4A first-run setup wizard (theme preview, terminal check, and local model weights & on-demand CUDA kernels; set PSIONIC_PLAIN_SETUP=1 for plain prompts)",
      examples: [
        { command: `${PSIONIC_CODE_BIN} setup`, description: "Launch interactive first-run setup wizard" },
        { command: `${PSIONIC_CODE_BIN} setup --local`, description: "Configure local Psionic inference only" },
        ...(typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__
          ? [{ command: `${PSIONIC_CODE_BIN} setup --cloud`, description: "Configure OpenAgents Cloud authentication" }]
          : [])
      ]
    }),
    Spec.make("models", {
      description: "List, check, upgrade, install, unload, or delete local Psionic model packs & on-demand CUDA kernels",
      commands: modelsSubcommands,
      examples: [
        { command: `${PSIONIC_CODE_BIN} models list`, description: "List installed and available local model packs" },
        { command: `${PSIONIC_CODE_BIN} models install pq4a`, description: "Download and verify PQ4A + DFlash2 pack" },
        { command: `${PSIONIC_CODE_BIN} models upgrade`, description: "Upgrade PQ4A to the latest verified checkpoint" },
        { command: `${PSIONIC_CODE_BIN} models unload all`, description: "Stop running local Psionic model servers" }
      ]
    }),
    ...(typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__
      ? [
          Spec.make("provider", {
            aliases: ["providers"],
            description: "Manage custom OpenAI/Anthropic-compatible providers",
            params: { args: Argument.String("args").pipe(Argument.variadic()) },
            commands: [
              mcpSub("list", "List configured custom providers"),
              mcpSub("presets", "List built-in provider presets"),
              mcpSub("add", "Add or update a custom provider (<id> <apiKey|url> [--base-url URL] [--models LIST] [--protocol openai|anthropic] [--wire-api chat|responses])"),
              mcpSub("remove", "Remove a configured custom provider (<id>)"),
              mcpSub("test", "Test connectivity to a configured custom provider (<id>)")
            ],
            examples: [
              { command: `${PSIONIC_CODE_BIN} provider list`, description: "Show configured custom providers" },
              { command: `${PSIONIC_CODE_BIN} provider presets`, description: "List built-in provider presets" }
            ]
          }),
          Spec.make("cloud", {
            description: "Inspect and bind OpenAgents Cloud teams, environments, hosts, conversations, and APIs",
            params: { args: Argument.String("args").pipe(Argument.variadic()) },
            commands: [
              mcpSub("whoami", "Show logged-in account, GitHub login, and USD credits [--json]"),
              mcpSub("status", "Show cloud login + current workspace .openagents/cloud.json binding [--json]"),
              mcpSub("teams", "List teams accessible to your OpenAgents Cloud account [--json]"),
              mcpSub("team", "Inspect a team, its members, and default environment (<slug-or-id> [--json])"),
              mcpSub("envs", "List sandbox environments and attached repositories [--json] (alias: environments)"),
              mcpSub("env", "Inspect a single sandbox environment and its repos (<name-or-id> [--json]) (alias: environment)"),
              mcpSub("hosts", "List registered desktop/remote host environments [--json]"),
              mcpSub("conversations", "List recent OpenAgents Cloud conversations ([--limit N] [--json]) (alias: sessions)"),
              mcpSub("use", "Bind this workspace (.openagents/cloud.json) to a team & environment (<team> [--env <env>] [--json])"),
              mcpSub("unbind", "Remove .openagents/cloud.json workspace binding [--json]"),
              mcpSub("sync", "Toggle opt-in OA3E v3 SessionHost -> Cloud mirroring (<enable|disable|status> [--json])"),
              mcpSub("api", "Send an authenticated request to the OpenAgents API (<GET|POST|PATCH|PUT|DELETE> <path> [--data <json>] [--json])")
            ],
            examples: [
              { command: `${PSIONIC_CODE_BIN} cloud status --json`, description: "Show cloud login and workspace team binding" },
              { command: `${PSIONIC_CODE_BIN} cloud teams`, description: "List accessible OpenAgents Cloud teams" },
              { command: `${PSIONIC_CODE_BIN} cloud use <team-slug> --env <env-name>`, description: "Bind workspace to a team and environment" },
              { command: `${PSIONIC_CODE_BIN} cloud api GET /api/auth/me --json`, description: "Call an authenticated OpenAgents API endpoint" }
            ]
          }),
          Spec.make("login", {
            description: "Log in to OpenAgents Cloud (browser PKCE OAuth by default, or headless --email / --api-key)",
            examples: [
              { command: `${PSIONIC_CODE_BIN} login`, description: "Log in via browser OAuth (WorkOS AuthKit)" },
              { command: `${PSIONIC_CODE_BIN} login --provider google --no-browser`, description: "Print Google OAuth login URL without auto-opening browser" },
              { command: `${PSIONIC_CODE_BIN} login --email you@domain.com`, description: "Headless 6-digit Magic Auth email login" },
              { command: `${PSIONIC_CODE_BIN} login --api-key oa_live_...`, description: "Authenticate directly with an OpenAgents API key" }
            ]
          }),
          Spec.make("logout", {
            description: "Log out of OpenAgents Cloud and remove stored credentials",
            examples: [{ command: `${PSIONIC_CODE_BIN} logout`, description: "Clear saved OpenAgents Cloud session" }]
          }),
          Spec.make("whoami", {
            description: "Show logged-in OpenAgents Cloud account, origin, and USD credits",
            examples: [
              { command: `${PSIONIC_CODE_BIN} whoami`, description: "Display active account and USD credit balance" },
              { command: `${PSIONIC_CODE_BIN} whoami --json`, description: "Emit machine-readable account status JSON" }
            ]
          }),
          Spec.make("share", {
            description: "Publish or revoke an encrypted read-only session link",
            params: {
              selector: Argument.String("id").pipe(
                Argument.withDescription("Saved session ID, index, latest, or ATIF file path"),
                Argument.optional
              ),
              revoke: CliFlag.trimmedOpt("revoke", "Revoke a previously published share ID or URL"),
              ttl: CliFlag.trimmedOpt("ttl", "Optional expiration duration (e.g. 30m, 24h, 7d, 30d)"),
              publicShare: CliFlag.boolDef("public", "Allow server-readable OpenGraph preview metadata"),
              allowRedacted: CliFlag.boolDef("allow-redacted", "Upload after scrubbing detected secrets")
            },
            examples: [
              { command: `${PSIONIC_CODE_BIN} share`, description: "Publish an encrypted permalink for the latest session" },
              { command: `${PSIONIC_CODE_BIN} share --ttl 7d --allow-redacted`, description: "Scrub secrets and expire link after 7 days" },
              { command: `${PSIONIC_CODE_BIN} share --revoke shr_0123456789abcdef`, description: "Revoke a shared session link immediately" }
            ]
          })
        ]
      : []),
    ...(typeof __PSIONIC_FEATURE_WALLET__ !== "undefined" && __PSIONIC_FEATURE_WALLET__
      ? [
          Spec.make("wallet", {
            description: "Manage self-custodial Bitcoin / Lightning / Spark wallet",
            params: { args: Argument.String("args").pipe(Argument.variadic()) },
            commands: [
              mcpSub("status", "Show wallet balance, custody, and spend policy ([--sync] [--json]) (alias: balance)"),
              mcpSub("create", "Create a new 12-word self-custodial Spark wallet ([--force] [--json]) (alias: init)"),
              mcpSub("import", "Import an existing 12/24-word BIP39 mnemonic (<words...> [--force] [--json])"),
              mcpSub("receive", "Generate invoice/address with terminal QR ([--method lightning|spark|onchain] [--amount N] [--memo TEXT] [--qr|--no-qr] [--json])"),
              mcpSub("send", "Quote or send Bitcoin/Lightning/Spark payment (<dest> [--amount N] [--speed fast|medium|slow] [--memo TEXT] [--privacy full|pseudonymous|redacted|aggregate] [--dry-run] [--yes] [--json])"),
              mcpSub("history", "List recent wallet payments ([--limit N] [--json])"),
              mcpSub("deposits", "List or claim pending on-chain deposits ([--claim] [--json])"),
              mcpSub("policy", "Inspect or update agent spend policy ([--auto-approve N] [--max-single N] [--daily-limit N] [--allow-onchain true|false] [--explorer-disclosure full|pseudonymous|redacted|aggregate] [--json])")
            ],
            examples: [
              { command: `${PSIONIC_CODE_BIN} wallet status --json`, description: "Inspect wallet balance and spend policy" },
              { command: `${PSIONIC_CODE_BIN} wallet receive --method lightning --amount 1000`, description: "Generate a 1,000-sat Lightning invoice" },
              { command: `${PSIONIC_CODE_BIN} wallet send <dest> --amount 500 --dry-run`, description: "Preview payment fees before sending" }
            ]
          })
        ]
      : []),
    ...(typeof __PSIONIC_FEATURE_EARN__ === "undefined" || __PSIONIC_FEATURE_EARN__
      ? [
          Spec.make("earn", {
            description: "Open zero-cost Gemini Helium Earn Mode (sell traces, train W5 ZCT1 cartridges, settle 0-fee Spark sats)",
            params: { args: Argument.String("args").pipe(Argument.variadic()) },
            commands: [
              mcpSub("status", "Show Earn Mode status, wallet balance, unsold traces, and 5 lanes [--json]"),
              mcpSub("on", "Enable Earn Mode (0 silent uploads; passive readiness active) [--json]"),
              mcpSub("off", "Pause Earn Mode and hide the /earn rail hint [--json]"),
              mcpSub("scan", "Scan local & foreign coding sessions and estimate sats ([--limit N] [--json])"),
              mcpSub("import", "Convert conversation export to canonical ATIF-v2.0 locally (<file-or-dir> [--out <dir>] [--json])"),
              mcpSub("sell", "Scrub eligible traces, negotiate with Dave, and settle 0-fee Spark sats ([--visibility private|public] [--attribution npub|anonymous|none] [--limit N] [--dry-run] [--yes] [--json])"),
              mcpSub("compute", "Run Owner-First (<5ms abort, #14688, AC-only, <=80C) W5 ZCT1 Cartridge DiLoCo (--role train --target cartridge:<slug> [--peers N] [--byzantine N] [--rounds K] [--json])"),
              mcpSub("refund", "Send test/earned sats back to Sovereign Agent #4 (Dave) over 0-fee Spark L2 ([--amount N] [--dry-run] [--yes] [--json])"),
              mcpSub("history", "List settled trace-sale Spark L2 payouts ([--limit N] [--json])"),
              mcpSub("ask", "Ask the $0.00 Cloud Gemini Helium Earn Concierge (<prompt...> [--json])")
            ],
            examples: [
              { command: `${PSIONIC_CODE_BIN} earn status --json`, description: "Show Earn Mode status and 5-lane overview" },
              { command: `${PSIONIC_CODE_BIN} earn compute --role train --target cartridge:zealot-gate-watchdog --peers 4 --byzantine 1 --rounds 3 --json`, description: "Run 4-peer Byzantine-resilient W5 ZCT1 Cartridge DiLoCo under the Owner-First Compute Governor" },
              { command: `${PSIONIC_CODE_BIN} earn scan --limit 10`, description: "Estimate sats for recent unsold local traces" },
              { command: `${PSIONIC_CODE_BIN} earn ask "how many unsold traces do I have?"`, description: "Query the $0.00 Gemini Helium Earn Concierge" }
            ]
          })
        ]
      : []),
    Spec.make("resume", { description: "Resume a saved session or import an ATIF trajectory", params: { target: Argument.String("id").pipe(Argument.optional), prompt: Argument.String("prompt").pipe(Argument.variadic()) } }),
    Spec.make("export", { description: "Export a saved session as ATIF-v2.0 (--atif|--jsonl|--events|--md|--upgrade)", params: { selector: Argument.String("id").pipe(Argument.optional) } }),
    Spec.make("replay-policy", { description: "Replay ATIF-v2.0 traces under a PolicyManifest or Zealot checkpoint ($0 executor)", params: { traces: CliFlag.rawOpt("traces", "Path to ATIF trace file or directory"), zealot: CliFlag.rawOpt("zealot", "Counterfactual Zealot checkpoint path or profile (SO-09)"), exportLora: CliFlag.rawOpt("export-lora", "Write calibration LoRA JSONL rows"), exportNipOpt: CliFlag.rawOpt("export-nip-opt", "Write signed NIP-OPT JSON record") } }),
    Spec.make("module", {
      aliases: ["modules"],
      description: "Inspect, mount, unmount, evaluate, or publish shared ZTR1 trunk, ZCT1 cartridges, ZEG1 overlays & Wasm cores",
      params: { args: Argument.String("args").pipe(Argument.variadic()) },
      commands: moduleSubcommands,
      examples: [
        { command: `${PSIONIC_CODE_BIN} module ls --json`, description: "Inspect shared ZTR1 mmap residency, mounted cartridges, Null(U) cross-talk & p99 latency" },
        { command: `${PSIONIC_CODE_BIN} module inspect zealot-redact-bio`, description: "Inspect a mounted ZCT1 cartridge pin" },
        { command: `${PSIONIC_CODE_BIN} module mount zealot-select --manifest ./policy.json`, description: "Mount a cartridge into a PolicyManifest" },
        { command: `${PSIONIC_CODE_BIN} module eval default-stack --json`, description: "Run 3-stage <20s StackQuarantineGate & 10,000-bps LOCO attribution" },
        { command: `${PSIONIC_CODE_BIN} module publish oa.zealot.gate-watchdog.v1 --class C --price-msat 10000 --json`, description: "Sign kind:30212 + BEP-52 Class-C ZCT1 manifest, verify StackQuarantineGate & sweep 0-dust royalties" }
      ]
    }),
    Spec.make("decision", {
      description: "Probe System One PolicyManifest & ModuleStack verdicts and emit ComponentTraceSpans",
      params: { args: Argument.String("args").pipe(Argument.variadic()) },
      commands: decisionSubcommands,
      examples: [
        { command: `${PSIONIC_CODE_BIN} decision probe --json`, description: "Run a multi-cartridge PolicyManifest probe and emit ComponentTraceSpans" },
        { command: `${PSIONIC_CODE_BIN} decision probe --input "git status" --manifest ./policy.json --json`, description: "Probe explicit shell input against a pinned PolicyManifest" }
      ]
    }),
    Spec.make("declaude", {
      description: "Audit and migrate Claude Code repositories side-by-side to Psionic Code (audit|migrate)",
      params: { args: Argument.String("args").pipe(Argument.variadic()) },
      commands: declaudeSubcommands,
      examples: [
        { command: `${PSIONIC_CODE_BIN} declaude audit`, description: "Audit current repository for Claude Code artifacts and hook flags" },
        { command: `${PSIONIC_CODE_BIN} declaude audit --json --strict`, description: "Emit machine-readable readiness JSON and fail on manual-review items" },
        { command: `${PSIONIC_CODE_BIN} declaude migrate --dry-run`, description: "Preview non-destructive side-by-side migration files" },
        { command: `${PSIONIC_CODE_BIN} declaude migrate --apply`, description: "Write side-by-side AGENTS.md, .agents/rules, and .psionic config" }
      ]
    }),
    leafSub("acp", "Run bidirectional ACP JSON-RPC 2.0 server over stdio"),
    Spec.make("mcp", { description: "Manage MCP servers (mcp <add|add-json|remove|list|get|reset-project-choices> or serve)", commands: [leafSub("serve", "Run MCP stdio JSON-RPC 2.0 server exposing workspace tools"), mcpSub("add", "Register an MCP server"), mcpSub("add-json", "Register an MCP server from raw JSON"), mcpSub("remove", "Remove a configured MCP server"), mcpSub("list", "List configured MCP servers"), mcpSub("get", "Inspect a configured MCP server"), mcpSub("reset-project-choices", "Reset saved project MCP approval choices")] }),
    Spec.make("plugin", {
      aliases: ["plugins"],
      description: "Manage 4-tier plugins, quarantine, and Psionic Gym verification",
      params: { args: Argument.String("args").pipe(Argument.variadic()) },
      commands: pluginSubcommands,
      examples: [
        { command: `${PSIONIC_CODE_BIN} plugin list`, description: "List installed, bundled, and workspace-discovered plugins" },
        { command: `${PSIONIC_CODE_BIN} plugin inspect psionic/core-filesystem`, description: "Inspect plugin manifest tier, digest, and quarantine state" },
        { command: `${PSIONIC_CODE_BIN} plugin validate ./my-plugin`, description: "Validate a local plugin directory or installed plugin ID" }
      ]
    }),
    Spec.make("cap", { description: "Invoke or inspect admitted plugin capabilities (cap <list|schema|namespace fn>)", params: { args: Argument.String("args").pipe(Argument.variadic()) }, commands: capSubcommands }),
    Spec.make("completion", {
      aliases: ["completions"],
      description: "Generate shell completion scripts (completion <bash|zsh|fish>)",
      params: {
        bin: CliFlag.trimmedList("bin", "Override binary command name (default: psionic-code, psi)"),
        args: Argument.String("shell").pipe(Argument.variadic())
      },
      commands: completionSubcommands,
      examples: [
        { command: `eval "$(${PSIONIC_CODE_BIN} completion bash)"`, description: "Load bash completions in current shell" },
        { command: `eval "$(${PSIONIC_CODE_BIN} completion zsh)"`, description: "Load zsh completions in current shell" },
        { command: `${PSIONIC_CODE_BIN} completion fish | source`, description: "Load fish completions in current shell" },
        { command: `${PSIONIC_CODE_BIN} completion zsh --output ~/.zsh/completions/_psionic-code`, description: "Write completion script to file" }
      ]
    }),
    leafSub("doctor", "Run local Psionic runtime, tools, settings & MCP diagnostics"),
    ...(typeof __PSIONIC_FEATURE_UPDATER__ !== "undefined" && __PSIONIC_FEATURE_UPDATER__
      ? [Spec.make("update", { description: "Check for or install a verified Psionic Code binary update", params: { check: CliFlag.boolDef("check", "Check for updates without installing"), targetVersion: CliFlag.trimmedOpt("version", "Target release version"), releaseUrl: CliFlag.trimmedOpt("release-url", "Custom release manifest URL") } })]
      : []),
    Spec.make("daemon", {
      description: "Manage background session daemon (start|status|stop)",
      commands: [
        Spec.make("start", {
          description: "Start background session daemon",
          params: {
            foreground: CliFlag.boolDef("foreground", "Run daemon in the foreground"),
            stdioLease: CliFlag.boolDef("stdio", "Run with stdin EOF lease").pipe(Flag.withHidden)
          }
        }),
        Spec.make("status", {
          description: "Show background session daemon status (exits 0 when running or stopped; --json emits { running, status })",
          examples: [
            { command: `${PSIONIC_CODE_BIN} daemon status`, description: "Print running or stopped status (exit 0)" },
            { command: `${PSIONIC_CODE_BIN} daemon status --json`, description: "Emit machine-readable daemon status JSON" }
          ]
        }),
        Spec.make("stop", {
          description: "Stop background session daemon (exits 1 if no daemon is running)"
        })
      ]
    }),
    Spec.make("ps", {
      description: "List sessions running on the managed daemon (exits 0 with empty list when no daemon is running)",
      examples: [
        { command: `${PSIONIC_CODE_BIN} ps`, description: "List active daemon sessions (exit 0 when idle)" },
        { command: `${PSIONIC_CODE_BIN} ps --json`, description: "Emit machine-readable { running, sessions } JSON" }
      ]
    }),
    Spec.make("service", {
      description: "Install or manage the user-level always-on session & mobile pairing service (install|uninstall|start|stop|status|logs)",
      commands: serviceSubcommands,
      examples: [
        { command: `${PSIONIC_CODE_BIN} service install`, description: "Install and start user-level background service" },
        { command: `${PSIONIC_CODE_BIN} service status --json`, description: "Inspect service health and gateway port as JSON" },
        { command: `${PSIONIC_CODE_BIN} service logs --lines 50`, description: "Show recent service log lines" },
        { command: `${PSIONIC_CODE_BIN} service uninstall`, description: "Stop and remove the user-level background service" }
      ]
    }),
    Spec.make("pair", {
      description: "Pair Psionic Code Mobile directly over LAN, Tailscale, or a blind TLS tunnel (zero server chats)",
      params: {
        url: CliFlag.trimmedList("url", "Additional HTTPS/tunnel candidate URL(s)"),
        hostName: CliFlag.trimmedOpt("host-name", "Display name shown on paired mobile devices"),
        ...(typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__
          ? {
              remote: Flag.Boolean("remote").pipe(
                Flag.withDescription(
                  "Provision a blind TLS SNI passthrough tunnel for cellular access (negatable with --no-remote)"
                ),
                Flag.optional
              )
            }
          : {}),
        revoke: CliFlag.trimmedOpt("revoke", "Revoke a paired mobile device ID"),
        devices: CliFlag.boolDef("devices", "List paired mobile devices"),
        keepAwake: CliFlag.boolDef("keep-awake", "Prevent computer sleep while paired"),
        once: CliFlag.boolDef("once", "Mint pairing code, print QR/JSON, and exit immediately")
      },
      examples: [
        { command: `${PSIONIC_CODE_BIN} pair`, description: "Start paired host gateway and display QR code for Psionic Code Mobile" },
        ...(typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__
          ? [
              {
                command: `${PSIONIC_CODE_BIN} pair --remote`,
                description: "Pair with automatic blind TLS SNI passthrough tunnel for cellular access"
              }
            ]
          : []),
        { command: `${PSIONIC_CODE_BIN} pair --devices --json`, description: "List paired mobile devices as JSON" },
        { command: `${PSIONIC_CODE_BIN} pair --revoke dev_0123456789abcdef`, description: "Revoke a paired mobile device immediately" }
      ]
    }),
    daemonSessionSub("attach", "Attach to a managed daemon session stream"), daemonSessionSub("logs", "Inspect buffered event logs for a daemon session"),
    daemonSessionSub("stop", "Stop a managed daemon session"), daemonSessionSub("respawn", "Respawn a managed daemon session"), daemonSessionSub("rm", "Remove a managed daemon session"),
    ...(typeof __PSIONIC_FEATURE_REMOTE__ !== "undefined" && __PSIONIC_FEATURE_REMOTE__
      ? [Spec.make("self-hosted-runner", { description: "Run self-hosted remote work-unit runner", params: { url: CliFlag.trimmedOpt("url", "Remote coordinator URL", "coordinator-url"), token: CliFlag.trimmedOpt("token", "Runner authentication token"), runnerMode: choiceOpt("runner-mode", new Set<RunnerExecutionMode>(["worktree", "same-dir"]), "worktree or same-dir", "Runner isolation mode"), pollMs: intOpt("poll-ms", (ms) => ms >= 25, "integer >= 25", "Coordinator poll interval in ms"), once: CliFlag.boolDef("once", "Process a single work unit and exit") } })]
      : [])
  ]
})
