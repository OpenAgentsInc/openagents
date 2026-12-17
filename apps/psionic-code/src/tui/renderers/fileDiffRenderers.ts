/**
 * File & Notebook renderers: `Read`, `Edit`, `Write`, `NotebookRead`/`NotebookEdit`
 * with Myers inline diff (`DiffRenderable`), real 1-based `Edit` `startLine` lookup,
 * `Write` overwrite diffs, and single-footer truncation hygiene.
 */
import { StyledText, bold, dim, fg } from "@opentui/core"
import {
  buildDiffRenderRows,
  buildInlineDiffFromPersistedDiff,
  buildStructuredInlineDiffFromToolArgs,
  detectDiffLanguage,
  resolveEditStartLineInFile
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
  resolveEffectiveVisualState,
  splitNonTrailingLines,
  tryParseJsonObject,
  type ToolRenderContext,
  type ToolRenderInput,
  type ToolRenderLine,
  type ToolRenderPlan
} from "./renderShared.ts"

/** `Read` / `read_file` / `read_pdf` renderer (`S3-21`). */
export function renderReadTool(input: ToolRenderInput, ctx: ToolRenderContext): ToolRenderPlan {
  const args = parseToolArgsObject(input)
  const info = input.readInfo
  const filePath =
    info?.filePath ??
    readStringArg(args, ["filePath", "file_path", "path"]) ??
    input.summary ??
    ""
  const isPlan =
    info?.isPlan === true ||
    filePath.includes("/.openagents/psionic-code/plans/") ||
    filePath.includes("/plans/")
  const displayName = isPlan ? "Reading Plan" : "Read"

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
  const effectiveState = resolveEffectiveVisualState(input.state, input.outcome)
  if (effectiveState === "error" || effectiveState === "warning") {
    const errText = (input.stderr ?? input.fullOutput ?? input.preview ?? "Read failed").trim()
    const cleanErr = /ENOENT|no such file|not found/i.test(errText) && !ctx.verbose
      ? "File not found"
      : errText
    const errLines = splitNonTrailingLines(cleanErr)
    const cap = ctx.verbose ? MAX_VERBOSE_OUTPUT_LINES : MAX_COLLAPSED_OUTPUT_LINES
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
  if (ctx.verbose && outputLines.length > 0) {
    const language = detectDiffLanguage(filePath)
    const shown = outputLines.slice(0, MAX_VERBOSE_OUTPUT_LINES)
    const baseLine = offset ?? 1
    const gutterWidth = String(baseLine + shown.length).length
    shown.forEach((content, idx) => {
      const ln = String(baseLine + idx).padStart(gutterWidth, " ")
      lines.push(
        makeLine("     ", `${ln} │ ${content}`, "secondary", {
          styled: new StyledText([
            dim(fg(ctx.theme.text.subtle)(`${ln} │ `)),
            ...buildSyntaxTintedLine(content, language, ctx.theme).chunks
          ])
        })
      )
    })
    truncated = Math.max(0, outputLines.length - shown.length)
  }

  return finalizePlan(input, ctx, {
    displayName,
    argSummary,
    headerLinkUrl,
    lines,
    truncatedLineCount: truncated
  })
}

/** `Edit` / `edit_file` renderer with Myers diff integration & real 1-based `startLine` lookup. */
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

  const maxDiffLines = ctx.verbose ? MAX_VERBOSE_OUTPUT_LINES : MAX_EDIT_COLLAPSED_DIFF_LINES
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

  const lines: Array<ToolRenderLine> = []
  const timing =
    input.durationMs !== undefined ? ` · ${formatCompactDuration(input.durationMs)}` : ""
  const effectiveState = resolveEffectiveVisualState(input.state, input.outcome)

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
    if (truncated > 0 && !ctx.verbose) {
      lines.push(
        makeLine("     ", formatTruncationHint(truncated), "muted", { isTruncationHint: true })
      )
    }

    return finalizePlan(input, ctx, {
      displayName: "Edit",
      argSummary: filePath || inlineDiff.filePath,
      headerLinkUrl,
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
      effectiveState === "error"
        ? "error"
        : effectiveState === "warning"
          ? "warning"
          : "secondary"
    )
  )
  appendFeedbackLine(lines, input.feedback)
  return finalizePlan(input, ctx, {
    displayName: "Edit",
    argSummary: filePath,
    headerLinkUrl,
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
  const maxDiffLines = ctx.verbose ? MAX_VERBOSE_OUTPUT_LINES : MAX_EDIT_COLLAPSED_DIFF_LINES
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
    if (truncated > 0 && !ctx.verbose) {
      lines.push(
        makeLine("     ", formatTruncationHint(truncated), "muted", { isTruncationHint: true })
      )
    }
    return finalizePlan(input, ctx, {
      displayName: "Write",
      argSummary: filePath || overwriteCandidate.filePath,
      headerLinkUrl,
      lines,
      inlineDiff: overwriteCandidate,
      diffRenderPlan,
      truncatedLineCount: truncated
    })
  }

  // New-file syntax-tinted preview path (10-line cap collapsed, full in verbose)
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
  const cap = ctx.verbose ? MAX_VERBOSE_OUTPUT_LINES : MAX_WRITE_PREVIEW_LINES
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

  return finalizePlan(input, ctx, {
    displayName: "Write",
    argSummary: filePath,
    headerLinkUrl,
    lines,
    truncatedLineCount: hidden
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
