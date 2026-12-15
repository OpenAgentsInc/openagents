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

export function createPsionicMarkdownNodeRenderer(
  renderer: CliRenderer,
  syntaxStyle: SyntaxStyle,
  theme: PsionicThemeTokens
): NonNullable<MarkdownOptions["renderNode"]> {
  // Used with `internalBlockMode: "top-level"` so OpenTUI freezes each completed
  // top-level block (zero re-highlight flash on headings/paragraphs while streaming)
  // AND computes exact 1-line `marginTop` / `0` `marginBottom` between every block.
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

    if (token.type !== "code") {
      return undefined
    }

    // While a fenced code block is still streaming (closing fence not yet received),
    // delegate to MarkdownRenderable's native `canUpdateInPlace: true` CodeRenderable so
    // it updates incrementally in-place with zero destroy/remount flicker. Once closed,
    // wrap it once in our rounded Darklit v2 code card on pure `#000000` ground.
    if (typeof token.raw === "string" && !isClosedCodeFence(token.raw)) {
      return undefined
    }

    const rawCode = "text" in token && typeof token.text === "string" ? token.text : ""
    const rawLang = "lang" in token && typeof token.lang === "string" ? token.lang : undefined
    const filetype = normalizeCodeLanguage(rawLang)

    const cardOptions: BoxOptions = {
      width: "100%",
      flexDirection: "column",
      marginTop: 0,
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
      content: rawCode,
      syntaxStyle,
      fg: theme.syntax.code,
      bg: theme.surface.ground,
      conceal: false,
      drawUnstyledText: true,
      wrapMode: "word",
      width: "100%"
    }
    if (filetype) {
      codeOptions.filetype = filetype
    }
    card.add(new CodeRenderable(renderer, codeOptions))
    return card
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
  const mdOptions: MarkdownOptions = {
    content: options.content ?? "",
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
  return new MarkdownRenderable(renderer, mdOptions)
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
