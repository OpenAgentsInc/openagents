import { control, defineStories } from "../library/story.ts"
import { Suggestions } from "./Suggestion.ts"

const sets = {
  two: ["Fix login redirect", "Explain the guard"],
  four: ["Fix login redirect", "Explain the guard", "Add a test", "Open a pull request"]
} as const

export default defineStories({
  group: "Patterns",
  title: "Suggestions",
  spec: "COMPONENT-LIBRARY.md#426-suggestioncard",
  status: "draft",
  tokens: ["--oa-surface-1", "--oa-radius-card", "--oa-ink-body"],
  args: {
    count: control.select(["two", "four"], "four")
  },
  render: (h, args, ctx) =>
    Suggestions(h, {
      items: [...sets[args.count]],
      onSelect: (prompt) => ctx.action("Picked", prompt)
    }),
  stories: {
    Default: {},
    Two: { args: { count: "two" } }
  },
  // At most four suggestions of at most four words.
  budget: { words: 16 }
})
