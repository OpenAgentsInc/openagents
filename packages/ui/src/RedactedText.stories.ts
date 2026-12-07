import { control, defineStories } from "./library/story.ts"
import { RedactedText } from "./RedactedText.ts"

export default defineStories({
  group: "Primitives",
  title: "RedactedText",
  spec: "COMPONENT-LIBRARY.md#32-primitives",
  status: "draft",
  tokens: ["--oa-ink-muted", "--text-code"],
  args: {
    value: control.text("ada@example.com")
  },
  render: (h, args, ctx) =>
    RedactedText(h, { key: ctx.key, props: { value: args.value, ariaLabel: "Email", testId: "story-redacted" } }),
  stories: { Default: {} },
  budget: { words: 2 }
})
