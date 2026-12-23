import { Option } from "effect"
import type { View } from "effect/ui"
import { type Html, Markdown, MarkdownParser } from "effect/ui/html"
import { formatCodeLanguageLabel, tokenizeCodeLine } from "@openagentsinc/shared/syntax.ts"
import { CopyButton } from "./Button.ts"
import { Icon, ICON_SIZES } from "./Icon.ts"
import { splitMarkdownBlocks } from "./streamingMarkdown.ts"

export interface MarkdownViewOptions {
  readonly content: string
  readonly className?: string | undefined
  readonly streaming?: boolean | undefined
  readonly highlightQuery?: string | undefined
  readonly highlightCaseSensitive?: boolean | undefined
  readonly activeHighlightIndex?: number | null | undefined
  /**
   * A key prefix that is unique among sibling views of one parent, such as the
   * message id. When omitted, a default prefix is used so every fenced code or
   * Markdown block still renders a top-right copy button.
   */
  readonly copyKey?: string | undefined
  /**
   * Whether fenced code and Markdown blocks render a top-right copy button.
   * Defaults to `true`.
   */
  readonly showCopyButton?: boolean | undefined
  /**
   * Optional visible label (`<= 3` words, e.g. `"Copy"`) for fenced code copy controls.
   * When omitted, renders the compact icon-only copy control.
   */
  readonly copyLabel?: string | undefined
  readonly copiedLabel?: string | undefined
}

export interface HighlightCursor {
  current: number
}

/**
 * Splits plain text into string fragments interleaved with monochrome `<mark>`
 * spans for in-thread find highlighting, distinguishing the active occurrence
 * (`data-find-active="true"`) from passive matches.
 */
export const renderHighlightedTextNodes = <Msg>(
  h: Html.H<Msg>,
  text: string,
  opts: {
    readonly query: string
    readonly caseSensitive?: boolean | undefined
    readonly activeOccurrenceIndex?: number | null | undefined
    readonly cursor?: HighlightCursor | undefined
  }
): ReadonlyArray<View.Content<Msg> | string> => {
  const query = opts.query
  if (query.trim().length === 0 || text.length === 0) return [text]
  const caseSensitive = opts.caseSensitive === true
  const needle = caseSensitive ? query : query.toLowerCase()
  const hay = caseSensitive ? text : text.toLowerCase()
  const cursor = opts.cursor ?? { current: 0 }

  let pos = 0
  let idx = hay.indexOf(needle, pos)
  if (idx === -1) return [text]

  const parts: Array<View.Content<Msg> | string> = []
  while (idx !== -1) {
    if (idx > pos) {
      parts.push(text.slice(pos, idx))
    }
    const occurrence = cursor.current
    cursor.current += 1
    const isActive =
      opts.activeOccurrenceIndex !== undefined &&
      opts.activeOccurrenceIndex !== null &&
      occurrence === opts.activeOccurrenceIndex
    parts.push(
      h.mark
        .class("oa-find-mark")
        .attrs({
          "data-find-mark": "true",
          "data-find-active": isActive ? "true" : undefined,
          "data-testid": isActive ? "thread-find-active-mark" : "thread-find-mark"
        })
        .children(text.slice(idx, idx + needle.length))
    )
    pos = idx + Math.max(1, needle.length)
    idx = pos <= hay.length - needle.length ? hay.indexOf(needle, pos) : -1
  }
  if (pos < text.length) {
    parts.push(text.slice(pos))
  }
  return parts
}

const AUTOLINK_URL_RE = /^<[a-zA-Z][a-zA-Z0-9+.-]{1,31}:[^\s<>]*>$/
const AUTOLINK_EMAIL_RE =
  /^<[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*>$/
const RAW_HTML_TOKEN_RE =
  /<(?:!--[\s\S]*?-->|!-->|!--->|\?[\s\S]*?\?|![A-Za-z][^>]*|!\[CDATA\[[\s\S]*?\]\]|\/?[A-Za-z][A-Za-z0-9-]*(?:\s+[a-zA-Z_:][a-zA-Z0-9:._-]*(?:\s*=\s*(?:[^"'=<>`\x00-\x20]+|'[^']*'|"[^"]*"))?)*\s*\/?)>/g
const LINK_DEF_RE = /^[ ]{0,3}\[([^\]^][^\]]*)\]:[ \t]*<?([^\s>]+)>?(?:[ \t]+(?:"[^"]*"|'[^']*'|\([^)]*\)))?[ \t]*$/
const FOOTNOTE_DEF_RE = /^[ ]{0,3}\[\^([^\]]+)\]:[ \t]*(.*)$/
const TASK_BOX_OPEN = "\uE000"
const TASK_BOX_DONE = "\uE001"
const TASK_MARKER_LENGTH = 2

/** `true` done, `false` open, `null` when the text doesn't start with a task marker. */
const taskMarkerOf = (value: string): boolean | null =>
  value.startsWith(`${TASK_BOX_DONE} `) ? true : value.startsWith(`${TASK_BOX_OPEN} `) ? false : null

const TASK_LIST_RE = /^([ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+)\[([ xX])\]([ \t]+)(.*)$/
const BLOCK_DIRECTIVE_RE = /^([ \t]*)(:{2,})/
const FENCE_RE = /^[ ]{0,3}(`{3,}|~{3,})/

const normalizeRefLabel = (label: string): string =>
  label.trim().replace(/\s+/g, " ").toLowerCase()

const isSafeMarkdownUrl = (url: string): boolean => {
  try {
    return Markdown.isAllowedUrl(url)
  } catch {
    return false
  }
}

/**
 * Transforms an inline prose segment (outside fenced code blocks and inline backtick spans)
 * so constructs rejected by `@effect/ui`'s strict `MarkdownParser` (raw HTML, reference links,
 * footnotes, inline directives, disallowed URL schemes) degrade gracefully into valid CommonMark.
 */
const sanitizeInlineSegment = (
  segment: string,
  refDefs: ReadonlyMap<string, string>
): string => {
  let out = segment

  // 1. Footnote references `[^label]` -> escaped literal `[^label]`
  out = out.replace(/\[\^([^\]\s]+)\]/g, "\\[^$1\\]")

  // 2. Reference-style images `![alt][ref]` & links `[text][ref]`
  out = out.replace(/(!?)\[([^\]]+)\]\[([^\]]*)\]/g, (_m, bang: string, text: string, rawRef: string) => {
    const key = normalizeRefLabel(rawRef.length > 0 ? rawRef : text)
    const target = refDefs.get(key)
    if (target && isSafeMarkdownUrl(target)) {
      return `${bang}[${text}](${target})`
    }
    return target ? `${text} (\`${target}\`)` : text
  })

  // 3. Inline links/images with disallowed URLs (e.g. `file://`, `javascript:`, invalid URLs)
  out = out.replace(/(!?)\[([^\]]*)\]\(([^)\n]+)\)/g, (full, bang: string, text: string, rawDest: string) => {
    const trimmed = rawDest.trim()
    const urlPart = trimmed.startsWith("<")
      ? trimmed.slice(1, trimmed.indexOf(">") >= 0 ? trimmed.indexOf(">") : trimmed.length)
      : trimmed.split(/\s+/)[0] ?? ""
    if (urlPart.length === 0 || isSafeMarkdownUrl(urlPart)) {
      return full
    }
    const label = text.trim() || urlPart
    return bang ? `\`${label}\`` : `${label} (\`${urlPart}\`)`
  })

  // 4. Raw HTML tags & comments (preserve valid URL/email autolinks)
  out = out.replace(RAW_HTML_TOKEN_RE, (token) => {
    if (AUTOLINK_URL_RE.test(token)) {
      const inner = token.slice(1, -1)
      return isSafeMarkdownUrl(inner) ? token : `\`${inner}\``
    }
    if (AUTOLINK_EMAIL_RE.test(token)) {
      return token
    }
    if (/^<br\s*\/?>$/i.test(token)) {
      return "  \n"
    }
    return `\\${token}`
  })

  // 5. Inline directives `:name[...]` / `:name{...}` or standalone `:name` at EOL
  out = out.replace(/(^|[\s(]):([A-Za-z0-9_-]+(?:\[[^\]\n]*\]|\{[^}\n]*\}))/g, "$1\\:$2")
  out = out.replace(/(^|[\s(]):([A-Za-z][A-Za-z0-9_-]*)(?=[ \t]*$)/gm, "$1\\:$2")

  return out
}

const sanitizeLineOutsideCodeSpans = (
  line: string,
  refDefs: ReadonlyMap<string, string>
): string => {
  // Split around inline backtick code spans (preserving multi-backtick spans verbatim)
  let out = ""
  let i = 0
  let plainStart = 0
  while (i < line.length) {
    if (line[i] === "`") {
      let tickCount = 0
      while (i + tickCount < line.length && line[i + tickCount] === "`") {
        tickCount += 1
      }
      const closer = "`".repeat(tickCount)
      const closeIdx = line.indexOf(closer, i + tickCount)
      if (closeIdx !== -1) {
        if (i > plainStart) {
          out += sanitizeInlineSegment(line.slice(plainStart, i), refDefs)
        }
        out += line.slice(i, closeIdx + tickCount)
        i = closeIdx + tickCount
        plainStart = i
        continue
      }
      i += tickCount
      continue
    }
    i += 1
  }
  if (plainStart < line.length) {
    out += sanitizeInlineSegment(line.slice(plainStart), refDefs)
  }
  return out
}

/**
 * Normalizes real-world GitHub-Flavored Markdown (task lists, YAML frontmatter, raw HTML tags,
 * footnotes, reference-style links, directives, disallowed URL schemes) into CommonMark + GFM
 * tables/strikethrough/autolinks accepted by `@effect/ui`'s strict `MarkdownParser`.
 */
export const sanitizeMarkdownForUi = (input: string): string => {
  const normalized = input.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n")
  let lines = normalized.split("\n")

  // 1. Convert leading YAML frontmatter into a clean fenced YAML block
  if (lines.length >= 3 && lines[0]?.trim() === "---") {
    let endIdx = -1
    for (let i = 1; i < Math.min(lines.length, 64); i += 1) {
      const trimmed = lines[i]?.trim() ?? ""
      if (trimmed === "---" || trimmed === "...") {
        endIdx = i
        break
      }
    }
    if (endIdx > 1) {
      const frontmatterLines = lines.slice(1, endIdx)
      const looksLikeYaml = frontmatterLines.some((l) => /^[A-Za-z0-9_.-]+\s*:/.test(l.trim()))
      if (looksLikeYaml) {
        lines = ["```yaml", ...frontmatterLines, "```", "", ...lines.slice(endIdx + 1)]
      }
    }
  }

  // 2. First pass: collect reference-style link definitions outside code fences
  const refDefs = new Map<string, string>()
  const defLineIndices = new Set<number>()
  let fenceMarker: string | null = null
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? ""
    const fenceMatch = FENCE_RE.exec(line)
    if (fenceMatch) {
      const marker = fenceMatch[1]!
      if (fenceMarker === null) {
        fenceMarker = marker
      } else if (marker[0] === fenceMarker[0] && marker.length >= fenceMarker.length && line.trim() === marker) {
        fenceMarker = null
      }
      continue
    }
    if (fenceMarker !== null) continue
    const defMatch = LINK_DEF_RE.exec(line)
    if (defMatch) {
      refDefs.set(normalizeRefLabel(defMatch[1]!), defMatch[2]!)
      defLineIndices.add(i)
    }
  }

  // 3. Second pass: sanitize lines outside fenced code blocks
  const outLines: Array<string> = []
  fenceMarker = null
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? ""
    const fenceMatch = FENCE_RE.exec(line)
    if (fenceMatch) {
      const marker = fenceMatch[1]!
      if (fenceMarker === null) {
        fenceMarker = marker
      } else if (marker[0] === fenceMarker[0] && marker.length >= fenceMarker.length && line.trim() === marker) {
        fenceMarker = null
      }
      outLines.push(line)
      continue
    }
    if (fenceMarker !== null) {
      outLines.push(line)
      continue
    }
    if (defLineIndices.has(i)) {
      continue
    }

    let next = line

    // GFM task list item: `- [ ] ...` / `- [x] ...` -> `- ☐ ...` / `- ☑ ...`
    const taskMatch = TASK_LIST_RE.exec(next)
    if (taskMatch) {
      const prefix = taskMatch[1]!
      const checked = taskMatch[2]!.toLowerCase() === "x"
      const body = taskMatch[4]!
      next = `${prefix}${checked ? TASK_BOX_DONE : TASK_BOX_OPEN} ${body}`
    }

    // Footnote definition: `[^1]: text` -> `**[1]:** text`
    const fnMatch = FOOTNOTE_DEF_RE.exec(next)
    if (fnMatch) {
      next = `**[${fnMatch[1]!}]:** ${fnMatch[2]!}`
    }

    // Block / container directives (`::Name`, `:::Name`) -> escaped literal
    if (BLOCK_DIRECTIVE_RE.test(next)) {
      next = next.replace(BLOCK_DIRECTIVE_RE, "$1\\$2")
    }

    outLines.push(sanitizeLineOutsideCodeSpans(next, refDefs))
  }

  return outLines.join("\n")
}

const tryParseMarkdown = (content: string): Markdown.Document | null => {
  try {
    return MarkdownParser.parseMarkdown(content)
  } catch {
    return null
  }
}

const splitBlocksOutsideFences = (content: string): ReadonlyArray<string> => {
  const lines = content.replace(/\r\n?/g, "\n").split("\n")
  const blocks: Array<string> = []
  let current: Array<string> = []
  let fenceMarker: string | null = null

  const flush = () => {
    if (current.length > 0) {
      blocks.push(current.join("\n"))
      current = []
    }
  }

  for (const line of lines) {
    const fenceMatch = FENCE_RE.exec(line)
    if (fenceMatch) {
      const marker = fenceMatch[1]!
      if (fenceMarker === null) {
        fenceMarker = marker
      } else if (marker[0] === fenceMarker[0] && marker.length >= fenceMarker.length && line.trim() === marker) {
        fenceMarker = null
      }
      current.push(line)
      continue
    }
    if (fenceMarker === null && line.trim().length === 0) {
      flush()
    } else {
      current.push(line)
    }
  }
  flush()
  return blocks
}

const MAX_PARSED_BLOCK_CACHE = 256
const parsedBlockCache = new Map<string, Markdown.Document | null>()

const parseMarkdownBlockCached = (source: string, cache: boolean): Markdown.Document | null => {
  if (cache) {
    const cached = parsedBlockCache.get(source)
    if (cached !== undefined) return cached
  }
  const direct = tryParseMarkdown(source)
  const parsed = direct ?? tryParseMarkdown(sanitizeMarkdownForUi(source))
  if (cache) {
    if (parsedBlockCache.size >= MAX_PARSED_BLOCK_CACHE) {
      const oldest = parsedBlockCache.keys().next().value
      if (oldest !== undefined) parsedBlockCache.delete(oldest)
    }
    parsedBlockCache.set(source, parsed)
  }
  return parsed
}

const tableCellTextAlign: Record<Markdown.Alignment, "left" | "center" | "right" | undefined> = {
  None: undefined,
  Left: "left",
  Center: "center",
  Right: "right"
}

const inlinePlainText = (inlines: ReadonlyArray<Markdown.Inline>): string => {
  let out = ""
  for (const node of inlines) {
    switch (node._tag) {
      case "Text":
      case "InlineCode":
        out += node.value
        break
      case "HardBreak":
        out += " "
        break
      case "Emphasis":
      case "Strong":
      case "Strikethrough":
      case "Link":
        out += inlinePlainText(node.content)
        break
      case "Image":
        out += node.alt
        break
    }
  }
  return out
}

const classifyTableCell = (
  inlines: ReadonlyArray<Markdown.Inline>
): "compact" | "prose" | "normal" => {
  const plain = inlinePlainText(inlines).trim()
  if (plain.length === 0) return "normal"
  if (plain.length <= 18) return "compact"
  if (plain.length >= 32 && /\s/.test(plain)) return "prose"
  return "normal"
}

export const MarkdownView = <Msg>(h: Html.H<Msg>, options: MarkdownViewOptions) => {
  const className = options.className ? `oa-markdown ${options.className}` : "oa-markdown"
  const streaming = options.streaming === true
  const rootAttrs = streaming ? { "data-streaming": "" } : undefined
  const highlightQuery = options.highlightQuery ?? ""
  const hasHighlight = highlightQuery.trim().length > 0
  const highlightCaseSensitive = options.highlightCaseSensitive === true
  const activeHighlightIndex = options.activeHighlightIndex ?? null
  const cursor: HighlightCursor = { current: 0 }

  const tableViews: Partial<Markdown.Views<Msg>> = {
    Table: (hh, _table, headerRow, bodyRows) =>
      hh.div
        .class("oa-markdown-table-wrap")
        .children(hh.table.children(hh.thead.children(headerRow), hh.tbody.children(bodyRows))),
    TableCell: (hh, cell, content, alignment, isHeader) => {
      const align = tableCellTextAlign[alignment]
      if (isHeader) {
        return (align ? hh.th.style({ textAlign: align }) : hh.th).children(content)
      }
      const td = align ? hh.td.style({ textAlign: align }) : hh.td
      const kind = classifyTableCell(cell.content)
      if (kind === "compact") {
        return td.class("oa-md-td-compact").children(content)
      }
      if (kind === "prose") {
        return td.class("oa-md-td-prose").children(content)
      }
      return td.children(content)
    }
  }

  // Task list boxes. `sanitizeMarkdownForUi` marks a GFM task item with a
  // leading `☐` or `☑`; here that marker is drawn as an icon, never as a text glyph.
  const renderText = (hh: Html.H<Msg>, value: string) => {
    const task = taskMarkerOf(value)
    const text = task === null ? value : value.slice(TASK_MARKER_LENGTH)
    const parts: ReadonlyArray<View.Content<Msg> | string> = hasHighlight
      ? renderHighlightedTextNodes(hh, text, {
          query: highlightQuery,
          caseSensitive: highlightCaseSensitive,
          activeOccurrenceIndex: activeHighlightIndex,
          cursor
        })
      : [text]
    if (task === null) {
      if (parts.length === 1 && typeof parts[0] === "string") return parts[0]
      return hh.span.class("contents").children(...parts)
    }
    return hh.span.class("contents").children(
      Icon(hh, {
        name: task ? "square-check" : "square",
        size: ICON_SIZES.inline,
        label: task ? "Done" : "Not done",
        className: "oa-md-task-box mr-1.5 inline-block align-[-0.125em]"
      }).attr("data-task-checked", task ? "true" : "false"),
      ...parts
    )
  }

  // A code block: standard Darklit frame with language label top-left and
  // copy action top-right (matching `CodeBlock` across chat, library, and docs).
  const showCopy = options.showCopyButton !== false
  const copyKeyPrefix = options.copyKey ?? "md"
  let codeBlockIndex = 0
  const renderCodeBlock = (hh: Html.H<Msg>, value: string, language?: string | undefined) => {
    const langLabel = formatCodeLanguageLabel(language)
    const pre = hh.pre.children(
      hh.code.children(
        ...(hasHighlight
          ? renderHighlightedTextNodes(hh, value, {
              query: highlightQuery,
              caseSensitive: highlightCaseSensitive,
              activeOccurrenceIndex: activeHighlightIndex,
              cursor
            })
          : value.split("\n").map((line, lineIdx, all) =>
              hh.span.children(
                ...tokenizeCodeLine(line, language).map((tok) =>
                  tok.kind === "plain"
                    ? tok.text
                    : hh.span.class(`oa-syn-${tok.kind}`).children(tok.text)
                ),
                lineIdx < all.length - 1 ? "\n" : ""
              )
            ))
      )
    )
    const index = codeBlockIndex
    if (showCopy) codeBlockIndex += 1
    const copyControl = showCopy
      ? CopyButton(hh, {
          key: `${copyKeyPrefix}-code-${index}`,
          props: {
            copyValue: value,
            ...(options.copyLabel !== undefined ? { label: options.copyLabel } : {}),
            ...(options.copiedLabel !== undefined ? { copiedLabel: options.copiedLabel } : {}),
            size: "2xs",
            variant: "ghost",
            color: "secondary",
            uniform: options.copyLabel === undefined,
            ariaLabel: langLabel === "markdown" ? "Copy markdown" : "Copy code",
            testId: "oa-codeblock-copy"
          }
        })
      : null
    if (langLabel.length > 0) {
      return hh.div.class("oa-md-code oa-codeblock").children(
        hh.div.class("oa-codeblock-header").children(
          hh.span(langLabel),
          copyControl
        ),
        pre
      )
    }
    if (copyControl === null) return pre
    return hh.div.class("oa-md-code oa-codeblock").children(
      hh.div.class("oa-codeblock-copy-floating").children(copyControl),
      pre
    )
  }

  const viewConfig: Markdown.ViewConfig<Msg> = {
    views: hasHighlight
      ? {
          ...tableViews,
          Text: (hh, { value }) => renderText(hh, value),
          InlineCode: (hh, { value }) =>
            hh.code.children(
              ...renderHighlightedTextNodes(hh, value, {
                query: highlightQuery,
                caseSensitive: highlightCaseSensitive,
                activeOccurrenceIndex: activeHighlightIndex,
                cursor
              })
            ),
          CodeBlock: (hh, { value, language }) => renderCodeBlock(hh, value, Option.getOrUndefined(language))
        }
      : {
          ...tableViews,
          Text: (hh, { value }) => renderText(hh, value),
          CodeBlock: (hh, { value, language }) => renderCodeBlock(hh, value, Option.getOrUndefined(language))
        }
  }

  // Streaming path: split at closed block boundaries so finished prefix blocks reuse cached parses
  // and emit flat top-level nodes directly under `.oa-markdown[data-streaming]`. Existing DOM
  // nodes stay in place while each newly inserted block fades in once via `@starting-style`.
  if (streaming) {
    const segments = splitMarkdownBlocks(options.content) ?? [options.content]
    const lastIndex = segments.length - 1
    const renderedNodes: Array<View.Content<Msg>> = []
    for (let idx = 0; idx < segments.length; idx += 1) {
      const segment = segments[idx]!
      if (segment.trim().length === 0) continue
      const parsed = parseMarkdownBlockCached(segment, idx < lastIndex)
      if (parsed !== null) {
        renderedNodes.push(...Markdown.viewBlocks(h, parsed, viewConfig))
      } else {
        renderedNodes.push(
          h.p
            .class("whitespace-pre-wrap break-words")
            .children(
              ...(hasHighlight
                ? renderHighlightedTextNodes(h, segment, {
                    query: highlightQuery,
                    caseSensitive: highlightCaseSensitive,
                    activeOccurrenceIndex: activeHighlightIndex,
                    cursor
                  })
                : [segment])
            )
        )
      }
    }
    const root = h.div.class(className)
    return (rootAttrs ? root.attrs(rootAttrs) : root).children(...renderedNodes)
  }

  // 1. Fast path: already valid strict CommonMark/GFM
  const direct = tryParseMarkdown(options.content)
  if (direct !== null) {
    return Markdown.view(h, direct, viewConfig).class(className)
  }

  // 2. Normalized path: handle GFM task lists, raw HTML, footnotes, reference links, frontmatter, directives
  const sanitized = sanitizeMarkdownForUi(options.content)
  const parsedSanitized = tryParseMarkdown(sanitized)
  if (parsedSanitized !== null) {
    return Markdown.view(h, parsedSanitized, viewConfig).class(className)
  }

  // 3. Guaranteed fail-safe path: render block-by-block so MarkdownView can never throw during render
  const blocks = splitBlocksOutsideFences(sanitized)
  return h.div.class(className).children(
    ...blocks.map((block, idx) => {
      const parsedBlock = tryParseMarkdown(block)
      if (parsedBlock !== null) {
        return h.div.key(`md-blk-${idx}`).children(Markdown.view(h, parsedBlock, viewConfig))
      }
      return h.p
        .key(`md-raw-${idx}`)
        .class("whitespace-pre-wrap break-words")
        .children(
          ...(hasHighlight
            ? renderHighlightedTextNodes(h, block, {
                query: highlightQuery,
                caseSensitive: highlightCaseSensitive,
                activeOccurrenceIndex: activeHighlightIndex,
                cursor
              })
            : [block])
        )
    })
  )
}
