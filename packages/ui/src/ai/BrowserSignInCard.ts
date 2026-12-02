import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { displayHostForBrowserOrigin } from "@openagentsinc/shared/browser-policy.ts"
import {
  BrowserHostKindSchema,
  BrowserSessionStatusSchema
} from "@openagentsinc/shared/browser-policy-schema.ts"
import { Alert } from "../Alert.ts"
import { Badge } from "../Badge.ts"
import { Button } from "../Button.ts"
import { Icon } from "../Icon.ts"

export const BrowserSignInCardProps = Schema.Struct({
  sessionId: Schema.String,
  origin: Schema.String,
  label: Schema.optional(Schema.String),
  status: BrowserSessionStatusSchema,
  hostKind: Schema.optional(BrowserHostKindSchema),
  initialInControl: Schema.optional(Schema.Boolean),
  submitting: Schema.optional(Schema.Boolean),
  error: Schema.optional(Schema.NullOr(Schema.String)),
  testId: Schema.optional(Schema.String)
})
export type BrowserSignInCardProps = typeof BrowserSignInCardProps.Type

export const BrowserSignInCardModel = Schema.Struct({
  inControl: Schema.Boolean
})
export type BrowserSignInCardModel = typeof BrowserSignInCardModel.Type

export const BrowserSignInCardMessage = UiSchema.TaggedEnum({
  ClickedTakeControl: {},
  ClickedHandBack: {},
  ClickedCancel: {}
})
export type BrowserSignInCardMessage = typeof BrowserSignInCardMessage.Type

export const BrowserSignInCardEvents = UiSchema.TaggedEnum({
  RequestedTakeControl: {
    sessionId: Schema.String,
    origin: Schema.String
  },
  RequestedHandBack: {
    sessionId: Schema.String,
    origin: Schema.String
  },
  RequestedCancel: {
    sessionId: Schema.String,
    origin: Schema.String
  }
})
export type BrowserSignInCardEvents = typeof BrowserSignInCardEvents.Type

/**
 * Compact monochrome inline chat card for Human-Supremacy Authenticated Browser Sign-In (#50 / ADE-2).
 *
 * Security & UX invariants:
 *  - ZERO password inputs: users sign in directly inside the live browser viewport using
 *    their passkey, SSO, or 1Password while holding Take Control.
 *  - Explicit two-step handoff: `Take control` -> user signs in -> `Done — Hand back to agent`.
 *  - Strictly monochrome OpenAgents design tokens (`src/ui/` + `src/styles/`).
 */
export const BrowserSignInCard = Html.component({
  name: "BrowserSignInCard",
  props: BrowserSignInCardProps,
  model: BrowserSignInCardModel,
  message: BrowserSignInCardMessage,
  events: BrowserSignInCardEvents,
  restore: () => ({ inControl: false })
}).make({
  init: ({ props }) => ({
    inControl: props.initialInControl === true
  }),
  update: {
    ClickedTakeControl: ($) => {
      if ($.props.submitting === true || $.props.status !== "awaiting_signin") return $.model
      return $.evolve({ inControl: true }).emit(
        BrowserSignInCardEvents.RequestedTakeControl({
          sessionId: $.props.sessionId,
          origin: $.props.origin
        })
      )
    },

    ClickedHandBack: ($) => {
      if ($.props.submitting === true || $.props.status !== "awaiting_signin") return $.model
      return $.evolve({ inControl: false }).emit(
        BrowserSignInCardEvents.RequestedHandBack({
          sessionId: $.props.sessionId,
          origin: $.props.origin
        })
      )
    },

    ClickedCancel: ($) => {
      if ($.props.submitting === true || $.props.status !== "awaiting_signin") return $.model
      return $.evolve({ inControl: false }).emit(
        BrowserSignInCardEvents.RequestedCancel({
          sessionId: $.props.sessionId,
          origin: $.props.origin
        })
      )
    }
  },
  view: (h, model) => {
    const props = h.props
    const host = displayHostForBrowserOrigin(props.origin)
    const displayLabel = props.label?.trim() || host
    const testId = props.testId ?? `browser-signin-card-${props.sessionId}`

    // Resolved single-line summary rows (active / revoked / expired)
    if (props.status !== "awaiting_signin") {
      const iconName = props.status === "active" ? "check" : "lock"
      const summaryText =
        props.status === "active"
          ? `Signed in to ${host} · Encrypted session saved`
          : props.status === "revoked"
            ? `${host} · Session wiped`
            : `${host} · Session expired`

      return h.div
        .attrs({
          "data-testid": testId,
          "data-browser-signin-status": props.status
        })
        .class(
          "flex min-w-0 items-center gap-2 rounded-lg border border-subtle bg-surface-secondary px-3 py-2 text-xs text-secondary"
        )
        .children(
          Icon(h, { name: iconName, size: 13, className: "shrink-0 text-tertiary" }),
          h.span.class("truncate font-medium text-primary").children(displayLabel),
          h.span.class("text-tertiary").children("·"),
          h.span.class("truncate text-secondary").children(summaryText)
        )
    }

    const busy = props.submitting === true
    const inControl = model.inControl

    return h.section
      .attrs({
        role: "region",
        "aria-label": `Sign in to ${host} in a secure browser tab`,
        "data-testid": testId,
        "data-browser-signin-status": "awaiting_signin",
        "data-browser-in-control": inControl ? "true" : "false"
      })
      .class("flex min-w-0 flex-col gap-3 rounded-xl border border-default bg-surface-elevated p-4")
      .children(
        h.div.class("flex min-w-0 items-center justify-between gap-2").children(
          h.div.class("flex min-w-0 items-center gap-2").children(
            Icon(h, { name: "globe", size: 14, className: "shrink-0 text-secondary" }),
            h.span
              .attrs({ "data-testid": "browser-signin-heading" })
              .class("truncate text-sm font-medium text-primary")
              .children(`Sign in to ${host} in a secure browser tab`)
          ),
          Badge(h, {
            color: inControl ? "info" : "secondary",
            variant: "soft",
            size: "sm",
            children: inControl ? "You have control" : "Encrypted vault"
          })
        ),

        h.p
          .attrs({ "data-testid": "browser-signin-description" })
          .class("text-xs text-secondary break-words")
          .children(
            inControl
              ? `Complete sign-in on ${host} using your passkey, SSO, or 1Password in the live browser viewport, then hand control back. Write actions still require your approval.`
              : `Take control of the isolated ${host} browser tab to sign in directly with passkey, SSO, or 1Password. Passwords are never captured or stored.`
          ),

        props.error !== undefined && props.error !== null
          ? Alert(h, {
              color: "danger",
              variant: "soft",
              description: props.error,
              attrs: { "data-testid": "browser-signin-error" }
            })
          : null,

        h.div.class("flex min-w-0 flex-wrap items-center justify-between gap-2 pt-0.5").children(
          h.span
            .attrs({ "data-testid": "browser-signin-origin" })
            .class("inline-flex min-w-0 items-center gap-1.5 font-mono text-[11px] text-tertiary")
            .children(
              Icon(h, { name: "lock", size: 12, className: "shrink-0" }),
              h.span.class("truncate").children(props.origin)
            ),
          h.div.class("ml-auto flex shrink-0 items-center gap-2").children(
            Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "xs",
              disabled: busy,
              attrs: { "data-testid": "browser-signin-cancel-btn" },
              onClick: BrowserSignInCardMessage.ClickedCancel(),
              children: "Cancel"
            }),
            inControl
              ? Button(h, {
                  color: "primary",
                  variant: "solid",
                  size: "xs",
                  disabled: busy,
                  loading: busy,
                  attrs: { "data-testid": "browser-signin-handback-btn" },
                  onClick: BrowserSignInCardMessage.ClickedHandBack(),
                  children: [
                    Icon(h, { name: "check", size: 12 }),
                    h.span("Done — Hand back to agent")
                  ]
                })
              : Button(h, {
                  color: "primary",
                  variant: "solid",
                  size: "xs",
                  disabled: busy,
                  loading: busy,
                  attrs: { "data-testid": "browser-signin-take-control-btn" },
                  onClick: BrowserSignInCardMessage.ClickedTakeControl(),
                  children: [
                    Icon(h, { name: "hand", size: 12 }),
                    h.span("Take control")
                  ]
                })
          )
        )
      )
  }
})
