/**
 * Integration & Real-SIGKILL Crash Recovery Suite for `#15034`:
 * - Spawns a real child process running `PsionicDaemonServer` + `makeChatSessionDriver`,
 * - Runs Turn 1 with `clientMessageId`, blocks Turn 2 mid-approval, and sends real OS `SIGKILL` (`kill -9`),
 * - Boots a fresh `PsionicDaemonServer` on the same `daemonDir` / `homeDir` and verifies:
 *   1. `GET /api/session` preserves the session in `status: "idle"` with `0` phantom pending approvals.
 *   2. `GET /api/session/:id/log?after=<preKillSeq>` emits synthesized `turn_aborted` at `preKillSeq + 1`.
 *   3. Retrying `POST /api/session/:id/prompt` with the Turn-1 `clientMessageId` returns the identical
 *      admission receipt with `0` duplicate LLM executions.
 *   4. Sending a follow-up prompt lazily hydrates `<sessionId>.jsonl` (`respawnCount === 0`) so prior
 *      conversation history is included in the LLM request payload across daemon restarts.
 */
import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it } from "vitest"
import { makePsionicClient } from "@openagentsinc/agent/client/index.ts"
import type { ChatEndpoint } from "../src/chat/provider.ts"
import { PsionicDaemonServer } from "../src/server/index.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

const mockEndpoint: ChatEndpoint = {
  provider: "openai-compatible",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:18099/v1",
  model: "mock-restart-model"
}

function makeSseTextResponse(text: string): Response {
  const payload =
    `data: ${JSON.stringify({
      choices: [{ delta: { content: text }, finish_reason: "stop" }],
      usage: { prompt_tokens: 20, completion_tokens: 10 }
    })}\n\n` + `data: [DONE]\n\n`
  return new Response(payload, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

describe("PsionicDaemonServer SQLite persistence, SIGKILL recovery & history hydration (#15034)", () => {
  it("survives real OS SIGKILL mid-approval, deduplicates clientMessageId, and resumes .jsonl conversation history on respawnCount === 0", async () => {
    const root = makeTempDir("oa-daemon-sigkill-")
    const homeDir = path.join(root, "home")
    const daemonDir = path.join(root, "daemon")
    const wsDir = path.join(root, "ws")
    fs.mkdirSync(homeDir, { recursive: true })
    fs.mkdirSync(daemonDir, { recursive: true })
    fs.mkdirSync(wsDir, { recursive: true })

    const readyFilePath = path.join(root, "ready.json")
    const repoServerIndex = path.resolve(import.meta.dirname, "../src/server/index.ts")
    const childScriptSource = `
import fs from "node:fs"
import { Effect } from "effect"
import { PsionicDaemonServer } from ${JSON.stringify(repoServerIndex)}

const daemonDir = process.env.OA_TEST_DAEMON_DIR!
const homeDir = process.env.OA_TEST_HOME_DIR!
const wsDir = process.env.OA_TEST_WS_DIR!
const readyPath = process.env.OA_TEST_READY_PATH!

const gatedTool = {
  name: "gated_probe",
  description: "Requires approval",
  origin: "builtin",
  parameters: { type: "object", properties: { target: { type: "string" } }, required: ["target"] },
  readOnly: false,
  concurrencySafe: false,
  destructive: true,
  isEnabled: () => true,
  isReadOnly: () => false,
  isConcurrencySafe: () => false,
  isDestructive: () => true,
  summarizeArgs: (raw) => raw,
  executeRaw: () => Effect.succeed({ ok: true, preview: "ok", content: "ok" })
}

const daemon = new PsionicDaemonServer({
  daemonDir,
  homeDir,
  defaultCwd: wsDir,
  port: 0,
  defaultEndpoint: {
    provider: "openai-compatible",
    protocol: "openai",
    baseUrl: "http://127.0.0.1:18099/v1",
    model: "mock-restart-model"
  },
  defaultTools: [gatedTool],
  defaultSessionOptions: {
    homeDir,
    permissionMode: "ask",
    toolSurfaceMode: "all",
    toolsFilter: ["gated_probe"],
    decisionSettings: { enabled: false },
    loadSettingsPermissions: false,
    persistGoal: false,
    enableMemory: false
  },
  fetchImpl: async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    if (
      url.endsWith("/models") ||
      url.endsWith("/props") ||
      url.endsWith("/health") ||
      url.endsWith("/server_info") ||
      !init?.body
    ) {
      return new Response(JSON.stringify({ ok: true, data: [] }), {
        status: 200,
        headers: { "content-type": "application/json" }
      })
    }
    const body = JSON.parse(String(init.body))
    const msgs = Array.isArray(body.messages) ? body.messages : []
    const last = msgs[msgs.length - 1]
    const content = typeof last?.content === "string" ? last.content : ""
    if (content.includes("TRIGGER_APPROVAL_HANG")) {
      const tc = {
        choices: [{
          delta: {
            tool_calls: [{
              index: 0,
              id: "call_hang_1",
              type: "function",
              function: { name: "gated_probe", arguments: JSON.stringify({ target: "prod" }) }
            }]
          },
          finish_reason: "tool_calls"
        }],
        usage: { prompt_tokens: 15, completion_tokens: 8 }
      }
      return new Response("data: " + JSON.stringify(tc) + "\\n\\ndata: [DONE]\\n\\n", {
        status: 200,
        headers: { "content-type": "text/event-stream" }
      })
    }
    const reply = {
      choices: [{ delta: { content: "Remembered canary: ZETA-909" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 18, completion_tokens: 9 }
    }
    return new Response("data: " + JSON.stringify(reply) + "\\n\\ndata: [DONE]\\n\\n", {
      status: 200,
      headers: { "content-type": "text/event-stream" }
    })
  }
})

const state = await daemon.start()
fs.writeFileSync(readyPath, JSON.stringify(state))
await new Promise(() => {})
`

    const child = spawn("bun", ["--conditions=development", "-e", childScriptSource], {
      cwd: path.resolve(import.meta.dirname, ".."),
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        SSH_CONNECTION: "1",
        OA_TEST_DAEMON_DIR: daemonDir,
        OA_TEST_HOME_DIR: homeDir,
        OA_TEST_WS_DIR: wsDir,
        OA_TEST_READY_PATH: readyFilePath
      }
    })

    let childStderr = ""
    child.stderr?.on("data", (chunk: Buffer) => {
      childStderr += chunk.toString("utf8")
    })

    const waitForReady = async (): Promise<{
      readonly url: string
      readonly token: string
      readonly pid: number
    }> => {
      const deadline = Date.now() + 15_000
      while (Date.now() < deadline) {
        if (fs.existsSync(readyFilePath)) {
          const text = fs.readFileSync(readyFilePath, "utf8").trim()
          if (text.length > 0) {
            return JSON.parse(text) as { url: string; token: string; pid: number }
          }
        }
        if (child.exitCode !== null) {
          throw new Error(`Child daemon exited early (${child.exitCode}): ${childStderr}`)
        }
        await new Promise((r) => setTimeout(r, 40))
      }
      throw new Error(`Timed out waiting for child daemon ready.json: ${childStderr}`)
    }

    let sessionId = ""
    let turn1Receipt!: { turnNumber: number; startSeq: number }
    let preKillSeq = 0
    let orphanApprovalId = ""

    try {
      const state1 = await waitForReady()
      const client1 = makePsionicClient({
        baseUrl: state1.url,
        token: state1.token,
        directory: wsDir
      })

      const created = await Effect.runPromise(
        client1.createSession({
          cwd: wsDir,
          title: "Durable Mobile Thread",
          permissionMode: "ask"
        })
      )
      sessionId = created.id

      const res1 = await Effect.runPromise(
        client1.prompt(sessionId, {
          prompt: "Store canary code ZETA-909",
          clientMessageId: "msg_mobile_1",
          wait: true
        })
      )
      expect(res1.accepted).toBe(true)
      turn1Receipt = { turnNumber: res1.turnNumber, startSeq: res1.startSeq }

      // Start Turn 2 which blocks on tool approval
      await Effect.runPromise(
        client1.prompt(sessionId, {
          prompt: "TRIGGER_APPROVAL_HANG",
          clientMessageId: "msg_mobile_2",
          wait: false
        })
      )

      const approvalDeadline = Date.now() + 8_000
      let stableSeq: number | undefined
      while (Date.now() < approvalDeadline) {
        const cur = await Effect.runPromise(client1.getSession(sessionId))
        if (cur.status === "waiting_approval" && cur.pendingApprovals.length > 0) {
          if (stableSeq === cur.latestSeq) {
            preKillSeq = cur.latestSeq
            orphanApprovalId = cur.pendingApprovals[0]!.approvalID
            break
          }
          stableSeq = cur.latestSeq
          await new Promise((r) => setTimeout(r, 60))
          continue
        }
        stableSeq = undefined
        await new Promise((r) => setTimeout(r, 30))
      }
      expect(orphanApprovalId.length).toBeGreaterThan(0)
      expect(preKillSeq).toBeGreaterThan(turn1Receipt.startSeq)

      // Real OS SIGKILL (kill -9) — zero graceful shutdown handlers run!
      child.kill("SIGKILL")
      await new Promise<void>((resolve) => {
        if (child.exitCode !== null || child.signalCode !== null) {
          resolve()
          return
        }
        child.once("exit", () => resolve())
      })
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL")
      }
    }

    // Boot Generation 2 in-process against the exact same daemonDir & homeDir!
    let llmCallCountGen2 = 0
    const capturedMessagesGen2: Array<ReadonlyArray<{ role?: string; content?: unknown }>> = []
    const daemon2 = new PsionicDaemonServer({
      daemonDir,
      homeDir,
      defaultCwd: wsDir,
      port: 0,
      defaultEndpoint: mockEndpoint,
      defaultSessionOptions: {
        homeDir,
        decisionSettings: { enabled: false },
        loadSettingsPermissions: false,
        persistGoal: false,
        enableMemory: false
      },
      fetchImpl: async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
        if (
          url.endsWith("/models") ||
          url.endsWith("/props") ||
          url.endsWith("/health") ||
          url.endsWith("/server_info") ||
          !init?.body
        ) {
          return new Response(JSON.stringify({ ok: true, data: [] }), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
        }
        const parsed = JSON.parse(String(init.body)) as {
          messages?: ReadonlyArray<{ role?: string; content?: unknown }>
        }
        if (!Array.isArray(parsed.messages) || parsed.messages.length === 0) {
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
        }
        llmCallCountGen2 += 1
        capturedMessagesGen2.push(parsed.messages)
        return makeSseTextResponse("Confirmed canary ZETA-909 after restart!")
      }
    })

    try {
      const state2 = await daemon2.start()
      const client2 = makePsionicClient({
        baseUrl: state2.url,
        token: state2.token,
        directory: wsDir
      })

      // 1. GET /api/session immediately lists the persisted session in idle state with 0 pending approvals
      const listed = await Effect.runPromise(client2.listSessions({ directory: wsDir }))
      const recovered = listed.find((s) => s.id === sessionId)
      expect(recovered).toBeDefined()
      expect(recovered?.title).toBe("Durable Mobile Thread")
      expect(recovered?.status).toBe("idle")
      expect(recovered?.pendingApprovals).toEqual([])
      expect(recovered?.latestSeq).toBe(preKillSeq + 1)
      expect(recovered?.respawnCount).toBe(0)

      // 2. GET /api/session/:id/log?after=<preKillSeq> replays synthesized turn_aborted at preKillSeq + 1
      const logsRes = await daemon2.getSessionLogs(sessionId, { sinceSeq: preKillSeq })
      expect(logsRes.events).toHaveLength(1)
      expect(logsRes.events[0]?.type).toBe("turn_aborted")
      expect(logsRes.events[0]?.seq).toBe(preKillSeq + 1)

      // 3. Stale approval settlement returns alreadyResolved: true (409 ApprovalAlreadySettledError)
      const staleSettle = await daemon2.respondApproval(sessionId, orphanApprovalId, {
        decision: "allow",
        source: "mobile-retry"
      })
      expect(staleSettle.ok).toBe(false)
      expect(staleSettle.alreadyResolved).toBe(true)

      // 4. Retrying Turn 1's clientMessageId returns identical receipt with 0 LLM calls!
      const dedupRes = await Effect.runPromise(
        client2.prompt(sessionId, {
          prompt: "Store canary code ZETA-909",
          metadata: { clientMessageId: "msg_mobile_1" },
          wait: true
        })
      )
      expect(dedupRes.accepted).toBe(true)
      expect(dedupRes.turnNumber).toBe(turn1Receipt.turnNumber)
      expect(dedupRes.startSeq).toBe(turn1Receipt.startSeq)
      expect(llmCallCountGen2).toBe(0)

      // 5. Next prompt lazily opens & parses <sessionId>.jsonl on respawnCount === 0, preserving Turn 1 history!
      const followupRes = await Effect.runPromise(
        client2.prompt(sessionId, {
          prompt: "What was the canary code?",
          clientMessageId: "msg_mobile_3",
          wait: true
        })
      )
      expect(followupRes.accepted).toBe(true)
      expect(llmCallCountGen2).toBe(1)

      const serializedPayload = JSON.stringify(capturedMessagesGen2[0] ?? [])
      expect(serializedPayload).toContain("Store canary code ZETA-909")
      expect(serializedPayload).toContain("Remembered canary: ZETA-909")
      expect(serializedPayload).toContain("What was the canary code?")
    } finally {
      await daemon2.stop()
    }
  }, 30_000)

  it("isolates custom daemonDir from implicit $HOME catalog scans and maps lock-screen INLINE_REPLY answers.reply / feedback into ask_user_question", async () => {
    const daemonDir = makeTempDir("oa-daemon-inline-reply-")
    const wsDir = makeTempDir("oa-ws-inline-reply-")

    const capturedToolResults: Array<string> = []
    let turnStep = 0

    // Deliberately omit `homeDir` to verify custom `daemonDir` never scans real $HOME!
    const daemon = new PsionicDaemonServer({
      daemonDir,
      defaultCwd: wsDir,
      port: 0,
      defaultEndpoint: mockEndpoint,
      defaultTools: [],
      defaultSessionOptions: {
        homeDir: daemonDir,
        decisionSettings: { enabled: false },
        loadSettingsPermissions: false,
        persistGoal: false,
        enableMemory: false
      },
      fetchImpl: async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
        if (url.endsWith("/models")) {
          return Response.json({ data: [{ id: "mock-restart-model" }] })
        }
        const rawBody =
          typeof init?.body === "string"
            ? init.body
            : init?.body instanceof Uint8Array
              ? Buffer.from(init.body).toString("utf8")
              : "{}"
        const parsed = JSON.parse(rawBody) as {
          messages?: ReadonlyArray<{ role?: string; content?: unknown }>
        }
        const msgs = parsed.messages ?? []
        const lastMsg = msgs[msgs.length - 1]
        turnStep += 1

        if (lastMsg?.role === "tool") {
          capturedToolResults.push(
            typeof lastMsg.content === "string"
              ? lastMsg.content
              : JSON.stringify(lastMsg.content)
          )
          const doneChunk =
            `data: ${JSON.stringify({
              id: `cmpl_${turnStep}`,
              object: "chat.completion.chunk",
              choices: [
                {
                  index: 0,
                  delta: { role: "assistant", content: "Question answered." },
                  finish_reason: "stop"
                }
              ]
            })}\n\n` + `data: [DONE]\n\n`
          return new Response(doneChunk, {
            status: 200,
            headers: { "content-type": "text/event-stream" }
          })
        }

        const toolCallChunk =
          `data: ${JSON.stringify({
            id: `cmpl_q_${turnStep}`,
            object: "chat.completion.chunk",
            choices: [
              {
                index: 0,
                delta: {
                  role: "assistant",
                  tool_calls: [
                    {
                      index: 0,
                      id: `call_q_${turnStep}`,
                      type: "function",
                      function: {
                        name: "ask_user_question",
                        arguments: JSON.stringify({
                          questions: [
                            {
                              header: "Region",
                              question: "Which deployment region?",
                              options: [
                                { label: "us-east-1", description: "Default East" },
                                { label: "eu-west-1", description: "Europe West" }
                              ]
                            }
                          ]
                        })
                      }
                    }
                  ]
                },
                finish_reason: "tool_calls"
              }
            ]
          })}\n\n` + `data: [DONE]\n\n`
        return new Response(toolCallChunk, {
          status: 200,
          headers: { "content-type": "text/event-stream" }
        })
      }
    })

    const state = await daemon.start()
    try {
      // 1. Custom daemonDir without explicit homeDir/externalCatalogRoots returns [] immediately
      const catRes = await fetch(`${state.url}/api/catalog/session`, {
        headers: { authorization: `Bearer ${state.token}` }
      })
      expect(catRes.status).toBe(200)
      const catBody = (await catRes.json()) as { sessions: ReadonlyArray<unknown> }
      expect(catBody.sessions).toEqual([])
      expect(fs.existsSync(path.join(daemonDir, "harness-catalog.sqlite"))).toBe(false)

      const client = makePsionicClient({
        baseUrl: state.url,
        token: state.token,
        directory: wsDir
      })
      const created = await Effect.runPromise(
        client.createSession({ cwd: wsDir, title: "Inline Reply Thread", permissionMode: "ask" })
      )

      const waitAndSettleQuestion = async (payload: Record<string, unknown>): Promise<void> => {
        await Effect.runPromise(
          client.prompt(created.id, { prompt: "Ask me for region", wait: false })
        )
        let approvalId = ""
        const deadline = Date.now() + 5_000
        while (Date.now() < deadline) {
          const snap = await Effect.runPromise(client.getSession(created.id))
          if (snap.pendingApprovals.length > 0) {
            approvalId = snap.pendingApprovals[0]!.approvalID
            break
          }
          await new Promise((r) => setTimeout(r, 20))
        }
        expect(approvalId.length).toBeGreaterThan(0)

        const settleRes = await fetch(
          `${state.url}/api/session/${encodeURIComponent(created.id)}/approval/${encodeURIComponent(approvalId)}`,
          {
            method: "POST",
            headers: {
              authorization: `Bearer ${state.token}`,
              "content-type": "application/json"
            },
            body: JSON.stringify(payload)
          }
        )
        expect(settleRes.status).toBe(200)

        const idleDeadline = Date.now() + 5_000
        while (Date.now() < idleDeadline) {
          const snap = await Effect.runPromise(client.getSession(created.id))
          if (snap.status === "idle") break
          await new Promise((r) => setTimeout(r, 20))
        }
      }

      // 2a. Lock-screen INLINE_REPLY with `{ answers: { reply: "ap-northeast-1" }, feedback: "ap-northeast-1" }`
      await waitAndSettleQuestion({
        decision: "allow",
        source: "mobile-push",
        feedback: "ap-northeast-1",
        answers: { reply: "ap-northeast-1" }
      })
      expect(capturedToolResults[0]).toContain("ap-northeast-1")
      expect(capturedToolResults[0]).not.toContain("\"Which deployment region?\":\"us-east-1\"")

      // 2b. Lock-screen INLINE_REPLY carrying `feedback` only (`answers` omitted)
      await waitAndSettleQuestion({
        decision: "allow",
        source: "mobile-push",
        feedback: "sa-east-1"
      })
      expect(capturedToolResults[1]).toContain("sa-east-1")
    } finally {
      await daemon.stop()
    }
  }, 20_000)

  it("gates mobile_* WorkspaceTools on PsionicDaemonServer (makeChatSessionDriver) when unpaired and dispatches canonical mobile.open_url when paired", async () => {
    const daemonDir = makeTempDir("oa-daemon-mobile-mcp-")
    const wsDir = makeTempDir("oa-ws-mobile-mcp-")

    let capturedWireToolNames: Array<string> = []
    let mobileToolResultPayload = ""
    let turnStep = 0

    const daemon = new PsionicDaemonServer({
      daemonDir,
      defaultCwd: wsDir,
      port: 0,
      defaultEndpoint: mockEndpoint,
      defaultTools: [],
      defaultSessionOptions: {
        homeDir: daemonDir,
        toolSurfaceMode: "all",
        decisionSettings: { enabled: false },
        loadSettingsPermissions: false,
        persistGoal: false,
        enableMemory: false
      },
      fetchImpl: async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
        if (url.endsWith("/models")) {
          return Response.json({ data: [{ id: "mock-restart-model" }] })
        }
        const rawBody =
          typeof init?.body === "string"
            ? init.body
            : init?.body instanceof Uint8Array
              ? Buffer.from(init.body).toString("utf8")
              : ""
        const parsed = (rawBody ? JSON.parse(rawBody) : {}) as {
          tools?: Array<{ function?: { name?: string }; name?: string }>
          messages?: Array<{ role?: string; content?: unknown }>
        }
        if (!Array.isArray(parsed.messages) || parsed.messages.length === 0) {
          return Response.json({ ok: true })
        }
        capturedWireToolNames = (parsed.tools ?? [])
          .map((t) => t.function?.name ?? t.name ?? "")
          .filter((n) => n.length > 0)
        for (const name of capturedWireToolNames) {
          expect(name).toMatch(/^[A-Za-z0-9_-]{1,64}$/)
        }
        turnStep += 1
        if (turnStep === 1) {
          // Turn 1 runs while UNPAIRED
          return makeSseTextResponse("Unpaired turn complete.")
        }
        if (turnStep === 2) {
          // Turn 2 runs while PAIRED -> invoke `mobile_open_url`
          const callFrame = JSON.stringify({
            id: "chatcmpl_mobile_open",
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_mob_1",
                      type: "function",
                      function: {
                        name: "mobile_open_url",
                        arguments: JSON.stringify({
                          url: "https://openagents.com/docs",
                          timeoutMs: 5000
                        })
                      }
                    }
                  ]
                },
                finish_reason: null
              },
              {
                index: 0,
                delta: {},
                finish_reason: "tool_calls"
              }
            ]
          })
          return new Response(`data: ${callFrame}\n\ndata: [DONE]\n\n`, {
            status: 200,
            headers: { "content-type": "text/event-stream" }
          })
        }
        const toolMsg = [...(parsed.messages ?? [])].reverse().find((m) => m.role === "tool")
        mobileToolResultPayload =
          typeof toolMsg?.content === "string"
            ? toolMsg.content
            : JSON.stringify(toolMsg?.content ?? "")
        return makeSseTextResponse("Opened URL on paired phone.")
      }
    })

    try {
      const state = await daemon.start()
      const client = makePsionicClient({
        baseUrl: state.url,
        token: state.token,
        directory: wsDir
      })

      const created = await Effect.runPromise(
        client.createSession({
          title: "Mobile Tool Gate Session",
          cwd: wsDir,
          permissionMode: "bypassPermissions"
        })
      )

      // 1. Unpaired turn: `mobile_open_url`, `mobile_capture_photo`, `mobile_share_file` MUST NOT be advertised!
      await Effect.runPromise(
        client.prompt(created.id, { prompt: "Check unpaired tools", wait: true })
      )
      expect(capturedWireToolNames).not.toContain("mobile_open_url")
      expect(capturedWireToolNames).not.toContain("mobile_capture_photo")
      expect(capturedWireToolNames).not.toContain("mobile_share_file")

      // 2. Pair a mobile device via `/api/pair` + `/api/pair/redeem`
      const pairRes = await fetch(`${state.url}/api/pair`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${state.token}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({ hostName: "Workstation", port: state.port })
      })
      expect(pairRes.status).toBe(200)
      const { code } = (await pairRes.json()) as { code: string }

      const redeemRes = await fetch(`${state.url}/api/pair/redeem`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code, deviceName: "Test iPhone" })
      })
      expect(redeemRes.status).toBe(200)
      const { sessionToken: phoneToken } = (await redeemRes.json()) as { sessionToken: string }

      // Listen on `/api/event` as the paired mobile device and approve `mobile.open_url`
      const sseAbort = new AbortController()
      let settledCall = false
      const ssePromise = (async () => {
        const res = await fetch(`${state.url}/api/event`, {
          headers: {
            authorization: `Bearer ${phoneToken}`,
            accept: "text/event-stream"
          },
          signal: sseAbort.signal
        })
        const reader = res.body!.getReader()
        const decoder = new TextDecoder()
        let buf = ""
        try {
          while (!settledCall) {
            const { done, value } = await reader.read()
            if (done) break
            buf += decoder.decode(value, { stream: true })
            let idx = buf.indexOf("\n\n")
            while (idx >= 0) {
              const block = buf.slice(0, idx)
              buf = buf.slice(idx + 2)
              idx = buf.indexOf("\n\n")
              const dataLine = block
                .split("\n")
                .find((l) => l.startsWith("data:"))
                ?.slice(5)
                .trim()
              if (!dataLine) continue
              const ev = JSON.parse(dataLine) as {
                type?: string
                data?: { callId?: string; toolName?: string }
              }
              if (ev.type === "client_mcp.request" && ev.data?.callId) {
                expect(ev.data.toolName).toBe("mobile.open_url")
                const replyRes = await fetch(
                  `${state.url}/api/session/${encodeURIComponent(created.id)}/client-mcp/reply`,
                  {
                    method: "POST",
                    headers: {
                      authorization: `Bearer ${phoneToken}`,
                      "content-type": "application/json"
                    },
                    body: JSON.stringify({
                      callId: ev.data.callId,
                      approved: true,
                      result: { openedUrl: "https://openagents.com/docs" }
                    })
                  }
                )
                expect(replyRes.status).toBe(200)
                settledCall = true
                break
              }
            }
          }
        } catch {
          // Ignore abort on teardown
        }
      })()

      // 3. Paired turn: `mobile_open_url` IS advertised (`^[A-Za-z0-9_-]{1,64}$`) and dispatches canonical `mobile.open_url`!
      await Effect.runPromise(
        client.prompt(created.id, { prompt: "Open docs on my phone", wait: true })
      )
      sseAbort.abort()
      await ssePromise

      expect(capturedWireToolNames).toEqual(
        expect.arrayContaining(["mobile_capture_photo", "mobile_open_url", "mobile_share_file"])
      )
      expect(settledCall).toBe(true)
      expect(mobileToolResultPayload).toContain("\"approved\":true")
      expect(mobileToolResultPayload).toContain("https://openagents.com/docs")
    } finally {
      await daemon.stop()
    }
  }, 20_000)
})
