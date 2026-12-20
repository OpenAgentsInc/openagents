import { control, defineStories } from "../library/story.ts"
import {
  DesktopBanner,
  DesktopButton,
  DesktopComposerDock,
  DesktopSwitch,
  DesktopUsageMeter
} from "./DesktopPrimitives.ts"

export default defineStories({
  group: "Primitives",
  title: "DesktopButton",
  covers: ["DesktopBanner", "DesktopComposerDock", "DesktopSwitch", "DesktopUsageMeter"],
  tokens: ["--oa-surface-1", "--oa-surface-2", "--oa-ink-primary", "--oa-hairline"],
  args: {
    variant: control.select(["primary", "secondary", "ghost", "brand", "danger"], "primary"),
    size: control.select(["xxs", "sm", "base"], "sm"),
    checked: control.boolean(true),
    tone: control.select(["neutral", "accent", "warning", "danger"], "accent")
  },
  render: (h, args, ctx) =>
    DesktopButton(h, {
      variant: args.variant,
      size: args.size,
      shortcut: "R",
      testId: "story-dk-button",
      onClick: () => ctx.action("Clicked"),
      children: "Run checks"
    }),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("story-dk-button")).toExist()
    },
    Variants: { matrix: { variant: "*", size: "*" } },
    Switch: {
      render: (h, args, ctx) =>
        DesktopSwitch(h, {
          checked: args.checked,
          label: "Auto approve",
          testId: "story-dk-switch",
          onToggle: () => ctx.set("checked", !args.checked)
        }),
      budget: { words: 4 }
    },
    Banner: {
      render: (h, args, ctx) =>
        h.div.style({ width: "420px" }).children(
          DesktopBanner(h, {
            tone: args.tone,
            icon: "shield",
            title: "Sandbox paused",
            description: "Resume to run tools.",
            testId: "story-dk-banner",
            action: DesktopButton(h, {
              variant: "secondary",
              size: "sm",
              onClick: () => ctx.action("Resume"),
              children: "Resume"
            })
          })
        ),
      budget: { words: 10 }
    },
    UsageMeter: {
      render: (h) =>
        h.div.style({ width: "320px", display: "flex", flexDirection: "column", gap: "12px" }).children(
          DesktopUsageMeter(h, {
            label: "Context",
            valueLabel: "42%",
            percent: 42,
            tone: "accent",
            testId: "story-dk-meter-context"
          }),
          DesktopUsageMeter(h, {
            label: "Budget",
            valueLabel: "85%",
            percent: 85,
            tone: "warn",
            testId: "story-dk-meter-budget"
          })
        ),
      budget: { words: 8 }
    },
    ComposerDock: {
      render: (h, _args, ctx) =>
        h.div.style({ width: "480px" }).children(
          DesktopComposerDock(h, {
            notice: "Read-only branch",
            queuedTurn: "Run lint",
            quoteText: "Check types",
            attachments: [{ id: "a1", label: "index.ts", kind: "file" }],
            workspaceLabel: "openagents",
            branchLabel: "main",
            diffAdded: 4,
            diffRemoved: 1,
            onDismissQueued: () => ctx.action("DismissQueued"),
            onDismissQuote: () => ctx.action("DismissQuote"),
            onRemoveAttachment: (id) => ctx.action("RemoveAttachment", id),
            composerCard: h.div.style({ padding: "10px 12px" }).children("Write a prompt...")
          })
        ),
      budget: { words: 24 }
    }
  },
  budget: { words: 6 }
})
