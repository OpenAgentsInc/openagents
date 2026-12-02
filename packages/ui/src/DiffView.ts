import { Mount, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import {
  DiffReviewCommentChip,
  isTestFilePath,
  WorkspaceCommitSummary,
  WorkspaceDiffFile,
  WorkspaceDiffRepoSummary,
  WorkspaceDiffSourceSchema,
  WorkspaceTurnCheckpointSummary,
  type WorkspaceDiffSource
} from "@openagentsinc/shared/workspace.ts"
import { Badge } from "./Badge.ts"
import { CopyButton } from "./Button.ts"
import { Icon } from "./Icon.ts"

export interface ParsedDiffLine {
  readonly kind: "hunk" | "add" | "del" | "ctx" | "meta"
  readonly oldNum: number | null
  readonly newNum: number | null
  readonly text: string
}

const isGitHeaderBoilerplate = (raw: string): boolean =>
  raw.startsWith("diff --git ") ||
  raw.startsWith("index ") ||
  raw.startsWith("--- ") ||
  raw.startsWith("+++ ") ||
  raw === "---" ||
  raw === "+++" ||
  raw.startsWith("new file mode ") ||
  raw.startsWith("deleted file mode ") ||
  raw.startsWith("old mode ") ||
  raw.startsWith("new mode ") ||
  raw.startsWith("similarity index ") ||
  raw.startsWith("dissimilarity index ") ||
  raw.startsWith("rename from ") ||
  raw.startsWith("rename to ") ||
  raw.startsWith("copy from ") ||
  raw.startsWith("copy to ")

/**
 * Parses a unified git patch into structured diff lines while stripping raw git
 * header boilerplate (`diff --git`, `index`, `--- a/...`, `+++ b/...`, file mode
 * lines, rename headers) so rendered diff cards stay focused on actual hunks.
 */
export const parseUnifiedDiffLines = (patch: string): ReadonlyArray<ParsedDiffLine> => {
  const out: Array<ParsedDiffLine> = []
  let oldLine = 0
  let newLine = 0
  let inHunk = false
  for (const raw of patch.split("\n")) {
    if (raw.startsWith("diff --git ")) {
      inHunk = false
      continue
    }
    if (raw.startsWith("@@")) {
      const m = /@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw)
      if (m) {
        oldLine = Number(m[1])
        newLine = Number(m[2])
      }
      inHunk = true
      out.push({ kind: "hunk", oldNum: null, newNum: null, text: raw })
    } else if (!inHunk && isGitHeaderBoilerplate(raw)) {
      continue
    } else if (raw.startsWith("\\ ")) {
      out.push({ kind: "meta", oldNum: null, newNum: null, text: raw })
    } else if (raw.startsWith("+")) {
      inHunk = true
      out.push({ kind: "add", oldNum: null, newNum: newLine, text: raw })
      newLine += 1
    } else if (raw.startsWith("-")) {
      inHunk = true
      out.push({ kind: "del", oldNum: oldLine, newNum: null, text: raw })
      oldLine += 1
    } else if (raw.length > 0) {
      inHunk = true
      out.push({ kind: "ctx", oldNum: oldLine, newNum: newLine, text: raw })
      oldLine += 1
      newLine += 1
    }
  }
  return out
}

// ---- Middle-Truncating Path Formatting ----

/**
 * Middle-truncates long workspace file paths so the basename/filename is ALWAYS
 * visible (e.g. `deploy/sandbox/cloudbuild-canary.yaml` -> `deploy/…/cloudbuild-canary.yaml`).
 */
export const middleTruncateFilePath = (filePath: string, maxLength = 34): string => {
  const normalized = filePath.replace(/\\/g, "/").trim()
  if (normalized.length <= maxLength) return normalized
  const parts = normalized.split("/").filter((part) => part.length > 0)
  if (parts.length <= 1) return normalized
  const basename = parts[parts.length - 1]!
  const first = parts[0]!
  if (parts.length >= 3) {
    const firstAndBase = `${first}/…/${basename}`
    if (firstAndBase.length <= maxLength) {
      return firstAndBase
    }
  }
  const ellipsisBase = `…/${basename}`
  if (parts.length === 2) {
    const budgetForFirst = maxLength - basename.length - 2 // "…/"
    if (budgetForFirst >= 3) {
      return `${first.slice(0, budgetForFirst)}…/${basename}`
    }
  }
  return ellipsisBase
}

const renderMiddleTruncatedPath = <Msg>(
  h: Html.H<Msg>,
  filePath: string,
  maxLength = 34
) => {
  const display = middleTruncateFilePath(filePath, maxLength)
  const lastSlash = display.lastIndexOf("/")
  const dirPart = lastSlash >= 0 ? display.slice(0, lastSlash + 1) : ""
  const filePart = lastSlash >= 0 ? display.slice(lastSlash + 1) : display
  return h.span
    .class("oa-diff-path-text")
    .attrs({
      title: filePath,
      "data-full-path": filePath,
      "data-display-path": display
    })
    .children(
      dirPart.length > 0 ? h.span.class("oa-diff-path-dir").children(dirPart) : null,
      h.span.class("oa-diff-path-file").children(filePart)
    )
}

// ---- Zero-Dependency Monochrome Syntax Highlighter ----

export type SyntaxTokenKind = "plain" | "keyword" | "string" | "comment" | "number" | "type"

export interface SyntaxToken {
  readonly kind: SyntaxTokenKind
  readonly text: string
}

const SYNTAX_KEYWORDS: ReadonlySet<string> = new Set([
  "const",
  "let",
  "var",
  "function",
  "return",
  "if",
  "else",
  "for",
  "while",
  "do",
  "switch",
  "case",
  "break",
  "continue",
  "default",
  "import",
  "export",
  "from",
  "as",
  "type",
  "interface",
  "class",
  "extends",
  "implements",
  "new",
  "this",
  "super",
  "async",
  "await",
  "yield",
  "try",
  "catch",
  "finally",
  "throw",
  "typeof",
  "instanceof",
  "in",
  "of",
  "void",
  "null",
  "undefined",
  "true",
  "false",
  "readonly",
  "private",
  "public",
  "protected",
  "static",
  "enum",
  "namespace",
  "satisfies",
  "declare",
  "abstract",
  "def",
  "elif",
  "lambda",
  "pass",
  "with",
  "raise",
  "None",
  "True",
  "False",
  "and",
  "or",
  "not",
  "fn",
  "pub",
  "mut",
  "struct",
  "impl",
  "trait",
  "match",
  "use",
  "mod",
  "crate",
  "where",
  "loop",
  "move",
  "ref",
  "func",
  "package",
  "defer",
  "chan",
  "select",
  "range",
  "map",
  "go",
  "end",
  "module",
  "require",
  "SELECT",
  "FROM",
  "WHERE",
  "INSERT",
  "UPDATE",
  "DELETE",
  "CREATE",
  "TABLE",
  "JOIN",
  "ON",
  "ORDER",
  "GROUP",
  "BY",
  "LIMIT"
])

const SYNTAX_BUILTIN_TYPES: ReadonlySet<string> = new Set([
  "string",
  "number",
  "boolean",
  "unknown",
  "never",
  "any",
  "bigint",
  "symbol",
  "object",
  "Promise",
  "Record",
  "ReadonlyArray",
  "ReadonlySet",
  "ReadonlyMap",
  "Array",
  "Map",
  "Set",
  "Effect",
  "Layer",
  "Schema",
  "Option",
  "Either",
  "Stream",
  "Error",
  "Date",
  "URL",
  "Response",
  "Request",
  "HTMLElement",
  "i8",
  "i16",
  "i32",
  "i64",
  "u8",
  "u16",
  "u32",
  "u64",
  "usize",
  "isize",
  "f32",
  "f64",
  "bool",
  "str",
  "String",
  "Vec",
  "Result",
  "int",
  "float",
  "dict",
  "list",
  "tuple",
  "bytes"
])

const resolveCommentStyle = (
  languageHint?: string
): { readonly hash: boolean; readonly slash: boolean; readonly dash: boolean; readonly yamlKey: boolean } => {
  const hint = (languageHint ?? "").trim().toLowerCase()
  const ext = hint.includes(".") ? hint.slice(hint.lastIndexOf(".") + 1) : hint
  if (ext === "yaml" || ext === "yml") {
    return { hash: true, slash: false, dash: false, yamlKey: true }
  }
  if (
    ext === "py" ||
    ext === "python" ||
    ext === "sh" ||
    ext === "bash" ||
    ext === "zsh" ||
    ext === "shell" ||
    ext === "toml" ||
    ext === "rb" ||
    ext === "ruby" ||
    ext === "dockerfile" ||
    ext === "makefile" ||
    ext === "env" ||
    ext === "ini" ||
    ext === "conf"
  ) {
    return { hash: true, slash: false, dash: false, yamlKey: false }
  }
  if (ext === "sql" || ext === "lua" || ext === "hs") {
    return { hash: false, slash: false, dash: true, yamlKey: false }
  }
  if (ext === "md" || ext === "mdx" || ext === "markdown" || ext === "txt" || ext === "text") {
    return { hash: false, slash: false, dash: false, yamlKey: false }
  }
  if (ext === "css" || ext === "scss" || ext === "less") {
    return { hash: false, slash: true, dash: false, yamlKey: false }
  }
  if (ext === "json" || ext === "jsonc") {
    return { hash: false, slash: true, dash: false, yamlKey: false }
  }
  return { hash: false, slash: true, dash: false, yamlKey: false }
}

const isIdentStart = (ch: string): boolean => /[A-Za-z_$]/.test(ch)
const isIdentPart = (ch: string): boolean => /[A-Za-z0-9_$]/.test(ch)
const isDigit = (ch: string): boolean => ch >= "0" && ch <= "9"
const isPascalTypeName = (word: string): boolean =>
  word.length >= 2 &&
  word[0]! >= "A" &&
  word[0]! <= "Z" &&
  /[a-z]/.test(word)

const pushToken = (out: Array<SyntaxToken>, kind: SyntaxTokenKind, text: string): void => {
  if (text.length === 0) return
  const prev = out[out.length - 1]
  if (prev && prev.kind === kind) {
    out[out.length - 1] = { kind, text: prev.text + text }
  } else {
    out.push({ kind, text })
  }
}

/**
 * Lossless single-pass tokenizer for lightweight monochrome syntax highlighting
 * across DiffView hunks and FileEditor code views. Concatenating every returned
 * token's `text` ALWAYS reproduces the exact input string.
 */
export const tokenizeCodeLine = (
  code: string,
  languageHint?: string
): ReadonlyArray<SyntaxToken> => {
  if (code.length === 0) return []
  if (code.length > 1000) return [{ kind: "plain", text: code }]

  const style = resolveCommentStyle(languageHint)
  const out: Array<SyntaxToken> = []
  let i = 0
  const len = code.length

  // YAML key highlighting (e.g. `  steps:` or `  - name: value`)
  if (style.yamlKey) {
    const keyMatch = /^(\s*(?:-\s+)?)([A-Za-z0-9_.-]+)(\s*:)/.exec(code)
    if (keyMatch) {
      pushToken(out, "plain", keyMatch[1]!)
      pushToken(out, "keyword", keyMatch[2]!)
      pushToken(out, "plain", keyMatch[3]!)
      i = keyMatch[0].length
    }
  }

  while (i < len) {
    const ch = code[i]!
    const next = i + 1 < len ? code[i + 1]! : ""

    // Line comments
    if (style.slash && ch === "/" && next === "/") {
      pushToken(out, "comment", code.slice(i))
      break
    }
    if (style.slash && ch === "/" && next === "*") {
      const end = code.indexOf("*/", i + 2)
      const sliceEnd = end >= 0 ? end + 2 : len
      pushToken(out, "comment", code.slice(i, sliceEnd))
      i = sliceEnd
      continue
    }
    if (style.hash && ch === "#" && (i === 0 || /\s/.test(code[i - 1]!))) {
      pushToken(out, "comment", code.slice(i))
      break
    }
    if (style.dash && ch === "-" && next === "-") {
      pushToken(out, "comment", code.slice(i))
      break
    }

    // String literals ("...", '...', `...`)
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch
      let j = i + 1
      while (j < len) {
        if (code[j] === "\\" && j + 1 < len) {
          j += 2
          continue
        }
        if (code[j] === quote) {
          j += 1
          break
        }
        j += 1
      }
      pushToken(out, "string", code.slice(i, j))
      i = j
      continue
    }

    // Numbers
    if (isDigit(ch) && (i === 0 || !isIdentPart(code[i - 1]!))) {
      let j = i
      if (ch === "0" && (next === "x" || next === "X" || next === "b" || next === "B" || next === "o" || next === "O")) {
        j += 2
        while (j < len && /[0-9a-fA-F_]/.test(code[j]!)) j += 1
      } else {
        while (j < len && /[0-9_]/.test(code[j]!)) j += 1
        if (j < len && code[j] === "." && j + 1 < len && isDigit(code[j + 1]!)) {
          j += 1
          while (j < len && /[0-9_]/.test(code[j]!)) j += 1
        }
        if (j < len && (code[j] === "e" || code[j] === "E")) {
          const expStart = j
          j += 1
          if (j < len && (code[j] === "+" || code[j] === "-")) j += 1
          if (j < len && isDigit(code[j]!)) {
            while (j < len && isDigit(code[j]!)) j += 1
          } else {
            j = expStart
          }
        }
        if (j < len && code[j] === "n") j += 1
      }
      pushToken(out, "number", code.slice(i, j))
      i = j
      continue
    }

    // Identifiers, keywords, and types
    if (isIdentStart(ch)) {
      let j = i + 1
      while (j < len && isIdentPart(code[j]!)) j += 1
      const word = code.slice(i, j)
      if (SYNTAX_KEYWORDS.has(word)) {
        pushToken(out, "keyword", word)
      } else if (SYNTAX_BUILTIN_TYPES.has(word) || isPascalTypeName(word)) {
        pushToken(out, "type", word)
      } else {
        pushToken(out, "plain", word)
      }
      i = j
      continue
    }

    // Plain character / operator / whitespace
    pushToken(out, "plain", ch)
    i += 1
  }

  return out
}

export const renderHighlightedCodeLine = <Msg>(
  h: Html.H<Msg>,
  code: string,
  languageHint?: string
) => {
  if (code.length === 0) return [""]
  const tokens = tokenizeCodeLine(code, languageHint)
  return tokens.map((tok, idx) =>
    tok.kind === "plain"
      ? tok.text
      : h.span
          .key(`t-${idx}`)
          .class(`oa-syn-${tok.kind}`)
          .attrs({ "data-token": tok.kind })
          .children(tok.text)
  )
}

const renderHighlightedDiffLine = <Msg>(
  h: Html.H<Msg>,
  line: ParsedDiffLine,
  filePath?: string
) => {
  if (line.kind === "hunk" || line.kind === "meta" || line.text.length === 0) {
    return [line.text]
  }
  const first = line.text[0]!
  if (first === "+" || first === "-" || first === " ") {
    return [
      h.span.key("pfx").class("oa-diff-prefix").children(first),
      ...renderHighlightedCodeLine(h, line.text.slice(1), filePath)
    ]
  }
  return renderHighlightedCodeLine(h, line.text, filePath)
}

export interface SplitDiffRow {
  readonly kind: "hunk" | "meta" | "pair"
  readonly text?: string | undefined
  readonly left: ParsedDiffLine | null
  readonly right: ParsedDiffLine | null
}

/**
 * Aligns unified diff lines into side-by-side split rows, pairing adjacent
 * deletion and addition runs cleanly for split-pane review.
 */
export const buildSplitDiffRows = (patch: string): ReadonlyArray<SplitDiffRow> => {
  const lines = parseUnifiedDiffLines(patch)
  const rows: Array<SplitDiffRow> = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]!
    if (line.kind === "hunk" || line.kind === "meta") {
      rows.push({ kind: line.kind, text: line.text, left: null, right: null })
      i += 1
      continue
    }
    if (line.kind === "ctx") {
      rows.push({ kind: "pair", left: line, right: line })
      i += 1
      continue
    }
    const dels: Array<ParsedDiffLine> = []
    const adds: Array<ParsedDiffLine> = []
    while (i < lines.length && lines[i]!.kind === "del") {
      dels.push(lines[i]!)
      i += 1
    }
    while (i < lines.length && lines[i]!.kind === "add") {
      adds.push(lines[i]!)
      i += 1
    }
    const maxLen = Math.max(dels.length, adds.length)
    for (let k = 0; k < maxLen; k += 1) {
      rows.push({
        kind: "pair",
        left: dels[k] ?? null,
        right: adds[k] ?? null
      })
    }
  }
  return rows
}

export interface DiffViewOptions {
  readonly path: string
  readonly status?: string | undefined
  readonly additions: number
  readonly deletions: number
  readonly patch: string
  readonly keyPrefix?: string | undefined
  readonly testId?: string | undefined
}

export const DiffView = <Msg>(h: Html.H<Msg>, options: DiffViewOptions) => {
  const lines = parseUnifiedDiffLines(options.patch)
  const copyKey = options.keyPrefix ? `${options.keyPrefix}-copy` : `diff-copy-${options.path}`
  return h.div
    .class("oa-diff")
    .attrs({ "data-testid": options.testId })
    .children(
      h.div.class("oa-diff-header").children(
        h.div.class("oa-diff-path").children(
          Icon(h, { name: "file-text", size: 12, className: "shrink-0" }),
          renderMiddleTruncatedPath(h, options.path)
        ),
        h.div.class("oa-diff-stats").children(
          options.status
            ? Badge(h, {
                color:
                  options.status === "added"
                    ? "success"
                    : options.status === "deleted"
                      ? "danger"
                      : "info",
                variant: "soft",
                size: "sm",
                children: options.status
              })
            : null,
          options.additions > 0
            ? Badge(h, {
                color: "success",
                variant: "soft",
                size: "sm",
                className: "font-mono",
                children: `+${options.additions}`
              })
            : null,
          options.deletions > 0
            ? Badge(h, {
                color: "danger",
                variant: "soft",
                size: "sm",
                className: "font-mono",
                children: `-${options.deletions}`
              })
            : null,
          CopyButton(h, {
            key: copyKey,
            props: {
              copyValue: options.patch,
              size: "2xs",
              variant: "ghost",
              color: "secondary",
              uniform: true,
              ariaLabel: `Copy diff for ${options.path}`
            }
          })
        )
      ),
      h.div.class("oa-diff-body").children(
        ...(lines.length === 0
          ? [
              h.div
                .key("empty-hunks")
                .class("px-2.5 py-2 text-xs text-tertiary font-mono")
                .children("No line hunks (mode or metadata change only)")
            ]
          : lines.map((line, idx) =>
              h.div
                .key(`${idx}-${line.kind}`)
                .class("oa-diff-line")
                .attrs({ "data-kind": line.kind })
                .children(
                  h.span.class("oa-diff-ln").children(line.oldNum !== null ? String(line.oldNum) : ""),
                  h.span.class("oa-diff-ln").children(line.newNum !== null ? String(line.newNum) : ""),
                  h.span.class("oa-diff-code").children(...renderHighlightedDiffLine(h, line, options.path))
                )
            ))
      )
    )
}

// ---- Interactive 4-Source Diff Panel with Split/Unified, Filters, Find (`mod+f`) & Inline Review Comments ----

const DiffLayoutSchema = Schema.Literals(["unified", "split"])
type DiffLayout = typeof DiffLayoutSchema.Type

const DiffCommentDraftSchema = Schema.Struct({
  path: Schema.String,
  startLine: Schema.Number,
  endLine: Schema.Number,
  side: Schema.Literals(["old", "new"]),
  codeSnippet: Schema.String,
  text: Schema.String
})

export const DiffPanelProps = Schema.Struct({
  files: Schema.Array(WorkspaceDiffFile),
  diffSource: Schema.optional(WorkspaceDiffSourceSchema),
  branch: Schema.optional(Schema.String),
  baseRef: Schema.optional(Schema.String),
  availableBaseRefs: Schema.optional(Schema.Array(Schema.String)),
  commitSha: Schema.optional(Schema.String),
  commits: Schema.optional(Schema.Array(WorkspaceCommitSummary)),
  turnId: Schema.optional(Schema.String),
  turns: Schema.optional(Schema.Array(WorkspaceTurnCheckpointSummary)),
  repos: Schema.optional(Schema.Array(WorkspaceDiffRepoSummary)),
  activeRepoDir: Schema.optional(Schema.String),
  ignoreWhitespace: Schema.optional(Schema.Boolean),
  truncated: Schema.optional(Schema.Boolean),
  loading: Schema.optional(Schema.Boolean),
  unavailableReason: Schema.optional(Schema.String),
  testId: Schema.optional(Schema.String)
})
export type DiffPanelProps = typeof DiffPanelProps.Type

export const DiffPanelEvents = UiSchema.TaggedEnum({
  ChangedSource: { source: WorkspaceDiffSourceSchema },
  SelectedBaseRef: { baseRef: Schema.String },
  SelectedCommit: { commitSha: Schema.String },
  SelectedTurn: { turnId: Schema.String },
  SelectedRepo: { repoDir: Schema.String },
  ToggledIgnoreWhitespace: { ignoreWhitespace: Schema.Boolean },
  AddedReviewComment: { chip: DiffReviewCommentChip },
  RequestedOpenFile: { path: Schema.String }
})
export type DiffPanelEvents = typeof DiffPanelEvents.Type

const DiffPanelModel = Schema.Struct({
  layout: DiffLayoutSchema,
  hideTests: Schema.Boolean,
  findOpen: Schema.Boolean,
  findQuery: Schema.String,
  activeMatchIdx: Schema.Number,
  collapsedPaths: Schema.Array(Schema.String),
  draftComment: Schema.NullOr(DiffCommentDraftSchema),
  savedComments: Schema.Array(DiffReviewCommentChip),
  nextCommentSeq: Schema.Number
})

const DiffPanelMessage = UiSchema.TaggedEnum({
  SelectedSource: { source: WorkspaceDiffSourceSchema },
  ChangedBaseRef: { baseRef: Schema.String },
  ChangedCommit: { commitSha: Schema.String },
  ChangedTurn: { turnId: Schema.String },
  ChangedRepo: { repoDir: Schema.String },
  ToggledLayout: {},
  ToggledWhitespace: {},
  ToggledHideTests: {},
  OpenedFind: {},
  ClosedFind: {},
  UpdatedFindQuery: { value: Schema.String },
  SteppedFind: { delta: Schema.Number },
  ToggledFileCollapse: { path: Schema.String },
  ToggledAllCollapse: { allPaths: Schema.Array(Schema.String) },
  ClickedDiffLine: {
    path: Schema.String,
    lineNum: Schema.Number,
    side: Schema.Literals(["old", "new"]),
    shift: Schema.Boolean,
    snippet: Schema.String
  },
  UpdatedDraftText: { value: Schema.String },
  CancelledDraft: {},
  SubmittedDraft: {},
  RemovedSavedComment: { id: Schema.String },
  ClickedOpenFile: { path: Schema.String }
})

const AttachDiffModFShortcut = Mount.makeStream(
  "diff-panel/ModFShortcut",
  {},
  (node: HTMLElement) =>
    Stream.callback<boolean>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const onKeyDown = (ev: KeyboardEvent) => {
            if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "f") {
              // Capture mod+f when focus is inside the diff panel or no text input holds focus
              const active = document.activeElement
              const inside = active !== null && node.contains(active)
              const isGenericBody =
                active === null || active === document.body || active === document.documentElement
              if (inside || isGenericBody) {
                ev.preventDefault()
                Queue.offerUnsafe(queue, true)
              }
            }
          }
          window.addEventListener("keydown", onKeyDown)
          return () => window.removeEventListener("keydown", onKeyDown)
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
)

const SOURCE_TABS: ReadonlyArray<{ readonly id: WorkspaceDiffSource; readonly label: string }> = [
  { id: "turn", label: "Turn" },
  { id: "uncommitted", label: "Uncommitted" },
  { id: "branch", label: "Branch" },
  { id: "commit", label: "Commits" }
]

interface DiffMatchLocation {
  readonly path: string
  readonly lineIdx: number
}

const collectFindMatches = (
  files: ReadonlyArray<WorkspaceDiffFile>,
  query: string
): ReadonlyArray<DiffMatchLocation> => {
  const needle = query.trim().toLowerCase()
  if (!needle) return []
  const matches: Array<DiffMatchLocation> = []
  for (const file of files) {
    const lines = parseUnifiedDiffLines(file.patch)
    for (let idx = 0; idx < lines.length; idx += 1) {
      if (lines[idx]!.text.toLowerCase().includes(needle)) {
        matches.push({ path: file.path, lineIdx: idx })
      }
    }
  }
  return matches
}

export const DiffPanel = Html.component({
  name: "DiffPanel",
  props: DiffPanelProps,
  model: DiffPanelModel,
  message: DiffPanelMessage,
  events: DiffPanelEvents,
  restore: false
}).make({
  init: () => ({
    layout: "unified" as DiffLayout,
    hideTests: false,
    findOpen: false,
    findQuery: "",
    activeMatchIdx: 0,
    collapsedPaths: [],
    draftComment: null,
    savedComments: [],
    nextCommentSeq: 1
  }),
  update: {
    SelectedSource: ($, { source }) =>
      $.evolve({ draftComment: null }).emit(DiffPanelEvents.ChangedSource({ source })),
    ChangedBaseRef: ($, { baseRef }) =>
      $.evolve({ draftComment: null }).emit(DiffPanelEvents.SelectedBaseRef({ baseRef })),
    ChangedCommit: ($, { commitSha }) =>
      $.evolve({ draftComment: null }).emit(DiffPanelEvents.SelectedCommit({ commitSha })),
    ChangedTurn: ($, { turnId }) =>
      $.evolve({ draftComment: null }).emit(DiffPanelEvents.SelectedTurn({ turnId })),
    ChangedRepo: ($, { repoDir }) =>
      $.evolve({ draftComment: null }).emit(DiffPanelEvents.SelectedRepo({ repoDir })),
    ToggledLayout: ($) =>
      $.evolve({ layout: $.model.layout === "unified" ? "split" : "unified" }),
    ToggledWhitespace: ($) =>
      $.emit(
        DiffPanelEvents.ToggledIgnoreWhitespace({
          ignoreWhitespace: !Boolean($.props.ignoreWhitespace)
        })
      ),
    ToggledHideTests: ($) => $.evolve({ hideTests: !$.model.hideTests }),
    OpenedFind: ($) => $.evolve({ findOpen: true }),
    ClosedFind: ($) => $.evolve({ findOpen: false, findQuery: "", activeMatchIdx: 0 }),
    UpdatedFindQuery: ($, { value }) => $.evolve({ findQuery: value, activeMatchIdx: 0 }),
    SteppedFind: ($, { delta }) => {
      const visibleFiles = $.model.hideTests
        ? $.props.files.filter((f) => !isTestFilePath(f.path))
        : $.props.files
      const total = collectFindMatches(visibleFiles, $.model.findQuery).length
      if (total === 0) return $.evolve({ activeMatchIdx: 0 })
      const next = ($.model.activeMatchIdx + delta + total) % total
      return $.evolve({ activeMatchIdx: next })
    },
    ToggledFileCollapse: ($, { path }) => {
      const exists = $.model.collapsedPaths.includes(path)
      return $.evolve({
        collapsedPaths: exists
          ? $.model.collapsedPaths.filter((p) => p !== path)
          : [...$.model.collapsedPaths, path]
      })
    },
    ToggledAllCollapse: ($, { allPaths }) => {
      const allCollapsed =
        allPaths.length > 0 && allPaths.every((p) => $.model.collapsedPaths.includes(p))
      return $.evolve({ collapsedPaths: allCollapsed ? [] : [...allPaths] })
    },
    ClickedDiffLine: ($, { path, lineNum, side, shift, snippet }) => {
      const cur = $.model.draftComment
      if (shift && cur !== null && cur.path === path && cur.side === side) {
        const startLine = Math.min(cur.startLine, lineNum)
        const endLine = Math.max(cur.endLine, lineNum)
        return $.evolve({
          draftComment: {
            ...cur,
            startLine,
            endLine,
            codeSnippet:
              cur.codeSnippet.includes(snippet) ? cur.codeSnippet : `${cur.codeSnippet}\n${snippet}`
          }
        })
      }
      return $.evolve({
        draftComment: {
          path,
          startLine: lineNum,
          endLine: lineNum,
          side,
          codeSnippet: snippet,
          text: ""
        }
      })
    },
    UpdatedDraftText: ($, { value }) => {
      if (!$.model.draftComment) return $
      return $.evolve({ draftComment: { ...$.model.draftComment, text: value } })
    },
    CancelledDraft: ($) => $.evolve({ draftComment: null }),
    SubmittedDraft: ($) => {
      const draft = $.model.draftComment
      if (!draft || draft.text.trim().length === 0) return $
      const chip: DiffReviewCommentChip = {
        id: `drc_${$.model.nextCommentSeq}_${Date.now().toString(36)}`,
        path: draft.path,
        startLine: draft.startLine,
        endLine: draft.endLine,
        side: draft.side,
        comment: draft.text.trim(),
        ...(draft.codeSnippet.trim().length > 0 ? { codeSnippet: draft.codeSnippet.trim() } : {})
      }
      return $.evolve({
        draftComment: null,
        savedComments: [...$.model.savedComments, chip],
        nextCommentSeq: $.model.nextCommentSeq + 1
      }).emit(DiffPanelEvents.AddedReviewComment({ chip }))
    },
    RemovedSavedComment: ($, { id }) =>
      $.evolve({
        savedComments: $.model.savedComments.filter((c) => c.id !== id)
      }),
    ClickedOpenFile: ($, { path }) => $.emit(DiffPanelEvents.RequestedOpenFile({ path }))
  },
  view: (h, model) => {
    const props = h.props
    const diffSource: WorkspaceDiffSource = props.diffSource ?? "uncommitted"
    const ignoreWhitespace = Boolean(props.ignoreWhitespace)
    const repos = props.repos ?? []
    const commits = props.commits ?? []
    const turns = props.turns ?? []
    const baseRefs = props.availableBaseRefs ?? []
    const hiddenTestCount = props.files.filter((f) => isTestFilePath(f.path)).length
    const visibleFiles = model.hideTests
      ? props.files.filter((f) => !isTestFilePath(f.path))
      : props.files
    const visiblePaths = visibleFiles.map((f) => f.path)
    const allCollapsed =
      visiblePaths.length > 0 && visiblePaths.every((p) => model.collapsedPaths.includes(p))

    const matches = model.findOpen ? collectFindMatches(visibleFiles, model.findQuery) : []
    const activeMatch =
      matches.length > 0 ? matches[model.activeMatchIdx % matches.length] ?? null : null
    const matchKeySet = new Set(matches.map((m) => `${m.path}:${m.lineIdx}`))
    const activeMatchKey = activeMatch ? `${activeMatch.path}:${activeMatch.lineIdx}` : ""

    const totalAdds = visibleFiles.reduce((s, f) => s + f.additions, 0)
    const totalDels = visibleFiles.reduce((s, f) => s + f.deletions, 0)

    const renderDraftEditor = (path: string) => {
      const draft = model.draftComment
      if (!draft || draft.path !== path) return null
      const range =
        draft.startLine === draft.endLine
          ? `L${draft.startLine}`
          : `L${draft.startLine}-L${draft.endLine}`
      return h.div
        .class("oa-diff-comment-box")
        .attrs({ "data-testid": "diff-comment-draft" })
        .children(
          h.div.class("oa-diff-comment-header").children(
            h.span.class("font-mono text-xs text-primary").children(`Comment on ${path}:${range}`),
            h.span.class("text-xs text-tertiary").children("Shift+click another line for range")
          ),
          h.textarea
            .class("oa-diff-comment-input")
            .attrs({
              rows: "2",
              placeholder: "Leave an inline review comment for the agent…",
              "aria-label": "Inline diff review comment",
              "data-testid": "diff-comment-input"
            })
            .value(draft.text)
            .on("input", ({ value }) => DiffPanelMessage.UpdatedDraftText({ value }))
            .on(
              "keydown",
              (ev) => {
                if ((ev.meta || ev.ctrl) && ev.key === "Enter") {
                  return DiffPanelMessage.SubmittedDraft()
                }
                if (ev.key === "Escape") {
                  return DiffPanelMessage.CancelledDraft()
                }
                return undefined
              },
              { preventDefault: true }
            ),
          h.div.class("oa-diff-comment-actions").children(
            h.button
              .class("oa-diff-ctrl-btn")
              .attrs({ type: "button", "data-testid": "diff-comment-cancel" })
              .on("click", () => DiffPanelMessage.CancelledDraft())
              .children("Cancel"),
            h.button
              .class("oa-diff-ctrl-btn oa-diff-ctrl-btn-primary")
              .attrs({ type: "button", "data-testid": "diff-comment-submit" })
              .prop("disabled", draft.text.trim().length === 0)
              .on("click", () => DiffPanelMessage.SubmittedDraft())
              .children("Add to composer")
          )
        )
    }

    const renderSavedCommentsAtLine = (path: string, lineNum: number | null, side: "old" | "new") => {
      if (lineNum === null) return []
      const hits = model.savedComments.filter(
        (c) => c.path === path && c.side === side && c.endLine === lineNum
      )
      return hits.map((c) => {
        const range = c.startLine === c.endLine ? `L${c.startLine}` : `L${c.startLine}-L${c.endLine}`
        return h.div
          .key(`saved-${c.id}`)
          .class("oa-diff-comment-saved")
          .attrs({ "data-testid": "diff-comment-annotation" })
          .children(
            h.div.class("flex min-w-0 flex-1 items-center gap-2").children(
              Icon(h, { name: "message-square", size: 12, className: "shrink-0 text-tertiary" }),
              h.span.class("font-mono text-xs text-tertiary shrink-0").children(range),
              h.span.class("text-xs text-primary truncate").children(c.comment)
            ),
            h.button
              .class("oa-diff-ctrl-icon-btn")
              .attrs({
                type: "button",
                "aria-label": "Remove inline comment",
                "data-testid": "diff-comment-remove"
              })
              .on("click", () => DiffPanelMessage.RemovedSavedComment({ id: c.id }))
              .children(Icon(h, { name: "x", size: 11 }))
          )
      })
    }

    return h.div
      .class("oa-diff-panel")
      .attrs({
        "data-testid": props.testId ?? "diff-panel",
        "data-diff-source": diffSource,
        "data-diff-layout": model.layout
      })
      .onMount(
        AttachDiffModFShortcut().pipe(Mount.map(() => DiffPanelMessage.OpenedFind()))
      )
      .children(
        // Row 1: 4-Source Switcher + Multi-Repo Picker
        h.div.class("oa-diff-toolbar").children(
          h.div
            .class("oa-diff-source-tabs")
            .attrs({ role: "tablist", "aria-label": "Diff source", "data-testid": "diff-source-tabs" })
            .children(
              ...SOURCE_TABS.map((tab) =>
                h.button
                  .key(tab.id)
                  .class("oa-diff-source-tab")
                  .attrs({
                    type: "button",
                    role: "tab",
                    "aria-selected": diffSource === tab.id ? "true" : "false",
                    "data-active": diffSource === tab.id ? "true" : undefined,
                    "data-testid": `diff-source-${tab.id}`
                  })
                  .on("click", () => DiffPanelMessage.SelectedSource({ source: tab.id }))
                  .children(tab.label)
              )
            ),

          repos.length > 1
            ? h.select
                .class("oa-diff-select")
                .attrs({
                  "aria-label": "Filter repository",
                  "data-testid": "diff-repo-select"
                })
                .value(props.activeRepoDir ?? "")
                .on("change", ({ value }) => DiffPanelMessage.ChangedRepo({ repoDir: value }))
                .children(
                  h.option.attr("value", "").children(`All repos (${repos.length})`),
                  ...repos.map((r) =>
                    h.option
                      .key(r.dir)
                      .attr("value", r.dir)
                      .children(`${r.dir} (${r.fileCount})`)
                  )
                )
            : null
        ),

        // Row 2: Source-specific selector (Turn / Base Ref / Commits)
        diffSource === "turn" && turns.length > 0
          ? h.div.class("oa-diff-subbar").children(
              h.span.class("text-xs text-tertiary shrink-0").children("Turn:"),
              h.select
                .class("oa-diff-select flex-1")
                .attrs({ "aria-label": "Select turn checkpoint", "data-testid": "diff-turn-select" })
                .value(props.turnId ?? turns[turns.length - 1]?.turnId ?? "")
                .on("change", ({ value }) => DiffPanelMessage.ChangedTurn({ turnId: value }))
                .children(
                  ...turns.map((t) =>
                    h.option
                      .key(t.turnId)
                      .attr("value", t.turnId)
                      .children(
                        `Turn #${t.ordinal}${t.promptPreview ? ` — ${t.promptPreview.slice(0, 48)}` : ""}`
                      )
                  )
                )
            )
          : diffSource === "branch" && baseRefs.length > 0
            ? h.div.class("oa-diff-subbar").children(
                h.span.class("text-xs text-tertiary shrink-0").children("Base:"),
                h.select
                  .class("oa-diff-select flex-1")
                  .attrs({ "aria-label": "Select base branch", "data-testid": "diff-base-select" })
                  .value(props.baseRef ?? baseRefs[0] ?? "")
                  .on("change", ({ value }) => DiffPanelMessage.ChangedBaseRef({ baseRef: value }))
                  .children(
                    ...baseRefs.map((ref) => h.option.key(ref).attr("value", ref).children(ref))
                  )
              )
            : diffSource === "commit" && commits.length > 0
              ? h.div.class("oa-diff-subbar").children(
                  h.span.class("text-xs text-tertiary shrink-0").children("Commit:"),
                  h.select
                    .class("oa-diff-select flex-1")
                    .attrs({ "aria-label": "Select commit", "data-testid": "diff-commit-select" })
                    .value(props.commitSha ?? commits[0]?.sha ?? "")
                    .on("change", ({ value }) => DiffPanelMessage.ChangedCommit({ commitSha: value }))
                    .children(
                      ...commits.map((c) =>
                        h.option
                          .key(c.sha)
                          .attr("value", c.sha)
                          .children(`${c.shortSha} — ${c.subject.slice(0, 60)}`)
                      )
                    )
                )
              : null,

        // Row 3: Compact View Controls (Unified/Split, Whitespace, Tests, Find, Collapse, Summary)
        h.div.class("oa-diff-controls").children(
          h.div.class("flex flex-wrap items-center gap-1").children(
            h.button
              .class("oa-diff-ctrl-btn")
              .attrs({
                type: "button",
                "aria-pressed": model.layout === "split" ? "true" : "false",
                "data-active": model.layout === "split" ? "true" : undefined,
                "data-testid": "diff-layout-toggle",
                title: "Toggle unified or split diff layout"
              })
              .on("click", () => DiffPanelMessage.ToggledLayout())
              .children(
                Icon(h, { name: model.layout === "split" ? "columns" : "rows", size: 11 }),
                h.span(model.layout === "split" ? "Split" : "Unified")
              ),
            h.button
              .class("oa-diff-ctrl-btn")
              .attrs({
                type: "button",
                "aria-label": "Hide whitespace",
                "aria-pressed": ignoreWhitespace ? "true" : "false",
                "data-active": ignoreWhitespace ? "true" : undefined,
                "data-testid": "diff-whitespace-toggle",
                title: "Hide whitespace-only changes (git diff -w)"
              })
              .on("click", () => DiffPanelMessage.ToggledWhitespace())
              .children(h.span("Hide ws")),
            h.button
              .class("oa-diff-ctrl-btn")
              .attrs({
                type: "button",
                "aria-pressed": model.hideTests ? "true" : "false",
                "data-active": model.hideTests ? "true" : undefined,
                "data-testid": "diff-hide-tests-toggle",
                title: "Hide test files from diff"
              })
              .on("click", () => DiffPanelMessage.ToggledHideTests())
              .children(
                h.span(hiddenTestCount > 0 ? `Hide tests (${hiddenTestCount})` : "Hide tests")
              ),
            h.button
              .class("oa-diff-ctrl-btn")
              .attrs({
                type: "button",
                "data-active": model.findOpen ? "true" : undefined,
                "data-testid": "diff-find-trigger",
                title: "Find across diffs (⌘F / Ctrl+F)"
              })
              .on("click", () =>
                model.findOpen ? DiffPanelMessage.ClosedFind() : DiffPanelMessage.OpenedFind()
              )
              .children(Icon(h, { name: "search", size: 11 }), h.span("Find")),
            visiblePaths.length > 1
              ? h.button
                  .class("oa-diff-ctrl-btn")
                  .attrs({
                    type: "button",
                    "data-testid": "diff-collapse-all",
                    title: allCollapsed ? "Expand all files" : "Collapse all files"
                  })
                  .on("click", () =>
                    DiffPanelMessage.ToggledAllCollapse({ allPaths: [...visiblePaths] })
                  )
                  .children(allCollapsed ? "Expand" : "Collapse")
              : null
          ),
          visibleFiles.length > 0
            ? h.div.class("flex items-center gap-1 text-[11px] font-mono text-tertiary shrink-0").children(
                h.span(`${visibleFiles.length}f`),
                totalAdds > 0 ? h.span.class("text-primary").children(`+${totalAdds}`) : null,
                totalDels > 0 ? h.span.class("text-secondary").children(`-${totalDels}`) : null
              )
            : null
        ),

        // Inline Find Across Diffs bar (mod+f)
        model.findOpen
          ? h.div
              .class("oa-diff-find-bar")
              .attrs({ "data-testid": "diff-find-bar" })
              .children(
                Icon(h, { name: "search", size: 12, className: "shrink-0 text-tertiary" }),
                h.input
                  .class("oa-diff-find-input")
                  .attrs({
                    type: "text",
                    placeholder: "Find across diffs…",
                    "aria-label": "Find across diffs",
                    "data-testid": "diff-find-input"
                  })
                  .value(model.findQuery)
                  .on("input", ({ value }) => DiffPanelMessage.UpdatedFindQuery({ value }))
                  .on(
                    "keydown",
                    (ev) => {
                      if (ev.key === "Enter") {
                        return DiffPanelMessage.SteppedFind({ delta: ev.shift ? -1 : 1 })
                      }
                      if (ev.key === "Escape") {
                        return DiffPanelMessage.ClosedFind()
                      }
                      return undefined
                    },
                    { preventDefault: true }
                  ),
                h.span
                  .class("text-xs font-mono text-tertiary shrink-0")
                  .attrs({ "data-testid": "diff-find-count" })
                  .children(
                    model.findQuery.trim().length > 0
                      ? matches.length > 0
                        ? `${(model.activeMatchIdx % matches.length) + 1} / ${matches.length}`
                        : "0 / 0"
                      : ""
                  ),
                h.button
                  .class("oa-diff-ctrl-icon-btn")
                  .attrs({ type: "button", "aria-label": "Previous match", "data-testid": "diff-find-prev" })
                  .prop("disabled", matches.length === 0)
                  .on("click", () => DiffPanelMessage.SteppedFind({ delta: -1 }))
                  .children(Icon(h, { name: "chevron-up", size: 12 })),
                h.button
                  .class("oa-diff-ctrl-icon-btn")
                  .attrs({ type: "button", "aria-label": "Next match", "data-testid": "diff-find-next" })
                  .prop("disabled", matches.length === 0)
                  .on("click", () => DiffPanelMessage.SteppedFind({ delta: 1 }))
                  .children(Icon(h, { name: "chevron-down", size: 12 })),
                h.button
                  .class("oa-diff-ctrl-icon-btn")
                  .attrs({ type: "button", "aria-label": "Close find", "data-testid": "diff-find-close" })
                  .on("click", () => DiffPanelMessage.ClosedFind())
                  .children(Icon(h, { name: "x", size: 12 }))
              )
          : null,

        // Diff file cards
        props.loading
          ? h.div.class("px-3 py-6 text-center text-xs text-tertiary").children("Loading diff…")
          : visibleFiles.length === 0
            ? h.div
                .class("px-3 py-6 text-center text-xs text-tertiary")
                .attrs({ "data-testid": "diff-panel-empty" })
                .children(
                  props.unavailableReason === "sandbox_not_hydrated"
                    ? "Send a prompt to hydrate the sandbox workspace."
                    : model.hideTests && props.files.length > 0
                      ? `All ${props.files.length} changed file(s) are hidden test files.`
                      : diffSource === "turn"
                        ? "No captured changes for this turn yet."
                        : diffSource === "branch"
                          ? "Branch matches base ref."
                          : diffSource === "commit"
                            ? "No commits found in repository."
                            : "Working tree is clean."
                )
            : h.div.class("flex flex-col gap-2").children(
                ...visibleFiles.map((file, fileIdx) => {
                  const collapsed = model.collapsedPaths.includes(file.path)
                  const draft = model.draftComment
                  const draftOnFile = draft !== null && draft.path === file.path
                  const lines = parseUnifiedDiffLines(file.patch)
                  const splitRows = model.layout === "split" ? buildSplitDiffRows(file.patch) : []

                  return h.div
                    .key(`${fileIdx}-${file.path}`)
                    .class("oa-diff")
                    .attrs({ "data-testid": "diff-file-card", "data-file-path": file.path })
                    .children(
                      h.div.class("oa-diff-header").children(
                        h.button
                          .class("oa-diff-path oa-diff-path-btn")
                          .attrs({
                            type: "button",
                            "aria-expanded": collapsed ? "false" : "true",
                            title: file.path
                          })
                          .on("click", () =>
                            DiffPanelMessage.ToggledFileCollapse({ path: file.path })
                          )
                          .children(
                            Icon(h, {
                              name: collapsed ? "chevron-right" : "chevron-down",
                              size: 11,
                              className: "shrink-0 text-tertiary"
                            }),
                            Icon(h, { name: "file-text", size: 12, className: "shrink-0" }),
                            renderMiddleTruncatedPath(h, file.path)
                          ),
                        h.div.class("oa-diff-stats").children(
                          Badge(h, {
                            color: "secondary",
                            variant: "soft",
                            size: "sm",
                            children: file.status
                          }),
                          file.additions > 0
                            ? Badge(h, {
                                color: "success",
                                variant: "soft",
                                size: "sm",
                                className: "font-mono",
                                children: `+${file.additions}`
                              })
                            : null,
                          file.deletions > 0
                            ? Badge(h, {
                                color: "danger",
                                variant: "soft",
                                size: "sm",
                                className: "font-mono",
                                children: `-${file.deletions}`
                              })
                            : null,
                          h.button
                            .class("oa-diff-ctrl-icon-btn")
                            .attrs({
                              type: "button",
                              title: `Open ${file.path} in file viewer`,
                              "aria-label": `Open ${file.path}`,
                              "data-testid": "diff-open-file-btn"
                            })
                            .on("click", () => DiffPanelMessage.ClickedOpenFile({ path: file.path }))
                            .children(Icon(h, { name: "file-code", size: 12 })),
                          CopyButton(h, {
                            key: `dp-copy-${fileIdx}-${file.path}`,
                            props: {
                              copyValue: file.patch,
                              size: "2xs",
                              variant: "ghost",
                              color: "secondary",
                              uniform: true,
                              ariaLabel: `Copy diff for ${file.path}`
                            }
                          })
                        )
                      ),

                      !collapsed
                        ? model.layout === "unified"
                          ? h.div.class("oa-diff-body").children(
                              ...(lines.length === 0
                                ? [
                                    h.div
                                      .key("empty-hunks")
                                      .class("px-2.5 py-2 text-xs text-tertiary font-mono")
                                      .children("No line hunks (mode or metadata change only)")
                                  ]
                                : lines.flatMap((line, idx) => {
                                    const lineNum = line.newNum ?? line.oldNum
                                    const side: "old" | "new" =
                                      line.kind === "del" ? "old" : "new"
                                    const selectable =
                                      lineNum !== null &&
                                      (line.kind === "add" || line.kind === "del" || line.kind === "ctx")
                                    const isSelected =
                                      draftOnFile &&
                                      selectable &&
                                      draft.side === side &&
                                      lineNum >= draft.startLine &&
                                      lineNum <= draft.endLine
                                    const mKey = `${file.path}:${idx}`
                                    const isMatch = matchKeySet.has(mKey)
                                    const isActiveMatch = activeMatchKey === mKey
                                    const showDraftHere =
                                      draftOnFile &&
                                      selectable &&
                                      draft.side === side &&
                                      lineNum === draft.endLine

                                    return [
                                      h.div
                                        .key(`u-${idx}-${line.kind}`)
                                        .class("oa-diff-line oa-diff-line-interactive")
                                        .attrs({
                                          "data-kind": line.kind,
                                          "data-selected": isSelected ? "true" : undefined,
                                          "data-match": isMatch ? "true" : undefined,
                                          "data-active-match": isActiveMatch ? "true" : undefined,
                                          "data-line-num": lineNum !== null ? String(lineNum) : undefined,
                                          "data-testid": selectable ? "diff-line-selectable" : undefined
                                        })
                                        .on("click", (ev) =>
                                          selectable
                                            ? DiffPanelMessage.ClickedDiffLine({
                                                path: file.path,
                                                lineNum,
                                                side,
                                                shift: ev.shift,
                                                snippet: line.text
                                              })
                                            : undefined
                                        )
                                        .children(
                                          h.span.class("oa-diff-ln").children(line.oldNum !== null ? String(line.oldNum) : ""),
                                          h.span.class("oa-diff-ln").children(line.newNum !== null ? String(line.newNum) : ""),
                                          h.span.class("oa-diff-code").children(...renderHighlightedDiffLine(h, line, file.path))
                                        ),
                                      ...renderSavedCommentsAtLine(file.path, lineNum, side),
                                      showDraftHere ? renderDraftEditor(file.path) : null
                                    ]
                                  }))
                            )
                          : h.div
                              .class("oa-diff-body oa-diff-split-body")
                              .attrs({ "data-testid": "diff-split-view" })
                              .children(
                                ...(splitRows.length === 0
                                  ? [
                                      h.div
                                        .key("empty-split-hunks")
                                        .class("px-2.5 py-2 text-xs text-tertiary font-mono")
                                        .children("No line hunks (mode or metadata change only)")
                                    ]
                                  : splitRows.flatMap((row, rIdx) => {
                                      if (row.kind === "hunk" || row.kind === "meta") {
                                        return [
                                          h.div
                                            .key(`sh-${rIdx}`)
                                            .class("oa-diff-line oa-diff-split-full")
                                            .attrs({ "data-kind": row.kind })
                                            .children(
                                              h.span.class("oa-diff-code").children(row.text ?? "")
                                            )
                                        ]
                                      }
                                      const left = row.left
                                      const right = row.right
                                      const leftNum = left?.oldNum ?? null
                                      const rightNum = right?.newNum ?? null
                                      const showDraftLeft =
                                        draftOnFile &&
                                        draft.side === "old" &&
                                        leftNum !== null &&
                                        leftNum === draft.endLine
                                      const showDraftRight =
                                        draftOnFile &&
                                        draft.side === "new" &&
                                        rightNum !== null &&
                                        rightNum === draft.endLine
                                      const needle = model.findOpen ? model.findQuery.trim().toLowerCase() : ""
                                      const leftMatch =
                                        needle.length > 0 && (left?.text.toLowerCase().includes(needle) ?? false)
                                      const rightMatch =
                                        needle.length > 0 && (right?.text.toLowerCase().includes(needle) ?? false)

                                      return [
                                        h.div
                                          .key(`sr-${rIdx}`)
                                          .class("oa-diff-split-row")
                                          .children(
                                            h.div
                                              .class("oa-diff-split-cell")
                                              .attrs({
                                                "data-kind": left?.kind ?? "empty",
                                                "data-match": leftMatch ? "true" : undefined,
                                                "data-selected":
                                                  draftOnFile &&
                                                  draft.side === "old" &&
                                                  leftNum !== null &&
                                                  leftNum >= draft.startLine &&
                                                  leftNum <= draft.endLine
                                                    ? "true"
                                                    : undefined
                                              })
                                              .on("click", (ev) =>
                                                left && leftNum !== null
                                                  ? DiffPanelMessage.ClickedDiffLine({
                                                      path: file.path,
                                                      lineNum: leftNum,
                                                      side: "old",
                                                      shift: ev.shift,
                                                      snippet: left.text
                                                    })
                                                  : undefined
                                              )
                                              .children(
                                                h.span.class("oa-diff-ln").children(leftNum !== null ? String(leftNum) : ""),
                                                h.span.class("oa-diff-code").children(
                                                  ...(left ? renderHighlightedDiffLine(h, left, file.path) : [""])
                                                )
                                              ),
                                            h.div
                                              .class("oa-diff-split-cell")
                                              .attrs({
                                                "data-kind": right?.kind ?? "empty",
                                                "data-match": rightMatch ? "true" : undefined,
                                                "data-selected":
                                                  draftOnFile &&
                                                  draft.side === "new" &&
                                                  rightNum !== null &&
                                                  rightNum >= draft.startLine &&
                                                  rightNum <= draft.endLine
                                                    ? "true"
                                                    : undefined
                                              })
                                              .on("click", (ev) =>
                                                right && rightNum !== null
                                                  ? DiffPanelMessage.ClickedDiffLine({
                                                      path: file.path,
                                                      lineNum: rightNum,
                                                      side: "new",
                                                      shift: ev.shift,
                                                      snippet: right.text
                                                    })
                                                  : undefined
                                              )
                                              .children(
                                                h.span.class("oa-diff-ln").children(rightNum !== null ? String(rightNum) : ""),
                                                h.span.class("oa-diff-code").children(
                                                  ...(right ? renderHighlightedDiffLine(h, right, file.path) : [""])
                                                )
                                              )
                                          ),
                                        ...renderSavedCommentsAtLine(file.path, leftNum, "old"),
                                        ...renderSavedCommentsAtLine(file.path, rightNum, "new"),
                                        showDraftLeft || showDraftRight ? renderDraftEditor(file.path) : null
                                      ]
                                    }))
                              )
                        : null
                    )
                })
              )
      )
  }
})
