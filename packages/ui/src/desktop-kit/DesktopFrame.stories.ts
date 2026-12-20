import { control, defineStories } from "../library/story.ts"
import {
  DesktopFrame,
  DesktopModeSegmented,
  type DesktopProjectItem,
  type DesktopStarterPrompt,
  type DesktopThreadItem
} from "./DesktopFrame.ts"

const PROJECTS: ReadonlyArray<DesktopProjectItem> = [
  { id: "core", name: "Core", color: "var(--oa-sem-ok)" }
]

const THREADS: ReadonlyArray<DesktopThreadItem> = [
  {
    id: "t1",
    title: "Fix auth",
    group: "Today",
    mode: "code",
    projectId: "core",
    repoName: "openagents",
    running: true
  },
  {
    id: "t2",
    title: "Ship docs",
    group: "Yesterday",
    mode: "chat",
    projectId: "core",
    repoName: "openagents",
    unread: true
  }
]

const STARTERS: ReadonlyArray<DesktopStarterPrompt> = [
  {
    id: "s1",
    title: "Run checks",
    description: "Verify build.",
    prompt: "Run checks",
    mode: "code"
  }
]

export default defineStories({
  group: "Screens",
  title: "DesktopFrame",
  covers: ["DesktopModeSegmented"],
  layout: "fill",
  tokens: ["--oa-void", "--oa-surface-0", "--oa-surface-1", "--oa-ink-primary", "--oa-hairline"],
  args: {
    mode: control.select(["chat", "cowork", "code"], "chat"),
    sidebarCollapsed: control.boolean(false),
    showArtifactPane: control.boolean(false),
    runtimeConnected: control.boolean(true)
  },
  render: (h, args, ctx) =>
    h.div.style({ width: "100%", height: "480px", position: "relative" }).children(
      DesktopFrame(h, {
        mode: args.mode,
        sidebarCollapsed: args.sidebarCollapsed,
        projects: PROJECTS,
        activeProjectId: null,
        threads: THREADS,
        activeThreadId: "t1",
        starters: STARTERS,
        runtimeConnected: args.runtimeConnected,
        workspaceLabel: "Local",
        modelLabel: "Inkling 2",
        mcpCount: 2,
        showArtifactPane: args.showArtifactPane,
        greeting: "Pick a task",
        onToggleSidebar: () => ctx.set("sidebarCollapsed", !args.sidebarCollapsed),
        onChangeMode: (mode) => ctx.set("mode", mode),
        onNewChat: () => ctx.action("NewChat"),
        onSelectProject: (id) => ctx.action("SelectProject", id ?? "all"),
        onSelectThread: (id) => ctx.action("SelectThread", id),
        onDeleteThread: (id) => ctx.action("DeleteThread", id),
        onPickStarter: (starter) => ctx.action("PickStarter", starter.id),
        onToggleArtifactPane: () => ctx.set("showArtifactPane", !args.showArtifactPane),
        onOpenCommandPalette: () => ctx.action("OpenPalette")
      })
    ),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("dk-desktop-frame")).toExist()
    },
    CodeMode: { args: { mode: "code" } },
    Collapsed: { args: { sidebarCollapsed: true }, budget: { words: 24 } },
    ModeSegmented: {
      render: (h, args, ctx) =>
        DesktopModeSegmented(h, {
          value: args.mode,
          testId: "story-mode-segmented",
          onChange: (mode) => ctx.set("mode", mode)
        }),
      budget: { words: 6 }
    }
  },
  budget: { words: 36 }
})
