import { describe, expect, it } from "vitest"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import {
  ChatSession,
  PsionicTBenchController,
  computeAutocompleteItems,
  createDefaultWorkspaceTools,
  evaluateContainerPhaseTactic,
  extractContainerRequirements,
  formatFooterLeft,
  isLikelyReadOnlyContainerBash,
  judgeContainerRequirementsDecision,
  parseContainerTacticProfile,
  parseTBenchSlashCommand,
  wrapWorkspaceToolsForContainer,
  type ChatEndpoint,
  type ChatTurnEvent
} from "../src/index.ts"
import type { SessionContainerBinding } from "@openagentsinc/agent/sandbox/containerToolRouter.ts"

const mockEndpoint: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "local/pq4a"
}

describe("Psionic Code Terminal-Bench /bench & /tbench integration", () => {
  it("parses /bench, /tbench, /tb, and /terminal-bench commands identically", () => {
    expect(parseTBenchSlashCommand("/bench")?.subcommand).toBe("list")
    expect(parseTBenchSlashCommand("/tbench")?.subcommand).toBe("list")
    expect(parseTBenchSlashCommand("/bench fix-git")).toMatchObject({
      subcommand: "run",
      taskQuery: "fix-git",
      loadOnly: false,
      noVerify: false
    })
    expect(parseTBenchSlashCommand("/bench load db-wal-recovery")).toMatchObject({
      subcommand: "load",
      taskQuery: "db-wal-recovery",
      loadOnly: true
    })
    expect(parseTBenchSlashCommand("/bench random tb2 --no-verify")).toMatchObject({
      subcommand: "random",
      suite: "tb2",
      noVerify: true
    })
    expect(parseTBenchSlashCommand("/bench verify")?.subcommand).toBe("verify")
    expect(parseTBenchSlashCommand("/bench status")?.subcommand).toBe("status")
    expect(parseTBenchSlashCommand("/bench reset")?.subcommand).toBe("reset")
    expect(parseTBenchSlashCommand("/bench stop")?.subcommand).toBe("stop")
    expect(parseTBenchSlashCommand("/bench help")?.subcommand).toBe("help")
  })

  it("routes /bench and /tbench through ChatSession.handleInput and includes tbench badge in footer", () => {
    const session = new ChatSession(mockEndpoint, "system", [], "local")
    expect(session.handleInput("/bench fix-git")).toEqual({
      kind: "tbench",
      rawCommand: "/bench fix-git"
    })
    expect(session.handleInput("/tbench list tb2")).toEqual({
      kind: "tbench",
      rawCommand: "/tbench list tb2"
    })
    expect(session.handleInput("/tb verify")).toEqual({
      kind: "tbench",
      rawCommand: "/tb verify"
    })

    const footer = formatFooterLeft({
      endpoint: mockEndpoint,
      mode: "auto",
      tbenchBadge: "tbench:fix-git"
    })
    expect(footer).toContain("PQ4A")
    expect(footer).toContain("tbench:fix-git")
  })

  it("provides live task & subcommand autocomplete for /bench and /tbench arguments", () => {
    const slashItems = computeAutocompleteItems("/ben")
    expect(slashItems.some((item) => item.label.startsWith("/bench"))).toBe(true)

    const argItems = computeAutocompleteItems("/bench db-wal")
    expect(argItems.length).toBeGreaterThan(0)
    expect(argItems[0]?.label).toBe("db-wal-recovery")

    const subItems = computeAutocompleteItems("/bench ver")
    expect(subItems.some((item) => item.label === "verify")).toBe(true)
  })

  it("executes help/status/stop cleanly and enforces forbidden container paths (/tests, /solution)", async () => {
    let bound: SessionContainerBinding | null = null
    const controller = new PsionicTBenchController({
      onBindContainer: (b) => {
        bound = b
      },
      onUnbindContainer: () => {
        bound = null
      }
    })

    const helpRes = await controller.executeSlashCommand("/bench help")
    expect(helpRes.kind).toBe("markdown")
    if (helpRes.kind === "markdown") {
      expect(helpRes.markdown).toContain("/bench <task>")
      expect(helpRes.markdown).toContain("/bench verify")
    }

    const statusRes = await controller.executeSlashCommand("/bench status")
    expect(statusRes.kind).toBe("markdown")
    if (statusRes.kind === "markdown") {
      expect(statusRes.markdown).toContain("No Terminal-Bench container")
    }

    const fakeBinding: SessionContainerBinding = {
      containerName: "oa-tbench-test-fake",
      dockerBin: "docker",
      dockerHost: null,
      containerWorkdir: "/app",
      hostMirrorDir: "/tmp/oa-tbench-fake-mirror",
      launcherDir: "/tmp/oa-tbench-fake-launcher",
      taskSlug: "fix-git"
    }
    bound = fakeBinding
    const wrapped = wrapWorkspaceToolsForContainer(createDefaultWorkspaceTools(), () => bound)
    const readTool = wrapped.find((t) => t.name === "read")!
    const envTool = wrapped.find((t) => t.name === "env_info")!

    const forbidden = await Effect.runPromise(
      readTool.executeRaw(JSON.stringify({ path: "/tests/test_outputs.py" }), {
        cwd: "/tmp",
        sessionId: "s1",
        agentId: "a1"
      })
    )
    expect(forbidden.ok).toBe(false)
    expect(forbidden.content).toContain("Refused")

    const envOut = await Effect.runPromise(
      envTool.executeRaw("{}", {
        cwd: "/tmp",
        sessionId: "s1",
        agentId: "a1",
        model: "local/pq4a",
        provider: "psionic-pq4a"
      })
    )
    expect(envOut.ok).toBe(true)
    expect(envOut.content).toContain("oa-tbench-test-fake")
    expect(envOut.content).toContain("fix-git")
  })

  it("classifies read-only vs mutating container bash commands accurately", () => {
    expect(isLikelyReadOnlyContainerBash("ls -la /app && find /app -type f 2>/dev/null")).toBe(true)
    expect(isLikelyReadOnlyContainerBash("git status && git log --oneline -n 5 2>&1")).toBe(true)
    expect(isLikelyReadOnlyContainerBash("python3 -c 'import bs4; print(bs4.__version__)'")).toBe(true)
    expect(
      isLikelyReadOnlyContainerBash('python3 -c "if 2 > 1 and 3 >= 2: print(\'ok\')"')
    ).toBe(true)
    expect(
      isLikelyReadOnlyContainerBash("python3 - <<'EOF'\nfor x in [1, 2]:\n  if x > 0: print(x)\nEOF")
    ).toBe(true)
    expect(isLikelyReadOnlyContainerBash("echo hello > /app/out.txt")).toBe(false)
    expect(isLikelyReadOnlyContainerBash("cat << 'EOF' > /app/filter.py\nprint(1)\nEOF")).toBe(false)
    expect(isLikelyReadOnlyContainerBash("rm -rf /app/tmp")).toBe(false)
    expect(isLikelyReadOnlyContainerBash("pip install lxml")).toBe(false)
    expect(
      isLikelyReadOnlyContainerBash("python3 -c \"open('/app/a.py', 'w').write('x')\"")
    ).toBe(false)
  })

  it("auto-retries truncated empty SSE streams and continues zero-write container prose plans", async () => {
    const encoder = new TextEncoder()
    const sse = (lines: ReadonlyArray<string>): Response =>
      new Response(
        new ReadableStream({
          start(controller) {
            for (const line of lines) {
              controller.enqueue(encoder.encode(`${line}\n\n`))
            }
            controller.close()
          }
        }),
        { status: 200, headers: { "content-type": "text/event-stream" } }
      )

    const session = new ChatSession(
      {
        provider: "openagents",
        protocol: "openai",
        baseUrl: "https://openagents.com/api/v1",
        model: "google/gemini-4-neon",
        apiKey: "tok"
      },
      undefined,
      [],
      "cloud",
      undefined,
      createDefaultWorkspaceTools(),
      "/tmp",
      undefined,
      { reasoningEffort: "medium", decisionSettings: { enabled: false } }
    )
    session.bindContainer({
      containerName: "oa-tbench-test-retry",
      dockerBin: "docker",
      dockerHost: null,
      containerWorkdir: "/app",
      hostMirrorDir: "/tmp/oa-tbench-retry-mirror",
      launcherDir: "/tmp/oa-tbench-retry-launcher",
      taskSlug: "session-window-debug"
    })

    let callCount = 0
    const seenEfforts: Array<unknown> = []
    const mockFetch: typeof fetch = async (_input, init) => {
      callCount += 1
      if (typeof init?.body === "string") {
        const parsed = JSON.parse(init.body) as Record<string, unknown>
        seenEfforts.push(parsed["reasoning_effort"])
      }
      if (callCount === 1) {
        // Call 1: unexpected SSE EOF mid-reasoning (no [DONE], no finish_reason, empty text)
        return sse(['data: {"choices":[{"delta":{"reasoning_content":"Thinking..."}}]}'])
      }
      if (callCount === 2) {
        // Call 2: prose-only plan with 0 writes -> triggers zero-write continuation nudge
        return sse([
          'data: {"choices":[{"delta":{"content":"Let me design the fix first."},"finish_reason":"stop"}]}',
          "data: [DONE]"
        ])
      }
      // Call 3: completes cleanly after nudges
      return sse([
        'data: {"choices":[{"delta":{"content":"Implemented and verified."},"finish_reason":"stop"}]}',
        "data: [DONE]"
      ])
    }

    const events: Array<ChatTurnEvent> = []
    await Effect.runPromise(
      session.streamTurn("Fix the bug", { fetchImpl: mockFetch }).pipe(
        Stream.runForEach((ev) =>
          Effect.sync(() => {
            events.push(ev)
          })
        )
      )
    )

    expect(callCount).toBe(4) // 1 truncated retry + 2 zero-write continuations + final answer
    expect(seenEfforts[0]).toBe("medium")
    expect(seenEfforts[1]).toBe("low") // stepped down after truncated SSE retry
    const doneEvent = events.find((e) => e._tag === "Done")
    expect(doneEvent?._tag).toBe("Done")
    if (doneEvent && doneEvent._tag === "Done") {
      expect(doneEvent.text).toContain("Implemented and verified.")
    }
  })

  it("extracts atomic container requirements and evaluates Nemotron container tactics cleanly", async () => {
    const reqs = extractContainerRequirements(
      [
        "[Terminal-Bench Practice Environment]",
        "- Task: sample",
        "",
        "Task Instruction:",
        "Fix the processor in /app/app/. Observed symptoms:",
        "- Sessions that were recently active get prematurely garbage-collected.",
        "- Merging two sessions fails to retract the previously fired aggregate.",
        "",
        "[Step-0 Container Snapshot]",
        "```",
        "=== FILES ===",
        "```"
      ].join("\n")
    )
    expect(reqs.length).toBeGreaterThanOrEqual(2)
    expect(reqs[0]?.text).toContain("prematurely garbage-collected")
    expect(reqs[1]?.text).toContain("retract the previously fired aggregate")

    expect(parseContainerTacticProfile("phase-effort")).toBe("phase-effort")
    expect(parseContainerTacticProfile("hybrid-delegate")).toBe("hybrid-delegate")
    expect(parseContainerTacticProfile("invalid-value", "off")).toBe("off")

    // Offline fallback check for Tactic A (edit thrash)
    const thrashDecision = await Effect.runPromise(
      evaluateContainerPhaseTactic(undefined, {
        taskSummary: "Fix session window bugs",
        round: 8,
        stepZeroInlined: true,
        filesEdited: ["/app/app/events.py"],
        editCountsByFile: { "/app/app/events.py": 5 },
        consecutiveReadOnlyRounds: 0,
        consecutiveErrors: 0,
        recentTools: ["edit(events.py)", "edit(events.py)"],
        hasRunSelfTest: false,
        lastToolOk: true
      })
    )
    expect(thrashDecision.fallback).toBe(true)
    expect(thrashDecision.editThrash).toBe(true)
    expect(thrashDecision.deterministicCue).toContain("selftest")

    // Syntax error deterministic gate for Tactic B
    const syntaxJudge = await Effect.runPromise(
      judgeContainerRequirementsDecision(undefined, {
        rawPrompt: "Task Instruction:\n- Fix /app/filter.py to remove scripts",
        assistantFinalText: "Done",
        evidence: {
          modifiedFiles: ["/app/filter.py"],
          syntaxOk: false,
          syntaxErrors: "SyntaxError: invalid syntax at line 12",
          diffOrCodeExcerpt: "",
          latestTestOutput: ""
        },
        repairPass: 0
      })
    )
    expect(syntaxJudge.allSatisfied).toBe(false)
    expect(syntaxJudge.shouldRepair).toBe(true)
    expect(syntaxJudge.repairPrompt).toContain("SyntaxError")
  })

  it("excludes Ch 247 sealed holdout splits from filterTBenchTasks when includeSealedHoldouts is false", async () => {
    const { filterTBenchTasks, isSealedTBenchSplit } = await import(
      "@openagentsinc/agent/q/tbench/tbenchCatalog.ts"
    )
    type TaskDescriptor = Parameters<typeof filterTBenchTasks>[0][number]
    const makeTask = (slug: string, ch247Split: TaskDescriptor["ch247Split"]): TaskDescriptor =>
      ({
        id: `tb4:${slug}`,
        slug,
        name: slug,
        suite: "tb4",
        suiteLabel: "TB 4.1",
        category: "software",
        subcategory: "",
        difficulty: "medium",
        description: "sample",
        tags: [],
        ch247Split
      }) as unknown as TaskDescriptor
    const tasks: ReadonlyArray<TaskDescriptor> = [
      makeTask("dev-one", "tb41_dev"),
      makeTask("confirm-one", "tb41_confirm"),
      makeTask("vault-one", "tb41_vault")
    ]
    const playable = filterTBenchTasks(tasks, { suite: "tb4", includeSealedHoldouts: false })
    expect(playable.map((t) => t.slug)).toEqual(["dev-one"])
    expect(playable.every((t) => !isSealedTBenchSplit(t.ch247Split))).toBe(true)

    const all = filterTBenchTasks(tasks, { suite: "tb4", includeSealedHoldouts: true })
    expect(all.map((t) => t.slug)).toEqual(["dev-one", "confirm-one", "vault-one"])
  })
})
