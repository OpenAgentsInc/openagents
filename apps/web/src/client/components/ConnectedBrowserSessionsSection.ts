import { Command, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import {
  displayHostForBrowserOrigin,
  EMPTY_BROWSER_SESSIONS_LIST_RESPONSE,
  type BrowserSessionStatus
} from "@openagentsinc/shared/browser-policy.ts"
import { Button, type RingGlyphOptions } from "@openagentsinc/ui/primitives"
import { SettingsNote, SettingsRow, SettingsSection } from "@openagentsinc/ui/workbench"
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

const ringForBrowserSession = (status: BrowserSessionStatus): RingGlyphOptions => {
  switch (status) {
    case "active":
      return { state: "semantic", tone: "ok", size: 12, label: "Active" }
    case "awaiting_signin":
      return { state: "semantic", tone: "warn", size: 12, label: "Waiting for login" }
    case "expired":
      return { state: "semantic", tone: "warn", size: 12, label: "Expired" }
    case "revoked":
      return { size: 12, label: "Wiped" }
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
 * The Browser sessions section of Settings > Accounts (#50 / ADE-2). One flat
 * row per saved login: a status ring, the site, its cookie count and Wipe.
 * Sessions start from a chat, so there is no add action and no input.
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
            notice: "Session wiped."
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

    const rows = loading && visibleSessions.length === 0
      ? [
        SettingsRow(h, {
          key: "browser-sessions-loading",
          ring: { state: "working", size: 12 },
          label: "Loading"
        })
      ]
      : visibleSessions.length === 0
      ? [
        SettingsRow(h, {
          key: "browser-sessions-empty",
          ring: { size: 12 },
          label: "No sessions",
          testId: "connected-browser-sessions-empty"
        })
      ]
      : visibleSessions.map((sess) => {
        const isWiping = model.wipingSessionId === sess.sessionId
        const cookieSummary = sess.cookieCount === 1 ? "1 cookie" : `${sess.cookieCount} cookies`
        return h.div
          .key(`browser-session-${sess.sessionId}`)
          .attrs({
            "data-testid": `browser-session-row-${sess.sessionId}`,
            "data-browser-session-status": sess.status
          })
          .children(
            SettingsRow(h, {
              ring: { ...ringForBrowserSession(sess.status), decorative: false },
              pair: { primary: displayHostForBrowserOrigin(sess.origin), muted: cookieSummary },
              hint: {
                id: `browser-session-hint-${sess.sessionId}`,
                name: "Last used",
                sentence: `${formatLastUsed(sess.lastUsedAtMs)}.`
              },
              control: Button(h, {
                color: "secondary",
                variant: "ghost",
                size: "xs",
                disabled: isWiping,
                loading: isWiping,
                attrs: { "data-testid": `browser-session-wipe-btn-${sess.sessionId}` },
                onClick: ConnectedBrowserSessionsSectionMessage.ClickedWipeSession({
                  sessionId: sess.sessionId
                }),
                children: isWiping ? "Wiping…" : "Wipe"
              })
            })
          )
      })

    return SettingsSection(h, {
      title: "Browser sessions",
      testId: "connected-browser-sessions-section",
      rows,
      after: [
        model.error !== null
          ? SettingsNote(h, {
            text: model.error,
            tone: "alert",
            testId: "connected-browser-sessions-error"
          })
          : null,
        model.notice !== null
          ? SettingsNote(h, { text: model.notice, testId: "connected-browser-sessions-notice" })
          : null
      ]
    })
  }
})
