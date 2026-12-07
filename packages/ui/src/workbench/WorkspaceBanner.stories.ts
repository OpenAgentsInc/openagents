import { Button } from "../Button.ts"
import { control, defineStories } from "../library/story.ts"
import { MoreMenu } from "../Menu.ts"
import { ComposerStatusBanner } from "./WorkspaceBanner.ts"

const fixtures = {
  login: { title: "Cloud needs login", action: "Log in", more: ["Use Inkling 2 Mini"] },
  key: { title: "Fireworks needs key", action: "Add key", more: [] },
  failed: { title: "Fireworks key failed", action: "Settings", more: ["Retry"] },
  download: { title: "Inkling 2 Mini 42%", action: "Pause", more: ["Local models"] },
  credits: { title: "$0 credits", action: "Add credits", more: ["API keys"] },
  archived: { title: "Archived", action: "Restore", more: [] }
} as const

/** The banner above the composer: a ring, one line, one button, and `···` for the rest. */
export default defineStories({
  group: "Screens",
  title: "ComposerStatusBanner",
  spec: "2026-12-07-TRANSITION-ROADMAP.md#49-gates-and-banners",
  status: "stable",
  tokens: ["--oa-ink-primary", "--oa-ink-body", "--oa-sem-warn", "--oa-sem-alert"],
  args: {
    kind: control.select(["login", "key", "failed", "download", "credits", "archived"], "login")
  },
  render: (h, args, ctx) => {
    const f = fixtures[args.kind]
    return ComposerStatusBanner(h, {
      key: `${ctx.key}-${args.kind}`,
      testId: "composer-banner",
      ring:
        args.kind === "download"
          ? { state: "working" }
          : args.kind === "failed"
            ? { state: "semantic", tone: "alert" }
            : args.kind === "archived"
              ? { state: "idle" }
              : { state: "semantic", tone: "warn" },
      title: f.title,
      detail: args.kind === "failed" ? "401 Unauthorized" : undefined,
      action: Button(h, {
        color: "primary",
        variant: "solid",
        size: "xs",
        onClick: ctx.action("Pressed", f.action),
        children: f.action
      }),
      more:
        f.more.length > 0
          ? MoreMenu(h, {
              key: `${ctx.key}-${args.kind}-more`,
              label: "More",
              align: "end",
              side: "top",
              items: f.more.map((label) => ({ value: label, label })),
              onPick: (value) => ctx.action("Picked", value)
            })
          : undefined
    })
  },
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("composer-banner")).toHaveText(/^Cloud needs loginLog in/)
    },
    Key: { args: { kind: "key" } },
    Failed: { args: { kind: "failed" } },
    Download: { args: { kind: "download" } },
    Credits: { args: { kind: "credits" } },
    Archived: { args: { kind: "archived" } },
    Matrix: { matrix: { kind: "*" } }
  },
  // The line (four words or fewer), one button of two words, and the closed
  // menu's one item, which the server render counts.
  budget: { words: 10 }
})
