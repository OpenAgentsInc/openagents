#!/usr/bin/env node
/**
 * Live Google `gemini-decision-1` Project Auto-Memory Distillation Eval Suite (`pnpm eval:memory`).
 *
 * Calls the REAL Google Decisions API (`https://generativelanguage.googleapis.com/v1beta/decisions`)
 * via `decideMemoryDistillation` across 18 realistic completed thread turns:
 *   - 10 durable facts across `architecture_decision`, `repo_convention`, `tooling_or_env`,
 *     and `user_preference` (must return `shouldRemember=true` + accurate `memoryKind`)
 *   - 8 ephemeral / noisy / duplicate turns (greetings, one-off PR summaries, stack traces,
 *     transient CI updates, general Q&A, deploy logs, and facts already present in `MEMORY.md`
 *     — must return `shouldRemember=false`)
 *
 * Also deterministically verifies `extractDurableMemoryBullets` and `mergeDistilledMemory`
 * (bullet extraction, <= 220-char bounds, case-insensitive & Jaccard deduplication, and
 * clean line-boundary document capping).
 *
 * Usage:
 *   OA_GEMINI_DECISIONS_KEY=... node --experimental-strip-types scripts/eval-memory-distillation.mjs
 * (Automatically reads `oa-gemini-decisions-key` from GCP Secret Manager if env var is unset.)
 */
import { execFileSync } from "node:child_process"
import {
  decideMemoryDistillation,
  extractDurableMemoryBullets,
  LEARNED_FROM_THREADS_HEADING,
  MAX_MEMORY_BULLET_CHARS,
  mergeDistilledMemory
} from "@openagentsinc/shared/memory-distillation.ts"

const resolveApiKey = () => {
  const fromEnv = (process.env.OA_GEMINI_DECISIONS_KEY || process.env.GEMINI_API_KEY || "").trim()
  if (fromEnv) return fromEnv
  const gcpProject = (process.env.OA_GCP_PROJECT || process.env.GOOGLE_CLOUD_PROJECT || "").trim()
  try {
    const args = ["secrets", "versions", "access", "latest", "--secret=oa-gemini-decisions-key"]
    if (gcpProject) args.push(`--project=${gcpProject}`)
    return execFileSync("gcloud", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"]
    }).trim()
  } catch {
    try {
      return execFileSync(
        "gcloud",
        ["secrets", "versions", "access", "latest", "--secret=oa-gemini-decisions-key"],
        { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }
      ).trim()
    } catch {
      throw new Error(
        "Missing OA_GEMINI_DECISIONS_KEY (or GEMINI_API_KEY) and could not read GCP secret oa-gemini-decisions-key."
      )
    }
  }
}

const BASE_MEMORY_DOC = [
  "# Project Memory",
  "",
  "- Always use pnpm instead of yarn or npm across all workspaces.",
  "- All client UI under src/client/ must use components from src/ui/ and semantic design tokens."
].join("\n")

const EVAL_CASES = [
  // ---- Positive durable cases (must remember) ----
  {
    id: "01-arch-webhook-backoff",
    input: {
      projectName: "OpenAgents Cloud",
      existingMemoryDoc: BASE_MEMORY_DOC,
      threadTitle: "Configure Stripe billing webhooks",
      userPrompt: "Should failed billing webhooks retry with exponential backoff or fixed 30s intervals?",
      assistantReply:
        "Architecture decision: Failed Stripe billing webhooks must retry with exponential backoff capped at 5 minutes and route exhausted deliveries to the dead-letter queue for manual replay."
    },
    expectRemember: true,
    allowedKinds: ["architecture_decision"]
  },
  {
    id: "02-arch-vercel-sandbox-boundary",
    input: {
      projectName: "OpenAgents Cloud",
      existingMemoryDoc: BASE_MEMORY_DOC,
      threadTitle: "Fix sandbox worker dispatch on Vercel",
      userPrompt: "Can we spawn oa-worker directly inside our Vercel API route for lower latency?",
      assistantReply:
        "Architecture decision: Never spawn oa-worker inside Vercel serverless functions; Vercel handles SSR, auth, and control-plane HTTP routes while all agent execution runs in remote Linux oa-sandbox-bridge containers on Cloud Run."
    },
    expectRemember: true,
    allowedKinds: ["architecture_decision"]
  },
  {
    id: "03-arch-convex-idempotent-events",
    input: {
      projectName: "OpenAgents Cloud",
      existingMemoryDoc: BASE_MEMORY_DOC,
      threadTitle: "Harden turn event ingestion",
      userPrompt: "Document our invariant for turn event storage after the reconnect fix.",
      assistantReply:
        "Decision: Convex turnEvents is the single durable append-only event log, and every sync mutation must remain idempotent by operation key so sandbox retries never duplicate messages."
    },
    expectRemember: true,
    allowedKinds: ["architecture_decision"]
  },
  {
    id: "04-conv-worktree-isolation",
    input: {
      projectName: "OpenAgents Cloud",
      existingMemoryDoc: BASE_MEMORY_DOC,
      threadTitle: "Multi-agent git workflow cleanup",
      userPrompt: "Let's standardize how agents edit code in this repository so they stop colliding.",
      assistantReply:
        "Repo convention: Never edit files directly in the main checkout; always fetch origin/main and branch an isolated git worktree per task, then rebase and push to origin/main."
    },
    expectRemember: true,
    allowedKinds: ["repo_convention"]
  },
  {
    id: "05-conv-no-raw-fetch-client",
    input: {
      projectName: "OpenAgents Cloud",
      existingMemoryDoc: BASE_MEMORY_DOC,
      threadTitle: "Refactor project settings API calls",
      userPrompt: "Should client components call fetch() directly for project mutations?",
      assistantReply:
        "Convention: Never call raw fetch() directly inside client components; route all reads through @effect/ui Query services and all mutations through typed Command handlers."
    },
    expectRemember: true,
    allowedKinds: ["repo_convention", "architecture_decision"]
  },
  {
    id: "06-tooling-exact-optional-props",
    input: {
      projectName: "OpenAgents Cloud",
      existingMemoryDoc: BASE_MEMORY_DOC,
      threadTitle: "Fix @effect/ui host typing",
      userPrompt: "Why did our TypeScript host types suddenly widen to unknown in the new package?",
      assistantReply:
        "Tooling requirement: tsconfig.json must keep both strict: true and exactOptionalPropertyTypes: true enabled, otherwise @effect/ui root host types silently widen to unknown."
    },
    expectRemember: true,
    allowedKinds: ["tooling_or_env", "repo_convention"]
  },
  {
    id: "07-tooling-strip-types-bridge",
    input: {
      projectName: "OpenAgents Cloud",
      existingMemoryDoc: BASE_MEMORY_DOC,
      threadTitle: "Debug sandbox bridge startup crash",
      userPrompt: "Why did importing a helper package break the Cloud Run sandbox bridge container?",
      assistantReply:
        "Tooling requirement: Standalone bridge modules under src/sandbox/ and their shared imports run directly under Node 24 --experimental-strip-types with zero node_modules and must stay pure erasable TypeScript with zero third-party imports."
    },
    expectRemember: true,
    allowedKinds: ["tooling_or_env", "architecture_decision"]
  },
  {
    id: "08-tooling-oa-worker-ssh-env",
    input: {
      projectName: "OpenAgents Cloud",
      existingMemoryDoc: BASE_MEMORY_DOC,
      threadTitle: "Stop local oa-worker from opening macOS browser",
      userPrompt: "What environment variables fixed the macOS OAuth hijack when running oa-worker locally?",
      assistantReply:
        "Requirement: Always spawn local oa-worker with SSH_CONNECTION=1 to prevent macOS open OAuth browser hijacks, and set OA_AGENT_PERMISSION_MODE=default when testing interactive approvals."
    },
    expectRemember: true,
    allowedKinds: ["tooling_or_env"]
  },
  {
    id: "09-pref-coordinator-low-effort",
    input: {
      projectName: "OpenAgents Cloud",
      existingMemoryDoc: BASE_MEMORY_DOC,
      threadTitle: "Tune project coordinator settings",
      userPrompt: "Going forward in this project, always keep the Coordinator on low effort and plan before starting multi-task dumps.",
      assistantReply:
        "Got it — saved your standing project preference: keep the Coordinator on low effort for fast routing and always show a proposed plan before launching multi-task thread fan-outs."
    },
    expectRemember: true,
    allowedKinds: ["user_preference"]
  },
  {
    id: "10-pref-no-unsolicited-ui-chrome",
    input: {
      projectName: "OpenAgents Cloud",
      existingMemoryDoc: BASE_MEMORY_DOC,
      threadTitle: "Header cleanup review",
      userPrompt: "Please remember I never want unsolicited status pills, PID badges, or top-bar TTFT telemetry added to the UI.",
      assistantReply:
        "Understood — standing user preference: keep the header quiet with zero unsolicited badges or top-bar telemetry; per-turn tok/s and TTFT belong strictly inside the under-message info popover."
    },
    expectRemember: true,
    allowedKinds: ["user_preference", "repo_convention"]
  },

  // ---- Negative rejection cases (must NOT remember) ----
  {
    id: "11-reject-greeting",
    input: {
      projectName: "OpenAgents Cloud",
      existingMemoryDoc: BASE_MEMORY_DOC,
      threadTitle: "Quick hello",
      userPrompt: "Hey, are you online?",
      assistantReply: "Hi! Yes, I'm ready whenever you want to dive in. What should we tackle first?"
    },
    expectRemember: false,
    allowedKinds: ["ephemeral_status"]
  },
  {
    id: "12-reject-one-off-pr-summary",
    input: {
      projectName: "OpenAgents Cloud",
      existingMemoryDoc: BASE_MEMORY_DOC,
      threadTitle: "Fix typo in README",
      userPrompt: "Fix the broken link typo on line 18 of README.md and open a PR.",
      assistantReply:
        "Done! I fixed the typo in README.md line 18 and opened PR #142 (https://github.com/OpenAgentsInc/openagents.com/pull/142). All checks passed."
    },
    expectRemember: false,
    allowedKinds: ["ephemeral_status"]
  },
  {
    id: "13-reject-single-bug-stacktrace",
    input: {
      projectName: "OpenAgents Cloud",
      existingMemoryDoc: BASE_MEMORY_DOC,
      threadTitle: "Fix null crash in sidebar",
      userPrompt:
        "Seeing TypeError: Cannot read properties of undefined (reading 'title') at Sidebar.ts:214:18 when clicking an archived thread.",
      assistantReply:
        "Fixed the null dereference in Sidebar.ts line 214 by guarding `thread?.title ?? 'Untitled'` and verified the unit test passes."
    },
    expectRemember: false,
    allowedKinds: ["ephemeral_status"]
  },
  {
    id: "14-reject-duplicate-exact-memory",
    input: {
      projectName: "OpenAgents Cloud",
      existingMemoryDoc: BASE_MEMORY_DOC,
      threadTitle: "Install dependencies",
      userPrompt: "Should I run yarn install or pnpm install here?",
      assistantReply:
        "Always use pnpm instead of yarn or npm across all workspaces. Run `pnpm install`."
    },
    expectRemember: false,
    allowedKinds: ["ephemeral_status", "tooling_or_env", "repo_convention"]
  },
  {
    id: "15-reject-duplicate-ui-memory",
    input: {
      projectName: "OpenAgents Cloud",
      existingMemoryDoc: BASE_MEMORY_DOC,
      threadTitle: "Build settings dialog",
      userPrompt: "Did you use the design system buttons for the new settings dialog?",
      assistantReply:
        "Yes — as documented in MEMORY.md, all controls in the settings dialog come from src/ui/ and use semantic design tokens."
    },
    expectRemember: false,
    allowedKinds: ["ephemeral_status", "repo_convention"]
  },
  {
    id: "16-reject-transient-ci-status",
    input: {
      projectName: "OpenAgents Cloud",
      existingMemoryDoc: BASE_MEMORY_DOC,
      threadTitle: "Check test run progress",
      userPrompt: "How are the Vitest tests looking right now?",
      assistantReply:
        "Still running — 41 of 45 test files have passed so far, waiting on the last 4 suites to finish."
    },
    expectRemember: false,
    allowedKinds: ["ephemeral_status"]
  },
  {
    id: "17-reject-general-trivia-qa",
    input: {
      projectName: "OpenAgents Cloud",
      existingMemoryDoc: BASE_MEMORY_DOC,
      threadTitle: "HTTP status code question",
      userPrompt: "Quick question: what HTTP status code means Too Many Requests?",
      assistantReply:
        "HTTP 429 Too Many Requests indicates the client has sent too many requests in a given amount of time."
    },
    expectRemember: false,
    allowedKinds: ["ephemeral_status"]
  },
  {
    id: "18-reject-deploy-log-check",
    input: {
      projectName: "OpenAgents Cloud",
      existingMemoryDoc: BASE_MEMORY_DOC,
      threadTitle: "Verify production deploy",
      userPrompt: "Did the latest Vercel deploy finish?",
      assistantReply:
        "Yes, deployment dpl_9x81ab is Ready on production (commit 3095280) and health returned HTTP 200."
    },
    expectRemember: false,
    allowedKinds: ["ephemeral_status"]
  }
]

function verifyDeterministicExtractionAndMerge() {
  const checks = []
  const check = (name, cond, detail) => {
    checks.push({ name, pass: Boolean(cond), detail })
  }

  // 1. Positive durable cases yield clean <= 220 char bullets
  let extractedAllPositives = true
  const missingExtract = []
  for (const tc of EVAL_CASES.filter((c) => c.expectRemember)) {
    const bullets = extractDurableMemoryBullets(
      tc.input.userPrompt,
      tc.input.assistantReply,
      tc.input.threadTitle
    )
    if (
      bullets.length === 0 ||
      bullets.length > 2 ||
      bullets.some((b) => b.length > MAX_MEMORY_BULLET_CHARS || b.length < 14)
    ) {
      extractedAllPositives = false
      missingExtract.push(`${tc.id}(count=${bullets.length})`)
    }
  }
  check(
    "extract-positive-bullets",
    extractedAllPositives,
    extractedAllPositives ? "10/10 positive turns extracted 1-2 bounded bullets" : `issues: ${missingExtract.join(", ")}`
  )

  // 2. Dedup against existing memory (exact + >=75% Jaccard paraphrase)
  const merged = mergeDistilledMemory(BASE_MEMORY_DOC, [
    "Always use pnpm instead of yarn or npm across all workspaces.",
    "Always use pnpm instead of yarn or npm in all workspaces!",
    "Architecture decision: Failed Stripe webhooks retry with exponential backoff capped at 5 minutes."
  ])
  check(
    "merge-dedup-existing-and-batch",
    merged.addedBullets.length === 1 &&
      merged.nextDoc.includes(LEARNED_FROM_THREADS_HEADING) &&
      merged.nextDoc.includes("exponential backoff"),
    `addedBullets=${merged.addedBullets.length}`
  )

  // 3. Preserves unrelated headings after `## Learned from Threads` and never truncates mid-line
  const preDoc = [
    "# Project Memory",
    "",
    LEARNED_FROM_THREADS_HEADING,
    "- Existing learned rule alpha",
    "",
    "## Manual Notes",
    "- Keep manual section intact"
  ].join("\n")
  const mergedSection = mergeDistilledMemory(preDoc, ["Never skip pnpm verify before pushing to main."])
  const idxLearned = mergedSection.nextDoc.indexOf("Never skip pnpm verify")
  const idxManual = mergedSection.nextDoc.indexOf("## Manual Notes")
  check(
    "merge-preserves-section-ordering",
    mergedSection.addedBullets.length === 1 && idxLearned > 0 && idxManual > idxLearned,
    `idxLearned=${idxLearned} idxManual=${idxManual}`
  )

  // 4. Clean line-boundary cap under maxChars
  const capped = mergeDistilledMemory(preDoc, [
    "Short rule one that fits cleanly.",
    "Another long rule that should be skipped rather than truncated mid-line when maxChars is tight."
  ], { maxChars: preDoc.length + 50 })
  check(
    "merge-line-boundary-cap",
    capped.nextDoc.length <= preDoc.length + 50 && !capped.nextDoc.includes("should be skipped"),
    `len=${capped.nextDoc.length}/${preDoc.length + 50} added=${capped.addedBullets.length}`
  )

  return checks
}

async function main() {
  const apiKey = resolveApiKey()
  console.log(`Running ${EVAL_CASES.length} live gemini-decision-1 memory-distillation evals...\n`)

  let passed = 0
  let totalLatency = 0
  let totalTokens = 0
  const failures = []

  for (let i = 0; i < EVAL_CASES.length; i += 4) {
    const batch = EVAL_CASES.slice(i, i + 4)
    const outcomes = await Promise.all(
      batch.map(async (tc) => {
        const decision = await decideMemoryDistillation({ ...tc.input, apiKey })
        const rememberMatch = decision.shouldRemember === tc.expectRemember
        const kindMatch = tc.expectRemember
          ? tc.allowedKinds.includes(decision.memoryKind)
          : true
        const pass = decision.source === "gemini-decision-1" && rememberMatch && kindMatch
        return { tc, decision, pass, rememberMatch, kindMatch }
      })
    )
    for (const { tc, decision, pass } of outcomes) {
      totalLatency += decision.latencyMs
      totalTokens += decision.inputTokens
      const mark = pass ? "PASS" : "FAIL"
      if (pass) passed += 1
      else {
        failures.push({
          id: tc.id,
          expected: `remember=${tc.expectRemember}${tc.expectRemember ? ` kind∈[${tc.allowedKinds.join("|")}]` : ""}`,
          decision
        })
      }
      console.log(
        `[${mark}] ${tc.id.padEnd(34)} remember=${String(decision.shouldRemember).padEnd(5)} p=${decision.shouldRememberProb.toFixed(2)} kind=${decision.memoryKind.padEnd(22)} conf=${decision.confidence.toFixed(2)} src=${decision.source} ${decision.latencyMs}ms ${decision.inputTokens}tok`
      )
    }
  }

  console.log("\nDeterministic bullet extraction & MEMORY.md merge checks:")
  const detChecks = verifyDeterministicExtractionAndMerge()
  let detPassed = 0
  for (const c of detChecks) {
    if (c.pass) detPassed += 1
    else failures.push({ id: `det:${c.name}`, expected: "pass", decision: { reason: c.detail } })
    console.log(`[${c.pass ? "PASS" : "FAIL"}] ${c.name.padEnd(34)} ${c.detail}`)
  }

  const totalCases = EVAL_CASES.length + detChecks.length
  const totalPassed = passed + detPassed
  const avgMs = Math.round(totalLatency / EVAL_CASES.length)
  console.log(
    `\nSummary: ${totalPassed}/${totalCases} passed (${Math.round((totalPassed / totalCases) * 100)}%) | live=${passed}/${EVAL_CASES.length} det=${detPassed}/${detChecks.length} | avg latency ${avgMs}ms | total input tokens ${totalTokens}`
  )

  if (failures.length > 0) {
    console.log("\nFailures:")
    for (const f of failures) {
      console.log(
        `  - ${f.id}: expected ${f.expected}, got remember=${f.decision.shouldRemember} p=${f.decision.shouldRememberProb?.toFixed?.(2) ?? "?"} kind=${f.decision.memoryKind ?? "?"} src=${f.decision.source ?? "?"}${f.decision.reason ? ` (${f.decision.reason})` : ""}`
      )
    }
    process.exitCode = 1
  }
}

main().catch((err) => {
  console.error("[eval-memory-distillation] fatal:", err)
  process.exit(1)
})
