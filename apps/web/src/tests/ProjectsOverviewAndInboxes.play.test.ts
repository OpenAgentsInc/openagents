import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { Auth, signNativeAccessToken } from "../server/Auth.ts"
import { isProtectedChatPagePath } from "../server/chatAuthGuard.ts"
import { GitHubPrService } from "../server/GitHubPrService.ts"
import {
  IssueThreadLinkStore,
  IssueTrackerRegistry,
  makeGitHubIssueTracker,
  makeGitLabIssueTracker,
  makeJiraIssueTracker,
  makeLinearIssueTracker
} from "../server/issueTrackers/index.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { isValidRouteAuthScope } from "../server/routes/routeAuth.ts"
import {
  SOURCE_CONTROL_ROUTE_SPECS,
  SourceControlRoutes
} from "../server/routes/sourceControlRoutes.ts"
import {
  makeGitHubSourceControlDriver,
  makeGitLabSourceControlDriver,
  PullRequestReviewGuideService,
  SourceControlRegistry
} from "../server/sourceControl/index.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import type { InboxIssueEntry } from "@openagentsinc/shared/issue-trackers.ts"
import type { InboxPullRequestEntry } from "@openagentsinc/shared/source-control.ts"

const jsonRes = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  })

describe("P2 Cross-Project PR/Issues Inboxes", () => {
  it("exposes authenticated GET /api/inbox/pull-requests and GET /api/inbox/issues with cross-project aggregation, search, filtering, and sorting", async () => {
    // Route auth & chatAuthGuard coverage
    const prInboxSpec = SOURCE_CONTROL_ROUTE_SPECS.find(
      (s) => s.method === "GET" && s.path === "/api/inbox/pull-requests"
    )
    const issuesInboxSpec = SOURCE_CONTROL_ROUTE_SPECS.find(
      (s) => s.method === "GET" && s.path === "/api/inbox/issues"
    )
    expect(prInboxSpec?.authScope).toBe("authenticated")
    expect(issuesInboxSpec?.authScope).toBe("authenticated")
    expect(isValidRouteAuthScope(prInboxSpec!.authScope)).toBe(true)
    expect(isValidRouteAuthScope(issuesInboxSpec!.authScope)).toBe(true)
    expect(isProtectedChatPagePath("/pull-requests")).toBe(false)
    expect(isProtectedChatPagePath("/issues")).toBe(false)

    const TEST_SECRET = "test-secret-inbox-routes-c"
    const authLayer = Layer.succeed(
      Auth,
      Auth.make({
        mode: "required",
        sessionSecret: TEST_SECRET,
        apiTokens: new Map(),
        defaultDevAccount: "acct_dev"
      })
    )
    const teamStore = TeamProjectStore.makeMemory()
    const workspaceStore = ProjectWorkspaceStore.makeMemory(teamStore)
    const linkStore = IssueThreadLinkStore.makeMemory()

    const aliceTeam = await Effect.runPromise(
      teamStore.createTeam("acct_alice", { name: "Acme Platform" })
    )
    const projWeb = await Effect.runPromise(
      teamStore.upsertProject("acct_alice", { name: "Web App", githubRepo: "acme/web" })
    )
    const projCore = await Effect.runPromise(
      teamStore.upsertProject("acct_alice", {
        teamId: aliceTeam.id,
        name: "Core Engine",
        githubRepo: "acme/core"
      })
    )
    const projBob = await Effect.runPromise(
      teamStore.upsertProject("acct_bob", { name: "Bob Secret", githubRepo: "bob/secret" })
    )

    // Configure connectors so GitHub & Linear trackers resolve cleanly
    await Effect.runPromise(
      workspaceStore.toggleConnector("acct_alice", projWeb.id, "github", {
        enabled: true,
        name: "GitHub",
        category: "Engineering",
        description: "GitHub Issues",
        configJson: JSON.stringify({ token: "ghp_test", repo: "acme/web" })
      })
    )
    await Effect.runPromise(
      workspaceStore.toggleConnector("acct_alice", projCore.id, "linear", {
        enabled: true,
        name: "Linear",
        category: "Engineering",
        description: "Linear Issues",
        configJson: JSON.stringify({ token: "lin_api_test", scope: "ENG" })
      })
    )

    // Seed PRs across both Alice projects + Bob project
    await Effect.runPromise(
      workspaceStore.upsertPullRequest("acct_alice", projWeb.id, {
        conversationId: "conv_web_1",
        repoSlug: "acme/web",
        prNumber: 12,
        title: "Small CSS fix",
        url: "https://github.com/acme/web/pull/12",
        branchName: "fix/css",
        status: "open",
        additions: 10,
        deletions: 4,
        ciPassed: 2
      })
    )
    await Effect.runPromise(
      workspaceStore.upsertPullRequest("acct_alice", projCore.id, {
        conversationId: "conv_core_1",
        repoSlug: "acme/core",
        prNumber: 99,
        title: "Large parser refactor",
        url: "https://github.com/acme/core/pull/99",
        branchName: "refactor/parser",
        status: "approved",
        additions: 400,
        deletions: 120,
        ciPassed: 5
      })
    )
    await Effect.runPromise(
      workspaceStore.upsertPullRequest("acct_alice", projWeb.id, {
        conversationId: "conv_web_2",
        repoSlug: "acme/web",
        prNumber: 7,
        title: "Merged telemetry cleanup",
        url: "https://github.com/acme/web/pull/7",
        branchName: "chore/telemetry",
        status: "merged",
        additions: 5,
        deletions: 20,
        ciPassed: 3
      })
    )
    await Effect.runPromise(
      workspaceStore.upsertPullRequest("acct_bob", projBob.id, {
        conversationId: "conv_bob_1",
        repoSlug: "bob/secret",
        prNumber: 1,
        title: "Bob private PR",
        url: "https://github.com/bob/secret/pull/1",
        branchName: "feat/bob",
        status: "open",
        additions: 1,
        deletions: 1
      })
    )

    const ghFetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes("/repos/acme/web/issues")) {
        return jsonRes([
          {
            number: 44,
            title: "Fix Overview Hub horizontal clipping",
            html_url: "https://github.com/acme/web/issues/44",
            state: "open",
            created_at: "2026-11-28T09:00:00Z",
            updated_at: "2026-11-29T09:00:00Z",
            user: { login: "alice" },
            labels: [{ name: "bug" }],
            assignees: [],
            comments: 1
          }
        ])
      }
      return jsonRes([])
    }) as typeof fetch

    const linearFetch = (async () =>
      jsonRes({
        data: {
          issues: {
            nodes: [
              {
                id: "lin_88",
                identifier: "ENG-88",
                title: "Speed up sandbox boot",
                url: "https://linear.app/acme/issue/ENG-88",
                createdAt: "2026-11-28T08:00:00Z",
                updatedAt: "2026-11-29T12:00:00Z",
                completedAt: null,
                canceledAt: null,
                state: { name: "In Progress", type: "started" },
                creator: { name: "Bob", email: "bob@acme.dev" },
                assignee: null,
                labels: { nodes: [{ name: "perf" }] },
                comments: { nodes: [] },
                team: { key: "ENG" }
              }
            ],
            pageInfo: { hasNextPage: false, endCursor: null }
          }
        }
      })) as typeof fetch

    const appLayer = SourceControlRoutes.pipe(
      Layer.provide([
        authLayer,
        Layer.succeed(TeamProjectStore, teamStore),
        Layer.succeed(ProjectWorkspaceStore, workspaceStore),
        SourceControlRegistry.layerFromDrivers({
          github: makeGitHubSourceControlDriver({ githubPrService: GitHubPrService.make() }),
          gitlab: makeGitLabSourceControlDriver()
        }),
        IssueTrackerRegistry.layerFromTrackers({
          github: makeGitHubIssueTracker({ fetchImpl: ghFetch }),
          gitlab: makeGitLabIssueTracker(),
          linear: makeLinearIssueTracker({ fetchImpl: linearFetch }),
          jira: makeJiraIssueTracker()
        }),
        Layer.succeed(IssueThreadLinkStore, linkStore),
        PullRequestReviewGuideService.layerStandalone({ env: {} }),
        HttpServer.layerServices
      ])
    )

    const { handler, dispose } = HttpRouter.toWebHandler(appLayer)
    try {
      const aliceToken = signNativeAccessToken(
        { accountId: "acct_alice", kind: "person", label: "Alice", email: "alice@openagents.com" },
        TEST_SECRET
      )
      const aliceHeaders = { authorization: `Bearer ${aliceToken}` }

      // Unauthenticated rejected
      expect((await handler(new Request("http://localhost/api/inbox/pull-requests"))).status).toBe(401)
      expect((await handler(new Request("http://localhost/api/inbox/issues"))).status).toBe(401)

      // 1. Default open PRs across Alice's projects (excluding Bob's and excluding merged)
      const openPrRes = await handler(
        new Request("http://localhost/api/inbox/pull-requests?sort=largest", {
          headers: aliceHeaders
        })
      )
      expect(openPrRes.status).toBe(200)
      const openPrJson = (await openPrRes.json()) as {
        items: ReadonlyArray<InboxPullRequestEntry>
        projects: ReadonlyArray<{ id: string; name: string }>
        counts: { open: number; merged: number; closed: number; all: number }
      }
      expect(openPrJson.projects.map((p) => p.name).sort()).toEqual(["Core Engine", "Web App"])
      expect(openPrJson.counts).toEqual({ open: 2, merged: 1, closed: 0, all: 3 })
      // Sorted by largest diff: #99 (520 lines) before #12 (14 lines)
      expect(openPrJson.items.map((p) => p.prNumber)).toEqual([99, 12])

      // 2. Search qualifier repo:acme/web + state=all
      const repoFilteredRes = await handler(
        new Request("http://localhost/api/inbox/pull-requests?state=all&q=repo:acme/web&sort=smallest", {
          headers: aliceHeaders
        })
      )
      expect(repoFilteredRes.status).toBe(200)
      const repoFilteredJson = (await repoFilteredRes.json()) as {
        items: ReadonlyArray<InboxPullRequestEntry>
      }
      expect(repoFilteredJson.items.map((p) => p.prNumber)).toEqual([12, 7])

      // 3. Project filter
      const projectFilteredRes = await handler(
        new Request(`http://localhost/api/inbox/pull-requests?state=all&projectId=${projCore.id}`, {
          headers: aliceHeaders
        })
      )
      const projectFilteredJson = (await projectFilteredRes.json()) as {
        items: ReadonlyArray<InboxPullRequestEntry>
      }
      expect(projectFilteredJson.items.map((p) => p.prNumber)).toEqual([99])

      // 4. Cross-project issues inbox aggregates GitHub + Linear across both projects
      const issuesRes = await handler(
        new Request("http://localhost/api/inbox/issues?status=open", {
          headers: aliceHeaders
        })
      )
      expect(issuesRes.status).toBe(200)
      const issuesJson = (await issuesRes.json()) as {
        items: ReadonlyArray<InboxIssueEntry>
        projects: ReadonlyArray<{ id: string; name: string }>
      }
      expect(issuesJson.projects).toHaveLength(2)
      expect(issuesJson.items.map((i) => i.issue.displayKey)).toEqual(["ENG-88", "#44"])

      // 5. Tracker & query filter on /api/inbox/issues
      const linearOnlyRes = await handler(
        new Request("http://localhost/api/inbox/issues?tracker=linear&q=sandbox", {
          headers: aliceHeaders
        })
      )
      const linearOnlyJson = (await linearOnlyRes.json()) as {
        items: ReadonlyArray<InboxIssueEntry>
      }
      expect(linearOnlyJson.items.map((i) => i.issue.displayKey)).toEqual(["ENG-88"])
    } finally {
      await dispose()
    }
  })
})
