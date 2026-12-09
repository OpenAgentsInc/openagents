import { Command, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { Icon } from "@openagentsinc/ui/icons"
import { Alert, Badge, Button, Input } from "@openagentsinc/ui/primitives"
import { fetchSchemaJsonEffect, type HttpJsonError } from "../services/fetchSchemaJson.ts"

export const WaitingQueueLane = Schema.Literals(["up_now", "up_next"])
export type WaitingQueueLane = typeof WaitingQueueLane.Type

export const WaitingQueueItemSchema = Schema.Struct({
  item_id: Schema.String,
  lane: WaitingQueueLane,
  text: Schema.String,
  created_at_ms: Schema.Number,
  updated_at_ms: Schema.Number
})
export type WaitingQueueItem = typeof WaitingQueueItemSchema.Type

export const ChatWaitingQueueBarProps = Schema.Struct({
  sessionId: Schema.String,
  scope: Schema.Literals(["account", "team", "project"]),
  scopeId: Schema.String,
  streaming: Schema.Boolean,
  initialExpanded: Schema.optional(Schema.Boolean)
})
export type ChatWaitingQueueBarProps = typeof ChatWaitingQueueBarProps.Type

const ChatWaitingQueueBarModel = Schema.Struct({
  loadedForSessionId: Schema.String,
  expanded: Schema.Boolean,
  loading: Schema.Boolean,
  busy: Schema.Boolean,
  waitingRevision: Schema.Number,
  upNow: Schema.Array(WaitingQueueItemSchema),
  upNext: Schema.Array(WaitingQueueItemSchema),
  draftLane: WaitingQueueLane,
  draftText: Schema.String,
  notice: Schema.NullOr(Schema.String),
  noticeTone: Schema.Literals(["info", "warning", "danger"])
})

const QueuePayloadSchema = Schema.Struct({
  waitingRevision: Schema.Number,
  upNow: Schema.Array(WaitingQueueItemSchema),
  upNext: Schema.Array(WaitingQueueItemSchema)
})

const ChatWaitingQueueBarMessage = UiSchema.TaggedEnum({
  AutoLoad: { sessionId: Schema.String, scope: Schema.Literals(["account", "team", "project"]), scopeId: Schema.String },
  ToggledExpanded: {},
  ClickedRefresh: {},
  SelectedDraftLane: { lane: WaitingQueueLane },
  ChangedDraftText: { value: Schema.String },
  SubmittedEnqueue: {},
  ClickedMoveItem: { itemId: Schema.String, targetLane: WaitingQueueLane, targetIndex: Schema.Number },
  ClickedRemoveItem: { itemId: Schema.String },
  SettledQueueLoad: {
    sessionId: Schema.String,
    ok: Schema.Boolean,
    payload: Schema.NullOr(QueuePayloadSchema),
    notice: Schema.NullOr(Schema.String)
  },
  SettledQueueMutation: {
    ok: Schema.Boolean,
    conflict: Schema.Boolean,
    payload: Schema.NullOr(QueuePayloadSchema),
    notice: Schema.NullOr(Schema.String)
  }
})
type ChatWaitingQueueBarMessage = typeof ChatWaitingQueueBarMessage.Type

const RawInvokeEnvelope = Schema.Struct({
  result: Schema.optional(Schema.Unknown),
  error: Schema.optional(Schema.Unknown)
})

const recOf = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {}

const parseWaitingItems = (raw: unknown, fallbackLane: WaitingQueueLane): ReadonlyArray<WaitingQueueItem> => {
  if (!Array.isArray(raw)) return []
  const items: Array<WaitingQueueItem> = []
  for (const row of raw) {
    const r = recOf(row)
    const itemId = typeof r["item_id"] === "string" ? r["item_id"] : ""
    const text = typeof r["text"] === "string" ? r["text"] : ""
    if (!itemId) continue
    items.push({
      item_id: itemId,
      lane: r["lane"] === "up_now" ? "up_now" : r["lane"] === "up_next" ? "up_next" : fallbackLane,
      text,
      created_at_ms: typeof r["created_at_ms"] === "number" ? r["created_at_ms"] : 0,
      updated_at_ms: typeof r["updated_at_ms"] === "number" ? r["updated_at_ms"] : 0
    })
  }
  return items
}

const parseQueueResult = (raw: unknown): typeof QueuePayloadSchema.Type => {
  const r = recOf(raw)
  return {
    waitingRevision: typeof r["waiting_revision"] === "number" ? r["waiting_revision"] : 0,
    upNow: parseWaitingItems(r["up_now"], "up_now"),
    upNext: parseWaitingItems(r["up_next"], "up_next")
  }
}

const invokeWaitingAction = (args: {
  readonly action: string
  readonly scope: "account" | "team" | "project"
  readonly scopeId: string
  readonly input: Record<string, unknown>
}) =>
  fetchSchemaJsonEffect("/api/v1/invoke", RawInvokeEnvelope, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      action: args.action,
      scope: args.scope,
      scope_id: args.scopeId,
      input: args.input,
      options: { version: 1 }
    }),
    errorFallback: `Action ${args.action} failed`
  })

const isRevisionConflictError = (err: HttpJsonError): boolean =>
  err.status === 409 ||
  err.code === "revision_conflict" ||
  err.message.toLowerCase().includes("revision_conflict")

const LoadWaitingQueueCommand = Command.make(
  "openagents/LoadWaitingQueue",
  {
    args: {
      sessionId: Schema.String,
      scope: Schema.Literals(["account", "team", "project"]),
      scopeId: Schema.String
    },
    mode: "switch"
  },
  ({ sessionId, scope, scopeId }) =>
    invokeWaitingAction({
      action: "openagents.agent_session.waiting_list",
      scope,
      scopeId,
      input: { session_id: sessionId }
    }).pipe(
      Effect.map((env) =>
        ChatWaitingQueueBarMessage.SettledQueueLoad({
          sessionId,
          ok: true,
          payload: parseQueueResult(env.result),
          notice: null
        })
      ),
      Effect.catch((err: HttpJsonError) =>
        Effect.succeed(
          ChatWaitingQueueBarMessage.SettledQueueLoad({
            sessionId,
            ok: false,
            payload: null,
            notice: err.status === 404 ? null : err.message
          })
        )
      )
    )
)

const EnqueueWaitingItemCommand = Command.make(
  "openagents/EnqueueWaitingItem",
  {
    args: {
      sessionId: Schema.String,
      scope: Schema.Literals(["account", "team", "project"]),
      scopeId: Schema.String,
      lane: WaitingQueueLane,
      text: Schema.String,
      expectedRevision: Schema.Number
    },
    mode: "queue"
  },
  ({ sessionId, scope, scopeId, lane, text, expectedRevision }) =>
    invokeWaitingAction({
      action: "openagents.agent_session.waiting_enqueue",
      scope,
      scopeId,
      input: {
        session_id: sessionId,
        lane,
        text,
        expected_waiting_revision: expectedRevision
      }
    }).pipe(
      Effect.map((env) =>
        ChatWaitingQueueBarMessage.SettledQueueMutation({
          ok: true,
          conflict: false,
          payload: parseQueueResult(env.result),
          notice: lane === "up_now" ? "Queued into Up now (steer)." : "Queued into Up next (follow-up)."
        })
      ),
      Effect.catch((err: HttpJsonError) =>
        Effect.succeed(
          ChatWaitingQueueBarMessage.SettledQueueMutation({
            ok: false,
            conflict: isRevisionConflictError(err),
            payload: null,
            notice: isRevisionConflictError(err)
              ? "Queue revision conflict (409) — refreshed to latest revision."
              : err.message
          })
        )
      )
    )
)

const MoveWaitingItemCommand = Command.make(
  "openagents/MoveWaitingItem",
  {
    args: {
      sessionId: Schema.String,
      scope: Schema.Literals(["account", "team", "project"]),
      scopeId: Schema.String,
      itemId: Schema.String,
      targetLane: WaitingQueueLane,
      targetIndex: Schema.Number,
      expectedRevision: Schema.Number
    },
    mode: "queue"
  },
  ({ sessionId, scope, scopeId, itemId, targetLane, targetIndex, expectedRevision }) =>
    invokeWaitingAction({
      action: "openagents.agent_session.waiting_move",
      scope,
      scopeId,
      input: {
        session_id: sessionId,
        item_id: itemId,
        target_lane: targetLane,
        target_index: targetIndex,
        expected_waiting_revision: expectedRevision
      }
    }).pipe(
      Effect.map((env) =>
        ChatWaitingQueueBarMessage.SettledQueueMutation({
          ok: true,
          conflict: false,
          payload: parseQueueResult(env.result),
          notice: null
        })
      ),
      Effect.catch((err: HttpJsonError) =>
        Effect.succeed(
          ChatWaitingQueueBarMessage.SettledQueueMutation({
            ok: false,
            conflict: isRevisionConflictError(err),
            payload: null,
            notice: isRevisionConflictError(err)
              ? "Queue revision conflict (409) — refreshed to latest revision."
              : err.message
          })
        )
      )
    )
)

const RemoveWaitingItemCommand = Command.make(
  "openagents/RemoveWaitingItem",
  {
    args: {
      sessionId: Schema.String,
      scope: Schema.Literals(["account", "team", "project"]),
      scopeId: Schema.String,
      itemId: Schema.String,
      expectedRevision: Schema.Number
    },
    mode: "queue"
  },
  ({ sessionId, scope, scopeId, itemId, expectedRevision }) =>
    invokeWaitingAction({
      action: "openagents.agent_session.waiting_remove",
      scope,
      scopeId,
      input: {
        session_id: sessionId,
        item_id: itemId,
        expected_waiting_revision: expectedRevision
      }
    }).pipe(
      Effect.map((env) =>
        ChatWaitingQueueBarMessage.SettledQueueMutation({
          ok: true,
          conflict: false,
          payload: parseQueueResult(env.result),
          notice: null
        })
      ),
      Effect.catch((err: HttpJsonError) =>
        Effect.succeed(
          ChatWaitingQueueBarMessage.SettledQueueMutation({
            ok: false,
            conflict: isRevisionConflictError(err),
            payload: null,
            notice: isRevisionConflictError(err)
              ? "Queue revision conflict (409) — refreshed to latest revision."
              : err.message
          })
        )
      )
    )
)

/**
 * Darklit two-lane waiting queue bar (`up_now` steer vs `up_next` follow-up) with
 * CAS `expected_waiting_revision` lane reorder/move, remove, and `409 revision_conflict` refresh.
 */
export const ChatWaitingQueueBar = Html.component({
  name: "ChatWaitingQueueBar",
  props: ChatWaitingQueueBarProps,
  model: ChatWaitingQueueBarModel,
  message: ChatWaitingQueueBarMessage,
  restore: false
}).make({
  init: (ctx) => ({
    loadedForSessionId: "",
    expanded: ctx.props.initialExpanded === true,
    loading: false,
    busy: false,
    waitingRevision: 0,
    upNow: [],
    upNext: [],
    draftLane: ctx.props.streaming ? ("up_now" as const) : ("up_next" as const),
    draftText: "",
    notice: null,
    noticeTone: "info" as const
  }),

  subscriptions: ({ props, model }) => {
    const sid = props.sessionId.trim()
    if (!sid || model.loadedForSessionId === sid || model.loading) return []
    return [
      Subscription.make(
        `openagents/WaitingQueueAutoLoad/${sid}`,
        Stream.make(
          ChatWaitingQueueBarMessage.AutoLoad({
            sessionId: sid,
            scope: props.scope,
            scopeId: props.scopeId
          })
        )
      )
    ]
  },

  update: {
    AutoLoad: ($, message) =>
      $.evolve({
        loadedForSessionId: message.sessionId,
        loading: true,
        notice: null
      }).run(
        LoadWaitingQueueCommand.make({
          sessionId: message.sessionId,
          scope: message.scope,
          scopeId: message.scopeId
        })
      ),

    ToggledExpanded: ($) => $.evolve({ expanded: !$.model.expanded }),

    ClickedRefresh: ($) => {
      const sessionId = $.props.sessionId.trim()
      if (!sessionId) return $.model
      return $.evolve({ loading: true, notice: null }).run(
        LoadWaitingQueueCommand.make({
          sessionId,
          scope: $.props.scope,
          scopeId: $.props.scopeId
        })
      )
    },

    SelectedDraftLane: ($, message) => $.evolve({ draftLane: message.lane }),

    ChangedDraftText: ($, message) => $.evolve({ draftText: message.value }),

    SubmittedEnqueue: ($) => {
      const sessionId = $.props.sessionId.trim()
      const text = $.model.draftText.trim()
      if (!sessionId || text.length === 0 || $.model.busy) return $.model
      return $.evolve({ busy: true, notice: null }).run(
        EnqueueWaitingItemCommand.make({
          sessionId,
          scope: $.props.scope,
          scopeId: $.props.scopeId,
          lane: $.model.draftLane,
          text,
          expectedRevision: $.model.waitingRevision
        })
      )
    },

    ClickedMoveItem: ($, message) => {
      const sessionId = $.props.sessionId.trim()
      if (!sessionId || $.model.busy) return $.model
      return $.evolve({ busy: true, notice: null }).run(
        MoveWaitingItemCommand.make({
          sessionId,
          scope: $.props.scope,
          scopeId: $.props.scopeId,
          itemId: message.itemId,
          targetLane: message.targetLane,
          targetIndex: message.targetIndex,
          expectedRevision: $.model.waitingRevision
        })
      )
    },

    ClickedRemoveItem: ($, message) => {
      const sessionId = $.props.sessionId.trim()
      if (!sessionId || $.model.busy) return $.model
      return $.evolve({ busy: true, notice: null }).run(
        RemoveWaitingItemCommand.make({
          sessionId,
          scope: $.props.scope,
          scopeId: $.props.scopeId,
          itemId: message.itemId,
          expectedRevision: $.model.waitingRevision
        })
      )
    },

    SettledQueueLoad: ($, message) => {
      if (message.sessionId !== $.props.sessionId.trim()) return $.model
      if (!message.ok || !message.payload) {
        return $.evolve({
          loading: false,
          notice: message.notice,
          noticeTone: message.notice ? ("danger" as const) : ("info" as const)
        })
      }
      return $.evolve({
        loading: false,
        waitingRevision: message.payload.waitingRevision,
        upNow: message.payload.upNow,
        upNext: message.payload.upNext,
        expanded:
          $.model.expanded ||
          message.payload.upNow.length + message.payload.upNext.length > 0
      })
    },

    SettledQueueMutation: ($, message) => {
      const sessionId = $.props.sessionId.trim()
      if (message.ok && message.payload) {
        return $.evolve({
          busy: false,
          waitingRevision: message.payload.waitingRevision,
          upNow: message.payload.upNow,
          upNext: message.payload.upNext,
          draftText: message.notice ? "" : $.model.draftText,
          notice: message.notice,
          noticeTone: "info" as const
        })
      }
      if (message.conflict && sessionId) {
        return $.evolve({
          busy: false,
          loading: true,
          notice: message.notice,
          noticeTone: "warning" as const
        }).run(
          LoadWaitingQueueCommand.make({
            sessionId,
            scope: $.props.scope,
            scopeId: $.props.scopeId
          })
        )
      }
      return $.evolve({
        busy: false,
        notice: message.notice,
        noticeTone: "danger" as const
      })
    }
  },

  view: (h, model) => {
    const totalCount = model.upNow.length + model.upNext.length
    if (totalCount === 0 && !model.notice) {
      return h.div.attrs({ hidden: "", "aria-hidden": "true" })
    }
    const isExpanded = model.expanded || totalCount > 0

    const renderLaneItems = (lane: WaitingQueueLane, items: ReadonlyArray<WaitingQueueItem>) =>
      h.div
        .attrs({
          "data-testid": lane === "up_now" ? "waiting-lane-up-now" : "waiting-lane-up-next"
        })
        .class("flex flex-col gap-1.5")
        .children(
          h.div.class("flex items-center justify-between gap-2").children(
            h.div.class("flex items-center gap-1.5").children(
              Icon(h, { name: lane === "up_now" ? "zap" : "clock", size: 12 }),
              h.span
                .class("text-[11px] font-medium text-secondary")
                .children(lane === "up_now" ? "Up now (steer)" : "Up next (follow-up)"),
              Badge(h, {
                color: lane === "up_now" ? "warning" : "secondary",
                variant: "soft",
                size: "sm",
                children: String(items.length)
              })
            )
          ),
          items.length === 0
            ? h.div
                .class("text-[11px] text-tertiary")
                .children(lane === "up_now" ? "No live steer messages queued." : "No follow-up messages queued.")
            : h.div.class("flex flex-col gap-1").children(
                ...items.map((item, idx) =>
                  h.div
                    .key(item.item_id)
                    .attrs({ "data-testid": `waiting-item-${item.item_id}` })
                    .class(
                      "flex items-center justify-between gap-2 rounded-md border border-subtle bg-surface-secondary px-2 py-1 text-xs"
                    )
                    .children(
                      h.span.class("min-w-0 flex-1 truncate text-primary").children(item.text),
                      h.div.class("flex shrink-0 items-center gap-1").children(
                        idx > 0
                          ? Button(h, {
                              variant: "ghost",
                              color: "secondary",
                              size: "2xs",
                              attrs: {
                                "aria-label": `Move up ${item.text}`,
                                "data-testid": `waiting-move-up-${item.item_id}`
                              },
                              disabled: model.busy,
                              loading: model.busy,
                              onClick: ChatWaitingQueueBarMessage.ClickedMoveItem({
                                itemId: item.item_id,
                                targetLane: lane,
                                targetIndex: idx - 1
                              }),
                              children: Icon(h, { name: "arrow-up", size: 11 })
                            })
                          : null,
                        Button(h, {
                          variant: "soft",
                          color: lane === "up_now" ? "secondary" : "warning",
                          size: "2xs",
                          attrs: {
                            "data-testid":
                              lane === "up_now"
                                ? `waiting-move-next-${item.item_id}`
                                : `waiting-move-now-${item.item_id}`
                          },
                          disabled: model.busy,
                          loading: model.busy,
                          onClick: ChatWaitingQueueBarMessage.ClickedMoveItem({
                            itemId: item.item_id,
                            targetLane: lane === "up_now" ? "up_next" : "up_now",
                            targetIndex: lane === "up_now" ? model.upNext.length : model.upNow.length
                          }),
                          children: lane === "up_now" ? "Move to Up next" : "Promote to Up now"
                        }),
                        Button(h, {
                          variant: "ghost",
                          color: "danger",
                          size: "2xs",
                          attrs: {
                            "aria-label": `Remove ${item.text}`,
                            "data-testid": `waiting-remove-${item.item_id}`
                          },
                          disabled: model.busy,
                          loading: model.busy,
                          onClick: ChatWaitingQueueBarMessage.ClickedRemoveItem({
                            itemId: item.item_id
                          }),
                          children: Icon(h, { name: "x", size: 11 })
                        })
                      )
                    )
                )
              )
        )

    return h.section
      .attrs({
        "data-testid": "chat-waiting-queue-bar",
        "data-waiting-revision": String(model.waitingRevision)
      })
      .class("mb-2 flex flex-col gap-2 rounded-lg border border-subtle bg-surface-tertiary px-2.5 py-2")
      .children(
        h.div.class("flex flex-wrap items-center justify-between gap-2").children(
          h.div.class("flex items-center gap-1.5").children(
            Button(h, {
              variant: "ghost",
              color: "secondary",
              size: "xs",
              attrs: { "data-testid": "waiting-queue-toggle" },
              onClick: ChatWaitingQueueBarMessage.ToggledExpanded(),
              children: [
                Icon(h, { name: "layers", size: 13 }),
                h.span("Queue"),
                Badge(h, {
                  color: model.upNow.length > 0 ? "warning" : "secondary",
                  variant: "soft",
                  size: "sm",
                  children: `Up now ${model.upNow.length}`
                }),
                Badge(h, {
                  color: "secondary",
                  variant: "soft",
                  size: "sm",
                  children: `Up next ${model.upNext.length}`
                })
              ]
            }),
            h.span
              .attrs({ "data-testid": "waiting-queue-revision" })
              .class("text-[11px] text-tertiary")
              .children(`rev ${model.waitingRevision}`)
          ),
          Button(h, {
            variant: "ghost",
            color: "secondary",
            size: "xs",
            attrs: {
              "aria-label": "Refresh waiting queue",
              "data-testid": "waiting-queue-refresh"
            },
            disabled: model.loading || model.busy,
            onClick: ChatWaitingQueueBarMessage.ClickedRefresh(),
            children: Icon(h, { name: "refresh", size: 12 })
          })
        ),

        model.notice
          ? h.div
              .attrs({ "data-testid": "waiting-queue-notice" })
              .children(
                Alert(h, {
                  color: model.noticeTone,
                  variant: "soft",
                  description: model.notice
                })
              )
          : null,

        isExpanded
          ? h.div.class("flex flex-col gap-2").children(
              renderLaneItems("up_now", model.upNow),
              renderLaneItems("up_next", model.upNext),
              h.div.class("flex flex-wrap items-center gap-1.5 border-t border-subtle pt-2").children(
                Button(h, {
                  variant: model.draftLane === "up_now" ? "soft" : "ghost",
                  color: model.draftLane === "up_now" ? "warning" : "secondary",
                  size: "xs",
                  attrs: { "data-testid": "waiting-draft-lane-up-now" },
                  onClick: ChatWaitingQueueBarMessage.SelectedDraftLane({ lane: "up_now" }),
                  children: "Up now"
                }),
                Button(h, {
                  variant: model.draftLane === "up_next" ? "soft" : "ghost",
                  color: model.draftLane === "up_next" ? "primary" : "secondary",
                  size: "xs",
                  attrs: { "data-testid": "waiting-draft-lane-up-next" },
                  onClick: ChatWaitingQueueBarMessage.SelectedDraftLane({ lane: "up_next" }),
                  children: "Up next"
                }),
                h.div.class("min-w-[180px] flex-1").children(
                  Input(h, {
                    value: model.draftText,
                    size: "sm",
                    placeholder:
                      model.draftLane === "up_now"
                        ? "Queue live steer instruction..."
                        : "Queue follow-up message...",
                    ariaLabel: "Queue message text",
                    testId: "waiting-enqueue-input",
                    onInput: (value) => ChatWaitingQueueBarMessage.ChangedDraftText({ value }),
                    onKeyDown: (ev) =>
                      ev.key === "Enter" && !ev.shift && !ev.composing
                        ? ChatWaitingQueueBarMessage.SubmittedEnqueue()
                        : undefined
                  })
                ),
                Button(h, {
                  variant: "solid",
                  color: "primary",
                  size: "xs",
                  attrs: { "data-testid": "waiting-enqueue-submit" },
                  disabled: model.busy || model.draftText.trim().length === 0,
                  loading: model.busy,
                  onClick: ChatWaitingQueueBarMessage.SubmittedEnqueue(),
                  children: "Queue"
                })
              )
            )
          : null
      )
  }
})
