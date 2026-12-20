import type { SideChatMessage } from "./SideChatPane.ts"
import { control, defineStories } from "../library/story.ts"
import { SideChatPane } from "./SideChatPane.ts"

const sampleMessages: ReadonlyArray<SideChatMessage> = [
  {
    id: "m-1",
    role: "user",
    text: "Why isolate retries here?",
    createdAtMs: 1_766_220_000_000
  },
  {
    id: "m-2",
    role: "assistant",
    text: "It keeps active streaming turns responsive.",
    createdAtMs: 1_766_220_002_000
  }
]

export default defineStories({
  group: "Patterns",
  title: "SideChatPane",
  tokens: ["--oa-surface-0", "--oa-surface-1", "--oa-hairline"],
  args: {
    streaming: control.boolean(false),
    empty: control.boolean(false)
  },
  render: (h, args, ctx) =>
    h.div
      .class("overflow-hidden rounded-xl border border-subtle")
      .attrs({ style: "width: 100%; max-width: 380px; height: 360px" })
      .children(
        SideChatPane(h, {
          key: `${ctx.key}-side-chat`,
          props: {
            parentSessionId: "sess-1",
            parentTitle: "Queue refactor",
            sideChatId: "side-1",
            title: "Retry note",
            messages: args.empty ? [] : sampleMessages,
            streaming: args.streaming,
            testId: `${ctx.key}-side-pane`
          },
          onEmit: {
            SentPrompt: ({ text }) => ctx.action("SentPrompt", text),
            RequestedPromote: () => ctx.action("Promote"),
            RequestedOpenPromoted: ({ conversationId }) =>
              ctx.action("OpenPromoted", conversationId),
            RequestedSendToMain: ({ text }) => ctx.action("SendToMain", text),
            RequestedClear: () => ctx.action("Clear")
          }
        })
      ),
  stories: {
    Default: {},
    Streaming: { args: { streaming: true } },
    Empty: { args: { empty: true } }
  }
})
