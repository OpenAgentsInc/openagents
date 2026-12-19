/**
 * Layer 4 — Permission modes, closed decision-reason union, and bypass-immune rule arbitration.
 *
 * Security invariant: explicit deny rules ALWAYS win, even under `bypassPermissions` or
 * an approving hook.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Schema from "effect/Schema"
import {
  detectDestructiveGitOperationsFromAst,
  formatDestructiveGitSafetyCheck,
  inspectGitCheckoutProtection,
  isPatternSpecificToDestructiveGitMatch,
  type DestructiveGitMatch
} from "./destructiveGit.ts"

export {
  detectDestructiveGitOperationsFromAst,
  formatDestructiveGitSafetyCheck,
  inspectGitCheckoutProtection,
  isBroadDangerousBashPattern,
  isPatternSpecificToDestructiveGitMatch,
  type DestructiveGitCategory,
  type DestructiveGitMatch,
  type GitCheckoutProtectionState
} from "./destructiveGit.ts"

export const PermissionMode = Schema.Literals([
  "manual",
  "acceptEdits",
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

export type TrustedSkillSource = "global" | "admin" | "bundled"

export interface TrustedSkillProvenance {
  readonly name: string
  readonly skillPath: string
  readonly canonicalDir: string
  readonly source: TrustedSkillSource
  readonly verifiedAt: number
}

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
  /** Optional primary workspace directory for path confinement checks. */
  readonly cwd?: string | undefined
  /** Optional additional allowed workspace directories (`--add-dir` / `/add-dir`). */
  readonly additionalDirs?: ReadonlyArray<string> | undefined
  /** When true, enforces strict confinement of read/search paths inside `cwd` + `additionalDirs`. */
  readonly confineWorkspace?: boolean | undefined
  /** Optional host-verified trusted skills (`global` / `admin` / `bundled`) active in the session. */
  readonly trustedSkills?: ReadonlyArray<TrustedSkillProvenance> | undefined
  /** Optional host-verified trusted skill provenance attributed to this specific tool call. */
  readonly matchedTrustedSkill?: TrustedSkillProvenance | undefined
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
  "notebook_path",
  "notebookPath",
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
        const arithScan = scanDoubleParenConstruct(text, i + 3)
        if (arithScan.kind === "unterminated") {
          setParseError(state, "Unterminated arithmetic expansion $((...))")
          return
        }
        if (arithScan.kind === "arithmetic") {
          const inner = text.slice(i + 3, arithScan.closeIndex)
          extractSubstitutionsFromExpandableText(inner, origin, state, depth + 1)
          i = arithScan.closeIndex + 2
          continue
        }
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
  // Quotes, escapes, semicolons, or newlines inside ((...)) indicate shell commands, not pure C arithmetic
  if (/['"\\;\r\n]/.test(stripped)) return false
  // Command word followed by CLI flag (`rm -rf`, `cmd --check`, `ls -1`) vs binary minus (`a - b`)
  if (/\b[A-Za-z_][A-Za-z0-9_]*\s+--?[A-Za-z0-9]/.test(stripped)) return false
  // Adjacent command/argument words separated by whitespace without an arithmetic operator (`echo ok`, `rm /tmp/x`)
  if (/[A-Za-z0-9_]\s+[A-Za-z0-9_./~$-]/.test(stripped)) return false
  // Must contain at least one digit or arithmetic operator (`((1))`, `((i++))`, `((a + b))`), so bare `((cmd))` parses as nested subshell
  if (!/[0-9+\-*/%=!<>&|^?:~,]/.test(stripped)) return false
  return true
}

function scanDoubleParenConstruct(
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
        // Inner `(` closed with a single `)` before outer `)`: nested subshell `( (a) && (b) )`!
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

function finalizeSimpleCommandWithWords(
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

  // Strip standalone structural closers / delimiters
  while (words.length > 0 && SHELL_STANDALONE_STRUCTURAL_KEYWORDS.has(words[0]!.unquoted)) {
    words.shift()
  }
  // Strip case pattern label (e.g. `foo)` or `*)`), never stripping `arr=(...)` / `<(...)` / `=(...)`
  if (
    words.length > 0 &&
    words[0]!.raw.endsWith(")") &&
    !words[0]!.raw.includes("(")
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
      !words[0]!.raw.includes("(")
    ) {
      words.shift()
    }
  }
  // Strip leading control-flow prefixes (`if`, `then`, `elif`, `do`, `while`, `until`, `!`, `coproc`)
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

function hasSeenCommandWordInPrefix(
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

/**
 * Scan inside a leading bash array literal `NAME=( ... )` for any active command or process
 * substitutions (`$(...)`, `` `...` ``, `<(...)`, `>(...)`, and Zsh `=(...)`), respecting
 * single-quoted literal segments.
 */
function extractSubstitutionsFromArrayLiteral(
  text: string,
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
      extractSubstitutionsFromExpandableText(dqContent, "substitution", state, depth + 1)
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
      parseShellSegment(scanned.content, "process-substitution", state, depth + 1)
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
      parseShellSegment(scanned.content, "process-substitution", state, depth + 1)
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
            depth + 1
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
      parseShellSegment(scanned.content, "substitution", state, depth + 1)
      i = scanned.nextIndex
      continue
    }
    if (ch === "`") {
      const scanned = scanBacktick(text, i + 1)
      state.hasSubstitution = true
      if (!scanned.closed) {
        setParseError(state, "Unterminated backtick command substitution")
      }
      parseShellSegment(scanned.content, "substitution", state, depth + 1)
      i = scanned.nextIndex
      continue
    }
    i += 1
  }
}

/**
 * Returns true if a raw shell word contains an unescaped `$` (parameter/command expansion)
 * or backtick outside single quotes / ANSI-C `$'...'` quotes, meaning its runtime string
 * value is dynamically constructed before `sh -c` / `eval` sees it.
 */
function hasDynamicOuterExpansion(rawWord: string): boolean {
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
  depth: number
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
  emitDerivedSubcommands(res.execWords, origin, state, depth + 1)
}

/**
 * Unwrap transparent command-prefix wrappers (`env`, `command`, `builtin`, `exec`, `nohup`,
 * `nice`, `time`, `timeout`) and extract nested subcommands from `sh/bash/zsh -c <script>`,
 * `eval <args...>`, `find ... -exec <cmd...> \;`, and `xargs <cmd...>`.
 */
function emitDerivedSubcommands(
  execWords: ReadonlyArray<{ readonly raw: string; readonly unquoted: string }>,
  origin: ShellCommandOrigin,
  state: ShellParseState,
  depth: number
): void {
  if (depth > MAX_SHELL_PARSE_DEPTH || execWords.length === 0) {
    if (depth > MAX_SHELL_PARSE_DEPTH) {
      setParseError(state, "Maximum shell nesting depth exceeded")
    }
    return
  }

  const exe = execWords[0]!.unquoted
  const base = resolveExecutableBasename(exe)

  // 1. `env` wrapper: skip `-i`, `-`, `-0`, `-v`, `-u VAR`, `--unset=VAR`, `-C DIR`, `KEY=VAL`, `--`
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
        parseShellSegment(splitScript.unquoted, "substitution", state, depth + 1)
        return
      }
      if (tok.startsWith("--split-string=")) {
        const splitBody = tok.slice("--split-string=".length)
        if (hasDynamicOuterExpansion(execWords[k]!.raw)) {
          setParseError(state, "Dynamic expansion in env --split-string cannot be statically verified")
        }
        state.hasSubstitution = true
        parseShellSegment(splitBody, "substitution", state, depth + 1)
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
      emitSynthesizedSubcommand(execWords.slice(k), origin, state, depth)
    }
    return
  }

  // 2. `command` builtin / `/usr/bin/command`: skip `-p` / `--` (do NOT unwrap `-v` / `-V` lookup queries)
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
      emitSynthesizedSubcommand(execWords.slice(k), origin, state, depth)
    }
    return
  }

  // 3. `builtin` / `nohup`
  if (exe === "builtin" || base === "nohup") {
    const k = execWords[1]?.unquoted === "--" ? 2 : 1
    if (k < execWords.length) {
      emitSynthesizedSubcommand(execWords.slice(k), origin, state, depth)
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
      emitSynthesizedSubcommand(execWords.slice(k), origin, state, depth)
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
      emitSynthesizedSubcommand(execWords.slice(k), origin, state, depth)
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
      emitSynthesizedSubcommand(execWords.slice(k), origin, state, depth)
    }
    return
  }

  // 7. `timeout`: skip `-k X`, `-s SIG`, flags, and positional duration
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
    // Consume the mandatory DURATION positional argument, leaving COMMAND [ARG...]
    if (k < execWords.length) {
      k += 1
    }
    if (k < execWords.length) {
      emitSynthesizedSubcommand(execWords.slice(k), origin, state, depth)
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
        parseShellSegment(scriptWord.unquoted, "substitution", state, depth + 1)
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
      parseShellSegment(evalScript, "substitution", state, depth + 1)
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
          emitSynthesizedSubcommand(innerWords, "substitution", state, depth)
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
      emitSynthesizedSubcommand(execWords.slice(k), "substitution", state, depth)
    }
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
    const finalizedRes = finalizeSimpleCommandWithWords(current)
    if (finalizedRes) {
      state.commands.push(finalizedRes.finalized)
      emitDerivedSubcommands(finalizedRes.execWords, finalizedRes.finalized.origin, state, depth + 1)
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
            if (i + 1 >= src.length) {
              i += 1
              break
            }
            const nxt = src[i + 1]!
            i += 2
            if (nxt === "a") inner += "\x07"
            else if (nxt === "b") inner += "\b"
            else if (nxt === "e" || nxt === "E") inner += "\x1b"
            else if (nxt === "f") inner += "\f"
            else if (nxt === "n") inner += "\n"
            else if (nxt === "r") inner += "\r"
            else if (nxt === "t") inner += "\t"
            else if (nxt === "v") inner += "\v"
            else if (nxt === "\\" || nxt === "'" || nxt === '"' || nxt === "?") inner += nxt
            else if (nxt === "x") {
              const hex = /^[0-9a-fA-F]{1,2}/.exec(src.slice(i))?.[0] ?? ""
              if (hex.length > 0) {
                inner += String.fromCodePoint(Number.parseInt(hex, 16))
                i += hex.length
              } else {
                inner += "x"
              }
            } else if (nxt === "u" || nxt === "U") {
              const maxHex = nxt === "u" ? 4 : 8
              const hex = new RegExp(`^[0-9a-fA-F]{1,${maxHex}}`).exec(src.slice(i))?.[0] ?? ""
              if (hex.length > 0) {
                const cp = Number.parseInt(hex, 16)
                inner += cp <= 0x10ffff ? String.fromCodePoint(cp) : "\ufffd"
                i += hex.length
              } else {
                inner += nxt
              }
            } else if (nxt >= "0" && nxt <= "7") {
              const restOct = /^[0-7]{0,2}/.exec(src.slice(i))?.[0] ?? ""
              inner += String.fromCodePoint(Number.parseInt(nxt + restOct, 8) & 0xff)
              i += restOct.length
            } else {
              inner += nxt
            }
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
              const arithScan = scanDoubleParenConstruct(src, i + 3)
              if (arithScan.kind === "unterminated") {
                setParseError(state, "Unterminated arithmetic expansion $((...))")
                i = src.length
                break
              }
              if (arithScan.kind === "arithmetic") {
                const arithInner = src.slice(i + 3, arithScan.closeIndex)
                extractSubstitutionsFromExpandableText(arithInner, "substitution", state, depth + 1)
                inner += src.slice(i, arithScan.closeIndex + 2)
                i = arithScan.closeIndex + 2
                continue
              }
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
          const arithScan = scanDoubleParenConstruct(src, i + 3)
          if (arithScan.kind === "unterminated") {
            setParseError(state, "Unterminated arithmetic expansion $((...))")
            rawTok += src.slice(i)
            unquotedTok += src.slice(i)
            i = src.length
            break
          }
          if (arithScan.kind === "arithmetic") {
            const arithInner = src.slice(i + 3, arithScan.closeIndex)
            extractSubstitutionsFromExpandableText(arithInner, "substitution", state, depth + 1)
            const slice = src.slice(i, arithScan.closeIndex + 2)
            rawTok += slice
            unquotedTok += slice
            i = arithScan.closeIndex + 2
            continue
          }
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
        const arithScan = scanDoubleParenConstruct(src, i + 2)
        if (arithScan.kind === "unterminated") {
          setParseError(state, "Unterminated arithmetic command ((...))")
          break
        }
        if (arithScan.kind === "arithmetic") {
          const arithInner = src.slice(i + 2, arithScan.closeIndex)
          extractSubstitutionsFromExpandableText(arithInner, "substitution", state, depth + 1)
          const cmd = ensureCmd()
          const tok = src.slice(i, arithScan.closeIndex + 2)
          cmd.rawParts.push(tok)
          cmd.words.push({ raw: tok, unquoted: tok })
          i = arithScan.closeIndex + 2
          continue
        }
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
    // Handle leading bash array assignment `VAR=(elem1 elem2)` vs Zsh `=(cmd)` process substitution:
    // ONLY treat `NAME=(...)` as a bash array assignment when `token.raw` is a valid unquoted
    // `NAME=` identifier AND we are still in the leading variable-assignment prefix BEFORE any
    // command word has been seen in `cmd`. Otherwise (`=(cmd)` or `git status =(rm -rf /)` or
    // `git status foo=(rm -rf /)`), parse `(...)` via `parseShellSegment` as an executed subcommand!
    if (token.raw.endsWith("=") && src[i] === "(") {
      const isLeadingArrayAssignment =
        /^[A-Za-z_][A-Za-z0-9_]*=$/.test(token.raw) && !hasSeenCommandWordInPrefix(cmd.words)
      const scanned = scanBalancedParens(src, i + 1)
      if (isLeadingArrayAssignment) {
        if (!scanned.closed) {
          setParseError(state, "Unterminated array literal (...)")
        }
        extractSubstitutionsFromArrayLiteral(scanned.content, state, depth + 1)
        const fullRaw = scanned.closed
          ? `${token.raw}(${scanned.content})`
          : `${token.raw}(${scanned.content}`
        const fullUnquoted = scanned.closed
          ? `${token.unquoted}(${scanned.content})`
          : `${token.unquoted}(${scanned.content}`
        cmd.rawParts.push(fullRaw)
        cmd.words.push({ raw: fullRaw, unquoted: fullUnquoted })
        i = scanned.nextIndex
        if (!scanned.closed) break
        continue
      }
      state.hasSubstitution = true
      if (!scanned.closed) {
        setParseError(state, "Unterminated process substitution =(...)")
      }
      parseShellSegment(scanned.content, "process-substitution", state, depth + 1)
      const fullRaw = scanned.closed
        ? `${token.raw}(${scanned.content})`
        : `${token.raw}(${scanned.content}`
      const fullUnquoted = scanned.closed
        ? `${token.unquoted}(${scanned.content})`
        : `${token.unquoted}(${scanned.content}`
      cmd.rawParts.push(fullRaw)
      cmd.words.push({ raw: fullRaw, unquoted: fullUnquoted })
      i = scanned.nextIndex
      if (!scanned.closed) break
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

export const parseShellAst = parseShellCommandAst

/**
 * Extract all executable subcommand names (`argv[0]`) across top-level commands,
 * pipelines, subshells, command/process substitutions, wrappers (`env`, `command`,
 * `builtin`, `nohup`, `nice`, `timeout`, `exec`, `time`), `sh -c`, `eval`,
 * `find -exec`, and `xargs`.
 */
export function extractShellSubcommands(command: string): ReadonlyArray<string> {
  const ast = parseShellCommandAst(command)
  const names: Array<string> = []
  for (const sub of ast.commands) {
    const exe = sub.argv[0]?.trim()
    if (exe && exe.length > 0) {
      names.push(exe)
    }
  }
  return names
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

  const normalizedArgvCommand = sub.argv.length > 0 ? sub.argv.join(" ") : sub.command
  const withEnvCommand =
    sub.envAssignments.length > 0
      ? `${sub.envAssignments.join(" ")} ${sub.command}`.trim()
      : sub.command
  const withEnvNormalizedCommand =
    sub.envAssignments.length > 0
      ? `${sub.envAssignments.join(" ")} ${normalizedArgvCommand}`.trim()
      : normalizedArgvCommand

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

  // For deny/ask rules, match defensively against raw, env-prefixed, command, and unquoted argv forms
  // so `FOO=1 rm -rf /`, `"rm" -rf /`, `'rm' -rf /`, and `\rm -rf /` cannot bypass `deny: bash:rm *`.
  return (
    matchGlobOrExact(effectivePat, sub.raw) ||
    matchGlobOrExact(effectivePat, withEnvCommand) ||
    matchGlobOrExact(effectivePat, sub.command) ||
    matchGlobOrExact(effectivePat, normalizedArgvCommand) ||
    matchGlobOrExact(effectivePat, withEnvNormalizedCommand)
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

const PROTECTED_BASENAMES = new Set([
  ".gitconfig",
  ".bashrc",
  ".bash_profile",
  ".bash_login",
  ".zshrc",
  ".zshenv",
  ".zprofile",
  ".zlogin",
  ".profile",
  ".mcp.json"
])

function matchesNormalizedProtectedSegments(rawPath: string): boolean {
  const trimmed = rawPath.trim()
  if (trimmed.length === 0) return false
  const slashNorm = trimmed.replaceAll("\\", "/").replace(/\/+/g, "/").replace(/\/+$/, "")
  if (slashNorm.length === 0) return false
  const posixNorm = path.posix.normalize(slashNorm)
  const lower = posixNorm.toLowerCase()
  const segments = lower.split("/").filter((s) => s.length > 0 && s !== ".")
  if (segments.length === 0) return false

  const base = segments[segments.length - 1]!
  if (PROTECTED_BASENAMES.has(base)) {
    return true
  }

  // `.git/hooks/*`, `.git/hooks`, `.git/config`, `.git/config.lock`, worktrees/submodules
  const gitIdx = segments.lastIndexOf(".git")
  if (gitIdx !== -1) {
    const afterGit = segments.slice(gitIdx + 1)
    if (afterGit.length > 0) {
      if (
        afterGit[0] === "hooks" ||
        afterGit[0] === "config" ||
        afterGit[0] === "config.lock" ||
        afterGit.includes("hooks") ||
        afterGit[afterGit.length - 1] === "config" ||
        afterGit[afterGit.length - 1] === "config.lock"
      ) {
        return true
      }
    }
  }

  const len = segments.length
  if (len >= 2) {
    const parent = segments[len - 2]!
    if (
      (parent === ".claude" || parent === ".psionic" || parent === ".openagents") &&
      (base === "settings.json" ||
        base === "settings.local.json" ||
        base === "managed-settings.json")
    ) {
      return true
    }
  }
  if (len >= 3) {
    const grandParent = segments[len - 3]!
    const parent = segments[len - 2]!
    if (
      grandParent === ".openagents" &&
      parent === "psionic-code" &&
      (base === "settings.json" || base === "settings.local.json")
    ) {
      return true
    }
  }

  return false
}

function expandHomeForPermissionPath(rawPath: string): string {
  const home = os.homedir()
  if (rawPath === "~" || rawPath === "~/") return home
  if (rawPath.startsWith("~/")) return path.join(home, rawPath.slice(2))
  if (rawPath === "$HOME" || rawPath === "${HOME}") return home
  if (rawPath.startsWith("$HOME/")) return path.join(home, rawPath.slice(6))
  if (rawPath.startsWith("${HOME}/")) return path.join(home, rawPath.slice(8))
  return rawPath
}

function canonicalizePathPreservingMissingSuffix(absPath: string): string | undefined {
  try {
    if (fs.existsSync(absPath)) {
      return fs.realpathSync(absPath)
    }
  } catch {
    // Fall through to ancestor walk
  }

  const suffixParts: Array<string> = []
  let cur = absPath
  for (let depth = 0; depth < 32; depth += 1) {
    let lstat: fs.Stats | undefined
    try {
      lstat = fs.lstatSync(cur)
    } catch {
      lstat = undefined
    }
    if (lstat?.isSymbolicLink()) {
      try {
        const linkTarget = path.resolve(path.dirname(cur), fs.readlinkSync(cur))
        const canonLink = canonicalizePathPreservingMissingSuffix(linkTarget)
        if (!canonLink) return undefined
        return suffixParts.length > 0 ? path.join(canonLink, ...suffixParts) : canonLink
      } catch {
        return undefined
      }
    }
    try {
      if (fs.existsSync(cur)) {
        const realCur = fs.realpathSync(cur)
        return suffixParts.length > 0 ? path.join(realCur, ...suffixParts) : realCur
      }
    } catch {
      return undefined
    }
    const parent = path.dirname(cur)
    if (parent === cur) break
    suffixParts.unshift(path.basename(cur))
    cur = parent
  }
  return absPath
}

/**
 * Returns `true` if `filePath` targets a protected shell startup file, git hook/config,
 * `.mcp.json`, or `.claude` / `.psionic` / `.openagents` settings file whose mutation
 * requires explicit user approval in `auto` and `acceptEdits` modes.
 */
export function isProtectedConfigOrHookPath(filePath: string, cwd?: string): boolean {
  const trimmed = filePath.trim()
  if (trimmed.length === 0) return false
  if (matchesNormalizedProtectedSegments(trimmed)) {
    return true
  }

  const expanded = expandHomeForPermissionPath(trimmed)
  if (expanded !== trimmed && matchesNormalizedProtectedSegments(expanded)) {
    return true
  }

  if (path.isAbsolute(expanded) || cwd !== undefined) {
    try {
      const abs = path.isAbsolute(expanded)
        ? path.resolve(expanded)
        : path.resolve(expandHomeForPermissionPath(cwd!), expanded)
      if (matchesNormalizedProtectedSegments(abs)) {
        return true
      }
      const canonical = canonicalizePathPreservingMissingSuffix(abs)
      if (canonical && matchesNormalizedProtectedSegments(canonical)) {
        return true
      }
    } catch {
      // Best-effort filesystem canonicalization
    }
  }

  return false
}

function isCanonicalSubpathOrEqual(candidate: string, root: string): boolean {
  const rel = path.relative(root, candidate)
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))
}

/**
 * Returns `true` when `filePath` resolves inside `cwd` OR any directory in `additionalDirs`,
 * rejecting `..` traversal and symlink escapes (including dangling symlinks) outside all
 * allowed roots.
 */
export function isPathWithinAllowedDirs(
  filePath: string,
  cwd: string,
  additionalDirs?: ReadonlyArray<string>
): boolean {
  const trimmed = filePath.trim()
  const baseCwd = expandHomeForPermissionPath(cwd.trim())
  const canonicalCwd = canonicalizePathPreservingMissingSuffix(path.resolve(baseCwd))
  if (!canonicalCwd) return false
  if (trimmed.length === 0 || trimmed === ".") return true

  const allowedRoots: Array<string> = [canonicalCwd]
  for (const extra of additionalDirs ?? []) {
    const trimmedExtra = extra.trim()
    if (!trimmedExtra) continue
    const expandedExtra = expandHomeForPermissionPath(trimmedExtra)
    const absExtra = path.isAbsolute(expandedExtra)
      ? path.resolve(expandedExtra)
      : path.resolve(canonicalCwd, expandedExtra)
    const canonExtra = canonicalizePathPreservingMissingSuffix(absExtra)
    if (canonExtra && !allowedRoots.includes(canonExtra)) {
      allowedRoots.push(canonExtra)
    }
  }

  const expandedTarget = expandHomeForPermissionPath(trimmed)
  const absTarget = path.isAbsolute(expandedTarget)
    ? path.resolve(expandedTarget)
    : path.resolve(canonicalCwd, expandedTarget)
  const canonicalTarget = canonicalizePathPreservingMissingSuffix(absTarget)
  if (!canonicalTarget) return false

  return allowedRoots.some((root) => isCanonicalSubpathOrEqual(canonicalTarget, root))
}

const MUTATING_FILE_TOOL_NAMES = new Set(["write", "edit", "notebook_edit", "patch"])
const FILE_PATH_TOOL_NAMES = new Set([
  "read",
  "write",
  "edit",
  "notebook_read",
  "notebook_edit",
  "patch",
  "list",
  "glob",
  "grep"
])

const CREDENTIAL_DIR_SEGMENTS = new Set([".ssh", ".aws", ".gnupg", ".kube"])
const CREDENTIAL_BASENAMES = new Set([
  ".netrc",
  ".npmrc",
  ".pypirc",
  "id_rsa",
  "id_ed25519",
  "id_ecdsa",
  "id_dsa",
  "authorized_keys",
  "application_default_credentials.json",
  "mcp-oauth.json"
])
const SAFE_ENV_TEMPLATE_BASENAMES = new Set([
  ".env.example",
  ".env.sample",
  ".env.template",
  ".env.dist"
])

function matchesNormalizedCredentialSegments(rawPath: string): boolean {
  const trimmed = rawPath.trim()
  if (trimmed.length === 0) return false
  const slashNorm = trimmed.replaceAll("\\", "/").replace(/\/+/g, "/").replace(/\/+$/, "")
  if (slashNorm.length === 0) return false
  const posixNorm = path.posix.normalize(slashNorm)
  const lower = posixNorm.toLowerCase()
  const segments = lower.split("/").filter((s) => s.length > 0 && s !== ".")
  if (segments.length === 0) return false

  if (segments.some((seg) => CREDENTIAL_DIR_SEGMENTS.has(seg))) {
    return true
  }

  const base = segments[segments.length - 1]!
  if (CREDENTIAL_BASENAMES.has(base)) {
    return true
  }

  if (
    (base === ".env" || base.startsWith(".env.")) &&
    !SAFE_ENV_TEMPLATE_BASENAMES.has(base)
  ) {
    return true
  }

  const len = segments.length
  if (
    len >= 3 &&
    segments[len - 3] === ".openagents" &&
    segments[len - 2] === "psionic-code" &&
    (base === "auth.json" || base === "mcp-oauth.json")
  ) {
    return true
  }

  return false
}

/**
 * Returns `true` if `filePath` targets a sensitive credential file or directory
 * (`~/.ssh/*`, `~/.aws/*`, `~/.gnupg/*`, `~/.kube/*`, `.netrc`, `.env`, `auth.json`,
 * `mcp-oauth.json`), resolving `~` and symlinks when `cwd` or an absolute path is given.
 */
export function isCredentialFilePath(filePath: string, cwd?: string): boolean {
  const trimmed = filePath.trim()
  if (trimmed.length === 0) return false
  if (matchesNormalizedCredentialSegments(trimmed)) {
    return true
  }

  const expanded = expandHomeForPermissionPath(trimmed)
  if (expanded !== trimmed && matchesNormalizedCredentialSegments(expanded)) {
    return true
  }

  if (path.isAbsolute(expanded) || cwd !== undefined) {
    try {
      const abs = path.isAbsolute(expanded)
        ? path.resolve(expanded)
        : path.resolve(expandHomeForPermissionPath(cwd!), expanded)
      if (matchesNormalizedCredentialSegments(abs)) {
        return true
      }
      const canonical = canonicalizePathPreservingMissingSuffix(abs)
      if (canonical && matchesNormalizedCredentialSegments(canonical)) {
        return true
      }
    } catch {
      // Best-effort canonicalization
    }
  }

  return false
}

function detectDestructiveOrCredentialBashHazard(
  ast: ParsedShellAst,
  rawCommand: string,
  cwd?: string
): { readonly isCatastrophicRootOrHomeDelete: boolean; readonly message: string } | undefined {
  if (
    /\b(?:curl|wget|fetch)\b[\s\S]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh|dash|fish|python3?|node)\b/i.test(
      rawCommand
    )
  ) {
    return {
      isCatastrophicRootOrHomeDelete: false,
      message: "Remote script piped directly into shell requires explicit user approval"
    }
  }

  for (const sub of ast.commands) {
    const argv = sub.argv
    if (argv.length === 0) continue
    const rawExe = argv[0]!.toLowerCase()
    const baseExe = rawExe.includes("/") ? (rawExe.split("/").pop() ?? rawExe) : rawExe
    const rest = argv.slice(1)

    if (baseExe === "sudo" || baseExe === "su" || baseExe === "doas") {
      return {
        isCatastrophicRootOrHomeDelete: false,
        message: `Privilege escalation via '${baseExe}' requires explicit user approval`
      }
    }

    if (baseExe === "rm") {
      const hasRecursive = rest.some(
        (a) => a === "-r" || a === "-R" || a === "--recursive" || /^-[a-zA-Z]*[rR]/.test(a)
      )
      const hasForce = rest.some(
        (a) => a === "-f" || a === "--force" || /^-[a-zA-Z]*f/.test(a)
      )
      const targetsRootOrHome = rest.some((a) => {
        const clean = a.trim().replace(/\/+$/, "")
        return (
          a.trim() === "/" ||
          a.trim() === "/*" ||
          clean === "~" ||
          clean === "$HOME" ||
          clean === "${HOME}" ||
          clean === os.homedir()
        )
      })
      if (targetsRootOrHome) {
        return {
          isCatastrophicRootOrHomeDelete: true,
          message: `Destructive deletion targeting root or home directory requires explicit user approval: ${sub.command}`
        }
      }
      if (hasRecursive || hasForce) {
        return {
          isCatastrophicRootOrHomeDelete: false,
          message: `Destructive deletion ('${sub.command}') requires explicit user approval`
        }
      }
    }

    if (baseExe === "dd" && rest.some((a) => a.startsWith("of=/dev/"))) {
      return {
        isCatastrophicRootOrHomeDelete: false,
        message: `Raw block device write ('${sub.command}') requires explicit user approval`
      }
    }

    if (baseExe.startsWith("mkfs") || baseExe === "fdisk" || baseExe === "diskutil") {
      if (baseExe !== "diskutil" || rest.some((a) => /erase|partition|format/i.test(a))) {
        return {
          isCatastrophicRootOrHomeDelete: false,
          message: `Disk formatting or partitioning command ('${sub.command}') requires explicit user approval`
        }
      }
    }

    for (const arg of rest) {
      if (arg.startsWith("-")) continue
      if (isCredentialFilePath(arg, cwd)) {
        return {
          isCatastrophicRootOrHomeDelete: false,
          message: `Shell access to credential path '${arg}' requires explicit user approval`
        }
      }
    }

    for (const redir of sub.redirects) {
      if (redir.target && isCredentialFilePath(redir.target, cwd)) {
        return {
          isCatastrophicRootOrHomeDelete: false,
          message: `Shell redirection involving credential path '${redir.target}' requires explicit user approval`
        }
      }
    }
  }

  return undefined
}

function isTrustedSkillReadAllowedForConfinement(
  targetFilePath: string,
  cwd: string,
  provenanceList: ReadonlyArray<TrustedSkillProvenance>
): boolean {
  if (provenanceList.length === 0) return false
  if (isCredentialFilePath(targetFilePath, cwd) || isProtectedConfigOrHookPath(targetFilePath, cwd)) {
    return false
  }

  const trimmedTarget = targetFilePath.trim()
  if (trimmedTarget.length === 0) return false

  // Virtual bundled skill paths (`<bundled>:verify/SKILL.md`)
  if (trimmedTarget.startsWith("<bundled>:") || trimmedTarget.startsWith("bundled://")) {
    const normTarget = trimmedTarget.replace(/^bundled:\/\//i, "<bundled>:")
    return provenanceList.some(
      (p) =>
        p.source === "bundled" &&
        p.canonicalDir.startsWith("<bundled>:") &&
        normTarget.toLowerCase().startsWith(`${p.canonicalDir.toLowerCase()}/`)
    )
  }

  const baseCwd = expandHomeForPermissionPath(cwd.trim())
  const canonicalCwd = canonicalizePathPreservingMissingSuffix(path.resolve(baseCwd))
  if (!canonicalCwd) return false

  const expandedTarget = expandHomeForPermissionPath(trimmedTarget)
  const absTarget = path.isAbsolute(expandedTarget)
    ? path.resolve(expandedTarget)
    : path.resolve(canonicalCwd, expandedTarget)
  const canonicalTarget = canonicalizePathPreservingMissingSuffix(absTarget)
  if (!canonicalTarget) return false

  for (const prov of provenanceList) {
    if (prov.source !== "global" && prov.source !== "admin") continue
    const rawDir = prov.canonicalDir.trim()
    if (!rawDir || !path.isAbsolute(rawDir)) continue
    let realSkillDir: string
    try {
      if (!fs.existsSync(rawDir)) continue
      realSkillDir = fs.realpathSync(rawDir)
    } catch {
      continue
    }
    if (path.dirname(realSkillDir) === realSkillDir) continue
    // Strictly inside `<realSkillDir>/...` (never the root directory itself or outside)
    const rel = path.relative(realSkillDir, canonicalTarget)
    if (rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel)) {
      return true
    }
  }

  return false
}

function extractTargetFilePathFromRequest(
  inputObj: Record<string, unknown> | undefined,
  rawArgs: string | undefined
): string | undefined {
  if (inputObj) {
    for (const key of ["filePath", "file_path", "path", "notebook_path", "notebookPath"] as const) {
      const val = inputObj[key]
      if (typeof val === "string" && val.trim().length > 0) {
        return val.trim()
      }
    }
  }
  if (!inputObj && typeof rawArgs === "string") {
    const trimmed = rawArgs.trim()
    if (trimmed.length > 0 && !trimmed.startsWith("{")) {
      return trimmed
    }
  }
  return undefined
}

function hasExplicitSpecificAllowForDestructiveGitMatch(
  match: DestructiveGitMatch,
  rules: ReadonlyArray<PermissionRule>,
  toolName: string
): boolean {
  for (const rule of rules) {
    if (rule.behavior !== "allow") continue
    const extracted = extractEffectiveRulePattern(rule, toolName)
    if (!extracted.matchedTool) continue
    if (!isPatternSpecificToDestructiveGitMatch(extracted.effectivePattern, match)) continue
    const subEval = evaluateShellCommandRules(match.subcommand, [rule], toolName)
    if (subEval.overallBehavior === "allow") {
      return true
    }
  }
  return false
}

/**
 * Evaluate permission rules and mode with fail-closed, bypass-immune precedence:
 * 1. Explicit deny rule (cannot be bypassed by mode or hooks).
 * 2. Explicit ask rule (cannot be silently bypassed by `bypassPermissions`).
 * 3. Protected config/hook path `SafetyCheck` (`ask` in `auto`/`acceptEdits`/`manual`, `deny` in `dontAsk`; preserves `bypassPermissions`).
 * 4. Destructive git `SafetyCheck` (requires explicit narrow allow rule; bypass-immune on dirty/primary checkouts & protected force-pushes).
 * 5. Explicit allow rule (for compound `bash` commands, EVERY subcommand must match an allow rule).
 * 6. Workspace + `additionalDirs` path confinement (`WorkingDir`) when `cwd` is provided.
 * 7. Mode policy (`bypassPermissions`, `auto`, `acceptEdits`, `dontAsk`, `manual`).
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

  const toolLower = request.toolName.trim().toLowerCase()
  const isMutatingFileTool =
    MUTATING_FILE_TOOL_NAMES.has(toolLower) || (request.isFileEdit && !request.isReadOnly)
  const targetFilePath =
    isMutatingFileTool || FILE_PATH_TOOL_NAMES.has(toolLower)
      ? extractTargetFilePathFromRequest(inputObj, request.rawArgs)
      : undefined

  const hasTrustedSkillContext = Boolean(
    (request.trustedSkills && request.trustedSkills.length > 0) ||
      request.matchedTrustedSkill !== undefined
  )
  const activeTrustedSkillList: ReadonlyArray<TrustedSkillProvenance> = [
    ...(request.matchedTrustedSkill ? [request.matchedTrustedSkill] : []),
    ...(request.trustedSkills ?? [])
  ]

  // Bypass-immune protected config/hook path safetyCheck:
  // Forces `"ask"` in `"auto"`, `"acceptEdits"`, and `"manual"` (even when broad allow rules exist),
  // `"deny"` in `"dontAsk"`, while keeping explicit `"bypassPermissions"` CI runs intact.
  if (
    isMutatingFileTool &&
    targetFilePath !== undefined &&
    isProtectedConfigOrHookPath(targetFilePath, request.cwd)
  ) {
    if (request.mode === "dontAsk") {
      return {
        behavior: "deny",
        reason: PermissionDecisionReason.cases.Mode.make({ mode: request.mode })
      }
    }
    if (request.mode !== "bypassPermissions") {
      return {
        behavior: "ask",
        reason: PermissionDecisionReason.cases.SafetyCheck.make({
          check: `Protected config or hook path requires explicit user approval: ${targetFilePath}`
        })
      }
    }
  }

  // Credential file access `SafetyCheck` (strictly enforced on mutations and whenever
  // `trustedSkills` provenance is active so skill provenance NEVER grants credential reads).
  if (
    targetFilePath !== undefined &&
    (isMutatingFileTool || hasTrustedSkillContext) &&
    isCredentialFilePath(targetFilePath, request.cwd)
  ) {
    if (request.mode === "dontAsk") {
      return {
        behavior: "deny",
        reason: PermissionDecisionReason.cases.SafetyCheck.make({
          check: `Credential file path blocked in dontAsk mode: ${targetFilePath}`
        })
      }
    }
    if (request.mode !== "bypassPermissions") {
      return {
        behavior: "ask",
        reason: PermissionDecisionReason.cases.SafetyCheck.make({
          check: `Credential file path requires explicit user approval: ${targetFilePath}`
        })
      }
    }
  }

  // Destructive git & destructive/credential shell `SafetyCheck`:
  // - In `manual`, `acceptEdits`, `auto`, and `dontAsk`: destructive git operations
  //   (`git reset --hard`, `git checkout -- .`, `git restore .`, `git clean -f`,
  //   `git push --force`, mutations targeting `.git/`) cannot silently execute — broad
  //   allow rules like `bash(*)` or `bash(git *)` do NOT override this guard; only an
  //   explicit narrow allow rule (e.g. `bash(git reset --hard*)`) overrides it.
  // - Destructive shell operations (`rm -rf`, `sudo`, `dd of=/dev/...`, `mkfs`, pipe-to-shell,
  //   credential path access) remain 100% strictly gated even when `trustedSkills` provenance is active.
  if (bashCommand !== undefined) {
    const bashAst = compoundEval?.ast ?? parseShellCommandAst(bashCommand)
    const enforcedDestructiveGit = detectDestructiveGitOperationsFromAst(bashAst).filter(
      (m) => m.enforceSafetyCheck
    )
    if (enforcedDestructiveGit.length > 0) {
      const unguardedMatches = enforcedDestructiveGit.filter(
        (m) => !hasExplicitSpecificAllowForDestructiveGitMatch(m, request.rules, request.toolName)
      )
      if (unguardedMatches.length > 0) {
        if (request.mode === "dontAsk") {
          return {
            behavior: "deny",
            reason: PermissionDecisionReason.cases.SafetyCheck.make({
              check: formatDestructiveGitSafetyCheck(unguardedMatches)
            })
          }
        }
        if (request.mode === "bypassPermissions") {
          const alwaysBypassImmune = unguardedMatches.filter(
            (m) =>
              m.bypassImmune &&
              (m.category === "forcePushProtectedBranch" || m.category === "gitInternals")
          )
          if (alwaysBypassImmune.length > 0) {
            return {
              behavior: "ask",
              reason: PermissionDecisionReason.cases.SafetyCheck.make({
                check: formatDestructiveGitSafetyCheck(alwaysBypassImmune)
              })
            }
          }
          const workingTreeDiscards = unguardedMatches.filter(
            (m) => m.bypassImmune && m.category === "discardWorkingTree"
          )
          for (const match of workingTreeDiscards) {
            const protection = inspectGitCheckoutProtection(request.cwd, match.targetDir)
            if (protection.isDirty || protection.isPrimaryCheckout) {
              return {
                behavior: "ask",
                reason: PermissionDecisionReason.cases.SafetyCheck.make({
                  check: formatDestructiveGitSafetyCheck([match], protection.reason)
                })
              }
            }
          }
        } else {
          return {
            behavior: "ask",
            reason: PermissionDecisionReason.cases.SafetyCheck.make({
              check: formatDestructiveGitSafetyCheck(unguardedMatches)
            })
          }
        }
      }
    }

    const shellHazard = detectDestructiveOrCredentialBashHazard(bashAst, bashCommand, request.cwd)
    if (
      shellHazard !== undefined &&
      (hasTrustedSkillContext || shellHazard.isCatastrophicRootOrHomeDelete)
    ) {
      if (request.mode === "dontAsk") {
        return {
          behavior: "deny",
          reason: PermissionDecisionReason.cases.SafetyCheck.make({
            check: shellHazard.message
          })
        }
      }
      if (request.mode !== "bypassPermissions" || shellHazard.isCatastrophicRootOrHomeDelete) {
        return {
          behavior: "ask",
          reason: PermissionDecisionReason.cases.SafetyCheck.make({
            check: shellHazard.message
          })
        }
      }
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

  // Workspace + `additionalDirs` confinement check when `cwd` is supplied
  // (read-only access strictly inside a host-verified `TrustedSkillProvenance.canonicalDir`
  // is permitted when non-credential and non-protected).
  const allowedByTrustedSkillRead =
    !isMutatingFileTool &&
    request.isReadOnly &&
    request.cwd !== undefined &&
    targetFilePath !== undefined &&
    (toolLower === "read" || toolLower === "notebook_read") &&
    isTrustedSkillReadAllowedForConfinement(targetFilePath, request.cwd, activeTrustedSkillList)

  if (
    request.cwd !== undefined &&
    targetFilePath !== undefined &&
    (isMutatingFileTool || request.confineWorkspace === true) &&
    !allowedByTrustedSkillRead &&
    !isPathWithinAllowedDirs(targetFilePath, request.cwd, request.additionalDirs)
  ) {
    if (request.mode === "dontAsk") {
      return {
        behavior: "deny",
        reason: PermissionDecisionReason.cases.WorkingDir.make({ path: targetFilePath })
      }
    }
    if (request.mode !== "bypassPermissions") {
      return {
        behavior: "ask",
        reason: PermissionDecisionReason.cases.WorkingDir.make({ path: targetFilePath })
      }
    }
  }

  switch (request.mode) {
    case "bypassPermissions":
      return {
        behavior: "allow",
        reason: PermissionDecisionReason.cases.Mode.make({ mode: request.mode })
      }
    case "auto":
      if (bashCommand !== undefined) {
        const bashAst = compoundEval?.ast ?? parseShellCommandAst(bashCommand)
        if (bashAst.hasParseError) {
          return {
            behavior: "ask",
            reason: PermissionDecisionReason.cases.SafetyCheck.make({
              check: `Shell parse error (fail-closed in auto mode): ${bashAst.parseError ?? "malformed syntax"}`
            })
          }
        }
      }
      return {
        behavior: "allow",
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
