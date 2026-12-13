import { Data, Effect } from "effect"

/**
 * Safe AST-interpreted JavaScript Code-Mode Runtime (Effect v4).
 *
 * Replaces `node:vm` in `ProgressiveGateway.execute` with a zero-dependency,
 * sandboxed AST parser + Effect-native evaluator so:
 *  - Host prototypes, `process`, `Function`, `eval`, `globalThis`, `require`,
 *    `Reflect`, `Proxy`, `__proto__`, `constructor`, and `prototype` are never reachable.
 *  - Every AST step is bounded (`maxSteps`), deterministically halting infinite loops.
 *  - `await tools.<ns>.<tool>(args)` executes directly as an Effect, allowing true
 *    Effect fiber suspension (`Deferred.await`) for mid-program approvals & elicitations.
 *  - Parse errors, unsupported syntax, unknown tools, and runtime errors emit structured
 *    diagnostics with exact `{ line, column }` locations and nearest-path suggestions.
 *
 * Diagnostic taxonomy & suggestion semantics adapted from MIT-licensed
 * `UsefulSoftwareCo/executor` (`v2`, commit `39fbe4c1b`).
 */

export type CodeModeDiagnosticKind =
  | "ParseError"
  | "UnsupportedSyntax"
  | "SandboxDenied"
  | "UnknownTool"
  | "InvalidToolInput"
  | "InvalidToolOutput"
  | "ToolCallLimitExceeded"
  | "StepLimitExceeded"
  | "TimeoutExceeded"
  | "ToolFailure"
  | "ExecutionFailure"
  | "Truncated"

export interface SourceLocation {
  readonly line: number
  readonly column: number
}

export interface CodeModeDiagnostic {
  readonly kind: CodeModeDiagnosticKind
  readonly code: string
  readonly message: string
  readonly location?: SourceLocation | undefined
  readonly suggestions?: ReadonlyArray<string> | undefined
}

export class CodeModeError extends Data.TaggedError("CodeModeError")<{
  readonly diagnostic: CodeModeDiagnostic
}> {}

export interface CodeModeToolDispatchOutcome {
  readonly ok: boolean
  readonly value?: unknown
  readonly error?: {
    readonly code: string
    readonly message: string
    readonly kind?: CodeModeDiagnosticKind | undefined
    readonly suggestions?: ReadonlyArray<string> | undefined
  } | undefined
}

export type CodeModeToolDispatcher = (
  path: string,
  input: unknown,
  location: SourceLocation
) => Effect.Effect<CodeModeToolDispatchOutcome, CodeModeError>

export interface CodeModeRunOptions {
  readonly code: string
  readonly dispatchTool: CodeModeToolDispatcher
  readonly maxSteps?: number | undefined
  readonly maxDepth?: number | undefined
  readonly maxLogLines?: number | undefined
  readonly maxLogChars?: number | undefined
  readonly timeoutMs?: number | undefined
}

export interface CodeModeRunSuccess {
  readonly ok: true
  readonly value: unknown
  readonly logs: ReadonlyArray<string>
  readonly steps: number
}

export interface CodeModeRunFailure {
  readonly ok: false
  readonly diagnostic: CodeModeDiagnostic
  readonly logs: ReadonlyArray<string>
  readonly steps: number
}

export type CodeModeRunResult = CodeModeRunSuccess | CodeModeRunFailure

// ---- Security Guards ----

export const FORBIDDEN_IDENTIFIERS = new Set([
  "eval",
  "Function",
  "globalThis",
  "global",
  "window",
  "self",
  "process",
  "require",
  "module",
  "exports",
  "__dirname",
  "__filename",
  "Buffer",
  "Reflect",
  "Proxy",
  "WebAssembly",
  "SharedArrayBuffer",
  "Atomics",
  "FinalizationRegistry",
  "WeakRef",
  "Deno",
  "Bun",
  "fetch",
  "XMLHttpRequest",
  "WebSocket",
  "Worker",
  "importScripts",
  "setTimeout",
  "setInterval",
  "setImmediate",
  "queueMicrotask"
])

export const FORBIDDEN_PROPS = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "__defineGetter__",
  "__defineSetter__",
  "__lookupGetter__",
  "__lookupSetter__",
  "caller",
  "callee",
  "arguments"
])

export const UNSUPPORTED_KEYWORDS = new Set([
  "class",
  "extends",
  "super",
  "import",
  "export",
  "with",
  "debugger",
  "yield",
  "delete",
  "enum",
  "implements",
  "interface",
  "package",
  "private",
  "protected",
  "public",
  "static"
])

export const makeDiagError = (
  kind: CodeModeDiagnosticKind,
  code: string,
  message: string,
  location?: SourceLocation,
  suggestions?: ReadonlyArray<string>
): CodeModeError =>
  new CodeModeError({
    diagnostic: {
      kind,
      code,
      message,
      ...(location ? { location } : {}),
      ...(suggestions && suggestions.length > 0 ? { suggestions } : {})
    }
  })

// ---- Tokenizer ----

type TokenKind =
  | "eof"
  | "ident"
  | "number"
  | "string"
  | "regex"
  | "tpl_nosub"
  | "tpl_head"
  | "tpl_mid"
  | "tpl_tail"
  | "punct"

export interface Token {
  readonly kind: TokenKind
  readonly value: string
  readonly line: number
  readonly column: number
  readonly regexFlags?: string | undefined
}

const MULTI_CHAR_PUNCTS = [
  ">>>=",
  "===",
  "!==",
  ">>>",
  "<<=",
  ">>=",
  "**=",
  "&&=",
  "||=",
  "??=",
  "...",
  "=>",
  "==",
  "!=",
  "<=",
  ">=",
  "&&",
  "||",
  "??",
  "?.",
  "++",
  "--",
  "**",
  "<<",
  ">>",
  "+=",
  "-=",
  "*=",
  "/=",
  "%=",
  "&=",
  "|=",
  "^=",
] as const

const isIdentStart = (ch: string): boolean =>
  (ch >= "a" && ch <= "z") ||
  (ch >= "A" && ch <= "Z") ||
  ch === "_" ||
  ch === "$"

const isIdentPart = (ch: string): boolean =>
  isIdentStart(ch) || (ch >= "0" && ch <= "9")

const isDigit = (ch: string): boolean => ch >= "0" && ch <= "9"

const isHexDigit = (ch: string): boolean =>
  isDigit(ch) || (ch >= "a" && ch <= "f") || (ch >= "A" && ch <= "F")

const REGEX_PREV_KEYWORDS = new Set([
  "return",
  "throw",
  "case",
  "typeof",
  "void",
  "in",
  "of",
  "await",
  "new",
  "else",
  "do"
])

const REGEX_PREV_PUNCTS = new Set([
  "(",
  "[",
  "{",
  ",",
  ";",
  ":",
  "?",
  "=",
  "+=",
  "-=",
  "*=",
  "/=",
  "%=",
  "&&",
  "||",
  "??",
  "!",
  "~",
  "+",
  "-",
  "*",
  "/",
  "%",
  "==",
  "!=",
  "===",
  "!==",
  "<",
  "<=",
  ">",
  ">=",
  "=>",
  "&",
  "|",
  "^",
  "<<",
  ">>",
  ">>>"
])

const canPrecedeRegex = (prev: Token | undefined): boolean => {
  if (!prev) return true
  if (prev.kind === "punct") return REGEX_PREV_PUNCTS.has(prev.value)
  if (prev.kind === "ident") return REGEX_PREV_KEYWORDS.has(prev.value)
  if (prev.kind === "tpl_head" || prev.kind === "tpl_mid") return true
  return false
}

const decodeEscape = (
  src: string,
  pos: number,
  loc: SourceLocation
): { readonly char: string; readonly nextPos: number } => {
  if (pos >= src.length) {
    throw makeDiagError("ParseError", "parse_error", "Unterminated escape sequence", loc)
  }
  const ch = src[pos]!
  switch (ch) {
    case "n":
      return { char: "\n", nextPos: pos + 1 }
    case "r":
      return { char: "\r", nextPos: pos + 1 }
    case "t":
      return { char: "\t", nextPos: pos + 1 }
    case "b":
      return { char: "\b", nextPos: pos + 1 }
    case "f":
      return { char: "\f", nextPos: pos + 1 }
    case "v":
      return { char: "\v", nextPos: pos + 1 }
    case "0":
      return { char: "\0", nextPos: pos + 1 }
    case "\\":
      return { char: "\\", nextPos: pos + 1 }
    case "'":
      return { char: "'", nextPos: pos + 1 }
    case '"':
      return { char: '"', nextPos: pos + 1 }
    case "`":
      return { char: "`", nextPos: pos + 1 }
    case "$":
      return { char: "$", nextPos: pos + 1 }
    case "x": {
      const hex = src.slice(pos + 1, pos + 3)
      if (hex.length !== 2 || ![...hex].every(isHexDigit)) {
        throw makeDiagError("ParseError", "parse_error", "Invalid hex escape sequence", loc)
      }
      return { char: String.fromCharCode(Number.parseInt(hex, 16)), nextPos: pos + 3 }
    }
    case "u": {
      if (src[pos + 1] === "{") {
        const end = src.indexOf("}", pos + 2)
        if (end === -1) {
          throw makeDiagError("ParseError", "parse_error", "Unterminated unicode escape", loc)
        }
        const hex = src.slice(pos + 2, end)
        const cp = Number.parseInt(hex, 16)
        if (!hex || ![...hex].every(isHexDigit) || cp > 0x10ffff) {
          throw makeDiagError("ParseError", "parse_error", "Invalid unicode code point", loc)
        }
        return { char: String.fromCodePoint(cp), nextPos: end + 1 }
      }
      const hex = src.slice(pos + 1, pos + 5)
      if (hex.length !== 4 || ![...hex].every(isHexDigit)) {
        throw makeDiagError("ParseError", "parse_error", "Invalid unicode escape sequence", loc)
      }
      return { char: String.fromCharCode(Number.parseInt(hex, 16)), nextPos: pos + 5 }
    }
    default:
      return { char: ch, nextPos: pos + 1 }
  }
}

export const tokenize = (src: string): ReadonlyArray<Token> => {
  const tokens: Array<Token> = []
  let i = 0
  let line = 1
  let column = 1
  const braceStack: Array<"block" | "template"> = []

  const advance = (n = 1) => {
    for (let k = 0; k < n; k++) {
      if (src[i] === "\n") {
        line += 1
        column = 1
      } else {
        column += 1
      }
      i += 1
    }
  }

  const readTemplateChunk = (isHead: boolean, startLine: number, startCol: number) => {
    let out = ""
    while (i < src.length) {
      const ch = src[i]!
      if (ch === "`") {
        advance(1)
        tokens.push({
          kind: isHead ? "tpl_nosub" : "tpl_tail",
          value: out,
          line: startLine,
          column: startCol
        })
        return
      }
      if (ch === "$" && src[i + 1] === "{") {
        advance(2)
        tokens.push({
          kind: isHead ? "tpl_head" : "tpl_mid",
          value: out,
          line: startLine,
          column: startCol
        })
        braceStack.push("template")
        return
      }
      if (ch === "\\") {
        const escLoc = { line, column }
        advance(1)
        if (src[i] === "\n") {
          advance(1)
          continue
        }
        const decoded = decodeEscape(src, i, escLoc)
        out += decoded.char
        const consumed = decoded.nextPos - i
        advance(consumed)
        continue
      }
      out += ch
      advance(1)
    }
    throw makeDiagError("ParseError", "parse_error", "Unterminated template literal", {
      line: startLine,
      column: startCol
    })
  }

  while (i < src.length) {
    const ch = src[i]!
    // Whitespace
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n" || ch === "\f" || ch === "\v") {
      advance(1)
      continue
    }
    // Line comments
    if (ch === "/" && src[i + 1] === "/") {
      advance(2)
      while (i < src.length && src[i] !== "\n") advance(1)
      continue
    }
    // Block comments
    if (ch === "/" && src[i + 1] === "*") {
      const startLine = line
      const startCol = column
      advance(2)
      let closed = false
      while (i < src.length) {
        if (src[i] === "*" && src[i + 1] === "/") {
          advance(2)
          closed = true
          break
        }
        advance(1)
      }
      if (!closed) {
        throw makeDiagError("ParseError", "parse_error", "Unterminated block comment", {
          line: startLine,
          column: startCol
        })
      }
      continue
    }

    const startLine = line
    const startCol = column

    // Template literal start
    if (ch === "`") {
      advance(1)
      readTemplateChunk(true, startLine, startCol)
      continue
    }

    // Closing brace may resume template literal
    if (ch === "}") {
      const top = braceStack.pop()
      advance(1)
      if (top === "template") {
        readTemplateChunk(false, startLine, startCol)
      } else {
        tokens.push({ kind: "punct", value: "}", line: startLine, column: startCol })
      }
      continue
    }

    if (ch === "{") {
      braceStack.push("block")
      advance(1)
      tokens.push({ kind: "punct", value: "{", line: startLine, column: startCol })
      continue
    }

    // String literals
    if (ch === "'" || ch === '"') {
      const quote = ch
      advance(1)
      let out = ""
      let closed = false
      while (i < src.length) {
        const cur = src[i]!
        if (cur === quote) {
          advance(1)
          closed = true
          break
        }
        if (cur === "\n" || cur === "\r") {
          throw makeDiagError("ParseError", "parse_error", "Unterminated string literal", {
            line: startLine,
            column: startCol
          })
        }
        if (cur === "\\") {
          const escLoc = { line, column }
          advance(1)
          if (src[i] === "\n") {
            advance(1)
            continue
          }
          const decoded = decodeEscape(src, i, escLoc)
          out += decoded.char
          advance(decoded.nextPos - i)
          continue
        }
        out += cur
        advance(1)
      }
      if (!closed) {
        throw makeDiagError("ParseError", "parse_error", "Unterminated string literal", {
          line: startLine,
          column: startCol
        })
      }
      tokens.push({ kind: "string", value: out, line: startLine, column: startCol })
      continue
    }

    // Regex literal
    if (ch === "/" && src[i + 1] !== "/" && src[i + 1] !== "*" && canPrecedeRegex(tokens[tokens.length - 1])) {
      advance(1)
      let pattern = ""
      let inClass = false
      let closed = false
      while (i < src.length) {
        const cur = src[i]!
        if (cur === "\n" || cur === "\r") break
        if (cur === "\\") {
          pattern += cur
          advance(1)
          if (i < src.length) {
            pattern += src[i]!
            advance(1)
          }
          continue
        }
        if (cur === "[") inClass = true
        else if (cur === "]") inClass = false
        else if (cur === "/" && !inClass) {
          advance(1)
          closed = true
          break
        }
        pattern += cur
        advance(1)
      }
      if (!closed) {
        throw makeDiagError("ParseError", "parse_error", "Unterminated regular expression literal", {
          line: startLine,
          column: startCol
        })
      }
      let flags = ""
      while (i < src.length && isIdentStart(src[i]!)) {
        flags += src[i]!
        advance(1)
      }
      tokens.push({ kind: "regex", value: pattern, regexFlags: flags, line: startLine, column: startCol })
      continue
    }

    // Numbers
    if (isDigit(ch) || (ch === "." && i + 1 < src.length && isDigit(src[i + 1]!))) {
      let raw = ""
      if (ch === "0" && (src[i + 1] === "x" || src[i + 1] === "X")) {
        raw += src.slice(i, i + 2)
        advance(2)
        while (i < src.length && (isHexDigit(src[i]!) || src[i] === "_")) {
          if (src[i] !== "_") raw += src[i]!
          advance(1)
        }
      } else {
        while (i < src.length && (isDigit(src[i]!) || src[i] === "_")) {
          if (src[i] !== "_") raw += src[i]!
          advance(1)
        }
        if (src[i] === "." && src[i + 1] !== ".") {
          raw += "."
          advance(1)
          while (i < src.length && (isDigit(src[i]!) || src[i] === "_")) {
            if (src[i] !== "_") raw += src[i]!
            advance(1)
          }
        }
        if (src[i] === "e" || src[i] === "E") {
          raw += src[i]!
          advance(1)
          if (src[i] === "+" || src[i] === "-") {
            raw += src[i]!
            advance(1)
          }
          if (i >= src.length || !isDigit(src[i]!)) {
            throw makeDiagError("ParseError", "parse_error", "Invalid numeric exponent", {
              line: startLine,
              column: startCol
            })
          }
          while (i < src.length && (isDigit(src[i]!) || src[i] === "_")) {
            if (src[i] !== "_") raw += src[i]!
            advance(1)
          }
        }
      }
      tokens.push({ kind: "number", value: raw, line: startLine, column: startCol })
      continue
    }

    // Identifiers / keywords
    if (isIdentStart(ch)) {
      let ident = ""
      while (i < src.length && isIdentPart(src[i]!)) {
        ident += src[i]!
        advance(1)
      }
      tokens.push({ kind: "ident", value: ident, line: startLine, column: startCol })
      continue
    }

    // Multi-char punctuators
    let matchedPunct: string | undefined
    for (const p of MULTI_CHAR_PUNCTS) {
      if (src.startsWith(p, i)) {
        matchedPunct = p
        break
      }
    }
    if (matchedPunct) {
      advance(matchedPunct.length)
      tokens.push({ kind: "punct", value: matchedPunct, line: startLine, column: startCol })
      continue
    }

    // Single-char punctuators
    if ("()[].,;:?+-*/%&|^~!=<>".includes(ch)) {
      advance(1)
      tokens.push({ kind: "punct", value: ch, line: startLine, column: startCol })
      continue
    }

    throw makeDiagError("ParseError", "parse_error", `Unexpected character '${ch}'`, {
      line: startLine,
      column: startCol
    })
  }

  tokens.push({ kind: "eof", value: "", line, column })
  return tokens
}

