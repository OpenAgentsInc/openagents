/**
 * Layer 7 — Pure-functional Vim modal editor state machine for the Psionic Code composer.
 *
 * Supports `"normal" | "insert" | "visual"` modes, full motions (`h/j/k/l`, `gj/gk`,
 * `w/b/e`, `W/B/E`, `f/F/t/T/;/,`, `0/^/$`, `gg/G`), leading + post-operator +
 * multiplicative numeric counts (`3w`, `d2w`, `2d3w`), operators & actions (`d`, `c`,
 * `y`, `D`, `C`, `Y`, `x`, `r<ch>`, `>>`, `<<`, `~`, `J`, `s`, `S`, `p`, `P`, `u`, `.`
 * dot-repeat), all 15 `i`/`a` text objects (`w`, `W`, `"`, `'`, `` ` ``, `()`/`b`,
 * `[]`, `{}`/`B`, `<>`, `p`, `s`), `Ctrl+[` insert exit, DECSCUSR cursor style helper,
 * and cross-turn persistence of register, `lastEdit`, and `lastFind`.
 */

export type VimMode = "normal" | "insert" | "visual"
export type VimOperator = "d" | "c" | "y" | ">" | "<"
export type VimCursorStyle = "block" | "line"
export type VimFindKind = "f" | "F" | "t" | "T"

export type VimPendingPrefix = "g" | "i" | "a" | "f" | "F" | "t" | "T" | "r"

export interface VimFindMotion {
  readonly kind: VimFindKind
  readonly char: string
}

export interface VimKeyInput {
  readonly name?: string | undefined
  readonly sequence?: string | undefined
  readonly ctrl?: boolean | undefined
  readonly meta?: boolean | undefined
  readonly shift?: boolean | undefined
}

export interface VimSnapshot {
  readonly text: string
  readonly cursor: number
}

export interface VimRegister {
  readonly text: string
  readonly linewise: boolean
}

export interface VimRecordedEdit {
  readonly keys: ReadonlyArray<VimKeyInput>
  readonly insertKeys?: ReadonlyArray<VimKeyInput> | undefined
}

export interface VimRecordingSession {
  readonly triggerKeys: ReadonlyArray<VimKeyInput>
  readonly insertKeys: ReadonlyArray<VimKeyInput>
}

export interface VimState {
  readonly mode: VimMode
  readonly text: string
  readonly cursor: number
  readonly visualAnchor?: number | undefined
  readonly pendingOperator?: VimOperator | undefined
  readonly operatorCount?: number | undefined
  readonly pendingPrefix?: VimPendingPrefix | undefined
  readonly countBuffer: string
  readonly pendingKeys: ReadonlyArray<VimKeyInput>
  readonly register: VimRegister
  readonly undoStack: ReadonlyArray<VimSnapshot>
  readonly lastEdit?: VimRecordedEdit | undefined
  readonly lastFind?: VimFindMotion | undefined
  readonly recordingInsert?: VimRecordingSession | undefined
  readonly wrapWidth?: number | undefined
}

export interface VimReduceOptions {
  readonly wrapWidth?: number | undefined
}

export interface VimReduceResult {
  readonly state: VimState
  readonly consumed: boolean
  readonly action: "none" | "submit" | "help"
}

const MAX_VIM_UNDO = 100
const INDENT_SPACES = "  "

export function createVimState(
  options: {
    readonly text?: string | undefined
    readonly cursor?: number | undefined
    readonly mode?: VimMode | undefined
    readonly register?: VimRegister | undefined
    readonly lastEdit?: VimRecordedEdit | undefined
    readonly lastFind?: VimFindMotion | undefined
    readonly wrapWidth?: number | undefined
  } = {}
): VimState {
  const text = options.text ?? ""
  const mode = options.mode ?? "insert"
  const rawCursor = options.cursor ?? text.length
  const cursor = clampCursor(text, rawCursor, mode)
  return {
    mode,
    text,
    cursor,
    countBuffer: "",
    pendingKeys: [],
    register: options.register ?? { text: "", linewise: false },
    undoStack: [],
    ...(options.lastEdit ? { lastEdit: options.lastEdit } : {}),
    ...(options.lastFind ? { lastFind: options.lastFind } : {}),
    ...(options.wrapWidth !== undefined ? { wrapWidth: options.wrapWidth } : {})
  }
}

/**
 * Reset the composer buffer for a new turn while preserving the unnamed yank
 * register, `lastEdit` (for `.` dot-repeat across turns), and `lastFind` (`;`/`,`).
 */
export function resetVimForNewTurn(
  state: VimState,
  options: {
    readonly text?: string | undefined
    readonly cursor?: number | undefined
    readonly mode?: VimMode | undefined
  } = {}
): VimState {
  return createVimState({
    text: options.text ?? "",
    cursor: options.cursor,
    mode: options.mode ?? "insert",
    register: state.register,
    lastEdit: state.lastEdit,
    lastFind: state.lastFind,
    wrapWidth: state.wrapWidth
  })
}

export function syncVimBuffer(
  state: VimState,
  text: string,
  cursor: number
): VimState {
  const clamped = clampCursor(text, cursor, state.mode)
  if (state.text === text && state.cursor === clamped) return state
  return {
    ...state,
    text,
    cursor: clamped
  }
}

/**
 * Records a keystroke typed while in Insert mode when the host textarea handles
 * text mutation natively, ensuring `.` (dot-repeat) replays inserted text faithfully.
 */
export function recordVimInsertKey(state: VimState, key: VimKeyInput): VimState {
  if (state.mode !== "insert" || !state.recordingInsert) return state
  return {
    ...state,
    recordingInsert: {
      ...state.recordingInsert,
      insertKeys: [...state.recordingInsert.insertKeys, key]
    }
  }
}

export function isVimInsertExitKey(key: VimKeyInput): boolean {
  if (key.name === "escape") return true
  if (key.ctrl && (key.name === "[" || key.sequence === "\x1b")) return true
  if (key.sequence === "\x1b" && !key.meta) return true
  return false
}

/**
 * Predicate for TUI host wiring (`chatApp.ts`) indicating whether `key` should be
 * routed through `reduceVimKey`. Properly allows `Ctrl+[` in Insert mode while
 * leaving other `Ctrl`/`Meta` shortcuts free for keymap/readline bindings.
 */
export function shouldVimInterceptKey(state: VimState, key: VimKeyInput): boolean {
  if (state.mode === "insert") {
    return isVimInsertExitKey(key)
  }
  if (key.ctrl || key.meta) {
    return false
  }
  return true
}

export function getVimCursorStyle(mode: VimMode): VimCursorStyle {
  return mode === "insert" ? "line" : "block"
}

export function getVimVisualRange(
  state: VimState
): { readonly start: number; readonly end: number } | undefined {
  if (state.mode !== "visual" || state.visualAnchor === undefined) return undefined
  if (state.text.length === 0) return { start: 0, end: 0 }
  const maxStart = stepCharBackward(state.text, state.text.length)
  const a = snapToSurrogateStart(state.text, Math.max(0, Math.min(maxStart, state.visualAnchor)))
  const b = snapToSurrogateStart(state.text, Math.max(0, Math.min(maxStart, state.cursor)))
  const start = Math.min(a, b)
  const hi = Math.max(a, b)
  const pillAtHi = findPillAtStart(state.text, hi)
  const end = Math.min(state.text.length, pillAtHi ? pillAtHi.end : charEndAt(state.text, hi))
  return { start, end }
}

export function formatVimModeBadge(mode: VimMode): string {
  if (mode === "normal") return "NORMAL"
  if (mode === "visual") return "VISUAL"
  return "INSERT"
}

// --- Line / Offset Geometry Helpers ---

interface LineSpan {
  readonly lineIndex: number
  readonly start: number
  readonly end: number // index of '\n' or text.length
  readonly text: string
}

function getLineSpans(text: string): ReadonlyArray<LineSpan> {
  const lines = text.split("\n")
  const spans: Array<LineSpan> = []
  let offset = 0
  for (let i = 0; i < lines.length; i += 1) {
    const lineText = lines[i] ?? ""
    const start = offset
    const end = start + lineText.length
    spans.push({ lineIndex: i, start, end, text: lineText })
    offset = end + 1
  }
  return spans
}

function getLineAtOffset(spans: ReadonlyArray<LineSpan>, offset: number): LineSpan {
  for (let i = 0; i < spans.length; i += 1) {
    const span = spans[i]!
    if (offset <= span.end || i === spans.length - 1) {
      return span
    }
  }
  return spans[0]!
}

const COMPOSER_PILL_SPAN_RE = /\[Pasted text #\d+[^\]\r\n]*\]|\[Image #\d+\]/g

function isHighSurrogateCode(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff
}

function isLowSurrogateCode(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff
}

function isSurrogatePairAt(text: string, index: number): boolean {
  return (
    index >= 0 &&
    index + 1 < text.length &&
    isHighSurrogateCode(text.charCodeAt(index)) &&
    isLowSurrogateCode(text.charCodeAt(index + 1))
  )
}

function snapToSurrogateStart(text: string, offset: number): number {
  if (
    offset > 0 &&
    offset < text.length &&
    isHighSurrogateCode(text.charCodeAt(offset - 1)) &&
    isLowSurrogateCode(text.charCodeAt(offset))
  ) {
    return offset - 1
  }
  return offset
}

function charEndAt(text: string, offset: number): number {
  if (offset < 0) return 0
  if (offset >= text.length) return text.length
  const start = snapToSurrogateStart(text, offset)
  return start + (isSurrogatePairAt(text, start) ? 2 : 1)
}

function stepCharBackward(text: string, offset: number): number {
  if (offset <= 0 || text.length === 0) return 0
  const clamped = Math.min(text.length, offset)
  const snapped = snapToSurrogateStart(text, clamped)
  if (snapped < clamped) return snapped
  return snapToSurrogateStart(text, clamped - 1)
}

function scalarAt(text: string, pos: number): string | undefined {
  if (pos < 0 || pos >= text.length) return undefined
  const cp = text.codePointAt(pos)
  return cp === undefined ? undefined : String.fromCodePoint(cp)
}

function advanceScalarsInRange(
  text: string,
  start: number,
  maxEnd: number,
  count: number
): { readonly end: number; readonly advanced: number } {
  let pos = snapToSurrogateStart(text, Math.max(0, Math.min(maxEnd, start)))
  let advanced = 0
  while (advanced < count && pos < maxEnd) {
    const next = charEndAt(text, pos)
    if (next > maxEnd) break
    pos = next
    advanced += 1
  }
  return { end: pos, advanced }
}

function findPillContainingStrictly(
  text: string,
  offset: number
): { readonly start: number; readonly end: number } | undefined {
  if (text.length === 0 || !text.includes("[")) return undefined
  COMPOSER_PILL_SPAN_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = COMPOSER_PILL_SPAN_RE.exec(text)) !== null) {
    const start = match.index
    const end = start + match[0].length
    if (offset > start && offset < end) {
      return { start, end }
    }
  }
  return undefined
}

function findPillAtStart(
  text: string,
  offset: number
): { readonly start: number; readonly end: number } | undefined {
  if (text.length === 0 || text[offset] !== "[") return undefined
  COMPOSER_PILL_SPAN_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = COMPOSER_PILL_SPAN_RE.exec(text)) !== null) {
    if (match.index === offset) {
      return { start: match.index, end: match.index + match[0].length }
    }
  }
  return undefined
}

/**
 * Snaps `cursor` out of UTF-16 surrogate-pair interiors and atomic composer pills
 * (`[Image #N]`, `[Pasted text #N ...]`), respecting Vim normal/visual vs insert bounds.
 */
export function snapCursorOutOfPills(
  text: string,
  cursor: number,
  mode: VimMode = "normal",
  direction: "left" | "right" = "left"
): number {
  if (text.length === 0) return 0
  if (mode === "insert") {
    const bounded = snapToSurrogateStart(text, Math.max(0, Math.min(text.length, cursor)))
    const pill = findPillContainingStrictly(text, bounded)
    if (!pill) return bounded
    return direction === "right" ? pill.end : pill.start
  }
  const maxStart = stepCharBackward(text, text.length)
  let bounded = snapToSurrogateStart(text, Math.max(0, Math.min(maxStart, cursor)))
  // In normal/visual mode, don't sit on '\n' if the line has characters before it
  if (text[bounded] === "\n" && bounded > 0 && text[bounded - 1] !== "\n") {
    bounded = stepCharBackward(text, bounded)
  }
  const pill = findPillContainingStrictly(text, bounded)
  if (!pill) return bounded
  if (direction === "right") {
    const spans = getLineSpans(text)
    const line = getLineAtOffset(spans, pill.start)
    if (pill.end < line.end) {
      return pill.end
    }
  }
  return pill.start
}

function clampCursor(
  text: string,
  cursor: number,
  mode: VimMode,
  direction: "left" | "right" = "left"
): number {
  return snapCursorOutOfPills(text, cursor, mode, direction)
}

function isWordChar(ch: string | undefined): boolean {
  if (!ch) return false
  return /[\p{L}\p{N}_]/u.test(ch)
}

function isWhitespace(ch: string | undefined): boolean {
  if (!ch) return false
  return /\s/.test(ch)
}

function charClass(ch: string | undefined): 0 | 1 | 2 {
  if (!ch || isWhitespace(ch)) return 0
  if (isWordChar(ch)) return 1
  return 2
}

// --- Word & WORD Motions ---

function moveWordForward(text: string, cursor: number, count: number, bigWord: boolean): number {
  if (text.length === 0) return 0
  const maxStart = stepCharBackward(text, text.length)
  let pos = snapToSurrogateStart(text, Math.max(0, Math.min(maxStart, cursor)))
  for (let step = 0; step < count; step += 1) {
    if (pos >= maxStart) return snapCursorOutOfPills(text, maxStart, "normal", "left")
    const pillHere = findPillAtStart(text, pos) ?? findPillContainingStrictly(text, pos)
    if (pillHere) {
      pos = pillHere.end
    } else if (bigWord) {
      while (pos < text.length && !isWhitespace(scalarAt(text, pos))) {
        const pill = findPillAtStart(text, pos)
        if (pill) break
        pos = charEndAt(text, pos)
      }
    } else {
      const startClass = charClass(scalarAt(text, pos))
      if (startClass !== 0) {
        while (pos < text.length && charClass(scalarAt(text, pos)) === startClass) {
          const pill = findPillAtStart(text, pos)
          if (pill) break
          pos = charEndAt(text, pos)
        }
      }
    }
    while (pos < text.length && isWhitespace(scalarAt(text, pos))) {
      pos = charEndAt(text, pos)
    }
    if (pos >= text.length) {
      return snapCursorOutOfPills(text, maxStart, "normal", "left")
    }
  }
  return snapCursorOutOfPills(text, pos, "normal", "left")
}

function moveWordForwardForOperator(
  text: string,
  cursor: number,
  count: number,
  includeTrailingWhitespace: boolean,
  bigWord: boolean
): number {
  if (text.length === 0) return 0
  let pos = snapToSurrogateStart(text, Math.max(0, Math.min(text.length, cursor)))
  for (let step = 0; step < count; step += 1) {
    if (pos >= text.length) return text.length
    const isLast = step === count - 1
    const isBlank = isWhitespace(scalarAt(text, pos))
    if (!isBlank) {
      if (bigWord) {
        while (pos < text.length && !isWhitespace(scalarAt(text, pos))) {
          pos = charEndAt(text, pos)
        }
      } else {
        const startClass = charClass(scalarAt(text, pos))
        while (pos < text.length && charClass(scalarAt(text, pos)) === startClass) {
          pos = charEndAt(text, pos)
        }
      }
      if (!isLast || includeTrailingWhitespace) {
        while (pos < text.length && text[pos] !== "\n" && isWhitespace(scalarAt(text, pos))) {
          pos = charEndAt(text, pos)
        }
      }
    } else {
      while (pos < text.length && text[pos] !== "\n" && isWhitespace(scalarAt(text, pos))) {
        pos = charEndAt(text, pos)
      }
      if (!includeTrailingWhitespace && isLast) {
        // `cw`/`cW` starting on whitespace deletes only the whitespace run
        continue
      }
    }
  }
  return Math.min(text.length, pos)
}

function moveWordBackward(text: string, cursor: number, count: number, bigWord: boolean): number {
  if (text.length === 0) return 0
  const maxStart = stepCharBackward(text, text.length)
  let pos = snapToSurrogateStart(text, Math.max(0, Math.min(maxStart, cursor)))
  for (let step = 0; step < count; step += 1) {
    if (pos <= 0) return 0
    pos = stepCharBackward(text, pos)
    while (pos > 0 && isWhitespace(scalarAt(text, pos))) {
      pos = stepCharBackward(text, pos)
    }
    const insidePill = findPillContainingStrictly(text, pos)
    if (insidePill) {
      pos = insidePill.start
      continue
    }
    if (bigWord) {
      while (pos > 0) {
        const prev = stepCharBackward(text, pos)
        if (isWhitespace(scalarAt(text, prev)) || findPillContainingStrictly(text, prev)) break
        pos = prev
      }
    } else {
      const cls = charClass(scalarAt(text, pos))
      while (pos > 0) {
        const prev = stepCharBackward(text, pos)
        if (charClass(scalarAt(text, prev)) !== cls || findPillContainingStrictly(text, prev)) {
          break
        }
        pos = prev
      }
    }
  }
  return snapCursorOutOfPills(text, pos, "normal", "left")
}

function moveWordEnd(text: string, cursor: number, count: number, bigWord: boolean): number {
  if (text.length === 0) return 0
  const maxStart = stepCharBackward(text, text.length)
  let pos = snapToSurrogateStart(text, Math.max(0, Math.min(maxStart, cursor)))
  for (let step = 0; step < count; step += 1) {
    if (pos >= maxStart) return snapCursorOutOfPills(text, maxStart, "normal", "left")
    const startPill = findPillAtStart(text, pos)
    if (startPill && startPill.end < text.length) {
      pos = startPill.end
    } else {
      pos = Math.min(maxStart, charEndAt(text, pos))
    }
    while (pos < maxStart && isWhitespace(scalarAt(text, pos))) {
      pos = Math.min(maxStart, charEndAt(text, pos))
    }
    const landedPill = findPillAtStart(text, pos) ?? findPillContainingStrictly(text, pos)
    if (landedPill) {
      pos = landedPill.start
      continue
    }
    if (bigWord) {
      while (pos < maxStart) {
        const next = charEndAt(text, pos)
        if (next >= text.length || isWhitespace(scalarAt(text, next)) || findPillAtStart(text, next)) {
          break
        }
        pos = next
      }
    } else {
      const cls = charClass(scalarAt(text, pos))
      while (pos < maxStart) {
        const next = charEndAt(text, pos)
        if (
          next >= text.length ||
          charClass(scalarAt(text, next)) !== cls ||
          findPillAtStart(text, next)
        ) {
          break
        }
        pos = next
      }
    }
  }
  return snapCursorOutOfPills(text, pos, "normal", "left")
}

// --- Visual-Line (`gj` / `gk`) Motions ---

interface VisualRowSpan {
  readonly start: number
  readonly end: number // exclusive
}

function buildVisualRows(text: string, wrapWidth: number): ReadonlyArray<VisualRowSpan> {
  const width = Math.max(1, Math.floor(wrapWidth))
  const spans = getLineSpans(text)
  const rows: Array<VisualRowSpan> = []
  for (const span of spans) {
    if (span.text.length === 0) {
      rows.push({ start: span.start, end: span.start })
      continue
    }
    for (let offset = 0; offset < span.text.length; offset += width) {
      const rowStart = span.start + offset
      const rowEnd = Math.min(span.end, rowStart + width)
      rows.push({ start: rowStart, end: rowEnd })
    }
  }
  return rows
}

function moveVisualLine(
  text: string,
  cursor: number,
  direction: 1 | -1,
  count: number,
  wrapWidth: number | undefined
): number {
  if (text.length === 0) return 0
  if (wrapWidth === undefined || wrapWidth <= 0) {
    const spans = getLineSpans(text)
    const cur = getLineAtOffset(spans, cursor)
    const col = cursor - cur.start
    const targetIdx = Math.max(0, Math.min(spans.length - 1, cur.lineIndex + direction * count))
    const targetLine = spans[targetIdx]!
    const maxCol = Math.max(0, targetLine.text.length - 1)
    return targetLine.start + Math.min(col, maxCol)
  }

  const rows = buildVisualRows(text, wrapWidth)
  let currentRowIdx = rows.length - 1
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]!
    const emptyLineMatch = row.start === row.end && cursor === row.start
    const insideMatch = cursor >= row.start && cursor < row.end
    if (emptyLineMatch || insideMatch) {
      currentRowIdx = i
      break
    }
  }
  const curRow = rows[currentRowIdx]!
  const col = Math.max(0, cursor - curRow.start)
  const targetRowIdx = Math.max(0, Math.min(rows.length - 1, currentRowIdx + direction * count))
  const targetRow = rows[targetRowIdx]!
  if (targetRow.end <= targetRow.start) return targetRow.start
  return Math.min(targetRow.end - 1, targetRow.start + col)
}

// --- Single-Line Character Find (`f`/`F`/`t`/`T`/`;`/`,`) ---

function findCharOnLine(
  text: string,
  cursor: number,
  kind: VimFindKind,
  targetChar: string,
  count: number
): number | undefined {
  if (text.length === 0 || targetChar.length === 0) return undefined
  const spans = getLineSpans(text)
  const cur = getLineAtOffset(spans, cursor)
  const forward = kind === "f" || kind === "t"
  const till = kind === "t" || kind === "T"

  if (forward) {
    let searchFrom = cursor + 1
    let found = -1
    for (let step = 0; step < count; step += 1) {
      found = -1
      for (let i = searchFrom; i < cur.end; i += 1) {
        if (text[i] === targetChar) {
          found = i
          break
        }
      }
      if (found < 0) return undefined
      searchFrom = found + 1
    }
    return till ? found - 1 : found
  }

  let searchFrom = cursor - 1
  let found = -1
  for (let step = 0; step < count; step += 1) {
    found = -1
    for (let i = searchFrom; i >= cur.start; i -= 1) {
      if (text[i] === targetChar) {
        found = i
        break
      }
    }
    if (found < 0) return undefined
    searchFrom = found - 1
  }
  return till ? found + 1 : found
}

function invertFindKind(kind: VimFindKind): VimFindKind {
  switch (kind) {
    case "f":
      return "F"
    case "F":
      return "f"
    case "t":
      return "T"
    case "T":
      return "t"
  }
}

// --- All 15 Text Objects (`i`/`a` × word, WORD, quotes, brackets, paragraph, sentence) ---

interface TextObjectRange {
  readonly start: number
  readonly end: number
  readonly linewise?: boolean | undefined
}

function findWordTextObject(
  text: string,
  cursor: number,
  around: boolean,
  bigWord: boolean
): TextObjectRange {
  if (text.length === 0) return { start: 0, end: 0 }
  const maxStart = stepCharBackward(text, text.length)
  const pos = snapToSurrogateStart(text, Math.max(0, Math.min(maxStart, cursor)))
  let start = pos
  let end = charEndAt(text, pos)

  if (bigWord) {
    if (isWhitespace(scalarAt(text, pos))) {
      while (start > 0) {
        const prev = stepCharBackward(text, start)
        if (text[prev] === "\n" || !isWhitespace(scalarAt(text, prev))) break
        start = prev
      }
      while (end < text.length && text[end] !== "\n" && isWhitespace(scalarAt(text, end))) {
        end = charEndAt(text, end)
      }
      if (around) {
        while (end < text.length && !isWhitespace(scalarAt(text, end))) {
          end = charEndAt(text, end)
        }
      }
      return { start, end }
    }
    while (start > 0) {
      const prev = stepCharBackward(text, start)
      if (isWhitespace(scalarAt(text, prev))) break
      start = prev
    }
    while (end < text.length && !isWhitespace(scalarAt(text, end))) {
      end = charEndAt(text, end)
    }
  } else {
    const cls = charClass(scalarAt(text, pos))
    if (cls === 0) {
      while (start > 0) {
        const prev = stepCharBackward(text, start)
        if (text[prev] === "\n" || !isWhitespace(scalarAt(text, prev))) break
        start = prev
      }
      while (end < text.length && text[end] !== "\n" && isWhitespace(scalarAt(text, end))) {
        end = charEndAt(text, end)
      }
      if (around && end < text.length && text[end] !== "\n") {
        const nextCls = charClass(scalarAt(text, end))
        while (end < text.length && charClass(scalarAt(text, end)) === nextCls) {
          end = charEndAt(text, end)
        }
      }
      return { start, end }
    }
    while (start > 0) {
      const prev = stepCharBackward(text, start)
      if (charClass(scalarAt(text, prev)) !== cls) break
      start = prev
    }
    while (end < text.length && charClass(scalarAt(text, end)) === cls) {
      end = charEndAt(text, end)
    }
  }

  if (around) {
    const origEnd = end
    while (end < text.length && text[end] !== "\n" && isWhitespace(scalarAt(text, end))) {
      end = charEndAt(text, end)
    }
    if (end === origEnd) {
      // No trailing whitespace on line; include leading whitespace on same line if any
      while (start > 0) {
        const prev = stepCharBackward(text, start)
        if (text[prev] === "\n" || !isWhitespace(scalarAt(text, prev))) break
        start = prev
      }
    }
  }
  return { start, end }
}

function isEscaped(text: string, idx: number, lineStart: number): boolean {
  let backslashes = 0
  let p = idx - 1
  while (p >= lineStart && text[p] === "\\") {
    backslashes += 1
    p -= 1
  }
  return backslashes % 2 === 1
}

function findQuoteTextObject(
  text: string,
  cursor: number,
  quote: string,
  around: boolean
): TextObjectRange | undefined {
  if (text.length === 0) return undefined
  const spans = getLineSpans(text)
  const cur = getLineAtOffset(spans, cursor)
  const positions: Array<number> = []
  for (let i = cur.start; i < cur.end; i += 1) {
    if (text[i] === quote && !isEscaped(text, i, cur.start)) {
      positions.push(i)
    }
  }
  if (positions.length < 2) return undefined

  // Pair quotes sequentially on the line: (0,1), (2,3), ...
  for (let i = 0; i + 1 < positions.length; i += 2) {
    const open = positions[i]!
    const close = positions[i + 1]!
    if (cursor >= open && cursor <= close) {
      return around ? { start: open, end: close + 1 } : { start: open + 1, end: close }
    }
  }
  // If cursor is before the next quoted pair on the same line, jump forward (real Vim behavior)
  for (let i = 0; i + 1 < positions.length; i += 2) {
    const open = positions[i]!
    const close = positions[i + 1]!
    if (open > cursor) {
      return around ? { start: open, end: close + 1 } : { start: open + 1, end: close }
    }
  }
  return undefined
}

function findBracketTextObject(
  text: string,
  cursor: number,
  openCh: string,
  closeCh: string,
  around: boolean,
  count: number
): TextObjectRange | undefined {
  if (text.length === 0) return undefined
  const pos = Math.max(0, Math.min(text.length - 1, cursor))

  const findMatchingClose = (openIdx: number): number => {
    let depth = 0
    for (let i = openIdx; i < text.length; i += 1) {
      if (text[i] === openCh) depth += 1
      else if (text[i] === closeCh) {
        depth -= 1
        if (depth === 0) return i
      }
    }
    return -1
  }

  const findMatchingOpen = (closeIdx: number): number => {
    let depth = 0
    for (let i = closeIdx; i >= 0; i -= 1) {
      if (text[i] === closeCh) depth += 1
      else if (text[i] === openCh) {
        depth -= 1
        if (depth === 0) return i
      }
    }
    return -1
  }

  let openIdx = -1
  let closeIdx = -1

  if (text[pos] === openCh) {
    openIdx = pos
    closeIdx = findMatchingClose(openIdx)
  } else if (text[pos] === closeCh) {
    closeIdx = pos
    openIdx = findMatchingOpen(closeIdx)
  } else {
    // Search backward for innermost enclosing open bracket
    let depth = 0
    for (let i = pos - 1; i >= 0; i -= 1) {
      if (text[i] === closeCh) {
        depth += 1
      } else if (text[i] === openCh) {
        if (depth === 0) {
          const matchedClose = findMatchingClose(i)
          if (matchedClose >= pos) {
            openIdx = i
            closeIdx = matchedClose
            break
          }
        } else {
          depth -= 1
        }
      }
    }
    // Fallback: look forward on current line for next opening bracket
    if (openIdx < 0) {
      const spans = getLineSpans(text)
      const cur = getLineAtOffset(spans, pos)
      for (let i = pos + 1; i < cur.end; i += 1) {
        if (text[i] === openCh) {
          const matchedClose = findMatchingClose(i)
          if (matchedClose > i) {
            openIdx = i
            closeIdx = matchedClose
            break
          }
        }
      }
    }
  }

  if (openIdx < 0 || closeIdx < 0) return undefined

  // Expand outward for counts > 1 (e.g. `d2i(`)
  for (let step = 1; step < count; step += 1) {
    let depth = 0
    let outerOpen = -1
    for (let i = openIdx - 1; i >= 0; i -= 1) {
      if (text[i] === closeCh) depth += 1
      else if (text[i] === openCh) {
        if (depth === 0) {
          const matched = findMatchingClose(i)
          if (matched > closeIdx) {
            outerOpen = i
            closeIdx = matched
            break
          }
        } else {
          depth -= 1
        }
      }
    }
    if (outerOpen < 0) break
    openIdx = outerOpen
  }

  return around ? { start: openIdx, end: closeIdx + 1 } : { start: openIdx + 1, end: closeIdx }
}

function findParagraphTextObject(
  text: string,
  cursor: number,
  around: boolean
): TextObjectRange {
  if (text.length === 0) return { start: 0, end: 0, linewise: true }
  const spans = getLineSpans(text)
  const cur = getLineAtOffset(spans, cursor)
  const isBlankLine = (s: LineSpan): boolean => s.text.trim().length === 0
  const curBlank = isBlankLine(cur)

  let startLine = cur.lineIndex
  let endLine = cur.lineIndex

  while (startLine > 0 && isBlankLine(spans[startLine - 1]!) === curBlank) {
    startLine -= 1
  }
  while (endLine < spans.length - 1 && isBlankLine(spans[endLine + 1]!) === curBlank) {
    endLine += 1
  }

  if (around) {
    if (curBlank) {
      // Blank run + following non-blank paragraph
      while (endLine < spans.length - 1 && !isBlankLine(spans[endLine + 1]!)) {
        endLine += 1
      }
    } else {
      // Non-blank paragraph + trailing blank lines (or leading blank lines if last paragraph)
      const origEnd = endLine
      while (endLine < spans.length - 1 && isBlankLine(spans[endLine + 1]!)) {
        endLine += 1
      }
      if (endLine === origEnd) {
        while (startLine > 0 && isBlankLine(spans[startLine - 1]!)) {
          startLine -= 1
        }
      }
    }
  }

  return {
    start: spans[startLine]!.start,
    end: spans[endLine]!.end,
    linewise: true
  }
}

function findSentenceTextObject(
  text: string,
  cursor: number,
  around: boolean
): TextObjectRange {
  if (text.length === 0) return { start: 0, end: 0 }
  const pos = Math.max(0, Math.min(text.length - 1, cursor))

  const isSentenceEndPunct = (idx: number): boolean => {
    const ch = text[idx]
    if (ch !== "." && ch !== "!" && ch !== "?") return false
    const next = text[idx + 1]
    return next === undefined || isWhitespace(next) || next === '"' || next === "'" || next === ")"
  }

  // Find start of current sentence (first non-whitespace after previous sentence boundary or BOF)
  let start = 0
  for (let i = pos - 1; i >= 0; i -= 1) {
    if (isSentenceEndPunct(i)) {
      let s = i + 1
      while (s < text.length && (text[s] === '"' || text[s] === "'" || text[s] === ")")) s += 1
      while (s < text.length && isWhitespace(text[s])) s += 1
      if (s <= pos) {
        start = s
        break
      }
    }
  }
  while (start < pos && isWhitespace(text[start])) start += 1

  // Find end of current sentence
  let end = text.length
  for (let i = Math.max(start, pos); i < text.length; i += 1) {
    if (isSentenceEndPunct(i)) {
      end = i + 1
      while (end < text.length && (text[end] === '"' || text[end] === "'" || text[end] === ")")) {
        end += 1
      }
      break
    }
  }

  if (around) {
    const origEnd = end
    while (end < text.length && text[end] !== "\n" && isWhitespace(text[end])) {
      end += 1
    }
    if (end === origEnd) {
      while (start > 0 && text[start - 1] !== "\n" && isWhitespace(text[start - 1])) {
        start -= 1
      }
    }
  } else {
    while (end > start && isWhitespace(text[end - 1])) {
      end -= 1
    }
  }

  return { start, end }
}

function resolveTextObject(
  text: string,
  cursor: number,
  objChar: string,
  around: boolean,
  count: number
): TextObjectRange | undefined {
  switch (objChar) {
    case "w":
      return findWordTextObject(text, cursor, around, false)
    case "W":
      return findWordTextObject(text, cursor, around, true)
    case '"':
    case "'":
    case "`":
      return findQuoteTextObject(text, cursor, objChar, around)
    case "(":
    case ")":
    case "b":
      return findBracketTextObject(text, cursor, "(", ")", around, count)
    case "[":
    case "]":
      return findBracketTextObject(text, cursor, "[", "]", around, count)
    case "{":
    case "}":
    case "B":
      return findBracketTextObject(text, cursor, "{", "}", around, count)
    case "<":
    case ">":
      return findBracketTextObject(text, cursor, "<", ">", around, count)
    case "p":
      return findParagraphTextObject(text, cursor, around)
    case "s":
      return findSentenceTextObject(text, cursor, around)
    default:
      return undefined
  }
}

function firstNonWhitespaceOnLine(span: LineSpan): number {
  const match = /\S/.exec(span.text)
  if (!match) return span.start
  return span.start + match.index
}

function extractKeyChar(key: VimKeyInput): string | undefined {
  if (key.ctrl || key.meta) return undefined
  if (key.name === "space") return " "
  if (typeof key.sequence === "string" && key.sequence.length > 0) {
    // Support single UTF-16 char or surrogate-pair Unicode scalar
    const cp = key.sequence.codePointAt(0)
    if (cp !== undefined && cp >= 0x20 && cp !== 0x7f) {
      const firstScalar = String.fromCodePoint(cp)
      if (firstScalar === key.sequence) {
        return key.sequence
      }
    }
  }
  if (typeof key.name === "string" && key.name.length === 1) {
    const code = key.name.charCodeAt(0)
    if (code >= 0x20 && code !== 0x7f) {
      return key.shift ? key.name.toUpperCase() : key.name
    }
  }
  return undefined
}

function pushUndo(state: VimState): ReadonlyArray<VimSnapshot> {
  const next = [...state.undoStack, { text: state.text, cursor: state.cursor }]
  return next.length > MAX_VIM_UNDO ? next.slice(next.length - MAX_VIM_UNDO) : next
}

function clearPending(state: VimState): VimState {
  return {
    ...state,
    pendingOperator: undefined,
    operatorCount: undefined,
    pendingPrefix: undefined,
    countBuffer: "",
    pendingKeys: []
  }
}

function parseCount(countBuffer: string): { readonly count: number; readonly explicit: boolean } {
  if (countBuffer.length === 0) return { count: 1, explicit: false }
  const parsed = Number.parseInt(countBuffer, 10)
  if (!Number.isFinite(parsed) || parsed <= 0) return { count: 1, explicit: false }
  return { count: Math.min(1_000, parsed), explicit: true }
}

function getEffectiveCount(state: VimState): { readonly count: number; readonly explicit: boolean } {
  const { count: motionCount, explicit: explicitMotion } = parseCount(state.countBuffer)
  if (state.operatorCount !== undefined) {
    return {
      count: Math.min(1_000, state.operatorCount * motionCount),
      explicit: true
    }
  }
  return { count: motionCount, explicit: explicitMotion }
}

function applyIndentLineRange(
  state: VimState,
  direction: ">" | "<",
  startLineIdx: number,
  endLineIdx: number,
  recordedKeys: ReadonlyArray<VimKeyInput>
): VimState {
  const spans = getLineSpans(state.text)
  const lo = Math.max(0, Math.min(spans.length - 1, startLineIdx))
  const hi = Math.max(lo, Math.min(spans.length - 1, endLineIdx))
  const lines = spans.map((s) => s.text)
  for (let i = lo; i <= hi; i += 1) {
    const line = lines[i] ?? ""
    if (direction === ">") {
      lines[i] = line.length > 0 ? `${INDENT_SPACES}${line}` : line
    } else if (line.startsWith(INDENT_SPACES)) {
      lines[i] = line.slice(INDENT_SPACES.length)
    } else if (line.startsWith("\t")) {
      lines[i] = line.slice(1)
    } else if (line.startsWith(" ")) {
      lines[i] = line.slice(1)
    }
  }
  const nextText = lines.join("\n")
  const nextSpans = getLineSpans(nextText)
  const targetSpan = nextSpans[lo] ?? nextSpans[0]!
  return clearPending({
    ...state,
    mode: "normal",
    visualAnchor: undefined,
    text: nextText,
    cursor: clampCursor(nextText, firstNonWhitespaceOnLine(targetSpan), "normal"),
    undoStack: pushUndo(state),
    lastEdit: { keys: recordedKeys }
  })
}

function applyLinewiseOperator(
  state: VimState,
  operator: VimOperator,
  count: number,
  recordedKeys: ReadonlyArray<VimKeyInput>
): VimState {
  const spans = getLineSpans(state.text)
  const currentLine = getLineAtOffset(spans, state.cursor)
  const startLineIdx = currentLine.lineIndex
  const endLineIdx = Math.min(spans.length - 1, startLineIdx + count - 1)

  if (operator === ">" || operator === "<") {
    return applyIndentLineRange(state, operator, startLineIdx, endLineIdx, recordedKeys)
  }

  const yankedLines = spans.slice(startLineIdx, endLineIdx + 1).map((s) => s.text)
  const register: VimRegister = { text: yankedLines.join("\n"), linewise: true }

  if (operator === "y") {
    return clearPending({ ...state, register })
  }

  const undoStack = pushUndo(state)
  if (operator === "c") {
    // Replace target lines with a single empty line and enter insert mode
    const beforeLines = spans.slice(0, startLineIdx).map((s) => s.text)
    const afterLines = spans.slice(endLineIdx + 1).map((s) => s.text)
    const nextLines = [...beforeLines, "", ...afterLines]
    const nextText = nextLines.join("\n")
    const nextSpans = getLineSpans(nextText)
    const targetSpan = nextSpans[startLineIdx] ?? nextSpans[0]!
    return clearPending({
      ...state,
      mode: "insert",
      text: nextText,
      cursor: targetSpan.start,
      register,
      undoStack,
      recordingInsert: { triggerKeys: recordedKeys, insertKeys: [] }
    })
  }

  // `d` (`dd`): delete lines
  const remaining = [
    ...spans.slice(0, startLineIdx).map((s) => s.text),
    ...spans.slice(endLineIdx + 1).map((s) => s.text)
  ]
  const nextText = remaining.join("\n")
  const nextSpans = getLineSpans(nextText)
  const nextLineIdx = Math.min(startLineIdx, Math.max(0, nextSpans.length - 1))
  const nextCursor = nextSpans[nextLineIdx]
    ? clampCursor(nextText, firstNonWhitespaceOnLine(nextSpans[nextLineIdx]!), "normal")
    : 0
  return clearPending({
    ...state,
    mode: "normal",
    text: nextText,
    cursor: nextCursor,
    register,
    undoStack,
    lastEdit: { keys: recordedKeys }
  })
}

function expandRangeAroundComposerPills(
  text: string,
  start: number,
  end: number
): { readonly start: number; readonly end: number } {
  if (text.length === 0 || !text.includes("[")) {
    return { start, end }
  }
  let lo = start
  let hi = end
  COMPOSER_PILL_SPAN_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = COMPOSER_PILL_SPAN_RE.exec(text)) !== null) {
    const pillStart = match.index
    const pillEnd = pillStart + match[0].length
    const overlaps =
      hi > lo ? lo < pillEnd && hi > pillStart : lo > pillStart && lo < pillEnd
    if (overlaps) {
      if (pillStart < lo) lo = pillStart
      if (pillEnd > hi) hi = pillEnd
    }
  }
  return { start: lo, end: hi }
}

function isPendingCharArgPrefix(prefix: VimPendingPrefix | undefined): boolean {
  return prefix === "r" || prefix === "f" || prefix === "F" || prefix === "t" || prefix === "T"
}

function applyRangeOperator(
  state: VimState,
  operator: VimOperator,
  start: number,
  end: number,
  recordedKeys: ReadonlyArray<VimKeyInput>
): VimState {
  if (operator === ">" || operator === "<") {
    const spans = getLineSpans(state.text)
    const safeLo = Math.max(0, Math.min(state.text.length, Math.min(start, end)))
    const safeHi = Math.max(safeLo, Math.min(state.text.length, Math.max(start, end)))
    const startLine = getLineAtOffset(spans, safeLo).lineIndex
    const endLine = getLineAtOffset(spans, Math.max(safeLo, safeHi - 1)).lineIndex
    return applyIndentLineRange(state, operator, startLine, endLine, recordedKeys)
  }

  const clampedLo = Math.max(0, Math.min(state.text.length, Math.min(start, end)))
  const clampedHi = Math.max(clampedLo, Math.min(state.text.length, Math.max(start, end)))
  const rawStart = snapToSurrogateStart(state.text, clampedLo)
  const snappedHi = snapToSurrogateStart(state.text, clampedHi)
  const rawEnd = snappedHi < clampedHi ? charEndAt(state.text, snappedHi) : clampedHi
  const { start: safeStart, end: safeEnd } = expandRangeAroundComposerPills(
    state.text,
    rawStart,
    rawEnd
  )
  const snippet = state.text.slice(safeStart, safeEnd)
  const register: VimRegister = { text: snippet, linewise: false }

  if (operator === "y") {
    return clearPending({
      ...state,
      mode: "normal",
      visualAnchor: undefined,
      cursor: clampCursor(state.text, safeStart, "normal"),
      register
    })
  }

  const undoStack = pushUndo(state)
  const nextText = `${state.text.slice(0, safeStart)}${state.text.slice(safeEnd)}`
  if (operator === "c") {
    return clearPending({
      ...state,
      mode: "insert",
      visualAnchor: undefined,
      text: nextText,
      cursor: clampCursor(nextText, safeStart, "insert"),
      register,
      undoStack,
      recordingInsert: { triggerKeys: recordedKeys, insertKeys: [] }
    })
  }

  // `d`
  return clearPending({
    ...state,
    mode: "normal",
    visualAnchor: undefined,
    text: nextText,
    cursor: clampCursor(nextText, safeStart, "normal"),
    register,
    undoStack,
    lastEdit: { keys: recordedKeys }
  })
}

function toggleCharCase(ch: string): string {
  const upper = ch.toUpperCase()
  const lower = ch.toLowerCase()
  if (ch === lower && ch !== upper) return upper
  if (ch === upper && ch !== lower) return lower
  return ch
}

function applyToggleCaseRange(
  state: VimState,
  start: number,
  end: number,
  nextCursor: number,
  recordedKeys: ReadonlyArray<VimKeyInput>
): VimState {
  const safeStart = snapToSurrogateStart(
    state.text,
    Math.max(0, Math.min(state.text.length, Math.min(start, end)))
  )
  const safeEnd = snapToSurrogateStart(
    state.text,
    Math.max(safeStart, Math.min(state.text.length, Math.max(start, end)))
  )
  if (safeEnd <= safeStart) return clearPending(state)

  // Preserve atomic composer pills verbatim while toggling case outside pills
  let cursorPos = safeStart
  let rebuilt = ""
  COMPOSER_PILL_SPAN_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = COMPOSER_PILL_SPAN_RE.exec(state.text)) !== null) {
    const pStart = match.index
    const pEnd = pStart + match[0].length
    if (pEnd <= cursorPos) continue
    if (pStart >= safeEnd) break
    if (pStart > cursorPos) {
      rebuilt += Array.from(state.text.slice(cursorPos, pStart), toggleCharCase).join("")
    }
    const overlapStart = Math.max(cursorPos, pStart)
    const overlapEnd = Math.min(safeEnd, pEnd)
    rebuilt += state.text.slice(overlapStart, overlapEnd)
    cursorPos = overlapEnd
  }
  if (cursorPos < safeEnd) {
    rebuilt += Array.from(state.text.slice(cursorPos, safeEnd), toggleCharCase).join("")
  }

  const nextText = `${state.text.slice(0, safeStart)}${rebuilt}${state.text.slice(safeEnd)}`
  return clearPending({
    ...state,
    mode: "normal",
    visualAnchor: undefined,
    text: nextText,
    cursor: clampCursor(nextText, nextCursor, "normal"),
    undoStack: pushUndo(state),
    lastEdit: { keys: recordedKeys }
  })
}

function applyJoinLines(
  state: VimState,
  count: number,
  recordedKeys: ReadonlyArray<VimKeyInput>
): VimState {
  const spans = getLineSpans(state.text)
  const cur = getLineAtOffset(spans, state.cursor)
  // Vim semantics: `J` and `2J` join 2 lines (1 join); `3J` joins 3 lines (2 joins)
  const joins = Math.max(1, count <= 1 ? 1 : count - 1)
  const endLineIdx = Math.min(spans.length - 1, cur.lineIndex + joins)
  if (endLineIdx <= cur.lineIndex) {
    return clearPending(state)
  }

  let merged = spans[cur.lineIndex]!.text
  let lastJoinOffset = cur.start + merged.length
  for (let i = cur.lineIndex + 1; i <= endLineIdx; i += 1) {
    const nextTrimmed = spans[i]!.text.replace(/^[ \t]+/, "")
    if (merged.length === 0) {
      lastJoinOffset = cur.start
      merged = nextTrimmed
    } else if (nextTrimmed.length === 0) {
      lastJoinOffset = cur.start + merged.length
    } else if (/[ \t]$/.test(merged)) {
      lastJoinOffset = cur.start + merged.length
      merged = `${merged}${nextTrimmed}`
    } else {
      lastJoinOffset = cur.start + merged.length
      merged = `${merged} ${nextTrimmed}`
    }
  }

  const lines = [
    ...spans.slice(0, cur.lineIndex).map((s) => s.text),
    merged,
    ...spans.slice(endLineIdx + 1).map((s) => s.text)
  ]
  const nextText = lines.join("\n")
  return clearPending({
    ...state,
    text: nextText,
    cursor: clampCursor(nextText, lastJoinOffset, "normal"),
    undoStack: pushUndo(state),
    lastEdit: { keys: recordedKeys }
  })
}

function computeMotionTarget(
  text: string,
  cursor: number,
  motion: string,
  count: number,
  explicitCount: boolean,
  wrapWidth?: number | undefined
): { readonly target: number; readonly inclusive: boolean; readonly linewise: boolean } | undefined {
  const spans = getLineSpans(text)
  const current = getLineAtOffset(spans, cursor)
  const col = cursor - current.start

  if (motion === "h") {
    let pos = cursor
    for (let step = 0; step < count && pos > current.start; step += 1) {
      pos = Math.max(current.start, stepCharBackward(text, pos))
      const insidePill = findPillContainingStrictly(text, pos)
      if (insidePill) {
        pos = Math.max(current.start, insidePill.start)
      }
    }
    return { target: pos, inclusive: false, linewise: false }
  }
  if (motion === "l") {
    const maxColOffset = current.end > current.start ? stepCharBackward(text, current.end) : current.start
    let pos = cursor
    for (let step = 0; step < count && pos < maxColOffset; step += 1) {
      const pillAtStart = findPillAtStart(text, pos)
      const rawNext = pillAtStart ? pillAtStart.end : charEndAt(text, pos)
      if (rawNext >= current.end) {
        if (!pillAtStart) {
          pos = maxColOffset
        }
        break
      }
      const insidePill = findPillContainingStrictly(text, rawNext)
      if (insidePill) {
        if (insidePill.end < current.end) {
          pos = insidePill.end
        } else {
          pos = insidePill.start
          break
        }
      } else {
        pos = Math.min(maxColOffset, rawNext)
      }
    }
    return { target: pos, inclusive: false, linewise: false }
  }
  if (motion === "j") {
    const targetLine = spans[Math.min(spans.length - 1, current.lineIndex + count)]!
    const maxColOffset =
      targetLine.end > targetLine.start ? stepCharBackward(text, targetLine.end) : targetLine.start
    const rawTarget = Math.min(maxColOffset, targetLine.start + col)
    return {
      target: snapCursorOutOfPills(text, rawTarget, "normal", "left"),
      inclusive: true,
      linewise: true
    }
  }
  if (motion === "k") {
    const targetLine = spans[Math.max(0, current.lineIndex - count)]!
    const maxColOffset =
      targetLine.end > targetLine.start ? stepCharBackward(text, targetLine.end) : targetLine.start
    const rawTarget = Math.min(maxColOffset, targetLine.start + col)
    return {
      target: snapCursorOutOfPills(text, rawTarget, "normal", "left"),
      inclusive: true,
      linewise: true
    }
  }
  if (motion === "gj") {
    return {
      target: moveVisualLine(text, cursor, 1, count, wrapWidth),
      inclusive: true,
      linewise: false
    }
  }
  if (motion === "gk") {
    return {
      target: moveVisualLine(text, cursor, -1, count, wrapWidth),
      inclusive: true,
      linewise: false
    }
  }
  if (motion === "w") {
    return { target: moveWordForward(text, cursor, count, false), inclusive: false, linewise: false }
  }
  if (motion === "W") {
    return { target: moveWordForward(text, cursor, count, true), inclusive: false, linewise: false }
  }
  if (motion === "b") {
    return { target: moveWordBackward(text, cursor, count, false), inclusive: false, linewise: false }
  }
  if (motion === "B") {
    return { target: moveWordBackward(text, cursor, count, true), inclusive: false, linewise: false }
  }
  if (motion === "e") {
    return { target: moveWordEnd(text, cursor, count, false), inclusive: true, linewise: false }
  }
  if (motion === "E") {
    return { target: moveWordEnd(text, cursor, count, true), inclusive: true, linewise: false }
  }
  if (motion === "0") {
    return { target: current.start, inclusive: false, linewise: false }
  }
  if (motion === "^") {
    return { target: firstNonWhitespaceOnLine(current), inclusive: false, linewise: false }
  }
  if (motion === "$") {
    const endPos =
      current.end > current.start
        ? snapCursorOutOfPills(text, stepCharBackward(text, current.end), "normal", "left")
        : current.start
    return { target: endPos, inclusive: true, linewise: false }
  }
  if (motion === "gg") {
    const lineIdx = explicitCount
      ? Math.max(0, Math.min(spans.length - 1, count - 1))
      : 0
    const span = spans[lineIdx]!
    return { target: firstNonWhitespaceOnLine(span), inclusive: true, linewise: true }
  }
  if (motion === "G") {
    const lineIdx = explicitCount
      ? Math.max(0, Math.min(spans.length - 1, count - 1))
      : spans.length - 1
    const span = spans[lineIdx]!
    return { target: firstNonWhitespaceOnLine(span), inclusive: true, linewise: true }
  }
  return undefined
}

function replayRecordedEdit(
  state: VimState,
  edit: VimRecordedEdit,
  options?: VimReduceOptions
): VimState {
  let next: VimState = {
    ...clearPending(state),
    lastEdit: edit,
    recordingInsert: undefined
  }
  for (const key of edit.keys) {
    next = reduceVimKeyInternal(next, key, true, options).state
  }
  if (edit.insertKeys && next.mode === "insert") {
    for (const key of edit.insertKeys) {
      next = reduceVimKeyInternal(next, key, true, options).state
    }
    next = reduceVimKeyInternal(next, { name: "escape" }, true, options).state
  }
  return {
    ...next,
    lastEdit: edit,
    recordingInsert: undefined
  }
}

function reduceInsertMode(
  state: VimState,
  key: VimKeyInput,
  isReplay: boolean
): VimReduceResult {
  if (isVimInsertExitKey(key)) {
    const spans = getLineSpans(state.text)
    const cur = getLineAtOffset(spans, state.cursor)
    const stepBack = state.cursor > cur.start ? stepCharBackward(state.text, state.cursor) : state.cursor
    const finalizedEdit: VimRecordedEdit | undefined =
      !isReplay && state.recordingInsert
        ? {
            keys: state.recordingInsert.triggerKeys,
            insertKeys: state.recordingInsert.insertKeys
          }
        : state.lastEdit
    return {
      state: clearPending({
        ...state,
        mode: "normal",
        cursor: clampCursor(state.text, stepBack, "normal", "left"),
        lastEdit: finalizedEdit,
        recordingInsert: undefined
      }),
      consumed: true,
      action: "none"
    }
  }

  const recordInsertKey = (s: VimState): VimState =>
    !isReplay && s.recordingInsert
      ? {
          ...s,
          recordingInsert: {
            ...s.recordingInsert,
            insertKeys: [...s.recordingInsert.insertKeys, key]
          }
        }
      : s

  if (key.name === "backspace") {
    if (state.cursor <= 0) {
      return { state: recordInsertKey(state), consumed: true, action: "none" }
    }
    const prevScalar = stepCharBackward(state.text, state.cursor)
    const { start: delStart, end: delEnd } = expandRangeAroundComposerPills(
      state.text,
      prevScalar,
      state.cursor
    )
    const nextText = `${state.text.slice(0, delStart)}${state.text.slice(delEnd)}`
    return {
      state: recordInsertKey({
        ...state,
        text: nextText,
        cursor: clampCursor(nextText, delStart, "insert", "left")
      }),
      consumed: true,
      action: "none"
    }
  }

  if (key.name === "delete") {
    if (state.cursor >= state.text.length) {
      return { state: recordInsertKey(state), consumed: true, action: "none" }
    }
    const nextScalar = charEndAt(state.text, state.cursor)
    const { start: delStart, end: delEnd } = expandRangeAroundComposerPills(
      state.text,
      state.cursor,
      nextScalar
    )
    const nextText = `${state.text.slice(0, delStart)}${state.text.slice(delEnd)}`
    return {
      state: recordInsertKey({
        ...state,
        text: nextText,
        cursor: clampCursor(nextText, delStart, "insert", "left")
      }),
      consumed: true,
      action: "none"
    }
  }

  if (key.name === "return" || key.name === "kpenter") {
    if (key.shift || key.meta || key.ctrl) {
      const nextText = `${state.text.slice(0, state.cursor)}\n${state.text.slice(state.cursor)}`
      return {
        state: recordInsertKey({
          ...state,
          text: nextText,
          cursor: state.cursor + 1
        }),
        consumed: true,
        action: "none"
      }
    }
    return { state, consumed: false, action: "submit" }
  }

  const ch = extractKeyChar(key)
  if (ch !== undefined) {
    const nextText = `${state.text.slice(0, state.cursor)}${ch}${state.text.slice(state.cursor)}`
    return {
      state: recordInsertKey({
        ...state,
        text: nextText,
        cursor: state.cursor + ch.length
      }),
      consumed: true,
      action: "none"
    }
  }

  return { state, consumed: false, action: "none" }
}

function applyFindResult(
  state: VimState,
  kind: VimFindKind,
  targetChar: string,
  count: number,
  recordedKeys: ReadonlyArray<VimKeyInput>,
  updateLastFind: boolean
): VimReduceResult {
  const nextFind: VimFindMotion = { kind, char: targetChar }
  const target = findCharOnLine(state.text, state.cursor, kind, targetChar, count)
  const stateWithFind: VimState = updateLastFind ? { ...state, lastFind: nextFind } : state
  if (target === undefined) {
    return { state: clearPending(stateWithFind), consumed: true, action: "none" }
  }
  if (stateWithFind.pendingOperator) {
    const op = stateWithFind.pendingOperator
    const forward = kind === "f" || kind === "t"
    const start = forward ? stateWithFind.cursor : target
    const end = forward
      ? Math.min(stateWithFind.text.length, charEndAt(stateWithFind.text, target))
      : stateWithFind.cursor
    return {
      state: applyRangeOperator(stateWithFind, op, start, end, recordedKeys),
      consumed: true,
      action: "none"
    }
  }
  return {
    state: clearPending({
      ...stateWithFind,
      cursor: clampCursor(
        stateWithFind.text,
        target,
        stateWithFind.mode,
        kind === "f" || kind === "t" ? "right" : "left"
      )
    }),
    consumed: true,
    action: "none"
  }
}

function reduceVimKeyInternal(
  state: VimState,
  key: VimKeyInput,
  isReplay: boolean,
  options?: VimReduceOptions
): VimReduceResult {
  if (state.mode === "insert") {
    return reduceInsertMode(state, key, isReplay)
  }

  const wrapWidth = options?.wrapWidth ?? state.wrapWidth

  // Normal & Visual modes
  if (key.ctrl || key.meta) {
    if (isVimInsertExitKey(key)) {
      return {
        state: clearPending({
          ...state,
          mode: "normal",
          visualAnchor: undefined
        }),
        consumed: true,
        action: "none"
      }
    }
    return { state, consumed: false, action: "none" }
  }

  if (key.name === "escape") {
    return {
      state: clearPending({
        ...state,
        mode: "normal",
        visualAnchor: undefined
      }),
      consumed: true,
      action: "none"
    }
  }

  if (key.name === "return" || key.name === "kpenter") {
    if (state.mode === "normal" && !state.pendingOperator && !state.pendingPrefix) {
      return { state: clearPending(state), consumed: true, action: "submit" }
    }
    return { state: clearPending(state), consumed: true, action: "none" }
  }

  // Cancel pending character-argument operators (`r<ch>`, `f/F/t/T<ch>`) cleanly on
  // Backspace, Delete, or navigation keys BEFORE `specialAlias` maps Backspace -> `'h'`.
  if (isPendingCharArgPrefix(state.pendingPrefix)) {
    if (
      key.name === "backspace" ||
      key.name === "delete" ||
      key.name === "left" ||
      key.name === "right" ||
      key.name === "up" ||
      key.name === "down" ||
      key.sequence === "\x7f" ||
      key.sequence === "\b"
    ) {
      return { state: clearPending(state), consumed: true, action: "none" }
    }
  }

  // Arrow keys & Backspace/Delete aliases in normal/visual mode
  const specialAlias =
    key.name === "left" || key.name === "backspace"
      ? "h"
      : key.name === "right"
        ? "l"
        : key.name === "up"
          ? "k"
          : key.name === "down"
            ? "j"
            : key.name === "delete"
              ? "x"
              : undefined

  const ch = specialAlias ?? extractKeyChar(key)
  if (ch === undefined) {
    return { state, consumed: false, action: "none" }
  }

  const nextPendingKeys = [...state.pendingKeys, key]

  // 0a. Pending `r<ch>` single-char replace (consumes literally any printable char including digits!)
  if (state.pendingPrefix === "r") {
    const { count } = getEffectiveCount(state)
    const spans = getLineSpans(state.text)
    const cur = getLineAtOffset(spans, state.cursor)
    const { end: rawEnd, advanced } = advanceScalarsInRange(
      state.text,
      state.cursor,
      cur.end,
      count
    )
    if (state.text.length === 0 || advanced < count) {
      return { state: clearPending(state), consumed: true, action: "none" }
    }
    const { start: repStart, end: repEnd } = expandRangeAroundComposerPills(
      state.text,
      state.cursor,
      rawEnd
    )
    const replacement = ch.repeat(count)
    const nextText = `${state.text.slice(0, repStart)}${replacement}${state.text.slice(repEnd)}`
    const lastRepScalar = stepCharBackward(nextText, repStart + replacement.length)
    const nextCursor = clampCursor(nextText, lastRepScalar, "normal")
    return {
      state: clearPending({
        ...state,
        text: nextText,
        cursor: nextCursor,
        undoStack: pushUndo(state),
        lastEdit: { keys: nextPendingKeys }
      }),
      consumed: true,
      action: "none"
    }
  }

  // 0b. Pending `f`/`F`/`t`/`T` character-find prefix (consumes any printable char including digits!)
  if (
    state.pendingPrefix === "f" ||
    state.pendingPrefix === "F" ||
    state.pendingPrefix === "t" ||
    state.pendingPrefix === "T"
  ) {
    const { count } = getEffectiveCount(state)
    return applyFindResult(state, state.pendingPrefix, ch, count, nextPendingKeys, true)
  }

  // 1. Numeric count accumulation (`1`-`9`, or `0` when count already started).
  // Works both BEFORE an operator (`2dw`) and AFTER an operator (`d2w`, `2d3w`).
  if (
    state.pendingPrefix === undefined &&
    ((ch >= "1" && ch <= "9") || (ch === "0" && state.countBuffer.length > 0))
  ) {
    return {
      state: {
        ...state,
        countBuffer: `${state.countBuffer}${ch}`,
        pendingKeys: nextPendingKeys
      },
      consumed: true,
      action: "none"
    }
  }

  const { count, explicit: explicitCount } = getEffectiveCount(state)

  // 2. Pending `i` / `a` text-object prefix (in BOTH operator-pending AND visual mode!)
  if (state.pendingPrefix === "i" || state.pendingPrefix === "a") {
    const around = state.pendingPrefix === "a"
    const objRange = resolveTextObject(state.text, state.cursor, ch, around, count)
    if (!objRange) {
      return { state: clearPending(state), consumed: true, action: "none" }
    }
    if (state.mode === "visual") {
      if (objRange.end <= objRange.start) {
        return { state: clearPending(state), consumed: true, action: "none" }
      }
      return {
        state: clearPending({
          ...state,
          visualAnchor: objRange.start,
          cursor: clampCursor(state.text, objRange.end - 1, "visual")
        }),
        consumed: true,
        action: "none"
      }
    }
    if (state.pendingOperator) {
      if (objRange.linewise) {
        const spans = getLineSpans(state.text)
        const startLine = getLineAtOffset(spans, objRange.start).lineIndex
        const endLine = getLineAtOffset(spans, objRange.end).lineIndex
        const adjusted = { ...state, cursor: spans[startLine]!.start }
        return {
          state: applyLinewiseOperator(
            adjusted,
            state.pendingOperator,
            endLine - startLine + 1,
            nextPendingKeys
          ),
          consumed: true,
          action: "none"
        }
      }
      return {
        state: applyRangeOperator(
          state,
          state.pendingOperator,
          objRange.start,
          objRange.end,
          nextPendingKeys
        ),
        consumed: true,
        action: "none"
      }
    }
    return { state: clearPending(state), consumed: true, action: "none" }
  }

  // 3. Pending `g` prefix (`gg`, `gj`, `gk`)
  if (state.pendingPrefix === "g") {
    if (ch === "g" || ch === "j" || ch === "k") {
      const motionName = `g${ch}`
      const motion = computeMotionTarget(
        state.text,
        state.cursor,
        motionName,
        count,
        explicitCount,
        wrapWidth
      )
      if (!motion) return { state: clearPending(state), consumed: true, action: "none" }
      if (state.pendingOperator) {
        if (motion.linewise) {
          const spans = getLineSpans(state.text)
          const curLine = getLineAtOffset(spans, state.cursor).lineIndex
          const targetLine = getLineAtOffset(spans, motion.target).lineIndex
          const lo = Math.min(curLine, targetLine)
          const hi = Math.max(curLine, targetLine)
          const adjusted = { ...state, cursor: spans[lo]!.start }
          return {
            state: applyLinewiseOperator(
              adjusted,
              state.pendingOperator,
              hi - lo + 1,
              nextPendingKeys
            ),
            consumed: true,
            action: "none"
          }
        }
        const lo = Math.min(state.cursor, motion.target)
        const hi = Math.max(state.cursor, motion.target)
        const pillAtHi = findPillAtStart(state.text, hi)
        const end = motion.inclusive
          ? Math.min(state.text.length, pillAtHi ? pillAtHi.end : charEndAt(state.text, hi))
          : hi
        return {
          state: applyRangeOperator(state, state.pendingOperator, lo, end, nextPendingKeys),
          consumed: true,
          action: "none"
        }
      }
      return {
        state: clearPending({
          ...state,
          cursor: clampCursor(state.text, motion.target, state.mode)
        }),
        consumed: true,
        action: "none"
      }
    }
    return { state: clearPending(state), consumed: true, action: "none" }
  }

  // 4. Visual mode operators, text-object prefixes, and exit
  if (state.mode === "visual") {
    if (ch === "v") {
      return {
        state: clearPending({ ...state, mode: "normal", visualAnchor: undefined }),
        consumed: true,
        action: "none"
      }
    }
    if (ch === "o" && state.visualAnchor !== undefined) {
      return {
        state: clearPending({
          ...state,
          cursor: state.visualAnchor,
          visualAnchor: state.cursor
        }),
        consumed: true,
        action: "none"
      }
    }
    if (ch === "i" || ch === "a") {
      return {
        state: { ...state, pendingPrefix: ch, pendingKeys: nextPendingKeys },
        consumed: true,
        action: "none"
      }
    }
    if (ch === "~") {
      const range = getVimVisualRange(state)
      if (!range) {
        return {
          state: clearPending({ ...state, mode: "normal", visualAnchor: undefined }),
          consumed: true,
          action: "none"
        }
      }
      return {
        state: applyToggleCaseRange(state, range.start, range.end, range.start, [
          { name: "v", sequence: "v" },
          ...nextPendingKeys
        ]),
        consumed: true,
        action: "none"
      }
    }
    if (ch === "d" || ch === "x" || ch === "c" || ch === "y" || ch === ">" || ch === "<") {
      const range = getVimVisualRange(state)
      if (!range) {
        return {
          state: clearPending({ ...state, mode: "normal", visualAnchor: undefined }),
          consumed: true,
          action: "none"
        }
      }
      const op: VimOperator = ch === "x" ? "d" : ch
      return {
        state: applyRangeOperator(state, op, range.start, range.end, [
          { name: "v", sequence: "v" },
          ...nextPendingKeys
        ]),
        consumed: true,
        action: "none"
      }
    }
  }

  // 5. Pending operator (`d`, `c`, `y`, `>`, `<`)
  if (state.pendingOperator) {
    const op = state.pendingOperator
    if (ch === op) {
      // `dd`, `cc`, `yy`, `>>`, `<<`
      return {
        state: applyLinewiseOperator(state, op, count, nextPendingKeys),
        consumed: true,
        action: "none"
      }
    }
    if (ch === "i" || ch === "a") {
      return {
        state: { ...state, pendingPrefix: ch, pendingKeys: nextPendingKeys },
        consumed: true,
        action: "none"
      }
    }
    if (ch === "g" || ch === "f" || ch === "F" || ch === "t" || ch === "T") {
      return {
        state: { ...state, pendingPrefix: ch, pendingKeys: nextPendingKeys },
        consumed: true,
        action: "none"
      }
    }
    if (ch === ";" || ch === ",") {
      if (!state.lastFind) {
        return { state: clearPending(state), consumed: true, action: "none" }
      }
      const effectiveKind = ch === ";" ? state.lastFind.kind : invertFindKind(state.lastFind.kind)
      return applyFindResult(state, effectiveKind, state.lastFind.char, count, nextPendingKeys, false)
    }
    if (ch === "w" || ch === "W") {
      const endPos = moveWordForwardForOperator(
        state.text,
        state.cursor,
        count,
        op !== "c",
        ch === "W"
      )
      return {
        state: applyRangeOperator(state, op, state.cursor, endPos, nextPendingKeys),
        consumed: true,
        action: "none"
      }
    }
    if (ch === "$") {
      const spans = getLineSpans(state.text)
      const cur = getLineAtOffset(spans, state.cursor)
      return {
        state: applyRangeOperator(state, op, state.cursor, cur.end, nextPendingKeys),
        consumed: true,
        action: "none"
      }
    }
    const motion = computeMotionTarget(
      state.text,
      state.cursor,
      ch,
      count,
      explicitCount,
      wrapWidth
    )
    if (motion) {
      if (motion.linewise) {
        const spans = getLineSpans(state.text)
        const curLine = getLineAtOffset(spans, state.cursor).lineIndex
        const targetLine = getLineAtOffset(spans, motion.target).lineIndex
        const lo = Math.min(curLine, targetLine)
        const hi = Math.max(curLine, targetLine)
        const adjusted = { ...state, cursor: spans[lo]!.start }
        return {
          state: applyLinewiseOperator(adjusted, op, hi - lo + 1, nextPendingKeys),
          consumed: true,
          action: "none"
        }
      }
      const lo = Math.min(state.cursor, motion.target)
      const hi = Math.max(state.cursor, motion.target)
      const pillAtHi = findPillAtStart(state.text, hi)
      const end = motion.inclusive
        ? Math.min(state.text.length, pillAtHi ? pillAtHi.end : charEndAt(state.text, hi))
        : hi
      return {
        state: applyRangeOperator(state, op, lo, end, nextPendingKeys),
        consumed: true,
        action: "none"
      }
    }
    return { state: clearPending(state), consumed: true, action: "none" }
  }

  // 6. Prefix initiators (`g`, `f`, `F`, `t`, `T`, `r`)
  if (ch === "g" || ch === "f" || ch === "F" || ch === "t" || ch === "T") {
    return {
      state: { ...state, pendingPrefix: ch, pendingKeys: nextPendingKeys },
      consumed: true,
      action: "none"
    }
  }
  if (ch === "r" && state.mode === "normal") {
    return {
      state: { ...state, pendingPrefix: "r", pendingKeys: nextPendingKeys },
      consumed: true,
      action: "none"
    }
  }

  // 6b. Repeat last character find (`;`, `,`)
  if (ch === ";" || ch === ",") {
    if (!state.lastFind) {
      return { state: clearPending(state), consumed: true, action: "none" }
    }
    const effectiveKind = ch === ";" ? state.lastFind.kind : invertFindKind(state.lastFind.kind)
    return applyFindResult(state, effectiveKind, state.lastFind.char, count, nextPendingKeys, false)
  }

  // 7. Motions in normal/visual mode
  const motion = computeMotionTarget(state.text, state.cursor, ch, count, explicitCount, wrapWidth)
  if (motion) {
    return {
      state: clearPending({
        ...state,
        cursor: clampCursor(state.text, motion.target, state.mode)
      }),
      consumed: true,
      action: "none"
    }
  }

  // In visual mode, ignore normal-only commands below
  if (state.mode === "visual") {
    return { state: clearPending(state), consumed: true, action: "none" }
  }

  // 8. Operator initiation (`d`, `c`, `y`, `>`, `<`) and shorthands (`D`, `C`, `Y`, `s`, `S`)
  if (ch === "d" || ch === "c" || ch === "y" || ch === ">" || ch === "<") {
    const leadingCount = parseCount(state.countBuffer)
    return {
      state: {
        ...state,
        pendingOperator: ch,
        operatorCount: leadingCount.explicit ? leadingCount.count : undefined,
        countBuffer: "",
        pendingKeys: nextPendingKeys
      },
      consumed: true,
      action: "none"
    }
  }
  if (ch === "D" || ch === "C") {
    const spans = getLineSpans(state.text)
    const cur = getLineAtOffset(spans, state.cursor)
    return {
      state: applyRangeOperator(
        state,
        ch === "D" ? "d" : "c",
        state.cursor,
        cur.end,
        nextPendingKeys
      ),
      consumed: true,
      action: "none"
    }
  }
  if (ch === "Y") {
    return {
      state: applyLinewiseOperator(state, "y", count, nextPendingKeys),
      consumed: true,
      action: "none"
    }
  }
  if (ch === "S") {
    return {
      state: applyLinewiseOperator(state, "c", count, nextPendingKeys),
      consumed: true,
      action: "none"
    }
  }
  if (ch === "s") {
    const spans = getLineSpans(state.text)
    const cur = getLineAtOffset(spans, state.cursor)
    const { end } = advanceScalarsInRange(state.text, state.cursor, cur.end, count)
    return {
      state: applyRangeOperator(state, "c", state.cursor, end, nextPendingKeys),
      consumed: true,
      action: "none"
    }
  }

  // 9. `x` (delete char(s) under cursor), `~` (toggle case), `J` (join lines)
  if (ch === "x") {
    if (state.text.length === 0) {
      return { state: clearPending(state), consumed: true, action: "none" }
    }
    const spans = getLineSpans(state.text)
    const cur = getLineAtOffset(spans, state.cursor)
    const { end } = advanceScalarsInRange(state.text, state.cursor, cur.end, count)
    if (end <= state.cursor) {
      return { state: clearPending(state), consumed: true, action: "none" }
    }
    return {
      state: applyRangeOperator(state, "d", state.cursor, end, nextPendingKeys),
      consumed: true,
      action: "none"
    }
  }

  if (ch === "~") {
    if (state.text.length === 0) {
      return { state: clearPending(state), consumed: true, action: "none" }
    }
    const spans = getLineSpans(state.text)
    const cur = getLineAtOffset(spans, state.cursor)
    const { end } = advanceScalarsInRange(state.text, state.cursor, cur.end, count)
    if (end <= state.cursor) {
      return { state: clearPending(state), consumed: true, action: "none" }
    }
    const lineLastScalar = cur.end > cur.start ? stepCharBackward(state.text, cur.end) : cur.start
    const nextCursor = Math.min(lineLastScalar, end)
    return {
      state: applyToggleCaseRange(state, state.cursor, end, nextCursor, nextPendingKeys),
      consumed: true,
      action: "none"
    }
  }

  if (ch === "J") {
    return {
      state: applyJoinLines(state, count, nextPendingKeys),
      consumed: true,
      action: "none"
    }
  }

  if (ch === "?") {
    return {
      state: clearPending(state),
      consumed: true,
      action: "help"
    }
  }

  // 10. `p` / `P` (paste register)
  if (ch === "p" || ch === "P") {
    if (state.register.text.length === 0) {
      return { state: clearPending(state), consumed: true, action: "none" }
    }
    const undoStack = pushUndo(state)
    if (state.register.linewise) {
      const spans = getLineSpans(state.text)
      const cur = getLineAtOffset(spans, state.cursor)
      const repeated = Array.from({ length: count }, () => state.register.text).join("\n")
      const insertIdx = ch === "p" ? cur.lineIndex + 1 : cur.lineIndex
      const lines = spans.map((s) => s.text)
      lines.splice(insertIdx, 0, ...repeated.split("\n"))
      const nextText = lines.join("\n")
      const nextSpans = getLineSpans(nextText)
      const targetSpan = nextSpans[insertIdx] ?? nextSpans[0]!
      return {
        state: clearPending({
          ...state,
          text: nextText,
          cursor: clampCursor(nextText, firstNonWhitespaceOnLine(targetSpan), "normal"),
          undoStack,
          lastEdit: { keys: nextPendingKeys }
        }),
        consumed: true,
        action: "none"
      }
    }
    const repeated = state.register.text.repeat(count)
    const pillAtCur = findPillAtStart(state.text, state.cursor)
    const insertAt =
      ch === "p"
        ? Math.min(
            state.text.length,
            state.text.length === 0
              ? 0
              : pillAtCur
                ? pillAtCur.end
                : charEndAt(state.text, state.cursor)
          )
        : state.cursor
    const nextText = `${state.text.slice(0, insertAt)}${repeated}${state.text.slice(insertAt)}`
    const nextCursor = clampCursor(
      nextText,
      stepCharBackward(nextText, insertAt + repeated.length),
      "normal"
    )
    return {
      state: clearPending({
        ...state,
        text: nextText,
        cursor: nextCursor,
        undoStack,
        lastEdit: { keys: nextPendingKeys }
      }),
      consumed: true,
      action: "none"
    }
  }

  // 11. `u` (undo)
  if (ch === "u") {
    if (state.undoStack.length === 0) {
      return { state: clearPending(state), consumed: true, action: "none" }
    }
    const steps = Math.min(count, state.undoStack.length)
    const targetIdx = state.undoStack.length - steps
    const snapshot = state.undoStack[targetIdx]!
    return {
      state: clearPending({
        ...state,
        text: snapshot.text,
        cursor: clampCursor(snapshot.text, snapshot.cursor, "normal"),
        undoStack: state.undoStack.slice(0, targetIdx)
      }),
      consumed: true,
      action: "none"
    }
  }

  // 12. `.` (dot-repeat of last edit)
  if (ch === ".") {
    if (!state.lastEdit || isReplay) {
      return { state: clearPending(state), consumed: true, action: "none" }
    }
    return {
      state: replayRecordedEdit(state, state.lastEdit, options),
      consumed: true,
      action: "none"
    }
  }

  // 13. Mode switches (`i`, `a`, `I`, `A`, `o`, `O`, `v`)
  if (ch === "v") {
    return {
      state: clearPending({
        ...state,
        mode: "visual",
        visualAnchor: state.cursor
      }),
      consumed: true,
      action: "none"
    }
  }

  if (ch === "i") {
    const undoStack = pushUndo(state)
    return {
      state: clearPending({
        ...state,
        mode: "insert",
        undoStack,
        recordingInsert: { triggerKeys: nextPendingKeys, insertKeys: [] }
      }),
      consumed: true,
      action: "none"
    }
  }

  if (ch === "a") {
    const spans = getLineSpans(state.text)
    const cur = getLineAtOffset(spans, state.cursor)
    const pillAtCur = findPillAtStart(state.text, state.cursor)
    const nextCursor =
      state.text.length === 0
        ? 0
        : Math.min(cur.end, pillAtCur ? pillAtCur.end : charEndAt(state.text, state.cursor))
    const undoStack = pushUndo(state)
    return {
      state: clearPending({
        ...state,
        mode: "insert",
        cursor: clampCursor(state.text, nextCursor, "insert", "right"),
        undoStack,
        recordingInsert: { triggerKeys: nextPendingKeys, insertKeys: [] }
      }),
      consumed: true,
      action: "none"
    }
  }

  if (ch === "I") {
    const spans = getLineSpans(state.text)
    const cur = getLineAtOffset(spans, state.cursor)
    const undoStack = pushUndo(state)
    return {
      state: clearPending({
        ...state,
        mode: "insert",
        cursor: firstNonWhitespaceOnLine(cur),
        undoStack,
        recordingInsert: { triggerKeys: nextPendingKeys, insertKeys: [] }
      }),
      consumed: true,
      action: "none"
    }
  }

  if (ch === "A") {
    const spans = getLineSpans(state.text)
    const cur = getLineAtOffset(spans, state.cursor)
    const undoStack = pushUndo(state)
    return {
      state: clearPending({
        ...state,
        mode: "insert",
        cursor: cur.end,
        undoStack,
        recordingInsert: { triggerKeys: nextPendingKeys, insertKeys: [] }
      }),
      consumed: true,
      action: "none"
    }
  }

  if (ch === "o") {
    const spans = getLineSpans(state.text)
    const cur = getLineAtOffset(spans, state.cursor)
    const nextText = `${state.text.slice(0, cur.end)}\n${state.text.slice(cur.end)}`
    const undoStack = pushUndo(state)
    return {
      state: clearPending({
        ...state,
        mode: "insert",
        text: nextText,
        cursor: cur.end + 1,
        undoStack,
        recordingInsert: { triggerKeys: nextPendingKeys, insertKeys: [] }
      }),
      consumed: true,
      action: "none"
    }
  }

  if (ch === "O") {
    const spans = getLineSpans(state.text)
    const cur = getLineAtOffset(spans, state.cursor)
    const nextText = `${state.text.slice(0, cur.start)}\n${state.text.slice(cur.start)}`
    const undoStack = pushUndo(state)
    return {
      state: clearPending({
        ...state,
        mode: "insert",
        text: nextText,
        cursor: cur.start,
        undoStack,
        recordingInsert: { triggerKeys: nextPendingKeys, insertKeys: [] }
      }),
      consumed: true,
      action: "none"
    }
  }

  return { state: clearPending(state), consumed: true, action: "none" }
}

export function reduceVimKey(
  state: VimState,
  key: VimKeyInput,
  options?: VimReduceOptions
): VimReduceResult {
  return reduceVimKeyInternal(state, key, false, options)
}
