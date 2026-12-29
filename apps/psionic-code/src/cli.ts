#!/usr/bin/env bun
/**
 * Layer 8 — Declarative `effect/cli` entrypoint for Psionic Code.
 * Adapted from `anomalyco/opencode` (`packages/cli/src/index.ts` @ `611984b651`, MIT).
 */
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import * as Cause from "effect/Cause"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as FiberSet from "effect/FiberSet"
import * as Layer from "effect/Layer"
import { defaultTeardown } from "effect/Runtime"
import * as CliConfig from "effect/cli/CliConfig"
import * as CliError from "effect/cli/CliError"
import * as CliOutput from "effect/cli/CliOutput"
import * as GlobalFlag from "effect/cli/GlobalFlag"
import type { ExecutionMode } from "./chat/provider.ts"
import { resolveOpenAgentsOrigin } from "./auth/openagentsOrigin.ts"
import { Commands, enrichSubcommandHelpDoc, normalizeCliArgv } from "./cli/commands.ts"
import { Runtime } from "./cli/runtime.ts"
import {
  buildCliSettingsContext,
  checkGatedSubcommandError,
  extractPerfBenchArgs,
  formatHelp,
  formatVersion,
  isGatedRemoteSubcommand,
  matchesCliDebugFilter,
  parseCliArgs,
  resolveCapturedInvocation,
  resolveEffectiveSystemPrompt,
  writeCliDebugLog,
  type CliResult,
  type ParseCliArgsOptions,
  type ParsedCliArgs,
  type SharedConfigInput,
  type WriteCliDebugLogOptions
} from "./cliArgs.ts"
import { isWorkspaceTrustFeatureEnabled } from "./features.ts"
import { ensureLoopbackNoProxy, installHardenedNetworkFetch } from "./runtime/network.ts"
import { ShutdownDeadline, restoreTerminalSync } from "./runtime/shutdown.ts"
import { StartupProfiler } from "./telemetry/startupProfiler.ts"
import { PSIONIC_CODE_BIN, PSIONIC_CODE_VERSION } from "./version.ts"

ensureLoopbackNoProxy()
delete process.env["OSC7577_TOKEN"]

export {
  buildCliSettingsContext,
  formatHelp,
  formatVersion,
  matchesCliDebugFilter,
  parseCliArgs,
  resolveEffectiveSystemPrompt,
  writeCliDebugLog,
  type CliResult,
  type ParseCliArgsOptions,
  type ParsedCliArgs,
  type WriteCliDebugLogOptions
}

export function redactCliArgsForLog(args: ReadonlyArray<string>): ReadonlyArray<string> {
  const secretFlags = new Set(["--api-key", "--token"])
  const addIdx = args.findIndex(
    (a, idx) => (a === "provider" || a === "providers") && args[idx + 1] === "add"
  )
  const secretStart = addIdx === -1 ? args.length : addIdx + 3
  const out: Array<string> = []
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!,
      eq = arg.indexOf("=")
    if (i >= secretStart) out.push("<redacted>")
    else if (eq > 0 && secretFlags.has(arg.slice(0, eq))) out.push(`${arg.slice(0, eq)}=<redacted>`)
    else if (secretFlags.has(arg)) {
      out.push(arg)
      if (i + 1 < args.length) {
        out.push("<redacted>")
        i += 1
      }
    } else out.push(arg)
  }
  return out
}

export function runCli(argv: ReadonlyArray<string>): CliResult {
  const p = parseCliArgs(argv)
  if (p.mode === "version") return { exitCode: 0, stdout: `${formatVersion()}\n`, stderr: "" }
  if (p.mode === "help") return { exitCode: 0, stdout: `${formatHelp()}\n`, stderr: "" }
  if (p.mode === "error")
    return { exitCode: 2, stdout: "", stderr: `${p.error ?? "Invalid arguments"}\n` }
  if (
    !(typeof __PSIONIC_FEATURE_REMOTE__ !== "undefined" && __PSIONIC_FEATURE_REMOTE__) &&
    isGatedRemoteSubcommand(p.mode)
  )
    return {
      exitCode: 2,
      stdout: "",
      stderr: `${p.mode} is not included in Psionic Code v0.2 (local Psionic build).\n`
    }
  return { exitCode: 0, stdout: "", stderr: "" }
}

const isOpenTuiRuntimeSupported = (): boolean => {
  if ("Bun" in globalThis) return true
  const [maj = 0, min = 0] = process.versions.node.split(".").map((n) => Number.parseInt(n, 10))
  return maj > 26 || (maj === 26 && min >= 4)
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

export function createCliWorkspaceTrustPrompter(
  options: CreateCliWorkspaceTrustPrompterOptions = {}
) {
  return async (request: {
    readonly cwd: string
    readonly canonicalPath: string
  }): Promise<boolean> => {
    const { createWorkspaceTrustPrompter, inspectTrustDialogRisks } =
      await import("./tui/trustDialog.ts")
    const write = options.write ?? ((chunk: string) => process.stderr.write(chunk))
    const readLine =
      options.readLine ??
      (async (promptText: string) => {
        const rl = (await import("node:readline/promises")).createInterface({
          input: process.stdin,
          output: process.stderr
        })
        try {
          return await rl.question(promptText)
        } finally {
          rl.close()
        }
      })
    return createWorkspaceTrustPrompter(
      async (descriptor, controller) => {
        const state = controller.getState()
        write(`\n${descriptor.title}\nWorkspace: ${state.canonicalPath}\n`)
        if (state.inspection.items.length > 0) {
          write("Detected workspace files:\n")
          for (const item of state.inspection.items.slice(0, state.maxVisibleRiskItems))
            write(
              `  - [${item.category.toUpperCase()}] ${item.relativePath}${item.detail ? ` (${item.detail})` : ""}\n`
            )
          if (state.inspection.items.length > state.maxVisibleRiskItems)
            write(
              `  ... and ${state.inspection.items.length - state.maxVisibleRiskItems} more item(s)\n`
            )
        }
        write("\n")
        for (const optItem of state.options)
          write(`  [${optItem.index}] ${optItem.label} — ${optItem.description}\n`)
        const ans = (await readLine(`\nSelect [1-${state.options.length}] (default 1): `))
          .trim()
          .toLowerCase()
        const seq =
          ans === "" || ans === "1" || ans === "y" || ans === "yes"
            ? "1"
            : (ans === "2" || ans === "s" || ans === "safe") && state.options.length >= 2
              ? "2"
              : ans === "3" || ans === "n" || ans === "no" || ans === "q"
                ? String(state.options.length)
                : "\x1b"
        const handled = controller.handleKey({
          name: seq === "\x1b" ? "escape" : seq,
          sequence: seq,
          ctrl: false,
          meta: false,
          shift: false
        })
        const result = handled.handled && handled.close ? handled.result : undefined
        if (result)
          options.onDecision?.({
            trusted: result.trusted,
            action: result.action,
            canonicalPath: result.canonicalPath
          })
        return result
      },
      { allowSafeMode: options.allowSafeMode ?? true }
    )({
      cwd: request.cwd,
      canonicalPath: request.canonicalPath,
      artifacts: inspectTrustDialogRisks(request.canonicalPath).artifacts
    })
  }
}

class CliRunState extends Context.Service<
  CliRunState,
  {
    readonly profiler: StartupProfiler
    readonly explicitDoubleDash: boolean
    readonly perfBench?: boolean | undefined
    readonly perfBenchOut?: string | undefined
    setExitCode(code: number): void
    markTuiActive(): void
  }
>()("psionic/CliRunState") {}

function applyDebugAndRuntimeEnv(p: ParsedCliArgs, resolvedAppend?: string): void {
  const envPairs: ReadonlyArray<readonly [string, string | undefined]> = [
    ["PSIONIC_BARE", p.bare ? "1" : undefined],
    ["PSIONIC_VERBOSE", p.verbose ? "1" : undefined],
    ["PSIONIC_DEBUG", p.debug !== undefined ? (p.debug === true ? "*" : p.debug) : undefined],
    ["PSIONIC_DEBUG_TO_STDERR", p.debugToStderr ? "1" : undefined],
    ["PSIONIC_DEBUG_FILE", p.debugFile],
    ["PSIONIC_APPEND_SYSTEM_PROMPT", resolvedAppend],
    ["PSIONIC_FALLBACK_MODEL", p.fallbackModel],
    ["PSIONIC_SESSION_ID", p.sessionId],
    ["PSIONIC_SESSION_NAME", p.sessionName],
    ["PSIONIC_FORK_SESSION", p.forkSession ? "1" : undefined],
    ["PSIONIC_NO_SESSION_PERSISTENCE", p.noSessionPersistence ? "1" : undefined],
    ["PSIONIC_TMUX", p.tmux ? (p.tmux === "classic" ? "classic" : "1") : undefined],
    ["PSIONIC_EXPERIMENTAL_MISTRAL_5_NANO", p.experimentalMistral5Nano ? "1" : undefined],
    ["PSIONIC_DAYTODAY_PROFILE", p.profile],
    ["PSIONIC_ANALYSIS_MODE", p.analysis ? "1" : undefined]
  ]
  for (const [k, v] of envPairs) if (v !== undefined) process.env[k] = v
}

async function ensureNetworkGuards(): Promise<void> {
  ensureLoopbackNoProxy()
  installHardenedNetworkFetch()
  if (!(typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__)) {
    ;(await import("./runtime/localInferenceGuard.ts")).installLocalInferenceFetchGuard()
  }
}

async function prepareSessionContext(parsed: ParsedCliArgs, headless: boolean) {
  const { readPsionicEnvOverrides, setActiveCliSettingsContext } =
    await import("./runtime/settingsCascade.ts")
  const envOverrides = readPsionicEnvOverrides(process.env)
  const expandCliHome = (p: string): string => {
    const t = p.trim()
    const home = os.homedir().trim()
    if (home.length > 0 && (t === "~" || t.startsWith("~/") || t.startsWith("~\\"))) {
      return t === "~" ? path.resolve(home) : path.join(path.resolve(home), t.slice(2))
    }
    return t
  }
  let effectiveCwd = parsed.cwd ? path.resolve(expandCliHome(parsed.cwd)) : process.cwd()
  let worktreeHandle:
    | import("./chat/worktreeIsolation.ts").IsolatedWorktreeHandle
    | undefined
  if (parsed.worktree !== undefined) {
    const wt = (await import("./chat/worktreeIsolation.ts")).createIsolatedWorktree({
      parentCwd: effectiveCwd,
      subagentId: typeof parsed.worktree === "string" ? parsed.worktree : "cli-session"
    })
    if (!wt.ok) {
      process.stderr.write(`${wt.error}\n`)
      return { ok: false as const, code: 2 }
    }
    worktreeHandle = wt.worktree
    effectiveCwd = wt.worktree.childCwd
  }
  const promptResolution = await resolveEffectiveSystemPrompt(parsed, effectiveCwd)
  if (!promptResolution.ok) {
    process.stderr.write(`${promptResolution.error}\n`)
    return { ok: false as const, code: 2 }
  }
  applyDebugAndRuntimeEnv(parsed, promptResolution.appendSystemPrompt)
  setActiveCliSettingsContext(
    buildCliSettingsContext(parsed, {
      env: process.env,
      resolvedAppendSystemPrompt: promptResolution.appendSystemPrompt
    })
  )
  writeCliDebugLog(
    "session",
    `configured context cwd=${effectiveCwd} bare=${Boolean(parsed.bare)} continue=${Boolean(parsed.continueSession)} resume=${parsed.resume ?? "none"}`,
    { headless }
  )
  const isZeratulAgent = Boolean(
    parsed.agent &&
    ["zeratul", "psionic/zeratul", "agent/zeratul"].includes(parsed.agent.trim().toLowerCase())
  )
  const agentTargetModel = !parsed.model && isZeratulAgent ? "psionic/zeratul" : undefined
  const effectiveExecutionStrategy: "zeratul-crafted" | undefined = isZeratulAgent
    ? "zeratul-crafted"
    : undefined
  return {
    ok: true as const,
    effectiveCwd,
    worktreeHandle,
    envOverrides,
    effectiveModel: parsed.model ?? agentTargetModel ?? envOverrides.model,
    effectiveExecutionStrategy,
    effectiveEffort: parsed.reasoningEffort ?? envOverrides.effortLevel,
    promptResolution
  }
}

async function runChatOrPrint(
  parsed: ParsedCliArgs,
  runState: Context.Service.Shape<typeof CliRunState>,
  effectContext: Context.Context<never>,
  runPromiseInScope?: <A, E>(eff: Effect.Effect<A, E>) => Promise<A>
): Promise<number> {
  if (parsed.mode === "error") {
    process.stderr.write(`${parsed.error ?? "Invalid arguments"}\n`)
    return 2
  }
  const stdinIsPiped = process.stdin.isTTY !== true,
    stdoutIsTTY = process.stdout.isTTY === true,
    printRequested = parsed.mode === "print",
    serveRequested = parsed.mode === "serve"
  applyDebugAndRuntimeEnv(parsed)
  writeCliDebugLog(
    "startup",
    `parsed mode=${parsed.mode} executionMode=${parsed.executionMode} cwd=${parsed.cwd ?? process.cwd()}`,
    { headless: printRequested || serveRequested }
  )
  const likelyInteractiveTui =
    !printRequested && !serveRequested && !stdinIsPiped && stdoutIsTTY && isOpenTuiRuntimeSupported()
  const preloadedTuiPromise = likelyInteractiveTui ? import("./tui/chatApp.ts") : undefined
  const ctx = await runState.profiler.measureAsync("prepare-session", () =>
    prepareSessionContext(parsed, printRequested || serveRequested)
  )
  if (!ctx.ok) return ctx.code
  if (serveRequested) {
    writeCliDebugLog("mode", `dispatching unified --serve daemon noWeb=${Boolean(parsed.noWeb)}`, {
      headless: true
    })
    return (await import("./modes/serveMode.ts")).runServeMode({
      cwd: ctx.effectiveCwd,
      daemonDir: parsed.daemonDir,
      port: parsed.daemonPort,
      noWeb: parsed.noWeb,
      allowHosts: parsed.allowHosts,
      standalone: parsed.standalone,
      json: parsed.json,
      mode: parsed.explicitMode ? parsed.executionMode : undefined,
      model: ctx.effectiveModel,
      baseUrl: parsed.baseUrl,
      executionStrategy: ctx.effectiveExecutionStrategy,
      systemPrompt: ctx.promptResolution.systemPrompt,
      permissionMode: parsed.permissionMode,
      reasoningEffort: ctx.effectiveEffort
    })
  }

  const sharedTurnOpts = {
    baseUrl: parsed.baseUrl,
    subagentModel: parsed.subagentModel,
    systemPrompt: ctx.promptResolution.baseSystemPrompt,
    appendSystemPrompt: ctx.promptResolution.appendSystemPrompt,
    reasoningEffort: ctx.effectiveEffort,
    profile: parsed.profile,
    analysis: parsed.analysis,
    subagentEffort: parsed.subagentEffort,
    permissionMode: parsed.permissionMode,
    continueSession: parsed.continueSession,
    forkSession: parsed.forkSession,
    sessionId: parsed.sessionId,
    sessionName: parsed.sessionName,
    noSessionPersistence: parsed.noSessionPersistence,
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
  }

  const runHeadlessFlow = async (preReadStdinText?: string): Promise<number> => {
    let customMcpManager: import("./mcp/client.ts").McpManager | undefined
    let effectiveMcpServers = parsed.bare ? undefined : parsed.mcpServers
    if (parsed.mcpConfigs?.length || parsed.strictMcpConfig) {
      const resolvedMcp = (await import("./modes/mcpCli.ts")).resolveMcpManagerConfigOptions({
        cwd: ctx.effectiveCwd,
        mcpConfigs: parsed.mcpConfigs,
        strictMcpConfig: parsed.strictMcpConfig
      })
      if (resolvedMcp.errors.length > 0) {
        for (const err of resolvedMcp.errors) process.stderr.write(`${err}\n`)
        return 2
      }
      const { McpManager } = await import("./mcp/client.ts")
      customMcpManager = new McpManager({
        cwd: ctx.effectiveCwd,
        trustedWorkspace: !isWorkspaceTrustFeatureEnabled() || (parsed.trustWorkspace ?? false),
        ephemeralServers: resolvedMcp.ephemeralServers,
        strictMcpConfig: resolvedMcp.strictMcpConfig
      })
      effectiveMcpServers = parsed.mcpServers?.length
        ? parsed.mcpServers
        : resolvedMcp.ephemeralServers.length > 0
          ? resolvedMcp.ephemeralServers.map((s) => s.name)
          : effectiveMcpServers
    }
    const { combinePromptWithStdin, detectNonTtyAutoPrint, runHeadlessPrompt } =
      await import("./modes/headless.ts")
    const isStreamJsonInput = parsed.inputFormat === "stream-json"
    let stdinText = preReadStdinText
    if (!isStreamJsonInput && stdinText === undefined && stdinIsPiped) {
      const hasExplicit = Boolean(parsed.prompt?.trim())
      stdinText = (
        await detectNonTtyAutoPrint({
          stdinIsTTY: false,
          stdoutIsTTY,
          hasPositionalPrompt: hasExplicit,
          explicitPrintFlag: true,
          inputFormat: parsed.inputFormat,
          ...(hasExplicit ? { peekTimeoutMs: 120 } : {}),
          writeStderr: hasExplicit
            ? undefined
            : (c) => {
                process.stderr.write(c)
              }
        })
      ).stdinText
    }
    const effectivePrompt = isStreamJsonInput
      ? (parsed.prompt ?? "")
      : combinePromptWithStdin(parsed.prompt, stdinText)
    if (!isStreamJsonInput && !effectivePrompt.trim() && !parsed.goal && !parsed.rsi) {
      process.stderr.write('Missing prompt text for -p/--print. Example: psionic-code -p "hello"\n')
      return 2
    }
    writeCliDebugLog(
      "mode",
      `dispatching headless mode outputFormat=${parsed.outputFormat ?? (parsed.json ? "stream-json" : "text")}`,
      { headless: true }
    )
    return runHeadlessPrompt({
      ...sharedTurnOpts,
      mode: parsed.explicitMode ? parsed.executionMode : undefined,
      prompt: effectivePrompt,
      inputFormat: parsed.inputFormat,
      includePartialMessages: parsed.includePartialMessages,
      includeHookEvents: parsed.includeHookEvents,
      stdinStream: isStreamJsonInput ? process.stdin : undefined,
      resumeSessionId: parsed.resume,
      cwd: ctx.effectiveCwd,
      worktree: ctx.worktreeHandle,
      worktreeCleanup: parsed.worktreeCleanup,
      model: ctx.effectiveModel,
      executionStrategy: ctx.effectiveExecutionStrategy,
      maxTurns: parsed.maxTurns,
      maxBudgetUsd: parsed.maxBudgetUsd,
      bare: parsed.bare,
      allowedTools: parsed.allowedTools,
      disallowedTools: parsed.disallowedTools,
      tools: parsed.tools,
      permissionPromptTool: parsed.permissionPromptTool,
      jsonSchema: parsed.jsonSchema,
      outputFormat: parsed.outputFormat,
      policyPath: parsed.policyPath,
      mcpServers: effectiveMcpServers,
      mcpManager: customMcpManager,
      hooks: parsed.bare ? [] : undefined,
      json: parsed.json,
      server: parsed.serverUrl,
      standalone: parsed.standalone,
      daemonDir: parsed.daemonDir
    })
  }

  if (printRequested) return runHeadlessFlow()
  if (stdinIsPiped || !stdoutIsTTY) {
    const hasExplicit = Boolean(parsed.prompt?.trim())
    const det = await (
      await import("./modes/headless.ts")
    ).detectNonTtyAutoPrint({
      stdinIsTTY: !stdinIsPiped,
      stdoutIsTTY,
      hasPositionalPrompt: hasExplicit,
      explicitPrintFlag: false,
      inputFormat: parsed.inputFormat,
      writeStderr: hasExplicit
        ? undefined
        : (c) => {
            process.stderr.write(c)
          }
    })
    if (
      det.shouldAutoPrint &&
      (parsed.inputFormat === "stream-json" ||
        Boolean(det.stdinText?.trim()) ||
        Boolean(parsed.prompt?.trim()) ||
        parsed.goal !== undefined ||
        parsed.rsi !== undefined)
    )
      return runHeadlessFlow(det.stdinText)
  }
  if (!isOpenTuiRuntimeSupported()) {
    process.stderr.write(
      `@opentui/core native FFI requires Bun >=1.3.14 or Node >=26.4.0 (detected Node ${process.versions.node}).\nRun the interactive TUI with: pnpm --dir apps/psionic-code dev   (or: bun apps/psionic-code/src/cli.ts)\nHeadless chat works on Node 24 directly: node --experimental-strip-types apps/psionic-code/src/cli.ts -p "hello"\n`
    )
    return 2
  }
  if (ctx.effectiveCwd !== process.cwd()) process.chdir(ctx.effectiveCwd)
  let effectiveMode: ExecutionMode | undefined = parsed.explicitMode
    ? parsed.executionMode
    : undefined
  let effectiveModel: string | undefined = ctx.effectiveModel
  if (!parsed.bare) {
    const { needsFirstRunOnboarding, runFirstRunOnboarding } = await runState.profiler.measureAsync(
      "import-setup-cli",
      () => import("./modes/setupCli.ts")
    )
    if (
      needsFirstRunOnboarding({
        explicitMode: parsed.explicitMode,
        executionMode: parsed.executionMode,
        baseUrl: parsed.baseUrl,
        bare: parsed.bare,
        prompt: parsed.prompt
      })
    ) {
      const runCloudLoginFn =
        typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" &&
        __PSIONIC_FEATURE_CLOUD__ &&
        runPromiseInScope
          ? async (opts?: { email?: string; apiKey?: string; noBrowser?: boolean }) =>
              runPromiseInScope((await import("./modes/authCli.ts")).runLoginCliEffect(opts))
          : undefined
      const onboarding = await runFirstRunOnboarding({
        requestedMode: parsed.explicitMode ? parsed.executionMode : undefined,
        bare: parsed.bare,
        prompt: parsed.prompt,
        noDaemon: parsed.standalone,
        daemonDir: parsed.daemonDir,
        runCloudLoginFn
      })
      if (onboarding.action === "cancelled") {
        runState.profiler.writeReport()
        return 0
      }
      if (onboarding.mode && !effectiveMode) effectiveMode = onboarding.mode
      if (onboarding.model && !effectiveModel) effectiveModel = onboarding.model
    }
  }
  const promptForWorkspaceTrust =
    isWorkspaceTrustFeatureEnabled() &&
    !stdinIsPiped &&
    stdoutIsTTY &&
    !parsed.trustWorkspace &&
    !parsed.bare
      ? createCliWorkspaceTrustPrompter()
      : undefined
  const resolveServerBridge = async () => {
    const connMod = await import("./server/tuiConnection.ts")
    return connMod.resolveTuiServerConnection({
      server: parsed.serverUrl ?? parsed.serverMode,
      standalone: parsed.standalone,
      autostart: !parsed.standalone && !parsed.serverUrl,
      daemonDir: parsed.daemonDir,
      daemonPort: parsed.daemonPort,
      directory: ctx.effectiveCwd,
      mode: effectiveMode,
      baseUrl: parsed.baseUrl,
      model: effectiveModel,
      executionStrategy: ctx.effectiveExecutionStrategy,
      permissionMode: parsed.permissionMode,
      reasoningEffort: ctx.effectiveEffort
    })
  }
  const { launchChatTui } = await runState.profiler.measureAsync(
    "import-tui",
    () => preloadedTuiPromise ?? import("./tui/chatApp.ts")
  )
  runState.profiler.writeReport()
  runState.markTuiActive()
  writeCliDebugLog(
    "mode",
    `dispatching interactive tui model=${effectiveModel ?? "default"} verbose=${Boolean(parsed.verbose)}`
  )
  const perfBenchEnabled = Boolean(
    parsed.perfBench || runState.perfBench || process.env["PSIONIC_PERF_BENCH"] === "1"
  )
  const perfBenchOut =
    parsed.perfBenchOut ?? runState.perfBenchOut ?? process.env["PSIONIC_PERF_BENCH_OUT"]?.trim()
  await launchChatTui({
    ...sharedTurnOpts,
    context: effectContext,
    profiler: runState.profiler,
    perfBench: perfBenchEnabled,
    perfBenchOut,
    mode: effectiveMode,
    model: effectiveModel,
    executionStrategy: ctx.effectiveExecutionStrategy,
    fallbackModel: parsed.fallbackModel,
    dangerouslySkipPermissions: parsed.dangerouslySkipPermissions,
    allowDangerouslySkipPermissions: parsed.allowDangerouslySkipPermissions,
    tools: parsed.tools,
    additionalDirectories: parsed.addDirs,
    agent: parsed.agent,
    agents: parsed.agents,
    apiTimeoutMs: ctx.envOverrides.apiTimeoutMs,
    mcpServers: parsed.mcpServers,
    mcpConfigs: parsed.mcpConfigs,
    strictMcpConfig: parsed.strictMcpConfig,
    bare: parsed.bare,
    verbose: parsed.verbose,
    resume: parsed.resume,
    themeName: parsed.themeName,
    tuiScreenMode: parsed.tuiScreenMode,
    promptForWorkspaceTrust,
    resolveServerBridge,
    bootLocalPsionicModel: async (spec, opts) =>
      (await import("./server/tuiConnection.ts")).bootLocalPsionicModelForTui(spec, opts),
    ensureLocalPsionicPort: async (port, opts) =>
      (await import("./server/tuiConnection.ts")).ensureLocalPsionicPortForTui(port, opts)
  })
  return 0
}

const routeHandler =
  (
    subPath: ReadonlyArray<string>,
    run: (
      parsed: ParsedCliArgs,
      state: Context.Service.Shape<typeof CliRunState>,
      context: Context.Context<never>
    ) => Promise<number>,
    initNet = true
  ) =>
  async () => ({
    default: (input: any) =>
      Effect.gen(function* () {
        const state = yield* CliRunState
        const context = yield* Effect.context<never>()
        const shared: SharedConfigInput =
          subPath.length === 0 ? (input as SharedConfigInput) : yield* Commands.spec
        const parsed = resolveCapturedInvocation(
          { path: [PSIONIC_CODE_BIN, ...subPath], input: input as Record<string, unknown>, shared },
          {
            stdinIsPiped: process.stdin.isTTY !== true,
            explicitDoubleDash: state.explicitDoubleDash
          }
        )
        state.setExitCode(
          yield* Effect.promise(async () => {
            applyDebugAndRuntimeEnv(parsed)
            if (initNet) await ensureNetworkGuards()
            return run(parsed, state, context)
          })
        )
      })
  })

const routeEffectHandler =
  (
    subPath: ReadonlyArray<string>,
    run: (
      parsed: ParsedCliArgs,
      state: Context.Service.Shape<typeof CliRunState>,
      context: Context.Context<never>
    ) => Effect.Effect<number>,
    initNet = true
  ) =>
  async () => ({
    default: (input: any) =>
      Effect.gen(function* () {
        const state = yield* CliRunState
        const context = yield* Effect.context<never>()
        const shared: SharedConfigInput =
          subPath.length === 0 ? (input as SharedConfigInput) : yield* Commands.spec
        const parsed = resolveCapturedInvocation(
          { path: [PSIONIC_CODE_BIN, ...subPath], input: input as Record<string, unknown>, shared },
          {
            stdinIsPiped: process.stdin.isTTY !== true,
            explicitDoubleDash: state.explicitDoubleDash
          }
        )
        applyDebugAndRuntimeEnv(parsed)
        if (initNet) yield* Effect.promise(() => ensureNetworkGuards())
        state.setExitCode(yield* run(parsed, state, context))
      })
  })

const mcpSubHandler = (sub: string) =>
  routeHandler(["mcp", sub], async (p) =>
    (await import("./modes/mcpCli.ts")).runMcpCli(p.mcpCliArgs ?? [], { cwd: p.cwd })
  )
const pluginSubHandler = (subPath: ReadonlyArray<string>) =>
  routeEffectHandler(
    subPath,
    (p) =>
      Effect.gen(function* () {
        const mod = yield* Effect.promise(() => import("./plugins/cliController.ts"))
        return yield* mod
          .runPluginCliEffect(p.pluginCliArgs ?? ["--help"], { cwd: p.cwd })
          .pipe(Effect.provide(mod.PluginEvalRunnerLayer))
      }),
    false
  )
const capSubHandler = (subPath: ReadonlyArray<string>) =>
  routeHandler(
    subPath,
    async (p) => {
      let stdinText: string | undefined
      if (
        process.stdin.isTTY !== true &&
        ((p.capCliArgs ?? []).includes("--stdin") || (p.capCliArgs ?? []).includes("-"))
      ) {
        const chunks: Array<Buffer> = []
        for await (const chunk of process.stdin)
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
        stdinText = Buffer.concat(chunks).toString("utf8")
      }
      return (await import("./plugins/capCli.ts")).runStandaloneCapCli(p.capCliArgs ?? ["--help"], {
        cwd: p.cwd,
        stdinText
      })
    },
    false
  )
const daemonActionHandler = (
  subPath: ReadonlyArray<string>,
  action: "start" | "status" | "stop" | "ps" | "attach" | "logs" | "stop-session" | "respawn" | "rm"
) =>
  routeHandler(subPath, async (p) =>
    (await import("./server/client.ts")).runDaemonCliCommand({
      action,
      sessionId: p.daemonSessionId,
      daemonDir: p.daemonDir,
      port: p.daemonPort,
      sinceSeq: p.sinceSeq,
      limit: p.logsLimit,
      json: p.json,
      foreground: p.daemonForeground,
      stdinLease: p.daemonStdioLease
    })
  )

const modelsSubHandler = (subPath: ReadonlyArray<string>) =>
  routeHandler(subPath, async (p) =>
    (await import("./modes/setupCli.ts")).runModelsCli({
      subcommand: p.modelsSubcommand,
      packId: p.modelsPackId, noDaemon: p.standalone, daemonDir: p.daemonDir
    })
  )
const providerSubHandler = (subPath: ReadonlyArray<string>) =>
  routeHandler(subPath, async (p) => {
    const res = (await import("./chat/customProviders.ts")).executeCustomProviderCommand(
      p.providerArgs ?? []
    )
    ;(res.ok ? process.stdout : process.stderr).write(`${res.output}\n`)
    return res.ok ? 0 : 2
  })
const cloudSubHandler = (subPath: ReadonlyArray<string>) =>
  routeEffectHandler(
    subPath,
    (p) =>
      Effect.gen(function* () {
        const mod = yield* Effect.promise(() => import("./modes/cloudCli.ts"))
        return yield* mod.runCloudCliEffect(p.cloudArgs ?? [], { cwd: p.cwd })
      }),
    true
  )
const walletSubHandler = (subPath: ReadonlyArray<string>) =>
  routeEffectHandler(
    subPath,
    (p) =>
      Effect.gen(function* () {
        const [{ runWalletCliEffect }, { WalletRuntimeDefaultLayer }] = yield* Effect.promise(() =>
          Promise.all([import("./modes/walletCli.ts"), import("./wallet/walletRuntime.ts")])
        )
        return yield* runWalletCliEffect(p.walletArgs ?? []).pipe(
          Effect.provide(WalletRuntimeDefaultLayer)
        )
      }),
    true
  )
const earnSubHandler = (subPath: ReadonlyArray<string>) =>
  routeEffectHandler(
    subPath,
    (p) =>
      Effect.scoped(
        Effect.gen(function* () {
          if (typeof __PSIONIC_FEATURE_WALLET__ !== "undefined" && __PSIONIC_FEATURE_WALLET__) {
            const {
              registerWalletHostEffectRunner,
              WalletRuntimeDefaultLayer,
              WalletRuntimeService
            } = yield* Effect.promise(() => import("./wallet/walletRuntime.ts"))
            const runWalletPromise = yield* FiberSet.makeRuntimePromise<never>()
            registerWalletHostEffectRunner((eff) => runWalletPromise(eff))
            const earnArgs = p.earnArgs ?? []
            const firstPositional = earnArgs.find((a) => !a.startsWith("-"))?.toLowerCase() ?? "status"
            const noSync = earnArgs.includes("--no-sync")
            if (firstPositional === "status" && !noSync) {
              yield* Effect.gen(function* () {
                const svc = yield* WalletRuntimeService
                const current = yield* svc.getSnapshot()
                if (current.initialized) {
                  yield* svc.refresh().pipe(Effect.timeoutOption("8 seconds"), Effect.ignore)
                }
              }).pipe(Effect.provide(WalletRuntimeDefaultLayer), Effect.ignore)
            }
          }
          if (typeof __PSIONIC_FEATURE_EARN__ === "undefined") {
            return yield* Effect.promise(async () =>
              (await import("./modes/earnCli.ts")).runEarnCli(p.earnArgs ?? [])
            )
          }
          return yield* Effect.promise(async () =>
            (await import("#capabilities/earn")).earnCapabilities.runEarnCli(p.earnArgs ?? [])
          )
        })
      ),
    true
  )
const completionSubHandler = (subPath: ReadonlyArray<string>) =>
  routeHandler(subPath, async (p) =>
    (await import("./modes/completionCli.ts")).runCompletionCli(p.completionArgs ?? [], {
      cwd: p.cwd
    })
  )
const moduleSubHandler = (subPath: ReadonlyArray<string>) =>
  routeHandler(
    subPath,
    async (p) =>
      (await import("./modes/moduleCli.ts")).runModuleCli(p.moduleArgs ?? ["ls"], {
        cwd: p.cwd,
        defaultPolicyPath: p.policyPath,
        json: p.json
      }),
    false
  )
const decisionSubHandler = (subPath: ReadonlyArray<string>) =>
  routeHandler(
    subPath,
    async (p) =>
      (await import("./modes/decisionCli.ts")).runDecisionCli(p.decisionArgs ?? ["probe"], {
        cwd: p.cwd,
        defaultPolicyPath: p.policyPath,
        json: p.json
      }),
    false
  )
const declaudeSubHandler = (subPath: ReadonlyArray<string>) =>
  routeEffectHandler(
    subPath,
    (p) =>
      Effect.gen(function* () {
        const mod = yield* Effect.promise(() => import("./declaude/cli.ts"))
        const res = yield* mod.runDeclaudeCliEffect(p.declaudeArgs ?? ["audit"], {
          cwd: p.cwd,
          json: p.json,
          force: p.exportForce
        })
        if (res.stdout.length > 0) process.stdout.write(res.stdout)
        if (res.stderr.length > 0) process.stderr.write(res.stderr)
        return res.exitCode
      }),
    false
  )
const serviceActionHandler = (
  subPath: ReadonlyArray<string>,
  subcommand: "install" | "uninstall" | "start" | "stop" | "status" | "logs"
) =>
  routeHandler(
    subPath,
    async (p) =>
      (await import("./modes/serviceMode.ts")).runServiceMode({
        subcommand: p.serviceSubcommand ?? subcommand,
        foreground: p.serviceForeground,
        lines: p.serviceLines,
        port: p.daemonPort,
        cwd: p.cwd,
        daemonDir: p.daemonDir,
        json: p.json
      }),
    false
  )

type DeadLoader = () => Promise<{ default: (input: any) => Effect.Effect<void> }>
type DeadSubTree<K extends string> = { readonly $: DeadLoader } & Readonly<Record<K, DeadLoader>>

export const Handlers = Runtime.handlers(Commands, {
  $: routeEffectHandler([], (p, s, ctx) =>
    Effect.scoped(
      Effect.gen(function* () {
        const runPromise = yield* FiberSet.makeRuntimePromise<never>()
        return yield* Effect.promise(() => runChatOrPrint(p, s, ctx, runPromise))
      })
    )
  ),
  setup: routeEffectHandler(["setup"], (p) =>
    Effect.scoped(
      Effect.gen(function* () {
        const runPromise = yield* FiberSet.makeRuntimePromise<never>()
        const runCloudLoginFn =
          typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__
            ? async (opts?: { email?: string; apiKey?: string; noBrowser?: boolean }) =>
                runPromise((await import("./modes/authCli.ts")).runLoginCliEffect(opts))
            : undefined
        const outcome = yield* Effect.promise(async () =>
          (await import("./modes/setupCli.ts")).runFirstRunOnboarding({
            force: true, noDaemon: p.standalone, daemonDir: p.daemonDir,
            requestedMode: p.explicitMode ? p.executionMode : undefined,
            runCloudLoginFn
          })
        )
        return outcome.action === "cancelled" ? 1 : 0
      })
    )
  ),
  models: {
    $: modelsSubHandler(["models"]),
    list: modelsSubHandler(["models", "list"]),
    check: modelsSubHandler(["models", "check"]),
    upgrade: modelsSubHandler(["models", "upgrade"]),
    install: modelsSubHandler(["models", "install"]),
    unload: modelsSubHandler(["models", "unload"]),
    delete: modelsSubHandler(["models", "delete"])
  },
  ...(typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__
    ? {
        provider: {
          $: providerSubHandler(["provider"]),
          list: providerSubHandler(["provider", "list"]),
          presets: providerSubHandler(["provider", "presets"]),
          add: providerSubHandler(["provider", "add"]),
          remove: providerSubHandler(["provider", "remove"]),
          test: providerSubHandler(["provider", "test"])
        },
        cloud: {
          $: cloudSubHandler(["cloud"]),
          whoami: cloudSubHandler(["cloud", "whoami"]),
          status: cloudSubHandler(["cloud", "status"]),
          teams: cloudSubHandler(["cloud", "teams"]),
          team: cloudSubHandler(["cloud", "team"]),
          envs: cloudSubHandler(["cloud", "envs"]),
          env: cloudSubHandler(["cloud", "env"]),
          hosts: cloudSubHandler(["cloud", "hosts"]),
          conversations: cloudSubHandler(["cloud", "conversations"]),
          use: cloudSubHandler(["cloud", "use"]),
          unbind: cloudSubHandler(["cloud", "unbind"]),
          sync: cloudSubHandler(["cloud", "sync"]),
          api: cloudSubHandler(["cloud", "api"])
        },
        login: routeEffectHandler(["login"], (p) =>
          Effect.gen(function* () {
            const mod = yield* Effect.promise(() => import("./modes/authCli.ts"))
            return yield* mod.runLoginCliEffect({
              email: p.email,
              provider: p.oauthProvider,
              apiKey: p.apiKey,
              noBrowser: p.noBrowser, noDaemon: p.standalone, daemonDir: p.daemonDir
            })
          })
        ),
        logout: routeHandler(["logout"], async () =>
          (await import("./modes/authCli.ts")).runLogoutCli()
        ),
        whoami: routeHandler(["whoami"], async (p) =>
          (await import("./modes/authCli.ts")).runWhoamiCli({ json: p.json })
        ),
        share: routeHandler(["share"], async (p) => {
          if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) {
            return (await import("./modes/shareMode.ts")).runShareCli({
              selector: p.shareSelector,
              revoke: p.shareRevoke,
              ttl: p.shareTtl,
              publicShare: p.sharePublic,
              allowRedacted: p.shareAllowRedacted,
              cwd: p.cwd,
              json: p.json
            })
          }
          return 2
        })
      }
    : ({} as {
        readonly provider: DeadSubTree<"list" | "presets" | "add" | "remove" | "test">
        readonly cloud: DeadSubTree<
          | "whoami"
          | "status"
          | "teams"
          | "team"
          | "envs"
          | "env"
          | "hosts"
          | "conversations"
          | "use"
          | "unbind"
          | "sync"
          | "api"
        >
        readonly login: DeadLoader
        readonly logout: DeadLoader
        readonly whoami: DeadLoader
        readonly share: DeadLoader
      })),
  ...(typeof __PSIONIC_FEATURE_WALLET__ !== "undefined" && __PSIONIC_FEATURE_WALLET__
    ? {
        wallet: {
          $: walletSubHandler(["wallet"]),
          status: walletSubHandler(["wallet", "status"]),
          create: walletSubHandler(["wallet", "create"]),
          import: walletSubHandler(["wallet", "import"]),
          receive: walletSubHandler(["wallet", "receive"]),
          send: walletSubHandler(["wallet", "send"]),
          history: walletSubHandler(["wallet", "history"]),
          deposits: walletSubHandler(["wallet", "deposits"]),
          policy: walletSubHandler(["wallet", "policy"])
        }
      }
    : ({} as {
        readonly wallet: DeadSubTree<
          "status" | "create" | "import" | "receive" | "send" | "history" | "deposits" | "policy"
        >
      })),
  ...(typeof __PSIONIC_FEATURE_EARN__ === "undefined" || __PSIONIC_FEATURE_EARN__
    ? {
        earn: {
          $: earnSubHandler(["earn"]),
          status: earnSubHandler(["earn", "status"]),
          on: earnSubHandler(["earn", "on"]),
          off: earnSubHandler(["earn", "off"]),
          scan: earnSubHandler(["earn", "scan"]),
          import: earnSubHandler(["earn", "import"]),
          sell: earnSubHandler(["earn", "sell"]),
          compute: earnSubHandler(["earn", "compute"]),
          refund: earnSubHandler(["earn", "refund"]),
          history: earnSubHandler(["earn", "history"]),
          ask: earnSubHandler(["earn", "ask"])
        }
      }
    : ({} as {
        readonly earn: DeadSubTree<
          | "status"
          | "on"
          | "off"
          | "scan"
          | "import"
          | "sell"
          | "compute"
          | "refund"
          | "history"
          | "ask"
        >
      })),
  resume: routeEffectHandler(["resume"], (p, s, ctx) =>
    Effect.scoped(
      Effect.gen(function* () {
        const runPromise = yield* FiberSet.makeRuntimePromise<never>()
        return yield* Effect.promise(() => runChatOrPrint(p, s, ctx, runPromise))
      })
    )
  ),
  export: routeHandler(["export"], async (p) =>
    (await import("./modes/exportCli.ts")).runExportCli({
      selector: p.exportSelector,
      outputPath: p.exportOutput,
      format: p.exportFormat,
      redact: p.exportRedact,
      force: p.exportForce,
      upgradePath: p.exportUpgrade,
      json: p.json
    })
  ),
  "replay-policy": routeHandler(
    ["replay-policy"],
    async (p) => {
      if (!p.replayTracesPath) {
        process.stderr.write(
          "Usage: psionic-code replay-policy --traces <file|dir> [--policy <file>] [--zealot <path-or-profile>] [--export-lora <file.jsonl>] [--export-nip-opt <file.json>] [--json]\n"
        )
        return 2
      }
      const [
        fsMod,
        { buildDefaultPolicyManifest, buildZealotPolicyManifest, loadPolicyManifestFile },
        {
          buildSignedNipOptRecord,
          exportCalibrationLoraRows,
          loadSpansFromAtifPath,
          replayPolicyOverAtifTraces,
          replayZealotOverAtifTraces
        }
      ] = await Promise.all([
        import("node:fs"),
        import("./systemone/manifest.ts"),
        import("./systemone/replayOptimizer.ts")
      ])
      let candidate = p.replayZealotSpec
        ? buildZealotPolicyManifest()
        : buildDefaultPolicyManifest()
      if (p.policyPath) {
        const loaded = loadPolicyManifestFile(p.policyPath)
        if (!loaded.ok) {
          process.stderr.write(`${loaded.error}\n`)
          return 2
        }
        candidate = loaded.manifest
      }
      const zealotReport = p.replayZealotSpec
        ? replayZealotOverAtifTraces(p.replayTracesPath, p.replayZealotSpec, candidate)
        : undefined
      const report = zealotReport ?? replayPolicyOverAtifTraces(p.replayTracesPath, candidate)
      if (p.exportLoraPath) {
        const rows = exportCalibrationLoraRows(loadSpansFromAtifPath(p.replayTracesPath).items)
        fsMod.writeFileSync(
          p.exportLoraPath,
          rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length > 0 ? "\n" : ""),
          "utf8"
        )
      }
      const nipOpt = buildSignedNipOptRecord(report, process.env["OA_NIP_OPT_SECRET"])
      if (p.exportNipOptPath)
        fsMod.writeFileSync(p.exportNipOptPath, `${JSON.stringify(nipOpt, null, 2)}\n`, "utf8")
      const zealotSuffix =
        zealotReport !== undefined
          ? `, rescue=${(zealotReport.zealot.firstBadSeqRescueRate * 100).toFixed(1)}%, highEffortRO=${(zealotReport.zealot.highEffortReadOnlyRate * 100).toFixed(1)}%, saved=${zealotReport.zealot.sidecarWallTimeDeltaSec.toFixed(2)}s`
          : ""
      process.stdout.write(
        p.json
          ? `${JSON.stringify({ report, nipOpt })}\n`
          : `Offline Policy Replay ($0 executor): scanned ${report.traceFilesScanned} trace(s), replayed ${report.spansReplayed} span(s), flips=${report.verdictFlips}, brier=${report.baselineBrier.toFixed(4)} -> ${report.candidateBrier.toFixed(4)}${zealotSuffix} (${report.accepted ? "ACCEPTED" : "REJECTED"})\n`
      )
      return report.accepted ? 0 : 1
    },
    false
  ),
  module: {
    $: moduleSubHandler(["module"]),
    ls: moduleSubHandler(["module", "ls"]),
    inspect: moduleSubHandler(["module", "inspect"]),
    mount: moduleSubHandler(["module", "mount"]),
    unmount: moduleSubHandler(["module", "unmount"]),
    eval: moduleSubHandler(["module", "eval"]),
    publish: moduleSubHandler(["module", "publish"]),
    install: moduleSubHandler(["module", "install"])
  },
  decision: {
    $: decisionSubHandler(["decision"]),
    probe: decisionSubHandler(["decision", "probe"]),
    manifest: decisionSubHandler(["decision", "manifest"]),
    trace: decisionSubHandler(["decision", "trace"]),
    status: decisionSubHandler(["decision", "status"])
  },
  declaude: {
    $: declaudeSubHandler(["declaude"]),
    audit: declaudeSubHandler(["declaude", "audit"]),
    migrate: declaudeSubHandler(["declaude", "migrate"])
  },
  acp: routeHandler(["acp"], async (p) => {
    const ctx = await prepareSessionContext(p, true)
    if (!ctx.ok) return ctx.code
    writeCliDebugLog("mode", "dispatching acp server", { headless: true })
    const [{ runAcpServer }, { makeChatSessionDriver }] = await Promise.all([
      import("./modes/acp.ts"),
      import("./server/sessionDriver.ts")
    ])
    const mode = p.explicitMode ? p.executionMode : undefined
    const driver = makeChatSessionDriver({
      mode,
      baseUrl: p.baseUrl,
      model: ctx.effectiveModel,
      executionStrategy: ctx.effectiveExecutionStrategy,
      systemPrompt: ctx.promptResolution.baseSystemPrompt,
      reasoningEffort: ctx.effectiveEffort,
      permissionMode: p.permissionMode,
      trustWorkspace: p.trustWorkspace,
      persistSession: !p.noSessionPersistence
    })
    return runAcpServer({
      cwd: ctx.effectiveCwd,
      mode,
      baseUrl: p.baseUrl,
      model: ctx.effectiveModel,
      systemPrompt: ctx.promptResolution.baseSystemPrompt,
      reasoningEffort: ctx.effectiveEffort,
      permissionMode: p.permissionMode,
      trustWorkspace: p.trustWorkspace,
      server: p.serverUrl,
      standalone: p.standalone,
      persistSession: !p.noSessionPersistence,
      driver
    })
  }),
  mcp: {
    $: routeHandler(["mcp"], async (p) =>
      (await import("./modes/mcpCli.ts")).runMcpCli(["--help"], { cwd: p.cwd })
    ),
    serve: routeEffectHandler(["mcp", "serve"], (p) =>
      Effect.gen(function* () {
        const ctx = yield* Effect.promise(() => prepareSessionContext(p, true))
        if (!ctx.ok) return ctx.code
        const mod = yield* Effect.promise(() => import("./modes/mcpServer.ts"))
        return yield* mod.runMcpStdioServerEffect({
          cwd: ctx.effectiveCwd,
          permissionMode: p.permissionMode,
          trustWorkspace: p.trustWorkspace
        })
      })
    ),
    add: mcpSubHandler("add"),
    "add-json": mcpSubHandler("add-json"),
    remove: mcpSubHandler("remove"),
    list: mcpSubHandler("list"),
    get: mcpSubHandler("get"),
    "reset-project-choices": mcpSubHandler("reset-project-choices")
  },
  plugin: {
    $: pluginSubHandler(["plugin"]),
    list: pluginSubHandler(["plugin", "list"]),
    inspect: pluginSubHandler(["plugin", "inspect"]),
    install: pluginSubHandler(["plugin", "install"]),
    enable: pluginSubHandler(["plugin", "enable"]),
    disable: pluginSubHandler(["plugin", "disable"]),
    approve: pluginSubHandler(["plugin", "approve"]),
    remove: pluginSubHandler(["plugin", "remove"]),
    validate: pluginSubHandler(["plugin", "validate"]),
    test: pluginSubHandler(["plugin", "test"]),
    eval: pluginSubHandler(["plugin", "eval"])
  },
  cap: {
    $: capSubHandler(["cap"]),
    list: capSubHandler(["cap", "list"]),
    schema: capSubHandler(["cap", "schema"])
  },
  completion: {
    $: completionSubHandler(["completion"]),
    bash: completionSubHandler(["completion", "bash"]),
    zsh: completionSubHandler(["completion", "zsh"]),
    fish: completionSubHandler(["completion", "fish"])
  },
  doctor: routeEffectHandler(["doctor"], (p) =>
    Effect.gen(function* () {
      const mod = yield* Effect.promise(() => import("./modes/doctorCli.ts"))
      return yield* mod
        .runDoctorCliEffect({
          cwd: p.cwd,
          json: p.json,
          verbose: p.verbose,
          trustWorkspace: p.trustWorkspace
        })
        .pipe(Effect.provide(mod.ModelQualificationService.Live))
    })
  ),
  ...(typeof __PSIONIC_FEATURE_UPDATER__ !== "undefined" && __PSIONIC_FEATURE_UPDATER__
    ? {
        update: routeHandler(
          ["update"],
          async (p, state) => {
            const { runUpdateCli } = await state.profiler.measureAsync(
              "import-update-cli",
              () => import("./modes/updateCli.ts")
            )
            const code = await runUpdateCli({
              checkOnly: p.updateCheckOnly,
              targetVersion: p.updateVersion,
              releaseUrl: p.updateReleaseUrl,
              json: p.json
            })
            state.profiler.writeReport()
            return code
          },
          true
        )
      }
    : ({} as { readonly update: DeadLoader })),
  daemon: {
    start: daemonActionHandler(["daemon", "start"], "start"),
    status: daemonActionHandler(["daemon", "status"], "status"),
    stop: daemonActionHandler(["daemon", "stop"], "stop")
  },
  ps: daemonActionHandler(["ps"], "ps"),
  service: {
    $: serviceActionHandler(["service"], "status"),
    install: serviceActionHandler(["service", "install"], "install"),
    uninstall: serviceActionHandler(["service", "uninstall"], "uninstall"),
    start: serviceActionHandler(["service", "start"], "start"),
    stop: serviceActionHandler(["service", "stop"], "stop"),
    status: serviceActionHandler(["service", "status"], "status"),
    logs: serviceActionHandler(["service", "logs"], "logs")
  },
  pair: routeHandler(["pair"], async (p) => {
    const isZeratulPairAgent = Boolean(
      p.agent && ["zeratul", "psionic/zeratul", "agent/zeratul"].includes(p.agent.trim().toLowerCase())
    )
    const pairModel = p.model ?? (isZeratulPairAgent ? "psionic/zeratul" : undefined)
    return (await import("./modes/pairMode.ts")).runPairMode({
      cwd: p.cwd,
      daemonDir: p.daemonDir,
      port: p.daemonPort,
      mode: p.explicitMode ? p.executionMode : undefined,
      model: pairModel,
      baseUrl: p.baseUrl,
      executionStrategy: isZeratulPairAgent ? "zeratul-crafted" : undefined,
      permissionMode: p.permissionMode,
      reasoningEffort: p.reasoningEffort,
      extraUrls: p.pairExtraUrls,
      hostName: p.pairHostName,
      remote: p.pairRemote,
      revokeDeviceId: p.pairRevokeDeviceId,
      listDevices: p.pairListDevices,
      keepAwake: p.pairKeepAwake,
      once: p.pairOnce,
      json: p.json
    })
  }),
  attach: daemonActionHandler(["attach"], "attach"),
  logs: daemonActionHandler(["logs"], "logs"),
  stop: daemonActionHandler(["stop"], "stop-session"),
  respawn: daemonActionHandler(["respawn"], "respawn"),
  rm: daemonActionHandler(["rm"], "rm"),
  ...(typeof __PSIONIC_FEATURE_REMOTE__ !== "undefined" && __PSIONIC_FEATURE_REMOTE__
    ? {
        "self-hosted-runner": routeHandler(["self-hosted-runner"], async (p) => {
          const ctx = await prepareSessionContext(p, true)
          if (!ctx.ok) return ctx.code
          return (await import("./remote/runner.ts")).runSelfHostedRunnerCli({
            coordinatorUrl: p.runnerCoordinatorUrl,
            authToken: p.runnerAuthToken,
            mode: p.runnerMode,
            cwd: ctx.effectiveCwd,
            pollIntervalMs: p.runnerPollIntervalMs,
            once: p.runnerOnce,
            json: p.json
          })
        })
      }
    : ({} as { readonly "self-hosted-runner": DeadLoader }))
})

function buildCliEffect(
  rawArgv: ReadonlyArray<string>,
  state: { code: number; tuiActive: boolean; profiler: StartupProfiler }
) {
  const { strippedArgv: argv, perfBench, perfBenchOut } = extractPerfBenchArgs(rawArgv)
  if (perfBench && !process.env["PSIONIC_PERF_BENCH"]) {
    process.env["PSIONIC_PERF_BENCH"] = "1"
  }
  const formatter = CliOutput.defaultFormatter({
    inheritedFlags: "summary",
    globalFlags: "summary"
  })
  const presenter = CliOutput.layerPresenter({
    present: (ev) =>
      Effect.sync(() => {
        if (ev._tag === "Version")
          state.profiler.measureSync("version-fast-path", () => {
            process.stdout.write(`${formatVersion()}\n`)
          })
        else if (ev._tag === "Help")
          state.profiler.measureSync("help-fast-path", () => {
            process.stdout.write(`${formatter.formatHelpDoc(enrichSubcommandHelpDoc(ev.helpDoc))}\n`)
          })
        else if (ev._tag === "InvalidInvocation")
          process.stderr.write(`${ev.errors.map((e) => e.message).join("\n")}\n`)
        state.profiler.writeReport()
      })
  })
  return Effect.gen(function* () {
    if (
      typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" &&
      __PSIONIC_FEATURE_CLOUD__ &&
      process.env["OPENAGENTS_API_ORIGIN"]?.trim()
    ) {
      resolveOpenAgentsOrigin(process.env)
    }
    if (
      typeof __PSIONIC_FEATURE_TRACE_SELLER__ !== "undefined" &&
      __PSIONIC_FEATURE_TRACE_SELLER__ &&
      (argv[0] === "trace-seller" || (argv[0] === "--" && argv[1] === "trace-seller"))
    ) {
      const subArgs = argv[0] === "--" ? argv.slice(2) : argv.slice(1)
      state.code = yield* Effect.promise(async () =>
        (await import("#capabilities/trace-seller")).traceSellerCapabilities.runCliSubcommand(
          subArgs
        )
      )
      state.profiler.writeReport()
      return
    }
    const gatedError = checkGatedSubcommandError(argv)
    if (gatedError) {
      process.stderr.write(`${gatedError}\n`)
      state.profiler.writeReport()
      state.code = 2
      return
    }
    const hasNoDaemonFlag = argv.includes("--no-daemon")
    if (hasNoDaemonFlag) {
      process.env["PSIONIC_NO_DAEMON"] = "1"
    }
    const daemonAdjustedArgv = hasNoDaemonFlag
      ? argv.filter((tok) => tok !== "--no-daemon")
      : argv
    const normalizedRaw = state.profiler.measureSync("parse-args", () =>
      normalizeCliArgv(daemonAdjustedArgv)
    )
    const withStandalone =
      hasNoDaemonFlag &&
      (normalizedRaw.length === 0 || normalizedRaw[0]?.startsWith("-")) &&
      !normalizedRaw.includes("--standalone")
        ? [...normalizedRaw, "--standalone"]
        : normalizedRaw
    const normalized =
      withStandalone[0] === "models" && withStandalone[1] === "quickstart"
        ? ["models", "install", "quickstart", ...withStandalone.slice(2)]
        : withStandalone
    yield* Runtime.runWith(Commands, Handlers, {
      version: PSIONIC_CODE_VERSION,
      renderErrors: true
    })(normalized)
  }).pipe(
    Effect.provideService(CliRunState, {
      profiler: state.profiler,
      explicitDoubleDash: (argv[0] === "--" ? argv.slice(1) : argv).includes("--"),
      ...(perfBench ? { perfBench: true } : {}),
      ...(perfBenchOut !== undefined ? { perfBenchOut } : {}),
      setExitCode: (c) => {
        state.code = c
      },
      markTuiActive: () => {
        state.tuiActive = true
      }
    }),
    Effect.provide(
      Layer.mergeAll(
        presenter,
        CliConfig.layer({ builtIns: [GlobalFlag.Help, GlobalFlag.Version] })
      )
    )
  )
}

export async function main(argv: ReadonlyArray<string>): Promise<number> {
  const NodeServices = await import("@effect/platform-node/NodeServices")
  const state = { code: 0, tuiActive: false, profiler: new StartupProfiler() }
  const exit = await Effect.runPromiseExit(
    buildCliEffect(argv, state).pipe(Effect.provide(NodeServices.layer))
  )
  if (Exit.isFailure(exit)) {
    if (Cause.hasInterruptsOnly(exit.cause)) return 130
    if (CliError.isCliError(Cause.squash(exit.cause))) return 2
    process.stderr.write(`${Cause.pretty(exit.cause)}\n`)
    return 1
  }
  return state.code
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href

if (isDirectExecution) {
  if (
    typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" &&
    __PSIONIC_FEATURE_CLOUD__ &&
    process.env["OPENAGENTS_API_ORIGIN"]?.trim()
  ) {
    resolveOpenAgentsOrigin(process.env)
  }
  const rawArgs = process.argv.slice(2)
  if (
    rawArgs.length === 1 &&
    (rawArgs[0] === "--version" ||
      rawArgs[0] === "-v" ||
      rawArgs[0] === "--help" ||
      rawArgs[0] === "-h")
  ) {
    const profiler = new StartupProfiler()
    const fast = profiler.measureSync("parse-args", () => runCli(rawArgs))
    profiler.measureSync(
      rawArgs[0] === "--version" || rawArgs[0] === "-v" ? "version-fast-path" : "help-fast-path",
      () => {
        if (fast.stdout) process.stdout.write(fast.stdout)
        if (fast.stderr) process.stderr.write(fast.stderr)
      }
    )
    profiler.writeReport()
    process.exitCode = fast.exitCode
  } else {
    void Promise.all([
      import("@effect/platform-node/NodeRuntime"),
      import("@effect/platform-node/NodeServices")
    ]).then(([NodeRuntime, NodeServices]) => {
      const loggedArgs = redactCliArgsForLog(rawArgs)
      if (rawArgs.some((a) => a === "--perf-bench" || a.startsWith("--perf-bench-out"))) {
        process.env["PSIONIC_PERF_BENCH"] = "1"
      }
      const state = { code: 0, tuiActive: false, profiler: new StartupProfiler() }
      let terminated = false

      Effect.gen(function* () {
        yield* ShutdownDeadline.install()
        const onSigterm = (): void => {
          terminated = true
        }
        process.once("SIGTERM", onSigterm)
        const runFork = Effect.runForkWith(yield* Effect.context<never>())
        const onUncaught = (cause: Error, origin: string): void => {
          if (state.tuiActive) restoreTerminalSync()
          runFork(Effect.logError("uncaught exception", { cause, origin, args: loggedArgs }))
        }
        const onUnhandled = (cause: unknown): void => {
          runFork(Effect.logError("unhandled rejection", { cause, args: loggedArgs }))
        }
        process.on("uncaughtException", onUncaught)
        process.on("unhandledRejection", onUnhandled)
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            process.off("SIGTERM", onSigterm)
            process.off("uncaughtException", onUncaught)
            process.off("unhandledRejection", onUnhandled)
          })
        )
        yield* buildCliEffect(rawArgs, state)
      }).pipe(
        Effect.provide(NodeServices.layer),
        Effect.scoped,
        Effect.tapCause((cause) =>
          Effect.sync(() => {
            if (state.tuiActive) restoreTerminalSync()
            if (!Cause.hasInterruptsOnly(cause) && !CliError.isCliError(Cause.squash(cause)))
              process.stderr.write(`${Cause.pretty(cause)}\n`)
          })
        ),
        NodeRuntime.runMain({
          disableErrorReporting: true,
          teardown: (exit) => {
            const isCliErr =
              Exit.isFailure(exit) &&
              !Cause.hasInterruptsOnly(exit.cause) &&
              CliError.isCliError(Cause.squash(exit.cause))
            defaultTeardown(exit, (code) => {
              const status = isCliErr
                ? 2
                : code === 0
                  ? state.code || (process.exitCode ?? 0)
                  : code === 130 && terminated
                    ? 143
                    : code
              if (state.tuiActive && status !== 0) restoreTerminalSync()
              const exitNow = (): void => process.exit(status)
              if (process.stdout.writableLength > 0 || process.stderr.writableLength > 0) {
                setTimeout(exitNow, 250).unref?.()
                process.stdout.write("", () => {
                  process.stderr.write("", exitNow)
                })
              } else exitNow()
            })
          }
        })
      )
    })
  }
}
