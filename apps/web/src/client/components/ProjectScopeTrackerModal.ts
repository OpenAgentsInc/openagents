// Firm reason: 6 (Approved @openagentsinc/ui Darklit opt-in Scope & Capacity Tracker modal wrapping ProjectWorkGraphPanel, #14493).
import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { WorkItemDispositionSchema } from "@openagentsinc/shared/pro-work-and-surfaces.ts"
import { Alert, Button, Dialog, Input } from "@openagentsinc/ui/primitives"
import { ProjectWorkGraphPanel } from "@openagentsinc/ui/workbench"
import {
  emptyProjectWorkGraphResponse,
  ProjectWorkGraphQuery,
  UpsertProjectWorkItemCommand,
  WorkGraphMutationAck
} from "../queries/ProPrimitivesQueries.ts"

export const ProjectScopeTrackerModalProps = Schema.Struct({
  projectId: Schema.String,
  projectName: Schema.String,
  open: Schema.Boolean
})
export type ProjectScopeTrackerModalProps = typeof ProjectScopeTrackerModalProps.Type

const BudgetMutationAck = UiSchema.TaggedEnum({
  Ok: { message: Schema.String },
  Failed: { message: Schema.String }
})
type BudgetMutationAck = typeof BudgetMutationAck.Type

const ProjectScopeTrackerModalModel = Schema.Struct({
  refreshNonce: Schema.Number,
  budgetEditing: Schema.Boolean,
  availableDaysDraft: Schema.String,
  riskBufferDraft: Schema.String,
  launchTargetDraft: Schema.String,
  busyWorkItemId: Schema.NullOr(Schema.String),
  creatingItem: Schema.Boolean,
  savingBudget: Schema.Boolean,
  notice: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String)
})

const ProjectScopeTrackerModalMessage = UiSchema.TaggedEnum({
  Closed: {},
  ClickedEditBudget: {
    availableDays: Schema.Number,
    riskBufferPercent: Schema.Number,
    launchTarget: Schema.String
  },
  ClickedCancelBudget: {},
  UpdatedAvailableDaysDraft: { value: Schema.String },
  UpdatedRiskBufferDraft: { value: Schema.String },
  UpdatedLaunchTargetDraft: { value: Schema.String },
  SubmittedBudget: {},
  SettledBudget: { result: BudgetMutationAck },
  RequestedUpsertWorkItem: {
    workItemId: Schema.optional(Schema.String),
    expectedRevision: Schema.optional(Schema.Number),
    title: Schema.String,
    disposition: Schema.optional(WorkItemDispositionSchema),
    timeboxEstimateDays: Schema.optional(Schema.Number)
  },
  SettledWorkItem: { result: WorkGraphMutationAck }
})

export const ProjectScopeTrackerModalEvents = UiSchema.TaggedEnum({
  Closed: {}
})

const SaveProjectCapacityCommand = Command.make(
  "openagents/SaveProjectCapacityBudget",
  {
    args: {
      projectId: Schema.String,
      availableEngineerDays: Schema.Number,
      riskBufferPct: Schema.Number,
      targetLaunchMs: Schema.optional(Schema.NullOr(Schema.Number))
    },
    mode: "switch"
  },
  ({ projectId, availableEngineerDays, riskBufferPct, targetLaunchMs }) =>
    Effect.promise(async () => {
      try {
        const res = await fetch(
          `/api/projects/${encodeURIComponent(projectId)}/work/capacity`,
          {
            method: "PUT",
            headers: {
              "content-type": "application/json",
              accept: "application/json"
            },
            credentials: "same-origin",
            body: JSON.stringify({
              availableEngineerDays,
              riskBufferPct,
              ...(targetLaunchMs !== undefined ? { targetLaunchMs } : {})
            })
          }
        )
        if (!res.ok) {
          let message = `Could not save capacity budget (HTTP ${res.status})`
          try {
            const body = (await res.json()) as { error?: string }
            if (typeof body?.error === "string" && body.error.trim().length > 0) {
              message = body.error.trim()
            }
          } catch {
            // ignore
          }
          return ProjectScopeTrackerModalMessage.SettledBudget({
            result: BudgetMutationAck.Failed({ message })
          })
        }
        return ProjectScopeTrackerModalMessage.SettledBudget({
          result: BudgetMutationAck.Ok({ message: "Capacity budget updated." })
        })
      } catch (err) {
        return ProjectScopeTrackerModalMessage.SettledBudget({
          result: BudgetMutationAck.Failed({
            message: err instanceof Error ? err.message : String(err)
          })
        })
      }
    })
)

export const ProjectScopeTrackerModal = Html.component({
  name: "ProjectScopeTrackerModal",
  props: ProjectScopeTrackerModalProps,
  model: ProjectScopeTrackerModalModel,
  message: ProjectScopeTrackerModalMessage,
  events: ProjectScopeTrackerModalEvents,
  restore: false,
  queries: {
    workGraph: {
      query: ProjectWorkGraphQuery,
      args: ({ model, props }) =>
        props.open
          ? { projectId: props.projectId, refresh: model.refreshNonce }
          : undefined
    }
  }
}).make({
  init: () => ({
    refreshNonce: 0,
    budgetEditing: false,
    availableDaysDraft: "20",
    riskBufferDraft: "20",
    launchTargetDraft: "",
    busyWorkItemId: null,
    creatingItem: false,
    savingBudget: false,
    notice: null,
    error: null
  }),

  update: {
    Closed: ($) =>
      $.evolve({ budgetEditing: false, notice: null, error: null }).emit(
        ProjectScopeTrackerModalEvents.Closed()
      ),

    ClickedEditBudget: ($, { availableDays, riskBufferPercent, launchTarget }) =>
      $.evolve({
        budgetEditing: true,
        availableDaysDraft: String(availableDays),
        riskBufferDraft: String(riskBufferPercent),
        launchTargetDraft: launchTarget,
        error: null,
        notice: null
      }),

    ClickedCancelBudget: ($) => $.evolve({ budgetEditing: false, error: null }),
    UpdatedAvailableDaysDraft: ($, { value }) => $.evolve({ availableDaysDraft: value }),
    UpdatedRiskBufferDraft: ($, { value }) => $.evolve({ riskBufferDraft: value }),
    UpdatedLaunchTargetDraft: ($, { value }) => $.evolve({ launchTargetDraft: value }),

    SubmittedBudget: ($) => {
      const days = Number.parseFloat($.model.availableDaysDraft)
      const buffer = Number.parseFloat($.model.riskBufferDraft)
      if (!Number.isFinite(days) || days < 0) {
        return $.evolve({ error: "Available engineer-days must be 0 or greater." })
      }
      if (!Number.isFinite(buffer) || buffer < 0 || buffer > 90) {
        return $.evolve({ error: "Risk buffer must be between 0% and 90%." })
      }
      const launchTarget = $.model.launchTargetDraft.trim()
      const parsedTargetMs =
        launchTarget.length > 0 ? Date.parse(`${launchTarget}T00:00:00Z`) : Number.NaN
      return $.evolve({ savingBudget: true, error: null, notice: null }).run(
        SaveProjectCapacityCommand.make({
          projectId: $.props.projectId,
          availableEngineerDays: days,
          riskBufferPct: buffer,
          ...(Number.isFinite(parsedTargetMs) ? { targetLaunchMs: parsedTargetMs } : {})
        })
      )
    },

    SettledBudget: ($, { result }) =>
      result._tag === "Failed"
        ? $.evolve({ savingBudget: false, error: result.message })
        : $.evolve({
            savingBudget: false,
            budgetEditing: false,
            notice: result.message,
            error: null,
            refreshNonce: $.model.refreshNonce + 1
          }),

    RequestedUpsertWorkItem: ($, args) =>
      $.evolve({
        busyWorkItemId: args.workItemId ?? null,
        creatingItem: !args.workItemId,
        error: null,
        notice: null
      }).run(
        Command.map(
          UpsertProjectWorkItemCommand.make({
            projectId: $.props.projectId,
            ...(args.workItemId ? { workItemId: args.workItemId } : {}),
            ...(args.expectedRevision !== undefined
              ? { expectedRevision: args.expectedRevision }
              : {}),
            title: args.title,
            ...(args.disposition ? { disposition: args.disposition } : {}),
            ...(args.timeboxEstimateDays !== undefined
              ? { timeboxEstimateDays: args.timeboxEstimateDays }
              : {})
          }),
          (result) => ProjectScopeTrackerModalMessage.SettledWorkItem({ result })
        )
      ),

    SettledWorkItem: ($, { result }) =>
      result._tag === "Failed"
        ? $.evolve({
            busyWorkItemId: null,
            creatingItem: false,
            error: result.message
          })
        : $.evolve({
            busyWorkItemId: null,
            creatingItem: false,
            notice: result.message,
            error: null,
            refreshNonce: $.model.refreshNonce + 1
          })
  },

  view: (h, model) => {
    const props = h.props
    const workGraph =
      AsyncResult.isSuccess(h.queries.workGraph)
        ? h.queries.workGraph.value
        : emptyProjectWorkGraphResponse(props.projectId)
    const cap = workGraph.capacity
    const targetIso =
      cap.targetLaunchMs !== null
        ? new Date(cap.targetLaunchMs).toISOString().slice(0, 10)
        : ""

    return Dialog(h, {
      open: props.open,
      size: "lg",
      title: `Scope & Capacity · ${props.projectName}`,
      description:
        "Keep, reduce, defer, or cut workstreams against a risk-buffered engineer-day budget.",
      testId: "project-scope-tracker-dialog",
      onClose: ProjectScopeTrackerModalMessage.Closed(),
      children: h.div.class("flex flex-col gap-3").children(
        model.error
          ? Alert(h, {
              color: "danger",
              variant: "soft",
              description: model.error,
              attrs: { "data-testid": "scope-tracker-error" }
            })
          : null,
        model.notice
          ? Alert(h, {
              color: "info",
              variant: "soft",
              description: model.notice,
              attrs: { "data-testid": "scope-tracker-notice" }
            })
          : null,

        // Compact capacity budget header & editor
        h.div
          .attrs({ "data-testid": "scope-tracker-budget-bar" })
          .class("flex flex-col gap-2 rounded-lg border border-subtle bg-surface-tertiary p-3")
          .children(
            h.div.class("flex flex-wrap items-center justify-between gap-2").children(
              h.div.class("flex flex-wrap items-center gap-3 text-xs").children(
                h.span
                  .class("font-medium text-primary")
                  .children(
                    `Budget: ${cap.availableEngineerDays}d (−${cap.riskBufferPct}% buffer = ${cap.effectiveCapacityDays}d effective)`
                  ),
                targetIso
                  ? h.span
                      .class("text-tertiary")
                      .children(`Target: ${targetIso}`)
                  : null
              ),
              !model.budgetEditing
                ? Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "2xs",
                    attrs: { "data-testid": "scope-tracker-edit-budget-btn" },
                    onClick: ProjectScopeTrackerModalMessage.ClickedEditBudget({
                      availableDays: cap.availableEngineerDays,
                      riskBufferPercent: cap.riskBufferPct,
                      launchTarget: targetIso
                    }),
                    children: "Edit budget"
                  })
                : null
            ),
            model.budgetEditing
              ? h.div.class("flex flex-wrap items-end gap-2").children(
                  h.div.class("w-32").children(
                    Input(h, {
                      value: model.availableDaysDraft,
                      placeholder: "Days",
                      size: "xs",
                      ariaLabel: "Available engineer days",
                      testId: "scope-tracker-days-input",
                      onInput: (value) =>
                        ProjectScopeTrackerModalMessage.UpdatedAvailableDaysDraft({ value })
                    })
                  ),
                  h.div.class("w-28").children(
                    Input(h, {
                      value: model.riskBufferDraft,
                      placeholder: "Buffer %",
                      size: "xs",
                      ariaLabel: "Risk buffer percent",
                      testId: "scope-tracker-buffer-input",
                      onInput: (value) =>
                        ProjectScopeTrackerModalMessage.UpdatedRiskBufferDraft({ value })
                    })
                  ),
                  h.div.class("min-w-0 flex-1").children(
                    Input(h, {
                      value: model.launchTargetDraft,
                      placeholder: "Launch date (e.g. 2026-06-15)",
                      size: "xs",
                      ariaLabel: "Launch target date",
                      testId: "scope-tracker-target-input",
                      onInput: (value) =>
                        ProjectScopeTrackerModalMessage.UpdatedLaunchTargetDraft({ value })
                    })
                  ),
                  Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "xs",
                    onClick: ProjectScopeTrackerModalMessage.ClickedCancelBudget(),
                    children: "Cancel"
                  }),
                  Button(h, {
                    color: "primary",
                    variant: "solid",
                    size: "xs",
                    loading: model.savingBudget,
                    attrs: { "data-testid": "scope-tracker-save-budget-btn" },
                    onClick: ProjectScopeTrackerModalMessage.SubmittedBudget(),
                    children: "Save budget"
                  })
                )
              : null
          ),

        // Interactive Work Graph & Scope Triage Panel
        ProjectWorkGraphPanel(h, {
          key: `project-work-graph-${props.projectId}`,
          props: {
            items: [...workGraph.items],
            capacity: workGraph.capacity,
            busyWorkItemId: model.busyWorkItemId,
            creatingItem: model.creatingItem
          },
          onEmit: {
            RequestedUpsertWorkItem: (args) =>
              ProjectScopeTrackerModalMessage.RequestedUpsertWorkItem(args)
          }
        })
      )
    })
  }
})
