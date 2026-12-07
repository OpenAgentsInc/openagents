/**
 * Streaming Markdown delivery and block-splitting primitives.
 *
 * Delivers assistant text at completed Markdown block boundaries (paragraphs,
 * closed code fences, list items, headings) paced at most every 400ms with an
 * 800ms idle flush, and splits streamed Markdown into stable closed blocks so
 * each newly inserted block can fade in once via CSS `@starting-style`.
 */

// List fences can open at any indentation; closers may be at most three spaces deeper.
// A backtick fence's info string cannot contain a backtick, so "```npm test``` runs" is inline code.
const MARKDOWN_FENCE_PATTERN = /^([ \t]*)(`{3,}(?![^`\r\n]*`)|~{3,})/
const LIST_MARKER_PATTERN = /[-*+]|\d{1,9}[.)]/y
// CommonMark blank lines contain only spaces and tabs.
const BLANK_LINE_PATTERN = /^[ \t]*$/
// Require trailing space so partial list markers cannot match during streaming.
const LIST_ITEM_START_PATTERN = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]/
const SECTION_TITLE_PATTERN = /^ {0,3}(?:#{1,6}(?:[ \t]|$)|\*\*(?:[^*]|\*(?!\*))+\*\*:?$)/
// Unindented ATX headings end preceding paragraphs and lists without blank lines; bold lines do not.
const TOP_LEVEL_HEADING_PATTERN = /^#{1,6}(?:[ \t]|$)/
// Matches LIST_ITEM_START_PATTERN on the trimmed partial line without copying it.
const PARTIAL_LIST_ITEM_START_PATTERN = /[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t][ \t\r]*[^ \t\r]/y

// Definitions, footnotes, raw HTML, container directives and display math can tie blocks together.
const DOCUMENT_WIDE_SYNTAX = /^ {0,3}(?:\[[^\]\n]+\]:|<[A-Za-z!?/]|:::|\$\$)|\[\^/m
const BLOCK_FENCE_PATTERN = /^ {0,3}(`{3,}(?![^`\n]*`)|~{3,})/
// After a blank line these still continue the previous block: a list item or indented content.
const CONTINUATION_PATTERN = /^(?:[ \t]|(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$))/
// An ATX heading, also inside a list item or blockquote; group 1 is its text.
const ATX_HEADING_PATTERN =
  /^(?:[ \t]*(?:>|[-*+](?=[ \t])|\d{1,9}[.)](?=[ \t])))*[ \t]*#{1,6}(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/
// Setext headings may span a paragraph and containers, so leave their parsing to the renderer.
const SETEXT_UNDERLINE_PATTERN =
  /^(?:[ \t]*(?:>|[-*+](?=[ \t])|\d{1,9}[.)](?=[ \t])))*[ \t]*(?:=+|-+)[ \t]*$/

/** Minimum interval between frame-paced streaming deliveries (~20fps). */
export const ASSISTANT_DELIVERY_THROTTLE_MS = 48

/** Idle timeout after which held trailing syntax markers flush whole so paused turns never feel stuck. */
export const ASSISTANT_IDLE_FLUSH_MS = 120

/** Grace window after turn end so the final 600ms opacity transition completes without snapping. */
export const STREAM_FADE_SETTLE_MS = 650

export interface OpenFenceState {
  readonly marker: string
  readonly indent: number
  readonly minIndent: number
}

export interface AssistantTextScan {
  readonly text: string
  readonly lineStart: number
  readonly openFence: OpenFenceState | null
  readonly boundary: number
  readonly titleAwaitingContent: boolean
}

export const EMPTY_ASSISTANT_TEXT_SCAN: AssistantTextScan = {
  text: "",
  lineStart: 0,
  openFence: null,
  boundary: -1,
  titleAwaitingContent: false
}

const trimLineEnd = (text: string, start: number, end: number): string => {
  let stop = end
  while (stop > start) {
    const char = text.charCodeAt(stop - 1)
    if (char !== 32 && char !== 9 && char !== 13) break
    stop -= 1
  }
  return text.slice(start, stop)
}

// Skips spaces and tabs from `i`, counting columns with CommonMark's 4-column tab stops.
const skipIndent = (line: string, startIndex: number, startCol: number): { i: number; col: number } => {
  let i = startIndex
  let col = startCol
  for (; i < line.length; i += 1) {
    const char = line.charCodeAt(i)
    if (char === 32) col += 1
    else if (char === 9) col += 4 - (col % 4)
    else break
  }
  return { i, col }
}

const leadingIndent = (line: string): number => skipIndent(line, 0, 0).col

// A fence opened after list markers ("- ```", "1. - ~~~"); `indent` is its content column.
const matchListItemFence = (line: string): { marker: string; indent: number } | null => {
  let { i, col } = skipIndent(line, 0, 0)
  let matched = false
  for (;;) {
    LIST_MARKER_PATTERN.lastIndex = i
    const listMarker = LIST_MARKER_PATTERN.exec(line)
    if (!listMarker) break
    const afterMarker = col + listMarker[0].length
    ;({ i, col } = skipIndent(line, i + listMarker[0].length, afterMarker))
    if (col === afterMarker || col - afterMarker > 4) return null
    matched = true
  }
  if (!matched) return null
  const fence = MARKDOWN_FENCE_PATTERN.exec(line.slice(i))
  return fence ? { marker: fence[2]!, indent: col } : null
}

/** Scans the terminated lines of `text`, resuming after `previous` when `text` extends it. */
export const advanceAssistantTextScan = (
  previous: AssistantTextScan,
  text: string
): AssistantTextScan => {
  const resumed = text.startsWith(previous.text)
  let { openFence, boundary, lineStart, titleAwaitingContent } = resumed
    ? previous
    : EMPTY_ASSISTANT_TEXT_SCAN
  let searchFrom = resumed ? previous.text.length : 0
  if (resumed && text.charCodeAt(searchFrom - 1) === 13 && text.charCodeAt(searchFrom) === 10) {
    if (boundary === lineStart) boundary += 1
    searchFrom += 1
    lineStart = searchFrom
  }
  let nextLf = text.indexOf("\n", searchFrom)
  let nextCr = text.indexOf("\r", searchFrom)
  for (;;) {
    let newline = nextLf === -1 ? nextCr : nextCr === -1 || nextLf < nextCr ? nextLf : nextCr
    if (newline === -1) break
    const line = trimLineEnd(text, lineStart, newline)
    if (text.charCodeAt(newline) === 13 && text.charCodeAt(newline + 1) === 10) newline += 1
    if (
      openFence !== null &&
      openFence.minIndent > 0 &&
      line.length > 0 &&
      leadingIndent(line) < openFence.minIndent
    ) {
      openFence = null
    }
    if (
      openFence === null &&
      lineStart > 0 &&
      !titleAwaitingContent &&
      LIST_ITEM_START_PATTERN.test(line)
    ) {
      boundary = lineStart
    }
    const fenceMatch = MARKDOWN_FENCE_PATTERN.exec(line)
    const listFenceMatch = openFence === null && !fenceMatch ? matchListItemFence(line) : null
    if (fenceMatch) {
      const prefix = fenceMatch[1]!
      const indent = leadingIndent(prefix)
      const marker = fenceMatch[2]!
      if (openFence === null) {
        openFence = { marker, indent, minIndent: 0 }
        titleAwaitingContent = false
      } else if (
        marker[0] === openFence.marker[0] &&
        marker.length >= openFence.marker.length &&
        indent <= openFence.indent + 3 &&
        line.length === prefix.length + marker.length
      ) {
        // CommonMark: a closing fence carries no info string.
        openFence = null
        boundary = newline + 1
      }
    } else if (listFenceMatch) {
      openFence = {
        marker: listFenceMatch.marker,
        indent: listFenceMatch.indent,
        minIndent: listFenceMatch.indent
      }
      titleAwaitingContent = false
    } else if (openFence === null && BLANK_LINE_PATTERN.test(line) && lineStart > 0) {
      if (!titleAwaitingContent) {
        boundary = newline + 1
      }
    } else if (openFence === null) {
      if (lineStart > 0 && !titleAwaitingContent && TOP_LEVEL_HEADING_PATTERN.test(line)) {
        boundary = lineStart
      }
      titleAwaitingContent = SECTION_TITLE_PATTERN.test(line)
    }
    lineStart = newline + 1
    searchFrom = lineStart
    if (nextLf !== -1 && nextLf < searchFrom) nextLf = text.indexOf("\n", searchFrom)
    if (nextCr !== -1 && nextCr < searchFrom) nextCr = text.indexOf("\r", searchFrom)
  }
  return { text, lineStart, openFence, boundary, titleAwaitingContent }
}

// The partial line may still change, so its list item start is checked here, not kept in the scan.
export const readyAssistantBoundary = (scan: AssistantTextScan): number => {
  if (scan.openFence === null && scan.lineStart > 0 && !scan.titleAwaitingContent) {
    PARTIAL_LIST_ITEM_START_PATTERN.lastIndex = scan.lineStart
    if (PARTIAL_LIST_ITEM_START_PATTERN.test(scan.text)) return scan.lineStart
  }
  return scan.boundary
}

const TRAILING_UNFINISHED_BLOCK_MARKER_PATTERN =
  /^[ \t]*(?:[-*+]+|={1,3}|#{1,6}|`{1,2}|~{1,2}|\d{1,3}[.)])[ \t\r]*$/

/**
 * Returns the prefix of `text` safe to render live during streaming: all prose
 * streams immediately while holding back only an unfinished trailing block-opener
 * line with zero content yet (e.g. `\n- `, `\n## `, `\n---`, `\n`` `) so partial
 * markers never flash empty blocks or briefly convert the previous paragraph into
 * a Setext heading.
 */
export const streamableAssistantPrefix = (text: string): string => {
  if (text.length === 0) return ""
  const lastNl = text.lastIndexOf("\n")
  const lineStart = lastNl === -1 ? 0 : lastNl + 1
  const tailLine = text.slice(lineStart)
  if (tailLine.length > 0 && TRAILING_UNFINISHED_BLOCK_MARKER_PATTERN.test(tailLine)) {
    return text.slice(0, lineStart)
  }
  return text
}

/**
 * Splits buffered assistant text at the last completed Markdown block boundary
 * (blank line, closing code fence, heading boundary, or tight list item start).
 * Holds section titles until following content reaches a boundary.
 */
export const splitBufferedAssistantText = (
  text: string
): { readonly ready: string; readonly rest: string } => {
  const boundary = readyAssistantBoundary(advanceAssistantTextScan(EMPTY_ASSISTANT_TEXT_SCAN, text))
  if (boundary === -1) {
    return { ready: "", rest: text }
  }
  return { ready: text.slice(0, boundary), rest: text.slice(boundary) }
}

const headingSlug = (text: string): string =>
  text
    .trim()
    .toLowerCase()
    .replace(/[^\p{Alphabetic}\p{M}\p{Nd}\p{Pc}\p{Join_Control} -]/gu, "")
    .replace(/ /g, "-")

/**
 * Cuts Markdown at blank lines that close every open block, so each piece renders
 * identically to how it would inside the whole text. Returns null when syntax
 * spans blocks (reference definitions, footnotes, raw HTML, directives, display math,
 * setext headings, or repeated heading slugs).
 */
export const splitMarkdownBlocks = (text: string): ReadonlyArray<string> | null => {
  if (text.startsWith("\ufeff") || text.includes("\r") || DOCUMENT_WIDE_SYNTAX.test(text)) {
    return null
  }
  const blocks: Array<string> = []
  let blockStart = 0
  let lineStart = 0
  let fence: string | null = null
  let fenceIndent = 0
  let afterBlankLine = false
  let afterContentLine = false
  const headingKeys = new Set<string>()

  const needsWholeHeading = (headingText: string | undefined): boolean => {
    if (headingText === undefined) return false
    if (/[`*_~[\]<&\\!$]|:(?!\s|$)/.test(headingText)) return true
    const key = headingSlug(headingText)
    if (!key) return false
    if (headingKeys.has(key)) return true
    headingKeys.add(key)
    return false
  }

  const headingNeedsWholeDocument = (line: string, mayUnderline = true): boolean =>
    (mayUnderline && SETEXT_UNDERLINE_PATTERN.test(line)) ||
    needsWholeHeading(ATX_HEADING_PATTERN.exec(line)?.[1])

  for (const line of text.split("\n")) {
    const opener = BLOCK_FENCE_PATTERN.exec(line)?.[1]
    const mayUnderline = afterContentLine
    afterContentLine = false
    if (fence !== null) {
      if (/\S/.test(line.slice(0, fenceIndent))) {
        const rest = text.slice(lineStart).split("\n")
        for (const restLine of rest) {
          if (headingNeedsWholeDocument(restLine)) return null
        }
        break
      }
      if (
        opener &&
        opener[0] === fence[0] &&
        opener.length >= fence.length &&
        line.trim() === opener
      ) {
        fence = null
      }
    } else if (line.trim() === "") {
      afterBlankLine = true
    } else {
      if (headingNeedsWholeDocument(line, mayUnderline)) return null
      afterContentLine = opener === undefined
      if (afterBlankLine && lineStart > blockStart && !CONTINUATION_PATTERN.test(line)) {
        blocks.push(text.slice(blockStart, lineStart))
        blockStart = lineStart
      }
      afterBlankLine = false
      fence = opener ?? null
      if (opener) fenceIndent = line.indexOf(opener)
    }
    lineStart += line.length + 1
  }
  blocks.push(text.slice(blockStart))
  return blocks
}
