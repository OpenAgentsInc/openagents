/**
 * Layer 3 — Jupyter Notebook (`.ipynb`) cell reading & editing tools
 * (`notebook_read` and `notebook_edit`) for Psionic Code v0.2 (`R2-28`).
 *
 * Features:
 * - Clean nbformat v4 (and legacy v3 fallback) `.ipynb` parser & human-readable formatter
 *   rendering markdown, code, execution counts, stream outputs, execute_result/display_data
 *   (compactly summarizing large base64 image payloads), and ANSI-stripped error tracebacks.
 * - `notebook_edit` supporting `replace`, `insert`, and `delete` by `cell_id` or 0-based
 *   cell index (`cell_number` / `cell_index`), `cell_type` (`code` | `markdown`), preserving
 *   valid nbformat metadata, indentation style, and deterministic unique cell IDs for
 *   nbformat >= 4.5.
 */
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  type FileStateCache,
  type WorkspaceTool,
  type WorkspaceToolContext,
  type WorkspaceToolOutput
} from "./workspaceTools.ts"

export const NOTEBOOK_READ_TOOL_NAME = "notebook_read" as const
export const NOTEBOOK_EDIT_TOOL_NAME = "notebook_edit" as const

export type NotebookCellType = "code" | "markdown" | "raw"
export type NotebookEditCellType = "code" | "markdown"
export type NotebookEditMode = "replace" | "insert" | "delete"

export interface NotebookOutput {
  readonly output_type: string
  readonly name?: string | undefined
  readonly text?: string | ReadonlyArray<string> | undefined
  readonly data?: Readonly<Record<string, unknown>> | undefined
  readonly metadata?: Readonly<Record<string, unknown>> | undefined
  readonly execution_count?: number | null | undefined
  readonly ename?: string | undefined
  readonly evalue?: string | undefined
  readonly traceback?: ReadonlyArray<string> | undefined
  readonly [key: string]: unknown
}

export interface NotebookCell {
  readonly id?: string | undefined
  readonly cell_type: NotebookCellType
  readonly source: string | ReadonlyArray<string>
  readonly metadata: Readonly<Record<string, unknown>>
  readonly execution_count?: number | null | undefined
  readonly outputs?: ReadonlyArray<NotebookOutput> | undefined
  readonly attachments?: Readonly<Record<string, unknown>> | undefined
  readonly [key: string]: unknown
}

export interface JupyterNotebookDocument {
  readonly nbformat: number
  readonly nbformat_minor: number
  readonly metadata: Readonly<Record<string, unknown>>
  readonly cells: ReadonlyArray<NotebookCell>
  readonly [key: string]: unknown
}

export interface ParsedNotebookCellView {
  readonly index: number
  readonly id?: string | undefined
  readonly cellType: NotebookCellType
  readonly executionCount?: number | null | undefined
  readonly source: string
  readonly outputs: ReadonlyArray<string>
}

export interface ParsedNotebookSummary {
  readonly nbformat: number
  readonly nbformatMinor: number
  readonly language: string
  readonly kernelDisplayName?: string | undefined
  readonly cellCount: number
  readonly cells: ReadonlyArray<ParsedNotebookCellView>
}

export interface NotebookEditOperation {
  readonly editMode?: NotebookEditMode | undefined
  readonly cellId?: string | undefined
  readonly cellNumber?: number | undefined
  readonly cellType?: NotebookEditCellType | undefined
  readonly newSource?: string | undefined
}

export interface NotebookEditOutcome {
  readonly notebook: JupyterNotebookDocument
  readonly editMode: NotebookEditMode
  readonly targetIndex: number
  readonly cellId?: string | undefined
  readonly cellType: NotebookCellType
  readonly cellCountBefore: number
  readonly cellCountAfter: number
  readonly previousSource?: string | undefined
  readonly newSource?: string | undefined
}

const ANSI_ESCAPE_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g

function stripAnsi(text: string): string {
  return text.replace(ANSI_ESCAPE_RE, "")
}

export function normalizeNotebookSourceToString(
  source: string | ReadonlyArray<string> | undefined
): string {
  if (typeof source === "string") return source
  if (Array.isArray(source)) {
    return source.map((line) => (typeof line === "string" ? line : String(line))).join("")
  }
  return ""
}

/**
 * Convert a source string into canonical nbformat line-array form (`["line1\n", "line2"]`)
 * matching JupyterLab / nbformat conventions.
 */
export function splitSourceToNotebookLines(source: string): ReadonlyArray<string> {
  if (source.length === 0) return []
  const parts = source.split("\n")
  const lines: Array<string> = []
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i]!
    const isLast = i === parts.length - 1
    if (isLast && part.length === 0) {
      // Preserve trailing newline on preceding line without emitting trailing ""
      continue
    }
    lines.push(isLast ? part : `${part}\n`)
  }
  return lines
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function formatMimeBundleOutput(
  data: Readonly<Record<string, unknown>>,
  maxTextChars: number
): ReadonlyArray<string> {
  const rendered: Array<string> = []
  const preferredTextMimes = [
    "text/plain",
    "text/markdown",
    "application/json",
    "text/html",
    "text/latex"
  ]

  let emittedText = false
  for (const mime of preferredTextMimes) {
    if (!(mime in data)) continue
    const val = data[mime]
    let text = ""
    if (typeof val === "string") {
      text = val
    } else if (Array.isArray(val)) {
      text = val.map((item) => (typeof item === "string" ? item : JSON.stringify(item))).join("")
    } else if (val !== undefined) {
      text = JSON.stringify(val, null, 2)
    }
    const clean = stripAnsi(text).trimEnd()
    if (clean.length > 0) {
      const clipped =
        clean.length > maxTextChars
          ? `${clean.slice(0, maxTextChars)}\n… (${clean.length - maxTextChars} chars truncated)`
          : clean
      rendered.push(mime === "text/plain" ? clipped : `[${mime}]\n${clipped}`)
      emittedText = true
      if (mime === "text/plain") break
    }
  }

  for (const [mime, val] of Object.entries(data)) {
    if (!mime.startsWith("image/") && mime !== "application/pdf") continue
    const rawLen =
      typeof val === "string"
        ? val.length
        : Array.isArray(val)
          ? val.reduce((acc, item) => acc + String(item).length, 0)
          : 0
    const approxBytes = Math.max(0, Math.floor((rawLen * 3) / 4))
    rendered.push(`[${mime}: ~${approxBytes} bytes]`)
  }

  if (!emittedText && rendered.length === 0) {
    const keys = Object.keys(data)
    if (keys.length > 0) {
      rendered.push(`[output mime types: ${keys.join(", ")}]`)
    }
  }
  return rendered
}

export function formatNotebookOutput(
  output: NotebookOutput,
  maxTextChars = 4_000
): string {
  switch (output.output_type) {
    case "stream": {
      const text = stripAnsi(normalizeNotebookSourceToString(output.text)).trimEnd()
      const label = output.name === "stderr" ? "[stderr]" : "[stdout]"
      const clipped =
        text.length > maxTextChars
          ? `${text.slice(0, maxTextChars)}\n… (${text.length - maxTextChars} chars truncated)`
          : text
      return `${label}\n${clipped}`
    }
    case "execute_result":
    case "display_data": {
      const prefix =
        output.output_type === "execute_result" && typeof output.execution_count === "number"
          ? `Out[${output.execution_count}]: `
          : ""
      const data = isPlainRecord(output.data) ? output.data : {}
      const parts = formatMimeBundleOutput(data, maxTextChars)
      return parts.length > 0 ? `${prefix}${parts.join("\n")}` : `${prefix}(empty output)`
    }
    case "error": {
      const ename = output.ename ?? "Error"
      const evalue = output.evalue ?? ""
      const tb = Array.isArray(output.traceback)
        ? output.traceback.map((line) => stripAnsi(String(line))).join("\n")
        : ""
      const body = tb.trim().length > 0 ? tb.trimEnd() : `${ename}: ${evalue}`
      const clipped =
        body.length > maxTextChars
          ? `${body.slice(0, maxTextChars)}\n… (${body.length - maxTextChars} chars truncated)`
          : body
      return `[error ${ename}]\n${clipped}`
    }
    default:
      return `[${output.output_type}]`
  }
}

/**
 * Parse and validate a Jupyter `.ipynb` JSON string into a normalized `JupyterNotebookDocument`.
 * Supports nbformat v4 (canonical) and transparently upgrades legacy nbformat v3 worksheets.
 */
export function parseNotebook(rawJson: string): JupyterNotebookDocument {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    throw new Error(`Invalid .ipynb JSON: ${message}`)
  }
  if (!isPlainRecord(parsed)) {
    throw new Error("Invalid .ipynb document: root JSON value must be an object.")
  }

  const nbformat = typeof parsed["nbformat"] === "number" ? parsed["nbformat"] : 4
  const nbformatMinor =
    typeof parsed["nbformat_minor"] === "number" ? parsed["nbformat_minor"] : 5
  const metadata = isPlainRecord(parsed["metadata"]) ? parsed["metadata"] : {}

  let rawCells: ReadonlyArray<unknown>
  if (Array.isArray(parsed["cells"])) {
    rawCells = parsed["cells"]
  } else if (
    nbformat === 3 &&
    Array.isArray(parsed["worksheets"]) &&
    parsed["worksheets"].length > 0 &&
    isPlainRecord(parsed["worksheets"][0]) &&
    Array.isArray(parsed["worksheets"][0]["cells"])
  ) {
    rawCells = parsed["worksheets"][0]["cells"] as ReadonlyArray<unknown>
  } else {
    throw new Error("Invalid .ipynb document: missing `cells` array.")
  }

  const cells: Array<NotebookCell> = rawCells.map((rawCell, idx) => {
    if (!isPlainRecord(rawCell)) {
      throw new Error(`Invalid .ipynb cell at index ${idx}: cell must be an object.`)
    }
    const rawType = rawCell["cell_type"]
    const cellType: NotebookCellType =
      rawType === "code" || rawType === "markdown" || rawType === "raw"
        ? rawType
        : rawType === "heading"
          ? "markdown"
          : "code"

    const rawSource = rawCell["source"] ?? rawCell["input"] ?? ""
    const source: string | ReadonlyArray<string> =
      typeof rawSource === "string" || Array.isArray(rawSource)
        ? (rawSource as string | ReadonlyArray<string>)
        : ""
    const cellMetadata = isPlainRecord(rawCell["metadata"]) ? rawCell["metadata"] : {}

    const base: Record<string, unknown> = {
      ...rawCell,
      cell_type: cellType,
      metadata: cellMetadata,
      source
    }
    if (cellType === "code") {
      if (!("execution_count" in base)) {
        base["execution_count"] =
          typeof rawCell["prompt_number"] === "number" ? rawCell["prompt_number"] : null
      }
      if (!Array.isArray(base["outputs"])) {
        base["outputs"] = []
      }
    }
    return base as unknown as NotebookCell
  })

  return {
    ...parsed,
    nbformat,
    nbformat_minor: nbformatMinor,
    metadata,
    cells
  }
}

export function summarizeNotebook(
  notebook: JupyterNotebookDocument,
  options: {
    readonly maxOutputChars?: number | undefined
  } = {}
): ParsedNotebookSummary {
  const maxOutputChars = options.maxOutputChars ?? 4_000
  const languageInfo = isPlainRecord(notebook.metadata["language_info"])
    ? notebook.metadata["language_info"]
    : undefined
  const kernelspec = isPlainRecord(notebook.metadata["kernelspec"])
    ? notebook.metadata["kernelspec"]
    : undefined

  const language =
    (typeof languageInfo?.["name"] === "string" && languageInfo["name"]) ||
    (typeof kernelspec?.["language"] === "string" && kernelspec["language"]) ||
    "python"
  const kernelDisplayName =
    typeof kernelspec?.["display_name"] === "string" ? kernelspec["display_name"] : undefined

  const cells: Array<ParsedNotebookCellView> = notebook.cells.map((cell, index) => {
    const source = normalizeNotebookSourceToString(cell.source)
    const outputs =
      cell.cell_type === "code" && Array.isArray(cell.outputs)
        ? cell.outputs.map((out) => formatNotebookOutput(out, maxOutputChars))
        : []
    return {
      index,
      ...(typeof cell.id === "string" && cell.id.length > 0 ? { id: cell.id } : {}),
      cellType: cell.cell_type,
      ...(cell.cell_type === "code"
        ? { executionCount: cell.execution_count ?? null }
        : {}),
      source,
      outputs
    }
  })

  return {
    nbformat: notebook.nbformat,
    nbformatMinor: notebook.nbformat_minor,
    language,
    ...(kernelDisplayName ? { kernelDisplayName } : {}),
    cellCount: cells.length,
    cells
  }
}

/**
 * Render a `.ipynb` notebook into clean, human- and LLM-readable formatted text
 * with cell indices, cell IDs, cell types, execution counts, source code/markdown,
 * and normalized outputs.
 */
export function formatNotebookForRead(
  notebook: JupyterNotebookDocument,
  options: {
    readonly filePath?: string | undefined
    readonly cellStart?: number | undefined
    readonly cellEnd?: number | undefined
    readonly includeOutputs?: boolean | undefined
    readonly maxOutputChars?: number | undefined
  } = {}
): string {
  const summary = summarizeNotebook(notebook, { maxOutputChars: options.maxOutputChars })
  const includeOutputs = options.includeOutputs ?? true
  const start = Math.max(0, options.cellStart ?? 0)
  const end = Math.min(summary.cells.length, options.cellEnd ?? summary.cells.length)

  const headerParts = [
    options.filePath ? `Notebook: ${options.filePath}` : "Jupyter Notebook",
    `nbformat ${summary.nbformat}.${summary.nbformatMinor}`,
    `language: ${summary.language}`,
    ...(summary.kernelDisplayName ? [`kernel: ${summary.kernelDisplayName}`] : []),
    `cells: ${summary.cellCount}`
  ]
  const lines: Array<string> = [headerParts.join(" | "), ""]

  if (summary.cells.length === 0) {
    lines.push("(empty notebook — 0 cells)")
    return lines.join("\n")
  }

  for (let i = start; i < end; i += 1) {
    const cell = summary.cells[i]!
    const idTag = cell.id ? ` id=${cell.id}` : ""
    const execTag =
      cell.cellType === "code"
        ? ` In[${cell.executionCount === null || cell.executionCount === undefined ? " " : cell.executionCount}]`
        : ""
    lines.push(`--- Cell ${cell.index} [${cell.cellType}${idTag}${execTag}] ---`)
    if (cell.cellType === "code") {
      lines.push(`\`\`\`${summary.language}`)
      lines.push(cell.source)
      lines.push("```")
    } else {
      lines.push(cell.source)
    }
    if (includeOutputs && cell.outputs.length > 0) {
      lines.push("Outputs:")
      for (const out of cell.outputs) {
        lines.push(out)
      }
    }
    lines.push("")
  }

  return lines.join("\n").trimEnd()
}

function generateUniqueCellId(existingIds: ReadonlySet<string>): string {
  for (let attempt = 0; attempt < 16; attempt += 1) {
    const candidate = crypto.randomBytes(4).toString("hex")
    if (!existingIds.has(candidate)) return candidate
  }
  return `cell-${Date.now().toString(36)}`
}

function detectJsonIndent(raw: string): number {
  const match = raw.match(/\n( +)"/)
  if (match && match[1]) {
    return Math.min(4, Math.max(1, match[1].length))
  }
  return 1
}

function resolveCellIndex(
  cells: ReadonlyArray<NotebookCell>,
  cellId: string | undefined,
  cellNumber: number | undefined,
  editMode: NotebookEditMode
): number {
  if (cellId !== undefined && cellId.trim().length > 0) {
    const trimmedId = cellId.trim()
    const foundById = cells.findIndex((cell) => cell.id === trimmedId)
    if (foundById >= 0) {
      return editMode === "insert" ? foundById + 1 : foundById
    }
    // Support `cell-N` shorthand if notebook cells lack explicit IDs
    const match = /^cell-(\d+)$/i.exec(trimmedId)
    if (match) {
      const idx = Number.parseInt(match[1]!, 10)
      if (idx >= 0 && idx < cells.length) {
        return editMode === "insert" ? idx + 1 : idx
      }
    }
    throw new Error(`Cell with id "${trimmedId}" not found in notebook.`)
  }

  if (cellNumber !== undefined) {
    if (!Number.isInteger(cellNumber) || cellNumber < 0) {
      throw new Error(`Invalid cell_number ${cellNumber}: must be a non-negative integer.`)
    }
    if (editMode === "insert") {
      if (cellNumber > cells.length) {
        throw new Error(
          `Invalid insert cell_number ${cellNumber}: notebook has ${cells.length} cell(s) (valid range: 0..${cells.length}).`
        )
      }
      return cellNumber
    }
    if (cellNumber >= cells.length) {
      throw new Error(
        `Invalid cell_number ${cellNumber}: notebook has ${cells.length} cell(s) (valid range: 0..${Math.max(0, cells.length - 1)}).`
      )
    }
    return cellNumber
  }

  if (editMode === "insert") {
    return 0
  }
  throw new Error(
    `Either \`cell_id\` or 0-based \`cell_number\` is required for edit_mode="${editMode}".`
  )
}

/**
 * Pure `.ipynb` cell editor supporting `replace`, `insert`, and `delete` while
 * preserving valid nbformat 4.x structure and metadata.
 */
export function editNotebookCell(
  notebook: JupyterNotebookDocument,
  operation: NotebookEditOperation
): NotebookEditOutcome {
  const editMode: NotebookEditMode = operation.editMode ?? "replace"
  const cells = [...notebook.cells]
  const cellCountBefore = cells.length
  const needsCellId = notebook.nbformat > 4 || (notebook.nbformat === 4 && notebook.nbformat_minor >= 5)
  const existingIds = new Set(
    cells.map((cell) => cell.id).filter((id): id is string => typeof id === "string" && id.length > 0)
  )

  const targetIndex = resolveCellIndex(cells, operation.cellId, operation.cellNumber, editMode)

  if (editMode === "delete") {
    const removed = cells[targetIndex]!
    const previousSource = normalizeNotebookSourceToString(removed.source)
    cells.splice(targetIndex, 1)
    return {
      notebook: { ...notebook, cells },
      editMode,
      targetIndex,
      ...(removed.id ? { cellId: removed.id } : {}),
      cellType: removed.cell_type,
      cellCountBefore,
      cellCountAfter: cells.length,
      previousSource
    }
  }

  if (operation.newSource === undefined) {
    throw new Error(`\`new_source\` is required for edit_mode="${editMode}".`)
  }
  const newSourceLines = splitSourceToNotebookLines(operation.newSource)

  if (editMode === "insert") {
    const cellType: NotebookEditCellType = operation.cellType ?? "code"
    const newCellId = needsCellId ? generateUniqueCellId(existingIds) : undefined
    const newCell: NotebookCell =
      cellType === "code"
        ? {
            ...(newCellId ? { id: newCellId } : {}),
            cell_type: "code",
            execution_count: null,
            metadata: {},
            outputs: [],
            source: newSourceLines
          }
        : {
            ...(newCellId ? { id: newCellId } : {}),
            cell_type: "markdown",
            metadata: {},
            source: newSourceLines
          }
    cells.splice(targetIndex, 0, newCell)
    return {
      notebook: { ...notebook, cells },
      editMode,
      targetIndex,
      ...(newCellId ? { cellId: newCellId } : {}),
      cellType,
      cellCountBefore,
      cellCountAfter: cells.length,
      newSource: operation.newSource
    }
  }

  // editMode === "replace"
  const existing = cells[targetIndex]!
  const previousSource = normalizeNotebookSourceToString(existing.source)
  const nextType: NotebookCellType = operation.cellType ?? existing.cell_type
  const preservedId = existing.id ?? (needsCellId ? generateUniqueCellId(existingIds) : undefined)

  let replacement: NotebookCell
  if (nextType === "code") {
    replacement = {
      ...(preservedId ? { id: preservedId } : {}),
      cell_type: "code",
      execution_count: existing.cell_type === "code" ? (existing.execution_count ?? null) : null,
      metadata: existing.metadata ?? {},
      outputs:
        existing.cell_type === "code" && Array.isArray(existing.outputs) ? existing.outputs : [],
      source: newSourceLines
    }
  } else {
    // Strip code-only fields (`execution_count`, `outputs`) when converting to markdown/raw
    const { execution_count: _ec, outputs: _out, ...rest } = existing
    replacement = {
      ...rest,
      ...(preservedId ? { id: preservedId } : {}),
      cell_type: nextType,
      metadata: existing.metadata ?? {},
      source: newSourceLines
    }
  }

  cells[targetIndex] = replacement
  return {
    notebook: { ...notebook, cells },
    editMode,
    targetIndex,
    ...(preservedId ? { cellId: preservedId } : {}),
    cellType: nextType,
    cellCountBefore,
    cellCountAfter: cells.length,
    previousSource,
    newSource: operation.newSource
  }
}

export function readNotebookFile(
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
  const raw = fs.readFileSync(filePath, "utf8")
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

export function applyNotebookEdit(
  filePath: string,
  operation: NotebookEditOperation
): NotebookEditOutcome {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Notebook file not found: ${filePath}`)
  }
  const raw = fs.readFileSync(filePath, "utf8")
  const indent = detectJsonIndent(raw)
  const trailingNewline = raw.endsWith("\n") ? "\n" : ""
  const notebook = parseNotebook(raw)
  const outcome = editNotebookCell(notebook, operation)

  const serialized = `${JSON.stringify(outcome.notebook, null, indent)}${trailingNewline}`
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmpPath, serialized, "utf8")
  fs.renameSync(tmpPath, filePath)
  return outcome
}

// --- Workspace Tool Factories (`notebook_read`, `notebook_edit`) ---

export interface NotebookToolOptions {
  readonly cwd?: string | (() => string) | undefined
  readonly allowedRoots?: ReadonlyArray<string> | (() => ReadonlyArray<string>) | undefined
  readonly confineToRoot?: boolean | undefined
  readonly fileStateCache?: FileStateCache | undefined
}

export type NotebookToolsOptions = NotebookToolOptions

function expandNotebookHomePrefix(rawPath: string): string {
  const home = os.homedir()
  if (rawPath === "~" || rawPath === "~/") return home
  if (rawPath.startsWith("~/")) return path.join(home, rawPath.slice(2))
  if (rawPath === "$HOME" || rawPath === "${HOME}") return home
  if (rawPath.startsWith("$HOME/")) return path.join(home, rawPath.slice(6))
  if (rawPath.startsWith("${HOME}/")) return path.join(home, rawPath.slice(8))
  return rawPath
}

function canonicalizeNotebookPath(targetPath: string, hopsRemaining = 16): string {
  if (hopsRemaining <= 0) {
    throw new Error(`Too many symbolic link levels resolving notebook path: ${targetPath}`)
  }
  const resolved = path.resolve(targetPath)
  try {
    return fs.realpathSync(resolved)
  } catch {
    try {
      const lstat = fs.lstatSync(resolved)
      if (lstat.isSymbolicLink()) {
        const linkTarget = fs.readlinkSync(resolved)
        const nextPath = path.resolve(path.dirname(resolved), linkTarget)
        return canonicalizeNotebookPath(nextPath, hopsRemaining - 1)
      }
    } catch {
      // Target does not exist yet — walk up to deepest existing ancestor below.
    }

    const trailingSegments: Array<string> = []
    let cursor = resolved
    while (true) {
      const parent = path.dirname(cursor)
      if (parent === cursor) {
        return resolved
      }
      trailingSegments.unshift(path.basename(cursor))
      cursor = parent
      try {
        const ancestorReal = fs.realpathSync(cursor)
        return path.join(ancestorReal, ...trailingSegments)
      } catch {
        try {
          const ancestorStat = fs.lstatSync(cursor)
          if (ancestorStat.isSymbolicLink()) {
            const linkTarget = fs.readlinkSync(cursor)
            const nextAncestor = path.resolve(path.dirname(cursor), linkTarget)
            const canonicalAncestor = canonicalizeNotebookPath(nextAncestor, hopsRemaining - 1)
            return path.join(canonicalAncestor, ...trailingSegments)
          }
        } catch {
          // Continue walking up
        }
      }
    }
  }
}

function isWithinCanonicalRoot(candidate: string, root: string): boolean {
  if (candidate === root) return true
  const rel = path.relative(root, candidate)
  return rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel)
}

function resolveNotebookToolPath(
  rawPath: string,
  context: WorkspaceToolContext,
  options: NotebookToolOptions
): string {
  const optionCwd = typeof options.cwd === "function" ? options.cwd() : options.cwd
  const effectiveCwd = (
    optionCwd !== undefined && optionCwd.trim().length > 0 ? optionCwd : context.cwd
  )?.trim()
  const baseDir = effectiveCwd && effectiveCwd.length > 0 ? effectiveCwd : process.cwd()

  const trimmed = rawPath.trim()
  if (trimmed.length === 0) {
    throw new Error("Notebook path must be a non-empty string.")
  }
  const expanded = expandNotebookHomePrefix(trimmed)
  const rawResolved = path.isAbsolute(expanded)
    ? path.resolve(expanded)
    : path.resolve(baseDir, expanded)
  const canonicalCandidate = canonicalizeNotebookPath(rawResolved)

  const shouldConfine =
    options.confineToRoot ??
    (context.confineWorkspace === true || Boolean(effectiveCwd && effectiveCwd.length > 0))

  if (shouldConfine) {
    const canonicalRoots: Array<string> = []
    if (effectiveCwd && effectiveCwd.length > 0) {
      canonicalRoots.push(canonicalizeNotebookPath(effectiveCwd))
    }
    const rawAllowedRoots =
      typeof options.allowedRoots === "function" ? options.allowedRoots() : options.allowedRoots
    for (const rawRoot of rawAllowedRoots ?? []) {
      const trimmedRoot = rawRoot.trim()
      if (trimmedRoot.length === 0) continue
      const expandedRoot = expandNotebookHomePrefix(trimmedRoot)
      const absRoot = path.isAbsolute(expandedRoot)
        ? path.resolve(expandedRoot)
        : path.resolve(baseDir, expandedRoot)
      canonicalRoots.push(canonicalizeNotebookPath(absRoot))
    }
    const permitted =
      canonicalRoots.length > 0 &&
      canonicalRoots.some((root) => isWithinCanonicalRoot(canonicalCandidate, root))
    if (!permitted) {
      throw new Error(
        `Notebook path escapes allowed workspace root(s): ${rawPath}`
      )
    }
  }

  return canonicalCandidate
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

const NotebookEditModeSchema = Schema.Literals(["replace", "insert", "delete"])
const NotebookEditCellTypeSchema = Schema.Literals(["code", "markdown"])

const NotebookEditArgsSchema = Schema.Struct({
  notebook_path: Schema.optionalKey(Schema.NonEmptyString),
  notebookPath: Schema.optionalKey(Schema.NonEmptyString),
  path: Schema.optionalKey(Schema.NonEmptyString),
  cell_id: Schema.optionalKey(Schema.String),
  cellId: Schema.optionalKey(Schema.String),
  cell_number: Schema.optionalKey(Schema.Number),
  cellNumber: Schema.optionalKey(Schema.Number),
  cell_index: Schema.optionalKey(Schema.Number),
  cell_type: Schema.optionalKey(NotebookEditCellTypeSchema),
  cellType: Schema.optionalKey(NotebookEditCellTypeSchema),
  edit_mode: Schema.optionalKey(NotebookEditModeSchema),
  editMode: Schema.optionalKey(NotebookEditModeSchema),
  new_source: Schema.optionalKey(Schema.String),
  newSource: Schema.optionalKey(Schema.String)
})
const NotebookEditArgsJson = Schema.fromJsonString(NotebookEditArgsSchema)

export function createNotebookReadTool(options: NotebookToolOptions = {}): WorkspaceTool {
  return {
    name: NOTEBOOK_READ_TOOL_NAME,
    description:
      "Read a Jupyter notebook (`.ipynb`) and return its formatted markdown, code cells, cell IDs, execution counts, and outputs (summarizing large binary image blobs).",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        notebook_path: {
          type: "string",
          description: "Path to the `.ipynb` notebook file (relative to workspace or absolute)."
        },
        cell_start: {
          type: "integer",
          description: "Optional 0-based inclusive start cell index."
        },
        cell_end: {
          type: "integer",
          description: "Optional 0-based exclusive end cell index."
        },
        include_outputs: {
          type: "boolean",
          description: "Include cell execution outputs (default: true)."
        }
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
      const decoded = Schema.decodeUnknownOption(NotebookReadArgsSchema)(input)
      if (Option.isNone(decoded)) {
        return { ok: false, error: "Invalid `notebook_read` arguments: `notebook_path` is required." }
      }
      const p = decoded.value.notebook_path ?? decoded.value.notebookPath ?? decoded.value.path
      if (!p) {
        return { ok: false, error: "Invalid `notebook_read` arguments: `notebook_path` is required." }
      }
      return { ok: true }
    },
    summarizeArgs: (rawArgs) => {
      const decoded = Schema.decodeOption(NotebookReadArgsJson)(rawArgs.trim() || "{}")
      if (Option.isNone(decoded)) return ""
      return decoded.value.notebook_path ?? decoded.value.notebookPath ?? decoded.value.path ?? ""
    },
    executeRaw: (rawArgs, context): Effect.Effect<WorkspaceToolOutput> =>
      Effect.sync(() => {
        const decoded = Schema.decodeOption(NotebookReadArgsJson)(rawArgs.trim() || "{}")
        if (Option.isNone(decoded)) {
          return {
            ok: false,
            preview: "invalid arguments",
            content: "Invalid `notebook_read` arguments. Required: `notebook_path`."
          }
        }
        const args = decoded.value
        const rawPath = args.notebook_path ?? args.notebookPath ?? args.path
        if (!rawPath) {
          return {
            ok: false,
            preview: "missing notebook_path",
            content: "Invalid `notebook_read` arguments: `notebook_path` is required."
          }
        }
        try {
          const resolved = resolveNotebookToolPath(rawPath, context, options)
          const result = readNotebookFile(resolved, {
            cellStart: args.cell_start,
            cellEnd: args.cell_end,
            includeOutputs: args.include_outputs
          })
          const fileStateCache = options.fileStateCache ?? context.fileStateCache
          if (fileStateCache) {
            try {
              const stat = fs.statSync(resolved)
              const rawBuf = fs.readFileSync(resolved)
              fileStateCache.recordRead({
                path: resolved,
                mtimeMs: stat.mtimeMs,
                size: stat.size,
                offset: args.cell_start,
                limit:
                  args.cell_start !== undefined && args.cell_end !== undefined
                    ? Math.max(0, args.cell_end - args.cell_start)
                    : undefined,
                isPartialView: args.cell_start !== undefined || args.cell_end !== undefined,
                contentHash: crypto.createHash("sha256").update(rawBuf).digest("hex"),
                byteLength: rawBuf.byteLength
              })
            } catch {
              // ignore cache recording failures
            }
          }
          return {
            ok: true,
            preview: `${path.basename(resolved)} (${result.summary.cellCount} cells)`,
            content: result.formatted
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          return {
            ok: false,
            preview: message.slice(0, 80),
            content: `Failed to read notebook: ${message}`
          }
        }
      })
  }
}

export function createNotebookEditTool(options: NotebookToolOptions = {}): WorkspaceTool {
  return {
    name: NOTEBOOK_EDIT_TOOL_NAME,
    description:
      "Edit a Jupyter notebook (`.ipynb`) cell safely by `cell_id` or 0-based `cell_number`: `replace` cell source/type, `insert` a new `code` or `markdown` cell, or `delete` an existing cell while preserving valid nbformat JSON.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        notebook_path: {
          type: "string",
          description: "Path to the `.ipynb` notebook file to edit."
        },
        edit_mode: {
          type: "string",
          enum: ["replace", "insert", "delete"],
          description: "Edit operation: 'replace' (default), 'insert', or 'delete'."
        },
        cell_id: {
          type: "string",
          description:
            "Target cell ID. For 'insert', inserts immediately after this cell ID (or at index 0 if omitted)."
        },
        cell_number: {
          type: "integer",
          description: "Target 0-based cell index (alternative to `cell_id`)."
        },
        cell_type: {
          type: "string",
          enum: ["code", "markdown"],
          description: "Cell type ('code' or 'markdown'). Required/default 'code' for insert; optional to convert cell type on replace."
        },
        new_source: {
          type: "string",
          description: "New cell source text (required for 'replace' and 'insert')."
        }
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
      const decoded = Schema.decodeUnknownOption(NotebookEditArgsSchema)(input)
      if (Option.isNone(decoded)) {
        return { ok: false, error: "Invalid `notebook_edit` arguments." }
      }
      const args = decoded.value
      const rawPath = args.notebook_path ?? args.notebookPath ?? args.path
      if (!rawPath) {
        return { ok: false, error: "Invalid `notebook_edit` arguments: `notebook_path` is required." }
      }
      const mode = args.edit_mode ?? args.editMode ?? "replace"
      const newSource = args.new_source ?? args.newSource
      if (mode !== "delete" && newSource === undefined) {
        return {
          ok: false,
          error: `Invalid \`notebook_edit\` arguments: \`new_source\` is required for edit_mode="${mode}".`
        }
      }
      return { ok: true }
    },
    summarizeArgs: (rawArgs) => {
      const decoded = Schema.decodeOption(NotebookEditArgsJson)(rawArgs.trim() || "{}")
      if (Option.isNone(decoded)) return ""
      const args = decoded.value
      const p = args.notebook_path ?? args.notebookPath ?? args.path ?? ""
      const mode = args.edit_mode ?? args.editMode ?? "replace"
      const target =
        args.cell_id ??
        args.cellId ??
        (args.cell_number !== undefined
          ? `#${args.cell_number}`
          : args.cellNumber !== undefined
            ? `#${args.cellNumber}`
            : args.cell_index !== undefined
              ? `#${args.cell_index}`
              : "")
      return `${mode} ${path.basename(p)}${target ? `@${target}` : ""}`
    },
    executeRaw: (rawArgs, context): Effect.Effect<WorkspaceToolOutput> =>
      Effect.sync(() => {
        const decoded = Schema.decodeOption(NotebookEditArgsJson)(rawArgs.trim() || "{}")
        if (Option.isNone(decoded)) {
          return {
            ok: false,
            preview: "invalid arguments",
            content: "Invalid `notebook_edit` arguments. Required: `notebook_path`."
          }
        }
        const args = decoded.value
        const rawPath = args.notebook_path ?? args.notebookPath ?? args.path
        if (!rawPath) {
          return {
            ok: false,
            preview: "missing notebook_path",
            content: "Invalid `notebook_edit` arguments: `notebook_path` is required."
          }
        }
        try {
          const resolved = resolveNotebookToolPath(rawPath, context, options)
          const fileStateCache = options.fileStateCache ?? context.fileStateCache
          if (fileStateCache && fs.existsSync(resolved)) {
            const existingStat = fs.statSync(resolved)
            if (!existingStat.isFile()) {
              return {
                ok: false,
                preview: "not a file",
                content: `Error: '${rawPath}' is not a regular notebook file.`
              }
            }
            const existingBuf = fs.readFileSync(resolved)
            const freshness = fileStateCache.checkFreshness(resolved, existingStat, existingBuf)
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
          const outcome = applyNotebookEdit(resolved, {
            editMode: args.edit_mode ?? args.editMode ?? "replace",
            cellId: args.cell_id ?? args.cellId,
            cellNumber: args.cell_number ?? args.cellNumber ?? args.cell_index,
            cellType: args.cell_type ?? args.cellType,
            newSource: args.new_source ?? args.newSource
          })
          if (fileStateCache) {
            try {
              const stat = fs.statSync(resolved)
              const updatedBuf = fs.readFileSync(resolved)
              fileStateCache.recordWrite({
                path: resolved,
                mtimeMs: stat.mtimeMs,
                size: stat.size,
                contentHash: crypto.createHash("sha256").update(updatedBuf).digest("hex"),
                byteLength: updatedBuf.byteLength,
                lastOp: "edit"
              })
            } catch {
              // ignore cache update error
            }
          }
          const idTag = outcome.cellId ? ` (${outcome.cellId})` : ""
          return {
            ok: true,
            mutated: true,
            preview: `${outcome.editMode} cell ${outcome.targetIndex}${idTag} in ${path.basename(resolved)}`,
            content: JSON.stringify(
              {
                ok: true,
                notebookPath: resolved,
                editMode: outcome.editMode,
                cellIndex: outcome.targetIndex,
                ...(outcome.cellId ? { cellId: outcome.cellId } : {}),
                cellType: outcome.cellType,
                cellCountBefore: outcome.cellCountBefore,
                cellCountAfter: outcome.cellCountAfter
              },
              null,
              2
            )
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          return {
            ok: false,
            preview: message.slice(0, 80),
            content: JSON.stringify({ ok: false, error: message }, null, 2)
          }
        }
      })
  }
}

export function createNotebookTools(
  options: NotebookToolOptions = {}
): ReadonlyArray<WorkspaceTool> {
  return [createNotebookReadTool(options), createNotebookEditTool(options)]
}
