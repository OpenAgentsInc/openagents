import { control, defineStories } from "../library/story.ts"
import { ChainOfThought } from "./ChainOfThought.ts"

export default defineStories({
  group: "Patterns",
  title: "ChainOfThought",
  spec: "COMPONENT-LIBRARY.md#422-executionrail",
  status: "draft",
  tokens: ["--oa-hairline", "--oa-ink-muted"],
  args: {
    streaming: control.boolean(false),
    defaultOpen: control.boolean(true)
  },
  render: (h, args, ctx) =>
    h.div.attrs({ style: "width: 100%; max-width: 560px" }).children(
      ChainOfThought(h, {
        key: `${ctx.key}/${args.defaultOpen ? "open" : "closed"}`,
        props: {
          streaming: args.streaming,
          answering: !args.streaming,
          defaultOpen: args.defaultOpen,
          tools: [
            {
              id: "status",
              kind: "command",
              command: "git status -sb",
              path: "",
              found: true,
              exit: 0,
              timedOut: false,
              output: "## main"
            },
            {
              id: "read",
              kind: "view",
              command: "",
              path: "src/Guard.ts",
              found: true,
              exit: null,
              timedOut: false,
              output: ""
            }
          ]
        }
      })
    ),
  stories: {
    Default: {},
    Streaming: { args: { streaming: true } },
    Folded: { args: { defaultOpen: false } }
  }
})
