import { Button } from "./Button.ts"
import { Dialog } from "./Dialog.ts"
import { Input } from "./Input.ts"
import { control, defineStories } from "./library/story.ts"

export default defineStories({
  group: "Primitives",
  title: "Dialog",
  spec: "COMPONENT-LIBRARY.md#413-dialog-drawer-sheet",
  status: "draft",
  tokens: ["--oa-surface-1", "--oa-hairline", "--oa-radius-card", "--oa-dur-base"],
  args: {
    open: control.boolean(false),
    title: control.text("Rename thread"),
    size: control.select(["sm", "md", "lg"], "sm"),
    placement: control.select(["center", "top"], "center"),
    name: control.text("Login redirect")
  },
  render: (h, args, ctx) =>
    h.div.children(
      Button(h, {
        color: "secondary",
        variant: "outline",
        size: "sm",
        onClick: ctx.set("open", true),
        attrs: { "data-testid": "story-dialog-open" },
        children: "Rename"
      }),
      Dialog(h, {
        key: ctx.key,
        open: args.open,
        onClose: ctx.set("open", false),
        title: args.title,
        size: args.size,
        placement: args.placement,
        testId: "story-dialog",
        children: h.div.attrs({ style: "display: flex; flex-direction: column; gap: 12px; padding: 16px" }).children(
          Input(h, {
            value: args.name,
            ariaLabel: "Name",
            onInput: (value) => ctx.set("name", value)
          }),
          Button(h, {
            color: "primary",
            variant: "solid",
            size: "sm",
            onClick: ctx.set("open", false),
            children: "Save"
          })
        )
      })
    ),
  stories: {
    Default: {},
    Open: { args: { open: true } },
    Top: { args: { open: true, placement: "top" } }
  },
  // The trigger, a title of at most three words, and one primary button.
  budget: { words: 6 }
})
