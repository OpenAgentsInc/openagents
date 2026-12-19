import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Stream from "effect/Stream"
import { describe, expect, it } from "vitest"
import {
  addToolInputExamplesMiddleware,
  compilePsionicEngineLayer,
  defaultSettingsMiddleware,
  extractThinkTagReasoningMiddleware,
  InferenceProviderRegistry,
  makeSimulatedInferenceProvider,
  makeSimulatedInferenceProviderLayer,
  provideInferenceMiddlewares,
  ProviderRoundStreamEvent,
  TurnLoopService,
  wrapInferenceProvider,
  type EngineInferenceStreamRequest,
  type InferenceMiddleware
} from "../src/psionic-engine/index.ts"
import type { WorkspaceTool } from "../src/tools/workspaceTools.ts"

const BASE_REQ: EngineInferenceStreamRequest = {
  sessionId: "sess_vai03",
  turnId: "turn_vai03_1",
  baseUrl: "http://127.0.0.1:8093",
  model: "qwen4-local",
  messages: [{ role: "user", content: "hello" }]
}

describe("VAI-03 (#14923): LayerNode-Composable InferenceMiddleware Algebra", () => {
  it("1. satisfies middleware composition laws (identity, top-down request, outside-in stream, associativity)", async () => {
    const trace: Array<string> = []
    const base = makeSimulatedInferenceProvider({
      rounds: [
        {
          events: [
            ProviderRoundStreamEvent.cases.Delta.make({ text: "core" }),
            ProviderRoundStreamEvent.cases.Done.make({ text: "core", toolCalls: [] })
          ],
          inspectRequest: (req) => {
            trace.push(`base:req:${req.headers?.["x-chain"] ?? ""}`)
          }
        },
        {
          events: [
            ProviderRoundStreamEvent.cases.Delta.make({ text: "core" }),
            ProviderRoundStreamEvent.cases.Done.make({ text: "core", toolCalls: [] })
          ]
        }
      ]
    })

    // Identity law
    expect(wrapInferenceProvider(base, [])).toBe(base)

    const mwOuter: InferenceMiddleware = {
      name: "outer",
      transformRequest: (req) =>
        Effect.sync(() => {
          trace.push("outer:req")
          return {
            ...req,
            headers: {
              ...(req.headers ?? {}),
              "x-chain": `${req.headers?.["x-chain"] ?? ""}O`
            }
          }
        }),
      wrapRoundStream: ({ doStreamRound }) =>
        Stream.map(doStreamRound(), (ev) => {
          if (ev._tag === "Delta") {
            trace.push("outer:delta")
            return ProviderRoundStreamEvent.cases.Delta.make({ text: `[outer:${ev.text}]` })
          }
          return ev
        })
    }

    const mwInner: InferenceMiddleware = {
      name: "inner",
      transformRequest: (req) =>
        Effect.sync(() => {
          trace.push("inner:req")
          return {
            ...req,
            headers: {
              ...(req.headers ?? {}),
              "x-chain": `${req.headers?.["x-chain"] ?? ""}I`
            }
          }
        }),
      wrapRoundStream: ({ doStreamRound }) =>
        Stream.map(doStreamRound(), (ev) => {
          if (ev._tag === "Delta") {
            trace.push("inner:delta")
            return ProviderRoundStreamEvent.cases.Delta.make({ text: `(inner:${ev.text})` })
          }
          return ev
        })
    }

    const composedDirect = wrapInferenceProvider(base, [mwOuter, mwInner])
    const events1 = await Effect.runPromise(Stream.runCollect(composedDirect.streamRound!(BASE_REQ)))

    expect(trace).toEqual([
      "outer:req",
      "inner:req",
      "base:req:OI",
      "inner:delta",
      "outer:delta"
    ])
    expect(events1[0]).toEqual(
      ProviderRoundStreamEvent.cases.Delta.make({ text: "[outer:(inner:core)]" })
    )

    // Associativity: wrap(wrap(base, [mwInner]), [mwOuter]) produces identical output
    const composedNested = wrapInferenceProvider(wrapInferenceProvider(base, [mwInner]), [mwOuter])
    const events2 = await Effect.runPromise(Stream.runCollect(composedNested.streamRound!(BASE_REQ)))
    expect(events2).toEqual(events1)
  })

  it("2. defaultSettingsMiddleware applies fallback defaults without clobbering explicit request fields", async () => {
    const recorded: Array<EngineInferenceStreamRequest> = []
    const layer = provideInferenceMiddlewares(
      makeSimulatedInferenceProviderLayer({
        rounds: [
          { events: [ProviderRoundStreamEvent.cases.Done.make({ text: "ok", toolCalls: [] })] },
          { events: [ProviderRoundStreamEvent.cases.Done.make({ text: "ok", toolCalls: [] })] }
        ],
        recordedRequests: recorded
      }),
      [
        defaultSettingsMiddleware({
          temperature: 0.2,
          maxTokens: 4096,
          reasoningEffort: "medium",
          strictTools: true,
          headers: { "x-default": "1", "x-override": "default" }
        })
      ]
    )

    await Effect.runPromise(
      Effect.gen(function* () {
        const provider = yield* InferenceProviderRegistry
        yield* Stream.runDrain(provider.streamRound!(BASE_REQ))
        yield* Stream.runDrain(
          provider.streamRound!({
            ...BASE_REQ,
            temperature: 0.9,
            headers: { "x-override": "caller" }
          })
        )
      }).pipe(Effect.provide(layer))
    )

    expect(recorded[0]?.temperature).toBe(0.2)
    expect(recorded[0]?.maxTokens).toBe(4096)
    expect(recorded[0]?.reasoningEffort).toBe("medium")
    expect(recorded[0]?.strictTools).toBe(true)
    expect(recorded[0]?.headers).toEqual({ "x-default": "1", "x-override": "default" })

    expect(recorded[1]?.temperature).toBe(0.9)
    expect(recorded[1]?.headers).toEqual({ "x-default": "1", "x-override": "caller" })
  })

  propTest(
    "3. extractThinkTagReasoningMiddleware splits <think>...</think> across arbitrary chunk boundaries",
    property(
      gen.string({ maxLength: 24 }),
      gen.string({ maxLength: 32 }),
      gen.string({ maxLength: 24 }),
      gen.string({ maxLength: 32 }),
      gen.string({ maxLength: 24 }),
      gen.array(gen.int({ min: 1, max: 7 }), { minLength: 1, maxLength: 60 }),
      gen.bool(),
      async (prefix, thought1, middle, thought2, suffix, chunkSteps, startWithReasoning) => {
        const clean = (s: string) => s.replace(/[<>]/g, "")
        const p = clean(prefix)
        const t1 = clean(thought1)
        const m = clean(middle)
        const t2 = clean(thought2)
        const s = clean(suffix)

        const fullRaw = startWithReasoning
          ? `${t1}</think>${m}<think>${t2}</think>${s}`
          : `${p}<think>${t1}</think>${m}<think>${t2}</think>${s}`
        const expectedReasoning = `${t1}${t2}`
        const expectedContent = startWithReasoning ? `${m}${s}` : `${p}${m}${s}`

        const chunks: Array<string> = []
        let cursor = 0
        let stepIdx = 0
        while (cursor < fullRaw.length) {
          const size = chunkSteps[stepIdx % chunkSteps.length] ?? 1
          chunks.push(fullRaw.slice(cursor, cursor + size))
          cursor += size
          stepIdx += 1
        }

        const rawEvents: Array<ProviderRoundStreamEvent> = [
          ...chunks.map((c) => ProviderRoundStreamEvent.cases.Delta.make({ text: c })),
          ProviderRoundStreamEvent.cases.Done.make({ text: fullRaw, toolCalls: [] })
        ]

        const wrapped = wrapInferenceProvider(
          makeSimulatedInferenceProvider({ rounds: [{ events: rawEvents }] }),
          [extractThinkTagReasoningMiddleware({ startWithReasoning })]
        )

        const collected = await Effect.runPromise(Stream.runCollect(wrapped.streamRound!(BASE_REQ)))

        const streamedReasoning = collected
          .filter(
            (ev): ev is Extract<ProviderRoundStreamEvent, { readonly _tag: "ReasoningDelta" }> =>
              ev._tag === "ReasoningDelta"
          )
          .map((ev) => ev.text)
          .join("")
        const streamedContent = collected
          .filter(
            (ev): ev is Extract<ProviderRoundStreamEvent, { readonly _tag: "Delta" }> =>
              ev._tag === "Delta"
          )
          .map((ev) => ev.text)
          .join("")
        const doneEv = collected.find(
          (ev): ev is Extract<ProviderRoundStreamEvent, { readonly _tag: "Done" }> =>
            ev._tag === "Done"
        )

        expect(streamedReasoning).toBe(expectedReasoning)
        expect(streamedContent).toBe(expectedContent)
        expect(streamedContent.includes("<think>")).toBe(false)
        expect(streamedContent.includes("</think>")).toBe(false)
        expect(doneEv?.text).toBe(expectedContent)
        expect(doneEv?.reasoningText ?? "").toBe(expectedReasoning)
      }
    )
  )

  it("4. extractThinkTagReasoningMiddleware flushes dangling partial '<thi' tail as content before Done", async () => {
    const raw = "Result: 3 <thi"
    const wrapped = wrapInferenceProvider(
      makeSimulatedInferenceProvider({
        rounds: [
          {
            events: [
              ProviderRoundStreamEvent.cases.Delta.make({ text: "Result: 3 " }),
              ProviderRoundStreamEvent.cases.Delta.make({ text: "<thi" }),
              ProviderRoundStreamEvent.cases.Done.make({ text: raw, toolCalls: [] })
            ]
          }
        ]
      }),
      [extractThinkTagReasoningMiddleware()]
    )

    const collected = await Effect.runPromise(Stream.runCollect(wrapped.streamRound!(BASE_REQ)))
    const deltas = collected
      .filter(
        (ev): ev is Extract<ProviderRoundStreamEvent, { readonly _tag: "Delta" }> =>
          ev._tag === "Delta"
      )
      .map((ev) => ev.text)
      .join("")
    expect(deltas).toBe("Result: 3 <thi")
  })

  it("5. addToolInputExamplesMiddleware appends JSON examples to descriptions and strips wire inputExamples", async () => {
    const recorded: Array<EngineInferenceStreamRequest> = []
    const wrapped = wrapInferenceProvider(
      makeSimulatedInferenceProvider({
        rounds: [{ events: [ProviderRoundStreamEvent.cases.Done.make({ text: "ok", toolCalls: [] })] }],
        recordedRequests: recorded
      }),
      [addToolInputExamplesMiddleware()]
    )

    await Effect.runPromise(
      Stream.runDrain(
        wrapped.streamRound!({
          ...BASE_REQ,
          tools: [
            {
              type: "function",
              function: {
                name: "grep",
                description: "Search files",
                parameters: { type: "object", properties: { pattern: { type: "string" } } },
                inputExamples: [{ pattern: "TurnLoopService" }]
              }
            },
            {
              name: "read_file",
              description: "Read file",
              parameters: { type: "object", properties: { path: { type: "string" } } },
              inputExamples: [{ path: "src/index.ts" }]
            }
          ]
        })
      )
    )

    const wireTools = recorded[0]?.tools as ReadonlyArray<Record<string, unknown>>
    const fn0 = wireTools[0]?.function as Record<string, unknown>
    expect(Object.hasOwn(fn0, "inputExamples")).toBe(false)
    expect(String(fn0.description)).toContain('Search files\n\nInput examples:\n- {"pattern":"TurnLoopService"}')

    const flat1 = wireTools[1] as Record<string, unknown>
    expect(Object.hasOwn(flat1, "inputExamples")).toBe(false)
    expect(String(flat1.description)).toContain('Read file\n\nInput examples:\n- {"path":"src/index.ts"}')
  })

  it("6. makeSimulatedInferenceProvider + compilePsionicEngineLayer verifies KV-cache prefix stability across multi-round turns", async () => {
    const echoTool: WorkspaceTool = {
      name: "echo_val",
      description: "Echoes a string",
      origin: "builtin",
      parameters: { type: "object", properties: {}, required: [] },
      readOnly: true,
      concurrencySafe: true,
      destructive: false,
      isEnabled: () => true,
      isReadOnly: () => true,
      isConcurrencySafe: () => true,
      isDestructive: () => false,
      summarizeArgs: () => "echo_val",
      executeRaw: () => Effect.succeed({ ok: true, preview: "42", content: "42" })
    }

    const sim = makeSimulatedInferenceProvider({
      rounds: [
        {
          events: [
            ProviderRoundStreamEvent.cases.ToolCallReady.make({
              call: { id: "call_1", name: "echo_val", arguments: "{}" }
            }),
            ProviderRoundStreamEvent.cases.Done.make({
              text: "",
              toolCalls: [{ id: "call_1", name: "echo_val", arguments: "{}" }]
            })
          ]
        },
        {
          expectCacheBreak: false,
          events: [
            ProviderRoundStreamEvent.cases.Delta.make({ text: "<think>got 42</think>Answer: 42" }),
            ProviderRoundStreamEvent.cases.Done.make({
              text: "<think>got 42</think>Answer: 42",
              toolCalls: []
            })
          ]
        }
      ]
    })

    const engineLayer = compilePsionicEngineLayer({
      sessionId: "sess_vai03_engine",
      inferenceProvider: sim,
      inferenceMiddlewares: [extractThinkTagReasoningMiddleware()]
    })

    const res = await Effect.runPromise(
      Effect.gen(function* () {
        const turnLoop = yield* TurnLoopService
        return yield* turnLoop.runTurn({
          sessionId: "sess_vai03_engine",
          turnNumber: 1,
          userPrompt: "Compute answer",
          cwd: process.cwd(),
          baseUrl: "http://127.0.0.1:8093",
          model: "qwen4-local",
          history: [],
          onHistoryCommitted: () => {},
          tools: [echoTool]
        })
      }).pipe(Effect.provide(engineLayer))
    )

    expect(res.text).toBe("Answer: 42")
    expect(res.reasoningText).toBe("got 42")
    expect(res.roundsExecuted).toBe(2)

    // Verify expectCacheBreak: false catches an illegal prefix mutation
    const mutatingSim = makeSimulatedInferenceProvider({
      rounds: [
        { events: [ProviderRoundStreamEvent.cases.Done.make({ text: "r1", toolCalls: [] })] },
        {
          expectCacheBreak: false,
          events: [ProviderRoundStreamEvent.cases.Done.make({ text: "r2", toolCalls: [] })]
        }
      ]
    })
    await Effect.runPromise(Stream.runDrain(mutatingSim.streamRound!({ ...BASE_REQ, systemPrompt: "A" })))
    const brokenExit = await Effect.runPromise(
      Effect.exit(Stream.runDrain(mutatingSim.streamRound!({ ...BASE_REQ, systemPrompt: "MUTATED" })))
    )
    expect(Exit.isFailure(brokenExit)).toBe(true)
  })
})
