import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { formatUiError } from "@openagentsinc/shared/error-format.ts"
import { Icon } from "@openagentsinc/ui/icons"
import {
  Alert,
  Button,
  CopyButton
} from "@openagentsinc/ui/primitives"

export const ErrorBannerProps = Schema.Struct({
  rawError: Schema.String,
  source: Schema.optional(Schema.Literals(["composer", "worker", "stream"])),
  sessionId: Schema.optional(Schema.String),
  testId: Schema.optional(Schema.String),
  dismissible: Schema.optional(Schema.Boolean)
})
export type ErrorBannerProps = typeof ErrorBannerProps.Type

export const ErrorBannerModel = Schema.Struct({
  expanded: Schema.Boolean
})
export type ErrorBannerModel = typeof ErrorBannerModel.Type

export const ErrorBannerMessage = UiSchema.TaggedEnum({
  ToggledDetails: {},
  ClickedDismiss: {}
})
export type ErrorBannerMessage = typeof ErrorBannerMessage.Type

export const ErrorBannerEmit = UiSchema.TaggedEnum({
  Dismissed: {}
})
export type ErrorBannerEmit = typeof ErrorBannerEmit.Type

/**
 * Readable, dismissable error banner with expandable technical diagnostics and
 * one-click copy. Replaces raw JSON error dumps and prevents translucent overlap.
 */
export const ErrorBanner = Html.component({
  name: "ErrorBanner",
  props: ErrorBannerProps,
  model: ErrorBannerModel,
  message: ErrorBannerMessage,
  events: ErrorBannerEmit
}).make({
  init: () => ({ expanded: false }),
  update: {
    ToggledDetails: ($) => $.evolve({ expanded: !$.model.expanded }),
    ClickedDismiss: ($) => $.emit(ErrorBannerEmit.Dismissed())
  },
  view: (h, model) => {
    const formatted = formatUiError(h.props.rawError, {
      source: h.props.source,
      sessionId: h.props.sessionId
    })
    const canDismiss = h.props.dismissible !== false

    return Alert(h, {
      color: "danger",
      variant: "soft",
      className: "oa-error-banner",
      actionsPlacement: "bottom",
      attrs: {
        ...(h.props.testId ? { "data-testid": h.props.testId } : {})
      },
      title: h.div.class("flex items-center justify-between gap-2").children(
        h.div.class("flex min-w-0 flex-wrap items-center gap-1.5").children(
          h.span.class("font-medium").children(formatted.title),
          formatted.code
            ? h.span
              .attrs({ "data-slot": "error-code-pill" })
              .children(formatted.code)
            : null
        ),
        canDismiss
          ? Button(h, {
            color: "secondary",
            variant: "ghost",
            size: "2xs",
            uniform: true,
            attrs: {
              "aria-label": "Dismiss error",
              title: "Dismiss error",
              "data-testid": "error-banner-dismiss"
            },
            onClick: ErrorBannerMessage.ClickedDismiss(),
            children: Icon(h, { name: "x", size: 13 })
          })
          : null
      ),
      description: h.div.class("flex flex-col gap-2").children(
        h.p.class("m-0 leading-snug").children(formatted.summary),
        h.div.class("flex flex-wrap items-center gap-1.5").children(
          Button(h, {
            color: "secondary",
            variant: "ghost",
            size: "2xs",
            attrs: {
              "aria-expanded": String(model.expanded),
              "data-testid": "error-banner-toggle-details"
            },
            onClick: ErrorBannerMessage.ToggledDetails(),
            children: [
              Icon(h, { name: model.expanded ? "chevron-up" : "chevron-down", size: 12 }),
              h.span(model.expanded ? "Hide details" : "Details")
            ]
          }),
          model.expanded
            ? CopyButton(h, {
              key: `copy-err-${h.props.testId ?? "banner"}`,
              props: {
                copyValue: formatted.details,
                size: "2xs",
                variant: "ghost",
                color: "secondary",
                ariaLabel: "Copy error details"
              }
            })
            : null
        ),
        model.expanded
          ? h.pre
            .attrs({
              "data-slot": "error-banner-details",
              "data-testid": "error-banner-details"
            })
            .children(formatted.details)
          : null
      )
    })
  }
})
