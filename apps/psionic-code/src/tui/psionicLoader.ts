/**
 * Layer 7 — Psionic Blue crystalline warp-in ASCII loading animations.
 *
 * Inspired by classic sci-fi psionic pylon / warp-field energy:
 * - Multi-line 5-row faceted crystal Pylon warp-in (`PSIONIC_PYLON_FRAMES`) for
 *   onboarding, binary/model downloads, and server boot screens.
 * - Live animated Psionic Conduit progress bar (`renderPsionicConduitBar`) with a
 *   travelling plasma pulse.
 * - Compact 1-row inline warp-field spinner (`renderPsionicInlineSegments`) with
 *   per-character Psionic Blue spectrum shimmer for the fullscreen OpenTUI activity row.
 */

export const PSIONIC_BLUE_SPECTRUM = {
  void: "#1d4ed8",
  sapphire: "#2563eb",
  electric: "#3b82f6",
  cyan: "#38bdf8",
  plasma: "#7dd3fc",
  core: "#e0f2fe"
} as const

export const PSIONIC_PALETTE_STOPS: readonly string[] = [
  PSIONIC_BLUE_SPECTRUM.void,
  PSIONIC_BLUE_SPECTRUM.sapphire,
  PSIONIC_BLUE_SPECTRUM.electric,
  PSIONIC_BLUE_SPECTRUM.cyan,
  PSIONIC_BLUE_SPECTRUM.plasma,
  PSIONIC_BLUE_SPECTRUM.core
]

export const PSIONIC_LOADER_INTERVAL_MS = 90

/**
 * 8-frame, 5-line faceted Psionic Pylon warp-in animation (strictly 29 narrow columns wide).
 * Every row uses strictly 1-column glyphs (zero CJK East Asian Wide brackets) centered on
 * column 14 so status text on the right never jitters horizontally across frames.
 */
export const PSIONIC_PYLON_FRAMES: readonly (readonly [string, string, string, string, string])[] = [
  [
    "         ·   ╱▲╲   ·         ",
    "       ·   ╱ ╱◇╲ ╲   ·       ",
    "      ·   ‹ ⟨─Ψ─⟩ ›   ·      ",
    "       ·   ╲ ╲◇╱ ╱   ·       ",
    "         ·   ╲▼╱   ·         "
  ],
  [
    "        ·  · ╱▲╲ ·  ·        ",
    "      ·  ╱  ╱◈Ψ◈╲  ╲  ·      ",
    "      · ‹« ⟨══╬══⟩ »› ·      ",
    "      ·  ╲  ╲◈Ψ◈╱  ╱  ·      ",
    "        ·  · ╲▼╱ ·  ·        "
  ],
  [
    "       ·  ✦ ╱╱▲╲╲ ✦  ·       ",
    "     · ╱  ╱╱◈✦Ψ✦◈╲╲  ╲ ·     ",
    "     ═‹ «⟨═══◈╬◈═══⟩» ›═     ",
    "     · ╲  ╲╲◈✦Ψ✦◈╱╱  ╱ ·     ",
    "       ·  ✦ ╲╲▼╱╱ ✦  ·       "
  ],
  [
    "     · ✧ ╱ ╱╱▲✦▲╲╲ ╲ ✧ ·     ",
    "   · ╱ ╱ ╱╱◈✧Ψ╬Ψ✧◈╲╲ ╲ ╲ ·   ",
    "   ═«═‹═⟨═══✦◈╬◈✦═══⟩═›═»═   ",
    "   · ╲ ╲ ╲╲◈✧Ψ╬Ψ✧◈╱╱ ╱ ╱ ·   ",
    "     · ✧ ╲ ╲╲▼✦▼╱╱ ╱ ✧ ·     "
  ],
  [
    "       ✧ · ╱╱▲◈▲╲╲ · ✧       ",
    "     ╱ · ╱╱✦◈ΨΨΨ◈✦╲╲ · ╲     ",
    "    ═‹═«⟨════◈╬◈════⟩»═›═    ",
    "     ╲ · ╲╲✦◈ΨΨΨ◈✦╱╱ · ╱     ",
    "       ✧ · ╲╲▼◈▼╱╱ · ✧       "
  ],
  [
    "        · ✦ ╱╱▲╲╲ ✦ ·        ",
    "       · ╱ ╱◈✦Ψ✦◈╲ ╲ ·       ",
    "     ═‹ ‹«⟨═══╬═══⟩»› ›═     ",
    "       · ╲ ╲◈✦Ψ✦◈╱ ╱ ·       ",
    "        · ✦ ╲╲▼╱╱ ✦ ·        "
  ],
  [
    "          ·  ╱▲╲  ·          ",
    "        · ╱ ╱◈Ψ◈╲ ╲ ·        ",
    "       · ‹ ⟨══╬══⟩ › ·       ",
    "        · ╲ ╲◈Ψ◈╱ ╱ ·        ",
    "          ·  ╲▼╱  ·          "
  ],
  [
    "           · ╱▲╲ ·           ",
    "         · ╱ ╱◇╲ ╲ ·         ",
    "        · ‹ ⟨═Ψ═⟩ › ·        ",
    "         · ╲ ╲◇╱ ╱ ·         ",
    "           · ╲▼╱ ·           "
  ]
] as const

/**
 * 8-frame compact single-cell spinner for inline status & composer rows.
 * Strictly 1 terminal column wide on every frame (zero CJK/ambiguous wide glyphs)
 * so the verb text never shifts horizontally and stays locked to the 2-column rail.
 */
export const PSIONIC_INLINE_WARP_FRAMES: readonly string[] = [
  "·",
  "✢",
  "✳",
  "✶",
  "✻",
  "✽",
  "✻",
  "✶"
] as const

export interface PsionicStyledSegment {
  readonly text: string
  readonly color: string
  readonly bold?: boolean | undefined
}

function hexToRgb(hex: string): readonly [number, number, number] {
  const clean = hex.startsWith("#") ? hex.slice(1) : hex
  const r = Number.parseInt(clean.slice(0, 2), 16) || 0
  const g = Number.parseInt(clean.slice(2, 4), 16) || 0
  const b = Number.parseInt(clean.slice(4, 6), 16) || 0
  return [r, g, b] as const
}

export function ansiFgHex(hex: string, text: string, isBold = false): string {
  const [r, g, b] = hexToRgb(hex)
  const prefix = isBold ? `\x1b[1;38;2;${r};${g};${b}m` : `\x1b[38;2;${r};${g};${b}m`
  return `${prefix}${text}\x1b[0m`
}

export function supportsAnsiColor(
  env: NodeJS.ProcessEnv = process.env,
  isTty: boolean = Boolean(process.stdout.isTTY)
): boolean {
  if (!isTty) return false
  if (env["NO_COLOR"] !== undefined && env["NO_COLOR"] !== "") return false
  if (env["TERM"] === "dumb") return false
  return true
}

/**
 * Compute Psionic Blue energy stop for a cell at `(row, col)` during `frameIndex`.
 * Core glyphs (`Ψ`, `╬`, `✦`, `✧`, `◈`, `▲`, `▼`) glow ice-white/plasma; outer arcs
 * ripple outward in electric cyan and deep sapphire.
 */
function colorForPylonCell(
  ch: string,
  row: number,
  col: number,
  width: number,
  frameIndex: number
): { readonly color: string; readonly bold: boolean } {
  if (ch === "Ψ" || ch === "╬") {
    return { color: PSIONIC_BLUE_SPECTRUM.core, bold: true }
  }
  if (ch === "✦" || ch === "✧" || ch === "◈") {
    const pulse = (frameIndex + row + col) % 2 === 0
    return {
      color: pulse ? PSIONIC_BLUE_SPECTRUM.core : PSIONIC_BLUE_SPECTRUM.plasma,
      bold: true
    }
  }
  if (ch === "▲" || ch === "▼" || ch === "◇") {
    return { color: PSIONIC_BLUE_SPECTRUM.plasma, bold: true }
  }
  const centerX = width / 2
  const centerY = 2
  const dist = Math.hypot((col - centerX) * 0.48, (row - centerY) * 1.15)
  const wave = Math.sin(dist * 1.45 - frameIndex * 0.9)
  if (wave > 0.55) return { color: PSIONIC_BLUE_SPECTRUM.plasma, bold: false }
  if (wave > 0.05) return { color: PSIONIC_BLUE_SPECTRUM.cyan, bold: false }
  if (wave > -0.45) return { color: PSIONIC_BLUE_SPECTRUM.electric, bold: false }
  return { color: PSIONIC_BLUE_SPECTRUM.sapphire, bold: false }
}

const ANSI_CSI_RE = /\x1b\[[0-9;?]*[A-Za-z]/g

export function stripAnsi(text: string): string {
  return text.replace(ANSI_CSI_RE, "")
}

/**
 * Truncate an ANSI-styled string to at most `maxCols` visible characters so
 * single-row CLI progress bars and side status lines never wrap onto a second line.
 */
export function truncateAnsi(text: string, maxCols: number): string {
  if (maxCols <= 0) return ""
  if (Array.from(stripAnsi(text)).length <= maxCols) return text
  const target = maxCols > 1 ? maxCols - 1 : maxCols
  let out = ""
  let visible = 0
  let sawAnsi = false
  let i = 0
  while (i < text.length && visible < target) {
    if (text[i] === "\x1b" && text[i + 1] === "[") {
      let j = i + 2
      while (j < text.length && !(text.charCodeAt(j) >= 0x40 && text.charCodeAt(j) <= 0x7e)) {
        j += 1
      }
      if (j < text.length) {
        out += text.slice(i, j + 1)
        sawAnsi = true
        i = j + 1
        continue
      }
    }
    const cp = text.codePointAt(i)!
    const ch = String.fromCodePoint(cp)
    out += ch
    visible += 1
    i += ch.length
  }
  if (maxCols > 1) out += "…"
  if (sawAnsi) out += "\x1b[0m"
  return out
}

export function renderPsionicPylonPlain(frameIndex: number): readonly string[] {
  const idx = ((frameIndex % PSIONIC_PYLON_FRAMES.length) + PSIONIC_PYLON_FRAMES.length) % PSIONIC_PYLON_FRAMES.length
  return PSIONIC_PYLON_FRAMES[idx]!
}

export function renderPsionicPylonAnsi(
  frameIndex: number,
  options: {
    readonly color?: boolean | undefined
    readonly indent?: string | undefined
    readonly statusLines?: readonly string[] | undefined
    readonly maxColumns?: number | undefined
  } = {}
): string {
  const useColor = options.color ?? true
  const indent = options.indent ?? "  "
  const rawLines = renderPsionicPylonPlain(frameIndex)
  const outLines: string[] = []
  const maxStatusCols =
    options.maxColumns !== undefined ? Math.max(0, options.maxColumns - indent.length - 29 - 2) : undefined

  for (let row = 0; row < rawLines.length; row += 1) {
    const line = rawLines[row]!
    const chars = Array.from(line)
    let rendered = indent
    if (!useColor) {
      rendered += line
    } else {
      for (let col = 0; col < chars.length; col += 1) {
        const ch = chars[col]!
        if (ch === " ") {
          rendered += " "
        } else {
          const styled = colorForPylonCell(ch, row, col, chars.length, frameIndex)
          rendered += ansiFgHex(styled.color, ch, styled.bold)
        }
      }
    }
    const sideText = options.statusLines?.[row]
    if (sideText && (maxStatusCols === undefined || maxStatusCols > 0)) {
      const clipped = maxStatusCols !== undefined ? truncateAnsi(sideText, maxStatusCols) : sideText
      rendered += `  ${clipped}`
    }
    outLines.push(rendered)
  }
  return outLines.join("\n")
}

/**
 * Render an animated Psionic Blue energy conduit progress bar:
 * `⟨━━━━━━━━━━▓▒░░░░░░░░░░░░⟩` with a smooth left-to-right plasma surge.
 */
export function renderPsionicConduitBar(
  pct: number,
  frameIndex: number,
  width = 24,
  useColor = true
): string {
  const clamped = Math.max(0, Math.min(100, pct))
  const filled = Math.round((clamped / 100) * width)

  if (!useColor) {
    return `⟨${"━".repeat(filled)}${"·".repeat(width - filled)}⟩`
  }

  // Fixed-period sweep so the plasma wave glides smoothly across the filled span
  // without jumping when `filled` increments.
  const period = width + 6
  const norm = ((frameIndex % period) + period) % period
  const pulsePos = filled > 0 ? norm - 2 : -10

  let body = ansiFgHex(PSIONIC_BLUE_SPECTRUM.cyan, "⟨", true)
  for (let i = 0; i < width; i += 1) {
    if (i < filled) {
      const dist = Math.abs(i - pulsePos)
      if (dist === 0) {
        body += ansiFgHex(PSIONIC_BLUE_SPECTRUM.core, "█", true)
      } else if (dist === 1) {
        body += ansiFgHex(PSIONIC_BLUE_SPECTRUM.plasma, "▓", true)
      } else if (i === filled - 1 && clamped < 100) {
        body += ansiFgHex(PSIONIC_BLUE_SPECTRUM.plasma, "╸", true)
      } else if (i >= filled - 2) {
        body += ansiFgHex(PSIONIC_BLUE_SPECTRUM.cyan, "━", true)
      } else {
        const stop = i % 3 === 0 ? PSIONIC_BLUE_SPECTRUM.electric : PSIONIC_BLUE_SPECTRUM.sapphire
        body += ansiFgHex(stop, "━", false)
      }
    } else {
      body += ansiFgHex(PSIONIC_BLUE_SPECTRUM.void, "·", false)
    }
  }
  body += ansiFgHex(PSIONIC_BLUE_SPECTRUM.cyan, "⟩", true)
  return body
}

/**
 * Build truecolor styled segments for a 1-row Psionic Blue warp-field spinner +
 * shimmering verb (used directly by OpenTUI's `chatApp.ts` activity row).
 */
export function renderPsionicInlineSegments(
  frameIndex: number,
  verb: string,
  hint: string,
  options: {
    readonly monochrome?: boolean | undefined
    readonly accentColor?: string | undefined
    readonly mutedColor?: string | undefined
  } = {}
): readonly PsionicStyledSegment[] {
  const idx =
    ((frameIndex % PSIONIC_INLINE_WARP_FRAMES.length) + PSIONIC_INLINE_WARP_FRAMES.length) %
    PSIONIC_INLINE_WARP_FRAMES.length
  const glyphFrame = PSIONIC_INLINE_WARP_FRAMES[idx]!
  const muted = options.mutedColor ?? "#7a7a88"

  if (options.monochrome) {
    const fgColor = options.accentColor ?? "#ffffff"
    return [
      { text: `${glyphFrame} ${verb}`, color: fgColor },
      { text: hint, color: muted }
    ]
  }

  const segments: PsionicStyledSegment[] = []
  const pulsePalette: readonly string[] = [
    PSIONIC_BLUE_SPECTRUM.sapphire,
    PSIONIC_BLUE_SPECTRUM.electric,
    PSIONIC_BLUE_SPECTRUM.cyan,
    PSIONIC_BLUE_SPECTRUM.plasma,
    PSIONIC_BLUE_SPECTRUM.core,
    PSIONIC_BLUE_SPECTRUM.core,
    PSIONIC_BLUE_SPECTRUM.plasma,
    PSIONIC_BLUE_SPECTRUM.cyan
  ]
  const glyphColor = pulsePalette[idx] ?? PSIONIC_BLUE_SPECTRUM.cyan
  segments.push({ text: glyphFrame, color: glyphColor, bold: idx >= 3 && idx <= 6 })

  segments.push({ text: " ", color: PSIONIC_BLUE_SPECTRUM.cyan })

  // Sweeping plasma shimmer wave across the active verb
  const verbChars = Array.from(verb)
  const shimmerPos = verbChars.length > 0 ? frameIndex % (verbChars.length + 4) : -1
  for (let i = 0; i < verbChars.length; i += 1) {
    const d = Math.abs(i - shimmerPos)
    const color =
      d === 0
        ? PSIONIC_BLUE_SPECTRUM.core
        : d === 1
          ? PSIONIC_BLUE_SPECTRUM.plasma
          : d === 2
            ? PSIONIC_BLUE_SPECTRUM.cyan
            : PSIONIC_BLUE_SPECTRUM.electric
    segments.push({ text: verbChars[i]!, color, bold: d <= 1 })
  }

  if (hint.length > 0) {
    segments.push({ text: hint, color: muted })
  }
  return segments
}

/**
 * Format the compact inline Psionic Blue warp spinner directly to an ANSI string
 * (for CLI commands like `setup` and `models install`).
 */
export function renderPsionicInlineAnsi(
  frameIndex: number,
  verb: string,
  hint = "",
  useColor = true
): string {
  const segs = renderPsionicInlineSegments(frameIndex, verb, hint, {
    monochrome: !useColor
  })
  if (!useColor) {
    return segs.map((s) => s.text).join("")
  }
  return segs.map((s) => ansiFgHex(s.color, s.text, s.bold === true)).join("")
}

/**
 * Live 5-row Psionic Pylon terminal animator for CLI loading phases
 * (auto-hides cursor, wraps rewrites in DEC 2026 BSU/ESU, clamps to terminal width,
 * and cleanly clears or leaves a final status line on stop).
 */
export class PsionicTerminalLoader {
  private timer: ReturnType<typeof setInterval> | undefined
  private frameIndex = 0
  private drawnLines = 0
  private statusLines: readonly string[]
  private statusRenderer:
    | ((frameIndex: number, maxStatusCols: number) => readonly string[])
    | undefined
  private readonly writeOut: (chunk: string) => void
  private readonly color: boolean
  private readonly interactive: boolean
  private readonly useSyncOutput: boolean
  private readonly getColumns: () => number

  constructor(options: {
    readonly statusLines?: readonly string[] | undefined
    readonly statusRenderer?:
      | ((frameIndex: number, maxStatusCols: number) => readonly string[])
      | undefined
    readonly writeOut?: ((chunk: string) => void) | undefined
    readonly color?: boolean | undefined
    readonly interactive?: boolean | undefined
    readonly env?: NodeJS.ProcessEnv | undefined
    readonly columns?: number | undefined
  } = {}) {
    this.statusLines = options.statusLines ?? []
    this.statusRenderer = options.statusRenderer
    this.writeOut = options.writeOut ?? ((chunk: string) => process.stdout.write(chunk))
    this.interactive = options.interactive ?? Boolean(process.stdout.isTTY)
    const env = options.env ?? process.env
    this.color = options.color ?? supportsAnsiColor(env, this.interactive)
    this.useSyncOutput = this.interactive && !env["TMUX"]
    this.getColumns = () => {
      if (options.columns !== undefined && options.columns > 0) return options.columns
      const envCols = Number.parseInt(env["COLUMNS"] ?? "", 10)
      return process.stdout.columns || (Number.isFinite(envCols) && envCols > 0 ? envCols : 80)
    }
  }

  setStatusLines(lines: readonly string[]): void {
    this.statusLines = lines
    this.statusRenderer = undefined
    if (this.timer && this.interactive) {
      this.paint()
    }
  }

  setStatusRenderer(
    renderer: ((frameIndex: number, maxStatusCols: number) => readonly string[]) | undefined
  ): void {
    this.statusRenderer = renderer
    if (this.timer && this.interactive) {
      this.paint()
    }
  }

  refresh(): void {
    if (this.timer && this.interactive) {
      this.paint()
    }
  }

  start(): void {
    if (!this.interactive) {
      const lines = this.statusRenderer ? this.statusRenderer(2, 60) : this.statusLines
      this.writeOut(`${renderPsionicPylonAnsi(2, { color: false, statusLines: lines })}\n`)
      return
    }
    this.writeOut("\x1b[?25l")
    this.paint()
    this.timer = setInterval(() => {
      this.frameIndex += 1
      this.paint()
    }, PSIONIC_LOADER_INTERVAL_MS)
  }

  private paint(): void {
    const maxCols = Math.max(40, this.getColumns() - 1)
    const maxStatusCols = Math.max(12, maxCols - 33)
    const statusLines = this.statusRenderer
      ? this.statusRenderer(this.frameIndex, maxStatusCols)
      : this.statusLines
    const block = renderPsionicPylonAnsi(this.frameIndex, {
      color: this.color,
      statusLines,
      maxColumns: maxCols
    })
    const lines = block.split("\n")
    const moveUp = this.drawnLines > 0 ? `\x1b[${this.drawnLines}A\r` : "\r"
    const body = `${lines.map((l) => `${l}\x1b[K`).join("\n")}\n`
    this.drawnLines = lines.length
    if (this.useSyncOutput) {
      this.writeOut(`\x1b[?2026h${moveUp}${body}\x1b[?2026l`)
    } else {
      this.writeOut(`${moveUp}${body}`)
    }
  }

  stop(finalMessage?: string, options?: { readonly clear?: boolean | undefined }): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = undefined
    }
    if (this.interactive) {
      let out = ""
      if (options?.clear && this.drawnLines > 0) {
        const up = `\x1b[${this.drawnLines}A\r`
        const blanks = Array.from({ length: this.drawnLines }, () => "\x1b[2K").join("\n")
        out += `${up}${blanks}\r\x1b[${this.drawnLines - 1}A\r`
        this.drawnLines = 0
      }
      out += "\x1b[?25h"
      if (finalMessage) {
        out += `${finalMessage}\n`
      }
      if (this.useSyncOutput) {
        this.writeOut(`\x1b[?2026h${out}\x1b[?2026l`)
      } else {
        this.writeOut(out)
      }
      return
    }
    if (finalMessage) {
      this.writeOut(`${finalMessage}\n`)
    }
  }
}
