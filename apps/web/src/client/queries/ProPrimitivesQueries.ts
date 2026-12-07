// Firm reason: 1 (Effect v4 client Query & Command services for Wave 4 Project Work Graph & Capacity Dial).
import { Command, Query, UiSchema } from "effect/ui"
import { Effect, Layer, Schema } from "effect"
import {
  computeProjectCapacitySummary,
  ProjectWorkGraphResponseSchema,
  WorkItemDispositionSchema,
  WorkItemRecordSchema,
  type ProjectWorkGraphResponse
} from "@openagentsinc/shared/pro-work-and-surfaces.ts"
import {
  decodeResponseJson,
  fetchSchemaJson,
  parseHttpErrorMessage
} from "../services/fetchSchemaJson.ts"

export const ProjectWorkGraphTag = Query.Tag("openagents/ProjectWorkGraph")

export const ProPrimitivesQueryError = Schema.TaggedStruct("ProPrimitivesQueryError", {
  message: Schema.String
})
export type ProPrimitivesQueryError = typeof ProPrimitivesQueryError.Type

export const WorkGraphMutationAck = UiSchema.TaggedEnum({
  Ok: { message: Schema.String },
  Failed: { message: Schema.String }
})
export type WorkGraphMutationAck = typeof WorkGraphMutationAck.Type

export const emptyProjectWorkGraphResponse = (projectId: string): ProjectWorkGraphResponse => ({
  projectId,
  items: [],
  capacity: computeProjectCapacitySummary([])
})

const toQueryError = (err: unknown): ProPrimitivesQueryError => ({
  _tag: "ProPrimitivesQueryError",
  message: err instanceof Error ? err.message : String(err)
})

export class ProjectWorkGraphQuery extends Query.Service<ProjectWorkGraphQuery>()(
  "openagents/ProjectWorkGraphQuery",
  {
    args: {
      projectId: Schema.String,
      refresh: Schema.Number
    },
    success: ProjectWorkGraphResponseSchema,
    error: ProPrimitivesQueryError,
    tags: [ProjectWorkGraphTag],
    staleTime: "0 millis"
  }
) {
  static readonly layerBrowser = this.toLayer(({ projectId }) =>
    Effect.tryPromise({
      try: () =>
        fetchSchemaJson(
          `/api/projects/${encodeURIComponent(projectId)}/work`,
          ProjectWorkGraphResponseSchema,
          {
            method: "GET",
            credentials: "same-origin",
            cache: "no-store",
            errorFallback: "Failed to load project work graph"
          }
        ),
      catch: toQueryError
    })
  )

  static readonly layerSsr = this.toLayer(({ projectId }) =>
    Effect.succeed(emptyProjectWorkGraphResponse(projectId))
  )
}

const UpsertWorkWireSchema = Schema.Struct({
  item: WorkItemRecordSchema,
  graph: ProjectWorkGraphResponseSchema
})

export class UpsertProjectWorkItemCommand extends Command.Service<UpsertProjectWorkItemCommand>()(
  "openagents/UpsertProjectWorkItem",
  {
    args: {
      projectId: Schema.String,
      workItemId: Schema.optional(Schema.String),
      expectedRevision: Schema.optional(Schema.Number),
      title: Schema.String,
      disposition: Schema.optional(WorkItemDispositionSchema),
      timeboxEstimateDays: Schema.optional(Schema.Number)
    },
    success: WorkGraphMutationAck,
    mode: "queue",
    invalidates: () => [ProjectWorkGraphTag]
  }
) {
  static readonly layerBrowser = this.toLayer((args) =>
    Effect.promise(async (): Promise<WorkGraphMutationAck> => {
      try {
        const res = await fetch(
          `/api/projects/${encodeURIComponent(args.projectId)}/work`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              accept: "application/json"
            },
            credentials: "same-origin",
            body: JSON.stringify({
              ...(args.workItemId ? { workItemId: args.workItemId } : {}),
              ...(args.expectedRevision !== undefined
                ? { expectedRevision: args.expectedRevision }
                : {}),
              title: args.title,
              ...(args.disposition ? { disposition: args.disposition } : {}),
              ...(args.timeboxEstimateDays !== undefined
                ? { timeboxEstimateDays: args.timeboxEstimateDays }
                : {})
            })
          }
        )
        if (!res.ok) {
          return WorkGraphMutationAck.Failed({
            message: await parseHttpErrorMessage(res, "Failed to save work item")
          })
        }
        const decoded = await decodeResponseJson(res, UpsertWorkWireSchema)
        return WorkGraphMutationAck.Ok({
          message: `Updated "${decoded.item.title}" (r${decoded.item.revision}).`
        })
      } catch (err) {
        return WorkGraphMutationAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
      }
    })
  )

  static readonly layerNoop = this.toLayer(() =>
    Effect.succeed(WorkGraphMutationAck.Ok({ message: "Work item saved." }))
  )
}

export const ProPrimitivesQueriesBrowser = Layer.mergeAll(
  ProjectWorkGraphQuery.layerBrowser
)

export const ProPrimitivesQueriesSsr = Layer.mergeAll(
  ProjectWorkGraphQuery.layerSsr
)

export const ProPrimitivesCommandsBrowser = Layer.mergeAll(
  UpsertProjectWorkItemCommand.layerBrowser
)

export const ProPrimitivesCommandsNoop = Layer.mergeAll(
  UpsertProjectWorkItemCommand.layerNoop
)
