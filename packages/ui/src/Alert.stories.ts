import { Alert } from "./Alert.ts"
import { Button } from "./Button.ts"
import { control, defineStories } from "./library/story.ts"

export default defineStories({
  group: "Primitives",
  title: "Alert",
  spec: "COMPONENT-LIBRARY.md#410-alert",
  status: "draft",
  tokens: ["--oa-sem-alert", "--oa-sem-warn", "--oa-sem-ok", "--oa-sem-info", "--oa-ink-body"],
  args: {
    title: control.text("Connection lost. Reconnecting."),
    color: control.select(["primary", "danger", "success", "info", "discovery", "caution", "warning"], "danger"),
    variant: control.select(["soft", "outline", "solid"], "outline"),
    action: control.boolean(false)
  },
  render: (h, args, ctx) =>
    Alert(h, {
      color: args.color,
      variant: args.variant,
      title: args.title,
      ...(args.action
        ? {
          actions: Button(h, {
            color: "secondary",
            variant: "ghost",
            size: "sm",
            onClick: ctx.action("Retried"),
            children: "Retry"
          })
        }
        : {})
    }),
  stories: {
    Default: {},
    Action: { args: { action: true } },
    Waiting: { args: { color: "warning", title: "Waiting on your approval." } },
    Done: { args: { color: "success", title: "All checks passed." } },
    Matrix: { matrix: { color: "*", variant: "*" } }
  },
  budget: { words: 10 }
})
