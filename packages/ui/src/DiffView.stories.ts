import type { WorkspaceDiffFile, WorkspaceGitStatus } from "@openagentsinc/shared/workspace.ts"
import { DiffPanel, DiffView } from "./DiffView.ts"
import { GitActionsBar } from "./GitActionsBar.ts"
import { control, defineStories } from "./library/story.ts"
import { PanelHeader } from "./PanelHeader.ts"

const files: ReadonlyArray<WorkspaceDiffFile> = [
  {
    path: "packages/ui/styles/tokens.css",
    status: "modified",
    additions: 2,
    deletions: 1,
    patch: [
      "@@ -12,3 +12,4 @@",
      "   --oa-tile: 36px;",
      "-  --oa-dock-tile: 36px;",
      "+  --oa-dock-tile: 32px;",
      "+  --oa-tree-row: 22px;"
    ].join("\n")
  },
  {
    path: "packages/ui/tests/tokens.test.ts",
    status: "added",
    additions: 3,
    deletions: 0,
    patch: [
      "@@ -0,0 +1,3 @@",
      "+it(\"keeps the dock tile at 32px\", () => {",
      "+  expect(token(\"--oa-dock-tile\")).toBe(\"32px\")",
      "+})"
    ].join("\n")
  }
]

const status: WorkspaceGitStatus = {
  cwd: "/workspace",
  isGitRepo: true,
  branch: "ink-ladder",
  defaultBranch: "main",
  ahead: 0,
  behind: 0,
  aheadOfDefault: 0,
  clean: false,
  hasWorkingTreeChanges: true,
  hasPrimaryRemote: true,
  isDefaultBranch: false,
  isWorktree: false,
  openPrState: "none",
  branches: [
    { name: "ink-ladder", current: true, isRemote: false, isDefault: false },
    { name: "main", current: false, isRemote: false, isDefault: true }
  ],
  repos: []
}

/** The Changes view: a header, the one git action, and the diff as flat rows. */
export default defineStories({
  group: "Screens",
  title: "DiffPanel",
  covers: ["DiffView", "GitActionsBar"],
  spec: "COMPONENT-LIBRARY.md#429-code-surfaces-codeblock-diffview-terminalworkspace-fileeditor",
  status: "draft",
  tokens: ["--oa-hairline", "--oa-hairline-subtle", "--oa-surface-0", "--oa-sem-ok", "--oa-sem-alert", "--oa-ink-muted"],
  args: {
    state: control.select(["changes", "clean", "loading"], "changes"),
    busy: control.boolean(false)
  },
  render: (h, args, ctx) =>
    h.section
      .attrs({ "aria-labelledby": `${ctx.key}-title` })
      .style({
        display: "flex",
        flexDirection: "column",
        gap: "12px",
        width: "100%",
        maxWidth: ctx.viewport === 390 ? "358px" : "720px"
      })
      .children(
        PanelHeader(h, {
          icon: "diff",
          title: "Changes",
          titleId: `${ctx.key}-title`,
          onClose: ctx.action("Closed", "changes")
        }),
        GitActionsBar(h, {
          key: `${ctx.key}-git`,
          props: { status: args.state === "clean" ? { ...status, clean: true, hasWorkingTreeChanges: false } : status, busy: args.busy },
          onEmit: (event) => ctx.action(event._tag, "")
        }),
        DiffPanel(h, {
          key: `${ctx.key}-diff`,
          props: {
            files: args.state === "changes" ? [...files] : [],
            diffSource: "uncommitted",
            loading: args.state === "loading"
          },
          onEmit: (event) => ctx.action(event._tag, "")
        })
      ),
  stories: {
    Default: {
      play: ({ play, Locator }) => play.expect(Locator.testId("diff-totals")).toHaveText("2 files+5−1")
    },
    Clean: { args: { state: "clean" } },
    Loading: { args: { state: "loading" } },
    Busy: { args: { busy: true } },
    InStream: {
      render: (h) =>
        h.div.style({ width: "100%", maxWidth: "560px" }).children(
          DiffView(h, { ...files[0]!, keyPrefix: "story-diff" })
        )
    }
  }
  // No budget: paths and code are the agent's work.
})
