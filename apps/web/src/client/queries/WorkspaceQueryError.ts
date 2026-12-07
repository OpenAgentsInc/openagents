import { Effect, Schema } from "effect"
import { fetchSchemaJson, HttpJsonError } from "../services/fetchSchemaJson.ts"

export const WorkspaceQueryError = Schema.TaggedStruct("WorkspaceQueryError", {
  message: Schema.String,
  status: Schema.optional(Schema.Number),
  code: Schema.optional(Schema.String)
})
export type WorkspaceQueryError = typeof WorkspaceQueryError.Type

export const queryError = (
  message: string,
  status?: number | undefined,
  code?: string | undefined
): WorkspaceQueryError => ({
  _tag: "WorkspaceQueryError",
  message,
  ...(status !== undefined ? { status } : {}),
  ...(code !== undefined && code.length > 0 ? { code } : {})
})

export const fetchJson = <A>(
  url: string,
  schema: Schema.Decoder<A, never>
): Effect.Effect<A, WorkspaceQueryError> =>
  Effect.tryPromise({
    try: () => fetchSchemaJson(url, schema),
    catch: (err) =>
      err instanceof HttpJsonError
        ? queryError(err.message, err.status, err.code)
        : queryError(err instanceof Error ? err.message : String(err))
  })
