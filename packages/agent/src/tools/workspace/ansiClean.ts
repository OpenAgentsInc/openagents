/**
 * Fast, deterministic ANSI / control-sequence sanitization for model-facing tool outputs
 * and `<persisted-output>` spill files (`OMP-01` / `#14884`).
 *
 * Strips CSI, OSC, DCS/APC/PM/SOS, and standalone escape sequences, collapses `\r`-overwritten
 * progress bars and spinner lines to their final visible segment, deduplicates blank-line runs,
 * and elides noisy `pnpm` workspace banner preambles when commands exit non-zero.
 */

export interface StripAnsiAndControlOptions {
  /**
   * When true (or when the output begins with a non-zero `exit <N>` / `timed out` status line),
   * strips noisy `pnpm` workspace script banner preambles so compiler/test errors appear first.
   */
  readonly exitNonZero?: boolean | undefined
}

// OSC: ESC ] ... (BEL | ST)  or C1 0x9d ... (BEL | ST | 0x9c)
// eslint-disable-next-line no-control-regex
const OSC_SEQUENCE_RE = /(?:\x1b\]|\x9d)[^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c)?/g

// DCS (P), SOS (X), PM (^), APC (_): ESC [PX^_] ... (ST | BEL)
// eslint-disable-next-line no-control-regex
const STRING_ESCAPE_SEQUENCE_RE = /\x1b[PX^_][\s\S]*?(?:\x1b\\|\x07|$)/g

// CSI: ESC [ params intermediates final  (or 8-bit 0x9b)
// eslint-disable-next-line no-control-regex
const CSI_SEQUENCE_RE = /(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g

// Charset / DEC 2-3 byte sequences (e.g. ESC ( B, ESC # 8) and 2-byte Fe/Fs/Fp escapes
// eslint-disable-next-line no-control-regex
const STANDALONE_ESCAPE_RE = /\x1b(?:[()#][A-Za-z0-9]|[@-Z\\-_]|[0-9=>~cnop}|])/g

// Any residual raw ESC or non-printable C0/DEL control bytes except \t (0x09), \n (0x0a), \r (0x0d)
// eslint-disable-next-line no-control-regex
const RESIDUAL_CONTROL_BYTES_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g

const REPEATED_BLANK_LINES_RE = /\n{3,}/g

const NON_ZERO_STATUS_HEADER_RE = /^(?:exit\s+(?:[1-9]\d*|SIG[A-Z0-9]+|error)|timed out after \d+ms)\b/i

const PNPM_BANNER_LINE_RE =
  /^(?:>\s+@?[A-Za-z0-9._/-]+@[0-9][^\n]*|>\s+\S[^\n]*|Scope:\s+all\s+\d+\s+workspace\s+projects[^\n]*|Lockfile is up to date, resolution step is skipped|Already up to date)$/

function collapseCarriageReturnLine(line: string): string {
  if (!line.includes("\r")) return line
  const segments = line.split("\r")
  // Ignore a trailing empty segment produced by a bare `\r` immediately before `\n` or EOF
  while (segments.length > 1 && segments[segments.length - 1] === "") {
    segments.pop()
  }
  const finalSeg = segments[segments.length - 1] ?? ""
  // If a spinner cleared itself with spaces (`"⠋ Running...\r          "`), collapse to empty
  if (segments.length > 1 && finalSeg.trim().length === 0) {
    return ""
  }
  return finalSeg
}

function stripPnpmNonZeroPreamble(lines: ReadonlyArray<string>): ReadonlyArray<string> {
  if (lines.length === 0) return lines
  let idx = 0
  const prefix: Array<string> = []
  // Preserve leading `exit N` / `timed out` status line emitted by `bashTool`
  if (NON_ZERO_STATUS_HEADER_RE.test(lines[0]!.trim())) {
    prefix.push(lines[0]!)
    idx = 1
  }

  let cursor = idx
  let strippedBanner = false
  while (cursor < lines.length) {
    const trimmed = lines[cursor]!.trim()
    if (trimmed.length === 0) {
      cursor += 1
      continue
    }
    if (PNPM_BANNER_LINE_RE.test(trimmed)) {
      strippedBanner = true
      cursor += 1
      continue
    }
    break
  }

  if (!strippedBanner) return lines
  // Never strip the entire output if nothing followed the preamble
  if (cursor >= lines.length) return lines
  return [...prefix, ...lines.slice(cursor)]
}

/**
 * Deterministically strips ANSI/OSC/CSI escape sequences, collapses `\r`-overwritten progress
 * bars and spinner lines, deduplicates blank-line runs, and trims noisy `pnpm` script preambles
 * on non-zero exits. Strictly idempotent: `stripAnsiAndControlNoise(stripAnsiAndControlNoise(x)) === stripAnsiAndControlNoise(x)`.
 */
export function stripAnsiAndControlNoise(
  raw: string,
  options?: StripAnsiAndControlOptions
): string {
  if (raw.length === 0) return ""

  const withoutEscapes = raw
    .replace(/\r\n/g, "\n")
    .replace(OSC_SEQUENCE_RE, "")
    .replace(STRING_ESCAPE_SEQUENCE_RE, "")
    .replace(CSI_SEQUENCE_RE, "")
    .replace(STANDALONE_ESCAPE_RE, "")
    .replace(RESIDUAL_CONTROL_BYTES_RE, "")

  const rawLines = withoutEscapes.split("\n")
  const crCollapsed: Array<string> = []
  for (const rawLine of rawLines) {
    const hadCrOverwrite = rawLine.includes("\r")
    const collapsed = collapseCarriageReturnLine(rawLine)
    // Drop lines that were purely transient spinner clears (`"⠋ ...\r     "`)
    if (hadCrOverwrite && collapsed.length === 0) {
      continue
    }
    crCollapsed.push(collapsed)
  }

  const inferredNonZero =
    options?.exitNonZero ??
    (crCollapsed.length > 0 && NON_ZERO_STATUS_HEADER_RE.test(crCollapsed[0]!.trim()))
  const effectiveLines = inferredNonZero ? stripPnpmNonZeroPreamble(crCollapsed) : crCollapsed

  const joined = effectiveLines.join("\n").replace(REPEATED_BLANK_LINES_RE, "\n\n")
  return joined
}
