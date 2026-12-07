// Firm reason: 1 (Focused @effect/ui host component wiring MCP Apps live surface canvas, artv_ revision history, and surface_bridge commands).
import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { LibraryRevisionRecordSchema } from "@openagentsinc/shared/pro-work-and-surfaces.ts"
import { ProjectLibraryItem } from "@openagentsinc/shared/teams-projects.ts"
import {
  isMcpAppSurfaceLibraryItem,
  ProjectSurfaceCanvasPanel
} from "@openagentsinc/ui/workbench"
import {
  ExecuteProjectSurfaceBridgeCommand,
  ProjectSurfaceRevisionsQuery,
  PublishProjectSurfaceCommand,
  SurfaceMutationAck
} from "../queries/ProPrimitivesQueries.ts"

export const ProjectSurfaceCanvasHostProps = Schema.Struct({
  projectId: Schema.String,
  libraryItems: Schema.Array(ProjectLibraryItem),
  refresh: Schema.Number
})
export type ProjectSurfaceCanvasHostProps = typeof ProjectSurfaceCanvasHostProps.Type

export const ProjectSurfaceCanvasHostModel = Schema.Struct({
  localRefreshNonce: Schema.Number,
  selectedItemId: Schema.NullOr(Schema.String),
  selectedRevisionNumber: Schema.NullOr(Schema.Number),
  latestRevisionOverride: Schema.NullOr(LibraryRevisionRecordSchema),
  busy: Schema.Boolean
})
export type ProjectSurfaceCanvasHostModel = typeof ProjectSurfaceCanvasHostModel.Type

export const ProjectSurfaceCanvasHostMessage = UiSchema.TaggedEnum({
  PickedSurface: { itemId: Schema.String },
  PickedRevision: { revisionNumber: Schema.NullOr(Schema.Number) },
  RequestedPublishSurface: { title: Schema.String, prompt: Schema.String },
  RequestedSurfaceBridge: { itemId: Schema.String, payloadJson: Schema.String },
  SettledSurfaceMutation: { result: SurfaceMutationAck }
})
export type ProjectSurfaceCanvasHostMessage = typeof ProjectSurfaceCanvasHostMessage.Type

export const ProjectSurfaceCanvasHostEvents = UiSchema.TaggedEnum({
  ChangedSurface: { notice: Schema.String },
  SurfaceError: { message: Schema.String }
})
export type ProjectSurfaceCanvasHostEvents = typeof ProjectSurfaceCanvasHostEvents.Type

const resolveActiveSurfaceItemId = (
  items: ReadonlyArray<ProjectLibraryItem>,
  selectedItemId: string | null
): string => {
  const surfaces = items.filter(isMcpAppSurfaceLibraryItem)
  if (selectedItemId && surfaces.some((s) => s.id === selectedItemId)) {
    return selectedItemId
  }
  return surfaces[0]?.id ?? ""
}

export const ProjectSurfaceCanvasHost = Html.component({
  name: "ProjectSurfaceCanvasHost",
  props: ProjectSurfaceCanvasHostProps,
  model: ProjectSurfaceCanvasHostModel,
  message: ProjectSurfaceCanvasHostMessage,
  events: ProjectSurfaceCanvasHostEvents,
  restore: false,
  queries: {
    revisions: {
      query: ProjectSurfaceRevisionsQuery,
      args: ({ props, model }) => ({
        projectId: props.projectId,
        itemId: resolveActiveSurfaceItemId(props.libraryItems, model.selectedItemId),
        refresh: props.refresh + model.localRefreshNonce
      })
    }
  }
}).make({
  init: () => ({
    localRefreshNonce: 0,
    selectedItemId: null,
    selectedRevisionNumber: null,
    latestRevisionOverride: null,
    busy: false
  }),

  update: {
    PickedSurface: ($, { itemId }) =>
      $.evolve({
        selectedItemId: itemId,
        selectedRevisionNumber: null,
        latestRevisionOverride: null
      }),

    PickedRevision: ($, { revisionNumber }) =>
      $.evolve({ selectedRevisionNumber: revisionNumber }),

    RequestedPublishSurface: ($, { title, prompt }) =>
      $.evolve({ busy: true }).run(
        Command.map(
          PublishProjectSurfaceCommand.make({
            projectId: $.props.projectId,
            title,
            prompt
          }),
          (result) => ProjectSurfaceCanvasHostMessage.SettledSurfaceMutation({ result })
        )
      ),

    RequestedSurfaceBridge: ($, { itemId, payloadJson }) =>
      $.evolve({ busy: true, selectedRevisionNumber: null }).run(
        Command.map(
          ExecuteProjectSurfaceBridgeCommand.make({
            projectId: $.props.projectId,
            itemId,
            payloadJson
          }),
          (result) => ProjectSurfaceCanvasHostMessage.SettledSurfaceMutation({ result })
        )
      ),

    SettledSurfaceMutation: ($, { result }) =>
      result._tag === "Failed"
        ? $.evolve({ busy: false }).emit(
            ProjectSurfaceCanvasHostEvents.SurfaceError({ message: result.message })
          )
        : $.evolve({
            busy: false,
            localRefreshNonce: $.model.localRefreshNonce + 1,
            selectedItemId: result.createdItemId ?? $.model.selectedItemId,
            selectedRevisionNumber: null,
            latestRevisionOverride: result.revision ?? $.model.latestRevisionOverride
          }).emit(ProjectSurfaceCanvasHostEvents.ChangedSurface({ notice: result.message }))
  },

  view: (h, model) => {
    const surfaces = h.props.libraryItems.filter(isMcpAppSurfaceLibraryItem)
    const activeItemId = resolveActiveSurfaceItemId(h.props.libraryItems, model.selectedItemId)
    const revRes = h.queries.revisions
    const queriedRevisions = AsyncResult.isSuccess(revRes) ? revRes.value.revisions : []

    const override =
      model.latestRevisionOverride && model.latestRevisionOverride.itemId === activeItemId
        ? model.latestRevisionOverride
        : null

    const mergedRevisions =
      override && !queriedRevisions.some((r) => r.revisionId === override.revisionId)
        ? [override, ...queriedRevisions]
        : queriedRevisions

    return ProjectSurfaceCanvasPanel(h, {
      key: `project-surface-canvas-panel-${h.props.projectId}`,
      props: {
        surfaces,
        revisions: mergedRevisions,
        selectedItemId: activeItemId || null,
        selectedRevisionNumber: model.selectedRevisionNumber,
        latestHtmlOverride: override?.content ?? null,
        busy: model.busy
      },
      onEmit: {
        PickedSurface: (ev) => ProjectSurfaceCanvasHostMessage.PickedSurface(ev),
        PickedRevision: (ev) => ProjectSurfaceCanvasHostMessage.PickedRevision(ev),
        RequestedPublishSurface: (ev) =>
          ProjectSurfaceCanvasHostMessage.RequestedPublishSurface(ev),
        RequestedSurfaceBridge: (ev) =>
          ProjectSurfaceCanvasHostMessage.RequestedSurfaceBridge(ev)
      }
    })
  }
})
