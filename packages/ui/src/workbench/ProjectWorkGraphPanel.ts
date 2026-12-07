// Firm reason: 6 (Approved @openagentsinc/ui monochrome Effect v4 workbench component for Wave 4 openagents.work.v1 Scope & Capacity Dial and Work Triage).
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import {
  ProjectCapacityRollupSchema,
  WorkItemDispositionSchema,
  WorkItemRecordSchema,
  type WorkItemDisposition
} from "@openagentsinc/shared/pro-work-and-surfaces.ts"
import { Icon } from "../icons/index.ts"
import { Badge, Button, Input } from "../primitives/index.ts"

export const ProjectWorkGraphPanelProps = Schema.Struct({
  items: Schema.Array(WorkItemRecordSchema),
  capacity: ProjectCapacityRollupSchema,
  busyWorkItemId: Schema.optional(Schema.NullOr(Schema.String)),
  creatingItem: Schema.optional(Schema.Boolean)
})
export type ProjectWorkGraphPanelProps = typeof ProjectWorkGraphPanelProps.Type

export const ProjectWorkGraphPanelModel = Schema.Struct({
  composerOpen: Schema.Boolean,
  titleDraft: Schema.String,
  estimateDaysDraft: Schema.String,
  dispositionDraft: WorkItemDispositionSchema
})
export type ProjectWorkGraphPanelModel = typeof ProjectWorkGraphPanelModel.Type

export const ProjectWorkGraphPanelMessage = UiSchema.TaggedEnum({
  ToggledComposer: {},
  UpdatedTitleDraft: { value: Schema.String },
  UpdatedEstimateDraft: { value: Schema.String },
  PickedDispositionDraft: { disposition: WorkItemDispositionSchema },
  SubmittedNewWorkItem: {},
  ClickedSetDisposition: {
    workItemId: Schema.String,
    title: Schema.String,
    expectedRevision: Schema.Number,
    disposition: WorkItemDispositionSchema
  }
})
export type ProjectWorkGraphPanelMessage = typeof ProjectWorkGraphPanelMessage.Type

export const ProjectWorkGraphPanelEvents = UiSchema.TaggedEnum({
  RequestedUpsertWorkItem: {
    workItemId: Schema.optional(Schema.String),
    expectedRevision: Schema.optional(Schema.Number),
    title: Schema.String,
    disposition: Schema.optional(WorkItemDispositionSchema),
    timeboxEstimateDays: Schema.optional(Schema.Number)
  }
})
export type ProjectWorkGraphPanelEvents = typeof ProjectWorkGraphPanelEvents.Type

const DISPOSITION_OPTIONS: ReadonlyArray<{
  readonly id: WorkItemDisposition
  readonly label: string
}> = [
  { id: "keep_full", label: "Keep" },
  { id: "keep_reduced", label: "Reduce" },
  { id: "defer", label: "Defer" },
  { id: "cut", label: "Cut" }
]

export const ProjectWorkGraphPanel = Html.component({
  name: "ProjectWorkGraphPanel",
  props: ProjectWorkGraphPanelProps,
  model: ProjectWorkGraphPanelModel,
  message: ProjectWorkGraphPanelMessage,
  events: ProjectWorkGraphPanelEvents,
  restore: false
}).make({
  init: () => ({
    composerOpen: false,
    titleDraft: "",
    estimateDaysDraft: "3",
    dispositionDraft: "keep_full" as const
  }),

  update: {
    ToggledComposer: ($) => $.evolve({ composerOpen: !$.model.composerOpen }),
    UpdatedTitleDraft: ($, { value }) => $.evolve({ titleDraft: value }),
    UpdatedEstimateDraft: ($, { value }) => $.evolve({ estimateDaysDraft: value }),
    PickedDispositionDraft: ($, { disposition }) =>
      $.evolve({ dispositionDraft: disposition }),

    SubmittedNewWorkItem: ($) => {
      const title = $.model.titleDraft.trim()
      if (!title) return $.model
      const parsedDays = Number.parseFloat($.model.estimateDaysDraft)
      const timeboxEstimateDays =
        Number.isFinite(parsedDays) && parsedDays >= 0 ? parsedDays : undefined
      return $.evolve({
        composerOpen: false,
        titleDraft: "",
        estimateDaysDraft: "3"
      }).emit(
        ProjectWorkGraphPanelEvents.RequestedUpsertWorkItem({
          title,
          disposition: $.model.dispositionDraft,
          ...(timeboxEstimateDays !== undefined ? { timeboxEstimateDays } : {})
        })
      )
    },

    ClickedSetDisposition: ($, { workItemId, title, expectedRevision, disposition }) =>
      $.emit(
        ProjectWorkGraphPanelEvents.RequestedUpsertWorkItem({
          workItemId,
          expectedRevision,
          title,
          disposition
        })
      )
  },

  view: (h, model) => {
    const items = h.props.items
    const cap = h.props.capacity
    const canSubmit = !h.props.creatingItem && model.titleDraft.trim().length > 0

    return h.div
      .attrs({ "data-testid": "project-work-graph-panel" })
      .class("flex flex-col gap-2.5")
      .children(
        h.div.class("flex items-center justify-between gap-2 px-0.5").children(
          h.div.class("flex items-center gap-1.5").children(
            h.span
              .class("text-[11px] font-semibold uppercase tracking-wide text-tertiary")
              .children("Scope & Capacity"),
            items.length > 0
              ? Badge(h, {
                  color: cap.overCapacity ? "danger" : "secondary",
                  variant: cap.overCapacity ? "solid" : "soft",
                  size: "sm",
                  pill: true,
                  attrs: { "data-testid": "project-work-capacity-badge" },
                  children: `${cap.committedDays}d / ${cap.effectiveCapacityDays}d`
                })
              : null
          ),
          Button(h, {
            color: "secondary",
            variant: "outline",
            size: "3xs",
            attrs: { "data-testid": "new-work-item-toggle-btn" },
            onClick: ProjectWorkGraphPanelMessage.ToggledComposer(),
            children: [
              Icon(h, { name: "plus", size: 11 }),
              h.span(model.composerOpen ? "Close" : "Work")
            ]
          })
        ),

        items.length > 0
          ? h.div
              .attrs({ "data-testid": "project-capacity-summary" })
              .class("flex flex-wrap items-center justify-between gap-2 rounded-lg border border-subtle bg-surface px-2.5 py-1.5 text-[11px] text-secondary")
              .children(
                h.span(
                  cap.overCapacity
                    ? `Over capacity by ${Math.abs(cap.remainingDays)}d (${cap.riskBufferPct}% buffer)`
                    : `${cap.remainingDays}d remaining (${cap.riskBufferPct}% buffer)`
                ),
                h.span(
                  `Keep ${cap.countsByDisposition.keep_full + cap.countsByDisposition.keep_reduced} · Defer ${cap.countsByDisposition.defer} · Cut ${cap.countsByDisposition.cut}`
                )
              )
          : null,

        model.composerOpen
          ? h.div
              .attrs({ "data-testid": "new-work-item-form" })
              .class("flex flex-col gap-2 rounded-xl border border-default bg-surface p-3")
              .children(
                Input(h, {
                  size: "sm",
                  placeholder: "Workstream or milestone title...",
                  value: model.titleDraft,
                  attrs: { "data-testid": "work-title-input" },
                  onInput: (value) =>
                    ProjectWorkGraphPanelMessage.UpdatedTitleDraft({ value })
                }),
                h.div.class("flex flex-wrap items-center justify-between gap-2").children(
                  h.div.class("flex items-center gap-1.5").children(
                    h.span.class("text-[11px] text-tertiary").children("Est. days"),
                    h.div.class("w-16").children(
                      Input(h, {
                        size: "sm",
                        value: model.estimateDaysDraft,
                        attrs: { "data-testid": "work-days-input" },
                        onInput: (value) =>
                          ProjectWorkGraphPanelMessage.UpdatedEstimateDraft({ value })
                      })
                    )
                  ),
                  h.div.class("flex items-center gap-1").children(
                    ...DISPOSITION_OPTIONS.map((opt) =>
                      Button(h, {
                        key: `draft-disp-${opt.id}`,
                        color: model.dispositionDraft === opt.id ? "primary" : "secondary",
                        variant: model.dispositionDraft === opt.id ? "solid" : "ghost",
                        size: "3xs",
                        attrs: { "data-testid": `work-draft-disp-${opt.id}` },
                        onClick: ProjectWorkGraphPanelMessage.PickedDispositionDraft({
                          disposition: opt.id
                        }),
                        children: opt.label
                      })
                    )
                  )
                ),
                h.div.class("flex justify-end").children(
                  Button(h, {
                    color: "primary",
                    variant: "solid",
                    size: "2xs",
                    disabled: !canSubmit,
                    attrs: { "data-testid": "work-submit-btn" },
                    onClick: ProjectWorkGraphPanelMessage.SubmittedNewWorkItem(),
                    children: h.props.creatingItem ? "Saving..." : "Add Workstream"
                  })
                )
              )
          : null,

        ...items.map((item) => {
          const isBusy = h.props.busyWorkItemId === item.workItemId
          return h.div
            .key(item.workItemId)
            .attrs({ "data-testid": `work-item-card-${item.workItemId}` })
            .class("flex flex-col gap-1.5 rounded-xl border border-subtle bg-surface p-2.5")
            .children(
              h.div.class("flex items-center justify-between gap-2").children(
                h.span
                  .class("min-w-0 truncate text-xs font-medium text-primary")
                  .children(item.title),
                h.div.class("flex shrink-0 items-center gap-1.5 text-[11px] text-tertiary").children(
                  item.timeboxEstimateDays !== undefined
                    ? h.span(`${item.timeboxEstimateDays}d`)
                    : null,
                  h.span(`r${item.revision}`)
                )
              ),
              h.div.class("flex flex-wrap items-center gap-1").children(
                ...DISPOSITION_OPTIONS.map((opt) => {
                  const active = item.disposition === opt.id
                  return Button(h, {
                    key: `${item.workItemId}-${opt.id}`,
                    color: active ? "primary" : "secondary",
                    variant: active ? "solid" : "outline",
                    size: "3xs",
                    disabled: isBusy,
                    attrs: {
                      "data-testid": `work-disp-btn-${item.workItemId}-${opt.id}`
                    },
                    onClick: ProjectWorkGraphPanelMessage.ClickedSetDisposition({
                      workItemId: item.workItemId,
                      title: item.title,
                      expectedRevision: item.revision,
                      disposition: opt.id
                    }),
                    children: opt.label
                  })
                })
              )
            )
        })
      )
  }
})
