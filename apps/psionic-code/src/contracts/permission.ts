/**
 * Layer 4 — Permission modes, closed decision-reason union, and bypass-immune rule arbitration.
 *
 * Security invariant: explicit deny rules ALWAYS win, even under `bypassPermissions` or
 * an approving hook.
 */
import * as Schema from "effect/Schema"

export const PermissionMode = Schema.Literals([
  "manual",
  "acceptEdits",
  "plan",
  "dontAsk",
  "auto",
  "bypassPermissions"
])
export type PermissionMode = typeof PermissionMode.Type

export const PermissionBehavior = Schema.Literals(["allow", "deny", "ask"])
export type PermissionBehavior = typeof PermissionBehavior.Type

export const PermissionRuleSource = Schema.Literals([
  "policy",
  "cli",
  "localSettings",
  "projectSettings",
  "userSettings",
  "session"
])
export type PermissionRuleSource = typeof PermissionRuleSource.Type

export const PERMISSION_SOURCE_PRECEDENCE: Readonly<Record<PermissionRuleSource, number>> = {
  policy: 0,
  cli: 1,
  localSettings: 2,
  projectSettings: 3,
  userSettings: 4,
  session: 5
}

export const PermissionRule = Schema.Struct({
  toolName: Schema.NonEmptyString,
  behavior: PermissionBehavior,
  source: PermissionRuleSource,
  pattern: Schema.optionalKey(Schema.String)
})
export type PermissionRule = typeof PermissionRule.Type

export const PermissionDecisionReason = Schema.TaggedUnion({
  Rule: { rule: PermissionRule },
  Mode: { mode: PermissionMode },
  Hook: { hookName: Schema.String, detail: Schema.optionalKey(Schema.String) },
  Classifier: { verdict: Schema.String },
  SandboxOverride: { detail: Schema.String },
  WorkingDir: { path: Schema.String },
  SafetyCheck: { check: Schema.String },
  SubcommandResults: { summary: Schema.String },
  AsyncAgent: { agentId: Schema.String },
  PermissionPromptTool: { toolName: Schema.String },
  Other: { detail: Schema.String }
})
export type PermissionDecisionReason = typeof PermissionDecisionReason.Type

export const PermissionDecision = Schema.Struct({
  behavior: PermissionBehavior,
  reason: PermissionDecisionReason
})
export type PermissionDecision = typeof PermissionDecision.Type

export interface PermissionRequest {
  readonly toolName: string
  readonly isReadOnly: boolean
  readonly isFileEdit: boolean
  readonly mode: PermissionMode
  readonly rules: ReadonlyArray<PermissionRule>
  /** Optional raw serialized tool arguments (JSON string or plain text) for `rule.pattern` matching. */
  readonly rawArgs?: string | undefined
  /** Optional parsed tool input object for extracting primary arguments (`command`, `path`, `filePath`, `url`, `pattern`). */
  readonly input?: unknown
  /** Explicit host shell sandbox bypass request (`dangerouslyDisableSandbox: true`). */
  readonly dangerouslyDisableSandbox?: boolean | undefined
}

const URL_SCHEME_PREFIXES = new Set([
  "http",
  "https",
  "file",
  "ftp",
  "ftps",
  "ssh",
  "ws",
  "wss",
  "mailto",
  "data"
])

const PRIMARY_ARG_KEYS = [
  "command",
  "filePath",
  "path",
  "file_path",
  "url",
  "pattern",
  "query",
  "workdir",
  "description"
] as const

export type ShellOperator = "&&" | "||" | ";" | "|" | "|&" | "&" | "\n"

export interface ShellRedirect {
  readonly fd?: string | undefined
  readonly operator: string
  readonly target: string
  readonly isWrite: boolean
}

export interface ShellHeredoc {
  readonly delimiter: string
  readonly quoted: boolean
  readonly stripTabs: boolean
  readonly body: string
}

export type ShellCommandOrigin =
  | "top-level"
  | "subshell"
  | "substitution"
  | "process-substitution"
  | "heredoc"

export interface ParsedShellCommand {
  /** Trimmed full subcommand text (excluding trailing separator operator). */
  readonly raw: string
  /** Unquoted words of the command (excluding redirections and leading env assignments). */
  readonly argv: ReadonlyArray<string>
  /** Executable command string with redirections & leading env assignments stripped. */
  readonly command: string
  /** Leading `KEY=VALUE` assignments preceding the executable word. */
  readonly envAssignments: ReadonlyArray<string>
  /** Redirections attached to this simple command. */
  readonly redirects: ReadonlyArray<ShellRedirect>
  /** Heredocs attached to this simple command. */
  readonly heredocs: ReadonlyArray<ShellHeredoc>
  /** Syntactic origin of this subcommand. */
  readonly origin: ShellCommandOrigin
  /** Operator that preceded this command in its list/pipeline, if any. */
  readonly precededBy?: ShellOperator | undefined
}

export interface ParsedShellAst {
  readonly raw: string
  readonly commands: ReadonlyArray<ParsedShellCommand>
  readonly isCompound: boolean
  readonly hasSubshell: boolean
  readonly hasSubstitution: boolean
  readonly hasRedirects: boolean
  readonly hasHeredoc: boolean
  readonly hasParseError: boolean
  readonly parseError?: string | undefined
}

export interface SubcommandPermissionResult {
  readonly subcommand: ParsedShellCommand
  readonly decision: PermissionBehavior | "unmatched"
  readonly matchedRule?: PermissionRule | undefined
}

export interface CompoundShellPermissionEvaluation {
  readonly ast: ParsedShellAst
  readonly subcommandResults: ReadonlyArray<SubcommandPermissionResult>
  readonly overallBehavior: PermissionBehavior | "unmatched"
  readonly decisiveRule?: PermissionRule | undefined
  readonly summary: string
}

const MAX_SHELL_PARSE_DEPTH = 16

const SHELL_PREFIX_KEYWORDS = new Set([
  "if",
  "then",
  "elif",
  "else",
  "do",
  "while",
  "until",
  "!",
  "time",
  "coproc"
])

const SHELL_STANDALONE_STRUCTURAL_KEYWORDS = new Set([
  "fi",
  "done",
  "esac",
  "else",
  "then",
  "do",
  "{",
  "}"
])

const BENIGN_WRITE_REDIRECT_TARGETS = new Set([
  "/dev/null",
  "/dev/stdout",
  "/dev/stderr",
  "&1",
  "&2",
  "-"
])

const ENV_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=/

interface MutableShellCommand {
  rawParts: Array<string>
  words: Array<{ readonly raw: string; readonly unquoted: string }>
  redirects: Array<ShellRedirect>
  heredocs: Array<ShellHeredoc>
  origin: ShellCommandOrigin
  precededBy?: ShellOperator | undefined
}

interface PendingHeredoc {
  readonly delimiter: string
  readonly quoted: boolean
  readonly stripTabs: boolean
  readonly targetCmd: MutableShellCommand
}

interface ShellParseState {
  commands: Array<ParsedShellCommand>
  hasSubshell: boolean
  hasSubstitution: boolean
  hasRedirects: boolean
  hasHeredoc: boolean
  hasParseError: boolean
  parseError?: string | undefined
}

function setParseError(state: ShellParseState, message: string): void {
  if (!state.hasParseError) {
    state.hasParseError = true
    state.parseError = message
  }
}

function isWhitespaceChar(ch: string | undefined): boolean {
  return ch === " " || ch === "\t" || ch === "\r"
}

function isWordBoundaryDelimiter(ch: string | undefined): boolean {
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

/**
 * Scan a balanced parenthesized group starting right after the opening `(` at `startIndex`.
 * Respects single quotes, ANSI-C quotes, double quotes, backslash escapes, comments,
 * backticks, and nested parentheses.
 */
function scanBalancedParens(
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

/**
 * Scan a backtick command substitution starting right after the opening `` ` `` at `startIndex`.
 * Applies POSIX backtick unescaping (`\$`, `` \` ``, `\\`) to the returned inner command.
 */
function scanBacktick(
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

/**
 * Scan double-quoted or unquoted-heredoc text for active `$(...)` and `` `...` `` command
 * substitutions and parse them recursively.
 */
function extractSubstitutionsFromExpandableText(
  text: string,
  origin: ShellCommandOrigin,
  state: ShellParseState,
  depth: number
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
        // Arithmetic expansion $(( ... )): scan inside for nested substitutions
        const closeIdx = findClosingDoubleParen(text, i + 3)
        if (closeIdx === -1) {
          setParseError(state, "Unterminated arithmetic expansion $((...))")
          return
        }
        const inner = text.slice(i + 3, closeIdx)
        extractSubstitutionsFromExpandableText(inner, origin, state, depth + 1)
        i = closeIdx + 2
        continue
      }
      const scanned = scanBalancedParens(text, i + 2)
      state.hasSubstitution = true
      if (!scanned.closed) {
        setParseError(state, "Unterminated command substitution $(...)")
        parseShellSegment(scanned.content, origin, state, depth + 1)
        return
      }
      parseShellSegment(scanned.content, origin, state, depth + 1)
      i = scanned.nextIndex
      continue
    }
    if (ch === "`") {
      const scanned = scanBacktick(text, i + 1)
      state.hasSubstitution = true
      if (!scanned.closed) {
        setParseError(state, "Unterminated backtick command substitution")
        parseShellSegment(scanned.content, origin, state, depth + 1)
        return
      }
      parseShellSegment(scanned.content, origin, state, depth + 1)
      i = scanned.nextIndex
      continue
    }
    i += 1
  }
}

function findClosingDoubleParen(src: string, startIndex: number): number {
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
      if (parenDepth === 0 && src[i + 1] === ")") {
        return i
      }
      if (parenDepth > 0) parenDepth -= 1
      i += 1
      continue
    }
    i += 1
  }
  return -1
}

function finalizeSimpleCommand(cmd: MutableShellCommand): ParsedShellCommand | undefined {
  const raw = cmd.rawParts.join("").trim()
  if (raw.length === 0 && cmd.words.length === 0 && cmd.redirects.length === 0) {
    return undefined
  }

  let words = cmd.words.slice()

  // Strip standalone structural closers / delimiters
  while (words.length > 0 && SHELL_STANDALONE_STRUCTURAL_KEYWORDS.has(words[0]!.unquoted)) {
    words.shift()
  }
  // Strip case pattern label (e.g. `foo)` or `*)`)
  if (
    words.length > 0 &&
    words[0]!.raw.endsWith(")") &&
    !words[0]!.raw.startsWith("$(") &&
    !words[0]!.raw.startsWith("(")
  ) {
    words.shift()
  }
  // Strip `for <var> in ...` or `select <var> in ...` header clauses (not executable commands)
  if (
    words.length >= 2 &&
    (words[0]!.unquoted === "for" || words[0]!.unquoted === "select") &&
    /^[A-Za-z_][A-Za-z0-9_]*$/.test(words[1]!.unquoted)
  ) {
    return undefined
  }
  // Strip `case <word> in` header clauses (keeping any commands on the same line after `in`)
  if (words.length >= 2 && words[0]!.unquoted === "case") {
    const inIdx = words.findIndex((w, idx) => idx >= 2 && w.unquoted === "in")
    if (inIdx === -1 || inIdx === words.length - 1) {
      return undefined
    }
    words = words.slice(inIdx + 1)
    if (
      words.length > 0 &&
      words[0]!.raw.endsWith(")") &&
      !words[0]!.raw.startsWith("$(") &&
      !words[0]!.raw.startsWith("(")
    ) {
      words.shift()
    }
  }
  // Strip leading control-flow prefixes (`if`, `then`, `elif`, `do`, `while`, `until`, `!`, `time`)
  while (words.length > 0 && SHELL_PREFIX_KEYWORDS.has(words[0]!.unquoted)) {
    words.shift()
  }
  // Strip trailing standalone `}` if a brace group didn't have a semicolon before `}`
  while (words.length > 0 && words[words.length - 1]!.unquoted === "}") {
    words.pop()
  }

  if (words.length === 0 && cmd.redirects.length === 0 && cmd.heredocs.length === 0) {
    return undefined
  }

  // Separate leading `KEY=VALUE` environment variable assignments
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
      ? execWords.map((w) => w.raw).join(" ")
      : envAssignments.length > 0
        ? envAssignments.join(" ")
        : raw

  return {
    raw,
    argv,
    command,
    envAssignments,
    redirects: cmd.redirects,
    heredocs: cmd.heredocs,
    origin: cmd.origin,
    ...(cmd.precededBy !== undefined ? { precededBy: cmd.precededBy } : {})
  }
}

function createMutableCommand(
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

function parseShellSegment(
  src: string,
  origin: ShellCommandOrigin,
  state: ShellParseState,
  depth: number
): void {
  if (depth > MAX_SHELL_PARSE_DEPTH) {
    setParseError(state, "Maximum shell nesting depth exceeded")
    return
  }

  let i = 0
  let current: MutableShellCommand | undefined
  let nextPrecededBy: ShellOperator | undefined
  let caseDepth = 0
  const pendingHeredocs: Array<PendingHeredoc> = []

  const ensureCmd = (): MutableShellCommand => {
    if (!current) {
      current = createMutableCommand(origin, nextPrecededBy)
      nextPrecededBy = undefined
    }
    return current
  }

  const flushCmd = (): void => {
    if (!current) return
    if (
      current.words.length >= 3 &&
      current.words[0]!.unquoted === "case" &&
      current.words.some((w, idx) => idx >= 2 && w.unquoted === "in")
    ) {
      caseDepth += 1
    }
    const finalized = finalizeSimpleCommand(current)
    if (finalized) {
      state.commands.push(finalized)
    }
    current = undefined
  }

  const readSingleToken = (): {
    readonly raw: string
    readonly unquoted: string
    readonly hadQuotes: boolean
  } => {
    while (i < src.length && isWhitespaceChar(src[i])) {
      i += 1
    }
    let rawTok = ""
    let unquotedTok = ""
    let hadQuotes = false
    while (i < src.length && !isWordBoundaryDelimiter(src[i])) {
      const ch = src[i]!
      if (ch === "\\") {
        if (i + 1 >= src.length) {
          setParseError(state, "Trailing unescaped backslash")
          rawTok += ch
          unquotedTok += ch
          i += 1
          break
        }
        const next = src[i + 1]!
        if (next === "\n") {
          i += 2
          continue
        }
        hadQuotes = true
        rawTok += ch + next
        unquotedTok += next
        i += 2
        continue
      }
      if (ch === "'") {
        hadQuotes = true
        const close = src.indexOf("'", i + 1)
        if (close === -1) {
          setParseError(state, "Unterminated single quote")
          rawTok += src.slice(i)
          unquotedTok += src.slice(i + 1)
          i = src.length
          break
        }
        const inner = src.slice(i + 1, close)
        rawTok += `'${inner}'`
        unquotedTok += inner
        i = close + 1
        continue
      }
      if (ch === "$" && src[i + 1] === "'") {
        hadQuotes = true
        const start = i
        i += 2
        let closedAnsi = false
        let inner = ""
        while (i < src.length) {
          const ach = src[i]!
          if (ach === "\\") {
            const nxt = src[i + 1] ?? ""
            inner += nxt
            i += 2
            continue
          }
          if (ach === "'") {
            i += 1
            closedAnsi = true
            break
          }
          inner += ach
          i += 1
        }
        if (!closedAnsi) {
          setParseError(state, "Unterminated ANSI-C quote")
        }
        rawTok += src.slice(start, i)
        unquotedTok += inner
        continue
      }
      if (ch === '"') {
        hadQuotes = true
        const start = i
        i += 1
        let inner = ""
        let closedDq = false
        while (i < src.length) {
          const dch = src[i]!
          if (dch === "\\") {
            const nxt = src[i + 1]
            if (nxt === undefined) {
              setParseError(state, "Unterminated escape in double quote")
              i += 1
              break
            }
            if (nxt === "\n") {
              i += 2
              continue
            }
            inner += nxt
            i += 2
            continue
          }
          if (dch === "$" && src[i + 1] === "(") {
            if (src[i + 2] === "(") {
              const closeArith = findClosingDoubleParen(src, i + 3)
              if (closeArith === -1) {
                setParseError(state, "Unterminated arithmetic expansion $((...))")
                i = src.length
                break
              }
              const arithInner = src.slice(i + 3, closeArith)
              extractSubstitutionsFromExpandableText(arithInner, "substitution", state, depth + 1)
              inner += src.slice(i, closeArith + 2)
              i = closeArith + 2
              continue
            }
            const scanned = scanBalancedParens(src, i + 2)
            state.hasSubstitution = true
            if (!scanned.closed) {
              setParseError(state, "Unterminated command substitution $(...)")
              parseShellSegment(scanned.content, "substitution", state, depth + 1)
              i = scanned.nextIndex
              break
            }
            parseShellSegment(scanned.content, "substitution", state, depth + 1)
            inner += `$(${scanned.content})`
            i = scanned.nextIndex
            continue
          }
          if (dch === "`") {
            const scanned = scanBacktick(src, i + 1)
            state.hasSubstitution = true
            if (!scanned.closed) {
              setParseError(state, "Unterminated backtick command substitution")
              parseShellSegment(scanned.content, "substitution", state, depth + 1)
              i = scanned.nextIndex
              break
            }
            parseShellSegment(scanned.content, "substitution", state, depth + 1)
            inner += `\`${scanned.raw}\``
            i = scanned.nextIndex
            continue
          }
          if (dch === '"') {
            i += 1
            closedDq = true
            break
          }
          inner += dch
          i += 1
        }
        if (!closedDq) {
          setParseError(state, "Unterminated double quote")
        }
        rawTok += src.slice(start, i)
        unquotedTok += inner
        continue
      }
      if (ch === "$" && src[i + 1] === "(") {
        if (src[i + 2] === "(") {
          const closeArith = findClosingDoubleParen(src, i + 3)
          if (closeArith === -1) {
            setParseError(state, "Unterminated arithmetic expansion $((...))")
            rawTok += src.slice(i)
            unquotedTok += src.slice(i)
            i = src.length
            break
          }
          const arithInner = src.slice(i + 3, closeArith)
          extractSubstitutionsFromExpandableText(arithInner, "substitution", state, depth + 1)
          const slice = src.slice(i, closeArith + 2)
          rawTok += slice
          unquotedTok += slice
          i = closeArith + 2
          continue
        }
        const scanned = scanBalancedParens(src, i + 2)
        state.hasSubstitution = true
        if (!scanned.closed) {
          setParseError(state, "Unterminated command substitution $(...)")
          parseShellSegment(scanned.content, "substitution", state, depth + 1)
          rawTok += src.slice(i)
          unquotedTok += src.slice(i)
          i = scanned.nextIndex
          break
        }
        parseShellSegment(scanned.content, "substitution", state, depth + 1)
        const slice = `$(${scanned.content})`
        rawTok += slice
        unquotedTok += slice
        i = scanned.nextIndex
        continue
      }
      if (ch === "`") {
        const scanned = scanBacktick(src, i + 1)
        state.hasSubstitution = true
        if (!scanned.closed) {
          setParseError(state, "Unterminated backtick command substitution")
          parseShellSegment(scanned.content, "substitution", state, depth + 1)
          rawTok += src.slice(i)
          unquotedTok += src.slice(i)
          i = scanned.nextIndex
          break
        }
        parseShellSegment(scanned.content, "substitution", state, depth + 1)
        const slice = `\`${scanned.raw}\``
        rawTok += slice
        unquotedTok += slice
        i = scanned.nextIndex
        continue
      }
      rawTok += ch
      unquotedTok += ch
      i += 1
    }
    return { raw: rawTok, unquoted: unquotedTok, hadQuotes }
  }

  const consumePendingHeredocs = (): void => {
    while (pendingHeredocs.length > 0) {
      const hd = pendingHeredocs.shift()!
      const bodyLines: Array<string> = []
      let closed = false
      while (i < src.length) {
        const nlIdx = src.indexOf("\n", i)
        const lineEnd = nlIdx === -1 ? src.length : nlIdx
        const rawLine = src.slice(i, lineEnd).replace(/\r$/, "")
        i = nlIdx === -1 ? src.length : nlIdx + 1
        const cmpLine = hd.stripTabs ? rawLine.replace(/^\t+/, "") : rawLine
        if (cmpLine === hd.delimiter) {
          closed = true
          break
        }
        bodyLines.push(rawLine)
      }
      if (!closed) {
        setParseError(state, `Unterminated heredoc <<${hd.delimiter}`)
      }
      const body = bodyLines.join("\n")
      hd.targetCmd.heredocs.push({
        delimiter: hd.delimiter,
        quoted: hd.quoted,
        stripTabs: hd.stripTabs,
        body
      })
      if (!hd.quoted && body.length > 0) {
        extractSubstitutionsFromExpandableText(body, "heredoc", state, depth + 1)
      }
    }
  }

  while (i < src.length) {
    const ch = src[i]!

    // Horizontal whitespace
    if (isWhitespaceChar(ch)) {
      if (current && current.rawParts.length > 0) {
        current.rawParts.push(" ")
      }
      i += 1
      continue
    }

    // Backslash-newline line continuation outside quotes
    if (ch === "\\" && src[i + 1] === "\n") {
      i += 2
      continue
    }
    if (ch === "\\" && src[i + 1] === "\r" && src[i + 2] === "\n") {
      i += 3
      continue
    }

    // Newline terminates current command and consumes any queued heredoc bodies
    if (ch === "\n") {
      flushCmd()
      i += 1
      if (pendingHeredocs.length > 0) {
        consumePendingHeredocs()
      }
      nextPrecededBy = "\n"
      continue
    }

    // Shell comment at word boundary
    if (ch === "#") {
      const nl = src.indexOf("\n", i)
      i = nl === -1 ? src.length : nl
      continue
    }

    // Process substitution `<(` or `>(`
    if ((ch === "<" || ch === ">") && src[i + 1] === "(") {
      const cmd = ensureCmd()
      const scanned = scanBalancedParens(src, i + 2)
      state.hasSubstitution = true
      if (!scanned.closed) {
        setParseError(state, `Unterminated process substitution ${ch}(...)`)
        parseShellSegment(scanned.content, "process-substitution", state, depth + 1)
        const tok = `${ch}(${scanned.content}`
        cmd.rawParts.push(tok)
        cmd.words.push({ raw: tok, unquoted: tok })
        i = scanned.nextIndex
        break
      }
      parseShellSegment(scanned.content, "process-substitution", state, depth + 1)
      const tok = `${ch}(${scanned.content})`
      cmd.rawParts.push(tok)
      cmd.words.push({ raw: tok, unquoted: tok })
      i = scanned.nextIndex
      continue
    }

    // Subshell `(...)` or arithmetic command `((...))`
    if (ch === "(") {
      if (src[i + 1] === "(") {
        const closeArith = findClosingDoubleParen(src, i + 2)
        if (closeArith === -1) {
          setParseError(state, "Unterminated arithmetic command ((...))")
          break
        }
        const arithInner = src.slice(i + 2, closeArith)
        extractSubstitutionsFromExpandableText(arithInner, "substitution", state, depth + 1)
        const cmd = ensureCmd()
        const tok = src.slice(i, closeArith + 2)
        cmd.rawParts.push(tok)
        cmd.words.push({ raw: tok, unquoted: tok })
        i = closeArith + 2
        continue
      }
      // Subshell at command boundary
      flushCmd()
      const scanned = scanBalancedParens(src, i + 1)
      state.hasSubshell = true
      if (!scanned.closed) {
        setParseError(state, "Unterminated subshell (...)")
        parseShellSegment(scanned.content, "subshell", state, depth + 1)
        i = scanned.nextIndex
        break
      }
      parseShellSegment(scanned.content, "subshell", state, depth + 1)
      i = scanned.nextIndex
      continue
    }

    if (ch === ")") {
      const inCaseHeader =
        current !== undefined &&
        current.words.length >= 3 &&
        current.words[0]!.unquoted === "case" &&
        current.words.some((w, idx) => idx >= 2 && w.unquoted === "in")
      if (inCaseHeader) {
        caseDepth += 1
        current = undefined
        i += 1
        continue
      }
      if (caseDepth > 0) {
        // Closing `)` of a `case` branch pattern (e.g. `a)` or `foo|bar)`)
        current = undefined
        i += 1
        continue
      }
      setParseError(state, "Unexpected closing parenthesis ')'")
      i += 1
      continue
    }

    // Compound operators: `&&`, `||`, `|&`, `;;&`, `;;`, `;&`, `;`, `|`, `&`
    if (ch === "&" && src[i + 1] === "&") {
      flushCmd()
      nextPrecededBy = "&&"
      i += 2
      continue
    }
    if (ch === "|" && src[i + 1] === "|") {
      flushCmd()
      nextPrecededBy = "||"
      i += 2
      continue
    }
    if (ch === "|" && src[i + 1] === "&") {
      flushCmd()
      nextPrecededBy = "|&"
      i += 2
      continue
    }
    if (ch === ";") {
      flushCmd()
      if (src[i + 1] === ";" && src[i + 2] === "&") {
        i += 3
      } else if (src[i + 1] === ";" || src[i + 1] === "&") {
        i += 2
      } else {
        i += 1
      }
      nextPrecededBy = ";"
      continue
    }
    if (ch === "|") {
      flushCmd()
      nextPrecededBy = "|"
      i += 1
      continue
    }
    // `&>` and `&>>` are redirects, NOT background `&`
    if (ch === "&" && src[i + 1] !== ">") {
      flushCmd()
      nextPrecededBy = "&"
      i += 1
      continue
    }

    // Check for redirect / heredoc (with optional leading fd digits like `2>`, `2>&1`, `1>>`)
    const fdMatch = /^(\d+)(<<-|<<<|<<|>>|>\||<>|>&|<&|>|<)/.exec(src.slice(i))
    const bareRedirMatch =
      !fdMatch ? /^(<<-|<<<|<<|&>>|&>|>>|>\||<>|>&|<&|>|<)/.exec(src.slice(i)) : null
    if (fdMatch || bareRedirMatch) {
      const cmd = ensureCmd()
      const fd = fdMatch ? fdMatch[1] : undefined
      const op = fdMatch ? fdMatch[2]! : bareRedirMatch![1]!
      const opLen = (fd?.length ?? 0) + op.length
      i += opLen

      if (op === "<<" || op === "<<-") {
        const delimTok = readSingleToken()
        const delimiter = delimTok.unquoted
        if (delimiter.length === 0) {
          setParseError(state, `Missing heredoc delimiter after ${op}`)
        } else {
          state.hasHeredoc = true
          pendingHeredocs.push({
            delimiter,
            quoted: delimTok.hadQuotes,
            stripTabs: op === "<<-",
            targetCmd: cmd
          })
        }
        cmd.rawParts.push(`${fd ?? ""}${op}${delimTok.raw}`)
        continue
      }

      const targetTok = readSingleToken()
      const target = targetTok.unquoted
      if (target.length === 0) {
        setParseError(state, `Missing redirect target after ${fd ?? ""}${op}`)
      }
      const isFdDup =
        (op === ">&" || op === "<&") &&
        (target === "-" || /^\d+$/.test(target))
      const isWrite =
        !isFdDup &&
        (op === ">" ||
          op === ">>" ||
          op === ">|" ||
          op === "<>" ||
          op === "&>" ||
          op === "&>>" ||
          op === ">&")
      state.hasRedirects = true
      cmd.redirects.push({
        ...(fd !== undefined ? { fd } : {}),
        operator: op,
        target,
        isWrite
      })
      cmd.rawParts.push(`${fd ?? ""}${op}${targetTok.raw.length > 0 ? ` ${targetTok.raw}` : ""}`)
      continue
    }

    // Standalone `{` / `}` command-group delimiters
    if (ch === "{" && isWordBoundaryDelimiter(src[i + 1]) && (!current || current.words.length === 0)) {
      i += 1
      continue
    }
    if (ch === "}" && isWordBoundaryDelimiter(src[i + 1]) && (!current || current.words.length === 0)) {
      flushCmd()
      i += 1
      continue
    }

    // Regular word (may contain quotes, escapes, `$()`, backticks, `arr=(...)`)
    const cmd = ensureCmd()
    const token = readSingleToken()
    // Handle bash array assignment `VAR=(elem1 elem2)` cleanly
    if (token.raw.endsWith("=") && src[i] === "(") {
      const scanned = scanBalancedParens(src, i + 1)
      if (!scanned.closed) {
        setParseError(state, "Unterminated array literal (...)")
      }
      extractSubstitutionsFromExpandableText(scanned.content, "substitution", state, depth + 1)
      const fullRaw = `${token.raw}(${scanned.content})`
      const fullUnquoted = `${token.unquoted}(${scanned.content})`
      cmd.rawParts.push(fullRaw)
      cmd.words.push({ raw: fullRaw, unquoted: fullUnquoted })
      i = scanned.nextIndex
      continue
    }
    if (token.raw.length > 0) {
      if (token.unquoted === "esac" && caseDepth > 0 && (!current || current.words.length === 0)) {
        caseDepth -= 1
      }
      cmd.rawParts.push(token.raw)
      cmd.words.push({ raw: token.raw, unquoted: token.unquoted })
    } else {
      // Safety advance to prevent any possible infinite loop on unexpected chars
      i += 1
    }
  }

  flushCmd()
  if (pendingHeredocs.length > 0) {
    consumePendingHeredocs()
  }
}

/**
 * Lex and parse a shell command string into its component subcommands across
 * `&&`, `||`, `;`, `|`, `|&`, `&`, newlines, subshells `(...)`, command substitutions
 * `$(...)` / `` `...` ``, process substitutions `<(...)` / `>(...)`, redirections, and heredocs.
 *
 * Unterminated quotes, subshells, substitutions, or heredocs set `hasParseError: true`
 * so permission evaluation can fail closed.
 */
export function parseShellCommandAst(command: string): ParsedShellAst {
  const state: ShellParseState = {
    commands: [],
    hasSubshell: false,
    hasSubstitution: false,
    hasRedirects: false,
    hasHeredoc: false,
    hasParseError: false
  }
  parseShellSegment(command, "top-level", state, 0)
  const isCompound =
    state.commands.length > 1 ||
    state.hasSubshell ||
    state.hasSubstitution ||
    state.commands.some((c) => c.origin !== "top-level")
  return {
    raw: command,
    commands: state.commands,
    isCompound,
    hasSubshell: state.hasSubshell,
    hasSubstitution: state.hasSubstitution,
    hasRedirects: state.hasRedirects,
    hasHeredoc: state.hasHeredoc,
    hasParseError: state.hasParseError,
    ...(state.parseError !== undefined ? { parseError: state.parseError } : {})
  }
}

/**
 * Convenience helper returning the flat list of parsed subcommands from a shell command string.
 */
export function splitShellCommands(command: string): ReadonlyArray<ParsedShellCommand> {
  return parseShellCommandAst(command).commands
}

function isUnsafeWriteRedirect(redirect: ShellRedirect): boolean {
  if (!redirect.isWrite) return false
  return !BENIGN_WRITE_REDIRECT_TARGETS.has(redirect.target)
}

function extractEffectiveRulePattern(
  rule: PermissionRule,
  toolName: string
): { readonly matchedTool: boolean; readonly effectivePattern?: string | undefined } {
  if (!matchGlobOrExact(rule.toolName, toolName)) {
    return { matchedTool: false }
  }
  const rawPattern = rule.pattern?.trim()
  if (rawPattern === undefined || rawPattern.length === 0) {
    return { matchedTool: true, effectivePattern: undefined }
  }
  let effectivePattern = rawPattern
  const colonIdx = rawPattern.indexOf(":")
  if (colonIdx > 0) {
    const prefix = rawPattern.slice(0, colonIdx)
    const rest = rawPattern.slice(colonIdx + 1).trim()
    if (
      rest.length > 0 &&
      /^[a-zA-Z0-9_*?-]+$/.test(prefix) &&
      !URL_SCHEME_PREFIXES.has(prefix.toLowerCase())
    ) {
      if (!matchGlobOrExact(prefix, toolName)) {
        return { matchedTool: false }
      }
      effectivePattern = rest
    }
  }
  return { matchedTool: true, effectivePattern }
}

function matchSubcommandAgainstPattern(
  sub: ParsedShellCommand,
  pattern: string,
  behavior: PermissionBehavior
): boolean {
  if (pattern === "*") return true

  // Unwrap `command=<glob>` parameter prefix if present
  let effectivePat = pattern
  const paramMatch = /^command=(.+)$/.exec(pattern)
  if (paramMatch) {
    effectivePat = paramMatch[1]!.trim()
  }

  const withEnvCommand =
    sub.envAssignments.length > 0
      ? `${sub.envAssignments.join(" ")} ${sub.command}`.trim()
      : sub.command

  if (behavior === "allow") {
    // Fail closed on unsafe file-write redirections unless the allow pattern explicitly includes `>`
    const hasUnsafeWrite = sub.redirects.some(isUnsafeWriteRedirect)
    if (hasUnsafeWrite && !effectivePat.includes(">")) {
      return false
    }
    // For allow rules, env assignments MUST be visible to the pattern so `LD_PRELOAD=x git status`
    // cannot slip past `allow: bash:git *`.
    if (sub.envAssignments.length > 0) {
      return matchGlobOrExact(effectivePat, sub.raw) || matchGlobOrExact(effectivePat, withEnvCommand)
    }
    return matchGlobOrExact(effectivePat, sub.raw) || matchGlobOrExact(effectivePat, sub.command)
  }

  // For deny/ask rules, match defensively against raw, env-prefixed, and env-stripped command forms
  // so `FOO=1 rm -rf /` is still caught by `deny: bash:rm -rf *`.
  return (
    matchGlobOrExact(effectivePat, sub.raw) ||
    matchGlobOrExact(effectivePat, withEnvCommand) ||
    matchGlobOrExact(effectivePat, sub.command)
  )
}

function extractBashCommandFromRequest(
  toolName: string,
  inputObj: Record<string, unknown> | undefined,
  rawArgs: string | undefined
): string | undefined {
  if (toolName.toLowerCase() !== "bash") return undefined
  if (inputObj && typeof inputObj["command"] === "string") {
    return inputObj["command"]
  }
  if (!inputObj && typeof rawArgs === "string" && rawArgs.trim().length > 0) {
    const trimmed = rawArgs.trim()
    if (!trimmed.startsWith("{")) {
      return trimmed
    }
  }
  return undefined
}

/**
 * Evaluate permission rules against every subcommand of a (possibly compound) shell command.
 *
 * Security invariants:
 * - Explicit `deny` on ANY subcommand immediately returns `deny`.
 * - Explicit `ask` on ANY subcommand returns `ask` (unless another subcommand is `deny`).
 * - Returning `allow` requires **every** subcommand to match an `allow` rule AND zero parse errors.
 * - Unterminated quotes, subshells, command substitutions, or heredocs fail closed (`unmatched`
 *   for allow rules, while still checking deny/ask rules against any parsed fragments or raw text).
 */
export function evaluateShellCommandRules(
  command: string,
  rules: ReadonlyArray<PermissionRule>,
  toolName = "bash"
): CompoundShellPermissionEvaluation {
  const ast = parseShellCommandAst(command)
  const sortedRules = [...rules].sort(
    (a, b) => PERMISSION_SOURCE_PRECEDENCE[a.source] - PERMISSION_SOURCE_PRECEDENCE[b.source]
  )

  const applicableRules: Array<{
    readonly rule: PermissionRule
    readonly effectivePattern: string | undefined
  }> = []
  for (const rule of sortedRules) {
    const extracted = extractEffectiveRulePattern(rule, toolName)
    if (!extracted.matchedTool) continue
    // Skip non-`command` paramKey rules (e.g. `workdir=...`) from command-text matching
    if (
      extracted.effectivePattern !== undefined &&
      /^([a-zA-Z_][a-zA-Z0-9_]*)=(.+)$/.test(extracted.effectivePattern) &&
      !extracted.effectivePattern.startsWith("command=")
    ) {
      continue
    }
    applicableRules.push({ rule, effectivePattern: extracted.effectivePattern })
  }

  // Blanket tool rules (no pattern or `*`) apply directly to every subcommand
  const evaluateSubcommand = (sub: ParsedShellCommand): SubcommandPermissionResult => {
    const matchesRule = (entry: {
      readonly rule: PermissionRule
      readonly effectivePattern: string | undefined
    }): boolean => {
      if (entry.effectivePattern === undefined || entry.effectivePattern === "*") {
        return true
      }
      return matchSubcommandAgainstPattern(sub, entry.effectivePattern, entry.rule.behavior)
    }

    const denyMatch = applicableRules.find((e) => e.rule.behavior === "deny" && matchesRule(e))
    if (denyMatch) {
      return { subcommand: sub, decision: "deny", matchedRule: denyMatch.rule }
    }
    const askMatch = applicableRules.find((e) => e.rule.behavior === "ask" && matchesRule(e))
    if (askMatch) {
      return { subcommand: sub, decision: "ask", matchedRule: askMatch.rule }
    }
    if (!ast.hasParseError) {
      const allowMatch = applicableRules.find((e) => e.rule.behavior === "allow" && matchesRule(e))
      if (allowMatch) {
        return { subcommand: sub, decision: "allow", matchedRule: allowMatch.rule }
      }
    }
    return { subcommand: sub, decision: "unmatched" }
  }

  const subcommandResults = ast.commands.map(evaluateSubcommand)

  // Defensive raw-command check for deny/ask rules even if parse failed or yielded 0 commands
  const rawDeny = applicableRules.find((e) => {
    if (e.rule.behavior !== "deny") return false
    if (e.effectivePattern === undefined || e.effectivePattern === "*") return true
    const pat = e.effectivePattern.startsWith("command=")
      ? e.effectivePattern.slice("command=".length).trim()
      : e.effectivePattern
    return matchGlobOrExact(pat, command.trim())
  })
  const subDeny = subcommandResults
    .filter((r) => r.decision === "deny" && r.matchedRule !== undefined)
    .sort(
      (a, b) =>
        PERMISSION_SOURCE_PRECEDENCE[a.matchedRule!.source] -
        PERMISSION_SOURCE_PRECEDENCE[b.matchedRule!.source]
    )[0]

  if (subDeny || rawDeny) {
    const winner =
      subDeny && rawDeny
        ? PERMISSION_SOURCE_PRECEDENCE[subDeny.matchedRule!.source] <=
          PERMISSION_SOURCE_PRECEDENCE[rawDeny.rule.source]
          ? subDeny.matchedRule!
          : rawDeny.rule
        : (subDeny?.matchedRule ?? rawDeny!.rule)
    return {
      ast,
      subcommandResults,
      overallBehavior: "deny",
      decisiveRule: winner,
      summary: subDeny
        ? `Subcommand denied by rule (${winner.source}): ${subDeny.subcommand.command}`
        : `Command denied by rule (${winner.source})`
    }
  }

  const rawAsk = applicableRules.find((e) => {
    if (e.rule.behavior !== "ask") return false
    if (e.effectivePattern === undefined || e.effectivePattern === "*") return true
    const pat = e.effectivePattern.startsWith("command=")
      ? e.effectivePattern.slice("command=".length).trim()
      : e.effectivePattern
    return matchGlobOrExact(pat, command.trim())
  })
  const subAsk = subcommandResults
    .filter((r) => r.decision === "ask" && r.matchedRule !== undefined)
    .sort(
      (a, b) =>
        PERMISSION_SOURCE_PRECEDENCE[a.matchedRule!.source] -
        PERMISSION_SOURCE_PRECEDENCE[b.matchedRule!.source]
    )[0]

  if (subAsk || rawAsk) {
    const winner =
      subAsk && rawAsk
        ? PERMISSION_SOURCE_PRECEDENCE[subAsk.matchedRule!.source] <=
          PERMISSION_SOURCE_PRECEDENCE[rawAsk.rule.source]
          ? subAsk.matchedRule!
          : rawAsk.rule
        : (subAsk?.matchedRule ?? rawAsk!.rule)
    return {
      ast,
      subcommandResults,
      overallBehavior: "ask",
      decisiveRule: winner,
      summary: subAsk
        ? `Subcommand requires approval (${winner.source}): ${subAsk.subcommand.command}`
        : `Command requires approval (${winner.source})`
    }
  }

  // Blanket allow rule (no pattern or `*`) still applies unless there's a parse error?
  // Wait: blanket `allow` on tool `bash` with no pattern allows any bash command (user explicitly allowed all bash).
  const blanketAllow = applicableRules.find(
    (e) =>
      e.rule.behavior === "allow" &&
      (e.effectivePattern === undefined || e.effectivePattern === "*")
  )
  if (blanketAllow) {
    return {
      ast,
      subcommandResults,
      overallBehavior: "allow",
      decisiveRule: blanketAllow.rule,
      summary: `Allowed by blanket ${toolName} rule (${blanketAllow.rule.source})`
    }
  }

  if (ast.hasParseError) {
    return {
      ast,
      subcommandResults,
      overallBehavior: "unmatched",
      summary: `Shell parse error (fail-closed): ${ast.parseError ?? "malformed syntax"}`
    }
  }

  if (
    subcommandResults.length > 0 &&
    subcommandResults.every((r) => r.decision === "allow")
  ) {
    const decisiveRule = subcommandResults[0]!.matchedRule
    return {
      ast,
      subcommandResults,
      overallBehavior: "allow",
      ...(decisiveRule !== undefined ? { decisiveRule } : {}),
      summary:
        subcommandResults.length === 1
          ? `Allowed subcommand: ${subcommandResults[0]!.subcommand.command}`
          : `All ${subcommandResults.length} subcommands matched allow rules: ${subcommandResults.map((r) => r.subcommand.command).join("; ")}`
    }
  }

  const unmatchedCmds = subcommandResults
    .filter((r) => r.decision === "unmatched")
    .map((r) => r.subcommand.command)
  return {
    ast,
    subcommandResults,
    overallBehavior: "unmatched",
    summary:
      unmatchedCmds.length > 0
        ? `Unmatched subcommand(s): ${unmatchedCmds.join("; ")}`
        : "No rule matched command"
  }
}

export function normalizePermissionMode(raw: string): PermissionMode | undefined {
  const lower = raw.trim().toLowerCase()
  switch (lower) {
    case "ask":
    case "manual":
      return "manual"
    case "acceptedits":
    case "accept-edits":
    case "accept_edits":
      return "acceptEdits"
    case "plan":
      return "plan"
    case "dontask":
    case "dont-ask":
    case "dont_ask":
      return "dontAsk"
    case "auto":
      return "auto"
    case "bypasspermissions":
    case "bypass-permissions":
    case "bypass_permissions":
      return "bypassPermissions"
    default:
      return undefined
  }
}

function globToRegExp(pattern: string): RegExp {
  let out = "^"
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]!
    if (ch === "*") {
      out += "[\\s\\S]*"
    } else if (ch === "?") {
      out += "."
    } else if (/[.+^${}()|[\]\\]/.test(ch)) {
      out += `\\${ch}`
    } else {
      out += ch
    }
  }
  out += "$"
  return new RegExp(out)
}

function matchGlobOrExact(pattern: string, value: string): boolean {
  if (pattern === "*") return true
  if (pattern.includes("*") || pattern.includes("?")) {
    return globToRegExp(pattern).test(value)
  }
  return value === pattern
}

function extractParsedInputRecord(
  input: unknown,
  rawArgs?: string
): Record<string, unknown> | undefined {
  if (typeof input === "object" && input !== null && !Array.isArray(input)) {
    return input as Record<string, unknown>
  }
  if (typeof rawArgs === "string" && rawArgs.trim().length > 0) {
    try {
      const parsed: unknown = JSON.parse(rawArgs)
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      // Raw non-JSON string; handled via rawArgs fallback
    }
  }
  return undefined
}

function extractMatchCandidates(
  inputObj: Record<string, unknown> | undefined,
  rawArgs: string | undefined,
  input: unknown
): ReadonlyArray<string> {
  const candidates: Array<string> = []
  const seen = new Set<string>()
  const push = (val: string): void => {
    const trimmed = val.trim()
    if (trimmed.length > 0 && !seen.has(trimmed)) {
      seen.add(trimmed)
      candidates.push(trimmed)
    }
  }

  if (inputObj) {
    for (const key of PRIMARY_ARG_KEYS) {
      const val = inputObj[key]
      if (typeof val === "string") {
        push(val)
      }
    }
  }
  if (typeof rawArgs === "string") {
    push(rawArgs)
  } else if (input !== undefined) {
    try {
      push(typeof input === "string" ? input : JSON.stringify(input))
    } catch {
      // Ignore unserializable input
    }
  }
  return candidates
}

/**
 * Returns true if `rule` denies a tool unconditionally (no argument-scoped `pattern`),
 * meaning the tool schema itself can be stripped from the model's wire tool pool.
 */
export function isBlanketDenyRule(rule: PermissionRule): boolean {
  if (rule.behavior !== "deny") return false
  const pat = rule.pattern?.trim()
  return pat === undefined || pat.length === 0 || pat === "*"
}

/**
 * Compute the set of tool names unconditionally denied by blanket `deny` rules.
 */
export function extractBlanketDeniedToolNames(
  toolNames: ReadonlyArray<string>,
  rules: ReadonlyArray<PermissionRule>
): ReadonlySet<string> {
  const blanketRules = rules.filter(isBlanketDenyRule)
  if (blanketRules.length === 0) return new Set()
  const denied = new Set<string>()
  for (const name of toolNames) {
    if (blanketRules.some((rule) => matchGlobOrExact(rule.toolName, name))) {
      denied.add(name)
    }
  }
  return denied
}

/**
 * Match a `PermissionRule` against a tool name and optional raw/parsed tool arguments.
 *
 * Supports:
 * - Tool name wildcards (`*`, `mcp__prod__*`, `?`) and exact tool name matches.
 * - Optional `<tool>:<argPattern>` prefix inside `rule.pattern` (e.g. `bash:git *`).
 * - Parameter-key matching (`command=git status*`, `filePath=src/*`).
 * - Exact match, prefix glob (`git status*`), and wildcard glob (`*`, `?`) against
 *   extracted primary args (`command`, `filePath`, `path`, `url`, `pattern`, `query`)
 *   or serialized `rawArgs`.
 */
export function ruleMatches(
  rule: PermissionRule,
  target: string | Pick<PermissionRequest, "toolName" | "rawArgs" | "input">
): boolean {
  const req =
    typeof target === "string" ? { toolName: target, rawArgs: undefined, input: undefined } : target

  if (!matchGlobOrExact(rule.toolName, req.toolName)) {
    return false
  }

  const rawPattern = rule.pattern?.trim()
  if (rawPattern === undefined || rawPattern.length === 0) {
    return true
  }

  let effectivePattern = rawPattern
  const colonIdx = rawPattern.indexOf(":")
  if (colonIdx > 0) {
    const prefix = rawPattern.slice(0, colonIdx)
    const rest = rawPattern.slice(colonIdx + 1).trim()
    if (
      rest.length > 0 &&
      /^[a-zA-Z0-9_*?-]+$/.test(prefix) &&
      !URL_SCHEME_PREFIXES.has(prefix.toLowerCase())
    ) {
      if (!matchGlobOrExact(prefix, req.toolName)) {
        return false
      }
      effectivePattern = rest
    }
  }

  if (effectivePattern === "*") {
    return true
  }

  const inputObj = extractParsedInputRecord(req.input, req.rawArgs)

  // Support explicit `paramKey=globPattern` parameter matching
  const paramMatch = /^([a-zA-Z_][a-zA-Z0-9_]*)=(.+)$/.exec(effectivePattern)
  const isNonCommandParamMatch = Boolean(paramMatch && paramMatch[1] !== "command")
  if (paramMatch && inputObj && isNonCommandParamMatch) {
    const key = paramMatch[1]!
    const valuePat = paramMatch[2]!.trim()
    if (key in inputObj && inputObj[key] !== undefined) {
      const actualVal =
        typeof inputObj[key] === "string" ? inputObj[key] : String(inputObj[key])
      if (matchGlobOrExact(valuePat, actualVal.trim())) {
        return true
      }
    }
    return false
  }

  // Compound-command AST matching for `bash` tool invocations:
  // - `allow` rules require EVERY parsed subcommand to match AND zero parse errors.
  // - `deny` / `ask` rules match if ANY subcommand (or the raw command) matches.
  const bashCommand = extractBashCommandFromRequest(req.toolName, inputObj, req.rawArgs)
  if (bashCommand !== undefined) {
    const ast = parseShellCommandAst(bashCommand)
    if (rule.behavior === "allow") {
      if (ast.hasParseError || ast.commands.length === 0) {
        return false
      }
      return ast.commands.every((sub) =>
        matchSubcommandAgainstPattern(sub, effectivePattern, "allow")
      )
    }
    if (
      ast.commands.some((sub) =>
        matchSubcommandAgainstPattern(sub, effectivePattern, rule.behavior)
      )
    ) {
      return true
    }
    const rawPat = effectivePattern.startsWith("command=")
      ? effectivePattern.slice("command=".length).trim()
      : effectivePattern
    return matchGlobOrExact(rawPat, bashCommand.trim())
  }

  if (paramMatch && inputObj) {
    const key = paramMatch[1]!
    const valuePat = paramMatch[2]!.trim()
    if (key in inputObj && inputObj[key] !== undefined) {
      const actualVal =
        typeof inputObj[key] === "string" ? inputObj[key] : String(inputObj[key])
      if (matchGlobOrExact(valuePat, actualVal.trim())) {
        return true
      }
    }
  }

  const candidates = extractMatchCandidates(inputObj, req.rawArgs, req.input)
  if (candidates.length === 0) {
    return false
  }

  for (const candidate of candidates) {
    if (matchGlobOrExact(effectivePattern, candidate)) {
      return true
    }
  }
  return false
}

/**
 * Evaluate permission rules and mode with fail-closed, bypass-immune precedence:
 * 1. Explicit deny rule (cannot be bypassed by mode or hooks).
 * 2. Explicit ask rule (cannot be silently bypassed by `bypassPermissions`).
 * 3. Explicit allow rule (for compound `bash` commands, EVERY subcommand must match an allow rule).
 * 4. Mode policy (`bypassPermissions`, `auto`, `plan`, `acceptEdits`, `dontAsk`, `manual`).
 */
export function evaluatePermission(request: PermissionRequest): PermissionDecision {
  const inputObj = extractParsedInputRecord(request.input, request.rawArgs)
  const bashCommand = extractBashCommandFromRequest(request.toolName, inputObj, request.rawArgs)
  const compoundEval =
    bashCommand !== undefined
      ? evaluateShellCommandRules(bashCommand, request.rules, request.toolName)
      : undefined

  const matching = request.rules
    .filter((rule) => ruleMatches(rule, request))
    .sort(
      (a, b) => PERMISSION_SOURCE_PRECEDENCE[a.source] - PERMISSION_SOURCE_PRECEDENCE[b.source]
    )

  const matchingDeny = matching.find((rule) => rule.behavior === "deny")
  const compoundDeny =
    compoundEval?.overallBehavior === "deny" ? compoundEval.decisiveRule : undefined
  const denyRule =
    matchingDeny && compoundDeny
      ? PERMISSION_SOURCE_PRECEDENCE[matchingDeny.source] <=
        PERMISSION_SOURCE_PRECEDENCE[compoundDeny.source]
        ? matchingDeny
        : compoundDeny
      : (matchingDeny ?? compoundDeny)

  if (denyRule !== undefined) {
    return {
      behavior: "deny",
      reason: PermissionDecisionReason.cases.Rule.make({ rule: denyRule })
    }
  }

  if (request.dangerouslyDisableSandbox === true) {
    if (request.mode === "plan" || request.mode === "dontAsk") {
      return {
        behavior: "deny",
        reason: PermissionDecisionReason.cases.SandboxOverride.make({
          detail: "dangerouslyDisableSandbox denied in read-only or non-interactive mode"
        })
      }
    }
    return {
      behavior: "ask",
      reason: PermissionDecisionReason.cases.SandboxOverride.make({
        detail: "dangerouslyDisableSandbox requires explicit user approval"
      })
    }
  }

  const matchingAsk = matching.find((rule) => rule.behavior === "ask")
  const compoundAsk =
    compoundEval?.overallBehavior === "ask" ? compoundEval.decisiveRule : undefined
  const askRule =
    matchingAsk && compoundAsk
      ? PERMISSION_SOURCE_PRECEDENCE[matchingAsk.source] <=
        PERMISSION_SOURCE_PRECEDENCE[compoundAsk.source]
        ? matchingAsk
        : compoundAsk
      : (matchingAsk ?? compoundAsk)

  if (askRule !== undefined) {
    return {
      behavior: "ask",
      reason: PermissionDecisionReason.cases.Rule.make({ rule: askRule })
    }
  }

  if (compoundEval?.overallBehavior === "allow") {
    if (compoundEval.subcommandResults.length > 1) {
      return {
        behavior: "allow",
        reason: PermissionDecisionReason.cases.SubcommandResults.make({
          summary: compoundEval.summary
        })
      }
    }
    if (compoundEval.decisiveRule !== undefined) {
      return {
        behavior: "allow",
        reason: PermissionDecisionReason.cases.Rule.make({ rule: compoundEval.decisiveRule })
      }
    }
  }

  const allowRule = matching.find((rule) => rule.behavior === "allow")
  if (allowRule !== undefined) {
    return {
      behavior: "allow",
      reason: PermissionDecisionReason.cases.Rule.make({ rule: allowRule })
    }
  }

  switch (request.mode) {
    case "bypassPermissions":
      return {
        behavior: "allow",
        reason: PermissionDecisionReason.cases.Mode.make({ mode: request.mode })
      }
    case "auto":
      return {
        behavior: "allow",
        reason: PermissionDecisionReason.cases.Mode.make({ mode: request.mode })
      }
    case "plan":
      return {
        behavior: request.isReadOnly ? "allow" : "deny",
        reason: PermissionDecisionReason.cases.Mode.make({ mode: request.mode })
      }
    case "acceptEdits":
      return {
        behavior: request.isReadOnly || request.isFileEdit ? "allow" : "ask",
        reason: PermissionDecisionReason.cases.Mode.make({ mode: request.mode })
      }
    case "dontAsk":
      return {
        behavior: request.isReadOnly ? "allow" : "deny",
        reason: PermissionDecisionReason.cases.Mode.make({ mode: request.mode })
      }
    case "manual":
      return {
        behavior: request.isReadOnly ? "allow" : "ask",
        reason: PermissionDecisionReason.cases.Mode.make({ mode: request.mode })
      }
  }
}
