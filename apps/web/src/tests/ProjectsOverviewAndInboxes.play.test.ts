// @vitest-environment happy-dom
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Stream } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { SessionCommandsNoop } from "../client/commands/SessionCommands.ts"
import { ProjectWorkspacePage } from "../client/pages/ProjectWorkspacePage.ts"
import { ProviderAccountsQuery } from "../client/queries/ProviderAccountQueries.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import { SourceControlQueriesSsr } from "../client/queries/SourceControlQueries.ts"
import {
  DesktopHostsQuery,
  ProjectMcpStateQuery,
  ProjectWorkflowsQuery,
  ProjectWorkspaceQuery
} from "../client/queries/WorkspaceQueries.ts"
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
import { ENABLE_WEB_EXTENDED_WORKSPACE_UI } from "@openagentsinc/shared/workspace-flags.ts"
import type { InboxIssueEntry } from "@openagentsinc/shared/issue-trackers.ts"
import type { InboxPullRequestEntry } from "@openagentsinc/shared/source-control.ts"
import type { ProjectRecord, ProjectWorkspaceBundle } from "@openagentsinc/shared/teams-projects.ts"

const textOf = (node: TestHost.TestNode): string => {
  if (node._tag === "Text") return node.text
  if (node._tag !== "Element") return ""
  return node.children.map(textOf).join("")
}

const classOf = (node: TestHost.TestNode): string =>
  node._tag === "Element" ? (node.attrs["class"] ?? "") : ""

const findByClassToken = (
  node: TestHost.TestNode,
  token: string
): TestHost.TestNode | null => {
  if (node._tag !== "Element") return null
  const cls = node.attrs["class"] ?? ""
  if (cls.split(/\s+/).includes(token)) return node
  for (const child of node.children) {
    const found = findByClassToken(child, token)
    if (found) return found
  }
  return null
}

const firstElementChild = (node: TestHost.TestNode): TestHost.TestNode | null => {
  if (node._tag !== "Element") return null
  for (const child of node.children) {
    if (child._tag === "Element") return child
  }
  return null
}

const jsonRes = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  })

const makeProjectRecord = (id: string, name: string, repo: string): ProjectRecord => ({
  id,
  accountId: "acct_alice",
  teamId: null,
  name,
  slug: name.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
  description: `${name} workspace`,
  githubRepo: repo,
  repos: [{ slug: repo }],
  instructions: "",
  coordinatorConversationId: `coord_${id}`,
  defaultEnvironmentId: null,
  defaultModel: null,
  defaultTools: [],
  visibility: "private",
  pinned: false,
  archived: false,
  createdByAccountId: "acct_alice",
  createdAtMs: 1000,
  updatedAtMs: 2000
})

const sampleProjects: ReadonlyArray<ProjectRecord> = [
  makeProjectRecord("prj_web", "Web App", "acme/web"),
  makeProjectRecord("prj_core", "Core Engine", "acme/core")
]

describe("P0 Projects Overview Hub Overflow Fix & P2 Cross-Project PR/Issues Inboxes", () => {
  it.effect(
    "ProjectWorkspacePage Overview Hub isolates tab horizontal scroll and keeps all 6 tab panels non-overflowing",
    () =>
      Effect.gen(function*() {
        const workspaceBundle: ProjectWorkspaceBundle = {
          project: sampleProjects[0]!,
          coordinatorConversationId: "coord_prj_web",
          threads: [],
          pullRequests: [
            {
              id: "pr_101",
              projectId: "prj_web",
              conversationId: "conv_101",
              repoSlug: "acme/web",
              prNumber: 101,
              title: "Fix Overview Hub tab horizontal clipping",
              url: "https://github.com/acme/web/pull/101",
              branchName: "fix/overview-clipping",
              status: "open",
              additions: 120,
              deletions: 40,
              ciPassed: 3,
              ciInProgress: 0,
              ciFailed: 0,
              autoFixCi: true,
              autoMerge: false,
              createdAtMs: 1000,
              updatedAtMs: 5000
            }
          ],
          libraryItems: [],
          routines: [
            {
              id: "rtn_1",
              projectId: "prj_web",
              name: "Nightly Multi-Provider Architecture Audit",
              scheduleLabel: "Daily at 2:00 AM",
              cronExpression: "0 2 * * *",
              timezone: "UTC",
              prompt: "Check flaky tests and review PR queue",
              enabled: true,
              lastRunAtMs: null,
              nextRunAtMs: null,
              lastStatus: "idle",
              lastSpawnedConversationId: null,
              createdAtMs: 1000,
              updatedAtMs: 1000
            }
          ],
          connectors: [],
          activity: [],
          usage: {
            totalThreads: 0,
            workingThreads: 0,
            waitingThreads: 0,
            reviewThreads: 0,
            resolvedThreads: 0,
            openPrs: 1,
            mergedPrs: 0,
            artifactCount: 0,
            activeRoutines: 1,
            connectedServices: 0,
            totalTurns: 0
          }
        }

        const testLayer = Layer.mergeAll(
          TestHost.layer(),
          SessionCommandsNoop,
          SourceControlQueriesSsr,
          ProviderAccountsQuery.layerSsr,
          DesktopHostsQuery.layerSsr,
          ProjectMcpStateQuery.layerSsr,
          ProjectWorkflowsQuery.layerSsr,
          SessionStream.toLayer(() =>
            Stream.succeed({
              sessionId: "coord_prj_web",
              seq: 1,
              status: "ready" as const,
              activeTurn: 0,
              title: "Coordinator",
              cwd: "/workspace/web",
              model: "claude-sonnet-4-5",
              messages: [],
              pendingPermit: null,
              todos: [],
              stats: null,
              lastError: null,
              workerPid: null
            })
          ),
          ProjectWorkspaceQuery.toLayer(() => Stream.succeed({ workspace: workspaceBundle }))
        )

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(ProjectWorkspacePage, {
            projectId: "prj_web",
            environments: [],
            cachedRepos: ["acme/web"],
            defaultModel: "claude-sonnet-4-5",
            defaultEffort: "medium",
            overviewOpen: true,
            settingsOpen: false,
            signedIn: true,
            authChecked: true
          })

          // Verify outer Overview pane prevents horizontal clipping
          yield* play.expect(Locator.testId("project-overview-pane")).toExist()
          const aside = play.root.get(Locator.testId("project-overview-pane"))
          expect(classOf(aside)).toContain("min-w-0")
          expect(classOf(aside)).toContain("overflow-x-hidden")

          // Verify compact tab strip isolates overflow-x-auto and labels match compact 6-tab bar
          yield* play.expect(Locator.testId("project-overview-tabs")).toExist()
          const tabsRoot = play.root.get(Locator.testId("project-overview-tabs"))
          expect(tabsRoot._tag === "Element" ? tabsRoot.attrs["data-size"] : "").toBe("xs")
          expect(classOf(tabsRoot)).toContain("min-w-0")
          const tabList = findByClassToken(tabsRoot, "oa-tabs-list")
          expect(tabList).not.toBeNull()
          // One tab needs no strip; with more, the strip scrolls on its own.
          if (ENABLE_WEB_EXTENDED_WORKSPACE_UI) {
            expect(classOf(tabList!)).toContain("overflow-x-auto")
            expect(classOf(tabList!)).toContain("min-w-0")
            expect(classOf(tabList!)).toContain("max-w-full")
          } else {
            expect(classOf(tabList!)).toContain("hidden")
          }

          const tabOrder = ENABLE_WEB_EXTENDED_WORKSPACE_UI
            ? (["threads", "prs", "issues", "library", "routines", "connectors"] as const)
            : (["threads"] as const)
          if (ENABLE_WEB_EXTENDED_WORKSPACE_UI) {
            yield* play.expect(Locator.testId("tab-prs")).toExist()
            expect(textOf(play.root.get(Locator.testId("tab-prs")))).toContain("PRs")
          } else {
            yield* play.expect(Locator.testId("tab-prs")).toBeAbsent()
            yield* play.expect(Locator.testId("tab-issues")).toBeAbsent()
          }

          for (const tabValue of tabOrder) {
            yield* play.click(Locator.testId(`tab-${tabValue}`))
            yield* play.expect(Locator.testId(`tabpanel-${tabValue}`)).toExist()
            const panel = play.root.get(Locator.testId(`tabpanel-${tabValue}`))
            expect(classOf(panel)).toContain("min-w-0")
            expect(classOf(panel)).toContain("w-full")
            expect(classOf(panel)).toContain("overflow-x-hidden")
            expect(classOf(panel)).toContain("overflow-y-auto")
            const inner = firstElementChild(panel)
            expect(inner).not.toBeNull()
            expect(classOf(inner!)).toContain("min-w-0")
            expect(classOf(inner!)).toContain("w-full")
          }

          if (ENABLE_WEB_EXTENDED_WORKSPACE_UI) {
            // Verify Workflows and Issues panels render complete unclipped headings
            yield* play.click(Locator.testId("tab-routines"))
            yield* play.expect(Locator.text("No workflow runs yet")).toExist()
            yield* play.expect(Locator.text("Nightly Multi-Provider Architecture Audit")).toExist()

            yield* play.click(Locator.testId("tab-issues"))
            yield* play.expect(Locator.testId("issues-inbox-pane")).toExist()
          }

          // Mobile layout: single-row scrollable inline thread strip when overview is closed
          const mobileBundleWithThreads: ProjectWorkspaceBundle = {
            ...workspaceBundle,
            threads: [
              {
                conversationId: "conv_mobile_1",
                projectId: "prj_web",
                teamId: "tm_acme",
                title: "Splicebots Worlds Architecture Deep Dive",
                branchName: "feat/worlds",
                executionTarget: "cloud",
                desktopHostId: null,
                triageState: "working",
                triageSummary: "Running",
                blockedQuestion: null,
                progressDone: 1,
                progressTotal: 3,
                model: "claude-sonnet-4-5",
                effort: "medium",
                artifactCount: 0,
                unread: true,
                snoozedUntilMs: null,
                prs: [],
                createdAtMs: 1000,
                updatedAtMs: 5000
              },
              {
                conversationId: "conv_mobile_2",
                projectId: "prj_web",
                teamId: "tm_acme",
                title: "General Chat",
                branchName: "main",
                executionTarget: "cloud",
                desktopHostId: null,
                triageState: "idle",
                triageSummary: "Ready",
                blockedQuestion: null,
                progressDone: 0,
                progressTotal: 0,
                model: "claude-sonnet-4-5",
                effort: "medium",
                artifactCount: 0,
                unread: false,
                snoozedUntilMs: null,
                prs: [],
                createdAtMs: 1000,
                updatedAtMs: 4000
              }
            ]
          }
          const mobileThreadLayer = Layer.mergeAll(
            testLayer,
            ProjectWorkspaceQuery.toLayer(() => Stream.succeed({ workspace: mobileBundleWithThreads }))
          )
          yield* Effect.gen(function*() {
            const mobileChatPlay = yield* HtmlPlay.make(ProjectWorkspacePage, {
              projectId: "prj_web",
              environments: [],
              cachedRepos: ["acme/web"],
              defaultModel: "claude-sonnet-4-5",
              defaultEffort: "medium",
              overviewOpen: false,
              settingsOpen: false,
              isMobile: true,
              signedIn: true,
              authChecked: true
            })
            yield* mobileChatPlay.expect(Locator.testId("project-coordinator-pane")).toExist()
            yield* mobileChatPlay.expect(Locator.testId("project-overview-pane")).toBeAbsent()
            yield* mobileChatPlay.expect(Locator.testId("coordinator-inline-strip")).toExist()
            const strip = mobileChatPlay.root.get(Locator.testId("coordinator-inline-strip"))
            expect(classOf(strip)).toContain("flex-nowrap")
            expect(classOf(strip)).toContain("overflow-x-auto")
          }).pipe(Effect.scoped, Effect.provide(mobileThreadLayer))

          // Mobile layout: full-width Overview sheet with close button when overview is open
          const mobileOverviewPlay = yield* HtmlPlay.make(ProjectWorkspacePage, {
            projectId: "prj_web",
            environments: [],
            cachedRepos: ["acme/web"],
            defaultModel: "claude-sonnet-4-5",
            defaultEffort: "medium",
            overviewOpen: true,
            settingsOpen: false,
            isMobile: true,
            signedIn: true,
            authChecked: true
          })
          yield* mobileOverviewPlay.expect(Locator.testId("project-coordinator-pane")).toBeAbsent()
          yield* mobileOverviewPlay.expect(Locator.testId("project-overview-pane")).toExist()
          yield* mobileOverviewPlay.expect(Locator.testId("overview-close-mobile-btn")).toExist()
          yield* mobileOverviewPlay.expect(Locator.testId("overview-expand-btn")).toBeAbsent()
          const mobileAside = mobileOverviewPlay.root.get(Locator.testId("project-overview-pane"))
          expect(classOf(mobileAside)).toContain("flex-1")
          expect(classOf(mobileAside)).not.toContain("max-w-[30rem]")
        }).pipe(Effect.scoped, Effect.provide(testLayer))
      })
  )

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
    expect(isProtectedChatPagePath("/pull-requests")).toBe(true)
    expect(isProtectedChatPagePath("/issues")).toBe(true)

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
