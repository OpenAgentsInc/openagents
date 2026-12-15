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
 * 8-frame, 5-line faceted Psionic Pylon warp-in animation (29 columns wide).
 * Each frame pulses concentric crystalline field rings and diagonal energy arcs
 * around the central `Ψ` core.
 */
export const PSIONIC_PYLON_FRAMES: readonly (readonly [string, string, string, string, string])[] = [
  [
    "            ·   ╱▲╲   ·      ",
    "          ·   ╱ ╱◇╲ ╲   ·    ",
    "        ·   ‹ 《─Ψ─》 ›   ·  ",
    "          ·   ╲ ╲◇╱ ╱   ·    ",
    "            ·   ╲▼╱   ·      "
  ],
  [
    "          ·   · ╱▲╲ ·   ·    ",
    "        ·   ╱  ╱◈Ψ◈╲  ╲   ·  ",
    "       ·  ‹« 《══╬══》 »›  · ",
    "        ·   ╲  ╲◈Ψ◈╱  ╱   ·  ",
    "          ·   · ╲▼╱ ·   ·    "
  ],
  [
    "        ·   ✦  ╱╱▲╲╲  ✦   ·  ",
    "      ·  ╱   ╱╱◈✦Ψ✦◈╲╲   ╲  ·",
    "     ═〈  «《═══◈╬◈═══》»  〉═",
    "      ·  ╲   ╲╲◈✦Ψ✦◈╱╱   ╱  ·",
    "        ·   ✦  ╲╲▼╱╱  ✦   ·  "
  ],
  [
    "      ·  ✧ ╱  ╱╱▲✦▲╲╲  ╲ ✧  ·",
    "    ·  ╱  ╱ ╱╱◈✧Ψ╬Ψ✧◈╲╲ ╲  ╲·",
    "   ═《══〈═《═══✦◈╬◈✦═══》═〉══》═",
    "    ·  ╲  ╲ ╲╲◈✧Ψ╬Ψ✧◈╱╱ ╱  ╱·",
    "      ·  ✧ ╲  ╲╲▼✦▼╱╱  ╱ ✧  ·"
  ],
  [
    "        ✧  ·  ╱╱▲◈▲╲╲  ·  ✧  ",
    "      ╱  ·  ╱╱✦◈ΨΨΨ◈✦╲╲  ·  ╲",
    "    ═〈═ «《════◈Ψ╬Ψ◈════》» ═〉═",
    "      ╲  ·  ╲╲✦◈ΨΨΨ◈✦╱╱  ·  ╱",
    "        ✧  ·  ╲╲▼◈▼╱╱  ·  ✧  "
  ],
  [
    "          · ✦  ╱╱▲╲╲  ✦ ·    ",
    "        ·  ╱  ╱◈✦Ψ✦◈╲  ╲  ·  ",
    "      ═〈  ‹«《═══╬═══》»›  〉═ ",
    "        ·  ╲  ╲◈✦Ψ✦◈╱  ╱  ·  ",
    "          · ✦  ╲╲▼╱╱  ✦ ·    "
  ],
  [
    "            ·  ╱▲╲  ·        ",
    "          ·  ╱ ╱◈Ψ◈╲ ╲  ·    ",
    "        · ‹  《══╬══》  › ·   ",
    "          ·  ╲ ╲◈Ψ◈╱ ╱  ·    ",
    "            ·  ╲▼╱  ·        "
  ],
  [
    "             · ╱▲╲ ·         ",
    "           ·  ╱ ╱◇╲ ╲  ·     ",
    "         ·  ‹ 《═Ψ═》 ›  ·   ",
    "           ·  ╲ ╲◇╱ ╱  ·     ",
    "             · ╲▼╱ ·         "
  ]
] as const

/**
 * 8-frame compact single-line warp-field spinner for inline status & composer rows.
 */
export const PSIONIC_INLINE_WARP_FRAMES: readonly string[] = [
  "·‹◇Ψ◇›·",
  "‹«◈Ψ◈»›",
  "«═✦Ψ✦═»",
  "═《✧Ψ✧》═",
  "«═◈Ψ◈═»",
  "‹«✦Ψ✦»›",
  "·‹◈Ψ◈›·",
  " ·◇Ψ◇· "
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
  } = {}
): string {
  const useColor = options.color ?? true
  const indent = options.indent ?? "  "
  const rawLines = renderPsionicPylonPlain(frameIndex)
  const outLines: string[] = []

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
    if (sideText) {
      rendered += `  ${sideText}`
    }
    outLines.push(rendered)
  }
  return outLines.join("\n")
}

/**
 * Render an animated Psionic Blue energy conduit progress bar:
 * `⟨━━━━━━━━━━▓▒░░░░░░░░░░░░⟩` with a travelling plasma surge.
 */
export function renderPsionicConduitBar(
  pct: number,
  frameIndex: number,
  width = 28,
  useColor = true
): string {
  const clamped = Math.max(0, Math.min(100, pct))
  const filled = Math.round((clamped / 100) * width)
  const pulsePos = filled > 0 ? frameIndex % Math.max(1, filled) : -1

  if (!useColor) {
    return `⟨${"━".repeat(filled)}${"·".repeat(width - filled)}⟩`
  }

  let body = ansiFgHex(PSIONIC_BLUE_SPECTRUM.cyan, "⟨", true)
  for (let i = 0; i < width; i += 1) {
    if (i < filled) {
      const dist = Math.abs(i - pulsePos)
      if (dist === 0) {
        body += ansiFgHex(PSIONIC_BLUE_SPECTRUM.core, "█", true)
      } else if (dist === 1) {
        body += ansiFgHex(PSIONIC_BLUE_SPECTRUM.plasma, "▓", true)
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
  const glyphChars = Array.from(glyphFrame)
  for (let i = 0; i < glyphChars.length; i += 1) {
    const ch = glyphChars[i]!
    const centerDist = Math.abs(i - (glyphChars.length - 1) / 2)
    let color: string = PSIONIC_BLUE_SPECTRUM.sapphire
    let bold = false
    if (ch === "Ψ") {
      color = PSIONIC_BLUE_SPECTRUM.core
      bold = true
    } else if (centerDist <= 1.2) {
      color = frameIndex % 2 === 0 ? PSIONIC_BLUE_SPECTRUM.plasma : PSIONIC_BLUE_SPECTRUM.cyan
      bold = true
    } else if (centerDist <= 2.2) {
      color = PSIONIC_BLUE_SPECTRUM.cyan
    } else {
      color = PSIONIC_BLUE_SPECTRUM.electric
    }
    segments.push({ text: ch, color, bold })
  }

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
 * (auto-hides cursor, rewrites in place cleanly, and restores cursor on stop).
 */
export class PsionicTerminalLoader {
  private timer: ReturnType<typeof setInterval> | undefined
  private frameIndex = 0
  private drawnLines = 0
  private statusLines: readonly string[]
  private readonly writeOut: (chunk: string) => void
  private readonly color: boolean
  private readonly interactive: boolean

  constructor(options: {
    readonly statusLines?: readonly string[] | undefined
    readonly writeOut?: ((chunk: string) => void) | undefined
    readonly color?: boolean | undefined
    readonly interactive?: boolean | undefined
  } = {}) {
    this.statusLines = options.statusLines ?? []
    this.writeOut = options.writeOut ?? ((chunk: string) => process.stdout.write(chunk))
    this.interactive = options.interactive ?? Boolean(process.stdout.isTTY)
    this.color = options.color ?? supportsAnsiColor(process.env, this.interactive)
  }

  setStatusLines(lines: readonly string[]): void {
    this.statusLines = lines
    if (this.timer && this.interactive) {
      this.paint()
    }
  }

  start(): void {
    if (!this.interactive) {
      this.writeOut(`${renderPsionicPylonAnsi(2, { color: false, statusLines: this.statusLines })}\n`)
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
    if (this.drawnLines > 0) {
      this.writeOut(`\x1b[${this.drawnLines}A\r`)
    }
    const block = renderPsionicPylonAnsi(this.frameIndex, {
      color: this.color,
      statusLines: this.statusLines
    })
    const lines = block.split("\n")
    this.drawnLines = lines.length
    this.writeOut(`${lines.map((l) => `${l}\x1b[K`).join("\n")}\n`)
  }

  stop(finalMessage?: string): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = undefined
    }
    if (this.interactive) {
      this.writeOut("\x1b[?25h")
    }
    if (finalMessage) {
      this.writeOut(`${finalMessage}\n`)
    }
  }
}
