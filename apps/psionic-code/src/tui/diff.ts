/**
 * Layer 7 — Myers O(ND) unified hunk diff engine, `< 0.4` intra-line word diffing,
 * `PersistedToolDiffMetadata` reconstruction, and native `@opentui/core@0.9.18`
 * `DiffRenderable` (`unified` + `width > 120` `split` + 128-line chunked `VirtualPatchDiff`
 * for 3,000+ line patches).
 */
import { execFile } from "node:child_process"
import * as fs from "node:fs"
import * as path from "node:path"
import { promisify } from "node:util"
import {
  BoxRenderable, CliRenderEvents, CodeRenderable, DiffRenderable, LineNumberRenderable, StyledText, TextRenderable,
  bg, bold, dim, fg, underline,
  type CliRenderer, type DiffGutterOptions, type OnHighlightCallback, type Renderable,
  type ScrollBoxRenderable, type SimpleHighlight, type SyntaxStyle, type TextChunk, type TreeSitterClient
} from "@opentui/core"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type { PersistedToolDiffMetadata } from "../chat/transcript.ts"
import { resolvePsionicTreeSitterClient } from "./markdown.ts"
import type { ToolCodePreviewBlock } from "./renderers/renderShared.ts"
import { createPsionicSyntaxStyle, isMonoTheme, type PsionicThemeTokens } from "./theme.ts"

const execFileAsync = promisify(execFile)
const MAX_INLINE_DIFF_LINES = 14
const MAX_INLINE_WRITE_LINES = 10
const MAX_GIT_DIFF_LINES = 10_000
const DEFAULT_MAX_MYERS_EDITS = 2048
const MAX_SOURCE_LOOKUP_BYTES = 2 * 1024 * 1024

export const DEFAULT_DIFF_CONTEXT_LINES = 3
export const WORD_DIFF_MAX_EDIT_RATIO = 0.4
export const VIRTUAL_DIFF_MIN_LINES = 3000
export const VIRTUAL_DIFF_CHUNK_LINES = 128

const EditToolDiffArgsSchema = Schema.fromJsonString(
  Schema.Struct({
    filePath: Schema.optionalKey(Schema.String), file_path: Schema.optionalKey(Schema.String), path: Schema.optionalKey(Schema.String),
    oldString: Schema.optionalKey(Schema.String), old_string: Schema.optionalKey(Schema.String),
    oldContent: Schema.optionalKey(Schema.String), old_content: Schema.optionalKey(Schema.String),
    newString: Schema.optionalKey(Schema.String), new_string: Schema.optionalKey(Schema.String),
    content: Schema.optionalKey(Schema.String),
    startLine: Schema.optionalKey(Schema.Number), start_line: Schema.optionalKey(Schema.Number)
  })
)

export type DiffEditKind = "equal" | "del" | "add"
export interface DiffEditOp<T> { readonly kind: DiffEditKind; readonly value: T; readonly oldIndex?: number | undefined; readonly newIndex?: number | undefined }
export interface WordDiffSegment { readonly text: string; readonly changed: boolean }
export interface WordLevelDiffResult { readonly applied: boolean; readonly editRatio: number; readonly oldSegments: ReadonlyArray<WordDiffSegment>; readonly newSegments: ReadonlyArray<WordDiffSegment> }
export type DiffLanguage = "typescript" | "javascript" | "python" | "rust" | "go" | "json" | "yaml" | "toml" | "bash" | "sql" | "css" | "html" | "markdown" | "c" | "cpp" | "swift" | "coax"
export type SyntaxTokenRole = "plain" | "keyword" | "string" | "comment" | "number" | "type" | "fn" | "property" | "operator" | "punctuation"
export interface SyntaxToken { readonly text: string; readonly role: SyntaxTokenRole }
export interface UnifiedDiffLine { readonly kind: "context" | "add" | "del"; readonly content: string; readonly oldLineNumber?: number | undefined; readonly newLineNumber?: number | undefined; readonly wordSegments?: ReadonlyArray<WordDiffSegment> | undefined }
export interface UnifiedDiffHunk { readonly oldStart: number; readonly oldCount: number; readonly newStart: number; readonly newCount: number; readonly header: string; readonly lines: ReadonlyArray<UnifiedDiffLine> }
export interface UnifiedDiffResult { readonly hunks: ReadonlyArray<UnifiedDiffHunk>; readonly addedLines: number; readonly removedLines: number; readonly summary: string }
export type DiffLineKind = "file" | "hunk" | "add" | "del" | "context"
export interface ClassifiedDiffLine {
  readonly kind: DiffLineKind; readonly text: string; readonly content?: string | undefined
  readonly oldLineNumber?: number | undefined; readonly newLineNumber?: number | undefined
  readonly wordSegments?: ReadonlyArray<WordDiffSegment> | undefined; readonly isHunkSeparator?: boolean | undefined
  readonly filePath?: string | undefined; readonly language?: DiffLanguage | undefined
}
export interface StructuredInlineDiff {
  readonly filePath: string; readonly toolName: "edit" | "write"; readonly language?: DiffLanguage | undefined
  readonly startLine?: number | undefined; readonly addedLines: number; readonly removedLines: number
  readonly summary: string; readonly hunks: ReadonlyArray<UnifiedDiffHunk>; readonly lines: ReadonlyArray<ClassifiedDiffLine>; readonly truncated: boolean
}
export interface InlineDiffOptions {
  readonly maxLines?: number | undefined; readonly contextLines?: number | undefined; readonly maxWordEditRatio?: number | undefined
  readonly startLine?: number | undefined; readonly omitTruncationLine?: boolean | undefined
  readonly cwd?: string | undefined; readonly oldContent?: string | undefined
}
export type DiffViewMode = "unified" | "split"
export interface DiffRenderOptions {
  readonly indentLeft?: number | undefined; readonly showLineNumbers?: boolean | undefined; readonly showSummary?: boolean | undefined
  readonly summary?: string | undefined; readonly addedLines?: number | undefined; readonly removedLines?: number | undefined
  readonly language?: DiffLanguage | undefined; readonly filePath?: string | undefined
  readonly view?: "auto" | DiffViewMode | undefined; readonly viewportWidth?: number | undefined
  readonly scrollBox?: ScrollBoxRenderable | (() => ScrollBoxRenderable | undefined) | undefined
  readonly scrollOffset?: number | undefined; readonly viewportLines?: number | undefined
  readonly syntaxStyle?: SyntaxStyle | undefined; readonly treeSitterClient?: TreeSitterClient | undefined
  readonly omitTruncationFooter?: boolean | undefined
}
export interface DiffGutterLayout { readonly showLineNumbers: boolean; readonly oldColWidth: number; readonly newColWidth: number; readonly gutterWidth: number }
export interface DiffTintPalette { readonly isMono: boolean; readonly isLight: boolean; readonly addLineBg?: string | undefined; readonly addWordBg?: string | undefined; readonly delLineBg?: string | undefined; readonly delWordBg?: string | undefined }
export interface DiffRenderRow {
  readonly kind: DiffLineKind | "summary"; readonly gutterText: string; readonly gutterSelectable: false
  readonly markerText: string; readonly markerSelectable: false; readonly contentText: string
  readonly contentSelectable: boolean; readonly contentStyled: StyledText; readonly lineBg?: string | undefined
  readonly oldLineNumber?: number | undefined; readonly newLineNumber?: number | undefined
  readonly isHunkSeparator?: boolean | undefined; readonly hasWordHighlight?: boolean | undefined
}
export interface DiffRenderPlan { readonly gutterLayout: DiffGutterLayout; readonly summaryRow?: DiffRenderRow | undefined; readonly rows: ReadonlyArray<DiffRenderRow> }
export interface PatchHunk { readonly patch: string; readonly header?: string | undefined; readonly rows?: number | undefined }
export interface AddedPatchChunk { readonly patch: string; readonly lines: ReadonlyArray<string>; readonly rows: number }
export interface VirtualPatchDiffHandle {
  readonly isVirtualized: boolean; readonly view: DiffViewMode; readonly totalRows: number; readonly chunkCount: number
  readonly getMountedDiffNodes: () => ReadonlyArray<DiffRenderable>
  readonly updateViewport: (scrollTop: number, viewportHeight: number) => void
  readonly dispose: () => void
}
export type DiffBlockBoxRenderable = BoxRenderable & { virtualDiff?: VirtualPatchDiffHandle | undefined }

export function computeMyersDiff<T>(
  oldItems: ReadonlyArray<T>,
  newItems: ReadonlyArray<T>,
  options: { readonly equals?: ((a: T, b: T) => boolean) | undefined; readonly maxEdits?: number | undefined } = {}
): ReadonlyArray<DiffEditOp<T>> {
  const equals = options.equals ?? ((a: T, b: T) => a === b)
  const maxEdits = Math.max(16, options.maxEdits ?? DEFAULT_MAX_MYERS_EDITS)
  let prefix = 0
  while (prefix < oldItems.length && prefix < newItems.length && equals(oldItems[prefix]!, newItems[prefix]!)) prefix += 1
  let suffix = 0
  while (suffix < oldItems.length - prefix && suffix < newItems.length - prefix && equals(oldItems[oldItems.length - 1 - suffix]!, newItems[newItems.length - 1 - suffix]!)) suffix += 1

  const ops: Array<DiffEditOp<T>> = []
  for (let i = 0; i < prefix; i += 1) ops.push({ kind: "equal", value: oldItems[i]!, oldIndex: i, newIndex: i })
  const aMid = oldItems.slice(prefix, oldItems.length - suffix)
  const bMid = newItems.slice(prefix, newItems.length - suffix)
  const n = aMid.length, m = bMid.length

  if (n === 0 && m > 0) {
    for (let j = 0; j < m; j += 1) ops.push({ kind: "add", value: bMid[j]!, newIndex: prefix + j })
  } else if (m === 0 && n > 0) {
    for (let i = 0; i < n; i += 1) ops.push({ kind: "del", value: aMid[i]!, oldIndex: prefix + i })
  } else if (n > 0 && m > 0) {
    const maxD = Math.min(n + m, maxEdits), offset = maxD
    const v = new Int32Array(2 * maxD + 1)
    const trace: Array<Int32Array> = []
    let foundD = -1
    for (let d = 0; d <= maxD; d += 1) {
      for (let k = -d; k <= d; k += 2) {
        const down = k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!)
        let x = down ? v[offset + k + 1]! : v[offset + k - 1]! + 1
        let y = x - k
        while (x < n && y < m && equals(aMid[x]!, bMid[y]!)) { x += 1; y += 1 }
        v[offset + k] = x
        if (x >= n && y >= m) { foundD = d; break }
      }
      if (foundD >= 0) break
      trace.push(v.subarray(offset - d, offset + d + 1).slice())
    }
    if (foundD < 0) {
      for (let i = 0; i < n; i += 1) ops.push({ kind: "del", value: aMid[i]!, oldIndex: prefix + i })
      for (let j = 0; j < m; j += 1) ops.push({ kind: "add", value: bMid[j]!, newIndex: prefix + j })
    } else {
      const rev: Array<DiffEditOp<T>> = []
      let x = n, y = m
      for (let step = foundD; step > 0; step -= 1) {
        const prevD = step - 1, slice = trace[prevD]!, k = x - y
        const down = k === -step || (k !== step && slice[k - 1 + prevD]! < slice[k + 1 + prevD]!)
        const prevK = down ? k + 1 : k - 1
        const prevX = slice[prevK + prevD]!, prevY = prevX - prevK
        while (x > prevX && y > prevY) { x -= 1; y -= 1; rev.push({ kind: "equal", value: aMid[x]!, oldIndex: prefix + x, newIndex: prefix + y }) }
        if (down) { y -= 1; rev.push({ kind: "add", value: bMid[y]!, newIndex: prefix + y }) }
        else { x -= 1; rev.push({ kind: "del", value: aMid[x]!, oldIndex: prefix + x }) }
      }
      while (x > 0 && y > 0) { x -= 1; y -= 1; rev.push({ kind: "equal", value: aMid[x]!, oldIndex: prefix + x, newIndex: prefix + y }) }
      rev.reverse()
      for (let idx = 0; idx < rev.length; ) {
        if (rev[idx]!.kind === "equal") { ops.push(rev[idx]!); idx += 1; continue }
        const dels: Array<DiffEditOp<T>> = [], adds: Array<DiffEditOp<T>> = []
        while (idx < rev.length && rev[idx]!.kind !== "equal") {
          if (rev[idx]!.kind === "del") dels.push(rev[idx]!); else adds.push(rev[idx]!)
          idx += 1
        }
        ops.push(...dels, ...adds)
      }
    }
  }
  for (let s = 0; s < suffix; s += 1) {
    const oi = oldItems.length - suffix + s, ni = newItems.length - suffix + s
    ops.push({ kind: "equal", value: oldItems[oi]!, oldIndex: oi, newIndex: ni })
  }
  return ops
}

const WORD_TOKEN_RE = /[A-Za-z0-9_$]+|\s+|[^\sA-Za-z0-9_$]/g
export function tokenizeForWordDiff(line: string): ReadonlyArray<string> {
  return line.length === 0 ? [] : (line.match(WORD_TOKEN_RE) ?? [line])
}

function coalesceWordSegments(raw: ReadonlyArray<WordDiffSegment>): ReadonlyArray<WordDiffSegment> {
  const merged: Array<WordDiffSegment> = []
  for (const seg of raw) {
    if (!seg.text) continue
    const prev = merged[merged.length - 1]
    if (prev && prev.changed === seg.changed) merged[merged.length - 1] = { text: prev.text + seg.text, changed: prev.changed }
    else merged.push(seg)
  }
  return merged
}

export function computeWordLevelDiff(oldLine: string, newLine: string, maxEditRatio: number = WORD_DIFF_MAX_EDIT_RATIO): WordLevelDiffResult {
  const fallbackOld = oldLine.length > 0 ? [{ text: oldLine, changed: false }] : []
  const fallbackNew = newLine.length > 0 ? [{ text: newLine, changed: false }] : []
  if (oldLine === newLine || oldLine.length + newLine.length === 0) return { applied: false, editRatio: 0, oldSegments: fallbackOld, newSegments: fallbackNew }
  const rawOld: Array<WordDiffSegment> = [], rawNew: Array<WordDiffSegment> = []
  let changedChars = 0
  for (const op of computeMyersDiff(tokenizeForWordDiff(oldLine), tokenizeForWordDiff(newLine), { maxEdits: 512 })) {
    if (op.kind === "equal") { rawOld.push({ text: op.value, changed: false }); rawNew.push({ text: op.value, changed: false }) }
    else if (op.kind === "del") { rawOld.push({ text: op.value, changed: true }); changedChars += op.value.length }
    else { rawNew.push({ text: op.value, changed: true }); changedChars += op.value.length }
  }
  const editRatio = changedChars / (oldLine.length + newLine.length)
  const applied = changedChars > 0 && editRatio < maxEditRatio
  return { applied, editRatio, oldSegments: applied ? coalesceWordSegments(rawOld) : fallbackOld, newSegments: applied ? coalesceWordSegments(rawNew) : fallbackNew }
}

function attachPairedWordSegments<T extends { readonly kind: string }>(
  lines: ReadonlyArray<T>,
  getContent: (line: T) => string,
  maxEditRatio: number = WORD_DIFF_MAX_EDIT_RATIO
): Array<T & { readonly wordSegments?: ReadonlyArray<WordDiffSegment> | undefined }> {
  const result: Array<T & { readonly wordSegments?: ReadonlyArray<WordDiffSegment> | undefined }> = lines.map((l) => ({ ...l }))
  for (let idx = 0; idx < result.length; ) {
    if (result[idx]!.kind !== "del") { idx += 1; continue }
    const delStart = idx
    while (idx < result.length && result[idx]!.kind === "del") idx += 1
    const delEnd = idx, addStart = idx
    while (idx < result.length && result[idx]!.kind === "add") idx += 1
    const pairs = Math.min(delEnd - delStart, idx - addStart)
    for (let p = 0; p < pairs; p += 1) {
      const delLine = result[delStart + p]!, addLine = result[addStart + p]!
      const wd = computeWordLevelDiff(getContent(delLine), getContent(addLine), maxEditRatio)
      if (wd.applied) {
        result[delStart + p] = { ...delLine, wordSegments: wd.oldSegments }
        result[addStart + p] = { ...addLine, wordSegments: wd.newSegments }
      }
    }
  }
  return result
}

export function formatDiffSummary(addedLines: number, removedLines: number, options: { readonly alwaysIncludeZero?: boolean | undefined } = {}): string {
  const added = Math.max(0, Math.floor(addedLines)), removed = Math.max(0, Math.floor(removedLines))
  const au = added === 1 ? "line" : "lines", ru = removed === 1 ? "line" : "lines"
  if (options.alwaysIncludeZero || (added > 0 && removed > 0)) return `Added ${added} ${au}, removed ${removed} ${ru}`
  if (added > 0) return `Added ${added} ${au}`
  if (removed > 0) return `Removed ${removed} ${ru}`
  return "No changes"
}

export function buildUnifiedDiffHunks(
  oldLines: ReadonlyArray<string>,
  newLines: ReadonlyArray<string>,
  options: { readonly contextLines?: number | undefined; readonly oldStartLine?: number | undefined; readonly newStartLine?: number | undefined; readonly maxWordEditRatio?: number | undefined } = {}
): UnifiedDiffResult {
  const contextLines = Math.max(0, options.contextLines ?? DEFAULT_DIFF_CONTEXT_LINES)
  const oldBase = Math.max(1, options.oldStartLine ?? 1), newBase = Math.max(1, options.newStartLine ?? 1)
  const maxWordEditRatio = options.maxWordEditRatio ?? WORD_DIFF_MAX_EDIT_RATIO
  const numbered: Array<UnifiedDiffLine> = []
  let oldNum = oldBase, newNum = newBase, addedLines = 0, removedLines = 0
  for (const op of computeMyersDiff(oldLines, newLines)) {
    if (op.kind === "equal") numbered.push({ kind: "context", content: op.value, oldLineNumber: oldNum++, newLineNumber: newNum++ })
    else if (op.kind === "del") { numbered.push({ kind: "del", content: op.value, oldLineNumber: oldNum++ }); removedLines += 1 }
    else { numbered.push({ kind: "add", content: op.value, newLineNumber: newNum++ }); addedLines += 1 }
  }
  const ranges: Array<{ start: number; end: number }> = []
  for (let i = 0; i < numbered.length; i += 1) {
    if (numbered[i]!.kind === "context") continue
    const start = Math.max(0, i - contextLines), end = Math.min(numbered.length - 1, i + contextLines)
    const prev = ranges[ranges.length - 1]
    if (prev && start <= prev.end + 1) prev.end = Math.max(prev.end, end); else ranges.push({ start, end })
  }
  const hunks: Array<UnifiedDiffHunk> = ranges.map((range) => {
    const slice = attachPairedWordSegments(numbered.slice(range.start, range.end + 1), (l) => l.content, maxWordEditRatio)
    let oldCount = 0, newCount = 0, os: number | undefined, ns: number | undefined
    for (const item of slice) {
      if (item.kind !== "add") { if (os === undefined && item.oldLineNumber !== undefined) os = item.oldLineNumber; oldCount += 1 }
      if (item.kind !== "del") { if (ns === undefined && item.newLineNumber !== undefined) ns = item.newLineNumber; newCount += 1 }
    }
    const oldStart = os ?? oldBase, newStart = ns ?? newBase
    return { oldStart, oldCount, newStart, newCount, header: `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`, lines: slice }
  })
  return { hunks, addedLines, removedLines, summary: formatDiffSummary(addedLines, removedLines) }
}

function readExistingSourceFileSafe(filePath: string, cwd?: string): string | undefined {
  if (!filePath?.trim()) return undefined
  try {
    const resolved = path.isAbsolute(filePath) ? filePath : path.resolve(cwd ?? process.cwd(), filePath)
    const stat = fs.statSync(resolved)
    if (!stat.isFile() || stat.size > MAX_SOURCE_LOOKUP_BYTES) return undefined
    const buf = fs.readFileSync(resolved)
    return buf.includes(0) ? undefined : buf.toString("utf8")
  } catch {
    return undefined
  }
}

export function resolveEditStartLineInFile(filePath: string, oldString: string, newString?: string, cwd?: string): number | undefined {
  const rawFile = readExistingSourceFileSafe(filePath, cwd)
  if (rawFile === undefined) return undefined
  const fileLf = rawFile.replace(/\r\n/g, "\n")
  const lineAt = (idx: number): number => {
    let line = 1
    for (let i = 0; i < idx; i += 1) if (fileLf.charCodeAt(i) === 10) line += 1
    return line
  }
  if (oldString.length > 0) {
    const idx = fileLf.indexOf(oldString.replace(/\r\n/g, "\n"))
    if (idx >= 0) return lineAt(idx)
  }
  if (newString && newString.length > 0) {
    const newLf = newString.replace(/\r\n/g, "\n"), firstIdx = fileLf.indexOf(newLf)
    if (firstIdx >= 0 && fileLf.indexOf(newLf, firstIdx + 1) === -1) return lineAt(firstIdx)
  }
  return undefined
}

const EXTENSION_TO_LANGUAGE: Readonly<Record<string, DiffLanguage>> = {
  ts: "typescript", tsx: "typescript", mts: "typescript", cts: "typescript",
  js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript",
  py: "python", pyi: "python", rs: "rust", go: "go", json: "json", jsonc: "json", jsonl: "json",
  yml: "yaml", yaml: "yaml", toml: "toml", sh: "bash", bash: "bash", zsh: "bash", sql: "sql",
  css: "css", scss: "css", html: "html", htm: "html", xml: "html", svg: "html",
  md: "markdown", mdx: "markdown", c: "c", h: "c", cc: "cpp", cpp: "cpp", cxx: "cpp", hpp: "cpp", swift: "swift", coax: "coax"
}

export function detectDiffLanguage(filePath: string | undefined): DiffLanguage | undefined {
  const normalized = filePath?.trim().replace(/^["']|["']$/g, "") ?? ""
  if (!normalized) return undefined
  const lower = (normalized.split(/[\\/]/).pop() ?? normalized).toLowerCase()
  if (lower === "makefile" || lower === "dockerfile") return "bash"
  const dot = lower.lastIndexOf(".")
  return dot >= 0 && dot < lower.length - 1 ? EXTENSION_TO_LANGUAGE[lower.slice(dot + 1)] : undefined
}

const kw = (s: string): ReadonlySet<string> => new Set(s.split(" "))
const LANGUAGE_KEYWORDS: Readonly<Record<string, ReadonlySet<string>>> = {
  ts: kw("as async await break case catch class const continue declare default delete do else enum export extends false finally for from function if implements import in instanceof interface keyof let namespace new null of private protected public readonly return satisfies static super switch this throw true try type typeof undefined var void while yield"),
  py: kw("and as assert async await break class continue def del elif else except False finally for from global if import in is lambda match None nonlocal not or pass raise return True try while with yield"),
  rs: kw("as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while and or not export import var case"),
  go: kw("break case chan const continue default defer else fallthrough false for func go goto if import interface map nil package range return select struct switch true type var"),
  sh: kw("case do done elif else esac export fi for function if in local readonly return select then until while"),
  sql: kw("SELECT FROM WHERE INSERT INTO VALUES UPDATE SET DELETE CREATE TABLE INDEX ALTER DROP JOIN LEFT RIGHT INNER OUTER ON AS AND OR NOT NULL TRUE FALSE ORDER BY GROUP HAVING LIMIT OFFSET DISTINCT UNION PRIMARY KEY"),
  c: kw("auto bool break case catch char class const constexpr continue default delete do double else enum extern false float for goto if inline int long namespace new nullptr private protected public return short signed sizeof static struct switch template this throw true try typedef typename union unsigned using virtual void volatile while"),
  swift: kw("actor as async await break case catch class continue default defer do else enum extension false for func guard if import in init internal is let nil private protocol public repeat return self Self static struct switch throw throws true try typealias var where while"),
  json: kw("true false null")
}
const PRIMITIVE_TYPES = kw("string number boolean bigint symbol unknown never any object void usize isize i8 i16 i32 i64 u8 u16 u32 u64 f32 f64 str int float bool bytes uint int64 uint64 float64 error byte rune")
const KEYWORD_BUCKET: Partial<Record<DiffLanguage, string>> = {
  typescript: "ts", javascript: "ts", python: "py", rust: "rs", coax: "rs", go: "go",
  bash: "sh", sql: "sql", c: "c", cpp: "c", swift: "swift", json: "json", yaml: "json", toml: "json"
}

export function tokenizeLineForSyntax(line: string, language?: DiffLanguage): ReadonlyArray<SyntaxToken> {
  if (!line) return []
  if (!language) return [{ text: line, role: "plain" }]
  if (language === "markdown" && /^\s*(?:#{1,6}\s|```)/.test(line)) {
    return [{ text: line, role: /^\s*#/.test(line) ? "keyword" : "comment" }]
  }
  const keywords = KEYWORD_BUCKET[language] ? LANGUAGE_KEYWORDS[KEYWORD_BUCKET[language]!] : undefined
  const hashComment = language === "python" || language === "bash" || language === "yaml" || language === "toml"
  const slashComment = !hashComment && language !== "sql" && language !== "html" && language !== "markdown"
  const tokens: Array<SyntaxToken> = []
  const push = (text: string, role: SyntaxTokenRole): void => {
    if (!text) return
    const prev = tokens[tokens.length - 1]
    if (prev && prev.role === role) tokens[tokens.length - 1] = { text: prev.text + text, role }
    else tokens.push({ text, role })
  }
  for (let i = 0, len = line.length; i < len; ) {
    const ch = line[i]!
    if (ch === " " || ch === "\t") {
      let end = i + 1
      while (end < len && (line[end] === " " || line[end] === "\t")) end += 1
      push(line.slice(i, end), "plain"); i = end; continue
    }
    if ((slashComment && ch === "/" && line[i + 1] === "/") || (hashComment && ch === "#") || (language === "sql" && ch === "-" && line[i + 1] === "-")) {
      push(line.slice(i), "comment"); break
    }
    if (slashComment && ch === "/" && line[i + 1] === "*") {
      const closeIdx = line.indexOf("*/", i + 2), end = closeIdx >= 0 ? closeIdx + 2 : len
      push(line.slice(i, end), "comment"); i = end; continue
    }
    if (ch === '"' || ch === "'" || (ch === "`" && (language === "typescript" || language === "javascript" || language === "go" || language === "bash"))) {
      let end = i + 1
      while (end < len) {
        if (line[end] === "\\" && end + 1 < len) { end += 2; continue }
        if (line[end] === ch) { end += 1; break }
        end += 1
      }
      let isJsonProp = false
      if (language === "json" && ch === '"') {
        let look = end
        while (look < len && (line[look] === " " || line[look] === "\t")) look += 1
        isJsonProp = line[look] === ":"
      }
      push(line.slice(i, end), isJsonProp ? "property" : "string"); i = end; continue
    }
    if (ch >= "0" && ch <= "9") {
      let end = i + 1
      while (end < len && /[0-9a-fA-FxXoObB._eE+-]/.test(line[end]!)) {
        if ((line[end] === "+" || line[end] === "-") && line[end - 1] !== "e" && line[end - 1] !== "E") break
        end += 1
      }
      push(line.slice(i, end), "number"); i = end; continue
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let end = i + 1
      while (end < len && /[A-Za-z0-9_$]/.test(line[end]!)) end += 1
      const word = line.slice(i, end), nextChar = line[end]
      let prevNonSpace = ""
      for (let k = tokens.length - 1; k >= 0; k -= 1) { if (tokens[k]!.text.trim()) { prevNonSpace = tokens[k]!.text; break } }
      const role: SyntaxTokenRole = keywords?.has(language === "sql" ? word.toUpperCase() : word) ? "keyword"
        : nextChar === "(" ? "fn"
        : prevNonSpace === "." || ((language === "yaml" || language === "toml" || language === "css") && nextChar === ":") ? "property"
        : PRIMITIVE_TYPES.has(word) || (/^[A-Z][A-Za-z0-9_]*$/.test(word) && word.length > 1) ? "type" : "plain"
      push(word, role); i = end; continue
    }
    if (/[=<>!+\-*/%&|^~?]/.test(ch)) {
      let end = i + 1
      while (end < len && /[=<>!&|+\-*/]/.test(line[end]!) && end - i < 3) end += 1
      push(line.slice(i, end), "operator"); i = end; continue
    }
    push(ch, /[()[\]{}.,;:@]/.test(ch) ? "punctuation" : "plain"); i += 1
  }
  return tokens
}

export function classifyDiffLine(line: string): ClassifiedDiffLine {
  if (line.startsWith("diff --git ") || line.startsWith("+++ ") || line.startsWith("--- ") || line.startsWith("index ")) return { kind: "file", text: line }
  if (line.startsWith("@@")) return { kind: "hunk", text: line }
  if (line.startsWith("+")) return { kind: "add", text: line, content: line.slice(1) }
  if (line.startsWith("-")) return { kind: "del", text: line, content: line.slice(1) }
  return { kind: "context", text: line, content: line.startsWith(" ") ? line.slice(1) : line }
}

function flattenHunksToClassifiedLines(
  hunks: ReadonlyArray<UnifiedDiffHunk>,
  options: { readonly filePath?: string | undefined; readonly language?: DiffLanguage | undefined; readonly maxLines?: number | undefined; readonly omitTruncationLine?: boolean | undefined } = {}
): { readonly lines: ReadonlyArray<ClassifiedDiffLine>; readonly truncated: boolean } {
  const allLines: Array<ClassifiedDiffLine> = []
  const meta = { ...(options.filePath !== undefined ? { filePath: options.filePath } : {}), ...(options.language !== undefined ? { language: options.language } : {}) }
  hunks.forEach((hunk, h) => {
    if (h > 0) allLines.push({ kind: "hunk", text: "...", content: "...", isHunkSeparator: true, ...meta })
    for (const line of hunk.lines) {
      const prefix = line.kind === "add" ? "+ " : line.kind === "del" ? "- " : "  "
      allLines.push({
        kind: line.kind, text: `${prefix}${line.content}`, content: line.content, ...meta,
        ...(line.oldLineNumber !== undefined ? { oldLineNumber: line.oldLineNumber } : {}),
        ...(line.newLineNumber !== undefined ? { newLineNumber: line.newLineNumber } : {}),
        ...(line.wordSegments !== undefined ? { wordSegments: line.wordSegments } : {})
      })
    }
  })
  if (options.maxLines !== undefined && allLines.length > options.maxLines) {
    const sliced = allLines.slice(0, options.maxLines)
    if (!options.omitTruncationLine) {
      const rem = allLines.length - options.maxLines
      const msg = `… (+${rem} more diff ${rem === 1 ? "line" : "lines"})`
      sliced.push({ kind: "context", text: msg, content: msg })
    }
    return { lines: sliced, truncated: true }
  }
  return { lines: allLines, truncated: false }
}

function buildUnifiedStructuredDiff(
  toolName: "edit" | "write", filePath: string, language: DiffLanguage | undefined,
  startLine: number, oldRaw: string, newRaw: string, options: InlineDiffOptions
): StructuredInlineDiff {
  const oldLines = oldRaw.length > 0 ? oldRaw.replace(/\r\n/g, "\n").split("\n") : []
  const newLines = newRaw.length > 0 ? newRaw.replace(/\r\n/g, "\n").split("\n") : []
  const unified = buildUnifiedDiffHunks(oldLines, newLines, {
    contextLines: options.contextLines ?? DEFAULT_DIFF_CONTEXT_LINES,
    oldStartLine: startLine, newStartLine: startLine,
    maxWordEditRatio: options.maxWordEditRatio ?? WORD_DIFF_MAX_EDIT_RATIO
  })
  const flattened = flattenHunksToClassifiedLines(unified.hunks, { filePath, language, maxLines: options.maxLines, omitTruncationLine: options.omitTruncationLine })
  return {
    filePath, toolName, ...(language !== undefined ? { language } : {}), ...(startLine > 1 ? { startLine } : {}),
    addedLines: unified.addedLines, removedLines: unified.removedLines,
    summary: unified.summary, hunks: unified.hunks, lines: flattened.lines, truncated: flattened.truncated
  }
}

export function buildStructuredInlineDiffFromToolArgs(toolName: string, rawArgs: string, options: InlineDiffOptions = {}): StructuredInlineDiff | undefined {
  if (toolName !== "edit" && toolName !== "write") return undefined
  const decoded = Schema.decodeOption(EditToolDiffArgsSchema)(rawArgs.trim() || "{}")
  if (Option.isNone(decoded)) return undefined
  const args = decoded.value
  const filePath = (args.filePath ?? args.file_path ?? args.path ?? "").trim()
  const language = detectDiffLanguage(filePath)
  const rawStart = options.startLine ?? args.startLine ?? args.start_line
  const explicitStart = rawStart !== undefined && Number.isFinite(rawStart) && Math.floor(rawStart) >= 1 ? Math.floor(rawStart) : undefined

  if (toolName === "edit") {
    const oldRaw = args.oldString ?? args.old_string ?? "", newRaw = args.newString ?? args.new_string ?? ""
    if (!oldRaw && !newRaw) return undefined
    const startLine = explicitStart ?? resolveEditStartLineInFile(filePath, oldRaw, newRaw, options.cwd) ?? 1
    return buildUnifiedStructuredDiff("edit", filePath, language, startLine, oldRaw, newRaw, options)
  }

  const startLine = explicitStart ?? 1, writtenRaw = args.content ?? ""
  const explicitOld = options.oldContent ?? args.oldContent ?? args.old_content ?? args.oldString ?? args.old_string
  const diskExisting = explicitOld === undefined && filePath ? readExistingSourceFileSafe(filePath, options.cwd) : undefined
  const oldOverwrite = explicitOld !== undefined ? explicitOld
    : diskExisting !== undefined && diskExisting.replace(/\r\n/g, "\n") !== writtenRaw.replace(/\r\n/g, "\n") ? diskExisting : undefined
  if (oldOverwrite !== undefined) return buildUnifiedStructuredDiff("write", filePath, language, startLine, oldOverwrite, writtenRaw, options)

  const written = writtenRaw.length > 0 ? writtenRaw.split("\n") : []
  if (written.length === 0) return undefined
  const hunk: UnifiedDiffHunk = {
    oldStart: 0, oldCount: 0, newStart: startLine, newCount: written.length,
    header: `@@ -0,0 +${startLine},${written.length} @@`,
    lines: written.map((content, idx) => ({ kind: "add", content, newLineNumber: startLine + idx }))
  }
  const limit = Math.min(written.length, options.maxLines ?? MAX_INLINE_WRITE_LINES)
  const classified: Array<ClassifiedDiffLine> = written.slice(0, limit).map((content, i) => ({
    kind: "add", text: `+ ${content}`, content, newLineNumber: startLine + i, ...(filePath ? { filePath } : {}), ...(language ? { language } : {})
  }))
  const truncated = written.length > limit
  if (truncated && !options.omitTruncationLine) {
    const rem = written.length - limit, msg = `… (+${rem} more ${rem === 1 ? "line" : "lines"} written)`
    classified.push({ kind: "context", text: msg, content: msg })
  }
  return {
    filePath, toolName: "write", ...(language ? { language } : {}), ...(startLine > 1 ? { startLine } : {}),
    addedLines: written.length, removedLines: 0, summary: formatDiffSummary(written.length, 0), hunks: [hunk], lines: classified, truncated
  }
}

export function buildInlineDiffFromToolArgs(toolName: string, rawArgs: string, maxLines: number = MAX_INLINE_DIFF_LINES): ReadonlyArray<ClassifiedDiffLine> {
  const effectiveMax = toolName === "write" && maxLines === MAX_INLINE_DIFF_LINES ? Math.min(MAX_INLINE_WRITE_LINES, maxLines) : maxLines
  return buildStructuredInlineDiffFromToolArgs(toolName, rawArgs, { maxLines: effectiveMax })?.lines ?? []
}

export function buildInlineDiffFromPersistedDiff(persisted: PersistedToolDiffMetadata, options: InlineDiffOptions = {}): StructuredInlineDiff {
  const language = detectDiffLanguage(persisted.filePath)
  const maxWordEditRatio = options.maxWordEditRatio ?? WORD_DIFF_MAX_EDIT_RATIO
  const norm = (v: number | undefined): number | undefined => (v !== undefined && Number.isFinite(v) && Math.floor(v) >= 1 ? Math.floor(v) : undefined)
  const persistedBase = norm(persisted.startLine), optionBase = norm(options.startLine)
  const effectiveStartLine = optionBase ?? persistedBase ?? 1
  const firstHunk = persisted.hunks[0]
  let lineOffset = 0
  if (firstHunk) {
    if (optionBase !== undefined) {
      const actualBase = persistedBase !== undefined && (firstHunk.oldStart >= persistedBase || firstHunk.newStart >= persistedBase) ? persistedBase : 1
      lineOffset = optionBase - actualBase
    } else if (persistedBase !== undefined && persistedBase > 1 && firstHunk.oldStart < persistedBase && firstHunk.newStart < persistedBase) {
      lineOffset = persistedBase - 1
    }
  }
  const hydratedHunks: Array<UnifiedDiffHunk> = persisted.hunks.map((hunk) => {
    const oldStart = hunk.oldCount === 0 && hunk.oldStart === 0 ? 0 : Math.max(1, hunk.oldStart + lineOffset)
    const newStart = Math.max(1, hunk.newStart + lineOffset)
    let oldCursor = Math.max(1, oldStart), newCursor = newStart
    const numbered: Array<UnifiedDiffLine> = hunk.lines.map((line) => {
      if (line.kind === "context") {
        const o = line.oldLineNumber !== undefined ? line.oldLineNumber + lineOffset : oldCursor
        const n = line.newLineNumber !== undefined ? line.newLineNumber + lineOffset : newCursor
        oldCursor = o + 1; newCursor = n + 1
        return { kind: "context" as const, content: line.content, oldLineNumber: o, newLineNumber: n }
      }
      if (line.kind === "del") {
        const o = line.oldLineNumber !== undefined ? line.oldLineNumber + lineOffset : oldCursor
        oldCursor = o + 1
        return { kind: "del" as const, content: line.content, oldLineNumber: o }
      }
      const n = line.newLineNumber !== undefined ? line.newLineNumber + lineOffset : newCursor
      newCursor = n + 1
      return { kind: "add" as const, content: line.content, newLineNumber: n }
    })
    return {
      oldStart, oldCount: hunk.oldCount, newStart, newCount: hunk.newCount,
      header: lineOffset !== 0 ? `@@ -${oldStart},${hunk.oldCount} +${newStart},${hunk.newCount} @@` : hunk.header,
      lines: attachPairedWordSegments(numbered, (l) => l.content, maxWordEditRatio)
    }
  })
  const flattened = flattenHunksToClassifiedLines(hydratedHunks, { filePath: persisted.filePath, language, maxLines: options.maxLines, omitTruncationLine: options.omitTruncationLine })
  return {
    filePath: persisted.filePath, toolName: persisted.toolName, ...(language ? { language } : {}), ...(effectiveStartLine > 1 ? { startLine: effectiveStartLine } : {}),
    addedLines: persisted.addedLines, removedLines: persisted.removedLines,
    summary: persisted.summary || formatDiffSummary(persisted.addedLines, persisted.removedLines),
    hunks: hydratedHunks, lines: flattened.lines, truncated: Boolean(persisted.truncated) || flattened.truncated
  }
}

const GIT_HUNK_HEADER_RE = /^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@/

function stripDiffMarkerPrefix(text: string, kind: DiffLineKind): string {
  if (kind === "add") return text.startsWith("+ ") ? text.slice(2) : text.startsWith("+") ? text.slice(1) : text
  if (kind === "del") return text.startsWith("- ") ? text.slice(2) : text.startsWith("-") ? text.slice(1) : text
  if (kind === "context") return text.startsWith("  ") ? text.slice(2) : text.startsWith(" ") ? text.slice(1) : text
  return text
}

export function parseUnifiedGitDiffLines(rawLines: ReadonlyArray<string>, maxWordEditRatio: number = WORD_DIFF_MAX_EDIT_RATIO): ReadonlyArray<ClassifiedDiffLine> {
  const enriched: Array<ClassifiedDiffLine> = []
  let currentFile: string | undefined, currentLang: DiffLanguage | undefined, oldNum = 0, newNum = 0, inHunk = false
  const meta = () => ({ ...(currentFile ? { filePath: currentFile } : {}), ...(currentLang ? { language: currentLang } : {}) })
  for (const raw of rawLines) {
    if (raw.startsWith("diff --git ")) {
      inHunk = false
      const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(raw)
      if (m?.[2]) { currentFile = m[2]; currentLang = detectDiffLanguage(currentFile) }
      enriched.push({ kind: "file", text: raw, ...meta() })
    } else if (raw.startsWith("+++ ")) {
      const c = raw.slice(4).trim()
      if (c !== "/dev/null") { currentFile = c.startsWith("b/") ? c.slice(2) : c; currentLang = detectDiffLanguage(currentFile) }
      enriched.push({ kind: "file", text: raw, ...meta() })
    } else if (raw.startsWith("--- ") || raw.startsWith("index ")) {
      enriched.push({ kind: "file", text: raw, ...meta() })
    } else if (raw.startsWith("@@")) {
      const m = GIT_HUNK_HEADER_RE.exec(raw)
      if (m?.[1] && m[3]) { oldNum = Number.parseInt(m[1], 10); newNum = Number.parseInt(m[3], 10); inHunk = true }
      enriched.push({ kind: "hunk", text: raw, content: raw, ...meta() })
    } else if (inHunk && raw.startsWith("+")) enriched.push({ kind: "add", text: raw, content: raw.slice(1), newLineNumber: newNum++, ...meta() })
    else if (inHunk && raw.startsWith("-")) enriched.push({ kind: "del", text: raw, content: raw.slice(1), oldLineNumber: oldNum++, ...meta() })
    else if (inHunk && raw.startsWith("\\")) enriched.push({ kind: "context", text: raw, content: raw })
    else if (inHunk) enriched.push({ kind: "context", text: raw, content: raw.startsWith(" ") ? raw.slice(1) : raw, oldLineNumber: oldNum++, newLineNumber: newNum++, ...meta() })
    else enriched.push(classifyDiffLine(raw))
  }
  return attachPairedWordSegments(enriched, (l) => l.content ?? stripDiffMarkerPrefix(l.text, l.kind), maxWordEditRatio)
}

export async function readWorkspaceGitDiff(
  cwd: string,
  options: { readonly staged?: boolean | undefined; readonly maxLines?: number | undefined } = {}
): Promise<{ readonly ok: boolean; readonly lines: ReadonlyArray<ClassifiedDiffLine>; readonly summary: string; readonly addedLines?: number | undefined; readonly removedLines?: number | undefined }> {
  try {
    const { stdout } = await execFileAsync("git", options.staged ? ["diff", "--staged", "--no-color"] : ["diff", "--no-color"], {
      cwd, timeout: 10_000, maxBuffer: 8 * 1024 * 1024
    })
    const trimmed = stdout.trimEnd()
    if (!trimmed) return { ok: true, lines: [], summary: options.staged ? "No staged changes." : "Working tree clean (no unstaged diff).", addedLines: 0, removedLines: 0 }
    const rawLines = trimmed.split("\n"), limit = options.maxLines ?? MAX_GIT_DIFF_LINES
    const parsed = [...parseUnifiedGitDiffLines(rawLines.slice(0, limit))]
    if (rawLines.length > limit) parsed.push({ kind: "context", text: `… [truncated ${rawLines.length - limit} additional diff lines]` })
    let added = 0, removed = 0
    for (const l of rawLines) {
      if (l.startsWith("+") && !l.startsWith("+++ ")) added += 1
      else if (l.startsWith("-") && !l.startsWith("--- ")) removed += 1
    }
    return { ok: true, lines: parsed, addedLines: added, removedLines: removed, summary: `${options.staged ? "Staged" : "Working tree"} diff: ${formatDiffSummary(added, removed)} (+${added} -${removed}, ${rawLines.length} lines)` }
  } catch (error) {
    return { ok: false, lines: [], summary: `git diff failed: ${error instanceof Error ? error.message : String(error)}` }
  }
}

function parseHexRgb(hex: string): readonly [number, number, number] | undefined {
  const m = /^#([0-9a-fA-F]{6})$/.exec(hex.trim())
  if (!m?.[1]) return undefined
  const num = Number.parseInt(m[1], 16)
  return [(num >> 16) & 0xff, (num >> 8) & 0xff, num & 0xff]
}
function blendHex(baseHex: string, tintHex: string, alpha: number): string | undefined {
  const base = parseHexRgb(baseHex), tint = parseHexRgb(tintHex)
  if (!base || !tint) return undefined
  const ch = (a: number, b: number): string => Math.max(0, Math.min(255, Math.round(a * (1 - alpha) + b * alpha))).toString(16).padStart(2, "0")
  return `#${ch(base[0], tint[0])}${ch(base[1], tint[1])}${ch(base[2], tint[2])}`
}
export function computeDiffTintPalette(theme: PsionicThemeTokens): DiffTintPalette {
  const g = parseHexRgb(theme.surface.ground), isLight = g ? (0.2126 * g[0] + 0.7152 * g[1] + 0.0722 * g[2]) / 255 >= 0.5 : false
  const isGray = (hex: string): boolean => { const rgb = parseHexRgb(hex); return rgb ? Math.max(...rgb) - Math.min(...rgb) <= 4 : false }
  if (isGray(theme.feedback.success) && isGray(theme.feedback.error)) return { isMono: true, isLight, addWordBg: theme.surface.inlineCode, delWordBg: theme.surface.inlineCode }
  return {
    isMono: false, isLight,
    addLineBg: theme.diff?.addedBg ?? blendHex(theme.surface.ground, theme.feedback.success, isLight ? 0.12 : 0.14),
    addWordBg: blendHex(theme.surface.ground, theme.feedback.success, isLight ? 0.30 : 0.36),
    delLineBg: theme.diff?.removedBg ?? blendHex(theme.surface.ground, theme.feedback.error, isLight ? 0.12 : 0.14),
    delWordBg: blendHex(theme.surface.ground, theme.feedback.error, isLight ? 0.30 : 0.36)
  }
}
function buildSummaryStyledText(summaryText: string, addedLines: number | undefined, removedLines: number | undefined, theme: PsionicThemeTokens): StyledText {
  if (addedLines === undefined && removedLines === undefined) return new StyledText([bold(fg(theme.text.secondary)(summaryText))])
  const a = Math.max(0, Math.floor(addedLines ?? 0)), r = Math.max(0, Math.floor(removedLines ?? 0))
  if (a > 0 && r > 0) return new StyledText([fg(theme.text.secondary)("Added "), bold(fg(theme.feedback.success)(String(a))), fg(theme.text.secondary)(` ${a === 1 ? "line" : "lines"}, removed `), bold(fg(theme.feedback.error)(String(r))), fg(theme.text.secondary)(` ${r === 1 ? "line" : "lines"}`)])
  if (a > 0) return new StyledText([fg(theme.text.secondary)("Added "), bold(fg(theme.feedback.success)(String(a))), fg(theme.text.secondary)(` ${a === 1 ? "line" : "lines"}`)])
  if (r > 0) return new StyledText([fg(theme.text.secondary)("Removed "), bold(fg(theme.feedback.error)(String(r))), fg(theme.text.secondary)(` ${r === 1 ? "line" : "lines"}`)])
  return new StyledText([fg(theme.text.muted)(summaryText || "No changes")])
}

export function buildDiffRenderRows(lines: ReadonlyArray<ClassifiedDiffLine>, theme: PsionicThemeTokens, options: DiffRenderOptions = {}): DiffRenderPlan {
  const palette = computeDiffTintPalette(theme)
  let maxOld = 0, maxNew = 0
  for (const l of lines) {
    if (l.oldLineNumber !== undefined && l.oldLineNumber > maxOld) maxOld = l.oldLineNumber
    if (l.newLineNumber !== undefined && l.newLineNumber > maxNew) maxNew = l.newLineNumber
  }
  const showLineNumbers = options.showLineNumbers ?? (maxOld > 0 || maxNew > 0)
  const oldColWidth = showLineNumbers ? Math.max(2, String(Math.max(1, maxOld)).length) : 0
  const newColWidth = showLineNumbers ? Math.max(2, String(Math.max(1, maxNew)).length) : 0
  const gutterLayout: DiffGutterLayout = { showLineNumbers, oldColWidth, newColWidth, gutterWidth: showLineNumbers ? oldColWidth + 1 + newColWidth + 1 : 0 }
  const defaultLanguage = options.language ?? detectDiffLanguage(options.filePath)

  let summaryRow: DiffRenderRow | undefined
  if (options.showSummary || options.summary !== undefined) {
    const added = options.addedLines ?? lines.filter((l) => l.kind === "add").length
    const removed = options.removedLines ?? lines.filter((l) => l.kind === "del").length
    const summaryText = options.summary ?? formatDiffSummary(added, removed)
    summaryRow = { kind: "summary", gutterText: "", gutterSelectable: false, markerText: "", markerSelectable: false, contentText: summaryText, contentSelectable: true, contentStyled: buildSummaryStyledText(summaryText, added, removed, theme) }
  }

  const rows: Array<DiffRenderRow> = lines.map((item) => {
    const isHunkSeparator = Boolean(item.isHunkSeparator) || (item.kind === "hunk" && item.text.trim() === "...")
    const language = item.language ?? detectDiffLanguage(item.filePath) ?? defaultLanguage
    const content = item.content !== undefined ? item.content : isHunkSeparator ? "..." : stripDiffMarkerPrefix(item.text, item.kind)
    const gutterText = !showLineNumbers ? "" : isHunkSeparator ? `${" ".repeat(oldColWidth)} ${" ".repeat(newColWidth)} `
      : `${item.oldLineNumber !== undefined ? String(item.oldLineNumber).padStart(oldColWidth, " ") : " ".repeat(oldColWidth)} ${item.newLineNumber !== undefined ? String(item.newLineNumber).padStart(newColWidth, " ") : " ".repeat(newColWidth)} `
    const markerText = item.kind === "add" ? "+ " : item.kind === "del" ? "- " : (item.kind === "context" || isHunkSeparator) && showLineNumbers ? "  " : ""

    if (item.kind === "file" || item.kind === "hunk") {
      const display = isHunkSeparator ? "..." : content || " "
      return {
        kind: item.kind, gutterText, gutterSelectable: false, markerText, markerSelectable: false,
        contentText: isHunkSeparator ? "..." : content, contentSelectable: !isHunkSeparator,
        contentStyled: new StyledText([item.kind === "file" ? bold(fg(theme.text.primary)(display)) : dim(fg(theme.syntax.type)(display))]),
        ...(isHunkSeparator ? { isHunkSeparator: true } : {})
      }
    }

    const lineBg = item.kind === "add" ? palette.addLineBg : item.kind === "del" ? palette.delLineBg : undefined
    const wordBg = item.kind === "add" ? palette.addWordBg : item.kind === "del" ? palette.delWordBg : undefined
    const baseFg = item.kind === "context" ? theme.text.muted : language ? theme.syntax.code : item.kind === "add" ? theme.feedback.success : theme.feedback.error
    const syntaxTokens = content.length > 0 ? tokenizeLineForSyntax(content, language) : [{ text: " ", role: "plain" as const }]
    const roleColor = (r: SyntaxTokenRole): string => (r === "plain" ? baseFg : theme.syntax[r])
    const chunks: Array<TextChunk> = []
    let hasWordHighlight = false

    if (!item.wordSegments || item.wordSegments.length === 0 || content.length === 0) {
      for (const tok of syntaxTokens) {
        const c = fg(item.kind === "context" && !language ? theme.text.muted : roleColor(tok.role))(tok.text)
        chunks.push(lineBg ? bg(lineBg)(c) : c)
      }
    } else {
      let sIdx = 0, sOff = 0, wIdx = 0, wOff = 0
      while (sIdx < syntaxTokens.length && wIdx < item.wordSegments.length) {
        const sTok = syntaxTokens[sIdx]!, wSeg = item.wordSegments[wIdx]!
        const take = Math.min(sTok.text.length - sOff, wSeg.text.length - wOff)
        if (take > 0) {
          let chunk = fg(roleColor(sTok.role))(sTok.text.slice(sOff, sOff + take))
          if (wSeg.changed) { hasWordHighlight = true; chunk = bold(palette.isMono ? underline(chunk) : chunk); if (wordBg) chunk = bg(wordBg)(chunk) }
          else if (lineBg) chunk = bg(lineBg)(chunk)
          chunks.push(chunk)
        }
        sOff += take; wOff += take
        if (sOff >= sTok.text.length) { sIdx += 1; sOff = 0 }
        if (wOff >= wSeg.text.length) { wIdx += 1; wOff = 0 }
      }
    }
    return {
      kind: item.kind, gutterText, gutterSelectable: false, markerText, markerSelectable: false,
      contentText: content, contentSelectable: true, contentStyled: new StyledText(chunks),
      ...(lineBg ? { lineBg } : {}),
      ...(item.oldLineNumber !== undefined ? { oldLineNumber: item.oldLineNumber } : {}),
      ...(item.newLineNumber !== undefined ? { newLineNumber: item.newLineNumber } : {}),
      ...(hasWordHighlight ? { hasWordHighlight: true } : {})
    }
  })
  return { gutterLayout, ...(summaryRow ? { summaryRow } : {}), rows }
}

export function resolveDiffViewMode(explicit: "auto" | DiffViewMode | undefined, viewportWidth?: number): DiffViewMode {
  if (explicit === "unified" || explicit === "split") return explicit
  return typeof viewportWidth === "number" && viewportWidth > 120 ? "split" : "unified"
}

export function splitAddedPatch(patch: string, size = VIRTUAL_DIFF_CHUNK_LINES): ReadonlyArray<AddedPatchChunk> | undefined {
  const header = /^@@ -0,0 \+(\d+),(\d+) @@[^\n]*\n/m.exec(patch)
  if (!header) return undefined
  const baseStart = Number(header[1]), count = Number(header[2])
  const lines = patch.slice(header.index + header[0].length).replace(/\n$/, "").split("\n")
  const marker = lines.at(-1)?.startsWith("\\ No newline at end of file") ? lines.pop() : undefined
  if (lines.length !== count || lines.some((line) => !line.startsWith("+"))) return undefined
  const prefix = patch.slice(0, header.index)
  return Array.from({ length: Math.ceil(count / size) }, (_, index) => {
    const start = index * size, slice = lines.slice(start, start + size)
    return {
      patch: `${prefix}@@ -0,0 +${baseStart + start},${slice.length} @@\n${slice.join("\n")}${marker && start + size >= count ? `\n${marker}` : ""}`,
      lines: slice, rows: slice.length
    }
  })
}

function countSplitRows(hunk: string): number {
  const lines = hunk.replace(/\n$/, "").split("\n").slice(1)
  let rows = 0, index = 0
  while (index < lines.length) {
    const p = lines[index]?.[0]
    if (p === " " || !p) { rows += 1; index += 1; continue }
    if (p === "\\") { index += 1; continue }
    let additions = 0, deletions = 0
    while (index < lines.length && (lines[index]?.[0] === "+" || lines[index]?.[0] === "-")) {
      if (lines[index]?.[0] === "+") additions += 1; else deletions += 1
      index += 1
    }
    rows += Math.max(additions, deletions)
  }
  return rows
}

export function splitPatchHunks(patch: string): ReadonlyArray<PatchHunk> {
  const starts = [...patch.matchAll(/^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@.*$/gm)].map((m) => m.index)
  if (starts.length <= 1) {
    const single = /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@[\s\S]*$/m.exec(patch)
    return [{ patch, ...(single ? { rows: countSplitRows(single[0]) } : {}) }]
  }
  const prefix = patch.slice(0, starts[0])
  return starts.map((start, index) => {
    const end = starts[index + 1] ?? patch.length, lineEnd = patch.indexOf("\n", start), body = patch.slice(start, end)
    return { header: patch.slice(start, lineEnd === -1 ? end : lineEnd), patch: prefix + body, rows: countSplitRows(body) }
  })
}

export function splitLargePatchIntoChunks(patch: string, chunkSize = VIRTUAL_DIFF_CHUNK_LINES): ReadonlyArray<AddedPatchChunk> {
  const fastAdded = splitAddedPatch(patch, chunkSize)
  if (fastAdded) return fastAdded
  const firstHunkIdx = patch.search(/^@@ -\d+/m)
  if (firstHunkIdx < 0) return []
  const prefix = patch.slice(0, firstHunkIdx), chunks: Array<AddedPatchChunk> = []
  for (const hunk of splitPatchHunks(patch)) {
    const bodyStart = hunk.patch.search(/^@@ -\d+/m)
    if (bodyStart < 0) continue
    const hunkLines = hunk.patch.slice(bodyStart).replace(/\n$/, "").split("\n")
    const hdr = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(hunkLines[0] ?? "")
    if (!hdr) continue
    let oldLine = Number(hdr[1]), newLine = Number(hdr[2])
    const body = hunkLines.slice(1).filter((l) => !l.startsWith("\\"))
    for (let offset = 0; offset < body.length; offset += chunkSize) {
      const slice = body.slice(offset, offset + chunkSize)
      let oldCount = 0, newCount = 0
      for (const l of slice) { if (l[0] !== "+") oldCount += 1; if (l[0] !== "-") newCount += 1 }
      chunks.push({ patch: `${prefix}@@ -${oldCount === 0 && oldLine === 0 ? 0 : oldLine},${oldCount} +${newLine},${newCount} @@\n${slice.join("\n")}`, lines: slice, rows: slice.length })
      oldLine += oldCount; newLine += newCount
    }
  }
  return chunks
}

export function classifiedLinesToUnifiedPatch(
  lines: ReadonlyArray<ClassifiedDiffLine>,
  filePath = "file"
): { readonly patch: string; readonly hasSeparatorDots: boolean; readonly truncationFooter?: string | undefined } {
  const safePath = (filePath || "file").replace(/^\/+/, "") || "file"
  let hasSeparatorDots = false, truncationFooter: string | undefined
  const groups: Array<Array<ClassifiedDiffLine>> = []
  let current: Array<ClassifiedDiffLine> = []
  for (const item of lines) {
    if (item.kind === "file") continue
    if (item.kind === "context" && item.oldLineNumber === undefined && item.newLineNumber === undefined && /^…\s*(?:\(\+\d+\s+more\b|\[truncated\s+\d+\b)/.test(item.text.trim())) {
      truncationFooter = item.text; continue
    }
    if (item.isHunkSeparator || item.kind === "hunk") {
      if (item.isHunkSeparator || item.text.trim() === "...") hasSeparatorDots = true
      if (current.length > 0) { groups.push(current); current = [] }
      continue
    }
    current.push(item)
  }
  if (current.length > 0) groups.push(current)
  if (groups.length === 0) return { patch: "", hasSeparatorDots, truncationFooter }

  const hunks = groups.map((group) => {
    let oldCount = 0, newCount = 0, oldStart: number | undefined, newStart: number | undefined
    const body = group.map((line) => {
      const rawContent = line.content !== undefined ? line.content : stripDiffMarkerPrefix(line.text, line.kind)
      if (line.kind === "add") { if (newStart === undefined && line.newLineNumber !== undefined) newStart = line.newLineNumber; newCount += 1; return `+${rawContent}` }
      if (line.kind === "del") { if (oldStart === undefined && line.oldLineNumber !== undefined) oldStart = line.oldLineNumber; oldCount += 1; return `-${rawContent}` }
      if (oldStart === undefined && line.oldLineNumber !== undefined) oldStart = line.oldLineNumber
      if (newStart === undefined && line.newLineNumber !== undefined) newStart = line.newLineNumber
      oldCount += 1; newCount += 1
      return ` ${rawContent}`
    })
    return `@@ -${oldCount === 0 ? 0 : (oldStart ?? 1)},${oldCount} +${newCount === 0 ? 0 : (newStart ?? 1)},${newCount} @@\n${body.join("\n")}`
  })
  return { patch: `--- a/${safePath}\n+++ b/${safePath}\n${hunks.join("\n")}`, hasSeparatorDots, truncationFooter }
}

const cachedSyntaxStyles = new WeakMap<CliRenderer, Map<string, SyntaxStyle>>()
function getCachedDiffSyntaxStyle(renderer: CliRenderer, theme: PsionicThemeTokens): SyntaxStyle | undefined {
  if (!renderer || typeof renderer !== "object" || !("nativeScene" in renderer) || !renderer.nativeScene || renderer.isDestroyed) return undefined
  let byTheme = cachedSyntaxStyles.get(renderer)
  if (!byTheme) {
    byTheme = new Map<string, SyntaxStyle>()
    cachedSyntaxStyles.set(renderer, byTheme)
    renderer.once?.(CliRenderEvents.DESTROY, () => {
      for (const s of byTheme!.values()) { try { s.destroy() } catch {} }
      byTheme!.clear()
    })
  }
  const key = `${theme.surface.ground}:${theme.text.primary}:${theme.diff.addedText}:${theme.diff.removedText}`
  const hit = byTheme.get(key)
  if (hit) return hit
  const created = createPsionicSyntaxStyle(renderer.nativeScene, theme)
  byTheme.set(key, created)
  return created
}

function resolveDiffFiletype(language?: DiffLanguage, filePath?: string): string | undefined {
  const lower = (filePath ?? "").trim().toLowerCase()
  if (lower.endsWith(".tsx")) return "tsx"
  if (lower.endsWith(".jsx")) return "jsx"
  const lang = language ?? detectDiffLanguage(filePath)
  return !lang || lang === "coax" ? undefined : lang
}

/**
 * Resolves a tree-sitter filetype supported by OpenTUI's `CodeRenderable` for verbose `Read` previews.
 * Returns `undefined` for unsupported extensions (e.g. `.coax`, `.txt`) so callers fall back safely.
 */
export function resolveReadTreeSitterFiletype(filePath?: string): string | undefined {
  return resolveDiffFiletype(undefined, filePath)
}

export interface ReadCodePreviewRenderOptions {
  readonly indentLeft?: number | undefined
  readonly syntaxStyle?: SyntaxStyle | undefined
  readonly treeSitterClient?: TreeSitterClient | undefined
  readonly suppressDecorativeBg?: boolean | undefined
}

/**
 * Builds a native OpenTUI tree-sitter `CodeRenderable` wrapped with non-selectable `LineNumberRenderable`
 * for expanded `Read` previews. Returns `undefined` when filetype is unsupported or renderer is headless/destroyed
 * so callers automatically fall back to `buildSyntaxTintedLine` rows.
 */
export function createReadCodePreviewRenderable(
  renderer: CliRenderer,
  theme: PsionicThemeTokens,
  preview: ToolCodePreviewBlock,
  options?: ReadCodePreviewRenderOptions
): BoxRenderable | undefined {
  if (
    !preview.filetype ||
    !renderer ||
    typeof renderer !== "object" ||
    !("nativeScene" in renderer) ||
    !renderer.nativeScene ||
    renderer.isDestroyed
  ) {
    return undefined
  }
  try {
    const syntaxStyle = options?.syntaxStyle ?? getCachedDiffSyntaxStyle(renderer, theme)
    if (!syntaxStyle) return undefined
    const treeSitterClient = resolvePsionicTreeSitterClient(renderer, options?.treeSitterClient)
    const omitBg = Boolean(options?.suppressDecorativeBg) || isMonoTheme(theme)
    const startLine = Number.isFinite(preview.startLine) ? Math.max(1, Math.floor(preview.startLine)) : 1
    const codeNode = new CodeRenderable(renderer, {
      content: preview.content,
      filetype: preview.filetype,
      syntaxStyle,
      ...(treeSitterClient ? { treeSitterClient } : {}),
      wrapMode: "word",
      conceal: false,
      streaming: false,
      flexGrow: 1,
      flexShrink: 1,
      fg: theme.syntax.code,
      ...(omitBg ? {} : { bg: theme.surface.code }),
      selectionBg: theme.selection.bg,
      selectionFg: theme.selection.fg
    })
    const lineNumNode = new LineNumberRenderable(renderer, {
      target: codeNode,
      lineNumberOffset: Math.max(0, startLine - 1),
      showLineNumbers: true,
      width: "100%",
      fg: theme.diff.lineNumberText,
      ...(omitBg ? {} : { bg: theme.surface.code })
    })
    const root = new BoxRenderable(renderer, {
      width: "100%",
      flexDirection: "column",
      paddingLeft: options?.indentLeft ?? 5,
      paddingRight: 1
    })
    root.add(lineNumNode)
    return root
  } catch {
    return undefined
  }
}
function findCodeRenderable(node: Renderable): CodeRenderable | undefined {
  if (node instanceof CodeRenderable) return node
  for (const child of node.getChildren()) { const found = findCodeRenderable(child); if (found) return found }
  return undefined
}
export function createPatchDiffRenderable(renderer: CliRenderer, theme: PsionicThemeTokens, patch: string, options: DiffRenderOptions & { readonly hasSeparatorDots?: boolean | undefined } = {}): DiffBlockBoxRenderable {
  const root: DiffBlockBoxRenderable = new BoxRenderable(renderer, { width: "100%", flexDirection: "column", paddingLeft: options.indentLeft ?? 0, paddingRight: 1 })
  if (!patch.trim()) return root
  const view = resolveDiffViewMode(options.view, options.viewportWidth ?? renderer.width), filetype = resolveDiffFiletype(options.language, options.filePath)
  const syntaxStyle = options.syntaxStyle ?? getCachedDiffSyntaxStyle(renderer, theme), treeSitterClient = resolvePsionicTreeSitterClient(renderer, options.treeSitterClient)
  const showLineNumbers = options.showLineNumbers ?? true
  const headerEnds = [...patch.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)].flatMap((m) => [Number(m[1]) + Number(m[2] ?? 1) - 1, Number(m[3]) + Number(m[4] ?? 1) - 1])
  const totalPatchLines = patch.split("\n").filter((l) => l.startsWith("+") || l.startsWith("-") || l.startsWith(" ")).length
  const chunks = totalPatchLines > VIRTUAL_DIFF_MIN_LINES ? splitLargePatchIntoChunks(patch, VIRTUAL_DIFF_CHUNK_LINES) : []
  const totalChunkRows = chunks.reduce((sum, c) => sum + c.rows, 0)
  const gutter: DiffGutterOptions = { paddingLeft: 1, minDigits: String(Math.max(2, totalChunkRows, ...headerEnds)).length }
  const buildDiffNode = (diffPatch: string, extra: { readonly wrapMode: "word" | "none"; readonly height?: number; readonly minHeight?: number }): DiffRenderable =>
    new DiffRenderable(renderer, {
      diff: diffPatch, view, ...(filetype ? { filetype } : {}), ...(syntaxStyle ? { syntaxStyle } : {}), ...(treeSitterClient ? { treeSitterClient } : {}),
      showLineNumbers, wrapMode: extra.wrapMode, width: "100%", ...(extra.height !== undefined ? { height: extra.height } : {}), ...(extra.minHeight !== undefined ? { minHeight: extra.minHeight } : {}),
      gutter, fg: theme.text.primary, addedBg: theme.diff.addedBg, removedBg: theme.diff.removedBg, contextBg: theme.diff.contextBg,
      addedSignColor: theme.diff.highlightAdded, removedSignColor: theme.diff.highlightRemoved, lineNumberFg: theme.diff.lineNumberText, lineNumberBg: theme.diff.contextBg,
      addedLineNumberBg: theme.diff.addedLineNumberBg, removedLineNumberBg: theme.diff.removedLineNumberBg, selectionBg: theme.selection.bg, selectionFg: theme.selection.fg
    })
  if (chunks.length > 0 && totalChunkRows > VIRTUAL_DIFF_MIN_LINES) {
    const slotBoxes = chunks.map((chunk) => new BoxRenderable(renderer, { width: "100%", height: chunk.rows, flexDirection: "column" }))
    for (const slot of slotBoxes) root.add(slot)
    const mounted = new Map<number, DiffRenderable>(), isPureAdded = chunks.every((c) => c.lines.every((l) => l.startsWith("+")))
    const contents = isPureAdded ? chunks.map((c) => c.lines.map((l) => l.slice(1)).join("\n")) : undefined
    const offsets = contents?.map((_, idx, all) => all.slice(0, idx).reduce((s, item) => s + item.length + 1, 0))
    let highlightsPromise: Promise<SimpleHighlight[] | undefined> | undefined
    const chunkHighlightCallback = (index: number): OnHighlightCallback => async () => {
      if (!filetype || !treeSitterClient || !contents || !offsets) return undefined
      highlightsPromise ??= treeSitterClient.highlightOnce(contents.join("\n"), filetype).then((r) => r.highlights).catch(() => undefined)
      const all = await highlightsPromise
      if (!all) return undefined
      const start = offsets[index]!, end = start + contents[index]!.length
      return all.flatMap((hl): SimpleHighlight[] => {
        if (hl[0] >= end || hl[1] <= start) return []
        const s = Math.max(hl[0], start) - start, e = Math.min(hl[1], end) - start
        return [hl[3] !== undefined ? [s, e, hl[2], hl[3]] : [s, e, hl[2]]]
      })
    }
    let currentFirst = -2, currentLast = -2
    const updateViewport = (scrollTop: number, viewportHeight: number): void => {
      if (root.isDestroyed) return
      const nextFirst = Math.max(0, Math.floor(Math.max(0, scrollTop) / VIRTUAL_DIFF_CHUNK_LINES) - 1)
      const nextLast = Math.min(chunks.length - 1, Math.floor((Math.max(0, scrollTop) + Math.max(1, viewportHeight)) / VIRTUAL_DIFF_CHUNK_LINES) + 1)
      if (nextFirst === currentFirst && nextLast === currentLast) return
      currentFirst = nextFirst; currentLast = nextLast
      for (const [idx, diffNode] of [...mounted.entries()]) {
        if (idx < nextFirst || idx > nextLast) { mounted.delete(idx); slotBoxes[idx]?.remove(diffNode); if (!diffNode.isDestroyed) diffNode.destroyRecursively() }
      }
      for (let idx = nextFirst; idx <= nextLast; idx += 1) {
        if (mounted.has(idx)) continue
        const diffNode = buildDiffNode(chunks[idx]!.patch, { wrapMode: "none", height: chunks[idx]!.rows })
        mounted.set(idx, diffNode); slotBoxes[idx]!.add(diffNode)
        if (isPureAdded && filetype && treeSitterClient) {
          queueMicrotask(() => { if (!diffNode.isDestroyed) { const code = findCodeRenderable(diffNode); if (code) code.onHighlight = chunkHighlightCallback(idx) } })
        }
      }
    }
    updateViewport(options.scrollOffset ?? 0, options.viewportLines ?? renderer.height ?? 40)
    if (options.scrollBox) {
      root.onLifecyclePass = () => {
        const scroll = typeof options.scrollBox === "function" ? options.scrollBox() : options.scrollBox
        if (scroll) updateViewport(scroll.scrollTop - (root.y - scroll.content.y), scroll.viewport.height)
      }
      renderer.registerLifecyclePass(root)
    }
    root.virtualDiff = {
      isVirtualized: true, view, totalRows: totalChunkRows, chunkCount: chunks.length,
      getMountedDiffNodes: () => [...mounted.values()].filter((n) => !n.isDestroyed), updateViewport,
      dispose: () => { if (options.scrollBox) renderer.unregisterLifecyclePass(root); for (const node of mounted.values()) if (!node.isDestroyed) node.destroyRecursively(); mounted.clear() }
    }
    return root
  }
  const hunks = splitPatchHunks(patch), mountedNodes: Array<DiffRenderable> = []
  hunks.forEach((hunk, index) => {
    if (index > 0) {
      const sepText = options.hasSeparatorDots ? ` ...${hunk.header ? `  ${hunk.header}` : ""}` : ` ${hunk.header ?? "..."}`
      const sepBox = new BoxRenderable(renderer, { width: "100%", height: 1, backgroundColor: theme.diff.contextBg })
      sepBox.add(new TextRenderable(renderer, { content: sepText, fg: theme.diff.hunkHeader, bg: theme.diff.contextBg, width: "100%", height: 1, selectable: false }))
      root.add(sepBox)
    }
    const diffNode = buildDiffNode(hunk.patch, { wrapMode: "word", ...(hunk.rows !== undefined ? { minHeight: hunk.rows } : {}) })
    mountedNodes.push(diffNode); root.add(diffNode)
  })
  root.virtualDiff = {
    isVirtualized: false, view, totalRows: totalPatchLines, chunkCount: hunks.length,
    getMountedDiffNodes: () => mountedNodes.filter((n) => !n.isDestroyed), updateViewport: () => {},
    dispose: () => { for (const node of mountedNodes) if (!node.isDestroyed) node.destroyRecursively() }
  }
  return root
}

export function createDiffBlockRenderable(
  renderer: CliRenderer, theme: PsionicThemeTokens, lines: ReadonlyArray<ClassifiedDiffLine>, options: DiffRenderOptions = {}
): DiffBlockBoxRenderable {
  const { patch, hasSeparatorDots, truncationFooter } = classifiedLinesToUnifiedPatch(lines, options.filePath ?? lines.find((l) => l.filePath)?.filePath)
  const inferredLang = options.language ?? lines.find((l) => l.language)?.language
  const box = createPatchDiffRenderable(renderer, theme, patch, { ...options, indentLeft: options.indentLeft ?? 3, ...(inferredLang ? { language: inferredLang } : {}), hasSeparatorDots })
  if (options.showSummary || options.summary !== undefined) {
    const added = options.addedLines ?? lines.filter((l) => l.kind === "add").length
    const removed = options.removedLines ?? lines.filter((l) => l.kind === "del").length
    const summaryText = options.summary ?? formatDiffSummary(added, removed)
    box.insertBefore(new TextRenderable(renderer, { content: buildSummaryStyledText(summaryText, added, removed, theme), width: "100%", wrapMode: "word", selectable: true }), box.getChildren()[0] ?? null)
  }
  if (truncationFooter && !options.omitTruncationFooter) {
    box.add(new TextRenderable(renderer, { content: new StyledText([dim(fg(theme.text.muted)(truncationFooter))]), width: "100%", wrapMode: "word", selectable: false }))
  }
  return box
}
