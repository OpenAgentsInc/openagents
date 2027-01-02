/**
 * `AcpResumeDriver` — Native-resume `PsionicSessionDriver` for ACP v1/v2 local
 * coding agent harnesses over `@openagentsinc/effect-acp` (`#15038`).
 */
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import {
  makeAcpClient,
  type AcpClient,
  type AcpSessionUpdateEnvelope,
  type AcpTransport
} from "../../../../effect-acp/index.ts"
import { makeAcpStdioTransport } from "../../../../effect-acp/transports.ts"
import { InvalidRequestError } from "../../protocol/errors.ts"
import type {
  CreateSessionDriverContext,
  PsionicSessionDriver,
  PsionicSessionInstance,
  SessionDriverTurnContext,
  SessionDriverTurnOutcome
} from "../sessionTypes.ts"
import { awaitAbortSignalEffect, isDriverBinaryResolvable } from "./ndjsonProcess.ts"

export interface AcpResumeDriverOptions {
  readonly defaultCommand?: string | undefined
  readonly defaultArgs?: ReadonlyArray<string> | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly transportFactory?:
    | ((ctx: {
        readonly command: string
        readonly args: ReadonlyArray<string>
        readonly cwd: string
      }) => Effect.Effect<AcpTransport, Error, Scope.Scope>)
    | undefined
}

export function resolveDefaultAcpHarnessSpec(harness: string): {
  readonly command: string
  readonly args: ReadonlyArray<string>
} {
  switch (harness) {
    case "antigravity":
      return { command: "agy", args: ["acp"] }
    case "gemini-cli":
      return { command: "gemini", args: ["--experimental-acp"] }
    case "opencode":
      return { command: "opencode", args: ["acp"] }
    case "hermes":
      return { command: "hermes", args: ["acp"] }
    default:
      return { command: "psionic-code", args: ["acp"] }
  }
}

function buildAcpImageBlocks(
  rawImages: ReadonlyArray<unknown> | undefined
): Array<{ readonly type: "image"; readonly mimeType: string; readonly data: string }> {
  if (!Array.isArray(rawImages) || rawImages.length === 0) return []
  const out: Array<{ readonly type: "image"; readonly mimeType: string; readonly data: string }> = []
  for (const item of rawImages) {
    if (!item || typeof item !== "object") continue
    const rec = item as Record<string, unknown>
    const rawData =
      typeof rec["dataBase64"] === "string" && rec["dataBase64"].trim().length > 0
        ? rec["dataBase64"].trim()
        : typeof rec["base64Data"] === "string" && rec["base64Data"].trim().length > 0
          ? rec["base64Data"].trim()
          : typeof rec["base64"] === "string" && rec["base64"].trim().length > 0
            ? rec["base64"].trim()
            : typeof rec["data"] === "string" && rec["data"].trim().length > 0
              ? rec["data"].trim()
              : ""
    if (!rawData) continue
    const dataUrlMatch = /^data:([^;]+);base64,(.+)$/i.exec(rawData)
    const data = dataUrlMatch ? dataUrlMatch[2]! : rawData
    const rawMime =
      typeof rec["mimeType"] === "string" && rec["mimeType"].trim().length > 0
        ? rec["mimeType"].trim()
        : typeof rec["mediaType"] === "string" && rec["mediaType"].trim().length > 0
          ? rec["mediaType"].trim()
          : dataUrlMatch?.[1] ?? "image/png"
    out.push({ type: "image", mimeType: rawMime, data })
  }
  return out
}

export function makeAcpResumeDriver(
  options: AcpResumeDriverOptions = {}
): PsionicSessionDriver {
  return {
    createSession: (ctx: CreateSessionDriverContext) =>
      Effect.gen(function* () {
        const meta = ctx.driverMeta ?? ctx.request.driverMeta ?? {}
        const sourceHarness =
          typeof meta["sourceHarness"] === "string" ? meta["sourceHarness"].trim() : "acp"
        const fallbackSpec = resolveDefaultAcpHarnessSpec(sourceHarness)
        const command =
          (typeof meta["command"] === "string" && meta["command"].trim()) ||
          options.defaultCommand ||
          fallbackSpec.command
        const metaArgs = Array.isArray(meta["args"])
          ? meta["args"].filter((a): a is string => typeof a === "string")
          : undefined
        const args = metaArgs ?? options.defaultArgs ?? fallbackSpec.args

        if (!options.transportFactory && !isDriverBinaryResolvable(command, options.env)) {
          return yield* new InvalidRequestError({
            field: "driverKind",
            message: `External ACP executable '${command}' is not installed on PATH`
          })
        }

        let acpSessionId =
          (typeof meta["externalSessionId"] === "string" && meta["externalSessionId"].trim()) ||
          ctx.request.resumeSessionID?.trim() ||
          ""
        let title = ctx.request.title?.trim() || "ACP Session"
        let model = ctx.request.model?.trim() || sourceHarness
        let permissionMode = ctx.request.permissionMode?.trim() || "default"
        let reasoningEffort = ctx.request.reasoningEffort?.trim()
        const transcriptPath =
          (typeof meta["sourcePath"] === "string" && meta["sourcePath"].trim()) ||
          ctx.transcriptPath
        const sessionAllowedTools = new Set<string>()

        let clientScope: Scope.Closeable | undefined
        let acpClient: AcpClient | undefined
        let sessionReady = false
        let activeTurnCtx: SessionDriverTurnContext | undefined
        let activeTurnText = ""

        const handleSessionUpdateEffect = (
          envelope: AcpSessionUpdateEnvelope,
          turnCtx: SessionDriverTurnContext
        ): Effect.Effect<void> =>
          Effect.gen(function* () {
            const update = (envelope.update ?? {}) as Record<string, unknown>
            const kind = String(update["sessionUpdate"] ?? "")
            if (kind === "agent_message_chunk") {
              const content = (update["content"] ?? {}) as Record<string, unknown>
              const text = typeof content["text"] === "string" ? content["text"] : ""
              if (text) {
                activeTurnText += text
                yield* turnCtx.emitTurnEvent({ _tag: "Delta", text })
              }
            } else if (kind === "agent_thought_chunk") {
              const content = (update["content"] ?? {}) as Record<string, unknown>
              const text = typeof content["text"] === "string" ? content["text"] : ""
              if (text) {
                yield* turnCtx.emitTurnEvent({ _tag: "ReasoningDelta", text })
              }
            } else if (kind === "tool_call") {
              const rawId = String(update["toolCallId"] ?? "acp_tc")
              const toolName = String(update["title"] ?? update["kind"] ?? "tool")
              yield* turnCtx.emitTurnEvent({
                _tag: "ToolCallStart",
                id: rawId,
                name: toolName,
                summary: toolName,
                rawArgs: JSON.stringify(update["rawInput"] ?? {})
              })
            } else if (kind === "tool_call_update") {
              const status = String(update["status"] ?? "")
              if (status === "completed" || status === "failed") {
                const rawId = String(update["toolCallId"] ?? "acp_tc")
                const toolName = String(update["title"] ?? "tool")
                const rawOut = JSON.stringify(update["rawOutput"] ?? update["content"] ?? "")
                yield* turnCtx.emitTurnEvent({
                  _tag: "ToolCallResult",
                  id: rawId,
                  name: toolName,
                  ok: status === "completed",
                  preview: rawOut.slice(0, 240),
                  content: rawOut
                })
              }
            }
          })

        const ensureClientConnected = Effect.gen(function* () {
          if (acpClient && clientScope) return acpClient
          const scope = yield* Scope.make()
          clientScope = scope
          sessionReady = false

          const transport = options.transportFactory
            ? yield* options.transportFactory({ command, args, cwd: ctx.cwd }).pipe(
                Scope.provide(scope)
              )
            : yield* makeAcpStdioTransport({
                command,
                args,
                cwd: ctx.cwd,
                env: options.env,
                ignoreNonJsonLines: true
              }).pipe(Scope.provide(scope))

          const client = yield* makeAcpClient(transport, {
            clientHandlers: {
              requestPermission: (params) =>
                Effect.gen(function* () {
                  const p = (typeof params === "object" && params !== null ? params : {}) as Record<
                    string,
                    unknown
                  >
                  const tc = (p["toolCall"] ?? {}) as Record<string, unknown>
                  const toolName = String(tc["title"] ?? tc["kind"] ?? "tool")
                  const rawOptions = Array.isArray(p["options"])
                    ? (p["options"] as Array<Record<string, unknown>>)
                    : []

                  const pickOptionId = (
                    preferredKinds: ReadonlyArray<string>,
                    fallback: string
                  ): string => {
                    for (const k of preferredKinds) {
                      const hit = rawOptions.find(
                        (o) => o["kind"] === k || o["optionId"] === k
                      )
                      if (hit && typeof hit["optionId"] === "string") {
                        return hit["optionId"]
                      }
                    }
                    const first = rawOptions[0]
                    return typeof first?.["optionId"] === "string" ? first["optionId"] : fallback
                  }

                  if (!activeTurnCtx) {
                    return { outcome: { outcome: "cancelled" } }
                  }

                  if (
                    permissionMode === "bypassPermissions" ||
                    sessionAllowedTools.has(toolName)
                  ) {
                    return {
                      outcome: {
                        outcome: "selected",
                        optionId: pickOptionId(["allow_always", "allow_once"], "allow_once")
                      }
                    }
                  }

                  const settled = yield* activeTurnCtx.requestApproval({
                    toolName,
                    summary: toolName,
                    rawArgs: JSON.stringify(tc["rawInput"] ?? p),
                    kind: "permission"
                  })

                  if (settled.decision === "allow-session") {
                    sessionAllowedTools.add(toolName)
                    return {
                      outcome: {
                        outcome: "selected",
                        optionId: pickOptionId(["allow_always", "allow_once"], "allow_always")
                      }
                    }
                  }
                  if (settled.decision === "allow") {
                    return {
                      outcome: {
                        outcome: "selected",
                        optionId: pickOptionId(["allow_once", "allow_always"], "allow_once")
                      }
                    }
                  }
                  return {
                    outcome: {
                      outcome: "selected",
                      optionId: pickOptionId(["reject_once", "reject_always"], "reject_once")
                    }
                  }
                })
            }
          }).pipe(Scope.provide(scope))

          yield* client.initialize({
            clientInfo: { name: "psionic-host", version: "0.6.0" }
          })
          acpClient = client
          return client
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
          getProvider: () => sourceHarness,
          getBaseUrl: () => `acp://${command}`,
          getPermissionMode: () => permissionMode,
          setPermissionMode: (next) => {
            permissionMode = next
          },
          getReasoningEffort: () => reasoningEffort,
          setReasoningEffort: (next) => {
            reasoningEffort = next
          },
          getTranscriptPath: () => transcriptPath,
          getDriverKind: () => "acp",
          getDriverMeta: () => ({
            ...meta,
            sourceHarness,
            command,
            args: [...args],
            externalSessionId: acpSessionId,
            ...(transcriptPath ? { sourcePath: transcriptPath } : {})
          }),
          runTurn: (turnCtx: SessionDriverTurnContext) =>
            Effect.gen(function* () {
              const client = yield* ensureClientConnected
              if (!sessionReady) {
                if (acpSessionId.length > 0) {
                  yield* client.session
                    .resume({ sessionId: acpSessionId, cwd: ctx.cwd })
                    .pipe(
                      Effect.catch(() =>
                        client.session.load({ sessionId: acpSessionId, cwd: ctx.cwd })
                      ),
                      Effect.catch(() =>
                        client.session.new({ cwd: ctx.cwd }).pipe(
                          Effect.tap((created) =>
                            Effect.sync(() => {
                              acpSessionId = created.sessionId
                            })
                          )
                        )
                      )
                    )
                } else {
                  const created = yield* client.session.new({ cwd: ctx.cwd })
                  acpSessionId = created.sessionId
                }
                if (sourceHarness === "antigravity" && permissionMode === "bypassPermissions") {
                  yield* client.session
                    .setMode({ sessionId: acpSessionId, modeId: "auto" })
                    .pipe(Effect.ignore)
                }
                if (
                  model &&
                  model !== sourceHarness &&
                  !model.startsWith("psionic/") &&
                  !model.startsWith("local/")
                ) {
                  yield* client.session
                    .setConfigOption({
                      sessionId: acpSessionId,
                      configId: "model",
                      value: model
                    })
                    .pipe(Effect.ignore)
                }
                sessionReady = true
              }

              activeTurnCtx = turnCtx
              activeTurnText = ""

              const updatesFiber = yield* Effect.forkChild(
                Stream.runForEach(client.sessionUpdates, (envelope) =>
                  handleSessionUpdateEffect(envelope, turnCtx)
                )
              )

              const abortWatcher = yield* Effect.forkChild(
                awaitAbortSignalEffect(turnCtx.signal).pipe(
                  Effect.andThen(
                    client.session.cancel({ sessionId: acpSessionId }).pipe(Effect.ignore)
                  )
                )
              )

              const imageBlocks = buildAcpImageBlocks(turnCtx.images)
              const promptBlocks: Array<
                | { readonly type: "text"; readonly text: string }
                | { readonly type: "image"; readonly mimeType: string; readonly data: string }
              > = [...imageBlocks, { type: "text", text: turnCtx.prompt }]

              const promptRes = yield* client.session
                .prompt({
                  sessionId: acpSessionId,
                  prompt: promptBlocks
                })
                .pipe(
                  Effect.mapError((err) => {
                    const streamed = activeTurnText.trim()
                    const msg = err instanceof Error ? err.message : String(err)
                    if (streamed.length > 0 && !msg.includes(streamed.slice(0, 40))) {
                      return new Error(`${streamed} (${msg})`)
                    }
                    return err
                  }),
                  Effect.ensuring(
                    Effect.yieldNow.pipe(
                      Effect.andThen(Fiber.interrupt(updatesFiber)),
                      Effect.andThen(Fiber.interrupt(abortWatcher)),
                      Effect.ignore
                    )
                  )
                )

              activeTurnCtx = undefined

              const rawUsage = promptRes.usage as Record<string, unknown> | null | undefined
              const usage: SessionDriverTurnOutcome["usage"] = rawUsage
                ? {
                    inputTokens: Number(rawUsage["inputTokens"] ?? rawUsage["input_tokens"] ?? 0),
                    outputTokens: Number(
                      rawUsage["outputTokens"] ?? rawUsage["output_tokens"] ?? 0
                    )
                  }
                : undefined

              if (!turnCtx.signal.aborted) {
                yield* turnCtx.emitTurnEvent({ _tag: "Done", text: activeTurnText })
              }
              return { text: activeTurnText, usage }
            }),
          dispose: () =>
            Effect.gen(function* () {
              activeTurnCtx = undefined
              acpClient = undefined
              sessionReady = false
              if (clientScope) {
                const s = clientScope
                clientScope = undefined
                yield* Scope.close(s, Exit.void).pipe(Effect.ignore)
              }
            })
        }

        return instance
      })
  }
}
