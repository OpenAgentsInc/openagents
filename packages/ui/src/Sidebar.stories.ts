import { control, defineStories } from "./library/story.ts"
import { MoreMenu } from "./Menu.ts"
import { Sidebar, SidebarProfileRow, SidebarTeamSwitcher, type SidebarThreadState } from "./Sidebar.ts"

const titles: ReadonlyArray<readonly [string, string, SidebarThreadState]> = [
  ["fix-login", "Fix login", "working"],
  ["ship-docs", "Ship docs", "idle"],
  ["rename-tokens", "Rename tokens", "waiting"],
  ["flaky-test", "Flaky test", "failed"],
  ["release-notes", "Release notes", "idle"]
]

export default defineStories({
  group: "Patterns",
  title: "Sidebar",
  covers: ["SidebarProfileRow", "SidebarTeamSwitcher"],
  spec: "COMPONENT-LIBRARY.md#419-sidebar",
  status: "stable",
  tokens: [
    "--oa-surface-0",
    "--oa-surface-1",
    "--oa-surface-2",
    "--oa-ink-primary",
    "--oa-ink-body",
    "--oa-ink-muted",
    "--oa-ink-faint",
    "--oa-sem-warn",
    "--oa-sem-alert",
    "--oa-hairline-subtle",
    "--oa-radius-control",
    "--oa-fade",
    "--oa-dur-fast"
  ],
  args: {
    current: control.select(["none", "fix-login", "ship-docs", "release-notes"], "ship-docs"),
    list: control.select(["threads", "empty", "loading"], "threads"),
    places: control.boolean(true),
    team: control.boolean(false),
    credits: control.text("$48.72")
  },
  render: (h, args, ctx) => {
    const threads = titles.map(([id, title, state]) => ({
      key: id,
      title,
      state,
      current: args.current === id,
      onSelect: ctx.action("Selected", id),
      testId: `thread-${id}`,
      menu: MoreMenu(h, {
        key: `${ctx.key}-menu-${id}`,
        label: `${title} actions`,
        align: "end",
        items: [
          { value: "pin", label: "Pin", icon: "pin" },
          { value: "archive", label: "Archive", icon: "archive" }
        ],
        onPick: (value) => ctx.action("Picked", `${id}:${value}`)
      })
    }))
    return h.div.style({ height: "560px", display: "flex" }).children(
      Sidebar(h, {
        label: "Threads",
        testId: "sidebar",
        onNew: ctx.action("New"),
        newTestId: "sidebar-new",
        ...(args.team
          ? {
            team: SidebarTeamSwitcher(h, {
              key: `${ctx.key}-team`,
              teams: [{ id: "north", label: "North Studio" }, { id: "field", label: "Field Team" }],
              activeTeamId: "north",
              onPickTeam: (id) => ctx.action("Picked team", id ?? "personal"),
              onAction: (action) => ctx.action("Picked", action),
              testId: "sidebar-team"
            }),
        menu: MoreMenu(h, {
              key: `${ctx.key}-top-menu`,
              label: "Sidebar actions",
              size: "md",
              align: "end",
              items: [{ value: "search", label: "Search", icon: "search" }],
              onPick: (value) => ctx.action("Picked", value)
            })
          }
          : {}),
        nav: args.places
          ? [
            {
              key: "projects",
              label: "Projects",
              icon: "layers",
              onSelect: ctx.action("Opened", "projects"),
              menu: !args.team ? undefined : MoreMenu(h, {
                key: `${ctx.key}-projects-menu`,
                label: "Pick project",
                align: "end",
                items: [{ value: "site", label: "Site" }],
                onPick: (value) => ctx.action("Picked", value)
              })
            },
            { key: "teams", label: "Teams", icon: "rings", onSelect: ctx.action("Opened", "teams") },
            { key: "environments", label: "Environments", icon: "box", onSelect: ctx.action("Opened", "environments") }
          ]
          : [],
        threads: args.list === "threads" ? threads : [],
        loading: args.list === "loading",
        profile: SidebarProfileRow(h, { onSelect: ctx.action("Opened", "profile"), testId: "sidebar-profile" }),
        settings: { onSelect: ctx.action("Opened", "settings"), testId: "sidebar-settings" },
        credits: {
          amount: args.credits,
          onSelect: ctx.action("Opened", "credits"),
          testId: "sidebar-credits",
          amountTestId: "sidebar-credits-amount"
        }
      })
    )
  },
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("thread-ship-docs")).toHaveAttribute("data-selected", "true")
    },
    Working: {
      args: { current: "fix-login" },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("sidebar-credits-amount")).toHaveText("$48.72")
    },
    NoPlaces: { args: { places: false } },
    // The team switcher at the top left; New chat moves to its own row.
    Team: {
      args: { team: true, list: "empty" },
      play: ({ play, Locator }) => play.expect(Locator.testId("sidebar-team")).toExist()
    },
    Empty: { args: { list: "empty" }, budget: { words: 10 } },
    Loading: { args: { list: "loading" }, budget: { words: 10 } },
    Matrix: { matrix: { list: "*", places: "*" } }
  },
  // New, 3 places, 5 two-word titles, 2 menu items per row (hidden until
  // opened), Profile, Settings, Credits and one amount.
  budget: { words: 30 }
})
