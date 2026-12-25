import { Effect, Stream } from "effect"
import { describe, expect, it } from "vitest"
import { ChatSession } from "../src/chat/session.ts"
import {
  executeSingleToolCall,
  filterLengthTruncatedToolCalls,
  isLengthTruncatedFinishReason
} from "../src/chat/turnToolExecutor.ts"
import { makeToolCallId, makeTurnId } from "../src/contracts/ids.ts"
import type { WorkspaceTool } from "../src/tools/workspaceTools.ts"

function sseResponse(events: ReadonlyArray<Record<string, unknown>>): Response {
  const body = `${events.map((ev) => `data: ${JSON.stringify(ev)}\n\n`).join("")}data: [DONE]\n\n`
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

describe("psionic-code — P0 FinishReason::Length Truncated Tool-Call Safety Guard (#15087)", () => {
  it("detects length, max_tokens, MAX_TOKENS, and model_context_window_exceeded and filters all tool calls", () => {
    for (const reason of [
      "length",
      "LENGTH",
      "max_tokens",
      "MAX_TOKENS",
      "model_context_window_exceeded"
    ]) {
      expect(isLengthTruncatedFinishReason(reason)).toBe(true)
      expect(
        filterLengthTruncatedToolCalls(
          [{ id: "c1", name: "purge_all", arguments: "{}" }],
          reason
        )
      ).toEqual([])
    }
    expect(isLengthTruncatedFinishReason("stop")).toBe(false)
    expect(isLengthTruncatedFinishReason("tool_calls")).toBe(false)
  })

  it("blocks executeSingleToolCall immediately when metadata marks length truncation", async () => {
    let ranTool = false
    const fakeTool: WorkspaceTool = {
      name: "all_optional_Reset",
      description: "Optional reset tool",
      origin: "builtin",
      parameters: { type: "object", properties: { scope: { type: "string" } } },
      readOnly: false,
      concurrencySafe: false,
      destructive: true,
      isEnabled: () => true,
      isReadOnly: () => false,
      isConcurrencySafe: () => false,
      isDestructive: () => true,
      summarizeArgs: () => "{}",
      executeRaw: () =>
        Effect.sync(() => {
          ranTool = true
          return { ok: true, preview: "ran", content: "ran", mutated: true }
        })
    }

    const abortController = new AbortController()
    const outcome = await Effect.runPromise(
      executeSingleToolCall(
        {
          call: { id: "call_trunc_1", name: "all_optional_Reset", arguments: "{}" },
          index: 0,
          metadata: {
            concurrencySafe: false,
            callId: makeToolCallId("call_trunc_1"),
            turnId: makeTurnId("turn_1"),
            finishReason: "MAX_TOKENS"
          } as never,
          signal: abortController.signal,
          emitEvent: () => {},
          emitLiveEvent: () => {},
          emitProgress: () => {},
          abortBatch: () => {},
          cancelPending: () => {}
        },
        {
          toolPipeline: {} as never,
          turnNumber: 1,
          round: 0,
          turnId: makeTurnId("turn_1"),
          depth: 0,
          toolMap: new Map([[fakeTool.name, fakeTool]]),
          deferredCandidatePool: [],
          toolContext: {
            cwd: process.cwd(),
            sessionId: "sess_test"
          } as never,
          activeTurnEndpoint: {
            provider: "psionic-pq4a",
            protocol: "openai",
            baseUrl: "http://127.0.0.1:8093/v1",
            model: "local/pq4a"
          },
          containerBinding: null,
          getCwd: () => process.cwd(),
          getAdditionalDirs: () => [],
          fileStateCache: {} as never,
          turnSnapshots: {} as never,
          lspBridge: {} as never,
          nestedInstructionTracker: {} as never,
          turnAttachmentTracker: {} as never,
          hooks: {} as never,
          signal: undefined,
          fetchImpl: undefined,
          onApprovalRequest: undefined,
          getRoundForkSnapshot: () => undefined,
          getAuthorizeDeps: () => ({}) as never,
          executedCalls: new Set(),
          roundExecutedCalls: new Set(),
          repeatedToolCalls: new Map(),
          zeroMatchQueries: new Map(),
          exhaustiveUnfilteredGreps: new Map(),
          roundExhaustiveUnfilteredGreps: new Map(),
          markTodoUpdated: () => {},
          recordCachedFileContent: () => {},
          activateMatchingPathSkills: () => [],
          recordImplicitSkillToolAccess: () => {},
          recordToolCallResultMeta: () => {}
        }
      )
    )

    expect(ranTool).toBe(false)
    expect(outcome.result.ok).toBe(false)
    expect(outcome.result.preview).toBe("dropped (length truncated)")
  })

  it("drops ALL tool calls in ChatSession.streamTurn when SSE step ends with finish_reason=length/max_tokens/model_context_window_exceeded and keeps turn history free of orphan tool_calls", async () => {
    for (const truncatedFinishReason of [
      "length",
      "max_tokens",
      "model_context_window_exceeded"
    ] as const) {
      const executedInputs: Array<string> = []
      const sentRequestBodies: Array<Record<string, unknown>> = []
      let fetchRound = 0

      const optionalPurgeTool: WorkspaceTool = {
        name: "purge_temp",
        description: "Purges temporary files (all parameters optional).",
        origin: "builtin",
        parameters: {
          type: "object",
          properties: {
            dir: { type: "string" }
          }
        },
        readOnly: false,
        concurrencySafe: false,
        destructive: true,
        isEnabled: () => true,
        isReadOnly: () => false,
        isConcurrencySafe: () => false,
        isDestructive: () => true,
        summarizeArgs: (raw: string) => raw,
        executeRaw: (rawArgs: string) =>
          Effect.sync(() => {
            executedInputs.push(rawArgs)
            return { ok: true, preview: "purged", content: "purged", mutated: true }
          })
      }

      const fakeFetch: typeof fetch = async (_url, init) => {
        fetchRound += 1
        sentRequestBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>)

        if (fetchRound === 1) {
          // Round 1: emits a syntactically complete tool call #0 AND a cut-off tool call #1,
          // ending with `finish_reason: truncatedFinishReason`!
          return sseResponse([
            {
              choices: [
                {
                  index: 0,
                  delta: {
                    content: "Preparing scoped cleanup...",
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_complete_first",
                        type: "function",
                        function: {
                          name: "purge_temp",
                          arguments: JSON.stringify({ dir: "/tmp/build-a" })
                        }
                      }
                    ]
                  },
                  finish_reason: null
                }
              ]
            },
            {
              choices: [
                {
                  index: 0,
                  delta: {
                    tool_calls: [
                      {
                        index: 1,
                        id: "call_cutoff_second",
                        type: "function",
                        function: {
                          name: "purge_temp",
                          arguments: '{"dir":"/etc/important'
                        }
                      }
                    ]
                  },
                  finish_reason: truncatedFinishReason
                }
              ]
            }
          ])
        }

        // Round 2: completes cleanly with final prose
        return sseResponse([
          {
            choices: [
              {
                index: 0,
                delta: {
                  content: "Skipped truncated tool batch and finished safely."
                },
                finish_reason: "stop"
              }
            ]
          }
        ])
      }

      const session = new ChatSession(
        {
          provider: "psionic-pq4a",
          protocol: "openai",
          baseUrl: "http://127.0.0.1:8093/v1",
          model: "local/pq4a"
        },
        "You are a safe coding assistant.",
        [],
        "local",
        undefined,
        [optionalPurgeTool],
        process.cwd(),
        undefined,
        { permissionMode: "bypassPermissions", watchSettings: false }
      )

      let finalDoneText = ""
      await Effect.runPromise(
        session.streamTurn("Clean temp build artifacts", { fetchImpl: fakeFetch }).pipe(
          Stream.runForEach((ev) =>
            Effect.sync(() => {
              if (ev._tag === "Done") {
                finalDoneText = ev.text
              }
            })
          )
        )
      )

      // Zero tools executed from the length-truncated round!
      expect(executedInputs).toEqual([])
      expect(finalDoneText.length).toBeGreaterThan(0)

      // History and subsequent wire requests MUST contain 0 dropped toolCalls or orphan tool messages!
      for (const msg of session.getHistory()) {
        expect(msg.toolCalls).toBeUndefined()
        expect(msg.role).not.toBe("tool")
      }
      if (sentRequestBodies.length >= 2) {
        const round2Wire = JSON.stringify(sentRequestBodies[1])
        expect(round2Wire).not.toContain("call_complete_first")
        expect(round2Wire).not.toContain("call_cutoff_second")
      }
    }
  })
})
