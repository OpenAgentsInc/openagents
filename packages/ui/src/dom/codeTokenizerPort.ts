/**
 * Pluggable syntax-highlighting port for `@openagentsinc/ui` (`CodeBlock`, `DiffView`, `OAComposer`).
 * Provides a zero-dependency synchronous line-window fallback tokenizer by default;
 * hosts may supply a richer Web Worker or language-service adapter.
 */

export type CodeTokenKind =
  | "plain"
  | "keyword"
  | "string"
  | "comment"
  | "number"
  | "type"
  | "punctuation"

export interface CodeToken {
  readonly kind: CodeTokenKind
  readonly text: string
}

export interface CodeTokenizerPort {
  readonly tokenizeLine: (line: string, language?: string) => ReadonlyArray<CodeToken>
}

const KEYWORD_SET = new Set([
  "async",
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "default",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "fn",
  "for",
  "from",
  "function",
  "if",
  "import",
  "in",
  "interface",
  "let",
  "match",
  "new",
  "null",
  "of",
  "pub",
  "readonly",
  "return",
  "struct",
  "switch",
  "throw",
  "true",
  "try",
  "type",
  "typeof",
  "undefined",
  "var",
  "void",
  "while",
  "yield"
])

const TOKEN_RE =
  /(\/\/.*$|#.*$)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|(\b\d+(?:\.\d+)?\b)|(\b[A-Z][A-Za-z0-9_]*\b)|(\b[a-z_][A-Za-z0-9_]*\b)/g

export const syncLineWindowTokenizer: CodeTokenizerPort = {
  tokenizeLine(line: string): ReadonlyArray<CodeToken> {
    if (line.length === 0) return []
    const tokens: Array<CodeToken> = []
    let cursor = 0
    TOKEN_RE.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = TOKEN_RE.exec(line)) !== null) {
      if (match.index > cursor) {
        tokens.push({ kind: "plain", text: line.slice(cursor, match.index) })
      }
      const text = match[0]
      if (match[1]) {
        tokens.push({ kind: "comment", text })
      } else if (match[2]) {
        tokens.push({ kind: "string", text })
      } else if (match[3]) {
        tokens.push({ kind: "number", text })
      } else if (match[4]) {
        tokens.push({ kind: "type", text })
      } else if (match[5]) {
        tokens.push({ kind: KEYWORD_SET.has(match[5]) ? "keyword" : "plain", text })
      }
      cursor = match.index + text.length
    }
    if (cursor < line.length) {
      tokens.push({ kind: "plain", text: line.slice(cursor) })
    }
    return tokens
  }
}

export function tokenizeCodeLines(
  code: string,
  language?: string,
  tokenizer: CodeTokenizerPort = syncLineWindowTokenizer
): ReadonlyArray<ReadonlyArray<CodeToken>> {
  return code.split("\n").map((line) => tokenizer.tokenizeLine(line, language))
}
