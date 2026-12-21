/**
 * Pure read-only `bash` check command classifier and verdict parser for the `"verify"`
 * subagent archetype and `GoalService` check receipts (`PBD-04`).
 *
 * Pure leaf module — zero `TurnLoopService`, `SubagentService`, or `GoalService` imports.
 */
import path from "node:path"
import { isPotentiallyMutatingShellCommand } from "../harness/workingSetRecall.ts"
import { isReadOnlyShellCommand } from "../tools/workspaceTools.ts"

export const VERIFY_SUBAGENT_ALLOWED_TOOLS = ["read", "grep", "glob", "list", "bash"] as const

export interface VerifySubagentTraceStats {
  readonly verifierReadCount: number
  readonly verifierBashCheckCount: number
  readonly blockedMutationAttempts: number
}

function splitVerifyShellChainSegments(command: string):
  | {
      readonly ok: true
      readonly segments: ReadonlyArray<string>
      readonly hasExitMaskingChainOperator: boolean
    }
  | { readonly ok: false; readonly reason: string } {
  const segments: Array<string> = []
  let hasExitMaskingChainOperator = false
  let cur = ""
  let i = 0
  let inSingle = false
  let inDouble = false

  while (i < command.length) {
    const ch = command[i]!
    const next = command[i + 1]

    if (inSingle) {
      if (ch === "'") inSingle = false
      cur += ch
      i += 1
      continue
    }

    if (inDouble) {
      if (ch === "\\") {
        if (i + 1 >= command.length) {
          return { ok: false, reason: "Trailing escape in verify bash command." }
        }
        cur += ch + command[i + 1]!
        i += 2
        continue
      }
      if (ch === "`" || (ch === "$" && next === "(")) {
        return {
          ok: false,
          reason:
            "Command substitution (`...` / $(...)) is forbidden in read-only verify bash checks."
        }
      }
      if (ch === '"') inDouble = false
      cur += ch
      i += 1
      continue
    }

    if (ch === "\\") {
      if (i + 1 >= command.length) {
        return { ok: false, reason: "Trailing escape in verify bash command." }
      }
      cur += ch + command[i + 1]!
      i += 2
      continue
    }
    if (ch === "'") {
      inSingle = true
      cur += ch
      i += 1
      continue
    }
    if (ch === '"') {
      inDouble = true
      cur += ch
      i += 1
      continue
    }
    if (ch === "`" || (ch === "$" && next === "(")) {
      return {
        ok: false,
        reason:
          "Command substitution (`...` / $(...)) is forbidden in read-only verify bash checks."
      }
    }
    if ((ch === "<" || ch === ">" || ch === "=") && next === "(") {
      return {
        ok: false,
        reason: "Process substitution is forbidden in read-only verify bash checks."
      }
    }
    if (ch === "(" || ch === ")") {
      return {
        ok: false,
        reason: "Subshell grouping is forbidden in read-only verify bash checks."
      }
    }
    if ((ch === "&" && next === "&") || (ch === "|" && next === "|")) {
      const trimmed = cur.trim()
      if (trimmed.length === 0) {
        return { ok: false, reason: "Empty command segment in verify bash check." }
      }
      if (ch === "|") {
        hasExitMaskingChainOperator = true
      }
      segments.push(trimmed)
      cur = ""
      i += 2
      continue
    }
    if (ch === "|" || ch === ";" || ch === "\n" || ch === "\r") {
      hasExitMaskingChainOperator = true
      const trimmed = cur.trim()
      if (trimmed.length > 0) {
        segments.push(trimmed)
      }
      cur = ""
      i += 1
      continue
    }
    if (ch === "&" && next !== ">") {
      const prev = i > 0 ? command[i - 1] : ""
      if (prev !== ">") {
        return {
          ok: false,
          reason: "Background '&' operator is forbidden in read-only verify bash checks."
        }
      }
    }
    cur += ch
    i += 1
  }

  if (inSingle || inDouble) {
    return { ok: false, reason: "Unclosed quote in verify bash command." }
  }
  const tail = cur.trim()
  if (tail.length > 0) {
    segments.push(tail)
  }
  if (segments.length === 0) {
    return { ok: false, reason: "Verify bash command must be non-empty." }
  }
  return { ok: true, segments, hasExitMaskingChainOperator }
}

function tokenizeVerifySegment(
  segment: string
): { readonly ok: true; readonly tokens: ReadonlyArray<string> } | { readonly ok: false } {
  const cleaned = segment
    .replace(/\b[12]?>&\s*[12]\b/g, " ")
    .replace(/\b[12]?>>?\s*\/dev\/null\b/g, " ")
    .trim()
  if (/[<>]/.test(cleaned.replace(/'[^']*'/g, "").replace(/"[^"]*"/g, ""))) {
    return { ok: false }
  }
  const tokens: Array<string> = []
  let i = 0
  while (i < cleaned.length) {
    while (i < cleaned.length && (cleaned[i] === " " || cleaned[i] === "\t")) i += 1
    if (i >= cleaned.length) break
    let tok = ""
    while (i < cleaned.length && cleaned[i] !== " " && cleaned[i] !== "\t") {
      const ch = cleaned[i]!
      if (ch === "\\") {
        if (i + 1 >= cleaned.length) return { ok: false }
        tok += cleaned[i + 1]!
        i += 2
      } else if (ch === "'") {
        const close = cleaned.indexOf("'", i + 1)
        if (close === -1) return { ok: false }
        tok += cleaned.slice(i + 1, close)
        i = close + 1
      } else if (ch === '"') {
        i += 1
        let closed = false
        while (i < cleaned.length) {
          if (cleaned[i] === "\\") {
            if (i + 1 >= cleaned.length) return { ok: false }
            tok += cleaned[i + 1]!
            i += 2
          } else if (cleaned[i] === '"') {
            i += 1
            closed = true
            break
          } else {
            tok += cleaned[i]!
            i += 1
          }
        }
        if (!closed) return { ok: false }
      } else {
        tok += ch
        i += 1
      }
    }
    tokens.push(tok)
  }
  return { ok: true, tokens }
}

const FORBIDDEN_VERIFY_ENV_VARS = new Set([
  "NODE_OPTIONS",
  "BUN_OPTIONS",
  "DENO_DIR",
  "DENO_TLS_CA_STORE",
  "BASH_ENV",
  "ENV",
  "ZDOTDIR",
  "PYTHONSTARTUP",
  "PYTHONPATH",
  "RUBYOPT",
  "PERL5OPT",
  "GIT_EXTERNAL_DIFF",
  "GIT_SSH_COMMAND",
  "GIT_EXEC_PATH",
  "GIT_CONFIG_GLOBAL",
  "GIT_CONFIG_SYSTEM",
  "GIT_CONFIG_PARAMETERS",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "DYLD_INSERT_LIBRARIES",
  "DYLD_FRAMEWORK_PATH",
  "DYLD_LIBRARY_PATH"
])

function checkForbiddenVerifyEnvAssignment(token: string): string | undefined {
  const eq = token.indexOf("=")
  if (eq <= 0) return undefined
  const key = token.slice(0, eq)
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) return undefined
  if (FORBIDDEN_VERIFY_ENV_VARS.has(key.toUpperCase())) {
    return `Verify subagent blocked dangerous environment override '${key}=...' in bash check.`
  }
  return undefined
}

function stripLeadingVerifyWrappers(
  tokens: ReadonlyArray<string>
):
  | { readonly ok: true; readonly tokens: ReadonlyArray<string> }
  | { readonly ok: false; readonly reason: string } {
  let idx = 0
  while (idx < tokens.length) {
    const cur = tokens[idx]!
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(cur)) {
      const envErr = checkForbiddenVerifyEnvAssignment(cur)
      if (envErr) return { ok: false, reason: envErr }
      idx += 1
      continue
    }
    const base = path.basename(cur)
    if (base === "env") {
      idx += 1
      while (idx < tokens.length) {
        const t = tokens[idx]!
        if (t === "-i" || t === "--ignore-environment") {
          idx += 1
          continue
        }
        if ((t === "-u" || t === "--unset") && idx + 1 < tokens.length) {
          idx += 2
          continue
        }
        if (t.startsWith("-")) {
          return {
            ok: false,
            reason: `Verify subagent blocked unsupported 'env ${t}' flag in bash check.`
          }
        }
        if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t)) {
          const envErr = checkForbiddenVerifyEnvAssignment(t)
          if (envErr) return { ok: false, reason: envErr }
          idx += 1
          continue
        }
        break
      }
      continue
    }
    if (base === "timeout") {
      idx += 1
      while (idx < tokens.length && tokens[idx]!.startsWith("-")) {
        const flag = tokens[idx]!
        if (
          (flag === "-s" || flag === "-k" || flag === "--signal" || flag === "--kill-after") &&
          idx + 1 < tokens.length
        ) {
          idx += 2
        } else {
          idx += 1
        }
      }
      if (idx < tokens.length && /^\d+(?:\.\d+)?[smhd]?$/.test(tokens[idx]!)) {
        idx += 1
      }
      continue
    }
    break
  }
  return { ok: true, tokens: tokens.slice(idx) }
}

const SAFE_VERIFY_SCRIPT_RE =
  /^(?:test|check|typecheck|lint|verify|audit|doctest)(?::[A-Za-z0-9:._-]*)?$/

function isForbiddenJsRuntimeCodeExecFlag(arg: string): boolean {
  if (
    arg === "-e" ||
    arg === "--eval" ||
    arg.startsWith("--eval=") ||
    arg === "-p" ||
    arg === "--print" ||
    arg.startsWith("--print=") ||
    arg === "-r" ||
    arg === "--require" ||
    arg.startsWith("--require=") ||
    arg === "--import" ||
    arg.startsWith("--import=") ||
    arg === "--loader" ||
    arg.startsWith("--loader=") ||
    arg === "--experimental-loader" ||
    arg.startsWith("--experimental-loader=") ||
    arg === "--input-type" ||
    arg.startsWith("--input-type=") ||
    arg === "--preload" ||
    arg.startsWith("--preload=") ||
    arg === "--inspect" ||
    arg.startsWith("--inspect=") ||
    arg === "--inspect-brk" ||
    arg.startsWith("--inspect-brk=")
  ) {
    return true
  }
  if (
    !arg.startsWith("--") &&
    (arg.startsWith("-e") || arg.startsWith("-p") || arg.startsWith("-r"))
  ) {
    return true
  }
  return false
}

const SAFE_NODE_TEST_FILE_RE =
  /(?:^|\/)(?:[^/]+\.(?:test|spec)\.[cm]?[jt]sx?|test[_-][^/]+\.[cm]?[jt]sx?|(?:test|tests|__tests__)\/[^/]+\.[cm]?[jt]sx?)$/i

function isAllowedNodeTestInvocation(args: ReadonlyArray<string>): boolean {
  if (args.some(isForbiddenJsRuntimeCodeExecFlag)) {
    return false
  }
  if (args.includes("--test")) {
    return true
  }
  const firstPositional = args.find((a) => !a.startsWith("-"))
  if (!firstPositional) {
    return false
  }
  if (firstPositional.split(/[\\/]/).includes("..")) {
    return false
  }
  return SAFE_NODE_TEST_FILE_RE.test(firstPositional)
}

function isAllowedVerifyDirectCheckRunner(binBase: string, args: ReadonlyArray<string>): boolean {
  if (binBase === "vitest") {
    return !args.some(
      (a) =>
        a === "-u" ||
        a === "--update" ||
        a.startsWith("--update=") ||
        a === "--inspect" ||
        a.startsWith("--inspect=") ||
        a === "--inspect-brk"
    )
  }
  if (binBase === "tsc") {
    return args.includes("--noEmit")
  }
  if (binBase === "oxlint" || binBase === "eslint") {
    return !args.includes("--fix") && !args.includes("--fix-dangerously")
  }
  if (binBase === "biome") {
    return args[0] === "check" || args[0] === "ci"
  }
  if (binBase === "tear") {
    const sub = args[0]
    if (sub === "test" || sub === "doctor") return true
    if (sub === "export") return args.includes("--check")
    return false
  }
  if (binBase === "pytest") {
    return true
  }
  if (binBase === "python" || binBase === "python3") {
    return (
      args[0] === "-m" &&
      (args[1] === "pytest" || args[1] === "unittest") &&
      !args.some((a) => a === "-c" || (!a.startsWith("--") && a.startsWith("-c")))
    )
  }
  if (binBase === "node") {
    return isAllowedNodeTestInvocation(args)
  }
  if (binBase === "bun") {
    return (
      args[0] === "test" &&
      !args.includes("-u") &&
      !args.includes("--update-snapshots") &&
      !args.some(isForbiddenJsRuntimeCodeExecFlag)
    )
  }
  if (binBase === "deno") {
    return (
      args[0] === "test" &&
      !args.some(
        (a) =>
          isForbiddenJsRuntimeCodeExecFlag(a) ||
          a === "-A" ||
          a === "--allow-all" ||
          a === "--allow-write" ||
          a.startsWith("--allow-write=") ||
          a === "--allow-run" ||
          a.startsWith("--allow-run=") ||
          a === "--allow-net" ||
          a.startsWith("--allow-net=") ||
          a === "--allow-ffi" ||
          a.startsWith("--allow-ffi=")
      )
    )
  }
  if (binBase === "cargo") {
    return args[0] === "test" || args[0] === "check" || args[0] === "clippy"
  }
  if (binBase === "go") {
    return args[0] === "test" || args[0] === "vet"
  }
  if (binBase === "make") {
    return args.length > 0 && args.every((a) => a === "-n" || a === "test" || a === "check")
  }
  if (binBase === "coax") {
    return args[0] === "test" || args[0] === "check" || args[0] === "deps"
  }
  if (binBase === "diff" || binBase === "true" || binBase === "false") {
    return true
  }
  return false
}

function isAllowedVerifySegment(segment: string): {
  readonly allowed: boolean
  readonly reason?: string | undefined
} {
  if (isPotentiallyMutatingShellCommand(segment)) {
    return {
      allowed: false,
      reason: `Verify subagent blocked potentially mutating shell command: '${segment}'.`
    }
  }
  const tokenized = tokenizeVerifySegment(segment)
  if (!tokenized.ok || tokenized.tokens.length === 0) {
    return {
      allowed: false,
      reason: `Verify subagent blocked shell command with redirections or invalid syntax: '${segment}'.`
    }
  }
  const unwrapRes = stripLeadingVerifyWrappers(tokenized.tokens)
  if (!unwrapRes.ok) {
    return { allowed: false, reason: unwrapRes.reason }
  }
  const unwrapped = unwrapRes.tokens
  if (unwrapped.length === 0) {
    return { allowed: false, reason: "Verify subagent command resolved to empty invocation." }
  }
  const rawBin = unwrapped[0]!
  const binBase = path.basename(rawBin)
  const rest = unwrapped.slice(1)

  if (binBase === "cd" && rest.length === 1 && !rest[0]!.startsWith("-")) {
    return { allowed: true }
  }

  if (isReadOnlyShellCommand(unwrapped.join(" "))) {
    return { allowed: true }
  }

  if (isAllowedVerifyDirectCheckRunner(binBase, rest)) {
    return { allowed: true }
  }

  if (binBase === "pnpm" || binBase === "npm" || binBase === "yarn") {
    let idx = 0
    while (idx < rest.length) {
      const tok = rest[idx]!
      if (
        (tok === "--dir" ||
          tok === "-C" ||
          tok === "--filter" ||
          tok === "-F" ||
          tok === "--prefix") &&
        idx + 1 < rest.length
      ) {
        idx += 2
        continue
      }
      if (
        tok === "-r" ||
        tok === "--recursive" ||
        tok === "-s" ||
        tok === "--silent" ||
        tok === "--if-present" ||
        tok.startsWith("--dir=") ||
        tok.startsWith("--filter=") ||
        tok.startsWith("--prefix=")
      ) {
        idx += 1
        continue
      }
      break
    }
    const sub = rest[idx]
    if (!sub) {
      return { allowed: false, reason: `Missing subcommand for '${binBase}' in verify check.` }
    }
    if (sub === "exec") {
      const execBin = rest[idx + 1]
      if (!execBin) {
        return { allowed: false, reason: `Missing tool after '${binBase} exec' in verify check.` }
      }
      if (isAllowedVerifyDirectCheckRunner(path.basename(execBin), rest.slice(idx + 2))) {
        return { allowed: true }
      }
      return {
        allowed: false,
        reason: `Tool '${execBin}' is not on the read-only verify check allowlist.`
      }
    }
    const effectiveSub = sub === "run" ? rest[idx + 1] : sub
    const effectiveArgs = sub === "run" ? rest.slice(idx + 2) : rest.slice(idx + 1)
    if (!effectiveSub) {
      return {
        allowed: false,
        reason: `Missing script name after '${binBase} run' in verify check.`
      }
    }
    if (
      SAFE_VERIFY_SCRIPT_RE.test(effectiveSub) ||
      isAllowedVerifyDirectCheckRunner(effectiveSub, effectiveArgs)
    ) {
      return { allowed: true }
    }
    return {
      allowed: false,
      reason: `Script '${effectiveSub}' is not an allowed read-only verification check.`
    }
  }

  if (binBase === "bun") {
    if (rest.some(isForbiddenJsRuntimeCodeExecFlag)) {
      return {
        allowed: false,
        reason: "Code execution / preload flags are forbidden in verify checks."
      }
    }
    const sub = rest[0]
    if (sub === "test") {
      return !rest.includes("-u") && !rest.includes("--update-snapshots")
        ? { allowed: true }
        : { allowed: false, reason: "Snapshot update flags are forbidden in verify checks." }
    }
    if (sub === "x" && rest[1]) {
      return isAllowedVerifyDirectCheckRunner(path.basename(rest[1]), rest.slice(2))
        ? { allowed: true }
        : { allowed: false, reason: `Tool '${rest[1]}' is not allowed under 'bun x' in verify.` }
    }
    return {
      allowed: false,
      reason: `Command 'bun ${sub ?? ""}' is not on the read-only verify check allowlist.`
    }
  }

  if (binBase === "npx" && rest.includes("--no-install")) {
    const toolIdx = rest.findIndex((t) => !t.startsWith("-"))
    if (
      toolIdx >= 0 &&
      isAllowedVerifyDirectCheckRunner(path.basename(rest[toolIdx]!), rest.slice(toolIdx + 1))
    ) {
      return { allowed: true }
    }
  }

  return {
    allowed: false,
    reason: `Command '${binBase}' is prohibited for read-only 'verify' subagent; only read/grep/glob/list and read-only bash check commands are permitted.`
  }
}

function isAuthoritativeDirectCheckRunner(binBase: string, args: ReadonlyArray<string>): boolean {
  if (binBase === "diff" || binBase === "true" || binBase === "false") {
    return false
  }
  return isAllowedVerifyDirectCheckRunner(binBase, args)
}

function isAuthoritativeCheckSegment(segment: string): boolean {
  const tokenized = tokenizeVerifySegment(segment)
  if (!tokenized.ok || tokenized.tokens.length === 0) return false
  const unwrapRes = stripLeadingVerifyWrappers(tokenized.tokens)
  if (!unwrapRes.ok || unwrapRes.tokens.length === 0) return false
  const binBase = path.basename(unwrapRes.tokens[0]!)
  const rest = unwrapRes.tokens.slice(1)

  if (isAuthoritativeDirectCheckRunner(binBase, rest)) {
    return true
  }

  if (binBase === "pnpm" || binBase === "npm" || binBase === "yarn") {
    let idx = 0
    while (idx < rest.length) {
      const tok = rest[idx]!
      if (
        (tok === "--dir" ||
          tok === "-C" ||
          tok === "--filter" ||
          tok === "-F" ||
          tok === "--prefix") &&
        idx + 1 < rest.length
      ) {
        idx += 2
        continue
      }
      if (
        tok === "-r" ||
        tok === "--recursive" ||
        tok === "-s" ||
        tok === "--silent" ||
        tok === "--if-present" ||
        tok.startsWith("--dir=") ||
        tok.startsWith("--filter=") ||
        tok.startsWith("--prefix=")
      ) {
        idx += 1
        continue
      }
      break
    }
    const sub = rest[idx]
    if (!sub) return false
    if (sub === "exec") {
      const execBin = rest[idx + 1]
      return Boolean(
        execBin && isAuthoritativeDirectCheckRunner(path.basename(execBin), rest.slice(idx + 2))
      )
    }
    const effectiveSub = sub === "run" ? rest[idx + 1] : sub
    const effectiveArgs = sub === "run" ? rest.slice(idx + 2) : rest.slice(idx + 1)
    if (!effectiveSub) return false
    return (
      SAFE_VERIFY_SCRIPT_RE.test(effectiveSub) ||
      isAuthoritativeDirectCheckRunner(effectiveSub, effectiveArgs)
    )
  }

  if (binBase === "bun") {
    if (rest.some(isForbiddenJsRuntimeCodeExecFlag)) return false
    if (rest[0] === "test") {
      return !rest.includes("-u") && !rest.includes("--update-snapshots")
    }
    if (rest[0] === "x" && rest[1]) {
      return isAuthoritativeDirectCheckRunner(path.basename(rest[1]), rest.slice(2))
    }
    return false
  }

  if (binBase === "npx" && rest.includes("--no-install")) {
    const toolIdx = rest.findIndex((t) => !t.startsWith("-"))
    return (
      toolIdx >= 0 &&
      isAuthoritativeDirectCheckRunner(path.basename(rest[toolIdx]!), rest.slice(toolIdx + 1))
    )
  }

  return false
}

export function isVerifyReadOnlyBashCheckCommand(command: string): {
  readonly allowed: boolean
  readonly reason?: string | undefined
} {
  const split = splitVerifyShellChainSegments(command.trim())
  if (!split.ok) {
    return { allowed: false, reason: split.reason }
  }
  for (const seg of split.segments) {
    const res = isAllowedVerifySegment(seg)
    if (!res.allowed) return res
  }
  return { allowed: true }
}

/**
 * Returns `true` only when `command` is both read-only verify-safe AND invokes at least one
 * authoritative verification runner (test/check/typecheck/lint/verify/audit/doctest) across pure
 * `&&`-chained segments without exit-code-masking `||`, `;`, newline, or un-pipefailed `|` pipes.
 */
export function isAuthoritativeVerificationCheckCommand(command: string): boolean {
  const trimmed = command.trim()
  if (trimmed.length === 0 || !isVerifyReadOnlyBashCheckCommand(trimmed).allowed) {
    return false
  }
  const split = splitVerifyShellChainSegments(trimmed)
  if (!split.ok || split.hasExitMaskingChainOperator) return false
  return split.segments.some(isAuthoritativeCheckSegment)
}

export function parseVerifySubagentVerdict(rawText: string): {
  readonly passed: boolean
  readonly summary: string
  readonly gaps: ReadonlyArray<string>
} {
  const stripped = rawText
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/<think>[\s\S]*$/gi, "")
    .trim()
  const hasFailed = /\[VERIFY_FAILED\]/i.test(stripped)
  const hasPassed = /\[VERIFY_PASSED\]/i.test(stripped)
  const passed = hasPassed && !hasFailed
  const bulletedGaps = stripped
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^(?:[-*•]|\d+[.)])\s+/.test(line))
    .map((line) => line.replace(/^(?:[-*•]|\d+[.)])\s+/, "").trim())
    .filter((line) => line.length > 0)
    .slice(0, 12)
  const gaps =
    bulletedGaps.length > 0 || passed
      ? bulletedGaps
      : stripped
          .split(/\r?\n/)
          .map((line) => line.replace(/\[VERIFY_(?:FAILED|PASSED)\]/gi, "").trim())
          .filter((line) => line.length > 0)
          .slice(0, 6)
  return {
    passed,
    summary: stripped,
    gaps
  }
}
