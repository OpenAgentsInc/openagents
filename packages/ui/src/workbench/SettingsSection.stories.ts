import { Effect } from "effect"
import { Button } from "../Button.ts"
import { Icon } from "../Icon.ts"
import { Input } from "../Input.ts"
import { control, defineStories } from "../library/story.ts"
import { Switch } from "../Switch.ts"
import { Select } from "../Select.ts"
import type { Html } from "effect/ui/html"
import {
  SettingsAdvanced,
  SettingsFold,
  SettingsNote,
  SettingsRow,
  SettingsSection,
  SettingsShell,
  type SettingsShellSection
} from "./SettingsSection.ts"

const shellSections: ReadonlyArray<SettingsShellSection> = [
  { id: "general", label: "General", icon: "settings" },
  { id: "models", label: "Models", icon: "cpu" },
  { id: "accounts", label: "Accounts", icon: "layers" },
  { id: "usage", label: "Usage", icon: "activity", value: "$48.72" }
]

/** One fixture body per section, shared by both layouts. */
const shellBody = <Msg>(
  h: Html.H<Msg>,
  section: SettingsShellSection,
  key: string,
  hideTitle: boolean,
  noop: Msg
) => {
  switch (section.id) {
    case "general":
      return SettingsSection(h, {
        title: "General",
        hideTitle,
        rows: [
          SettingsRow(h, {
            ring: { state: "person", size: 12 },
            pair: { primary: "Chris David", muted: "chris@openagents.com" },
            control: Button(h, {
              color: "secondary",
              variant: "outline",
              size: "xs",
              onClick: noop,
              children: "Log out"
            })
          }),
          SettingsRow(h, {
            icon: "git-branch",
            pair: { primary: "Environments", muted: "openagents" },
            onSelect: noop,
            control: Icon(h, { name: "chevron-right", size: 14 })
          }),
          SettingsRow(h, {
            icon: "users",
            pair: { primary: "Teams", muted: "2" },
            onSelect: noop,
            control: Icon(h, { name: "chevron-right", size: 14 })
          }),
          SettingsRow(h, {
            icon: "shield",
            label: "Ask before tools",
            control: Switch(h, { checked: true, ariaLabel: "Ask before tools", onCheckedChange: () => noop })
          }),
          SettingsRow(h, {
            ring: { state: "semantic", tone: "ok", size: 12 },
            pair: { primary: "Version", muted: "1.0.0" },
            control: Button(h, { color: "secondary", variant: "ghost", size: "xs", onClick: noop, children: "Check" })
          })
        ]
      })
    case "models":
      return SettingsSection(h, {
        title: "Models",
        hideTitle,
        rows: [
          SettingsRow(h, {
            icon: "layers",
            label: "Model",
            control: Select(h, {
              key: `${key}-model`,
              props: {
                value: "inkling",
                items: [
                  { value: "inkling", label: "Inkling 2 Mini" },
                  { value: "neon", label: "Gemini 4 Neon" }
                ],
                size: "sm",
                variant: "outline",
                ariaLabel: "Model"
              },
              onEmit: { Picked: () => noop }
            })
          }),
          SettingsRow(h, {
            ring: { state: "semantic", tone: "ok", size: 12 },
            pair: { primary: "Fireworks", muted: "DeepSeek V4.1" },
            control: Button(h, { color: "secondary", variant: "ghost", size: "xs", onClick: noop, children: "Test" })
          }),
          SettingsRow(h, {
            ring: { size: 12 },
            pair: { primary: "Claude Code" },
            control: Switch(h, { checked: false, ariaLabel: "Claude Code", onCheckedChange: () => noop })
          })
        ]
      })
    case "accounts":
      return SettingsSection(h, {
        title: "Accounts",
        hideTitle,
        rows: [
          SettingsRow(h, {
            ring: { state: "semantic", tone: "ok", size: 12 },
            pair: { primary: "GitHub", muted: "@atlantispleb" },
            control: Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "xs",
              onClick: noop,
              children: "Disconnect"
            })
          })
        ]
      })
    default:
      return SettingsSection(h, {
        title: "Usage",
        hideTitle,
        rows: [
          SettingsRow(h, {
            icon: "credit-card",
            pair: { primary: "Credits", muted: "$48.72" },
            control: Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "xs",
              attrs: { "aria-label": "Refresh credits" },
              onClick: noop,
              children: [Icon(h, { name: "refresh", size: 14 })]
            })
          })
        ]
      })
  }
}

/**
 * The settings section pattern: a title, flat rows with one control each, a
 * hint on focus and one `Advanced` fold. Fixtures only.
 */
export default defineStories({
  group: "Patterns",
  title: "SettingsSection",
  covers: ["SettingsRow", "SettingsAdvanced", "SettingsFold", "SettingsNote", "SettingsShell"],
  spec: "COMPONENT-LIBRARY.md#428-settingssection",
  status: "stable",
  tokens: [
    "--oa-ink-primary",
    "--oa-ink-body",
    "--oa-ink-muted",
    "--oa-hairline-subtle",
    "--oa-surface-2",
    "--oa-sem-alert",
    "--text-heading"
  ],
  args: {
    approvals: control.boolean(true),
    connected: control.boolean(true),
    advanced: control.boolean(false),
    error: control.boolean(false)
  },
  render: (h, args, ctx) =>
    h.div.style({ width: "min(520px, 100%)" }).children(
      SettingsSection(h, {
        title: "General",
        testId: "settings-section",
        rows: [
          SettingsRow(h, {
            ring: { state: "person" },
            pair: { primary: "Chris David", muted: "chris@openagents.com" },
            control: Button(h, {
              color: "secondary",
              variant: "outline",
              size: "xs",
              onClick: ctx.action("Logged out"),
              children: "Log out"
            })
          }),
          SettingsRow(h, {
            icon: "git-branch",
            pair: args.connected
              ? { primary: "GitHub", muted: "@atlantispleb" }
              : { primary: "GitHub" },
            ring: args.connected ? { state: "semantic", tone: "ok" } : {},
            hint: { id: `${ctx.key}-hint-github`, sentence: "Clone private repositories and open pull requests." },
            control: Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "xs",
              onClick: ctx.action("GitHub"),
              children: args.connected ? "Disconnect" : "Connect"
            }),
            testId: "settings-row-github"
          }),
          SettingsRow(h, {
            icon: "shield",
            label: "Ask before tools",
            hint: {
              id: `${ctx.key}-hint-approvals`,
              name: "Approvals",
              sentence: "Ask before running commands or editing files."
            },
            control: Switch(h, {
              checked: args.approvals,
              ariaLabel: "Ask before tools",
              testId: "settings-approvals",
              onCheckedChange: (checked) => ctx.set("approvals", checked)
            })
          })
        ],
        after: [
          args.error ? SettingsNote(h, { text: "The server did not answer.", tone: "alert" }) : null,
          SettingsAdvanced(h, {
            id: `${ctx.key}-advanced`,
            openIds: args.advanced ? [`${ctx.key}-advanced`] : [],
            onToggle: (_id, open) => ctx.set("advanced", open),
            testId: "settings-advanced",
            rows: [SettingsRow(h, { pair: { primary: "Version", muted: "1.0.0" } })],
            children: [
              Input(h, {
                value: "",
                placeholder: "https://otel.example.com",
                size: "sm",
                variant: "outline",
                ariaLabel: "Telemetry endpoint",
                onInput: () => ctx.action("Typed")
              })
            ]
          })
        ]
      })
    ),
  stories: {
    Default: {
      budget: { words: 14 },
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.className("oa-settings-title")).toHaveText("General")
          yield* play.expect(Locator.className("oa-advanced-trigger")).toHaveAttribute("aria-expanded", "false")
        })
    },
    Disconnected: { args: { connected: false }, budget: { words: 13 } },
    Advanced: {
      args: { advanced: true },
      budget: { words: 17 },
      play: ({ play, Locator }) =>
        play.expect(Locator.className("oa-advanced-trigger")).toHaveAttribute("aria-expanded", "true")
    },
    Error: { args: { error: true }, budget: { words: 19 } },
    ShellSplit: {
      budget: { words: 24 },
      render: (h, _args, ctx) =>
        h.div.style({ width: "min(960px, 100%)", height: "520px", display: "flex" }).children(
          SettingsShell(h, {
            layout: "split",
            sections: shellSections,
            activeId: "general",
            onSelect: (id) => ctx.action("Selected", id),
            navTestId: "settings-nav",
            navItemTestId: (id) => `settings-nav-${id}`,
            body: (section) => shellBody(h, section, ctx.key, true, ctx.action("Pressed")),
            testId: "settings-shell"
          })
        ),
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("settings-shell")).toHaveAttribute("data-layout", "split")
          yield* play.expect(Locator.testId("settings-nav-general")).toHaveAttribute("aria-current", "true")
        })
    },
    ShellStack: {
      budget: { words: 41 },
      render: (h, _args, ctx) =>
        h.div.style({ width: "min(520px, 100%)", height: "640px", display: "flex" }).children(
          SettingsShell(h, {
            layout: "stack",
            sections: shellSections,
            body: (section) => shellBody(h, section, ctx.key, false, ctx.action("Pressed")),
            testId: "settings-shell"
          })
        ),
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("settings-shell")).toHaveAttribute("data-layout", "stack")
    },
    FoldRow: {
      budget: { words: 6 },
      render: (h, _args, ctx) =>
        h.div.style({ width: "min(520px, 100%)" }).children(
          SettingsSection(h, {
            title: "Providers",
            rows: [],
            after: [
              h.div.class("oa-settings-foldrow").children(
                SettingsRow(h, {
                  ring: { state: "semantic", tone: "alert", size: 12 },
                  pair: { primary: "Ergo" },
                  expanded: true,
                  controls: "story-fold-ergo",
                  onSelect: ctx.action("Toggled"),
                  mainTestId: "settings-fold-row"
                }),
                SettingsFold(h, {
                  id: "story-fold-ergo",
                  open: true,
                  label: "Ergo",
                  rows: [SettingsRow(h, { pair: { primary: "Server" } })],
                  testId: "settings-fold"
                })
              )
            ]
          })
        ),
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("settings-fold-row")).toHaveAttribute("aria-expanded", "true")
          yield* play.expect(Locator.testId("settings-fold")).toExist()
        })
    },
    Toggles: {
      budget: { words: 14 },
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.click(Locator.testId("settings-approvals"))
          yield* play.expect(Locator.testId("settings-approvals")).toHaveAttribute("aria-checked", "false")
        })
    }
  }
})
