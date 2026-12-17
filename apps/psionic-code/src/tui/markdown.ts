/**
 * Layer 7 — First-class streaming Markdown renderer configuration for Psionic Code.
 *
 * Fixes streaming table degradation (`streaming: true` -> `false` on turn finalization),
 * configures rounded Psionic Dark box-drawn tables with balanced word-wrapping columns,
 * renders fenced code blocks inside crisp framed syntax-highlighted cards with language
 * labels, renders headings synchronously with zero leaked `#` markers, and tones down
 * horizontal rules to quiet Psionic Dark hairlines.
 */
import path from "node:path"
import { pathToFileURL } from "node:url"
import {
  BoxRenderable,
  CodeRenderable,
  MarkdownRenderable,
  StyledText,
  TextRenderable,
  bg,
  bold,
  fg,
  link,
  underline,
  type BoxOptions,
  type CliRenderer,
  type CodeOptions,
  type MarkdownBlock,
  type MarkdownOptions,
  type MarkdownTableOptions,
  type RenderNodeContext,
  type Renderable,
  type SyntaxStyle,
  type TextChunk
} from "@opentui/core"
import * as Match from "effect/Match"
import { isOsc8Enabled, sanitizeOsc8Url } from "./terminalProtocol.ts"
import type { PsionicThemeTokens } from "./theme.ts"

const LANGUAGE_ALIASES = new Map<string, string>([
  ["ts", "typescript"],
  ["mts", "typescript"],
  ["cts", "typescript"],
  ["typescript", "typescript"],
  ["tsx", "tsx"],
  ["js", "javascript"],
  ["mjs", "javascript"],
  ["cjs", "javascript"],
  ["javascript", "javascript"],
  ["jsx", "jsx"],
  ["sh", "bash"],
  ["zsh", "bash"],
  ["shell", "bash"],
  ["bash", "bash"],
  ["py", "python"],
  ["python", "python"],
  ["rs", "rust"],
  ["rust", "rust"],
  ["rb", "ruby"],
  ["yml", "yaml"],
  ["yaml", "yaml"],
  ["json", "json"],
  ["jsonc", "json"],
  ["md", "markdown"],
  ["markdown", "markdown"],
  ["go", "go"],
  ["c", "c"],
  ["cpp", "cpp"],
  ["cxx", "cpp"],
  ["h", "c"],
  ["hpp", "cpp"],
  ["swift", "swift"],
  ["sql", "sql"],
  ["html", "html"],
  ["css", "css"],
  ["toml", "toml"],
  ["diff", "diff"],
  ["zig", "zig"]
])

export function normalizeCodeLanguage(lang?: string): string | undefined {
  if (!lang) return undefined
  const token = lang.trim().split(/\s+/)[0]?.toLowerCase() ?? ""
  if (token.length === 0) return undefined
  return LANGUAGE_ALIASES.get(token) ?? token
}

export function isClosedCodeFence(raw: string): boolean {
  const trimmed = raw.trimEnd()
  const openMatch = /^ {0,3}(`{3,}|~{3,})/.exec(trimmed)
  if (!openMatch) return true
  const fence = openMatch[1]
  if (!fence) return true
  const fenceChar = fence[0]
  const fenceLen = fence.length
  const firstNewline = trimmed.indexOf("\n")
  if (firstNewline === -1) return false
  const lastNewline = trimmed.lastIndexOf("\n")
  const lastLine = trimmed.slice(lastNewline + 1).trim()
  if (lastLine.length < fenceLen) return false
  for (let i = 0; i < lastLine.length; i += 1) {
    if (lastLine[i] !== fenceChar) return false
  }
  return true
}

/**
 * While a fenced code block is still streaming (closing fence not yet complete),
 * hide a trailing partial closing fence line (e.g. `\n\`` or `\n\`\``) so stray
 * backticks never flash inside the code card right before the closing fence completes.
 */
export function stripTrailingPartialCodeFence(codeText: string, raw?: string): string {
  if (!raw || isClosedCodeFence(raw)) return codeText
  const openMatch = /^ {0,3}(`{3,}|~{3,})/.exec(raw)
  const fence = openMatch?.[1]
  if (!fence) return codeText
  const fenceChar = fence[0]
  if (!fenceChar) return codeText
  const fenceLen = fence.length

  const lastNewline = codeText.lastIndexOf("\n")
  const lastLine = lastNewline === -1 ? codeText : codeText.slice(lastNewline + 1)
  const trimmedLeading = lastLine.replace(/^ {0,3}/, "")
  if (trimmedLeading.length === 0 || trimmedLeading.length >= fenceLen) {
    return codeText
  }
  for (let i = 0; i < trimmedLeading.length; i += 1) {
    if (trimmedLeading[i] !== fenceChar) return codeText
  }
  return lastNewline === -1 ? "" : codeText.slice(0, lastNewline)
}

export const DEFAULT_TABLE_MAX_ROW_LINES = 4
export const DEFAULT_TABLE_MIN_COLUMN_WIDTH = 10

const INTERNAL_PROMPT_XML_TAGS = [
  "system-reminder",
  "local-command-caveat",
  "command-name",
  "command-message",
  "command-args",
  "local-command-stdout",
  "invoked_skills",
  "ide_opened_file",
  "ide_selection",
  "ide_diagnostics",
  "task-notification",
  "antml:thinking"
] as const

const INTERNAL_XML_TAG_GROUP = INTERNAL_PROMPT_XML_TAGS.map((t) =>
  t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
).join("|")

const INTERNAL_XML_BLOCK_RE = new RegExp(
  `<(${INTERNAL_XML_TAG_GROUP})(?:\\s[^>]*)?>[\\s\\S]*?<\\/\\1>`,
  "gi"
)
const INTERNAL_XML_ORPHAN_RE = new RegExp(
  `<\\/?(?:${INTERNAL_XML_TAG_GROUP})(?:\\s[^>]*)?>`,
  "gi"
)

/**
 * Strip internal system/prompt XML wrapper tags (e.g. `<system-reminder>`,
 * `<invoked_skills>`, `<ide_selection>`) before Markdown lexing while keeping
 * fenced code blocks (` ``` ` / `~~~`) and regular HTML/JSX untouched.
 */
export function stripPromptXmlTags(markdown: string): string {
  if (markdown.length === 0 || !markdown.includes("<")) return markdown
  const lines = markdown.split("\n")
  const segments: Array<{ readonly code: boolean; readonly text: string }> = []
  let inFence = false
  let fenceChar = ""
  let fenceLen = 0
  let current: Array<string> = []

  const flush = (isCode: boolean): void => {
    if (current.length > 0) {
      segments.push({ code: isCode, text: current.join("\n") })
      current = []
    }
  }

  for (const line of lines) {
    const trimmed = line.trimStart()
    if (!inFence) {
      const open = /^(`{3,}|~{3,})/.exec(trimmed)
      if (open) {
        flush(false)
        inFence = true
        fenceChar = open[1]![0]!
        fenceLen = open[1]!.length
        current.push(line)
        continue
      }
      current.push(line)
    } else {
      current.push(line)
      const closeRe = new RegExp(`^${fenceChar}{${fenceLen},}\\s*$`)
      if (closeRe.test(trimmed)) {
        flush(true)
        inFence = false
      }
    }
  }
  flush(inFence)

  const cleaned = segments
    .map((seg) => {
      if (seg.code) return seg.text
      // Preserve inline backtick code spans untouched while stripping internal XML tags around them.
      const parts = seg.text.split(/(`[^`\n]+`)/g)
      return parts
        .map((part, idx) => {
          if (idx % 2 === 1) return part
          return part
            .replace(INTERNAL_XML_BLOCK_RE, "")
            .replace(INTERNAL_XML_ORPHAN_RE, "")
        })
        .join("")
    })
    .join("\n")

  return cleaned.replace(/\n{3,}/g, "\n\n").trim()
}

export function prepareMarkdownForDisplay(
  raw: string,
  options: { readonly stripXmlTags?: boolean | undefined } = {}
): string {
  if (options.stripXmlTags === false) return raw
  return stripPromptXmlTags(raw)
}

// --- Native OpenTUI TextChunk.link OSC 8 Hyperlink Builder ---

export interface MarkdownLinkOptions {
  readonly cwd?: string | undefined
  readonly enabled?: boolean | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly baseFg?: string | undefined
  readonly baseBold?: boolean | undefined
}

function resolveLinkTargetUrl(rawTarget: string, cwd?: string): string | undefined {
  const trimmed = rawTarget.trim()
  if (trimmed.length === 0) return undefined
  const isRootFileLineRef = /^[A-Za-z_][A-Za-z0-9_.-]*\.[A-Za-z]{1,10}:\d+(?::\d+)?$/.test(trimmed)
  if (!isRootFileLineRef && /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    return sanitizeOsc8Url(trimmed)
  }
  if (!cwd) return undefined
  const fileOnly = trimmed.replace(/:(\d+)(?::(\d+))?$/, "")
  if (fileOnly.length === 0 || fileOnly.startsWith("#")) return undefined
  try {
    const resolved = path.resolve(cwd, fileOnly)
    return sanitizeOsc8Url(pathToFileURL(resolved).href)
  } catch {
    return undefined
  }
}

function trimUrlTrailingPunctuation(raw: string): readonly [string, string] {
  let url = raw
  let trailing = ""
  while (url.length > 0) {
    const last = url[url.length - 1]!
    if (last === "." || last === "," || last === ";" || last === ":" || last === "!" || last === "?") {
      trailing = last + trailing
      url = url.slice(0, -1)
      continue
    }
    if (last === ")") {
      const opens = (url.match(/\(/g) ?? []).length
      const closes = (url.match(/\)/g) ?? []).length
      if (closes > opens) {
        trailing = last + trailing
        url = url.slice(0, -1)
        continue
      }
    }
    break
  }
  return [url, trailing]
}

const WORKSPACE_FILE_PATH_SOURCE =
  "(?<![A-Za-z0-9_.-:@/])(?:(?:\\/|\\.\\.?\\/)?(?:@?[A-Za-z0-9_.-]+\\/)+[A-Za-z0-9_.-]+\\.[A-Za-z0-9]{1,10}(?::\\d+(?::\\d+)?)?|[A-Za-z_][A-Za-z0-9_.-]*\\.[A-Za-z]{1,10}:\\d+(?::\\d+)?)"

const WORKSPACE_FILE_PATH_TEST_RE = new RegExp(WORKSPACE_FILE_PATH_SOURCE)

const INLINE_TOKEN_RE = new RegExp(
  "(`[^`\\n]+`)|(\\*\\*[^*\\n]+\\*\\*)|(\\[([^\\]]+)\\]\\(([^)\\n]+)\\))|(\\b(?:https?|file):\\/\\/[^\\s<>()]+(?:\\([^\\s<>()]*\\)[^\\s<>()]*)*)|(\\b[A-Za-z0-9_.-]+\\/[A-Za-z0-9_.-]+#\\d+\\b)|(" +
    WORKSPACE_FILE_PATH_SOURCE +
    ")",
  "g"
)

export function containsLinkableTarget(text: string, cwd?: string): boolean {
  if (text.length === 0) return false
  if (/\[[^\]]+\]\([^)\n]+\)/.test(text)) return true
  if (/\b(?:https?|file):\/\//.test(text)) return true
  if (/\b[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+#\d+\b/.test(text)) return true
  if (cwd && WORKSPACE_FILE_PATH_TEST_RE.test(text)) {
    return true
  }
  return false
}

/**
 * Convert inline prose into OpenTUI `TextChunk[]` with native `TextChunk.link`
 * OSC 8 hyperlink metadata for Markdown links `[label](url)`, bare `http(s)://` /
 * `file://` URLs, `owner/repo#N` GitHub references, and workspace file paths
 * (when `cwd` is provided). Rejects unsafe URLs via `sanitizeOsc8Url()` and
 * leaves inline backtick code spans untouched.
 */
export function buildLinkedStyledChunks(
  text: string,
  theme: PsionicThemeTokens,
  options: MarkdownLinkOptions = {}
): Array<TextChunk> {
  const baseFg = options.baseFg ?? theme.text.primary
  const linksEnabled = options.enabled ?? isOsc8Enabled(options.env)
  const makePlain = (value: string): TextChunk =>
    options.baseBold ? bold(fg(baseFg)(value)) : fg(baseFg)(value)
  const makeLinkChunk = (label: string, safeUrl: string): TextChunk => {
    const styled = options.baseBold
      ? bold(underline(fg(theme.syntax.link)(label)))
      : underline(fg(theme.syntax.link)(label))
    return linksEnabled ? link(safeUrl)(styled) : styled
  }

  const chunks: Array<TextChunk> = []
  let lastIndex = 0
  INLINE_TOKEN_RE.lastIndex = 0
  let match: RegExpExecArray | null

  while ((match = INLINE_TOKEN_RE.exec(text)) !== null) {
    const full = match[0]!
    const idx = match.index
    if (idx > lastIndex) {
      chunks.push(makePlain(text.slice(lastIndex, idx)))
    }

    const codeSpan = match[1]
    const boldSpan = match[2]
    const mdLinkFull = match[3]
    const mdLabel = match[4]
    const mdTarget = match[5]
    const bareUrl = match[6]
    const ghRef = match[7]
    const fileRef = match[8]

    if (codeSpan) {
      const inner = codeSpan.slice(1, -1)
      const styledCode = bg(theme.surface.inlineCode)(fg(theme.syntax.code)(inner))
      chunks.push(options.baseBold ? bold(styledCode) : styledCode)
    } else if (boldSpan) {
      chunks.push(bold(fg(theme.syntax.heading)(boldSpan.slice(2, -2))))
    } else if (mdLinkFull && mdLabel !== undefined && mdTarget !== undefined) {
      const resolvedUrl = resolveLinkTargetUrl(mdTarget, options.cwd)
      if (resolvedUrl) {
        chunks.push(makeLinkChunk(mdLabel, resolvedUrl))
      } else {
        chunks.push(makePlain(mdLabel))
      }
    } else if (bareUrl) {
      const [url, trailing] = trimUrlTrailingPunctuation(bareUrl)
      const safeUrl = sanitizeOsc8Url(url)
      if (safeUrl) {
        chunks.push(makeLinkChunk(url, safeUrl))
        if (trailing.length > 0) chunks.push(makePlain(trailing))
      } else {
        chunks.push(makePlain(bareUrl))
      }
    } else if (ghRef) {
      const [repoPart, numPart] = ghRef.split("#")
      const safeUrl =
        repoPart && numPart
          ? sanitizeOsc8Url(`https://github.com/${repoPart}/issues/${numPart}`)
          : undefined
      if (safeUrl) {
        chunks.push(makeLinkChunk(ghRef, safeUrl))
      } else {
        chunks.push(makePlain(ghRef))
      }
    } else if (fileRef && options.cwd) {
      const resolvedUrl = resolveLinkTargetUrl(fileRef, options.cwd)
      if (resolvedUrl) {
        chunks.push(makeLinkChunk(fileRef, resolvedUrl))
      } else {
        chunks.push(makePlain(fileRef))
      }
    } else {
      chunks.push(makePlain(full))
    }

    lastIndex = idx + full.length
  }

  if (lastIndex < text.length) {
    chunks.push(makePlain(text.slice(lastIndex)))
  }
  if (chunks.length === 0) {
    chunks.push(makePlain(""))
  }
  return chunks
}

export function buildLinkedStyledText(
  text: string,
  theme: PsionicThemeTokens,
  options: MarkdownLinkOptions = {}
): StyledText {
  return new StyledText(buildLinkedStyledChunks(text, theme, options))
}

// --- Narrow Terminal Vertical Key-Value Table Fallback ---

export interface MarkdownTableTokenLike {
  readonly type?: "table" | undefined
  readonly kind?: string | undefined
  readonly header?: ReadonlyArray<string | { readonly text?: string | undefined; readonly raw?: string | undefined }> | undefined
  readonly rows?: ReadonlyArray<ReadonlyArray<string | { readonly text?: string | undefined; readonly raw?: string | undefined }>> | undefined
  readonly children?: ReadonlyArray<MarkdownBlock> | undefined
}

function cellText(
  cell: string | { readonly text?: string | undefined; readonly raw?: string | undefined } | undefined
): string {
  if (cell === undefined) return ""
  if (typeof cell === "string") return cell.trim()
  if (typeof cell.raw === "string" && cell.raw.trim().length > 0) return cell.raw.trim()
  return typeof cell.text === "string" ? cell.text.trim() : ""
}

export function extractMarkdownTableData(
  token: MarkdownTableTokenLike
): { readonly headers: ReadonlyArray<string>; readonly rows: ReadonlyArray<ReadonlyArray<string>> } | undefined {
  if (Array.isArray(token.header) && token.header.length > 0) {
    const headers = token.header.map((c) => cellText(c))
    const rows = Array.isArray(token.rows)
      ? token.rows.map((row) => (Array.isArray(row) ? row.map((c) => cellText(c)) : []))
      : []
    return { headers, rows }
  }
  if (token.children && token.children.length > 0) {
    const rowBlocks = token.children.filter((child) => child.kind === "row")
    if (rowBlocks.length === 0) return undefined
    const readBlockCell = (cell: MarkdownBlock): string =>
      cell.raw.trim().length > 0 ? cell.raw.trim() : cell.text.trim()
    const headers = rowBlocks[0]!.children
      .filter((child) => child.kind === "cell")
      .map(readBlockCell)
    if (headers.length === 0) return undefined
    const rows = rowBlocks.slice(1).map((row) =>
      row.children.filter((child) => child.kind === "cell").map(readBlockCell)
    )
    return { headers, rows }
  }
  return undefined
}

/**
 * Determine whether a Markdown table should automatically fall back from a
 * horizontal box-drawn grid to stacked vertical key-value cards on narrow
 * terminals or when cell wrapping would exceed `maxRowLines` (default: 4).
 */
export function shouldUseVerticalTableFallback(options: {
  readonly headers: ReadonlyArray<string>
  readonly rows: ReadonlyArray<ReadonlyArray<string>>
  readonly terminalWidth: number
  readonly maxRowLines?: number | undefined
  readonly minColumnWidth?: number | undefined
}): boolean {
  const cols = options.headers.length
  if (cols < 2 || !Number.isFinite(options.terminalWidth) || options.terminalWidth <= 0) {
    return false
  }
  const width = Math.floor(options.terminalWidth)
  const maxRowLines = Math.max(1, Math.floor(options.maxRowLines ?? DEFAULT_TABLE_MAX_ROW_LINES))
  const minColWidth = Math.max(4, Math.floor(options.minColumnWidth ?? DEFAULT_TABLE_MIN_COLUMN_WIDTH))

  if (width < 60 && cols >= 3) return true

  // Grid borders (`cols + 1`) + horizontal cell padding (`cols * 2`).
  const overhead = cols + 1 + cols * 2
  const available = width - overhead
  if (available < cols * minColWidth) {
    return true
  }

  // Compute intrinsic max length per column and allocate proportional widths.
  const intrinsic = new Array<number>(cols).fill(1)
  for (let c = 0; c < cols; c += 1) {
    intrinsic[c] = Math.max(intrinsic[c]!, options.headers[c]?.length ?? 1)
  }
  for (const row of options.rows) {
    for (let c = 0; c < cols; c += 1) {
      intrinsic[c] = Math.max(intrinsic[c]!, row[c]?.length ?? 0)
    }
  }
  const totalIntrinsic = intrinsic.reduce((sum, n) => sum + n, 0)
  if (totalIntrinsic <= available) {
    return false
  }

  const colWidths = intrinsic.map((len) =>
    Math.max(minColWidth, Math.floor((len / totalIntrinsic) * available))
  )

  for (const row of options.rows) {
    for (let c = 0; c < cols; c += 1) {
      const value = row[c] ?? ""
      const colW = Math.max(1, colWidths[c]!)
      const wrappedLines = value
        .split("\n")
        .reduce((acc, line) => acc + Math.max(1, Math.ceil(line.length / colW)), 0)
      if (wrappedLines > maxRowLines) {
        return true
      }
    }
  }

  return false
}

/**
 * Format a Markdown table as stacked vertical `Key: Value` cards separated by
 * quiet hairlines (`───`) for narrow panes.
 */
export function formatVerticalKeyValueTable(
  headers: ReadonlyArray<string>,
  rows: ReadonlyArray<ReadonlyArray<string>>
): string {
  if (headers.length === 0 || rows.length === 0) return ""
  const maxKeyLen = Math.min(
    24,
    headers.reduce((max, h) => Math.max(max, h.length), 0)
  )
  const blocks: Array<string> = []
  for (const row of rows) {
    const lines: Array<string> = []
    for (let c = 0; c < headers.length; c += 1) {
      const key = headers[c] ?? `Col ${c + 1}`
      const val = row[c] ?? ""
      const paddedKey = `${key}:`.padEnd(maxKeyLen + 2, " ")
      lines.push(`${paddedKey}${val}`)
    }
    blocks.push(lines.join("\n"))
  }
  return blocks.join("\n───\n")
}

export function buildVerticalKeyValueTableRenderable(
  renderer: CliRenderer,
  theme: PsionicThemeTokens,
  headers: ReadonlyArray<string>,
  rows: ReadonlyArray<ReadonlyArray<string>>,
  options: MarkdownLinkOptions = {}
): BoxRenderable {
  const container = new BoxRenderable(renderer, {
    width: "100%",
    flexDirection: "column",
    marginTop: 0,
    border: ["left"],
    borderStyle: "single",
    borderColor: theme.border.subtle,
    paddingLeft: 1
  })
  const maxKeyLen = Math.min(
    24,
    headers.reduce((max, h) => Math.max(max, h.length), 0)
  )
  for (let r = 0; r < rows.length; r += 1) {
    const row = rows[r]!
    for (let c = 0; c < headers.length; c += 1) {
      const key = headers[c] ?? `Col ${c + 1}`
      const val = row[c] ?? ""
      const keyLabel = `${key}:`.padEnd(maxKeyLen + 2, " ")
      const valueChunks = buildLinkedStyledChunks(val, theme, {
        ...options,
        baseFg: theme.text.primary
      })
      container.add(
        new TextRenderable(renderer, {
          content: new StyledText([bold(fg(theme.text.muted)(keyLabel)), ...valueChunks]),
          width: "100%",
          wrapMode: "word"
        })
      )
    }
    if (r < rows.length - 1) {
      container.add(
        new TextRenderable(renderer, {
          content: "───",
          fg: theme.border.subtle,
          width: "100%",
          height: 1
        })
      )
    }
  }
  return container
}

export function createPsionicTableOptions(theme: PsionicThemeTokens): MarkdownTableOptions {
  return {
    style: "grid",
    borders: true,
    outerBorder: true,
    borderStyle: "rounded",
    borderColor: theme.border.subtle,
    cellPaddingX: 1,
    cellPaddingY: 0,
    widthMode: "content",
    columnFitter: "balanced",
    wrapMode: "word",
    selectable: true
  }
}

function headingColorForDepth(depth: number, theme: PsionicThemeTokens): string {
  return Match.value(depth).pipe(
    Match.when(1, () => theme.syntax.heading),
    Match.when(2, () => theme.syntax.heading),
    Match.when(3, () => theme.syntax.keyword),
    Match.orElse(() => theme.text.secondary)
  )
}

function buildHeadingStyledText(
  rawText: string,
  color: string,
  theme: PsionicThemeTokens,
  linkOptions?: MarkdownLinkOptions
): StyledText {
  // Strip outer bold wrappers if a model wrote `## **Heading**` and highlight inline `code` & OSC 8 links.
  const cleaned = rawText.replace(/^\*\*(.+)\*\*$/, "$1").trim()
  if (linkOptions && containsLinkableTarget(cleaned, linkOptions.cwd)) {
    return buildLinkedStyledText(cleaned, theme, {
      ...linkOptions,
      baseFg: color,
      baseBold: true
    })
  }
  const parts = cleaned.split(/(`[^`]+`)/g).filter((part) => part.length > 0)
  const chunks = parts.map((part) => {
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return bold(bg(theme.surface.inlineCode)(fg(theme.syntax.code)(part.slice(1, -1))))
    }
    return bold(fg(color)(part))
  })
  return new StyledText(chunks)
}

interface MarkdownCodeBlockToken {
  readonly type?: "code" | undefined
  readonly kind?: string | undefined
  readonly raw?: string | undefined
  readonly text?: string | undefined
  readonly lang?: string | undefined
}

function resolveCodeCardFiletype(
  token: MarkdownCodeBlockToken,
  streaming: boolean
): string | undefined {
  const rawLang = typeof token.lang === "string" ? token.lang : undefined
  if (!rawLang) return undefined
  // While streaming, wait until the opening fence line terminates with `\n` before
  // applying the language title/filetype so partial tokens like `ty` / `typ` don't
  // flash in the box header or trigger bogus tree-sitter parser lookups.
  if (streaming && typeof token.raw === "string" && !token.raw.includes("\n")) {
    return undefined
  }
  return normalizeCodeLanguage(rawLang)
}

function buildCodeCardRenderable(
  renderer: CliRenderer,
  syntaxStyle: SyntaxStyle,
  theme: PsionicThemeTokens,
  token: MarkdownCodeBlockToken,
  id: string,
  marginBottom: number,
  streaming: boolean
): BoxRenderable {
  const rawCode = typeof token.text === "string" ? token.text : ""
  const displayCode = streaming
    ? stripTrailingPartialCodeFence(rawCode, token.raw)
    : rawCode
  const filetype = resolveCodeCardFiletype(token, streaming)

  const cardOptions: BoxOptions = {
    id,
    width: "100%",
    flexDirection: "column",
    marginTop: 0,
    marginBottom,
    backgroundColor: theme.surface.ground,
    border: true,
    borderStyle: "rounded",
    borderColor: theme.border.subtle,
    titleColor: theme.text.muted,
    titleAlignment: "left",
    paddingLeft: 1,
    paddingRight: 1
  }
  if (filetype) {
    cardOptions.title = ` ${filetype} `
  }
  const card = new BoxRenderable(renderer, cardOptions)

  const codeOptions: CodeOptions = {
    id: `${id}-code`,
    content: displayCode,
    syntaxStyle,
    fg: theme.syntax.code,
    bg: theme.surface.ground,
    conceal: false,
    drawUnstyledText: true,
    streaming,
    wrapMode: "word",
    width: "100%"
  }
  if (filetype) {
    codeOptions.filetype = filetype
  }
  card.add(new CodeRenderable(renderer, codeOptions))
  return card
}

function updateCodeCardRenderable(
  renderable: Renderable,
  syntaxStyle: SyntaxStyle,
  theme: PsionicThemeTokens,
  token: MarkdownCodeBlockToken,
  marginBottom: number,
  streaming: boolean
): void {
  if (!(renderable instanceof BoxRenderable)) {
    return
  }
  const rawCode = typeof token.text === "string" ? token.text : ""
  const displayCode = streaming
    ? stripTrailingPartialCodeFence(rawCode, token.raw)
    : rawCode
  const filetype = resolveCodeCardFiletype(token, streaming)
  const nextTitle = filetype ? ` ${filetype} ` : undefined
  if (renderable.title !== nextTitle) {
    renderable.title = nextTitle
  }
  if (renderable.marginBottom !== marginBottom) {
    renderable.marginBottom = marginBottom
  }

  const child = renderable.getChildren()[0]
  if (!(child instanceof CodeRenderable)) {
    return
  }
  child.syntaxStyle = syntaxStyle
  if (child.filetype !== filetype) {
    child.filetype = filetype
  }
  child.fg = theme.syntax.code
  child.bg = theme.surface.ground
  child.conceal = false
  child.drawUnstyledText = true
  child.streaming = streaming
  if (child.content !== displayCode) {
    child.content = displayCode
  }
}

export interface PsionicMarkdownNodeRendererOptions {
  readonly cwd?: string | undefined
  readonly enableLinks?: boolean | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly fg?: string | undefined
  readonly narrowTableMaxRowLines?: number | undefined
  readonly narrowTableMinColumnWidth?: number | undefined
}

interface MarkdownListItemTokenLike {
  readonly type?: string | undefined
  readonly raw?: string | undefined
  readonly text?: string | undefined
  readonly task?: boolean | undefined
  readonly checked?: boolean | undefined
  readonly tokens?: ReadonlyArray<MarkdownNestedTokenLike> | undefined
}

interface MarkdownNestedTokenLike {
  readonly type: string
  readonly raw?: string | undefined
  readonly text?: string | undefined
  readonly depth?: number | undefined
  readonly lang?: string | undefined
  readonly ordered?: boolean | undefined
  readonly start?: number | string | undefined
  readonly items?: ReadonlyArray<MarkdownListItemTokenLike> | undefined
  readonly tokens?: ReadonlyArray<MarkdownNestedTokenLike> | undefined
}

function collectLinkSearchableText(token: MarkdownNestedTokenLike): string {
  if (token.type === "code") return ""
  const parts: Array<string> = []
  if (typeof token.text === "string" && token.text.length > 0) {
    parts.push(token.text)
  } else if (typeof token.raw === "string" && token.raw.length > 0) {
    parts.push(token.raw)
  }
  if (Array.isArray(token.items)) {
    for (const item of token.items) {
      if (typeof item.text === "string" && item.text.length > 0) {
        parts.push(item.text)
      } else if (typeof item.raw === "string" && item.raw.length > 0) {
        parts.push(item.raw)
      }
      if (Array.isArray(item.tokens)) {
        for (const child of item.tokens) {
          const sub = collectLinkSearchableText(child)
          if (sub.length > 0) parts.push(sub)
        }
      }
    }
  }
  if (Array.isArray(token.tokens)) {
    for (const child of token.tokens) {
      const sub = collectLinkSearchableText(child)
      if (sub.length > 0) parts.push(sub)
    }
  }
  return parts.join("\n")
}

function buildLinkedBlockquoteRenderable(
  renderer: CliRenderer,
  syntaxStyle: SyntaxStyle,
  theme: PsionicThemeTokens,
  token: MarkdownNestedTokenLike,
  linkOptions: MarkdownLinkOptions,
  marginTop: number = 0
): BoxRenderable {
  const quoteLinkOptions: MarkdownLinkOptions = {
    ...linkOptions,
    baseFg: theme.text.secondary
  }
  const box = new BoxRenderable(renderer, {
    width: "100%",
    flexDirection: "column",
    flexShrink: 0,
    marginTop,
    border: ["left"],
    borderStyle: "single",
    borderColor: theme.border.subtle,
    paddingLeft: 1
  })

  if (Array.isArray(token.tokens) && token.tokens.length > 0) {
    let pendingMarginTop = 0
    for (let i = 0; i < token.tokens.length; i += 1) {
      const child = token.tokens[i]!
      if (child.type === "space") {
        pendingMarginTop = 1
        continue
      }
      if (child.type === "list") {
        box.add(
          buildLinkedListRenderable(
            renderer,
            syntaxStyle,
            theme,
            child,
            quoteLinkOptions,
            pendingMarginTop
          )
        )
        pendingMarginTop = 0
        continue
      }
      if (child.type === "blockquote") {
        box.add(
          buildLinkedBlockquoteRenderable(
            renderer,
            syntaxStyle,
            theme,
            child,
            quoteLinkOptions,
            pendingMarginTop
          )
        )
        pendingMarginTop = 0
        continue
      }
      if (child.type === "code") {
        const card = buildCodeCardRenderable(
          renderer,
          syntaxStyle,
          theme,
          child as MarkdownCodeBlockToken,
          `psionic-bq-code-${i}`,
          0,
          false
        )
        card.marginTop = pendingMarginTop
        box.add(card)
        pendingMarginTop = 0
        continue
      }
      if (child.type === "heading") {
        const depth = typeof child.depth === "number" ? child.depth : 2
        const color = headingColorForDepth(depth, theme)
        box.add(
          new TextRenderable(renderer, {
            content: buildHeadingStyledText(child.text ?? child.raw ?? "", color, theme, quoteLinkOptions),
            marginTop: pendingMarginTop,
            width: "100%",
            wrapMode: "word"
          })
        )
        pendingMarginTop = 0
        continue
      }
      const childText =
        typeof child.text === "string"
          ? child.text
          : typeof child.raw === "string"
            ? child.raw
            : ""
      if (childText.length > 0) {
        box.add(
          new TextRenderable(renderer, {
            content: buildLinkedStyledText(childText, theme, quoteLinkOptions),
            marginTop: pendingMarginTop,
            width: "100%",
            wrapMode: "word"
          })
        )
        pendingMarginTop = 0
      }
    }
    if (box.getChildren().length > 0) {
      return box
    }
  }

  const rawText =
    typeof token.text === "string"
      ? token.text
      : typeof token.raw === "string"
        ? token.raw.replace(/^ {0,3}>\s?/gm, "").trimEnd()
        : ""
  box.add(
    new TextRenderable(renderer, {
      content: buildLinkedStyledText(rawText, theme, quoteLinkOptions),
      marginTop: 0,
      width: "100%",
      wrapMode: "word"
    })
  )
  return box
}

function buildLinkedListRenderable(
  renderer: CliRenderer,
  syntaxStyle: SyntaxStyle,
  theme: PsionicThemeTokens,
  token: MarkdownNestedTokenLike,
  linkOptions: MarkdownLinkOptions,
  marginTop: number = 0
): BoxRenderable {
  const listBox = new BoxRenderable(renderer, {
    width: "100%",
    flexDirection: "column",
    flexShrink: 0,
    marginTop
  })

  const rawItems: ReadonlyArray<MarkdownListItemTokenLike> =
    Array.isArray(token.items) && token.items.length > 0
      ? token.items
      : splitSyntheticListLines(token.raw ?? token.text ?? "")

  const ordered = token.ordered === true
  const startNum =
    token.start === "" || token.start === undefined || token.start === null
      ? 1
      : Number(token.start) || 1
  const markerWidth = Math.max(
    1,
    ...rawItems.map((_, idx) => (ordered ? `${startNum + idx}.` : "-").length)
  )

  for (let idx = 0; idx < rawItems.length; idx += 1) {
    const item = rawItems[idx]!
    const marker = ordered ? `${startNum + idx}.` : "-"
    const looseBottom = typeof item.raw === "string" && /\n[ \t]*\n$/.test(item.raw) ? 1 : 0

    const row = new BoxRenderable(renderer, {
      width: "100%",
      flexDirection: "row",
      flexShrink: 0,
      marginTop: 0,
      marginBottom: looseBottom
    })

    row.add(
      new TextRenderable(renderer, {
        content: `${marker.padStart(markerWidth, " ")} `,
        fg: theme.text.muted,
        width: markerWidth + 1,
        flexShrink: 0,
        selectable: false
      })
    )

    const contentCol = new BoxRenderable(renderer, {
      flexDirection: "column",
      flexGrow: 1,
      flexShrink: 1
    })
    row.add(contentCol)

    const taskPrefix = item.task === true ? (item.checked === true ? "[x] " : "[ ] ") : ""
    let taskPrefixConsumed = taskPrefix.length === 0

    if (Array.isArray(item.tokens) && item.tokens.length > 0) {
      let pendingMarginTop = 0
      for (let c = 0; c < item.tokens.length; c += 1) {
        const child = item.tokens[c]!
        if (child.type === "checkbox") continue
        if (child.type === "space") {
          pendingMarginTop = 1
          continue
        }
        if (child.type === "list") {
          contentCol.add(
            buildLinkedListRenderable(renderer, syntaxStyle, theme, child, linkOptions, 0)
          )
          pendingMarginTop = 0
          continue
        }
        if (child.type === "blockquote") {
          contentCol.add(
            buildLinkedBlockquoteRenderable(
              renderer,
              syntaxStyle,
              theme,
              child,
              linkOptions,
              pendingMarginTop
            )
          )
          pendingMarginTop = 0
          continue
        }
        if (child.type === "code") {
          const card = buildCodeCardRenderable(
            renderer,
            syntaxStyle,
            theme,
            child as MarkdownCodeBlockToken,
            `psionic-li-${idx}-code-${c}`,
            0,
            false
          )
          card.marginTop = pendingMarginTop
          contentCol.add(card)
          pendingMarginTop = 0
          continue
        }
        const childTextRaw =
          typeof child.text === "string"
            ? child.text
            : typeof child.raw === "string"
              ? child.raw.trimEnd()
              : ""
        const prefix = taskPrefixConsumed ? "" : taskPrefix
        taskPrefixConsumed = true
        contentCol.add(
          new TextRenderable(renderer, {
            content: buildLinkedStyledText(`${prefix}${childTextRaw}`, theme, linkOptions),
            marginTop: pendingMarginTop,
            width: "100%",
            wrapMode: "word"
          })
        )
        pendingMarginTop = 0
      }
    } else {
      const fallbackText =
        typeof item.text === "string"
          ? item.text
          : typeof item.raw === "string"
            ? item.raw.replace(/^\s*(?:[-*+]|\d+\.)\s+/, "").trimEnd()
            : ""
      contentCol.add(
        new TextRenderable(renderer, {
          content: buildLinkedStyledText(`${taskPrefix}${fallbackText}`, theme, linkOptions),
          marginTop: 0,
          width: "100%",
          wrapMode: "word"
        })
      )
    }

    listBox.add(row)
  }

  return listBox
}

function splitSyntheticListLines(raw: string): ReadonlyArray<MarkdownListItemTokenLike> {
  const lines = raw
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  return lines.map((line) => ({
    type: "list_item",
    raw: line,
    text: line.replace(/^(?:[-*+]|\d+\.)\s+/, "")
  }))
}

function stripMarkdownHeadingMarkers(raw: string): string {
  return raw.replace(/^ {0,3}#{1,6}[ \t]+/, "").replace(/[ \t]+#+[ \t]*$/, "").trim()
}

function markdownBlockToNestedToken(block: MarkdownBlock): MarkdownNestedTokenLike {
  if (block.kind === "quote") {
    const spacedChildren: Array<MarkdownNestedTokenLike> = []
    for (let i = 0; i < block.children.length; i += 1) {
      if (i > 0) spacedChildren.push({ type: "space" })
      spacedChildren.push(markdownBlockToNestedToken(block.children[i]!))
    }
    return {
      type: "blockquote",
      raw: block.raw,
      tokens: spacedChildren
    }
  }
  if (block.kind === "list") {
    const items: Array<MarkdownListItemTokenLike> = block.children
      .filter((child) => child.kind === "item")
      .map((item) => ({
        type: "list_item",
        raw: item.raw,
        ...(item.checked !== undefined ? { task: true, checked: item.checked } : {}),
        tokens: item.children.map(markdownBlockToNestedToken)
      }))
    return {
      type: "list",
      raw: block.raw,
      ordered: block.ordered === true,
      ...(block.start !== undefined && block.start > 0 ? { start: block.start } : {}),
      items
    }
  }
  if (block.kind === "heading") {
    const cleaned = stripMarkdownHeadingMarkers(block.raw)
    return {
      type: "heading",
      raw: block.raw,
      text: cleaned.length > 0 ? cleaned : block.text,
      ...(block.level !== undefined ? { depth: block.level } : {})
    }
  }
  if (block.kind === "code") {
    return {
      type: "code",
      raw: block.raw,
      text: block.text,
      ...(block.lang !== undefined ? { lang: block.lang } : {})
    }
  }
  return {
    type: block.kind,
    raw: block.raw,
    text: block.raw.length > 0 ? block.raw : block.text
  }
}

export function createPsionicMarkdownNodeRenderer(
  renderer: CliRenderer,
  syntaxStyle: SyntaxStyle,
  theme: PsionicThemeTokens,
  options: PsionicMarkdownNodeRendererOptions = {}
): (
  token: MarkdownBlock | { readonly type: string; readonly raw?: string | undefined },
  context?: RenderNodeContext
) => Renderable | undefined {
  const linkOptions: MarkdownLinkOptions = {
    cwd: options.cwd,
    enabled: options.enableLinks,
    env: options.env,
    baseFg: options.fg ?? theme.text.primary
  }
  return (
    token: MarkdownBlock | { readonly type: string; readonly raw?: string | undefined },
    _context?: RenderNodeContext
  ): Renderable | undefined => {
    const rawAny = token as unknown as {
      readonly kind?: string | undefined
      readonly type?: string | undefined
      readonly level?: number | undefined
      readonly depth?: number | undefined
      readonly raw?: string | undefined
      readonly text?: string | undefined
      readonly children?: ReadonlyArray<MarkdownBlock> | undefined
    }
    const kind =
      typeof rawAny.kind === "string"
        ? rawAny.kind
        : typeof rawAny.type === "string"
          ? rawAny.type
          : ""

    if (kind === "rule" || kind === "hr") {
      return new BoxRenderable(renderer, {
        width: "100%",
        height: 1,
        marginTop: 0,
        border: ["top"],
        borderStyle: "single",
        borderColor: theme.border.subtle
      })
    }

    if (kind === "heading") {
      const depth =
        typeof rawAny.level === "number"
          ? rawAny.level
          : typeof rawAny.depth === "number"
            ? rawAny.depth
            : 2
      const fromRaw =
        typeof rawAny.raw === "string" && typeof rawAny.kind === "string"
          ? stripMarkdownHeadingMarkers(rawAny.raw)
          : ""
      const headingText =
        fromRaw.length > 0
          ? fromRaw
          : typeof rawAny.text === "string"
            ? rawAny.text
            : ""
      const color = headingColorForDepth(depth, theme)

      return new TextRenderable(renderer, {
        content: buildHeadingStyledText(headingText, color, theme, linkOptions),
        marginTop: 0,
        width: "100%",
        wrapMode: "word"
      })
    }

    if (kind === "table") {
      const tableData = extractMarkdownTableData(token as unknown as MarkdownTableTokenLike)
      const termWidth = typeof renderer.width === "number" ? renderer.width : 0
      if (
        tableData &&
        termWidth > 0 &&
        shouldUseVerticalTableFallback({
          headers: tableData.headers,
          rows: tableData.rows,
          terminalWidth: termWidth,
          maxRowLines: options.narrowTableMaxRowLines,
          minColumnWidth: options.narrowTableMinColumnWidth
        })
      ) {
        return buildVerticalKeyValueTableRenderable(
          renderer,
          theme,
          tableData.headers,
          tableData.rows,
          linkOptions
        )
      }
      return undefined
    }

    if (kind === "paragraph") {
      const linksActive = options.enableLinks ?? isOsc8Enabled(options.env)
      const paragraphText =
        typeof rawAny.kind === "string" && typeof rawAny.raw === "string" && rawAny.raw.length > 0
          ? rawAny.raw
          : typeof rawAny.text === "string"
            ? rawAny.text
            : typeof rawAny.raw === "string"
              ? rawAny.raw
              : ""
      if (linksActive && containsLinkableTarget(paragraphText, options.cwd)) {
        return new TextRenderable(renderer, {
          content: buildLinkedStyledText(paragraphText, theme, linkOptions),
          marginTop: 0,
          width: "100%",
          wrapMode: "word"
        })
      }
    }

    if (kind === "quote" || kind === "blockquote") {
      const linksActive = options.enableLinks ?? isOsc8Enabled(options.env)
      const nested =
        typeof rawAny.kind === "string" && Array.isArray(rawAny.children)
          ? markdownBlockToNestedToken(token as MarkdownBlock)
          : (token as unknown as MarkdownNestedTokenLike)
      const searchable = collectLinkSearchableText(nested)
      if (linksActive && containsLinkableTarget(searchable, options.cwd)) {
        return buildLinkedBlockquoteRenderable(
          renderer,
          syntaxStyle,
          theme,
          nested,
          linkOptions,
          0
        )
      }
    }

    if (kind === "list") {
      const linksActive = options.enableLinks ?? isOsc8Enabled(options.env)
      const nested =
        typeof rawAny.kind === "string" && Array.isArray(rawAny.children)
          ? markdownBlockToNestedToken(token as MarkdownBlock)
          : (token as unknown as MarkdownNestedTokenLike)
      const searchable = collectLinkSearchableText(nested)
      if (linksActive && containsLinkableTarget(searchable, options.cwd)) {
        return buildLinkedListRenderable(
          renderer,
          syntaxStyle,
          theme,
          nested,
          linkOptions,
          0
        )
      }
    }

    return undefined
  }
}

export function createPsionicMarkdownRenderable(
  renderer: CliRenderer,
  syntaxStyle: SyntaxStyle,
  theme: PsionicThemeTokens,
  options: {
    readonly id?: string | undefined
    readonly content?: string | undefined
    readonly streaming?: boolean | undefined
    readonly fg?: string | undefined
    readonly cwd?: string | undefined
    readonly enableLinks?: boolean | undefined
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly stripXmlTags?: boolean | undefined
    readonly narrowTableMaxRowLines?: number | undefined
    readonly narrowTableMinColumnWidth?: number | undefined
  } = {}
): MarkdownRenderable {
  const initialContent = prepareMarkdownForDisplay(options.content ?? "", {
    stripXmlTags: options.stripXmlTags
  })
  const nodeRenderer = createPsionicMarkdownNodeRenderer(renderer, syntaxStyle, theme, {
    cwd: options.cwd,
    enableLinks: options.enableLinks,
    env: options.env,
    fg: options.fg ?? theme.text.primary,
    narrowTableMaxRowLines: options.narrowTableMaxRowLines,
    narrowTableMinColumnWidth: options.narrowTableMinColumnWidth
  })
  let mdRef: MarkdownRenderable | undefined
  let codeCardSeq = 0
  const codeCardsByIndex = new Map<number, BoxRenderable>()
  const mdOptions: MarkdownOptions = {
    content: "",
    syntaxStyle,
    fg: options.fg ?? theme.text.primary,
    conceal: true,
    concealCode: false,
    streaming: options.streaming ?? true,
    tableOptions: createPsionicTableOptions(theme),
    renderBlock: (block, context) => {
      if (block.kind === "code") {
        const activeStreaming =
          (mdRef ? mdRef.streaming : (options.streaming ?? true)) && block.closed !== true
        const activeStyle = context.syntaxStyle ?? mdRef?.syntaxStyle ?? syntaxStyle
        const existing = codeCardsByIndex.get(block.index)
        if (existing && !existing.isDestroyed && existing.parent !== null) {
          updateCodeCardRenderable(existing, activeStyle, theme, block, 0, activeStreaming)
          return existing
        }
        codeCardSeq += 1
        const card = buildCodeCardRenderable(
          renderer,
          activeStyle,
          theme,
          block,
          `psionic-md-code-${block.index}-${codeCardSeq}`,
          0,
          activeStreaming
        )
        codeCardsByIndex.set(block.index, card)
        return card
      }
      return nodeRenderer(block, context)
    },
    width: "100%"
  }
  if (options.id !== undefined) {
    mdOptions.id = options.id
  }
  const md = new MarkdownRenderable(renderer, mdOptions)
  mdRef = md
  if (initialContent.length > 0) {
    md.content = initialContent
    for (const child of md.getChildren()) {
      if ("drawUnstyledText" in child) {
        ;(child as { drawUnstyledText: boolean }).drawUnstyledText = true
      }
    }
  }
  return md
}

export function createPsionicThinkingMarkdownRenderable(
  renderer: CliRenderer,
  thinkingSyntaxStyle: SyntaxStyle,
  theme: PsionicThemeTokens,
  options: {
    readonly id?: string | undefined
    readonly content?: string | undefined
    readonly streaming?: boolean | undefined
  } = {}
): MarkdownRenderable {
  return createPsionicMarkdownRenderable(renderer, thinkingSyntaxStyle, theme, {
    ...options,
    fg: theme.text.secondary
  })
}
