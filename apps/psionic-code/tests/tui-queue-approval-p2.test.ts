import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { describe, expect, it } from "vitest"
import {
  isCloudFeatureEnabled,
  isRemoteFeatureEnabled,
  isWorkspaceTrustFeatureEnabled
} from "../src/features.ts"
import {
  ApprovalQueueController,
  ChatSession,
  DEFAULT_TYPING_GUARD_WINDOW_MS,
  InMemoryLiveSteeringQueue,
  KeymapDispatcher,
  LiveSteeringChannel,
  PromptQueue,
  SteerController,
  TYPING_GUARD_HINT_TEXT,
  TurnLifecycleGuard,
  createDefaultWorkspaceTools,
  createSessionTranscript,
  exportSession,
  formatApprovalPreview,
  formatFooterRight,
  isSafeImmediateSlashCommand,
  loadSavedSession,
  suggestPatternRuleSpec,
  type ChatEndpoint,
  type PermissionRule,
  type ToolApprovalDecision,
  type WorkspaceTool
} from "../src/index.ts"

const mockEndpoint: ChatEndpoint = {
  provider: "openai",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "test-model"
}

describe("Issue #14762 — Mid-Turn Prompt Queueing & TurnLifecycleGuard", () => {
  it("enforces generation-numbered 3-state transitions and rejects stale generations", () => {
    const guard = new TurnLifecycleGuard()
    expect(guard.getState()).toBe("idle")
    expect(guard.getGeneration()).toBe(0)
    expect(guard.isActive()).toBe(false)

    // Claim generation 1
    const g1 = guard.beginDispatch()
    expect(g1).toBe(1)
    expect(guard.getState()).toBe("dispatching")
    expect(guard.isDispatching()).toBe(true)
    expect(guard.isActive()).toBe(true)

    // Double-dispatch while dispatching is rejected without bumping generation
    expect(guard.beginDispatch()).toBeUndefined()
    expect(guard.getGeneration()).toBe(1)

    // Stale generation cannot transition to running or finish
    expect(guard.markRunning(0)).toBe(false)
    expect(guard.markRunning(2)).toBe(false)
    expect(guard.finish(0)).toBe(false)
    expect(guard.getState()).toBe("dispatching")

    // Valid markRunning advances to running
    expect(guard.markRunning(1)).toBe(true)
    expect(guard.getState()).toBe("running")
    expect(guard.isRunning()).toBe(true)
    // Duplicate markRunning or beginDispatch rejected
    expect(guard.markRunning(1)).toBe(false)
    expect(guard.beginDispatch()).toBeUndefined()

    // Valid finish returns to idle
    expect(guard.finish(1)).toBe(true)
    expect(guard.getState()).toBe("idle")
    expect(guard.isActive()).toBe(false)
    expect(guard.finish(1)).toBe(false)

    // Start generation 2; stale generation 1 finish is rejected
    const g2 = guard.beginDispatch()
    expect(g2).toBe(2)
    expect(guard.markRunning(2)).toBe(true)
    expect(guard.finish(1)).toBe(false)
    expect(guard.getState()).toBe("running")

    // forceReset advances generation so g2's delayed finish cannot mutate state
    guard.forceReset()
    expect(guard.getState()).toBe("idle")
    expect(guard.getGeneration()).toBe(3)
    expect(guard.finish(2)).toBe(false)
  })

  it("orders PromptQueue by priority (now > next > later) with FIFO within tier and Up-arrow popLatestForEdit", () => {
    let clock = 1_000
    const queue = new PromptQueue({ now: () => (clock += 10) })

    expect(queue.enqueue("   ")).toBeUndefined()
    expect(queue.isEmpty()).toBe(true)
    expect(queue.formatChipBar()).toBe("")

    const q1 = queue.enqueue("later task 1", "later")!
    const q2 = queue.enqueue("next task 1", "next")!
    const q3 = queue.enqueue("now task 1", "now")!
    const q4 = queue.enqueue("next task 2", "next")!
    const q5 = queue.enqueue("now task 2", "now")!
    const q6 = queue.enqueue("later task 2", "later")!

    expect(queue.size).toBe(6)
    expect(queue.list().map((item) => item.text)).toEqual([
      "now task 1",
      "now task 2",
      "next task 1",
      "next task 2",
      "later task 1",
      "later task 2"
    ])

    // Chip bar renders count, priority tag, preview, remainder count, and Up-arrow hint
    const bar = queue.formatChipBar({ maxWidth: 100, maxChips: 2 })
    expect(bar).toContain("[Queued 6]")
    expect(bar).toContain("(now) now task 1")
    expect(bar).toContain("+4 more")
    expect(bar).toContain("↑ to edit")

    // Up-arrow pops the most recently enqueued prompt (q6: "later task 2") for editing
    const popped = queue.popLatestForEdit()
    expect(popped?.id).toBe(q6.id)
    expect(popped?.text).toBe("later task 2")
    expect(queue.size).toBe(5)

    // Remove by id
    expect(queue.remove(q4.id)).toBe(true)
    expect(queue.remove("missing_id")).toBe(false)
    expect(queue.size).toBe(4)

    // Dequeue drains in strict priority + FIFO order
    expect(queue.dequeue()?.id).toBe(q3.id)
    expect(queue.dequeue()?.id).toBe(q5.id)
    expect(queue.dequeue()?.id).toBe(q2.id)
    expect(queue.dequeue()?.id).toBe(q1.id)
    expect(queue.dequeue()).toBeUndefined()
    expect(queue.isEmpty()).toBe(true)

    // Clear returns count removed
    queue.enqueue("alpha")
    queue.enqueue("beta")
    expect(queue.clear()).toBe(2)
    expect(queue.size).toBe(0)
  })

  it("classifies immediate slash commands accurately (including /export) while queueing prompts and turn-mutating commands", () => {
    const allowed = [
      "/export",
      "/export ./session.json",
      "/export --md",
      "/export --jsonl --no-redact --all-subagents --force",
      "/status",
      "/usage",
      "/todos",
      "/diff",
      "/diff --staged",
      "/diff staged",
      "/tasks",
      "/tasks list",
      "/tasks ls",
      "/tasks tail task-1",
      "/tasks stop task-1",
      "/cron",
      "/cron list",
      "/cron delete cron-1",
      "/workflows",
      "/workflows list",
      "/workflows inspect wf_123",
      "/workflows wf_123",
      "/skills",
      "/tools",
      "/agents",
      "/agents model",
      "/agents effort",
      "/help",
      "/help diff",
      "/log",
      "/transcript",
      "/checkpoints",
      "/sessions",
      "/find auth token",
      ...(isCloudFeatureEnabled() ? ["/whoami"] : []),
      "/theme",
      "/theme dark",
      "/tui",
      "/tui classic",
      "/config",
      "/settings",
      "/exit",
      "/quit",
      "/q",
      "/hooks",
      "/hooks status",
      "/hooks list",
      ...(isWorkspaceTrustFeatureEnabled() ? ["/trust", "/trust status"] : []),
      "/mcp",
      "/mcp status",
      "/mcp list",
      "/model",
      "/models",
      ...(isCloudFeatureEnabled() ? ["/provider", "/provider list"] : []),
      "/effort",
      "/decision",
      "/decision status",
      "/decision receipts",
      "/decision trace",
      "/decision manifest",
      "/memory",
      "/memory list",
      "/memory verify",
      "/output-style",
      "/output-style list",
      "/permissions",
      "/permissions dontAsk",
      "/perm ask",
      "/mode",
      "/mode dontAsk",
      "/persistent",
      "/persistent off",
      "/persistent status",
      "/codemode status",
      "/coordinator status",
      ...(isRemoteFeatureEnabled() ? ["/remote-control", "/remote-control status"] : []),
      "/goal",
      "/goal status",
      "/goal pause",
      "/goal clear",
      "/rsi help",
      "/rsi status",
      "/rsi scorecard",
      "/rsi pause",
      "/rsi clear",
      "/rewind list",
      "/undo help",
      "  /EXPORT --md  ",
      "  /STATUS  "
    ]
    for (const cmd of allowed) {
      expect(isSafeImmediateSlashCommand(cmd), `expected immediate: ${cmd}`).toBe(true)
    }

    const blocked = [
      "explain this codebase",
      "/tmp/file.ts",
      "/usr/local/bin/node",
      "/my-custom-skill",
      "/clear",
      "/compact",
      "/rewind",
      "/undo",
      "/resume",
      "/fork",
      "/bench list",
      "/mode local",
      "/mode cloud",
      "/mode auto",
      "/model neon",
      "/provider add custom https://example.com/v1",
      "/mcp connect github",
      ...(!isWorkspaceTrustFeatureEnabled() ? ["/trust", "/trust status"] : []),
      "/trust grant",
      "/trust revoke",
      "/hooks reload",
      "/tools lean",
      "/tools all",
      "/agents model neon",
      "/goal ship it",
      "/goal resume",
      "/rsi",
      "/rsi optimize kernel",
      "/decision on",
      "/memory remember always test",
      "/output-style concise",
      "/codemode on",
      "/coordinator on",
      "/checkpoint before-refactor"
    ]
    for (const cmd of blocked) {
      expect(isSafeImmediateSlashCommand(cmd), `expected queued: ${cmd}`).toBe(false)
    }
  })

  it("exports live in-flight turn history immediately via /export without queueing while a tool is running", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-midturn-export-"))
    let resolveToolStarted!: () => void
    const toolStarted = new Promise<void>((resolve) => {
      resolveToolStarted = resolve
    })
    let releaseTool!: () => void
    const toolGate = new Promise<void>((resolve) => {
      releaseTool = resolve
    })

    const slowTool: WorkspaceTool = {
      name: "slow_probe",
      description: "Blocks until released to simulate a long-running bash tool",
      origin: "builtin",
      parameters: {
        type: "object",
        properties: { note: { type: "string", description: "Probe note" } },
        required: ["note"]
      },
      readOnly: false,
      concurrencySafe: false,
      destructive: false,
      isEnabled: () => true,
      isReadOnly: () => false,
      isConcurrencySafe: () => false,
      isDestructive: () => false,
      summarizeArgs: (rawArgs) => rawArgs,
      executeRaw: (rawArgs) =>
        Effect.promise(async () => {
          resolveToolStarted()
          await toolGate
          return {
            content: `finished ${rawArgs}`,
            preview: `finished ${rawArgs}`,
            ok: true
          }
        })
    }

    const session = new ChatSession(
      mockEndpoint,
      undefined,
      [],
      "local",
      undefined,
      [slowTool],
      tmpDir,
      undefined,
      {
        permissionMode: "bypassPermissions"
      }
    )

    let requestNum = 0
    const mockFetch: typeof fetch = (async () => {
      requestNum += 1
      if (requestNum === 1) {
        const sse = [
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  content: "Running slow probe now.",
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_slow_1",
                      type: "function",
                      function: {
                        name: "slow_probe",
                        arguments: JSON.stringify({ note: "mid-turn-check" })
                      }
                    }
                  ]
                },
                finish_reason: "tool_calls"
              }
            ],
            usage: { prompt_tokens: 120, completion_tokens: 35 }
          })}\n\n`,
          "data: [DONE]\n\n"
        ].join("")
        return new Response(sse, {
          status: 200,
          headers: { "content-type": "text/event-stream" }
        })
      }
      const sse = [
        `data: ${JSON.stringify({
          choices: [
            {
              delta: { content: "All done after slow probe." },
              finish_reason: "stop"
            }
          ],
          usage: { prompt_tokens: 160, completion_tokens: 20 }
        })}\n\n`,
        "data: [DONE]\n\n"
      ].join("")
      return new Response(sse, {
        status: 200,
        headers: { "content-type": "text/event-stream" }
      })
    }) as typeof fetch

    const guard = new TurnLifecycleGuard()
    const queue = new PromptQueue()
    const turnGen = guard.beginDispatch()!
    guard.markRunning(turnGen)

    const turnPromise = Effect.runPromise(
      Stream.runCollect(
        session.streamTurn("please run slow_probe for export verification", {
          fetchImpl: mockFetch
        })
      )
    )

    try {
      await toolStarted

      // Turn 1 is actively running inside slow_probe: committed history is still empty
      expect(guard.isActive()).toBe(true)
      expect(session.getHistory().length).toBe(0)

      // `/export <path>` must classify as immediate and NOT enqueue
      const exportPath = path.join(tmpDir, "mid-turn-export.atif.jsonl")
      const cmd = `/export ${exportPath}`
      expect(isSafeImmediateSlashCommand(cmd)).toBe(true)

      const action = session.handleInput(cmd)
      expect(action.kind).toBe("export")
      if (action.kind !== "export") throw new Error("Expected export action")

      const stats = session.getExportStats()
      const exported = exportSession({
        sessionId: session.getSessionId(),
        cwd: tmpDir,
        model: session.getEndpoint().model,
        provider: session.getEndpoint().provider,
        history: session.getExportHistory(),
        executionMode: session.getMode(),
        reasoningEffort: session.getReasoningEffort(),
        totalInputTokens: stats.totalInputTokens,
        totalOutputTokens: stats.totalOutputTokens,
        state: guard.isActive() ? "interrupted" : "ended",
        format: action.format,
        outputPath: action.outputPath,
        redact: action.redact,
        force: action.force
      })

      expect(queue.size).toBe(0)
      expect(fs.existsSync(exported.filePath)).toBe(true)
      const rawAtif = fs.readFileSync(exported.filePath, "utf8")
      const records = rawAtif
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>)
      const stepRecords = records.filter((r) => r["type"] === "step")
      expect(stepRecords.length).toBeGreaterThanOrEqual(2)
      const firstStep = stepRecords[0]?.["step"] as {
        readonly source: string
        readonly content?: ReadonlyArray<{ readonly text?: string }>
      }
      expect(firstStep?.source).toBe("user")
      expect(firstStep?.content?.[0]?.text).toContain("please run slow_probe for export verification")
      const trajRec = records.find((r) => r["type"] === "trajectory")?.["trajectory"] as {
        readonly final_metrics?: { readonly total_input_tokens?: number }
      }
      expect(trajRec?.final_metrics?.total_input_tokens).toBeGreaterThanOrEqual(120)

      // `/find` mid-turn also sees the in-flight user message
      expect(session.searchTranscript("export verification")).toContain("export verification")

      // Release tool and finish turn cleanly with no duplicated history
      releaseTool()
      await turnPromise
      guard.finish(turnGen)

      expect(session.getHistory().length).toBeGreaterThanOrEqual(4)
      expect(session.getExportHistory()).toEqual(session.getHistory())
    } finally {
      releaseTool()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe("Issue #14762 — Queued Permission Approval Panel & Composer Typing Guard", () => {
  it("queues 3 concurrent approval requests in FIFO order without dropping or clobbering resolvers", async () => {
    let clock = 5_000
    const controller = new ApprovalQueueController({ now: () => clock })

    const resolvedOrder: Array<string> = []
    const p1 = controller
      .enqueue({
        toolName: "bash",
        summary: "git status",
        rawArgs: JSON.stringify({ command: "git status" }),
        reason: "ask mode"
      })
      .then((d) => {
        resolvedOrder.push(`r1:${d}`)
        return d
      })

    const p2 = controller
      .enqueue({
        toolName: "edit",
        summary: "src/app.ts",
        rawArgs: JSON.stringify({
          filePath: "src/app.ts",
          oldString: "const x = 1",
          newString: "const x = 2"
        }),
        reason: "file edit requires approval"
      })
      .then((d) => {
        resolvedOrder.push(`r2:${d}`)
        return d
      })

    const p3 = controller
      .enqueue({
        toolName: "write",
        summary: "docs/note.md",
        rawArgs: JSON.stringify({ filePath: "docs/note.md", content: "# Hello\nWorld" }),
        reason: "file write requires approval"
      })
      .then((d) => {
        resolvedOrder.push(`r3:${d}`)
        return d
      })

    expect(controller.size).toBe(3)
    expect(controller.getCurrentPreview()?.queueBadge).toBe("1 of 3")
    expect(controller.getCurrent()?.request.toolName).toBe("bash")

    // Decide #1 with `1` (Allow once)
    const k1 = controller.handleKey({ name: "1", sequence: "1" })
    expect(k1.resolved?.decision).toBe("allow")
    expect(await p1).toBe("allow")
    expect(controller.size).toBe(2)
    expect(controller.getCurrentPreview()?.queueBadge).toBe("1 of 2")
    expect(controller.getCurrent()?.request.toolName).toBe("edit")

    // Decide #2 with `2` (Allow for session)
    const k2 = controller.handleKey({ name: "2", sequence: "2" })
    expect(k2.resolved?.decision).toBe("allow-session")
    expect(await p2).toBe("allow-session")
    expect(controller.size).toBe(1)
    expect(controller.getCurrentPreview()?.queueBadge).toBe("1 of 1")
    expect(controller.getCurrent()?.request.toolName).toBe("write")

    // Decide #3 with `Esc` (Deny)
    const k3 = controller.handleKey({ name: "escape" })
    expect(k3.resolved?.decision).toBe("deny")
    expect(await p3).toBe("deny")
    expect(controller.size).toBe(0)
    expect(controller.hasPending()).toBe(false)

    expect(resolvedOrder).toEqual(["r1:allow", "r2:allow-session", "r3:deny"])
  })

  it("denies all remaining queued approvals cleanly on cancel/exit", async () => {
    const controller = new ApprovalQueueController()
    const p1 = controller.enqueue({ toolName: "bash", summary: "ls", rawArgs: '{"command":"ls"}' })
    const p2 = controller.enqueue({
      toolName: "edit",
      summary: "a.ts",
      rawArgs: '{"filePath":"a.ts"}'
    })

    expect(controller.denyAllPending("Session exited")).toBe(2)
    expect(controller.hasPending()).toBe(false)
    expect(await Promise.all([p1, p2])).toEqual(["deny", "deny"])
  })

  it("formats rich previews for bash (with destructive command warning) and edit/write unified diffs", () => {
    const bashPreview = formatApprovalPreview(
      {
        toolName: "bash",
        summary: "rm -rf /tmp/demo",
        rawArgs: JSON.stringify({
          command: "rm -rf /tmp/demo",
          workdir: "/workspace/app"
        }),
        reason: "Safety classifier: destructive command requires approval"
      },
      { position: 1, total: 2 }
    )

    expect(bashPreview.title).toBe("Permission required · bash (1 of 2)")
    expect(bashPreview.reason).toContain("destructive command")
    expect(bashPreview.destructiveWarnings.length).toBeGreaterThan(0)
    expect(bashPreview.lines.some((l) => l.kind === "command" && l.text.includes("$ rm -rf /tmp/demo"))).toBe(true)
    expect(bashPreview.lines.some((l) => l.kind === "warning")).toBe(true)

    const editPreview = formatApprovalPreview({
      toolName: "edit",
      summary: "src/tui/app.ts",
      rawArgs: JSON.stringify({
        filePath: "src/tui/app.ts",
        oldString: "const ready = false\nreturn 0",
        newString: "const ready = true\nreturn 1"
      }),
      reason: "manual permission mode"
    })
    expect(editPreview.lines.some((l) => l.kind === "diff-file" && l.text === "File: src/tui/app.ts")).toBe(true)
    expect(editPreview.lines.some((l) => l.kind === "diff-del" && l.text === "- const ready = false")).toBe(true)
    expect(editPreview.lines.some((l) => l.kind === "diff-add" && l.text === "+ const ready = true")).toBe(true)
    expect(editPreview.suggestedPatternSpec).toBe("edit:src/tui/*")
  })

  it("derives scoped pattern rules and wires choice 3 into ChatSession.addSessionAllowRule", async () => {
    expect(
      suggestPatternRuleSpec({
        toolName: "bash",
        summary: "git status --short",
        rawArgs: JSON.stringify({ command: "git status --short" })
      })
    ).toBe("bash:git *")

    expect(
      suggestPatternRuleSpec({
        toolName: "edit",
        summary: "src/index.ts",
        rawArgs: JSON.stringify({ filePath: "src/index.ts" })
      })
    ).toBe("edit:src/*")

    const session = new ChatSession(mockEndpoint, "system", [], "local")
    session.setPermissionMode("ask")
    const addedRules: Array<{ readonly spec: string; readonly rule: PermissionRule }> = []
    const controller = new ApprovalQueueController({
      onAllowPatternRule: (rule, spec) => {
        addedRules.push({ spec, rule })
        session.addSessionAllowRule(rule.toolName, rule.pattern)
      }
    })

    const decisionPromise = controller.enqueue({
      toolName: "bash",
      summary: "git status --short",
      rawArgs: JSON.stringify({ command: "git status --short" }),
      reason: "ask mode"
    })

    // Key `3` selects "Allow pattern rule (bash:git *)"
    const result = controller.handleKey({ name: "3", sequence: "3" })
    expect(result.resolved?.action).toBe("allow-pattern")
    expect(result.resolved?.patternSpec).toBe("bash:git *")
    expect(await decisionPromise).toBe("allow")
    expect(addedRules).toHaveLength(1)

    // Matching `git diff` is now allowed for this session, while unrelated `rm` still asks!
    const gitEval = session.evaluateToolPermission("bash", {
      isReadOnly: false,
      rawArgs: JSON.stringify({ command: "git diff HEAD" })
    })
    expect(gitEval.behavior).toBe("allow")

    const rmEval = session.evaluateToolPermission("bash", {
      isReadOnly: false,
      rawArgs: JSON.stringify({ command: "rm -rf /tmp/scratch" })
    })
    expect(rmEval.behavior).toBe("ask")
  })

  it("blocks accidental 1-4 / Enter / y / a / n while composer holds focus (zero wall-clock race) and routes cleanly on Tab / Alt+A handoff", async () => {
    let clock = 10_000
    const controller = new ApprovalQueueController({
      typingGuardWindowMs: DEFAULT_TYPING_GUARD_WINDOW_MS,
      now: () => clock
    })

    // User has active composer focus
    controller.recordComposerKeystroke(clock)

    // Approval arrives while user is in composer
    clock = 10_100
    let resolved1: ToolApprovalDecision | undefined
    const p1 = controller
      .enqueue({
        toolName: "bash",
        summary: "npm test",
        rawArgs: JSON.stringify({ command: "npm test" })
      })
      .then((d) => {
        resolved1 = d
        return d
      })

    // Even after a 5,000ms pause (no 450ms wall-clock expiry!), composer focus prevents accidental approval
    clock = 15_100
    expect(controller.isTypingGuardActive(clock)).toBe(true)
    expect(controller.getTypingGuardRemainingMs(clock)).toBe(0)

    for (const keyName of ["y", "a", "n", "1", "2", "3", "4", "return"]) {
      const res = controller.handleKey({ name: keyName, sequence: keyName === "return" ? "\r" : keyName }, { nowMs: clock })
      expect(res.handled).toBe(false)
      expect(res.blockedByTypingGuard).toBe(true)
      expect(res.notice).toBe(TYPING_GUARD_HINT_TEXT)
      expect(res.resolved).toBeUndefined()
    }
    expect(controller.hasPending()).toBe(true)
    expect(resolved1).toBeUndefined()

    // Explicit `Tab` transfers focus to the approval panel, where `Enter` confirms cleanly!
    const handoff = controller.handleKey({ name: "tab" }, { nowMs: clock })
    expect(handoff.handled).toBe(true)
    expect(controller.isTypingGuardActive(clock)).toBe(false)

    const enterRes = controller.handleKey({ name: "return" }, { nowMs: clock })
    expect(enterRes.blockedByTypingGuard).toBe(false)
    expect(enterRes.resolved?.decision).toBe("allow")
    expect(await p1).toBe("allow")

    // Second approval: when composer is blurred & empty, `y` works immediately!
    controller.setComposerFocused(false)
    const p2 = controller.enqueue({
      toolName: "bash",
      summary: "git diff",
      rawArgs: JSON.stringify({ command: "git diff" })
    })
    expect(controller.isTypingGuardActive(clock, "")).toBe(false)
    const yRes = controller.handleKey({ name: "y", sequence: "y" }, { nowMs: clock, composerText: "" })
    expect(yRes.blockedByTypingGuard).toBe(false)
    expect(await p2).toBe("allow")

    // Third approval: non-empty unsent composer draft keeps composer focus until explicit `Alt+A` handoff
    clock = 30_000
    controller.setComposerText("yes please also check item 4")
    const p3 = controller.enqueue({
      toolName: "bash",
      summary: "pnpm build",
      rawArgs: JSON.stringify({ command: "pnpm build" })
    })
    expect(controller.isTypingGuardActive(clock)).toBe(true)
    const blockedDigit4 = controller.handleKey({ name: "4", sequence: "4" }, { nowMs: clock })
    expect(blockedDigit4.handled).toBe(false)
    expect(blockedDigit4.blockedByTypingGuard).toBe(true)
    expect(controller.hasPending()).toBe(true)

    // Explicit `Alt+A` hands focus to approval panel, where `4` denies cleanly
    controller.handleKey({ name: "a", sequence: "a", meta: true }, { nowMs: clock })
    const digit4 = controller.handleKey({ name: "4", sequence: "4" }, { nowMs: clock })
    expect(digit4.blockedByTypingGuard).toBe(false)
    expect(await p3).toBe("deny")
  })

  it("supports optional deny feedback via feedback mode", async () => {
    const controller = new ApprovalQueueController({ now: () => 50_000 })
    const p = controller.enqueue({
      toolName: "bash",
      summary: "npm install",
      rawArgs: JSON.stringify({ command: "npm install" })
    })

    controller.handleKey({ name: "f", sequence: "f" })
    expect(controller.isFeedbackMode()).toBe(true)
    for (const ch of "use pnpm") {
      controller.handleKey({ name: ch, sequence: ch })
    }
    expect(controller.getFeedbackBuffer()).toBe("use pnpm")

    const res = controller.handleKey({ name: "return" })
    expect(res.resolved?.decision).toBe("deny")
    expect(res.resolved?.feedback).toBe("use pnpm")
    expect(await p).toBe("deny")
  })

  it("drains queued prompts automatically on turn completion while running read-only slash commands immediately", async () => {
    const guard = new TurnLifecycleGuard()
    const queue = new PromptQueue()
    const executedPrompts: Array<string> = []
    const immediateOutputs: Array<string> = []
    let releaseFirstTurn!: () => void
    const firstTurnBlocker = new Promise<void>((resolve) => {
      releaseFirstTurn = resolve
    })

    const submit = async (raw: string): Promise<void> => {
      const trimmed = raw.trim()
      if (guard.isActive()) {
        if (isSafeImmediateSlashCommand(trimmed)) {
          immediateOutputs.push(trimmed)
          return
        }
        queue.enqueue(trimmed)
        return
      }
      const gen = guard.beginDispatch()
      if (gen === undefined) {
        queue.enqueue(trimmed)
        return
      }
      guard.markRunning(gen)
      try {
        executedPrompts.push(trimmed)
        if (executedPrompts.length === 1) {
          await firstTurnBlocker
        }
      } finally {
        if (guard.finish(gen) && !queue.isEmpty()) {
          const next = queue.dequeue()
          if (next) {
            await submit(next.text)
          }
        }
      }
    }

    // Start turn 1 (blocks until released)
    const turn1Promise = submit("inspect src/tui/chatApp.ts")
    expect(guard.getState()).toBe("running")

    // Mid-turn: safe read-only slash commands execute immediately without queueing
    await submit("/status")
    await submit("/diff --staged")
    expect(immediateOutputs).toEqual(["/status", "/diff --staged"])
    expect(queue.size).toBe(0)

    // Mid-turn: regular prompts queue up instead of being dropped
    await submit("now fix the edge case")
    await submit("typo prompt to edit")
    expect(queue.size).toBe(2)

    // Pressing Up on an empty composer pops the latest queued prompt for editing
    const popped = queue.popLatestForEdit()
    expect(popped?.text).toBe("typo prompt to edit")
    expect(queue.size).toBe(1)

    // Completing turn 1 automatically drains & dispatches the remaining queued prompt
    releaseFirstTurn()
    await turn1Promise

    expect(executedPrompts).toEqual(["inspect src/tui/chatApp.ts", "now fix the edge case"])
    expect(guard.getState()).toBe("idle")
    expect(queue.isEmpty()).toBe(true)
  })

  it("integrates ApprovalQueueController with live ChatSession.streamTurn tool approvals", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-approval-e2e-"))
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
        permissionMode: "ask",
        decisionSettings: { enabled: false },
        loadSettingsPermissions: false
      }
    )

    const approvalQueue = new ApprovalQueueController({
      onAllowPatternRule: (rule) => {
        session.addSessionAllowRule(rule.toolName, rule.pattern)
      }
    })

    let fetchCalls = 0
    const fetchImpl: typeof fetch = async () => {
      fetchCalls += 1
      if (fetchCalls === 1) {
        const chunk = JSON.stringify({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "call_write_1",
                    function: {
                      name: "write",
                      arguments: JSON.stringify({
                        filePath: "notes/first.txt",
                        content: "first file"
                      })
                    }
                  }
                ]
              }
            }
          ]
        })
        return new Response(`data: ${chunk}\n\ndata: [DONE]\n\n`, {
          status: 200,
          headers: { "content-type": "text/event-stream" }
        })
      }
      if (fetchCalls === 2) {
        // Second matching `write` under `notes/*` — should auto-allow via pattern rule `write:notes/*`!
        const chunk = JSON.stringify({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "call_write_2",
                    function: {
                      name: "write",
                      arguments: JSON.stringify({
                        filePath: "notes/second.txt",
                        content: "second file"
                      })
                    }
                  }
                ]
              }
            }
          ]
        })
        return new Response(`data: ${chunk}\n\ndata: [DONE]\n\n`, {
          status: 200,
          headers: { "content-type": "text/event-stream" }
        })
      }
      const finalChunk = JSON.stringify({
        choices: [{ delta: { content: "All done." }, finish_reason: "stop" }]
      })
      return new Response(`data: ${finalChunk}\n\ndata: [DONE]\n\n`, {
        status: 200,
        headers: { "content-type": "text/event-stream" }
      })
    }

    let approvalRequestsSeen = 0
    try {
      const events: Array<string> = []
      await Effect.runPromise(
        session
          .streamTurn("write two note files", {
            fetchImpl,
            onApprovalRequest: (req) => {
              approvalRequestsSeen += 1
              const promise = approvalQueue.enqueue(req)
              // Approve first request with option `3` (Allow pattern rule: `write:notes/*`)
              setTimeout(() => {
                approvalQueue.handleKey({ name: "3", sequence: "3" })
              }, 5)
              return promise
            }
          })
          .pipe(
            Stream.runForEach((event) =>
              Effect.sync(() => {
                events.push(event._tag)
              })
            )
          )
      )

      // Only the FIRST write prompted; the second matched `write:notes/*` automatically!
      expect(approvalRequestsSeen).toBe(1)
      expect(fs.readFileSync(path.join(tmpDir, "notes", "first.txt"), "utf8")).toBe("first file")
      expect(fs.readFileSync(path.join(tmpDir, "notes", "second.txt"), "utf8")).toBe("second file")
      expect(events).toContain("ToolCallResult")
      expect(events).toContain("Done")
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("renders queued prompt chips and bordered approval panel with keypress isolation in OpenTUI createTestRenderer (Bun)", () => {
    const pkgDir = path.resolve(import.meta.dirname, "..")
    const smokeScript = `
      import { BoxRenderable, TextareaRenderable } from "@opentui/core"
      import { createTestRenderer } from "@opentui/core/testing"
      import {
        ApprovalQueueController,
        COMPOSER_KEY_BINDINGS,
        PSIONIC_DARK_THEME,
        PromptQueue,
        TYPING_GUARD_HINT_TEXT,
        renderApprovalPanel,
        renderPromptQueueBar
      } from "./src/index.ts"

      const setup = await createTestRenderer({ width: 100, height: 28 })
      try {
        const { renderer, mockInput } = setup
        const dock = new BoxRenderable(renderer, {
          id: "test-dock",
          width: "100%",
          height: "100%",
          flexDirection: "column",
          justifyContent: "flex-end",
          backgroundColor: PSIONIC_DARK_THEME.surface.ground
        })
        const approvalBox = new BoxRenderable(renderer, { id: "test-approval", width: "100%", flexDirection: "column" })
        const queueBox = new BoxRenderable(renderer, { id: "test-queue", width: "100%", flexDirection: "column" })
        const composer = new TextareaRenderable(renderer, {
          id: "test-composer",
          width: "100%",
          minHeight: 1,
          maxHeight: 4,
          keyBindings: [...COMPOSER_KEY_BINDINGS]
        })
        dock.add(approvalBox)
        dock.add(queueBox)
        dock.add(composer)
        renderer.root.add(dock)
        composer.focus()

        let submittedCount = 0
        composer.onSubmit = () => {
          if (approval.hasPending()) return
          submittedCount += 1
        }

        const queue = new PromptQueue()
        queue.enqueue("run the full test suite", "next")
        queue.enqueue("fix lint warnings first", "now")
        renderPromptQueueBar(renderer, queueBox, PSIONIC_DARK_THEME, queue, { maxWidth: 96 })

        let clock = 1000
        const approval = new ApprovalQueueController({
          now: () => clock,
          onChange: () => {
            renderApprovalPanel(renderer, approvalBox, PSIONIC_DARK_THEME, approval, {
              nowMs: clock,
              composerText: composer.plainText
            })
          }
        })

        renderer.keyInput.on("keypress", (key) => {
          if (approval.hasPending()) {
            const res = approval.handleKey(key, { nowMs: clock, composerText: composer.plainText })
            if (res.handled) {
              key.preventDefault()
              return
            }
          }
        })

        approval.recordComposerKeystroke(clock)
        clock = 1100
        const pEdit = approval.enqueue({
          toolName: "edit",
          summary: "src/app.ts",
          rawArgs: JSON.stringify({ filePath: "src/app.ts", oldString: "const a = 1", newString: "const a = 2" }),
          reason: "ask before edits"
        })
        const pBash = approval.enqueue({
          toolName: "bash",
          summary: "rm -rf /tmp/demo",
          rawArgs: JSON.stringify({ command: "rm -rf /tmp/demo" }),
          reason: "destructive command requires approval"
        })

        await setup.renderOnce()
        const frame1 = setup.captureCharFrame()
        if (!frame1.includes("[Queued 2]") || !frame1.includes("↑ to edit")) throw new Error("Missing queue chips")
        if (!frame1.includes("Permission required · edit (1 of 2)")) throw new Error("Missing edit modal title")
        if (!frame1.includes("- const a = 1") || !frame1.includes("+ const a = 2")) throw new Error("Missing diff preview")
        if (!frame1.includes(TYPING_GUARD_HINT_TEXT)) throw new Error("Missing typing guard hint")

        // Typing in focused composer (including digits!) goes to composer, NEVER triggering approval
        await mockInput.typeText("fix 1")
        await setup.renderOnce()
        if (approval.size !== 2) throw new Error("Composer typing accidentally resolved approval")
        if (composer.plainText !== "fix 1") throw new Error("Expected composer to receive 'fix 1'")

        // Explicit Tab transfers focus to approval panel; Enter confirms edit without submitting composer
        mockInput.pressTab()
        composer.blur()
        await setup.renderOnce()
        mockInput.pressEnter()
        if ((await pEdit) !== "allow") throw new Error("Expected edit allow")
        if (submittedCount !== 0) throw new Error("Composer submitted during approval")

        // Second queued approval (bash) awaits explicit focus handoff or Esc deny
        await setup.renderOnce()
        const frame2 = setup.captureCharFrame()
        if (!frame2.includes("Permission required · bash (1 of 1)") || !frame2.includes("$ rm -rf /tmp/demo")) {
          throw new Error("Missing bash approval preview")
        }

        // Esc denies bash and clearing queue collapses both boxes cleanly
        mockInput.pressEscape()
        if ((await pBash) !== "deny") throw new Error("Expected bash deny")
        queue.clear()
        renderPromptQueueBar(renderer, queueBox, PSIONIC_DARK_THEME, queue, { maxWidth: 96 })
        await setup.renderOnce()
        const frame3 = setup.captureCharFrame()
        if (frame3.includes("[Queued") || frame3.includes("Permission required")) {
          throw new Error("Panels did not collapse when empty")
        }
        process.stdout.write("OPENTUI_TUI_VERIFIED")
      } finally {
        await setup.dispose()
      }
    `
    const out = execFileSync("bun", ["-e", smokeScript], {
      cwd: pkgDir,
      encoding: "utf8",
      timeout: 12_000
    })
    expect(out).toContain("OPENTUI_TUI_VERIFIED")
  })
})

describe("Immediate Enter Steer vs Option+Enter Queue", () => {
  it("stages FIFO steer prompts and tracks generation-scoped steer aborts cleanly", () => {
    const steer = new SteerController()
    expect(steer.hasPending()).toBe(false)
    expect(steer.isGenerationSteered(1)).toBe(false)

    steer.stage({ text: "redirect to B" })
    steer.markActiveTurnSteered(1)
    steer.stage({ text: "also check C" })
    expect(steer.hasPending()).toBe(true)
    expect(steer.isGenerationSteered(1)).toBe(true)
    expect(steer.isGenerationSteered(2)).toBe(false)

    expect(steer.takeNext()?.text).toBe("redirect to B")
    expect(steer.takeNext()?.text).toBe("also check C")
    expect(steer.takeNext()).toBeUndefined()
    expect(steer.hasPending()).toBe(false)

    // Generation marker remains until cleared on turn release
    expect(steer.isGenerationSteered(1)).toBe(true)
    steer.clearGeneration(1)
    expect(steer.isGenerationSteered(1)).toBe(false)

    // Manual cancel (Esc) clears staged steers AND active steer generation markers
    steer.stage({ text: "stale steer" })
    steer.markActiveTurnSteered(2)
    steer.clear()
    expect(steer.hasPending()).toBe(false)
    expect(steer.isGenerationSteered(2)).toBe(false)
  })

  it("maps Option+Enter / Alt+Enter to composer.queuePrompt and advertises steer vs queue in busy footer", () => {
    const fired: Array<string> = []
    const keymap = new KeymapDispatcher({ overrides: [] })
    keymap.setActiveContext("composer")
    keymap.setCommandHandler("composer.queuePrompt", () => {
      fired.push("composer.queuePrompt")
      return true
    })

    // Option+Enter / Alt+Enter (and numpad Enter) route to composer.queuePrompt
    expect(keymap.dispatch({ name: "return", meta: true }).handled).toBe(true)
    expect(keymap.dispatch({ name: "kpenter", meta: true }).handled).toBe(true)
    expect(fired).toEqual(["composer.queuePrompt", "composer.queuePrompt"])

    // Shift+Enter, Ctrl+Enter, and plain Enter pass through to TextareaRenderable (COMPOSER_KEY_BINDINGS)
    expect(keymap.dispatch({ name: "return", shift: true }).handled).toBe(false)
    expect(keymap.dispatch({ name: "return", ctrl: true }).handled).toBe(false)
    expect(keymap.dispatch({ name: "return" }).handled).toBe(false)

    const busyFooter = formatFooterRight(true)
    // Steer/queue hints live once inside BUSY_COMPOSER_PLACEHOLDER; the under-rail
    // footer reserves that slot for the Bitcoin balance badge + `esc interrupt`.
    expect(busyFooter).not.toContain("enter steer")
    expect(busyFooter).not.toContain("opt+enter queue")
    expect(busyFooter).toContain("esc interrupt")
  })

  it("executes real launchChatTui end-to-end: Enter steers immediately, Option+Enter queues until chain ends, and Esc cancels cleanly", () => {
    const pkgDir = path.resolve(import.meta.dirname, "..")
    const e2eScript = `
      import { createTestRenderer } from "@opentui/core/testing"
      import { launchChatTui } from "./src/tui/chatApp.ts"

      interface RecordedRequest {
        readonly id: number
        readonly lastUserText: string
        readonly aborted: () => boolean
        readonly finish: (reply: string) => void
      }

      const requests: Array<RecordedRequest> = []
      const sseChunk = (content: string, finishReason: string | null = null) =>
        "data: " + JSON.stringify({
          id: "chatcmpl-test",
          object: "chat.completion.chunk",
          choices: [{ index: 0, delta: content ? { content } : {}, finish_reason: finishReason }]
        }) + "\\n\\n"

      const server = Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        async fetch(req) {
          const url = new URL(req.url)
          if (url.pathname.endsWith("/models")) {
            return Response.json({ object: "list", data: [{ id: "test-model" }] })
          }
          if (!url.pathname.endsWith("/chat/completions")) {
            return new Response("not found", { status: 404 })
          }
          const body = await req.json()
          const messages = Array.isArray(body?.messages) ? body.messages : []
          let lastUserText = ""
          for (let i = messages.length - 1; i >= 0; i -= 1) {
            if (messages[i]?.role === "user") {
              lastUserText = typeof messages[i].content === "string"
                ? messages[i].content
                : JSON.stringify(messages[i].content)
              break
            }
          }

          let abortedFlag = false
          let finishController: ((reply: string) => void) | undefined
          const encoder = new TextEncoder()

          const stream = new ReadableStream({
            start(controller) {
              const id = requests.length + 1
              controller.enqueue(encoder.encode(sseChunk("working-" + id + " ")))
              req.signal.addEventListener("abort", () => {
                abortedFlag = true
                try { controller.close() } catch {}
              }, { once: true })
              finishController = (reply: string) => {
                if (abortedFlag) return
                try {
                  controller.enqueue(encoder.encode(sseChunk(reply, "stop")))
                  controller.enqueue(encoder.encode("data: [DONE]\\n\\n"))
                  controller.close()
                } catch {}
              }
              requests.push({
                id,
                lastUserText,
                aborted: () => abortedFlag,
                finish: (reply: string) => finishController?.(reply)
              })
            }
          })

          return new Response(stream, {
            headers: {
              "content-type": "text/event-stream",
              "cache-control": "no-cache"
            }
          })
        }
      })

      const waitFor = async (predicate: () => boolean, label: string, timeoutMs = 6000) => {
        const deadline = Date.now() + timeoutMs
        while (Date.now() < deadline) {
          if (predicate()) return
          await new Promise((r) => setTimeout(r, 15))
        }
        throw new Error("Timed out waiting for: " + label)
      }

      const setup = await createTestRenderer({ width: 120, height: 36 })
      let handle: any
      const tuiPromise = launchChatTui({
        renderer: setup.renderer,
        mode: "local",
        baseUrl: "http://127.0.0.1:" + server.port + "/v1",
        model: "test-model",
        apiKey: "test-key",
        noSessionPersistence: true,
        bare: true,
        themeName: "dark",
        onReady: (h) => {
          handle = h
        }
      })

      try {
        await waitFor(() => Boolean(handle), "TUI ready")
        await setup.renderOnce()

        // ─── Flow A: Plain Enter while streaming MUST steer immediately ───
        handle.setComposerText("turn one long chain")
        await setup.renderOnce()
        setup.mockInput.pressEnter()
        await waitFor(() => requests.length === 1, "Turn 1 started")
        await waitFor(() => handle.sessionStore.getState().activeTurnId !== undefined, "Turn 1 streaming")

        // While Turn 1 is still stalled mid-stream, type a steer prompt and press plain Enter
        handle.setComposerText("steer immediately to B")
        await setup.renderOnce()
        setup.mockInput.pressEnter()

        // Turn 1 MUST be aborted immediately and Turn 2 MUST start WITHOUT waiting for Turn 1!
        await waitFor(() => requests[0].aborted(), "Turn 1 aborted immediately by Enter steer")
        await waitFor(() => requests.length === 2, "Turn 2 dispatched immediately after steer")
        if (!requests[1].lastUserText.includes("steer immediately to B")) {
          throw new Error("Expected Turn 2 to be steered prompt, got: " + requests[1].lastUserText)
        }
        await setup.renderOnce()
        const frameAfterSteer = setup.captureCharFrame()
        if (frameAfterSteer.includes("[Queued")) {
          throw new Error("Enter steer must NOT show [Queued] chip bar")
        }

        // Complete Turn 2
        requests[1].finish("done-B")
        await waitFor(() => handle.sessionStore.getState().activeTurnId === undefined, "Turn 2 idle")
        await setup.renderOnce()
        const frameAfterB = setup.captureCharFrame()
        if (!frameAfterB.includes("done-B")) {
          throw new Error("Expected steered Turn 2 reply in transcript")
        }

        // ─── Flow B: Option+Enter while streaming MUST queue until chain ends ───
        handle.setComposerText("turn three chain")
        await setup.renderOnce()
        setup.mockInput.pressEnter()
        await waitFor(() => requests.length === 3, "Turn 3 started")
        await waitFor(() => handle.sessionStore.getState().activeTurnId !== undefined, "Turn 3 streaming")

        // Type follow-up and hit Option+Enter (meta+return)
        handle.setComposerText("queued after turn three")
        await setup.renderOnce()
        setup.mockInput.pressEnter({ meta: true })
        await setup.renderOnce()
        const frameQueued = setup.captureCharFrame()
        if (!frameQueued.includes("[Queued 1]")) {
          throw new Error("Expected [Queued 1] chip after Option+Enter, got:\\n" + frameQueued)
        }
        if (requests[2].aborted()) {
          throw new Error("Option+Enter must NOT abort the active Turn 3")
        }
        if (requests.length !== 3) {
          throw new Error("Option+Enter must NOT dispatch Turn 4 before Turn 3 completes")
        }

        // Now complete Turn 3 naturally -> queued prompt MUST auto-drain as Turn 4!
        requests[2].finish("done-3")
        await waitFor(() => requests.length === 4, "Queued prompt auto-drained as Turn 4")
        if (!requests[3].lastUserText.includes("queued after turn three")) {
          throw new Error("Expected Turn 4 to be queued prompt, got: " + requests[3].lastUserText)
        }

        // ─── Flow C: Option+Enter queued + Enter steers -> steer runs first, queued runs next ───
        handle.setComposerText("later queued item")
        await setup.renderOnce()
        setup.mockInput.pressEnter({ meta: true })
        await setup.renderOnce()

        handle.setComposerText("urgent steer right now")
        await setup.renderOnce()
        setup.mockInput.pressEnter()

        await waitFor(() => requests[3].aborted(), "Turn 4 aborted by urgent Enter steer")
        await waitFor(() => requests.length === 5, "Urgent steer dispatched as Turn 5")
        if (!requests[4].lastUserText.includes("urgent steer right now")) {
          throw new Error("Expected Turn 5 to be urgent steer, got: " + requests[4].lastUserText)
        }

        // Finish Turn 5 -> queued item ("later queued item") MUST drain as Turn 6!
        requests[4].finish("done-urgent")
        await waitFor(() => requests.length === 6, "Queued item drained as Turn 6 after steer finished")
        if (!requests[5].lastUserText.includes("later queued item")) {
          throw new Error("Expected Turn 6 to be later queued item, got: " + requests[5].lastUserText)
        }

        // ─── Flow D: Esc during streaming cancels cleanly & does NOT auto-drain queued items ───
        handle.setComposerText("wait behind esc")
        await setup.renderOnce()
        setup.mockInput.pressEnter({ meta: true })
        await setup.renderOnce()

        setup.mockInput.pressEscape()
        await waitFor(() => requests[5].aborted(), "Turn 6 aborted by Esc")
        await waitFor(() => handle.sessionStore.getState().activeTurnId === undefined, "Idle after Esc")
        await new Promise((r) => setTimeout(r, 80))
        if (requests.length !== 6) {
          throw new Error("Esc must NOT auto-drain queued items, got request count: " + requests.length)
        }
        await setup.renderOnce()
        const frameAfterEsc = setup.captureCharFrame()
        if (!frameAfterEsc.includes("[Queued 1]")) {
          throw new Error("Queued item should remain visible in [Queued 1] after Esc")
        }

        process.stdout.write("LIVE_STEER_AND_QUEUE_E2E_VERIFIED")
      } finally {
        try { await handle?.finishAndExit?.() } catch {}
        try { await tuiPromise } catch {}
        try { await setup.dispose() } catch {}
        server.stop(true)
      }
    `
    const out = execFileSync("bun", ["-e", e2eScript], {
      cwd: pkgDir,
      encoding: "utf8",
      timeout: 20_000
    })
    expect(out).toContain("LIVE_STEER_AND_QUEUE_E2E_VERIFIED")
  })

  propTest(
    "OMP-07: LiveSteeringChannel preserves strict FIFO ordering across interleaved live claims, deferrals, and round boundaries (#14890)",
    property(
      gen.array(
        gen.constantFrom(
          "enqueue" as const,
          "claim_accept" as const,
          "claim_defer" as const,
          "defer_pending" as const,
          "boundary" as const
        ),
        { minLength: 1, maxLength: 32 }
      ),
      (ops) => {
        const queue = new InMemoryLiveSteeringQueue()
        const channel = new LiveSteeringChannel(queue, 0)
        let enqueuedCount = 0
        let round = 0
        const deliveredSeq: Array<number> = []

        for (const op of ops) {
          if (op === "enqueue") {
            enqueuedCount += 1
            queue.enqueue({ id: `m_${enqueuedCount}`, text: `msg-${enqueuedCount}` })
          } else if (op === "claim_accept") {
            const hadDeferredBefore = channel.hasDeferred()
            const claim = channel.claimLive({ maxCount: 1 })
            if (hadDeferredBefore) {
              expect(claim).toBeUndefined()
            } else if (claim) {
              claim.accept()
              for (const accepted of channel.takeAcceptedForRound()) {
                deliveredSeq.push(Number.parseInt(accepted.text.slice("msg-".length), 10))
                expect(accepted.consumedAtRound).toBe(round)
                expect(accepted.deliveryKind).toBe("live")
              }
            }
          } else if (op === "claim_defer") {
            const claim = channel.claimLive({ maxCount: 1 })
            claim?.defer()
          } else if (op === "defer_pending") {
            channel.deferPendingToBoundary()
          } else {
            round += 1
            const drained = channel.drainRoundBoundary(round)
            for (const msg of drained) {
              deliveredSeq.push(Number.parseInt(msg.text.slice("msg-".length), 10))
              expect(msg.consumedAtRound).toBe(round)
              expect(msg.deliveryKind).toBe("boundary")
            }
          }
        }

        // Final boundary drain consumes all remaining deferred + queued messages
        round += 1
        for (const msg of channel.drainRoundBoundary(round)) {
          deliveredSeq.push(Number.parseInt(msg.text.slice("msg-".length), 10))
        }

        const expected = Array.from({ length: enqueuedCount }, (_, idx) => idx + 1)
        expect(deliveredSeq).toEqual(expected)
      }
    )
  )

  it("OMP-07: records mid-turn steering at exact round boundaries in JSONL with 1:1 loadSavedSession parity (#14890)", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "omp07-steer-transcript-"))
    const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), "omp07-steer-ws-"))
    try {
      const steerQueue = new InMemoryLiveSteeringQueue()
      const channel = new LiveSteeringChannel(steerQueue, 0)
      const transcript = createSessionTranscript({
        cwd: tmpWs,
        endpoint: mockEndpoint,
        homeDir: tmpHome
      })!
      expect(transcript).toBeDefined()

      let toolInvocations = 0
      const probeTool: WorkspaceTool = {
        name: "probe_step",
        origin: "builtin",
        description: "Test tool that simulates steering arrival mid-round",
        parameters: { type: "object", properties: {}, required: [] },
        readOnly: true,
        concurrencySafe: true,
        destructive: false,
        isEnabled: () => true,
        isReadOnly: () => true,
        isConcurrencySafe: () => true,
        isDestructive: () => false,
        summarizeArgs: () => "probe",
        executeRaw: () =>
          Effect.sync(() => {
            toolInvocations += 1
            if (toolInvocations === 1) {
              // Steering 1 arrives and gets deferred; Steering 2 arrives right behind it
              steerQueue.enqueue({ text: "steer-first-deferred" })
              const c1 = channel.claimLive({ maxCount: 1 })
              c1?.defer()
              steerQueue.enqueue({ text: "steer-second-behind" })
              // Attempting live claim for Steering 2 MUST return undefined (cannot leapfrog!)
              expect(channel.claimLive({ maxCount: 1 })).toBeUndefined()
            }
            return { ok: true, preview: "ok", content: `step-${toolInvocations}-done` }
          })
      }

      const seenRequestMessages: Array<ReadonlyArray<{ readonly role: string; readonly content: string }>> = []
      let roundIdx = 0
      const fakeFetch: typeof fetch = async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly messages: ReadonlyArray<{ readonly role: string; readonly content: string }>
        }
        seenRequestMessages.push(
          body.messages.map((m) => ({
            role: m.role,
            content: typeof m.content === "string" ? m.content : JSON.stringify(m.content)
          }))
        )
        roundIdx += 1
        const sseLines: Array<string> = []
        if (roundIdx === 1) {
          sseLines.push(
            `data: ${JSON.stringify({
              id: "cmpl-1",
              choices: [
                {
                  index: 0,
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_r1",
                        type: "function",
                        function: { name: "probe_step", arguments: "{}" }
                      }
                    ]
                  },
                  finish_reason: "tool_calls"
                }
              ]
            })}\n\n`
          )
        } else {
          sseLines.push(
            `data: ${JSON.stringify({
              id: "cmpl-2",
              choices: [
                {
                  index: 0,
                  delta: { content: "Acknowledged both steered instructions in order." },
                  finish_reason: "stop"
                }
              ]
            })}\n\n`
          )
        }
        sseLines.push("data: [DONE]\n\n")
        return new Response(sseLines.join(""), {
          status: 200,
          headers: { "content-type": "text/event-stream" }
        })
      }

      const session = new ChatSession(
        mockEndpoint,
        "You are a test agent.",
        [],
        "local",
        undefined,
        [probeTool],
        tmpWs,
        transcript,
        { homeDir: tmpHome, bare: true, decisionSettings: { enabled: false } }
      )

      await Effect.runPromise(
        Stream.runDrain(
          session.streamTurn("initial-task", {
            fetchImpl: fakeFetch,
            liveSteering: channel
          })
        )
      )
      await transcript.flush()

      // Round 2 model request saw initial-task -> tool result -> steer-first-deferred -> steer-second-behind
      expect(seenRequestMessages.length).toBe(2)
      const round2UserTexts = seenRequestMessages[1]!
        .filter((m) => m.role === "user")
        .map((m) => m.content)
      expect(round2UserTexts).toEqual([
        "initial-task",
        "steer-first-deferred",
        "steer-second-behind"
      ])

      // Inspect raw JSONL to verify `steered: true, round: 1` records sit right after `tool_call`
      const rawLines = fs
        .readFileSync(transcript.filePath, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>)
      const eventOrder = rawLines.map((r) =>
        r["type"] === "user_prompt"
          ? `user_prompt:${String(r["prompt"])}:steered=${String(Boolean(r["steered"]))}:round=${String(r["round"] ?? 0)}`
          : String(r["type"])
      )
      expect(eventOrder).toEqual([
        "session_start",
        "user_prompt:initial-task:steered=false:round=0",
        "tool_call",
        "user_prompt:steer-first-deferred:steered=true:round=1",
        "user_prompt:steer-second-behind:steered=true:round=1",
        "assistant_turn"
      ])

      // Verify `--resume` (`loadSavedSession`) reconstructs 1:1 identical message order!
      const reloaded = loadSavedSession(transcript.sessionId, { cwd: tmpWs, homeDir: tmpHome })
      expect(reloaded).toBeDefined()
      expect(
        reloaded!.history.map((m) => ({
          role: m.role,
          content: m.content
        }))
      ).toEqual(
        session.getHistory().map((m) => ({
          role: m.role,
          content: m.content
        }))
      )
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
      fs.rmSync(tmpWs, { recursive: true, force: true })
    }
  })
})

