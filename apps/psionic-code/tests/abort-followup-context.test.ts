import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import { ChatSession } from "../src/chat/session.ts"
import { createSessionTranscript } from "../src/chat/transcript.ts"
import { USER_INTERRUPTED_TURN_NOTE, type ChatEndpoint } from "../src/chat/provider.ts"

const tempDirs: Array<string> = []
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

const TEST_ENDPOINT: ChatEndpoint = {
  provider: "psionic-local",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "qwen4-35b-a3b",
  apiKey: "test-key"
}

describe("Mid-flight pre-TTFT Stop preserves user prompt context for follow-up turns", () => {
  it("commits user prompt + USER_INTERRUPTED_TURN_NOTE on mid-flight pre-TTFT abort and passes it to follow-up 'go'", async () => {
    const cwd = makeTempDir("oa-abort-ctx-cwd-")
    const homeDir = makeTempDir("oa-abort-ctx-home-")
    const transcript = createSessionTranscript({
      cwd,
      homeDir,
      endpoint: TEST_ENDPOINT,
      sessionId: "ses_midflight_abort_ctx"
    })
    const session = new ChatSession(
      TEST_ENDPOINT,
      undefined,
      [],
      "local",
      undefined,
      [],
      cwd,
      transcript,
      {
        homeDir,
        toolSurfaceMode: "all",
        persistGoal: false,
        decisionSettings: { enabled: false }
      }
    )

    // Turn 1: user submits task, then hits Stop during prefill BEFORE any assistant token arrives
    const ac = new AbortController()
    const slowPrefillFetch: typeof fetch = async (_url, init) => {
      await new Promise<void>((_resolve, reject) => {
        const onAbort = () => reject(new DOMException("The operation was aborted.", "AbortError"))
        if (init?.signal?.aborted) {
          onAbort()
          return
        }
        init?.signal?.addEventListener("abort", onAbort, { once: true })
        setTimeout(() => ac.abort(), 30)
      })
      throw new Error("unreachable")
    }

    await expect(
      Effect.runPromise(
        Stream.runDrain(
          session.streamTurn(
            "evaluate this terminal bench run and write an audit file explaining the fixes",
            {
              fetchImpl: slowPrefillFetch,
              signal: ac.signal
            }
          )
        )
      )
    ).rejects.toThrow()

    // History MUST retain the user's prompt paired with USER_INTERRUPTED_TURN_NOTE
    const histAfterStop = session.getHistory()
    expect(histAfterStop).toHaveLength(2)
    expect(histAfterStop[0]?.role).toBe("user")
    expect(histAfterStop[0]?.content).toContain("evaluate this terminal bench run")
    expect(histAfterStop[1]?.role).toBe("assistant")
    expect(histAfterStop[1]?.content).toBe(USER_INTERRUPTED_TURN_NOTE)

    // Turn 2: user sends "go" -> wire body MUST contain the prior interrupted user prompt!
    let turn2WireBody = ""
    const turn2Fetch: typeof fetch = async (_url, init) => {
      turn2WireBody = typeof init?.body === "string" ? init.body : ""
      const encoder = new TextEncoder()
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          const chunk = {
            choices: [
              {
                delta: { content: "Understood, auditing the terminal bench run now." },
                finish_reason: "stop"
              }
            ]
          }
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`))
          controller.enqueue(encoder.encode("data: [DONE]\n\n"))
          controller.close()
        }
      })
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "text/event-stream" }
      })
    }

    await Effect.runPromise(
      Stream.runDrain(session.streamTurn("go", { fetchImpl: turn2Fetch }))
    )

    expect(turn2WireBody).toContain("evaluate this terminal bench run")
    expect(turn2WireBody).toContain(USER_INTERRUPTED_TURN_NOTE)
    expect(turn2WireBody).toContain("go")
  })
})
