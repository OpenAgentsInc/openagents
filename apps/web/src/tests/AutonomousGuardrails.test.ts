import { TestConfect as TestConfect_ } from "@confect/test"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Exit } from "effect"
import convexSchema from "../../confect/_generated/convexSchema"
import refs from "../../confect/_generated/refs"
import confectSchema from "../../confect/_generated/schema"
import { GitHubConnectionStore } from "../server/GitHubConnectionStore.ts"
import {
  GitHubPrError,
  GitHubPrService,
  isValidCommitSha,
  truncateCommitStatusDescription
} from "../server/GitHubPrService.ts"
import {
  DEFAULT_VERIFIER_STATUS_CONTEXT,
  extractProjectPathPolicy,
  handleProjectWorkerEvent,
  publishGoalVerificationCommitStatus
} from "../server/ProjectLifecycle.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import {
  mapConvexProjectDoc,
  TeamProjectStore
} from "../server/TeamProjectStore.ts"
import type { GoalVerificationReport } from "@openagents/shared/goal-verification.ts"
import {
  evaluatePathScopePolicy,
  hasActivePathScopePolicy,
  matchPathGlob,
  normalizeRepoRelativePath
} from "@openagents/shared/path-scope-policy.ts"

const TestConfect = TestConfect_.TestConfect<typeof confectSchema>()

const confectModules: Record<string, () => Promise<unknown>> = {
  ...import.meta.glob([
    "../../convex/**/*.ts",
    "../../convex/**/*.js",
    "!../../convex/**/*.*.*"
  ]),
  "../../convex/_generated/api.js": async () => ({})
}

const makeConfectTestLayer = () =>
  TestConfect_.layer(confectSchema, convexSchema, confectModules)

const aliceIdentity = {
  subject: "acct_alice_guardrails",
  issuer: "https://openagents.com",
  email: "alice@openagents.com",
  sid: "sid_alice_guardrails",
  trust: "L2",
  orgId: "org_openagents"
}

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

const PSIONIC_POLICY = {
  allowedPathGlobs: ["psionic/**", "coax/lib/gpu/**"],
  forbiddenPathGlobs: ["apps/**", "src/client/**"]
} as const

describe("Path-Scope Policy Evaluator (src/shared/path-scope-policy.ts)", () => {
  it("normalizeRepoRelativePath cleans ./ prefixes and rejects traversal, absolute, backslash, and NUL inputs", () => {
    expect(normalizeRepoRelativePath("psionic/lib/ir/sym.coax")).toBe("psionic/lib/ir/sym.coax")
    expect(normalizeRepoRelativePath("./psionic/lib/ir/sym.coax")).toBe("psionic/lib/ir/sym.coax")
    expect(normalizeRepoRelativePath("././psionic/./lib//ir/sym.coax")).toBe("psionic/lib/ir/sym.coax")
    expect(normalizeRepoRelativePath(".github/workflows/ci.yml")).toBe(".github/workflows/ci.yml")
    expect(normalizeRepoRelativePath("psionic/.env.example")).toBe("psionic/.env.example")

    expect(normalizeRepoRelativePath("")).toBeNull()
    expect(normalizeRepoRelativePath("   ")).toBeNull()
    expect(normalizeRepoRelativePath(".")).toBeNull()
    expect(normalizeRepoRelativePath("./")).toBeNull()
    expect(normalizeRepoRelativePath("..")).toBeNull()
    expect(normalizeRepoRelativePath("../etc/passwd")).toBeNull()
    expect(normalizeRepoRelativePath("psionic/../apps/openagents-ios/Foo.swift")).toBeNull()
    expect(normalizeRepoRelativePath("psionic/lib/..")).toBeNull()
    expect(normalizeRepoRelativePath("/etc/passwd")).toBeNull()
    expect(normalizeRepoRelativePath(" /psionic/a.coax")).toBeNull()
    expect(normalizeRepoRelativePath("psionic\\lib\\ir.coax")).toBeNull()
    expect(normalizeRepoRelativePath("psionic/\0evil.coax")).toBeNull()
    expect(normalizeRepoRelativePath("psionic/foo\nbar.coax")).toBeNull()
  })

  it("matchPathGlob supports exact paths, *, **, ?, and dotfiles reliably", () => {
    // Exact paths
    expect(matchPathGlob("package.json", "package.json")).toBe(true)
    expect(matchPathGlob("sub/package.json", "package.json")).toBe(false)

    // Single-segment * and ?
    expect(matchPathGlob("psionic/sym.coax", "psionic/*.coax")).toBe(true)
    expect(matchPathGlob("psionic/lib/sym.coax", "psionic/*.coax")).toBe(false)
    expect(matchPathGlob("src/a.ts", "src/?.ts")).toBe(true)
    expect(matchPathGlob("src/ab.ts", "src/?.ts")).toBe(false)

    // Recursive **
    expect(matchPathGlob("psionic/a.coax", "psionic/**")).toBe(true)
    expect(matchPathGlob("psionic/lib/ir/sym.coax", "psionic/**")).toBe(true)
    expect(matchPathGlob("psionic/.hidden", "psionic/**")).toBe(true)
    expect(matchPathGlob("psionic", "psionic/**")).toBe(false)
    expect(matchPathGlob("psionic_other/a.coax", "psionic/**")).toBe(false)

    // Leading & middle ** matching zero or more directories
    expect(matchPathGlob("Cargo.toml", "**/Cargo.toml")).toBe(true)
    expect(matchPathGlob("crates/core/Cargo.toml", "**/Cargo.toml")).toBe(true)
    expect(matchPathGlob("src/test.ts", "src/**/test.ts")).toBe(true)
    expect(matchPathGlob("src/a/b/test.ts", "src/**/test.ts")).toBe(true)
    expect(matchPathGlob("src/a/b/foo.test.ts", "src/**/*.test.ts")).toBe(true)
    expect(matchPathGlob("any/deep/file.txt", "**")).toBe(true)

    // Invalid paths never match
    expect(matchPathGlob("../psionic/a.coax", "psionic/**")).toBe(false)
    expect(matchPathGlob("/psionic/a.coax", "psionic/**")).toBe(false)
  })

  it("evaluatePathScopePolicy enforces Psionic allow + forbid rules, traversal rejection, and empty policies", () => {
    // Clean Psionic PR
    const pass = evaluatePathScopePolicy(
      ["psionic/lib/ir/sym.coax", "./psionic/INVARIANTS.md", "coax/lib/gpu/cuda.coax"],
      PSIONIC_POLICY
    )
    expect(pass.ok).toBe(true)
    expect(pass.violations).toEqual([])
    expect(pass.summary).toContain("3 files checked")

    // Forbidden file + outside-allowed file + traversal attempt
    const fail = evaluatePathScopePolicy(
      [
        "psionic/lib/ir/sym.coax",
        "apps/openagents-ios/Foo.swift",
        "README.md",
        "psionic/../apps/secret.swift"
      ],
      PSIONIC_POLICY
    )
    expect(fail.ok).toBe(false)
    expect(fail.violations).toEqual([
      {
        file: "apps/openagents-ios/Foo.swift",
        reason: "forbidden_glob",
        matchedGlob: "apps/**"
      },
      {
        file: "README.md",
        reason: "outside_allowed_globs"
      },
      {
        file: "psionic/../apps/secret.swift",
        reason: "invalid_path"
      }
    ])
    expect(fail.summary).toContain("apps/openagents-ios/Foo.swift")
    expect(fail.summary).toContain("README.md")
    expect(fail.summary).toContain("psionic/../apps/secret.swift")

    // Forbidden takes precedence over broad allow
    const forbiddenBeatsAllow = evaluatePathScopePolicy(["apps/.env"], {
      allowedPathGlobs: ["**"],
      forbiddenPathGlobs: ["apps/**"]
    })
    expect(forbiddenBeatsAllow.ok).toBe(false)
    expect(forbiddenBeatsAllow.violations[0]).toEqual({
      file: "apps/.env",
      reason: "forbidden_glob",
      matchedGlob: "apps/**"
    })

    // Empty / undefined policy allows all valid repo-relative paths, still blocks traversal
    expect(hasActivePathScopePolicy({})).toBe(false)
    expect(hasActivePathScopePolicy({ allowedPathGlobs: ["  "], forbiddenPathGlobs: [] })).toBe(false)
    expect(hasActivePathScopePolicy(PSIONIC_POLICY)).toBe(true)

    const emptyOk = evaluatePathScopePolicy(["README.md", "apps/openagents-ios/Foo.swift"], {})
    expect(emptyOk.ok).toBe(true)
    expect(emptyOk.violations).toEqual([])

    const emptyInvalid = evaluatePathScopePolicy(["../escape.txt"], {})
    expect(emptyInvalid.ok).toBe(false)
    expect(emptyInvalid.violations).toEqual([{ file: "../escape.txt", reason: "invalid_path" }])
  })
})

describe("GitHubPrService Commit Status Publisher & Pre-Merge Path-Scope Policy", () => {
  it.effect("publishCommitStatus calls exact GitHub REST URL with auth header and 140-char truncation", () =>
    Effect.gen(function*() {
      const requests: Array<{
        readonly url: string
        readonly method: string
        readonly auth: string | null
        readonly body: Record<string, unknown>
      }> = []

      const svc = GitHubPrService.make({
        fetchImpl: async (input, init) => {
          const headers = new Headers(init?.headers)
          requests.push({
            url: String(input),
            method: init?.method ?? "GET",
            auth: headers.get("authorization"),
            body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
          })
          return makeJsonResponse(
            {
              id: 9001,
              state: "success",
              context: "openagents/verify",
              description: "truncated",
              target_url: "https://openagents.com/projects/prj_psionic",
              url: "https://api.github.com/repos/OpenAgentsInc/openagents/statuses/a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2"
            },
            201
          )
        }
      })

      const sha = "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2"
      const longDescription = `Verification passed across all units:\n${"x".repeat(220)}`
      expect(truncateCommitStatusDescription(longDescription).length).toBe(140)
      expect(isValidCommitSha(sha)).toBe(true)
      expect(isValidCommitSha("not-hex-sha")).toBe(false)

      const result = yield* svc.publishCommitStatus("ghp_verifier_token_123", {
        repoSlug: "OpenAgentsInc/openagents",
        sha,
        state: "success",
        context: "openagents/verify",
        description: longDescription,
        targetUrl: "https://openagents.com/projects/prj_psionic"
      })

      expect(requests).toHaveLength(1)
      expect(requests[0]!.method).toBe("POST")
      expect(requests[0]!.url).toBe(
        `https://api.github.com/repos/OpenAgentsInc/openagents/statuses/${sha}`
      )
      expect(requests[0]!.auth).toBe("Bearer ghp_verifier_token_123")
      expect(requests[0]!.body["state"]).toBe("success")
      expect(requests[0]!.body["context"]).toBe("openagents/verify")
      expect(requests[0]!.body["target_url"]).toBe("https://openagents.com/projects/prj_psionic")
      const sentDesc = String(requests[0]!.body["description"] ?? "")
      expect(sentDesc.length).toBeLessThanOrEqual(140)
      expect(sentDesc.endsWith("…")).toBe(true)
      expect(sentDesc.includes("\n")).toBe(false)

      expect(result.id).toBe(9001)
      expect(result.sha).toBe(sha)
      expect(result.state).toBe("success")
      expect(result.context).toBe("openagents/verify")
      expect(result.targetUrl).toBe("https://openagents.com/projects/prj_psionic")
    })
  )

  it.effect("publishCommitStatus rejects invalid SHAs before touching the network", () =>
    Effect.gen(function*() {
      let fetchCalls = 0
      const svc = GitHubPrService.make({
        fetchImpl: async () => {
          fetchCalls += 1
          return makeJsonResponse({}, 201)
        }
      })

      for (const badSha of ["", "abc", "zzzzzzzz", "../pulls/1", "deadbeef;rm"]) {
        const exit = yield* Effect.exit(
          svc.publishCommitStatus("ghp_token", {
            repoSlug: "OpenAgentsInc/openagents",
            sha: badSha,
            state: "failure",
            context: "openagents/verify",
            description: "Failed"
          })
        )
        expect(Exit.isFailure(exit)).toBe(true)
        if (Exit.isFailure(exit)) {
          const err = exit.cause.reasons[0]
          expect(err?._tag).toBe("Fail")
          if (err && err._tag === "Fail") {
            expect(err.error).toBeInstanceOf(GitHubPrError)
            expect((err.error as GitHubPrError).code).toBe("validation")
            expect((err.error as GitHubPrError).status).toBe(400)
          }
        }
      }
      expect(fetchCalls).toBe(0)
    })
  )

  it.effect("listPullRequestFiles paginates up to 3 pages and captures previous_filename on renames", () =>
    Effect.gen(function*() {
      const requestedUrls: Array<string> = []
      const svc = GitHubPrService.make({
        fetchImpl: async (input) => {
          const url = String(input)
          requestedUrls.push(url)
          if (!url.includes("&page=")) {
            return makeJsonResponse(
              Array.from({ length: 100 }, (_, i) => ({ filename: `psionic/p1_${i}.coax` }))
            )
          }
          if (url.includes("&page=2")) {
            return makeJsonResponse(
              Array.from({ length: 100 }, (_, i) => ({ filename: `psionic/p2_${i}.coax` }))
            )
          }
          return makeJsonResponse([
            {
              filename: "psionic/moved.coax",
              previous_filename: "apps/openagents-ios/Old.swift",
              status: "renamed"
            }
          ])
        }
      })

      const files = yield* svc.listPullRequestFiles("ghp_token", {
        repoSlug: "OpenAgentsInc/openagents",
        prNumber: 14155
      })

      expect(requestedUrls).toEqual([
        "https://api.github.com/repos/OpenAgentsInc/openagents/pulls/14155/files?per_page=100",
        "https://api.github.com/repos/OpenAgentsInc/openagents/pulls/14155/files?per_page=100&page=2",
        "https://api.github.com/repos/OpenAgentsInc/openagents/pulls/14155/files?per_page=100&page=3"
      ])
      expect(files).toHaveLength(202)
      expect(files).toContain("psionic/moved.coax")
      expect(files).toContain("apps/openagents-ios/Old.swift")
    })
  )

  it.effect("mergePullRequest blocks merge with HTTP 403 and never calls /merge when PR violates Psionic policy", () =>
    Effect.gen(function*() {
      const calls: Array<{ readonly method: string; readonly url: string }> = []
      const svc = GitHubPrService.make({
        fetchImpl: async (input, init) => {
          const url = String(input)
          const method = init?.method ?? "GET"
          calls.push({ method, url })
          if (url.endsWith("/pulls/77/files?per_page=100")) {
            return makeJsonResponse([
              { filename: "psionic/lib/ir/sym.coax" },
              { filename: "apps/openagents-ios/Foo.swift" }
            ])
          }
          throw new Error(`Unexpected GitHub call: ${method} ${url}`)
        }
      })

      const exit = yield* Effect.exit(
        svc.mergePullRequest("ghp_merge_token", {
          repoSlug: "OpenAgentsInc/openagents",
          prNumber: 77,
          allowedPathGlobs: PSIONIC_POLICY.allowedPathGlobs,
          forbiddenPathGlobs: PSIONIC_POLICY.forbiddenPathGlobs
        })
      )

      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isFailure(exit)) {
        const reason = exit.cause.reasons[0]
        expect(reason?._tag).toBe("Fail")
        if (reason && reason._tag === "Fail") {
          const err = reason.error as GitHubPrError
          expect(err).toBeInstanceOf(GitHubPrError)
          expect(err.status).toBe(403)
          expect(err.code).toBe("forbidden")
          expect(err.message).toContain("apps/openagents-ios/Foo.swift")
        }
      }

      // Must only inspect /files and NEVER hit /merge!
      expect(calls).toEqual([
        {
          method: "GET",
          url: "https://api.github.com/repos/OpenAgentsInc/openagents/pulls/77/files?per_page=100"
        }
      ])
    })
  )

  it.effect("mergePullRequest succeeds when PR only touches allowed psionic/lib/ir/sym.coax under Psionic policy", () =>
    Effect.gen(function*() {
      const calls: Array<{ readonly method: string; readonly url: string }> = []
      const svc = GitHubPrService.make({
        fetchImpl: async (input, init) => {
          const url = String(input)
          const method = init?.method ?? "GET"
          calls.push({ method, url })
          if (url.endsWith("/pulls/88/files?per_page=100")) {
            return makeJsonResponse([{ filename: "psionic/lib/ir/sym.coax" }])
          }
          if (method === "PUT" && url.endsWith("/pulls/88/merge")) {
            return makeJsonResponse({
              merged: true,
              sha: "deadbeef1234567890abcdef1234567890abcdef",
              message: "Pull Request successfully merged"
            })
          }
          throw new Error(`Unexpected GitHub call: ${method} ${url}`)
        }
      })

      const merged = yield* svc.mergePullRequest("ghp_merge_token", {
        repoSlug: "OpenAgentsInc/openagents",
        prNumber: 88,
        allowedPathGlobs: PSIONIC_POLICY.allowedPathGlobs,
        forbiddenPathGlobs: PSIONIC_POLICY.forbiddenPathGlobs
      })

      expect(merged.merged).toBe(true)
      expect(merged.sha).toBe("deadbeef1234567890abcdef1234567890abcdef")
      expect(calls).toEqual([
        {
          method: "GET",
          url: "https://api.github.com/repos/OpenAgentsInc/openagents/pulls/88/files?per_page=100"
        },
        {
          method: "PUT",
          url: "https://api.github.com/repos/OpenAgentsInc/openagents/pulls/88/merge"
        }
      ])
    })
  )
})

describe("ProjectLifecycle Goal Verification Commit Status Publishing", () => {
  const makeReport = (overrides?: Partial<GoalVerificationReport>): GoalVerificationReport => ({
    kind: "goal_verification_receipt",
    goalId: "goal_psionic_14155",
    iteration: 1,
    maxIterations: 3,
    status: "complete",
    objective: "Implement symbolic index simplification",
    stageA: {
      passed: true,
      checks: [
        {
          receiptId: "rcpt_git_1",
          kind: "git_state",
          label: "Git branch & remote push",
          passed: true,
          summary: "Branch pushed cleanly",
          headSha: "1111111111111111111111111111111111111111",
          remoteSha: "2222222222222222222222222222222222222222",
          pushed: true
        },
        {
          receiptId: "rcpt_cmd_1",
          kind: "verify_command",
          label: "psionic/check.sh",
          passed: true,
          summary: "All tests passed"
        }
      ],
      failureChecklist: [],
      durationMs: 1200,
      checkedAt: 1_760_000_000_000
    },
    failureChecklist: [],
    verifiedAt: 1_760_000_000_000,
    ...overrides
  })

  it.effect("handleProjectWorkerEvent publishes success & failure openagents/verify statuses with project targetUrl", () =>
    Effect.gen(function*() {
      const teamStore = TeamProjectStore.makeMemory()
      const workspaceStore = ProjectWorkspaceStore.makeMemory(teamStore)
      const ghStore = GitHubConnectionStore.makeMemory()
      yield* ghStore.save("acct_chris", {
        token: "ghp_chris_verifier_token",
        login: "AtlantisPleb",
        name: "Chris",
        email: "chris@openagents.com",
        scopes: ["repo"]
      })

      const project = yield* teamStore.upsertProject("acct_chris", {
        id: "prj_psionic_live",
        name: "Psionic",
        githubRepo: "OpenAgentsInc/openagents",
        allowedPathGlobs: [...PSIONIC_POLICY.allowedPathGlobs],
        forbiddenPathGlobs: [...PSIONIC_POLICY.forbiddenPathGlobs],
        maxFixIterationsPerPr: 3
      })
      expect(extractProjectPathPolicy(project)).toEqual({
        allowedPathGlobs: ["psionic/**", "coax/lib/gpu/**"],
        forbiddenPathGlobs: ["apps/**", "src/client/**"]
      })

      yield* workspaceStore.spawnThread("acct_chris", project.id, {
        externalId: "thr_psionic_14155",
        title: "Psionic #14155",
        branchName: "oa/psionic-14155"
      })

      const publishedPayloads: Array<{ readonly url: string; readonly body: Record<string, unknown> }> = []
      const ghPrService = GitHubPrService.make({
        githubConnectionStore: ghStore,
        fetchImpl: async (input, init) => {
          const url = String(input)
          const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
          publishedPayloads.push({ url, body })
          return makeJsonResponse(
            {
              id: publishedPayloads.length,
              state: body["state"],
              context: body["context"],
              description: body["description"],
              target_url: body["target_url"],
              url
            },
            201
          )
        }
      })

      // 1. Passing goal verification publishes `state: "success"` to Stage A remoteSha
      const passOutcome = yield* handleProjectWorkerEvent(
        { workspaceStore, gitHubPrService: ghPrService },
        {
          accountId: "acct_chris",
          projectId: project.id,
          conversationId: "thr_psionic_14155",
          event: { kind: "ended", ending: "finished", text: "Done!" },
          verificationReport: makeReport()
        }
      )

      expect(passOutcome.publishedCommitStatus).toBeDefined()
      expect(passOutcome.publishedCommitStatus?.state).toBe("success")
      expect(passOutcome.publishedCommitStatus?.context).toBe(DEFAULT_VERIFIER_STATUS_CONTEXT)
      expect(passOutcome.publishedCommitStatus?.sha).toBe("2222222222222222222222222222222222222222")
      expect(passOutcome.publishedCommitStatus?.targetUrl).toBe(
        `https://openagents.com/projects/${project.id}`
      )

      // 2. Failing goal verification publishes `state: "failure"`
      const failOutcome = yield* handleProjectWorkerEvent(
        { workspaceStore, gitHubPrService: ghPrService },
        {
          accountId: "acct_chris",
          projectId: project.id,
          conversationId: "thr_psionic_14155",
          event: { kind: "ended", ending: "finished", text: "Claimed done" },
          verificationReport: makeReport({
            status: "blocked",
            stageA: {
              passed: false,
              checks: [],
              failureChecklist: ["coax mutate found 2 surviving mutants"],
              durationMs: 500,
              checkedAt: 1_760_000_001_000
            },
            failureChecklist: ["coax mutate found 2 surviving mutants"]
          }),
          commitSha: "3333333333333333333333333333333333333333"
        }
      )

      expect(failOutcome.triageState).toBe("waiting_on_user")
      expect(failOutcome.publishedCommitStatus?.state).toBe("failure")
      expect(failOutcome.publishedCommitStatus?.sha).toBe("3333333333333333333333333333333333333333")
      expect(publishedPayloads).toHaveLength(2)
      expect(publishedPayloads[1]!.url).toBe(
        "https://api.github.com/repos/OpenAgentsInc/openagents/statuses/3333333333333333333333333333333333333333"
      )
      expect(publishedPayloads[1]!.body["context"]).toBe("openagents/verify")
      expect(publishedPayloads[1]!.body["state"]).toBe("failure")
      expect(String(publishedPayloads[1]!.body["description"])).toContain("surviving mutants")
      expect(publishedPayloads[1]!.body["target_url"]).toBe(
        `https://openagents.com/projects/${project.id}`
      )
    })
  )

  it.effect("publishGoalVerificationCommitStatus resolves headSha from tracked PR when report has no git_state SHA", () =>
    Effect.gen(function*() {
      const teamStore = TeamProjectStore.makeMemory()
      const workspaceStore = ProjectWorkspaceStore.makeMemory(teamStore)
      const project = yield* teamStore.upsertProject("acct_chris", {
        id: "prj_sync_sha",
        name: "Psionic",
        githubRepo: "OpenAgentsInc/openagents"
      })
      yield* workspaceStore.spawnThread("acct_chris", project.id, {
        externalId: "thr_pr_sha",
        title: "PR Head Sync",
        branchName: "oa/pr-sha"
      })
      yield* workspaceStore.upsertPullRequest("acct_chris", project.id, {
        conversationId: "thr_pr_sha",
        repoSlug: "OpenAgentsInc/openagents",
        prNumber: 912,
        title: "Add IR pass",
        url: "https://github.com/OpenAgentsInc/openagents/pull/912"
      })

      const prHeadSha = "4444444444444444444444444444444444444444"
      const ghPrService = GitHubPrService.make({
        fetchImpl: async (input, init) => {
          const url = String(input)
          if (url.endsWith("/pulls/912")) {
            return makeJsonResponse({
              number: 912,
              title: "Add IR pass",
              html_url: "https://github.com/OpenAgentsInc/openagents/pull/912",
              state: "open",
              head: { ref: "oa/pr-sha", sha: prHeadSha },
              base: { ref: "main" }
            })
          }
          if (url.includes("/pulls/912/reviews")) {
            return makeJsonResponse([])
          }
          if (url.includes("/check-runs")) {
            return makeJsonResponse({ check_runs: [] })
          }
          if (init?.method === "POST" && url.endsWith(`/statuses/${prHeadSha}`)) {
            const body = JSON.parse(String(init.body)) as Record<string, unknown>
            return makeJsonResponse(
              {
                id: 42,
                state: body["state"],
                context: body["context"],
                description: body["description"],
                target_url: body["target_url"],
                url
              },
              201
            )
          }
          throw new Error(`Unexpected fetch: ${init?.method ?? "GET"} ${url}`)
        }
      })

      const published = yield* publishGoalVerificationCommitStatus(
        { workspaceStore, gitHubPrService: ghPrService },
        {
          accountId: "acct_chris",
          projectId: project.id,
          conversationId: "thr_pr_sha",
          token: "ghp_explicit_token",
          report: makeReport({
            stageA: {
              passed: true,
              checks: [],
              failureChecklist: [],
              durationMs: 100,
              checkedAt: 1_760_000_000_000
            }
          })
        }
      )

      expect(published).not.toBeNull()
      expect(published?.sha).toBe(prHeadSha)
      expect(published?.state).toBe("success")
      expect(published?.context).toBe("openagents/verify")
    })
  )
})

describe("Project Guardrail Schema Fields (Confect + TeamProjectStore)", () => {
  it.layer(makeConfectTestLayer(), { buildPerTest: true })(
    "Confect projects upsert/get round-trips all autonomous guardrail fields and preserves backwards compatibility",
    (test) => {
      test.effect(
        "persists allowedPathGlobs, forbiddenPathGlobs, maxFixIterationsPerPr, maxThreadWallClockMs, maxThreadCostUsd, dailyBudgetUsd",
        () =>
          Effect.gen(function*() {
            const c = yield* TestConfect
            const alice = c.withIdentity(aliceIdentity)

            // 1. Create with all 6 autonomous guardrail fields
            const created = yield* alice.mutation(refs.public.projects.upsert, {
              name: "Psionic",
              githubRepo: "OpenAgentsInc/openagents",
              instructions: "Stay inside psionic/**",
              allowedPathGlobs: [" psionic/** ", "coax/lib/gpu/**"],
              forbiddenPathGlobs: ["apps/**", " src/client/** "],
              maxFixIterationsPerPr: 3,
              maxThreadWallClockMs: 1_500_000,
              maxThreadCostUsd: 3.5,
              dailyBudgetUsd: 25
            })

            expect(created.allowedPathGlobs).toEqual(["psionic/**", "coax/lib/gpu/**"])
            expect(created.forbiddenPathGlobs).toEqual(["apps/**", "src/client/**"])
            expect(created.maxFixIterationsPerPr).toBe(3)
            expect(created.maxThreadWallClockMs).toBe(1_500_000)
            expect(created.maxThreadCostUsd).toBe(3.5)
            expect(created.dailyBudgetUsd).toBe(25)

            // 2. Read back via get + mapConvexProjectDoc
            const loaded = yield* alice.query(refs.public.projects.get, {
              projectId: created.projectId
            })
            expect(loaded).not.toBeNull()
            expect(loaded?.allowedPathGlobs).toEqual(["psionic/**", "coax/lib/gpu/**"])
            expect(loaded?.forbiddenPathGlobs).toEqual(["apps/**", "src/client/**"])
            expect(loaded?.maxFixIterationsPerPr).toBe(3)
            expect(loaded?.maxThreadWallClockMs).toBe(1_500_000)
            expect(loaded?.maxThreadCostUsd).toBe(3.5)
            expect(loaded?.dailyBudgetUsd).toBe(25)

            const mapped = mapConvexProjectDoc(loaded!)
            expect(mapped.allowedPathGlobs).toEqual(["psionic/**", "coax/lib/gpu/**"])
            expect(mapped.forbiddenPathGlobs).toEqual(["apps/**", "src/client/**"])
            expect(mapped.maxFixIterationsPerPr).toBe(3)
            expect(mapped.maxThreadWallClockMs).toBe(1_500_000)
            expect(mapped.maxThreadCostUsd).toBe(3.5)
            expect(mapped.dailyBudgetUsd).toBe(25)

            // 3. Partial update preserves untouched guardrails and updates specified ones
            const updated = yield* alice.mutation(refs.public.projects.upsert, {
              projectId: created.projectId,
              name: "Psionic v2",
              githubRepo: "OpenAgentsInc/openagents",
              maxFixIterationsPerPr: 5,
              dailyBudgetUsd: 40.25
            })
            expect(updated.allowedPathGlobs).toEqual(["psionic/**", "coax/lib/gpu/**"])
            expect(updated.forbiddenPathGlobs).toEqual(["apps/**", "src/client/**"])
            expect(updated.maxFixIterationsPerPr).toBe(5)
            expect(updated.maxThreadWallClockMs).toBe(1_500_000)
            expect(updated.maxThreadCostUsd).toBe(3.5)
            expect(updated.dailyBudgetUsd).toBe(40.25)

            // 4. Legacy project without any guardrail fields still creates cleanly
            const legacy = yield* alice.mutation(refs.public.projects.upsert, {
              name: "Legacy Project",
              githubRepo: "OpenAgentsInc/openagents.com"
            })
            expect(legacy.allowedPathGlobs).toBeUndefined()
            expect(legacy.forbiddenPathGlobs).toBeUndefined()
            expect(legacy.maxFixIterationsPerPr).toBeUndefined()
            expect(legacy.maxThreadWallClockMs).toBeUndefined()
            expect(legacy.maxThreadCostUsd).toBeUndefined()
            expect(legacy.dailyBudgetUsd).toBeUndefined()
          })
      )
    }
  )

  it.effect("TeamProjectStore memory backend upserts and patches all guardrail fields cleanly", () =>
    Effect.gen(function*() {
      const store = TeamProjectStore.makeMemory()
      const created = yield* store.upsertProject("acct_mem", {
        name: "Psionic Memory",
        githubRepo: "OpenAgentsInc/openagents",
        allowedPathGlobs: ["psionic/**"],
        forbiddenPathGlobs: ["apps/**"],
        maxFixIterationsPerPr: 3,
        maxThreadWallClockMs: 1_500_000,
        maxThreadCostUsd: 3,
        dailyBudgetUsd: 20
      })

      expect(created.allowedPathGlobs).toEqual(["psionic/**"])
      expect(created.forbiddenPathGlobs).toEqual(["apps/**"])
      expect(created.maxFixIterationsPerPr).toBe(3)
      expect(created.maxThreadWallClockMs).toBe(1_500_000)
      expect(created.maxThreadCostUsd).toBe(3)
      expect(created.dailyBudgetUsd).toBe(20)

      const patched = yield* store.patchProject("acct_mem", created.id, {
        allowedPathGlobs: ["psionic/**", "coax/lib/gpu/**"],
        maxThreadCostUsd: 5
      })
      expect(patched.allowedPathGlobs).toEqual(["psionic/**", "coax/lib/gpu/**"])
      expect(patched.forbiddenPathGlobs).toEqual(["apps/**"])
      expect(patched.maxFixIterationsPerPr).toBe(3)
      expect(patched.maxThreadWallClockMs).toBe(1_500_000)
      expect(patched.maxThreadCostUsd).toBe(5)
      expect(patched.dailyBudgetUsd).toBe(20)

      // Ensure patching ONLY guardrail fields doesn't trigger archive-only fast path
      const patchedOnlyBudget = yield* store.patchProject("acct_mem", created.id, {
        dailyBudgetUsd: 50,
        archived: false
      })
      expect(patchedOnlyBudget.dailyBudgetUsd).toBe(50)
      expect(patchedOnlyBudget.archived).toBe(false)
    })
  )
})
