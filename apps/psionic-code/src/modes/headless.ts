/**
 * Layer 8 — Headless streaming print mode (`psionic-code -p "..." [--json]`)
 * with full autonomous `/goal` and `/persistent` continuation loops.
 *
 * Runs cleanly under both Node 24+ and Bun 1.4+ without importing `@opentui/core`.
 */
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import {
  DEFAULT_DECODER_HARNESS_PROFILE,
  DEFAULT_REASONING_EFFORT,
  ReasoningEffortProfile,
  readStoredPreferences,
  type DecoderHarnessProfile
} from "../chat/preferences.ts"
import { ChatTurnEvent, resolveChatSelection, type ExecutionMode } from "../chat/provider.ts"
import type { DecisionGateSettings } from "../chat/decisionGate.ts"
import { buildRsiStartPrompt, formatRsiScorecard } from "../chat/rsiMode.ts"
import { ChatSession } from "../chat/session.ts"
import { McpManager } from "../mcp/client.ts"
import {
  SIGNAL_EXIT_CODES,
  ShutdownCoordinator,
  type ShutdownSignal
} from "../runtime/shutdown.ts"
import { resolveWorkspaceTrustGate } from "../runtime/trust.ts"
import { loadPolicyManifestFile, type PolicyManifest } from "../systemone/manifest.ts"

export interface HeadlessRunOptions {
  readonly prompt: string
  readonly mode?: ExecutionMode | undefined
  readonly baseUrl?: string | undefined
  readonly model?: string | undefined
  readonly subagentModel?: string | undefined
  readonly apiKey?: string | undefined
  readonly systemPrompt?: string | undefined
  readonly decoderHarness?: DecoderHarnessProfile | undefined
  readonly reasoningEffort?: ReasoningEffortProfile | undefined
  readonly subagentEffort?: ReasoningEffortProfile | "inherit" | undefined
  readonly goal?: string | undefined
  readonly goalBudget?: number | undefined
  readonly rsi?: string | undefined
  readonly rsiBench?: string | undefined
  readonly rsiCapUsdMicros?: number | undefined
  readonly rsiCloud?: boolean | undefined
  readonly persistRsi?: boolean | undefined
  readonly policyPath?: string | undefined
  readonly decisionSettings?: Partial<DecisionGateSettings> | undefined
  readonly maxContinuations?: number | undefined
  readonly persistent?: boolean | undefined
  readonly cwd?: string | undefined
  readonly homeDir?: string | undefined
  readonly memoryDir?: string | undefined
  readonly enableCodeMode?: boolean | undefined
  readonly mcpServers?: ReadonlyArray<string> | boolean | undefined
  readonly mcpManager?: McpManager | undefined
  readonly mcpFetchImpl?: typeof fetch | undefined
  /** Explicit `--trust-workspace` flag unlocking repo-local settings and `.mcp.json` in headless mode. */
  readonly trustWorkspace?: boolean | undefined
  /** Enforce workspace trust gate in headless mode (default: `true`). */
  readonly enforceWorkspaceTrust?: boolean | undefined
  readonly managedSettingsPath?: string | undefined
  readonly scrubEnv?: boolean | undefined
  readonly envAllowlist?: ReadonlyArray<string> | undefined
  readonly json?: boolean | undefined
  readonly signal?: AbortSignal | undefined
  readonly installSignalHandlers?: boolean | undefined
  readonly writeStdout?: ((chunk: string) => void) | undefined
  readonly writeStderr?: ((chunk: string) => void) | undefined
  readonly fetchImpl?: typeof fetch | undefined
}

export async function runHeadlessPrompt(options: HeadlessRunOptions): Promise<number> {
  const writeStdout = options.writeStdout ?? ((chunk: string) => process.stdout.write(chunk))
  const writeStderr = options.writeStderr ?? ((chunk: string) => process.stderr.write(chunk))

  const resolved = await Effect.runPromise(
    resolveChatSelection({
      mode: options.mode,
      baseUrl: options.baseUrl,
      model: options.model,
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

  if (!resolved.ok) {
    writeStderr(`${resolved.error.message}\n`)
    return 1
  }

  const { endpoint, catalog, cloudAuth, mode } = resolved.selection
  const storedPrefs = readStoredPreferences(options.homeDir)
  const decoderHarness: DecoderHarnessProfile =
    options.decoderHarness ?? storedPrefs?.decoderHarness ?? DEFAULT_DECODER_HARNESS_PROFILE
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
      writeStderr(`${loaded.error}\n`)
      return 2
    }
    loadedPolicyManifest = loaded.manifest
  }

  const effectiveCwd = options.cwd ?? process.cwd()
  const trustGate = await resolveWorkspaceTrustGate(effectiveCwd, {
    homeDir: options.homeDir,
    trustWorkspaceFlag: options.trustWorkspace,
    headless: true
  })
  const effectiveTrustedWorkspace =
    options.enforceWorkspaceTrust === false ? true : trustGate.trusted

  const persistentMode =
    options.persistent === true || options.goal !== undefined || options.rsi !== undefined
  const session = new ChatSession(
    endpoint,
    options.systemPrompt,
    catalog,
    mode,
    cloudAuth,
    undefined,
    effectiveCwd,
    undefined,
    {
      decoderHarness,
      reasoningEffort,
      subagentModel,
      subagentEffort,
      persistentMode,
      maxGoalContinuations: options.maxContinuations,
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
      headless: true
    }
  )

  const requestedMcpServers: ReadonlyArray<string> =
    options.mcpServers === true
      ? ["all"]
      : Array.isArray(options.mcpServers)
        ? options.mcpServers.map((s) => s.trim()).filter((s) => s.length > 0)
        : []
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

  let initialPrompt = options.prompt
  if (options.goal) {
    const created = session.getGoalStore().createGoal(options.goal, options.goalBudget)
    initialPrompt =
      options.prompt.trim().length > 0 && options.prompt.trim() !== options.goal.trim()
        ? `${options.prompt.trim()}\n\n<goal_objective>\n${created.objective}\n</goal_objective>`
        : `Pursue and verify the following thread goal until every requirement is proven complete, then call \`update_goal({ status: "complete" })\`:\n\n<goal_objective>\n${created.objective}\n</goal_objective>`
  } else if (options.rsi) {
    const created = session.getRsiStore().createLoop({
      objective: options.rsi,
      mode: options.rsiCloud ? "cloud" : "local",
      benchmarkCmd: options.rsiBench,
      capUsdMicros: options.rsiCapUsdMicros,
      tokenBudget: options.goalBudget
    })
    initialPrompt = buildRsiStartPrompt(created)
  }

  const turnAbort = new AbortController()
  let receivedSignal: ShutdownSignal | undefined
  const onExternalAbort = (): void => {
    turnAbort.abort()
  }
  if (options.signal) {
    if (options.signal.aborted) {
      turnAbort.abort()
    } else {
      options.signal.addEventListener("abort", onExternalAbort, { once: true })
    }
  }
  const shutdownCoordinator = new ShutdownCoordinator({ timeoutMs: 2_500 })
  shutdownCoordinator.register("headless-abort", () => {
    turnAbort.abort()
  })
  if (mcpManager) {
    shutdownCoordinator.register("headless-mcp-disconnect", () => {
      mcpManager.disconnectAll()
    })
  }
  const removeSignalHandlers =
    options.installSignalHandlers !== false
      ? shutdownCoordinator.installSignalHandlers(["SIGINT", "SIGTERM", "SIGHUP"], (_code, sig) => {
          receivedSignal = sig
          turnAbort.abort()
        })
      : undefined

  let currentPrompt: string | undefined = initialPrompt
  let wroteText = false

  try {
    const connectedMcpServers: Array<string> = []
    if (mcpManager) {
      const connectAll = requestedMcpServers.some(
        (s) => s.toLowerCase() === "all" || s === "*"
      )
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
        } else if (options.json) {
          writeStdout(
            `${JSON.stringify({
              type: "mcp_connect",
              server: serverName,
              ok: false,
              message: res.message
            })}\n`
          )
        } else {
          writeStderr(`[mcp] ${res.message}\n`)
        }
      }

      const mcpTools = mcpManager.getWorkspaceTools()
      if (mcpTools.length > 0) {
        session.setDynamicTools(mcpTools)
      }
    }

    if (options.json) {
      const activeGoal = session.getGoalStore().getGoal()
      const activeRsi = session.getRsiStore().getLoop()
      writeStdout(
        `${JSON.stringify({
          type: "session",
          provider: endpoint.provider,
          model: endpoint.model,
          subagentModel: session.getSubagentModel() ?? "inherit",
          subagentEffort: session.getSubagentEffort() ?? "inherit",
          persistentMode: session.isPersistentMode(),
          goal: activeGoal ?? null,
          rsi: activeRsi ?? null,
          baseUrl: endpoint.baseUrl,
          decoderHarness,
          reasoningEffort,
          policyManifestDigest: session.getPolicyManifest().manifestDigest,
          workspaceTrusted: effectiveTrustedWorkspace,
          ...(mcpManager
            ? {
                mcpServers: connectedMcpServers,
                mcpToolCount: mcpManager.getWorkspaceTools().length
              }
            : {})
        })}\n`
      )
    }
  while (currentPrompt !== undefined) {
    if (turnAbort.signal.aborted) {
      break
    }
    const turnStartedAt = Date.now()
    const statsBefore = session.getStats()
    let turnText = ""

    const exit = await Effect.runPromise(
      session
        .streamTurn(currentPrompt, {
          fetchImpl: options.fetchImpl,
          signal: turnAbort.signal
        })
        .pipe(
        Stream.runForEach((event: ChatTurnEvent) =>
          Effect.sync(() => {
            if (ChatTurnEvent.guards.Delta(event)) {
              turnText += event.text
            } else if (ChatTurnEvent.guards.Done(event)) {
              turnText = event.text
            }
            if (options.json) {
              writeStdout(`${JSON.stringify(event)}\n`)
              return
            }
            if (ChatTurnEvent.guards.Delta(event)) {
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

    if (receivedSignal !== undefined || turnAbort.signal.aborted) {
      const code = receivedSignal ? SIGNAL_EXIT_CODES[receivedSignal] : 130
      if (options.json) {
        writeStdout(
          `${JSON.stringify({
            type: "aborted",
            signal: receivedSignal ?? "ABORT",
            exitCode: code
          })}\n`
        )
      } else {
        writeStderr(`\nAborted${receivedSignal ? ` (${receivedSignal})` : ""}.\n`)
      }
      return code
    }

    if (!exit.ok) {
      if (session.getGoalStore().getGoal()?.status === "active") {
        session.getGoalStore().setStatus("blocked")
      }
      if (session.getRsiStore().getLoop()?.status === "active") {
        session.getRsiStore().setStatus("blocked")
      }
      writeStderr(`${exit.error.message}\n`)
      return 1
    }

    if (!options.json && wroteText) {
      writeStdout("\n")
      wroteText = false
    }

    const statsAfter = session.getStats()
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
      if (options.json) {
        writeStdout(
          `${JSON.stringify({
            type: "goal_continuation",
            turn: nextStep.goal.continuationTurns,
            goal: nextStep.goal
          })}\n`
        )
      } else {
        writeStderr(
          `[goal continuation #${nextStep.goal.continuationTurns} · ${nextStep.goal.tokensUsed.toLocaleString("en-US")} tok]\n`
        )
      }
      currentPrompt = nextStep.prompt
      continue
    }

    if (nextStep.kind === "goal-budget-wrapup") {
      if (options.json) {
        writeStdout(`${JSON.stringify({ type: "goal_budget_limited", goal: nextStep.goal })}\n`)
      } else {
        writeStderr(`[goal budget_limited — running wrap-up summary]\n`)
      }
      // Run one final wrap-up turn and exit cleanly.
      await Effect.runPromise(
        session.streamTurn(nextStep.prompt, { fetchImpl: options.fetchImpl }).pipe(
          Stream.runForEach((event: ChatTurnEvent) =>
            Effect.sync(() => {
              if (options.json) {
                writeStdout(`${JSON.stringify(event)}\n`)
                return
              }
              if (ChatTurnEvent.guards.Delta(event)) {
                writeStdout(event.text)
              }
            })
          ),
          Effect.ignore
        )
      )
      if (!options.json) writeStdout("\n")
      currentPrompt = undefined
      continue
    }

    if (nextStep.kind === "rsi-continuation") {
      if (options.json) {
        writeStdout(
          `${JSON.stringify({
            type: "rsi_continuation",
            shift: nextStep.loop.shiftCount + 1,
            continuationTurn: nextStep.loop.continuationTurns,
            loop: nextStep.loop
          })}\n`
        )
      } else {
        writeStderr(
          `[rsi shift #${nextStep.loop.shiftCount + 1} · turn #${nextStep.loop.continuationTurns} · ${nextStep.loop.tokensUsed.toLocaleString("en-US")} tok]\n`
        )
      }
      currentPrompt = nextStep.prompt
      continue
    }

    if (nextStep.kind === "rsi-budget-wrapup") {
      if (options.json) {
        writeStdout(`${JSON.stringify({ type: "rsi_budget_limited", loop: nextStep.loop })}\n`)
      } else {
        writeStderr(`[rsi budget_limited — running wrap-up scorecard]\n`)
      }
      await Effect.runPromise(
        session.streamTurn(nextStep.prompt, { fetchImpl: options.fetchImpl }).pipe(
          Stream.runForEach((event: ChatTurnEvent) =>
            Effect.sync(() => {
              if (options.json) {
                writeStdout(`${JSON.stringify(event)}\n`)
                return
              }
              if (ChatTurnEvent.guards.Delta(event)) {
                writeStdout(event.text)
              }
            })
          ),
          Effect.ignore
        )
      )
      if (!options.json) writeStdout("\n")
      currentPrompt = undefined
      continue
    }

    if (nextStep.kind === "persistent-followup") {
      if (options.json) {
        writeStdout(`${JSON.stringify({ type: "persistent_followup" })}\n`)
      } else {
        writeStderr(`[persistent mode follow-up]\n`)
      }
      currentPrompt = nextStep.prompt
      continue
    }

    if (nextStep.kind === "stop") {
      const activeGoalObj = session.getGoalStore().getGoal()
      const activeRsiObj = session.getRsiStore().getLoop()
      const verifyObjective = activeGoalObj?.objective ?? activeRsiObj?.objective
      if (verifyObjective && (activeGoalObj?.status === "complete" || activeRsiObj?.status === "complete")) {
        const verification = await Effect.runPromise(
          session.evaluatePostTurnVerification({
            objective: verifyObjective,
            assistantReply: turnText,
            allowCommands: true,
            benchmarkCmd: activeRsiObj?.benchmarkCmd
          })
        )
        if (verification.shouldRepair && verification.repairPrompt) {
          if (options.json) {
            writeStdout(
              `${JSON.stringify({
                type: "verification_repair",
                failedCount: verification.failedRequirements.length,
                verdict: verification.receipt.verdict
              })}\n`
            )
          } else {
            writeStderr(
              `[system one verification: ${verification.failedRequirements.length} unmet requirement(s) — running 1 bounded repair pass]\n`
            )
          }
          currentPrompt = verification.repairPrompt
          continue
        }
      }
    }

    if (options.json && session.getGoalStore().getGoal()) {
      writeStdout(
        `${JSON.stringify({
          type: "goal_finished",
          reason: nextStep.reason,
          goal: session.getGoalStore().getGoal()
        })}\n`
      )
    }
    if (options.json && session.getRsiStore().getLoop()) {
      const finalLoop = session.getRsiStore().getLoop()!
      writeStdout(
        `${JSON.stringify({
          type: "rsi_finished",
          reason: nextStep.reason,
          loop: finalLoop,
          scorecard: formatRsiScorecard(finalLoop)
        })}\n`
      )
    }
    currentPrompt = undefined
  }

  if (options.json) {
    const spans = session.getComponentSpans()
    if (spans.length > 0) {
      writeStdout(
        `${JSON.stringify({
          type: "policy_trace",
          policyManifestDigest: session.getPolicyManifest().manifestDigest,
          componentSpans: spans
        })}\n`
      )
    }
  }

  if (receivedSignal !== undefined || turnAbort.signal.aborted) {
    const code = receivedSignal ? SIGNAL_EXIT_CODES[receivedSignal] : 130
    if (options.json) {
      writeStdout(
        `${JSON.stringify({
          type: "aborted",
          signal: receivedSignal ?? "ABORT",
          exitCode: code
        })}\n`
      )
    } else {
      writeStderr(`\nAborted${receivedSignal ? ` (${receivedSignal})` : ""}.\n`)
    }
    return code
  }

  return 0
  } finally {
    session.disposeLsp()
    try {
      mcpManager?.disconnectAll()
    } catch {
      // Best-effort MCP cleanup on exit
    }
    removeSignalHandlers?.()
    options.signal?.removeEventListener("abort", onExternalAbort)
  }
}
