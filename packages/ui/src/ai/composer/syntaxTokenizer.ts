import { tokenizeCodeLine } from "../../DiffView.ts"

/**
 * Lossless monochrome syntax tokenizers for OAComposer:
 * - Code blocks: delegates per-line to OpenAgents' canonical `DiffView.tokenizeCodeLine`
 *   so composer code blocks match DiffView & FileEditor monochrome typography with zero
 *   duplicate lexer logic.
 * - `!` Bash mode: lightweight shell lexer recognizing leading `!`, commands, flags
 *   (`--flag`, `-f`), env vars (`$VAR`, `${VAR}`), pipes/logical ops/redirects,
 *   quoted strings, and `#` comments.
 */

export type ComposerSyntaxKind =
  | "plain"
  | "keyword"
  | "string"
  | "comment"
  | "number"
  | "type"
  | "fn"
  | "property"
  | "variable"
  | "operator"
  | "op"
  | "bash-prefix"
  | "bash-cmd"
  | "bash-flag"
  | "bash-var"
  | "bash-op"

export interface SyntaxRangeToken {
  readonly from: number
  readonly to: number
  readonly kind: ComposerSyntaxKind
}

const BASH_BUILTINS = new Set<string>([
  "cd",
  "echo",
  "export",
  "local",
  "readonly",
  "set",
  "unset",
  "if",
  "then",
  "else",
  "elif",
  "fi",
  "for",
  "in",
  "do",
  "done",
  "while",
  "until",
  "case",
  "esac",
  "function",
  "return",
  "exit",
  "source",
  "exec",
  "eval",
  "true",
  "false"
])

export const BASH_SYNC_CHAR_LIMIT = 2000

export const tokenizeCodeBlock = (
  text: string,
  language?: string | undefined
): ReadonlyArray<SyntaxRangeToken> => {
  if (text.length === 0) return []
  const ranges: Array<SyntaxRangeToken> = []
  let offset = 0
  const lines = text.split("\n")
  for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
    const line = lines[lineIdx]!
    const tokens = tokenizeCodeLine(line, language)
    let cursor = offset
    for (const tok of tokens) {
      const nextCursor = cursor + tok.text.length
      if (tok.kind !== "plain" && tok.text.length > 0) {
        ranges.push({ from: cursor, to: nextCursor, kind: tok.kind })
      }
      cursor = nextCursor
    }
    offset += line.length + 1
  }
  return ranges
}

export const tokenizeBashCommand = (text: string): ReadonlyArray<SyntaxRangeToken> => {
  if (text.length === 0) return []
  const ranges: Array<SyntaxRangeToken> = []
  let i = 0
  const len = text.length
  let expectCommand = false

  while (i < len && (text[i] === " " || text[i] === "\t")) i += 1
  if (i < len && text[i] === "!") {
    ranges.push({ from: i, to: i + 1, kind: "bash-prefix" })
    i += 1
    expectCommand = true
  }

  while (i < len) {
    const ch = text[i]!
    const next = i + 1 < len ? text[i + 1]! : ""

    if (ch === " " || ch === "\t") {
      i += 1
      continue
    }

    if (ch === "\n" || ch === "\r") {
      expectCommand = true
      i += 1
      continue
    }

    // Comments (# preceded by start or whitespace)
    if (ch === "#" && (i === 0 || /[\s;&|]/.test(text[i - 1]!))) {
      let end = i
      while (end < len && text[end] !== "\n") end += 1
      ranges.push({ from: i, to: end, kind: "comment" })
      i = end
      continue
    }

    // Quoted strings
    if (ch === "'" || ch === '"' || ch === "`") {
      const quote = ch
      let j = i + 1
      while (j < len) {
        if (quote !== "'" && text[j] === "\\" && j + 1 < len) {
          j += 2
          continue
        }
        if (text[j] === quote) {
          j += 1
          break
        }
        j += 1
      }
      ranges.push({ from: i, to: j, kind: "string" })
      expectCommand = false
      i = j
      continue
    }

    // Shell operators: &&, ||, ;, |, >>, <<, >, <, 2>&1
    if (
      (ch === "&" && next === "&") ||
      (ch === "|" && next === "|") ||
      (ch === ">" && next === ">") ||
      (ch === "<" && next === "<")
    ) {
      ranges.push({ from: i, to: i + 2, kind: "bash-op" })
      expectCommand = ch === "&" || ch === "|"
      i += 2
      continue
    }
    if (ch === "|" || ch === ";" || ch === ">" || ch === "<" || ch === "&") {
      ranges.push({ from: i, to: i + 1, kind: "bash-op" })
      expectCommand = ch === "|" || ch === ";" || ch === "&"
      i += 1
      continue
    }

    // Environment variables: $VAR, ${VAR}, $(...)
    if (ch === "$") {
      let j = i + 1
      if (j < len && text[j] === "{") {
        j += 1
        while (j < len && text[j] !== "}" && text[j] !== "\n") j += 1
        if (j < len && text[j] === "}") j += 1
      } else {
        while (j < len && /[A-Za-z0-9_?*@#$-]/.test(text[j]!)) j += 1
      }
      if (j > i + 1) {
        ranges.push({ from: i, to: j, kind: "bash-var" })
        expectCommand = false
        i = j
        continue
      }
    }

    // Flags: --flag or -f
    if (ch === "-" && !expectCommand && i + 1 < len && /[A-Za-z0-9-]/.test(next)) {
      let j = i + 1
      while (j < len && /[A-Za-z0-9_.-]/.test(text[j]!)) j += 1
      ranges.push({ from: i, to: j, kind: "bash-flag" })
      i = j
      continue
    }

    // Word / command / env assignment
    let j = i
    while (j < len && !/[\s;|&<>'"`#]/.test(text[j]!)) j += 1
    if (j > i) {
      const word = text.slice(i, j)
      if (expectCommand) {
        const eqIdx = word.indexOf("=")
        if (eqIdx > 0 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(word.slice(0, eqIdx))) {
          ranges.push({ from: i, to: i + eqIdx, kind: "bash-var" })
        } else {
          ranges.push({
            from: i,
            to: j,
            kind: BASH_BUILTINS.has(word) ? "keyword" : "bash-cmd"
          })
          expectCommand = false
        }
      } else if (BASH_BUILTINS.has(word)) {
        ranges.push({ from: i, to: j, kind: "keyword" })
      }
      i = j
    } else {
      i += 1
    }
  }

  return ranges
}

export const syntaxClassForKind = (kind: ComposerSyntaxKind): string => {
  switch (kind) {
    case "keyword":
      return "oa-syn-keyword"
    case "string":
      return "oa-syn-string"
    case "comment":
      return "oa-syn-comment"
    case "number":
      return "oa-syn-number"
    case "type":
      return "oa-syn-type"
    case "fn":
      return "oa-syn-fn"
    case "property":
      return "oa-syn-property"
    case "variable":
      return "oa-syn-variable"
    case "operator":
    case "op":
      return "oa-syn-operator"
    case "bash-prefix":
      return "oa-bash-prefix"
    case "bash-cmd":
      return "oa-bash-cmd"
    case "bash-flag":
      return "oa-bash-flag"
    case "bash-var":
      return "oa-bash-var"
    case "bash-op":
      return "oa-bash-op"
    case "plain":
      return ""
  }
}
