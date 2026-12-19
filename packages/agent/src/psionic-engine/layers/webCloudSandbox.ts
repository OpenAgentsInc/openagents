/**
 * `WebCloudSandboxLayer`, `WebCloudInferenceLayer`, `WebSandboxToolsLayer` & zero-TCP
 * `ServerFetch.make` host for OpenAgents Web & Linux Cloud Sandboxes (`#14899` Slice 5).
 *
 * Powers `apps/web/src/server/OpenCodeWorkerProcess.ts` and `apps/web/src/sandbox/opencode-worker-cli.ts`
 * directly on the unified `PsionicEngine` (`TurnLoopService` + `StreamingToolExecutorService` +
 * `SubagentService` + `TurnSnapshotsService` + `PermissionService` + `SessionRunner`) +
 * `ServerFetch.make` (`0` TCP sockets) + `PsionicClient` — with ZERO bespoke multi-round turn loops,
 * ZERO bespoke subagent loops, ZERO `.pop()` rewind, and ZERO interior `Effect.runPromise`.
 *
 * Purity boundary (`08-v02-local-only-audit.md`):
 *   MUST NOT be statically imported from `packages/agent/src/psionic-engine/index.ts` or
 *   `packages/agent/src/index.ts` so `psionic-code` local-only bundles retain `0` cloud bytes.
 */
import fsp from "node:fs/promises"
import path from "node:path"
import * as Cause from "effect/Cause"
import * as Clock from "effect/Clock"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import { FetchHttpClient, HttpClient } from "effect/http"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Queue from "effect/Queue"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import { computeInferenceCostMicros } from "@openagentsinc/shared/credits.ts"
import { withoutParentSpan } from "@openagentsinc/shared/effect"
import { classifyProviderUsageLimit } from "@openagentsinc/shared/provider-adapter-core.ts"
import type {
  TodoItem,
  WorkerContextUsage,
  WorkerEvent,
  WorkerJobEntry
} from "@openagentsinc/shared/wire.ts"
import { makePsionicClient, type PsionicClientShape } from "../../client/psionicClient.ts"
import {
  formatStreamTruncationRecoveryReminder,
  isTruncatedStreamError
} from "../../harness/prefixFingerprint.ts"
import { estimateTextTokens } from "../../oaHarnessCore.ts"
import {
  DEFAULT_NEON_MODEL_ID,
  resolveInferenceEndpointUrl
} from "../../neonProviderPlugin.ts"
import { InvalidRequestError } from "../../protocol/errors.ts"
import type { ApprovalDecision, SessionLogEntry } from "../../protocol/events.ts"
import type * as ModelRetry from "../../providers/modelRetry.ts"
import { makeWithContext, type ServerFetchHandle } from "../../server/fetch.ts"
import type {
  CreateSessionDriverContext,
  PsionicSessionDriver,
  PsionicSessionInstance,
  SessionDriverTurnContext
} from "../../server/sessionTypes.ts"
import { FileStateCache } from "../../tools/fileStateCache.ts"
import {
  createWorkspaceTools,
  type ToolWireDefinition,
  type WorkspaceTool,
  type WorkspaceToolContext,
  type WorkspaceToolOutput
} from "../../tools/workspaceTools.ts"
import {
  compilePsionicEngineLayer,
  InferenceProviderRegistry,
  PermissionService,
  ProviderRoundStreamEvent,
  PsionicProviderStreamError,
  SessionRunner,
  SubagentService,
  TurnContextBuilder,
  TurnLoopService,
  TurnSnapshotsService,
  type EngineApprovalDecision,
  type EngineApprovalRequest,
  type EngineChatMessage,
  type EngineImageAttachment,
  type EngineInferenceStreamRequest,
  type EnginePermissionMode,
  type InferenceProviderRegistryShape,
  type SubagentServiceShape
} from "../index.ts"
import {
  computeStructuredFileDiff,
  decodeJsonRecordOption,
  DEFAULT_CLOUD_CONTEXT_LIMIT_TOKENS,
  makeHttpClientFromFetch,
  makeSandboxLoopbackProxyClient,
  makeVertexTokenManager,
  MAX_DIFF_SNAPSHOT_BYTES,
  MAX_TOOL_ROUNDS_PER_TURN,
  mintGcpAccessTokenEffect,
  normalizeCloudModelRoute,
  resolveSandboxLoopbackProxyConfig,
  resolveWebCloudInferenceConfig,
  SANDBOX_LOOPBACK_ENV_ALLOWLIST,
  WebCloudSandboxError,
  type SandboxLoopbackProxyClient,
  type SandboxLoopbackProxyConfig,
  type VertexTokenManager,
  type WebCloudAttachment,
  type WebCloudInferenceConfig,
  type WebCloudRecallPair
} from "./web-cloud/authAndLoopback.ts"
import {
  streamCloudInferenceRound,
  type CloudChatMessage,
  type CloudRoundStreamEvent
} from "./web-cloud/cloudSseStream.ts"
import {
  buildSessionExtraTools,
  createSessionBackgroundJobManager
} from "./web-cloud/sandboxTools.ts"

export * from "./web-cloud/authAndLoopback.ts"
export * from "./web-cloud/cloudSseStream.ts"
export * from "./web-cloud/sandboxTools.ts"

const parseBashExitAndTimeout = (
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

const readUtf8SnapshotIfSmall = async (absPath: string): Promise<string | null> => {
  try {
    const stat = await fsp.stat(absPath)
    if (!stat.isFile() || stat.size > MAX_DIFF_SNAPSHOT_BYTES) return null
    return await fsp.readFile(absPath, "utf8")
  } catch {
    return null
  }
}

const mapWebPermissionModeToEngine = (rawMode: string): EnginePermissionMode => {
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

export interface WebCloudSandboxDriverDeps {
  readonly getCwd: () => string
  readonly getPinnedContext: () => string
  readonly getInferenceConfig: () => WebCloudInferenceConfig
  readonly getAuthHeader: () => string | null
  readonly getBillingTeamId: () => string | null
  readonly requireAuth: boolean
  readonly confineWorkspace: boolean
  readonly defaultPermissionMode: string
  readonly vertexTokenManager: VertexTokenManager | null
  readonly loopbackProxy: SandboxLoopbackProxyClient
  readonly httpClient: HttpClient.HttpClient
  readonly retryOptions?: ModelRetry.ModelRetryPolicyOptions | undefined
  readonly consumeSeededRecall: (sessionId: string) => ReadonlyArray<WebCloudRecallPair>
  readonly registerJobEventForwarder: (onJob: (job: WorkerJobEntry) => void) => void
}

export const makeWebCloudSandboxDriver = (
  deps: WebCloudSandboxDriverDeps
): PsionicSessionDriver => ({
  createSession: (ctx: CreateSessionDriverContext) =>
    Effect.gen(function* () {
      let title = ctx.request.title?.trim() || "OpenAgents Cloud Session"
      let model = ctx.request.model?.trim() || DEFAULT_NEON_MODEL_ID
      let permissionMode = ctx.request.permissionMode?.trim() || deps.defaultPermissionMode
      let reasoningEffort = ctx.request.reasoningEffort?.trim() || "medium"
      let activeCwd = ctx.cwd || deps.getCwd()
      const fileStateCache = new FileStateCache()
      let sessionHistory: ReadonlyArray<EngineChatMessage> = []
      let todos: ReadonlyArray<TodoItem> = []
      let seededRecallApplied = false
      let currentTurnZdr = false
      let currentTurnNumber = 0
      let liveTurnEmitterEffect: ((event: WorkerEvent) => Effect.Effect<void>) | null = null
      let liveSyncEmitter: ((event: WorkerEvent) => void) | null = null

      const bgJobs = createSessionBackgroundJobManager({
        sessionId: ctx.sessionID,
        onJobEvent: (job) => {
          liveSyncEmitter?.({ kind: "job", ...job })
        }
      })
      deps.registerJobEventForwarder((job) => {
        liveSyncEmitter?.({ kind: "job", ...job })
      })

      const sessionScope = yield* Scope.make()

      let engineRunnerRef: Context.Service.Shape<typeof SessionRunner> | null = null
      const inferenceProvider = makeWebCloudInferenceProvider({
        parentSessionId: ctx.sessionID,
        getInferenceConfig: deps.getInferenceConfig,
        getAuthHeader: deps.getAuthHeader,
        getBillingTeamId: deps.getBillingTeamId,
        requireAuth: deps.requireAuth,
        vertexTokenManager: deps.vertexTokenManager,
        httpClient: deps.httpClient,
        retryOptions: deps.retryOptions,
        getTurnZdr: () => currentTurnZdr,
        emitParentWorkerEvent: (ev) =>
          liveTurnEmitterEffect ? liveTurnEmitterEffect(ev) : Effect.void,
        recordParentTelemetry: (roundInfo) =>
          engineRunnerRef
            ? engineRunnerRef.recordRoundTelemetry({
                sessionId: ctx.sessionID,
                turnNumber: currentTurnNumber,
                round: 1,
                model: roundInfo.wireModel,
                provider: deps.getInferenceConfig().mode,
                inputTokens: roundInfo.inputTokens,
                outputTokens: roundInfo.outputTokens,
                cachedInputTokens: roundInfo.cachedInputTokens
              })
            : Effect.void
      })

      const engineCtx = yield* Layer.buildWithScope(
        compilePsionicEngineLayer({
          sessionId: ctx.sessionID,
          inferenceProvider
        }),
        sessionScope
      ).pipe(withoutParentSpan)

      const turnLoop = Context.get(engineCtx, TurnLoopService)
      const subagents = Context.get(engineCtx, SubagentService)
      const snapshots = Context.get(engineCtx, TurnSnapshotsService)
      const permissions = Context.get(engineCtx, PermissionService)
      const contextBuilder = Context.get(engineCtx, TurnContextBuilder)
      const engineRunner = Context.get(engineCtx, SessionRunner)
      engineRunnerRef = engineRunner
      permissions.setMode(mapWebPermissionModeToEngine(permissionMode))
      permissions.addRule({ toolName: "todowrite", behavior: "allow", source: "policy" })

      const instance: PsionicSessionInstance = {
        getTitle: () => title,
        setTitle: (next) => {
          title = next
        },
        getModel: () => model,
        setModel: (next) => {
          model = next
        },
        getProvider: () => deps.getInferenceConfig().mode,
        getBaseUrl: () => {
          const cfg = deps.getInferenceConfig()
          return resolveInferenceEndpointUrl(cfg.apiOrigin, cfg.inferenceUrl)
        },
        getPermissionMode: () => permissionMode,
        setPermissionMode: (next) => {
          permissionMode = next
          permissions.setMode(mapWebPermissionModeToEngine(permissionMode))
        },
        getReasoningEffort: () => reasoningEffort,
        setReasoningEffort: (next) => {
          reasoningEffort = next
        },
        getContextWindowTokens: () => DEFAULT_CLOUD_CONTEXT_LIMIT_TOKENS,
        dispose: () =>
          Effect.gen(function* () {
            bgJobs.stopAll()
            yield* Scope.close(sessionScope, Exit.void).pipe(Effect.ignore)
          }),
        rewind: (req) =>
          Effect.gen(function* () {
            const turnsToRewind = req.turns ?? 1
            if (turnsToRewind < 1) {
              return yield* new InvalidRequestError({
                field: "turns",
                message: "turns must be >= 1"
              })
            }
            const availableSnapshots = snapshots.count()
            if (availableSnapshots === 0) {
              return {
                ok: true,
                rewoundTurns: 0,
                message: "Rewound 0 turn(s)"
              }
            }
            const effectiveSteps = Math.min(turnsToRewind, availableSnapshots)
            const res = snapshots.rewind({
              selector: { kind: "steps", steps: effectiveSteps },
              mode: "both",
              fileStateCache,
              cwd: activeCwd
            })
            if (res.targetHistorySnapshot !== undefined) {
              sessionHistory = res.targetHistorySnapshot
            } else if (res.targetHistoryLength !== undefined) {
              sessionHistory = sessionHistory.slice(0, res.targetHistoryLength)
            }
            return {
              ok: res.ok,
              rewoundTurns: res.rewoundTurns,
              message: res.message
            }
          }),
        runTurn: (turnCtx: SessionDriverTurnContext) =>
          Effect.scoped(
            Effect.gen(function* () {
              const turnMeta = turnCtx.metadata ?? {}
              if (typeof turnMeta["cwd"] === "string" && turnMeta["cwd"].trim().length > 0) {
                activeCwd = turnMeta["cwd"].trim()
              }
              currentTurnZdr = turnMeta["zdr"] === true
              currentTurnNumber = turnCtx.turnNumber
              permissions.setMode(mapWebPermissionModeToEngine(permissionMode))

              const emitWorker = (ev: WorkerEvent): Effect.Effect<void> => turnCtx.emitTurnEvent(ev)
              liveTurnEmitterEffect = emitWorker
              liveSyncEmitter = (ev) => {
                engineRunner.forkBackgroundSync("webCloudSandbox.bgJob.emit", emitWorker(ev))
              }
              yield* Effect.addFinalizer(() =>
                Effect.sync(() => {
                  liveTurnEmitterEffect = null
                  liveSyncEmitter = null
                })
              )

              let toolTicket = 0
              const emittedAskKeys = new Set<string>()
              const ensureAskEmitted = (
                callKey: string,
                command: string
              ): Effect.Effect<void> => {
                if (emittedAskKeys.has(callKey)) return Effect.void
                emittedAskKeys.add(callKey)
                toolTicket += 1
                return emitWorker({ kind: "ask", ticket: toolTicket, command })
              }

              const tools = contextBuilder.sortToolsByName(
                buildWebSandboxSessionTools({
                  sessionId: ctx.sessionID,
                  getActiveCwd: () => activeCwd,
                  setActiveCwd: (next) => {
                    activeCwd = next
                  },
                  getModel: () => model,
                  getBaseUrl: () => deps.getInferenceConfig().apiOrigin,
                  confineWorkspace: deps.confineWorkspace,
                  loopbackProxy: deps.loopbackProxy,
                  bgJobs,
                  getTodos: () => todos,
                  setTodos: (next) =>
                    Effect.gen(function* () {
                      todos = next
                      yield* emitWorker({ kind: "todos", todos })
                    }),
                  subagents,
                  emitWorkerEvent: emitWorker,
                  ensureAskEmitted,
                  requestQuestionApproval: (qReq) =>
                    Effect.gen(function* () {
                      const settlement = yield* turnCtx.requestApproval({
                        toolName: "question",
                        summary: `${qReq.title}\n${qReq.options.join("\n")}`,
                        rawArgs: qReq.rawArgs,
                        reason: qReq.question,
                        kind: "question"
                      })
                      if (settlement.decision === "deny") {
                        return {
                          content: settlement.feedback || "User declined question.",
                          preview: "declined",
                          ok: false
                        }
                      }
                      const chosen =
                        typeof settlement.answers?.["option"] === "string"
                          ? settlement.answers["option"]
                          : settlement.feedback || qReq.options[0] || "Confirmed"
                      return {
                        content: JSON.stringify({ answer: chosen }),
                        preview: chosen,
                        ok: true
                      }
                    })
                })
              )

              const prepared = yield* contextBuilder.prepareTurnContext({
                sessionId: ctx.sessionID,
                turnId: `turn_${turnCtx.turnNumber}`,
                turnNumber: turnCtx.turnNumber,
                userPrompt: turnCtx.prompt,
                build: () =>
                  Effect.sync(() => {
                    const pinned = deps.getPinnedContext().trim()
                    const sysLines = [
                      "# OpenAgents Cloud Runtime",
                      `Workspace root: ${activeCwd}`,
                      `Active model: ${model}`,
                      "Use workspace tools (`read`, `list`, `glob`, `grep`, `write`, `edit`, `bash`, `task`, `todowrite`) directly when needed."
                    ]
                    if (pinned.length > 0) {
                      sysLines.push("", "# Pinned Workspace Context", pinned)
                    }
                    return { systemPrompt: sysLines.join("\n") }
                  })
              })

              if (!seededRecallApplied) {
                seededRecallApplied = true
                const seeded: Array<EngineChatMessage> = [...sessionHistory]
                for (const pair of deps.consumeSeededRecall(ctx.sessionID)) {
                  if (pair.task.trim().length > 0) {
                    seeded.push({ role: "user", content: pair.task, compactionImmune: true })
                  }
                  if (pair.reply.trim().length > 0) {
                    seeded.push({ role: "assistant", content: pair.reply, compactionImmune: true })
                  }
                }
                sessionHistory = seeded
              }

              const rawImages = Array.isArray(turnCtx.images) ? turnCtx.images : []
              const engineImages: Array<EngineImageAttachment> = []
              for (const img of rawImages) {
                if (typeof img === "object" && img !== null) {
                  const rec = img as Record<string, unknown>
                  const mime = typeof rec["mimeType"] === "string" ? rec["mimeType"] : ""
                  const data = typeof rec["data"] === "string" ? rec["data"] : ""
                  if (
                    (mime === "image/png" ||
                      mime === "image/jpeg" ||
                      mime === "image/gif" ||
                      mime === "image/webp") &&
                    data.length > 0
                  ) {
                    engineImages.push({ mediaType: mime, base64Data: data })
                  }
                }
              }

              const requestApproval = (
                req: EngineApprovalRequest
              ): Effect.Effect<EngineApprovalDecision> =>
                Effect.gen(function* () {
                  const decodedArgs = decodeJsonRecordOption(req.rawArgs.trim() || "{}")
                  const argObj = Option.isSome(decodedArgs) ? decodedArgs.value : {}
                  const askCmd =
                    req.toolName === "bash" ? String(argObj["command"] ?? req.summary) : req.summary
                  yield* ensureAskEmitted(`${req.toolName}:${req.rawArgs}`, askCmd)

                  const settlement = yield* turnCtx.requestApproval({
                    toolName: req.toolName,
                    summary: req.summary,
                    rawArgs: req.rawArgs,
                    ...(req.reason !== undefined ? { reason: req.reason } : {}),
                    kind: req.kind ?? "permission"
                  })
                  if (settlement.decision === "allow-session") {
                    return {
                      kind: "allow-session" as const,
                      ...(settlement.feedback ? { feedback: settlement.feedback } : {})
                    }
                  }
                  if (settlement.decision === "allow") {
                    return {
                      kind: "allow" as const,
                      ...(settlement.feedback ? { feedback: settlement.feedback } : {})
                    }
                  }
                  return {
                    kind: "deny" as const,
                    feedback:
                      settlement.feedback ||
                      `Permission denied by user for ${req.toolName} (${req.summary}).`
                  }
                })

              const turnResult = yield* turnLoop.runTurn({
                sessionId: ctx.sessionID,
                turnNumber: turnCtx.turnNumber,
                userPrompt: turnCtx.prompt,
                ...(engineImages.length > 0 ? { images: engineImages } : {}),
                cwd: activeCwd,
                confineWorkspace: deps.confineWorkspace,
                baseUrl: deps.getInferenceConfig().apiOrigin,
                model,
                provider: deps.getInferenceConfig().mode,
                systemPrompt: prepared.systemPrompt,
                reasoningEffort,
                contextWindowTokens: DEFAULT_CLOUD_CONTEXT_LIMIT_TOKENS,
                maxRounds: MAX_TOOL_ROUNDS_PER_TURN,
                history: sessionHistory,
                onHistoryCommitted: (next) => {
                  sessionHistory = next
                },
                tools,
                fileStateCache,
                requestApproval,
                signal: turnCtx.signal,
                acquireSlot: false
              })

              return {
                text: turnResult.text,
                usage: turnResult.usage
              }
            })
          ),
        raw: engineCtx
      }
      return instance
    })
})

export interface WebCloudSandboxHostOptions {
  readonly cwd: string
  readonly defaultSessionId?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly apiOrigin?: string | undefined
  readonly inferenceUrl?: string | undefined
  readonly initialAuthHeader?: string | null | undefined
  readonly billingTeamId?: string | null | undefined
  readonly requireAuth?: boolean | undefined
  readonly confineWorkspace?: boolean | undefined
  readonly defaultPermissionMode?: string | undefined
  readonly vertexTokenManager?: VertexTokenManager | null | undefined
  readonly loopbackProxyConfig?: SandboxLoopbackProxyConfig | undefined
  readonly httpClient?: HttpClient.HttpClient | undefined
  readonly fetchImpl?:
    | ((input: string | URL | Request, init?: RequestInit) => Promise<Response>)
    | undefined
  readonly retryOptions?: ModelRetry.ModelRetryPolicyOptions | undefined
  readonly onEvent?: ((event: WorkerEvent) => void) | undefined
}

export interface SendWebCloudPromptInput {
  readonly prompt: string
  readonly sessionId?: string | undefined
  readonly cwd?: string | undefined
  readonly model?: string | undefined
  readonly permissionMode?: string | undefined
  readonly zdr?: boolean | undefined
  readonly wait?: boolean | undefined
  readonly attachments?: ReadonlyArray<WebCloudAttachment> | undefined
  readonly recall?: ReadonlyArray<WebCloudRecallPair> | undefined
}

export interface SettleWebCloudPermitInput {
  readonly allow: boolean
  readonly option?: string | undefined
  readonly feedback?: string | undefined
}

export interface WebCloudSandboxHostHandle {
  readonly server: ServerFetchHandle
  readonly client: PsionicClientShape
  readonly loopbackProxy: SandboxLoopbackProxyClient
  readonly vertexTokenManager: VertexTokenManager | null
  readonly getInferenceConfig: () => WebCloudInferenceConfig
  readonly setPinnedContext: (pinned: string) => void
  readonly setApiOrigin: (origin: string) => void
  readonly setAuthHeader: (header: string | null) => void
  readonly setBillingTeamId: (teamId: string | null) => void
  readonly setCwd: (cwd: string) => void
  readonly setPermissionMode: (mode: string) => void
  readonly seedRecall: (sessionId: string, pairs: ReadonlyArray<WebCloudRecallPair>) => void
  readonly ensureSession: (
    sessionId?: string,
    opts?: { readonly model?: string | undefined; readonly permissionMode?: string | undefined }
  ) => Effect.Effect<string, WebCloudSandboxError>
  readonly sendPrompt: (input: SendWebCloudPromptInput) => Effect.Effect<void, WebCloudSandboxError>
  readonly steer: (
    steerText: string,
    sessionId?: string
  ) => Effect.Effect<void, WebCloudSandboxError>
  readonly interrupt: (sessionId?: string) => Effect.Effect<void, WebCloudSandboxError>
  readonly settlePermit: (
    ticket: number,
    input: SettleWebCloudPermitInput
  ) => Effect.Effect<boolean, WebCloudSandboxError>
}

const classifyTurnErrorToEndedEvent = (
  errorMessage: string
): Extract<WorkerEvent, { readonly kind: "ended" }> => {
  const lower = errorMessage.toLowerCase()
  if (lower.startsWith("auth_required:") || lower.includes("log in to openagents")) {
    return {
      kind: "ended",
      ending: "auth_required",
      text: errorMessage.replace(/^auth_required:\s*/i, "")
    }
  }
  if (lower.includes("[zdr_non_downgrade]") || lower.includes("zdr_unavailable")) {
    return {
      kind: "ended",
      ending: "no_capacity",
      text: errorMessage
    }
  }
  const usageLimit = classifyProviderUsageLimit({ ending: "failed", text: errorMessage })
  if (usageLimit) {
    return {
      kind: "ended",
      ending: "usage_limit",
      text: errorMessage,
      ...(usageLimit.resetAtMs !== undefined ? { resetAtMs: usageLimit.resetAtMs } : {}),
      usageLimit
    }
  }
  return {
    kind: "ended",
    ending: "failed",
    text: errorMessage
  }
}

export const createWebCloudSandboxHost = Effect.fn("WebCloudSandbox.createHost")(function* (
  options: WebCloudSandboxHostOptions
) {
  const hostScope = yield* Scope.Scope
  const ambientHttpOpt = yield* Effect.serviceOption(HttpClient.HttpClient)
  const resolvedHttpClient: HttpClient.HttpClient = options.httpClient
    ? options.httpClient
    : options.fetchImpl
      ? makeHttpClientFromFetch(options.fetchImpl)
      : Option.isSome(ambientHttpOpt)
        ? ambientHttpOpt.value
        : Context.get(
            yield* Layer.buildWithScope(FetchHttpClient.layer, hostScope),
            HttpClient.HttpClient
          )

  const envRecord = options.env ?? {}
  const baseCfg = resolveWebCloudInferenceConfig(envRecord)
  let currentCwd = options.cwd
  let pinnedContext = ""
  let apiOrigin = options.apiOrigin?.trim() || baseCfg.apiOrigin
  let inferenceUrl = options.inferenceUrl?.trim() || baseCfg.inferenceUrl
  let authHeader =
    options.initialAuthHeader !== undefined ? options.initialAuthHeader : baseCfg.initialAuthHeader
  let billingTeamId = options.billingTeamId ?? null
  let defaultPermissionMode =
    options.defaultPermissionMode ??
    (envRecord["OA_FULL_AUTO"] === "1"
      ? "bypass"
      : (envRecord["OA_AGENT_PERMISSION_MODE"] ?? "bypass").trim() || "bypass")
  const requireAuth =
    options.requireAuth ?? (baseCfg.mode === "vertex_adc" || authHeader !== null)
  const confineWorkspace =
    options.confineWorkspace ?? (envRecord["OA_AGENT_CONFINE_CWD"] === "1")

  const vertexTokenManager: VertexTokenManager | null =
    options.vertexTokenManager !== undefined
      ? options.vertexTokenManager
      : baseCfg.mode === "vertex_adc"
        ? yield* makeVertexTokenManager({
            mintEffect: () =>
              mintGcpAccessTokenEffect({
                credentialsPath: baseCfg.credentialsPath,
                httpClient: resolvedHttpClient
              }),
            onRefreshed: (h) => {
              authHeader = h
            }
          })
        : null

  const loopbackProxy = makeSandboxLoopbackProxyClient(
    options.loopbackProxyConfig ?? resolveSandboxLoopbackProxyConfig(envRecord),
    resolvedHttpClient
  )

  const recallBySession = new Map<string, ReadonlyArray<WebCloudRecallPair>>()
  const knownSessions = new Set<string>()
  let activeSessionId = options.defaultSessionId?.trim() || "ses_cloud_default"
  let nextPermitTicket = 1
  const pendingPermits = new Map<
    number,
    { readonly sessionID: string; readonly approvalID: string }
  >()

  const getInferenceConfig = (): WebCloudInferenceConfig => ({
    ...baseCfg,
    apiOrigin,
    inferenceUrl,
    initialAuthHeader: authHeader
  })

  const driver = makeWebCloudSandboxDriver({
    getCwd: () => currentCwd,
    getPinnedContext: () => pinnedContext,
    getInferenceConfig,
    getAuthHeader: () => authHeader,
    getBillingTeamId: () => billingTeamId,
    requireAuth,
    confineWorkspace,
    defaultPermissionMode,
    vertexTokenManager,
    loopbackProxy,
    httpClient: resolvedHttpClient,
    retryOptions: options.retryOptions,
    consumeSeededRecall: (sid) => {
      const pairs = recallBySession.get(sid) ?? []
      recallBySession.delete(sid)
      return pairs
    },
    registerJobEventForwarder: () => undefined
  })

  const server = yield* makeWithContext({
    version: "0.2.0-psionic-web",
    defaultDirectory: currentCwd,
    driver
  })

  const client = makePsionicClient({
    baseUrl: "http://127.0.0.1:0",
    directory: currentCwd,
    strictLoopback: true,
    fetch: server.handler
  })

  const lastDeliveredSeqBySession = new Map<string, number>()

  const deliverSessionLogEntry = (entry: SessionLogEntry): void => {
    if (!options.onEvent) return
    const prevSeq = lastDeliveredSeqBySession.get(entry.sessionID) ?? 0
    if (entry.seq <= prevSeq) return
    lastDeliveredSeqBySession.set(entry.sessionID, entry.seq)

    switch (entry.type) {
      case "turn_event": {
        if (entry.event && typeof entry.event === "object") {
          options.onEvent(entry.event as WorkerEvent)
        }
        break
      }
      case "approval_required": {
        const snap = entry.approval
        if (!snap) break
        const ticket = nextPermitTicket
        nextPermitTicket += 1
        pendingPermits.set(ticket, {
          sessionID: entry.sessionID,
          approvalID: snap.approvalID
        })
        const isQuestion = snap.kind === "question"
        const lines = snap.summary.split("\n")
        const title = isQuestion
          ? lines[0] || snap.reason || "Question"
          : `Allow ${snap.toolName}?`
        const questionChoices = isQuestion
          ? lines.slice(1).filter((s) => s.trim().length > 0)
          : ["allow_once", "allow_session"]
        options.onEvent({
          kind: "permit",
          ticket,
          question: isQuestion,
          title,
          command: isQuestion ? snap.reason || title : snap.summary,
          options: questionChoices.length > 0 ? questionChoices : ["Yes", "No"]
        })
        break
      }
      case "turn_complete": {
        options.onEvent({ kind: "ended", ending: "finished", text: "" })
        break
      }
      case "turn_aborted": {
        options.onEvent({ kind: "ended", ending: "interrupted", text: "" })
        break
      }
      case "turn_error": {
        options.onEvent(classifyTurnErrorToEndedEvent(entry.error ?? "Turn execution failed"))
        break
      }
      default:
        break
    }
  }

  const drainSessionLogs = (sid: string): Effect.Effect<void> =>
    Effect.scoped(
      Effect.gen(function* () {
        const afterSeq = lastDeliveredSeqBySession.get(sid) ?? 0
        const logStream = yield* server.host.followSessionLog(sid, {
          after: afterSeq,
          follow: false
        })
        yield* logStream.pipe(
          Stream.runForEach((entry) =>
            Effect.sync(() => {
              deliverSessionLogEntry(entry)
            })
          )
        )
      })
    ).pipe(Effect.ignore)

  const sub = yield* server.feed.subscribe(["session.log"])
  const pumpFiber = yield* sub.events.pipe(
    Stream.runForEach((srvEv) =>
      Effect.sync(() => {
        const entry = srvEv.data as unknown as SessionLogEntry
        deliverSessionLogEntry(entry)
      })
    ),
    Effect.ignore,
    withoutParentSpan,
    Effect.forkIn(hostScope)
  )
  yield* Scope.addFinalizer(hostScope, Fiber.interrupt(pumpFiber).pipe(Effect.ignore))

  if (options.onEvent) {
    options.onEvent({ kind: "ready" })
  }

  const ensureSession = (
    requestedId?: string,
    createOpts?: {
      readonly model?: string | undefined
      readonly permissionMode?: string | undefined
    }
  ): Effect.Effect<string, WebCloudSandboxError> =>
    Effect.gen(function* () {
      const sid = (requestedId ?? "").trim() || activeSessionId
      activeSessionId = sid
      if (knownSessions.has(sid)) {
        if (createOpts?.model || createOpts?.permissionMode) {
          yield* client
            .configureSession(sid, {
              ...(createOpts.model ? { model: createOpts.model } : {}),
              ...(createOpts.permissionMode ? { permissionMode: createOpts.permissionMode } : {})
            })
            .pipe(
              Effect.mapError(
                (err) =>
                  new WebCloudSandboxError({
                    code: "configure_session_failed",
                    message: err.message
                  })
              )
            )
        }
        return sid
      }
      yield* client
        .createSession({
          sessionID: sid,
          cwd: currentCwd,
          model: createOpts?.model ?? DEFAULT_NEON_MODEL_ID,
          permissionMode: createOpts?.permissionMode ?? defaultPermissionMode
        })
        .pipe(
          Effect.mapError(
            (err) =>
              new WebCloudSandboxError({
                code: "create_session_failed",
                message: err.message
              })
          )
        )
      knownSessions.add(sid)
      return sid
    })

  const sendPrompt = (input: SendWebCloudPromptInput): Effect.Effect<void, WebCloudSandboxError> =>
    Effect.gen(function* () {
      if (input.cwd && input.cwd.trim().length > 0) {
        currentCwd = input.cwd.trim()
      }
      const sid = yield* ensureSession(input.sessionId, {
        model: input.model,
        permissionMode: input.permissionMode
      })
      if (input.recall && input.recall.length > 0) {
        recallBySession.set(sid, input.recall)
      }
      const shouldWait = input.wait ?? true
      const promptRes = yield* client
        .prompt(sid, {
          prompt: input.prompt,
          wait: shouldWait,
          ...(input.attachments && input.attachments.length > 0
            ? { images: input.attachments }
            : {}),
          metadata: {
            cwd: currentCwd,
            ...(input.zdr === true ? { zdr: true } : {})
          }
        })
        .pipe(
          Effect.mapError(
            (err) =>
              new WebCloudSandboxError({
                code: "prompt_failed",
                message: err.message
              })
          )
        )
      if (shouldWait) {
        yield* drainSessionLogs(sid)
        if (promptRes.status === "error") {
          const snap = yield* server.host.getSession(sid).pipe(Effect.option)
          const errMsg =
            Option.isSome(snap) && snap.value.lastError
              ? snap.value.lastError
              : "Turn execution failed"
          return yield* new WebCloudSandboxError({
            code: "turn_failed",
            endedAlreadyEmitted: Boolean(options.onEvent),
            message: errMsg
          })
        }
      }
    })

  const steer = (
    steerText: string,
    requestedId?: string
  ): Effect.Effect<void, WebCloudSandboxError> =>
    Effect.gen(function* () {
      const sid = yield* ensureSession(requestedId)
      yield* client
        .prompt(sid, {
          prompt: steerText,
          delivery: "steer"
        })
        .pipe(
          Effect.mapError(
            (err) =>
              new WebCloudSandboxError({
                code: "steer_failed",
                message: err.message
              })
          )
        )
    })

  const interrupt = (requestedId?: string): Effect.Effect<void, WebCloudSandboxError> =>
    Effect.gen(function* () {
      const sid = (requestedId ?? "").trim() || activeSessionId
      if (!knownSessions.has(sid)) return
      yield* client.abort(sid, { reason: "user", stopSession: false }).pipe(
        Effect.mapError(
          (err) =>
            new WebCloudSandboxError({
              code: "interrupt_failed",
              message: err.message
            })
        )
      )
    })

  const settlePermit = (
    ticket: number,
    input: SettleWebCloudPermitInput
  ): Effect.Effect<boolean, WebCloudSandboxError> =>
    Effect.gen(function* () {
      const pending = pendingPermits.get(ticket)
      if (!pending) return false
      pendingPermits.delete(ticket)
      const decision: ApprovalDecision = input.allow
        ? input.option === "allow_session"
          ? "allow-session"
          : "allow"
        : "deny"
      yield* client
        .settleApproval(pending.sessionID, pending.approvalID, {
          decision,
          source: "web-cloud-worker",
          ...(input.feedback !== undefined ? { feedback: input.feedback } : {}),
          ...(input.option !== undefined ? { answers: { option: input.option } } : {})
        })
        .pipe(
          Effect.mapError(
            (err) =>
              new WebCloudSandboxError({
                code: "settle_permit_failed",
                message: err.message
              })
          )
        )
      return true
    })

  return {
    server,
    client,
    loopbackProxy,
    vertexTokenManager,
    getInferenceConfig,
    setPinnedContext: (next) => {
      pinnedContext = next
    },
    setApiOrigin: (next) => {
      apiOrigin = next.trim() || apiOrigin
    },
    setAuthHeader: (next) => {
      authHeader = next
    },
    setBillingTeamId: (next) => {
      billingTeamId = next
    },
    setCwd: (next) => {
      if (next.trim().length > 0) currentCwd = next.trim()
    },
    setPermissionMode: (next) => {
      if (next.trim().length > 0) defaultPermissionMode = next.trim()
    },
    seedRecall: (sid, pairs) => {
      recallBySession.set(sid, pairs)
    },
    ensureSession,
    sendPrompt,
    steer,
    interrupt,
    settlePermit
  } satisfies WebCloudSandboxHostHandle
})

export class WebCloudSandboxConfig extends Context.Service<
  WebCloudSandboxConfig,
  WebCloudSandboxHostOptions
>()("@openagentsinc/agent/psionic-engine/layers/WebCloudSandboxConfig") {}

export class WebCloudSandboxService extends Context.Service<
  WebCloudSandboxService,
  WebCloudSandboxHostHandle
>()("@openagentsinc/agent/psionic-engine/layers/WebCloudSandboxService") {}

export const WebCloudSandboxLayer: Layer.Layer<
  WebCloudSandboxService,
  WebCloudSandboxError,
  WebCloudSandboxConfig
> = Layer.effect(
  WebCloudSandboxService,
  Effect.gen(function* () {
    const cfg = yield* WebCloudSandboxConfig
    return yield* createWebCloudSandboxHost(cfg)
  })
)

export const makeWebCloudSandboxLayer = (
  options: WebCloudSandboxHostOptions
): Layer.Layer<WebCloudSandboxService, WebCloudSandboxError> =>
  WebCloudSandboxLayer.pipe(Layer.provide(Layer.succeed(WebCloudSandboxConfig, options)))
