import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { AttachAutoResizeTextarea, autosizeValueSignature } from "../autoResizeTextarea.ts"
import { Icon } from "../Icon.ts"
import { RingGlyph } from "../RingGlyph.ts"
import { primitiveButton, primitiveTextarea } from "../primitives/ControlPrimitives.ts"

export const SideChatMessage = Schema.Struct({
  id: Schema.String,
  role: Schema.Literals(["user", "assistant"]),
  text: Schema.String,
  createdAtMs: Schema.Number
})
export type SideChatMessage = typeof SideChatMessage.Type

export const SideChatPaneProps = Schema.Struct({
  parentSessionId: Schema.String,
  parentTitle: Schema.String,
  sideChatId: Schema.optional(Schema.NullOr(Schema.String)),
  title: Schema.String,
  messages: Schema.Array(SideChatMessage),
  streaming: Schema.optional(Schema.Boolean),
  promoting: Schema.optional(Schema.Boolean),
  promotedConversationId: Schema.optional(Schema.NullOr(Schema.String)),
  error: Schema.optional(Schema.NullOr(Schema.String)),
  testId: Schema.optional(Schema.String)
})
export type SideChatPaneProps = typeof SideChatPaneProps.Type

export const SideChatPaneEvents = UiSchema.TaggedEnum({
  SentPrompt: { text: Schema.String },
  RequestedPromote: {},
  RequestedOpenPromoted: { conversationId: Schema.String },
  RequestedSendToMain: { text: Schema.String },
  RequestedClear: {}
})
export type SideChatPaneEvents = typeof SideChatPaneEvents.Type

const SideChatPaneModel = Schema.Struct({
  draft: Schema.String
})

const SideChatPaneMessage = UiSchema.TaggedEnum({
  UpdatedDraft: { value: Schema.String },
  Submitted: {},
  ClickedPromote: {},
  ClickedOpenPromoted: { conversationId: Schema.String },
  ClickedSendToMain: { text: Schema.String },
  ClickedClear: {}
})

/**
 * Monochrome Side Chat pane (`/side` & `/btw`) hosted inside a right-panel tab.
 * Lets the user ask quick tangential questions with shared parent-thread context
 * without interrupting the main conversation, and promotes to a full thread on demand.
 */
export const SideChatPane = Html.component({
  name: "SideChatPane",
  props: SideChatPaneProps,
  model: SideChatPaneModel,
  message: SideChatPaneMessage,
  events: SideChatPaneEvents,
  restore: false
}).make({
  init: () => ({ draft: "" }),
  update: {
    UpdatedDraft: ($, { value }) => $.evolve({ draft: value }),
    Submitted: ($) => {
      const text = $.model.draft.trim()
      if (text.length === 0) return $.model
      return $.evolve({ draft: "" }).emit(SideChatPaneEvents.SentPrompt({ text }))
    },
    ClickedPromote: ($) => $.emit(SideChatPaneEvents.RequestedPromote()),
    ClickedOpenPromoted: ($, { conversationId }) =>
      $.emit(SideChatPaneEvents.RequestedOpenPromoted({ conversationId })),
    ClickedSendToMain: ($, { text }) =>
      $.emit(SideChatPaneEvents.RequestedSendToMain({ text })),
    ClickedClear: ($) => $.evolve({ draft: "" }).emit(SideChatPaneEvents.RequestedClear())
  },
  view: (h, model) => {
    const {
      parentTitle,
      title,
      messages,
      streaming,
      promoting,
      promotedConversationId,
      error
    } = h.props
    const hasMessages = messages.length > 0

    return h.div
      .class("flex flex-col h-full min-h-0 bg-surface text-primary")
      .attrs({
        "data-slot": "side-chat-pane",
        "data-testid": h.props.testId ?? "side-chat-pane"
      })
      .children(
        h.div.class("flex items-center justify-between gap-2 px-3 py-2 border-b border-subtle shrink-0").children(
          h.div.class("min-w-0 flex-1").children(
            h.div.class("flex items-center gap-1.5 text-xs font-medium text-primary truncate").children(
              Icon(h, { name: "message-square", size: 13 }),
              h.span.class("truncate").children(title || "Side chat")
            ),
            h.div.class("text-xs text-tertiary truncate").children(
              `Context from: ${parentTitle || "Active thread"}`
            )
          ),
          h.div.class("flex items-center gap-1 shrink-0").children(
            promotedConversationId
              ? primitiveButton(h)
                  .class("inline-flex items-center gap-1 h-7 px-2 rounded-md border border-strong bg-surface-secondary text-xs font-medium text-primary cursor-pointer")
                  .attrs({
                    type: "button",
                    "data-testid": "side-chat-open-promoted-btn"
                  })
                  .on(
                    "click",
                    SideChatPaneMessage.ClickedOpenPromoted({
                      conversationId: promotedConversationId
                    })
                  )
                  .children(
                    Icon(h, { name: "arrow-up-right", size: 12 }),
                    "Open thread"
                  )
              : primitiveButton(h)
                  .class("inline-flex items-center gap-1 h-7 px-2 rounded-md border border-default bg-surface-secondary text-xs text-primary hover:border-strong cursor-pointer disabled:opacity-50")
                  .attrs({
                    type: "button",
                    title: "Promote this side chat into a standalone full conversation",
                    "data-testid": "side-chat-promote-btn"
                  })
                  .prop("disabled", Boolean(promoting) || !hasMessages)
                  .on("click", SideChatPaneMessage.ClickedPromote())
                  .children(
                    Icon(h, { name: "git-fork", size: 12 }),
                    promoting ? "Promoting…" : "Promote to thread"
                  ),
            hasMessages
              ? primitiveButton(h)
                  .class("inline-flex items-center justify-center w-7 h-7 rounded-md text-tertiary hover:text-primary hover:bg-surface-secondary cursor-pointer")
                  .attrs({
                    type: "button",
                    "aria-label": "Clear side chat",
                    title: "New side chat",
                    "data-testid": "side-chat-clear-btn"
                  })
                  .on("click", SideChatPaneMessage.ClickedClear())
                  .children(Icon(h, { name: "trash", size: 12 }))
              : null
          )
        ),

        h.div
          .class("flex-1 min-h-0 overflow-y-auto px-3 py-3 flex flex-col gap-2.5")
          .attrs({ "data-testid": "side-chat-messages" })
          .children(
            !hasMessages
              ? h.div.class("my-auto py-8 text-center flex flex-col items-center gap-2").children(
                  Icon(h, { name: "message-square", size: 20, className: "text-tertiary" }),
                  h.div.class("text-xs font-medium text-primary").children("Quick side conversation"),
                  h.div.class("text-xs text-tertiary max-w-[260px]").children(
                    "Ask a tangential question with /side or /btw without interrupting the main thread. Promote it to a full thread anytime."
                  )
                )
              : null,
            ...messages.map((msg) =>
              h.div
                .key(msg.id)
                .class(
                  msg.role === "user"
                    ? "self-end max-w-[90%] rounded-lg border border-default bg-surface-secondary px-3 py-2 text-xs text-primary whitespace-pre-wrap"
                    : "self-start max-w-[95%] rounded-lg border border-subtle bg-surface px-3 py-2 text-xs text-primary whitespace-pre-wrap flex flex-col gap-1.5"
                )
                .attrs({
                  "data-role": msg.role,
                  "data-testid": `side-chat-msg-${msg.role}`
                })
                .children(
                  h.div.children(msg.text),
                  msg.role === "assistant" && msg.text.trim().length > 0
                    ? h.div.class("flex items-center justify-end gap-1 pt-1 border-t border-subtle").children(
                        primitiveButton(h)
                          .class("inline-flex items-center gap-1 text-xs text-tertiary hover:text-primary cursor-pointer")
                          .attrs({
                            type: "button",
                            "data-testid": "side-chat-send-to-main"
                          })
                          .on("click", SideChatPaneMessage.ClickedSendToMain({ text: msg.text }))
                          .children(
                            Icon(h, { name: "corner-down-left", size: 11 }),
                            "Insert in main chat"
                          )
                      )
                    : null
                )
            ),
            streaming
              ? h.div
                  .class("self-start inline-flex items-center gap-1.5 text-xs text-tertiary px-1")
                  .attrs({ "data-testid": "side-chat-streaming" })
                  .children(
                    RingGlyph(h, { state: "working", size: 12, decorative: true }),
                    "Thinking in side chat…"
                  )
              : null,
            error
              ? h.div
                  .class("rounded-md border border-strong bg-surface-secondary px-2.5 py-2 text-xs text-primary")
                  .attrs({ role: "alert", "data-testid": "side-chat-error" })
                  .children(error)
              : null
          ),

        h.div.class("border-t border-subtle p-2.5 shrink-0 bg-surface").children(
          h.div.class("flex items-end gap-1.5 rounded-lg border border-default bg-surface-secondary px-2.5 py-1.5 focus-within:border-strong").children(
            primitiveTextarea(h)
              .class("flex-1 resize-none bg-transparent text-xs text-primary placeholder:text-tertiary focus:outline-none min-h-[28px] max-h-28 leading-relaxed overflow-x-hidden")
              .attrs({
                rows: "1",
                placeholder: "Ask a side question (/side or /btw)…",
                "aria-label": "Side chat message",
                "data-testid": "side-chat-input",
                "data-autosize-sig": autosizeValueSignature(model.draft),
                "data-autosize-min-rows": "1",
                "data-autosize-max-rows": "6"
              })
              .prop("value", model.draft)
              .onMount(AttachAutoResizeTextarea())
              .on("input", ({ value }) => SideChatPaneMessage.UpdatedDraft({ value }))
              .on("keydown", ({ key, shift, composing }) => {
                if (key === "Enter" && !shift && !composing) {
                  return SideChatPaneMessage.Submitted()
                }
                return undefined
              }),
            primitiveButton(h)
              .class("inline-flex items-center justify-center w-7 h-7 rounded-md border border-default bg-surface text-primary hover:border-strong disabled:opacity-40 cursor-pointer shrink-0")
              .attrs({
                type: "button",
                "aria-label": "Send side chat message",
                "data-testid": "side-chat-send-btn"
              })
              .prop("disabled", model.draft.trim().length === 0 || Boolean(streaming))
              .on("click", SideChatPaneMessage.Submitted())
              .children(Icon(h, { name: "arrow-up", size: 13 }))
          )
        )
      )
  }
})
