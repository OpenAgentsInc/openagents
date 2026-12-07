import type { ProjectThreadSummary } from "@openagentsinc/shared/teams-projects.ts"
import { Effect } from "effect"
import { control, defineStories } from "../library/story.ts"
import { ProjectTriage } from "./ProjectTriageCard.ts"

const thread = (
  id: string,
  title: string,
  patch: Partial<ProjectThreadSummary>
): ProjectThreadSummary => ({
  conversationId: id,
  projectId: "web",
  teamId: null,
  title,
  branchName: `oa/${id}`,
  executionTarget: "cloud",
  desktopHostId: null,
  triageState: "idle",
  triageSummary: "",
  blockedQuestion: null,
  progressDone: 0,
  progressTotal: 0,
  model: "",
  effort: "medium",
  artifactCount: 0,
  unread: false,
  prs: [],
  createdAtMs: 0,
  updatedAtMs: 0,
  ...patch
})

const fixtures: ReadonlyArray<ProjectThreadSummary> = [
  thread("billing", "Pick billing provider", {
    triageState: "waiting_on_user",
    blockedQuestion: "Pick a provider: Stripe, Paddle, Manual"
  }),
  thread("login", "Fix login", {
    triageState: "ready_for_review",
    triageSummary: "Tests pass and the pull request is approved.",
    progressDone: 3,
    progressTotal: 3,
    artifactCount: 2,
    prs: [{
      id: "pr-42",
      projectId: "web",
      conversationId: "login",
      repoSlug: "acme/web",
      prNumber: 42,
      title: "Fix login",
      url: "",
      branchName: "oa/login",
      status: "approved",
      additions: 128,
      deletions: 14,
      ciPassed: 3,
      ciInProgress: 0,
      ciFailed: 0,
      autoFixCi: false,
      autoMerge: false,
      createdAtMs: 0,
      updatedAtMs: 0
    }]
  }),
  thread("search", "Add search", { triageState: "working", progressDone: 1, progressTotal: 4 }),
  thread("docs", "Ship docs", { triageState: "idle", executionTarget: "desktop" }),
  thread("tokens", "Rename tokens", { triageState: "resolved" })
]

export default defineStories({
  group: "Patterns",
  title: "ProjectTriage",
  spec: "COMPONENT-LIBRARY.md#417-inspectorcard",
  status: "draft",
  tokens: ["--oa-hairline-subtle", "--oa-surface-1", "--oa-ink-primary", "--oa-sem-warn", "--oa-sem-ok"],
  args: {
    view: control.select(["list", "graph"], "list"),
    selected: control.select(["none", "billing", "login", "search"], "none")
  },
  render: (h, args, ctx) =>
    h.div.style({ width: "100%", maxWidth: args.view === "graph" ? "880px" : "448px" }).children(
      ProjectTriage(h, {
        key: `${ctx.key}-${args.view}-${args.selected}`,
        props: {
          projectName: "Web app",
          threads: fixtures,
          initialView: args.view,
          compact: ctx.viewport === 390,
          ...(args.selected !== "none" ? { initialSelectedId: args.selected } : {})
        },
        onEmit: {
          SelectedThread: ({ conversationId }) => ctx.action("Opened", conversationId),
          SubmittedQuickAnswer: ({ answer }) => ctx.action("Answered", answer),
          ClickedMergePr: ({ prId }) => ctx.action("Merged", prId),
          RequestedSettleThread: ({ conversationId }) => ctx.action("Settled", conversationId),
          RequestedSnoozeThread: ({ conversationId }) => ctx.action("Snoozed", conversationId),
          RequestedUnsnoozeThread: ({ conversationId }) => ctx.action("Unsnoozed", conversationId)
        }
      })
    ),
  stories: {
    Default: {
      // Rows only: nothing is inspected until a row is selected.
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("overview-thread-card-billing")).toExist()
          yield* play.expect(Locator.testId("triage-inspector-billing")).toBeAbsent()
        })
    },
    Waiting: {
      args: { selected: "billing" },
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("triage-inspector-billing")).toExist()
          yield* play.expect(Locator.testId("triage-quick-opt-billing-0")).toExist()
        })
    },
    Review: { args: { selected: "login" } },
    Graph: { args: { view: "graph" } },
    GraphInspector: { args: { view: "graph", selected: "search" } }
  },
  // Five titles, their values, the closed menus, one inspector with a question and options.
  budget: { words: 60 }
})
