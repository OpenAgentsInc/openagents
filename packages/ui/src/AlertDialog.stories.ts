import { AlertDialog } from "./AlertDialog.ts"
import { Button } from "./Button.ts"
import { control, defineStories } from "./library/story.ts"

export default defineStories({
  group: "Primitives",
  title: "AlertDialog",
  spec: "COMPONENT-LIBRARY.md#413-dialog-drawer-sheet",
  status: "draft",
  tokens: ["--oa-surface-1", "--oa-hairline", "--oa-radius-card", "--oa-sem-alert"],
  args: {
    open: control.boolean(false),
    title: control.text("Delete thread"),
    description: control.text("This can't be undone."),
    confirmLabel: control.text("Delete"),
    confirmColor: control.select(["danger", "primary"], "danger"),
    busy: control.boolean(false)
  },
  render: (h, args, ctx) =>
    h.div.children(
      Button(h, {
        color: "danger",
        variant: "ghost",
        size: "sm",
        onClick: ctx.set("open", true),
        attrs: { "data-testid": "story-alert-dialog-open" },
        children: "Delete"
      }),
      AlertDialog(h, {
        key: ctx.key,
        open: args.open,
        onCancel: ctx.set("open", false),
        onConfirm: ctx.set("open", false),
        title: args.title,
        description: args.description,
        confirmLabel: args.confirmLabel,
        cancelLabel: "Cancel",
        confirmColor: args.confirmColor,
        busy: args.busy,
        testId: "story-alert-dialog"
      })
    ),
  stories: {
    Default: {},
    Open: { args: { open: true } },
    Busy: { args: { open: true, busy: true } }
  },
  // The trigger, a title, one line, and two buttons.
  budget: { words: 10 }
})
