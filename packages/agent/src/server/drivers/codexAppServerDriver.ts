/**
 * `CodexAppServerDriver` — Native-resume `PsionicSessionDriver` for local
 * `codex app-server` JSON-RPC sessions (`#15038`).
 *
 * Connects over stdio JSON-RPC (`initialize`, `thread/resume`, `turn/start`,
 * `turn/interrupt`, and bidirectional approval settlement).
 */
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Stream from "effect/Stream"
import { InvalidRequestError } from "../../protocol/errors.ts"
import type {
  CreateSessionDriverContext,
  PsionicSessionDriver,
  PsionicSessionInstance,
  SessionDriverTurnContext,
  SessionDriverTurnOutcome
} from "../sessionTypes.ts"
import {
  NdjsonProcessError,
  awaitAbortSignalEffect,
  isDriverBinaryResolvable,
  spawnNdjsonProcessEffect,
  type NdjsonProcessHandle
} from "./ndjsonProcess.ts"

export interface CodexAppServerDriverOptions {
  readonly command?: string | undefined
  readonly extraArgs?: ReadonlyArray<string> | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
}

interface ActiveCodexRpcClient {
  readonly proc: NdjsonProcessHandle
  readonly readerFiber: Fiber.Fiber<void, never>
  readonly request: (
    method: string,
    params?: Record<string, unknown>
  ) => Effect.Effect<Record<string, unknown>, Error>
  readonly notify: (method: string, params?: Record<string, unknown>) => Effect.Effect<void, Error>
  readonly setActiveTurn: (turnCtx: SessionDriverTurnContext | undefined) => {
    readonly awaitCompleted: Effect.Effect<{
      readonly text: string
      readonly usage?: SessionDriverTurnOutcome["usage"]
      readonly error?: string | undefined
    }, Error>
  }
  readonly close: Effect.Effect<void>
}

function buildCodexImageInputs(
  rawImages: ReadonlyArray<unknown> | undefined
): ReadonlyArray<{ readonly type: "image"; readonly url: string }> {
  if (!rawImages || rawImages.length === 0) return []
  const out: Array<{ readonly type: "image"; readonly url: string }> = []
  for (const raw of rawImages) {
    if (typeof raw !== "object" || raw === null) continue
    const rec = raw as Record<string, unknown>
    const mimeType =
      typeof rec["mimeType"] === "string" && rec["mimeType"].trim().length > 0
        ? rec["mimeType"].trim()
        : typeof rec["mediaType"] === "string" && rec["mediaType"].trim().length > 0
          ? rec["mediaType"].trim()
          : "image/png"
    const rawData =
      typeof rec["dataBase64"] === "string" && rec["dataBase64"].trim().length > 0
        ? rec["dataBase64"].trim()
        : typeof rec["base64Data"] === "string" && rec["base64Data"].trim().length > 0
          ? rec["base64Data"].trim()
          : ""
    if (!rawData) continue
    const url = rawData.startsWith("data:")
      ? rawData
      : `data:${mimeType};base64,${rawData}`
    out.push({ type: "image", url })
  }
  return out
}

function isExplicitCodexModel(model: string | undefined): model is string {
  if (!model) return false
  const trimmed = model.trim()
  return (
    trimmed.length > 0 &&
    trimmed !== "codex" &&
    !trimmed.startsWith("psionic/") &&
    !trimmed.startsWith("local/")
  )
}

export function makeCodexAppServerDriver(
  options: CodexAppServerDriverOptions = {}
): PsionicSessionDriver {
  return {
    createSession: (ctx: CreateSessionDriverContext) =>
      Effect.gen(function* () {
        const meta = ctx.driverMeta ?? ctx.request.driverMeta ?? {}
        const command =
          (typeof meta["command"] === "string" && meta["command"].trim()) ||
          options.command ||
          "codex"
        const metaArgs = Array.isArray(meta["args"])
          ? meta["args"].filter((a): a is string => typeof a === "string")
          : undefined
        const appServerArgs = metaArgs ?? [...(options.extraArgs ?? []), "app-server"]
        const env = options.env

        if (!isDriverBinaryResolvable(command, env)) {
          return yield* new InvalidRequestError({
            field: "driverKind",
            message: `External CLI executable '${command}' is not installed on PATH`
          })
        }

        let threadId =
          (typeof meta["externalSessionId"] === "string" && meta["externalSessionId"].trim()) ||
          ctx.request.resumeSessionID?.trim() ||
          ""
        let title = ctx.request.title?.trim() || "Codex Session"
        let model = ctx.request.model?.trim() || "codex"
        let permissionMode = ctx.request.permissionMode?.trim() || "default"
        let reasoningEffort = ctx.request.reasoningEffort?.trim()
        const transcriptPath =
          (typeof meta["sourcePath"] === "string" && meta["sourcePath"].trim()) ||
          ctx.transcriptPath
        const sessionAllowedTools = new Set<string>()
        let rpcClient: ActiveCodexRpcClient | undefined
        let threadResumed = false

        const startRpcClient = Effect.gen(function* () {
          if (rpcClient && !rpcClient.proc.isExited()) {
            return rpcClient
          }
          threadResumed = false
          const proc = yield* spawnNdjsonProcessEffect({
            command,
            args: appServerArgs,
            cwd: ctx.cwd,
            env
          })

          let nextReqId = 1
          const pending = new Map<
            string,
            Deferred.Deferred<Record<string, unknown>, Error>
          >()
          let currentTurnCtx: SessionDriverTurnContext | undefined
          let currentTurnDeferred:
            | Deferred.Deferred<
                {
                  readonly text: string
                  readonly usage?: SessionDriverTurnOutcome["usage"]
                  readonly error?: string | undefined
                },
                Error
              >
            | undefined
          let turnText = ""
          let streamedDelta = false
          let turnUsage: SessionDriverTurnOutcome["usage"]

          const handleServerRequest = (
            reqId: string | number,
            method: string,
            params: Record<string, unknown>
          ): Effect.Effect<void> =>
            Effect.gen(function* () {
              const isApproval =
                method === "item/commandExecution/requestApproval" ||
                method === "item/fileChange/requestApproval" ||
                method === "execCommandApproval" ||
                method === "applyPatchApproval" ||
                method === "item/tool/requestUserInput"

              if (!isApproval || !currentTurnCtx) {
                yield* proc
                  .writeJson({
                    jsonrpc: "2.0",
                    id: reqId,
                    result: { decision: "decline" }
                  })
                  .pipe(Effect.ignore)
                return
              }

              const toolName =
                method.includes("command") || method === "execCommandApproval"
                  ? "Bash"
                  : method.includes("fileChange") || method === "applyPatchApproval"
                    ? "ApplyPatch"
                    : "AskUserQuestion"

              if (permissionMode === "bypassPermissions" || sessionAllowedTools.has(toolName)) {
                yield* proc
                  .writeJson({
                    jsonrpc: "2.0",
                    id: reqId,
                    result: { decision: "acceptForSession" }
                  })
                  .pipe(Effect.ignore)
                return
              }

              const commandPreview =
                typeof params["command"] === "string"
                  ? params["command"]
                  : Array.isArray(params["command"])
                    ? params["command"].join(" ")
                    : toolName
              const settled = yield* currentTurnCtx.requestApproval({
                toolName,
                summary: String(commandPreview).slice(0, 160),
                rawArgs: JSON.stringify(params),
                reason: typeof params["reason"] === "string" ? params["reason"] : undefined,
                kind: method === "item/tool/requestUserInput" ? "question" : "permission"
              })

              if (settled.decision === "allow-session") {
                sessionAllowedTools.add(toolName)
              }

              if (method === "item/tool/requestUserInput") {
                yield* proc
                  .writeJson({
                    jsonrpc: "2.0",
                    id: reqId,
                    result: { answers: settled.answers ?? {} }
                  })
                  .pipe(Effect.ignore)
                return
              }

              const decision =
                settled.decision === "allow-session"
                  ? "acceptForSession"
                  : settled.decision === "allow"
                    ? "accept"
                    : "decline"
              yield* proc
                .writeJson({
                  jsonrpc: "2.0",
                  id: reqId,
                  result: { decision }
                })
                .pipe(Effect.ignore)
            })

          const handleNotification = (
            method: string,
            params: Record<string, unknown>
          ): Effect.Effect<void> =>
            Effect.gen(function* () {
              if (!currentTurnCtx) return
              if (method === "item/agentMessage/delta" || method === "codex/event/agent_message_delta") {
                const delta = String(params["delta"] ?? "")
                if (delta) {
                  streamedDelta = true
                  turnText += delta
                  yield* currentTurnCtx.emitTurnEvent({ _tag: "Delta", text: delta })
                }
                return
              }
              if (
                method === "item/reasoning/summaryTextDelta" ||
                method === "item/reasoning/textDelta"
              ) {
                const delta = String(params["delta"] ?? "")
                if (delta) {
                  yield* currentTurnCtx.emitTurnEvent({ _tag: "ReasoningDelta", text: delta })
                }
                return
              }
              if (method === "item/started") {
                const item = (params["item"] ?? {}) as Record<string, unknown>
                const itemType = String(item["type"] ?? "")
                if (
                  itemType === "commandExecution" ||
                  itemType === "fileChange" ||
                  itemType === "mcpToolCall"
                ) {
                  const id = String(item["id"] ?? `cx_${currentTurnCtx.turnNumber}`)
                  const name =
                    itemType === "commandExecution"
                      ? "Bash"
                      : itemType === "fileChange"
                        ? "Edit"
                        : String(item["tool"] ?? "mcp")
                  yield* currentTurnCtx.emitTurnEvent({
                    _tag: "ToolCallStart",
                    id,
                    name,
                    summary: String(item["command"] ?? name).slice(0, 160),
                    rawArgs: JSON.stringify(item)
                  })
                }
                return
              }
              if (method === "item/completed") {
                const item = (params["item"] ?? {}) as Record<string, unknown>
                const itemType = String(item["type"] ?? "")
                if (itemType === "agentMessage" && !streamedDelta && typeof item["text"] === "string") {
                  turnText += item["text"]
                  yield* currentTurnCtx.emitTurnEvent({ _tag: "Delta", text: item["text"] })
                } else if (
                  itemType === "commandExecution" ||
                  itemType === "fileChange" ||
                  itemType === "mcpToolCall"
                ) {
                  const id = String(item["id"] ?? `cx_${currentTurnCtx.turnNumber}`)
                  const name =
                    itemType === "commandExecution"
                      ? "Bash"
                      : itemType === "fileChange"
                        ? "Edit"
                        : String(item["tool"] ?? "mcp")
                  const output = String(item["aggregatedOutput"] ?? item["status"] ?? "done")
                  const ok = item["status"] !== "failed" && item["status"] !== "declined"
                  yield* currentTurnCtx.emitTurnEvent({
                    _tag: "ToolCallResult",
                    id,
                    name,
                    ok,
                    preview: output.slice(0, 240),
                    content: output
                  })
                }
                return
              }
              if (method === "thread/tokenUsage/updated") {
                const usageObj = (params["tokenUsage"] ?? params["usage"]) as
                  | Record<string, unknown>
                  | undefined
                const total = (usageObj?.["last"] ?? usageObj) as
                  | Record<string, unknown>
                  | undefined
                if (total) {
                  turnUsage = {
                    inputTokens: Number(total["inputTokens"] ?? total["input_tokens"] ?? 0),
                    outputTokens: Number(total["outputTokens"] ?? total["output_tokens"] ?? 0)
                  }
                }
                return
              }
              if (method === "turn/completed") {
                const turnObj = (params["turn"] ?? {}) as Record<string, unknown>
                const errObj = turnObj["error"] as Record<string, unknown> | undefined
                const errMsg =
                  turnObj["status"] === "failed"
                    ? String(errObj?.["message"] ?? "Codex turn failed")
                    : undefined
                if (currentTurnDeferred) {
                  yield* Deferred.succeed(currentTurnDeferred, {
                    text: turnText,
                    usage: turnUsage,
                    error: errMsg
                  })
                }
              }
            })

          const readerFiber = yield* Effect.forkDetach(
            Stream.runForEach(proc.frames, (frame) =>
              Effect.gen(function* () {
                const hasMethod = typeof frame["method"] === "string"
                const hasId =
                  typeof frame["id"] === "string" || typeof frame["id"] === "number"

                if (hasMethod && hasId) {
                  yield* Effect.forkChild(
                    handleServerRequest(
                      frame["id"] as string | number,
                      frame["method"] as string,
                      (frame["params"] as Record<string, unknown> | undefined) ?? {}
                    )
                  )
                  return
                }

                if (hasMethod) {
                  yield* handleNotification(
                    frame["method"] as string,
                    (frame["params"] as Record<string, unknown> | undefined) ?? {}
                  )
                  return
                }

                if (hasId) {
                  const key = String(frame["id"])
                  const def = pending.get(key)
                  if (!def) return
                  pending.delete(key)
                  if (typeof frame["error"] === "object" && frame["error"] !== null) {
                    const errObj = frame["error"] as Record<string, unknown>
                    yield* Deferred.fail(
                      def,
                      new Error(String(errObj["message"] ?? "Codex RPC error"))
                    )
                  } else {
                    const res =
                      typeof frame["result"] === "object" && frame["result"] !== null
                        ? (frame["result"] as Record<string, unknown>)
                        : {}
                    yield* Deferred.succeed(def, res)
                  }
                }
              })
            ).pipe(
              Effect.catchCause(() =>
                Effect.gen(function* () {
                  const closedErr = new Error(
                    `Codex app-server closed${proc.getStderr().trim() ? `: ${proc.getStderr().trim()}` : ""}`
                  )
                  for (const [, def] of pending) {
                    yield* Deferred.fail(def, closedErr).pipe(Effect.ignore)
                  }
                  pending.clear()
                  if (currentTurnDeferred) {
                    yield* Deferred.fail(currentTurnDeferred, closedErr).pipe(Effect.ignore)
                  }
                })
              )
            )
          )

          const request = (
            method: string,
            params?: Record<string, unknown>
          ): Effect.Effect<Record<string, unknown>, Error> =>
            Effect.gen(function* () {
              const id = nextReqId++
              const key = String(id)
              const def = yield* Deferred.make<Record<string, unknown>, Error>()
              pending.set(key, def)
              yield* proc
                .writeJson({
                  jsonrpc: "2.0",
                  id,
                  method,
                  ...(params ? { params } : {})
                })
                .pipe(
                  Effect.onError(() =>
                    Effect.sync(() => {
                      pending.delete(key)
                    })
                  )
                )
              return yield* Deferred.await(def)
            })

          const notify = (
            method: string,
            params?: Record<string, unknown>
          ): Effect.Effect<void, Error> =>
            proc.writeJson({
              jsonrpc: "2.0",
              method,
              ...(params ? { params } : {})
            })

          yield* request("initialize", {
            clientInfo: { name: "psionic-host", version: "0.6.0" },
            capabilities: {}
          })
          yield* notify("initialized", {})

          const createdClient: ActiveCodexRpcClient = {
            proc,
            readerFiber,
            request,
            notify,
            setActiveTurn: (nextCtx) => {
              currentTurnCtx = nextCtx
              turnText = ""
              streamedDelta = false
              turnUsage = undefined
              const def = Deferred.makeUnsafe<{
                readonly text: string
                readonly usage?: SessionDriverTurnOutcome["usage"]
                readonly error?: string | undefined
              }, Error>()
              currentTurnDeferred = def
              return {
                awaitCompleted: Deferred.await(def)
              }
            },
            close: Effect.gen(function* () {
              yield* proc.terminate
              yield* Fiber.interrupt(readerFiber).pipe(Effect.ignore)
            })
          }
          rpcClient = createdClient
          return createdClient
        })

        const instance: PsionicSessionInstance = {
          getTitle: () => title,
          setTitle: (next) => {
            title = next
          },
          getModel: () => model,
          setModel: (next) => {
            model = next
          },
          getProvider: () => "codex",
          getBaseUrl: () => "stdio://codex-app-server",
          getPermissionMode: () => permissionMode,
          setPermissionMode: (next) => {
            permissionMode = next
          },
          getReasoningEffort: () => reasoningEffort,
          setReasoningEffort: (next) => {
            reasoningEffort = next
          },
          getTranscriptPath: () => transcriptPath,
          getDriverKind: () => "codex",
          getDriverMeta: () => ({
            ...meta,
            command,
            ...(metaArgs ? { args: metaArgs } : {}),
            externalSessionId: threadId,
            ...(transcriptPath ? { sourcePath: transcriptPath } : {})
          }),
          runTurn: (turnCtx: SessionDriverTurnContext) =>
            Effect.gen(function* () {
              const client = yield* startRpcClient
              const explicitModel = isExplicitCodexModel(model) ? model : undefined
              if (!threadResumed) {
                if (threadId.length > 0) {
                  const resumed = yield* client
                    .request("thread/resume", {
                      threadId,
                      cwd: ctx.cwd
                    })
                    .pipe(
                      Effect.catch(() =>
                        client.request("thread/start", {
                          cwd: ctx.cwd,
                          ...(explicitModel ? { model: explicitModel } : {})
                        })
                      )
                    )
                  const resThread = resumed["thread"] as Record<string, unknown> | undefined
                  if (typeof resThread?.["id"] === "string" && resThread["id"].trim()) {
                    threadId = resThread["id"].trim()
                  }
                } else {
                  const started = yield* client.request("thread/start", {
                    cwd: ctx.cwd,
                    ...(explicitModel ? { model: explicitModel } : {})
                  })
                  const resThread = started["thread"] as Record<string, unknown> | undefined
                  if (typeof resThread?.["id"] === "string" && resThread["id"].trim()) {
                    threadId = resThread["id"].trim()
                  }
                }
                threadResumed = true
              }

              const activeTurn = client.setActiveTurn(turnCtx)
              let activeTurnId = `turn_${turnCtx.turnNumber}`
              const imageInputs = buildCodexImageInputs(turnCtx.images)
              const turnInput: Array<
                | { readonly type: "text"; readonly text: string }
                | { readonly type: "image"; readonly url: string }
              > = [...imageInputs, { type: "text", text: turnCtx.prompt }]

              const startedTurn = yield* client.request("turn/start", {
                threadId,
                cwd: ctx.cwd,
                input: turnInput,
                ...(explicitModel ? { model: explicitModel } : {})
              })
              const turnObj = startedTurn["turn"] as Record<string, unknown> | undefined
              if (typeof turnObj?.["id"] === "string" && turnObj["id"].trim()) {
                activeTurnId = turnObj["id"].trim()
              }

              const abortFiber = yield* Effect.forkChild(
                awaitAbortSignalEffect(turnCtx.signal).pipe(
                  Effect.andThen(
                    client
                      .request("turn/interrupt", {
                        threadId,
                        turnId: activeTurnId
                      })
                      .pipe(Effect.ignore)
                  )
                )
              )

              const completed = yield* Effect.raceFirst(
                activeTurn.awaitCompleted,
                awaitAbortSignalEffect(turnCtx.signal).pipe(
                  Effect.as({ text: "", usage: undefined, error: undefined })
                )
              ).pipe(
                Effect.ensuring(
                  Effect.sync(() => {
                    client.setActiveTurn(undefined)
                  }).pipe(
                    Effect.andThen(Fiber.interrupt(abortFiber)),
                    Effect.ignore
                  )
                )
              )

              if (turnCtx.signal.aborted) {
                return { text: completed.text, usage: completed.usage }
              }
              if (completed.error) {
                return yield* Effect.fail(new NdjsonProcessError({ message: completed.error }))
              }
              yield* turnCtx.emitTurnEvent({ _tag: "Done", text: completed.text })
              return { text: completed.text, usage: completed.usage }
            }),
          dispose: () =>
            rpcClient
              ? rpcClient.close.pipe(
                  Effect.tap(() =>
                    Effect.sync(() => {
                      rpcClient = undefined
                    })
                  )
                )
              : Effect.void
        }

        return instance
      })
  }
}
