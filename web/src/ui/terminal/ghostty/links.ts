export type TerminalLinkKind = "url" | "path"

export interface TerminalLinkMatch {
  readonly kind: TerminalLinkKind
  readonly text: string
  readonly start: number
  readonly end: number
  readonly fallback?: { readonly text: string; readonly end: number } | undefined
}

export interface TerminalBufferLineLike {
  readonly isWrapped?: boolean | undefined
  translateToString(trimRight?: boolean): string
}

export interface WrappedTerminalLinkLineSegment {
  readonly bufferLineNumber: number
  readonly text: string
  readonly startIndex: number
  readonly endIndex: number
}

export interface WrappedTerminalLinkLine {
  readonly text: string
  readonly segments: ReadonlyArray<WrappedTerminalLinkLineSegment>
}

const URL_PATTERN = /https?:\/\/[^\s"'`<>]+/giu
const FILE_PATH_PATTERN =
  /(?:~[\\/]|\.{1,2}[\\/]|\/|[A-Za-z]:[\\/]|\\\\)[^\s"'`<>]+|(?<![\p{L}\p{M}\p{N}._$+@-])[\p{L}\p{M}\p{N}._$+@-]+(?:(?:[\\/](?:[\p{L}\p{M}\p{N}._$+@-]|\[{1,2}[\p{L}\p{M}\p{N}._-]+\]{1,2}|\([\p{L}\p{M}\p{N}._-]+\)(?=[\\/]))+)+|\.\p{L}[\p{L}\p{M}\p{N}_-]*(?=:\d+:\d|\(\d+,\d+\):\s+(?:error|warning) TS\d+:))(?:(?::\d+){1,2}|\(\d+,\d+\)(?=:\s+(?:error|warning) TS\d+:))?/gu
const QUOTED_FILE_PATH_PATTERN =
  /(["'`])(?<path>(?:~[\\/]|\.{1,2}[\\/]|\/|[A-Za-z]:[\\/]|\\\\|[\p{L}\p{M}\p{N}._ -]+[\\/])[^\r\n]*?|[\p{L}\p{M}\p{N}._ -]+\.[\p{L}\p{M}\p{N}_-]+(?::\d+){0,2})\1(?<position>(?::\d+){0,2})/gu
const POSITION_BEFORE_TEXT_PATTERN = /^.+?(?::\d+){1,2}(?=:)/u
const POSITIONS_ONLY_PATTERN = /^(?::\d+)+$/u
const PARENTHESIZED_POSITION_PATTERN = /(?<![\\/])\((\d+)(?:,(\d+))?\)$/u
const TRAILING_PUNCTUATION_PATTERN = /[.,;!?]+$/
const TRAILING_PATH_PUNCTUATION_PATTERN = /[.,;:!?]+$/
const SCHEME_URL_PATTERN = /(?<![A-Za-z\d+.-])[+-]?[A-Za-z][A-Za-z\d+.-]+:\/\/[^\s"'`<>]+/gu
const SCP_REMOTE_PATTERN = /(?<![\w.@-])[\w.-]+@[\w.-]+:[^\s"'`<>]+/gu

function trimClosingDelimiters(value: string, kind: TerminalLinkKind): string {
  const output = value.replace(
    kind === "path" ? TRAILING_PATH_PUNCTUATION_PATTERN : TRAILING_PUNCTUATION_PATTERN,
    ""
  )
  if (output.length === 0) return output
  let end = output.length

  const trimUnbalanced = (open: string, close: string) => {
    if (output[end - 1] !== close) return
    let excess = output.split(close).length - output.split(open).length
    while (excess > 0 && output[end - 1] === close) {
      end -= 1
      excess -= 1
    }
  }

  trimUnbalanced("(", ")")
  trimUnbalanced("[", "]")
  trimUnbalanced("{", "}")
  return output.slice(0, end)
}

function toPosition(_: string, row: string, column?: string): string {
  return column === undefined ? `:${row}` : `:${row}:${column}`
}

function overlaps(a: { start: number; end: number }, b: { start: number; end: number }): boolean {
  return a.start < b.end && b.start < a.end
}

export function isTerminalUrl(value: string): boolean {
  return /^https?:\/\//iu.test(value)
}

/**
 * Strips optional `:line[:col]` or `(line,col)` suffixes from a terminal file path
 * and normalizes relative workspace paths (`./src/a.ts:12:4` -> `src/a.ts`).
 */
export function parseTerminalFileLink(
  raw: string,
  workspaceCwd?: string | undefined
): { readonly path: string; readonly line?: number | undefined; readonly column?: number | undefined } | null {
  if (isTerminalUrl(raw)) return null
  let cleaned = raw.trim()
  if (cleaned.startsWith("file://")) {
    try {
      cleaned = decodeURIComponent(new URL(cleaned).pathname)
    } catch {
      return null
    }
  }
  let line: number | undefined
  let column: number | undefined
  const colonPos = /:(\d+)(?::(\d+))?$/.exec(cleaned)
  if (colonPos) {
    line = Number(colonPos[1])
    if (colonPos[2]) column = Number(colonPos[2])
    cleaned = cleaned.slice(0, colonPos.index)
  } else {
    const parenPos = /\((\d+)(?:,(\d+))?\)$/.exec(cleaned)
    if (parenPos) {
      line = Number(parenPos[1])
      if (parenPos[2]) column = Number(parenPos[2])
      cleaned = cleaned.slice(0, parenPos.index)
    }
  }
  cleaned = cleaned.replaceAll("\\", "/")
  if (workspaceCwd && workspaceCwd.trim().length > 0) {
    const normalizedCwd = workspaceCwd.trim().replaceAll("\\", "/").replace(/\/+$/, "")
    if (cleaned.startsWith(`${normalizedCwd}/`)) {
      cleaned = cleaned.slice(normalizedCwd.length + 1)
    }
  }
  cleaned = cleaned.replace(/^\.\//, "")
  if (cleaned.length === 0 || cleaned.startsWith("/") || cleaned.includes("..")) {
    return null
  }
  return {
    path: cleaned,
    ...(line !== undefined && Number.isFinite(line) ? { line } : {}),
    ...(column !== undefined && Number.isFinite(column) ? { column } : {})
  }
}

function collectMatches(
  line: string,
  kind: TerminalLinkKind,
  pattern: RegExp,
  existing: TerminalLinkMatch[]
): TerminalLinkMatch[] {
  const matches: TerminalLinkMatch[] = []
  pattern.lastIndex = 0

  for (const rawMatch of line.matchAll(pattern)) {
    const quotedPath = rawMatch.groups?.["path"]
    const quotedPos = rawMatch.groups?.["position"]
    const raw = quotedPath === undefined ? rawMatch[0] : quotedPath + (quotedPos ?? "")
    const start = (rawMatch.index ?? -1) + (quotedPath === undefined ? 0 : 1)
    if (start < 0 || raw.length === 0) continue

    const trimmed = quotedPath === undefined ? trimClosingDelimiters(raw, kind) : raw
    if (trimmed.length === 0) continue
    if (kind === "path" && isTerminalUrl(trimmed)) continue

    const cut =
      kind === "path" && quotedPath === undefined
        ? POSITION_BEFORE_TEXT_PATTERN.exec(trimmed)?.[0]
        : undefined
    const fallback =
      cut !== undefined && !POSITIONS_ONLY_PATTERN.test(trimmed.slice(cut.length)) ? cut : undefined
    const text =
      kind === "path" && /^:\s+(?:error|warning) TS\d+:/u.test(line.slice(start + trimmed.length))
        ? trimmed.replace(/\((\d+),(\d+)\)$/, ":$1:$2")
        : trimmed
    const located =
      kind === "path" && quotedPath === undefined
        ? text.replace(PARENTHESIZED_POSITION_PATTERN, toPosition)
        : text

    const candidate: TerminalLinkMatch = {
      kind,
      text,
      start,
      end: start + trimmed.length + (quotedPos ? 1 : 0),
      ...(fallback !== undefined
        ? { fallback: { text: fallback, end: start + fallback.length } }
        : located !== text
          ? { fallback: { text: located, end: start + trimmed.length } }
          : {})
    }

    const collides = [...existing, ...matches].some((other) => overlaps(candidate, other))
    if (collides) continue
    matches.push(candidate)
  }

  return matches
}

export function extractTerminalLinks(line: string): TerminalLinkMatch[] {
  const nonPathRanges = Array.from(line.matchAll(SCHEME_URL_PATTERN), (match) => ({
    start: match.index ?? 0,
    end: (match.index ?? 0) + match[0].length
  }))
  const remoteTails = Array.from(line.matchAll(SCP_REMOTE_PATTERN), (match) => ({
    start: (match.index ?? 0) + match[0].indexOf(":") + 1,
    end: (match.index ?? 0) + match[0].length
  }))
  const urlMatches = collectMatches(line, "url", URL_PATTERN, [])
  const quotedMatches = collectMatches(line, "path", QUOTED_FILE_PATH_PATTERN, urlMatches)
  const pathMatches = collectMatches(line, "path", FILE_PATH_PATTERN, [
    ...urlMatches,
    ...quotedMatches
  ])
  return [...urlMatches, ...quotedMatches, ...pathMatches]
    .filter(
      (match) =>
        match.kind === "url" ||
        (!nonPathRanges.some((range) => overlaps(match, range)) &&
          !remoteTails.some((tail) => match.start >= tail.start && match.end <= tail.end))
    )
    .sort((a, b) => a.start - b.start)
}

export function collectWrappedTerminalLinkLine(
  bufferLineNumber: number,
  getLine: (bufferLineIndex: number) => TerminalBufferLineLike | null | undefined
): WrappedTerminalLinkLine | null {
  const anchorLine = getLine(bufferLineNumber - 1)
  if (!anchorLine) return null

  let startBufferLineNumber = bufferLineNumber
  let startLine = anchorLine

  while (startBufferLineNumber > 1 && startLine.isWrapped) {
    const previousLine = getLine(startBufferLineNumber - 2)
    if (!previousLine) return null
    startBufferLineNumber -= 1
    startLine = previousLine
  }

  const segments: WrappedTerminalLinkLineSegment[] = []
  let nextStartIndex = 0
  let currentBufferLineNumber = startBufferLineNumber

  while (true) {
    const currentLine = getLine(currentBufferLineNumber - 1)
    if (!currentLine) break

    const nextLine = getLine(currentBufferLineNumber)
    const hasWrappedContinuation = nextLine?.isWrapped === true
    const text = currentLine.translateToString(!hasWrappedContinuation)

    segments.push({
      bufferLineNumber: currentBufferLineNumber,
      text,
      startIndex: nextStartIndex,
      endIndex: nextStartIndex + text.length
    })
    nextStartIndex += text.length

    if (!hasWrappedContinuation) break
    currentBufferLineNumber += 1
  }

  return {
    text: segments.map((segment) => segment.text).join(""),
    segments
  }
}
