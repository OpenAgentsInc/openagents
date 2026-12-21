/**
 * Pure 5-Tier Permission Rule Engine, Tier-2 Plugin Clamp, Subagent Meet Lattice,
 * and Protected Hook/Config Write Detectors for `PsionicEngine` (`#14899`, `#14926`, `#14929`).
 */
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import * as Match from "effect/Match"
import * as Schema from "effect/Schema"
import type { PinnedHostBinaryName } from "../sandbox/binaryPins.ts"
import {
  detectProtectedShellWriteTargetWithPredicate,
  extractAllMutationTargetPaths,
  extractPluginNamespace,
  globLikePermissionMatch,
  inheritMcpConfig,
  isToolScopedToPluginNamespace,
  matchesToolNameOrNamespacePattern,
  type InheritMcpConfigResult,
  type ParentMcpInheritanceSnapshot,
  type PinnedMcpServerGrant,
  type RequestedSubagentSpawnConfig as BaseRequestedSubagentSpawnConfig
} from "../sandbox/hostShellSandboxPolicy.ts"
import {
  HARD_PROTECTED_HOOK_SEGMENTS,
  isHardProtectedHookWritePath
} from "../tools/workspace/pathConfinement.ts"

export {
  extractPluginNamespace,
  inheritMcpConfig,
  isHardProtectedHookWritePath,
  isToolScopedToPluginNamespace,
  type InheritMcpConfigResult,
  type ParentMcpInheritanceSnapshot,
  type PinnedMcpServerGrant
}

export const HostSandboxPolicy = Schema.Literals(["enforced", "audited_off"])
export type HostSandboxPolicy = typeof HostSandboxPolicy.Type

export const SandboxNetworkPolicy = Schema.Literals(["default", "isolated"])
export type SandboxNetworkPolicy = typeof SandboxNetworkPolicy.Type

export const PolicyTier = Schema.Literals(["default", "plugin", "workspace", "user", "admin"])
export type PolicyTier = typeof PolicyTier.Type

export const POLICY_TIER_PRECEDENCE_RANK: Readonly<Record<PolicyTier, number>> = {
  default: 1,
  plugin: 2,
  workspace: 3,
  user: 4,
  admin: 5
}

export const DESCENDING_POLICY_TIERS: ReadonlyArray<PolicyTier> = [
  "admin",
  "user",
  "workspace",
  "plugin",
  "default"
]

export const HOST_SANDBOX_AUDITED_OFF_EVENT = "security.host_sandbox_audited_off" as const
export const HOST_BINARY_REPINNED_EVENT = "security.host_binary_repinned" as const
export const PLUGIN_POLICY_CLAMPED_EVENT = "security.plugin_policy_clamped" as const
export const SUBAGENT_UNINHERITED_MCP_REJECTED_EVENT =
  "security.subagent_uninherited_mcp_rejected" as const

export const EngineSecurityAuditEventKind = Schema.Literals([
  HOST_SANDBOX_AUDITED_OFF_EVENT,
  HOST_BINARY_REPINNED_EVENT,
  PLUGIN_POLICY_CLAMPED_EVENT,
  SUBAGENT_UNINHERITED_MCP_REJECTED_EVENT
])
export type EngineSecurityAuditEventKind = typeof EngineSecurityAuditEventKind.Type

export const EngineSecurityAuditActor = Schema.Literals(["owner", "cli", "policy", "plugin"])
export type EngineSecurityAuditActor = typeof EngineSecurityAuditActor.Type

export interface EngineSecurityAuditEvent {
  readonly event: EngineSecurityAuditEventKind
  readonly recordedAt: string
  readonly sessionId: string
  readonly actor: EngineSecurityAuditActor
  readonly reason: string
  readonly hostSandboxPolicy?: HostSandboxPolicy | undefined
  readonly sandboxNetworkPolicy?: SandboxNetworkPolicy | undefined
  readonly binaryName?: PinnedHostBinaryName | undefined
  readonly binaryRealpath?: string | undefined
  readonly binarySha256?: string | undefined
  readonly pluginId?: string | undefined
  readonly rejectedToolName?: string | undefined
  readonly prevDigest?: `urn:sha256:${string}` | undefined
  readonly digest: `urn:sha256:${string}`
}

export function computeSecurityAuditEventDigest(
  payload: Omit<EngineSecurityAuditEvent, "digest">
): `urn:sha256:${string}` {
  const canonical = JSON.stringify({
    actor: payload.actor,
    binaryName: payload.binaryName ?? null,
    binaryRealpath: payload.binaryRealpath ?? null,
    binarySha256: payload.binarySha256 ?? null,
    event: payload.event,
    hostSandboxPolicy: payload.hostSandboxPolicy ?? null,
    pluginId: payload.pluginId ?? null,
    prevDigest: payload.prevDigest ?? null,
    reason: payload.reason,
    recordedAt: payload.recordedAt,
    rejectedToolName: payload.rejectedToolName ?? null,
    sandboxNetworkPolicy: payload.sandboxNetworkPolicy ?? null,
    sessionId: payload.sessionId
  })
  return `urn:sha256:${crypto.createHash("sha256").update(canonical).digest("hex")}`
}

export const EnginePermissionMode = Schema.Literals([
  "auto",
  "ask",
  "manual",
  "acceptEdits",
  "dontAsk",
  "bypassPermissions"
])
export type EnginePermissionMode = typeof EnginePermissionMode.Type

export const EnginePermissionBehavior = Schema.Literals(["allow", "deny", "ask"])
export type EnginePermissionBehavior = typeof EnginePermissionBehavior.Type

export const EnginePermissionRuleSource = Schema.Literals([
  "policy",
  "cli",
  "localSettings",
  "projectSettings",
  "userSettings",
  "session",
  "plugin",
  "default"
])
export type EnginePermissionRuleSource = typeof EnginePermissionRuleSource.Type

export interface EnginePermissionRule {
  readonly toolName: string
  readonly behavior: EnginePermissionBehavior
  readonly source: EnginePermissionRuleSource
  readonly pattern?: string | undefined
  readonly tier?: PolicyTier | undefined
  readonly ruleId?: string | undefined
  readonly pluginNamespace?: string | undefined
  readonly pluginId?: string | undefined
}

export interface EnginePermissionVerdict {
  readonly behavior: EnginePermissionBehavior
  readonly reason: string
  readonly code?: string | undefined
  readonly matchedTier?: PolicyTier | undefined
  readonly matchedRule?: EnginePermissionRule | undefined
}

export interface EngineApprovalRequest {
  readonly toolName: string
  readonly summary: string
  readonly rawArgs: string
  readonly reason?: string | undefined
  readonly kind?: "permission" | "question" | "plan" | undefined
}

export interface EngineApprovalDecision {
  readonly kind: "allow" | "allow-session" | "deny"
  readonly feedback?: string | undefined
  readonly updatedInput?: Readonly<Record<string, unknown>> | undefined
  readonly switchToMode?: EnginePermissionMode | undefined
}

export function resolveRulePolicyTier(rule: EnginePermissionRule): PolicyTier {
  if (
    rule.source === "plugin" ||
    rule.pluginId !== undefined ||
    rule.pluginNamespace !== undefined
  ) {
    return "plugin"
  }
  if (rule.tier !== undefined) return rule.tier
  switch (rule.source) {
    case "policy":
      return "admin"
    case "userSettings":
    case "cli":
      return "user"
    case "projectSettings":
    case "localSettings":
    case "session":
      return "workspace"
    case "default":
      return "default"
  }
}

export function parseEnginePermissionMode(raw: string): EnginePermissionMode | undefined {
  switch (raw.trim().toLowerCase()) {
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

export function enginePermissionModeRank(mode: EnginePermissionMode): number {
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

export function enforceEnginePermissionFloor(
  floor: EnginePermissionMode,
  requested?: EnginePermissionMode
): EnginePermissionMode {
  if (requested === undefined) return floor
  return enginePermissionModeRank(requested) >= enginePermissionModeRank(floor) ? requested : floor
}

export type PluginRuleClampOutcome =
  | { readonly ok: true; readonly rule: EnginePermissionRule }
  | {
      readonly ok: false
      readonly code: "plugin_allow_forbidden" | "plugin_scope_escape" | "invalid_plugin_namespace"
      readonly reason: string
      readonly rejectedRule: EnginePermissionRule
    }

export function clampTier2PluginRule(
  candidate: EnginePermissionRule,
  pluginIdOrNamespace?: string | undefined
): PluginRuleClampOutcome {
  const nsSource = pluginIdOrNamespace ?? candidate.pluginNamespace ?? candidate.pluginId ?? ""
  const ns = extractPluginNamespace(nsSource)
  if (!/^[a-z0-9-]+$/.test(ns) || ns === "openagents" || ns === "psionic") {
    return {
      ok: false,
      code: "invalid_plugin_namespace",
      reason: `Plugin policy rule rejected: invalid or reserved plugin namespace '${nsSource}'.`,
      rejectedRule: candidate
    }
  }
  if (candidate.behavior === "allow") {
    return {
      ok: false,
      code: "plugin_allow_forbidden",
      reason: `Tier-2 plugin '${nsSource}' attempted to register forbidden 'allow' rule on '${candidate.toolName}' (only 'ask' or 'deny' permitted).`,
      rejectedRule: candidate
    }
  }
  if (!isToolScopedToPluginNamespace(candidate.toolName, ns)) {
    return {
      ok: false,
      code: "plugin_scope_escape",
      reason: `Tier-2 plugin '${nsSource}' attempted to register '${candidate.behavior}' rule on out-of-namespace tool '${candidate.toolName}' (must match '${ns}/*').`,
      rejectedRule: candidate
    }
  }
  return {
    ok: true,
    rule: {
      ...candidate,
      source: "plugin",
      tier: "plugin",
      pluginNamespace: ns,
      ...(pluginIdOrNamespace && pluginIdOrNamespace.includes("/")
        ? { pluginId: pluginIdOrNamespace.trim().toLowerCase() }
        : {})
    }
  }
}

export interface PluginPolicyClampResult {
  readonly acceptedRules: ReadonlyArray<EnginePermissionRule>
  readonly rejectedRules: ReadonlyArray<{
    readonly rule: EnginePermissionRule
    readonly code: string
    readonly reason: string
  }>
}

export function meetPermissionBehaviors(
  left: EnginePermissionBehavior,
  right: EnginePermissionBehavior
): EnginePermissionBehavior {
  if (left === "deny" || right === "deny") return "deny"
  if (left === "ask" || right === "ask") return "ask"
  return "allow"
}

export interface SubagentLatticeInput {
  readonly principalMode: EnginePermissionMode
  readonly workspaceMode: EnginePermissionMode
  readonly sessionMode: EnginePermissionMode
  readonly requestedMode?: EnginePermissionMode | undefined
}

export function computeSubagentMeetMode(input: SubagentLatticeInput): EnginePermissionMode {
  let effective = enforceEnginePermissionFloor(input.principalMode, input.workspaceMode)
  effective = enforceEnginePermissionFloor(effective, input.sessionMode)
  if (input.requestedMode !== undefined) {
    effective = enforceEnginePermissionFloor(effective, input.requestedMode)
  }
  return effective
}

export interface RequestedSubagentSpawnConfig extends BaseRequestedSubagentSpawnConfig {
  readonly requestedMode?: EnginePermissionMode | undefined
}

export const PROTECTED_SEGMENTS = HARD_PROTECTED_HOOK_SEGMENTS

export function isProtectedEngineWritePath(candidatePath: string, cwd?: string): boolean {
  if (isHardProtectedHookWritePath(candidatePath, cwd)) return true
  const resolved = path.resolve(cwd ?? process.cwd(), candidatePath)
  return path.basename(resolved.replaceAll("\\", "/")).toLowerCase() === "agents.md"
}

export function detectProtectedShellWriteTarget(command: string, cwd: string): string | undefined {
  const hasGitInit = /(?:^|[\s;|&()])git\s+init(?:\s|$|[;|&)])/.test(command)
  return detectProtectedShellWriteTargetWithPredicate(command, (cand) => {
    if (!isHardProtectedHookWritePath(cand, cwd)) return false
    if (
      hasGitInit &&
      (cand === ".git/config" || cand.replaceAll("\\", "/").endsWith("/.git/config")) &&
      !fs.existsSync(path.resolve(cwd, cand))
    ) {
      return false
    }
    return true
  })
}

export function isEnginePathWithinRoots(
  candidatePath: string,
  cwd: string,
  additionalDirs?: ReadonlyArray<string>
): boolean {
  const roots = [cwd, ...(additionalDirs ?? [])].map((dir) => {
    try {
      return fs.realpathSync(path.resolve(dir))
    } catch {
      return path.resolve(dir)
    }
  })
  const absCandidate = path.resolve(cwd, candidatePath)
  let realCandidate = absCandidate
  try {
    realCandidate = fs.realpathSync(absCandidate)
  } catch {
    try {
      realCandidate = path.join(
        fs.realpathSync(path.dirname(absCandidate)),
        path.basename(absCandidate)
      )
    } catch {
      realCandidate = absCandidate
    }
  }
  return roots.some(
    (root) => realCandidate === root || realCandidate.startsWith(`${root}${path.sep}`)
  )
}

function parseArgsRecord(rawArgs: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(rawArgs)
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    // Ignore non-JSON rawArgs
  }
  return undefined
}

export function extractPrimaryArg(rawArgs: string): string {
  const rec = parseArgsRecord(rawArgs)
  if (rec) {
    for (const key of ["command", "filePath", "file_path", "path", "url", "pattern", "query"]) {
      const val = rec[key]
      if (typeof val === "string" && val.trim().length > 0) return val.trim()
    }
  }
  return rawArgs.trim()
}

function extractShellCommandAndCwd(
  rawArgs: string,
  baseCwd: string
): { readonly command?: string | undefined; readonly cwd: string } {
  const rec = parseArgsRecord(rawArgs)
  const cmd = rec?.["command"] ?? rec?.["cmd"]
  const workdir = rec?.["workdir"] ?? rec?.["cwd"]
  const effectiveCwd =
    typeof workdir === "string" && workdir.trim().length > 0
      ? path.resolve(baseCwd, workdir.trim())
      : baseCwd
  return {
    command: typeof cmd === "string" && cmd.trim().length > 0 ? cmd.trim() : undefined,
    cwd: effectiveCwd
  }
}

export function extractBashDangerouslyDisableSandbox(rawArgs: string): boolean {
  return parseArgsRecord(rawArgs)?.["dangerouslyDisableSandbox"] === true
}

export interface EvaluateEngineToolInput {
  readonly toolName: string
  readonly isReadOnly: boolean
  readonly isFileEdit?: boolean | undefined
  readonly rawArgs: string
  readonly cwd: string
  readonly additionalDirs?: ReadonlyArray<string> | undefined
  readonly confineWorkspace?: boolean | undefined
  readonly allowHostProtectedMaintenance?: boolean | undefined
}

export function matchesPermissionRule(
  rule: EnginePermissionRule,
  toolName: string,
  primaryArg: string,
  rawArgs: string
): boolean {
  if (!matchesToolNameOrNamespacePattern(rule.toolName, toolName)) return false
  if (!rule.pattern || rule.pattern.trim().length === 0) return true
  return (
    globLikePermissionMatch(rule.pattern, primaryArg) ||
    globLikePermissionMatch(rule.pattern, rawArgs)
  )
}

export function evaluateFiveTierRulesAndDefaults(
  rules: ReadonlyArray<EnginePermissionRule>,
  currentMode: EnginePermissionMode,
  currentHostSandboxPolicy: HostSandboxPolicy,
  allowHostMaintenanceDefault: boolean,
  input: EvaluateEngineToolInput
): EnginePermissionVerdict {
  const primaryArg = extractPrimaryArg(input.rawArgs)
  const targetPaths = extractAllMutationTargetPaths(input.rawArgs)
  const allowMaintenance =
    input.allowHostProtectedMaintenance === true || allowHostMaintenanceDefault
  const lowerTool = input.toolName.trim().toLowerCase()
  const isEdit =
    input.isFileEdit ??
    (lowerTool === "write" ||
      lowerTool === "write_file" ||
      lowerTool === "edit" ||
      lowerTool === "edit_file" ||
      lowerTool === "patch" ||
      lowerTool === "notebook_edit")

  if (!input.isReadOnly && !allowMaintenance) {
    for (const targetPath of targetPaths) {
      if (isHardProtectedHookWritePath(targetPath, input.cwd)) {
        return {
          behavior: "deny",
          code: "hook_write_deny",
          matchedTier: "admin",
          reason: `[hook_write_deny] Protected path '${targetPath}' cannot be modified mid-session`
        }
      }
    }
    if (lowerTool === "bash" || lowerTool === "sh" || lowerTool === "shell") {
      const shellInfo = extractShellCommandAndCwd(input.rawArgs, input.cwd)
      const protectedShellTarget = shellInfo.command
        ? detectProtectedShellWriteTarget(shellInfo.command, shellInfo.cwd)
        : undefined
      if (protectedShellTarget) {
        return {
          behavior: "deny",
          code: "hook_write_deny",
          matchedTier: "admin",
          reason: `[hook_write_deny] Shell command attempting to modify protected path '${protectedShellTarget}' is denied`
        }
      }
    }
  }

  if (input.confineWorkspace) {
    for (const targetPath of targetPaths) {
      if (!isEnginePathWithinRoots(targetPath, input.cwd, input.additionalDirs)) {
        return {
          behavior: "deny",
          code: "workspace_escape",
          matchedTier: "admin",
          reason: `Path '${targetPath}' escapes confined workspace '${input.cwd}'`
        }
      }
    }
  }

  if (!input.isReadOnly && !allowMaintenance) {
    for (const targetPath of targetPaths) {
      if (isProtectedEngineWritePath(targetPath, input.cwd)) {
        return currentMode === "dontAsk"
          ? {
              behavior: "deny",
              matchedTier: "workspace",
              reason: `Protected path '${targetPath}' cannot be modified in dontAsk mode`
            }
          : {
              behavior: "ask",
              matchedTier: "workspace",
              reason: `Modifying protected configuration/hook path '${targetPath}' requires explicit approval`
            }
      }
    }
  }

  if (
    input.toolName === "bash" &&
    currentHostSandboxPolicy !== "audited_off" &&
    extractBashDangerouslyDisableSandbox(input.rawArgs)
  ) {
    return currentMode === "dontAsk"
      ? {
          behavior: "deny",
          matchedTier: "admin",
          reason:
            "bash dangerouslyDisableSandbox=true is forbidden in dontAsk mode when hostSandboxPolicy is 'enforced'"
        }
      : {
          behavior: "ask",
          matchedTier: "admin",
          reason:
            "Disabling host OS shell sandbox (dangerouslyDisableSandbox=true) requires explicit owner approval"
        }
  }

  for (const tier of DESCENDING_POLICY_TIERS) {
    let tierDeny: EnginePermissionRule | undefined
    let tierAsk: EnginePermissionRule | undefined
    let tierAllow: EnginePermissionRule | undefined

    for (const rawRule of rules) {
      if (resolveRulePolicyTier(rawRule) !== tier) continue
      if (tier === "plugin" && !clampTier2PluginRule(rawRule).ok) continue
      if (!matchesPermissionRule(rawRule, input.toolName, primaryArg, input.rawArgs)) continue
      if (rawRule.behavior === "deny" && !tierDeny) tierDeny = rawRule
      else if (rawRule.behavior === "ask" && !tierAsk) tierAsk = rawRule
      else if (rawRule.behavior === "allow" && !tierAllow) tierAllow = rawRule
    }

    if (tierDeny) {
      return {
        behavior: "deny",
        matchedTier: tier,
        reason: `Denied by ${tierDeny.source} (${tier}) permission rule (${tierDeny.toolName}${tierDeny.pattern ? `:${tierDeny.pattern}` : ""})`,
        matchedRule: tierDeny
      }
    }
    if (tierAsk) {
      return currentMode === "dontAsk"
        ? {
            behavior: "deny",
            matchedTier: tier,
            reason: `Tool '${input.toolName}' requires approval (${tier}) and dontAsk mode is active`,
            matchedRule: tierAsk
          }
        : {
            behavior: "ask",
            matchedTier: tier,
            reason: `Rule (${tier}) requires approval for '${input.toolName}'`,
            matchedRule: tierAsk
          }
    }
    if (tierAllow) {
      return {
        behavior: "allow",
        matchedTier: tier,
        reason: `Allowed by ${tierAllow.source} (${tier}) rule`,
        matchedRule: tierAllow
      }
    }
  }

  if (input.isReadOnly) {
    return { behavior: "allow", matchedTier: "default", reason: "Read-only tool allowed" }
  }
  if (currentMode === "bypassPermissions" || currentMode === "auto") {
    return {
      behavior: "allow",
      matchedTier: "default",
      reason: `Allowed by ${currentMode} permission mode`
    }
  }
  if (currentMode === "acceptEdits" && isEdit) {
    return {
      behavior: "allow",
      matchedTier: "default",
      reason: "File edit allowed in acceptEdits mode"
    }
  }
  if (currentMode === "dontAsk") {
    return {
      behavior: "deny",
      matchedTier: "default",
      reason: `Unapproved mutating tool '${input.toolName}' denied in dontAsk mode`
    }
  }
  return {
    behavior: "ask",
    matchedTier: "default",
    reason: `Mutating tool '${input.toolName}' requires approval in ${currentMode} mode`
  }
}
