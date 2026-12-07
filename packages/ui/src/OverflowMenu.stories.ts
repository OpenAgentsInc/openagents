import { control, defineStories } from "./library/story.ts"
import { OverflowMenu } from "./OverflowMenu.ts"

export default defineStories({
  group: "Primitives",
  title: "OverflowMenu",
  spec: "COMPONENT-LIBRARY.md#412-menu-select-popover",
  status: "stable",
  tokens: [
    "--oa-surface-1",
    "--oa-surface-2",
    "--oa-ink-muted",
    "--oa-ink-body",
    "--oa-ink-primary",
    "--oa-sem-alert",
    "--oa-hairline-strong",
    "--oa-radius-control",
    "--oa-radius-card",
    "--oa-dur-fast"
  ],
  args: {
    size: control.select(["target", "row"], "target"),
    side: control.select(["bottom", "top"], "bottom"),
    disabled: control.boolean(false)
  },
  render: (h, args, ctx) =>
    OverflowMenu(h, {
      key: ctx.key,
      props: {
        label: "Thread actions",
        size: args.size,
        side: args.side,
        align: "start",
        disabled: args.disabled,
        testId: "story-overflow",
        items: [
          { value: "voice", label: "Voice", icon: "audio-lines" },
          { value: "jobs", label: "Jobs", icon: "terminal", detail: "2" },
          { value: "details", label: "Details", icon: "panel-right", checked: true },
          { value: "archive", label: "Archive", icon: "archive", danger: true, separatorBefore: true }
        ]
      },
      onEmit: { Picked: ({ value }) => ctx.action("Picked", value) }
    }),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("story-overflow")).toHaveAttribute("aria-label", "Thread actions")
    },
    Row: { args: { size: "row" } },
    Disabled: { args: { disabled: true } },
    Matrix: { matrix: { size: "*", disabled: "*" } }
  },
  // Four one-word items and one value. The trigger shows no words.
  budget: { words: 5 }
})
