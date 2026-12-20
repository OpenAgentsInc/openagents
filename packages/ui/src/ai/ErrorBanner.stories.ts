import { control, defineStories } from "../library/story.ts"
import { ErrorBanner } from "./ErrorBanner.ts"

export default defineStories({
  group: "Patterns",
  title: "ErrorBanner",
  tokens: ["--oa-hairline", "--oa-danger"],
  args: {
    rawError: control.text("Connection timed out while streaming response."),
    source: control.select(["composer", "worker", "stream"], "stream"),
    dismissible: control.boolean(true)
  },
  render: (h, args, ctx) =>
    h.div.attrs({ style: "width: 100%; max-width: 560px" }).children(
      ErrorBanner(h, {
        key: `${ctx.key}-err`,
        props: {
          rawError: args.rawError,
          source: args.source,
          dismissible: args.dismissible,
          testId: `${ctx.key}-error-banner`
        },
        onEmit: {
          Dismissed: () => ctx.action("Dismissed")
        }
      })
    ),
  stories: {
    Default: {},
    WorkerFailure: {
      args: {
        source: "worker",
        rawError: "Sandbox process exited with code 1."
      }
    },
    Pinned: { args: { dismissible: false } }
  },
  budget: { words: 35 }
})
