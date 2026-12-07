import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { formatUiError } from "@openagentsinc/shared/error-format.ts"
import { Icon } from "../icons/index.ts"
import { Button, CopyButton } from "../primitives/index.ts"
import { ComposerStatusBanner } from "../workbench/WorkspaceBanner.ts"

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
 * A dismissible error above a thread or a composer: a coral ring, one line and
 * one button, like the other banners (`ComposerStatusBanner`). It has no box
 * and no fill. `Details` opens the full sentence and the raw text, which holds the error
 * code, with a copy action, so the line never carries a raw payload.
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
    const testId = h.props.testId ?? "error-banner"

    return h.div.class("oa-error-banner").children(
      ComposerStatusBanner(h, {
        key: `error-line-${testId}`,
        testId,
        role: "alert",
        ring: { state: "semantic", tone: "alert" },
        title: formatted.title,
        detail: formatted.summary,
        action: Button(h, {
          color: "secondary",
          variant: "outline",
          size: "xs",
          attrs: {
            "aria-expanded": String(model.expanded),
            "data-testid": "error-banner-toggle-details"
          },
          onClick: ErrorBannerMessage.ToggledDetails(),
          children: model.expanded ? "Hide" : "Details"
        }),
        more: canDismiss
          ? Button(h, {
            color: "secondary",
            variant: "ghost",
            size: "xs",
            uniform: true,
            attrs: {
              "aria-label": "Dismiss",
              title: "Dismiss",
              "data-testid": "error-banner-dismiss"
            },
            onClick: ErrorBannerMessage.ClickedDismiss(),
            children: Icon(h, { name: "x", size: 14 })
          })
          : null
      }),
      model.expanded
        ? h.div.attrs({ "data-slot": "error-banner-body" }).children(
          h.p.attrs({ "data-slot": "error-banner-summary" }).children(formatted.summary),
          h.div.attrs({ "data-slot": "error-banner-raw" }).children(
            h.pre
              .attrs({
                "data-slot": "error-banner-details",
                "data-testid": "error-banner-details"
              })
              .children(formatted.details),
            h.div.attrs({ "data-slot": "error-banner-copy" }).children(
              CopyButton(h, {
                key: `copy-err-${testId}`,
                props: {
                  copyValue: formatted.details,
                  size: "2xs",
                  variant: "ghost",
                  color: "secondary",
                  uniform: true,
                  ariaLabel: "Copy error details"
                }
              })
            )
          )
        )
        : null
    )
  }
})
