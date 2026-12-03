import { Command, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import {
  CONSUMER_OAUTH_PROVIDERS,
  ConsumerOAuthProviderKind,
  EMPTY_CONSUMER_APPS_LIST_RESPONSE,
  type ConsumerAppConnectionStatus
} from "@openagentsinc/shared/consumer-oauth.ts"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemTitle
} from "@openagentsinc/ui/ai"
import {
  Alert,
  Badge,
  Button,
  LoadingIndicator
} from "@openagentsinc/ui/primitives"
import {
  ConsumerAppsQuery,
  DisconnectConsumerAppAck,
  DisconnectConsumerAppCommand
} from "../queries/ConsumerAppQueries.ts"
import { isDesktopHost, openDesktopExternalUrl } from "../services/DesktopBridge.ts"
import { invokeMobileRpc, isMobileHost } from "../services/MobileBridge.ts"

export const ConnectedConsumerAppsSectionProps = Schema.Struct({
  signedIn: Schema.optional(Schema.Boolean)
})
export type ConnectedConsumerAppsSectionProps = typeof ConnectedConsumerAppsSectionProps.Type

const ConnectedConsumerAppsSectionModel = Schema.Struct({
  refresh: Schema.Number,
  autoFetched: Schema.Boolean,
  disconnectingProvider: Schema.NullOr(ConsumerOAuthProviderKind),
  notice: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String)
})

const ConnectedConsumerAppsSectionMessage = UiSchema.TaggedEnum({
  AutoTriggeredRefresh: {},
  ClickedConnectGoogleDrive: {},
  SettledConnectGoogleDrive: {
    ok: Schema.Boolean,
    message: Schema.String
  },
  ClickedDisconnectApp: { provider: ConsumerOAuthProviderKind },
  SettledDisconnectApp: { result: DisconnectConsumerAppAck }
})
type ConnectedConsumerAppsSectionMessage = typeof ConnectedConsumerAppsSectionMessage.Type

const ConnectGoogleDriveCmd = Command.make(
  "openagents/ConnectGoogleDrive",
  { args: {}, mode: "switch" },
  () =>
    Effect.promise(async () => {
      try {
        const res = await fetch("/api/oauth-connections/google_drive/start", {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({
            ownerScope: "account",
            accessMode: "read_write",
            returnTo: "/settings/accounts"
          })
        })
        if (!res.ok) {
          return ConnectedConsumerAppsSectionMessage.SettledConnectGoogleDrive({
            ok: false,
            message: `Could not start Google Drive OAuth (HTTP ${res.status})`
          })
        }
        const data = (await res.json()) as {
          authorizeUrl?: string
          clientConfigured?: boolean
        }
        if (data.clientConfigured === false) {
          return ConnectedConsumerAppsSectionMessage.SettledConnectGoogleDrive({
            ok: false,
            message:
              "Google OAuth client credentials are not configured on this server (OA_OAUTH_GOOGLE_CLIENT_ID)."
          })
        }
        if (typeof data.authorizeUrl === "string" && data.authorizeUrl.startsWith("https://")) {
          if (isMobileHost()) {
            void invokeMobileRpc("mobile.openExternal", { url: data.authorizeUrl }).catch(() => undefined)
          } else if (isDesktopHost()) {
            void openDesktopExternalUrl(data.authorizeUrl)
          } else if (typeof window !== "undefined") {
            window.location.assign(data.authorizeUrl)
          }
          return ConnectedConsumerAppsSectionMessage.SettledConnectGoogleDrive({
            ok: true,
            message: "Opening Google Drive authorization…"
          })
        }
        return ConnectedConsumerAppsSectionMessage.SettledConnectGoogleDrive({
          ok: false,
          message: "Server did not return a valid authorizeUrl."
        })
      } catch (err) {
        return ConnectedConsumerAppsSectionMessage.SettledConnectGoogleDrive({
          ok: false,
          message: err instanceof Error ? err.message : String(err)
        })
      }
    })
)

const autoFetchConsumerAppsSubscription = Subscription.make(
  "openagents/ConnectedConsumerAppsAutoFetch",
  Stream.callback<ConnectedConsumerAppsSectionMessage>((queue) =>
    Effect.sync(() => {
      Queue.offerUnsafe(queue, ConnectedConsumerAppsSectionMessage.AutoTriggeredRefresh())
    })
  )
)

const statusMetaForConsumerApp = (
  status: ConsumerAppConnectionStatus
): { readonly label: string; readonly color: "success" | "warning" | "danger" | "secondary" } => {
  switch (status) {
    case "connected":
      return { label: "Connected", color: "success" }
    case "pending":
      return { label: "Pending", color: "warning" }
    case "error":
      return { label: "Reconnect required", color: "danger" }
    case "revoked":
      return { label: "Disconnected", color: "secondary" }
  }
}

/**
 * Whisper-quiet monochrome Connected Consumer Apps list rendered directly inside
 * existing `/settings/accounts` ("Connected Accounts") below Authenticated Browser
 * Sessions (#51 / ADE-3).
 *
 * Zero new settings tabs, zero OAuth JSON config forms, zero raw inputs — just
 * quiet single-line rows:
 * `Google Workspace (Gmail · Calendar · Drive) · Connected · Disconnect`, `Slack`, `Notion`.
 */
export const ConnectedConsumerAppsSection = Html.component({
  name: "ConnectedConsumerAppsSection",
  props: ConnectedConsumerAppsSectionProps,
  model: ConnectedConsumerAppsSectionModel,
  message: ConnectedConsumerAppsSectionMessage,
  queries: {
    apps: {
      query: ConsumerAppsQuery,
      args: ({ model, props }) => ({
        refresh: model.refresh + (props.signedIn ? 1 : 0)
      })
    }
  },
  restore: (model) => ({
    ...model,
    autoFetched: false,
    disconnectingProvider: null,
    notice: null,
    error: null
  })
}).make({
  init: () => ({
    refresh: 0,
    autoFetched: false,
    disconnectingProvider: null,
    notice: null,
    error: null
  }),
  subscriptions: ({ model, queries }) => {
    const res = queries.apps
    const isPlaceholder = AsyncResult.isSuccess(res) && res.value.checkedAtMs <= 0
    return !model.autoFetched && isPlaceholder ? [autoFetchConsumerAppsSubscription] : []
  },
  update: {
    AutoTriggeredRefresh: ($) =>
      $.model.autoFetched
        ? $.model
        : $.evolve({
            autoFetched: true,
            refresh: $.model.refresh + 1
          }),

    ClickedDisconnectApp: ($, { provider }) => {
      if ($.model.disconnectingProvider !== null) return $.model
      return $.evolve({
        disconnectingProvider: provider,
        error: null,
        notice: null
      }).run(
        Command.map(
          DisconnectConsumerAppCommand.make({ provider }),
          (result) => ConnectedConsumerAppsSectionMessage.SettledDisconnectApp({ result })
        )
      )
    },

    SettledDisconnectApp: ($, { result }) =>
      result._tag === "Disconnected"
        ? $.evolve({
            disconnectingProvider: null,
            refresh: $.model.refresh + 1,
            error: null,
            notice: `${CONSUMER_OAUTH_PROVIDERS[result.provider].shortLabel} disconnected and tokens wiped.`
          })
        : $.evolve({
            disconnectingProvider: null,
            error: result.message,
            notice: null
          }),
    ClickedConnectGoogleDrive: ($) =>
      $.evolve({ error: null, notice: null }).run(ConnectGoogleDriveCmd.make({})),
    SettledConnectGoogleDrive: ($, { ok, message }) =>
      ok
        ? $.evolve({ notice: message, error: null })
        : $.evolve({ error: message, notice: null })
  },
  view: (h, model) => {
    const queryResult = h.queries.apps
    const isPlaceholder =
      AsyncResult.isSuccess(queryResult) && queryResult.value.checkedAtMs <= 0
    const loading =
      AsyncResult.isInitial(queryResult) ||
      queryResult.waiting === true ||
      (isPlaceholder && !model.autoFetched)
    const data = AsyncResult.isSuccess(queryResult)
      ? queryResult.value
      : EMPTY_CONSUMER_APPS_LIST_RESPONSE
    const visibleConnections = data.connections.filter((c) => c.status !== "revoked")

    return h.section
      .attrs({ "data-testid": "connected-consumer-apps-section" })
      .class("flex flex-col gap-2.5")
      .children(
        h.div.class("flex flex-wrap items-center justify-between gap-2").children(
          h.span
            .class("text-xs font-medium uppercase tracking-wider text-tertiary")
            .children("Connected Consumer Apps"),
          Button(h, {
            color: "secondary",
            variant: "outline",
            size: "xs",
            attrs: { "data-testid": "settings-connect-gdrive-btn" },
            onClick: ConnectedConsumerAppsSectionMessage.ClickedConnectGoogleDrive(),
            children: "Connect Google Drive"
          })
        ),

        model.error !== null
          ? Alert(h, {
              color: "danger",
              variant: "soft",
              description: model.error,
              attrs: { "data-testid": "connected-consumer-apps-error" }
            })
          : null,

        model.notice !== null
          ? Alert(h, {
              color: "success",
              variant: "soft",
              description: model.notice,
              attrs: { "data-testid": "connected-consumer-apps-notice" }
            })
          : null,

        loading && visibleConnections.length === 0
          ? Item(h, { variant: "muted" }).children(
              ItemContent(h, [
                h.span
                  .class("inline-flex items-center gap-2 text-xs text-tertiary")
                  .children(
                    LoadingIndicator(h, { size: 12 }),
                    h.span("Loading connected apps…")
                  )
              ])
            )
          : visibleConnections.length === 0
            ? Item(h, { variant: "muted" })
                .attrs({ "data-testid": "connected-consumer-apps-empty" })
                .children(
                  ItemContent(h, [
                    h.span
                      .class("text-xs text-secondary")
                      .children(
                        "No consumer apps connected yet. Ask your agent in chat to connect Google Workspace (Gmail · Calendar · Drive), Slack, or Notion."
                      )
                  ])
                )
            : h.div
                .attrs({ "data-testid": "connected-consumer-apps-list" })
                .class("flex flex-col gap-1.5")
                .children(
                  ...visibleConnections.map((conn) => {
                    const statusMeta = statusMetaForConsumerApp(conn.status)
                    const isDisconnecting = model.disconnectingProvider === conn.provider
                    const showLabel =
                      conn.accountLabel.trim().length > 0 &&
                      conn.accountLabel.trim().toLowerCase() !==
                        CONSUMER_OAUTH_PROVIDERS[conn.provider].shortLabel.toLowerCase()
                    return Item(h, { variant: "outline" })
                      .key(`consumer-app-${conn.provider}`)
                      .attrs({
                        "data-testid": `consumer-app-row-${conn.provider}`,
                        "data-consumer-app-status": conn.status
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
                                  .children(conn.displayName),
                                h.span.class("text-tertiary").children("·"),
                                Badge(h, {
                                  color: statusMeta.color,
                                  variant: "soft",
                                  size: "sm",
                                  children: statusMeta.label
                                }),
                                ...(showLabel
                                  ? [
                                      h.span.class("text-tertiary").children("·"),
                                      h.span
                                        .class("font-mono text-[11px] text-secondary")
                                        .children(conn.accountLabel)
                                    ]
                                  : [])
                              )
                          )
                        ]),
                        ItemActions(h, [
                          Button(h, {
                            color: "secondary",
                            variant: "ghost",
                            size: "xs",
                            disabled: isDisconnecting,
                            loading: isDisconnecting,
                            attrs: {
                              "data-testid": `consumer-app-disconnect-btn-${conn.provider}`
                            },
                            onClick: ConnectedConsumerAppsSectionMessage.ClickedDisconnectApp({
                              provider: conn.provider
                            }),
                            children: isDisconnecting ? "Disconnecting…" : "Disconnect"
                          })
                        ])
                      )
                  })
                )
      )
  }
})
