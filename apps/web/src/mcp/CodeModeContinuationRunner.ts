import { Effect } from "effect"
import {
  computeCanonicalArgsDigest,
  type CodeModeContinuationSignerApi,
  type CodeModeExecutionManager,
  type ExecutionStepOutcome,
  type PauseController,
  type RecordedCodeModeToolStep,
  type ResumeDecision
} from "./CodeModeExecutions.ts"
import { runCodeModeProgram } from "./CodeModeRuntime.ts"
import type { McpAccountContext } from "./OAuthServer.ts"
import {
  toPlainJson,
  type GatewayDescribeInput,
  type GatewayDescribeResult,
  type GatewaySearchInput,
  type GatewaySearchResult,
  type GatewayUnavailableEntry
} from "./ProgressiveGatewaySchemas.ts"

export interface CodeModeCallLogItem {
  readonly path: string
  readonly ok: boolean
  readonly durationMs: number
  readonly error?: string | undefined
}

export interface CodeModeSkillsInputShape {
  readonly namespace?: string | undefined
  readonly name?: string | undefined
  readonly file?: string | undefined
  readonly project_id?: string | undefined
}

export interface CodeModeExecutePayloadData {
  readonly ok: boolean
  readonly status: "completed"
  readonly value?: unknown
  readonly error?: {
    readonly code: string
    readonly kind?: string | undefined
    readonly message: string
    readonly location?: { readonly line: number; readonly column: number } | undefined
    readonly suggestions?: ReadonlyArray<string> | undefined
  } | undefined
  readonly truncated?: boolean | undefined
  readonly outputBytes?: number | undefined
  readonly logs?: ReadonlyArray<string> | undefined
  readonly callLog: ReadonlyArray<CodeModeCallLogItem>
  readonly unavailable: ReadonlyArray<GatewayUnavailableEntry>
}

export interface RunCodeModeWithContinuationDeps<TPayload extends { readonly mode: string }> {
  readonly executionManager: CodeModeExecutionManager<TPayload>
  readonly continuationSigner: CodeModeContinuationSignerApi
  readonly maxOutputBytes: number
  readonly wrapExecuteData: (data: CodeModeExecutePayloadData) => TPayload
  readonly searchImpl: (
    account: McpAccountContext,
    input: GatewaySearchInput
  ) => Effect.Effect<GatewaySearchResult, string>
  readonly describeImpl: (
    account: McpAccountContext,
    input: GatewayDescribeInput
  ) => Effect.Effect<GatewayDescribeResult, string>
  readonly skillsImpl: (
    account: McpAccountContext,
    input: CodeModeSkillsInputShape
  ) => Effect.Effect<unknown, string>
  readonly invokeCatalogTool: (params: {
    readonly account: McpAccountContext
    readonly path: string
    readonly input: Record<string, unknown>
    readonly projectId?: string | undefined
    readonly pause: PauseController
    readonly requireApprovalForWrites?: boolean | undefined
  }) => Effect.Effect<{
    readonly path: string
    readonly ok: boolean
    readonly value?: unknown
    readonly error?: { readonly code: string; readonly message: string } | undefined
    readonly matches?: ReadonlyArray<string> | undefined
    readonly durationMs: number
  }>
}

export interface ExecuteCodeModeProgramInput {
  readonly account: McpAccountContext
  readonly code: string
  readonly projectId?: string | undefined
  readonly timeoutMs: number
  readonly maxSteps?: number | undefined
  readonly maxCalls: number
  readonly requireApprovalForWrites?: boolean | undefined
  readonly approvalTtlMs?: number | undefined
  readonly unavailable: ReadonlyArray<GatewayUnavailableEntry>
  readonly replay?: {
    readonly priorToolResults: ReadonlyArray<RecordedCodeModeToolStep>
    readonly preAnsweredDecisions: ReadonlyArray<ResumeDecision>
  } | undefined
}

export function runCodeModeWithContinuation<TPayload extends { readonly mode: string }>(
  deps: RunCodeModeWithContinuationDeps<TPayload>,
  execInput: ExecuteCodeModeProgramInput
): Effect.Effect<{
  readonly step: ExecutionStepOutcome<TPayload>
  readonly callLog: ReadonlyArray<CodeModeCallLogItem>
}> {
  return Effect.gen(function* () {
    const callLog: Array<CodeModeCallLogItem> = []
    const recordedSteps: Array<RecordedCodeModeToolStep> = []
    const preAnswered = execInput.replay?.preAnsweredDecisions ?? []
    const recordedDecisions: Array<ResumeDecision> = [...preAnswered]
    let callCount = 0
    let preAnsweredCursor = 0

    const wrapPause = (livePause: PauseController): PauseController => ({
      requestApproval: (params) => {
        if (execInput.replay && preAnsweredCursor < preAnswered.length) {
          const dec = preAnswered[preAnsweredCursor]!
          preAnsweredCursor += 1
          if (dec.action === "approve" || dec.action === "accept") {
            return Effect.succeed({ approved: true as const, decision: dec })
          }
          return Effect.succeed({
            approved: false as const,
            code: "approval_denied",
            reason: dec.reason?.trim() || `User denied approval for '${params.invocation.path}'`
          })
        }
        return livePause.requestApproval(params).pipe(
          Effect.tap((res) =>
            Effect.sync(() => {
              if (res.approved) recordedDecisions.push(res.decision)
            })
          )
        )
      },
      requestInput: (params) => {
        if (execInput.replay && preAnsweredCursor < preAnswered.length) {
          const dec = preAnswered[preAnsweredCursor]!
          preAnsweredCursor += 1
          if (dec.action === "accept" || dec.action === "approve") {
            return Effect.succeed({ accepted: true as const, decision: dec })
          }
          return Effect.succeed({
            accepted: false as const,
            code: "input_declined",
            reason:
              dec.reason?.trim() || `User declined input request for '${params.invocation.path}'`
          })
        }
        return livePause.requestInput(params).pipe(
          Effect.tap((res) =>
            Effect.sync(() => {
              if (res.accepted) recordedDecisions.push(res.decision)
            })
          )
        )
      }
    })

    const step = yield* deps.executionManager.runResumable(
      execInput.account.accountId,
      (rawPause) => {
        const pause = wrapPause(rawPause)
        return runCodeModeProgram({
          code: execInput.code,
          timeoutMs: execInput.timeoutMs,
          maxSteps: execInput.maxSteps,
          dispatchTool: (path, rawArgs, _loc) =>
            Effect.gen(function* () {
              const stepIdx = callCount
              callCount += 1
              if (callCount > execInput.maxCalls) {
                return {
                  ok: false as const,
                  error: {
                    code: "budget_exceeded",
                    kind: "ToolCallLimitExceeded" as const,
                    message: `BudgetExceeded: exceeded maxToolCalls (${execInput.maxCalls})`
                  }
                }
              }

              const argsDigest = computeCanonicalArgsDigest(rawArgs)
              if (execInput.replay && stepIdx < execInput.replay.priorToolResults.length) {
                const prior = execInput.replay.priorToolResults[stepIdx]!
                if (prior.path !== path || prior.argsDigest !== argsDigest) {
                  return {
                    ok: false as const,
                    error: {
                      code: "nondeterministic_replay",
                      kind: "ToolFailure" as const,
                      message: `Continuation replay diverged at tool step ${stepIdx + 1}: expected '${prior.path}', observed '${path}'`
                    }
                  }
                }
                callLog.push(prior.callLogEntry)
                recordedSteps.push(prior)
                return prior.result
              }

              const recordAndReturn = (
                callLogEntry: CodeModeCallLogItem,
                result: RecordedCodeModeToolStep["result"]
              ) => {
                callLog.push(callLogEntry)
                recordedSteps.push({ path, argsDigest, result, callLogEntry })
                return result
              }

              const started = Date.now()
              if (path === "search") {
                const res = yield* deps
                  .searchImpl(execInput.account, {
                    ...((rawArgs as Record<string, unknown>) ?? {}),
                    ...(execInput.projectId ? { project_id: execInput.projectId } : {})
                  })
                  .pipe(Effect.result)
                if (res._tag === "Failure") {
                  return recordAndReturn(
                    {
                      path: "search",
                      ok: false,
                      durationMs: Date.now() - started,
                      error: res.failure
                    },
                    {
                      ok: false as const,
                      error: {
                        code: "tool_error",
                        kind: "ToolFailure" as const,
                        message: res.failure
                      }
                    }
                  )
                }
                return recordAndReturn(
                  { path: "search", ok: true, durationMs: Date.now() - started },
                  { ok: true as const, value: res.success }
                )
              }

              if (path === "describe" || path === "search.describe") {
                const res = yield* deps
                  .describeImpl(execInput.account, {
                    paths: Array.isArray((rawArgs as { paths?: unknown })?.paths)
                      ? (rawArgs as { paths: Array<string> }).paths
                      : [],
                    ...(execInput.projectId ? { project_id: execInput.projectId } : {})
                  })
                  .pipe(Effect.result)
                if (res._tag === "Failure") {
                  return recordAndReturn(
                    {
                      path: "describe",
                      ok: false,
                      durationMs: Date.now() - started,
                      error: res.failure
                    },
                    {
                      ok: false as const,
                      error: {
                        code: "tool_error",
                        kind: "ToolFailure" as const,
                        message: res.failure
                      }
                    }
                  )
                }
                return recordAndReturn(
                  { path: "describe", ok: true, durationMs: Date.now() - started },
                  { ok: true as const, value: res.success }
                )
              }

              if (path === "skills") {
                const res = yield* deps
                  .skillsImpl(execInput.account, {
                    ...((rawArgs as Record<string, unknown>) ?? {}),
                    ...(execInput.projectId ? { project_id: execInput.projectId } : {})
                  })
                  .pipe(Effect.result)
                if (res._tag === "Failure") {
                  return recordAndReturn(
                    {
                      path: "skills",
                      ok: false,
                      durationMs: Date.now() - started,
                      error: res.failure
                    },
                    {
                      ok: false as const,
                      error: {
                        code: "tool_error",
                        kind: "ToolFailure" as const,
                        message: res.failure
                      }
                    }
                  )
                }
                return recordAndReturn(
                  { path: "skills", ok: true, durationMs: Date.now() - started },
                  { ok: true as const, value: res.success }
                )
              }

              const outcome = yield* deps.invokeCatalogTool({
                account: execInput.account,
                path,
                input:
                  rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)
                    ? (rawArgs as Record<string, unknown>)
                    : {},
                projectId: execInput.projectId,
                pause,
                requireApprovalForWrites: execInput.requireApprovalForWrites
              })
              const entryLog: CodeModeCallLogItem = {
                path: outcome.path,
                ok: outcome.ok,
                durationMs: outcome.durationMs,
                ...(outcome.error
                  ? { error: `${outcome.error.code}: ${outcome.error.message}` }
                  : {})
              }
              if (!outcome.ok) {
                return recordAndReturn(entryLog, {
                  ok: false as const,
                  error: {
                    code: outcome.error?.code ?? "tool_error",
                    kind:
                      outcome.error?.code === "unknown_tool"
                        ? ("UnknownTool" as const)
                        : ("ToolFailure" as const),
                    message: `${outcome.error?.code ?? "tool_error"}: ${outcome.error?.message ?? "Tool call failed"}`,
                    ...(outcome.matches ? { suggestions: outcome.matches } : {})
                  }
                })
              }
              return recordAndReturn(entryLog, { ok: true as const, value: outcome.value })
            })
        }).pipe(
          Effect.map((runRes): TPayload => {
            if (!runRes.ok) {
              return deps.wrapExecuteData({
                ok: false,
                status: "completed",
                error: {
                  code: runRes.diagnostic.code,
                  kind: runRes.diagnostic.kind,
                  message: runRes.diagnostic.message,
                  ...(runRes.diagnostic.location ? { location: runRes.diagnostic.location } : {}),
                  ...(runRes.diagnostic.suggestions
                    ? { suggestions: [...runRes.diagnostic.suggestions] }
                    : {})
                },
                ...(runRes.logs.length > 0 ? { logs: [...runRes.logs] } : {}),
                callLog: [...callLog],
                unavailable: [...execInput.unavailable]
              })
            }
            const plain = toPlainJson(runRes.value ?? null)
            const serialized = JSON.stringify(plain) ?? "null"
            const outputBytes = Buffer.byteLength(serialized, "utf8")
            if (outputBytes > deps.maxOutputBytes) {
              const head = serialized.slice(0, deps.maxOutputBytes - 128)
              return deps.wrapExecuteData({
                ok: true,
                status: "completed",
                value: `${head}… [truncated ${outputBytes} bytes to ${deps.maxOutputBytes} byte budget]`,
                truncated: true,
                outputBytes,
                ...(runRes.logs.length > 0 ? { logs: [...runRes.logs] } : {}),
                callLog: [...callLog],
                unavailable: [...execInput.unavailable]
              })
            }
            return deps.wrapExecuteData({
              ok: true,
              status: "completed",
              value: plain,
              truncated: false,
              outputBytes,
              ...(runRes.logs.length > 0 ? { logs: [...runRes.logs] } : {}),
              callLog: [...callLog],
              unavailable: [...execInput.unavailable]
            })
          })
        )
      },
      execInput.approvalTtlMs,
      {
        mintContinuationToken: (pauseEvent) =>
          deps.continuationSigner.signContinuation({
            accountId: execInput.account.accountId,
            requestId: pauseEvent.requestId,
            expiresAtMs: pauseEvent.expiresAt,
            code: execInput.code,
            ...(execInput.projectId ? { projectId: execInput.projectId } : {}),
            timeoutMs: execInput.timeoutMs,
            ...(execInput.maxSteps !== undefined ? { maxSteps: execInput.maxSteps } : {}),
            maxToolCalls: execInput.maxCalls,
            ...(execInput.requireApprovalForWrites !== undefined
              ? { requireApprovalForWrites: execInput.requireApprovalForWrites }
              : {}),
            pendingStatus: pauseEvent.status,
            pendingPath: pauseEvent.invocation.path,
            ...(pauseEvent.elicitation.requestState
              ? { pendingRequestState: pauseEvent.elicitation.requestState }
              : {}),
            priorToolResults: [...recordedSteps],
            answeredDecisions: [...recordedDecisions]
          })
      }
    )

    return { step, callLog }
  })
}
