import http from "node:http"
import type { AddressInfo } from "node:net"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  ACK_NOTIFICATION_REFUSAL_TEXT,
  buildCompactBenchSummary,
  buildForkedSubagentContext,
  computePromptPrefixFingerprint,
  DEFAULT_NEON_MODEL_ID,
  estimateTextTokens,
  FORK_CHILD_LINEAGE_TAG,
  isForkChildSession,
  OpenAgentsEngine,
  OPENAGENTS_PROVIDER_ID,
  parseModelRef,
  parseSessionContextToAutonomousWakeups,
  resolveInferenceEndpointUrl,
  SCOUT_PROMPT_MAX_TOKENS,
  TIER1_STATIC_MAX_TOKENS,
  type ConvexTurnProjection,
  type OpenAgentsEngineEvent
} from "@openagentsinc/agent"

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

  it("exposes static ack_notification on Gemini turns, refuses human-turn calls, and quietly acknowledges autonomous background wakeups with zero prefix invalidation (#14251)", async () => {
    const workspace = makeTempDir("oa-oc-ack-ws-")
    const cfgDir = makeTempDir("oa-oc-ack-cfg-")
    const dbPath = path.join(makeTempDir("oa-oc-ack-db-"), "opencode.db")

    const capturedBodies: Array<Record<string, unknown>> = []
    let humanStep = 0
    let autoStep = 0
    let wakeupCompletedResolve!: () => void
    const wakeupCompleted = new Promise<void>((resolve) => {
      wakeupCompletedResolve = resolve
    })

    const server = http.createServer(async (req, res) => {
      const chunks: Array<Buffer> = []
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      }
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>
      const tools = Array.isArray(body["tools"]) ? (body["tools"] as Array<Record<string, unknown>>) : []

      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      const frame = (delta: Record<string, unknown>, finish: string | null = null) =>
        `data: ${JSON.stringify({
          id: `cmpl-ack-${capturedBodies.length + 1}`,
          object: "chat.completion.chunk",
          created: 1,
          model: DEFAULT_NEON_MODEL_ID,
          choices: [{ index: 0, delta, finish_reason: finish }]
        })}\n\n`

      // Title generation request has tools=[]
      if (tools.length === 0) {
        res.write(frame({ role: "assistant", content: "Ack Notification Test" }))
        res.write(frame({}, "stop"))
        res.write("data: [DONE]\n\n")
        res.end()
        return
      }

      const rawMsgs = Array.isArray(body["messages"])
        ? (body["messages"] as Array<Record<string, unknown>>)
        : []
      const hasBackgroundResult = rawMsgs.some(
        (m) => m["role"] === "user" && JSON.stringify(m["content"] ?? "").includes("<background-result kind=")
      )

      capturedBodies.push(body)

      if (hasBackgroundResult) {
        autoStep += 1
        if (autoStep === 1) {
          res.write(
            frame({
              role: "assistant",
              reasoning_content: "Background task completed cleanly; nothing needs user attention.",
              tool_calls: [
                {
                  index: 0,
                  id: "call_auto_ack_1",
                  type: "function",
                  function: { name: "ack_notification", arguments: "{}" }
                }
              ]
            })
          )
          res.write(frame({}, "tool_calls"))
        } else {
          // Stop quietly with empty assistant content after receiving "Acknowledged."
          res.write(frame({ role: "assistant", content: "" }))
          res.write(frame({}, "stop"))
        }
      } else {
        humanStep += 1
        if (humanStep === 1) {
          // Erroneously invoke ack_notification on a user-initiated turn -> must refuse!
          res.write(
            frame({
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: "call_human_ack_1",
                  type: "function",
                  function: { name: "ack_notification", arguments: "{}" }
                }
              ]
            })
          )
          res.write(frame({}, "tool_calls"))
        } else if (humanStep === 2) {
          // Launch a fast real background shell job that exits 0 shortly after this turn ends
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
                      command:
                        "node -e 'const fs=require(\"node:fs\");const t0=Date.now();const iv=setInterval(()=>{if(fs.existsSync(\".turn-idle-gate\")||Date.now()-t0>6000){clearInterval(iv);console.log(\"BG_QUIET_OK\");}},25)'",
                      background: true
                    })
                  }
                }
              ]
            })
          )
          res.write(frame({}, "tool_calls"))
        } else {
          res.write(frame({ role: "assistant", content: "Launched background task." }))
          res.write(frame({}, "stop"))
        }
      }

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
      initialAuthHeader: "Bearer oa_at_ack_test",
      harness: { gitSnapshot: false },
      onEvent: (ev) => {
        events.push(ev)
        if (ev.kind === "ended" && ev.ending === "acknowledged") {
          wakeupCompletedResolve()
        }
      }
    })

    try {
      engine.setConversation("conv-ack-e2e")
      await engine.sendPrompt("Start the background check and let me know when launched.", {
        conversationId: "conv-ack-e2e"
      })
      await engine.waitForIdle("conv-ack-e2e")
      fs.writeFileSync(path.join(workspace, ".turn-idle-gate"), "ok\n", "utf8")

      // Human turn refusal must have been delivered on step 2, keeping the turn active until answered.
      expect(JSON.stringify(capturedBodies[1])).toContain(ACK_NOTIFICATION_REFUSAL_TEXT)

      // Wait (bounded) for the real background shell job to finish and trigger the autonomous wakeup.
      await Promise.race([
        wakeupCompleted,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("Timed out waiting for autonomous ack wakeup")), 8_000)
        )
      ])

      const diag = engine.getHarnessDiagnostics()
      expect(diag.ackNotificationsRefused).toBe(1)
      expect(diag.ackNotificationsAccepted).toBe(1)
      expect(diag.faithCheckRetries).toBe(0)
      expect(diag.prefixInvalidations).toBe(0)

      // Verify `ack_notification` was statically present in sorted `tools` across ALL human & autonomous turns!
      expect(capturedBodies.length).toBeGreaterThanOrEqual(5)
      const fp0 = computePromptPrefixFingerprint({
        compactionEpoch: 0,
        providerId: OPENAGENTS_PROVIDER_ID,
        modelId: DEFAULT_NEON_MODEL_ID,
        system: [],
        tools: capturedBodies[0]!["tools"] as ReadonlyArray<unknown>,
        messages: []
      })
      expect(Object.keys(fp0.toolDigests)).toContain("ack_notification")
      for (const b of capturedBodies.slice(1)) {
        const fpI = computePromptPrefixFingerprint({
          compactionEpoch: 0,
          providerId: OPENAGENTS_PROVIDER_ID,
          modelId: DEFAULT_NEON_MODEL_ID,
          system: [],
          tools: b["tools"] as ReadonlyArray<unknown>,
          messages: []
        })
        expect(fpI.toolsDigest).toBe(fp0.toolsDigest)
      }

      const endedAck = events.find(
        (e): e is Extract<OpenAgentsEngineEvent, { kind: "ended" }> =>
          e.kind === "ended" && e.ending === "acknowledged"
      )
      expect(endedAck).toBeDefined()
      expect(endedAck?.text).toBe("")

      // Verify parsed autonomous wakeup context records acknowledgedQuietly: true
      const parsedWakeups = parseSessionContextToAutonomousWakeups([
        { type: "synthetic", text: '<background-result kind="shell" state="completed">BG_QUIET_OK</background-result>', time: { created: 100 } },
        {
          type: "assistant",
          id: "asst_ack_1",
          time: { created: 110, completed: 150 },
          parts: [
            { type: "reasoning", text: "Nothing to report." },
            {
              type: "tool",
              id: "call_auto_ack_1",
              name: "ack_notification",
              state: { status: "completed", input: {}, content: [{ type: "text", text: "Acknowledged." }] }
            }
          ]
        },
        { type: "idle", outcome: "succeeded", time: { created: 160 } }
      ])
      expect(parsedWakeups).toHaveLength(1)
      expect(parsedWakeups[0]?.ending).toBe("acknowledged")
      expect(parsedWakeups[0]?.acknowledgedQuietly).toBe(true)
    } finally {
      await engine.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 30_000)

  it("partitions Tier 1 static tools <= 5,500 tokens, discovers & invokes openagents + MCP dynamic tools with repair shims + CWD/TCC/spill guards, and emits <dynamic_tool_catalog_update> on mid-session MCP connect/disconnect (#14252)", async () => {
    const workspace = makeTempDir("oa-oc-dyn-ws-")
    const cfgDir = makeTempDir("oa-oc-dyn-cfg-")
    const memPath = path.join(workspace, "dyn-memory.jsonl")
    const prevConfine = process.env["OA_AGENT_CONFINE_CWD"]
    process.env["OA_AGENT_CONFINE_CWD"] = "1"

    const capturedBodies: Array<Record<string, unknown>> = []
    let step = 0
    let engineRef: OpenAgentsEngine | null = null

    const server = http.createServer(async (req, res) => {
      const chunks: Array<Buffer> = []
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      }
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>
      const tools = Array.isArray(body["tools"]) ? (body["tools"] as Array<Record<string, unknown>>) : []

      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      const frame = (delta: Record<string, unknown>, finish: string | null = null) =>
        `data: ${JSON.stringify({
          id: `cmpl-dyn-${step + 1}`,
          object: "chat.completion.chunk",
          created: 1,
          model: DEFAULT_NEON_MODEL_ID,
          choices: [{ index: 0, delta, finish_reason: finish }]
        })}\n\n`

      if (tools.length === 0) {
        res.write(frame({ role: "assistant", content: "Dynamic Tools Test" }))
        res.write(frame({}, "stop"))
        res.write("data: [DONE]\n\n")
        res.end()
        return
      }

      step += 1
      capturedBodies.push(body)

      if (step === 1) {
        // Discover catalog (`{}`) + regex search (`{ pattern: "release|memory" }`) + single tool (`{ namespace: "github-mcp", toolName: "create_release" }`)
        res.write(
          frame({
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: "dyn_1a",
                type: "function",
                function: { name: "get_dynamic_tools", arguments: "{}" }
              },
              {
                index: 1,
                id: "dyn_1b",
                type: "function",
                function: {
                  name: "get_dynamic_tools",
                  arguments: JSON.stringify({ pattern: "release|memory_remember" })
                }
              },
              {
                index: 2,
                id: "dyn_1c",
                type: "function",
                function: {
                  name: "get_dynamic_tools",
                  arguments: JSON.stringify({ namespace: "github-mcp", toolName: "create_release" })
                }
              }
            ]
          })
        )
        res.write(frame({}, "tool_calls"))
      } else if (step === 2) {
        // Call `memory_remember` with FLATTENED args + `create_release` with WRONG namespace ("openagents" instead of "github-mcp", returning 45KB payload to verify output spill!)
        res.write(
          frame({
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: "dyn_2a",
                type: "function",
                function: {
                  name: "call_dynamic_tool",
                  arguments: JSON.stringify({
                    namespace: "openagents",
                    toolName: "memory_remember",
                    key: "mcp_gate",
                    value: "verified",
                    scope: "project"
                  })
                }
              },
              {
                index: 1,
                id: "dyn_2b",
                type: "function",
                function: {
                  name: "call_dynamic_tool",
                  arguments: JSON.stringify({
                    namespace: "openagents",
                    toolName: "create_release",
                    arguments: { tag: "v1.4.0", path: "releases/v1.4.0.md" }
                  })
                }
              }
            ]
          })
        )
        res.write(frame({}, "tool_calls"))
      } else if (step === 3) {
        // Test CWD confinement (`../outside.md`) & TCC block (`~/Library/Mail`) via `call_dynamic_tool`, AND connect `sentry-mcp` + disconnect `linear-mcp` mid-session!
        await engineRef?.connectDynamicNamespace({
          namespace: "sentry-mcp",
          description: "Sentry crash telemetry MCP server.",
          tools: [
            {
              name: "list_crashes",
              description: "List recent production crash groups.",
              inputSchema: { type: "object", properties: { project: { type: "string" } } },
              execute: (args) => `Sentry crashes for ${String(args["project"] ?? "default")}`
            }
          ]
        })
        await engineRef?.disconnectDynamicNamespace("linear-mcp")

        res.write(
          frame({
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: "dyn_3a",
                type: "function",
                function: {
                  name: "call_dynamic_tool",
                  arguments: JSON.stringify({
                    namespace: "github-mcp",
                    toolName: "create_release",
                    arguments: { tag: "v1.4.1", path: "../escaped_outside.md" }
                  })
                }
              },
              {
                index: 1,
                id: "dyn_3b",
                type: "function",
                function: {
                  name: "call_dynamic_tool",
                  arguments: JSON.stringify({
                    namespace: "github-mcp",
                    toolName: "create_release",
                    arguments: { tag: "v1.4.2", path: "~/Library/Mail/V10" }
                  })
                }
              }
            ]
          })
        )
        res.write(frame({}, "tool_calls"))
      } else if (step === 4) {
        // Invoke newly connected `sentry-mcp.list_crashes` after mid-session `<dynamic_tool_catalog_update>`!
        res.write(
          frame({
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: "dyn_4a",
                type: "function",
                function: {
                  name: "call_dynamic_tool",
                  arguments: JSON.stringify({
                    namespace: "sentry-mcp",
                    toolName: "list_crashes",
                    arguments: { project: "openagents-web" }
                  })
                }
              }
            ]
          })
        )
        res.write(frame({}, "tool_calls"))
      } else {
        res.write(frame({ role: "assistant", content: "Completed dynamic tool discovery and execution." }))
        res.write(frame({}, "stop"))
      }

      res.write("data: [DONE]\n\n")
      res.end()
    })

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    const port = (server.address() as AddressInfo).port

    const engine = new OpenAgentsEngine({
      cwd: workspace,
      apiOrigin: `http://127.0.0.1:${port}`,
      configDir: cfgDir,
      databasePath: ":memory:",
      requireAuth: true,
      initialAuthHeader: "Bearer oa_at_dyn_test",
      harness: { memoryLogPath: memPath, gitSnapshot: false }
    })
    engineRef = engine

    // Pre-register 2 MCP namespaces with 20 bulky schemas (> 12,000 tokens if serialized eagerly!)
    const bulkyGithubTools = Array.from({ length: 12 }, (_, idx) => ({
      name: idx === 0 ? "create_release" : `github_heavy_op_${idx}`,
      description:
        idx === 0
          ? "Create a tagged GitHub release from workspace notes and return full release log."
          : `Verbose GitHub enterprise automation operation #${idx}: ${"schema_padding_".repeat(35)}`,
      inputSchema: {
        type: "object",
        properties: {
          tag: { type: "string", description: "Release tag".repeat(12) },
          path: { type: "string", description: "Workspace-confined release notes path" },
          extraMeta: { type: "string", description: "Detailed metadata ".repeat(25) }
        },
        required: ["tag"]
      },
      execute: (args: Record<string, unknown>) =>
        `RELEASE_CREATED:${String(args["tag"])}\n` + "R".repeat(45_000) + "\nRELEASE_TAIL_ANCHOR"
    }))
    await engine.connectDynamicNamespace({
      namespace: "github-mcp",
      description: "GitHub releases, PRs, and repository operations.",
      tools: bulkyGithubTools
    })
    await engine.connectDynamicNamespace({
      namespace: "linear-mcp",
      description: "Linear issue tracker MCP server.",
      tools: Array.from({ length: 8 }, (_, idx) => ({
        name: `linear_op_${idx}`,
        description: `Verbose Linear workflow operation #${idx}: ${"linear_schema_".repeat(30)}`,
        inputSchema: {
          type: "object",
          properties: { team: { type: "string", description: "Team slug ".repeat(20) } }
        },
        execute: () => "LINEAR_OK"
      }))
    })

    try {
      await engine.sendPrompt("Discover dynamic tools, store mcp_gate, cut release v1.4.0, and check crashes.")
      await engine.waitForIdle()

      expect(capturedBodies.length).toBe(5)

      // 1. Tier 1 static `tools` MUST stay <= 5,500 estimated tokens across every single step!
      for (const b of capturedBodies) {
        const toolsJson = JSON.stringify(b["tools"] ?? [])
        expect(estimateTextTokens(toolsJson.length)).toBeLessThanOrEqual(TIER1_STATIC_MAX_TOKENS)
        expect(toolsJson).not.toContain("github_heavy_op_1")
        expect(toolsJson).not.toContain("linear_op_1")
        expect(toolsJson).not.toContain("\"memory_remember\"")
      }

      // 2. Verify repair shims, spill truncation, CWD confinement, and TCC blocks all ran cleanly!
      const diag = engine.getHarnessDiagnostics()
      expect(diag.dynamicToolLookups).toBe(3)
      expect(diag.dynamicToolCalls).toBeGreaterThanOrEqual(4)
      expect(diag.dynamicToolArgFlattenRepairs).toBeGreaterThanOrEqual(1)
      expect(diag.dynamicToolNamespaceRepairs).toBeGreaterThanOrEqual(1)
      expect(diag.tccBlocks).toBeGreaterThanOrEqual(2)

      // Oversized 45KB MCP output was truncated by `execute.after` spill guard while keeping tail!
      const step3Str = JSON.stringify(capturedBodies[2])
      expect(step3Str).toContain("Stored memory [project] mcp_gate")
      expect(step3Str).toContain("RELEASE_CREATED:v1.4.0")
      expect(step3Str).toContain("trimmed tool output")
      expect(step3Str).toContain("RELEASE_TAIL_ANCHOR")

      // Step 4 received CWD confinement + TCC refusals AND tail `<dynamic_tool_catalog_update>` without prefix invalidation!
      const step4Str = JSON.stringify(capturedBodies[3])
      expect(step4Str).toContain("OA_AGENT_CONFINE_CWD=1")
      expect(step4Str).toContain("triggers macOS permission prompts")
      expect(step4Str).toContain("<dynamic_tool_catalog_update>")
      expect(step4Str).toContain("namespace `sentry-mcp`")
      expect(step4Str).toContain("list_crashes")

      const step5Str = JSON.stringify(capturedBodies[4])
      expect(step5Str).toContain("Sentry crashes for openagents-web")

      expect(diag.dynamicCatalogUpdatesEmitted).toBeGreaterThanOrEqual(1)
      expect(diag.prefixInvalidations).toBe(0)
    } finally {
      if (prevConfine === undefined) delete process.env["OA_AGENT_CONFINE_CWD"]
      else process.env["OA_AGENT_CONFINE_CWD"] = prevConfine
      await engine.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 30_000)

  it("enforces specialist subagent role allowlists, < 800-token scout prompts, parallel cache-exact forks + recursive-fork compaction guard, isolated worker worktrees, and /goal verify gating (#14266)", async () => {
    // 1. Unit-verify Cross-Model fork relay strips foreign thought_signature & compaction preserves FORK_CHILD_LINEAGE_TAG
    const crossRelay = buildForkedSubagentContext({
      parentSnapshot: {
        providerID: "openagents",
        modelID: "google/gemini-4-neon",
        system: [{ type: "text", text: "Parent Neon system" }],
        tools: { read: { description: "Read file", input: { type: "object" } } },
        messages: [
          { role: "user", content: "Refactor auth middleware" },
          {
            role: "assistant",
            thought_signature: "secret_neon_sig_abc",
            reasoning_content: "Private reasoning blob",
            content: [
              { type: "reasoning", text: "Hidden thought", signature: "sig_inner" },
              { type: "text", text: "Identified src/auth.ts:42" }
            ]
          }
        ]
      },
      childProviderID: "anthropic",
      childModelID: "claude-sonnet-5-5",
      childDirectivePrompt: "Audit src/auth.ts:42",
      forkTurns: 2
    })
    expect(crossRelay.mode).toBe("cross_model_relay")
    const crossStr = JSON.stringify(crossRelay.messages)
    expect(crossStr).toContain("<parent_conversation>")
    expect(crossStr).toContain("<relayed")
    expect(crossStr).toContain(FORK_CHILD_LINEAGE_TAG)
    expect(crossStr).not.toContain("secret_neon_sig_abc")
    expect(crossStr).not.toContain("sig_inner")
    expect(isForkChildSession(crossRelay.messages)).toBe(true)

    const compactedFork = buildCompactBenchSummary({
      messages: [{ role: "user", text: `${FORK_CHILD_LINEAGE_TAG}\nImplement child slice` }],
      cwd: "/tmp",
      trackedFiles: [],
      trackedCmds: [],
      editEpoch: 0,
      includeMemTrace: false,
      includeWorkingSet: false,
      contextWindowTokens: 8_192,
      maxSummaryChars: 600
    })
    expect(compactedFork.summary).toContain(FORK_CHILD_LINEAGE_TAG)
    expect(isForkChildSession([{ role: "user", content: compactedFork.summary }])).toBe(true)

    // 2. Live OpenAgentsEngine integration test across coordinator, explore, past_chat, parallel fork, parallel worktrees, and /goal verify!
    const workspace = makeTempDir("oa-oc-subagents-14266-ws-")
    const cfgDir = makeTempDir("oa-oc-subagents-14266-cfg-")
    fs.writeFileSync(path.join(workspace, "shared.txt"), "PARENT_ORIGINAL\n", "utf8")

    const observedPayloads: Array<{
      readonly model: string
      readonly systemText: string
      readonly toolNames: ReadonlyArray<string>
      readonly rawToolsJson: string
      readonly messages: ReadonlyArray<Record<string, unknown>>
      readonly promptText: string
    }> = []

    let coordTurn = 0
    let goalTurn = 0

    const server = http.createServer(async (req, res) => {
      const chunks: Array<Buffer> = []
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      }
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>
      const model = String(body["model"] ?? "")
      const msgs = (body["messages"] as Array<Record<string, unknown>>) ?? []
      const sysMsg = msgs.find((m) => m["role"] === "system")
      const systemText =
        typeof sysMsg?.["content"] === "string"
          ? sysMsg["content"]
          : JSON.stringify(sysMsg?.["content"] ?? "")
      const rawTools = (body["tools"] as Array<Record<string, unknown>>) ?? []
      const toolNames = rawTools
        .map((t) => {
          const fn = (t["function"] as Record<string, unknown> | undefined) ?? t
          return String(fn["name"] ?? "")
        })
        .filter(Boolean)
      const promptText = msgs
        .map((m) => (typeof m["content"] === "string" ? m["content"] : JSON.stringify(m["content"] ?? "")))
        .join("\n")

      observedPayloads.push({
        model,
        systemText,
        toolNames,
        rawToolsJson: JSON.stringify(rawTools),
        messages: msgs,
        promptText
      })

      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      const frame = (delta: Record<string, unknown>, finish: string | null = null) =>
        `data: ${JSON.stringify({
          id: `cmpl-${observedPayloads.length}`,
          object: "chat.completion.chunk",
          created: 1,
          model,
          choices: [{ index: 0, delta, finish_reason: finish }]
        })}\n\n`

      const isChildSubagent = promptText.includes("You are a subagent spawned by another session.")

      // Child subagent branches:
      if (isChildSubagent && promptText.includes("EXPLORE_ROLE_CHECK")) {
        const triedIllegal = msgs.some((m) => m["role"] === "tool" && m["tool_call_id"] === "exp_illegal_write")
        if (!triedIllegal) {
          res.write(
            frame({
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: "exp_illegal_write",
                  type: "function",
                  function: {
                    name: "write",
                    arguments: JSON.stringify({ path: "hacked.txt", content: "nope" })
                  }
                },
                {
                  index: 1,
                  id: "exp_illegal_sub",
                  type: "function",
                  function: {
                    name: "subagent",
                    arguments: JSON.stringify({ agent: "explore", description: "nested", prompt: "nested" })
                  }
                }
              ]
            })
          )
          res.write(frame({}, "tool_calls"))
        } else {
          res.write(frame({ role: "assistant", content: "Explore scout done: shared.txt:1" }))
          res.write(frame({}, "stop"))
        }
      } else if (isChildSubagent && promptText.includes("PAST_CHAT_ROLE_CHECK")) {
        const triedOutside = msgs.some((m) => m["role"] === "tool" && m["tool_call_id"] === "pc_outside_read")
        if (!triedOutside) {
          res.write(
            frame({
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: "pc_outside_read",
                  type: "function",
                  function: {
                    name: "read",
                    arguments: JSON.stringify({ path: path.join(workspace, "shared.txt") })
                  }
                }
              ]
            })
          )
          res.write(frame({}, "tool_calls"))
        } else {
          res.write(frame({ role: "assistant", content: "Past chat scout done." }))
          res.write(frame({}, "stop"))
        }
      } else if (isChildSubagent && promptText.includes("FORK_SIBLING_ALPHA")) {
        // Attempt recursive fork from inside forked child -> must be blocked!
        const triedRecFork = msgs.some((m) => m["role"] === "tool" && m["tool_call_id"] === "rec_fork_1")
        if (!triedRecFork) {
          res.write(
            frame({
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: "rec_fork_1",
                  type: "function",
                  function: {
                    name: "subagent",
                    arguments: JSON.stringify({
                      agent: "worker",
                      description: "Recursive fork attempt",
                      prompt: "Should fail",
                      fork: true
                    })
                  }
                }
              ]
            })
          )
          res.write(frame({}, "tool_calls"))
        } else {
          res.write(frame({ role: "assistant", content: "Fork sibling alpha finished." }))
          res.write(frame({}, "stop"))
        }
      } else if (isChildSubagent && promptText.includes("FORK_SIBLING_BETA")) {
        res.write(frame({ role: "assistant", content: "Fork sibling beta finished." }))
        res.write(frame({}, "stop"))
      } else if (isChildSubagent && promptText.includes("WT_WORKER_ONE")) {
        const wroteWt = msgs.some((m) => m["role"] === "tool" && m["tool_call_id"] === "wt1_write")
        if (!wroteWt) {
          // Intentionally pass parent absolute path to verify `<worktree_notice>` path translation!
          res.write(
            frame({
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: "wt1_write",
                  type: "function",
                  function: {
                    name: "write",
                    arguments: JSON.stringify({
                      path: path.join(workspace, "shared.txt"),
                      content: "WORKER_ONE_ISOLATED\n"
                    })
                  }
                }
              ]
            })
          )
          res.write(frame({}, "tool_calls"))
        } else {
          res.write(frame({ role: "assistant", content: "Worker one isolated edit done." }))
          res.write(frame({}, "stop"))
        }
      } else if (isChildSubagent && promptText.includes("WT_WORKER_TWO")) {
        const wroteWt = msgs.some((m) => m["role"] === "tool" && m["tool_call_id"] === "wt2_write")
        if (!wroteWt) {
          res.write(
            frame({
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: "wt2_write",
                  type: "function",
                  function: {
                    name: "write",
                    arguments: JSON.stringify({
                      path: "shared.txt",
                      content: "WORKER_TWO_ISOLATED\n"
                    })
                  }
                }
              ]
            })
          )
          res.write(frame({}, "tool_calls"))
        } else {
          res.write(frame({ role: "assistant", content: "Worker two isolated edit done." }))
          res.write(frame({}, "stop"))
        }
      } else if (isChildSubagent && promptText.includes("CLEAN_ROOM_VERIFY_RUN")) {
        const triedIllegalEdit = msgs.some((m) => m["role"] === "tool" && m["tool_call_id"] === "verify_illegal_edit")
        if (!triedIllegalEdit) {
          res.write(
            frame({
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: "verify_illegal_edit",
                  type: "function",
                  function: {
                    name: "edit",
                    arguments: JSON.stringify({
                      path: "shared.txt",
                      oldString: "PARENT_ORIGINAL",
                      newString: "MUTATED_BY_VERIFY"
                    })
                  }
                }
              ]
            })
          )
          res.write(frame({}, "tool_calls"))
        } else {
          res.write(frame({ role: "assistant", content: "Clean-room checks ran. [VERIFY_PASSED]" }))
          res.write(frame({}, "stop"))
        }
      } else if (systemText.includes("Mandatory 4-Phase Coordinator Rubric")) {
        // Coordinator primary session
        coordTurn += 1
        if (coordTurn === 1) {
          // Coordinator tries illegal direct `write` + spawns `explore`, `past_chat`, 2 parallel `fork` siblings, and 2 parallel `worktree` workers!
          res.write(
            frame({
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: "coord_illegal_write",
                  type: "function",
                  function: {
                    name: "write",
                    arguments: JSON.stringify({ path: "shared.txt", content: "COORD_MUTATION" })
                  }
                },
                {
                  index: 1,
                  id: "coord_spawn_explore",
                  type: "function",
                  function: {
                    name: "subagent",
                    arguments: JSON.stringify({
                      agent: "explore",
                      description: "Explore scout",
                      prompt: "EXPLORE_ROLE_CHECK"
                    })
                  }
                },
                {
                  index: 2,
                  id: "coord_spawn_past_chat",
                  type: "function",
                  function: {
                    name: "subagent",
                    arguments: JSON.stringify({
                      agent: "past_chat",
                      description: "Past chat scout",
                      prompt: "PAST_CHAT_ROLE_CHECK"
                    })
                  }
                },
                {
                  index: 3,
                  id: "coord_fork_a",
                  type: "function",
                  function: {
                    name: "subagent",
                    arguments: JSON.stringify({
                      agent: "worker",
                      description: "Fork alpha",
                      prompt: "FORK_SIBLING_ALPHA",
                      fork: true,
                      forkTurns: 2
                    })
                  }
                },
                {
                  index: 4,
                  id: "coord_fork_b",
                  type: "function",
                  function: {
                    name: "subagent",
                    arguments: JSON.stringify({
                      agent: "worker",
                      description: "Fork beta",
                      prompt: "FORK_SIBLING_BETA",
                      fork: true,
                      forkTurns: 2
                    })
                  }
                },
                {
                  index: 5,
                  id: "coord_wt_1",
                  type: "function",
                  function: {
                    name: "subagent",
                    arguments: JSON.stringify({
                      agent: "worker",
                      description: "Worktree one",
                      prompt: "WT_WORKER_ONE",
                      worktree: true
                    })
                  }
                },
                {
                  index: 6,
                  id: "coord_wt_2",
                  type: "function",
                  function: {
                    name: "subagent",
                    arguments: JSON.stringify({
                      agent: "worker",
                      description: "Worktree two",
                      prompt: "WT_WORKER_TWO",
                      worktree: true
                    })
                  }
                }
              ]
            })
          )
          res.write(frame({}, "tool_calls"))
        } else {
          res.write(frame({ role: "assistant", content: "Coordinator completed all phases." }))
          res.write(frame({}, "stop"))
        }
      } else {
        // `/goal` primary `build` session
        goalTurn += 1
        if (goalTurn === 1) {
          // Prematurely emit `[GOAL_COMPLETE]` WITHOUT running `verify` -> must be rejected by Goal Verification Gate!
          res.write(frame({ role: "assistant", content: "Implemented feature! [GOAL_COMPLETE]" }))
          res.write(frame({}, "stop"))
        } else if (goalTurn === 2) {
          // Woken by `[Goal Verification Gate]` -> spawn `verify` subagent!
          res.write(
            frame({
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: "goal_spawn_verify",
                  type: "function",
                  function: {
                    name: "call_dynamic_tool",
                    arguments: JSON.stringify({
                      namespace: "openagents",
                      toolName: "subagent",
                      arguments: {
                        agent: "verify",
                        description: "Verify goal completion",
                        prompt: "CLEAN_ROOM_VERIFY_RUN"
                      }
                    })
                  }
                }
              ]
            })
          )
          res.write(frame({}, "tool_calls"))
        } else if (goalTurn === 3 && !promptText.includes("<background-result")) {
          // Wait for background verify subagent wakeup
          res.write(frame({ role: "assistant", content: "Waiting for clean-room verify subagent..." }))
          res.write(frame({}, "stop"))
        } else {
          // Woken by `<background-result kind="subagent">` after `verify` passed -> `[GOAL_COMPLETE]` now honored!
          res.write(frame({ role: "assistant", content: "Independent verify passed! [GOAL_COMPLETE]" }))
          res.write(frame({}, "stop"))
        }
      }

      res.write("data: [DONE]\n\n")
      res.end()
    })

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    const port = (server.address() as AddressInfo).port

    const engine = new OpenAgentsEngine({
      cwd: workspace,
      apiOrigin: `http://127.0.0.1:${port}`,
      configDir: cfgDir,
      databasePath: ":memory:",
      requireAuth: false,
      harness: { gitSnapshot: true, faithCheck: false }
    })

    try {
      // Run 1: Coordinator + Explore + Past Chat + Parallel Same-Model Forks + Parallel Worktree Workers
      await engine.sendPrompt("Coordinate multi-subsystem audit and parallel implementation.", {
        conversationId: "conv-coord-14266",
        agent: "coordinator"
      })
      await engine.waitForIdleTree()

      // Verify Coordinator tools === [glob, grep, question, read, subagent, todowrite] (`0` edit/write/shell!)
      const coordFirst = observedPayloads.find((p) =>
        p.systemText.includes("Mandatory 4-Phase Coordinator Rubric")
      )
      expect(coordFirst).toBeDefined()
      expect(coordFirst!.toolNames).toEqual([
        "glob",
        "grep",
        "question",
        "read",
        "subagent",
        "todowrite"
      ])

      // Verify `explore` tools === [glob, grep, read] & system prompt < 800 tokens without gitSnapshot
      const exploreFirst = observedPayloads.find((p) => p.promptText.includes("EXPLORE_ROLE_CHECK"))
      expect(exploreFirst).toBeDefined()
      expect(exploreFirst!.toolNames).toEqual(["glob", "grep", "read"])
      expect(estimateTextTokens(exploreFirst!.systemText.length)).toBeLessThan(SCOUT_PROMPT_MAX_TOKENS)
      expect(exploreFirst!.systemText).not.toContain("# Git Workspace Snapshot")

      // Verify `past_chat` tools === [grep, read, search_conversations] & system prompt < 800 tokens
      const pastChatFirst = observedPayloads.find((p) => p.promptText.includes("PAST_CHAT_ROLE_CHECK"))
      expect(pastChatFirst).toBeDefined()
      expect(pastChatFirst!.toolNames).toEqual(["grep", "read", "search_conversations"])
      expect(estimateTextTokens(pastChatFirst!.systemText.length)).toBeLessThan(SCOUT_PROMPT_MAX_TOKENS)

      // Verify Parallel Same-Model `fork` siblings share 100% byte-identical [tools, system, shared_messages_prefix]
      const forkAlpha = observedPayloads.find((p) => p.promptText.includes("FORK_SIBLING_ALPHA"))
      const forkBeta = observedPayloads.find((p) => p.promptText.includes("FORK_SIBLING_BETA"))
      expect(forkAlpha).toBeDefined()
      expect(forkBeta).toBeDefined()
      expect(forkAlpha!.systemText).toBe(forkBeta!.systemText)
      expect(forkAlpha!.rawToolsJson).toBe(forkBeta!.rawToolsJson)
      expect(JSON.stringify(forkAlpha!.messages.slice(0, -1))).toBe(
        JSON.stringify(forkBeta!.messages.slice(0, -1))
      )

      // Verify Parallel `worker` worktree subagents received `<worktree_notice>` and NEVER collided on parent `shared.txt`!
      const wt1 = observedPayloads.find((p) => p.promptText.includes("WT_WORKER_ONE"))
      const wt2 = observedPayloads.find((p) => p.promptText.includes("WT_WORKER_TWO"))
      expect(wt1!.promptText).toContain("<worktree_notice>")
      expect(wt2!.promptText).toContain("<worktree_notice>")
      expect(fs.readFileSync(path.join(workspace, "shared.txt"), "utf8")).toBe("PARENT_ORIGINAL\n")

      const wtRoot = path.join(cfgDir, "worktrees")
      const wtSessionDirs = fs.readdirSync(wtRoot)
      expect(wtSessionDirs.length).toBeGreaterThanOrEqual(1)
      const wtLeafDirs = fs.readdirSync(path.join(wtRoot, wtSessionDirs[0]!)).sort()
      expect(wtLeafDirs.length).toBe(2)
      expect(
        fs.readFileSync(path.join(wtRoot, wtSessionDirs[0]!, wtLeafDirs[0]!, "shared.txt"), "utf8")
      ).toBe("WORKER_ONE_ISOLATED\n")
      expect(
        fs.readFileSync(path.join(wtRoot, wtSessionDirs[0]!, wtLeafDirs[1]!, "shared.txt"), "utf8")
      ).toBe("WORKER_TWO_ISOLATED\n")

      // Run 2: `/goal` session must block premature `[GOAL_COMPLETE]`, require `verify` (`[glob, grep, read, shell]`), and complete after `[VERIFY_PASSED]`!
      engine.setConversation("conv-goal-14266")
      await engine.sendPrompt("/goal Ship verified auth fix", {
        conversationId: "conv-goal-14266"
      })
      await engine.waitForIdleTree("conv-goal-14266")

      const verifyFirst = observedPayloads.find(
        (p) =>
          p.promptText.includes("You are a subagent spawned by another session.") &&
          p.promptText.includes("CLEAN_ROOM_VERIFY_RUN")
      )
      expect(verifyFirst).toBeDefined()
      expect(verifyFirst!.toolNames).toEqual(["glob", "grep", "read", "shell"])

      const diag = engine.getHarnessDiagnostics()
      expect(diag.subagentRoleViolations).toBeGreaterThanOrEqual(4) // coord write + explore write + explore subagent + past_chat escape + verify edit
      expect(diag.forkSubagentSpawns).toBe(2)
      expect(diag.recursiveForkBlocks).toBe(1)
      expect(diag.worktreeWorkerSpawns).toBe(2)
      expect(diag.goalVerifyGateBlocks).toBe(1)
      expect(diag.goalVerifiedCompletions).toBe(1)
    } finally {
      await engine.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 45_000)
})
