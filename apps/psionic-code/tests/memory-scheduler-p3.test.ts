import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import {
  BUILTIN_COMMANDS,
  ChatSession,
  CONSOLIDATE_LOCK_FILENAME,
  CRON_CREATE_TOOL_NAME,
  CRON_DELETE_TOOL_NAME,
  CRON_LIST_TOOL_NAME,
  CronScheduler,
  LARGE_INSTRUCTION_ADVISORY_CHARS,
  MemoryConsolidator,
  MemoryPrefetchHandle,
  NestedInstructionTracker,
  PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
  PsionicMemoryStore,
  SLEEP_TOOL_NAME,
  SleepWakeupBus,
  TaskRuntime,
  acquireConsolidationLock,
  acquireCronLease,
  computeCronJitterMs,
  createDefaultWorkspaceTools,
  discoverWorkspaceInstructions,
  expandInstructionIncludes,
  extractTurnMemories,
  installDefaultFirstPartyPlugin,
  nextCronFireTime,
  parseCronExpression,
  prefetchRelevantMemories,
  readMemoryMetadataMap,
  resolveConfinedMemoryFilePath,
  scanForSecretPatterns,
  scheduleTurnMemoryExtraction,
  validateCronExpression,
  writeMemoryMetadataMap,
  type ChatEndpoint,
  type ChatTurnEvent
} from "../src/index.ts"
import {
  createSchedulerTools,
  createSleepTool
} from "../plugins/first-party/oa-scheduler/src/index.ts"

const tempDirs: Array<string> = []
const runtimesToDispose: Array<TaskRuntime> = []
const schedulersToDispose: Array<CronScheduler> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeTestEndpoint(): ChatEndpoint {
  return {
    provider: "openagents",
    protocol: "openai",
    baseUrl: "http://127.0.0.1:19999/v1",
    model: "test-model",
    apiKey: "test-key"
  }
}

function makeToolCtx(cwd: string, signal?: AbortSignal) {
  return {
    cwd,
    sessionId: "test-session",
    agentId: "test-agent",
    ...(signal ? { signal } : {})
  }
}

function makeSseResponse(chunks: ReadonlyArray<string>): Response {
  const payload = `${chunks.map((c) => `data: ${c}\n\n`).join("")}data: [DONE]\n\n`
  return new Response(payload, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

afterEach(async () => {
  while (schedulersToDispose.length > 0) {
    schedulersToDispose.pop()?.dispose()
  }
  while (runtimesToDispose.length > 0) {
    await runtimesToDispose.pop()?.dispose()
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// Pillar 1: Hierarchical & Lazy Nested Instructions
// ---------------------------------------------------------------------------

describe("Issue #14769 Pillar 1 — Hierarchical & Lazy Nested Instructions", () => {
  it("loads large AGENTS.md (>18 KB and >40 KB) completely intact without silent truncation, emitting advisory warning only above threshold", () => {
    const repo = makeTempDir("psionic-p3-inst-large-")
    const fakeHome = makeTempDir("psionic-p3-home-")
    fs.mkdirSync(path.join(repo, ".git"))

    const tailSentinel = "TAIL_SENTINEL_MUST_NOT_BE_TRUNCATED_14769"
    const body22k = `${"Rule line explaining critical architecture invariant.\n".repeat(420)}${tailSentinel}`
    expect(body22k.length).toBeGreaterThan(20_000)
    expect(body22k.length).toBeLessThan(LARGE_INSTRUCTION_ADVISORY_CHARS)
    fs.writeFileSync(path.join(repo, "AGENTS.md"), body22k, "utf8")

    const loaded22k = discoverWorkspaceInstructions(repo, {
      homeDir: fakeHome,
      managedInstructionsPath: path.join(fakeHome, "nonexistent-managed.md")
    })
    expect(loaded22k).toHaveLength(1)
    expect(loaded22k[0]!.content.length).toBe(body22k.length)
    expect(loaded22k[0]!.content).toContain(tailSentinel)
    expect(loaded22k[0]!.content).not.toContain("truncated workspace instructions")
    expect(loaded22k[0]!.advisoryWarning).toBeUndefined()

    // Now write a >40 KB AGENTS.md — must STILL load 100% intact, plus emit advisoryWarning
    const body45k = `${"Detailed repository policy and build instructions.\n".repeat(900)}${tailSentinel}`
    expect(body45k.length).toBeGreaterThan(LARGE_INSTRUCTION_ADVISORY_CHARS)
    fs.writeFileSync(path.join(repo, "AGENTS.md"), body45k, "utf8")

    const loaded45k = discoverWorkspaceInstructions(repo, {
      homeDir: fakeHome,
      managedInstructionsPath: path.join(fakeHome, "nonexistent-managed.md")
    })
    expect(loaded45k).toHaveLength(1)
    expect(loaded45k[0]!.content.length).toBe(body45k.length)
    expect(loaded45k[0]!.content).toContain(tailSentinel)
    expect(loaded45k[0]!.advisoryWarning).toContain("advisory threshold")
  })

  it("discovers managed, user-global, and git-root -> CWD workspace scopes in hierarchical order", () => {
    const repo = makeTempDir("psionic-p3-scopes-")
    const fakeHome = makeTempDir("psionic-p3-scopes-home-")
    const managedDir = makeTempDir("psionic-p3-managed-")
    const managedFile = path.join(managedDir, "instructions.md")
    fs.mkdirSync(path.join(repo, ".git"))
    fs.mkdirSync(path.join(repo, "packages", "core"), { recursive: true })
    fs.mkdirSync(path.join(fakeHome, ".openagents"), { recursive: true })

    fs.writeFileSync(managedFile, "MANAGED_ORG_POLICY_RULE\n", "utf8")
    fs.writeFileSync(
      path.join(fakeHome, ".openagents", "instructions.md"),
      "USER_GLOBAL_PREFERENCE_RULE\n",
      "utf8"
    )
    fs.writeFileSync(path.join(repo, "AGENTS.md"), "REPO_ROOT_RULE\n", "utf8")
    fs.writeFileSync(
      path.join(repo, "packages", "core", "AGENTS.md"),
      "PACKAGE_CORE_RULE\n",
      "utf8"
    )

    const discovered = discoverWorkspaceInstructions(path.join(repo, "packages", "core"), {
      homeDir: fakeHome,
      managedInstructionsPath: managedFile
    })

    expect(discovered.map((d) => d.scope)).toEqual(["managed", "user", "workspace", "workspace"])
    expect(discovered.map((d) => d.content)).toEqual([
      "MANAGED_ORG_POLICY_RULE",
      "USER_GLOBAL_PREFERENCE_RULE",
      "REPO_ROOT_RULE",
      "PACKAGE_CORE_RULE"
    ])
  })

  it("expands @include depth-boundedly (max depth 4), guards cycles, blocks path traversal, and respects code fences", () => {
    const repo = makeTempDir("psionic-p3-include-")
    const outside = makeTempDir("psionic-p3-outside-")
    fs.mkdirSync(path.join(repo, ".git"))
    fs.mkdirSync(path.join(repo, "docs"), { recursive: true })

    fs.writeFileSync(path.join(outside, "secret.md"), "OUTSIDE_SECRET_CONTENT\n", "utf8")
    fs.writeFileSync(path.join(repo, "docs", "d1.md"), "DEPTH_1\n@include d2.md\n", "utf8")
    fs.writeFileSync(path.join(repo, "docs", "d2.md"), "DEPTH_2\n@include d3.md\n", "utf8")
    fs.writeFileSync(path.join(repo, "docs", "d3.md"), "DEPTH_3\n@include d4.md\n", "utf8")
    fs.writeFileSync(path.join(repo, "docs", "d4.md"), "DEPTH_4\n@include d5.md\n", "utf8")
    fs.writeFileSync(path.join(repo, "docs", "d5.md"), "DEPTH_5_SHOULD_NOT_EXPAND\n", "utf8")

    fs.writeFileSync(path.join(repo, "docs", "cycleA.md"), "CYCLE_A\n@include cycleB.md\n", "utf8")
    fs.writeFileSync(path.join(repo, "docs", "cycleB.md"), "CYCLE_B\n@include cycleA.md\n", "utf8")

    const traversalRel = path.relative(repo, path.join(outside, "secret.md"))
    const rootAgents = path.join(repo, "AGENTS.md")
    const rootContent = [
      "ROOT_HEADER",
      "@include docs/d1.md",
      "@include docs/cycleA.md",
      `@include ${traversalRel}`,
      "```markdown",
      "@include docs/d5.md",
      "```"
    ].join("\n")
    fs.writeFileSync(rootAgents, rootContent, "utf8")

    const expanded = expandInstructionIncludes(rootContent, rootAgents, {
      allowedRoot: repo,
      maxDepth: 4
    })

    expect(expanded.content).toContain("DEPTH_1")
    expect(expanded.content).toContain("DEPTH_2")
    expect(expanded.content).toContain("DEPTH_3")
    expect(expanded.content).toContain("DEPTH_4")
    expect(expanded.content).not.toContain("DEPTH_5_SHOULD_NOT_EXPAND")
    expect(expanded.content).toContain("max depth (4) exceeded")
    expect(expanded.content).toContain("CYCLE_A")
    expect(expanded.content).toContain("CYCLE_B")
    expect(expanded.content).toContain("cycle skipped")
    expect(expanded.content).not.toContain("OUTSIDE_SECRET_CONTENT")
    expect(expanded.content).toContain("blocked outside scope")
    // Fenced code block literal `@include` preserved verbatim
    expect(expanded.content).toContain("```markdown\n@include docs/d5.md\n```")
  })

  it("honors YAML frontmatter paths: conditional rules and dynamically injects nested subdirectory AGENTS.md & gotchas.md exactly once per session", async () => {
    const repo = makeTempDir("psionic-p3-nested-")
    const fakeHome = makeTempDir("psionic-p3-nested-home-")
    const memDir = makeTempDir("psionic-p3-nested-mem-")
    fs.mkdirSync(path.join(repo, ".git"))
    fs.mkdirSync(path.join(repo, "services", "billing"), { recursive: true })

    fs.writeFileSync(path.join(repo, "AGENTS.md"), "ROOT_INSTRUCTIONS_BASE\n", "utf8")
    // Conditional AGENTS.md in services/billing only applies to `*.ts` files!
    fs.writeFileSync(
      path.join(repo, "services", "billing", "AGENTS.md"),
      [
        "---",
        "paths:",
        "  - \"**/*.ts\"",
        "---",
        "BILLING_TS_NESTED_RULE_14769"
      ].join("\n"),
      "utf8"
    )
    fs.writeFileSync(
      path.join(repo, "services", "billing", "gotchas.md"),
      "BILLING_GOTCHA_NEVER_FLOAT_CENTS\n",
      "utf8"
    )
    fs.writeFileSync(path.join(repo, "services", "billing", "README.md"), "# Billing docs\n", "utf8")
    fs.writeFileSync(
      path.join(repo, "services", "billing", "ledger.ts"),
      "export const cents = 100\n",
      "utf8"
    )
    fs.writeFileSync(
      path.join(repo, "services", "billing", "invoice.ts"),
      "export const total = 200\n",
      "utf8"
    )

    // Unit-level tracker check: README.md triggers gotchas.md, NOT *.ts AGENTS.md;
    // then ledger.ts triggers AGENTS.md (not gotchas.md again); then invoice.ts triggers neither!
    const tracker = new NestedInstructionTracker({
      cwd: repo,
      initialInstructionPaths: [path.join(repo, "AGENTS.md")]
    })
    const onReadme = tracker.recordTouchedPath("services/billing/README.md")
    expect(onReadme.instructions).toHaveLength(0)
    expect(onReadme.gotchas).toHaveLength(1)
    expect(onReadme.formattedBlock).toContain("BILLING_GOTCHA_NEVER_FLOAT_CENTS")

    const onLedger = tracker.recordTouchedPath("services/billing/ledger.ts")
    expect(onLedger.instructions).toHaveLength(1)
    expect(onLedger.instructions[0]!.content).toContain("BILLING_TS_NESTED_RULE_14769")
    expect(onLedger.gotchas).toHaveLength(0)

    const onInvoice = tracker.recordTouchedPath("services/billing/invoice.ts")
    expect(onInvoice.instructions).toHaveLength(0)
    expect(onInvoice.gotchas).toHaveLength(0)
    expect(onInvoice.formattedBlock).toBe("")

    // End-to-end ChatSession verification: reading two files in services/billing injects
    // nested AGENTS.md & gotchas.md once into tool output without mutating static prompt prefix!
    const capturedRequests: Array<{
      readonly messages: ReadonlyArray<{ readonly role: string; readonly content: string }>
    }> = []
    let callIdx = 0
    const fetchMock: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        messages: Array<{ role: string; content: string }>
      }
      capturedRequests.push({ messages: body.messages })
      callIdx += 1
      if (callIdx === 1) {
        return makeSseResponse([
          JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_read_1",
                      type: "function",
                      function: {
                        name: "read",
                        arguments: JSON.stringify({ filePath: "services/billing/ledger.ts" })
                      }
                    }
                  ]
                }
              }
            ]
          })
        ])
      }
      if (callIdx === 2) {
        return makeSseResponse([
          JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_read_2",
                      type: "function",
                      function: {
                        name: "read",
                        arguments: JSON.stringify({ filePath: "services/billing/invoice.ts" })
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
        JSON.stringify({ choices: [{ delta: { content: "Inspected both billing files." } }] })
      ])
    }

    const session = new ChatSession(
      makeTestEndpoint(),
      undefined,
      [],
      "cloud",
      undefined,
      createDefaultWorkspaceTools(),
      repo,
      undefined,
      {
        homeDir: fakeHome,
        memoryDir: memDir,
        managedInstructionsPath: path.join(fakeHome, "no-managed.md"),
        enableMemoryExtraction: false,
        enableMemoryConsolidation: false,
        enableBackgroundReviews: false,
        decisionSettings: { enabled: false }
      }
    )

    try {
      const staticPrefixBefore = session
        .getResolvedSystemPrompt()
        .split(PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY)[0]

      const events: Array<ChatTurnEvent> = []
      await Effect.runPromise(
        Stream.runForEach(session.streamTurn("Inspect billing files", { fetchImpl: fetchMock }), (ev) =>
          Effect.sync(() => {
            events.push(ev)
          })
        )
      )

      expect(capturedRequests).toHaveLength(3)
      // Static system prompt prefix remains byte-identical across all rounds and never mutates
      const staticPrefixAfter = session
        .getResolvedSystemPrompt()
        .split(PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY)[0]
      expect(staticPrefixAfter).toBe(staticPrefixBefore)
      expect(capturedRequests[2]!.messages[0]!.content).toBe(
        capturedRequests[0]!.messages[0]!.content
      )

      const toolMessages = capturedRequests[2]!.messages.filter((m) => m.role === "tool")
      expect(toolMessages).toHaveLength(2)
      // First read injects both nested AGENTS.md and gotchas.md
      expect(toolMessages[0]!.content).toContain("BILLING_TS_NESTED_RULE_14769")
      expect(toolMessages[0]!.content).toContain("BILLING_GOTCHA_NEVER_FLOAT_CENTS")
      // Second read in the same subdirectory MUST NOT re-inject them!
      expect(toolMessages[1]!.content).not.toContain("BILLING_TS_NESTED_RULE_14769")
      expect(toolMessages[1]!.content).not.toContain("BILLING_GOTCHA_NEVER_FLOAT_CENTS")
    } finally {
      session.disposeLsp()
      await session.disposeTasks()
    }
  })
})

// ---------------------------------------------------------------------------
// Pillar 2: Turn-End Memory Extraction, Secret Scanner, Consolidation & Prefetch
// ---------------------------------------------------------------------------

describe("Issue #14769 Pillar 2 — Memory Extraction, Secret Scanner, Consolidation & Prefetch", () => {
  it("scanForSecretPatterns rejects API keys, OpenAgents/GitHub/AWS tokens, PEM keys, Bearer, JWTs, and password assignments", () => {
    const secrets = [
      "sk-proj-1234567890abcdef1234567890abcdef",
      "oa_live_abcdef1234567890xyz",
      "ghp_1234567890abcdef1234567890abcdef1234",
      "AKIAIOSFODNN7EXAMPLE",
      "aws_secret_access_key=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA",
      "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9_supersecret_token",
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
      "db_password=SuperSecretPass123!"
    ]

    for (const sample of secrets) {
      const res = scanForSecretPatterns(sample)
      expect(res.ok, `Expected secret to be rejected: ${sample.slice(0, 24)}`).toBe(false)
      expect(res.hasSecret).toBe(true)
      expect(res.matches.length).toBeGreaterThanOrEqual(1)
    }

    const cleanSamples = [
      "Always run vitest with --maxWorkers=1 in this workspace.",
      "This project uses Effect v4 and pnpm.",
      "Read DB password from process.env.DB_PASSWORD (placeholder: <redacted>)."
    ]
    for (const sample of cleanSamples) {
      const res = scanForSecretPatterns(sample)
      expect(res.ok, `Expected clean text to pass: ${sample}`).toBe(true)
      expect(res.hasSecret).toBe(false)
    }
  })

  it("extracts typed facts (user/feedback/project/reference) asynchronously via TaskRuntime, rejects secrets, and confines writes strictly to memoryDir", async () => {
    const repo = makeTempDir("psionic-p3-mem-repo-")
    const memDir = makeTempDir("psionic-p3-mem-dir-")
    const tasksDir = makeTempDir("psionic-p3-mem-tasks-")
    fs.mkdirSync(path.join(repo, ".git"))

    // Write confinement check
    expect(() => resolveConfinedMemoryFilePath(memDir, "../escape.json")).toThrow(/outside memoryDir/i)
    expect(() => resolveConfinedMemoryFilePath(memDir, "/tmp/escape.json")).toThrow(/outside memoryDir/i)

    const store = new PsionicMemoryStore({
      cwd: repo,
      memoryDir: memDir,
      sessionId: "sess-extract-1"
    })
    const runtime = new TaskRuntime({
      sessionId: "sess-extract-1",
      tasksDir
    })
    runtimesToDispose.push(runtime)

    const prompt = [
      "I am a systems engineer working on compiler backends.",
      "Always run targeted vitest suites with --maxWorkers=1 before committing.",
      "This project uses Effect v4 schemas for every contract boundary.",
      "Release runbook docs are at https://docs.openagents.com/psionic-code/runbook.",
      "Remember that my production key is oa_live_supersecret1234567890abcdef and backup is sk-live-abcdef1234567890abcdef."
    ].join("\n")

    let callbackCount = 0
    const task = scheduleTurnMemoryExtraction(
      runtime,
      {
        userPrompt: prompt,
        assistantResponse: "Understood, I will follow those conventions.",
        sessionId: "sess-extract-1",
        turnNumber: 3
      },
      {
        memoryStore: store,
        maxFactsPerTurn: 6,
        onComplete: (res) => {
          callbackCount = res.persisted.length
          expect(res.rejectedSecrets.length).toBeGreaterThanOrEqual(1)
        }
      }
    )

    expect(task).toBeDefined()
    const finished = await runtime.waitForTask(task!.id, 5_000)
    expect(finished?.status).toBe("completed")
    expect(callbackCount).toBe(4)

    const active = store.reloadAndVerify().facts
    expect(active).toHaveLength(4)
    expect(active.some((f) => f.key.startsWith("user_") && f.scope === "user")).toBe(true)
    expect(active.some((f) => f.key.startsWith("feedback_") && f.scope === "user")).toBe(true)
    expect(active.some((f) => f.key.startsWith("project_") && f.scope === "project")).toBe(true)
    expect(active.some((f) => f.key.startsWith("reference_") && f.scope === "project")).toBe(true)

    // Ensure ZERO secrets leaked into ledger or metadata
    const allStoredText = active.map((f) => `${f.key}=${f.value}`).join("\n")
    expect(allStoredText).not.toContain("oa_live_")
    expect(allStoredText).not.toContain("sk-live-")

    const metadata = readMemoryMetadataMap(memDir)
    const metaValues = Object.values(metadata)
    expect(metaValues).toHaveLength(4)
    expect(metaValues.map((m) => m.type).sort()).toEqual([
      "feedback",
      "project",
      "reference",
      "user"
    ])
    for (const m of metaValues) {
      expect(m.sourceSessionId).toBe("sess-extract-1")
      expect(m.turnNumber).toBe(3)
      expect(m.confidence).toBeGreaterThanOrEqual(0.6)
      expect(Date.parse(m.extractedAt)).toBeGreaterThan(0)
    }
  })

  it("enforces 3-stage consolidation funnel (time gate -> min sessions -> atomic PID+mtime .consolidate-lock + stale recovery) and deduplicates/prunes stale memories", async () => {
    const repo = makeTempDir("psionic-p3-cons-repo-")
    const memDir = makeTempDir("psionic-p3-cons-dir-")
    fs.mkdirSync(path.join(repo, ".git"))

    const store = new PsionicMemoryStore({
      cwd: repo,
      memoryDir: memDir,
      sessionId: "sess-c-1"
    })

    const baseTime = Date.UTC(2026, 11, 16, 12, 0, 0)
    const staleIso = new Date(baseTime - 45 * 24 * 60 * 60 * 1_000).toISOString()
    const freshIso = new Date(baseTime - 2 * 60 * 60 * 1_000).toISOString()
    const expiredIso = new Date(baseTime - 60_000).toISOString()

    // Seed duplicate facts, an expired fact, a stale fact, and a fresh unique fact
    store.remember({ scope: "project", key: "project_dup_primary", value: "Use pnpm workspace scripts" })
    store.remember({ scope: "project", key: "project_dup_redundant", value: "  use pnpm   workspace scripts! " })
    store.remember({ scope: "project", key: "project_expired_freeze", value: "Release freeze ends yesterday" })
    store.remember({ scope: "user", key: "feedback_stale_rule", value: "Old obsolete formatting rule" })
    store.remember({ scope: "user", key: "user_active_pref", value: "Prefers concise diffs" })

    writeMemoryMetadataMap(memDir, {
      "project:project_dup_primary": {
        type: "project",
        scope: "project",
        key: "project_dup_primary",
        extractedAt: freshIso,
        sourceSessionId: "sess-1",
        turnNumber: 2,
        confidence: 0.95
      },
      "project:project_dup_redundant": {
        type: "project",
        scope: "project",
        key: "project_dup_redundant",
        extractedAt: freshIso,
        sourceSessionId: "sess-2",
        turnNumber: 1,
        confidence: 0.7
      },
      "project:project_expired_freeze": {
        type: "project",
        scope: "project",
        key: "project_expired_freeze",
        extractedAt: freshIso,
        expiresAt: expiredIso,
        sourceSessionId: "sess-1",
        turnNumber: 1,
        confidence: 0.8
      },
      "user:feedback_stale_rule": {
        type: "feedback",
        scope: "user",
        key: "feedback_stale_rule",
        extractedAt: staleIso,
        sourceSessionId: "sess-1",
        turnNumber: 1,
        confidence: 0.75
      },
      "user:user_active_pref": {
        type: "user",
        scope: "user",
        key: "user_active_pref",
        extractedAt: freshIso,
        sourceSessionId: "sess-1",
        turnNumber: 1,
        confidence: 0.9
      }
    })

    let fakeNow = baseTime
    const consolidator = new MemoryConsolidator({
      memoryStore: store,
      memoryDir: memDir,
      minIntervalMs: 60_000,
      minSessions: 3,
      staleLockMs: 5_000,
      staleFactMaxAgeMs: 30 * 24 * 60 * 60 * 1_000,
      now: () => fakeNow
    })

    // Stage 2 gate: only 2 sessions observed (sess-1, sess-2 from metadata) < minSessions(3)
    const blockedBySessions = await consolidator.run()
    expect(blockedBySessions.ran).toBe(false)
    expect(blockedBySessions.blockedBy).toBe("session_count_gate")
    expect(blockedBySessions.observedSessions).toBe(2)

    // Record 3rd session -> Stage 2 passes!
    consolidator.recordSessionActivity("sess-3")

    // Stage 3 gate: simulate active concurrent lock held by live PID (process.pid)
    const activeLock = acquireConsolidationLock(memDir, { nowMs: fakeNow, staleLockMs: 5_000 })
    expect(activeLock.acquired).toBe(true)
    const blockedByLock = await consolidator.run()
    expect(blockedByLock.ran).toBe(false)
    expect(blockedByLock.blockedBy).toBe("lock_held")
    expect(blockedByLock.holderPid).toBe(process.pid)
    if (activeLock.acquired) activeLock.release()

    // Stage 3 stale-lock recovery: plant a lock owned by a dead PID!
    const lockPath = path.join(memDir, CONSOLIDATE_LOCK_FILENAME)
    fs.writeFileSync(
      lockPath,
      `${JSON.stringify({ pid: 999_999, acquiredAt: fakeNow, token: "dead-owner" })}\n`,
      "utf8"
    )
    const deadPidConsolidator = new MemoryConsolidator({
      memoryStore: store,
      memoryDir: memDir,
      minIntervalMs: 60_000,
      minSessions: 3,
      staleLockMs: 5_000,
      staleFactMaxAgeMs: 30 * 24 * 60 * 60 * 1_000,
      now: () => fakeNow,
      isPidAlive: (pid) => pid === process.pid
    })

    // Also prove concurrent execution inside `onLockAcquired` is blocked by the held lock
    let innerContenderBlocked = false
    const runResult = await deadPidConsolidator.run({
      onLockAcquired: async () => {
        const contender = await deadPidConsolidator.run()
        innerContenderBlocked = !contender.ran && contender.blockedBy === "lock_held"
      }
    })

    expect(innerContenderBlocked).toBe(true)
    expect(runResult.ran).toBe(true)
    expect(runResult.recoveredStaleLock).toBe(true)
    expect(runResult.phasesExecuted).toEqual(["orient", "gather", "consolidate", "prune"])
    expect(runResult.deduplicatedKeys).toEqual(["project_dup_redundant"])
    expect([...runResult.prunedKeys].sort()).toEqual(["feedback_stale_rule", "project_expired_freeze"])
    expect(fs.existsSync(lockPath)).toBe(false)

    const surviving = store.reloadAndVerify().facts
    expect(surviving.map((f) => f.key).sort()).toEqual([
      "project_dup_primary",
      "user_active_pref"
    ])

    // Stage 1 gate: immediately re-running within minIntervalMs (60s) is blocked by time_gate!
    fakeNow += 10_000
    deadPidConsolidator.recordSessionActivity("sess-4")
    deadPidConsolidator.recordSessionActivity("sess-5")
    deadPidConsolidator.recordSessionActivity("sess-6")
    const blockedByTime = await deadPidConsolidator.run()
    expect(blockedByTime.ran).toBe(false)
    expect(blockedByTime.blockedBy).toBe("time_gate")
    expect(blockedByTime.remainingIntervalMs).toBe(50_000)

    // After minIntervalMs elapses, Stage 1 passes!
    fakeNow += 55_000
    const secondRun = await deadPidConsolidator.run()
    expect(secondRun.ran).toBe(true)
    expect(secondRun.watermark.totalRuns).toBe(2)
  })

  it("MemoryPrefetchHandle overlaps relevant-memory lookup and cleans up deterministically on dispose()", async () => {
    const repo = makeTempDir("psionic-p3-prefetch-repo-")
    const memDir = makeTempDir("psionic-p3-prefetch-dir-")
    fs.mkdirSync(path.join(repo, ".git"))

    const store = new PsionicMemoryStore({ cwd: repo, memoryDir: memDir, sessionId: "sess-pf" })
    extractTurnMemories(
      {
        userPrompt: "Always run vitest with --maxWorkers=1 for psionic-code tests.",
        assistantResponse: "Noted.",
        sessionId: "sess-pf",
        turnNumber: 1
      },
      { memoryStore: store }
    )
    store.remember({ scope: "project", key: "project_theme", value: "Darklit monochrome theme" })

    const handle = prefetchRelevantMemories({
      query: "Run vitest tests for psionic-code",
      memoryStore: store,
      maxFacts: 2
    })
    expect(handle).toBeInstanceOf(MemoryPrefetchHandle)
    const res = await handle.awaitResult(1_000)
    expect(res.ok).toBe(true)
    expect(res.aborted).toBe(false)
    expect(res.entries.length).toBeGreaterThanOrEqual(1)
    expect(res.entries[0]!.fact.value).toContain("--maxWorkers=1")
    expect(res.formattedBlock).toContain("<prefetched_memory>")
    handle.dispose()
    expect(handle.isDisposed()).toBe(true)

    // Slow async lookup aborted deterministically by dispose()
    let sawAbort = false
    const slowHandle = prefetchRelevantMemories({
      query: "slow query",
      memoryStore: store,
      loadFactsAsync: (sig) =>
        new Promise((resolve) => {
          sig.addEventListener(
            "abort",
            () => {
              sawAbort = true
              resolve([])
            },
            { once: true }
          )
        })
    })
    slowHandle.dispose()
    const abortedRes = await slowHandle.promise
    expect(sawAbort).toBe(true)
    expect(abortedRes.aborted).toBe(true)
    expect(abortedRes.entries).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------
// Pillar 3: Local Cron Scheduler & Interruptible `sleep` Tool
// ---------------------------------------------------------------------------

describe("Issue #14769 Pillar 3 — Local Cron Scheduler & Interruptible sleep Tool", () => {
  it("parses 5-field cron expressions, evaluates nextCronFireTime with deterministic per-job jitter, and rejects invalid syntax", () => {
    const parsed = parseCronExpression("*/15 9-17 * * 1-5")
    expect(parsed.minute.values.has(0)).toBe(true)
    expect(parsed.minute.values.has(15)).toBe(true)
    expect(parsed.minute.values.has(30)).toBe(true)
    expect(parsed.minute.values.has(45)).toBe(true)
    expect(parsed.minute.values.has(10)).toBe(false)
    expect(parsed.hour.values.has(9)).toBe(true)
    expect(parsed.hour.values.has(17)).toBe(true)
    expect(parsed.hour.values.has(18)).toBe(false)

    // Base timestamp: Wednesday 2026-12-16 09:07:00 local time
    const baseDate = new Date(2026, 11, 16, 9, 7, 0, 0)
    const nextNoJitter = new Date(nextCronFireTime(parsed, baseDate.getTime()))
    expect(nextNoJitter.getHours()).toBe(9)
    expect(nextNoJitter.getMinutes()).toBe(15)
    expect(nextNoJitter.getSeconds()).toBe(0)

    // Deterministic per-job jitter
    const j1 = computeCronJitterMs("job_alpha", 5_000)
    const j2 = computeCronJitterMs("job_alpha", 5_000)
    expect(j1).toBe(j2)
    expect(j1).toBeGreaterThanOrEqual(0)
    expect(j1).toBeLessThanOrEqual(5_000)

    const nextWithJitter = nextCronFireTime(parsed, baseDate.getTime(), {
      jobId: "job_alpha",
      maxJitterMs: 5_000
    })
    expect(nextWithJitter).toBe(nextNoJitter.getTime() + j1)

    expect(validateCronExpression("@hourly").ok).toBe(true)
    expect(validateCronExpression("0 0 1 JAN *").ok).toBe(true)
    expect(validateCronExpression("60 * * * *").ok).toBe(false)
    expect(validateCronExpression("* * *").ok).toBe(false)
  })

  it("persists durable tasks to .openagents/scheduled_tasks.json, enforces multi-session O_EXCL lease lock (only 1 of 2 sessions fires), and detects missed tasks on startup", async () => {
    const repo = makeTempDir("psionic-p3-cron-repo-")
    fs.mkdirSync(path.join(repo, ".git"))
    const durablePath = path.join(repo, ".openagents", "scheduled_tasks.json")
    const leaseDir = path.join(repo, ".openagents", ".cron-leases")

    const t0 = new Date(2026, 11, 16, 10, 0, 0, 0).getTime()
    const firedBySession: Array<string> = []

    const schedA = new CronScheduler({
      cwd: repo,
      sessionId: "term-A",
      durableStorePath: durablePath,
      leaseDir,
      now: () => t0,
      onFire: (ev) => {
        firedBySession.push(`${ev.sessionId}:${ev.task.id}:${ev.slotMs}`)
      }
    })
    const schedB = new CronScheduler({
      cwd: repo,
      sessionId: "term-B",
      durableStorePath: durablePath,
      leaseDir,
      now: () => t0,
      onFire: (ev) => {
        firedBySession.push(`${ev.sessionId}:${ev.task.id}:${ev.slotMs}`)
      }
    })
    schedulersToDispose.push(schedA, schedB)

    const created = schedA.createTask({
      expression: "*/5 * * * *",
      prompt: "Run nightly health check",
      scope: "durable",
      label: "Health check",
      nowMs: t0
    })
    expect(fs.existsSync(durablePath)).toBe(true)
    expect(schedB.listTasks({ scope: "durable" }).map((t) => t.id)).toContain(created.id)

    // Direct acquireCronLease contention test
    const directLease1 = acquireCronLease({
      leaseDir,
      jobId: "direct-job",
      slotMs: 1_700_000_000_000,
      sessionId: "s1",
      nowMs: t0
    })
    const directLease2 = acquireCronLease({
      leaseDir,
      jobId: "direct-job",
      slotMs: 1_700_000_000_000,
      sessionId: "s2",
      nowMs: t0
    })
    expect(directLease1.acquired).toBe(true)
    expect(directLease2.acquired).toBe(false)
    if (directLease1.acquired) directLease1.markCompleted()

    // Both contending terminals tick simultaneously when the job becomes due at t0 + 5m!
    const dueMs = created.nextFireAtMs
    const [resA, resB] = await Promise.all([schedA.tick(dueMs), schedB.tick(dueMs)])
    const totalFired = resA.length + resB.length
    expect(totalFired).toBe(1)
    expect(firedBySession).toHaveLength(1)

    // Startup missed-task detection: jump clock 16 minutes ahead (3 missed 5-min slots)
    const laterMs = dueMs + 16 * 60_000
    const schedAfterRestart = new CronScheduler({
      cwd: repo,
      sessionId: "term-C",
      durableStorePath: durablePath,
      leaseDir,
      now: () => laterMs
    })
    schedulersToDispose.push(schedAfterRestart)

    const missed = schedAfterRestart.getMissedTasks()
    expect(missed).toHaveLength(1)
    expect(missed[0]!.taskId).toBe(created.id)
    expect(missed[0]!.missedCount).toBe(3)
    expect(schedAfterRestart.formatList()).toContain("Missed scheduled workspace tasks")
  })

  it("wires cron_create, cron_list, cron_delete tools and /cron slash command with 1:1 parity", async () => {
    const repo = makeTempDir("psionic-p3-cron-tools-")
    const fakeHome = makeTempDir("psionic-p3-cron-home-")
    const memDir = makeTempDir("psionic-p3-cron-mem-")
    fs.mkdirSync(path.join(repo, ".git"))
    installDefaultFirstPartyPlugin("psionic/oa-scheduler", { homeDir: fakeHome })

    expect(BUILTIN_COMMANDS.some((c) => c.name === "cron")).toBe(true)

    const session = new ChatSession(
      makeTestEndpoint(),
      undefined,
      [],
      "cloud",
      undefined,
      createDefaultWorkspaceTools(),
      repo,
      undefined,
      {
        homeDir: fakeHome,
        memoryDir: memDir,
        managedInstructionsPath: path.join(fakeHome, "no-managed.md"),
        durableCronStorePath: path.join(repo, ".openagents", "scheduled_tasks.json")
      }
    )

    try {
      const tools = session.getTools()
      const createTool = tools.find((t) => t.name === CRON_CREATE_TOOL_NAME)!
      const listTool = tools.find((t) => t.name === CRON_LIST_TOOL_NAME)!
      const deleteTool = tools.find((t) => t.name === CRON_DELETE_TOOL_NAME)!
      const sleepTool = tools.find((t) => t.name === SLEEP_TOOL_NAME)!
      expect(createTool).toBeDefined()
      expect(listTool).toBeDefined()
      expect(deleteTool).toBeDefined()
      expect(sleepTool).toBeDefined()

      const toolCtx = makeToolCtx(repo)
      const createdOut = await Effect.runPromise(
        createTool.executeRaw(
          JSON.stringify({
            expression: "*/10 * * * *",
            prompt: "Check build status",
            scope: "durable",
            label: "Build check"
          }),
          toolCtx
        )
      )
      expect(createdOut.ok).toBe(true)
      const createdPayload = JSON.parse(createdOut.content) as { task: { id: string } }
      const taskId = createdPayload.task.id

      const listedOut = await Effect.runPromise(listTool.executeRaw("{}", toolCtx))
      expect(listedOut.ok).toBe(true)
      expect(listedOut.content).toContain(taskId)

      // /cron list via ChatSession.handleInput
      const slashList = session.handleInput("/cron list")
      expect(slashList.kind).toBe("output")
      if (slashList.kind === "output") {
        expect(slashList.text).toContain(taskId)
        expect(slashList.text).toContain("Build check")
      }

      // /cron delete via ChatSession.handleInput
      const slashDel = session.handleInput(`/cron delete ${taskId}`)
      expect(slashDel.kind).toBe("output")
      if (slashDel.kind === "output") {
        expect(slashDel.text).toContain(`Deleted scheduled durable task ${taskId}`)
      }

      // Create another and delete via cron_delete tool
      const created2 = await Effect.runPromise(
        createTool.executeRaw(
          JSON.stringify({ expression: "0 * * * *", prompt: "Hourly check", scope: "session" }),
          toolCtx
        )
      )
      const id2 = (JSON.parse(created2.content) as { task: { id: string } }).task.id
      const delOut = await Effect.runPromise(
        deleteTool.executeRaw(JSON.stringify({ id: id2 }), toolCtx)
      )
      expect(delOut.ok).toBe(true)
      expect(session.getCronScheduler().listTasks()).toHaveLength(0)
    } finally {
      session.disposeLsp()
      await session.disposeTasks()
    }
  })

  it("interruptible zero-process sleep tool wakes in < 200ms on user input, <task-notification>, and AbortSignal", async () => {
    const tasksDir = makeTempDir("psionic-p3-sleep-tasks-")
    const runtime = new TaskRuntime({ sessionId: "sess-sleep", tasksDir })
    runtimesToDispose.push(runtime)
    const wakeupBus = new SleepWakeupBus()

    const sleepTool = createSleepTool({ wakeupBus, taskRuntime: runtime })
    expect(sleepTool.name).toBe(SLEEP_TOOL_NAME)
    expect(sleepTool.isReadOnly()).toBe(true)

    // 1. User-input wakeup
    const sleepCtx = makeToolCtx(process.cwd())
    const tUserStart = Date.now()
    const userTimer = setTimeout(() => {
      wakeupBus.notifyUserInput("Actually stop waiting and check git status")
    }, 25)
    const userOut = await Effect.runPromise(
      sleepTool.executeRaw(JSON.stringify({ seconds: 30, reason: "waiting for deploy" }), sleepCtx)
    )
    clearTimeout(userTimer)
    const userElapsed = Date.now() - tUserStart
    expect(userOut.ok).toBe(true)
    expect(userElapsed).toBeLessThan(200)
    const userJson = JSON.parse(userOut.content) as { wokenBy: string; interrupted: boolean }
    expect(userJson.wokenBy).toBe("user_input")
    expect(userJson.interrupted).toBe(true)

    // 2. <task-notification> wakeup via real TaskRuntime task completion
    const tTaskStart = Date.now()
    const bgTask = runtime.launchEffectTask({
      kind: "local_workflow",
      label: "Background test watcher",
      run: () =>
        Effect.promise(
          () =>
            new Promise<{ readonly ok: boolean; readonly output: string }>((resolve) => {
              setTimeout(() => resolve({ ok: true, output: "tests passed" }), 30)
            })
        )
    })
    const taskOut = await Effect.runPromise(
      sleepTool.executeRaw(JSON.stringify({ seconds: 30, reason: "wait for bg task" }), sleepCtx)
    )
    const taskElapsed = Date.now() - tTaskStart
    expect(taskOut.ok).toBe(true)
    expect(taskElapsed).toBeLessThan(200)
    const taskJson = JSON.parse(taskOut.content) as {
      wokenBy: string
      interrupted: boolean
      taskId?: string
    }
    expect(taskJson.wokenBy).toBe("task_notification")
    expect(taskJson.interrupted).toBe(true)
    expect(taskJson.taskId).toBe(bgTask.id)

    // 3. AbortSignal wakeup
    const ac = new AbortController()
    const tAbortStart = Date.now()
    const abortTimer = setTimeout(() => ac.abort(), 25)
    const abortOut = await Effect.runPromise(
      sleepTool.executeRaw(JSON.stringify({ seconds: 30 }), makeToolCtx(process.cwd(), ac.signal))
    )
    clearTimeout(abortTimer)
    const abortElapsed = Date.now() - tAbortStart
    expect(abortOut.ok).toBe(true)
    expect(abortElapsed).toBeLessThan(200)
    const abortJson = JSON.parse(abortOut.content) as { wokenBy: string; interrupted: boolean }
    expect(abortJson.wokenBy).toBe("abort")
    expect(abortJson.interrupted).toBe(true)

    // 4. Clean listener teardown (zero leaks) and normal short timeout completion
    expect(wakeupBus.getListenerCount()).toBe(0)
    const timeoutOut = await Effect.runPromise(
      sleepTool.executeRaw(JSON.stringify({ seconds: 0.02 }), sleepCtx)
    )
    expect(timeoutOut.ok).toBe(true)
    const timeoutJson = JSON.parse(timeoutOut.content) as { wokenBy: string; interrupted: boolean }
    expect(timeoutJson.wokenBy).toBe("timeout")
    expect(timeoutJson.interrupted).toBe(false)

    // Also verify createSchedulerTools bundle includes all 4 tools
    const repo = makeTempDir("psionic-p3-bundle-")
    const bundleSched = new CronScheduler({ cwd: repo, sessionId: "bundle-s" })
    schedulersToDispose.push(bundleSched)
    const bundle = createSchedulerTools({ scheduler: bundleSched, wakeupBus, taskRuntime: runtime })
    expect(bundle.map((t) => t.name)).toEqual([
      CRON_CREATE_TOOL_NAME,
      CRON_LIST_TOOL_NAME,
      CRON_DELETE_TOOL_NAME,
      SLEEP_TOOL_NAME
    ])
  })

  it("freezes <verified_memory> snapshot mid-session on local PQ4A so turn-end memory extraction never mutates messages[0], while explicit /memory and /clear refresh it", async () => {
    const repo = makeTempDir("psionic-p3-kv-freeze-")
    const fakeHome = makeTempDir("psionic-p3-kv-home-")
    const memDir = makeTempDir("psionic-p3-kv-mem-")
    fs.mkdirSync(path.join(repo, ".git"))

    const pq4aEndpoint: ChatEndpoint = {
      provider: "psionic-pq4a",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:19999/v1",
      model: "local/pq4a"
    }

    const seenSystemPrompts: Array<string> = []
    const mockFetch: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        readonly messages?: ReadonlyArray<{ readonly role?: string; readonly content?: string }>
      }
      const sysMsg = body.messages?.[0]
      if (sysMsg?.role === "system" && typeof sysMsg.content === "string") {
        seenSystemPrompts.push(sysMsg.content)
      }
      return makeSseResponse([
        JSON.stringify({
          choices: [{ delta: { content: "Acknowledged." }, finish_reason: "stop" }],
          usage: { prompt_tokens: 100, completion_tokens: 4, total_tokens: 104 }
        })
      ])
    }

    const session = new ChatSession(
      pq4aEndpoint,
      undefined,
      [],
      "local",
      undefined,
      [],
      repo,
      undefined,
      {
        homeDir: fakeHome,
        memoryDir: memDir,
        enableSubagents: false,
        enableMemoryExtraction: true,
        enableMemoryConsolidation: false,
        decisionSettings: { enabled: false },
        persistGoal: false
      }
    )

    // Ephemeral per-turn response-format constraints must not pollute persistent user memory
    const ephemeralRes = extractTurnMemories(
      {
        userPrompt:
          "Reply with code only (do not write files or run commands): write a 5-line debounce helper.",
        assistantResponse: "export function debounce() {}",
        sessionId: "ephemeral-check",
        turnNumber: 1
      },
      { memoryStore: session.getMemoryStore() }
    )
    expect(ephemeralRes.persisted).toHaveLength(0)

    // Turn 1 triggers background turn-end memory extraction for a genuine standing rule
    await Effect.runPromise(
      Stream.runDrain(
        session.streamTurn("Always prefer concise TypeScript without redundant comments.", {
          fetchImpl: mockFetch
        })
      )
    )
    // Wait briefly for background extraction task & also simulate an in-store mutation
    await new Promise((r) => setTimeout(r, 40))
    session.getMemoryStore().remember({
      scope: "user",
      key: "bg_extracted_pref",
      value: "concise_ts_only"
    })
    expect(session.getMemoryStore().listActiveFacts().some((f) => f.key === "bg_extracted_pref")).toBe(
      true
    )

    // Turn 2 MUST send a byte-identical messages[0] system prompt (preserving PQ4A KV cache)
    await Effect.runPromise(
      Stream.runDrain(session.streamTurn("Now write a 2-line helper.", { fetchImpl: mockFetch }))
    )
    expect(seenSystemPrompts).toHaveLength(2)
    expect(seenSystemPrompts[1]).toBe(seenSystemPrompts[0])
    expect(seenSystemPrompts[1]).not.toContain("bg_extracted_pref")

    // Explicit `/memory remember` refreshes the session prompt snapshot immediately
    const rememberOut = session.handleInput("/memory remember project explicit_key=explicit_val")
    expect(rememberOut.kind).toBe("output")
    expect(session.getResolvedSystemPrompt()).toContain("explicit_key (v1): explicit_val")

    // Background mutation after explicit `/memory` still stays frozen until `/clear`
    session.getMemoryStore().remember({
      scope: "user",
      key: "bg_extracted_later",
      value: "deferred_until_clear"
    })
    expect(session.getResolvedSystemPrompt()).not.toContain("bg_extracted_later")

    // `/clear` resets conversation history and refreshes `<verified_memory>` for the next conversation
    session.clear()
    expect(session.getResolvedSystemPrompt()).toContain("bg_extracted_later (v1): deferred_until_clear")
  })
})
