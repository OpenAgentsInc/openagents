import { control, defineStories } from "./library/story.ts"
import { OverflowMenu } from "./OverflowMenu.ts"
import { Sidebar, SidebarProfileRow, type SidebarThreadState } from "./Sidebar.ts"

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
  covers: ["SidebarProfileRow"],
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
      menu: OverflowMenu(h, {
        key: `${ctx.key}-menu-${id}`,
        props: {
          label: `${title} actions`,
          size: "row",
          items: [
            { value: "pin", label: "Pin", icon: "pin" },
            { value: "archive", label: "Archive", icon: "archive" }
          ]
        },
        onEmit: { Picked: ({ value }) => ctx.action("Picked", `${id}:${value}`) }
      })
    }))
    return h.div.style({ height: "560px", display: "flex" }).children(
      Sidebar(h, {
        label: "Threads",
        testId: "sidebar",
        onNew: ctx.action("New"),
        newTestId: "sidebar-new",
        onCollapse: ctx.action("Collapsed"),
        collapseTestId: "sidebar-collapse",
        nav: args.places
          ? [
            { key: "projects", label: "Projects", icon: "layers", onSelect: ctx.action("Opened", "projects") },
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
    Empty: { args: { list: "empty" }, budget: { words: 10 } },
    Loading: { args: { list: "loading" }, budget: { words: 10 } },
    Matrix: { matrix: { list: "*", places: "*" } }
  },
  // New, 3 places, 5 two-word titles, 2 menu items per row (hidden until
  // opened), Profile, Settings, Credits and one amount.
  budget: { words: 30 }
})
