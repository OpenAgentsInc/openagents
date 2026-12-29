import { describe, expect, it } from "vitest"
import { generateSessionTitleWithPq4a } from "../src/server/sessionPostTurnSidecars.ts"

function wordCount(s: string): number {
  return s
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 0).length
}

describe("generateSessionTitleWithPq4a", () => {
  it("generates and sanitizes a <5-word title via local PQ4A when reachable", async () => {
    const fetchMock: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      if (url.endsWith("/v1/models")) {
        return new Response(JSON.stringify({ data: [{ id: "psionic/zeratul" }] }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      return new Response(
        JSON.stringify({
          id: "cmpl-1",
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content: "<think>short title</think>\n\"Fix Sidebar Session Titles Now Please.\""
              },
              finish_reason: "stop"
            }
          ]
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }

    const res = await generateSessionTitleWithPq4a({
      prompt: "all titles are the same, generate a summary under 5 words when convo starts",
      mode: "local",
      fetchImpl: fetchMock
    })

    expect(res.ok).toBe(true)
    expect(res.source).toBe("llm")
    expect(res.title).toBe("Fix Sidebar Session Titles")
    expect(wordCount(res.title)).toBeLessThan(5)
  })

  it("falls back cleanly to a deterministic <5-word summary when inference is offline", async () => {
    const offlineFetch: typeof fetch = async () => {
      throw new Error("ECONNREFUSED")
    }

    const res = await generateSessionTitleWithPq4a({
      prompt: "Can you please refactor the SQLite migration runner?",
      mode: "local",
      fetchImpl: offlineFetch
    })

    expect(res.ok).toBe(false)
    expect(res.source).toBe("fallback")
    expect(res.title).toBe("Refactor the SQLite migration")
    expect(wordCount(res.title)).toBeLessThan(5)
  })
})
