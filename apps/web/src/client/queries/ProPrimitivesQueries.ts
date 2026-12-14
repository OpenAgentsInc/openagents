// Firm reason: 1 (Effect v4 client Query & Command services for Wave 4 Project Work Graph, Capacity Dial, and MCP Apps Surface Canvas).
import { Command, Query, UiSchema } from "effect/ui"
import { Effect, Layer, Schema } from "effect"
import {
  computeProjectCapacitySummary,
  LibraryBridgeActionRequestSchema,
  LibraryBridgeActionResponseSchema,
  LibraryRevisionRecordSchema,
  ProjectWorkGraphResponseSchema,
  WorkItemDispositionSchema,
  WorkItemRecordSchema,
  type ProjectWorkGraphResponse
} from "@openagentsinc/shared/pro-work-and-surfaces.ts"
import { defaultApiHttpBoundary } from "@openagentsinc/shared/effect-http-client.ts"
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

export const ProjectLibraryRevisionsResponseSchema = Schema.Struct({
  itemId: Schema.String,
  revisions: Schema.Array(LibraryRevisionRecordSchema)
})
export type ProjectLibraryRevisionsResponse = typeof ProjectLibraryRevisionsResponseSchema.Type

export const SurfaceMutationAck = UiSchema.TaggedEnum({
  Ok: {
    message: Schema.String,
    revision: Schema.NullOr(LibraryRevisionRecordSchema),
    createdItemId: Schema.NullOr(Schema.String)
  },
  Failed: { message: Schema.String }
})
export type SurfaceMutationAck = typeof SurfaceMutationAck.Type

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

export class ProjectSurfaceRevisionsQuery extends Query.Service<ProjectSurfaceRevisionsQuery>()(
  "openagents/ProjectSurfaceRevisionsQuery",
  {
    args: {
      projectId: Schema.String,
      itemId: Schema.String,
      refresh: Schema.Number
    },
    success: ProjectLibraryRevisionsResponseSchema,
    error: ProPrimitivesQueryError,
    tags: [ProjectWorkGraphTag],
    staleTime: "0 millis"
  }
) {
  static readonly layerBrowser = this.toLayer(({ projectId, itemId }) =>
    itemId.trim().length === 0
      ? Effect.succeed({ itemId: "", revisions: [] })
      : Effect.tryPromise({
          try: () =>
            fetchSchemaJson(
              `/api/projects/${encodeURIComponent(projectId)}/library/${encodeURIComponent(itemId)}/revisions`,
              ProjectLibraryRevisionsResponseSchema,
              {
                method: "GET",
                credentials: "same-origin",
                cache: "no-store",
                errorFallback: "Failed to load surface revisions"
              }
            ),
          catch: toQueryError
        })
  )

  static readonly layerSsr = this.toLayer(({ itemId }) =>
    Effect.succeed({ itemId, revisions: [] })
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
        const res = await defaultApiHttpBoundary.fetch(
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

export class ExecuteProjectSurfaceBridgeCommand extends Command.Service<ExecuteProjectSurfaceBridgeCommand>()(
  "openagents/ExecuteProjectSurfaceBridge",
  {
    args: {
      projectId: Schema.String,
      itemId: Schema.String,
      payloadJson: Schema.String
    },
    success: SurfaceMutationAck,
    mode: "queue",
    invalidates: () => [ProjectWorkGraphTag]
  }
) {
  static readonly layerBrowser = this.toLayer((args) =>
    Effect.promise(async (): Promise<SurfaceMutationAck> => {
      try {
        const parsedRaw = JSON.parse(args.payloadJson) as unknown
        const decodedReq = Schema.decodeUnknownSync(LibraryBridgeActionRequestSchema)(parsedRaw)
        const res = await defaultApiHttpBoundary.fetch(
          `/api/projects/${encodeURIComponent(args.projectId)}/library/${encodeURIComponent(args.itemId)}/bridge`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              accept: "application/json"
            },
            credentials: "same-origin",
            body: JSON.stringify(decodedReq)
          }
        )
        if (!res.ok) {
          return SurfaceMutationAck.Failed({
            message: await parseHttpErrorMessage(res, "Surface bridge action failed")
          })
        }
        const out = await decodeResponseJson(res, LibraryBridgeActionResponseSchema)
        return SurfaceMutationAck.Ok({
          message: `Canvas updated to r${out.revision.revision}.`,
          revision: out.revision,
          createdItemId: null
        })
      } catch (err) {
        return SurfaceMutationAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
      }
    })
  )

  static readonly layerNoop = this.toLayer(() =>
    Effect.succeed(
      SurfaceMutationAck.Ok({
        message: "Canvas updated.",
        revision: null,
        createdItemId: null
      })
    )
  )
}

export class PublishProjectSurfaceCommand extends Command.Service<PublishProjectSurfaceCommand>()(
  "openagents/PublishProjectSurface",
  {
    args: {
      projectId: Schema.String,
      title: Schema.String,
      prompt: Schema.String
    },
    success: SurfaceMutationAck,
    mode: "queue",
    invalidates: () => [ProjectWorkGraphTag]
  }
) {
  static readonly layerBrowser = this.toLayer((args) =>
    Effect.promise(async (): Promise<SurfaceMutationAck> => {
      try {
        const slashText = `/surface ${args.title.trim()} :: ${args.prompt.trim()}`
        const res = await defaultApiHttpBoundary.fetch(
          `/api/projects/${encodeURIComponent(args.projectId)}/coordinator/message`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              accept: "application/json"
            },
            credentials: "same-origin",
            body: JSON.stringify({ text: slashText })
          }
        )
        if (!res.ok) {
          return SurfaceMutationAck.Failed({
            message: await parseHttpErrorMessage(res, "Failed to publish surface")
          })
        }
        const payload = (await res.json().catch(() => null)) as {
          readonly surface?: {
            readonly item?: { readonly id?: string; readonly title?: string }
            readonly revision?: unknown
          }
        } | null
        const createdItemId =
          typeof payload?.surface?.item?.id === "string" ? payload.surface.item.id : null
        let revision: typeof LibraryRevisionRecordSchema.Type | null = null
        if (payload?.surface?.revision) {
          try {
            revision = Schema.decodeUnknownSync(LibraryRevisionRecordSchema)(
              payload.surface.revision
            )
          } catch {
            revision = null
          }
        }
        return SurfaceMutationAck.Ok({
          message: `Published surface "${args.title.trim()}".`,
          revision,
          createdItemId
        })
      } catch (err) {
        return SurfaceMutationAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
      }
    })
  )

  static readonly layerNoop = this.toLayer(() =>
    Effect.succeed(
      SurfaceMutationAck.Ok({
        message: "Surface published.",
        revision: null,
        createdItemId: null
      })
    )
  )
}

export const ProPrimitivesQueriesBrowser = Layer.mergeAll(
  ProjectWorkGraphQuery.layerBrowser,
  ProjectSurfaceRevisionsQuery.layerBrowser
)

export const ProPrimitivesQueriesSsr = Layer.mergeAll(
  ProjectWorkGraphQuery.layerSsr,
  ProjectSurfaceRevisionsQuery.layerSsr
)

export const ProPrimitivesCommandsBrowser = Layer.mergeAll(
  UpsertProjectWorkItemCommand.layerBrowser,
  ExecuteProjectSurfaceBridgeCommand.layerBrowser,
  PublishProjectSurfaceCommand.layerBrowser
)

export const ProPrimitivesCommandsNoop = Layer.mergeAll(
  UpsertProjectWorkItemCommand.layerNoop,
  ExecuteProjectSurfaceBridgeCommand.layerNoop,
  PublishProjectSurfaceCommand.layerNoop
)
