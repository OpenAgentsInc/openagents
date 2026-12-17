import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { describe, expect, it } from "vitest"
import { ChatTurnEvent, type ChatEndpoint } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { McpManager } from "../src/mcp/client.ts"
import {
  TaskRuntime,
  formatTaskNotificationsBlock,
  isProcessAlive
} from "../src/runtime/taskRuntime.ts"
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

async function waitUntil(
  predicate: () => boolean,
  timeoutMs: number = 5_000,
  intervalMs: number = 20
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return true
    await new Promise<void>((resolve) => setTimeout(resolve, intervalMs))
  }
  return predicate()
}

describe("Issue #14758 — Effect-scoped Background Task Runtime (P2)", () => {
  it("runs bash with run_in_background=true, creates 0o600 disk log, tails safely by byte offset, and drains <task-notification> once via CAS", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-bg-bash-"))
    const tasksDir = path.join(tmpDir, ".tasks")
    const homeDir = path.join(tmpDir, ".home")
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
        toolSurfaceMode: "all",
        homeDir,
        tasksDir,
        decisionSettings: { enabled: false },
        loadSettingsPermissions: false,
        sandbox: { enabled: false }
      }
    )

    try {
      let step = 0
      const receivedRequestBodies: Array<string> = []
      const fetchImpl: typeof fetch = async (_url, init) => {
        step += 1
        receivedRequestBodies.push(String(init?.body ?? ""))
        if (step === 1) {
          return makeSseResponse([
            JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_bg_bash_1",
                        function: {
                          name: "bash",
                          arguments: JSON.stringify({
                            command: "echo line-one; sleep 0.08; echo line-two",
                            run_in_background: true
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
        return makeSseResponse([
          JSON.stringify({ choices: [{ delta: { content: "Started background bash task." } }] })
        ])
      }

      const t0 = Date.now()
      await Effect.runPromise(
        Stream.runDrain(
          session.streamTurn("Run background shell command", {
            fetchImpl,
            onApprovalRequest: async () => "allow"
          })
        )
      )
      const turnDurationMs = Date.now() - t0
      expect(turnDurationMs).toBeLessThan(3_000)

      const toolMsg = session.getHistory().find((m) => m.role === "tool" && m.toolName === "bash")
      expect(toolMsg).toBeDefined()
      const launched = JSON.parse(toolMsg!.content) as {
        readonly taskId: string
        readonly outputFile: string
        readonly status: string
      }
      expect(launched.status).toBe("running")
      expect(launched.taskId).toMatch(/^task_bash_/)
      expect(fs.existsSync(launched.outputFile)).toBe(true)

      if (process.platform !== "win32") {
        const mode = fs.statSync(launched.outputFile).mode & 0o777
        expect(mode).toBe(0o600)
      }

      const runtime = session.getTaskRuntime()
      const finished = await runtime.waitForTask(launched.taskId, 5_000)
      expect(finished?.status).toBe("completed")
      expect(finished?.exitCode).toBe(0)

      // TOCTOU-safe byte-offset tailing
      const delta1 = runtime.readTaskOutputDelta(launched.taskId, 9)
      expect(delta1).toBeDefined()
      expect(delta1!.offset).toBe(0)
      expect(delta1!.content).toBe("line-one\n")
      const delta2 = runtime.readTaskOutputDelta(launched.taskId)
      expect(delta2).toBeDefined()
      expect(delta2!.offset).toBe(delta1!.nextOffset)
      expect(delta2!.content).toContain("line-two")
      expect(delta2!.eof).toBe(true)
      const delta3 = runtime.readTaskOutputDelta(launched.taskId)
      expect(delta3?.bytesRead).toBe(0)

      // Standard disk read matches
      expect(fs.readFileSync(launched.outputFile, "utf8")).toContain("line-one")
      expect(fs.readFileSync(launched.outputFile, "utf8")).toContain("line-two")

      // Next turn drains <task-notification> exactly once via atomic CAS
      await Effect.runPromise(
        Stream.runDrain(session.streamTurn("Follow up turn", { fetchImpl }))
      )
      const turn2Payload = JSON.parse(
        receivedRequestBodies[receivedRequestBodies.length - 1] ?? "{}"
      ) as {
        readonly messages?: ReadonlyArray<{ readonly role: string; readonly content: string }>
      }
      const turn2UserMsg = turn2Payload.messages?.[turn2Payload.messages.length - 1]?.content ?? ""
      expect(turn2UserMsg).toContain("<task-notification")
      expect(turn2UserMsg).toContain(launched.taskId)
      expect(turn2UserMsg).toContain('status="completed"')

      // Second drain returns empty (atomic CAS guarantees at-most-once delivery)
      expect(runtime.drainPendingNotifications(session.getAgentId())).toHaveLength(0)

      // `/tasks` slash command lists the task cleanly
      const slashRes = session.handleInput("/tasks")
      expect(slashRes.kind).toBe("output")
      if (slashRes.kind === "output") {
        expect(slashRes.text).toContain(launched.taskId)
        expect(slashRes.text).toContain("local_bash")
      }
    } finally {
      await session.disposeTasks()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("runs agent with run_in_background=true, returns immediately with taskId + outputFile, and emits <task-notification> on completion", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-bg-agent-"))
    const tasksDir = path.join(tmpDir, ".tasks")
    const homeDir = path.join(tmpDir, ".home")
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
        toolSurfaceMode: "all",
        homeDir,
        tasksDir,
        decisionSettings: { enabled: false },
        loadSettingsPermissions: false,
        sandbox: { enabled: false }
      }
    )

    try {
      let parentStep = 0
      const fetchImpl: typeof fetch = async (_url, init) => {
        const body = String(init?.body ?? "")
        // Subagent calls include its role prompt
        if (body.includes("Explore subagent")) {
          await new Promise<void>((resolve) => setTimeout(resolve, 60))
          return makeSseResponse([
            JSON.stringify({
              choices: [{ delta: { content: "Subagent finished inspecting workspace." } }]
            })
          ])
        }
        parentStep += 1
        if (parentStep === 1) {
          return makeSseResponse([
            JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_bg_agent_1",
                        function: {
                          name: "agent",
                          arguments: JSON.stringify({
                            description: "Inspect repo in background",
                            prompt: "Summarize workspace files",
                            subagent_type: "explore",
                            run_in_background: true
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
        return makeSseResponse([
          JSON.stringify({ choices: [{ delta: { content: "Delegated in background." } }] })
        ])
      }

      await Effect.runPromise(
        Stream.runDrain(session.streamTurn("Delegate research in background", { fetchImpl }))
      )

      const toolMsg = session.getHistory().find((m) => m.role === "tool" && m.toolName === "agent")
      expect(toolMsg).toBeDefined()
      const launched = JSON.parse(toolMsg!.content) as {
        readonly taskId: string
        readonly agentId: string
        readonly outputFile: string
        readonly status: string
      }
      expect(launched.status).toBe("running")
      expect(launched.taskId).toMatch(/^task_agent_/)
      expect(fs.existsSync(launched.outputFile)).toBe(true)

      const runtime = session.getTaskRuntime()
      const done = await runtime.waitForTask(launched.taskId, 5_000)
      expect(done?.status).toBe("completed")

      const diskText = fs.readFileSync(launched.outputFile, "utf8")
      expect(diskText).toContain("Subagent finished inspecting workspace.")

      const notifications = runtime.drainPendingNotifications(session.getAgentId())
      expect(notifications).toHaveLength(1)
      expect(notifications[0]?.taskId).toBe(launched.taskId)
      expect(notifications[0]?.kind).toBe("local_agent")
      expect(formatTaskNotificationsBlock(notifications)).toContain("<task-notification")
      expect(runtime.drainPendingNotifications(session.getAgentId())).toHaveLength(0)
    } finally {
      await session.disposeTasks()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("promotes an in-flight foreground bash command via promoteForegroundTask() (Ctrl+B seam) without aborting the turn", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-fg-promote-"))
    const tasksDir = path.join(tmpDir, ".tasks")
    const homeDir = path.join(tmpDir, ".home")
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
        toolSurfaceMode: "all",
        homeDir,
        tasksDir,
        decisionSettings: { enabled: false },
        loadSettingsPermissions: false,
        sandbox: { enabled: false }
      }
    )

    try {
      let step = 0
      const fetchImpl: typeof fetch = async () => {
        step += 1
        if (step === 1) {
          return makeSseResponse([
            JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_fg_bash_1",
                        function: {
                          name: "bash",
                          arguments: JSON.stringify({
                            command: "echo before-promote; sleep 0.35; echo after-promote"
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
        return makeSseResponse([
          JSON.stringify({
            choices: [{ delta: { content: "Turn continued cleanly after promotion." } }]
          })
        ])
      }

      const events: Array<ChatTurnEvent> = []
      const turnPromise = Effect.runPromise(
        session
          .streamTurn("Run slow foreground bash", {
            fetchImpl,
            onApprovalRequest: async () => "allow"
          })
          .pipe(
            Stream.runForEach((ev) =>
              Effect.sync(() => {
                events.push(ev)
              })
            )
          )
      )

      const hasFg = await waitUntil(() => session.getTaskRuntime().hasForegroundTask(), 3_000)
      expect(hasFg).toBe(true)

      const promoted = await session.promoteForegroundTask()
      expect(promoted).toBeDefined()
      expect(promoted!.kind).toBe("local_bash")
      expect(promoted!.status).toBe("running")

      await turnPromise

      // Turn completed cleanly without aborting
      const doneEv = events.find((e) => ChatTurnEvent.guards.Done(e))
      expect(doneEv).toBeDefined()
      if (doneEv && ChatTurnEvent.guards.Done(doneEv)) {
        expect(doneEv.text).toContain("Turn continued cleanly after promotion.")
      }

      const bashToolMsg = session.getHistory().find((m) => m.role === "tool" && m.toolName === "bash")
      expect(bashToolMsg).toBeDefined()
      const payload = JSON.parse(bashToolMsg!.content) as {
        readonly taskId: string
        readonly outputFile: string
        readonly promoted: boolean
      }
      expect(payload.promoted).toBe(true)
      expect(payload.taskId).toBe(promoted!.taskId)

      // Promoted process continues running in background and finishes with full output
      const finalTask = await session.getTaskRuntime().waitForTask(promoted!.taskId, 5_000)
      expect(finalTask?.status).toBe("completed")
      const logContent = fs.readFileSync(promoted!.outputFile, "utf8")
      expect(logContent).toContain("after-promote")

      const notes = session.getTaskRuntime().drainPendingNotifications(session.getAgentId())
      expect(notes.some((n) => n.taskId === promoted!.taskId && n.status === "completed")).toBe(true)
    } finally {
      await session.disposeTasks()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("auto-backgrounds long-running MCP tool calls (mcp_task) when exceeding configurable threshold", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-mcp-bg-"))
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-mcp-bg-home-"))
    const tasksDir = path.join(tmpDir, ".tasks")

    fs.writeFileSync(
      path.join(tmpDir, ".mcp.json"),
      JSON.stringify({
        mcpServers: {
          slowsrv: {
            url: "http://127.0.0.1:9999/mcp"
          }
        }
      }),
      "utf8"
    )

    const taskRuntime = new TaskRuntime({
      sessionId: "ses-mcp-bg",
      defaultOwnerAgentId: "agent-main",
      tasksDir
    })

    const mcpFetch: typeof fetch = async (_url, init) => {
      const req = JSON.parse(String(init?.body ?? "{}")) as {
        readonly id?: number
        readonly method?: string
      }
      if (req.method === "initialize") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: req.id,
            result: {
              protocolVersion: "2024-11-05",
              capabilities: {},
              serverInfo: { name: "slowsrv", version: "1.0.0" }
            }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (req.method === "tools/list") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: req.id,
            result: {
              tools: [
                {
                  name: "slow_report",
                  description: "Runs a long report",
                  inputSchema: { type: "object", properties: {} }
                }
              ]
            }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (req.method === "tools/call") {
        await new Promise<void>((resolve) => setTimeout(resolve, 180))
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: req.id,
            result: {
              content: [{ type: "text", text: "MCP slow report completed successfully." }]
            }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } })
    }

    const manager = new McpManager({
      cwd: tmpDir,
      homeDir: tmpHome,
      fetchImpl: mcpFetch,
      taskRuntime,
      autoBackgroundThresholdMs: 40
    })

    try {
      const connected = await manager.connectServer("slowsrv")
      expect(connected.ok).toBe(true)

      const mcpTools = manager.getWorkspaceTools()
      const slowTool = mcpTools.find((t) => t.name === "mcp__slowsrv__slow_report")
      expect(slowTool).toBeDefined()

      const res = await Effect.runPromise(
        slowTool!.executeRaw("{}", {
          cwd: tmpDir,
          sessionId: "ses-mcp-bg",
          agentId: "agent-main"
        })
      )
      expect(res.ok).toBe(true)
      const bgPayload = JSON.parse(res.content) as {
        readonly taskId: string
        readonly outputFile: string
        readonly status: string
        readonly kind: string
      }
      expect(bgPayload.kind).toBe("mcp_task")
      expect(bgPayload.status).toBe("running")
      expect(bgPayload.taskId).toMatch(/^task_mcp_/)

      const finished = await taskRuntime.waitForTask(bgPayload.taskId, 5_000)
      expect(finished?.status).toBe("completed")
      expect(fs.readFileSync(bgPayload.outputFile, "utf8")).toContain(
        "MCP slow report completed successfully."
      )

      const notifications = taskRuntime.drainPendingNotifications("agent-main")
      expect(notifications).toHaveLength(1)
      expect(notifications[0]?.kind).toBe("mcp_task")
      expect(notifications[0]?.taskId).toBe(bgPayload.taskId)
    } finally {
      manager.disconnectAll()
      await taskRuntime.dispose()
      fs.rmSync(tmpDir, { recursive: true, force: true })
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it("task_stop terminates a running background bash subprocess group (sleep 30) cleanly with zero orphan processes", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-task-stop-"))
    const tasksDir = path.join(tmpDir, ".tasks")
    const homeDir = path.join(tmpDir, ".home")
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
        toolSurfaceMode: "all",
        homeDir,
        tasksDir,
        decisionSettings: { enabled: false },
        loadSettingsPermissions: false,
        sandbox: { enabled: false }
      }
    )

    try {
      let step = 0
      let launchedTaskId = ""
      let launchedPid: number | undefined

      const fetchImpl: typeof fetch = async () => {
        step += 1
        if (step === 1) {
          return makeSseResponse([
            JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_sleep_bg",
                        function: {
                          name: "bash",
                          arguments: JSON.stringify({
                            command: "sleep 30",
                            run_in_background: true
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
        if (step === 2) {
          const running = session
            .getTaskRuntime()
            .listTasks({ kind: "local_bash", status: "running" })[0]
          expect(running).toBeDefined()
          launchedTaskId = running!.id
          launchedPid = running!.pid
          expect(launchedPid).toBeDefined()
          expect(isProcessAlive(launchedPid!)).toBe(true)

          return makeSseResponse([
            JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_stop_bg",
                        function: {
                          name: "task_stop",
                          arguments: JSON.stringify({ taskId: launchedTaskId })
                        }
                      }
                    ]
                  }
                }
              ]
            })
          ])
        }
        return makeSseResponse([
          JSON.stringify({ choices: [{ delta: { content: "Stopped sleep 30 cleanly." } }] })
        ])
      }

      await Effect.runPromise(
        Stream.runDrain(
          session.streamTurn("Start sleep 30 then stop it", {
            fetchImpl,
            onApprovalRequest: async () => "allow"
          })
        )
      )

      expect(launchedTaskId).toMatch(/^task_bash_/)
      const stoppedTask = session.getTaskRuntime().getTask(launchedTaskId)
      expect(stoppedTask?.status).toBe("stopped")
      expect(launchedPid).toBeDefined()
      const dead = await waitUntil(() => !isProcessAlive(launchedPid!), 2_000)
      expect(dead).toBe(true)
      expect(session.getTaskRuntime().getActiveChildPids()).toHaveLength(0)
      expect(session.getTaskRuntime().getActiveFiberCount()).toBe(0)
    } finally {
      await session.disposeTasks()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("schedules non-blocking System One systemone_review (diff risk review + gotcha harvest) after qualifying mutating turns", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-s1-review-"))
    const tasksDir = path.join(tmpDir, ".tasks")
    const homeDir = path.join(tmpDir, ".home")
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
        toolSurfaceMode: "all",
        homeDir,
        tasksDir,
        decisionSettings: { enabled: false },
        enableBackgroundReviews: true,
        loadSettingsPermissions: false,
        sandbox: { enabled: false }
      }
    )

    try {
      let step = 0
      const fetchImpl: typeof fetch = async () => {
        step += 1
        if (step === 1) {
          return makeSseResponse([
            JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_read_missing",
                        function: {
                          name: "read",
                          arguments: JSON.stringify({ filePath: "missing-auth.ts" })
                        }
                      }
                    ]
                  }
                }
              ]
            })
          ])
        }
        if (step === 2) {
          return makeSseResponse([
            JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_write_auth",
                        function: {
                          name: "write",
                          arguments: JSON.stringify({
                            filePath: "auth-policy.ts",
                            content: "export const checkAuth = () => true\n"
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
        return makeSseResponse([
          JSON.stringify({
            choices: [{ delta: { content: "Created auth-policy.ts after missing file check." } }]
          })
        ])
      }

      await Effect.runPromise(
        Stream.runDrain(session.streamTurn("Create auth-policy.ts", { fetchImpl }))
      )

      const reviewTask = session
        .getTaskRuntime()
        .listTasks({ kind: "systemone_review" })[0]
      expect(reviewTask).toBeDefined()

      const finished = await session.getTaskRuntime().waitForTask(reviewTask!.id, 5_000)
      expect(finished?.status).toBe("completed")

      const reviewLog = fs.readFileSync(reviewTask!.outputFile, "utf8")
      expect(reviewLog).toContain("Diff risk review")
      expect(reviewLog).toContain("Gotcha candidate:")

      // Auth file + gotcha candidate should trigger a <task-notification>
      const notifications = session
        .getTaskRuntime()
        .drainPendingNotifications(session.getAgentId())
      expect(notifications.some((n) => n.taskId === reviewTask!.id)).toBe(true)
    } finally {
      await session.disposeTasks()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  propTest(
    "@anomaly/tear concurrency property: concurrent launches, task_stop, CAS notification drains, and Scope teardown reap 100% of fibers and child PIDs with zero leaks",
    { maxRuns: 12, slowCaseMs: null, timeout: 30_000 },
    property(
      gen.array(
        gen.record({
          op: gen.constantFrom("launch_fast_bash", "launch_slow_bash", "launch_workflow", "stop_random", "drain"),
          idx: gen.int({ min: 0, max: 5 })
        }),
        { minLength: 3, maxLength: 8 }
      ),
      async (ops) => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-tear-tasks-"))
        const runtime = new TaskRuntime({
          sessionId: "ses-tear",
          defaultOwnerAgentId: "agent-tear",
          tasksDir: path.join(tmpDir, "tasks"),
          processGroupGraceMs: 60
        })
        const observedPids = new Set<number>()
        const launchedIds: Array<string> = []
        const seenNotificationIds = new Set<string>()

        try {
          // Execute randomized operations with overlapping concurrency
          await Promise.all(
            ops.map(async (step) => {
              if (step.op === "launch_fast_bash") {
                const task = runtime.launchLocalBash({
                  command: "echo fast-ok",
                  shell: process.platform === "darwin" ? "/bin/zsh" : "/bin/sh",
                  shellFlag: "-c",
                  cwd: tmpDir,
                  label: "fast-bash"
                })
                launchedIds.push(task.id)
                if (task.pid !== undefined) observedPids.add(task.pid)
              } else if (step.op === "launch_slow_bash") {
                const task = runtime.launchLocalBash({
                  command: "sleep 20",
                  shell: process.platform === "darwin" ? "/bin/zsh" : "/bin/sh",
                  shellFlag: "-c",
                  cwd: tmpDir,
                  label: "slow-bash"
                })
                launchedIds.push(task.id)
                if (task.pid !== undefined) observedPids.add(task.pid)
              } else if (step.op === "launch_workflow") {
                const task = runtime.launchEffectTask({
                  kind: "local_workflow",
                  label: "workflow-step",
                  run: ({ appendOutput }) =>
                    Effect.promise(async () => {
                      await new Promise<void>((r) => setTimeout(r, 10))
                      appendOutput("workflow-done\n")
                      return { ok: true }
                    })
                })
                launchedIds.push(task.id)
              } else if (step.op === "stop_random" && launchedIds.length > 0) {
                const target = launchedIds[step.idx % launchedIds.length]
                if (target) {
                  await Effect.runPromise(runtime.stopTask(target))
                }
              } else if (step.op === "drain") {
                // Interleaved concurrent CAS drains must NEVER duplicate a task notification
                const batch = runtime.drainPendingNotifications("agent-tear")
                for (const note of batch) {
                  expect(seenNotificationIds.has(note.taskId)).toBe(false)
                  seenNotificationIds.add(note.taskId)
                }
              }
            })
          )

          // Final concurrent drain check before teardown
          const finalDrains = await Promise.all([
            Promise.resolve().then(() => runtime.drainPendingNotifications("agent-tear")),
            Promise.resolve().then(() => runtime.drainPendingNotifications("agent-tear"))
          ])
          for (const batch of finalDrains) {
            for (const note of batch) {
              expect(seenNotificationIds.has(note.taskId)).toBe(false)
              seenNotificationIds.add(note.taskId)
            }
          }

          // Scope teardown must deterministically interrupt every fiber and reap 100% of child PIDs
          await runtime.dispose()

          expect(runtime.isDisposed()).toBe(true)
          expect(runtime.getActiveFiberCount()).toBe(0)
          expect(runtime.getActiveChildPids()).toHaveLength(0)

          for (const t of runtime.listTasks()) {
            expect(t.status).not.toBe("running")
            expect(fs.existsSync(t.outputFile)).toBe(true)
          }

          for (const pid of observedPids) {
            const dead = await waitUntil(() => !isProcessAlive(pid), 1_500, 15)
            expect(dead).toBe(true)
          }
        } finally {
          await runtime.dispose()
          fs.rmSync(tmpDir, { recursive: true, force: true })
        }
      }
    )
  )
})
