import { describe, expect, it } from "@effect/vitest"
import { Effect, Exit, Layer, Redacted } from "effect"
import { GitHubConnectionStore } from "../server/GitHubConnectionStore.ts"
import {
  derivePullRequestStatus,
  evaluatePrAutomation,
  extractGitHubPrUrls,
  type GitHubCheckRunRaw,
  GitHubPrError,
  GitHubPrService,
  type GitHubPullRaw,
  type GitHubReviewRaw,
  parseGitHubRepoSlug,
  summarizeCheckRuns,
  type SyncedGitHubPr
} from "../server/GitHubPrService.ts"
import { WorkOSError, WorkOSService, type WorkOSServiceApi } from "../server/WorkOSContract.ts"
import type { ProjectPullRequest } from "@openagentsinc/shared/teams-projects.ts"

const makeJsonResponse = (
  body: unknown,
  status = 200,
  headers?: Record<string, string>
): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      ...(headers ?? {})
    }
  })

const makeSamplePullRaw = (overrides?: Partial<GitHubPullRaw>): GitHubPullRaw => ({
  number: 42,
  title: "Add GitHub PR lifecycle sync",
  html_url: "https://github.com/OpenAgentsInc/openagents.com/pull/42",
  state: "open",
  draft: false,
  merged: false,
  merged_at: null,
  mergeable: true,
  mergeable_state: "clean",
  additions: 120,
  deletions: 18,
  head: {
    ref: "oa/pr-lifecycle",
    sha: "abc123def456"
  },
  base: {
    ref: "main"
  },
  ...overrides
})

const makeExistingPr = (overrides?: Partial<ProjectPullRequest>): ProjectPullRequest => ({
  id: "pr_1",
  projectId: "proj_1",
  conversationId: "conv_1",
  repoSlug: "OpenAgentsInc/openagents.com",
  prNumber: 42,
  title: "Add GitHub PR lifecycle sync",
  url: "https://github.com/OpenAgentsInc/openagents.com/pull/42",
  branchName: "oa/pr-lifecycle",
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

const makeSyncedPr = (overrides?: Partial<SyncedGitHubPr>): SyncedGitHubPr => ({
  repoSlug: "OpenAgentsInc/openagents.com",
  prNumber: 42,
  title: "Add GitHub PR lifecycle sync",
  url: "https://github.com/OpenAgentsInc/openagents.com/pull/42",
  branchName: "oa/pr-lifecycle",
  baseBranch: "main",
  headSha: "abc123def456",
  status: "open",
  mergeable: true,
  mergeableState: "clean",
  additions: 120,
  deletions: 18,
  ciPassed: 3,
  ciInProgress: 0,
  ciFailed: 0,
  failedChecks: [],
  approvedByLogins: [],
  changesRequestedByLogins: [],
  ...overrides
})

describe("GitHub PR pure helpers", () => {
  it("parseGitHubRepoSlug parses valid slugs and URLs and rejects invalid ones", () => {
    expect(parseGitHubRepoSlug("OpenAgentsInc/openagents.com")).toEqual({
      owner: "OpenAgentsInc",
      repo: "openagents.com"
    })
    expect(parseGitHubRepoSlug("  OpenAgentsInc/openagents.com.git  ")).toEqual({
      owner: "OpenAgentsInc",
      repo: "openagents.com"
    })
    expect(parseGitHubRepoSlug("https://github.com/OpenAgentsInc/openagents.com")).toEqual({
      owner: "OpenAgentsInc",
      repo: "openagents.com"
    })
    expect(parseGitHubRepoSlug("https://www.github.com/OpenAgentsInc/openagents.com.git/")).toEqual({
      owner: "OpenAgentsInc",
      repo: "openagents.com"
    })
    expect(parseGitHubRepoSlug("git@github.com:OpenAgentsInc/openagents.com.git")).toEqual({
      owner: "OpenAgentsInc",
      repo: "openagents.com"
    })
    expect(parseGitHubRepoSlug("ssh://git@github.com/OpenAgentsInc/openagents.com.git")).toEqual({
      owner: "OpenAgentsInc",
      repo: "openagents.com"
    })
    expect(parseGitHubRepoSlug("github.com/acme_org/web-app")).toEqual({
      owner: "acme_org",
      repo: "web-app"
    })

    // Invalid inputs
    expect(parseGitHubRepoSlug("")).toBeNull()
    expect(parseGitHubRepoSlug("openagents")).toBeNull()
    expect(parseGitHubRepoSlug("owner/")).toBeNull()
    expect(parseGitHubRepoSlug("/repo")).toBeNull()
    expect(parseGitHubRepoSlug("owner/repo/extra")).toBeNull()
    expect(parseGitHubRepoSlug("owner/my repo")).toBeNull()
    expect(parseGitHubRepoSlug("../etc")).toBeNull()
    expect(parseGitHubRepoSlug("https://gitlab.com/OpenAgentsInc/openagents.com")).toBeNull()
    expect(parseGitHubRepoSlug("https://github.com/OpenAgentsInc/openagents.com/pull/42")).toBeNull()
  })

  it("extractGitHubPrUrls extracts multiple PR URLs and deduplicates variants", () => {
    const text = [
      "Opened https://github.com/OpenAgentsInc/openagents.com/pull/42.",
      "Review files at [PR #42](https://github.com/openagentsinc/openagents.com/pull/42/files) and",
      "checks at https://www.github.com/OpenAgentsInc/openagents.com/pull/42/checks#step:1.",
      "Unrelated issue: https://github.com/OpenAgentsInc/openagents.com/issues/99.",
      "Also follow-up PR: (https://github.com/OpenAgentsInc/openagents/pull/777)",
      "Duplicate follow-up: `https://github.com/OpenAgentsInc/openagents/pull/777?w=1`",
      "Malformed: https://github.com/OpenAgentsInc/openagents/pull/0"
    ].join("\n")

    expect(extractGitHubPrUrls(text)).toEqual([
      {
        repoSlug: "OpenAgentsInc/openagents.com",
        prNumber: 42,
        url: "https://github.com/OpenAgentsInc/openagents.com/pull/42"
      },
      {
        repoSlug: "OpenAgentsInc/openagents",
        prNumber: 777,
        url: "https://github.com/OpenAgentsInc/openagents/pull/777"
      }
    ])
  })

  it("summarizeCheckRuns categorizes passed, queued, in_progress, failed, neutral, and skipped checks", () => {
    const runs: ReadonlyArray<GitHubCheckRunRaw> = [
      {
        name: "typecheck",
        status: "completed",
        conclusion: "success",
        html_url: "https://github.com/OpenAgentsInc/openagents.com/runs/1"
      },
      {
        name: "docs-lint",
        status: "completed",
        conclusion: "neutral",
        html_url: "https://github.com/OpenAgentsInc/openagents.com/runs/2"
      },
      {
        name: "mobile-build",
        status: "completed",
        conclusion: "skipped",
        html_url: "https://github.com/OpenAgentsInc/openagents.com/runs/3"
      },
      {
        name: "deploy-preview",
        status: "queued",
        conclusion: null
      },
      {
        name: "e2e-suite",
        status: "in_progress",
        conclusion: null
      },
      {
        name: "unit-tests",
        status: "completed",
        conclusion: "failure",
        html_url: "https://github.com/OpenAgentsInc/openagents.com/runs/6"
      },
      {
        name: "integration-tests",
        status: "completed",
        conclusion: "timed_out",
        details_url: "https://ci.example.com/builds/7"
      },
      {
        name: "security-scan",
        status: "completed",
        conclusion: "action_required",
        html_url: null,
        details_url: null
      },
      {
        name: "superseded-run",
        status: "completed",
        conclusion: "stale"
      }
    ]

    expect(summarizeCheckRuns(runs)).toEqual({
      ciPassed: 3,
      ciInProgress: 2,
      ciFailed: 3,
      failedChecks: [
        {
          name: "unit-tests",
          conclusion: "failure",
          htmlUrl: "https://github.com/OpenAgentsInc/openagents.com/runs/6"
        },
        {
          name: "integration-tests",
          conclusion: "timed_out",
          htmlUrl: "https://ci.example.com/builds/7"
        },
        {
          name: "security-scan",
          conclusion: "action_required",
          htmlUrl: null
        }
      ]
    })
  })

  it("derivePullRequestStatus handles draft, open, approved, changes_requested override, merged, and closed", () => {
    expect(derivePullRequestStatus(makeSamplePullRaw({ draft: true }), [])).toBe("draft")
    expect(derivePullRequestStatus(makeSamplePullRaw({ state: "open", draft: false }), [])).toBe("open")
    expect(derivePullRequestStatus(makeSamplePullRaw({ merged: true, state: "closed" }), [])).toBe("merged")
    expect(
      derivePullRequestStatus(
        makeSamplePullRaw({ merged: undefined, merged_at: "2026-11-28T20:00:00Z", state: "closed" }),
        []
      )
    ).toBe("merged")
    expect(
      derivePullRequestStatus(makeSamplePullRaw({ merged: false, merged_at: null, state: "closed" }), [])
    ).toBe("closed")

    // Approval followed by COMMENTED still stays approved
    const approvedThenCommented: ReadonlyArray<GitHubReviewRaw> = [
      { user: { login: "alice" }, state: "APPROVED", submitted_at: "2026-11-28T10:00:00Z" },
      { user: { login: "alice" }, state: "COMMENTED", submitted_at: "2026-11-28T10:05:00Z" }
    ]
    expect(derivePullRequestStatus(makeSamplePullRaw(), approvedThenCommented)).toBe("approved")

    // CHANGES_REQUESTED overrides earlier APPROVED from same reviewer
    const changesRequestedOverride: ReadonlyArray<GitHubReviewRaw> = [
      { user: { login: "alice" }, state: "APPROVED", submitted_at: "2026-11-28T10:00:00Z" },
      { user: { login: "alice" }, state: "CHANGES_REQUESTED", submitted_at: "2026-11-28T11:00:00Z" }
    ]
    expect(derivePullRequestStatus(makeSamplePullRaw(), changesRequestedOverride)).toBe("open")

    // Out-of-order timestamps: later APPROVED overrides earlier CHANGES_REQUESTED
    const reApprovedOutOfOrder: ReadonlyArray<GitHubReviewRaw> = [
      { user: { login: "alice" }, state: "APPROVED", submitted_at: "2026-11-28T12:00:00Z" },
      { user: { login: "alice" }, state: "CHANGES_REQUESTED", submitted_at: "2026-11-28T11:00:00Z" }
    ]
    expect(derivePullRequestStatus(makeSamplePullRaw(), reApprovedOutOfOrder)).toBe("approved")

    // One reviewer approves while another requests changes -> stays open
    const mixedReviews: ReadonlyArray<GitHubReviewRaw> = [
      { user: { login: "alice" }, state: "APPROVED", submitted_at: "2026-11-28T10:00:00Z" },
      { user: { login: "bob" }, state: "CHANGES_REQUESTED", submitted_at: "2026-11-28T10:10:00Z" }
    ]
    expect(derivePullRequestStatus(makeSamplePullRaw(), mixedReviews)).toBe("open")

    // Dismissed approval resets to open
    const dismissedReview: ReadonlyArray<GitHubReviewRaw> = [
      { user: { login: "alice" }, state: "APPROVED", submitted_at: "2026-11-28T10:00:00Z" },
      { user: { login: "alice" }, state: "DISMISSED", submitted_at: "2026-11-28T10:30:00Z" }
    ]
    expect(derivePullRequestStatus(makeSamplePullRaw(), dismissedReview)).toBe("open")
  })
})

describe("GitHubPrService token resolution and API lifecycle", () => {
  it.effect("resolveToken prefers WorkOS when enabled and falls back to GitHubConnectionStore", () =>
    Effect.gen(function*() {
      const ghStore = GitHubConnectionStore.makeMemory()
      yield* ghStore.save("acct_1", {
        token: "gho_stored_fallback_token",
        login: "chris",
        name: "Chris",
        email: "chris@example.com",
        scopes: ["repo"]
      })

      const workosWithCreds: WorkOSServiceApi = {
        ...WorkOSService.makeDisabled(),
        enabled: true,
        getGitHubCredentials: ({ userId }) =>
          userId === "user_workos_1"
            ? Effect.succeed({
              token: Redacted.make("gho_workos_primary_token"),
              login: "chris",
              name: "Chris",
              email: "chris@example.com",
              scopes: ["repo"],
              missingScopes: []
            })
            : Effect.fail(new WorkOSError("not connected", 404))
      }

      const layer = GitHubPrService.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(WorkOSService, workosWithCreds),
            Layer.succeed(GitHubConnectionStore, ghStore)
          )
        )
      )

      const resolved = yield* Effect.gen(function*() {
        const svc = yield* GitHubPrService
        const fromWorkos = yield* svc.resolveToken("acct_1", { workosUserId: "user_workos_1" })
        const fallbackOnWorkosError = yield* svc.resolveToken("acct_1", {
          workosUserId: "user_workos_missing"
        })
        const fallbackWithoutWorkosUser = yield* svc.resolveToken("acct_1")
        const noneForUnknown = yield* svc.resolveToken("acct_unknown")
        return {
          fromWorkos,
          fallbackOnWorkosError,
          fallbackWithoutWorkosUser,
          noneForUnknown
        }
      }).pipe(Effect.provide(layer))

      expect(resolved.fromWorkos).toBe("gho_workos_primary_token")
      expect(resolved.fallbackOnWorkosError).toBe("gho_stored_fallback_token")
      expect(resolved.fallbackWithoutWorkosUser).toBe("gho_stored_fallback_token")
      expect(resolved.noneForUnknown).toBeNull()
    })
  )

  it.effect("createPullRequest creates a fresh PR (201) and hydrates check-runs", () =>
    Effect.gen(function*() {
      const requests: Array<{ url: string; method: string; headers: Headers; body: unknown }> = []

      const mockFetch: typeof fetch = async (input, init) => {
        const url = typeof input === "string" ? input : input.toString()
        const method = init?.method ?? "GET"
        const headers = new Headers(init?.headers)
        const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined
        requests.push({ url, method, headers, body })

        if (method === "POST" && url.endsWith("/repos/OpenAgentsInc/openagents.com/pulls")) {
          return makeJsonResponse(
            makeSamplePullRaw({
              number: 108,
              title: "Wire real GitHub PR creation",
              html_url: "https://github.com/OpenAgentsInc/openagents.com/pull/108",
              draft: true,
              additions: 88,
              deletions: 12,
              head: { ref: "oa/pr-create", sha: "sha_create_108" },
              base: { ref: "main" }
            }),
            201
          )
        }

        if (
          method === "GET" &&
          url.includes("/repos/OpenAgentsInc/openagents.com/commits/sha_create_108/check-runs")
        ) {
          return makeJsonResponse({
            total_count: 2,
            check_runs: [
              { name: "lint", status: "completed", conclusion: "success" },
              { name: "test", status: "in_progress", conclusion: null }
            ]
          })
        }

        return makeJsonResponse({ message: "Not Found" }, 404)
      }

      const svc = GitHubPrService.make({
        apiBaseUrl: "https://mock.github.test",
        fetchImpl: mockFetch
      })

      const pr = yield* svc.createPullRequest("gho_secret_token", {
        repoSlug: "OpenAgentsInc/openagents.com",
        title: "Wire real GitHub PR creation",
        head: "oa/pr-create",
        base: "main",
        body: "Automated PR body",
        draft: true
      })

      expect(pr).toEqual({
        repoSlug: "OpenAgentsInc/openagents.com",
        prNumber: 108,
        title: "Wire real GitHub PR creation",
        url: "https://github.com/OpenAgentsInc/openagents.com/pull/108",
        branchName: "oa/pr-create",
        baseBranch: "main",
        headSha: "sha_create_108",
        status: "draft",
        mergeable: true,
        mergeableState: "clean",
        additions: 88,
        deletions: 12,
        ciPassed: 1,
        ciInProgress: 1,
        ciFailed: 0,
        failedChecks: [],
        approvedByLogins: [],
        changesRequestedByLogins: []
      })

      expect(requests).toHaveLength(2)
      expect(requests[0]!.headers.get("accept")).toBe("application/vnd.github+json")
      expect(requests[0]!.headers.get("x-github-api-version")).toBe("2022-11-28")
      expect(requests[0]!.headers.get("user-agent")).toBe("OpenAgents-ControlPlane/1.0")
      expect(requests[0]!.headers.get("authorization")).toBe("Bearer gho_secret_token")
      expect(requests[0]!.body).toEqual({
        title: "Wire real GitHub PR creation",
        head: "oa/pr-create",
        base: "main",
        body: "Automated PR body",
        draft: true
      })
    })
  )

  it.effect("createPullRequest falls back to existing open PR lookup on 422 already-exists", () =>
    Effect.gen(function*() {
      const seenUrls: Array<string> = []

      const mockFetch: typeof fetch = async (input, init) => {
        const url = typeof input === "string" ? input : input.toString()
        const method = init?.method ?? "GET"
        seenUrls.push(`${method} ${url}`)

        if (method === "POST" && url.endsWith("/repos/OpenAgentsInc/openagents.com/pulls")) {
          return makeJsonResponse(
            {
              message: "Validation Failed",
              errors: [
                {
                  resource: "PullRequest",
                  code: "custom",
                  message: "A pull request already exists for OpenAgentsInc:oa/existing-branch."
                }
              ]
            },
            422
          )
        }

        if (
          method === "GET" &&
          url ===
            "https://mock.github.test/repos/OpenAgentsInc/openagents.com/pulls?head=OpenAgentsInc%3Aoa%2Fexisting-branch&state=open"
        ) {
          // List endpoint omits additions/deletions, triggering hydration via GET /pulls/:n
          return makeJsonResponse([
            {
              number: 55,
              title: "Existing PR on branch",
              html_url: "https://github.com/OpenAgentsInc/openagents.com/pull/55",
              state: "open",
              draft: false,
              head: { ref: "oa/existing-branch", sha: "sha_existing_55" },
              base: { ref: "main" }
            }
          ])
        }

        if (method === "GET" && url.endsWith("/repos/OpenAgentsInc/openagents.com/pulls/55")) {
          return makeJsonResponse(
            makeSamplePullRaw({
              number: 55,
              title: "Existing PR on branch",
              html_url: "https://github.com/OpenAgentsInc/openagents.com/pull/55",
              additions: 240,
              deletions: 35,
              head: { ref: "oa/existing-branch", sha: "sha_existing_55" }
            })
          )
        }

        if (
          method === "GET" &&
          url.includes("/repos/OpenAgentsInc/openagents.com/pulls/55/reviews")
        ) {
          return makeJsonResponse([
            { user: { login: "reviewer1" }, state: "APPROVED", submitted_at: "2026-11-28T10:00:00Z" }
          ])
        }

        if (
          method === "GET" &&
          url.includes("/repos/OpenAgentsInc/openagents.com/commits/sha_existing_55/check-runs")
        ) {
          return makeJsonResponse({
            total_count: 1,
            check_runs: [{ name: "verify", status: "completed", conclusion: "success" }]
          })
        }

        return makeJsonResponse({ message: "Not Found" }, 404)
      }

      const svc = GitHubPrService.make({
        apiBaseUrl: "https://mock.github.test",
        fetchImpl: mockFetch
      })

      const pr = yield* svc.createPullRequest("gho_token", {
        repoSlug: "OpenAgentsInc/openagents.com",
        title: "Duplicate creation attempt",
        head: "oa/existing-branch"
      })

      expect(pr.prNumber).toBe(55)
      expect(pr.title).toBe("Existing PR on branch")
      expect(pr.status).toBe("approved")
      expect(pr.additions).toBe(240)
      expect(pr.deletions).toBe(35)
      expect(pr.ciPassed).toBe(1)
      expect(pr.approvedByLogins).toEqual(["reviewer1"])
      expect(
        seenUrls.some((u) =>
          u.includes("pulls?head=OpenAgentsInc%3Aoa%2Fexisting-branch&state=open")
        )
      ).toBe(true)
    })
  )

  it.effect("syncPullRequest aggregates PR, reviews, and check-runs in parallel", () =>
    Effect.gen(function*() {
      const calls: Array<string> = []

      const mockFetch: typeof fetch = async (input, init) => {
        const url = typeof input === "string" ? input : input.toString()
        calls.push(`${init?.method ?? "GET"} ${url}`)

        if (url.endsWith("/repos/OpenAgentsInc/openagents.com/pulls/42")) {
          return makeJsonResponse(
            makeSamplePullRaw({
              number: 42,
              title: "Real PR sync",
              mergeable: true,
              mergeable_state: "unstable",
              additions: 310,
              deletions: 45,
              head: { ref: "oa/real-sync", sha: "head_sha_42" },
              base: { ref: "main" }
            })
          )
        }

        if (url.includes("/repos/OpenAgentsInc/openagents.com/pulls/42/reviews")) {
          return makeJsonResponse([
            { user: { login: "alice" }, state: "APPROVED", submitted_at: "2026-11-28T09:00:00Z" },
            { user: { login: "bob" }, state: "COMMENTED", submitted_at: "2026-11-28T09:05:00Z" },
            { user: { login: "carol" }, state: "APPROVED", submitted_at: "2026-11-28T09:10:00Z" },
            {
              user: { login: "carol" },
              state: "CHANGES_REQUESTED",
              submitted_at: "2026-11-28T09:20:00Z"
            }
          ])
        }

        if (url.includes("/repos/OpenAgentsInc/openagents.com/commits/head_sha_42/check-runs")) {
          return makeJsonResponse({
            total_count: 4,
            check_runs: [
              { name: "tsc", status: "completed", conclusion: "success" },
              { name: "ui-check", status: "completed", conclusion: "neutral" },
              { name: "e2e", status: "in_progress", conclusion: null },
              {
                name: "vitest",
                status: "completed",
                conclusion: "failure",
                html_url: "https://github.com/OpenAgentsInc/openagents.com/runs/999"
              }
            ]
          })
        }

        return makeJsonResponse({ message: "Not Found" }, 404)
      }

      const svc = GitHubPrService.make({
        apiBaseUrl: "https://mock.github.test",
        fetchImpl: mockFetch
      })

      const synced = yield* svc.syncPullRequest("gho_token", {
        repoSlug: "OpenAgentsInc/openagents.com",
        prNumber: 42
      })

      expect(synced).toEqual({
        repoSlug: "OpenAgentsInc/openagents.com",
        prNumber: 42,
        title: "Real PR sync",
        url: "https://github.com/OpenAgentsInc/openagents.com/pull/42",
        branchName: "oa/real-sync",
        baseBranch: "main",
        headSha: "head_sha_42",
        status: "open",
        mergeable: true,
        mergeableState: "unstable",
        additions: 310,
        deletions: 45,
        ciPassed: 2,
        ciInProgress: 1,
        ciFailed: 1,
        failedChecks: [
          {
            name: "vitest",
            conclusion: "failure",
            htmlUrl: "https://github.com/OpenAgentsInc/openagents.com/runs/999"
          }
        ],
        approvedByLogins: ["alice"],
        changesRequestedByLogins: ["carol"]
      })
      expect(calls).toHaveLength(3)
    })
  )

  it.effect("mergePullRequest handles 200 merged, 405 checks blocked, 409 SHA mismatch, and 403 forbidden", () =>
    Effect.gen(function*() {
      let mergeBody: unknown = null

      const makeSvcForMerge = (status: number, body: unknown) =>
        GitHubPrService.make({
          apiBaseUrl: "https://mock.github.test",
          fetchImpl: async (_input, init) => {
            mergeBody = typeof init?.body === "string" ? JSON.parse(init.body) : null
            return makeJsonResponse(body, status)
          }
        })

      // 200 merged
      const okSvc = makeSvcForMerge(200, {
        sha: "merged_commit_sha_123",
        merged: true,
        message: "Pull Request successfully merged"
      })
      const okResult = yield* okSvc.mergePullRequest("gho_token", {
        repoSlug: "OpenAgentsInc/openagents.com",
        prNumber: 42,
        mergeMethod: "squash",
        commitTitle: "feat: real PR lifecycle (#42)",
        sha: "head_sha_42"
      })
      expect(okResult).toEqual({
        merged: true,
        sha: "merged_commit_sha_123",
        message: "Pull Request successfully merged"
      })
      expect(mergeBody).toEqual({
        merge_method: "squash",
        commit_title: "feat: real PR lifecycle (#42)",
        sha: "head_sha_42"
      })

      // 405 not mergeable / required checks failing -> conflict + exact GitHub message
      const blockedSvc = makeSvcForMerge(405, {
        message: "Required status check \"verify\" is failing."
      })
      const blockedExit = yield* Effect.exit(
        blockedSvc.mergePullRequest("gho_token", {
          repoSlug: "OpenAgentsInc/openagents.com",
          prNumber: 42
        })
      )
      expect(Exit.isFailure(blockedExit)).toBe(true)
      if (Exit.isFailure(blockedExit)) {
        const err = blockedExit.cause.reasons[0]
        const failure = err && err._tag === "Fail" ? (err.error as GitHubPrError) : null
        expect(failure).toBeInstanceOf(GitHubPrError)
        expect(failure?.code).toBe("conflict")
        expect(failure?.status).toBe(405)
        expect(failure?.message).toBe("Required status check \"verify\" is failing.")
      }

      // 409 head SHA mismatch -> conflict + exact GitHub message
      const conflictSvc = makeSvcForMerge(409, {
        message: "Head branch was modified. Review and try the merge again."
      })
      const conflictErr = yield* conflictSvc
        .mergePullRequest("gho_token", {
          repoSlug: "OpenAgentsInc/openagents.com",
          prNumber: 42,
          sha: "stale_sha"
        })
        .pipe(Effect.flip)
      expect(conflictErr._tag).toBe("GitHubPrError")
      expect(conflictErr.code).toBe("conflict")
      expect(conflictErr.status).toBe(409)
      expect(conflictErr.message).toBe("Head branch was modified. Review and try the merge again.")

      // 403 forbidden -> forbidden + exact GitHub message
      const forbiddenSvc = makeSvcForMerge(403, {
        message: "Resource not accessible by integration"
      })
      const forbiddenErr = yield* forbiddenSvc
        .mergePullRequest("gho_token", {
          repoSlug: "OpenAgentsInc/openagents.com",
          prNumber: 42
        })
        .pipe(Effect.flip)
      expect(forbiddenErr._tag).toBe("GitHubPrError")
      expect(forbiddenErr.code).toBe("forbidden")
      expect(forbiddenErr.status).toBe(403)
      expect(forbiddenErr.message).toBe("Resource not accessible by integration")
    })
  )

  it.effect("maps 404, 429 rate-limit, missing token, and redacts token on transport error", () =>
    Effect.gen(function*() {
      const notFoundSvc = GitHubPrService.make({
        apiBaseUrl: "https://mock.github.test",
        fetchImpl: async () => makeJsonResponse({ message: "Not Found" }, 404)
      })
      const notFoundErr = yield* notFoundSvc
        .syncPullRequest("gho_token", { repoSlug: "OpenAgentsInc/openagents.com", prNumber: 999 })
        .pipe(Effect.flip)
      expect(notFoundErr.code).toBe("not_found")
      expect(notFoundErr.status).toBe(404)

      const rateLimitSvc = GitHubPrService.make({
        apiBaseUrl: "https://mock.github.test",
        fetchImpl: async () =>
          makeJsonResponse(
            { message: "API rate limit exceeded" },
            403,
            { "x-ratelimit-remaining": "0" }
          )
      })
      const rateLimitErr = yield* rateLimitSvc
        .syncPullRequest("gho_token", { repoSlug: "OpenAgentsInc/openagents.com", prNumber: 42 })
        .pipe(Effect.flip)
      expect(rateLimitErr.code).toBe("rate_limited")
      expect(rateLimitErr.status).toBe(429)

      const noTokenErr = yield* notFoundSvc
        .syncPullRequest("   ", { repoSlug: "OpenAgentsInc/openagents.com", prNumber: 42 })
        .pipe(Effect.flip)
      expect(noTokenErr.code).toBe("no_token")
      expect(noTokenErr.status).toBe(401)

      const leakyFetchSvc = GitHubPrService.make({
        apiBaseUrl: "https://mock.github.test",
        fetchImpl: async () => {
          throw new Error("socket hangup for gho_super_secret_123")
        }
      })
      const netErr = yield* leakyFetchSvc
        .syncPullRequest("gho_super_secret_123", {
          repoSlug: "OpenAgentsInc/openagents.com",
          prNumber: 42
        })
        .pipe(Effect.flip)
      expect(netErr.code).toBe("api_error")
      expect(netErr.message).not.toContain("gho_super_secret_123")
      expect(netErr.message).toContain("[REDACTED]")
    })
  )
})

describe("evaluatePrAutomation policy", () => {
  it("triggers autoFixCi with failed check names and URLs when failures are newly detected or increased", () => {
    const existing = makeExistingPr({
      autoFixCi: true,
      autoMerge: false,
      ciFailed: 0,
      ciInProgress: 0
    })
    const synced = makeSyncedPr({
      status: "open",
      ciPassed: 2,
      ciInProgress: 0,
      ciFailed: 2,
      failedChecks: [
        {
          name: "vitest",
          conclusion: "failure",
          htmlUrl: "https://github.com/OpenAgentsInc/openagents.com/runs/101"
        },
        {
          name: "typecheck",
          conclusion: "timed_out",
          htmlUrl: null
        }
      ]
    })

    const directive = evaluatePrAutomation(existing, synced)
    expect(directive.shouldAutoFixCi).toBe(true)
    expect(directive.shouldAutoMerge).toBe(false)
    expect(directive.autoFixPrompt).not.toBeNull()
    expect(directive.autoFixPrompt).toContain("PR #42")
    expect(directive.autoFixPrompt).toContain("vitest (failure)")
    expect(directive.autoFixPrompt).toContain(
      "https://github.com/OpenAgentsInc/openagents.com/runs/101"
    )
    expect(directive.autoFixPrompt).toContain("typecheck (timed_out)")

    // Re-syncing identical completed failure count should NOT re-trigger auto-fix
    const repeatDirective = evaluatePrAutomation(
      makeExistingPr({ autoFixCi: true, ciFailed: 2, ciInProgress: 0 }),
      synced
    )
    expect(repeatDirective.shouldAutoFixCi).toBe(false)
    expect(repeatDirective.autoFixPrompt).toBeNull()

    // Increasing failure count from 1 -> 2 DOES trigger auto-fix
    const increasedDirective = evaluatePrAutomation(
      makeExistingPr({ autoFixCi: true, ciFailed: 1, ciInProgress: 0 }),
      synced
    )
    expect(increasedDirective.shouldAutoFixCi).toBe(true)

    // Still running checks suppress auto-fix until completion
    const inProgressDirective = evaluatePrAutomation(
      existing,
      makeSyncedPr({ ...synced, ciInProgress: 1 })
    )
    expect(inProgressDirective.shouldAutoFixCi).toBe(false)
    expect(inProgressDirective.autoFixPrompt).toBeNull()

    // Disabled autoFixCi suppresses auto-fix
    const disabledDirective = evaluatePrAutomation(
      makeExistingPr({ autoFixCi: false, ciFailed: 0 }),
      synced
    )
    expect(disabledDirective.shouldAutoFixCi).toBe(false)
  })

  it("gates autoMerge strictly on autoMerge enabled, approved status, green CI, and mergeable !== false", () => {
    const existing = makeExistingPr({ autoMerge: true, autoFixCi: true })

    // All green + approved + mergeable=true -> merge
    expect(
      evaluatePrAutomation(
        existing,
        makeSyncedPr({
          status: "approved",
          ciPassed: 4,
          ciInProgress: 0,
          ciFailed: 0,
          mergeable: true,
          approvedByLogins: ["alice"]
        })
      )
    ).toEqual({
      shouldAutoFixCi: false,
      autoFixPrompt: null,
      shouldAutoMerge: true
    })

    // mergeable=null (GitHub still computing) is allowed (mergeable !== false)
    expect(
      evaluatePrAutomation(
        existing,
        makeSyncedPr({
          status: "approved",
          ciFailed: 0,
          ciInProgress: 0,
          mergeable: null
        })
      ).shouldAutoMerge
    ).toBe(true)

    // Blocked when mergeable === false
    expect(
      evaluatePrAutomation(
        existing,
        makeSyncedPr({
          status: "approved",
          ciFailed: 0,
          ciInProgress: 0,
          mergeable: false
        })
      ).shouldAutoMerge
    ).toBe(false)

    // Blocked when not approved (open or draft)
    expect(
      evaluatePrAutomation(
        existing,
        makeSyncedPr({ status: "open", ciFailed: 0, ciInProgress: 0, mergeable: true })
      ).shouldAutoMerge
    ).toBe(false)
    expect(
      evaluatePrAutomation(
        existing,
        makeSyncedPr({ status: "draft", ciFailed: 0, ciInProgress: 0, mergeable: true })
      ).shouldAutoMerge
    ).toBe(false)

    // Blocked when CI is running or failed
    expect(
      evaluatePrAutomation(
        existing,
        makeSyncedPr({ status: "approved", ciFailed: 0, ciInProgress: 1, mergeable: true })
      ).shouldAutoMerge
    ).toBe(false)
    expect(
      evaluatePrAutomation(
        existing,
        makeSyncedPr({ status: "approved", ciFailed: 1, ciInProgress: 0, mergeable: true })
      ).shouldAutoMerge
    ).toBe(false)

    // Blocked when autoMerge is disabled
    expect(
      evaluatePrAutomation(
        makeExistingPr({ autoMerge: false }),
        makeSyncedPr({ status: "approved", ciFailed: 0, ciInProgress: 0, mergeable: true })
      ).shouldAutoMerge
    ).toBe(false)
  })
})
