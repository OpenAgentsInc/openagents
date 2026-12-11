import { control, defineStories } from "../library/story.ts"
import {
  MessageFooter,
  MessageGroup,
  MessageHeader,
  MessageInfoToggle,
  MessageLaneButton,
  WorkingRow
} from "./Message.ts"
import { renderMessageRow } from "./MessageRow.ts"

const reply = "The guard reads an expired session and sends you back to login. I fixed the guard."

const base = { thinking: "", activity: [], tools: [], ending: null, streaming: false, turn: 1 }

/**
 * A message is plain text at the left edge: no bubble, avatar, role label,
 * time or badge. Yours is primary ink and the reply is body ink. Copy, retry
 * and fork sit behind `···`. In a shared thread the author's name comes first
 * in muted ink.
 */
export default defineStories({
  group: "Patterns",
  title: "Message",
  covers: [
    "MessageContent",
    "MessageFooter",
    "MessageGroup",
    "MessageHeader",
    "MessageInfoToggle",
    "MessageLaneButton",
    "MessageCopyAction",
    "MessageActions",
    "MessageError",
    "WorkingRow"
  ],
  spec: "COMPONENT-LIBRARY.md#421-message",
  status: "stable",
  tokens: ["--oa-ink-primary", "--oa-ink-body", "--oa-ink-muted", "--oa-sem-alert", "--text-body"],
  args: {
    shared: control.boolean(false),
    ending: control.select(["done", "interrupted", "stopped"], "done"),
    running: control.boolean(false),
    showChrome: control.boolean(false)
  },
  render: (h, args, ctx) =>
    MessageGroup(h, { className: "w-full max-w-[560px]" }).children(
      args.showChrome ? MessageHeader(h).children(h.span("Ada")) : null,
      renderMessageRow(
        h,
        {
          ...base,
          id: "u1",
          role: "user",
          text: "Why does login loop?",
          ...(args.shared ? { author: { accountId: "a1", name: "Ada" } } : {})
        },
        { roomMode: args.shared, onEditPrompt: (text) => ctx.action("Edit", text) }
      ),
      renderMessageRow(
        h,
        {
          ...base,
          id: "a1",
          role: "assistant",
          text: args.running ? "" : reply,
          streaming: args.running,
          ending: args.ending === "done" ? null : args.ending
        },
        {
          roomMode: args.shared,
          prevUserText: "Why does login loop?",
          onRetryPrompt: (text) => ctx.action("Retry", text),
          onForkFromMessage: ({ messageId }) => ctx.action("Fork", messageId)
        }
      ),
      args.running ? WorkingRow(h, { label: "Checking guard" }) : null,
      args.showChrome
        ? MessageFooter(h, { alwaysVisible: true }).children(
            MessageLaneButton(h, {
              icon: "copy",
              label: "Copy message",
              onClick: ctx.action("Copy")
            }),
            MessageInfoToggle(h, {
              key: `${ctx.key}/info`,
              props: { infoText: "Gemini 4 · 42 tok/s" }
            })
          )
        : null
    ),
  stories: {
    Default: {
      play: ({ play, Locator }) => play.expect(Locator.testId("message-fork-a1")).toExist()
    },
    Shared: {
      args: { shared: true },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("user-message-author")).toHaveText("Ada")
    },
    Working: { args: { running: true } },
    MetaChrome: { args: { showChrome: true } },
    Interrupted: {
      args: { ending: "interrupted" },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("turn-interrupted-notice-retry")).toHaveText("Retry")
    },
    Stopped: { args: { ending: "stopped" } }
  }
  // No budget: the words are the conversation.
})
