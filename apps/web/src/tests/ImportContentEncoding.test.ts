import { gzipSync } from "node:zlib"
import { Effect, Exit } from "effect"
import { describe, expect, it } from "vitest"
import { decodeImportContent } from "../server/ConversationImportService.ts"

describe("decodeImportContent", () => {
  it("passes plain content through", async () => {
    expect(await Effect.runPromise(decodeImportContent("{\"a\":1}\n", undefined))).toBe("{\"a\":1}\n")
  })

  it("decodes gzip+base64 content", async () => {
    const raw = "{\"type\":\"user\"}\n".repeat(1000)
    const encoded = gzipSync(Buffer.from(raw)).toString("base64")
    expect(await Effect.runPromise(decodeImportContent(encoded, "gzip+base64"))).toBe(raw)
  })

  it("rejects content that is not gzip", async () => {
    const exit = await Effect.runPromiseExit(decodeImportContent("bm90IGd6aXA=", "gzip+base64"))
    expect(Exit.isFailure(exit)).toBe(true)
    expect(JSON.stringify(exit)).toContain("invalid_content_encoding")
  })

  it("rejects plain or decompressed content larger than 64 MB", async () => {
    const huge = "a".repeat(65 * 1024 * 1024)
    const plainExit = await Effect.runPromiseExit(decodeImportContent(huge, "identity"))
    expect(Exit.isFailure(plainExit)).toBe(true)
    expect(JSON.stringify(plainExit)).toContain("content_too_large")

    const bomb = gzipSync(Buffer.from(huge)).toString("base64")
    const gzipExit = await Effect.runPromiseExit(decodeImportContent(bomb, "gzip+base64"))
    expect(Exit.isFailure(gzipExit)).toBe(true)
    expect(JSON.stringify(gzipExit)).toContain("content_too_large")
  })
})

describe("tool result images", () => {
  it("stores an [image] placeholder instead of base64 data", async () => {
    const { convertConversationImport } = await import(
      "@openagentsinc/shared/atif-conversation-import.ts"
    )
    const big = "A".repeat(200_000)
    const lines = [
      { type: "user", uuid: "u1", timestamp: "2026-12-08T10:00:00Z", message: { role: "user", content: "take a screenshot" } },
      {
        type: "assistant", uuid: "a1", timestamp: "2026-12-08T10:00:01Z",
        message: { role: "assistant", model: "claude-opus-5-5", content: [{ type: "tool_use", id: "t1", name: "Screenshot", input: {} }] }
      },
      {
        type: "user", uuid: "u2", timestamp: "2026-12-08T10:00:02Z",
        message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: big } }] }] }
      }
    ].map((l) => JSON.stringify(l)).join("\n")
    const res = convertConversationImport(lines, { format: "claude_jsonl" })
    expect(res.ok).toBe(true)
    const stored = JSON.stringify(res)
    expect(stored).not.toContain(big.slice(0, 1000))
    expect(stored).toContain("[image]")
  })
})

describe("claude_jsonl record types", () => {
  it("skips api-request-blob records that repeat earlier messages", async () => {
    const { convertConversationImport } = await import(
      "@openagentsinc/shared/atif-conversation-import.ts"
    )
    const user = { role: "user", content: "hello there" }
    const lines = [
      { type: "user", uuid: "u1", timestamp: "2026-12-08T10:00:00Z", message: user },
      { type: "assistant", uuid: "a1", timestamp: "2026-12-08T10:00:01Z", message: { role: "assistant", model: "m", content: [{ type: "text", text: "hi" }] } },
      { type: "api-request-blob", uuid: "b1", timestamp: "2026-12-08T10:00:02Z", message: user }
    ].map((l) => JSON.stringify(l)).join("\n")
    const res = convertConversationImport(lines, { format: "claude_jsonl" })
    expect(res.ok).toBe(true)
    if (res.ok) expect(res.plan.importedMessages).toBe(2)
  })
})
