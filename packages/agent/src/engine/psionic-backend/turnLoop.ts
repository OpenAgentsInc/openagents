/**
 * Multi-step `PsionicEngine` turn execution loop (`SessionRunner` + `ToolPipeline` +
 * `SessionEventBus`) for `PsionicRuntimeBackend` (`Wave 4B` / `#14810`).
 */
import { randomUUID } from "node:crypto"
import { Model, Provider, Tool } from "../pluginContract.ts"
import { SessionMessage } from "../pluginContract.ts"
import * as Cause from "effect/Cause"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { extractToolInputJsonSchema } from "../../dynamicTools.ts"
import {
  consumeOpenAiChatResponse,
  hookContextToOpenAiPayload,
  storedItemsToHookContextMessages
} from "./messageCodec.ts"
import { toolKeyOf, type PluginHostRegistries } from "./pluginEditors.ts"
import {
  runSessionHooksEffect,
  type ManagedBackendSession,
  type SessionCatalogBridge
} from "./sessionStore.ts"
import type {
  BackendBusEvent,
  StoredMessagePart,
  StoredToolPart,
  TrackedJobEntry
} from "./types.ts"

export interface TurnExecutionDeps {
  readonly registries: PluginHostRegistries
  readonly catalogBridge: SessionCatalogBridge
  readonly fetchImpl: typeof fetch
  readonly emitEvent: (ev: BackendBusEvent) => void
  readonly jobs: Map<string, TrackedJobEntry>
  readonly onSlotAcquired?: (() => Effect.Effect<void>) | undefined
}

export function executeSessionTurnEffect(
  session: ManagedBackendSession,
  deps: TurnExecutionDeps
): Effect.Effect<void> {
  return Effect.scoped(
    Effect.gen(function* () {
      const sid = String(session.info.id)
      const acquired = yield* session.runner.acquireTurnSlot(sid)
      const signal = acquired.slot.abortController.signal
      const turnId = `turn_${++session.turnCounter}`
      acquired.slot.setTurnId(turnId)

      yield* Effect.addFinalizer(() => acquired.release)
      if (deps.onSlotAcquired) {
        yield* deps.onSlotAcquired()
      }
      yield* session.bus.publish({
        sessionId: sid,
        kind: "turn.started",
        turnId,
        payload: { turnNumber: session.turnCounter }
      })
      deps.emitEvent({
        type: "session.execution.started",
        data: { sessionID: sid }
      })

      const isAborted = (): boolean =>
        signal.aborted || session.runner.interruption(sid) !== undefined

      const finishTurn = (
        outcome: "succeeded" | "failed" | "interrupted",
        err?: { readonly message: string; readonly status?: number | undefined }
      ): Effect.Effect<void> =>
        Effect.gen(function* () {
          const now = Date.now()
          session.info.time.updated = now
          session.items.push({
            id: `idle_${randomUUID().slice(0, 8)}`,
            type: "idle",
            outcome,
            ...(err ? { error: err } : {}),
            time: { created: now }
          })
          yield* session.bus.publish({
            sessionId: sid,
            kind: outcome === "interrupted" ? "turn.aborted" : "turn.completed",
            turnId,
            payload: { outcome, ...(err ? { error: err.message } : {}) }
          })
          deps.emitEvent({
            type: `session.execution.${outcome}`,
            data: {
              sessionID: sid,
              ...(err ? { error: err } : {})
            }
          })
          yield* deps.catalogBridge.syncSummary(session)
        })

      const stepLoop = Effect.gen(function* () {
        for (let step = 0; step < 64; step += 1) {
          if (isAborted()) {
            yield* finishTurn("interrupted")
            return
          }

          // 1. Model resolution hook (`experimental.model.resolve`)
          const initialRef = Model.Ref.make({
            providerID: Provider.ID.make(session.info.model.providerID),
            id: Model.ID.make(session.info.model.id)
          })
          const resolveEv: Record<string, unknown> = {
            sessionID: sid,
            agent: session.info.agent,
            model: initialRef,
            kind: "primary"
          }
          yield* runSessionHooksEffect(
            deps.registries,
            "experimental.model.resolve",
            resolveEv,
            session.info.model.providerID
          ).pipe(Effect.orElseSucceed(() => undefined))

          const resolvedModel = resolveEv["model"] as { providerID: unknown; id: unknown }
          const providerID = String(resolvedModel?.providerID ?? session.info.model.providerID)
          const modelID = String(resolvedModel?.id ?? session.info.model.id)
          const providerEntry = deps.registries.providers.get(providerID)
          const modelInfo = providerEntry?.models.find((m: Model.Info) => String(m.id) === modelID)
          const supportsTools = modelInfo?.capabilities?.tools !== false

          // 2. Build context event & run `session.hook("context")`
          const agentInfo =
            deps.registries.agents.get(session.info.agent) ??
            deps.registries.agents.get(deps.registries.defaultAgentId)
          const systemBlocks: Array<{ type: string; text: string }> =
            agentInfo?.system && String(agentInfo.system).trim().length > 0
              ? [{ type: "text", text: String(agentInfo.system) }]
              : []
          const contextMessages = storedItemsToHookContextMessages(session.items)
          const toolsMap: Record<string, { description: string; input: unknown }> = {}
          if (supportsTools) {
            for (const [, t] of deps.registries.tools.entries()) {
              if ((t.options?.namespace?.trim() ?? "") !== "" || t.options?.codemode !== false) {
                continue
              }
              toolsMap[t.name] = {
                description: t.description ?? "",
                input: extractToolInputJsonSchema(t.input)
              }
            }
          }

          const contextEv: Record<string, unknown> = {
            sessionID: sid,
            agent: session.info.agent,
            model: Model.Ref.make({
              providerID: Provider.ID.make(providerID),
              id: Model.ID.make(modelID)
            }),
            system: systemBlocks,
            messages: contextMessages,
            tools: toolsMap,
            toolChoice: "auto"
          }
          yield* runSessionHooksEffect(deps.registries, "context", contextEv, providerID)

          // 3. Build HTTP request & run `http.request` -> `fetch` -> `http.response` (with `retry` hook)
          const openAiPayload = hookContextToOpenAiPayload({
            modelId: modelID,
            system: (contextEv["system"] as Array<{ type: string; text?: string }>) ?? [],
            messages: (contextEv["messages"] as Array<unknown>) ?? [],
            tools: supportsTools
              ? ((contextEv["tools"] as Record<string, { description?: string; input?: unknown }>) ?? {})
              : {},
            toolChoice: contextEv["toolChoice"]
          })
          const settings = (providerEntry?.info?.settings ?? {}) as Record<string, unknown>
          const baseUrl = String(settings["baseURL"] ?? "http://127.0.0.1/v1").replace(/\/+$/, "")
          const apiKey = typeof settings["apiKey"] === "string" ? settings["apiKey"] : ""
          const endpointUrl = baseUrl.endsWith("/chat/completions")
            ? baseUrl
            : `${baseUrl}/chat/completions`

          let parsedStream: Awaited<ReturnType<typeof consumeOpenAiChatResponse>> | null = null
          for (let attempt = 1; ; attempt += 1) {
            const baseHeaders: Record<string, string> = { "content-type": "application/json" }
            if (apiKey.trim().length > 0) baseHeaders["authorization"] = `Bearer ${apiKey.trim()}`
            const initialReq = new Request(endpointUrl, {
              method: "POST",
              headers: baseHeaders,
              body: JSON.stringify(openAiPayload),
              signal
            })
            const httpReqEv: Record<string, unknown> = {
              sessionID: sid,
              providerID,
              model: contextEv["model"],
              kind: "primary",
              request: initialReq
            }

            const roundAttempt = yield* Effect.gen(function* () {
              yield* runSessionHooksEffect(deps.registries, "http.request", httpReqEv, providerID)
              const activeReq = httpReqEv["request"] as Request
              const rawResp = yield* Effect.tryPromise({
                try: () => deps.fetchImpl(activeReq),
                catch: (e) => e
              })
              const httpRespEv: Record<string, unknown> = {
                sessionID: sid,
                providerID,
                model: contextEv["model"],
                kind: "primary",
                request: activeReq,
                response: rawResp
              }
              yield* runSessionHooksEffect(deps.registries, "http.response", httpRespEv, providerID)
              const finalResp = httpRespEv["response"] as Response
              if (!finalResp.ok) {
                const errBody = yield* Effect.tryPromise({
                  try: () => finalResp.text(),
                  catch: () => ""
                })
                let parsedErrMsg = errBody.trim()
                if (parsedErrMsg.startsWith("{")) {
                  try {
                    const errJson = JSON.parse(parsedErrMsg) as { error?: { message?: unknown } | string; message?: unknown }
                    if (typeof errJson.error === "string" && errJson.error.trim()) {
                      parsedErrMsg = errJson.error.trim()
                    } else if (typeof errJson.error === "object" && errJson.error !== null && typeof errJson.error.message === "string" && errJson.error.message.trim()) {
                      parsedErrMsg = errJson.error.message.trim()
                    } else if (typeof errJson.message === "string" && errJson.message.trim()) {
                      parsedErrMsg = errJson.message.trim()
                    }
                  } catch {
                    // Keep raw body text
                  }
                }
                return yield* Effect.fail({
                  message: parsedErrMsg || `HTTP ${finalResp.status}`,
                  status: finalResp.status
                })
              }
              return yield* Effect.tryPromise({
                try: () =>
                  consumeOpenAiChatResponse(finalResp, {
                    onReasoningDelta: (delta) =>
                      deps.emitEvent({ type: "session.reasoning.delta", data: { sessionID: sid, delta } }),
                    onTextDelta: (delta) =>
                      deps.emitEvent({ type: "session.text.delta", data: { sessionID: sid, delta } }),
                    onToolInputStarted: (id, name) =>
                      deps.emitEvent({ type: "session.tool.input.started", data: { sessionID: sid, id, name } })
                  }),
                catch: (e) => e
              })
            }).pipe(Effect.result)

            if (roundAttempt._tag === "Success") {
              parsedStream = roundAttempt.success
              break
            }

            if (isAborted()) {
              yield* finishTurn("interrupted")
              return
            }

            const rawErr = roundAttempt.failure as { message?: unknown; status?: unknown }
            const errMsg = rawErr instanceof Error ? rawErr.message : String(rawErr?.message ?? rawErr)
            const errStatus = typeof rawErr?.status === "number" ? rawErr.status : undefined
            const retryEv: Record<string, unknown> = {
              sessionID: sid,
              attempt,
              error: { message: errMsg, ...(errStatus !== undefined ? { status: errStatus } : {}) },
              decision: { retry: false }
            }
            yield* runSessionHooksEffect(deps.registries, "retry", retryEv, providerID).pipe(
              Effect.orElseSucceed(() => undefined)
            )
            const decision = retryEv["decision"] as { retry?: boolean; delay?: number } | undefined
            if (decision?.retry === true && attempt < 4) {
              yield* Effect.sleep(Duration.millis(Math.max(10, decision.delay ?? 250)))
              continue
            }
            yield* finishTurn("failed", { message: errMsg, status: errStatus })
            return
          }

          if (!parsedStream) break
          deps.emitEvent({
            type: "session.usage.recorded",
            data: {
              sessionID: sid,
              tokens: {
                input: parsedStream.usage.inputTokens,
                output: parsedStream.usage.outputTokens,
                reasoning: parsedStream.usage.reasoningTokens,
                cache: { read: parsedStream.usage.cacheReadTokens, write: 0 }
              },
              cost: 0
            }
          })

          // 4. Execute tool calls via `PsionicEngine` `ToolPipeline` if present
          const assistantParts: Array<StoredMessagePart> = []
          if (parsedStream.reasoning.length > 0) {
            assistantParts.push({ type: "reasoning", text: parsedStream.reasoning })
          }
          if (parsedStream.text.length > 0) {
            assistantParts.push({ type: "text", text: parsedStream.text })
          }

          if (parsedStream.toolCalls.length > 0) {
            const assistantMsgId = String(SessionMessage.ID.create())
            for (const call of parsedStream.toolCalls) {
              if (isAborted()) break
              const targetTool = deps.registries.tools.get(call.name)
              const schema = targetTool ? extractToolInputJsonSchema(targetTool.input) : { type: "object" }
              const repaired = session.pipeline.repairTargetArguments({
                toolName: call.name,
                rawArgs: call.rawArguments,
                schema
              })
              let parsedArgs: Record<string, unknown> = {}
              try {
                const candidate = JSON.parse(repaired.ok ? repaired.rawArgs : call.rawArguments) as unknown
                if (typeof candidate === "object" && candidate !== null && !Array.isArray(candidate)) {
                  parsedArgs = candidate as Record<string, unknown>
                }
              } catch {
                parsedArgs = {}
              }

              const outcome = yield* executeSingleToolWithHooksEffect({
                session,
                deps,
                assistantMsgId,
                callId: call.id,
                calledName: call.name,
                initialInput: parsedArgs,
                turnId,
                signal
              })
              assistantParts.push(outcome)
            }
          }

          const assistantNow = Date.now()
          session.items.push({
            id: String(SessionMessage.ID.create()),
            type: "assistant",
            role: "assistant",
            content: assistantParts,
            parts: assistantParts,
            time: { created: assistantNow, completed: assistantNow }
          })
          deps.catalogBridge.appendRecord(session, {
            type: "assistant_turn",
            sessionId: sid,
            text: parsedStream.text,
            toolCalls: parsedStream.toolCalls.map((t) => t.name),
            timestamp: new Date(assistantNow).toISOString()
          })
          yield* deps.catalogBridge.syncSummary(session, {
            assistantPreview: parsedStream.text,
            toolText: parsedStream.toolCalls.map((t) => t.name).join(" ")
          })

          if (parsedStream.toolCalls.length > 0) {
            continue
          }

          // 5. No tool calls -> run `title` (if default title) & `experimental.idle`
          if (session.info.title === "OpenAgents" || session.info.title.startsWith("OpenAgents ")) {
            const titleEv: Record<string, unknown> = {
              sessionID: sid,
              messages: storedItemsToHookContextMessages(session.items),
              result: undefined
            }
            yield* runSessionHooksEffect(deps.registries, "title", titleEv, providerID).pipe(
              Effect.orElseSucceed(() => undefined)
            )
            if (typeof titleEv["result"] === "string" && titleEv["result"].trim().length > 0) {
              session.info.title = titleEv["result"].trim()
            }
          }

          const runningBg = [...deps.jobs.values()].filter(
            (j) => j.sessionID === sid && j.status === "running"
          )
          const idleEv: Record<string, unknown> = {
            sessionID: sid,
            background: runningBg
          }
          yield* runSessionHooksEffect(deps.registries, "experimental.idle", idleEv, providerID).pipe(
            Effect.orElseSucceed(() => undefined)
          )

          if (session.pendingResumeSynthetics.length > 0) {
            const nextText = session.pendingResumeSynthetics.shift()!
            const synNow = Date.now()
            session.items.push({
              id: String(SessionMessage.ID.create()),
              type: "user",
              role: "user",
              text: nextText,
              content: [{ type: "text", text: nextText }],
              parts: [{ type: "text", text: nextText }],
              time: { created: synNow }
            })
            continue
          }

          yield* finishTurn("succeeded")
          return
        }
        yield* finishTurn("succeeded")
      })

      yield* stepLoop.pipe(
        Effect.catchCause((cause) => {
          if (isAborted() || Cause.hasInterruptsOnly(cause)) {
            return finishTurn("interrupted")
          }
          const squashed = Cause.squash(cause)
          return finishTurn("failed", {
            message: squashed instanceof Error ? squashed.message : Cause.pretty(cause)
          })
        })
      )
    })
  )
}

function executeSingleToolWithHooksEffect(input: {
  readonly session: ManagedBackendSession
  readonly deps: TurnExecutionDeps
  readonly assistantMsgId: string
  readonly callId: string
  readonly calledName: string
  readonly initialInput: Record<string, unknown>
  readonly turnId: string
  readonly signal: AbortSignal
}): Effect.Effect<StoredToolPart> {
  const { session, deps } = input
  const sid = String(session.info.id)
  const startedAt = Date.now()

  return session.pipeline.runStages({
    sessionId: sid,
    turnId: input.turnId,
    toolCallId: input.callId,
    toolName: input.calledName,
    effectiveToolName: input.calledName,
    authorize: () =>
      Effect.gen(function* () {
        const beforeEv: Record<string, unknown> = {
          id: input.callId,
          sessionID: sid,
          messageID: input.assistantMsgId,
          agent: session.info.agent,
          tool: input.calledName,
          input: input.initialInput
        }
        for (const hook of deps.registries.toolHooksBefore) {
          const hookRes = yield* hook(beforeEv as any).pipe(Effect.result)
          if (hookRes._tag === "Failure") {
            const msg = String((hookRes.failure as { message?: unknown })?.message ?? hookRes.failure)
            deps.emitEvent({
              type: "session.tool.called",
              data: { sessionID: sid, id: input.callId, name: String(beforeEv["tool"]), input: beforeEv["input"] }
            })
            deps.emitEvent({
              type: "session.tool.failed",
              data: { sessionID: sid, id: input.callId, name: String(beforeEv["tool"]), error: { message: msg }, content: [{ type: "text", text: msg }] }
            })
            return {
              allowed: false as const,
              deniedOutcome: {
                type: "tool" as const,
                id: input.callId,
                name: String(beforeEv["tool"]),
                state: {
                  status: "error" as const,
                  input: (beforeEv["input"] as Record<string, unknown>) ?? {},
                  content: [{ type: "text", text: msg }]
                },
                time: { ran: startedAt, completed: Date.now() }
              } as StoredToolPart
            }
          }
        }
        const effectiveToolName = String(beforeEv["tool"] ?? input.calledName)
        const effectiveInput =
          typeof beforeEv["input"] === "object" && beforeEv["input"] !== null
            ? (beforeEv["input"] as Record<string, unknown>)
            : {}
        deps.emitEvent({
          type: "session.tool.called",
          data: { sessionID: sid, id: input.callId, name: effectiveToolName, input: effectiveInput }
        })
        return {
          allowed: true as const,
          auth: { effectiveToolName, effectiveInput }
        }
      }),
    execute: (auth) =>
      Effect.gen(function* () {
        const invokeToolById = (targetId: string, args: unknown): Effect.Effect<Tool.Result<any>, Tool.Error> => {
          const found =
            deps.registries.tools.get(targetId) ??
            [...deps.registries.tools.values()].find((t) => toolKeyOf(t) === targetId || t.name === targetId)
          if (!found) {
            return Effect.fail(new Tool.Error({ message: `Unknown tool "${targetId}".` }))
          }
          const toolCtx = {
            sessionID: sid,
            messageID: input.assistantMsgId,
            callID: input.callId,
            agent: session.info.agent,
            cwd: session.info.directory,
            abort: input.signal,
            progress: (meta: unknown) =>
              Effect.sync(() => {
                deps.emitEvent({
                  type: "session.tool.progress",
                  data: { sessionID: sid, id: input.callId, progress: meta, metadata: meta }
                })
              }),
            tool: {
              call: (nestedId: string, nestedArgs: unknown) => invokeToolById(nestedId, nestedArgs)
            }
          } as unknown as Tool.Context
          let decodedArgs: unknown = args
          if (Schema.isSchema(found.input)) {
            try {
              decodedArgs = Schema.decodeUnknownSync(
                found.input as Schema.Codec<unknown, unknown, never, never>
              )(args)
            } catch (err) {
              return Effect.fail(
                new Tool.Error({
                  message: `Invalid arguments for tool "${found.name}": ${err instanceof Error ? err.message : String(err)}`
                })
              )
            }
          }
          return (found.execute(decodedArgs as never, toolCtx) as Effect.Effect<Tool.Result<any>, Tool.Error>).pipe(
            Effect.catchDefect((defect) =>
              Effect.fail(
                new Tool.Error({
                  message: defect instanceof Error ? defect.message : String(defect)
                })
              )
            )
          )
        }

        return yield* invokeToolById(auth.effectiveToolName, auth.effectiveInput).pipe(Effect.result)
      }),
    postProcess: (auth, execRes) =>
      Effect.gen(function* () {
        const isOk = execRes._tag === "Success"
        const rawErrMsg =
          !isOk ? String((execRes.failure as { message?: unknown })?.message ?? execRes.failure) : ""
        const initialContent: ReadonlyArray<Record<string, unknown>> = isOk
          ? ((execRes.success.content as ReadonlyArray<Record<string, unknown>>) ?? [])
          : [{ type: "text", text: rawErrMsg }]
        const initialMeta =
          isOk && typeof execRes.success.metadata === "object" && execRes.success.metadata !== null
            ? (execRes.success.metadata as Record<string, unknown>)
            : undefined

        const afterEv: Record<string, unknown> = {
          id: input.callId,
          sessionID: sid,
          messageID: input.assistantMsgId,
          agent: session.info.agent,
          tool: auth.effectiveToolName,
          input: auth.effectiveInput,
          status: isOk ? "completed" : "error",
          result: {
            content: initialContent,
            ...(initialMeta ? { metadata: initialMeta } : {})
          },
          ...(isOk ? {} : { error: { message: rawErrMsg } })
        }
        for (const hook of deps.registries.toolHooksAfter) {
          yield* hook(afterEv as any).pipe(Effect.orElseSucceed(() => undefined))
        }

        const finalResult = (afterEv["result"] as {
          content?: ReadonlyArray<Record<string, unknown>>
          metadata?: Record<string, unknown>
        }) ?? { content: initialContent }
        const finalContent = finalResult.content ?? initialContent
        const finalMeta = finalResult.metadata ?? initialMeta
        const completedAt = Date.now()

        deps.catalogBridge.appendRecord(session, {
          type: "tool_call",
          sessionId: sid,
          toolCallId: input.callId,
          toolName: auth.effectiveToolName,
          status: isOk ? "completed" : "error",
          timestamp: new Date(completedAt).toISOString()
        })

        if (isOk) {
          deps.emitEvent({
            type: "session.tool.success",
            data: {
              sessionID: sid,
              id: input.callId,
              name: auth.effectiveToolName,
              content: finalContent,
              ...(finalMeta ? { metadata: finalMeta } : {})
            }
          })
        } else {
          deps.emitEvent({
            type: "session.tool.failed",
            data: {
              sessionID: sid,
              id: input.callId,
              name: auth.effectiveToolName,
              error: { message: rawErrMsg },
              content: finalContent
            }
          })
        }

        return {
          type: "tool" as const,
          id: input.callId,
          name: auth.effectiveToolName,
          state: {
            status: isOk ? ("completed" as const) : ("error" as const),
            input: auth.effectiveInput,
            content: finalContent,
            ...(finalMeta ? { metadata: finalMeta } : {})
          },
          time: { ran: startedAt, completed: completedAt }
        }
      })
  })
}
