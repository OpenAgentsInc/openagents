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

  it("streams real @opencode/sdk/effect child subagent lifecycle, activity, autonomous parent wakeup, and SQLite hydration", async () => {
    const workspace = makeTempDir("oa-oc-sub-ws-")
    const cfgDir = makeTempDir("oa-oc-sub-cfg-")
    const dbPath = path.join(makeTempDir("oa-oc-sub-db-"), "opencode.db")

    let parentReqCount = 0
    const server = http.createServer(async (req, res) => {
      const chunks: Array<Buffer> = []
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      }
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>
      const rawMsgs = Array.isArray(body["messages"])
        ? (body["messages"] as Array<Record<string, unknown>>)
        : []
      const msgsText = JSON.stringify(rawMsgs)
      const isChild = msgsText.includes("You are a subagent spawned by another session.")
      const hasBackgroundResult =
        !isChild &&
        rawMsgs.some(
          (m) =>
            m["role"] === "user" &&
            typeof m["content"] === "string" &&
            m["content"].includes("<background-result") &&
            m["content"].includes("CHILD_VERIFIED_OK")
        )

      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      const frame = (delta: Record<string, unknown>, finish: string | null = null) =>
        `data: ${JSON.stringify({
          id: `cmpl-${Date.now()}`,
          object: "chat.completion.chunk",
          created: 1,
          model: "google/gemini-4-neon",
          choices: [{ index: 0, delta, finish_reason: finish }]
        })}\n\n`

      if (isChild) {
        res.write(frame({ role: "assistant", reasoning_content: "Child inspecting task." }))
        res.write(frame({ content: "CHILD_VERIFIED_OK" }))
        res.write(frame({}, "stop"))
        res.write("data: [DONE]\n\n")
        res.end()
        return
      }

      parentReqCount += 1
      if (parentReqCount === 1) {
        // Parent turn 1: invoke OpenCode's native `subagent` tool!
        res.write(frame({ role: "assistant", reasoning_content: "Spawning background subagent." }))
        res.write(
          frame({
            tool_calls: [
              {
                index: 0,
                id: "call_sub_1",
                type: "function",
                function: {
                  name: "subagent",
                  arguments: JSON.stringify({
                    agent: "general",
                    description: "Verify child task",
                    prompt: "Reply with CHILD_VERIFIED_OK"
                  })
                }
              }
            ]
          })
        )
        res.write(frame({}, "tool_calls"))
        res.write("data: [DONE]\n\n")
        res.end()
        return
      }

      if (hasBackgroundResult) {
        // Autonomous parent wakeup after child finishes!
        res.write(frame({ role: "assistant", content: "Parent saw CHILD_VERIFIED_OK." }))
        res.write(frame({}, "stop"))
        res.write("data: [DONE]\n\n")
        res.end()
        return
      }

      // Parent turn 1 completion immediately after launching background subagent
      res.write(frame({ role: "assistant", content: "Launched background subagent." }))
      res.write(frame({}, "stop"))
      res.write("data: [DONE]\n\n")
      res.end()
    })

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    const port = (server.address() as AddressInfo).port

    const events: Array<OpenAgentsEngineEvent> = []
    let resolveWakeupDone: (() => void) | null = null
    const wakeupDone = new Promise<void>((resolve) => {
      resolveWakeupDone = resolve
    })
    let endedCount = 0

    const engine = new OpenAgentsEngine({
      cwd: workspace,
      apiOrigin: `http://127.0.0.1:${port}`,
      configDir: cfgDir,
      databasePath: dbPath,
      requireAuth: true,
      initialAuthHeader: "Bearer oa_at_subagent_test",
      onEvent: (ev) => {
        events.push(ev)
        if (ev.kind === "ended") {
          endedCount += 1
          if (endedCount >= 2) resolveWakeupDone?.()
        }
      }
    })

    try {
      engine.setConversation("conv-subagent-e2e")
      await engine.sendPrompt("Launch a subagent now", { conversationId: "conv-subagent-e2e" })
      await engine.waitForIdle()

      // Wait for the child to finish and autonomously wake up the parent (bounded to 15s)
      await Promise.race([
        wakeupDone,
        new Promise<void>((_, reject) =>
          setTimeout(() => reject(new Error("Timed out waiting for subagent wakeup")), 15_000)
        )
      ])

      const spawned = events.filter(
        (e): e is Extract<OpenAgentsEngineEvent, { kind: "subagent_spawned" }> =>
          e.kind === "subagent_spawned" && e.id.startsWith("ses_")
      )
      expect(spawned.length).toBeGreaterThanOrEqual(1)
      const childId = spawned[0]!.id
      expect(spawned[0]!.description).toBe("Verify child task")

      const childActivities = events.filter(
        (e): e is Extract<OpenAgentsEngineEvent, { kind: "subagent_activity" }> =>
          e.kind === "subagent_activity" && e.subagentId === childId
      )
      expect(childActivities.some((e) => e.delta.kind === "thought")).toBe(true)
      expect(
        childActivities
          .filter((e) => e.delta.kind === "reply")
          .map((e) => (e.delta.kind === "reply" ? e.delta.text : ""))
          .join("")
      ).toContain("CHILD_VERIFIED_OK")

      const turnStarts = events.filter(
        (e): e is Extract<OpenAgentsEngineEvent, { kind: "turn_started" }> =>
          e.kind === "turn_started" && e.autonomous === true
      )
      expect(turnStarts.length).toBeGreaterThanOrEqual(1)

      const allReplies = events
        .filter((e): e is Extract<OpenAgentsEngineEvent, { kind: "reply" }> => e.kind === "reply")
        .map((e) => e.text)
        .join("\n")
      expect(allReplies).toContain("Launched background subagent.")
      expect(allReplies).toContain("Parent saw CHILD_VERIFIED_OK.")

      // Hydrate from OpenCode durable SQLite directly by conversationId and verify both subagents & autonomous wakeups emit
      const wakeupsBefore = events.filter((e) => e.kind === "session_wakeups_sync").length
      const hydrated = await engine.hydrateSubagentsForConversation("conv-subagent-e2e")
      expect(hydrated.length).toBe(1)
      expect(hydrated[0]!.id).toBe(childId)
      expect(hydrated[0]!.status).toBe("completed")
      expect(hydrated[0]!.prompt).toContain("Reply with CHILD_VERIFIED_OK")
      expect(hydrated[0]!.reply).toContain("CHILD_VERIFIED_OK")
      expect(hydrated[0]!.activity.some((a) => a.kind === "thought")).toBe(true)

      const wakeupSyncs = events
        .slice(wakeupsBefore)
        .filter(
          (e): e is Extract<OpenAgentsEngineEvent, { kind: "session_wakeups_sync" }> =>
            e.kind === "session_wakeups_sync"
        )
      expect(wakeupSyncs.length).toBeGreaterThanOrEqual(1)
      const latestWakeupSync = wakeupSyncs[wakeupSyncs.length - 1]!
      expect(latestWakeupSync.conversationId).toBe("conv-subagent-e2e")
      expect(latestWakeupSync.wakeups.some((w) => w.text.includes("Parent saw CHILD_VERIFIED_OK."))).toBe(true)
    } finally {
      await engine.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 30_000)

  it("self-heals mid-turn HTTP 401 ACCESS_TOKEN_EXPIRED via refreshAuthHeader(force: true) and retries once transparently", async () => {
    const tmp = makeTempDir("oa-401-heal-")
    const workspace = path.join(tmp, "ws")
    const cfgDir = path.join(tmp, "cfg")
    const dbPath = path.join(tmp, "opencode.db")
    fs.mkdirSync(workspace, { recursive: true })
    fs.mkdirSync(cfgDir, { recursive: true })

    const seenAuthHeaders: Array<string> = []
    const refreshCalls: Array<boolean> = []

    const server = http.createServer(async (req, res) => {
      for await (const _chunk of req) {
        // drain request body
      }
      const auth = String(req.headers.authorization ?? "")
      seenAuthHeaders.push(auth)

      if (auth === "Bearer ya29.expired") {
        res.writeHead(401, { "content-type": "application/json" })
        res.end(
          JSON.stringify([
            {
              error: {
                code: 401,
                message: "Request had invalid authentication credentials.",
                status: "UNAUTHENTICATED",
                details: [{ reason: "ACCESS_TOKEN_EXPIRED" }]
              }
            }
          ])
        )
        return
      }

      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      res.write(
        `data: ${JSON.stringify({
          id: "cmpl-401-recovered",
          object: "chat.completion.chunk",
          created: 1,
          model: "google/gemini-4-neon",
          choices: [{ index: 0, delta: { role: "assistant", content: "AUTH_401_RECOVERED_OK" }, finish_reason: null }]
        })}\n\n`
      )
      res.write(
        `data: ${JSON.stringify({
          id: "cmpl-401-recovered",
          object: "chat.completion.chunk",
          created: 1,
          model: "google/gemini-4-neon",
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }]
        })}\n\n`
      )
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
      databasePath: dbPath,
      requireAuth: true,
      initialAuthHeader: "Bearer ya29.expired",
      refreshAuthHeader: async ({ force }) => {
        refreshCalls.push(force)
        return force ? "Bearer ya29.fresh" : "Bearer ya29.expired"
      },
      onEvent: (ev) => {
        events.push(ev)
      }
    })

    try {
      engine.setConversation("conv-401-self-heal")
      await engine.sendPrompt("Reply with AUTH_401_RECOVERED_OK", { conversationId: "conv-401-self-heal" })
      await engine.waitForIdle()

      expect(seenAuthHeaders).toEqual(["Bearer ya29.expired", "Bearer ya29.fresh"])
      expect(refreshCalls).toEqual([false, true])
      const replies = events
        .filter((e): e is Extract<OpenAgentsEngineEvent, { kind: "reply" }> => e.kind === "reply")
        .map((e) => e.text)
        .join("")
      expect(replies).toContain("AUTH_401_RECOVERED_OK")
      const ended = events.find(
        (e): e is Extract<OpenAgentsEngineEvent, { kind: "ended" }> => e.kind === "ended"
      )
      expect(ended?.ending).toBe("finished")
    } finally {
      await engine.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 30_000)

  it("tracks real @opencode/sdk/effect background shell jobs, tails live output, hydrates, and stops cleanly", async () => {
    const tmp = makeTempDir("oa-bg-job-")
    const workspace = path.join(tmp, "ws")
    const cfgDir = path.join(tmp, "cfg")
    const dbPath = path.join(tmp, "opencode.db")
    fs.mkdirSync(workspace, { recursive: true })
    fs.mkdirSync(cfgDir, { recursive: true })

    let reqCount = 0
    const server = http.createServer(async (req, res) => {
      for await (const _chunk of req) {
        // drain request body
      }
      reqCount += 1
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive"
      })
      const frame = (delta: Record<string, unknown>, finish: string | null = null) =>
        `data: ${JSON.stringify({
          id: `chatcmpl-bg-${reqCount}`,
          object: "chat.completion.chunk",
          created: Math.floor(Date.now() / 1000),
          model: "google/gemini-4-neon",
          choices: [{ index: 0, delta, finish_reason: finish }]
        })}\n\n`

      if (reqCount === 1) {
        res.write(
          frame({
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: "call_bg_shell_1",
                type: "function",
                function: {
                  name: "shell",
                  arguments: JSON.stringify({
                    command: "printf 'STAGE_1_BOOT\\nSTAGE_2_READY\\n'; sleep 20",
                    background: true
                  })
                }
              }
            ]
          })
        )
        res.write(frame({}, "tool_calls"))
        res.write("data: [DONE]\n\n")
        res.end()
        return
      }

      res.write(frame({ role: "assistant", content: "Background benchmark launched." }))
      res.write(frame({}, "stop"))
      res.write("data: [DONE]\n\n")
      res.end()
    })

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const addr = server.address() as AddressInfo
    const events: Array<OpenAgentsEngineEvent> = []

    const engine = new OpenAgentsEngine({
      cwd: workspace,
      apiOrigin: `http://127.0.0.1:${addr.port}`,
      configDir: cfgDir,
      databasePath: dbPath,
      requireAuth: true,
      initialAuthHeader: "Bearer oa_at_bg_job_test",
      onEvent: (ev) => {
        events.push(ev)
      }
    })

    try {
      engine.setConversation("conv-bg-job-e2e")
      await engine.sendPrompt("Run the long background benchmark", {
        conversationId: "conv-bg-job-e2e"
      })
      await engine.waitForIdle()

      // Live job_update should have fired for the background shell.
      const jobUpdates = events.filter(
        (e): e is Extract<OpenAgentsEngineEvent, { kind: "job_update" }> =>
          e.kind === "job_update" && e.job.kind === "shell"
      )
      expect(jobUpdates.length).toBeGreaterThanOrEqual(1)
      const jobId = jobUpdates[0]!.job.id
      expect(jobId.startsWith("sh_")).toBe(true)
      expect(jobUpdates[0]!.job.status).toBe("running")
      expect(jobUpdates[0]!.job.command).toContain("STAGE_1_BOOT")

      // Hydrate from OpenCode job/shell store and verify jobs_sync is emitted.
      const syncsBefore = events.filter((e) => e.kind === "jobs_sync").length
      const hydrated = await engine.hydrateJobsForConversation("conv-bg-job-e2e")
      expect(hydrated.some((j) => j.id === jobId && j.status === "running")).toBe(true)
      const syncsAfter = events.slice(syncsBefore).filter((e) => e.kind === "jobs_sync")
      expect(syncsAfter.length).toBeGreaterThanOrEqual(1)

      // Wait cleanly for the real OS child shell to flush printf to OpenCode's shell output buffer.
      let detail = await engine.getJobDetail(jobId)
      const deadline = Date.now() + 4_000
      while (Date.now() < deadline && (!detail || !detail.output.includes("STAGE_2_READY"))) {
        // arch-allow-timer: wait for real OS child shell stdout flush
        await new Promise((r) => setTimeout(r, 40))
        detail = await engine.getJobDetail(jobId)
      }
      expect(detail).not.toBeNull()
      expect(detail!.status).toBe("running")
      expect(detail!.pid).not.toBeNull()
      expect(detail!.output).toContain("STAGE_1_BOOT")
      expect(detail!.output).toContain("STAGE_2_READY")
      expect(detail!.outputBytes).toBeGreaterThan(0)

      // Stop the background job cleanly via OpenCode job cancel.
      const stopRes = await engine.stopJob(jobId)
      expect(stopRes.ok).toBe(true)

      const stoppedEvents = events.filter(
        (e): e is Extract<OpenAgentsEngineEvent, { kind: "job_update" }> =>
          e.kind === "job_update" && e.job.id === jobId && e.job.status === "stopped"
      )
      expect(stoppedEvents.length).toBeGreaterThanOrEqual(1)

      const afterStop = await engine.getJobDetail(jobId)
      expect(afterStop).not.toBeNull()
      expect(afterStop!.status).toBe("stopped")
      expect(afterStop!.output).toContain("STAGE_2_READY")
    } finally {
      await engine.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 30_000)
})
