import { Command, Component } from "effect/ui"
import { Effect, Schema } from "effect"
import { dispatchComposerContextChip } from "@openagentsinc/ui/composer/prosemirror"
import { isAppThreadViewBacked, isAppThreadViewSplitWidth } from "../threadViews.ts"
import { defineAppUpdateHandlers } from "./types.ts"

/** Scrolls the stream to one message, once the stream is on screen again. */
const ScrollAppThreadToMessage = Command.make(
  "openagents/ScrollAppThreadToMessage",
  { args: { messageId: Schema.String }, mode: "switch" },
  ({ messageId }) =>
    Effect.sync(() => {
      if (typeof document === "undefined") return Component.noop
      const scroll = () => {
        for (const el of document.querySelectorAll<HTMLElement>(".oa-app-msg[data-message-id]")) {
          if (el.dataset["messageId"] === messageId) {
            el.scrollIntoView({ block: "start" })
            return
          }
        }
      }
      if (typeof requestAnimationFrame === "function") requestAnimationFrame(scroll)
      else scroll()
      return Component.noop
    })
)

const SendThreadTerminalSelection = Command.make(
  "openagents/SendThreadTerminalSelection",
  {
    args: {
      terminalId: Schema.String,
      terminalLabel: Schema.String,
      text: Schema.String,
      lineStart: Schema.Number,
      lineEnd: Schema.Number
    },
    mode: "queue"
  },
  (selection) =>
    Effect.sync(() => {
      dispatchComposerContextChip({
        id: `term_${selection.terminalId}_${selection.lineStart}_${selection.lineEnd}_${Date.now()}`,
        ...selection
      })
      return Component.noop
    })
)

export const threadViewsHandlers = defineAppUpdateHandlers({
  SelectedThreadView: ($, { view }) =>
    isAppThreadViewBacked($.model.threadViewCaps, view) ? $.evolve({ threadView: view }) : $.model,

  ToggledThreadViewSplit: ($) => $.evolve({ threadViewSplit: !$.model.threadViewSplit }),

  // `>` on a Structure row opens that point in the stream.
  OpenedStructurePoint: ($, { messageId }) =>
    $.evolve({
      ...($.model.threadViewSplit && isAppThreadViewSplitWidth() ? {} : { threadView: "thread" as const })
    }).run(ScrollAppThreadToMessage.make({ messageId })),

  // A view this host stopped backing closes, so no dead pane stays open.
  ThreadViewCapsProbed: ($, { caps }) =>
    $.evolve({
      threadViewCaps: caps,
      ...(isAppThreadViewBacked(caps, $.model.threadView) ? {} : { threadView: "thread" as const })
    }),

  SentThreadTerminalSelection: ($, selection) => $.run(SendThreadTerminalSelection.make(selection))
})
