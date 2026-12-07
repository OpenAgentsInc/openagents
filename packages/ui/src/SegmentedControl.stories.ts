import { control, defineStories } from "./library/story.ts"
import { SegmentedControl } from "./SegmentedControl.ts"

const values = ["thread", "changes", "files"] as const

export default defineStories({
  group: "Primitives",
  title: "SegmentedControl",
  spec: "COMPONENT-LIBRARY.md#32-primitives",
  status: "draft",
  tokens: ["--oa-surface-1", "--oa-ink-primary", "--oa-ink-muted", "--oa-radius-control"],
  args: {
    value: control.select(values, "thread"),
    size: control.select(["sm", "md", "lg"], "md"),
    pill: control.boolean(false),
    disabled: control.boolean(false)
  },
  render: (h, args, ctx) =>
    SegmentedControl(h, {
      key: ctx.key,
      value: args.value,
      size: args.size,
      pill: args.pill,
      disabled: args.disabled,
      ariaLabel: "View",
      testId: "story-segmented",
      options: [
        { value: "thread", label: "Thread" },
        { value: "changes", label: "Changes" },
        { value: "files", label: "Files" }
      ],
      onChange: (value) => {
        const next = values.find((entry) => entry === value)
        return next === undefined ? undefined : ctx.set("value", next)
      }
    }),
  stories: {
    Default: {},
    Disabled: { args: { disabled: true } },
    Matrix: { matrix: { size: "*", pill: "*" } }
  },
  budget: { words: 3 }
})
