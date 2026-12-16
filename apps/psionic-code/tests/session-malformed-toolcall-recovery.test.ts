import { Effect, Stream } from "effect"
import { describe, expect, it } from "vitest"
import {
  ChatSession,
  hasMalformedToolCallLeak,
  stripMalformedToolCallTags
} from "../src/chat/session.ts"
import { PSIONIC_GLYPHS } from "../src/tui/layout.ts"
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
    await Effect.runPromise(
      session.streamTurn("get me to a clean main", { fetchImpl: fakeFetch }).pipe(
        Stream.runForEach((ev) =>
          Effect.sync(() => {
            if (ev._tag === "Done") {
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
