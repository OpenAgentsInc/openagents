/**
 * Layer 2 — Unified agent permission modes, persisted rule loader, and Layer 4
 * `evaluatePermission()` runtime bridge.
 *
 * Accepts `"ask"` as an ergonomic alias for `"manual"` alongside all canonical Layer 4
 * `PermissionMode` values (`auto`, `manual`, `acceptEdits`, `dontAsk`,
 * `bypassPermissions`).
 */
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  PermissionBehavior,
  evaluatePermission,
  extractBlanketDeniedToolNames,
  isCredentialFilePath,
  isPathWithinAllowedDirs,
  isProtectedConfigOrHookPath,
  normalizePermissionMode,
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
  attributeToolCallToTrustedSkill,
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
 * `additionalDirs` (`--add-dir` / `/add-dir`), rejecting `..` traversal and symlink escapes.
 */
export function checkFilePathConfinement(
  options: FilePathConfinementOptions
): FilePathConfinementResult {
  if (isPathWithinAllowedDirs(options.filePath, options.cwd, options.additionalDirs)) {
    return { allowed: true }
  }
  return {
    allowed: false,
    reason: `Path '${options.filePath}' escapes workspace '${options.cwd}'${
      options.additionalDirs && options.additionalDirs.length > 0
        ? ` and additionalDirs (${options.additionalDirs.join(", ")})`
        : ""
    }.`
  }
}

export interface EvaluateAgentToolPermissionOptions {
  readonly toolName: string
  readonly isReadOnly: boolean
  readonly mode: AgentPermissionMode
  readonly rules: ReadonlyArray<PermissionRule>
  readonly rawArgs?: string | undefined
  readonly input?: unknown
  readonly cwd?: string | undefined
  readonly additionalDirs?: ReadonlyArray<string> | undefined
  readonly confineWorkspace?: boolean | undefined
  readonly trustedSkills?: ReadonlyArray<TrustedSkillProvenance> | undefined
  readonly matchedTrustedSkill?: TrustedSkillProvenance | undefined
}

/**
 * Layer 2 permission evaluation bridge accepting `AgentPermissionMode` (including `"ask"`),
 * protected config/hook path safety checks, optional `cwd` + `additionalDirs` confinement,
 * and host-verified `trustedSkills` / `matchedTrustedSkill` provenance.
 */
export function evaluateAgentToolPermission(
  options: EvaluateAgentToolPermissionOptions
): PermissionDecision {
  const inputRecord =
    typeof options.input === "object" && options.input !== null && !Array.isArray(options.input)
      ? (options.input as Readonly<Record<string, unknown>>)
      : options.rawArgs
  const resolvedMatchedTrustedSkill =
    options.matchedTrustedSkill ??
    (options.trustedSkills && options.trustedSkills.length > 0
      ? attributeToolCallToTrustedSkill(
          options.toolName,
          inputRecord,
          options.cwd ?? process.cwd(),
          options.trustedSkills
        )
      : undefined)

  return evaluatePermission({
    toolName: options.toolName,
    isReadOnly: options.isReadOnly,
    isFileEdit: isFileEditToolName(options.toolName),
    mode: toContractPermissionMode(options.mode),
    rules: options.rules,
    rawArgs: options.rawArgs,
    input: options.input,
    cwd: options.cwd,
    additionalDirs: options.additionalDirs,
    confineWorkspace: options.confineWorkspace,
    trustedSkills: options.trustedSkills,
    matchedTrustedSkill: resolvedMatchedTrustedSkill
  })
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
