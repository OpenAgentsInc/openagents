/**
 * First-party `psionic/oa-notebooks` pure nbformat v4 / v3 notebook parser, formatter,
 * and cell editor (`notebook_read` & `notebook_edit`).
 *
 * Pure module (`0` `node:fs` / `process` / network imports) so both the host bridge and
 * static `skills-guard-v19` checks stay 100% clean.
 */
import crypto from "node:crypto"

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

export function splitSourceToNotebookLines(source: string): ReadonlyArray<string> {
  if (source.length === 0) return []
  const parts = source.split("\n")
  const lines: Array<string> = []
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i]!
    const isLast = i === parts.length - 1
    if (isLast && part.length === 0) continue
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

export function formatNotebookOutput(output: NotebookOutput, maxTextChars = 4_000): string {
  switch (output.output_type) {
    case "stream": {
      const text = stripAnsi(normalizeNotebookSourceToString(output.text)).trimEnd()
      const label = output.name === "stderr" ? "[stderr]" : "[stdout]"
      const clipped =
        text.length > maxTextChars
          ? `${text.slice(0, maxTextChars)}\n… (${cleanLenDelta(text.length, maxTextChars)} chars truncated)`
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
          ? `${body.slice(0, maxTextChars)}\n… (${cleanLenDelta(body.length, maxTextChars)} chars truncated)`
          : body
      return `[error ${ename}]\n${clipped}`
    }
    default:
      return `[${output.output_type}]`
  }
}

function cleanLenDelta(total: number, cap: number): number {
  return Math.max(0, total - cap)
}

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
  options: { readonly maxOutputChars?: number | undefined } = {}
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
      ...(cell.cell_type === "code" ? { executionCount: cell.execution_count ?? null } : {}),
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

export function detectNotebookJsonIndent(raw: string): number {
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

  if (editMode === "insert") return 0
  throw new Error(
    `Either \`cell_id\` or 0-based \`cell_number\` is required for edit_mode="${editMode}".`
  )
}

export function editNotebookCell(
  notebook: JupyterNotebookDocument,
  operation: NotebookEditOperation
): NotebookEditOutcome {
  const editMode: NotebookEditMode = operation.editMode ?? "replace"
  const cells = [...notebook.cells]
  const cellCountBefore = cells.length
  const needsCellId =
    notebook.nbformat > 4 || (notebook.nbformat === 4 && notebook.nbformat_minor >= 5)
  const existingIds = new Set(
    cells
      .map((cell) => cell.id)
      .filter((id): id is string => typeof id === "string" && id.length > 0)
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
