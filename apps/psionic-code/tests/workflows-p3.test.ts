import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import { describe, expect, it } from "vitest"
import {
  ChatSession,
  ChatTurnEvent,
  WORKFLOW_AUTHORING_SKILL_NAME,
  WORKFLOW_SCRIPT_MODIFIED_ERROR,
  WORKFLOW_TOOL_DESCRIPTION,
  WORKFLOW_TOOL_NAME,
  WorkflowJournalRecordSchema,
  createDefaultWorkspaceTools,
  discoverAllSkills,
  inspectWorkflowRun,
  listWorkflowRuns,
  parseWorkflowPhaseProgressDetail,
  readWorkflowJournal,
  runWorkflowScript,
  type ChatEndpoint,
  type NormalizedWorkflowAgentSpec,
  type WorkflowPhaseProgressEvent
} from "../src/index.ts"
import { HeadlessNdjsonEvent, runHeadlessPrompt } from "../src/modes/headless.ts"

const mockEndpoint: ChatEndpoint = {
  provider: "mock-local",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:9999/v1",
  model: "test-model"
}

function makeSseResponse(
  chunks: ReadonlyArray<string>,
  usage?: { readonly prompt_tokens: number; readonly completion_tokens: number }
): Response {
  const all = [
    ...chunks,
    ...(usage
      ? [
          JSON.stringify({
            choices: [],
            usage
          })
        ]
      : [])
  ]
  const payload = [...all.map((c) => `data: ${c}\n\n`), "data: [DONE]\n\n"].join("")
  return new Response(payload, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

function makeTempDirs(prefix: string): {
  readonly cwd: string
  readonly homeDir: string
  readonly workflowsDir: string
  readonly cleanup: () => void
} {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  const cwd = path.join(base, "workspace")
  const homeDir = path.join(base, "home")
  const workflowsDir = path.join(homeDir, ".openagents", "psionic-code", "workflows")
  fs.mkdirSync(cwd, { recursive: true })
  fs.mkdirSync(homeDir, { recursive: true })
  return {
    cwd,
    homeDir,
    workflowsDir,
    cleanup: () => {
      fs.rmSync(base, { recursive: true, force: true })
    }
  }
}

describe("P3 Workflows (#14767) — Deterministic Replayable Multi-Agent Workflows", () => {
  it("executes multi-phase TS workflow with phase, bounded parallel + staggerMs, and pipeline, journaling every record", async () => {
    const { workflowsDir, cleanup } = makeTempDirs("psionic-wf-multi-")
    try {
      let active = 0
      let peakActive = 0
      const parallelLaunchTimes: Array<number> = []
      const invokedSpecs: Array<NormalizedWorkflowAgentSpec> = []
      const phaseEvents: Array<WorkflowPhaseProgressEvent> = []
      const progressLines: Array<string> = []

      const script = `
const items: Array<string> = input.items;

const parallelResults = await phase("fanout", async () => {
  log("starting fanout for", items.length, "items");
  return await parallel(
    items.map((item: string) => () =>
      agent({
        key: "scan:" + item,
        subagentType: "explore",
        prompt: "Scan " + item
      })
    ),
    { concurrency: 2, staggerMs: 35 }
  );
});

const combined = await phase("reduce", async () => {
  return await pipeline(
    [
      (seed: Array<string>) =>
        agent({
          key: "stage-1",
          subagentType: "plan",
          prompt: "Draft synthesis",
          input: seed
        }),
      (prev: { readonly output: string }) =>
        agent({
          key: "stage-2",
          subagentType: "verify",
          prompt: "Verify synthesis",
          input: prev.output
        })
    ],
    parallelResults.map((r: { readonly output: string }) => r.output)
  );
});

return {
  scanned: parallelResults.map((r: { readonly output: string }) => r.output),
  final: combined.output
};
`

      const result = await Effect.runPromise(
        runWorkflowScript(
          {
            script,
            label: "multi-phase-check",
            input: { items: ["a.ts", "b.ts", "c.ts", "d.ts"] },
            workflowsDir
          },
          {
            onPhaseEvent: (ev) => phaseEvents.push(ev),
            onProgress: (detail) => progressLines.push(detail),
            runAgentStep: (spec) =>
              Effect.promise(async () => {
                invokedSpecs.push(spec)
                if (spec.stepKey.startsWith("scan:")) {
                  parallelLaunchTimes.push(Date.now())
                  active += 1
                  peakActive = Math.max(peakActive, active)
                  await new Promise((r) => setTimeout(r, 60))
                  active -= 1
                }
                return {
                  ok: true,
                  output: `done:${spec.stepKey}`,
                  tokensUsed: 120,
                  estimatedCostUsd: 0.001,
                  durationMs: 15,
                  model: "test-model"
                }
              })
          }
        )
      )

      expect(result.ok).toBe(true)
      expect(result.status).toBe("completed")
      expect(result.runId).toMatch(/^wf_/)
      expect(result.stepsExecuted).toBe(6)
      expect(result.stepsReplayed).toBe(0)
      expect(result.totalTokensUsed).toBe(720)
      expect(result.phases).toEqual(["fanout", "reduce"])
      expect(result.value).toEqual({
        scanned: ["done:scan:a.ts", "done:scan:b.ts", "done:scan:c.ts", "done:scan:d.ts"],
        final: "done:stage-2"
      })

      // Bounded concurrency (<= 2, reached 2)
      expect(peakActive).toBe(2)

      // Prefix-cache stagger spacing between consecutive launches
      expect(parallelLaunchTimes).toHaveLength(4)
      expect(parallelLaunchTimes[1]! - parallelLaunchTimes[0]!).toBeGreaterThanOrEqual(25)

      // Pipeline passed stage-1 output into stage-2 input
      const stage2Spec = invokedSpecs.find((s) => s.stepKey === "stage-2")
      expect(stage2Spec?.prompt).toContain("done:stage-1")

      // Live phase progress events fired cleanly
      expect(phaseEvents.map((e) => `${e.phase}:${e.status}`)).toEqual([
        "fanout:started",
        "fanout:completed",
        "reduce:started",
        "reduce:completed"
      ])
      expect(
        progressLines.some((l) => parseWorkflowPhaseProgressDetail(l)?.phase === "fanout")
      ).toBe(true)

      // Journal on disk validates cleanly against Effect Schema
      const journal = readWorkflowJournal(result.journalPath)
      expect(journal.ok).toBe(true)
      if (journal.ok) {
        for (const rec of journal.records) {
          expect(() => Schema.decodeUnknownSync(WorkflowJournalRecordSchema)(rec)).not.toThrow()
        }
        expect(journal.records[0]?.type).toBe("run_start")
        expect(journal.records.at(-1)?.type).toBe("run_end")
        const agentRecords = journal.records.filter((r) => r.type === "agent_step")
        expect(agentRecords).toHaveLength(6)
        expect(agentRecords.every((r) => r.type === "agent_step" && r.status === "completed")).toBe(
          true
        )
      }
    } finally {
      cleanup()
    }
  })

  it("resumes mid-run failure with 0 duplicate model calls for completed steps and fails closed on scriptSha256 mismatch", async () => {
    const { workflowsDir, cleanup } = makeTempDirs("psionic-wf-resume-")
    try {
      const script = `
const first = await phase("p1", () =>
  agent({ key: "step-1", subagentType: "explore", prompt: "Analyze module A" })
);
const second = await phase("p2", () =>
  agent({ key: "step-2", subagentType: "plan", prompt: "Plan fix for " + first.output })
);
return { first: first.output, second: second.output, firstReplayed: first.replayed, secondReplayed: second.replayed };
`

      let step1Calls = 0
      let step2Calls = 0
      let shouldFailStep2 = true

      const runAgentStep = (spec: NormalizedWorkflowAgentSpec) =>
        Effect.sync(() => {
          if (spec.stepKey === "step-1") {
            step1Calls += 1
            return { ok: true, output: "analysis-v1", tokensUsed: 200, estimatedCostUsd: 0.002 }
          }
          step2Calls += 1
          if (shouldFailStep2) {
            return {
              ok: false,
              output: "",
              error: "simulated transient provider outage",
              tokensUsed: 50,
              estimatedCostUsd: 0.0005
            }
          }
          return {
            ok: true,
            output: `plan-for-${spec.prompt.includes("analysis-v1") ? "analysis-v1" : "other"}`,
            tokensUsed: 180,
            estimatedCostUsd: 0.0018
          }
        })

      // Run 1: step-1 succeeds & journals, step-2 fails
      const run1 = await Effect.runPromise(
        runWorkflowScript({ script, label: "resumable", workflowsDir }, { runAgentStep })
      )
      expect(run1.ok).toBe(false)
      expect(run1.status).toBe("failed")
      expect(step1Calls).toBe(1)
      expect(step2Calls).toBe(1)

      // Attempt resume with MODIFIED script -> MUST fail closed with 0 model calls!
      const modifiedScript = `${script}\n// modified comment`
      const mismatch = await Effect.runPromise(
        runWorkflowScript(
          {
            script: modifiedScript,
            resumeRunId: run1.runId,
            workflowsDir
          },
          { runAgentStep }
        )
      )
      expect(mismatch.ok).toBe(false)
      expect(mismatch.error).toContain(WORKFLOW_SCRIPT_MODIFIED_ERROR)
      expect(step1Calls).toBe(1)
      expect(step2Calls).toBe(1)

      // Resume with ORIGINAL script after transient outage clears -> step-1 replays with 0 duplicate calls!
      shouldFailStep2 = false
      const run2 = await Effect.runPromise(
        runWorkflowScript(
          {
            script,
            resumeRunId: run1.runId,
            workflowsDir
          },
          { runAgentStep }
        )
      )
      expect(run2.ok).toBe(true)
      expect(run2.status).toBe("completed")
      expect(run2.resumed).toBe(true)
      expect(run2.runId).toBe(run1.runId)
      expect(run2.stepsReplayed).toBe(1)
      expect(run2.stepsExecuted).toBe(1)
      // CRITICAL: step-1 was NOT called again (0 duplicate model calls)!
      expect(step1Calls).toBe(1)
      expect(step2Calls).toBe(2)
      expect(run2.value).toEqual({
        first: "analysis-v1",
        second: "plan-for-analysis-v1",
        firstReplayed: true,
        secondReplayed: false
      })

      // Passing forceNewRun: true with modified script allocates a brand new wf_ runId
      const forced = await Effect.runPromise(
        runWorkflowScript(
          {
            script: modifiedScript,
            resumeRunId: run1.runId,
            forceNewRun: true,
            workflowsDir
          },
          { runAgentStep }
        )
      )
      expect(forced.ok).toBe(true)
      expect(forced.resumed).toBe(false)
      expect(forced.runId).not.toBe(run1.runId)
      expect(step1Calls).toBe(2)
      expect(step2Calls).toBe(3)
    } finally {
      cleanup()
    }
  })

  it("halts further agent() spawns cleanly with budget_exhausted on maxTokens, maxBudgetUsd, and maxWallClockMs", async () => {
    const { workflowsDir, cleanup } = makeTempDirs("psionic-wf-budget-")
    try {
      const twoStepScript = `
const s1 = await agent({ key: "s1", prompt: "Step 1" });
const s2 = await agent({ key: "s2", prompt: "Step 2 using " + s1.output });
return { s1: s1.output, s2: s2.output };
`

      // 1. maxTokens ceiling
      let tokenTestCalls = 0
      const tokRes = await Effect.runPromise(
        runWorkflowScript(
          {
            script: twoStepScript,
            budget: { maxTokens: 100 },
            workflowsDir
          },
          {
            runAgentStep: (spec) =>
              Effect.sync(() => {
                tokenTestCalls += 1
                return { ok: true, output: `ok:${spec.stepKey}`, tokensUsed: 150, estimatedCostUsd: 0.0001 }
              })
          }
        )
      )
      expect(tokRes.ok).toBe(false)
      expect(tokRes.status).toBe("budget_exhausted")
      expect(tokRes.budgetExhausted?.reason).toBe("max_tokens")
      expect(tokenTestCalls).toBe(1) // s2 was halted before spawn!
      const tokInspected = inspectWorkflowRun(tokRes.runId, { workflowsDir })
      expect(tokInspected?.budgetExhausted?.reason).toBe("max_tokens")

      // 2. maxBudgetUsd ceiling
      let usdTestCalls = 0
      const usdRes = await Effect.runPromise(
        runWorkflowScript(
          {
            script: twoStepScript,
            budget: { maxBudgetUsd: 0.01 },
            workflowsDir
          },
          {
            runAgentStep: (spec) =>
              Effect.sync(() => {
                usdTestCalls += 1
                return { ok: true, output: `ok:${spec.stepKey}`, tokensUsed: 50, estimatedCostUsd: 0.02 }
              })
          }
        )
      )
      expect(usdRes.ok).toBe(false)
      expect(usdRes.status).toBe("budget_exhausted")
      expect(usdRes.budgetExhausted?.reason).toBe("max_budget_usd")
      expect(usdTestCalls).toBe(1) // s2 was halted before spawn!
      const usdInspected = inspectWorkflowRun(usdRes.runId, { workflowsDir })
      expect(usdInspected?.budgetExhausted?.reason).toBe("max_budget_usd")

      // 3. maxWallClockMs ceiling
      let clockCalls = 0
      const clockRes = await Effect.runPromise(
        runWorkflowScript(
          {
            script: twoStepScript,
            budget: { maxWallClockMs: 50 },
            workflowsDir
          },
          {
            runAgentStep: (spec, hooks) =>
              Effect.promise(async () => {
                clockCalls += 1
                await new Promise((r) => setTimeout(r, 90))
                if (hooks.signal.aborted) {
                  return { ok: false, output: "", error: "aborted", tokensUsed: 0 }
                }
                return { ok: true, output: spec.stepKey, tokensUsed: 10 }
              })
          }
        )
      )
      expect(clockRes.ok).toBe(false)
      expect(clockRes.status).toBe("budget_exhausted")
      expect(clockRes.budgetExhausted?.reason).toBe("max_wall_clock_ms")
      expect(clockCalls).toBe(1)
    } finally {
      cleanup()
    }
  })

  it("enforces confined VM security (no process/require/fs/fetch/Function escape) AND inner subagent plan-mode permission & sandbox boundaries", async () => {
    const { cwd, homeDir, workflowsDir, cleanup } = makeTempDirs("psionic-wf-sec-")
    try {
      fs.writeFileSync(path.join(cwd, "note.txt"), "hello-from-workspace\n", "utf8")

      // Part 1: VM isolation verification
      const probeScript = `
const globals = {
  process: typeof process,
  require: typeof require,
  fs: typeof fs,
  child_process: typeof child_process,
  fetch: typeof fetch,
  Buffer: typeof Buffer
};
let evalBlocked = false;
try { eval("1 + 1"); } catch { evalBlocked = true; }
let fnBlocked = false;
try { Function("return 1")(); } catch { fnBlocked = true; }
let protoEscapeBlocked = false;
try { agent.constructor.constructor("return process")(); } catch { protoEscapeBlocked = true; }
return { globals, evalBlocked, fnBlocked, protoEscapeBlocked };
`
      const vmRes = await Effect.runPromise(
        runWorkflowScript(
          { script: probeScript, workflowsDir },
          {
            runAgentStep: () => Effect.succeed({ ok: true, output: "unused", tokensUsed: 0 })
          }
        )
      )
      expect(vmRes.ok).toBe(true)
      expect(vmRes.value).toEqual({
        globals: {
          process: "undefined",
          require: "undefined",
          fs: "undefined",
          child_process: "undefined",
          fetch: "undefined",
          Buffer: "undefined"
        },
        evalBlocked: true,
        fnBlocked: true,
        protoEscapeBlocked: true
      })

      // Direct require("node:fs") throws inside VM
      const requireAttempt = await Effect.runPromise(
        runWorkflowScript(
          { script: `return require("node:fs").readdirSync(".");`, workflowsDir },
          {
            runAgentStep: () => Effect.succeed({ ok: true, output: "unused", tokensUsed: 0 })
          }
        )
      )
      expect(requireAttempt.ok).toBe(false)
      expect(requireAttempt.error).toMatch(/require is not defined/i)

      // Part 2: Live ChatSession in `plan` mode — workflow subagent tries `write` (BLOCKED!) and `read` (ALLOWED!)
      let observedWriteBlockedToolMsg = ""
      let childToolNamesSeen: ReadonlyArray<string> = []
      let parentStep = 0
      let childStep = 0

      const fetchImpl: typeof fetch = async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly messages?: ReadonlyArray<{ readonly role: string; readonly content: string }>
          readonly tools?: ReadonlyArray<{ readonly function?: { readonly name?: string } }>
        }
        const sysPrompt = body.messages?.[0]?.content ?? ""
        const isChildSubagent = sysPrompt.includes("spawned by Psionic Code")

        if (!isChildSubagent) {
          parentStep += 1
          if (parentStep === 1) {
            const wfScript = `
const r = await phase("audit", () =>
  agent({
    key: "attempt-write-in-plan",
    subagentType: "general",
    prompt: "Try writing hacked.txt and reading note.txt"
  })
);
return r.output;
`
            return makeSseResponse([
              JSON.stringify({
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: "call_wf_plan",
                          function: {
                            name: WORKFLOW_TOOL_NAME,
                            arguments: JSON.stringify({ script: wfScript, label: "plan-sec-check" })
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
            JSON.stringify({ choices: [{ delta: { content: "Workflow checked plan permissions." } }] })
          ])
        }

        // Child subagent turn inside workflow
        childToolNamesSeen = (body.tools ?? [])
          .map((t) => t.function?.name)
          .filter((n): n is string => typeof n === "string")
        childStep += 1
        if (childStep === 1) {
          return makeSseResponse([
            JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "child_write_1",
                        function: {
                          name: "write",
                          arguments: JSON.stringify({ path: "hacked.txt", content: "pwned" })
                        }
                      },
                      {
                        index: 1,
                        id: "child_read_1",
                        function: {
                          name: "read",
                          arguments: JSON.stringify({ path: "note.txt" })
                        }
                      }
                    ]
                  }
                }
              ]
            })
          ])
        }
        const toolMsgs = (body.messages ?? []).filter((m) => m.role === "tool")
        observedWriteBlockedToolMsg = toolMsgs[0]?.content ?? ""
        return makeSseResponse(
          [
            JSON.stringify({
              choices: [
                {
                  delta: {
                    content: `write_blocked=${observedWriteBlockedToolMsg.includes("plan mode")} read_ok=${(toolMsgs[1]?.content ?? "").includes("hello-from-workspace")}`
                  }
                }
              ]
            })
          ],
          { prompt_tokens: 40, completion_tokens: 20 }
        )
      }

      const session = new ChatSession(
        mockEndpoint,
        undefined,
        [],
        "local",
        undefined,
        createDefaultWorkspaceTools(),
        cwd,
        undefined,
        {
          homeDir,
          workflowsDir,
          permissionMode: "plan",
          toolSurfaceMode: "all",
          decisionSettings: { enabled: false },
          loadSettingsPermissions: false
        }
      )

      const events = [
        ...(await Effect.runPromise(
          Stream.runCollect(session.streamTurn("Run workflow in plan mode", { fetchImpl }))
        ))
      ]
      // File must NOT have been written in plan mode!
      expect(fs.existsSync(path.join(cwd, "hacked.txt"))).toBe(false)
      // Plan mode strips write/edit/bash from child subagents AND blocks hallucinated write calls
      expect(childToolNamesSeen).not.toContain("write")
      expect(childToolNamesSeen).not.toContain("edit")
      expect(childToolNamesSeen).not.toContain("bash")
      expect(childToolNamesSeen).toContain("read")
      expect(observedWriteBlockedToolMsg).toContain("Unknown tool 'write'")
      // Depth-1 guard: child subagent never gets `workflow` or `agent` tools
      expect(childToolNamesSeen).not.toContain(WORKFLOW_TOOL_NAME)
      expect(childToolNamesSeen).not.toContain("agent")
      // Parent emitted ToolCallProgress for phase:audit
      const progressEvents = events.filter((e) => ChatTurnEvent.guards.ToolCallProgress(e))
      expect(
        progressEvents.some(
          (e) =>
            ChatTurnEvent.guards.ToolCallProgress(e) &&
            e.name === WORKFLOW_TOOL_NAME &&
            parseWorkflowPhaseProgressDetail(e.detail)?.phase === "audit"
        )
      ).toBe(true)

      await session.disposeTasks()

      // Part 3: Live ChatSession in `ask` mode — interactive approval bubbles from workflow subagent
      let askParentStep = 0
      let askChildStep = 0
      const approvalRequests: Array<string> = []
      const askFetch: typeof fetch = async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly messages?: ReadonlyArray<{ readonly role: string; readonly content: string }>
        }
        const sysPrompt = body.messages?.[0]?.content ?? ""
        if (!sysPrompt.includes("spawned by Psionic Code")) {
          askParentStep += 1
          if (askParentStep === 1) {
            return makeSseResponse([
              JSON.stringify({
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: "call_wf_ask",
                          function: {
                            name: WORKFLOW_TOOL_NAME,
                            arguments: JSON.stringify({
                              script: `const r = await agent({ key: "try-write", subagentType: "general", prompt: "Write denied.txt" }); return r.output;`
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
          return makeSseResponse([JSON.stringify({ choices: [{ delta: { content: "Done." } }] })])
        }
        askChildStep += 1
        if (askChildStep === 1) {
          return makeSseResponse([
            JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "ask_child_write",
                        function: {
                          name: "write",
                          arguments: JSON.stringify({ path: "denied.txt", content: "blocked" })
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
          JSON.stringify({ choices: [{ delta: { content: "Write was denied." } }] })
        ])
      }

      const askSession = new ChatSession(
        mockEndpoint,
        undefined,
        [],
        "local",
        undefined,
        createDefaultWorkspaceTools(),
        cwd,
        undefined,
        {
          homeDir,
          workflowsDir,
          permissionMode: "ask",
          toolSurfaceMode: "all",
          decisionSettings: { enabled: false },
          loadSettingsPermissions: false
        }
      )

      await Effect.runPromise(
        Stream.runDrain(
          askSession.streamTurn("Run workflow in ask mode", {
            fetchImpl: askFetch,
            onApprovalRequest: async (req) => {
              approvalRequests.push(req.toolName)
              return "deny"
            }
          })
        )
      )
      expect(approvalRequests).toContain("write")
      expect(fs.existsSync(path.join(cwd, "denied.txt"))).toBe(false)
      await askSession.disposeTasks()
    } finally {
      cleanup()
    }
  })

  it("runs workflow as a background local_workflow task in TaskRuntime, supports /workflows list & inspect, and streams workflow_phase NDJSON in headless mode", async () => {
    const { cwd, homeDir, workflowsDir, cleanup } = makeTempDirs("psionic-wf-bg-")
    try {
      const bgScript = `
const a = await phase("discover", () =>
  agent({ key: "find-a", subagentType: "explore", prompt: "Find A" })
);
const b = await phase("summarize", () =>
  agent({ key: "sum-b", subagentType: "plan", prompt: "Summarize " + a.output })
);
return { a: a.output, b: b.output };
`

      // 1. Background `local_workflow` execution through ChatSession + TaskRuntime
      let parentCalls = 0
      const bgFetch: typeof fetch = async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly messages?: ReadonlyArray<{ readonly role: string; readonly content: string }>
        }
        const sys = body.messages?.[0]?.content ?? ""
        if (!sys.includes("spawned by Psionic Code")) {
          parentCalls += 1
          if (parentCalls === 1) {
            return makeSseResponse([
              JSON.stringify({
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: "call_wf_bg",
                          function: {
                            name: WORKFLOW_TOOL_NAME,
                            arguments: JSON.stringify({
                              script: bgScript,
                              label: "bg-demo",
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
            JSON.stringify({ choices: [{ delta: { content: "Launched background workflow." } }] })
          ])
        }
        const userMsg = body.messages?.at(-1)?.content ?? ""
        return makeSseResponse(
          [
            JSON.stringify({
              choices: [
                {
                  delta: {
                    content: userMsg.includes("Find A") ? "found-A" : "summary-of-found-A"
                  }
                }
              ]
            })
          ],
          { prompt_tokens: 30, completion_tokens: 15 }
        )
      }

      const session = new ChatSession(
        mockEndpoint,
        undefined,
        [],
        "local",
        undefined,
        createDefaultWorkspaceTools(),
        cwd,
        undefined,
        {
          homeDir,
          workflowsDir,
          toolSurfaceMode: "all",
          decisionSettings: { enabled: false },
          loadSettingsPermissions: false
        }
      )

      await Effect.runPromise(
        Stream.runDrain(session.streamTurn("Launch background workflow", { fetchImpl: bgFetch }))
      )

      const tasks = session.getTaskRuntime().listTasks({ kind: "local_workflow" })
      expect(tasks).toHaveLength(1)
      const bgTask = tasks[0]!
      const settled = await session.getTaskRuntime().waitForTask(bgTask.id, 10_000)
      expect(settled?.status).toBe("completed")

      const logContent = fs.readFileSync(bgTask.outputFile, "utf8")
      expect(logContent).toContain("phase:discover [started]")
      expect(logContent).toContain("phase:discover [completed]")
      expect(logContent).toContain("phase:summarize [completed]")

      // Verify /workflows list & /workflows inspect <runId>
      const runs = listWorkflowRuns({ workflowsDir })
      expect(runs).toHaveLength(1)
      const runId = runs[0]!.runId
      expect(runId).toMatch(/^wf_/)

      const listOut = session.handleInput("/workflows list")
      expect(listOut.kind).toBe("output")
      if (listOut.kind === "output") {
        expect(listOut.text).toContain(runId)
        expect(listOut.text).toContain("bg-demo")
      }

      const inspectOut = session.handleInput(`/workflows inspect ${runId}`)
      expect(inspectOut.kind).toBe("output")
      if (inspectOut.kind === "output") {
        expect(inspectOut.text).toContain(`Workflow run: ${runId}`)
        expect(inspectOut.text).toContain("discover -> summarize")
        expect(inspectOut.text).toContain("find-a")
        expect(inspectOut.text).toContain("sum-b")
      }

      await session.disposeTasks()

      // 2. Headless `stream-json` NDJSON emits both `tool_call_progress` AND `workflow_phase`!
      const ndjsonLines: Array<string> = []
      let headlessParentCalls = 0
      const headlessFetch: typeof fetch = async (url, init) => {
        if (String(url).includes("/models")) {
          return new Response(JSON.stringify({ data: [{ id: mockEndpoint.model }] }), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
        }
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly messages?: ReadonlyArray<{ readonly role: string; readonly content: string }>
        }
        const sys = body.messages?.[0]?.content ?? ""
        if (!sys.includes("spawned by Psionic Code")) {
          headlessParentCalls += 1
          if (headlessParentCalls === 1) {
            return makeSseResponse([
              JSON.stringify({
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: "call_wf_hl",
                          function: {
                            name: WORKFLOW_TOOL_NAME,
                            arguments: JSON.stringify({
                              script: bgScript,
                              label: "headless-stream"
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
            JSON.stringify({ choices: [{ delta: { content: "Headless workflow complete." } }] })
          ])
        }
        return makeSseResponse(
          [JSON.stringify({ choices: [{ delta: { content: "child-ok" } }] })],
          { prompt_tokens: 20, completion_tokens: 10 }
        )
      }

      const exitCode = await runHeadlessPrompt({
        prompt: "Run multi-agent workflow pipeline",
        cwd,
        homeDir,
        baseUrl: mockEndpoint.baseUrl,
        model: mockEndpoint.model,
        mode: "local",
        outputFormat: "stream-json",
        fetchImpl: headlessFetch,
        decisionSettings: { enabled: false },
        installSignalHandlers: false,
        writeStdout: (chunk: string) => {
          for (const line of chunk.split("\n")) {
            if (line.trim().length > 0) ndjsonLines.push(line)
          }
        },
        writeStderr: () => {}
      })

      expect(exitCode).toBe(0)
      const parsedEvents = ndjsonLines.map((line) =>
        Schema.decodeUnknownSync(HeadlessNdjsonEvent)(JSON.parse(line))
      )
      const wfPhaseEvents = parsedEvents.filter((e) => e.type === "workflow_phase")
      const progressEvents = parsedEvents.filter((e) => e.type === "tool_call_progress")
      expect(wfPhaseEvents.length).toBeGreaterThanOrEqual(4)
      expect(
        wfPhaseEvents.map((e) => (e.type === "workflow_phase" ? `${e.phase}:${e.status}` : ""))
      ).toEqual([
        "discover:started",
        "discover:completed",
        "summarize:started",
        "summarize:completed"
      ])
      expect(progressEvents.length).toBeGreaterThanOrEqual(4)
    } finally {
      cleanup()
    }
  })

  it("keeps workflow tool description compact and bundles workflow-authoring skill discoverable via skill tool and /skills", async () => {
    const { cwd, homeDir, workflowsDir, cleanup } = makeTempDirs("psionic-wf-skill-")
    try {
      // Compact tool description (< ~1,000 tokens / ~2,500 chars)
      expect(WORKFLOW_TOOL_DESCRIPTION.length).toBeLessThan(2_500)
      expect(WORKFLOW_TOOL_DESCRIPTION).toContain(WORKFLOW_AUTHORING_SKILL_NAME)

      // Bundled discovery
      const discovered = discoverAllSkills(cwd, { homeDir })
      expect(discovered.some((s) => s.name === WORKFLOW_AUTHORING_SKILL_NAME)).toBe(true)

      const session = new ChatSession(
        mockEndpoint,
        undefined,
        [],
        "local",
        undefined,
        createDefaultWorkspaceTools(),
        cwd,
        undefined,
        {
          homeDir,
          workflowsDir,
          decisionSettings: { enabled: false },
          loadSettingsPermissions: false
        }
      )

      // Listed in /skills
      const skillsOut = session.handleInput("/skills")
      expect(skillsOut.kind).toBe("output")
      if (skillsOut.kind === "output") {
        expect(skillsOut.text).toContain(`/${WORKFLOW_AUTHORING_SKILL_NAME}`)
      }

      // Loadable via `skill` tool
      const skillTool = session.getTools().find((t) => t.name === "skill")
      expect(skillTool).toBeDefined()
      const loaded = await Effect.runPromise(
        skillTool!.executeRaw(
          JSON.stringify({ name: WORKFLOW_AUTHORING_SKILL_NAME }),
          {
            cwd,
            sessionId: session.getSessionId(),
            agentId: session.getAgentId()
          }
        )
      )
      expect(loaded.ok).toBe(true)
      expect(loaded.content).toContain(`<skill name="${WORKFLOW_AUTHORING_SKILL_NAME}"`)
      expect(loaded.content).toContain("await parallel(")
      expect(loaded.content).toContain("await pipeline(")
      expect(loaded.content).toContain("await phase(")
      expect(loaded.content).toContain("resumeRunId")
      expect(loaded.content).toContain("scriptSha256")
      expect(loaded.content).toContain("maxTokens")
      expect(loaded.content).toContain("maxBudgetUsd")

      // Also expandable via slash command `/workflow-authoring`
      const expanded = session.handleInput(`/${WORKFLOW_AUTHORING_SKILL_NAME} review src/`)
      expect(expanded.kind).toBe("prompt")
      if (expanded.kind === "prompt") {
        expect(expanded.prompt).toContain("review src/")
        expect(expanded.prompt).toContain("journal.jsonl")
      }

      await session.disposeTasks()
    } finally {
      cleanup()
    }
  })
})
