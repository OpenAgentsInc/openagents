/**
 * Layer 2 — Unified agent permission modes, 5-tier precedence (`Admin > User > Workspace > Plugin > Default`),
 * persisted rule loader, sealed `plan` mode & `SealedPlanPermissionCeiling` capability envelopes,
 * build-file mutation taint guard, step-by-step `..` protected-root verification, and `evaluatePermission()` bridge.
 */
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  PROTECTED_WORKSPACE_ROOTS, checkStepByStepProtectedPath, confineToAllowedRoots,
  type ProtectedPathStepCheckOptions, type ProtectedPathStepCheckResult
} from "@openagentsinc/agent/tools/workspace/pathConfinement.ts"
import { isReadOnlyShellCommand } from "@openagentsinc/agent/tools/workspace/shellReadOnly.ts"
import {
  PermissionBehavior, PermissionDecisionReason, evaluatePermission, evaluateShellCommandRules,
  extractBlanketDeniedToolNames, isCredentialFilePath, isPathWithinAllowedDirs,
  isProtectedConfigOrHookPath, normalizePermissionMode, parseShellCommandAst,
  type ParsedShellCommand, type PermissionDecision, type PermissionMode,
  type PermissionRequest, type PermissionRule, type PermissionRuleSource,
  type TrustedSkillProvenance, type TrustedSkillSource
} from "../contracts/permission.ts"
import {
  attributeToolCallToTrustedSkill, resolveTrustedSkillProvenance,
  resolveTrustedSkillsProvenanceList, withTrustedSkillApprovalProvenance
} from "../permissions/trustedSkills.ts"

export {
  PROTECTED_WORKSPACE_ROOTS, attributeToolCallToTrustedSkill, checkStepByStepProtectedPath,
  evaluatePermission, extractBlanketDeniedToolNames, isCredentialFilePath, isPathWithinAllowedDirs,
  isProtectedConfigOrHookPath, normalizePermissionMode, resolveTrustedSkillProvenance,
  resolveTrustedSkillsProvenanceList, withTrustedSkillApprovalProvenance,
  type PermissionDecision, type PermissionMode, type PermissionRequest, type PermissionRule,
  type PermissionRuleSource, type ProtectedPathStepCheckOptions, type ProtectedPathStepCheckResult,
  type TrustedSkillProvenance, type TrustedSkillSource
}

export const AgentPermissionMode = Schema.Literals([
  "auto", "ask", "manual", "acceptEdits", "dontAsk", "bypassPermissions"
])
export type AgentPermissionMode = typeof AgentPermissionMode.Type
export type ExtendedAgentPermissionMode = AgentPermissionMode | "plan"
export type ToolApprovalDecisionKind = "allow" | "allow-session" | "deny"
export type ToolApprovalDecision = ToolApprovalDecisionKind

export const PermissionUpdateScope = Schema.Literals([
  "session", "localSettings", "projectSettings", "userSettings"
])
export type PermissionUpdateScope = typeof PermissionUpdateScope.Type

export interface PermissionUpdate {
  readonly action: "addRule" | "removeRule" | "setMode"
  readonly rule?: PermissionRule | undefined
  readonly scope?: PermissionUpdateScope | undefined
  readonly mode?: AgentPermissionMode | undefined
}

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
  readonly workerId?: string | undefined
  readonly workerName?: string | undefined
  readonly trustedSkills?: ReadonlyArray<TrustedSkillProvenance> | undefined
  readonly matchedTrustedSkill?: TrustedSkillProvenance | undefined
}

export type ToolApprovalHandler = (request: ToolApprovalRequest) => Promise<ToolApprovalDecision>
export type StructuredToolApprovalHandler = (request: ToolApprovalRequest) => Promise<ToolApprovalResult>

export function normalizeToolApprovalDecision(result: ToolApprovalResult): StructuredToolApprovalDecision {
  if (typeof result === "string") return { kind: result }
  const trimmedFeedback = result.feedback?.trim()
  return {
    kind: result.kind,
    ...(trimmedFeedback && trimmedFeedback.length > 0 ? { feedback: trimmedFeedback } : {}),
    ...(result.permissionUpdates && result.permissionUpdates.length > 0 ? { permissionUpdates: result.permissionUpdates } : {}),
    ...(result.updatedInput !== undefined ? { updatedInput: result.updatedInput } : {}),
    ...(result.switchToMode !== undefined ? { switchToMode: result.switchToMode } : {})
  }
}

export function toLegacyToolApprovalDecision(result: ToolApprovalResult): ToolApprovalDecision {
  return typeof result === "string" ? result : result.kind
}

export function formatApprovalFeedbackForModel(result: ToolApprovalResult, toolName: string): string | undefined {
  const normalized = normalizeToolApprovalDecision(result)
  if (!normalized.feedback) return undefined
  return normalized.kind === "deny"
    ? `User denied ${toolName} with feedback: ${normalized.feedback}`
    : `User approved ${toolName} with guidance: ${normalized.feedback}`
}

export function parseAgentPermissionMode(raw: string): AgentPermissionMode | undefined {
  switch (raw.trim().toLowerCase()) {
    case "auto": return "auto"
    case "ask": return "ask"
    case "manual": return "manual"
    case "acceptedits": case "accept-edits": case "accept_edits": return "acceptEdits"
    case "dontask": case "dont-ask": case "dont_ask": return "dontAsk"
    case "bypasspermissions": case "bypass-permissions": case "bypass_permissions": return "bypassPermissions"
    default: return undefined
  }
}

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
  return Match.value(mode).pipe(
    Match.when("bypassPermissions", () => -1),
    Match.when("auto", () => 0),
    Match.when("acceptEdits", () => 1),
    Match.when("ask", () => 2),
    Match.when("manual", () => 2),
    Match.when("dontAsk", () => 3),
    Match.exhaustive
  )
}

export function enforcePermissionFloor(floor: AgentPermissionMode, requested?: AgentPermissionMode): AgentPermissionMode {
  if (requested === undefined) return floor
  return permissionModeRank(requested) >= permissionModeRank(floor) ? requested : floor
}

export function isFileEditToolName(name: string): boolean {
  return name === "write" || name === "edit" || name === "patch" || name === "notebook_edit"
}

export function isMutatingToolName(name: string, readOnly: boolean): boolean {
  if (readOnly) return false
  return isFileEditToolName(name) || name === "bash" || name.startsWith("mcp__")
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

export function checkFilePathConfinement(options: FilePathConfinementOptions): FilePathConfinementResult {
  if (!isPathWithinAllowedDirs(options.filePath, options.cwd, options.additionalDirs)) {
    return {
      allowed: false,
      reason: `Path '${options.filePath}' escapes workspace '${options.cwd}'${
        options.additionalDirs && options.additionalDirs.length > 0 ? ` and additionalDirs (${options.additionalDirs.join(", ")})` : ""
      }.`
    }
  }
  if (fs.existsSync(options.cwd)) {
    try { confineToAllowedRoots(options.cwd, options.filePath, options.additionalDirs) }
    catch (err) { return { allowed: false, reason: err instanceof Error ? err.message : String(err) } }
  }
  return { allowed: true }
}

const SAFE_PLAN_DEV_REDIRECTS: ReadonlySet<string> = new Set(["/dev/null", "/dev/stdout", "/dev/stderr", "&1", "&2"])
const SAFE_STDOUT_STDERR_REDIRECT_OPS: ReadonlySet<string> = new Set([">", ">>", ">|", "1>", "1>>", "1>|", "2>", "2>>", "2>|", "&>", "&>>"])

function verifyNoExternalSymlinkUnderTmp(absTmpTarget: string): boolean {
  const realTmpRoot = fs.existsSync("/tmp") ? fs.realpathSync("/tmp") : "/tmp"
  const segments = absTmpTarget.slice("/tmp/".length).split("/").filter((s) => s.length > 0)
  if (segments.length === 0) return false
  let cur = realTmpRoot
  for (const seg of segments) {
    if (seg === "." || seg === "..") return false
    const next = path.join(cur, seg)
    let stat: fs.Stats | undefined
    try { stat = fs.lstatSync(next) }
    catch (err) {
      if ((err as NodeJS.ErrnoException | undefined)?.code === "ELOOP") return false
      stat = undefined
    }
    if (!stat) { cur = next; continue }
    if (stat.isSymbolicLink()) {
      try {
        const rawLink = fs.readlinkSync(next)
        const resolved = path.resolve(path.dirname(next), rawLink)
        const relToRealTmp = path.relative(realTmpRoot, resolved)
        const relToSlashTmp = path.relative("/tmp", resolved)
        const insideTmp =
          (relToRealTmp !== "" && !relToRealTmp.startsWith("..") && !path.isAbsolute(relToRealTmp)) ||
          (relToSlashTmp !== "" && !relToSlashTmp.startsWith("..") && !path.isAbsolute(relToSlashTmp))
        if (!insideTmp) return false
        cur = resolved
      } catch { return false }
      continue
    }
    cur = next
  }
  return true
}

export function isSafePlanRedirectTarget(target: string): boolean {
  const trimmed = target.trim()
  if (trimmed.length === 0 || trimmed.includes("\0")) return false
  const unquoted =
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
      ? trimmed.slice(1, -1) : trimmed
  if (SAFE_PLAN_DEV_REDIRECTS.has(unquoted)) return true
  if (!unquoted.startsWith("/tmp/") || /[\s$`*?[\]{}~\\;|&<>()]/.test(unquoted)) return false
  const rawParts = unquoted.split("/")
  if (rawParts.some((p) => p === "..")) return false
  const nonEmptyAfterTmp = rawParts.slice(2).filter((p) => p.length > 0 && p !== ".")
  return nonEmptyAfterTmp.length > 0 && verifyNoExternalSymlinkUnderTmp(`/tmp/${nonEmptyAfterTmp.join("/")}`)
}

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
  if (ast.hasParseError || ast.hasSubstitution || ast.hasSubshell || ast.hasHeredoc || ast.commands.length === 0) return false
  for (const sub of ast.commands) {
    if (sub.envAssignments.length > 0 || !isReadOnlyShellCommand(sub.command)) return false
    for (const redir of sub.redirects) {
      if (!redir.isWrite) return false
      const opWithFd = `${redir.fd ?? ""}${redir.operator}`
      if (!SAFE_STDOUT_STDERR_REDIRECT_OPS.has(opWithFd) && !SAFE_STDOUT_STDERR_REDIRECT_OPS.has(redir.operator)) return false
      if (!isSafePlanRedirectTarget(redir.target)) return false
    }
  }
  return true
}

export type ShellAutoApprovalEscapeKind =
  | "parse_error" | "command_substitution" | "backtick_substitution"
  | "process_substitution" | "subshell" | "eval" | "shell_c" | "unsafe_chaining"

export interface ShellAutoApprovalEscapeCheck {
  readonly escaped: boolean
  readonly kind?: ShellAutoApprovalEscapeKind | undefined
  readonly detail?: string | undefined
}

const SHELL_INTERPRETER_BINS: ReadonlySet<string> = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish", "ash", "csh", "tcsh"])
const TRANSPARENT_EXEC_WRAPPERS: ReadonlySet<string> = new Set(["env", "command", "builtin", "nohup", "nice", "time", "exec"])

function scanQuoteAwareRawShellEscapes(src: string): ShellAutoApprovalEscapeCheck | undefined {
  let i = 0
  while (i < src.length) {
    const ch = src[i]!
    if (ch === "\\") { i += 2; continue }
    if (ch === "'") {
      const close = src.indexOf("'", i + 1)
      if (close === -1) return { escaped: true, kind: "parse_error", detail: "Unterminated single quote" }
      i = close + 1; continue
    }
    if (ch === "$" && src[i + 1] === "'") {
      i += 2
      let closed = false
      while (i < src.length) {
        if (src[i] === "\\") { i += 2; continue }
        if (src[i] === "'") { i += 1; closed = true; break }
        i += 1
      }
      if (!closed) return { escaped: true, kind: "parse_error", detail: "Unterminated ANSI-C quote" }
      continue
    }
    if (ch === '"') {
      i += 1
      let closedDq = false
      while (i < src.length) {
        const dch = src[i]!
        if (dch === "\\") { i += 2; continue }
        if (dch === "$" && src[i + 1] === "(") {
          return { escaped: true, kind: "command_substitution", detail: "Command substitution $(...) inside double quotes" }
        }
        if (dch === "`") {
          return { escaped: true, kind: "backtick_substitution", detail: "Backtick command substitution inside double quotes" }
        }
        if (dch === '"') { i += 1; closedDq = true; break }
        i += 1
      }
      if (!closedDq) return { escaped: true, kind: "parse_error", detail: "Unterminated double quote" }
      continue
    }
    if (ch === "#" && (i === 0 || src[i - 1] === " " || src[i - 1] === "\t" || src[i - 1] === "\n")) {
      const nl = src.indexOf("\n", i)
      i = nl === -1 ? src.length : nl + 1; continue
    }
    if (ch === "$" && src[i + 1] === "(") {
      return { escaped: true, kind: "command_substitution", detail: "Command substitution $(...) cannot be auto-approved via prefix rules" }
    }
    if (ch === "`") {
      return { escaped: true, kind: "backtick_substitution", detail: "Backtick command substitution `...` cannot be auto-approved via prefix rules" }
    }
    if ((ch === "<" || ch === ">" || ch === "=") && src[i + 1] === "(") {
      if (ch !== "=" || i === 0 || /[\s=:]/.test(src[i - 1]!)) {
        return { escaped: true, kind: "process_substitution", detail: `Process substitution ${ch}(...) cannot be auto-approved via prefix rules` }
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
    if (!TRANSPARENT_EXEC_WRAPPERS.has(base)) break
    idx += 1
    while (idx < argv.length) {
      const tok = argv[idx]!
      if (tok === "--") { idx += 1; break }
      if (tok.startsWith("-") || /^[A-Za-z_][A-Za-z0-9_]*=/.test(tok)) { idx += 1; continue }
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
    return { escaped: true, kind: "eval", detail: "'eval' execution escape cannot be auto-approved via prefix rules" }
  }
  if (SHELL_INTERPRETER_BINS.has(baseExe)) {
    for (let i = 1; i < unwrapped.length; i += 1) {
      const arg = unwrapped[i]!
      if (arg === "--") break
      if (arg === "-c" || arg === "--command" || /^-[a-zA-Z]*c[a-zA-Z]*$/.test(arg)) {
        return { escaped: true, kind: "shell_c", detail: `'${baseExe} ${arg}' subshell execution cannot be auto-approved via prefix rules` }
      }
      if (!arg.startsWith("-")) break
    }
  }
  return undefined
}

export interface DetectShellAutoApprovalEscapeOptions {
  readonly allowExplicitSafeChaining?: boolean | undefined
  readonly allowedSegmentMatcher?: ((sub: ParsedShellCommand) => boolean) | undefined
}

export function detectShellAutoApprovalEscape(
  command: string,
  options: DetectShellAutoApprovalEscapeOptions = {}
): ShellAutoApprovalEscapeCheck {
  const trimmed = command.trim()
  if (trimmed.length === 0) return { escaped: true, kind: "parse_error", detail: "Empty shell command" }
  const rawScan = scanQuoteAwareRawShellEscapes(trimmed)
  if (rawScan) return rawScan

  const ast = parseShellCommandAst(trimmed)
  if (ast.hasParseError) return { escaped: true, kind: "parse_error", detail: ast.parseError ?? "Malformed shell syntax" }
  if (ast.hasSubstitution) return { escaped: true, kind: "command_substitution", detail: "Shell command/process substitution detected" }
  if (ast.hasSubshell) return { escaped: true, kind: "subshell", detail: "Subshell group (...) cannot be auto-approved via prefix rules" }
  if (ast.commands.length === 0) return { escaped: true, kind: "parse_error", detail: "No executable shell segment parsed" }

  for (const sub of ast.commands) {
    if (sub.origin !== "top-level") {
      return { escaped: true, kind: "command_substitution", detail: `Nested '${sub.origin}' command cannot be auto-approved` }
    }
    const evalOrDashC = detectEvalOrShellDashC(sub)
    if (evalOrDashC) return evalOrDashC
  }

  const hasMultipleOrChained =
    ast.isCompound || ast.commands.length > 1 || /[\r\n]/.test(trimmed) || ast.commands.some((c) => c.precededBy !== undefined)
  if (ast.commands.some((c) => c.precededBy === "&") || /(?:^|[^&])&\s*$/.test(trimmed)) {
    return { escaped: true, kind: "unsafe_chaining", detail: "Background '&' chaining cannot be auto-approved via prefix rules" }
  }
  if (hasMultipleOrChained) {
    if (!options.allowExplicitSafeChaining || !options.allowedSegmentMatcher) {
      return { escaped: true, kind: "unsafe_chaining", detail: "Command chaining (newline/;/&&/||/|) outside single prefix segment" }
    }
    for (const sub of ast.commands) {
      if (!options.allowedSegmentMatcher(sub)) {
        return { escaped: true, kind: "unsafe_chaining", detail: `Chained segment '${sub.command}' is outside allowed command prefixes` }
      }
    }
  } else if (options.allowedSegmentMatcher && !options.allowedSegmentMatcher(ast.commands[0]!)) {
    return { escaped: true, kind: "unsafe_chaining", detail: `Command '${ast.commands[0]!.command}' is outside allowed command prefixes` }
  }
  return { escaped: false }
}

export const BUILD_CONFIG_BASENAMES: ReadonlySet<string> = new Set([
  "package.json", "makefile", "gnumakefile", "justfile", "taskfile.yml", "taskfile.yaml",
  "cargo.toml", "build.rs", "pyproject.toml", "setup.py", "setup.cfg", "tox.ini", "noxfile.py",
  "pom.xml", "gradlew", "gradlew.bat", "mvnw", "mvnw.cmd", ".gitmodules", "cmakelists.txt",
  "workspace", "workspace.bazel", "build.bazel", "flake.nix", "shell.nix"
])

export function isBuildConfigFilePath(filePath: string): boolean {
  const trimmed = filePath.trim().replace(/\\/g, "/").replace(/\/+$/, "")
  if (trimmed.length === 0) return false
  const base = (trimmed.split("/").pop() ?? trimmed).toLowerCase()
  return (
    BUILD_CONFIG_BASENAMES.has(base) ||
    base.startsWith("build.gradle") ||
    base.startsWith("settings.gradle") ||
    /^\.github\/workflows\/.+\.ya?ml$/i.test(trimmed)
  )
}

const JS_PKG_RUNNERS: ReadonlySet<string> = new Set(["npm", "pnpm", "yarn", "bun"])
const DIRECT_EXEC_RUNNERS: ReadonlySet<string> = new Set([
  "npx", "pnpx", "bunx", "make", "gmake", "cmake", "ninja", "just", "task",
  "pytest", "py.test", "tox", "nox", "gradle", "gradlew", "mvn", "mvnw",
  "bazel", "bazelisk", "vitest", "jest", "mocha", "ava"
])
const NON_EXECUTING_PKG_SUBCOMMANDS: ReadonlySet<string> = new Set([
  "view", "info", "list", "ls", "why", "outdated", "help", "--version", "-v"
])
const CARGO_BUILD_SUBCOMMANDS: ReadonlySet<string> = new Set([
  "build", "test", "run", "check", "clippy", "bench", "install"
])
const PYTHON_RUNNERS: ReadonlySet<string> = new Set(["python", "python3", "uv", "poetry", "pdm", "pip", "pip3"])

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
    if (DIRECT_EXEC_RUNNERS.has(baseExe)) return true
    if (JS_PKG_RUNNERS.has(baseExe)) {
      const firstSub = args.filter((a) => !a.startsWith("-"))[0]?.toLowerCase()
      if (!firstSub || !NON_EXECUTING_PKG_SUBCOMMANDS.has(firstSub)) return true
    }
    if (baseExe === "cargo") {
      const subCmd = args.find((a) => !a.startsWith("-"))?.toLowerCase()
      if (!subCmd || CARGO_BUILD_SUBCOMMANDS.has(subCmd)) return true
    }
    if (PYTHON_RUNNERS.has(baseExe) && /\b(?:pytest|unittest|setup\.py|install|build|run|sync|tox|nox)\b/.test(args.join(" ").toLowerCase())) {
      return true
    }
    if (baseExe === "git" && args.filter((a) => !a.startsWith("-"))[0]?.toLowerCase() === "submodule") {
      return true
    }
  }
  return false
}

export class BuildFileTaintTracker {
  private readonly taintedPaths = new Set<string>()

  recordFileMutation(filePath: string): boolean {
    const trimmed = filePath.trim()
    if (!isBuildConfigFilePath(trimmed)) return false
    this.taintedPaths.add(trimmed.replace(/\\/g, "/"))
    return true
  }

  recordToolCallMutation(toolName: string, inputOrRawArgs: unknown): boolean {
    const lower = toolName.trim().toLowerCase()
    const record = extractInputObject(inputOrRawArgs)
    if (isFileEditToolName(lower)) {
      let recorded = false
      for (const target of extractAllTargetPathsFromRecord(record, typeof inputOrRawArgs === "string" ? inputOrRawArgs : undefined)) {
        if (this.recordFileMutation(target)) recorded = true
      }
      return recorded
    }
    if (lower === "bash") {
      const cmd =
        record && typeof record["command"] === "string" ? record["command"]
          : typeof inputOrRawArgs === "string" ? inputOrRawArgs : undefined
      if (!cmd) return false
      const ast = parseShellCommandAst(cmd)
      let recorded = false
      for (const sub of ast.commands) {
        for (const redir of sub.redirects) {
          if (redir.isWrite && this.recordFileMutation(redir.target)) recorded = true
        }
      }
      return recorded
    }
    return false
  }

  isTainted(): boolean { return this.taintedPaths.size > 0 }
  getTaintedFiles(): ReadonlyArray<string> { return [...this.taintedPaths] }

  acknowledgeAndClear(specificFiles?: ReadonlyArray<string>): void {
    if (!specificFiles || specificFiles.length === 0) { this.taintedPaths.clear(); return }
    for (const f of specificFiles) this.taintedPaths.delete(f.trim().replace(/\\/g, "/"))
  }
}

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
    if (trimmed.length > 0 && !seen.has(trimmed)) { seen.add(trimmed); out.push(trimmed) }
  }
  return Object.freeze(out)
}

function computeCeilingEnvelopeDigest(fields: {
  readonly version: 1; readonly planId: string; readonly planContentSha256: string; readonly sealedAtMs: number
  readonly allowedWriteGlobs: ReadonlyArray<string>; readonly allowedBashPrefixes: ReadonlyArray<string>
  readonly networkAllowlist: ReadonlyArray<string>; readonly allowReadOnlyTools: boolean
}): string {
  return sha256Hex(JSON.stringify({
    version: fields.version, planId: fields.planId, planContentSha256: fields.planContentSha256,
    sealedAtMs: fields.sealedAtMs, allowedWriteGlobs: [...fields.allowedWriteGlobs],
    allowedBashPrefixes: [...fields.allowedBashPrefixes], networkAllowlist: [...fields.networkAllowlist],
    allowReadOnlyTools: fields.allowReadOnlyTools
  }))
}

export function createSealedPlanPermissionCeiling(
  spec: SealedPlanPermissionCeilingSpec,
  nowMs: number = Date.now()
): SealedPlanPermissionCeiling {
  const planId = spec.planId?.trim() || `plan-${crypto.randomBytes(6).toString("hex")}`
  const planContentSha256 = sha256Hex(spec.planText ?? "")
  const allowedWriteGlobs = normalizeFrozenStringList(spec.allowedWriteGlobs)
  const allowedBashPrefixes = normalizeFrozenStringList(spec.allowedBashPrefixes)
  const networkAllowlist = normalizeFrozenStringList(spec.networkAllowlist.map((h) => h.trim().toLowerCase()))
  const allowReadOnlyTools = spec.allowReadOnlyTools !== false
  const sealedAtMs = Math.floor(nowMs)
  const envelopeSha256 = computeCeilingEnvelopeDigest({
    version: 1, planId, planContentSha256, sealedAtMs,
    allowedWriteGlobs, allowedBashPrefixes, networkAllowlist, allowReadOnlyTools
  })
  return Object.freeze({
    version: 1 as const, planId, planContentSha256, envelopeSha256, sealedAtMs,
    allowedWriteGlobs, allowedBashPrefixes, networkAllowlist, allowReadOnlyTools
  })
}

export function verifySealedPlanPermissionCeiling(
  ceiling: SealedPlanPermissionCeiling,
  expectedPlanText?: string
): boolean {
  if (!ceiling || ceiling.version !== 1 || typeof ceiling.envelopeSha256 !== "string" || ceiling.envelopeSha256.length !== 64) {
    return false
  }
  if (expectedPlanText !== undefined) {
    const aBuf = Buffer.from(sha256Hex(expectedPlanText), "utf8")
    const bBuf = Buffer.from(ceiling.planContentSha256, "utf8")
    if (aBuf.length !== bBuf.length || !crypto.timingSafeEqual(aBuf, bBuf)) return false
  }
  const expectedBuf = Buffer.from(computeCeilingEnvelopeDigest({
    version: 1, planId: ceiling.planId, planContentSha256: ceiling.planContentSha256,
    sealedAtMs: ceiling.sealedAtMs, allowedWriteGlobs: ceiling.allowedWriteGlobs,
    allowedBashPrefixes: ceiling.allowedBashPrefixes, networkAllowlist: ceiling.networkAllowlist,
    allowReadOnlyTools: ceiling.allowReadOnlyTools
  }), "utf8")
  const providedBuf = Buffer.from(ceiling.envelopeSha256, "utf8")
  return expectedBuf.length === providedBuf.length && crypto.timingSafeEqual(expectedBuf, providedBuf)
}

function compileCeilingPathGlob(globPattern: string): RegExp {
  const norm = globPattern.trim().replace(/\\/g, "/").replace(/^\.\//, "")
  let regexStr = "^"
  let i = 0
  while (i < norm.length) {
    const ch = norm[i]!
    if (ch === "*" && norm[i + 1] === "*") {
      if (norm[i + 2] === "/") { regexStr += "(?:.+/)?"; i += 3; continue }
      regexStr += ".*"; i += 2; continue
    }
    if (ch === "*") { regexStr += "[^/]*"; i += 1; continue }
    if (ch === "?") { regexStr += "[^/]"; i += 1; continue }
    regexStr += /[.+^${}()|[\]\\]/.test(ch) ? `\\${ch}` : ch
    i += 1
  }
  return new RegExp(`${regexStr}$`)
}

function matchesWriteGlobs(targetFilePath: string, cwd: string, allowedWriteGlobs: ReadonlyArray<string>): boolean {
  if (allowedWriteGlobs.length === 0) return false
  let relPosix: string
  try {
    if (fs.existsSync(cwd)) {
      const confined = confineToAllowedRoots(cwd, targetFilePath)
      relPosix = path.relative(fs.realpathSync(cwd), confined).replace(/\\/g, "/")
    } else {
      const absCwd = path.resolve(cwd)
      const absTarget = path.isAbsolute(targetFilePath) ? path.resolve(targetFilePath) : path.resolve(absCwd, targetFilePath)
      relPosix = path.relative(absCwd, absTarget).replace(/\\/g, "/")
    }
  } catch { return false }
  if (relPosix.length === 0 || relPosix.startsWith("..") || path.isAbsolute(relPosix)) return false
  return allowedWriteGlobs.some((glob) => compileCeilingPathGlob(glob).test(relPosix))
}

function matchesCommandAgainstAllowedPrefix(commandText: string, allowedPrefixes: ReadonlyArray<string>): boolean {
  const cleanCmd = commandText.trim()
  if (cleanCmd.length === 0 || allowedPrefixes.length === 0) return false
  for (const rawPrefix of allowedPrefixes) {
    const prefix = rawPrefix.trim()
    if (prefix.length === 0) continue
    if (prefix.endsWith("*")) {
      const stem = prefix.slice(0, -1).trimEnd()
      if (stem.length === 0 || cleanCmd === stem || cleanCmd.startsWith(`${stem} `)) return true
    } else if (cleanCmd === prefix || cleanCmd.startsWith(`${prefix} `)) {
      return true
    }
  }
  return false
}

function matchesNetworkHostAllowlist(rawUrlOrHost: string, networkAllowlist: ReadonlyArray<string>): boolean {
  if (networkAllowlist.length === 0) return false
  let host: string
  try {
    host = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(rawUrlOrHost.trim())
      ? new URL(rawUrlOrHost.trim()).hostname.toLowerCase()
      : rawUrlOrHost.trim().toLowerCase().split("/")[0]!.split(":")[0]!
  } catch { return false }
  if (!host) return false
  for (const entry of networkAllowlist) {
    const clean = entry.trim().toLowerCase()
    if (!clean) continue
    if (clean === "*" || host === clean) return true
    if (clean.startsWith("*.")) {
      const domain = clean.slice(2)
      if (domain.length > 0 && host.endsWith(`.${domain}`)) return true
    }
  }
  return false
}

const URL_IN_TEXT_RE = /\b(?:https?|wss?):\/\/[^\s"'`<>)\]]+/gi
function extractUrlsFromText(text: string): ReadonlyArray<string> {
  const urls: Array<string> = []
  URL_IN_TEXT_RE.lastIndex = 0
  let m = URL_IN_TEXT_RE.exec(text)
  while (m !== null) { urls.push(m[0]!); m = URL_IN_TEXT_RE.exec(text) }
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
      reason: PermissionDecisionReason.cases.SafetyCheck.make({ check: `[SealedPlanPermissionCeiling:${ceiling.planId}] ${detail}` })
    }
  })

  const toolLower = req.toolName.trim().toLowerCase()
  const inputRecord = extractInputObject(req.input ?? req.rawArgs)
  const effectiveCwd = req.cwd ?? process.cwd()

  if (toolLower === "webfetch" || toolLower === "web_fetch" || toolLower === "fetch" || (inputRecord !== undefined && typeof inputRecord["url"] === "string")) {
    const urlVal = inputRecord && typeof inputRecord["url"] === "string" ? inputRecord["url"].trim() : ""
    if (!urlVal || !matchesNetworkHostAllowlist(urlVal, ceiling.networkAllowlist)) {
      return reject(`Network target '${urlVal || toolLower}' is outside sealed plan networkAllowlist`)
    }
    return { withinCeiling: true }
  }

  if (toolLower === "bash") {
    const bashCmd = extractBashCommand(inputRecord, req.rawArgs)
    if (!bashCmd) return reject("Missing bash command for sealed plan evaluation")
    const escapeCheck = detectShellAutoApprovalEscape(bashCmd, {
      allowExplicitSafeChaining: true,
      allowedSegmentMatcher: (sub) => matchesCommandAgainstAllowedPrefix(sub.command, ceiling.allowedBashPrefixes)
    })
    if (escapeCheck.escaped) return reject(escapeCheck.detail ?? "Command rejected by shell escape guard")
    for (const url of extractUrlsFromText(bashCmd)) {
      if (!matchesNetworkHostAllowlist(url, ceiling.networkAllowlist)) {
        return reject(`Command references network URL '${url}' outside networkAllowlist`)
      }
    }
    const ast = parseShellCommandAst(bashCmd)
    for (const sub of ast.commands) {
      for (const redir of sub.redirects) {
        if (!redir.isWrite || SAFE_PLAN_DEV_REDIRECTS.has(redir.target.trim())) continue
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

  if (isFileEditToolName(toolLower) || (!req.isReadOnly && toolLower !== "bash")) {
    const targetPaths = extractAllTargetPathsFromRecord(inputRecord, req.rawArgs)
    if (targetPaths.length === 0) return reject(`Mutating tool '${req.toolName}' is not permitted by sealed plan ceiling`)
    for (const targetPath of targetPaths) {
      if (checkStepByStepProtectedPath(effectiveCwd, targetPath).protected) {
        return reject(`Target '${targetPath}' touches a protected workspace root`)
      }
      if (!matchesWriteGlobs(targetPath, effectiveCwd, ceiling.allowedWriteGlobs)) {
        return reject(`Write target '${targetPath}' is outside sealed plan allowedWriteGlobs`)
      }
    }
    return { withinCeiling: true }
  }

  if (req.isReadOnly) {
    return ceiling.allowReadOnlyTools ? { withinCeiling: true } : reject(`Read-only tool '${req.toolName}' disabled by sealed plan ceiling`)
  }
  return reject(`Tool '${req.toolName}' is outside sealed plan ceiling`)
}

function extractInputObject(inputOrRawArgs: unknown): Readonly<Record<string, unknown>> | undefined {
  if (typeof inputOrRawArgs === "object" && inputOrRawArgs !== null && !Array.isArray(inputOrRawArgs)) {
    return inputOrRawArgs as Readonly<Record<string, unknown>>
  }
  if (typeof inputOrRawArgs === "string" && inputOrRawArgs.trim().startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(inputOrRawArgs)
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        return parsed as Readonly<Record<string, unknown>>
      }
    } catch { return undefined }
  }
  return undefined
}

const MULTI_TARGET_PATH_KEYS = [
  "filePath", "file_path", "path", "notebook_path", "notebookPath",
  "targetPath", "target_path", "destination", "toPath", "to_path",
  "newPath", "new_path", "dest", "to", "fromPath", "from_path", "oldPath", "old_path"
] as const

function extractAllTargetPathsFromRecord(
  record: Readonly<Record<string, unknown>> | undefined,
  rawArgs?: string
): ReadonlyArray<string> {
  const out: Array<string> = []
  if (record) {
    for (const key of MULTI_TARGET_PATH_KEYS) {
      const val = record[key]
      if (typeof val === "string" && val.trim().length > 0 && !out.includes(val.trim())) {
        out.push(val.trim())
      }
    }
  }
  if (out.length === 0 && !record && typeof rawArgs === "string") {
    const trimmed = rawArgs.trim()
    if (trimmed.length > 0 && !trimmed.startsWith("{")) out.push(trimmed)
  }
  return out
}

const BashCommandArgFromJson = Schema.fromJsonString(Schema.Struct({ command: Schema.String }))

function extractBashCommand(record: Readonly<Record<string, unknown>> | undefined, rawArgs?: string): string | undefined {
  if (record && typeof record["command"] === "string") return record["command"]
  if (typeof rawArgs === "string" && rawArgs.trim().length > 0) {
    if (rawArgs.trim().startsWith("{")) {
      const decoded = Schema.decodeOption(BashCommandArgFromJson)(rawArgs)
      return Option.isSome(decoded) ? decoded.value.command : undefined
    }
    return rawArgs
  }
  return undefined
}

function extractTaintedFileList(
  source: BuildFileTaintTracker | ReadonlySet<string> | ReadonlyArray<string> | undefined
): ReadonlyArray<string> {
  if (!source) return []
  if (source instanceof BuildFileTaintTracker) return source.getTaintedFiles()
  if (Array.isArray(source)) return source.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
  return [...(source as ReadonlySet<string>)]
}

export interface FiveTierPolicyEvaluatorLike {
  evaluate(input: {
    readonly toolName: string
    readonly isReadOnly?: boolean | undefined
    readonly rawArgs?: string | undefined
    readonly parsedInput?: unknown
    readonly cwd?: string | undefined
    readonly allowExternalNonCoreRmToPrompt?: boolean | undefined
  }): {
    readonly behavior: "allow" | "deny" | "ask"
    readonly reason: string
    readonly code?: string | undefined
    readonly matchedTier?: string | undefined
    readonly matchedRule?: {
      readonly toolName: string
      readonly behavior: "allow" | "deny" | "ask"
      readonly source?: string | undefined
      readonly pattern?: string | undefined
      readonly tier?: string | undefined
    } | undefined
  }
  getDedicatedRules?(): ReadonlyArray<{
    readonly toolName: string
    readonly behavior: "allow" | "deny" | "ask"
    readonly source?: string | undefined
    readonly pattern?: string | undefined
    readonly tier?: string | undefined
  }>
  isManagedRulesOnly?(): boolean
  isWorkspaceTrusted?(): boolean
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
  readonly planMode?: boolean | undefined
  readonly sealedPlanCeiling?: SealedPlanPermissionCeiling | undefined
  readonly buildFileTaint?: BuildFileTaintTracker | ReadonlySet<string> | ReadonlyArray<string> | undefined
  readonly fiveTierPolicy?: FiveTierPolicyEvaluatorLike | undefined
}

const VALID_CONTRACT_SOURCES = new Set<PermissionRuleSource>([
  "policy", "cli", "localSettings", "projectSettings", "userSettings", "session"
])

function toContractRuleOrUndefined(raw: {
  readonly toolName: string
  readonly behavior: "allow" | "deny" | "ask"
  readonly source?: string | undefined
  readonly pattern?: string | undefined
  readonly tier?: string | undefined
}): PermissionRule | undefined {
  if (raw.tier === "plugin" || raw.source === "plugin") return undefined
  const mappedSource: PermissionRuleSource =
    raw.tier === "admin" ? "policy"
      : raw.source && VALID_CONTRACT_SOURCES.has(raw.source as PermissionRuleSource)
        ? (raw.source as PermissionRuleSource)
        : raw.tier === "user" ? "userSettings"
          : raw.tier === "workspace" ? "projectSettings"
            : "policy"
  return raw.pattern !== undefined
    ? { toolName: raw.toolName, behavior: raw.behavior, source: mappedSource, pattern: raw.pattern }
    : { toolName: raw.toolName, behavior: raw.behavior, source: mappedSource }
}

function doesRuleTierMatchRequest(
  candidateRules: ReadonlyArray<PermissionRule>,
  options: EvaluateAgentToolPermissionOptions,
  bashCommand: string | undefined
): boolean {
  if (candidateRules.length === 0) return false
  const nonAllow = candidateRules.filter((r) => r.behavior !== "allow")
  if (nonAllow.length > 0) {
    const probe = evaluatePermission({
      toolName: options.toolName, isReadOnly: false, isFileEdit: false,
      mode: "manual", rules: nonAllow, rawArgs: options.rawArgs, input: options.input
    })
    if (probe.reason._tag === "Rule") return true
  }
  const allowOnly = candidateRules.filter((r) => r.behavior === "allow")
  if (allowOnly.length === 0) return false
  if (bashCommand !== undefined) {
    if (evaluateShellCommandRules(bashCommand, allowOnly, options.toolName).overallBehavior === "allow") {
      return true
    }
  }
  const allowProbe = evaluatePermission({
    toolName: options.toolName, isReadOnly: false, isFileEdit: false,
    mode: "manual", rules: allowOnly, rawArgs: options.rawArgs, input: options.input
  })
  return allowProbe.behavior === "allow" && (allowProbe.reason._tag === "Rule" || allowProbe.reason._tag === "SubcommandResults")
}

function selectWinningFiveTierHostRules(
  allHostRules: ReadonlyArray<PermissionRule>,
  options: EvaluateAgentToolPermissionOptions,
  bashCommand: string | undefined
): { readonly effectiveRules: ReadonlyArray<PermissionRule>; readonly matchedHostTier: boolean } {
  const tier5 = allHostRules.filter((r) => r.source === "policy")
  const tier4 = allHostRules.filter((r) => r.source === "cli" || r.source === "userSettings" || r.source === "session")
  const tier3 = allHostRules.filter((r) => r.source === "localSettings" || r.source === "projectSettings")

  if (doesRuleTierMatchRequest(tier5, options, bashCommand)) {
    return { effectiveRules: tier5, matchedHostTier: true }
  }
  const tier5And4 = [...tier5, ...tier4]
  if (doesRuleTierMatchRequest(tier5And4, options, bashCommand)) {
    return { effectiveRules: tier5And4, matchedHostTier: true }
  }
  const tier5To3 = [...tier5And4, ...tier3]
  if (doesRuleTierMatchRequest(tier5To3, options, bashCommand)) {
    return { effectiveRules: tier5To3, matchedHostTier: true }
  }
  return { effectiveRules: tier5To3, matchedHostTier: false }
}

export function evaluateAgentToolPermission(options: EvaluateAgentToolPermissionOptions): PermissionDecision {
  const isSealedPlanMode = options.mode === "plan" || options.planMode === true
  const parsedInputObj = extractInputObject(options.input ?? options.rawArgs)
  const inputRecord = parsedInputObj ?? options.rawArgs
  const effectiveCwd = options.cwd ?? process.cwd()
  const toolLower = options.toolName.trim().toLowerCase()
  const bashCommand = toolLower === "bash" ? extractBashCommand(parsedInputObj, options.rawArgs) : undefined

  let fiveTierVerdict: ReturnType<FiveTierPolicyEvaluatorLike["evaluate"]> | undefined
  let mergedHostRules: Array<PermissionRule> = [...options.rules]

  if (options.fiveTierPolicy) {
    const effectiveRawForPolicy = options.rawArgs ?? (parsedInputObj ? JSON.stringify(parsedInputObj) : undefined)
    fiveTierVerdict = options.fiveTierPolicy.evaluate({
      toolName: options.toolName,
      isReadOnly: options.isReadOnly,
      rawArgs: effectiveRawForPolicy,
      parsedInput: options.input,
      cwd: effectiveCwd,
      allowExternalNonCoreRmToPrompt: true
    })

    // Hard `[hook_write_deny]` and confined workspace escapes ALWAYS fail-closed with `SafetyCheck`
    if (
      fiveTierVerdict.code === "hook_write_deny" ||
      fiveTierVerdict.code === "workspace_escape" ||
      fiveTierVerdict.reason.includes("[hook_write_deny]")
    ) {
      return {
        behavior: "deny",
        reason: PermissionDecisionReason.cases.SafetyCheck.make({ check: fiveTierVerdict.reason })
      }
    }

    if (typeof options.fiveTierPolicy.getDedicatedRules === "function") {
      const managedOnly = options.fiveTierPolicy.isManagedRulesOnly?.() === true
      const wsTrusted = options.fiveTierPolicy.isWorkspaceTrusted?.() !== false
      const dedicatedHostRules: Array<PermissionRule> = []
      for (const dr of options.fiveTierPolicy.getDedicatedRules()) {
        const mapped = toContractRuleOrUndefined(dr)
        if (mapped) dedicatedHostRules.push(mapped)
      }
      const filteredCallerRules = options.rules.filter((r) => {
        if (managedOnly && r.source !== "policy") return false
        if (!wsTrusted && r.source === "projectSettings") return false
        return true
      })
      mergedHostRules = [...dedicatedHostRules, ...filteredCallerRules]
    } else if (fiveTierVerdict.code === undefined && fiveTierVerdict.behavior === "deny") {
      // Support minimal unit-test stub `{ evaluate: () => ({ behavior: "deny", reason }) }`
      return {
        behavior: "deny",
        reason: PermissionDecisionReason.cases.SafetyCheck.make({ check: fiveTierVerdict.reason })
      }
    } else if (fiveTierVerdict.code === "rule" && fiveTierVerdict.matchedRule) {
      const mapped = toContractRuleOrUndefined(fiveTierVerdict.matchedRule)
      if (mapped) mergedHostRules = [mapped, ...mergedHostRules]
    }
  }

  const { effectiveRules, matchedHostTier } = selectWinningFiveTierHostRules(mergedHostRules, options, bashCommand)

  // Tier-2 `"plugin"` `"deny"` / `"ask"` applies ONLY when no Tier 5/4/3 host rule superseded it (`SPEC.md` §2.3)
  if (
    fiveTierVerdict &&
    fiveTierVerdict.matchedTier === "plugin" &&
    (fiveTierVerdict.behavior === "deny" || fiveTierVerdict.behavior === "ask") &&
    !matchedHostTier
  ) {
    const pluginBehavior =
      isSealedPlanMode || (!isSealedPlanMode && toContractPermissionMode(options.mode as AgentPermissionMode) === "dontAsk")
        ? "deny"
        : fiveTierVerdict.behavior
    return {
      behavior: pluginBehavior,
      reason: PermissionDecisionReason.cases.SafetyCheck.make({ check: fiveTierVerdict.reason })
    }
  }

  // 1. Sealed read-only `plan` mode ceiling (#14906)
  if (isSealedPlanMode) {
    const denyOnlyAndAskRules = effectiveRules.filter((r) => r.behavior !== "allow")
    const isSafePlanBash = toolLower === "bash" && bashCommand !== undefined && isSafePlanModeShellCommand(bashCommand)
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
      if (basePlanCheck.reason._tag === "Rule") return basePlanCheck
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

  const contractMode = toContractPermissionMode(options.mode as AgentPermissionMode)
  const resolvedMatchedTrustedSkill =
    options.matchedTrustedSkill ??
    (options.trustedSkills && options.trustedSkills.length > 0
      ? attributeToolCallToTrustedSkill(options.toolName, inputRecord, effectiveCwd, options.trustedSkills)
      : undefined)

  const decision = evaluatePermission({
    toolName: options.toolName,
    isReadOnly: options.isReadOnly,
    isFileEdit: isFileEditToolName(toolLower),
    mode: contractMode,
    rules: effectiveRules,
    rawArgs: options.rawArgs,
    input: options.input,
    cwd: options.cwd,
    additionalDirs: options.additionalDirs,
    confineWorkspace: options.confineWorkspace,
    trustedSkills: options.trustedSkills,
    matchedTrustedSkill: resolvedMatchedTrustedSkill
  })

  if (decision.behavior === "deny") return decision

  const fallbackBehavior: PermissionBehavior = contractMode === "dontAsk" ? "deny" : "ask"

  // 2. Shell escape rejection on prefix/pattern auto-approval
  if (
    decision.behavior === "allow" &&
    contractMode !== "bypassPermissions" &&
    bashCommand !== undefined &&
    (decision.reason._tag === "Rule" || decision.reason._tag === "SubcommandResults")
  ) {
    const allowOnlyRules = effectiveRules.filter((r) => r.behavior === "allow")
    const escapeCheck = detectShellAutoApprovalEscape(bashCommand, {
      allowExplicitSafeChaining: true,
      allowedSegmentMatcher: (sub) => evaluateShellCommandRules(sub.raw, allowOnlyRules, options.toolName).overallBehavior === "allow"
    })
    if (escapeCheck.escaped) {
      return {
        behavior: fallbackBehavior,
        reason: PermissionDecisionReason.cases.SafetyCheck.make({
          check: escapeCheck.detail ?? "Shell command substitution / eval escape cannot be auto-approved via prefix rules"
        })
      }
    }
  }

  // 3. Step-by-step `..` protected-root check across ALL target path fields
  if (decision.behavior === "allow" && contractMode !== "bypassPermissions") {
    const isMutatingFile = isFileEditToolName(toolLower) || (!options.isReadOnly && toolLower !== "bash")
    const targetFilePaths = isMutatingFile ? extractAllTargetPathsFromRecord(parsedInputObj, options.rawArgs) : []

    for (const targetFilePath of targetFilePaths) {
      if (options.cwd !== undefined) {
        const confCheck = checkFilePathConfinement({ filePath: targetFilePath, cwd: options.cwd, additionalDirs: options.additionalDirs })
        if (!confCheck.allowed) {
          return {
            behavior: fallbackBehavior,
            reason: PermissionDecisionReason.cases.WorkingDir.make({ path: targetFilePath })
          }
        }
      }
      const stepCheck = checkStepByStepProtectedPath(effectiveCwd, targetFilePath, { allowOpenAgentsPlans: true })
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
          const stepCheck = checkStepByStepProtectedPath(effectiveCwd, redir.target, { allowOpenAgentsPlans: true })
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

  // 4. Session build-file mutation taint guard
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

  // 5. Immutable `SealedPlanPermissionCeiling` capability narrowing
  if (options.sealedPlanCeiling !== undefined) {
    const ceilingRes = evaluateSealedPlanPermissionCeiling(options.sealedPlanCeiling, {
      toolName: options.toolName,
      isReadOnly: options.isReadOnly,
      rawArgs: options.rawArgs,
      input: options.input,
      cwd: effectiveCwd,
      rejectBehavior: fallbackBehavior
    })
    if (!ceilingRes.withinCeiling && ceilingRes.decision !== undefined) return ceilingRes.decision
  }

  return decision
}

export function parsePermissionRuleSpec(
  spec: string,
  behavior: PermissionBehavior,
  source: PermissionRuleSource
): PermissionRule | undefined {
  const trimmed = spec.trim()
  if (trimmed.length === 0) return undefined

  const parenMatch = /^([a-zA-Z0-9_*?/-]+)\(([\s\S]+)\)$/.exec(trimmed)
  if (parenMatch) {
    const toolName = parenMatch[1]!.trim()
    const pattern = parenMatch[2]!.trim()
    if (toolName.length === 0) return undefined
    return pattern.length > 0 ? { toolName, behavior, source, pattern } : { toolName, behavior, source }
  }

  const colonIdx = trimmed.indexOf(":")
  if (colonIdx > 0) {
    const toolName = trimmed.slice(0, colonIdx).trim()
    const pattern = trimmed.slice(colonIdx + 1).trim()
    if (toolName.length > 0 && /^[a-zA-Z0-9_*?/-]+$/.test(toolName)) {
      return pattern.length > 0 ? { toolName, behavior, source, pattern } : { toolName, behavior, source }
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
  const addShorthand = (list: ReadonlyArray<string> | undefined, behavior: PermissionBehavior): void => {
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

export function parseAdditionalDirectoriesFromSettingsJson(rawJson: string): ReadonlyArray<string> {
  const decoded = Schema.decodeOption(SettingsPermissionsFromJson)(rawJson)
  if (Option.isNone(decoded)) return []
  const dirs = decoded.value.permissions?.additionalDirectories
  return dirs ? dirs.map((d) => d.trim()).filter((d) => d.length > 0) : []
}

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
    { filePath: path.join(options.cwd, ".openagents", "settings.local.json"), source: "localSettings" },
    { filePath: path.join(options.cwd, ".psionic", "settings.local.json"), source: "localSettings" }
  ]
  if (trustedWorkspace) {
    sources.push(
      { filePath: path.join(options.cwd, ".openagents", "settings.json"), source: "projectSettings" },
      { filePath: path.join(options.cwd, ".psionic", "settings.json"), source: "projectSettings" }
    )
  }
  sources.push({ filePath: path.join(home, ".openagents", "psionic-code", "settings.json"), source: "userSettings" })

  const collected: Array<PermissionRule> = []
  for (const entry of sources) {
    try {
      if (!fs.existsSync(entry.filePath)) continue
      collected.push(...parsePermissionRulesFromSettingsJson(fs.readFileSync(entry.filePath, "utf8"), entry.source))
    } catch { /* Ignore unreadable settings file */ }
  }
  return collected
}

export function formatPermissionRuleSpec(rule: Pick<PermissionRule, "toolName" | "pattern">): string {
  const pat = rule.pattern?.trim()
  return !pat || pat.length === 0 ? rule.toolName : `${rule.toolName}:${pat}`
}

export function resolvePermissionSettingsFilePath(options: {
  readonly cwd: string
  readonly homeDir?: string | undefined
  readonly scope: Exclude<PermissionUpdateScope, "session">
}): string {
  if (options.scope === "localSettings") return path.join(options.cwd, ".psionic", "settings.local.json")
  if (options.scope === "projectSettings") return path.join(options.cwd, ".psionic", "settings.json")
  return path.join(options.homeDir ?? os.homedir(), ".openagents", "psionic-code", "settings.json")
}

export interface PersistPermissionRuleResult {
  readonly filePath: string
  readonly spec: string
  readonly scope: Exclude<PermissionUpdateScope, "session">
  readonly added: boolean
}

export function persistPermissionRuleToSettings(options: {
  readonly cwd: string
  readonly homeDir?: string | undefined
  readonly scope: Exclude<PermissionUpdateScope, "session">
  readonly rule: PermissionRule
}): PersistPermissionRuleResult {
  const filePath = resolvePermissionSettingsFilePath({ cwd: options.cwd, homeDir: options.homeDir, scope: options.scope })
  const spec = formatPermissionRuleSpec(options.rule)
  const bucket = options.rule.behavior

  let rootObj: Record<string, unknown> = {}
  if (fs.existsSync(filePath)) {
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(filePath, "utf8"))
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        rootObj = { ...(parsed as Record<string, unknown>) }
      }
    } catch { rootObj = {} }
  }

  const existingPerms =
    typeof rootObj["permissions"] === "object" && rootObj["permissions"] !== null && !Array.isArray(rootObj["permissions"])
      ? { ...(rootObj["permissions"] as Record<string, unknown>) }
      : {}

  const existingList = Array.isArray(existingPerms[bucket])
    ? (existingPerms[bucket] as Array<unknown>).filter((item): item is string => typeof item === "string")
    : []

  const alreadyPresent = existingList.includes(spec)
  existingPerms[bucket] = alreadyPresent ? existingList : [...existingList, spec]
  rootObj["permissions"] = existingPerms

  if (!alreadyPresent) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 })
    const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`
    fs.writeFileSync(tmpPath, `${JSON.stringify(rootObj, null, 2)}\n`, { encoding: "utf8", mode: 0o600 })
    fs.renameSync(tmpPath, filePath)
  }

  return { filePath, spec, scope: options.scope, added: !alreadyPresent }
}

export function formatPermissionRulesSummary(rules: ReadonlyArray<PermissionRule>): string {
  if (rules.length === 0) return "Active rules: (none)"
  const lines = [`Active rules (${rules.length}):`]
  for (const r of rules.slice(0, 20)) {
    const pat = r.pattern ? `(${r.pattern})` : ""
    lines.push(`  • [${r.source}] ${r.behavior} ${r.toolName}${pat}`)
  }
  if (rules.length > 20) lines.push(`  … (+${rules.length - 20} more)`)
  return lines.join("\n")
}
