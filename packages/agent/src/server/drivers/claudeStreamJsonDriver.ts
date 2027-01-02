/**
 * `ClaudeStreamJsonDriver` — Native-resume `PsionicSessionDriver` for local
 * `stream-json` external CLI transcripts (`#15038`).
 *
 * Spawns `claude --print --verbose --output-format stream-json --input-format stream-json`
 * (`--resume <externalSessionId>`) with bidirectional `--permission-prompt-tool stdio`
 * control requests routed through `SessionHost` (`turnCtx.requestApproval`).
 */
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
  spawnNdjsonProcessEffect
} from "./ndjsonProcess.ts"

export interface ClaudeStreamJsonDriverOptions {
  readonly command?: string | undefined
  readonly extraArgs?: ReadonlyArray<string> | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
}

function buildClaudeImageBlocks(
  rawImages: ReadonlyArray<unknown> | undefined
): ReadonlyArray<{
  readonly type: "image"
  readonly source: {
    readonly type: "base64"
    readonly media_type: string
    readonly data: string
  }
}> {
  if (!rawImages || rawImages.length === 0) return []
  const out: Array<{
    readonly type: "image"
    readonly source: {
      readonly type: "base64"
      readonly media_type: string
      readonly data: string
    }
  }> = []
  for (const raw of rawImages) {
    if (typeof raw !== "object" || raw === null) continue
    const rec = raw as Record<string, unknown>
    const mediaType =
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
    const commaIdx = rawData.startsWith("data:") ? rawData.indexOf(",") : -1
    const data = commaIdx >= 0 ? rawData.slice(commaIdx + 1) : rawData
    if (!data) continue
    out.push({
      type: "image",
      source: {
        type: "base64",
        media_type: mediaType,
        data
      }
    })
  }
  return out
}

export function makeClaudeStreamJsonDriver(
  options: ClaudeStreamJsonDriverOptions = {}
): PsionicSessionDriver {
  return {
    createSession: (ctx: CreateSessionDriverContext) =>
      Effect.gen(function* () {
        const meta = ctx.driverMeta ?? ctx.request.driverMeta ?? {}
        const command =
          (typeof meta["command"] === "string" && meta["command"].trim()) ||
          options.command ||
          "claude"
        const metaArgs = Array.isArray(meta["args"])
          ? meta["args"].filter((a): a is string => typeof a === "string")
          : []
        const extraArgs = [...(options.extraArgs ?? []), ...metaArgs]
        const env = options.env

        if (!isDriverBinaryResolvable(command, env)) {
          return yield* new InvalidRequestError({
            field: "driverKind",
            message: `External CLI executable '${command}' is not installed on PATH`
          })
        }

        let externalSessionId =
          (typeof meta["externalSessionId"] === "string" && meta["externalSessionId"].trim()) ||
          ctx.request.resumeSessionID?.trim() ||
          ""
        let title = ctx.request.title?.trim() || "External CLI Session"
        let model = ctx.request.model?.trim() || "claude-code"
        let permissionMode = ctx.request.permissionMode?.trim() || "default"
        let reasoningEffort = ctx.request.reasoningEffort?.trim()
        const transcriptPath =
          (typeof meta["sourcePath"] === "string" && meta["sourcePath"].trim()) ||
          ctx.transcriptPath
        const sessionAllowedTools = new Set<string>()

        const instance: PsionicSessionInstance = {
          getTitle: () => title,
          setTitle: (next) => {
            title = next
          },
          getModel: () => model,
          setModel: (next) => {
            model = next
          },
          getProvider: () => "claude-code",
          getBaseUrl: () => "stdio://claude",
          getPermissionMode: () => permissionMode,
          setPermissionMode: (next) => {
            permissionMode = next
          },
          getReasoningEffort: () => reasoningEffort,
          setReasoningEffort: (next) => {
            reasoningEffort = next
          },
          getTranscriptPath: () => transcriptPath,
          getDriverKind: () => "claude",
          getDriverMeta: () => ({
            ...meta,
            command,
            args: metaArgs,
            externalSessionId,
            ...(transcriptPath ? { sourcePath: transcriptPath } : {})
          }),
          runTurn: (turnCtx: SessionDriverTurnContext) =>
            Effect.gen(function* () {
              const cliArgs: Array<string> = [
                ...extraArgs,
                "--print",
                "--verbose",
                "--output-format",
                "stream-json",
                "--input-format",
                "stream-json",
                "--permission-prompt-tool",
                "stdio"
              ]
              if (externalSessionId.length > 0) {
                cliArgs.push("--resume", externalSessionId)
              }
              if (
                model &&
                model !== "claude-code" &&
                !model.startsWith("psionic/") &&
                !model.startsWith("local/")
              ) {
                cliArgs.push("--model", model)
              }

              const proc = yield* spawnNdjsonProcessEffect({
                command,
                args: cliArgs,
                cwd: ctx.cwd,
                env
              })

              let finalText = ""
              let streamedDelta = false
              let usage: SessionDriverTurnOutcome["usage"]
              let turnResultError: string | undefined
              const toolNamesById = new Map<string, string>()

              const abortWatcher = yield* Effect.forkChild(
                awaitAbortSignalEffect(turnCtx.signal).pipe(
                  Effect.andThen(
                    proc
                      .writeJson({
                        type: "control_request",
                        request_id: `interrupt_${turnCtx.turnNumber}`,
                        request: { subtype: "interrupt" }
                      })
                      .pipe(Effect.ignore)
                  ),
                  Effect.andThen(proc.terminate)
                )
              )

              return yield* Effect.gen(function* () {
                const imageBlocks = buildClaudeImageBlocks(turnCtx.images)
                const userContent =
                  imageBlocks.length > 0
                    ? [...imageBlocks, { type: "text", text: turnCtx.prompt }]
                    : turnCtx.prompt
                yield* proc.writeJson({
                  type: "user",
                  session_id: externalSessionId || ctx.sessionID,
                  message: {
                    role: "user",
                    content: userContent
                  }
                })

                yield* Stream.runForEach(proc.frames, (frame) =>
                  Effect.gen(function* () {
                    const frameType = typeof frame["type"] === "string" ? frame["type"] : ""
                    if (
                      typeof frame["session_id"] === "string" &&
                      frame["session_id"].trim().length > 0
                    ) {
                      externalSessionId = frame["session_id"].trim()
                    }

                    if (frameType === "stream_event") {
                      const ev = frame["event"] as Record<string, unknown> | undefined
                      if (ev?.["type"] === "content_block_delta") {
                        const delta = ev["delta"] as Record<string, unknown> | undefined
                        if (delta?.["type"] === "text_delta" && typeof delta["text"] === "string") {
                          streamedDelta = true
                          finalText += delta["text"]
                          yield* turnCtx.emitTurnEvent({ _tag: "Delta", text: delta["text"] })
                        } else if (
                          delta?.["type"] === "thinking_delta" &&
                          typeof delta["thinking"] === "string"
                        ) {
                          yield* turnCtx.emitTurnEvent({
                            _tag: "ReasoningDelta",
                            text: delta["thinking"]
                          })
                        }
                      }
                      return
                    }

                    if (frameType === "assistant") {
                      const msg = frame["message"] as Record<string, unknown> | undefined
                      if (typeof msg?.["model"] === "string" && msg["model"].trim()) {
                        model = msg["model"].trim()
                      }
                      const content = Array.isArray(msg?.["content"]) ? msg["content"] : []
                      for (const rawBlock of content) {
                        if (typeof rawBlock !== "object" || rawBlock === null) continue
                        const block = rawBlock as Record<string, unknown>
                        if (
                          block["type"] === "text" &&
                          typeof block["text"] === "string" &&
                          !streamedDelta
                        ) {
                          finalText += block["text"]
                          yield* turnCtx.emitTurnEvent({ _tag: "Delta", text: block["text"] })
                        } else if (
                          block["type"] === "thinking" &&
                          typeof block["thinking"] === "string" &&
                          !streamedDelta
                        ) {
                          yield* turnCtx.emitTurnEvent({
                            _tag: "ReasoningDelta",
                            text: block["thinking"]
                          })
                        } else if (block["type"] === "tool_use") {
                          const rawId = String(block["id"] ?? `tc_${turnCtx.turnNumber}`)
                          const toolName = String(block["name"] ?? "tool")
                          const rawArgs = JSON.stringify(block["input"] ?? {})
                          toolNamesById.set(rawId, toolName)
                          yield* turnCtx.emitTurnEvent({
                            _tag: "ToolCallStart",
                            id: rawId,
                            name: toolName,
                            summary: toolName,
                            rawArgs
                          })
                        }
                      }
                      return
                    }

                    if (frameType === "user") {
                      const msg = frame["message"] as Record<string, unknown> | undefined
                      const content = Array.isArray(msg?.["content"]) ? msg["content"] : []
                      for (const rawBlock of content) {
                        if (typeof rawBlock !== "object" || rawBlock === null) continue
                        const block = rawBlock as Record<string, unknown>
                        if (block["type"] === "tool_result") {
                          const rawId = String(block["tool_use_id"] ?? `tc_${turnCtx.turnNumber}`)
                          const rawContent = block["content"]
                          const text =
                            typeof rawContent === "string"
                              ? rawContent
                              : JSON.stringify(rawContent ?? "")
                          const ok = block["is_error"] !== true
                          yield* turnCtx.emitTurnEvent({
                            _tag: "ToolCallResult",
                            id: rawId,
                            name: toolNamesById.get(rawId) ?? "tool",
                            ok,
                            preview: text.slice(0, 240),
                            content: text
                          })
                        }
                      }
                      return
                    }

                    if (frameType === "control_request") {
                      const requestId = String(frame["request_id"] ?? "")
                      const reqObj = (frame["request"] ?? {}) as Record<string, unknown>
                      const subtype = String(reqObj["subtype"] ?? "")
                      if (subtype === "can_use_tool") {
                        const toolName = String(reqObj["tool_name"] ?? "tool")
                        const toolInput =
                          typeof reqObj["input"] === "object" && reqObj["input"] !== null
                            ? (reqObj["input"] as Record<string, unknown>)
                            : {}
                        const reason =
                          typeof reqObj["decision_reason"] === "string"
                            ? reqObj["decision_reason"]
                            : undefined

                        if (
                          permissionMode === "bypassPermissions" ||
                          sessionAllowedTools.has(toolName)
                        ) {
                          yield* proc.writeJson({
                            type: "control_response",
                            response: {
                              subtype: "success",
                              request_id: requestId,
                              response: {
                                behavior: "allow",
                                updatedInput: toolInput
                              }
                            }
                          })
                          return
                        }

                        const kind =
                          toolName === "AskUserQuestion"
                            ? "question"
                            : toolName === "ExitPlanMode"
                              ? "plan"
                              : "permission"
                        const settled = yield* turnCtx.requestApproval({
                          toolName,
                          summary: `${toolName}`,
                          rawArgs: JSON.stringify(toolInput),
                          reason,
                          kind
                        })
                        if (settled.decision === "allow-session") {
                          sessionAllowedTools.add(toolName)
                        }
                        if (settled.decision === "allow" || settled.decision === "allow-session") {
                          const updatedInput = settled.answers
                            ? { ...toolInput, answers: settled.answers }
                            : toolInput
                          yield* proc.writeJson({
                            type: "control_response",
                            response: {
                              subtype: "success",
                              request_id: requestId,
                              response: {
                                behavior: "allow",
                                updatedInput
                              }
                            }
                          })
                        } else {
                          yield* proc.writeJson({
                            type: "control_response",
                            response: {
                              subtype: "success",
                              request_id: requestId,
                              response: {
                                behavior: "deny",
                                message: settled.feedback || "Denied by user",
                                interrupt: false
                              }
                            }
                          })
                        }
                      }
                      return
                    }

                    if (frameType === "result") {
                      if (typeof frame["result"] === "string" && !finalText) {
                        finalText = frame["result"]
                        if (finalText) {
                          yield* turnCtx.emitTurnEvent({ _tag: "Delta", text: finalText })
                        }
                      }
                      const rawUsage = frame["usage"] as Record<string, unknown> | undefined
                      if (rawUsage) {
                        usage = {
                          inputTokens: Number(rawUsage["input_tokens"] ?? 0),
                          outputTokens: Number(rawUsage["output_tokens"] ?? 0)
                        }
                      }
                      if (frame["is_error"] === true) {
                        turnResultError =
                          typeof frame["result"] === "string" && frame["result"].trim()
                            ? frame["result"]
                            : "External CLI turn reported an error"
                      }
                      yield* proc.terminate
                    }
                  })
                )

                if (turnCtx.signal.aborted) {
                  return { text: finalText, usage } satisfies SessionDriverTurnOutcome
                }
                if (turnResultError) {
                  return yield* Effect.fail(new NdjsonProcessError({ message: turnResultError }))
                }
                yield* turnCtx.emitTurnEvent({ _tag: "Done", text: finalText })
                return { text: finalText, usage } satisfies SessionDriverTurnOutcome
              }).pipe(
                Effect.ensuring(
                  Fiber.interrupt(abortWatcher).pipe(
                    Effect.andThen(proc.terminate),
                    Effect.ignore
                  )
                )
              )
            })
        }

        return instance
      })
  }
}
