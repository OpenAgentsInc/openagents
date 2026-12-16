/**
 * Layer 2 — IDE Context Attachments & Deduplicating Delta Formatter (`R2-25` / `S6-43`).
 *
 * Formats active IDE editor state and live LSP/IDE diagnostics deltas into clean,
 * bounded XML attachment blocks for turn-start injection:
 * - `<ide_selection>` — active file, 1-based line/column range, and selected snippet
 * - `<ide_opened_file>` — active opened file (when no selection is active) and open tabs
 * - `<ide_diagnostics>` — incremental diagnostics delta (newly added & resolved items)
 *
 * Deduplicates across consecutive turns via SHA-256 signatures and per-file
 * diagnostic snapshots so unchanged selections, opened files, and diagnostics are
 * never repeated redundantly.
 */
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import type {
  IdeBridgeClient,
  IdeDiagnosticItem,
  IdeDiagnosticSeverity,
  IdeFileDiagnostics,
  IdeOpenEditor,
  IdeSelection
} from "./ideBridgeClient.ts"

export const DEFAULT_MAX_SELECTION_CHARS = 4_000
export const DEFAULT_MAX_DIAGNOSTICS_PER_FILE = 15
export const DEFAULT_MAX_TOTAL_DIAGNOSTICS = 40
export const DEFAULT_MAX_DIAGNOSTICS_CHARS = 4_000
export const DEFAULT_MAX_OPEN_TABS = 10

export type IdeAttachmentKind = "ide_selection" | "ide_opened_file" | "ide_diagnostics"

export interface IdeContextAttachment {
  readonly kind: IdeAttachmentKind
  readonly priority: "high" | "medium" | "low"
  readonly summary: string
  readonly content: string
  readonly metadata?: Readonly<Record<string, string | number | boolean>> | undefined
}

export interface IdeDiagnosticEntryWithFile {
  readonly filePath: string
  readonly displayPath: string
  readonly item: IdeDiagnosticItem
  readonly key: string
}

export interface IdeDiagnosticsDelta {
  readonly added: ReadonlyArray<IdeDiagnosticEntryWithFile>
  readonly resolved: ReadonlyArray<IdeDiagnosticEntryWithFile>
  readonly unchangedCount: number
  readonly totalActive: number
}

export interface IdeAttachmentState {
  lastSelectionSignature: string | undefined
  lastOpenedFileSignature: string | undefined
  /** Maps canonical file path -> map of diagnostic key -> diagnostic entry. */
  readonly lastDiagnosticsByFile: Map<string, Map<string, IdeDiagnosticEntryWithFile>>
}

export interface BuildIdeAttachmentsInput {
  readonly cwd?: string | undefined
  readonly ideName?: string | undefined
  readonly selection?: IdeSelection | null | undefined
  readonly openEditors?: ReadonlyArray<IdeOpenEditor> | undefined
  readonly diagnostics?: ReadonlyArray<IdeFileDiagnostics> | undefined
  /** Minimum diagnostic severity to include. Default: `"warning"` (errors + warnings). */
  readonly minSeverity?: IdeDiagnosticSeverity | undefined
  readonly maxSelectionChars?: number | undefined
  readonly maxDiagnosticsPerFile?: number | undefined
  readonly maxTotalDiagnostics?: number | undefined
  readonly maxDiagnosticsChars?: number | undefined
  readonly maxOpenTabs?: number | undefined
  /** Include non-active open editor tabs list inside `<ide_opened_file>`. Default: `true`. */
  readonly includeOpenTabs?: boolean | undefined
}

export interface BuildIdeAttachmentsResult {
  readonly attachments: ReadonlyArray<IdeContextAttachment>
  readonly formattedBlock: string
  readonly diagnosticsDelta: IdeDiagnosticsDelta
}

const SEVERITY_RANK: Readonly<Record<IdeDiagnosticSeverity, number>> = {
  error: 4,
  warning: 3,
  info: 2,
  hint: 1
}

export function createIdeAttachmentState(): IdeAttachmentState {
  return {
    lastSelectionSignature: undefined,
    lastOpenedFileSignature: undefined,
    lastDiagnosticsByFile: new Map()
  }
}

export function resetIdeAttachmentState(state: IdeAttachmentState): void {
  state.lastSelectionSignature = undefined
  state.lastOpenedFileSignature = undefined
  state.lastDiagnosticsByFile.clear()
}

export function cloneIdeAttachmentState(state: IdeAttachmentState): IdeAttachmentState {
  const clonedDiag = new Map<string, Map<string, IdeDiagnosticEntryWithFile>>()
  for (const [file, entries] of state.lastDiagnosticsByFile.entries()) {
    clonedDiag.set(file, new Map(entries))
  }
  return {
    lastSelectionSignature: state.lastSelectionSignature,
    lastOpenedFileSignature: state.lastOpenedFileSignature,
    lastDiagnosticsByFile: clonedDiag
  }
}

function sha256(text: string): string {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex")
}

function toDisplayPath(filePath: string, cwd: string | undefined): string {
  if (!cwd || !path.isAbsolute(filePath)) return filePath
  let normCwd = path.resolve(cwd)
  let normFile = path.resolve(filePath)
  try {
    normCwd = fs.realpathSync(normCwd)
  } catch {
    // Keep resolved path
  }
  try {
    normFile = fs.realpathSync(normFile)
  } catch {
    // Keep resolved path
  }
  const rel = path.relative(normCwd, normFile)
  if (rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel)) {
    return rel
  }
  return filePath
}

function clipBoundedText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  const head = Math.max(80, Math.floor(maxChars * 0.6))
  const tail = Math.max(60, maxChars - head - 40)
  const omitted = text.length - head - tail
  return `${text.slice(0, head)}\n…[trimmed ${omitted} chars]…\n${text.slice(-tail)}`
}

function escapeClosingTag(text: string, tagName: string): string {
  const re = new RegExp(`</${tagName}>`, "gi")
  return text.replace(re, `<\\/${tagName}>`)
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
}

function diagnosticKey(filePath: string, item: IdeDiagnosticItem): string {
  return [
    filePath,
    item.severity,
    String(item.line),
    String(item.character),
    item.source ?? "",
    item.code ?? "",
    item.message
  ].join("|")
}

function meetsSeverityThreshold(
  severity: IdeDiagnosticSeverity,
  minSeverity: IdeDiagnosticSeverity
): boolean {
  return SEVERITY_RANK[severity] >= SEVERITY_RANK[minSeverity]
}

/**
 * Format a single `<ide_selection>` block from an `IdeSelection`.
 */
export function formatIdeSelectionBlock(
  selection: IdeSelection,
  options?: {
    readonly cwd?: string | undefined
    readonly ideName?: string | undefined
    readonly maxChars?: number | undefined
  }
): string {
  const displayPath = toDisplayPath(selection.filePath, options?.cwd)
  const maxChars = Math.max(200, options?.maxChars ?? DEFAULT_MAX_SELECTION_CHARS)
  const attrs: Array<string> = [`file="${escapeXmlAttr(displayPath)}"`]
  if (selection.range) {
    const { start, end } = selection.range
    if (start.line === end.line) {
      attrs.push(`lines="${start.line}"`)
    } else {
      attrs.push(`lines="${start.line}-${end.line}"`)
    }
    attrs.push(`cols="${start.character}-${end.character}"`)
  }
  if (selection.languageId) {
    attrs.push(`language="${escapeXmlAttr(selection.languageId)}"`)
  }
  if (options?.ideName) {
    attrs.push(`ide="${escapeXmlAttr(options.ideName)}"`)
  }

  const clipped = clipBoundedText(selection.text, maxChars)
  const safeBody = escapeClosingTag(clipped, "ide_selection")
  return `<ide_selection ${attrs.join(" ")}>\n${safeBody}\n</ide_selection>`
}

/**
 * Format a single `<ide_opened_file>` block for the active file and optional open tabs.
 */
export function formatIdeOpenedFileBlock(
  activeFilePath: string,
  options?: {
    readonly cwd?: string | undefined
    readonly ideName?: string | undefined
    readonly cursorLine?: number | undefined
    readonly openEditors?: ReadonlyArray<IdeOpenEditor> | undefined
    readonly includeOpenTabs?: boolean | undefined
    readonly maxOpenTabs?: number | undefined
  }
): string {
  const displayPath = toDisplayPath(activeFilePath, options?.cwd)
  const attrs: Array<string> = [`file="${escapeXmlAttr(displayPath)}"`]
  if (options?.cursorLine !== undefined && options.cursorLine >= 1) {
    attrs.push(`line="${options.cursorLine}"`)
  }
  if (options?.ideName) {
    attrs.push(`ide="${escapeXmlAttr(options.ideName)}"`)
  }

  const lines: Array<string> = [`Active editor file: ${displayPath}`]

  if (options?.includeOpenTabs !== false && options?.openEditors && options.openEditors.length > 0) {
    const maxTabs = Math.max(1, options.maxOpenTabs ?? DEFAULT_MAX_OPEN_TABS)
    const otherTabs = options.openEditors
      .map((ed) => ({
        display: toDisplayPath(ed.filePath, options.cwd),
        isDirty: ed.isDirty,
        isActive: ed.isActive
      }))
      .filter((ed) => ed.display !== displayPath)
    if (otherTabs.length > 0) {
      const shown = otherTabs
        .slice(0, maxTabs)
        .map((tab) => (tab.isDirty ? `${tab.display} (modified)` : tab.display))
      const suffix =
        otherTabs.length > maxTabs ? ` (+${otherTabs.length - maxTabs} more)` : ""
      lines.push(`Other open tabs: ${shown.join(", ")}${suffix}`)
    }
  }

  const body = escapeClosingTag(lines.join("\n"), "ide_opened_file")
  return `<ide_opened_file ${attrs.join(" ")}>\n${body}\n</ide_opened_file>`
}

/**
 * Format an `<ide_diagnostics>` block from a computed diagnostics delta.
 */
export function formatIdeDiagnosticsBlock(
  delta: IdeDiagnosticsDelta,
  options?: {
    readonly ideName?: string | undefined
    readonly maxDiagnosticsPerFile?: number | undefined
    readonly maxTotalDiagnostics?: number | undefined
    readonly maxChars?: number | undefined
  }
): string {
  const maxPerFile = Math.max(1, options?.maxDiagnosticsPerFile ?? DEFAULT_MAX_DIAGNOSTICS_PER_FILE)
  const maxTotal = Math.max(1, options?.maxTotalDiagnostics ?? DEFAULT_MAX_TOTAL_DIAGNOSTICS)
  const maxChars = Math.max(256, options?.maxChars ?? DEFAULT_MAX_DIAGNOSTICS_CHARS)

  const attrs: Array<string> = [
    `added="${delta.added.length}"`,
    `resolved="${delta.resolved.length}"`,
    `active="${delta.totalActive}"`
  ]
  if (options?.ideName) {
    attrs.push(`ide="${escapeXmlAttr(options.ideName)}"`)
  }

  const lines: Array<string> = []

  if (delta.added.length > 0) {
    const byFile = new Map<string, Array<IdeDiagnosticEntryWithFile>>()
    for (const entry of delta.added) {
      const list = byFile.get(entry.displayPath) ?? []
      list.push(entry)
      byFile.set(entry.displayPath, list)
    }

    let emitted = 0
    for (const [displayPath, items] of byFile.entries()) {
      if (emitted >= maxTotal) break
      // Sort errors first, then line/col
      const sorted = [...items].sort(
        (a, b) =>
          SEVERITY_RANK[b.item.severity] - SEVERITY_RANK[a.item.severity] ||
          a.item.line - b.item.line ||
          a.item.character - b.item.character
      )
      const budget = Math.min(maxPerFile, maxTotal - emitted)
      lines.push(`${displayPath}:`)
      for (const entry of sorted.slice(0, budget)) {
        const { item } = entry
        const sourceTag =
          item.source || item.code
            ? ` [${[item.source, item.code].filter(Boolean).join(":")}]`
            : ""
        lines.push(
          `  - [${item.severity}] line ${item.line}:${item.character}${sourceTag}: ${item.message}`
        )
        emitted += 1
      }
      if (sorted.length > budget) {
        lines.push(`  - … (+${sorted.length - budget} more in ${displayPath})`)
      }
    }
    if (delta.added.length > emitted) {
      lines.push(`… (+${delta.added.length - emitted} additional diagnostics omitted)`)
    }
  }

  if (delta.resolved.length > 0) {
    const resolvedCounts = new Map<string, number>()
    for (const entry of delta.resolved) {
      resolvedCounts.set(entry.displayPath, (resolvedCounts.get(entry.displayPath) ?? 0) + 1)
    }
    const summaryParts = [...resolvedCounts.entries()].map(
      ([file, count]) => `${file} (${count})`
    )
    lines.push(`Resolved diagnostics: ${summaryParts.join(", ")}`)
  }

  const body = escapeClosingTag(clipBoundedText(lines.join("\n"), maxChars), "ide_diagnostics")
  return `<ide_diagnostics ${attrs.join(" ")}>\n${body}\n</ide_diagnostics>`
}

/**
 * Compute deduplicated IDE turn-start context attachments and mutate `state`
 * with the newly observed selection, opened file, and diagnostics snapshots.
 */
export function buildIdeTurnAttachments(
  state: IdeAttachmentState,
  input: BuildIdeAttachmentsInput
): BuildIdeAttachmentsResult {
  const attachments: Array<IdeContextAttachment> = []
  const minSeverity: IdeDiagnosticSeverity = input.minSeverity ?? "warning"

  // 1. Selection vs Opened File
  const selection = input.selection ?? null
  const hasSelectedText =
    selection !== null && !selection.isEmpty && selection.text.trim().length > 0

  if (selection && hasSelectedText) {
    const displayPath = toDisplayPath(selection.filePath, input.cwd)
    const selectionSig = sha256(
      JSON.stringify({
        file: selection.filePath,
        range: selection.range ?? null,
        text: selection.text
      })
    )
    if (selectionSig !== state.lastSelectionSignature) {
      state.lastSelectionSignature = selectionSig
      const block = formatIdeSelectionBlock(selection, {
        cwd: input.cwd,
        ideName: input.ideName,
        maxChars: input.maxSelectionChars
      })
      const lineRangeLabel = selection.range
        ? selection.range.start.line === selection.range.end.line
          ? `line ${selection.range.start.line}`
          : `lines ${selection.range.start.line}-${selection.range.end.line}`
        : "selection"
      attachments.push({
        kind: "ide_selection",
        priority: "high",
        summary: `IDE selection in ${displayPath} (${lineRangeLabel})`,
        content: block,
        metadata: {
          filePath: displayPath,
          chars: selection.text.length
        }
      })
    }
  } else {
    // Active file without text selection -> `<ide_opened_file>`
    const activeEditor =
      input.openEditors?.find((ed) => ed.isActive) ??
      (selection?.filePath
        ? {
            filePath: selection.filePath,
            isActive: true,
            isDirty: false
          }
        : undefined)

    if (activeEditor?.filePath) {
      const displayPath = toDisplayPath(activeEditor.filePath, input.cwd)
      const tabPaths =
        input.includeOpenTabs !== false && input.openEditors
          ? input.openEditors.map((e) => `${e.filePath}:${e.isDirty ? "1" : "0"}`).sort()
          : []
      const openedSig = sha256(
        JSON.stringify({
          activeFile: activeEditor.filePath,
          cursorLine: selection?.range?.start.line ?? null,
          tabs: tabPaths
        })
      )
      if (openedSig !== state.lastOpenedFileSignature) {
        state.lastOpenedFileSignature = openedSig
        const block = formatIdeOpenedFileBlock(activeEditor.filePath, {
          cwd: input.cwd,
          ideName: input.ideName,
          cursorLine: selection?.range?.start.line,
          openEditors: input.openEditors,
          includeOpenTabs: input.includeOpenTabs,
          maxOpenTabs: input.maxOpenTabs
        })
        attachments.push({
          kind: "ide_opened_file",
          priority: "low",
          summary: `Active IDE file: ${displayPath}`,
          content: block,
          metadata: {
            filePath: displayPath,
            openTabs: input.openEditors?.length ?? 1
          }
        })
      }
    }
  }

  // 2. Diagnostics Delta
  const added: Array<IdeDiagnosticEntryWithFile> = []
  const resolved: Array<IdeDiagnosticEntryWithFile> = []
  let unchangedCount = 0
  let totalActive = 0

  if (input.diagnostics !== undefined) {
    const nextByFile = new Map<string, Map<string, IdeDiagnosticEntryWithFile>>()

    for (const fileBucket of input.diagnostics) {
      const normFile = fileBucket.filePath
      const displayPath = toDisplayPath(normFile, input.cwd)
      let fileMap = nextByFile.get(normFile)
      for (const item of fileBucket.diagnostics) {
        if (!meetsSeverityThreshold(item.severity, minSeverity)) continue
        if (!fileMap) {
          fileMap = new Map()
          nextByFile.set(normFile, fileMap)
        }
        const key = diagnosticKey(normFile, item)
        if (!fileMap.has(key)) {
          fileMap.set(key, {
            filePath: normFile,
            displayPath,
            item,
            key
          })
          totalActive += 1
        }
      }
    }

    // Compare next against previous snapshot
    for (const [filePath, nextMap] of nextByFile.entries()) {
      const prevMap = state.lastDiagnosticsByFile.get(filePath)
      for (const [key, entry] of nextMap.entries()) {
        if (prevMap?.has(key)) {
          unchangedCount += 1
        } else {
          added.push(entry)
        }
      }
    }

    for (const [filePath, prevMap] of state.lastDiagnosticsByFile.entries()) {
      const nextMap = nextByFile.get(filePath)
      for (const [key, entry] of prevMap.entries()) {
        if (!nextMap?.has(key)) {
          resolved.push(entry)
        }
      }
    }

    // Replace snapshot atomically
    state.lastDiagnosticsByFile.clear()
    for (const [filePath, nextMap] of nextByFile.entries()) {
      state.lastDiagnosticsByFile.set(filePath, nextMap)
    }

    if (added.length > 0 || resolved.length > 0) {
      const delta: IdeDiagnosticsDelta = {
        added,
        resolved,
        unchangedCount,
        totalActive
      }
      const block = formatIdeDiagnosticsBlock(delta, {
        ideName: input.ideName,
        maxDiagnosticsPerFile: input.maxDiagnosticsPerFile,
        maxTotalDiagnostics: input.maxTotalDiagnostics,
        maxChars: input.maxDiagnosticsChars
      })
      attachments.push({
        kind: "ide_diagnostics",
        priority: added.some((e) => e.item.severity === "error") ? "high" : "medium",
        summary: `IDE diagnostics delta (+${added.length} new, -${resolved.length} resolved, ${totalActive} active)`,
        content: block,
        metadata: {
          added: added.length,
          resolved: resolved.length,
          active: totalActive
        }
      })
    }
  }

  const diagnosticsDelta: IdeDiagnosticsDelta = {
    added,
    resolved,
    unchangedCount,
    totalActive
  }

  return {
    attachments,
    formattedBlock: attachments.map((a) => a.content).join("\n\n"),
    diagnosticsDelta
  }
}

export interface IdeContextTrackerOptions {
  readonly cwd?: string | undefined
  readonly ideName?: string | undefined
  readonly minSeverity?: IdeDiagnosticSeverity | undefined
  readonly maxSelectionChars?: number | undefined
  readonly maxDiagnosticsPerFile?: number | undefined
  readonly maxTotalDiagnostics?: number | undefined
  readonly maxDiagnosticsChars?: number | undefined
}

/**
 * Stateful convenience tracker that subscribes to live `IdeBridgeClient` events
 * (`selection_changed`, `diagnostics_changed`) and emits deduplicated turn attachments.
 */
export class IdeContextTracker {
  private readonly state: IdeAttachmentState = createIdeAttachmentState()
  private readonly options: IdeContextTrackerOptions
  private client: IdeBridgeClient | undefined
  private unsubSelection: (() => void) | undefined
  private unsubDiagnostics: (() => void) | undefined
  private cachedSelection: IdeSelection | null = null
  private cachedOpenEditors: ReadonlyArray<IdeOpenEditor> = []
  private cachedDiagnostics: ReadonlyArray<IdeFileDiagnostics> | undefined = undefined

  constructor(options: IdeContextTrackerOptions = {}) {
    this.options = options
  }

  attach(client: IdeBridgeClient): void {
    this.detach()
    this.client = client
    this.cachedSelection = client.getLastSelection()
    const existingDiag = client.getLastDiagnostics()
    this.cachedDiagnostics = existingDiag.length > 0 ? existingDiag : undefined

    this.unsubSelection = client.onSelectionChanged((sel) => {
      this.cachedSelection = sel
    })
    this.unsubDiagnostics = client.onDiagnosticsChanged((diag) => {
      this.cachedDiagnostics = diag
    })
  }

  detach(): void {
    this.unsubSelection?.()
    this.unsubSelection = undefined
    this.unsubDiagnostics?.()
    this.unsubDiagnostics = undefined
    this.client = undefined
  }

  resetDeduplication(): void {
    resetIdeAttachmentState(this.state)
  }

  getState(): IdeAttachmentState {
    return this.state
  }

  /**
   * Collect deduplicated turn-start attachments from the attached `IdeBridgeClient`.
   * When `poll` is true and the client is connected, refreshes selection, open editors,
   * and diagnostics via RPC first (best-effort, tolerating individual RPC errors).
   */
  async collectTurnAttachments(options?: {
    readonly poll?: boolean | undefined
    readonly cwd?: string | undefined
  }): Promise<BuildIdeAttachmentsResult> {
    if (options?.poll && this.client?.isConnected()) {
      const [selRes, editorsRes, diagRes] = await Promise.allSettled([
        this.client.getCurrentSelection(),
        this.client.getOpenEditors(),
        this.client.getDiagnostics()
      ])
      if (selRes.status === "fulfilled") {
        this.cachedSelection = selRes.value
      }
      if (editorsRes.status === "fulfilled") {
        this.cachedOpenEditors = editorsRes.value
      }
      if (diagRes.status === "fulfilled") {
        this.cachedDiagnostics = diagRes.value
      }
    }

    return buildIdeTurnAttachments(this.state, {
      cwd: options?.cwd ?? this.options.cwd,
      ideName: this.options.ideName,
      selection: this.cachedSelection,
      openEditors: this.cachedOpenEditors,
      diagnostics: this.cachedDiagnostics,
      minSeverity: this.options.minSeverity,
      maxSelectionChars: this.options.maxSelectionChars,
      maxDiagnosticsPerFile: this.options.maxDiagnosticsPerFile,
      maxTotalDiagnostics: this.options.maxTotalDiagnostics,
      maxDiagnosticsChars: this.options.maxDiagnosticsChars
    })
  }
}
