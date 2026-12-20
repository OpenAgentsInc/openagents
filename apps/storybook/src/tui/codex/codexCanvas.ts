/**
 * Ratatui-equivalent 2D terminal cell buffer for reproducing `codex-rs/tui` frames
 * inside `@opentui/core` `TestRendererSetup` with exact per-cell foreground/background/SGR
 * styling, Unicode width awareness, shaded horizontal bands, filled `SelectionTabs`,
 * signed `1/8`-block analytics plots, uniform-`■` alpha heatmaps, and half-block `▀`
 * Sixel/Kitty raster previews.
 */
import {
  BoxRenderable,
  StyledText,
  TextAttributes,
  TextRenderable,
  bg,
  bold,
  dim,
  fg,
  italic,
  reverse,
  strikethrough,
  underline,
  type CliRenderer,
  type TextChunk
} from "@opentui/core"
import { blendHex, type CodexResolvedPalette } from "./codexPalette.ts"

export interface CellStyle {
  readonly fg?: string | undefined
  readonly bg?: string | undefined
  readonly bold?: boolean | undefined
  readonly dim?: boolean | undefined
  readonly italic?: boolean | undefined
  readonly underline?: boolean | undefined
  readonly inverse?: boolean | undefined
  readonly strikethrough?: boolean | undefined
}

interface GridCell {
  ch: string
  fg: string | undefined
  bg: string | undefined
  attrs: number
}

const styleToAttrs = (s?: CellStyle): number => {
  if (!s) return 0
  let a = 0
  if (s.bold) a |= TextAttributes.BOLD
  if (s.dim) a |= TextAttributes.DIM
  if (s.italic) a |= TextAttributes.ITALIC
  if (s.underline) a |= TextAttributes.UNDERLINE
  if (s.inverse) a |= TextAttributes.INVERSE
  if (s.strikethrough) a |= TextAttributes.STRIKETHROUGH
  return a
}

export class CodexRatatuiBuffer {
  public readonly cols: number
  public readonly rows: number
  public readonly palette: CodexResolvedPalette
  private readonly grid: Array<Array<GridCell>>
  public cursor: readonly [number, number] | undefined

  constructor(cols: number, rows: number, palette: CodexResolvedPalette) {
    this.cols = Math.max(20, cols)
    this.rows = Math.max(4, rows)
    this.palette = palette
    this.grid = Array.from({ length: this.rows }, () =>
      Array.from({ length: this.cols }, () => ({
        ch: " ",
        fg: palette.canvasFg,
        bg: palette.canvasBg,
        attrs: 0
      }))
    )
  }

  fillRect(x: number, y: number, w: number, h: number, bgHex: string, fgHex?: string): void {
    const x0 = Math.max(0, Math.floor(x))
    const y0 = Math.max(0, Math.floor(y))
    const x1 = Math.min(this.cols, Math.floor(x + w))
    const y1 = Math.min(this.rows, Math.floor(y + h))
    for (let ry = y0; ry < y1; ry += 1) {
      const row = this.grid[ry]!
      for (let rx = x0; rx < x1; rx += 1) {
        const cell = row[rx]!
        cell.ch = " "
        cell.bg = bgHex
        if (fgHex !== undefined) cell.fg = fgHex
        cell.attrs = 0
      }
    }
  }

  tintRect(x: number, y: number, w: number, h: number, bgHex: string): void {
    const x0 = Math.max(0, Math.floor(x))
    const y0 = Math.max(0, Math.floor(y))
    const x1 = Math.min(this.cols, Math.floor(x + w))
    const y1 = Math.min(this.rows, Math.floor(y + h))
    for (let ry = y0; ry < y1; ry += 1) {
      const row = this.grid[ry]!
      for (let rx = x0; rx < x1; rx += 1) {
        row[rx]!.bg = bgHex
      }
    }
  }

  put(x: number, y: number, text: string, style?: CellStyle, maxWidth?: number): number {
    if (y < 0 || y >= this.rows) return x
    const row = this.grid[y]!
    const attrs = styleToAttrs(style)
    const limit = maxWidth !== undefined ? Math.min(this.cols, x + maxWidth) : this.cols
    let col = Math.floor(x)
    const graphemes = Array.from(text)

    for (let i = 0; i < graphemes.length; i += 1) {
      if (col >= limit) break
      const ch = graphemes[i]!
      if (col >= 0 && col < this.cols) {
        if (maxWidth !== undefined && col === limit - 1 && i < graphemes.length - 1) {
          row[col]!.ch = "…"
        } else {
          row[col]!.ch = ch
        }
        if (style?.fg !== undefined) row[col]!.fg = style.fg
        if (style?.bg !== undefined) row[col]!.bg = style.bg
        row[col]!.attrs = attrs
      }
      col += 1
    }
    return col
  }

  putRight(rightEdge: number, y: number, text: string, style?: CellStyle): number {
    const len = Array.from(text).length
    const start = Math.max(0, rightEdge - len)
    this.put(start, y, text, style)
    return start
  }

  putSpans(
    x: number,
    y: number,
    spans: ReadonlyArray<{ readonly text: string; readonly style?: CellStyle | undefined }>,
    maxCols?: number
  ): number {
    let cur = x
    const end = maxCols !== undefined ? Math.min(this.cols, x + maxCols) : this.cols
    for (const s of spans) {
      if (cur >= end) break
      cur = this.put(cur, y, s.text, s.style, end - cur)
    }
    return cur
  }

  hline(x: number, y: number, w: number, ch = "─", style?: CellStyle): void {
    if (w <= 0) return
    this.put(x, y, ch.repeat(Math.max(0, Math.floor(w))), style)
  }

  vline(x: number, y: number, h: number, ch = "│", style?: CellStyle): void {
    for (let i = 0; i < h; i += 1) {
      this.put(x, y + i, ch, style)
    }
  }

  /** Rounded `╭─...─╮` card matching `history_cell/session.rs` & `analytics/dashboard.rs`. */
  drawRoundedCard(
    x: number,
    y: number,
    w: number,
    h: number,
    title?: { readonly text: string; readonly active?: boolean | undefined },
    borderStyle?: CellStyle
  ): void {
    if (w < 4 || h < 2) return
    const st: CellStyle = borderStyle ?? { fg: this.palette.dimFg }
    this.put(x, y, "╭", st)
    this.hline(x + 1, y, w - 2, "─", st)
    this.put(x + w - 1, y, "╮", st)
    if (title) {
      const prefix = title.active ? " ▸ " : "   "
      const col = this.put(x + 2, y, prefix, {
        fg: title.active ? this.palette.accent : this.palette.secondaryFg,
        bold: title.active
      })
      const next = this.put(col, y, `${title.text} `, {
        fg: title.active ? this.palette.canvasFg : this.palette.secondaryFg,
        bold: title.active
      })
      if (next < x + w - 1) {
        this.hline(next, y, x + w - 1 - next, "─", st)
      }
    }
    for (let r = 1; r < h - 1; r += 1) {
      this.put(x, y + r, "│", st)
      this.put(x + w - 1, y + r, "│", st)
    }
    this.put(x, y + h - 1, "╰", st)
    this.hline(x + 1, y + h - 1, w - 2, "─", st)
    this.put(x + w - 1, y + h - 1, "╯", st)
  }

  /**
   * Matches `bottom_pane/selection_tabs.rs:render_filled_tab_bar`:
   * Single-row filled active pill (`RGB(76,76,76)` dark / `RGB(220,220,220)` light) + `‹`/`›` overflow.
   */
  drawFilledTabBar(
    x: number,
    y: number,
    w: number,
    tabs: ReadonlyArray<string>,
    activeIdx: number,
    surfaceBg?: string
  ): void {
    let cur = x
    const maxRight = x + w
    let truncatedRight = false
    for (let i = 0; i < tabs.length; i += 1) {
      const label = ` ${tabs[i]!} `
      const len = Array.from(label).length
      if (cur + len > maxRight - 2 && i < tabs.length - 1) {
        truncatedRight = true
        break
      }
      const isActive = i === activeIdx
      this.put(cur, y, label, {
        fg: isActive ? this.palette.canvasFg : this.palette.secondaryFg,
        bg: isActive
          ? this.palette.activeTabBg
          : (surfaceBg ?? this.palette.canvasBg),
        bold: isActive,
        underline: isActive && this.palette.isAnsi16
      })
      cur += len + 1
    }
    if (truncatedRight) {
      this.put(maxRight - 1, y, "›", { fg: this.palette.accent, bold: true, bg: surfaceBg })
    }
  }

  /**
   * Renders Codex's signature borderless `ChatComposer` (`chat_composer.rs:4892-5083`)
   * with `user_message_bg` (or horizontal rules on `ansi16`) and passive footer hints.
   */
  drawCodexComposer(options: {
    readonly x: number
    readonly y: number
    readonly w: number
    readonly promptGlyph?: string | undefined
    readonly promptColor?: string | undefined
    readonly text: string
    readonly isPlaceholder?: boolean | undefined
    readonly remoteImageRows?: ReadonlyArray<string> | undefined
    readonly voiceStrip?: { readonly muted: boolean; readonly keyHint?: string } | undefined
    readonly leftHint?: string | undefined
    readonly rightHint?: string | undefined
    readonly modeBadge?: { readonly text: string; readonly color: string } | undefined
  }): number {
    const { x, y, w } = options
    const p = this.palette
    const voiceRows = options.voiceStrip ? 2 : 0
    const imgRows = options.remoteImageRows?.length ?? 0
    const boxH = 3 + voiceRows + imgRows
    this.fillRect(x, y, w, boxH, p.surfaceTintBg, p.canvasFg)
    if (p.isAnsi16) {
      this.hline(x, y, w, "─", { fg: "#808080" })
      this.hline(x, y + boxH - 1, w, "─", { fg: "#808080" })
    }

    let rowCursor = y
    if (options.voiceStrip) {
      const vs = options.voiceStrip
      const key = vs.keyHint ?? "f8"
      this.putSpans(x + 1, rowCursor, [
        { text: "voice ", style: { fg: p.secondaryFg, bg: p.surfaceTintBg } },
        {
          text: vs.muted ? "◌ muted" : "● listening",
          style: { fg: vs.muted ? p.dimFg : p.green, bg: p.surfaceTintBg, bold: !vs.muted }
        }
      ])
      this.putRight(
        x + w - 1,
        rowCursor,
        `${key} ${vs.muted ? "unmute" : "mute"}     /voice stop`,
        { fg: p.secondaryFg, bg: p.surfaceTintBg }
      )
      rowCursor += 1
      this.putSpans(x + 3, rowCursor, [
        { text: "mic ", style: { fg: p.dimFg, bg: p.surfaceTintBg } },
        {
          text: vs.muted ? "▁▁▁▁▁▁" : "▆▅▄▃▂▁",
          style: { fg: vs.muted ? p.dimFg : p.cyan, bg: p.surfaceTintBg }
        },
        { text: "  codex ", style: { fg: p.dimFg, bg: p.surfaceTintBg } },
        { text: "▁▃▄▅▆█", style: { fg: p.accent, bg: p.surfaceTintBg } }
      ])
      rowCursor += 1
    } else {
      rowCursor += 1
    }

    if (options.remoteImageRows && options.remoteImageRows.length > 0) {
      for (const img of options.remoteImageRows) {
        this.put(x + 2, rowCursor, img, { fg: p.cyan, bg: p.surfaceTintBg })
        rowCursor += 1
      }
    }

    const glyph = options.promptGlyph ?? "›"
    this.put(x, rowCursor, glyph, {
      fg: options.promptColor ?? p.canvasFg,
      bg: p.surfaceTintBg,
      bold: true
    })
    this.put(
      x + 2,
      rowCursor,
      options.text,
      {
        fg: options.isPlaceholder ? p.dimFg : p.canvasFg,
        bg: p.surfaceTintBg
      },
      w - 3
    )

    const footerY = y + boxH
    if (options.leftHint) {
      this.put(x + 2, footerY, options.leftHint, { fg: p.secondaryFg }, Math.floor(w * 0.62))
    }
    if (options.rightHint || options.modeBadge) {
      const rightText = options.rightHint ?? ""
      if (options.modeBadge) {
        const badgeLen = Array.from(options.modeBadge.text).length
        const sep = rightText.length > 0 ? " · " : ""
        const totalLen = badgeLen + sep.length + Array.from(rightText).length
        const startX = Math.max(x + 2, x + w - 1 - totalLen)
        let cx = this.put(startX, footerY, options.modeBadge.text, {
          fg: options.modeBadge.color,
          bold: true
        })
        if (sep.length > 0) {
          cx = this.put(cx, footerY, sep, { fg: p.dimFg })
          this.put(cx, footerY, rightText, { fg: p.secondaryFg })
        }
      } else {
        this.putRight(x + w - 1, footerY, rightText, { fg: p.secondaryFg })
      }
    }
    return footerY + 1
  }

  /**
   * Matches `analytics/activity_chart/palette.rs`: uniform-`■` 5-stop RGB alpha heatmap
   * (`[0.16, 0.24, 0.42, 0.68, 1.0]`), falling back to `□`/`■` on `ansi16`.
   */
  drawUniformAlphaHeatmap(x: number, y: number, weeks: number, seed = 7): void {
    const p = this.palette
    const stops = [0.16, 0.26, 0.44, 0.68, 1.0]
    const days = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"]
    const months = ["Oct", "Nov", "Dec", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep"]
    for (let m = 0; m < Math.min(months.length, Math.floor(weeks / 4)); m += 1) {
      this.put(x + 3 + m * 8, y, months[m]!, { fg: p.secondaryFg })
    }
    for (let d = 0; d < 7; d += 1) {
      this.put(x, y + 1 + d, days[d]!, { fg: p.dimFg })
      for (let wk = 0; wk < weeks; wk += 1) {
        const cx = x + 3 + wk * 2
        if (cx >= this.cols - 1) break
        const h = ((wk * 13 + d * 29 + seed) * 2654435761) >>> 0
        const bucket = h % 11
        if (bucket < 5) {
          this.put(cx, y + 1 + d, p.isAnsi16 ? "□" : "■", {
            fg: p.isAnsi16 ? p.dimFg : blendHex(p.canvasFg, p.canvasBg, 0.12)
          })
        } else {
          const level = Math.min(4, bucket - 6)
          const alpha = stops[Math.max(0, level)]!
          this.put(cx, y + 1 + d, "■", {
            fg: p.isAnsi16 ? p.accent : blendHex(p.green, p.canvasBg, alpha)
          })
        }
      }
    }
  }

  /**
   * Paints a simulated Sixel/Kitty raster graphic using `▀` (upper half block) where
   * `fg` = top pixel RGB and `bg` = bottom pixel RGB (`2` vertical pixels per cell!).
   */
  drawHalfBlockGraphic(
    x: number,
    y: number,
    cellW: number,
    cellH: number,
    pixelFn: (px: number, py: number, totalW: number, totalH: number) => string
  ): void {
    const totalW = cellW
    const totalH = cellH * 2
    for (let cy = 0; cy < cellH; cy += 1) {
      for (let cx = 0; cx < cellW; cx += 1) {
        const topColor = pixelFn(cx, cy * 2, totalW, totalH)
        const botColor = pixelFn(cx, cy * 2 + 1, totalW, totalH)
        this.put(x + cx, y + cy, "▀", { fg: topColor, bg: botColor })
      }
    }
  }

  buildRowStyledText(r: number): StyledText {
    const row = this.grid[r]!
    const chunks: Array<TextChunk> = []
    let curText = ""
    let curFg = row[0]!.fg
    let curBg = row[0]!.bg
    let curAttrs = row[0]!.attrs

    const flush = () => {
      if (curText.length === 0) return
      let chunk: TextChunk = fg(curFg ?? this.palette.canvasFg)(curText)
      if (curBg !== undefined) chunk = bg(curBg)(chunk)
      if ((curAttrs & TextAttributes.BOLD) !== 0) chunk = bold(chunk)
      if ((curAttrs & TextAttributes.DIM) !== 0) chunk = dim(chunk)
      if ((curAttrs & TextAttributes.ITALIC) !== 0) chunk = italic(chunk)
      if ((curAttrs & TextAttributes.UNDERLINE) !== 0) chunk = underline(chunk)
      if ((curAttrs & TextAttributes.INVERSE) !== 0) chunk = reverse(chunk)
      if ((curAttrs & TextAttributes.STRIKETHROUGH) !== 0) chunk = strikethrough(chunk)
      chunks.push(chunk)
      curText = ""
    }

    for (let c = 0; c < this.cols; c += 1) {
      const cell = row[c]!
      if (cell.fg === curFg && cell.bg === curBg && cell.attrs === curAttrs) {
        curText += cell.ch
      } else {
        flush()
        curFg = cell.fg
        curBg = cell.bg
        curAttrs = cell.attrs
        curText = cell.ch
      }
    }
    flush()
    return new StyledText(chunks)
  }

  mountToRenderer(renderer: CliRenderer): {
    readonly rootBox: BoxRenderable
    readonly updateFrom: (next: CodexRatatuiBuffer) => void
  } {
    const rootBox = new BoxRenderable(renderer, {
      id: "codex-ratatui-root",
      width: this.cols,
      height: this.rows,
      flexDirection: "column",
      backgroundColor: this.palette.canvasBg
    })
    const lineNodes: Array<TextRenderable> = []

    for (let r = 0; r < this.rows; r += 1) {
      const lineNode = new TextRenderable(renderer, {
        id: `codex-row-${r}`,
        width: this.cols,
        height: 1,
        content: this.buildRowStyledText(r),
        backgroundColor: this.palette.canvasBg
      })
      lineNodes.push(lineNode)
      rootBox.add(lineNode)
    }

    renderer.root.add(rootBox)
    if (this.cursor) {
      renderer.setCursorPosition(this.cursor[0] + 1, this.cursor[1] + 1, true)
    }

    return {
      rootBox,
      updateFrom: (next: CodexRatatuiBuffer) => {
        const limit = Math.min(lineNodes.length, next.rows)
        for (let r = 0; r < limit; r += 1) {
          lineNodes[r]!.content = next.buildRowStyledText(r)
        }
        if (next.cursor) {
          renderer.setCursorPosition(next.cursor[0] + 1, next.cursor[1] + 1, true)
        } else {
          renderer.setCursorPosition(1, 1, false)
        }
      }
    }
  }
}
