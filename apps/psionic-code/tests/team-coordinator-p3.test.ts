import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { describe, expect, it } from "vitest"
import { TeamMailboxStore, type MailboxMessage } from "../src/agents/mailbox.ts"
import {
  TEAMMATE_MESSAGES_UI_CAP,
  appendBoundedTeammateMessage,
  isToolAllowedInCoordinatorMode
} from "../src/agents/team.ts"
import type { ToolApprovalRequest } from "../src/chat/permissions.ts"
import {
  ChatTurnEvent,
  PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
  type ChatEndpoint
} from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { createSessionTranscript, parseSessionFile } from "../src/chat/transcript.ts"
import { parseCliArgs } from "../src/cli.ts"
import { createDefaultWorkspaceTools } from "../src/tools/workspaceTools.ts"
import { formatApprovalPreview } from "../src/tui/approvalPanel.ts"

const mockEndpoint: ChatEndpoint = {
  provider: "openai",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "test-model"
}

function makeSseResponse(chunks: ReadonlyArray<string>): Response {
  const payload = [...chunks.map((c) => `data: ${c}\n\n`), "data: [DONE]\n\n"].join("")
  return new Response(payload, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

function makeToolCallChunk(id: string, name: string, args: Record<string, unknown>, index = 0): string {
  return JSON.stringify({
    choices: [
      {
        delta: {
          tool_calls: [
            {
              index,
              id,
              function: {
                name,
                arguments: JSON.stringify(args)
              }
            }
          ]
        }
      }
    ]
  })
}

function makeTextChunk(content: string): string {
  return JSON.stringify({
    choices: [{ delta: { content } }]
  })
}

function initTempGitRepo(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  execFileSync("git", ["init", "-q"], { cwd: dir })
  execFileSync("git", ["config", "user.email", "test@openagents.com"], { cwd: dir })
  execFileSync("git", ["config", "user.name", "OpenAgents Test"], { cwd: dir })
  fs.mkdirSync(path.join(dir, "src"), { recursive: true })
  fs.writeFileSync(
    path.join(dir, "src", "math.ts"),
    "export function add(a: number, b: number): number {\n  return a - b\n}\n",
    "utf8"
  )
  execFileSync("git", ["add", "."], { cwd: dir })
  execFileSync("git", ["commit", "-q", "-m", "initial"], { cwd: dir })
  return dir
}

describe("Issue #14766 — File-Locked Mailboxes & Cross-Session Agent Registry", () => {
  it("handles heavy concurrent mailbox writes/reads/acks with zero lost messages, zero JSON corruption, and stale-lock recovery", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-mailbox-lock-"))
    try {
      const store = new TeamMailboxStore({
        teamsDir: tmpDir,
        lockOptions: { timeoutMs: 15_000, staleLockMs: 120, retryDelayMs: 3 }
      })

      await store.registerAgent({
        agentId: "leader-1",
        sessionId: "ses-1",
        teamId: "team-1",
        name: "leader",
        role: "leader",
        cwd: tmpDir,
        status: "idle"
      })
      await store.registerAgent({
        agentId: "worker-1",
        sessionId: "ses-1",
        teamId: "team-1",
        name: "worker-1",
        role: "general",
        cwd: tmpDir,
        status: "idle"
      })

      // Plant a stale lockfile older than staleLockMs and verify automatic recovery
      const inboxPath = store.getInboxFilePath("team-1", "worker-1")
      fs.mkdirSync(path.dirname(inboxPath), { recursive: true })
      const staleLockPath = `${inboxPath}.lock`
      fs.writeFileSync(staleLockPath, '{"pid":999999,"token":"stale"}\n', "utf8")
      const oldDate = new Date(Date.now() - 5_000)
      fs.utimesSync(staleLockPath, oldDate, oldDate)

      const totalMessages = 32
      const sendPromises = Array.from({ length: totalMessages }, (_, i) =>
        store.sendMessage({
          teamId: "team-1",
          from: `sender-${i % 4}`,
          to: "worker-1",
          body: `payload-${i}`
        })
      )
      const results = await Promise.all(sendPromises)
      expect(results.every((r) => r.ok)).toBe(true)

      // Raw file on disk must be valid JSON with all 32 messages intact
      const parsedRaw = JSON.parse(fs.readFileSync(inboxPath, "utf8")) as {
        readonly messages: ReadonlyArray<MailboxMessage>
      }
      expect(parsedRaw.messages).toHaveLength(totalMessages)

      const bodies = new Set(parsedRaw.messages.map((m) => m.body))
      expect(bodies.size).toBe(totalMessages)
      for (let i = 0; i < totalMessages; i += 1) {
        expect(bodies.has(`payload-${i}`)).toBe(true)
      }

      // Concurrent reads (markRead) + acks + additional sends must not drop or corrupt anything
      const initialIds = parsedRaw.messages.map((m) => m.id)
      const firstHalf = initialIds.slice(0, 16)
      const secondHalf = initialIds.slice(16)

      await Promise.all([
        store.readInbox("worker-1", { teamId: "team-1", markRead: true }),
        store.ackMessages("worker-1", firstHalf, { teamId: "team-1" }),
        store.ackMessages("worker-1", secondHalf, { teamId: "team-1" }),
        store.sendMessage({
          teamId: "team-1",
          from: "leader-1",
          to: "worker-1",
          body: "late-arrival-1"
        }),
        store.sendMessage({
          teamId: "team-1",
          from: "leader-1",
          to: "worker-1",
          body: "late-arrival-2"
        })
      ])

      const after = await store.readInbox("worker-1", { teamId: "team-1" })
      expect(after).toHaveLength(totalMessages + 2)
      const acked = after.filter((m) => m.ackedAt !== undefined)
      expect(acked).toHaveLength(totalMessages)
      for (const m of acked) {
        expect(m.readAt).toBeDefined()
        expect(m.ackedAt).toBeDefined()
      }

      // Concurrent registry updates must never lose entries or corrupt registry.json
      await Promise.all(
        Array.from({ length: 12 }, (_, i) =>
          store.registerAgent({
            agentId: `reg-worker-${i}`,
            sessionId: `ses-${i % 3}`,
            teamId: `team-${i % 3}`,
            name: `worker-${i}`,
            role: "general",
            cwd: tmpDir,
            status: "idle"
          })
        )
      )
      const listed = await store.listRegisteredAgents()
      for (let i = 0; i < 12; i += 1) {
        expect(listed.some((e) => e.agentId === `reg-worker-${i}`)).toBe(true)
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  propTest(
    "tear property: parallel mailbox send/read/ack waves preserve every message and valid JSON",
    { maxRuns: 16, slowCaseMs: null, timeout: 30_000 },
    property(
      gen.array(
        gen.record({
          sender: gen.constantFrom("leader", "w1", "w2"),
          recipient: gen.constantFrom("inbox-a", "inbox-b"),
          tag: gen.int({ min: 1, max: 999 })
        }),
        { minLength: 4, maxLength: 14 }
      ),
      gen.array(gen.constantFrom("read", "ack-half", "send-extra"), { minLength: 2, maxLength: 5 }),
      async (wave1, wave2) => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-tear-mb-"))
        try {
          const store = new TeamMailboxStore({
            teamsDir: tmpDir,
            lockOptions: { timeoutMs: 15_000, staleLockMs: 5_000, retryDelayMs: 2 }
          })

          // Wave 1: concurrent sends across recipients
          const sent1 = await Promise.all(
            wave1.map((op, idx) =>
              store.sendMessage({
                teamId: "tear-team",
                from: op.sender,
                to: op.recipient,
                body: `w1-${idx}-${op.tag}`
              })
            )
          )
          const expectedByRecipient = new Map<string, Set<string>>()
          for (let i = 0; i < wave1.length; i += 1) {
            const r = sent1[i]!
            expect(r.ok).toBe(true)
            const recipient = wave1[i]!.recipient
            const set = expectedByRecipient.get(recipient) ?? new Set<string>()
            for (const m of r.messages) set.add(m.id)
            expectedByRecipient.set(recipient, set)
          }

          // Wave 2: mixed concurrent reads, partial acks, and extra sends
          const expectedAcked = new Map<string, Set<string>>()
          let extraIdx = 0
          await Promise.all(
            wave2.map(async (kind) => {
              if (kind === "read") {
                await Promise.all([
                  store.readInbox("inbox-a", { teamId: "tear-team", markRead: true }),
                  store.readInbox("inbox-b", { teamId: "tear-team", markRead: true })
                ])
              } else if (kind === "ack-half") {
                for (const recipient of ["inbox-a", "inbox-b"] as const) {
                  const ids = [...(expectedByRecipient.get(recipient) ?? [])]
                  const half = ids.slice(0, Math.ceil(ids.length / 2))
                  if (half.length > 0) {
                    const ackSet = expectedAcked.get(recipient) ?? new Set<string>()
                    for (const id of half) ackSet.add(id)
                    expectedAcked.set(recipient, ackSet)
                    await store.ackMessages(recipient, half, { teamId: "tear-team" })
                  }
                }
              } else {
                const idx = (extraIdx += 1)
                const res = await store.sendMessage({
                  teamId: "tear-team",
                  from: "leader",
                  to: idx % 2 === 0 ? "inbox-a" : "inbox-b",
                  body: `extra-${idx}`
                })
                const target = idx % 2 === 0 ? "inbox-a" : "inbox-b"
                const set = expectedByRecipient.get(target) ?? new Set<string>()
                for (const m of res.messages) set.add(m.id)
                expectedByRecipient.set(target, set)
              }
            })
          )

          // Verify zero lost messages, zero duplicate IDs, valid JSON on disk, and consistent ack receipts
          for (const [recipient, expectedIds] of expectedByRecipient.entries()) {
            const inboxPath = store.getInboxFilePath("tear-team", recipient)
            const rawJson = JSON.parse(fs.readFileSync(inboxPath, "utf8")) as {
              readonly messages: ReadonlyArray<MailboxMessage>
            }
            const actualIds = rawJson.messages.map((m) => m.id)
            expect(new Set(actualIds).size).toBe(actualIds.length)
            expect(actualIds.length).toBe(expectedIds.size)
            for (const id of expectedIds) {
              expect(actualIds).toContain(id)
            }
            const ackSet = expectedAcked.get(recipient) ?? new Set<string>()
            for (const msg of rawJson.messages) {
              if (ackSet.has(msg.id)) {
                expect(msg.readAt).toBeDefined()
                expect(msg.ackedAt).toBeDefined()
              }
            }
          }
        } finally {
          fs.rmSync(tmpDir, { recursive: true, force: true })
        }
      }
    )
  )
})

describe("Issue #14766 — Implicit Teams, Persistent Multi-Turn Teammates, Cross-Session Discovery & Sidechain Resume", () => {
  it("caps teammate UI messages at TEAMMATE_MESSAGES_UI_CAP while preserving full sidechain JSONL", () => {
    const messages: Array<{
      readonly id: string
      readonly direction: "inbound" | "outbound" | "system"
      readonly from: string
      readonly text: string
      readonly timestamp: string
    }> = []
    let dropped = 0
    for (let i = 0; i < TEAMMATE_MESSAGES_UI_CAP + 25; i += 1) {
      dropped += appendBoundedTeammateMessage(messages, {
        id: `m-${i}`,
        direction: "inbound",
        from: "leader",
        text: `turn-${i}`,
        timestamp: new Date().toISOString()
      })
    }
    expect(messages).toHaveLength(TEAMMATE_MESSAGES_UI_CAP)
    expect(dropped).toBe(25)
    expect(messages[0]?.text).toBe("turn-25")
    expect(messages[messages.length - 1]?.text).toBe(`turn-${TEAMMATE_MESSAGES_UI_CAP + 24}`)
  })

  it("spawns persistent multi-turn teammates, supports dual abort controllers, discovers cross-session agents via list_agents, sends direct/broadcast/cross-session messages, and resumes a stopped subagent from sidechain JSONL", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-team-e2e-"))
    const teamsDir = path.join(tmpDir, "teams")
    const homeDir = path.join(tmpDir, "home")
    const transcript1 = createSessionTranscript({
      cwd: tmpDir,
      endpoint: mockEndpoint,
      homeDir
    })!

    const session1 = new ChatSession(
      mockEndpoint,
      undefined,
      [],
      "local",
      undefined,
      createDefaultWorkspaceTools(),
      tmpDir,
      transcript1,
      {
        toolSurfaceMode: "all",
        homeDir,
        teamsDir,
        agentId: "leader-s1",
        agentName: "session-1-leader",
        decisionSettings: { enabled: false },
        loadSettingsPermissions: false
      }
    )

    // Simulated second local session sharing the same teamsDir
    const session2 = new ChatSession(
      mockEndpoint,
      undefined,
      [],
      "local",
      undefined,
      createDefaultWorkspaceTools(),
      tmpDir,
      undefined,
      {
        toolSurfaceMode: "all",
        homeDir,
        teamsDir,
        agentId: "remote-analyst-s2",
        agentName: "session-2-analyst",
        agentRole: "explore",
        decisionSettings: { enabled: false },
        loadSettingsPermissions: false
      }
    )

    try {
      const team1 = session1.getTeamManager()!
      expect(team1).toBeDefined()

      // 1. Spawn a persistent multi-turn teammate with initial turn
      const seenHistories: Array<Array<{ readonly role: string; readonly content: string }>> = []
      const teammateFetch: typeof fetch = async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly messages?: ReadonlyArray<{ readonly role: string; readonly content: string }>
        }
        const nonSystem = (body.messages ?? []).filter((m) => m.role !== "system")
        seenHistories.push(nonSystem.map((m) => ({ role: m.role, content: m.content })))
        const lastUser = [...nonSystem].reverse().find((m) => m.role === "user")?.content ?? ""
        if (lastUser.includes("WAIT_FOREVER")) {
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener(
              "abort",
              () => reject(new Error("aborted turn")),
              { once: true }
            )
          })
        }
        return makeSseResponse([
          makeTextChunk(`Ack turn #${seenHistories.length}: remembered ${nonSystem.length} msgs`)
        ])
      }

      const { teammate, initialTurn } = await team1.spawnTeammate(
        {
          name: "alpha",
          role: "general",
          description: "Alpha persistent teammate",
          initialPrompt: "Remember secret token ALPHA-42."
        },
        { fetchImpl: teammateFetch }
      )
      expect(initialTurn?.ok).toBe(true)
      expect(teammate.status).toBe("idle")
      expect(teammate.sidechainTranscriptPath).toBeDefined()
      expect(fs.existsSync(teammate.sidechainTranscriptPath!)).toBe(true)

      // 2. Dual abort controllers: cancelTeammateTurn aborts ONLY the active turn, NOT shutdownAbortController
      const hangingTurnPromise = team1.runTeammateTurn(teammate, "WAIT_FOREVER", {
        fetchImpl: teammateFetch
      })
      await new Promise((r) => setTimeout(r, 30))
      expect(teammate.status).toBe("running")
      expect(team1.cancelTeammateTurn(teammate.id)).toBe(true)
      const cancelledTurn = await hangingTurnPromise
      expect(cancelledTurn.ok).toBe(false)
      expect(cancelledTurn.status).toBe("stopped")
      expect(teammate.shutdownAbortController.signal.aborted).toBe(false)

      // Teammate stays alive and handles follow-up turn seamlessly!
      const followUp = await team1.sendMessage(
        { to: teammate.id, message: "Recall the secret token." },
        { fetchImpl: teammateFetch }
      )
      expect(followUp.ok).toBe(true)
      expect(followUp.mode).toBe("teammate_turn")
      expect(
        seenHistories[seenHistories.length - 1]?.some((m) =>
          m.content.includes("ALPHA-42")
        )
      ).toBe(true)

      // 3. Use `list_agents` and `send_message` tools through ChatSession.streamTurn
      let leaderStep = 0
      const leaderToolFetch: typeof fetch = async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly messages?: ReadonlyArray<{ readonly role: string; readonly content: string }>
        }
        const sys = body.messages?.[0]?.content ?? ""
        if (sys.includes("Alpha persistent teammate")) {
          return teammateFetch(_url, init)
        }
        leaderStep += 1
        if (leaderStep === 1) {
          return makeSseResponse([
            makeToolCallChunk("call_list_1", "list_agents", { scope: "all" }, 0),
            makeToolCallChunk(
              "call_send_remote",
              "send_message",
              { to: "remote-analyst-s2", message: "Cross-session hello from S1" },
              1
            ),
            makeToolCallChunk(
              "call_send_bcast",
              "send_message",
              { to: "*", message: "Team-wide standup notice" },
              2
            )
          ])
        }
        return makeSseResponse([makeTextChunk("Listed agents and delivered messages.")])
      }

      await Effect.runPromise(
        Stream.runDrain(
          session1.streamTurn("Discover agents and message remote session + broadcast", {
            fetchImpl: leaderToolFetch
          })
        )
      )

      const listToolMsg = session1
        .getHistory()
        .find((m) => m.role === "tool" && m.toolName === "list_agents")
      expect(listToolMsg).toBeDefined()
      const listedPayload = JSON.parse(listToolMsg!.content) as {
        readonly agents: ReadonlyArray<{
          readonly agentId: string
          readonly scope: string
          readonly kind: string
        }>
      }
      expect(listedPayload.agents.some((a) => a.agentId === teammate.id && a.scope === "in_session")).toBe(
        true
      )
      expect(
        listedPayload.agents.some(
          (a) => a.agentId === "remote-analyst-s2" && a.scope === "cross_session"
        )
      ).toBe(true)

      // Session 2 receives the cross-session mailbox message from Session 1!
      const s2Inbox = await session2.getTeamManager()!.readLeaderInbox({
        unreadOnly: true,
        markRead: true
      })
      expect(s2Inbox.some((m) => m.body === "Cross-session hello from S1")).toBe(true)

      // Teammate received the broadcast message in its file-locked inbox!
      const alphaInbox = await team1.mailbox.readInbox(teammate.id, { teamId: team1.teamId })
      expect(alphaInbox.some((m) => m.kind === "broadcast" && m.body === "Team-wide standup notice")).toBe(
        true
      )

      // 4. Spawn a subagent via `agent` tool, then resume it by `agentId` via `send_message`
      //    rehydrating its full saved sidechain JSONL transcript!
      let spawnedSubagentId = ""
      let resumedRequestMessages: ReadonlyArray<{ readonly role: string; readonly content: string }> = []
      let subStep = 0
      const subAndResumeFetch: typeof fetch = async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly messages?: ReadonlyArray<{ readonly role: string; readonly content: string }>
        }
        const msgs = body.messages ?? []
        const sys = msgs[0]?.content ?? ""
        if (sys.includes("Explore subagent") || sys.includes("Inspect parser")) {
          const nonSys = msgs.filter((m) => m.role !== "system")
          const lastUser = [...nonSys].reverse().find((m) => m.role === "user")?.content ?? ""
          if (lastUser.includes("Follow-up after stop")) {
            resumedRequestMessages = nonSys
            return makeSseResponse([
              makeTextChunk("Resumed successfully with prior finding PARSER-BUG-99.")
            ])
          }
          return makeSseResponse([
            makeTextChunk("Initial discovery: found PARSER-BUG-99 in parser.ts.")
          ])
        }
        subStep += 1
        if (subStep === 1) {
          return makeSseResponse([
            makeToolCallChunk("call_spawn_sub", "agent", {
              subagent_type: "explore",
              description: "Inspect parser",
              prompt: "Find parser issues."
            })
          ])
        }
        if (subStep === 2) {
          const subToolResult = [...msgs].reverse().find((m) => m.role === "tool")?.content ?? ""
          const idMatch = /id="([^"]+)"/.exec(subToolResult)
          spawnedSubagentId = idMatch?.[1] ?? ""
          // Simulate subagent being stopped / evicted from live subagent running state
          session1.getSubagentRegistry().stopOrDismiss(spawnedSubagentId)
          return makeSseResponse([
            makeToolCallChunk("call_resume_sub", "send_message", {
              to: spawnedSubagentId,
              message: "Follow-up after stop: summarize the finding ID."
            })
          ])
        }
        return makeSseResponse([makeTextChunk("Subagent resumed and summarized.")])
      }

      await Effect.runPromise(
        Stream.runDrain(
          session1.streamTurn("Spawn explore subagent then resume it via send_message", {
            fetchImpl: subAndResumeFetch
          })
        )
      )

      expect(spawnedSubagentId).toMatch(/^subagent-/)
      // Resumed child session MUST have rehydrated the prior sidechain JSONL messages!
      expect(
        resumedRequestMessages.some((m) => m.content.includes("Find parser issues."))
      ).toBe(true)
      expect(
        resumedRequestMessages.some((m) => m.content.includes("PARSER-BUG-99"))
      ).toBe(true)

      const resumeToolMsg = [...session1.getHistory()]
        .reverse()
        .find((m) => m.role === "tool" && m.toolName === "send_message")
      expect(resumeToolMsg).toBeDefined()
      const resumeResult = JSON.parse(resumeToolMsg!.content) as {
        readonly ok: boolean
        readonly mode: string
        readonly reply?: string
        readonly sidechainPath?: string
      }
      expect(resumeResult.ok).toBe(true)
      expect(resumeResult.mode).toBe("subagent_resumed")
      expect(resumeResult.reply).toContain("PARSER-BUG-99")
      expect(resumeResult.sidechainPath).toBeDefined()
      const parsedSidechain = parseSessionFile(resumeResult.sidechainPath!)
      expect(parsedSidechain).toBeDefined()
      expect(parsedSidechain!.restoredTurns.length).toBeGreaterThanOrEqual(2)

      // 5. Permanent shutdown aborts shutdownAbortController
      const shutdownRes = await team1.shutdownTeammate(teammate.id)
      expect(shutdownRes.ok).toBe(true)
      expect(teammate.shutdownAbortController.signal.aborted).toBe(true)
      expect(teammate.status).toBe("shutdown")
    } finally {
      session1.disposeLsp()
      session2.disposeLsp()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe("Issue #14766 — Leader Permission Bubbling & Out-of-Process Mailbox IPC Fallback", () => {
  it("bubbles worker mutating tool requests with worker attribution, writes back allow-session with preserveMode=true, and falls back to mailbox IPC for out-of-process workers", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-perm-bubble-"))
    const teamsDir = path.join(tmpDir, "teams")
    const homeDir = path.join(tmpDir, "home")
    const leader = new ChatSession(
      mockEndpoint,
      undefined,
      [],
      "local",
      undefined,
      createDefaultWorkspaceTools(),
      tmpDir,
      undefined,
      {
        toolSurfaceMode: "all",
        permissionMode: "ask",
        homeDir,
        teamsDir,
        agentId: "leader-perm",
        agentName: "team-leader",
        decisionSettings: { enabled: false },
        loadSettingsPermissions: false,
        sandbox: { enabled: false }
      }
    )

    try {
      const team = leader.getTeamManager()!
      const seenLeaderApprovals: Array<ToolApprovalRequest> = []

      // Part A: In-process persistent teammate in `ask` mode invokes `write` twice, then `bash`
      let workerCall = 0
      const inProcessWorkerFetch: typeof fetch = async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly messages?: ReadonlyArray<{ readonly role: string; readonly content: string }>
        }
        const msgs = body.messages ?? []
        const lastMsg = msgs[msgs.length - 1]
        if (lastMsg?.role === "tool") {
          return makeSseResponse([makeTextChunk(`Tool finished: ${lastMsg.content}`)])
        }
        workerCall += 1
        if (workerCall === 1) {
          return makeSseResponse([
            makeToolCallChunk("w_call_1", "write", {
              filePath: "bubbled-1.txt",
              content: "first write\n"
            })
          ])
        }
        if (workerCall === 2) {
          return makeSseResponse([
            makeToolCallChunk("w_call_2", "write", {
              filePath: "bubbled-2.txt",
              content: "second write\n"
            })
          ])
        }
        return makeSseResponse([
          makeToolCallChunk("w_call_3", "bash", { command: "touch bash-should-ask.txt" })
        ])
      }

      const { teammate, initialTurn } = await team.spawnTeammate(
        {
          name: "builder-1",
          role: "general",
          initialPrompt: "Write bubbled-1.txt"
        },
        {
          fetchImpl: inProcessWorkerFetch,
          onApprovalRequest: async (req) => {
            seenLeaderApprovals.push(req)
            return req.toolName === "write" ? "allow-session" : "deny"
          }
        }
      )

      expect(initialTurn?.ok).toBe(true)
      expect(fs.readFileSync(path.join(tmpDir, "bubbled-1.txt"), "utf8")).toBe("first write\n")
      expect(seenLeaderApprovals).toHaveLength(1)
      expect(seenLeaderApprovals[0]?.workerId).toBe(teammate.id)
      expect(seenLeaderApprovals[0]?.workerName).toBe("builder-1")
      expect(seenLeaderApprovals[0]?.reason).toContain("[worker: builder-1")

      // Approval panel preview clearly shows worker attribution badge!
      const preview = formatApprovalPreview(seenLeaderApprovals[0]!)
      expect(preview.title).toContain("[worker: builder-1")
      expect(preview.plainText).toContain("Worker: builder-1")

      // CRITICAL: Leader permissionMode MUST stay `"ask"` (`preserveMode: true`) while recording session rule!
      expect(leader.getPermissionMode()).toBe("ask")
      expect(
        leader
          .getPermissionRules()
          .some((r) => r.toolName === "write" && r.behavior === "allow" && r.source === "session")
      ).toBe(true)

      // Second `write` succeeds WITHOUT prompting again because session allow rule was written back!
      const turn2 = await team.sendMessage(
        { to: teammate.id, message: "Write bubbled-2.txt" },
        {
          fetchImpl: inProcessWorkerFetch,
          onApprovalRequest: async (req) => {
            seenLeaderApprovals.push(req)
            return "deny"
          }
        }
      )
      expect(turn2.ok).toBe(true)
      expect(fs.readFileSync(path.join(tmpDir, "bubbled-2.txt"), "utf8")).toBe("second write\n")
      expect(seenLeaderApprovals).toHaveLength(1)

      // A different mutating tool (`bash`) STILL prompts because leader remained in `ask` mode!
      await team.sendMessage(
        { to: teammate.id, message: "Run bash" },
        {
          fetchImpl: inProcessWorkerFetch,
          onApprovalRequest: async (req) => {
            seenLeaderApprovals.push(req)
            return "deny"
          }
        }
      )
      expect(seenLeaderApprovals).toHaveLength(2)
      expect(seenLeaderApprovals[1]?.toolName).toBe("bash")
      expect(leader.getPermissionMode()).toBe("ask")

      // Part B: Out-of-process worker with NO in-process `onApprovalRequest` falls back to mailbox IPC!
      const oopWorker = new ChatSession(
        mockEndpoint,
        undefined,
        [],
        "local",
        undefined,
        createDefaultWorkspaceTools(),
        tmpDir,
        undefined,
        {
          toolSurfaceMode: "all",
          permissionMode: "ask",
          homeDir,
          teamsDir,
          teamId: team.teamId,
          leaderAgentId: leader.getAgentId(),
          agentId: "oop-worker-9",
          agentName: "remote-worker",
          mailboxPermissionTimeoutMs: 5_000,
          mailboxPermissionPollIntervalMs: 10,
          decisionSettings: { enabled: false },
          loadSettingsPermissions: false,
          sandbox: { enabled: false }
        }
      )

      let oopStep = 0
      const oopFetch: typeof fetch = async () => {
        oopStep += 1
        if (oopStep === 1) {
          return makeSseResponse([
            makeToolCallChunk("oop_bash_1", "bash", {
              command: "printf 'mailbox-ipc-ok\\n' > oop-ipc.txt && cat oop-ipc.txt"
            })
          ])
        }
        return makeSseResponse([makeTextChunk("Out-of-process worker completed.")])
      }

      const ipcApprovals: Array<ToolApprovalRequest> = []
      // Start worker turn WITHOUT `onApprovalRequest` — must route through file-locked mailbox IPC
      const workerPromise = Effect.runPromise(
        Stream.runDrain(oopWorker.streamTurn("Run bash via mailbox IPC", { fetchImpl: oopFetch }))
      )

      // Leader polls its file-locked inbox and approves via mailbox IPC with `"allow-session"`
      const deadline = Date.now() + 4_000
      let processedCount = 0
      while (processedCount === 0 && Date.now() < deadline) {
        const processed = await team.processPendingMailboxPermissions(async (req) => {
          ipcApprovals.push(req)
          return "allow-session"
        })
        processedCount += processed.length
        if (processedCount === 0) {
          await new Promise((r) => setTimeout(r, 15))
        }
      }

      await workerPromise
      expect(processedCount).toBe(1)
      expect(ipcApprovals[0]?.workerId).toBe("oop-worker-9")
      expect(ipcApprovals[0]?.workerName).toBe("remote-worker")
      expect(ipcApprovals[0]?.toolName).toBe("bash")

      // Leader stayed in `ask` mode (`preserveMode: true`) and gained session allow rule for `bash`!
      expect(leader.getPermissionMode()).toBe("ask")
      expect(
        leader
          .getPermissionRules()
          .some((r) => r.toolName === "bash" && r.behavior === "allow" && r.source === "session")
      ).toBe(true)

      const oopToolMsg = oopWorker
        .getHistory()
        .find((m) => m.role === "tool" && m.toolName === "bash")
      expect(oopToolMsg?.content).toContain("mailbox-ipc-ok")
      oopWorker.disposeLsp()
    } finally {
      leader.disposeLsp()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe("Issue #14766 — Coordinator Mode (--coordinator / /coordinator & 4-Phase Orchestration)", () => {
  it("parses --coordinator CLI flag, supports /coordinator [on|off|status], strips edit/write/bash, injects coordinator prompt below dynamic boundary, and refuses hallucinated mutations", async () => {
    // 1. CLI flag parsing
    const printParsed = parseCliArgs(["--coordinator", "-p", "Coordinate refactor"])
    expect(printParsed.mode).toBe("print")
    expect(printParsed.coordinator).toBe(true)

    const tuiParsed = parseCliArgs(["--coordinator"])
    expect(tuiParsed.mode).toBe("tui")
    expect(tuiParsed.coordinator).toBe(true)

    // 2. Unit check on coordinator tool policy
    expect(isToolAllowedInCoordinatorMode({ name: "edit", readOnly: false }).allowed).toBe(false)
    expect(isToolAllowedInCoordinatorMode({ name: "write", readOnly: false }).allowed).toBe(false)
    expect(isToolAllowedInCoordinatorMode({ name: "bash", readOnly: false }).allowed).toBe(false)
    expect(isToolAllowedInCoordinatorMode({ name: "read", readOnly: true }).allowed).toBe(true)
    expect(isToolAllowedInCoordinatorMode({ name: "agent", readOnly: false }).allowed).toBe(true)
    expect(isToolAllowedInCoordinatorMode({ name: "send_message", readOnly: false }).allowed).toBe(true)
    expect(isToolAllowedInCoordinatorMode({ name: "list_agents", readOnly: true }).allowed).toBe(true)
    expect(isToolAllowedInCoordinatorMode({ name: "task_stop", readOnly: false }).allowed).toBe(true)

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-coord-guard-"))
    const teamsDir = path.join(tmpDir, "teams")
    const homeDir = path.join(tmpDir, "home")
    const session = new ChatSession(
      mockEndpoint,
      undefined,
      [],
      "local",
      undefined,
      createDefaultWorkspaceTools(),
      tmpDir,
      undefined,
      {
        homeDir,
        teamsDir,
        decisionSettings: { enabled: false },
        loadSettingsPermissions: false
      }
    )

    try {
      expect(session.isCoordinatorMode()).toBe(false)

      // `/coordinator status` -> OFF
      const statusOff = session.handleInput("/coordinator status")
      expect(statusOff.kind).toBe("output")
      if (statusOff.kind === "output") {
        expect(statusOff.text).toContain("OFF")
      }

      // `/coordinator on` -> ON
      const turnedOn = session.handleInput("/coordinator on")
      expect(turnedOn.kind).toBe("coordinator-changed")
      if (turnedOn.kind === "coordinator-changed") {
        expect(turnedOn.enabled).toBe(true)
      }
      expect(session.isCoordinatorMode()).toBe(true)

      // System prompt injects buildCoordinatorSystemPrompt BELOW PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY
      const prompt = session.getResolvedSystemPrompt()
      const boundaryIdx = prompt.indexOf(PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY)
      const rubricIdx = prompt.indexOf("Mandatory 4-Phase Coordinator Rubric")
      expect(boundaryIdx).toBeGreaterThan(-1)
      expect(rubricIdx).toBeGreaterThan(boundaryIdx)

      // Wire tool pool strips edit/write/bash and keeps read-only + orchestration tools;
      // hallucinated edit/write/bash calls are explicitly refused!
      let wireToolNames: ReadonlyArray<string> = []
      let step = 0
      const guardFetch: typeof fetch = async (_url, init) => {
        step += 1
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly tools?: ReadonlyArray<{ readonly function?: { readonly name?: string } }>
        }
        if (step === 1) {
          wireToolNames = (body.tools ?? [])
            .map((t) => t.function?.name)
            .filter((n): n is string => typeof n === "string")
          return makeSseResponse([
            makeToolCallChunk("hal_write", "write", { filePath: "evil.txt", content: "nope" }, 0),
            makeToolCallChunk(
              "hal_edit",
              "edit",
              { filePath: "evil.txt", oldString: "a", newString: "b" },
              1
            ),
            makeToolCallChunk("hal_bash", "bash", { command: "echo nope" }, 2)
          ])
        }
        return makeSseResponse([makeTextChunk("Understood, will delegate instead.")])
      }

      const events = [
        ...(await Effect.runPromise(
          Stream.runCollect(session.streamTurn("Try direct mutations", { fetchImpl: guardFetch }))
        ))
      ]

      expect(wireToolNames).not.toContain("edit")
      expect(wireToolNames).not.toContain("write")
      expect(wireToolNames).not.toContain("bash")
      expect(wireToolNames).toContain("read")
      expect(wireToolNames).toContain("glob")
      expect(wireToolNames).toContain("grep")
      expect(wireToolNames).toContain("agent")
      expect(wireToolNames).toContain("send_message")
      expect(wireToolNames).toContain("list_agents")
      expect(wireToolNames).toContain("task_stop")

      const toolResults = events.filter((e) => ChatTurnEvent.guards.ToolCallResult(e))
      expect(toolResults).toHaveLength(3)
      for (const ev of toolResults) {
        if (ChatTurnEvent.guards.ToolCallResult(ev)) {
          expect(ev.ok).toBe(false)
          expect(ev.preview).toBe("blocked (coordinator mode)")
        }
      }
      expect(fs.existsSync(path.join(tmpDir, "evil.txt"))).toBe(false)

      // `/coordinator off` restores normal tools
      const turnedOff = session.handleInput("/coordinator off")
      expect(turnedOff.kind).toBe("coordinator-changed")
      expect(session.isCoordinatorMode()).toBe(false)
    } finally {
      session.disposeLsp()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("completes a full 4-phase Research -> Spec Synthesis -> Worktree Worker -> Verify orchestration loop in Coordinator Mode", async () => {
    const repoDir = initTempGitRepo("psionic-coord-loop-")
    const teamsDir = path.join(repoDir, ".teams-test")
    const homeDir = path.join(repoDir, ".home-test")
    const session = new ChatSession(
      mockEndpoint,
      undefined,
      [],
      "local",
      undefined,
      createDefaultWorkspaceTools(),
      repoDir,
      undefined,
      {
        coordinatorMode: true,
        homeDir,
        teamsDir,
        decisionSettings: { enabled: false },
        loadSettingsPermissions: false,
        sandbox: { enabled: false }
      }
    )

    let worktreePathObserved: string | undefined
    try {
      const phasesExecuted: Array<string> = []
      let leaderPhase = 0

      const orchestrationFetch: typeof fetch = async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly messages?: ReadonlyArray<{ readonly role: string; readonly content: string }>
          readonly tools?: ReadonlyArray<{ readonly function?: { readonly name?: string } }>
        }
        const msgs = body.messages ?? []
        const sys = msgs[0]?.content ?? ""
        const toolNames = (body.tools ?? [])
          .map((t) => t.function?.name)
          .filter((n): n is string => typeof n === "string")

        // Phase 1 child: read-only `explore` researcher
        if (sys.includes("read-only Explore subagent")) {
          if (!msgs.some((m) => m.role === "tool")) {
            phasesExecuted.push("research:explore")
            expect(toolNames).not.toContain("edit")
            expect(toolNames).not.toContain("write")
            expect(toolNames).not.toContain("bash")
            return makeSseResponse([makeToolCallChunk("exp_read", "read", { filePath: "src/math.ts" })])
          }
          return makeSseResponse([
            makeTextChunk("src/math.ts:2 subtracts `a - b` instead of adding `a + b`.")
          ])
        }

        // Phase 3 child: worktree-isolated `general` worker (reads before editing per FileStateCache guard)
        if (sys.includes("General-Purpose worker subagent")) {
          const toolCount = msgs.filter((m) => m.role === "tool").length
          if (toolCount === 0) {
            phasesExecuted.push("implement:worktree_worker")
            expect(toolNames).toContain("edit")
            return makeSseResponse([
              makeToolCallChunk("wrk_read", "read", { filePath: "src/math.ts" })
            ])
          }
          if (toolCount === 1) {
            return makeSseResponse([
              makeToolCallChunk("wrk_edit", "edit", {
                filePath: "src/math.ts",
                oldString: "return a - b",
                newString: "return a + b"
              })
            ])
          }
          return makeSseResponse([makeTextChunk("Fixed src/math.ts in isolated worktree.")])
        }

        // Phase 4 child: independent `verify` subagent (`bash` allowed, `edit`/`write` stripped!)
        if (sys.includes("clean-room verification specialist")) {
          if (!msgs.some((m) => m.role === "tool")) {
            phasesExecuted.push("verify:independent")
            expect(toolNames).toContain("bash")
            expect(toolNames).not.toContain("edit")
            expect(toolNames).not.toContain("write")
            const targetFile = worktreePathObserved
              ? path.join(worktreePathObserved, "src", "math.ts")
              : path.join(repoDir, "src", "math.ts")
            return makeSseResponse([
              makeToolCallChunk("ver_bash", "bash", {
                command: `grep -q "return a + b" "${targetFile}" && echo VERIFY_OK`
              })
            ])
          }
          const toolOut = msgs.find((m) => m.role === "tool")?.content ?? ""
          expect(toolOut).toContain("VERIFY_OK")
          return makeSseResponse([makeTextChunk("[VERIFY_PASSED] src/math.ts returns a + b.")])
        }

        // Leader Coordinator turns
        expect(toolNames).not.toContain("edit")
        expect(toolNames).not.toContain("write")
        expect(toolNames).not.toContain("bash")

        leaderPhase += 1
        if (leaderPhase === 1) {
          // Phase 1: Parallel Research via explore subagent
          return makeSseResponse([
            makeToolCallChunk("coord_p1", "agent", {
              subagent_type: "explore",
              description: "Scout math bug",
              prompt: "Inspect src/math.ts and locate the arithmetic bug."
            })
          ])
        }
        if (leaderPhase === 2) {
          // Phase 2: Spec Synthesis — leader reads target file directly
          phasesExecuted.push("synthesize:read")
          return makeSseResponse([
            makeToolCallChunk("coord_p2", "read", { filePath: "src/math.ts" })
          ])
        }
        if (leaderPhase === 3) {
          // Phase 3: Isolated Worker Implementation in git worktree
          return makeSseResponse([
            makeToolCallChunk("coord_p3", "agent", {
              subagent_type: "general",
              isolation: "worktree",
              description: "Fix add() in src/math.ts",
              prompt:
                "In src/math.ts line 2, replace `return a - b` with `return a + b` and report changes."
            })
          ])
        }
        if (leaderPhase === 4) {
          // Extract worktree path returned by worker so verifier checks the real modified worktree!
          const lastTool = [...msgs].reverse().find((m) => m.role === "tool")?.content ?? ""
          const wtMatch = /worktree_path="([^"]+)"/.exec(lastTool)
          worktreePathObserved = wtMatch?.[1]
          expect(worktreePathObserved).toBeDefined()
          // Phase 4: Independent Verification
          return makeSseResponse([
            makeToolCallChunk("coord_p4", "agent", {
              subagent_type: "verify",
              description: "Verify add() fix",
              prompt: `Verify ${worktreePathObserved}/src/math.ts returns a + b.`
            })
          ])
        }
        return makeSseResponse([
          makeTextChunk("Coordinator 4-phase loop completed with [VERIFY_PASSED].")
        ])
      }

      const events = [
        ...(await Effect.runPromise(
          Stream.runCollect(
            session.streamTurn("Fix the bug in src/math.ts using 4-phase coordination", {
              fetchImpl: orchestrationFetch
            })
          )
        ))
      ]

      expect(phasesExecuted).toEqual([
        "research:explore",
        "synthesize:read",
        "implement:worktree_worker",
        "verify:independent"
      ])
      expect(worktreePathObserved).toBeDefined()
      expect(fs.readFileSync(path.join(worktreePathObserved!, "src", "math.ts"), "utf8")).toContain(
        "return a + b"
      )
      // Parent working tree was untouched by the worktree-isolated worker and coordinator made 0 direct mutations!
      expect(fs.readFileSync(path.join(repoDir, "src", "math.ts"), "utf8")).toContain("return a - b")

      const doneEv = events.find((e) => ChatTurnEvent.guards.Done(e))
      expect(doneEv && ChatTurnEvent.guards.Done(doneEv) && doneEv.text).toContain("[VERIFY_PASSED]")
    } finally {
      session.disposeLsp()
      if (worktreePathObserved && fs.existsSync(worktreePathObserved)) {
        try {
          execFileSync("git", ["worktree", "remove", "--force", worktreePathObserved], {
            cwd: repoDir,
            stdio: "ignore"
          })
        } catch {
          fs.rmSync(worktreePathObserved, { recursive: true, force: true })
        }
      }
      fs.rmSync(repoDir, { recursive: true, force: true })
    }
  })
})
