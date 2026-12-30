/**
 * Layer 2 — Unified agent permission modes, 5-tier precedence (`Admin > User > Workspace > Plugin > Default`),
 * persisted rule loader, sealed `plan` mode & `SealedPlanPermissionCeiling` capability envelopes,
 * build-file mutation taint guard, step-by-step `..` protected-root verification, and `evaluatePermission()` bridge.
 */
import fs from "node:fs"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  AgentPermissionMode,
  BUILD_CONFIG_BASENAMES,
  PermissionUpdateScope,
  SAFE_PLAN_DEV_REDIRECTS,
  SAFE_STDOUT_STDERR_REDIRECT_OPS,
  createSealedPlanPermissionCeiling,
  detectEvalOrShellDashC,
  enforcePermissionFloor,
  extractUrlsFromText,
  formatApprovalFeedbackForModel,
  formatPermissionModeLabel,
  formatPermissionRuleSpec,
  formatPermissionRulesSummary,
  isBuildConfigFilePath,
  isFileEditToolName,
  isMutatingToolName,
  isSafePlanRedirectTarget,
  loadPersistedPermissionRules,
  matchesCeilingCommandPrefix,
  matchesCeilingNetworkAllowlist,
  matchesCeilingWriteGlobs,
  nextPermissionMode,
  normalizeToolApprovalDecision,
  parseAdditionalDirectoriesFromSettingsJson,
  parseAgentPermissionMode,
  parsePermissionRuleSpec,
  parsePermissionRulesFromSettingsJson,
  permissionModeRank,
  persistPermissionRuleToSettings,
  resolvePermissionSettingsFilePath,
  scanQuoteAwareRawShellEscapes,
  toContractPermissionMode,
  toLegacyToolApprovalDecision,
  unwrapSubcommandArgv,
  verifySealedPlanPermissionCeiling,
  type ExtendedAgentPermissionMode,
  type PermissionUpdate as EnginePermissionUpdate,
  type PersistPermissionRuleResult,
  type SealedPlanPermissionCeiling,
  type SealedPlanPermissionCeilingSpec,
  type ShellAutoApprovalEscapeCheck,
  type ShellAutoApprovalEscapeKind,
  type StructuredToolApprovalDecision as EngineStructuredToolApprovalDecision,
  type ToolApprovalDecision,
  type ToolApprovalDecisionKind,
  type ToolApprovalResult as EngineToolApprovalResult
} from "@openagentsinc/agent/psionic-engine/turn/sealedPlanCeilingAndRuleSettings.ts"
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

export type PermissionUpdate = EnginePermissionUpdate<PermissionRule>
export type StructuredToolApprovalDecision = EngineStructuredToolApprovalDecision<PermissionRule>
export type ToolApprovalResult = EngineToolApprovalResult<PermissionRule>

export {
  AgentPermissionMode,
  BUILD_CONFIG_BASENAMES,
  PROTECTED_WORKSPACE_ROOTS,
  PermissionUpdateScope,
  attributeToolCallToTrustedSkill,
  checkStepByStepProtectedPath,
  createSealedPlanPermissionCeiling,
  enforcePermissionFloor,
  evaluatePermission,
  extractBlanketDeniedToolNames,
  formatApprovalFeedbackForModel,
  formatPermissionModeLabel,
  formatPermissionRuleSpec,
  formatPermissionRulesSummary,
  isBuildConfigFilePath,
  isCredentialFilePath,
  isFileEditToolName,
  isMutatingToolName,
  isPathWithinAllowedDirs,
  isProtectedConfigOrHookPath,
  isSafePlanRedirectTarget,
  loadPersistedPermissionRules,
  nextPermissionMode,
  normalizePermissionMode,
  normalizeToolApprovalDecision,
  parseAdditionalDirectoriesFromSettingsJson,
  parseAgentPermissionMode,
  parsePermissionRuleSpec,
  parsePermissionRulesFromSettingsJson,
  permissionModeRank,
  persistPermissionRuleToSettings,
  resolvePermissionSettingsFilePath,
  resolveTrustedSkillProvenance,
  resolveTrustedSkillsProvenanceList,
  toContractPermissionMode,
  toLegacyToolApprovalDecision,
  verifySealedPlanPermissionCeiling,
  withTrustedSkillApprovalProvenance,
  type ExtendedAgentPermissionMode,
  type PermissionDecision,
  type PermissionMode,
  type PermissionRequest,
  type PermissionRule,
  type PermissionRuleSource,
  type PersistPermissionRuleResult,
  type ProtectedPathStepCheckOptions,
  type ProtectedPathStepCheckResult,
  type SealedPlanPermissionCeiling,
  type SealedPlanPermissionCeilingSpec,
  type ShellAutoApprovalEscapeCheck,
  type ShellAutoApprovalEscapeKind,
  type ToolApprovalDecision,
  type ToolApprovalDecisionKind,
  type TrustedSkillProvenance,
  type TrustedSkillSource
}

export interface ToolApprovalRequest {
  readonly toolName: string
  readonly summary: string
  readonly rawArgs: string
  readonly reason?: string | undefined
  readonly workerId?: string | undefined
  readonly workerName?: string | undefined
  readonly signal?: AbortSignal | undefined
  readonly trustedSkills?: ReadonlyArray<TrustedSkillProvenance> | undefined
  readonly matchedTrustedSkill?: TrustedSkillProvenance | undefined
}

export type ToolApprovalHandler = (request: ToolApprovalRequest) => Promise<ToolApprovalDecision>
export type StructuredToolApprovalHandler = (
  request: ToolApprovalRequest
) => Promise<ToolApprovalResult>

export interface FilePathConfinementOptions {
  readonly filePath: string
  readonly cwd: string
  readonly additionalDirs?: ReadonlyArray<string> | undefined
}

export interface FilePathConfinementResult {
  readonly allowed: boolean
  readonly reason?: string | undefined
}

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
      return { allowed: false, reason: err instanceof Error ? err.message : String(err) }
    }
  }
  return { allowed: true }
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
  if (
    ast.hasParseError ||
    ast.hasSubstitution ||
    ast.hasSubshell ||
    ast.hasHeredoc ||
    ast.commands.length === 0
  )
    return false
  for (const sub of ast.commands) {
    if (sub.envAssignments.length > 0 || !isReadOnlyShellCommand(sub.command)) return false
    for (const redir of sub.redirects) {
      if (!redir.isWrite) return false
      const opWithFd = `${redir.fd ?? ""}${redir.operator}`
      if (
        !SAFE_STDOUT_STDERR_REDIRECT_OPS.has(opWithFd) &&
        !SAFE_STDOUT_STDERR_REDIRECT_OPS.has(redir.operator)
      )
        return false
      if (!isSafePlanRedirectTarget(redir.target)) return false
    }
  }
  return true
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
  if (trimmed.length === 0)
    return { escaped: true, kind: "parse_error", detail: "Empty shell command" }
  const rawScan = scanQuoteAwareRawShellEscapes(trimmed)
  if (rawScan) return rawScan

  const ast = parseShellCommandAst(trimmed)
  if (ast.hasParseError)
    return {
      escaped: true,
      kind: "parse_error",
      detail: ast.parseError ?? "Malformed shell syntax"
    }
  if (ast.hasSubstitution)
    return {
      escaped: true,
      kind: "command_substitution",
      detail: "Shell command/process substitution detected"
    }
  if (ast.hasSubshell)
    return {
      escaped: true,
      kind: "subshell",
      detail: "Subshell group (...) cannot be auto-approved via prefix rules"
    }
  if (ast.commands.length === 0)
    return { escaped: true, kind: "parse_error", detail: "No executable shell segment parsed" }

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
const CARGO_BUILD_SUBCOMMANDS: ReadonlySet<string> = new Set([
  "build",
  "test",
  "run",
  "check",
  "clippy",
  "bench",
  "install"
])
const PYTHON_RUNNERS: ReadonlySet<string> = new Set([
  "python",
  "python3",
  "uv",
  "poetry",
  "pdm",
  "pip",
  "pip3"
])

export function isBuildOrTestRunnerCommand(command: string): boolean {
  const trimmed = command.trim()
  if (trimmed.length === 0) return false
  const ast = parseShellCommandAst(trimmed)
  if (ast.hasParseError) return true

  for (const sub of ast.commands) {
    const argv = unwrapSubcommandArgv(sub.argv)
    if (argv.length === 0) continue
    const rawExe = argv[0]!
    const baseExe = (
      rawExe.includes("/") ? (rawExe.split("/").pop() ?? rawExe) : rawExe
    ).toLowerCase()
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
    if (
      PYTHON_RUNNERS.has(baseExe) &&
      /\b(?:pytest|unittest|setup\.py|install|build|run|sync|tox|nox)\b/.test(
        args.join(" ").toLowerCase()
      )
    ) {
      return true
    }
    if (
      baseExe === "git" &&
      args.filter((a) => !a.startsWith("-"))[0]?.toLowerCase() === "submodule"
    ) {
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
      for (const target of extractAllTargetPathsFromRecord(
        record,
        typeof inputOrRawArgs === "string" ? inputOrRawArgs : undefined
      )) {
        if (this.recordFileMutation(target)) recorded = true
      }
      return recorded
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
          if (redir.isWrite && this.recordFileMutation(redir.target)) recorded = true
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
    for (const f of specificFiles) this.taintedPaths.delete(f.trim().replace(/\\/g, "/"))
  }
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
  const reject = (
    detail: string
  ): { readonly withinCeiling: false; readonly decision: PermissionDecision } => ({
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

  if (
    toolLower === "webfetch" ||
    toolLower === "web_fetch" ||
    toolLower === "fetch" ||
    (inputRecord !== undefined && typeof inputRecord["url"] === "string")
  ) {
    const urlVal =
      inputRecord && typeof inputRecord["url"] === "string" ? inputRecord["url"].trim() : ""
    if (!urlVal || !matchesCeilingNetworkAllowlist(urlVal, ceiling.networkAllowlist)) {
      return reject(
        `Network target '${urlVal || toolLower}' is outside sealed plan networkAllowlist`
      )
    }
    return { withinCeiling: true }
  }

  if (toolLower === "bash") {
    const bashCmd = extractBashCommand(inputRecord, req.rawArgs)
    if (!bashCmd) return reject("Missing bash command for sealed plan evaluation")
    const escapeCheck = detectShellAutoApprovalEscape(bashCmd, {
      allowExplicitSafeChaining: true,
      allowedSegmentMatcher: (sub) =>
        matchesCeilingCommandPrefix(sub.command, ceiling.allowedBashPrefixes)
    })
    if (escapeCheck.escaped)
      return reject(escapeCheck.detail ?? "Command rejected by shell escape guard")
    for (const url of extractUrlsFromText(bashCmd)) {
      if (!matchesCeilingNetworkAllowlist(url, ceiling.networkAllowlist)) {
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
        if (!matchesCeilingWriteGlobs(redir.target, effectiveCwd, ceiling.allowedWriteGlobs)) {
          return reject(`Redirect target '${redir.target}' is outside allowedWriteGlobs`)
        }
      }
    }
    return { withinCeiling: true }
  }

  if (isFileEditToolName(toolLower) || (!req.isReadOnly && toolLower !== "bash")) {
    const targetPaths = extractAllTargetPathsFromRecord(inputRecord, req.rawArgs)
    if (targetPaths.length === 0)
      return reject(`Mutating tool '${req.toolName}' is not permitted by sealed plan ceiling`)
    for (const targetPath of targetPaths) {
      if (checkStepByStepProtectedPath(effectiveCwd, targetPath).protected) {
        return reject(`Target '${targetPath}' touches a protected workspace root`)
      }
      if (!matchesCeilingWriteGlobs(targetPath, effectiveCwd, ceiling.allowedWriteGlobs)) {
        return reject(`Write target '${targetPath}' is outside sealed plan allowedWriteGlobs`)
      }
    }
    return { withinCeiling: true }
  }

  if (req.isReadOnly) {
    return ceiling.allowReadOnlyTools
      ? { withinCeiling: true }
      : reject(`Read-only tool '${req.toolName}' disabled by sealed plan ceiling`)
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

const MULTI_TARGET_PATH_KEYS = [
  "filePath",
  "file_path",
  "path",
  "notebook_path",
  "notebookPath",
  "targetPath",
  "target_path",
  "destination",
  "toPath",
  "to_path",
  "newPath",
  "new_path",
  "dest",
  "to",
  "fromPath",
  "from_path",
  "oldPath",
  "old_path"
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

function extractBashCommand(
  record: Readonly<Record<string, unknown>> | undefined,
  rawArgs?: string
): string | undefined {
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
  if (Array.isArray(source))
    return source.filter(
      (item): item is string => typeof item === "string" && item.trim().length > 0
    )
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
    readonly allowHostProtectedMaintenance?: boolean | undefined
  }): {
    readonly behavior: "allow" | "deny" | "ask"
    readonly reason: string
    readonly code?: string | undefined
    readonly matchedTier?: string | undefined
    readonly matchedRule?:
      | {
          readonly toolName: string
          readonly behavior: "allow" | "deny" | "ask"
          readonly source?: string | undefined
          readonly pattern?: string | undefined
          readonly tier?: string | undefined
        }
      | undefined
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
  readonly buildFileTaint?:
    | BuildFileTaintTracker
    | ReadonlySet<string>
    | ReadonlyArray<string>
    | undefined
  readonly fiveTierPolicy?: FiveTierPolicyEvaluatorLike | undefined
  readonly allowHostProtectedMaintenance?: boolean | undefined
}

const VALID_CONTRACT_SOURCES = new Set<PermissionRuleSource>([
  "policy",
  "cli",
  "localSettings",
  "projectSettings",
  "userSettings",
  "session"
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
    raw.tier === "admin"
      ? "policy"
      : raw.source && VALID_CONTRACT_SOURCES.has(raw.source as PermissionRuleSource)
        ? (raw.source as PermissionRuleSource)
        : raw.tier === "user"
          ? "userSettings"
          : raw.tier === "workspace"
            ? "projectSettings"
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
      toolName: options.toolName,
      isReadOnly: false,
      isFileEdit: false,
      mode: "manual",
      rules: nonAllow,
      rawArgs: options.rawArgs,
      input: options.input
    })
    if (probe.reason._tag === "Rule") return true
  }
  const allowOnly = candidateRules.filter((r) => r.behavior === "allow")
  if (allowOnly.length === 0) return false
  if (bashCommand !== undefined) {
    if (
      evaluateShellCommandRules(bashCommand, allowOnly, options.toolName).overallBehavior ===
      "allow"
    ) {
      return true
    }
  }
  const allowProbe = evaluatePermission({
    toolName: options.toolName,
    isReadOnly: false,
    isFileEdit: false,
    mode: "manual",
    rules: allowOnly,
    rawArgs: options.rawArgs,
    input: options.input
  })
  return (
    allowProbe.behavior === "allow" &&
    (allowProbe.reason._tag === "Rule" || allowProbe.reason._tag === "SubcommandResults")
  )
}

function selectWinningFiveTierHostRules(
  allHostRules: ReadonlyArray<PermissionRule>,
  options: EvaluateAgentToolPermissionOptions,
  bashCommand: string | undefined
): { readonly effectiveRules: ReadonlyArray<PermissionRule>; readonly matchedHostTier: boolean } {
  const tier5 = allHostRules.filter((r) => r.source === "policy")
  const tier4 = allHostRules.filter(
    (r) => r.source === "cli" || r.source === "userSettings" || r.source === "session"
  )
  const tier3 = allHostRules.filter(
    (r) => r.source === "localSettings" || r.source === "projectSettings"
  )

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

  let fiveTierVerdict: ReturnType<FiveTierPolicyEvaluatorLike["evaluate"]> | undefined
  let mergedHostRules: Array<PermissionRule> = [...options.rules]

  if (options.fiveTierPolicy) {
    const effectiveRawForPolicy =
      options.rawArgs ?? (parsedInputObj ? JSON.stringify(parsedInputObj) : undefined)
    fiveTierVerdict = options.fiveTierPolicy.evaluate({
      toolName: options.toolName,
      isReadOnly: options.isReadOnly,
      rawArgs: effectiveRawForPolicy,
      parsedInput: options.input,
      cwd: effectiveCwd,
      allowExternalNonCoreRmToPrompt: true,
      ...(options.allowHostProtectedMaintenance === true
        ? { allowHostProtectedMaintenance: true }
        : {})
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

  const { effectiveRules, matchedHostTier } = selectWinningFiveTierHostRules(
    mergedHostRules,
    options,
    bashCommand
  )

  // Tier-2 `"plugin"` `"deny"` / `"ask"` applies ONLY when no Tier 5/4/3 host rule superseded it (`SPEC.md` §2.3)
  if (
    fiveTierVerdict &&
    fiveTierVerdict.matchedTier === "plugin" &&
    (fiveTierVerdict.behavior === "deny" || fiveTierVerdict.behavior === "ask") &&
    !matchedHostTier
  ) {
    const pluginBehavior =
      isSealedPlanMode ||
      (!isSealedPlanMode &&
        toContractPermissionMode(options.mode as AgentPermissionMode) === "dontAsk")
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
    const isSafePlanBash =
      toolLower === "bash" && bashCommand !== undefined && isSafePlanModeShellCommand(bashCommand)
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

  // 3. Step-by-step `..` protected-root check across ALL target path fields
  if (decision.behavior === "allow" && contractMode !== "bypassPermissions") {
    const isMutatingFile =
      isFileEditToolName(toolLower) || (!options.isReadOnly && toolLower !== "bash")
    const targetFilePaths = isMutatingFile
      ? extractAllTargetPathsFromRecord(parsedInputObj, options.rawArgs)
      : []

    for (const targetFilePath of targetFilePaths) {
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
