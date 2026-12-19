import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import { describe, expect, it } from "vitest"
import {
  decodeSessionLogTurnEventOption,
  SessionLogEntry
} from "../src/protocol/events.ts"
import {
  compilePsionicEngineLayer,
  EngineToolInvocation,
  EngineTurnEvent,
  isMeaningfulProviderOutputEvent,
  makeToolCallId,
  makeTurnId,
  normalizePersistedToolInvocation,
  projectTurnEventsToToolInvocations,
  ProviderRoundStreamEvent,
  ToolPipeline,
  TurnLoopService,
  type EngineChatMessage,
  type InferenceProviderRegistryShape
} from "../src/psionic-engine/index.ts"
import type { WorkspaceTool } from "../src/tools/workspaceTools.ts"

describe("VAI-01 (#14921): Typed SessionLogTurnEvent, 7-State EngineToolInvocation, Ping & Single-Point Scrubbing", () => {
  it("classifies Ping and Phase as non-output keepalive/metadata events", () => {
    expect(
      isMeaningfulProviderOutputEvent(
        ProviderRoundStreamEvent.cases.Ping.make({ timestampMs: 1_700_000_000_000 })
      )
    ).toBe(false)
    expect(
      isMeaningfulProviderOutputEvent(
        ProviderRoundStreamEvent.cases.Phase.make({ phase: "prefill", detail: "kv-warm" })
      )
    ).toBe(false)
    expect(
      isMeaningfulProviderOutputEvent(
        ProviderRoundStreamEvent.cases.ReasoningDelta.make({ text: "thinking" })
      )
    ).toBe(true)
    expect(
      isMeaningfulProviderOutputEvent(ProviderRoundStreamEvent.cases.Delta.make({ text: "hi" }))
    ).toBe(true)
    expect(
      isMeaningfulProviderOutputEvent(
        ProviderRoundStreamEvent.cases.ToolCallDraft.make({
          id: "call_1",
          name: "read",
          argumentsLength: 10
        })
      )
    ).toBe(true)
    expect(
      isMeaningfulProviderOutputEvent(
        ProviderRoundStreamEvent.cases.ToolCallReady.make({
          call: { id: "call_1", name: "read", arguments: "{\"path\":\"a.ts\"}" }
        })
      )
    ).toBe(true)
    expect(
      isMeaningfulProviderOutputEvent(
        ProviderRoundStreamEvent.cases.Done.make({ text: "done", toolCalls: [] })
      )
    ).toBe(true)
  })

  it("projects all 7 EngineToolInvocation states and normalizes evolved static schemas to dynamic: false", () => {
    const turnId = makeTurnId("s1:turn_1")
    const id1 = makeToolCallId("call_stream")
    const id2 = makeToolCallId("call_avail")
    const id3 = makeToolCallId("call_ask")
    const id4 = makeToolCallId("call_approved_wait")
    const id5 = makeToolCallId("call_ok")
    const id6 = makeToolCallId("call_err")
    const id7 = makeToolCallId("call_denied")

    const projected = projectTurnEventsToToolInvocations(
      [
        EngineTurnEvent.cases.ToolCallDraft.make({
          id: id1,
          turnId,
          name: "read",
          argumentsLength: 5
        }),
        EngineTurnEvent.cases.ToolCallReady.make({
          call: { id: String(id2), name: "grep", arguments: "{\"pattern\":\"foo\"}" },
          turnId
        }),
        EngineTurnEvent.cases.ToolCallStart.make({
          id: id3,
          turnId,
          name: "bash",
          summary: "rm -rf build",
          rawArgs: "{\"command\":\"rm -rf build\"}"
        }),
        EngineTurnEvent.cases.ToolCallStart.make({
          id: id4,
          turnId,
          name: "bash",
          summary: "git push",
          rawArgs: "{\"command\":\"git push\"}"
        }),
        EngineTurnEvent.cases.ToolCallStart.make({
          id: id5,
          turnId,
          name: "read",
          summary: "read a.ts",
          rawArgs: "{\"path\":\"a.ts\"}"
        }),
        EngineTurnEvent.cases.ToolCallProgress.make({
          id: id5,
          turnId,
          name: "read",
          detail: "reading...",
          chunk: "partial line"
        }),
        EngineTurnEvent.cases.ToolCallResult.make({
          id: id5,
          turnId,
          name: "read",
          ok: true,
          preview: "read 10 lines",
          content: "export const x = 1"
        }),
        EngineTurnEvent.cases.ToolCallResult.make({
          id: id6,
          turnId,
          name: "edit",
          ok: false,
          preview: "match failed",
          content: "Error: target string not found",
          rawArgs: "{\"path\":\"a.ts\"}"
        }),
        EngineTurnEvent.cases.ToolCallResult.make({
          id: id7,
          turnId,
          name: "bash",
          ok: false,
          preview: "permission denied",
          content: "Permission denied: destructive command",
          rawArgs: "{\"command\":\"rm -rf /\"}"
        })
      ],
      [
        { toolCallId: String(id3), approvalId: "apr_3", requestReason: "confirm build clean" },
        {
          toolCallId: String(id4),
          approvalId: "apr_4",
          approved: true,
          decisionReason: "user approved"
        }
      ]
    )

    expect(projected.map((p) => p.state._tag)).toEqual([
      "InputStreaming",
      "InputAvailable",
      "ApprovalRequested",
      "ApprovalResponded",
      "OutputAvailable",
      "OutputError",
      "OutputDenied"
    ])

    // Validate full Schema round-trip on every projected invocation
    for (const item of projected) {
      const encoded = Schema.encodeSync(EngineToolInvocation)(item)
      const decoded = Schema.decodeUnknownSync(EngineToolInvocation)(encoded)
      expect(decoded).toEqual(item)
    }

    // Schema evolution fallback: static tool removed or incompatible becomes dynamic: false
    const knownStatic = new Set(["read", "grep"])
    const normalizedKnown = normalizePersistedToolInvocation(projected[4]!, knownStatic)
    expect(normalizedKnown.dynamic).toBeUndefined()

    const normalizedRemoved = normalizePersistedToolInvocation(projected[5]!, knownStatic)
    expect(normalizedRemoved.dynamic).toBe(false)

    const normalizedIncompatible = normalizePersistedToolInvocation(
      projected[1]!,
      knownStatic,
      () => false
    )
    expect(normalizedIncompatible.dynamic).toBe(false)
  })

  it("decodes typed EngineTurnEvent inside SessionLogEntry while keeping legacy rows compatible", () => {
    const turnEv = EngineTurnEvent.cases.Delta.make({
      turnId: makeTurnId("s1:turn_2"),
      text: "hello effect"
    })
    const typedRow = Schema.decodeUnknownSync(SessionLogEntry)({
      seq: 1,
      sessionID: "s1",
      timestamp: "2026-12-19T20:00:00.000Z",
      type: "turn_event",
      turnNumber: 2,
      event: turnEv
    })
    const extracted = decodeSessionLogTurnEventOption(typedRow)
    expect(Option.isSome(extracted)).toBe(true)
    if (Option.isSome(extracted)) {
      expect(extracted.value).toEqual(turnEv)
    }

    const legacyRow = Schema.decodeUnknownSync(SessionLogEntry)({
      seq: 2,
      sessionID: "s1",
      timestamp: "2026-12-19T20:00:01.000Z",
      type: "session_rewound",
      event: { legacyRewindSummary: "2 turns" }
    })
    expect(Option.isNone(decodeSessionLogTurnEventOption(legacyRow))).toBe(true)
  })

  it("scrubs tool errors and secrets once upstream so model history and UI ToolCallResult never diverge", async () => {
    const observedUiToolResults: Array<string> = []
    let committedHistory: ReadonlyArray<EngineChatMessage> = []
    let roundCount = 0

    const fakeProvider: InferenceProviderRegistryShape = {
      streamRaw: () => Stream.empty,
      streamRound: () => {
        roundCount += 1
        if (roundCount === 1) {
          return Stream.fromIterable([
            ProviderRoundStreamEvent.cases.Ping.make({ timestampMs: 1 }),
            ProviderRoundStreamEvent.cases.ToolCallReady.make({
              call: {
                id: "call_err_1",
                name: "failing_api",
                arguments: "{}"
              }
            }),
            ProviderRoundStreamEvent.cases.Done.make({
              text: "",
              reasoningText: "signed reasoning step 1",
              thoughtSignature: "sig_round_1",
              toolCalls: [
                {
                  id: "call_err_1",
                  name: "failing_api",
                  arguments: "{}",
                  thoughtSignature: "sig_round_1"
                }
              ]
            })
          ])
        }
        return Stream.fromIterable([
          ProviderRoundStreamEvent.cases.Delta.make({ text: "Handled scrubbed error cleanly." }),
          ProviderRoundStreamEvent.cases.Done.make({
            text: "Handled scrubbed error cleanly.",
            toolCalls: []
          })
        ])
      },
      prewarmPrefix: () => Effect.void,
      abortPrewarm: () => Effect.void
    }

    const failingTool: WorkspaceTool = {
      name: "failing_api",
      description: "Simulates upstream error containing a bearer secret",
      origin: "builtin",
      parameters: { type: "object", properties: {}, required: [] },
      readOnly: true,
      concurrencySafe: true,
      destructive: false,
      isEnabled: () => true,
      isReadOnly: () => true,
      isConcurrencySafe: () => true,
      isDestructive: () => false,
      summarizeArgs: () => "failing_api",
      executeRaw: () =>
        Effect.succeed({
          ok: false,
          preview: "HTTP 502 sk-secret-token-999",
          content: "Error: upstream failed with Authorization Bearer sk-secret-token-999"
        })
    }

    const layer = compilePsionicEngineLayer({
      sessionId: "sess_vai01_scrub",
      inferenceProvider: fakeProvider
    })

    const program = Effect.gen(function* () {
      const turnLoop = yield* TurnLoopService
      const stream = turnLoop.streamTurn({
        sessionId: "sess_vai01_scrub",
        turnNumber: 1,
        userPrompt: "Call failing_api",
        cwd: process.cwd(),
        baseUrl: "http://127.0.0.1:8093",
        model: "qwen4-local",
        history: [],
        onHistoryCommitted: (h) => {
          committedHistory = h
        },
        tools: [failingTool],
        scrubToolOutput: (_toolName, text) =>
          text.replaceAll("sk-secret-token-999", "[REDACTED_SECRET]")
      })
      yield* Stream.runForEach(stream, (ev) =>
        Effect.sync(() => {
          if (ev._tag === "ToolCallResult") {
            observedUiToolResults.push(ev.content ?? "")
          }
        })
      )
    }).pipe(Effect.provide(layer))

    await Effect.runPromise(program)

    const toolMessages = committedHistory.filter((m) => m.role === "tool")
    expect(toolMessages).toHaveLength(1)
    expect(observedUiToolResults).toHaveLength(1)
    expect(toolMessages[0]!.content).toBe(
      "Error: upstream failed with Authorization Bearer [REDACTED_SECRET]"
    )
    // ADR #24980 invariant: UI ToolCallResult.content and LLM role:"tool" content are byte-identical!
    expect(observedUiToolResults[0]).toBe(toolMessages[0]!.content)
    expect(toolMessages[0]!.content).not.toContain("sk-secret-token-999")
  })

  propTest(
    "ToolPipeline.normalizeUnifiedToolOutcome keeps modelContent === uiContent for all errored tool calls",
    property(
      gen.string({ maxLength: 60 }),
      gen.string({ maxLength: 20 }),
      gen.array(gen.string({ maxLength: 20 }), { maxLength: 3 }),
      async (rawError, secretVal, notes) => {
        const layer = compilePsionicEngineLayer({ sessionId: "pbt_scrub" })
        const outcome = await Effect.runPromise(
          Effect.gen(function* () {
            const pipeline = yield* ToolPipeline
            return pipeline.normalizeUnifiedToolOutcome({
              content: `${rawError}:${secretVal}`,
              preview: `err:${secretVal}`,
              ok: false,
              contextNotes: notes,
              scrub: (s) => (secretVal.length >= 3 ? s.replaceAll(secretVal, "[MASK]") : s)
            })
          }).pipe(Effect.provide(layer))
        )
        expect(outcome.uiContent).toBe(outcome.modelContent)
        if (secretVal.length >= 3) {
          expect(outcome.modelContent).not.toContain(secretVal)
          expect(outcome.scrubbedPreview).not.toContain(secretVal)
        }
      }
    )
  )

  propTest(
    "projectTurnEventsToToolInvocations never regresses terminal tool states on out-of-order late progress",
    property(
      gen.bool(),
      gen.bool(),
      gen.string({ maxLength: 30 }),
      (ok, denied, payload) => {
        const cid = makeToolCallId("call_pbt_1")
        const events: Array<EngineTurnEvent> = [
          EngineTurnEvent.cases.ToolCallDraft.make({
            id: cid,
            name: "bash",
            argumentsLength: 4
          }),
          EngineTurnEvent.cases.ToolCallResult.make({
            id: cid,
            name: "bash",
            ok,
            preview: !ok && denied ? "permission denied" : "done",
            content: payload,
            rawArgs: "{}"
          }),
          // Late out-of-order draft/progress after terminal result must be ignored:
          EngineTurnEvent.cases.ToolCallProgress.make({
            id: cid,
            name: "bash",
            detail: "late chunk",
            chunk: "stale"
          }),
          EngineTurnEvent.cases.ToolCallDraft.make({
            id: cid,
            name: "bash",
            argumentsLength: 99
          })
        ]
        const projected = projectTurnEventsToToolInvocations(events)
        expect(projected).toHaveLength(1)
        const stateTag = projected[0]!.state._tag
        if (ok) {
          expect(stateTag).toBe("OutputAvailable")
          if (projected[0]!.state._tag === "OutputAvailable") {
            expect(projected[0]!.state.preliminary).toBeUndefined()
            expect(projected[0]!.state.content).toBe(payload)
          }
        } else if (denied) {
          expect(stateTag).toBe("OutputDenied")
        } else {
          expect(stateTag).toBe("OutputError")
        }
      }
    )
  )
})
