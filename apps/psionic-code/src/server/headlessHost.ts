/**
 * Layer 8 — Headless streaming print mode (`psionic-code -p "..." [--output-format=text|json|stream-json]`)
 * with piped stdin & non-TTY auto-print support, bidirectional `--input-format=stream-json`
 * multi-turn & `control_request`/`control_response` protocol, strict NDJSON wire hygiene
 * (`ndjsonSafeStringify` + `installStdoutGuard`), versioned Effect `Schema` NDJSON events,
 * headless `-p "/..."` slash command & skill dispatch, `--json-schema` validation & bounded
 * repair retries, general `--max-turns` / `--max-budget-usd` caps, and autonomous `/goal` & `/rsi` loops.
 *
 * Runs cleanly under both Node 24+ and Bun 1.4+ without importing `@opentui/core`.
 */
import { execFileSync } from "node:child_process"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import { tbenchCapabilities } from "#capabilities/tbench"
import type { TBenchControllerLike } from "../capabilities/tbench.types.ts"
import type { SlashActionResult } from "../chat/commandRegistry.ts"
import type { CompactionResult } from "../chat/compaction.ts"
import type { DecisionGateSettings } from "../chat/decisionGate.ts"
import {
  parseAgentPermissionMode,
  type AgentPermissionMode,
  type ToolApprovalDecision,
  type ToolApprovalRequest
} from "../chat/permissions.ts"
import {
  DEFAULT_REASONING_EFFORT,
  ReasoningEffortProfile,
  readStoredPreferences
} from "../chat/preferences.ts"
import {
  ChatTurnEvent,
  computeRetryDelayMs,
  isRetryableHttpStatus,
  isRetryableNetworkError,
  parseRetryAfterMs,
  resolveChatSelection,
  type ExecutionMode
} from "../chat/provider.ts"
import {
  buildRsiStartPrompt,
  formatRsiScorecard,
  isInferenceOptimizationLoop,
  materializeRsiInferenceTheoryGate
} from "../chat/rsiMode.ts"
import { ChatSession } from "../chat/session.ts"
import type { RewindMode, RewindSelector } from "../chat/turnSnapshots.ts"
import {
  createSessionTranscript,
  loadSavedSession,
  openExistingSessionTranscript,
  type SessionTranscriptWriter
} from "../chat/transcript.ts"
import { writeCliDebugLog } from "../cliArgs.ts"
import {
  matchesHookSpec,
  type HookDefinition,
  type HookEventPayload,
  type HookExecutionResult
} from "../hooks/schema.ts"
import { McpManager } from "../mcp/client.ts"
import { listAutoConnectablePluginMcpServerNames } from "../plugins/mcpLoader.ts"
import type { TaskState } from "../runtime/taskRuntime.ts"
import {
  SIGNAL_EXIT_CODES,
  ShutdownCoordinator,
  type ShutdownSignal
} from "../runtime/shutdown.ts"
import { resolveWorkspaceTrustGate } from "../runtime/trust.ts"
import { loadPolicyManifestFile, type PolicyManifest } from "../systemone/manifest.ts"
import { PSIONIC_HEADLESS_SCHEMA_VERSION } from "@openagentsinc/shared/psionic-code-wire.ts"
import {
  DEFAULT_AUTO_PRINT_STDIN_PEEK_TIMEOUT_MS,
  DEFAULT_MAX_STDIN_BYTES,
  DEFAULT_STDIN_READINESS_TIMEOUT_MS,
  HeadlessControlChannel,
  StreamJsonInputReader,
  combinePromptWithStdin,
  detectNonTtyAutoPrint,
  estimateUsageCostUsd,
  extractJsonFromModelOutput,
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
} from "../modes/headlessSupport.ts"
import {
  DEFAULT_CONTROL_REQUEST_TIMEOUT_MS,
  HeadlessControlSubtypeSchema,
  HeadlessInputFormatSchema,
  HeadlessJsonResultSchema,
  HeadlessNdjsonEvent,
  HeadlessOutputFormatSchema,
  HeadlessUsageSchema,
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
  type ParsedStreamInputLineResult,
  type StdoutGuardHandle,
  type StdoutGuardOptions
} from "../modes/streamJsonProtocol.ts"

const runHeadlessBoundary = Effect.runPromiseWith(Context.empty())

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
              task.finishedAt !== undefined ? Math.max(0, task.finishedAt - task.startedAt) : undefined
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
            task.finishedAt !== undefined ? Math.max(0, task.finishedAt - task.startedAt) : undefined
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
  StreamJsonInputReader,
  combinePromptWithStdin,
  createHeadlessEventEmitter,
  detectNonTtyAutoPrint,
  estimateUsageCostUsd,
  extractJsonFromModelOutput,
  extractUserMessageText,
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

  const action = session.handleInput(trimmed)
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
      const forked = await runHeadlessBoundary(
        session.runForkedSkill(action.skillName, action.args, {
          signal: options.signal,
          fetchImpl: options.fetchImpl,
          onApprovalRequest: options.onApprovalRequest
        })
      )
      return out("skill-fork", forked.content, forked.ok, forked.ok ? 0 : 1)
    }

    case "output": {
      if (action.openPicker && action.text.trim().length === 0) {
        return out("output", `Command '/${commandToken}' opens an interactive picker and requires a TTY.`, false, 2)
      }
      const isUnknown = action.text.startsWith(`Unknown command '/`)
      return out("output", action.text, !isUnknown, isUnknown ? 2 : 0)
    }

    case "clear":
      session.clear()
      return out("clear", action.text, true, 0)

    case "compact": {
      const res = await runHeadlessBoundary(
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
  readonly subagentModel?: string | undefined
  readonly apiKey?: string | undefined
  readonly systemPrompt?: string | undefined
  readonly appendSystemPrompt?: string | undefined
  readonly reasoningEffort?: ReasoningEffortProfile | undefined
  readonly subagentEffort?: ReasoningEffortProfile | "inherit" | undefined
  readonly permissionMode?: AgentPermissionMode | undefined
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

  const emitEarlyError = (
    exitCode: number,
    error: string,
    stopReason: string,
    provider: string,
    model: string
  ): number => {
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

    const canRouteViaDaemon =
      options.server !== undefined ||
      (options.standalone !== true &&
        options.fetchImpl === undefined &&
        !isBidirectional &&
        options.jsonSchema === undefined &&
        options.goal === undefined &&
        options.rsi === undefined &&
        options.mcpManager === undefined &&
        options.mcpServers === undefined &&
        options.hooks === undefined &&
        !combinedPrompt.trim().startsWith("/"))

    if (canRouteViaDaemon && combinedPrompt.trim().length > 0) {
      const daemonOutcome = await tryRunAttachedDaemonHeadlessTurn({
        prompt: combinedPrompt,
        cwd: effectiveCwd,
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

    const resolved = await runHeadlessBoundary(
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

    const allowDeferredEndpointForSlash =
      options.allowSlashCommands !== false &&
      !options.goal &&
      !options.rsi &&
      combinedPrompt.trim().startsWith("/")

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
        return emitEarlyError(2, loaded.error, "error", endpoint.provider, endpoint.model)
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
    const persistEnabled =
      options.noSessionPersistence !== true &&
      process.env["PSIONIC_NO_SESSION_PERSISTENCE"] !== "1"
    const transcript: SessionTranscriptWriter | undefined = !persistEnabled
      ? undefined
      : loadedSession && !atifResumeFile && options.forkSession !== true
        ? openExistingSessionTranscript(loadedSession.summary.filePath, loadedSession.summary.sessionId)
        : createSessionTranscript({
            cwd: effectiveCwd,
            endpoint,
            homeDir: options.homeDir,
            sessionId: options.sessionId
          })

    const effectiveAppendSystemPrompt =
      options.appendSystemPrompt ?? process.env["PSIONIC_APPEND_SYSTEM_PROMPT"]
    const normalizedExplicitSystemPrompt =
      options.systemPrompt !== undefined &&
      effectiveAppendSystemPrompt !== undefined &&
      effectiveAppendSystemPrompt.length > 0 &&
      options.systemPrompt.endsWith(`\n\n${effectiveAppendSystemPrompt}`)
        ? options.systemPrompt.slice(0, -`\n\n${effectiveAppendSystemPrompt}`.length)
        : options.systemPrompt

    const session = new ChatSession(
      endpoint,
      normalizedExplicitSystemPrompt,
      catalog,
      mode,
      cloudAuth,
      undefined,
      effectiveCwd,
      transcript,
      {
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
        ...(effectiveAppendSystemPrompt !== undefined
          ? { appendSystemPrompt: effectiveAppendSystemPrompt }
          : {}),
        ...(loadedJsonSchema ? { jsonSchema: loadedJsonSchema.schema } : {}),
        ...(options.sessionName ? { sessionName: options.sessionName } : {}),
        headless: true
      }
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
      const stats = session.getStats()
      const usage: HeadlessUsage = {
        inputTokens: stats.totalInputTokens,
        outputTokens: stats.totalOutputTokens,
        totalTokens: stats.totalInputTokens + stats.totalOutputTokens
      }
      return {
        usage,
        estimatedCostUsd: computeCostUsd(stats.totalInputTokens, stats.totalOutputTokens)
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
        : listAutoConnectablePluginMcpServerNames(
            session.getPluginRuntime().getAdmittedEntries(),
            { homeDir: options.homeDir }
          )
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

    const formatPromptWithSchema = (prompt: string): string =>
      loadedJsonSchema
        ? `${prompt}\n\nCall \`synthetic_output\` with arguments matching this JSON Schema, or respond ONLY with a single valid JSON value conforming strictly to this JSON Schema (no markdown fences or commentary):\n${loadedJsonSchema.rawSchemaJson}`
        : prompt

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
        ? shutdownCoordinator.installSignalHandlers(["SIGINT", "SIGTERM", "SIGHUP"], (_code, sig) => {
            receivedSignal = sig
            abortAll()
          })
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
    const maxSchemaRetries = Math.max(0, Math.floor(options.maxSchemaRetries ?? 2))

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
    }): void => {
      const { usage, estimatedCostUsd } = getCurrentUsageAndCost()
      const ep = input.useActiveEndpoint ? session.getEndpoint() : endpoint
      const extraStructured =
        input.includeStructuredOutput && structuredOutput !== undefined ? { structuredOutput } : {}
      const extraError = input.error !== undefined ? { error: input.error } : {}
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
          turns: turnsExecuted,
          usage,
          estimatedCostUsd,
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
            turns: turnsExecuted,
            usage,
            estimatedCostUsd,
            stopReason: input.stopReason,
            ...extraError
          })
        }
      }
    }

    const emitAbortedAndReturn = (): number => {
      const code = receivedSignal ? SIGNAL_EXIT_CODES[receivedSignal] : 130
      if (isStreamJson) {
        emitNdjson({
          schemaVersion: HEADLESS_SCHEMA_VERSION,
          type: "aborted",
          signal: receivedSignal ?? "ABORT",
          exitCode: code
        })
      } else if (isJsonEnvelope) {
        emitTerminalResult({
          ok: false,
          exitCode: code,
          text: lastTurnText,
          stopReason: "aborted",
          error: `Aborted (${receivedSignal ?? "ABORT"})`,
          useActiveEndpoint: true
        })
      } else {
        writeStderr(`\nAborted${receivedSignal ? ` (${receivedSignal})` : ""}.\n`)
      }
      return code
    }

    try {
      const connectedMcpServers: Array<string> = []
      if (mcpManager) {
        session.attachMcpManager(mcpManager)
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
            : {})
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

      const emitBudgetExceededAndReturn = (reason: "max_turns" | "max_budget_usd"): number => {
        const { estimatedCostUsd } = getCurrentUsageAndCost()
        const detail =
          reason === "max_turns"
            ? `Exceeded --max-turns limit (${turnsExecuted}/${maxTurnsCap}).`
            : `Exceeded --max-budget-usd limit ($${estimatedCostUsd.toFixed(6)} > $${maxBudgetUsdCap!.toFixed(6)}).`
        if (isStreamJson) {
          emitNdjson({
            schemaVersion: HEADLESS_SCHEMA_VERSION,
            type: "budget_exceeded",
            reason,
            turns: turnsExecuted,
            ...(maxTurnsCap !== undefined ? { maxTurns: maxTurnsCap } : {}),
            estimatedCostUsd,
            ...(maxBudgetUsdCap !== undefined ? { maxBudgetUsd: maxBudgetUsdCap } : {})
          })
        }
        if (isMachineOutput) {
          emitTerminalResult({ ok: false, exitCode: 1, text: lastTurnText, stopReason: reason, error: detail })
        } else {
          writeStderr(`${detail}\n`)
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
            slashRes = await dispatchHeadlessSlashCommand(session, currentPrompt, {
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

        if (maxTurnsCap !== undefined && turnsExecuted >= maxTurnsCap) {
          return emitBudgetExceededAndReturn("max_turns")
        }

        const turnStartedAt = Date.now()
        const statsBefore = session.getStats()
        let turnText = ""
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
              onApprovalRequest: buildBidirectionalApprovalHandler(perTurnAbort.signal)
            })
            .pipe(
              Stream.runForEach((event: ChatTurnEvent) =>
                Effect.sync(() => {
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
          if (session.getGoalStore().getGoal()?.status === "active") {
            session.getGoalStore().setStatus("blocked")
          }
          if (session.getRsiStore().getLoop()?.status === "active") {
            session.getRsiStore().setStatus("blocked")
          }
          if (isMachineOutput) {
            emitTerminalResult({
              ok: false,
              exitCode: 1,
              text: lastTurnText,
              stopReason: "error",
              error: exit.error.message,
              emitNdjsonError: true,
              emitNdjsonResult: false
            })
          } else {
            writeStderr(`${exit.error.message}\n`)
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
            return emitBudgetExceededAndReturn("max_budget_usd")
          }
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
          if (maxTurnsCap !== undefined && turnsExecuted >= maxTurnsCap) {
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
          if (isStreamJson) {
            emitNdjson({
              schemaVersion: HEADLESS_SCHEMA_VERSION,
              type: "goal_budget_limited",
              goal: nextStep.goal
            })
          } else if (outputFormat === "text") {
            writeStderr(`[goal budget_limited — running wrap-up summary]\n`)
          }
          await runWrapupTurn(nextStep.prompt)
          currentPrompt = await pullNextBidirectionalPrompt()
          continue
        }

        if (nextStep.kind === "rsi-continuation") {
          if (maxTurnsCap !== undefined && turnsExecuted >= maxTurnsCap) {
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
          if (maxTurnsCap !== undefined && turnsExecuted >= maxTurnsCap) {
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
              if (maxTurnsCap !== undefined && turnsExecuted >= maxTurnsCap) {
                return emitBudgetExceededAndReturn("max_turns")
              }
              if (isStreamJson) {
                emitNdjson({
                  schemaVersion: HEADLESS_SCHEMA_VERSION,
                  type: "verification_repair",
                  failedCount: verification.failedRequirements.length,
                  verdict: verification.receipt.verdict
                })
              } else if (outputFormat === "text") {
                writeStderr(
                  `[system one verification: ${verification.failedRequirements.length} unmet requirement(s) — running 1 bounded repair pass]\n`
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
              if (maxTurnsCap !== undefined && turnsExecuted >= maxTurnsCap) {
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
        emitTerminalResult({
          ok: true,
          exitCode: 0,
          text: lastTurnText,
          stopReason: "end_turn",
          includeStructuredOutput: true,
          useActiveEndpoint: true
        })
      }

      return 0
    } finally {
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
    stdoutGuard?.restore()
  }
}
