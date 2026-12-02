import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import {
  FireLoopVerdict,
  fireLoopTriggerLabel,
  formatCompactTokens,
  formatUsdMicros
} from "@openagentsinc/shared/hybrid-offload.ts"
import { Button } from "../Button.ts"
import { Icon } from "../Icon.ts"

export const FireLoopNoticeProps = Schema.Struct({
  verdict: FireLoopVerdict,
  sessionId: Schema.optional(Schema.String),
  turnId: Schema.optional(Schema.String),
  busy: Schema.optional(Schema.Boolean),
  defaultShowEvidence: Schema.optional(Schema.Boolean),
  testId: Schema.optional(Schema.String)
})
export type FireLoopNoticeProps = typeof FireLoopNoticeProps.Type

export const FireLoopNoticeModel = Schema.Struct({
  showEvidence: Schema.Boolean
})
export type FireLoopNoticeModel = typeof FireLoopNoticeModel.Type

export const FireLoopNoticeMessage = UiSchema.TaggedEnum({
  ToggledEvidence: {},
  ClickedSteer: {},
  ClickedResume: {}
})
export type FireLoopNoticeMessage = typeof FireLoopNoticeMessage.Type

export const FireLoopNoticeEvents = UiSchema.TaggedEnum({
  RequestedSteer: {
    prompt: Schema.String
  },
  RequestedResume: {}
})
export type FireLoopNoticeEvents = typeof FireLoopNoticeEvents.Type

/**
 * Quiet monochrome `@effect/ui` inline transcript card rendered when `Fire Loop`
 * halts an unproductive or looping run (ADE-6 / #54).
 *
 * Shows root cause, concise evidence lines, token/cost receipt, and quiet
 * Steer / Resume actions — zero top-bar chrome and strictly semantic design tokens.
 */
export const FireLoopNotice = Html.component({
  name: "FireLoopNotice",
  props: FireLoopNoticeProps,
  model: FireLoopNoticeModel,
  message: FireLoopNoticeMessage,
  events: FireLoopNoticeEvents
}).make({
  init: ({ props }) => ({
    showEvidence: props.defaultShowEvidence ?? true
  }),
  update: {
    ToggledEvidence: ($) => $.evolve({ showEvidence: (open) => !open }),
    ClickedSteer: ($) => {
      if ($.props.busy) return $.model
      const prompt =
        $.props.verdict.suggestedNextStep.trim() ||
        $.props.verdict.rootCause.trim() ||
        "Pause and inspect the last failing step before continuing."
      return $.evolve({}).emit(FireLoopNoticeEvents.RequestedSteer({ prompt }))
    },
    ClickedResume: ($) => {
      if ($.props.busy) return $.model
      return $.evolve({}).emit(FireLoopNoticeEvents.RequestedResume())
    }
  },
  view: (h, model) => {
    const props = h.props
    const { verdict } = props
    const testId = props.testId ?? "fire-loop-notice"
    const busy = Boolean(props.busy)
    const triggerText = fireLoopTriggerLabel(verdict.triggerKind)
    const burnedCost = formatUsdMicros(verdict.estimatedCostUsdMicros)
    const savedMicros = verdict.estimatedSavedUsdMicros ?? 0
    const costSummary =
      savedMicros > 0
        ? `${formatCompactTokens(verdict.tokensBurned)} · ${burnedCost} burned · ~${formatUsdMicros(savedMicros)} saved`
        : `${formatCompactTokens(verdict.tokensBurned)} · ${burnedCost} burned`

    return h.section
      .attrs({
        role: "status",
        "aria-live": "polite",
        "data-testid": testId,
        "data-fire-loop-trigger": verdict.triggerKind ?? "none"
      })
      .class(
        "flex min-w-0 flex-col gap-2.5 rounded-lg border border-default bg-surface-secondary p-3.5 text-sm text-primary"
      )
      .children(
        h.div.class("flex min-w-0 flex-wrap items-center justify-between gap-2").children(
          h.div.class("flex min-w-0 items-center gap-2").children(
            Icon(h, { name: "stop", size: 14, className: "shrink-0 text-secondary" }),
            h.span.class("font-medium text-primary").children("Run stopped by Fire Loop"),
            h.span.class("text-tertiary").children("·"),
            h.span
              .attrs({ "data-testid": `${testId}-trigger` })
              .class("text-xs text-secondary")
              .children(triggerText)
          ),
          h.span
            .attrs({ "data-testid": `${testId}-cost` })
            .class("font-mono text-xs text-tertiary")
            .children(costSummary)
        ),

        h.div.class("flex min-w-0 flex-col gap-1 text-xs leading-relaxed").children(
          h.p
            .attrs({ "data-testid": `${testId}-root-cause` })
            .class("text-primary")
            .children(verdict.rootCause || verdict.summary),
          verdict.suggestedNextStep.trim().length > 0
            ? h.p
                .attrs({ "data-testid": `${testId}-next-step` })
                .class("text-secondary")
                .children(verdict.suggestedNextStep)
            : null
        ),

        verdict.evidence.length > 0
          ? h.div.class("flex min-w-0 flex-col gap-1.5").children(
              Button(h, {
                color: "secondary",
                variant: "ghost",
                size: "xs",
                className: "w-fit px-1.5 text-xs text-secondary",
                attrs: {
                  "data-testid": `${testId}-evidence-toggle`,
                  "aria-expanded": model.showEvidence ? "true" : "false"
                },
                onClick: FireLoopNoticeMessage.ToggledEvidence(),
                children: [
                  Icon(h, {
                    name: model.showEvidence ? "chevron-down" : "chevron-right",
                    size: 12
                  }),
                  h.span(
                    `${model.showEvidence ? "Hide" : "Show"} evidence (${verdict.evidence.length})`
                  )
                ]
              }),
              model.showEvidence
                ? h.ul
                    .attrs({ "data-testid": `${testId}-evidence` })
                    .class(
                      "flex flex-col gap-1 rounded-md border border-subtle bg-surface px-2.5 py-2 font-mono text-xs text-secondary"
                    )
                    .children(
                      ...verdict.evidence.map((line, idx) =>
                        h.li
                          .key(`ev-${idx}`)
                          .class("truncate")
                          .children(line)
                      )
                    )
                : null
            )
          : null,

        h.div.class("flex flex-wrap items-center gap-2 pt-0.5").children(
          Button(h, {
            color: "primary",
            variant: "solid",
            size: "sm",
            disabled: busy,
            attrs: { "data-testid": `${testId}-steer-btn` },
            onClick: FireLoopNoticeMessage.ClickedSteer(),
            children: [
              Icon(h, { name: "corner-down-left", size: 13 }),
              h.span("Steer")
            ]
          }),
          Button(h, {
            color: "secondary",
            variant: "outline",
            size: "sm",
            disabled: busy,
            attrs: { "data-testid": `${testId}-resume-btn` },
            onClick: FireLoopNoticeMessage.ClickedResume(),
            children: [
              Icon(h, { name: "rotate-cw", size: 13 }),
              h.span("Resume")
            ]
          })
        )
      )
  }
})
