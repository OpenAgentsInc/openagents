import { control, defineStories } from "./library/story.ts"
import { Tooltip, TooltipProps } from "./Tooltip.ts"

export default defineStories({
  group: "Primitives",
  title: "Tooltip",
  spec: "COMPONENT-LIBRARY.md#414-tooltip",
  status: "draft",
  tokens: ["--oa-surface-2", "--oa-hairline", "--oa-radius-control", "--text-micro"],
  args: control.fromSchema(TooltipProps, {
    triggerLabel: "Copy",
    content: "Copy the link",
    side: "top",
    compact: false,
    delay: 300,
    triggerColor: "secondary",
    triggerVariant: "outline",
    triggerSize: "sm",
    testId: "story-tooltip"
  }),
  render: (h, args, ctx) => Tooltip(h, { key: ctx.key, props: args }),
  stories: {
    Default: {},
    Sides: { matrix: { side: "*" } }
  },
  // A trigger of at most three words. The tip itself is at most five.
  budget: { words: 8 }
})
