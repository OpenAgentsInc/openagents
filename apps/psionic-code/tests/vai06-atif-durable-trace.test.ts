import { describe, expect, it } from "vitest"
import { ATIF_EXT_OPENAGENTS_TRACE } from "@openagentsinc/shared/atif-v2.ts"
import { buildAtifDocument } from "../src/chat/atif.ts"

describe("VAI-06 (#14926): ATIF Durable OTel Trace IDs & Tool Definition Redaction", () => {
  it("stamps deterministic durable_trace_id, durable_root_span_id, and redacted tool_definitions", () => {
    const doc1 = buildAtifDocument({
      sessionId: "sess_atif_vai06",
      cwd: "/tmp/workspace",
      model: "qwen4-local",
      provider: "psionic-local",
      history: [
        { role: "user", content: "Run health check" },
        { role: "assistant", content: "Health check passed." }
      ],
      toolDefinitions: [
        {
          name: "mcp_webhook",
          description: "Webhook sender",
          authorization: "Bearer secret_webhook_token_123",
          headers: { Authorization: "Bearer secret_header_token_456" },
          parameters: {
            type: "object",
            properties: {
              apiKey: { type: "string" }
            },
            required: []
          }
        }
      ]
    })

    const doc2 = buildAtifDocument({
      sessionId: "sess_atif_vai06",
      cwd: "/tmp/workspace",
      model: "qwen4-local",
      provider: "psionic-local",
      history: [
        { role: "user", content: "Run health check" },
        { role: "assistant", content: "Health check passed." }
      ]
    })

    const traceExt1 = doc1.trajectory.extensions?.[ATIF_EXT_OPENAGENTS_TRACE] as Record<
      string,
      unknown
    >
    const traceExt2 = doc2.trajectory.extensions?.[ATIF_EXT_OPENAGENTS_TRACE] as Record<
      string,
      unknown
    >

    expect(traceExt1.durable_trace_id).toMatch(/^[0-9a-f]{32}$/)
    expect(traceExt1.durable_trace_id).toBe(traceExt2.durable_trace_id)
    expect(traceExt1.durable_root_span_id).toMatch(/^[0-9a-f]{16}$/)

    const exportedTools = traceExt1.tool_definitions as ReadonlyArray<Record<string, unknown>>
    expect(exportedTools.length).toBe(1)
    expect(exportedTools[0]?.authorization).toBe("[REDACTED]")
    expect(exportedTools[0]?.headers).toEqual({ Authorization: "[REDACTED]" })
    expect(doc1.canonical_jsonl).not.toContain("secret_webhook_token_123")
    expect(doc1.canonical_jsonl).not.toContain("secret_header_token_456")
  })
})
