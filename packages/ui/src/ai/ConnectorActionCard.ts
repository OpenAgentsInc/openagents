import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { ConnectorActionCardData } from "@openagentsinc/shared/connector-chat-extract.ts"
import { Alert } from "../Alert.ts"
import { Button, ButtonLink } from "../Button.ts"
import { Icon } from "../Icon.ts"
import { Input } from "../Input.ts"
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
  liveConnected: Schema.Boolean,
  submittingResume: Schema.Boolean,
  resumeOutcome: Schema.NullOr(Schema.Literals(["approved", "denied", "submitted", "cancelled"])),
  fieldValues: Schema.Record(Schema.String, Schema.String)
})
type ConnectorActionCardModel = typeof ConnectorActionCardModel.Type

const ConnectorActionCardMessage = UiSchema.TaggedEnum({
  ClickedStartOAuth: {},
  SettledStartOAuth: {
    ok: Schema.Boolean,
    authorizeUrl: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String)
  },
  SettledLiveStatus: {
    connected: Schema.Boolean
  },
  ChangedInputField: {
    name: Schema.String,
    value: Schema.String
  },
  ClickedResumeDecision: {
    action: Schema.Literals(["approve", "deny", "accept", "cancel"])
  },
  SettledResumeDecision: {
    ok: Schema.Boolean,
    outcome: Schema.NullOr(Schema.Literals(["approved", "denied", "submitted", "cancelled"])),
    error: Schema.NullOr(Schema.String)
  }
})
type ConnectorActionCardMessage = typeof ConnectorActionCardMessage.Type

const stripLegacyOAuthQueryParams = (): void => {
  try {
    if (typeof window === "undefined" || !window.location?.search) return
    const params = new URLSearchParams(window.location.search)
    if (!params.has("connected_connection") && !params.has("connected_provider")) return
    params.delete("connected_connection")
    params.delete("connected_provider")
    const qs = params.toString()
    const cleanUrl = `${window.location.pathname}${qs.length > 0 ? `?${qs}` : ""}${window.location.hash ?? ""}`
    if (typeof window.history?.replaceState === "function") {
      window.history.replaceState(null, "", cleanUrl)
    }
  } catch {
    // Ignore history API restrictions in non-browser test hosts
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

const CheckInlineConnectorStatusCmd = Command.make(
  "openagents/CheckInlineConnectorStatus",
  {
    args: {
      provider: Schema.String,
      accountHint: Schema.optional(Schema.String)
    },
    mode: "switch"
  },
  ({ provider, accountHint }) =>
    Effect.promise<ConnectorActionCardMessage>(async () => {
      stripLegacyOAuthQueryParams()
      try {
        const res = await uiFetch("/api/oauth-connections?ownerScope=account", {
          method: "GET"
        })
        if (!res.ok) {
          return ConnectorActionCardMessage.SettledLiveStatus({ connected: false })
        }
        const data = (await res.json().catch(() => null)) as {
          readonly connections?: ReadonlyArray<{
            readonly provider?: string
            readonly status?: string
            readonly accountLabel?: string
          }>
        } | null
        const list = Array.isArray(data?.connections) ? data.connections : []
        const targetProvider = provider.trim().toLowerCase()
        const targetHint = accountHint?.trim().toLowerCase() ?? ""
        const providerConns = list.filter(
          (c) => (c.provider ?? "").trim().toLowerCase() === targetProvider
        )
        const matchingHint =
          targetHint.length > 0
            ? providerConns.find(
                (c) => (c.accountLabel ?? "").trim().toLowerCase() === targetHint
              )
            : undefined
        const connected =
          matchingHint !== undefined
            ? matchingHint.status === "connected"
            : providerConns.some((c) => c.status === "connected")
        return ConnectorActionCardMessage.SettledLiveStatus({ connected })
      } catch {
        return ConnectorActionCardMessage.SettledLiveStatus({ connected: false })
      }
    })
)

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

const SubmitGatewayResumeCmd = Command.make(
  "openagents/SubmitGatewayResume",
  {
    args: {
      requestId: Schema.String,
      action: Schema.Literals(["approve", "deny", "accept", "cancel"]),
      content: Schema.optional(Schema.Record(Schema.String, Schema.String))
    },
    mode: "switch"
  },
  ({ requestId, action, content }) =>
    Effect.promise<ConnectorActionCardMessage>(async () => {
      try {
        const res = await uiFetch("/api/mcp/gateway/resume", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            request_id: requestId,
            decision: {
              action,
              ...(content && Object.keys(content).length > 0 ? { content } : {})
            }
          })
        })
        const data = (await res.json().catch(() => null)) as {
          readonly ok?: boolean
          readonly status?: string
          readonly reason?: string
          readonly message?: string
          readonly error?: string | { readonly message?: string }
        } | null
        if (!res.ok) {
          const errMsg =
            typeof data?.error === "string"
              ? data.error
              : data?.message || `Resume failed (HTTP ${res.status}).`
          return ConnectorActionCardMessage.SettledResumeDecision({
            ok: false,
            outcome: null,
            error: errMsg
          })
        }
        if (data?.status === "unavailable") {
          return ConnectorActionCardMessage.SettledResumeDecision({
            ok: false,
            outcome: null,
            error: data.message || `Request ${data.reason ?? "unavailable"}.`
          })
        }
        const outcome =
          action === "approve"
            ? "approved"
            : action === "deny"
              ? "denied"
              : action === "accept"
                ? "submitted"
                : "cancelled"
        return ConnectorActionCardMessage.SettledResumeDecision({
          ok: true,
          outcome,
          error: null
        })
      } catch (err) {
        return ConnectorActionCardMessage.SettledResumeDecision({
          ok: false,
          outcome: null,
          error: err instanceof Error ? err.message : "Network error submitting decision."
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
  init: ($) => {
    const baseModel: ConnectorActionCardModel = {
      startingOAuth: false,
      redirecting: false,
      authorizeUrl: null,
      error: null,
      liveConnected: false,
      submittingResume: false,
      resumeOutcome: null,
      fieldValues: {}
    }
    const kind = $.props.action.actionKind
    if (kind === "approve_write" || kind === "input_required") {
      return $.set(baseModel)
    }
    return $.set(baseModel).run(
      CheckInlineConnectorStatusCmd.make({
        provider: $.props.action.provider,
        ...($.props.action.accountHint !== undefined
          ? { accountHint: $.props.action.accountHint }
          : {})
      })
    )
  },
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
      }),
    SettledLiveStatus: ($, { connected }) =>
      $.evolve({
        liveConnected: connected
      }),
    ChangedInputField: ($, { name, value }) =>
      $.evolve({
        fieldValues: { ...$.model.fieldValues, [name]: value }
      }),
    ClickedResumeDecision: ($, { action }) => {
      const requestId = $.props.action.requestId ?? ""
      if (!requestId) {
        return $.evolve({ error: "Missing request ID." })
      }
      return $.evolve({
        submittingResume: true,
        error: null
      }).run(
        SubmitGatewayResumeCmd.make({
          requestId,
          action,
          ...(action === "accept" ? { content: $.model.fieldValues } : {})
        })
      )
    },
    SettledResumeDecision: ($, { ok, outcome, error }) =>
      $.evolve({
        submittingResume: false,
        resumeOutcome: ok ? outcome : null,
        error: ok ? null : error
      })
  },
  view: (h, model) => {
    const props = h.props
    const action = props.action
    const isResumeCard =
      (action.actionKind === "approve_write" || action.actionKind === "input_required") &&
      Boolean(action.requestId)
    const isReconnected = model.liveConnected
    const isBusy = model.startingOAuth || model.redirecting || model.submittingResume
    const isResolvedResume = model.resumeOutcome !== null
    const dotStatus =
      isReconnected || model.resumeOutcome === "approved" || model.resumeOutcome === "submitted"
        ? "ready"
        : model.resumeOutcome === "denied" || model.resumeOutcome === "cancelled"
          ? "idle"
          : isBusy
            ? "running"
            : action.actionKind === "reconnect"
              ? "error"
              : "waiting_approval"
    const badgeText =
      model.resumeOutcome === "approved"
        ? "Approved"
        : model.resumeOutcome === "denied"
          ? "Denied"
          : model.resumeOutcome === "submitted"
            ? "Submitted"
            : model.resumeOutcome === "cancelled"
              ? "Cancelled"
              : model.submittingResume
                ? "Resuming…"
                : isReconnected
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
    if (action.toolPath) metaBits.push(action.toolPath)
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

    const inputFields = action.inputFields ?? []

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
            .class("shrink-0 text-xs text-secondary")
            .children(badgeText)
        ),

        h.p.class("m-0 text-xs leading-relaxed text-secondary").children(
          isReconnected
            ? `${action.providerLabel} reconnected — continue in chat.`
            : action.detail
        ),

        metaBits.length > 0
          ? h.div.class("flex flex-wrap items-center gap-1.5").children(
              ...metaBits.map((bit, idx) =>
                h.span
                  .key(`meta-${idx}`)
                  .class(
                    "inline-flex items-center rounded border border-subtle px-1.5 py-0.5 text-xs text-secondary"
                  )
                  .children(bit)
              )
            )
          : null,

        action.actionKind === "input_required" && !isResolvedResume && inputFields.length > 0
          ? h.div.class("flex flex-col gap-2 pt-0.5").children(
              ...inputFields.map((field) =>
                h.label.key(`field-${field.name}`).class("flex flex-col gap-1").children(
                  h.span.class("text-xs text-secondary").children(field.label),
                  Input(h, {
                    name: field.name,
                    size: "sm",
                    value: model.fieldValues[field.name] ?? "",
                    placeholder: field.placeholder ?? field.label,
                    disabled: model.submittingResume,
                    testId: `connector-action-input-${field.name}`,
                    onInput: (value) =>
                      ConnectorActionCardMessage.ChangedInputField({ name: field.name, value })
                  })
                )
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
            isResumeCard && !isResolvedResume && action.actionKind === "approve_write"
              ? Button(h, {
                  variant: "solid",
                  color: "primary",
                  size: "sm",
                  disabled: model.submittingResume,
                  attrs: { "data-testid": `connector-action-approve-${action.requestId}` },
                  onClick: ConnectorActionCardMessage.ClickedResumeDecision({ action: "approve" }),
                  children: "Approve"
                })
              : null,

            isResumeCard && !isResolvedResume && action.actionKind === "approve_write"
              ? Button(h, {
                  variant: "outline",
                  color: "secondary",
                  size: "sm",
                  disabled: model.submittingResume,
                  attrs: { "data-testid": `connector-action-deny-${action.requestId}` },
                  onClick: ConnectorActionCardMessage.ClickedResumeDecision({ action: "deny" }),
                  children: "Deny"
                })
              : null,

            isResumeCard && !isResolvedResume && action.actionKind === "input_required"
              ? Button(h, {
                  variant: "solid",
                  color: "primary",
                  size: "sm",
                  disabled: model.submittingResume,
                  attrs: { "data-testid": `connector-action-submit-${action.requestId}` },
                  onClick: ConnectorActionCardMessage.ClickedResumeDecision({ action: "accept" }),
                  children: "Submit"
                })
              : null,

            isResumeCard && !isResolvedResume && action.actionKind === "input_required"
              ? Button(h, {
                  variant: "outline",
                  color: "secondary",
                  size: "sm",
                  disabled: model.submittingResume,
                  attrs: { "data-testid": `connector-action-cancel-${action.requestId}` },
                  onClick: ConnectorActionCardMessage.ClickedResumeDecision({ action: "cancel" }),
                  children: "Cancel"
                })
              : null,

            !isResumeCard && !isReconnected && action.canStartOAuth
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
                        size: 14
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
                    Icon(h, { name: "external-link", size: 14 }),
                    `Open ${action.providerLabel} OAuth`
                  )
                })
              : null,

            ButtonLink(h, {
              href: action.destinationHref,
              variant: isResumeCard
                ? "ghost"
                : !isReconnected && action.canStartOAuth
                ? "outline"
                : "solid",
              color: isResumeCard || (!isReconnected && action.canStartOAuth)
                ? "secondary"
                : "primary",
              size: "sm",
              attrs: { "data-testid": `connector-action-nav-${action.provider}` },
              children: h.span.class("inline-flex items-center gap-1.5").children(
                Icon(h, { name: "settings", size: 14 }),
                action.destinationLabel,
                Icon(h, { name: "arrow-up-right", size: 14 })
              )
            })
          ),

          h.span
            .attrs({ "data-testid": "connector-action-path-hint" })
            .class("text-xs text-tertiary")
            .children(action.destinationPathHint)
        )
      )
  }
})
