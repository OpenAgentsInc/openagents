import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  detectDestructiveGitOperationsFromAst,
  formatDestructiveGitSafetyCheck,
  inspectGitCheckoutProtection,
  isPatternSpecificToDestructiveGitMatch,
  type DestructiveGitMatch
} from "../destructiveGit.ts"
import {
  evaluateShellCommandRules,
  extractBashCommandFromRequest,
  extractEffectiveRulePattern,
  extractParsedInputRecord,
  ruleMatches
} from "./ruleMatcher.ts"
import {
  PERMISSION_SOURCE_PRECEDENCE,
  PermissionDecisionReason,
  type ParsedShellAst,
  type PermissionDecision,
  type PermissionRequest,
  type PermissionRule,
  type TrustedSkillProvenance
} from "./schemasAndTypes.ts"
import { parseShellCommandAst } from "./shellAstParser.ts"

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
