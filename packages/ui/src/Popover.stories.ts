import { control, defineStories } from "./library/story.ts"
import { ControlledPopover, Popover, PopoverProps } from "./Popover.ts"

export default defineStories({
  group: "Primitives",
  title: "Popover",
  covers: ["ControlledPopover"],
  spec: "COMPONENT-LIBRARY.md#412-menu-select-popover",
  status: "draft",
  tokens: ["--oa-surface-1", "--oa-hairline", "--oa-radius-card"],
  args: {
    ...control.fromSchema(PopoverProps, {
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
    controlled: control.boolean(false),
    open: control.boolean(false)
  },
  render: (h, args, ctx) =>
    args.controlled
      ? ControlledPopover(h, {
          key: `${ctx.key}/controlled`,
          open: args.open,
          triggerLabel: args.triggerLabel,
          triggerColor: args.triggerColor,
          triggerVariant: args.triggerVariant,
          triggerSize: args.triggerSize,
          title: args.title,
          side: args.side,
          align: args.align,
          testId: "story-controlled-popover",
          onOpenChange: (next) => ctx.set("open", next),
          children: h.span(args.body ?? "3 files changed")
        })
      : Popover(h, { key: ctx.key, props: args }),
  stories: {
    Default: {},
    Controlled: { args: { controlled: true, open: true } },
    Sides: { matrix: { side: "*", align: "*" } }
  },
  budget: { words: 6 }
})
