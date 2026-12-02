import { Context, Effect, Layer } from "effect"
import {
  captureGitCheckpointAtRoot,
  generateGitTextAtRoot,
  getWorkspaceDiffAtRoot,
  getWorkspaceGitStatusAtRoot,
  listGitCheckpointsAtRoot,
  listWorkspaceTreeAtRoot,
  readWorkspaceFileAtRoot,
  restoreGitCheckpointAtRoot,
  runWorkspaceGitActionAtRoot,
  SandboxWorkspaceError,
  writeWorkspaceFileAtRoot
} from "../sandbox/workspace.ts"
import type {
  WorkspaceCheckpointCaptureResultCore,
  WorkspaceCheckpointRestoreResultCore,
  WorkspaceDiffQueryOptionsCore,
  WorkspaceDiffResponse,
  WorkspaceErrorCode,
  WorkspaceFileResponse,
  WorkspaceGenerateGitTextResult,
  WorkspaceGitActionRequest,
  WorkspaceGitActionResult,
  WorkspaceGitHookLine,
  WorkspaceGitStatus,
  WorkspaceTreeResponse,
  WorkspaceTurnCheckpointSummary,
  WorkspaceWriteFileResponse
} from "@openagentsinc/shared/workspace.ts"

export { parseGitUnifiedDiff } from "@openagentsinc/shared/workspace-core.ts"

const defaultWorkspaceErrorCodeForStatus = (status: number): WorkspaceErrorCode => {
  switch (status) {
    case 400:
      return "invalid_path"
    case 403:
      return "path_forbidden"
    case 404:
      return "not_found"
    case 409:
      return "conflict"
    case 413:
      return "file_too_large"
    case 415:
      return "binary_file"
    case 503:
      return "workspace_unattached"
    case 504:
      return "desktop_host_timeout"
    default:
      return "upstream_error"
  }
}

export class WorkspaceError {
  readonly _tag = "WorkspaceError"
  readonly status: number
  readonly code: WorkspaceErrorCode
  readonly message: string
  constructor(message: string, status = 400, code?: WorkspaceErrorCode | undefined) {
    this.message = message
    this.status = status
    this.code = code ?? defaultWorkspaceErrorCodeForStatus(status)
  }
}

const mapSandboxError = (err: unknown, fallbackMessage: string): WorkspaceError => {
  if (err instanceof WorkspaceError) return err
  if (err instanceof SandboxWorkspaceError) {
    return new WorkspaceError(err.message, err.status, err.code)
  }
  return new WorkspaceError(`${fallbackMessage}: ${String(err)}`, 500, "upstream_error")
}

const UNATTACHED_ERROR_MESSAGE =
  "No workspace sandbox attached. Configure OA_SANDBOX_BRIDGE_URL or connect a Desktop Host."

export class WorkspaceService extends Context.Service<WorkspaceService, {
  readonly root: string
  readonly listTree: (dir?: string | undefined) => Effect.Effect<WorkspaceTreeResponse, WorkspaceError>
  readonly readFile: (relPath: string) => Effect.Effect<WorkspaceFileResponse, WorkspaceError>
  readonly writeFile: (
    relPath: string,
    content: string
  ) => Effect.Effect<WorkspaceWriteFileResponse, WorkspaceError>
  readonly getDiff: (
    opts?: (WorkspaceDiffQueryOptionsCore & { readonly threadId?: string | undefined }) | undefined
  ) => Effect.Effect<WorkspaceDiffResponse, WorkspaceError>
  readonly getGitStatus: (
    opts?: { readonly repoDir?: string | undefined } | undefined
  ) => Effect.Effect<WorkspaceGitStatus, WorkspaceError>
  readonly runGitAction: (
    req: WorkspaceGitActionRequest,
    opts?: {
      readonly threadId?: string | undefined
      readonly onOutputLine?: ((line: WorkspaceGitHookLine) => void) | undefined
    } | undefined
  ) => Effect.Effect<WorkspaceGitActionResult, WorkspaceError>
  readonly generateGitText: (
    opts?: { readonly repoDir?: string | undefined; readonly baseRef?: string | undefined } | undefined
  ) => Effect.Effect<WorkspaceGenerateGitTextResult, WorkspaceError>
  readonly captureCheckpoint: (opts: {
    readonly threadId: string
    readonly turnId: string
    readonly isBaseline?: boolean | undefined
  }) => Effect.Effect<WorkspaceCheckpointCaptureResultCore, WorkspaceError>
  readonly listCheckpoints: (
    threadId: string
  ) => Effect.Effect<ReadonlyArray<WorkspaceTurnCheckpointSummary>, WorkspaceError>
  readonly restoreCheckpoint: (opts: {
    readonly threadId: string
    readonly turnId: string
    readonly ref: string
    readonly pruneRefs?: ReadonlyArray<string> | undefined
    readonly requireIsolatedWorktree?: boolean | undefined
  }) => Effect.Effect<WorkspaceCheckpointRestoreResultCore, WorkspaceError>
}>()("openagents/WorkspaceService") {
  static readonly make = (root: string) =>
    WorkspaceService.of({
      root,
      listTree: (dir = "") =>
        Effect.tryPromise({
          try: () => listWorkspaceTreeAtRoot(root, dir, { source: "local" }),
          catch: (err) => mapSandboxError(err, "Failed to list workspace directory")
        }),

      readFile: (relPath) =>
        Effect.tryPromise({
          try: () => readWorkspaceFileAtRoot(root, relPath, { source: "local" }),
          catch: (err) => mapSandboxError(err, "Failed to read file")
        }),

      writeFile: (relPath, content) =>
        Effect.tryPromise({
          try: () => writeWorkspaceFileAtRoot(root, relPath, content, { source: "local" }),
          catch: (err) => mapSandboxError(err, "Failed to write file")
        }),

      getDiff: (opts) =>
        Effect.tryPromise({
          try: () =>
            getWorkspaceDiffAtRoot(root, {
              workspaceSource: "local",
              ...(opts ?? {})
            }),
          catch: (err) => mapSandboxError(err, "Failed to read git diff")
        }),

      getGitStatus: (opts) =>
        Effect.tryPromise({
          try: () =>
            getWorkspaceGitStatusAtRoot(root, {
              source: "local",
              ...(opts?.repoDir ? { repoDir: opts.repoDir } : {})
            }),
          catch: (err) => mapSandboxError(err, "Failed to inspect git status")
        }),

      runGitAction: (req, opts) =>
        Effect.tryPromise({
          try: () =>
            runWorkspaceGitActionAtRoot(root, req, {
              source: "local",
              ...(opts?.threadId ? { threadId: opts.threadId } : {}),
              ...(opts?.onOutputLine ? { onOutputLine: opts.onOutputLine } : {})
            }),
          catch: (err) => mapSandboxError(err, "Failed to run git action")
        }),

      generateGitText: (opts) =>
        Effect.tryPromise({
          try: () => generateGitTextAtRoot(root, opts),
          catch: (err) => mapSandboxError(err, "Failed to generate git commit/PR text")
        }),

      captureCheckpoint: (opts) =>
        Effect.tryPromise({
          try: () =>
            captureGitCheckpointAtRoot(root, {
              threadId: opts.threadId,
              turnId: opts.turnId,
              ...(opts.isBaseline !== undefined ? { isBaseline: opts.isBaseline } : {}),
              source: "local"
            }),
          catch: (err) => mapSandboxError(err, "Failed to capture checkpoint")
        }),

      listCheckpoints: (threadId) =>
        Effect.tryPromise({
          try: () => listGitCheckpointsAtRoot(root, { threadId }),
          catch: (err) => mapSandboxError(err, "Failed to list checkpoints")
        }),

      restoreCheckpoint: (opts) =>
        Effect.tryPromise({
          try: () =>
            restoreGitCheckpointAtRoot(root, {
              threadId: opts.threadId,
              turnId: opts.turnId,
              ref: opts.ref,
              ...(opts.pruneRefs !== undefined ? { pruneRefs: opts.pruneRefs } : {}),
              ...(opts.requireIsolatedWorktree !== undefined
                ? { requireIsolatedWorktree: opts.requireIsolatedWorktree }
                : {}),
              source: "local"
            }),
          catch: (err) => mapSandboxError(err, "Failed to restore checkpoint")
        })
    })

  static readonly makeUnattached = () =>
    WorkspaceService.of({
      root: "",
      listTree: () =>
        Effect.fail(new WorkspaceError(UNATTACHED_ERROR_MESSAGE, 503, "workspace_unattached")),
      readFile: () =>
        Effect.fail(new WorkspaceError(UNATTACHED_ERROR_MESSAGE, 503, "workspace_unattached")),
      writeFile: () =>
        Effect.fail(new WorkspaceError(UNATTACHED_ERROR_MESSAGE, 503, "workspace_unattached")),
      getDiff: () =>
        Effect.fail(new WorkspaceError(UNATTACHED_ERROR_MESSAGE, 503, "workspace_unattached")),
      getGitStatus: () =>
        Effect.fail(new WorkspaceError(UNATTACHED_ERROR_MESSAGE, 503, "workspace_unattached")),
      runGitAction: () =>
        Effect.fail(new WorkspaceError(UNATTACHED_ERROR_MESSAGE, 503, "workspace_unattached")),
      generateGitText: () =>
        Effect.fail(new WorkspaceError(UNATTACHED_ERROR_MESSAGE, 503, "workspace_unattached")),
      captureCheckpoint: () =>
        Effect.fail(new WorkspaceError(UNATTACHED_ERROR_MESSAGE, 503, "workspace_unattached")),
      listCheckpoints: () =>
        Effect.fail(new WorkspaceError(UNATTACHED_ERROR_MESSAGE, 503, "workspace_unattached")),
      restoreCheckpoint: () =>
        Effect.fail(new WorkspaceError(UNATTACHED_ERROR_MESSAGE, 503, "workspace_unattached"))
    })

  static readonly layerFromEnv = Layer.sync(WorkspaceService, () => {
    const explicitCwd = (process.env["OA_SPIKE_CWD"] ?? "").trim()
    if (explicitCwd.length > 0) {
      return WorkspaceService.make(explicitCwd)
    }
    // Never expose Vercel Lambda runtime internals (/var/task) when no workspace sandbox is attached
    if (process.env["VERCEL"] === "1") {
      return WorkspaceService.makeUnattached()
    }
    return WorkspaceService.make(process.cwd())
  })

  static readonly layerAt = (root: string) =>
    Layer.succeed(WorkspaceService, WorkspaceService.make(root))
}
