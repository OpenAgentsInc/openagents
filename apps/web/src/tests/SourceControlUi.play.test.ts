// @vitest-environment happy-dom
import { UiSchema } from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { afterEach, beforeEach } from "vitest"
import { setWebExtendedWorkspaceUiForTests } from "@openagentsinc/shared/workspace-flags.ts"
import { Effect, Layer, Schema, Stream } from "effect"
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
import type { IssueDetail, IssueSummary } from "@openagentsinc/shared/issue-trackers.ts"
import type { PullRequestDetail, PullRequestReviewGuideResult } from "@openagentsinc/shared/source-control.ts"
import type { ProjectWorkspaceBundle } from "@openagentsinc/shared/teams-projects.ts"
import {
  IssuesInboxPane,
  PullRequestReviewPane
} from "@openagentsinc/ui/workbench"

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

const sampleIssueDetail: IssueDetail = {
  ...sampleIssues[1]!,
  body: "Ensure **Markdown** converts cleanly to Jira **ADF**.",
  states: [
    { category: "open", name: "To Do" },
    { category: "open", name: "In Progress" },
    { category: "closed", name: "Done" }
  ],
  comments: [
    {
      id: "jc_1",
      author: { login: "carol" },
      body: "Internal triage note for engineering.",
      createdAt: "2026-11-28T09:30:00Z",
      internal: true
    }
  ],
  events: [
    {
      id: "ev_1",
      kind: "state-changed",
      actor: { login: "carol" },
      createdAt: "2026-11-28T09:00:00Z",
      detail: "To Do"
    }
  ],
  linkedPullRequests: [
    {
      provider: "gitlab",
      repoSlug: "acme/platform/web",
      number: 42,
      title: "Add multi-forge review pane",
      url: "https://gitlab.com/acme/platform/web/-/merge_requests/42",
      state: "open"
    }
  ],
  supportsInternalComments: true
}

describe("Monochrome @effect/ui PullRequestReviewPane & IssuesInboxPane (Play + SSR) (#37)", () => {
  beforeEach(() => setWebExtendedWorkspaceUiForTests(true))
  afterEach(() => setWebExtendedWorkspaceUiForTests(null))
  it.effect(
    "drives PullRequestReviewPane across Summary, Timeline, Code (inline diff comment + draft review + thread reply/resolve), Guide (Look closely + stops), popovers, and Work on PR",
    () =>
      Effect.gen(function*() {
        const submittedReviews: Array<{ verdict: string; body: string; commentsCount: number }> = []
        const threadReplies: Array<{ threadId: string; body: string }> = []
        const resolvedToggles: Array<{ threadId: string; resolved: boolean }> = []
        const reviewerUpdates: Array<{ add: ReadonlyArray<string>; remove: ReadonlyArray<string> }> = []
        const labelUpdates: Array<ReadonlyArray<string>> = []
        let workOnPrCount = 0

        const PrHarnessMsg = UiSchema.TaggedEnum({
          GotReview: { verdict: Schema.String, body: Schema.String, count: Schema.Number },
          GotReply: { threadId: Schema.String, body: Schema.String },
          GotResolve: { threadId: Schema.String, resolved: Schema.Boolean },
          GotReviewers: { add: Schema.Array(Schema.String), remove: Schema.Array(Schema.String) },
          GotLabels: { labels: Schema.Array(Schema.String) },
          GotWorkOnPr: {}
        })

        const PrHarness = Html.component({
          name: "PrReviewPlayHarness",
          model: Schema.Struct({ tick: Schema.Number }),
          message: PrHarnessMsg,
          restore: false
        }).make({
          init: () => ({ tick: 0 }),
          update: {
            GotReview: ($, { verdict, body, count }) => {
              submittedReviews.push({ verdict, body, commentsCount: count })
              return $.evolve({ tick: (n) => n + 1 })
            },
            GotReply: ($, { threadId, body }) => {
              threadReplies.push({ threadId, body })
              return $.evolve({ tick: (n) => n + 1 })
            },
            GotResolve: ($, { threadId, resolved }) => {
              resolvedToggles.push({ threadId, resolved })
              return $.evolve({ tick: (n) => n + 1 })
            },
            GotReviewers: ($, { add, remove }) => {
              reviewerUpdates.push({ add, remove })
              return $.evolve({ tick: (n) => n + 1 })
            },
            GotLabels: ($, { labels }) => {
              labelUpdates.push(labels)
              return $.evolve({ tick: (n) => n + 1 })
            },
            GotWorkOnPr: ($) => {
              workOnPrCount += 1
              return $.evolve({ tick: (n) => n + 1 })
            }
          },
          view: (h) =>
            PullRequestReviewPane(h, {
              props: {
                detail: samplePrDetail,
                reviewGuide: sampleReviewGuide,
                availableReviewers: ["bob", "carol"],
                availableLabels: ["ui", "security"]
              },
              onEmit: {
                RequestedBack: () => undefined,
                RequestedMergePr: () => undefined,
                SubmittedComment: () => undefined,
                RequestedGenerateGuide: () => undefined,
                AskedAboutGuideStop: () => undefined,
                SubmittedReview: ({ verdict, body, comments }) =>
                  PrHarnessMsg.GotReview({ verdict, body, count: comments.length }),
                RepliedReviewThread: ({ threadId, body }) =>
                  PrHarnessMsg.GotReply({ threadId, body }),
                ToggledResolveThread: ({ threadId, resolved }) =>
                  PrHarnessMsg.GotResolve({ threadId, resolved }),
                UpdatedReviewers: ({ add, remove }) =>
                  PrHarnessMsg.GotReviewers({ add: [...add], remove: [...remove] }),
                UpdatedLabels: ({ labels }) =>
                  PrHarnessMsg.GotLabels({ labels: [...labels] }),
                RequestedWorkOnPr: () => PrHarnessMsg.GotWorkOnPr()
              }
            })
        })

        // SSR sanity check
        const rendered = yield* HtmlServer.renderToHtml(PullRequestReviewPane, {
          detail: samplePrDetail,
          reviewGuide: sampleReviewGuide,
          availableReviewers: ["bob", "carol"],
          availableLabels: ["ui", "security"]
        })
        expect(rendered.html).toContain("Add multi-forge review pane and AI guide")
        expect(rendered.html).toContain("Summary")
        expect(rendered.html).toContain("Timeline")
        expect(rendered.html).toContain("Code")
        expect(rendered.html).toContain("Guide")

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(PrHarness, {})

          // 1. Open Checks popover
          yield* play.click(Locator.testId("pr-checks-popover-trigger"))
          yield* play.expect(Locator.testId("pr-checks-popover-body")).toExist()

          // 2. Open Reviewer picker, select carol, apply
          yield* play.click(Locator.testId("pr-reviewer-picker-trigger"))
          yield* play.click(Locator.testId("reviewer-checkbox-carol"))
          yield* play.click(Locator.testId("pr-reviewer-apply-btn"))
          expect(reviewerUpdates).toHaveLength(1)
          expect(reviewerUpdates[0]?.add).toContain("carol")

          // 3. Open Label picker, select security, apply
          yield* play.click(Locator.testId("pr-label-picker-trigger"))
          yield* play.click(Locator.testId("label-checkbox-security"))
          yield* play.click(Locator.testId("pr-label-apply-btn"))
          expect(labelUpdates).toHaveLength(1)
          expect(labelUpdates[0]).toContain("security")

          // 4. Switch to Timeline tab
          yield* play.click(Locator.testId("tab-timeline"))
          yield* play.expect(Locator.testId("pr-timeline-panel")).toExist()

          // 5. Switch to Code tab: reply to thread, resolve thread, add inline comment, submit draft review
          yield* play.click(Locator.testId("tab-code"))
          yield* play.expect(Locator.testId("pr-code-panel")).toExist()

          yield* play.type(Locator.testId("review-thread-reply-input-thr_1"), "Done in latest commit")
          yield* play.click(Locator.testId("review-thread-reply-submit-thr_1"))
          expect(threadReplies).toEqual([{ threadId: "thr_1", body: "Done in latest commit" }])

          yield* play.click(Locator.testId("review-thread-resolve-thr_1"))
          expect(resolvedToggles).toEqual([{ threadId: "thr_1", resolved: true }])

          // Click diff line '+' trigger on src/server/auth.ts line 12 (new side)
          yield* play.click(Locator.testId("diff-line-comment-src/server/auth.ts-new-12"))
          yield* play.expect(Locator.testId("inline-comment-composer")).toExist()
          yield* play.type(Locator.testId("inline-comment-textarea"), "Nice trim check!")
          yield* play.click(Locator.testId("inline-comment-stage-btn"))

          // Draft review form opens with staged comment -> Approve & submit
          yield* play.expect(Locator.testId("pr-draft-review-form")).toExist()
          yield* play.click(Locator.testId("pr-review-verdict-approve"))
          yield* play.type(Locator.testId("pr-review-body-input"), "Ship it")
          yield* play.click(Locator.testId("pr-review-submit-btn"))
          expect(submittedReviews).toEqual([
            { verdict: "approve", body: "Ship it", commentsCount: 1 }
          ])

          // 6. Switch to Guide tab: verify Look closely attention callout and step to stop 2
          yield* play.click(Locator.testId("tab-guide"))
          yield* play.expect(Locator.testId("pr-guide-panel")).toExist()
          yield* play.expect(Locator.testId("pr-guide-attention-callout")).toExist()
          yield* play.click(Locator.testId("pr-guide-next-btn"))
          yield* play.expect(Locator.text("Unit tests")).toExist()

          // 7. Click "Work on PR"
          yield* play.click(Locator.testId("pr-work-on-btn"))
          expect(workOnPrCount).toBe(1)
        }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
      })
  )

  it.effect(
    "drives IssuesInboxPane filtering, creation, Jira internal note comment, and one-click Work on issue",
    () =>
      Effect.gen(function*() {
        const workedIssues: Array<{ tracker: string; key: string }> = []
        const createdIssues: Array<{ tracker: string; title: string }> = []
        const postedComments: Array<{ key: string; body: string; audience: string }> = []
        const openedThreads: Array<string> = []

        const IssueHarnessMsg = UiSchema.TaggedEnum({
          GotWork: { tracker: Schema.String, key: Schema.String },
          GotCreate: { tracker: Schema.String, title: Schema.String },
          GotComment: { key: Schema.String, body: Schema.String, audience: Schema.String },
          GotOpenThread: { conversationId: Schema.String }
        })

        const InboxHarness = Html.component({
          name: "IssuesInboxPlayHarness",
          props: Schema.Struct({ detailMode: Schema.Boolean }),
          model: Schema.Struct({ tick: Schema.Number }),
          message: IssueHarnessMsg,
          restore: false
        }).make({
          init: () => ({ tick: 0 }),
          update: {
            GotWork: ($, { tracker, key }) => {
              workedIssues.push({ tracker, key })
              return $.evolve({ tick: (n) => n + 1 })
            },
            GotCreate: ($, { tracker, title }) => {
              createdIssues.push({ tracker, title })
              return $.evolve({ tick: (n) => n + 1 })
            },
            GotComment: ($, { key, body, audience }) => {
              postedComments.push({ key, body, audience })
              return $.evolve({ tick: (n) => n + 1 })
            },
            GotOpenThread: ($, { conversationId }) => {
              openedThreads.push(conversationId)
              return $.evolve({ tick: (n) => n + 1 })
            }
          },
          view: (h) =>
            IssuesInboxPane(h, {
              props: {
                issues: [...sampleIssues],
                selectedIssue: h.props.detailMode ? sampleIssueDetail : null,
                defaultScope: "OpenAgentsInc/openagents.com",
                availableThreads: [{ conversationId: "conv_new_2", title: "Secondary Thread" }]
              },
              onEmit: {
                ChangedFilters: () => undefined,
                RequestedRefresh: () => undefined,
                SelectedIssue: () => undefined,
                ClearedSelectedIssue: () => undefined,
                RequestedTransitionIssue: () => undefined,
                RequestedLinkThread: () => undefined,
                RequestedOpenPullRequest: () => undefined,
                RequestedWorkOnIssue: ({ tracker, key }) =>
                  IssueHarnessMsg.GotWork({ tracker, key }),
                SubmittedCreateIssue: ({ tracker, title }) =>
                  IssueHarnessMsg.GotCreate({ tracker, title }),
                SubmittedIssueComment: ({ key, body, audience }) =>
                  IssueHarnessMsg.GotComment({ key, body, audience }),
                RequestedOpenThread: ({ conversationId }) =>
                  IssueHarnessMsg.GotOpenThread({ conversationId })
              }
            })
        })

        // 1. Inbox list mode
        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(InboxHarness, { detailMode: false })
          yield* play.expect(Locator.testId("issue-row-ENG-104")).toExist()
          yield* play.expect(Locator.testId("issue-row-OPS-42")).toExist()

          yield* play.click(Locator.testId("issues-filter-tracker-linear"))
          yield* play.expect(Locator.testId("issue-row-ENG-104")).toExist()
          yield* play.expect(Locator.testId("issue-row-OPS-42")).toBeAbsent()

          yield* play.click(Locator.testId("issue-work-btn-ENG-104"))
          expect(workedIssues).toEqual([{ tracker: "linear", key: "ENG-104" }])

          yield* play.click(Locator.testId("issues-new-toggle-btn"))
          yield* play.type(Locator.testId("issues-create-title-input"), "Add GitLab webhook tests")
          yield* play.click(Locator.testId("issues-create-submit-btn"))
          expect(createdIssues).toEqual([{ tracker: "github", title: "Add GitLab webhook tests" }])
        }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))

        // 2. Detail mode
        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(InboxHarness, { detailMode: true })
          yield* play.expect(Locator.testId("issue-detail-panel")).toExist()
          yield* play.click(Locator.testId("linked-thread-open-conv_existing_1"))
          expect(openedThreads).toEqual(["conv_existing_1"])

          yield* play.click(Locator.testId("issue-comment-internal-switch"))
          yield* play.type(Locator.testId("issue-comment-input"), "Internal triage confirmed.")
          yield* play.click(Locator.testId("issue-comment-submit-btn"))
          expect(postedComments).toEqual([
            { key: "OPS-42", body: "Internal triage confirmed.", audience: "internal" }
          ])

          yield* play.click(Locator.testId("issue-detail-work-btn"))
          expect(workedIssues[1]).toEqual({ tracker: "jira", key: "OPS-42" })
        }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
      })
  )

  it.effect(
    "wires PullRequestReviewPane and IssuesInboxPane into ProjectWorkspacePage (Review PR -> 4 tabs, Issues tab -> Work on issue)",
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

          // 1. Switch to Pull requests tab and click Review on PR #42
          yield* play.click(Locator.testId("tab-prs"))
          // Review is the one action of the row's inspector.
          yield* play.click(Locator.testId("overview-pr-row-pr_gl_42"))
          yield* play.click(Locator.testId("review-pr-btn-pr_gl_42"))
          yield* play.expect(Locator.testId("pr-review-pane")).toExist()

          // Switch to Guide tab inside ProjectWorkspacePage PR Review Pane
          yield* play.click(Locator.testId("tab-guide"))
          yield* play.expect(Locator.testId("pr-guide-attention-callout")).toExist()

          // 2. Switch to Issues tab and click "Work on issue" on ENG-104
          yield* play.click(Locator.testId("tab-issues"))
          yield* play.expect(Locator.testId("issues-inbox-pane")).toExist()
          yield* play.click(Locator.testId("issue-work-btn-ENG-104"))
          expect(workOnIssueCalls).toEqual([{ tracker: "linear", key: "ENG-104" }])
        }).pipe(Effect.scoped, Effect.provide(testLayer))
      })
  )
})
