/**
 * Layer 7 — First-class streaming Markdown renderer configuration for Psionic Code.
 *
 * Fixes streaming table degradation (`streaming: true` -> `false` on turn finalization),
 * configures rounded Darklit v2 box-drawn tables with balanced word-wrapping columns,
 * renders fenced code blocks inside crisp framed syntax-highlighted cards with language
 * labels, renders headings synchronously with zero leaked `#` markers, and tones down
 * horizontal rules to quiet Darklit v2 hairlines.
 */
import {
  BoxRenderable,
  CodeRenderable,
  MarkdownRenderable,
  StyledText,
  TextRenderable,
  bg,
  bold,
  fg,
  type BoxOptions,
  type CliRenderer,
  type CodeOptions,
  type MarkdownOptions,
  type MarkdownTableOptions,
  type Renderable,
  type SyntaxStyle
} from "@opentui/core"
import * as Match from "effect/Match"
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
  theme: PsionicThemeTokens
): StyledText {
  // Strip outer bold wrappers if a model wrote `## **Heading**` and highlight inline `code`.
  const cleaned = rawText.replace(/^\*\*(.+)\*\*$/, "$1").trim()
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
  readonly type: "code"
  readonly raw?: string | undefined
  readonly text?: string | undefined
  readonly lang?: string | undefined
}

interface MarkdownCodeBlockHooks {
  createCodeRenderable: (
    token: MarkdownCodeBlockToken,
    id: string,
    marginBottom?: number
  ) => Renderable
  applyCodeBlockRenderable: (
    renderable: Renderable,
    token: MarkdownCodeBlockToken,
    marginBottom: number
  ) => void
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

export function createPsionicMarkdownNodeRenderer(
  renderer: CliRenderer,
  _syntaxStyle: SyntaxStyle,
  theme: PsionicThemeTokens
): NonNullable<MarkdownOptions["renderNode"]> {
  // Used with `internalBlockMode: "top-level"` so OpenTUI freezes each completed
  // top-level block (zero re-highlight flash on headings/paragraphs while streaming)
  // AND computes exact 1-line `marginTop` / `0` `marginBottom` between every block.
  // Fenced `code` blocks intentionally return `undefined` here so `MarkdownRenderable`
  // routes them through our `canUpdateInPlace: true` boxed-card hooks installed in
  // `createPsionicMarkdownRenderable` — rendering the rounded card immediately on the
  // opening fence and updating its inner `CodeRenderable` in-place with zero flicker.
  return (token): Renderable | undefined => {
    if (token.type === "hr") {
      return new BoxRenderable(renderer, {
        width: "100%",
        height: 1,
        marginTop: 0,
        border: ["top"],
        borderStyle: "single",
        borderColor: theme.border.subtle
      })
    }

    if (token.type === "heading") {
      const depth = "depth" in token && typeof token.depth === "number" ? token.depth : 2
      const headingText = "text" in token && typeof token.text === "string" ? token.text : ""
      const color = headingColorForDepth(depth, theme)

      return new TextRenderable(renderer, {
        content: buildHeadingStyledText(headingText, color, theme),
        marginTop: 0,
        width: "100%",
        wrapMode: "word"
      })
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
  } = {}
): MarkdownRenderable {
  const initialContent = options.content ?? ""
  const mdOptions: MarkdownOptions = {
    content: "",
    syntaxStyle,
    fg: options.fg ?? theme.text.primary,
    conceal: true,
    concealCode: false,
    streaming: options.streaming ?? true,
    internalBlockMode: "top-level",
    tableOptions: createPsionicTableOptions(theme),
    renderNode: createPsionicMarkdownNodeRenderer(renderer, syntaxStyle, theme),
    width: "100%"
  }
  if (options.id !== undefined) {
    mdOptions.id = options.id
  }
  const md = new MarkdownRenderable(renderer, mdOptions)
  const hooks = md as unknown as MarkdownCodeBlockHooks
  hooks.createCodeRenderable = (token, id, marginBottom = 0) =>
    buildCodeCardRenderable(
      renderer,
      md.syntaxStyle ?? syntaxStyle,
      theme,
      token,
      id,
      marginBottom,
      md.streaming
    )
  hooks.applyCodeBlockRenderable = (renderable, token, marginBottom) =>
    updateCodeCardRenderable(
      renderable,
      md.syntaxStyle ?? syntaxStyle,
      theme,
      token,
      marginBottom,
      md.streaming
    )
  if (initialContent.length > 0) {
    md.content = initialContent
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
