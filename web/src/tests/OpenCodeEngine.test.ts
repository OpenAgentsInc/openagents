import http from "node:http"
import type { AddressInfo } from "node:net"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  DEFAULT_NEON_MODEL_ID,
  OpenAgentsEngine,
  OPENAGENTS_PROVIDER_ID,
  parseModelRef,
  resolveInferenceEndpointUrl,
  type ConvexTurnProjection,
  type OpenAgentsEngineEvent
} from "../opencode/index.ts"

const cleanupDirs: Array<string> = []

afterEach(() => {
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  cleanupDirs.push(dir)
  return dir
}

describe("OpenAgents OpenCode v2 Effect Engine", () => {
  it("resolves inference endpoint URLs and normalizes Neon model refs", () => {
    expect(resolveInferenceEndpointUrl("https://openagents.com")).toBe(
      "https://openagents.com/api/v1/inference"
    )
    expect(resolveInferenceEndpointUrl("https://staging.openagents.com/")).toBe(
      "https://staging.openagents.com/api/v1/inference"
    )
    expect(
      resolveInferenceEndpointUrl("https://openagents.com", "http://127.0.0.1:7024/api/v1/inference")
    ).toBe("http://127.0.0.1:7024/api/v1/inference")

    expect(parseModelRef(undefined)).toEqual({
      providerID: OPENAGENTS_PROVIDER_ID,
      id: DEFAULT_NEON_MODEL_ID
    })
    expect(parseModelRef("oa:gemini-4-neon")).toEqual({
      providerID: OPENAGENTS_PROVIDER_ID,
      id: "google/gemini-4-neon"
    })
    expect(parseModelRef("google/gemini-4-carbon")).toEqual({
      providerID: OPENAGENTS_PROVIDER_ID,
      id: "google/gemini-4-carbon"
    })
    expect(parseModelRef("anthropic/claude-sonnet-5-5")).toEqual({
      providerID: "anthropic",
      id: "claude-sonnet-5-5"
    })
  })

  it("refuses unauthenticated inference before booting or calling upstream", async () => {
    const workspace = makeTempDir("oa-oc-unauth-ws-")
    const cfgDir = makeTempDir("oa-oc-unauth-cfg-")
    const events: Array<OpenAgentsEngineEvent> = []

    const engine = new OpenAgentsEngine({
      cwd: workspace,
      configDir: cfgDir,
      databasePath: ":memory:",
      requireAuth: true,
      initialAuthHeader: null,
      onEvent: (ev) => events.push(ev)
    })

    await engine.sendPrompt("hello")
    await engine.close()

    expect(events).toContainEqual({
      kind: "ended",
      ending: "auth_required",
      text: "Sign in to OpenAgents to send messages."
    })
  })

  it("runs a real @opencode/sdk/effect Neon turn against /api/v1/inference with streaming, Convex projection, and durable SQLite memory", async () => {
    const workspace = makeTempDir("oa-oc-live-ws-")
    const cfgDir = makeTempDir("oa-oc-live-cfg-")
    const dbPath = path.join(makeTempDir("oa-oc-live-db-"), "opencode.db")

    const receivedRequests: Array<{
      readonly url: string
      readonly auth: string
      readonly body: Record<string, unknown>
    }> = []

    const server = http.createServer(async (req, res) => {
      const chunks: Array<Buffer> = []
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      }
      const parsedBody = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>
      receivedRequests.push({
        url: req.url ?? "",
        auth: String(req.headers["authorization"] ?? ""),
        body: parsedBody
      })

      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      const turnNum = receivedRequests.length
      const frame = (delta: Record<string, unknown>, finish: string | null = null) =>
        `data: ${JSON.stringify({
          id: `cmpl-${turnNum}`,
          object: "chat.completion.chunk",
          created: 1,
          model: "google/gemini-4-neon",
          choices: [{ index: 0, delta, finish_reason: finish }]
        })}\n\n`
      res.write(frame({ role: "assistant", reasoning_content: `Step ${turnNum} reasoning.` }))
      res.write(frame({ content: `Neon reply #${turnNum}` }))
      res.write(frame({}, "stop"))
      res.write("data: [DONE]\n\n")
      res.end()
    })

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    const port = (server.address() as AddressInfo).port

    const events: Array<OpenAgentsEngineEvent> = []
    const convexTurns: Array<ConvexTurnProjection> = []
    let resolveTwoTurns: (() => void) | null = null
    const twoTurnsFlushed = new Promise<void>((resolve) => {
      resolveTwoTurns = resolve
    })

    const engine = new OpenAgentsEngine({
      cwd: workspace,
      apiOrigin: `http://127.0.0.1:${port}`,
      configDir: cfgDir,
      databasePath: dbPath,
      requireAuth: true,
      initialAuthHeader: "Bearer oa_at_live_test_token",
      onEvent: (ev) => events.push(ev),
      onTurnComplete: (turn) => {
        convexTurns.push(turn)
        if (convexTurns.length >= 2) resolveTwoTurns?.()
      }
    })

    try {
      engine.setConversation("conv-neon-1")
      await engine.sendPrompt("First prompt", {
        conversationId: "conv-neon-1",
        recall: [{ task: "Earlier iOS question", reply: "Earlier iOS answer" }]
      })
      await engine.waitForIdle()

      // Switch away and back to the same conversation; durable session memory must persist.
      engine.setConversation("conv-other")
      engine.setConversation("conv-neon-1")
      await engine.sendPrompt("Second prompt", { conversationId: "conv-neon-1" })
      await engine.waitForIdle()

      // Wait deterministically for the forked Convex sync stream to project both turns.
      await twoTurnsFlushed

      expect(receivedRequests.length).toBe(2)
      expect(receivedRequests[0]?.url).toBe("/api/v1/inference")
      expect(receivedRequests[0]?.auth).toBe("Bearer oa_at_live_test_token")
      expect(receivedRequests[0]?.body["model"]).toBe("google/gemini-4-neon")

      // Second turn must carry the first turn + seeded iOS recall in its OpenAI messages payload!
      const secondPayloadStr = JSON.stringify(receivedRequests[1]?.body["messages"] ?? [])
      expect(secondPayloadStr).toContain("Earlier iOS question")
      expect(secondPayloadStr).toContain("First prompt")
      expect(secondPayloadStr).toContain("Neon reply #1")
      expect(secondPayloadStr).toContain("Second prompt")

      const thoughts = events
        .filter((e): e is Extract<OpenAgentsEngineEvent, { kind: "thought" }> => e.kind === "thought")
        .map((e) => e.text)
        .join("")
      const replies = events
        .filter((e): e is Extract<OpenAgentsEngineEvent, { kind: "reply" }> => e.kind === "reply")
        .map((e) => e.text)
        .join("")

      expect(thoughts).toContain("Step 1 reasoning.")
      expect(replies).toContain("Neon reply #1")
      expect(replies).toContain("Neon reply #2")

      expect(convexTurns.length).toBeGreaterThanOrEqual(2)
      expect(convexTurns[0]?.conversationId).toBe("conv-neon-1")
      expect(convexTurns[0]?.text).toContain("Neon reply #1")
      expect(convexTurns[0]?.ending).toBe("finished")
    } finally {
      await engine.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 30_000)

  it("allows starting a new chat and streaming two conversations concurrently with isolated conversationId-tagged events", async () => {
    const workspace = makeTempDir("oa-oc-concurrent-ws-")
    const cfgDir = makeTempDir("oa-oc-concurrent-cfg-")

    let releaseFirstStream: () => void = () => {}
    const firstStreamStarted = new Promise<void>((resolve) => {
      let resolved = false
      ;(globalThis as Record<string, unknown>)["__oaMarkFirstStarted"] = () => {
        if (!resolved) {
          resolved = true
          resolve()
        }
      }
    })
    const firstStreamGate = new Promise<void>((resolve) => {
      releaseFirstStream = resolve
    })

    const server = http.createServer(async (req, res) => {
      const chunks: Array<Buffer> = []
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      }
      const bodyStr = Buffer.concat(chunks).toString("utf8")
      const isA = bodyStr.includes("PROMPT_ALPHA")
      const tag = isA ? "ALPHA" : "BETA"

      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      const frame = (delta: Record<string, unknown>, finish: string | null = null) =>
        `data: ${JSON.stringify({
          id: `cmpl-${tag}`,
          object: "chat.completion.chunk",
          created: 1,
          model: "google/gemini-4-neon",
          choices: [{ index: 0, delta, finish_reason: finish }]
        })}\n\n`

      res.write(frame({ role: "assistant", content: `Part1-${tag} ` }))
      if (isA) {
        const mark = (globalThis as Record<string, unknown>)["__oaMarkFirstStarted"] as (() => void) | undefined
        mark?.()
        await firstStreamGate
      }
      res.write(frame({ content: `Part2-${tag}` }))
      res.write(frame({}, "stop"))
      res.write("data: [DONE]\n\n")
      res.end()
    })

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    const port = (server.address() as AddressInfo).port

    const events: Array<OpenAgentsEngineEvent> = []
    const engine = new OpenAgentsEngine({
      cwd: workspace,
      apiOrigin: `http://127.0.0.1:${port}`,
      configDir: cfgDir,
      databasePath: ":memory:",
      requireAuth: true,
      initialAuthHeader: "Bearer oa_at_concurrent_test",
      onEvent: (ev) => events.push(ev)
    })

    try {
      // 1. Start Conversation A and wait until its SSE stream is actively in flight.
      const promptAPromise = engine.sendPrompt("PROMPT_ALPHA", { conversationId: "conv-alpha" })
      await firstStreamStarted
      expect(engine.isTurnActive("conv-alpha")).toBe(true)

      // 2. While Conversation A is streaming, click New chat (`setConversation("")`) and start Conversation B!
      engine.setConversation("")
      expect(engine.getDiagnostics().activeConversationId).toBe("")

      await engine.sendPrompt("PROMPT_BETA", { conversationId: "conv-beta" })
      await engine.waitForIdle("conv-beta")
      expect(engine.isTurnActive("conv-beta")).toBe(false)
      expect(engine.isTurnActive("conv-alpha")).toBe(true)

      // 3. Now let Conversation A finish in the background.
      releaseFirstStream()
      await promptAPromise
      await engine.waitForIdle("conv-alpha")
      expect(engine.isTurnActive()).toBe(false)

      const alphaReply = events
        .filter((e): e is Extract<OpenAgentsEngineEvent, { kind: "reply" }> =>
          e.kind === "reply" && e.conversationId === "conv-alpha"
        )
        .map((e) => e.text)
        .join("")
      const betaReply = events
        .filter((e): e is Extract<OpenAgentsEngineEvent, { kind: "reply" }> =>
          e.kind === "reply" && e.conversationId === "conv-beta"
        )
        .map((e) => e.text)
        .join("")

      expect(alphaReply).toBe("Part1-ALPHA Part2-ALPHA")
      expect(betaReply).toBe("Part1-BETA Part2-BETA")
      expect(
        events.some((e) => e.kind === "ended" && e.conversationId === "conv-alpha" && e.ending === "finished")
      ).toBe(true)
      expect(
        events.some((e) => e.kind === "ended" && e.conversationId === "conv-beta" && e.ending === "finished")
      ).toBe(true)
    } finally {
      delete (globalThis as Record<string, unknown>)["__oaMarkFirstStarted"]
      releaseFirstStream()
      await engine.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 30_000)
})
