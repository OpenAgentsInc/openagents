import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { formatUiError } from "@openagentsinc/shared/error-format.ts"
import { describe, expect, it } from "vitest"
import {
  ChatTurnEvent,
  DEFAULT_SYSTEM_PROMPT,
  isInterruptedStreamError,
  parseSseDataPayload,
  stripLegacyStreamInterruptedUserAdvice,
  type ChatEndpoint
} from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { isCloudFeatureEnabled } from "../src/features.ts"

function createMockSseResponse(lines: ReadonlyArray<string>): Response {
  const payload = `${lines.join("\n\n")}\n\n`
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(payload))
        controller.close()
      }
    }),
    {
      status: 200,
      headers: { "content-type": "text/event-stream" }
    }
  )
}

describe("Stream Interruption Prevention & Automatic Agent Continuation", () => {
  it("instructs the agent proactively not to batch multiple large file writes in one response and never tells the user to make things shorter", () => {
    expect(DEFAULT_SYSTEM_PROMPT).toContain("write one file per turn")
    expect(DEFAULT_SYSTEM_PROMPT).toContain("rather than batching several large `write` payloads")

    const legacyMsg =
      "Upstream inference stream interrupted before completion (timeout or connection reset). If generating a large file write or edit, split it into smaller incremental steps."
    expect(stripLegacyStreamInterruptedUserAdvice(legacyMsg)).toBe(
      "Upstream inference stream interrupted before completion (timeout or connection reset)."
    )

    const parsedChunk = parseSseDataPayload(
      "openai",
      JSON.stringify({
        error: {
          message: legacyMsg,
          type: "server_error",
          code: "stream_interrupted"
        }
      })
    )
    expect(parsedChunk?.streamError?.code).toBe("stream_interrupted")
    expect(parsedChunk?.streamError?.message).toBe(
      "Upstream inference stream interrupted before completion (timeout or connection reset)."
    )
    expect(parsedChunk?.streamError?.message).not.toContain("smaller incremental")
    expect(isInterruptedStreamError(parsedChunk?.streamError)).toBe(true)

    const uiFormatted = formatUiError(`openagents stream error: ${legacyMsg}`, {
      source: "worker"
    })
    expect(uiFormatted.summary).not.toContain("smaller incremental")
    expect(uiFormatted.details).not.toContain("smaller incremental")
  })

  it("automatically continues mid-turn when stream_interrupted fires after long thinking with 0 emitted tool calls (DEVINCLI repro)", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psi-stream-resume-"))
    try {
      fs.writeFileSync(path.join(tmpDir, "README.md"), "# Investigations\n", "utf8")

      const endpoint: ChatEndpoint = isCloudFeatureEnabled()
        ? {
            provider: "openagents",
            protocol: "openai",
            baseUrl: "https://openagents.com/api/v1",
            model: "google/gemini-4-neon",
            apiKey: "oa_test_token"
          }
        : {
            provider: "psionic-pq4a",
            protocol: "openai",
            baseUrl: "http://127.0.0.1:8093/v1",
            model: "local/pq4a"
          }

      const session = new ChatSession(
        endpoint,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        tmpDir,
        undefined,
        {
          reasoningEffort: "xhigh",
          permissionMode: "bypassPermissions",
          decisionSettings: { enabled: false }
        }
      )

      const capturedBodies: Array<Record<string, unknown>> = []
      let callCount = 0
      const mockFetch: typeof fetch = async (url, init) => {
        const urlStr = typeof url === "string" ? url : url instanceof URL ? url.toString() : url.url
        if (!urlStr.endsWith("/chat/completions")) {
          return new Response("{}", { status: 200, headers: { "content-type": "application/json" } })
        }
        callCount += 1
        const bodyObj = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
        capturedBodies.push(bodyObj)

        if (callCount === 1) {
          return createMockSseResponse([
            JSON.stringify({
              choices: [
                {
                  delta: {
                    reasoning_content: "Inspecting investigations/README.md first.",
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_read_1",
                        type: "function",
                        function: {
                          name: "read",
                          arguments: JSON.stringify({ filePath: "README.md" })
                        }
                      }
                    ]
                  },
                  finish_reason: "tool_calls"
                }
              ]
            }).replace(/^/, "data: "),
            "data: [DONE]"
          ])
        }

        if (callCount === 2) {
          // Simulate 2m30s thinking followed by buffered multi-file write cutoff (`stream_interrupted`)
          return createMockSseResponse([
            'data: {"choices":[{"delta":{"reasoning_content":"Drafting all 6 chapters in one batch..."}}]}',
            'data: {"error":{"message":"Upstream inference stream interrupted before completion (timeout or connection reset). If generating a large file write or edit, split it into smaller incremental steps.","type":"server_error","code":"stream_interrupted"}}'
          ])
        }

        if (callCount === 3) {
          return createMockSseResponse([
            JSON.stringify({
              choices: [
                {
                  delta: {
                    reasoning_content: "Writing report.md incrementally.",
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_write_1",
                        type: "function",
                        function: {
                          name: "write",
                          arguments: JSON.stringify({
                            filePath: "investigations/devin-cli/README.md",
                            content: "# Devin CLI Investigation\n\n incremental chapter 0.\n"
                          })
                        }
                      }
                    ]
                  },
                  finish_reason: "tool_calls"
                }
              ]
            }).replace(/^/, "data: "),
            "data: [DONE]"
          ])
        }

        return createMockSseResponse([
          'data: {"choices":[{"delta":{"content":"Completed the Devin CLI investigation."},"finish_reason":"stop"}]}',
          "data: [DONE]"
        ])
      }

      const events: Array<ChatTurnEvent> = []
      await Effect.runPromise(
        session
          .streamTurn("Write a full investigation of Devin CLI.", { fetchImpl: mockFetch })
          .pipe(
            Stream.runForEach((ev) =>
              Effect.sync(() => {
                events.push(ev)
              })
            )
          )
      )

      expect(callCount).toBe(4)
      if (isCloudFeatureEnabled()) {
        // Gemini xhigh gets full 65,536 output token ceiling so thinking + tool calls don't self-truncate at 32K
        expect(capturedBodies[0]?.["max_tokens"]).toBe(65536)
        expect(capturedBodies[1]?.["reasoning_effort"]).toBe("xhigh")
        // Recovery attempt steps down xhigh -> high
        expect(capturedBodies[2]?.["reasoning_effort"]).toBe("high")
      }

      const retryMessagesJson = JSON.stringify(capturedBodies[2]?.["messages"] ?? [])
      expect(retryMessagesJson).toContain("[Stream Interruption Recovery]")
      expect(retryMessagesJson).toContain("<= 150")

      const written = fs.readFileSync(
        path.join(tmpDir, "investigations/devin-cli/README.md"),
        "utf8"
      )
      expect(written).toContain("# Devin CLI Investigation")

      const doneEv = events.find((e) => ChatTurnEvent.guards.Done(e))
      expect(doneEv).toBeDefined()
      if (doneEv && ChatTurnEvent.guards.Done(doneEv)) {
        expect(doneEv.text).toContain("Completed the Devin CLI investigation.")
      }
      const roundDiscards = events.filter(
        (e) => ChatTurnEvent.guards.SystemOneNotice(e) && e.component === "round_discard"
      )
      expect(roundDiscards.length).toBeGreaterThanOrEqual(1)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("never executes half-truncated write tool calls on raw mid-JSON stream cutoff and recovers cleanly", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psi-raw-cutoff-"))
    try {
      const endpoint: ChatEndpoint = {
        provider: "psionic-pq4a",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "local/pq4a"
      }
      const session = new ChatSession(
        endpoint,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        tmpDir,
        undefined,
        {
          reasoningEffort: "high",
          permissionMode: "bypassPermissions",
          decisionSettings: { enabled: false }
        }
      )

      let callCount = 0
      const mockFetch: typeof fetch = async (url) => {
        const urlStr = typeof url === "string" ? url : url instanceof URL ? url.toString() : url.url
        if (!urlStr.endsWith("/chat/completions")) {
          return new Response("{}", { status: 200, headers: { "content-type": "application/json" } })
        }
        callCount += 1
        if (callCount === 1) {
          // Raw stream closes mid-JSON without finish_reason or [DONE]
          return createMockSseResponse([
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_trunc_1","type":"function","function":{"name":"write","arguments":"{\\"filePath\\":\\"out.txt\\",\\"content\\":\\"CORRUPT_HALF_STREAM"}}]}}]}'
          ])
        }
        if (callCount === 2) {
          return createMockSseResponse([
            JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_ok_2",
                        type: "function",
                        function: {
                          name: "write",
                          arguments: JSON.stringify({
                            filePath: "out.txt",
                            content: "COMPLETE_VERIFIED_CONTENT\n"
                          })
                        }
                      }
                    ]
                  },
                  finish_reason: "tool_calls"
                }
              ]
            }).replace(/^/, "data: "),
            "data: [DONE]"
          ])
        }
        return createMockSseResponse([
          'data: {"choices":[{"delta":{"content":"Wrote out.txt cleanly."},"finish_reason":"stop"}]}',
          "data: [DONE]"
        ])
      }

      await Effect.runPromise(
        session
          .streamTurn("Write out.txt", { fetchImpl: mockFetch })
          .pipe(Stream.runDrain)
      )

      expect(callCount).toBe(3)
      const content = fs.readFileSync(path.join(tmpDir, "out.txt"), "utf8")
      expect(content).toBe("COMPLETE_VERIFIED_CONTENT\n")
      expect(content).not.toContain("CORRUPT_HALF_STREAM")
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
