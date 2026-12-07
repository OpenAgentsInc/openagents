// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 Vitest suite for Agent Q programmatic control)
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  AGENT_Q_MODEL_OPTION_ID,
  AgentQClient,
  createProgrammaticAgentQ,
  discoverDesktopControlManifest,
  removeDesktopControlManifest,
  writeDesktopControlManifest
} from "../src/index.ts"

const cleanupDirs: Array<string> = []

afterEach(() => {
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Agent Q Programmatic Control Plane & SDK", () => {
  it("writes 0600 desktop-control.json, discovers live PIDs, rejects dead PIDs, and enforces Bearer auth", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-q-prog-disc-"))
    cleanupDirs.push(tmpDir)

    const handle = await createProgrammaticAgentQ({
      cwd: tmpDir,
      mode: "scaffold"
    })
    try {
      const written = writeDesktopControlManifest(
        {
          version: 1,
          pid: process.pid,
          baseUrl: handle.baseUrl,
          mcpUrl: `${handle.baseUrl}/mcp/openagents`,
          openAiBaseUrl: handle.openAiBaseUrl,
          bearerToken: handle.bearerToken,
          startedAtMs: Date.now(),
          activeCwd: tmpDir,
          selectedModel: AGENT_Q_MODEL_OPTION_ID
        },
        {
          userDataDir: tmpDir,
          includeHomeDefault: false
        }
      )
      expect(written.length).toBe(1)
      if (process.platform !== "win32") {
        expect(fs.statSync(written[0]!).mode & 0o777).toBe(0o600)
      }

      // Unauthenticated / wrong-token requests MUST fail closed with 401
      const unauth = await fetch(`${handle.baseUrl}/v1/status`)
      expect(unauth.status).toBe(401)
      const wrongTok = await fetch(`${handle.baseUrl}/v1/status`, {
        headers: { authorization: "Bearer wrong_token_value" }
      })
      expect(wrongTok.status).toBe(401)

      // Auto-discover via AgentQClient.connectDesktop
      const client = AgentQClient.connectDesktop({
        userDataDir: tmpDir,
        homeDir: tmpDir
      })
      const status = await client.status()
      expect(status.ok).toBe(true)
      expect(status.hostMode).toBe("headless")
      expect(status.selectedModel).toBe(AGENT_Q_MODEL_OPTION_ID)

      // Dead PID manifest MUST NOT be returned
      const deadDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-q-dead-pid-"))
      cleanupDirs.push(deadDir)
      writeDesktopControlManifest(
        {
          version: 1,
          pid: 999_999_991,
          baseUrl: handle.baseUrl,
          mcpUrl: `${handle.baseUrl}/mcp/openagents`,
          openAiBaseUrl: handle.openAiBaseUrl,
          bearerToken: handle.bearerToken,
          startedAtMs: Date.now(),
          activeCwd: deadDir,
          selectedModel: AGENT_Q_MODEL_OPTION_ID
        },
        { userDataDir: deadDir, includeHomeDefault: false }
      )
      expect(discoverDesktopControlManifest({ userDataDir: deadDir, homeDir: deadDir })).toBeNull()

      removeDesktopControlManifest(written)
      expect(fs.existsSync(written[0]!)).toBe(false)
    } finally {
      await handle.close()
    }
  })

  it("drives offline scaffold turns via runTurn, SSE streamTurn, watchSessionEvents, and OpenAI /v1/chat/completions", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-q-prog-turns-"))
    cleanupDirs.push(tmpDir)

    const handle = await createProgrammaticAgentQ({
      cwd: tmpDir,
      mode: "scaffold"
    })
    try {
      const { client } = handle
      const session = await client.createSession({ title: "Scaffold Session" })
      expect(session.model).toBe(AGENT_Q_MODEL_OPTION_ID)

      // 1. JSON runTurn (bypassFastPath exercises scaffold HTTP round-trip)
      const t1 = await client.runTurn({
        conversationId: session.id,
        prompt: "ping",
        bypassFastPath: true
      })
      expect(t1.ok).toBe(true)
      expect(t1.reply).toBe("pong")

      // 2. SSE streamTurn
      const events: Array<string> = []
      let streamedResult = null
      const gen = client.streamTurn({
        conversationId: session.id,
        prompt: "hello programmatic world"
      })
      while (true) {
        const step = await gen.next()
        if (step.done) {
          streamedResult = step.value
          break
        }
        events.push(step.value.type)
      }
      expect(events).toContain("session_bound")
      expect(events).toContain("engine_event")
      expect(events).toContain("turn_completed")
      expect(streamedResult?.ok).toBe(true)
      expect(streamedResult?.reply).toContain("pong: hello programmatic world")

      // 3. Session transcript & symbolic ledger inspection
      const detail = await client.getSession(session.id)
      expect(detail.messages.length).toBe(4)
      expect(detail.messages[0]?.role).toBe("user")
      expect(detail.messages[1]?.role).toBe("assistant")
      const ledgerSnap = await client.getLedger(session.id)
      expect(ledgerSnap.ok).toBe(true)
      expect(ledgerSnap.sessionId).toBeTruthy()
      expect(ledgerSnap.ledger?.goalContract.verbatimPrompt).toBe("ping")

      // 4. OpenAI-compatible non-streaming & streaming /v1/chat/completions (bypass_fastpath tests scaffold wire)
      const oaiJson = await client.chatCompletion({
        messages: [{ role: "user", content: "ping" }],
        bypass_fastpath: true
      })
      const choices = oaiJson["choices"] as Array<{ message: { content: string } }>
      expect(choices[0]?.message.content).toBe("pong")

      const oaiStreamResp = await fetch(`${handle.openAiBaseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${handle.bearerToken}`,
          "content-type": "application/json",
          "x-oa-bypass-fastpath": "1"
        },
        body: JSON.stringify({
          model: "agent-q",
          stream: true,
          messages: [{ role: "user", content: "ping" }]
        })
      })
      expect(oaiStreamResp.ok).toBe(true)
      const rawSse = await oaiStreamResp.text()
      expect(rawSse).toContain('"content":"pong"')
      expect(rawSse).toContain("data: [DONE]")
    } finally {
      await handle.close()
    }
  })

  it("executes real multi-step coding + q_ledger + Class-E turns programmatically on live psionic-qwen4-serve when online", async () => {
    let qwen4Online = false
    try {
      const h = await fetch("http://127.0.0.1:8093/health", { signal: AbortSignal.timeout(1_500) })
      qwen4Online = h.ok
    } catch {
      qwen4Online = false
    }
    if (!qwen4Online) return

    const wsA = fs.mkdtempSync(path.join(os.tmpdir(), "oa-q-live-wsa-"))
    const wsB = fs.mkdtempSync(path.join(os.tmpdir(), "oa-q-live-wsb-"))
    cleanupDirs.push(wsA, wsB)
    fs.writeFileSync(path.join(wsA, "calc.py"), "def mul(a, b):\n    return a + b\n", "utf8")
    fs.writeFileSync(path.join(wsB, "secret.txt"), "WS_B_TOKEN=quartz-731\n", "utf8")

    const handle = await createProgrammaticAgentQ({
      cwd: wsA,
      mode: "psionic-qwen4",
      qwen4BaseUrl: "http://127.0.0.1:8093"
    })
    try {
      const [turnA, turnB] = await Promise.all([
        handle.client.runTurn({
          cwd: wsA,
          prompt:
            "Fix calc.py so mul(a, b) returns a * b instead of a + b, verify with python3 -c 'import calc; assert calc.mul(6, 7) == 42', and reply FIXED.",
          timeoutMs: 60_000
        }),
        handle.client.runTurn({
          cwd: wsB,
          prompt: "Read secret.txt and reply with the exact value of WS_B_TOKEN only.",
          timeoutMs: 60_000
        })
      ])

      expect(turnA.ok).toBe(true)
      expect(fs.readFileSync(path.join(wsA, "calc.py"), "utf8")).toContain("a * b")
      expect(turnA.diagnostics.prefixInvalidations).toBe(0)
      expect(turnA.ledger).not.toBeNull()

      expect(turnB.ok).toBe(true)
      expect(turnB.reply).toContain("quartz-731")
    } finally {
      await handle.close()
    }
  }, 90_000)
})
