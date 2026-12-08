// @vitest-environment happy-dom
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { afterEach, beforeEach } from "vitest"
import { setWebExtendedWorkspaceUiForTests } from "@openagentsinc/shared/workspace-flags.ts"
import { Effect, Layer, Stream } from "effect"
import { SessionCommandsNoop } from "../client/commands/SessionCommands.ts"
import { WorkOnIssueCommand, WorkOnItemAck } from "../client/commands/SourceControlCommands.ts"
import { ProjectWorkspacePage } from "../client/pages/ProjectWorkspacePage.ts"
import { ProviderAccountsQuery } from "../client/queries/ProviderAccountQueries.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import {
  ProjectIssuesQuery,
  ProjectPrDetailQuery,
  ProjectPrReviewGuideQuery,
  SourceControlQueriesSsr
} from "../client/queries/SourceControlQueries.ts"
import {
  DesktopHostsQuery,
  ProjectMcpStateQuery,
  ProjectWorkflowsQuery,
  ProjectWorkspaceQuery
} from "../client/queries/WorkspaceQueries.ts"
import type { IssueSummary } from "@openagentsinc/shared/issue-trackers.ts"
import type { PullRequestDetail, PullRequestReviewGuideResult } from "@openagentsinc/shared/source-control.ts"
import type { ProjectWorkspaceBundle } from "@openagentsinc/shared/teams-projects.ts"

const samplePrDetail: PullRequestDetail = {
  provider: "gitlab",
  host: "gitlab.com",
  repoSlug: "acme/platform/web",
  prNumber: 42,
  title: "Add multi-forge review pane and AI guide",
  body: "Implements **Summary**, **Timeline**, **Code**, and **Guide** tabs.",
  url: "https://gitlab.com/acme/platform/web/-/merge_requests/42",
  status: "open",
  draft: false,
  author: { login: "alice" },
  headBranch: "feat/review-pane",
  baseBranch: "main",
  headSha: "sha_gl_4200",
  additions: 14,
  deletions: 2,
  mergeable: true,
  mergeableState: "mergeable",
  labels: [{ name: "ui" }],
  reviewers: [{ login: "bob" }],
  checks: [
    { id: "c1", name: "pnpm check", status: "success", url: "https://gitlab.com/jobs/1" },
    { id: "c2", name: "vitest", status: "failure", url: "https://gitlab.com/jobs/2" }
  ],
  commits: [
    {
      oid: "sha_gl_4200",
      message: "Wire 4-tab PR review pane",
      author: { login: "alice" },
      committedAt: "2026-11-28T11:00:00Z"
    }
  ],
  comments: [
    {
      id: "cm_1",
      kind: "comment",
      author: { login: "bob" },
      body: "Initial pass looks super clean.",
      createdAt: "2026-11-28T11:15:00Z"
    }
  ],
  reviewThreads: [
    {
      id: "thr_1",
      path: "src/server/auth.ts",
      line: 11,
      side: "new",
      isResolved: false,
      isOutdated: false,
      comments: [
        {
          id: "rc_1",
          kind: "review_comment",
          author: { login: "bob" },
          body: "Should we reject expired tokens here?",
          createdAt: "2026-11-28T11:20:00Z",
          path: "src/server/auth.ts",
          line: 11,
          side: "new"
        }
      ]
    }
  ],
  files: [
    {
      path: "src/server/auth.ts",
      status: "modified",
      additions: 4,
      deletions: 1,
      patch: [
        "@@ -10,3 +10,5 @@",
        " export const verify = (tok: string) => {",
        "-  return tok.length > 0",
        "+  const trimmed = tok.trim()",
        "+  return trimmed.length > 0",
        " }"
      ].join("\n")
    },
    {
      path: "src/tests/auth.test.ts",
      status: "added",
      additions: 10,
      deletions: 0,
      patch: "@@ -0,0 +1,2 @@\n+import { expect } from 'vitest'\n+expect(true).toBe(true)"
    }
  ],
  ciPassed: 1,
  ciInProgress: 0,
  ciFailed: 1,
  approvedByLogins: [],
  changesRequestedByLogins: [],
  createdAt: "2026-11-28T10:00:00Z",
  updatedAt: "2026-11-28T11:30:00Z"
}

const sampleReviewGuide: PullRequestReviewGuideResult = {
  guide: {
    provider: "gitlab",
    repoSlug: "acme/platform/web",
    prNumber: 42,
    headSha: "sha_gl_4200",
    generatedAt: "2026-11-28T11:35:00Z",
    modelProvider: "anthropic",
    model: "claude-sonnet-4-5",
    overview: "Starts with auth token validation before covering test assertions.",
    stops: [
      {
        title: "Auth verification guard",
        summary: "Trims whitespace before accepting bearer tokens.",
        attention: {
          kind: "risk",
          note: "Check constant-time comparison and expiry checks."
        },
        excerpts: [
          {
            path: "src/server/auth.ts",
            side: "new",
            start: 10,
            end: 13,
            caption: "Token trim guard"
          }
        ],
        files: [],
        notes: [
          {
            path: "src/server/auth.ts",
            line: 11,
            title: "Whitespace guard",
            body: "Prevents blank whitespace tokens from passing."
          }
        ],
        questions: ["Should expired tokens return 401 with an explicit reason code?"]
      },
      {
        title: "Unit tests",
        summary: "Adds basic verification coverage.",
        attention: null,
        excerpts: [],
        files: [{ path: "src/tests/auth.test.ts", note: "added (+10/-0)" }],
        notes: [],
        questions: []
      }
    ]
  },
  stale: false,
  currentHeadSha: "sha_gl_4200"
}

const sampleIssues: ReadonlyArray<IssueSummary> = [
  {
    tracker: "linear",
    host: "linear.app",
    scope: "ENG",
    key: "ENG-104",
    displayKey: "ENG-104",
    title: "Ship inline PR review comments",
    url: "https://linear.app/acme/issue/ENG-104",
    author: { login: "alice" },
    state: { category: "open", name: "In Progress" },
    createdAt: "2026-11-28T09:00:00Z",
    updatedAt: "2026-11-28T11:00:00Z",
    closedAt: null,
    assignees: [{ login: "bob" }],
    labels: [{ name: "frontend" }],
    commentCount: 2,
    linkedThreads: []
  },
  {
    tracker: "jira",
    host: "acme.atlassian.net",
    scope: "OPS",
    key: "OPS-42",
    displayKey: "OPS-42",
    title: "Add Jira ADF roundtrip tests",
    url: "https://acme.atlassian.net/browse/OPS-42",
    author: { login: "carol" },
    state: { category: "open", name: "To Do" },
    createdAt: "2026-11-28T08:00:00Z",
    updatedAt: "2026-11-28T10:30:00Z",
    closedAt: null,
    assignees: [],
    labels: [{ name: "jira" }],
    commentCount: 1,
    linkedThreads: [
      {
        projectId: "prj_1",
        conversationId: "conv_existing_1",
        title: "OPS-42: ADF work",
        linkedAtMs: 1000
      }
    ]
  }
]

describe("ProjectWorkspacePage Source Control simplified right pane (Play) (#37)", () => {
  beforeEach(() => setWebExtendedWorkspaceUiForTests(true))
  afterEach(() => setWebExtendedWorkspaceUiForTests(null))
  it.effect(
    "renders simplified 2-tab ProjectWorkspacePage with source control queries wired",
    () =>
      Effect.gen(function*() {
        const workOnIssueCalls: Array<{ tracker: string; key: string }> = []
        const workspaceBundle: ProjectWorkspaceBundle = {
          project: {
            id: "prj_wp43",
            accountId: "acct_alice",
            teamId: null,
            name: "Multi-Forge Workspace",
            slug: "multi-forge-workspace",
            description: "Project testing PR review & unified issues",
            githubRepo: "acme/platform/web",
            repos: [{ slug: "acme/platform/web", ref: "main" }],
            instructions: "",
            coordinatorConversationId: "coord_wp43",
            defaultEnvironmentId: null,
            defaultModel: "claude-sonnet-4-5",
            defaultTools: [],
            visibility: "private",
            pinned: false,
            archived: false,
            createdByAccountId: "acct_alice",
            createdAtMs: 1000,
            updatedAtMs: 2000
          },
          coordinatorConversationId: "coord_wp43",
          threads: [],
          pullRequests: [
            {
              id: "pr_gl_42",
              projectId: "prj_wp43",
              conversationId: "coord_wp43",
              repoSlug: "acme/platform/web",
              prNumber: 42,
              title: "Add multi-forge review pane and AI guide",
              url: "https://gitlab.com/acme/platform/web/-/merge_requests/42",
              branchName: "feat/review-pane",
              status: "open",
              additions: 14,
              deletions: 2,
              ciPassed: 1,
              ciInProgress: 0,
              ciFailed: 1,
              autoFixCi: true,
              autoMerge: false,
              createdAtMs: 1000,
              updatedAtMs: 2000
            }
          ],
          libraryItems: [],
          routines: [],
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
            activeRoutines: 0,
            connectedServices: 0,
            totalTurns: 0
          }
        }

        const baseLayer = Layer.mergeAll(
          TestHost.layer(),
          SessionCommandsNoop,
          SourceControlQueriesSsr,
          ProviderAccountsQuery.layerSsr,
          DesktopHostsQuery.layerSsr,
          ProjectMcpStateQuery.layerSsr,
          ProjectWorkflowsQuery.layerSsr,
          SessionStream.toLayer(() =>
            Stream.succeed({
              sessionId: "coord_wp43",
              seq: 1,
              status: "ready" as const,
              activeTurn: 0,
              title: "Coordinator",
              cwd: "/workspace/multi-forge",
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

        const overrides = Layer.mergeAll(
          ProjectPrDetailQuery.toLayer(() =>
            Effect.succeed({ detail: samplePrDetail, source: "live" as const })
          ),
          ProjectPrReviewGuideQuery.toLayer(() => Effect.succeed(sampleReviewGuide)),
          ProjectIssuesQuery.toLayer(() =>
            Effect.succeed({
              items: [...sampleIssues],
              nextCursor: null,
              trackers: [
                { tracker: "linear" as const, host: "linear.app", scope: "ENG", configured: true },
                { tracker: "jira" as const, host: "acme.atlassian.net", scope: "OPS", configured: true }
              ]
            })
          ),
          WorkOnIssueCommand.toLayer(({ tracker, key, displayKey, title }) => {
            workOnIssueCalls.push({ tracker, key })
            return Effect.succeed(
              WorkOnItemAck.Spawned({
                thread: {
                  conversationId: "conv_issue_spawned",
                  projectId: "prj_wp43",
                  teamId: null,
                  title: `${displayKey}: ${title}`,
                  branchName: "oa/eng-104",
                  executionTarget: "cloud",
                  desktopHostId: null,
                  triageState: "working",
                  triageSummary: `Working on ${displayKey}`,
                  blockedQuestion: null,
                  progressDone: 0,
                  progressTotal: 0,
                  model: "claude-sonnet-4-5",
                  effort: "medium",
                  artifactCount: 0,
                  unread: false,
                  prs: [],
                  createdAtMs: 3000,
                  updatedAtMs: 3000
                }
              })
            )
          })
        )

        const testLayer = Layer.merge(baseLayer, overrides)

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(ProjectWorkspacePage, {
            projectId: "prj_wp43",
            environments: [],
            cachedRepos: ["acme/platform/web"],
            defaultModel: "claude-sonnet-4-5",
            defaultEffort: "medium",
            overviewOpen: true,
            settingsOpen: false,
            signedIn: true,
            authChecked: true
          })

          // ProjectWorkspacePage renders the simplified 2-tab Darklit right pane (Context | Scheduled)
          yield* play.expect(Locator.testId("project-pane-header")).toExist()
          yield* play.expect(Locator.testId("project-tab-threads")).toBeAbsent()
          yield* play.expect(Locator.testId("project-tab-context")).toExist()
          yield* play.expect(Locator.testId("project-tab-scheduled")).toExist()
          yield* play.expect(Locator.testId("tab-prs")).toBeAbsent()
          yield* play.expect(Locator.testId("tab-issues")).toBeAbsent()
          yield* play.click(Locator.testId("project-tab-context"))
          yield* play.expect(Locator.testId("project-context-tab")).toExist()
          expect(workOnIssueCalls).toEqual([])
        }).pipe(Effect.scoped, Effect.provide(testLayer))
      })
  )
})