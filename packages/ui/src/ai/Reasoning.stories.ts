import { control, defineStories } from "../library/story.ts"
import { Reasoning } from "./Reasoning.ts"

export default defineStories({
  group: "Patterns",
  title: "Reasoning",
  spec: "COMPONENT-LIBRARY.md#422-executionrail",
  status: "draft",
  tokens: ["--oa-ink-muted", "--oa-hairline"],
  args: {
    streaming: control.boolean(false),
    defaultOpen: control.boolean(true)
  },
  render: (h, args, ctx) =>
    h.div.attrs({ style: "width: 100%; max-width: 560px" }).children(
      Reasoning(h, {
        key: `${ctx.key}/${args.defaultOpen ? "open" : "closed"}`,
        props: {
          text: "The guard runs before the session refresh, so it sees an expired session.",
          streaming: args.streaming,
          durationSeconds: 4,
          defaultOpen: args.defaultOpen
        }
      })
    ),
  stories: {
    Default: {},
    Streaming: { args: { streaming: true } },
    Folded: { args: { defaultOpen: false } }
  }
})
