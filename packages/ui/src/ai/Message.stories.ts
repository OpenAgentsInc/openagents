import { control, defineStories } from "../library/story.ts"
import { MarkdownView } from "../Markdown.ts"
import { Bubble, BubbleContent, Message, MessageContent, MessageCopyAction, MessageFooter } from "./Message.ts"

const reply = "The guard reads an expired session and sends you back to login. I fixed the guard."

export default defineStories({
  group: "Patterns",
  title: "Message",
  covers: ["MessageContent", "MessageFooter", "MessageCopyAction", "Bubble", "BubbleContent"],
  spec: "COMPONENT-LIBRARY.md#421-message",
  status: "draft",
  tokens: ["--oa-ink-primary", "--oa-ink-body", "--text-body"],
  args: {
    align: control.select(["start", "end"], "start"),
    bubble: control.select(["default", "secondary", "muted", "outline", "ghost", "destructive"], "ghost"),
    copy: control.boolean(false)
  },
  render: (h, args, ctx) =>
    h.div.attrs({ style: "width: 100%; max-width: 560px" }).children(
      Message(h, { align: args.align }).children(
        MessageContent(h).children(
          args.align === "end"
            ? Bubble(h, { align: "end", variant: args.bubble }).children(
              BubbleContent(h, { children: "Why does login loop?" })
            )
            : MarkdownView(h, { content: reply, className: "oa-ai-prose" }),
          args.copy
            ? MessageFooter(h).children(
              MessageCopyAction(h, { key: `${ctx.key}/copy`, text: reply, ariaLabel: "Copy reply" })
            )
            : null
        )
      )
    ),
  stories: {
    Default: {},
    User: { args: { align: "end" } },
    Actions: { args: { copy: true } },
    Bubbles: { args: { align: "end" }, matrix: { bubble: "*" } }
  }
  // No budget: the words are the conversation.
})
