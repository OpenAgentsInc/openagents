// Firm reason: 1 (Focused @effect/ui host component isolating ProjectWorkGraphQuery and commands from ProjectWorkspacePage.ts).
import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { WorkItemDispositionSchema } from "@openagentsinc/shared/pro-work-and-surfaces.ts"
import { ProjectWorkGraphPanel } from "@openagentsinc/ui/workbench"
import {
  emptyProjectWorkGraphResponse,
  ProjectWorkGraphQuery,
  UpsertProjectWorkItemCommand,
  WorkGraphMutationAck
} from "../queries/ProPrimitivesQueries.ts"

export const ProjectWorkGraphHostProps = Schema.Struct({
  projectId: Schema.String,
  refresh: Schema.Number
})
export type ProjectWorkGraphHostProps = typeof ProjectWorkGraphHostProps.Type

export const ProjectWorkGraphHostModel = Schema.Struct({
  localRefreshNonce: Schema.Number,
  busyWorkItemId: Schema.NullOr(Schema.String),
  creatingItem: Schema.Boolean
})
export type ProjectWorkGraphHostModel = typeof ProjectWorkGraphHostModel.Type

export const ProjectWorkGraphHostMessage = UiSchema.TaggedEnum({
  RequestedUpsertWorkItem: {
    workItemId: Schema.optional(Schema.String),
    expectedRevision: Schema.optional(Schema.Number),
    title: Schema.String,
    disposition: Schema.optional(WorkItemDispositionSchema),
    timeboxEstimateDays: Schema.optional(Schema.Number)
  },
  SettledMutation: { result: WorkGraphMutationAck }
})
export type ProjectWorkGraphHostMessage = typeof ProjectWorkGraphHostMessage.Type

export const ProjectWorkGraphHostEvents = UiSchema.TaggedEnum({
  ChangedWorkGraph: { notice: Schema.String },
  WorkGraphError: { message: Schema.String }
})
export type ProjectWorkGraphHostEvents = typeof ProjectWorkGraphHostEvents.Type

export const ProjectWorkGraphHost = Html.component({
  name: "ProjectWorkGraphHost",
  props: ProjectWorkGraphHostProps,
  model: ProjectWorkGraphHostModel,
  message: ProjectWorkGraphHostMessage,
  events: ProjectWorkGraphHostEvents,
  restore: false,
  queries: {
    workGraph: {
      query: ProjectWorkGraphQuery,
      args: ({ props, model }) => ({
        projectId: props.projectId,
        refresh: props.refresh + model.localRefreshNonce
      })
    }
  }
}).make({
  init: () => ({
    localRefreshNonce: 0,
    busyWorkItemId: null,
    creatingItem: false
  }),

  update: {
    RequestedUpsertWorkItem: ($, ev) =>
      $.evolve({
        busyWorkItemId: ev.workItemId ?? null,
        creatingItem: !ev.workItemId
      }).run(
        Command.map(
          UpsertProjectWorkItemCommand.make({
            projectId: $.props.projectId,
            ...(ev.workItemId ? { workItemId: ev.workItemId } : {}),
            ...(ev.expectedRevision !== undefined
              ? { expectedRevision: ev.expectedRevision }
              : {}),
            title: ev.title,
            ...(ev.disposition ? { disposition: ev.disposition } : {}),
            ...(ev.timeboxEstimateDays !== undefined
              ? { timeboxEstimateDays: ev.timeboxEstimateDays }
              : {})
          }),
          (result) => ProjectWorkGraphHostMessage.SettledMutation({ result })
        )
      ),

    SettledMutation: ($, { result }) =>
      result._tag === "Failed"
        ? $.evolve({
            busyWorkItemId: null,
            creatingItem: false
          }).emit(ProjectWorkGraphHostEvents.WorkGraphError({ message: result.message }))
        : $.evolve({
            busyWorkItemId: null,
            creatingItem: false,
            localRefreshNonce: $.model.localRefreshNonce + 1
          }).emit(ProjectWorkGraphHostEvents.ChangedWorkGraph({ notice: result.message }))
  },

  view: (h, model) => {
    const res = h.queries.workGraph
    const snap = AsyncResult.isSuccess(res)
      ? res.value
      : emptyProjectWorkGraphResponse(h.props.projectId)

    return ProjectWorkGraphPanel(h, {
      key: `project-work-graph-panel-${h.props.projectId}`,
      props: {
        items: snap.items,
        capacity: snap.capacity,
        busyWorkItemId: model.busyWorkItemId,
        creatingItem: model.creatingItem
      },
      onEmit: {
        RequestedUpsertWorkItem: (ev) =>
          ProjectWorkGraphHostMessage.RequestedUpsertWorkItem(ev)
      }
    })
  }
})
