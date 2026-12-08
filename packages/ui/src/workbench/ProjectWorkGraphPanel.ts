// Firm reason: 6 (Approved @openagentsinc/ui Darklit Effect v4 workbench component for Wave 4 openagents.work.v1 Scope & Capacity tree and Work Triage, roadmap 6.5).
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
import { InlinePair } from "../InlinePair.ts"
import { Button, Input } from "../primitives/index.ts"
import { RingGlyph } from "../RingGlyph.ts"
import {
  SPLINE_GRAPH_INITIAL_STATE,
  SplineGraph,
  type SplineGraphEdge,
  SplineGraphInspector,
  type SplineGraphNode,
  type SplineGraphRing,
  SplineGraphState
} from "../SplineGraph.ts"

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
  dispositionDraft: WorkItemDispositionSchema,
  graph: SplineGraphState
})
export type ProjectWorkGraphPanelModel = typeof ProjectWorkGraphPanelModel.Type

export const ProjectWorkGraphPanelMessage = UiSchema.TaggedEnum({
  ToggledComposer: {},
  UpdatedTitleDraft: { value: Schema.String },
  UpdatedEstimateDraft: { value: Schema.String },
  PickedDispositionDraft: { disposition: WorkItemDispositionSchema },
  SubmittedNewWorkItem: {},
  ChangedGraph: { state: SplineGraphState },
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

const dispositionRing = (disposition: WorkItemDisposition | undefined): SplineGraphRing => {
  switch (disposition) {
    case "keep_full":
    case "accepted":
      return "ok"
    case "keep_reduced":
      return "info"
    case "defer":
      return "warn"
    case "cut":
    case "rejected":
      return "alert"
    default:
      return "idle"
  }
}

const dispositionLabel = (disposition: WorkItemDisposition | undefined): string =>
  DISPOSITION_OPTIONS.find((opt) => opt.id === disposition)?.label ?? "Keep"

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
    dispositionDraft: "keep_full" as const,
    graph: SPLINE_GRAPH_INITIAL_STATE
  }),

  update: {
    ToggledComposer: ($) => $.evolve({ composerOpen: !$.model.composerOpen }),
    UpdatedTitleDraft: ($, { value }) => $.evolve({ titleDraft: value }),
    UpdatedEstimateDraft: ($, { value }) => $.evolve({ estimateDaysDraft: value }),
    PickedDispositionDraft: ($, { disposition }) =>
      $.evolve({ dispositionDraft: disposition }),
    ChangedGraph: ($, { state }) => $.evolve({ graph: state }),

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

    const treeNodes: Array<SplineGraphNode> = [
      {
        id: "scope",
        label: "Capacity",
        ring: cap.overCapacity ? "alert" : "ok",
        stateLabel: `${cap.committedDays}d of ${cap.effectiveCapacityDays}d`
      },
      ...items.map((item) => ({
        id: item.workItemId,
        label: item.title,
        ring: dispositionRing(item.disposition),
        group: item.disposition,
        stateLabel: dispositionLabel(item.disposition)
      }))
    ]
    const treeEdges: Array<SplineGraphEdge> = items.map((item) => ({
      from: "scope",
      to: item.workItemId
    }))
    const selectedItem = items.find((item) => item.workItemId === model.graph.selectedId)

    return h.div
      .attrs({ "data-testid": "project-work-graph-panel" })
      .class("flex flex-col gap-3")
      .children(
        h.div.class("flex items-center justify-between gap-2 px-0.5").children(
          h.div.class("flex items-center gap-2").children(
            RingGlyph(h, {
              state: "semantic",
              tone: cap.overCapacity ? "alert" : "ok",
              size: 10,
              decorative: true
            }),
            InlinePair(h, {
              primary: "Capacity",
              muted: items.length > 0 ? `${cap.committedDays}d / ${cap.effectiveCapacityDays}d` : "Empty",
              testId: "project-work-capacity-badge"
            })
          ),
          Button(h, {
            color: "secondary",
            variant: "ghost",
            size: "xs",
            attrs: { "data-testid": "new-work-item-toggle-btn" },
            onClick: ProjectWorkGraphPanelMessage.ToggledComposer(),
            children: [
              Icon(h, { name: "plus", size: 14 }),
              h.span(model.composerOpen ? "Close" : "Work")
            ]
          })
        ),

        items.length > 0
          ? h.div
              .attrs({ "data-testid": "project-capacity-summary" })
              .class("flex flex-wrap items-center justify-between gap-3 border-b border-subtle pb-2 text-xs tabular-nums text-secondary")
              .children(
                h.span(
                  cap.overCapacity
                    ? `Over by ${Math.abs(cap.remainingDays)}d`
                    : `${cap.remainingDays}d left`
                ),
                h.span.class("inline-flex items-center gap-3 text-tertiary").children(
                  h.span(`Keep ${cap.countsByDisposition.keep_full + cap.countsByDisposition.keep_reduced}`),
                  h.span(`Defer ${cap.countsByDisposition.defer}`),
                  h.span(`Cut ${cap.countsByDisposition.cut}`)
                )
              )
          : null,

        items.length > 0
          ? SplineGraph(h, {
              label: "Capacity",
              layout: "tree",
              rootId: "scope",
              nodes: treeNodes,
              edges: treeEdges,
              state: model.graph,
              onState: (state) => ProjectWorkGraphPanelMessage.ChangedGraph({ state }),
              compact: true,
              halo: false,
              testId: "project-work-graph-tree",
              inspector:
                selectedItem !== undefined
                  ? SplineGraphInspector(h, {
                      key: `work-inspector-${selectedItem.workItemId}`,
                      card: {
                        name: selectedItem.title,
                        ring:
                          selectedItem.disposition === "keep_full" || selectedItem.disposition === "accepted"
                            ? { state: "semantic", tone: "ok" }
                            : selectedItem.disposition === "keep_reduced"
                              ? { state: "semantic", tone: "info" }
                              : selectedItem.disposition === "defer"
                                ? { state: "semantic", tone: "warn" }
                                : { state: "semantic", tone: "alert" },
                        bullets:
                          selectedItem.timeboxEstimateDays !== undefined
                            ? [dispositionLabel(selectedItem.disposition), `${selectedItem.timeboxEstimateDays}d estimate`]
                            : [dispositionLabel(selectedItem.disposition)]
                      },
                      menu: DISPOSITION_OPTIONS.filter((opt) => opt.id !== selectedItem.disposition).map(
                        (opt) => ({
                          value: opt.id,
                          label: opt.label,
                          onPick: ProjectWorkGraphPanelMessage.ClickedSetDisposition({
                            workItemId: selectedItem.workItemId,
                            title: selectedItem.title,
                            expectedRevision: selectedItem.revision,
                            disposition: opt.id
                          })
                        })
                      ),
                      testId: "project-work-graph-inspector"
                    })
                  : undefined
            })
          : null,

        model.composerOpen
          ? h.div
              .attrs({ "data-testid": "new-work-item-form" })
              .class("flex flex-col gap-2 rounded-xl border border-default bg-surface p-3")
              .children(
                Input(h, {
                  size: "sm",
                  placeholder: "Workstream title",
                  value: model.titleDraft,
                  attrs: { "data-testid": "work-title-input" },
                  onInput: (value) =>
                    ProjectWorkGraphPanelMessage.UpdatedTitleDraft({ value })
                }),
                h.div.class("flex flex-wrap items-center justify-between gap-2").children(
                  h.div.class("flex items-center gap-1.5").children(
                    h.span.class("text-xs text-tertiary").children("Days"),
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
                        size: "xs",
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
                    size: "xs",
                    disabled: !canSubmit,
                    attrs: { "data-testid": "work-submit-btn" },
                    onClick: ProjectWorkGraphPanelMessage.SubmittedNewWorkItem(),
                    children: h.props.creatingItem ? "Saving" : "Add work"
                  })
                )
              )
          : null,

        ...items.map((item) => {
          const isBusy = h.props.busyWorkItemId === item.workItemId
          return h.div
            .key(item.workItemId)
            .attrs({ "data-testid": `work-item-card-${item.workItemId}` })
            .class("flex flex-col gap-1.5 border-b border-subtle py-2")
            .children(
              h.div.class("flex items-center justify-between gap-2").children(
                h.div.class("flex min-w-0 items-center gap-2").children(
                  RingGlyph(h, {
                    state: "semantic",
                    tone:
                      item.disposition === "keep_full"
                        ? "ok"
                        : item.disposition === "keep_reduced"
                          ? "info"
                          : item.disposition === "defer"
                            ? "warn"
                            : "alert",
                    size: 10,
                    decorative: true
                  }),
                  h.span
                    .class("min-w-0 truncate text-xs font-medium text-primary")
                    .children(item.title)
                ),
                item.timeboxEstimateDays !== undefined
                  ? h.span.class("shrink-0 text-xs tabular-nums text-tertiary").children(`${item.timeboxEstimateDays}d`)
                  : null
              ),
              h.div.class("flex flex-wrap items-center gap-1").children(
                ...DISPOSITION_OPTIONS.map((opt) => {
                  const active = item.disposition === opt.id
                  return Button(h, {
                    key: `${item.workItemId}-${opt.id}`,
                    color: active ? "primary" : "secondary",
                    variant: active ? "solid" : "ghost",
                    size: "xs",
                    disabled: isBusy,
                    loading: isBusy && active,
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
