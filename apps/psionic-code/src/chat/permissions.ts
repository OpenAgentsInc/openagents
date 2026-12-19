/**
 * Layer 2 — Unified agent permission modes, persisted rule loader, sealed `plan` mode &
 * `SealedPlanPermissionCeiling` capability envelopes, build-file mutation taint guard,
 * step-by-step `..` protected-root verification, and Layer 4 `evaluatePermission()` bridge.
 *
 * Accepts `"ask"` as an ergonomic alias for `"manual"` alongside all canonical Layer 4
 * `PermissionMode` values (`auto`, `manual`, `acceptEdits`, `dontAsk`,
 * `bypassPermissions`) plus sealed read-only `"plan"` mode evaluation (#14906).
 */
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  PROTECTED_WORKSPACE_ROOTS,
  checkStepByStepProtectedPath,
  confineToAllowedRoots,
  type ProtectedPathStepCheckOptions,
  type ProtectedPathStepCheckResult
} from "@openagentsinc/agent/tools/workspace/pathConfinement.ts"
import { isReadOnlyShellCommand } from "@openagentsinc/agent/tools/workspace/shellReadOnly.ts"
import {
  PermissionBehavior,
  PermissionDecisionReason,
  evaluatePermission,
  evaluateShellCommandRules,
  extractBlanketDeniedToolNames,
  isCredentialFilePath,
  isPathWithinAllowedDirs,
  isProtectedConfigOrHookPath,
  normalizePermissionMode,
  parseShellCommandAst,
  type ParsedShellCommand,
  type PermissionDecision,
  type PermissionMode,
  type PermissionRequest,
  type PermissionRule,
  type PermissionRuleSource,
  type TrustedSkillProvenance,
  type TrustedSkillSource
} from "../contracts/permission.ts"
import {
  attributeToolCallToTrustedSkill,
  resolveTrustedSkillProvenance,
  resolveTrustedSkillsProvenanceList,
  withTrustedSkillApprovalProvenance
} from "../permissions/trustedSkills.ts"

export {
  PROTECTED_WORKSPACE_ROOTS,
  attributeToolCallToTrustedSkill,
  checkStepByStepProtectedPath,
  evaluatePermission,
  extractBlanketDeniedToolNames,
  isCredentialFilePath,
  isPathWithinAllowedDirs,
  isProtectedConfigOrHookPath,
  normalizePermissionMode,
  resolveTrustedSkillProvenance,
  resolveTrustedSkillsProvenanceList,
  withTrustedSkillApprovalProvenance,
  type PermissionDecision,
  type PermissionMode,
  type PermissionRequest,
  type PermissionRule,
  type PermissionRuleSource,
  type ProtectedPathStepCheckOptions,
  type ProtectedPathStepCheckResult,
  type TrustedSkillProvenance,
  type TrustedSkillSource
}

export const AgentPermissionMode = Schema.Literals([
  "auto",
  "ask",
  "manual",
  "acceptEdits",
  "dontAsk",
  "bypassPermissions"
])
export type AgentPermissionMode = typeof AgentPermissionMode.Type

/** Extended permission mode union including sealed read-only `"plan"` mode (#14906). */
export type ExtendedAgentPermissionMode = AgentPermissionMode | "plan"

export type ToolApprovalDecisionKind = "allow" | "allow-session" | "deny"

/**
 * Legacy string decision union kept backward-compatible for existing callers
 * (`chatApp.ts`, `session.ts`, `mailbox.ts`, `daemon/server.ts`) until Wave 2
 * migrates them to `StructuredToolApprovalDecision` / `ToolApprovalResult`.
 */
export type ToolApprovalDecision = ToolApprovalDecisionKind

export const PermissionUpdateScope = Schema.Literals([
  "session",
  "localSettings",
  "projectSettings",
  "userSettings"
])
export type PermissionUpdateScope = typeof PermissionUpdateScope.Type

export interface PermissionUpdate {
  readonly action: "addRule" | "removeRule" | "setMode"
  readonly rule?: PermissionRule | undefined
  readonly scope?: PermissionUpdateScope | undefined
  readonly mode?: AgentPermissionMode | undefined
}

/**
 * Structured tool approval decision carrying inline model feedback (on BOTH
 * `allow` and `deny`), editable/persisted permission updates, optional amended
 * tool input, and optional permission-mode transitions (e.g. `Shift+Tab` -> `acceptEdits`).
 */
export interface StructuredToolApprovalDecision {
  readonly kind: ToolApprovalDecisionKind
  readonly feedback?: string | undefined
  readonly permissionUpdates?: ReadonlyArray<PermissionUpdate> | undefined
  readonly updatedInput?: Readonly<Record<string, unknown>> | undefined
  readonly switchToMode?: AgentPermissionMode | undefined
}

export type ToolApprovalResult = ToolApprovalDecision | StructuredToolApprovalDecision

export interface ToolApprovalRequest {
  readonly toolName: string
  readonly summary: string
  readonly rawArgs: string
  readonly reason?: string | undefined
  /** Optional worker attribution when a subagent/teammate bubbles a permission request to the leader. */
  readonly workerId?: string | undefined
  readonly workerName?: string | undefined
  /** Optional host-verified trusted skill provenance active in the current session. */
  readonly trustedSkills?: ReadonlyArray<TrustedSkillProvenance> | undefined
  /** Optional host-verified trusted skill provenance attributed to this specific tool call. */
  readonly matchedTrustedSkill?: TrustedSkillProvenance | undefined
}

export type ToolApprovalHandler = (request: ToolApprovalRequest) => Promise<ToolApprovalDecision>

export type StructuredToolApprovalHandler = (
  request: ToolApprovalRequest
) => Promise<ToolApprovalResult>

/**
 * Normalize either a legacy string `ToolApprovalDecision` or a structured
 * `StructuredToolApprovalDecision` into canonical structured form.
 */
export function normalizeToolApprovalDecision(
  result: ToolApprovalResult
): StructuredToolApprovalDecision {
  if (typeof result === "string") {
    return { kind: result }
  }
  const trimmedFeedback = result.feedback?.trim()
  return {
    kind: result.kind,
    ...(trimmedFeedback && trimmedFeedback.length > 0 ? { feedback: trimmedFeedback } : {}),
    ...(result.permissionUpdates && result.permissionUpdates.length > 0
      ? { permissionUpdates: result.permissionUpdates }
      : {}),
    ...(result.updatedInput !== undefined ? { updatedInput: result.updatedInput } : {}),
    ...(result.switchToMode !== undefined ? { switchToMode: result.switchToMode } : {})
  }
}

/**
 * Extract the legacy string `ToolApprovalDecision` from a `ToolApprovalResult`.
 */
export function toLegacyToolApprovalDecision(result: ToolApprovalResult): ToolApprovalDecision {
  return typeof result === "string" ? result : result.kind
}

/**
 * Format user approval/denial feedback into a model-visible directive string
 * ready to be appended to the `tool_result` content on BOTH `allow` and `deny`.
 */
export function formatApprovalFeedbackForModel(
  result: ToolApprovalResult,
  toolName: string
): string | undefined {
  const normalized = normalizeToolApprovalDecision(result)
  if (!normalized.feedback) return undefined
  if (normalized.kind === "deny") {
    return `User denied ${toolName} with feedback: ${normalized.feedback}`
  }
  return `User approved ${toolName} with guidance: ${normalized.feedback}`
}

/**
 * Parse a user-entered permission mode string (case-insensitive), preserving `"ask"`
 * when entered as `"ask"` and returning canonical camelCase for `"acceptEdits"`,
 * `"dontAsk"`, and `"bypassPermissions"`.
 */
export function parseAgentPermissionMode(raw: string): AgentPermissionMode | undefined {
  const lower = raw.trim().toLowerCase()
  switch (lower) {
    case "auto":
      return "auto"
    case "ask":
      return "ask"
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
    case "bypasspermissions":
    case "bypass-permissions":
    case "bypass_permissions":
      return "bypassPermissions"
    default:
      return undefined
  }
}

/**
 * Convert an `AgentPermissionMode` (including the `"ask"` alias) into the canonical
 * Layer 4 `PermissionMode` consumed by `evaluatePermission()`.
 */
export function toContractPermissionMode(mode: AgentPermissionMode): PermissionMode {
  return mode === "ask" ? "manual" : mode
}

export function nextPermissionMode(current: AgentPermissionMode): AgentPermissionMode {
  return Match.value(current).pipe(
    Match.when("bypassPermissions", () => "ask" as const),
    Match.when("auto", () => "ask" as const),
    Match.when("ask", () => "bypassPermissions" as const),
    Match.when("manual", () => "bypassPermissions" as const),
    Match.when("acceptEdits", () => "ask" as const),
    Match.when("dontAsk", () => "bypassPermissions" as const),
    Match.exhaustive
  )
}

export function formatPermissionModeLabel(mode: AgentPermissionMode): string {
  return Match.value(mode).pipe(
    Match.when("auto", () => "auto"),
    Match.when("ask", () => "ask before edits"),
    Match.when("manual", () => "manual (ask before edits)"),
    Match.when("acceptEdits", () => "acceptEdits (auto file edits)"),
    Match.when("dontAsk", () => "dontAsk (deny unapproved)"),
    Match.when("bypassPermissions", () => "bypassPermissions (rules only)"),
    Match.exhaustive
  )
}

export function permissionModeRank(mode: AgentPermissionMode): number {
  return Match.value(currentModeToAgentMode(mode)).pipe(
    Match.when("bypassPermissions", () => -1),
    Match.when("auto", () => 0),
    Match.when("acceptEdits", () => 1),
    Match.when("ask", () => 2),
    Match.when("manual", () => 2),
    Match.when("dontAsk", () => 3),
    Match.exhaustive
  )
}

function currentModeToAgentMode(mode: AgentPermissionMode): AgentPermissionMode {
  return mode
}

/**
 * Enforces a strict security floor: a child session can only be equal to or MORE restrictive
 * than its parent (`dontAsk` > `ask`/`manual` > `acceptEdits` > `auto` > `bypassPermissions`),
 * never silently escalating toward less restrictive modes.
 */
export function enforcePermissionFloor(
  floor: AgentPermissionMode,
  requested?: AgentPermissionMode
): AgentPermissionMode {
  if (requested === undefined) return floor
  return permissionModeRank(requested) >= permissionModeRank(floor) ? requested : floor
}

export function isFileEditToolName(name: string): boolean {
  return name === "write" || name === "edit" || name === "patch" || name === "notebook_edit"
}

export function isMutatingToolName(name: string, readOnly: boolean): boolean {
  if (readOnly) return false
  return (
    name === "write" ||
    name === "edit" ||
    name === "patch" ||
    name === "notebook_edit" ||
    name === "bash" ||
    name.startsWith("mcp__")
  )
}

export interface FilePathConfinementOptions {
  readonly filePath: string
  readonly cwd: string
  readonly additionalDirs?: ReadonlyArray<string> | undefined
}

export interface FilePathConfinementResult {
  readonly allowed: boolean
  readonly reason?: string | undefined
}

/**
 * Verify that `filePath` resolves inside `cwd` OR any canonicalized directory in
 * `additionalDirs` (`--add-dir` / `/add-dir`), rejecting `..` traversal, non-confluent
 * `symlink/..` escapes, and dangling-symlink escapes.
 */
export function checkFilePathConfinement(
  options: FilePathConfinementOptions
): FilePathConfinementResult {
  if (!isPathWithinAllowedDirs(options.filePath, options.cwd, options.additionalDirs)) {
    return {
      allowed: false,
      reason: `Path '${options.filePath}' escapes workspace '${options.cwd}'${
        options.additionalDirs && options.additionalDirs.length > 0
          ? ` and additionalDirs (${options.additionalDirs.join(", ")})`
          : ""
      }.`
    }
  }
  if (fs.existsSync(options.cwd)) {
    try {
      confineToAllowedRoots(options.cwd, options.filePath, options.additionalDirs)
    } catch (err) {
      return {
        allowed: false,
        reason: err instanceof Error ? err.message : String(err)
      }
    }
  }
  return { allowed: true }
}

// ============================================================================
// RE-07 (#14906): Safe `/dev/null` & `/tmp/*` (no `..`) Plan-Mode Redirects,
// Shell Escape Auto-Approval Rejections, Build-File Taint Guard, &
// Immutable `SealedPlanPermissionCeiling`
// ============================================================================

const SAFE_PLAN_DEV_REDIRECTS: ReadonlySet<string> = new Set([
  "/dev/null",
  "/dev/stdout",
  "/dev/stderr",
  "&1",
  "&2"
])

const SAFE_STDOUT_STDERR_REDIRECT_OPS: ReadonlySet<string> = new Set([
  ">",
  ">>",
  ">|",
  "1>",
  "1>>",
  "1>|",
  "2>",
  "2>>",
  "2>|",
  "&>",
  "&>>"
])

function verifyNoExternalSymlinkUnderTmp(absTmpTarget: string): boolean {
  const realTmpRoot = fs.existsSync("/tmp") ? fs.realpathSync("/tmp") : "/tmp"
  const relAfterTmp = absTmpTarget.slice("/tmp/".length)
  const segments = relAfterTmp.split("/").filter((s) => s.length > 0)
  if (segments.length === 0) return false

  let cur = realTmpRoot
  for (const seg of segments) {
    if (seg === "." || seg === "..") return false
    const next = path.join(cur, seg)
    let stat: fs.Stats | undefined
    try {
      stat = fs.lstatSync(next)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code
      if (code === "ELOOP") return false
      stat = undefined
    }
    if (!stat) {
      cur = next
      continue
    }
    if (stat.isSymbolicLink()) {
      try {
        const rawLink = fs.readlinkSync(next)
        const resolved = path.resolve(path.dirname(next), rawLink)
        const relToRealTmp = path.relative(realTmpRoot, resolved)
        const relToSlashTmp = path.relative("/tmp", resolved)
        const insideTmp =
          (relToRealTmp !== "" &&
            !relToRealTmp.startsWith("..") &&
            !path.isAbsolute(relToRealTmp)) ||
          (relToSlashTmp !== "" &&
            !relToSlashTmp.startsWith("..") &&
            !path.isAbsolute(relToSlashTmp))
        if (!insideTmp) return false
        cur = resolved
      } catch {
        return false
      }
      continue
    }
    cur = next
  }
  return true
}

/**
 * Returns `true` when `target` is a safe stdout/stderr redirect destination permitted on
 * read-only `plan` mode shell commands (`/dev/null`, `/dev/stdout`, `/dev/stderr`, `&1`, `&2`,
 * or `/tmp/<subpath>` with zero `..` segments, zero shell expansions, and zero external symlinks).
 */
export function isSafePlanRedirectTarget(target: string): boolean {
  const trimmed = target.trim()
  if (trimmed.length === 0 || trimmed.includes("\0")) return false
  const unquoted =
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
      ? trimmed.slice(1, -1)
      : trimmed
  if (SAFE_PLAN_DEV_REDIRECTS.has(unquoted)) return true
  if (!unquoted.startsWith("/tmp/")) return false
  if (/[\s$`*?[\]{}~\\;|&<>()]/.test(unquoted)) return false

  const rawParts = unquoted.split("/")
  if (rawParts.some((p) => p === "..")) return false
  const nonEmptyAfterTmp = rawParts.slice(2).filter((p) => p.length > 0 && p !== ".")
  if (nonEmptyAfterTmp.length === 0) return false

  return verifyNoExternalSymlinkUnderTmp(`/tmp/${nonEmptyAfterTmp.join("/")}`)
}

/**
 * Returns `true` when `command` is a strictly read-only shell command (or read-only pipeline)
 * whose only write redirections target `/dev/null` or safe `/tmp/*` (no `..`) paths.
 */
export function isSafePlanModeShellCommand(command: string): boolean {
  const trimmed = command.trim()
  if (trimmed.length === 0) return false
  if (isReadOnlyShellCommand(trimmed)) return true

  const escapeCheck = detectShellAutoApprovalEscape(trimmed, {
    allowExplicitSafeChaining: true,
    allowedSegmentMatcher: (sub) => isReadOnlyShellCommand(sub.command)
  })
  if (escapeCheck.escaped) return false

  const ast = parseShellCommandAst(trimmed)
  if (
    ast.hasParseError ||
    ast.hasSubstitution ||
    ast.hasSubshell ||
    ast.hasHeredoc ||
    ast.commands.length === 0
  ) {
    return false
  }

  for (const sub of ast.commands) {
    if (sub.envAssignments.length > 0) return false
    if (!isReadOnlyShellCommand(sub.command)) return false
    for (const redir of sub.redirects) {
      if (!redir.isWrite) {
        return false
      }
      const opWithFd = `${redir.fd ?? ""}${redir.operator}`
      if (
        !SAFE_STDOUT_STDERR_REDIRECT_OPS.has(opWithFd) &&
        !SAFE_STDOUT_STDERR_REDIRECT_OPS.has(redir.operator)
      ) {
        return false
      }
      if (!isSafePlanRedirectTarget(redir.target)) {
        return false
      }
    }
  }
  return true
}

export type ShellAutoApprovalEscapeKind =
  | "parse_error"
  | "command_substitution"
  | "backtick_substitution"
  | "process_substitution"
  | "subshell"
  | "eval"
  | "shell_c"
  | "unsafe_chaining"

export interface ShellAutoApprovalEscapeCheck {
  readonly escaped: boolean
  readonly kind?: ShellAutoApprovalEscapeKind | undefined
  readonly detail?: string | undefined
}

const SHELL_INTERPRETER_BINS: ReadonlySet<string> = new Set([
  "sh",
  "bash",
  "zsh",
  "dash",
  "ksh",
  "fish",
  "ash",
  "csh",
  "tcsh"
])

const TRANSPARENT_EXEC_WRAPPERS: ReadonlySet<string> = new Set([
  "env",
  "command",
  "builtin",
  "nohup",
  "nice",
  "time",
  "exec"
])

function scanQuoteAwareRawShellEscapes(
  src: string
): ShellAutoApprovalEscapeCheck | undefined {
  let i = 0
  while (i < src.length) {
    const ch = src[i]!
    if (ch === "\\") {
      i += 2
      continue
    }
    if (ch === "'") {
      const close = src.indexOf("'", i + 1)
      if (close === -1) {
        return { escaped: true, kind: "parse_error", detail: "Unterminated single quote" }
      }
      i = close + 1
      continue
    }
    if (ch === "$" && src[i + 1] === "'") {
      i += 2
      let closed = false
      while (i < src.length) {
        if (src[i] === "\\") {
          i += 2
          continue
        }
        if (src[i] === "'") {
          i += 1
          closed = true
          break
        }
        i += 1
      }
      if (!closed) {
        return { escaped: true, kind: "parse_error", detail: "Unterminated ANSI-C quote" }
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
          return {
            escaped: true,
            kind: "command_substitution",
            detail: "Command substitution $(...) inside double quotes"
          }
        }
        if (dch === "`") {
          return {
            escaped: true,
            kind: "backtick_substitution",
            detail: "Backtick command substitution inside double quotes"
          }
        }
        if (dch === '"') {
          i += 1
          closedDq = true
          break
        }
        i += 1
      }
      if (!closedDq) {
        return { escaped: true, kind: "parse_error", detail: "Unterminated double quote" }
      }
      continue
    }
    if (ch === "#") {
      if (i === 0 || src[i - 1] === " " || src[i - 1] === "\t" || src[i - 1] === "\n") {
        const nl = src.indexOf("\n", i)
        i = nl === -1 ? src.length : nl + 1
        continue
      }
    }
    if (ch === "$" && src[i + 1] === "(") {
      return {
        escaped: true,
        kind: "command_substitution",
        detail: "Command substitution $(...) cannot be auto-approved via prefix rules"
      }
    }
    if (ch === "`") {
      return {
        escaped: true,
        kind: "backtick_substitution",
        detail: "Backtick command substitution `...` cannot be auto-approved via prefix rules"
      }
    }
    if ((ch === "<" || ch === ">" || ch === "=") && src[i + 1] === "(") {
      if (ch !== "=" || i === 0 || /[\s=:]/.test(src[i - 1]!)) {
        return {
          escaped: true,
          kind: "process_substitution",
          detail: `Process substitution ${ch}(...) cannot be auto-approved via prefix rules`
        }
      }
    }
    i += 1
  }
  return undefined
}

function unwrapSubcommandArgv(argv: ReadonlyArray<string>): ReadonlyArray<string> {
  let idx = 0
  while (idx < argv.length) {
    const raw = argv[idx]!
    const base = (raw.includes("/") ? (raw.split("/").pop() ?? raw) : raw).toLowerCase()
    if (!TRANSPARENT_EXEC_WRAPPERS.has(base)) {
      break
    }
    idx += 1
    while (idx < argv.length) {
      const tok = argv[idx]!
      if (tok === "--") {
        idx += 1
        break
      }
      if (tok.startsWith("-") || /^[A-Za-z_][A-Za-z0-9_]*=/.test(tok)) {
        idx += 1
        continue
      }
      break
    }
  }
  return argv.slice(idx)
}

function detectEvalOrShellDashC(sub: ParsedShellCommand): ShellAutoApprovalEscapeCheck | undefined {
  const unwrapped = unwrapSubcommandArgv(sub.argv)
  if (unwrapped.length === 0) return undefined
  const rawExe = unwrapped[0]!
  const baseExe = (rawExe.includes("/") ? (rawExe.split("/").pop() ?? rawExe) : rawExe).toLowerCase()

  if (baseExe === "eval") {
    return {
      escaped: true,
      kind: "eval",
      detail: "'eval' execution escape cannot be auto-approved via prefix rules"
    }
  }

  if (SHELL_INTERPRETER_BINS.has(baseExe)) {
    for (let i = 1; i < unwrapped.length; i += 1) {
      const arg = unwrapped[i]!
      if (arg === "--") break
      if (arg === "-c" || arg === "--command" || /^-[a-zA-Z]*c[a-zA-Z]*$/.test(arg)) {
        return {
          escaped: true,
          kind: "shell_c",
          detail: `'${baseExe} ${arg}' subshell execution cannot be auto-approved via prefix rules`
        }
      }
      if (!arg.startsWith("-")) break
    }
  }
  return undefined
}

export interface DetectShellAutoApprovalEscapeOptions {
  /**
   * When `true`, allows `;`, `\n`, `&&`, `||`, `|` chaining ONLY if every parsed top-level
   * segment passes `allowedSegmentMatcher` with zero background `&`, subshells, or parse errors.
   * Defaults to `false` (rejects all multi-command chaining).
   */
  readonly allowExplicitSafeChaining?: boolean | undefined
  readonly allowedSegmentMatcher?: ((sub: ParsedShellCommand) => boolean) | undefined
}

/**
 * Unconditionally detects command substitution (`$(...)`), backticks (`` `...` ``), process
 * substitution (`<(...)`, `>(...)`, `=(...)`), subshells, `eval`, `sh/bash/zsh -c`, and
 * unparsed/unmatched `\n` / `;` / `&&` / `||` chaining so prefix rules and sealed plan
 * ceilings never auto-approve shell injection escapes.
 */
export function detectShellAutoApprovalEscape(
  command: string,
  options: DetectShellAutoApprovalEscapeOptions = {}
): ShellAutoApprovalEscapeCheck {
  const trimmed = command.trim()
  if (trimmed.length === 0) {
    return { escaped: true, kind: "parse_error", detail: "Empty shell command" }
  }

  const rawScan = scanQuoteAwareRawShellEscapes(trimmed)
  if (rawScan) return rawScan

  const ast = parseShellCommandAst(trimmed)
  if (ast.hasParseError) {
    return {
      escaped: true,
      kind: "parse_error",
      detail: ast.parseError ?? "Malformed shell syntax"
    }
  }
  if (ast.hasSubstitution) {
    return {
      escaped: true,
      kind: "command_substitution",
      detail: "Shell command/process substitution detected"
    }
  }
  if (ast.hasSubshell) {
    return {
      escaped: true,
      kind: "subshell",
      detail: "Subshell group (...) cannot be auto-approved via prefix rules"
    }
  }
  if (ast.commands.length === 0) {
    return {
      escaped: true,
      kind: "parse_error",
      detail: "No executable shell segment parsed"
    }
  }

  for (const sub of ast.commands) {
    if (sub.origin !== "top-level") {
      return {
        escaped: true,
        kind: "command_substitution",
        detail: `Nested '${sub.origin}' command cannot be auto-approved`
      }
    }
    const evalOrDashC = detectEvalOrShellDashC(sub)
    if (evalOrDashC) return evalOrDashC
  }

  const hasMultipleOrChained =
    ast.isCompound ||
    ast.commands.length > 1 ||
    /[\r\n]/.test(trimmed) ||
    ast.commands.some((c) => c.precededBy !== undefined)

  // Reject background `&` unconditionally in prefix auto-approval
  if (ast.commands.some((c) => c.precededBy === "&") || /(?:^|[^&])&\s*$/.test(trimmed)) {
    return {
      escaped: true,
      kind: "unsafe_chaining",
      detail: "Background '&' chaining cannot be auto-approved via prefix rules"
    }
  }

  if (hasMultipleOrChained) {
    if (!options.allowExplicitSafeChaining || !options.allowedSegmentMatcher) {
      return {
        escaped: true,
        kind: "unsafe_chaining",
        detail: "Command chaining (newline/;/&&/||/|) outside single prefix segment"
      }
    }
    for (const sub of ast.commands) {
      if (!options.allowedSegmentMatcher(sub)) {
        return {
          escaped: true,
          kind: "unsafe_chaining",
          detail: `Chained segment '${sub.command}' is outside allowed command prefixes`
        }
      }
    }
  } else if (options.allowedSegmentMatcher && !options.allowedSegmentMatcher(ast.commands[0]!)) {
    return {
      escaped: true,
      kind: "unsafe_chaining",
      detail: `Command '${ast.commands[0]!.command}' is outside allowed command prefixes`
    }
  }

  return { escaped: false }
}

// ============================================================================
// Build-File Mutation Taint Guard (Gemini CLI defense-in-depth, #14906)
// ============================================================================

export const BUILD_CONFIG_BASENAMES: ReadonlySet<string> = new Set([
  "package.json",
  "makefile",
  "gnumakefile",
  "justfile",
  "taskfile.yml",
  "taskfile.yaml",
  "cargo.toml",
  "build.rs",
  "pyproject.toml",
  "setup.py",
  "setup.cfg",
  "tox.ini",
  "noxfile.py",
  "pom.xml",
  "gradlew",
  "gradlew.bat",
  "mvnw",
  "mvnw.cmd",
  ".gitmodules",
  "cmakelists.txt",
  "workspace",
  "workspace.bazel",
  "build.bazel",
  "flake.nix",
  "shell.nix"
])

export function isBuildConfigFilePath(filePath: string): boolean {
  const trimmed = filePath.trim().replace(/\\/g, "/").replace(/\/+$/, "")
  if (trimmed.length === 0) return false
  const base = (trimmed.split("/").pop() ?? trimmed).toLowerCase()
  if (BUILD_CONFIG_BASENAMES.has(base)) return true
  if (base.startsWith("build.gradle") || base.startsWith("settings.gradle")) return true
  if (/^\.github\/workflows\/.+\.ya?ml$/i.test(trimmed)) return true
  return false
}

const JS_PKG_RUNNERS: ReadonlySet<string> = new Set(["npm", "pnpm", "yarn", "bun"])
const DIRECT_EXEC_RUNNERS: ReadonlySet<string> = new Set([
  "npx",
  "pnpx",
  "bunx",
  "make",
  "gmake",
  "cmake",
  "ninja",
  "just",
  "task",
  "pytest",
  "py.test",
  "tox",
  "nox",
  "gradle",
  "gradlew",
  "mvn",
  "mvnw",
  "bazel",
  "bazelisk",
  "vitest",
  "jest",
  "mocha",
  "ava"
])

const NON_EXECUTING_PKG_SUBCOMMANDS: ReadonlySet<string> = new Set([
  "view",
  "info",
  "list",
  "ls",
  "why",
  "outdated",
  "help",
  "--version",
  "-v"
])

/**
 * Returns `true` if `command` invokes a build, package-install, test, or submodule runner
 * that could execute build scripts modified earlier in the session (`package.json`,
 * `Makefile`, `Cargo.toml`, `pyproject.toml`, `build.gradle*`, `.gitmodules`).
 */
export function isBuildOrTestRunnerCommand(command: string): boolean {
  const trimmed = command.trim()
  if (trimmed.length === 0) return false
  const ast = parseShellCommandAst(trimmed)
  if (ast.hasParseError) return true

  for (const sub of ast.commands) {
    const argv = unwrapSubcommandArgv(sub.argv)
    if (argv.length === 0) continue
    const rawExe = argv[0]!
    const baseExe = (rawExe.includes("/") ? (rawExe.split("/").pop() ?? rawExe) : rawExe).toLowerCase()
    const args = argv.slice(1)

    if (DIRECT_EXEC_RUNNERS.has(baseExe)) {
      return true
    }

    if (JS_PKG_RUNNERS.has(baseExe)) {
      const nonFlagArgs = args.filter((a) => !a.startsWith("-"))
      const firstSub = nonFlagArgs[0]?.toLowerCase()
      if (!firstSub) return true
      if (!NON_EXECUTING_PKG_SUBCOMMANDS.has(firstSub)) {
        return true
      }
    }

    if (baseExe === "cargo") {
      const subCmd = args.find((a) => !a.startsWith("-"))?.toLowerCase()
      if (
        !subCmd ||
        subCmd === "build" ||
        subCmd === "test" ||
        subCmd === "run" ||
        subCmd === "check" ||
        subCmd === "clippy" ||
        subCmd === "bench" ||
        subCmd === "install"
      ) {
        return true
      }
    }

    if (baseExe === "python" || baseExe === "python3" || baseExe === "uv" || baseExe === "poetry" || baseExe === "pdm" || baseExe === "pip" || baseExe === "pip3") {
      const joined = args.join(" ").toLowerCase()
      if (
        /\b(?:pytest|unittest|setup\.py|install|build|run|sync|tox|nox)\b/.test(joined)
      ) {
        return true
      }
    }

    if (baseExe === "git") {
      const nonFlagArgs = args.filter((a) => !a.startsWith("-"))
      if (nonFlagArgs[0]?.toLowerCase() === "submodule") {
        return true
      }
    }
  }

  return false
}

/**
 * Tracks session mutations to build-configuration files (`package.json`, `Makefile`,
 * `Cargo.toml`, `pyproject.toml`, `build.gradle*`, `.gitmodules`) so `"allow-session"` /
 * `"always allow"` wildcards cannot silently auto-execute build/test runners without
 * explicit user confirmation.
 */
export class BuildFileTaintTracker {
  private readonly taintedPaths = new Set<string>()

  recordFileMutation(filePath: string): boolean {
    const trimmed = filePath.trim()
    if (!isBuildConfigFilePath(trimmed)) return false
    const norm = trimmed.replace(/\\/g, "/")
    this.taintedPaths.add(norm)
    return true
  }

  recordToolCallMutation(
    toolName: string,
    inputOrRawArgs: unknown
  ): boolean {
    const lower = toolName.trim().toLowerCase()
    const record = extractInputObject(inputOrRawArgs)
    if (isFileEditToolName(lower)) {
      const target = extractTargetPathFromRecord(record, typeof inputOrRawArgs === "string" ? inputOrRawArgs : undefined)
      if (target) {
        return this.recordFileMutation(target)
      }
      return false
    }
    if (lower === "bash") {
      const cmd =
        record && typeof record["command"] === "string"
          ? record["command"]
          : typeof inputOrRawArgs === "string"
            ? inputOrRawArgs
            : undefined
      if (!cmd) return false
      const ast = parseShellCommandAst(cmd)
      let recorded = false
      for (const sub of ast.commands) {
        for (const redir of sub.redirects) {
          if (redir.isWrite && this.recordFileMutation(redir.target)) {
            recorded = true
          }
        }
      }
      return recorded
    }
    return false
  }

  isTainted(): boolean {
    return this.taintedPaths.size > 0
  }

  getTaintedFiles(): ReadonlyArray<string> {
    return [...this.taintedPaths]
  }

  acknowledgeAndClear(specificFiles?: ReadonlyArray<string>): void {
    if (!specificFiles || specificFiles.length === 0) {
      this.taintedPaths.clear()
      return
    }
    for (const f of specificFiles) {
      this.taintedPaths.delete(f.trim().replace(/\\/g, "/"))
    }
  }
}

// ============================================================================
// Sealed Plan Permission Ceilings (`SealedPlanPermissionCeiling`, #14906)
// ============================================================================

export interface SealedPlanPermissionCeilingSpec {
  readonly planId?: string | undefined
  readonly planText?: string | undefined
  readonly allowedWriteGlobs: ReadonlyArray<string>
  readonly allowedBashPrefixes: ReadonlyArray<string>
  readonly networkAllowlist: ReadonlyArray<string>
  readonly allowReadOnlyTools?: boolean | undefined
}

export interface SealedPlanPermissionCeiling {
  readonly version: 1
  readonly planId: string
  readonly planContentSha256: string
  readonly envelopeSha256: string
  readonly sealedAtMs: number
  readonly allowedWriteGlobs: ReadonlyArray<string>
  readonly allowedBashPrefixes: ReadonlyArray<string>
  readonly networkAllowlist: ReadonlyArray<string>
  readonly allowReadOnlyTools: boolean
}

function sha256Hex(content: string): string {
  return crypto.createHash("sha256").update(content, "utf8").digest("hex")
}

function normalizeFrozenStringList(items: ReadonlyArray<string>): ReadonlyArray<string> {
  const out: Array<string> = []
  const seen = new Set<string>()
  for (const raw of items) {
    const trimmed = raw.trim()
    if (trimmed.length > 0 && !seen.has(trimmed)) {
      seen.add(trimmed)
      out.push(trimmed)
    }
  }
  return Object.freeze(out)
}

function computeCeilingEnvelopeDigest(fields: {
  readonly version: 1
  readonly planId: string
  readonly planContentSha256: string
  readonly sealedAtMs: number
  readonly allowedWriteGlobs: ReadonlyArray<string>
  readonly allowedBashPrefixes: ReadonlyArray<string>
  readonly networkAllowlist: ReadonlyArray<string>
  readonly allowReadOnlyTools: boolean
}): string {
  const canonicalPayload = JSON.stringify({
    version: fields.version,
    planId: fields.planId,
    planContentSha256: fields.planContentSha256,
    sealedAtMs: fields.sealedAtMs,
    allowedWriteGlobs: [...fields.allowedWriteGlobs],
    allowedBashPrefixes: [...fields.allowedBashPrefixes],
    networkAllowlist: [...fields.networkAllowlist],
    allowReadOnlyTools: fields.allowReadOnlyTools
  })
  return sha256Hex(canonicalPayload)
}

/**
 * Freeze an immutable `SealedPlanPermissionCeiling` capability envelope when a plan is
 * approved, binding `allowedWriteGlobs`, `allowedBashPrefixes`, `networkAllowlist`, and
 * `planContentSha256` under a verifiable `envelopeSha256` digest.
 */
export function createSealedPlanPermissionCeiling(
  spec: SealedPlanPermissionCeilingSpec,
  nowMs: number = Date.now()
): SealedPlanPermissionCeiling {
  const planId = (spec.planId?.trim() || `plan-${crypto.randomBytes(6).toString("hex")}`)
  const planContentSha256 = sha256Hex(spec.planText ?? "")
  const allowedWriteGlobs = normalizeFrozenStringList(spec.allowedWriteGlobs)
  const allowedBashPrefixes = normalizeFrozenStringList(spec.allowedBashPrefixes)
  const networkAllowlist = normalizeFrozenStringList(
    spec.networkAllowlist.map((h) => h.trim().toLowerCase())
  )
  const allowReadOnlyTools = spec.allowReadOnlyTools !== false
  const sealedAtMs = Math.floor(nowMs)

  const envelopeSha256 = computeCeilingEnvelopeDigest({
    version: 1,
    planId,
    planContentSha256,
    sealedAtMs,
    allowedWriteGlobs,
    allowedBashPrefixes,
    networkAllowlist,
    allowReadOnlyTools
  })

  return Object.freeze({
    version: 1 as const,
    planId,
    planContentSha256,
    envelopeSha256,
    sealedAtMs,
    allowedWriteGlobs,
    allowedBashPrefixes,
    networkAllowlist,
    allowReadOnlyTools
  })
}

/**
 * Constant-time SHA-256 integrity verification of a `SealedPlanPermissionCeiling` (and optional
 * `expectedPlanText` match against `planContentSha256`).
 */
export function verifySealedPlanPermissionCeiling(
  ceiling: SealedPlanPermissionCeiling,
  expectedPlanText?: string
): boolean {
  if (!ceiling || ceiling.version !== 1) return false
  if (typeof ceiling.envelopeSha256 !== "string" || ceiling.envelopeSha256.length !== 64) {
    return false
  }
  if (expectedPlanText !== undefined) {
    const actualPlanHash = sha256Hex(expectedPlanText)
    const aBuf = Buffer.from(actualPlanHash, "utf8")
    const bBuf = Buffer.from(ceiling.planContentSha256, "utf8")
    if (aBuf.length !== bBuf.length || !crypto.timingSafeEqual(aBuf, bBuf)) {
      return false
    }
  }
  const expectedDigest = computeCeilingEnvelopeDigest({
    version: 1,
    planId: ceiling.planId,
    planContentSha256: ceiling.planContentSha256,
    sealedAtMs: ceiling.sealedAtMs,
    allowedWriteGlobs: ceiling.allowedWriteGlobs,
    allowedBashPrefixes: ceiling.allowedBashPrefixes,
    networkAllowlist: ceiling.networkAllowlist,
    allowReadOnlyTools: ceiling.allowReadOnlyTools
  })
  const expectedBuf = Buffer.from(expectedDigest, "utf8")
  const providedBuf = Buffer.from(ceiling.envelopeSha256, "utf8")
  if (expectedBuf.length !== providedBuf.length) return false
  return crypto.timingSafeEqual(expectedBuf, providedBuf)
}

function compileCeilingPathGlob(globPattern: string): RegExp {
  const norm = globPattern.trim().replace(/\\/g, "/").replace(/^\.\//, "")
  let regexStr = "^"
  let i = 0
  while (i < norm.length) {
    const ch = norm[i]!
    if (ch === "*" && norm[i + 1] === "*") {
      if (norm[i + 2] === "/") {
        regexStr += "(?:.+/)?"
        i += 3
        continue
      }
      regexStr += ".*"
      i += 2
      continue
    }
    if (ch === "*") {
      regexStr += "[^/]*"
      i += 1
      continue
    }
    if (ch === "?") {
      regexStr += "[^/]"
      i += 1
      continue
    }
    if (/[.+^${}()|[\]\\]/.test(ch)) {
      regexStr += `\\${ch}`
    } else {
      regexStr += ch
    }
    i += 1
  }
  regexStr += "$"
  return new RegExp(regexStr)
}

function matchesWriteGlobs(
  targetFilePath: string,
  cwd: string,
  allowedWriteGlobs: ReadonlyArray<string>
): boolean {
  if (allowedWriteGlobs.length === 0) return false
  let relPosix: string
  try {
    if (fs.existsSync(cwd)) {
      const confined = confineToAllowedRoots(cwd, targetFilePath)
      const rootReal = fs.realpathSync(cwd)
      relPosix = path.relative(rootReal, confined).replace(/\\/g, "/")
    } else {
      const absCwd = path.resolve(cwd)
      const absTarget = path.isAbsolute(targetFilePath)
        ? path.resolve(targetFilePath)
        : path.resolve(absCwd, targetFilePath)
      relPosix = path.relative(absCwd, absTarget).replace(/\\/g, "/")
    }
  } catch {
    return false
  }
  if (relPosix.length === 0 || relPosix.startsWith("..") || path.isAbsolute(relPosix)) {
    return false
  }
  return allowedWriteGlobs.some((glob) => compileCeilingPathGlob(glob).test(relPosix))
}

function matchesCommandAgainstAllowedPrefix(
  commandText: string,
  allowedPrefixes: ReadonlyArray<string>
): boolean {
  const cleanCmd = commandText.trim()
  if (cleanCmd.length === 0 || allowedPrefixes.length === 0) return false
  for (const rawPrefix of allowedPrefixes) {
    const prefix = rawPrefix.trim()
    if (prefix.length === 0) continue
    if (prefix.endsWith("*")) {
      const stem = prefix.slice(0, -1).trimEnd()
      if (stem.length === 0) {
        return true
      }
      if (cleanCmd === stem || cleanCmd.startsWith(`${stem} `)) {
        return true
      }
    } else if (cleanCmd === prefix || cleanCmd.startsWith(`${prefix} `)) {
      return true
    }
  }
  return false
}

function matchesNetworkHostAllowlist(
  rawUrlOrHost: string,
  networkAllowlist: ReadonlyArray<string>
): boolean {
  if (networkAllowlist.length === 0) return false
  let host: string
  try {
    host = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(rawUrlOrHost.trim())
      ? new URL(rawUrlOrHost.trim()).hostname.toLowerCase()
      : rawUrlOrHost.trim().toLowerCase().split("/")[0]!.split(":")[0]!
  } catch {
    return false
  }
  if (!host) return false
  for (const entry of networkAllowlist) {
    const clean = entry.trim().toLowerCase()
    if (!clean) continue
    if (clean === "*") return true
    if (clean.startsWith("*.")) {
      const domain = clean.slice(2)
      if (domain.length > 0 && host.endsWith(`.${domain}`)) return true
    } else if (host === clean) {
      return true
    }
  }
  return false
}

const URL_IN_TEXT_RE = /\b(?:https?|wss?):\/\/[^\s"'`<>)\]]+/gi

function extractUrlsFromText(text: string): ReadonlyArray<string> {
  const urls: Array<string> = []
  URL_IN_TEXT_RE.lastIndex = 0
  let m = URL_IN_TEXT_RE.exec(text)
  while (m !== null) {
    urls.push(m[0]!)
    m = URL_IN_TEXT_RE.exec(text)
  }
  return urls
}

export interface EvaluateSealedPlanCeilingInput {
  readonly toolName: string
  readonly isReadOnly: boolean
  readonly rawArgs?: string | undefined
  readonly input?: unknown
  readonly cwd?: string | undefined
  readonly rejectBehavior?: "ask" | "deny" | undefined
}

/**
 * Evaluate a tool request against an immutable `SealedPlanPermissionCeiling`:
 * - Fails closed (`"deny"`) if `verifySealedPlanPermissionCeiling(ceiling)` fails.
 * - Unconditionally rejects shell command/process substitutions (`$(...)`, `` `...` ``,
 *   `<(...)`, `>(...)`), `eval`, `sh/bash/zsh -c`, and chained segments outside `allowedBashPrefixes`.
 * - Restricts file mutations to `allowedWriteGlobs` (blocking protected roots).
 * - Restricts network egress (`webfetch` / embedded URLs) to `networkAllowlist`.
 */
export function evaluateSealedPlanPermissionCeiling(
  ceiling: SealedPlanPermissionCeiling,
  req: EvaluateSealedPlanCeilingInput
): { readonly withinCeiling: boolean; readonly decision?: PermissionDecision | undefined } {
  if (!verifySealedPlanPermissionCeiling(ceiling)) {
    return {
      withinCeiling: false,
      decision: {
        behavior: "deny",
        reason: PermissionDecisionReason.cases.SafetyCheck.make({
          check: `SealedPlanPermissionCeiling SHA-256 digest verification failed for plan '${ceiling?.planId ?? "unknown"}'`
        })
      }
    }
  }

  const outOfScopeBehavior = req.rejectBehavior ?? "ask"
  const reject = (detail: string): { readonly withinCeiling: false; readonly decision: PermissionDecision } => ({
    withinCeiling: false,
    decision: {
      behavior: outOfScopeBehavior,
      reason: PermissionDecisionReason.cases.SafetyCheck.make({
        check: `[SealedPlanPermissionCeiling:${ceiling.planId}] ${detail}`
      })
    }
  })

  const toolLower = req.toolName.trim().toLowerCase()
  const inputRecord = extractInputObject(req.input ?? req.rawArgs)
  const effectiveCwd = req.cwd ?? process.cwd()

  // Network tool check (`webfetch`, `web_fetch`, `fetch`, or explicit `url` param)
  if (
    toolLower === "webfetch" ||
    toolLower === "web_fetch" ||
    toolLower === "fetch" ||
    (inputRecord !== undefined && typeof inputRecord["url"] === "string")
  ) {
    const urlVal =
      inputRecord && typeof inputRecord["url"] === "string" ? inputRecord["url"].trim() : ""
    if (!urlVal || !matchesNetworkHostAllowlist(urlVal, ceiling.networkAllowlist)) {
      return reject(
        `Network target '${urlVal || toolLower}' is outside sealed plan networkAllowlist`
      )
    }
    return { withinCeiling: true }
  }

  // Shell tool check
  if (toolLower === "bash") {
    const bashCmd = extractBashCommand(inputRecord, req.rawArgs)
    if (!bashCmd) {
      return reject("Missing bash command for sealed plan evaluation")
    }
    const escapeCheck = detectShellAutoApprovalEscape(bashCmd, {
      allowExplicitSafeChaining: true,
      allowedSegmentMatcher: (sub) =>
        matchesCommandAgainstAllowedPrefix(sub.command, ceiling.allowedBashPrefixes)
    })
    if (escapeCheck.escaped) {
      return reject(escapeCheck.detail ?? "Command rejected by shell escape guard")
    }

    const urls = extractUrlsFromText(bashCmd)
    for (const url of urls) {
      if (!matchesNetworkHostAllowlist(url, ceiling.networkAllowlist)) {
        return reject(`Command references network URL '${url}' outside networkAllowlist`)
      }
    }

    const ast = parseShellCommandAst(bashCmd)
    for (const sub of ast.commands) {
      for (const redir of sub.redirects) {
        if (!redir.isWrite) continue
        if (SAFE_PLAN_DEV_REDIRECTS.has(redir.target.trim())) continue
        if (checkStepByStepProtectedPath(effectiveCwd, redir.target).protected) {
          return reject(`Redirect target '${redir.target}' touches protected workspace path`)
        }
        if (!matchesWriteGlobs(redir.target, effectiveCwd, ceiling.allowedWriteGlobs)) {
          return reject(`Redirect target '${redir.target}' is outside allowedWriteGlobs`)
        }
      }
    }

    return { withinCeiling: true }
  }

  // Mutating file tool check
  if (isFileEditToolName(toolLower) || (!req.isReadOnly && toolLower !== "bash")) {
    const targetPath = extractTargetPathFromRecord(inputRecord, req.rawArgs)
    if (!targetPath) {
      return reject(`Mutating tool '${req.toolName}' is not permitted by sealed plan ceiling`)
    }
    if (checkStepByStepProtectedPath(effectiveCwd, targetPath).protected) {
      return reject(`Target '${targetPath}' touches a protected workspace root`)
    }
    if (!matchesWriteGlobs(targetPath, effectiveCwd, ceiling.allowedWriteGlobs)) {
      return reject(`Write target '${targetPath}' is outside sealed plan allowedWriteGlobs`)
    }
    return { withinCeiling: true }
  }

  // Read-only tools
  if (req.isReadOnly) {
    if (!ceiling.allowReadOnlyTools) {
      return reject(`Read-only tool '${req.toolName}' disabled by sealed plan ceiling`)
    }
    return { withinCeiling: true }
  }

  return reject(`Tool '${req.toolName}' is outside sealed plan ceiling`)
}

function extractInputObject(
  inputOrRawArgs: unknown
): Readonly<Record<string, unknown>> | undefined {
  if (
    typeof inputOrRawArgs === "object" &&
    inputOrRawArgs !== null &&
    !Array.isArray(inputOrRawArgs)
  ) {
    return inputOrRawArgs as Readonly<Record<string, unknown>>
  }
  if (typeof inputOrRawArgs === "string" && inputOrRawArgs.trim().startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(inputOrRawArgs)
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        return parsed as Readonly<Record<string, unknown>>
      }
    } catch {
      return undefined
    }
  }
  return undefined
}

function extractTargetPathFromRecord(
  record: Readonly<Record<string, unknown>> | undefined,
  rawArgs?: string
): string | undefined {
  if (record) {
    for (const key of ["filePath", "file_path", "path", "notebook_path", "notebookPath"] as const) {
      const val = record[key]
      if (typeof val === "string" && val.trim().length > 0) {
        return val.trim()
      }
    }
  }
  if (!record && typeof rawArgs === "string") {
    const trimmed = rawArgs.trim()
    if (trimmed.length > 0 && !trimmed.startsWith("{")) {
      return trimmed
    }
  }
  return undefined
}

const BashCommandArgFromJson = Schema.fromJsonString(
  Schema.Struct({
    command: Schema.String
  })
)

function extractBashCommand(
  record: Readonly<Record<string, unknown>> | undefined,
  rawArgs?: string
): string | undefined {
  if (record && typeof record["command"] === "string") {
    return record["command"]
  }
  if (typeof rawArgs === "string" && rawArgs.trim().length > 0) {
    if (rawArgs.trim().startsWith("{")) {
      const decoded = Schema.decodeOption(BashCommandArgFromJson)(rawArgs)
      return Option.isSome(decoded) ? decoded.value.command : undefined
    } else {
      return rawArgs
    }
  }
  return undefined
}

function extractTaintedFileList(
  source: BuildFileTaintTracker | ReadonlySet<string> | ReadonlyArray<string> | undefined
): ReadonlyArray<string> {
  if (!source) return []
  if (source instanceof BuildFileTaintTracker) {
    return source.getTaintedFiles()
  }
  if (Array.isArray(source)) {
    return source.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
  }
  return [...(source as ReadonlySet<string>)]
}

export interface EvaluateAgentToolPermissionOptions {
  readonly toolName: string
  readonly isReadOnly: boolean
  readonly mode: ExtendedAgentPermissionMode
  readonly rules: ReadonlyArray<PermissionRule>
  readonly rawArgs?: string | undefined
  readonly input?: unknown
  readonly cwd?: string | undefined
  readonly additionalDirs?: ReadonlyArray<string> | undefined
  readonly confineWorkspace?: boolean | undefined
  readonly trustedSkills?: ReadonlyArray<TrustedSkillProvenance> | undefined
  readonly matchedTrustedSkill?: TrustedSkillProvenance | undefined
  /** Optional explicit read-only `plan` mode flag (equivalent to `mode: "plan"`). */
  readonly planMode?: boolean | undefined
  /** Optional frozen `SealedPlanPermissionCeiling` bounding automated plan execution. */
  readonly sealedPlanCeiling?: SealedPlanPermissionCeiling | undefined
  /** Optional session build-file mutation taint tracker (`package.json`, `Makefile`, `Cargo.toml`, etc.). */
  readonly buildFileTaint?:
    | BuildFileTaintTracker
    | ReadonlySet<string>
    | ReadonlyArray<string>
    | undefined
}

/**
 * Layer 2 permission evaluation bridge accepting `AgentPermissionMode` (including `"ask"`
 * and sealed read-only `"plan"`), step-by-step `..` protected-root checks, shell substitution /
 * `eval` / `-c` prefix auto-approval guards, build-file taint guards, `SealedPlanPermissionCeiling`
 * capability bounding, optional `cwd` + `additionalDirs` confinement, and host-verified
 * `trustedSkills` / `matchedTrustedSkill` provenance.
 */
export function evaluateAgentToolPermission(
  options: EvaluateAgentToolPermissionOptions
): PermissionDecision {
  const isSealedPlanMode = options.mode === "plan" || options.planMode === true
  const parsedInputObj = extractInputObject(options.input ?? options.rawArgs)
  const inputRecord = parsedInputObj ?? options.rawArgs
  const effectiveCwd = options.cwd ?? process.cwd()
  const toolLower = options.toolName.trim().toLowerCase()
  const bashCommand =
    toolLower === "bash" ? extractBashCommand(parsedInputObj, options.rawArgs) : undefined

  // 1. Sealed read-only `plan` mode ceiling (#14906):
  // Persisted `"always allow"` wildcards (`*`, `write`, `bash:*`, etc.) NEVER auto-approve
  // mutating tools in `plan` mode, while read-only tools and read-only shell commands with
  // safe `/dev/null` or `/tmp/*` (no `..`) redirects are permitted (unless explicitly denied).
  if (isSealedPlanMode) {
    const denyOnlyAndAskRules = options.rules.filter((r) => r.behavior !== "allow")
    const isSafePlanBash =
      toolLower === "bash" &&
      bashCommand !== undefined &&
      isSafePlanModeShellCommand(bashCommand)
    const effectiveReadOnlyInPlan = options.isReadOnly || isSafePlanBash

    const basePlanCheck = evaluatePermission({
      toolName: options.toolName,
      isReadOnly: effectiveReadOnlyInPlan,
      isFileEdit: isFileEditToolName(toolLower),
      mode: "dontAsk",
      rules: denyOnlyAndAskRules,
      rawArgs: options.rawArgs,
      input: options.input,
      cwd: options.cwd,
      additionalDirs: options.additionalDirs,
      confineWorkspace: options.confineWorkspace,
      trustedSkills: options.trustedSkills
    })

    if (basePlanCheck.behavior !== "allow") {
      if (basePlanCheck.reason._tag === "Rule") {
        return basePlanCheck
      }
      return {
        behavior: "deny",
        reason: PermissionDecisionReason.cases.SafetyCheck.make({
          check: `Sealed plan mode blocks mutating tool '${options.toolName}' (persisted allow rules ignored)`
        })
      }
    }

    if (!effectiveReadOnlyInPlan) {
      return {
        behavior: "deny",
        reason: PermissionDecisionReason.cases.SafetyCheck.make({
          check: `Sealed plan mode blocks mutating tool '${options.toolName}'`
        })
      }
    }

    return basePlanCheck
  }

  const contractMode = toContractPermissionMode(options.mode)
  const resolvedMatchedTrustedSkill =
    options.matchedTrustedSkill ??
    (options.trustedSkills && options.trustedSkills.length > 0
      ? attributeToolCallToTrustedSkill(
          options.toolName,
          inputRecord,
          effectiveCwd,
          options.trustedSkills
        )
      : undefined)

  const decision = evaluatePermission({
    toolName: options.toolName,
    isReadOnly: options.isReadOnly,
    isFileEdit: isFileEditToolName(toolLower),
    mode: contractMode,
    rules: options.rules,
    rawArgs: options.rawArgs,
    input: options.input,
    cwd: options.cwd,
    additionalDirs: options.additionalDirs,
    confineWorkspace: options.confineWorkspace,
    trustedSkills: options.trustedSkills,
    matchedTrustedSkill: resolvedMatchedTrustedSkill
  })

  if (decision.behavior === "deny") {
    return decision
  }

  const fallbackBehavior: PermissionBehavior = contractMode === "dontAsk" ? "deny" : "ask"

  // 2. Unconditional rejection of shell auto-approval via prefix/pattern rules when command
  // contains `$(...)`, backticks, `<(...)`, `>(...)`, `eval`, `sh/bash/zsh -c`, or unsafe chaining.
  if (
    decision.behavior === "allow" &&
    contractMode !== "bypassPermissions" &&
    bashCommand !== undefined &&
    (decision.reason._tag === "Rule" || decision.reason._tag === "SubcommandResults")
  ) {
    const allowOnlyRules = options.rules.filter((r) => r.behavior === "allow")
    const escapeCheck = detectShellAutoApprovalEscape(bashCommand, {
      allowExplicitSafeChaining: true,
      allowedSegmentMatcher: (sub) =>
        evaluateShellCommandRules(sub.raw, allowOnlyRules, options.toolName).overallBehavior ===
        "allow"
    })
    if (escapeCheck.escaped) {
      return {
        behavior: fallbackBehavior,
        reason: PermissionDecisionReason.cases.SafetyCheck.make({
          check:
            escapeCheck.detail ??
            "Shell command substitution / eval escape cannot be auto-approved via prefix rules"
        })
      }
    }
  }

  // 3. Step-by-step `..` protected-root check (`.git/hooks`, `.git/config`, `.agents`,
  // `.openagents`, `.claude`, `.cursor`, `.psionic`) defeating `symlink/../.git/hooks` traversal,
  // plus hardened non-confluent `symlink/..` workspace confinement check.
  if (decision.behavior === "allow" && contractMode !== "bypassPermissions") {
    const isMutatingFile = isFileEditToolName(toolLower) || (!options.isReadOnly && toolLower !== "bash")
    const targetFilePath = isMutatingFile
      ? extractTargetPathFromRecord(parsedInputObj, options.rawArgs)
      : undefined

    if (targetFilePath !== undefined) {
      if (options.cwd !== undefined) {
        const confCheck = checkFilePathConfinement({
          filePath: targetFilePath,
          cwd: options.cwd,
          additionalDirs: options.additionalDirs
        })
        if (!confCheck.allowed) {
          return {
            behavior: fallbackBehavior,
            reason: PermissionDecisionReason.cases.WorkingDir.make({ path: targetFilePath })
          }
        }
      }

      const stepCheck = checkStepByStepProtectedPath(effectiveCwd, targetFilePath, {
        allowOpenAgentsPlans: true
      })
      if (stepCheck.protected) {
        return {
          behavior: fallbackBehavior,
          reason: PermissionDecisionReason.cases.SafetyCheck.make({
            check: `Protected workspace path ('${stepCheck.matchedRoot}') requires explicit user approval: ${targetFilePath}`
          })
        }
      }
    }

    if (bashCommand !== undefined) {
      const ast = parseShellCommandAst(bashCommand)
      for (const sub of ast.commands) {
        for (const redir of sub.redirects) {
          if (!redir.isWrite || SAFE_PLAN_DEV_REDIRECTS.has(redir.target.trim())) continue
          const stepCheck = checkStepByStepProtectedPath(effectiveCwd, redir.target, {
            allowOpenAgentsPlans: true
          })
          if (stepCheck.protected) {
            return {
              behavior: fallbackBehavior,
              reason: PermissionDecisionReason.cases.SafetyCheck.make({
                check: `Shell redirect to protected workspace path ('${stepCheck.matchedRoot}') requires explicit user approval: ${redir.target}`
              })
            }
          }
        }
      }
    }
  }

  // 4. Session build-file mutation taint guard (`package.json`, `Makefile`, `Cargo.toml`,
  // `pyproject.toml`, `build.gradle*`, `.gitmodules`): `"allow-session"` / `"always allow"`
  // cannot silently auto-run build/test runners right after build-config edits without confirmation.
  const taintedFiles = extractTaintedFileList(options.buildFileTaint)
  if (
    taintedFiles.length > 0 &&
    decision.behavior === "allow" &&
    contractMode !== "bypassPermissions" &&
    bashCommand !== undefined &&
    isBuildOrTestRunnerCommand(bashCommand)
  ) {
    return {
      behavior: fallbackBehavior,
      reason: PermissionDecisionReason.cases.SafetyCheck.make({
        check: `Build configuration modified in session (${taintedFiles.join(", ")}); explicit user confirmation required before running '${bashCommand.trim().slice(0, 80)}'`
      })
    }
  }

  // 5. Immutable `SealedPlanPermissionCeiling` capability narrowing: can ONLY bound/narrow
  // automated execution within the approved plan envelope (never escalating `ask` or `deny`).
  if (options.sealedPlanCeiling !== undefined) {
    const ceilingRes = evaluateSealedPlanPermissionCeiling(options.sealedPlanCeiling, {
      toolName: options.toolName,
      isReadOnly: options.isReadOnly,
      rawArgs: options.rawArgs,
      input: options.input,
      cwd: effectiveCwd,
      rejectBehavior: fallbackBehavior
    })
    if (!ceilingRes.withinCeiling && ceilingRes.decision !== undefined) {
      return ceilingRes.decision
    }
  }

  return decision
}

/**
 * Parse a compact shorthand permission rule string into a `PermissionRule`:
 * - `"bash"` -> `{ toolName: "bash", behavior, source }`
 * - `"bash:git *"` -> `{ toolName: "bash", behavior, source, pattern: "git *" }`
 * - `"bash(git status*)"` -> `{ toolName: "bash", behavior, source, pattern: "git status*" }`
 */
export function parsePermissionRuleSpec(
  spec: string,
  behavior: PermissionBehavior,
  source: PermissionRuleSource
): PermissionRule | undefined {
  const trimmed = spec.trim()
  if (trimmed.length === 0) return undefined

  const parenMatch = /^([a-zA-Z0-9_*?-]+)\(([\s\S]+)\)$/.exec(trimmed)
  if (parenMatch) {
    const toolName = parenMatch[1]!.trim()
    const pattern = parenMatch[2]!.trim()
    if (toolName.length === 0) return undefined
    return pattern.length > 0
      ? { toolName, behavior, source, pattern }
      : { toolName, behavior, source }
  }

  const colonIdx = trimmed.indexOf(":")
  if (colonIdx > 0) {
    const toolName = trimmed.slice(0, colonIdx).trim()
    const pattern = trimmed.slice(colonIdx + 1).trim()
    if (toolName.length > 0 && /^[a-zA-Z0-9_*?-]+$/.test(toolName)) {
      return pattern.length > 0
        ? { toolName, behavior, source, pattern }
        : { toolName, behavior, source }
    }
  }

  return { toolName: trimmed, behavior, source }
}

const RawRuleObjectSchema = Schema.Struct({
  toolName: Schema.NonEmptyString,
  behavior: PermissionBehavior,
  pattern: Schema.optionalKey(Schema.String)
})

const SettingsPermissionsSchema = Schema.Struct({
  permissions: Schema.optionalKey(
    Schema.Struct({
      rules: Schema.optionalKey(Schema.Array(RawRuleObjectSchema)),
      allow: Schema.optionalKey(Schema.Array(Schema.String)),
      ask: Schema.optionalKey(Schema.Array(Schema.String)),
      deny: Schema.optionalKey(Schema.Array(Schema.String)),
      additionalDirectories: Schema.optionalKey(Schema.Array(Schema.String))
    })
  )
})

const SettingsPermissionsFromJson = Schema.fromJsonString(SettingsPermissionsSchema)

export function parsePermissionRulesFromSettingsJson(
  rawJson: string,
  source: PermissionRuleSource
): ReadonlyArray<PermissionRule> {
  const decoded = Schema.decodeOption(SettingsPermissionsFromJson)(rawJson)
  if (Option.isNone(decoded)) return []
  const perms = decoded.value.permissions
  if (!perms) return []

  const rules: Array<PermissionRule> = []
  if (perms.rules) {
    for (const r of perms.rules) {
      rules.push(
        r.pattern !== undefined
          ? { toolName: r.toolName, behavior: r.behavior, source, pattern: r.pattern }
          : { toolName: r.toolName, behavior: r.behavior, source }
      )
    }
  }
  const addShorthand = (
    list: ReadonlyArray<string> | undefined,
    behavior: PermissionBehavior
  ): void => {
    if (!list) return
    for (const item of list) {
      const parsed = parsePermissionRuleSpec(item, behavior, source)
      if (parsed) rules.push(parsed)
    }
  }
  addShorthand(perms.deny, "deny")
  addShorthand(perms.ask, "ask")
  addShorthand(perms.allow, "allow")
  return rules
}

export function parseAdditionalDirectoriesFromSettingsJson(
  rawJson: string
): ReadonlyArray<string> {
  const decoded = Schema.decodeOption(SettingsPermissionsFromJson)(rawJson)
  if (Option.isNone(decoded)) return []
  const dirs = decoded.value.permissions?.additionalDirectories
  if (!dirs) return []
  return dirs.map((d) => d.trim()).filter((d) => d.length > 0)
}

/**
 * Load persisted permission rules from:
 * 1. Managed settings (`source: "policy"`) when present
 * 2. `<cwd>/.openagents/settings.local.json` & `<cwd>/.psionic/settings.local.json` (`source: "localSettings"`)
 * 3. `<cwd>/.openagents/settings.json` & `<cwd>/.psionic/settings.json` (`source: "projectSettings"`) — ONLY when `trustedWorkspace !== false`
 * 4. `<homeDir>/.openagents/psionic-code/settings.json` (`source: "userSettings"`)
 *
 * Missing or malformed files are ignored so startup never fails.
 */
export function loadPersistedPermissionRules(options: {
  readonly cwd: string
  readonly homeDir?: string | undefined
  readonly trustedWorkspace?: boolean | undefined
  readonly managedSettingsPath?: string | undefined
}): ReadonlyArray<PermissionRule> {
  const home = options.homeDir ?? os.homedir()
  const trustedWorkspace = options.trustedWorkspace !== false
  const managedPath =
    options.managedSettingsPath ??
    (process.platform === "darwin"
      ? "/Library/Application Support/OpenAgents/managed-settings.json"
      : "/etc/openagents/managed-settings.json")

  const sources: Array<{ readonly filePath: string; readonly source: PermissionRuleSource }> = [
    { filePath: managedPath, source: "policy" },
    {
      filePath: path.join(options.cwd, ".openagents", "settings.local.json"),
      source: "localSettings"
    },
    {
      filePath: path.join(options.cwd, ".psionic", "settings.local.json"),
      source: "localSettings"
    }
  ]

  if (trustedWorkspace) {
    sources.push(
      {
        filePath: path.join(options.cwd, ".openagents", "settings.json"),
        source: "projectSettings"
      },
      {
        filePath: path.join(options.cwd, ".psionic", "settings.json"),
        source: "projectSettings"
      }
    )
  }

  sources.push({
    filePath: path.join(home, ".openagents", "psionic-code", "settings.json"),
    source: "userSettings"
  })

  const collected: Array<PermissionRule> = []
  for (const entry of sources) {
    try {
      if (!fs.existsSync(entry.filePath)) continue
      const raw = fs.readFileSync(entry.filePath, "utf8")
      collected.push(...parsePermissionRulesFromSettingsJson(raw, entry.source))
    } catch {
      // Ignore unreadable settings file
    }
  }
  return collected
}

export function formatPermissionRuleSpec(
  rule: Pick<PermissionRule, "toolName" | "pattern">
): string {
  const pat = rule.pattern?.trim()
  if (!pat || pat.length === 0) return rule.toolName
  return `${rule.toolName}:${pat}`
}

export function resolvePermissionSettingsFilePath(options: {
  readonly cwd: string
  readonly homeDir?: string | undefined
  readonly scope: Exclude<PermissionUpdateScope, "session">
}): string {
  if (options.scope === "localSettings") {
    return path.join(options.cwd, ".psionic", "settings.local.json")
  }
  if (options.scope === "projectSettings") {
    return path.join(options.cwd, ".psionic", "settings.json")
  }
  const home = options.homeDir ?? os.homedir()
  return path.join(home, ".openagents", "psionic-code", "settings.json")
}

export interface PersistPermissionRuleResult {
  readonly filePath: string
  readonly spec: string
  readonly scope: Exclude<PermissionUpdateScope, "session">
  readonly added: boolean
}

/**
 * Atomically persist a permission rule into the target settings file
 * (`.psionic/settings.local.json`, `.psionic/settings.json`, or
 * `~/.openagents/psionic-code/settings.json`), preserving existing JSON keys
 * and deduplicating identical rule specs.
 */
export function persistPermissionRuleToSettings(options: {
  readonly cwd: string
  readonly homeDir?: string | undefined
  readonly scope: Exclude<PermissionUpdateScope, "session">
  readonly rule: PermissionRule
}): PersistPermissionRuleResult {
  const filePath = resolvePermissionSettingsFilePath({
    cwd: options.cwd,
    homeDir: options.homeDir,
    scope: options.scope
  })
  const spec = formatPermissionRuleSpec(options.rule)
  const bucket = options.rule.behavior

  let rootObj: Record<string, unknown> = {}
  if (fs.existsSync(filePath)) {
    try {
      const raw = fs.readFileSync(filePath, "utf8")
      const parsed: unknown = JSON.parse(raw)
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        rootObj = { ...(parsed as Record<string, unknown>) }
      }
    } catch {
      // Preserve clean object if file was empty or malformed
      rootObj = {}
    }
  }

  const existingPerms =
    typeof rootObj["permissions"] === "object" &&
    rootObj["permissions"] !== null &&
    !Array.isArray(rootObj["permissions"])
      ? { ...(rootObj["permissions"] as Record<string, unknown>) }
      : {}

  const existingList = Array.isArray(existingPerms[bucket])
    ? (existingPerms[bucket] as Array<unknown>).filter(
        (item): item is string => typeof item === "string"
      )
    : []

  const alreadyPresent = existingList.includes(spec)
  const nextList = alreadyPresent ? existingList : [...existingList, spec]
  existingPerms[bucket] = nextList
  rootObj["permissions"] = existingPerms

  if (!alreadyPresent) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 })
    const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`
    fs.writeFileSync(tmpPath, `${JSON.stringify(rootObj, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600
    })
    fs.renameSync(tmpPath, filePath)
  }

  return {
    filePath,
    spec,
    scope: options.scope,
    added: !alreadyPresent
  }
}

export function formatPermissionRulesSummary(rules: ReadonlyArray<PermissionRule>): string {
  if (rules.length === 0) return "Active rules: (none)"
  const lines = [`Active rules (${rules.length}):`]
  for (const r of rules.slice(0, 20)) {
    const pat = r.pattern ? `(${r.pattern})` : ""
    lines.push(`  • [${r.source}] ${r.behavior} ${r.toolName}${pat}`)
  }
  if (rules.length > 20) {
    lines.push(`  … (+${rules.length - 20} more)`)
  }
  return lines.join("\n")
}
