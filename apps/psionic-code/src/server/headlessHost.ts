/**
 * Layer 8 — Headless streaming print mode (`psionic-code -p "..."`).
 */
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import { tbenchCapabilities } from "#capabilities/tbench"
import type { ToolApprovalDecision, ToolApprovalRequest } from "../chat/permissions.ts"
import {
  DEFAULT_REASONING_EFFORT,
  ReasoningEffortProfile,
  readStoredPreferences
} from "../chat/preferences.ts"
import { ChatTurnEvent, resolveChatSelection, type ExecutionMode } from "../chat/provider.ts"
import {
  buildRsiStartPrompt,
  formatRsiScorecard,
  isInferenceOptimizationLoop,
  materializeRsiInferenceTheoryGate
} from "../chat/rsiMode.ts"
import { ChatSession } from "../chat/session.ts"
import {
  createSessionTranscript,
  loadSavedSession,
  openExistingSessionTranscript,
  type SessionTranscriptWriter
} from "../chat/transcript.ts"
import { writeCliDebugLog } from "../cliArgs.ts"
import { McpManager } from "../mcp/client.ts"
import { isProviderlessLocalSlashPrompt } from "../modes/setup/typesAndProgress.ts"
import { listAutoConnectablePluginMcpServerNames } from "../plugins/mcpLoader.ts"
import { acquireStandaloneHostMemoryGuardEffect } from "../runtime/hostMemoryGuard.ts"
import { SIGNAL_EXIT_CODES, ShutdownCoordinator, type ShutdownSignal } from "../runtime/shutdown.ts"
import { resolveWorkspaceTrustGate } from "../runtime/trust.ts"
import { loadPolicyManifestFile, type PolicyManifest } from "../systemone/manifest.ts"
import { detectSecretsOrPii } from "../systemone/router.ts"
import type {
  HeadlessBudgetAbortPhase,
  HeadlessBudgetState,
  HeadlessGoalBudgetState,
  HeadlessGoalPartialProgress
} from "../modes/streamJsonProtocol.ts"
import {
  HEADLESS_SCHEMA_VERSION,
  HeadlessControlChannel,
  StreamJsonInputReader,
  attachHeadlessSessionObservers,
  buildHeadlessWorktreeInfo,
  combinePromptWithStdin,
  createHeadlessEventEmitter,
  createObservingFetch,
  createSessionControlHandlers,
  dispatchHeadlessSlashCommandEffect,
  estimateUsageCostUsd,
  extractJsonFromModelOutput,
  finalizeHeadlessWorktree,
  formatHeadlessWorktreeNotice,
  installStdoutGuard,
  loadJsonSchemaInput,
  ndjsonSafeStringify,
  parseCanUseToolControlResponse,
  readPipedStdin,
  tryRunAttachedDaemonHeadlessTurn,
  validateJsonAgainstSchema,
  type HeadlessInputFormat,
  type HeadlessJsonResult,
  type HeadlessNdjsonEvent,
  type HeadlessOutputFormat,
  type HeadlessRunOptions,
  type HeadlessSessionObserversHandle,
  type HeadlessSlashDispatchResult,
  type HeadlessUsage,
  type HeadlessWorktreeInfo
} from "./headless/observersAndSlash.ts"
import { tryRefusePreflightBudgetOffline } from "./headless/preflightBudget.ts"
import { ANALYSIS_MODEL_NEON, analyzeSessionTurn } from "./analysisMode.ts"

export * from "./headless/observersAndSlash.ts"

const runHeadlessBoundary = Effect.runPromiseWith(Context.empty())

export async function runHeadlessPrompt(options: HeadlessRunOptions): Promise<number> {
  const inputFormat: HeadlessInputFormat = options.inputFormat ?? "text"
  const isBidirectional = inputFormat === "stream-json"
  const outputFormat: HeadlessOutputFormat =
    options.outputFormat ?? (options.json || isBidirectional ? "stream-json" : "text")
  const isStreamJson = outputFormat === "stream-json"
  const isJsonEnvelope = outputFormat === "json"
  const isMachineOutput = isStreamJson || isJsonEnvelope
  const includePartialMessages = options.includePartialMessages !== false
  const includeHookEvents = options.includeHookEvents === true

  const rawWriteStderr = options.writeStderr ?? ((chunk: string) => process.stderr.write(chunk))
  const stdoutGuard =
    isMachineOutput && options.enableStdoutGuard !== false
      ? installStdoutGuard({
          writeProtocol: options.writeStdout,
          onDiverted: options.writeStderr ? rawWriteStderr : undefined
        })
      : undefined

  const writeStdout = stdoutGuard
    ? stdoutGuard.writeProtocol
    : (options.writeStdout ?? ((chunk: string) => process.stdout.write(chunk)))
  const writeStderr = rawWriteStderr

  const emitNdjson = (event: HeadlessNdjsonEvent): void => {
    writeStdout(`${ndjsonSafeStringify(event)}\n`)
  }

  const eventEmitter = createHeadlessEventEmitter({
    emit: emitNdjson,
    includePartialMessages,
    includeHookEvents
  })

  const emitJsonEnvelope = (envelope: HeadlessJsonResult): void => {
    writeStdout(`${ndjsonSafeStringify(envelope)}\n`)
  }

  let finalizedWorktreeInfo: HeadlessWorktreeInfo | undefined
  const resolveWorktreeOnExit = (exitCode: number): HeadlessWorktreeInfo | undefined => {
    if (!options.worktree) return undefined
    if (!finalizedWorktreeInfo) {
      finalizedWorktreeInfo = finalizeHeadlessWorktree(options.worktree, {
        cleanup: options.worktreeCleanup,
        exitCode
      })
    }
    return finalizedWorktreeInfo
  }

  const emitEarlyError = (
    exitCode: number,
    error: string,
    stopReason: string,
    provider: string,
    model: string
  ): number => {
    const wtInfo = resolveWorktreeOnExit(exitCode)
    if (isJsonEnvelope) {
      emitJsonEnvelope({
        schemaVersion: HEADLESS_SCHEMA_VERSION,
        ok: false,
        exitCode,
        sessionId: "",
        provider,
        model,
        text: "",
        turns: 0,
        usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        estimatedCostUsd: 0,
        ...(wtInfo !== undefined ? { worktree: wtInfo } : {}),
        stopReason,
        error
      })
    } else if (isStreamJson) {
      emitNdjson({
        schemaVersion: HEADLESS_SCHEMA_VERSION,
        type: "error",
        message: error,
        exitCode
      })
    } else {
      writeStderr(`${error}\n`)
      if (wtInfo !== undefined) writeStderr(formatHeadlessWorktreeNotice(wtInfo))
    }
    return exitCode
  }

  try {
    const effectiveCwd = options.cwd ?? process.cwd()
    writeCliDebugLog(
      "headless",
      `starting headless run outputFormat=${outputFormat} inputFormat=${inputFormat} cwd=${effectiveCwd}`,
      { headless: true, writeStderr }
    )

    let stdinText = options.stdinText
    if (!isBidirectional && stdinText === undefined && options.stdinStream !== undefined) {
      stdinText = await readPipedStdin({
        stream: options.stdinStream,
        isTTY: false,
        readinessTimeoutMs: options.stdinReadinessTimeoutMs
      })
    }
    const combinedPrompt = combinePromptWithStdin(options.prompt, stdinText)

    if (options.mode === "cloud" && combinedPrompt.trim().length > 0) {
      const preflightSecretHits = detectSecretsOrPii(combinedPrompt)
      if (preflightSecretHits.length > 0) {
        return emitEarlyError(
          1,
          `Blocked cloud egress: prompt/context contains secrets_or_pii (${preflightSecretHits.join(", ")}).`,
          "blocked_cloud_egress",
          "openagents",
          options.model ?? "openagents/pq4a"
        )
      }
    }

    const canRouteViaDaemon =
      options.server !== undefined ||
      (options.standalone !== true &&
        options.mode === undefined &&
        options.fetchImpl === undefined &&
        !isBidirectional &&
        options.jsonSchema === undefined &&
        options.goal === undefined &&
        options.rsi === undefined &&
        options.mcpManager === undefined &&
        options.mcpServers === undefined &&
        options.hooks === undefined &&
        options.maxBudgetUsd === undefined &&
        options.maxTurns === undefined &&
        options.policyPath === undefined &&
        options.appendSystemPrompt === undefined &&
        options.bare !== true &&
        !(options.allowedTools && options.allowedTools.length > 0) &&
        !(options.disallowedTools && options.disallowedTools.length > 0) &&
        options.tools === undefined &&
        !combinedPrompt.trim().startsWith("/"))

    if (canRouteViaDaemon && combinedPrompt.trim().length > 0) {
      const daemonOutcome = await tryRunAttachedDaemonHeadlessTurn({
        prompt: combinedPrompt,
        cwd: effectiveCwd,
        worktree: options.worktree,
        worktreeCleanup: options.worktreeCleanup,
        server: options.server,
        token: options.token,
        standalone: options.standalone,
        serviceFile: options.serviceFile,
        daemonDir: options.daemonDir,
        sessionId: options.sessionId,
        resumeSessionId: options.resumeSessionId,
        model: options.model,
        baseUrl: options.baseUrl,
        systemPrompt: options.systemPrompt,
        permissionMode: options.permissionMode,
        reasoningEffort: options.reasoningEffort,
        profile: options.profile,
        analysis: options.analysis,
        outputFormat,
        eventEmitter,
        emitNdjson,
        emitJsonEnvelope,
        writeStdout,
        writeStderr,
        estimateCost: (inTok, outTok, mdl) =>
          options.estimateCostUsd
            ? options.estimateCostUsd({ inputTokens: inTok, outputTokens: outTok, model: mdl })
            : estimateUsageCostUsd(inTok, outTok, mdl),
        signal: options.signal
      })
      if (daemonOutcome.handled) {
        return daemonOutcome.exitCode
      }
    }

    const releaseStandaloneMemGuard = await runHeadlessBoundary(
      acquireStandaloneHostMemoryGuardEffect({ homeDir: options.homeDir })
    )
    try {

    let loadedJsonSchema:
      | { readonly schema: Record<string, unknown>; readonly rawSchemaJson: string }
      | undefined
    if (options.jsonSchema !== undefined) {
      const parsedSchema = loadJsonSchemaInput(options.jsonSchema, effectiveCwd)
      if (!parsedSchema.ok) {
        return emitEarlyError(2, parsedSchema.error, "invalid_schema", "", options.model ?? "")
      }
      loadedJsonSchema = {
        schema: parsedSchema.schema,
        rawSchemaJson: parsedSchema.rawSchemaJson
      }
    }

    const formatPromptWithSchema = (prompt: string): string =>
      loadedJsonSchema
        ? `${prompt}\n\nCall \`synthetic_output\` with arguments matching this JSON Schema, or respond ONLY with a single valid JSON value conforming strictly to this JSON Schema (no markdown fences or commentary):\n${loadedJsonSchema.rawSchemaJson}`
        : prompt

    const allowDeferredEndpointForSlash =
      options.allowSlashCommands !== false &&
      !options.goal &&
      !options.rsi &&
      combinedPrompt.trim().startsWith("/")

    const storedPrefs = readStoredPreferences(options.homeDir)
    const reasoningEffort: ReasoningEffortProfile =
      options.reasoningEffort ?? storedPrefs?.reasoningEffort ?? DEFAULT_REASONING_EFFORT
    const subagentModel = options.subagentModel ?? storedPrefs?.subagentModel
    const rawSubagentEffort =
      options.subagentEffort === "inherit"
        ? undefined
        : (options.subagentEffort ?? storedPrefs?.subagentEffort)
    const decodedSubagentEffort =
      rawSubagentEffort !== undefined
        ? Schema.decodeUnknownOption(ReasoningEffortProfile)(rawSubagentEffort)
        : Option.none()
    const subagentEffort = Option.isSome(decodedSubagentEffort)
      ? decodedSubagentEffort.value
      : undefined

    let loadedPolicyManifest: PolicyManifest | undefined
    if (options.policyPath) {
      const loaded = loadPolicyManifestFile(options.policyPath)
      if (!loaded.ok) {
        return emitEarlyError(2, loaded.error, "error", "", options.model ?? "")
      }
      loadedPolicyManifest = loaded.manifest
    }

    const trustGate = await resolveWorkspaceTrustGate(effectiveCwd, {
      homeDir: options.homeDir,
      trustWorkspaceFlag: options.trustWorkspace,
      headless: true
    })
    const effectiveTrustedWorkspace =
      options.enforceWorkspaceTrust === false ? true : trustGate.trusted

    const persistentMode =
      options.persistent === true || options.goal !== undefined || options.rsi !== undefined
    const maxTurnsCap =
      options.maxTurns !== undefined && Number.isFinite(options.maxTurns) && options.maxTurns > 0
        ? Math.floor(options.maxTurns)
        : undefined
    const maxBudgetUsdCap =
      options.maxBudgetUsd !== undefined &&
      Number.isFinite(options.maxBudgetUsd) &&
      options.maxBudgetUsd > 0
        ? options.maxBudgetUsd
        : undefined

    const resumeTarget =
      options.resumeSessionId && options.resumeSessionId.trim().length > 0
        ? options.resumeSessionId.trim()
        : options.continueSession === true
          ? "latest"
          : undefined
    const atifResumeFile = resumeTarget
      ? (await import("../chat/atif.ts")).resolveAtifFilePath(
          resumeTarget,
          effectiveCwd,
          options.homeDir
        )
      : undefined
    const loadedSession = atifResumeFile
      ? (await import("../chat/atif.ts")).importAtifFile(atifResumeFile)
      : resumeTarget
        ? loadSavedSession(resumeTarget, {
            cwd: effectiveCwd,
            homeDir: options.homeDir
          })
        : undefined

    const effectiveAppendSystemPrompt =
      options.appendSystemPrompt ?? process.env["PSIONIC_APPEND_SYSTEM_PROMPT"]
    const normalizedExplicitSystemPrompt =
      options.systemPrompt !== undefined &&
      effectiveAppendSystemPrompt !== undefined &&
      effectiveAppendSystemPrompt.length > 0 &&
      options.systemPrompt.endsWith(`\n\n${effectiveAppendSystemPrompt}`)
        ? options.systemPrompt.slice(0, -`\n\n${effectiveAppendSystemPrompt}`.length)
        : options.systemPrompt

    const sharedSessionInitOptions = {
      reasoningEffort,
      subagentModel,
      subagentEffort,
      permissionMode: options.permissionMode,
      persistentMode,
      coordinatorMode: options.coordinatorMode === true,
      maxGoalContinuations: options.maxContinuations,
      maxToolRounds: options.maxToolRounds,
      homeDir: options.homeDir,
      memoryDir: options.memoryDir,
      enableCodeMode: options.enableCodeMode,
      persistGoal: options.rsi !== undefined && options.persistRsi !== false,
      policyManifest: loadedPolicyManifest,
      decisionSettings: options.decisionSettings,
      trustedWorkspace: effectiveTrustedWorkspace,
      managedSettingsPath: options.managedSettingsPath,
      scrubEnv: options.scrubEnv,
      envAllowlist: options.envAllowlist,
      hooks: options.hooks,
      ...(options.bare !== undefined ? { bare: options.bare } : {}),
      ...(options.allowedTools || options.disallowedTools
        ? {
            cliSettingsFlags: {
              ...(options.allowedTools ? { allowedTools: [...options.allowedTools] } : {}),
              ...(options.disallowedTools
                ? { disallowedTools: [...options.disallowedTools] }
                : {})
            }
          }
        : {}),
      ...(effectiveAppendSystemPrompt !== undefined
        ? { appendSystemPrompt: effectiveAppendSystemPrompt }
        : {}),
      ...(loadedJsonSchema ? { jsonSchema: loadedJsonSchema.schema } : {}),
      ...(options.sessionName ? { sessionName: options.sessionName } : {}),
      headless: true
    }

    // Issue #15033: Evaluate `--max-budget-usd` pre-flight refusal locally BEFORE
    // `resolveChatSelection(...)` so impossible budgets open 0 network connections
    // (no `/api/v1/models` catalog fetch or `/api/auth/refresh` to `openagents.com`).
    if (
      maxBudgetUsdCap !== undefined &&
      !isBidirectional &&
      !allowDeferredEndpointForSlash &&
      !options.rsi &&
      (combinedPrompt.trim().length > 0 || options.goal !== undefined)
    ) {
      const refusedOffline = await tryRefusePreflightBudgetOffline({
        options,
        effectiveCwd,
        combinedPrompt,
        maxBudgetUsdCap,
        maxTurnsCap,
        loadedJsonSchema,
        loadedSession,
        normalizedExplicitSystemPrompt,
        sessionInitOptions: sharedSessionInitOptions,
        formatPromptWithSchema,
        isJsonEnvelope,
        isStreamJson,
        emitJsonEnvelope,
        emitNdjson,
        writeStderr,
        resolveWorktreeOnExit
      })
      if (refusedOffline) {
        return 1
      }
    }

    const skipEagerEndpointForProviderlessSlash =
      allowDeferredEndpointForSlash &&
      !isBidirectional &&
      isProviderlessLocalSlashPrompt(combinedPrompt) &&
      (options.bare === true ||
        (!options.model &&
          !options.baseUrl &&
          options.fetchImpl === undefined &&
          !/^\/(?:status|model|models|local-models)(?:\s|$)/i.test(combinedPrompt.trim())))

    const resolved = skipEagerEndpointForProviderlessSlash
      ? ({
          ok: false as const,
          error: { message: "No chat-capable inference endpoint configured." }
        } as const)
      : await runHeadlessBoundary(
          resolveChatSelection({
            mode: options.mode,
            baseUrl: options.baseUrl,
            model: options.model,
            executionStrategy: options.executionStrategy,
            apiKey: options.apiKey,
            homeDir: options.homeDir,
            fetchImpl: options.fetchImpl
          }).pipe(
            Effect.match({
              onSuccess: (selection) => ({ ok: true as const, selection }),
              onFailure: (error) => ({ ok: false as const, error })
            })
          )
        )

    let deferredEndpointError: string | undefined
    if (!resolved.ok && !allowDeferredEndpointForSlash) {
      return emitEarlyError(1, resolved.error.message, "error", "", options.model ?? "")
    }
    if (!resolved.ok) {
      deferredEndpointError = resolved.error.message
    }

    const { endpoint, catalog, cloudAuth, mode } = resolved.ok
      ? resolved.selection
      : {
          mode: (options.mode ?? "local") as ExecutionMode,
          endpoint: {
            provider: "psionic",
            protocol: "openai" as const,
            baseUrl: "http://127.0.0.1:8093/v1",
            model: "unconfigured"
          },
          catalog: [],
          cloudAuth: undefined
        }

    const persistEnabled =
      options.noSessionPersistence !== true && process.env["PSIONIC_NO_SESSION_PERSISTENCE"] !== "1"
    const transcript: SessionTranscriptWriter | undefined = !persistEnabled
      ? undefined
      : loadedSession && !atifResumeFile && options.forkSession !== true
        ? openExistingSessionTranscript(
            loadedSession.summary.filePath,
            loadedSession.summary.sessionId
          )
        : createSessionTranscript({
            cwd: effectiveCwd,
            endpoint,
            homeDir: options.homeDir,
            sessionId: options.sessionId
          })

    const session = new ChatSession(
      endpoint,
      normalizedExplicitSystemPrompt,
      catalog,
      mode,
      cloudAuth,
      undefined,
      effectiveCwd,
      transcript,
      sharedSessionInitOptions
    )

    if (loadedJsonSchema) {
      session.setToolSurfaceMode("all")
    }

    writeCliDebugLog(
      "session",
      `initialized headless session id=${String(session.getSessionId())} provider=${endpoint.provider} model=${endpoint.model} persist=${persistEnabled}`,
      { headless: true, writeStderr }
    )

    if (loadedSession) {
      session.restoreLoadedSession(loadedSession, transcript)
    }
    const initialModelRounds = session.getExecutedModelRounds()

    const computeCostUsd = (inputTokens: number, outputTokens: number): number => {
      const activeModel = session.getEndpoint().model
      return options.estimateCostUsd
        ? options.estimateCostUsd({
            inputTokens,
            outputTokens,
            model: activeModel
          })
        : estimateUsageCostUsd(inputTokens, outputTokens, activeModel)
    }

    const getCurrentUsageAndCost = (): {
      readonly usage: HeadlessUsage
      readonly estimatedCostUsd: number
    } => {
      const stats = session.getExportStats()
      const usage: HeadlessUsage = {
        inputTokens: stats.totalInputTokens,
        outputTokens: stats.totalOutputTokens,
        totalTokens: stats.totalInputTokens + stats.totalOutputTokens
      }
      const delegatedUsd = session.getDelegationHost?.()?.getSessionSpentUsd?.() ?? 0
      const baseCostUsd = computeCostUsd(stats.totalInputTokens, stats.totalOutputTokens)
      return {
        usage,
        estimatedCostUsd: Number((baseCostUsd + Math.max(0, delegatedUsd)).toFixed(6))
      }
    }

    const tbenchController = tbenchCapabilities.tbenchEnabled
      ? tbenchCapabilities.createTBenchController({
          onBindContainer: (binding) => session.bindContainer(binding),
          onUnbindContainer: () => session.unbindContainer()
        })
      : undefined
    let pendingBenchAutoVerify = false

    const autoPluginMcpServers: ReadonlyArray<string> =
      options.mcpServers === false
        ? []
        : listAutoConnectablePluginMcpServerNames(session.getPluginRuntime().getAdmittedEntries(), {
            homeDir: options.homeDir
          })
    const requestedMcpServers: ReadonlyArray<string> =
      options.mcpServers === true
        ? ["all"]
        : Array.isArray(options.mcpServers)
          ? options.mcpServers.map((s) => s.trim()).filter((s) => s.length > 0)
          : autoPluginMcpServers
    const mcpManager =
      options.mcpManager ??
      (requestedMcpServers.length > 0
        ? new McpManager({
            cwd: effectiveCwd,
            homeDir: options.homeDir,
            fetchImpl: options.mcpFetchImpl,
            trustedWorkspace: effectiveTrustedWorkspace,
            scrubEnv: session.isSubprocessEnvScrubbed(),
            envAllowlist: session.getSubprocessEnvAllowlist()
          })
        : undefined)

    let initialPrompt = combinedPrompt
    if (options.goal) {
      const created = session.getGoalStore().createGoal(options.goal, options.goalBudget)
      initialPrompt =
        combinedPrompt.trim().length > 0 && combinedPrompt.trim() !== options.goal.trim()
          ? `${combinedPrompt.trim()}\n\n<goal_objective>\n${created.objective}\n</goal_objective>`
          : `Pursue and verify the following thread goal until every requirement is proven complete, then call \`update_goal({ status: "complete" })\`:\n\n<goal_objective>\n${created.objective}\n</goal_objective>`
    } else if (options.rsi) {
      const created = session.getRsiStore().createLoop({
        objective: options.rsi,
        mode: options.rsiCloud ? "cloud" : "local",
        benchmarkCmd: options.rsiBench,
        capUsdMicros: options.rsiCapUsdMicros,
        tokenBudget: options.goalBudget
      })
      if (created.mode === "local" && isInferenceOptimizationLoop(created)) {
        const ep = session.getEndpoint()
        const gated = await materializeRsiInferenceTheoryGate({
          store: session.getRsiStore(),
          loop: created,
          cwd: session.getCwd(),
          baseUrl: ep.provider.startsWith("psionic") ? ep.baseUrl : undefined,
          fetchImpl: options.fetchImpl
        })
        initialPrompt = gated.prompt
      } else {
        initialPrompt = buildRsiStartPrompt(created)
      }
    }

    if (loadedJsonSchema && initialPrompt.trim().length > 0) {
      initialPrompt = formatPromptWithSchema(initialPrompt)
    }

    const turnFetch: typeof fetch | undefined = isStreamJson
      ? createObservingFetch(options.fetchImpl ?? globalThis.fetch, eventEmitter, () => {
          const ep = session.getEndpoint()
          return { provider: ep.provider, model: ep.model }
        })
      : options.fetchImpl

    const processAbort = new AbortController()
    let activeTurnAbort: AbortController | undefined
    let activeTurnInterruptedByControl = false
    let receivedSignal: ShutdownSignal | undefined
    const abortAll = (): void => {
      processAbort.abort()
      activeTurnAbort?.abort()
    }
    const onExternalAbort = (): void => {
      abortAll()
    }
    if (options.signal) {
      if (options.signal.aborted) {
        abortAll()
      } else {
        options.signal.addEventListener("abort", onExternalAbort, { once: true })
      }
    }
    const shutdownCoordinator = new ShutdownCoordinator({ timeoutMs: 2_500 })
    shutdownCoordinator.register("headless-abort", () => {
      abortAll()
    })
    shutdownCoordinator.register("headless-corpus-remove", () => session.disposeCorpus())
    if (mcpManager) {
      shutdownCoordinator.register("headless-mcp-disconnect", () => {
        mcpManager.disconnectAll()
      })
    }
    const removeSignalHandlers =
      options.installSignalHandlers !== false
        ? shutdownCoordinator.installSignalHandlers(
            ["SIGINT", "SIGTERM", "SIGHUP"],
            (_code, sig) => {
              receivedSignal = sig
              abortAll()
            }
          )
        : undefined

    let observers: HeadlessSessionObserversHandle | undefined
    let controlChannel: HeadlessControlChannel | undefined
    let streamReader: StreamJsonInputReader | undefined
    const inFlightControlTasks = new Set<Promise<void>>()

    let currentPrompt: string | undefined = isBidirectional ? undefined : initialPrompt
    let wroteText = false
    let turnsExecuted = 0
    let lastTurnText = ""
    let structuredOutput: unknown = undefined
    let schemaRepairAttempts = 0
    let terminalStopReason = "end_turn"
    const maxSchemaRetries = Math.max(0, Math.floor(options.maxSchemaRetries ?? 2))
    const goalTokenBudget =
      options.goal &&
      options.goalBudget !== undefined &&
      Number.isFinite(options.goalBudget) &&
      options.goalBudget > 0
        ? Math.round(options.goalBudget)
        : undefined
    const getExecutedModelRoundsThisRun = (): number =>
      Math.max(0, session.getExecutedModelRounds() - initialModelRounds)
    const getUsedTurnsForCap = (): number =>
      Math.max(turnsExecuted, getExecutedModelRoundsThisRun())
    const getReportedTurns = (): number =>
      options.goal || options.rsi || maxTurnsCap !== undefined
        ? Math.max(turnsExecuted, getExecutedModelRoundsThisRun())
        : turnsExecuted

    const isTurnAbortError = (message: string): boolean =>
      /\b(?:operation was aborted|aborted|abortError|cancelled)\b/i.test(message) &&
      !/stream interrupted before completion/i.test(message)

    const buildGoalPartialProgress = (): HeadlessGoalPartialProgress | undefined => {
      const activeGoal = session.getGoalStore().getGoal()
      if (!activeGoal) return undefined
      const { usage } = getCurrentUsageAndCost()
      return {
        goalId: activeGoal.goalId,
        goalStatus: activeGoal.status,
        objective: activeGoal.objective,
        roundsCompleted: getReportedTurns(),
        modifiedFiles: [...session.getGoalStore().getRecordedModifiedFiles()],
        passingChecks: [...session.getGoalStore().getGateCache().listPassingCommands()],
        tokensUsed: Math.max(activeGoal.tokensUsed, usage.totalTokens),
        ...(activeGoal.tokenBudget !== undefined ? { tokenBudget: activeGoal.tokenBudget } : {}),
        ...(activeGoal.verificationGaps && activeGoal.verificationGaps.length > 0
          ? { verificationGaps: activeGoal.verificationGaps }
          : {})
      }
    }

    const unsubGoalVerificationRejected = options.goal
      ? session.getGoalStore().subscribeVerificationRejected((ev) => {
          if (isStreamJson) {
            emitNdjson({
              schemaVersion: HEADLESS_SCHEMA_VERSION,
              type: "goal_verification_rejected",
              goalId: ev.goalId,
              preview: ev.preview,
              reason: ev.message,
              gaps: ev.gaps
            })
          } else if (outputFormat === "text") {
            writeStderr(`[goal verification rejected: ${ev.message}]\n`)
          }
        })
      : undefined

    const emitTerminalResult = (input: {
      readonly ok: boolean
      readonly exitCode: number
      readonly text: string
      readonly stopReason: string
      readonly error?: string | undefined
      readonly includeStructuredOutput?: boolean | undefined
      readonly emitNdjsonError?: boolean | undefined
      readonly emitNdjsonResult?: boolean | undefined
      readonly useActiveEndpoint?: boolean | undefined
      readonly budgetExceeded?: boolean | undefined
      readonly budgetEstimatedUsd?: number | undefined
      readonly budgetAbortedAt?: HeadlessBudgetAbortPhase | undefined
      readonly goalBudgetExceeded?: boolean | undefined
      readonly partialProgress?: HeadlessGoalPartialProgress | undefined
    }): void => {
      const { usage, estimatedCostUsd } = getCurrentUsageAndCost()
      const ep = input.useActiveEndpoint ? session.getEndpoint() : endpoint
      const reportedTurns = getReportedTurns()
      const extraStructured =
        input.includeStructuredOutput && structuredOutput !== undefined ? { structuredOutput } : {}
      const extraError = input.error !== undefined ? { error: input.error } : {}
      const budgetState: HeadlessBudgetState | undefined =
        maxBudgetUsdCap !== undefined
          ? {
              maxUsd: maxBudgetUsdCap,
              spentUsd: estimatedCostUsd,
              ...(input.budgetEstimatedUsd !== undefined
                ? { estimatedUsd: input.budgetEstimatedUsd }
                : {}),
              exceeded: input.budgetExceeded ?? estimatedCostUsd > maxBudgetUsdCap,
              ...(input.budgetAbortedAt !== undefined ? { abortedAt: input.budgetAbortedAt } : {})
            }
          : undefined
      const extraBudget = budgetState !== undefined ? { budget: budgetState } : {}
      const wtInfo = resolveWorktreeOnExit(input.exitCode)
      const extraWorktree = wtInfo !== undefined ? { worktree: wtInfo } : {}
      const activeGoalForBudget = session.getGoalStore().getGoal()
      const goalBudgetState: HeadlessGoalBudgetState | undefined =
        goalTokenBudget !== undefined
          ? {
              maxTokens: goalTokenBudget,
              usedTokens: Math.max(usage.totalTokens, activeGoalForBudget?.tokensUsed ?? 0),
              exceeded:
                input.goalBudgetExceeded ??
                (activeGoalForBudget?.status === "budget_limited" ||
                  (activeGoalForBudget?.status !== "complete" &&
                    Math.max(usage.totalTokens, activeGoalForBudget?.tokensUsed ?? 0) >=
                      goalTokenBudget))
            }
          : undefined
      const extraGoalBudget = goalBudgetState !== undefined ? { goalBudget: goalBudgetState } : {}
      const extraPartialProgress =
        input.partialProgress !== undefined ? { partialProgress: input.partialProgress } : {}
      const standaloneAnalysis = options.analysis
        ? analyzeSessionTurn(
            {
              sessionId: String(session.getSessionId()),
              turnNumber: Math.max(1, reportedTurns),
              prompt: combinedPrompt,
              assistantText: input.text,
              model: ep.model,
              provider: ep.provider,
              cwd: effectiveCwd,
              inputTokens: usage.inputTokens,
              outputTokens: usage.outputTokens,
              gaCostUsd: input.budgetEstimatedUsd ?? estimatedCostUsd,
              transcriptPath: session.getTranscriptPath()
            },
            { enabled: true, model: ANALYSIS_MODEL_NEON, autoOnAnomaly: false }
          )
        : undefined
      if (isJsonEnvelope) {
        emitJsonEnvelope({
          schemaVersion: HEADLESS_SCHEMA_VERSION,
          ok: input.ok,
          exitCode: input.exitCode,
          sessionId: String(session.getSessionId()),
          provider: ep.provider,
          model: ep.model,
          text: input.text,
          ...extraStructured,
          turns: reportedTurns,
          usage,
          estimatedCostUsd: input.budgetEstimatedUsd ?? estimatedCostUsd,
          ...extraBudget,
          ...extraWorktree,
          ...extraGoalBudget,
          ...extraPartialProgress,
          ...(options.profile !== undefined ? { profile: options.profile } : {}),
          ...(standaloneAnalysis !== undefined ? { analysis: standaloneAnalysis } : {}),
          stopReason: input.stopReason,
          ...extraError
        })
      } else if (isStreamJson) {
        if (input.emitNdjsonError && input.error !== undefined) {
          emitNdjson({
            schemaVersion: HEADLESS_SCHEMA_VERSION,
            type: "error",
            message: input.error,
            exitCode: input.exitCode
          })
        }
        if (input.emitNdjsonResult !== false) {
          emitNdjson({
            schemaVersion: HEADLESS_SCHEMA_VERSION,
            type: "result",
            ok: input.ok,
            exitCode: input.exitCode,
            sessionId: String(session.getSessionId()),
            text: input.text,
            ...extraStructured,
            turns: reportedTurns,
            usage,
            estimatedCostUsd,
            ...extraBudget,
            ...extraWorktree,
            ...extraGoalBudget,
            ...extraPartialProgress,
            stopReason: input.stopReason,
            ...extraError
          })
        }
      }
    }

    const emitAbortedAndReturn = (abortDetail?: string): number => {
      const code = receivedSignal ? SIGNAL_EXIT_CODES[receivedSignal] : 130
      const activeGoal = session.getGoalStore().getGoal()
      if (
        activeGoal &&
        (activeGoal.status === "active" || activeGoal.status === "pending_verification")
      ) {
        session.getGoalStore().setStatus("paused", abortDetail ?? "Aborted mid-goal")
      }
      const activeRsi = session.getRsiStore().getLoop()
      if (activeRsi && activeRsi.status === "active") {
        session.getRsiStore().setStatus("paused")
      }
      const partialProgress = buildGoalPartialProgress()
      const errMsg = abortDetail ?? `Aborted (${receivedSignal ?? "ABORT"})`
      if (isStreamJson) {
        emitNdjson({
          schemaVersion: HEADLESS_SCHEMA_VERSION,
          type: "aborted",
          signal: receivedSignal ?? "ABORT",
          exitCode: code,
          ...(partialProgress !== undefined ? { partialProgress } : {})
        })
        if (partialProgress !== undefined) {
          emitTerminalResult({
            ok: false,
            exitCode: code,
            text: lastTurnText,
            stopReason: "aborted",
            error: errMsg,
            partialProgress,
            useActiveEndpoint: true
          })
        }
      } else if (isJsonEnvelope) {
        emitTerminalResult({
          ok: false,
          exitCode: code,
          text: lastTurnText,
          stopReason: "aborted",
          error: errMsg,
          partialProgress,
          useActiveEndpoint: true
        })
      } else {
        const progressNote =
          partialProgress !== undefined
            ? ` Partial progress preserved (${partialProgress.roundsCompleted} round(s), ${partialProgress.modifiedFiles.length} modified file(s), ${partialProgress.passingChecks.length} passing check(s)).`
            : ""
        writeStderr(`\nAborted${receivedSignal ? ` (${receivedSignal})` : ""}.${progressNote}\n`)
        const wtInfo = resolveWorktreeOnExit(code)
        if (wtInfo !== undefined) writeStderr(formatHeadlessWorktreeNotice(wtInfo))
      }
      return code
    }

    try {
      const connectedMcpServers: Array<string> = []
      if (mcpManager) {
        session.attachMcpManager(mcpManager)
        const connectAll = requestedMcpServers.some((s) => s.toLowerCase() === "all" || s === "*")
        const targetNames = connectAll
          ? mcpManager
              .listServers()
              .filter((s) => !s.spec.disabled)
              .map((s) => s.spec.name)
          : requestedMcpServers

        for (const serverName of targetNames) {
          const res = await mcpManager.connectServer(serverName)
          if (res.ok) {
            connectedMcpServers.push(serverName)
          } else if (isStreamJson) {
            emitNdjson({
              schemaVersion: HEADLESS_SCHEMA_VERSION,
              type: "mcp_connect",
              server: serverName,
              ok: false,
              message: res.message
            })
          } else {
            writeStderr(`[mcp] ${res.message}\n`)
          }
        }

        const mcpTools = mcpManager.getWorkspaceTools()
        if (mcpTools.length > 0) {
          session.setDynamicTools(mcpTools)
        }
      }

      const requestedPermissionPromptTool = options.permissionPromptTool?.trim()
      if (requestedPermissionPromptTool && requestedPermissionPromptTool.length > 0) {
        const connectedMcpTools = mcpManager?.getWorkspaceTools() ?? []
        const hasMatchingMcpTool = connectedMcpTools.some(
          (tool) => tool.name === requestedPermissionPromptTool
        )
        if (!hasMatchingMcpTool) {
          const availableDetail =
            connectedMcpTools.length > 0
              ? `Available connected MCP tools: ${connectedMcpTools.map((tool) => tool.name).join(", ")}.`
              : "No MCP tools are connected (configure an MCP server with --mcp-config or --mcp <server>)."
          return emitEarlyError(
            2,
            `Unknown --permission-prompt-tool '${requestedPermissionPromptTool}': no matching connected MCP tool found. ${availableDetail}`,
            "invalid_permission_prompt_tool",
            endpoint.provider,
            endpoint.model
          )
        }
      }

      if (isStreamJson) {
        observers = attachHeadlessSessionObservers(session, eventEmitter)
        const activeGoal = session.getGoalStore().getGoal()
        const activeRsi = session.getRsiStore().getLoop()
        emitNdjson({
          schemaVersion: HEADLESS_SCHEMA_VERSION,
          type: "session",
          sessionId: String(session.getSessionId()),
          provider: endpoint.provider,
          model: endpoint.model,
          subagentModel: session.getSubagentModel() ?? "inherit",
          subagentEffort: session.getSubagentEffort() ?? "inherit",
          persistentMode: session.isPersistentMode(),
          goal: activeGoal ?? null,
          rsi: activeRsi ?? null,
          baseUrl: endpoint.baseUrl,
          reasoningEffort,
          policyManifestDigest: session.getPolicyManifest().manifestDigest,
          workspaceTrusted: effectiveTrustedWorkspace,
          ...(isBidirectional ? { inputFormat } : {}),
          ...(options.includePartialMessages !== undefined ? { includePartialMessages } : {}),
          ...(includeHookEvents ? { includeHookEvents } : {}),
          ...(mcpManager
            ? {
                mcpServers: connectedMcpServers,
                mcpToolCount: mcpManager.getWorkspaceTools().length
              }
            : {}),
          ...(options.worktree ? { worktree: buildHeadlessWorktreeInfo(options.worktree) } : {})
        })
      }

      if (isBidirectional) {
        controlChannel = new HeadlessControlChannel({
          defaultTimeoutMs: options.controlRequestTimeoutMs,
          emitControlRequest: (requestId, request) => {
            eventEmitter.emitControlRequest(requestId, request)
          },
          emitControlResponse: (requestId, response) => {
            eventEmitter.emitControlResponse(requestId, response)
          },
          handlers: createSessionControlHandlers({
            session,
            mcpManager,
            onInterrupt: () => {
              const hadActiveTurn = activeTurnAbort !== undefined && !activeTurnAbort.signal.aborted
              if (hadActiveTurn) {
                activeTurnInterruptedByControl = true
                activeTurnAbort!.abort()
              }
              return { interrupted: true, hadActiveTurn }
            }
          })
        })

        const inputStream = options.stdinStream ?? process.stdin
        streamReader = new StreamJsonInputReader({
          stream: inputStream,
          onControlRequest: (envelope) => {
            if (!controlChannel) return
            const task = controlChannel.handleControlRequest(envelope).finally(() => {
              inFlightControlTasks.delete(task)
            })
            inFlightControlTasks.add(task)
          },
          onControlResponse: (envelope) => {
            controlChannel?.handleControlResponse(envelope)
          },
          onParseError: (errorMsg, requestId) => {
            if (requestId && controlChannel) {
              controlChannel.emitParseErrorResponse(requestId, errorMsg)
            } else if (isStreamJson) {
              emitNdjson({
                schemaVersion: HEADLESS_SCHEMA_VERSION,
                type: "error",
                message: errorMsg,
                exitCode: 1
              })
            } else {
              writeStderr(`${errorMsg}\n`)
            }
          }
        })

        if (initialPrompt.trim().length > 0) {
          streamReader.enqueueUserPrompt(initialPrompt)
        }
        const firstUser = await streamReader.nextUserMessage(processAbort.signal)
        currentPrompt = firstUser?.prompt
      }

      const emitBudgetExceededAndReturn = (
        reason: "max_turns" | "max_budget_usd",
        budgetMeta?: {
          readonly abortedAt?: HeadlessBudgetAbortPhase | undefined
          readonly estimatedUsd?: number | undefined
          readonly detail?: string | undefined
        }
      ): number => {
        const { estimatedCostUsd } = getCurrentUsageAndCost()
        const reportedTurns = getReportedTurns()
        const effectiveEstimateUsd = budgetMeta?.estimatedUsd ?? estimatedCostUsd
        const abortedAt = budgetMeta?.abortedAt
        const detail =
          budgetMeta?.detail ??
          (reason === "max_turns"
            ? `Exceeded --max-turns limit (${reportedTurns}/${maxTurnsCap}).`
            : abortedAt === "preflight"
              ? `Refused pre-flight: estimated turn cost ($${effectiveEstimateUsd.toFixed(6)}) exceeds --max-budget-usd limit ($${maxBudgetUsdCap!.toFixed(6)}). No model call made.`
              : abortedAt === "stream"
                ? `Aborted mid-stream: estimated spend ($${effectiveEstimateUsd.toFixed(6)}) exceeded --max-budget-usd limit ($${maxBudgetUsdCap!.toFixed(6)}).`
                : `Exceeded --max-budget-usd limit ($${estimatedCostUsd.toFixed(6)} > $${maxBudgetUsdCap!.toFixed(6)}).`)
        const budgetState: HeadlessBudgetState | undefined =
          maxBudgetUsdCap !== undefined
            ? {
                maxUsd: maxBudgetUsdCap,
                spentUsd: estimatedCostUsd,
                estimatedUsd: effectiveEstimateUsd,
                exceeded: reason === "max_budget_usd" || estimatedCostUsd > maxBudgetUsdCap,
                ...(abortedAt !== undefined ? { abortedAt } : {})
              }
            : undefined
        if (isStreamJson) {
          emitNdjson({
            schemaVersion: HEADLESS_SCHEMA_VERSION,
            type: "budget_exceeded",
            reason,
            turns: reportedTurns,
            ...(maxTurnsCap !== undefined ? { maxTurns: maxTurnsCap } : {}),
            estimatedCostUsd: effectiveEstimateUsd,
            ...(maxBudgetUsdCap !== undefined ? { maxBudgetUsd: maxBudgetUsdCap } : {}),
            ...(abortedAt !== undefined ? { abortedAt } : {}),
            ...(budgetState !== undefined ? { budget: budgetState } : {})
          })
        }
        if (isMachineOutput) {
          emitTerminalResult({
            ok: false,
            exitCode: 1,
            text: lastTurnText,
            stopReason: reason,
            error: detail,
            budgetExceeded:
              reason === "max_budget_usd" ||
              (maxBudgetUsdCap !== undefined && estimatedCostUsd > maxBudgetUsdCap),
            budgetEstimatedUsd: effectiveEstimateUsd,
            ...(abortedAt !== undefined ? { budgetAbortedAt: abortedAt } : {})
          })
        } else {
          writeStderr(`${detail}\n`)
          const wtInfo = resolveWorktreeOnExit(1)
          if (wtInfo !== undefined) writeStderr(formatHeadlessWorktreeNotice(wtInfo))
        }
        return 1
      }

      const buildBidirectionalApprovalHandler = (
        turnSignal: AbortSignal
      ): ((request: ToolApprovalRequest) => Promise<ToolApprovalDecision>) | undefined => {
        if (!isBidirectional || !controlChannel) return undefined
        const channel = controlChannel
        return async (request: ToolApprovalRequest): Promise<ToolApprovalDecision> => {
          let parsedInput: unknown
          try {
            parsedInput = request.rawArgs.trim().length > 0 ? JSON.parse(request.rawArgs) : {}
          } catch {
            parsedInput = { rawArgs: request.rawArgs }
          }
          try {
            const response = await channel.sendControlRequest(
              {
                subtype: "can_use_tool",
                tool_name: request.toolName,
                input: parsedInput,
                raw_args: request.rawArgs,
                summary: request.summary,
                reason: request.reason
              },
              {
                timeoutMs: options.controlRequestTimeoutMs,
                signal: turnSignal
              }
            )
            return parseCanUseToolControlResponse(response)
          } catch {
            return "deny"
          }
        }
      }

      const pullNextBidirectionalPrompt = async (): Promise<string | undefined> => {
        if (!isBidirectional || !streamReader || processAbort.signal.aborted) {
          return undefined
        }
        const nextMsg = await streamReader.nextUserMessage(processAbort.signal)
        if (!nextMsg) return undefined
        session.getSyntheticOutputTool?.()?.resetValidatedOutput()
        return loadedJsonSchema ? formatPromptWithSchema(nextMsg.prompt) : nextMsg.prompt
      }

      const runWrapupTurn = async (wrapupPrompt: string): Promise<void> => {
        turnsExecuted += 1
        await runHeadlessBoundary(
          session.streamTurn(wrapupPrompt, { fetchImpl: turnFetch }).pipe(
            Stream.runForEach((event: ChatTurnEvent) =>
              Effect.sync(() => {
                if (ChatTurnEvent.guards.Done(event)) {
                  lastTurnText = event.text
                }
                if (isStreamJson) {
                  eventEmitter.emitTurnEvent(event)
                  return
                }
                if (outputFormat === "text" && ChatTurnEvent.guards.Delta(event)) {
                  writeStdout(event.text)
                }
              })
            ),
            Effect.ignore
          )
        )
        if (outputFormat === "text") writeStdout("\n")
      }

      while (currentPrompt !== undefined) {
        if (processAbort.signal.aborted) {
          break
        }

        // Non-interactive headless slash command & skill dispatch (`-p "/..."` or stream-json `user` "/...")
        if (
          options.allowSlashCommands !== false &&
          !options.goal &&
          !options.rsi &&
          currentPrompt.trim().startsWith("/")
        ) {
          const slashController = new AbortController()
          const onProcessAbortDuringSlash = (): void => slashController.abort()
          processAbort.signal.addEventListener("abort", onProcessAbortDuringSlash, { once: true })
          activeTurnAbort = slashController
          activeTurnInterruptedByControl = false

          let slashRes: HeadlessSlashDispatchResult
          try {
            observers?.setManualCompact(true)
            slashRes = await runHeadlessBoundary(
              dispatchHeadlessSlashCommandEffect(session, currentPrompt, {
                cwd: effectiveCwd,
                mcpManager,
                tbenchController,
                fetchImpl: turnFetch,
                signal: slashController.signal,
                onApprovalRequest: buildBidirectionalApprovalHandler(slashController.signal),
                onCompactBoundary: (info) => {
                  if (isStreamJson) {
                    eventEmitter.emitCompactBoundary(info)
                  }
                }
              })
            )
          } finally {
            observers?.setManualCompact(false)
            activeTurnAbort = undefined
            processAbort.signal.removeEventListener("abort", onProcessAbortDuringSlash)
          }

          if (slashRes.kind === "prompt") {
            pendingBenchAutoVerify = slashRes.shouldAutoVerifyBench === true
            if (isStreamJson) {
              eventEmitter.emitSlashCommand({
                command: slashRes.command,
                args: slashRes.args,
                kind: "prompt",
                handled: true,
                ...(slashRes.headerMarkdown ? { text: slashRes.headerMarkdown } : {})
              })
            } else if (outputFormat === "text" && slashRes.headerMarkdown) {
              writeStderr(`${slashRes.headerMarkdown.trimEnd()}\n\n`)
            }
            currentPrompt = loadedJsonSchema
              ? formatPromptWithSchema(slashRes.prompt)
              : slashRes.prompt
          } else if (slashRes.kind === "exit") {
            if (isStreamJson) {
              eventEmitter.emitSlashCommand({
                command: slashRes.command,
                args: slashRes.args,
                kind: "exit",
                handled: true
              })
            }
            currentPrompt = undefined
            break
          } else if (slashRes.kind === "output") {
            lastTurnText = slashRes.text
            if (isStreamJson) {
              eventEmitter.emitSlashCommand({
                command: slashRes.command,
                args: slashRes.args,
                kind: slashRes.actionKind,
                handled: slashRes.ok,
                text: slashRes.text
              })
            } else if (outputFormat === "text") {
              const stream = slashRes.ok ? writeStdout : writeStderr
              stream(slashRes.text.endsWith("\n") ? slashRes.text : `${slashRes.text}\n`)
            }
            if (isBidirectional) {
              currentPrompt = await pullNextBidirectionalPrompt()
              continue
            }
            if (isMachineOutput) {
              emitTerminalResult({
                ok: slashRes.ok,
                exitCode: slashRes.exitCode,
                text: slashRes.text,
                stopReason: slashRes.ok ? "slash_command" : "slash_command_error",
                ...(!slashRes.ok ? { error: slashRes.text } : {}),
                useActiveEndpoint: true
              })
            }
            return slashRes.exitCode
          }
        }

        if (deferredEndpointError !== undefined) {
          return emitEarlyError(1, deferredEndpointError, "error", "", options.model ?? "")
        }

        if (maxTurnsCap !== undefined && getUsedTurnsForCap() >= maxTurnsCap) {
          return emitBudgetExceededAndReturn("max_turns")
        }

        if (goalTokenBudget !== undefined) {
          const currentGoal = session.getGoalStore().getGoal()
          const currentTokens = getCurrentUsageAndCost().usage.totalTokens
          if (
            currentGoal &&
            (currentGoal.status === "active" || currentGoal.status === "pending_verification") &&
            currentTokens >= goalTokenBudget
          ) {
            const deltaToAccount = Math.max(0, currentTokens - currentGoal.tokensUsed)
            const accounted = session.getGoalStore().accountTurnUsage({
              tokensDelta: deltaToAccount,
              elapsedSeconds: 0,
              emptyResponse: false
            })
            const limitedGoal = accounted.goal ?? session.getGoalStore().setStatus("budget_limited")
            terminalStopReason = "goal_budget"
            if (isStreamJson) {
              emitNdjson({
                schemaVersion: HEADLESS_SCHEMA_VERSION,
                type: "goal_budget_limited",
                goal: limitedGoal ?? currentGoal
              })
            } else if (outputFormat === "text") {
              writeStderr(
                `[goal budget_limited: ${currentTokens.toLocaleString("en-US")} / ${goalTokenBudget.toLocaleString("en-US")} tokens]\n`
              )
            }
            currentPrompt = undefined
            break
          }
        }

        const activePreflightModel = session.getEndpoint().model.toLowerCase()
        const isReasoningCloudModel =
          options.estimateCostUsd === undefined &&
          (activePreflightModel.includes("pq4a") ||
            activePreflightModel.includes("glimmer") ||
            activePreflightModel.includes("deepseek"))
        const PREFLIGHT_MIN_OUTPUT_TOKENS = isReasoningCloudModel ? 256 : 64
        const statsBefore = session.getExportStats()
        const modelRoundsBeforeTurn = session.getExecutedModelRounds()
        const spentBeforeTurnUsd = computeCostUsd(
          statsBefore.totalInputTokens,
          statsBefore.totalOutputTokens
        )
        const preflightInputTokens =
          maxBudgetUsdCap !== undefined
            ? session.estimateNextTurnPreflightInputTokens(currentPrompt)
            : 0
        if (maxBudgetUsdCap !== undefined) {
          const preflightTotalEstimatedUsd =
            spentBeforeTurnUsd + computeCostUsd(preflightInputTokens, PREFLIGHT_MIN_OUTPUT_TOKENS)
          if (preflightTotalEstimatedUsd > maxBudgetUsdCap) {
            return emitBudgetExceededAndReturn("max_budget_usd", {
              abortedAt: "preflight",
              estimatedUsd: preflightTotalEstimatedUsd
            })
          }
        }

        const turnStartedAt = Date.now()
        let turnText = ""
        let streamedOutputChars = 0
        let streamBudgetAbort: { readonly estimatedUsd: number } | undefined
        let goalBudgetStreamAbort: { readonly usedTokens: number } | undefined
        const remainingModelRounds =
          maxTurnsCap !== undefined ? Math.max(1, maxTurnsCap - getUsedTurnsForCap()) : undefined
        let hardMaxTurnsReached = false
        turnsExecuted += 1
        writeCliDebugLog("turn", `turn #${turnsExecuted} start`, {
          headless: true,
          writeStderr
        })

        const perTurnAbort = new AbortController()
        const onProcessAbort = (): void => perTurnAbort.abort()
        if (processAbort.signal.aborted) {
          perTurnAbort.abort()
        } else {
          processAbort.signal.addEventListener("abort", onProcessAbort, { once: true })
        }
        activeTurnAbort = perTurnAbort
        activeTurnInterruptedByControl = false

        const exit = await runHeadlessBoundary(
          session
            .streamTurn(currentPrompt, {
              fetchImpl: turnFetch,
              signal: perTurnAbort.signal,
              commitPartialOnAbort: Boolean(options.goal || options.rsi),
              onApprovalRequest: buildBidirectionalApprovalHandler(perTurnAbort.signal),
              ...(remainingModelRounds !== undefined
                ? {
                    hardMaxModelRounds: remainingModelRounds,
                    onHardMaxModelRoundsReached: () => {
                      hardMaxTurnsReached = true
                    }
                  }
                : {})
            })
            .pipe(
              Stream.runForEach((event: ChatTurnEvent) =>
                Effect.sync(() => {
                  if (streamBudgetAbort !== undefined || goalBudgetStreamAbort !== undefined) {
                    return
                  }
                  if (maxBudgetUsdCap !== undefined || goalTokenBudget !== undefined) {
                    if (ChatTurnEvent.guards.Delta(event)) {
                      streamedOutputChars += event.text.length
                    } else if (ChatTurnEvent.guards.ReasoningDelta(event)) {
                      streamedOutputChars += event.text.length
                    } else if (ChatTurnEvent.guards.ToolCallDraft(event)) {
                      streamedOutputChars += event.deltaChars
                    }
                    const liveStats = session.getExportStats()
                    const liveInputTokens = Math.max(
                      liveStats.totalInputTokens,
                      statsBefore.totalInputTokens + preflightInputTokens
                    )
                    const liveOutputTokens = Math.max(
                      liveStats.totalOutputTokens,
                      statsBefore.totalOutputTokens + Math.ceil(streamedOutputChars / 3.8)
                    )
                    if (maxBudgetUsdCap !== undefined) {
                      const liveEstimatedUsd = computeCostUsd(liveInputTokens, liveOutputTokens)
                      if (liveEstimatedUsd > maxBudgetUsdCap) {
                        streamBudgetAbort = { estimatedUsd: liveEstimatedUsd }
                        perTurnAbort.abort()
                        return
                      }
                    }
                    const isStreamingGenEvent =
                      ChatTurnEvent.guards.Delta(event) ||
                      ChatTurnEvent.guards.ReasoningDelta(event) ||
                      ChatTurnEvent.guards.ToolCallDraft(event)
                    if (goalTokenBudget !== undefined) {
                      const liveGoal = session.getGoalStore().getGoal()
                      if (
                        liveGoal &&
                        (liveGoal.status === "active" ||
                          liveGoal.status === "pending_verification")
                      ) {
                        const streamedDeltaTokens = Math.ceil(streamedOutputChars / 3.8)
                        const liveStreamingTokens =
                          statsBefore.totalInputTokens +
                          statsBefore.totalOutputTokens +
                          streamedDeltaTokens
                        const liveCompletedTokens =
                          liveStats.totalInputTokens + liveStats.totalOutputTokens
                        const crossedMidStream =
                          isStreamingGenEvent && liveStreamingTokens >= goalTokenBudget
                        const crossedBetweenTools =
                          ChatTurnEvent.guards.ToolCallResult(event) &&
                          liveCompletedTokens >= goalTokenBudget
                        if (crossedMidStream || crossedBetweenTools) {
                          goalBudgetStreamAbort = {
                            usedTokens: Math.max(liveStreamingTokens, liveCompletedTokens)
                          }
                          perTurnAbort.abort()
                          return
                        }
                      }
                    }
                  }
                  if (ChatTurnEvent.guards.Delta(event)) {
                    turnText += event.text
                  } else if (ChatTurnEvent.guards.Done(event)) {
                    turnText = event.text
                  }
                  if (isStreamJson) {
                    eventEmitter.emitTurnEvent(event)
                    return
                  }
                  if (outputFormat === "text" && ChatTurnEvent.guards.Delta(event)) {
                    wroteText = true
                    writeStdout(event.text)
                  }
                })
              ),
              Effect.match({
                onSuccess: () => ({ ok: true as const }),
                onFailure: (error) => ({ ok: false as const, error })
              })
            )
        )

        activeTurnAbort = undefined
        processAbort.signal.removeEventListener("abort", onProcessAbort)
        lastTurnText = turnText

        if (streamBudgetAbort !== undefined) {
          if (outputFormat === "text" && wroteText) {
            writeStdout("\n")
            wroteText = false
          }
          return emitBudgetExceededAndReturn("max_budget_usd", {
            abortedAt: "stream",
            estimatedUsd: streamBudgetAbort.estimatedUsd
          })
        }

        if (goalBudgetStreamAbort !== undefined) {
          if (outputFormat === "text" && wroteText) {
            writeStdout("\n")
            wroteText = false
          }
          const currentGoal = session.getGoalStore().getGoal()
          const statsAtAbort = session.getExportStats()
          const totalUsed = Math.max(
            goalBudgetStreamAbort.usedTokens,
            statsAtAbort.totalInputTokens + statsAtAbort.totalOutputTokens
          )
          const deltaToAccount = Math.max(0, totalUsed - (currentGoal?.tokensUsed ?? 0))
          const accounted = session.getGoalStore().accountTurnUsage({
            tokensDelta: deltaToAccount,
            elapsedSeconds: Math.max(0, Math.round((Date.now() - turnStartedAt) / 1000)),
            emptyResponse: false
          })
          const limitedGoal = accounted.goal ?? session.getGoalStore().setStatus("budget_limited")
          terminalStopReason = "goal_budget"
          if (isStreamJson) {
            emitNdjson({
              schemaVersion: HEADLESS_SCHEMA_VERSION,
              type: "goal_budget_limited",
              goal: limitedGoal ?? currentGoal ?? null
            })
          } else if (outputFormat === "text") {
            writeStderr(
              `[goal budget_limited: stopped mid-turn at ${totalUsed.toLocaleString("en-US")} / ${goalTokenBudget!.toLocaleString("en-US")} tokens]\n`
            )
          }
          const partialProgress = buildGoalPartialProgress()
          if (isMachineOutput) {
            emitTerminalResult({
              ok: false,
              exitCode: 1,
              text: lastTurnText,
              stopReason: "goal_budget",
              error: `Exceeded --goal-budget limit (${totalUsed.toLocaleString("en-US")} >= ${goalTokenBudget!.toLocaleString("en-US")} tokens).`,
              goalBudgetExceeded: true,
              partialProgress,
              useActiveEndpoint: true
            })
          }
          return 1
        }

        if (isBidirectional && activeTurnInterruptedByControl && !processAbort.signal.aborted) {
          activeTurnInterruptedByControl = false
          if (isStreamJson) {
            emitNdjson({
              schemaVersion: HEADLESS_SCHEMA_VERSION,
              type: "aborted",
              signal: "INTERRUPT",
              exitCode: 0
            })
          }
          currentPrompt = await pullNextBidirectionalPrompt()
          continue
        }

        if (receivedSignal !== undefined || processAbort.signal.aborted) {
          return emitAbortedAndReturn()
        }

        if (!exit.ok) {
          if (isTurnAbortError(exit.error.message)) {
            return emitAbortedAndReturn(exit.error.message)
          }
          if (session.getGoalStore().getGoal()?.status === "active") {
            session.getGoalStore().setStatus("blocked")
          }
          if (session.getRsiStore().getLoop()?.status === "active") {
            session.getRsiStore().setStatus("blocked")
          }
          const partialProgress = buildGoalPartialProgress()
          if (isMachineOutput) {
            emitTerminalResult({
              ok: false,
              exitCode: 1,
              text: lastTurnText,
              stopReason: "error",
              error: exit.error.message,
              partialProgress,
              emitNdjsonError: true,
              emitNdjsonResult: false
            })
          } else {
            writeStderr(`${exit.error.message}\n`)
            const wtInfo = resolveWorktreeOnExit(1)
            if (wtInfo !== undefined) writeStderr(formatHeadlessWorktreeNotice(wtInfo))
          }
          return 1
        }

        if (outputFormat === "text" && wroteText) {
          writeStdout("\n")
          wroteText = false
        }

        if (maxBudgetUsdCap !== undefined) {
          const { estimatedCostUsd } = getCurrentUsageAndCost()
          if (estimatedCostUsd > maxBudgetUsdCap) {
            return emitBudgetExceededAndReturn("max_budget_usd", {
              abortedAt: "post_turn",
              estimatedUsd: estimatedCostUsd
            })
          }
        }

        if (hardMaxTurnsReached) {
          return emitBudgetExceededAndReturn("max_turns")
        }

        const statsAfter = session.getExportStats()
        const roundsInThisTurn = Math.max(1, session.getExecutedModelRounds() - modelRoundsBeforeTurn)
        const tokensDelta =
          statsAfter.totalInputTokens +
          statsAfter.totalOutputTokens -
          (statsBefore.totalInputTokens + statsBefore.totalOutputTokens)
        const elapsedSeconds = Math.max(0, Math.round((Date.now() - turnStartedAt) / 1000))

        const nextStep = session.evaluatePostTurnContinuation({
          tokensDelta,
          elapsedSeconds,
          emptyResponse: turnText.trim().length === 0,
          wasInterrupted: false
        })

        if (nextStep.kind === "goal-continuation") {
          if (maxTurnsCap !== undefined && getUsedTurnsForCap() >= maxTurnsCap) {
            return emitBudgetExceededAndReturn("max_turns")
          }
          if (isStreamJson) {
            emitNdjson({
              schemaVersion: HEADLESS_SCHEMA_VERSION,
              type: "goal_continuation",
              turn: nextStep.goal.continuationTurns,
              goal: nextStep.goal
            })
          } else if (outputFormat === "text") {
            writeStderr(
              `[goal continuation #${nextStep.goal.continuationTurns} · ${nextStep.goal.tokensUsed.toLocaleString("en-US")} tok]\n`
            )
          }
          currentPrompt = nextStep.prompt
          continue
        }

        if (nextStep.kind === "goal-budget-wrapup") {
          terminalStopReason = "goal_budget"
          if (isStreamJson) {
            emitNdjson({
              schemaVersion: HEADLESS_SCHEMA_VERSION,
              type: "goal_budget_limited",
              goal: nextStep.goal
            })
          } else if (outputFormat === "text") {
            writeStderr(
              roundsInThisTurn <= 1
                ? `[goal budget_limited — running wrap-up summary]\n`
                : `[goal budget_limited (${nextStep.goal.tokensUsed.toLocaleString("en-US")} / ${(nextStep.goal.tokenBudget ?? 0).toLocaleString("en-US")} tok) — stopping]\n`
            )
          }
          if (roundsInThisTurn <= 1) {
            await runWrapupTurn(nextStep.prompt)
          }
          currentPrompt = await pullNextBidirectionalPrompt()
          continue
        }

        if (nextStep.kind === "rsi-continuation") {
          if (maxTurnsCap !== undefined && getUsedTurnsForCap() >= maxTurnsCap) {
            return emitBudgetExceededAndReturn("max_turns")
          }
          if (isStreamJson) {
            emitNdjson({
              schemaVersion: HEADLESS_SCHEMA_VERSION,
              type: "rsi_continuation",
              shift: nextStep.loop.shiftCount + 1,
              continuationTurn: nextStep.loop.continuationTurns,
              loop: nextStep.loop
            })
          } else if (outputFormat === "text") {
            writeStderr(
              `[rsi shift #${nextStep.loop.shiftCount + 1} · turn #${nextStep.loop.continuationTurns} · ${nextStep.loop.tokensUsed.toLocaleString("en-US")} tok]\n`
            )
          }
          currentPrompt = nextStep.prompt
          continue
        }

        if (nextStep.kind === "rsi-budget-wrapup") {
          if (isStreamJson) {
            emitNdjson({
              schemaVersion: HEADLESS_SCHEMA_VERSION,
              type: "rsi_budget_limited",
              loop: nextStep.loop
            })
          } else if (outputFormat === "text") {
            writeStderr(`[rsi budget_limited — running wrap-up scorecard]\n`)
          }
          await runWrapupTurn(nextStep.prompt)
          currentPrompt = await pullNextBidirectionalPrompt()
          continue
        }

        if (nextStep.kind === "persistent-followup") {
          if (maxTurnsCap !== undefined && getUsedTurnsForCap() >= maxTurnsCap) {
            return emitBudgetExceededAndReturn("max_turns")
          }
          if (isStreamJson) {
            emitNdjson({
              schemaVersion: HEADLESS_SCHEMA_VERSION,
              type: "persistent_followup"
            })
          } else if (outputFormat === "text") {
            writeStderr(`[persistent mode follow-up]\n`)
          }
          currentPrompt = nextStep.prompt
          continue
        }

        if (nextStep.kind === "stop") {
          const activeGoalObj = session.getGoalStore().getGoal()
          const activeRsiObj = session.getRsiStore().getLoop()
          const verifyObjective = activeGoalObj?.objective ?? activeRsiObj?.objective
          if (
            verifyObjective &&
            (activeGoalObj?.status === "complete" || activeRsiObj?.status === "complete")
          ) {
            const verification = await runHeadlessBoundary(
              session.evaluatePostTurnVerification({
                objective: verifyObjective,
                assistantReply: turnText,
                allowCommands: true,
                benchmarkCmd: activeRsiObj?.benchmarkCmd
              })
            )
            if (verification.shouldRepair && verification.repairPrompt) {
              if (maxTurnsCap !== undefined && getUsedTurnsForCap() >= maxTurnsCap) {
                return emitBudgetExceededAndReturn("max_turns")
              }
              const failedReasons = verification.failedRequirements.map((r) =>
                r.observation?.summary
                  ? `${r.requirement.text}: ${r.observation.summary}`
                  : r.requirement.text
              )
              if (isStreamJson) {
                emitNdjson({
                  schemaVersion: HEADLESS_SCHEMA_VERSION,
                  type: "verification_repair",
                  failedCount: verification.failedRequirements.length,
                  verdict: verification.receipt.verdict,
                  ...(failedReasons.length > 0 ? { reasons: failedReasons } : {})
                })
              } else if (outputFormat === "text") {
                writeStderr(
                  `[system one verification: ${verification.failedRequirements.length} unmet requirement(s)${failedReasons.length > 0 ? ` (${failedReasons.join("; ")})` : ""} — running 1 bounded repair pass]\n`
                )
              }
              currentPrompt = verification.repairPrompt
              continue
            }
          }

          if (loadedJsonSchema) {
            const syntheticValidated = session.getSyntheticOutputTool?.()?.getLastValidatedOutput()
            const candidateResult:
              | { readonly ok: true; readonly value: unknown; readonly fromTool: boolean }
              | { readonly ok: false; readonly error: string } =
              syntheticValidated !== undefined
                ? { ok: true, value: syntheticValidated, fromTool: true }
                : (() => {
                    const extracted = extractJsonFromModelOutput(turnText)
                    return extracted.ok
                      ? { ok: true, value: extracted.value, fromTool: false }
                      : extracted
                  })()

            const validationErrors: ReadonlyArray<string> = candidateResult.ok
              ? validateJsonAgainstSchema(candidateResult.value, loadedJsonSchema.schema)
              : [candidateResult.error]

            if (validationErrors.length === 0 && candidateResult.ok) {
              structuredOutput = candidateResult.value
              if (candidateResult.fromTool && lastTurnText.trim().length === 0) {
                const serialized = JSON.stringify(candidateResult.value)
                lastTurnText = serialized
                if (outputFormat === "text") {
                  writeStdout(`${serialized}\n`)
                }
              }
            } else if (schemaRepairAttempts < maxSchemaRetries) {
              if (maxTurnsCap !== undefined && getUsedTurnsForCap() >= maxTurnsCap) {
                return emitBudgetExceededAndReturn("max_turns")
              }
              schemaRepairAttempts += 1
              if (isStreamJson) {
                emitNdjson({
                  schemaVersion: HEADLESS_SCHEMA_VERSION,
                  type: "schema_repair",
                  attempt: schemaRepairAttempts,
                  maxAttempts: maxSchemaRetries,
                  errors: [...validationErrors]
                })
              } else if (outputFormat === "text") {
                writeStderr(
                  `[json-schema validation failed (retry ${schemaRepairAttempts}/${maxSchemaRetries}): ${validationErrors.join("; ")}]\n`
                )
              }
              currentPrompt =
                `Your previous response did not satisfy the required JSON Schema.\n` +
                `Validation errors:\n- ${validationErrors.join("\n- ")}\n\n` +
                `Return ONLY a valid JSON value matching this schema:\n${loadedJsonSchema.rawSchemaJson}`
              continue
            } else {
              const errMsg = `JSON Schema validation failed after ${schemaRepairAttempts} repair attempt(s): ${validationErrors.join("; ")}`
              if (isMachineOutput) {
                emitTerminalResult({
                  ok: false,
                  exitCode: 1,
                  text: lastTurnText,
                  stopReason: "schema_validation_failed",
                  error: errMsg,
                  emitNdjsonError: true
                })
              } else {
                writeStderr(`${errMsg}\n`)
                const wtInfo = resolveWorktreeOnExit(1)
                if (wtInfo !== undefined) writeStderr(formatHeadlessWorktreeNotice(wtInfo))
              }
              return 1
            }
          }
        }

        if (
          pendingBenchAutoVerify &&
          tbenchController &&
          tbenchController.getActiveSession() !== null &&
          !processAbort.signal.aborted
        ) {
          pendingBenchAutoVerify = false
          const verified = await tbenchController.verifyActiveSession()
          if (verified) {
            lastTurnText =
              lastTurnText.trim().length > 0
                ? `${lastTurnText.trimEnd()}\n\n${verified.markdown}`
                : verified.markdown
            if (isStreamJson) {
              eventEmitter.emitSlashCommand({
                command: "bench",
                args: "verify",
                kind: "tbench",
                handled: verified.verification.passed,
                text: verified.markdown
              })
            } else if (outputFormat === "text") {
              writeStdout(`\n${verified.markdown.trimEnd()}\n`)
            }
          }
        }

        if (isStreamJson && session.getGoalStore().getGoal()) {
          emitNdjson({
            schemaVersion: HEADLESS_SCHEMA_VERSION,
            type: "goal_finished",
            reason: nextStep.reason,
            goal: session.getGoalStore().getGoal()
          })
        }
        if (isStreamJson && session.getRsiStore().getLoop()) {
          const finalLoop = session.getRsiStore().getLoop()!
          emitNdjson({
            schemaVersion: HEADLESS_SCHEMA_VERSION,
            type: "rsi_finished",
            reason: nextStep.reason,
            loop: finalLoop,
            scorecard: formatRsiScorecard(finalLoop)
          })
        }
        currentPrompt = await pullNextBidirectionalPrompt()
      }

      if (inFlightControlTasks.size > 0) {
        await Promise.allSettled([...inFlightControlTasks])
      }

      if (isStreamJson) {
        const spans = session.getComponentSpans()
        if (spans.length > 0) {
          emitNdjson({
            schemaVersion: HEADLESS_SCHEMA_VERSION,
            type: "policy_trace",
            policyManifestDigest: session.getPolicyManifest().manifestDigest,
            componentSpans: spans
          })
        }
      }

      if (receivedSignal !== undefined || processAbort.signal.aborted) {
        return emitAbortedAndReturn()
      }

      if (isMachineOutput) {
        const finalGoal = session.getGoalStore().getGoal()
        const endedByGoalBudget =
          terminalStopReason === "goal_budget" || finalGoal?.status === "budget_limited"
        emitTerminalResult({
          ok: true,
          exitCode: 0,
          text: lastTurnText,
          stopReason: endedByGoalBudget ? "goal_budget" : terminalStopReason,
          ...(endedByGoalBudget
            ? { goalBudgetExceeded: true, partialProgress: buildGoalPartialProgress() }
            : {}),
          includeStructuredOutput: true,
          useActiveEndpoint: true
        })
      } else {
        const wtInfo = resolveWorktreeOnExit(0)
        if (wtInfo !== undefined) writeStderr(formatHeadlessWorktreeNotice(wtInfo))
      }

      return 0
    } finally {
      unsubGoalVerificationRejected?.()
      if (tbenchController) {
        await tbenchController.stopActiveSession().catch(() => null)
      }
      streamReader?.dispose()
      controlChannel?.dispose()
      observers?.detach()
      try {
        transcript?.flushSync()
      } catch {
        // Best-effort transcript flush on exit
      }
      await session.disposeCorpus().catch(() => undefined)
      session.disposeLsp()
      try {
        mcpManager?.disconnectAll()
      } catch {
        // Best-effort MCP cleanup on exit
      }
      removeSignalHandlers?.()
      options.signal?.removeEventListener("abort", onExternalAbort)
    }
    } finally {
      await runHeadlessBoundary(releaseStandaloneMemGuard)
    }
  } finally {
    stdoutGuard?.restore()
  }
}
