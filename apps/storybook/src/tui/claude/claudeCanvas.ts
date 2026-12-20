/**
 * Custom Ink (`ink/screen.ts`) 2D terminal cell buffer reproducing Claude Code TUI (`2.1.88`–`2.1.352`)
 * frames inside `@opentui/core` `TestRendererSetup`:
 * - Rounded (`╭─╮│╰─╯`), single (`┌─┐`), double-connector (`╒═`/`╞═`/`╘═`), dashed (`╌`), & split (`╭─┬─╮`) boxes
 * - Side-borderless `PromptInput` rules (`─`) with `!` `bashBorder`, `planMode`, `effortUltra` (`ultracode`)
 * - `2`-col `<NoSelect>` `⏺ ` transcript bullets & `5`-col `'  ⎿  '` child connectors
 * - `9×3` Clawd mascot (`▐▛███▜▌` / `▝▜█████▛▘` / `  ▘▘ ▝▝`) & two-column `LogoV2` card
 * - Word-level `StructuredDiff` (`diffAddedWordBg` / `diffRemovedWordBg`), `12`-frame `✻` shimmer, & `10×10` `⛁`/`⛝`/`⛶` `/context` grid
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
import type { CellStyle } from "../codex/codexCanvas.ts"
import { blendHex, type ClaudeResolvedPalette } from "./claudePalette.ts"

export type { CellStyle }

export const CLAUDE_SPINNER_FRAMES = ["·", "✢", "✳", "✶", "✻", "✽", "✽", "✻", "✶", "✳", "✢", "·"] as const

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

export class ClaudeInkBuffer {
  public readonly cols: number
  public readonly rows: number
  public readonly palette: ClaudeResolvedPalette
  private readonly grid: Array<Array<GridCell>>

  constructor(cols: number, rows: number, palette: ClaudeResolvedPalette) {
    this.cols = Math.max(24, cols)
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

  putSpans(
    x: number,
    y: number,
    spans: ReadonlyArray<{ readonly text: string; readonly style?: CellStyle | undefined }>,
    maxWidth?: number
  ): number {
    let col = x
    const limit = maxWidth !== undefined ? x + maxWidth : this.cols
    for (const span of spans) {
      if (col >= limit) break
      col = this.put(col, y, span.text, span.style, limit - col)
    }
    return col
  }

  putRight(rightX: number, y: number, text: string, style?: CellStyle): void {
    const len = Array.from(text).length
    this.put(Math.max(0, rightX - len), y, text, style)
  }

  hRule(
    x: number,
    y: number,
    w: number,
    ch = "─",
    style?: CellStyle
  ): void {
    if (w <= 0) return
    this.put(x, y, ch.repeat(w), style ?? { fg: this.palette.borderSubtle })
  }

  /** Draws an Ink `<Box borderStyle="round" | "single" | "bold" | "dashed">` */
  drawBox(
    x: number,
    y: number,
    w: number,
    h: number,
    options?: {
      readonly borderColor?: string | undefined
      readonly bgHex?: string | undefined
      readonly title?: string | undefined
      readonly titleColor?: string | undefined
      readonly rightTitle?: string | undefined
      readonly rightTitleColor?: string | undefined
      readonly borderStyle?: "round" | "single" | "bold" | "dashed" | undefined
      readonly dimBorder?: boolean | undefined
    }
  ): void {
    if (w < 2 || h < 2) return
    const p = this.palette
    if (options?.bgHex) {
      this.fillRect(x, y, w, h, options.bgHex)
    }
    const bs = options?.borderStyle ?? "round"
    const glyphs =
      bs === "single"
        ? { tl: "┌", tr: "┐", bl: "└", br: "┘", h: "─", v: "│" }
        : bs === "bold"
          ? { tl: "┏", tr: "┓", bl: "┗", br: "┛", h: "━", v: "┃" }
          : bs === "dashed"
            ? { tl: "┌", tr: "┐", bl: "└", br: "┘", h: "╌", v: "╎" }
            : { tl: "╭", tr: "╮", bl: "╰", br: "╯", h: "─", v: "│" }

    const bStyle: CellStyle = {
      fg: options?.borderColor ?? p.borderSubtle,
      ...(options?.bgHex ? { bg: options.bgHex } : {}),
      ...(options?.dimBorder ? { dim: true } : {})
    }

    this.put(x, y, `${glyphs.tl}${glyphs.h.repeat(Math.max(0, w - 2))}${glyphs.tr}`, bStyle)
    for (let ry = y + 1; ry < y + h - 1; ry += 1) {
      this.put(x, ry, glyphs.v, bStyle)
      this.put(x + w - 1, ry, glyphs.v, bStyle)
    }
    this.put(x, y + h - 1, `${glyphs.bl}${glyphs.h.repeat(Math.max(0, w - 2))}${glyphs.br}`, bStyle)

    if (options?.title) {
      this.put(
        x + 2,
        y,
        ` ${options.title} `,
        {
          fg: options.titleColor ?? options.borderColor ?? p.canvasFg,
          ...(options.bgHex ? { bg: options.bgHex } : {}),
          bold: true
        },
        Math.max(0, w - 4)
      )
    }
    if (options?.rightTitle) {
      const rt = ` ${options.rightTitle} `
      const rtLen = Array.from(rt).length
      if (rtLen < w - 6) {
        this.put(x + w - 2 - rtLen, y, rt, {
          fg: options.rightTitleColor ?? p.dimFg,
          ...(options.bgHex ? { bg: options.bgHex } : {})
        })
      }
    }
  }

  /** Draws `WorkflowDetailDialog` split master-detail frame (`╭───┬───╮` ... `╰───┴───╯`) */
  drawSplitBox(
    x: number,
    y: number,
    w: number,
    h: number,
    splitColOffset: number,
    options?: {
      readonly borderColor?: string | undefined
      readonly bgHex?: string | undefined
      readonly leftTitle?: string | undefined
      readonly rightTitle?: string | undefined
    }
  ): void {
    this.drawBox(x, y, w, h, {
      borderColor: options?.borderColor,
      bgHex: options?.bgHex,
      title: options?.leftTitle
    })
    const sx = x + Math.max(4, Math.min(w - 4, splitColOffset))
    const bStyle: CellStyle = {
      fg: options?.borderColor ?? this.palette.borderSubtle,
      ...(options?.bgHex ? { bg: options.bgHex } : {})
    }
    this.put(sx, y, "┬", bStyle)
    for (let ry = y + 1; ry < y + h - 1; ry += 1) {
      this.put(sx, ry, "│", bStyle)
    }
    this.put(sx, y + h - 1, "┴", bStyle)
    if (options?.rightTitle) {
      this.put(
        sx + 2,
        y,
        ` ${options.rightTitle} `,
        {
          fg: this.palette.canvasFg,
          ...(options.bgHex ? { bg: options.bgHex } : {}),
          bold: true
        },
        Math.max(0, x + w - sx - 4)
      )
    }
  }

  /** Draws the iconic `9×3` Clawd block mascot (`LogoV2`) */
  drawClawdMascot(x: number, y: number, pose: "idle" | "wave" | "look" = "idle"): void {
    const p = this.palette
    const lines =
      pose === "wave"
        ? ["▐▛███▜▌▝", "▝▜█████▛ ", "  ▘▘ ▝▝  "]
        : pose === "look"
          ? [" ▐▛███▜▌ ", "▝▜█████▛▘", "  ▝▝ ▘▘  "]
          : [" ▐▛███▜▌ ", "▝▜█████▛▘", "  ▘▘ ▝▝  "]
    for (let i = 0; i < lines.length; i += 1) {
      this.put(x, y + i, lines[i]!, { fg: p.claude, bg: p.clawdBg, bold: true })
    }
  }

  /** Draws `⏺ ToolName(arg)` + optional `'  ⎿  '` child summary line */
  drawToolBullet(
    x: number,
    y: number,
    options: {
      readonly bulletColor?: string | undefined
      readonly toolName: string
      readonly argsPreview?: string | undefined
      readonly suffix?: string | undefined
      readonly resultLine?: string | undefined
      readonly resultColor?: string | undefined
    }
  ): number {
    const p = this.palette
    this.putSpans(
      x,
      y,
      [
        { text: "⏺ ", style: { fg: options.bulletColor ?? p.success, bold: true } },
        { text: options.toolName, style: { fg: p.canvasFg, bold: true } },
        ...(options.argsPreview ? [{ text: `(${options.argsPreview})`, style: { fg: p.secondaryFg } }] : []),
        ...(options.suffix ? [{ text: ` ${options.suffix}`, style: { fg: p.dimFg } }] : [])
      ],
      this.cols - x - 1
    )
    if (options.resultLine !== undefined && y + 1 < this.rows) {
      this.putSpans(
        x,
        y + 1,
        [
          { text: "  ⎿  ", style: { fg: p.dimFg } },
          { text: options.resultLine, style: { fg: options.resultColor ?? p.secondaryFg } }
        ],
        this.cols - x - 1
      )
      return y + 2
    }
    return y + 1
  }

  /** Renders a `ShimmeredText` band (`3`-col cosine highlight sweep) */
  putShimmerText(
    x: number,
    y: number,
    text: string,
    baseColor: string,
    shimmerColor: string,
    peakIndex = 4
  ): number {
    const chars = Array.from(text)
    let col = x
    for (let i = 0; i < chars.length && col < this.cols; i += 1) {
      const dist = Math.abs(i - peakIndex)
      const alpha = dist === 0 ? 1 : dist === 1 ? 0.72 : dist === 2 ? 0.35 : 0
      const color = alpha > 0 ? blendHex(shimmerColor, baseColor, alpha) : baseColor
      this.put(col, y, chars[i]!, { fg: color, bold: dist <= 1 })
      col += 1
    }
    return col
  }

  /** Draws a word-highlighted `StructuredDiff` line (`+` / `-` / context) */
  drawDiffLine(
    x: number,
    y: number,
    w: number,
    lineNo: number,
    kind: "add" | "del" | "ctx",
    segments: ReadonlyArray<{ readonly text: string; readonly wordHighlight?: boolean | undefined }>
  ): void {
    if (y < 0 || y >= this.rows) return
    const p = this.palette
    const lineBg = kind === "add" ? p.diffAddedBg : kind === "del" ? p.diffRemovedBg : p.canvasBg
    const wordBg = kind === "add" ? p.diffAddedWordBg : kind === "del" ? p.diffRemovedWordBg : p.canvasBg
    const sign = kind === "add" ? "+" : kind === "del" ? "-" : " "
    if (kind !== "ctx") {
      this.fillRect(x, y, w, 1, lineBg, p.diffFg)
    }
    const gutter = `${String(lineNo).padStart(4, " ")} ${sign} `
    let col = this.put(x, y, gutter, {
      fg: kind === "ctx" ? p.dimFg : p.diffFg,
      bg: lineBg,
      dim: kind === "ctx"
    })
    const limit = x + w
    for (const seg of segments) {
      if (col >= limit) break
      col = this.put(
        col,
        y,
        seg.text,
        {
          fg: kind === "ctx" ? p.secondaryFg : p.diffFg,
          bg: seg.wordHighlight ? wordBg : lineBg,
          bold: Boolean(seg.wordHighlight)
        },
        limit - col
      )
    }
  }

  /** Draws Claude Code's side-borderless `PromptInput` (`─` top/bottom rules) */
  drawPromptInput(
    x: number,
    y: number,
    w: number,
    options: {
      readonly mode: "normal" | "bash" | "plan" | "ultracode"
      readonly promptText: string
      readonly rightBadge?: string | undefined
      readonly footerLeft?: string | undefined
      readonly footerRight?: string | undefined
    }
  ): number {
    const p = this.palette
    const ruleColor =
      options.mode === "bash"
        ? p.bashBorder
        : options.mode === "plan"
          ? p.planMode
          : options.mode === "ultracode"
            ? p.effortUltra
            : p.borderSubtle
    const prefix = options.mode === "bash" ? "! " : "❯ "
    const prefixColor =
      options.mode === "bash"
        ? p.bashBorder
        : options.mode === "ultracode"
          ? p.effortUltra
          : p.claude

    this.hRule(x, y, w, "─", { fg: ruleColor })
    if (options.rightBadge) {
      this.putRight(x + w - 1, y, ` ${options.rightBadge} `, { fg: ruleColor, bold: true })
    }
    this.putSpans(
      x,
      y + 1,
      [
        { text: prefix, style: { fg: prefixColor, bold: true } },
        { text: options.promptText, style: { fg: p.canvasFg } }
      ],
      w - 1
    )
    this.hRule(x, y + 2, w, "─", { fg: ruleColor })
    if (options.footerLeft || options.footerRight) {
      if (options.footerLeft) {
        this.put(x + 2, y + 3, options.footerLeft, { fg: p.dimFg }, Math.floor(w * 0.6))
      }
      if (options.footerRight) {
        this.putRight(x + w, y + 3, options.footerRight, { fg: p.secondaryFg })
      }
      return y + 4
    }
    return y + 3
  }

  /** Draws `/context` `10×10` grid (`⛁` used, `⛝` autocompact buffer, `⛶` free) */
  drawContextGrid(
    x: number,
    y: number,
    segments: ReadonlyArray<{ readonly count: number; readonly glyph: "⛁" | "⛝" | "⛶"; readonly color: string }>
  ): void {
    const cells: Array<{ readonly glyph: string; readonly color: string }> = []
    for (const seg of segments) {
      for (let i = 0; i < seg.count && cells.length < 100; i += 1) {
        cells.push({ glyph: seg.glyph, color: seg.color })
      }
    }
    while (cells.length < 100) {
      cells.push({ glyph: "⛶", color: this.palette.dimFg })
    }
    for (let r = 0; r < 10; r += 1) {
      for (let c = 0; c < 10; c += 1) {
        const item = cells[r * 10 + c]!
        this.put(x + c * 2, y + r, `${item.glyph} `, { fg: item.color })
      }
    }
  }

  private toRowStyledTexts(): Array<StyledText> {
    return this.grid.map((row) => {
      const chunks: Array<TextChunk> = []
      let runText = ""
      let runFg: string | undefined
      let runBg: string | undefined
      let runAttrs = 0

      const flush = () => {
        if (runText.length === 0) return
        let chunk: TextChunk = {
          __isChunk: true,
          text: runText,
          attributes: 0
        }
        if (runFg) chunk = fg(runFg)(chunk)
        if (runBg) chunk = bg(runBg)(chunk)
        if (runAttrs & TextAttributes.BOLD) chunk = bold(chunk)
        if (runAttrs & TextAttributes.DIM) chunk = dim(chunk)
        if (runAttrs & TextAttributes.ITALIC) chunk = italic(chunk)
        if (runAttrs & TextAttributes.UNDERLINE) chunk = underline(chunk)
        if (runAttrs & TextAttributes.INVERSE) chunk = reverse(chunk)
        if (runAttrs & TextAttributes.STRIKETHROUGH) chunk = strikethrough(chunk)
        chunks.push(chunk)
        runText = ""
      }

      for (let c = 0; c < this.cols; c += 1) {
        const cell = row[c]!
        if (
          runText.length > 0 &&
          (cell.fg !== runFg || cell.bg !== runBg || cell.attrs !== runAttrs)
        ) {
          flush()
        }
        runFg = cell.fg
        runBg = cell.bg
        runAttrs = cell.attrs
        runText += cell.ch
      }
      flush()
      return new StyledText(chunks)
    })
  }

  mountToRenderer(renderer: CliRenderer): {
    readonly root: BoxRenderable
    readonly updateFrom: (next: ClaudeInkBuffer) => void
  } {
    const root = new BoxRenderable(renderer, {
      width: this.cols,
      height: this.rows,
      flexDirection: "column",
      backgroundColor: this.palette.canvasBg
    })
    const rowNodes: Array<TextRenderable> = []
    const styledRows = this.toRowStyledTexts()
    for (let r = 0; r < this.rows; r += 1) {
      const node = new TextRenderable(renderer, {
        width: this.cols,
        height: 1,
        wrapMode: "none",
        content: styledRows[r]!
      })
      rowNodes.push(node)
      root.add(node)
    }
    renderer.root.add(root)

    return {
      root,
      updateFrom: (next: ClaudeInkBuffer) => {
        const updated = next.toRowStyledTexts()
        for (let r = 0; r < Math.min(rowNodes.length, updated.length); r += 1) {
          rowNodes[r]!.content = updated[r]!
        }
      }
    }
  }
}
