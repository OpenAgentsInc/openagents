import { Mount, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import {
  INITIAL_SYNTAX_LEXER_STATE,
  tokenizeCodeBlock,
  tokenizeCodeLine,
  tokenizeCodeLineStateful,
  type SyntaxLexerState,
  type SyntaxToken,
  type SyntaxTokenKind
} from "@openagentsinc/shared/syntax.ts"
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
import { CopyButton } from "./Button.ts"
import {
  buildSplitDiffRows,
  buildSplitDiffRowsFromLines,
  computeMyersWordDiff,
  computeWordLevelDiff,
  middleTruncateFilePath,
  parseUnifiedDiffLines,
  tokenizeForWordDiff,
  WORD_DIFF_MAX_EDIT_RATIO,
  type ParsedDiffLine,
  type SplitDiffRow,
  type WordDiffSegment,
  type WordDiffSpan,
  type WordLevelDiffResult
} from "./diffLines.ts"
import { Icon } from "./Icon.ts"
import { MoreMenu } from "./Menu.ts"
import type { UiSlot } from "./types.ts"
import {
  computeVirtualizedDiffWindow,
  DEFAULT_VIRTUAL_DIFF_ROW_HEIGHT_PX,
  DIFF_PANEL_MULTI_FILE_ROW_THRESHOLD,
  DIFF_PANEL_TOTAL_ROWS_VIRTUAL_THRESHOLD,
  VIRTUAL_DIFF_ACTIVATION_THRESHOLD
} from "./workbench/virtualizedDiff.ts"

export {
  buildSplitDiffRows,
  computeMyersWordDiff,
  computeWordLevelDiff,
  middleTruncateFilePath,
  parseUnifiedDiffLines,
  tokenizeForWordDiff,
  WORD_DIFF_MAX_EDIT_RATIO,
  type ParsedDiffLine,
  type SplitDiffRow,
  type WordDiffSegment,
  type WordDiffSpan,
  type WordLevelDiffResult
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

export {
  tokenizeCodeBlock,
  tokenizeCodeLine,
  tokenizeCodeLineStateful,
  type SyntaxLexerState,
  type SyntaxToken,
  type SyntaxTokenKind
}

export const renderSyntaxTokens = <Msg>(
  h: Html.H<Msg>,
  tokens: ReadonlyArray<SyntaxToken>,
  keyPrefix = "t"
) => {
  if (tokens.length === 0) return [""]
  return tokens.map((tok, idx) =>
    tok.kind === "plain"
      ? tok.text
      : h.span
          .key(`${keyPrefix}-${idx}`)
          .class(`oa-syn-${tok.kind}`)
          .attrs({ "data-token": tok.kind })
          .children(tok.text)
  )
}

export const renderHighlightedCodeLine = <Msg>(
  h: Html.H<Msg>,
  code: string,
  languageHint?: string
) => {
  if (code.length === 0) return [""]
  return renderSyntaxTokens(h, tokenizeCodeLine(code, languageHint))
}

const sliceSyntaxTokensRange = (
  tokens: ReadonlyArray<SyntaxToken>,
  rangeStart: number,
  rangeEnd: number
): ReadonlyArray<SyntaxToken> => {
  if (rangeEnd <= rangeStart) return []
  const out: Array<SyntaxToken> = []
  let pos = 0
  for (const tok of tokens) {
    const tokEnd = pos + tok.text.length
    if (tokEnd > rangeStart && pos < rangeEnd) {
      const s = Math.max(0, rangeStart - pos)
      const e = Math.min(tok.text.length, rangeEnd - pos)
      if (e > s) {
        out.push({ kind: tok.kind, text: tok.text.slice(s, e) })
      }
    }
    pos = tokEnd
    if (pos >= rangeEnd) break
  }
  return out
}

const renderSyntaxTokensWithWordSpans = <Msg>(
  h: Html.H<Msg>,
  tokens: ReadonlyArray<SyntaxToken>,
  spans: ReadonlyArray<WordDiffSpan> | undefined,
  kind: "add" | "del"
) => {
  if (!spans || spans.length === 0) {
    return renderSyntaxTokens(h, tokens)
  }
  const totalLen = tokens.reduce((acc, t) => acc + t.text.length, 0)
  if (totalLen === 0) return [""]
  const nodes: Array<UiSlot<Msg>> = []
  let cursor = 0
  let segIdx = 0
  for (const span of spans) {
    const start = Math.max(cursor, Math.min(totalLen, span.start))
    const end = Math.max(start, Math.min(totalLen, span.end))
    if (start > cursor) {
      const plainSlice = sliceSyntaxTokensRange(tokens, cursor, start)
      nodes.push(...renderSyntaxTokens(h, plainSlice, `u${segIdx}`))
      segIdx += 1
    }
    if (end > start) {
      const changedSlice = sliceSyntaxTokensRange(tokens, start, end)
      nodes.push(
        h.span
          .key(`wd-${segIdx}`)
          .class(kind === "add" ? "oa-diff-word-add" : "oa-diff-word-del")
          .attrs({ "data-word-diff": kind })
          .children(...renderSyntaxTokens(h, changedSlice, `w${segIdx}`))
      )
      segIdx += 1
    }
    cursor = end
  }
  if (cursor < totalLen) {
    const tailSlice = sliceSyntaxTokensRange(tokens, cursor, totalLen)
    nodes.push(...renderSyntaxTokens(h, tailSlice, `u${segIdx}`))
  }
  return nodes
}

const DIFF_LINES_CACHE_LIMIT = 64
const parsedDiffLinesCache = new Map<string, ReadonlyArray<ParsedDiffLine>>()
const syntaxTokenMapCache = new WeakMap<
  ReadonlyArray<ParsedDiffLine>,
  Map<string, ReadonlyMap<ParsedDiffLine, ReadonlyArray<SyntaxToken>>>
>()

const parseUnifiedDiffLinesCached = (patch: string): ReadonlyArray<ParsedDiffLine> => {
  const hit = parsedDiffLinesCache.get(patch)
  if (hit !== undefined) return hit
  const parsed = parseUnifiedDiffLines(patch)
  if (parsedDiffLinesCache.size >= DIFF_LINES_CACHE_LIMIT) {
    const oldest = parsedDiffLinesCache.keys().next().value
    if (oldest !== undefined) parsedDiffLinesCache.delete(oldest)
  }
  parsedDiffLinesCache.set(patch, parsed)
  return parsed
}

const precomputeDiffSyntaxTokens = (
  lines: ReadonlyArray<ParsedDiffLine>,
  filePath?: string
): ReadonlyMap<ParsedDiffLine, ReadonlyArray<SyntaxToken>> => {
  const pathKey = filePath ?? ""
  let byPath = syntaxTokenMapCache.get(lines)
  const cached = byPath?.get(pathKey)
  if (cached !== undefined) return cached
  const tokenMap = new Map<ParsedDiffLine, ReadonlyArray<SyntaxToken>>()
  let oldState: SyntaxLexerState = INITIAL_SYNTAX_LEXER_STATE
  let newState: SyntaxLexerState = INITIAL_SYNTAX_LEXER_STATE

  for (const line of lines) {
    if (line.kind === "hunk" || line.kind === "meta" || line.text.length === 0) {
      oldState = INITIAL_SYNTAX_LEXER_STATE
      newState = INITIAL_SYNTAX_LEXER_STATE
      continue
    }
    const first = line.text[0]!
    const body =
      first === "+" || first === "-" || first === " " ? line.text.slice(1) : line.text
    if (line.kind === "del") {
      const res = tokenizeCodeLineStateful(body, filePath, oldState)
      oldState = res.nextState
      tokenMap.set(line, res.tokens)
    } else if (line.kind === "add") {
      const res = tokenizeCodeLineStateful(body, filePath, newState)
      newState = res.nextState
      tokenMap.set(line, res.tokens)
    } else {
      const resNew = tokenizeCodeLineStateful(body, filePath, newState)
      oldState =
        oldState.mode === newState.mode
          ? resNew.nextState
          : tokenizeCodeLineStateful(body, filePath, oldState).nextState
      newState = resNew.nextState
      tokenMap.set(line, resNew.tokens)
    }
  }
  if (!byPath) {
    byPath = new Map()
    syntaxTokenMapCache.set(lines, byPath)
  }
  byPath.set(pathKey, tokenMap)
  return tokenMap
}

const renderHighlightedDiffLine = <Msg>(
  h: Html.H<Msg>,
  line: ParsedDiffLine,
  filePath?: string,
  precomputed?: ReadonlyMap<ParsedDiffLine, ReadonlyArray<SyntaxToken>>
) => {
  if (line.kind === "hunk" || line.kind === "meta" || line.text.length === 0) {
    return [line.text]
  }
  const first = line.text[0]!
  const hasPrefix = first === "+" || first === "-" || first === " "
  const body = hasPrefix ? line.text.slice(1) : line.text
  const tokens = precomputed?.get(line) ?? tokenizeCodeLine(body, filePath)
  const wordSpans =
    line.kind === "add"
      ? line.addedSpans
      : line.kind === "del"
        ? line.removedSpans
        : undefined
  const renderedBody =
    line.kind === "add" || line.kind === "del"
      ? renderSyntaxTokensWithWordSpans(h, tokens, wordSpans, line.kind)
      : renderSyntaxTokens(h, tokens)

  if (hasPrefix) {
    return [
      h.span.key("pfx").class("oa-diff-prefix").children(first),
      ...renderedBody
    ]
  }
  return renderedBody
}

const AttachDiffScrollViewport = Mount.makeStream(
  "diff-view/ScrollViewport",
  {},
  (node: HTMLElement) =>
    Stream.callback<{ readonly scrollTopPx: number; readonly viewportHeightPx: number }>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const emitViewport = () => {
            Queue.offerUnsafe(queue, {
              scrollTopPx: Math.max(0, Math.round(node.scrollTop || 0)),
              viewportHeightPx: Math.max(160, Math.round(node.clientHeight || 480))
            })
          }
          node.addEventListener("scroll", emitViewport, { passive: true })
          return () => node.removeEventListener("scroll", emitViewport)
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
)

const VirtualDiffBodyProps = Schema.Struct({
  path: Schema.String,
  patch: Schema.String,
  scrollTopPx: Schema.optional(Schema.Number),
  viewportHeightPx: Schema.optional(Schema.Number)
})

const VirtualDiffBodyModel = Schema.Struct({
  scrollTopPx: Schema.NullOr(Schema.Number),
  viewportHeightPx: Schema.NullOr(Schema.Number)
})

const VirtualDiffBodyMsg = UiSchema.TaggedEnum({
  ScrolledViewport: { scrollTopPx: Schema.Number, viewportHeightPx: Schema.Number }
})

const VirtualizedDiffViewBody = Html.component({
  name: "VirtualizedDiffViewBody",
  props: VirtualDiffBodyProps,
  model: VirtualDiffBodyModel,
  message: VirtualDiffBodyMsg,
  restore: false
}).make({
  init: () => ({ scrollTopPx: null, viewportHeightPx: null }),
  update: {
    ScrolledViewport: ($, { scrollTopPx, viewportHeightPx }) =>
      $.evolve({ scrollTopPx, viewportHeightPx })
  },
  view: (h, model) => {
    const props = h.props
    const lines = parseUnifiedDiffLines(props.patch)
    const tokenMap = precomputeDiffSyntaxTokens(lines, props.path)
    const windowed = computeVirtualizedDiffWindow({
      rows: lines,
      scrollTopPx: model.scrollTopPx ?? props.scrollTopPx ?? 0,
      viewportHeightPx: model.viewportHeightPx ?? props.viewportHeightPx ?? 800
    })

    return h.div
      .class("oa-diff-body")
      .attrs({ "data-testid": "diff-scroll-viewport", "data-words": "skip" })
      .onMount(
        AttachDiffScrollViewport().pipe(
          Mount.map((v) => VirtualDiffBodyMsg.ScrolledViewport(v))
        )
      )
      .children(
        ...(windowed.virtualized
          ? [
              h.div
                .key("virt-banner")
                .class("px-2.5 py-1 text-xs text-secondary")
                .attrs({ "data-testid": "diff-virtualized-banner" })
                .children(
                  `Lines ${windowed.startIndex + 1}–${windowed.endIndex} of ${windowed.totalRows}`
                )
            ]
          : []),
        windowed.topSpacerPx > 0
          ? h.div
              .key("virt-top-spacer")
              .class("oa-diff-virtual-spacer")
              .attrs({
                "aria-hidden": "true",
                "data-testid": "diff-virtual-top-spacer",
                "data-spacer-px": String(windowed.topSpacerPx)
              })
              .style({ height: `${windowed.topSpacerPx}px` })
          : null,
        ...windowed.visibleRows.map((line, relIdx) => {
          const absIdx = windowed.startIndex + relIdx
          return h.div
            .key(`${absIdx}-${line.kind}`)
            .class("oa-diff-line")
            .attrs({ "data-kind": line.kind, "data-row-index": String(absIdx) })
            .children(
              h.span.class("oa-diff-ln").children(line.oldNum !== null ? String(line.oldNum) : ""),
              h.span.class("oa-diff-ln").children(line.newNum !== null ? String(line.newNum) : ""),
              h.span
                .class("oa-diff-code")
                .children(...renderHighlightedDiffLine(h, line, props.path, tokenMap))
            )
        }),
        windowed.bottomSpacerPx > 0
          ? h.div
              .key("virt-bottom-spacer")
              .class("oa-diff-virtual-spacer")
              .attrs({
                "aria-hidden": "true",
                "data-testid": "diff-virtual-bottom-spacer",
                "data-spacer-px": String(windowed.bottomSpacerPx)
              })
              .style({ height: `${windowed.bottomSpacerPx}px` })
          : null
      )
  }
})

/**
 * A file's change as tabular `+N −N` text, each behind a 2px semantic bar.
 * A status word shows only when the file is not simply modified.
 */
const renderDiffCounts = <Msg>(
  h: Html.H<Msg>,
  file: { readonly status?: string | undefined; readonly additions: number; readonly deletions: number }
) => [
  file.status !== undefined && file.status.length > 0 && file.status !== "modified"
    ? h.span.class("oa-diff-status").children(file.status)
    : null,
  file.additions > 0
    ? h.span.class("oa-diff-count").attrs({ "data-kind": "add" }).children(`+${file.additions}`)
    : null,
  file.deletions > 0
    ? h.span.class("oa-diff-count").attrs({ "data-kind": "del" }).children(`−${file.deletions}`)
    : null
]

export interface DiffLineRange {
  readonly file: string
  readonly side: "old" | "new"
  readonly startLine: number
  readonly endLine: number
}

export interface DiffLineSelection {
  readonly file: string
  readonly side: "old" | "new"
  readonly line: number
  readonly extend?: boolean | undefined
}

export interface DiffLineComment {
  readonly id: string
  readonly file: string
  readonly side: "old" | "new"
  readonly startLine: number
  readonly endLine: number
  readonly text: string
}

function resolveDiffLineTarget(
  line: ParsedDiffLine
): { readonly side: "old" | "new"; readonly line: number } | undefined {
  if (line.kind === "hunk" || line.kind === "meta") return undefined
  if (line.kind === "del" && line.oldNum !== null) {
    return { side: "old", line: line.oldNum }
  }
  if (line.newNum !== null) {
    return { side: "new", line: line.newNum }
  }
  if (line.oldNum !== null) {
    return { side: "old", line: line.oldNum }
  }
  return undefined
}

function isDiffLineInRange(
  range: DiffLineRange | undefined,
  file: string,
  target: { readonly side: "old" | "new"; readonly line: number } | undefined
): boolean {
  if (!range || !target) return false
  if (range.file !== file || range.side !== target.side) return false
  const lo = Math.min(range.startLine, range.endLine)
  const hi = Math.max(range.startLine, range.endLine)
  return target.line >= lo && target.line <= hi
}

function isDiffLineRangeAnchor(
  range: DiffLineRange | undefined,
  file: string,
  target: { readonly side: "old" | "new"; readonly line: number } | undefined
): boolean {
  if (!range || !target) return false
  if (range.file !== file || range.side !== target.side) return false
  return target.line === Math.max(range.startLine, range.endLine)
}

function renderInlineDiffComments<Msg>(
  h: Html.H<Msg>,
  comments: ReadonlyArray<DiffLineComment>,
  keyPrefix: string
) {
  return comments.map((comment) =>
    h.div
      .key(`${keyPrefix}-comment-${comment.id}`)
      .class("oa-diff-inline-comment")
      .attrs({
        "data-testid": `diff-inline-comment-${comment.id}`,
        "data-comment-file": comment.file,
        "data-comment-side": comment.side,
        "data-comment-lines":
          comment.startLine === comment.endLine
            ? String(comment.startLine)
            : `${Math.min(comment.startLine, comment.endLine)}-${Math.max(comment.startLine, comment.endLine)}`
      })
      .children(
        h.span
          .class("oa-diff-inline-comment-range")
          .children(
            comment.startLine === comment.endLine
              ? `L${comment.startLine}`
              : `L${Math.min(comment.startLine, comment.endLine)}–L${Math.max(comment.startLine, comment.endLine)}`
          ),
        h.span.class("oa-diff-inline-comment-text").children(comment.text)
      )
  )
}

export interface DiffViewOptions<Msg = never> {
  readonly path: string
  readonly status?: string | undefined
  readonly additions: number
  readonly deletions: number
  readonly patch: string
  readonly layout?: "unified" | "split" | undefined
  readonly showHeader?: boolean | undefined
  readonly scrollTopPx?: number | undefined
  readonly viewportHeightPx?: number | undefined
  readonly keyPrefix?: string | undefined
  readonly testId?: string | undefined
  readonly selectableLines?: boolean | undefined
  readonly selectedRange?: DiffLineRange | undefined
  readonly comments?: ReadonlyArray<DiffLineComment> | undefined
  readonly onSelectLine?: ((selection: DiffLineSelection) => Msg) | undefined
  readonly renderDraftComposer?: ((range: DiffLineRange) => UiSlot<Msg>) | undefined
}

export const DiffView = <Msg>(h: Html.H<Msg>, options: DiffViewOptions<Msg>) => {
  const lines = parseUnifiedDiffLinesCached(options.patch)
  const layout = options.layout ?? "unified"
  const isInteractiveReview =
    options.selectableLines === true ||
    options.selectedRange !== undefined ||
    (options.comments !== undefined && options.comments.length > 0) ||
    options.renderDraftComposer !== undefined
  const isVirtualized =
    layout === "unified" &&
    !isInteractiveReview &&
    lines.length > VIRTUAL_DIFF_ACTIVATION_THRESHOLD
  const copyKey = options.keyPrefix ? `${options.keyPrefix}-copy` : `diff-copy-${options.path}`
  const bodyKey = options.keyPrefix ? `${options.keyPrefix}-body` : `diff-body-${options.path}`
  const showHeader = options.showHeader !== false
  const fileComments = (options.comments ?? []).filter((c) => c.file === options.path)
  const activeRange =
    options.selectedRange && options.selectedRange.file === options.path
      ? options.selectedRange
      : undefined

  return h.div
    .class("oa-diff")
    .attrs({ "data-testid": options.testId, "data-diff-layout": layout })
    .children(
      showHeader
        ? h.div.class("oa-diff-header").children(
            h.div.class("oa-diff-path").children(
              Icon(h, { name: "file-text", size: 14, className: "shrink-0" }),
              renderMiddleTruncatedPath(h, options.path)
            ),
            h.div.class("oa-diff-stats").children(
              ...renderDiffCounts(h, options),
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
          )
        : null,
      lines.length === 0
        ? h.div.class("oa-diff-body").children(
            h.div
              .key("empty-hunks")
              .class("px-2.5 py-2 text-xs text-tertiary")
              .children("No changes.")
          )
        : isVirtualized
          ? VirtualizedDiffViewBody(h, {
              key: bodyKey,
              props: {
                path: options.path,
                patch: options.patch,
                ...(options.scrollTopPx !== undefined ? { scrollTopPx: options.scrollTopPx } : {}),
                ...(options.viewportHeightPx !== undefined
                  ? { viewportHeightPx: options.viewportHeightPx }
                  : {})
              }
            })
          : layout === "split"
            ? (() => {
                const tokenMap = precomputeDiffSyntaxTokens(lines, options.path)
                const splitRows = buildSplitDiffRowsFromLines(lines)
                return h.div
                  .class("oa-diff-body oa-diff-split-body")
                  .attrs({ "data-testid": "diff-split-view", "data-words": "skip" })
                  .children(
                    ...splitRows.map((row, rIdx) => {
                      if (row.kind === "hunk" || row.kind === "meta") {
                        return h.div
                          .key(`sh-${rIdx}`)
                          .class("oa-diff-line oa-diff-split-full")
                          .attrs({ "data-kind": row.kind })
                          .children(h.span.class("oa-diff-code").children(row.text ?? ""))
                      }
                      const left = row.left
                      const right = row.right
                      const leftNum = left?.oldNum ?? null
                      const rightNum = right?.newNum ?? null
                      return h.div
                        .key(`sr-${rIdx}`)
                        .class("oa-diff-split-row")
                        .children(
                          h.div
                            .class("oa-diff-split-cell")
                            .attrs({ "data-kind": left?.kind ?? "empty" })
                            .children(
                              h.span
                                .class("oa-diff-ln")
                                .children(leftNum !== null ? String(leftNum) : ""),
                              h.span.class("oa-diff-code").children(
                                ...(left
                                  ? renderHighlightedDiffLine(h, left, options.path, tokenMap)
                                  : [""])
                              )
                            ),
                          h.div
                            .class("oa-diff-split-cell")
                            .attrs({ "data-kind": right?.kind ?? "empty" })
                            .children(
                              h.span
                                .class("oa-diff-ln")
                                .children(rightNum !== null ? String(rightNum) : ""),
                              h.span.class("oa-diff-code").children(
                                ...(right
                                  ? renderHighlightedDiffLine(h, right, options.path, tokenMap)
                                  : [""])
                              )
                            )
                        )
                    })
                  )
              })()
            : (() => {
              const tokenMap = precomputeDiffSyntaxTokens(lines, options.path)
              const bodyNodes: Array<UiSlot<Msg>> = []
              for (let idx = 0; idx < lines.length; idx += 1) {
                const line = lines[idx]!
                const target = resolveDiffLineTarget(line)
                const isSelected = isDiffLineInRange(activeRange, options.path, target)
                const isRangeAnchor = isDiffLineRangeAnchor(activeRange, options.path, target)
                const isSelectable =
                  options.selectableLines === true && target !== undefined && options.onSelectLine !== undefined
                const lineComments = target
                  ? fileComments.filter(
                      (c) =>
                        c.side === target.side &&
                        Math.max(c.startLine, c.endLine) === target.line
                    )
                  : []
                const rowClass = isSelectable
                  ? isSelected
                    ? "oa-diff-line oa-diff-line-selectable oa-diff-line-selected"
                    : "oa-diff-line oa-diff-line-selectable"
                  : isSelected
                    ? "oa-diff-line oa-diff-line-selected"
                    : "oa-diff-line"
                const lineAttrs: Record<string, string | undefined> = {
                  "data-kind": line.kind,
                  ...(target
                    ? {
                        "data-line-side": target.side,
                        "data-line-num": String(target.line)
                      }
                    : {}),
                  ...(isSelectable ? { "data-selectable": "true", "data-touch-target": "44" } : {}),
                  ...(isSelected ? { "data-selected": "true" } : {})
                }
                const oldText = line.oldNum !== null ? String(line.oldNum) : ""
                const newText = line.newNum !== null ? String(line.newNum) : ""
                const onSelectLine = options.onSelectLine
                const codeSpan = h.span
                  .class("oa-diff-code")
                  .children(...renderHighlightedDiffLine(h, line, options.path, tokenMap))

                if (isSelectable && target && onSelectLine) {
                  bodyNodes.push(
                    h.div
                      .key(`${idx}-${line.kind}`)
                      .class(rowClass)
                      .attrs(lineAttrs)
                      .style({ minHeight: "20px", alignItems: "center" })
                      .children(
                        h.button
                          .key(`sel-${idx}`)
                          .class("oa-diff-ln-btn")
                          .attrs({
                            type: "button",
                            "aria-label": `Select line ${target.line} (${target.side})`,
                            "aria-pressed": isSelected ? "true" : "false",
                            "data-testid": `diff-line-select-${target.side}-${target.line}`,
                            "data-touch-target": "44"
                          })
                          .style({
                            minHeight: "20px",
                            minWidth: "40px",
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "flex-end",
                            gap: "4px",
                            background: "transparent",
                            border: "0",
                            padding: "0 4px",
                            color: "inherit",
                            font: "inherit",
                            cursor: "pointer"
                          })
                          .on("click", () =>
                            onSelectLine({
                              file: options.path,
                              side: target.side,
                              line: target.line
                            })
                          )
                          .children(
                            h.span.class("oa-diff-ln").children(oldText),
                            h.span.class("oa-diff-ln").children(newText)
                          ),
                        codeSpan
                      ) as unknown as UiSlot<Msg>
                  )
                } else {
                  bodyNodes.push(
                    h.div
                      .key(`${idx}-${line.kind}`)
                      .class(rowClass)
                      .attrs(lineAttrs)
                      .children(
                        h.span.class("oa-diff-ln").children(oldText),
                        h.span.class("oa-diff-ln").children(newText),
                        codeSpan
                      ) as unknown as UiSlot<Msg>
                  )
                }

                if (lineComments.length > 0) {
                  bodyNodes.push(
                    ...renderInlineDiffComments(h, lineComments, `${bodyKey}-${idx}`)
                  )
                }

                if (isRangeAnchor && activeRange && options.renderDraftComposer) {
                  bodyNodes.push(
                    h.div
                      .key(`${bodyKey}-composer-${idx}`)
                      .class("oa-diff-inline-composer-slot")
                      .attrs({
                        "data-testid": "diff-inline-composer-slot",
                        "data-composer-file": activeRange.file,
                        "data-composer-side": activeRange.side,
                        "data-composer-range": `${Math.min(activeRange.startLine, activeRange.endLine)}-${Math.max(activeRange.startLine, activeRange.endLine)}`
                      })
                      .children(options.renderDraftComposer(activeRange))
                  )
                }
              }

              return h.div
                .class(
                  options.selectableLines === true
                    ? "oa-diff-body oa-diff-body-selectable"
                    : "oa-diff-body"
                )
                .attrs({
                  "data-words": "skip",
                  ...(options.selectableLines === true ? { "data-selectable-lines": "true" } : {})
                })
                .children(...bodyNodes)
            })()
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
  /** The sources this host can diff. With one, there is no switcher. Default: all. */
  sources: Schema.optional(Schema.Array(WorkspaceDiffSourceSchema)),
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
  /** False where the host cannot diff without whitespace: no `Hide whitespace`. Default true. */
  whitespaceToggle: Schema.optional(Schema.Boolean),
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
  nextCommentSeq: Schema.Number,
  scrollTopByPath: Schema.Record(Schema.String, Schema.Number),
  viewportHeightByPath: Schema.Record(Schema.String, Schema.Number)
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
  ScrolledFileDiff: {
    path: Schema.String,
    scrollTopPx: Schema.Number,
    viewportHeightPx: Schema.Number
  },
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
    nextCommentSeq: 1,
    scrollTopByPath: {},
    viewportHeightByPath: {}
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
      const found = collectFindMatches(visibleFiles, $.model.findQuery)
      const total = found.length
      if (total === 0) return $.evolve({ activeMatchIdx: 0 })
      const next = ($.model.activeMatchIdx + delta + total) % total
      const target = found[next]
      const targetScroll = target
        ? Math.max(0, target.lineIdx * DEFAULT_VIRTUAL_DIFF_ROW_HEIGHT_PX - 120)
        : 0
      return $.evolve({
        activeMatchIdx: next,
        ...(target
          ? {
              scrollTopByPath: {
                ...$.model.scrollTopByPath,
                [target.path]: targetScroll
              }
            }
          : {})
      })
    },
    ScrolledFileDiff: ($, { path, scrollTopPx, viewportHeightPx }) =>
      $.evolve({
        scrollTopByPath: { ...$.model.scrollTopByPath, [path]: scrollTopPx },
        viewportHeightByPath: { ...$.model.viewportHeightByPath, [path]: viewportHeightPx }
      }),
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
    const sourceTabs =
      props.sources === undefined
        ? SOURCE_TABS
        : SOURCE_TABS.filter((tab) => props.sources?.includes(tab.id))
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
            h.span.class("oa-diff-comment-target").children(`${path}:${range}`)
          ),
          h.textarea
            .class("oa-diff-comment-input")
            .attrs({
              rows: "2",
              placeholder: "Comment",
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
              .children("Add")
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
              Icon(h, { name: "message-square", size: 14, className: "shrink-0 text-tertiary" }),
              h.span.class("oa-diff-comment-target shrink-0").children(range),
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
              .children(Icon(h, { name: "x", size: 14 }))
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
          sourceTabs.length < 2 ? null : h.div
            .class("oa-diff-source-tabs")
            .attrs({ role: "tablist", "aria-label": "Diff source", "data-testid": "diff-source-tabs" })
            .children(
              ...sourceTabs.map((tab) =>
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

        // Row 3: totals, find, and every view option behind `···`.
        h.div.class("oa-diff-controls").children(
          visibleFiles.length > 0
            ? h.div.class("oa-diff-totals").attrs({ "data-testid": "diff-totals" }).children(
                h.span(`${visibleFiles.length} ${visibleFiles.length === 1 ? "file" : "files"}`),
                ...renderDiffCounts(h, { additions: totalAdds, deletions: totalDels })
              )
            : h.span(),
          h.div.class("flex items-center gap-1").children(
            h.button
              .class("oa-diff-ctrl-icon-btn")
              .attrs({
                type: "button",
                "aria-label": "Find",
                "aria-pressed": model.findOpen ? "true" : "false",
                "data-testid": "diff-find-trigger"
              })
              .on("click", () =>
                model.findOpen ? DiffPanelMessage.ClosedFind() : DiffPanelMessage.OpenedFind()
              )
              .children(Icon(h, { name: "search", size: 14 })),
            MoreMenu(h, {
              key: "diff-more",
              label: "View options",
              align: "end",
              testId: "diff-more",
              items: [
                {
                  value: "layout",
                  label: "Split",
                  checked: model.layout === "split",
                  testId: "diff-layout-toggle"
                },
                ...(props.whitespaceToggle === false
                  ? []
                  : [
                      {
                        value: "whitespace",
                        label: "Hide whitespace",
                        checked: ignoreWhitespace,
                        testId: "diff-whitespace-toggle"
                      }
                    ]),
                {
                  value: "tests",
                  label: "Hide tests",
                  checked: model.hideTests,
                  ...(hiddenTestCount > 0 ? { detail: String(hiddenTestCount) } : {}),
                  testId: "diff-hide-tests-toggle"
                },
                ...(visiblePaths.length > 1
                  ? [
                      {
                        value: "collapse",
                        label: allCollapsed ? "Expand all" : "Collapse all",
                        testId: "diff-collapse-all"
                      }
                    ]
                  : [])
              ],
              onPick: (value) =>
                value === "layout"
                  ? DiffPanelMessage.ToggledLayout()
                  : value === "whitespace"
                    ? DiffPanelMessage.ToggledWhitespace()
                    : value === "tests"
                      ? DiffPanelMessage.ToggledHideTests()
                      : value === "collapse"
                        ? DiffPanelMessage.ToggledAllCollapse({ allPaths: [...visiblePaths] })
                        : undefined
            })
          )
        ),

        // Inline Find Across Diffs bar (mod+f)
        model.findOpen
          ? h.div
              .class("oa-diff-find-bar")
              .attrs({ "data-testid": "diff-find-bar" })
              .children(
                Icon(h, { name: "search", size: 14, className: "shrink-0 text-tertiary" }),
                h.input
                  .class("oa-diff-find-input")
                  .attrs({
                    type: "text",
                    placeholder: "Find",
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
                  .class("text-xs text-tertiary shrink-0")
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
                  .children(Icon(h, { name: "chevron-up", size: 14 })),
                h.button
                  .class("oa-diff-ctrl-icon-btn")
                  .attrs({ type: "button", "aria-label": "Next match", "data-testid": "diff-find-next" })
                  .prop("disabled", matches.length === 0)
                  .on("click", () => DiffPanelMessage.SteppedFind({ delta: 1 }))
                  .children(Icon(h, { name: "chevron-down", size: 14 })),
                h.button
                  .class("oa-diff-ctrl-icon-btn")
                  .attrs({ type: "button", "aria-label": "Close find", "data-testid": "diff-find-close" })
                  .on("click", () => DiffPanelMessage.ClosedFind())
                  .children(Icon(h, { name: "x", size: 14 }))
              )
          : null,

        // Diff file cards
        props.loading
          ? h.div.class("oa-diff-skeleton").attrs({ "aria-label": "Loading", role: "status" })
          : visibleFiles.length === 0
            ? h.div
                .class("px-3 py-6 text-center text-xs text-tertiary")
                .attrs({ "data-testid": "diff-panel-empty" })
                .children(
                  props.unavailableReason === "sandbox_not_hydrated"
                    ? "Send a prompt first."
                    : model.hideTests && props.files.length > 0
                      ? "Only tests changed."
                      : "No changes."
                )
            : h.div.class("oa-diff-files").children(
                ...(() => {
                  const parsedFiles = visibleFiles.map((file) => ({
                    file,
                    lines: parseUnifiedDiffLines(file.patch)
                  }))
                  const totalPanelRows = parsedFiles.reduce((s, f) => s + f.lines.length, 0)
                  const panelThreshold =
                    totalPanelRows > DIFF_PANEL_TOTAL_ROWS_VIRTUAL_THRESHOLD &&
                    parsedFiles.length > 1
                      ? DIFF_PANEL_MULTI_FILE_ROW_THRESHOLD
                      : VIRTUAL_DIFF_ACTIVATION_THRESHOLD

                  return parsedFiles.map(({ file, lines }, fileIdx) => {
                    const collapsed = model.collapsedPaths.includes(file.path)
                    const draft = model.draftComment
                    const draftOnFile = draft !== null && draft.path === file.path
                    const tokenMap = !collapsed
                      ? precomputeDiffSyntaxTokens(lines, file.path)
                      : undefined
                    const splitRows =
                      !collapsed && model.layout === "split"
                        ? buildSplitDiffRowsFromLines(lines)
                        : []
                    const scrollTopPx = model.scrollTopByPath[file.path] ?? 0
                    const viewportHeightPx = model.viewportHeightByPath[file.path] ?? 480
                    const unifiedWindow = !collapsed && model.layout === "unified"
                      ? computeVirtualizedDiffWindow({
                          rows: lines,
                          scrollTopPx,
                          viewportHeightPx,
                          thresholdRows: panelThreshold
                        })
                      : null
                    const splitWindow = !collapsed && model.layout === "split"
                      ? computeVirtualizedDiffWindow({
                          rows: splitRows,
                          scrollTopPx,
                          viewportHeightPx,
                          thresholdRows: panelThreshold
                        })
                      : null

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
                                size: 14,
                                className: "shrink-0 text-tertiary"
                              }),
                              renderMiddleTruncatedPath(h, file.path)
                            ),
                          h.div.class("oa-diff-stats").children(
                            ...renderDiffCounts(h, file),
                            h.button
                              .class("oa-diff-ctrl-icon-btn")
                              .attrs({
                                type: "button",
                                "aria-label": `Open ${file.path}`,
                                "data-testid": "diff-open-file-btn"
                              })
                              .on("click", () => DiffPanelMessage.ClickedOpenFile({ path: file.path }))
                              .children(Icon(h, { name: "file-code", size: 14 })),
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
                          ? model.layout === "unified" && unifiedWindow !== null
                            ? h.div
                                .class("oa-diff-body")
                                .attrs({ "data-testid": "diff-file-body", "data-words": "skip" })
                                .onMount(
                                  AttachDiffScrollViewport().pipe(
                                    Mount.map((v) =>
                                      DiffPanelMessage.ScrolledFileDiff({
                                        path: file.path,
                                        scrollTopPx: v.scrollTopPx,
                                        viewportHeightPx: v.viewportHeightPx
                                      })
                                    )
                                  )
                                )
                                .children(
                                  ...(lines.length === 0
                                    ? [
                                        h.div
                                          .key("empty-hunks")
                                          .class("px-2.5 py-2 text-xs text-tertiary")
                                          .children("No line changes.")
                                      ]
                                    : [
                                        unifiedWindow.topSpacerPx > 0
                                          ? h.div
                                              .key("u-top-spacer")
                                              .class("oa-diff-virtual-spacer")
                                              .attrs({
                                                "aria-hidden": "true",
                                                "data-testid": "diff-virtual-top-spacer",
                                                "data-spacer-px": String(unifiedWindow.topSpacerPx)
                                              })
                                              .style({ height: `${unifiedWindow.topSpacerPx}px` })
                                          : null,
                                        ...unifiedWindow.visibleRows.flatMap((line, relIdx) => {
                                          const idx = unifiedWindow.startIndex + relIdx
                                          const lineNum = line.newNum ?? line.oldNum
                                          const side: "old" | "new" =
                                            line.kind === "del" ? "old" : "new"
                                          const selectable =
                                            lineNum !== null &&
                                            (line.kind === "add" ||
                                              line.kind === "del" ||
                                              line.kind === "ctx")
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
                                                "data-line-num":
                                                  lineNum !== null ? String(lineNum) : undefined,
                                                "data-testid": selectable
                                                  ? "diff-line-selectable"
                                                  : undefined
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
                                                h.span
                                                  .class("oa-diff-ln")
                                                  .children(
                                                    line.oldNum !== null ? String(line.oldNum) : ""
                                                  ),
                                                h.span
                                                  .class("oa-diff-ln")
                                                  .children(
                                                    line.newNum !== null ? String(line.newNum) : ""
                                                  ),
                                                h.span
                                                  .class("oa-diff-code")
                                                  .children(
                                                    ...renderHighlightedDiffLine(
                                                      h,
                                                      line,
                                                      file.path,
                                                      tokenMap
                                                    )
                                                  )
                                              ),
                                            ...renderSavedCommentsAtLine(file.path, lineNum, side),
                                            showDraftHere ? renderDraftEditor(file.path) : null
                                          ]
                                        }),
                                        unifiedWindow.bottomSpacerPx > 0
                                          ? h.div
                                              .key("u-bottom-spacer")
                                              .class("oa-diff-virtual-spacer")
                                              .attrs({
                                                "aria-hidden": "true",
                                                "data-testid": "diff-virtual-bottom-spacer",
                                                "data-spacer-px": String(unifiedWindow.bottomSpacerPx)
                                              })
                                              .style({ height: `${unifiedWindow.bottomSpacerPx}px` })
                                          : null
                                      ])
                                )
                            : h.div
                                .class("oa-diff-body oa-diff-split-body")
                                .attrs({ "data-testid": "diff-split-view", "data-words": "skip" })
                                .onMount(
                                  AttachDiffScrollViewport().pipe(
                                    Mount.map((v) =>
                                      DiffPanelMessage.ScrolledFileDiff({
                                        path: file.path,
                                        scrollTopPx: v.scrollTopPx,
                                        viewportHeightPx: v.viewportHeightPx
                                      })
                                    )
                                  )
                                )
                                .children(
                                  ...(splitRows.length === 0 || splitWindow === null
                                    ? [
                                        h.div
                                          .key("empty-split-hunks")
                                          .class("px-2.5 py-2 text-xs text-tertiary")
                                          .children("No line changes.")
                                      ]
                                    : [
                                        splitWindow.topSpacerPx > 0
                                          ? h.div
                                              .key("s-top-spacer")
                                              .class("oa-diff-virtual-spacer")
                                              .attrs({
                                                "aria-hidden": "true",
                                                "data-testid": "diff-virtual-top-spacer",
                                                "data-spacer-px": String(splitWindow.topSpacerPx)
                                              })
                                              .style({ height: `${splitWindow.topSpacerPx}px` })
                                          : null,
                                        ...splitWindow.visibleRows.flatMap((row, relIdx) => {
                                          const rIdx = splitWindow.startIndex + relIdx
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
                                          const needle = model.findOpen
                                            ? model.findQuery.trim().toLowerCase()
                                            : ""
                                          const leftMatch =
                                            needle.length > 0 &&
                                            (left?.text.toLowerCase().includes(needle) ?? false)
                                          const rightMatch =
                                            needle.length > 0 &&
                                            (right?.text.toLowerCase().includes(needle) ?? false)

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
                                                    h.span
                                                      .class("oa-diff-ln")
                                                      .children(leftNum !== null ? String(leftNum) : ""),
                                                    h.span.class("oa-diff-code").children(
                                                      ...(left
                                                        ? renderHighlightedDiffLine(
                                                            h,
                                                            left,
                                                            file.path,
                                                            tokenMap
                                                          )
                                                        : [""])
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
                                                    h.span
                                                      .class("oa-diff-ln")
                                                      .children(rightNum !== null ? String(rightNum) : ""),
                                                    h.span.class("oa-diff-code").children(
                                                      ...(right
                                                        ? renderHighlightedDiffLine(
                                                            h,
                                                            right,
                                                            file.path,
                                                            tokenMap
                                                          )
                                                        : [""])
                                                    )
                                                  )
                                              ),
                                            ...renderSavedCommentsAtLine(file.path, leftNum, "old"),
                                            ...renderSavedCommentsAtLine(file.path, rightNum, "new"),
                                            showDraftLeft || showDraftRight
                                              ? renderDraftEditor(file.path)
                                              : null
                                          ]
                                        }),
                                        splitWindow.bottomSpacerPx > 0
                                          ? h.div
                                              .key("s-bottom-spacer")
                                              .class("oa-diff-virtual-spacer")
                                              .attrs({
                                                "aria-hidden": "true",
                                                "data-testid": "diff-virtual-bottom-spacer",
                                                "data-spacer-px": String(splitWindow.bottomSpacerPx)
                                              })
                                              .style({ height: `${splitWindow.bottomSpacerPx}px` })
                                          : null
                                      ])
                                )
                          : null
                      )
                  })
                })()
              )
      )
  }
})
