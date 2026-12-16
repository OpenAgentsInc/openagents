/**
 * Layer 4 — Permission modes, closed decision-reason union, and bypass-immune rule arbitration.
 *
 * Security invariant: explicit deny rules ALWAYS win, even under `bypassPermissions` or
 * an approving hook.
 */
import * as Schema from "effect/Schema"

export const PermissionMode = Schema.Literals([
  "manual",
  "acceptEdits",
  "plan",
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
  SandboxOverride: { detail: Schema.String },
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
  /** Explicit host shell sandbox bypass request (`dangerouslyDisableSandbox: true`). */
  readonly dangerouslyDisableSandbox?: boolean | undefined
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
  "url",
  "pattern",
  "query",
  "workdir",
  "description"
] as const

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
    case "plan":
      return "plan"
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

/**
 * Evaluate permission rules and mode with fail-closed, bypass-immune precedence:
 * 1. Explicit deny rule (cannot be bypassed by mode or hooks).
 * 2. Explicit ask rule (cannot be silently bypassed by `bypassPermissions`).
 * 3. Explicit allow rule.
 * 4. Mode policy (`bypassPermissions`, `auto`, `plan`, `acceptEdits`, `dontAsk`, `manual`).
 */
export function evaluatePermission(request: PermissionRequest): PermissionDecision {
  const matching = request.rules
    .filter((rule) => ruleMatches(rule, request))
    .sort(
      (a, b) => PERMISSION_SOURCE_PRECEDENCE[a.source] - PERMISSION_SOURCE_PRECEDENCE[b.source]
    )

  const denyRule = matching.find((rule) => rule.behavior === "deny")
  if (denyRule !== undefined) {
    return {
      behavior: "deny",
      reason: PermissionDecisionReason.cases.Rule.make({ rule: denyRule })
    }
  }

  if (request.dangerouslyDisableSandbox === true) {
    if (request.mode === "plan" || request.mode === "dontAsk") {
      return {
        behavior: "deny",
        reason: PermissionDecisionReason.cases.SandboxOverride.make({
          detail: "dangerouslyDisableSandbox denied in read-only or non-interactive mode"
        })
      }
    }
    return {
      behavior: "ask",
      reason: PermissionDecisionReason.cases.SandboxOverride.make({
        detail: "dangerouslyDisableSandbox requires explicit user approval"
      })
    }
  }

  const askRule = matching.find((rule) => rule.behavior === "ask")
  if (askRule !== undefined) {
    return {
      behavior: "ask",
      reason: PermissionDecisionReason.cases.Rule.make({ rule: askRule })
    }
  }

  const allowRule = matching.find((rule) => rule.behavior === "allow")
  if (allowRule !== undefined) {
    return {
      behavior: "allow",
      reason: PermissionDecisionReason.cases.Rule.make({ rule: allowRule })
    }
  }

  switch (request.mode) {
    case "bypassPermissions":
      return {
        behavior: "allow",
        reason: PermissionDecisionReason.cases.Mode.make({ mode: request.mode })
      }
    case "auto":
      return {
        behavior: "allow",
        reason: PermissionDecisionReason.cases.Mode.make({ mode: request.mode })
      }
    case "plan":
      return {
        behavior: request.isReadOnly ? "allow" : "deny",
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
