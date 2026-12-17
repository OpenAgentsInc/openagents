#!/usr/bin/env bun
/**
 * Layer 8 — Cold-start CLI entrypoint for Psionic Code.
 *
 * Fast-paths (`--version`, `--help`) deliberately avoid importing heavy engine or OpenTUI
 * modules so startup latency stays near zero.
 */
import { pathToFileURL } from "node:url"
import type { ExecutionMode } from "./chat/provider.ts"
import {
  buildCliSettingsContext,
  formatHelp,
  formatVersion,
  isGatedRemoteSubcommand,
  matchesCliDebugFilter,
  parseCliArgs,
  resolveEffectiveSystemPrompt,
  writeCliDebugLog,
  type CliResult,
  type ParseCliArgsOptions,
  type ParsedCliArgs,
  type WriteCliDebugLogOptions
} from "./cliArgs.ts"
import { isWorkspaceTrustFeatureEnabled } from "./features.ts"
import { StartupProfiler } from "./telemetry/startupProfiler.ts"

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
      process.stderr.write(
        "Usage: psionic-code replay-policy --traces <file|dir> [--policy <file>] [--export-lora <file.jsonl>] [--export-nip-opt <file.json>] [--json]\n"
      )
      return 2
    }
    const fsMod = await import("node:fs")
    const { buildDefaultPolicyManifest, loadPolicyManifestFile } = await import(
      "./systemone/manifest.ts"
    )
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
    reasoningEffort: effectiveEffortFromEnvOrCli,
    subagentEffort: parsed.subagentEffort,
    permissionMode: parsed.permissionMode,
    dangerouslySkipPermissions: parsed.dangerouslySkipPermissions,
    allowDangerouslySkipPermissions: parsed.allowDangerouslySkipPermissions,
    tools: parsed.tools,
    additionalDirectories: parsed.addDirs,
    agent: parsed.agent,
    agents: parsed.agents,
    apiTimeoutMs: envOverrides.apiTimeoutMs,
    mcpServers: parsed.mcpServers,
    mcpConfigs: parsed.mcpConfigs,
    strictMcpConfig: parsed.strictMcpConfig,
    bare: parsed.bare,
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
