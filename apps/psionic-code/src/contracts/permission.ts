/**
 * Layer 4 — Permission modes, closed decision-reason union, and bypass-immune rule arbitration.
 *
 * Security invariant: explicit deny rules ALWAYS win, even under `bypassPermissions` or
 * an approving hook.
 */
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

export {
  PERMISSION_SOURCE_PRECEDENCE,
  PermissionBehavior,
  PermissionDecision,
  PermissionDecisionReason,
  PermissionMode,
  PermissionRule,
  PermissionRuleSource,
  normalizePermissionMode,
  type CompoundShellPermissionEvaluation,
  type ParsedShellAst,
  type ParsedShellCommand,
  type PermissionRequest,
  type ShellCommandOrigin,
  type ShellHeredoc,
  type ShellOperator,
  type ShellRedirect,
  type SubcommandPermissionResult,
  type TrustedSkillProvenance,
  type TrustedSkillSource
} from "./permission/schemasAndTypes.ts"

export {
  extractShellSubcommands,
  parseShellAst,
  parseShellCommandAst,
  splitShellCommands
} from "./permission/shellAstParser.ts"

export {
  evaluateShellCommandRules,
  extractBlanketDeniedToolNames,
  isBlanketDenyRule,
  ruleMatches
} from "./permission/ruleMatcher.ts"

export {
  evaluatePermission,
  isCredentialFilePath,
  isPathWithinAllowedDirs,
  isProtectedConfigOrHookPath
} from "./permission/pathAndPolicyEvaluator.ts"
