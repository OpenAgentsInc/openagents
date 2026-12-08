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
})
