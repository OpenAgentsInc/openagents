import { control, defineStories } from "../library/story.ts"
import { BrowserSignInCard } from "./BrowserSignInCard.ts"

export default defineStories({
  group: "Patterns",
  title: "BrowserSignInCard",
  tokens: ["--oa-surface-1", "--oa-hairline", "--oa-radius-card"],
  args: {
    status: control.select(["awaiting_signin", "active", "expired", "revoked"], "awaiting_signin"),
    initialInControl: control.boolean(false),
    submitting: control.boolean(false)
  },
  render: (h, args, ctx) =>
    h.div.attrs({ style: "width: 100%; max-width: 520px" }).children(
      BrowserSignInCard(h, {
        key: `${ctx.key}-${args.status}-${String(args.initialInControl)}`,
        props: {
          sessionId: "bs-1",
          origin: "https://github.com",
          label: "Continue in browser",
          status: args.status,
          initialInControl: args.initialInControl,
          submitting: args.submitting,
          testId: `${ctx.key}-browser-auth`
        },
        onEmit: {
          RequestedTakeControl: ({ origin }) => ctx.action("TakeControl", origin),
          RequestedHandBack: ({ origin }) => ctx.action("HandBack", origin),
          RequestedCancel: ({ origin }) => ctx.action("Cancel", origin)
        }
      })
    ),
  stories: {
    Default: {},
    InControl: { args: { initialInControl: true } },
    Active: { args: { status: "active" } },
    Expired: { args: { status: "expired" } }
  }
})
