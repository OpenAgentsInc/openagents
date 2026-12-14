import { control, defineStories } from "./library/story.ts"
import { ButtonLink } from "./Button.ts"
import { WorkspaceSettingsShell, type SettingsNavId } from "./WorkspaceSettingsShell.ts"
import { SettingsRow, SettingsSection } from "./workbench/SettingsSection.ts"

const TITLES: Record<SettingsNavId, string> = {
  console: "Console",
  playground: "Playground",
  general: "Overview",
  "api-keys": "API keys",
  usage: "Usage",
  billing: "Billing",
  "rate-limits": "Rate limits",
  members: "Members",
  workspaces: "Workspaces",
  privacy: "Data & privacy",
  accounts: "Accounts",
  connectors: "Connectors",
  notifications: "Notifications",
  keybindings: "Shortcuts",
  diagnostics: "Diagnostics"
}

export default defineStories({
  group: "Screens",
  title: "WorkspaceSettingsShell",
  covers: ["WorkspaceSettingsShell"],
  status: "draft",
  tokens: [
    "--oa-void",
    "--oa-surface-0",
    "--oa-surface-1",
    "--oa-hairline",
    "--oa-ink-primary",
    "--oa-ink-muted"
  ],
  layout: "fill",
  args: {
    section: control.select(
      [
        "console",
        "playground",
        "general",
        "api-keys",
        "usage",
        "billing",
        "rate-limits",
        "members",
        "workspaces",
        "privacy",
        "accounts",
        "connectors",
        "notifications",
        "keybindings",
        "diagnostics"
      ],
      "general"
    ),
    sidebarOpen: control.boolean(true)
  },
  render: (h, args, ctx) => {
    const section = args.section as SettingsNavId
    const content =
      section === "connectors"
        ? SettingsSection(h, {
            title: "Connectors",
            rows: [
              SettingsRow(h, {
                key: "github",
                icon: "git-branch",
                pair: { primary: "GitHub", muted: "Not connected" },
                control: ButtonLink(h, {
                  href: "/api/auth/github/connect",
                  variant: "outline",
                  color: "secondary",
                  size: "xs",
                  children: "Connect"
                })
              }),
              SettingsRow(h, {
                key: "slack",
                icon: "message-square",
                pair: { primary: "Slack", muted: "Communication" },
                control: ButtonLink(h, {
                  href: "/projects",
                  variant: "outline",
                  color: "secondary",
                  size: "xs",
                  children: "Configure"
                })
              })
            ]
          })
        : section === "accounts"
        ? SettingsSection(h, {
            title: "GitHub",
            rows: [
              SettingsRow(h, {
                key: "github",
                icon: "git-branch",
                pair: { primary: "GitHub", muted: "Not connected" },
                control: ButtonLink(h, {
                  href: "/api/auth/github/connect",
                  variant: "outline",
                  color: "secondary",
                  size: "xs",
                  children: "Connect"
                })
              })
            ]
          })
        : section === "usage"
          ? SettingsSection(h, {
              title: "Balance",
              rows: [
                SettingsRow(h, {
                  key: "balance",
                  icon: "credit-card",
                  pair: { primary: "Credits", muted: "$0.00" },
                  control: ButtonLink(h, {
                    href: "/pricing",
                    variant: "solid",
                    color: "primary",
                    size: "xs",
                    children: "Add credits"
                  })
                })
              ]
            })
          : SettingsSection(h, {
              title: "Profile",
              rows: [
                SettingsRow(h, {
                  key: "name",
                  ring: { state: "person", size: 12 },
                  pair: { primary: "Name", muted: "Chris" }
                }),
                SettingsRow(h, {
                  key: "email",
                  pair: { primary: "Email", muted: "chris@openagents.com" }
                }),
                SettingsRow(h, {
                  key: "status",
                  ring: { state: "semantic", tone: "ok", size: 10 },
                  pair: { primary: "Workspace", muted: "Personal" }
                })
              ]
            })

    return h.div.attrs({ "data-words": "skip" }).children(
      WorkspaceSettingsShell(h, {
        activeNav: section,
        pageTitle: TITLES[section],
        sidebarOpen: args.sidebarOpen,
        wide: section === "billing" || section === "api-keys" || section === "usage",
        creditsLabel: "$5.00",
        onBack: ctx.action("Back", "/"),
        onToggleSidebar: ctx.set("sidebarOpen", !args.sidebarOpen),
        onSelectNav: (nav) => ctx.set("section", nav),
        onLogOut: ctx.action("LogOut", "click"),
        children: content
      })
    )
  },
  stories: {
    General: {
      args: { section: "general", sidebarOpen: true },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("settings-back-btn")).toExist()
    },
    Accounts: {
      args: { section: "accounts", sidebarOpen: true },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("settings-nav-accounts")).toHaveAttribute("aria-current", "page")
    },
    Connectors: {
      args: { section: "connectors", sidebarOpen: true },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("settings-nav-connectors")).toHaveAttribute("aria-current", "page")
    },
    Credits: {
      args: { section: "usage", sidebarOpen: true },
      play: ({ play, Locator }) =>
        play.expect(Locator.text("Add credits")).toExist()
    },
    Billing: {
      args: { section: "billing", sidebarOpen: true },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("settings-nav-billing")).toHaveAttribute("aria-current", "page")
    },
    ApiKeys: {
      args: { section: "api-keys", sidebarOpen: true },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("settings-nav-api-keys")).toHaveAttribute("aria-current", "page")
    }
  },
  budget: { words: 0 }
})
