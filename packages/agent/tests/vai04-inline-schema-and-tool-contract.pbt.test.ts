import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { describe, expect, it } from "vitest"
import {
  addToolInputExamplesMiddleware,
  compilePsionicEngineLayer,
  makeSimulatedInferenceProvider,
  ProviderRoundStreamEvent,
  TurnLoopService,
  type EngineChatMessage,
  type EngineInferenceStreamRequest
} from "../src/psionic-engine/index.ts"
import { inlineNonRecursiveJsonSchemaDefs } from "../src/tools/inlineJsonSchema.ts"
import { toWireToolDefinitions, type WorkspaceTool } from "../src/tools/workspaceTools.ts"

function countJsonRefs(node: unknown): number {
  if (typeof node !== "object" || node === null) return 0
  if (Array.isArray(node)) {
    return node.reduce((sum, item) => sum + countJsonRefs(item), 0)
  }
  let count = typeof (node as Record<string, unknown>).$ref === "string" ? 1 : 0
  for (const val of Object.values(node)) {
    count += countJsonRefs(val)
  }
  return count
}

describe("VAI-04 (#14924): $defs-Free Inline JSON Schema & Dual-Output ToolContract", () => {
  propTest(
    "1. inlineNonRecursiveJsonSchemaDefs eliminates 100% of $defs and $ref on arbitrary DAG schemas",
    property(
      gen.int({ min: 1, max: 6 }),
      gen.array(gen.bool(), { minLength: 2, maxLength: 6 }),
      (leafCount, chainMask) => {
        const defs: Record<string, unknown> = {}
        for (let i = 0; i < leafCount; i += 1) {
          defs[`Def_${i}`] =
            i === 0
              ? { type: "string", minLength: 1 }
              : {
                  type: "object",
                  properties: {
                    prev: {
                      $ref: `#/$defs/Def_${i - 1}`,
                      ...(chainMask[i % chainMask.length] ? { description: `step_${i}` } : {})
                    },
                    idx: { type: "integer" }
                  },
                  required: ["prev", "idx"]
                }
        }

        const rootSchema: Record<string, unknown> = {
          type: "object",
          properties: {
            first: { $ref: "#/$defs/Def_0" },
            deepest: { $ref: `#/$defs/Def_${leafCount - 1}`, description: "top_desc" }
          },
          required: ["first", "deepest"],
          $defs: defs
        }

        const inlined = inlineNonRecursiveJsonSchemaDefs(rootSchema, {
          enforceClosedObjects: true
        })

        expect(Object.hasOwn(inlined, "$defs")).toBe(false)
        expect(Object.hasOwn(inlined, "definitions")).toBe(false)
        expect(countJsonRefs(inlined)).toBe(0)
        expect(inlined.additionalProperties).toBe(false)

        const props = inlined.properties as Record<string, Record<string, unknown>>
        expect(props.deepest?.description).toBe("top_desc")
      }
    )
  )

  it("2. inlineNonRecursiveJsonSchemaDefs preserves self and mutual $ref cycles while inlining non-cyclic helper defs", () => {
    const schemaWithCycleAndHelper: Record<string, unknown> = {
      type: "object",
      properties: {
        ast: { $ref: "#/$defs/Expr" },
        rootSpan: { $ref: "#/$defs/SourceSpan" }
      },
      required: ["ast"],
      $defs: {
        SourceSpan: {
          type: "object",
          properties: {
            line: { type: "integer" },
            col: { type: "integer" }
          },
          required: ["line", "col"]
        },
        Expr: {
          type: "object",
          properties: {
            span: { $ref: "#/$defs/SourceSpan" },
            term: { $ref: "#/$defs/Term" }
          },
          required: ["term"]
        },
        Term: {
          type: "object",
          properties: {
            op: { type: "string" },
            nested: {
              type: "array",
              items: { $ref: "#/$defs/Expr" }
            }
          },
          required: ["op"]
        }
      }
    }

    const result = inlineNonRecursiveJsonSchemaDefs(schemaWithCycleAndHelper)
    const retainedDefs = result.$defs as Record<string, Record<string, unknown>>

    // Non-cyclic helper `SourceSpan` is completely inlined & removed from $defs
    expect(Object.hasOwn(retainedDefs, "SourceSpan")).toBe(false)
    // Mutual cycle `Expr <-> Term` stays intact in $defs without infinite recursion
    expect(Object.hasOwn(retainedDefs, "Expr")).toBe(true)
    expect(Object.hasOwn(retainedDefs, "Term")).toBe(true)

    const exprProps = retainedDefs.Expr?.properties as Record<string, Record<string, unknown>>
    expect(Object.hasOwn(exprProps.span ?? {}, "$ref")).toBe(false)
    expect(exprProps.span?.type).toBe("object")
  })

  it("3. WorkspaceTool.toModelOutput sends compact projection to LLM while preserving full uiContent on ToolCallResult, and forwards inputExamples", async () => {
    const richTerminalTable =
      "┌──────────┬────────┐\n│ File     │ Lines  │\n├──────────┼────────┤\n│ index.ts │ 1,420  │\n└──────────┴────────┘"
    const compactModelJson = '{"file":"index.ts","lines":1420}'

    const inspectTool: WorkspaceTool = {
      name: "inspect_stats",
      description: "Inspect repository file line counts",
      origin: "builtin",
      parameters: {
        type: "object",
        properties: { path: { type: "string" } },
        required: ["path"]
      },
      readOnly: true,
      concurrencySafe: true,
      destructive: false,
      replay: "safe",
      inputExamples: [{ path: "src/index.ts" }],
      toModelOutput: () => ({
        content: compactModelJson,
        preview: "index.ts (1,420 lines)"
      }),
      isEnabled: () => true,
      isReadOnly: () => true,
      isConcurrencySafe: () => true,
      isDestructive: () => false,
      summarizeArgs: (raw) => raw,
      executeRaw: () =>
        Effect.succeed({
          ok: true,
          preview: "table rendered",
          content: richTerminalTable,
          rawOutput: richTerminalTable
        })
    }

    // Wire tool definitions retain inputExamples for addToolInputExamplesMiddleware
    const wire = toWireToolDefinitions([inspectTool])
    expect(wire[0]?.inputExamples).toEqual([{ path: "src/index.ts" }])

    const recordedRequests: Array<EngineInferenceStreamRequest> = []
    const sim = makeSimulatedInferenceProvider({
      recordedRequests,
      rounds: [
        {
          events: [
            ProviderRoundStreamEvent.cases.ToolCallReady.make({
              call: {
                id: "call_stats_1",
                name: "inspect_stats",
                arguments: '{"path":"src/index.ts"}'
              }
            }),
            ProviderRoundStreamEvent.cases.Done.make({
              text: "",
              toolCalls: [
                {
                  id: "call_stats_1",
                  name: "inspect_stats",
                  arguments: '{"path":"src/index.ts"}'
                }
              ]
            })
          ]
        },
        {
          events: [
            ProviderRoundStreamEvent.cases.Delta.make({ text: "1420 lines." }),
            ProviderRoundStreamEvent.cases.Done.make({ text: "1420 lines.", toolCalls: [] })
          ]
        }
      ]
    })

    let committedHistory: ReadonlyArray<EngineChatMessage> = []
    const layer = compilePsionicEngineLayer({
      sessionId: "sess_vai04_dual",
      inferenceProvider: sim,
      inferenceMiddlewares: [addToolInputExamplesMiddleware()]
    })

    const events = await Effect.runPromise(
      Effect.gen(function* () {
        const turnLoop = yield* TurnLoopService
        return yield* Stream.runCollect(
          turnLoop.streamTurn({
            sessionId: "sess_vai04_dual",
            turnNumber: 1,
            userPrompt: "How many lines in index.ts?",
            cwd: process.cwd(),
            baseUrl: "http://127.0.0.1:8093",
            model: "qwen4-local",
            history: [],
            onHistoryCommitted: (h) => {
              committedHistory = h
            },
            tools: [inspectTool]
          })
        )
      }).pipe(Effect.provide(layer))
    )

    // UI event receives the full rich terminal table
    const toolResultEv = events.find((ev) => ev._tag === "ToolCallResult")
    expect(toolResultEv?._tag).toBe("ToolCallResult")
    if (toolResultEv?._tag === "ToolCallResult") {
      expect(toolResultEv.content).toBe(richTerminalTable)
      expect(toolResultEv.preview).toBe("index.ts (1,420 lines)")
    }

    // LLM history & Round 2 request receive the compact JSON string (`toModelOutput`)
    const toolMsg = committedHistory.find((m) => m.role === "tool")
    expect(toolMsg?.content).toBe(compactModelJson)

    // Middleware injected inputExamples into wire tool description and stripped wire key
    const round1Tools = recordedRequests[0]?.tools as ReadonlyArray<Record<string, unknown>>
    expect(Object.hasOwn(round1Tools[0] ?? {}, "inputExamples")).toBe(false)
    expect(String(round1Tools[0]?.description)).toContain('{"path":"src/index.ts"}')
  })
})
