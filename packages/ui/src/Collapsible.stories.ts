import { Collapsible, CollapsiblePanel } from "./Collapsible.ts"
import { control, defineStories } from "./library/story.ts"

export default defineStories({
  group: "Primitives",
  title: "Collapsible",
  covers: ["CollapsiblePanel"],
  spec: "COMPONENT-LIBRARY.md#32-primitives",
  status: "draft",
  tokens: ["--oa-hairline-subtle", "--oa-ink-body", "--oa-dur-base", "--oa-ease"],
  args: {
    open: control.boolean(false),
    title: control.text("Advanced"),
    disabled: control.boolean(false)
  },
  render: (h, args, ctx) =>
    h.div.attrs({ style: "width: 320px" }).children(
      Collapsible(h, {
        key: ctx.key,
        open: args.open,
        title: args.title,
        disabled: args.disabled,
        testId: "story-collapsible",
        onOpenChange: (open) => ctx.set("open", open),
        children: h.p("Server address")
      })
    ),
  stories: {
    Default: {},
    Open: { args: { open: true } },
    Disabled: { args: { disabled: true } },
    Panel: {
      render: (h, args, ctx) =>
        h.div.attrs({ style: "width: 320px" }).children(
          CollapsiblePanel(h, {
            key: ctx.key,
            props: { title: args.title, content: "Server address", defaultOpen: args.open, disabled: args.disabled }
          })
        )
    }
  },
  budget: { words: 4 }
})
