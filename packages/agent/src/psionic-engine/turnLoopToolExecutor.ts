import fs from "node:fs"
import path from "node:path"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { isShellShimsDisabledByEnv } from "../sandbox/hostShellSandbox.ts"
import type { ShellOutputWatchdog } from "../sandbox/shellOutputWatchdog.ts"
import { computeFileContentHash, type FileStateCache } from "../tools/fileStateCache.ts"
import { resolveToolPath } from "../tools/workspace/pathConfinement.ts"
import {
  DEFAULT_BASH_TIMEOUT_MS,
  MAX_BASH_TIMEOUT_MS,
  type ForegroundBashPromotionTarget,
  type WorkspaceTool,
  type WorkspaceToolContext,
  type WorkspaceToolOutput
} from "../tools/workspaceTools.ts"
import {
  makeTimeoutError,
  resolveEffectiveToolTimeout,
  type DeadlineTracker,
  type TurnTimeoutPolicy
} from "../providers/streamTimeout.ts"
import {
  EngineTurnEvent,
  makeAgentId,
  makeToolCallId,
  type EngineChatMessage,
  type EngineFileDiff,
  type EngineImageAttachment,
  type EngineProvenance,
  type EngineToolCall,
  type EngineUsage,
  type TurnId
} from "./contracts.ts"
import {
  PsionicHookBlockedError,
  PsionicPolicyDeniedError,
  PsionicProviderStreamError,
  PsionicStreamTimeoutError
} from "./errors.ts"
import type { GoalServiceShape } from "./goalStore.ts"
import type { HookRunnerServiceShape } from "./HookRunnerService.ts"
import type {
  EngineApprovalDecision,
  EngineApprovalRequest,
  PermissionServiceShape
} from "./PermissionService.ts"
import type { SessionRunnerShape } from "./SessionRunner.ts"
import type {
  StreamingToolExecutionInput,
  StreamingToolExecutionOutcome
} from "./StreamingToolExecutor.ts"
import type { TaskRuntime } from "./TaskRuntimeService.ts"
import type {
  ProvenanceEscalationSink,
  ToolPipelineShape,
  VerifyFilePreconditionAndSnapshotResult
} from "./ToolPipeline.ts"
import {
  ENGINE_CALL_DYNAMIC_TOOL_NAME,
  type TurnContextBuilderShape
} from "./TurnContextBuilder.ts"
import type { TurnSnapshotStore } from "./TurnSnapshotsService.ts"
import {
  isAuthoritativeVerificationCheckCommand,
  isVerifyReadOnlyBashCheckCommand
} from "./verifyBashClassifier.ts"

export const DEFAULT_MAX_ENGINE_ROUNDS = Number.POSITIVE_INFINITY
export const DEFAULT_ENGINE_SPILL_CHAR_LIMIT = 40_000

export interface EngineSteerItem {
  readonly prompt: string
  readonly images?: ReadonlyArray<EngineImageAttachment> | undefined
}

export interface EngineTurnExecutionInput {
  readonly sessionId: string
  readonly turnNumber: number
  readonly userPrompt: string
  readonly userPromptProvenance?: EngineProvenance | undefined
  readonly isSubagentTurn?: boolean | undefined
  readonly parentSnapshotTurnNumber?: number | undefined
  readonly taintedToolCallIds?: ReadonlySet<string> | undefined
  readonly untrustedWorkspace?: boolean | undefined
  readonly disableEngineMicroCompact?: boolean | undefined
  readonly enforceReadBeforeEdit?: boolean | undefined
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

export function summarizeBashStartVerb(rawArgs: string, fallbackSummary: string): string {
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

export function resolveConfiguredBashTimeoutMs(rawArgs: string): number {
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

export function extractMutatedFilePath(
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

export function computeSimpleEngineFileDiff(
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

export interface ExecutedEngineToolRecord {
  readonly call: EngineToolCall
  readonly output: WorkspaceToolOutput
  readonly messageContent: string
  readonly mutated: boolean
}

export const STREAM_INTERRUPTION_NUDGE =
  "[Stream Interruption Recovery] Your previous response stream ended abruptly before completion. Continue the task concisely without repeating completed work."

export const isContextOverflowMessage = (msg: string): boolean =>
  /context[_\s-]?length|maximum context|too many tokens|prompt is too long|exceeds.*context/i.test(
    msg
  )


export interface RoundExecuteToolDeps {
  readonly input: EngineTurnExecutionInput
  readonly turnId: TurnId
  readonly round: number
  readonly effectiveSnapshotTurn: number
  readonly toolMap: ReadonlyMap<string, WorkspaceTool>
  readonly deferredCandidates: ReadonlyArray<WorkspaceTool>
  readonly workingMessages: ReadonlyArray<EngineChatMessage>
  readonly fileStateCache: FileStateCache
  readonly ownedWatchdog: ShellOutputWatchdog
  readonly stepTracker: DeadlineTracker | undefined
  readonly totalTracker: DeadlineTracker | undefined
  readonly toolPipeline: ToolPipelineShape
  readonly contextBuilder: TurnContextBuilderShape
  readonly hooks: HookRunnerServiceShape
  readonly permissions: PermissionServiceShape
  readonly snapshots: TurnSnapshotStore
  readonly taskRuntime: TaskRuntime
  readonly runner: SessionRunnerShape
  readonly goalSvcOpt: Option.Option<GoalServiceShape>
  readonly onTurnLevelTimeout: (err: PsionicStreamTimeoutError) => void
}

export function makeRoundExecuteToolEffect(
  deps: RoundExecuteToolDeps
): (
  execIn: StreamingToolExecutionInput<EngineToolCall, EngineTurnEvent>
) => Effect.Effect<StreamingToolExecutionOutcome<ExecutedEngineToolRecord, EngineTurnEvent>> {
  const {
    input,
    turnId,
    round,
    effectiveSnapshotTurn,
    toolMap,
    deferredCandidates,
    workingMessages,
    fileStateCache,
    ownedWatchdog,
    stepTracker,
    totalTracker,
    toolPipeline,
    contextBuilder,
    hooks,
    permissions,
    snapshots,
    taskRuntime,
    runner,
    goalSvcOpt
  } = deps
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

                    const outerResolvedTool = repairedOuter.resolvedTool
                    const unwrapped = contextBuilder.unwrapToolTarget({
                      call: {
                        id: execIn.call.id,
                        name: repairedOuter.resolvedToolName,
                        arguments: repairedOuter.effectiveRawArgs
                      },
                      tool: outerResolvedTool,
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
                            turnNumber: effectiveSnapshotTurn,
                            fileStateCache,
                            turnSnapshots: snapshots,
                            additionalDirs: input.additionalDirs,
                            confineWorkspace: input.confineWorkspace,
                            enforceReadBeforeEdit: input.enforceReadBeforeEdit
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
                          const envSandboxNet =
                            process.env["PSIONIC_SANDBOX_NET"]?.trim() ||
                            process.env["OA_SANDBOX_NETWORK"]?.trim()
                          const forceHostSandbox =
                            input.untrustedWorkspace === true ||
                            envSandboxNet === "isolated" ||
                            process.env["OA_ENABLE_HOST_SANDBOX"] === "1"
                          const enableShellShims = !isShellShimsDisabledByEnv(process.env)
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
                              enabled: forceHostSandbox,
                              enableShellShims,
                              ...(envSandboxNet === "isolated" || input.untrustedWorkspace === true
                                ? {
                                    sandboxNetworkPolicy: "isolated" as const,
                                    sandboxNetwork: "isolated" as const
                                  }
                                : {}),
                              ...(input.untrustedWorkspace === true
                                ? { untrustedWorkspace: true }
                                : {})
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

                          const useOuterDynamicWrapper =
                            unwrapped.unwrappedFromDynamic &&
                            outerResolvedTool.name === ENGINE_CALL_DYNAMIC_TOOL_NAME &&
                            !deferredCandidates.includes(unwrapped.effectiveTool) &&
                            (targetRepaired === undefined || targetRepaired.repairs.length === 0) &&
                            auth.rawArgs === unwrapped.effectiveRawArgs
                          const targetExecTool = useOuterDynamicWrapper
                            ? outerResolvedTool
                            : unwrapped.effectiveTool
                          const rawCallPayload = useOuterDynamicWrapper
                            ? repairedOuter.effectiveRawArgs
                            : auth.rawArgs
                          const effectiveCeiling = yield* resolveEffectiveToolTimeout({
                            policy: input.timeout,
                            toolName: unwrapped.effectiveName,
                            stepTracker,
                            totalTracker
                          })
                          const rawExecEffect = targetExecTool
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
                              deps.onTurnLevelTimeout(makeTimeoutError({
                                dimension: effectiveCeiling.dimension,
                                budgetMs: effectiveCeiling.budgetMs,
                                round: round + 1,
                                toolName: unwrapped.effectiveName
                              }))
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
                                deps.onTurnLevelTimeout(makeTimeoutError({
                                  dimension: effectiveCeiling.dimension,
                                  budgetMs: effectiveCeiling.budgetMs,
                                  round: round + 1,
                                  toolName: unwrapped.effectiveName
                                }))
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

                          // Synchronize FileStateCache on plugin/guest-VM/host reads & writes (`PBD-06`)
                          if (
                            normalizedOut.ok &&
                            (unwrapped.effectiveName === "read" ||
                              unwrapped.effectiveName === "notebook_read")
                          ) {
                            try {
                              const parsedRead = JSON.parse(auth.rawArgs || "{}") as Record<
                                string,
                                unknown
                              >
                              const rawReadTarget = [
                                "filePath",
                                "file_path",
                                "path",
                                "notebook_path",
                                "notebookPath"
                              ]
                                .map((k) => parsedRead[k])
                                .find((v): v is string => typeof v === "string" && v.trim().length > 0)
                              if (rawReadTarget) {
                                const resolvedReadPath = resolveToolPath(
                                  input.cwd,
                                  rawReadTarget.trim(),
                                  Boolean(input.confineWorkspace),
                                  input.additionalDirs && input.additionalDirs.length > 0
                                    ? [input.cwd, ...input.additionalDirs]
                                    : undefined
                                )
                                fileStateCache.recordVirtualRead(resolvedReadPath)
                                if (fs.existsSync(resolvedReadPath)) {
                                  const st = fs.statSync(resolvedReadPath)
                                  if (st.isFile()) {
                                    const buf = fs.readFileSync(resolvedReadPath)
                                    const freshness = fileStateCache.checkFreshness(
                                      resolvedReadPath,
                                      st,
                                      buf
                                    )
                                    if (freshness.status !== "fresh") {
                                      fileStateCache.recordRead({
                                        path: resolvedReadPath,
                                        ...(st.dev > 0 ? { dev: st.dev } : {}),
                                        ...(st.ino > 0 ? { ino: st.ino } : {}),
                                        mtimeMs: st.mtimeMs,
                                        size: st.size,
                                        offset: undefined,
                                        limit: undefined,
                                        isPartialView: false,
                                        contentHash: computeFileContentHash(buf),
                                        byteLength: buf.byteLength
                                      })
                                      fileStateCache.recordTextSnapshot(resolvedReadPath, buf)
                                    }
                                  }
                                }
                              }
                            } catch (readCacheErr) {
                              void readCacheErr
                            }
                          }

                          let fileDiff: EngineFileDiff | undefined
                          const allMutatedPaths =
                            auth.precondition.resolvedPaths ??
                            (mutatedPath !== undefined ? [mutatedPath] : [])
                          const allPendingSnaps =
                            auth.precondition.pendingNewFileSnapshots ??
                            (pendingNewSnap !== undefined ? [pendingNewSnap] : [])
                          if (normalizedOut.ok && allMutatedPaths.length > 0) {
                            for (const snapToCommit of allPendingSnaps) {
                              snapshots.commitPreEditSnapshot(effectiveSnapshotTurn, snapToCommit)
                            }
                            for (const mp of allMutatedPaths) {
                              try {
                                if (fs.existsSync(mp)) {
                                  const st = fs.statSync(mp)
                                  if (st.isFile()) {
                                    const buf = fs.readFileSync(mp)
                                    if (fileStateCache.checkFreshness(mp, st, buf).status !== "fresh") {
                                      fileStateCache.recordWrite({
                                        path: mp,
                                        ...(st.dev > 0 ? { dev: st.dev } : {}),
                                        ...(st.ino > 0 ? { ino: st.ino } : {}),
                                        mtimeMs: st.mtimeMs,
                                        size: st.size,
                                        contentHash: computeFileContentHash(buf),
                                        byteLength: buf.byteLength,
                                        lastOp: unwrapped.effectiveName === "write" ? "write" : "edit"
                                      })
                                      fileStateCache.recordTextSnapshot(mp, buf)
                                    }
                                  }
                                } else if (unwrapped.effectiveName === "patch") {
                                  fileStateCache.delete(mp)
                                } else {
                                  fileStateCache.recordVirtualRead(mp)
                                }
                              } catch (writeCacheErr) {
                                void writeCacheErr
                              }
                              if (Option.isSome(goalSvcOpt)) {
                                const relMp = path.relative(input.cwd, mp)
                                goalSvcOpt.value.recordFileMutation(
                                  relMp.startsWith("..") ? mp : relMp
                                )
                              }
                            }
                            const primaryMutated = allMutatedPaths[0]!
                            let postText: string | undefined
                            try {
                              if (fs.existsSync(primaryMutated)) {
                                postText = fs.readFileSync(primaryMutated, "utf8")
                              }
                            } catch {
                              postText = undefined
                            }
                            const relFile = path.relative(input.cwd, primaryMutated)
                            fileDiff = computeSimpleEngineFileDiff(
                              relFile.startsWith("..") ? primaryMutated : relFile,
                              preEditText,
                              postText
                            )
                          }

                          if (
                            Option.isSome(goalSvcOpt) &&
                            (unwrapped.effectiveName === "bash" || unwrapped.effectiveName === "shell") &&
                            !/^backgrounded \(/i.test(normalizedOut.preview)
                          ) {
                            try {
                              const parsedBash = JSON.parse(auth.rawArgs || "{}") as Record<
                                string,
                                unknown
                              >
                              const runInBg =
                                parsedBash["run_in_background"] === true ||
                                parsedBash["runInBackground"] === true ||
                                parsedBash["background"] === true
                              const bashCmd =
                                typeof parsedBash["command"] === "string"
                                  ? parsedBash["command"].trim()
                                  : typeof parsedBash["cmd"] === "string"
                                    ? parsedBash["cmd"].trim()
                                    : ""
                              if (bashCmd.length > 0 && !runInBg) {
                                const verifyClass = isVerifyReadOnlyBashCheckCommand(bashCmd)
                                const activeGoal = goalSvcOpt.value.getGoal()
                                const matchesDeclaredCheck = Boolean(
                                  activeGoal?.verificationCommands?.some(
                                    (c) => c.trim() === bashCmd
                                  )
                                )
                                if (
                                  !input.isSubagentTurn &&
                                  verifyClass.allowed &&
                                  (isAuthoritativeVerificationCheckCommand(bashCmd) ||
                                    matchesDeclaredCheck)
                                ) {
                                  goalSvcOpt.value.recordCheckReceipt({
                                    command: bashCmd,
                                    output: {
                                      ok: normalizedOut.ok,
                                      exitCode: normalizedOut.ok ? 0 : 1,
                                      stdout: normalizedOut.ok ? normalizedOut.content : "",
                                      stderr: normalizedOut.ok ? "" : normalizedOut.content
                                    },
                                    cwd: input.cwd
                                  })
                                } else if (normalizedOut.ok && !verifyClass.allowed) {
                                  goalSvcOpt.value.recordFileMutation("<bash-mutation>")
                                }
                              }
                            } catch (goalReceiptErr) {
                              void goalReceiptErr
                            }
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
  return executeToolEffect
}
