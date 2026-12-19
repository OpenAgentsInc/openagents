/**
 * Layer 7 — Streaming Markdown renderer configuration for Psionic Code (`@opentui/core@0.9.18`).
 *
 * Uses `@opentui/core@0.9.18` official `createMarkdownCodeBlockRenderer`, `MarkdownInlineHook`,
 * and `getTreeSitterClient()` async highlighting (with safe plain-text fallback before WASM init)
 * while preserving `stripPromptXmlTags`, narrow vertical table fallback, synchronous headings,
 * and `cwd` `file:line` OSC 8 autolinking across paragraphs, headings, lists, and blockquotes.
 */
import path from "node:path"
import { pathToFileURL } from "node:url"
import {
  BoxRenderable,
  CliRenderEvents,
  CodeRenderable,
  MarkdownRenderable,
  RGBA,
  StyledText,
  TextAttributes,
  TextRenderable,
  addDefaultParsers,
  bg,
  bold,
  createMarkdownCodeBlockRenderer,
  fg,
  getTreeSitterClient,
  link,
  underline,
  type BoxOptions,
  type CliRenderer,
  type CodeOptions,
  type FiletypeParserOptions,
  type MarkdownBlock,
  type MarkdownCodeBlock,
  type MarkdownCodeBlockRenderer,
  type MarkdownCodeBlockRendererMap,
  type MarkdownInlineContext,
  type MarkdownInlineHook,
  type MarkdownInlineSpan,
  type MarkdownOptions,
  type MarkdownTableOptions,
  type RenderNodeContext,
  type Renderable,
  type SyntaxStyle,
  type TextChunk,
  type TreeSitterClient
} from "@opentui/core"
import * as Match from "effect/Match"
import { inlineLatexText, renderInlineLatex } from "./renderers/latex/inline.ts"
import { createLatexCodeBlockRenderer, type LatexOptions } from "./renderers/latex/markdown.ts"
import { renderLatex } from "./renderers/latex/render.ts"
import {
  createMermaidCodeBlockRenderer,
  createMermaidMarkdownRenderer,
  type MermaidMarkdownRendererOptions
} from "./renderers/merman/markdown.ts"
import {
  createDiagramPalette,
  resolvePsionicDiagramPalette,
  type DiagramPalette
} from "./renderers/merman/palette.ts"
import {
  copyToClipboardUnified,
  isOsc8Enabled,
  sanitizeOsc8Url,
  type UnifiedClipboardResult
} from "./terminalProtocol.ts"
import type { PsionicThemeTokens } from "./theme.ts"

export {
  createDiagramPalette,
  createLatexCodeBlockRenderer,
  createMermaidCodeBlockRenderer,
  createMermaidMarkdownRenderer,
  inlineLatexText,
  renderInlineLatex,
  renderLatex,
  resolvePsionicDiagramPalette,
  type DiagramPalette,
  type LatexOptions,
  type MermaidMarkdownRendererOptions
}

const LANGUAGE_ALIASES: Readonly<Record<string, string>> = {
  ts: "typescript", mts: "typescript", cts: "typescript", typescript: "typescript", tsx: "tsx",
  js: "javascript", mjs: "javascript", cjs: "javascript", javascript: "javascript", jsx: "jsx",
  sh: "bash", zsh: "bash", shell: "bash", bash: "bash",
  py: "python", python: "python", rs: "rust", rust: "rust", rb: "ruby",
  yml: "yaml", yaml: "yaml", json: "json", jsonc: "json",
  md: "markdown", markdown: "markdown", go: "go",
  c: "c", cpp: "cpp", cxx: "cpp", h: "c", hpp: "cpp",
  swift: "swift", sql: "sql", html: "html", css: "css", toml: "toml",
  diff: "diff", udiff: "diff", patch: "diff", zig: "zig"
}

export function normalizeCodeLanguage(lang?: string): string | undefined {
  if (!lang) return undefined
  const token = lang.trim().split(/\s+/)[0]?.toLowerCase() ?? ""
  return token.length === 0 ? undefined : (LANGUAGE_ALIASES[token] ?? token)
}

const NVIM_Q = "https://raw.githubusercontent.com/nvim-treesitter/nvim-treesitter/refs/heads/master/queries"
const ghParser = (filetype: string, wasm: string, hl: string, aliases?: string[]): FiletypeParserOptions => ({
  filetype,
  ...(aliases ? { aliases } : {}),
  wasm,
  queries: { highlights: [hl] }
})

export const PSIONIC_TREE_SITTER_PARSERS: ReadonlyArray<FiletypeParserOptions> = [
  ghParser("python", "https://github.com/tree-sitter/tree-sitter-python/releases/download/v0.23.6/tree-sitter-python.wasm", "https://github.com/tree-sitter/tree-sitter-python/raw/refs/heads/master/queries/highlights.scm"),
  ghParser("rust", "https://github.com/tree-sitter/tree-sitter-rust/releases/download/v0.24.0/tree-sitter-rust.wasm", `${NVIM_Q}/rust/highlights.scm`),
  ghParser("go", "https://github.com/tree-sitter/tree-sitter-go/releases/download/v0.25.0/tree-sitter-go.wasm", `${NVIM_Q}/go/highlights.scm`),
  ghParser("bash", "https://github.com/tree-sitter/tree-sitter-bash/releases/download/v0.25.0/tree-sitter-bash.wasm", `${NVIM_Q}/bash/highlights.scm`),
  ghParser("c", "https://github.com/tree-sitter/tree-sitter-c/releases/download/v0.24.1/tree-sitter-c.wasm", `${NVIM_Q}/c/highlights.scm`),
  ghParser("cpp", "https://github.com/tree-sitter/tree-sitter-cpp/releases/download/v0.23.4/tree-sitter-cpp.wasm", `${NVIM_Q}/cpp/highlights.scm`),
  ghParser("json", "https://github.com/tree-sitter/tree-sitter-json/releases/download/v0.24.8/tree-sitter-json.wasm", `${NVIM_Q}/json/highlights.scm`),
  ghParser("yaml", "https://github.com/tree-sitter-grammars/tree-sitter-yaml/releases/download/v0.7.2/tree-sitter-yaml.wasm", `${NVIM_Q}/yaml/highlights.scm`),
  ghParser("toml", "https://github.com/tree-sitter-grammars/tree-sitter-toml/releases/download/v0.7.0/tree-sitter-toml.wasm", "https://raw.githubusercontent.com/nvim-treesitter/nvim-treesitter/master/queries/toml/highlights.scm"),
  ghParser("css", "https://github.com/tree-sitter/tree-sitter-css/releases/download/v0.25.0/tree-sitter-css.wasm", `${NVIM_Q}/css/highlights.scm`),
  ghParser("html", "https://github.com/tree-sitter/tree-sitter-html/releases/download/v0.23.2/tree-sitter-html.wasm", "https://github.com/tree-sitter/tree-sitter-html/raw/refs/heads/master/queries/highlights.scm"),
  ghParser("swift", "https://github.com/alex-pinkus/tree-sitter-swift/releases/download/0.7.1/tree-sitter-swift.wasm", "https://raw.githubusercontent.com/alex-pinkus/tree-sitter-swift/main/queries/highlights.scm"),
  ghParser("diff", "https://github.com/tree-sitter-grammars/tree-sitter-diff/releases/download/v0.1.0/tree-sitter-diff.wasm", "https://raw.githubusercontent.com/tree-sitter-grammars/tree-sitter-diff/2520c3f934b3179bb540d23e0ef45f75304b5fed/queries/highlights.scm", ["udiff", "patch"])
]

let extraParsersRegistered = false

export function registerPsionicTreeSitterParsers(): void {
  if (extraParsersRegistered) return
  extraParsersRegistered = true
  addDefaultParsers([...PSIONIC_TREE_SITTER_PARSERS])
}

const wrappedSafeClients = new WeakSet<TreeSitterClient>()

function wrapSafeTreeSitterClient(raw: TreeSitterClient): TreeSitterClient {
  if (wrappedSafeClients.has(raw)) return raw
  wrappedSafeClients.add(raw)
  if (raw.listenerCount("error") === 0) raw.on("error", () => {})
  ;(raw as unknown as { readonly worker?: { readonly unref?: () => void } }).worker?.unref?.()

  const origOnce = raw.highlightOnce.bind(raw)
  const origAppend = raw.highlightAppend.bind(raw)
  raw.highlightOnce = (content: string, filetype: string) =>
    origOnce(content, filetype)
      .then((ans) => (ans.error ? { highlights: [] } : ans))
      .catch(() => ({ highlights: [] }))
  raw.highlightAppend = (copyId: number, offset: number, text: string, filetype: string) =>
    origAppend(copyId, offset, text, filetype)
      .then((ans) => (ans.error ? { highlights: [] } : ans))
      .catch(() => ({ highlights: [] }))
  return raw
}

export function resolvePsionicTreeSitterClient(
  renderer?: CliRenderer,
  explicit?: TreeSitterClient
): TreeSitterClient | undefined {
  if (explicit) return wrapSafeTreeSitterClient(explicit)
  if (!renderer || typeof renderer !== "object" || !("nativeScene" in renderer) || !renderer.nativeScene) {
    return undefined
  }
  try {
    return wrapSafeTreeSitterClient(getTreeSitterClient())
  } catch {
    return undefined
  }
}

export function scheduleTreeSitterInit(
  renderer: CliRenderer,
  options: { readonly delayMs?: number | undefined; readonly registerExtraParsers?: boolean | undefined } = {}
): () => void {
  if (options.registerExtraParsers !== false) registerPsionicTreeSitterParsers()
  let timer: ReturnType<typeof setTimeout> | undefined
  let settled = false
  const onFirstFrame = (): void => {
    renderer.off(CliRenderEvents.FRAME, onFirstFrame)
    if (settled || renderer.isDestroyed) return
    timer = setTimeout(() => {
      timer = undefined
      if (settled || renderer.isDestroyed) return
      void resolvePsionicTreeSitterClient(renderer)?.initialize().catch(() => {})
    }, Math.max(0, Math.floor(options.delayMs ?? 50)))
    timer.unref?.()
  }
  renderer.on(CliRenderEvents.FRAME, onFirstFrame)
  return () => {
    settled = true
    if (timer !== undefined) clearTimeout(timer)
    renderer.off(CliRenderEvents.FRAME, onFirstFrame)
  }
}

export function createPsionicCodeBlockRenderer(
  sources: ReadonlyArray<MarkdownCodeBlockRendererMap>
): MarkdownOptions["renderBlock"] | undefined {
  const merged = new Map<string, MarkdownCodeBlockRenderer>()
  for (const source of sources) {
    if (source instanceof Map || typeof (source as ReadonlyMap<string, MarkdownCodeBlockRenderer>).forEach === "function") {
      ;(source as ReadonlyMap<string, MarkdownCodeBlockRenderer>).forEach((fn, lang) => merged.set(lang, fn))
    } else {
      for (const [lang, fn] of Object.entries(source as Readonly<Record<string, MarkdownCodeBlockRenderer>>)) {
        merged.set(lang, fn)
      }
    }
  }
  return merged.size === 0 ? undefined : createMarkdownCodeBlockRenderer(merged)
}

export function isClosedCodeFence(raw: string): boolean {
  const trimmed = raw.trimEnd()
  const openMatch = /^ {0,3}(`{3,}|~{3,})/.exec(trimmed)
  if (!openMatch?.[1]) return true
  const fenceChar = openMatch[1][0]!
  const fenceLen = openMatch[1].length
  if (trimmed.indexOf("\n") === -1) return false
  const lastLine = trimmed.slice(trimmed.lastIndexOf("\n") + 1).trim()
  if (lastLine.length < fenceLen) return false
  for (let i = 0; i < lastLine.length; i += 1) {
    if (lastLine[i] !== fenceChar) return false
  }
  return true
}

export function stripTrailingPartialCodeFence(codeText: string, raw?: string): string {
  if (!raw || isClosedCodeFence(raw)) return codeText
  const fence = /^ {0,3}(`{3,}|~{3,})/.exec(raw)?.[1]
  const fenceChar = fence?.[0]
  if (!fence || !fenceChar) return codeText
  const lastNewline = codeText.lastIndexOf("\n")
  const trimmedLeading = (lastNewline === -1 ? codeText : codeText.slice(lastNewline + 1)).replace(/^ {0,3}/, "")
  if (trimmedLeading.length === 0 || trimmedLeading.length >= fence.length) return codeText
  for (let i = 0; i < trimmedLeading.length; i += 1) {
    if (trimmedLeading[i] !== fenceChar) return codeText
  }
  return lastNewline === -1 ? "" : codeText.slice(0, lastNewline)
}

export const DEFAULT_TABLE_MAX_ROW_LINES = 4
export const DEFAULT_TABLE_MIN_COLUMN_WIDTH = 10

const INTERNAL_XML_TAG_GROUP = [
  "system-reminder", "local-command-caveat", "command-name", "command-message", "command-args",
  "local-command-stdout", "invoked_skills", "ide_opened_file", "ide_selection", "ide_diagnostics",
  "task-notification", "task_notifications", "antml:thinking",
  "think", "thinking", "thought",
  "conversation-checkpoint", "compacted_context", "post_compaction_restoration",
  "mid_turn_compacted_ledger", "restored_files", "restored_file", "restored_todos",
  "restored_plan", "restored_subagents", "restored_tasks", "restored_mcp_instructions",
  "thinking_cap_carry_forward", "hook_context", "session_start_hook_context",
  "verified-user-turns", "untrusted-non-user-turns", "active-user-goal", "verbatim-user-constraints"
].map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")

const INTERNAL_XML_BLOCK_RE = new RegExp(`<{1,2}(${INTERNAL_XML_TAG_GROUP})(?:\\s[^>]*)?>[\\s\\S]*?<\\/\\1>`, "gi")
const INTERNAL_XML_ORPHAN_RE = new RegExp(`<{1,2}\\/?(?:${INTERNAL_XML_TAG_GROUP})(?:\\s[^>]*)?>`, "gi")
const WRAPPER_XML_UNWRAP_RE = /<\/?(?:summary|response|final_answer|answer)(?:\s[^>]*)?>/gi
const TOOL_XML_ORPHAN_RE = /<\/?(?:tool_call|function|parameter)\b[^>]*>|<function=[^\s>]+>/gi

export function stripPromptXmlTags(markdown: string): string {
  if (markdown.length === 0 || !markdown.includes("<")) return markdown
  const segments: Array<{ readonly code: boolean; readonly text: string }> = []
  let inFence = false, fenceChar = "", fenceLen = 0
  let current: Array<string> = []
  const flush = (isCode: boolean): void => {
    if (current.length > 0) {
      segments.push({ code: isCode, text: current.join("\n") })
      current = []
    }
  }
  for (const line of markdown.split("\n")) {
    const trimmed = line.trimStart()
    if (!inFence) {
      const open = /^(`{3,}|~{3,})/.exec(trimmed)
      if (open?.[1]) {
        flush(false)
        inFence = true
        fenceChar = open[1][0]!
        fenceLen = open[1].length
      }
      current.push(line)
    } else {
      current.push(line)
      if (new RegExp(`^${fenceChar}{${fenceLen},}\\s*$`).test(trimmed)) {
        flush(true)
        inFence = false
      }
    }
  }
  flush(inFence)
  return segments
    .map((seg) =>
      seg.code
        ? seg.text
        : seg.text
            .split(/(`[^`\n]+`)/g)
            .map((part, idx) =>
              idx % 2 === 1
                ? part
                : part
                    .replace(INTERNAL_XML_BLOCK_RE, "")
                    .replace(INTERNAL_XML_ORPHAN_RE, "")
                    .replace(WRAPPER_XML_UNWRAP_RE, "")
                    .replace(TOOL_XML_ORPHAN_RE, "")
            )
            .join("")
    )
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

export function prepareMarkdownForDisplay(
  raw: string,
  options: { readonly stripXmlTags?: boolean | undefined } = {}
): string {
  return options.stripXmlTags === false ? raw : stripPromptXmlTags(raw)
}

// --- Native OpenTUI `MarkdownInlineHook` & `TextChunk.link` OSC 8 Builder ---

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
  if (!isRootFileLineRef && /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return sanitizeOsc8Url(trimmed)
  if (!cwd) return undefined
  const fileOnly = trimmed.replace(/:(\d+)(?::(\d+))?$/, "")
  if (fileOnly.length === 0 || fileOnly.startsWith("#")) return undefined
  try {
    return sanitizeOsc8Url(pathToFileURL(path.resolve(cwd, fileOnly)).href)
  } catch {
    return undefined
  }
}

function trimUrlTrailingPunctuation(raw: string): readonly [string, string] {
  let url = raw, trailing = ""
  while (url.length > 0) {
    const last = url[url.length - 1]!
    if (last === "." || last === "," || last === ";" || last === ":" || last === "!" || last === "?") {
      trailing = last + trailing; url = url.slice(0, -1); continue
    }
    if (last === ")" && (url.match(/\)/g) ?? []).length > (url.match(/\(/g) ?? []).length) {
      trailing = last + trailing; url = url.slice(0, -1); continue
    }
    break
  }
  return [url, trailing]
}

const WORKSPACE_FILE_PATH_SOURCE =
  "(?<![A-Za-z0-9_.-:@/])(?:(?:\\/|\\.\\.?\\/)?(?:@?[A-Za-z0-9_.-]+\\/)+[A-Za-z0-9_.-]+\\.[A-Za-z0-9]{1,10}(?::\\d+(?::\\d+)?)?|[A-Za-z_][A-Za-z0-9_.-]*\\.[A-Za-z]{1,10}:\\d+(?::\\d+)?)"
const WORKSPACE_FILE_PATH_TEST_RE = new RegExp(WORKSPACE_FILE_PATH_SOURCE)
const BARE_URL_SOURCE = "(\\b(?:https?|file):\\/\\/[^\\s<>()]+(?:\\([^\\s<>()]*\\)[^\\s<>()]*)*)"
const GH_REF_SOURCE = "(\\b[A-Za-z0-9_.-]+\\/[A-Za-z0-9_.-]+#\\d+\\b)"
const INLINE_TOKEN_RE = new RegExp(
  `(\`[^\`\\n]+\`)|(\\*\\*[^*\\n]+\\*\\*)|(\\[([^\\]]+)\\]\\(([^)\\n]+)\\))|${BARE_URL_SOURCE}|${GH_REF_SOURCE}|(${WORKSPACE_FILE_PATH_SOURCE})`,
  "g"
)
const SPAN_AUTOLINK_RE = new RegExp(`${BARE_URL_SOURCE}|${GH_REF_SOURCE}|(${WORKSPACE_FILE_PATH_SOURCE})`, "g")

export function containsLinkableTarget(text: string, cwd?: string): boolean {
  if (text.length === 0) return false
  return (
    /\[[^\]]+\]\([^)\n]+\)/.test(text) ||
    /\b(?:https?|file):\/\//.test(text) ||
    /\b[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+#\d+\b/.test(text) ||
    Boolean(cwd && WORKSPACE_FILE_PATH_TEST_RE.test(text))
  )
}

export function buildLinkedStyledChunks(
  text: string,
  theme: PsionicThemeTokens,
  options: MarkdownLinkOptions = {}
): Array<TextChunk> {
  const baseFg = options.baseFg ?? theme.text.primary
  const linksEnabled = options.enabled ?? isOsc8Enabled(options.env)
  const makePlain = (v: string): TextChunk => (options.baseBold ? bold(fg(baseFg)(v)) : fg(baseFg)(v))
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
    if (match.index > lastIndex) chunks.push(makePlain(text.slice(lastIndex, match.index)))
    const [, codeSpan, boldSpan, mdLinkFull, mdLabel, mdTarget, bareUrl, ghRef, fileRef] = match

    if (codeSpan) {
      const styledCode = bg(theme.surface.inlineCode)(fg(theme.syntax.code)(codeSpan.slice(1, -1)))
      chunks.push(options.baseBold ? bold(styledCode) : styledCode)
    } else if (boldSpan) {
      chunks.push(bold(fg(theme.syntax.heading)(boldSpan.slice(2, -2))))
    } else if (mdLinkFull && mdLabel !== undefined && mdTarget !== undefined) {
      const url = resolveLinkTargetUrl(mdTarget, options.cwd)
      chunks.push(url ? makeLinkChunk(mdLabel, url) : makePlain(mdLabel))
    } else if (bareUrl) {
      const [url, trailing] = trimUrlTrailingPunctuation(bareUrl)
      const safeUrl = sanitizeOsc8Url(url)
      if (safeUrl) {
        chunks.push(makeLinkChunk(url, safeUrl))
        if (trailing) chunks.push(makePlain(trailing))
      } else chunks.push(makePlain(bareUrl))
    } else if (ghRef) {
      const [repoPart, numPart] = ghRef.split("#")
      const safeUrl = repoPart && numPart ? sanitizeOsc8Url(`https://github.com/${repoPart}/issues/${numPart}`) : undefined
      chunks.push(safeUrl ? makeLinkChunk(ghRef, safeUrl) : makePlain(ghRef))
    } else if (fileRef && options.cwd) {
      const url = resolveLinkTargetUrl(fileRef, options.cwd)
      chunks.push(url ? makeLinkChunk(fileRef, url) : makePlain(fileRef))
    } else {
      chunks.push(makePlain(full))
    }
    lastIndex = match.index + full.length
  }

  if (lastIndex < text.length) chunks.push(makePlain(text.slice(lastIndex)))
  if (chunks.length === 0) chunks.push(makePlain(""))
  return chunks
}

export function buildLinkedStyledText(
  text: string,
  theme: PsionicThemeTokens,
  options: MarkdownLinkOptions = {}
): StyledText {
  return new StyledText(buildLinkedStyledChunks(text, theme, options))
}

function typedMathDelimiterText(
  source: string,
  tex: string,
  from: number
): { readonly text: string; readonly end: number } | undefined {
  return [`$${tex}$`, `\\(${tex}\\)`]
    .map((text) => ({ text, start: source.indexOf(text, from) }))
    .filter((match) => match.start >= 0)
    .sort((a, b) => a.start - b.start)
    .map((match) => ({ text: match.text, end: match.start + match.text.length }))[0]
}

const INLINE_DOUBLE_DOLLAR_MATH_RE = /(?<!\\)\$\$([^\$\n]+?)(?<!\\)\$\$/g
const INLINE_PAREN_MATH_RE = /\\\(([^\n]+?)\\\)/g
const INLINE_SINGLE_DOLLAR_MATH_RE = /(?<![\\$0-9A-Za-z])\$(?!\s|\$)([^\$\n]+?)(?<![\\$\s])\$(?![0-9A-Za-z$])/g
const CURRENCY_LIKE_PROSE_RE = /^\d[\d,.]*(?:\s+[A-Za-z]{2,}|%)/

function replaceUnparsedInlineMathSegment(segment: string, allowSingleDollar: boolean): string {
  let out = segment
  if (out.includes("$$")) {
    out = out.replace(INLINE_DOUBLE_DOLLAR_MATH_RE, (full, inner: string) => inlineLatexText(inner) ?? full)
  }
  if (out.includes("\\(")) {
    out = out.replace(INLINE_PAREN_MATH_RE, (full, inner: string) => inlineLatexText(inner) ?? full)
  }
  if (allowSingleDollar && out.includes("$")) {
    out = out.replace(INLINE_SINGLE_DOLLAR_MATH_RE, (full, inner: string) => {
      if (CURRENCY_LIKE_PROSE_RE.test(inner)) return full
      return inlineLatexText(inner) ?? full
    })
  }
  return out
}

/**
 * Currency- and code-span-safe inline math formatter for standalone prose strings
 * (headings, vertical narrow-table cells, and direct inline-hook unit inputs).
 * Leaves `$10.00`, `$100 and $200`, and `` `$PATH` `` untouched.
 */
export function formatInlineMathProse(text: string): string {
  if (!text.includes("$") && !text.includes("\\(")) return text
  return text
    .split(/(`+[^`\n]*?`+)/g)
    .map((part, idx) => (idx % 2 === 1 ? part : replaceUnparsedInlineMathSegment(part, true)))
    .join("")
}

export function createPsionicMarkdownInlineHook(
  theme: PsionicThemeTokens,
  options: {
    readonly cwd?: string | undefined
    readonly enabled?: boolean | undefined
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly enableMath?: boolean | undefined
    readonly extraHook?: MarkdownInlineHook | undefined
  } = {}
): MarkdownInlineHook {
  const effectiveCwd = options.cwd ?? process.cwd()
  const linksEnabled = options.enabled ?? isOsc8Enabled(options.env)
  const mathEnabled = options.enableMath !== false
  const linkColor = RGBA.fromHex(theme.syntax.link)

  return (spans: MarkdownInlineSpan[], context: MarkdownInlineContext): MarkdownInlineSpan[] => {
    const sourceLinks = [...context.source.matchAll(/\[([^\]]+)\]\(([^)\n]+)\)/g)].map((m) => ({
      label: m[1] ?? "", target: m[2] ?? "", used: false
    }))
    const hasNativeMathSpans = spans.some((s) => s.math !== undefined)
    let mathSearchFrom = 0
    const rewritten: Array<MarkdownInlineSpan> = []

    for (const span of spans) {
      if (span.code) {
        rewritten.push(span)
        continue
      }
      if (span.math !== undefined) {
        if (!mathEnabled || !context.conceal) {
          rewritten.push(span)
          continue
        }
        const typed = typedMathDelimiterText(context.source, span.math, mathSearchFrom)
        mathSearchFrom = typed?.end ?? mathSearchFrom
        const renderedMath = inlineLatexText(span.math)
        rewritten.push({
          ...span,
          text: renderedMath ?? typed?.text ?? span.text
        })
        continue
      }
      const workingSpan =
        mathEnabled && context.conceal && !span.link?.url && (span.text.includes("$") || span.text.includes("\\("))
          ? {
              ...span,
              text: replaceUnparsedInlineMathSegment(span.text, !hasNativeMathSpans)
            }
          : span

      if (workingSpan.link?.url) {
        const safeUrl = linksEnabled ? resolveLinkTargetUrl(workingSpan.link.url, effectiveCwd) : undefined
        if (safeUrl) rewritten.push({ ...workingSpan, link: { url: safeUrl } })
        else { const { link: _drop, ...rest } = workingSpan; rewritten.push(rest) }
        continue
      }
      const matchedMd = sourceLinks.find((e) => !e.used && e.label === workingSpan.text)
      if (matchedMd) {
        matchedMd.used = true
        const safeUrl = linksEnabled ? resolveLinkTargetUrl(matchedMd.target, effectiveCwd) : undefined
        rewritten.push(
          safeUrl
            ? { ...workingSpan, fg: linkColor, attributes: (workingSpan.attributes ?? 0) | TextAttributes.UNDERLINE, link: { url: safeUrl } }
            : workingSpan
        )
        continue
      }
      if (!linksEnabled || workingSpan.text.length === 0) {
        rewritten.push(workingSpan)
        continue
      }

      let lastIdx = 0, anyMatch = false
      SPAN_AUTOLINK_RE.lastIndex = 0
      let m: RegExpExecArray | null
      while ((m = SPAN_AUTOLINK_RE.exec(workingSpan.text)) !== null) {
        const [full, bareUrl, ghRef, fileRef] = m
        let label = full, trailing = ""
        let resolvedUrl: string | undefined
        if (bareUrl) {
          ;[label, trailing] = trimUrlTrailingPunctuation(bareUrl)
          resolvedUrl = sanitizeOsc8Url(label)
        } else if (ghRef) {
          const [repoPart, numPart] = ghRef.split("#")
          resolvedUrl = repoPart && numPart ? sanitizeOsc8Url(`https://github.com/${repoPart}/issues/${numPart}`) : undefined
        } else if (fileRef) {
          resolvedUrl = resolveLinkTargetUrl(fileRef, effectiveCwd)
        }
        if (!resolvedUrl) continue
        anyMatch = true
        if (m.index > lastIdx) rewritten.push({ ...workingSpan, text: workingSpan.text.slice(lastIdx, m.index) })
        rewritten.push({
          ...workingSpan,
          text: label,
          fg: linkColor,
          attributes: (workingSpan.attributes ?? 0) | TextAttributes.UNDERLINE,
          link: { url: resolvedUrl }
        })
        if (trailing) rewritten.push({ ...workingSpan, text: trailing })
        lastIdx = m.index + full.length
      }
      if (!anyMatch) rewritten.push(workingSpan)
      else if (lastIdx < workingSpan.text.length) rewritten.push({ ...workingSpan, text: workingSpan.text.slice(lastIdx) })
    }

    return options.extraHook ? options.extraHook(rewritten, context) : rewritten
  }
}

// --- Narrow Terminal Vertical Key-Value Table Fallback ---

export interface MarkdownTableTokenLike {
  readonly type?: "table" | undefined
  readonly kind?: string | undefined
  readonly header?: ReadonlyArray<string | { readonly text?: string | undefined; readonly raw?: string | undefined }> | undefined
  readonly rows?: ReadonlyArray<ReadonlyArray<string | { readonly text?: string | undefined; readonly raw?: string | undefined }>> | undefined
  readonly children?: ReadonlyArray<MarkdownBlock> | undefined
}

function cellText(cell: string | { readonly text?: string | undefined; readonly raw?: string | undefined } | undefined): string {
  if (cell === undefined) return ""
  if (typeof cell === "string") return cell.trim()
  return typeof cell.raw === "string" && cell.raw.trim().length > 0 ? cell.raw.trim() : (cell.text?.trim() ?? "")
}

export function extractMarkdownTableData(
  token: MarkdownTableTokenLike
): { readonly headers: ReadonlyArray<string>; readonly rows: ReadonlyArray<ReadonlyArray<string>> } | undefined {
  if (Array.isArray(token.header) && token.header.length > 0) {
    return {
      headers: token.header.map(cellText),
      rows: Array.isArray(token.rows) ? token.rows.map((r) => (Array.isArray(r) ? r.map(cellText) : [])) : []
    }
  }
  if (token.children && token.children.length > 0) {
    const rowBlocks = token.children.filter((c) => c.kind === "row")
    if (rowBlocks.length === 0) return undefined
    const readCell = (c: MarkdownBlock): string => (c.raw.trim().length > 0 ? c.raw.trim() : c.text.trim())
    const headers = rowBlocks[0]!.children.filter((c) => c.kind === "cell").map(readCell)
    if (headers.length === 0) return undefined
    return { headers, rows: rowBlocks.slice(1).map((r) => r.children.filter((c) => c.kind === "cell").map(readCell)) }
  }
  return undefined
}

export function shouldUseVerticalTableFallback(options: {
  readonly headers: ReadonlyArray<string>
  readonly rows: ReadonlyArray<ReadonlyArray<string>>
  readonly terminalWidth: number
  readonly maxRowLines?: number | undefined
  readonly minColumnWidth?: number | undefined
}): boolean {
  const cols = options.headers.length
  if (cols < 2 || !Number.isFinite(options.terminalWidth) || options.terminalWidth <= 0) return false
  const width = Math.floor(options.terminalWidth)
  const maxRowLines = Math.max(1, Math.floor(options.maxRowLines ?? DEFAULT_TABLE_MAX_ROW_LINES))
  const minColWidth = Math.max(4, Math.floor(options.minColumnWidth ?? DEFAULT_TABLE_MIN_COLUMN_WIDTH))
  if (width < 60 && cols >= 3) return true
  const available = width - (cols + 1 + cols * 2)
  if (available < cols * minColWidth) return true

  const intrinsic = options.headers.map((h) => Math.max(1, h.length))
  for (const row of options.rows) {
    for (let c = 0; c < cols; c += 1) intrinsic[c] = Math.max(intrinsic[c]!, row[c]?.length ?? 0)
  }
  const totalIntrinsic = intrinsic.reduce((s, n) => s + n, 0)
  if (totalIntrinsic <= available) return false

  const colWidths = intrinsic.map((len) => Math.max(minColWidth, Math.floor((len / totalIntrinsic) * available)))
  for (const row of options.rows) {
    for (let c = 0; c < cols; c += 1) {
      const colW = Math.max(1, colWidths[c]!)
      const wrapped = (row[c] ?? "").split("\n").reduce((acc, line) => acc + Math.max(1, Math.ceil(line.length / colW)), 0)
      if (wrapped > maxRowLines) return true
    }
  }
  return false
}

export function formatVerticalKeyValueTable(
  headers: ReadonlyArray<string>,
  rows: ReadonlyArray<ReadonlyArray<string>>
): string {
  if (headers.length === 0 || rows.length === 0) return ""
  const maxKeyLen = Math.min(24, headers.reduce((m, h) => Math.max(m, h.length), 0))
  return rows
    .map((row) => headers.map((h, c) => `${`${h ?? `Col ${c + 1}`}:`.padEnd(maxKeyLen + 2, " ")}${row[c] ?? ""}`).join("\n"))
    .join("\n───\n")
}

export function buildVerticalKeyValueTableRenderable(
  renderer: CliRenderer,
  theme: PsionicThemeTokens,
  headers: ReadonlyArray<string>,
  rows: ReadonlyArray<ReadonlyArray<string>>,
  options: MarkdownLinkOptions = {}
): BoxRenderable {
  const container = new BoxRenderable(renderer, {
    width: "100%", flexDirection: "column", marginTop: 0,
    border: ["left"], borderStyle: "single", borderColor: theme.border.subtle, paddingLeft: 1
  })
  const maxKeyLen = Math.min(24, headers.reduce((m, h) => Math.max(m, h.length), 0))
  rows.forEach((row, r) => {
    headers.forEach((h, c) => {
      const keyLabel = `${formatInlineMathProse(h ?? `Col ${c + 1}`)}:`.padEnd(maxKeyLen + 2, " ")
      const cellStr = formatInlineMathProse(row[c] ?? "")
      const valueChunks = buildLinkedStyledChunks(cellStr, theme, { ...options, baseFg: theme.text.primary })
      container.add(new TextRenderable(renderer, {
        content: new StyledText([bold(fg(theme.text.muted)(keyLabel)), ...valueChunks]),
        width: "100%", wrapMode: "word"
      }))
    })
    if (r < rows.length - 1) {
      container.add(new TextRenderable(renderer, { content: "───", fg: theme.border.subtle, width: "100%", height: 1 }))
    }
  })
  return container
}

export function createPsionicTableOptions(theme: PsionicThemeTokens): MarkdownTableOptions {
  return {
    style: "grid", borders: true, outerBorder: true, borderStyle: "rounded",
    borderColor: theme.border.subtle, cellPaddingX: 1, cellPaddingY: 0,
    widthMode: "content", columnFitter: "balanced", wrapMode: "word", selectable: true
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
  linkOptions?: MarkdownLinkOptions,
  enableMath = true
): StyledText {
  const baseCleaned = rawText.replace(/^\*\*(.+)\*\*$/, "$1").trim()
  const cleaned = enableMath ? formatInlineMathProse(baseCleaned) : baseCleaned
  if (linkOptions && containsLinkableTarget(cleaned, linkOptions.cwd)) {
    return buildLinkedStyledText(cleaned, theme, { ...linkOptions, baseFg: color, baseBold: true })
  }
  const chunks = cleaned.split(/(`[^`]+`)/g).filter(Boolean).map((part) =>
    part.startsWith("`") && part.endsWith("`") && part.length > 2
      ? bold(bg(theme.surface.inlineCode)(fg(theme.syntax.code)(part.slice(1, -1))))
      : bold(fg(color)(part))
  )
  return new StyledText(chunks)
}

interface MarkdownCodeBlockToken {
  readonly raw?: string | undefined
  readonly text?: string | undefined
  readonly lang?: string | undefined
}

export const PSIONIC_CODE_COPY_LABEL = " Copy "
export const PSIONIC_CODE_COPIED_LABEL = " ✓ Copied "
export const PSIONIC_CODE_COPY_FAILED_LABEL = " ! Failed "
const DEFAULT_CODE_COPY_FEEDBACK_MS = 1_600

export interface PsionicCodeCopyEvent {
  readonly ok: boolean
  readonly code: string
  readonly filetype?: string | undefined
}

export interface CodeCardCopyConfig {
  readonly enabled: boolean
  readonly feedbackDurationMs: number
  readonly copyCodeText?: ((code: string) => boolean | UnifiedClipboardResult) | undefined
  readonly onCodeCopied?: ((event: PsionicCodeCopyEvent) => void) | undefined
}

interface CodeCardInternalState {
  readonly card: BoxRenderable
  readonly codeNode: CodeRenderable
  readonly copyButton?: TextRenderable | undefined
  code: string
  filetype: string | undefined
  theme: PsionicThemeTokens
  hovered: boolean
  feedback: "idle" | "copied" | "failed"
  resetTimer: ReturnType<typeof setTimeout> | undefined
}

const codeCardStates = new WeakMap<BoxRenderable, CodeCardInternalState>()

function resolveCodeCardFiletype(token: MarkdownCodeBlockToken, streaming: boolean): string | undefined {
  if (!token.lang) return undefined
  if (streaming && typeof token.raw === "string" && !token.raw.includes("\n")) return undefined
  return normalizeCodeLanguage(token.lang)
}

function syncCodeCopyButtonVisual(state: CodeCardInternalState): void {
  const btn = state.copyButton
  if (!btn || btn.isDestroyed) return
  btn.bg = state.theme.surface.ground
  if (state.feedback === "copied") {
    btn.content = PSIONIC_CODE_COPIED_LABEL
    btn.fg = state.theme.feedback.success
  } else if (state.feedback === "failed") {
    btn.content = PSIONIC_CODE_COPY_FAILED_LABEL
    btn.fg = state.theme.feedback.error
  } else {
    btn.content = PSIONIC_CODE_COPY_LABEL
    btn.fg = state.hovered ? state.theme.text.primary : state.theme.text.muted
  }
}

function buildCodeCardRenderable(
  renderer: CliRenderer,
  syntaxStyle: SyntaxStyle,
  theme: PsionicThemeTokens,
  token: MarkdownCodeBlockToken,
  id: string,
  streaming: boolean,
  treeSitterClient?: TreeSitterClient,
  copyConfig?: CodeCardCopyConfig
): BoxRenderable {
  const displayCode = streaming ? stripTrailingPartialCodeFence(token.text ?? "", token.raw) : (token.text ?? "")
  const filetype = resolveCodeCardFiletype(token, streaming)
  const showCopyButton = copyConfig?.enabled !== false
  const cardOptions: BoxOptions = {
    id: showCopyButton ? `${id}-card` : id,
    width: "100%", flexDirection: "column", marginTop: 0, marginBottom: 0,
    backgroundColor: theme.surface.ground, border: true, borderStyle: "rounded",
    borderColor: theme.border.subtle, titleColor: theme.text.muted, titleAlignment: "left",
    paddingLeft: 1, paddingRight: 1, ...(filetype ? { title: ` ${filetype} ` } : {})
  }
  const card = new BoxRenderable(renderer, cardOptions)
  const codeOptions: CodeOptions = {
    id: `${id}-code`, content: displayCode, syntaxStyle,
    fg: theme.syntax.code, bg: theme.surface.ground, conceal: false,
    streaming, wrapMode: "word", width: "100%",
    ...(filetype ? { filetype } : {}), ...(treeSitterClient ? { treeSitterClient } : {})
  }
  const codeNode = new CodeRenderable(renderer, codeOptions)
  card.add(codeNode)

  if (!showCopyButton) {
    codeCardStates.set(card, {
      card, codeNode, code: displayCode, filetype, theme,
      hovered: false, feedback: "idle", resetTimer: undefined
    })
    return card
  }

  const wrapper = new BoxRenderable(renderer, {
    id, width: "100%", flexDirection: "column", marginTop: 0, marginBottom: 0, position: "relative"
  })
  wrapper.add(card)

  const copyButton = new TextRenderable(renderer, {
    id: `${id}-copy`,
    content: PSIONIC_CODE_COPY_LABEL,
    fg: theme.text.muted,
    bg: theme.surface.ground,
    position: "absolute",
    top: 0,
    right: 2,
    height: 1,
    zIndex: 2,
    selectable: false
  })

  const state: CodeCardInternalState = {
    card, codeNode, copyButton, code: displayCode, filetype, theme,
    hovered: false, feedback: "idle", resetTimer: undefined
  }
  codeCardStates.set(wrapper, state)

  const clearResetTimer = (): void => {
    if (state.resetTimer !== undefined) {
      clearTimeout(state.resetTimer)
      state.resetTimer = undefined
    }
  }

  const feedbackDurationMs = Math.max(0, copyConfig?.feedbackDurationMs ?? DEFAULT_CODE_COPY_FEEDBACK_MS)

  copyButton.onMouseOver = () => {
    if (copyButton.isDestroyed) return
    state.hovered = true
    if (state.feedback === "idle") {
      syncCodeCopyButtonVisual(state)
      renderer.requestRender()
    }
  }

  copyButton.onMouseOut = () => {
    if (copyButton.isDestroyed) return
    state.hovered = false
    if (state.feedback === "idle") {
      syncCodeCopyButtonVisual(state)
      renderer.requestRender()
    }
  }

  copyButton.onMouseDown = (event) => {
    if (event && typeof event.button === "number" && event.button !== 0) return
    event?.stopPropagation?.()
    if (copyButton.isDestroyed) return
    let ok = false
    try {
      const rawResult = copyConfig?.copyCodeText
        ? copyConfig.copyCodeText(state.code)
        : copyToClipboardUnified(state.code, { renderer })
      ok = typeof rawResult === "boolean" ? rawResult : rawResult.ok
    } catch {
      ok = false
    }
    state.feedback = ok ? "copied" : "failed"
    syncCodeCopyButtonVisual(state)
    renderer.requestRender()
    copyConfig?.onCodeCopied?.({ ok, code: state.code, ...(state.filetype ? { filetype: state.filetype } : {}) })
    clearResetTimer()
    if (feedbackDurationMs > 0) {
      const timer = setTimeout(() => {
        state.resetTimer = undefined
        if (copyButton.isDestroyed || wrapper.isDestroyed) return
        state.feedback = "idle"
        syncCodeCopyButtonVisual(state)
        renderer.requestRender()
      }, feedbackDurationMs)
      timer.unref?.()
      state.resetTimer = timer
    }
  }

  copyButton.onMouseUp = (event) => {
    if (event && typeof event.button === "number" && event.button !== 0) return
    event?.stopPropagation?.()
  }

  const origDestroy = wrapper.destroy.bind(wrapper)
  wrapper.destroy = () => {
    clearResetTimer()
    origDestroy()
  }

  wrapper.add(copyButton)
  return wrapper
}

function updateCodeCardRenderable(
  renderable: Renderable,
  syntaxStyle: SyntaxStyle,
  theme: PsionicThemeTokens,
  token: MarkdownCodeBlockToken,
  streaming: boolean,
  treeSitterClient?: TreeSitterClient
): void {
  if (!(renderable instanceof BoxRenderable)) return
  const displayCode = streaming ? stripTrailingPartialCodeFence(token.text ?? "", token.raw) : (token.text ?? "")
  const filetype = resolveCodeCardFiletype(token, streaming)
  const nextTitle = filetype ? ` ${filetype} ` : undefined
  const state = codeCardStates.get(renderable)
  const card = state?.card ?? renderable
  const child = state?.codeNode ?? card.getChildren()[0]
  if (card.title !== nextTitle) card.title = nextTitle
  card.backgroundColor = theme.surface.ground
  card.borderColor = theme.border.subtle
  card.titleColor = theme.text.muted
  if (state) {
    state.code = displayCode
    state.filetype = filetype
    state.theme = theme
    syncCodeCopyButtonVisual(state)
  }
  if (!(child instanceof CodeRenderable)) return
  child.syntaxStyle = syntaxStyle
  if (child.filetype !== filetype) child.filetype = filetype
  if (treeSitterClient) child.treeSitterClient = treeSitterClient
  child.fg = theme.syntax.code
  child.bg = theme.surface.ground
  child.conceal = false
  child.streaming = streaming
  if (child.content !== displayCode) child.content = displayCode
}

export interface PsionicMarkdownNodeRendererOptions {
  readonly cwd?: string | undefined
  readonly enableLinks?: boolean | undefined
  readonly enableMath?: boolean | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly fg?: string | undefined
  readonly narrowTableMaxRowLines?: number | undefined
  readonly narrowTableMinColumnWidth?: number | undefined
}

export function createPsionicMarkdownNodeRenderer(
  renderer: CliRenderer,
  _syntaxStyle: SyntaxStyle,
  theme: PsionicThemeTokens,
  options: PsionicMarkdownNodeRendererOptions = {}
): (
  token: MarkdownBlock | { readonly type: string; readonly raw?: string | undefined },
  context?: RenderNodeContext
) => Renderable | undefined {
  const linkOptions: MarkdownLinkOptions = {
    cwd: options.cwd ?? process.cwd(),
    enabled: options.enableLinks,
    env: options.env,
    baseFg: options.fg ?? theme.text.primary
  }
  const enableMath = options.enableMath !== false
  return (token) => {
    const rawAny = token as unknown as {
      readonly kind?: string; readonly type?: string; readonly level?: number; readonly depth?: number;
      readonly raw?: string; readonly text?: string
    }
    const kind = rawAny.kind ?? rawAny.type ?? ""
    if (kind === "rule" || kind === "hr") {
      return new BoxRenderable(renderer, {
        width: "100%", height: 1, marginTop: 0, border: ["top"], borderStyle: "single", borderColor: theme.border.subtle
      })
    }
    if (kind === "heading") {
      const depth = rawAny.level ?? rawAny.depth ?? 2
      const fromRaw = typeof rawAny.raw === "string" && rawAny.kind ? rawAny.raw.replace(/^ {0,3}#{1,6}[ \t]+/, "").replace(/[ \t]+#+[ \t]*$/, "").trim() : ""
      const text = fromRaw.length > 0 ? fromRaw : (rawAny.text ?? "")
      return new TextRenderable(renderer, {
        content: buildHeadingStyledText(text, headingColorForDepth(depth, theme), theme, linkOptions, enableMath),
        marginTop: 0, width: "100%", wrapMode: "word"
      })
    }
    if (kind === "table") {
      const tableData = extractMarkdownTableData(token as unknown as MarkdownTableTokenLike)
      const termWidth = typeof renderer.width === "number" ? renderer.width : 0
      if (tableData && termWidth > 0 && shouldUseVerticalTableFallback({
        headers: tableData.headers, rows: tableData.rows, terminalWidth: termWidth,
        maxRowLines: options.narrowTableMaxRowLines, minColumnWidth: options.narrowTableMinColumnWidth
      })) {
        return buildVerticalKeyValueTableRenderable(renderer, theme, tableData.headers, tableData.rows, linkOptions)
      }
    }
    return undefined
  }
}

export interface CreatePsionicMarkdownOptions {
  readonly id?: string | undefined
  readonly content?: string | undefined
  readonly streaming?: boolean | undefined
  readonly fg?: string | undefined
  readonly cwd?: string | undefined
  readonly enableLinks?: boolean | undefined
  readonly enableLatex?: boolean | undefined
  readonly enableMermaid?: boolean | undefined
  readonly mermaidOptions?: MermaidMarkdownRendererOptions | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly stripXmlTags?: boolean | undefined
  readonly narrowTableMaxRowLines?: number | undefined
  readonly narrowTableMinColumnWidth?: number | undefined
  readonly treeSitterClient?: TreeSitterClient | undefined
  readonly codeBlockRenderers?: MarkdownCodeBlockRendererMap | ReadonlyArray<MarkdownCodeBlockRendererMap> | undefined
  readonly inlineHook?: MarkdownInlineHook | undefined
  readonly inlineHookFilter?: readonly string[] | undefined
  readonly extensions?: readonly "math"[] | undefined
  readonly enableCodeCopyButton?: boolean | undefined
  readonly copyCodeText?: ((code: string) => boolean | UnifiedClipboardResult) | undefined
  readonly onCodeCopied?: ((event: PsionicCodeCopyEvent) => void) | undefined
  readonly codeCopyFeedbackDurationMs?: number | undefined
}

export function createPsionicMarkdownRenderable(
  renderer: CliRenderer,
  syntaxStyle: SyntaxStyle,
  theme: PsionicThemeTokens,
  options: CreatePsionicMarkdownOptions = {}
): MarkdownRenderable {
  const effectiveCwd = options.cwd ?? process.cwd()
  const initialContent = prepareMarkdownForDisplay(options.content ?? "", { stripXmlTags: options.stripXmlTags })
  const treeSitterClient = resolvePsionicTreeSitterClient(renderer, options.treeSitterClient)
  const enableLatex = options.enableLatex !== false
  const enableMermaid = options.enableMermaid !== false

  const builtInCodeRenderers: Record<string, MarkdownCodeBlockRenderer> = {}
  if (enableLatex) {
    const latexBlockRenderer = createLatexCodeBlockRenderer(renderer, () => ({
      text: options.fg ?? theme.text.primary,
      subdued: theme.text.muted
    }))
    builtInCodeRenderers["latex"] = latexBlockRenderer
    builtInCodeRenderers["math"] = latexBlockRenderer
    builtInCodeRenderers["tex"] = latexBlockRenderer
  }
  if (enableMermaid) {
    builtInCodeRenderers["mermaid"] = createMermaidCodeBlockRenderer(renderer, () => ({
      compact: true,
      colors: resolvePsionicDiagramPalette(theme),
      ...options.mermaidOptions
    }))
  }

  const callerRendererSources = options.codeBlockRenderers
    ? Array.isArray(options.codeBlockRenderers)
      ? options.codeBlockRenderers
      : [options.codeBlockRenderers]
    : []
  const customCodeRenderer = createPsionicCodeBlockRenderer([builtInCodeRenderers, ...callerRendererSources])
  const effectiveExtensions = options.extensions ?? (enableLatex ? (["math"] as const) : undefined)

  const nodeRenderer = createPsionicMarkdownNodeRenderer(renderer, syntaxStyle, theme, {
    cwd: effectiveCwd, enableLinks: options.enableLinks, enableMath: enableLatex, env: options.env,
    fg: options.fg ?? theme.text.primary,
    narrowTableMaxRowLines: options.narrowTableMaxRowLines,
    narrowTableMinColumnWidth: options.narrowTableMinColumnWidth
  })
  const inlineHook = createPsionicMarkdownInlineHook(theme, {
    cwd: effectiveCwd,
    enabled: options.enableLinks,
    env: options.env,
    enableMath: enableLatex,
    extraHook: options.inlineHook
  })

  let mdRef: MarkdownRenderable | undefined
  let codeCardSeq = 0
  const codeCardsByIndex = new Map<number, BoxRenderable>()
  const codeCopyConfig: CodeCardCopyConfig = {
    enabled: options.enableCodeCopyButton !== false,
    feedbackDurationMs: options.codeCopyFeedbackDurationMs ?? DEFAULT_CODE_COPY_FEEDBACK_MS,
    ...(options.copyCodeText ? { copyCodeText: options.copyCodeText } : {}),
    ...(options.onCodeCopied ? { onCodeCopied: options.onCodeCopied } : {})
  }

  const md = new MarkdownRenderable(renderer, {
    ...(options.id !== undefined ? { id: options.id } : {}),
    content: initialContent,
    syntaxStyle,
    fg: options.fg ?? theme.text.primary,
    conceal: true,
    concealCode: false,
    streaming: options.streaming ?? true,
    tableOptions: createPsionicTableOptions(theme),
    ...(treeSitterClient ? { treeSitterClient } : {}),
    ...(options.inlineHookFilter !== undefined ? { inlineHookFilter: options.inlineHookFilter } : {}),
    ...(effectiveExtensions !== undefined ? { extensions: effectiveExtensions } : {}),
    inlineHook,
    renderBlock: (block, context) => {
      if (block.kind === "code") {
        const custom = customCodeRenderer?.(block as MarkdownCodeBlock, context)
        if (custom) return custom
        const activeStreaming = (mdRef ? mdRef.streaming : (options.streaming ?? true)) && block.closed !== true
        const activeStyle = context.syntaxStyle ?? mdRef?.syntaxStyle ?? syntaxStyle
        const activeTreeSitter = context.treeSitterClient ?? treeSitterClient
        const existing = codeCardsByIndex.get(block.index)
        if (existing && !existing.isDestroyed && existing.parent !== null) {
          updateCodeCardRenderable(existing, activeStyle, theme, block, activeStreaming, activeTreeSitter)
          return existing
        }
        codeCardSeq += 1
        const card = buildCodeCardRenderable(
          renderer, activeStyle, theme, block,
          `psionic-md-code-${block.index}-${codeCardSeq}`, activeStreaming, activeTreeSitter, codeCopyConfig
        )
        codeCardsByIndex.set(block.index, card)
        return card
      }
      return nodeRenderer(block, context)
    },
    width: "100%"
  })
  mdRef = md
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
    readonly cwd?: string | undefined
  } = {}
): MarkdownRenderable {
  return createPsionicMarkdownRenderable(renderer, thinkingSyntaxStyle, theme, {
    ...options,
    fg: theme.text.secondary
  })
}
