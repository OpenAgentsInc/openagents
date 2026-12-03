import { Command, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import {
  displayHostForBrowserOrigin,
  EMPTY_BROWSER_SESSIONS_LIST_RESPONSE,
  type BrowserSessionStatus
} from "@openagentsinc/shared/browser-policy.ts"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemTitle
} from "@openagentsinc/ui/ai"
import { Icon } from "@openagentsinc/ui/icons"
import {
  Alert,
  Badge,
  Button,
  LoadingIndicator
} from "@openagentsinc/ui/primitives"
import {
  BrowserSessionsQuery,
  WipeBrowserSessionAck,
  WipeBrowserSessionCommand
} from "../queries/BrowserSessionQueries.ts"

export const ConnectedBrowserSessionsSectionProps = Schema.Struct({
  signedIn: Schema.optional(Schema.Boolean)
})
export type ConnectedBrowserSessionsSectionProps =
  typeof ConnectedBrowserSessionsSectionProps.Type

const ConnectedBrowserSessionsSectionModel = Schema.Struct({
  refresh: Schema.Number,
  autoFetched: Schema.Boolean,
  wipingSessionId: Schema.NullOr(Schema.String),
  notice: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String)
})

const ConnectedBrowserSessionsSectionMessage = UiSchema.TaggedEnum({
  AutoTriggeredRefresh: {},
  ClickedWipeSession: { sessionId: Schema.String },
  SettledWipeSession: { result: WipeBrowserSessionAck }
})
type ConnectedBrowserSessionsSectionMessage =
  typeof ConnectedBrowserSessionsSectionMessage.Type

const autoFetchBrowserSessionsSubscription = Subscription.make(
  "openagents/ConnectedBrowserSessionsAutoFetch",
  Stream.callback<ConnectedBrowserSessionsSectionMessage>((queue) =>
    Effect.sync(() => {
      Queue.offerUnsafe(
        queue,
        ConnectedBrowserSessionsSectionMessage.AutoTriggeredRefresh()
      )
    })
  )
)

const statusMetaForBrowserSession = (
  status: BrowserSessionStatus
): { readonly label: string; readonly color: "success" | "warning" | "danger" | "secondary" } => {
  switch (status) {
    case "active":
      return { label: "Active", color: "success" }
    case "awaiting_signin":
      return { label: "Awaiting sign-in", color: "warning" }
    case "expired":
      return { label: "Expired", color: "warning" }
    case "revoked":
      return { label: "Wiped", color: "secondary" }
  }
}

const formatLastUsed = (ms: number): string => {
  if (!Number.isFinite(ms) || ms <= 0) return "Never"
  try {
    return new Date(ms).toLocaleDateString("en-US", {
      month: "short",
      day: "numeric"
    })
  } catch {
    return "Recently"
  }
}

/**
 * Whisper-quiet monochrome Authenticated Browser Sessions list rendered directly inside
 * existing `/settings/accounts` ("Connected Accounts") below Connected Runtimes (#50 / ADE-2).
 *
 * Zero new settings tabs, zero password inputs, zero forms — just single-line rows:
 * `Origin · Status · Cookies · Last used · Wipe session`.
 */
export const ConnectedBrowserSessionsSection = Html.component({
  name: "ConnectedBrowserSessionsSection",
  props: ConnectedBrowserSessionsSectionProps,
  model: ConnectedBrowserSessionsSectionModel,
  message: ConnectedBrowserSessionsSectionMessage,
  queries: {
    sessions: {
      query: BrowserSessionsQuery,
      args: ({ model, props }) => ({
        refresh: model.refresh + (props.signedIn ? 1 : 0)
      })
    }
  },
  restore: (model) => ({
    ...model,
    autoFetched: false,
    wipingSessionId: null,
    notice: null,
    error: null
  })
}).make({
  init: () => ({
    refresh: 0,
    autoFetched: false,
    wipingSessionId: null,
    notice: null,
    error: null
  }),
  subscriptions: ({ model, queries }) => {
    const res = queries.sessions
    const isPlaceholder = AsyncResult.isSuccess(res) && res.value.checkedAtMs <= 0
    return !model.autoFetched && isPlaceholder ? [autoFetchBrowserSessionsSubscription] : []
  },
  update: {
    AutoTriggeredRefresh: ($) =>
      $.model.autoFetched
        ? $.model
        : $.evolve({
            autoFetched: true,
            refresh: $.model.refresh + 1
          }),

    ClickedWipeSession: ($, { sessionId }) => {
      if ($.model.wipingSessionId !== null) return $.model
      return $.evolve({
        wipingSessionId: sessionId,
        error: null,
        notice: null
      }).run(
        Command.map(
          WipeBrowserSessionCommand.make({ sessionId }),
          (result) => ConnectedBrowserSessionsSectionMessage.SettledWipeSession({ result })
        )
      )
    },

    SettledWipeSession: ($, { result }) =>
      result._tag === "Wiped"
        ? $.evolve({
            wipingSessionId: null,
            refresh: $.model.refresh + 1,
            error: null,
            notice: "Browser session cookies wiped."
          })
        : $.evolve({
            wipingSessionId: null,
            error: result.message,
            notice: null
          })
  },
  view: (h, model) => {
    const queryResult = h.queries.sessions
    const isPlaceholder =
      AsyncResult.isSuccess(queryResult) && queryResult.value.checkedAtMs <= 0
    const loading =
      AsyncResult.isInitial(queryResult) ||
      queryResult.waiting === true ||
      (isPlaceholder && !model.autoFetched)
    const data = AsyncResult.isSuccess(queryResult)
      ? queryResult.value
      : EMPTY_BROWSER_SESSIONS_LIST_RESPONSE
    const visibleSessions = data.sessions.filter((s) => s.status !== "revoked")

    return h.section
      .attrs({ "data-testid": "connected-browser-sessions-section" })
      .class("flex flex-col gap-2.5")
      .children(
        h.div.class("flex flex-wrap items-center justify-between gap-2").children(
          h.span
            .class("text-xs font-medium uppercase tracking-wider text-tertiary")
            .children("Authenticated Browser Sessions")
        ),

        model.error !== null
          ? Alert(h, {
              color: "danger",
              variant: "soft",
              description: model.error,
              attrs: { "data-testid": "connected-browser-sessions-error" }
            })
          : null,

        model.notice !== null
          ? Alert(h, {
              color: "success",
              variant: "soft",
              description: model.notice,
              attrs: { "data-testid": "connected-browser-sessions-notice" }
            })
          : null,

        loading && visibleSessions.length === 0
          ? Item(h, { variant: "muted" }).children(
              ItemContent(h, [
                h.span
                  .class("inline-flex items-center gap-2 text-xs text-tertiary")
                  .children(
                    LoadingIndicator(h, { size: 12 }),
                    h.span("Loading browser sessions…")
                  )
              ])
            )
          : visibleSessions.length === 0
            ? Item(h, { variant: "muted" })
                .attrs({ "data-testid": "connected-browser-sessions-empty" })
                .children(
                  ItemContent(h, [
                    h.span
                      .class("text-xs text-secondary")
                      .children(
                        "No saved browser sessions. When an agent needs an authenticated web app, you will sign in once via Take control and approve every write action."
                      )
                  ])
                )
            : h.div
                .attrs({ "data-testid": "connected-browser-sessions-list" })
                .class("flex flex-col gap-1.5")
                .children(
                  ...visibleSessions.map((sess) => {
                    const statusMeta = statusMetaForBrowserSession(sess.status)
                    const isWiping = model.wipingSessionId === sess.sessionId
                    const host = displayHostForBrowserOrigin(sess.origin)
                    const cookieSummary =
                      sess.cookieCount === 1 ? "1 cookie" : `${sess.cookieCount} cookies`
                    return Item(h, { variant: "outline" })
                      .key(`browser-session-${sess.sessionId}`)
                      .attrs({
                        "data-testid": `browser-session-row-${sess.sessionId}`,
                        "data-browser-session-status": sess.status
                      })
                      .children(
                        ItemContent(h, [
                          ItemTitle(
                            h,
                            h.span
                              .class("inline-flex flex-wrap items-center gap-2 text-xs")
                              .children(
                                h.span
                                  .class("font-medium text-primary")
                                  .children(host),
                                h.span.class("text-tertiary").children("·"),
                                Badge(h, {
                                  color: statusMeta.color,
                                  variant: "soft",
                                  size: "sm",
                                  children: statusMeta.label
                                }),
                                h.span.class("text-tertiary").children("·"),
                                h.span
                                  .class("font-mono text-[11px] text-secondary")
                                  .children(cookieSummary),
                                h.span.class("text-tertiary").children("·"),
                                h.span
                                  .class("text-[11px] text-tertiary")
                                  .children(`Last used ${formatLastUsed(sess.lastUsedAtMs)}`)
                              )
                          )
                        ]),
                        ItemActions(h, [
                          Button(h, {
                            color: "secondary",
                            variant: "ghost",
                            size: "xs",
                            disabled: isWiping,
                            loading: isWiping,
                            attrs: {
                              "data-testid": `browser-session-wipe-btn-${sess.sessionId}`
                            },
                            onClick: ConnectedBrowserSessionsSectionMessage.ClickedWipeSession({
                              sessionId: sess.sessionId
                            }),
                            children: [
                              Icon(h, { name: "trash", size: 11 }),
                              h.span(isWiping ? "Wiping…" : "Wipe session")
                            ]
                          })
                        ])
                      )
                  })
                )
      )
  }
})
