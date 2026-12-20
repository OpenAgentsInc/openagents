/**
 * Web (`WebFetch`, `WebSearch`), `MCP`, and `LSP` tool renderers.
 */
import { StyledText, bold, dim, fg, link, underline } from "@opentui/core"
import { PSIONIC_GLYPHS } from "../layout.ts"
import {
  MAX_COLLAPSED_OUTPUT_LINES,
  MAX_MCP_HEADER_CHARS,
  MAX_VERBOSE_OUTPUT_LINES,
  MCP_LARGE_RESPONSE_TOKEN_THRESHOLD,
  buildFileLinkUrl,
  buildPendingStateLines,
  finalizePlan,
  formatCompactBytes,
  formatCompactDuration,
  formatCompactTokens,
  formatProgressBar,
  formatTruncationHint,
  getFriendlyToolName,
  makeLine,
  parseToolArgsObject,
  readNumberArg,
  readStringArg,
  splitNonTrailingLines,
  truncateText,
  type ToolRenderContext,
  type ToolRenderInput,
  type ToolRenderLine,
  type ToolRenderPlan,
  type ToolRenderTone
} from "./renderShared.ts"

/** `WebFetch` renderer (`S3-25`). */
export function renderWebFetchTool(input: ToolRenderInput, ctx: ToolRenderContext): ToolRenderPlan {
  const args = parseToolArgsObject(input)
  const info = input.webFetchInfo
  const url = info?.url ?? readStringArg(args, ["url", "uri"]) ?? input.summary ?? ""
  const headerLinkUrl =
    ctx.enableLinks !== false && /^https?:\/\//i.test(url) ? url : undefined

  const pending = buildPendingStateLines(input, "Fetching…")
  if (pending) {
    return finalizePlan(input, ctx, {
      displayName: "WebFetch",
      argSummary: truncateText(url, 88),
      headerLinkUrl,
      lines: pending
    })
  }

  const lines: Array<ToolRenderLine> = []
  const timing =
    input.durationMs !== undefined ? ` · ${formatCompactDuration(input.durationMs)}` : ""
  const statusCode = info?.statusCode
  const statusText = info?.statusText ?? (statusCode === 200 ? "OK" : undefined)
  const statusLabel =
    statusCode !== undefined
      ? statusText
        ? `${statusCode} ${statusText}`
        : String(statusCode)
      : undefined
  const byteSize =
    info?.byteSize ??
    input.totalBytes ??
    (input.fullOutput !== undefined ? Buffer.byteLength(input.fullOutput, "utf8") : undefined)

  const summaryParts: Array<string> = []
  if (byteSize !== undefined) {
    summaryParts.push(`Received ${formatCompactBytes(byteSize)}`)
  } else {
    summaryParts.push((input.preview ?? "Fetched").trim())
  }
  if (statusLabel) summaryParts.push(`(${statusLabel})`)
  if (info?.cached) summaryParts.push("· cached")

  const statusTone: ToolRenderTone =
    statusCode !== undefined && statusCode >= 400
      ? "error"
      : input.outcome === "error" || input.state === "error"
        ? "error"
        : "secondary"

  lines.push(
    makeLine(
      PSIONIC_GLYPHS.resultConnector,
      `${summaryParts.join(" ")}${timing}`,
      statusTone,
      {
        styled:
          byteSize !== undefined
            ? new StyledText([
                fg(ctx.theme.text.secondary)("Received "),
                bold(fg(ctx.theme.text.primary)(formatCompactBytes(byteSize))),
                ...(statusLabel
                  ? [
                      fg(
                        statusCode !== undefined && statusCode >= 400
                          ? ctx.theme.feedback.error
                          : ctx.theme.feedback.success
                      )(` (${statusLabel})`)
                    ]
                  : []),
                ...(info?.cached ? [dim(fg(ctx.theme.feedback.info)(" · cached"))] : []),
                ...(timing ? [fg(ctx.theme.text.muted)(timing)] : [])
              ])
            : undefined
      }
    )
  )

  const bodyLines = splitNonTrailingLines(input.fullOutput)
  const cap = ctx.verbose ? MAX_VERBOSE_OUTPUT_LINES : MAX_COLLAPSED_OUTPUT_LINES
  const shown = bodyLines.slice(0, cap)
  shown.forEach((line) => lines.push(makeLine("     ", line, "secondary")))
  const hidden = Math.max(0, bodyLines.length - shown.length)
  if (hidden > 0) {
    lines.push(
      makeLine("     ", formatTruncationHint(hidden), "muted", { isTruncationHint: true })
    )
  }

  return finalizePlan(input, ctx, {
    displayName: "WebFetch",
    argSummary: truncateText(url, 88),
    headerLinkUrl,
    lines,
    truncatedLineCount: hidden
  })
}

/** `WebSearch` renderer (`S3-25`). */
export function renderWebSearchTool(
  input: ToolRenderInput,
  ctx: ToolRenderContext
): ToolRenderPlan {
  const args = parseToolArgsObject(input)
  const info = input.webSearchInfo
  const query = info?.query ?? readStringArg(args, ["query", "q"]) ?? input.summary ?? ""

  if (input.state === "running") {
    const progress =
      input.progressDetail ??
      (info?.resultCount !== undefined
        ? `Searching "${truncateText(query, 48)}" · ${info.resultCount} results…`
        : `Searching "${truncateText(query, 56)}"…`)
    return finalizePlan(input, ctx, {
      displayName: "WebSearch",
      argSummary: truncateText(query, 80),
      lines: [makeLine(PSIONIC_GLYPHS.resultConnector, progress, "muted")]
    })
  }
  const pending = buildPendingStateLines(input, "Searching…")
  if (pending) {
    return finalizePlan(input, ctx, {
      displayName: "WebSearch",
      argSummary: truncateText(query, 80),
      lines: pending
    })
  }

  const lines: Array<ToolRenderLine> = []
  const searches = info?.searchCount ?? 1
  const dur =
    input.durationMs !== undefined ? ` in ${formatCompactDuration(input.durationMs)}` : ""
  const resultCount = info?.resultCount ?? info?.results?.length
  const countPart =
    resultCount !== undefined
      ? ` · ${resultCount} ${resultCount === 1 ? "result" : "results"}`
      : ""

  lines.push(
    makeLine(
      PSIONIC_GLYPHS.resultConnector,
      `Did ${searches} ${searches === 1 ? "search" : "searches"}${dur}${countPart}`,
      "secondary",
      {
        styled: new StyledText([
          fg(ctx.theme.text.secondary)("Did "),
          bold(fg(ctx.theme.text.primary)(String(searches))),
          fg(ctx.theme.text.secondary)(` ${searches === 1 ? "search" : "searches"}${dur}`),
          ...(countPart ? [fg(ctx.theme.text.muted)(countPart)] : [])
        ])
      }
    )
  )

  let hidden = 0
  if (info?.results && info.results.length > 0) {
    const cap = ctx.verbose ? info.results.length : MAX_COLLAPSED_OUTPUT_LINES
    const shown = info.results.slice(0, cap)
    shown.forEach((item) => {
      const safeUrl = /^https?:\/\//i.test(item.url) ? item.url : undefined
      lines.push(
        makeLine("     ", `${item.title} — ${item.url}`, "secondary", {
          linkUrl: ctx.enableLinks !== false ? safeUrl : undefined,
          styled: new StyledText([
            fg(ctx.theme.text.primary)(item.title),
            fg(ctx.theme.text.muted)(" — "),
            safeUrl && ctx.enableLinks !== false
              ? link(safeUrl)(underline(fg(ctx.theme.syntax.link)(item.url)))
              : fg(ctx.theme.syntax.link)(item.url)
          ])
        })
      )
      if (ctx.verbose && item.snippet) {
        lines.push(makeLine("       ", truncateText(item.snippet, 120), "muted"))
      }
    })
    hidden = Math.max(0, info.results.length - shown.length)
  } else {
    const bodyLines = splitNonTrailingLines(input.fullOutput)
    const cap = ctx.verbose ? MAX_VERBOSE_OUTPUT_LINES : MAX_COLLAPSED_OUTPUT_LINES
    const shown = bodyLines.slice(0, cap)
    shown.forEach((l) => lines.push(makeLine("     ", l, "secondary")))
    hidden = Math.max(0, bodyLines.length - shown.length)
  }

  if (hidden > 0) {
    lines.push(
      makeLine("     ", formatTruncationHint(hidden), "muted", { isTruncationHint: true })
    )
  }

  return finalizePlan(input, ctx, {
    displayName: "WebSearch",
    argSummary: truncateText(query, 80),
    lines,
    truncatedLineCount: hidden
  })
}

function formatMcpKvHeader(args: Readonly<Record<string, unknown>>, fallback?: string): string {
  const entries = Object.entries(args)
  if (entries.length === 0) return truncateText(fallback ?? "", MAX_MCP_HEADER_CHARS)
  const parts: Array<string> = []
  for (const [k, v] of entries) {
    const valStr =
      typeof v === "string"
        ? v
        : typeof v === "number" || typeof v === "boolean"
          ? String(v)
          : JSON.stringify(v)
    parts.push(`${k}: ${valStr}`)
  }
  return truncateText(parts.join(", "), MAX_MCP_HEADER_CHARS)
}

function unwrapMcpJsonToKvLines(raw: string | undefined, parsedInput?: unknown): ReadonlyArray<{
  readonly text: string
  readonly linkUrl?: string | undefined
}> {
  let value: unknown = parsedInput
  if (value === undefined && raw && raw.trim().length > 0) {
    const trimmed = raw.trim()
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        value = JSON.parse(trimmed)
      } catch {
        // Not valid JSON — fall back to raw lines
      }
    }
  }

  if (value && typeof value === "object" && !Array.isArray(value)) {
    const entries = Object.entries(value as Record<string, unknown>)
    if (entries.length > 0) {
      const keyWidth = Math.min(
        24,
        entries.reduce((max, [k]) => Math.max(max, k.length), 0)
      )
      return entries.map(([k, v]) => {
        const renderedVal =
          typeof v === "string"
            ? v
            : typeof v === "number" || typeof v === "boolean" || v === null
              ? String(v)
              : JSON.stringify(v)
        const paddedKey = k.padEnd(keyWidth, " ")
        const linkUrl =
          typeof v === "string" && /^https?:\/\//i.test(v.trim()) ? v.trim() : undefined
        return {
          text: `${paddedKey} : ${renderedVal}`,
          ...(linkUrl !== undefined ? { linkUrl } : {})
        }
      })
    }
  }

  return splitNonTrailingLines(raw).map((line) => {
    const urlMatch = line.match(/https?:\/\/[^\s)]+/i)
    return {
      text: line,
      ...(urlMatch ? { linkUrl: urlMatch[0] } : {})
    }
  })
}

/** `MCP` tool renderer: 80-char `k: v` header, progress bar, JSON→KV, >10k-token warning (`S3-27`). */
export function renderMcpTool(input: ToolRenderInput, ctx: ToolRenderContext): ToolRenderPlan {
  const args = parseToolArgsObject(input)
  const info = input.mcpInfo
  const displayName =
    info?.serverName && info.toolName
      ? `MCP · ${info.serverName} / ${info.toolName}`
      : getFriendlyToolName(input.name)
  const argSummary = formatMcpKvHeader(args, input.summary)

  if (input.state === "running") {
    const pct =
      info?.progressPercent ??
      input.progressPercent ??
      (info?.progressCurrent !== undefined && info?.progressTotal && info.progressTotal > 0
        ? (info.progressCurrent / info.progressTotal) * 100
        : input.progressCurrent !== undefined && input.progressTotal && input.progressTotal > 0
          ? (input.progressCurrent / input.progressTotal) * 100
          : undefined)
    const msg = info?.progressMessage ?? input.progressDetail ?? "Running MCP tool…"
    const progressText = pct !== undefined ? `${formatProgressBar(pct)} · ${msg}` : msg
    return finalizePlan(input, ctx, {
      displayName,
      argSummary,
      lines: [makeLine(PSIONIC_GLYPHS.resultConnector, progressText, "info")]
    })
  }
  const pending = buildPendingStateLines(input, "Running MCP tool…")
  if (pending) {
    return finalizePlan(input, ctx, { displayName, argSummary, lines: pending })
  }

  const lines: Array<ToolRenderLine> = []
  const rawBody = input.fullOutput ?? input.preview ?? ""
  const estimatedTokens = info?.estimatedTokens ?? Math.ceil(rawBody.length / 4)

  if (estimatedTokens > MCP_LARGE_RESPONSE_TOKEN_THRESHOLD) {
    lines.push(
      makeLine(
        PSIONIC_GLYPHS.resultConnector,
        `! Large MCP response (~${formatCompactTokens(estimatedTokens)} tokens)`,
        "warning"
      )
    )
  }

  const kvLines = unwrapMcpJsonToKvLines(rawBody, info?.parsedJson)
  const cap = ctx.verbose ? MAX_VERBOSE_OUTPUT_LINES : MAX_COLLAPSED_OUTPUT_LINES
  const maxLineChars = ctx.verbose ? 400 : 180
  const shown = kvLines.slice(0, cap)
  shown.forEach((entry, idx) => {
    const gutter = lines.length === 0 && idx === 0 ? PSIONIC_GLYPHS.resultConnector : "     "
    lines.push(
      makeLine(gutter, truncateText(entry.text, maxLineChars), "secondary", {
        linkUrl: ctx.enableLinks !== false ? entry.linkUrl : undefined
      })
    )
  })
  const hidden = Math.max(0, kvLines.length - shown.length)
  if (hidden > 0) {
    lines.push(
      makeLine("     ", formatTruncationHint(hidden), "muted", { isTruncationHint: true })
    )
  }

  if (lines.length === 0) {
    const timing =
      input.durationMs !== undefined ? ` · ${formatCompactDuration(input.durationMs)}` : ""
    lines.push(makeLine(PSIONIC_GLYPHS.resultConnector, `Completed${timing}`, "secondary"))
  }

  return finalizePlan(input, ctx, {
    displayName,
    argSummary,
    lines,
    truncatedLineCount: hidden
  })
}

const LSP_OP_LABELS: Readonly<Record<string, { readonly label: string; readonly noun: [string, string] }>> = {
  gotodefinition: { label: "Definition", noun: ["definition", "definitions"] },
  definition: { label: "Definition", noun: ["definition", "definitions"] },
  findreferences: { label: "References", noun: ["reference", "references"] },
  references: { label: "References", noun: ["reference", "references"] },
  hover: { label: "Hover", noun: ["hover", "hovers"] },
  documentsymbol: { label: "Symbols", noun: ["symbol", "symbols"] },
  workspacesymbol: { label: "Workspace Symbols", noun: ["symbol", "symbols"] },
  gotoimplementation: { label: "Implementation", noun: ["implementation", "implementations"] },
  preparecallhierarchy: { label: "Call Hierarchy", noun: ["item", "items"] },
  incomingcalls: { label: "Incoming Calls", noun: ["caller", "callers"] },
  outgoingcalls: { label: "Outgoing Calls", noun: ["callee", "callees"] }
}

/** `LSP` tool renderer (`S3-32`). */
export function renderLspTool(input: ToolRenderInput, ctx: ToolRenderContext): ToolRenderPlan {
  const args = parseToolArgsObject(input)
  const info = input.lspInfo
  const rawOp = info?.operation ?? readStringArg(args, ["operation", "method", "op"]) ?? "query"
  const opMeta = LSP_OP_LABELS[rawOp.toLowerCase()] ?? {
    label: rawOp,
    noun: ["result", "results"] as [string, string]
  }
  const filePath = info?.filePath ?? readStringArg(args, ["filePath", "file_path", "path"])
  const line = info?.line ?? readNumberArg(args, ["line"])
  const char = info?.character ?? readNumberArg(args, ["character", "column"])
  const posSuffix =
    filePath && line !== undefined
      ? `${filePath}:${line}${char !== undefined ? `:${char}` : ""}`
      : filePath ?? input.summary ?? ""
  const argSummary = info?.symbol
    ? `${opMeta.label} · ${info.symbol}${posSuffix ? ` @ ${posSuffix}` : ""}`
    : posSuffix
      ? `${opMeta.label} · ${posSuffix}`
      : opMeta.label
  const headerLinkUrl =
    ctx.enableLinks !== false ? buildFileLinkUrl(filePath, ctx.cwd) : undefined

  const pending = buildPendingStateLines(input, `Running LSP ${opMeta.label}…`)
  if (pending) {
    return finalizePlan(input, ctx, {
      displayName: "LSP",
      argSummary,
      headerLinkUrl,
      lines: pending
    })
  }

  const locations = info?.locations ?? splitNonTrailingLines(input.fullOutput)
  const matchCount = info?.matchCount ?? locations.length
  const fileCount =
    info?.fileCount ??
    new Set(locations.map((loc) => loc.split(":")[0]).filter(Boolean)).size
  const timing =
    input.durationMs !== undefined ? ` · ${formatCompactDuration(input.durationMs)}` : ""
  const [singular, plural] = opMeta.noun
  const noun = matchCount === 1 ? singular : plural
  const expandHint = !ctx.verbose && locations.length > 0 ? " (ctrl+o to expand)" : ""
  const summaryText =
    matchCount === 0
      ? `No ${plural} found${timing}`
      : fileCount > 0
        ? `Found ${matchCount} ${noun} across ${fileCount} ${fileCount === 1 ? "file" : "files"}${timing}${expandHint}`
        : `Found ${matchCount} ${noun}${timing}${expandHint}`

  const lines: Array<ToolRenderLine> = [
    makeLine(PSIONIC_GLYPHS.resultConnector, summaryText, "secondary", {
      styled:
        matchCount > 0
          ? new StyledText([
              fg(ctx.theme.text.secondary)("Found "),
              bold(fg(ctx.theme.text.primary)(String(matchCount))),
              fg(ctx.theme.text.secondary)(` ${noun}`),
              ...(fileCount > 0
                ? [
                    fg(ctx.theme.text.secondary)(" across "),
                    bold(fg(ctx.theme.text.primary)(String(fileCount))),
                    fg(ctx.theme.text.secondary)(` ${fileCount === 1 ? "file" : "files"}`)
                  ]
                : []),
              ...(timing ? [fg(ctx.theme.text.muted)(timing)] : []),
              ...(expandHint ? [dim(fg(ctx.theme.text.muted)(expandHint))] : [])
            ])
          : undefined
    })
  ]

  let truncated = 0
  if (ctx.verbose && locations.length > 0) {
    const shown = locations.slice(0, MAX_VERBOSE_OUTPUT_LINES)
    shown.forEach((loc) => lines.push(makeLine("     ", loc, "secondary")))
    truncated = Math.max(0, locations.length - shown.length)
  } else if (locations.length > 0) {
    truncated = locations.length
  }

  return finalizePlan(input, ctx, {
    displayName: "LSP",
    argSummary,
    headerLinkUrl,
    lines,
    truncatedLineCount: truncated
  })
}

/** `GenerateImage` renderer (`#14911`). */
export function renderGenerateImageTool(
  input: ToolRenderInput,
  ctx: ToolRenderContext
): ToolRenderPlan {
  const args = parseToolArgsObject(input)
  const prompt = readStringArg(args, ["prompt"]) ?? ""
  const outputPath = readStringArg(args, ["output_path", "path"])
  const model = readStringArg(args, ["model"])
  const aspectRatio = readStringArg(args, ["aspect_ratio"])
  const size = readStringArg(args, ["size", "image_size"])
  const count = readNumberArg(args, ["count", "n"])

  const metaBits: Array<string> = []
  if (model) metaBits.push(model.replace(/^google\//, ""))
  if (aspectRatio) metaBits.push(aspectRatio)
  if (size) metaBits.push(size)
  if (count !== undefined && count > 1) metaBits.push(`×${count}`)

  const headerPrimary = outputPath || (prompt ? `"${truncateText(prompt, 48)}"` : input.summary ?? "image")
  const argSummary =
    metaBits.length > 0 ? `${headerPrimary} (${metaBits.join(" · ")})` : headerPrimary

  const headerLinkUrl =
    ctx.enableLinks !== false && outputPath ? buildFileLinkUrl(outputPath, ctx.cwd) : undefined

  if (input.state === "running") {
    const progress =
      input.progressDetail ??
      `Generating ${count && count > 1 ? `${count} images` : "image"}${model ? ` with ${model}` : ""}…`
    return finalizePlan(input, ctx, {
      displayName: "GenerateImage",
      argSummary: truncateText(argSummary, 88),
      headerLinkUrl,
      lines: [makeLine(PSIONIC_GLYPHS.resultConnector, progress, "muted")]
    })
  }

  const pending = buildPendingStateLines(input, "Generating image…")
  if (pending) {
    return finalizePlan(input, ctx, {
      displayName: "GenerateImage",
      argSummary: truncateText(argSummary, 88),
      headerLinkUrl,
      lines: pending
    })
  }

  const timing =
    input.durationMs !== undefined ? ` · ${formatCompactDuration(input.durationMs)}` : ""
  const isError = input.outcome === "error" || input.state === "error"
  const bodyLines = splitNonTrailingLines(input.fullOutput)

  if (isError) {
    const errHeadline = bodyLines[0] ?? input.preview ?? "Image generation failed"
    const rest = bodyLines.slice(1, MAX_COLLAPSED_OUTPUT_LINES)
    return finalizePlan(input, ctx, {
      displayName: "GenerateImage",
      argSummary: truncateText(argSummary, 88),
      headerLinkUrl,
      lines: [
        makeLine(PSIONIC_GLYPHS.resultConnector, `${errHeadline}${timing}`, "error"),
        ...rest.map((l) => makeLine("     ", l, "error"))
      ]
    })
  }

  const lines: Array<ToolRenderLine> = []
  const headline = bodyLines[0] ?? input.preview ?? "Generated image"
  lines.push(
    makeLine(PSIONIC_GLYPHS.resultConnector, `${headline}${timing}`, "secondary", {
      styled: new StyledText([
        fg(ctx.theme.feedback.success)(headline),
        ...(timing ? [fg(ctx.theme.text.muted)(timing)] : [])
      ])
    })
  )

  const cap = ctx.verbose ? MAX_VERBOSE_OUTPUT_LINES : MAX_COLLAPSED_OUTPUT_LINES
  const detailLines = bodyLines.slice(1)
  const shown = detailLines.slice(0, cap)
  for (const line of shown) {
    lines.push(makeLine("     ", line, "secondary"))
  }
  const hidden = Math.max(0, detailLines.length - shown.length)
  if (hidden > 0) {
    lines.push(
      makeLine("     ", formatTruncationHint(hidden), "muted", { isTruncationHint: true })
    )
  }

  return finalizePlan(input, ctx, {
    displayName: "GenerateImage",
    argSummary: truncateText(argSummary, 88),
    headerLinkUrl,
    lines,
    truncatedLineCount: hidden
  })
}
