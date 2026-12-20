/**
 * Canonical Darklit syntax highlighter & token CSS shared by `@openagentsinc/ui`
 * (`CodeBlock`, `DiffView`, `FileEditor`, `MarkdownView`, `OAComposer`) and
 * server-rendered public/docs HTML (`PublicPageHtml.ts`).
 *
 * Every color reads strictly from `--oa-syn-*` tokens defined in
 * `docs/design/tokens.limit.css`, `packages/ui/styles/variables-semantic.css`,
 * `packages/ui/src/Theme.ts`, and `packages/shared/src/darklit.ts`.
 *
 * Lossless invariant: concatenating every returned token's `text` ALWAYS
 * reproduces the exact input string.
 */

export type SyntaxTokenKind =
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

export interface SyntaxToken {
  readonly kind: SyntaxTokenKind
  readonly text: string
}

const SYNTAX_KEYWORDS: ReadonlySet<string> = new Set([
  "const",
  "let",
  "var",
  "function",
  "return",
  "if",
  "else",
  "for",
  "while",
  "do",
  "switch",
  "case",
  "break",
  "continue",
  "default",
  "import",
  "export",
  "from",
  "as",
  "type",
  "interface",
  "class",
  "extends",
  "implements",
  "new",
  "this",
  "super",
  "async",
  "await",
  "yield",
  "try",
  "catch",
  "finally",
  "throw",
  "typeof",
  "instanceof",
  "in",
  "of",
  "void",
  "null",
  "undefined",
  "true",
  "false",
  "readonly",
  "private",
  "public",
  "protected",
  "static",
  "enum",
  "namespace",
  "satisfies",
  "declare",
  "abstract",
  "def",
  "elif",
  "lambda",
  "pass",
  "with",
  "raise",
  "None",
  "True",
  "False",
  "and",
  "or",
  "not",
  "fn",
  "pub",
  "mut",
  "struct",
  "impl",
  "trait",
  "match",
  "use",
  "mod",
  "crate",
  "where",
  "loop",
  "move",
  "ref",
  "func",
  "package",
  "defer",
  "chan",
  "select",
  "range",
  "map",
  "go",
  "end",
  "module",
  "require",
  "SELECT",
  "FROM",
  "WHERE",
  "INSERT",
  "UPDATE",
  "DELETE",
  "CREATE",
  "TABLE",
  "JOIN",
  "ON",
  "ORDER",
  "GROUP",
  "BY",
  "LIMIT"
])

const SHELL_BUILTINS: ReadonlySet<string> = new Set([
  "export",
  "cd",
  "echo",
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

const HTTP_METHODS: ReadonlySet<string> = new Set([
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "HEAD",
  "OPTIONS"
])

const SYNTAX_BUILTIN_TYPES: ReadonlySet<string> = new Set([
  "string",
  "number",
  "boolean",
  "unknown",
  "never",
  "any",
  "bigint",
  "symbol",
  "object",
  "Promise",
  "Record",
  "ReadonlyArray",
  "ReadonlySet",
  "ReadonlyMap",
  "Array",
  "Map",
  "Set",
  "Effect",
  "Layer",
  "Schema",
  "Option",
  "Either",
  "Stream",
  "Error",
  "Date",
  "URL",
  "Response",
  "Request",
  "HTMLElement",
  "i8",
  "i16",
  "i32",
  "i64",
  "u8",
  "u16",
  "u32",
  "u64",
  "usize",
  "isize",
  "f32",
  "f64",
  "bool",
  "str",
  "String",
  "Vec",
  "Result",
  "int",
  "float",
  "dict",
  "list",
  "tuple",
  "bytes"
])

interface LanguageMode {
  readonly hash: boolean
  readonly slash: boolean
  readonly dash: boolean
  readonly yamlKey: boolean
  readonly json: boolean
  readonly shell: boolean
  readonly http: boolean
  readonly plainText: boolean
}

const resolveLanguageMode = (languageHint?: string): LanguageMode => {
  const hint = (languageHint ?? "").trim().toLowerCase()
  const ext = hint.includes(".") ? hint.slice(hint.lastIndexOf(".") + 1) : hint
  if (ext === "yaml" || ext === "yml") {
    return { hash: true, slash: false, dash: false, yamlKey: true, json: false, shell: false, http: false, plainText: false }
  }
  if (ext === "sh" || ext === "bash" || ext === "zsh" || ext === "shell") {
    return { hash: true, slash: false, dash: false, yamlKey: false, json: false, shell: true, http: false, plainText: false }
  }
  if (ext === "http") {
    return { hash: false, slash: false, dash: false, yamlKey: false, json: false, shell: false, http: true, plainText: false }
  }
  if (ext === "json" || ext === "jsonc") {
    return { hash: false, slash: true, dash: false, yamlKey: false, json: true, shell: false, http: false, plainText: false }
  }
  if (
    ext === "py" ||
    ext === "python" ||
    ext === "toml" ||
    ext === "rb" ||
    ext === "ruby" ||
    ext === "dockerfile" ||
    ext === "makefile" ||
    ext === "env" ||
    ext === "ini" ||
    ext === "conf"
  ) {
    return { hash: true, slash: false, dash: false, yamlKey: false, json: false, shell: false, http: false, plainText: false }
  }
  if (ext === "sql" || ext === "lua" || ext === "hs") {
    return { hash: false, slash: false, dash: true, yamlKey: false, json: false, shell: false, http: false, plainText: false }
  }
  if (ext === "md" || ext === "mdx" || ext === "markdown" || ext === "txt" || ext === "text") {
    return { hash: false, slash: false, dash: false, yamlKey: false, json: false, shell: false, http: false, plainText: true }
  }
  return { hash: false, slash: true, dash: false, yamlKey: false, json: false, shell: false, http: false, plainText: false }
}

const isIdentStart = (ch: string): boolean => /[A-Za-z_$]/.test(ch)
const isIdentPart = (ch: string): boolean => /[A-Za-z0-9_$]/.test(ch)
const isDigit = (ch: string): boolean => ch >= "0" && ch <= "9"
const isPascalTypeName = (word: string): boolean =>
  word.length >= 2 && word[0]! >= "A" && word[0]! <= "Z" && /[a-z]/.test(word)

const pushToken = (out: Array<SyntaxToken>, kind: SyntaxTokenKind, text: string): void => {
  if (text.length === 0) return
  const prev = out[out.length - 1]
  if (prev && prev.kind === kind) {
    out[out.length - 1] = { kind, text: prev.text + text }
  } else {
    out.push({ kind, text })
  }
}

/** Splits a double-quoted shell string so `$VAR` / `${VAR}` interpolations highlight as variables. */
const pushShellDoubleQuoted = (out: Array<SyntaxToken>, raw: string): void => {
  let cursor = 0
  const re = /\$\{[A-Za-z_][A-Za-z0-9_]*\}|\$[A-Za-z_][A-Za-z0-9_]*/g
  let m: RegExpExecArray | null
  while ((m = re.exec(raw)) !== null) {
    if (m.index > cursor) pushToken(out, "string", raw.slice(cursor, m.index))
    pushToken(out, "variable", m[0])
    cursor = m.index + m[0].length
  }
  if (cursor < raw.length) pushToken(out, "string", raw.slice(cursor))
}

const tokenizeShellLine = (code: string): ReadonlyArray<SyntaxToken> => {
  const out: Array<SyntaxToken> = []
  let i = 0
  const len = code.length
  let expectCommand = true

  while (i < len) {
    const ch = code[i]!
    const next = i + 1 < len ? code[i + 1]! : ""

    if (ch === " " || ch === "\t") {
      pushToken(out, "plain", ch)
      i += 1
      continue
    }

    if (ch === "#" && (i === 0 || /[\s;&|]/.test(code[i - 1]!))) {
      pushToken(out, "comment", code.slice(i))
      break
    }

    // Quoted strings
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch
      let j = i + 1
      while (j < len) {
        if (quote !== "'" && code[j] === "\\" && j + 1 < len) {
          j += 2
          continue
        }
        if (code[j] === quote) {
          j += 1
          break
        }
        j += 1
      }
      const slice = code.slice(i, j)
      if (quote === '"') {
        pushShellDoubleQuoted(out, slice)
      } else {
        pushToken(out, "string", slice)
      }
      expectCommand = false
      i = j
      continue
    }

    // Line continuation backslash
    if (ch === "\\" && i === len - 1) {
      pushToken(out, "operator", ch)
      i += 1
      continue
    }

    // Shell operators
    if (
      (ch === "&" && next === "&") ||
      (ch === "|" && next === "|") ||
      (ch === ">" && next === ">") ||
      (ch === "<" && next === "<")
    ) {
      pushToken(out, "operator", ch + next)
      expectCommand = ch === "&" || ch === "|"
      i += 2
      continue
    }
    if (ch === "|" || ch === ";" || ch === ">" || ch === "<") {
      pushToken(out, "operator", ch)
      expectCommand = ch === "|" || ch === ";"
      i += 1
      continue
    }

    // Variables: $VAR or ${VAR}
    if (ch === "$") {
      let j = i + 1
      if (j < len && code[j] === "{") {
        j += 1
        while (j < len && code[j] !== "}") j += 1
        if (j < len && code[j] === "}") j += 1
      } else {
        while (j < len && /[A-Za-z0-9_?*@#$-]/.test(code[j]!)) j += 1
      }
      if (j > i + 1) {
        pushToken(out, "variable", code.slice(i, j))
        expectCommand = false
        i = j
        continue
      }
    }

    // CLI flags: -f or --flag
    if (ch === "-" && !expectCommand && i + 1 < len && /[A-Za-z0-9-]/.test(next)) {
      let j = i + 1
      while (j < len && /[A-Za-z0-9_.-]/.test(code[j]!)) j += 1
      pushToken(out, "property", code.slice(i, j))
      i = j
      continue
    }

    // Standalone numbers
    if (isDigit(ch) && (i === 0 || /[\s=:,]/.test(code[i - 1]!))) {
      let j = i
      while (j < len && /[0-9._]/.test(code[j]!)) j += 1
      if (j === len || /[\s;|&<>,'"`]/.test(code[j]!)) {
        pushToken(out, "number", code.slice(i, j))
        expectCommand = false
        i = j
        continue
      }
    }

    // Words (command, builtin, env assignment, JSON-like fragments inside -d, URLs)
    let j = i
    while (j < len && !/[\s;|&<>'"`#]/.test(code[j]!)) j += 1
    if (j > i) {
      const word = code.slice(i, j)
      const eqIdx = word.indexOf("=")
      if (eqIdx > 0 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(word.slice(0, eqIdx))) {
        pushToken(out, "variable", word.slice(0, eqIdx))
        pushToken(out, "operator", "=")
        const rhs = word.slice(eqIdx + 1)
        if (rhs.length > 0) {
          pushToken(out, /^\d+(?:\.\d+)?$/.test(rhs) ? "number" : "plain", rhs)
        }
      } else if (expectCommand) {
        if (SHELL_BUILTINS.has(word)) {
          pushToken(out, "keyword", word)
        } else if (word.startsWith("-")) {
          // Continuation line starting with a CLI flag (e.g. `  --model ...`)
          pushToken(out, "property", word)
          expectCommand = false
        } else if (/^[{}\[\],:]$/.test(word)) {
          pushToken(out, "operator", word)
          expectCommand = false
        } else {
          pushToken(out, "fn", word)
          expectCommand = false
        }
      } else if (SHELL_BUILTINS.has(word)) {
        pushToken(out, "keyword", word)
      } else {
        pushToken(out, "plain", word)
      }
      i = j
    } else {
      pushToken(out, "plain", ch)
      i += 1
    }
  }
  return out
}

const tokenizeHttpLine = (code: string): ReadonlyArray<SyntaxToken> => {
  const out: Array<SyntaxToken> = []
  const reqMatch = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)(\s+)(\S+)(\s+HTTP\/[0-9.]+)?/.exec(code)
  if (reqMatch) {
    pushToken(out, "keyword", reqMatch[1]!)
    pushToken(out, "plain", reqMatch[2]!)
    pushToken(out, "string", reqMatch[3]!)
    if (reqMatch[4]) pushToken(out, "type", reqMatch[4])
    if (reqMatch[0].length < code.length) pushToken(out, "plain", code.slice(reqMatch[0].length))
    return out
  }
  const hdrMatch = /^([A-Za-z][A-Za-z0-9-]*)(\s*:\s*)(.*)$/.exec(code)
  if (hdrMatch) {
    pushToken(out, "property", hdrMatch[1]!)
    pushToken(out, "operator", hdrMatch[2]!)
    for (const tok of tokenizeCodeLine(hdrMatch[3]!, "json")) {
      pushToken(out, tok.kind, tok.text)
    }
    return out
  }
  return [{ kind: "plain", text: code }]
}

export const SYNTAX_MAX_LINE_CHARS = 4_096

export type SyntaxMultilineMode =
  | "normal"
  | "block_comment"
  | "template_string"
  | "triple_double"
  | "triple_single"

export interface SyntaxLexerState {
  readonly mode: SyntaxMultilineMode
}

export const INITIAL_SYNTAX_LEXER_STATE: SyntaxLexerState = { mode: "normal" }

/**
 * Stateful line tokenizer tracking multi-line `/* ... *\/` block comments,
 * `` `...` `` template strings, and Python/TOML `"""..."""` / `'''...'''`
 * triple-quoted strings across line boundaries while preserving the lossless
 * concatenation invariant (`tokens.map(t => t.text).join("") === code`).
 */
export const tokenizeCodeLineStateful = (
  code: string,
  languageHint?: string,
  state: SyntaxLexerState = INITIAL_SYNTAX_LEXER_STATE
): {
  readonly tokens: ReadonlyArray<SyntaxToken>
  readonly nextState: SyntaxLexerState
} => {
  if (code.length === 0) return { tokens: [], nextState: state }
  if (code.length > SYNTAX_MAX_LINE_CHARS) {
    return {
      tokens: [{ kind: state.mode === "block_comment" ? "comment" : state.mode !== "normal" ? "string" : "plain", text: code }],
      nextState: state
    }
  }

  const mode = resolveLanguageMode(languageHint)
  if (mode.plainText) return { tokens: [{ kind: "plain", text: code }], nextState: INITIAL_SYNTAX_LEXER_STATE }
  if (mode.shell) return { tokens: tokenizeShellLine(code), nextState: INITIAL_SYNTAX_LEXER_STATE }
  if (mode.http) return { tokens: tokenizeHttpLine(code), nextState: INITIAL_SYNTAX_LEXER_STATE }

  const out: Array<SyntaxToken> = []
  let i = 0
  const len = code.length
  let curMode: SyntaxMultilineMode = state.mode

  // Resume active multi-line construct at start of line
  if (curMode === "block_comment") {
    const end = code.indexOf("*/")
    if (end < 0) {
      return { tokens: [{ kind: "comment", text: code }], nextState: { mode: "block_comment" } }
    }
    pushToken(out, "comment", code.slice(0, end + 2))
    i = end + 2
    curMode = "normal"
  } else if (curMode === "template_string") {
    let j = 0
    let closed = false
    while (j < len) {
      if (code[j] === "\\" && j + 1 < len) {
        j += 2
        continue
      }
      if (code[j] === "`") {
        j += 1
        closed = true
        break
      }
      j += 1
    }
    pushToken(out, "string", code.slice(0, j))
    if (!closed) {
      return { tokens: out, nextState: { mode: "template_string" } }
    }
    i = j
    curMode = "normal"
  } else if (curMode === "triple_double" || curMode === "triple_single") {
    const delim = curMode === "triple_double" ? '"""' : "'''"
    const end = code.indexOf(delim)
    if (end < 0) {
      return { tokens: [{ kind: "string", text: code }], nextState: { mode: curMode } }
    }
    pushToken(out, "string", code.slice(0, end + 3))
    i = end + 3
    curMode = "normal"
  }

  // YAML key highlighting (e.g. `  steps:` or `  - name: value`)
  if (i === 0 && mode.yamlKey) {
    const keyMatch = /^(\s*(?:-\s+)?)([A-Za-z0-9_.-]+)(\s*:)/.exec(code)
    if (keyMatch) {
      pushToken(out, "plain", keyMatch[1]!)
      pushToken(out, "property", keyMatch[2]!)
      pushToken(out, "operator", keyMatch[3]!)
      i = keyMatch[0].length
    }
  }

  while (i < len) {
    const ch = code[i]!
    const next = i + 1 < len ? code[i + 1]! : ""

    // Line / block comments (slash + SQL `/* ... */`)
    if (mode.slash && ch === "/" && next === "/") {
      pushToken(out, "comment", code.slice(i))
      break
    }
    if ((mode.slash || mode.dash) && ch === "/" && next === "*") {
      const end = code.indexOf("*/", i + 2)
      if (end < 0) {
        pushToken(out, "comment", code.slice(i))
        return { tokens: out, nextState: { mode: "block_comment" } }
      }
      const sliceEnd = end + 2
      pushToken(out, "comment", code.slice(i, sliceEnd))
      i = sliceEnd
      continue
    }
    if (mode.hash && ch === "#" && (i === 0 || /\s/.test(code[i - 1]!))) {
      pushToken(out, "comment", code.slice(i))
      break
    }
    if (mode.dash && ch === "-" && next === "-") {
      pushToken(out, "comment", code.slice(i))
      break
    }

    // Python / TOML triple-quoted strings (`"""..."""`, `'''...'''`)
    if (mode.hash && (ch === '"' || ch === "'") && code.slice(i, i + 3) === ch.repeat(3)) {
      const delim = ch.repeat(3)
      const end = code.indexOf(delim, i + 3)
      if (end < 0) {
        pushToken(out, "string", code.slice(i))
        return {
          tokens: out,
          nextState: { mode: ch === '"' ? "triple_double" : "triple_single" }
        }
      }
      pushToken(out, "string", code.slice(i, end + 3))
      i = end + 3
      continue
    }

    // String literals ("...", '...', `...`)
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch
      let j = i + 1
      let closed = false
      while (j < len) {
        if (code[j] === "\\" && j + 1 < len) {
          j += 2
          continue
        }
        if (code[j] === quote) {
          j += 1
          closed = true
          break
        }
        j += 1
      }
      if (!closed && quote === "`" && mode.slash && !mode.json) {
        pushToken(out, "string", code.slice(i))
        return { tokens: out, nextState: { mode: "template_string" } }
      }
      // In JSON, a double-quoted string immediately followed by `:` is an object property key
      let k = j
      while (k < len && (code[k] === " " || code[k] === "\t")) k += 1
      const isJsonKey = mode.json && quote === '"' && code[k] === ":"
      pushToken(out, isJsonKey ? "property" : "string", code.slice(i, j))
      i = j
      continue
    }

    // Numbers
    if (isDigit(ch) && (i === 0 || !isIdentPart(code[i - 1]!))) {
      let j = i
      if (ch === "0" && (next === "x" || next === "X" || next === "b" || next === "B" || next === "o" || next === "O")) {
        j += 2
        while (j < len && /[0-9a-fA-F_]/.test(code[j]!)) j += 1
      } else {
        while (j < len && /[0-9_]/.test(code[j]!)) j += 1
        if (j < len && code[j] === "." && j + 1 < len && isDigit(code[j + 1]!)) {
          j += 1
          while (j < len && /[0-9_]/.test(code[j]!)) j += 1
        }
        if (j < len && (code[j] === "e" || code[j] === "E")) {
          const expStart = j
          j += 1
          if (j < len && (code[j] === "+" || code[j] === "-")) j += 1
          if (j < len && isDigit(code[j]!)) {
            while (j < len && isDigit(code[j]!)) j += 1
          } else {
            j = expStart
          }
        }
        if (j < len && code[j] === "n") j += 1
      }
      pushToken(out, "number", code.slice(i, j))
      i = j
      continue
    }

    // Identifiers, keywords, types, function calls, properties
    if (isIdentStart(ch)) {
      let j = i + 1
      while (j < len && isIdentPart(code[j]!)) j += 1
      const word = code.slice(i, j)
      let after = j
      while (after < len && (code[after] === " " || code[after] === "\t")) after += 1
      const nextSig = after < len ? code[after]! : ""
      const prevCh = i > 0 ? code[i - 1]! : ""

      if (SYNTAX_KEYWORDS.has(word) || HTTP_METHODS.has(word)) {
        pushToken(out, "keyword", word)
      } else if (SYNTAX_BUILTIN_TYPES.has(word) || isPascalTypeName(word)) {
        pushToken(out, "type", word)
      } else if (nextSig === "(") {
        pushToken(out, "fn", word)
      } else if (
        nextSig === ":" &&
        code[after + 1] !== ":" &&
        prevCh !== "." &&
        (i === 0 || /[\s{,]/.test(prevCh))
      ) {
        pushToken(out, "property", word)
      } else if (ch === "$" && word.length > 1) {
        pushToken(out, "variable", word)
      } else {
        pushToken(out, "plain", word)
      }
      i = j
      continue
    }

    // Subtle operators
    if (
      (ch === "=" && (next === ">" || next === "=")) ||
      (ch === "?" && (next === "." || next === "?")) ||
      (ch === "&" && next === "&") ||
      (ch === "|" && next === "|") ||
      (ch === "!" && next === "=")
    ) {
      pushToken(out, "operator", ch + next)
      i += 2
      continue
    }
    if (ch === "=" || ch === ":" || ch === "|" || ch === "+" || ch === "-") {
      pushToken(out, "operator", ch)
      i += 1
      continue
    }

    pushToken(out, "plain", ch)
    i += 1
  }

  return { tokens: out, nextState: INITIAL_SYNTAX_LEXER_STATE }
}

/**
 * Lossless single-line tokenizer for Darklit syntax highlighting across
 * `DiffView`, `FileEditor`, `CodeBlock`, `MarkdownView`, `OAComposer`, and
 * server-rendered `/docs/*` pages.
 */
export const tokenizeCodeLine = (
  code: string,
  languageHint?: string
): ReadonlyArray<SyntaxToken> =>
  tokenizeCodeLineStateful(code, languageHint, INITIAL_SYNTAX_LEXER_STATE).tokens

/**
 * Multi-line block tokenizer carrying `SyntaxLexerState` (`/* ... *\/`,
 * `` `...` ``, `"""..."""`) across lines so block comments and multi-line
 * template literals highlight accurately on every line.
 */
export const tokenizeCodeBlock = (
  code: string,
  languageHint?: string
): ReadonlyArray<ReadonlyArray<SyntaxToken>> => {
  const lines = code.split("\n")
  const out: Array<ReadonlyArray<SyntaxToken>> = new Array(lines.length)
  let state = INITIAL_SYNTAX_LEXER_STATE
  for (let idx = 0; idx < lines.length; idx += 1) {
    const res = tokenizeCodeLineStateful(lines[idx]!, languageHint, state)
    out[idx] = res.tokens
    state = res.nextState
  }
  return out
}

const escapeHtml = (input: string): string =>
  input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")

/**
 * Renders a multi-line code snippet into HTML using canonical `.oa-syn-*` spans.
 * Safe for SSR docs pages (`PublicPageHtml.ts`) and self-contained HTML frames.
 */
export const highlightCodeToHtml = (code: string, languageHint?: string): string => {
  if (code.length === 0) return ""
  return tokenizeCodeBlock(code, languageHint)
    .map((tokens) =>
      tokens
        .map((tok) =>
          tok.kind === "plain"
            ? escapeHtml(tok.text)
            : `<span class="oa-syn-${tok.kind}">${escapeHtml(tok.text)}</span>`
        )
        .join("")
    )
    .join("\n")
}

/** Normalizes common fence aliases into clean lowercase labels for code block headers. */
export const formatCodeLanguageLabel = (language?: string): string => {
  const raw = (language ?? "").trim().toLowerCase()
  if (raw.length === 0) return ""
  switch (raw) {
    case "ts":
      return "typescript"
    case "js":
      return "javascript"
    case "sh":
    case "shell":
      return "bash"
    case "py":
      return "python"
    case "yml":
      return "yaml"
    case "rb":
      return "ruby"
    case "rs":
      return "rust"
    case "md":
      return "markdown"
    default:
      return raw
  }
}

/**
 * Canonical Darklit syntax CSS reading strictly from `--oa-syn-*` tokens.
 * Used by both `PublicPageHtml.ts` and mirrored into `packages/ui/styles/components.css`.
 */
export const DARKLIT_SYNTAX_CSS = `
.oa-syn-keyword { color: var(--oa-syn-keyword); }
.oa-syn-string { color: var(--oa-syn-string); }
.oa-syn-number { color: var(--oa-syn-number); font-variant-numeric: tabular-nums; }
.oa-syn-type { color: var(--oa-syn-type); }
.oa-syn-fn { color: var(--oa-syn-fn); }
.oa-syn-property { color: var(--oa-syn-property); }
.oa-syn-variable { color: var(--oa-syn-variable); }
.oa-syn-operator { color: var(--oa-syn-operator); }
.oa-syn-comment { color: var(--oa-syn-comment); font-style: italic; }
`
