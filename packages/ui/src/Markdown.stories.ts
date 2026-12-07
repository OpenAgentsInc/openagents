import { control, defineStories } from "./library/story.ts"
import { MarkdownView } from "./Markdown.ts"

const samples = {
  prose: "Fix the **login redirect**. It loops when the session is `expired`.",
  list: "- Read the route\n- Fix the guard\n- Add a test",
  code: "```ts\nconst next = route ?? \"/chat\"\n```",
  table: "| File | Lines |\n|---|---|\n| Login.ts | 12 |\n| Guard.ts | 4 |"
} as const

export default defineStories({
  group: "Primitives",
  title: "MarkdownView",
  spec: "COMPONENT-LIBRARY.md#421-message",
  status: "draft",
  tokens: ["--oa-ink-body", "--oa-ink-primary", "--text-body", "--text-code"],
  args: {
    sample: control.select(["prose", "list", "code", "table"], "prose"),
    streaming: control.boolean(false)
  },
  render: (h, args) =>
    h.div.attrs({ style: "width: 100%; max-width: 520px" }).children(
      MarkdownView(h, { content: samples[args.sample], streaming: args.streaming })
    ),
  stories: {
    Default: {},
    Streaming: { args: { streaming: true } },
    Samples: { matrix: { sample: "*" } }
  }
  // No budget: the words are the message.
})
