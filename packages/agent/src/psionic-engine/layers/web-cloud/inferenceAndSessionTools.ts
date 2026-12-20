import fsp from "node:fs/promises"
import path from "node:path"
import * as Cause from "effect/Cause"
import * as Clock from "effect/Clock"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import {
  HttpClient
} from "effect/http"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Queue from "effect/Queue"
import * as Stream from "effect/Stream"
import { computeInferenceCostMicros } from "@openagentsinc/shared/credits.ts"
import type {
  TodoItem,
  WorkerContextUsage,
  WorkerEvent
} from "@openagentsinc/shared/wire.ts"
import {
  formatStreamTruncationRecoveryReminder,
  isTruncatedStreamError
} from "../../../harness/prefixFingerprint.ts"
import { estimateTextTokens } from "../../../oaHarnessCore.ts"
import type * as ModelRetry from "../../../providers/modelRetry.ts"
import {
  createWorkspaceTools,
  type ToolWireDefinition,
  type WorkspaceTool,
  type WorkspaceToolContext,
  type WorkspaceToolOutput
} from "../../../tools/workspaceTools.ts"
import {
  InferenceProviderRegistry,
  ProviderRoundStreamEvent,
  PsionicProviderStreamError,
  type EngineChatMessage,
  type EngineInferenceStreamRequest,
  type EnginePermissionMode,
  type InferenceProviderRegistryShape,
  type SubagentServiceShape
} from "../../index.ts"
import {
  computeStructuredFileDiff,
  decodeJsonRecordOption,
  DEFAULT_CLOUD_CONTEXT_LIMIT_TOKENS,
  MAX_DIFF_SNAPSHOT_BYTES,
  normalizeCloudModelRoute,
  SANDBOX_LOOPBACK_ENV_ALLOWLIST,
  type SandboxLoopbackProxyClient,
  type VertexTokenManager,
  type WebCloudInferenceConfig
} from "./authAndLoopback.ts"
import {
  streamCloudInferenceRound,
  type CloudChatMessage,
  type CloudRoundStreamEvent
} from "./cloudSseStream.ts"
import {
  buildSessionExtraTools,
  createSessionBackgroundJobManager
} from "./sandboxTools.ts"


export const parseBashExitAndTimeout = (
  content: string,
  preview: string,
  ok: boolean
): { readonly exit: number; readonly timedOut: boolean } => {
  const firstLine = content.split(/\r?\n/)[0]?.trim() ?? ""
  const timedOut = /^timed out after/i.test(firstLine) || /^timed out/i.test(preview.trim())
  const exitMatch =
    /^exit\s+(\d+)\b/i.exec(preview.trim()) ?? /^exit\s+(\d+)\b/i.exec(firstLine)
  const exit =
    exitMatch?.[1] !== undefined ? Number.parseInt(exitMatch[1], 10) : ok ? 0 : timedOut ? 124 : 1
  return { exit, timedOut }
}

export const readUtf8SnapshotIfSmall = async (absPath: string): Promise<string | null> => {
  try {
    const stat = await fsp.stat(absPath)
    if (!stat.isFile() || stat.size > MAX_DIFF_SNAPSHOT_BYTES) return null
    return await fsp.readFile(absPath, "utf8")
  } catch {
    return null
  }
}

export const mapWebPermissionModeToEngine = (rawMode: string): EnginePermissionMode => {
  const lower = rawMode.trim().toLowerCase()
  if (lower === "bypass" || lower === "auto" || lower === "full-auto" || lower === "bypasspermissions") {
    return "bypassPermissions"
  }
  if (lower === "accept-edits" || lower === "acceptedits" || lower === "accept_edits") {
    return "acceptEdits"
  }
  if (lower === "dont-ask" || lower === "dontask" || lower === "dont_ask") {
    return "dontAsk"
  }
  return "ask"
}

export const engineMessagesToCloudMessages = (
  systemPrompt: string | undefined,
  messages: ReadonlyArray<EngineChatMessage>
): Array<CloudChatMessage> => {
  const out: Array<CloudChatMessage> = []
  if (systemPrompt && systemPrompt.trim().length > 0) {
    out.push({ role: "system", content: systemPrompt })
  }
  for (const msg of messages) {
    switch (msg.role) {
      case "system": {
        if (msg.content.trim().length > 0) {
          out.push({ role: "system", content: msg.content })
        }
        break
      }
      case "user": {
        if (msg.images && msg.images.length > 0) {
          const parts: Array<
            | { readonly type: "text"; readonly text: string }
            | { readonly type: "image_url"; readonly image_url: { readonly url: string } }
          > = [{ type: "text", text: msg.content }]
          for (const img of msg.images) {
            const url = img.base64Data.startsWith("data:")
              ? img.base64Data
              : `data:${img.mediaType};base64,${img.base64Data}`
            parts.push({ type: "image_url", image_url: { url } })
          }
          out.push({ role: "user", content: parts })
        } else {
          out.push({ role: "user", content: msg.content })
        }
        break
      }
      case "assistant": {
        if (msg.toolCalls && msg.toolCalls.length > 0) {
          out.push({
            role: "assistant",
            content: msg.content.length > 0 ? msg.content : null,
            ...(msg.reasoningContent && msg.reasoningContent.length > 0
              ? { reasoning_content: msg.reasoningContent }
              : {}),
            tool_calls: msg.toolCalls.map((tc) => ({
              id: tc.id,
              type: "function" as const,
              function: { name: tc.name, arguments: tc.arguments }
            }))
          })
        } else {
          out.push({
            role: "assistant",
            content: msg.content,
            ...(msg.reasoningContent && msg.reasoningContent.length > 0
              ? { reasoning_content: msg.reasoningContent }
              : {})
          })
        }
        break
      }
      case "tool": {
        out.push({
          role: "tool",
          tool_call_id: msg.toolCallId ?? "call_0",
          name: msg.toolName ?? "tool",
          content: msg.content
        })
        break
      }
    }
  }
  return out
}

export interface WebCloudInferenceOptions {
  readonly parentSessionId: string
  readonly getInferenceConfig: () => WebCloudInferenceConfig
  readonly getAuthHeader: () => string | null
  readonly getBillingTeamId: () => string | null
  readonly requireAuth: boolean
  readonly vertexTokenManager: VertexTokenManager | null
  readonly httpClient: HttpClient.HttpClient
  readonly retryOptions?: ModelRetry.ModelRetryPolicyOptions | undefined
  readonly getTurnZdr: () => boolean
  readonly emitParentWorkerEvent: (event: WorkerEvent) => Effect.Effect<void>
  readonly recordParentTelemetry?:
    | ((roundInfo: {
        readonly wireModel: string
        readonly inputTokens: number
        readonly outputTokens: number
        readonly cachedInputTokens: number
      }) => Effect.Effect<void>)
    | undefined
}

/**
 * Thin `InferenceProviderRegistryShape` adapter over `streamCloudInferenceRound` (`#14899` Slice 5).
 * Drives both parent turns and `SubagentService` child turns through `TurnLoopService`.
 */
export const makeWebCloudInferenceProvider = (
  opts: WebCloudInferenceOptions
): InferenceProviderRegistryShape => ({
  streamRaw: (streamReq: EngineInferenceStreamRequest) =>
    streamCloudInferenceRound({
      sessionId: streamReq.sessionId,
      turnId: streamReq.turnId,
      rawModel: streamReq.model,
      zdr: opts.getTurnZdr(),
      messages: streamReq.messages as ReadonlyArray<CloudChatMessage>,
      tools: (streamReq.tools ?? []) as ReadonlyArray<ToolWireDefinition>,
      signal: streamReq.signal,
      getInferenceConfig: opts.getInferenceConfig,
      getAuthHeader: opts.getAuthHeader,
      getBillingTeamId: opts.getBillingTeamId,
      requireAuth: opts.requireAuth,
      vertexTokenManager: opts.vertexTokenManager,
      httpClient: opts.httpClient,
      retryOptions: opts.retryOptions
    }),
  streamRound: (streamReq: EngineInferenceStreamRequest) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const isParent = streamReq.sessionId === opts.parentSessionId
        const turnZdr = opts.getTurnZdr()
        const wireTools = (streamReq.tools ?? []) as ReadonlyArray<ToolWireDefinition>
        const engineMsgs = streamReq.messages as ReadonlyArray<EngineChatMessage>
        const cloudMessages = engineMessagesToCloudMessages(streamReq.systemPrompt, engineMsgs)

        const systemTokens = estimateTextTokens((streamReq.systemPrompt ?? "").length)
        const toolTokens = estimateTextTokens(JSON.stringify(wireTools).length)
        const historyTokens = estimateTextTokens(JSON.stringify(engineMsgs).length)

        const queue = yield* Queue.unbounded<
          ProviderRoundStreamEvent,
          PsionicProviderStreamError | Cause.Done
        >()

        const pump = Effect.gen(function* () {
          if (isParent) {
            const initialContextSnapshot: WorkerContextUsage = {
              usedTokens: systemTokens + toolTokens + historyTokens,
              limitTokens: DEFAULT_CLOUD_CONTEXT_LIMIT_TOKENS,
              systemTokens,
              toolTokens,
              historyTokens
            }
            yield* opts.emitParentWorkerEvent({ kind: "context_usage", ...initialContextSnapshot })
          }

          let roundDone: Extract<CloudRoundStreamEvent, { readonly _tag: "RoundDone" }> | undefined
          const requestMessages = [...cloudMessages]

          for (let streamAttempt = 0; ; streamAttempt += 1) {
            let attemptDone:
              | Extract<CloudRoundStreamEvent, { readonly _tag: "RoundDone" }>
              | undefined
            const streamExit = yield* streamCloudInferenceRound({
              sessionId: streamReq.sessionId,
              turnId: streamReq.turnId,
              rawModel: streamReq.model,
              zdr: turnZdr,
              messages: requestMessages,
              tools: wireTools,
              signal: streamReq.signal,
              getInferenceConfig: opts.getInferenceConfig,
              getAuthHeader: opts.getAuthHeader,
              getBillingTeamId: opts.getBillingTeamId,
              requireAuth: opts.requireAuth,
              vertexTokenManager: opts.vertexTokenManager,
              httpClient: opts.httpClient,
              retryOptions: opts.retryOptions
            }).pipe(
              Stream.runForEach((ev) =>
                Effect.gen(function* () {
                  switch (ev._tag) {
                    case "Phase": {
                      if (isParent) {
                        yield* opts.emitParentWorkerEvent({
                          kind: "phase",
                          phase: ev.phase,
                          label: ev.label,
                          ...(ev.detail !== undefined ? { detail: ev.detail } : {})
                        })
                      }
                      Queue.offerUnsafe(
                        queue,
                        ProviderRoundStreamEvent.cases.Phase.make({
                          phase: ev.phase,
                          ...(ev.detail !== undefined ? { detail: ev.detail } : {})
                        })
                      )
                      break
                    }
                    case "ThoughtDelta": {
                      if (isParent) {
                        yield* opts.emitParentWorkerEvent({ kind: "thought", text: ev.text })
                      }
                      Queue.offerUnsafe(
                        queue,
                        ProviderRoundStreamEvent.cases.ReasoningDelta.make({ text: ev.text })
                      )
                      break
                    }
                    case "TextDelta": {
                      if (isParent) {
                        yield* opts.emitParentWorkerEvent({ kind: "reply", text: ev.text })
                      }
                      Queue.offerUnsafe(
                        queue,
                        ProviderRoundStreamEvent.cases.Delta.make({ text: ev.text })
                      )
                      break
                    }
                    case "ToolCallDraft": {
                      Queue.offerUnsafe(
                        queue,
                        ProviderRoundStreamEvent.cases.ToolCallDraft.make({
                          id: `call_draft_${ev.index}`,
                          name: ev.name,
                          argumentsLength: ev.partialArgs
                            ? JSON.stringify(ev.partialArgs).length
                            : 0
                        })
                      )
                      break
                    }
                    case "RoundDone": {
                      attemptDone = ev
                      break
                    }
                  }
                })
              ),
              Effect.exit
            )

            if (Exit.isSuccess(streamExit)) {
              roundDone = attemptDone
              break
            }
            const sq = Cause.squash(streamExit.cause)
            const sqMsg = sq instanceof Error ? sq.message : String(sq)
            if (
              !streamReq.signal?.aborted &&
              streamAttempt < 2 &&
              isTruncatedStreamError(sqMsg)
            ) {
              const lastReqMsg = requestMessages[requestMessages.length - 1]
              const existingJson = JSON.stringify(lastReqMsg ?? "")
              if (!existingJson.includes("[Stream Truncation Recovery]")) {
                requestMessages.push({
                  role: "user",
                  content: formatStreamTruncationRecoveryReminder()
                })
              }
              continue
            }
            return yield* Effect.failCause(streamExit.cause)
          }

          if (!roundDone) {
            Queue.offerUnsafe(
              queue,
              ProviderRoundStreamEvent.cases.Done.make({
                text: "",
                toolCalls: [],
                finishReason: "stop"
              })
            )
            return
          }

          const rInput =
            roundDone.inputTokens > 0
              ? roundDone.inputTokens
              : systemTokens + toolTokens + historyTokens
          const rOutput = roundDone.outputTokens
          const roundRoute = normalizeCloudModelRoute(streamReq.model, { zdr: turnZdr })
          const costUsdMicros = computeInferenceCostMicros({
            model: roundRoute.wireModel,
            inputTokens: rInput,
            outputTokens: rOutput + roundDone.reasoningTokens,
            cachedInputTokens: roundDone.cacheReadTokens
          })

          if (isParent) {
            yield* opts.emitParentWorkerEvent({
              kind: "stats",
              ttftMs: roundDone.ttftMs,
              decodeMs: roundDone.decodeMs,
              outputTokens: rOutput,
              inputTokens: rInput,
              ...(roundDone.cacheReadTokens > 0
                ? { cacheReadTokens: roundDone.cacheReadTokens }
                : {}),
              ...(roundDone.cacheWriteTokens > 0
                ? { cacheWriteTokens: roundDone.cacheWriteTokens }
                : {}),
              ...(roundDone.reasoningTokens > 0
                ? { reasoningTokens: roundDone.reasoningTokens }
                : {}),
              ...(costUsdMicros > 0 ? { costUsdMicros } : {})
            })
            yield* opts.emitParentWorkerEvent({
              kind: "context_usage",
              usedTokens: rInput + rOutput,
              limitTokens: DEFAULT_CLOUD_CONTEXT_LIMIT_TOKENS,
              systemTokens,
              toolTokens,
              historyTokens,
              ...(roundDone.cacheReadTokens > 0
                ? { cachedTokens: roundDone.cacheReadTokens }
                : {})
            })
            if (opts.recordParentTelemetry) {
              yield* opts.recordParentTelemetry({
                wireModel: roundRoute.wireModel,
                inputTokens: rInput,
                outputTokens: rOutput,
                cachedInputTokens: roundDone.cacheReadTokens
              })
            }
          }

          Queue.offerUnsafe(
            queue,
            ProviderRoundStreamEvent.cases.Done.make({
              text: roundDone.text,
              ...(roundDone.reasoning.length > 0 ? { reasoningText: roundDone.reasoning } : {}),
              toolCalls: roundDone.toolCalls.map((tc) => ({
                id: tc.id,
                name: tc.name,
                arguments: tc.arguments,
                callType: "function" as const
              })),
              usage: {
                inputTokens: rInput,
                outputTokens: rOutput,
                ...(roundDone.cacheReadTokens > 0
                  ? { cachedInputTokens: roundDone.cacheReadTokens }
                  : {})
              },
              metrics: {
                ttftMs: roundDone.ttftMs,
                totalMs: roundDone.ttftMs + roundDone.decodeMs,
                finishReason: roundDone.toolCalls.length > 0 ? "tool_calls" : "stop"
              },
              finishReason: roundDone.toolCalls.length > 0 ? "tool_calls" : "stop"
            })
          )
        })

        yield* Effect.forkScoped(
          pump.pipe(
            Effect.matchCauseEffect({
              onFailure: (cause) =>
                Effect.sync(() => {
                  Queue.failCauseUnsafe(queue, cause)
                }),
              onSuccess: () =>
                Effect.sync(() => {
                  Queue.endUnsafe(queue)
                })
            })
          )
        )

        return Stream.fromQueue(queue)
      })
    ),
  prewarmPrefix: () => Effect.void,
  abortPrewarm: () => Effect.void
})

export const makeWebCloudInferenceLayer = (
  opts: WebCloudInferenceOptions
): Layer.Layer<InferenceProviderRegistry> =>
  Layer.succeed(InferenceProviderRegistry, makeWebCloudInferenceProvider(opts))

export interface WebSandboxToolsOptions {
  readonly sessionId: string
  readonly getActiveCwd: () => string
  readonly setActiveCwd: (next: string) => void
  readonly getModel: () => string
  readonly getBaseUrl: () => string
  readonly confineWorkspace: boolean
  readonly loopbackProxy: SandboxLoopbackProxyClient
  readonly bgJobs: ReturnType<typeof createSessionBackgroundJobManager>
  readonly getTodos: () => ReadonlyArray<TodoItem>
  readonly setTodos: (todos: ReadonlyArray<TodoItem>) => Effect.Effect<void>
  readonly subagents: SubagentServiceShape
  readonly emitWorkerEvent: (event: WorkerEvent) => Effect.Effect<void>
  readonly requestQuestionApproval: (input: {
    readonly title: string
    readonly question: string
    readonly options: ReadonlyArray<string>
    readonly rawArgs: string
  }) => Effect.Effect<WorkspaceToolOutput>
  readonly ensureAskEmitted: (callKey: string, command: string) => Effect.Effect<void>
}

export class WebSandboxToolsService extends Context.Service<
  WebSandboxToolsService,
  { readonly tools: ReadonlyArray<WorkspaceTool> }
>()("@openagentsinc/agent/psionic-engine/layers/WebSandboxToolsService") {}

/**
 * Thin `WorkspaceTool` adapter layer for Web & Linux Cloud Sandboxes (`#14899` Slice 5).
 * Delegates `task` directly to `PsionicEngine` `SubagentService` (`TurnLoopService`) and
 * projects `ask`, `view`, `command`, `diff`, `todos`, and `subagent` `WorkerEvent`s losslessly.
 */
export const buildWebSandboxSessionTools = (
  opts: WebSandboxToolsOptions
): ReadonlyArray<WorkspaceTool> => {
  let subagentSeq = 0
  const envAllowlist = opts.loopbackProxy.hasAnyEndpoint
    ? SANDBOX_LOOPBACK_ENV_ALLOWLIST
    : undefined

  const baseTools = createWorkspaceTools({
    confineWorkspace: opts.confineWorkspace,
    ...(envAllowlist !== undefined ? { envAllowlist } : {})
  })

  const extraTools = buildSessionExtraTools({
    getTodos: opts.getTodos,
    setTodos: opts.setTodos,
    bgJobs: opts.bgJobs,
    loopbackProxy: opts.loopbackProxy,
    askQuestion: opts.requestQuestionApproval,
    runSubagent: (subReq) =>
      Effect.gen(function* () {
        subagentSeq += 1
        const subId = `sub_${opts.sessionId}_${subagentSeq}`
        const startedAtMs = yield* Clock.currentTimeMillis
        const cwd = opts.getActiveCwd()
        const isReadOnlySub = subReq.agent === "explore" || subReq.agent === "plan"
        const subTools = createWorkspaceTools({
          readOnly: isReadOnlySub,
          confineWorkspace: opts.confineWorkspace,
          ...(envAllowlist !== undefined ? { envAllowlist } : {})
        })

        yield* opts.emitWorkerEvent({
          kind: "subagent",
          subagentId: subId,
          agent: subReq.agent,
          description: subReq.description,
          directory: cwd,
          status: "running",
          toolCount: 0,
          currentAction: "Thinking…",
          startedAtMs
        })

        if (subReq.signal?.aborted) {
          const endMs = yield* Clock.currentTimeMillis
          yield* opts.emitWorkerEvent({
            kind: "subagent",
            subagentId: subId,
            agent: subReq.agent,
            description: subReq.description,
            directory: cwd,
            status: "stopped",
            toolCount: 0,
            startedAtMs,
            durationMs: Math.max(0, endMs - startedAtMs)
          })
          return { content: "Subagent aborted.", preview: "stopped", ok: false }
        }

        let observedTools = 0
        const subExit = yield* Effect.exit(
          opts.subagents.runSubagent({
            parentSessionId: opts.sessionId,
            agent: subReq.agent,
            prompt: subReq.prompt,
            description: subReq.description,
            cwd,
            baseUrl: opts.getBaseUrl(),
            model: opts.getModel(),
            tools: subTools,
            maxRounds: 8,
            signal: subReq.signal,
            onProgress: (detail) => {
              observedTools += 1
              Effect.runSync(
                opts.emitWorkerEvent({
                  kind: "subagent",
                  subagentId: subId,
                  agent: subReq.agent,
                  description: subReq.description,
                  directory: cwd,
                  status: "running",
                  toolCount: observedTools,
                  currentAction: detail,
                  startedAtMs
                })
              )
            }
          })
        )

        const endMs = yield* Clock.currentTimeMillis
        if (Exit.isFailure(subExit)) {
          const sq = Cause.squash(subExit.cause)
          const errMsg = sq instanceof Error ? sq.message : "Subagent stream failed"
          const status = subReq.signal?.aborted ? "stopped" : "failed"
          yield* opts.emitWorkerEvent({
            kind: "subagent",
            subagentId: subId,
            agent: subReq.agent,
            description: subReq.description,
            directory: cwd,
            status,
            toolCount: observedTools,
            ...(status === "failed" ? { errorText: errMsg } : {}),
            startedAtMs,
            durationMs: Math.max(0, endMs - startedAtMs)
          })
          return { content: `Subagent ${status}: ${errMsg}`, preview: status, ok: false }
        }

        const subRes = subExit.value
        yield* opts.emitWorkerEvent({
          kind: "subagent",
          subagentId: subId,
          agent: subReq.agent,
          description: subReq.description,
          directory: cwd,
          status: "completed",
          toolCount: subRes.toolsExecuted,
          output: subRes.text,
          startedAtMs,
          durationMs: Math.max(0, endMs - startedAtMs)
        })
        return {
          content: subRes.text || "Subagent finished with no output.",
          preview: `${subReq.agent}: completed (${subRes.toolsExecuted} tools)`,
          ok: true
        }
      })
  })

  const wrapParentTool = (tool: WorkspaceTool): WorkspaceTool => ({
    ...tool,
    executeRaw: (rawArgs: string, ctx: WorkspaceToolContext) =>
      Effect.gen(function* () {
        const cwd = opts.getActiveCwd()
        const summary = tool.summarizeArgs(rawArgs) || tool.name
        const decodedArgs = decodeJsonRecordOption(rawArgs.trim() || "{}")
        const argObj = Option.isSome(decodedArgs) ? decodedArgs.value : {}
        const askCmd = tool.name === "bash" ? String(argObj["command"] ?? summary) : summary
        const callKey = ctx.toolCallId ?? `${tool.name}:${rawArgs}`

        yield* opts.ensureAskEmitted(callKey, askCmd)

        let beforeDiffContent: string | null = null
        let targetDiffRelPath = ""
        let targetDiffAbsPath = ""
        if (tool.name === "write" || tool.name === "edit") {
          const rawFilePath =
            typeof argObj["filePath"] === "string"
              ? argObj["filePath"]
              : typeof argObj["file_path"] === "string"
                ? argObj["file_path"]
                : typeof argObj["path"] === "string"
                  ? argObj["path"]
                  : ""
          if (rawFilePath.trim().length > 0) {
            targetDiffAbsPath = path.resolve(cwd, rawFilePath.trim())
            targetDiffRelPath = path.relative(cwd, targetDiffAbsPath).replaceAll(path.sep, "/")
            beforeDiffContent = yield* Effect.promise(() =>
              readUtf8SnapshotIfSmall(targetDiffAbsPath)
            )
          }
        }

        const execRes = yield* tool.executeRaw(rawArgs, {
          ...ctx,
          cwd,
          confineWorkspace: opts.confineWorkspace,
          ...(envAllowlist !== undefined ? { envAllowlist } : {}),
          backgroundBash: opts.bgJobs.launchBackgroundBash,
          onBashCwdChange: (nextCwd) => {
            opts.setActiveCwd(nextCwd)
            ctx.onBashCwdChange?.(nextCwd, cwd)
          }
        })

        if (tool.name === "read") {
          const rawReadPath =
            typeof argObj["filePath"] === "string"
              ? argObj["filePath"]
              : typeof argObj["file_path"] === "string"
                ? argObj["file_path"]
                : typeof argObj["path"] === "string"
                  ? argObj["path"]
                  : summary
          yield* opts.emitWorkerEvent({
            kind: "view",
            path: rawReadPath,
            found: execRes.ok
          })
        } else if (
          tool.name !== "todowrite" &&
          tool.name !== "question" &&
          tool.name !== "task"
        ) {
          const parsedBash =
            tool.name === "bash"
              ? parseBashExitAndTimeout(execRes.content, execRes.preview, execRes.ok)
              : { exit: execRes.ok ? 0 : 1, timedOut: false }
          yield* opts.emitWorkerEvent({
            kind: "command",
            command: askCmd,
            exit: parsedBash.exit,
            timedOut: parsedBash.timedOut,
            output: execRes.content
          })
        }

        if (
          execRes.ok &&
          (tool.name === "write" || tool.name === "edit") &&
          targetDiffAbsPath.length > 0
        ) {
          const afterContent = yield* Effect.promise(() =>
            readUtf8SnapshotIfSmall(targetDiffAbsPath)
          )
          if (afterContent !== null && afterContent !== beforeDiffContent) {
            const diff = computeStructuredFileDiff({
              filePath: targetDiffRelPath || targetDiffAbsPath,
              toolName: tool.name,
              beforeText: beforeDiffContent,
              afterText: afterContent
            })
            yield* opts.emitWorkerEvent({ kind: "diff", ...diff })
          }
        }

        return execRes
      })
  })

  return [...baseTools, ...extraTools].map(wrapParentTool)
}

export const makeWebSandboxToolsLayer = (
  opts: WebSandboxToolsOptions
): Layer.Layer<WebSandboxToolsService> =>
  Layer.succeed(WebSandboxToolsService, { tools: buildWebSandboxSessionTools(opts) })
