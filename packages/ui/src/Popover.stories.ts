import { control, defineStories } from "./library/story.ts"
import { Popover, PopoverProps } from "./Popover.ts"

export default defineStories({
  group: "Primitives",
  title: "Popover",
  spec: "COMPONENT-LIBRARY.md#412-menu-select-popover",
  status: "draft",
  tokens: ["--oa-surface-1", "--oa-hairline", "--oa-radius-card"],
  args: control.fromSchema(PopoverProps, {
    triggerLabel: "Details",
    triggerColor: "secondary",
    triggerVariant: "outline",
    triggerSize: "sm",
    title: "Login redirect",
    description: "",
    body: "3 files changed",
    side: "bottom",
    align: "start",
    testId: "story-popover"
  }),
  render: (h, args, ctx) => Popover(h, { key: ctx.key, props: args }),
  stories: {
    Default: {},
    Sides: { matrix: { side: "*", align: "*" } }
  },
  budget: { words: 6 }
})
