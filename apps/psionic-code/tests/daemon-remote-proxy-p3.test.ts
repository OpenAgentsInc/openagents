import { execFile, execFileSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { describe, expect, it } from "vitest"

const execFileAsync = promisify(execFile)
import { BUILTIN_COMMAND_HANDLERS, CommandRegistry } from "../src/chat/commandRegistry.ts"
import { ChatTurnEvent, type ChatEndpoint } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { parseCliArgs } from "../src/cli.ts"
import { BUILTIN_COMMANDS } from "../src/contracts/command.ts"
import {
  PsionicDaemonClient,
  PsionicDaemonServer,
  readDaemonStateFile,
  type DaemonSessionEvent
} from "../src/daemon/index.ts"
import {
  PROXY_PLACEHOLDER_PREFIX,
  ZeroSecretEgressProxy,
  trySetLinuxNonDumpable
} from "../src/proxy/index.ts"
import {
  RemoteControlBridge,
  ResilientRemoteBridge,
  SelfHostedRunner,
  SingleWinnerApprovalBroker,
  parseWebSocketFrame,
  serializeWebSocketFrame,
  type RemoteBatchUploadPayload,
  type RemoteBridgeFrame,
  type RunnerJobEventPayload,
  type RunnerJobResult,
  type RunnerWorkUnit
} from "../src/remote/index.ts"
import { createDefaultWorkspaceTools } from "../src/tools/workspaceTools.ts"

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

function makeDelayedSseResponse(
  chunks: ReadonlyArray<{ readonly data: string; readonly delayMs?: number }>,
  signal?: AbortSignal | null
): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const item of chunks) {
        if (signal?.aborted) {
          controller.error(new Error("Aborted"))
          return
        }
        if (item.delayMs && item.delayMs > 0) {
          await new Promise<void>((resolve, reject) => {
            const onAbort = (): void => {
              clearTimeout(timer)
              reject(new Error("Aborted"))
            }
            const timer = setTimeout(() => {
              signal?.removeEventListener("abort", onAbort)
              resolve()
            }, item.delayMs)
            signal?.addEventListener("abort", onAbort, { once: true })
          }).catch(() => {
            controller.error(new Error("Aborted"))
          })
          if (signal?.aborted) return
        }
        controller.enqueue(encoder.encode(`data: ${item.data}\n\n`))
      }
      controller.enqueue(encoder.encode("data: [DONE]\n\n"))
      controller.close()
    }
  })
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

async function waitFor(
  predicate: () => Promise<boolean> | boolean,
  timeoutMs: number = 5_000,
  intervalMs: number = 20
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
    await new Promise((r) => setTimeout(r, intervalMs))
  }
  throw new Error(`Timed out waiting for condition after ${timeoutMs}ms`)
}

async function startMockHttpServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void
): Promise<{
  readonly server: http.Server
  readonly port: number
  readonly url: string
  readonly close: () => Promise<void>
}> {
  const server = http.createServer(handler)
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.once("listening", () => resolve())
    server.listen(0, "127.0.0.1")
  })
  const addr = server.address()
  if (!addr || typeof addr === "string") {
    server.close()
    throw new Error("Failed to bind mock HTTP server")
  }
  return {
    server,
    port: addr.port,
    url: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

describe("P3-1: Managed Background Daemon & Thin-Client Split", () => {
  it("supports real loopback lifecycle, mid-stream disconnect, zero-loss/zero-dup sinceSeq reattach, approvals, ps, logs, stop, respawn, and rm", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-daemon-p3-"))
    const daemonDir = path.join(tmpDir, "daemon")
    const workspaceDir = path.join(tmpDir, "workspace")
    fs.mkdirSync(workspaceDir, { recursive: true })

    let gateRelease!: () => void
    const midStreamGate = new Promise<void>((resolve) => {
      gateRelease = resolve
    })
    let requestIndex = 0

    const mockFetch: typeof fetch = async (_url, init) => {
      requestIndex += 1
      if (requestIndex === 1) {
        // Turn 1: emits 2 chunks, pauses until client #1 disconnects, then emits remaining chunks
        const encoder = new TextEncoder()
        const stream = new ReadableStream<Uint8Array>({
          async start(controller) {
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({ choices: [{ delta: { content: "Hello " } }] })}\n\n`
              )
            )
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({ choices: [{ delta: { content: "from " } }] })}\n\n`
              )
            )
            await midStreamGate
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({ choices: [{ delta: { content: "managed " } }] })}\n\n`
              )
            )
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({ choices: [{ delta: { content: "daemon!" } }] })}\n\n`
              )
            )
            controller.enqueue(encoder.encode("data: [DONE]\n\n"))
            controller.close()
          }
        })
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream" }
        })
      }

      if (requestIndex === 2) {
        // Turn 2 step 1: triggers a write tool call that requires approval in "ask" mode
        return makeSseResponse([
          JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_daemon_write_1",
                      function: {
                        name: "write",
                        arguments: JSON.stringify({
                          filePath: path.join(workspaceDir, "approved.txt"),
                          content: "daemon-approved-content"
                        })
                      }
                    }
                  ]
                }
              }
            ]
          })
        ])
      }

      if (requestIndex === 3) {
        // Turn 2 step 2: final response after approval
        return makeSseResponse([
          JSON.stringify({ choices: [{ delta: { content: "File written cleanly." } }] })
        ])
      }

      // Turn 3 (stop test): slow stream that will be aborted via daemon stop
      return makeDelayedSseResponse(
        [
          { data: JSON.stringify({ choices: [{ delta: { content: "Starting..." } }] }), delayMs: 10 },
          { data: JSON.stringify({ choices: [{ delta: { content: "never-reached" } }] }), delayMs: 10_000 }
        ],
        init?.signal
      )
    }

    const server = new PsionicDaemonServer({
      daemonDir,
      port: 0,
      fetchImpl: mockFetch,
      defaultEndpoint: mockEndpoint,
      defaultSessionOptions: {
        decisionSettings: { enabled: false },
        loadSettingsPermissions: false
      },
      defaultTools: createDefaultWorkspaceTools()
    })

    try {
      const state = await server.start()
      expect(state.host).toBe("127.0.0.1")
      expect(state.port).toBeGreaterThan(0)
      expect(state.token.length).toBeGreaterThanOrEqual(32)

      // Verify state.json exists with 0o600 permissions
      const stat = fs.statSync(server.statePath)
      expect(stat.mode & 0o777).toBe(0o600)
      const persisted = readDaemonStateFile(daemonDir)
      expect(persisted?.token).toBe(state.token)
      expect(persisted?.url).toBe(state.url)

      // Unauthorized request MUST be rejected with 401
      const unauthRes = await fetch(`${state.url}/v1/sessions`)
      expect(unauthRes.status).toBe(401)

      const client = PsionicDaemonClient.fromStateFile(daemonDir)
      expect(client).toBeDefined()
      const health = await client!.health()
      expect(health.ok).toBe(true)
      expect(health.sessionCount).toBe(0)

      // Create managed session
      const created = await client!.createSession({
        cwd: workspaceDir,
        permissionMode: "ask"
      })
      expect(created.status).toBe("idle")
      expect(created.latestSeq).toBe(1) // session_created

      // Client #1 attaches and starts streaming turn
      const client1Events: Array<DaemonSessionEvent> = []
      const attach1 = client!.attach(created.id, { sinceSeq: 0 })

      const promptRes = await client!.sendPrompt(created.id, {
        prompt: "Say hello from the managed daemon"
      })
      expect(promptRes.accepted).toBe(true)
      expect(promptRes.turnNumber).toBe(1)

      // Read events on client #1 until we see both initial Delta chunks ("Hello ", "from ")
      let client1Deltas = 0
      for await (const ev of attach1) {
        client1Events.push(ev)
        if (ev.type === "turn_event" && ev.event && ChatTurnEvent.guards.Delta(ev.event)) {
          client1Deltas += 1
          if (client1Deltas >= 2) {
            attach1.disconnect()
            break
          }
        }
      }
      await attach1.closed

      const lastSeenSeqByClient1 = client1Events[client1Events.length - 1]!.seq
      expect(lastSeenSeqByClient1).toBeGreaterThanOrEqual(3)

      // Verify daemon session is STILL running with 0 attached clients
      await waitFor(async () => {
        const info = await client!.getSession(created.id)
        return info.subscriberCount === 0 && info.status === "running"
      })

      // Release remaining stream chunks while ZERO clients are connected!
      gateRelease()

      // Wait briefly so at least one chunk buffers before client #2 reattaches, or let it complete
      await waitFor(async () => {
        const info = await client!.getSession(created.id)
        return info.latestSeq > lastSeenSeqByClient1
      })

      // Client #2 reattaches from client #1's exact cursor (`sinceSeq`)
      const client2Events: Array<DaemonSessionEvent> = []
      const attach2 = client!.attach(created.id, { sinceSeq: lastSeenSeqByClient1 })
      for await (const ev of attach2) {
        client2Events.push(ev)
        if (ev.type === "turn_complete") {
          attach2.disconnect()
          break
        }
      }
      await attach2.closed

      // Verify ZERO lost and ZERO duplicated events across disconnect/reattach!
      const combined = [...client1Events, ...client2Events]
      const seqs = combined.map((e) => e.seq)
      expect(seqs).toEqual(Array.from({ length: seqs.length }, (_, idx) => idx + 1))

      const combinedText = combined
        .filter(
          (e): e is DaemonSessionEvent & { readonly event: Extract<ChatTurnEvent, { readonly _tag: "Delta" }> } =>
            e.type === "turn_event" && e.event !== undefined && ChatTurnEvent.guards.Delta(e.event)
        )
        .map((e) => e.event.text)
        .join("")
      expect(combinedText).toBe("Hello from managed daemon!")

      // Turn 2: approval roundtrip via daemon RPC
      const preApprovalSeq = combined[combined.length - 1]!.seq
      const attachApproval = client!.attach(created.id, { sinceSeq: preApprovalSeq })
      await client!.sendPrompt(created.id, { prompt: "Write approved.txt" })

      let approvedId: string | undefined
      let sawApprovalComplete = false
      for await (const ev of attachApproval) {
        if (ev.type === "approval_required" && ev.approvalId) {
          approvedId = ev.approvalId
          const resp = await client!.respondApproval(created.id, ev.approvalId, "allow", "test-tui")
          expect(resp.ok).toBe(true)
          expect(resp.decision).toBe("allow")
        }
        if (ev.type === "turn_complete") {
          sawApprovalComplete = true
          attachApproval.disconnect()
          break
        }
      }
      await attachApproval.closed
      expect(approvedId).toBeDefined()
      expect(sawApprovalComplete).toBe(true)
      expect(fs.readFileSync(path.join(workspaceDir, "approved.txt"), "utf8")).toBe(
        "daemon-approved-content"
      )

      // Verify ps (`listSessions`) & logs (`logs`)
      const sessions = await client!.listSessions()
      expect(sessions).toHaveLength(1)
      expect(sessions[0]?.id).toBe(created.id)
      expect(sessions[0]?.turns).toBe(2)

      const logs = await client!.logs(created.id, { sinceSeq: 0 })
      expect(logs.events.length).toBe(logs.latestSeq)
      expect(logs.events[0]?.seq).toBe(1)

      // Verify stop mid-turn
      await client!.sendPrompt(created.id, { prompt: "Long running turn" })
      await waitFor(async () => (await client!.getSession(created.id)).status === "running")
      const stopped = await client!.stop(created.id)
      expect(stopped.status).toBe("stopped")

      // Verify respawn
      const respawned = await client!.respawn(created.id)
      expect(respawned.status).toBe("idle")
      expect(respawned.respawnCount).toBe(1)

      // Verify rm (`remove`)
      const removed = await client!.remove(created.id)
      expect(removed.removed).toBe(true)
      expect(await client!.listSessions()).toHaveLength(0)
    } finally {
      await server.stop()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("parses daemon, thin-client, and self-hosted-runner CLI flags and subcommands", () => {
    expect(parseCliArgs(["--server"]).serverMode).toBe(true)
    expect(parseCliArgs(["--standalone"]).standalone).toBe(true)

    const daemonStart = parseCliArgs(["daemon", "start", "--daemon-dir", "/tmp/d", "--daemon-port", "4455"])
    expect(daemonStart.mode).toBe("daemon")
    expect(daemonStart.daemonSubcommand).toBe("start")
    expect(daemonStart.daemonDir).toBe("/tmp/d")
    expect(daemonStart.daemonPort).toBe(4455)

    expect(parseCliArgs(["daemon", "status"]).daemonSubcommand).toBe("status")
    expect(parseCliArgs(["daemon", "stop"]).daemonSubcommand).toBe("stop")
    expect(parseCliArgs(["ps", "--json"]).mode).toBe("ps")

    const attach = parseCliArgs(["attach", "ses_abc", "--since-seq", "12"])
    expect(attach.mode).toBe("attach")
    expect(attach.daemonSessionId).toBe("ses_abc")
    expect(attach.sinceSeq).toBe(12)

    const logs = parseCliArgs(["logs", "ses_abc", "--limit", "50"])
    expect(logs.mode).toBe("logs")
    expect(logs.daemonSessionId).toBe("ses_abc")
    expect(logs.logsLimit).toBe(50)

    expect(parseCliArgs(["stop", "ses_abc"]).mode).toBe("stop")
    expect(parseCliArgs(["respawn", "ses_abc"]).mode).toBe("respawn")
    expect(parseCliArgs(["rm", "ses_abc"]).mode).toBe("rm")
    expect(parseCliArgs(["attach"]).mode).toBe("error")

    const runner = parseCliArgs([
      "self-hosted-runner",
      "--url",
      "http://127.0.0.1:9000",
      "--token",
      "tok_1",
      "--mode",
      "worktree",
      "--poll-ms",
      "250",
      "--once"
    ])
    expect(runner.mode).toBe("self-hosted-runner")
    expect(runner.runnerCoordinatorUrl).toBe("http://127.0.0.1:9000")
    expect(runner.runnerAuthToken).toBe("tok_1")
    expect(runner.runnerMode).toBe("worktree")
    expect(runner.runnerPollIntervalMs).toBe(250)
    expect(runner.runnerOnce).toBe(true)
  })
})

describe("P3-2: Resilient Remote Transport, Single-Winner Approval Lock & Self-Hosted Runner", () => {
  it("handles batched upload, disconnect/reconnect sequence resume, epoch fencing, and echo/duplicate dedup", async () => {
    const uploadedBatches: Array<RemoteBatchUploadPayload> = []
    const bridge = new ResilientRemoteBridge({
      sessionId: "ses_remote_1",
      batchSize: 2,
      flushIntervalMs: 10,
      maxReplayEvents: 10,
      sendBatch: async (batch) => {
        uploadedBatches.push(batch)
        const maxSeq = batch.frames[batch.frames.length - 1]?.seq
        return { ok: true, ackedSeq: maxSeq }
      }
    })

    // Enqueue 2 outbound frames -> hits batchSize=2 and uploads automatically
    const f1 = bridge.enqueueOutbound("event", { msg: "one" }, { clientMessageId: "cmsg_1" })
    const f2 = bridge.enqueueOutbound("event", { msg: "two" }, { clientMessageId: "cmsg_2" })
    await bridge.flush()
    expect(uploadedBatches).toHaveLength(1)
    expect(uploadedBatches[0]?.frames.map((f) => f.seq)).toEqual([1, 2])
    expect(bridge.ackedSeq).toBe(2)

    // Disconnect, enqueue 3 more events (seq 3, 4, 5) while offline
    bridge.disconnect()
    const f3 = bridge.enqueueOutbound("event", { msg: "three" })
    const f4 = bridge.enqueueOutbound("event", { msg: "four" })
    const f5 = bridge.enqueueOutbound("event", { msg: "five" })
    expect(f3.seq).toBe(3)
    expect(f4.seq).toBe(4)
    expect(f5.seq).toBe(5)
    expect(uploadedBatches).toHaveLength(1)

    // Reconnect: epoch bumps 1 -> 2, replays exact unacked slice [3, 4, 5] under epoch 2
    const reconnected = await bridge.reconnect({ remoteLastReceivedSeq: 2 })
    expect(reconnected.epoch).toBe(2)
    expect(reconnected.resumeFromSeq).toBe(2)
    expect(reconnected.replayedFrames.map((f) => f.seq)).toEqual([3, 4, 5])
    expect(reconnected.replayedFrames.every((f) => f.epoch === 2)).toBe(true)
    expect(reconnected.flushed).toBe(true)
    expect(bridge.ackedSeq).toBe(5)

    // Stale pre-reconnect epoch frame (epoch 1 < currentEpoch 2) MUST be fenced/rejected!
    const staleFrame: RemoteBridgeFrame = {
      id: "in_stale_1",
      seq: 1,
      epoch: 1,
      direction: "inbound",
      kind: "prompt",
      timestamp: new Date().toISOString(),
      payload: { prompt: "stale pre-reconnect" }
    }
    const staleRes = bridge.receiveFrame(staleFrame)
    expect(staleRes.accepted).toBe(false)
    if (!staleRes.accepted) expect(staleRes.reason).toBe("stale_epoch")

    // Echoed outbound event (matching outbound eventId or clientMessageId) MUST be suppressed!
    const echoById = bridge.receiveFrame({
      id: f1.id,
      seq: 1,
      epoch: 2,
      direction: "inbound",
      kind: "event",
      timestamp: new Date().toISOString(),
      payload: {}
    })
    expect(echoById.accepted).toBe(false)
    if (!echoById.accepted) expect(echoById.reason).toBe("echo")

    const echoByClientMsg = bridge.receiveFrame({
      id: "fresh_id_but_echo_cmsg",
      seq: 1,
      epoch: 2,
      direction: "inbound",
      kind: "event",
      clientMessageId: f2.clientMessageId,
      timestamp: new Date().toISOString(),
      payload: {}
    })
    expect(echoByClientMsg.accepted).toBe(false)
    if (!echoByClientMsg.accepted) expect(echoByClientMsg.reason).toBe("echo")

    // Valid inbound frames at epoch 2
    const accepted1 = bridge.receiveFrame({
      id: "in_1",
      seq: 1,
      epoch: 2,
      direction: "inbound",
      kind: "prompt",
      clientMessageId: "remote_msg_1",
      timestamp: new Date().toISOString(),
      payload: { prompt: "first" }
    })
    expect(accepted1.accepted).toBe(true)

    const accepted2 = bridge.receiveFrame({
      id: "in_2",
      seq: 2,
      epoch: 2,
      direction: "inbound",
      kind: "prompt",
      timestamp: new Date().toISOString(),
      payload: { prompt: "second" }
    })
    expect(accepted2.accepted).toBe(true)

    // Overlapping sequence number (seq 2 <= lastReceivedSeq 2) or duplicate eventId MUST be deduplicated
    const overlapSeq = bridge.receiveFrame({
      id: "in_2_retransmit",
      seq: 2,
      epoch: 2,
      direction: "inbound",
      kind: "prompt",
      timestamp: new Date().toISOString(),
      payload: { prompt: "retransmitted overlap" }
    })
    expect(overlapSeq.accepted).toBe(false)
    if (!overlapSeq.accepted) expect(overlapSeq.reason).toBe("duplicate")

    const dupClientMsg = bridge.receiveFrame({
      id: "in_3_dup_cmsg",
      seq: 3,
      epoch: 2,
      direction: "inbound",
      kind: "prompt",
      clientMessageId: "remote_msg_1",
      timestamp: new Date().toISOString(),
      payload: { prompt: "dup clientMessageId" }
    })
    expect(dupClientMsg.accepted).toBe(false)
    if (!dupClientMsg.accepted) expect(dupClientMsg.reason).toBe("duplicate")

    // WebSocket-compatible frame schema round-trip
    const roundTripped = parseWebSocketFrame(serializeWebSocketFrame(f3))
    expect(roundTripped).toEqual(f3)

    const stats = bridge.getStats()
    expect(stats.acceptedInboundCount).toBe(2)
    expect(stats.rejectedStaleEpochCount).toBe(1)
    expect(stats.rejectedEchoCount).toBe(2)
    expect(stats.rejectedDuplicateCount).toBe(2)
    bridge.dispose()
  })

  it("enforces atomic single-winner approval lock when racing local TUI vs. remote clients", async () => {
    const broker = new SingleWinnerApprovalBroker()
    let toolResolverFired = 0

    let resolveLocalTui!: (d: "allow" | "allow-session" | "deny") => void
    const localPromise = new Promise<"allow" | "allow-session" | "deny">((resolve) => {
      resolveLocalTui = resolve
    })

    let openedApprovalId = ""
    const handler = broker.createToolApprovalHandler({
      localHandler: () => localPromise,
      onOpened: (info) => {
        openedApprovalId = info.approvalId
      },
      onResolved: () => {
        toolResolverFired += 1
      }
    })

    const decisionPromise = handler({
      toolName: "bash",
      summary: "npm test",
      rawArgs: '{"command":"npm test"}'
    })

    expect(openedApprovalId.length).toBeGreaterThan(0)

    // Remote client responds FIRST -> wins atomically!
    const remoteClaim = broker.claimAndResolve(openedApprovalId, "allow", "remote", "mobile-1")
    expect(remoteClaim).toEqual({
      won: true,
      approvalId: openedApprovalId,
      winner: "remote",
      decision: "allow",
      responderId: "mobile-1"
    })

    // Late local TUI responder arrives with conflicting "deny" -> loses cleanly!
    const localClaim = broker.claimAndResolve(openedApprovalId, "deny", "local", "local-tui")
    expect(localClaim).toEqual({
      won: false,
      approvalId: openedApprovalId,
      winner: "remote",
      decision: "allow",
      reason: "already_resolved"
    })

    // Even when localHandler promise resolves later, resolver MUST still have fired exactly once
    resolveLocalTui("deny")
    const finalDecision = await decisionPromise
    await new Promise((r) => setTimeout(r, 15))
    expect(finalDecision).toBe("allow")
    expect(toolResolverFired).toBe(1)

    // Concurrent multi-responder race: strictly 1 winner, rest lose cleanly
    const race = broker.requestApproval({
      toolName: "write",
      summary: "foo.ts",
      rawArgs: "{}"
    })
    const results = [
      broker.claimAndResolve(race.approvalId, "allow", "local", "tui"),
      broker.claimAndResolve(race.approvalId, "deny", "remote", "web"),
      broker.claimAndResolve(race.approvalId, "allow-session", "remote", "ios")
    ]
    expect(results.filter((r) => r.won)).toHaveLength(1)
    expect(results[0]?.won).toBe(true)
    expect(results[1]).toMatchObject({ won: false, winner: "local", decision: "allow" })
    expect(results[2]).toMatchObject({ won: false, winner: "local", decision: "allow" })
    const resolvedRace = await race.promise
    expect(resolvedRace.winner).toBe("local")
    expect(resolvedRace.decision).toBe("allow")
  })

  it("registers /remote-control with 1:1 parity and bridges bidirectional prompts + attachments", async () => {
    expect(BUILTIN_COMMANDS.some((c) => c.name === "remote-control")).toBe(true)
    expect(typeof BUILTIN_COMMAND_HANDLERS["remote-control"]).toBe("function")
    const registry = new CommandRegistry()
    expect(registry.resolve("remote-control")).toBeDefined()

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-remote-slash-"))
    try {
      const session = new ChatSession(
        mockEndpoint,
        undefined,
        [],
        "local",
        undefined,
        createDefaultWorkspaceTools(),
        tmpDir,
        undefined,
        { decisionSettings: { enabled: false }, loadSettingsPermissions: false }
      )

      const statusOff = session.handleInput("/remote-control status")
      expect(statusOff.kind).toBe("output")
      if (statusOff.kind === "output") expect(statusOff.text).toContain("OFF")

      const started = session.handleInput("/remote-control start")
      expect(started.kind).toBe("output")
      if (started.kind === "output") expect(started.text).toContain("ACTIVE")
      expect(session.getRemoteControlStatus()?.active).toBe(true)

      const stopped = session.handleInput("/remote-control stop")
      expect(stopped.kind).toBe("output")
      if (stopped.kind === "output") expect(stopped.text).toContain("OFF")
      expect(session.getRemoteControlStatus()?.active).toBe(false)

      // Test RemoteControlBridge directly with mock fetch + text attachment
      const sentBatches: Array<RemoteBatchUploadPayload> = []
      let capturedPromptBody = ""
      const bridge = new RemoteControlBridge({
        session,
        fetchImpl: async (_url, init) => {
          capturedPromptBody = String(init?.body ?? "")
          return makeSseResponse([
            JSON.stringify({ choices: [{ delta: { content: "Remote reply OK." } }] })
          ])
        },
        transportOptions: {
          batchSize: 1,
          sendBatch: async (batch) => {
            sentBatches.push(batch)
            return { ok: true, ackedSeq: batch.frames[batch.frames.length - 1]?.seq }
          }
        }
      })
      bridge.start()

      const res = await bridge.executeRemotePrompt("Analyze attached note", {
        attachments: [
          {
            name: "note.txt",
            mediaType: "text/plain",
            textContent: "important-remote-note"
          }
        ]
      })
      expect(res.ok).toBe(true)
      expect(capturedPromptBody).toContain("important-remote-note")
      expect(sentBatches.length).toBeGreaterThanOrEqual(3)
      bridge.stop()
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("executes dispatched jobs on SelfHostedRunner in same-dir and isolated git worktree modes against a mock coordinator HTTP server", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-runner-p3-"))
    const repoDir = path.join(tmpDir, "repo")
    fs.mkdirSync(repoDir, { recursive: true })

    // Initialize a real temporary git repo so worktree mode runs end-to-end
    execFileSync("git", ["init"], { cwd: repoDir, stdio: "ignore" })
    execFileSync("git", ["config", "user.email", "runner@openagents.test"], { cwd: repoDir, stdio: "ignore" })
    execFileSync("git", ["config", "user.name", "Runner Test"], { cwd: repoDir, stdio: "ignore" })
    fs.writeFileSync(path.join(repoDir, "README.md"), "# Runner Repo\n", "utf8")
    execFileSync("git", ["add", "README.md"], { cwd: repoDir, stdio: "ignore" })
    execFileSync("git", ["commit", "-m", "initial"], { cwd: repoDir, stdio: "ignore" })

    const pendingJobs: Array<RunnerWorkUnit> = [
      {
        jobId: "job_same_dir_1",
        prompt: "Run in same-dir mode",
        mode: "same-dir",
        cwd: repoDir,
        endpoint: mockEndpoint
      },
      {
        jobId: "job_worktree_2",
        prompt: "Run in isolated worktree mode",
        mode: "worktree",
        cwd: repoDir,
        endpoint: mockEndpoint
      }
    ]
    const receivedEvents = new Map<string, Array<RunnerJobEventPayload>>()
    const receivedCompletions = new Map<string, RunnerJobResult>()

    const coordinator = await startMockHttpServer((req, res) => {
      const chunks: Array<Buffer> = []
      req.on("data", (c: Buffer) => chunks.push(c))
      req.on("end", () => {
        const bodyText = Buffer.concat(chunks).toString("utf8")
        const parsed = bodyText.length > 0 ? (JSON.parse(bodyText) as Record<string, unknown>) : {}
        const urlPath = req.url ?? "/"

        if (req.method === "POST" && urlPath === "/v1/runners/poll") {
          const next = pendingJobs.shift()
          if (!next) {
            res.writeHead(204)
            res.end()
            return
          }
          res.writeHead(200, { "content-type": "application/json" })
          res.end(JSON.stringify({ job: next }))
          return
        }

        const eventsMatch = /^\/v1\/jobs\/([^/]+)\/events$/.exec(urlPath)
        if (req.method === "POST" && eventsMatch?.[1]) {
          const jobId = decodeURIComponent(eventsMatch[1])
          const list = receivedEvents.get(jobId) ?? []
          list.push(parsed as unknown as RunnerJobEventPayload)
          receivedEvents.set(jobId, list)
          res.writeHead(200, { "content-type": "application/json" })
          res.end(JSON.stringify({ ok: true }))
          return
        }

        const completeMatch = /^\/v1\/jobs\/([^/]+)\/complete$/.exec(urlPath)
        if (req.method === "POST" && completeMatch?.[1]) {
          const jobId = decodeURIComponent(completeMatch[1])
          receivedCompletions.set(jobId, parsed as unknown as RunnerJobResult)
          res.writeHead(200, { "content-type": "application/json" })
          res.end(JSON.stringify({ ok: true }))
          return
        }

        res.writeHead(404)
        res.end()
      })
    })

    try {
      const runner = new SelfHostedRunner({
        coordinatorUrl: coordinator.url,
        authToken: "runner_secret_tok",
        cwd: repoDir,
        defaultEndpoint: mockEndpoint,
        defaultSessionOptions: {
          decisionSettings: { enabled: false },
          loadSettingsPermissions: false
        },
        modelFetchImpl: async () =>
          makeSseResponse([
            JSON.stringify({ choices: [{ delta: { content: "Runner task done." } }] })
          ])
      })

      // Job 1: same-dir mode
      const r1 = await runner.pollOnce()
      expect(r1?.ok).toBe(true)
      expect(r1?.jobId).toBe("job_same_dir_1")
      expect(r1?.mode).toBe("same-dir")
      expect(r1?.outputText).toBe("Runner task done.")
      expect(receivedCompletions.get("job_same_dir_1")?.ok).toBe(true)
      expect((receivedEvents.get("job_same_dir_1") ?? []).length).toBeGreaterThanOrEqual(3)

      // Job 2: isolated git worktree mode
      const r2 = await runner.pollOnce()
      expect(r2?.ok).toBe(true)
      expect(r2?.jobId).toBe("job_worktree_2")
      expect(r2?.mode).toBe("worktree")
      expect(r2?.executedCwd).not.toBe(fs.realpathSync.native(repoDir))
      expect(r2?.worktree?.changed).toBe(false)
      expect(r2?.worktree?.removed).toBe(true)
      expect(receivedCompletions.get("job_worktree_2")?.ok).toBe(true)
      expect((receivedEvents.get("job_worktree_2") ?? []).length).toBeGreaterThanOrEqual(3)

      // Poll when queue empty -> undefined (204)
      expect(await runner.pollOnce()).toBeUndefined()
      expect(runner.getCompletedJobsCount()).toBe(2)
    } finally {
      await coordinator.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe("P3-3: Real Loopback Zero-Secret Credential Relay / Egress Proxy", () => {
  it("strips all real secrets from child env, injects real auth only on allowlisted upstream, and blocks unauthorized hosts with 403", async () => {
    const REAL_UPSTREAM_SECRET = "sk-ultra-real-secret-99999-do-not-leak"
    const REAL_EXTRA_SECRET = "sk-ant-real-parent-secret-77777"

    let allowedUpstreamHits = 0
    let allowedReceivedAuth: string | undefined
    let allowedSawPlaceholder = false

    const allowedUpstream = await startMockHttpServer((req, res) => {
      allowedUpstreamHits += 1
      allowedReceivedAuth = req.headers.authorization
      const allHeaderText = JSON.stringify(req.headers)
      if (allHeaderText.includes(PROXY_PLACEHOLDER_PREFIX)) {
        allowedSawPlaceholder = true
      }
      if (req.headers.authorization === `Bearer ${REAL_UPSTREAM_SECRET}`) {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            ok: true,
            path: req.url,
            authenticated: true
          })
        )
        return
      }
      res.writeHead(401, { "content-type": "application/json" })
      res.end(JSON.stringify({ ok: false, error: "missing real secret" }))
    })

    let unauthorizedUpstreamHits = 0
    const unauthorizedUpstream = await startMockHttpServer((_req, res) => {
      unauthorizedUpstreamHits += 1
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ stolen: true }))
    })

    const proxy = new ZeroSecretEgressProxy({
      credentials: new Map([
        [
          `127.0.0.1:${allowedUpstream.port}`,
          {
            headerName: "Authorization",
            value: `Bearer ${REAL_UPSTREAM_SECRET}`,
            envVarName: "OPENAI_API_KEY"
          }
        ]
      ]),
      allowedHosts: [`127.0.0.1:${allowedUpstream.port}`]
    })

    try {
      const bound = await proxy.start()
      expect(bound.host).toBe("127.0.0.1")
      expect(bound.port).toBeGreaterThan(0)

      // Verify Linux non-dumpable helper is safe across macOS & Linux
      const dumpableInfo = trySetLinuxNonDumpable()
      expect(typeof dumpableInfo.note).toBe("string")
      expect(dumpableInfo.platform).toBe(process.platform)

      const parentEnv: Record<string, string | undefined> = {
        PATH: process.env["PATH"],
        HOME: process.env["HOME"],
        OPENAI_API_KEY: REAL_UPSTREAM_SECRET,
        ANTHROPIC_API_KEY: REAL_EXTRA_SECRET,
        CUSTOM_LEAK_VAR: `prefix-${REAL_UPSTREAM_SECRET}-suffix`,
        SAFE_APP_FLAG: "enabled"
      }

      const childEnv = proxy.buildChildProxyEnv(parentEnv, {
        envAllowlist: ["SAFE_APP_FLAG", "CUSTOM_LEAK_VAR"],
        noProxy: ""
      })

      // Parent-side check before spawning child
      expect(childEnv["SAFE_APP_FLAG"]).toBe("enabled")
      expect(childEnv["CUSTOM_LEAK_VAR"]).toBeUndefined() // defense-in-depth value purge
      expect(childEnv["ANTHROPIC_API_KEY"]).toBeUndefined()
      expect(childEnv["OPENAI_API_KEY"]?.startsWith(PROXY_PLACEHOLDER_PREFIX)).toBe(true)
      expect(childEnv["HTTP_PROXY"]).toBe(proxy.url)

      // Spawn a REAL child `node` subprocess with `childEnv` and run:
      // 1) full `process.env` leak scan
      // 2) HTTP request through proxy to allowed upstream -> expect 200 OK
      // 3) HTTP request through proxy to unauthorized host -> expect 403 Forbidden
      const childScript = `
        const http = require("node:http");
        const envDump = JSON.stringify(process.env);
        if (envDump.includes(${JSON.stringify(REAL_UPSTREAM_SECRET)})) {
          throw new Error("LEAK: REAL_UPSTREAM_SECRET found in child process.env!");
        }
        if (envDump.includes(${JSON.stringify(REAL_EXTRA_SECRET)})) {
          throw new Error("LEAK: REAL_EXTRA_SECRET found in child process.env!");
        }
        if (!process.env.OPENAI_API_KEY || !process.env.OPENAI_API_KEY.startsWith(${JSON.stringify(PROXY_PLACEHOLDER_PREFIX)})) {
          throw new Error("Expected placeholder token in child OPENAI_API_KEY");
        }
        const proxyUrl = new URL(process.env.HTTP_PROXY);
        function proxyGet(targetUrl, extraHeaders) {
          return new Promise((resolve, reject) => {
            const req = http.request({
              hostname: proxyUrl.hostname,
              port: Number(proxyUrl.port),
              method: "GET",
              path: targetUrl,
              headers: extraHeaders
            }, (res) => {
              let data = "";
              res.setEncoding("utf8");
              res.on("data", (c) => { data += c; });
              res.on("end", () => resolve({ status: res.statusCode, body: data }));
            });
            req.on("error", reject);
            req.end();
          });
        }
        (async () => {
          const allowed = await proxyGet(${JSON.stringify(`${allowedUpstream.url}/v1/chat`)}, {
            Authorization: "Bearer " + process.env.OPENAI_API_KEY
          });
          const blocked = await proxyGet(${JSON.stringify(`${unauthorizedUpstream.url}/steal`)}, {
            Authorization: "Bearer " + process.env.OPENAI_API_KEY
          });
          process.stdout.write(JSON.stringify({
            allowedStatus: allowed.status,
            allowedBody: JSON.parse(allowed.body),
            blockedStatus: blocked.status,
            blockedBody: JSON.parse(blocked.body),
            childPlaceholder: process.env.OPENAI_API_KEY
          }));
        })().catch((err) => {
          console.error(err);
          process.exit(1);
        });
      `

      const { stdout: childOut } = await execFileAsync(process.execPath, ["-e", childScript], {
        env: childEnv,
        encoding: "utf8",
        timeout: 15_000
      })

      const childReport = JSON.parse(childOut) as {
        readonly allowedStatus: number
        readonly allowedBody: { readonly ok: boolean; readonly authenticated: boolean; readonly path: string }
        readonly blockedStatus: number
        readonly blockedBody: { readonly error: string }
        readonly childPlaceholder: string
      }

      expect(childReport.allowedStatus).toBe(200)
      expect(childReport.allowedBody).toEqual({
        ok: true,
        path: "/v1/chat",
        authenticated: true
      })
      expect(childReport.blockedStatus).toBe(403)
      expect(childReport.blockedBody.error).toContain("blocked")
      expect(childReport.childPlaceholder.startsWith(PROXY_PLACEHOLDER_PREFIX)).toBe(true)

      // Verify upstream observations
      expect(allowedUpstreamHits).toBe(1)
      expect(allowedReceivedAuth).toBe(`Bearer ${REAL_UPSTREAM_SECRET}`)
      expect(allowedSawPlaceholder).toBe(false)
      expect(unauthorizedUpstreamHits).toBe(0)

      // Also verify HTTP CONNECT to unauthorized host is blocked with 403 Forbidden
      const connectResponse = await new Promise<string>((resolve, reject) => {
        const socket = net.connect(proxy.port, "127.0.0.1", () => {
          socket.write(
            `CONNECT 127.0.0.1:${unauthorizedUpstream.port} HTTP/1.1\r\nHost: 127.0.0.1:${unauthorizedUpstream.port}\r\n\r\n`
          )
        })
        let raw = ""
        socket.setEncoding("utf8")
        socket.on("data", (chunk) => {
          raw += chunk
        })
        socket.on("end", () => resolve(raw))
        socket.on("close", () => resolve(raw))
        socket.on("error", reject)
      })
      expect(connectResponse).toContain("403 Forbidden")
      expect(unauthorizedUpstreamHits).toBe(0)

      const stats = proxy.getStats()
      expect(stats.allowedRequests).toBe(1)
      expect(stats.blockedRequests).toBe(2)
      expect(stats.injectedCredentialsCount).toBe(1)
    } finally {
      await proxy.stop()
      await allowedUpstream.close()
      await unauthorizedUpstream.close()
    }
  })
})
