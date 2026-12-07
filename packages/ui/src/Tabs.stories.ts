import { control, defineStories } from "./library/story.ts"
import { Tabs } from "./Tabs.ts"

const values = ["thread", "changes", "files"] as const

export default defineStories({
  group: "Primitives",
  title: "Tabs",
  spec: "COMPONENT-LIBRARY.md#416-tabs",
  status: "draft",
  tokens: ["--oa-ink-primary", "--oa-ink-muted", "--oa-hairline"],
  args: {
    value: control.select(values, "thread"),
    size: control.select(["xs", "sm", "md"], "sm")
  },
  render: (h, args, ctx) =>
    Tabs(h, {
      key: ctx.key,
      value: args.value,
      size: args.size,
      testId: "story-tabs",
      onSelect: (value) => ctx.set("value", values.find((entry) => entry === value) ?? "thread"),
      tabs: [
        { value: "thread", label: "Thread", panel: () => h.p("Fix login redirect") },
        { value: "changes", label: "Changes", panel: () => h.p("3 files") },
        { value: "files", label: "Files", panel: () => h.p("12 files") }
      ]
    }),
  stories: {
    Default: {},
    Second: { args: { value: "changes" } },
    Sizes: { matrix: { size: "*" } }
  },
  // Three one-word tabs and one short panel.
  budget: { words: 6 }
})
