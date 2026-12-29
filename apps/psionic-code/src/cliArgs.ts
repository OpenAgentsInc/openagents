/**
 * Layer 8 — Declarative `effect/cli`-backed CLI argument adapter, auto-generated
 * `--help` renderer, settings context builder, debug log helpers, and system-prompt
 * resolution for Psionic Code.
 */
import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { syncPersistenceRuntime } from "@openagentsinc/agent/syncPersistenceLayer.ts"
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as FileSystem from "effect/FileSystem"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Path from "effect/Path"
import * as Stdio from "effect/Stdio"
import * as Terminal from "effect/Terminal"
import * as CliConfig from "effect/cli/CliConfig"
import * as CliError from "effect/cli/CliError"
import * as CliOutput from "effect/cli/CliOutput"
import * as Command from "effect/cli/Command"
import * as GlobalFlag from "effect/cli/GlobalFlag"
import type * as HelpDoc from "effect/cli/HelpDoc"
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner"
import type { ExportFormat } from "./chat/atif.ts"
import type { AgentPermissionMode } from "./chat/permissions.ts"
import type {
  PreferenceThemeName,
  PreferenceTuiScreenMode,
  ReasoningEffortProfile
} from "./chat/preferences.ts"
import type { ExecutionMode } from "./chat/provider.ts"
import type { DayToDayProfileName } from "./tui/zeratulHud.ts"
import {
  Commands,
  PrintLogs,
  enrichSubcommandHelpDoc,
  normalizeCliArgv,
  splitCommaEntries,
  suggestNearMissSubcommand
} from "./cli/commands.ts"
import type { Input } from "./cli/runtime.ts"
import type { Spec } from "./cli/spec.ts"
import type { HeadlessInputFormat, HeadlessOutputFormat } from "./modes/streamJsonProtocol.ts"
import type { RunnerExecutionMode } from "./remote/runner.ts"
import { isStrictLoopbackUrl } from "./runtime/loopback.ts"
import type { ActiveCliSettingsContext, SettingSourceName } from "./runtime/settingsCascade.ts"
import { PSIONIC_CODE_BIN, PSIONIC_CODE_NAME, PSIONIC_CODE_VERSION } from "./version.ts"

const opt = <A>(v: Option.Option<A> | undefined): A | undefined =>
  v !== undefined && Option.isOption(v) ? Option.getOrUndefined(v) : undefined

// Precomputed SHA-256 digests of gated subcommands (0 forbidden string literals in v0.2).
const GATED_REMOTE_HASHES = new Set([
  "ff44dbfb2ed0caaa99a2305bc33c01cf624b989990527f9986d6f936545937b4",
  "012ca327c01e7262c66021221fe6acd46aedca059a727832eee9d6a1017d951f",
  "7581e0d493f6ab3fc525c4dce2a5f835c0399ebb3207d49e609cbccb2d902a42",
  "17f29b073143d8cd97b5bbe492bdeffec1c5fee55cc1fe2112c8b9335f8b6121"
])
const GATED_CLOUD_HASHES = new Set([
  "428821350e9691491f616b754cd8315fb86d797ab35d843479e732ef90665324",
  "00270cf63f93c307e7e9d2cc7e639fa50aca58eeb64be3266a798c9c19535219",
  "f25297859cf0a70af5c053a5464a5fa647a35ceee1d91397331903846d79ffc1",
  "5c4c1964340aca5b65393bbe9d3249cdd71be26665b3320ad694f034f2743283",
  "1e19bab29bc6432a45375515ae332f5fc9540db0100ac0b05c3ccb42923c189d",
  "56681010b753e1abe52c449d0aab291b28f1808a3a91b6baeaa726883baad4b0",
  "c3bc45ac352fe43ff8f0a1cc26d6cc29f71f536dc417906f8513ea44ed4bb161"
])
const GATED_UPDATER_HASH = "2937013f2181810606b2a799b05bda2849f3e369a20982a4138f0e0a55984ce4"

const sha256LowerToken = (token: string | undefined): string | undefined => {
  const norm = token && !token.startsWith("-") ? token.trim().toLowerCase() : ""
  return norm ? createHash("sha256").update(norm).digest("hex") : undefined
}

export const isGatedRemoteSubcommand = (token: string | undefined): boolean => {
  const d = sha256LowerToken(token)
  return d !== undefined && GATED_REMOTE_HASHES.has(d)
}

export function checkGatedSubcommandError(argv: ReadonlyArray<string>): string | undefined {
  const first = (argv[0] === "--" ? argv.slice(1) : argv)[0],
    d = sha256LowerToken(first)
  if (!d || !first) return undefined
  if (
    !(typeof __PSIONIC_FEATURE_REMOTE__ !== "undefined" && __PSIONIC_FEATURE_REMOTE__) &&
    GATED_REMOTE_HASHES.has(d)
  )
    return `${first} is not included in Psionic Code v0.2 (local Psionic build).`
  if (
    !(typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) &&
    GATED_CLOUD_HASHES.has(d)
  )
    return `${first} is not included in Psionic Code v0.2 (local Psionic build).`
  if (
    !(typeof __PSIONIC_FEATURE_UPDATER__ !== "undefined" && __PSIONIC_FEATURE_UPDATER__) &&
    d === GATED_UPDATER_HASH
  )
    return `${first} is not included in Psionic Code v0.2 (local Psionic build). Upgrade via npm: npm i -g psionic-code`
  return undefined
}

const matchesDebugPattern = (cat: string, pat: string): boolean =>
  pat === "*" || pat === "all" || pat === "true" || pat === "1"
    ? true
    : pat.includes("*")
      ? new RegExp(`^${pat.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*")}$`).test(cat)
      : cat === pat

export function matchesCliDebugFilter(category: string, filterSpec: string): boolean {
  const cat = category.trim().toLowerCase()
  const tokens = filterSpec
    .split(",")
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean)
  if (!cat || tokens.length === 0) return false
  const inc = tokens.filter((t) => !t.startsWith("!"))
  const exc = tokens
    .filter((t) => t.startsWith("!"))
    .map((t) => t.slice(1).trim())
    .filter(Boolean)
  return (
    !exc.some((p) => matchesDebugPattern(cat, p)) &&
    (inc.length === 0 || inc.some((p) => matchesDebugPattern(cat, p)))
  )
}

export interface WriteCliDebugLogOptions {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly headless?: boolean | undefined
  readonly writeStderr?: ((chunk: string) => void) | undefined
}

export function writeCliDebugLog(
  category: string,
  message: string,
  options?: WriteCliDebugLogOptions
): void {
  const env = options?.env ?? process.env,
    rawFilter = env["PSIONIC_DEBUG"]?.trim(),
    debugFile = env["PSIONIC_DEBUG_FILE"]?.trim()
  if (
    rawFilter === "0" ||
    rawFilter?.toLowerCase() === "false" ||
    rawFilter?.toLowerCase() === "off" ||
    (!rawFilter && !debugFile) ||
    !matchesCliDebugFilter(category, rawFilter || "*")
  )
    return
  const line = `[${new Date().toISOString()}] [debug:${category}] ${message}\n`
  if (debugFile) {
    try {
      const f = path.resolve(debugFile)
      fs.mkdirSync(path.dirname(f), { recursive: true })
      fs.appendFileSync(f, line, "utf8")
    } catch {
      /* best-effort */
    }
  }
  if (
    env["PSIONIC_DEBUG_TO_STDERR"] === "1" ||
    options?.headless === true ||
    env["PSIONIC_HEADLESS_DEBUG"] === "1"
  )
    (options?.writeStderr ?? ((c: string) => process.stderr.write(c)))(line)
}

export interface CliResult {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}
export interface ParseCliArgsOptions {
  readonly stdinIsPiped?: boolean | undefined
  /** True when the caller explicitly passed `--` to separate flags from positional prompt text. */
  readonly explicitDoubleDash?: boolean | undefined
}
export type CliMode =
  | "version"
  | "help"
  | "print"
  | "tui"
  | "serve"
  | "acp"
  | "mcp-serve"
  | "mcp-cli"
  | "plugin"
  | "cap"
  | "completion"
  | "doctor"
  | "login"
  | "logout"
  | "whoami"
  | "cloud"
  | "share"
  | "wallet"
  | "earn"
  | "export"
  | "setup"
  | "models"
  | "module"
  | "decision"
  | "declaude"
  | "provider"
  | "replay-policy"
  | "update"
  | "daemon"
  | "service"
  | "pair"
  | "ps"
  | "attach"
  | "logs"
  | "stop"
  | "respawn"
  | "rm"
  | "self-hosted-runner"
  | "error"

export interface ParsedCliArgs {
  readonly mode: CliMode
  readonly executionMode: ExecutionMode
  readonly explicitMode: boolean
  readonly bare?: boolean | undefined
  readonly updateCheckOnly?: boolean | undefined
  readonly updateVersion?: string | undefined
  readonly updateReleaseUrl?: string | undefined
  readonly serve?: boolean | undefined
  readonly noWeb?: boolean | undefined
  readonly allowHosts?: ReadonlyArray<string> | undefined
  readonly serverMode?: boolean | undefined
  readonly serverUrl?: string | undefined
  readonly standalone?: boolean | undefined
  readonly daemonSubcommand?: "start" | "status" | "stop" | undefined
  readonly daemonForeground?: boolean | undefined
  readonly daemonStdioLease?: boolean | undefined
  readonly serviceSubcommand?: "install" | "uninstall" | "start" | "stop" | "status" | "logs" | undefined
  readonly serviceForeground?: boolean | undefined
  readonly serviceLines?: number | undefined
  readonly daemonSessionId?: string | undefined
  readonly daemonDir?: string | undefined
  readonly daemonPort?: number | undefined
  readonly pairExtraUrls?: ReadonlyArray<string> | undefined
  readonly pairHostName?: string | undefined
  readonly pairRemote?: boolean | undefined
  readonly pairRevokeDeviceId?: string | undefined
  readonly pairListDevices?: boolean | undefined
  readonly pairKeepAwake?: boolean | undefined
  readonly pairOnce?: boolean | undefined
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
  readonly cloudArgs?: ReadonlyArray<string> | undefined
  readonly walletArgs?: ReadonlyArray<string> | undefined
  readonly earnArgs?: ReadonlyArray<string> | undefined
  readonly mcpCliArgs?: ReadonlyArray<string> | undefined
  readonly pluginCliArgs?: ReadonlyArray<string> | undefined
  readonly moduleArgs?: ReadonlyArray<string> | undefined
  readonly decisionArgs?: ReadonlyArray<string> | undefined
  readonly declaudeArgs?: ReadonlyArray<string> | undefined
  readonly capCliArgs?: ReadonlyArray<string> | undefined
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
  readonly profile?: DayToDayProfileName | undefined
  readonly analysis?: boolean | undefined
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
  readonly exportUpgrade?: string | undefined
  readonly shareSelector?: string | undefined
  readonly shareRevoke?: string | undefined
  readonly shareTtl?: string | undefined
  readonly sharePublic?: boolean | undefined
  readonly shareAllowRedacted?: boolean | undefined
  readonly themeName?: PreferenceThemeName | undefined
  readonly tuiScreenMode?: PreferenceTuiScreenMode | undefined
  readonly goal?: string | undefined
  readonly goalBudget?: number | undefined
  readonly rsi?: string | undefined
  readonly rsiBench?: string | undefined
  readonly rsiCapUsdMicros?: number | undefined
  readonly rsiCloud?: boolean | undefined
  readonly maxRounds?: number | undefined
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
  readonly worktreeCleanup?: boolean | undefined
  readonly tmux?: true | "classic" | undefined
  readonly verbose?: boolean | undefined
  readonly debug?: string | true | undefined
  readonly debugToStderr?: boolean | undefined
  readonly debugFile?: string | undefined
  readonly trustWorkspace?: boolean | undefined
  readonly experimentalMistral5Nano?: boolean | undefined
  readonly replayTracesPath?: string | undefined
  readonly replayZealotSpec?: string | undefined
  readonly exportLoraPath?: string | undefined
  readonly exportNipOptPath?: string | undefined
  readonly email?: string | undefined
  readonly oauthProvider?: string | undefined
  readonly apiKey?: string | undefined
  readonly noBrowser: boolean
  readonly json: boolean
  readonly perfBench?: boolean | undefined
  readonly perfBenchOut?: string | undefined
  readonly error?: string | undefined
}

export interface ExtractedPerfBenchArgs {
  readonly strippedArgv: ReadonlyArray<string>
  readonly perfBench: boolean
  readonly perfBenchOut?: string | undefined
}

export function extractPerfBenchArgs(argv: ReadonlyArray<string>): ExtractedPerfBenchArgs {
  let perfBench = false
  let perfBenchOut: string | undefined
  const out: Array<string> = []
  let seenDoubleDash = false
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!
    if (!seenDoubleDash && arg === "--") {
      seenDoubleDash = true
      out.push(arg)
      continue
    }
    if (!seenDoubleDash) {
      if (arg === "--perf-bench") {
        perfBench = true
        continue
      }
      if (arg === "--perf-bench-out" && i + 1 < argv.length) {
        perfBench = true
        perfBenchOut = argv[i + 1]
        i += 1
        continue
      }
      if (arg.startsWith("--perf-bench-out=")) {
        perfBench = true
        perfBenchOut = arg.slice("--perf-bench-out=".length)
        continue
      }
    }
    out.push(arg)
  }
  return {
    strippedArgv: perfBench ? out : argv,
    perfBench,
    ...(perfBenchOut !== undefined ? { perfBenchOut } : {})
  }
}

export const formatVersion = (): string => `${PSIONIC_CODE_VERSION} (${PSIONIC_CODE_NAME})`
export type SharedConfigInput = Omit<Input<typeof Commands>, "prompt">

export function extractSharedCliArgs(shared: SharedConfigInput): Omit<ParsedCliArgs, "mode"> {
  const explicitModeOption = opt(shared.mode),
    cloudFlag = Boolean(shared.cloud)
  const executionMode: ExecutionMode =
    explicitModeOption ??
    (cloudFlag
      ? "cloud"
      : shared.local
        ? "local"
        : typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__
          ? "auto"
          : "local")
  const rawServer = opt(shared.server),
    serverUrl = typeof rawServer === "string" ? rawServer.trim() : undefined
  const hasServer = rawServer !== undefined,
    hasStandalone = Option.isSome(shared.standalone)
  const dangerSkip = opt(shared.dangerouslySkipPermissions),
    continueSession = opt(shared.continueSession),
    rawResume = opt(shared.resume)
  const goal = opt(shared.goal),
    rsi = opt(shared.rsi),
    agentsEntry = opt(shared.agents)
  const debugFile = opt(shared.debugFile),
    debugToStderr = opt(shared.debugToStderr),
    rawDebug = opt(shared.debug)
  const nonEmptyComma = (arr: ReadonlyArray<string>) =>
    arr.length > 0 ? splitCommaEntries(arr) : undefined

  return {
    executionMode,
    explicitMode: explicitModeOption !== undefined || cloudFlag || shared.local,
    bare: opt(shared.bare),
    serve: opt(shared.serve),
    noWeb: opt(shared.noWeb),
    allowHosts: nonEmptyComma(shared.allowHost),
    serverMode: hasServer ? true : hasStandalone ? false : undefined,
    serverUrl,
    standalone: hasStandalone ? true : hasServer ? false : undefined,
    daemonDir: opt(shared.daemonDir),
    daemonPort: opt(shared.port) ?? opt(shared.daemonPort),
    sinceSeq: opt(shared.sinceSeq),
    logsLimit: opt(shared.limit),
    model: opt(shared.model),
    fallbackModel: opt(shared.fallbackModel),
    subagentModel: opt(shared.subagentModel),
    baseUrl: opt(shared.baseUrl),
    systemPrompt: opt(shared.systemPrompt),
    appendSystemPrompt:
      shared.appendSystemPrompt.length > 0 ? shared.appendSystemPrompt.join("\n\n") : undefined,
    systemPromptFile: opt(shared.systemPromptFile),
    appendSystemPromptFile: opt(shared.appendSystemPromptFile),
    reasoningEffort: opt(shared.effort),
    profile: opt(shared.profile),
    analysis: opt(shared.analysis),
    subagentEffort: opt(shared.subagentEffort),
    permissionMode: dangerSkip ? "bypassPermissions" : opt(shared.permissionMode),
    dangerouslySkipPermissions: dangerSkip,
    allowDangerouslySkipPermissions: opt(shared.allowDangerouslySkipPermissions),
    permissionPromptTool: opt(shared.permissionPromptTool),
    allowedTools: nonEmptyComma(shared.allowedTools),
    disallowedTools: nonEmptyComma(shared.disallowedTools),
    tools: nonEmptyComma(shared.tools),
    cwd: opt(shared.cwd),
    outputFormat: opt(shared.outputFormat),
    inputFormat: opt(shared.inputFormat),
    includePartialMessages: opt(shared.includePartialMessages),
    includeHookEvents: opt(shared.includeHookEvents),
    jsonSchema: opt(shared.jsonSchema),
    maxTurns: opt(shared.maxTurns),
    maxBudgetUsd: opt(shared.maxBudgetUsd),
    continueSession,
    resume:
      rawResume !== undefined
        ? rawResume === true
          ? "latest"
          : rawResume.trim() || "latest"
        : continueSession
          ? "latest"
          : undefined,
    forkSession: opt(shared.forkSession),
    sessionId: opt(shared.sessionId),
    sessionName: opt(shared.sessionName),
    noSessionPersistence: opt(shared.noSessionPersistence),
    exportOutput: opt(shared.output),
    exportFormat:
      opt(shared.format) ??
      (shared.events
        ? "events"
        : shared.atifV1
          ? "atif-v1"
          : shared.jsonl
            ? "jsonl"
            : shared.md
              ? "markdown"
              : shared.atif
                ? "atif"
                : undefined),
    exportRedact: shared.noRedact ? false : undefined,
    exportForce: shared.force ? true : undefined,
    exportUpgrade: opt(shared.upgradeAtif),
    themeName: opt(shared.theme),
    tuiScreenMode: shared.classic ? "classic" : shared.fullscreen ? "fullscreen" : undefined,
    goal,
    goalBudget: opt(shared.goalBudget),
    rsi,
    rsiBench: opt(shared.rsiBench),
    rsiCapUsdMicros: opt(shared.rsiCap),
    rsiCloud: opt(shared.rsiCloud),
    maxRounds: opt(shared.maxRounds),
    maxContinuations: opt(shared.maxContinuations),
    persistent: goal !== undefined || rsi !== undefined ? true : opt(shared.persistent),
    coordinator: opt(shared.coordinator),
    policyPath: opt(shared.policy),
    mcpServers: nonEmptyComma(shared.mcp),
    mcpConfigs: shared.mcpConfig.length > 0 ? [...shared.mcpConfig] : undefined,
    strictMcpConfig: opt(shared.strictMcpConfig),
    addDirs: nonEmptyComma(shared.addDir),
    agentsJson: agentsEntry?.raw,
    agents: agentsEntry?.parsed,
    agent: opt(shared.agent),
    settingsArgs: shared.settings.length > 0 ? [...shared.settings] : undefined,
    settingSources: opt(shared.settingSources),
    worktree: opt(shared.worktree),
    worktreeCleanup: opt(shared.worktreeCleanup),
    tmux: opt(shared.tmux),
    verbose: opt(shared.verbose),
    debug: rawDebug !== undefined ? rawDebug : debugFile || debugToStderr ? true : undefined,
    debugToStderr,
    debugFile,
    trustWorkspace: opt(shared.trustWorkspace),
    experimentalMistral5Nano: opt(shared.experimentalMistral5Nano),
    email: opt(shared.email),
    oauthProvider: opt(shared.oauthProvider),
    apiKey: opt(shared.apiKey),
    noBrowser: Boolean(shared.noBrowser),
    json: shared.json
  }
}

export interface CapturedInvocation {
  readonly path: ReadonlyArray<string>
  readonly input: Record<string, unknown>
  readonly shared: SharedConfigInput
}

export function resolveCapturedInvocation(
  captured: CapturedInvocation,
  options: ParseCliArgsOptions = {}
): ParsedCliArgs {
  const base = extractSharedCliArgs(captured.shared)
  const [sub, subChild] = [captured.path[1], captured.path[2]]
  const input = captured.input
  const fail = (error: string): ParsedCliArgs => ({ ...base, mode: "error", error })
  if (base.serverMode && base.standalone)
    return fail("--server and --standalone cannot be combined")
  if (base.serve && base.serverMode) return fail("--serve and --server cannot be combined")
  if (base.serverUrl !== undefined && !isStrictLoopbackUrl(base.serverUrl))
    return fail(`Blocked non-loopback --server URL '${base.serverUrl}'.`)
  for (const h of base.allowHosts ?? []) {
    if (h.includes("*") || /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(h) || /[\s@/?#\\]/.test(h)) {
      return fail(`Invalid --allow-host '${h}': expected explicit hostname or host:port.`)
    }
  }

  if (!sub && base.serve) {
    if (captured.shared.print) return fail("--serve and -p/--print cannot be combined")
    return { ...base, mode: "serve" }
  }

  if (!sub || sub === "resume") {
    const resumeTarget =
      sub === "resume" ? (opt(input["target"] as Option.Option<string>) ?? "latest") : base.resume
    const rawWords = (input["prompt"] as ReadonlyArray<string> | undefined) ?? []
    const joinedPrompt = rawWords.length > 0 ? rawWords.join(" ") : undefined
    const printRequested =
      captured.shared.print ||
      base.inputFormat === "stream-json" ||
      (base.json && (base.goal !== undefined || base.rsi !== undefined))
    if (
      !sub &&
      !captured.shared.print &&
      !options.explicitDoubleDash &&
      rawWords.length === 1
    ) {
      const soleToken = rawWords[0]!
      const suggested = suggestNearMissSubcommand(soleToken)
      if (suggested) {
        return fail(
          `Unknown command "${soleToken}". Did you mean "${suggested}"?\n` +
            `Run '${PSIONIC_CODE_BIN} ${suggested} --help' for usage, or '${PSIONIC_CODE_BIN} -p "${soleToken}"' to send it as a prompt.`
        )
      }
    }
    if (!printRequested) return { ...base, mode: "tui", resume: resumeTarget, prompt: joinedPrompt }
    const effectivePrompt = joinedPrompt?.trim() ? joinedPrompt : (base.goal ?? base.rsi)
    if (!effectivePrompt?.trim() && !options.stdinIsPiped && base.inputFormat !== "stream-json")
      return fail('Missing prompt text for -p/--print. Example: psionic-code -p "hello"')
    return { ...base, mode: "print", resume: resumeTarget, prompt: effectivePrompt }
  }
  if (
    typeof __PSIONIC_FEATURE_REMOTE__ !== "undefined" &&
    __PSIONIC_FEATURE_REMOTE__ &&
    sub === "self-hosted-runner"
  ) {
    return {
      ...base,
      mode: "self-hosted-runner",
      runnerCoordinatorUrl: opt(input["url"] as Option.Option<string>),
      runnerAuthToken: opt(input["token"] as Option.Option<string>),
      runnerMode: opt(input["runnerMode"] as Option.Option<RunnerExecutionMode>),
      runnerPollIntervalMs: opt(input["pollMs"] as Option.Option<number>),
      runnerOnce: Boolean(input["once"]) || undefined
    }
  }
  if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) {
    if (sub === "provider" || sub === "providers") {
      const rawArgs = (input["args"] as ReadonlyArray<string> | undefined) ?? []
      return {
        ...base,
        mode: "provider",
        providerArgs: subChild ? [subChild, ...rawArgs] : [...rawArgs]
      }
    }
    if (sub === "cloud") {
      const rawArgs = (input["args"] as ReadonlyArray<string> | undefined) ?? []
      return {
        ...base,
        mode: "cloud",
        cloudArgs: subChild ? [subChild, ...rawArgs] : [...rawArgs]
      }
    }
    if (sub === "login" || sub === "logout" || sub === "whoami") return { ...base, mode: sub }
    if (sub === "share") {
      return {
        ...base,
        mode: "share",
        shareSelector: opt(input["selector"] as Option.Option<string>),
        shareRevoke: opt(input["revoke"] as Option.Option<string>),
        shareTtl: opt(input["ttl"] as Option.Option<string>),
        sharePublic: Boolean(input["publicShare"]) || undefined,
        shareAllowRedacted: Boolean(input["allowRedacted"]) || undefined
      }
    }
  }
  if (
    typeof __PSIONIC_FEATURE_WALLET__ !== "undefined" &&
    __PSIONIC_FEATURE_WALLET__ &&
    sub === "wallet"
  ) {
    const rawArgs = (input["args"] as ReadonlyArray<string> | undefined) ?? []
    return {
      ...base,
      mode: "wallet",
      walletArgs: subChild ? [subChild, ...rawArgs] : [...rawArgs]
    }
  }
  if (
    (typeof __PSIONIC_FEATURE_EARN__ === "undefined" || __PSIONIC_FEATURE_EARN__) &&
    sub === "earn"
  ) {
    const rawArgs = (input["args"] as ReadonlyArray<string> | undefined) ?? []
    const earnArgs = subChild ? [subChild, ...rawArgs] : [...rawArgs]
    return {
      ...base,
      mode: "earn",
      earnArgs,
      json: base.json || earnArgs.includes("--json")
    }
  }
  if (
    typeof __PSIONIC_FEATURE_UPDATER__ !== "undefined" &&
    __PSIONIC_FEATURE_UPDATER__ &&
    sub === "update"
  ) {
    return {
      ...base,
      mode: "update",
      updateCheckOnly: Boolean(input["check"]) || undefined,
      updateVersion: opt(input["targetVersion"] as Option.Option<string>),
      updateReleaseUrl: opt(input["releaseUrl"] as Option.Option<string>)
    }
  }
  if (sub === "setup" || sub === "acp" || sub === "doctor" || sub === "ps")
    return { ...base, mode: sub }
  if (sub === "models")
    return {
      ...base,
      mode: "models",
      modelsSubcommand: subChild ?? opt(input["subcommand"] as Option.Option<string>),
      modelsPackId: opt(input["packId"] as Option.Option<string>)
    }
  if (sub === "export")
    return {
      ...base,
      mode: "export",
      exportSelector: opt(input["selector"] as Option.Option<string>),
      exportRedact: base.exportRedact ?? true,
      exportForce: base.exportForce ?? false
    }
  if (sub === "replay-policy")
    return {
      ...base,
      mode: "replay-policy",
      replayTracesPath: opt(input["traces"] as Option.Option<string>),
      replayZealotSpec: opt(input["zealot"] as Option.Option<string>),
      exportLoraPath: opt(input["exportLora"] as Option.Option<string>),
      exportNipOptPath: opt(input["exportNipOpt"] as Option.Option<string>)
    }
  if (sub === "mcp")
    return subChild === "serve"
      ? { ...base, mode: "mcp-serve" }
      : {
          ...base,
          mode: "mcp-cli",
          mcpCliArgs: subChild
            ? [subChild, ...((input["args"] as ReadonlyArray<string> | undefined) ?? [])]
            : ["--help"]
        }
  if (sub === "plugin" || sub === "plugins") {
    const rawArgs = (input["args"] as ReadonlyArray<string> | undefined) ?? []
    return {
      ...base,
      mode: "plugin",
      pluginCliArgs: subChild
        ? [subChild, ...rawArgs]
        : rawArgs.length > 0
          ? [...rawArgs]
          : ["--help"]
    }
  }
  if (sub === "cap") {
    const rawArgs = (input["args"] as ReadonlyArray<string> | undefined) ?? []
    return {
      ...base,
      mode: "cap",
      capCliArgs: subChild ? [subChild, ...rawArgs] : rawArgs.length > 0 ? [...rawArgs] : ["--help"]
    }
  }
  if (sub === "module" || sub === "modules") {
    const rawArgs = (input["args"] as ReadonlyArray<string> | undefined) ?? []
    const moduleArgs = subChild ? [subChild, ...rawArgs] : rawArgs.length > 0 ? [...rawArgs] : ["ls"]
    return {
      ...base,
      mode: "module",
      moduleArgs,
      json: base.json || moduleArgs.includes("--json")
    }
  }
  if (sub === "decision") {
    const rawArgs = (input["args"] as ReadonlyArray<string> | undefined) ?? []
    const decisionArgs = subChild
      ? [subChild, ...rawArgs]
      : rawArgs.length > 0
        ? [...rawArgs]
        : ["probe"]
    return {
      ...base,
      mode: "decision",
      decisionArgs,
      json: base.json || decisionArgs.includes("--json")
    }
  }
  if (sub === "declaude") {
    const rawArgs = (input["args"] as ReadonlyArray<string> | undefined) ?? []
    const declaudeArgs = subChild
      ? [subChild, ...rawArgs]
      : rawArgs.length > 0
        ? [...rawArgs]
        : ["audit"]
    return {
      ...base,
      mode: "declaude",
      declaudeArgs,
      json: base.json || declaudeArgs.includes("--json")
    }
  }
  if (sub === "completion" || sub === "completions") {
    const rawArgs = (input["args"] as ReadonlyArray<string> | undefined) ?? []
    return {
      ...base,
      mode: "completion",
      completionArgs: subChild ? [subChild, ...rawArgs] : [...rawArgs]
    }
  }
  if (sub === "daemon")
    return {
      ...base,
      mode: "daemon",
      daemonSubcommand: (subChild as "start" | "status" | "stop" | undefined) ?? "status",
      daemonForeground: Boolean(input["foreground"]) || undefined,
      daemonStdioLease: Boolean(input["stdioLease"]) || undefined
    }
  if (sub === "service")
    return {
      ...base,
      mode: "service",
      serviceSubcommand:
        (subChild as "install" | "uninstall" | "start" | "stop" | "status" | "logs" | undefined) ??
        "status",
      serviceForeground: Boolean(input["foreground"]) || undefined,
      serviceLines: opt(input["lines"] as Option.Option<number>) ?? base.logsLimit
    }
  if (sub === "pair")
    return {
      ...base,
      mode: "pair",
      pairExtraUrls: splitCommaEntries((input["url"] as ReadonlyArray<string> | undefined) ?? []),
      pairHostName: opt(input["hostName"] as Option.Option<string>) ?? base.sessionName,
      pairRemote:
        typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__
          ? opt(input["remote"] as Option.Option<boolean>)
          : undefined,
      pairRevokeDeviceId: opt(input["revoke"] as Option.Option<string>),
      pairListDevices: Boolean(input["devices"]) || undefined,
      pairKeepAwake: Boolean(input["keepAwake"]) || undefined,
      pairOnce: Boolean(input["once"]) || undefined
    }
  if (sub === "attach" || sub === "logs" || sub === "stop" || sub === "respawn" || sub === "rm")
    return { ...base, mode: sub, daemonSessionId: input["sessionId"] as string | undefined }
  return fail(`Unknown command: ${sub}`)
}

const unusedDie = () => Effect.die(new Error("unused"))
const SyncCliBaseLayer = Layer.mergeAll(
  FileSystem.layerNoop({}),
  Path.layer,
  Stdio.layerTest({}),
  Layer.succeed(
    Terminal.Terminal,
    Terminal.make({
      columns: Effect.succeed(100),
      rows: Effect.succeed(24),
      size: unusedDie(),
      readInput: unusedDie(),
      readLine: unusedDie(),
      display: () => Effect.void
    })
  ),
  Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, ChildProcessSpawner.make(unusedDie)),
  CliConfig.layer({ builtIns: [GlobalFlag.Help, GlobalFlag.Version] })
)
const plainHelpFormatter = CliOutput.defaultFormatter({
  colors: false,
  inheritedFlags: "summary",
  globalFlags: "summary"
})

function buildCaptureTree(
  node: Spec.Any,
  prefix: ReadonlyArray<string>,
  onCapture: (c: CapturedInvocation) => void
): Command.Command.Any {
  const cmdPath = [...prefix, node.name]
  const children = Object.values(node.commands)
  const withCapture =
    prefix.length === 0 ||
    node.name === "models" ||
    node.name === "provider" ||
    node.name === "cloud" ||
    node.name === "wallet" ||
    node.name === "earn" ||
    node.name === "completion" ||
    node.name === "mcp" ||
    node.name === "plugin" ||
    node.name === "module" ||
    node.name === "decision" ||
    node.name === "declaude" ||
    node.name === "service" ||
    node.name === "cap" ||
    children.length === 0
      ? node.spec.pipe(
          Command.withHandler((input) =>
            Effect.gen(function* () {
              onCapture({
                path: cmdPath,
                input: input as Record<string, unknown>,
                shared: prefix.length === 0 ? (input as SharedConfigInput) : yield* Commands.spec
              })
            })
          )
        )
      : node.spec
  if (children.length === 0) return withCapture as Command.Command.Any
  return withCapture.pipe(
    Command.withSubcommands([
      ...children.map((child) => buildCaptureTree(child, cmdPath, onCapture)),
      ...children.flatMap((child) =>
        child.aliases.map((alias) =>
          buildCaptureTree({ ...alias, name: child.name }, cmdPath, onCapture)
        )
      )
    ])
  ) as Command.Command.Any
}

export function getCommandHelpDoc(
  commandPath: ReadonlyArray<string> = []
): HelpDoc.HelpDoc | undefined {
  let doc: HelpDoc.HelpDoc | undefined
  const tree = buildCaptureTree(Commands, [], () => {}).pipe(Command.withGlobalFlags([PrintLogs]))
  syncPersistenceRuntime.runSyncExit(
    Command.runWith(tree, { version: PSIONIC_CODE_VERSION, renderErrors: false })([
      ...commandPath,
      "--help"
    ]).pipe(
      Effect.provide(
        Layer.merge(
          CliOutput.layerPresenter({
            present: (ev) =>
              Effect.sync(() => {
                if (ev._tag === "Help") doc = enrichSubcommandHelpDoc(ev.helpDoc)
              })
          }),
          SyncCliBaseLayer
        )
      )
    ) as Effect.Effect<void, unknown, never>
  )
  return doc
}

export function formatSubcommandHelp(commandPath: ReadonlyArray<string>): string {
  const doc = getCommandHelpDoc(commandPath)
  return doc ? plainHelpFormatter.formatHelpDoc(doc) : ""
}

let cachedHelpText: string | undefined
export function formatHelp(): string {
  if (cachedHelpText !== undefined) return cachedHelpText
  const doc = getCommandHelpDoc([])
  return (cachedHelpText = doc ? plainHelpFormatter.formatHelpDoc(doc) : "")
}

export function parseCliArgs(
  rawArgv: ReadonlyArray<string>,
  options: ParseCliArgsOptions = {}
): ParsedCliArgs {
  const { strippedArgv: argv, perfBench, perfBenchOut } = extractPerfBenchArgs(rawArgv)
  const attachPerfBench = (res: ParsedCliArgs): ParsedCliArgs =>
    perfBench
      ? {
          ...res,
          perfBench: true,
          ...(perfBenchOut !== undefined ? { perfBenchOut } : {})
        }
      : res
  const defaultExecutionMode: ExecutionMode =
    typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__ ? "auto" : "local"
  const simple = (mode: CliMode, error?: string): ParsedCliArgs =>
    attachPerfBench({
      mode,
      executionMode: defaultExecutionMode,
      explicitMode: false,
      noBrowser: false,
      json: false,
      ...(error ? { error } : {})
    })
  const gatedError = checkGatedSubcommandError(argv)
  if (gatedError) return simple("error", gatedError)

  let captured: CapturedInvocation | undefined
  let action: "help" | "version" | undefined
  let errors: ReadonlyArray<CliError.CliError> | undefined
  const tree = buildCaptureTree(Commands, [], (item) => {
    captured = item
  }).pipe(Command.withGlobalFlags([PrintLogs]))
  const exit = syncPersistenceRuntime.runSyncExit(
    Command.runWith(tree, { version: PSIONIC_CODE_VERSION, renderErrors: true })(
      normalizeCliArgv(argv)
    ).pipe(
      Effect.provide(
        Layer.merge(
          CliOutput.layerPresenter({
            present: (ev) =>
              Effect.sync(() => {
                if (ev._tag === "Help") action = "help"
                else if (ev._tag === "Version") action = "version"
                else if (ev._tag === "InvalidInvocation") errors = ev.errors
              })
          }),
          SyncCliBaseLayer
        )
      )
    ) as Effect.Effect<void, unknown, never>
  )

  if (action === "version") return simple("version")
  if (action === "help" && (!errors || errors.length === 0)) return simple("help")
  if (errors && errors.length > 0) return simple("error", errors.map((e) => e.message).join("; "))
  if (Exit.isFailure(exit)) {
    const sq = Cause.squash(exit.cause)
    if (CliError.isCliError(sq))
      return simple(
        "error",
        (sq._tag === "ShowHelp" ? sq.errors.map((e) => e.message).join("; ") : sq.message) ||
          "Missing or invalid CLI arguments"
      )
    return simple("error", sq instanceof Error ? sq.message : String(sq))
  }
  const strippedArgv = argv[0] === "--" ? argv.slice(1) : argv
  const effectiveOptions: ParseCliArgsOptions = {
    ...options,
    explicitDoubleDash: options.explicitDoubleDash ?? strippedArgv.includes("--")
  }
  return captured
    ? attachPerfBench(resolveCapturedInvocation(captured, effectiveOptions))
    : simple("error", "No command selected")
}

export function buildCliSettingsContext(
  parsed: ParsedCliArgs,
  options: {
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly resolvedAppendSystemPrompt?: string | undefined
  } = {}
): ActiveCliSettingsContext {
  const rawConfigDir = (options.env ?? process.env)["PSIONIC_CONFIG_DIR"]?.trim()
  const cliFlags: Record<string, unknown> = {}
  const pairs: ReadonlyArray<readonly [string, unknown]> = [
    ["permissionMode", parsed.permissionMode],
    ["model", parsed.model],
    ["fallbackModel", parsed.fallbackModel],
    ["subagentModel", parsed.subagentModel],
    ["subagentEffort", parsed.subagentEffort],
    ["baseUrl", parsed.baseUrl],
    ["reasoningEffort", parsed.reasoningEffort],
    ["theme", parsed.themeName],
    ["allowedTools", parsed.allowedTools ? [...parsed.allowedTools] : undefined],
    ["disallowedTools", parsed.disallowedTools ? [...parsed.disallowedTools] : undefined],
    ["tools", parsed.tools ? [...parsed.tools] : undefined],
    ["allowDangerouslySkipPermissions", parsed.allowDangerouslySkipPermissions],
    ["permissionPromptTool", parsed.permissionPromptTool],
    ["appendSystemPrompt", options.resolvedAppendSystemPrompt ?? parsed.appendSystemPrompt],
    ["additionalDirectories", parsed.addDirs ? [...parsed.addDirs] : undefined],
    ["agent", parsed.agent],
    ["agents", parsed.agents],
    ["verbose", parsed.verbose],
    ["verboseTranscript", parsed.verbose === true ? true : undefined],
    ["debug", parsed.debug],
    ["debugFile", parsed.debugFile],
    [
      "maxToolRounds",
      parsed.maxRounds === Number.POSITIVE_INFINITY ? "infinite" : parsed.maxRounds
    ],
    [
      "maxUnsteeredRounds",
      parsed.maxRounds === Number.POSITIVE_INFINITY ? "infinite" : parsed.maxRounds
    ],
    [
      "maxContinuations",
      parsed.maxContinuations === Number.POSITIVE_INFINITY ? "infinite" : parsed.maxContinuations
    ]
  ]
  for (const [k, v] of pairs) if (v !== undefined) cliFlags[k] = v
  return {
    ...(Object.keys(cliFlags).length > 0 ? { cliFlags } : {}),
    ...(parsed.settingsArgs?.length ? { extraSettings: [...parsed.settingsArgs] } : {}),
    ...(parsed.settingSources !== undefined ? { settingSources: [...parsed.settingSources] } : {}),
    ...(parsed.bare !== undefined ? { bare: parsed.bare } : {}),
    ...(rawConfigDir ? { configDir: rawConfigDir } : {}),
    ...(parsed.mcpConfigs?.length ? { mcpConfigs: [...parsed.mcpConfigs] } : {}),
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
  const readPrompt = (
    flagName: string,
    filePath: string
  ):
    | { readonly ok: true; readonly text: string }
    | { readonly ok: false; readonly error: string } => {
    const resolved = path.isAbsolute(filePath) ? filePath : path.resolve(cwd, filePath)
    if (!fs.existsSync(resolved))
      return { ok: false, error: `${flagName} not found: '${resolved}'.` }
    try {
      return { ok: true, text: fs.readFileSync(resolved, "utf8") }
    } catch (err) {
      return {
        ok: false,
        error: `Failed to read ${flagName} '${resolved}': ${err instanceof Error ? err.message : String(err)}`
      }
    }
  }
  let replacement = parsed.systemPrompt,
    appended = parsed.appendSystemPrompt
  if (parsed.systemPromptFile) {
    const r = readPrompt("--system-prompt-file", parsed.systemPromptFile)
    if (!r.ok) return r
    replacement = r.text
  }
  if (parsed.appendSystemPromptFile) {
    const r = readPrompt("--append-system-prompt-file", parsed.appendSystemPromptFile)
    if (!r.ok) return r
    appended = appended ? `${appended}\n\n${r.text}` : r.text
  }
  if (replacement !== undefined && appended !== undefined)
    return {
      ok: true,
      systemPrompt: `${replacement}\n\n${appended}`,
      baseSystemPrompt: replacement,
      appendSystemPrompt: appended
    }
  return {
    ok: true,
    ...(replacement !== undefined
      ? { systemPrompt: replacement, baseSystemPrompt: replacement }
      : {}),
    ...(appended !== undefined ? { appendSystemPrompt: appended } : {})
  }
}
