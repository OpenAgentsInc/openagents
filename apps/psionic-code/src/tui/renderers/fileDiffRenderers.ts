/**
 * File & Notebook renderers: `Read`, `Edit`, `Write`, `NotebookRead`/`NotebookEdit`
 * with Myers inline diff (`DiffRenderable`), real 1-based `Edit` `startLine` lookup,
 * `Write` overwrite diffs, and single-footer truncation hygiene.
 */
import path from "node:path"
import { StyledText, bold, dim, fg } from "@opentui/core"
import {
  buildDiffRenderRows,
  buildInlineDiffFromPersistedDiff,
  buildStructuredInlineDiffFromToolArgs,
  detectDiffLanguage,
  formatDiffSummary,
  resolveEditStartLineInFile,
  resolveReadTreeSitterFiletype,
  type ClassifiedDiffLine,
  type DiffLanguage,
  type StructuredInlineDiff,
  type UnifiedDiffHunk
} from "../diff.ts"
import { PSIONIC_GLYPHS } from "../layout.ts"
import {
  MAX_COLLAPSED_OUTPUT_LINES,
  MAX_EDIT_COLLAPSED_DIFF_LINES,
  MAX_VERBOSE_OUTPUT_LINES,
  MAX_WRITE_PREVIEW_LINES,
  appendFeedbackLine,
  buildFileLinkUrl,
  buildPendingStateLines,
  buildSyntaxTintedLine,
  finalizePlan,
  formatCompactBytes,
  formatCompactDuration,
  formatTruncationHint,
  makeLine,
  normalizeToolName,
  parseToolArgsObject,
  readNumberArg,
  readRawToolOutput,
  readStringArg,
  resolveEffectiveExpansionMode,
  resolveEffectiveVisualState,
  resolveToolStatusBadge,
  splitNonTrailingLines,
  truncateText,
  tryParseJsonObject,
  type ToolCodePreviewBlock,
  type ToolRenderContext,
  type ToolRenderInput,
  type ToolRenderLine,
  type ToolRenderPlan,
  type ToolStatusBadge
} from "./renderShared.ts"

const MAX_FAILED_EDIT_EXCERPT_LINES = 5
const MAX_FAILED_EDIT_REASON_CHARS = 120

/** `Read` / `read_file` / `read_pdf` renderer (`S3-21`). */
export function renderReadTool(input: ToolRenderInput, ctx: ToolRenderContext): ToolRenderPlan {
  const args = parseToolArgsObject(input)
  const info = input.readInfo
  const filePath =
    info?.filePath ??
    readStringArg(args, ["filePath", "file_path", "path"]) ??
    input.summary ??
    ""
  const displayName = "Read"

  const offset = info?.startLine ?? readNumberArg(args, ["offset", "startLine", "start_line"])
  const limit = readNumberArg(args, ["limit", "maxLines", "max_lines"])
  const endLine =
    info?.endLine ??
    (offset !== undefined && limit !== undefined ? offset + limit - 1 : undefined)
  const pageRange = info?.pageRange ?? readStringArg(args, ["pages", "pageRange"])

  let argSummary = filePath
  if (pageRange) {
    argSummary = `${filePath} (pages ${pageRange})`
  } else if (offset !== undefined && endLine !== undefined) {
    argSummary = `${filePath}:${offset}-${endLine}`
  } else if (offset !== undefined) {
    argSummary = `${filePath}:${offset}`
  }

  const headerLinkUrl =
    ctx.enableLinks !== false ? buildFileLinkUrl(filePath, ctx.cwd) : undefined

  const pending = buildPendingStateLines(input, "Reading…")
  if (pending) {
    return finalizePlan(input, ctx, { displayName, argSummary, headerLinkUrl, lines: pending })
  }

  const lines: Array<ToolRenderLine> = []
  const mode = resolveEffectiveExpansionMode(ctx)
  const isExpanded = mode === "expanded"
  const effectiveState = resolveEffectiveVisualState(input.state, input.outcome)
  if (effectiveState === "error" || effectiveState === "warning") {
    const errText = (input.stderr ?? input.fullOutput ?? input.preview ?? "Read failed").trim()
    const cleanErr = /ENOENT|no such file|not found/i.test(errText) && !isExpanded
      ? "File not found"
      : errText
    const errLines = splitNonTrailingLines(cleanErr)
    const cap = isExpanded
      ? MAX_VERBOSE_OUTPUT_LINES
      : mode === "preview"
        ? MAX_WRITE_PREVIEW_LINES
        : MAX_COLLAPSED_OUTPUT_LINES
    const shown = errLines.slice(0, cap)
    shown.forEach((line, idx) => {
      lines.push(
        makeLine(
          idx === 0 ? PSIONIC_GLYPHS.resultConnector : "     ",
          line,
          effectiveState === "warning" ? "warning" : "error"
        )
      )
    })
    const hidden = Math.max(0, errLines.length - shown.length)
    if (hidden > 0) {
      lines.push(
        makeLine("     ", formatTruncationHint(hidden), "muted", { isTruncationHint: true })
      )
    }
    return finalizePlan(input, ctx, {
      displayName,
      argSummary,
      headerLinkUrl,
      lines,
      truncatedLineCount: hidden
    })
  }

  const timing =
    input.durationMs !== undefined ? ` · ${formatCompactDuration(input.durationMs)}` : ""
  if (info?.unchanged) {
    lines.push(
      makeLine(
        PSIONIC_GLYPHS.resultConnector,
        `Unchanged since last read${timing}`,
        "muted"
      )
    )
    return finalizePlan(input, ctx, { displayName, argSummary, headerLinkUrl, lines })
  }

  if (info?.mediaKind === "image") {
    const dims =
      info.widthPx && info.heightPx ? `${info.widthPx}×${info.heightPx}` : "image"
    const size = info.byteSize !== undefined ? ` · ${formatCompactBytes(info.byteSize)}` : ""
    const text = `Read image (${dims}${size})${timing}`
    lines.push(
      makeLine(PSIONIC_GLYPHS.resultConnector, text, "secondary", {
        styled: new StyledText([
          fg(ctx.theme.text.secondary)("Read "),
          bold(fg(ctx.theme.text.primary)("image")),
          fg(ctx.theme.text.muted)(` (${dims}${size})${timing}`)
        ])
      })
    )
    return finalizePlan(input, ctx, { displayName, argSummary, headerLinkUrl, lines })
  }

  if (info?.mediaKind === "pdf" || normalizeToolName(input.name) === "read_pdf") {
    const pages =
      info?.pageCount !== undefined
        ? `${info.pageCount} pages`
        : pageRange
          ? `pages ${pageRange}`
          : "PDF"
    const size = info?.byteSize !== undefined ? ` · ${formatCompactBytes(info.byteSize)}` : ""
    const text = `Read PDF (${pages}${size})${timing}`
    lines.push(
      makeLine(PSIONIC_GLYPHS.resultConnector, text, "secondary", {
        styled: new StyledText([
          fg(ctx.theme.text.secondary)("Read "),
          bold(fg(ctx.theme.text.primary)(pages)),
          fg(ctx.theme.text.muted)(`${size}${timing}`)
        ])
      })
    )
    return finalizePlan(input, ctx, { displayName, argSummary, headerLinkUrl, lines })
  }

  const outputLines = splitNonTrailingLines(input.fullOutput)
  const lineCount =
    info?.linesRead ??
    info?.totalLines ??
    input.totalLines ??
    (outputLines.length > 0 ? outputLines.length : undefined)

  if (lineCount !== undefined) {
    const noun = lineCount === 1 ? "line" : "lines"
    const summaryText = `Read ${lineCount} ${noun}${timing}`
    lines.push(
      makeLine(PSIONIC_GLYPHS.resultConnector, summaryText, "secondary", {
        styled: new StyledText([
          fg(ctx.theme.text.secondary)("Read "),
          bold(fg(ctx.theme.text.primary)(String(lineCount))),
          fg(ctx.theme.text.secondary)(` ${noun}`),
          ...(timing ? [fg(ctx.theme.text.muted)(timing)] : [])
        ])
      })
    )
  } else {
    const fallback = (input.preview ?? "Done").trim()
    lines.push(makeLine(PSIONIC_GLYPHS.resultConnector, `${fallback}${timing}`, "secondary"))
  }

  let truncated = 0
  let codePreview: ToolCodePreviewBlock | undefined
  if ((mode === "preview" || isExpanded) && outputLines.length > 0) {
    const language = detectDiffLanguage(filePath)
    const cap = isExpanded ? MAX_VERBOSE_OUTPUT_LINES : MAX_WRITE_PREVIEW_LINES
    const shown = outputLines.slice(0, cap)
    const baseLine = offset ?? 1
    const gutterWidth = String(baseLine + shown.length).length
    shown.forEach((content, idx) => {
      const ln = String(baseLine + idx).padStart(gutterWidth, " ")
      lines.push(
        makeLine("     ", `${ln} │ ${content}`, "secondary", {
          styled: new StyledText([
            dim(fg(ctx.theme.text.subtle)(`${ln} │ `)),
            ...buildSyntaxTintedLine(content, language, ctx.theme).chunks
          ]),
          ...(isExpanded ? { isCodePreviewFallback: true } : {})
        })
      )
    })
    truncated = Math.max(0, outputLines.length - shown.length)
    if (truncated > 0 && !isExpanded) {
      lines.push(
        makeLine("     ", formatTruncationHint(truncated), "muted", { isTruncationHint: true })
      )
    }
    if (isExpanded) {
      const filetype = resolveReadTreeSitterFiletype(filePath)
      if (filetype !== undefined) {
        codePreview = {
          content: shown.join("\n"),
          ...(filePath ? { filePath } : {}),
          filetype,
          startLine: baseLine
        }
      }
    }
  }

  return finalizePlan(input, ctx, {
    displayName,
    argSummary,
    headerLinkUrl,
    lines,
    ...(codePreview !== undefined ? { codePreview } : {}),
    truncatedLineCount: truncated
  })
}

function extractEditFailureReason(rawError: string): string {
  const trimmed = rawError.trim()
  if (!trimmed) return "Edit failed"
  if (/not found|could not find|no match|does not exist/i.test(trimmed)) {
    return "oldString not found"
  }
  const timesMatch = /(?:found|matched)\s+(\d+)\s+times/i.exec(trimmed)
  if (timesMatch?.[1]) {
    return `matched ${timesMatch[1]} times — ambiguous`
  }
  const countMatch = /\b(\d+)\s+(?:matches|occurrences)\b/i.exec(trimmed)
  if (countMatch?.[1] && Number.parseInt(countMatch[1], 10) > 1) {
    return `matched ${countMatch[1]} times — ambiguous`
  }
  if (/multiple\s+(?:matches|occurrences)|ambiguous/i.test(trimmed)) {
    return "matched multiple times — ambiguous"
  }
  const firstLine =
    splitNonTrailingLines(trimmed)
      .map((l) => l.trim())
      .find((l) => l.length > 0) ?? trimmed
  return truncateText(firstLine, MAX_FAILED_EDIT_REASON_CHARS)
}

function readRawEditOldString(args: Readonly<Record<string, unknown>>): string | undefined {
  if (typeof args.oldString === "string") return args.oldString
  if (typeof args.old_string === "string") return args.old_string
  return undefined
}

function isReplaceAllEditArgs(args: Readonly<Record<string, unknown>>): boolean {
  return args.replaceAll === true || args.replace_all === true
}

function resolveEditLifecycleBadge(
  input: ToolRenderInput,
  effectiveState: ReturnType<typeof resolveEffectiveVisualState>,
  args: Readonly<Record<string, unknown>>,
  hunkCount: number
): ToolStatusBadge | undefined {
  if (effectiveState !== "success" || resolveToolStatusBadge(input) !== undefined) {
    return undefined
  }
  const isReplaceAll = isReplaceAllEditArgs(args)
  if (isReplaceAll && hunkCount > 1) {
    return { label: `replaceAll · ${hunkCount} hunks`, tone: "info" }
  }
  if (isReplaceAll) {
    return { label: "replaceAll", tone: "info" }
  }
  if (hunkCount > 1) {
    return { label: `${hunkCount} hunks`, tone: "muted" }
  }
  return undefined
}

/** `Edit` / `edit_file` renderer with Myers diff integration, failure diagnostics & lifecycle badges. */
export function renderEditTool(input: ToolRenderInput, ctx: ToolRenderContext): ToolRenderPlan {
  const args = parseToolArgsObject(input)
  const filePath =
    input.persistedDiff?.filePath ??
    readStringArg(args, ["filePath", "file_path", "path"]) ??
    input.summary ??
    ""
  const headerLinkUrl =
    ctx.enableLinks !== false ? buildFileLinkUrl(filePath, ctx.cwd) : undefined

  const pending = buildPendingStateLines(input, "Editing…")
  if (pending) {
    return finalizePlan(input, ctx, {
      displayName: "Edit",
      argSummary: filePath,
      headerLinkUrl,
      lines: pending
    })
  }

  const lines: Array<ToolRenderLine> = []
  const mode = resolveEffectiveExpansionMode(ctx)
  const timing =
    input.durationMs !== undefined ? ` · ${formatCompactDuration(input.durationMs)}` : ""
  const effectiveState = resolveEffectiveVisualState(input.state, input.outcome)

  // CRITICAL (F4): Check failed-edit diagnostic banner BEFORE computing inlineDiff,
  // because failed edits still carry rawArgs (oldString/newString) and would otherwise
  // show a misleading "Added N lines, removed M lines" diff. Rejected/permission-denied
  // edits have effectiveState === "warning" and stay on the inlineDiff preview path.
  if (effectiveState === "error") {
    const rawError = (input.stderr ?? input.fullOutput ?? input.preview ?? "Edit failed").trim()
    const reason = extractEditFailureReason(rawError)
    lines.push(
      makeLine(PSIONIC_GLYPHS.resultConnector, `Edit failed · ${reason}${timing}`, "error", {
        styled: new StyledText([
          fg(ctx.theme.feedback.error)("Edit failed · "),
          bold(fg(ctx.theme.feedback.error)(reason)),
          ...(timing ? [fg(ctx.theme.text.muted)(timing)] : [])
        ])
      })
    )

    const rawOldStr = readRawEditOldString(args)
    let hiddenExcerpt = 0
    if (rawOldStr && rawOldStr.trim().length > 0) {
      const excerptLines = splitNonTrailingLines(rawOldStr)
      const cap = mode === "expanded" ? excerptLines.length : MAX_FAILED_EDIT_EXCERPT_LINES
      const shown = excerptLines.slice(0, cap)
      for (const excerptLine of shown) {
        lines.push(makeLine("  │  ", excerptLine, "muted"))
      }
      hiddenExcerpt = Math.max(0, excerptLines.length - shown.length)
      if (hiddenExcerpt > 0) {
        lines.push(
          makeLine(
            "     ",
            `… +${hiddenExcerpt} more ${hiddenExcerpt === 1 ? "line" : "lines"}`,
            "muted",
            { isTruncationHint: true }
          )
        )
      }
    }

    appendFeedbackLine(lines, input.feedback)
    return finalizePlan(input, ctx, {
      displayName: "Edit",
      argSummary: filePath,
      headerLinkUrl,
      lines,
      truncatedLineCount: hiddenExcerpt
    })
  }

  const maxDiffLines =
    mode === "expanded"
      ? MAX_VERBOSE_OUTPUT_LINES
      : mode === "preview"
        ? MAX_EDIT_COLLAPSED_DIFF_LINES * 2
        : MAX_EDIT_COLLAPSED_DIFF_LINES
  const explicitStartLine =
    readNumberArg(args, ["startLine", "start_line"]) ?? input.readInfo?.startLine
  const oldStrArg = readStringArg(args, ["oldString", "old_string"])
  const newStrArg = readStringArg(args, ["newString", "new_string"])
  const inferredStartLine =
    explicitStartLine === undefined &&
    input.persistedDiff?.startLine === undefined &&
    filePath.length > 0 &&
    (oldStrArg !== undefined || newStrArg !== undefined)
      ? resolveEditStartLineInFile(filePath, oldStrArg ?? "", newStrArg, ctx.cwd)
      : undefined
  const resolvedStartLine = explicitStartLine ?? inferredStartLine

  const rawArgs = input.rawArgs ?? (input.args ? JSON.stringify(input.args) : undefined)
  const inlineDiff = input.persistedDiff
    ? buildInlineDiffFromPersistedDiff(input.persistedDiff, {
        maxLines: maxDiffLines,
        ...(resolvedStartLine !== undefined ? { startLine: resolvedStartLine } : {}),
        omitTruncationLine: true
      })
    : rawArgs
      ? buildStructuredInlineDiffFromToolArgs("edit", rawArgs, {
          maxLines: maxDiffLines,
          ...(resolvedStartLine !== undefined ? { startLine: resolvedStartLine } : {}),
          cwd: ctx.cwd,
          omitTruncationLine: true
        })
      : undefined

  if (inlineDiff) {
    const summaryText = `${inlineDiff.summary}${timing}`
    const prefix =
      input.outcome === "rejected" || input.outcome === "permission-denied"
        ? "Proposed edit rejected · "
        : ""
    lines.push(
      makeLine(
        PSIONIC_GLYPHS.resultConnector,
        `${prefix}${summaryText}`,
        prefix ? "warning" : "secondary",
        {
          styled: new StyledText([
            ...(prefix ? [fg(ctx.theme.feedback.warning)(prefix)] : []),
            bold(fg(ctx.theme.text.primary)(inlineDiff.summary)),
            ...(timing ? [fg(ctx.theme.text.muted)(timing)] : [])
          ])
        }
      )
    )
    appendFeedbackLine(lines, input.feedback)

    const diffRenderPlan = buildDiffRenderRows(inlineDiff.lines, ctx.theme, {
      filePath: inlineDiff.filePath || filePath,
      language: inlineDiff.language,
      showLineNumbers: true,
      showSummary: false,
      omitTruncationFooter: true
    })
    const totalFlattenedLines =
      inlineDiff.hunks.reduce((sum, h) => sum + h.lines.length, 0) +
      Math.max(0, inlineDiff.hunks.length - 1)
    const truncated = inlineDiff.truncated
      ? Math.max(1, totalFlattenedLines - Math.min(totalFlattenedLines, maxDiffLines))
      : 0
    if (truncated > 0 && mode !== "expanded") {
      lines.push(
        makeLine("     ", formatTruncationHint(truncated), "muted", { isTruncationHint: true })
      )
    }

    const lifecycleBadge = resolveEditLifecycleBadge(
      input,
      effectiveState,
      args,
      inlineDiff.hunks.length
    )

    return finalizePlan(input, ctx, {
      displayName: "Edit",
      argSummary: filePath || inlineDiff.filePath,
      headerLinkUrl,
      ...(lifecycleBadge !== undefined ? { badge: lifecycleBadge } : {}),
      lines,
      inlineDiff,
      diffRenderPlan,
      truncatedLineCount: truncated
    })
  }

  const fallback =
    (input.stderr ?? input.preview ?? input.fullOutput ?? "Edit completed").trim()
  lines.push(
    makeLine(
      PSIONIC_GLYPHS.resultConnector,
      `${fallback}${timing}`,
      effectiveState === "warning" ? "warning" : "secondary"
    )
  )
  appendFeedbackLine(lines, input.feedback)
  const fallbackBadge = resolveEditLifecycleBadge(input, effectiveState, args, 0)
  return finalizePlan(input, ctx, {
    displayName: "Edit",
    argSummary: filePath,
    headerLinkUrl,
    ...(fallbackBadge !== undefined ? { badge: fallbackBadge } : {}),
    lines
  })
}

/** `Write` / `write_file` renderer: syntax preview for new files, Myers diff for overwrites. */
export function renderWriteTool(input: ToolRenderInput, ctx: ToolRenderContext): ToolRenderPlan {
  const args = parseToolArgsObject(input)
  const filePath =
    input.persistedDiff?.filePath ??
    readStringArg(args, ["filePath", "file_path", "path"]) ??
    input.summary ??
    ""
  const headerLinkUrl =
    ctx.enableLinks !== false ? buildFileLinkUrl(filePath, ctx.cwd) : undefined

  const pending = buildPendingStateLines(input, "Writing…")
  if (pending) {
    return finalizePlan(input, ctx, {
      displayName: "Write",
      argSummary: filePath,
      headerLinkUrl,
      lines: pending
    })
  }

  const timing =
    input.durationMs !== undefined ? ` · ${formatCompactDuration(input.durationMs)}` : ""
  const effectiveState = resolveEffectiveVisualState(input.state, input.outcome)
  const lines: Array<ToolRenderLine> = []

  if (effectiveState === "error") {
    const errText = (input.stderr ?? input.preview ?? "Write failed").trim()
    lines.push(makeLine(PSIONIC_GLYPHS.resultConnector, `${errText}${timing}`, "error"))
    appendFeedbackLine(lines, input.feedback)
    return finalizePlan(input, ctx, {
      displayName: "Write",
      argSummary: filePath,
      headerLinkUrl,
      lines
    })
  }

  const rawArgs = input.rawArgs ?? (input.args ? JSON.stringify(input.args) : undefined)
  const mode = resolveEffectiveExpansionMode(ctx)
  const statusBadge = resolveToolStatusBadge(input)
  const maxDiffLines =
    mode === "expanded"
      ? MAX_VERBOSE_OUTPUT_LINES
      : mode === "preview"
        ? MAX_EDIT_COLLAPSED_DIFF_LINES * 2
        : MAX_EDIT_COLLAPSED_DIFF_LINES
  const argStartLine =
    readNumberArg(args, ["startLine", "start_line"]) ?? input.readInfo?.startLine
  const persistedIsOverwrite =
    input.persistedDiff !== undefined &&
    (input.persistedDiff.removedLines > 0 ||
      input.persistedDiff.hunks.some((h) => h.oldCount > 0))
  const explicitOldContent = readStringArg(args, [
    "oldContent",
    "old_content",
    "oldString",
    "old_string"
  ])

  const overwriteCandidate = persistedIsOverwrite
    ? buildInlineDiffFromPersistedDiff(input.persistedDiff!, {
        maxLines: maxDiffLines,
        ...(argStartLine !== undefined ? { startLine: argStartLine } : {}),
        omitTruncationLine: true
      })
    : rawArgs
      ? buildStructuredInlineDiffFromToolArgs("write", rawArgs, {
          maxLines: maxDiffLines,
          ...(argStartLine !== undefined ? { startLine: argStartLine } : {}),
          ...(explicitOldContent !== undefined ? { oldContent: explicitOldContent } : {}),
          cwd: ctx.cwd,
          omitTruncationLine: true
        })
      : undefined

  const isOverwriteDiff =
    overwriteCandidate !== undefined &&
    (persistedIsOverwrite ||
      explicitOldContent !== undefined ||
      overwriteCandidate.removedLines > 0 ||
      overwriteCandidate.hunks.some((h) => h.oldCount > 0))

  if (isOverwriteDiff && overwriteCandidate) {
    lines.push(
      makeLine(
        PSIONIC_GLYPHS.resultConnector,
        `${overwriteCandidate.summary}${timing}`,
        "secondary",
        {
          styled: new StyledText([
            bold(fg(ctx.theme.text.primary)(overwriteCandidate.summary)),
            ...(timing ? [fg(ctx.theme.text.muted)(timing)] : [])
          ])
        }
      )
    )
    appendFeedbackLine(lines, input.feedback)
    const diffRenderPlan = buildDiffRenderRows(overwriteCandidate.lines, ctx.theme, {
      filePath: overwriteCandidate.filePath || filePath,
      language: overwriteCandidate.language,
      showLineNumbers: true,
      showSummary: false,
      omitTruncationFooter: true
    })
    const totalFlattenedLines =
      overwriteCandidate.hunks.reduce((sum, h) => sum + h.lines.length, 0) +
      Math.max(0, overwriteCandidate.hunks.length - 1)
    const truncated = overwriteCandidate.truncated
      ? Math.max(1, totalFlattenedLines - Math.min(totalFlattenedLines, maxDiffLines))
      : 0
    if (truncated > 0 && mode !== "expanded") {
      lines.push(
        makeLine("     ", formatTruncationHint(truncated), "muted", { isTruncationHint: true })
      )
    }
    const overwriteBadge: ToolStatusBadge | undefined =
      effectiveState === "success" && statusBadge === undefined
        ? { label: "Overwritten", tone: "info" }
        : undefined
    return finalizePlan(input, ctx, {
      displayName: "Write",
      argSummary: filePath || overwriteCandidate.filePath,
      headerLinkUrl,
      ...(overwriteBadge !== undefined ? { badge: overwriteBadge } : {}),
      lines,
      inlineDiff: overwriteCandidate,
      diffRenderPlan,
      truncatedLineCount: truncated
    })
  }

  // New-file syntax-tinted preview path (10-line cap collapsed, 20 preview, full in expanded)
  const contentRaw =
    (typeof args.content === "string" ? args.content : undefined) ?? input.fullOutput
  const writtenLines =
    contentRaw !== undefined
      ? contentRaw.length > 0
        ? contentRaw.replace(/\r\n/g, "\n").split("\n")
        : []
      : []

  const totalCount = writtenLines.length || input.totalLines || 0
  const noun = totalCount === 1 ? "line" : "lines"
  const headerText =
    totalCount > 0
      ? `Wrote ${totalCount} ${noun} to ${filePath || "file"}${timing}`
      : `${(input.preview ?? "Wrote file").trim()}${timing}`

  lines.push(
    makeLine(PSIONIC_GLYPHS.resultConnector, headerText, "secondary", {
      styled:
        totalCount > 0
          ? new StyledText([
              fg(ctx.theme.text.secondary)("Wrote "),
              bold(fg(ctx.theme.text.primary)(String(totalCount))),
              fg(ctx.theme.text.secondary)(` ${noun} to `),
              bold(fg(ctx.theme.text.primary)(filePath || "file")),
              ...(timing ? [fg(ctx.theme.text.muted)(timing)] : [])
            ])
          : undefined
    })
  )

  const language = detectDiffLanguage(filePath)
  const cap =
    mode === "expanded"
      ? MAX_VERBOSE_OUTPUT_LINES
      : mode === "preview"
        ? MAX_WRITE_PREVIEW_LINES * 2
        : MAX_WRITE_PREVIEW_LINES
  const shown = writtenLines.slice(0, cap)
  const gutterWidth = Math.max(2, String(shown.length).length)

  shown.forEach((lineText, idx) => {
    const lineNum = String(idx + 1).padStart(gutterWidth, " ")
    const tinted = buildSyntaxTintedLine(lineText, language, ctx.theme)
    lines.push(
      makeLine("     ", `${lineNum} │ ${lineText}`, "secondary", {
        styled: new StyledText([
          dim(fg(ctx.theme.text.subtle)(`${lineNum} │ `)),
          ...tinted.chunks
        ])
      })
    )
  })

  const hidden = Math.max(0, writtenLines.length - shown.length)
  if (hidden > 0) {
    lines.push(
      makeLine("     ", formatTruncationHint(hidden), "muted", { isTruncationHint: true })
    )
  }
  appendFeedbackLine(lines, input.feedback)

  const createdBadge: ToolStatusBadge | undefined =
    effectiveState === "success" && statusBadge === undefined
      ? { label: "Created", tone: "success" }
      : undefined

  return finalizePlan(input, ctx, {
    displayName: "Write",
    argSummary: filePath,
    headerLinkUrl,
    ...(createdBadge !== undefined ? { badge: createdBadge } : {}),
    lines,
    truncatedLineCount: hidden
  })
}

// ---------------------------------------------------------------------------
// Same-File Multi-Edit Coalescing (`GB-06`, #14862)
// ---------------------------------------------------------------------------

export interface CoalescedEditGroup {
  readonly groupId: string
  readonly filePath: string
  readonly canonicalPath: string
  readonly calls: ReadonlyArray<ToolRenderInput>
  readonly addedLines: number
  readonly removedLines: number
  readonly editCount: number
  readonly combinedDiff: StructuredInlineDiff
}

export type CoalescedToolItem =
  | { readonly kind: "call"; readonly call: ToolRenderInput }
  | { readonly kind: "coalesced-edit"; readonly group: CoalescedEditGroup }

interface CoalesceableEditCandidate {
  readonly call: ToolRenderInput
  readonly filePath: string
  readonly canonicalPath: string
  readonly diff: StructuredInlineDiff
}

function canonicalizeEditPath(filePath: string, cwd?: string): string {
  const trimmed = filePath.trim()
  if (cwd && cwd.trim().length > 0) {
    return path.resolve(cwd, trimmed)
  }
  return path.normalize(trimmed)
}

function buildUncappedEditDiffForCoalescing(
  call: ToolRenderInput,
  cwd?: string
): CoalesceableEditCandidate | undefined {
  const lower = normalizeToolName(call.name)
  if (lower !== "edit" && lower !== "edit_file") return undefined
  if (call.state === "running" || call.state === "queued" || call.state === "awaiting-approval") {
    return undefined
  }
  const effectiveState = resolveEffectiveVisualState(call.state, call.outcome)
  if (effectiveState !== "success") return undefined
  if (
    call.outcome === "error" ||
    call.outcome === "rejected" ||
    call.outcome === "permission-denied" ||
    call.outcome === "interrupted" ||
    call.outcome === "hook-blocked"
  ) {
    return undefined
  }
  if (call.exitCode !== undefined && call.exitCode !== 0) return undefined

  const args = parseToolArgsObject(call)
  const filePath = (
    call.persistedDiff?.filePath ??
    readStringArg(args, ["filePath", "file_path", "path"]) ??
    call.summary ??
    ""
  ).trim()
  if (!filePath) return undefined

  const explicitStartLine =
    readNumberArg(args, ["startLine", "start_line"]) ?? call.readInfo?.startLine
  const oldStrArg = readStringArg(args, ["oldString", "old_string"])
  const newStrArg = readStringArg(args, ["newString", "new_string"])
  const inferredStartLine =
    explicitStartLine === undefined &&
    call.persistedDiff?.startLine === undefined &&
    (oldStrArg !== undefined || newStrArg !== undefined)
      ? resolveEditStartLineInFile(filePath, oldStrArg ?? "", newStrArg, cwd)
      : undefined
  const resolvedStartLine = explicitStartLine ?? inferredStartLine

  const rawArgs = call.rawArgs ?? (call.args ? JSON.stringify(call.args) : undefined)
  const diff = call.persistedDiff
    ? buildInlineDiffFromPersistedDiff(call.persistedDiff, {
        ...(resolvedStartLine !== undefined ? { startLine: resolvedStartLine } : {}),
        omitTruncationLine: true
      })
    : rawArgs
      ? buildStructuredInlineDiffFromToolArgs("edit", rawArgs, {
          ...(resolvedStartLine !== undefined ? { startLine: resolvedStartLine } : {}),
          cwd,
          omitTruncationLine: true
        })
      : undefined

  if (!diff || diff.hunks.length === 0) return undefined
  return {
    call,
    filePath,
    canonicalPath: canonicalizeEditPath(filePath, cwd),
    diff
  }
}

function flattenCoalescedHunks(
  hunks: ReadonlyArray<UnifiedDiffHunk>,
  filePath: string,
  language: DiffLanguage | undefined
): ReadonlyArray<ClassifiedDiffLine> {
  const lines: Array<ClassifiedDiffLine> = []
  const meta = {
    ...(filePath ? { filePath } : {}),
    ...(language !== undefined ? { language } : {})
  }
  hunks.forEach((hunk, hIdx) => {
    if (hIdx > 0) {
      lines.push({
        kind: "hunk",
        text: hunk.header,
        content: hunk.header,
        ...meta
      })
    }
    for (const line of hunk.lines) {
      const prefix = line.kind === "add" ? "+ " : line.kind === "del" ? "- " : "  "
      lines.push({
        kind: line.kind,
        text: `${prefix}${line.content}`,
        content: line.content,
        ...meta,
        ...(line.oldLineNumber !== undefined ? { oldLineNumber: line.oldLineNumber } : {}),
        ...(line.newLineNumber !== undefined ? { newLineNumber: line.newLineNumber } : {}),
        ...(line.wordSegments !== undefined ? { wordSegments: line.wordSegments } : {})
      })
    }
  })
  return lines
}

function buildCoalescedEditGroup(
  run: ReadonlyArray<CoalesceableEditCandidate>,
  turnId?: string
): CoalescedEditGroup {
  const first = run[0]!
  const groupId = turnId
    ? `coalesced-edit:${turnId}:${first.call.id}`
    : `coalesced-edit:${first.call.id}`
  const calls = run.map((item) => item.call)
  const addedLines = run.reduce((sum, item) => sum + item.diff.addedLines, 0)
  const removedLines = run.reduce((sum, item) => sum + item.diff.removedLines, 0)
  const editCount = calls.length
  const hunks: Array<UnifiedDiffHunk> = []
  for (const item of run) {
    hunks.push(...item.diff.hunks)
  }
  const language =
    run.find((item) => item.diff.language !== undefined)?.diff.language ??
    detectDiffLanguage(first.filePath)
  const lines = flattenCoalescedHunks(hunks, first.filePath, language)
  const summary = `${formatDiffSummary(addedLines, removedLines)} · +${addedLines} / -${removedLines} · ${editCount} edits`
  const startLine = first.diff.startLine
  const combinedDiff: StructuredInlineDiff = {
    filePath: first.filePath,
    toolName: "edit",
    ...(language !== undefined ? { language } : {}),
    ...(startLine !== undefined ? { startLine } : {}),
    addedLines,
    removedLines,
    summary,
    hunks,
    lines,
    truncated: false
  }
  return {
    groupId,
    filePath: first.filePath,
    canonicalPath: first.canonicalPath,
    calls,
    addedLines,
    removedLines,
    editCount,
    combinedDiff
  }
}

/**
 * Coalesces 2+ consecutive settled, successful `edit` / `edit_file` calls targeting
 * the same canonical file path into a single `CoalescedEditGroup`. Never coalesces
 * across failed, rejected, or running edits, or across any non-edit tool call.
 */
export function coalesceAdjacentFileEdits(
  calls: ReadonlyArray<ToolRenderInput>,
  cwd?: string,
  turnId?: string
): ReadonlyArray<CoalescedToolItem> {
  const result: Array<CoalescedToolItem> = []
  let pending: Array<CoalesceableEditCandidate> = []

  const flush = (): void => {
    if (pending.length === 0) return
    if (pending.length === 1) {
      result.push({ kind: "call", call: pending[0]!.call })
    } else {
      result.push({ kind: "coalesced-edit", group: buildCoalescedEditGroup(pending, turnId) })
    }
    pending = []
  }

  for (const call of calls) {
    const candidate = buildUncappedEditDiffForCoalescing(call, cwd)
    if (!candidate) {
      flush()
      result.push({ kind: "call", call })
      continue
    }
    if (pending.length > 0 && pending[0]!.canonicalPath !== candidate.canonicalPath) {
      flush()
    }
    pending.push(candidate)
  }
  flush()
  return result
}

/**
 * Renders a `CoalescedEditGroup` into a single `Edit(filePath)` `ToolRenderPlan` with
 * combined `+N / -M · K edits` stats, `K edits` badge, stacked hunks with `@@` separators,
 * and 3-state expansion (`collapsed`, `preview`, `expanded` with per-edit `Edit 1/K` rows).
 */
export function renderCoalescedEditGroup(
  group: CoalescedEditGroup,
  ctx: ToolRenderContext
): ToolRenderPlan {
  const mode = resolveEffectiveExpansionMode(ctx)
  const headerLinkUrl =
    ctx.enableLinks !== false ? buildFileLinkUrl(group.filePath, ctx.cwd) : undefined
  const hasDuration = group.calls.some((c) => c.durationMs !== undefined)
  const totalDurationMs = group.calls.reduce(
    (sum, c) => (c.durationMs !== undefined ? sum + c.durationMs : sum),
    0
  )
  const timing = hasDuration ? ` · ${formatCompactDuration(totalDurationMs)}` : ""
  const baseSummary = formatDiffSummary(group.addedLines, group.removedLines)
  const summaryText = `${group.combinedDiff.summary}${timing}`

  const lines: Array<ToolRenderLine> = [
    makeLine(PSIONIC_GLYPHS.resultConnector, summaryText, "secondary", {
      styled: new StyledText([
        bold(fg(ctx.theme.text.primary)(baseSummary)),
        fg(ctx.theme.text.muted)(" · "),
        bold(fg(ctx.theme.feedback.success)(`+${group.addedLines}`)),
        fg(ctx.theme.text.muted)(" / "),
        bold(fg(ctx.theme.feedback.error)(`-${group.removedLines}`)),
        fg(ctx.theme.text.muted)(` · ${group.editCount} edits${timing}`)
      ])
    })
  ]

  let displayedDiff: StructuredInlineDiff = group.combinedDiff
  let hiddenCount = 0

  if (mode === "expanded") {
    group.calls.forEach((call, idx) => {
      const candidate = buildUncappedEditDiffForCoalescing(call, ctx.cwd)
      const callAdded = candidate?.diff.addedLines ?? 0
      const callRemoved = candidate?.diff.removedLines ?? 0
      const callSummary = candidate
        ? `${formatDiffSummary(callAdded, callRemoved)} (+${callAdded} / -${callRemoved})`
        : "Applied edit"
      const hunkHeader = candidate?.diff.hunks[0]?.header
      const callTiming =
        call.durationMs !== undefined ? ` · ${formatCompactDuration(call.durationMs)}` : ""
      const label = `Edit ${idx + 1}/${group.editCount}`
      const detail = `${label} · ${callSummary}${hunkHeader ? ` ${hunkHeader}` : ""}${callTiming}`
      lines.push(
        makeLine("     ", detail, "muted", {
          styled: new StyledText([
            bold(fg(ctx.theme.text.secondary)(label)),
            fg(ctx.theme.text.muted)(` · ${callSummary}`),
            ...(hunkHeader ? [dim(fg(ctx.theme.syntax.type)(` ${hunkHeader}`))] : []),
            ...(callTiming ? [fg(ctx.theme.text.subtle)(callTiming)] : [])
          ])
        })
      )
    })
  } else {
    const maxDiffLines =
      mode === "preview" ? MAX_EDIT_COLLAPSED_DIFF_LINES * 2 : MAX_EDIT_COLLAPSED_DIFF_LINES
    const allLines = group.combinedDiff.lines
    if (allLines.length > maxDiffLines) {
      const sliced = allLines.slice(0, maxDiffLines)
      hiddenCount = allLines.length - sliced.length
      displayedDiff = {
        ...group.combinedDiff,
        lines: sliced,
        truncated: true
      }
      lines.push(
        makeLine("     ", formatTruncationHint(hiddenCount), "muted", { isTruncationHint: true })
      )
    }
  }

  const diffRenderPlan = buildDiffRenderRows(displayedDiff.lines, ctx.theme, {
    filePath: group.filePath,
    language: displayedDiff.language,
    showLineNumbers: true,
    showSummary: false,
    omitTruncationFooter: true
  })

  const representativeInput: ToolRenderInput = {
    id: group.groupId,
    name: "edit",
    state: "success",
    outcome: "ok",
    ...(hasDuration ? { durationMs: totalDurationMs } : {})
  }

  return finalizePlan(representativeInput, ctx, {
    displayName: "Edit",
    argSummary: group.filePath,
    headerLinkUrl,
    badge: { label: `${group.editCount} edits`, tone: "info" },
    lines,
    inlineDiff: displayedDiff,
    diffRenderPlan,
    truncatedLineCount: hiddenCount
  })
}

/** `NotebookRead` / `NotebookEdit` compact card renderer (`S3-30`). */
export function renderNotebookTool(
  input: ToolRenderInput,
  ctx: ToolRenderContext
): ToolRenderPlan {
  const lower = normalizeToolName(input.name)
  const isEdit = lower === "notebook_edit" || lower === "notebookedit"
  const displayName = isEdit ? "NotebookEdit" : "NotebookRead"
  const args = parseToolArgsObject(input)
  const rawOut = readRawToolOutput(input)
  const parsed = tryParseJsonObject(rawOut)

  const notebookPath =
    readStringArg(args, ["notebook_path", "notebookPath", "file_path", "filePath", "path"]) ??
    (parsed ? readStringArg(parsed, ["notebookPath", "notebook_path", "path"]) : undefined) ??
    input.summary ??
    ""
  const headerLinkUrl =
    ctx.enableLinks !== false ? buildFileLinkUrl(notebookPath, ctx.cwd) : undefined

  const cellStart = readNumberArg(args, ["cell_start", "cellStart"])
  const cellEnd = readNumberArg(args, ["cell_end", "cellEnd"])
  const rangeSuffix =
    !isEdit && cellStart !== undefined && cellEnd !== undefined
      ? `:${cellStart}-${cellEnd}`
      : !isEdit && cellStart !== undefined
        ? `:${cellStart}`
        : ""
  const argSummary = `${notebookPath}${rangeSuffix}`.trim()

  const pending = buildPendingStateLines(
    input,
    isEdit ? "Editing notebook…" : "Reading notebook…"
  )
  if (pending) {
    return finalizePlan(input, ctx, { displayName, argSummary, headerLinkUrl, lines: pending })
  }

  const timing =
    input.durationMs !== undefined ? ` · ${formatCompactDuration(input.durationMs)}` : ""
  const effectiveState = resolveEffectiveVisualState(input.state, input.outcome)
  if (effectiveState === "error" || (parsed && parsed["ok"] === false)) {
    const errText = (
      (parsed ? readStringArg(parsed, ["error", "message"]) : undefined) ??
      input.stderr ??
      (parsed === undefined ? rawOut : undefined) ??
      input.preview ??
      (isEdit ? "Notebook edit failed" : "Notebook read failed")
    ).trim()
    const lines: Array<ToolRenderLine> = [
      makeLine(PSIONIC_GLYPHS.resultConnector, `${errText}${timing}`, "error")
    ]
    appendFeedbackLine(lines, input.feedback)
    return finalizePlan(input, ctx, { displayName, argSummary, headerLinkUrl, lines })
  }

  if (isEdit) {
    const editMode =
      (parsed ? readStringArg(parsed, ["editMode", "edit_mode"]) : undefined) ??
      readStringArg(args, ["edit_mode", "editMode"]) ??
      "replace"
    const cellIndex =
      (parsed ? readNumberArg(parsed, ["cellIndex", "cell_index", "targetIndex"]) : undefined) ??
      readNumberArg(args, ["cell_number", "cellNumber", "cell_index", "cellIndex"])
    const cellId =
      (parsed ? readStringArg(parsed, ["cellId", "cell_id"]) : undefined) ??
      readStringArg(args, ["cell_id", "cellId"])
    const cellType =
      (parsed ? readStringArg(parsed, ["cellType", "cell_type"]) : undefined) ??
      readStringArg(args, ["cell_type", "cellType"])
    const countBefore = parsed ? readNumberArg(parsed, ["cellCountBefore"]) : undefined
    const countAfter = parsed ? readNumberArg(parsed, ["cellCountAfter"]) : undefined

    const verb =
      editMode === "insert" ? "Inserted" : editMode === "delete" ? "Deleted" : "Updated"
    const cellParts: Array<string> = [cellType ? `${cellType} cell` : "cell"]
    if (cellIndex !== undefined) cellParts.push(`#${cellIndex}`)
    if (cellId) cellParts.push(`(${cellId})`)
    const deltaPart =
      countBefore !== undefined && countAfter !== undefined && countBefore !== countAfter
        ? ` · ${countBefore} → ${countAfter} cells`
        : ""
    const summaryLine = `${verb} ${cellParts.join(" ")}${deltaPart}${timing}`

    const lines: Array<ToolRenderLine> = [
      makeLine(PSIONIC_GLYPHS.resultConnector, summaryLine, "secondary")
    ]
    const newSource = readStringArg(args, ["new_source", "newSource"])
    if (ctx.verbose && newSource) {
      const srcLines = splitNonTrailingLines(newSource).slice(0, MAX_VERBOSE_OUTPUT_LINES)
      for (const srcLine of srcLines) {
        lines.push(makeLine("     ", srcLine, "muted"))
      }
    }
    appendFeedbackLine(lines, input.feedback)
    return finalizePlan(input, ctx, {
      displayName,
      argSummary,
      headerLinkUrl,
      badge: { label: editMode, tone: "info" },
      lines
    })
  }

  // `notebook_read`
  const previewCountMatch = /\((\d+)\s+cells?\)/i.exec(input.preview ?? "")
  const parsedCellCount = parsed ? readNumberArg(parsed, ["cellCount", "count"]) : undefined
  const headingMatches = rawOut ? rawOut.match(/^#{2,3}\s+Cell\s+\d+/gim) : null
  const cellCount =
    parsedCellCount ??
    (previewCountMatch ? Number.parseInt(previewCountMatch[1]!, 10) : undefined) ??
    (headingMatches ? headingMatches.length : undefined)

  const summaryLine =
    cellCount !== undefined
      ? `Read ${cellCount} ${cellCount === 1 ? "cell" : "cells"}${timing}`
      : `${(input.preview ?? "Read notebook").trim()}${timing}`

  const lines: Array<ToolRenderLine> = [
    makeLine(PSIONIC_GLYPHS.resultConnector, summaryLine, "secondary")
  ]
  let truncated = 0
  if (ctx.verbose && rawOut && parsed === undefined) {
    const bodyLines = splitNonTrailingLines(rawOut)
    const shown = bodyLines.slice(0, MAX_VERBOSE_OUTPUT_LINES)
    for (const l of shown) {
      lines.push(makeLine("     ", l, "muted"))
    }
    truncated = Math.max(0, bodyLines.length - shown.length)
  }
  appendFeedbackLine(lines, input.feedback)
  return finalizePlan(input, ctx, {
    displayName,
    argSummary,
    headerLinkUrl,
    lines,
    truncatedLineCount: truncated
  })
}
