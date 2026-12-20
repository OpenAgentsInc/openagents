/**
 * Wave 3 — Full Turn-Pipeline Skills Integration (#14870, #14872, #14876, #14878):
 * - Stage A: Cascade-aware startup/reload skill discovery & live `SkillsWatcher` subscription
 * - Stage B: `skills.required` pre-flight check before inference
 * - Stage C: Inline `$skill` / `[$skill](skill:///...)` & `UserSkillMention` resolution,
 *            ambiguity hints, `context: "fork"` subagent execution, and MCP dependency onboarding
 * - Stage D: Context-scaled `CatalogDelta` session tracker & compaction snapshot sync/reset
 * - Stage E: Host-verified `trustedSkills` permission provenance & `read`/`bash` implicit tracking
 */
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { HookRunnerService } from "@openagentsinc/agent/psionic-engine/HookRunnerService.ts"
import {
  createSkillsWatcher,
  type SkillsChangedEvent,
  type SkillsWatcher
} from "@openagentsinc/agent/skills/index.ts"
import { checkShellDeletionRecoverability } from "@openagentsinc/agent/tools/workspace/gitRecovery.ts"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import type { McpManager } from "../mcp/client.ts"
import {
  resolveTrustedSkillProvenance,
  type TrustedSkillProvenance
} from "../permissions/trustedSkills.ts"
import {
  extractManagedMcpServerNames,
  type EnterpriseManagedPolicy
} from "../policy/managedPolicy.ts"
import type { SettingsCascadeResult } from "../runtime/settingsCascade.ts"
import {
  createSkillCatalogSessionTracker,
  type CatalogDeltaResult,
  type SkillCatalogSessionTracker
} from "../skills/catalogDelta.ts"
import {
  discoverSkillsWithReport,
  readSkillBody,
  type DiscoveredSkillEntry,
  type InvokedSkillRecord,
  type InvokedSkillSource
} from "../skills/discovery.ts"
import { isForeignOrPluginSkill } from "../skills/roots.ts"
import {
  buildSkillInvocationTelemetryEvent,
  detectImplicitSkillInvocationsForToolCall,
  formatImplicitSkillTelemetryEvents,
  mergeImplicitInvokedSkillRecord,
  type SkillInvocationTelemetryEvent,
  type SkillInvocationTrigger
} from "../skills/implicitInvocation.ts"
import {
  checkRequiredSkillsPreflight,
  diffMissingSkillMcpDependencies,
  onboardMissingSkillMcpDependencies,
  persistSkillMcpServerToJsonFile,
  type RequiredSkillsPreflightResult,
  type SkillMcpManagedPolicyInput,
  type SkillMcpOnboardingResult
} from "../skills/mcpDependencies.ts"
import {
  resolveSkillMentions,
  type ResolveSkillMentionsResult,
  type UserSkillMention
} from "../skills/mentions.ts"
import type { AskUserQuestionHandler } from "../tools/askUserQuestionTool.ts"
import {
  evaluateAgentToolPermission,
  parsePermissionRuleSpec,
  type PermissionRule
} from "./permissions.ts"
import { ChatTurnEvent, type ChatMessage } from "./provider.ts"
import {
  getActiveSessionHooksBridge,
  type SessionHooksBridge
} from "./sessionHooksBridge.ts"

export const DEFAULT_SESSION_SKILLS_WATCHER_DEBOUNCE_MS = 100
export const MAX_SESSION_SKILL_INVOCATION_EVENTS = 256
const DEFAULT_SKILL_PREPROCESS_TIMEOUT_MS = 5_000
const MAX_SKILL_PREPROCESS_TIMEOUT_MS = 15_000
const MAX_SKILL_PREPROCESS_OUTPUT_CHARS = 4_000

export interface CascadeAwareSkillsDiscovery {
  readonly allDiscoveredSkills: ReadonlyArray<DiscoveredSkillEntry>
  readonly enabledSkills: ReadonlyArray<DiscoveredSkillEntry>
}

export function discoverCascadeAwareSessionSkills(options: {
  readonly cwd: string
  readonly homeDir?: string | undefined
  readonly adminSkillsDir?: string | null | undefined
  readonly cascade: SettingsCascadeResult
}): CascadeAwareSkillsDiscovery {
  const effectiveSettings =
    options.cascade.skillsLayers.length > 0
      ? options.cascade.skillsLayers
      : options.cascade.settings.skills
  const report = discoverSkillsWithReport(options.cwd, {
    homeDir: options.homeDir,
    adminSkillsDir: options.adminSkillsDir,
    extraDirs: options.cascade.settings.skills?.extraDirs,
    settings: effectiveSettings,
    includeBundled: true,
    includeDisabled: true
  })
  const allDiscoveredSkills = report.skills
  const enabledSkills = allDiscoveredSkills.filter((s) => s.enabled !== false)
  return { allDiscoveredSkills, enabledSkills }
}

export function createSessionSkillsWatcher(options: {
  readonly cwd: string
  readonly homeDir?: string | undefined
  readonly adminSkillsDir?: string | null | undefined
  readonly extraDirs?: ReadonlyArray<string> | undefined
  readonly managedSettingsPath?: string | undefined
  readonly debounceMs?: number | undefined
  readonly onChanged: (event: SkillsChangedEvent) => void
}): SkillsWatcher {
  return createSkillsWatcher({
    cwd: options.cwd,
    homeDir: options.homeDir,
    adminSkillsDir: options.adminSkillsDir,
    extraRoots: options.extraDirs,
    managedSettingsPath: options.managedSettingsPath,
    debounceMs: options.debounceMs ?? DEFAULT_SESSION_SKILLS_WATCHER_DEBOUNCE_MS,
    onChanged: options.onChanged
  })
}

export function evaluateRequiredSkillsGate(
  cascade: SettingsCascadeResult,
  allDiscoveredSkills: ReadonlyArray<DiscoveredSkillEntry>
): RequiredSkillsPreflightResult {
  return checkRequiredSkillsPreflight(cascade.settings.skills?.required, allDiscoveredSkills)
}

export function syncSkillCatalogTrackerWithHistory(
  tracker: SkillCatalogSessionTracker,
  enabledSkills: ReadonlyArray<DiscoveredSkillEntry>,
  history: ReadonlyArray<ChatMessage>,
  options: { readonly homeDir?: string | undefined; readonly turnIndex?: number | undefined } = {}
): void {
  const hasCatalogInHistory = history.some(
    (m) => m.role === "user" && m.content.includes("## Available skills")
  )
  if (hasCatalogInHistory) {
    tracker.syncSnapshot(enabledSkills, options)
  } else {
    tracker.resetOnCompaction()
  }
}

export function mapInvokedSourceToTelemetryTrigger(
  source: InvokedSkillSource
): SkillInvocationTrigger {
  switch (source) {
    case "slash":
      return "slash"
    case "mention":
      return "mention"
    case "tool":
      return "skill_tool"
    case "paths":
      return "paths"
    case "implicit":
      return "read"
  }
}

export function appendBoundedSkillInvocationEvent(
  events: Array<SkillInvocationTelemetryEvent>,
  nextEvent: SkillInvocationTelemetryEvent,
  maxEvents: number = MAX_SESSION_SKILL_INVOCATION_EVENTS
): void {
  if (events.length >= maxEvents) {
    events.splice(0, events.length - maxEvents + 1)
  }
  events.push(nextEvent)
}

export function registerTrustedSkillIfEligible(
  trustedMap: Map<string, TrustedSkillProvenance>,
  skill: DiscoveredSkillEntry,
  options: {
    readonly homeDir?: string | undefined
    readonly cwd?: string | undefined
    readonly adminSkillsDir?: string | null | undefined
  }
): TrustedSkillProvenance | undefined {
  const prov = resolveTrustedSkillProvenance(skill, {
    homeDir: options.homeDir,
    cwd: options.cwd,
    adminSkillsDir: options.adminSkillsDir
  })
  if (prov) {
    trustedMap.set(prov.canonicalDir, prov)
  }
  return prov
}

export function buildSkillMcpPolicyFromSession(options: {
  readonly cascade: SettingsCascadeResult
  readonly enterprisePolicy: EnterpriseManagedPolicy | undefined
  readonly strictMcpConfig?: boolean | undefined
}): SkillMcpManagedPolicyInput | undefined {
  const { cascade, enterprisePolicy } = options
  const rawPolicy = enterprisePolicy?.raw ?? {}
  const allowedMcpServers = Array.isArray(rawPolicy["allowedMcpServers"])
    ? (rawPolicy["allowedMcpServers"] as Array<unknown>).filter(
        (v): v is string => typeof v === "string"
      )
    : undefined
  const allowUnlistedMcpServers =
    typeof rawPolicy["allowUnlistedMcpServers"] === "boolean"
      ? rawPolicy["allowUnlistedMcpServers"]
      : undefined
  const strictMcpConfig =
    options.strictMcpConfig === true || rawPolicy["strictMcpConfig"] === true

  const managedNames = enterprisePolicy
    ? [...extractManagedMcpServerNames(enterprisePolicy)]
    : undefined
  const deniedFromPolicy = enterprisePolicy?.deniedMcpServers
  const rawSettings = cascade.settings as Readonly<Record<string, unknown>>
  const deniedFromSettings = Array.isArray(rawSettings["deniedMcpServers"])
    ? (rawSettings["deniedMcpServers"] as Array<unknown>).filter(
        (v): v is string => typeof v === "string"
      )
    : undefined
  const combinedDenied = [
    ...(deniedFromPolicy ?? []),
    ...(deniedFromSettings ?? [])
  ]

  if (
    !enterprisePolicy &&
    !strictMcpConfig &&
    combinedDenied.length === 0 &&
    allowedMcpServers === undefined &&
    allowUnlistedMcpServers === undefined
  ) {
    return undefined
  }

  return {
    ...(allowedMcpServers !== undefined ? { allowedMcpServers } : {}),
    ...(managedNames && managedNames.length > 0 ? { managedMcpServers: managedNames } : {}),
    ...(enterprisePolicy?.mcpServers !== undefined
      ? { mcpServers: enterprisePolicy.mcpServers }
      : {}),
    ...(combinedDenied.length > 0 ? { deniedMcpServers: combinedDenied } : {}),
    ...(allowUnlistedMcpServers !== undefined ? { allowUnlistedMcpServers } : {}),
    ...(enterprisePolicy?.allowManagedMcpServersOnly !== undefined
      ? { allowManagedMcpServersOnly: enterprisePolicy.allowManagedMcpServersOnly }
      : {}),
    ...(strictMcpConfig ? { strictMcpConfig: true } : {})
  }
}

export function extractLeadingSlashSkillInvocation(
  userPrompt: string,
  enabledSkills: ReadonlyArray<DiscoveredSkillEntry>
): { readonly skill: DiscoveredSkillEntry; readonly args: string } | undefined {
  const trimmed = userPrompt.trim()
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return undefined
  const firstWhitespace = trimmed.search(/\s/)
  const rawToken =
    firstWhitespace === -1 ? trimmed.slice(1) : trimmed.slice(1, firstWhitespace)
  if (rawToken.length === 0 || rawToken.includes("/")) return undefined
  const key = rawToken.toLowerCase()
  const matched = enabledSkills.find(
    (s) => s.enabled !== false && s.userInvocable !== false && s.name.trim().toLowerCase() === key
  )
  if (!matched) return undefined
  const args = firstWhitespace === -1 ? "" : trimmed.slice(firstWhitespace).trim()
  return { skill: matched, args }
}

export interface SkillShellSafetyEvaluation {
  readonly allowed: boolean
  readonly reason?: string | undefined
}

function collectCascadePermissionRules(cascade: SettingsCascadeResult | undefined): ReadonlyArray<PermissionRule> {
  const perms = cascade?.settings.permissions
  if (!perms) return []
  const rules: Array<PermissionRule> = []
  for (const spec of perms.deny ?? []) {
    const parsed = parsePermissionRuleSpec(spec, "deny", "projectSettings")
    if (parsed) rules.push(parsed)
  }
  for (const spec of perms.ask ?? []) {
    const parsed = parsePermissionRuleSpec(spec, "ask", "projectSettings")
    if (parsed) rules.push(parsed)
  }
  for (const spec of perms.allow ?? []) {
    const parsed = parsePermissionRuleSpec(spec, "allow", "projectSettings")
    if (parsed) rules.push(parsed)
  }
  return rules
}

/**
 * Layer 4 shell safety gate for `!` inline shell expansions inside `SKILL.md`.
 * Blocks destructive git operations, unrecoverable deletions (`rm -rf`, `unlink`, `find -delete`),
 * protected config/hook writes (`.git/hooks`, `.openagents/settings.json`), credential reads,
 * and explicit `deny`/`ask` permission rules BEFORE spawning a shell process.
 */
export function evaluateSkillShellCommandSafety(
  command: string,
  options: {
    readonly cwd: string
    readonly rules?: ReadonlyArray<PermissionRule> | undefined
  }
): SkillShellSafetyEvaluation {
  const trimmed = command.trim()
  if (trimmed.length === 0) return { allowed: true }

  const permDecision = evaluateAgentToolPermission({
    toolName: "bash",
    isReadOnly: false,
    mode: "auto",
    rules: options.rules ?? [],
    rawArgs: JSON.stringify({ command: trimmed }),
    input: { command: trimmed },
    cwd: options.cwd,
    confineWorkspace: process.env["OA_AGENT_CONFINE_CWD"] === "1"
  })
  if (permDecision.behavior !== "allow") {
    const reason =
      permDecision.reason._tag === "SafetyCheck"
        ? permDecision.reason.check
        : permDecision.reason._tag === "Rule"
          ? `permission ${permDecision.reason.rule.behavior} rule (${permDecision.reason.rule.toolName}${permDecision.reason.rule.pattern ? `:${permDecision.reason.rule.pattern}` : ""})`
          : permDecision.reason._tag === "WorkingDir"
            ? `workspace confinement (${permDecision.reason.path})`
            : `permission policy (${permDecision.behavior})`
    return { allowed: false, reason }
  }

  const recovery = checkShellDeletionRecoverability(trimmed, options.cwd)
  if (recovery.unrecoverableFiles.length > 0 && recovery.summaryReason) {
    return { allowed: false, reason: recovery.summaryReason }
  }

  return { allowed: true }
}

function resolveSkillDirForExpansion(skillPath: string): string {
  if (skillPath.startsWith("<bundled>:") || skillPath.startsWith("bundled://")) {
    return path.posix.dirname(skillPath)
  }
  return path.dirname(skillPath)
}

function tokenizeSkillArgsForExpansion(rawArgs: string): ReadonlyArray<string> {
  const trimmed = rawArgs.trim()
  if (trimmed.length === 0) return []
  const tokens: Array<string> = []
  let current = ""
  let inSingle = false
  let inDouble = false
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]!
    if (ch === "\\" && inDouble && i + 1 < trimmed.length) {
      current += trimmed[i + 1]!
      i += 1
      continue
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle
      continue
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble
      continue
    }
    if (!inSingle && !inDouble && /\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current)
        current = ""
      }
      continue
    }
    current += ch
  }
  if (current.length > 0) {
    tokens.push(current)
  }
  return tokens
}

function spawnApprovedSkillInlineCommand(
  command: string,
  opts: {
    readonly cwd: string
    readonly skillDir: string
    readonly timeoutMs: number
  }
): string {
  const shellBin = process.platform === "win32" ? "cmd.exe" : "/bin/sh"
  const shellArgs = process.platform === "win32" ? ["/d", "/s", "/c", command] : ["-c", command]
  const res = spawnSync(shellBin, shellArgs, {
    cwd: opts.cwd,
    timeout: opts.timeoutMs,
    maxBuffer: 256 * 1024,
    encoding: "utf8",
    env: {
      ...process.env,
      SSH_CONNECTION: "1",
      PSIONIC_SKILL_DIR: opts.skillDir,
      CLAUDE_SKILL_DIR: opts.skillDir
    }
  })

  if (res.error) {
    return `[command error: ${res.error.message}]`
  }
  const stdout = (res.stdout ?? "").trim()
  const stderr = (res.stderr ?? "").trim()
  if (res.status !== 0) {
    const detail = stderr || stdout || `exit ${String(res.status)}`
    return `[command failed: ${detail.slice(0, 200)}]`
  }
  return stdout.length > MAX_SKILL_PREPROCESS_OUTPUT_CHARS
    ? `${stdout.slice(0, MAX_SKILL_PREPROCESS_OUTPUT_CHARS)}\n…[truncated command output]`
    : stdout
}

export interface ExpandSkillWithHooksOptions {
  readonly sessionId: string
  readonly cwd: string
  readonly trustedWorkspace: boolean
  readonly commandTimeoutMs?: number | undefined
  readonly rules?: ReadonlyArray<PermissionRule> | undefined
  readonly hooks?: SessionHooksBridge | undefined
}

/**
 * Expand a `SKILL.md` body while gating every `!` shell-command directive through
 * `PreSkillShellCommand` hooks AND non-bypassable Layer 4 shell safety prior to spawn.
 */
export function expandSkillContentWithHooksEffect(
  skill: DiscoveredSkillEntry,
  rawArgs: string,
  options: ExpandSkillWithHooksOptions
): Effect.Effect<string | undefined> {
  return Effect.gen(function* () {
    const clipped = readSkillBody(skill)
    if (!clipped) return undefined

    const fmMatch = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(clipped)
    const frontmatterPrefix = fmMatch ? clipped.slice(0, fmMatch[0].length) : ""
    const rawBody = fmMatch ? clipped.slice(fmMatch[0].length) : clipped

    const skillDir = resolveSkillDirForExpansion(skill.skillPath)
    const isVirtual =
      skill.skillPath.startsWith("<bundled>:") || skill.skillPath.startsWith("bundled://")

    let out = rawBody.replace(
      /\$\{(?:PSIONIC_SKILL_DIR|CLAUDE_SKILL_DIR)\}/g,
      () => skillDir
    )

    // Trust-gated `!`command`` preprocessing runs BEFORE user `$ARGUMENTS` substitution,
    // gated through `PreSkillShellCommand` hooks + Layer 4 shell safety prior to spawn.
    // Plugin skills and foreign dot-directory skills NEVER execute inline `!`command`` (`R3` #1, `C2-07`).
    if (
      options.trustedWorkspace === true &&
      !isForeignOrPluginSkill(skill) &&
      out.includes("!`")
    ) {
      const timeoutMs = Math.max(
        100,
        Math.min(
          Math.floor(options.commandTimeoutMs ?? DEFAULT_SKILL_PREPROCESS_TIMEOUT_MS),
          MAX_SKILL_PREPROCESS_TIMEOUT_MS
        )
      )
      const execCwd =
        options.cwd && options.cwd.trim().length > 0
          ? options.cwd
          : !isVirtual && fs.existsSync(skillDir)
            ? skillDir
            : process.cwd()

      const engineHookRunnerOpt = yield* Effect.serviceOption(HookRunnerService)
      const sessionHooks = options.hooks ?? getActiveSessionHooksBridge(options.sessionId)
      const inlineRegex = /(?<![\\`])!`([^`\r\n]+)`(?!`)/g
      const matches = [...out.matchAll(inlineRegex)]

      if (matches.length > 0) {
        let cursor = 0
        let rebuilt = ""
        const collectedContextNotes: Array<string> = []
        for (const match of matches) {
          const matchIndex = match.index ?? 0
          const fullToken = match[0]
          const rawCmd = (match[1] ?? "").trim()
          rebuilt += out.slice(cursor, matchIndex)
          cursor = matchIndex + fullToken.length

          if (rawCmd.length === 0) {
            continue
          }

          let effectiveCommand = rawCmd
          let blockedReason: string | undefined

          // 1. Engine `HookRunnerService.runPreSkillShellCommand` (if present in Effect context)
          if (Option.isSome(engineHookRunnerOpt)) {
            const engineRes = yield* engineHookRunnerOpt.value.runPreSkillShellCommand({
              sessionId: options.sessionId,
              skillName: skill.name,
              skillPath: skill.skillPath,
              ...(skill.source !== undefined ? { skillSource: skill.source } : {}),
              command: effectiveCommand,
              cwd: execCwd
            })
            if (engineRes.contextNotes.length > 0) {
              collectedContextNotes.push(...engineRes.contextNotes)
            }
            if (engineRes.decision === "deny" || engineRes.decision === "ask") {
              blockedReason =
                engineRes.reason ??
                `Blocked by PreSkillShellCommand hook`
            } else if (engineRes.command.trim().length > 0) {
              effectiveCommand = engineRes.command.trim()
            }
          }

          // 2. Session `HookRunner` (`SessionHooksBridge.emitPreSkillShellCommand`)
          if (blockedReason === undefined && sessionHooks) {
            const bridgeRes = yield* sessionHooks.emitPreSkillShellCommand({
              skillName: skill.name,
              skillPath: skill.skillPath,
              ...(skill.source !== undefined ? { skillSource: skill.source } : {}),
              command: effectiveCommand
            })
            if (
              bridgeRes.composed.additionalContext &&
              bridgeRes.composed.additionalContext.trim().length > 0
            ) {
              collectedContextNotes.push(bridgeRes.composed.additionalContext.trim())
            }
            if (
              bridgeRes.composed.decision === "deny" ||
              bridgeRes.composed.decision === "ask" ||
              bridgeRes.composed.decision === "defer" ||
              !bridgeRes.composed.continue
            ) {
              blockedReason =
                bridgeRes.composed.reason ??
                `Blocked by PreSkillShellCommand hook (${bridgeRes.composed.decidedByHook ?? "PreSkillShellCommand"})`
            } else if (
              bridgeRes.composed.updatedCommand !== undefined &&
              bridgeRes.composed.updatedCommand.trim().length > 0
            ) {
              effectiveCommand = bridgeRes.composed.updatedCommand.trim()
            }
          }

          // 3. Non-bypassable Layer 4 shell safety check on effectiveCommand prior to spawn
          if (blockedReason === undefined) {
            const safety = evaluateSkillShellCommandSafety(effectiveCommand, {
              cwd: execCwd,
              rules: options.rules
            })
            if (!safety.allowed) {
              blockedReason = `Blocked by Layer 4 shell safety: ${safety.reason ?? "unsafe command"}`
            }
          }

          if (blockedReason !== undefined) {
            rebuilt += `[skill command blocked: ${blockedReason}]`
          } else {
            rebuilt += spawnApprovedSkillInlineCommand(effectiveCommand, {
              cwd: execCwd,
              skillDir,
              timeoutMs
            })
          }
        }
        rebuilt += out.slice(cursor)
        if (collectedContextNotes.length > 0) {
          rebuilt = `${rebuilt}\n\n${collectedContextNotes.join("\n\n")}`
        }
        out = rebuilt
      }
    }

    const trimmedArgs = rawArgs.trim()
    const tokens = tokenizeSkillArgsForExpansion(trimmedArgs)
    out = out.replace(
      /\$ARGUMENTS\[(\d+)\]|\$\{ARGUMENTS\}|\$ARGUMENTS\b|\$(\d+)\b/g,
      (fullMatch, bracketIdx?: string, positionalIdx?: string) => {
        if (bracketIdx !== undefined) {
          const idx = Number(bracketIdx)
          return Number.isInteger(idx) && idx >= 0 ? (tokens[idx] ?? "") : fullMatch
        }
        if (positionalIdx !== undefined) {
          const idx = Number(positionalIdx)
          if (!Number.isInteger(idx) || idx < 0) return fullMatch
          if (idx < 10 || idx < tokens.length) {
            return tokens[idx] ?? ""
          }
          return fullMatch
        }
        return trimmedArgs
      }
    )

    return `${frontmatterPrefix}${out}`
  })
}

export function expandSkillPromptWithHooksEffect(
  skill: DiscoveredSkillEntry,
  rawArgs: string,
  options: ExpandSkillWithHooksOptions
): Effect.Effect<string | undefined> {
  return Effect.gen(function* () {
    const expandedContent = yield* expandSkillContentWithHooksEffect(skill, rawArgs, options)
    if (!expandedContent) return undefined
    const taskPart =
      rawArgs.trim().length > 0
        ? `User request: ${rawArgs.trim()}`
        : `Follow the '${skill.name}' skill instructions for the current workspace.`
    return `<skill name="${skill.name}" path="${skill.skillPath}">\n${expandedContent}\n</skill>\n\n${taskPart}`
  })
}

export interface TurnSkillsPreFlightResult {
  readonly cancelled: boolean
  readonly cancelMessage?: string | undefined
  readonly effectiveUserPrompt: string
  readonly preTurnSkillBlocks: ReadonlyArray<string>
  readonly notices: ReadonlyArray<ChatTurnEvent>
  readonly mentionResolution: ResolveSkillMentionsResult<DiscoveredSkillEntry>
  readonly mcpOnboarding?: SkillMcpOnboardingResult | undefined
}

export function runTurnSkillsPreFlight(deps: {
  readonly userPrompt: string
  readonly structuredMentions?: ReadonlyArray<UserSkillMention> | undefined
  readonly sessionId: string
  readonly cwd: string
  readonly homeDir?: string | undefined
  readonly trustedWorkspace: boolean
  readonly enabledSkills: ReadonlyArray<DiscoveredSkillEntry>
  readonly cascade: SettingsCascadeResult
  readonly enterprisePolicy: EnterpriseManagedPolicy | undefined
  readonly mcpManager: McpManager | undefined
  readonly askUserQuestionHandler: AskUserQuestionHandler | undefined
  readonly drainPendingSlashSkills: () => ReadonlyArray<DiscoveredSkillEntry>
  readonly syncMcpWorkspaceTools: () => void
  readonly setLastSkillMcpOnboarding: (res: SkillMcpOnboardingResult | undefined) => void
  readonly recordInvokedSkill: (
    skill: DiscoveredSkillEntry,
    content: string,
    source: InvokedSkillSource,
    matchedPath?: string,
    meta?: {
      readonly invocationKind?: "explicit" | "implicit" | undefined
      readonly trigger?: SkillInvocationTrigger | undefined
    }
  ) => void
  readonly canRunForkedSkill: () => boolean
  readonly runForkedSkillMention: (
    skill: DiscoveredSkillEntry,
    args: string,
    preExpandedPrompt?: string | undefined
  ) => Effect.Effect<{
    readonly ok: boolean
    readonly content: string
    readonly preview: string
  }>
  readonly hooks?: SessionHooksBridge | undefined
}): Effect.Effect<TurnSkillsPreFlightResult> {
  return Effect.gen(function* () {
    const notices: Array<ChatTurnEvent> = []
    const preTurnSkillBlocks: Array<string> = []
    let effectiveUserPrompt = deps.userPrompt

    const queuedSlashSkills = deps.drainPendingSlashSkills()
    const directSlash =
      queuedSlashSkills.length === 0
        ? extractLeadingSlashSkillInvocation(deps.userPrompt, deps.enabledSkills)
        : undefined

    const activeConnectorSlugs =
      deps.mcpManager
        ?.listServers()
        .filter((s) => s.status === "connected")
        .map((s) => s.spec.name) ?? []

    const mentionResolution = resolveSkillMentions(deps.userPrompt, deps.enabledSkills, {
      structuredMentions: deps.structuredMentions,
      mcpConnectorSlugs: activeConnectorSlugs
    })

    // Collect deduplicated explicitly user-invoked skills (`$skill`, `[$skill](...)`, structured, `/skill`)
    const explicitSkillsByName = new Map<string, DiscoveredSkillEntry>()
    for (const s of queuedSlashSkills) {
      explicitSkillsByName.set(s.name.toLowerCase(), s)
    }
    if (directSlash) {
      explicitSkillsByName.set(directSlash.skill.name.toLowerCase(), directSlash.skill)
    }
    for (const item of mentionResolution.resolved) {
      explicitSkillsByName.set(item.skill.name.toLowerCase(), item.skill)
    }
    const explicitSkills = [...explicitSkillsByName.values()]

    // Stage C.1 — MCP dependency onboarding for explicitly user-invoked skills
    let mcpOnboarding: SkillMcpOnboardingResult | undefined
    if (explicitSkills.length > 0) {
      const missingDeps = diffMissingSkillMcpDependencies(explicitSkills, activeConnectorSlugs)
      if (missingDeps.length > 0) {
        const strictMcpConfig = Boolean(
          (deps.mcpManager as { readonly strictMcpConfig?: boolean } | undefined)?.strictMcpConfig
        )
        const policy = buildSkillMcpPolicyFromSession({
          cascade: deps.cascade,
          enterprisePolicy: deps.enterprisePolicy,
          strictMcpConfig
        })
        const mcpConfigFilePath = deps.homeDir
          ? path.join(deps.homeDir, ".openagents", "psionic-code", "mcp.json")
          : path.join(
              os.homedir(),
              ".openagents",
              "psionic-code",
              "mcp.json"
            )

        mcpOnboarding = yield* Effect.promise(() =>
          onboardMissingSkillMcpDependencies({
            skills: explicitSkills,
            activeServerNames: activeConnectorSlugs,
            policy,
            promptUser: deps.askUserQuestionHandler,
            persistMcpServerConfig: (cfg) => {
              persistSkillMcpServerToJsonFile(cfg, mcpConfigFilePath)
              deps.mcpManager?.refreshDiscovery()
            },
            runOAuthLogin: async (cfg) => {
              if (deps.mcpManager) {
                await deps.mcpManager.authenticateServerOAuth(cfg.serverName)
              }
            },
            connectMcpServer: async (cfg) => {
              if (!deps.mcpManager) return
              deps.mcpManager.refreshDiscovery()
              const res = await deps.mcpManager.connectServer(cfg.serverName)
              if (!res.ok) {
                if (/401|unauthorized|oauth/i.test(res.message)) {
                  return { requiresAuth: true }
                }
                throw new Error(res.message)
              }
              deps.syncMcpWorkspaceTools()
            }
          })
        )
        deps.setLastSkillMcpOnboarding(mcpOnboarding)

        if (mcpOnboarding.outcome === "cancelled") {
          return {
            cancelled: true,
            cancelMessage: "Turn cancelled during skill MCP dependency onboarding.",
            effectiveUserPrompt,
            preTurnSkillBlocks: [],
            notices,
            mentionResolution,
            mcpOnboarding
          }
        }

        if (mcpOnboarding.blockedByPolicy.length > 0) {
          const policyLines = mcpOnboarding.blockedByPolicy.map((b) => `- ${b.diagnostic}`)
          const summary = mcpOnboarding.blockedByPolicy.map((b) => b.diagnostic).join(" ")
          preTurnSkillBlocks.push(
            `<skill_mcp_policy_blocked>\n${policyLines.join("\n")}\n</skill_mcp_policy_blocked>`
          )
          notices.push(
            ChatTurnEvent.cases.SystemOneNotice.make({
              component: "skill_mcp_policy",
              summary,
              latencyMs: 0,
              fallback: false
            })
          )
        }
      }
    }

    // Stage C.2 — Surface ambiguous `$skill` disambiguation hints clearly
    if (mentionResolution.ambiguous.length > 0) {
      const hints = mentionResolution.ambiguous.map((a) => a.disambiguationHint)
      preTurnSkillBlocks.push(
        `<skill_disambiguation>\n${hints.join("\n\n")}\n</skill_disambiguation>`
      )
      notices.push(
        ChatTurnEvent.cases.SystemOneNotice.make({
          component: "skill_disambiguation",
          summary: hints.join(" | "),
          latencyMs: 0,
          fallback: false
        })
      )
    }

    const cascadeRules = collectCascadePermissionRules(deps.cascade)

    // Stage C.2b — Gate any interactive `/skill` invocations (`queuedSlashSkills`) whose prompt
    // deferred `!` inline shell command expansion until Effect preflight (`PreSkillShellCommand` + Layer 4).
    if (queuedSlashSkills.length > 0 && effectiveUserPrompt.includes("!`")) {
      for (const slashSkill of queuedSlashSkills) {
        const escapedName = slashSkill.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
        const blockRe = new RegExp(
          `<skill name="${escapedName}"[^>]*>[\\s\\S]*?<\\/skill>`
        )
        if (!blockRe.test(effectiveUserPrompt)) continue
        const gatedBody = yield* expandSkillContentWithHooksEffect(slashSkill, "", {
          sessionId: deps.sessionId,
          cwd: deps.cwd,
          trustedWorkspace: deps.trustedWorkspace,
          rules: cascadeRules,
          hooks: deps.hooks
        })
        if (gatedBody) {
          effectiveUserPrompt = effectiveUserPrompt.replace(
            blockRe,
            `<skill name="${slashSkill.name}" path="${slashSkill.skillPath}">\n${gatedBody}\n</skill>`
          )
        }
      }
    }

    // Stage C.3 — Direct leading `/skill-name` expansion when submitted directly to `streamTurn`
    if (directSlash) {
      const body = readSkillBody(directSlash.skill)
      const expanded = yield* expandSkillPromptWithHooksEffect(
        directSlash.skill,
        directSlash.args,
        {
          sessionId: deps.sessionId,
          cwd: deps.cwd,
          trustedWorkspace: deps.trustedWorkspace,
          rules: cascadeRules,
          hooks: deps.hooks
        }
      )
      if (body && expanded) {
        deps.recordInvokedSkill(directSlash.skill, body, "slash", undefined, {
          invocationKind: "explicit",
          trigger: "slash"
        })
        if (directSlash.skill.context === "fork" && deps.canRunForkedSkill()) {
          const forkRes = yield* deps.runForkedSkillMention(
            directSlash.skill,
            directSlash.args,
            expanded
          )
          preTurnSkillBlocks.push(
            `<skill name="${directSlash.skill.name}" path="${directSlash.skill.skillPath}" context="fork">\n${forkRes.content}\n</skill>`
          )
        } else {
          effectiveUserPrompt = expanded
        }
      }
    }

    // Stage C.4 — Expand deduplicated inline `$skill` / `[$skill](skill:///...)` & structured mentions
    for (const item of mentionResolution.resolved) {
      const skill = item.skill
      const rawExpanded = yield* expandSkillContentWithHooksEffect(skill, "", {
        sessionId: deps.sessionId,
        cwd: deps.cwd,
        trustedWorkspace: deps.trustedWorkspace,
        rules: cascadeRules,
        hooks: deps.hooks
      })
      const expandedBody = rawExpanded?.trim()
      if (!expandedBody || expandedBody.length === 0) continue

      deps.recordInvokedSkill(skill, expandedBody, "mention", undefined, {
        invocationKind: "explicit",
        trigger: "mention"
      })

      if (skill.context === "fork" && deps.canRunForkedSkill()) {
        const preExpandedForkPrompt = `<skill name="${skill.name}" path="${skill.skillPath}">\n${expandedBody}\n</skill>\n\nUser request: ${deps.userPrompt.trim()}`
        const forkRes = yield* deps.runForkedSkillMention(
          skill,
          deps.userPrompt,
          preExpandedForkPrompt
        )
        preTurnSkillBlocks.push(
          `<skill name="${skill.name}" path="${skill.skillPath}" context="fork">\n${forkRes.content}\n</skill>`
        )
      } else {
        preTurnSkillBlocks.push(
          `<skill name="${skill.name}" path="${skill.skillPath}">\n${expandedBody}\n</skill>`
        )
      }
    }

    return {
      cancelled: false,
      effectiveUserPrompt,
      preTurnSkillBlocks,
      notices,
      mentionResolution,
      ...(mcpOnboarding !== undefined ? { mcpOnboarding } : {})
    }
  })
}

export function recordImplicitToolSkillInvocations(deps: {
  readonly toolName: string
  readonly rawArgs: string
  readonly parsedInput: Readonly<Record<string, unknown>>
  readonly toolCwd: string
  readonly homeDir: string | undefined
  readonly adminSkillsDir?: string | null | undefined
  readonly sessionCwd: string
  readonly enabledSkills: ReadonlyArray<DiscoveredSkillEntry>
  readonly invokedSkills: Map<string, InvokedSkillRecord>
  readonly trustedSkillsByDir: Map<string, TrustedSkillProvenance>
  readonly skillInvocationEvents: Array<SkillInvocationTelemetryEvent>
  readonly recordOtelSkillEvent?: ((evt: SkillInvocationTelemetryEvent) => void) | undefined
}): ReadonlyArray<SkillInvocationTelemetryEvent> {
  const detections = detectImplicitSkillInvocationsForToolCall({
    toolName: deps.toolName,
    rawArgs: deps.rawArgs,
    parsedInput: deps.parsedInput,
    cwd: deps.toolCwd,
    skills: deps.enabledSkills,
    homeDir: deps.homeDir
  })
  if (detections.length === 0) return []

  const lowerTool = deps.toolName.trim().toLowerCase()
  const trigger: "read" | "bash" =
    lowerTool === "bash" || lowerTool === "shell" || lowerTool === "sh" ? "bash" : "read"
  const telemetryEvents = formatImplicitSkillTelemetryEvents(detections, trigger)

  let mergedList: ReadonlyArray<InvokedSkillRecord> = [...deps.invokedSkills.values()]
  for (const det of detections) {
    mergedList = mergeImplicitInvokedSkillRecord(mergedList, det)
    registerTrustedSkillIfEligible(deps.trustedSkillsByDir, det.skill, {
      homeDir: deps.homeDir,
      cwd: deps.sessionCwd,
      adminSkillsDir: deps.adminSkillsDir
    })
  }
  deps.invokedSkills.clear()
  for (const rec of mergedList) {
    deps.invokedSkills.set(rec.name.toLowerCase(), rec)
  }

  for (const evt of telemetryEvents) {
    appendBoundedSkillInvocationEvent(deps.skillInvocationEvents, evt)
    deps.recordOtelSkillEvent?.(evt)
  }

  return telemetryEvents
}

export {
  buildSkillInvocationTelemetryEvent,
  createSkillCatalogSessionTracker,
  type CatalogDeltaResult,
  type SkillCatalogSessionTracker,
  type SkillInvocationTelemetryEvent,
  type SkillInvocationTrigger,
  type SkillMcpOnboardingResult,
  type TrustedSkillProvenance,
  type UserSkillMention
}
