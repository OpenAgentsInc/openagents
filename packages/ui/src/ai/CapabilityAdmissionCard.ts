import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import {
  CAPABILITY_EFFECT_KINDS,
  CAPABILITY_EFFECT_LABELS,
  CapabilityAdmissionRequest,
  CapabilityEffectKind,
  CapabilityEffects,
  intersectCapabilityEffects,
  listEnabledEffects
} from "@openagentsinc/shared/capability-grants.ts"
import { Alert } from "../Alert.ts"
import { Badge } from "../Badge.ts"
import { Button } from "../Button.ts"
import { Checkbox } from "../Checkbox.ts"
import { Icon } from "../Icon.ts"

/**
 * Quiet monochrome `@effect/ui` Test-Time Capability Operational Admission Card (ADE-5).
 *
 * Displays the evaluated capability's name, description, passing eval summary badge
 * (e.g. `4/4 evals passed`), and independent NIP-CAP separated authority checkboxes
 * (`reads`, `writes`, `network`, `process`, `delegates`) so the user can uncheck any
 * optional effect before approving an `openagents.grant.v1` operational grant in one click.
 *
 * Built strictly from `src/ui/` primitives and semantic monochrome design tokens.
 */

export const CapabilityAdmissionCardProps = Schema.Struct({
  request: CapabilityAdmissionRequest,
  submitting: Schema.optional(Schema.Boolean),
  error: Schema.optional(Schema.NullOr(Schema.String)),
  testId: Schema.optional(Schema.String)
})
export type CapabilityAdmissionCardProps = typeof CapabilityAdmissionCardProps.Type

export const CapabilityAdmissionCardModel = Schema.Struct({
  selectedEffects: CapabilityEffects
})
export type CapabilityAdmissionCardModel = typeof CapabilityAdmissionCardModel.Type

export const CapabilityAdmissionCardMessage = UiSchema.TaggedEnum({
  ToggledEffect: {
    effect: CapabilityEffectKind,
    checked: Schema.Boolean
  },
  ClickedApprove: {},
  ClickedReject: {}
})
export type CapabilityAdmissionCardMessage = typeof CapabilityAdmissionCardMessage.Type

export const CapabilityAdmissionCardEvents = UiSchema.TaggedEnum({
  Approved: {
    requestId: Schema.String,
    capabilityId: Schema.String,
    evalRunId: Schema.String,
    approvedEffects: CapabilityEffects
  },
  Rejected: {
    requestId: Schema.String,
    capabilityId: Schema.String
  }
})
export type CapabilityAdmissionCardEvents = typeof CapabilityAdmissionCardEvents.Type

const setEffectFlag = (
  effects: CapabilityEffects,
  effect: CapabilityEffectKind,
  checked: boolean
): CapabilityEffects => ({
  ...effects,
  [effect]: checked
})

const formatScopeSummary = (request: CapabilityAdmissionRequest): ReadonlyArray<string> => {
  const parts: Array<string> = []
  if (request.scope.allowedPaths && request.scope.allowedPaths.length > 0) {
    parts.push(`paths: ${request.scope.allowedPaths.join(", ")}`)
  }
  if (request.scope.allowedHosts && request.scope.allowedHosts.length > 0) {
    parts.push(`hosts: ${request.scope.allowedHosts.join(", ")}`)
  }
  if (request.scope.maxCallsPerRun !== undefined) {
    parts.push(`max calls: ${request.scope.maxCallsPerRun}`)
  }
  return parts
}

export const CapabilityAdmissionCard = Html.component({
  name: "CapabilityAdmissionCard",
  props: CapabilityAdmissionCardProps,
  model: CapabilityAdmissionCardModel,
  message: CapabilityAdmissionCardMessage,
  events: CapabilityAdmissionCardEvents,
  restore: false
}).make({
  init: ({ props }) => ({
    selectedEffects: intersectCapabilityEffects(
      props.request.declaredEffects,
      props.request.requestedEffects
    )
  }),

  update: {
    ToggledEffect: ($, { effect, checked }) => {
      if ($.props.submitting || $.props.request.status !== "pending") return $.model
      // Never allow enabling an effect that the capability definition did not declare.
      if (!$.props.request.declaredEffects[effect]) return $.model
      return $.evolve({
        selectedEffects: setEffectFlag($.model.selectedEffects, effect, checked)
      })
    },

    ClickedApprove: ($) => {
      if ($.props.submitting || $.props.request.status !== "pending") return $.model
      const req = $.props.request
      const approvedEffects = intersectCapabilityEffects(
        req.declaredEffects,
        $.model.selectedEffects
      )
      return $.evolve({
        selectedEffects: approvedEffects
      }).emit(
        CapabilityAdmissionCardEvents.Approved({
          requestId: req.requestId,
          capabilityId: req.capabilityId,
          evalRunId: req.evalRunId,
          approvedEffects
        })
      )
    },

    ClickedReject: ($) => {
      if ($.props.submitting || $.props.request.status !== "pending") return $.model
      return $.evolve({}).emit(
        CapabilityAdmissionCardEvents.Rejected({
          requestId: $.props.request.requestId,
          capabilityId: $.props.request.capabilityId
        })
      )
    }
  },

  view: (h, model) => {
    const props = h.props
    const req = props.request
    const testId = props.testId ?? `capability-admission-card-${req.capabilityId}`
    const busy = Boolean(props.submitting)
    const evalBadgeText = `${req.evalPassedCount}/${req.evalTotalCount} evals passed`

    // Compact resolved monochrome summary row once approved or rejected.
    if (req.status !== "pending") {
      const grantedList = listEnabledEffects(req.requestedEffects)
      return h.div
        .attrs({
          "data-testid": testId,
          "data-admission-status": req.status
        })
        .class(
          "flex min-w-0 items-center justify-between gap-2 rounded-lg border border-subtle bg-surface-secondary px-3 py-2 text-xs text-secondary"
        )
        .children(
          h.div.class("flex min-w-0 items-center gap-2").children(
            Icon(h, {
              name: req.status === "approved" ? "check" : "minus",
              size: 13,
              className: "shrink-0 text-tertiary"
            }),
            h.span.class("truncate font-medium text-primary").children(req.name),
            h.span.class("text-tertiary").children("·"),
            h.span.class("truncate text-secondary").children(
              req.status === "approved"
                ? grantedList.length > 0
                  ? `Operational grant approved (${grantedList.join(", ")})`
                  : "Operational grant approved"
                : "Operational admission rejected"
            )
          ),
          Badge(h, {
            color: "secondary",
            variant: "soft",
            size: "sm",
            children: evalBadgeText
          })
        )
    }

    const effectiveSelected = intersectCapabilityEffects(
      req.declaredEffects,
      model.selectedEffects
    )
    const scopeParts = formatScopeSummary(req)

    return h.section
      .attrs({
        role: "region",
        "aria-label": `Capability admission: ${req.name}`,
        "data-testid": testId,
        "data-admission-status": "pending"
      })
      .class(
        "flex min-w-0 flex-col gap-3 rounded-xl border border-default bg-surface-elevated p-4"
      )
      .children(
        // Header: capability name, version, quiet monochrome eval pass badge, and description
        h.div.class("flex min-w-0 flex-col gap-1").children(
          h.div.class("flex min-w-0 items-center justify-between gap-2").children(
            h.div.class("flex min-w-0 items-center gap-2").children(
              Icon(h, { name: "shield", size: 14, className: "shrink-0 text-secondary" }),
              h.span
                .attrs({ "data-testid": "capability-admission-name" })
                .class("truncate text-sm font-medium text-primary")
                .children(req.name),
              h.span.class("shrink-0 font-mono text-[11px] text-tertiary").children(
                `v${req.version}`
              )
            ),
            Badge(h, {
              color: "secondary",
              variant: "soft",
              size: "sm",
              attrs: { "data-testid": "capability-eval-badge" },
              children: evalBadgeText
            })
          ),
          h.p
            .attrs({ "data-testid": "capability-admission-description" })
            .class("text-xs text-secondary break-words")
            .children(req.description)
        ),

        // Separated NIP-CAP effect grant toggles (`reads`, `writes`, `network`, `process`, `delegates`)
        h.div.class("flex min-w-0 flex-col gap-1.5").children(
          h.span.class("text-[11px] font-medium uppercase tracking-wide text-tertiary").children(
            "Separated authority grants"
          ),
          h.div
            .attrs({ "data-testid": "capability-effects-list" })
            .class("flex min-w-0 flex-col divide-y divide-subtle rounded-lg border border-subtle bg-surface-secondary")
            .children(
              ...CAPABILITY_EFFECT_KINDS.map((effect) => {
                const declared = req.declaredEffects[effect] === true
                const checked = declared && effectiveSelected[effect] === true
                const meta = CAPABILITY_EFFECT_LABELS[effect]
                return h.div
                  .key(`cap-row-${effect}`)
                  .attrs({
                    "data-testid": `capability-effect-row-${effect}`,
                    "data-declared": declared ? "true" : "false",
                    "data-granted": checked ? "true" : "false"
                  })
                  .class("flex min-w-0 items-center justify-between gap-2 px-3 py-2")
                  .children(
                    h.div.class("flex min-w-0 items-center gap-2.5").children(
                      Checkbox(h, {
                        key: `cap-chk-${effect}`,
                        checked,
                        disabled: busy || !declared,
                        label: meta.label,
                        ariaLabel: `Allow ${meta.label} authority`,
                        testId: `capability-effect-${effect}`,
                        onCheckedChange: (nextChecked) =>
                          CapabilityAdmissionCardMessage.ToggledEffect({
                            effect,
                            checked: nextChecked
                          })
                      }),
                      h.span.class("truncate text-xs text-tertiary").children(meta.summary)
                    ),
                    Badge(h, {
                      color: "secondary",
                      variant: checked ? "outline" : "soft",
                      size: "sm",
                      attrs: { "data-testid": `capability-effect-badge-${effect}` },
                      children: !declared ? "not declared" : checked ? "granted" : "excluded"
                    })
                  )
              })
            )
        ),

        // Optional scope summary row (allowedPaths / allowedHosts / maxCallsPerRun)
        scopeParts.length > 0
          ? h.p
              .attrs({ "data-testid": "capability-scope-summary" })
              .class("font-mono text-[11px] text-tertiary break-words")
              .children(`Scope · ${scopeParts.join(" · ")}`)
          : null,

        // Inline submission error
        props.error !== undefined && props.error !== null
          ? Alert(h, {
              color: "danger",
              variant: "soft",
              description: props.error
            })
          : null,

        // Footer: quiet grant contract note + 1-click Reject / Approve operational grant
        h.div.class("flex min-w-0 flex-wrap items-center justify-between gap-2 pt-0.5").children(
          h.span.class("font-mono text-[11px] text-tertiary").children(
            `openagents.grant.v1 · ${req.evalRunId}`
          ),
          h.div.class("ml-auto flex shrink-0 items-center gap-2").children(
            Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "xs",
              disabled: busy,
              attrs: { "data-testid": "capability-reject-btn" },
              onClick: CapabilityAdmissionCardMessage.ClickedReject(),
              children: "Reject"
            }),
            Button(h, {
              color: "primary",
              variant: "solid",
              size: "xs",
              disabled: busy,
              loading: busy,
              attrs: { "data-testid": "capability-approve-btn" },
              onClick: CapabilityAdmissionCardMessage.ClickedApprove(),
              children: [
                Icon(h, { name: "check", size: 12 }),
                h.span("Approve operational grant")
              ]
            })
          )
        )
      )
  }
})
