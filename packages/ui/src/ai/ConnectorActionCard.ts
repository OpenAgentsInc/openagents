import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { ConnectorActionCardData } from "@openagentsinc/shared/connector-chat-extract.ts"
import { Alert } from "../Alert.ts"
import { Button, ButtonLink } from "../Button.ts"
import { Icon } from "../Icon.ts"
import { RingGlyph } from "../RingGlyph.ts"
import { Card, StatusDot } from "../Surface.ts"
import { uiFetch } from "../dom/httpTransport.ts"

/**
 * Pure monochrome Darklit `@openagentsinc/ui` inline connector action card.
 *
 * Rendered directly inside assistant chat messages whenever a turn requires
 * connector authorization, token refresh/reconnect, or mount configuration.
 * Provides a 1-click OAuth start button (returning straight to the current chat)
 * alongside a direct destination link showing where connector settings live.
 */

export const ConnectorActionCardProps = Schema.Struct({
  action: ConnectorActionCardData,
  testId: Schema.optional(Schema.String)
})
export type ConnectorActionCardProps = typeof ConnectorActionCardProps.Type

const ConnectorActionCardModel = Schema.Struct({
  startingOAuth: Schema.Boolean,
  redirecting: Schema.Boolean,
  authorizeUrl: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  reconnectedFromReturn: Schema.Boolean
})
type ConnectorActionCardModel = typeof ConnectorActionCardModel.Type

const ConnectorActionCardMessage = UiSchema.TaggedEnum({
  ClickedStartOAuth: {},
  SettledStartOAuth: {
    ok: Schema.Boolean,
    authorizeUrl: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String)
  }
})
type ConnectorActionCardMessage = typeof ConnectorActionCardMessage.Type

const detectReturnedConnection = (provider: string): boolean => {
  try {
    if (typeof window === "undefined" || !window.location?.search) return false
    const params = new URLSearchParams(window.location.search)
    return (
      params.get("connected_provider")?.trim().toLowerCase() === provider.trim().toLowerCase() &&
      Boolean(params.get("connected_connection")?.trim())
    )
  } catch {
    return false
  }
}

const currentReturnPath = (): string => {
  try {
    if (typeof window === "undefined" || !window.location?.pathname) return "/teams?tab=connectors"
    const params = new URLSearchParams(window.location.search)
    params.delete("connected_connection")
    params.delete("connected_provider")
    const qs = params.toString()
    return qs.length > 0 ? `${window.location.pathname}?${qs}` : window.location.pathname
  } catch {
    return "/teams?tab=connectors"
  }
}

const StartInlineConnectorOAuthCmd = Command.make(
  "openagents/StartInlineConnectorOAuth",
  {
    args: {
      provider: Schema.String,
      providerLabel: Schema.String,
      accessMode: Schema.String,
      accountHint: Schema.optional(Schema.String)
    },
    mode: "switch"
  },
  ({ provider, providerLabel, accessMode, accountHint }) =>
    Effect.promise<ConnectorActionCardMessage>(async () => {
      try {
        const returnTo = currentReturnPath()
        const res = await uiFetch(
          `/api/oauth-connections/${encodeURIComponent(provider)}/start`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              ownerScope: "account",
              accessMode,
              returnTo,
              ...(accountHint && accountHint.trim().length > 0
                ? { accountHint: accountHint.trim() }
                : {})
            })
          }
        )
        const data = (await res.json().catch(() => null)) as {
          readonly authorizeUrl?: string
          readonly clientConfigured?: boolean
          readonly error?: string
        } | null
        if (!res.ok) {
          return ConnectorActionCardMessage.SettledStartOAuth({
            ok: false,
            authorizeUrl: null,
            error: data?.error || `Could not start ${providerLabel} OAuth (HTTP ${res.status}).`
          })
        }
        if (data?.clientConfigured === false) {
          return ConnectorActionCardMessage.SettledStartOAuth({
            ok: false,
            authorizeUrl: null,
            error: `${providerLabel} OAuth client is not configured on this server.`
          })
        }
        const authorizeUrl =
          typeof data?.authorizeUrl === "string" && data.authorizeUrl.trim().length > 0
            ? data.authorizeUrl.trim()
            : null
        if (!authorizeUrl) {
          return ConnectorActionCardMessage.SettledStartOAuth({
            ok: false,
            authorizeUrl: null,
            error: `${providerLabel} OAuth did not return an authorization URL.`
          })
        }
        if (typeof window !== "undefined" && typeof window.location?.assign === "function") {
          window.location.assign(authorizeUrl)
        }
        return ConnectorActionCardMessage.SettledStartOAuth({
          ok: true,
          authorizeUrl,
          error: null
        })
      } catch (err) {
        return ConnectorActionCardMessage.SettledStartOAuth({
          ok: false,
          authorizeUrl: null,
          error:
            err instanceof Error
              ? err.message
              : `Network error starting ${providerLabel} OAuth.`
        })
      }
    })
)

export const ConnectorActionCard = Html.component({
  name: "ConnectorActionCard",
  props: ConnectorActionCardProps,
  model: ConnectorActionCardModel,
  message: ConnectorActionCardMessage,
  restore: false
}).make({
  init: ({ props }) => ({
    startingOAuth: false,
    redirecting: false,
    authorizeUrl: null,
    error: null,
    reconnectedFromReturn: detectReturnedConnection(props.action.provider)
  }),
  update: {
    ClickedStartOAuth: ($) =>
      $.evolve({
        startingOAuth: true,
        redirecting: false,
        error: null
      }).run(
        StartInlineConnectorOAuthCmd.make({
          provider: $.props.action.provider,
          providerLabel: $.props.action.providerLabel,
          accessMode: $.props.action.accessMode ?? "read_write",
          ...($.props.action.accountHint !== undefined
            ? { accountHint: $.props.action.accountHint }
            : {})
        })
      ),
    SettledStartOAuth: ($, { ok, authorizeUrl, error }) =>
      $.evolve({
        startingOAuth: false,
        redirecting: ok,
        authorizeUrl: ok ? authorizeUrl : null,
        error: ok ? null : error
      })
  },
  view: (h, model) => {
    const props = h.props
    const action = props.action
    const isReconnected = model.reconnectedFromReturn
    const isBusy = model.startingOAuth || model.redirecting
    const dotStatus = isReconnected
      ? "ready"
      : isBusy
        ? "running"
        : action.actionKind === "reconnect"
          ? "error"
          : "waiting_approval"
    const badgeText = isReconnected
      ? "Connected"
      : model.redirecting
        ? "Redirecting…"
        : model.startingOAuth
          ? "Connecting…"
          : action.statusLabel
    const primaryLabel =
      action.actionKind === "reconnect"
        ? `Reconnect ${action.providerLabel}`
        : `Connect ${action.providerLabel}`

    const metaBits: Array<string> = []
    if (action.mountLabel && action.mountId) {
      metaBits.push(`${action.mountLabel} (${action.mountId})`)
    } else if (action.mountLabel) {
      metaBits.push(action.mountLabel)
    } else if (action.mountId) {
      metaBits.push(action.mountId)
    }
    if (action.accountHint) {
      metaBits.push(action.accountHint)
    }

    return Card(h, {
      elevation: "secondary",
      className: "flex flex-col gap-2.5 p-3.5"
    })
      .attrs({
        "data-testid": props.testId ?? `connector-action-card-${action.provider}`,
        "data-connector-provider": action.provider,
        "data-connector-action": action.actionKind
      })
      .children(
        h.div.class("flex items-center justify-between gap-2").children(
          h.div.class("flex min-w-0 items-center gap-2").children(
            StatusDot(h, { status: dotStatus }),
            h.span.class("truncate text-sm font-medium text-primary").children(
              isReconnected ? `${action.providerLabel} connected` : action.title
            )
          ),
          h.span
            .attrs({ "data-testid": "connector-action-status" })
            .class("shrink-0 font-mono text-[11px] text-secondary")
            .children(badgeText)
        ),

        h.p.class("m-0 text-xs leading-relaxed text-secondary").children(
          isReconnected
            ? `${action.providerLabel} OAuth refreshed and existing mounts were healed in place. You can continue this chat now.`
            : action.detail
        ),

        metaBits.length > 0
          ? h.div.class("flex flex-wrap items-center gap-1.5").children(
              ...metaBits.map((bit, idx) =>
                h.span
                  .key(`meta-${idx}`)
                  .class(
                    "inline-flex items-center rounded border border-subtle px-1.5 py-0.5 font-mono text-[11px] text-secondary"
                  )
                  .children(bit)
              )
            )
          : null,

        model.error !== null
          ? Alert(h, {
              color: "danger",
              description: model.error,
              attrs: { "data-testid": "connector-action-error" }
            })
          : null,

        h.div.class("flex flex-wrap items-center justify-between gap-2 pt-0.5").children(
          h.div.class("flex flex-wrap items-center gap-2").children(
            !isReconnected && action.canStartOAuth
              ? isBusy
                ? h.span
                    .attrs({
                      role: "status",
                      "aria-live": "polite",
                      "data-testid": `connector-action-loading-${action.provider}`
                    })
                    .class(
                      "inline-flex h-8 items-center gap-2 rounded-[var(--radius-sm)] border border-subtle bg-[var(--oa-surface-3,var(--color-surface-elevated))] px-3 text-xs font-medium text-primary"
                    )
                    .children(
                      RingGlyph(h, { state: "working", size: 14, decorative: true }),
                      model.redirecting
                        ? `Redirecting to ${action.providerLabel}…`
                        : `Connecting ${action.providerLabel}…`
                    )
                : Button(h, {
                    variant: "solid",
                    color: "primary",
                    size: "sm",
                    attrs: { "data-testid": `connector-action-oauth-${action.provider}` },
                    onClick: ConnectorActionCardMessage.ClickedStartOAuth(),
                    children: h.span.class("inline-flex items-center gap-1.5").children(
                      Icon(h, {
                        name: action.actionKind === "reconnect" ? "refresh" : "external-link",
                        size: 13
                      }),
                      primaryLabel
                    )
                  })
              : null,

            model.authorizeUrl !== null && !isReconnected
              ? ButtonLink(h, {
                  href: model.authorizeUrl,
                  variant: "ghost",
                  color: "secondary",
                  size: "sm",
                  attrs: {
                    target: "_blank",
                    rel: "noopener noreferrer",
                    "data-testid": `connector-action-oauth-link-${action.provider}`
                  },
                  children: h.span.class("inline-flex items-center gap-1.5").children(
                    Icon(h, { name: "external-link", size: 13 }),
                    `Open ${action.providerLabel} OAuth`
                  )
                })
              : null,

            ButtonLink(h, {
              href: action.destinationHref,
              variant: !isReconnected && action.canStartOAuth ? "outline" : "solid",
              color: !isReconnected && action.canStartOAuth ? "secondary" : "primary",
              size: "sm",
              attrs: { "data-testid": `connector-action-nav-${action.provider}` },
              children: h.span.class("inline-flex items-center gap-1.5").children(
                Icon(h, { name: "settings", size: 13 }),
                action.destinationLabel,
                Icon(h, { name: "arrow-up-right", size: 12 })
              )
            })
          ),

          h.span
            .attrs({ "data-testid": "connector-action-path-hint" })
            .class("font-mono text-[11px] text-tertiary")
            .children(action.destinationPathHint)
        )
      )
  }
})
