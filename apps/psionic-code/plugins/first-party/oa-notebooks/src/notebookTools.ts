/**
 * First-party `psionic/oa-notebooks` confined Effect v4 `WorkspaceTool` adapters
 * (`notebook_read` & `notebook_edit`).
 *
 * Executes guest `.ipynb` parsing/mutation inside `ModWorkerSupervisor` over scoped
 * `OpaqueHandleTable` `fs:handle:*` handles (`0` raw host paths in guest, `0` `node:fs` /
 * `fetch` / `process` imports in plugin source).
 */
import crypto from "node:crypto"
import path from "node:path"
import type { ModWorkerSupervisor } from "@openagentsinc/agent/plugin/modWorker.ts"
import {
  createOpaqueHandleTable,
  type OpaqueHandleTable,
  type OpaqueHandleTableOptions
} from "@openagentsinc/agent/plugin/opaqueHandles.ts"
import { syncNodeFileSystem } from "@openagentsinc/agent/syncPersistenceLayer.ts"
import {
  canonicalizeExistingOrMissingRoot,
  expandHomePrefix,
  isPathInsideCanonicalRoot,
  resolveAllowedRootsList
} from "@openagentsinc/agent/tools/workspace/pathConfinement.ts"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type {
  FileStateCache,
  WorkspaceTool,
  WorkspaceToolContext,
  WorkspaceToolOutput
} from "../../../../src/tools/workspaceTools.ts"
import {
  detectNotebookJsonIndent,
  editNotebookCell,
  formatNotebookForRead,
  NOTEBOOK_EDIT_TOOL_NAME,
  NOTEBOOK_READ_TOOL_NAME,
  parseNotebook,
  summarizeNotebook,
  type JupyterNotebookDocument,
  type NotebookEditOperation,
  type NotebookEditOutcome,
  type ParsedNotebookSummary
} from "./notebookCore.ts"

export type ScopedHandleTableRunner = <A, E>(
  options: OpaqueHandleTableOptions,
  use: (handles: OpaqueHandleTable) => Effect.Effect<A, E>
) => Effect.Effect<A, E>

export interface NotebookToolOptions {
  readonly cwd?: string | (() => string) | undefined
  readonly allowedRoots?: ReadonlyArray<string> | (() => ReadonlyArray<string>) | undefined
  readonly confineToRoot?: boolean | undefined
  readonly fileStateCache?: FileStateCache | undefined
  readonly invokeViaModWorker?: (() => Promise<ModWorkerSupervisor>) | undefined
  readonly withScopedHandleTable?: ScopedHandleTableRunner | undefined
  readonly onInvoked?: (() => void) | undefined
}

export type NotebookToolsOptions = NotebookToolOptions

function runWithHandleTable<A, E>(
  runner: ScopedHandleTableRunner | undefined,
  options: OpaqueHandleTableOptions,
  use: (handles: OpaqueHandleTable) => Effect.Effect<A, E>
): Effect.Effect<A, E> {
  if (runner) {
    return runner(options, use)
  }
  return Effect.suspend(() => {
    const handles = createOpaqueHandleTable(options)
    return use(handles).pipe(Effect.ensuring(Effect.sync(() => handles.revokeAll("scope_closed"))))
  })
}

function resolveNotebookToolPath(
  rawPath: string,
  context: WorkspaceToolContext,
  options: NotebookToolOptions
): { readonly resolved: string; readonly rootForHandle: string; readonly relForHandle: string } {
  const optionCwd = typeof options.cwd === "function" ? options.cwd() : options.cwd
  const effectiveCwd = (optionCwd?.trim() ? optionCwd : context.cwd)?.trim()
  const baseDir = effectiveCwd && effectiveCwd.length > 0 ? effectiveCwd : "/"
  const trimmed = rawPath.trim()
  if (!trimmed) throw new Error("Notebook path must be a non-empty string.")
  const expanded = expandHomePrefix(trimmed)
  const canonicalCandidate = canonicalizeExistingOrMissingRoot(
    path.isAbsolute(expanded) ? expanded : path.resolve(baseDir, expanded)
  )
  const shouldConfine =
    options.confineToRoot ?? (context.confineWorkspace === true || Boolean(effectiveCwd))
  const canonicalRoots: Array<string> = []
  if (effectiveCwd) {
    canonicalRoots.push(canonicalizeExistingOrMissingRoot(effectiveCwd))
  }
  for (const r of resolveAllowedRootsList(options.allowedRoots)) {
    if (!r.trim()) continue
    const exp = expandHomePrefix(r.trim())
    canonicalRoots.push(
      canonicalizeExistingOrMissingRoot(path.isAbsolute(exp) ? exp : path.resolve(baseDir, exp))
    )
  }
  const matchingRoot = canonicalRoots.find((root) =>
    isPathInsideCanonicalRoot(canonicalCandidate, root)
  )
  if (shouldConfine && !matchingRoot) {
    throw new Error(`Notebook path escapes allowed workspace root(s): ${rawPath}`)
  }
  const rootForHandle = matchingRoot ?? path.dirname(canonicalCandidate)
  const relForHandle = path.relative(rootForHandle, canonicalCandidate).split(path.sep).join("/")
  return {
    resolved: canonicalCandidate,
    rootForHandle,
    relForHandle: relForHandle || path.basename(canonicalCandidate)
  }
}

export function readNotebookContent(
  raw: string,
  filePath: string,
  options: {
    readonly cellStart?: number | undefined
    readonly cellEnd?: number | undefined
    readonly includeOutputs?: boolean | undefined
    readonly maxOutputChars?: number | undefined
  } = {}
): {
  readonly notebook: JupyterNotebookDocument
  readonly summary: ParsedNotebookSummary
  readonly formatted: string
} {
  const notebook = parseNotebook(raw)
  const summary = summarizeNotebook(notebook, { maxOutputChars: options.maxOutputChars })
  const formatted = formatNotebookForRead(notebook, {
    filePath,
    cellStart: options.cellStart,
    cellEnd: options.cellEnd,
    includeOutputs: options.includeOutputs,
    maxOutputChars: options.maxOutputChars
  })
  return { notebook, summary, formatted }
}

export function applyNotebookEditContent(
  raw: string,
  operation: NotebookEditOperation
): { readonly outcome: NotebookEditOutcome; readonly serialized: string } {
  const indent = detectNotebookJsonIndent(raw)
  const trailingNewline = raw.endsWith("\n") ? "\n" : ""
  const notebook = parseNotebook(raw)
  const outcome = editNotebookCell(notebook, operation)
  const serialized = `${JSON.stringify(outcome.notebook, null, indent)}${trailingNewline}`
  return { outcome, serialized }
}

const NotebookReadArgsSchema = Schema.Struct({
  notebook_path: Schema.optionalKey(Schema.NonEmptyString),
  notebookPath: Schema.optionalKey(Schema.NonEmptyString),
  path: Schema.optionalKey(Schema.NonEmptyString),
  cell_start: Schema.optionalKey(Schema.Number),
  cell_end: Schema.optionalKey(Schema.Number),
  include_outputs: Schema.optionalKey(Schema.Boolean)
})
const NotebookReadArgsJson = Schema.fromJsonString(NotebookReadArgsSchema)

const NotebookEditArgsSchema = Schema.Struct({
  notebook_path: Schema.optionalKey(Schema.NonEmptyString),
  notebookPath: Schema.optionalKey(Schema.NonEmptyString),
  path: Schema.optionalKey(Schema.NonEmptyString),
  cell_id: Schema.optionalKey(Schema.String),
  cellId: Schema.optionalKey(Schema.String),
  cell_number: Schema.optionalKey(Schema.Number),
  cellNumber: Schema.optionalKey(Schema.Number),
  cell_index: Schema.optionalKey(Schema.Number),
  cell_type: Schema.optionalKey(Schema.Literals(["code", "markdown"])),
  cellType: Schema.optionalKey(Schema.Literals(["code", "markdown"])),
  edit_mode: Schema.optionalKey(Schema.Literals(["replace", "insert", "delete"])),
  editMode: Schema.optionalKey(Schema.Literals(["replace", "insert", "delete"])),
  new_source: Schema.optionalKey(Schema.String),
  newSource: Schema.optionalKey(Schema.String)
})
const NotebookEditArgsJson = Schema.fromJsonString(NotebookEditArgsSchema)

export function createNotebookReadTool(options: NotebookToolOptions = {}): WorkspaceTool {
  return {
    name: NOTEBOOK_READ_TOOL_NAME,
    description:
      "Read a Jupyter notebook (`.ipynb`) and return its formatted markdown, code cells, cell IDs, execution counts, and summarized outputs.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        notebook_path: { type: "string", description: "Path to the `.ipynb` notebook file." },
        cell_start: { type: "integer", description: "Optional 0-based inclusive start cell index." },
        cell_end: { type: "integer", description: "Optional 0-based exclusive end cell index." },
        include_outputs: { type: "boolean", description: "Include cell execution outputs (default: true)." }
      },
      required: ["notebook_path"]
    },
    readOnly: true,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => true,
    isConcurrencySafe: () => true,
    isDestructive: () => false,
    validateInput: (input) => {
      const d = Schema.decodeUnknownOption(NotebookReadArgsSchema)(input)
      if (Option.isNone(d) || !(d.value.notebook_path ?? d.value.notebookPath ?? d.value.path)) {
        return { ok: false, error: "Invalid `notebook_read` arguments: `notebook_path` is required." }
      }
      return { ok: true }
    },
    summarizeArgs: (rawArgs) => {
      const d = Schema.decodeOption(NotebookReadArgsJson)(rawArgs.trim() || "{}")
      return Option.isSome(d) ? (d.value.notebook_path ?? d.value.notebookPath ?? d.value.path ?? "") : ""
    },
    executeRaw: (rawArgs, context): Effect.Effect<WorkspaceToolOutput> =>
      Effect.gen(function* () {
        const d = Schema.decodeOption(NotebookReadArgsJson)(rawArgs.trim() || "{}")
        const rawPath = Option.isSome(d)
          ? (d.value.notebook_path ?? d.value.notebookPath ?? d.value.path)
          : undefined
        if (!Option.isSome(d) || !rawPath) {
          return {
            ok: false,
            preview: "invalid arguments",
            content: "Invalid `notebook_read` arguments: `notebook_path` is required."
          }
        }
        const resolvedExit = yield* Effect.result(
          Effect.try({
            try: () => resolveNotebookToolPath(rawPath, context, options),
            catch: (err) => (err instanceof Error ? err.message : String(err))
          })
        )
        if (resolvedExit._tag === "Failure") {
          return {
            ok: false,
            preview: resolvedExit.failure.slice(0, 80),
            content: `Failed to read notebook: ${resolvedExit.failure}`
          }
        }
        const { resolved, rootForHandle, relForHandle } = resolvedExit.success
        let formattedText: string
        let cellCount: number

        if (options.invokeViaModWorker) {
          const sup = yield* Effect.promise(() => options.invokeViaModWorker!())
          const modExit = yield* Effect.result(
            runWithHandleTable(
              options.withScopedHandleTable,
              { workspaceRoot: rootForHandle },
              (handles) =>
                handles
                  .mintFsHandle({
                    relativePath: relForHandle,
                    permissions: ["read"],
                    pluginId: "psionic/oa-notebooks"
                  })
                  .pipe(
                    Effect.flatMap((fsDesc) =>
                      sup.invokeModToolEffect({
                        pluginId: "psionic/oa-notebooks",
                        toolName: NOTEBOOK_READ_TOOL_NAME,
                        args: {
                          fsHandleId: fsDesc.handleId,
                          logicalPath: path.basename(resolved),
                          ...(d.value.cell_start !== undefined ? { cell_start: d.value.cell_start } : {}),
                          ...(d.value.cell_end !== undefined ? { cell_end: d.value.cell_end } : {}),
                          ...(d.value.include_outputs !== undefined
                            ? { include_outputs: d.value.include_outputs }
                            : {})
                        },
                        handles
                      })
                    )
                  )
            )
          )
          if (modExit._tag === "Failure") {
            const msg = modExit.failure.message
            return { ok: false, preview: msg.slice(0, 80), content: `Failed to read notebook: ${msg}` }
          }
          const out = modExit.success as { readonly formatted: string; readonly cellCount: number }
          formattedText = out.formatted
          cellCount = out.cellCount
        } else {
          const readExit = yield* Effect.result(
            runWithHandleTable(
              options.withScopedHandleTable,
              { workspaceRoot: rootForHandle },
              (handles) =>
                handles
                  .mintFsHandle({
                    relativePath: relForHandle,
                    permissions: ["read"],
                    pluginId: "psionic/oa-notebooks"
                  })
                  .pipe(
                    Effect.flatMap((fsDesc) =>
                      handles.readFsText(fsDesc.handleId, "psionic/oa-notebooks")
                    ),
                    Effect.flatMap((raw) =>
                      Effect.try({
                        try: () =>
                          readNotebookContent(raw, resolved, {
                            cellStart: d.value.cell_start,
                            cellEnd: d.value.cell_end,
                            includeOutputs: d.value.include_outputs
                          }),
                        catch: (err) => ({
                          _tag: "NotebookIoError" as const,
                          message: err instanceof Error ? err.message : String(err)
                        })
                      })
                    )
                  )
            )
          )
          if (readExit._tag === "Failure") {
            const msg = readExit.failure.message
            return { ok: false, preview: msg.slice(0, 80), content: `Failed to read notebook: ${msg}` }
          }
          formattedText = readExit.success.formatted
          cellCount = readExit.success.summary.cellCount
        }

        const cache = options.fileStateCache ?? context.fileStateCache
        if (cache) {
          const rawRes = yield* Effect.result(syncNodeFileSystem.readFile(resolved))
          if (rawRes._tag === "Success") {
            const rawBuf = Buffer.from(rawRes.success)
            cache.recordRead({
              path: resolved,
              mtimeMs: 0,
              size: rawBuf.byteLength,
              offset: d.value.cell_start,
              limit:
                d.value.cell_start !== undefined && d.value.cell_end !== undefined
                  ? Math.max(0, d.value.cell_end - d.value.cell_start)
                  : undefined,
              isPartialView: d.value.cell_start !== undefined || d.value.cell_end !== undefined,
              contentHash: crypto.createHash("sha256").update(rawBuf).digest("hex"),
              byteLength: rawBuf.byteLength
            })
            cache.syncRestoredFile(resolved)
          }
        }
        options.onInvoked?.()
        return {
          ok: true,
          preview: `${path.basename(resolved)} (${cellCount} cells)`,
          content: formattedText
        }
      })
  }
}

export function createNotebookEditTool(options: NotebookToolOptions = {}): WorkspaceTool {
  return {
    name: NOTEBOOK_EDIT_TOOL_NAME,
    description:
      "Edit a Jupyter notebook (`.ipynb`) cell safely by `cell_id` or 0-based `cell_number` (`replace`, `insert`, `delete`) while preserving valid nbformat JSON.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        notebook_path: { type: "string", description: "Path to the `.ipynb` notebook file to edit." },
        edit_mode: { type: "string", enum: ["replace", "insert", "delete"] },
        cell_id: { type: "string" },
        cell_number: { type: "integer" },
        cell_type: { type: "string", enum: ["code", "markdown"] },
        new_source: { type: "string" }
      },
      required: ["notebook_path"]
    },
    readOnly: false,
    concurrencySafe: false,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => false,
    isConcurrencySafe: () => false,
    isDestructive: () => false,
    validateInput: (input) => {
      const d = Schema.decodeUnknownOption(NotebookEditArgsSchema)(input)
      if (Option.isNone(d)) return { ok: false, error: "Invalid `notebook_edit` arguments." }
      const rawPath = d.value.notebook_path ?? d.value.notebookPath ?? d.value.path
      if (!rawPath) {
        return { ok: false, error: "Invalid `notebook_edit` arguments: `notebook_path` is required." }
      }
      const mode = d.value.edit_mode ?? d.value.editMode ?? "replace"
      if (mode !== "delete" && (d.value.new_source ?? d.value.newSource) === undefined) {
        return {
          ok: false,
          error: `Invalid \`notebook_edit\` arguments: \`new_source\` is required for edit_mode="${mode}".`
        }
      }
      return { ok: true }
    },
    summarizeArgs: (rawArgs) => {
      const d = Schema.decodeOption(NotebookEditArgsJson)(rawArgs.trim() || "{}")
      if (Option.isNone(d)) return ""
      const p = d.value.notebook_path ?? d.value.notebookPath ?? d.value.path ?? ""
      const mode = d.value.edit_mode ?? d.value.editMode ?? "replace"
      return `${mode} ${path.basename(p)}`
    },
    executeRaw: (rawArgs, context): Effect.Effect<WorkspaceToolOutput> =>
      Effect.gen(function* () {
        const d = Schema.decodeOption(NotebookEditArgsJson)(rawArgs.trim() || "{}")
        const rawPath = Option.isSome(d)
          ? (d.value.notebook_path ?? d.value.notebookPath ?? d.value.path)
          : undefined
        if (!Option.isSome(d) || !rawPath) {
          return {
            ok: false,
            preview: "invalid arguments",
            content: "Invalid `notebook_edit` arguments: `notebook_path` is required."
          }
        }
        const resolvedExit = yield* Effect.result(
          Effect.try({
            try: () => resolveNotebookToolPath(rawPath, context, options),
            catch: (err) => (err instanceof Error ? err.message : String(err))
          })
        )
        if (resolvedExit._tag === "Failure") {
          return {
            ok: false,
            preview: resolvedExit.failure.slice(0, 80),
            content: JSON.stringify({ ok: false, error: resolvedExit.failure }, null, 2)
          }
        }
        const { resolved, rootForHandle, relForHandle } = resolvedExit.success
        const cache = options.fileStateCache ?? context.fileStateCache
        const statRes = yield* Effect.result(syncNodeFileSystem.stat(resolved))
        if (cache && statRes._tag === "Success") {
          if (statRes.success.type !== "File") {
            return {
              ok: false,
              preview: "not a file",
              content: `Error: '${rawPath}' is not a regular notebook file.`
            }
          }
          const freshness = cache.checkFreshness(resolved)
          if (freshness.status === "unread") {
            return {
              ok: false,
              preview: "unread notebook",
              content: `Error: Notebook '${rawPath}' is unread and must be read before editing. Call \`notebook_read\` or \`read\` first.`
            }
          }
          if (freshness.status === "stale") {
            return {
              ok: false,
              preview: "stale notebook",
              content: `Notebook '${rawPath}' has been modified on disk since it was last read (${freshness.reason}). Re-read with \`notebook_read\` before editing.`
            }
          }
        }

        type EditSummaryShape = {
          readonly editMode: string
          readonly cellIndex: number
          readonly cellId?: string | undefined
          readonly cellType: string
          readonly cellCountBefore: number
          readonly cellCountAfter: number
        }
        let editSummary: EditSummaryShape

        if (options.invokeViaModWorker) {
          const sup = yield* Effect.promise(() => options.invokeViaModWorker!())
          const cellNumVal = d.value.cell_number ?? d.value.cellNumber ?? d.value.cell_index
          const modExit = yield* Effect.result(
            runWithHandleTable(
              options.withScopedHandleTable,
              { workspaceRoot: rootForHandle },
              (handles) =>
                handles
                  .mintFsHandle({
                    relativePath: relForHandle,
                    permissions: ["read", "write"],
                    pluginId: "psionic/oa-notebooks"
                  })
                  .pipe(
                    Effect.flatMap((fsDesc) =>
                      sup.invokeModToolEffect({
                        pluginId: "psionic/oa-notebooks",
                        toolName: NOTEBOOK_EDIT_TOOL_NAME,
                        args: {
                          fsHandleId: fsDesc.handleId,
                          edit_mode: d.value.edit_mode ?? d.value.editMode ?? "replace",
                          ...(d.value.cell_id ?? d.value.cellId
                            ? { cell_id: d.value.cell_id ?? d.value.cellId }
                            : {}),
                          ...(cellNumVal !== undefined ? { cell_number: cellNumVal } : {}),
                          ...(d.value.cell_type ?? d.value.cellType
                            ? { cell_type: d.value.cell_type ?? d.value.cellType }
                            : {}),
                          ...((d.value.new_source ?? d.value.newSource) !== undefined
                            ? { new_source: d.value.new_source ?? d.value.newSource }
                            : {})
                        },
                        handles
                      })
                    )
                  )
            )
          )
          if (modExit._tag === "Failure") {
            const msg = modExit.failure.message
            return {
              ok: false,
              preview: msg.slice(0, 80),
              content: JSON.stringify({ ok: false, error: msg }, null, 2)
            }
          }
          editSummary = modExit.success as EditSummaryShape
        } else {
          const editExit = yield* Effect.result(
            runWithHandleTable(
              options.withScopedHandleTable,
              { workspaceRoot: rootForHandle },
              (handles) =>
                handles
                  .mintFsHandle({
                    relativePath: relForHandle,
                    permissions: ["read", "write"],
                    pluginId: "psionic/oa-notebooks"
                  })
                  .pipe(
                    Effect.flatMap((fsDesc) =>
                      handles.readFsText(fsDesc.handleId, "psionic/oa-notebooks").pipe(
                        Effect.flatMap((raw) =>
                          Effect.try({
                            try: () =>
                              applyNotebookEditContent(raw, {
                                editMode: d.value.edit_mode ?? d.value.editMode ?? "replace",
                                cellId: d.value.cell_id ?? d.value.cellId,
                                cellNumber:
                                  d.value.cell_number ?? d.value.cellNumber ?? d.value.cell_index,
                                cellType: d.value.cell_type ?? d.value.cellType,
                                newSource: d.value.new_source ?? d.value.newSource
                              }),
                            catch: (err) => ({
                              _tag: "NotebookIoError" as const,
                              message: err instanceof Error ? err.message : String(err)
                            })
                          })
                        ),
                        Effect.flatMap(({ outcome, serialized }) =>
                          handles
                            .writeFsText(fsDesc.handleId, serialized, "psionic/oa-notebooks")
                            .pipe(Effect.map(() => outcome))
                        )
                      )
                    )
                  )
            )
          )
          if (editExit._tag === "Failure") {
            const msg = editExit.failure.message
            return {
              ok: false,
              preview: msg.slice(0, 80),
              content: JSON.stringify({ ok: false, error: msg }, null, 2)
            }
          }
          const out = editExit.success
          editSummary = {
            editMode: out.editMode,
            cellIndex: out.targetIndex,
            cellId: out.cellId,
            cellType: out.cellType,
            cellCountBefore: out.cellCountBefore,
            cellCountAfter: out.cellCountAfter
          }
        }

        if (cache) {
          const updatedRes = yield* Effect.result(syncNodeFileSystem.readFile(resolved))
          if (updatedRes._tag === "Success") {
            const updatedBuf = Buffer.from(updatedRes.success)
            cache.recordWrite({
              path: resolved,
              mtimeMs: 0,
              size: updatedBuf.byteLength,
              contentHash: crypto.createHash("sha256").update(updatedBuf).digest("hex"),
              byteLength: updatedBuf.byteLength,
              lastOp: "edit"
            })
            cache.syncRestoredFile(resolved)
          }
        }
        options.onInvoked?.()
        const idTag = editSummary.cellId ? ` (${editSummary.cellId})` : ""
        return {
          ok: true,
          mutated: true,
          preview: `${editSummary.editMode} cell ${editSummary.cellIndex}${idTag} in ${path.basename(resolved)}`,
          content: JSON.stringify(
            {
              ok: true,
              notebookPath: resolved,
              editMode: editSummary.editMode,
              cellIndex: editSummary.cellIndex,
              ...(editSummary.cellId ? { cellId: editSummary.cellId } : {}),
              cellType: editSummary.cellType,
              cellCountBefore: editSummary.cellCountBefore,
              cellCountAfter: editSummary.cellCountAfter
            },
            null,
            2
          )
        }
      })
  }
}

export function createNotebookTools(options: NotebookToolOptions = {}): ReadonlyArray<WorkspaceTool> {
  return [createNotebookReadTool(options), createNotebookEditTool(options)]
}
