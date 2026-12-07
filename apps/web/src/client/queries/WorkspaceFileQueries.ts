import { Query } from "effect/ui"
import { Effect, Schema } from "effect"
import {
  WorkspaceDiffResponse,
  WorkspaceDiffSourceSchema,
  WorkspaceFileResponse,
  WorkspaceTreeResponse,
  type WorkspaceDiffSource
} from "@openagentsinc/shared/workspace.ts"
import { fetchJson, WorkspaceQueryError } from "./WorkspaceQueryError.ts"

export const fetchWorkspaceTreeRest = ({
  sessionId,
  dir
}: {
  readonly sessionId: string
  readonly dir: string
}): Effect.Effect<WorkspaceTreeResponse, WorkspaceQueryError> => {
  const trimmedSession = sessionId.trim()
  const suffix =
    trimmedSession.length > 0 ? `&sessionId=${encodeURIComponent(trimmedSession)}` : ""
  return fetchJson(
    `/api/workspace/tree?dir=${encodeURIComponent(dir)}${suffix}`,
    WorkspaceTreeResponse
  )
}

export class WorkspaceTreeQuery extends Query.Service<WorkspaceTreeQuery>()(
  "openagents/WorkspaceTreeQuery",
  {
    args: { sessionId: Schema.String, dir: Schema.String, refresh: Schema.Number },
    success: WorkspaceTreeResponse,
    error: WorkspaceQueryError,
    staleTime: "5 seconds"
  }
) {
  static readonly layerBrowser = this.toLayer(({ sessionId, dir }) =>
    fetchWorkspaceTreeRest({ sessionId, dir })
  )
  static readonly layerSsr = this.toLayer(({ dir }) =>
    Effect.succeed({ cwd: "", dir, entries: [] })
  )
}

export const fetchWorkspaceFileRest = ({
  sessionId,
  path
}: {
  readonly sessionId: string
  readonly path: string
}): Effect.Effect<WorkspaceFileResponse, WorkspaceQueryError> => {
  const trimmedSession = sessionId.trim()
  const suffix =
    trimmedSession.length > 0 ? `&sessionId=${encodeURIComponent(trimmedSession)}` : ""
  return fetchJson(
    `/api/workspace/file?path=${encodeURIComponent(path)}${suffix}`,
    WorkspaceFileResponse
  )
}

export class WorkspaceFileQuery extends Query.Service<WorkspaceFileQuery>()(
  "openagents/WorkspaceFileQuery",
  {
    args: { sessionId: Schema.String, path: Schema.String, refresh: Schema.Number },
    success: WorkspaceFileResponse,
    error: WorkspaceQueryError,
    staleTime: "5 seconds"
  }
) {
  static readonly layerBrowser = this.toLayer(({ sessionId, path }) =>
    fetchWorkspaceFileRest({ sessionId, path })
  )
  static readonly layerSsr = this.toLayer(({ path }) =>
    Effect.succeed({ path, content: "", truncated: false, bytes: 0, language: "text" })
  )
}

export const fetchWorkspaceDiffRest = ({
  sessionId,
  source,
  baseRef,
  commitSha,
  fromRef,
  toRef,
  turnId,
  ignoreWhitespace,
  repoDir
}: {
  readonly sessionId: string
  readonly source?: WorkspaceDiffSource | undefined
  readonly baseRef?: string | undefined
  readonly commitSha?: string | undefined
  readonly fromRef?: string | undefined
  readonly toRef?: string | undefined
  readonly turnId?: string | undefined
  readonly ignoreWhitespace?: boolean | undefined
  readonly repoDir?: string | undefined
}): Effect.Effect<WorkspaceDiffResponse, WorkspaceQueryError> => {
  const params = new URLSearchParams()
  const trimmedSession = sessionId.trim()
  if (trimmedSession.length > 0) params.set("sessionId", trimmedSession)
  if (source && source !== "uncommitted") params.set("source", source)
  if (baseRef && baseRef.trim().length > 0) params.set("baseRef", baseRef.trim())
  if (commitSha && commitSha.trim().length > 0) params.set("commitSha", commitSha.trim())
  if (fromRef && fromRef.trim().length > 0) params.set("fromRef", fromRef.trim())
  if (toRef && toRef.trim().length > 0) params.set("toRef", toRef.trim())
  if (turnId && turnId.trim().length > 0) params.set("turnId", turnId.trim())
  if (ignoreWhitespace) params.set("ignoreWhitespace", "1")
  if (repoDir && repoDir.trim().length > 0) params.set("repoDir", repoDir.trim())
  const q = params.toString()
  return fetchJson(`/api/workspace/diff${q.length > 0 ? `?${q}` : ""}`, WorkspaceDiffResponse)
}

export class WorkspaceDiffQuery extends Query.Service<WorkspaceDiffQuery>()(
  "openagents/WorkspaceDiffQuery",
  {
    args: {
      sessionId: Schema.String,
      refresh: Schema.Number,
      source: Schema.optional(WorkspaceDiffSourceSchema),
      baseRef: Schema.optional(Schema.String),
      commitSha: Schema.optional(Schema.String),
      fromRef: Schema.optional(Schema.String),
      toRef: Schema.optional(Schema.String),
      turnId: Schema.optional(Schema.String),
      ignoreWhitespace: Schema.optional(Schema.Boolean),
      repoDir: Schema.optional(Schema.String)
    },
    success: WorkspaceDiffResponse,
    error: WorkspaceQueryError,
    staleTime: "5 seconds"
  }
) {
  static readonly layerBrowser = this.toLayer((args) => fetchWorkspaceDiffRest(args))
  static readonly layerSsr = this.toLayer(() =>
    Effect.succeed({
      cwd: "",
      isGitRepo: false,
      branch: "",
      clean: true,
      files: [],
      rawDiff: ""
    })
  )
}
