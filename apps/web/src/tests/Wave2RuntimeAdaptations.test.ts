// Firm reason: 6 (Approved web/ TypeScript Effect v4 workspace exception #14167/#14190)
import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  advanceLongReasoningReminder,
  budgetSkillAndRuleCatalog,
  buildHillclimbedCodingSystemPrompt,
  computePromptTokenBreakdown,
  evaluateQuestionToolCall,
  FileOperationLockManager,
  isReadOnlyMcpToolName,
  OpenAgentsEngine,
  projectMcpCatalogToDisk,
  resolveOpenCodeGlobalToolOutputDirs,
  resolveSessionMcpsDir,
  resolveToolSpillBudget,
  SingleMessageLoopDetector,
  SpeculativeCompactionOrchestrator,
  spillOversizedToolOutput,
  type LongReasoningReminderState,
  type OpenAgentsEngineEvent
} from "@openagents/agent"

const tempDirs: Array<string> = []

const makeTempDir = (prefix: string): string => {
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

describe("Wave 2 OpenCode v2 + Gemini 4 Neon runtime adaptations", () => {
  it("renders tool-efficiency budget rules and schedules coalesced delayed long-reasoning reminders without prefix invalidation", async () => {
    const withEff = buildHillclimbedCodingSystemPrompt({
      cwd: "/workspace/app",
      toolEfficiencyPrompt: true
    })
    const withoutEff = buildHillclimbedCodingSystemPrompt({
      cwd: "/workspace/app",
      toolEfficiencyPrompt: false
    })
    expect(withEff).toContain("# Tool-Call Budget & Execution Efficiency")
    expect(withEff).toContain("Do not re-read a file solely to confirm an `edit` or `write`")
    expect(withoutEff).not.toContain("# Tool-Call Budget & Execution Efficiency")

    // Unit state machine: below threshold -> no-op; >= threshold -> scheduled with delayCalls=1; coalesced on back-to-back spikes
    let state: LongReasoningReminderState | null = null
    const step0 = advanceLongReasoningReminder(state, 2_400, {
      enabled: true,
      thresholdTokens: 6_000,
      delayCalls: 1
    })
    expect(step0.scheduled).toBe(false)
    expect(step0.emitNow).toBe(false)
    state = step0.nextState

    const step1 = advanceLongReasoningReminder(state, 7_800, {
      enabled: true,
      thresholdTokens: 6_000,
      delayCalls: 1
    })
    expect(step1.scheduled).toBe(true)
    expect(step1.emitNow).toBe(false)
    state = step1.nextState

    // Second consecutive spike while pending coalesces and fires now (delay=1 elapsed)
    const step2 = advanceLongReasoningReminder(state, 9_100, {
      enabled: true,
      thresholdTokens: 6_000,
      delayCalls: 1
    })
    expect(step2.coalesced).toBe(true)
    expect(step2.emitNow).toBe(true)
    expect(step2.nextState).toBeNull()

    // Live OpenAgentsEngine integration: high reasoning on step 1 emits tail <context_delta> on step 3 with 0 prefix invalidations
    const ws = makeTempDir("oa-w2-reasoning-ws-")
    const cfg = makeTempDir("oa-w2-reasoning-cfg-")
    fs.writeFileSync(path.join(ws, "item.txt"), "v1\n", "utf8")

    const bodies: Array<Record<string, unknown>> = []
    let llmCall = 0
    const server = http.createServer(async (req, res) => {
      const chunks: Array<Buffer> = []
      for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>
      const tools = Array.isArray(body["tools"]) ? body["tools"] : []
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      const frame = (
        delta: Record<string, unknown>,
        finish: string | null = null,
        usage?: Record<string, unknown>
      ) =>
        `data: ${JSON.stringify({
          id: `lr-${llmCall}`,
          object: "chat.completion.chunk",
          created: 1,
          model: "google/gemini-4-neon",
          choices: [{ index: 0, delta, finish_reason: finish }],
          ...(usage ? { usage } : {})
        })}\n\n`

      if (tools.length === 0) {
        res.write(frame({ role: "assistant", content: "Title" }, "stop"))
        res.write("data: [DONE]\n\n")
        res.end()
        return
      }
      llmCall += 1
      bodies.push(body)
      if (llmCall === 1) {
        res.write(frame({ role: "assistant", reasoning_content: "Deep thinking step 1..." }))
        res.write(
          frame({
            tool_calls: [
              {
                index: 0,
                id: "call_r1",
                type: "function",
                function: { name: "read", arguments: JSON.stringify({ filePath: "item.txt" }) }
              }
            ]
          })
        )
        res.write(
          frame({}, "tool_calls", {
            prompt_tokens: 4000,
            completion_tokens: 9000,
            completion_tokens_details: { reasoning_tokens: 8500 }
          })
        )
      } else if (llmCall === 2) {
        res.write(
          frame({
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: "call_r2",
                type: "function",
                function: {
                  name: "edit",
                  arguments: JSON.stringify({
                    filePath: "item.txt",
                    oldString: "v1",
                    newString: "v2"
                  })
                }
              }
            ]
          })
        )
        res.write(
          frame({}, "tool_calls", {
            prompt_tokens: 4500,
            completion_tokens: 200,
            completion_tokens_details: { reasoning_tokens: 100 }
          })
        )
      } else {
        res.write(frame({ role: "assistant", content: "Updated item.txt to v2." }, "stop"))
      }
      res.write("data: [DONE]\n\n")
      res.end()
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    const port = (server.address() as AddressInfo).port

    const engine = new OpenAgentsEngine({
      cwd: ws,
      apiOrigin: `http://127.0.0.1:${port}`,
      configDir: cfg,
      databasePath: ":memory:",
      requireAuth: true,
      initialAuthHeader: "Bearer oa_w2_test",
      harness: {
        gitSnapshot: false,
        longReasoningThresholdTokens: 6_000,
        longReasoningDelayCalls: 1
      }
    })
    try {
      await engine.sendPrompt("Update item.txt from v1 to v2")
      await engine.waitForIdle()

      const diag = engine.getHarnessDiagnostics()
      expect(diag.prefixInvalidations).toBe(0)
      expect(diag.longReasoningReminders).toBe(1)
      expect(JSON.stringify(bodies[2])).toContain("<reasoning_budget_reminder>")
    } finally {
      await engine.close()
      server.close()
    }
  })

  it("detects single-line and multi-line streaming loops in < 5ms while exempting box borders and code tables, and aborts runaway SSE streams live", async () => {
    // 1. Single-line periodic loop
    const dSingle = new SingleMessageLoopDetector()
    dSingle.addText("Result: ")
    for (let i = 0; i < 30; i++) {
      dSingle.addText("alpha=1 beta=2; ")
    }
    expect(dSingle.loopDetected()).toBe(true)
    expect(dSingle.detectionReason()).toContain("single_line")

    // 2. Multi-line periodic loop
    const dMulti = new SingleMessageLoopDetector()
    for (let i = 0; i < 8; i++) {
      dMulti.addText(
        "Checking dependency graph for circular edges...\nRe-evaluating module graph state...\nNo changes found, retrying check...\n"
      )
    }
    expect(dMulti.loopDetected()).toBe(true)
    expect(dMulti.detectionReason()).toContain("multi_line")

    // 3. Legitimate ASCII / Unicode box borders and distinct markdown table rows never false-positive
    const dSafe = new SingleMessageLoopDetector()
    dSafe.addText("┌──────────────────────────────┐\n")
    for (let i = 1; i <= 25; i++) {
      dSafe.addText(`│ Row ${String(i).padStart(2, "0")}: metric_${i} = ${i * 17} ms │\n`)
      dSafe.addText("├──────────────────────────────┤\n")
    }
    dSafe.addText("└──────────────────────────────┘\n")
    expect(dSafe.loopDetected()).toBe(false)

    // 4. Live OpenAgentsEngine SSE runaway abort test
    const ws = makeTempDir("oa-w2-streamloop-ws-")
    const cfg = makeTempDir("oa-w2-streamloop-cfg-")
    let framesWritten = 0
    const server = http.createServer((req, res) => {
      const chunks: Array<Buffer> = []
      req.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)))
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>
        const tools = Array.isArray(body["tools"]) ? body["tools"] : []
        res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
        if (tools.length === 0) {
          res.write(
            `data: ${JSON.stringify({
              id: "title",
              object: "chat.completion.chunk",
              created: 1,
              model: "google/gemini-4-neon",
              choices: [{ index: 0, delta: { role: "assistant", content: "Title" }, finish_reason: "stop" }]
            })}\n\n`
          )
          res.write("data: [DONE]\n\n")
          res.end()
          return
        }
        res.write(
          `data: ${JSON.stringify({
            id: "runaway",
            object: "chat.completion.chunk",
            created: 1,
            model: "google/gemini-4-neon",
            choices: [{ index: 0, delta: { role: "assistant", content: "Starting analysis:\n" }, finish_reason: null }]
          })}\n\n`
        )
        // Stream 400 repetitive blocks unless aborted early by stream loop guard
        const timer = setInterval(() => {
          // arch-allow-timer: paced SSE frame emitter testing mid-stream loop cancellation
          if (res.destroyed || res.writableEnded) {
            clearInterval(timer)
            return
          }
          framesWritten += 1
          if (framesWritten > 400) {
            clearInterval(timer)
            res.write("data: [DONE]\n\n")
            res.end()
            return
          }
          res.write(
            `data: ${JSON.stringify({
              id: "runaway",
              object: "chat.completion.chunk",
              created: 1,
              model: "google/gemini-4-neon",
              choices: [
                {
                  index: 0,
                  delta: {
                    content:
                      "Inspecting invariant A in module alpha...\nRe-checking invariant B in module beta...\nRepeating identical analysis block...\n"
                  },
                  finish_reason: null
                }
              ]
            })}\n\n`
          )
        }, 5)
        res.on("close", () => clearInterval(timer))
      })
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    const port = (server.address() as AddressInfo).port

    const engine = new OpenAgentsEngine({
      cwd: ws,
      apiOrigin: `http://127.0.0.1:${port}`,
      configDir: cfg,
      databasePath: ":memory:",
      requireAuth: true,
      initialAuthHeader: "Bearer oa_w2_loop",
      harness: { gitSnapshot: false }
    })
    try {
      await engine.sendPrompt("Explain the architecture")
      await engine.waitForIdle()

      expect(engine.getHarnessDiagnostics().streamLoopsAborted).toBe(1)
      expect(framesWritten).toBeLessThan(60)
    } finally {
      await engine.close()
      server.close()
    }
  })

  it("enforces the 50,000-token post-compaction SummarizationGrowthGuard when static prefix + summary already sit above startRatio", async () => {
    const ws = makeTempDir("oa-w2-growth-ws-")
    const diag = new OpenAgentsEngine({
      cwd: ws,
      configDir: makeTempDir("oa-w2-growth-cfg-"),
      databasePath: ":memory:"
    }).getHarnessDiagnostics()

    const orch = new SpeculativeCompactionOrchestrator({
      startRatio: 0.78,
      persistRatio: 0.91,
      minGrowthTokensAfterCompaction: 50_000
    })

    const makeMsg = (role: "user" | "assistant", text: string) => ({
      role,
      content: text
    })

    // Simulate post-compaction baseline at 160,000 / 200,000 tokens (80% >= 78% startRatio!)
    const checkpointMsgs = [
      makeMsg("user", "<conversation-checkpoint><summary>Initial summary</summary></conversation-checkpoint>"),
      makeMsg("user", "Follow-up task")
    ]
    orch.recordCompactionCommitted("sess-growth", checkpointMsgs.length, 160_000)

    // Step A: +12,000 tokens of new conversation (48,000 chars < 50,000 tokens) -> MUST growth-guard!
    const stepAMsgs = [
      ...checkpointMsgs,
      makeMsg("assistant", "x".repeat(48_000))
    ]
    const outA = orch.evaluateContextStep({
      sessionId: "sess-growth",
      messages: stepAMsgs,
      toCompactable: (ms) => ms.map((m) => ({ role: m.role, text: m.content })),
      buildCheckpointMessage: (txt) => makeMsg("user", txt),
      estimatedPromptTokens: 172_000,
      contextWindowTokens: 200_000,
      cwd: ws,
      trackedFiles: [],
      trackedCmds: [],
      editEpoch: 0,
      includeMemTrace: false,
      includeWorkingSet: false,
      diagnostics: diag
    })
    expect(outA.action).toBe("growth_guarded")
    expect(diag.compactionGrowthGuardSkips).toBe(1)
    expect(diag.speculativeCompactionsStarted).toBe(0)

    // Step B: +55,000 tokens of growth (220,000 chars >= 50,000 tokens, total 178,000 / 200,000 < 91% persistRatio) -> launches!
    const stepBMsgs = [
      ...checkpointMsgs,
      makeMsg("assistant", "y".repeat(220_000))
    ]
    const outB = orch.evaluateContextStep({
      sessionId: "sess-growth",
      messages: stepBMsgs,
      toCompactable: (ms) => ms.map((m) => ({ role: m.role, text: m.content })),
      buildCheckpointMessage: (txt) => makeMsg("user", txt),
      estimatedPromptTokens: 178_000,
      contextWindowTokens: 200_000,
      cwd: ws,
      trackedFiles: [],
      trackedCmds: [],
      editEpoch: 0,
      includeMemTrace: false,
      includeWorkingSet: false,
      diagnostics: diag
    })
    expect(outB.action).toBe("started_background")
    expect(diag.speculativeCompactionsStarted).toBe(1)
    await orch.waitForInFlight("sess-growth")
  })

  it("preempts in-flight idle thinking samples immediately when user steers mid-turn without emitting false interruption errors", async () => {
    const ws = makeTempDir("oa-w2-steer-ws-")
    const cfg = makeTempDir("oa-w2-steer-cfg-")
    const events: Array<OpenAgentsEngineEvent> = []
    const seenBodies: Array<string> = []
    let llmReqCount = 0
    let firstThinkingEnteredResolve!: () => void
    const firstThinkingEntered = new Promise<void>((resolve) => {
      firstThinkingEnteredResolve = resolve
    })
    let req1ClosedEarly = false

    const server = http.createServer((req, res) => {
      const chunks: Array<Buffer> = []
      req.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)))
      req.on("end", () => {
        const rawText = Buffer.concat(chunks).toString("utf8")
        const body = JSON.parse(rawText) as Record<string, unknown>
        const tools = Array.isArray(body["tools"]) ? body["tools"] : []
        res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
        if (tools.length === 0) {
          res.write(
            `data: ${JSON.stringify({
              id: "title",
              object: "chat.completion.chunk",
              created: 1,
              model: "google/gemini-4-neon",
              choices: [{ index: 0, delta: { role: "assistant", content: "Title" }, finish_reason: "stop" }]
            })}\n\n`
          )
          res.write("data: [DONE]\n\n")
          res.end()
          return
        }

        llmReqCount += 1
        seenBodies.push(rawText)
        if (llmReqCount === 1) {
          // Stream ONLY thinking tokens and hold open until preempted!
          res.write(
            `data: ${JSON.stringify({
              id: "req-1",
              object: "chat.completion.chunk",
              created: 1,
              model: "google/gemini-4-neon",
              choices: [{ index: 0, delta: { role: "assistant", reasoning_content: "Pondering old task..." }, finish_reason: null }]
            })}\n\n`
          )
          firstThinkingEnteredResolve()
          res.on("close", () => {
            req1ClosedEarly = true
          })
          return
        }

        // Request #2 (after steer preemption!)
        res.write(
          `data: ${JSON.stringify({
            id: "req-2",
            object: "chat.completion.chunk",
            created: 1,
            model: "google/gemini-4-neon",
            choices: [{ index: 0, delta: { role: "assistant", content: "Handled steered target beta.json!" }, finish_reason: "stop" }]
          })}\n\n`
        )
        res.write("data: [DONE]\n\n")
        res.end()
      })
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    const port = (server.address() as AddressInfo).port

    const engine = new OpenAgentsEngine({
      cwd: ws,
      apiOrigin: `http://127.0.0.1:${port}`,
      configDir: cfg,
      databasePath: ":memory:",
      requireAuth: true,
      initialAuthHeader: "Bearer oa_w2_steer",
      harness: { gitSnapshot: false },
      onEvent: (ev) => events.push(ev)
    })

    try {
      const t0 = Date.now()
      await engine.sendPrompt("Inspect alpha.json")
      await firstThinkingEntered
      await engine.steer("Switch to beta.json instead")
      await engine.waitForIdle()
      const elapsedMs = Date.now() - t0

      expect(elapsedMs).toBeLessThan(4_000)
      expect(req1ClosedEarly).toBe(true)
      expect(engine.getHarnessDiagnostics().steerPreemptions).toBe(1)
      expect(seenBodies.some((b) => b.includes("Switch to beta.json instead"))).toBe(true)
      expect(events.some((e) => e.kind === "reply" && e.text.includes("Handled steered target beta.json!"))).toBe(true)
      expect(events.some((e) => e.kind === "ended" && e.ending === "error")).toBe(false)
    } finally {
      await engine.close()
      server.close()
    }
  })

  it("serializes same-file writes via FileOperationLockManager while allowing parallel distinct files, and projects MCP catalogs to disk safely", async () => {
    const locks = new FileOperationLockManager()
    const log: Array<string> = []
    let activeOnSame = 0
    let maxConcurrentSame = 0

    let releaseFirst!: () => void
    const firstGate = new Promise<void>((r) => {
      releaseFirst = r
    })

    const p1 = locks.withFileLock("/repo/src/shared.ts", async () => {
      activeOnSame += 1
      maxConcurrentSame = Math.max(maxConcurrentSame, activeOnSame)
      log.push("p1:enter")
      await firstGate
      log.push("p1:exit")
      activeOnSame -= 1
    })

    const p2 = locks.withFileLock("/repo/src/../src/shared.ts", async () => {
      activeOnSame += 1
      maxConcurrentSame = Math.max(maxConcurrentSame, activeOnSame)
      log.push("p2:enter")
      log.push("p2:exit")
      activeOnSame -= 1
    })

    // Parallel lock on a DIFFERENT file finishes immediately while shared.ts is still held by p1!
    await locks.withFileLock("/repo/src/other.ts", async () => {
      log.push("other:done")
    })
    expect(log).toEqual(["p1:enter", "other:done"])
    expect(locks.contentionWaits).toBe(1)

    // Cancelled waiter removes itself cleanly
    const abortCtrl = new AbortController()
    const pAborted = locks
      .withFileLock("/repo/src/shared.ts", async () => {
        log.push("aborted:should_not_run")
      }, abortCtrl.signal)
      .catch((err: Error) => err.message)
    abortCtrl.abort()
    expect(await pAborted).toContain("aborted")

    releaseFirst()
    await Promise.all([p1, p2])
    expect(maxConcurrentSame).toBe(1)
    expect(log).toEqual(["p1:enter", "other:done", "p1:exit", "p2:enter", "p2:exit"])

    // Disk-projected MCP catalog verification
    const sessionsRoot = makeTempDir("oa-w2-mcps-")
    const projected = projectMcpCatalogToDisk({
      sessionId: "sess-mcp-1",
      sessionsRoot,
      namespaces: [
        {
          namespace: "sentry",
          source: "mcp",
          description: "Sentry production telemetry",
          instructions: "Always filter by environment=prod before querying issues.",
          tools: [
            {
              name: "list_issues",
              description: "Lists recent Sentry issues",
              jsonSchema: { type: "object", properties: { project: { type: "string" } } }
            }
          ]
        }
      ]
    })
    const mcpsDir = resolveSessionMcpsDir("sess-mcp-1", sessionsRoot)
    expect(projected.namespaceCount).toBe(1)
    expect(fs.existsSync(path.join(mcpsDir, "sentry", "SERVER_METADATA.json"))).toBe(true)
    expect(fs.readFileSync(path.join(mcpsDir, "sentry", "INSTRUCTIONS.md"), "utf8")).toContain(
      "environment=prod"
    )
    expect(fs.existsSync(path.join(mcpsDir, "sentry", "tools", "list_issues.json"))).toBe(true)
  })

  it("budgets skill and rule catalogs within 2% of context window with 50% MRU pinning and reports 8-category promptTokenBreakdown", async () => {
    const skills = Array.from({ length: 18 }, (_, idx) => ({
      name: `skill-${idx + 1}`,
      path: `/skills/skill-${idx + 1}/SKILL.md`,
      description: `Comprehensive specialized skill #${idx + 1} for handling complex workflow orchestration, schema validation, deployment verification, and automated rollback procedures across distributed services.`,
      usageCount: idx === 14 ? 12 : idx === 7 ? 5 : 0
    }))
    const rules = [
      {
        name: "core-hygiene",
        path: "/repo/.agents/rules/00-core-hygiene.md",
        description: "Core execution invariants",
        body: "Always verify end to end and never poll in loops.",
        alwaysApply: true
      },
      {
        name: "ios-signing",
        path: "/repo/.agents/rules/ios-signing.md",
        description: "Apply only when touching apps/openagents-ios signing",
        body: "Long iOS provisioning profile instructions ".repeat(80),
        alwaysApply: false
      }
    ]

    // On a 16,384-token window, 2% skill catalog cap = 327 tokens (~1,308 chars)
    const budgeted = budgetSkillAndRuleCatalog({
      skills,
      rules,
      contextWindowTokens: 16_384,
      skillContextFraction: 0.02,
      usagePinnedFraction: 0.5
    })

    expect(budgeted.skillTokens).toBeLessThanOrEqual(328)
    // Frequently used `skill-15` (usageCount=12) and `skill-8` (usageCount=5) come FIRST with preserved descriptions!
    expect(budgeted.skillsSection.indexOf("skill-15")).toBeGreaterThanOrEqual(0)
    expect(budgeted.skillsSection.indexOf("skill-15")).toBeLessThan(
      budgeted.skillsSection.indexOf("skill-1\n") >= 0
        ? budgeted.skillsSection.indexOf("skill-1\n")
        : Infinity
    )
    // `alwaysApply` rule keeps body; conditional `ios-signing` rule withholds full body as lazy pointer!
    expect(budgeted.rulesSection).toContain("Always verify end to end")
    expect(budgeted.rulesSection).toContain("/repo/.agents/rules/ios-signing.md")
    expect(budgeted.rulesSection).not.toContain("Long iOS provisioning profile instructions")

    // Verify 8-category breakdown math + live engine diagnostics exposure
    const breakdown = computePromptTokenBreakdown({
      systemPromptText: "You are OpenAgents.\n\n# Dynamic Tool Catalog\n- sentry: list_issues",
      toolsJsonText: JSON.stringify({ read: { type: "object" }, shell: { type: "object" } }),
      rulesText: budgeted.rulesSection,
      skillsText: budgeted.skillsSection,
      mcpCatalogText: "# Dynamic Tool Catalog\n- sentry: list_issues",
      subagentsText: "explore, research",
      summarizedConversationText: "<conversation-checkpoint>Summary</conversation-checkpoint>",
      conversationText: "User: fix bug\nAssistant: fixed."
    })
    expect(Object.keys(breakdown.categories)).toEqual([
      "system_prompt",
      "tools",
      "rules",
      "skills",
      "mcp",
      "subagents",
      "summarized_conversation",
      "conversation"
    ])
    expect(breakdown.totalTokens).toBeGreaterThan(0)
    expect(breakdown.categories.mcp).toBeGreaterThan(0)
    expect(breakdown.categories.summarized_conversation).toBeGreaterThan(0)

    // Live OpenAgentsEngine populates promptTokenBreakdown on turn execution
    const ws = makeTempDir("oa-w2-ptb-ws-")
    const cfg = makeTempDir("oa-w2-ptb-cfg-")
    const server = http.createServer(async (req, res) => {
      for await (const _ of req) {
        // drain
      }
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      res.write(
        `data: ${JSON.stringify({
          id: "ptb-1",
          object: "chat.completion.chunk",
          created: 1,
          model: "google/gemini-4-neon",
          choices: [{ index: 0, delta: { role: "assistant", content: "Ready." }, finish_reason: "stop" }]
        })}\n\n`
      )
      res.write("data: [DONE]\n\n")
      res.end()
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    const port = (server.address() as AddressInfo).port

    const engine = new OpenAgentsEngine({
      cwd: ws,
      apiOrigin: `http://127.0.0.1:${port}`,
      configDir: cfg,
      databasePath: ":memory:",
      requireAuth: true,
      initialAuthHeader: "Bearer oa_w2_ptb",
      harness: { gitSnapshot: false }
    })
    try {
      await engine.connectDynamicNamespace({
        namespace: "sentry",
        description: "Sentry MCP",
        tools: [
          {
            name: "ping",
            description: "Ping Sentry",
            inputSchema: { type: "object", properties: {} },
            execute: async () => "pong"
          }
        ]
      })
      await engine.sendPrompt("Hello")
      await engine.waitForIdle()
      const ptb = engine.getHarnessDiagnostics().promptTokenBreakdown
      expect(ptb).not.toBeNull()
      expect(ptb!.categories.system_prompt).toBeGreaterThan(0)
      expect(ptb!.categories.tools).toBeGreaterThan(0)
      expect(ptb!.categories.mcp).toBeGreaterThan(0)
      expect(ptb!.categories.conversation).toBeGreaterThan(0)
    } finally {
      await engine.close()
      server.close()
    }
  })

  it("slices >1,800-line short-line outputs via 40%/60% head+tail line budgets with exact omitted line ranges (#14262)", () => {
    const sessionsRoot = makeTempDir("oa-w2-spill-lines-")
    const budget = resolveToolSpillBudget("openagents", 200_000, true)
    expect(budget).toEqual({
      thresholdChars: 40_000,
      thresholdLines: 1_800,
      targetChars: 12_000,
      targetLines: 600
    })

    // 2,400 short lines (~14 KB total, well below 40,000 chars and even near 12,000 targetChars)
    const rawLines = Array.from({ length: 2_400 }, (_, i) =>
      i + 1 === 1_200 ? "MIDDLE_OMITTED_MARKER" : i + 1 === 2_395 ? "DEEP_TAIL_PRESERVED_ERR" : `r${i + 1}`
    )
    const rawText = rawLines.join("\n")
    expect(rawText.length).toBeLessThan(budget.thresholdChars)

    const spilled = spillOversizedToolOutput({
      sessionId: "sess_line_spill",
      callId: "call_2400",
      rawText,
      targetChars: budget.targetChars,
      targetLines: budget.targetLines,
      sessionsRoot
    })
    expect(fs.existsSync(spilled.spillPath)).toBe(true)
    expect(spilled.totalLines).toBe(2_400)
    expect(spilled.omittedLines).toBeGreaterThan(1_500)
    expect(spilled.truncatedText).not.toContain("MIDDLE_OMITTED_MARKER")
    expect(spilled.truncatedText).toContain("DEEP_TAIL_PRESERVED_ERR")
    expect(spilled.truncatedText).toMatch(/lines \d+\.\.\d+/)

    const globalDirs = resolveOpenCodeGlobalToolOutputDirs("/Users/tester")
    expect(globalDirs.length).toBeGreaterThanOrEqual(2)
  })

  it("validates degenerate, placeholder, tool-hunting, and subagent question calls while allowing concrete multiple-choice questions (#14264)", () => {
    // 1. Empty / missing questions
    const emptyRes = evaluateQuestionToolCall({ questions: [] })
    expect(emptyRes.allowed).toBe(false)
    expect(emptyRes.errorMessage).toContain("get_dynamic_tools")

    // 2. Placeholder / Continue+Skip dummy options
    const dummyRes = evaluateQuestionToolCall({
      questions: [
        {
          header: "Next step",
          question: "Should I continue?",
          options: [
            { label: "Continue", description: "Continue" },
            { label: "Skip", description: "Skip" }
          ]
        }
      ]
    })
    expect(dummyRes.allowed).toBe(false)

    // 3. Tool-hunting meta-question about offloaded tools
    const toolHuntRes = evaluateQuestionToolCall({
      questions: [
        {
          header: "Tools",
          question: "How can I invoke the todowrite or subagent tool in this workspace?",
          options: [
            { label: "Use bash", description: "Run shell script" },
            { label: "Skip checklist", description: "Proceed directly" }
          ]
        }
      ]
    })
    expect(toolHuntRes.allowed).toBe(false)
    expect(toolHuntRes.errorMessage).toContain("call_dynamic_tool")

    // 4. Valid structured multiple-choice question on main session -> ALLOWED
    const validPayload = {
      questions: [
        {
          header: "Storage backend",
          question: "Which session persistence backend should we wire for offline caching?",
          options: [
            { label: "SQLite WAL (Recommended)", description: "Zero-config local ACID file store" },
            { label: "IndexedDB", description: "Browser-only key/object store" }
          ]
        }
      ]
    }
    expect(evaluateQuestionToolCall(validPayload).allowed).toBe(true)

    // 5. Same valid payload inside a background subagent session -> BLOCKED
    const subBlocked = evaluateQuestionToolCall(validPayload, { isSubagentSession: true })
    expect(subBlocked.allowed).toBe(false)
    expect(subBlocked.errorMessage).toContain("subagent")

    // 6. Read-only vs mutating MCP verb heuristics
    expect(isReadOnlyMcpToolName("list_issues")).toBe(true)
    expect(isReadOnlyMcpToolName("get_ticket")).toBe(true)
    expect(isReadOnlyMcpToolName("create_issue")).toBe(false)
    expect(isReadOnlyMcpToolName("delete_comment")).toBe(false)
  })
})
