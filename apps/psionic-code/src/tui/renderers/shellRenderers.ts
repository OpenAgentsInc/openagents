/**
 * Shell (`Bash`) and filesystem search (`Glob`/`Grep`/`List`) renderers plus
 * `BashTailBuffer` for live streaming stdout/stderr rolling tails.
 */
import { StyledText, bold, dim, fg } from "@opentui/core"
import { PSIONIC_GLYPHS } from "../layout.ts"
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
  formatTruncationHint,
  getFriendlyToolName,
  makeLine,
  normalizeToolName,
  parseToolArgsObject,
  readStringArg,
  resolveEffectiveVisualState,
  splitNonTrailingLines,
  truncateOutputToVisualLines,
  truncateText,
  type BashTailLine,
  type BashTailStats,
  type ToolRenderContext,
  type ToolRenderInput,
  type ToolRenderLine,
  type ToolRenderPlan
} from "./renderShared.ts"

export type { BashTailLine, BashTailStats }

/**
 * Rolling stdout/stderr line buffer for streaming `Bash` tool calls.
 * Retains full bounded output while providing an instant O(N_tail) 5-line live tail.
 */
export class BashTailBuffer {
  private readonly maxRetainedLines: number
  private readonly lines: Array<BashTailLine> = []
  private stdoutPartial = ""
  private stderrPartial = ""
  private stdoutLines = 0
  private stderrLines = 0
  private totalBytes = 0

  constructor(maxRetainedLines: number = MAX_VERBOSE_OUTPUT_LINES) {
    this.maxRetainedLines = Math.max(10, Math.floor(maxRetainedLines))
  }

  private pushLine(stream: "stdout" | "stderr", text: string): void {
    const clean = text.endsWith("\r") ? text.slice(0, -1) : text
    this.lines.push({ stream, text: clean })
    if (stream === "stdout") this.stdoutLines += 1
    else this.stderrLines += 1
    if (this.lines.length > this.maxRetainedLines) {
      this.lines.shift()
    }
  }

  append(stream: "stdout" | "stderr", chunk: string): void {
    if (chunk.length === 0) return
    this.totalBytes += Buffer.byteLength(chunk, "utf8")
    const combined = (stream === "stdout" ? this.stdoutPartial : this.stderrPartial) + chunk
    const parts = combined.split("\n")
    const remainder = parts.pop() ?? ""
    for (const part of parts) {
      this.pushLine(stream, part)
    }
    if (stream === "stdout") this.stdoutPartial = remainder
    else this.stderrPartial = remainder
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
    if (this.stdoutPartial.length > 0) {
      all.push({ stream: "stdout", text: this.stdoutPartial })
    }
    if (this.stderrPartial.length > 0) {
      all.push({ stream: "stderr", text: this.stderrPartial })
    }
    const limit = Math.max(1, Math.floor(maxLines))
    const total = Math.max(all.length, this.stdoutLines + this.stderrLines)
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
    if (this.stdoutPartial.length > 0) out.push(this.stdoutPartial)
    return out.join("\n")
  }

  getFullStderr(): string {
    const out = this.lines.filter((l) => l.stream === "stderr").map((l) => l.text)
    if (this.stderrPartial.length > 0) out.push(this.stderrPartial)
    return out.join("\n")
  }

  getStats(): BashTailStats {
    const partialStdout = this.stdoutPartial.length > 0 ? 1 : 0
    const partialStderr = this.stderrPartial.length > 0 ? 1 : 0
    return {
      stdoutLines: this.stdoutLines + partialStdout,
      stderrLines: this.stderrLines + partialStderr,
      totalLines: this.stdoutLines + this.stderrLines + partialStdout + partialStderr,
      totalBytes: this.totalBytes
    }
  }
}

/**
 * `Bash` renderer (`S3-16`, `S3-20`):
 * - Running: 5-line rolling live tail + `+N lines` hidden count + elapsed/timeout/bytes +
 *   `(ctrl+b to run in background)`.
 * - Collapsed settled: 3-line stdout + red 3-line stderr + `… +N lines (ctrl+o to expand)` +
 *   exit code / backgrounded badges.
 * - Verbose settled (`Ctrl+O`): full stdout + red stderr.
 */
export function renderBashTool(input: ToolRenderInput, ctx: ToolRenderContext): ToolRenderPlan {
  const args = parseToolArgsObject(input)
  const command = readStringArg(args, ["command", "cmd"]) ?? input.summary ?? ""
  const argSummary = truncateText(command.replace(/\s+/g, " ").trim(), 100)

  if (input.state === "queued") {
    return finalizePlan(input, ctx, {
      displayName: "Bash",
      argSummary,
      lines: [makeLine(PSIONIC_GLYPHS.resultConnector, "Waiting…", "muted")]
    })
  }
  if (input.state === "awaiting-approval") {
    return finalizePlan(input, ctx, {
      displayName: "Bash",
      argSummary,
      lines: [makeLine(PSIONIC_GLYPHS.resultConnector, "Waiting for permission…", "warning")]
    })
  }

  const stdoutLines = splitNonTrailingLines(input.stdout ?? input.fullOutput)
  const stderrLines = splitNonTrailingLines(input.stderr)
  const lines: Array<ToolRenderLine> = []

  // Live streaming state: 5-line rolling tail + elapsed + (ctrl+b to run in background)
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
          PSIONIC_GLYPHS.resultConnector,
          `+${hiddenBeforeTail} ${hiddenBeforeTail === 1 ? "line" : "lines"}`,
          "muted"
        )
      )
    }

    visibleTail.forEach((entry, idx) => {
      const gutter = lines.length === 0 && idx === 0 ? PSIONIC_GLYPHS.resultConnector : "     "
      lines.push(
        makeLine(gutter, entry.text, entry.stream === "stderr" ? "error" : "secondary", {
          isStderr: entry.stream === "stderr"
        })
      )
    })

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
    metaParts.push("(ctrl+b to run in background)")
    const statusGutter = lines.length === 0 ? PSIONIC_GLYPHS.resultConnector : "     "
    lines.push(makeLine(statusGutter, metaParts.join(" · "), "muted"))

    return finalizePlan(input, ctx, {
      displayName: "Bash",
      argSummary,
      lines,
      truncatedLineCount: hiddenBeforeTail
    })
  }

  // Settled state
  const maxLinesPerStream = ctx.verbose ? MAX_VERBOSE_OUTPUT_LINES : MAX_COLLAPSED_OUTPUT_LINES
  const availableWidth = Math.max(20, (ctx.maxWidth ?? 96) - 7)
  let hiddenLines = 0

  if (stdoutLines.length > 0) {
    const stdoutSlice = ctx.verbose
      ? {
          lines: stdoutLines.slice(0, maxLinesPerStream),
          hiddenLines: Math.max(0, stdoutLines.length - maxLinesPerStream)
        }
      : truncateOutputToVisualLines(stdoutLines, maxLinesPerStream, availableWidth)
    stdoutSlice.lines.forEach((line, idx) => {
      const gutter = lines.length === 0 && idx === 0 ? PSIONIC_GLYPHS.resultConnector : "     "
      lines.push(makeLine(gutter, line, "secondary"))
    })
    hiddenLines += stdoutSlice.hiddenLines
  }

  if (stderrLines.length > 0) {
    const stderrSlice = ctx.verbose
      ? {
          lines: stderrLines.slice(0, maxLinesPerStream),
          hiddenLines: Math.max(0, stderrLines.length - maxLinesPerStream)
        }
      : truncateOutputToVisualLines(stderrLines, maxLinesPerStream, availableWidth)
    stderrSlice.lines.forEach((line, idx) => {
      const gutter = lines.length === 0 && idx === 0 ? PSIONIC_GLYPHS.resultConnector : "     "
      lines.push(makeLine(gutter, line, "error", { isStderr: true }))
    })
    hiddenLines += stderrSlice.hiddenLines
  }

  if (hiddenLines > 0) {
    lines.push(
      makeLine("     ", formatTruncationHint(hiddenLines), "muted", { isTruncationHint: true })
    )
  }

  if (lines.length === 0) {
    const fallbackPreview = input.preview?.trim()
    const timing =
      input.durationMs !== undefined ? ` · ${formatCompactDuration(input.durationMs)}` : ""
    const emptyText =
      fallbackPreview && fallbackPreview.length > 0
        ? `${fallbackPreview}${timing}`
        : `(No output)${timing}`
    lines.push(
      makeLine(
        PSIONIC_GLYPHS.resultConnector,
        emptyText,
        input.outcome === "error" || (input.exitCode !== undefined && input.exitCode !== 0)
          ? "error"
          : "muted"
      )
    )
  } else if (input.durationMs !== undefined && ctx.verbose) {
    const meta = [
      formatCompactDuration(input.durationMs),
      ...(input.totalBytes !== undefined ? [formatCompactBytes(input.totalBytes)] : [])
    ].join(" · ")
    lines.push(makeLine("     ", meta, "subtle"))
  }

  appendFeedbackLine(lines, input.feedback)

  return finalizePlan(input, ctx, {
    displayName: "Bash",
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
