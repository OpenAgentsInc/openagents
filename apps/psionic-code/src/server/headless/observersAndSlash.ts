/**
 * Headless session/fetch observers, bidirectional control handlers, slash-command
 * dispatch, and `HeadlessRunOptions` contract extracted from `server/headlessHost.ts`.
 */
import { execFileSync } from "node:child_process"
import { PSIONIC_HEADLESS_SCHEMA_VERSION } from "@openagentsinc/shared/psionic-code-wire.ts"
import * as Cause from "effect/Cause"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import { tbenchCapabilities } from "#capabilities/tbench"
import type { TBenchControllerLike } from "../../capabilities/tbench.types.ts"
import type { SlashActionResult } from "../../chat/commandRegistry.ts"
import type { CompactionResult } from "../../chat/compaction.ts"
import type { DecisionGateSettings } from "../../chat/decisionGate.ts"
import {
  parseAgentPermissionMode,
  type AgentPermissionMode,
  type ToolApprovalDecision,
  type ToolApprovalRequest
} from "../../chat/permissions.ts"
import type { ReasoningEffortProfile } from "../../chat/preferences.ts"
import {
  computeRetryDelayMs,
  isRetryableHttpStatus,
  isRetryableNetworkError,
  parseRetryAfterMs,
  type ExecutionMode
} from "../../chat/provider.ts"
import {
  isInferenceOptimizationLoop,
  materializeRsiInferenceTheoryGate
} from "../../chat/rsiMode.ts"
import type { ChatSession } from "../../chat/session.ts"
import type { RewindMode, RewindSelector } from "../../chat/turnSnapshots.ts"
import type { IsolatedWorktreeHandle } from "../../chat/worktreeIsolation.ts"
import {
  matchesHookSpec,
  type HookDefinition,
  type HookEventPayload,
  type HookExecutionResult
} from "../../hooks/schema.ts"
import type { McpManager } from "../../mcp/client.ts"
import {
  DEFAULT_AUTO_PRINT_STDIN_PEEK_TIMEOUT_MS,
  DEFAULT_MAX_STDIN_BYTES,
  DEFAULT_STDIN_READINESS_TIMEOUT_MS,
  HeadlessControlChannel,
  StreamJsonInputReader,
  buildHeadlessWorktreeInfo,
  combinePromptWithStdin,
  detectNonTtyAutoPrint,
  estimateUsageCostUsd,
  extractJsonFromModelOutput,
  finalizeHeadlessWorktree,
  formatHeadlessWorktreeNotice,
  loadJsonSchemaInput,
  readPipedStdin,
  shouldAutoEnterPrintMode,
  tryRunAttachedDaemonHeadlessTurn,
  validateJsonAgainstSchema,
  type AutoPrintDetectionResult,
  type AutoPrintReason,
  type AutoPrintStdinOptions,
  type HeadlessControlChannelOptions,
  type HeadlessControlHandlers,
  type ReadPipedStdinOptions,
  type StreamJsonInputReaderOptions
} from "../../modes/headlessSupport.ts"
import {
  DEFAULT_CONTROL_REQUEST_TIMEOUT_MS,
  HeadlessControlSubtypeSchema,
  HeadlessInputFormatSchema,
  HeadlessJsonResultSchema,
  HeadlessNdjsonEvent,
  HeadlessOutputFormatSchema,
  HeadlessUsageSchema,
  HeadlessWorktreeInfoSchema,
  createHeadlessEventEmitter,
  extractUserMessageText,
  installStdoutGuard,
  isPartialChatTurnEvent,
  ndjsonSafeStringify,
  parseCanUseToolControlResponse,
  parseHeadlessStreamInputLine,
  type HeadlessControlRequestBody,
  type HeadlessControlRequestEnvelope,
  type HeadlessControlResponseBody,
  type HeadlessControlResponseEnvelope,
  type HeadlessControlSubtype,
  type HeadlessEventEmitter,
  type HeadlessEventEmitterOptions,
  type HeadlessInputFormat,
  type HeadlessJsonResult,
  type HeadlessOutputFormat,
  type HeadlessStreamInputMessage,
  type HeadlessUsage,
  type HeadlessUserInputMessage,
  type HeadlessWorktreeInfo,
  type ParsedStreamInputLineResult,
  type StdoutGuardHandle,
  type StdoutGuardOptions
} from "../../modes/streamJsonProtocol.ts"
import type { TaskState } from "../../runtime/taskRuntime.ts"
import {
  createSessionAnalysisFix,
  fetchDaemonDayToDayConfig,
  fetchSessionAnalysis,
  fileSessionAnalysisIssue,
  formatAnalysisSummaryText,
  formatDayToDayProfileStatusText,
  markSessionFuckedRun,
  pinSessionGoldenTrace,
  runSessionAnalysisCritique,
  updateDaemonDayToDayConfig,
  updateSessionAnalysisConfig
} from "../../tui/daemonZeratulClient.ts"
import {
  formatZeratulAgentStatusReport,
  probeZeratulThreeTierStack
} from "../../tui/zeratulDiagnostics.ts"
import {
  formatDayToDayProfileLabel,
  isValidDayToDayProfileInput,
  normalizeDayToDayProfileName,
  type DayToDayProfileName
} from "../../tui/zeratulHud.ts"

export interface HeadlessSessionObserversHandle {
  readonly detach: () => void
  readonly setManualCompact: (active: boolean) => void
}

export function attachHeadlessSessionObservers(
  session: ChatSession,
  emitter: HeadlessEventEmitter
): HeadlessSessionObserversHandle {
  const cleanups: Array<() => void> = []
  const taskRuntime = session.getTaskRuntime()
  const seenTasks = new Map<string, { status: TaskState["status"]; outputOffset: number }>()
  for (const existing of taskRuntime.listTasks()) {
    seenTasks.set(String(existing.id), {
      status: existing.status,
      outputOffset: existing.outputOffset
    })
  }
  const unsubTasks = taskRuntime.subscribe(() => {
    for (const task of taskRuntime.listTasks()) {
      const id = String(task.id)
      const prev = seenTasks.get(id)
      if (!prev) {
        seenTasks.set(id, { status: task.status, outputOffset: task.outputOffset })
        emitter.emitTaskStarted({
          taskId: id,
          kind: task.kind,
          label: task.label,
          outputFile: task.outputFile,
          startedAt: task.startedAt
        })
        if (task.status !== "running") {
          emitter.emitTaskNotification({
            taskId: id,
            kind: task.kind,
            status: task.status,
            label: task.label,
            outputFile: task.outputFile,
            exitCode: task.exitCode,
            error: task.error,
            durationMs:
              task.finishedAt !== undefined
                ? Math.max(0, task.finishedAt - task.startedAt)
                : undefined
          })
        }
        continue
      }
      if (task.status === "running" && task.outputOffset > prev.outputOffset) {
        prev.outputOffset = task.outputOffset
        emitter.emitTaskProgress({
          taskId: id,
          kind: task.kind,
          label: task.label,
          status: task.status,
          outputOffset: task.outputOffset
        })
      } else if (prev.status === "running" && task.status !== "running") {
        prev.status = task.status
        prev.outputOffset = task.outputOffset
        emitter.emitTaskNotification({
          taskId: id,
          kind: task.kind,
          status: task.status,
          label: task.label,
          outputFile: task.outputFile,
          exitCode: task.exitCode,
          error: task.error,
          durationMs:
            task.finishedAt !== undefined
              ? Math.max(0, task.finishedAt - task.startedAt)
              : undefined
        })
      }
    }
  })
  cleanups.push(unsubTasks)

  if (emitter.includeHookEvents) {
    const hookRunner = session.getHookRunner()
    const origDispatch = hookRunner.dispatch.bind(hookRunner)
    let hookSeq = 0
    hookRunner.dispatch = ((
      payload: HookEventPayload,
      overrides?: Parameters<typeof hookRunner.dispatch>[1]
    ) => {
      const snapshot = hookRunner.getSnapshot()
      const matched: Array<{ readonly hook: HookDefinition; readonly hookId: string }> = []
      for (let i = 0; i < snapshot.length; i += 1) {
        const hook = snapshot[i]!
        if (matchesHookSpec(hook, payload)) {
          hookSeq += 1
          const hookId = `hook_${hookSeq}_${i}`
          matched.push({ hook, hookId })
          emitter.emitHookStarted({
            hookId,
            hookName: hook.name ?? `${hook.event}[${i}]`,
            hookEvent: payload.event,
            backend: hook.type,
            matcher: hook.matcher
          })
        }
      }
      return origDispatch(payload, overrides).pipe(
        Effect.tap((dispatchResult) =>
          Effect.sync(() => {
            dispatchResult.results.forEach((res: HookExecutionResult, idx: number) => {
              const hookId = matched[idx]?.hookId ?? `hook_${++hookSeq}`
              if (res.additionalContext !== undefined && res.additionalContext.length > 0) {
                emitter.emitHookProgress({
                  hookId,
                  hookName: res.hookName,
                  hookEvent: res.event,
                  output: res.additionalContext
                })
              }
              emitter.emitHookResponse({
                hookId,
                hookName: res.hookName,
                hookEvent: res.event,
                backend: res.backend,
                ok: res.ok,
                outcome: res.ok ? "success" : "error",
                durationMs: res.durationMs,
                exitCode: res.exitCode,
                decision: res.decision,
                reason: res.reason,
                error: res.error
              })
            })
          })
        )
      )
    }) as typeof hookRunner.dispatch
    cleanups.push(() => {
      hookRunner.dispatch = origDispatch
    })
  }

  const origApplyCompaction = session.applyCompaction.bind(session)
  let inManualSlashCompact = false
  session.applyCompaction = ((result: CompactionResult) => {
    origApplyCompaction(result)
    if (!inManualSlashCompact) {
      emitter.emitCompactBoundary({
        trigger: "auto",
        preTokens: result.beforeTokens,
        postTokens: result.afterTokens,
        beforeMessages: result.beforeMessages,
        afterMessages: result.afterMessages,
        summary: result.summary
      })
    }
  }) as typeof session.applyCompaction
  cleanups.push(() => {
    session.applyCompaction = origApplyCompaction
  })

  return {
    setManualCompact: (active: boolean) => {
      inManualSlashCompact = active
    },
    detach: () => {
      for (let i = cleanups.length - 1; i >= 0; i -= 1) {
        try {
          cleanups[i]!()
        } catch {
          // Best-effort observer cleanup
        }
      }
    }
  }
}

export function createObservingFetch(
  baseFetch: typeof fetch,
  emitter: HeadlessEventEmitter,
  getMeta: () => { readonly provider: string; readonly model: string }
): typeof fetch {
  let retryAttempt = 0
  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    const isModelProbe = url.endsWith("/models")
    try {
      const response = await baseFetch(input, init)
      if (!isModelProbe) {
        const { provider, model } = getMeta()
        const retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"))
        const remainingRaw = response.headers.get("x-ratelimit-remaining")
        const resetRaw = response.headers.get("x-ratelimit-reset")
        const resetsAt =
          resetRaw !== null && Number.isFinite(Number(resetRaw)) ? Number(resetRaw) : undefined

        if (response.status === 429) {
          emitter.emitRateLimit({
            status: "rejected",
            retryAfterMs,
            resetsAt,
            message: `HTTP 429 rate limited by ${provider}`,
            provider,
            model
          })
        } else if (remainingRaw !== null && Number(remainingRaw) === 0 && response.ok) {
          emitter.emitRateLimit({
            status: "allowed_warning",
            retryAfterMs,
            resetsAt,
            message: "Rate limit remaining reached 0",
            provider,
            model
          })
        }

        if (isRetryableHttpStatus(response.status)) {
          retryAttempt += 1
          const delayMs = computeRetryDelayMs(retryAttempt - 1, { retryAfterMs })
          emitter.emitApiRetry({
            attempt: retryAttempt,
            maxRetries: 3,
            delayMs,
            status: response.status,
            reason: `HTTP ${response.status}`,
            provider,
            model
          })
        } else if (response.ok) {
          retryAttempt = 0
        }
      }
      return response
    } catch (err) {
      if (!isModelProbe && isRetryableNetworkError(err)) {
        const { provider, model } = getMeta()
        retryAttempt += 1
        const delayMs = computeRetryDelayMs(retryAttempt - 1)
        emitter.emitApiRetry({
          attempt: retryAttempt,
          maxRetries: 3,
          delayMs,
          reason: err instanceof Error ? err.message : String(err),
          provider,
          model
        })
      }
      throw err
    }
  }) as typeof fetch
}

export function createSessionControlHandlers(options: {
  readonly session: ChatSession
  readonly mcpManager?: McpManager | undefined
  readonly onInterrupt: () => { readonly interrupted: boolean; readonly hadActiveTurn: boolean }
}): HeadlessControlHandlers {
  const { session, mcpManager, onInterrupt } = options
  return {
    onInterrupt,
    onCanUseTool: (req) => {
      const rawArgs = req.raw_args ?? (req.input !== undefined ? JSON.stringify(req.input) : "{}")
      const decision = session.evaluateToolPermission(req.tool_name, {
        isReadOnly: req.read_only === true,
        rawArgs,
        parsedInput: req.input
      })
      return {
        behavior: decision.behavior,
        allowed: decision.behavior === "allow",
        ...(decision.reason !== undefined ? { reason: decision.reason } : {}),
        mode: session.getPermissionMode()
      }
    },
    onSetModel: (nextModel) => {
      const previousModel = session.getEndpoint().model
      session.setModel(nextModel)
      return { model: session.getEndpoint().model, previousModel }
    },
    onSetPermissionMode: (rawMode) => {
      const parsedMode = parseAgentPermissionMode(rawMode)
      if (!parsedMode) {
        throw new Error(
          `Invalid permission mode '${rawMode}'. Expected auto, ask, manual, acceptEdits, dontAsk, or bypassPermissions.`
        )
      }
      const previousMode = session.getPermissionMode()
      session.setPermissionMode(parsedMode)
      return { mode: session.getPermissionMode(), previousMode }
    },
    onMcpStatus: () => {
      const servers = (mcpManager?.listServers() ?? []).map((s) => ({
        name: s.spec.name,
        status: s.status,
        transport: s.spec.transport,
        toolCount: s.tools.length,
        ...(s.error !== undefined ? { error: s.error } : {})
      }))
      return { servers, toolCount: mcpManager ? mcpManager.getWorkspaceTools().length : 0 }
    },
    onRewindFiles: (req) => {
      const rewindMode: RewindMode = req.mode ?? "code-only"
      const snapshots = session.getTurnSnapshots().listTurns()
      if (req.dry_run) {
        const filesChanged = Array.from(
          new Set(snapshots.flatMap((snap) => Object.keys(snap.files)))
        )
        return {
          canRewind: snapshots.length > 0,
          dryRun: true,
          mode: rewindMode,
          availableTurns: snapshots.length,
          filesChanged,
          message:
            snapshots.length > 0
              ? `${snapshots.length} turn snapshot(s) available for rewind.`
              : "No turn snapshots available to rewind."
        }
      }

      let selector: RewindSelector = {
        kind: "steps",
        steps: req.steps !== undefined && req.steps > 0 ? Math.floor(req.steps) : 1
      }
      if (req.user_message_id !== undefined && req.user_message_id.trim().length > 0) {
        const targetId = req.user_message_id.trim()
        const matchedSnap = snapshots.find(
          (snap) =>
            snap.id === targetId ||
            snap.userPromptUuid === targetId ||
            `turn-${snap.turn}` === targetId
        )
        if (matchedSnap) {
          selector = { kind: "turn-id", id: matchedSnap.id, turn: matchedSnap.turn }
        } else {
          const turnMatch = /^turn[-_]?(\d+)$/i.exec(targetId)
          if (turnMatch?.[1]) {
            selector = { kind: "turn-id", id: targetId, turn: Number.parseInt(turnMatch[1], 10) }
          }
        }
      } else if (req.turn !== undefined && req.turn >= 0) {
        selector = { kind: "to-turn", turn: Math.floor(req.turn) }
      }

      const res = session.rewind({ selector, mode: rewindMode })
      return {
        ok: res.ok,
        canRewind: res.ok,
        mode: res.mode,
        rewoundTurns: res.rewoundTurns,
        restoredFiles: [...res.restoredFiles],
        removedFiles: [...res.removedFiles],
        filesChanged: [...res.restoredFiles, ...res.removedFiles],
        message: res.message,
        warnings: [...res.warnings]
      }
    }
  }
}

export const HEADLESS_SCHEMA_VERSION = PSIONIC_HEADLESS_SCHEMA_VERSION

export {
  DEFAULT_AUTO_PRINT_STDIN_PEEK_TIMEOUT_MS,
  DEFAULT_CONTROL_REQUEST_TIMEOUT_MS,
  DEFAULT_MAX_STDIN_BYTES,
  DEFAULT_STDIN_READINESS_TIMEOUT_MS,
  HeadlessControlChannel,
  HeadlessControlSubtypeSchema,
  HeadlessInputFormatSchema,
  HeadlessJsonResultSchema,
  HeadlessNdjsonEvent,
  HeadlessOutputFormatSchema,
  HeadlessUsageSchema,
  HeadlessWorktreeInfoSchema,
  StreamJsonInputReader,
  buildHeadlessWorktreeInfo,
  combinePromptWithStdin,
  createHeadlessEventEmitter,
  detectNonTtyAutoPrint,
  estimateUsageCostUsd,
  extractJsonFromModelOutput,
  extractUserMessageText,
  finalizeHeadlessWorktree,
  formatHeadlessWorktreeNotice,
  installStdoutGuard,
  isPartialChatTurnEvent,
  loadJsonSchemaInput,
  ndjsonSafeStringify,
  parseCanUseToolControlResponse,
  parseHeadlessStreamInputLine,
  readPipedStdin,
  shouldAutoEnterPrintMode,
  tryRunAttachedDaemonHeadlessTurn,
  validateJsonAgainstSchema,
  type AutoPrintDetectionResult,
  type AutoPrintReason,
  type AutoPrintStdinOptions,
  type HeadlessControlChannelOptions,
  type HeadlessControlHandlers,
  type HeadlessControlRequestBody,
  type HeadlessControlRequestEnvelope,
  type HeadlessControlResponseBody,
  type HeadlessControlResponseEnvelope,
  type HeadlessControlSubtype,
  type HeadlessEventEmitter,
  type HeadlessEventEmitterOptions,
  type HeadlessInputFormat,
  type HeadlessJsonResult,
  type HeadlessOutputFormat,
  type HeadlessStreamInputMessage,
  type HeadlessUsage,
  type HeadlessUserInputMessage,
  type HeadlessWorktreeInfo,
  type ParsedStreamInputLineResult,
  type ReadPipedStdinOptions,
  type StdoutGuardHandle,
  type StdoutGuardOptions,
  type StreamJsonInputReaderOptions
}

// --- Headless `-p "/..."` Non-Interactive Slash Command & Skill Dispatch ---

export type HeadlessSlashDispatchResult =
  | { readonly kind: "not-slash"; readonly prompt: string }
  | {
      readonly kind: "prompt"
      readonly command: string
      readonly args: string
      readonly prompt: string
      readonly headerMarkdown?: string | undefined
      readonly shouldAutoVerifyBench?: boolean | undefined
    }
  | {
      readonly kind: "output"
      readonly command: string
      readonly args: string
      readonly actionKind: SlashActionResult["kind"]
      readonly text: string
      readonly ok: boolean
      readonly exitCode: number
    }
  | { readonly kind: "exit"; readonly command: string; readonly args: string }

/**
 * Dispatches a non-interactive headless slash command or skill (`-p "/..."`).
 */
function runSessionEffectAsPromise<A, E>(
  session: ChatSession,
  label: string,
  effect: Effect.Effect<A, E>
): Promise<A> {
  const runner = session.getSessionRunner()
  return new Promise<A>((resolve, reject) => {
    let outcomeExit: Exit.Exit<A, E> | undefined
    const fiber = runner.forkBackgroundSync(
      label,
      effect.pipe(
        Effect.exit,
        Effect.tap((exit) =>
          Effect.sync(() => {
            outcomeExit = exit
          })
        ),
        Effect.asVoid
      )
    )
    fiber.addObserver((fiberExit) => {
      if (outcomeExit) {
        if (Exit.isSuccess(outcomeExit)) {
          resolve(outcomeExit.value)
        } else {
          const sq = Cause.squash(outcomeExit.cause)
          reject(sq instanceof Error ? sq : new Error(String(sq)))
        }
        return
      }
      if (Exit.isFailure(fiberExit)) {
        const sq = Cause.squash(fiberExit.cause)
        reject(sq instanceof Error ? sq : new Error(String(sq)))
        return
      }
      reject(new Error(`Headless session fiber '${label}' ended without exit`))
    })
  })
}

export class HeadlessSlashDispatchError extends Data.TaggedError("HeadlessSlashDispatchError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

export function dispatchHeadlessSlashCommandEffect(
  session: ChatSession,
  rawInput: string,
  options: Parameters<typeof dispatchHeadlessSlashCommand>[2] = {}
): Effect.Effect<HeadlessSlashDispatchResult, HeadlessSlashDispatchError> {
  return Effect.tryPromise({
    try: () => dispatchHeadlessSlashCommand(session, rawInput, options),
    catch: (err) =>
      err instanceof HeadlessSlashDispatchError
        ? err
        : new HeadlessSlashDispatchError({
            message: err instanceof Error ? err.message : String(err),
            cause: err
          })
  })
}

export async function dispatchHeadlessSlashCommand(
  session: ChatSession,
  rawInput: string,
  options: {
    readonly cwd?: string | undefined
    readonly mcpManager?: McpManager | undefined
    readonly tbenchController?: TBenchControllerLike | undefined
    readonly fetchImpl?: typeof fetch | undefined
    readonly signal?: AbortSignal | undefined
    readonly onApprovalRequest?:
      | ((request: ToolApprovalRequest) => Promise<ToolApprovalDecision>)
      | undefined
    readonly onCompactBoundary?:
      | ((info: {
          readonly trigger: "manual" | "auto"
          readonly preTokens: number
          readonly postTokens: number
          readonly beforeMessages: number
          readonly afterMessages: number
          readonly summary: string
        }) => void)
      | undefined
  } = {}
): Promise<HeadlessSlashDispatchResult> {
  const trimmed = rawInput.trim()
  if (!trimmed.startsWith("/")) {
    return { kind: "not-slash", prompt: rawInput }
  }

  const spaceIdx = trimmed.search(/\s/)
  const commandToken = (spaceIdx === -1 ? trimmed.slice(1) : trimmed.slice(1, spaceIdx)).trim()
  const rawArgs = spaceIdx === -1 ? "" : trimmed.slice(spaceIdx).trim()

  if (commandToken.length === 0 || commandToken.includes("/")) {
    return { kind: "not-slash", prompt: rawInput }
  }

  const known = session.getCommandRegistry().resolve(commandToken)
  if (!known && commandToken.includes(".")) {
    return { kind: "not-slash", prompt: rawInput }
  }

  const out = (
    actionKind: SlashActionResult["kind"],
    text: string,
    ok: boolean = true,
    exitCode: number = ok ? 0 : 1
  ): HeadlessSlashDispatchResult => ({
    kind: "output",
    command: commandToken,
    args: rawArgs,
    actionKind,
    text,
    ok,
    exitCode
  })

  const lowerCmd = commandToken.toLowerCase()
  const lowerArgs = rawArgs.trim().toLowerCase()
  if (lowerCmd === "agent" && (lowerArgs.length === 0 || lowerArgs === "status")) {
    const snap = await probeZeratulThreeTierStack({ fetchImpl: options.fetchImpl })
    return out("output", formatZeratulAgentStatusReport(snap, session.getEndpoint()), true, 0)
  }
  if (lowerCmd === "profile") {
    if (lowerArgs.length === 0 || lowerArgs === "status") {
      const cur = await fetchDaemonDayToDayConfig({ fetchImpl: options.fetchImpl })
      return out("output", formatDayToDayProfileStatusText(cur), true, 0)
    }
    if (!isValidDayToDayProfileInput(lowerArgs)) {
      return out("output", "Usage: /profile <frugal|balanced|max-speed|status>", false, 2)
    }
    const nextProfile = normalizeDayToDayProfileName(lowerArgs)
    const updated = await updateDaemonDayToDayConfig(
      { profile: nextProfile },
      { fetchImpl: options.fetchImpl }
    )
    const label = formatDayToDayProfileLabel(updated.state.profile)
    return out(
      "output",
      `Day-to-Day profile switched to ${label} (cap $${updated.state.budgetUsd.toFixed(2)} GA · ${updated.state.source}).`,
      updated.ok,
      updated.ok ? 0 : 1
    )
  }
  if (lowerCmd === "analysis") {
    const [sub = "status", ...rest] = rawArgs.trim().split(/\s+/).filter(Boolean)
    const subLower = sub.toLowerCase()
    const targetSid = "active"
    const clientOpts = { fetchImpl: options.fetchImpl }
    if (subLower === "on" || subLower === "off") {
      const enabled = subLower === "on"
      const res = await updateSessionAnalysisConfig(targetSid, { enabled }, clientOpts)
      return out(
        "output",
        res.ok
          ? `Analysis Mode ${enabled ? "enabled" : "disabled"}.`
          : `Analysis config update failed: ${res.error ?? "unknown error"}`,
        res.ok,
        res.ok ? 0 : 1
      )
    }
    if (subLower === "neon" || subLower === "carbon") {
      const model = subLower === "carbon" ? "google/gemini-4-carbon" : "google/gemini-4-neon"
      const res = await updateSessionAnalysisConfig(targetSid, { enabled: true, model }, clientOpts)
      return out(
        "output",
        res.ok
          ? `Analysis Mode enabled with Gemini 4 ${subLower === "carbon" ? "Carbon" : "Neon"}.`
          : `Failed to switch Analysis model: ${res.error ?? "unknown error"}`,
        res.ok,
        res.ok ? 0 : 1
      )
    }
    if (subLower === "run") {
      const optModel = rest[0]?.toLowerCase()
      const targetModel =
        optModel === "carbon"
          ? "google/gemini-4-carbon"
          : optModel === "neon"
            ? "google/gemini-4-neon"
            : undefined
      const res = await runSessionAnalysisCritique(targetSid, targetModel, clientOpts)
      return out(
        "output",
        res.ok && res.report
          ? formatAnalysisSummaryText(res.report)
          : `Analysis run failed: ${res.error ?? "unknown error"}`,
        res.ok,
        res.ok ? 0 : 1
      )
    }
    if (subLower === "pin" || subLower === "pin-golden") {
      const res = await pinSessionGoldenTrace(targetSid, rest.join(" ").trim() || undefined, clientOpts)
      return out(
        "output",
        res.ok
          ? `Pinned Golden Trace${res.id ? ` (${res.id})` : ""}${res.corpusPath ? ` -> ${res.corpusPath}` : ""}`
          : `Pin Golden failed: ${res.error ?? "unknown error"}`,
        res.ok,
        res.ok ? 0 : 1
      )
    }
    if (subLower === "fucked" || subLower === "bad" || subLower === "mark-fucked") {
      const res = await markSessionFuckedRun(targetSid, rest.join(" ").trim() || undefined, clientOpts)
      return out(
        "output",
        res.ok
          ? `Marked Fucked Run${res.id ? ` (${res.id})` : ""}${res.bucket ? ` · bucket=${res.bucket}` : ""}`
          : `Mark Fucked failed: ${res.error ?? "unknown error"}`,
        res.ok,
        res.ok ? 0 : 1
      )
    }
    if (subLower === "fix" || subLower === "fix-session") {
      const res = await createSessionAnalysisFix(targetSid, clientOpts)
      return out(
        "output",
        res.ok
          ? `Created isolated Analysis fix session: ${res.newSessionId ?? "ready"}`
          : `Fix session failed: ${res.error ?? "unknown error"}`,
        res.ok,
        res.ok ? 0 : 1
      )
    }
    if (subLower === "issue" || subLower === "file-issue") {
      const res = await fileSessionAnalysisIssue(targetSid, clientOpts)
      return out(
        "output",
        res.ok
          ? `Filed GitHub issue ${res.issueNumber ? `#${res.issueNumber}` : ""}${res.issueUrl ? ` · ${res.issueUrl}` : ""}`.trim()
          : `File issue failed: ${res.error ?? "unknown error"}`,
        res.ok,
        res.ok ? 0 : 1
      )
    }
    const res = await fetchSessionAnalysis(targetSid, clientOpts)
    return out(
      "output",
      res.ok && res.report
        ? formatAnalysisSummaryText(res.report)
        : `Analysis status unavailable: ${res.error ?? "no report yet"}`,
      res.ok,
      res.ok ? 0 : 1
    )
  }

  const action = session.handleInput(trimmed)

  switch (action.kind) {
    case "prompt":
    case "goal-run":
      return { kind: "prompt", command: commandToken, args: rawArgs, prompt: action.prompt }
    case "rsi-run": {
      let prompt = action.prompt
      if (
        action.loop &&
        action.loop.mode === "local" &&
        action.loop.shiftCount === 0 &&
        isInferenceOptimizationLoop(action.loop)
      ) {
        const ep = session.getEndpoint()
        const gated = await materializeRsiInferenceTheoryGate({
          store: session.getRsiStore(),
          loop: action.loop,
          cwd: session.getCwd(),
          baseUrl: ep.provider.startsWith("psionic") ? ep.baseUrl : undefined,
          fetchImpl: options.fetchImpl
        })
        prompt = gated.prompt
      }
      return { kind: "prompt", command: commandToken, args: rawArgs, prompt }
    }

    case "skill-fork": {
      const forked = await runSessionEffectAsPromise(
        session,
        `headless.skillFork:${action.skillName}`,
        session.runForkedSkill(action.skillName, action.args, {
          signal: options.signal,
          fetchImpl: options.fetchImpl,
          onApprovalRequest: options.onApprovalRequest
        })
      )
      return out("skill-fork", forked.content, forked.ok, forked.ok ? 0 : 1)
    }

    case "output": {
      if (action.backgroundEffect) {
        await runSessionEffectAsPromise(
          session,
          "headless.slashBackground",
          action.backgroundEffect
        )
      }
      if (action.openPicker && action.text.trim().length === 0) {
        return out(
          "output",
          `Command '/${commandToken}' opens an interactive picker and requires a TTY.`,
          false,
          2
        )
      }
      const isUnknown = action.text.startsWith(`Unknown command '/`)
      return out("output", action.text, !isUnknown, isUnknown ? 2 : 0)
    }

    case "clear":
      session.clear()
      return out("clear", action.text, true, 0)

    case "compact": {
      const res = await runSessionEffectAsPromise(
        session,
        "headless.compact",
        session.compactHistoryWithDecision(action.focus, {
          driver: action.driver,
          signal: options.signal,
          fetchImpl: options.fetchImpl
        })
      )
      options.onCompactBoundary?.({
        trigger: "manual",
        preTokens: res.beforeTokens,
        postTokens: res.afterTokens,
        beforeMessages: res.beforeMessages,
        afterMessages: res.afterMessages,
        summary: res.summary
      })
      const text =
        res.beforeMessages === 0
          ? "Nothing to compact (conversation history is empty)."
          : `Compacted ${res.beforeMessages} -> ${res.afterMessages} messages (${res.beforeTokens} -> ${res.afterTokens} tokens).`
      return out("compact", text, true, 0)
    }

    case "diff": {
      const cwd = options.cwd ?? session.getCwd()
      try {
        const diffArgs = action.staged ? ["diff", "--staged"] : ["diff"]
        const stdout = execFileSync("git", diffArgs, {
          cwd,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
          timeout: 15_000,
          maxBuffer: 4 * 1024 * 1024
        })
        return out("diff", stdout.trim().length > 0 ? stdout.trimEnd() : "(no git diff)", true, 0)
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        return out("diff", `Failed to run git diff: ${msg}`, false, 1)
      }
    }

    case "rewind":
      return out("rewind", action.text, action.ok, action.ok ? 0 : 1)

    case "permission-changed":
    case "persistent-changed":
    case "coordinator-changed":
    case "trust-changed":
    case "provider-updated":
      return out(action.kind, action.text, true, 0)

    case "mcp": {
      const mgr = options.mcpManager
      if (!mgr) {
        return out(
          "mcp",
          "No MCP manager configured for this headless session.",
          action.action === "status",
          action.action === "status" ? 0 : 1
        )
      }
      if (action.action === "status") return out("mcp", mgr.formatStatus(), true, 0)
      if (action.action === "connect" && action.target) {
        const res = await mgr.connectServer(action.target)
        session.setDynamicTools(mgr.getWorkspaceTools())
        return out("mcp", res.message, res.ok, res.ok ? 0 : 1)
      }
      if (action.action === "disconnect" && action.target) {
        const removed = mgr.disconnectServer(action.target)
        session.setDynamicTools(mgr.getWorkspaceTools())
        return out(
          "mcp",
          removed
            ? `Disconnected MCP server '${action.target}'.`
            : `MCP server '${action.target}' was not connected.`,
          removed,
          removed ? 0 : 1
        )
      }
      return out("mcp", mgr.formatStatus(), true, 0)
    }

    case "exit":
      return { kind: "exit", command: commandToken, args: rawArgs }

    case "tbench": {
      if (!tbenchCapabilities.tbenchEnabled || !options.tbenchController) {
        return out(
          action.kind,
          `Command '/${commandToken}' (${action.kind}) is interactive-only and not supported in headless -p mode.`,
          false,
          2
        )
      }
      const benchRes = await options.tbenchController.executeSlashCommand(action.rawCommand, {
        conversationId: session.getTranscriptSessionId()
      })
      if (benchRes.kind === "error") {
        return out(action.kind, benchRes.error, false, 1)
      }
      if (benchRes.kind === "markdown") {
        return out(action.kind, benchRes.markdown, benchRes.ok, benchRes.ok ? 0 : 1)
      }
      return {
        kind: "prompt",
        command: commandToken,
        args: rawArgs,
        prompt: benchRes.agentPrompt,
        headerMarkdown: benchRes.headerMarkdown,
        shouldAutoVerifyBench: benchRes.shouldAutoVerify
      }
    }

    case "login-browser":
      return out(
        "login-browser",
        action.notice ??
          "OpenAgents Cloud login is required. Run `psi login` or `/login` in interactive mode.",
        true,
        0
      )

    default:
      return out(
        action.kind,
        `Command '/${commandToken}' (${action.kind}) is interactive-only and not supported in headless -p mode.`,
        false,
        2
      )
  }
}

export interface HeadlessRunOptions {
  /** Initial user prompt text (optional when using `inputFormat: "stream-json"` or piped stdin). */
  readonly prompt?: string | undefined
  /** Input mode: `"text"` (default single/piped prompt) or `"stream-json"` (bidirectional NDJSON stdin). */
  readonly inputFormat?: HeadlessInputFormat | undefined
  /** Include partial streaming deltas (`delta`, `reasoning_delta`, `tool_call_draft`) in `stream-json` (default: `true`). */
  readonly includePartialMessages?: boolean | undefined
  /** Include hook lifecycle NDJSON events (`hook_started`, `hook_progress`, `hook_response`) in `stream-json` (default: `false`). */
  readonly includeHookEvents?: boolean | undefined
  /** Timeout in ms for outbound `control_request` RPCs such as `can_use_tool` (default: `30000`). */
  readonly controlRequestTimeoutMs?: number | undefined
  /** Allow headless `-p "/..."` slash command & skill dispatch (default: `true`). */
  readonly allowSlashCommands?: boolean | undefined
  /** Optional saved session ID to resume before running headless turns. */
  readonly resumeSessionId?: string | undefined
  /** Resume the most recent saved session for `cwd` before running headless turns (`--continue`). */
  readonly continueSession?: boolean | undefined
  /** Fork a resumed session into a new session ID instead of appending (`--fork-session`). */
  readonly forkSession?: boolean | undefined
  /** Explicit session ID to use when creating a new transcript (`--session-id`). */
  readonly sessionId?: string | undefined
  /** Optional display name for the session (`--name`). */
  readonly sessionName?: string | undefined
  /** Disable persisting session transcripts to disk (`--no-session-persistence`). */
  readonly noSessionPersistence?: boolean | undefined
  /** Optional session hook definitions (forwarded to `ChatSession`). */
  readonly hooks?: ReadonlyArray<HookDefinition> | undefined
  /** Optional piped stdin text to combine with `prompt`. */
  readonly stdinText?: string | undefined
  /** Optional readable stream to read piped stdin (or NDJSON messages in `inputFormat: "stream-json"`). */
  readonly stdinStream?: NodeJS.ReadableStream | undefined
  /** Bounded readiness peek timeout in ms for `stdinStream` (default: 200ms). */
  readonly stdinReadinessTimeoutMs?: number | undefined
  readonly mode?: ExecutionMode | undefined
  readonly baseUrl?: string | undefined
  readonly model?: string | undefined
  readonly executionStrategy?: "kv-append" | "zeratul-crafted" | undefined
  readonly profile?: DayToDayProfileName | undefined
  readonly analysis?: boolean | undefined
  readonly subagentModel?: string | undefined
  readonly apiKey?: string | undefined
  readonly systemPrompt?: string | undefined
  readonly appendSystemPrompt?: string | undefined
  readonly reasoningEffort?: ReasoningEffortProfile | undefined
  readonly subagentEffort?: ReasoningEffortProfile | "inherit" | undefined
  readonly permissionMode?: AgentPermissionMode | undefined
  readonly bare?: boolean | undefined
  readonly allowedTools?: ReadonlyArray<string> | undefined
  readonly disallowedTools?: ReadonlyArray<string> | undefined
  readonly tools?: ReadonlyArray<string> | undefined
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
  readonly coordinatorMode?: boolean | undefined
  /** General turn cap outside `/goal` and `/rsi`. */
  readonly maxTurns?: number | undefined
  /** Optional per-turn tool round cap forwarded to `ChatSession`. */
  readonly maxToolRounds?: number | undefined
  /** General USD spend cap outside `/goal` and `/rsi`. */
  readonly maxBudgetUsd?: number | undefined
  /** Optional custom USD estimator override (primarily for deterministic tests). */
  readonly estimateCostUsd?:
    | ((usage: {
        readonly inputTokens: number
        readonly outputTokens: number
        readonly model: string
      }) => number)
    | undefined
  /** Inline JSON Schema string or path to a `.json` schema file for structured final output. */
  readonly jsonSchema?: string | undefined
  /** Maximum bounded repair retries when `--json-schema` validation fails (default: 2). */
  readonly maxSchemaRetries?: number | undefined
  /** Output mode: `"text"` (default), `"json"` (single envelope), or `"stream-json"` (versioned NDJSON). */
  readonly outputFormat?: HeadlessOutputFormat | undefined
  /** Legacy alias for `outputFormat: "stream-json"`. */
  readonly json?: boolean | undefined
  /** Install `installStdoutGuard` in `json`/`stream-json` modes (default: `true`). */
  readonly enableStdoutGuard?: boolean | undefined
  readonly cwd?: string | undefined
  /** Isolated Git worktree handle created via `--worktree` for this headless run. */
  readonly worktree?: IsolatedWorktreeHandle | undefined
  /** Remove an unchanged `--worktree` and branch on successful exit (`--worktree-cleanup`). */
  readonly worktreeCleanup?: boolean | undefined
  readonly homeDir?: string | undefined
  readonly memoryDir?: string | undefined
  readonly enableCodeMode?: boolean | undefined
  readonly mcpServers?: ReadonlyArray<string> | boolean | undefined
  readonly mcpManager?: McpManager | undefined
  readonly mcpFetchImpl?: typeof fetch | undefined
  /** Optional MCP tool name delegated to handle headless permission prompts (`--permission-prompt-tool`). */
  readonly permissionPromptTool?: string | undefined
  /** Explicit `--trust-workspace` flag unlocking repo-local settings and `.mcp.json` in headless mode. */
  readonly trustWorkspace?: boolean | undefined
  /** Enforce workspace trust gate in headless mode (default: `true`). */
  readonly enforceWorkspaceTrust?: boolean | undefined
  readonly managedSettingsPath?: string | undefined
  readonly scrubEnv?: boolean | undefined
  readonly envAllowlist?: ReadonlyArray<string> | undefined
  readonly signal?: AbortSignal | undefined
  readonly installSignalHandlers?: boolean | undefined
  readonly writeStdout?: ((chunk: string) => void) | undefined
  readonly writeStderr?: ((chunk: string) => void) | undefined
  readonly fetchImpl?: typeof fetch | undefined
  /** Explicit loopback daemon URL (`--server http://127.0.0.1:PORT`). */
  readonly server?: string | undefined
  readonly token?: string | undefined
  /** Force standalone zero-TCP in-process execution (`--standalone`). */
  readonly standalone?: boolean | undefined
  readonly serviceFile?: string | undefined
  readonly daemonDir?: string | undefined
}
