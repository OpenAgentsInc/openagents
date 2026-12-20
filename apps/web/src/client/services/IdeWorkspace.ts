/**
 * The workspace of a thread, read through the IDE bridge.
 *
 * The desktop and phone app shell has no `/api/workspace` origin. Its host
 * exposes one bridge (`invokeIde`) with git and file methods:
 * Electron answers from the folder on this machine, the web and phone bridges
 * answer from the cloud sandbox. These adapters turn the bridge's answers into
 * the shapes the thread views already read, so Changes and Files are the same
 * components in both shells.
 */
import { Effect, Layer } from "effect"
import { inferLanguage } from "@openagentsinc/shared/workspace-core.ts"
import type {
  WorkspaceDiffFile,
  WorkspaceDiffResponse,
  WorkspaceFileResponse,
  WorkspaceTreeResponse
} from "@openagentsinc/shared/workspace.ts"
import { getAppIdeBridge } from "../app/bridge.ts"
import { WorkspaceDiffQuery, WorkspaceFileQuery, WorkspaceTreeQuery } from "../queries/WorkspaceFileQueries.ts"
import { type WorkspaceQueryError } from "../queries/WorkspaceQueryError.ts"

type IdeResult = Record<string, unknown>

const failure = (message: string): WorkspaceQueryError => ({ _tag: "WorkspaceQueryError", message })

const text = (value: unknown): string => (typeof value === "string" ? value : "")
const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0)
const record = (value: unknown): IdeResult | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as IdeResult) : null
const records = (value: unknown): ReadonlyArray<IdeResult> =>
  Array.isArray(value) ? value.flatMap((item) => (record(item) !== null ? [item as IdeResult] : [])) : []

/** One bridge call. A missing bridge, a rejection or `ok: false` is a failure. */
export const invokeIdeWorkspace = async (
  method: string,
  params: Record<string, unknown> = {}
): Promise<IdeResult> => {
  const bridge = getAppIdeBridge()
  if (bridge?.invokeIde === undefined) throw new Error("No workspace on this device.")
  const result = record(await bridge.invokeIde<IdeResult>(method, params))
  if (result === null) throw new Error("No answer.")
  if (result["ok"] === false) throw new Error(text(result["error"]) || "Failed.")
  return result
}

const ideEffect = <A>(run: () => Promise<A>): Effect.Effect<A, WorkspaceQueryError> =>
  Effect.tryPromise({
    try: run,
    catch: (error) => failure(error instanceof Error ? error.message : String(error))
  })

const diffStatuses = ["modified", "added", "deleted", "renamed", "untracked"] as const
const diffStatus = (value: unknown): WorkspaceDiffFile["status"] =>
  diffStatuses.find((status) => status === value) ?? "modified"

export const fetchIdeWorkspaceTree = async (dir: string): Promise<WorkspaceTreeResponse> => {
  const result = await invokeIdeWorkspace("ideListDir", { relDir: dir })
  return {
    cwd: "",
    dir: text(result["relDir"]) || dir,
    entries: records(result["entries"]).map((entry) => ({
      name: text(entry["name"]),
      path: text(entry["relPath"]),
      kind: entry["isDir"] === true ? ("dir" as const) : ("file" as const),
      size: count(entry["size"])
    }))
  }
}

export const fetchIdeWorkspaceFile = async (path: string): Promise<WorkspaceFileResponse> => {
  const result = await invokeIdeWorkspace("ideReadFile", { relPath: path })
  if (result["binary"] === true) throw new Error("This file is not text.")
  const content = text(result["content"])
  const relPath = text(result["relPath"]) || path
  return {
    path: relPath,
    content,
    truncated: result["truncated"] === true,
    bytes: count(result["size"]) || content.length,
    language: inferLanguage(relPath)
  }
}

interface DirectDiffAllBridge {
  readonly ideGitDiffAll?: ((params: { readonly cwd: string }) => Promise<unknown>) | undefined
}

const fetchAllWorkspaceDiffsBatched = async (cwd: string): Promise<IdeResult | null> => {
  try {
    const bridge = getAppIdeBridge() as (ReturnType<typeof getAppIdeBridge> & DirectDiffAllBridge) | null
    const globalDesktop = (globalThis as { readonly OpenAgentsDesktop?: DirectDiffAllBridge })
      .OpenAgentsDesktop
    const directFn =
      typeof bridge?.ideGitDiffAll === "function"
        ? bridge.ideGitDiffAll.bind(bridge)
        : typeof globalDesktop?.ideGitDiffAll === "function"
          ? globalDesktop.ideGitDiffAll.bind(globalDesktop)
          : null
    const raw = directFn
      ? record(await directFn({ cwd }))
      : await invokeIdeWorkspace("ideGitDiffAll", { cwd })
    if (!raw || raw["ok"] === false) return null
    return record(raw["diffs"]) ?? record(raw["patches"])
  } catch {
    return null
  }
}

/** The uncommitted changes of the thread's folder: the status, then batched patches (falling back per file). */
export const fetchIdeWorkspaceDiff = async (): Promise<WorkspaceDiffResponse> => {
  const status = await invokeIdeWorkspace("ideGitStatus")
  const git = record(status["git"]) ?? {}
  const cwd = text(git["cwd"])
  const changed = records(git["files"]).filter((file) => {
    const p = text(file["path"]).trim()
    return p.length > 0 && !p.endsWith("/") && file["isDirectory"] !== true
  })
  const batchedDiffs = changed.length > 0 ? await fetchAllWorkspaceDiffsBatched(cwd) : {}
  const files =
    batchedDiffs !== null
      ? changed.map((file): WorkspaceDiffFile => {
          const path = text(file["path"])
          return {
            path,
            status: diffStatus(file["status"]),
            additions: count(file["additions"]),
            deletions: count(file["deletions"]),
            patch: text(batchedDiffs[path])
          }
        })
      : await Promise.all(
          changed.map(async (file): Promise<WorkspaceDiffFile> => {
            const path = text(file["path"])
            const patch = await invokeIdeWorkspace("ideGitDiff", { path }).then(
              (diff) => text(diff["patch"]),
              () => ""
            )
            return {
              path,
              status: diffStatus(file["status"]),
              additions: count(file["additions"]),
              deletions: count(file["deletions"]),
              patch
            }
          })
        )
  return {
    cwd,
    isGitRepo: git["isGitRepo"] === true,
    branch: text(git["branch"]),
    clean: files.length === 0,
    files,
    rawDiff: files.map((file) => file.patch).join("\n"),
    diffSource: "uncommitted"
  }
}

export const writeIdeWorkspaceFile = (path: string, content: string): Promise<IdeResult> =>
  invokeIdeWorkspace("ideWriteFile", { relPath: path, content })

export interface OpenIdeWorkspaceFileOptions {
  readonly line?: number | undefined
  readonly column?: number | undefined
}

export const openIdeWorkspaceFile = (
  path: string,
  options?: OpenIdeWorkspaceFileOptions
): Promise<IdeResult> =>
  invokeIdeWorkspace("ideOpenInApp", {
    relPath: path,
    ...(typeof options?.line === "number" && Number.isFinite(options.line)
      ? { line: options.line }
      : {}),
    ...(typeof options?.column === "number" && Number.isFinite(options.column)
      ? { column: options.column }
      : {})
  })

/** The thread-view queries, answered by the IDE bridge. For the app shell. */
export const IdeWorkspaceQueries = Layer.mergeAll(
  WorkspaceTreeQuery.toLayer(({ dir }) => ideEffect(() => fetchIdeWorkspaceTree(dir))),
  WorkspaceFileQuery.toLayer(({ path }) => ideEffect(() => fetchIdeWorkspaceFile(path))),
  WorkspaceDiffQuery.toLayer(() => ideEffect(() => fetchIdeWorkspaceDiff()))
)

export interface IdeThreadCapabilities {
  readonly changes: boolean
  readonly files: boolean
}

export const NO_IDE_THREAD_CAPABILITIES: IdeThreadCapabilities = {
  changes: false,
  files: false
}

const answers = (method: string, params: Record<string, unknown> = {}): Promise<boolean> =>
  invokeIdeWorkspace(method, params).then(
    () => true,
    () => false
  )

/**
 * What this host can show for a thread. Each view is asked for once: a host
 * that does not answer has no tile for it.
 */
export const probeIdeThreadCapabilities = async (): Promise<IdeThreadCapabilities> => {
  const bridge = getAppIdeBridge()
  if (bridge?.invokeIde === undefined) return NO_IDE_THREAD_CAPABILITIES
  const [changes, files] = await Promise.all([
    answers("ideGitStatus"),
    answers("ideListDir", { relDir: "" })
  ])
  return { changes, files }
}
