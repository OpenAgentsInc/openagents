/**
 * Unified Multi-Round `TurnLoopService` for `PsionicEngine` (`#14899` Slice 1).
 *
 * The SINGLE authoritative multi-round agent turn loop shared across `psionic-code`
 * (TUI, `-p`, `acp`, `remote`), `OpenAgentsEngine` / Desktop, and `apps/web` Cloud Sandboxes:
 * - Preempts single-slot background prefix prewarm (`InferenceProviderRegistry.abortPrewarm`)
 * - Captures pre-turn & pre-edit `TurnSnapshotsService` checkpoints + `FileStateCache` coherency
 * - Applies 3-tier single-slot-safe `CompactionService` (`microCompact` + `speculativeCompaction` + overflow `compact`)
 * - Holds ATEM `effectiveEffort` constant across rounds (`auto -> "medium"`, `off -> "low"`)
 * - Streams mid-round `ToolCallReady` calls into `StreamingToolExecutorService` (concurrent reads, serial writes)
 * - Streams unbuffered live `ToolCallStart` (`description` verb) + `75ms` stdout tail + `1Hz` silent-command
 *   `ToolCallProgress` (`elapsedMs`, `timeoutMs`) and registers `Ctrl+B` foreground promotion on `TaskRuntimeService`
 * - Runs every tool call through `ToolPipeline` (JSON-Schema repair -> `HookRunnerService` -> `PermissionService` -> spill)
 * - Drains mid-turn live steering & `<task-notification>` completions between rounds
 * - Commits completed rounds + repaired tool pairs uninterruptibly on `Esc` / `AbortSignal` (`buildEngineAbortedTurnHistoryCommit`)
 *
 * Pure local core — zero cloud imports, zero interior `Effect.runPromise`, zero `new Promise`.
 */
import fs from "node:fs"
import path from "node:path"
import { makeLocationNode } from "@openagentsinc/shared/effect"
import * as Cause from "effect/Cause"
import * as Context from "effect/Context"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Queue from "effect/Queue"
import * as Schema from "effect/Schema"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import { ShellOutputWatchdog } from "../sandbox/shellOutputWatchdog.ts"
import { computeFileContentHash, FileStateCache } from "../tools/fileStateCache.ts"
import {
  DEFAULT_BASH_TIMEOUT_MS,
  MAX_BASH_TIMEOUT_MS,
  toWireToolDefinitions,
  type ForegroundBashPromotionTarget,
  type WorkspaceTool,
  type WorkspaceToolContext,
  type WorkspaceToolOutput
} from "../tools/workspaceTools.ts"
import { CompactionService, CompactionServiceNode } from "./CompactionService.ts"
import {
  allocateSessionUniqueToolCallId,
  buildEngineAbortedTurnHistoryCommit,
  EngineTurnEvent,
  estimateEngineHistoryTokens,
  formatTurnId,
  makeAgentId,
  makeToolCallId,
  ProviderRoundStreamEvent,
  repairEngineToolPairInvariants,
  type EngineChatMessage,
  type EngineExecVmReceipt,
  type EngineFileDiff,
  type EngineImageAttachment,
  type EngineToolCall,
  type EngineTurnMetrics,
  type EngineUsage
} from "./contracts.ts"
import {
  PsionicHookBlockedError,
  PsionicPolicyDeniedError,
  PsionicProviderStreamError,
  PsionicStreamTimeoutError
} from "./errors.ts"
import {
  makeDeadlineTracker,
  makeTimeoutError,
  resolveEffectiveToolTimeout,
  withProviderRoundTimeouts,
  type DeadlineTracker,
  type TurnTimeoutPolicy
} from "../providers/streamTimeout.ts"
import {
  classifyEngineInterruptSource,
  HookRunnerService,
  HookRunnerNode
} from "./HookRunnerService.ts"
import {
  PermissionService,
  PermissionServiceNode,
  type EngineApprovalDecision,
  type EngineApprovalRequest
} from "./PermissionService.ts"
import { SessionEventBus, SessionEventBusNode } from "./SessionEventBus.ts"
import {
  InferenceProviderRegistry,
  InferenceProviderRegistryNode,
  SessionRunner,
  SessionRunnerNode
} from "./SessionRunner.ts"
import {
  DEFAULT_MAX_TOOL_CONCURRENCY,
  StreamingToolExecutorService,
  StreamingToolExecutorNode,
  type StreamingToolExecutionInput,
  type StreamingToolExecutionOutcome,
  type StreamingToolMetadata
} from "./StreamingToolExecutor.ts"
import {
  formatTaskNotificationsBlock,
  TaskRuntimeService,
  TaskRuntimeNode
} from "./TaskRuntimeService.ts"
import {
  ToolPipeline,
  ToolPipelineNode,
  type ProvenanceEscalationSink,
  type VerifyFilePreconditionAndSnapshotResult
} from "./ToolPipeline.ts"
import {
  sortToolsDeterministicallyByName,
  TurnContextBuilder,
  TurnContextBuilderNode
} from "./TurnContextBuilder.ts"
import { TurnSnapshotsService, TurnSnapshotsNode } from "./TurnSnapshotsService.ts"
import { TurnStepExecutor, TurnStepExecutorNode } from "./TurnStepExecutor.ts"

export const DEFAULT_MAX_ENGINE_ROUNDS = 64
export const DEFAULT_ENGINE_SPILL_CHAR_LIMIT = 40_000

export interface EngineSteerItem {
  readonly prompt: string
  readonly images?: ReadonlyArray<EngineImageAttachment> | undefined
}

export interface EngineTurnExecutionInput {
  readonly sessionId: string
  readonly turnNumber: number
  readonly userPrompt: string
  readonly images?: ReadonlyArray<EngineImageAttachment> | undefined
  readonly cwd: string
  readonly additionalDirs?: ReadonlyArray<string> | undefined
  readonly confineWorkspace?: boolean | undefined
  readonly baseUrl: string
  readonly model: string
  readonly provider?: string | undefined
  readonly protocol?: "openai" | "openai-responses" | "anthropic" | undefined
  readonly apiKey?: string | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly systemPrompt?: string | undefined
  readonly reasoningEffort?: string | undefined
  readonly strictTools?: boolean | undefined
  readonly singleSlotLocal?: boolean | undefined
  readonly contextWindowTokens?: number | undefined
  readonly maxRounds?: number | undefined
  readonly maxToolConcurrency?: number | undefined
  readonly history: ReadonlyArray<EngineChatMessage>
  readonly onHistoryCommitted: (nextHistory: ReadonlyArray<EngineChatMessage>) => void
  readonly tools: ReadonlyArray<WorkspaceTool>
  readonly deferredCandidatePool?: ReadonlyArray<WorkspaceTool> | undefined
  readonly fileStateCache?: FileStateCache | undefined
  readonly shellWatchdog?: ShellOutputWatchdog | undefined
  readonly requestApproval?:
    | ((req: EngineApprovalRequest) => Effect.Effect<EngineApprovalDecision>)
    | undefined
  readonly drainLiveSteers?: (() => Effect.Effect<ReadonlyArray<EngineSteerItem>>) | undefined
  readonly spillToolOutput?: ((toolName: string, content: string) => string) | undefined
  /**
   * Optional single-point pre-model + UI scrubber (`#14921` / VAI-01). Applied once inside
   * `ToolPipeline.normalizeUnifiedToolOutcome` so committed `role: "tool"` history and emitted
   * `ToolCallResult` UI events carry byte-identical scrubbed error/output strings.
   */
  readonly scrubToolOutput?: ((toolName: string, content: string) => string) | undefined
  /**
   * Optional 6-dimensional Effect timeout policy (`#14922` / VAI-02): `total`, cumulative `step`,
   * `firstOutputChunk`, `Ping`-ignoring / tool-disarming `interOutputChunk`, `tool`, and `perTool`.
   */
  readonly timeout?: TurnTimeoutPolicy | undefined
  readonly signal?: AbortSignal | undefined
  readonly fetchImpl?:
    | ((input: string | URL | Request, init?: RequestInit) => Promise<Response>)
    | undefined
  readonly commitPartialOnAbort?: boolean | undefined
  readonly verifySubagentOriginAgainstUserPrompt?:
    | ((info: {
        readonly sink: ProvenanceEscalationSink
        readonly toolName: string
        readonly rawArgs: string
        readonly immutableUserPrompt: string
      }) => boolean)
    | undefined
  /** Set `false` when caller (`SessionHost`) already holds `SessionRunner.acquireTurnSlot`. */
  readonly acquireSlot?: boolean | undefined
}

export interface EngineTurnExecutionResult {
  readonly text: string
  readonly reasoningText?: string | undefined
  readonly usage: EngineUsage
  readonly roundsExecuted: number
  readonly toolsExecuted: number
}

export type EngineTurnError =
  | PsionicProviderStreamError
  | PsionicStreamTimeoutError
  | PsionicPolicyDeniedError
  | PsionicHookBlockedError

const PromotedBashJsonSchema = Schema.fromJsonString(
  Schema.Struct({
    taskId: Schema.optional(Schema.String),
    promoted: Schema.optional(Schema.Boolean)
  })
)
const decodePromotedBashJson = Schema.decodeUnknownOption(PromotedBashJsonSchema)

export function normalizeConstantRoundEffort(effort: string | undefined): string | undefined {
  if (!effort) return undefined
  const lower = effort.trim().toLowerCase()
  if (lower.length === 0) return undefined
  if (lower === "auto") return "medium"
  if (lower === "off" || lower === "none") return "low"
  return lower
}

function summarizeBashStartVerb(rawArgs: string, fallbackSummary: string): string {
  try {
    const parsed: unknown = JSON.parse(rawArgs)
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      const rec = parsed as Record<string, unknown>
      const desc = typeof rec["description"] === "string" ? rec["description"].trim() : ""
      if (desc.length > 0) {
        const cleaned = desc.replace(/\s+/g, " ").replace(/[.…]+$/, "").slice(0, 72)
        return /^(?:running|executing|checking|building|testing)\b/i.test(cleaned)
          ? `${cleaned}…`
          : `Running ${cleaned}…`
      }
      const cmd = typeof rec["command"] === "string" ? rec["command"].trim() : ""
      if (cmd.length > 0) {
        return cmd.replace(/\s+/g, " ").slice(0, 80)
      }
    }
  } catch {
    // Fall back
  }
  return fallbackSummary
}

function resolveConfiguredBashTimeoutMs(rawArgs: string): number {
  try {
    const parsed: unknown = JSON.parse(rawArgs)
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      const rec = parsed as Record<string, unknown>
      const raw = rec["timeout"] ?? rec["timeoutMs"]
      if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
        return Math.min(MAX_BASH_TIMEOUT_MS, Math.max(1_000, Math.floor(raw)))
      }
    }
  } catch {
    // Ignore
  }
  return DEFAULT_BASH_TIMEOUT_MS
}

function extractReadFilePath(
  toolName: string,
  rawArgs: string,
  cwd: string
): string | undefined {
  if (toolName !== "read") {
    return undefined
  }
  try {
    const parsed: unknown = JSON.parse(rawArgs)
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      const rec = parsed as Record<string, unknown>
      for (const k of ["filePath", "file_path", "path"]) {
        const val = rec[k]
        if (typeof val === "string" && val.trim().length > 0) {
          return path.resolve(cwd, val.trim())
        }
      }
    }
  } catch {
    // Ignore
  }
  return undefined
}

function extractMutatedFilePath(
  toolName: string,
  rawArgs: string,
  cwd: string
): string | undefined {
  if (toolName !== "write" && toolName !== "edit" && toolName !== "patch") {
    return undefined
  }
  try {
    const parsed: unknown = JSON.parse(rawArgs)
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      const rec = parsed as Record<string, unknown>
      for (const k of ["filePath", "file_path", "path"]) {
        const val = rec[k]
        if (typeof val === "string" && val.trim().length > 0) {
          return path.resolve(cwd, val.trim())
        }
      }
    }
  } catch {
    // Ignore
  }
  return undefined
}

function computeSimpleEngineFileDiff(
  displayFile: string,
  before: string | undefined,
  after: string | undefined
): EngineFileDiff | undefined {
  if (before === after) return undefined
  const bText = before ?? ""
  const aText = after ?? ""
  const bLines = bText.length === 0 ? [] : bText.replace(/\r\n/g, "\n").split("\n")
  const aLines = aText.length === 0 ? [] : aText.replace(/\r\n/g, "\n").split("\n")

  if (before === undefined) {
    return {
      file: displayFile,
      before: "",
      after: aText,
      additions: aLines.length,
      deletions: 0,
      status: "added"
    }
  }
  if (after === undefined) {
    return {
      file: displayFile,
      before: bText,
      after: "",
      additions: 0,
      deletions: bLines.length,
      status: "deleted"
    }
  }
  let p = 0
  while (p < bLines.length && p < aLines.length && bLines[p] === aLines[p]) p += 1
  let bEnd = bLines.length
  let aEnd = aLines.length
  while (bEnd > p && aEnd > p && bLines[bEnd - 1] === aLines[aEnd - 1]) {
    bEnd -= 1
    aEnd -= 1
  }
  return {
    file: displayFile,
    before: bText,
    after: aText,
    additions: Math.max(0, aEnd - p),
    deletions: Math.max(0, bEnd - p),
    status: "modified"
  }
}

interface ExecutedEngineToolRecord {
  readonly call: EngineToolCall
  readonly output: WorkspaceToolOutput
  readonly messageContent: string
  readonly mutated: boolean
}

const STREAM_INTERRUPTION_NUDGE =
  "[Stream Interruption Recovery] Your previous response stream ended abruptly before completion. Continue the task concisely without repeating completed work."

const isContextOverflowMessage = (msg: string): boolean =>
  /context[_\s-]?length|maximum context|too many tokens|prompt is too long|exceeds.*context/i.test(
    msg
  )

export interface TurnLoopServiceShape {
  readonly streamTurn: (
    input: EngineTurnExecutionInput
  ) => Stream.Stream<EngineTurnEvent, EngineTurnError>
  readonly runTurn: (
    input: EngineTurnExecutionInput
  ) => Effect.Effect<EngineTurnExecutionResult, EngineTurnError>
}

export class TurnLoopService extends Context.Service<TurnLoopService, TurnLoopServiceShape>()(
  "@openagentsinc/agent/psionic-engine/TurnLoopService"
) {}

export const makeTurnLoopService = Effect.fn("PsionicEngine.TurnLoopService.make")(function* () {
  const _bus = yield* SessionEventBus
  void _bus
  const runner = yield* SessionRunner
  const providers = yield* InferenceProviderRegistry
  const contextBuilder = yield* TurnContextBuilder
  const toolPipeline = yield* ToolPipeline
  const stepExecutor = yield* TurnStepExecutor
  const streamingExecutorSvc = yield* StreamingToolExecutorService
  const compaction = yield* CompactionService
  const snapshots = yield* TurnSnapshotsService
  const permissions = yield* PermissionService
  const hooks = yield* HookRunnerService
  const taskRuntime = yield* TaskRuntimeService

  const buildInnerTurnStream = (
    input: EngineTurnExecutionInput,
    combinedSignal: AbortSignal
  ): Stream.Stream<EngineTurnEvent, EngineTurnError> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const turnScope = yield* Effect.scope
        const turnId = formatTurnId(input.sessionId, input.turnNumber)
        const contextWindowTokens = Math.max(4_096, input.contextWindowTokens ?? 65_536)
        const maxRounds = Math.max(1, input.maxRounds ?? DEFAULT_MAX_ENGINE_ROUNDS)
        const fileStateCache = input.fileStateCache ?? new FileStateCache()
        const constantEffort = normalizeConstantRoundEffort(input.reasoningEffort)

        // Preempt any in-flight background prefix prewarm immediately
        yield* providers.abortPrewarm(input.baseUrl)

        // 1. Run UserPromptSubmit hooks & TurnContextBuilder
        const hookSubmitted = yield* contextBuilder.prepareTurnContext({
          sessionId: input.sessionId,
          turnId,
          turnNumber: input.turnNumber,
          userPrompt: input.userPrompt,
          build: () =>
            hooks.runUserPromptSubmit({
              sessionId: input.sessionId,
              turnId,
              prompt: input.userPrompt,
              cwd: input.cwd
            })
        })

        // 2. Inject any completed background `<task-notification>` items
        const drainedNotifications = taskRuntime.drainPendingNotifications()
        const taskNoteBlock = formatTaskNotificationsBlock(drainedNotifications)
        const promptParts: Array<string> = [hookSubmitted.prompt]
        if (hookSubmitted.contextNotes.length > 0) {
          promptParts.push(...hookSubmitted.contextNotes)
        }
        if (taskNoteBlock.length > 0) {
          promptParts.push(taskNoteBlock)
        }
        const effectiveUserPrompt = promptParts.join("\n\n")

        // 3. Begin TurnSnapshots checkpoint before mutating history or disk
        const baseHistory: Array<EngineChatMessage> = [...input.history]
        snapshots.beginTurn({
          turn: input.turnNumber,
          historyLengthBefore: baseHistory.length,
          historyBefore: baseHistory,
          turnsBefore: Math.max(0, input.turnNumber - 1),
          transcriptHeadUuid: null,
          promptPreview: input.userPrompt,
          fileStateCacheBefore: fileStateCache.clone()
        })

        const userMsg: EngineChatMessage = {
          role: "user",
          content: effectiveUserPrompt,
          provenance: "UserAuthored",
          ...(input.images && input.images.length > 0 ? { images: input.images } : {})
        }
        const workingMessages: Array<EngineChatMessage> = [...baseHistory, userMsg]
        const newHistoryEntries: Array<EngineChatMessage> = [userMsg]

        // Seed session-unique tool call ID set
        const usedToolCallIds = new Set<string>()
        for (const msg of workingMessages) {
          if (msg.toolCallId) usedToolCallIds.add(msg.toolCallId)
          if (msg.toolCalls) {
            for (const tc of msg.toolCalls) {
              if (tc.id) usedToolCallIds.add(tc.id)
            }
          }
        }
        for (const id of compaction.microCompactState.clearedToolCallIds()) {
          usedToolCallIds.add(id)
        }

        const sortedTools = sortToolsDeterministicallyByName(input.tools)
        const wireTools = toWireToolDefinitions(sortedTools)
        const toolMap = new Map<string, WorkspaceTool>()
        for (const t of sortedTools) {
          toolMap.set(t.name, t)
        }
        const deferredCandidates = input.deferredCandidatePool ?? []

        // Mutable abort-commit state captured by LIFO Scope finalizer
        let turnCompletedNormally = false
        let hitMaxRoundsStopCondition = false
        let interruptHookDispatched = false
        let activeRoundIndex = 0
        let inFlightPartialText = ""
        let inFlightPartialReasoning = ""
        let inFlightPartialToolCalls: Array<EngineToolCall> = []
        const releaseTurnLoop = runner.enterTurnLoopSync(input.sessionId)

        const fireTurnInterruptHookOnce = (rawReason: unknown) =>
          Effect.gen(function* () {
            if (interruptHookDispatched || turnCompletedNormally) return
            interruptHookDispatched = true
            const reasonStr =
              typeof rawReason === "string" && rawReason.trim().length > 0
                ? rawReason.trim()
                : "interrupted"
            yield* hooks
              .runInterrupt({
                sessionId: input.sessionId,
                turnId,
                turn: input.turnNumber,
                round: activeRoundIndex + 1,
                reason: reasonStr,
                source: classifyEngineInterruptSource(rawReason),
                cwd: input.cwd
              })
              .pipe(Effect.catchCause(() => Effect.void))
          })

        yield* Scope.addFinalizerExit(turnScope, (exit) =>
          Effect.uninterruptible(
            Effect.gen(function* () {
              const wasInterrupted =
                Exit.hasInterrupts(exit) || Boolean(combinedSignal.aborted)
              if (wasInterrupted && !turnCompletedNormally) {
                yield* fireTurnInterruptHookOnce(
                  input.signal?.aborted && input.signal.reason !== undefined
                    ? input.signal.reason
                    : combinedSignal.aborted
                      ? combinedSignal.reason
                      : "interrupted"
                )
              }
              releaseTurnLoop(
                wasInterrupted
                  ? "Aborted"
                  : hitMaxRoundsStopCondition
                    ? "StopCondition"
                    : turnCompletedNormally
                      ? "Finished"
                      : "Error"
              )
              if (turnCompletedNormally) return
              if (wasInterrupted) {
                const committed = buildEngineAbortedTurnHistoryCommit({
                  newHistoryEntries,
                  partialText: inFlightPartialText,
                  partialReasoning: inFlightPartialReasoning,
                  partialToolCalls: inFlightPartialToolCalls,
                  commitPartialText: input.commitPartialOnAbort
                })
                if (committed.committedMessages.length > 0) {
                  input.onHistoryCommitted([...baseHistory, ...committed.committedMessages])
                  snapshots.finishTurn(input.turnNumber)
                } else {
                  snapshots.discardIfEmptyAndUncommitted(input.turnNumber)
                }
              } else {
                snapshots.discardIfEmptyAndUncommitted(input.turnNumber)
              }
            })
          )
        )

        const eventQueue = yield* Queue.unbounded<EngineTurnEvent, EngineTurnError | Cause.Done>()
        const emitEventSync = (ev: EngineTurnEvent): void => {
          Queue.offerUnsafe(eventQueue, ev)
        }

        const executeLoop = Effect.gen(function* () {
          let totalInputTokens = 0
          let totalOutputTokens = 0
          let totalCachedTokens = 0
          let sawCachedTokens = false
          let totalRetractions = 0
          let sawRetractions = false
          let totalRetractedTokens = 0
          let totalJumpForwardTokens = 0
          let sawGrammarMetrics = false
          let turnEosFallback = false
          let turnWireVersion: 1 | 2 | undefined
          let lastStopDetail: string | undefined
          const turnExecVmReceipts: Array<EngineExecVmReceipt> = []
          let lastAssistantText = ""
          let lastReasoningText = ""
          let lastMetrics: EngineTurnMetrics | undefined
          let streamInterruptionRetries = 0
          let overflowCompactionCount = 0
          let completedRounds = 0
          const totalTracker = yield* makeDeadlineTracker("total", input.timeout?.total)
          const stepTrackersByRound = new Map<number, DeadlineTracker>()

          const drainAllSteersForRound = (
            targetRoundNumber: number,
            opts?: { readonly suppressInterrupt?: boolean | undefined }
          ) =>
            Effect.gen(function* () {
              let appendedCount = 0
              const runnerSteers = yield* runner.drainPendingSteers(input.sessionId)
              for (const rs of runnerSteers) {
                const steerMsg: EngineChatMessage = {
                  role: "user",
                  content: rs.prompt,
                  provenance: "UserAuthored",
                  ...(rs.images && rs.images.length > 0 ? { images: rs.images } : {})
                }
                workingMessages.push(steerMsg)
                newHistoryEntries.push(steerMsg)
                rs.settleDelivered(targetRoundNumber)
                appendedCount += 1
              }
              if (input.drainLiveSteers) {
                const callbackSteers = yield* input.drainLiveSteers()
                for (const cs of callbackSteers) {
                  const steerMsg: EngineChatMessage = {
                    role: "user",
                    content: cs.prompt,
                    provenance: "UserAuthored",
                    ...(cs.images && cs.images.length > 0 ? { images: cs.images } : {})
                  }
                  workingMessages.push(steerMsg)
                  newHistoryEntries.push(steerMsg)
                  appendedCount += 1
                }
              }
              if (appendedCount > 0 && completedRounds > 0 && !opts?.suppressInterrupt) {
                const steerInterrupt = yield* hooks.runInterrupt({
                  sessionId: input.sessionId,
                  turnId,
                  turn: input.turnNumber,
                  round: targetRoundNumber,
                  reason: "mid-turn live steering preemption",
                  source: "steer",
                  cwd: input.cwd
                })
                if (steerInterrupt.contextNotes.length > 0) {
                  workingMessages.push({
                    role: "user",
                    content: steerInterrupt.contextNotes.join("\n\n"),
                    provenance: "SystemPolicy"
                  })
                }
              }
              return appendedCount
            })

          const ownedWatchdog =
            input.shellWatchdog ??
            new ShellOutputWatchdog({
              maxOutputBytes: 8 * 1024 * 1024,
              pollIntervalMs: 50,
              shellOutputDirs: []
            })
          const shouldDisposeOwnedWatchdog = input.shellWatchdog === undefined

          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              if (shouldDisposeOwnedWatchdog) {
                ownedWatchdog.dispose()
              }
            })
          )

          for (let round = 0; round < maxRounds; round += 1) {
            activeRoundIndex = round
            if (combinedSignal.aborted) break

            // Deliver any steers already queued before this round begins
            yield* drainAllSteersForRound(round + 1)

            let stepTracker = stepTrackersByRound.get(round)
            if (stepTracker === undefined && input.timeout?.step !== undefined) {
              stepTracker = yield* makeDeadlineTracker("step", input.timeout.step)
              if (stepTracker !== undefined) {
                stepTrackersByRound.set(round, stepTracker)
              }
            }
            if (totalTracker !== undefined) {
              yield* totalTracker.checkExpired(round + 1)
            }
            if (stepTracker !== undefined) {
              yield* stepTracker.checkExpired(round + 1)
            }
            let pendingTurnLevelTimeout: PsionicStreamTimeoutError | undefined

            // Tier-1 & Tier-2 single-slot-safe compaction pass before round inference
            const microResult = compaction.applyMicroCompact(workingMessages, {
              contextWindowTokens
            })
            if (microResult.changed) {
              workingMessages.splice(0, workingMessages.length, ...microResult.messages)
            }
            const specDecision = compaction.evaluateSpeculativeStep({
              sessionId: input.sessionId,
              historyMessages: workingMessages,
              estimatedPromptTokens: estimateEngineHistoryTokens(workingMessages),
              contextWindowTokens,
              cwd: input.cwd,
              singleSlotLocal: input.singleSlotLocal,
              foregroundTurnActive: true
            })
            if (specDecision.action === "committed_cutover") {
              workingMessages.splice(0, workingMessages.length, ...specDecision.messages)
              emitEventSync(
                EngineTurnEvent.cases.SystemOneNotice.make({
                  turnId,
                  component: "speculative_compaction",
                  summary: `Swapped compacted context (${specDecision.beforeTokens} -> ${specDecision.afterTokens} tok)`,
                  latencyMs: specDecision.cutoverDurationMs,
                  fallback: false
                })
              )
            }

            // Scoped round tool runner + mid-stream StreamingToolExecutor
            const roundResult = yield* Effect.scoped(
              Effect.gen(function* () {
                const executeToolEffect = (
                  execIn: StreamingToolExecutionInput<EngineToolCall, EngineTurnEvent>
                ): Effect.Effect<
                  StreamingToolExecutionOutcome<ExecutedEngineToolRecord, EngineTurnEvent>
                > =>
                  Effect.gen(function* () {
                    const callId = execIn.metadata.callId ?? makeToolCallId(execIn.call.id)
                    const repairedOuter = yield* toolPipeline.repairCallArguments({
                      calledName: execIn.call.name,
                      rawArgs: execIn.call.arguments,
                      toolMap
                    })

                    if (!repairedOuter.resolvedTool) {
                      const rawUnknownMsg = `Error: Unknown tool '${execIn.call.name}'. Available tools: ${[...toolMap.keys()].join(", ")}`
                      const unifiedUnknown = toolPipeline.normalizeUnifiedToolOutcome({
                        content: rawUnknownMsg,
                        preview: `unknown tool: ${execIn.call.name}`,
                        ok: false,
                        ...(input.scrubToolOutput !== undefined
                          ? { scrub: (src) => input.scrubToolOutput!(execIn.call.name, src) }
                          : {})
                      })
                      const failOut: WorkspaceToolOutput = {
                        ok: false,
                        preview: unifiedUnknown.scrubbedPreview,
                        content: unifiedUnknown.modelContent
                      }
                      return {
                        result: {
                          call: execIn.call,
                          output: failOut,
                          messageContent: unifiedUnknown.modelContent,
                          mutated: false
                        },
                        events: [
                          EngineTurnEvent.cases.ToolCallResult.make({
                            id: callId,
                            turnId,
                            name: execIn.call.name,
                            ok: false,
                            preview: unifiedUnknown.scrubbedPreview,
                            content: unifiedUnknown.uiContent,
                            rawArgs: execIn.call.arguments
                          })
                        ]
                      }
                    }

                    const unwrapped = contextBuilder.unwrapToolTarget({
                      call: {
                        id: execIn.call.id,
                        name: repairedOuter.resolvedToolName,
                        arguments: repairedOuter.effectiveRawArgs
                      },
                      tool: repairedOuter.resolvedTool,
                      deferredCandidatePool: deferredCandidates,
                      toolMap
                    })

                    const targetRepaired = unwrapped.unwrappedFromDynamic
                      ? toolPipeline.repairTargetArguments({
                          toolName: unwrapped.effectiveName,
                          rawArgs: unwrapped.effectiveRawArgs,
                          schema: unwrapped.effectiveTool.parameters
                        })
                      : repairedOuter.outerRepair

                    const repairedArgs =
                      targetRepaired && targetRepaired.ok
                        ? targetRepaired.rawArgs
                        : unwrapped.effectiveRawArgs

                    return yield* toolPipeline.runStages<
                      {
                        readonly rawArgs: string
                        readonly feedbackNote?: string | undefined
                        readonly precondition: Extract<
                          VerifyFilePreconditionAndSnapshotResult,
                          { readonly allowed: true }
                        >
                      },
                      {
                        readonly output: WorkspaceToolOutput
                        readonly fileDiff?: EngineFileDiff | undefined
                      },
                      StreamingToolExecutionOutcome<ExecutedEngineToolRecord, EngineTurnEvent>
                    >({
                      sessionId: input.sessionId,
                      turnId,
                      toolCallId: execIn.call.id,
                      toolName: execIn.call.name,
                      effectiveToolName: unwrapped.effectiveName,
                      authorize: () =>
                        Effect.gen(function* () {
                          const preHook = yield* hooks.runPreToolUse({
                            sessionId: input.sessionId,
                            turnId,
                            toolCallId: execIn.call.id,
                            toolName: unwrapped.effectiveName,
                            rawArgs: repairedArgs,
                            cwd: input.cwd
                          })
                          if (preHook.decision === "deny") {
                            const rawDenyMsg = `Blocked by PreToolUse hook: ${preHook.reason ?? unwrapped.effectiveName}`
                            const unifiedDeny = toolPipeline.normalizeUnifiedToolOutcome({
                              content: rawDenyMsg,
                              preview: "blocked by hook",
                              ok: false,
                              ...(input.scrubToolOutput !== undefined
                                ? {
                                    scrub: (src) =>
                                      input.scrubToolOutput!(unwrapped.effectiveName, src)
                                  }
                                : {})
                            })
                            const deniedOut: WorkspaceToolOutput = {
                              ok: false,
                              preview: unifiedDeny.scrubbedPreview,
                              content: unifiedDeny.modelContent
                            }
                            return {
                              allowed: false as const,
                              deniedOutcome: {
                                result: {
                                  call: execIn.call,
                                  output: deniedOut,
                                  messageContent: unifiedDeny.modelContent,
                                  mutated: false
                                },
                                events: [
                                  EngineTurnEvent.cases.ToolCallResult.make({
                                    id: callId,
                                    turnId,
                                    name: unwrapped.effectiveName,
                                    ok: false,
                                    preview: unifiedDeny.scrubbedPreview,
                                    content: unifiedDeny.uiContent,
                                    rawArgs: preHook.rawArgs
                                  })
                                ]
                              }
                            }
                          }

                          const isReadOnly = unwrapped.effectiveTool.isReadOnly
                            ? unwrapped.effectiveTool.isReadOnly(preHook.rawArgs)
                            : unwrapped.effectiveTool.readOnly
                          const wrappedApproval =
                            input.requestApproval !== undefined
                              ? (req: EngineApprovalRequest) => {
                                  const leaveApproval = runner.enterWaitingForApprovalSync(
                                    input.sessionId
                                  )
                                  return input
                                    .requestApproval!(req)
                                    .pipe(Effect.ensuring(Effect.sync(leaveApproval)))
                                }
                              : undefined

                          // 1. Evaluate base PermissionService rules first so explicit `deny` rules ALWAYS win immediately
                          const baseEval = permissions.evaluate({
                            toolName: unwrapped.effectiveName,
                            isReadOnly,
                            rawArgs: preHook.rawArgs,
                            cwd: input.cwd,
                            additionalDirs: input.additionalDirs,
                            confineWorkspace: input.confineWorkspace
                          })
                          let candidateRawArgs = preHook.rawArgs
                          let combinedFeedbackNote: string | undefined

                          if (baseEval.behavior !== "deny") {
                            // 2. Provenance Taint Gate (`PBD-06`): even under `bypassPermissions`,
                            // require explicit `"ask"` confirmation before high-privilege escalation
                            // sinks when `UntrustedExternal` content entered `TurnContext` since the
                            // last `UserAuthored` turn!
                            const taintVerdict = toolPipeline.evaluateProvenanceTaintGate({
                              toolName: unwrapped.effectiveName,
                              rawArgs: candidateRawArgs,
                              cwd: input.cwd,
                              permissionMode: permissions.getMode(),
                              messages: workingMessages,
                              verifySubagentOriginAgainstUserPrompt:
                                input.verifySubagentOriginAgainstUserPrompt
                            })
                            if (taintVerdict.escalated && baseEval.behavior === "allow") {
                              if (taintVerdict.behavior === "deny" || !wrappedApproval) {
                                execIn.cancelPending("permission_denied")
                                const rawTaintDeny = `Permission denied: ${taintVerdict.reason}${!wrappedApproval && taintVerdict.behavior === "ask" ? " (no interactive approval handler available)" : ""}`
                                const unifiedTaintDeny = toolPipeline.normalizeUnifiedToolOutcome({
                                  content: rawTaintDeny,
                                  preview: "permission denied",
                                  ok: false,
                                  ...(input.scrubToolOutput !== undefined
                                    ? {
                                        scrub: (src) =>
                                          input.scrubToolOutput!(unwrapped.effectiveName, src)
                                      }
                                    : {})
                                })
                                const deniedOut: WorkspaceToolOutput = {
                                  ok: false,
                                  preview: unifiedTaintDeny.scrubbedPreview,
                                  content: unifiedTaintDeny.modelContent
                                }
                                return {
                                  allowed: false as const,
                                  deniedOutcome: {
                                    result: {
                                      call: execIn.call,
                                      output: deniedOut,
                                      messageContent: unifiedTaintDeny.modelContent,
                                      mutated: false
                                    },
                                    events: [
                                      EngineTurnEvent.cases.ToolCallResult.make({
                                        id: callId,
                                        turnId,
                                        name: unwrapped.effectiveName,
                                        ok: false,
                                        preview: unifiedTaintDeny.scrubbedPreview,
                                        content: unifiedTaintDeny.uiContent,
                                        rawArgs: candidateRawArgs
                                      })
                                    ]
                                  }
                                }
                              }

                              const taintDecision = yield* wrappedApproval({
                                toolName: unwrapped.effectiveName,
                                summary: unwrapped.effectiveSummary,
                                rawArgs: candidateRawArgs,
                                reason: taintVerdict.reason,
                                kind: "permission"
                              })
                              if (taintDecision.switchToMode) {
                                permissions.setMode(taintDecision.switchToMode)
                              }
                              if (
                                taintDecision.kind !== "allow" &&
                                taintDecision.kind !== "allow-session"
                              ) {
                                execIn.cancelPending("permission_denied")
                                const fb = taintDecision.feedback?.trim()
                                  ? `User denied ${unwrapped.effectiveName} with feedback: ${taintDecision.feedback.trim()}`
                                  : undefined
                                const rawTaintUserDeny = `Permission denied: ${fb ?? `User denied tainted escalation '${unwrapped.effectiveName}'`}`
                                const unifiedUserDeny = toolPipeline.normalizeUnifiedToolOutcome({
                                  content: rawTaintUserDeny,
                                  preview: "permission denied",
                                  ok: false,
                                  ...(input.scrubToolOutput !== undefined
                                    ? {
                                        scrub: (src) =>
                                          input.scrubToolOutput!(unwrapped.effectiveName, src)
                                      }
                                    : {})
                                })
                                const deniedOut: WorkspaceToolOutput = {
                                  ok: false,
                                  preview: unifiedUserDeny.scrubbedPreview,
                                  content: unifiedUserDeny.modelContent
                                }
                                return {
                                  allowed: false as const,
                                  deniedOutcome: {
                                    result: {
                                      call: execIn.call,
                                      output: deniedOut,
                                      messageContent: unifiedUserDeny.modelContent,
                                      mutated: false
                                    },
                                    events: [
                                      EngineTurnEvent.cases.ToolCallResult.make({
                                        id: callId,
                                        turnId,
                                        name: unwrapped.effectiveName,
                                        ok: false,
                                        preview: unifiedUserDeny.scrubbedPreview,
                                        content: unifiedUserDeny.uiContent,
                                        rawArgs: candidateRawArgs
                                      })
                                    ]
                                  }
                                }
                              }
                              if (taintDecision.updatedInput !== undefined) {
                                candidateRawArgs = JSON.stringify(taintDecision.updatedInput)
                              }
                              if (taintDecision.feedback?.trim()) {
                                combinedFeedbackNote = `User approved ${unwrapped.effectiveName} with guidance: ${taintDecision.feedback.trim()}`
                              }
                            }
                          }

                          const auth = yield* permissions.authorizeToolCall({
                            toolName: unwrapped.effectiveName,
                            isReadOnly,
                            rawArgs: candidateRawArgs,
                            summary: unwrapped.effectiveSummary,
                            cwd: input.cwd,
                            additionalDirs: input.additionalDirs,
                            confineWorkspace: input.confineWorkspace,
                            requestApproval: wrappedApproval
                          })

                          if (!auth.allowed) {
                            execIn.cancelPending("permission_denied")
                            const rawDenyMsg = `Permission denied: ${auth.reason}`
                            const unifiedPermDeny = toolPipeline.normalizeUnifiedToolOutcome({
                              content: rawDenyMsg,
                              preview: "permission denied",
                              ok: false,
                              ...(input.scrubToolOutput !== undefined
                                ? {
                                    scrub: (src) =>
                                      input.scrubToolOutput!(unwrapped.effectiveName, src)
                                  }
                                : {})
                            })
                            const deniedOut: WorkspaceToolOutput = {
                              ok: false,
                              preview: unifiedPermDeny.scrubbedPreview,
                              content: unifiedPermDeny.modelContent
                            }
                            return {
                              allowed: false as const,
                              deniedOutcome: {
                                result: {
                                  call: execIn.call,
                                  output: deniedOut,
                                  messageContent: unifiedPermDeny.modelContent,
                                  mutated: false
                                },
                                events: [
                                  EngineTurnEvent.cases.ToolCallResult.make({
                                    id: callId,
                                    turnId,
                                    name: unwrapped.effectiveName,
                                    ok: false,
                                    preview: unifiedPermDeny.scrubbedPreview,
                                    content: unifiedPermDeny.uiContent,
                                    rawArgs: candidateRawArgs
                                  })
                                ]
                              }
                            }
                          }

                          // 3. Deterministic `read-before-edit` & dirty-file pre-overwrite snapshot (`PBD-06`)
                          const precondition = toolPipeline.verifyFilePreconditionAndSnapshot({
                            toolName: unwrapped.effectiveName,
                            rawArgs: auth.effectiveRawArgs,
                            cwd: input.cwd,
                            turnNumber: input.turnNumber,
                            fileStateCache,
                            turnSnapshots: snapshots,
                            additionalDirs: input.additionalDirs,
                            confineWorkspace: input.confineWorkspace
                          })
                          if (!precondition.allowed) {
                            const unifiedPrecondFail = toolPipeline.normalizeUnifiedToolOutcome({
                              content: precondition.message,
                              preview: precondition.preview,
                              ok: false,
                              ...(input.scrubToolOutput !== undefined
                                ? {
                                    scrub: (src) =>
                                      input.scrubToolOutput!(unwrapped.effectiveName, src)
                                  }
                                : {})
                            })
                            const failOut: WorkspaceToolOutput = {
                              ok: false,
                              preview: unifiedPrecondFail.scrubbedPreview,
                              content: unifiedPrecondFail.modelContent
                            }
                            return {
                              allowed: false as const,
                              deniedOutcome: {
                                result: {
                                  call: execIn.call,
                                  output: failOut,
                                  messageContent: unifiedPrecondFail.modelContent,
                                  mutated: false
                                },
                                events: [
                                  EngineTurnEvent.cases.ToolCallResult.make({
                                    id: callId,
                                    turnId,
                                    name: unwrapped.effectiveName,
                                    ok: false,
                                    preview: unifiedPrecondFail.scrubbedPreview,
                                    content: unifiedPrecondFail.uiContent,
                                    rawArgs: auth.effectiveRawArgs
                                  })
                                ]
                              }
                            }
                          }

                          const finalFeedbackNote = auth.feedbackNote ?? combinedFeedbackNote
                          return {
                            allowed: true as const,
                            auth: {
                              rawArgs: auth.effectiveRawArgs,
                              precondition,
                              ...(finalFeedbackNote !== undefined
                                ? { feedbackNote: finalFeedbackNote }
                                : {})
                            }
                          }
                        }),
                      execute: (auth) =>
                        Effect.gen(function* () {
                          const mutatedPath =
                            auth.precondition.resolvedPath ??
                            extractMutatedFilePath(
                              unwrapped.effectiveName,
                              auth.rawArgs,
                              input.cwd
                            )
                          const pendingNewSnap = auth.precondition.pendingNewFileSnapshot
                          const preEditText = auth.precondition.preEditText

                          // Live 75ms stdout tail + 1Hz silent-command heartbeat for `bash`
                          let bashTailFilePath: string | undefined
                          let bashTailOffset = 0
                          let bashTotalLines = 0
                          let bashTailTimer: ReturnType<typeof setInterval> | undefined
                          let bashHeartbeatTimer: ReturnType<typeof setInterval> | undefined
                          const bashStartedAt = Date.now()
                          const bashTimeoutMs =
                            unwrapped.effectiveName === "bash"
                              ? resolveConfiguredBashTimeoutMs(auth.rawArgs)
                              : undefined
                          const bashLabel =
                            unwrapped.effectiveName === "bash"
                              ? summarizeBashStartVerb(auth.rawArgs, unwrapped.effectiveSummary)
                              : unwrapped.effectiveSummary

                          const flushBashTail = (): void => {
                            if (!bashTailFilePath) return
                            try {
                              const stat = fs.statSync(bashTailFilePath)
                              if (stat.size <= bashTailOffset) return
                              const toRead = Math.min(8_192, stat.size - bashTailOffset)
                              const fd = fs.openSync(bashTailFilePath, "r")
                              try {
                                const buf = Buffer.allocUnsafe(toRead)
                                const bytesRead = fs.readSync(fd, buf, 0, toRead, bashTailOffset)
                                if (bytesRead > 0) {
                                  bashTailOffset += bytesRead
                                  const chunkText = buf.subarray(0, bytesRead).toString("utf8")
                                  if (chunkText.length > 0) {
                                    let newLines = 0
                                    for (let i = 0; i < chunkText.length; i += 1) {
                                      if (chunkText.charCodeAt(i) === 10) newLines += 1
                                    }
                                    bashTotalLines += newLines
                                    execIn.emitProgress({
                                      detail: chunkText,
                                      chunk: chunkText,
                                      stream: "stdout",
                                      elapsedMs: Math.max(0, Date.now() - bashStartedAt),
                                      ...(bashTimeoutMs !== undefined
                                        ? { timeoutMs: bashTimeoutMs }
                                        : {}),
                                      totalBytes: bashTailOffset,
                                      totalLines: bashTotalLines
                                    })
                                  }
                                }
                              } finally {
                                fs.closeSync(fd)
                              }
                            } catch {
                              // Ignore transient file creation/cleanup races
                            }
                          }

                          const clearBashTimers = (): void => {
                            if (bashTailTimer !== undefined) {
                              clearInterval(bashTailTimer)
                              bashTailTimer = undefined
                            }
                            if (bashHeartbeatTimer !== undefined) {
                              clearInterval(bashHeartbeatTimer)
                              bashHeartbeatTimer = undefined
                            }
                          }

                          const streamingWatchdog =
                            unwrapped.effectiveName === "bash"
                              ? new Proxy(ownedWatchdog, {
                                  get(target, prop) {
                                    if (prop === "registerOutputFile") {
                                      return (
                                        filePath: string,
                                        pid: number | null,
                                        onCap?: Parameters<typeof ownedWatchdog.registerOutputFile>[2]
                                      ) => {
                                        bashTailFilePath = filePath
                                        bashTailOffset = 0
                                        if (!bashTailTimer) {
                                          bashTailTimer = setInterval(flushBashTail, 75)
                                          bashTailTimer.unref?.()
                                        }
                                        return target.registerOutputFile(filePath, pid, onCap)
                                      }
                                    }
                                    const val = target[prop as keyof typeof target]
                                    return typeof val === "function" ? val.bind(target) : val
                                  }
                                })
                              : ownedWatchdog

                          if (unwrapped.effectiveName === "bash") {
                            bashHeartbeatTimer = setInterval(() => {
                              flushBashTail()
                              execIn.emitProgress({
                                detail: bashLabel,
                                elapsedMs: Math.max(0, Date.now() - bashStartedAt),
                                ...(bashTimeoutMs !== undefined
                                  ? { timeoutMs: bashTimeoutMs }
                                  : {}),
                                totalBytes: bashTailOffset,
                                totalLines: bashTotalLines
                              })
                            }, 1_000)
                            bashHeartbeatTimer.unref?.()
                          }

                          let capturedPrePromotionText = ""
                          const wsContext: WorkspaceToolContext = {
                            cwd: input.cwd,
                            sessionId: input.sessionId,
                            agentId: "psionic-main",
                            toolCallId: execIn.call.id,
                            model: input.model,
                            ...(input.provider !== undefined ? { provider: input.provider } : {}),
                            endpointBaseUrl: input.baseUrl,
                            signal: execIn.signal,
                            fileStateCache,
                            ...(input.additionalDirs
                              ? { allowedRoots: [input.cwd, ...input.additionalDirs] }
                              : {}),
                            ...(input.confineWorkspace !== undefined
                              ? { confineWorkspace: input.confineWorkspace }
                              : {}),
                            sandbox: {
                              watchdog: streamingWatchdog,
                              enabled: false
                            },
                            backgroundBash: async (bgReq) => {
                              const launched = taskRuntime.launchLocalBash({
                                command: bgReq.command,
                                shell: bgReq.shell,
                                shellFlag: bgReq.shellFlag,
                                ...(bgReq.shellArgs ? { shellArgs: bgReq.shellArgs } : {}),
                                cwd: bgReq.cwd,
                                env: bgReq.env,
                                label: bgReq.rawCommand || bgReq.command,
                                ...(bgReq.cleanupFilesOnExit
                                  ? { cleanupFilesOnExit: bgReq.cleanupFilesOnExit }
                                  : {})
                              })
                              return {
                                taskId: launched.id,
                                outputFile: launched.outputFile,
                                status: "running" as const,
                                ...(launched.pid !== undefined ? { pid: launched.pid } : {})
                              }
                            },
                            registerForegroundBash: (fgHandle) =>
                              taskRuntime.registerForegroundTask({
                                id: `fg_bash_${execIn.call.id}`,
                                kind: "local_bash",
                                label: bashLabel,
                                ownerAgentId: makeAgentId("psionic-main"),
                                promote: () => {
                                  // Flush any buffered stdout prior to promotion so both settled card and background log preserve it!
                                  flushBashTail()
                                  if (bashTailFilePath) {
                                    try {
                                      capturedPrePromotionText = fs.readFileSync(
                                        bashTailFilePath,
                                        "utf8"
                                      )
                                    } catch {
                                      capturedPrePromotionText = ""
                                    }
                                  }
                                  const attached = taskRuntime.attachPromotedLocalBash({
                                    label: bashLabel,
                                    command: fgHandle.command,
                                    cwd: fgHandle.cwd,
                                    pid: fgHandle.getPid(),
                                    watchdog: ownedWatchdog,
                                    cleanupFilesOnExit: fgHandle.cleanupFilesOnExit
                                  })
                                  const target: ForegroundBashPromotionTarget = {
                                    taskId: attached.task.id,
                                    outputFile: attached.task.outputFile,
                                    appendOutput: (chunk) => attached.appendOutput(chunk),
                                    registerProcessControl: (ctrl) =>
                                      attached.registerProcessControl(ctrl),
                                    onProcessComplete: (doneRes) =>
                                      attached.complete({
                                        exitCode: doneRes.exitCode,
                                        signal: doneRes.signal,
                                        ...(doneRes.error !== undefined
                                          ? { error: doneRes.error }
                                          : {}),
                                        ...(doneRes.watchdogTriggered !== undefined
                                          ? { watchdogTriggered: doneRes.watchdogTriggered }
                                          : {})
                                      })
                                  }
                                  fgHandle.promote(target)
                                  return {
                                    taskId: attached.task.id,
                                    kind: "local_bash" as const,
                                    label: bashLabel,
                                    outputFile: attached.task.outputFile,
                                    status: "running" as const,
                                    ...(attached.task.pid !== undefined
                                      ? { pid: attached.task.pid }
                                      : {})
                                  }
                                }
                              })
                          }

                          const rawCallPayload = unwrapped.unwrappedFromDynamic
                            ? JSON.stringify({
                                name: unwrapped.effectiveName,
                                arguments: auth.rawArgs
                              })
                            : auth.rawArgs
                          const effectiveCeiling = yield* resolveEffectiveToolTimeout({
                            policy: input.timeout,
                            toolName: unwrapped.effectiveName,
                            stepTracker,
                            totalTracker
                          })
                          const rawExecEffect = unwrapped.effectiveTool
                            .executeRaw(rawCallPayload, wsContext)
                            .pipe(
                              Effect.ensuring(
                                Effect.sync(() => {
                                  flushBashTail()
                                  clearBashTimers()
                                })
                              )
                            )
                          let rawOut: WorkspaceToolOutput
                          if (effectiveCeiling === undefined) {
                            rawOut = yield* rawExecEffect
                          } else if (effectiveCeiling.waitMs <= 0) {
                            if (effectiveCeiling.dimension !== "tool") {
                              pendingTurnLevelTimeout = makeTimeoutError({
                                dimension: effectiveCeiling.dimension,
                                budgetMs: effectiveCeiling.budgetMs,
                                round: round + 1,
                                toolName: unwrapped.effectiveName
                              })
                            }
                            rawOut = {
                              ok: false,
                              preview: "timed out",
                              content: `Error: Tool '${unwrapped.effectiveName}' timed out after ${effectiveCeiling.budgetMs}ms`
                            }
                          } else {
                            const maybeTimedOut = yield* rawExecEffect.pipe(
                              Effect.timeoutOption(Duration.millis(effectiveCeiling.waitMs))
                            )
                            if (Option.isSome(maybeTimedOut)) {
                              rawOut = maybeTimedOut.value
                            } else {
                              if (effectiveCeiling.dimension !== "tool") {
                                pendingTurnLevelTimeout = makeTimeoutError({
                                  dimension: effectiveCeiling.dimension,
                                  budgetMs: effectiveCeiling.budgetMs,
                                  round: round + 1,
                                  toolName: unwrapped.effectiveName
                                })
                              }
                              rawOut = {
                                ok: false,
                                preview: "timed out",
                                content: `Error: Tool '${unwrapped.effectiveName}' timed out after ${effectiveCeiling.budgetMs}ms`
                              }
                            }
                          }

                          // Clean settled output for Ctrl+B promoted bash tasks (no raw JSON in UI fullOutput!)
                          let normalizedOut: WorkspaceToolOutput = rawOut
                          if (
                            unwrapped.effectiveName === "bash" &&
                            /^backgrounded \(/i.test(rawOut.preview)
                          ) {
                            const maybePromoted = decodePromotedBashJson(rawOut.content)
                            if (
                              Option.isSome(maybePromoted) &&
                              maybePromoted.value.promoted &&
                              maybePromoted.value.taskId
                            ) {
                              const settledStatus = `Backgrounded (${maybePromoted.value.taskId} · /tasks to inspect)`
                              const cleanDisplay =
                                capturedPrePromotionText.trim().length > 0
                                  ? `${capturedPrePromotionText.trimEnd()}\n\n${settledStatus}`
                                  : settledStatus
                              normalizedOut = {
                                ...rawOut,
                                preview: settledStatus,
                                rawOutput: cleanDisplay
                              }
                            }
                          }

                          let fileDiff: EngineFileDiff | undefined
                          const readTargetPath =
                            normalizedOut.ok && unwrapped.effectiveName === "read"
                              ? extractReadFilePath(unwrapped.effectiveName, auth.rawArgs, input.cwd)
                              : undefined
                          if (readTargetPath && !fileStateCache.has(readTargetPath)) {
                            try {
                              if (fs.existsSync(readTargetPath)) {
                                const rStat = fs.statSync(readTargetPath)
                                if (rStat.isFile()) {
                                  const rBuf = fs.readFileSync(readTargetPath)
                                  fileStateCache.recordRead({
                                    path: readTargetPath,
                                    dev: rStat.dev > 0 ? rStat.dev : undefined,
                                    ino: rStat.ino > 0 ? rStat.ino : undefined,
                                    mtimeMs: rStat.mtimeMs,
                                    size: rStat.size,
                                    offset: undefined,
                                    limit: undefined,
                                    isPartialView: false,
                                    contentHash: computeFileContentHash(rBuf),
                                    byteLength: rBuf.byteLength
                                  })
                                  fileStateCache.recordTextSnapshot(readTargetPath, rBuf)
                                }
                              }
                            } catch {
                              // Ignore if virtual/remote path is not mirrored on host
                            }
                          }
                          if (normalizedOut.ok && mutatedPath) {
                            if (pendingNewSnap) {
                              snapshots.commitPreEditSnapshot(input.turnNumber, pendingNewSnap)
                            }
                            let postText: string | undefined
                            try {
                              if (fs.existsSync(mutatedPath)) {
                                const mStat = fs.statSync(mutatedPath)
                                if (mStat.isFile()) {
                                  const mBuf = fs.readFileSync(mutatedPath)
                                  postText = mBuf.toString("utf8")
                                  const check = fileStateCache.checkFreshness(
                                    mutatedPath,
                                    mStat,
                                    mBuf
                                  )
                                  if (check.status !== "fresh") {
                                    fileStateCache.recordWrite({
                                      path: mutatedPath,
                                      dev: mStat.dev > 0 ? mStat.dev : undefined,
                                      ino: mStat.ino > 0 ? mStat.ino : undefined,
                                      mtimeMs: mStat.mtimeMs,
                                      size: mStat.size,
                                      contentHash: computeFileContentHash(mBuf),
                                      byteLength: mBuf.byteLength,
                                      lastOp:
                                        unwrapped.effectiveName === "edit" ? "edit" : "write"
                                    })
                                    fileStateCache.recordTextSnapshot(mutatedPath, mBuf)
                                  }
                                }
                              }
                            } catch {
                              postText = undefined
                            }
                            const relFile = path.relative(input.cwd, mutatedPath)
                            fileDiff = computeSimpleEngineFileDiff(
                              relFile.startsWith("..") ? mutatedPath : relFile,
                              preEditText,
                              postText
                            )
                          }

                          return {
                            output: normalizedOut,
                            ...(fileDiff !== undefined ? { fileDiff } : {})
                          }
                        }),
                      postProcess: (auth, execRes) =>
                        Effect.gen(function* () {
                          const postHook = yield* hooks.runPostToolUse({
                            sessionId: input.sessionId,
                            turnId,
                            toolCallId: execIn.call.id,
                            toolName: unwrapped.effectiveName,
                            rawArgs: auth.rawArgs,
                            content: execRes.output.content,
                            ok: execRes.output.ok,
                            cwd: input.cwd
                          })
                          const postHookRewroteContent = postHook.content !== execRes.output.content
                          const projectedModel =
                            execRes.output.ok &&
                            !postHookRewroteContent &&
                            unwrapped.effectiveTool.toModelOutput !== undefined
                              ? unwrapped.effectiveTool.toModelOutput(execRes.output, auth.rawArgs)
                              : undefined
                          const projectedModelContent =
                            typeof projectedModel === "string"
                              ? projectedModel
                              : projectedModel?.content
                          const projectedPreview =
                            typeof projectedModel === "object" && projectedModel?.preview !== undefined
                              ? projectedModel.preview
                              : execRes.output.preview
                          const effectiveModelLength =
                            projectedModelContent !== undefined
                              ? projectedModelContent.length
                              : postHook.content.length
                          const isPromotedJson =
                            unwrapped.effectiveName === "bash" &&
                            execRes.output.preview.startsWith("Backgrounded (")
                          const shouldSpill =
                            !isPromotedJson &&
                            effectiveModelLength > DEFAULT_ENGINE_SPILL_CHAR_LIMIT &&
                            input.spillToolOutput !== undefined
                          const unifiedOutcome = toolPipeline.normalizeUnifiedToolOutcome({
                            content: postHook.content,
                            ...(projectedModelContent !== undefined
                              ? { modelContentOverride: projectedModelContent }
                              : {}),
                            ...(isPromotedJson ? {} : { rawOutput: execRes.output.rawOutput }),
                            preview: projectedPreview,
                            ok: execRes.output.ok,
                            shouldSpill,
                            spill: (src) =>
                              input.spillToolOutput
                                ? input.spillToolOutput(unwrapped.effectiveName, src)
                                : src.slice(0, DEFAULT_ENGINE_SPILL_CHAR_LIMIT),
                            ...(input.scrubToolOutput !== undefined
                              ? {
                                  scrub: (src) =>
                                    input.scrubToolOutput!(unwrapped.effectiveName, src)
                                }
                              : {}),
                            contextNotes: postHook.contextNotes,
                            ...(auth.feedbackNote !== undefined
                              ? { feedbackNote: auth.feedbackNote }
                              : {})
                          })
                          const resultEvent = EngineTurnEvent.cases.ToolCallResult.make({
                            id: callId,
                            turnId,
                            name: unwrapped.effectiveName,
                            ok: execRes.output.ok,
                            preview: unifiedOutcome.scrubbedPreview,
                            content: unifiedOutcome.uiContent,
                            rawArgs: auth.rawArgs,
                            ...(execRes.output.mutated !== undefined
                              ? { mutated: execRes.output.mutated }
                              : {}),
                            ...(execRes.fileDiff !== undefined
                              ? { fileDiff: execRes.fileDiff }
                              : {})
                          })

                          return {
                            result: {
                              call: execIn.call,
                              output: {
                                ...execRes.output,
                                preview: unifiedOutcome.scrubbedPreview,
                                content: unifiedOutcome.modelContent
                              },
                              messageContent: unifiedOutcome.modelContent,
                              mutated: Boolean(execRes.output.mutated)
                            },
                            events: [resultEvent]
                          }
                        })
                    })
                  })

                const roundToolRunner = yield* stepExecutor.makeSupervisedRoundToolRunner<
                  StreamingToolExecutionInput<EngineToolCall, EngineTurnEvent>,
                  StreamingToolExecutionOutcome<ExecutedEngineToolRecord, EngineTurnEvent>
                >({
                  executeEffect: (execIn) => executeToolEffect(execIn)
                })

                const classifyCall = (call: EngineToolCall, idx: number): StreamingToolMetadata => {
                  const candidate = toolMap.get(call.name)
                  const isReadOnly = candidate
                    ? candidate.isReadOnly
                      ? candidate.isReadOnly(call.arguments)
                      : candidate.readOnly
                    : false
                  const concurrencySafe = Boolean(
                    candidate &&
                      (candidate.isConcurrencySafe
                        ? candidate.isConcurrencySafe(call.arguments)
                        : candidate.concurrencySafe) &&
                      isReadOnly
                  )
                  const rawSummary = candidate
                    ? candidate.summarizeArgs(call.arguments)
                    : call.arguments.slice(0, 80)
                  const summary =
                    call.name === "bash"
                      ? summarizeBashStartVerb(call.arguments, rawSummary)
                      : rawSummary
                  return {
                    concurrencySafe,
                    deferUntilStreamComplete: !concurrencySafe,
                    summary,
                    callId: makeToolCallId(call.id || `call_${idx}`),
                    turnId
                  }
                }

                const executor = yield* streamingExecutorSvc.makeScoped<
                  ExecutedEngineToolRecord,
                  EngineToolCall,
                  EngineTurnEvent
                >({
                  maxConcurrency: input.maxToolConcurrency ?? DEFAULT_MAX_TOOL_CONCURRENCY,
                  turnSignal: combinedSignal,
                  onLiveEvent: () => {
                    roundToolRunner.notifyProgress()
                  },
                  onProgress: () => {
                    roundToolRunner.notifyProgress()
                  },
                  execute: (execIn) => roundToolRunner.invokeToolEffect(execIn),
                  makeStartEvent: ({ call, metadata }) =>
                    EngineTurnEvent.cases.ToolCallStart.make({
                      id: metadata.callId ?? makeToolCallId(call.id),
                      turnId,
                      name: call.name,
                      summary: metadata.summary ?? call.name,
                      rawArgs: call.arguments
                    }),
                  makeCancelledOutcome: ({ call, metadata, reason }) => {
                    const cid = metadata.callId ?? makeToolCallId(call.id)
                    const msg = `Cancelled: ${reason}`
                    return {
                      result: {
                        call,
                        output: { ok: false, preview: "cancelled", content: msg },
                        messageContent: msg,
                        mutated: false
                      },
                      events: [
                        EngineTurnEvent.cases.ToolCallResult.make({
                          id: cid,
                          turnId,
                          name: call.name,
                          ok: false,
                          preview: "cancelled",
                          content: msg,
                          rawArgs: call.arguments
                        })
                      ]
                    }
                  }
                })

                let midStreamEmittedResults = 0
                const earlyRecords: Array<ExecutedEngineToolRecord> = []
                const drainMidStreamEvents = (): void => {
                  for (const liveEv of executor.takeLiveEvents()) {
                    emitEventSync(liveEv)
                  }
                  for (const finished of executor.takeFinishedResults()) {
                    midStreamEmittedResults += 1
                    for (const ev of finished.events) {
                      emitEventSync(ev)
                    }
                    earlyRecords.push(finished.result)
                  }
                }

                // Remap provider IDs to session-unique IDs deterministically within this round
                const providerIdToUniqueId = new Map<string, string>()
                const mapCallToUnique = (rawCall: EngineToolCall, idxHint: number): EngineToolCall => {
                  const existing = providerIdToUniqueId.get(rawCall.id)
                  if (existing) {
                    return existing === rawCall.id ? rawCall : { ...rawCall, id: existing }
                  }
                  const uniqueId = allocateSessionUniqueToolCallId(
                    rawCall.id,
                    usedToolCallIds,
                    `t${input.turnNumber}r${round}_${idxHint}`
                  )
                  providerIdToUniqueId.set(rawCall.id, uniqueId)
                  return uniqueId === rawCall.id ? rawCall : { ...rawCall, id: uniqueId }
                }

                inFlightPartialText = ""
                inFlightPartialReasoning = ""
                inFlightPartialToolCalls = []

                let roundDone:
                  | Extract<ProviderRoundStreamEvent, { readonly _tag: "Done" }>
                  | undefined
                const enqueuedProviderToolIds = new Set<string>()
                let roundDecoderRetractions = 0
                let roundDecoderRetractedTokens = 0
                let roundJumpForwardTokens = 0
                let roundSawGrammar = false
                let roundEosFallback = false
                let roundWireVersion: 1 | 2 | undefined
                const roundExecVmReceipts: Array<EngineExecVmReceipt> = []

                const enqueueReadyProviderTool = (rawCall: EngineToolCall): void => {
                  const dedupKey = rawCall.id.trim()
                  if (dedupKey.length > 0 && enqueuedProviderToolIds.has(dedupKey)) {
                    return
                  }
                  if (dedupKey.length > 0) {
                    enqueuedProviderToolIds.add(dedupKey)
                  }
                  const uniqueCall = mapCallToUnique(rawCall, inFlightPartialToolCalls.length)
                  inFlightPartialToolCalls.push(uniqueCall)
                  emitEventSync(
                    EngineTurnEvent.cases.ToolCallReady.make({
                      call: uniqueCall,
                      turnId
                    })
                  )
                  executor.addTool(
                    uniqueCall,
                    classifyCall(uniqueCall, inFlightPartialToolCalls.length - 1)
                  )
                  drainMidStreamEvents()
                }

                // Per-round abort controller + pre-output steering interrupt gate (`#14925` / VAI-05)
                const roundSamplingAbort = new AbortController()
                const forwardCombinedAbort = (): void => {
                  if (!roundSamplingAbort.signal.aborted) {
                    roundSamplingAbort.abort(combinedSignal.reason ?? "turn_aborted")
                  }
                }
                if (combinedSignal.aborted) {
                  forwardCombinedAbort()
                } else {
                  combinedSignal.addEventListener("abort", forwardCombinedAbort, { once: true })
                }
                let hasEmittedRoundOutput = false
                let preOutputSteerTriggered = false
                const preOutputInterruptGate = Deferred.makeUnsafe<void>()
                const unregisterPreOutput = runner.registerPreOutputInterruptSync(
                  input.sessionId,
                  () => {
                    if (hasEmittedRoundOutput || combinedSignal.aborted) {
                      return false
                    }
                    preOutputSteerTriggered = true
                    if (!roundSamplingAbort.signal.aborted) {
                      roundSamplingAbort.abort("steer_pre_output_restart")
                    }
                    Deferred.doneUnsafe(preOutputInterruptGate, Exit.void)
                    return true
                  }
                )

                const baseRoundStream = providers.streamRound
                  ? providers.streamRound({
                      sessionId: input.sessionId,
                      turnId,
                      baseUrl: input.baseUrl,
                      model: input.model,
                      provider: input.provider,
                      protocol: input.protocol,
                      apiKey: input.apiKey,
                      headers: input.headers,
                      systemPrompt: input.systemPrompt,
                      messages: workingMessages,
                      tools: wireTools,
                      reasoningEffort: constantEffort,
                      strictTools: input.strictTools,
                      signal: roundSamplingAbort.signal,
                      fetchImpl: input.fetchImpl
                    })
                  : (providers.streamRaw({
                      sessionId: input.sessionId,
                      turnId,
                      baseUrl: input.baseUrl,
                      model: input.model,
                      provider: input.provider,
                      protocol: input.protocol,
                      apiKey: input.apiKey,
                      headers: input.headers,
                      systemPrompt: input.systemPrompt,
                      messages: workingMessages,
                      tools: wireTools,
                      reasoningEffort: constantEffort,
                      strictTools: input.strictTools,
                      signal: roundSamplingAbort.signal,
                      fetchImpl: input.fetchImpl
                    }) as Stream.Stream<ProviderRoundStreamEvent, PsionicProviderStreamError>)

                const roundStream = withProviderRoundTimeouts(baseRoundStream, {
                  round: round + 1,
                  policy: input.timeout,
                  stepTracker,
                  totalTracker
                })

                const consumeRoundEffect = Stream.runForEach(roundStream, (ev) =>
                  Effect.sync(() => {
                    drainMidStreamEvents()
                    switch (ev._tag) {
                      case "Ping":
                        break
                      case "Phase":
                        emitEventSync(
                          EngineTurnEvent.cases.SystemOneNotice.make({
                            turnId,
                            component: `phase:${ev.phase}`,
                            summary: ev.detail ?? ev.phase,
                            latencyMs: 0,
                            fallback: false
                          })
                        )
                        break
                      case "DecoderPhaseTransition":
                        roundWireVersion = 2
                        break
                      case "AuthenticatedToolCall":
                        hasEmittedRoundOutput = true
                        roundWireVersion = 2
                        enqueueReadyProviderTool(ev.call)
                        break
                      case "DecoderHarnessEvent":
                        roundWireVersion = 2
                        if (ev.action === "gdn_rollback" || ev.retractedTokens > 0) {
                          roundDecoderRetractions += 1
                        }
                        roundDecoderRetractedTokens += Math.max(0, ev.retractedTokens)
                        emitEventSync(
                          EngineTurnEvent.cases.SystemOneNotice.make({
                            turnId,
                            component: "oa_decoder:harness",
                            summary: `Tier-${ev.tier} ${ev.action} (${ev.reason}, retracted=${ev.retractedTokens})`,
                            latencyMs: 0,
                            fallback: ev.action === "gdn_rollback"
                          })
                        )
                        break
                      case "ExecVmReceipt":
                        roundWireVersion = 2
                        roundExecVmReceipts.push({ receiptId: ev.receiptId, ok: ev.ok })
                        emitEventSync(
                          EngineTurnEvent.cases.SystemOneNotice.make({
                            turnId,
                            component: "oa_decoder:exec_vm",
                            summary: `exec_vm ${ev.receiptId}: ${ev.ok ? "ok" : "failed"}`,
                            latencyMs: 0,
                            fallback: !ev.ok
                          })
                        )
                        break
                      case "GrammarMetrics":
                        roundWireVersion = 2
                        roundSawGrammar = true
                        roundJumpForwardTokens += Math.max(0, ev.jumpForwardTokens)
                        if (ev.eosFallback) {
                          roundEosFallback = true
                        }
                        break
                      case "ReasoningDelta":
                        hasEmittedRoundOutput = true
                        inFlightPartialReasoning += ev.text
                        emitEventSync(
                          EngineTurnEvent.cases.ReasoningDelta.make({
                            turnId,
                            text: ev.text
                          })
                        )
                        break
                      case "Delta":
                        hasEmittedRoundOutput = true
                        inFlightPartialText += ev.text
                        emitEventSync(
                          EngineTurnEvent.cases.Delta.make({
                            turnId,
                            text: ev.text
                          })
                        )
                        break
                      case "ToolCallDraft": {
                        hasEmittedRoundOutput = true
                        const mappedId =
                          providerIdToUniqueId.get(ev.id) ??
                          allocateSessionUniqueToolCallId(
                            ev.id,
                            usedToolCallIds,
                            `t${input.turnNumber}r${round}_d`
                          )
                        providerIdToUniqueId.set(ev.id, mappedId)
                        emitEventSync(
                          EngineTurnEvent.cases.ToolCallDraft.make({
                            id: makeToolCallId(mappedId),
                            turnId,
                            name: ev.name,
                            argumentsLength: ev.argumentsLength
                          })
                        )
                        break
                      }
                      case "ToolCallReady": {
                        hasEmittedRoundOutput = true
                        enqueueReadyProviderTool(ev.call)
                        break
                      }
                      case "Done":
                        roundDone = ev
                        break
                    }
                  })
                ).pipe(Effect.as("completed" as const))

                const raceExit = yield* Effect.raceFirst(
                  consumeRoundEffect,
                  Deferred.await(preOutputInterruptGate).pipe(
                    Effect.as("pre_output_steered" as const)
                  )
                ).pipe(
                  Effect.ensuring(
                    Effect.sync(() => {
                      unregisterPreOutput()
                      combinedSignal.removeEventListener("abort", forwardCombinedAbort)
                    })
                  ),
                  Effect.exit
                )

                if (
                  !combinedSignal.aborted &&
                  !hasEmittedRoundOutput &&
                  (preOutputSteerTriggered ||
                    (Exit.isSuccess(raceExit) && raceExit.value === "pre_output_steered"))
                ) {
                  yield* executor.discardEffect("pre_output_steer_restart")
                  return {
                    kind: "pre_output_steer_restart" as const
                  }
                }

                if (Exit.isFailure(raceExit)) {
                  // Cleanly discard any speculative read-only tools started during failed stream!
                  yield* executor.discardEffect("mid_stream_error")
                  return {
                    kind: "stream_error" as const,
                    cause: raceExit.cause
                  }
                }

                // Drain any live or finished items collected before final drainRoundToolsMask
                for (const liveEv of executor.takeLiveEvents()) {
                  emitEventSync(liveEv)
                }
                for (const finished of executor.takeFinishedResults()) {
                  midStreamEmittedResults += 1
                  for (const ev of finished.events) {
                    emitEventSync(ev)
                  }
                  earlyRecords.push(finished.result)
                }

                const finalToolCalls = (roundDone?.toolCalls ?? inFlightPartialToolCalls).map(
                  (tc, idx) => mapCallToUnique(tc, idx)
                )

                const remainingRecords =
                  finalToolCalls.length > 0
                    ? yield* stepExecutor.drainRoundToolsMask({
                        executor,
                        toolCalls: finalToolCalls,
                        classify: classifyCall,
                        runner: roundToolRunner,
                        alreadyEmittedCount: midStreamEmittedResults,
                        userInterrupted: () => Boolean(combinedSignal.aborted),
                        onEvent: emitEventSync
                      })
                    : []

                if (pendingTurnLevelTimeout !== undefined) {
                  return yield* Effect.fail(pendingTurnLevelTimeout)
                }

                return {
                  kind: "ok" as const,
                  done: roundDone,
                  toolCalls: finalToolCalls,
                  records: [...earlyRecords, ...remainingRecords],
                  decoderTelemetry: {
                    wireVersion: roundWireVersion,
                    retractions: roundDecoderRetractions,
                    retractedTokens: roundDecoderRetractedTokens,
                    sawGrammar: roundSawGrammar,
                    jumpForwardTokens: roundJumpForwardTokens,
                    eosFallback: roundEosFallback,
                    execVmReceipts: roundExecVmReceipts
                  }
                }
              })
            )

            if (roundResult.kind === "pre_output_steer_restart") {
              const steerInterrupt = yield* hooks.runInterrupt({
                sessionId: input.sessionId,
                turnId,
                turn: input.turnNumber,
                round: round + 1,
                reason: "steer_pre_output_restart",
                source: "steer",
                cwd: input.cwd
              })
              yield* drainAllSteersForRound(round + 1, { suppressInterrupt: true })
              if (steerInterrupt.contextNotes.length > 0) {
                workingMessages.push({
                  role: "user",
                  content: steerInterrupt.contextNotes.join("\n\n"),
                  provenance: "SystemPolicy"
                })
              }
              round -= 1
              continue
            }

            if (roundResult.kind === "stream_error") {
              if (combinedSignal.aborted) break
              const squashed = Exit.failCause(roundResult.cause)
              void squashed
              // Extract underlying PsionicProviderStreamError if retryable or context overflow
              const failureOpt = roundResult.cause.reasons.find((r) => r._tag === "Fail")
              const errVal = failureOpt?._tag === "Fail" ? failureOpt.error : undefined
              if (
                errVal &&
                isContextOverflowMessage(errVal.message) &&
                overflowCompactionCount < 2
              ) {
                overflowCompactionCount += 1
                const compacted = yield* compaction.compactHistory({
                  sessionId: input.sessionId,
                  messages: workingMessages,
                  cwd: input.cwd,
                  contextWindowTokens
                })
                if (compacted.compacted) {
                  workingMessages.splice(0, workingMessages.length, ...compacted.messages)
                  round -= 1
                  continue
                }
              }
              if (
                errVal &&
                "retryable" in errVal &&
                errVal.retryable &&
                streamInterruptionRetries < 2
              ) {
                streamInterruptionRetries += 1
                workingMessages.push({
                  role: "user",
                  content: STREAM_INTERRUPTION_NUDGE,
                  provenance: "SystemPolicy"
                })
                round -= 1
                continue
              }
              return yield* Effect.failCause(roundResult.cause)
            }

            streamInterruptionRetries = 0
            completedRounds += 1
            const done = roundResult.done
            const roundTel = roundResult.decoderTelemetry
            const roundEffectiveRetractions =
              done?.usage?.numRetractions !== undefined ||
              done?.metrics?.numRetractions !== undefined ||
              roundTel.retractions > 0
                ? Math.max(
                    done?.usage?.numRetractions ?? 0,
                    done?.metrics?.numRetractions ?? 0,
                    roundTel.retractions
                  )
                : undefined
            if (roundEffectiveRetractions !== undefined) {
              sawRetractions = true
              totalRetractions += roundEffectiveRetractions
            }
            const roundEffectiveRetractedTokens = Math.max(
              done?.metrics?.retractedTokens ?? 0,
              roundTel.retractedTokens
            )
            totalRetractedTokens += roundEffectiveRetractedTokens
            if (roundTel.sawGrammar || done?.metrics?.jumpForwardTokens !== undefined || done?.metrics?.eosFallback !== undefined) {
              sawGrammarMetrics = true
              totalJumpForwardTokens += Math.max(
                done?.metrics?.jumpForwardTokens ?? 0,
                roundTel.jumpForwardTokens
              )
              if (roundTel.eosFallback || done?.metrics?.eosFallback === true) {
                turnEosFallback = true
              }
            }
            const mergedRoundReceipts =
              done?.metrics?.execVmReceipts && done.metrics.execVmReceipts.length > 0
                ? done.metrics.execVmReceipts
                : roundTel.execVmReceipts
            for (const receipt of mergedRoundReceipts) {
              turnExecVmReceipts.push(receipt)
            }
            if (roundTel.wireVersion === 2 || done?.metrics?.wireVersion === 2) {
              turnWireVersion = 2
            } else if (turnWireVersion === undefined && done?.metrics?.wireVersion === 1) {
              turnWireVersion = 1
            }
            if (done?.metrics?.stopDetail !== undefined) {
              lastStopDetail = done.metrics.stopDetail
            } else if (roundTel.eosFallback && lastStopDetail === undefined) {
              lastStopDetail = "grammar_eos_fallback"
            }

            if (done?.usage) {
              totalInputTokens += done.usage.inputTokens
              totalOutputTokens += done.usage.outputTokens
              if (done.usage.cachedInputTokens !== undefined) {
                sawCachedTokens = true
                totalCachedTokens += done.usage.cachedInputTokens
              }
              yield* runner.recordRoundTelemetry({
                sessionId: input.sessionId,
                turnNumber: input.turnNumber,
                round,
                model: input.model,
                provider: input.provider ?? "psionic-local",
                inputTokens: done.usage.inputTokens,
                outputTokens: done.usage.outputTokens,
                ...(done.usage.cachedInputTokens !== undefined
                  ? { cachedInputTokens: done.usage.cachedInputTokens }
                  : {})
              })
            }
            if (done?.metrics) {
              lastMetrics = done.metrics
            }

            const assistantText = done?.text ?? inFlightPartialText
            const assistantReasoning = done?.reasoningText ?? inFlightPartialReasoning
            if (assistantText.length > 0) lastAssistantText = assistantText
            if (assistantReasoning.length > 0) lastReasoningText = assistantReasoning

            const assistantMsg: EngineChatMessage = {
              role: "assistant",
              content: assistantText,
              provenance: "LocalToolObserved",
              ...(assistantReasoning.length > 0 ? { reasoningContent: assistantReasoning } : {}),
              ...(done?.reasoningId !== undefined ? { reasoningId: done.reasoningId } : {}),
              ...(done?.reasoningEncryptedContent !== undefined
                ? { reasoningEncryptedContent: done.reasoningEncryptedContent }
                : {}),
              ...(done?.thoughtSignature !== undefined
                ? { thoughtSignature: done.thoughtSignature }
                : {}),
              ...(done?.extraContent !== undefined ? { extraContent: done.extraContent } : {}),
              ...(roundResult.toolCalls.length > 0 ? { toolCalls: roundResult.toolCalls } : {})
            }
            workingMessages.push(assistantMsg)
            newHistoryEntries.push(assistantMsg)

            inFlightPartialText = ""
            inFlightPartialReasoning = ""
            inFlightPartialToolCalls = []

            if (roundResult.toolCalls.length === 0) {
              // If mid-stream steers arrived after output already started, continue into Round N+1 when budget remains!
              if (round + 1 < maxRounds) {
                const postStreamSteers = yield* drainAllSteersForRound(round + 2)
                if (postStreamSteers > 0) {
                  continue
                }
              } else if (runner.pendingSteerCountSync(input.sessionId) > 0) {
                hitMaxRoundsStopCondition = true
              }

              // Check Stop hooks & mid-turn live steers before finishing
              const stopDecision = yield* hooks.runStop({
                sessionId: input.sessionId,
                turnId,
                finalText: assistantText,
                cwd: input.cwd
              })
              if (stopDecision.continueWithPrompt) {
                if (round + 1 >= maxRounds) {
                  hitMaxRoundsStopCondition = true
                  break
                }
                const contMsg: EngineChatMessage = {
                  role: "user",
                  content: stopDecision.continueWithPrompt,
                  provenance: "SystemPolicy"
                }
                workingMessages.push(contMsg)
                newHistoryEntries.push(contMsg)
                continue
              }
              break
            }

            // Append ordered `role: "tool"` messages
            for (const rec of roundResult.records) {
              const convertedImages: Array<EngineImageAttachment> | undefined =
                rec.output.images && rec.output.images.length > 0
                  ? rec.output.images.map((img) => ({
                      mediaType: (img.mediaType === "image/jpeg" ||
                      img.mediaType === "image/gif" ||
                      img.mediaType === "image/webp"
                        ? img.mediaType
                        : "image/png") as EngineImageAttachment["mediaType"],
                      base64Data: img.dataBase64
                    }))
                  : undefined
              const toolMsg: EngineChatMessage = {
                role: "tool",
                toolCallId: rec.call.id,
                toolName: rec.call.name,
                content: rec.messageContent,
                provenance: contextBuilder.classifyToolOutputProvenance(
                  rec.call.name,
                  rec.call.arguments
                ),
                ...(convertedImages ? { images: convertedImages } : {})
              }
              workingMessages.push(toolMsg)
              newHistoryEntries.push(toolMsg)
            }

            // Drain any live steering prompts or newly completed background task notifications at round boundary!
            if (round + 1 < maxRounds) {
              yield* drainAllSteersForRound(round + 2)
            } else {
              hitMaxRoundsStopCondition = true
            }
            const midTurnTaskNotes = taskRuntime.drainPendingNotifications()
            if (midTurnTaskNotes.length > 0) {
              const noteMsg: EngineChatMessage = {
                role: "user",
                content: formatTaskNotificationsBlock(midTurnTaskNotes),
                provenance: "LocalToolObserved"
              }
              workingMessages.push(noteMsg)
              newHistoryEntries.push(noteMsg)
            }
          }

          if (combinedSignal.aborted) {
            yield* fireTurnInterruptHookOnce(combinedSignal.reason ?? "aborted")
          }

          if (!combinedSignal.aborted) {
            turnCompletedNormally = true
            const repairedFinal = repairEngineToolPairInvariants(workingMessages)
            input.onHistoryCommitted(repairedFinal)
            snapshots.finishTurn(input.turnNumber)
            compaction.microCompactState.markTurnCompleted(Date.now())

            // Idle post-turn speculative compaction check (safe even on singleSlotLocal since foreground turn finished!)
            compaction.evaluateSpeculativeStep({
              sessionId: input.sessionId,
              historyMessages: repairedFinal,
              estimatedPromptTokens: estimateEngineHistoryTokens(repairedFinal),
              contextWindowTokens,
              cwd: input.cwd,
              singleSlotLocal: input.singleSlotLocal,
              foregroundTurnActive: false
            })

            const finalUsage: EngineUsage = {
              inputTokens: totalInputTokens,
              outputTokens: totalOutputTokens,
              ...(sawCachedTokens ? { cachedInputTokens: totalCachedTokens } : {}),
              ...(sawRetractions ? { numRetractions: totalRetractions } : {})
            }
            const hasDecoderTurnMetrics =
              turnWireVersion !== undefined ||
              lastStopDetail !== undefined ||
              sawRetractions ||
              totalRetractedTokens > 0 ||
              sawGrammarMetrics ||
              turnExecVmReceipts.length > 0
            const mergedFinalMetrics: EngineTurnMetrics | undefined =
              lastMetrics !== undefined || hasDecoderTurnMetrics
                ? {
                    totalMs: lastMetrics?.totalMs ?? 1,
                    ...(lastMetrics?.ttftMs !== undefined ? { ttftMs: lastMetrics.ttftMs } : {}),
                    ...(lastMetrics?.outputTokPerSec !== undefined
                      ? { outputTokPerSec: lastMetrics.outputTokPerSec }
                      : {}),
                    ...(lastMetrics?.finishReason !== undefined
                      ? { finishReason: lastMetrics.finishReason }
                      : {}),
                    ...(turnWireVersion !== undefined ? { wireVersion: turnWireVersion } : {}),
                    ...(lastStopDetail !== undefined ? { stopDetail: lastStopDetail } : {}),
                    ...(sawRetractions ? { numRetractions: totalRetractions } : {}),
                    ...(totalRetractedTokens > 0 ? { retractedTokens: totalRetractedTokens } : {}),
                    ...(sawGrammarMetrics
                      ? {
                          jumpForwardTokens: totalJumpForwardTokens,
                          eosFallback: turnEosFallback
                        }
                      : {}),
                    ...(turnExecVmReceipts.length > 0
                      ? { execVmReceipts: turnExecVmReceipts }
                      : {})
                  }
                : undefined
            emitEventSync(
              EngineTurnEvent.cases.Done.make({
                turnId,
                text: lastAssistantText,
                ...(lastReasoningText.length > 0 ? { reasoningText: lastReasoningText } : {}),
                usage: finalUsage,
                roundsExecuted: completedRounds,
                ...(mergedFinalMetrics !== undefined ? { metrics: mergedFinalMetrics } : {})
              })
            )
          }
        })

        yield* Effect.forkScoped(
          executeLoop.pipe(
            Effect.matchCauseEffect({
              onFailure: (cause) =>
                Effect.gen(function* () {
                  if (combinedSignal.aborted || Cause.hasInterruptsOnly(cause)) {
                    yield* fireTurnInterruptHookOnce(
                      combinedSignal.aborted ? combinedSignal.reason : "interrupted"
                    )
                  }
                  releaseTurnLoop(combinedSignal.aborted ? "Aborted" : "Error")
                  Queue.failCauseUnsafe(eventQueue, cause)
                }),
              onSuccess: () =>
                Effect.gen(function* () {
                  if (combinedSignal.aborted) {
                    yield* fireTurnInterruptHookOnce(combinedSignal.reason ?? "aborted")
                  }
                  releaseTurnLoop(
                    combinedSignal.aborted
                      ? "Aborted"
                      : hitMaxRoundsStopCondition
                        ? "StopCondition"
                        : "Finished"
                  )
                  Queue.endUnsafe(eventQueue)
                })
            })
          )
        )

        return Stream.fromQueue(eventQueue)
      })
    )

  const streamTurn = (
    input: EngineTurnExecutionInput
  ): Stream.Stream<EngineTurnEvent, EngineTurnError> => {
    if (input.acquireSlot === false) {
      const effectiveSignal = input.signal ?? new AbortController().signal
      return buildInnerTurnStream(input, effectiveSignal)
    }
    return stepExecutor.runSerializedTurnStream<EngineTurnEvent, EngineTurnError>({
      sessionId: input.sessionId,
      signal: input.signal,
      buildStream: ({ slot, combinedSignal }) => {
        slot.setTurnId(formatTurnId(input.sessionId, input.turnNumber))
        return buildInnerTurnStream(input, combinedSignal)
      }
    })
  }

  const runTurn = Effect.fn("PsionicEngine.TurnLoopService.runTurn")(function* (
    input: EngineTurnExecutionInput
  ) {
    let finalText = ""
    let finalReasoning: string | undefined
    let finalUsage: EngineUsage = { inputTokens: 0, outputTokens: 0 }
    let toolsExecuted = 0
    let roundsExecuted = 0

    yield* Stream.runForEach(streamTurn(input), (ev) =>
      Effect.sync(() => {
        if (ev._tag === "Delta") {
          finalText += ev.text
        } else if (ev._tag === "ReasoningDelta") {
          finalReasoning = (finalReasoning ?? "") + ev.text
        } else if (ev._tag === "ToolCallResult") {
          toolsExecuted += 1
        } else if (ev._tag === "Done") {
          roundsExecuted = ev.roundsExecuted ?? roundsExecuted + 1
          finalText = ev.text || finalText
          if (ev.reasoningText) finalReasoning = ev.reasoningText
          if (ev.usage) finalUsage = ev.usage
        }
      })
    )

    return {
      text: finalText,
      ...(finalReasoning !== undefined ? { reasoningText: finalReasoning } : {}),
      usage: finalUsage,
      roundsExecuted: Math.max(1, roundsExecuted),
      toolsExecuted
    } satisfies EngineTurnExecutionResult
  })

  return TurnLoopService.of({
    streamTurn,
    runTurn
  })
})

export const TurnLoopServiceLayer = Layer.effect(TurnLoopService, makeTurnLoopService())

export const TurnLoopServiceNode = makeLocationNode({
  service: TurnLoopService,
  layer: TurnLoopServiceLayer,
  deps: [
    SessionEventBusNode,
    SessionRunnerNode,
    InferenceProviderRegistryNode,
    TurnContextBuilderNode,
    ToolPipelineNode,
    TurnStepExecutorNode,
    StreamingToolExecutorNode,
    CompactionServiceNode,
    TurnSnapshotsNode,
    PermissionServiceNode,
    HookRunnerNode,
    TaskRuntimeNode
  ]
})
