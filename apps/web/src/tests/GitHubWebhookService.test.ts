import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import {
  computeGitHubWebhookSignature,
  type CoordinatorRollupParams,
  DEFAULT_DELIVERY_DEDUPE_CAPACITY,
  type DispatchThreadTurnParams,
  type FindTrackedPullRequestsQuery,
  type GitHubWebhookDeps,
  MAX_REVIEW_COMMENT_DIFF_HUNK_CHARS,
  parseGitHubWebhookPayload,
  processGitHubWebhookEvent,
  resetDefaultWebhookDeliveryDeduplicator,
  type TrackedPullRequestMatch,
  type TryAutoMergePrParams,
  type TryAutoMergePrResult,
  verifyGitHubWebhookSignature,
  WebhookDeliveryDeduplicator
} from "../server/GitHubWebhookService.ts"
import type {
  PatchPullRequestRequest,
  ProjectPullRequest
} from "@openagentsinc/shared/teams-projects.ts"

const makeTrackedPr = (
  overrides?: Partial<ProjectPullRequest>
): ProjectPullRequest => ({
  id: "pr_1",
  projectId: "proj_1",
  conversationId: "conv_thread_1",
  repoSlug: "OpenAgentsInc/openagents.com",
  prNumber: 42,
  title: "Add GitHub webhooks watcher",
  url: "https://github.com/OpenAgentsInc/openagents.com/pull/42",
  branchName: "feat/github-webhooks",
  status: "open",
  additions: 120,
  deletions: 18,
  ciPassed: 2,
  ciInProgress: 0,
  ciFailed: 0,
  autoFixCi: true,
  autoMerge: false,
  createdAtMs: 1_700_000_000_000,
  updatedAtMs: 1_700_000_000_000,
  ...overrides
})

interface RecordedDepsHarness {
  readonly deps: GitHubWebhookDeps
  readonly queries: Array<FindTrackedPullRequestsQuery>
  readonly patches: Array<{
    readonly accountId: string
    readonly projectId: string
    readonly prId: string
    readonly patch: PatchPullRequestRequest
  }>
  readonly turns: Array<DispatchThreadTurnParams>
  readonly mergeAttempts: Array<TryAutoMergePrParams>
  readonly rollups: Array<CoordinatorRollupParams>
  readonly prsById: Map<string, TrackedPullRequestMatch>
}

const createHarness = (
  initialMatches: ReadonlyArray<TrackedPullRequestMatch>,
  opts?: {
    readonly autoMergeResult?: TryAutoMergePrResult | undefined
    readonly deduplicator?: WebhookDeliveryDeduplicator | undefined
  }
): RecordedDepsHarness => {
  const prsById = new Map<string, TrackedPullRequestMatch>()
  for (const m of initialMatches) {
    prsById.set(m.pr.id, m)
  }

  const queries: Array<FindTrackedPullRequestsQuery> = []
  const patches: RecordedDepsHarness["patches"] = []
  const turns: Array<DispatchThreadTurnParams> = []
  const mergeAttempts: Array<TryAutoMergePrParams> = []
  const rollups: Array<CoordinatorRollupParams> = []

  const deps: GitHubWebhookDeps = {
    findTrackedPullRequests: (query) =>
      Effect.sync(() => {
        queries.push(query)
        const out: Array<TrackedPullRequestMatch> = []
        for (const match of prsById.values()) {
          if (match.pr.repoSlug.toLowerCase() !== query.repoSlug.toLowerCase()) {
            continue
          }
          if (query.prNumber !== undefined) {
            if (match.pr.prNumber === query.prNumber) {
              out.push(match)
            }
          } else if (query.branchName !== undefined) {
            if (match.pr.branchName === query.branchName) {
              out.push(match)
            }
          }
        }
        return out
      }),
    updatePullRequest: (accountId, projectId, prId, patch) =>
      Effect.sync(() => {
        patches.push({ accountId, projectId, prId, patch })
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
    tryAutoMergePr: (params) =>
      Effect.sync(() => {
        mergeAttempts.push(params)
        return opts?.autoMergeResult ?? { merged: true }
      }),
    onCoordinatorRollup: (params) =>
      Effect.sync(() => {
        rollups.push(params)
      }),
    ...(opts?.deduplicator !== undefined ? { deduplicator: opts.deduplicator } : {})
  }

  return {
    deps,
    queries,
    patches,
    turns,
    mergeAttempts,
    rollups,
    prsById
  }
}

describe("verifyGitHubWebhookSignature", () => {
  const secret = "whsec_test_super_secret_123"
  const rawBody = JSON.stringify({ zen: "Keep it logically awesome." })

  it("verifies valid HMAC-SHA256 signatures for string and Uint8Array bodies", () => {
    const sig = computeGitHubWebhookSignature(rawBody, secret)
    expect(sig).toMatch(/^sha256=[0-9a-f]{64}$/)

    expect(
      verifyGitHubWebhookSignature({
        rawBody,
        signature256Header: sig,
        secret
      })
    ).toBe(true)

    const bytes = new TextEncoder().encode(rawBody)
    expect(
      verifyGitHubWebhookSignature({
        rawBody: bytes,
        signature256Header: sig,
        secret
      })
    ).toBe(true)

    // Uppercase hex is also accepted as valid 64-hex digest
    expect(
      verifyGitHubWebhookSignature({
        rawBody,
        signature256Header: `sha256=${sig.slice(7).toUpperCase()}`,
        secret
      })
    ).toBe(true)
  })

  it("rejects tampered payloads, wrong secrets, invalid prefixes/hex, and empty secrets", () => {
    const validSig = computeGitHubWebhookSignature(rawBody, secret)

    // Tampered payload
    expect(
      verifyGitHubWebhookSignature({
        rawBody: `${rawBody} `,
        signature256Header: validSig,
        secret
      })
    ).toBe(false)

    // Wrong secret
    expect(
      verifyGitHubWebhookSignature({
        rawBody,
        signature256Header: validSig,
        secret: "wrong_secret"
      })
    ).toBe(false)

    // Missing sha256= prefix
    expect(
      verifyGitHubWebhookSignature({
        rawBody,
        signature256Header: validSig.slice("sha256=".length),
        secret
      })
    ).toBe(false)

    // Wrong prefix (sha1=)
    expect(
      verifyGitHubWebhookSignature({
        rawBody,
        signature256Header: `sha1=${validSig.slice("sha256=".length)}`,
        secret
      })
    ).toBe(false)

    // Invalid hex
    expect(
      verifyGitHubWebhookSignature({
        rawBody,
        signature256Header: `sha256=${"z".repeat(64)}`,
        secret
      })
    ).toBe(false)

    // Length mismatch
    expect(
      verifyGitHubWebhookSignature({
        rawBody,
        signature256Header: "sha256=deadbeef",
        secret
      })
    ).toBe(false)

    // Missing header
    expect(
      verifyGitHubWebhookSignature({
        rawBody,
        signature256Header: undefined,
        secret
      })
    ).toBe(false)

    // Empty secret
    expect(
      verifyGitHubWebhookSignature({
        rawBody,
        signature256Header: validSig,
        secret: ""
      })
    ).toBe(false)

    expect(
      verifyGitHubWebhookSignature({
        rawBody,
        signature256Header: validSig,
        secret: "   "
      })
    ).toBe(false)
  })
})

describe("parseGitHubWebhookPayload", () => {
  it("parses ping events", () => {
    const parsed = parseGitHubWebhookPayload("ping", {
      zen: "Non-blocking is better than blocking."
    })
    expect(parsed).toEqual({
      kind: "ping",
      zen: "Non-blocking is better than blocking."
    })
  })

  it("parses check_suite completed events and ignores non-completed actions", () => {
    const parsed = parseGitHubWebhookPayload("check_suite", {
      action: "completed",
      repository: { full_name: "OpenAgentsInc/openagents.com" },
      check_suite: {
        head_branch: "feat/github-webhooks",
        head_sha: "abc1234",
        conclusion: "failure",
        url: "https://api.github.com/repos/OpenAgentsInc/openagents.com/check-suites/99",
        pull_requests: [{ number: 42 }, { number: 42 }, { number: 43 }]
      }
    })

    expect(parsed).toEqual({
      kind: "check_suite_completed",
      repoSlug: "OpenAgentsInc/openagents.com",
      branchName: "feat/github-webhooks",
      headSha: "abc1234",
      prNumbers: [42, 43],
      conclusion: "failure",
      suiteUrl: "https://api.github.com/repos/OpenAgentsInc/openagents.com/check-suites/99"
    })

    const requested = parseGitHubWebhookPayload("check_suite", {
      action: "requested",
      repository: { full_name: "OpenAgentsInc/openagents.com" },
      check_suite: { head_branch: "main", head_sha: "abc" }
    })
    expect(requested.kind).toBe("ignored")
  })

  it("parses check_run completed events with output summary and fallback PR numbers", () => {
    const parsed = parseGitHubWebhookPayload("check_run", {
      action: "completed",
      repository: { full_name: "OpenAgentsInc/openagents.com" },
      check_run: {
        name: "typecheck / pnpm check",
        head_sha: "deadbeef",
        conclusion: "failure",
        html_url: "https://github.com/OpenAgentsInc/openagents.com/runs/555",
        output: {
          title: "TypeScript error",
          summary: "TS2322 in src/server/apiRoutes.ts:44"
        },
        pull_requests: [],
        check_suite: {
          head_branch: "feat/github-webhooks",
          head_sha: "deadbeef",
          pull_requests: [{ number: 42 }]
        }
      }
    })

    expect(parsed).toEqual({
      kind: "check_run_completed",
      repoSlug: "OpenAgentsInc/openagents.com",
      branchName: "feat/github-webhooks",
      headSha: "deadbeef",
      prNumbers: [42],
      checkName: "typecheck / pnpm check",
      conclusion: "failure",
      htmlUrl: "https://github.com/OpenAgentsInc/openagents.com/runs/555",
      summary: "TS2322 in src/server/apiRoutes.ts:44"
    })
  })

  it("parses pull_request_review events and detects bot authors", () => {
    const humanReview = parseGitHubWebhookPayload("pull_request_review", {
      action: "submitted",
      repository: { full_name: "OpenAgentsInc/openagents.com" },
      pull_request: {
        number: 42,
        head: { ref: "feat/github-webhooks" },
        html_url: "https://github.com/OpenAgentsInc/openagents.com/pull/42"
      },
      review: {
        state: "CHANGES_REQUESTED",
        body: "Please handle empty delivery IDs cleanly.",
        html_url: "https://github.com/OpenAgentsInc/openagents.com/pull/42#pullrequestreview-10",
        user: { login: "alice", type: "User" }
      }
    })

    expect(humanReview).toEqual({
      kind: "pull_request_review",
      repoSlug: "OpenAgentsInc/openagents.com",
      prNumber: 42,
      branchName: "feat/github-webhooks",
      state: "changes_requested",
      reviewerLogin: "alice",
      body: "Please handle empty delivery IDs cleanly.",
      htmlUrl: "https://github.com/OpenAgentsInc/openagents.com/pull/42#pullrequestreview-10",
      isBot: false
    })

    const botBySuffix = parseGitHubWebhookPayload("pull_request_review", {
      action: "submitted",
      repository: { full_name: "OpenAgentsInc/openagents.com" },
      pull_request: { number: 42, head: { ref: "feat/github-webhooks" } },
      review: {
        state: "changes_requested",
        body: "Automated lint warning",
        user: { login: "coderabbitai[bot]", type: "User" }
      }
    })
    expect(botBySuffix.kind === "pull_request_review" && botBySuffix.isBot).toBe(true)

    const botByType = parseGitHubWebhookPayload("pull_request_review", {
      action: "submitted",
      repository: { full_name: "OpenAgentsInc/openagents.com" },
      pull_request: { number: 42, head: { ref: "feat/github-webhooks" } },
      review: {
        state: "commented",
        body: "CI summary",
        user: { login: "openagents-bot", type: "Bot" }
      }
    })
    expect(botByType.kind === "pull_request_review" && botByType.isBot).toBe(true)
  })

  it("parses pull_request_review_comment events including path, line, diffHunk, and bot flag", () => {
    const parsed = parseGitHubWebhookPayload("pull_request_review_comment", {
      action: "created",
      repository: { full_name: "OpenAgentsInc/openagents.com" },
      pull_request: {
        number: 42,
        head: { ref: "feat/github-webhooks" }
      },
      comment: {
        body: "Use timingSafeEqual here instead of string ===.",
        path: "src/server/GitHubWebhookService.ts",
        line: 88,
        diff_hunk: "@@ -80,6 +80,10 @@\n+  return a === b",
        html_url: "https://github.com/OpenAgentsInc/openagents.com/pull/42#discussion_r1",
        user: { login: "bob", type: "User" }
      }
    })

    expect(parsed).toEqual({
      kind: "pull_request_review_comment",
      repoSlug: "OpenAgentsInc/openagents.com",
      prNumber: 42,
      branchName: "feat/github-webhooks",
      reviewerLogin: "bob",
      body: "Use timingSafeEqual here instead of string ===.",
      path: "src/server/GitHubWebhookService.ts",
      line: 88,
      diffHunk: "@@ -80,6 +80,10 @@\n+  return a === b",
      htmlUrl: "https://github.com/OpenAgentsInc/openagents.com/pull/42#discussion_r1",
      isBot: false
    })

    const edited = parseGitHubWebhookPayload("pull_request_review_comment", {
      action: "edited",
      repository: { full_name: "OpenAgentsInc/openagents.com" },
      pull_request: { number: 42, head: { ref: "feat/github-webhooks" } },
      comment: { body: "edited", user: { login: "bob", type: "User" } }
    })
    expect(edited.kind).toBe("ignored")
  })

  it("parses pull_request lifecycle events across open, draft, closed, and merged states", () => {
    const merged = parseGitHubWebhookPayload("pull_request", {
      action: "closed",
      repository: { full_name: "OpenAgentsInc/openagents.com" },
      pull_request: {
        number: 42,
        title: "Add real-time GitHub webhooks",
        html_url: "https://github.com/OpenAgentsInc/openagents.com/pull/42",
        state: "closed",
        merged: true,
        draft: false,
        additions: 340,
        deletions: 12,
        head: { ref: "feat/github-webhooks" }
      }
    })

    expect(merged).toEqual({
      kind: "pull_request_lifecycle",
      repoSlug: "OpenAgentsInc/openagents.com",
      prNumber: 42,
      branchName: "feat/github-webhooks",
      action: "closed",
      title: "Add real-time GitHub webhooks",
      url: "https://github.com/OpenAgentsInc/openagents.com/pull/42",
      status: "merged",
      additions: 340,
      deletions: 12,
      merged: true,
      draft: false
    })

    const draft = parseGitHubWebhookPayload("pull_request", {
      action: "converted_to_draft",
      repository: { full_name: "OpenAgentsInc/openagents.com" },
      pull_request: {
        number: 42,
        title: "WIP",
        state: "open",
        merged: false,
        draft: true,
        head: { ref: "feat/github-webhooks" }
      }
    })
    expect(draft.kind === "pull_request_lifecycle" && draft.status).toBe("draft")

    const labeled = parseGitHubWebhookPayload("pull_request", {
      action: "labeled",
      repository: { full_name: "OpenAgentsInc/openagents.com" },
      pull_request: { number: 42, head: { ref: "feat/github-webhooks" } }
    })
    expect(labeled.kind).toBe("ignored")
  })

  it("safely ignores malformed, partial, or unsupported webhook payloads", () => {
    expect(parseGitHubWebhookPayload("", {}).kind).toBe("ignored")
    expect(parseGitHubWebhookPayload("check_run", null).kind).toBe("ignored")
    expect(parseGitHubWebhookPayload("check_run", "not-an-object").kind).toBe("ignored")
    expect(parseGitHubWebhookPayload("check_run", { action: "completed" }).kind).toBe("ignored")
    expect(
      parseGitHubWebhookPayload("issues", {
        action: "opened",
        repository: { full_name: "OpenAgentsInc/openagents.com" }
      }).kind
    ).toBe("ignored")
  })

  it("parses commit status webhook events including branches, description, targetUrl, and ignores unknown states", () => {
    const parsed = parseGitHubWebhookPayload("status", {
      sha: "deadbeef1234",
      state: "failure",
      context: "openagents/psionic-check",
      description: "psionic/check.sh failed on unit fuse",
      target_url: "https://openagents.com/projects/prj_1/runs/99",
      branches: [
        { name: "oa/psionic-14155" },
        { name: "oa/psionic-14155" },
        { name: "feat/github-webhooks" }
      ],
      repository: { full_name: "OpenAgentsInc/openagents" }
    })

    expect(parsed).toEqual({
      kind: "commit_status",
      repoSlug: "OpenAgentsInc/openagents",
      sha: "deadbeef1234",
      state: "failure",
      context: "openagents/psionic-check",
      description: "psionic/check.sh failed on unit fuse",
      targetUrl: "https://openagents.com/projects/prj_1/runs/99",
      branches: ["oa/psionic-14155", "feat/github-webhooks"]
    })

    const unknownState = parseGitHubWebhookPayload("status", {
      sha: "abc123",
      state: "weird_state",
      context: "ci",
      repository: { full_name: "OpenAgentsInc/openagents" }
    })
    expect(unknownState.kind).toBe("ignored")
  })
})

describe("processGitHubWebhookEvent", () => {
  it.effect(
    "check_run failure triggers autoFixCi turn + ci_failed rollup when autoFixCi is true",
    () =>
      Effect.gen(function* () {
        const pr = makeTrackedPr({ autoFixCi: true, ciFailed: 0, ciInProgress: 1 })
        const harness = createHarness([{ pr, ownerAccountId: "acct_1" }])

        const event = parseGitHubWebhookPayload("check_run", {
          action: "completed",
          repository: { full_name: pr.repoSlug },
          check_run: {
            name: "vitest / unit",
            head_sha: "abc999",
            conclusion: "failure",
            html_url: "https://github.com/OpenAgentsInc/openagents.com/runs/101",
            output: {
              summary: "Expected 200 to equal 201 in GitHubWebhookService.test.ts"
            },
            pull_requests: [{ number: 42 }],
            check_suite: { head_branch: pr.branchName }
          }
        })

        const result = yield* processGitHubWebhookEvent(harness.deps, event)

        expect(result.duplicate).toBe(false)
        expect(result.matchedPrCount).toBe(1)
        expect(harness.patches).toHaveLength(1)
        expect(harness.patches[0]?.patch).toEqual({ ciFailed: 1, ciInProgress: 0 })

        expect(harness.turns).toHaveLength(1)
        expect(harness.turns[0]?.conversationId).toBe(pr.conversationId)
        expect(harness.turns[0]?.prompt).toContain("vitest / unit")
        expect(harness.turns[0]?.prompt).toContain("failure")
        expect(harness.turns[0]?.prompt).toContain(
          "https://github.com/OpenAgentsInc/openagents.com/runs/101"
        )
        expect(harness.turns[0]?.prompt).toContain(
          "Expected 200 to equal 201 in GitHubWebhookService.test.ts"
        )

        expect(harness.rollups).toHaveLength(1)
        expect(harness.rollups[0]?.kind).toBe("ci_failed")
        expect(harness.rollups[0]?.prNumber).toBe(42)
      })
  )

  it.effect(
    "check_run failure updates ciFailed but skips turn + rollup when autoFixCi is false",
    () =>
      Effect.gen(function* () {
        const pr = makeTrackedPr({ autoFixCi: false, ciFailed: 0 })
        const harness = createHarness([{ pr, ownerAccountId: "acct_1" }])

        const event = parseGitHubWebhookPayload("check_run", {
          action: "completed",
          repository: { full_name: pr.repoSlug },
          check_run: {
            name: "build",
            head_sha: "abc999",
            conclusion: "timed_out",
            pull_requests: [{ number: 42 }],
            check_suite: { head_branch: pr.branchName }
          }
        })

        yield* processGitHubWebhookEvent(harness.deps, event)

        expect(harness.patches).toHaveLength(1)
        expect(harness.patches[0]?.patch).toEqual({ ciFailed: 1 })
        expect(harness.turns).toHaveLength(0)
        expect(harness.rollups).toHaveLength(0)
      })
  )

  it.effect(
    "check_suite failure matches tracked PR via branchName when pull_requests array is empty",
    () =>
      Effect.gen(function* () {
        const pr = makeTrackedPr({ autoFixCi: true, ciFailed: 0 })
        const harness = createHarness([{ pr, ownerAccountId: "acct_1" }])

        const event = parseGitHubWebhookPayload("check_suite", {
          action: "completed",
          repository: { full_name: pr.repoSlug },
          check_suite: {
            head_branch: pr.branchName,
            head_sha: "def456",
            conclusion: "action_required",
            html_url: "https://github.com/OpenAgentsInc/openagents.com/actions/runs/77",
            pull_requests: []
          }
        })

        const result = yield* processGitHubWebhookEvent(harness.deps, event)
        expect(result.matchedPrCount).toBe(1)
        expect(harness.turns).toHaveLength(1)
        expect(harness.turns[0]?.prompt).toContain("action_required")
        expect(harness.rollups).toHaveLength(1)
        expect(harness.rollups[0]?.kind).toBe("ci_failed")
      })
  )

  it.effect(
    "check_suite success triggers tryAutoMergePr when approved, autoMerge enabled, and ciFailed === 0",
    () =>
      Effect.gen(function* () {
        const pr = makeTrackedPr({
          status: "approved",
          autoMerge: true,
          ciPassed: 1,
          ciFailed: 0,
          ciInProgress: 1
        })
        const harness = createHarness([{ pr, ownerAccountId: "acct_1" }], {
          autoMergeResult: { merged: true }
        })

        const event = parseGitHubWebhookPayload("check_suite", {
          action: "completed",
          repository: { full_name: pr.repoSlug },
          check_suite: {
            head_branch: pr.branchName,
            head_sha: "abc123",
            conclusion: "success",
            pull_requests: [{ number: 42 }]
          }
        })

        yield* processGitHubWebhookEvent(harness.deps, event)

        expect(harness.mergeAttempts).toHaveLength(1)
        expect(harness.prsById.get(pr.id)?.pr.status).toBe("merged")
        expect(harness.rollups).toHaveLength(1)
        expect(harness.rollups[0]?.kind).toBe("pr_merged")
      })
  )

  it.effect(
    "pull_request_review approved triggers autoMerge when autoMerge=true & ciFailed===0 and skips when ciFailed>0",
    () =>
      Effect.gen(function* () {
        // Case 1: clean CI -> auto-merge executes, status transitions to merged, rollup emitted
        const greenPr = makeTrackedPr({
          id: "pr_green",
          prNumber: 42,
          status: "open",
          autoMerge: true,
          ciFailed: 0,
          ciInProgress: 0
        })
        const greenHarness = createHarness([{ pr: greenPr, ownerAccountId: "acct_1" }], {
          autoMergeResult: { merged: true }
        })

        const approveGreen = parseGitHubWebhookPayload("pull_request_review", {
          action: "submitted",
          repository: { full_name: greenPr.repoSlug },
          pull_request: { number: 42, head: { ref: greenPr.branchName } },
          review: {
            state: "approved",
            body: "LGTM!",
            user: { login: "reviewer1", type: "User" }
          }
        })

        yield* processGitHubWebhookEvent(greenHarness.deps, approveGreen)

        expect(greenHarness.mergeAttempts).toHaveLength(1)
        expect(greenHarness.patches.map((p) => p.patch)).toEqual([
          { status: "approved" },
          { status: "merged" }
        ])
        expect(greenHarness.rollups).toHaveLength(1)
        expect(greenHarness.rollups[0]?.kind).toBe("pr_merged")

        // Case 2: failing CI -> patches status to approved, skips auto-merge
        const redPr = makeTrackedPr({
          id: "pr_red",
          prNumber: 43,
          status: "open",
          autoMerge: true,
          ciFailed: 2,
          ciInProgress: 0
        })
        const redHarness = createHarness([{ pr: redPr, ownerAccountId: "acct_1" }], {
          autoMergeResult: { merged: true }
        })

        const approveRed = parseGitHubWebhookPayload("pull_request_review", {
          action: "submitted",
          repository: { full_name: redPr.repoSlug },
          pull_request: { number: 43, head: { ref: redPr.branchName } },
          review: {
            state: "approved",
            body: "Looks good once CI is green.",
            user: { login: "reviewer1", type: "User" }
          }
        })

        yield* processGitHubWebhookEvent(redHarness.deps, approveRed)

        expect(redHarness.patches.map((p) => p.patch)).toEqual([{ status: "approved" }])
        expect(redHarness.mergeAttempts).toHaveLength(0)
        expect(redHarness.rollups).toHaveLength(0)
      })
  )

  it.effect(
    "pull_request_review changes_requested dispatches targeted feedback prompt + review_requested rollup, and ignores bots",
    () =>
      Effect.gen(function* () {
        const pr = makeTrackedPr({ status: "approved", autoFixCi: true })
        const harness = createHarness([{ pr, ownerAccountId: "acct_1" }])

        const botEvent = parseGitHubWebhookPayload("pull_request_review", {
          action: "submitted",
          repository: { full_name: pr.repoSlug },
          pull_request: { number: 42, head: { ref: pr.branchName } },
          review: {
            state: "changes_requested",
            body: "Bot nitpick",
            user: { login: "lint-helper[bot]", type: "Bot" }
          }
        })
        yield* processGitHubWebhookEvent(harness.deps, botEvent)
        expect(harness.turns).toHaveLength(0)
        expect(harness.rollups).toHaveLength(0)
        expect(harness.patches).toHaveLength(0)

        const humanEvent = parseGitHubWebhookPayload("pull_request_review", {
          action: "submitted",
          repository: { full_name: pr.repoSlug },
          pull_request: { number: 42, head: { ref: pr.branchName } },
          review: {
            state: "changes_requested",
            body: "Please add bounded eviction to the delivery deduplicator.",
            html_url:
              "https://github.com/OpenAgentsInc/openagents.com/pull/42#pullrequestreview-9",
            user: { login: "maintainer", type: "User" }
          }
        })
        yield* processGitHubWebhookEvent(harness.deps, humanEvent)

        // Demotes approved PR back to open so it will not prematurely auto-merge
        expect(harness.patches).toHaveLength(1)
        expect(harness.patches[0]?.patch).toEqual({ status: "open" })

        expect(harness.turns).toHaveLength(1)
        expect(harness.turns[0]?.prompt).toContain("@maintainer")
        expect(harness.turns[0]?.prompt).toContain(
          "Please add bounded eviction to the delivery deduplicator."
        )
        expect(harness.rollups).toHaveLength(1)
        expect(harness.rollups[0]?.kind).toBe("review_requested")
      })
  )

  it.effect(
    "pull_request_review_comment dispatches exact file, line, diffHunk trimmed to 600 chars, and body — and ignores bot comments",
    () =>
      Effect.gen(function* () {
        const pr = makeTrackedPr({ status: "open", autoFixCi: true })
        const harness = createHarness([{ pr, ownerAccountId: "acct_1" }])

        // Bot comment is ignored
        const botComment = parseGitHubWebhookPayload("pull_request_review_comment", {
          action: "created",
          repository: { full_name: pr.repoSlug },
          pull_request: { number: 42, head: { ref: pr.branchName } },
          comment: {
            body: "Suggested style nit",
            path: "src/server/GitHubWebhookService.ts",
            line: 10,
            diff_hunk: "@@ -1,3 +1,3 @@",
            user: { login: "github-actions[bot]", type: "Bot" }
          }
        })
        yield* processGitHubWebhookEvent(harness.deps, botComment)
        expect(harness.turns).toHaveLength(0)

        // Human comment with oversized diff_hunk (> 600 chars)
        const hugeDiffHunk = `@@ -10,5 +10,9 @@\n+${"x".repeat(900)}`
        const humanComment = parseGitHubWebhookPayload("pull_request_review_comment", {
          action: "created",
          repository: { full_name: pr.repoSlug },
          pull_request: { number: 42, head: { ref: pr.branchName } },
          comment: {
            body: "Guard against undefined header before calling Buffer.from.",
            path: "src/server/GitHubWebhookService.ts",
            line: 215,
            diff_hunk: hugeDiffHunk,
            html_url:
              "https://github.com/OpenAgentsInc/openagents.com/pull/42#discussion_r99",
            user: { login: "carol", type: "User" }
          }
        })
        yield* processGitHubWebhookEvent(harness.deps, humanComment)

        expect(harness.turns).toHaveLength(1)
        const prompt = harness.turns[0]!.prompt
        expect(prompt).toContain("src/server/GitHubWebhookService.ts")
        expect(prompt).toContain("line 215")
        expect(prompt).toContain("Guard against undefined header before calling Buffer.from.")

        const diffBlockMatch = /```diff\n([\s\S]*?)\n```/.exec(prompt)
        expect(diffBlockMatch).not.toBeNull()
        expect(diffBlockMatch![1]!.length).toBeLessThanOrEqual(
          MAX_REVIEW_COMMENT_DIFF_HUNK_CHARS
        )
        expect(diffBlockMatch![1]!.endsWith("…")).toBe(true)
      })
  )

  it.effect(
    "pull_request closed+merged transitions status to merged and emits pr_merged rollup",
    () =>
      Effect.gen(function* () {
        const pr = makeTrackedPr({ status: "approved" })
        const harness = createHarness([{ pr, ownerAccountId: "acct_1" }])

        const mergedEvent = parseGitHubWebhookPayload("pull_request", {
          action: "closed",
          repository: { full_name: pr.repoSlug },
          pull_request: {
            number: 42,
            title: "Ship real-time GitHub webhooks",
            html_url: pr.url,
            state: "closed",
            merged: true,
            draft: false,
            additions: 410,
            deletions: 25,
            head: { ref: pr.branchName }
          }
        })

        yield* processGitHubWebhookEvent(harness.deps, mergedEvent)

        expect(harness.patches).toHaveLength(1)
        expect(harness.patches[0]?.patch).toEqual({
          status: "merged",
          title: "Ship real-time GitHub webhooks",
          additions: 410,
          deletions: 25
        })
        expect(harness.rollups).toHaveLength(1)
        expect(harness.rollups[0]?.kind).toBe("pr_merged")

        // A subsequent closed+merged delivery on an already-merged PR does not double-emit pr_merged
        yield* processGitHubWebhookEvent(harness.deps, mergedEvent)
        expect(harness.rollups).toHaveLength(1)
      })
  )

  it.effect(
    "deduplicates repeated X-GitHub-Delivery IDs cleanly and enforces bounded LRU eviction",
    () =>
      Effect.gen(function* () {
        resetDefaultWebhookDeliveryDeduplicator()
        const pr = makeTrackedPr({ autoFixCi: true })
        const harness = createHarness([{ pr, ownerAccountId: "acct_1" }])

        const event = parseGitHubWebhookPayload("check_run", {
          action: "completed",
          repository: { full_name: pr.repoSlug },
          check_run: {
            name: "ci",
            head_sha: "aaa111",
            conclusion: "failure",
            pull_requests: [{ number: 42 }],
            check_suite: { head_branch: pr.branchName }
          }
        })

        const first = yield* processGitHubWebhookEvent(harness.deps, event, {
          deliveryId: "delivery-uuid-1"
        })
        const second = yield* processGitHubWebhookEvent(harness.deps, event, {
          deliveryId: "delivery-uuid-1"
        })

        expect(first.duplicate).toBe(false)
        expect(second.duplicate).toBe(true)
        expect(second.actions).toEqual([
          { kind: "duplicate_delivery", deliveryId: "delivery-uuid-1" }
        ])
        expect(harness.patches).toHaveLength(1)
        expect(harness.turns).toHaveLength(1)
        expect(harness.rollups).toHaveLength(1)

        // Verify bounded LRU behavior
        const lru = new WebhookDeliveryDeduplicator(3)
        expect(lru.recordIfNew("d1")).toBe(true)
        expect(lru.recordIfNew("d2")).toBe(true)
        expect(lru.recordIfNew("d3")).toBe(true)
        // Touch d1 so d2 becomes least-recently-used
        expect(lru.recordIfNew("d1")).toBe(false)
        // Adding d4 evicts d2 while keeping d1, d3, d4
        expect(lru.recordIfNew("d4")).toBe(true)
        expect(lru.size).toBe(3)
        expect(lru.has("d2")).toBe(false)
        expect(lru.has("d1")).toBe(true)
        expect(lru.has("d3")).toBe(true)
        expect(lru.has("d4")).toBe(true)
        expect(DEFAULT_DELIVERY_DEDUPE_CAPACITY).toBe(512)
      })
  )

  it.effect(
    "clears ciFailed after check recovery or PR synchronize so autoMerge fires once checks go green and PR is approved",
    () =>
      Effect.gen(function* () {
        const pr = makeTrackedPr({
          status: "open",
          autoFixCi: true,
          autoMerge: true,
          ciPassed: 0,
          ciFailed: 0,
          ciInProgress: 0
        })
        const harness = createHarness([{ pr, ownerAccountId: "acct_1" }], {
          autoMergeResult: { merged: true }
        })

        // 1. Failing check_run increments ciFailed and dispatches autoFixCi
        yield* processGitHubWebhookEvent(
          harness.deps,
          parseGitHubWebhookPayload("check_run", {
            action: "completed",
            repository: { full_name: pr.repoSlug },
            check_run: {
              name: "vitest",
              head_sha: "sha_fail",
              conclusion: "failure",
              pull_requests: [{ number: 42 }],
              check_suite: { head_branch: pr.branchName }
            }
          })
        )
        expect(harness.prsById.get(pr.id)?.pr.ciFailed).toBe(1)

        // 2. Subsequent passing check_run clears ciFailed back to 0
        yield* processGitHubWebhookEvent(
          harness.deps,
          parseGitHubWebhookPayload("check_run", {
            action: "completed",
            repository: { full_name: pr.repoSlug },
            check_run: {
              name: "vitest",
              head_sha: "sha_fix",
              conclusion: "success",
              pull_requests: [{ number: 42 }],
              check_suite: { head_branch: pr.branchName }
            }
          })
        )
        expect(harness.prsById.get(pr.id)?.pr.ciFailed).toBe(0)

        // 3. Approval now auto-merges cleanly
        yield* processGitHubWebhookEvent(
          harness.deps,
          parseGitHubWebhookPayload("pull_request_review", {
            action: "submitted",
            repository: { full_name: pr.repoSlug },
            pull_request: { number: 42, head: { ref: pr.branchName } },
            review: { state: "approved", body: "Ship it", user: { login: "alice", type: "User" } }
          })
        )
        expect(harness.mergeAttempts).toHaveLength(1)
        expect(harness.prsById.get(pr.id)?.pr.status).toBe("merged")

        // 4. Separate PR: pull_request synchronize resets stale CI counts from prior commit
        const syncPr = makeTrackedPr({
          id: "pr_sync",
          prNumber: 43,
          ciPassed: 2,
          ciFailed: 3,
          ciInProgress: 1
        })
        const syncHarness = createHarness([{ pr: syncPr, ownerAccountId: "acct_1" }])
        yield* processGitHubWebhookEvent(
          syncHarness.deps,
          parseGitHubWebhookPayload("pull_request", {
            action: "synchronize",
            repository: { full_name: syncPr.repoSlug },
            pull_request: {
              number: 43,
              title: syncPr.title,
              state: "open",
              draft: false,
              merged: false,
              additions: 130,
              deletions: 20,
              head: { ref: syncPr.branchName }
            }
          })
        )
        const afterSync = syncHarness.prsById.get(syncPr.id)?.pr
        expect(afterSync?.ciFailed).toBe(0)
        expect(afterSync?.ciPassed).toBe(0)
        expect(afterSync?.ciInProgress).toBe(0)
      })
  )

  it.effect(
    "commit status pending updates ciInProgress without dispatching turns or rollups",
    () =>
      Effect.gen(function* () {
        const pr = makeTrackedPr({
          status: "approved",
          autoFixCi: true,
          autoMerge: true,
          ciPassed: 1,
          ciInProgress: 0,
          ciFailed: 0
        })
        const harness = createHarness([{ pr, ownerAccountId: "acct_1" }])

        const pendingEvent = parseGitHubWebhookPayload("status", {
          sha: "sha_pending_1",
          state: "pending",
          context: "openagents/pnpm-verify",
          description: "Running pnpm verify…",
          target_url: "https://openagents.com/runs/pending-1",
          branches: [{ name: pr.branchName }],
          repository: { full_name: pr.repoSlug }
        })

        const result = yield* processGitHubWebhookEvent(harness.deps, pendingEvent)
        expect(result.eventKind).toBe("commit_status")
        expect(result.matchedPrCount).toBe(1)
        expect(harness.prsById.get(pr.id)?.pr.ciInProgress).toBe(1)
        expect(harness.turns).toHaveLength(0)
        expect(harness.rollups).toHaveLength(0)
        expect(harness.mergeAttempts).toHaveLength(0)
      })
  )

  it.effect(
    "commit status failure/error increments ciFailed, dispatches autoFixCi turn, and emits ci_failed rollup",
    () =>
      Effect.gen(function* () {
        const pr = makeTrackedPr({
          status: "open",
          autoFixCi: true,
          ciFailed: 0,
          ciInProgress: 1
        })
        const harness = createHarness([{ pr, ownerAccountId: "acct_1" }])

        const failEvent = parseGitHubWebhookPayload("status", {
          sha: "sha_fail_1",
          state: "failure",
          context: "openagents/psionic-check",
          description: "Zero-survivor mutation check found 1 surviving mutant in fuse.coax",
          target_url: "https://openagents.com/runs/fail-1",
          branches: [{ name: "unrelated-branch" }, { name: pr.branchName }],
          repository: { full_name: pr.repoSlug }
        })

        const result = yield* processGitHubWebhookEvent(harness.deps, failEvent)
        expect(result.matchedPrCount).toBe(1)
        expect(harness.patches[0]?.patch).toEqual({ ciFailed: 1, ciInProgress: 0 })
        expect(harness.turns).toHaveLength(1)
        expect(harness.turns[0]?.reason).toBe("github_status_failed:openagents/psionic-check")
        expect(harness.turns[0]?.prompt).toContain("openagents/psionic-check")
        expect(harness.turns[0]?.prompt).toContain("failure")
        expect(harness.turns[0]?.prompt).toContain("https://openagents.com/runs/fail-1")
        expect(harness.turns[0]?.prompt).toContain("1 surviving mutant in fuse.coax")
        expect(harness.rollups).toHaveLength(1)
        expect(harness.rollups[0]?.kind).toBe("ci_failed")
        expect(harness.rollups[0]?.summary).toContain("openagents/psionic-check")

        // Error state also triggers autoFixCi + rollup
        const errorEvent = parseGitHubWebhookPayload("status", {
          sha: "sha_err_2",
          state: "error",
          context: "openagents/coax-mutate",
          description: "Runner crashed with OOM",
          branches: [{ name: pr.branchName }],
          repository: { full_name: pr.repoSlug }
        })
        yield* processGitHubWebhookEvent(harness.deps, errorEvent)
        expect(harness.prsById.get(pr.id)?.pr.ciFailed).toBe(2)
        expect(harness.turns).toHaveLength(2)
        expect(harness.rollups).toHaveLength(2)
      })
  )

  it.effect(
    "commit status success recovers ciFailed and triggers autoMerge when approved and green",
    () =>
      Effect.gen(function* () {
        const pr = makeTrackedPr({
          status: "approved",
          autoFixCi: true,
          autoMerge: true,
          ciPassed: 0,
          ciInProgress: 0,
          ciFailed: 0
        })
        const harness = createHarness([{ pr, ownerAccountId: "acct_1" }], {
          autoMergeResult: { merged: true }
        })

        // 1. Pending status sets ciInProgress = 1
        yield* processGitHubWebhookEvent(
          harness.deps,
          parseGitHubWebhookPayload("status", {
            sha: "sha_1",
            state: "pending",
            context: "openagents/pnpm-verify",
            branches: [{ name: pr.branchName }],
            repository: { full_name: pr.repoSlug }
          })
        )
        expect(harness.prsById.get(pr.id)?.pr.ciInProgress).toBe(1)

        // 2. Failure sets ciFailed = 1, ciInProgress = 0
        yield* processGitHubWebhookEvent(
          harness.deps,
          parseGitHubWebhookPayload("status", {
            sha: "sha_1",
            state: "failure",
            context: "openagents/pnpm-verify",
            description: "Type error",
            branches: [{ name: pr.branchName }],
            repository: { full_name: pr.repoSlug }
          })
        )
        expect(harness.prsById.get(pr.id)?.pr.ciFailed).toBe(1)
        expect(harness.prsById.get(pr.id)?.pr.ciInProgress).toBe(0)
        expect(harness.mergeAttempts).toHaveLength(0)

        // 3. Success increments ciPassed, decrements ciFailed -> 0, and triggers autoMerge
        yield* processGitHubWebhookEvent(
          harness.deps,
          parseGitHubWebhookPayload("status", {
            sha: "sha_2",
            state: "success",
            context: "openagents/pnpm-verify",
            description: "All checks green",
            branches: [{ name: pr.branchName }],
            repository: { full_name: pr.repoSlug }
          })
        )
        expect(harness.prsById.get(pr.id)?.pr.ciPassed).toBe(1)
        expect(harness.prsById.get(pr.id)?.pr.ciFailed).toBe(0)
        expect(harness.mergeAttempts).toHaveLength(1)
        expect(harness.prsById.get(pr.id)?.pr.status).toBe("merged")
        expect(harness.rollups.some((r) => r.kind === "pr_merged")).toBe(true)
      })
  )
})
