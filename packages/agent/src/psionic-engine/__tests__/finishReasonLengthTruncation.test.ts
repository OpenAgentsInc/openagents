/**
 * P0 `FinishReason::Length` Truncated Tool-Call Safety Guard (`rust#1512` <-> `go#922`, `#15087`)
 * inside `PsionicEngine` `TurnLoopService`.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import { FileStateCache } from "../../tools/fileStateCache.ts"
import {
  compilePsionicEngineLayer,
  PermissionService,
  ProviderRoundStreamEvent,
  TurnLoopService,
  type EngineChatMessage,
  type InferenceProviderRegistryShape
} from "../index.ts"
import {
  filterLengthTruncatedToolCalls,
  isLengthTruncatedFinishReason
} from "../TurnLoopService.ts"

const tempDirs: Array<string> = []

function createTempWorkspace(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-turnloop-len-guard-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe("TurnLoopService — P0 FinishReason::Length Truncated Tool-Call Guard (#15087)", () => {
  it("matches length, max_tokens, MAX_TOKENS, and model_context_window_exceeded case-insensitively", () => {
    expect(isLengthTruncatedFinishReason("length")).toBe(true)
    expect(isLengthTruncatedFinishReason("LENGTH")).toBe(true)
    expect(isLengthTruncatedFinishReason("max_tokens")).toBe(true)
    expect(isLengthTruncatedFinishReason("MAX_TOKENS")).toBe(true)
    expect(isLengthTruncatedFinishReason("model_context_window_exceeded")).toBe(true)
    expect(isLengthTruncatedFinishReason("stop")).toBe(false)
    expect(isLengthTruncatedFinishReason("tool_calls")).toBe(false)
    expect(isLengthTruncatedFinishReason(undefined)).toBe(false)

    const sampleCalls = [{ id: "tc_1", name: "purge", arguments: "{}" }]
    expect(filterLengthTruncatedToolCalls(sampleCalls, "length")).toEqual([])
    expect(filterLengthTruncatedToolCalls(sampleCalls, "MAX_TOKENS")).toEqual([])
    expect(filterLengthTruncatedToolCalls(sampleCalls, "tool_calls")).toEqual(sampleCalls)
  })

  it("drops ALL tool calls (including earlier complete calls and all-optional {} calls) and omits orphan toolCalls from committed history across all length finish reasons", async () => {
    const reasons = [
      "length",
      "max_tokens",
      "MAX_TOKENS",
      "model_context_window_exceeded"
    ] as const

    for (const reason of reasons) {
      const workspace = createTempWorkspace()
      const executedToolNames: Array<string> = []
      let providerCallIndex = 0

      const allOptionalMutatingTool = {
        name: "purge_workspace_cache",
        description: "Purges cache with optional directory.",
        parameters: {
          type: "object",
          properties: {
            subdir: { type: "string" }
          }
        },
        readOnly: false,
        isReadOnly: () => false,
        isConcurrencySafe: () => false,
        summarizeArgs: (raw: string) => raw,
        executeRaw: () =>
          Effect.sync(() => {
            executedToolNames.push("purge_workspace_cache")
            return { ok: true, preview: "purged", content: "purged", mutated: true }
          })
      }

      const writeRecordTool = {
        name: "write_record",
        description: "Writes a record by key.",
        parameters: {
          type: "object",
          properties: {
            key: { type: "string" }
          },
          required: ["key"]
        },
        readOnly: false,
        isReadOnly: () => false,
        isConcurrencySafe: () => false,
        summarizeArgs: (raw: string) => raw,
        executeRaw: (rawArgs: string) =>
          Effect.sync(() => {
            executedToolNames.push(`write_record:${rawArgs}`)
            return { ok: true, preview: "written", content: "written", mutated: true }
          })
      }

      const mockRegistry: InferenceProviderRegistryShape = {
        streamRaw: () => Stream.empty,
        prewarmPrefix: () => Effect.void,
        abortPrewarm: () => Effect.void,
        streamRound: () =>
          Stream.unwrap(
            Effect.sync(() => {
              providerCallIndex += 1
              if (providerCallIndex === 1) {
                // Turn 1: emits mid-stream ToolCallReady for tool #0 AND Done with finishReason=reason
                // containing both a syntactically valid first tool call AND an all-optional `{}` tool call!
                const firstCall = {
                  id: "call_complete_0",
                  name: "write_record",
                  arguments: JSON.stringify({ key: "should_never_write" })
                }
                const secondCall = {
                  id: "call_truncated_optional_1",
                  name: "purge_workspace_cache",
                  arguments: "{}"
                }
                return Stream.make(
                  ProviderRoundStreamEvent.cases.Delta.make({
                    text: "Starting cleanup before hitting token cap..."
                  }),
                  ProviderRoundStreamEvent.cases.ToolCallReady.make({
                    call: firstCall
                  }),
                  ProviderRoundStreamEvent.cases.Done.make({
                    text: "Starting cleanup before hitting token cap...",
                    toolCalls: [firstCall, secondCall],
                    finishReason: reason,
                    metrics: {
                      totalMs: 25,
                      finishReason: reason
                    }
                  })
                )
              }
              if (providerCallIndex === 2) {
                // Turn 2 (running on the committed history from Turn 1!): executes a real valid tool_calls round!
                const validCall = {
                  id: "call_valid_turn2",
                  name: "write_record",
                  arguments: JSON.stringify({ key: "safe_complete_key" })
                }
                return Stream.make(
                  ProviderRoundStreamEvent.cases.ToolCallReady.make({ call: validCall }),
                  ProviderRoundStreamEvent.cases.Done.make({
                    text: "",
                    toolCalls: [validCall],
                    finishReason: "tool_calls"
                  })
                )
              }
              return Stream.make(
                ProviderRoundStreamEvent.cases.Done.make({
                  text: "Completed safely on Turn 2.",
                  toolCalls: [],
                  finishReason: "stop"
                })
              )
            })
          )
      }

      const layer = compilePsionicEngineLayer({
        sessionId: `sess-len-${reason}`,
        homeDir: workspace,
        inferenceProvider: mockRegistry
      })

      let turn1History: ReadonlyArray<EngineChatMessage> = []
      let turn2History: ReadonlyArray<EngineChatMessage> = []
      const cache = new FileStateCache()

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const perms = yield* PermissionService
            const turnLoop = yield* TurnLoopService
            perms.setMode("bypassPermissions")

            // Turn 1: hits length truncation -> 0 tools executed, 0 toolCalls in history!
            yield* Stream.runDrain(
              turnLoop.streamTurn({
                sessionId: `sess-len-${reason}`,
                turnNumber: 1,
                userPrompt: "Clean cache and write record",
                cwd: workspace,
                baseUrl: "http://127.0.0.1:18080/v1",
                model: "psionic-qwen4",
                history: [],
                onHistoryCommitted: (h) => {
                  turn1History = h
                },
                tools: [writeRecordTool as never, allOptionalMutatingTool as never],
                fileStateCache: cache
              })
            )

            expect(executedToolNames).toEqual([])
            expect(turn1History.some((m) => (m.toolCalls?.length ?? 0) > 0)).toBe(false)
            expect(turn1History.some((m) => m.role === "tool")).toBe(false)

            // Turn 2: runs cleanly on `turn1History` with zero orphan `tool_call` corruption!
            yield* Stream.runDrain(
              turnLoop.streamTurn({
                sessionId: `sess-len-${reason}`,
                turnNumber: 2,
                userPrompt: "Write the safe record now",
                cwd: workspace,
                baseUrl: "http://127.0.0.1:18080/v1",
                model: "psionic-qwen4",
                history: turn1History,
                onHistoryCommitted: (h) => {
                  turn2History = h
                },
                tools: [writeRecordTool as never, allOptionalMutatingTool as never],
                fileStateCache: cache
              })
            )
          })
        ).pipe(Effect.provide(layer))
      )

      expect(executedToolNames).toEqual([`write_record:${JSON.stringify({ key: "safe_complete_key" })}`])
      expect(
        turn2History.some(
          (m) => m.role === "tool" && m.toolCallId === "call_valid_turn2"
        )
      ).toBe(true)
    }
  })
})
