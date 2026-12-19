/**
 * `WebCloudSandboxLayer` & zero-TCP `ServerFetch.make` host for OpenAgents Web & Linux Cloud Sandboxes
 * (`Wave 4C` / `#14811`).
 *
 * Powers `apps/web/src/server/OpenCodeWorkerProcess.ts` and `apps/web/src/sandbox/opencode-worker-cli.ts`
 * directly on `PsionicEngine` (`SessionRunner` + `TurnContextBuilder` + `ToolPipeline` +
 * `TurnStepExecutor` + `SessionEventBus`) + `ServerFetch.make` (`0` TCP sockets) + `PsionicClient`.
 *
 * Purity boundary (`08-v02-local-only-audit.md`):
 *   MUST NOT be statically imported from `packages/agent/src/psionic-engine/index.ts` or
 *   `packages/agent/src/index.ts` so `psionic-code` `v0.2` local-only bundles retain `0` cloud bytes.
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
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import { computeInferenceCostMicros } from "@openagentsinc/shared/credits.ts"
import {
  formatStreamTruncationRecoveryReminder,
  isTruncatedStreamError
} from "../../harness/prefixFingerprint.ts"
import { withoutParentSpan } from "@openagentsinc/shared/effect"
import { classifyProviderUsageLimit } from "@openagentsinc/shared/provider-adapter-core.ts"
import type {
  TodoItem,
  WorkerContextUsage,
  WorkerEvent,
  WorkerJobEntry
} from "@openagentsinc/shared/wire.ts"
import { makePsionicClient, type PsionicClientShape } from "../../client/psionicClient.ts"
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
  isReadOnlyShellCommand,
  toWireToolDefinitions,
  type ToolWireDefinition,
  type WorkspaceToolOutput
} from "../../tools/workspaceTools.ts"
import {
  compilePsionicEngineLayer,
  InferenceProviderRegistry,
  SessionRunner,
  ToolPipeline,
  TurnContextBuilder,
  type EngineInferenceStreamRequest,
  type InferenceProviderRegistryShape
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
    Effect.sync((): PsionicSessionInstance => {
      let title = ctx.request.title?.trim() || "OpenAgents Cloud Session"
      let model = ctx.request.model?.trim() || DEFAULT_NEON_MODEL_ID
      let permissionMode = ctx.request.permissionMode?.trim() || deps.defaultPermissionMode
      let reasoningEffort = ctx.request.reasoningEffort?.trim() || "medium"
      let activeCwd = ctx.cwd || deps.getCwd()
      const fileStateCache = new FileStateCache()
      const sessionApprovedTools = new Set<string>()
      const conversationMessages: Array<CloudChatMessage> = []
      let todos: ReadonlyArray<TodoItem> = []
      let subagentSeq = 0
      let seededRecallApplied = false
      let liveTurnEmitter: ((event: WorkerEvent) => void) | null = null

      const bgJobs = createSessionBackgroundJobManager({
        sessionId: ctx.sessionID,
        onJobEvent: (job) => {
          liveTurnEmitter?.({ kind: "job", ...job })
        }
      })
      deps.registerJobEventForwarder((job) => {
        liveTurnEmitter?.({ kind: "job", ...job })
      })

      const isGatedPermissionMode = (): boolean => {
        const lower = permissionMode.trim().toLowerCase()
        return lower !== "bypass" && lower !== "auto" && lower !== "full-auto"
      }

      const executeSubagentTurn = (subInput: {
        readonly agent: string
        readonly description: string
        readonly prompt: string
        readonly signal?: AbortSignal | undefined
        readonly emitParentEvent: (ev: WorkerEvent) => Effect.Effect<void>
      }): Effect.Effect<WorkspaceToolOutput> =>
        Effect.gen(function* () {
          subagentSeq += 1
          const subId = `sub_${ctx.sessionID}_${subagentSeq}`
          const startedAtMs = yield* Clock.currentTimeMillis
          const isReadOnlySub = subInput.agent === "explore" || subInput.agent === "plan"
          const subTools = createWorkspaceTools({
            readOnly: isReadOnlySub,
            confineWorkspace: deps.confineWorkspace,
            ...(deps.loopbackProxy.hasAnyEndpoint
              ? { envAllowlist: SANDBOX_LOOPBACK_ENV_ALLOWLIST }
              : {})
          })
          const subWireTools = toWireToolDefinitions(subTools)
          const subToolMap = new Map(subTools.map((t) => [t.name, t]))

          yield* subInput.emitParentEvent({
            kind: "subagent",
            subagentId: subId,
            agent: subInput.agent,
            description: subInput.description,
            directory: activeCwd,
            status: "running",
            toolCount: 0,
            currentAction: "Thinking…",
            startedAtMs
          })

          const subMessages: Array<CloudChatMessage> = [
            {
              role: "system",
              content: `You are an isolated OpenAgents ${subInput.agent} subagent operating in ${activeCwd}. Complete the delegated task concisely.`
            },
            { role: "user", content: subInput.prompt }
          ]

          let subToolCount = 0
          let finalSubReply = ""

          for (let round = 0; round < 8; round += 1) {
            if (subInput.signal?.aborted) {
              const endMs = yield* Clock.currentTimeMillis
              yield* subInput.emitParentEvent({
                kind: "subagent",
                subagentId: subId,
                agent: subInput.agent,
                description: subInput.description,
                directory: activeCwd,
                status: "stopped",
                toolCount: subToolCount,
                startedAtMs,
                durationMs: Math.max(0, endMs - startedAtMs)
              })
              return { content: "Subagent aborted.", preview: "stopped", ok: false }
            }

            let roundDone: Extract<CloudRoundStreamEvent, { readonly _tag: "RoundDone" }> | undefined
            const roundExit = yield* streamCloudInferenceRound({
              sessionId: subId,
              turnId: `${subId}_r${round + 1}`,
              rawModel: model,
              messages: subMessages,
              tools: subWireTools,
              signal: subInput.signal,
              getInferenceConfig: deps.getInferenceConfig,
              getAuthHeader: deps.getAuthHeader,
              getBillingTeamId: deps.getBillingTeamId,
              requireAuth: deps.requireAuth,
              vertexTokenManager: deps.vertexTokenManager,
              httpClient: deps.httpClient,
              retryOptions: deps.retryOptions
            }).pipe(
              Stream.runForEach((ev) =>
                Effect.sync(() => {
                  if (ev._tag === "RoundDone") roundDone = ev
                })
              ),
              Effect.exit
            )

            if (Exit.isFailure(roundExit) || !roundDone) {
              const sq = Exit.isFailure(roundExit) ? Cause.squash(roundExit.cause) : undefined
              const errMsg = sq instanceof Error ? sq.message : "Subagent stream failed"
              const endMs = yield* Clock.currentTimeMillis
              yield* subInput.emitParentEvent({
                kind: "subagent",
                subagentId: subId,
                agent: subInput.agent,
                description: subInput.description,
                directory: activeCwd,
                status: "failed",
                toolCount: subToolCount,
                errorText: errMsg,
                startedAtMs,
                durationMs: Math.max(0, endMs - startedAtMs)
              })
              return { content: `Subagent failed: ${errMsg}`, preview: "failed", ok: false }
            }

            if (roundDone.text.length > 0) {
              finalSubReply = roundDone.text
            }
            if (roundDone.toolCalls.length === 0) break

            subMessages.push({
              role: "assistant",
              content: roundDone.text.length > 0 ? roundDone.text : null,
              tool_calls: roundDone.toolCalls.map((tc) => ({
                id: tc.id,
                type: "function" as const,
                function: { name: tc.name, arguments: tc.arguments }
              }))
            })

            for (const tc of roundDone.toolCalls) {
              subToolCount += 1
              const target = subToolMap.get(tc.name)
              const summary = target ? target.summarizeArgs(tc.arguments) : tc.name
              yield* subInput.emitParentEvent({
                kind: "subagent",
                subagentId: subId,
                agent: subInput.agent,
                description: subInput.description,
                directory: activeCwd,
                status: "running",
                toolCount: subToolCount,
                currentAction: summary,
                startedAtMs
              })
              const out = target
                ? yield* target.executeRaw(tc.arguments, {
                    cwd: activeCwd,
                    sessionId: subId,
                    agentId: subInput.agent,
                    confineWorkspace: deps.confineWorkspace,
                    signal: subInput.signal
                  })
                : { content: `Unknown tool '${tc.name}'`, preview: "unknown tool", ok: false }
              subMessages.push({
                role: "tool",
                tool_call_id: tc.id,
                name: tc.name,
                content: out.content
              })
            }
          }

          const endMs = yield* Clock.currentTimeMillis
          yield* subInput.emitParentEvent({
            kind: "subagent",
            subagentId: subId,
            agent: subInput.agent,
            description: subInput.description,
            directory: activeCwd,
            status: "completed",
            toolCount: subToolCount,
            output: finalSubReply,
            startedAtMs,
            durationMs: Math.max(0, endMs - startedAtMs)
          })
          return {
            content: finalSubReply || "Subagent finished with no output.",
            preview: `${subInput.agent}: completed (${subToolCount} tools)`,
            ok: true
          }
        })

      return {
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
        },
        getReasoningEffort: () => reasoningEffort,
        setReasoningEffort: (next) => {
          reasoningEffort = next
        },
        getContextWindowTokens: () => DEFAULT_CLOUD_CONTEXT_LIMIT_TOKENS,
        dispose: () =>
          Effect.sync(() => {
            bgJobs.stopAll()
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
            let removedUsers = 0
            while (conversationMessages.length > 0 && removedUsers < turnsToRewind) {
              const popped = conversationMessages.pop()
              if (popped?.role === "user") removedUsers += 1
            }
            return {
              ok: true,
              rewoundTurns: removedUsers,
              message: `Rewound ${removedUsers} turn(s)`
            }
          }),
        runTurn: (turnCtx: SessionDriverTurnContext) =>
          Effect.scoped(
            Effect.gen(function* () {
              const turnMeta = turnCtx.metadata ?? {}
              if (typeof turnMeta["cwd"] === "string" && turnMeta["cwd"].trim().length > 0) {
                activeCwd = turnMeta["cwd"].trim()
              }
              const turnZdr = turnMeta["zdr"] === true
              const emitWorker = (ev: WorkerEvent): Effect.Effect<void> => turnCtx.emitTurnEvent(ev)

              const inferenceProvider: InferenceProviderRegistryShape = {
                streamRaw: (streamReq: EngineInferenceStreamRequest) =>
                  streamCloudInferenceRound({
                    sessionId: streamReq.sessionId,
                    turnId: streamReq.turnId,
                    rawModel: streamReq.model,
                    zdr: turnZdr,
                    messages: streamReq.messages as ReadonlyArray<CloudChatMessage>,
                    tools: (streamReq.tools ?? []) as ReadonlyArray<ToolWireDefinition>,
                    signal: streamReq.signal,
                    getInferenceConfig: deps.getInferenceConfig,
                    getAuthHeader: deps.getAuthHeader,
                    getBillingTeamId: deps.getBillingTeamId,
                    requireAuth: deps.requireAuth,
                    vertexTokenManager: deps.vertexTokenManager,
                    httpClient: deps.httpClient,
                    retryOptions: deps.retryOptions
                  }),
                prewarmPrefix: () => Effect.void,
                abortPrewarm: () => Effect.void
              }

              const engineCtx = yield* Layer.build(
                compilePsionicEngineLayer({
                  sessionId: ctx.sessionID,
                  inferenceProvider
                })
              ).pipe(withoutParentSpan)
              const contextBuilder = Context.get(engineCtx, TurnContextBuilder)
              const toolPipeline = Context.get(engineCtx, ToolPipeline)
              const providers = Context.get(engineCtx, InferenceProviderRegistry)
              const engineRunner = Context.get(engineCtx, SessionRunner)

              const baseTools = createWorkspaceTools({
                confineWorkspace: deps.confineWorkspace,
                ...(deps.loopbackProxy.hasAnyEndpoint
                  ? { envAllowlist: SANDBOX_LOOPBACK_ENV_ALLOWLIST }
                  : {})
              })
              const extraTools = buildSessionExtraTools({
                getTodos: () => todos,
                setTodos: (next) =>
                  Effect.gen(function* () {
                    todos = next
                    yield* emitWorker({ kind: "todos", todos })
                  }),
                bgJobs,
                loopbackProxy: deps.loopbackProxy,
                runSubagent: (subReq) =>
                  executeSubagentTurn({
                    ...subReq,
                    emitParentEvent: emitWorker
                  }),
                askQuestion: (qReq) =>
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

              const sortedTools = contextBuilder.sortToolsByName([...baseTools, ...extraTools])
              const wireTools = toWireToolDefinitions(sortedTools)
              const toolMap = new Map(sortedTools.map((t) => [t.name, t]))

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
                for (const pair of deps.consumeSeededRecall(ctx.sessionID)) {
                  if (pair.task.trim().length > 0) {
                    conversationMessages.push({ role: "user", content: pair.task })
                  }
                  if (pair.reply.trim().length > 0) {
                    conversationMessages.push({ role: "assistant", content: pair.reply })
                  }
                }
              }

              const rawImages = Array.isArray(turnCtx.images) ? turnCtx.images : []
              const imageParts: Array<{
                readonly type: "image_url"
                readonly image_url: { readonly url: string }
              }> = []
              for (const img of rawImages) {
                if (typeof img === "object" && img !== null) {
                  const rec = img as Record<string, unknown>
                  const mime = typeof rec["mimeType"] === "string" ? rec["mimeType"] : ""
                  const data = typeof rec["data"] === "string" ? rec["data"] : ""
                  if (mime.length > 0 && data.length > 0) {
                    const url = data.startsWith("data:") ? data : `data:${mime};base64,${data}`
                    imageParts.push({ type: "image_url", image_url: { url } })
                  }
                }
              }

              conversationMessages.push({
                role: "user",
                content:
                  imageParts.length > 0
                    ? [{ type: "text", text: turnCtx.prompt }, ...imageParts]
                    : turnCtx.prompt
              })

              liveTurnEmitter = (ev) => {
                engineRunner.forkBackgroundSync("webCloudSandbox.bgJob.emit", emitWorker(ev))
              }
              yield* Effect.addFinalizer(() =>
                Effect.sync(() => {
                  liveTurnEmitter = null
                })
              )

              const systemTokens = estimateTextTokens(prepared.systemPrompt.length)
              const toolTokens = estimateTextTokens(JSON.stringify(wireTools).length)
              let turnInputTokens = 0
              let turnOutputTokens = 0
              let finalReplyText = ""

              for (let round = 0; round < MAX_TOOL_ROUNDS_PER_TURN; round += 1) {
                if (turnCtx.signal.aborted) break

                const requestMessages: Array<CloudChatMessage> = [
                  { role: "system", content: prepared.systemPrompt },
                  ...conversationMessages
                ]
                const historyTokens = estimateTextTokens(JSON.stringify(conversationMessages).length)
                const contextSnapshot: WorkerContextUsage = {
                  usedTokens: systemTokens + toolTokens + historyTokens,
                  limitTokens: DEFAULT_CLOUD_CONTEXT_LIMIT_TOKENS,
                  systemTokens,
                  toolTokens,
                  historyTokens
                }
                yield* emitWorker({ kind: "context_usage", ...contextSnapshot })

                let roundDone:
                  | Extract<CloudRoundStreamEvent, { readonly _tag: "RoundDone" }>
                  | undefined
                for (let streamAttempt = 0; ; streamAttempt += 1) {
                  let attemptDone:
                    | Extract<CloudRoundStreamEvent, { readonly _tag: "RoundDone" }>
                    | undefined
                  const streamExit = yield* providers
                    .streamRaw({
                      sessionId: ctx.sessionID,
                      turnId: `turn_${turnCtx.turnNumber}_r${round + 1}`,
                      baseUrl: deps.getInferenceConfig().apiOrigin,
                      model,
                      messages: requestMessages,
                      tools: wireTools,
                      signal: turnCtx.signal
                    })
                    .pipe(
                      Stream.runForEach((rawEv) => {
                        const ev = rawEv as CloudRoundStreamEvent
                        switch (ev._tag) {
                          case "Phase":
                            return emitWorker({
                              kind: "phase",
                              phase: ev.phase,
                              label: ev.label,
                              ...(ev.detail !== undefined ? { detail: ev.detail } : {})
                            })
                          case "ThoughtDelta":
                            return emitWorker({ kind: "thought", text: ev.text })
                          case "TextDelta":
                            return emitWorker({ kind: "reply", text: ev.text })
                          case "ToolCallDraft":
                            return Effect.void
                          case "RoundDone":
                            attemptDone = ev
                            return Effect.void
                        }
                      }),
                      Effect.exit
                    )
                  if (Exit.isSuccess(streamExit)) {
                    roundDone = attemptDone
                    break
                  }
                  const sq = Cause.squash(streamExit.cause)
                  const sqMsg = sq instanceof Error ? sq.message : String(sq)
                  if (
                    !turnCtx.signal.aborted &&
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

                if (!roundDone) break

                const rInput =
                  roundDone.inputTokens > 0
                    ? roundDone.inputTokens
                    : systemTokens + toolTokens + historyTokens
                const rOutput = roundDone.outputTokens
                turnInputTokens += rInput
                turnOutputTokens += rOutput
                const roundRoute = normalizeCloudModelRoute(model, { zdr: turnZdr })
                const costUsdMicros = computeInferenceCostMicros({
                  model: roundRoute.wireModel,
                  inputTokens: rInput,
                  outputTokens: rOutput + roundDone.reasoningTokens,
                  cachedInputTokens: roundDone.cacheReadTokens
                })
                yield* emitWorker({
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
                yield* emitWorker({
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
                yield* engineRunner.recordRoundTelemetry({
                  sessionId: ctx.sessionID,
                  turnNumber: turnCtx.turnNumber,
                  round: round + 1,
                  model: roundRoute.wireModel,
                  provider: deps.getInferenceConfig().mode,
                  inputTokens: rInput,
                  outputTokens: rOutput,
                  cachedInputTokens: roundDone.cacheReadTokens
                })

                if (roundDone.text.length > 0) {
                  finalReplyText = roundDone.text
                }
                if (roundDone.toolCalls.length === 0) {
                  conversationMessages.push({
                    role: "assistant",
                    content: roundDone.text,
                    ...(roundDone.reasoning.length > 0
                      ? { reasoning_content: roundDone.reasoning }
                      : {})
                  })
                  break
                }

                conversationMessages.push({
                  role: "assistant",
                  content: roundDone.text.length > 0 ? roundDone.text : null,
                  ...(roundDone.reasoning.length > 0
                    ? { reasoning_content: roundDone.reasoning }
                    : {}),
                  tool_calls: roundDone.toolCalls.map((tc) => ({
                    id: tc.id,
                    type: "function" as const,
                    function: { name: tc.name, arguments: tc.arguments }
                  }))
                })

                let toolTicket = 0
                for (const tc of roundDone.toolCalls) {
                  if (turnCtx.signal.aborted) break
                  toolTicket += 1
                  const repaired = yield* toolPipeline.repairCallArguments({
                    calledName: tc.name,
                    rawArgs: tc.arguments,
                    toolMap
                  })
                  const resolvedTool = repaired.resolvedTool
                  const effectiveArgs = repaired.effectiveRawArgs
                  if (!resolvedTool) {
                    conversationMessages.push({
                      role: "tool",
                      tool_call_id: tc.id,
                      name: tc.name,
                      content: `Unknown tool '${tc.name}'.`
                    })
                    continue
                  }

                  const summary = resolvedTool.summarizeArgs(effectiveArgs) || resolvedTool.name
                  const decodedArgs = decodeJsonRecordOption(effectiveArgs.trim() || "{}")
                  const argObj = Option.isSome(decodedArgs) ? decodedArgs.value : {}

                  const requiresGate =
                    isGatedPermissionMode() &&
                    resolvedTool.name !== "question" &&
                    !sessionApprovedTools.has(resolvedTool.name) &&
                    (resolvedTool.name === "bash"
                      ? !isReadOnlyShellCommand(String(argObj["command"] ?? ""))
                      : !resolvedTool.readOnly)

                  let beforeDiffContent: string | null = null
                  let targetDiffRelPath = ""
                  let targetDiffAbsPath = ""
                  if (resolvedTool.name === "write" || resolvedTool.name === "edit") {
                    const rawFilePath =
                      typeof argObj["filePath"] === "string"
                        ? argObj["filePath"]
                        : typeof argObj["path"] === "string"
                          ? argObj["path"]
                          : ""
                    if (rawFilePath.trim().length > 0) {
                      targetDiffAbsPath = path.resolve(activeCwd, rawFilePath.trim())
                      targetDiffRelPath = path
                        .relative(activeCwd, targetDiffAbsPath)
                        .replaceAll(path.sep, "/")
                      beforeDiffContent = yield* Effect.promise(() =>
                        readUtf8SnapshotIfSmall(targetDiffAbsPath)
                      )
                    }
                  }

                  yield* emitWorker({
                    kind: "ask",
                    ticket: toolTicket,
                    command:
                      resolvedTool.name === "bash"
                        ? String(argObj["command"] ?? summary)
                        : summary
                  })

                  const stageOutcome = yield* toolPipeline.runStages({
                    sessionId: ctx.sessionID,
                    turnId: `turn_${turnCtx.turnNumber}`,
                    toolCallId: tc.id,
                    toolName: tc.name,
                    effectiveToolName: resolvedTool.name,
                    authorize: () =>
                      Effect.gen(function* () {
                        if (!requiresGate) {
                          return { allowed: true as const, auth: { approved: true } }
                        }
                        const settlement = yield* turnCtx.requestApproval({
                          toolName: resolvedTool.name,
                          summary,
                          rawArgs: effectiveArgs,
                          kind: "permission"
                        })
                        if (settlement.decision === "allow-session") {
                          sessionApprovedTools.add(resolvedTool.name)
                        }
                        if (
                          settlement.decision === "allow" ||
                          settlement.decision === "allow-session"
                        ) {
                          return { allowed: true as const, auth: { approved: true } }
                        }
                        const deniedOutput: WorkspaceToolOutput = {
                          content:
                            settlement.feedback ||
                            `Permission denied by user for ${resolvedTool.name} (${summary}).`,
                          preview: "permission denied",
                          ok: false
                        }
                        return { allowed: false as const, deniedOutcome: deniedOutput }
                      }),
                    execute: () =>
                      resolvedTool.executeRaw(effectiveArgs, {
                        cwd: activeCwd,
                        sessionId: ctx.sessionID,
                        agentId: "main",
                        model,
                        confineWorkspace: deps.confineWorkspace,
                        fileStateCache,
                        signal: turnCtx.signal,
                        backgroundBash: bgJobs.launchBackgroundBash,
                        onBashCwdChange: (nextCwd) => {
                          activeCwd = nextCwd
                        }
                      }),
                    postProcess: (_auth, execRes) =>
                      Effect.gen(function* () {
                        if (resolvedTool.name === "read") {
                          const rawReadPath =
                            typeof argObj["filePath"] === "string"
                              ? argObj["filePath"]
                              : typeof argObj["path"] === "string"
                                ? argObj["path"]
                                : summary
                          yield* emitWorker({
                            kind: "view",
                            path: rawReadPath,
                            found: execRes.ok
                          })
                        } else if (
                          resolvedTool.name !== "todowrite" &&
                          resolvedTool.name !== "question" &&
                          resolvedTool.name !== "task"
                        ) {
                          const parsedBash =
                            resolvedTool.name === "bash"
                              ? parseBashExitAndTimeout(
                                  execRes.content,
                                  execRes.preview,
                                  execRes.ok
                                )
                              : { exit: execRes.ok ? 0 : 1, timedOut: false }
                          yield* emitWorker({
                            kind: "command",
                            command:
                              resolvedTool.name === "bash"
                                ? String(argObj["command"] ?? summary)
                                : summary,
                            exit: parsedBash.exit,
                            timedOut: parsedBash.timedOut,
                            output: execRes.content
                          })
                        }

                        if (
                          execRes.ok &&
                          (resolvedTool.name === "write" || resolvedTool.name === "edit") &&
                          targetDiffAbsPath.length > 0
                        ) {
                          const afterContent = yield* Effect.promise(() =>
                            readUtf8SnapshotIfSmall(targetDiffAbsPath)
                          )
                          if (afterContent !== null && afterContent !== beforeDiffContent) {
                            const diff = computeStructuredFileDiff({
                              filePath: targetDiffRelPath || targetDiffAbsPath,
                              toolName: resolvedTool.name,
                              beforeText: beforeDiffContent,
                              afterText: afterContent
                            })
                            yield* emitWorker({ kind: "diff", ...diff })
                          }
                        }
                        return execRes
                      })
                  })

                  conversationMessages.push({
                    role: "tool",
                    tool_call_id: tc.id,
                    name: resolvedTool.name,
                    content: stageOutcome.content
                  })
                }
              }

              return {
                text: finalReplyText,
                usage: {
                  inputTokens: turnInputTokens,
                  outputTokens: turnOutputTokens
                }
              }
            })
          )
      }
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
