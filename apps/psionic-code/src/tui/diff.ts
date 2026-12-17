/**
 * Layer 7 — Myers unified hunk diff engine, word-level intra-line highlighter,
 * language-aware syntax tinter, and selectable-safe OpenTUI diff renderer.
 *
 * Powers:
 * - Real Myers O(ND) unified hunks (3 context lines, `...` hunk separators)
 * - Right-aligned `selectable: false` old/new line-number gutters & sign markers
 * - Paired-line word-level intra-line highlight when edit ratio < 0.4
 * - Language-aware syntax tinting mapped strictly onto `PsionicThemeTokens`
 * - Summary header ("Added N lines, removed M lines", singular "line" when 1)
 * - Reconstruction of inline diffs from `PersistedToolDiffMetadata` across
 *   virtualized scroll remounts and `/resume`
 * - `/diff [--staged]` working-tree git diff parsing with line numbers & word spans
 */
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import {
  BoxRenderable,
  StyledText,
  TextRenderable,
  bg,
  bold,
  dim,
  fg,
  underline,
  type CliRenderer,
  type TextChunk
} from "@opentui/core"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type { PersistedToolDiffMetadata } from "../chat/transcript.ts"
import type { PsionicThemeTokens } from "./theme.ts"

const execFileAsync = promisify(execFile)

const MAX_INLINE_DIFF_LINES = 14
const MAX_INLINE_WRITE_LINES = 10
const MAX_GIT_DIFF_LINES = 220
const DEFAULT_MAX_MYERS_EDITS = 2048

export const DEFAULT_DIFF_CONTEXT_LINES = 3
export const WORD_DIFF_MAX_EDIT_RATIO = 0.4

const EditToolDiffArgsSchema = Schema.fromJsonString(
  Schema.Struct({
    filePath: Schema.optionalKey(Schema.String),
    file_path: Schema.optionalKey(Schema.String),
    path: Schema.optionalKey(Schema.String),
    oldString: Schema.optionalKey(Schema.String),
    old_string: Schema.optionalKey(Schema.String),
    newString: Schema.optionalKey(Schema.String),
    new_string: Schema.optionalKey(Schema.String),
    content: Schema.optionalKey(Schema.String),
    startLine: Schema.optionalKey(Schema.Number),
    start_line: Schema.optionalKey(Schema.Number)
  })
)

export type DiffEditKind = "equal" | "del" | "add"

export interface DiffEditOp<T> {
  readonly kind: DiffEditKind
  readonly value: T
  readonly oldIndex?: number | undefined
  readonly newIndex?: number | undefined
}

export interface WordDiffSegment {
  readonly text: string
  readonly changed: boolean
}

export interface WordLevelDiffResult {
  readonly applied: boolean
  readonly editRatio: number
  readonly oldSegments: ReadonlyArray<WordDiffSegment>
  readonly newSegments: ReadonlyArray<WordDiffSegment>
}

export type DiffLanguage =
  | "typescript"
  | "javascript"
  | "python"
  | "rust"
  | "go"
  | "json"
  | "yaml"
  | "toml"
  | "bash"
  | "sql"
  | "css"
  | "html"
  | "markdown"
  | "c"
  | "cpp"
  | "swift"
  | "coax"

export type SyntaxTokenRole =
  | "plain"
  | "keyword"
  | "string"
  | "comment"
  | "number"
  | "type"
  | "fn"
  | "property"
  | "operator"
  | "punctuation"

export interface SyntaxToken {
  readonly text: string
  readonly role: SyntaxTokenRole
}

export interface UnifiedDiffLine {
  readonly kind: "context" | "add" | "del"
  readonly content: string
  readonly oldLineNumber?: number | undefined
  readonly newLineNumber?: number | undefined
  readonly wordSegments?: ReadonlyArray<WordDiffSegment> | undefined
}

export interface UnifiedDiffHunk {
  readonly oldStart: number
  readonly oldCount: number
  readonly newStart: number
  readonly newCount: number
  readonly header: string
  readonly lines: ReadonlyArray<UnifiedDiffLine>
}

export interface UnifiedDiffResult {
  readonly hunks: ReadonlyArray<UnifiedDiffHunk>
  readonly addedLines: number
  readonly removedLines: number
  readonly summary: string
}

export type DiffLineKind = "file" | "hunk" | "add" | "del" | "context"

export interface ClassifiedDiffLine {
  readonly kind: DiffLineKind
  readonly text: string
  readonly content?: string | undefined
  readonly oldLineNumber?: number | undefined
  readonly newLineNumber?: number | undefined
  readonly wordSegments?: ReadonlyArray<WordDiffSegment> | undefined
  readonly isHunkSeparator?: boolean | undefined
  readonly filePath?: string | undefined
  readonly language?: DiffLanguage | undefined
}

export interface StructuredInlineDiff {
  readonly filePath: string
  readonly toolName: "edit" | "write"
  readonly language?: DiffLanguage | undefined
  readonly startLine?: number | undefined
  readonly addedLines: number
  readonly removedLines: number
  readonly summary: string
  readonly hunks: ReadonlyArray<UnifiedDiffHunk>
  readonly lines: ReadonlyArray<ClassifiedDiffLine>
  readonly truncated: boolean
}

export interface InlineDiffOptions {
  readonly maxLines?: number | undefined
  readonly contextLines?: number | undefined
  readonly maxWordEditRatio?: number | undefined
  readonly startLine?: number | undefined
  readonly omitTruncationLine?: boolean | undefined
}

export interface DiffRenderOptions {
  readonly indentLeft?: number | undefined
  readonly showLineNumbers?: boolean | undefined
  readonly showSummary?: boolean | undefined
  readonly summary?: string | undefined
  readonly addedLines?: number | undefined
  readonly removedLines?: number | undefined
  readonly language?: DiffLanguage | undefined
  readonly filePath?: string | undefined
}

export interface DiffGutterLayout {
  readonly showLineNumbers: boolean
  readonly oldColWidth: number
  readonly newColWidth: number
  readonly gutterWidth: number
}

export interface DiffTintPalette {
  readonly isMono: boolean
  readonly isLight: boolean
  readonly addLineBg?: string | undefined
  readonly addWordBg?: string | undefined
  readonly delLineBg?: string | undefined
  readonly delWordBg?: string | undefined
}

export interface DiffRenderRow {
  readonly kind: DiffLineKind | "summary"
  readonly gutterText: string
  readonly gutterSelectable: false
  readonly markerText: string
  readonly markerSelectable: false
  readonly contentText: string
  readonly contentSelectable: boolean
  readonly contentStyled: StyledText
  readonly lineBg?: string | undefined
  readonly oldLineNumber?: number | undefined
  readonly newLineNumber?: number | undefined
  readonly isHunkSeparator?: boolean | undefined
  readonly hasWordHighlight?: boolean | undefined
}

export interface DiffRenderPlan {
  readonly gutterLayout: DiffGutterLayout
  readonly summaryRow?: DiffRenderRow | undefined
  readonly rows: ReadonlyArray<DiffRenderRow>
}

// ---------------------------------------------------------------------------
// 1. Myers O(ND) Shortest Edit Script Algorithm
// ---------------------------------------------------------------------------

/**
 * Compute an optimal shortest edit script using Eugene Myers' O(ND) algorithm
 * with common prefix/suffix trimming and deterministic delete-before-add
 * normalization within contiguous change blocks.
 */
export function computeMyersDiff<T>(
  oldItems: ReadonlyArray<T>,
  newItems: ReadonlyArray<T>,
  options: {
    readonly equals?: ((a: T, b: T) => boolean) | undefined
    readonly maxEdits?: number | undefined
  } = {}
): ReadonlyArray<DiffEditOp<T>> {
  const equals = options.equals ?? ((a: T, b: T) => a === b)
  const maxEdits = Math.max(16, options.maxEdits ?? DEFAULT_MAX_MYERS_EDITS)

  let prefix = 0
  while (
    prefix < oldItems.length &&
    prefix < newItems.length &&
    equals(oldItems[prefix]!, newItems[prefix]!)
  ) {
    prefix += 1
  }

  let suffix = 0
  while (
    suffix < oldItems.length - prefix &&
    suffix < newItems.length - prefix &&
    equals(
      oldItems[oldItems.length - 1 - suffix]!,
      newItems[newItems.length - 1 - suffix]!
    )
  ) {
    suffix += 1
  }

  const ops: Array<DiffEditOp<T>> = []
  for (let i = 0; i < prefix; i += 1) {
    ops.push({ kind: "equal", value: oldItems[i]!, oldIndex: i, newIndex: i })
  }

  const aMid = oldItems.slice(prefix, oldItems.length - suffix)
  const bMid = newItems.slice(prefix, newItems.length - suffix)
  const n = aMid.length
  const m = bMid.length

  if (n === 0 && m > 0) {
    for (let j = 0; j < m; j += 1) {
      ops.push({ kind: "add", value: bMid[j]!, newIndex: prefix + j })
    }
  } else if (m === 0 && n > 0) {
    for (let i = 0; i < n; i += 1) {
      ops.push({ kind: "del", value: aMid[i]!, oldIndex: prefix + i })
    }
  } else if (n > 0 && m > 0) {
    const maxD = Math.min(n + m, maxEdits)
    const offset = maxD
    const v = new Int32Array(2 * maxD + 1)
    const trace: Array<Int32Array> = []
    let foundD = -1

    for (let d = 0; d <= maxD; d += 1) {
      for (let k = -d; k <= d; k += 2) {
        const down = k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!)
        let x = down ? v[offset + k + 1]! : v[offset + k - 1]! + 1
        let y = x - k
        while (x < n && y < m && equals(aMid[x]!, bMid[y]!)) {
          x += 1
          y += 1
        }
        v[offset + k] = x
        if (x >= n && y >= m) {
          foundD = d
          break
        }
      }
      if (foundD >= 0) break
      trace.push(v.subarray(offset - d, offset + d + 1).slice())
    }

    if (foundD < 0) {
      for (let i = 0; i < n; i += 1) {
        ops.push({ kind: "del", value: aMid[i]!, oldIndex: prefix + i })
      }
      for (let j = 0; j < m; j += 1) {
        ops.push({ kind: "add", value: bMid[j]!, newIndex: prefix + j })
      }
    } else {
      const midReversed: Array<DiffEditOp<T>> = []
      let x = n
      let y = m
      for (let step = foundD; step > 0; step -= 1) {
        const prevD = step - 1
        const prevSlice = trace[prevD]!
        const k = x - y
        const down =
          k === -step ||
          (k !== step && prevSlice[k - 1 + prevD]! < prevSlice[k + 1 + prevD]!)
        const prevK = down ? k + 1 : k - 1
        const prevX = prevSlice[prevK + prevD]!
        const prevY = prevX - prevK
        while (x > prevX && y > prevY) {
          x -= 1
          y -= 1
          midReversed.push({
            kind: "equal",
            value: aMid[x]!,
            oldIndex: prefix + x,
            newIndex: prefix + y
          })
        }
        if (down) {
          y -= 1
          midReversed.push({ kind: "add", value: bMid[y]!, newIndex: prefix + y })
        } else {
          x -= 1
          midReversed.push({ kind: "del", value: aMid[x]!, oldIndex: prefix + x })
        }
      }
      while (x > 0 && y > 0) {
        x -= 1
        y -= 1
        midReversed.push({
          kind: "equal",
          value: aMid[x]!,
          oldIndex: prefix + x,
          newIndex: prefix + y
        })
      }
      midReversed.reverse()

      // Normalize contiguous change blocks so deletes always precede adds
      let idx = 0
      while (idx < midReversed.length) {
        if (midReversed[idx]!.kind === "equal") {
          ops.push(midReversed[idx]!)
          idx += 1
          continue
        }
        const dels: Array<DiffEditOp<T>> = []
        const adds: Array<DiffEditOp<T>> = []
        while (idx < midReversed.length && midReversed[idx]!.kind !== "equal") {
          const item = midReversed[idx]!
          if (item.kind === "del") dels.push(item)
          else adds.push(item)
          idx += 1
        }
        ops.push(...dels, ...adds)
      }
    }
  }

  for (let s = 0; s < suffix; s += 1) {
    const oldIdx = oldItems.length - suffix + s
    const newIdx = newItems.length - suffix + s
    ops.push({
      kind: "equal",
      value: oldItems[oldIdx]!,
      oldIndex: oldIdx,
      newIndex: newIdx
    })
  }

  return ops
}

// ---------------------------------------------------------------------------
// 2. Paired-Line Word-Level Intra-Line Diffing (< 0.4 Edit Ratio)
// ---------------------------------------------------------------------------

const WORD_TOKEN_RE = /[A-Za-z0-9_$]+|\s+|[^\sA-Za-z0-9_$]/g

/**
 * Split a line into lossless word, whitespace, and punctuation tokens so
 * concatenating the tokens reproduces the exact input string.
 */
export function tokenizeForWordDiff(line: string): ReadonlyArray<string> {
  if (line.length === 0) return []
  return line.match(WORD_TOKEN_RE) ?? [line]
}

function coalesceWordSegments(
  raw: ReadonlyArray<WordDiffSegment>
): ReadonlyArray<WordDiffSegment> {
  const merged: Array<WordDiffSegment> = []
  for (const seg of raw) {
    if (seg.text.length === 0) continue
    const prev = merged[merged.length - 1]
    if (prev && prev.changed === seg.changed) {
      merged[merged.length - 1] = { text: prev.text + seg.text, changed: prev.changed }
    } else {
      merged.push(seg)
    }
  }
  return merged
}

/**
 * Compute paired-line word-level intra-line highlight segments.
 * Highlighting is applied strictly when `editRatio < maxEditRatio` (default 0.4)
 * and at least one character differs, preventing noisy patchwork highlights on
 * heavily rewritten lines.
 */
export function computeWordLevelDiff(
  oldLine: string,
  newLine: string,
  maxEditRatio: number = WORD_DIFF_MAX_EDIT_RATIO
): WordLevelDiffResult {
  if (oldLine === newLine) {
    return {
      applied: false,
      editRatio: 0,
      oldSegments: oldLine.length > 0 ? [{ text: oldLine, changed: false }] : [],
      newSegments: newLine.length > 0 ? [{ text: newLine, changed: false }] : []
    }
  }

  const totalChars = oldLine.length + newLine.length
  if (totalChars === 0) {
    return { applied: false, editRatio: 0, oldSegments: [], newSegments: [] }
  }

  const oldTokens = tokenizeForWordDiff(oldLine)
  const newTokens = tokenizeForWordDiff(newLine)
  const ops = computeMyersDiff(oldTokens, newTokens, { maxEdits: 512 })

  const rawOld: Array<WordDiffSegment> = []
  const rawNew: Array<WordDiffSegment> = []
  let changedChars = 0

  for (const op of ops) {
    if (op.kind === "equal") {
      rawOld.push({ text: op.value, changed: false })
      rawNew.push({ text: op.value, changed: false })
    } else if (op.kind === "del") {
      rawOld.push({ text: op.value, changed: true })
      changedChars += op.value.length
    } else {
      rawNew.push({ text: op.value, changed: true })
      changedChars += op.value.length
    }
  }

  const editRatio = changedChars / totalChars
  const oldSegments = coalesceWordSegments(rawOld)
  const newSegments = coalesceWordSegments(rawNew)
  const applied = changedChars > 0 && editRatio < maxEditRatio

  return {
    applied,
    editRatio,
    oldSegments: applied
      ? oldSegments
      : oldLine.length > 0
        ? [{ text: oldLine, changed: false }]
        : [],
    newSegments: applied
      ? newSegments
      : newLine.length > 0
        ? [{ text: newLine, changed: false }]
        : []
  }
}

function attachPairedWordSegments<T extends { readonly kind: "context" | "add" | "del"; readonly content: string }>(
  lines: ReadonlyArray<T>,
  maxEditRatio: number = WORD_DIFF_MAX_EDIT_RATIO
): ReadonlyArray<T & { readonly wordSegments?: ReadonlyArray<WordDiffSegment> | undefined }> {
  const result: Array<T & { readonly wordSegments?: ReadonlyArray<WordDiffSegment> | undefined }> =
    lines.map((line) => ({ ...line }))

  let idx = 0
  while (idx < result.length) {
    if (result[idx]!.kind !== "del") {
      idx += 1
      continue
    }
    const delStart = idx
    while (idx < result.length && result[idx]!.kind === "del") {
      idx += 1
    }
    const delEnd = idx
    const addStart = idx
    while (idx < result.length && result[idx]!.kind === "add") {
      idx += 1
    }
    const addEnd = idx

    const pairCount = Math.min(delEnd - delStart, addEnd - addStart)
    for (let p = 0; p < pairCount; p += 1) {
      const delLine = result[delStart + p]!
      const addLine = result[addStart + p]!
      const wordDiff = computeWordLevelDiff(delLine.content, addLine.content, maxEditRatio)
      if (wordDiff.applied) {
        result[delStart + p] = { ...delLine, wordSegments: wordDiff.oldSegments }
        result[addStart + p] = { ...addLine, wordSegments: wordDiff.newSegments }
      }
    }
  }

  return result
}

// ---------------------------------------------------------------------------
// 3. Summary Formatting & Unified Hunk Builder
// ---------------------------------------------------------------------------

/**
 * Format a human-readable diff summary header with proper singular/plural
 * grammar: `"Added N lines, removed M lines"` (or `"line"` when 1).
 */
export function formatDiffSummary(
  addedLines: number,
  removedLines: number,
  options: { readonly alwaysIncludeZero?: boolean | undefined } = {}
): string {
  const added = Math.max(0, Math.floor(addedLines))
  const removed = Math.max(0, Math.floor(removedLines))
  const addedUnit = added === 1 ? "line" : "lines"
  const removedUnit = removed === 1 ? "line" : "lines"

  if (options.alwaysIncludeZero) {
    return `Added ${added} ${addedUnit}, removed ${removed} ${removedUnit}`
  }
  if (added > 0 && removed > 0) {
    return `Added ${added} ${addedUnit}, removed ${removed} ${removedUnit}`
  }
  if (added > 0) {
    return `Added ${added} ${addedUnit}`
  }
  if (removed > 0) {
    return `Removed ${removed} ${removedUnit}`
  }
  return "No changes"
}

/**
 * Build unified Myers diff hunks with configurable context lines (default 3),
 * accurate old/new line numbers, and paired-line word-level highlight spans.
 */
export function buildUnifiedDiffHunks(
  oldLines: ReadonlyArray<string>,
  newLines: ReadonlyArray<string>,
  options: {
    readonly contextLines?: number | undefined
    readonly oldStartLine?: number | undefined
    readonly newStartLine?: number | undefined
    readonly maxWordEditRatio?: number | undefined
  } = {}
): UnifiedDiffResult {
  const contextLines = Math.max(0, options.contextLines ?? DEFAULT_DIFF_CONTEXT_LINES)
  const oldBase = Math.max(1, options.oldStartLine ?? 1)
  const newBase = Math.max(1, options.newStartLine ?? 1)
  const maxWordEditRatio = options.maxWordEditRatio ?? WORD_DIFF_MAX_EDIT_RATIO

  const ops = computeMyersDiff(oldLines, newLines)

  const numbered: Array<UnifiedDiffLine> = []
  let oldNum = oldBase
  let newNum = newBase
  let addedLines = 0
  let removedLines = 0

  for (const op of ops) {
    if (op.kind === "equal") {
      numbered.push({
        kind: "context",
        content: op.value,
        oldLineNumber: oldNum,
        newLineNumber: newNum
      })
      oldNum += 1
      newNum += 1
    } else if (op.kind === "del") {
      numbered.push({ kind: "del", content: op.value, oldLineNumber: oldNum })
      oldNum += 1
      removedLines += 1
    } else {
      numbered.push({ kind: "add", content: op.value, newLineNumber: newNum })
      newNum += 1
      addedLines += 1
    }
  }

  const ranges: Array<{ start: number; end: number }> = []
  for (let i = 0; i < numbered.length; i += 1) {
    if (numbered[i]!.kind === "context") continue
    const start = Math.max(0, i - contextLines)
    const end = Math.min(numbered.length - 1, i + contextLines)
    const prev = ranges[ranges.length - 1]
    if (prev && start <= prev.end + 1) {
      prev.end = Math.max(prev.end, end)
    } else {
      ranges.push({ start, end })
    }
  }

  const hunks: Array<UnifiedDiffHunk> = []
  for (const range of ranges) {
    const slice = attachPairedWordSegments(
      numbered.slice(range.start, range.end + 1),
      maxWordEditRatio
    )
    let oldCount = 0
    let newCount = 0
    let hunkOldStart: number | undefined
    let hunkNewStart: number | undefined

    for (const item of slice) {
      if (item.kind !== "add") {
        if (hunkOldStart === undefined && item.oldLineNumber !== undefined) {
          hunkOldStart = item.oldLineNumber
        }
        oldCount += 1
      }
      if (item.kind !== "del") {
        if (hunkNewStart === undefined && item.newLineNumber !== undefined) {
          hunkNewStart = item.newLineNumber
        }
        newCount += 1
      }
    }

    const resolvedOldStart = hunkOldStart ?? oldBase
    const resolvedNewStart = hunkNewStart ?? newBase
    hunks.push({
      oldStart: resolvedOldStart,
      oldCount,
      newStart: resolvedNewStart,
      newCount,
      header: `@@ -${resolvedOldStart},${oldCount} +${resolvedNewStart},${newCount} @@`,
      lines: slice
    })
  }

  return {
    hunks,
    addedLines,
    removedLines,
    summary: formatDiffSummary(addedLines, removedLines)
  }
}

// ---------------------------------------------------------------------------
// 4. Language Detection & Lightweight Single-Line Syntax Tinting
// ---------------------------------------------------------------------------

const EXTENSION_TO_LANGUAGE: Readonly<Record<string, DiffLanguage>> = {
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  py: "python",
  pyi: "python",
  rs: "rust",
  go: "go",
  json: "json",
  jsonc: "json",
  jsonl: "json",
  yml: "yaml",
  yaml: "yaml",
  toml: "toml",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  sql: "sql",
  css: "css",
  scss: "css",
  html: "html",
  htm: "html",
  xml: "html",
  svg: "html",
  md: "markdown",
  mdx: "markdown",
  c: "c",
  h: "c",
  cc: "cpp",
  cpp: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  swift: "swift",
  coax: "coax"
}

export function detectDiffLanguage(filePath: string | undefined): DiffLanguage | undefined {
  if (!filePath) return undefined
  const normalized = filePath.trim().replace(/^["']|["']$/g, "")
  if (normalized.length === 0) return undefined
  const base = normalized.split(/[\\/]/).pop() ?? normalized
  const lower = base.toLowerCase()
  if (lower === "makefile" || lower === "dockerfile") return "bash"
  const dot = lower.lastIndexOf(".")
  if (dot < 0 || dot === lower.length - 1) return undefined
  const ext = lower.slice(dot + 1)
  return EXTENSION_TO_LANGUAGE[ext]
}

const TS_JS_KEYWORDS = new Set([
  "as", "async", "await", "break", "case", "catch", "class", "const", "continue",
  "debugger", "declare", "default", "delete", "do", "else", "enum", "export",
  "extends", "false", "finally", "for", "from", "function", "if", "implements",
  "import", "in", "instanceof", "interface", "keyof", "let", "namespace", "new",
  "null", "of", "private", "protected", "public", "readonly", "return", "satisfies",
  "static", "super", "switch", "this", "throw", "true", "try", "type", "typeof",
  "undefined", "var", "void", "while", "yield"
])

const PY_KEYWORDS = new Set([
  "and", "as", "assert", "async", "await", "break", "class", "continue", "def",
  "del", "elif", "else", "except", "False", "finally", "for", "from", "global",
  "if", "import", "in", "is", "lambda", "match", "None", "nonlocal", "not", "or",
  "pass", "raise", "return", "True", "try", "while", "with", "yield"
])

const RUST_KEYWORDS = new Set([
  "as", "async", "await", "break", "const", "continue", "crate", "dyn", "else",
  "enum", "extern", "false", "fn", "for", "if", "impl", "in", "let", "loop",
  "match", "mod", "move", "mut", "pub", "ref", "return", "self", "Self", "static",
  "struct", "super", "trait", "true", "type", "unsafe", "use", "where", "while"
])

const GO_KEYWORDS = new Set([
  "break", "case", "chan", "const", "continue", "default", "defer", "else",
  "fallthrough", "false", "for", "func", "go", "goto", "if", "import", "interface",
  "map", "nil", "package", "range", "return", "select", "struct", "switch", "true",
  "type", "var"
])

const BASH_KEYWORDS = new Set([
  "case", "do", "done", "elif", "else", "esac", "export", "fi", "for", "function",
  "if", "in", "local", "readonly", "return", "select", "then", "until", "while"
])

const SQL_KEYWORDS = new Set([
  "SELECT", "FROM", "WHERE", "INSERT", "INTO", "VALUES", "UPDATE", "SET", "DELETE",
  "CREATE", "TABLE", "INDEX", "ALTER", "DROP", "JOIN", "LEFT", "RIGHT", "INNER",
  "OUTER", "ON", "AS", "AND", "OR", "NOT", "NULL", "TRUE", "FALSE", "ORDER", "BY",
  "GROUP", "HAVING", "LIMIT", "OFFSET", "DISTINCT", "UNION", "PRIMARY", "KEY"
])

const C_CPP_KEYWORDS = new Set([
  "auto", "bool", "break", "case", "catch", "char", "class", "const", "constexpr",
  "continue", "default", "delete", "do", "double", "else", "enum", "extern", "false",
  "float", "for", "goto", "if", "inline", "int", "long", "namespace", "new", "nullptr",
  "private", "protected", "public", "return", "short", "signed", "sizeof", "static",
  "struct", "switch", "template", "this", "throw", "true", "try", "typedef", "typename",
  "union", "unsigned", "using", "virtual", "void", "volatile", "while"
])

const SWIFT_KEYWORDS = new Set([
  "actor", "as", "async", "await", "break", "case", "catch", "class", "continue",
  "default", "defer", "do", "else", "enum", "extension", "false", "for", "func",
  "guard", "if", "import", "in", "init", "internal", "is", "let", "nil", "private",
  "protocol", "public", "repeat", "return", "self", "Self", "static", "struct",
  "switch", "throw", "throws", "true", "try", "typealias", "var", "where", "while"
])

const COAX_KEYWORDS = new Set([
  "and", "as", "break", "case", "const", "continue", "else", "enum", "export",
  "false", "fn", "for", "if", "import", "in", "let", "loop", "match", "mut",
  "not", "or", "pub", "return", "struct", "true", "type", "use", "var", "while"
])

const JSON_KEYWORDS = new Set(["true", "false", "null"])

const PRIMITIVE_TYPES = new Set([
  "string", "number", "boolean", "bigint", "symbol", "unknown", "never", "any",
  "object", "void", "usize", "isize", "i8", "i16", "i32", "i64", "u8", "u16", "u32",
  "u64", "f32", "f64", "str", "int", "float", "bool", "bytes", "uint", "int64",
  "uint64", "float64", "error", "byte", "rune"
])

function getKeywordSet(language?: DiffLanguage): ReadonlySet<string> | undefined {
  switch (language) {
    case "typescript":
    case "javascript":
      return TS_JS_KEYWORDS
    case "python":
      return PY_KEYWORDS
    case "rust":
      return RUST_KEYWORDS
    case "go":
      return GO_KEYWORDS
    case "bash":
      return BASH_KEYWORDS
    case "sql":
      return SQL_KEYWORDS
    case "c":
    case "cpp":
      return C_CPP_KEYWORDS
    case "swift":
      return SWIFT_KEYWORDS
    case "coax":
      return COAX_KEYWORDS
    case "json":
    case "yaml":
    case "toml":
      return JSON_KEYWORDS
    default:
      return undefined
  }
}

function usesHashComment(language?: DiffLanguage): boolean {
  return (
    language === "python" ||
    language === "bash" ||
    language === "yaml" ||
    language === "toml"
  )
}

function usesSlashComment(language?: DiffLanguage): boolean {
  return (
    language === "typescript" ||
    language === "javascript" ||
    language === "rust" ||
    language === "go" ||
    language === "c" ||
    language === "cpp" ||
    language === "swift" ||
    language === "coax" ||
    language === "css" ||
    language === "json"
  )
}

function coalesceSyntaxTokens(raw: ReadonlyArray<SyntaxToken>): ReadonlyArray<SyntaxToken> {
  const out: Array<SyntaxToken> = []
  for (const tok of raw) {
    if (tok.text.length === 0) continue
    const prev = out[out.length - 1]
    if (prev && prev.role === tok.role) {
      out[out.length - 1] = { text: prev.text + tok.text, role: prev.role }
    } else {
      out.push(tok)
    }
  }
  return out
}

/**
 * Lightweight, zero-dependency, single-line syntax tokenizer that preserves
 * every character verbatim and classifies tokens onto `PsionicThemeTokens.syntax`.
 */
export function tokenizeLineForSyntax(
  line: string,
  language?: DiffLanguage
): ReadonlyArray<SyntaxToken> {
  if (line.length === 0) return []
  if (!language) return [{ text: line, role: "plain" }]

  if (language === "markdown") {
    if (/^\s*#{1,6}\s/.test(line)) {
      return [{ text: line, role: "keyword" }]
    }
    if (/^\s*```/.test(line)) {
      return [{ text: line, role: "comment" }]
    }
  }

  const keywords = getKeywordSet(language)
  const hashComment = usesHashComment(language)
  const slashComment = usesSlashComment(language)
  const tokens: Array<SyntaxToken> = []

  let i = 0
  const len = line.length

  while (i < len) {
    const ch = line[i]!

    // Whitespace
    if (ch === " " || ch === "\t") {
      let end = i + 1
      while (end < len && (line[end] === " " || line[end] === "\t")) end += 1
      tokens.push({ text: line.slice(i, end), role: "plain" })
      i = end
      continue
    }

    // Line comments
    if (slashComment && ch === "/" && line[i + 1] === "/") {
      tokens.push({ text: line.slice(i), role: "comment" })
      break
    }
    if (slashComment && ch === "/" && line[i + 1] === "*") {
      const closeIdx = line.indexOf("*/", i + 2)
      const end = closeIdx >= 0 ? closeIdx + 2 : len
      tokens.push({ text: line.slice(i, end), role: "comment" })
      i = end
      continue
    }
    if (hashComment && ch === "#") {
      tokens.push({ text: line.slice(i), role: "comment" })
      break
    }
    if (language === "sql" && ch === "-" && line[i + 1] === "-") {
      tokens.push({ text: line.slice(i), role: "comment" })
      break
    }

    // Strings ("...", '...', `...`)
    if (ch === '"' || ch === "'" || (ch === "`" && (language === "typescript" || language === "javascript" || language === "go" || language === "bash"))) {
      const quote = ch
      let end = i + 1
      while (end < len) {
        if (line[end] === "\\" && end + 1 < len) {
          end += 2
          continue
        }
        if (line[end] === quote) {
          end += 1
          break
        }
        end += 1
      }
      const strText = line.slice(i, end)
      // In JSON, `"key":` is a property rather than a value string
      if (language === "json" && quote === '"') {
        let look = end
        while (look < len && (line[look] === " " || line[look] === "\t")) look += 1
        if (line[look] === ":") {
          tokens.push({ text: strText, role: "property" })
          i = end
          continue
        }
      }
      tokens.push({ text: strText, role: "string" })
      i = end
      continue
    }

    // Numbers
    if (ch >= "0" && ch <= "9") {
      let end = i + 1
      while (end < len && /[0-9a-fA-FxXoObB._eE+-]/.test(line[end]!)) {
        if ((line[end] === "+" || line[end] === "-") && line[end - 1] !== "e" && line[end - 1] !== "E") {
          break
        }
        end += 1
      }
      tokens.push({ text: line.slice(i, end), role: "number" })
      i = end
      continue
    }

    // Identifiers, keywords, types, functions, properties
    if (/[A-Za-z_$]/.test(ch)) {
      let end = i + 1
      while (end < len && /[A-Za-z0-9_$]/.test(line[end]!)) end += 1
      const word = line.slice(i, end)
      const prevNonSpace = (() => {
        for (let k = tokens.length - 1; k >= 0; k -= 1) {
          if (tokens[k]!.text.trim().length > 0) return tokens[k]!.text
        }
        return ""
      })()
      const nextChar = line[end]

      let role: SyntaxTokenRole = "plain"
      if (keywords?.has(language === "sql" ? word.toUpperCase() : word)) {
        role = "keyword"
      } else if (nextChar === "(") {
        role = "fn"
      } else if (prevNonSpace === ".") {
        role = "property"
      } else if (
        (language === "yaml" || language === "toml" || language === "css") &&
        nextChar === ":"
      ) {
        role = "property"
      } else if (PRIMITIVE_TYPES.has(word) || (/^[A-Z][A-Za-z0-9_]*$/.test(word) && word.length > 1)) {
        role = "type"
      }

      tokens.push({ text: word, role })
      i = end
      continue
    }

    // Operators
    if (/[=<>!+\-*/%&|^~?]/.test(ch)) {
      let end = i + 1
      while (end < len && /[=<>!&|+\-*/]/.test(line[end]!) && end - i < 3) {
        end += 1
      }
      tokens.push({ text: line.slice(i, end), role: "operator" })
      i = end
      continue
    }

    // Punctuation
    if (/[()[\]{}.,;:@]/.test(ch)) {
      tokens.push({ text: ch, role: "punctuation" })
      i += 1
      continue
    }

    tokens.push({ text: ch, role: "plain" })
    i += 1
  }

  return coalesceSyntaxTokens(tokens)
}

// ---------------------------------------------------------------------------
// 5. Diff Line Classification, Inline Tool Diffs & Git Diff Parsing
// ---------------------------------------------------------------------------

export function classifyDiffLine(line: string): ClassifiedDiffLine {
  if (
    line.startsWith("diff --git ") ||
    line.startsWith("+++ ") ||
    line.startsWith("--- ") ||
    line.startsWith("index ")
  ) {
    return { kind: "file", text: line }
  }
  if (line.startsWith("@@")) {
    return { kind: "hunk", text: line }
  }
  if (line.startsWith("+")) {
    return { kind: "add", text: line, content: line.slice(1) }
  }
  if (line.startsWith("-")) {
    return { kind: "del", text: line, content: line.slice(1) }
  }
  return { kind: "context", text: line, content: line.startsWith(" ") ? line.slice(1) : line }
}

function flattenHunksToClassifiedLines(
  hunks: ReadonlyArray<UnifiedDiffHunk>,
  options: {
    readonly filePath?: string | undefined
    readonly language?: DiffLanguage | undefined
    readonly maxLines?: number | undefined
    readonly omitTruncationLine?: boolean | undefined
  } = {}
): {
  readonly lines: ReadonlyArray<ClassifiedDiffLine>
  readonly truncated: boolean
} {
  const allLines: Array<ClassifiedDiffLine> = []
  for (let h = 0; h < hunks.length; h += 1) {
    const hunk = hunks[h]!
    if (h > 0) {
      allLines.push({
        kind: "hunk",
        text: "...",
        content: "...",
        isHunkSeparator: true,
        ...(options.filePath !== undefined ? { filePath: options.filePath } : {}),
        ...(options.language !== undefined ? { language: options.language } : {})
      })
    }
    for (const line of hunk.lines) {
      const prefix = line.kind === "add" ? "+ " : line.kind === "del" ? "- " : "  "
      allLines.push({
        kind: line.kind,
        text: `${prefix}${line.content}`,
        content: line.content,
        ...(line.oldLineNumber !== undefined ? { oldLineNumber: line.oldLineNumber } : {}),
        ...(line.newLineNumber !== undefined ? { newLineNumber: line.newLineNumber } : {}),
        ...(line.wordSegments !== undefined ? { wordSegments: line.wordSegments } : {}),
        ...(options.filePath !== undefined ? { filePath: options.filePath } : {}),
        ...(options.language !== undefined ? { language: options.language } : {})
      })
    }
  }

  const maxLines = options.maxLines
  if (maxLines !== undefined && allLines.length > maxLines) {
    const sliced = allLines.slice(0, maxLines)
    if (!options.omitTruncationLine) {
      const remaining = allLines.length - maxLines
      sliced.push({
        kind: "context",
        text: `… (+${remaining} more diff ${remaining === 1 ? "line" : "lines"})`,
        content: `… (+${remaining} more diff ${remaining === 1 ? "line" : "lines"})`
      })
    }
    return { lines: sliced, truncated: true }
  }

  return { lines: allLines, truncated: false }
}

/**
 * Build a full structured Myers unified diff from `edit` / `write` tool arguments,
 * including summary header, hunks, `...` separators, line numbers, paired-line
 * word-level highlight spans (`< 0.4` edit ratio), and detected language.
 */
export function buildStructuredInlineDiffFromToolArgs(
  toolName: string,
  rawArgs: string,
  options: InlineDiffOptions = {}
): StructuredInlineDiff | undefined {
  if (toolName !== "edit" && toolName !== "write") return undefined
  const decoded = Schema.decodeOption(EditToolDiffArgsSchema)(rawArgs.trim() || "{}")
  if (Option.isNone(decoded)) return undefined

  const args = decoded.value
  const filePath = (args.filePath ?? args.file_path ?? args.path ?? "").trim()
  const language = detectDiffLanguage(filePath)
  const rawStart = options.startLine ?? args.startLine ?? args.start_line
  const startLine =
    rawStart !== undefined && Number.isFinite(rawStart) && Math.floor(rawStart) >= 1
      ? Math.floor(rawStart)
      : 1
  const contextLines = options.contextLines ?? DEFAULT_DIFF_CONTEXT_LINES
  const maxWordEditRatio = options.maxWordEditRatio ?? WORD_DIFF_MAX_EDIT_RATIO

  if (toolName === "edit") {
    const oldRaw = args.oldString ?? args.old_string ?? ""
    const newRaw = args.newString ?? args.new_string ?? ""
    if (oldRaw.length === 0 && newRaw.length === 0) return undefined

    const oldLines = oldRaw.length > 0 ? oldRaw.split("\n") : []
    const newLines = newRaw.length > 0 ? newRaw.split("\n") : []
    const unified = buildUnifiedDiffHunks(oldLines, newLines, {
      contextLines,
      oldStartLine: startLine,
      newStartLine: startLine,
      maxWordEditRatio
    })
    const flattened = flattenHunksToClassifiedLines(unified.hunks, {
      filePath,
      language,
      maxLines: options.maxLines,
      omitTruncationLine: options.omitTruncationLine
    })
    return {
      filePath,
      toolName: "edit",
      ...(language !== undefined ? { language } : {}),
      ...(startLine > 1 ? { startLine } : {}),
      addedLines: unified.addedLines,
      removedLines: unified.removedLines,
      summary: unified.summary,
      hunks: unified.hunks,
      lines: flattened.lines,
      truncated: flattened.truncated
    }
  }

  // `write` tool: if oldString is provided (overwrite), run real Myers diff;
  // otherwise render newly written lines with line numbers & language tinting.
  const oldOverwrite = args.oldString ?? args.old_string
  const writtenRaw = args.content ?? ""
  if (oldOverwrite !== undefined) {
    const oldLines = oldOverwrite.length > 0 ? oldOverwrite.split("\n") : []
    const newLines = writtenRaw.length > 0 ? writtenRaw.split("\n") : []
    const unified = buildUnifiedDiffHunks(oldLines, newLines, {
      contextLines,
      oldStartLine: startLine,
      newStartLine: startLine,
      maxWordEditRatio
    })
    const flattened = flattenHunksToClassifiedLines(unified.hunks, {
      filePath,
      language,
      maxLines: options.maxLines,
      omitTruncationLine: options.omitTruncationLine
    })
    return {
      filePath,
      toolName: "write",
      ...(language !== undefined ? { language } : {}),
      ...(startLine > 1 ? { startLine } : {}),
      addedLines: unified.addedLines,
      removedLines: unified.removedLines,
      summary: unified.summary,
      hunks: unified.hunks,
      lines: flattened.lines,
      truncated: flattened.truncated
    }
  }

  const written = writtenRaw.length > 0 ? writtenRaw.split("\n") : []
  if (written.length === 0) return undefined

  const hunkLines: Array<UnifiedDiffLine> = written.map((content, idx) => ({
    kind: "add",
    content,
    newLineNumber: startLine + idx
  }))
  const hunk: UnifiedDiffHunk = {
    oldStart: startLine,
    oldCount: 0,
    newStart: startLine,
    newCount: written.length,
    header: `@@ -${startLine},0 +${startLine},${written.length} @@`,
    lines: hunkLines
  }

  const effectiveLimit =
    options.maxLines !== undefined ? options.maxLines : MAX_INLINE_WRITE_LINES
  const limit = Math.min(written.length, effectiveLimit)
  const classified: Array<ClassifiedDiffLine> = []
  for (let i = 0; i < limit; i += 1) {
    const content = written[i] ?? ""
    classified.push({
      kind: "add",
      text: `+ ${content}`,
      content,
      newLineNumber: startLine + i,
      ...(filePath.length > 0 ? { filePath } : {}),
      ...(language !== undefined ? { language } : {})
    })
  }
  const truncated = written.length > limit
  if (truncated && !options.omitTruncationLine) {
    const remaining = written.length - limit
    classified.push({
      kind: "context",
      text: `… (+${remaining} more ${remaining === 1 ? "line" : "lines"} written)`,
      content: `… (+${remaining} more ${remaining === 1 ? "line" : "lines"} written)`
    })
  }

  return {
    filePath,
    toolName: "write",
    ...(language !== undefined ? { language } : {}),
    ...(startLine > 1 ? { startLine } : {}),
    addedLines: written.length,
    removedLines: 0,
    summary: formatDiffSummary(written.length, 0),
    hunks: [hunk],
    lines: classified,
    truncated
  }
}

/**
 * Backward-compatible inline diff line extractor for `edit` / `write` tool calls,
 * powered by the real Myers unified hunk engine (3 context lines, `...` separators,
 * line numbers, paired-line word-level highlight spans, and detected language).
 */
export function buildInlineDiffFromToolArgs(
  toolName: string,
  rawArgs: string,
  maxLines: number = MAX_INLINE_DIFF_LINES
): ReadonlyArray<ClassifiedDiffLine> {
  const effectiveMax =
    toolName === "write" && maxLines === MAX_INLINE_DIFF_LINES
      ? Math.min(MAX_INLINE_WRITE_LINES, maxLines)
      : maxLines
  const structured = buildStructuredInlineDiffFromToolArgs(toolName, rawArgs, {
    maxLines: effectiveMax
  })
  return structured?.lines ?? []
}

/**
 * Reconstruct a full `StructuredInlineDiff` (with word-level highlight spans,
 * `...` hunk separators, line numbers, and language syntax tinting) from compact
 * `PersistedToolDiffMetadata` stored in JSONL transcripts across virtualization
 * remounts and `/resume`.
 */
export function buildInlineDiffFromPersistedDiff(
  persisted: PersistedToolDiffMetadata,
  options: InlineDiffOptions = {}
): StructuredInlineDiff {
  const language = detectDiffLanguage(persisted.filePath)
  const maxWordEditRatio = options.maxWordEditRatio ?? WORD_DIFF_MAX_EDIT_RATIO

  const persistedBase =
    persisted.startLine !== undefined &&
    Number.isFinite(persisted.startLine) &&
    Math.floor(persisted.startLine) >= 1
      ? Math.floor(persisted.startLine)
      : undefined
  const optionBase =
    options.startLine !== undefined &&
    Number.isFinite(options.startLine) &&
    Math.floor(options.startLine) >= 1
      ? Math.floor(options.startLine)
      : undefined

  const effectiveStartLine = optionBase ?? persistedBase ?? 1
  const firstHunk = persisted.hunks[0]
  let lineOffset = 0
  if (firstHunk) {
    if (optionBase !== undefined) {
      const actualHunkBase =
        persistedBase !== undefined &&
        (firstHunk.oldStart >= persistedBase || firstHunk.newStart >= persistedBase)
          ? persistedBase
          : 1
      lineOffset = optionBase - actualHunkBase
    } else if (
      persistedBase !== undefined &&
      persistedBase > 1 &&
      firstHunk.oldStart < persistedBase &&
      firstHunk.newStart < persistedBase
    ) {
      lineOffset = persistedBase - 1
    }
  }

  const hydratedHunks: Array<UnifiedDiffHunk> = persisted.hunks.map((hunk) => {
    const oldStart = Math.max(1, hunk.oldStart + lineOffset)
    const newStart = Math.max(1, hunk.newStart + lineOffset)
    let oldCursor = oldStart
    let newCursor = newStart
    const numberedLines: Array<UnifiedDiffLine> = hunk.lines.map((line) => {
      if (line.kind === "context") {
        const oldLineNumber =
          line.oldLineNumber !== undefined ? line.oldLineNumber + lineOffset : oldCursor
        const newLineNumber =
          line.newLineNumber !== undefined ? line.newLineNumber + lineOffset : newCursor
        oldCursor = oldLineNumber + 1
        newCursor = newLineNumber + 1
        return {
          kind: "context" as const,
          content: line.content,
          oldLineNumber,
          newLineNumber
        }
      }
      if (line.kind === "del") {
        const oldLineNumber =
          line.oldLineNumber !== undefined ? line.oldLineNumber + lineOffset : oldCursor
        oldCursor = oldLineNumber + 1
        return {
          kind: "del" as const,
          content: line.content,
          oldLineNumber
        }
      }
      const newLineNumber =
        line.newLineNumber !== undefined ? line.newLineNumber + lineOffset : newCursor
      newCursor = newLineNumber + 1
      return {
        kind: "add" as const,
        content: line.content,
        newLineNumber
      }
    })
    return {
      oldStart,
      oldCount: hunk.oldCount,
      newStart,
      newCount: hunk.newCount,
      header:
        lineOffset !== 0
          ? `@@ -${oldStart},${hunk.oldCount} +${newStart},${hunk.newCount} @@`
          : hunk.header,
      lines: attachPairedWordSegments(numberedLines, maxWordEditRatio)
    }
  })

  const flattened = flattenHunksToClassifiedLines(hydratedHunks, {
    filePath: persisted.filePath,
    language,
    maxLines: options.maxLines,
    omitTruncationLine: options.omitTruncationLine
  })

  return {
    filePath: persisted.filePath,
    toolName: persisted.toolName,
    ...(language !== undefined ? { language } : {}),
    ...(effectiveStartLine > 1 ? { startLine: effectiveStartLine } : {}),
    addedLines: persisted.addedLines,
    removedLines: persisted.removedLines,
    summary: persisted.summary || formatDiffSummary(persisted.addedLines, persisted.removedLines),
    hunks: hydratedHunks,
    lines: flattened.lines,
    truncated: Boolean(persisted.truncated) || flattened.truncated
  }
}

const GIT_HUNK_HEADER_RE = /^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@/

/**
 * Parse raw `git diff --no-color` lines into enriched `ClassifiedDiffLine[]`
 * with tracked file paths, detected languages, exact old/new line numbers,
 * and paired-line word-level highlight spans (`< 0.4` edit ratio).
 */
export function parseUnifiedGitDiffLines(
  rawLines: ReadonlyArray<string>,
  maxWordEditRatio: number = WORD_DIFF_MAX_EDIT_RATIO
): ReadonlyArray<ClassifiedDiffLine> {
  const enriched: Array<ClassifiedDiffLine> = []
  let currentFile: string | undefined
  let currentLang: DiffLanguage | undefined
  let oldNum = 0
  let newNum = 0
  let inHunk = false

  for (const raw of rawLines) {
    if (raw.startsWith("diff --git ")) {
      inHunk = false
      const match = /^diff --git a\/(.+?) b\/(.+)$/.exec(raw)
      if (match && match[2]) {
        currentFile = match[2]
        currentLang = detectDiffLanguage(currentFile)
      }
      enriched.push({
        kind: "file",
        text: raw,
        ...(currentFile !== undefined ? { filePath: currentFile } : {}),
        ...(currentLang !== undefined ? { language: currentLang } : {})
      })
      continue
    }
    if (raw.startsWith("+++ ")) {
      const candidate = raw.slice(4).trim()
      if (candidate !== "/dev/null") {
        currentFile = candidate.startsWith("b/") ? candidate.slice(2) : candidate
        currentLang = detectDiffLanguage(currentFile)
      }
      enriched.push({
        kind: "file",
        text: raw,
        ...(currentFile !== undefined ? { filePath: currentFile } : {}),
        ...(currentLang !== undefined ? { language: currentLang } : {})
      })
      continue
    }
    if (raw.startsWith("--- ") || raw.startsWith("index ")) {
      enriched.push({
        kind: "file",
        text: raw,
        ...(currentFile !== undefined ? { filePath: currentFile } : {}),
        ...(currentLang !== undefined ? { language: currentLang } : {})
      })
      continue
    }
    if (raw.startsWith("@@")) {
      const match = GIT_HUNK_HEADER_RE.exec(raw)
      if (match && match[1] && match[3]) {
        oldNum = Number.parseInt(match[1], 10)
        newNum = Number.parseInt(match[3], 10)
        inHunk = true
      }
      enriched.push({
        kind: "hunk",
        text: raw,
        content: raw,
        ...(currentFile !== undefined ? { filePath: currentFile } : {}),
        ...(currentLang !== undefined ? { language: currentLang } : {})
      })
      continue
    }
    if (inHunk && raw.startsWith("+")) {
      const content = raw.slice(1)
      enriched.push({
        kind: "add",
        text: raw,
        content,
        newLineNumber: newNum,
        ...(currentFile !== undefined ? { filePath: currentFile } : {}),
        ...(currentLang !== undefined ? { language: currentLang } : {})
      })
      newNum += 1
      continue
    }
    if (inHunk && raw.startsWith("-")) {
      const content = raw.slice(1)
      enriched.push({
        kind: "del",
        text: raw,
        content,
        oldLineNumber: oldNum,
        ...(currentFile !== undefined ? { filePath: currentFile } : {}),
        ...(currentLang !== undefined ? { language: currentLang } : {})
      })
      oldNum += 1
      continue
    }
    if (inHunk && raw.startsWith("\\")) {
      enriched.push({ kind: "context", text: raw, content: raw })
      continue
    }
    if (inHunk) {
      const content = raw.startsWith(" ") ? raw.slice(1) : raw
      enriched.push({
        kind: "context",
        text: raw,
        content,
        oldLineNumber: oldNum,
        newLineNumber: newNum,
        ...(currentFile !== undefined ? { filePath: currentFile } : {}),
        ...(currentLang !== undefined ? { language: currentLang } : {})
      })
      oldNum += 1
      newNum += 1
      continue
    }
    enriched.push(classifyDiffLine(raw))
  }

  // Attach paired-line word-level highlights for contiguous del/add runs
  let idx = 0
  while (idx < enriched.length) {
    if (enriched[idx]!.kind !== "del") {
      idx += 1
      continue
    }
    const delStart = idx
    while (idx < enriched.length && enriched[idx]!.kind === "del") idx += 1
    const delEnd = idx
    const addStart = idx
    while (idx < enriched.length && enriched[idx]!.kind === "add") idx += 1
    const addEnd = idx

    const pairCount = Math.min(delEnd - delStart, addEnd - addStart)
    for (let p = 0; p < pairCount; p += 1) {
      const delLine = enriched[delStart + p]!
      const addLine = enriched[addStart + p]!
      const delContent = delLine.content ?? stripDiffMarkerPrefix(delLine.text, "del")
      const addContent = addLine.content ?? stripDiffMarkerPrefix(addLine.text, "add")
      const wordDiff = computeWordLevelDiff(delContent, addContent, maxWordEditRatio)
      if (wordDiff.applied) {
        enriched[delStart + p] = { ...delLine, wordSegments: wordDiff.oldSegments }
        enriched[addStart + p] = { ...addLine, wordSegments: wordDiff.newSegments }
      }
    }
  }

  return enriched
}

export async function readWorkspaceGitDiff(
  cwd: string,
  options: { readonly staged?: boolean | undefined; readonly maxLines?: number | undefined } = {}
): Promise<{
  readonly ok: boolean
  readonly lines: ReadonlyArray<ClassifiedDiffLine>
  readonly summary: string
  readonly addedLines?: number | undefined
  readonly removedLines?: number | undefined
}> {
  const args = options.staged ? ["diff", "--staged", "--no-color"] : ["diff", "--no-color"]
  try {
    const { stdout } = await execFileAsync("git", args, {
      cwd,
      timeout: 10_000,
      maxBuffer: 2 * 1024 * 1024
    })
    const trimmed = stdout.trimEnd()
    if (trimmed.length === 0) {
      return {
        ok: true,
        lines: [],
        summary: options.staged ? "No staged changes." : "Working tree clean (no unstaged diff).",
        addedLines: 0,
        removedLines: 0
      }
    }
    const rawLines = trimmed.split("\n")
    const limit = options.maxLines ?? MAX_GIT_DIFF_LINES
    const parsed = parseUnifiedGitDiffLines(rawLines.slice(0, limit))
    const sliced = [...parsed]
    if (rawLines.length > limit) {
      sliced.push({
        kind: "context",
        text: `… [truncated ${rawLines.length - limit} additional diff lines]`
      })
    }
    let added = 0
    let removed = 0
    for (const l of rawLines) {
      if (l.startsWith("+") && !l.startsWith("+++ ")) added += 1
      else if (l.startsWith("-") && !l.startsWith("--- ")) removed += 1
    }
    return {
      ok: true,
      lines: sliced,
      summary: `${options.staged ? "Staged" : "Working tree"} diff: ${formatDiffSummary(added, removed)} (+${added} -${removed}, ${rawLines.length} lines)`,
      addedLines: added,
      removedLines: removed
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    return { ok: false, lines: [], summary: `git diff failed: ${msg}` }
  }
}

// ---------------------------------------------------------------------------
// 6. Theme-Derived Diff Tint Palette & Selectable-Safe Render Row Builder
// ---------------------------------------------------------------------------

function parseHexRgb(hex: string): readonly [number, number, number] | undefined {
  const m = /^#([0-9a-fA-F]{6})$/.exec(hex.trim())
  if (!m || !m[1]) return undefined
  const num = Number.parseInt(m[1], 16)
  return [(num >> 16) & 0xff, (num >> 8) & 0xff, num & 0xff]
}

function formatHexRgb(r: number, g: number, b: number): string {
  const clamp = (v: number): string =>
    Math.max(0, Math.min(255, Math.round(v)))
      .toString(16)
      .padStart(2, "0")
  return `#${clamp(r)}${clamp(g)}${clamp(b)}`
}

function blendHex(baseHex: string, tintHex: string, alpha: number): string | undefined {
  const base = parseHexRgb(baseHex)
  const tint = parseHexRgb(tintHex)
  if (!base || !tint) return undefined
  const inv = 1 - alpha
  return formatHexRgb(
    base[0] * inv + tint[0] * alpha,
    base[1] * inv + tint[1] * alpha,
    base[2] * inv + tint[2] * alpha
  )
}

function relativeLuminance(rgb: readonly [number, number, number]): number {
  return (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255
}

function isGrayscaleHex(hex: string): boolean {
  const rgb = parseHexRgb(hex)
  if (!rgb) return false
  return Math.max(rgb[0], rgb[1], rgb[2]) - Math.min(rgb[0], rgb[1], rgb[2]) <= 4
}

/**
 * Derive subtle line wash and crisp word-highlight background colors purely
 * from `PsionicThemeTokens` so dark, light, daltonized, and mono themes all
 * render cleanly without hardcoded raw hex palettes.
 */
export function computeDiffTintPalette(theme: PsionicThemeTokens): DiffTintPalette {
  const groundRgb = parseHexRgb(theme.surface.ground)
  const isLight = groundRgb ? relativeLuminance(groundRgb) >= 0.5 : false
  const isMono =
    isGrayscaleHex(theme.feedback.success) && isGrayscaleHex(theme.feedback.error)

  if (isMono) {
    return {
      isMono: true,
      isLight,
      addWordBg: theme.surface.inlineCode,
      delWordBg: theme.surface.inlineCode
    }
  }

  const lineAlpha = isLight ? 0.12 : 0.14
  const wordAlpha = isLight ? 0.30 : 0.36
  return {
    isMono: false,
    isLight,
    addLineBg: blendHex(theme.surface.ground, theme.feedback.success, lineAlpha),
    addWordBg: blendHex(theme.surface.ground, theme.feedback.success, wordAlpha),
    delLineBg: blendHex(theme.surface.ground, theme.feedback.error, lineAlpha),
    delWordBg: blendHex(theme.surface.ground, theme.feedback.error, wordAlpha)
  }
}

function stripDiffMarkerPrefix(text: string, kind: DiffLineKind): string {
  if (kind === "add") {
    if (text.startsWith("+ ")) return text.slice(2)
    if (text.startsWith("+")) return text.slice(1)
  } else if (kind === "del") {
    if (text.startsWith("- ")) return text.slice(2)
    if (text.startsWith("-")) return text.slice(1)
  } else if (kind === "context") {
    if (text.startsWith("  ")) return text.slice(2)
    if (text.startsWith(" ")) return text.slice(1)
  }
  return text
}

function syntaxRoleColor(
  role: SyntaxTokenRole,
  theme: PsionicThemeTokens,
  fallbackFg: string
): string {
  switch (role) {
    case "keyword":
      return theme.syntax.keyword
    case "string":
      return theme.syntax.string
    case "comment":
      return theme.syntax.comment
    case "number":
      return theme.syntax.number
    case "type":
      return theme.syntax.type
    case "fn":
      return theme.syntax.fn
    case "property":
      return theme.syntax.property
    case "operator":
      return theme.syntax.operator
    case "punctuation":
      return theme.syntax.punctuation
    default:
      return fallbackFg
  }
}

interface StyledSpan {
  readonly text: string
  readonly role: SyntaxTokenRole
  readonly changed: boolean
}

function mergeSyntaxAndWordSpans(
  syntaxTokens: ReadonlyArray<SyntaxToken>,
  wordSegments: ReadonlyArray<WordDiffSegment> | undefined
): ReadonlyArray<StyledSpan> {
  if (!wordSegments || wordSegments.length === 0) {
    return syntaxTokens.map((tok) => ({ text: tok.text, role: tok.role, changed: false }))
  }

  // Build flat char-offset intervals and intersect in linear time
  const spans: Array<StyledSpan> = []
  let sIdx = 0
  let sOff = 0
  let wIdx = 0
  let wOff = 0

  while (sIdx < syntaxTokens.length && wIdx < wordSegments.length) {
    const sTok = syntaxTokens[sIdx]!
    const wSeg = wordSegments[wIdx]!
    const sRem = sTok.text.length - sOff
    const wRem = wSeg.text.length - wOff
    const take = Math.min(sRem, wRem)

    if (take > 0) {
      spans.push({
        text: sTok.text.slice(sOff, sOff + take),
        role: sTok.role,
        changed: wSeg.changed
      })
    }

    sOff += take
    wOff += take
    if (sOff >= sTok.text.length) {
      sIdx += 1
      sOff = 0
    }
    if (wOff >= wSeg.text.length) {
      wIdx += 1
      wOff = 0
    }
  }

  return spans
}

function buildStyledDiffContent(
  content: string,
  kind: DiffLineKind,
  theme: PsionicThemeTokens,
  palette: DiffTintPalette,
  language?: DiffLanguage,
  wordSegments?: ReadonlyArray<WordDiffSegment>
): { readonly styled: StyledText; readonly lineBg?: string | undefined; readonly hasWordHighlight: boolean } {
  const displayContent = content.length > 0 ? content : " "

  if (kind === "file") {
    return {
      styled: new StyledText([bold(fg(theme.text.primary)(displayContent))]),
      hasWordHighlight: false
    }
  }
  if (kind === "hunk") {
    return {
      styled: new StyledText([dim(fg(theme.syntax.type)(displayContent))]),
      hasWordHighlight: false
    }
  }

  const lineBg =
    kind === "add" ? palette.addLineBg : kind === "del" ? palette.delLineBg : undefined
  const wordBg =
    kind === "add" ? palette.addWordBg : kind === "del" ? palette.delWordBg : undefined
  const baseFg =
    kind === "context"
      ? theme.text.muted
      : language
        ? theme.syntax.code
        : kind === "add"
          ? theme.feedback.success
          : theme.feedback.error

  const syntaxTokens =
    content.length > 0
      ? tokenizeLineForSyntax(content, language)
      : [{ text: " ", role: "plain" as const }]
  const spans = mergeSyntaxAndWordSpans(
    syntaxTokens,
    content.length > 0 ? wordSegments : undefined
  )

  let hasWordHighlight = false
  const chunks: Array<TextChunk> = spans.map((span) => {
    const color =
      kind === "context" && !language
        ? theme.text.muted
        : syntaxRoleColor(span.role, theme, baseFg)

    let chunk = fg(color)(span.text)
    if (span.changed) {
      hasWordHighlight = true
      chunk = bold(chunk)
      if (palette.isMono) {
        chunk = underline(chunk)
      }
      if (wordBg) {
        chunk = bg(wordBg)(chunk)
      }
    } else if (lineBg) {
      chunk = bg(lineBg)(chunk)
    }
    return chunk
  })

  return {
    styled: new StyledText(chunks),
    lineBg,
    hasWordHighlight
  }
}

function buildSummaryStyledText(
  summaryText: string,
  addedLines: number | undefined,
  removedLines: number | undefined,
  theme: PsionicThemeTokens
): StyledText {
  if (addedLines === undefined && removedLines === undefined) {
    return new StyledText([bold(fg(theme.text.secondary)(summaryText))])
  }
  const added = Math.max(0, Math.floor(addedLines ?? 0))
  const removed = Math.max(0, Math.floor(removedLines ?? 0))
  const chunks: Array<TextChunk> = []

  if (added > 0 && removed > 0) {
    chunks.push(
      fg(theme.text.secondary)("Added "),
      bold(fg(theme.feedback.success)(String(added))),
      fg(theme.text.secondary)(` ${added === 1 ? "line" : "lines"}, removed `),
      bold(fg(theme.feedback.error)(String(removed))),
      fg(theme.text.secondary)(` ${removed === 1 ? "line" : "lines"}`)
    )
  } else if (added > 0) {
    chunks.push(
      fg(theme.text.secondary)("Added "),
      bold(fg(theme.feedback.success)(String(added))),
      fg(theme.text.secondary)(` ${added === 1 ? "line" : "lines"}`)
    )
  } else if (removed > 0) {
    chunks.push(
      fg(theme.text.secondary)("Removed "),
      bold(fg(theme.feedback.error)(String(removed))),
      fg(theme.text.secondary)(` ${removed === 1 ? "line" : "lines"}`)
    )
  } else {
    chunks.push(fg(theme.text.muted)(summaryText || "No changes"))
  }

  return new StyledText(chunks)
}

function computeGutterLayout(
  lines: ReadonlyArray<ClassifiedDiffLine>,
  explicitShowLineNumbers?: boolean
): DiffGutterLayout {
  let maxOld = 0
  let maxNew = 0
  for (const line of lines) {
    if (line.oldLineNumber !== undefined && line.oldLineNumber > maxOld) {
      maxOld = line.oldLineNumber
    }
    if (line.newLineNumber !== undefined && line.newLineNumber > maxNew) {
      maxNew = line.newLineNumber
    }
  }
  const hasAny = maxOld > 0 || maxNew > 0
  const showLineNumbers = explicitShowLineNumbers ?? hasAny
  if (!showLineNumbers) {
    return { showLineNumbers: false, oldColWidth: 0, newColWidth: 0, gutterWidth: 0 }
  }
  const oldColWidth = Math.max(2, String(Math.max(1, maxOld)).length)
  const newColWidth = Math.max(2, String(Math.max(1, maxNew)).length)
  // Format: "<oldCol> <newCol> " (right-aligned old + 1 space + right-aligned new + 1 trailing space)
  return {
    showLineNumbers: true,
    oldColWidth,
    newColWidth,
    gutterWidth: oldColWidth + 1 + newColWidth + 1
  }
}

function formatLineNumberGutter(
  line: ClassifiedDiffLine,
  layout: DiffGutterLayout
): string {
  if (!layout.showLineNumbers) return ""
  if (line.isHunkSeparator || (line.kind === "hunk" && line.text.trim() === "...")) {
    return `${" ".repeat(layout.oldColWidth)} ${" ".repeat(layout.newColWidth)} `
  }
  const oldStr =
    line.oldLineNumber !== undefined
      ? String(line.oldLineNumber).padStart(layout.oldColWidth, " ")
      : " ".repeat(layout.oldColWidth)
  const newStr =
    line.newLineNumber !== undefined
      ? String(line.newLineNumber).padStart(layout.newColWidth, " ")
      : " ".repeat(layout.newColWidth)
  return `${oldStr} ${newStr} `
}

/**
 * Pure render planner backing `createDiffBlockRenderable`. Produces exact
 * right-aligned `selectable: false` line-number gutters, `selectable: false`
 * diff markers, language-tinted + word-highlighted `StyledText` chunks, and
 * optional summary header row.
 */
export function buildDiffRenderRows(
  lines: ReadonlyArray<ClassifiedDiffLine>,
  theme: PsionicThemeTokens,
  options: DiffRenderOptions = {}
): DiffRenderPlan {
  const palette = computeDiffTintPalette(theme)
  const gutterLayout = computeGutterLayout(lines, options.showLineNumbers)
  const defaultLanguage = options.language ?? detectDiffLanguage(options.filePath)

  let summaryRow: DiffRenderRow | undefined
  if (options.showSummary || options.summary !== undefined) {
    let added = options.addedLines
    let removed = options.removedLines
    if (added === undefined && removed === undefined) {
      let aCount = 0
      let rCount = 0
      for (const l of lines) {
        if (l.kind === "add") aCount += 1
        else if (l.kind === "del") rCount += 1
      }
      added = aCount
      removed = rCount
    }
    const summaryText =
      options.summary ?? formatDiffSummary(added ?? 0, removed ?? 0)
    summaryRow = {
      kind: "summary",
      gutterText: "",
      gutterSelectable: false,
      markerText: "",
      markerSelectable: false,
      contentText: summaryText,
      contentSelectable: true,
      contentStyled: buildSummaryStyledText(summaryText, added, removed, theme)
    }
  }

  const rows: Array<DiffRenderRow> = lines.map((item) => {
    const isHunkSeparator =
      Boolean(item.isHunkSeparator) || (item.kind === "hunk" && item.text.trim() === "...")
    const language = item.language ?? detectDiffLanguage(item.filePath) ?? defaultLanguage
    const content =
      item.content !== undefined
        ? item.content
        : isHunkSeparator
          ? "..."
          : stripDiffMarkerPrefix(item.text, item.kind)

    const gutterText = formatLineNumberGutter(item, gutterLayout)
    const markerText =
      item.kind === "add"
        ? "+ "
        : item.kind === "del"
          ? "- "
          : (item.kind === "context" || isHunkSeparator) && gutterLayout.showLineNumbers
            ? "  "
            : ""

    const rendered = buildStyledDiffContent(
      isHunkSeparator ? "..." : content,
      item.kind,
      theme,
      palette,
      language,
      item.wordSegments
    )

    return {
      kind: item.kind,
      gutterText,
      gutterSelectable: false,
      markerText,
      markerSelectable: false,
      contentText: isHunkSeparator ? "..." : content,
      contentSelectable: !isHunkSeparator,
      contentStyled: rendered.styled,
      ...(rendered.lineBg !== undefined ? { lineBg: rendered.lineBg } : {}),
      ...(item.oldLineNumber !== undefined ? { oldLineNumber: item.oldLineNumber } : {}),
      ...(item.newLineNumber !== undefined ? { newLineNumber: item.newLineNumber } : {}),
      ...(isHunkSeparator ? { isHunkSeparator: true } : {}),
      ...(rendered.hasWordHighlight ? { hasWordHighlight: true } : {})
    }
  })

  return {
    gutterLayout,
    ...(summaryRow !== undefined ? { summaryRow } : {}),
    rows
  }
}

export function createDiffBlockRenderable(
  renderer: CliRenderer,
  theme: PsionicThemeTokens,
  lines: ReadonlyArray<ClassifiedDiffLine>,
  options: DiffRenderOptions = {}
): BoxRenderable {
  const plan = buildDiffRenderRows(lines, theme, options)

  const box = new BoxRenderable(renderer, {
    width: "100%",
    flexDirection: "column",
    paddingLeft: options.indentLeft ?? 3,
    paddingRight: 1
  })

  if (plan.summaryRow) {
    box.add(
      new TextRenderable(renderer, {
        content: plan.summaryRow.contentStyled,
        width: "100%",
        wrapMode: "word",
        selectable: true
      })
    )
  }

  for (const row of plan.rows) {
    if (row.kind === "file" || (row.kind === "hunk" && !row.isHunkSeparator)) {
      box.add(
        new TextRenderable(renderer, {
          content: row.contentStyled,
          width: "100%",
          wrapMode: "word",
          selectable: row.contentSelectable
        })
      )
      continue
    }

    const lineRow = new BoxRenderable(renderer, {
      width: "100%",
      flexDirection: "row",
      alignItems: "flex-start"
    })

    if (plan.gutterLayout.showLineNumbers) {
      lineRow.add(
        new TextRenderable(renderer, {
          content: row.gutterText,
          fg: theme.text.subtle,
          width: plan.gutterLayout.gutterWidth,
          flexShrink: 0,
          textAlign: "right",
          selectable: false
        })
      )
    }

    if (row.markerText.length > 0) {
      const markerFg =
        row.kind === "add"
          ? theme.feedback.success
          : row.kind === "del"
            ? theme.feedback.error
            : theme.text.subtle
      lineRow.add(
        new TextRenderable(renderer, {
          content: row.markerText,
          fg: markerFg,
          ...(row.lineBg !== undefined ? { bg: row.lineBg } : {}),
          width: row.markerText.length,
          flexShrink: 0,
          selectable: false
        })
      )
    }

    lineRow.add(
      new TextRenderable(renderer, {
        content: row.contentStyled,
        ...(row.lineBg !== undefined ? { bg: row.lineBg } : {}),
        flexGrow: 1,
        wrapMode: "word",
        selectable: row.contentSelectable
      })
    )

    box.add(lineRow)
  }

  return box
}
