/**
 * Pure, zero-dependency ANSI SGR parser and terminal-escape sanitizer for
 * untrusted tool output (GB-05 / #14861).
 *
 * Security model:
 * - Parses ONLY valid 7-bit CSI SGR sequences (`ESC [ <0-9;:>* m`).
 * - Strictly strips all non-SGR CSI (`ESC [` and 8-bit `0x9B`), OSC (`ESC ]` / `0x9D`),
 *   DCS (`ESC P` / `0x90`), APC (`ESC _` / `0x9F`), PM (`ESC ^` / `0x9E`),
 *   SOS (`ESC X` / `0x98`), 2-byte/nF ESC sequences, truncated trailing escapes
 *   across chunk boundaries, and all raw C0 (`0x00-0x1F`, `0x7F`) & C1 (`0x80-0x9F`)
 *   control bytes except `\t` (expanded to `tabWidth` spaces).
 * - Guarantees ZERO `\x1b`, C0, or C1 bytes can ever survive in returned `span.text`
 *   or rendered `StyledText` chunks.
 */
import {
  StyledText,
  bg,
  bold,
  dim,
  fg,
  italic,
  reverse,
  strikethrough,
  underline,
  type TextChunk
} from "@opentui/core"
import type { PsionicThemeTokens } from "../theme.ts"

export interface AnsiStyledSpan {
  readonly text: string
  readonly fg?: string | undefined
  readonly bg?: string | undefined
  readonly bold?: boolean | undefined
  readonly dim?: boolean | undefined
  readonly italic?: boolean | undefined
  readonly underline?: boolean | undefined
  readonly inverse?: boolean | undefined
  readonly strikethrough?: boolean | undefined
}

export interface ParseAnsiSgrOptions {
  readonly mono?: boolean | undefined
  readonly tabWidth?: number | undefined
  readonly stripBg?: boolean | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
}

const DEFAULT_TAB_WIDTH = 4

/**
 * Theme-legible 16-color foreground palette for dark (`#000000`) grounds.
 * Every entry maintains >= 4.5:1 WCAG AA contrast against pure `#000000`.
 */
const DARK_FG_ANSI_16: readonly string[] = [
  "#767684", // 0 black (legible slate on #000000)
  "#f87171", // 1 red
  "#4ade80", // 2 green
  "#fbbf24", // 3 yellow
  "#60a5fa", // 4 blue
  "#c084fc", // 5 magenta
  "#22d3ee", // 6 cyan
  "#e4e4e7", // 7 white
  "#8e8e9c", // 8 brightBlack
  "#fca5a5", // 9 brightRed
  "#86efac", // 10 brightGreen
  "#fde047", // 11 brightYellow
  "#93c5fd", // 12 brightBlue
  "#d8b4fe", // 13 brightMagenta
  "#67e8f9", // 14 brightCyan
  "#ffffff"  // 15 brightWhite
]

/**
 * Theme-legible 16-color background palette for dark (`#000000`) grounds.
 */
const DARK_BG_ANSI_16: readonly string[] = [
  "#18181f", // 0 black
  "#7f1d1d", // 1 red
  "#14532d", // 2 green
  "#713f12", // 3 yellow
  "#1e3a8a", // 4 blue
  "#581c87", // 5 magenta
  "#164e63", // 6 cyan
  "#d4d4d8", // 7 white
  "#3f3f46", // 8 brightBlack
  "#dc2626", // 9 brightRed
  "#16a34a", // 10 brightGreen
  "#ca8a04", // 11 brightYellow
  "#2563eb", // 12 brightBlue
  "#9333ea", // 13 brightMagenta
  "#0891b2", // 14 brightCyan
  "#f4f4f5"  // 15 brightWhite
]

/**
 * Theme-legible 16-color foreground palette for light (`#fafafa`) grounds.
 * Every entry maintains >= 4.5:1 WCAG AA contrast against `#fafafa`.
 */
const LIGHT_FG_ANSI_16: readonly string[] = [
  "#18181b", // 0 black
  "#dc2626", // 1 red
  "#15803d", // 2 green
  "#a16207", // 3 yellow (legible deep ochre on #fafafa)
  "#2563eb", // 4 blue
  "#9333ea", // 5 magenta
  "#0e7490", // 6 cyan
  "#52525b", // 7 white (legible dark slate on #fafafa)
  "#6b6b78", // 8 brightBlack
  "#b91c1c", // 9 brightRed
  "#047857", // 10 brightGreen
  "#854d0e", // 11 brightYellow
  "#1d4ed8", // 12 brightBlue
  "#7e22ce", // 13 brightMagenta
  "#0369a1", // 14 brightCyan
  "#3f3f4a"  // 15 brightWhite
]

/**
 * Theme-legible 16-color background palette for light (`#fafafa`) grounds.
 */
const LIGHT_BG_ANSI_16: readonly string[] = [
  "#27272a", // 0 black
  "#fecaca", // 1 red
  "#bbf7d0", // 2 green
  "#fef08a", // 3 yellow
  "#bfdbfe", // 4 blue
  "#e9d5ff", // 5 magenta
  "#a5f3fc", // 6 cyan
  "#e4e4e7", // 7 white
  "#52525b", // 8 brightBlack
  "#f87171", // 9 brightRed
  "#4ade80", // 10 brightGreen
  "#fde047", // 11 brightYellow
  "#60a5fa", // 12 brightBlue
  "#c084fc", // 13 brightMagenta
  "#22d3ee", // 14 brightCyan
  "#f4f4f5"  // 15 brightWhite
]

const XTERM_CUBE_LEVELS: readonly number[] = [0x00, 0x5f, 0x87, 0xaf, 0xd7, 0xff]

interface MutableSgrState {
  fg: string | undefined
  bg: string | undefined
  bold: boolean
  dim: boolean
  italic: boolean
  underline: boolean
  inverse: boolean
  strikethrough: boolean
}

function createInitialSgrState(): MutableSgrState {
  return {
    fg: undefined,
    bg: undefined,
    bold: false,
    dim: false,
    italic: false,
    underline: false,
    inverse: false,
    strikethrough: false
  }
}

function resetSgrState(state: MutableSgrState): void {
  state.fg = undefined
  state.bg = undefined
  state.bold = false
  state.dim = false
  state.italic = false
  state.underline = false
  state.inverse = false
  state.strikethrough = false
}

function parseHexRgb(hex: string): readonly [number, number, number] | undefined {
  const trimmed = hex.trim()
  const six = /^#([0-9a-fA-F]{6})$/.exec(trimmed)
  if (six?.[1] !== undefined) {
    const num = Number.parseInt(six[1], 16)
    return [(num >> 16) & 0xff, (num >> 8) & 0xff, num & 0xff]
  }
  const three = /^#([0-9a-fA-F]{3})$/.exec(trimmed)
  if (three?.[1] !== undefined) {
    const h = three[1]
    return [
      Number.parseInt(h[0]! + h[0]!, 16),
      Number.parseInt(h[1]! + h[1]!, 16),
      Number.parseInt(h[2]! + h[2]!, 16)
    ]
  }
  return undefined
}

function isLightThemeInline(theme: PsionicThemeTokens): boolean {
  const rgb = parseHexRgb(theme.surface.ground)
  if (!rgb) return false
  return (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255 >= 0.5
}

function isGrayHex(hex: string): boolean {
  const rgb = parseHexRgb(hex)
  if (!rgb) return false
  return Math.max(rgb[0], rgb[1], rgb[2]) - Math.min(rgb[0], rgb[1], rgb[2]) <= 4
}

function isMonoThemeInline(theme: PsionicThemeTokens): boolean {
  return isGrayHex(theme.feedback.success) && isGrayHex(theme.feedback.error)
}

function resolveMonoMode(theme: PsionicThemeTokens, options?: ParseAnsiSgrOptions): boolean {
  if (options?.mono === true) return true
  if (options?.mono === false) return false
  if (isMonoThemeInline(theme)) return true
  const env = options?.env ?? (typeof process !== "undefined" ? process.env : undefined)
  return Boolean(env?.NO_COLOR)
}

function resolveTabWidth(tabWidth: number | undefined): number {
  if (tabWidth === undefined || !Number.isFinite(tabWidth)) return DEFAULT_TAB_WIDTH
  return Math.max(0, Math.floor(tabWidth))
}

function clampByte(n: number): number {
  if (!Number.isFinite(n) || n <= 0) return 0
  if (n >= 255) return 255
  return Math.floor(n)
}

function rgbToHex(r: number, g: number, b: number): string {
  const rh = clampByte(r).toString(16).padStart(2, "0")
  const gh = clampByte(g).toString(16).padStart(2, "0")
  const bh = clampByte(b).toString(16).padStart(2, "0")
  return `#${rh}${gh}${bh}`
}

function xterm256ToHex(index: number, isLight: boolean, isBg: boolean): string | undefined {
  if (!Number.isInteger(index) || index < 0 || index > 255) return undefined
  if (index < 16) {
    const palette = isBg
      ? (isLight ? LIGHT_BG_ANSI_16 : DARK_BG_ANSI_16)
      : (isLight ? LIGHT_FG_ANSI_16 : DARK_FG_ANSI_16)
    return palette[index]
  }
  if (index < 232) {
    const n = index - 16
    const r = XTERM_CUBE_LEVELS[Math.floor(n / 36)]!
    const g = XTERM_CUBE_LEVELS[Math.floor((n % 36) / 6)]!
    const b = XTERM_CUBE_LEVELS[n % 6]!
    return rgbToHex(r, g, b)
  }
  const gray = 8 + (index - 232) * 10
  return rgbToHex(gray, gray, gray)
}

function parseNonNegativeInt(raw: string | undefined): number | undefined {
  if (raw === undefined || raw.length === 0) return undefined
  let acc = 0
  for (let i = 0; i < raw.length; i += 1) {
    const c = raw.charCodeAt(i)
    if (c < 0x30 || c > 0x39) return undefined
    acc = acc * 10 + (c - 0x30)
    if (acc > 1_000_000) acc = 1_000_000
  }
  return acc
}

function applySimpleSgrCode(
  code: number,
  state: MutableSgrState,
  fgPalette: readonly string[],
  bgPalette: readonly string[]
): void {
  if (code === 0) {
    resetSgrState(state)
    return
  }
  if (code === 1) {
    state.bold = true
    return
  }
  if (code === 2) {
    state.dim = true
    return
  }
  if (code === 3) {
    state.italic = true
    return
  }
  if (code === 4) {
    state.underline = true
    return
  }
  if (code === 7) {
    state.inverse = true
    return
  }
  if (code === 9) {
    state.strikethrough = true
    return
  }
  if (code === 22) {
    state.bold = false
    state.dim = false
    return
  }
  if (code === 23) {
    state.italic = false
    return
  }
  if (code === 24) {
    state.underline = false
    return
  }
  if (code === 27) {
    state.inverse = false
    return
  }
  if (code === 29) {
    state.strikethrough = false
    return
  }
  if (code >= 30 && code <= 37) {
    state.fg = fgPalette[code - 30]
    return
  }
  if (code === 39) {
    state.fg = undefined
    return
  }
  if (code >= 40 && code <= 47) {
    state.bg = bgPalette[code - 40]
    return
  }
  if (code === 49) {
    state.bg = undefined
    return
  }
  if (code >= 90 && code <= 97) {
    state.fg = fgPalette[8 + (code - 90)]
    return
  }
  if (code >= 100 && code <= 107) {
    state.bg = bgPalette[8 + (code - 100)]
  }
}

function applyColonSgrToken(
  token: string,
  state: MutableSgrState,
  isLight: boolean,
  fgPalette: readonly string[],
  bgPalette: readonly string[]
): void {
  const parts = token.split(":")
  const code = parseNonNegativeInt(parts[0])
  if (code === undefined) return

  if (code === 38 || code === 48) {
    const isBg = code === 48
    const mode = parseNonNegativeInt(parts[1])
    if (mode === 5 && parts.length >= 3) {
      const idx = parseNonNegativeInt(parts[2])
      if (idx !== undefined) {
        const hex = xterm256ToHex(idx, isLight, isBg)
        if (hex !== undefined) {
          if (isBg) state.bg = hex
          else state.fg = hex
        }
      }
      return
    }
    if (mode === 2) {
      // ITU T.416 form `38:2:<colorspace>:r:g:b` (including empty colorspace `38:2::r:g:b`)
      // and short colon form `38:2:r:g:b`.
      let r: number | undefined
      let g: number | undefined
      let b: number | undefined
      if (parts.length >= 6) {
        r = parseNonNegativeInt(parts[3])
        g = parseNonNegativeInt(parts[4])
        b = parseNonNegativeInt(parts[5])
      } else if (parts.length === 5) {
        r = parseNonNegativeInt(parts[2])
        g = parseNonNegativeInt(parts[3])
        b = parseNonNegativeInt(parts[4])
      }
      if (r !== undefined && g !== undefined && b !== undefined) {
        const hex = rgbToHex(r, g, b)
        if (isBg) state.bg = hex
        else state.fg = hex
      }
    }
    return
  }

  if (code === 4) {
    const style = parseNonNegativeInt(parts[1])
    state.underline = style !== 0
    return
  }

  applySimpleSgrCode(code, state, fgPalette, bgPalette)
}

function applySgrParams(params: string, state: MutableSgrState, isLight: boolean): void {
  if (params.length === 0) {
    resetSgrState(state)
    return
  }
  const fgPalette = isLight ? LIGHT_FG_ANSI_16 : DARK_FG_ANSI_16
  const bgPalette = isLight ? LIGHT_BG_ANSI_16 : DARK_BG_ANSI_16
  const tokens = params.split(";")

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!
    if (token.length === 0) {
      resetSgrState(state)
      continue
    }
    if (token.includes(":")) {
      applyColonSgrToken(token, state, isLight, fgPalette, bgPalette)
      continue
    }
    const code = parseNonNegativeInt(token)
    if (code === undefined) continue

    if (code === 38 || code === 48) {
      const isBg = code === 48
      const mode = parseNonNegativeInt(tokens[i + 1])
      if (mode === 5) {
        if (i + 2 < tokens.length) {
          const idx = parseNonNegativeInt(tokens[i + 2])
          if (idx !== undefined) {
            const hex = xterm256ToHex(idx, isLight, isBg)
            if (hex !== undefined) {
              if (isBg) state.bg = hex
              else state.fg = hex
            }
          }
          i += 2
        } else {
          i = tokens.length - 1
        }
        continue
      }
      if (mode === 2) {
        if (i + 4 < tokens.length) {
          const r = parseNonNegativeInt(tokens[i + 2])
          const g = parseNonNegativeInt(tokens[i + 3])
          const b = parseNonNegativeInt(tokens[i + 4])
          if (r !== undefined && g !== undefined && b !== undefined) {
            const hex = rgbToHex(r, g, b)
            if (isBg) state.bg = hex
            else state.fg = hex
          }
          i += 4
        } else {
          i = tokens.length - 1
        }
        continue
      }
      continue
    }

    applySimpleSgrCode(code, state, fgPalette, bgPalette)
  }
}

/**
 * Consumes an OSC (`ESC ]` / `0x9D`), DCS (`ESC P` / `0x90`), APC (`ESC _` / `0x9F`),
 * PM (`ESC ^` / `0x9E`), or SOS (`ESC X` / `0x98`) string payload until ST (`ESC \` / `0x9C`),
 * BEL (`0x07`, for OSC), another `ESC` introducer, or EOF.
 */
function skipStringSequence(input: string, startIndex: number, allowBelTerminator: boolean): number {
  const len = input.length
  let j = startIndex
  while (j < len) {
    const c = input.charCodeAt(j)
    if (allowBelTerminator && c === 0x07) {
      return j + 1
    }
    if (c === 0x9c) {
      return j + 1
    }
    if (c === 0x1b) {
      if (j + 1 >= len) {
        return len
      }
      if (input.charCodeAt(j + 1) === 0x5c) {
        return j + 2
      }
      // Unterminated string interrupted by a new ESC sequence: stop before ESC so
      // the outer scanner handles the new sequence without leaking any escape bytes.
      return j
    }
    j += 1
  }
  return len
}

interface CsiScanResult {
  readonly nextIndex: number
  readonly sgrParams: string | undefined
}

/**
 * Scans a CSI sequence starting right after its introducer (`ESC [` or `0x9B`).
 * Returns `sgrParams` ONLY for valid 7-bit SGR sequences (`ESC [ <0-9;:>* m`)
 * with zero intermediate bytes and no private parameter prefixes.
 */
function scanCsiSequence(input: string, paramStart: number, is7Bit: boolean): CsiScanResult {
  const len = input.length
  let j = paramStart
  let sgrCharsOnly = is7Bit
  let malformed = false

  // Parameter bytes: 0x30-0x3F
  while (j < len) {
    const c = input.charCodeAt(j)
    if (c >= 0x30 && c <= 0x3f) {
      if (sgrCharsOnly && !((c >= 0x30 && c <= 0x39) || c === 0x3b || c === 0x3a)) {
        sgrCharsOnly = false
      }
      j += 1
      continue
    }
    break
  }
  const paramEnd = j

  // Intermediate bytes: 0x20-0x2F
  while (j < len) {
    const c = input.charCodeAt(j)
    if (c >= 0x20 && c <= 0x2f) {
      j += 1
      continue
    }
    break
  }
  const interEnd = j

  // ECMA-48 CSI_IGNORE: parameter bytes (0x30-0x3F) after intermediate bytes
  // (e.g. `\x1b[38;2;-1;300;0m`) or DEL (0x7F) inside CSI transition to
  // CSI_IGNORE, consuming remaining 0x20-0x3F / 0x7F bytes through the final
  // byte (0x40-0x7E) without leaking malformed parameter tails into text.
  if (j < len) {
    const peek = input.charCodeAt(j)
    if ((peek >= 0x20 && peek <= 0x3f) || peek === 0x7f) {
      malformed = true
      while (j < len) {
        const c = input.charCodeAt(j)
        if ((c >= 0x20 && c <= 0x3f) || c === 0x7f) {
          j += 1
          continue
        }
        break
      }
    }
  }

  if (j >= len) {
    // Truncated CSI at end of chunk/line: discard completely.
    return { nextIndex: len, sgrParams: undefined }
  }

  const finalByte = input.charCodeAt(j)
  if (finalByte >= 0x40 && finalByte <= 0x7e) {
    const isSgr = !malformed && sgrCharsOnly && interEnd === paramEnd && finalByte === 0x6d
    return {
      nextIndex: j + 1,
      sgrParams: isSgr ? input.slice(paramStart, paramEnd) : undefined
    }
  }

  // Interrupted by another ESC: let outer scanner process the new ESC.
  if (finalByte === 0x1b) {
    return { nextIndex: j, sgrParams: undefined }
  }
  // CAN / SUB explicitly cancels CSI.
  if (finalByte === 0x18 || finalByte === 0x1a) {
    return { nextIndex: j + 1, sgrParams: undefined }
  }
  // Unexpected non-CSI byte: discard the malformed CSI prefix before `j`.
  return { nextIndex: j, sgrParams: undefined }
}

/**
 * Scans a 7-bit ESC sequence starting at `escIndex` (`input.charCodeAt(escIndex) === 0x1b`).
 */
function scanEscSequence(input: string, escIndex: number): CsiScanResult {
  const len = input.length
  const next = escIndex + 1
  if (next >= len) {
    // Trailing bare ESC at chunk boundary.
    return { nextIndex: len, sgrParams: undefined }
  }

  const introducer = input.charCodeAt(next)
  if (introducer === 0x5b) {
    // CSI: ESC [
    return scanCsiSequence(input, next + 1, true)
  }
  if (introducer === 0x5d) {
    // OSC: ESC ] ... (BEL | ST | EOF)
    return { nextIndex: skipStringSequence(input, next + 1, true), sgrParams: undefined }
  }
  if (
    introducer === 0x50 || // DCS: ESC P
    introducer === 0x5f || // APC: ESC _
    introducer === 0x5e || // PM:  ESC ^
    introducer === 0x58    // SOS: ESC X
  ) {
    return { nextIndex: skipStringSequence(input, next + 1, false), sgrParams: undefined }
  }

  // nF ESC sequence: ESC <intermediates 0x20-0x2F>+ <final 0x30-0x7E>
  if (introducer >= 0x20 && introducer <= 0x2f) {
    let j = next + 1
    while (j < len) {
      const c = input.charCodeAt(j)
      if (c >= 0x20 && c <= 0x2f) {
        j += 1
        continue
      }
      if (c >= 0x30 && c <= 0x7e) {
        return { nextIndex: j + 1, sgrParams: undefined }
      }
      if (c === 0x1b) {
        return { nextIndex: j, sgrParams: undefined }
      }
      return { nextIndex: j, sgrParams: undefined }
    }
    return { nextIndex: len, sgrParams: undefined }
  }

  // Standard 2-byte ESC sequence (Fp/Fe/Fs: 0x30-0x7E).
  if (introducer >= 0x30 && introducer <= 0x7e) {
    return { nextIndex: next + 1, sgrParams: undefined }
  }

  // ESC followed by another ESC: consume the first ESC, let outer loop handle the next.
  if (introducer === 0x1b) {
    return { nextIndex: next, sgrParams: undefined }
  }

  // ESC followed by control/non-ASCII byte: drop ESC, let outer loop sanitize next byte.
  return { nextIndex: next, sgrParams: undefined }
}

/**
 * Scans an 8-bit C1 control byte (`0x80-0x9F`) starting at `index`.
 */
function skipC1Control(input: string, index: number): number {
  const code = input.charCodeAt(index)
  if (code === 0x9b) {
    // 8-bit CSI
    return scanCsiSequence(input, index + 1, false).nextIndex
  }
  if (code === 0x9d) {
    // 8-bit OSC
    return skipStringSequence(input, index + 1, true)
  }
  if (code === 0x90 || code === 0x98 || code === 0x9e || code === 0x9f) {
    // 8-bit DCS / SOS / PM / APC
    return skipStringSequence(input, index + 1, false)
  }
  return index + 1
}

function sameSpanStyle(a: AnsiStyledSpan, b: MutableSgrState, effectiveBg: string | undefined): boolean {
  return (
    a.fg === b.fg &&
    a.bg === effectiveBg &&
    Boolean(a.bold) === b.bold &&
    Boolean(a.dim) === b.dim &&
    Boolean(a.italic) === b.italic &&
    Boolean(a.underline) === b.underline &&
    Boolean(a.inverse) === b.inverse &&
    Boolean(a.strikethrough) === b.strikethrough
  )
}

function buildSpan(text: string, state: MutableSgrState, stripBg: boolean): AnsiStyledSpan {
  const effectiveBg = stripBg ? undefined : state.bg
  return {
    text,
    ...(state.fg !== undefined ? { fg: state.fg } : {}),
    ...(effectiveBg !== undefined ? { bg: effectiveBg } : {}),
    ...(state.bold ? { bold: true } : {}),
    ...(state.dim ? { dim: true } : {}),
    ...(state.italic ? { italic: true } : {}),
    ...(state.underline ? { underline: true } : {}),
    ...(state.inverse ? { inverse: true } : {}),
    ...(state.strikethrough ? { strikethrough: true } : {})
  }
}

/**
 * Returns `true` when `input` contains a 7-bit `ESC` (`0x1B`) or an 8-bit C1
 * escape introducer (`0x90`, `0x98`, `0x9B`–`0x9F`).
 */
export function hasAnsiEscape(input: string): boolean {
  for (let i = 0; i < input.length; i += 1) {
    const c = input.charCodeAt(i)
    if (c === 0x1b || c === 0x90 || c === 0x98 || (c >= 0x9b && c <= 0x9f)) {
      return true
    }
  }
  return false
}

/**
 * Strips all ANSI escape sequences (CSI, OSC, DCS, APC, PM, SOS, 2-byte/nF ESC,
 * truncated chunk-boundary escapes) and all raw C0 (`0x00-0x1F`, `0x7F`) & C1
 * (`0x80-0x9F`) control characters, expanding `\t` to `tabWidth` spaces (default 4).
 */
export function stripUnsafeAnsi(input: string, tabWidth?: number): string {
  const tabSpaces = " ".repeat(resolveTabWidth(tabWidth))
  const len = input.length
  let out = ""
  let plainStart = 0
  let i = 0

  while (i < len) {
    const c = input.charCodeAt(i)
    if (c >= 0x20 && c !== 0x7f && (c < 0x80 || c > 0x9f)) {
      i += 1
      continue
    }

    if (i > plainStart) {
      out += input.slice(plainStart, i)
    }

    if (c === 0x09) {
      out += tabSpaces
      i += 1
    } else if (c === 0x1b) {
      i = scanEscSequence(input, i).nextIndex
    } else if (c >= 0x80 && c <= 0x9f) {
      i = skipC1Control(input, i)
    } else {
      // Strip raw C0 (0x00-0x1F except \t) and DEL (0x7F).
      i += 1
    }
    plainStart = i
  }

  if (plainStart < len) {
    out += input.slice(plainStart, len)
  }
  return out
}

/**
 * Parses a line containing ANSI SGR sequences into sanitized `AnsiStyledSpan` entries.
 * Non-SGR CSI, OSC, DCS, APC, PM, SOS, 2-byte ESC, truncated trailing escapes, and
 * raw C0/C1 control bytes are strictly stripped; `\t` expands to `tabWidth` spaces.
 */
export function parseAnsiSgrSpans(
  line: string,
  fallbackFg: string,
  theme: PsionicThemeTokens,
  options?: ParseAnsiSgrOptions
): ReadonlyArray<AnsiStyledSpan> {
  void fallbackFg
  const resolvedTabWidth = resolveTabWidth(options?.tabWidth)
  if (resolveMonoMode(theme, options)) {
    const clean = stripUnsafeAnsi(line, resolvedTabWidth)
    return clean.length > 0 ? [{ text: clean }] : []
  }

  const tabSpaces = " ".repeat(resolvedTabWidth)
  const isLight = isLightThemeInline(theme)
  const stripBg = options?.stripBg === true
  const state = createInitialSgrState()
  const spans: Array<AnsiStyledSpan> = []

  const pushText = (chunk: string): void => {
    if (chunk.length === 0) return
    const effectiveBg = stripBg ? undefined : state.bg
    const prev = spans[spans.length - 1]
    if (prev !== undefined && sameSpanStyle(prev, state, effectiveBg)) {
      spans[spans.length - 1] = { ...prev, text: prev.text + chunk }
      return
    }
    spans.push(buildSpan(chunk, state, stripBg))
  }

  const len = line.length
  let plainStart = 0
  let i = 0

  while (i < len) {
    const c = line.charCodeAt(i)
    if (c >= 0x20 && c !== 0x7f && (c < 0x80 || c > 0x9f)) {
      i += 1
      continue
    }

    if (i > plainStart) {
      pushText(line.slice(plainStart, i))
    }

    if (c === 0x09) {
      pushText(tabSpaces)
      i += 1
    } else if (c === 0x1b) {
      const scan = scanEscSequence(line, i)
      if (scan.sgrParams !== undefined) {
        applySgrParams(scan.sgrParams, state, isLight)
      }
      i = scan.nextIndex
    } else if (c >= 0x80 && c <= 0x9f) {
      i = skipC1Control(line, i)
    } else {
      // Strip raw C0 (0x00-0x1F except \t) and DEL (0x7F).
      i += 1
    }
    plainStart = i
  }

  if (plainStart < len) {
    pushText(line.slice(plainStart, len))
  }

  return spans
}

/**
 * Converts sanitized `AnsiStyledSpan` entries into an OpenTUI `StyledText` instance.
 * Uses `@opentui/core`'s `reverse()` helper for SGR 7 (`inverse`).
 */
export function ansiSpansToStyledText(
  spans: ReadonlyArray<AnsiStyledSpan>,
  fallbackFg: string
): StyledText {
  const chunks: Array<TextChunk> = []
  for (const span of spans) {
    if (span.text.length === 0) continue
    let chunk: TextChunk = fg(span.fg ?? fallbackFg)(span.text)
    if (span.bg !== undefined) chunk = bg(span.bg)(chunk)
    if (span.bold) chunk = bold(chunk)
    if (span.dim) chunk = dim(chunk)
    if (span.italic) chunk = italic(chunk)
    if (span.underline) chunk = underline(chunk)
    if (span.inverse) chunk = reverse(chunk)
    if (span.strikethrough) chunk = strikethrough(chunk)
    chunks.push(chunk)
  }
  return new StyledText(chunks)
}

/**
 * Convenience helper combining `parseAnsiSgrSpans` and `ansiSpansToStyledText`.
 */
export function parseAnsiSgrToStyledText(
  line: string,
  fallbackFg: string,
  theme: PsionicThemeTokens,
  options?: ParseAnsiSgrOptions
): StyledText {
  const spans = parseAnsiSgrSpans(line, fallbackFg, theme, options)
  return ansiSpansToStyledText(spans, fallbackFg)
}
