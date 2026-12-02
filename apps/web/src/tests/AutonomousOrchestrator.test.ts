import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import {
  AutonomousOrchestrator,
  processMergeQueue,
  spawnIndependentVerifier,
  verifyPostDeployHealth,
  type MergeQueueEscalationNotification,
  type MergeQueuePrItem,
  type SiblingRebaseNotification,
  type SpawnVerifierThreadParams
} from "../server/AutonomousOrchestrator.ts"
import {
  parseGitHubWebhookPayload,
  PrFixIterationTracker,
  processGitHubWebhookEvent,
  resetDefaultPrFixIterationTracker,
  type CoordinatorRollupParams,
  type DispatchThreadTurnParams,
  type GitHubWebhookDeps,
  type TrackedPullRequestMatch,
  type UpdateThreadTriageParams
} from "../server/GitHubWebhookService.ts"
import {
  buildIndependentVerifierPrompt,
  DEFAULT_CONSECUTIVE_BREAKS_PAUSE_THRESHOLD,
  DEFAULT_DAILY_BUDGET_USD,
  DEFAULT_MAX_FIX_ITERATIONS_PER_PR,
  DEFAULT_MAX_REBASE_ATTEMPTS,
  DEFAULT_MAX_THREAD_COST_USD,
  DEFAULT_MAX_THREAD_WALL_CLOCK_MS,
  evaluateFixIterationBudget,
  evaluateThreadAndProjectBudget,
  parseIndependentVerifierVerdict,
  planSerializedMergeQueue,
  type MergeQueueCandidate
} from "@openagentsinc/shared/autonomous-policy.ts"
import type {
  PatchPullRequestRequest,
  ProjectPullRequest
} from "@openagentsinc/shared/teams-projects.ts"

const makeTrackedPr = (
  overrides?: Partial<ProjectPullRequest>
): ProjectPullRequest => ({
  id: "pr_auto_1",
  projectId: "proj_psionic",
  conversationId: "conv_author_1",
  repoSlug: "OpenAgentsInc/openagents",
  prNumber: 14155,
  title: "Symbolic index simplification for TvView",
  url: "https://github.com/OpenAgentsInc/openagents/pull/14155",
  branchName: "oa/psionic-14155",
  status: "open",
  additions: 145,
  deletions: 22,
  ciPassed: 0,
  ciInProgress: 0,
  ciFailed: 0,
  autoFixCi: true,
  autoMerge: false,
  createdAtMs: 1_700_000_000_000,
  updatedAtMs: 1_700_000_000_000,
  ...overrides
})

const createWebhookHarness = (
  initialMatches: ReadonlyArray<TrackedPullRequestMatch>,
  opts?: {
    readonly maxFixIterationsPerPr?: number | undefined
    readonly fixIterationTracker?: PrFixIterationTracker | undefined
    readonly resolveMaxFixIterationsPerPr?: GitHubWebhookDeps["resolveMaxFixIterationsPerPr"]
  }
) => {
  const prsById = new Map<string, TrackedPullRequestMatch>()
  for (const m of initialMatches) {
    prsById.set(m.pr.id, m)
  }

  const turns: Array<DispatchThreadTurnParams> = []
  const rollups: Array<CoordinatorRollupParams> = []
  const threadUpdates: Array<UpdateThreadTriageParams> = []

  const deps: GitHubWebhookDeps = {
    findTrackedPullRequests: (query) =>
      Effect.sync(() => {
        const out: Array<TrackedPullRequestMatch> = []
        for (const match of prsById.values()) {
          if (match.pr.repoSlug.toLowerCase() !== query.repoSlug.toLowerCase()) {
            continue
          }
          if (query.prNumber !== undefined) {
            if (match.pr.prNumber === query.prNumber) out.push(match)
          } else if (query.branchName !== undefined) {
            if (match.pr.branchName === query.branchName) out.push(match)
          }
        }
        return out
      }),
    updatePullRequest: (_accountId, _projectId, prId, patch: PatchPullRequestRequest) =>
      Effect.sync(() => {
        const existing = prsById.get(prId)
        if (!existing) return null
        const updated: ProjectPullRequest = {
          ...existing.pr,
          ...(patch.status !== undefined ? { status: patch.status } : {}),
          ...(patch.title !== undefined ? { title: patch.title } : {}),
          ...(patch.additions !== undefined ? { additions: patch.additions } : {}),
          ...(patch.deletions !== undefined ? { deletions: patch.deletions } : {}),
          ...(patch.ciPassed !== undefined ? { ciPassed: patch.ciPassed } : {}),
          ...(patch.ciInProgress !== undefined
            ? { ciInProgress: patch.ciInProgress }
            : {}),
          ...(patch.ciFailed !== undefined ? { ciFailed: patch.ciFailed } : {}),
          ...(patch.autoFixCi !== undefined ? { autoFixCi: patch.autoFixCi } : {}),
          ...(patch.autoMerge !== undefined ? { autoMerge: patch.autoMerge } : {})
        }
        prsById.set(prId, { ...existing, pr: updated })
        return updated
      }),
    dispatchThreadTurn: (params) =>
      Effect.sync(() => {
        turns.push(params)
      }),
    tryAutoMergePr: () => Effect.succeed({ merged: true }),
    onCoordinatorRollup: (params) =>
      Effect.sync(() => {
        rollups.push(params)
      }),
    updateThreadState: (params) =>
      Effect.sync(() => {
        threadUpdates.push(params)
      }),
    ...(opts?.maxFixIterationsPerPr !== undefined
      ? { maxFixIterationsPerPr: opts.maxFixIterationsPerPr }
      : {}),
    ...(opts?.resolveMaxFixIterationsPerPr !== undefined
      ? { resolveMaxFixIterationsPerPr: opts.resolveMaxFixIterationsPerPr }
      : {}),
    ...(opts?.fixIterationTracker !== undefined
      ? { fixIterationTracker: opts.fixIterationTracker }
      : {})
  }

  return { deps, turns, rollups, threadUpdates, prsById }
}

const makeQueueItem = (
  overrides?: Partial<MergeQueuePrItem>
): MergeQueuePrItem => ({
  prId: "pr_1",
  prNumber: 101,
  repoSlug: "OpenAgentsInc/openagents.com",
  branchName: "oa/task-101",
  status: "approved",
  ciPassed: 2,
  ciFailed: 0,
  ciInProgress: 0,
  autoMerge: true,
  updatedAtMs: 1_700_000_001_000,
  projectId: "proj_core",
  accountId: "acct_1",
  conversationId: "conv_101",
  title: "Task 101",
  url: "https://github.com/OpenAgentsInc/openagents.com/pull/101",
  ...overrides
})

describe("autonomous-policy: defaults & fix-iteration circuit breaker", () => {
  it("exports expected WP-E/F default policy constants", () => {
    expect(DEFAULT_MAX_FIX_ITERATIONS_PER_PR).toBe(3)
    expect(DEFAULT_MAX_THREAD_WALL_CLOCK_MS).toBe(25 * 60_000)
    expect(DEFAULT_MAX_THREAD_COST_USD).toBe(3.0)
    expect(DEFAULT_DAILY_BUDGET_USD).toBe(25.0)
    expect(DEFAULT_MAX_REBASE_ATTEMPTS).toBe(2)
    expect(DEFAULT_CONSECUTIVE_BREAKS_PAUSE_THRESHOLD).toBe(2)
  })

  it("allows 3 fix iterations and trips on the 4th attempt", () => {
    const r1 = evaluateFixIterationBudget({ currentIterations: 0 })
    const r2 = evaluateFixIterationBudget({ currentIterations: 1 })
    const r3 = evaluateFixIterationBudget({ currentIterations: 2 })
    const r4 = evaluateFixIterationBudget({ currentIterations: 3 })

    expect(r1).toEqual({ allowed: true, nextIteration: 1, limit: 3 })
    expect(r2).toEqual({ allowed: true, nextIteration: 2, limit: 3 })
    expect(r3).toEqual({ allowed: true, nextIteration: 3, limit: 3 })
    expect(r4.allowed).toBe(false)
    expect(r4.nextIteration).toBe(3)
    expect(r4.limit).toBe(3)
    expect(r4.reason).toContain("3/3")

    const custom = evaluateFixIterationBudget({
      currentIterations: 1,
      maxFixIterationsPerPr: 1
    })
    expect(custom.allowed).toBe(false)
    expect(custom.limit).toBe(1)
  })

  it.effect(
    "live GitHubWebhookService dispatches 3 check_run fixes, trips breaker on 4th, and resets cleanly on synchronize and passing checks",
    () =>
      Effect.gen(function* () {
        resetDefaultPrFixIterationTracker()
        const tracker = new PrFixIterationTracker()
        const pr = makeTrackedPr()
        const harness = createWebhookHarness([{ pr, ownerAccountId: "acct_1" }], {
          fixIterationTracker: tracker
        })

        const makeFailCheckRun = (idx: number) =>
          parseGitHubWebhookPayload("check_run", {
            action: "completed",
            repository: { full_name: pr.repoSlug },
            check_run: {
              name: `psionic-check-${idx}`,
              head_sha: "sha_a",
              conclusion: "failure",
              output: { summary: `Assertion failed round ${idx}` },
              pull_requests: [{ number: pr.prNumber }],
              check_suite: { head_branch: pr.branchName }
            }
          })

        // Attempts 1, 2, 3 -> dispatched
        for (let i = 1; i <= 3; i++) {
          const res = yield* processGitHubWebhookEvent(harness.deps, makeFailCheckRun(i))
          expect(res.actions.some((a) => a.kind === "turn_dispatched")).toBe(true)
          expect(res.actions.some((a) => a.kind === "circuit_breaker_escalated")).toBe(false)
        }
        expect(harness.turns).toHaveLength(3)
        expect(harness.threadUpdates).toHaveLength(0)
        expect(tracker.getCount(pr.repoSlug, pr.prNumber)).toBe(3)

        // Attempt 4 -> trips circuit breaker, 0 new turns, sets waiting_on_user, emits circuit_breaker_escalated
        const tripped = yield* processGitHubWebhookEvent(harness.deps, makeFailCheckRun(4))
        expect(harness.turns).toHaveLength(3)
        expect(harness.threadUpdates).toHaveLength(1)
        expect(harness.threadUpdates[0]?.triageState).toBe("waiting_on_user")
        expect(harness.threadUpdates[0]?.conversationId).toBe(pr.conversationId)
        expect(harness.threadUpdates[0]?.blockedQuestion).toContain("3/3")

        const escalatedAction = tripped.actions.find(
          (a) => a.kind === "circuit_breaker_escalated"
        )
        expect(escalatedAction).toBeDefined()
        if (escalatedAction?.kind === "circuit_breaker_escalated") {
          expect(escalatedAction.attempts).toBe(3)
          expect(escalatedAction.limit).toBe(3)
          expect(escalatedAction.triageState).toBe("waiting_on_user")
        }

        // Pull request synchronize (new head SHA pushed) resets counter cleanly
        const syncEvent = parseGitHubWebhookPayload("pull_request", {
          action: "synchronize",
          repository: { full_name: pr.repoSlug },
          pull_request: {
            number: pr.prNumber,
            title: pr.title,
            state: "open",
            draft: false,
            merged: false,
            additions: 150,
            deletions: 20,
            head: { ref: pr.branchName }
          }
        })
        yield* processGitHubWebhookEvent(harness.deps, syncEvent)
        expect(tracker.getCount(pr.repoSlug, pr.prNumber)).toBe(0)

        // Subsequent failure after synchronize dispatches fix #1 again
        yield* processGitHubWebhookEvent(harness.deps, makeFailCheckRun(5))
        expect(harness.turns).toHaveLength(4)
        expect(tracker.getCount(pr.repoSlug, pr.prNumber)).toBe(1)

        // Passing check_run that clears ciFailed -> 0 also resets counter cleanly
        const passCheckRun = parseGitHubWebhookPayload("check_run", {
          action: "completed",
          repository: { full_name: pr.repoSlug },
          check_run: {
            name: "psionic-check",
            head_sha: "sha_b",
            conclusion: "success",
            pull_requests: [{ number: pr.prNumber }],
            check_suite: { head_branch: pr.branchName }
          }
        })
        yield* processGitHubWebhookEvent(harness.deps, passCheckRun)
        expect(harness.prsById.get(pr.id)?.pr.ciFailed).toBe(0)
        expect(tracker.getCount(pr.repoSlug, pr.prNumber)).toBe(0)
      })
  )

  it.effect(
    "supports per-project configurable maxFixIterationsPerPr and enforces cap across review-fix turns",
    () =>
      Effect.gen(function* () {
        const tracker = new PrFixIterationTracker()
        const pr = makeTrackedPr({ prNumber: 99 })
        const harness = createWebhookHarness([{ pr, ownerAccountId: "acct_1" }], {
          fixIterationTracker: tracker,
          resolveMaxFixIterationsPerPr: () => Effect.succeed(2)
        })

        const reviewEvent = (round: number) =>
          parseGitHubWebhookPayload("pull_request_review", {
            action: "submitted",
            repository: { full_name: pr.repoSlug },
            pull_request: { number: pr.prNumber, head: { ref: pr.branchName } },
            review: {
              state: "changes_requested",
              body: `Fix review issue ${round}`,
              user: { login: "chris", type: "User" }
            }
          })

        yield* processGitHubWebhookEvent(harness.deps, reviewEvent(1))
        yield* processGitHubWebhookEvent(harness.deps, reviewEvent(2))
        expect(harness.turns).toHaveLength(2)

        const third = yield* processGitHubWebhookEvent(harness.deps, reviewEvent(3))
        expect(harness.turns).toHaveLength(2)
        expect(third.actions.some((a) => a.kind === "circuit_breaker_escalated")).toBe(true)
        expect(harness.threadUpdates[0]?.triageState).toBe("waiting_on_user")
      })
  )
})

describe("autonomous-policy: thread & project budget kill-switches", () => {
  it("allows execution when all metrics are below limits", () => {
    const decision = evaluateThreadAndProjectBudget({
      elapsedMs: 10 * 60_000,
      threadCostUsd: 1.25,
      dailySpendUsd: 8.5,
      consecutiveMainBreaks: 0
    })

    expect(decision).toEqual({
      allowed: true,
      pauseProject: false,
      escalateToUser: false,
      breachedLimits: []
    })
  })

  it("escalates thread without pausing project on wall-clock or per-thread USD cap breach", () => {
    const wallClock = evaluateThreadAndProjectBudget({
      elapsedMs: DEFAULT_MAX_THREAD_WALL_CLOCK_MS,
      threadCostUsd: 0.5,
      dailySpendUsd: 4.0,
      consecutiveMainBreaks: 0
    })
    expect(wallClock.allowed).toBe(false)
    expect(wallClock.pauseProject).toBe(false)
    expect(wallClock.escalateToUser).toBe(true)
    expect(wallClock.breachedLimits).toEqual(["thread_wall_clock"])
    expect(wallClock.reason).toContain("25m")

    const threadUsd = evaluateThreadAndProjectBudget({
      elapsedMs: 60_000,
      threadCostUsd: 3.0,
      dailySpendUsd: 6.0,
      consecutiveMainBreaks: 0
    })
    expect(threadUsd.allowed).toBe(false)
    expect(threadUsd.pauseProject).toBe(false)
    expect(threadUsd.escalateToUser).toBe(true)
    expect(threadUsd.breachedLimits).toEqual(["thread_cost_usd"])
    expect(threadUsd.reason).toContain("$3.00")
  })

  it("pauses project and escalates on daily USD spend cap or 2 consecutive main breaks", () => {
    const dailyCap = evaluateThreadAndProjectBudget({
      elapsedMs: 60_000,
      threadCostUsd: 1.0,
      dailySpendUsd: 25.0,
      consecutiveMainBreaks: 0
    })
    expect(dailyCap.allowed).toBe(false)
    expect(dailyCap.pauseProject).toBe(true)
    expect(dailyCap.escalateToUser).toBe(true)
    expect(dailyCap.breachedLimits).toEqual(["daily_budget_usd"])

    const mainBreaks = evaluateThreadAndProjectBudget({
      elapsedMs: 60_000,
      threadCostUsd: 0.5,
      dailySpendUsd: 2.0,
      consecutiveMainBreaks: 2
    })
    expect(mainBreaks.allowed).toBe(false)
    expect(mainBreaks.pauseProject).toBe(true)
    expect(mainBreaks.escalateToUser).toBe(true)
    expect(mainBreaks.breachedLimits).toEqual(["consecutive_main_breaks"])
    expect(mainBreaks.reason).toContain("2 / 2")
  })
})

describe("independent verifier prompt & handoff orchestration", () => {
  it("builds a clean-context verifier prompt with exact SHA, commands, path globs, and structured verdict format", () => {
    const prompt = buildIndependentVerifierPrompt({
      projectName: "Psionic",
      repoSlug: "OpenAgentsInc/openagents",
      prNumber: 14155,
      branchName: "oa/psionic-14155",
      headSha: "abcdef1234567890",
      prTitle: "Symbolic div/mod simplification",
      verificationCommands: [
        "psionic/check.sh --only tv_view",
        "./coax/bin/coax mutate psionic/lib/tv_view.coax --changed origin/main"
      ],
      allowedPathGlobs: ["psionic/**", "coax/lib/gpu/**"],
      forbiddenPathGlobs: ["apps/**", "src/client/**"]
    })

    expect(prompt).toContain("independent Verifier")
    expect(prompt).toContain("abcdef1234567890")
    expect(prompt).toContain("psionic/check.sh --only tv_view")
    expect(prompt).toContain("coax mutate psionic/lib/tv_view.coax --changed origin/main")
    expect(prompt).toContain("AGENTS.md")
    expect(prompt).toContain("INVARIANTS.md")
    expect(prompt).toContain("`psionic/**`")
    expect(prompt).toContain("`apps/**`")
    expect(prompt).toContain("VERDICT: PASS | FAIL")

    const defaultCorePrompt = buildIndependentVerifierPrompt({
      projectName: "Core Product",
      repoSlug: "OpenAgentsInc/openagents.com",
      prNumber: 88,
      branchName: "feat/merge-queue",
      prTitle: "Add serialized merge queue"
    })
    expect(defaultCorePrompt).toContain("pnpm verify")
    expect(defaultCorePrompt).toContain("origin/feat/merge-queue")
  })

  it("parses structured PASS/FAIL verifier output deterministically", () => {
    const parsed = parseIndependentVerifierVerdict(`
Verified in fresh worktree.
\`\`\`text
VERDICT: FAIL
HEAD_SHA: 1234abcd5678
PATH_SCOPE: PASS
CHECKS: psionic/check.sh PASS; coax mutate FAIL (1 surviving mutant)
FINDINGS:
- psionic/lib/tv_view.coax:84 surviving mutant on boundary check
- Missing edge test for stride 0
\`\`\`
`)
    expect(parsed.verdict).toBe("fail")
    expect(parsed.headSha).toBe("1234abcd5678")
    expect(parsed.pathScope).toBe("pass")
    expect(parsed.findings).toEqual([
      "psionic/lib/tv_view.coax:84 surviving mutant on boundary check",
      "Missing edge test for stride 0"
    ])
  })

  it.effect(
    "spawnIndependentVerifier spawns, deduplicates same headSha, records verdict + commit status, and respects budget pause",
    () =>
      Effect.gen(function* () {
        const spawnedCalls: Array<SpawnVerifierThreadParams> = []
        const statuses: Array<{ readonly state: string; readonly sha: string; readonly context: string }> = []
        const pausedProjects: Array<string> = []

        const orchestrator = AutonomousOrchestrator.make({
          verifier: {
            spawnVerifierThread: (params) =>
              Effect.sync(() => {
                spawnedCalls.push(params)
                return { conversationId: `conv_verifier_${spawnedCalls.length}` }
              }),
            publishCommitStatus: (status) =>
              Effect.sync(() => {
                statuses.push({
                  state: status.state,
                  sha: status.sha,
                  context: status.context
                })
              }),
            pauseProject: ({ projectId }) =>
              Effect.sync(() => {
                pausedProjects.push(projectId)
              })
          },
          now: () => 1_700_000_500_000
        })

        const first = yield* orchestrator.spawnIndependentVerifier({
          accountId: "acct_1",
          projectId: "proj_psionic",
          projectName: "Psionic",
          repoSlug: "OpenAgentsInc/openagents",
          prId: "pr_14155",
          prNumber: 14155,
          prTitle: "Symbolic div/mod simplification",
          branchName: "oa/psionic-14155",
          headSha: "deadbeef1234",
          authorConversationId: "conv_author_1",
          allowedPathGlobs: ["psionic/**"]
        })

        expect(first.status).toBe("spawned")
        expect(first.run?.verifierConversationId).toBe("conv_verifier_1")
        expect(first.run?.status).toBe("running")
        expect(spawnedCalls).toHaveLength(1)
        expect(spawnedCalls[0]?.prompt).toContain("deadbeef1234")
        expect(statuses).toEqual([
          {
            state: "pending",
            sha: "deadbeef1234",
            context: "openagents/independent-verifier"
          }
        ])

        // Duplicate spawn for the exact same running headSha reuses existing run
        const duplicate = yield* orchestrator.spawnIndependentVerifier({
          accountId: "acct_1",
          projectId: "proj_psionic",
          projectName: "Psionic",
          repoSlug: "OpenAgentsInc/openagents",
          prId: "pr_14155",
          prNumber: 14155,
          prTitle: "Symbolic div/mod simplification",
          branchName: "oa/psionic-14155",
          headSha: "deadbeef1234"
        })
        expect(duplicate.status).toBe("already_running")
        expect(duplicate.run?.runId).toBe(first.run?.runId)
        expect(spawnedCalls).toHaveLength(1)

        // Recording PASS verdict updates run status and publishes success commit status
        const finished = yield* orchestrator.recordVerifierResult(
          first.run!.runId,
          "VERDICT: PASS\nHEAD_SHA: deadbeef1234\nPATH_SCOPE: PASS\nCHECKS: all green\nFINDINGS:\n- None"
        )
        expect(finished?.status).toBe("passed")
        expect(statuses[1]).toEqual({
          state: "success",
          sha: "deadbeef1234",
          context: "openagents/independent-verifier"
        })

        // Standalone spawnIndependentVerifier blocks and pauses project when daily budget exceeded
        const blocked = yield* spawnIndependentVerifier(
          {
            spawnVerifierThread: () => Effect.succeed({ conversationId: "should_not_run" }),
            pauseProject: ({ projectId }) =>
              Effect.sync(() => {
                pausedProjects.push(projectId)
              })
          },
          {
            accountId: "acct_1",
            projectId: "proj_psionic",
            projectName: "Psionic",
            repoSlug: "OpenAgentsInc/openagents",
            prId: "pr_14156",
            prNumber: 14156,
            prTitle: "Blocked by budget",
            branchName: "oa/psionic-14156",
            budgetState: { dailySpendUsd: 30.0, dailyBudgetUsd: 25.0 }
          }
        )
        expect(blocked.status).toBe("blocked_by_budget")
        expect(blocked.run).toBeNull()
        expect(blocked.budgetDecision?.pauseProject).toBe(true)
        expect(pausedProjects).toEqual(["proj_psionic"])
      })
  )
})

describe("serialized merge queue planning & orchestration", () => {
  it("selects strictly one FIFO ready PR, skips failing/in-progress CI, and escalates after 2 rebase conflicts", () => {
    const candidates: ReadonlyArray<MergeQueueCandidate> = [
      {
        prId: "pr_later",
        prNumber: 202,
        repoSlug: "OpenAgentsInc/openagents.com",
        branchName: "oa/202",
        status: "approved",
        ciPassed: 3,
        ciFailed: 0,
        ciInProgress: 0,
        autoMerge: true,
        updatedAtMs: 2_000
      },
      {
        prId: "pr_first",
        prNumber: 201,
        repoSlug: "OpenAgentsInc/openagents.com",
        branchName: "oa/201",
        status: "approved",
        ciPassed: 2,
        ciFailed: 0,
        ciInProgress: 0,
        autoMerge: true,
        updatedAtMs: 1_000
      },
      {
        prId: "pr_failing",
        prNumber: 203,
        repoSlug: "OpenAgentsInc/openagents.com",
        branchName: "oa/203",
        status: "approved",
        ciPassed: 1,
        ciFailed: 1,
        ciInProgress: 0,
        autoMerge: true,
        updatedAtMs: 500
      },
      {
        prId: "pr_in_progress",
        prNumber: 204,
        repoSlug: "OpenAgentsInc/openagents.com",
        branchName: "oa/204",
        status: "approved",
        ciPassed: 1,
        ciFailed: 0,
        ciInProgress: 1,
        autoMerge: true,
        updatedAtMs: 600
      },
      {
        prId: "pr_conflict",
        prNumber: 205,
        repoSlug: "OpenAgentsInc/openagents.com",
        branchName: "oa/205",
        status: "approved",
        ciPassed: 2,
        ciFailed: 0,
        ciInProgress: 0,
        autoMerge: true,
        updatedAtMs: 700,
        rebaseAttempts: 2
      }
    ]

    const plan = planSerializedMergeQueue(candidates, null)
    expect(plan.nextToMerge?.prId).toBe("pr_first")
    expect(plan.queued.map((p) => p.prId)).toEqual(["pr_later"])
    expect(plan.escalateToUser.map((e) => e.candidate.prId)).toEqual(["pr_conflict"])
    expect(plan.skipped.map((s) => `${s.candidate.prId}:${s.reason}`)).toEqual([
      "pr_failing:ci_failed",
      "pr_in_progress:ci_in_progress"
    ])

    // While a merge is already active, no second PR is promoted to nextToMerge
    const busyPlan = planSerializedMergeQueue(candidates, "pr_first")
    expect(busyPlan.nextToMerge).toBeNull()
    expect(busyPlan.queued.map((p) => p.prId)).toEqual(["pr_later"])
  })

  it.effect(
    "processMergeQueue rebases & merges strictly one PR, enforces path policy, notifies same-repo siblings, and escalates conflicts",
    () =>
      Effect.gen(function* () {
        const rebased: Array<number> = []
        const merged: Array<number> = []
        const siblingNotifications: Array<SiblingRebaseNotification> = []
        const escalations: Array<MergeQueueEscalationNotification> = []

        const pr1 = makeQueueItem({
          prId: "pr_1",
          prNumber: 301,
          branchName: "oa/301",
          conversationId: "conv_301",
          updatedAtMs: 1_000
        })
        const pr2 = makeQueueItem({
          prId: "pr_2",
          prNumber: 302,
          branchName: "oa/302",
          conversationId: "conv_302",
          updatedAtMs: 2_000
        })
        const prOtherRepo = makeQueueItem({
          prId: "pr_3",
          prNumber: 303,
          repoSlug: "OpenAgentsInc/openagents",
          branchName: "oa/303",
          conversationId: "conv_303",
          updatedAtMs: 3_000
        })
        const prConflicted = makeQueueItem({
          prId: "pr_4",
          prNumber: 304,
          branchName: "oa/304",
          conversationId: "conv_304",
          updatedAtMs: 500,
          rebaseAttempts: 2
        })

        const result = yield* processMergeQueue(
          {
            checkPathPolicy: () => Effect.succeed({ allowed: true, violations: [] }),
            rebasePullRequest: (pr) =>
              Effect.sync(() => {
                rebased.push(pr.prNumber)
                return { ok: true, rebasedSha: `rebased_${pr.prNumber}` }
              }),
            verifyRebasedPullRequest: () => Effect.succeed({ passed: true }),
            mergePullRequest: (pr) =>
              Effect.sync(() => {
                merged.push(pr.prNumber)
                return { merged: true, sha: `merged_${pr.prNumber}` }
              }),
            notifySiblingToRebase: (note) =>
              Effect.sync(() => {
                siblingNotifications.push(note)
              }),
            escalateToUser: (esc) =>
              Effect.sync(() => {
                escalations.push(esc)
              })
          },
          {
            accountId: "acct_1",
            projectId: "proj_core",
            candidates: [pr2, pr1, prOtherRepo, prConflicted]
          }
        )

        expect(result.status).toBe("merged")
        expect(result.mergedPr?.prNumber).toBe(301)
        expect(result.mergeSha).toBe("merged_301")
        expect(rebased).toEqual([301])
        expect(merged).toEqual([301])
        // Only same-repo sibling PR #302 is notified to rebase
        expect(siblingNotifications.map((n) => n.prNumber)).toEqual([302])
        expect(siblingNotifications[0]?.prompt).toContain("PR #301")
        // Conflict PR #304 escalated to waiting_on_user
        expect(escalations.map((e) => e.prNumber)).toEqual([304])
        expect(escalations[0]?.triageState).toBe("waiting_on_user")

        // Path-scope violation blocks rebase and merge
        const blockedByPolicy = yield* processMergeQueue(
          {
            checkPathPolicy: () =>
              Effect.succeed({
                allowed: false,
                violations: ["apps/desktop/Main.swift"]
              }),
            rebasePullRequest: () => Effect.succeed({ ok: true }),
            mergePullRequest: () => Effect.succeed({ merged: true })
          },
          {
            accountId: "acct_1",
            projectId: "proj_psionic",
            candidates: [pr1]
          }
        )
        expect(blockedByPolicy.status).toBe("blocked_by_path_policy")
        expect(blockedByPolicy.mergedPr).toBeNull()
        expect(blockedByPolicy.policyViolations).toEqual(["apps/desktop/Main.swift"])

        // 2nd live rebase conflict escalates immediately
        const conflictEscalated = yield* processMergeQueue(
          {
            rebasePullRequest: () =>
              Effect.succeed({
                ok: false,
                conflict: true,
                error: "CONFLICT (content): Merge conflict in package.json"
              }),
            mergePullRequest: () => Effect.succeed({ merged: true })
          },
          {
            accountId: "acct_1",
            projectId: "proj_core",
            candidates: [makeQueueItem({ prNumber: 305, rebaseAttempts: 1 })]
          }
        )
        expect(conflictEscalated.status).toBe("rebase_conflict_escalated")
        expect(conflictEscalated.nextRebaseAttempts).toBe(2)
        expect(conflictEscalated.escalatedPrs[0]?.triageState).toBe("waiting_on_user")
      })
  )
})

describe("post-deploy smoke gate (verifyPostDeployHealth)", () => {
  it.effect(
    "passes when /api/health, /, and /projects return healthy 200 responses",
    () =>
      Effect.gen(function* () {
        const requestedUrls: Array<string> = []
        const mockFetch: typeof fetch = async (input) => {
          const url = String(input)
          requestedUrls.push(url)
          if (url.endsWith("/api/health")) {
            return new Response(JSON.stringify({ ok: true }), {
              status: 200,
              headers: { "content-type": "application/json" }
            })
          }
          return new Response("<html><body>OpenAgents</body></html>", {
            status: 200,
            headers: { "content-type": "text/html" }
          })
        }

        const report = yield* verifyPostDeployHealth({
          baseUrl: "https://openagents.com/",
          fetchImpl: mockFetch,
          consecutiveFailures: 1
        })

        expect(requestedUrls).toEqual([
          "https://openagents.com/api/health",
          "https://openagents.com/",
          "https://openagents.com/projects"
        ])
        expect(report.healthy).toBe(true)
        expect(report.consecutiveFailures).toBe(0)
        expect(report.shouldPauseProject).toBe(false)
        expect(report.checks).toHaveLength(3)
        expect(report.checks.every((c) => c.ok && c.status === 200)).toBe(true)
        expect(report.summary).toContain("3/3 checks healthy")
      })
  )

  it.effect(
    "triggers shouldPauseProject after 2 consecutive post-merge failures and resets after recovery",
    () =>
      Effect.gen(function* () {
        let shouldFail = true
        const mockFetch: typeof fetch = async (input) => {
          const url = String(input)
          if (shouldFail && url.endsWith("/api/health")) {
            return new Response(JSON.stringify({ ok: false }), {
              status: 503,
              headers: { "content-type": "application/json" }
            })
          }
          if (url.endsWith("/api/health")) {
            return new Response(JSON.stringify({ ok: true }), {
              status: 200,
              headers: { "content-type": "application/json" }
            })
          }
          return new Response("<html>OK</html>", {
            status: 200,
            headers: { "content-type": "text/html" }
          })
        }

        const orchestrator = AutonomousOrchestrator.make({
          fetchImpl: mockFetch
        })

        // 1st consecutive failure -> unhealthy, does not pause yet
        const first = yield* orchestrator.verifyPostDeployHealth({
          baseUrl: "https://openagents.com",
          projectId: "proj_core"
        })
        expect(first.healthy).toBe(false)
        expect(first.consecutiveFailures).toBe(1)
        expect(first.shouldPauseProject).toBe(false)

        // 2nd consecutive failure -> triggers shouldPauseProject: true
        const second = yield* orchestrator.verifyPostDeployHealth({
          baseUrl: "https://openagents.com",
          projectId: "proj_core"
        })
        expect(second.healthy).toBe(false)
        expect(second.consecutiveFailures).toBe(2)
        expect(second.shouldPauseProject).toBe(true)
        expect(second.summary).toContain("pausing project")

        // Recovery resets failure streak to 0
        shouldFail = false
        const recovered = yield* orchestrator.verifyPostDeployHealth({
          baseUrl: "https://openagents.com",
          projectId: "proj_core"
        })
        expect(recovered.healthy).toBe(true)
        expect(recovered.consecutiveFailures).toBe(0)
        expect(recovered.shouldPauseProject).toBe(false)
      })
  )

  it.effect(
    "handles network errors and HTTP 200 { ok: false } health payloads gracefully via AutonomousOrchestrator.layer",
    () => {
      const mockFetch: typeof fetch = async (input) => {
        const url = String(input)
        if (url.endsWith("/api/health")) {
          return new Response(JSON.stringify({ ok: false }), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
        }
        if (url.endsWith("/projects")) {
          throw new Error("ECONNREFUSED")
        }
        return new Response("<html>OK</html>", { status: 200 })
      }

      return Effect.gen(function* () {
        const svc = yield* AutonomousOrchestrator
        const report = yield* svc.verifyPostDeployHealth({
          baseUrl: "https://openagents.com",
          consecutiveFailures: 1
        })

        expect(report.healthy).toBe(false)
        expect(report.consecutiveFailures).toBe(2)
        expect(report.shouldPauseProject).toBe(true)
        expect(report.checks.find((c) => c.path === "/api/health")?.ok).toBe(false)
        expect(report.checks.find((c) => c.path === "/")?.ok).toBe(true)
        expect(report.checks.find((c) => c.path === "/projects")?.error).toContain("ECONNREFUSED")
      }).pipe(Effect.provide(AutonomousOrchestrator.layer({ fetchImpl: mockFetch })))
    }
  )
})
