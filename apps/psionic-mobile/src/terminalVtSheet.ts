/**
 * Full-detent (92%) interactive ANSI VT Terminal sheet with multi-PTY tabs,
 * 256/truecolor SGR + cursor screen buffer, 512 KiB ring replay, A-/A+ font
 * scaling (10-16px), cols x rows resize sync, visualViewport-sticky modifier/arrow
 * key bar, and explicit offline stdin drop guard (never queued in PromptOutboxQueue).
 */
import type { Html } from "effect/ui/html"
import { ArcadeButton, Drawer, InlinePair, RingGlyph } from "@openagentsinc/ui"

export const PTY_RING_MAX_CHARS = 524_288
export const PTY_MIN_FONT_PX = 10
export const PTY_MAX_FONT_PX = 16
export const PTY_DEFAULT_FONT_PX = 12
export const PTY_SHEET_HEIGHT_DETENT = "92dvh"

export interface VtStyle {
  readonly fg: string | undefined
  readonly bg: string | undefined
  readonly bold: boolean
  readonly dim: boolean
  readonly italic: boolean
  readonly underline: boolean
  readonly inverse: boolean
}

export interface VtCell {
  readonly ch: string
  readonly style: VtStyle
}

export interface VtScreenBuffer {
  cols: number
  rows: number
  cursorRow: number
  cursorCol: number
  cells: Array<Array<VtCell>>
  style: VtStyle
  pendingEsc: string
  inOsc?: boolean
  oscEscSeen?: boolean
}

export interface VtTabViewModel {
  readonly ptyId: string
  readonly label: string
  readonly cols: number
  readonly rows: number
  readonly running: boolean
  readonly exitCode?: number | undefined
  readonly buffer: VtScreenBuffer
}

export interface PtyRingReplayBuffer {
  buffer: string
  baseOffset: number
  nextOffset: number
}

export type PtyInputSendResult =
  | { readonly sent: true; readonly data: string }
  | { readonly sent: false; readonly reason: "offline" | "disconnected" | "no_active_tab" | "empty" }

const DEFAULT_STYLE: VtStyle = {
  fg: undefined,
  bg: undefined,
  bold: false,
  dim: false,
  italic: false,
  underline: false,
  inverse: false
}

const ANSI_16_RGB: ReadonlyArray<string> = [
  "rgb(15, 15, 18)",
  "rgb(240, 100, 88)",
  "rgb(74, 222, 128)",
  "rgb(245, 158, 11)",
  "rgb(122, 162, 196)",
  "rgb(192, 132, 252)",
  "rgb(56, 189, 248)",
  "rgb(212, 212, 216)",
  "rgb(113, 113, 122)",
  "rgb(248, 113, 113)",
  "rgb(134, 239, 172)",
  "rgb(252, 211, 77)",
  "rgb(147, 197, 253)",
  "rgb(216, 180, 254)",
  "rgb(103, 232, 249)",
  "rgb(245, 245, 247)"
]

function ansi256ToRgb(code: number): string {
  const n = Math.max(0, Math.min(255, Math.trunc(code)))
  if (n < 16) return ANSI_16_RGB[n] ?? "rgb(245, 245, 247)"
  if (n >= 232) {
    const shade = 8 + (n - 232) * 10
    return `rgb(${shade}, ${shade}, ${shade})`
  }
  const idx = n - 16
  const r = Math.floor(idx / 36)
  const g = Math.floor((idx % 36) / 6)
  const b = idx % 6
  const scale = (v: number) => (v === 0 ? 0 : 55 + v * 40)
  return `rgb(${scale(r)}, ${scale(g)}, ${scale(b)})`
}

function makeEmptyRow(cols: number): Array<VtCell> {
  return Array.from({ length: cols }, () => ({ ch: " ", style: DEFAULT_STYLE }))
}

export function createVtScreenBuffer(cols = 80, rows = 24): VtScreenBuffer {
  const safeCols = Math.max(10, Math.min(500, Math.trunc(cols)))
  const safeRows = Math.max(4, Math.min(200, Math.trunc(rows)))
  return {
    cols: safeCols,
    rows: safeRows,
    cursorRow: 0,
    cursorCol: 0,
    cells: Array.from({ length: safeRows }, () => makeEmptyRow(safeCols)),
    style: { ...DEFAULT_STYLE },
    pendingEsc: "",
    inOsc: false,
    oscEscSeen: false
  }
}

export function resizeVtScreenBuffer(
  buf: VtScreenBuffer,
  cols: number,
  rows: number
): VtScreenBuffer {
  const nextCols = Math.max(10, Math.min(500, Math.trunc(cols)))
  const nextRows = Math.max(4, Math.min(200, Math.trunc(rows)))
  const nextCells: Array<Array<VtCell>> = []
  for (let r = 0; r < nextRows; r += 1) {
    const src = buf.cells[r]
    const row = makeEmptyRow(nextCols)
    if (src) {
      const limit = Math.min(src.length, nextCols)
      for (let c = 0; c < limit; c += 1) {
        row[c] = src[c]!
      }
    }
    nextCells.push(row)
  }
  buf.cols = nextCols
  buf.rows = nextRows
  buf.cells = nextCells
  buf.cursorRow = Math.max(0, Math.min(nextRows - 1, buf.cursorRow))
  buf.cursorCol = Math.max(0, Math.min(nextCols - 1, buf.cursorCol))
  return buf
}

export function clampPtyFontPx(px: number): number {
  return Math.max(PTY_MIN_FONT_PX, Math.min(PTY_MAX_FONT_PX, Math.round(px)))
}

function applySgrParams(style: VtStyle, params: ReadonlyArray<number>): VtStyle {
  let next = { ...style }
  const list = params.length === 0 ? [0] : params
  let i = 0
  while (i < list.length) {
    const code = list[i] ?? 0
    if (code === 0) {
      next = { ...DEFAULT_STYLE }
    } else if (code === 1) {
      next.bold = true
    } else if (code === 2) {
      next.dim = true
    } else if (code === 3) {
      next.italic = true
    } else if (code === 4) {
      next.underline = true
    } else if (code === 7) {
      next.inverse = true
    } else if (code === 22) {
      next.bold = false
      next.dim = false
    } else if (code === 23) {
      next.italic = false
    } else if (code === 24) {
      next.underline = false
    } else if (code === 27) {
      next.inverse = false
    } else if (code >= 30 && code <= 37) {
      next.fg = ANSI_16_RGB[code - 30]
    } else if (code === 39) {
      next.fg = undefined
    } else if (code >= 40 && code <= 47) {
      next.bg = ANSI_16_RGB[code - 40]
    } else if (code === 49) {
      next.bg = undefined
    } else if (code >= 90 && code <= 97) {
      next.fg = ANSI_16_RGB[code - 90 + 8]
    } else if (code >= 100 && code <= 107) {
      next.bg = ANSI_16_RGB[code - 100 + 8]
    } else if (code === 38 || code === 48) {
      const mode = list[i + 1]
      const target = code === 38 ? "fg" : "bg"
      if (mode === 5 && list[i + 2] !== undefined) {
        next[target] = ansi256ToRgb(list[i + 2]!)
        i += 2
      } else if (mode === 2 && list[i + 4] !== undefined) {
        const r = Math.max(0, Math.min(255, Math.trunc(list[i + 2]!)))
        const g = Math.max(0, Math.min(255, Math.trunc(list[i + 3]!)))
        const b = Math.max(0, Math.min(255, Math.trunc(list[i + 4]!)))
        next[target] = `rgb(${r}, ${g}, ${b})`
        i += 4
      }
    }
    i += 1
  }
  return next
}

function scrollUp(buf: VtScreenBuffer): void {
  buf.cells.shift()
  buf.cells.push(makeEmptyRow(buf.cols))
  buf.cursorRow = buf.rows - 1
}

function newline(buf: VtScreenBuffer): void {
  buf.cursorRow += 1
  if (buf.cursorRow >= buf.rows) {
    scrollUp(buf)
  }
}

function applyCsiSequence(buf: VtScreenBuffer, rawParams: string, finalChar: string): void {
  const cleaned = rawParams.replace(/^\?/, "")
  const params =
    cleaned.length === 0
      ? []
      : cleaned.split(";").map((part) => {
          const n = Number.parseInt(part, 10)
          return Number.isFinite(n) ? n : 0
        })
  const p0 = params[0] && params[0] > 0 ? params[0] : 1
  const p1 = params[1] && params[1] > 0 ? params[1] : 1

  switch (finalChar) {
    case "m":
      buf.style = applySgrParams(buf.style, params)
      break
    case "A":
      buf.cursorRow = Math.max(0, buf.cursorRow - p0)
      break
    case "B":
      buf.cursorRow = Math.min(buf.rows - 1, buf.cursorRow + p0)
      break
    case "C":
      buf.cursorCol = Math.min(buf.cols - 1, buf.cursorCol + p0)
      break
    case "D":
      buf.cursorCol = Math.max(0, buf.cursorCol - p0)
      break
    case "G":
      buf.cursorCol = Math.max(0, Math.min(buf.cols - 1, p0 - 1))
      break
    case "H":
    case "f":
      buf.cursorRow = Math.max(0, Math.min(buf.rows - 1, p0 - 1))
      buf.cursorCol = Math.max(0, Math.min(buf.cols - 1, p1 - 1))
      break
    case "K": {
      const mode = params[0] ?? 0
      const row = buf.cells[buf.cursorRow]
      if (!row) break
      if (mode === 0) {
        for (let c = buf.cursorCol; c < buf.cols; c += 1) row[c] = { ch: " ", style: DEFAULT_STYLE }
      } else if (mode === 1) {
        for (let c = 0; c <= buf.cursorCol; c += 1) row[c] = { ch: " ", style: DEFAULT_STYLE }
      } else if (mode === 2) {
        buf.cells[buf.cursorRow] = makeEmptyRow(buf.cols)
      }
      break
    }
    case "J": {
      const mode = params[0] ?? 0
      if (mode === 2 || mode === 3) {
        buf.cells = Array.from({ length: buf.rows }, () => makeEmptyRow(buf.cols))
        buf.cursorRow = 0
        buf.cursorCol = 0
      } else if (mode === 0) {
        const cur = buf.cells[buf.cursorRow]
        if (cur) {
          for (let c = buf.cursorCol; c < buf.cols; c += 1) cur[c] = { ch: " ", style: DEFAULT_STYLE }
        }
        for (let r = buf.cursorRow + 1; r < buf.rows; r += 1) {
          buf.cells[r] = makeEmptyRow(buf.cols)
        }
      }
      break
    }
    default:
      break
  }
}

export function applyVtChunk(buf: VtScreenBuffer, chunk: string): VtScreenBuffer {
  const input = buf.pendingEsc + chunk
  buf.pendingEsc = ""
  let i = 0
  while (i < input.length) {
    const ch = input[i]!
    if (buf.inOsc) {
      if (buf.oscEscSeen) {
        if (ch === "\\") {
          buf.inOsc = false
          buf.oscEscSeen = false
        } else if (ch !== "\x1b") {
          buf.oscEscSeen = false
        }
      } else if (ch === "\x07") {
        buf.inOsc = false
      } else if (ch === "\x1b") {
        buf.oscEscSeen = true
      }
      i += 1
      continue
    }
    if (ch === "\x1b") {
      if (i + 1 >= input.length) {
        buf.pendingEsc = input.slice(i)
        break
      }
      const next = input[i + 1]!
      if (next === "[") {
        let j = i + 2
        while (j < input.length && !/[@-~]/.test(input[j]!)) {
          j += 1
        }
        if (j >= input.length) {
          buf.pendingEsc = input.slice(i)
          break
        }
        applyCsiSequence(buf, input.slice(i + 2, j), input[j]!)
        i = j + 1
        continue
      }
      if (next === "]") {
        buf.inOsc = true
        buf.oscEscSeen = false
        i += 2
        continue
      }
      i += 2
      continue
    }
    if (ch === "\r") {
      buf.cursorCol = 0
    } else if (ch === "\n") {
      newline(buf)
    } else if (ch === "\b") {
      buf.cursorCol = Math.max(0, buf.cursorCol - 1)
    } else if (ch === "\t") {
      buf.cursorCol = Math.min(buf.cols - 1, buf.cursorCol + (8 - (buf.cursorCol % 8)))
    } else if (ch >= " ") {
      if (buf.cursorCol >= buf.cols) {
        buf.cursorCol = 0
        newline(buf)
      }
      const row = buf.cells[buf.cursorRow]
      if (row) {
        row[buf.cursorCol] = { ch, style: buf.style }
      }
      buf.cursorCol += 1
    }
    i += 1
  }
  return buf
}

export function vtBufferToPlainText(buf: VtScreenBuffer): string {
  const lines = buf.cells.map((row) => row.map((c) => c.ch).join("").replace(/\s+$/, ""))
  while (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop()
  }
  return lines.join("\n")
}

export function createPtyRingReplayBuffer(): PtyRingReplayBuffer {
  return { buffer: "", baseOffset: 0, nextOffset: 0 }
}

export function appendPtyRingData(
  ring: PtyRingReplayBuffer,
  chunk: string,
  maxChars = PTY_RING_MAX_CHARS
): void {
  if (chunk.length === 0) return
  ring.buffer += chunk
  ring.nextOffset += chunk.length
  if (ring.buffer.length > maxChars) {
    const overflow = ring.buffer.length - maxChars
    ring.buffer = ring.buffer.slice(overflow)
    ring.baseOffset += overflow
  }
}

export function slicePtyRingReplay(ring: PtyRingReplayBuffer, afterOffset: number): string {
  const start = Math.max(ring.baseOffset, Math.min(ring.nextOffset, afterOffset))
  return ring.buffer.slice(start - ring.baseOffset)
}

export function applyPtyReconnectSnapshot(
  ring: PtyRingReplayBuffer,
  snapshot: { readonly baseOffset: number; readonly nextOffset: number; readonly output: string },
  maxChars = PTY_RING_MAX_CHARS
): void {
  if (snapshot.output.length > maxChars) {
    const overflow = snapshot.output.length - maxChars
    ring.buffer = snapshot.output.slice(overflow)
    ring.baseOffset = snapshot.baseOffset + overflow
  } else {
    ring.buffer = snapshot.output
    ring.baseOffset = snapshot.baseOffset
  }
  ring.nextOffset = snapshot.nextOffset
}

/**
 * Explicit offline guard: PTY stdin is dropped when offline or disconnected
 * and is NEVER enqueued in PromptOutboxQueue.
 */
export function sendPtyInputGuarded(
  rawData: string,
  ctx: {
    readonly online: boolean
    readonly connected: boolean
    readonly activePtyId: string | undefined
    readonly send: (ptyId: string, data: string) => void
  }
): PtyInputSendResult {
  if (!ctx.online) {
    return { sent: false, reason: "offline" }
  }
  if (!ctx.connected) {
    return { sent: false, reason: "disconnected" }
  }
  if (!ctx.activePtyId) {
    return { sent: false, reason: "no_active_tab" }
  }
  if (rawData.length === 0) {
    return { sent: false, reason: "empty" }
  }
  ctx.send(ctx.activePtyId, rawData)
  return { sent: true, data: rawData }
}

export type VtSpecialKey =
  | "esc"
  | "tab"
  | "ctrl"
  | "alt"
  | "ctrl-c"
  | "ctrl-d"
  | "up"
  | "down"
  | "left"
  | "right"
  | "paste"

export function resolveVtKeySequence(
  key: VtSpecialKey,
  modifiers: { readonly ctrlActive: boolean; readonly altActive: boolean }
): string {
  switch (key) {
    case "esc":
      return "\x1b"
    case "tab":
      return "\t"
    case "ctrl-c":
      return "\x03"
    case "ctrl-d":
      return "\x04"
    case "up":
      return modifiers.altActive ? "\x1b[1;3A" : modifiers.ctrlActive ? "\x1b[1;5A" : "\x1b[A"
    case "down":
      return modifiers.altActive ? "\x1b[1;3B" : modifiers.ctrlActive ? "\x1b[1;5B" : "\x1b[B"
    case "right":
      return modifiers.altActive ? "\x1b[1;3C" : modifiers.ctrlActive ? "\x1b[1;5C" : "\x1b[C"
    case "left":
      return modifiers.altActive ? "\x1b[1;3D" : modifiers.ctrlActive ? "\x1b[1;5D" : "\x1b[D"
    case "ctrl":
    case "alt":
    case "paste":
      return ""
  }
}

export function applyVtModifiersToChar(
  ch: string,
  modifiers: { readonly ctrlActive: boolean; readonly altActive: boolean }
): string {
  if (ch.length === 0) return ""
  let out = ch
  if (modifiers.ctrlActive && ch.length === 1) {
    const code = ch.toUpperCase().charCodeAt(0)
    if (code >= 64 && code <= 95) {
      out = String.fromCharCode(code - 64)
    }
  }
  if (modifiers.altActive) {
    out = `\x1b${out}`
  }
  return out
}

function cellInlineStyle(style: VtStyle): string {
  const parts: Array<string> = []
  const fg = style.inverse ? style.bg : style.fg
  const bg = style.inverse ? style.fg : style.bg
  if (fg) parts.push(`color:${fg}`)
  if (bg) parts.push(`background:${bg}`)
  if (style.bold) parts.push("font-weight:600")
  if (style.dim) parts.push("opacity:0.65")
  if (style.italic) parts.push("font-style:italic")
  if (style.underline) parts.push("text-decoration:underline")
  return parts.join(";")
}

function renderVtRowSpans<Msg>(h: Html.H<Msg>, row: ReadonlyArray<VtCell>, rowIdx: number) {
  const spans: Array<ReturnType<typeof h.span>> = []
  let runStart = 0
  let runStyle = row[0]?.style ?? DEFAULT_STYLE
  let runCss = cellInlineStyle(runStyle)
  let runText = ""

  const flush = () => {
    if (runText.length === 0) return
    spans.push(
      runCss.length > 0
        ? h.span.key(`r${rowIdx}-c${runStart}`).attrs({ style: runCss }).children(runText)
        : h.span.key(`r${rowIdx}-c${runStart}`).children(runText)
    )
  }

  for (let c = 0; c < row.length; c += 1) {
    const cell = row[c]!
    const css = cellInlineStyle(cell.style)
    if (css !== runCss) {
      flush()
      runStart = c
      runCss = css
      runText = cell.ch
    } else {
      runText += cell.ch
    }
  }
  flush()
  return h.div.key(`vt-row-${rowIdx}`).class("pm-vt-row").children(...spans)
}

export interface RenderTerminalVtSheetOptions<Msg> {
  readonly open: boolean
  readonly tabs: ReadonlyArray<VtTabViewModel>
  readonly activePtyId: string | undefined
  readonly fontPx: number
  readonly online: boolean
  readonly ctrlActive: boolean
  readonly altActive: boolean
  readonly keyboardInsetPx?: number | undefined
  readonly onClose: Msg
  readonly onSelectTab: (ptyId: string) => Msg
  readonly onNewTab: Msg
  readonly onCloseTab: (ptyId: string) => Msg
  readonly onDecreaseFont: Msg
  readonly onIncreaseFont: Msg
  readonly onSpecialKey: (key: VtSpecialKey) => Msg
  readonly onPaste: Msg
  readonly onSendInput?: ((text: string) => Msg) | undefined
}

export const renderTerminalVtSheet = <Msg>(
  h: Html.H<Msg>,
  opts: RenderTerminalVtSheetOptions<Msg>
) => {
  const activeTab =
    opts.tabs.find((t) => t.ptyId === opts.activePtyId) ?? opts.tabs[0]
  const clampedFont = clampPtyFontPx(opts.fontPx)
  const keyBarOffset = Math.max(0, Math.round(opts.keyboardInsetPx ?? 0))
  const sizeLabel = activeTab ? `${activeTab.cols}x${activeTab.rows}` : "0x0"

  const specialKeys: ReadonlyArray<{ readonly key: VtSpecialKey; readonly label: string; readonly active?: boolean }> = [
    { key: "esc", label: "Esc" },
    { key: "tab", label: "Tab" },
    { key: "ctrl", label: "Ctrl", active: opts.ctrlActive },
    { key: "alt", label: "Alt", active: opts.altActive },
    { key: "ctrl-c", label: "^C" },
    { key: "ctrl-d", label: "^D" },
    { key: "up", label: "↑" },
    { key: "down", label: "↓" },
    { key: "left", label: "←" },
    { key: "right", label: "→" },
    { key: "paste", label: "Paste" }
  ]

  return Drawer(h, {
    key: "mobile-vt-terminal-sheet",
    open: opts.open,
    onClose: opts.onClose,
    title: "Terminal",
    swipeDirection: "down",
    className: "pm-vt-sheet",
    testId: "terminal-vt-sheet",
    children: h.div
      .class("pm-vt-sheet-body")
      .attrs({
        "data-detent": "92%",
        style: `height:${PTY_SHEET_HEIGHT_DETENT};display:flex;flex-direction:column;`
      })
      .children(
        h.div.class("pm-vt-toolbar").attrs({ "data-testid": "vt-toolbar" }).children(
          h.div.class("pm-actions-row").attrs({ role: "tablist", "aria-label": "Terminals" }).children(
            ...opts.tabs.map((tab) =>
              ArcadeButton(h, {
                key: `vt-tab-${tab.ptyId}`,
                preset: "hud",
                size: "xs",
                selected: tab.ptyId === activeTab?.ptyId,
                onClick: opts.onSelectTab(tab.ptyId),
                testId: `vt-tab-${tab.ptyId}`,
                attrs: {
                  role: "tab",
                  "aria-selected": tab.ptyId === activeTab?.ptyId ? "true" : "false"
                },
                text: tab.label
              })
            ),
            ArcadeButton(h, {
              key: "vt-new-tab",
              preset: "hud",
              size: "xs",
              disabled: !opts.online,
              onClick: opts.onNewTab,
              testId: "vt-new-tab-btn",
              text: "+ New"
            }),
            activeTab
              ? ArcadeButton(h, {
                  key: "vt-close-tab",
                  preset: "hud",
                  size: "xs",
                  onClick: opts.onCloseTab(activeTab.ptyId),
                  testId: "vt-close-tab-btn",
                  text: "Close"
                })
              : null
          ),
          h.div.class("pm-sheet-row-between").children(
            InlinePair(h, { primary: sizeLabel, muted: `${clampedFont}px` }),
            h.div.class("pm-actions-row").children(
              !opts.online
                ? h.div.class("pm-status-line").attrs({ "data-testid": "vt-offline-badge" }).children(
                    RingGlyph(h, { state: "semantic", tone: "warn", size: 10, decorative: true }),
                    h.span("Offline")
                  )
                : null,
              ArcadeButton(h, {
                key: "vt-font-dec",
                preset: "hud",
                size: "xs",
                disabled: clampedFont <= PTY_MIN_FONT_PX,
                onClick: opts.onDecreaseFont,
                testId: "vt-font-dec-btn",
                ariaLabel: "Smaller text",
                text: "A-"
              }),
              ArcadeButton(h, {
                key: "vt-font-inc",
                preset: "hud",
                size: "xs",
                disabled: clampedFont >= PTY_MAX_FONT_PX,
                onClick: opts.onIncreaseFont,
                testId: "vt-font-inc-btn",
                ariaLabel: "Larger text",
                text: "A+"
              })
            )
          )
        ),
        h.div
          .class("pm-vt-viewport")
          .attrs({
            "data-testid": "vt-screen-viewport",
            role: "log",
            "aria-live": "off",
            "aria-label": "Terminal output",
            style: `font-family:var(--font-mono, 'Psionic Mono', monospace);font-size:${clampedFont}px;flex:1;overflow:auto;white-space:pre;`
          })
          .children(
            ...(activeTab
              ? activeTab.buffer.cells.map((row, idx) => renderVtRowSpans(h, row, idx))
              : [
                  h.div.class("pm-status-line").children(
                    RingGlyph(h, { state: "idle", size: 10, decorative: true }),
                    h.span("No shell")
                  )
                ])
          ),
        h.div
          .class("pm-vt-keybar")
          .attrs({
            "data-testid": "vt-keybar",
            "aria-label": "Terminal keys",
            style: `position:sticky;bottom:${keyBarOffset}px;display:flex;gap:4px;overflow-x:auto;`
          })
          .children(
            ...specialKeys.map((item) =>
              ArcadeButton(h, {
                key: `vt-key-${item.key}`,
                preset: "hud",
                size: "xs",
                selected: Boolean(item.active),
                disabled: !opts.online || !activeTab,
                onClick: item.key === "paste" ? opts.onPaste : opts.onSpecialKey(item.key),
                testId: `vt-key-${item.key}`,
                text: item.label
              })
            )
          )
      )
  })
}
