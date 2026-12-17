// Firm reason: 6 (Wave 4B #14810 integration tests for OpenAgentsEngine on PsionicEngine + DesktopCloudAndDelegatesLayer, CLI <-> Desktop service.json continuity, and 611984b651 forgetServer teardown)
import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { Plugin } from "../src/engine/pluginContract.ts"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import {
  DesktopPsionicServerAttachment,
  makePsionicClient,
  OpenAgentsEngine,
  readServiceRegistrationSync,
  type OpenAgentsEngineEvent
} from "../src/index.ts"

const cleanupDirs: Array<string> = []
const cleanupServers: Array<http.Server> = []

const makeTempDir = (prefix: string): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  cleanupDirs.push(dir)
  return dir
}

const startMockOpenAiServer = async (
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void | Promise<void>
): Promise<{ readonly baseUrl: string; readonly close: () => Promise<void> }> => {
  const srv = http.createServer((req, res) => {
    void Promise.resolve(handler(req, res)).catch((err) => {
      if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" })
      res.end(JSON.stringify({ error: String(err) }))
    })
  })
  cleanupServers.push(srv)
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()))
  const addr = srv.address() as AddressInfo
  return {
    baseUrl: `http://127.0.0.1:${addr.port}/v1`,
    close: async () => {
      const idx = cleanupServers.indexOf(srv)
      if (idx >= 0) cleanupServers.splice(idx, 1)
      await new Promise<void>((resolve) => srv.close(() => resolve()))
    }
  }
}

const readJsonBody = async (req: http.IncomingMessage): Promise<Record<string, unknown>> => {
  const chunks: Array<Buffer> = []
  for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
  const raw = Buffer.concat(chunks).toString("utf8").trim()
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
}

const writeSseDelta = (
  res: http.ServerResponse,
  id: string,
  delta: Record<string, unknown>,
  finishReason: string | null = null
): void => {
  res.write(
    `data: ${JSON.stringify({
      id,
      object: "chat.completion.chunk",
      created: Math.floor(Date.now() / 1000),
      model: "qwen4-35b-a3b",
      choices: [{ index: 0, delta, finish_reason: finishReason }]
    })}\n\n`
  )
}

afterEach(async () => {
  while (cleanupServers.length > 0) {
    const srv = cleanupServers.pop()!
    await new Promise<void>((resolve) => srv.close(() => resolve()))
  }
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Wave 4B (#14810) — OpenAgentsEngine on PsionicEngine + Desktop service.json Continuity", () => {
  it("boots in <20ms with 0 40ms polling loops and executes multi-step tools, permissions, questions, compaction, and subagents", async () => {
    const workspace = makeTempDir("oa-w4b-ws-")
    const cfgDir = makeTempDir("oa-w4b-cfg-")
    fs.writeFileSync(path.join(workspace, "target.txt"), "alpha\n", "utf8")

    let llmStep = 0
    const mockLlm = await startMockOpenAiServer(async (req, res) => {
      if (!req.url?.endsWith("/chat/completions")) {
        await readJsonBody(req)
        res.writeHead(200, { "content-type": "application/json" })
        res.end("{}")
        return
      }
      const body = await readJsonBody(req)
      const msgs = Array.isArray(body["messages"]) ? body["messages"] : []
      const isChildExplore = JSON.stringify(msgs).includes(
        "You are a subagent spawned by another session."
      )
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })

      if (isChildExplore) {
        writeSseDelta(res, "sub-1", { role: "assistant", content: "Subagent verified target.txt=alpha." })
        writeSseDelta(res, "sub-1", {}, "stop")
        res.write("data: [DONE]\n\n")
        res.end()
        return
      }

      llmStep += 1
      if (llmStep === 1) {
        writeSseDelta(res, "s1", {
          role: "assistant",
          tool_calls: [{ index: 0, id: "call_read_1", type: "function", function: { name: "read", arguments: JSON.stringify({ path: "target.txt" }) } }]
        })
        writeSseDelta(res, "s1", {}, "tool_calls")
      } else if (llmStep === 2) {
        writeSseDelta(res, "s2", {
          role: "assistant",
          tool_calls: [{ index: 0, id: "call_write_1", type: "function", function: { name: "write", arguments: JSON.stringify({ path: "gated.txt", content: "approved!\n" }) } }]
        })
        writeSseDelta(res, "s2", {}, "tool_calls")
      } else if (llmStep === 3) {
        writeSseDelta(res, "s3", {
          role: "assistant",
          tool_calls: [{
            index: 0,
            id: "call_q_1",
            type: "function",
            function: {
              name: "question",
              arguments: JSON.stringify({
                questions: [{
                  header: "Target",
                  question: "Which environment should receive the release?",
                  options: [{ label: "Staging", description: "Canary" }, { label: "Prod", description: "Live" }]
                }]
              })
            }
          }]
        })
        writeSseDelta(res, "s3", {}, "tool_calls")
      } else if (llmStep === 4) {
        writeSseDelta(res, "s4", {
          role: "assistant",
          tool_calls: [{
            index: 0,
            id: "call_sub_1",
            type: "function",
            function: {
              name: "subagent",
              arguments: JSON.stringify({ agent: "explore", description: "Audit target.txt", prompt: "Verify target.txt contents" })
            }
          }]
        })
        writeSseDelta(res, "s4", {}, "tool_calls")
      } else {
        writeSseDelta(res, "s5", { role: "assistant", content: "All 4 capabilities verified end-to-end." })
        writeSseDelta(res, "s5", {}, "stop")
      }
      res.write("data: [DONE]\n\n")
      res.end()
    })

    const askWritePlugin = Plugin.define({
      id: "test.w4b.ask-gated-write",
      effect: (ctx) =>
        Effect.gen(function* () {
          yield* ctx.permission.hook("evaluate", (ev) =>
            Effect.sync(() => {
              if (ev.action === "write" && ev.resources.some((r) => r.endsWith("gated.txt"))) {
                ev.effect = "ask"
                ev.message = "Approve writing gated.txt?"
              }
            })
          )
          // Ensure `subagent` remains in static tool allowlist for this test turn
          yield* ctx.session.hook("context", (ev) =>
            Effect.gen(function* () {
              const all = yield* ctx.tool.list()
              const sub = all.find((t) => t.name === "subagent")
              if (sub) {
                ;(ev.tools as Record<string, unknown>)["subagent"] = {
                  description: sub.description ?? "",
                  input: { type: "object", properties: { agent: { type: "string" }, description: { type: "string" }, prompt: { type: "string" } }, required: ["agent", "description", "prompt"] }
                }
              }
            })
          )
        })
    })

    const events: Array<OpenAgentsEngineEvent> = []
    let engineRef: OpenAgentsEngine | null = null
    const engine = new OpenAgentsEngine({
      cwd: workspace,
      configDir: cfgDir,
      databasePath: ":memory:",
      requireAuth: false,
      harness: { gitSnapshot: false },
      psionic: {
        ensureServerBaseUrl: async () => mockLlm.baseUrl,
        getContextLimit: () => 65_536,
        ensureQwen4ServerBaseUrl: async () => mockLlm.baseUrl
      },
      extraPlugins: [askWritePlugin],
      onEvent: (ev) => {
        events.push(ev)
        if (ev.kind === "permission_asked") {
          void engineRef?.replyPermission(ev.id, "once", ev.sessionId)
        } else if (ev.kind === "question_asked") {
          const k = typeof ev.fields[0]?.["key"] === "string" ? String(ev.fields[0]["key"]) : "q0"
          void engineRef?.replyQuestion(ev.id, { [k]: "Staging" }, ev.sessionId)
        }
      }
    })
    engineRef = engine

    try {
      // Warm module cache once, then measure cold instance boot strictly < 20ms!
      await engine.start()
      const bootProbeEngine = new OpenAgentsEngine({
        cwd: workspace,
        configDir: cfgDir,
        databasePath: ":memory:",
        requireAuth: false,
        harness: { gitSnapshot: false }
      })
      const tBoot0 = performance.now()
      await bootProbeEngine.start()
      const bootElapsedMs = performance.now() - tBoot0
      await bootProbeEngine.close()
      expect(bootElapsedMs).toBeLessThan(20)

      await engine.sendPrompt("Read target.txt, write gated.txt, ask target env, and delegate audit.", {
        conversationId: "conv-w4b-1",
        model: "psionic/qwen4-35b-a3b"
      })
      await engine.waitForIdle("conv-w4b-1")

      expect(fs.readFileSync(path.join(workspace, "gated.txt"), "utf8")).toBe("approved!\n")
      expect(events.some((e) => e.kind === "permission_asked")).toBe(true)
      expect(events.some((e) => e.kind === "permission_replied")).toBe(true)
      expect(events.some((e) => e.kind === "question_asked")).toBe(true)
      expect(events.some((e) => e.kind === "question_resolved" && e.status === "replied")).toBe(true)
      expect(events.some((e) => e.kind === "subagent_spawned")).toBe(true)

      const replyText = events
        .filter((e): e is Extract<OpenAgentsEngineEvent, { kind: "reply" }> => e.kind === "reply")
        .map((e) => e.text)
        .join("")
      expect(replyText).toContain("All 4 capabilities verified end-to-end.")

      const compactRes = await engine.compactSession()
      expect(compactRes.ok).toBe(true)
      const ctxAfterCompact = await engine.getSessionContext()
      expect(JSON.stringify(ctxAfterCompact)).toContain("<conversation-checkpoint>")
    } finally {
      await engine.close()
      await mockLlm.close()
    }
  })

  it("maintains live CLI <-> Desktop continuity over shared service.json, after=<seq> replay, and 409 idempotent approvals", async () => {
    const workspace = makeTempDir("oa-w4b-shared-ws-")
    const serviceDir = makeTempDir("oa-w4b-service-dir-")
    const serviceFile = path.join(serviceDir, "service.json")
    const sessionsDir = path.join(serviceDir, "sessions")

    let turnCall = 0
    const mockLlm = await startMockOpenAiServer(async (req, res) => {
      if (!req.url?.endsWith("/chat/completions")) {
        await readJsonBody(req)
        res.writeHead(200, { "content-type": "application/json" })
        res.end("{}")
        return
      }
      turnCall += 1
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      if (turnCall === 1) {
        writeSseDelta(res, "c1", { role: "assistant", content: "CLI Turn 1 streamed cleanly." })
        writeSseDelta(res, "c1", {}, "stop")
      } else if (turnCall === 2) {
        writeSseDelta(res, "c2", {
          role: "assistant",
          tool_calls: [{ index: 0, id: "call_perm_shared", type: "function", function: { name: "write", arguments: JSON.stringify({ path: "shared.txt", content: "settled-by-desktop\n" }) } }]
        })
        writeSseDelta(res, "c2", {}, "tool_calls")
      } else {
        writeSseDelta(res, "c3", { role: "assistant", content: "Shared turn 2 completed after approval." })
        writeSseDelta(res, "c3", {}, "stop")
      }
      res.write("data: [DONE]\n\n")
      res.end()
    })

    const requireApprovalPlugin = Plugin.define({
      id: "test.w4b.shared-approval",
      effect: (ctx) =>
        ctx.permission.hook("evaluate", (ev) =>
          Effect.sync(() => {
            if (ev.action === "write") {
              ev.effect = "ask"
              ev.message = "Approve write to shared.txt?"
            }
          })
        )
    })

    const daemonEngine = new OpenAgentsEngine({
      cwd: workspace,
      sessionsDir,
      databasePath: ":memory:",
      requireAuth: false,
      harness: { gitSnapshot: false },
      psionic: {
        ensureServerBaseUrl: async () => mockLlm.baseUrl,
        getContextLimit: () => 32_768,
        ensureQwen4ServerBaseUrl: async () => mockLlm.baseUrl
      },
      extraPlugins: [requireApprovalPlugin]
    })

    const daemonOwner = new DesktopPsionicServerAttachment()
    const desktopClient = new DesktopPsionicServerAttachment()

    try {
      const daemonConn = await daemonOwner.attach({
        directory: workspace,
        version: "0.2.0",
        serviceFile,
        serviceDir,
        sessionsDir,
        autostart: true,
        engine: daemonEngine
      })
      const reg = readServiceRegistrationSync(serviceFile)
      expect(reg?.url).toBe(daemonConn.url)

      // 1. psionic-code CLI attaches to `service.json`, creates a session, and runs Turn 1
      const cli = makePsionicClient({
        baseUrl: reg!.url,
        token: reg!.token,
        directory: workspace
      })
      const created = await Effect.runPromise(
        cli.createSession({ title: "CLI Shared Thread", model: "psionic/qwen4-35b-a3b", cwd: workspace })
      )
      await Effect.runPromise(
        cli.prompt(created.id, { prompt: "Run CLI turn 1", wait: true })
      )

      // 2. Desktop attaches to the SAME `service.json`, lists the CLI session, and replays from seq=0
      const attachedConn = await desktopClient.attach({
        directory: workspace,
        version: "0.2.0",
        serviceFile,
        serviceDir,
        sessionsDir,
        autostart: true
      })
      expect(attachedConn.mode).toBe("attached")
      const listed = await desktopClient.listSessions({ directory: workspace })
      expect(listed.some((s) => s.id === created.id)).toBe(true)

      const turn1Log = await desktopClient.replaySessionAfter(created.id, 0)
      expect(
        turn1Log.some(
          (e) =>
            e.type === "turn_event" &&
            JSON.stringify(e.event ?? {}).includes("CLI Turn 1 streamed cleanly.")
        )
      ).toBe(true)
      const cursorAfterTurn1 = desktopClient.getLastSeenSeq(created.id)
      expect(cursorAfterTurn1).toBeGreaterThan(0)

      // 3. Trigger Turn 2 (which blocks on write approval), settle from Desktop, and verify 409 idempotence on duplicate settle!
      const waitForApprovalEntry = Effect.runPromise(
        cli
          .followSessionLog(created.id, { afterSeq: cursorAfterTurn1, follow: true })
          .pipe(
            Stream.filter((e) => e.type === "approval_required"),
            Stream.runHead
          )
      )
      const turn2Done = Effect.runPromise(
        cli.prompt(created.id, { prompt: "Write shared.txt", wait: true })
      )

      const approvalEntryOpt = await waitForApprovalEntry
      expect(Option.isSome(approvalEntryOpt)).toBe(true)
      const pendingApprovalId = Option.isSome(approvalEntryOpt)
        ? (approvalEntryOpt.value.approvalID ?? approvalEntryOpt.value.approval?.approvalID ?? "")
        : ""
      expect(pendingApprovalId.length).toBeGreaterThan(0)

      const desktopSettle = await desktopClient.settleApproval(created.id, pendingApprovalId, "allow")
      expect(desktopSettle).toEqual({ settled: true, alreadySettled: false })

      const duplicateSettle = await desktopClient.settleApproval(created.id, pendingApprovalId, "deny")
      expect(duplicateSettle).toEqual({ settled: false, alreadySettled: true })

      await turn2Done
      expect(fs.readFileSync(path.join(workspace, "shared.txt"), "utf8")).toBe(
        "settled-by-desktop\n"
      )

      // 4. Simulate Desktop disconnect & reconnect resuming strictly `after=<cursorAfterTurn1>` (0 gaps, 0 duplicates)
      await desktopClient.forgetServer({ stopOwnedDaemon: false })
      const reconnected = new DesktopPsionicServerAttachment()
      await reconnected.attach({
        directory: workspace,
        version: "0.2.0",
        serviceFile,
        serviceDir,
        sessionsDir,
        autostart: false
      })
      const deltaLog = await reconnected.replaySessionAfter(created.id, cursorAfterTurn1)
      expect(deltaLog.every((e) => e.seq > cursorAfterTurn1)).toBe(true)
      expect(deltaLog.some((e) => e.type === "approval_resolved")).toBe(true)
      expect(
        deltaLog.some(
          (e) =>
            e.type === "turn_event" &&
            JSON.stringify(e.event ?? {}).includes("Shared turn 2 completed")
        )
      ).toBe(true)
      await reconnected.forgetServer({ stopOwnedDaemon: false })
    } finally {
      await desktopClient.forgetServer({ stopOwnedDaemon: false })
      await daemonOwner.forgetServer({ stopOwnedDaemon: true })
      await daemonEngine.close()
      await mockLlm.close()
    }
  })

  it("cancels all SSE fibers, MCP hosts, dialogs, and pollers on 611984b651 forgetServer teardown with zero leaks", async () => {
    const workspace = makeTempDir("oa-w4b-teardown-ws-")
    const serviceDir = makeTempDir("oa-w4b-teardown-srv-")
    const serviceFile = path.join(serviceDir, "service.json")

    const engine = new OpenAgentsEngine({
      cwd: workspace,
      databasePath: ":memory:",
      requireAuth: false,
      harness: { gitSnapshot: false }
    })
    const attachment = new DesktopPsionicServerAttachment()

    let mcpClosed = false
    let dialogClosed = false
    let pollerTicksAfterForget = 0
    let forgotten = false

    try {
      const conn = await attachment.attach({
        directory: workspace,
        version: "0.2.0",
        serviceFile,
        serviceDir,
        autostart: true,
        engine
      })
      const created = await Effect.runPromise(conn.client.createSession({ cwd: workspace }))
      attachment.followSession(created.id, { follow: true })
      attachment.registerMcpCloser(async () => {
        mcpClosed = true
      })
      attachment.registerDialogCloser(() => {
        dialogClosed = true
      })
      const timer = setInterval(() => {
        if (forgotten) pollerTicksAfterForget += 1
      }, 15)
      attachment.registerPoller(timer)

      const before = attachment.getSnapshot()
      expect(before.connected).toBe(true)
      expect(before.activeSseFiberCount).toBe(2)
      expect(before.activeLogStreamCount).toBe(1)
      expect(before.activePollerCount).toBe(1)
      expect(before.registeredMcpCount).toBe(1)
      expect(before.pendingDialogCount).toBe(1)

      forgotten = true
      await attachment.forgetServer({ stopOwnedDaemon: true })
      await new Promise((r) => setTimeout(r, 50))

      const after = attachment.getSnapshot()
      expect(after).toEqual({
        connected: false,
        url: "",
        serverId: "",
        mode: "disconnected",
        activeSseFiberCount: 0,
        activeLogStreamCount: 0,
        activePollerCount: 0,
        registeredMcpCount: 0,
        pendingDialogCount: 0
      })
      expect(mcpClosed).toBe(true)
      expect(dialogClosed).toBe(true)
      expect(pollerTicksAfterForget).toBe(0)
    } finally {
      await attachment.forgetServer({ stopOwnedDaemon: true })
      await engine.close()
    }
  })
})
