import { control, defineStories } from "./library/story.ts"
import { MoreMenu } from "./Menu.ts"
import {
  ServiceRail,
  ServiceRailButton,
  Sidebar,
  SidebarAccountMenu,
  SidebarBackdrop,
  SidebarGroup,
  SidebarIconButton,
  SidebarPrimaryAction,
  SidebarProfileRow,
  SidebarSessionRow,
  SidebarTeamSwitcher,
  type SidebarThreadState
} from "./Sidebar.ts"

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
  covers: [
    "ServiceRail",
    "ServiceRailButton",
    "SidebarAccountMenu",
    "SidebarBackdrop",
    "SidebarGroup",
    "SidebarIconButton",
    "SidebarPrimaryAction",
    "SidebarProfileRow",
    "SidebarSessionRow",
    "SidebarTeamSwitcher"
  ],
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
    RailAndRows: {
      render: (h, _args, ctx) =>
        h.div.style({ display: "flex", height: "320px", position: "relative" }).children(
          ServiceRail(h, {
            testId: "story-service-rail",
            top: [
              ServiceRailButton(h, {
                icon: "message-square",
                label: "Chat",
                active: true,
                testId: "story-rail-chat",
                onClick: ctx.action("Rail", "chat")
              }),
              ServiceRailButton(h, {
                icon: "layers",
                label: "Projects",
                href: "/projects"
              })
            ],
            bottom: [
              ServiceRailButton(h, {
                icon: "sliders",
                label: "Settings",
                onClick: ctx.action("Rail", "settings")
              })
            ]
          }),
          h.div.style({ width: "220px", padding: "8px" }).children(
            h.ul.attrs({ "data-slot": "sidebar-menu" }).children(
              SidebarPrimaryAction(h, {
                icon: "plus",
                label: "New chat",
                shortcut: "N",
                testId: "story-primary-action",
                onClick: ctx.action("New")
              })
            ),
            SidebarGroup(h, {
              key: "recent",
              label: "Recent",
              count: 2,
              collapsed: false,
              onToggle: ctx.action("ToggleGroup", "recent"),
              actionsAlwaysVisible: true,
              actions: [
                SidebarIconButton(h, {
                  icon: "filter",
                  size: "xs",
                  label: "Filter sessions",
                  testId: "story-sidebar-filter",
                  onClick: ctx.action("Filter")
                })
              ],
              children: [
                SidebarSessionRow(h, {
                  key: "fix-login",
                  title: "Fix login",
                  meta: "2m",
                  state: "running",
                  active: true,
                  testId: "story-session-fix-login",
                  onSelect: ctx.action("Selected", "fix-login")
                }),
                SidebarSessionRow(h, {
                  key: "ship-docs",
                  title: "Ship docs",
                  meta: "1h",
                  unread: true,
                  testId: "story-session-ship-docs",
                  onSelect: ctx.action("Selected", "ship-docs")
                })
              ]
            })
          ),
          h.div.style({ position: "relative", width: "36px", height: "36px" }).children(
            SidebarBackdrop(h, {
              testId: "story-sidebar-backdrop",
              onClose: ctx.action("CloseBackdrop")
            })
          )
        ),
      budget: { words: 18 }
    },
    AccountMenu: {
      render: (h, args, ctx) =>
        h.div.style({ width: "240px" }).children(
          SidebarAccountMenu(h, {
            key: `${ctx.key}-account`,
            props: {
              userLabel: "Ada",
              initials: "Ad",
              creditsBadge: args.credits,
              testId: "story-account-menu"
            },
            onEmit: {
              Picked: ({ action }) => ctx.action("Picked", action),
              PickedWorkspace: ({ workspaceId }) => ctx.action("Workspace", workspaceId ?? "personal")
            }
          })
        ),
      budget: { words: 20 }
    },
    Matrix: { matrix: { list: "*", places: "*" } }
  },
  // New, 3 places, 5 two-word titles, 2 menu items per row (hidden until
  // opened), Profile, Settings, Credits and one amount.
  budget: { words: 30 }
})
