import { Effect } from "effect"
import { Button } from "../Button.ts"
import { Input } from "../Input.ts"
import { control, defineStories } from "../library/story.ts"
import { Switch } from "../Switch.ts"
import { SettingsAdvanced, SettingsNote, SettingsRow, SettingsSection } from "./SettingsSection.ts"

/**
 * The settings section pattern: a title, flat rows with one control each, a
 * hint on focus and one `Advanced` fold. Fixtures only.
 */
export default defineStories({
  group: "Patterns",
  title: "SettingsSection",
  covers: ["SettingsRow", "SettingsAdvanced", "SettingsNote"],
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
