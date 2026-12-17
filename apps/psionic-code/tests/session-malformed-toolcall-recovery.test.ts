import { Effect, Stream } from "effect"
import { describe, expect, it } from "vitest"
import {
  ChatSession,
  hasMalformedToolCallLeak,
  stripMalformedToolCallTags
} from "../src/chat/session.ts"
import { PSIONIC_GLYPHS } from "../src/tui/layout.ts"
import { createTuiSessionStore } from "../src/tui/state/sessionStore.ts"
import { sanitizeThinkingDisplayContent } from "../src/tui/thinkingBlock.ts"

function sseResponse(events: ReadonlyArray<Record<string, unknown>>): Response {
  const body = `${events.map((ev) => `data: ${JSON.stringify(ev)}\n\n`).join("")}data: [DONE]\n\n`
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

describe("malformed tool-call leak recovery & Linux monospace glyph safety", () => {
  it("detects and strips stray XML tool-call and thinking protocol tags", () => {
    const leaked =
      ' "cleanup-before-sync" 2>&1; echo "exit: $?"\n</parameter>\n</function>\n</tool_call>'
    expect(hasMalformedToolCallLeak(leaked)).toBe(true)
    expect(stripMalformedToolCallTags(leaked)).not.toContain("</tool_call>")
    expect(stripMalformedToolCallTags(leaked)).not.toContain("</function>")
    expect(stripMalformedToolCallTags(leaked)).not.toContain("</parameter>")
    expect(sanitizeThinkingDisplayContent(`<think>ok</think>\n${leaked}`)).not.toMatch(
      /<\/?(?:think|tool_call|function|parameter)/i
    )
  })

  it("retries automatically instead of terminating when post-tool round emits malformed XML in reasoning with empty text", async () => {
    let callCount = 0
    const fakeFetch: typeof fetch = async () => {
      callCount += 1
      if (callCount === 1) {
        // Round 1: assistant promises to clean main and calls bash
        return sseResponse([
          {
            choices: [
              {
                delta: {
                  content: "Let me get you to a clean main.",
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_1",
                      type: "function",
                      function: {
                        name: "bash",
                        arguments: JSON.stringify({ command: "echo step1 && exit 1" })
                      }
                    }
                  ]
                },
                finish_reason: "tool_calls"
              }
            ]
          }
        ])
      }
      if (callCount === 2) {
        // Round 2: exact coderos-4080 failure — empty content, zero tool_calls, stray XML in reasoning
        return sseResponse([
          {
            choices: [
              {
                delta: {
                  reasoning_content:
                    ' "cleanup-before-sync" 2>&1; echo "exit: $?"\n</parameter>\n</function>\n</tool_call>'
                },
                finish_reason: "stop"
              }
            ]
          }
        ])
      }
      // Round 3: after automatic recovery nudge, model completes the turn cleanly
      return sseResponse([
        {
          choices: [
            {
              delta: {
                reasoning_content: "Recovered cleanly and finishing now.",
                content: "Done — repository is now on a clean main branch."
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
      "You are a concise coding assistant.",
      [],
      "local",
      undefined,
      undefined,
      process.cwd(),
      undefined,
      { permissionMode: "bypassPermissions", watchSettings: false }
    )

    let doneText = ""
    let doneReasoning = ""
    const eventTags: Array<string> = []
    await Effect.runPromise(
      session.streamTurn("get me to a clean main", { fetchImpl: fakeFetch }).pipe(
        Stream.runForEach((ev) =>
          Effect.sync(() => {
            if (ev._tag === "ReasoningDelta") {
              eventTags.push(`ReasoningDelta:${ev.text.slice(0, 12)}`)
            } else if (ev._tag === "SystemOneNotice") {
              eventTags.push(`Notice:${ev.component}`)
            } else if (ev._tag === "Done") {
              doneText = ev.text
              doneReasoning = ev.reasoning
            }
          })
        )
      )
    )

    expect(callCount).toBe(3)
    expect(doneText).toBe("Done — repository is now on a clean main branch.")
    expect(doneReasoning).not.toContain("</tool_call>")
    const discardIdx = eventTags.indexOf("Notice:round_discard")
    const leakedIdx = eventTags.findIndex((t) => t.startsWith('ReasoningDelta: "cleanup'))
    const recoveredIdx = eventTags.findIndex((t) => t.startsWith("ReasoningDelta:Recovered"))
    expect(discardIdx).toBeGreaterThan(leakedIdx)
    expect(recoveredIdx).toBeGreaterThan(discardIdx)
  })

  it("recovers automatically from round-0 reasoning-only empty response with attractor escape and fresh-prefill fallback", async () => {
    const requestBodies: Array<Record<string, unknown>> = []
    let callCount = 0
    const fakeFetch: typeof fetch = async (_url, init) => {
      callCount += 1
      requestBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>)
      if (callCount === 1) {
        // Exact coderos-4080 Turn 9 failure: round 0 emits stale reasoning tail with empty content
        return sseResponse([
          {
            choices: [
              {
                delta: {
                  reasoning_content:
                    "plan mode` from the `PermissionMode` schema\n6. Remove UI references\n\nShould I go ahead?"
                },
                finish_reason: "stop"
              }
            ]
          }
        ])
      }
      if (callCount === 2) {
        // Retry #1 still returns empty content -> forces retry #2 with fresh-prefill (cache_prompt: false)
        return sseResponse([
          {
            choices: [
              {
                delta: {
                  reasoning_content: "Still stuck in empty reasoning."
                },
                finish_reason: "stop"
              }
            ]
          }
        ])
      }
      return sseResponse([
        {
          choices: [
            {
              delta: {
                reasoning_content: "User wants a GitHub issue for removing plan mode.",
                content: "Created GitHub issue #14817 with full details."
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
      "You are a concise coding assistant.",
      [],
      "local",
      undefined,
      undefined,
      process.cwd(),
      undefined,
      { permissionMode: "bypassPermissions", watchSettings: false }
    )

    let doneText = ""
    let doneReasoning = ""
    let discardNotices = 0
    await Effect.runPromise(
      session
        .streamTurn("no start by just creating a github issue for removing plan mode", {
          fetchImpl: fakeFetch
        })
        .pipe(
          Stream.runForEach((ev) =>
            Effect.sync(() => {
              if (ev._tag === "SystemOneNotice" && ev.component === "round_discard") {
                discardNotices += 1
              } else if (ev._tag === "Done") {
                doneText = ev.text
                doneReasoning = ev.reasoning
              }
            })
          )
        )
    )

    expect(callCount).toBe(3)
    expect(discardNotices).toBe(2)
    expect(doneText).toBe("Created GitHub issue #14817 with full details.")
    expect(doneReasoning).toBe("User wants a GitHub issue for removing plan mode.")

    // Request 1: standard greedy cached request
    expect(requestBodies[0]?.["temperature"]).toBe(0)
    expect(requestBodies[0]?.["cache_prompt"]).toBe(true)

    // Request 2 (retry #1): breaks greedy copy attractor & preserves strict role alternation
    expect(requestBodies[1]?.["temperature"]).toBeGreaterThan(0)
    expect(requestBodies[1]?.["repeat_penalty"]).toBeGreaterThan(1)
    expect(requestBodies[1]?.["presence_penalty"]).toBeGreaterThan(0)
    expect(requestBodies[1]?.["cache_prompt"]).toBe(true)
    expect(requestBodies[1]?.["reasoning_effort"]).toBe("medium")
    const req2Msgs = (requestBodies[1]?.["messages"] ?? []) as ReadonlyArray<{ role: string }>
    expect(req2Msgs.filter((m) => m.role === "user").length).toBe(1)

    // Request 3 (retry #2): bypasses prefix cache completely via fresh-prefill
    expect(requestBodies[2]?.["cache_prompt"]).toBe(false)
    expect(requestBodies[2]?.["temperature"]).toBeGreaterThan(0)
  })

  it("never persists degenerate reasoningContent into history when all retries still return empty text", async () => {
    const fakeFetch: typeof fetch = async () =>
      sseResponse([
        {
          choices: [
            {
              delta: {
                reasoning_content: "plan mode` from schema\n\nShould I go ahead?"
              },
              finish_reason: "stop"
            }
          ]
        }
      ])

    const session = new ChatSession(
      {
        provider: "psionic-pq4a",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "local/pq4a"
      },
      "You are a concise coding assistant.",
      [],
      "local",
      undefined,
      undefined,
      process.cwd(),
      undefined,
      { permissionMode: "bypassPermissions", watchSettings: false }
    )

    await Effect.runPromise(
      session
        .streamTurn("create a github issue", { fetchImpl: fakeFetch })
        .pipe(Stream.runDrain)
    )

    const history = session.getExportHistory()
    const assistantMsg = history.find((m) => m.role === "assistant")
    expect(assistantMsg).toBeDefined()
    expect(assistantMsg?.content).toBe("")
    expect(assistantMsg?.reasoningContent).toBeUndefined()
  })

  it("discards failed round thinking/prose in TuiSessionStore without disturbing completed tool rounds", () => {
    const store = createTuiSessionStore({ showThinking: true })
    store.beginTurn({ turnId: "t1", turnNumber: 1, prompt: "commit and push" })

    // Round 1: thinking + tool call
    store.appendThinkingDelta("t1", "Checking git status first.")
    store.finalizeThinking("t1", 120, "Checking git status first.")
    store.upsertToolPart("t1", {
      id: "call_1",
      name: "bash",
      summary: "git status",
      state: "success",
      outcome: "ok",
      preview: "clean"
    })

    // Round 2 (failed empty/malformed round): streams junk thinking before round_discard
    store.appendThinkingDelta("t1", "junk abandoned thinking </tool_call>")
    store.discardPendingRoundParts("t1")

    // Round 3 (retried round): streams clean thinking + final prose
    store.appendThinkingDelta("t1", "Clean retried thinking.")
    store.appendProseDelta("t1", "All done.")
    store.completeTurn("t1", {
      finalText: "All done.",
      finalReasoning: "Clean retried thinking."
    })

    const turn = store.getTurn("t1")
    expect(turn).toBeDefined()
    const thinkingParts = turn!.parts.filter((p) => p.kind === "thinking")
    expect(thinkingParts).toHaveLength(2)
    expect(thinkingParts[0]?.kind === "thinking" && thinkingParts[0].content).toBe(
      "Checking git status first."
    )
    expect(thinkingParts[1]?.kind === "thinking" && thinkingParts[1].content).toBe(
      "Clean retried thinking."
    )
  })

  it("uses zero Linux missing-font dingbats/Misc-Technical tofu glyphs in PSIONIC_GLYPHS", () => {
    const linuxMissing = /[⏺⎿⏸⏵⎇⚙∴✢✳✶✻✽⌕⚠✕☑☐↵⊘ℹ]/
    const values = [
      PSIONIC_GLYPHS.pointer,
      PSIONIC_GLYPHS.bullet,
      PSIONIC_GLYPHS.circle,
      PSIONIC_GLYPHS.play,
      PSIONIC_GLYPHS.pause,
      PSIONIC_GLYPHS.fastForward,
      PSIONIC_GLYPHS.coordinator,
      PSIONIC_GLYPHS.branch,
      PSIONIC_GLYPHS.gear,
      PSIONIC_GLYPHS.bash,
      PSIONIC_GLYPHS.arrowDown,
      PSIONIC_GLYPHS.thinking,
      PSIONIC_GLYPHS.resultConnector,
      ...PSIONIC_GLYPHS.spinnerFrames
    ]
    for (const v of values) {
      expect(linuxMissing.test(v), `glyph '${v}' must not be a Linux tofu glyph`).toBe(false)
    }
  })
})
