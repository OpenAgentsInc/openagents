import { control, defineStories } from "./library/story.ts"
import { UndoToast } from "./UndoToast.ts"

export default defineStories({
  group: "Primitives",
  title: "UndoToast",
  spec: "COMPONENT-LIBRARY.md#415-toast",
  status: "draft",
  tokens: ["--oa-surface-1", "--oa-hairline", "--oa-radius-card"],
  args: {
    label: control.text("Thread archived"),
    action: control.select(["archive", "pin", "settle", "snooze", "delete"], "archive"),
    busy: control.boolean(false),
    shown: control.boolean(true)
  },
  render: (h, args, ctx) =>
    UndoToast(h, {
      key: ctx.key,
      props: {
        toast: args.shown
          ? {
            id: "story-toast",
            conversationId: "story-thread",
            title: "Login redirect",
            action: args.action,
            label: args.label,
            createdAtMs: 0,
            expiresAtMs: 5000
          }
          : null,
        busy: args.busy,
        testId: "story-toast"
      },
      onEmit: {
        RequestedUndo: () => ctx.set("shown", false),
        RequestedDismiss: () => ctx.set("shown", false)
      }
    }),
  stories: {
    Default: {},
    Busy: { args: { busy: true } },
    Dismissed: { args: { shown: false } }
  },
  // One line of at most eight words, with the action and its shortcut.
  budget: { words: 8 }
})
