import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import {
  detectSourceControlProvider,
  extractGitLabMrUrls,
  parseGitLabRepoSlug
} from "@openagentsinc/shared/source-control.ts"
import type { ProjectPullRequest } from "@openagentsinc/shared/teams-projects.ts"
import { GitHubPrService } from "../server/GitHubPrService.ts"
import { GitHubWebhookStateStore } from "../server/GitHubWebhookService.ts"
import {
  makeGitHubSourceControlDriver,
  makeGitLabSourceControlDriver,
  parseGitLabWebhookEvent,
  processGitLabWebhookEvent,
  SourceControlRegistry,
  verifyGitLabWebhookToken
} from "../server/sourceControl/index.ts"

const jsonRes = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  })

const samplePr = (overrides?: Partial<ProjectPullRequest>): ProjectPullRequest => ({
  id: "pr_1",
  projectId: "prj_1",
  conversationId: "conv_1",
  repoSlug: "acme/platform/web",
  prNumber: 42,
  title: "Add multi-forge support",
  url: "https://gitlab.com/acme/platform/web/-/merge_requests/42",
  branchName: "feat/multi-forge",
  status: "open",
  additions: 120,
  deletions: 18,
  ciPassed: 2,
  ciInProgress: 0,
  ciFailed: 0,
  autoFixCi: true,
  autoMerge: true,
  createdAtMs: 1000,
  updatedAtMs: 2000,
  ...overrides
})

describe("Multi-Forge SourceControlDriver (GitHub + GitLab) & GitLab Webhooks (#37)", () => {
  it("parses GitLab slugs (nested subgroups, self-hosted, SSH) and detects forge accurately", () => {
    expect(parseGitLabRepoSlug("acme/platform/web")).toEqual({
      host: "gitlab.com",
      projectPath: "acme/platform/web",
      namespace: "acme/platform",
      project: "web"
    })
    expect(parseGitLabRepoSlug("git@git.internal.example:team/sub/service.git")).toEqual({
      host: "git.internal.example",
      projectPath: "team/sub/service",
      namespace: "team/sub",
      project: "service"
    })
    expect(parseGitLabRepoSlug("https://github.com/OpenAgentsInc/openagents.com")).toBeNull()

    const extracted = extractGitLabMrUrls(
      "Opened https://gitlab.com/acme/platform/web/-/merge_requests/42 and https://gitlab.com/acme/platform/web/-/merge_requests/42 again!"
    )
    expect(extracted).toHaveLength(1)
    expect(extracted[0]).toMatchObject({
      host: "gitlab.com",
      repoSlug: "acme/platform/web",
      mrNumber: 42
    })

    expect(detectSourceControlProvider({ repoSlug: "acme/platform/web" })).toBe("gitlab")
    expect(
      detectSourceControlProvider({ url: "https://gitlab.example.com/a/b/-/merge_requests/7" })
    ).toBe("gitlab")
    expect(
      detectSourceControlProvider({ url: "https://github.com/OpenAgentsInc/openagents.com/pull/37" })
    ).toBe("github")
  })

  it.effect(
    "GitHub SourceControlDriver supports detail/diff/reviews/threads/reviewers/labels and preserves path-scope 403 guard + openagents/verify commit status",
    () =>
      Effect.gen(function*() {
        const calls: Array<{ method: string; url: string; body?: unknown }> = []
        let mergePutCalled = false

        const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input)
          const method = (init?.method ?? "GET").toUpperCase()
          const parsedBody =
            typeof init?.body === "string" && init.body.length > 0
              ? JSON.parse(init.body)
              : undefined
          calls.push({ method, url, body: parsedBody })

          if (method === "GET" && url.endsWith("/repos/acme/app/pulls/12")) {
            return jsonRes({
              number: 12,
              title: "Harden auth middleware",
              body: "Ensures strict tenant checks.",
              html_url: "https://github.com/acme/app/pull/12",
              state: "open",
              draft: false,
              merged: false,
              mergeable: true,
              mergeable_state: "clean",
              additions: 45,
              deletions: 10,
              created_at: "2026-11-28T10:00:00Z",
              updated_at: "2026-11-28T11:00:00Z",
              user: { login: "alice" },
              head: { ref: "feat/auth", sha: "a1b2c3d4e5f6012" },
              base: { ref: "main" },
              labels: [{ name: "security", color: "111111" }],
              requested_reviewers: [{ login: "bob" }]
            })
          }
          if (method === "GET" && url.includes("/pulls/12/files")) {
            return jsonRes([
              {
                filename: "src/server/auth.ts",
                status: "modified",
                additions: 30,
                deletions: 5,
                patch: "@@ -10,3 +10,5 @@\n const ok = true\n+const strict = true\n+return strict"
              },
              {
                filename: "infra/secrets.env",
                status: "modified",
                additions: 15,
                deletions: 5,
                patch: "@@ -1,1 +1,2 @@\n FOO=1\n+BAR=2"
              }
            ])
          }
          if (method === "GET" && url.includes("/commits/a1b2c3d4e5f6012/check-runs")) {
            return jsonRes({
              check_runs: [
                {
                  id: 101,
                  name: "openagents/verify",
                  status: "completed",
                  conclusion: "success",
                  html_url: "https://github.com/acme/app/runs/101"
                }
              ]
            })
          }
          if (method === "GET" && url.includes("/commits/a1b2c3d4e5f6012/status")) {
            return jsonRes({ statuses: [] })
          }
          if (method === "GET" && url.includes("/pulls/12/commits")) {
            return jsonRes([
              {
                sha: "a1b2c3d4e5f6012",
                commit: {
                  message: "Enforce tenant boundary",
                  author: { name: "Alice", date: "2026-11-28T10:30:00Z" }
                },
                author: { login: "alice" }
              }
            ])
          }
          if (method === "GET" && url.includes("/issues/12/comments")) {
            return jsonRes([
              {
                id: 501,
                body: "Looks close!",
                created_at: "2026-11-28T10:45:00Z",
                user: { login: "bob" }
              }
            ])
          }
          if (method === "GET" && url.includes("/pulls/12/reviews")) {
            return jsonRes([
              {
                id: 601,
                state: "COMMENTED",
                body: "Checking edge cases.",
                submitted_at: "2026-11-28T10:50:00Z",
                user: { login: "bob" }
              }
            ])
          }
          if (method === "GET" && url.includes("/pulls/12/comments")) {
            return jsonRes([
              {
                id: 701,
                path: "src/server/auth.ts",
                line: 11,
                side: "RIGHT",
                body: "Consider checking expiry too.",
                created_at: "2026-11-28T10:52:00Z",
                user: { login: "bob" }
              }
            ])
          }
          if (method === "POST" && url.endsWith("/pulls/12/reviews")) {
            return jsonRes({ id: 901, state: "APPROVED" }, 200)
          }
          if (method === "POST" && url.endsWith("/issues/12/comments")) {
            return jsonRes({ id: 902, html_url: "https://github.com/acme/app/pull/12#issuecomment-902" }, 201)
          }
          if (method === "POST" && url.endsWith("/pulls/12/comments/701/replies")) {
            return jsonRes({ id: 903, html_url: "https://github.com/acme/app/pull/12#discussion_r903" }, 201)
          }
          if (method === "POST" && url.endsWith("/pulls/12/requested_reviewers")) {
            return jsonRes({ requested_reviewers: [{ login: "bob" }, { login: "carol" }] })
          }
          if (method === "PUT" && url.endsWith("/issues/12/labels")) {
            return jsonRes([{ name: "security" }, { name: "ready" }])
          }
          if (method === "POST" && url.endsWith("/statuses/a1b2c3d4e5f6012")) {
            return jsonRes({
              id: 888,
              context: "openagents/verify",
              state: "success",
              description: "pnpm verify green",
              target_url: "https://openagents.com/runs/1"
            }, 201)
          }
          if (method === "PUT" && url.endsWith("/pulls/12/merge")) {
            mergePutCalled = true
            return jsonRes({ merged: true, sha: "merge_sha_12", message: "Merged" })
          }
          return jsonRes({ message: `Unhandled ${method} ${url}` }, 404)
        }) as typeof fetch

        const ghPrService = GitHubPrService.make({ fetchImpl: mockFetch })
        const driver = makeGitHubSourceControlDriver({
          githubPrService: ghPrService,
          fetchImpl: mockFetch
        })

        const detail = yield* driver.getPullRequestDetail("gh_tok", {
          repoSlug: "acme/app",
          prNumber: 12
        })
        expect(detail.provider).toBe("github")
        expect(detail.files).toHaveLength(2)
        expect(detail.reviewThreads).toHaveLength(1)
        expect(detail.reviewThreads[0]?.path).toBe("src/server/auth.ts")
        expect(detail.checks[0]?.name).toBe("openagents/verify")

        const rev = yield* driver.submitReview("gh_tok", {
          repoSlug: "acme/app",
          prNumber: 12,
          verdict: "approve",
          body: "LGTM",
          comments: [{ path: "src/server/auth.ts", line: 11, side: "new", body: "Nice guard." }]
        })
        expect(rev.verdict).toBe("approve")
        expect(rev.commentCount).toBe(1)

        const reply = yield* driver.replyToReviewThread("gh_tok", {
          repoSlug: "acme/app",
          prNumber: 12,
          threadId: "701",
          body: "Added expiry check."
        })
        expect(reply.id).toBe("903")

        const reviewers = yield* driver.updateReviewers("gh_tok", {
          repoSlug: "acme/app",
          prNumber: 12,
          add: ["carol"]
        })
        expect(reviewers.reviewers).toContain("carol")

        const labels = yield* driver.updateLabels("gh_tok", {
          repoSlug: "acme/app",
          prNumber: 12,
          labels: ["security", "ready"]
        })
        expect(labels.labels).toEqual(["security", "ready"])

        const commitStatus = yield* driver.publishCommitStatus("gh_tok", {
          repoSlug: "acme/app",
          sha: "a1b2c3d4e5f6012",
          state: "success",
          context: "openagents/verify",
          description: "pnpm verify green"
        })
        expect(commitStatus.context).toBe("openagents/verify")
        expect(commitStatus.state).toBe("success")

        // Path-scope 403 guard MUST block merge when infra/secrets.env matches forbiddenPathGlobs
        const blocked = yield* driver
          .mergePullRequest("gh_tok", {
            repoSlug: "acme/app",
            prNumber: 12,
            forbiddenPathGlobs: ["infra/**"]
          })
          .pipe(Effect.flip)
        expect(blocked.status).toBe(403)
        expect(blocked.code).toBe("forbidden")
        expect(mergePutCalled).toBe(false)

        // Allowed policy succeeds
        const merged = yield* driver.mergePullRequest("gh_tok", {
          repoSlug: "acme/app",
          prNumber: 12,
          allowedPathGlobs: ["src/**", "infra/**"]
        })
        expect(merged.merged).toBe(true)
        expect(mergePutCalled).toBe(true)
        expect(calls.length).toBeGreaterThan(8)
      })
  )

  it.effect(
    "GitLab SourceControlDriver handles nested subgroups, diffs, inline discussions, pipeline checks, openagents/verify status, and fail-closed path-scope 403 guard",
    () =>
      Effect.gen(function*() {
        let mergeCalled = false
        let postedDiscussionBody: Record<string, unknown> | null = null
        let resolvedFlag: boolean | null = null

        const encodedSlug = encodeURIComponent("acme/platform/web")

        const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input)
          const method = (init?.method ?? "GET").toUpperCase()
          const body =
            typeof init?.body === "string" && init.body.length > 0
              ? (JSON.parse(init.body) as Record<string, unknown>)
              : undefined

          expect(url).toContain(`/api/v4/projects/${encodedSlug}`)

          if (method === "GET" && url.endsWith(`/projects/${encodedSlug}/merge_requests/42`)) {
            return jsonRes({
              iid: 42,
              title: "Add GitLab driver",
              description: "Full GitLab MR review parity.",
              web_url: "https://gitlab.com/acme/platform/web/-/merge_requests/42",
              state: "opened",
              draft: false,
              source_branch: "feat/gitlab",
              target_branch: "main",
              sha: "f0e1d2c3b4a5042",
              diff_refs: {
                base_sha: "11111111aaaaaaa",
                head_sha: "f0e1d2c3b4a5042",
                start_sha: "22222222bbbbbbb"
              },
              merge_status: "can_be_merged",
              detailed_merge_status: "mergeable",
              labels: ["source-control"],
              author: { username: "alice", name: "Alice" },
              reviewers: [{ id: 7, username: "bob", name: "Bob" }],
              head_pipeline: { id: 9001, status: "running" },
              created_at: "2026-11-28T10:00:00Z",
              updated_at: "2026-11-28T12:00:00Z"
            })
          }
          if (method === "GET" && url.includes("/merge_requests/42/diffs")) {
            return jsonRes([
              {
                old_path: "src/gitlab.ts",
                new_path: "src/gitlab.ts",
                new_file: false,
                deleted_file: false,
                renamed_file: false,
                diff: "@@ -1,2 +1,4 @@\n export const a = 1\n+export const b = 2\n+export const c = 3"
              },
              {
                old_path: ".env.production",
                new_path: ".env.production",
                new_file: true,
                deleted_file: false,
                renamed_file: false,
                diff: "@@ -0,0 +1,1 @@\n+SECRET=1"
              }
            ])
          }
          if (method === "GET" && url.includes("/pipelines/9001/jobs")) {
            return jsonRes([
              { id: 1, name: "unit-tests", status: "success", web_url: "https://gitlab.com/jobs/1" },
              { id: 2, name: "lint", status: "failed", allow_failure: false, web_url: "https://gitlab.com/jobs/2" }
            ])
          }
          if (method === "GET" && url.includes("/merge_requests/42/approvals")) {
            return jsonRes({
              approved_by: [{ user: { username: "bob" } }]
            })
          }
          if (method === "GET" && url.includes("/merge_requests/42/commits")) {
            return jsonRes([
              {
                id: "f0e1d2c3b4a5042",
                title: "Implement GitLab MR API",
                message: "Implement GitLab MR API",
                author_name: "Alice",
                committed_date: "2026-11-28T11:30:00Z"
              }
            ])
          }
          if (method === "GET" && url.includes("/merge_requests/42/discussions")) {
            return jsonRes([
              {
                id: "disc_1",
                notes: [
                  {
                    id: 301,
                    body: "Great modularization!",
                    author: { username: "bob" },
                    created_at: "2026-11-28T11:45:00Z",
                    resolvable: true,
                    resolved: false,
                    position: {
                      new_path: "src/gitlab.ts",
                      new_line: 2
                    }
                  }
                ]
              }
            ])
          }
          if (method === "POST" && url.endsWith("/merge_requests/42/approve")) {
            return jsonRes({ approved: true })
          }
          if (method === "POST" && url.endsWith("/merge_requests/42/discussions")) {
            postedDiscussionBody = body ?? null
            return jsonRes({ id: "disc_new_2" }, 201)
          }
          if (method === "POST" && url.endsWith("/merge_requests/42/notes")) {
            return jsonRes({ id: 401 }, 201)
          }
          if (method === "POST" && url.endsWith("/merge_requests/42/discussions/disc_1/notes")) {
            return jsonRes({ id: 402 }, 201)
          }
          if (method === "PUT" && url.endsWith("/merge_requests/42/discussions/disc_1")) {
            resolvedFlag = Boolean(body?.["resolved"])
            return jsonRes({ id: "disc_1", notes: [{ resolved: resolvedFlag }] })
          }
          if (method === "POST" && url.endsWith(`/projects/${encodedSlug}/statuses/f0e1d2c3b4a5042`)) {
            return jsonRes({
              id: 777,
              name: body?.["name"],
              status: body?.["state"],
              description: body?.["description"],
              target_url: body?.["target_url"] ?? null
            }, 201)
          }
          if (method === "PUT" && url.endsWith("/merge_requests/42/merge")) {
            mergeCalled = true
            return jsonRes({ merge_commit_sha: "gl_merged_sha", title: "Add GitLab driver" })
          }
          return jsonRes({ message: `Unhandled ${method} ${url}` }, 404)
        }) as typeof fetch

        const driver = makeGitLabSourceControlDriver({ fetchImpl: mockFetch })

        const detail = yield* driver.getPullRequestDetail("glpat_test", {
          repoSlug: "acme/platform/web",
          prNumber: 42
        })
        expect(detail.provider).toBe("gitlab")
        expect(detail.files).toHaveLength(2)
        expect(detail.ciPassed).toBe(1)
        expect(detail.ciFailed).toBe(1)
        expect(detail.approvedByLogins).toEqual(["bob"])
        expect(detail.reviewThreads).toHaveLength(1)
        expect(detail.reviewThreads[0]?.id).toBe("disc_1")
        expect(detail.reviewThreads[0]?.line).toBe(2)

        const rev = yield* driver.submitReview("glpat_test", {
          repoSlug: "acme/platform/web",
          prNumber: 42,
          verdict: "approve",
          body: "Ship it!",
          comments: [{ path: "src/gitlab.ts", line: 3, side: "new", body: "Check null case." }]
        })
        expect(rev.verdict).toBe("approve")
        expect(rev.commentCount).toBe(1)
        expect(postedDiscussionBody).not.toBeNull()
        const pos = (postedDiscussionBody as unknown as Record<string, unknown> | null)?.[
          "position"
        ] as Record<string, unknown> | undefined
        expect(pos?.["new_line"]).toBe(3)

        const resolved = yield* driver.setReviewThreadResolution("glpat_test", {
          repoSlug: "acme/platform/web",
          prNumber: 42,
          threadId: "disc_1",
          resolved: true
        })
        expect(resolved.resolved).toBe(true)
        expect(resolvedFlag).toBe(true)

        const status = yield* driver.publishCommitStatus("glpat_test", {
          repoSlug: "acme/platform/web",
          sha: "f0e1d2c3b4a5042",
          state: "success",
          context: "openagents/verify",
          description: "All checks green"
        })
        expect(status.context).toBe("openagents/verify")
        expect(status.state).toBe("success")

        // Fail-closed path-scope 403 guard on GitLab MR merge
        const forbidden = yield* driver
          .mergePullRequest("glpat_test", {
            repoSlug: "acme/platform/web",
            prNumber: 42,
            forbiddenPathGlobs: [".env*"]
          })
          .pipe(Effect.flip)
        expect(forbidden.status).toBe(403)
        expect(forbidden.code).toBe("forbidden")
        expect(mergeCalled).toBe(false)

        // Allowed merge passes
        const merged = yield* driver.mergePullRequest("glpat_test", {
          repoSlug: "acme/platform/web",
          prNumber: 42,
          allowedPathGlobs: ["src/**", ".env*"]
        })
        expect(merged.merged).toBe(true)
        expect(mergeCalled).toBe(true)

        // SourceControlRegistry routes dynamically by forge
        const registry = SourceControlRegistry.make({
          github: makeGitHubSourceControlDriver({ githubPrService: GitHubPrService.make() }),
          gitlab: driver
        })
        expect(registry.resolveDriver({ repoSlug: "acme/platform/web" }).kind).toBe("gitlab")
        expect(registry.resolveDriver({ repoSlug: "OpenAgentsInc/openagents.com" }).kind).toBe("github")
      })
  )

  it.effect(
    "GitLabWebhookService verifies X-Gitlab-Token in constant time, deduplicates deliveries, dispatches CI auto-fix with circuit breaker, and auto-merges",
    () =>
      Effect.gen(function*() {
        expect(verifyGitLabWebhookToken({ tokenHeader: "sec_123", secret: "sec_123" })).toBe(true)
        expect(verifyGitLabWebhookToken({ tokenHeader: "sec_bad", secret: "sec_123" })).toBe(false)
        expect(verifyGitLabWebhookToken({ tokenHeader: undefined, secret: "sec_123" })).toBe(false)

        const stateStore = GitHubWebhookStateStore.makeMemory()
        let trackedPr = samplePr()
        const dispatchedPrompts: Array<string> = []
        const threadStateUpdates: Array<{ triageState: string; blockedQuestion?: string | null }> = []
        let autoMergeCount = 0

        const deps = {
          stateStore,
          findTrackedPullRequests: () =>
            Effect.succeed([{ pr: trackedPr, ownerAccountId: "acct_alice" }]),
          updatePullRequest: () => Effect.succeed(trackedPr),
          dispatchThreadTurn: ({ prompt }: { prompt: string }) =>
            Effect.sync(() => {
              dispatchedPrompts.push(prompt)
            }),
          tryAutoMergePr: () =>
            Effect.sync(() => {
              autoMergeCount += 1
              return { merged: true }
            }),
          resolveMaxFixIterationsPerPr: () => Effect.succeed(1),
          updateThreadState: (patch: { triageState: string; blockedQuestion?: string | null }) =>
            Effect.sync(() => {
              threadStateUpdates.push(patch)
            })
        }

        const failedPipeline = parseGitLabWebhookEvent("Pipeline Hook", {
          object_kind: "pipeline",
          project: { path_with_namespace: "acme/platform/web" },
          object_attributes: { status: "failed", ref: "feat/multi-forge", sha: "sha_fail_1" },
          merge_request: { iid: 42, source_branch: "feat/multi-forge" },
          builds: [{ name: "vitest", status: "failed", allow_failure: false }]
        })
        expect(failedPipeline.kind).toBe("pipeline")

        // First failed pipeline triggers CI auto-fix turn
        const first = yield* processGitLabWebhookEvent(failedPipeline, deps, {
          deliveryId: "gl-deliv-1",
          stateStore
        })
        expect(first.duplicate).toBe(false)
        expect(dispatchedPrompts).toHaveLength(1)
        expect(dispatchedPrompts[0]).toContain("vitest")

        // Duplicate delivery ID is skipped
        const dup = yield* processGitLabWebhookEvent(failedPipeline, deps, {
          deliveryId: "gl-deliv-1",
          stateStore
        })
        expect(dup.duplicate).toBe(true)
        expect(dispatchedPrompts).toHaveLength(1)

        // Second failed pipeline exceeds maxFixIterations=1 -> trips circuit breaker -> moves thread to waiting_on_user
        const secondFail = parseGitLabWebhookEvent("Pipeline Hook", {
          object_kind: "pipeline",
          project: { path_with_namespace: "acme/platform/web" },
          object_attributes: { status: "failed", ref: "feat/multi-forge", sha: "sha_fail_2" },
          merge_request: { iid: 42, source_branch: "feat/multi-forge" },
          builds: [{ name: "vitest", status: "failed", allow_failure: false }]
        })
        yield* processGitLabWebhookEvent(secondFail, deps, {
          deliveryId: "gl-deliv-2",
          stateStore
        })
        expect(dispatchedPrompts).toHaveLength(1)
        expect(threadStateUpdates.some((u) => u.triageState === "waiting_on_user")).toBe(true)

        // Passing pipeline triggers auto-merge when PR is approved + autoMerge enabled
        trackedPr = { ...trackedPr, status: "approved" }
        const passPipeline = parseGitLabWebhookEvent("Pipeline Hook", {
          object_kind: "pipeline",
          project: { path_with_namespace: "acme/platform/web" },
          object_attributes: { status: "success", ref: "feat/multi-forge", sha: "sha_pass_3" },
          merge_request: { iid: 42, source_branch: "feat/multi-forge" },
          builds: [{ name: "vitest", status: "success", allow_failure: false }]
        })
        yield* processGitLabWebhookEvent(passPipeline, deps, {
          deliveryId: "gl-deliv-3",
          stateStore
        })
        expect(autoMergeCount).toBe(1)
      })
  )
})
