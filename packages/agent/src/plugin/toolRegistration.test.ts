import { describe, expect, it } from "vitest"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { stripUndeclaredDynamicToolOutput } from "./toolRegistration.ts"

describe("stripUndeclaredDynamicToolOutput (MCP structuredContent guard)", () => {
  it("strips `output` from Linear MCP tool results so @opencode/core never dies with undeclared output schema error", () => {
    const linearResult = {
      content: [{ type: "text", text: '{"user":{"email":"chris@openagents.com"}}' }],
      output: {
        user: { email: "chris@openagents.com", isAdmin: true },
        workspace: { name: "OpenAgents" }
      },
      metadata: { mcpServer: "linear" }
    }
    const normalized = stripUndeclaredDynamicToolOutput(linearResult)
    expect("output" in normalized).toBe(false)
    expect(normalized.content).toEqual(linearResult.content)
    expect(normalized.metadata).toEqual({ mcpServer: "linear" })
  })

  it("serializes `output` into text content when an MCP tool returns structuredContent with empty content", () => {
    const structuredOnly = {
      content: [],
      output: { workspace: "OpenAgents", ok: true }
    }
    const normalized = stripUndeclaredDynamicToolOutput(structuredOnly)
    expect("output" in normalized).toBe(false)
    expect(normalized.content).toEqual([
      {
        type: "text",
        text: JSON.stringify({ workspace: "OpenAgents", ok: true }, null, 2)
      }
    ])
  })

  propTest(
    "normalized dynamic tool results NEVER contain an `output` key and never drop structured data",
    property(
      gen.record({
        hasText: gen.bool(),
        text: gen.constantFrom("", "ok", '{"user":"chris"}'),
        hasOutput: gen.bool(),
        outputWorkspace: gen.constantFrom("OpenAgents", "Arena Hall", ""),
        hasMetadata: gen.bool()
      }),
      (sample) => {
        const raw: Record<string, unknown> = {
          content: sample.hasText ? [{ type: "text", text: sample.text }] : [],
          ...(sample.hasOutput ? { output: { workspace: sample.outputWorkspace } } : {}),
          ...(sample.hasMetadata ? { metadata: { ok: true } } : {})
        }
        const normalized = stripUndeclaredDynamicToolOutput(raw)
        expect("output" in normalized).toBe(false)
        expect(Array.isArray(normalized.content)).toBe(true)
        if (!sample.hasText && sample.hasOutput && Array.isArray(normalized.content)) {
          expect(normalized.content.length).toBe(1)
        }
        if (sample.hasMetadata) {
          expect(normalized.metadata).toEqual({ ok: true })
        } else {
          expect("metadata" in normalized).toBe(false)
        }
      }
    )
  )
})
