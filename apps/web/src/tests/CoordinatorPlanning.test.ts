// @vitest-environment happy-dom
import { describe, expect, it } from "@effect/vitest"
import { Schema } from "effect"
import {
  buildProposedProjectPlan,
  coalesceTaskIntents,
  formatCoordinatorRollupMessage,
  ProposedProjectPlan,
  type CoordinatorRollupEvent,
  type RawTaskIntent
} from "@openagentsinc/shared/coordinator-planning.ts"

const FIVE_RAPID_FIRE_INTENTS: ReadonlyArray<RawTaskIntent> = [
  {
    title: "Fix checkout double-charge bug",
    prompt: "Fix checkout double-charge race when clicking Pay twice",
    branchName: "oa/fix-checkout-double-charge"
  },
  {
    title: "Fix Stripe webhook signature retries",
    prompt: "Verify Stripe webhook signatures and add idempotent retry handling",
    branchName: "oa/fix-stripe-webhook-retries"
  },
  {
    title: "Refresh pricing CTA copy",
    prompt: "Update pricing page CTA button contrast and hero headline copy",
    branchName: "oa/refresh-pricing-cta"
  },
  {
    title: "Optimize dashboard query latency",
    prompt: "Profile slow dashboard SQL queries and reduce p95 latency",
    branchName: "oa/optimize-dashboard-latency"
  },
  {
    title: "Draft changelog once merged",
    prompt: "Draft changelog once all PRs are merged",
    branchName: "oa/draft-changelog"
  }
]

describe("coalesceTaskIntents", () => {
  it("coalesces checkout + Stripe webhook tasks into 1 thread, keeps CTA & perf separate, and defers post-merge changelog (5 raw -> 3 active + 1 deferred)", () => {
    const result = coalesceTaskIntents(FIVE_RAPID_FIRE_INTENTS)

    expect(result.rawIntentCount).toBe(5)

    const active = result.tasks.filter((task) => !task.deferred)
    const deferred = result.tasks.filter((task) => Boolean(task.deferred))

    expect(active).toHaveLength(3)
    expect(deferred).toHaveLength(1)
    expect(result.deferredNotes).toHaveLength(1)
    expect(result.deferredNotes[0]).toContain("Draft changelog once merged")

    const mergedCheckoutTask = active[0]!
    expect(mergedCheckoutTask.coalescedFromCount).toBe(2)
    expect(mergedCheckoutTask.prompt).toContain("Merged tasks:\n- ")
    expect(mergedCheckoutTask.prompt).toContain("Fix checkout double-charge race")
    expect(mergedCheckoutTask.prompt).toContain("Verify Stripe webhook signatures")
    expect(mergedCheckoutTask.selected).toBe(true)

    const ctaTask = active[1]!
    expect(ctaTask.title).toContain("pricing CTA")
    expect(ctaTask.coalescedFromCount).toBeUndefined()

    const perfTask = active[2]!
    expect(perfTask.title).toContain("dashboard query latency")
    expect(perfTask.coalescedFromCount).toBeUndefined()

    const changelogTask = deferred[0]!
    expect(changelogTask.deferred).toBe(true)
    expect(changelogTask.selected).toBe(false)
    expect(changelogTask.title).toBe("Draft changelog once merged")
  })

  it("coalesces tasks via normalized domain keyword overlap >= 0.45 without subsystem tags", () => {
    const result = coalesceTaskIntents([
      {
        title: "Add rate limiting to GraphQL gateway endpoint",
        prompt: "Add token bucket rate limiting to GraphQL gateway endpoint",
        branchName: "oa/graphql-rate-limit"
      },
      {
        title: "Log rate limiting rejections on GraphQL gateway endpoint",
        prompt: "Record structured rate limiting rejections on GraphQL gateway endpoint",
        branchName: "oa/graphql-rate-limit-logs"
      },
      {
        title: "Refine keyboard shortcuts in sidebar",
        prompt: "Add j/k keyboard shortcuts to navigate sidebar threads",
        branchName: "oa/sidebar-shortcuts"
      }
    ])

    expect(result.rawIntentCount).toBe(3)
    expect(result.tasks).toHaveLength(2)
    expect(result.tasks[0]!.coalescedFromCount).toBe(2)
    expect(result.tasks[0]!.prompt).toContain("Merged tasks:\n")
    expect(result.tasks[1]!.title).toContain("keyboard shortcuts")
    expect(result.tasks[1]!.coalescedFromCount).toBeUndefined()
  })

  it("detects local-tool cues (Xcode / iOS simulator, CUDA / RTX, my Mac) and suggests desktop execution", () => {
    const result = coalesceTaskIntents(
      [
        {
          title: "Debug iOS layout glitch in Xcode simulator",
          prompt: "Reproduce and fix the iOS safe-area clipping in Xcode simulator",
          branchName: "oa/ios-safe-area"
        },
        {
          title: "Profile CUDA kernel on RTX workstation",
          prompt: "Benchmark the CUDA attention kernel on my RTX GPU",
          branchName: "oa/cuda-rtx-bench"
        },
        {
          title: "Update server health check endpoint",
          prompt: "Return uptime milliseconds from /api/health",
          branchName: "oa/health-uptime"
        }
      ],
      {
        defaultExecutionTarget: "cloud",
        defaultDesktopHostId: "host_mac_studio"
      }
    )

    expect(result.tasks).toHaveLength(3)
    expect(result.tasks[0]!.executionTarget).toBe("desktop")
    expect(result.tasks[0]!.desktopHostId).toBe("host_mac_studio")
    expect(result.tasks[1]!.executionTarget).toBe("desktop")
    expect(result.tasks[1]!.desktopHostId).toBe("host_mac_studio")
    expect(result.tasks[2]!.executionTarget).toBe("cloud")
    expect(result.tasks[2]!.desktopHostId).toBeUndefined()
  })

  it("defers downstream release-notes and post-PR summary intents cleanly", () => {
    const result = coalesceTaskIntents([
      {
        title: "Add dark mode contrast tokens",
        prompt: "Tighten dark mode border contrast tokens",
        branchName: "oa/dark-tokens"
      },
      {
        title: "Summarize changes after all PRs land",
        prompt: "Summarize changes after all PRs land",
        branchName: "oa/post-pr-summary"
      },
      {
        title: "Update release notes once done",
        prompt: "Update release notes once done",
        branchName: "oa/release-notes"
      }
    ])

    const active = result.tasks.filter((t) => !t.deferred)
    const deferred = result.tasks.filter((t) => Boolean(t.deferred))
    expect(active).toHaveLength(1)
    expect(deferred).toHaveLength(2)
    expect(result.deferredNotes).toHaveLength(2)
  })
})

describe("buildProposedProjectPlan", () => {
  it("builds a schema-valid planBeforeStart plan for multi-task fan-out", () => {
    const plan = buildProposedProjectPlan({
      message: FIVE_RAPID_FIRE_INTENTS.map((i, idx) => `${idx + 1}. ${i.prompt}`).join("\n"),
      parsedIntents: FIVE_RAPID_FIRE_INTENTS,
      projectName: "Checkout V2",
      nowMs: 1_730_000_000_000
    })

    const decoded = Schema.decodeUnknownSync(ProposedProjectPlan)(plan)
    expect(decoded.rawIntentCount).toBe(5)
    expect(decoded.coalescedTaskCount).toBe(3)
    expect(decoded.tasks).toHaveLength(4)
    expect(decoded.clarifyingQuestions).toHaveLength(0)
    expect(decoded.summary).toContain("Coalesced 5 items into 3 active threads")
    expect(decoded.createdAtMs).toBe(1_730_000_000_000)
  })

  it("generates clickable clarifying questions when isScopeFirst is true with <= 1 parsed intent", () => {
    const plan = buildProposedProjectPlan({
      message: "Let's rethink onboarding so new teams reach their first PR faster",
      parsedIntents: [],
      projectName: "Growth",
      isScopeFirst: true,
      nowMs: 1_730_000_000_500
    })

    const decoded = Schema.decodeUnknownSync(ProposedProjectPlan)(plan)
    expect(decoded.tasks).toHaveLength(0)
    expect(decoded.clarifyingQuestions.length).toBeGreaterThanOrEqual(1)
    const firstQuestion = decoded.clarifyingQuestions[0]!
    expect(firstQuestion.options.length).toBeGreaterThanOrEqual(2)
    for (const option of firstQuestion.options) {
      expect(option.label.length).toBeGreaterThan(0)
      expect(option.promptReply.length).toBeGreaterThan(0)
      expect(option.promptReply).toContain("rethink onboarding")
    }
  })
})

describe("formatCoordinatorRollupMessage", () => {
  it("formats all 8 rollup kinds with crisp markdown and deterministic dedup keys", () => {
    const events: ReadonlyArray<{
      readonly event: CoordinatorRollupEvent
      readonly expectedKeyPrefix: string
      readonly expectedMarkdownSubstrings: ReadonlyArray<string>
    }> = [
      {
        event: {
          kind: "pr_opened",
          repoSlug: "OpenAgentsInc/openagents",
          prNumber: 42,
          title: "Fix checkout retry idempotency",
          url: "https://github.com/OpenAgentsInc/openagents/pull/42",
          branchName: "oa/fix-checkout"
        },
        expectedKeyPrefix: "pr_opened:OpenAgentsInc/openagents#42",
        expectedMarkdownSubstrings: [
          "[#42](https://github.com/OpenAgentsInc/openagents/pull/42)",
          "Fix checkout retry idempotency",
          "OpenAgentsInc/openagents",
          "oa/fix-checkout"
        ]
      },
      {
        event: {
          kind: "pr_merged",
          repoSlug: "OpenAgentsInc/openagents",
          prNumber: 42,
          title: "Fix checkout retry idempotency",
          url: "https://github.com/OpenAgentsInc/openagents/pull/42"
        },
        expectedKeyPrefix: "pr_merged:OpenAgentsInc/openagents#42",
        expectedMarkdownSubstrings: ["Merged PR", "#42", "Fix checkout retry idempotency"]
      },
      {
        event: {
          kind: "waiting_on_user",
          conversationId: "cnv_checkout",
          threadTitle: "Checkout retry fix",
          question: "Should failed webhooks fall back to dead-letter queue?"
        },
        expectedKeyPrefix: "waiting_on_user:cnv_checkout:",
        expectedMarkdownSubstrings: [
          "Checkout retry fix",
          "waiting on your input",
          "dead-letter queue"
        ]
      },
      {
        event: {
          kind: "artifact_created",
          itemId: "lib_arch_1",
          title: "Checkout Latency Report",
          folder: "reports",
          threadTitle: "Optimize dashboard query latency"
        },
        expectedKeyPrefix: "artifact_created:lib_arch_1",
        expectedMarkdownSubstrings: [
          "Checkout Latency Report",
          "reports",
          "Optimize dashboard query latency"
        ]
      },
      {
        event: {
          kind: "ci_failed",
          repoSlug: "OpenAgentsInc/openagents",
          prNumber: 42,
          checkName: "vitest / unit",
          title: "Fix checkout retry idempotency"
        },
        expectedKeyPrefix: "ci_failed:OpenAgentsInc/openagents#42:vitest-unit",
        expectedMarkdownSubstrings: ["CI failed", "#42", "vitest / unit"]
      },
      {
        event: {
          kind: "review_requested",
          conversationId: "cnv_cta",
          threadTitle: "Refresh pricing CTA copy",
          repoSlug: "OpenAgentsInc/openagents.com",
          prNumber: 108,
          summary: "Ready for design sign-off"
        },
        expectedKeyPrefix: "review_requested:OpenAgentsInc/openagents.com#108",
        expectedMarkdownSubstrings: [
          "Refresh pricing CTA copy",
          "ready for review",
          "#108",
          "Ready for design sign-off"
        ]
      },
      {
        event: {
          kind: "routine_alert",
          routineId: "rtn_ci_audit",
          routineName: "Morning CI Audit",
          status: "attention",
          summary: "2 PRs have failing typechecks",
          runKey: "2026-11-28T09:00Z"
        },
        expectedKeyPrefix: "routine_alert:rtn_ci_audit:2026-11-28t09-00z",
        expectedMarkdownSubstrings: [
          "Morning CI Audit",
          "attention",
          "2 PRs have failing typechecks"
        ]
      },
      {
        event: {
          kind: "thread_ready",
          conversationId: "cnv_perf",
          threadTitle: "Optimize dashboard query latency",
          branchName: "oa/optimize-dashboard-latency",
          summary: "Cut p95 from 840ms to 190ms"
        },
        expectedKeyPrefix: "thread_ready:cnv_perf",
        expectedMarkdownSubstrings: [
          "Optimize dashboard query latency",
          "oa/optimize-dashboard-latency",
          "190ms"
        ]
      }
    ]

    const seenKeys = new Set<string>()
    for (const item of events) {
      const first = formatCoordinatorRollupMessage(item.event)
      const second = formatCoordinatorRollupMessage(item.event)

      expect(first.key).toBe(second.key)
      expect(first.markdown).toBe(second.markdown)
      expect(first.key.startsWith(item.expectedKeyPrefix)).toBe(true)
      seenKeys.add(first.key)

      for (const substr of item.expectedMarkdownSubstrings) {
        expect(first.markdown).toContain(substr)
      }
    }

    expect(seenKeys.size).toBe(events.length)
  })
})
