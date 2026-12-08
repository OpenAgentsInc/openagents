import { Effect } from "effect"
import type { ProjectThreadSummary } from "@openagentsinc/shared/teams-projects.ts"
import { defineStories } from "../library/story.ts"
import { ProjectPaneHeader, ProjectThreadsPanel } from "./ProjectThreadsPanel.ts"

const now = Date.UTC(2026, 11, 7, 21, 0, 0)

const sampleThreads: Array<ProjectThreadSummary> = [
  {
    conversationId: "thr_ad_review",
    projectId: "proj_1",
    teamId: null,
    title: "Ad review",
    branchName: "",
    executionTarget: "desktop",
    desktopHostId: null,
    triageState: "waiting_on_user",
    triageSummary: "Say whether to log the Nov 20 ad decisions as a takeaway.",
    blockedQuestion:
      "Say whether to log the Nov 20 ad decisions as a Notion takeaway, whether to accept the control ad rewrite.",
    progressDone: 0,
    progressTotal: 0,
    model: "agent-q/agent-q",
    effort: "medium",
    artifactCount: 0,
    unread: true,
    prs: [],
    createdAtMs: now - 3 * 60 * 60_000,
    updatedAtMs: now - 12 * 60_000
  },
  {
    conversationId: "thr_landing",
    projectId: "proj_1",
    teamId: null,
    title: "Landing Pages",
    branchName: "",
    executionTarget: "desktop",
    desktopHostId: null,
    triageState: "waiting_on_user",
    triageSummary: "Do you want to keep that, or use the new draft instead?",
    blockedQuestion: "Do you want to keep that, or use the new draft instead?",
    progressDone: 0,
    progressTotal: 0,
    model: "agent-q/agent-q",
    effort: "medium",
    artifactCount: 0,
    unread: true,
    prs: [],
    createdAtMs: now - 4 * 60 * 60_000,
    updatedAtMs: now - 58 * 60_000
  },
  {
    conversationId: "thr_working",
    projectId: "proj_1",
    teamId: null,
    title: "Splicebots Worlds Architecture",
    branchName: "",
    executionTarget: "cloud",
    desktopHostId: null,
    triageState: "working",
    triageSummary: "Reading the Tech Requests section from Google Drive.",
    blockedQuestion: null,
    progressDone: 0,
    progressTotal: 0,
    model: "agent-q/agent-q",
    effort: "medium",
    artifactCount: 0,
    unread: false,
    prs: [],
    createdAtMs: now - 20 * 60_000,
    updatedAtMs: now - 2 * 60_000
  },
  {
    conversationId: "thr_blog",
    projectId: "proj_1",
    teamId: null,
    title: "BLOG: Agent Maintenance",
    branchName: "",
    executionTarget: "desktop",
    desktopHostId: null,
    triageState: "idle",
    triageSummary: "Draft complete and ready for review.",
    blockedQuestion: null,
    progressDone: 0,
    progressTotal: 0,
    model: "agent-q/agent-q",
    effort: "medium",
    artifactCount: 0,
    unread: false,
    prs: [],
    createdAtMs: now - 10 * 60 * 60_000,
    updatedAtMs: now - 5 * 60 * 60_000
  }
]

export default defineStories({
  group: "Patterns",
  title: "ProjectThreadsPanel",
  spec: "COMPONENT-LIBRARY.md#43-row",
  status: "draft",
  tokens: ["--oa-surface-0", "--oa-hairline-subtle", "--oa-ink-primary", "--oa-ink-muted", "--oa-sem-info", "--oa-sem-warn"],
  args: {},
  render: (h, _args, ctx) =>
    h.div.class("oa-proj-pane").style({ width: "100%", maxWidth: "420px" }).children(
      ProjectPaneHeader(h, {
        activeTab: "threads",
        waitingCount: 2,
        searchOpen: false,
        expanded: false,
        onSelectTab: (tab) => ctx.action("Tab", tab),
        onNewThread: ctx.action("NewThread", ""),
        onToggleSearch: ctx.action("ToggleSearch", ""),
        onToggleExpand: ctx.action("ToggleExpand", ""),
        onClose: ctx.action("Close", "")
      }),
      h.div.class("oa-proj-pane-body").children(
        ProjectThreadsPanel(h, {
          key: `${ctx.key}-threads`,
          props: {
            threads: sampleThreads,
            nowMs: now
          },
          onEmit: {
            SelectedThread: ({ conversationId }) => ctx.action("SelectedThread", conversationId),
            SelectedArtifact: ({ itemId }) => ctx.action("SelectedArtifact", itemId),
            RequestedFeedInteractionReply: ({ interactionId }) =>
              ctx.action("RequestedFeedInteractionReply", interactionId),
            RequestedResolveInteractionChoice: ({ choiceId, interactionId }) =>
              ctx.action("RequestedResolveInteractionChoice", `${interactionId}:${choiceId}`)
          }
        })
      )
    ),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.text("Waiting on you · 2")).toExist()
          yield* play.expect(Locator.text("Working · 1")).toExist()
          yield* play.expect(Locator.text("Idle · 1")).toExist()
        })
    }
  }
})
