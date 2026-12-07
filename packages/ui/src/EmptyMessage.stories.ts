import { Button } from "./Button.ts"
import { EmptyMessage } from "./EmptyMessage.ts"
import { Icon } from "./Icon.ts"
import { control, defineStories } from "./library/story.ts"

export default defineStories({
  group: "Primitives",
  title: "EmptyMessage",
  spec: "COMPONENT-LIBRARY.md#418-emptymessage",
  status: "draft",
  tokens: ["--oa-ink-faint", "--oa-ink-body"],
  args: {
    title: control.text("No threads"),
    size: control.select(["sm", "md"], "md"),
    color: control.select(["secondary", "warning", "danger"], "secondary"),
    create: control.boolean(true)
  },
  render: (h, args, ctx) =>
    EmptyMessage(h, {
      icon: "circle",
      title: args.title,
      size: args.size,
      color: args.color,
      fill: "none",
      ...(args.create
        ? {
          actions: Button(h, {
            color: "secondary",
            variant: "ghost",
            size: "sm",
            uniform: true,
            onClick: ctx.action("Created"),
            attrs: { "aria-label": "New thread", title: "New thread" },
            children: Icon(h, { name: "plus", size: 16 })
          })
        }
        : {})
    }),
  stories: {
    Default: {},
    Plain: { args: { create: false } },
    Matrix: { matrix: { size: "*", color: "*" } }
  },
  budget: { words: 2 }
})
