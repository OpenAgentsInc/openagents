import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { describe, expect, it } from "vitest"
import { makeAgentId, makeSessionId } from "../src/contracts/ids.ts"
import {
  compileContractJsonSchema,
  defineTool,
  TOOL_CONTRACT_DEFAULTS,
  type ToolExecutionContext
} from "../src/contracts/tool.ts"

const TEST_CTX: ToolExecutionContext = {
  cwd: "/tmp",
  sessionId: makeSessionId("sess_vai04"),
  agentId: makeAgentId("agent_vai04")
}

describe("VAI-04 (#14924): Psionic Code ToolContract Dual-Output & Inline JSON Schema", () => {
  it("1. inlines shared/annotated Effect Schema $defs into a flat JSON Schema document", () => {
    const SharedPath = Schema.String.annotate({
      identifier: "WorkspaceRelativePath",
      description: "Relative workspace file path"
    })
    const InputSchema = Schema.Struct({
      source: SharedPath,
      destination: SharedPath,
      overwrite: Schema.optional(Schema.Boolean)
    })

    const compiled = compileContractJsonSchema(InputSchema) as Record<string, unknown>
    expect(Object.hasOwn(compiled, "$defs")).toBe(false)
    expect(JSON.stringify(compiled).includes("$ref")).toBe(false)

    const props = compiled.properties as Record<string, Record<string, unknown>>
    expect(props.source?.type).toBe("string")
    expect(props.destination?.type).toBe("string")
  })

  it("2. defaults replay to 'never' and exposes typed inputExamples, getJsonSchema, and toModelOutput", async () => {
    const SearchInput = Schema.Struct({
      query: Schema.String,
      limit: Schema.optional(Schema.Int)
    })

    const defaultTool = defineTool({
      name: "mutate_item",
      description: "Mutates an item",
      inputSchema: SearchInput,
      execute: (input) => Effect.succeed({ count: 1, query: input.query })
    })
    expect(TOOL_CONTRACT_DEFAULTS.replay).toBe("never")
    expect(defaultTool.replay).toBe("never")

    const readTool = defineTool({
      name: "search_symbols",
      description: "Searches workspace symbols",
      inputSchema: SearchInput,
      replay: "safe",
      isReadOnly: () => true,
      isConcurrencySafe: () => true,
      inputExamples: [{ query: "TurnLoopService", limit: 5 }],
      execute: (input) =>
        Effect.succeed({
          symbols: ["TurnLoopService", "TurnLoopServiceLayer"],
          richMarkdown: `# Symbols for ${input.query}\n- TurnLoopService`
        }),
      toModelOutput: (out, input) => ({
        content: `matches(${input.query})=${out.symbols.join(",")}`,
        preview: `${out.symbols.length} symbol(s)`
      })
    })

    expect(readTool.replay).toBe("safe")
    expect(readTool.inputExamples).toEqual([{ query: "TurnLoopService", limit: 5 }])
    expect(Object.hasOwn(readTool.getJsonSchema() as Record<string, unknown>, "$defs")).toBe(false)

    const execOut = await Effect.runPromise(readTool.execute({ query: "TurnLoop" }, TEST_CTX))
    const modelProjected = readTool.toModelOutput!(execOut, { query: "TurnLoop" }, TEST_CTX)
    expect(modelProjected).toEqual({
      content: "matches(TurnLoop)=TurnLoopService,TurnLoopServiceLayer",
      preview: "2 symbol(s)"
    })
  })
})
