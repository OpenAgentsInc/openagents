import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import {
  CACHE_TTL_1H_MS,
  CACHE_TTL_5M_MS,
  ChatSession,
  CronScheduler,
  PsionicSpeculativeCompactionController,
  WARM_CACHE_PRE_TTL_1H_DELAY_MS,
  WARM_CACHE_PRE_TTL_5M_DELAY_MS,
  WarmCacheIdleCompactor,
  buildRankedMemoryPointerIndex,
  computeWarmCachePreTtlDelayMs,
  createDefaultWorkspaceTools,
  createPsionicBackgroundSummarizer,
  extractTurnMemories,
  formatRelevantMemorySection,
  prefetchRelevantMemories,
  probeEndpointServerInfo,
  recallTopic,
  resolveCanonicalLocalPsionicEndpoint,
  resolveTurnMemoryPrefetchSection,
  searchRelevantMemories,
  type ChatEndpoint,
  type ChatMessage
} from "../src/index.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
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

function makeSseTextReply(text: string, promptTokens = 180): Response {
  const sse = [
    `data: ${JSON.stringify({
      choices: [{ delta: { content: text }, finish_reason: "stop" }],
      usage: { prompt_tokens: promptTokens, completion_tokens: 16 }
    })}`,
    "data: [DONE]",
    ""
  ].join("\n\n")
  return new Response(sse, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" }
  })
}

function makeSseToolCallReply(callId: string, name: string, args: Record<string, unknown>): Response {
  const sse = [
    `data: ${JSON.stringify({
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id: callId,
                type: "function",
                function: { name, arguments: JSON.stringify(args) }
              }
            ]
          },
          finish_reason: "tool_calls"
        }
      ],
      usage: { prompt_tokens: 200, completion_tokens: 20 }
    })}`,
    "data: [DONE]",
    ""
  ].join("\n\n")
  return new Response(sse, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" }
  })
}

describe("ARC-06 (#14949) — Speculative/Idle Compaction, Memory Prefetch Injection & Two-Phase Memory", () => {
  it("1. defaults includeMemTrace/includeWorkingSet to true, supports /v1/responses/compact encrypted items, and falls back to async background summary", async () => {
    const cwd = makeTempDir("arc06-spec-cwd-")
    const trackedPath = path.join(cwd, "engine.ts")
    const origContent = "export const version = 1;\n"
    fs.writeFileSync(trackedPath, origContent, "utf8")
    const origHash = crypto.createHash("sha256").update(origContent, "utf8").digest("hex").slice(0, 16)

    const defaultCtrl = new PsionicSpeculativeCompactionController()
    expect(defaultCtrl.includeMemTrace).toBe(true)
    expect(defaultCtrl.includeWorkingSet).toBe(true)
    defaultCtrl.dispose()

    const overrideCtrl = new PsionicSpeculativeCompactionController({
      includeMemTrace: false,
      includeWorkingSet: false
    })
    expect(overrideCtrl.includeMemTrace).toBe(false)
    expect(overrideCtrl.includeWorkingSet).toBe(false)
    overrideCtrl.dispose()

    // Provider /v1/responses/compact endpoint returning encrypted compaction items
    const responsesBaseUrl = "http://127.0.0.1:29401/v1"
    let sawCompactRequest = false
    const compactFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      if (url.endsWith("/server_info")) {
        return new Response(
          JSON.stringify({
            capabilities: { responses_api: true, responses_compact: true }
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      }
      if (url.endsWith("/responses/compact")) {
        sawCompactRequest = true
        return new Response(
          JSON.stringify({
            output: [
              {
                id: "cmp_item_01",
                type: "compaction",
                encrypted_content: "ENC_RESPONSES_COMPACT_STATE_V1"
              },
              {
                type: "message",
                content: [{ type: "output_text", text: "Compacted via /responses/compact endpoint." }]
              }
            ]
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      }
      return new Response("not found", { status: 404 })
    }
    await probeEndpointServerInfo(responsesBaseUrl, undefined, compactFetch)
    const baseLocal = resolveCanonicalLocalPsionicEndpoint("local/pq4a")!
    const responsesEndpoint: ChatEndpoint = {
      ...baseLocal,
      provider: "psionic",
      protocol: `${baseLocal.protocol}-responses` as ChatEndpoint["protocol"],
      baseUrl: responsesBaseUrl,
      model: "psionic/reasoner"
    }

    const controller = new PsionicSpeculativeCompactionController({
      startRatio: 0.7,
      persistRatio: 0.9
    })
    const history: ReadonlyArray<ChatMessage> = [
      { role: "user", content: "Refactor engine.ts " + "x".repeat(12_000) },
      { role: "assistant", content: "Inspected engine.ts " + "y".repeat(12_000) }
    ]
    const started = controller.evaluateStep({
      sessionId: "ses-resp-compact",
      historyMessages: history,
      estimatedPromptTokens: 6_800,
      contextWindowTokens: 8_192,
      cwd,
      endpoint: responsesEndpoint,
      fetchImpl: compactFetch
    })
    expect(started.action).toBe("started_background")
    const snap = await controller.waitForInFlight("ses-resp-compact")
    expect(sawCompactRequest).toBe(true)
    expect(snap?.baseSummary).toContain("Compacted via /responses/compact endpoint.")
    expect(snap?.encryptedCompactionItems?.[0]?.["encrypted_content"]).toBe(
      "ENC_RESPONSES_COMPACT_STATE_V1"
    )

    // External modification on disk triggers MemTrace drift detection + WorkingSet restore on cutover
    fs.writeFileSync(trackedPath, "export const version = 2;\n", "utf8")
    const cutover = controller.evaluateStep({
      sessionId: "ses-resp-compact",
      historyMessages: [...history, { role: "user", content: "Push over persist watermark" }],
      estimatedPromptTokens: 7_700,
      contextWindowTokens: 8_192,
      cwd,
      trackedFiles: [
        {
          relPath: "engine.ts",
          absPath: trackedPath,
          edited: true,
          editCount: 1,
          recencySeq: 1,
          existsAtLastTouch: true,
          diskHash: origHash
        }
      ],
      endpoint: responsesEndpoint,
      fetchImpl: compactFetch
    })
    expect(cutover.action).toBe("committed_cutover")
    if (cutover.action === "committed_cutover") {
      expect(cutover.driftCount).toBe(1)
      expect(cutover.restoredFiles).toBeGreaterThanOrEqual(1)
      expect(cutover.summary).toContain("MemTrace Live State-Consistency Report")
      expect(cutover.messages[0]?.reasoningEncryptedContent).toBe("ENC_RESPONSES_COMPACT_STATE_V1")
    }
    controller.dispose()
  })

  it("2. synthesizes async background LLM/structured summaries when /responses/compact is unavailable", async () => {
    let asyncLlmInvoked = false
    const summarizer = createPsionicBackgroundSummarizer({
      llmCaller: async ({ compactionPrompt }) => {
        asyncLlmInvoked = true
        expect(compactionPrompt.length).toBeGreaterThan(20)
        return "Async background synthesized checkpoint."
      }
    })
    const out = await summarizer({
      sessionId: "ses-async-llm",
      compactableMessages: [
        { role: "user", text: "Migrate billing ledger" },
        { role: "assistant", text: "Completed schema diff" }
      ],
      compactionPrompt: "Summarize billing ledger work",
      cwd: "/tmp",
      contextWindowTokens: 64_000
    })
    expect(asyncLlmInvoked).toBe(true)
    expect(out).toBe("Async background synthesized checkpoint.")
  })

  it("3. arms pre-TTL warm-cache idle compaction (~50m for 1h, ~4.17m for 5m), cancels on new turn, and fires on CronScheduler pre-wakeup", async () => {
    expect(computeWarmCachePreTtlDelayMs(CACHE_TTL_1H_MS)).toBe(WARM_CACHE_PRE_TTL_1H_DELAY_MS)
    expect(WARM_CACHE_PRE_TTL_1H_DELAY_MS).toBe(50 * 60_000)
    expect(computeWarmCachePreTtlDelayMs(CACHE_TTL_5M_MS)).toBe(WARM_CACHE_PRE_TTL_5M_DELAY_MS)
    expect(WARM_CACHE_PRE_TTL_5M_DELAY_MS).toBe(250_000)

    // Cancel immediately when a new user turn begins
    const compactor = new WarmCacheIdleCompactor({ minPromptTokens: 500 })
    let firedCount = 0
    const armed = compactor.armAfterTurn({
      sessionId: "ses-idle-cancel",
      estimatedPromptTokens: 1_200,
      cacheTtlMs: CACHE_TTL_5M_MS,
      delayMs: 40,
      runWarmCompaction: () => {
        firedCount += 1
      }
    })
    expect(armed.armed).toBe(true)
    expect(compactor.isArmed()).toBe(true)
    compactor.notifyTurnStarted()
    expect(compactor.isArmed()).toBe(false)
    await new Promise((r) => setTimeout(r, 60))
    expect(firedCount).toBe(0)

    // CronScheduler pre-wakeup hook triggers warm compaction when next fire exceeds cache TTL
    const cronDir = makeTempDir("arc06-cron-dir-")
    const baseNow = Date.UTC(2026, 11, 20, 12, 0, 0)
    const scheduler = new CronScheduler({
      cwd: cronDir,
      sessionId: "ses-cron-warm",
      durableStorePath: path.join(cronDir, "tasks.json"),
      leaseDir: path.join(cronDir, "leases"),
      now: () => baseNow
    })
    scheduler.setPreWakeupWarmCacheCheck((ev) => compactor.evaluatePreCronWakeup(ev))
    scheduler.onDispose(() => compactor.dispose())

    let cronWarmCompacted = false
    compactor.armAfterTurn({
      sessionId: "ses-cron-warm",
      estimatedPromptTokens: 150_000,
      cacheTtlMs: CACHE_TTL_5M_MS,
      delayMs: 60_000,
      runWarmCompaction: () => {
        cronWarmCompacted = true
      }
    })
    // Schedule an @hourly task (next fire in 60m > 5m cache TTL) -> triggers pre-wakeup warm compaction!
    scheduler.createTask({
      expression: "@hourly",
      prompt: "Audit nightly metrics",
      nowMs: baseNow
    })
    await scheduler.evaluatePreWakeupWarmCache(baseNow)
    expect(cronWarmCompacted).toBe(true)
    expect(compactor.getPreCronWakeupTriggerCount()).toBe(1)
    expect(compactor.isArmed()).toBe(false)

    scheduler.dispose()
    expect(compactor.isDisposed()).toBe(true)
  })

  it("4. injects <relevant-memories> within <= 50ms budget into user-turn suffix without mutating Turn-0 system prompt", async () => {
    const cwd = makeTempDir("arc06-prefetch-cwd-")
    const homeDir = makeTempDir("arc06-prefetch-home-")
    fs.mkdirSync(path.join(cwd, ".git"))

    const captured: Array<{
      readonly messages: ReadonlyArray<{ readonly role: string; readonly content: string }>
    }> = []
    const fetchImpl: typeof fetch = async (_input, init) => {
      captured.push(
        JSON.parse(String(init?.body ?? "{}")) as {
          readonly messages: ReadonlyArray<{ readonly role: string; readonly content: string }>
        }
      )
      return makeSseTextReply(`Ack #${captured.length}`)
    }

    const baseEp = resolveCanonicalLocalPsionicEndpoint("local/pq4a")!
    const endpoint: ChatEndpoint = {
      ...baseEp,
      provider: "openagents",
      baseUrl: "http://127.0.0.1:29402/v1",
      model: "openagents/neon"
    }
    const session = new ChatSession(
      endpoint,
      undefined,
      [],
      "local",
      undefined,
      createDefaultWorkspaceTools(),
      cwd,
      undefined,
      {
        homeDir,
        persistGoal: false,
        watchSkills: false,
        enableSubagents: false,
        decisionSettings: { enabled: false }
      }
    )

    // Turn 1 freezes Turn-0 system prompt
    await Effect.runPromise(Stream.runDrain(session.streamTurn("Initialize workspace", { fetchImpl })))
    const frozenSystem = session.getFrozenSystemPrompt()
    expect(frozenSystem).toBeDefined()
    const turn1WireSystem = captured[0]!.messages[0]!.content

    // Persist a Stage-2 multiline memory fact after Turn 1
    session.getMemoryStore().remember({
      scope: "project",
      key: "vitest_serial_rule",
      value: "Always pass --maxWorkers=1 when running vitest integration suites.\nAvoid parallel SQLite file locks."
    })

    // Turn 2 queries vitest -> <relevant-memories> injected into user suffix, Turn-0 system prompt untouched!
    await Effect.runPromise(
      Stream.runDrain(session.streamTurn("Run the vitest integration suite", { fetchImpl }))
    )
    expect(captured[1]!.messages[0]!.content).toBe(turn1WireSystem)
    expect(session.getFrozenSystemPrompt()).toBe(frozenSystem)
    const turn2Users = captured[1]!.messages.filter((m) => m.role === "user")
    const latestUserContent = turn2Users[turn2Users.length - 1]!.content
    expect(latestUserContent).toContain("<relevant-memories>")
    expect(latestUserContent).toContain("vitest_serial_rule")
    expect(latestUserContent).toContain("Avoid parallel SQLite file locks.")

    // Verify <= 50ms budget never stalls when an async memory loader hangs
    let slowAborted = false
    const slowHandle = prefetchRelevantMemories({
      query: "vitest suite",
      memoryStore: session.getMemoryStore(),
      loadFactsAsync: (sig) =>
        new Promise((resolve) => {
          sig.addEventListener("abort", () => {
            slowAborted = true
            resolve([])
          })
        })
    })
    const t0 = Date.now()
    const timedOutSection = await resolveTurnMemoryPrefetchSection(slowHandle, {
      query: "vitest suite",
      budgetMs: 50,
      memoryStore: session.getMemoryStore()
    })
    const elapsedMs = Date.now() - t0
    expect(timedOutSection).toBe("")
    expect(elapsedMs).toBeLessThan(250)
    slowHandle.dispose()
    expect(slowAborted).toBe(true)

    session.close()
  })

  it("5. persists harvested gotchas into memoryStore gotchas topic and synthesizes inert /plugin-studio skill drafts across sessions", async () => {
    const cwd = makeTempDir("arc06-gotcha-cwd-")
    const homeDir = makeTempDir("arc06-gotcha-home-")
    fs.mkdirSync(path.join(cwd, ".git"))
    const appFile = path.join(cwd, "migration.ts")
    fs.writeFileSync(appFile, "export const step = 0;\n", "utf8")

    let callStep = 0
    const fetchImpl: typeof fetch = async () => {
      callStep += 1
      // Round 1: read non-existent path -> tool error
      if (callStep === 1) {
        return makeSseToolCallReply("call_fail_1", "read", { filePath: "missing-schema.sql" })
      }
      // Round 2: read existing file
      if (callStep === 2) {
        return makeSseToolCallReply("call_read_2", "read", { filePath: "migration.ts" })
      }
      // Round 3: edit existing file -> mutation after tool error triggers gotcha harvest!
      if (callStep === 3) {
        return makeSseToolCallReply("call_edit_3", "edit", {
          filePath: "migration.ts",
          oldString: "export const step = 0;",
          newString: "export const step = 1;"
        })
      }
      return makeSseTextReply("Applied additive schema migration after checking missing file.")
    }

    let localLlmConsolidationCalls = 0
    const baseGotchaEp = resolveCanonicalLocalPsionicEndpoint("local/pq4a")!
    const session = new ChatSession(
      {
        ...baseGotchaEp,
        provider: "openagents",
        baseUrl: "http://127.0.0.1:29403/v1",
        model: "openagents/neon"
      },
      undefined,
      [],
      "local",
      undefined,
      createDefaultWorkspaceTools(),
      cwd,
      undefined,
      {
        homeDir,
        persistGoal: false,
        watchSkills: false,
        enableSubagents: false,
        decisionSettings: { enabled: false },
        localLlmMemoryCaller: async () => {
          localLlmConsolidationCalls += 1
          return JSON.stringify({ merges: [], drops: [] })
        }
      }
    )

    await Effect.runPromise(
      Stream.runDrain(session.streamTurn("Fix migration.ts safely", { fetchImpl }))
    )

    // Verify harvested gotcha was persisted into memoryStore under topic/gotchas
    const gotchasRecall = recallTopic(session.getMemoryStore(), "gotchas")
    expect(gotchasRecall.ok).toBe(true)
    expect(gotchasRecall.entries.length).toBeGreaterThanOrEqual(1)
    expect(gotchasRecall.entries[0]!.content).toContain("Avoid:")
    expect(gotchasRecall.formattedSection).toContain("<relevant-memories>")

    const pointerIdx = buildRankedMemoryPointerIndex(session.getMemoryStore())
    expect(pointerIdx).toContain("# Active Verified Memory Pointer Index")
    expect(pointerIdx).toContain("[topic/gotchas]")

    // Extract recurring multi-session workflow rules across 3 distinct sessions
    const store = session.getMemoryStore()
    extractTurnMemories(
      {
        userPrompt: "Always run additive schema migration checks before dropping legacy columns.",
        assistantResponse: "Recorded.",
        sessionId: "sess-wf-1",
        turnNumber: 1
      },
      { memoryStore: store }
    )
    extractTurnMemories(
      {
        userPrompt: "Before running schema migration scripts, always verify shadow table indexes.",
        assistantResponse: "Recorded.",
        sessionId: "sess-wf-2",
        turnNumber: 1
      },
      { memoryStore: store }
    )
    extractTurnMemories(
      {
        userPrompt: "After schema migration completes, always run pnpm check to verify types.",
        assistantResponse: "Recorded.",
        sessionId: "sess-wf-3",
        turnNumber: 1
      },
      { memoryStore: store }
    )

    const searchRes = searchRelevantMemories(store, "additive schema migration")
    expect(searchRes.ok).toBe(true)
    expect(searchRes.matches.length).toBeGreaterThanOrEqual(2)
    expect(formatRelevantMemorySection(searchRes.matches, { memoryStore: store })).toContain(
      "<relevant-memories>"
    )

    // Run session's own consolidator (verifying localLlmMemoryCaller + homeDir were threaded via sessionTypes.ts!)
    const runRes = await session.getMemoryConsolidator().run({ force: true })
    expect(runRes.ran).toBe(true)
    expect(localLlmConsolidationCalls).toBeGreaterThanOrEqual(1)
    expect(runRes.skillDrafts).toBeDefined()
    expect(runRes.skillDrafts!.length).toBeGreaterThanOrEqual(1)

    const draft = runRes.skillDrafts![0]!
    expect(draft.enabled).toBe(false)
    expect(draft.requiresUserReview).toBe(true)
    expect(draft.skillPath).toContain(path.join(homeDir, ".psionic", "plugin-studio", "drafts"))
    expect(fs.existsSync(draft.skillPath)).toBe(true)
    expect(fs.existsSync(draft.provenancePath)).toBe(true)

    const skillMd = fs.readFileSync(draft.skillPath, "utf8")
    expect(skillMd).toContain("status: draft")
    expect(skillMd).toContain("enabled: false")
    expect(skillMd).toContain("requires_review: true")

    // Verify candidate draft is NOT auto-enabled in live session skills
    expect(session.getSkills().some((s) => s.name === draft.slug)).toBe(false)

    session.close()
  })
})
