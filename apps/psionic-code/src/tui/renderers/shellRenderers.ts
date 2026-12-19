/**
 * Shell (`Bash`) and filesystem search (`Glob`/`Grep`/`List`) renderers plus
 * `BashTailBuffer` for live streaming stdout/stderr rolling tails.
 */
import path from "node:path"
import { StyledText, bold, dim, fg } from "@opentui/core"
import { PSIONIC_GLYPHS } from "../layout.ts"
import {
  ansiSpansToStyledText,
  parseAnsiSgrSpans,
  stripUnsafeAnsi,
  type AnsiStyledSpan
} from "./ansiSgr.ts"
import {
  MAX_BASH_LIVE_TAIL_LINES,
  MAX_COLLAPSED_OUTPUT_LINES,
  MAX_VERBOSE_OUTPUT_LINES,
  appendFeedbackLine,
  buildFileLinkUrl,
  buildPendingStateLines,
  finalizePlan,
  formatCompactBytes,
  formatCompactDuration,
  getFriendlyToolName,
  makeLine,
  normalizeToolName,
  parseToolArgsObject,
  readStringArg,
  resolveEffectiveExpansionMode,
  resolveEffectiveVisualState,
  splitNonTrailingLines,
  truncateText,
  type BashTailLine,
  type BashTailStats,
  type ToolRenderContext,
  type ToolRenderInput,
  type ToolRenderLine,
  type ToolRenderPlan
} from "./renderShared.ts"

export type { BashTailLine, BashTailStats }

const MAX_PREVIEW_BASH_OUTPUT_LINES = 10
const MAX_PENDING_ESC_BYTES = 128

// ---------------------------------------------------------------------------
// GB-04 Pure Header & Description Normalization Helpers
// ---------------------------------------------------------------------------

/**
 * Strip a single leading `"Run "` or `"Running "` prefix on a whole-word boundary
 * (case-insensitive) so description-first `Bash` headers avoid `"Run Run ..."`,
 * while leaving words like `"runtime config"` untouched.
 */
export function stripLeadingRunWord(description: string): string {
  const trimmed = description.trim()
  if (trimmed.length === 0) return ""
  const stripped = trimmed.replace(/^(?:running|run)\s+/i, "").trim()
  return stripped.length > 0 ? stripped : trimmed
}

/**
 * Display-only header normalization for `Bash` commands:
 * - Strips a redundant leading `cd <target> &&` / `cd "<target>" &&` / `cd '<target>' &&`
 *   when `path.resolve(cwd, target) === path.resolve(cwd)`.
 * - Flattens embedded newlines/tabs/whitespace runs to single spaces and trims.
 * Never mutates the stored `command` used for expansion, copy, or replay.
 */
export function formatBashHeaderDisplay(command: string, cwd?: string): string {
  let display = command.trim()
  if (display.length === 0) return ""

  const trimmedCwd = cwd?.trim()
  if (trimmedCwd && trimmedCwd.length > 0) {
    const cdMatch =
      /^cd\s+(?:--\s+)?(?:"([^"]+)"|'([^']+)'|((?:\\.|[^\s;&|])+))\s*&&\s*([\s\S]+)$/.exec(display)
    if (cdMatch) {
      const rawTarget =
        cdMatch[1] ?? cdMatch[2] ?? (cdMatch[3] !== undefined ? cdMatch[3].replace(/\\(.)/g, "$1") : undefined)
      const remainder = cdMatch[4]?.trim() ?? ""
      if (rawTarget !== undefined && rawTarget.length > 0 && remainder.length > 0) {
        try {
          if (path.resolve(trimmedCwd, rawTarget) === path.resolve(trimmedCwd)) {
            display = remainder
          }
        } catch {
          // Keep original display if path resolution throws on unusual input.
        }
      }
    }
  }

  return display.replace(/\s+/g, " ").trim()
}

// ---------------------------------------------------------------------------
// GB-05 ANSI-Safe Cell Buffer & `\r` Overwrite Helpers for `BashTailBuffer`
// ---------------------------------------------------------------------------

interface CellSgrState {
  fg: string | undefined
  bg: string | undefined
  bold: boolean
  dim: boolean
  italic: boolean
  underline: boolean
  inverse: boolean
  strikethrough: boolean
}

interface AnsiCell {
  readonly ch: string
  readonly sgr: string
}

interface StreamPartialState {
  cells: Array<AnsiCell>
  cursorCol: number
  sgr: CellSgrState
  encodedSgr: string
  pendingCr: boolean
  pendingEsc: string
  /** Active unterminated OSC/DCS/APC/PM/SOS string escape spanning chunks (O(1) memory). */
  inStringEscape: "osc" | "st" | undefined
  /** Tracks trailing `\x1b` while inside `inStringEscape` waiting for `\` (ST). */
  stringEscSeenEsc: boolean
}

function createEmptyCellSgrState(): CellSgrState {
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

function resetCellSgrState(sgr: CellSgrState): void {
  sgr.fg = undefined
  sgr.bg = undefined
  sgr.bold = false
  sgr.dim = false
  sgr.italic = false
  sgr.underline = false
  sgr.inverse = false
  sgr.strikethrough = false
}

function createStreamPartialState(): StreamPartialState {
  return {
    cells: [],
    cursorCol: 0,
    sgr: createEmptyCellSgrState(),
    encodedSgr: "",
    pendingCr: false,
    pendingEsc: "",
    inStringEscape: undefined,
    stringEscSeenEsc: false
  }
}

function parseSmallNonNegativeInt(raw: string | undefined): number | undefined {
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

function encodeCellSgr(sgr: CellSgrState): string {
  const parts: Array<string> = []
  if (sgr.bold) parts.push("1")
  if (sgr.dim) parts.push("2")
  if (sgr.italic) parts.push("3")
  if (sgr.underline) parts.push("4")
  if (sgr.inverse) parts.push("7")
  if (sgr.strikethrough) parts.push("9")
  if (sgr.fg !== undefined) parts.push(sgr.fg)
  if (sgr.bg !== undefined) parts.push(sgr.bg)
  return parts.length === 0 ? "" : `\x1b[${parts.join(";")}m`
}

function applySimpleCellSgrCode(code: number, sgr: CellSgrState): void {
  if (code === 0) {
    resetCellSgrState(sgr)
  } else if (code === 1) {
    sgr.bold = true
  } else if (code === 2) {
    sgr.dim = true
  } else if (code === 3) {
    sgr.italic = true
  } else if (code === 4) {
    sgr.underline = true
  } else if (code === 7) {
    sgr.inverse = true
  } else if (code === 9) {
    sgr.strikethrough = true
  } else if (code === 22) {
    sgr.bold = false
    sgr.dim = false
  } else if (code === 23) {
    sgr.italic = false
  } else if (code === 24) {
    sgr.underline = false
  } else if (code === 27) {
    sgr.inverse = false
  } else if (code === 29) {
    sgr.strikethrough = false
  } else if ((code >= 30 && code <= 37) || (code >= 90 && code <= 97)) {
    sgr.fg = String(code)
  } else if (code === 39) {
    sgr.fg = undefined
  } else if ((code >= 40 && code <= 47) || (code >= 100 && code <= 107)) {
    sgr.bg = String(code)
  } else if (code === 49) {
    sgr.bg = undefined
  }
}

function applyRawSgrParams(params: string, state: StreamPartialState): void {
  const { sgr } = state
  if (params.length === 0) {
    resetCellSgrState(sgr)
    state.encodedSgr = ""
    return
  }

  const tokens = params.split(";")
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!
    if (token.length === 0) {
      resetCellSgrState(sgr)
      continue
    }
    if (token.includes(":")) {
      const parts = token.split(":")
      const code = parseSmallNonNegativeInt(parts[0])
      if (code === undefined) continue
      if (code === 38) {
        sgr.fg = token
        continue
      }
      if (code === 48) {
        sgr.bg = token
        continue
      }
      if (code === 4) {
        sgr.underline = parseSmallNonNegativeInt(parts[1]) !== 0
        continue
      }
      applySimpleCellSgrCode(code, sgr)
      continue
    }

    const code = parseSmallNonNegativeInt(token)
    if (code === undefined) continue

    if (code === 38 || code === 48) {
      const isBg = code === 48
      const mode = parseSmallNonNegativeInt(tokens[i + 1])
      if (mode === 5) {
        if (i + 2 < tokens.length) {
          const idx = parseSmallNonNegativeInt(tokens[i + 2])
          if (idx !== undefined) {
            const encoded = `${code};5;${idx}`
            if (isBg) sgr.bg = encoded
            else sgr.fg = encoded
          }
          i += 2
        } else {
          i = tokens.length - 1
        }
        continue
      }
      if (mode === 2) {
        if (i + 4 < tokens.length) {
          const r = parseSmallNonNegativeInt(tokens[i + 2])
          const g = parseSmallNonNegativeInt(tokens[i + 3])
          const b = parseSmallNonNegativeInt(tokens[i + 4])
          if (r !== undefined && g !== undefined && b !== undefined) {
            const encoded = `${code};2;${r};${g};${b}`
            if (isBg) sgr.bg = encoded
            else sgr.fg = encoded
          }
          i += 4
        } else {
          i = tokens.length - 1
        }
        continue
      }
      continue
    }

    applySimpleCellSgrCode(code, sgr)
  }

  state.encodedSgr = encodeCellSgr(sgr)
}

function serializeCells(cells: ReadonlyArray<AnsiCell>): string {
  if (cells.length === 0) return ""
  let out = ""
  let activeSgr = ""
  for (let i = 0; i < cells.length; i += 1) {
    const cell = cells[i]!
    if (cell.sgr !== activeSgr) {
      if (activeSgr.length > 0) {
        out += "\x1b[0m"
      }
      if (cell.sgr.length > 0) {
        out += cell.sgr
      }
      activeSgr = cell.sgr
    }
    out += cell.ch
  }
  if (activeSgr.length > 0) {
    out += "\x1b[0m"
  }
  return out
}

function flushPendingCrAsOverwrite(state: StreamPartialState): void {
  if (state.pendingCr) {
    state.pendingCr = false
    state.cursorCol = 0
  }
}

function applyEraseInLine(paramStr: string, state: StreamPartialState): void {
  flushPendingCrAsOverwrite(state)
  const mode = paramStr.length === 0 ? 0 : (parseSmallNonNegativeInt(paramStr) ?? -1)
  if (mode === 0) {
    if (state.cursorCol < state.cells.length) {
      state.cells.length = state.cursorCol
    }
  } else if (mode === 1) {
    const end = Math.min(state.cursorCol + 1, state.cells.length)
    for (let k = 0; k < end; k += 1) {
      state.cells[k] = { ch: " ", sgr: "" }
    }
  } else if (mode === 2) {
    state.cells.length = 0
    state.cursorCol = 0
  }
}

function consumeStringEscape(data: string, start: number, state: StreamPartialState): number {
  const allowBel = state.inStringEscape === "osc"
  const len = data.length
  let i = start
  while (i < len) {
    const c = data.charCodeAt(i)
    if (allowBel && c === 0x07) {
      state.inStringEscape = undefined
      return i + 1
    }
    if (c === 0x9c) {
      state.inStringEscape = undefined
      return i + 1
    }
    if (c === 0x1b) {
      if (i + 1 >= len) {
        state.stringEscSeenEsc = true
        return len
      }
      if (data.charCodeAt(i + 1) === 0x5c) {
        // ST: ESC \
        state.inStringEscape = undefined
        return i + 2
      }
      // Unterminated string interrupted by another ESC sequence: stop AT ESC so outer loop parses it.
      state.inStringEscape = undefined
      return i
    }
    i += 1
  }
  return len
}

/**
 * Rolling stdout/stderr line buffer for streaming `Bash` tool calls.
 * Retains full bounded output while providing an instant O(N_tail) 5-line live tail,
 * chunk-split `\r\n` normalization, ANSI-safe cell-atomic `\r` overwrite semantics,
 * and CSI erase-in-line (`\x1b[K` / `\x1b[0K` / `\x1b[2K`) support.
 */
export class BashTailBuffer {
  private readonly maxRetainedLines: number
  private readonly lines: Array<BashTailLine> = []
  private readonly stdoutState: StreamPartialState = createStreamPartialState()
  private readonly stderrState: StreamPartialState = createStreamPartialState()
  private stdoutLines = 0
  private stderrLines = 0
  private totalBytes = 0

  constructor(maxRetainedLines: number = MAX_VERBOSE_OUTPUT_LINES) {
    this.maxRetainedLines = Math.max(10, Math.floor(maxRetainedLines))
  }

  private pushLine(stream: "stdout" | "stderr", text: string): void {
    this.lines.push({ stream, text })
    if (stream === "stdout") this.stdoutLines += 1
    else this.stderrLines += 1
    if (this.lines.length > this.maxRetainedLines) {
      this.lines.shift()
    }
  }

  append(stream: "stdout" | "stderr", chunk: string): void {
    if (chunk.length === 0) return
    this.totalBytes += Buffer.byteLength(chunk, "utf8")

    const state = stream === "stdout" ? this.stdoutState : this.stderrState
    let data = state.pendingEsc.length > 0 ? state.pendingEsc + chunk : chunk
    state.pendingEsc = ""

    let i = 0
    if (state.inStringEscape !== undefined && state.stringEscSeenEsc) {
      state.stringEscSeenEsc = false
      if (data.charCodeAt(0) === 0x5c) {
        // Completed ST (`ESC \`) across chunk boundary
        state.inStringEscape = undefined
        i = 1
      } else {
        // Unterminated string escape interrupted by a new ESC sequence at chunk boundary
        state.inStringEscape = undefined
        data = `\x1b${data}`
      }
    }

    const len = data.length

    while (i < len) {
      if (state.inStringEscape !== undefined) {
        i = consumeStringEscape(data, i, state)
        continue
      }

      const c = data.charCodeAt(i)

      if (c === 0x0a) {
        // `\n` (or completes `\r\n` when `state.pendingCr` was set)
        state.pendingCr = false
        this.pushLine(stream, serializeCells(state.cells))
        state.cells = []
        state.cursorCol = 0
        i += 1
        continue
      }

      if (c === 0x0d) {
        // `\r`: defer deciding between `\r\n` and bare `\r` overwrite until next byte
        if (state.pendingCr) {
          state.cursorCol = 0
        }
        state.pendingCr = true
        i += 1
        continue
      }

      if (c === 0x1b) {
        // 7-bit ESC sequence
        if (i + 1 >= len) {
          state.pendingEsc = data.slice(i)
          break
        }
        const next = data.charCodeAt(i + 1)
        if (next === 0x5b) {
          // CSI: ESC [
          let j = i + 2
          let sgrCharsOnly = true
          let malformed = false
          while (j < len) {
            const b = data.charCodeAt(j)
            if (b >= 0x30 && b <= 0x3f) {
              if (sgrCharsOnly && !((b >= 0x30 && b <= 0x39) || b === 0x3b || b === 0x3a)) {
                sgrCharsOnly = false
              }
              j += 1
              continue
            }
            break
          }
          const paramEnd = j
          while (j < len) {
            const b = data.charCodeAt(j)
            if (b >= 0x20 && b <= 0x2f) {
              j += 1
              continue
            }
            break
          }
          const interEnd = j
          // ECMA-48 CSI_IGNORE: parameter bytes following intermediate bytes (e.g. `38;2;-1;300;0m`)
          // mark a malformed CSI; consume remaining 0x20-0x3F bytes through the final byte and discard.
          if (j < len) {
            const afterInter = data.charCodeAt(j)
            if (afterInter >= 0x30 && afterInter <= 0x3f) {
              malformed = true
              while (j < len) {
                const b = data.charCodeAt(j)
                if (b >= 0x20 && b <= 0x3f) {
                  j += 1
                  continue
                }
                break
              }
            }
          }

          if (j >= len) {
            if (len - i <= MAX_PENDING_ESC_BYTES) {
              state.pendingEsc = data.slice(i)
            }
            break
          }

          const finalByte = data.charCodeAt(j)
          if (finalByte >= 0x40 && finalByte <= 0x7e) {
            if (!malformed && interEnd === paramEnd) {
              const params = data.slice(i + 2, paramEnd)
              if (finalByte === 0x6d && sgrCharsOnly) {
                applyRawSgrParams(params, state)
              } else if (finalByte === 0x4b && sgrCharsOnly) {
                applyEraseInLine(params, state)
              }
            }
            i = j + 1
            continue
          }
          if (finalByte === 0x1b) {
            i = j
            continue
          }
          if (finalByte === 0x18 || finalByte === 0x1a) {
            i = j + 1
            continue
          }
          i = j
          continue
        }

        if (next === 0x5d) {
          // OSC: ESC ] ... (BEL | ST)
          state.inStringEscape = "osc"
          state.stringEscSeenEsc = false
          i = consumeStringEscape(data, i + 2, state)
          continue
        }

        if (next === 0x50 || next === 0x5f || next === 0x5e || next === 0x58) {
          // DCS / APC / PM / SOS
          state.inStringEscape = "st"
          state.stringEscSeenEsc = false
          i = consumeStringEscape(data, i + 2, state)
          continue
        }

        if (next >= 0x20 && next <= 0x2f) {
          // nF ESC sequence
          let j = i + 2
          while (j < len) {
            const b = data.charCodeAt(j)
            if (b >= 0x20 && b <= 0x2f) {
              j += 1
              continue
            }
            if (b >= 0x30 && b <= 0x7e) {
              i = j + 1
              break
            }
            i = j
            break
          }
          if (j >= len) {
            if (len - i <= MAX_PENDING_ESC_BYTES) {
              state.pendingEsc = data.slice(i)
            }
            break
          }
          continue
        }

        if (next >= 0x30 && next <= 0x7e) {
          // 2-byte ESC sequence
          i += 2
          continue
        }

        i += 1
        continue
      }

      if (c >= 0x80 && c <= 0x9f) {
        // 8-bit C1 control sequence
        if (c === 0x9b) {
          let j = i + 1
          // Consume all ECMA-48 CSI parameter/intermediate/CSI_IGNORE bytes (0x20-0x3F).
          while (j < len) {
            const b = data.charCodeAt(j)
            if (b >= 0x20 && b <= 0x3f) {
              j += 1
              continue
            }
            break
          }
          if (j >= len) {
            if (len - i <= MAX_PENDING_ESC_BYTES) {
              state.pendingEsc = data.slice(i)
            }
            break
          }
          const finalByte = data.charCodeAt(j)
          i =
            (finalByte >= 0x40 && finalByte <= 0x7e) || finalByte === 0x18 || finalByte === 0x1a
              ? j + 1
              : j
          continue
        }
        if (c === 0x9d) {
          state.inStringEscape = "osc"
          state.stringEscSeenEsc = false
          i = consumeStringEscape(data, i + 1, state)
          continue
        }
        if (c === 0x90 || c === 0x98 || c === 0x9e || c === 0x9f) {
          state.inStringEscape = "st"
          state.stringEscSeenEsc = false
          i = consumeStringEscape(data, i + 1, state)
          continue
        }
        i += 1
        continue
      }

      if ((c < 0x20 && c !== 0x09) || c === 0x7f) {
        // Ignore raw non-printable C0 controls (except \t) & DEL so they never consume columns.
        i += 1
        continue
      }

      // Printable character (or `\t`): if a bare `\r` was pending, reset write cursor to column 0.
      flushPendingCrAsOverwrite(state)

      const cp = data.codePointAt(i)!
      const ch = cp > 0xffff ? String.fromCodePoint(cp) : data[i]!
      const cell: AnsiCell = { ch, sgr: state.encodedSgr }
      if (state.cursorCol < state.cells.length) {
        state.cells[state.cursorCol] = cell
      } else {
        state.cells.push(cell)
      }
      state.cursorCol += 1
      i += ch.length
    }
  }

  appendStdout(chunk: string): void {
    this.append("stdout", chunk)
  }

  appendStderr(chunk: string): void {
    this.append("stderr", chunk)
  }

  /** Return up to `maxLines` (default 5) most recent lines across stdout & stderr, including any partial line. */
  getLiveTail(maxLines: number = MAX_BASH_LIVE_TAIL_LINES): {
    readonly visible: ReadonlyArray<BashTailLine>
    readonly hiddenLines: number
    readonly totalLines: number
  } {
    const all: Array<BashTailLine> = [...this.lines]
    const partialStdout = serializeCells(this.stdoutState.cells)
    const partialStderr = serializeCells(this.stderrState.cells)
    if (partialStdout.length > 0) {
      all.push({ stream: "stdout", text: partialStdout })
    }
    if (partialStderr.length > 0) {
      all.push({ stream: "stderr", text: partialStderr })
    }
    const limit = Math.max(1, Math.floor(maxLines))
    const partialCount = (partialStdout.length > 0 ? 1 : 0) + (partialStderr.length > 0 ? 1 : 0)
    const total = Math.max(all.length, this.stdoutLines + this.stderrLines + partialCount)
    if (all.length <= limit) {
      return { visible: all, hiddenLines: Math.max(0, total - all.length), totalLines: total }
    }
    const visible = all.slice(all.length - limit)
    return {
      visible,
      hiddenLines: Math.max(0, total - visible.length),
      totalLines: total
    }
  }

  getFullStdout(): string {
    const out = this.lines.filter((l) => l.stream === "stdout").map((l) => l.text)
    const partial = serializeCells(this.stdoutState.cells)
    if (partial.length > 0) out.push(partial)
    return out.join("\n")
  }

  getFullStderr(): string {
    const out = this.lines.filter((l) => l.stream === "stderr").map((l) => l.text)
    const partial = serializeCells(this.stderrState.cells)
    if (partial.length > 0) out.push(partial)
    return out.join("\n")
  }

  getStats(): BashTailStats {
    const partialStdout = this.stdoutState.cells.length > 0 ? 1 : 0
    const partialStderr = this.stderrState.cells.length > 0 ? 1 : 0
    return {
      stdoutLines: this.stdoutLines + partialStdout,
      stderrLines: this.stderrLines + partialStderr,
      totalLines: this.stdoutLines + this.stderrLines + partialStdout + partialStderr,
      totalBytes: this.totalBytes
    }
  }
}

// ---------------------------------------------------------------------------
// GB-05 Span-Aware Pre-Wrap Sanitization & Visual Line Truncation Helpers
// ---------------------------------------------------------------------------

function spanHasStyle(span: AnsiStyledSpan): boolean {
  return (
    span.fg !== undefined ||
    span.bg !== undefined ||
    Boolean(span.bold) ||
    Boolean(span.dim) ||
    Boolean(span.italic) ||
    Boolean(span.underline) ||
    Boolean(span.inverse) ||
    Boolean(span.strikethrough)
  )
}

function spansPlainText(spans: ReadonlyArray<AnsiStyledSpan>): string {
  let out = ""
  for (let i = 0; i < spans.length; i += 1) {
    out += spans[i]!.text
  }
  return out
}

function sliceSpansRange(
  spans: ReadonlyArray<AnsiStyledSpan>,
  start: number,
  end: number
): Array<AnsiStyledSpan> {
  if (end <= start) return []
  const result: Array<AnsiStyledSpan> = []
  let offset = 0
  for (let i = 0; i < spans.length; i += 1) {
    const span = spans[i]!
    const spanLen = span.text.length
    const spanStart = offset
    const spanEnd = offset + spanLen
    offset = spanEnd
    if (spanEnd <= start) continue
    if (spanStart >= end) break
    const localStart = Math.max(0, start - spanStart)
    const localEnd = Math.min(spanLen, end - spanStart)
    if (localEnd > localStart) {
      result.push({ ...span, text: span.text.slice(localStart, localEnd) })
    }
  }
  return result
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff
}

/**
 * Adjusts a UTF-16 code-unit cut index so it never lands between a high surrogate
 * (`0xD800–0xDBFF`) and its paired low surrogate (`0xDC00–0xDFFF`).
 * Guarantees forward progress past `minIndex` even when `width === 1` on a surrogate pair.
 */
function adjustUtf16CutIndex(text: string, cutIndex: number, minIndex: number = 0): number {
  if (cutIndex <= minIndex || cutIndex >= text.length) {
    return cutIndex
  }
  if (isHighSurrogate(text.charCodeAt(cutIndex - 1)) && isLowSurrogate(text.charCodeAt(cutIndex))) {
    if (cutIndex - 1 > minIndex) {
      return cutIndex - 1
    }
    return cutIndex + 1
  }
  return cutIndex
}

function wrapSpansToWidth(
  spans: ReadonlyArray<AnsiStyledSpan>,
  width: number
): Array<ReadonlyArray<AnsiStyledSpan>> {
  const plain = spansPlainText(spans)
  if (plain.length <= width) return [spans]
  const chunks: Array<ReadonlyArray<AnsiStyledSpan>> = []
  let start = 0
  while (start < plain.length) {
    const remaining = plain.length - start
    if (remaining <= width) {
      chunks.push(sliceSpansRange(spans, start, plain.length))
      break
    }
    const safeEnd = adjustUtf16CutIndex(plain, start + width, start)
    const slice = plain.slice(start, safeEnd)
    const lastSpace = slice.lastIndexOf(" ")
    if (lastSpace > Math.floor(width / 2)) {
      chunks.push(sliceSpansRange(spans, start, start + lastSpace))
      start += lastSpace + 1
    } else {
      chunks.push(sliceSpansRange(spans, start, safeEnd))
      start = safeEnd
    }
  }
  return chunks
}

interface SpansVisualTruncationResult {
  readonly lines: ReadonlyArray<ReadonlyArray<AnsiStyledSpan>>
  readonly hiddenLines: number
  readonly truncated: boolean
}

/**
 * Wraps and truncates already-sanitized `AnsiStyledSpan[]` lines strictly by visible
 * column width so ANSI escape bytes never inflate column width or get split mid-escape.
 */
function truncateSpansOutputToVisualLines(
  parsedLines: ReadonlyArray<ReadonlyArray<AnsiStyledSpan>>,
  maxVisualLines: number,
  maxWidth: number
): SpansVisualTruncationResult {
  const limit = Math.max(1, Math.floor(maxVisualLines))
  const width = Math.max(12, Math.floor(maxWidth))
  const visible: Array<ReadonlyArray<AnsiStyledSpan>> = []

  for (let i = 0; i < parsedLines.length; i += 1) {
    const parsedLine = parsedLines[i]!
    const chunks = wrapSpansToWidth(parsedLine, width)
    for (let c = 0; c < chunks.length; c += 1) {
      if (visible.length < limit) {
        visible.push(chunks[c]!)
      } else {
        const remainingInCurrent = chunks.length - c
        let remainingAfter = 0
        for (let j = i + 1; j < parsedLines.length; j += 1) {
          const nextLen = spansPlainText(parsedLines[j]!).length
          remainingAfter += nextLen <= width ? 1 : Math.ceil(nextLen / width)
        }
        const lastIdx = visible.length - 1
        if (lastIdx >= 0 && remainingInCurrent > 0) {
          const lastSpans = visible[lastIdx]!
          const lastPlain = spansPlainText(lastSpans)
          const rawMaxKeep =
            lastPlain.length + 3 <= width ? lastPlain.length : Math.max(1, width - 3)
          const maxKeep = adjustUtf16CutIndex(lastPlain, rawMaxKeep, 0)
          const trimmedLen = lastPlain.slice(0, maxKeep).trimEnd().length
          const truncatedSpans = sliceSpansRange(lastSpans, 0, trimmedLen)
          visible[lastIdx] = [...truncatedSpans, { text: "..." }]
        }
        return {
          lines: visible,
          hiddenLines: remainingInCurrent + remainingAfter,
          truncated: true
        }
      }
    }
  }

  return { lines: visible, hiddenLines: 0, truncated: false }
}

/**
 * Splits settled Bash stdout/stderr into logical lines, collapsing any bare `\r`
 * progress overwrites and CSI `\x1b[K` erase-in-line sequences consistently with `BashTailBuffer`.
 */
function splitBashOutputLines(text: string | undefined): ReadonlyArray<string> {
  if (!text || text.length === 0) return []
  if (/\r(?!\n)/.test(text) || /\x1b\[[012]?K/.test(text)) {
    const lineEstimate = text.split("\n").length + 4
    const buf = new BashTailBuffer(Math.max(MAX_VERBOSE_OUTPUT_LINES + 100, lineEstimate))
    buf.appendStdout(text)
    const collapsed = buf.getFullStdout()
    return collapsed.length > 0 ? collapsed.split("\n") : []
  }
  return splitNonTrailingLines(text)
}

function makeBashStyledLine(
  gutter: string,
  spans: ReadonlyArray<AnsiStyledSpan>,
  isStderr: boolean,
  fallbackFg: string
): ToolRenderLine {
  const cleanText = spansPlainText(spans)
  const hasStyle = spans.some(spanHasStyle)
  return makeLine(gutter, cleanText, isStderr ? "error" : "secondary", {
    isStderr,
    styledSpans: spans,
    ...(hasStyle ? { styled: ansiSpansToStyledText(spans, fallbackFg) } : {})
  })
}

function appendCommandSublines(lines: Array<ToolRenderLine>, command: string): void {
  if (command.trim().length === 0) return
  const cmdLines = command.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n")
  cmdLines.forEach((cmdLine, idx) => {
    lines.push(makeLine(idx === 0 ? "  $  " : "     ", cmdLine, "muted"))
  })
}

/**
 * `Bash` renderer (`S3-16`, `S3-20`, `GB-04`, `GB-05`):
 * - Description-first header (`Run <description>`) with `$ <command>` detail subline when
 *   running/preview/expanded (or when an undescribed command header was modified and expanded).
 * - Running: 5-line rolling ANSI-styled live tail + `+N lines` hidden count + elapsed/timeout/bytes +
 *   `(ctrl+b to run in background)` tagged `isLiveOnly: true`.
 * - Settled 3-state expansion: `collapsed` (3 lines/stream), `preview` (10 lines/stream),
 *   `expanded` (2,000 lines/stream), with pre-wrap ANSI SGR sanitization and concise settled footer chrome.
 */
export function renderBashTool(input: ToolRenderInput, ctx: ToolRenderContext): ToolRenderPlan {
  const args = parseToolArgsObject(input)
  const command = readStringArg(args, ["command", "cmd"]) ?? input.summary ?? ""
  const description = readStringArg(args, ["description", "desc"])
  const mode = resolveEffectiveExpansionMode(ctx)
  const headerDisplay = formatBashHeaderDisplay(command, ctx.cwd)
  const truncatedHeader = truncateText(headerDisplay, 100)
  const wasHeaderModified =
    headerDisplay !== command.trim() ||
    truncatedHeader !== headerDisplay ||
    /[\r\n]/.test(command)

  let displayName: string
  let argSummary: string
  if (description !== undefined) {
    const cleanDesc = stripLeadingRunWord(description)
    const lowerClean = cleanDesc.toLowerCase()
    displayName =
      lowerClean === "run" || lowerClean === "running"
        ? "Run"
        : `Run ${truncateText(cleanDesc, 100)}`
    argSummary = ""
  } else {
    displayName = "Bash"
    argSummary = truncatedHeader
  }

  if (input.state === "queued") {
    return finalizePlan(input, ctx, {
      displayName,
      argSummary,
      lines: [makeLine(PSIONIC_GLYPHS.resultConnector, "Waiting…", "muted")]
    })
  }
  if (input.state === "awaiting-approval") {
    return finalizePlan(input, ctx, {
      displayName,
      argSummary,
      lines: [makeLine(PSIONIC_GLYPHS.resultConnector, "Waiting for permission…", "warning")]
    })
  }

  const stdoutLines = splitBashOutputLines(input.stdout ?? input.fullOutput)
  const stderrLines = splitBashOutputLines(input.stderr)
  const lines: Array<ToolRenderLine> = []
  const ansiOptions = { stripBg: ctx.suppressDecorativeBg }
  const stdoutFallbackFg = ctx.theme.text.secondary
  const stderrFallbackFg = ctx.theme.feedback.error

  const shouldShowCommandSubline =
    command.trim().length > 0 &&
    (description !== undefined
      ? input.state === "running" || mode === "preview" || mode === "expanded"
      : mode === "expanded" && wasHeaderModified)

  if (shouldShowCommandSubline) {
    appendCommandSublines(lines, command)
  }

  let hasEmittedResultConnector = false
  const nextResultGutter = (): string => {
    if (!hasEmittedResultConnector) {
      hasEmittedResultConnector = true
      return PSIONIC_GLYPHS.resultConnector
    }
    return "     "
  }

  // Live streaming state: 5-line rolling ANSI tail + elapsed + (ctrl+b to run in background)
  if (input.state === "running") {
    const combined: ReadonlyArray<BashTailLine> = input.liveTail
      ? input.liveTail
      : [
          ...stdoutLines.map((text): BashTailLine => ({ stream: "stdout", text })),
          ...stderrLines.map((text): BashTailLine => ({ stream: "stderr", text }))
        ]
    const totalCount = Math.max(combined.length, input.totalLines ?? 0)
    const visibleTail = combined.slice(Math.max(0, combined.length - MAX_BASH_LIVE_TAIL_LINES))
    const hiddenBeforeTail = Math.max(0, totalCount - visibleTail.length)

    if (hiddenBeforeTail > 0) {
      lines.push(
        makeLine(
          nextResultGutter(),
          `+${hiddenBeforeTail} ${hiddenBeforeTail === 1 ? "line" : "lines"}`,
          "muted"
        )
      )
    }

    for (const entry of visibleTail) {
      const isStderr = entry.stream === "stderr"
      const fallbackFg = isStderr ? stderrFallbackFg : stdoutFallbackFg
      const visibleSpans = parseAnsiSgrSpans(entry.text, fallbackFg, ctx.theme, ansiOptions)
      lines.push(makeBashStyledLine(nextResultGutter(), visibleSpans, isStderr, fallbackFg))
    }

    const metaParts: Array<string> = []
    if (input.elapsedMs !== undefined) {
      metaParts.push(formatCompactDuration(input.elapsedMs))
    } else {
      metaParts.push("Running…")
    }
    if (input.timeoutMs !== undefined && input.timeoutMs > 0) {
      metaParts.push(`timeout ${formatCompactDuration(input.timeoutMs)}`)
    }
    if (input.totalBytes !== undefined && input.totalBytes > 0) {
      metaParts.push(formatCompactBytes(input.totalBytes))
    }
    const bgShortcut =
      ctx.backgroundShortcutLabel ??
      (typeof process !== "undefined" && Boolean(process.env["TMUX"]) ? "ctrl+b ctrl+b" : "ctrl+b")
    metaParts.push(`(${bgShortcut} to run in background)`)
    lines.push(makeLine(nextResultGutter(), metaParts.join(" · "), "muted", { isLiveOnly: true }))

    return finalizePlan(input, ctx, {
      displayName,
      argSummary,
      lines,
      truncatedLineCount: hiddenBeforeTail
    })
  }

  // Settled state: 3-state expansion (`collapsed` = 3, `preview` = 10, `expanded` = 2000)
  const isExpanded = mode === "expanded"
  const maxLinesPerStream = isExpanded
    ? MAX_VERBOSE_OUTPUT_LINES
    : mode === "preview"
      ? MAX_PREVIEW_BASH_OUTPUT_LINES
      : MAX_COLLAPSED_OUTPUT_LINES
  const availableWidth = Math.max(20, (ctx.maxWidth ?? 96) - 7)
  let hiddenLines = 0
  let emittedOutputLines = 0

  if (stdoutLines.length > 0) {
    const parsedStdout = stdoutLines.map((rawLine) =>
      parseAnsiSgrSpans(rawLine, stdoutFallbackFg, ctx.theme, ansiOptions)
    )
    const stdoutSlice = isExpanded
      ? {
          lines: parsedStdout.slice(0, maxLinesPerStream),
          hiddenLines: Math.max(0, parsedStdout.length - maxLinesPerStream)
        }
      : truncateSpansOutputToVisualLines(parsedStdout, maxLinesPerStream, availableWidth)

    for (const visibleSpans of stdoutSlice.lines) {
      lines.push(makeBashStyledLine(nextResultGutter(), visibleSpans, false, stdoutFallbackFg))
      emittedOutputLines += 1
    }
    hiddenLines += stdoutSlice.hiddenLines
  }

  if (stderrLines.length > 0) {
    const parsedStderr = stderrLines.map((rawLine) =>
      parseAnsiSgrSpans(rawLine, stderrFallbackFg, ctx.theme, ansiOptions)
    )
    const stderrSlice = isExpanded
      ? {
          lines: parsedStderr.slice(0, maxLinesPerStream),
          hiddenLines: Math.max(0, parsedStderr.length - maxLinesPerStream)
        }
      : truncateSpansOutputToVisualLines(parsedStderr, maxLinesPerStream, availableWidth)

    for (const visibleSpans of stderrSlice.lines) {
      lines.push(makeBashStyledLine(nextResultGutter(), visibleSpans, true, stderrFallbackFg))
      emittedOutputLines += 1
    }
    hiddenLines += stderrSlice.hiddenLines
  }

  const isBackgrounded = input.outcome === "backgrounded"
  const hasNonZeroExit = input.exitCode !== undefined && input.exitCode !== 0
  const showSettledFooter = hasNonZeroExit || hiddenLines > 0

  if (emittedOutputLines === 0) {
    const rawPreview = input.preview?.trim()
    const cleanPreview = rawPreview && rawPreview.length > 0 ? stripUnsafeAnsi(rawPreview) : ""
    const timing =
      !showSettledFooter && input.durationMs !== undefined
        ? ` · ${formatCompactDuration(input.durationMs)}`
        : ""
    const emptyText =
      cleanPreview.length > 0 ? `${cleanPreview}${timing}` : `(No output)${timing}`
    lines.push(
      makeLine(
        nextResultGutter(),
        emptyText,
        input.outcome === "error" || hasNonZeroExit ? "error" : "muted"
      )
    )
  } else if (isBackgrounded) {
    const bgLabel =
      input.preview?.trim() ||
      (input.backgroundTaskId
        ? `Backgrounded (${input.backgroundTaskId} · /tasks to inspect)`
        : "Backgrounded (/tasks to inspect)")
    lines.push(
      makeLine(nextResultGutter(), stripUnsafeAnsi(bgLabel), "muted", { isFooter: true })
    )
  }

  if (showSettledFooter) {
    const leadLabel = hasNonZeroExit ? `Exit ${input.exitCode}` : "Done"
    const tailParts: Array<string> = []
    if (input.durationMs !== undefined) {
      tailParts.push(formatCompactDuration(input.durationMs))
    }
    if (hiddenLines > 0) {
      tailParts.push(
        `+${hiddenLines} ${hiddenLines === 1 ? "line" : "lines"} (click or ctrl+o to expand)`
      )
    }
    const tailSuffix = tailParts.length > 0 ? ` · ${tailParts.join(" · ")}` : ""
    const footerText = `${leadLabel}${tailSuffix}`
    const footerTone = hasNonZeroExit && hiddenLines === 0 ? "error" : "muted"
    const footerStyled = hasNonZeroExit
      ? new StyledText([
          fg(ctx.theme.feedback.error)(leadLabel),
          ...(tailSuffix.length > 0 ? [fg(ctx.theme.text.muted)(tailSuffix)] : [])
        ])
      : undefined

    lines.push(
      makeLine(nextResultGutter(), footerText, footerTone, {
        ...(footerStyled !== undefined ? { styled: footerStyled } : {}),
        isFooter: true,
        ...(hiddenLines > 0 ? { isTruncationHint: true } : {})
      })
    )
  } else if (emittedOutputLines > 0 && input.durationMs !== undefined && isExpanded) {
    const meta = [
      formatCompactDuration(input.durationMs),
      ...(input.totalBytes !== undefined ? [formatCompactBytes(input.totalBytes)] : [])
    ].join(" · ")
    lines.push(makeLine("     ", meta, "subtle"))
  }

  appendFeedbackLine(lines, input.feedback)

  return finalizePlan(input, ctx, {
    displayName,
    argSummary,
    lines,
    truncatedLineCount: hiddenLines
  })
}

/** `Glob` / `Grep` / `List` renderer (`S3-24`). */
export function renderSearchTool(input: ToolRenderInput, ctx: ToolRenderContext): ToolRenderPlan {
  const lower = normalizeToolName(input.name)
  const displayName = getFriendlyToolName(input.name)
  const args = parseToolArgsObject(input)
  const pattern = readStringArg(args, ["pattern", "query", "glob"])
  const targetPath = readStringArg(args, ["path", "dir", "directory", "cwd"])
  const argSummary =
    pattern && targetPath
      ? `${pattern}, ${targetPath}`
      : pattern ?? targetPath ?? input.summary ?? ""

  const pending = buildPendingStateLines(
    input,
    lower === "glob" ? "Finding files…" : lower === "list" || lower === "ls" ? "Listing…" : "Searching…"
  )
  if (pending) {
    return finalizePlan(input, ctx, { displayName, argSummary, lines: pending })
  }

  const outputLines = splitNonTrailingLines(input.fullOutput)
  const timing =
    input.durationMs !== undefined ? ` · ${formatCompactDuration(input.durationMs)}` : ""
  const lines: Array<ToolRenderLine> = []
  let truncated = 0

  const effectiveState = resolveEffectiveVisualState(input.state, input.outcome)
  if (effectiveState === "error" || effectiveState === "warning") {
    const err = (input.stderr ?? input.preview ?? input.fullOutput ?? "Search failed").trim()
    lines.push(
      makeLine(
        PSIONIC_GLYPHS.resultConnector,
        `${err}${timing}`,
        effectiveState === "warning" ? "warning" : "error"
      )
    )
    return finalizePlan(input, ctx, { displayName, argSummary, lines })
  }

  if (lower === "grep" || lower === "search") {
    const fileSet = new Set<string>()
    for (const line of outputLines) {
      const colonIdx = line.indexOf(":")
      if (colonIdx > 0) fileSet.add(line.slice(0, colonIdx))
    }
    const matchCount = input.totalLines ?? outputLines.length
    const fileCount = fileSet.size
    const expandHint = !ctx.verbose && outputLines.length > 0 ? " (ctrl+o to expand)" : ""
    const summaryText =
      matchCount === 0
        ? `No matches found${timing}`
        : fileCount > 0
          ? `Found ${matchCount} ${matchCount === 1 ? "match" : "matches"} across ${fileCount} ${fileCount === 1 ? "file" : "files"}${timing}${expandHint}`
          : `Found ${matchCount} ${matchCount === 1 ? "match" : "matches"}${timing}${expandHint}`

    lines.push(
      makeLine(PSIONIC_GLYPHS.resultConnector, summaryText, "secondary", {
        styled:
          matchCount > 0
            ? new StyledText([
                fg(ctx.theme.text.secondary)("Found "),
                bold(fg(ctx.theme.text.primary)(String(matchCount))),
                fg(ctx.theme.text.secondary)(
                  fileCount > 0
                    ? ` ${matchCount === 1 ? "match" : "matches"} across `
                    : ` ${matchCount === 1 ? "match" : "matches"}`
                ),
                ...(fileCount > 0
                  ? [
                      bold(fg(ctx.theme.text.primary)(String(fileCount))),
                      fg(ctx.theme.text.secondary)(` ${fileCount === 1 ? "file" : "files"}`)
                    ]
                  : []),
                ...(timing ? [fg(ctx.theme.text.muted)(timing)] : []),
                ...(expandHint ? [dim(fg(ctx.theme.text.muted)(expandHint))] : [])
              ])
            : undefined
      })
    )
    if (ctx.verbose && outputLines.length > 0) {
      const shown = outputLines.slice(0, MAX_VERBOSE_OUTPUT_LINES)
      shown.forEach((m) => lines.push(makeLine("     ", m, "secondary")))
      truncated = Math.max(0, outputLines.length - shown.length)
    } else if (outputLines.length > 0) {
      truncated = outputLines.length
    }
  } else {
    const fileCount = input.totalLines ?? outputLines.length
    const noun =
      lower === "list" || lower === "ls"
        ? fileCount === 1
          ? "entry"
          : "entries"
        : fileCount === 1
          ? "file"
          : "files"
    const expandHint = !ctx.verbose && outputLines.length > 0 ? " (ctrl+o to expand)" : ""
    const summaryText =
      fileCount === 0
        ? `No ${noun} found${timing}`
        : `Found ${fileCount} ${noun}${timing}${expandHint}`
    lines.push(
      makeLine(PSIONIC_GLYPHS.resultConnector, summaryText, "secondary", {
        styled:
          fileCount > 0
            ? new StyledText([
                fg(ctx.theme.text.secondary)("Found "),
                bold(fg(ctx.theme.text.primary)(String(fileCount))),
                fg(ctx.theme.text.secondary)(` ${noun}`),
                ...(timing ? [fg(ctx.theme.text.muted)(timing)] : []),
                ...(expandHint ? [dim(fg(ctx.theme.text.muted)(expandHint))] : [])
              ])
            : undefined
      })
    )
    if (ctx.verbose && outputLines.length > 0) {
      const shown = outputLines.slice(0, MAX_VERBOSE_OUTPUT_LINES)
      shown.forEach((f) =>
        lines.push(
          makeLine("     ", f, "secondary", {
            linkUrl: ctx.enableLinks !== false ? buildFileLinkUrl(f, ctx.cwd) : undefined
          })
        )
      )
      truncated = Math.max(0, outputLines.length - shown.length)
    } else if (outputLines.length > 0) {
      truncated = outputLines.length
    }
  }

  return finalizePlan(input, ctx, {
    displayName,
    argSummary,
    lines,
    truncatedLineCount: truncated
  })
}
