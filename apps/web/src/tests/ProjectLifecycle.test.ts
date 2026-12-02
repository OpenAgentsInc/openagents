import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import {
  AUTO_CONTINUE_TRIAGE_SUMMARY,
  DEFAULT_AUTO_CONTINUE_DELAY_MS,
  extractDeliverableArtifact,
  extractGitHubPrUrls,
  extractTriageSummaryFromReply,
  handleProjectWorkerEvent,
  isQueuedThread,
  isRateLimitOrCapacityEnding,
  makeArtifactItemId,
  MAX_AUTO_CONTINUE_DELAY_MS,
  MAX_COORDINATOR_ROLLUP_DEDUP_KEYS,
  MIN_AUTO_CONTINUE_DELAY_MS,
  parseAutoContinueRetryDelayMs,
  postCoordinatorRollup,
  postWebhookCoordinatorRollup,
  ProjectLifecycle,
  selectQueuedThreadsToDrain,
  type AutoContinueScheduleEvent,
  type DetectedPrEvent
} from "../server/ProjectLifecycle.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import {
  buildMemoryDistillationRequest,
  decideMemoryDistillation,
  DEFAULT_MAX_MEMORY_DOC_CHARS,
  extractDurableMemoryBullets,
  GEMINI_DECISIONS_MODEL,
  LEARNED_FROM_THREADS_HEADING,
  MEMORY_DISTILLATION_THRESHOLD,
  mergeDistilledMemory,
  parseMemoryDistillationResponse,
  tokenJaccardSimilarity,
  type MemoryDistillationKind
} from "@openagentsinc/shared/memory-distillation.ts"
import type {
  ProjectRecord,
  ProjectThreadSummary,
  ProjectWorkspaceBundle
} from "@openagentsinc/shared/teams-projects.ts"
import type { ChatMessage } from "@openagentsinc/shared/wire.ts"

const makeDecisionApiResponse = (opts: {
  readonly shouldRememberProb: number
  readonly memoryKind: MemoryDistillationKind
  readonly confidence?: number
  readonly inputTokens?: number
}) => ({
  answers: {
    should_remember: {
      type: "noul",
      noul: opts.shouldRememberProb,
      confidence:
        opts.confidence ?? Math.max(opts.shouldRememberProb, 1 - opts.shouldRememberProb)
    },
    memory_kind: {
      type: "choice",
      choice: opts.memoryKind,
      probabilities: { [opts.memoryKind]: opts.confidence ?? 0.94 },
      confidence: opts.confidence ?? 0.94
    }
  },
  usage: {
    total_input_tokens: opts.inputTokens ?? 310,
    total_output_tokens: 0
  }
})

const makeProject = (overrides: Partial<ProjectRecord> = {}): ProjectRecord => ({
  id: "prj_test",
  accountId: "acct_alice",
  teamId: null,
  name: "OpenAgents Cloud",
  slug: "openagents-cloud",
  description: "Cloud control plane",
  githubRepo: "OpenAgentsInc/openagents.com",
  repos: [{ slug: "OpenAgentsInc/openagents.com", ref: "main" }],
  instructions: "Run pnpm verify before pushing.",
  coordinatorConversationId: "coord_prj_test",
  defaultEnvironmentId: null,
  defaultModel: "google/gemini-4-neon",
  maxConcurrentThreads: 2,
  paused: false,
  memoryDoc: "# Project Memory\n- Use pnpm everywhere",
  defaultTools: [],
  visibility: "private",
  pinned: false,
  archived: false,
  createdByAccountId: "acct_alice",
  createdAtMs: 1_750_000_000_000,
  updatedAtMs: 1_750_000_000_000,
  ...overrides
})

const makeThread = (
  conversationId: string,
  overrides: Partial<ProjectThreadSummary> = {}
): ProjectThreadSummary => ({
  conversationId,
  projectId: "prj_test",
  teamId: null,
  title: `Thread ${conversationId}`,
  branchName: `oa/${conversationId}`,
  executionTarget: "cloud",
  desktopHostId: null,
  triageState: "working",
  triageSummary: "Running in sandbox",
  blockedQuestion: null,
  progressDone: 0,
  progressTotal: 0,
  model: "google/gemini-4-neon",
  effort: "medium",
  artifactCount: 0,
  unread: false,
  prs: [],
  createdAtMs: 1_750_000_000_000,
  updatedAtMs: 1_750_000_000_000,
  ...overrides
})

const makeWorkspace = (
  threads: ReadonlyArray<ProjectThreadSummary>,
  projectOverrides: Partial<ProjectRecord> = {}
): ProjectWorkspaceBundle => {
  const project = makeProject(projectOverrides)
  return {
    project,
    coordinatorConversationId: "coord_prj_test",
    threads,
    pullRequests: [],
    libraryItems: [],
    routines: [],
    connectors: [],
    activity: [],
    usage: {
      totalThreads: threads.length,
      workingThreads: threads.filter((t) => t.triageState === "working").length,
      waitingThreads: threads.filter((t) => t.triageState === "waiting_on_user").length,
      reviewThreads: threads.filter((t) => t.triageState === "ready_for_review").length,
      resolvedThreads: threads.filter((t) => t.triageState === "resolved").length,
      openPrs: 0,
      mergedPrs: 0,
      artifactCount: 0,
      activeRoutines: 0,
      connectedServices: 0,
      totalTurns: threads.length
    }
  }
}

const makeChatMessage = (
  id: string,
  role: "user" | "assistant",
  text: string
): ChatMessage => ({
  id,
  role,
  turn: 1,
  thinking: "",
  text,
  tools: [],
  ending: role === "assistant" ? "finished" : null,
  streaming: false
})

const SAMPLE_DELIVERABLE_SPEC = `Here is the full architecture spec for the billing retry system:

# Webhook Retry & Dead-Letter Architecture Spec

This document specifies the durable retry pipeline for outbound project webhooks across OpenAgents Cloud, ensuring at-least-once delivery with strict per-project isolation and bounded retry latency.

## Motivation and Problem Statement

Today, transient 5xx failures from customer webhook endpoints drop notifications silently after a single attempt. Teams relying on automated CI triggers and Slack digests need predictable exponential backoff, structured delivery diagnostics, and an auditable dead-letter queue so failed events can be replayed without duplicating side effects.

## Delivery Pipeline and Backoff Schedule

All webhook dispatches are recorded in Convex with an idempotency key derived from the event ID and endpoint slug. Worker dispatchers claim due deliveries in chronological batches and execute HTTP POST requests with a 10-second socket timeout and HMAC-SHA256 signatures.

- Decision: Always sign outbound webhook payloads with HMAC-SHA256 using the project signing secret.
- Convention: Never retry HTTP 400 or 401 client errors; move them directly to the dead-letter table.

## Observability and Rollout Plan

Each delivery attempt emits structured latency and HTTP status metrics to the project activity timeline. Rollout proceeds in three stages: shadow persistence for internal projects, opt-in beta for Pro teams, and default enablement after seven days with zero elevated queue lag.`

describe("gemini-decision-1 Auto-Memory Distillation", () => {
  it("builds valid single-call google.decisions.v1beta request with both questions and parses threshold & ephemeral suppression", async () => {
    const req = buildMemoryDistillationRequest({
      projectName: "OpenAgents Cloud",
      existingMemoryDoc: "# Project Memory\n- Use pnpm everywhere",
      threadTitle: "Configure webhook retries",
      userPrompt: "Design webhook retry signing policy",
      assistantReply: "Decision: Always sign outbound webhook payloads with HMAC-SHA256."
    })

    assert.strictEqual(req["model"], GEMINI_DECISIONS_MODEL)
    const inputs = req["input"] as ReadonlyArray<{ readonly type: string; readonly text: string }>
    assert.strictEqual(inputs.length, 1)
    assert.strictEqual(inputs[0]!.type, "text")
    const parsedInput = JSON.parse(inputs[0]!.text) as Record<string, unknown>
    assert.strictEqual(parsedInput["project_name"], "OpenAgents Cloud")
    assert.strictEqual(parsedInput["thread_title"], "Configure webhook retries")
    assert.include(String(parsedInput["existing_memory_doc"]), "Use pnpm everywhere")

    const questions = req["questions"] as Record<string, Record<string, unknown>>
    assert.deepStrictEqual(Object.keys(questions).sort(), ["memory_kind", "should_remember"])
    assert.strictEqual(questions["should_remember"]!["type"], "noul")
    assert.strictEqual(questions["memory_kind"]!["type"], "choice")
    const kindCriteria = questions["memory_kind"]!["criteria"] as Record<string, string>
    assert.deepStrictEqual(Object.keys(kindCriteria).sort(), [
      "architecture_decision",
      "ephemeral_status",
      "repo_convention",
      "tooling_or_env",
      "user_preference"
    ])

    // Exact threshold boundary: >= 0.65 with durable kind -> true
    const atThreshold = parseMemoryDistillationResponse(
      makeDecisionApiResponse({
        shouldRememberProb: MEMORY_DISTILLATION_THRESHOLD,
        memoryKind: "architecture_decision",
        inputTokens: 425
      }),
      210
    )
    assert.isNotNull(atThreshold)
    assert.strictEqual(atThreshold!.shouldRemember, true)
    assert.strictEqual(atThreshold!.shouldRememberProb, 0.65)
    assert.strictEqual(atThreshold!.memoryKind, "architecture_decision")
    assert.strictEqual(atThreshold!.source, "gemini-decision-1")
    assert.strictEqual(atThreshold!.inputTokens, 425)

    // Below threshold (< 0.65) -> false
    const belowThreshold = parseMemoryDistillationResponse(
      makeDecisionApiResponse({
        shouldRememberProb: 0.64,
        memoryKind: "repo_convention"
      }),
      180
    )
    assert.isNotNull(belowThreshold)
    assert.strictEqual(belowThreshold!.shouldRemember, false)
    assert.strictEqual(belowThreshold!.memoryKind, "repo_convention")

    // High probability BUT memory_kind === ephemeral_status -> suppressed (false)!
    const ephemeralHighProb = parseMemoryDistillationResponse(
      makeDecisionApiResponse({
        shouldRememberProb: 0.96,
        memoryKind: "ephemeral_status"
      }),
      195
    )
    assert.isNotNull(ephemeralHighProb)
    assert.strictEqual(ephemeralHighProb!.shouldRemember, false)
    assert.strictEqual(ephemeralHighProb!.memoryKind, "ephemeral_status")

    // End-to-end HTTP call verifies x-goog-api-key header and URL forwarding
    let seenKey = ""
    let seenUrl = ""
    let callCount = 0
    const decision = await decideMemoryDistillation({
      projectName: "OpenAgents Cloud",
      existingMemoryDoc: "# Project Memory",
      threadTitle: "Add strict flags",
      userPrompt: "Keep exactOptionalPropertyTypes enabled",
      assistantReply: "Convention: Always keep exactOptionalPropertyTypes enabled in tsconfig.json.",
      apiKey: "test-decision-key",
      url: "https://decisions.example/v1beta/decisions",
      fetchImpl: (async (url, init) => {
        callCount += 1
        seenUrl = String(url)
        seenKey = new Headers(init?.headers).get("x-goog-api-key") ?? ""
        return new Response(
          JSON.stringify(
            makeDecisionApiResponse({
              shouldRememberProb: 0.89,
              memoryKind: "tooling_or_env"
            })
          ),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }) as typeof fetch
    })
    assert.strictEqual(callCount, 1)
    assert.strictEqual(seenUrl, "https://decisions.example/v1beta/decisions")
    assert.strictEqual(seenKey, "test-decision-key")
    assert.strictEqual(decision.shouldRemember, true)
    assert.strictEqual(decision.memoryKind, "tooling_or_env")
    assert.strictEqual(decision.source, "gemini-decision-1")
  })

  it("uses conservative deterministic fallback on missing API key or upstream failure without polluting MEMORY.md", async () => {
    // 1. Transient bug/status reply with no API key -> false
    const transient = await decideMemoryDistillation({
      projectName: "OpenAgents Cloud",
      existingMemoryDoc: "# Project Memory",
      threadTitle: "Fix crash",
      userPrompt: "Fix the TypeError in SessionHub",
      assistantReply:
        "I fixed the null check on line 42 and ran tests. Let me know if anything else pops up!",
      apiKey: ""
    })
    assert.strictEqual(transient.shouldRemember, false)
    assert.strictEqual(transient.source, "fallback")
    assert.strictEqual(transient.memoryKind, "ephemeral_status")
    assert.strictEqual(transient.reason, "no_api_key")

    // 2. Stack trace / fenced code containing 'Decision:' -> STILL false (code blocks ignored)
    const codeOnly = await decideMemoryDistillation({
      projectName: "OpenAgents Cloud",
      existingMemoryDoc: "# Project Memory",
      threadTitle: "Debug logs",
      userPrompt: "What failed?",
      assistantReply: "Here is the stack trace:\n```ts\n// Decision: Always use foo\nError: boom\n```",
      apiKey: ""
    })
    assert.strictEqual(codeOnly.shouldRemember, false)
    assert.strictEqual(codeOnly.source, "fallback")

    // 3. Explicit convention/decision on HTTP 503 fallback -> true with durable memoryKind
    const explicitOn503 = await decideMemoryDistillation({
      projectName: "OpenAgents Cloud",
      existingMemoryDoc: "# Project Memory",
      threadTitle: "UI boundary",
      userPrompt: "What is our UI rule?",
      assistantReply: "Convention: Never use raw h.button or h.input outside src/ui/.",
      apiKey: "test-key",
      fetchImpl: (async () => new Response("unavailable", { status: 503 })) as typeof fetch
    })
    assert.strictEqual(explicitOn503.shouldRemember, true)
    assert.strictEqual(explicitOn503.source, "fallback")
    assert.strictEqual(explicitOn503.memoryKind, "repo_convention")
    assert.strictEqual(explicitOn503.reason, "http_503")

    // 4. Explicit rule stated via "Remember: ..." in userPrompt -> true in fallback
    const userRemember = await decideMemoryDistillation({
      projectName: "OpenAgents Cloud",
      existingMemoryDoc: "# Project Memory",
      threadTitle: "Convex scoping",
      userPrompt: "Remember: All Convex project queries must scope by accountId.",
      assistantReply: "Understood, I applied accountId scoping everywhere.",
      apiKey: ""
    })
    assert.strictEqual(userRemember.shouldRemember, true)
    assert.strictEqual(userRemember.memoryKind, "architecture_decision")

    // 5. Explicit rule ALREADY in existingMemoryDoc -> fallback returns false (no redundant churn)
    const alreadyKnown = await decideMemoryDistillation({
      projectName: "OpenAgents Cloud",
      existingMemoryDoc: "# Project Memory\n- Never use raw h.button or h.input outside src/ui/",
      threadTitle: "UI boundary",
      userPrompt: "Check UI rules",
      assistantReply: "Convention: Never use raw h.button or h.input outside src/ui/.",
      apiKey: ""
    })
    assert.strictEqual(alreadyKnown.shouldRemember, false)
  })

  it("extracts concise durable bullets (<= 220 chars, max 2) and merges with case-insensitive + Jaccard dedup and 32KB line-safe cap", () => {
    const longDecision =
      "Decision: Always route production agent turns to isolated Linux sandboxes running compiled oa-worker binaries rather than spawning child processes inside Vercel serverless functions because serverless memory and execution limits will prematurely kill active turns and drop streaming events."
    const bullets = extractDurableMemoryBullets(
      "Remember: Never edit files directly in the main git checkout.",
      `${longDecision}\n\n- Convention: Always run pnpm verify before pushing to origin/main.\n- Done! Let me know if you need anything else.`,
      "Sandbox architecture"
    )
    assert.strictEqual(bullets.length, 2)
    for (const b of bullets) {
      assert.isAtMost(b.length, 220)
    }
    assert.include(bullets[0]!, "Decision: Always route production agent turns")
    assert.include(bullets[1]!, "Convention: Always run pnpm verify")

    // Jaccard similarity check
    assert.isAtLeast(
      tokenJaccardSimilarity(
        "Always run pnpm verify before pushing to origin main",
        "Always run pnpm verify before pushing to main"
      ),
      0.75
    )
    assert.isBelow(
      tokenJaccardSimilarity(
        "Always run pnpm verify before pushing to origin main",
        "Never edit files directly in the main git checkout"
      ),
      0.75
    )

    // First merge creates `## Learned from Threads`
    const existing = "# Project Memory\n- Use pnpm everywhere\n- Always run pnpm verify before pushing to origin main"
    const merged1 = mergeDistilledMemory(existing, [
      "use PNPM everywhere", // case-insensitive duplicate
      "Always run pnpm verify before pushing to main", // >= 75% word Jaccard duplicate
      "Never edit files directly in the main git checkout", // new!
      "Never edit files directly in the main git checkout!" // duplicate within same batch
    ])
    assert.deepStrictEqual(merged1.addedBullets, [
      "Never edit files directly in the main git checkout"
    ])
    assert.include(merged1.nextDoc, LEARNED_FROM_THREADS_HEADING)
    assert.include(merged1.nextDoc, "- Never edit files directly in the main git checkout")

    // Second merge appends inside existing `## Learned from Threads` BEFORE following `## ` sections
    const docWithFollowingSection = [
      "# Project Memory",
      "",
      LEARNED_FROM_THREADS_HEADING,
      "- Existing learned fact alpha",
      "",
      "## Manual Notes",
      "- Keep this section last"
    ].join("\n")
    const merged2 = mergeDistilledMemory(docWithFollowingSection, [
      "All Convex mutations validate input schemas strictly"
    ])
    assert.deepStrictEqual(merged2.addedBullets, [
      "All Convex mutations validate input schemas strictly"
    ])
    const idxLearned = merged2.nextDoc.indexOf("- All Convex mutations validate input schemas strictly")
    const idxManual = merged2.nextDoc.indexOf("## Manual Notes")
    assert.isAbove(idxLearned, 0)
    assert.isBelow(idxLearned, idxManual)

    // 32KB cap never truncates mid-line
    const hugeLines: Array<string> = ["# Project Memory", "", LEARNED_FROM_THREADS_HEADING]
    for (let i = 0; i < 420; i += 1) {
      hugeLines.push(`- Durable fact entry number ${String(i).padStart(3, "0")} with distinct identifier tok_${i}_xyz_payload_value`)
    }
    const nearCapDoc = hugeLines.join("\n")
    assert.isAbove(nearCapDoc.length, DEFAULT_MAX_MEMORY_DOC_CHARS)
    const capped = mergeDistilledMemory(nearCapDoc, [
      "Brand new distinct bullet that exceeds cap if no room remains"
    ])
    assert.isAtMost(capped.nextDoc.length, DEFAULT_MAX_MEMORY_DOC_CHARS)
    // Verify the final line is a complete, unbroken bullet line (never cut mid-line)
    const lastLine = capped.nextDoc.split("\n").at(-1)!
    assert.match(lastLine, /^- Durable fact entry number \d{3} with distinct identifier tok_\d+_xyz_payload_value$/)

    // Custom tight cap: accepts bullet that fits and skips one that would overflow without mid-line cut
    const smallBase = "# Project Memory\n\n## Learned from Threads\n- First rule"
    const tightCap = smallBase.length + 28
    const tightResult = mergeDistilledMemory(
      smallBase,
      [
        "This bullet is way too long to fit inside the remaining 28 byte budget",
        "Short new rule fits"
      ],
      { maxChars: tightCap }
    )
    assert.isAtMost(tightResult.nextDoc.length, tightCap)
    assert.deepStrictEqual(tightResult.addedBullets, ["Short new rule fits"])
    assert.isTrue(tightResult.nextDoc.endsWith("- Short new rule fits"))
  })
})

describe("Deliverable Artifact Extraction", () => {
  it("extracts substantial standalone markdown deliverables (>= 900 chars, # + >=2 ##) with deterministic itemId", () => {
    const extracted = extractDeliverableArtifact({
      threadTitle: "Design webhook retries",
      assistantReply: SAMPLE_DELIVERABLE_SPEC,
      conversationId: "thr_webhook_spec_01"
    })
    assert.isNotNull(extracted)
    assert.strictEqual(extracted!.folder, "Artifacts")
    assert.strictEqual(extracted!.title, "Webhook Retry & Dead-Letter Architecture Spec")
    assert.match(
      extracted!.itemId,
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    )
    assert.strictEqual(extracted!.itemId, makeArtifactItemId("thr_webhook_spec_01"))
    assert.notStrictEqual(extracted!.itemId, makeArtifactItemId("thr_webhook_spec_02"))
    // Conversational preamble before `# ` is stripped cleanly
    assert.isTrue(extracted!.content.startsWith("# Webhook Retry & Dead-Letter Architecture Spec"))
    assert.include(extracted!.summary, "durable retry pipeline")
  })

  it("rejects short replies, unstructured chat prose, and code-only dumps", () => {
    // 1. Short structured markdown (< 900 chars)
    const tooShort = extractDeliverableArtifact({
      threadTitle: "Short note",
      assistantReply: "# Brief Spec\n\n## Section 1\nHello world.\n\n## Section 2\nDone.",
      conversationId: "thr_short"
    })
    assert.isNull(tooShort)

    // 2. Long plain chat without headings (>= 900 chars)
    const plainChat = extractDeliverableArtifact({
      threadTitle: "Chat reply",
      assistantReply:
        "I inspected the logs and ran the test suite several times to track down the race condition. ".repeat(
          16
        ),
      conversationId: "thr_plain"
    })
    assert.isNull(plainChat)

    // 3. Long markdown with only 1 `## ` section
    const oneSection = extractDeliverableArtifact({
      threadTitle: "Partial doc",
      assistantReply: `# Partial Document\n\n## Only Section\n\n${"Detailed prose paragraph explaining one thing. ".repeat(25)}`,
      conversationId: "thr_one_h2"
    })
    assert.isNull(oneSection)

    // 4. Long code-only dump (>= 900 chars with `# ` and 2 `## `, but >65% inside code fences)
    const codeDump = extractDeliverableArtifact({
      threadTitle: "Code dump",
      assistantReply: [
        "# Generated Patch",
        "",
        "## File One",
        "```ts",
        "export const lineA = () => console.log('payload_data_segment_alpha_beta_gamma')\n".repeat(12),
        "```",
        "",
        "## File Two",
        "```ts",
        "export const lineB = () => console.log('payload_data_segment_delta_epsilon_zeta')\n".repeat(12),
        "```"
      ].join("\n"),
      conversationId: "thr_code_dump"
    })
    assert.isNull(codeDump)
  })
})

describe("Auto-Queue Draining Selection", () => {
  it("respects paused flag, maxConcurrentThreads, finishedConversationId exclusion, and FIFO order", () => {
    const working1 = makeThread("thr_w1", { triageState: "working", createdAtMs: 100 })
    const working2 = makeThread("thr_w2", { triageState: "working", createdAtMs: 200 })
    const queuedLate = makeThread("thr_q_late", {
      triageState: "idle",
      triageSummary: "Queued (2/2 threads active)",
      createdAtMs: 500
    })
    const queuedEarly = makeThread("thr_q_early", {
      triageState: "idle",
      triageSummary: "Waiting for slot",
      createdAtMs: 300
    })
    const queuedImplicit = makeThread("thr_q_implicit", {
      triageState: "idle",
      triageSummary: "",
      progressTotal: 0,
      unread: false,
      createdAtMs: 400
    })
    const pausedIdle = makeThread("thr_paused_idle", {
      triageState: "idle",
      triageSummary: "Paused by user",
      progressTotal: 0,
      unread: false,
      createdAtMs: 50
    })
    const completedIdle = makeThread("thr_done_idle", {
      triageState: "idle",
      triageSummary: "Previously reviewed",
      progressTotal: 3,
      unread: true,
      createdAtMs: 60
    })

    assert.strictEqual(isQueuedThread(queuedEarly), true)
    assert.strictEqual(isQueuedThread(queuedLate), true)
    assert.strictEqual(isQueuedThread(queuedImplicit), true)
    assert.strictEqual(isQueuedThread(pausedIdle), false)
    assert.strictEqual(isQueuedThread(completedIdle), false)
    assert.strictEqual(isQueuedThread(working1), false)

    const bundle = makeWorkspace(
      [working1, working2, queuedLate, queuedEarly, queuedImplicit, pausedIdle, completedIdle],
      { maxConcurrentThreads: 2, paused: false }
    )

    // While both slots are active and no thread has finished -> 0 slots available
    assert.deepStrictEqual(selectQueuedThreadsToDrain(bundle), [])

    // When thr_w1 finishes -> 1 slot opens -> picks oldest queued (thr_q_early)
    const drained1 = selectQueuedThreadsToDrain(bundle, { finishedConversationId: "thr_w1" })
    assert.deepStrictEqual(
      drained1.map((t) => t.conversationId),
      ["thr_q_early"]
    )

    // With maxConcurrentThreads = 4 and thr_w1 finished (1 working left) -> 3 slots -> FIFO order!
    const bundle4 = makeWorkspace(
      [working1, working2, queuedLate, queuedEarly, queuedImplicit, pausedIdle, completedIdle],
      { maxConcurrentThreads: 4, paused: false }
    )
    const drained3 = selectQueuedThreadsToDrain(bundle4, { finishedConversationId: "thr_w1" })
    assert.deepStrictEqual(
      drained3.map((t) => t.conversationId),
      ["thr_q_early", "thr_q_implicit", "thr_q_late"]
    )

    // When project is paused -> returns [] even with open slots
    const pausedBundle = makeWorkspace([queuedEarly, queuedLate], {
      maxConcurrentThreads: 4,
      paused: true
    })
    assert.deepStrictEqual(selectQueuedThreadsToDrain(pausedBundle), [])
  })

  it("extracts unique GitHub PR URLs and concise triage summaries from assistant replies", () => {
    const prs = extractGitHubPrUrls(
      [
        "Opened https://github.com/OpenAgentsInc/openagents.com/pull/412",
        "Duplicate mention https://github.com/OpenAgentsInc/openagents.com/pull/412",
        "Companion PR: https://github.com/OpenAgentsInc/openagents/pull/88"
      ].join("\n")
    )
    assert.deepStrictEqual(prs, [
      {
        repoSlug: "OpenAgentsInc/openagents.com",
        prNumber: 412,
        url: "https://github.com/OpenAgentsInc/openagents.com/pull/412"
      },
      {
        repoSlug: "OpenAgentsInc/openagents",
        prNumber: 88,
        url: "https://github.com/OpenAgentsInc/openagents/pull/88"
      }
    ])

    const summary = extractTriageSummaryFromReply(
      "# Retry Pipeline\n\nAdded exponential backoff with jitter and verified all 18 tests pass.\n\n```ts\nconsole.log('ignored')\n```"
    )
    assert.strictEqual(
      summary,
      "Added exponential backoff with jitter and verified all 18 tests pass."
    )
  })
})

describe("handleProjectWorkerEvent End-to-End Lifecycle", () => {
  it.effect(
    "orchestrates permit, todos, command PR detection, ended failure, and ended success (artifact indexing + memory distillation + queue drain)",
    () =>
      Effect.gen(function*() {
        const teamStore = yield* TeamProjectStore
        const workspaceStore = yield* ProjectWorkspaceStore
        const accountId = "acct_lifecycle_e2e"

        const project = yield* teamStore.upsertProject(accountId, {
          name: "OpenAgents Cloud",
          githubRepo: "OpenAgentsInc/openagents.com",
          maxConcurrentThreads: 1,
          memoryDoc: "# Project Memory\n- Use pnpm everywhere"
        })

        // Spawn active thread + 2 queued threads with distinct wall-clock createdAtMs
        const tickMs = () => Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 5)))
        const activeThread = yield* workspaceStore.spawnThread(accountId, project.id, {
          externalId: "thr_active_1",
          title: "Design webhook retries",
          triageState: "working",
          triageSummary: "Running in sandbox"
        })
        yield* tickMs()
        const queuedFirst = yield* workspaceStore.spawnThread(accountId, project.id, {
          externalId: "thr_queued_1",
          title: "Add dead-letter replay endpoint",
          triageState: "idle",
          triageSummary: "Queued (1/1 threads active)"
        })
        yield* tickMs()
        yield* workspaceStore.spawnThread(accountId, project.id, {
          externalId: "thr_queued_2",
          title: "Write webhook load tests",
          triageState: "idle",
          triageSummary: "Queued (1/1 threads active)"
        })

        const detectedPrCalls: Array<DetectedPrEvent> = []
        const drainedCalls: Array<string> = []
        let decisionFetchCalls = 0

        const mockFetch = (async (_url, _init) => {
          decisionFetchCalls += 1
          return new Response(
            JSON.stringify(
              makeDecisionApiResponse({
                shouldRememberProb: 0.91,
                memoryKind: "architecture_decision"
              })
            ),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }) as typeof fetch

        const deps = {
          workspaceStore,
          apiKey: "test-key",
          fetchImpl: mockFetch,
          onPrUrlDetected: (ev: DetectedPrEvent) => {
            detectedPrCalls.push(ev)
          },
          onDrainThread: (thread: ProjectThreadSummary) => {
            drainedCalls.push(thread.conversationId)
          }
        }

        // 0. Coordinator conversations (both legacy coord_* and UUID) are ignored
        const legacyCoordResult = yield* handleProjectWorkerEvent(deps, {
          accountId,
          projectId: project.id,
          conversationId: `coord_${project.id}`,
          event: { kind: "ended", ending: "finished", text: "Coordinator replied." }
        })
        assert.strictEqual(legacyCoordResult.handled, false)
        const uuidCoordResult = yield* handleProjectWorkerEvent(deps, {
          accountId,
          projectId: project.id,
          conversationId: project.coordinatorConversationId!,
          event: { kind: "ended", ending: "finished", text: "Coordinator replied." }
        })
        assert.strictEqual(uuidCoordResult.handled, false)

        // 1. `permit` -> waiting_on_user + blockedQuestion + unread: true
        const permitOutcome = yield* handleProjectWorkerEvent(deps, {
          accountId,
          projectId: project.id,
          conversationId: activeThread.conversationId,
          event: {
            kind: "permit",
            ticket: 7,
            question: true,
            title: "Should dead-letter replay require admin role?",
            command: "",
            options: ["Yes", "No"]
          }
        })
        assert.strictEqual(permitOutcome.handled, true)
        assert.strictEqual(permitOutcome.triageState, "waiting_on_user")
        let ws = (yield* workspaceStore.getWorkspace(accountId, project.id))!
        let thr = ws.threads.find((t) => t.conversationId === activeThread.conversationId)!
        assert.strictEqual(thr.triageState, "waiting_on_user")
        assert.strictEqual(thr.blockedQuestion, "Should dead-letter replay require admin role?")
        assert.strictEqual(thr.unread, true)

        // 2. `todos` -> updates progressDone / progressTotal
        yield* handleProjectWorkerEvent(deps, {
          accountId,
          projectId: project.id,
          conversationId: activeThread.conversationId,
          event: {
            kind: "todos",
            todos: [
              { id: "1", content: "Draft spec", status: "completed" },
              { id: "2", content: "Implement retries", status: "completed" },
              { id: "3", content: "Open PR", status: "in_progress" }
            ]
          }
        })
        ws = (yield* workspaceStore.getWorkspace(accountId, project.id))!
        thr = ws.threads.find((t) => t.conversationId === activeThread.conversationId)!
        assert.strictEqual(thr.progressDone, 2)
        assert.strictEqual(thr.progressTotal, 3)

        // 3. `command` with PR URL -> upserts PR + calls onPrUrlDetected
        const cmdOutcome = yield* handleProjectWorkerEvent(deps, {
          accountId,
          projectId: project.id,
          conversationId: activeThread.conversationId,
          threadTitle: activeThread.title,
          event: {
            kind: "command",
            command: "gh pr create --fill",
            exit: 0,
            timedOut: false,
            output: "Creating pull request...\nhttps://github.com/OpenAgentsInc/openagents.com/pull/509\n"
          }
        })
        assert.strictEqual(cmdOutcome.handled, true)
        assert.strictEqual(cmdOutcome.detectedPrs.length, 1)
        assert.strictEqual(detectedPrCalls.length, 1)
        assert.strictEqual(detectedPrCalls[0]!.prNumber, 509)
        assert.strictEqual(detectedPrCalls[0]!.repoSlug, "OpenAgentsInc/openagents.com")
        ws = (yield* workspaceStore.getWorkspace(accountId, project.id))!
        assert.strictEqual(ws.pullRequests.length, 1)
        assert.strictEqual(ws.pullRequests[0]!.prNumber, 509)

        // 4. `ended` failure -> waiting_on_user, no artifact/memory, frees slot & drains FIFO queued thread
        const failedOutcome = yield* handleProjectWorkerEvent(deps, {
          accountId,
          projectId: project.id,
          conversationId: activeThread.conversationId,
          threadTitle: activeThread.title,
          userPrompt: "Write the webhook retry spec",
          assistantReply: SAMPLE_DELIVERABLE_SPEC,
          event: {
            kind: "ended",
            ending: "failed",
            text: "Sandbox container exited with OOM"
          }
        })
        assert.strictEqual(failedOutcome.triageState, "waiting_on_user")
        assert.include(failedOutcome.triageSummary ?? "", "Sandbox container exited with OOM")
        assert.isUndefined(failedOutcome.upsertedArtifactId)
        assert.deepStrictEqual(failedOutcome.distilledMemoryBullets, [])
        assert.strictEqual(decisionFetchCalls, 0)
        assert.deepStrictEqual(drainedCalls, [queuedFirst.conversationId])

        ws = (yield* workspaceStore.getWorkspace(accountId, project.id))!
        thr = ws.threads.find((t) => t.conversationId === activeThread.conversationId)!
        assert.strictEqual(thr.triageState, "waiting_on_user")
        assert.isNull(thr.blockedQuestion)

        // 5. `ended` success via ProjectLifecycle service -> ready_for_review + real summary +
        //    artifact indexed + memory distilled + queue drained!
        const lifecycle = ProjectLifecycle.make(deps)
        const successOutcome = yield* lifecycle.handleWorkerEvent({
          accountId,
          projectId: project.id,
          conversationId: activeThread.conversationId,
          snapshot: {
            title: activeThread.title,
            messages: [
              makeChatMessage("m1", "user", "Write the webhook retry architecture spec"),
              makeChatMessage("m2", "assistant", SAMPLE_DELIVERABLE_SPEC)
            ]
          },
          event: {
            kind: "ended",
            ending: "finished",
            text: ""
          }
        })

        assert.strictEqual(successOutcome.handled, true)
        assert.strictEqual(successOutcome.triageState, "ready_for_review")
        assert.notInclude(successOutcome.triageSummary ?? "", "Turn finished")
        assert.include(successOutcome.triageSummary ?? "", "durable retry pipeline")
        assert.strictEqual(
          successOutcome.upsertedArtifactId,
          makeArtifactItemId(activeThread.conversationId)
        )
        assert.strictEqual(decisionFetchCalls, 1)
        assert.strictEqual(successOutcome.distilledMemoryBullets.length, 2)
        assert.strictEqual(
          successOutcome.drainedThreads.map((t) => t.conversationId).join(","),
          queuedFirst.conversationId
        )

        ws = (yield* workspaceStore.getWorkspace(accountId, project.id))!
        thr = ws.threads.find((t) => t.conversationId === activeThread.conversationId)!
        assert.strictEqual(thr.triageState, "ready_for_review")
        assert.strictEqual(thr.unread, true)
        assert.strictEqual(ws.libraryItems.length, 1)
        assert.strictEqual(ws.libraryItems[0]!.id, makeArtifactItemId(activeThread.conversationId))
        assert.strictEqual(ws.libraryItems[0]!.kind, "artifact")
        assert.strictEqual(ws.libraryItems[0]!.folder, "Artifacts")
        assert.strictEqual(ws.libraryItems[0]!.sourceConversationId, activeThread.conversationId)
        assert.include(ws.project.memoryDoc ?? "", LEARNED_FROM_THREADS_HEADING)
        assert.include(ws.project.memoryDoc ?? "", "HMAC-SHA256")

        // 6. Follow-up `ended` in the SAME conversation updates the SAME artifact item (no duplicate)
        //    and does NOT duplicate already-distilled memory bullets!
        const updatedSpec = SAMPLE_DELIVERABLE_SPEC.replace(
          "10-second socket timeout",
          "15-second socket timeout"
        )
        const followUpOutcome = yield* lifecycle.handleWorkerEvent({
          accountId,
          projectId: project.id,
          conversationId: activeThread.conversationId,
          threadTitle: activeThread.title,
          userPrompt: "Increase socket timeout to 15 seconds",
          assistantReply: updatedSpec,
          event: { kind: "ended", ending: "finished", text: "" }
        })
        assert.strictEqual(
          followUpOutcome.upsertedArtifactId,
          makeArtifactItemId(activeThread.conversationId)
        )
        assert.deepStrictEqual(followUpOutcome.distilledMemoryBullets, [])

        ws = (yield* workspaceStore.getWorkspace(accountId, project.id))!
        assert.strictEqual(ws.libraryItems.length, 1)
        assert.include(ws.libraryItems[0]!.content, "15-second socket timeout")
      }).pipe(
        Effect.provide(
          ProjectWorkspaceStore.layerMemory.pipe(Layer.provideMerge(TeamProjectStore.layerMemory))
        )
      )
  )

  it.effect("ProjectLifecycle.layer wires cleanly with ProjectWorkspaceStore", () =>
    Effect.gen(function*() {
      const teamStore = yield* TeamProjectStore
      const workspaceStore = yield* ProjectWorkspaceStore
      const lifecycle = yield* ProjectLifecycle

      const acct = "acct_layer_test"
      const project = yield* teamStore.upsertProject(acct, { name: "Layer Project" })
      const thread = yield* workspaceStore.spawnThread(acct, project.id, {
        externalId: "thr_layer_1",
        title: "Verify layer wiring"
      })

      const outcome = yield* lifecycle.handleWorkerEvent({
        accountId: acct,
        projectId: project.id,
        conversationId: thread.conversationId,
        assistantReply: "Verified Layer composition with zero errors.",
        event: { kind: "ended", ending: "finished", text: "" }
      })
      assert.strictEqual(outcome.handled, true)
      assert.strictEqual(outcome.triageState, "ready_for_review")
      assert.strictEqual(
        outcome.triageSummary,
        "Verified Layer composition with zero errors."
      )
    }).pipe(
      Effect.provide(
        ProjectLifecycle.layer({ apiKey: "" }).pipe(
          Layer.provideMerge(
            ProjectWorkspaceStore.layerMemory.pipe(Layer.provideMerge(TeamProjectStore.layerMemory))
          )
        )
      )
    )
  )
})

describe("Coordinator Live Feed Rollups & autoContinueOnLimitReset Circuit Breaker", () => {
  it.effect(
    "posts deduplicated Coordinator rollups on permit, PR detection, artifact indexing, and failed turns (with bounded 1,024-key FIFO eviction)",
    () =>
      Effect.gen(function*() {
        const teamStore = yield* TeamProjectStore
        const workspaceStore = yield* ProjectWorkspaceStore
        const eventStore = yield* SessionEventStore
        const accountId = "acct_rollup_feed"

        const project = yield* teamStore.upsertProject(accountId, {
          name: "OpenAgents Cloud",
          githubRepo: "OpenAgentsInc/openagents.com",
          maxConcurrentThreads: 2
        })
        const coordId = project.coordinatorConversationId!
        const thread = yield* workspaceStore.spawnThread(accountId, project.id, {
          externalId: "thr_rollup_1",
          title: "Wire Coordinator rollups",
          branchName: "oa/wire-rollups",
          triageState: "working",
          triageSummary: "Implementing"
        })

        const deps = {
          workspaceStore,
          eventStore,
          apiKey: ""
        }

        // 1. Permit rollup + duplicate suppression
        const permit1 = yield* handleProjectWorkerEvent(deps, {
          accountId,
          projectId: project.id,
          conversationId: thread.conversationId,
          event: {
            kind: "permit",
            ticket: 42,
            question: true,
            title: "Should we run database migrations now?",
            command: "",
            options: ["Yes", "No"]
          }
        })
        assert.deepStrictEqual(permit1.postedRollups, [`permit:${thread.conversationId}:42`])

        const permitDup = yield* handleProjectWorkerEvent(deps, {
          accountId,
          projectId: project.id,
          conversationId: thread.conversationId,
          event: {
            kind: "permit",
            ticket: 42,
            question: true,
            title: "Should we run database migrations now?",
            command: "",
            options: ["Yes", "No"]
          }
        })
        assert.deepStrictEqual(permitDup.postedRollups, [])

        // 2. PR opened rollup on `command`, then deduplicated when repeated on `ended`
        const cmdPr = yield* handleProjectWorkerEvent(deps, {
          accountId,
          projectId: project.id,
          conversationId: thread.conversationId,
          event: {
            kind: "command",
            command: "gh pr create --fill",
            exit: 0,
            timedOut: false,
            output: "https://github.com/OpenAgentsInc/openagents.com/pull/777\n"
          }
        })
        assert.deepStrictEqual(cmdPr.postedRollups, ["pr_opened:OpenAgentsInc/openagents.com#777"])

        // 3. Deliverable artifact indexed on `ended` (while same PR URL in reply is deduplicated)
        const replyWithSamePr = `${SAMPLE_DELIVERABLE_SPEC}\n\nTracked in https://github.com/OpenAgentsInc/openagents.com/pull/777`
        const endedArtifact = yield* handleProjectWorkerEvent(deps, {
          accountId,
          projectId: project.id,
          conversationId: thread.conversationId,
          assistantReply: replyWithSamePr,
          event: {
            kind: "ended",
            ending: "finished",
            text: ""
          }
        })
        const expectedArtifactKey = `artifact:${makeArtifactItemId(thread.conversationId)}:${replyWithSamePr.length}`
        assert.deepStrictEqual(endedArtifact.postedRollups, [expectedArtifactKey])

        // Replaying the exact same `ended` deliverable does not post a duplicate rollup
        const endedArtifactDup = yield* handleProjectWorkerEvent(deps, {
          accountId,
          projectId: project.id,
          conversationId: thread.conversationId,
          assistantReply: replyWithSamePr,
          event: {
            kind: "ended",
            ending: "finished",
            text: ""
          }
        })
        assert.deepStrictEqual(endedArtifactDup.postedRollups, [])

        // 4. Failed turn rollup notes auto-continue status and deduplicates within same minute bucket
        const fixedNowMs = 1_760_000_040_000
        const endedFail = yield* handleProjectWorkerEvent(deps, {
          accountId,
          projectId: project.id,
          conversationId: thread.conversationId,
          nowMs: fixedNowMs,
          event: {
            kind: "ended",
            ending: "failed",
            text: "Typecheck failed in SessionHub.ts"
          }
        })
        assert.deepStrictEqual(endedFail.postedRollups, [
          `ended_fail:${thread.conversationId}:failed:${Math.floor(fixedNowMs / 60000)}`
        ])
        const endedFailDup = yield* handleProjectWorkerEvent(deps, {
          accountId,
          projectId: project.id,
          conversationId: thread.conversationId,
          nowMs: fixedNowMs + 5_000,
          event: {
            kind: "ended",
            ending: "failed",
            text: "Typecheck failed in SessionHub.ts"
          }
        })
        assert.deepStrictEqual(endedFailDup.postedRollups, [])

        // Inspect persisted Coordinator stream events
        const events = yield* eventStore.listEvents(accountId, coordId)
        assert.strictEqual(events.length, 4)
        for (const ev of events) {
          assert.strictEqual(ev.kind, "completed")
          assert.strictEqual(ev.model, "coordinator-rollup")
          assert.strictEqual(ev.stopReason, "rollup")
        }
        assert.strictEqual(
          events[0]!.text,
          "Waiting on you — **Wire Coordinator rollups** (`oa/wire-rollups`): Should we run database migrations now?"
        )
        assert.strictEqual(
          events[1]!.text,
          "PR opened — **OpenAgentsInc/openagents.com #777** from **Wire Coordinator rollups** (https://github.com/OpenAgentsInc/openagents.com/pull/777)"
        )
        assert.strictEqual(
          events[2]!.text,
          "Artifact saved to Library — **Webhook Retry & Dead-Letter Architecture Spec** (from **Wire Coordinator rollups**)"
        )
        assert.include(events[3]!.text, "Wire Coordinator rollups")
        assert.include(events[3]!.text, "Auto-continue not armed")

        // 5. postCoordinatorRollup returns false when eventStore is absent
        const withoutStore = yield* postCoordinatorRollup(
          { eventStore: undefined },
          {
            accountId,
            projectId: project.id,
            teamId: null,
            coordinatorConversationId: coordId,
            dedupKey: "no_store_key",
            markdown: "Should not post"
          }
        )
        assert.strictEqual(withoutStore, false)

        // 6. Bounded 1,024-key FIFO eviction test (using a fresh project key prefix)
        const fifoProjectId = "prj_fifo_evict"
        const fifoCoordId = `coord_${fifoProjectId}`
        const firstPosted = yield* postCoordinatorRollup(deps, {
          accountId,
          projectId: fifoProjectId,
          teamId: null,
          coordinatorConversationId: fifoCoordId,
          dedupKey: "fifo_0",
          markdown: "Rollup 0"
        })
        assert.strictEqual(firstPosted, true)
        const firstDup = yield* postCoordinatorRollup(deps, {
          accountId,
          projectId: fifoProjectId,
          teamId: null,
          coordinatorConversationId: fifoCoordId,
          dedupKey: "fifo_0",
          markdown: "Rollup 0"
        })
        assert.strictEqual(firstDup, false)

        for (let i = 1; i <= MAX_COORDINATOR_ROLLUP_DEDUP_KEYS; i += 1) {
          const ok = yield* postCoordinatorRollup(deps, {
            accountId,
            projectId: fifoProjectId,
            teamId: null,
            coordinatorConversationId: fifoCoordId,
            dedupKey: `fifo_${i}`,
            markdown: `Rollup ${i}`
          })
          assert.strictEqual(ok, true)
        }
        // `fifo_0` has now been evicted FIFO, while the newest key is still deduplicated
        const oldestReposted = yield* postCoordinatorRollup(deps, {
          accountId,
          projectId: fifoProjectId,
          teamId: null,
          coordinatorConversationId: fifoCoordId,
          dedupKey: "fifo_0",
          markdown: "Rollup 0 after eviction"
        })
        assert.strictEqual(oldestReposted, true)
        const newestStillDeduped = yield* postCoordinatorRollup(deps, {
          accountId,
          projectId: fifoProjectId,
          teamId: null,
          coordinatorConversationId: fifoCoordId,
          dedupKey: `fifo_${MAX_COORDINATOR_ROLLUP_DEDUP_KEYS}`,
          markdown: "Duplicate newest"
        })
        assert.strictEqual(newestStillDeduped, false)
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            SessionEventStore.layerMemory,
            ProjectWorkspaceStore.layerMemory.pipe(Layer.provideMerge(TeamProjectStore.layerMemory))
          )
        )
      )
  )

  it("isRateLimitOrCapacityEnding detects no_capacity and 429/quota failures without false positives on compiler or test errors", () => {
    // True positives
    assert.strictEqual(isRateLimitOrCapacityEnding("no_capacity", ""), true)
    assert.strictEqual(isRateLimitOrCapacityEnding("no_capacity", "temporarily busy"), true)
    assert.strictEqual(isRateLimitOrCapacityEnding("failed", "HTTP 429 Too Many Requests"), true)
    assert.strictEqual(isRateLimitOrCapacityEnding("failed", "Error (429): slow down"), true)
    assert.strictEqual(
      isRateLimitOrCapacityEnding("failed", "RESOURCE_EXHAUSTED: Quota exceeded for model"),
      true
    )
    assert.strictEqual(
      isRateLimitOrCapacityEnding("failed", "Rate limit exceeded. Retry in 90s."),
      true
    )
    assert.strictEqual(
      isRateLimitOrCapacityEnding("failed", "You reached your usage limit — resets in 5 minutes."),
      true
    )
    assert.strictEqual(isRateLimitOrCapacityEnding("failed", "insufficient_quota"), true)

    // True negatives (must NOT false-positive)
    assert.strictEqual(
      isRateLimitOrCapacityEnding("failed", "Sandbox container exited with OOM"),
      false
    )
    assert.strictEqual(
      isRateLimitOrCapacityEnding(
        "failed",
        "TS2322 at src/server/SessionHub.ts:429:5 - Type 'string' is not assignable to type 'number'"
      ),
      false
    )
    assert.strictEqual(
      isRateLimitOrCapacityEnding("failed", "FAIL src/tests/Auth.test.ts: expected 429 to equal 200"),
      false
    )
    assert.strictEqual(
      isRateLimitOrCapacityEnding("failed", "SyntaxError: Unexpected token at line 429"),
      false
    )
    assert.strictEqual(
      isRateLimitOrCapacityEnding("failed", "Command failed with exit code 1: pnpm test"),
      false
    )
    assert.strictEqual(
      isRateLimitOrCapacityEnding("finished", "Added HTTP 429 rate limit retry handling"),
      false
    )
    assert.strictEqual(isRateLimitOrCapacityEnding("cancelled", "429 rate limit"), false)

    // Retry delay hint parsing + clamping (30_000..900_000 ms, default 60_000 ms)
    assert.strictEqual(parseAutoContinueRetryDelayMs("Rate limit hit"), DEFAULT_AUTO_CONTINUE_DELAY_MS)
    assert.strictEqual(parseAutoContinueRetryDelayMs("HTTP 429; Retry-After: 120"), 120_000)
    assert.strictEqual(parseAutoContinueRetryDelayMs("Resets in 2m 30s"), 150_000)
    assert.strictEqual(parseAutoContinueRetryDelayMs("Retry in 5s"), MIN_AUTO_CONTINUE_DELAY_MS)
    assert.strictEqual(parseAutoContinueRetryDelayMs("Resets in 4 hours"), MAX_AUTO_CONTINUE_DELAY_MS)
    const baseMs = Date.parse("2026-11-28T23:00:00Z")
    assert.strictEqual(
      parseAutoContinueRetryDelayMs("Resets at 2026-11-28T23:05:00Z", baseMs),
      300_000
    )
  })

  it.effect(
    "autoContinueOnLimitReset marks thread idle and schedules auto-continue only when enabled and not paused",
    () =>
      Effect.gen(function*() {
        const teamStore = yield* TeamProjectStore
        const workspaceStore = yield* ProjectWorkspaceStore
        const eventStore = yield* SessionEventStore
        const accountId = "acct_circuit_breaker"

        // Case 1: autoContinueOnLimitReset = true, paused = false -> arms circuit breaker!
        const enabledProject = yield* teamStore.upsertProject(accountId, {
          name: "Auto-Continue Enabled",
          autoContinueOnLimitReset: true,
          paused: false,
          maxConcurrentThreads: 1
        })
        const activeThread = yield* workspaceStore.spawnThread(accountId, enabledProject.id, {
          externalId: "thr_cb_active",
          title: "Refactor billing pipeline",
          branchName: "oa/refactor-billing",
          triageState: "working",
          triageSummary: "Running tests"
        })
        yield* workspaceStore.spawnThread(accountId, enabledProject.id, {
          externalId: "thr_cb_queued",
          title: "Queued follow-up task",
          triageState: "idle",
          triageSummary: "Queued (1/1 threads active)"
        })

        const scheduledCalls: Array<AutoContinueScheduleEvent> = []
        const drainedCalls: Array<string> = []
        const deps = {
          workspaceStore,
          eventStore,
          apiKey: "",
          onDrainThread: (thr: ProjectThreadSummary) => {
            drainedCalls.push(thr.conversationId)
          },
          onScheduleAutoContinue: (ev: AutoContinueScheduleEvent) =>
            Effect.sync(() => {
              scheduledCalls.push(ev)
            })
        }

        const cbOutcome = yield* handleProjectWorkerEvent(deps, {
          accountId,
          projectId: enabledProject.id,
          conversationId: activeThread.conversationId,
          nowMs: 1_760_000_100_000,
          event: {
            kind: "ended",
            ending: "failed",
            text: "HTTP 429 RESOURCE_EXHAUSTED: usage limit reached, retry in 3 minutes"
          }
        })

        assert.strictEqual(cbOutcome.handled, true)
        assert.strictEqual(cbOutcome.autoContinueScheduled, true)
        assert.strictEqual(cbOutcome.triageState, "idle")
        assert.strictEqual(cbOutcome.triageSummary, AUTO_CONTINUE_TRIAGE_SUMMARY)
        // Circuit breaker does not drain queued threads into an exhausted limit
        assert.deepStrictEqual(cbOutcome.drainedThreads, [])
        assert.deepStrictEqual(drainedCalls, [])

        assert.strictEqual(scheduledCalls.length, 1)
        assert.strictEqual(scheduledCalls[0]!.accountId, accountId)
        assert.strictEqual(scheduledCalls[0]!.projectId, enabledProject.id)
        assert.strictEqual(scheduledCalls[0]!.conversationId, activeThread.conversationId)
        assert.strictEqual(scheduledCalls[0]!.threadTitle, "Refactor billing pipeline")
        assert.strictEqual(scheduledCalls[0]!.branchName, "oa/refactor-billing")
        assert.strictEqual(scheduledCalls[0]!.delayMs, 180_000)

        const enabledWs = (yield* workspaceStore.getWorkspace(accountId, enabledProject.id))!
        const updatedActive = enabledWs.threads.find(
          (t) => t.conversationId === activeThread.conversationId
        )!
        assert.strictEqual(updatedActive.triageState, "idle")
        assert.strictEqual(updatedActive.triageSummary, AUTO_CONTINUE_TRIAGE_SUMMARY)
        assert.strictEqual(updatedActive.unread, false)
        assert.strictEqual(isQueuedThread(updatedActive), false)

        const coordEvents = yield* eventStore.listEvents(
          accountId,
          enabledProject.coordinatorConversationId!
        )
        assert.strictEqual(coordEvents.length, 1)
        assert.include(coordEvents[0]!.text, "Auto-continue is armed")

        // Case 2: autoContinueOnLimitReset = false -> falls back to waiting_on_user and does NOT schedule
        const disabledProject = yield* teamStore.upsertProject(accountId, {
          name: "Auto-Continue Disabled",
          autoContinueOnLimitReset: false,
          paused: false
        })
        const disabledThread = yield* workspaceStore.spawnThread(accountId, disabledProject.id, {
          externalId: "thr_cb_disabled",
          title: "No auto-continue task",
          triageState: "working"
        })

        const disabledOutcome = yield* handleProjectWorkerEvent(deps, {
          accountId,
          projectId: disabledProject.id,
          conversationId: disabledThread.conversationId,
          event: {
            kind: "ended",
            ending: "no_capacity",
            text: "Provider capacity exhausted"
          }
        })
        assert.strictEqual(disabledOutcome.autoContinueScheduled, false)
        assert.strictEqual(disabledOutcome.triageState, "waiting_on_user")
        assert.strictEqual(scheduledCalls.length, 1)

        const disabledWs = (yield* workspaceStore.getWorkspace(accountId, disabledProject.id))!
        const disabledThr = disabledWs.threads.find(
          (t) => t.conversationId === disabledThread.conversationId
        )!
        assert.strictEqual(disabledThr.triageState, "waiting_on_user")
        assert.strictEqual(disabledThr.unread, true)

        // Case 3: autoContinueOnLimitReset = true BUT paused = true -> does NOT schedule!
        const pausedProject = yield* teamStore.upsertProject(accountId, {
          name: "Paused Project",
          autoContinueOnLimitReset: true,
          paused: true
        })
        const pausedThread = yield* workspaceStore.spawnThread(accountId, pausedProject.id, {
          externalId: "thr_cb_paused",
          title: "Paused project task",
          triageState: "working"
        })

        const pausedOutcome = yield* handleProjectWorkerEvent(deps, {
          accountId,
          projectId: pausedProject.id,
          conversationId: pausedThread.conversationId,
          event: {
            kind: "ended",
            ending: "no_capacity",
            text: "Usage limit hit"
          }
        })
        assert.strictEqual(pausedOutcome.autoContinueScheduled, false)
        assert.strictEqual(pausedOutcome.triageState, "waiting_on_user")
        assert.strictEqual(scheduledCalls.length, 1)
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            SessionEventStore.layerMemory,
            ProjectWorkspaceStore.layerMemory.pipe(Layer.provideMerge(TeamProjectStore.layerMemory))
          )
        )
      )
  )

  it.effect(
    "postWebhookCoordinatorRollup posts deduplicated pr_merged, ci_failed, and review_requested entries into the project Coordinator feed",
    () =>
      Effect.gen(function*() {
        const teamStore = yield* TeamProjectStore
        const workspaceStore = yield* ProjectWorkspaceStore
        const eventStore = yield* SessionEventStore
        const accountId = "acct_webhook_rollups"

        const project = yield* teamStore.upsertProject(accountId, {
          name: "Webhook Project",
          githubRepo: "OpenAgentsInc/openagents.com"
        })
        const thread = yield* workspaceStore.spawnThread(accountId, project.id, {
          externalId: "thr_wh_1",
          title: "Ship GitHub webhooks"
        })

        const deps = { workspaceStore, eventStore }

        const mergedOk = yield* postWebhookCoordinatorRollup(deps, {
          accountId,
          projectId: project.id,
          kind: "pr_merged",
          repoSlug: "OpenAgentsInc/openagents.com",
          prNumber: 901,
          summary: "Merged into main by @alice",
          conversationId: thread.conversationId
        })
        assert.strictEqual(mergedOk, true)

        // Duplicate pr_merged delivery is suppressed
        const mergedDup = yield* postWebhookCoordinatorRollup(deps, {
          accountId,
          projectId: project.id,
          kind: "pr_merged",
          repoSlug: "OpenAgentsInc/openagents.com",
          prNumber: 901,
          summary: "Merged into main by @alice",
          conversationId: thread.conversationId
        })
        assert.strictEqual(mergedDup, false)

        const ciFailedOk = yield* postWebhookCoordinatorRollup(deps, {
          accountId,
          projectId: project.id,
          kind: "ci_failed",
          repoSlug: "OpenAgentsInc/openagents.com",
          prNumber: 902,
          summary: "vitest failed on ProjectLifecycle.test.ts",
          conversationId: thread.conversationId
        })
        assert.strictEqual(ciFailedOk, true)

        const reviewOk = yield* postWebhookCoordinatorRollup(deps, {
          accountId,
          projectId: project.id,
          kind: "review_requested",
          repoSlug: "OpenAgentsInc/openagents.com",
          prNumber: 902,
          summary: "Review requested from @bob",
          conversationId: thread.conversationId
        })
        assert.strictEqual(reviewOk, true)

        // Non-existent project returns false cleanly
        const missingProject = yield* postWebhookCoordinatorRollup(deps, {
          accountId,
          projectId: "prj_does_not_exist",
          kind: "pr_merged",
          repoSlug: "OpenAgentsInc/openagents.com",
          prNumber: 999,
          summary: "Should be ignored",
          conversationId: null
        })
        assert.strictEqual(missingProject, false)

        const coordEvents = yield* eventStore.listEvents(
          accountId,
          project.coordinatorConversationId!
        )
        assert.strictEqual(coordEvents.length, 3)
        assert.strictEqual(coordEvents[0]!.model, "coordinator-rollup")
        assert.strictEqual(coordEvents[0]!.stopReason, "rollup")
        assert.include(coordEvents[0]!.text, "PR merged — **OpenAgentsInc/openagents.com #901**")
        assert.include(coordEvents[0]!.text, "Ship GitHub webhooks")
        assert.include(coordEvents[0]!.text, "Merged into main by @alice")
        assert.include(coordEvents[1]!.text, "CI failed — **OpenAgentsInc/openagents.com #902**")
        assert.include(coordEvents[1]!.text, "vitest failed on ProjectLifecycle.test.ts")
        assert.include(
          coordEvents[2]!.text,
          "Review requested — **OpenAgentsInc/openagents.com #902**"
        )
        assert.include(coordEvents[2]!.text, "Review requested from @bob")
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            SessionEventStore.layerMemory,
            ProjectWorkspaceStore.layerMemory.pipe(Layer.provideMerge(TeamProjectStore.layerMemory))
          )
        )
      )
  )

  it("extractDurableMemoryBullets strips conversational acknowledgement lead-ins without dropping approved standing preferences", () => {
    const bullets = extractDurableMemoryBullets(
      "Going forward in this project, always keep the Coordinator on low effort and plan before starting multi-task dumps.",
      "Got it — saved your standing project preference: keep the Coordinator on low effort for fast routing and always show a proposed plan before launching multi-task thread fan-outs.",
      "Tune project coordinator settings"
    )
    assert.strictEqual(bullets.length, 1)
    assert.include(bullets[0]!, "keep the Coordinator on low effort")
    assert.notInclude(bullets[0]!.toLowerCase(), "got it")
  })
})
