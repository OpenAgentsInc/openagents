import { control, defineStories } from "../library/story.ts"
import {
  SidebarShell,
  SidebarTeamContextHeader,
  SidebarUpdateBanner
} from "./SidebarViews.ts"

export default defineStories({
  group: "Patterns",
  title: "SidebarShell",
  covers: ["SidebarTeamContextHeader", "SidebarUpdateBanner"],
  tokens: ["--oa-surface-0", "--oa-surface-1", "--oa-ink-primary", "--oa-hairline-subtle"],
  args: {
    mode: control.select(["local", "switcher", "title"], "local"),
    updateStatus: control.select(["idle", "available", "ready", "error"], "available"),
    invites: control.select([0, 2], 0)
  },
  render: (h, args, ctx) =>
    h.div.style({ width: "260px", height: "360px", display: "flex" }).children(
      SidebarShell(h, {
        key: `${ctx.key}-shell`,
        ariaLabel: "Workspace",
        testId: "story-sidebar-shell",
        landmark: true,
        header: [
          SidebarTeamContextHeader(h, {
            mode: args.mode,
            titleText: args.mode === "local" ? "Local Mode" : "OpenAgents",
            switcherKey: `${ctx.key}-team-switcher`,
            switcherValue: "core",
            switcherItems: [
              { value: "core", label: "Core Team" },
              { value: "field", label: "Field Team" }
            ],
            pendingInviteCount: args.invites,
            onPickTeam: (value) => ctx.action("PickedTeam", value)
          })
        ],
        content: [
          h.div.style({ padding: "8px 12px" }).children("Active thread")
        ],
        preFooter: SidebarUpdateBanner(h, {
          status: args.updateStatus,
          channel: "stable",
          latestVersion: "0.4.2",
          latestCommit: "",
          detail: args.updateStatus === "error" ? "Network timeout" : undefined,
          canAutoApply: true,
          autoApplyMode: "reload",
          testId: "story-update-banner",
          onApply: ctx.action("ApplyUpdate"),
          onRetry: ctx.action("RetryUpdate")
        }),
        footer: [
          h.div.style({ padding: "8px 12px" }).children("Settings")
        ],
        footerTestId: "story-sidebar-footer"
      })
    ),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("story-sidebar-shell")).toExist()
    },
    Switcher: { args: { mode: "switcher", updateStatus: "ready", invites: 2 } },
    UpdateError: { args: { mode: "title", updateStatus: "error" } },
    FloatingUpdate: {
      render: (h, _args, ctx) =>
        h.div.style({ position: "relative", minHeight: "96px", minWidth: "280px" }).children(
          SidebarUpdateBanner(h, {
            status: "available",
            channel: "stable",
            latestVersion: "0.4.2",
            latestCommit: "",
            variant: "floating",
            testId: "story-floating-update",
            onApply: ctx.action("ReloadWeb")
          })
        ),
      budget: { words: 8 }
    }
  },
  budget: { words: 24 }
})
