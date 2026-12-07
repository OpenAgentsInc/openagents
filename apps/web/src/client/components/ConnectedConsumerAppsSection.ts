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
import { Icon } from "@openagentsinc/ui/icons"
import { Button, type RingGlyphOptions } from "@openagentsinc/ui/primitives"
import { SettingsNote, SettingsRow, SettingsSection } from "@openagentsinc/ui/workbench"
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
            message: "We couldn't start the Google Drive login."
          })
        }
        const data = (await res.json()) as {
          authorizeUrl?: string
          clientConfigured?: boolean
        }
        if (data.clientConfigured === false) {
          return ConnectedConsumerAppsSectionMessage.SettledConnectGoogleDrive({
            ok: false,
            message: "Google login isn't set up on this server."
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
            message: "Opening Google Drive…"
          })
        }
        return ConnectedConsumerAppsSectionMessage.SettledConnectGoogleDrive({
          ok: false,
          message: "We couldn't start the Google Drive login."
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

const ringForConsumerApp = (status: ConsumerAppConnectionStatus): RingGlyphOptions => {
  switch (status) {
    case "connected":
      return { state: "semantic", tone: "ok", size: 12, label: "Connected" }
    case "pending":
      return { state: "semantic", tone: "warn", size: 12, label: "Pending" }
    case "error":
      return { state: "semantic", tone: "alert", size: 12, label: "Needs a new login" }
    case "revoked":
      return { size: 12, label: "Disconnected" }
  }
}

/**
 * The Apps section of Settings > Accounts (#51 / ADE-3). One flat row per
 * connected app: a status ring, the app, its account and Disconnect. `+`
 * connects Google Drive. No inputs.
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
            notice: `${CONSUMER_OAUTH_PROVIDERS[result.provider].shortLabel} disconnected.`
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

    const rows = loading && visibleConnections.length === 0
      ? [
        SettingsRow(h, {
          key: "consumer-apps-loading",
          ring: { state: "working", size: 12 },
          label: "Loading"
        })
      ]
      : visibleConnections.length === 0
      ? [
        SettingsRow(h, {
          key: "consumer-apps-empty",
          ring: { size: 12 },
          label: "No apps",
          testId: "connected-consumer-apps-empty",
          control: Button(h, {
            color: "secondary",
            variant: "ghost",
            size: "xs",
            attrs: {
              "data-testid": "settings-connect-gdrive-btn",
              "aria-label": "Connect Google Drive"
            },
            onClick: ConnectedConsumerAppsSectionMessage.ClickedConnectGoogleDrive(),
            children: [Icon(h, { name: "plus", size: 14 })]
          })
        })
      ]
      : [
        ...visibleConnections.map((conn) => {
          const isDisconnecting = model.disconnectingProvider === conn.provider
          const showLabel = conn.accountLabel.trim().length > 0 &&
            conn.accountLabel.trim().toLowerCase() !==
              CONSUMER_OAUTH_PROVIDERS[conn.provider].shortLabel.toLowerCase()
          return h.div
            .key(`consumer-app-${conn.provider}`)
            .attrs({
              "data-testid": `consumer-app-row-${conn.provider}`,
              "data-consumer-app-status": conn.status
            })
            .children(
              SettingsRow(h, {
                ring: { ...ringForConsumerApp(conn.status), decorative: false },
                pair: showLabel
                  ? { primary: conn.displayName, muted: conn.accountLabel }
                  : { primary: conn.displayName },
                control: Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "xs",
                  disabled: isDisconnecting,
                  loading: isDisconnecting,
                  attrs: { "data-testid": `consumer-app-disconnect-btn-${conn.provider}` },
                  onClick: ConnectedConsumerAppsSectionMessage.ClickedDisconnectApp({
                    provider: conn.provider
                  }),
                  children: isDisconnecting ? "Disconnecting…" : "Disconnect"
                })
              })
            )
        }),
        SettingsRow(h, {
          key: "consumer-apps-add",
          icon: "plus",
          label: "Google Drive",
          onSelect: ConnectedConsumerAppsSectionMessage.ClickedConnectGoogleDrive(),
          mainTestId: "settings-connect-gdrive-btn"
        })
      ]

    return SettingsSection(h, {
      title: "Apps",
      testId: "connected-consumer-apps-section",
      rows,
      after: [
        model.error !== null
          ? SettingsNote(h, {
            text: model.error,
            tone: "alert",
            testId: "connected-consumer-apps-error"
          })
          : null,
        model.notice !== null
          ? SettingsNote(h, { text: model.notice, testId: "connected-consumer-apps-notice" })
          : null
      ]
    })
  }
})
