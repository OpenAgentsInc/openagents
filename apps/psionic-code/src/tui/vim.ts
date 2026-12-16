/**
 * Layer 7 — Pure-functional Vim modal editor state machine for the Psionic Code composer.
 *
 * Supports `"normal" | "insert" | "visual"` modes, motions (`h/j/k/l/w/b/e/0/^/$/gg/G`)
 * with numeric counts (`3w`, `2dd`), operators (`d`, `c`, `y`, `x`, `p`, `P`, `u`, `.`
 * dot-repeat), inner-word text objects (`diw`, `ciw`, `yiw`), and mode switches
 * (`i`, `a`, `I`, `A`, `o`, `O`, `v`, `Escape`).
 */

export type VimMode = "normal" | "insert" | "visual"
export type VimOperator = "d" | "c" | "y"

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
  readonly pendingPrefix?: "g" | "i" | undefined
  readonly countBuffer: string
  readonly pendingKeys: ReadonlyArray<VimKeyInput>
  readonly register: VimRegister
  readonly undoStack: ReadonlyArray<VimSnapshot>
  readonly lastEdit?: VimRecordedEdit | undefined
  readonly recordingInsert?: VimRecordingSession | undefined
}

export interface VimReduceResult {
  readonly state: VimState
  readonly consumed: boolean
  readonly action: "none" | "submit"
}

const MAX_VIM_UNDO = 100

export function createVimState(
  options: {
    readonly text?: string | undefined
    readonly cursor?: number | undefined
    readonly mode?: VimMode | undefined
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
    register: { text: "", linewise: false },
    undoStack: []
  }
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

export function getVimVisualRange(
  state: VimState
): { readonly start: number; readonly end: number } | undefined {
  if (state.mode !== "visual" || state.visualAnchor === undefined) return undefined
  if (state.text.length === 0) return { start: 0, end: 0 }
  const a = Math.max(0, Math.min(state.text.length - 1, state.visualAnchor))
  const b = Math.max(0, Math.min(state.text.length - 1, state.cursor))
  const start = Math.min(a, b)
  const end = Math.min(state.text.length, Math.max(a, b) + 1)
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

function clampCursor(text: string, cursor: number, mode: VimMode): number {
  if (text.length === 0) return 0
  if (mode === "insert") {
    return Math.max(0, Math.min(text.length, cursor))
  }
  const bounded = Math.max(0, Math.min(text.length - 1, cursor))
  // In normal/visual mode, don't sit on '\n' if the line has characters before it
  if (text[bounded] === "\n" && bounded > 0 && text[bounded - 1] !== "\n") {
    return bounded - 1
  }
  return bounded
}

function isWordChar(ch: string | undefined): boolean {
  if (!ch) return false
  return /[A-Za-z0-9_]/.test(ch)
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

function moveWordForward(text: string, cursor: number, count: number): number {
  if (text.length === 0) return 0
  let pos = Math.max(0, Math.min(text.length - 1, cursor))
  for (let step = 0; step < count; step += 1) {
    if (pos >= text.length - 1) return text.length - 1
    const startClass = charClass(text[pos])
    if (startClass !== 0) {
      while (pos < text.length && charClass(text[pos]) === startClass) {
        pos += 1
      }
    }
    while (pos < text.length && isWhitespace(text[pos])) {
      pos += 1
    }
    if (pos >= text.length) return Math.max(0, text.length - 1)
  }
  return pos
}

function moveWordForwardForOperator(
  text: string,
  cursor: number,
  count: number,
  includeTrailingWhitespace: boolean
): number {
  if (text.length === 0) return 0
  let pos = Math.max(0, Math.min(text.length, cursor))
  for (let step = 0; step < count; step += 1) {
    if (pos >= text.length) return text.length
    const isLast = step === count - 1
    const startClass = charClass(text[pos])
    if (startClass !== 0) {
      while (pos < text.length && charClass(text[pos]) === startClass) {
        pos += 1
      }
      if (!isLast || includeTrailingWhitespace) {
        while (pos < text.length && text[pos] !== "\n" && isWhitespace(text[pos])) {
          pos += 1
        }
      }
    } else {
      while (pos < text.length && text[pos] !== "\n" && isWhitespace(text[pos])) {
        pos += 1
      }
      if (!includeTrailingWhitespace && isLast) {
        // `cw` starting on whitespace deletes only the whitespace run
        continue
      }
    }
  }
  return Math.min(text.length, pos)
}

function moveWordBackward(text: string, cursor: number, count: number): number {
  if (text.length === 0) return 0
  let pos = Math.max(0, Math.min(text.length - 1, cursor))
  for (let step = 0; step < count; step += 1) {
    if (pos <= 0) return 0
    pos -= 1
    while (pos > 0 && isWhitespace(text[pos])) {
      pos -= 1
    }
    const cls = charClass(text[pos])
    while (pos > 0 && charClass(text[pos - 1]) === cls) {
      pos -= 1
    }
  }
  return pos
}

function moveWordEnd(text: string, cursor: number, count: number): number {
  if (text.length === 0) return 0
  let pos = Math.max(0, Math.min(text.length - 1, cursor))
  for (let step = 0; step < count; step += 1) {
    if (pos >= text.length - 1) return text.length - 1
    pos += 1
    while (pos < text.length - 1 && isWhitespace(text[pos])) {
      pos += 1
    }
    const cls = charClass(text[pos])
    while (pos < text.length - 1 && charClass(text[pos + 1]) === cls) {
      pos += 1
    }
  }
  return pos
}

function findInnerWordRange(
  text: string,
  cursor: number
): { readonly start: number; readonly end: number } {
  if (text.length === 0) return { start: 0, end: 0 }
  const pos = Math.max(0, Math.min(text.length - 1, cursor))
  const cls = charClass(text[pos])
  let start = pos
  let end = pos + 1
  if (cls === 0) {
    while (start > 0 && text[start - 1] !== "\n" && isWhitespace(text[start - 1])) {
      start -= 1
    }
    while (end < text.length && text[end] !== "\n" && isWhitespace(text[end])) {
      end += 1
    }
    return { start, end }
  }
  while (start > 0 && charClass(text[start - 1]) === cls) {
    start -= 1
  }
  while (end < text.length && charClass(text[end]) === cls) {
    end += 1
  }
  return { start, end }
}

function firstNonWhitespaceOnLine(span: LineSpan): number {
  const match = /\S/.exec(span.text)
  if (!match) return span.start
  return span.start + match.index
}

function extractKeyChar(key: VimKeyInput): string | undefined {
  if (key.ctrl || key.meta) return undefined
  if (key.name === "space") return " "
  if (typeof key.sequence === "string" && key.sequence.length === 1) {
    const code = key.sequence.charCodeAt(0)
    if (code >= 0x20 && code !== 0x7f) {
      return key.sequence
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

function applyRangeOperator(
  state: VimState,
  operator: VimOperator,
  start: number,
  end: number,
  recordedKeys: ReadonlyArray<VimKeyInput>
): VimState {
  const safeStart = Math.max(0, Math.min(state.text.length, Math.min(start, end)))
  const safeEnd = Math.max(safeStart, Math.min(state.text.length, Math.max(start, end)))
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

function computeMotionTarget(
  text: string,
  cursor: number,
  motion: string,
  count: number,
  explicitCount: boolean
): { readonly target: number; readonly inclusive: boolean; readonly linewise: boolean } | undefined {
  const spans = getLineSpans(text)
  const current = getLineAtOffset(spans, cursor)
  const col = cursor - current.start

  if (motion === "h") {
    return { target: Math.max(current.start, cursor - count), inclusive: false, linewise: false }
  }
  if (motion === "l") {
    const maxColOffset = current.end > current.start ? current.end - 1 : current.start
    return { target: Math.min(maxColOffset, cursor + count), inclusive: false, linewise: false }
  }
  if (motion === "j") {
    const targetLine = spans[Math.min(spans.length - 1, current.lineIndex + count)]!
    const maxCol = Math.max(0, targetLine.text.length - 1)
    return {
      target: targetLine.start + Math.min(col, maxCol),
      inclusive: true,
      linewise: true
    }
  }
  if (motion === "k") {
    const targetLine = spans[Math.max(0, current.lineIndex - count)]!
    const maxCol = Math.max(0, targetLine.text.length - 1)
    return {
      target: targetLine.start + Math.min(col, maxCol),
      inclusive: true,
      linewise: true
    }
  }
  if (motion === "w") {
    return { target: moveWordForward(text, cursor, count), inclusive: false, linewise: false }
  }
  if (motion === "b") {
    return { target: moveWordBackward(text, cursor, count), inclusive: false, linewise: false }
  }
  if (motion === "e") {
    return { target: moveWordEnd(text, cursor, count), inclusive: true, linewise: false }
  }
  if (motion === "0") {
    return { target: current.start, inclusive: false, linewise: false }
  }
  if (motion === "^") {
    return { target: firstNonWhitespaceOnLine(current), inclusive: false, linewise: false }
  }
  if (motion === "$") {
    const endPos = current.end > current.start ? current.end - 1 : current.start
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

function replayRecordedEdit(state: VimState, edit: VimRecordedEdit): VimState {
  let next: VimState = {
    ...clearPending(state),
    lastEdit: edit,
    recordingInsert: undefined
  }
  for (const key of edit.keys) {
    next = reduceVimKeyInternal(next, key, true).state
  }
  if (edit.insertKeys && next.mode === "insert") {
    for (const key of edit.insertKeys) {
      next = reduceVimKeyInternal(next, key, true).state
    }
    next = reduceVimKeyInternal(next, { name: "escape" }, true).state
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
  if (key.name === "escape" || (key.ctrl && key.name === "[")) {
    const spans = getLineSpans(state.text)
    const cur = getLineAtOffset(spans, state.cursor)
    const stepBack = state.cursor > cur.start ? state.cursor - 1 : state.cursor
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
        cursor: clampCursor(state.text, stepBack, "normal"),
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
    const nextText = `${state.text.slice(0, state.cursor - 1)}${state.text.slice(state.cursor)}`
    return {
      state: recordInsertKey({
        ...state,
        text: nextText,
        cursor: state.cursor - 1
      }),
      consumed: true,
      action: "none"
    }
  }

  if (key.name === "delete") {
    if (state.cursor >= state.text.length) {
      return { state: recordInsertKey(state), consumed: true, action: "none" }
    }
    const nextText = `${state.text.slice(0, state.cursor)}${state.text.slice(state.cursor + 1)}`
    return {
      state: recordInsertKey({
        ...state,
        text: nextText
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

function reduceVimKeyInternal(
  state: VimState,
  key: VimKeyInput,
  isReplay: boolean
): VimReduceResult {
  if (state.mode === "insert") {
    return reduceInsertMode(state, key, isReplay)
  }

  // Normal & Visual modes
  if (key.ctrl || key.meta) {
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

  // Arrow keys map to h/j/k/l in normal/visual mode
  const arrowAlias =
    key.name === "left"
      ? "h"
      : key.name === "right"
        ? "l"
        : key.name === "up"
          ? "k"
          : key.name === "down"
            ? "j"
            : undefined

  const ch = arrowAlias ?? extractKeyChar(key)
  if (ch === undefined) {
    return { state, consumed: false, action: "none" }
  }

  const nextPendingKeys = [...state.pendingKeys, key]

  // 1. Numeric count accumulation (`1`-`9`, or `0` when count already started)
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

  const { count, explicit: explicitCount } = parseCount(state.countBuffer)

  // 2. Visual mode operators & exit
  if (state.mode === "visual") {
    if (ch === "v") {
      return {
        state: clearPending({ ...state, mode: "normal", visualAnchor: undefined }),
        consumed: true,
        action: "none"
      }
    }
    if (ch === "d" || ch === "x" || ch === "c" || ch === "y") {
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

  // 3. Pending `i` text-object prefix (e.g. `diw`, `ciw`, `yiw`)
  if (state.pendingPrefix === "i" && state.pendingOperator) {
    if (ch === "w") {
      const { start, end } = findInnerWordRange(state.text, state.cursor)
      return {
        state: applyRangeOperator(state, state.pendingOperator, start, end, nextPendingKeys),
        consumed: true,
        action: "none"
      }
    }
    return { state: clearPending(state), consumed: true, action: "none" }
  }

  // 4. Pending `g` prefix (`gg`)
  if (state.pendingPrefix === "g") {
    if (ch === "g") {
      const motion = computeMotionTarget(state.text, state.cursor, "gg", count, explicitCount)
      if (!motion) return { state: clearPending(state), consumed: true, action: "none" }
      if (state.pendingOperator) {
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

  // 5. Pending operator (`d`, `c`, `y`)
  if (state.pendingOperator) {
    const op = state.pendingOperator
    if (ch === op) {
      // `dd`, `cc`, `yy`
      return {
        state: applyLinewiseOperator(state, op, count, nextPendingKeys),
        consumed: true,
        action: "none"
      }
    }
    if (ch === "i") {
      return {
        state: { ...state, pendingPrefix: "i", pendingKeys: nextPendingKeys },
        consumed: true,
        action: "none"
      }
    }
    if (ch === "g") {
      return {
        state: { ...state, pendingPrefix: "g", pendingKeys: nextPendingKeys },
        consumed: true,
        action: "none"
      }
    }
    if (ch === "w") {
      const endPos = moveWordForwardForOperator(state.text, state.cursor, count, op !== "c")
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
    const motion = computeMotionTarget(state.text, state.cursor, ch, count, explicitCount)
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
      const end = motion.inclusive ? Math.min(state.text.length, hi + 1) : hi
      return {
        state: applyRangeOperator(state, op, lo, end, nextPendingKeys),
        consumed: true,
        action: "none"
      }
    }
    return { state: clearPending(state), consumed: true, action: "none" }
  }

  // 6. Prefix `g`
  if (ch === "g") {
    return {
      state: { ...state, pendingPrefix: "g", pendingKeys: nextPendingKeys },
      consumed: true,
      action: "none"
    }
  }

  // 7. Motions in normal/visual mode
  const motion = computeMotionTarget(state.text, state.cursor, ch, count, explicitCount)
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

  // 8. Operator initiation (`d`, `c`, `y`) and shorthand (`D`, `C`)
  if (ch === "d" || ch === "c" || ch === "y") {
    return {
      state: { ...state, pendingOperator: ch, pendingKeys: nextPendingKeys },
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

  // 9. `x` (delete char(s) under cursor)
  if (ch === "x") {
    if (state.text.length === 0) {
      return { state: clearPending(state), consumed: true, action: "none" }
    }
    const spans = getLineSpans(state.text)
    const cur = getLineAtOffset(spans, state.cursor)
    const end = Math.min(cur.end, state.cursor + count)
    if (end <= state.cursor) {
      return { state: clearPending(state), consumed: true, action: "none" }
    }
    return {
      state: applyRangeOperator(state, "d", state.cursor, end, nextPendingKeys),
      consumed: true,
      action: "none"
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
    const insertAt =
      ch === "p"
        ? Math.min(state.text.length, state.text.length === 0 ? 0 : state.cursor + 1)
        : state.cursor
    const nextText = `${state.text.slice(0, insertAt)}${repeated}${state.text.slice(insertAt)}`
    const nextCursor = clampCursor(nextText, insertAt + repeated.length - 1, "normal")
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
      state: replayRecordedEdit(state, state.lastEdit),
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
    const nextCursor = state.text.length === 0 ? 0 : Math.min(cur.end, state.cursor + 1)
    const undoStack = pushUndo(state)
    return {
      state: clearPending({
        ...state,
        mode: "insert",
        cursor: nextCursor,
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

export function reduceVimKey(state: VimState, key: VimKeyInput): VimReduceResult {
  return reduceVimKeyInternal(state, key, false)
}
