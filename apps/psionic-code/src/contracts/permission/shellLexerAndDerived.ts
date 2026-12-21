import type {
  ParsedShellCommand,
  ShellCommandOrigin,
  ShellHeredoc,
  ShellOperator,
  ShellRedirect
} from "./schemasAndTypes.ts"

export const MAX_SHELL_PARSE_DEPTH = 16

export const SHELL_PREFIX_KEYWORDS: ReadonlySet<string> = new Set([
  "if",
  "then",
  "elif",
  "else",
  "do",
  "while",
  "until",
  "!",
  "coproc"
])

export const SHELL_STANDALONE_STRUCTURAL_KEYWORDS: ReadonlySet<string> = new Set([
  "fi",
  "done",
  "esac",
  "else",
  "then",
  "do",
  "{",
  "}"
])

export const ENV_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=/

export interface MutableShellCommand {
  rawParts: Array<string>
  words: Array<{ readonly raw: string; readonly unquoted: string }>
  redirects: Array<ShellRedirect>
  heredocs: Array<ShellHeredoc>
  origin: ShellCommandOrigin
  precededBy?: ShellOperator | undefined
}

export interface PendingHeredoc {
  readonly delimiter: string
  readonly quoted: boolean
  readonly stripTabs: boolean
  readonly targetCmd: MutableShellCommand
}

export interface ShellParseState {
  commands: Array<ParsedShellCommand>
  hasSubshell: boolean
  hasSubstitution: boolean
  hasRedirects: boolean
  hasHeredoc: boolean
  hasParseError: boolean
  parseError?: string | undefined
}

export type ParseShellSegmentFn = (
  src: string,
  origin: ShellCommandOrigin,
  state: ShellParseState,
  depth: number
) => void

export function setParseError(state: ShellParseState, message: string): void {
  if (!state.hasParseError) {
    state.hasParseError = true
    state.parseError = message
  }
}

export function isWhitespaceChar(ch: string | undefined): boolean {
  return ch === " " || ch === "\t" || ch === "\r"
}

export function isWordBoundaryDelimiter(ch: string | undefined): boolean {
  return (
    ch === undefined ||
    ch === " " ||
    ch === "\t" ||
    ch === "\r" ||
    ch === "\n" ||
    ch === ";" ||
    ch === "&" ||
    ch === "|" ||
    ch === "<" ||
    ch === ">" ||
    ch === "(" ||
    ch === ")"
  )
}

export function scanBalancedParens(
  src: string,
  startIndex: number
): { readonly content: string; readonly nextIndex: number; readonly closed: boolean } {
  let i = startIndex
  let depth = 1
  while (i < src.length) {
    const ch = src[i]!
    if (ch === "\\") {
      i += i + 1 < src.length ? 2 : 1
      continue
    }
    if (ch === "'") {
      const close = src.indexOf("'", i + 1)
      if (close === -1) {
        return { content: src.slice(startIndex), nextIndex: src.length, closed: false }
      }
      i = close + 1
      continue
    }
    if (ch === "$" && src[i + 1] === "'") {
      i += 2
      let closedAnsi = false
      while (i < src.length) {
        if (src[i] === "\\") {
          i += 2
          continue
        }
        if (src[i] === "'") {
          i += 1
          closedAnsi = true
          break
        }
        i += 1
      }
      if (!closedAnsi) {
        return { content: src.slice(startIndex), nextIndex: src.length, closed: false }
      }
      continue
    }
    if (ch === '"') {
      i += 1
      let closedDq = false
      while (i < src.length) {
        const dch = src[i]!
        if (dch === "\\") {
          i += 2
          continue
        }
        if (dch === "$" && src[i + 1] === "(") {
          const nested = scanBalancedParens(src, i + 2)
          if (!nested.closed) {
            return { content: src.slice(startIndex), nextIndex: src.length, closed: false }
          }
          i = nested.nextIndex
          continue
        }
        if (dch === "`") {
          const nestedBt = scanBacktick(src, i + 1)
          if (!nestedBt.closed) {
            return { content: src.slice(startIndex), nextIndex: src.length, closed: false }
          }
          i = nestedBt.nextIndex
          continue
        }
        if (dch === '"') {
          i += 1
          closedDq = true
          break
        }
        i += 1
      }
      if (!closedDq) {
        return { content: src.slice(startIndex), nextIndex: src.length, closed: false }
      }
      continue
    }
    if (ch === "`") {
      const nestedBt = scanBacktick(src, i + 1)
      if (!nestedBt.closed) {
        return { content: src.slice(startIndex), nextIndex: src.length, closed: false }
      }
      i = nestedBt.nextIndex
      continue
    }
    if (ch === "#" && (i === startIndex || isWhitespaceChar(src[i - 1]) || src[i - 1] === "\n")) {
      const nl = src.indexOf("\n", i)
      i = nl === -1 ? src.length : nl + 1
      continue
    }
    if (ch === "(") {
      depth += 1
      i += 1
      continue
    }
    if (ch === ")") {
      depth -= 1
      if (depth === 0) {
        return { content: src.slice(startIndex, i), nextIndex: i + 1, closed: true }
      }
      i += 1
      continue
    }
    i += 1
  }
  return { content: src.slice(startIndex), nextIndex: src.length, closed: false }
}

export function scanBacktick(
  src: string,
  startIndex: number
): { readonly content: string; readonly raw: string; readonly nextIndex: number; readonly closed: boolean } {
  let i = startIndex
  let unescaped = ""
  while (i < src.length) {
    const ch = src[i]!
    if (ch === "\\") {
      const next = src[i + 1]
      if (next === undefined) {
        return {
          content: unescaped,
          raw: src.slice(startIndex),
          nextIndex: src.length,
          closed: false
        }
      }
      if (next === "$" || next === "`" || next === "\\") {
        unescaped += next
      } else if (next === "\n") {
        // Line continuation inside backticks
      } else {
        unescaped += `\\${next}`
      }
      i += 2
      continue
    }
    if (ch === "`") {
      return {
        content: unescaped,
        raw: src.slice(startIndex, i),
        nextIndex: i + 1,
        closed: true
      }
    }
    unescaped += ch
    i += 1
  }
  return {
    content: unescaped,
    raw: src.slice(startIndex),
    nextIndex: src.length,
    closed: false
  }
}

export function extractSubstitutionsFromExpandableText(
  text: string,
  origin: ShellCommandOrigin,
  state: ShellParseState,
  depth: number,
  parseSegment: ParseShellSegmentFn
): void {
  let i = 0
  while (i < text.length) {
    const ch = text[i]!
    if (ch === "\\") {
      i += 2
      continue
    }
    if (ch === "$" && text[i + 1] === "(") {
      if (text[i + 2] === "(") {
        const arithScan = scanDoubleParenConstruct(text, i + 3)
        if (arithScan.kind === "unterminated") {
          setParseError(state, "Unterminated arithmetic expansion $((...))")
          return
        }
        if (arithScan.kind === "arithmetic") {
          const inner = text.slice(i + 3, arithScan.closeIndex)
          extractSubstitutionsFromExpandableText(inner, origin, state, depth + 1, parseSegment)
          i = arithScan.closeIndex + 2
          continue
        }
      }
      const scanned = scanBalancedParens(text, i + 2)
      state.hasSubstitution = true
      if (!scanned.closed) {
        setParseError(state, "Unterminated command substitution $(...)")
        parseSegment(scanned.content, origin, state, depth + 1)
        return
      }
      parseSegment(scanned.content, origin, state, depth + 1)
      i = scanned.nextIndex
      continue
    }
    if (ch === "`") {
      const scanned = scanBacktick(text, i + 1)
      state.hasSubstitution = true
      if (!scanned.closed) {
        setParseError(state, "Unterminated backtick command substitution")
        parseSegment(scanned.content, origin, state, depth + 1)
        return
      }
      parseSegment(scanned.content, origin, state, depth + 1)
      i = scanned.nextIndex
      continue
    }
    i += 1
  }
}

function stripCommandSubsForArithCheck(expr: string): string {
  let out = ""
  let i = 0
  while (i < expr.length) {
    if (expr[i] === "$" && expr[i + 1] === "(") {
      const scanned = scanBalancedParens(expr, i + 2)
      out += "0"
      i = scanned.nextIndex
      continue
    }
    if (expr[i] === "`") {
      const scanned = scanBacktick(expr, i + 1)
      out += "0"
      i = scanned.nextIndex
      continue
    }
    out += expr[i]!
    i += 1
  }
  return out
}

function looksLikePureArithmetic(rawInner: string): boolean {
  const stripped = stripCommandSubsForArithCheck(rawInner).trim()
  if (stripped.length === 0) return true
  if (/['"\\;\r\n]/.test(stripped)) return false
  if (/\b[A-Za-z_][A-Za-z0-9_]*\s+--?[A-Za-z0-9]/.test(stripped)) return false
  if (/[A-Za-z0-9_]\s+[A-Za-z0-9_./~$-]/.test(stripped)) return false
  if (!/[0-9+\-*/%=!<>&|^?:~,]/.test(stripped)) return false
  return true
}

export function scanDoubleParenConstruct(
  src: string,
  startIndex: number
):
  | { readonly kind: "arithmetic"; readonly closeIndex: number }
  | { readonly kind: "not-double-paren" }
  | { readonly kind: "unterminated" } {
  let i = startIndex
  let parenDepth = 0
  while (i < src.length) {
    const ch = src[i]!
    if (ch === "\\") {
      i += 2
      continue
    }
    if (ch === "'" || ch === '"') {
      const quote = ch
      i += 1
      while (i < src.length && src[i] !== quote) {
        if (src[i] === "\\" && quote === '"') i += 2
        else i += 1
      }
      i += 1
      continue
    }
    if (ch === "(") {
      parenDepth += 1
      i += 1
      continue
    }
    if (ch === ")") {
      if (parenDepth === 0) {
        if (src[i + 1] === ")") {
          const inner = src.slice(startIndex, i)
          return looksLikePureArithmetic(inner)
            ? { kind: "arithmetic", closeIndex: i }
            : { kind: "not-double-paren" }
        }
        return { kind: "not-double-paren" }
      }
      parenDepth -= 1
      i += 1
      continue
    }
    i += 1
  }
  return { kind: "unterminated" }
}

function normalizeWordTokenForCommand(word: {
  readonly raw: string
  readonly unquoted: string
}): string {
  if (
    word.raw !== word.unquoted &&
    word.unquoted.length > 0 &&
    /^[A-Za-z0-9_./:@%+=-]+$/.test(word.unquoted)
  ) {
    return word.unquoted
  }
  return word.raw
}

export function finalizeSimpleCommandWithWords(
  cmd: MutableShellCommand
): {
  readonly finalized: ParsedShellCommand
  readonly execWords: ReadonlyArray<{ readonly raw: string; readonly unquoted: string }>
} | undefined {
  const raw = cmd.rawParts.join("").trim()
  if (raw.length === 0 && cmd.words.length === 0 && cmd.redirects.length === 0) {
    return undefined
  }

  let words = cmd.words.slice()

  while (words.length > 0 && SHELL_STANDALONE_STRUCTURAL_KEYWORDS.has(words[0]!.unquoted)) {
    words.shift()
  }
  if (
    words.length > 0 &&
    words[0]!.raw.endsWith(")") &&
    !words[0]!.raw.includes("(")
  ) {
    words.shift()
  }
  if (
    words.length >= 2 &&
    (words[0]!.unquoted === "for" || words[0]!.unquoted === "select") &&
    /^[A-Za-z_][A-Za-z0-9_]*$/.test(words[1]!.unquoted)
  ) {
    return undefined
  }
  if (words.length >= 2 && words[0]!.unquoted === "case") {
    const inIdx = words.findIndex((w, idx) => idx >= 2 && w.unquoted === "in")
    if (inIdx === -1 || inIdx === words.length - 1) {
      return undefined
    }
    words = words.slice(inIdx + 1)
    if (
      words.length > 0 &&
      words[0]!.raw.endsWith(")") &&
      !words[0]!.raw.includes("(")
    ) {
      words.shift()
    }
  }
  while (words.length > 0 && SHELL_PREFIX_KEYWORDS.has(words[0]!.unquoted)) {
    words.shift()
  }
  while (words.length > 0 && words[words.length - 1]!.unquoted === "}") {
    words.pop()
  }

  if (words.length === 0 && cmd.redirects.length === 0 && cmd.heredocs.length === 0) {
    return undefined
  }

  const envAssignments: Array<string> = []
  let idx = 0
  while (idx < words.length && ENV_ASSIGNMENT_RE.test(words[idx]!.unquoted)) {
    envAssignments.push(words[idx]!.raw)
    idx += 1
  }

  const execWords = words.slice(idx)
  const argv = execWords.map((w) => w.unquoted)
  const command =
    execWords.length > 0
      ? execWords.map(normalizeWordTokenForCommand).join(" ")
      : envAssignments.length > 0
        ? envAssignments.join(" ")
        : raw

  return {
    finalized: {
      raw,
      argv,
      command,
      envAssignments,
      redirects: cmd.redirects,
      heredocs: cmd.heredocs,
      origin: cmd.origin,
      ...(cmd.precededBy !== undefined ? { precededBy: cmd.precededBy } : {})
    },
    execWords
  }
}

export function hasSeenCommandWordInPrefix(
  words: ReadonlyArray<{ readonly raw: string; readonly unquoted: string }>
): boolean {
  let idx = 0
  while (
    idx < words.length &&
    (SHELL_STANDALONE_STRUCTURAL_KEYWORDS.has(words[idx]!.unquoted) ||
      SHELL_PREFIX_KEYWORDS.has(words[idx]!.unquoted))
  ) {
    idx += 1
  }
  while (idx < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[idx]!.raw)) {
    idx += 1
  }
  return idx < words.length
}

export function extractSubstitutionsFromArrayLiteral(
  text: string,
  state: ShellParseState,
  depth: number,
  parseSegment: ParseShellSegmentFn
): void {
  let i = 0
  while (i < text.length) {
    const ch = text[i]!
    if (ch === "\\") {
      i += 2
      continue
    }
    if (ch === "'") {
      const close = text.indexOf("'", i + 1)
      if (close === -1) {
        setParseError(state, "Unterminated single quote in array literal")
        return
      }
      i = close + 1
      continue
    }
    if (ch === "$" && text[i + 1] === "'") {
      i += 2
      let closedAnsi = false
      while (i < text.length) {
        if (text[i] === "\\") {
          i += 2
          continue
        }
        if (text[i] === "'") {
          i += 1
          closedAnsi = true
          break
        }
        i += 1
      }
      if (!closedAnsi) {
        setParseError(state, "Unterminated ANSI-C quote in array literal")
        return
      }
      continue
    }
    if (ch === '"') {
      i += 1
      let dqContent = ""
      let closedDq = false
      while (i < text.length) {
        const dch = text[i]!
        if (dch === "\\") {
          dqContent += text.slice(i, i + 2)
          i += 2
          continue
        }
        if (dch === '"') {
          i += 1
          closedDq = true
          break
        }
        dqContent += dch
        i += 1
      }
      if (!closedDq) {
        setParseError(state, "Unterminated double quote in array literal")
      }
      extractSubstitutionsFromExpandableText(dqContent, "substitution", state, depth + 1, parseSegment)
      continue
    }
    if (ch === "#" && (i === 0 || isWhitespaceChar(text[i - 1]) || text[i - 1] === "\n")) {
      const nl = text.indexOf("\n", i)
      i = nl === -1 ? text.length : nl + 1
      continue
    }
    if ((ch === "<" || ch === ">") && text[i + 1] === "(") {
      const scanned = scanBalancedParens(text, i + 2)
      state.hasSubstitution = true
      if (!scanned.closed) {
        setParseError(state, `Unterminated process substitution ${ch}(...)`)
      }
      parseSegment(scanned.content, "process-substitution", state, depth + 1)
      i = scanned.nextIndex
      continue
    }
    if (
      ch === "=" &&
      text[i + 1] === "(" &&
      (i === 0 ||
        isWhitespaceChar(text[i - 1]) ||
        text[i - 1] === "\n" ||
        text[i - 1] === "=" ||
        text[i - 1] === ":")
    ) {
      const scanned = scanBalancedParens(text, i + 2)
      state.hasSubstitution = true
      if (!scanned.closed) {
        setParseError(state, "Unterminated process substitution =(...)")
      }
      parseSegment(scanned.content, "process-substitution", state, depth + 1)
      i = scanned.nextIndex
      continue
    }
    if (ch === "$" && text[i + 1] === "(") {
      if (text[i + 2] === "(") {
        const arithScan = scanDoubleParenConstruct(text, i + 3)
        if (arithScan.kind === "unterminated") {
          setParseError(state, "Unterminated arithmetic expansion $((...))")
          return
        }
        if (arithScan.kind === "arithmetic") {
          extractSubstitutionsFromExpandableText(
            text.slice(i + 3, arithScan.closeIndex),
            "substitution",
            state,
            depth + 1,
            parseSegment
          )
          i = arithScan.closeIndex + 2
          continue
        }
      }
      const scanned = scanBalancedParens(text, i + 2)
      state.hasSubstitution = true
      if (!scanned.closed) {
        setParseError(state, "Unterminated command substitution $(...)")
      }
      parseSegment(scanned.content, "substitution", state, depth + 1)
      i = scanned.nextIndex
      continue
    }
    if (ch === "`") {
      const scanned = scanBacktick(text, i + 1)
      state.hasSubstitution = true
      if (!scanned.closed) {
        setParseError(state, "Unterminated backtick command substitution")
      }
      parseSegment(scanned.content, "substitution", state, depth + 1)
      i = scanned.nextIndex
      continue
    }
    i += 1
  }
}

export function hasDynamicOuterExpansion(rawWord: string): boolean {
  let i = 0
  while (i < rawWord.length) {
    const ch = rawWord[i]!
    if (ch === "\\") {
      i += 2
      continue
    }
    if (ch === "'") {
      const close = rawWord.indexOf("'", i + 1)
      if (close === -1) return true
      i = close + 1
      continue
    }
    if (ch === "$" && rawWord[i + 1] === "'") {
      i += 2
      while (i < rawWord.length) {
        if (rawWord[i] === "\\") {
          i += 2
          continue
        }
        if (rawWord[i] === "'") {
          i += 1
          break
        }
        i += 1
      }
      continue
    }
    if (ch === "`") {
      return true
    }
    if (ch === "$") {
      const next = rawWord[i + 1]
      if (next !== undefined && next !== '"' && !isWhitespaceChar(next)) {
        return true
      }
    }
    i += 1
  }
  return false
}

const SHELL_INTERPRETER_BINS = new Set(["sh", "bash", "zsh", "dash", "ksh"])
const XARGS_LONG_OPTS_WITH_ARG = new Set([
  "--eof",
  "--replace",
  "--max-lines",
  "--max-args",
  "--max-procs",
  "--max-chars",
  "--delimiter",
  "--arg-file",
  "--process-slot-var"
])

function resolveExecutableBasename(exe: string): string {
  const trimmed = exe.trim()
  if (!trimmed.includes("/")) return trimmed
  const parts = trimmed.split("/")
  return parts[parts.length - 1] ?? trimmed
}

function emitSynthesizedSubcommand(
  words: ReadonlyArray<{ readonly raw: string; readonly unquoted: string }>,
  origin: ShellCommandOrigin,
  state: ShellParseState,
  depth: number,
  parseSegment: ParseShellSegmentFn
): void {
  if (depth > MAX_SHELL_PARSE_DEPTH || words.length === 0) {
    if (depth > MAX_SHELL_PARSE_DEPTH) {
      setParseError(state, "Maximum shell nesting depth exceeded")
    }
    return
  }
  const synth: MutableShellCommand = {
    rawParts: [words.map((w) => w.raw).join(" ")],
    words: [...words],
    redirects: [],
    heredocs: [],
    origin
  }
  const res = finalizeSimpleCommandWithWords(synth)
  if (!res) return
  state.commands.push(res.finalized)
  emitDerivedSubcommands(res.execWords, origin, state, depth + 1, parseSegment)
}

export function emitDerivedSubcommands(
  execWords: ReadonlyArray<{ readonly raw: string; readonly unquoted: string }>,
  origin: ShellCommandOrigin,
  state: ShellParseState,
  depth: number,
  parseSegment: ParseShellSegmentFn
): void {
  if (depth > MAX_SHELL_PARSE_DEPTH || execWords.length === 0) {
    if (depth > MAX_SHELL_PARSE_DEPTH) {
      setParseError(state, "Maximum shell nesting depth exceeded")
    }
    return
  }

  const exe = execWords[0]!.unquoted
  const base = resolveExecutableBasename(exe)

  // 1. `env` wrapper
  if (base === "env") {
    let k = 1
    while (k < execWords.length) {
      const tok = execWords[k]!.unquoted
      if (tok === "--") {
        k += 1
        break
      }
      if (
        tok === "-" ||
        tok === "-i" ||
        tok === "-0" ||
        tok === "-v" ||
        tok === "--ignore-environment" ||
        tok === "--null" ||
        tok === "--debug" ||
        /^-[i0v]+$/.test(tok)
      ) {
        k += 1
        continue
      }
      if (
        tok === "-u" ||
        tok === "--unset" ||
        tok === "-C" ||
        tok === "--chdir" ||
        tok === "-P" ||
        /^-[i0v]*[uCP]$/.test(tok)
      ) {
        k += 2
        continue
      }
      if (tok === "-S" || tok === "--split-string") {
        const splitScript = execWords[k + 1]
        if (!splitScript) {
          setParseError(state, "Missing argument after env -S")
          return
        }
        if (hasDynamicOuterExpansion(splitScript.raw)) {
          setParseError(state, "Dynamic expansion in env -S cannot be statically verified")
        }
        state.hasSubstitution = true
        parseSegment(splitScript.unquoted, "substitution", state, depth + 1)
        return
      }
      if (tok.startsWith("--split-string=")) {
        const splitBody = tok.slice("--split-string=".length)
        if (hasDynamicOuterExpansion(execWords[k]!.raw)) {
          setParseError(state, "Dynamic expansion in env --split-string cannot be statically verified")
        }
        state.hasSubstitution = true
        parseSegment(splitBody, "substitution", state, depth + 1)
        return
      }
      if (
        tok.startsWith("--unset=") ||
        tok.startsWith("--chdir=") ||
        /^-[i0v]*[uCP].+$/.test(tok)
      ) {
        k += 1
        continue
      }
      if (ENV_ASSIGNMENT_RE.test(tok)) {
        k += 1
        continue
      }
      break
    }
    if (k < execWords.length) {
      emitSynthesizedSubcommand(execWords.slice(k), origin, state, depth, parseSegment)
    }
    return
  }

  // 2. `command` builtin / `/usr/bin/command`
  if (base === "command") {
    let k = 1
    while (k < execWords.length) {
      const tok = execWords[k]!.unquoted
      if (tok === "--") {
        k += 1
        break
      }
      if (/^-p+$/.test(tok)) {
        k += 1
        continue
      }
      if (/^-p*[vV][pvV]*$/.test(tok)) {
        return
      }
      break
    }
    if (k < execWords.length) {
      emitSynthesizedSubcommand(execWords.slice(k), origin, state, depth, parseSegment)
    }
    return
  }

  // 3. `builtin` / `nohup`
  if (exe === "builtin" || base === "nohup") {
    const k = execWords[1]?.unquoted === "--" ? 2 : 1
    if (k < execWords.length) {
      emitSynthesizedSubcommand(execWords.slice(k), origin, state, depth, parseSegment)
    }
    return
  }

  // 4. `exec`
  if (exe === "exec") {
    let k = 1
    while (k < execWords.length) {
      const tok = execWords[k]!.unquoted
      if (tok === "--") {
        k += 1
        break
      }
      if (tok === "-c" || tok === "-l" || tok === "-cl" || tok === "-lc") {
        k += 1
        continue
      }
      if (tok === "-a") {
        k += 2
        continue
      }
      if (tok.startsWith("-a") && tok.length > 2) {
        k += 1
        continue
      }
      break
    }
    if (k < execWords.length) {
      emitSynthesizedSubcommand(execWords.slice(k), origin, state, depth, parseSegment)
    }
    return
  }

  // 5. `nice`
  if (base === "nice") {
    let k = 1
    while (k < execWords.length) {
      const tok = execWords[k]!.unquoted
      if (tok === "--") {
        k += 1
        break
      }
      if (tok === "-n" || tok === "--adjustment") {
        k += 2
        continue
      }
      if (
        /^-n[+-]?\d+$/.test(tok) ||
        /^--adjustment=[+-]?\d+$/.test(tok) ||
        /^-[+-]?\d+$/.test(tok)
      ) {
        k += 1
        continue
      }
      break
    }
    if (k < execWords.length) {
      emitSynthesizedSubcommand(execWords.slice(k), origin, state, depth, parseSegment)
    }
    return
  }

  // 6. `time`
  if (base === "time") {
    let k = 1
    while (k < execWords.length) {
      const tok = execWords[k]!.unquoted
      if (tok === "--") {
        k += 1
        break
      }
      if (
        tok === "-p" ||
        tok === "-l" ||
        tok === "-v" ||
        tok === "-q" ||
        tok === "--portability" ||
        tok === "--verbose" ||
        tok === "--quiet"
      ) {
        k += 1
        continue
      }
      if (tok === "-f" || tok === "--format" || tok === "-o" || tok === "--output") {
        k += 2
        continue
      }
      if (tok.startsWith("--format=") || tok.startsWith("--output=")) {
        k += 1
        continue
      }
      break
    }
    if (k < execWords.length) {
      emitSynthesizedSubcommand(execWords.slice(k), origin, state, depth, parseSegment)
    }
    return
  }

  // 7. `timeout`
  if (base === "timeout") {
    let k = 1
    while (k < execWords.length) {
      const tok = execWords[k]!.unquoted
      if (tok === "--") {
        k += 1
        break
      }
      if (tok === "-k" || tok === "--kill-after" || tok === "-s" || tok === "--signal") {
        k += 2
        continue
      }
      if (
        tok.startsWith("--kill-after=") ||
        tok.startsWith("--signal=") ||
        /^-[ks].+$/.test(tok) ||
        tok.startsWith("-")
      ) {
        k += 1
        continue
      }
      break
    }
    if (k < execWords.length) {
      k += 1
    }
    if (k < execWords.length) {
      emitSynthesizedSubcommand(execWords.slice(k), origin, state, depth, parseSegment)
    }
    return
  }

  // 8. Nested shell interpreters: `sh -c <script>`, `bash -c <script>`, `zsh -c <script>`, etc.
  if (SHELL_INTERPRETER_BINS.has(base)) {
    let k = 1
    while (k < execWords.length) {
      const tok = execWords[k]!.unquoted
      if (tok === "--") break
      if (tok === "-o" || tok === "+o" || tok === "--rcfile" || tok === "--init-file") {
        k += 2
        continue
      }
      if (tok === "-c" || /^-[a-zA-Z]*c[a-zA-Z]*$/.test(tok)) {
        const scriptWord = execWords[k + 1]
        if (!scriptWord) {
          setParseError(state, `Missing script argument after ${base} ${tok}`)
          return
        }
        state.hasSubstitution = true
        if (hasDynamicOuterExpansion(scriptWord.raw)) {
          setParseError(
            state,
            `Dynamic variable/command expansion in ${base} -c script cannot be statically verified`
          )
        }
        const beforeLen = state.commands.length
        parseSegment(scriptWord.unquoted, "substitution", state, depth + 1)
        for (let idx = beforeLen; idx < state.commands.length; idx += 1) {
          const addedExe = state.commands[idx]?.argv[0] ?? ""
          if (addedExe.includes("$") || addedExe.includes("`")) {
            setParseError(
              state,
              `Dynamic command word '${addedExe}' in ${base} -c script cannot be statically verified`
            )
          }
        }
        return
      }
      if (tok.startsWith("-") || tok.startsWith("+")) {
        k += 1
        continue
      }
      break
    }
    return
  }

  // 9. `eval <args...>`
  if (exe === "eval") {
    const startIdx = execWords[1]?.unquoted === "--" ? 2 : 1
    const evalArgs = execWords.slice(startIdx)
    if (evalArgs.length === 0) return
    state.hasSubstitution = true
    if (evalArgs.some((w) => hasDynamicOuterExpansion(w.raw))) {
      setParseError(state, "Dynamic variable/command expansion in eval cannot be statically verified")
    }
    const evalScript = evalArgs.map((w) => w.unquoted).join(" ")
    if (hasDynamicOuterExpansion(evalScript)) {
      setParseError(state, "Dynamic variable expansion inside eval script cannot be statically verified")
    }
    if (evalScript.trim().length > 0) {
      parseSegment(evalScript, "substitution", state, depth + 1)
    }
    return
  }

  // 10. `find ... -exec/-execdir/-ok/-okdir <cmd...> \; | +`
  if (base === "find") {
    let k = 1
    while (k < execWords.length) {
      const tok = execWords[k]!.unquoted
      if (tok === "-exec" || tok === "-execdir" || tok === "-ok" || tok === "-okdir") {
        let end = k + 1
        let terminated = false
        while (end < execWords.length) {
          const endTok = execWords[end]!.unquoted
          if (endTok === ";" || (endTok === "+" && end > k + 1)) {
            terminated = true
            break
          }
          end += 1
        }
        if (!terminated) {
          setParseError(state, `Unterminated find ${tok} clause`)
        }
        const innerWords = execWords.slice(k + 1, end)
        if (innerWords.length > 0) {
          state.hasSubstitution = true
          emitSynthesizedSubcommand(innerWords, "substitution", state, depth, parseSegment)
        }
        k = end + 1
        continue
      }
      k += 1
    }
    return
  }

  // 11. `xargs [options...] <cmd...>`
  if (base === "xargs") {
    let k = 1
    while (k < execWords.length) {
      const tok = execWords[k]!.unquoted
      if (tok === "--") {
        k += 1
        break
      }
      if (!tok.startsWith("-") || tok === "-") {
        break
      }
      if (tok.startsWith("--")) {
        if (tok.includes("=")) {
          k += 1
        } else if (XARGS_LONG_OPTS_WITH_ARG.has(tok)) {
          k += 2
        } else {
          k += 1
        }
        continue
      }
      if (/^-[0oprtvx]+$/.test(tok)) {
        k += 1
        continue
      }
      if (/^-[0oprtvx]*[EIJLnPsSdRa]$/.test(tok)) {
        k += 2
        continue
      }
      k += 1
    }
    if (k < execWords.length) {
      state.hasSubstitution = true
      emitSynthesizedSubcommand(execWords.slice(k), "substitution", state, depth, parseSegment)
    }
  }
}

export function createMutableCommand(
  origin: ShellCommandOrigin,
  precededBy?: ShellOperator
): MutableShellCommand {
  return {
    rawParts: [],
    words: [],
    redirects: [],
    heredocs: [],
    origin,
    ...(precededBy !== undefined ? { precededBy } : {})
  }
}
