import http from "node:http"
import type { AddressInfo } from "node:net"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  CONFIDENTIAL_QWEN4_MODEL_ID,
  OpenAgentsEngine,
  type OpenAgentsEngineEvent
} from "../src/index.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // ignore cleanup races
    }
  }
})

async function startMockServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void | Promise<void>
): Promise<{ readonly origin: string; readonly close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    void Promise.resolve(handler(req, res)).catch((err) => {
      if (!res.headersSent) {
        res.writeHead(500, { "content-type": "text/plain" })
      }
      res.end(String(err))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const addr = server.address() as AddressInfo
  return {
    origin: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Array<Buffer> = []
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  const raw = Buffer.concat(chunks).toString("utf8")
  return raw.trim().length > 0 ? (JSON.parse(raw) as Record<string, unknown>) : {}
}

describe("Confidential Cloud Psionic Qwen 4 routing & session-scoped turn_status", () => {
  it("routes confidential/psionic-qwen4 to OpenAgents Cloud /api/v1/inference (never local Agent Q) and streams scoped : oa-status progress", async () => {
    const workspace = makeTempDir("oa-conf-route-ws-")
    const cfgDir = makeTempDir("oa-conf-route-cfg-")
    const capturedBodies: Array<Record<string, unknown>> = []
    let localQwenCalls = 0

    const cloudMock = await startMockServer(async (req, res) => {
      const body = await readJsonBody(req)
      capturedBodies.push(body)
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      res.write(
        ': oa-status {"phase":"Prefilling prompt…","detail":"512 / 1200 tokens · 920 tok/s","prompt_tokens":1200,"cached_tokens":0,"prefill_done":512,"prefill_total":1200,"prefill_tps":920.0}\n\n'
      )
      res.write(
        ': oa-status {"phase":"Generating first token…","detail":"Prefilled 1200 tokens (940 tok/s) · MTP K=2","prompt_tokens":1200,"cached_tokens":0,"prefill_done":1200,"prefill_total":1200,"prefill_tps":940.0}\n\n'
      )
      res.write(
        `data: ${JSON.stringify({
          id: "chatcmpl-conf-1",
          object: "chat.completion.chunk",
          choices: [{ index: 0, delta: { role: "assistant", content: "Confidential H100 reply." }, finish_reason: null }]
        })}\n\n`
      )
      res.write(
        `data: ${JSON.stringify({
          id: "chatcmpl-conf-1",
          object: "chat.completion.chunk",
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          usage: { prompt_tokens: 1200, completion_tokens: 4 }
        })}\n\n`
      )
      res.write("data: [DONE]\n\n")
      res.end()
    })

    const events: Array<OpenAgentsEngineEvent> = []
    const engine = new OpenAgentsEngine({
      cwd: workspace,
      configDir: cfgDir,
      databasePath: ":memory:",
      apiOrigin: cloudMock.origin,
      requireAuth: true,
      initialAuthHeader: "Bearer oa_test_conf_token",
      psionic: {
        ensureServerBaseUrl: async () => "http://127.0.0.1:18794/v1",
        getContextLimit: () => 32_768,
        ensureQwen4ServerBaseUrl: async () => {
          localQwenCalls += 1
          return "http://127.0.0.1:18093/v1"
        }
      },
      harness: { gitSnapshot: false },
      onEvent: (ev) => events.push(ev)
    })

    try {
      await engine.sendPrompt("hello confidential cloud", {
        conversationId: "conv-conf-h100",
        model: CONFIDENTIAL_QWEN4_MODEL_ID
      })
      await engine.waitForIdle()

      expect(localQwenCalls).toBe(0)
      expect(capturedBodies.length).toBeGreaterThanOrEqual(1)
      expect(capturedBodies[0]?.["model"]).toBe(CONFIDENTIAL_QWEN4_MODEL_ID)

      const statuses = events.filter(
        (e): e is Extract<OpenAgentsEngineEvent, { kind: "turn_status" }> => e.kind === "turn_status"
      )
      expect(
        statuses.some(
          (s) =>
            s.phase === "Prefilling prompt…" &&
            s.detail === "512 / 1200 tokens · 920 tok/s" &&
            s.conversationId === "conv-conf-h100"
        )
      ).toBe(true)
      expect(
        statuses.some(
          (s) =>
            s.phase === "Generating first token…" &&
            s.conversationId === "conv-conf-h100"
        )
      ).toBe(true)

      const replyText = events
        .filter((e): e is Extract<OpenAgentsEngineEvent, { kind: "reply" }> => e.kind === "reply")
        .map((e) => e.text)
        .join("")
      expect(replyText).toContain("Confidential H100 reply.")
    } finally {
      await engine.close()
      await cloudMock.close()
    }
  })

  it("drops turn_status events whose sessionId belongs to an unmapped background session instead of bleeding onto the active conversation", async () => {
    const workspace = makeTempDir("oa-status-bleed-ws-")
    const cfgDir = makeTempDir("oa-status-bleed-cfg-")
    const events: Array<OpenAgentsEngineEvent> = []

    const cloudMock = await startMockServer(async (req, res) => {
      await readJsonBody(req)
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      res.write(
        `data: ${JSON.stringify({
          id: "chatcmpl-bleed-1",
          object: "chat.completion.chunk",
          choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: null }]
        })}\n\n`
      )
      res.write(
        `data: ${JSON.stringify({
          id: "chatcmpl-bleed-1",
          object: "chat.completion.chunk",
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          usage: { prompt_tokens: 100, completion_tokens: 1 }
        })}\n\n`
      )
      res.write("data: [DONE]\n\n")
      res.end()
    })

    const engine = new OpenAgentsEngine({
      cwd: workspace,
      configDir: cfgDir,
      databasePath: ":memory:",
      apiOrigin: cloudMock.origin,
      requireAuth: true,
      initialAuthHeader: "Bearer oa_test_bleed_token",
      psionic: {
        ensureServerBaseUrl: async () => "http://127.0.0.1:18794/v1",
        getContextLimit: () => 32_768
      },
      harness: { gitSnapshot: false },
      onEvent: (ev) => events.push(ev)
    })

    try {
      // Run one active turn on conv-active so activeConversationId and activeSessionId are set.
      await engine.sendPrompt("hi", {
        conversationId: "conv-active",
        model: CONFIDENTIAL_QWEN4_MODEL_ID
      })
      await engine.waitForIdle()

      // Simulate an unrelated background session emitting turn_status via the psionic status callback.
      const internal = (engine as unknown as {
        ctx: {
          sessionToConv: Map<string, string>
          activeConversationId: string
          activeSessionId: string | null
          options: { psionic?: { onTurnStatus?: (s: { sessionId?: string; phase: string; detail?: string }) => void } }
        }
      }).ctx
      expect(internal.activeConversationId).toBe("conv-active")

      // Verify a background unmapped session status never shows up in events for conv-active.
      const beforeCount = events.filter((e) => e.kind === "turn_status").length
      // Invoke the engine's booted layer emitter indirectly through a second mock turn on psionic with an unmapped sessionId:
      // directly check our sessionToConv invariant by sending a status from a non-existent session.
      let onBeforeStatusWrite: (() => void) | undefined
      const psionicMock = await startMockServer(async (req, res) => {
        await readJsonBody(req)
        onBeforeStatusWrite?.()
        res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
        res.write(
          ': oa-status {"phase":"Prefilling prompt…","detail":"32768 / 55705 new tokens (3656 cached) · 875 tok/s"}\n\n'
        )
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-bg-1",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: { role: "assistant", content: "bg done" }, finish_reason: null }]
          })}\n\n`
        )
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-bg-1",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 55705, completion_tokens: 2 }
          })}\n\n`
        )
        res.write("data: [DONE]\n\n")
        res.end()
      })

      const engine2 = new OpenAgentsEngine({
        cwd: workspace,
        configDir: makeTempDir("oa-status-bleed-cfg2-"),
        databasePath: ":memory:",
        apiOrigin: cloudMock.origin,
        requireAuth: true,
        initialAuthHeader: "Bearer oa_test_bleed_token",
        psionic: {
          ensureServerBaseUrl: async () => "http://127.0.0.1:18794/v1",
          getContextLimit: () => 262_144,
          ensureQwen4ServerBaseUrl: async () => psionicMock.origin + "/v1"
        },
        harness: { gitSnapshot: false },
        onEvent: (ev) => events.push(ev)
      })
      try {
        const ctx2 = (engine2 as unknown as {
          ctx: {
            sessionToConv: Map<string, string>
            activeConversationId: string
            activeSessionId: string | null
          }
        }).ctx

        // Right before the server streams `: oa-status` for the background session, simulate the
        // foreground user being in another conversation while the background sessionId is unmapped
        // (e.g. a background OpenCode session resumed across Desktop restart).
        onBeforeStatusWrite = () => {
          for (const sid of [...ctx2.sessionToConv.keys()]) {
            ctx2.sessionToConv.delete(sid)
          }
          ctx2.activeConversationId = "conv-foreground"
          ctx2.activeSessionId = "ses_foreground_other" as never
        }

        const beforeBleed = events.filter(
          (e) => e.kind === "turn_status" && e.conversationId === "conv-foreground"
        ).length

        await engine2.sendPrompt("bg turn", {
          conversationId: "conv-bg",
          model: "psionic/qwen4-35b-a3b"
        })
        await engine2.waitForIdle()

        const afterBleed = events.filter(
          (e) => e.kind === "turn_status" && e.conversationId === "conv-foreground"
        ).length
        expect(afterBleed).toBe(beforeBleed)
        expect(beforeCount).toBe(0)
      } finally {
        await engine2.close()
        await psionicMock.close()
      }
    } finally {
      await engine.close()
      await cloudMock.close()
    }
  })
})
