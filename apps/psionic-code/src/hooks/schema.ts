/**
 * Declarative lifecycle Hook System — Effect v4 schemas, matcher engine,
 * settings parser, and non-bypassable decision composition/arbitration.
 */
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  PermissionDecisionReason,
  type PermissionDecision
} from "../contracts/permission.ts"

export const HOOK_EVENT_NAMES = [
  "SessionStart",
  "SessionEnd",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
  "PostToolBatch",
  "PermissionRequest",
  "PermissionDenied",
  "PreCompact",
  "PostCompact",
  "SubagentStart",
  "SubagentStop",
  "Stop",
  "ConfigChange"
] as const

export const HookEventName = Schema.Literals(HOOK_EVENT_NAMES)
export type HookEventName = typeof HookEventName.Type

export const HookBackendType = Schema.Literals(["command", "http", "prompt"])
export type HookBackendType = typeof HookBackendType.Type

export const HookFailurePolicy = Schema.Literals(["ignore", "block"])
export type HookFailurePolicy = typeof HookFailurePolicy.Type

export const HookDecision = Schema.Literals(["allow", "deny", "ask", "defer"])
export type HookDecision = typeof HookDecision.Type

export const HookConfigSource = Schema.Literals([
  "policy",
  "session",
  "plugin",
  "localSettings",
  "projectSettings",
  "userSettings"
])
export type HookConfigSource = typeof HookConfigSource.Type

export const HookCompactionKind = Schema.Literals([
  "manual",
  "auto_compact",
  "reactive_compact",
  "speculative"
])
export type HookCompactionKind = typeof HookCompactionKind.Type

// ---------------------------------------------------------------------------
// 1. Typed Effect Schema Payloads for all 15 Core Lifecycle Events
// ---------------------------------------------------------------------------

const HookBaseFields = {
  sessionId: Schema.NonEmptyString,
  cwd: Schema.String,
  timestamp: Schema.String,
  turnId: Schema.optionalKey(Schema.String),
  agentId: Schema.optionalKey(Schema.String)
}

export const SessionStartPayloadSchema = Schema.Struct({
  ...HookBaseFields,
  event: Schema.Literal("SessionStart"),
  mode: Schema.String,
  model: Schema.String,
  permissionMode: Schema.String,
  hookCount: Schema.Number
})
export type SessionStartPayload = typeof SessionStartPayloadSchema.Type

export const SessionEndPayloadSchema = Schema.Struct({
  ...HookBaseFields,
  event: Schema.Literal("SessionEnd"),
  reason: Schema.optionalKey(Schema.String),
  turns: Schema.Number,
  totalInputTokens: Schema.Number,
  totalOutputTokens: Schema.Number
})
export type SessionEndPayload = typeof SessionEndPayloadSchema.Type

export const UserPromptSubmitPayloadSchema = Schema.Struct({
  ...HookBaseFields,
  event: Schema.Literal("UserPromptSubmit"),
  prompt: Schema.String,
  turn: Schema.Number
})
export type UserPromptSubmitPayload = typeof UserPromptSubmitPayloadSchema.Type

export const PreToolUsePayloadSchema = Schema.Struct({
  ...HookBaseFields,
  event: Schema.Literal("PreToolUse"),
  toolName: Schema.NonEmptyString,
  toolCallId: Schema.optionalKey(Schema.String),
  rawArgs: Schema.String,
  toolInput: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown))
})
export type PreToolUsePayload = typeof PreToolUsePayloadSchema.Type

export const PostToolUsePayloadSchema = Schema.Struct({
  ...HookBaseFields,
  event: Schema.Literal("PostToolUse"),
  toolName: Schema.NonEmptyString,
  toolCallId: Schema.optionalKey(Schema.String),
  rawArgs: Schema.String,
  toolInput: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  output: Schema.String,
  preview: Schema.String,
  ok: Schema.Literal(true),
  mutated: Schema.optionalKey(Schema.Boolean),
  durationMs: Schema.Number
})
export type PostToolUsePayload = typeof PostToolUsePayloadSchema.Type

export const PostToolUseFailurePayloadSchema = Schema.Struct({
  ...HookBaseFields,
  event: Schema.Literal("PostToolUseFailure"),
  toolName: Schema.NonEmptyString,
  toolCallId: Schema.optionalKey(Schema.String),
  rawArgs: Schema.String,
  toolInput: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  error: Schema.String,
  preview: Schema.String,
  durationMs: Schema.Number
})
export type PostToolUseFailurePayload = typeof PostToolUseFailurePayloadSchema.Type

export const PostToolBatchItemSchema = Schema.Struct({
  toolName: Schema.NonEmptyString,
  toolCallId: Schema.String,
  ok: Schema.Boolean,
  preview: Schema.String,
  mutated: Schema.Boolean,
  durationMs: Schema.Number
})
export type PostToolBatchItem = typeof PostToolBatchItemSchema.Type

export const PostToolBatchPayloadSchema = Schema.Struct({
  ...HookBaseFields,
  event: Schema.Literal("PostToolBatch"),
  round: Schema.Number,
  results: Schema.Array(PostToolBatchItemSchema),
  totalCount: Schema.Number,
  failureCount: Schema.Number
})
export type PostToolBatchPayload = typeof PostToolBatchPayloadSchema.Type

export const PermissionRequestPayloadSchema = Schema.Struct({
  ...HookBaseFields,
  event: Schema.Literal("PermissionRequest"),
  toolName: Schema.NonEmptyString,
  rawArgs: Schema.String,
  toolInput: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  permissionMode: Schema.String,
  reason: Schema.String
})
export type PermissionRequestPayload = typeof PermissionRequestPayloadSchema.Type

export const PermissionDeniedPayloadSchema = Schema.Struct({
  ...HookBaseFields,
  event: Schema.Literal("PermissionDenied"),
  toolName: Schema.NonEmptyString,
  rawArgs: Schema.String,
  toolInput: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  permissionMode: Schema.String,
  reason: Schema.String
})
export type PermissionDeniedPayload = typeof PermissionDeniedPayloadSchema.Type

export const PreCompactPayloadSchema = Schema.Struct({
  ...HookBaseFields,
  event: Schema.Literal("PreCompact"),
  kind: HookCompactionKind,
  beforeMessages: Schema.Number,
  beforeTokens: Schema.Number,
  focus: Schema.optionalKey(Schema.String)
})
export type PreCompactPayload = typeof PreCompactPayloadSchema.Type

export const PostCompactPayloadSchema = Schema.Struct({
  ...HookBaseFields,
  event: Schema.Literal("PostCompact"),
  kind: HookCompactionKind,
  beforeMessages: Schema.Number,
  afterMessages: Schema.Number,
  beforeTokens: Schema.Number,
  afterTokens: Schema.Number,
  summary: Schema.String
})
export type PostCompactPayload = typeof PostCompactPayloadSchema.Type

export const SubagentStartPayloadSchema = Schema.Struct({
  ...HookBaseFields,
  event: Schema.Literal("SubagentStart"),
  subagentId: Schema.NonEmptyString,
  subagentType: Schema.NonEmptyString,
  description: Schema.String,
  model: Schema.String,
  permissionMode: Schema.String
})
export type SubagentStartPayload = typeof SubagentStartPayloadSchema.Type

export const SubagentStopPayloadSchema = Schema.Struct({
  ...HookBaseFields,
  event: Schema.Literal("SubagentStop"),
  subagentId: Schema.NonEmptyString,
  subagentType: Schema.NonEmptyString,
  status: Schema.String,
  ok: Schema.Boolean,
  durationMs: Schema.Number,
  toolCount: Schema.Number,
  tokenCount: Schema.Number,
  error: Schema.optionalKey(Schema.String)
})
export type SubagentStopPayload = typeof SubagentStopPayloadSchema.Type

export const StopPayloadSchema = Schema.Struct({
  ...HookBaseFields,
  event: Schema.Literal("Stop"),
  turn: Schema.Number,
  text: Schema.String,
  stopHookActive: Schema.Boolean,
  rounds: Schema.Number
})
export type StopPayload = typeof StopPayloadSchema.Type

export const ConfigChangePayloadSchema = Schema.Struct({
  ...HookBaseFields,
  event: Schema.Literal("ConfigChange"),
  setting: Schema.NonEmptyString,
  previousValue: Schema.optionalKey(Schema.String),
  nextValue: Schema.optionalKey(Schema.String),
  source: Schema.optionalKey(Schema.String)
})
export type ConfigChangePayload = typeof ConfigChangePayloadSchema.Type

export const HookEventPayloadSchema = Schema.Union([
  SessionStartPayloadSchema,
  SessionEndPayloadSchema,
  UserPromptSubmitPayloadSchema,
  PreToolUsePayloadSchema,
  PostToolUsePayloadSchema,
  PostToolUseFailurePayloadSchema,
  PostToolBatchPayloadSchema,
  PermissionRequestPayloadSchema,
  PermissionDeniedPayloadSchema,
  PreCompactPayloadSchema,
  PostCompactPayloadSchema,
  SubagentStartPayloadSchema,
  SubagentStopPayloadSchema,
  StopPayloadSchema,
  ConfigChangePayloadSchema
])
export type HookEventPayload = typeof HookEventPayloadSchema.Type

// ---------------------------------------------------------------------------
// 2. Hook Return Contract & Config Definition Schemas
// ---------------------------------------------------------------------------

export const HookOutputSchema = Schema.Struct({
  decision: Schema.optionalKey(HookDecision),
  reason: Schema.optionalKey(Schema.String),
  additionalContext: Schema.optionalKey(Schema.String),
  updatedInput: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  updatedToolOutput: Schema.optionalKey(Schema.String),
  continue: Schema.optionalKey(Schema.Boolean)
})
export type HookOutput = typeof HookOutputSchema.Type

export const HookIfConditionSchema = Schema.Struct({
  field: Schema.optionalKey(Schema.NonEmptyString),
  equals: Schema.optionalKey(Schema.String),
  contains: Schema.optionalKey(Schema.String),
  glob: Schema.optionalKey(Schema.String),
  regex: Schema.optionalKey(Schema.String)
})
export type HookIfCondition = typeof HookIfConditionSchema.Type

export const HookIfSpecSchema = Schema.Union([Schema.String, HookIfConditionSchema])
export type HookIfSpec = typeof HookIfSpecSchema.Type

export const HookDefinitionSchema = Schema.Struct({
  name: Schema.optionalKey(Schema.String),
  event: HookEventName,
  type: HookBackendType,
  matcher: Schema.optionalKey(Schema.String),
  if: Schema.optionalKey(HookIfSpecSchema),
  command: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.String),
  headers: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  envAllowlist: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  prompt: Schema.optionalKey(Schema.String),
  model: Schema.optionalKey(Schema.String),
  timeoutMs: Schema.optionalKey(Schema.Number),
  onFailure: Schema.optionalKey(HookFailurePolicy),
  source: Schema.optionalKey(HookConfigSource)
})
export type HookDefinition = typeof HookDefinitionSchema.Type

const HookEntryWithoutEventSchema = Schema.Struct({
  name: Schema.optionalKey(Schema.String),
  type: HookBackendType,
  matcher: Schema.optionalKey(Schema.String),
  if: Schema.optionalKey(HookIfSpecSchema),
  command: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.String),
  headers: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  envAllowlist: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  prompt: Schema.optionalKey(Schema.String),
  model: Schema.optionalKey(Schema.String),
  timeoutMs: Schema.optionalKey(Schema.Number),
  onFailure: Schema.optionalKey(HookFailurePolicy)
})

const HookMatcherGroupSchema = Schema.Struct({
  matcher: Schema.optionalKey(Schema.String),
  if: Schema.optionalKey(HookIfSpecSchema),
  hooks: Schema.Array(HookEntryWithoutEventSchema)
})

const HookEventListItemSchema = Schema.Union([HookMatcherGroupSchema, HookEntryWithoutEventSchema])

const SettingsHooksSchema = Schema.Struct({
  hooks: Schema.optionalKey(
    Schema.Union([
      Schema.Array(HookDefinitionSchema),
      Schema.Record(Schema.String, Schema.Array(HookEventListItemSchema))
    ])
  )
})

const SettingsHooksFromJson = Schema.fromJsonString(SettingsHooksSchema)

const VALID_HOOK_EVENTS = new Set<string>(HOOK_EVENT_NAMES)

function isHookMatcherGroup(
  item: typeof HookEventListItemSchema.Type
): item is typeof HookMatcherGroupSchema.Type {
  return "hooks" in item && Array.isArray(item.hooks)
}

/**
 * Parse hook definitions from a `settings.json` document.
 * Supports both flat array (`hooks: [{ event, type, ... }]`) and event-keyed maps
 * (`hooks: { PreToolUse: [{ type, ... } | { matcher, if, hooks: [...] }] }`).
 * Malformed JSON or unknown event keys are safely ignored so startup never fails.
 */
export function parseHookDefinitionsFromSettingsJson(
  rawJson: string,
  source: HookConfigSource
): ReadonlyArray<HookDefinition> {
  const decoded = Schema.decodeOption(SettingsHooksFromJson)(rawJson)
  if (Option.isNone(decoded) || !decoded.value.hooks) return []

  const rawHooks = decoded.value.hooks
  const result: Array<HookDefinition> = []

  if (Array.isArray(rawHooks)) {
    for (const def of rawHooks) {
      result.push({
        ...def,
        source: def.source ?? source
      })
    }
    return result
  }

  for (const [eventKey, entries] of Object.entries(rawHooks)) {
    if (!VALID_HOOK_EVENTS.has(eventKey)) continue
    const event = eventKey as HookEventName
    for (const entry of entries) {
      if (isHookMatcherGroup(entry)) {
        for (const inner of entry.hooks) {
          result.push({
            ...inner,
            event,
            ...(inner.matcher !== undefined
              ? { matcher: inner.matcher }
              : entry.matcher !== undefined
                ? { matcher: entry.matcher }
                : {}),
            ...(inner.if !== undefined
              ? { if: inner.if }
              : entry.if !== undefined
                ? { if: entry.if }
                : {}),
            source
          })
        }
      } else {
        result.push({
          ...entry,
          event,
          source
        })
      }
    }
  }
  return result
}

// ---------------------------------------------------------------------------
// 3. Tool-Name & Argument `if` Condition Matchers
// ---------------------------------------------------------------------------

const PRIMARY_INPUT_FIELDS = [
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

const URL_SCHEMES = new Set(["http", "https", "file", "ftp", "ssh", "ws", "wss"])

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

function tryCompileRegexLiteral(raw: string): RegExp | undefined {
  const match = /^\/([\s\S]+)\/([gimsuy]*)$/.exec(raw)
  if (!match) return undefined
  const body = match[1]!
  const flags = match[2]!.replace(/[gy]/g, "")
  try {
    return new RegExp(body, flags)
  } catch {
    return undefined
  }
}

/**
 * Match a matcher spec (exact string, glob `*`/`?`, `/regex/flags`, or regex pattern)
 * against a target subject string (such as `toolName`, `subagentType`, `setting`, or `kind`).
 */
export function matchHookSubject(matcher: string | undefined, subject: string | undefined): boolean {
  const trimmed = matcher?.trim()
  if (trimmed === undefined || trimmed.length === 0 || trimmed === "*") {
    return true
  }
  if (subject === undefined) {
    return false
  }

  // 1. Explicit `/pattern/flags` regex literal
  const slashRegex = tryCompileRegexLiteral(trimmed)
  if (slashRegex) {
    return slashRegex.test(subject)
  }

  // 2. Glob pattern (e.g. `mcp__prod__*`, `read?`) when free of other regex metachars
  if (
    (trimmed.includes("*") || trimmed.includes("?")) &&
    !/[|^$()+[\]{}\\]/.test(trimmed)
  ) {
    return globToRegExp(trimmed).test(subject)
  }

  // 3. Regex pattern with regex metacharacters (e.g. `write|edit`, `^mcp__`)
  if (/[|^$()+[\]{}\\]/.test(trimmed)) {
    try {
      return new RegExp(trimmed).test(subject)
    } catch {
      return subject === trimmed
    }
  }

  // 4. Exact match
  return subject === trimmed
}

function extractSubjectForEvent(payload: HookEventPayload): string | undefined {
  switch (payload.event) {
    case "PreToolUse":
    case "PostToolUse":
    case "PostToolUseFailure":
    case "PermissionRequest":
    case "PermissionDenied":
      return payload.toolName
    case "SubagentStart":
    case "SubagentStop":
      return payload.subagentType
    case "PreCompact":
    case "PostCompact":
      return payload.kind
    case "ConfigChange":
      return payload.setting
    default:
      return undefined
  }
}

function extractToolInputRecord(
  payload: HookEventPayload
): {
  readonly inputObj: Record<string, unknown> | undefined
  readonly rawArgs: string | undefined
  readonly toolName: string | undefined
} {
  switch (payload.event) {
    case "PreToolUse":
    case "PostToolUse":
    case "PostToolUseFailure":
    case "PermissionRequest":
    case "PermissionDenied": {
      if (payload.toolInput) {
        return { inputObj: payload.toolInput, rawArgs: payload.rawArgs, toolName: payload.toolName }
      }
      let parsed: Record<string, unknown> | undefined
      if (payload.rawArgs.trim().length > 0) {
        try {
          const val: unknown = JSON.parse(payload.rawArgs)
          if (typeof val === "object" && val !== null && !Array.isArray(val)) {
            parsed = val as Record<string, unknown>
          }
        } catch {
          // Non-JSON raw args
        }
      }
      return { inputObj: parsed, rawArgs: payload.rawArgs, toolName: payload.toolName }
    }
    default:
      return { inputObj: undefined, rawArgs: undefined, toolName: undefined }
  }
}

function collectArgCandidates(
  inputObj: Record<string, unknown> | undefined,
  rawArgs: string | undefined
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
    for (const key of PRIMARY_INPUT_FIELDS) {
      const val = inputObj[key]
      if (typeof val === "string") push(val)
    }
    for (const val of Object.values(inputObj)) {
      if (typeof val === "string") push(val)
    }
  }
  if (rawArgs !== undefined) {
    push(rawArgs)
  }
  return candidates
}

function matchValueWithGlobOrSubstring(pattern: string, value: string): boolean {
  const slashRegex = tryCompileRegexLiteral(pattern)
  if (slashRegex) {
    return slashRegex.test(value)
  }
  if (pattern.includes("*") || pattern.includes("?")) {
    return globToRegExp(pattern).test(value)
  }
  return value === pattern || value.includes(pattern)
}

function matchStructuredIfCondition(
  cond: HookIfCondition,
  inputObj: Record<string, unknown> | undefined,
  rawArgs: string | undefined
): boolean {
  let values: ReadonlyArray<string>
  if (cond.field !== undefined) {
    if (!inputObj || !(cond.field in inputObj) || inputObj[cond.field] === undefined) {
      return false
    }
    const rawVal = inputObj[cond.field]
    values = [typeof rawVal === "string" ? rawVal : String(rawVal)]
  } else {
    values = collectArgCandidates(inputObj, rawArgs)
  }

  if (values.length === 0) return false

  if (cond.equals !== undefined && !values.some((v) => v.trim() === cond.equals!.trim())) {
    return false
  }
  if (cond.contains !== undefined && !values.some((v) => v.includes(cond.contains!))) {
    return false
  }
  if (cond.glob !== undefined) {
    const re = globToRegExp(cond.glob)
    if (!values.some((v) => re.test(v.trim()))) return false
  }
  if (cond.regex !== undefined) {
    try {
      const re = tryCompileRegexLiteral(cond.regex) ?? new RegExp(cond.regex)
      if (!values.some((v) => re.test(v))) return false
    } catch {
      return false
    }
  }
  return true
}

/**
 * Evaluate an optional `if` argument condition against a hook event payload.
 *
 * String forms supported:
 * - `field=valueOrGlob` (e.g. `command=git push*`, `filePath=*.env*`, `url=https://api.*`)
 * - `tool(argPattern)` or `tool:argPattern` (e.g. `bash(rm -rf *)`, `write:src/*`)
 * - `/regex/flags` against primary args / rawArgs
 * - Glob (`*`, `?`) or substring match against primary args / rawArgs
 *
 * Object form (`HookIfCondition`) supports `{ field?, equals?, contains?, glob?, regex? }`.
 */
export function matchHookIfCondition(
  ifSpec: HookIfSpec | undefined,
  payload: HookEventPayload
): boolean {
  if (ifSpec === undefined) return true

  const { inputObj, rawArgs, toolName } = extractToolInputRecord(payload)

  if (typeof ifSpec !== "string") {
    return matchStructuredIfCondition(ifSpec, inputObj, rawArgs)
  }

  const trimmed = ifSpec.trim()
  if (trimmed.length === 0 || trimmed === "*") return true

  // Handle `tool(pattern)` shorthand
  let effective = trimmed
  const parenMatch = /^([a-zA-Z0-9_*?-]+)\(([\s\S]+)\)$/.exec(trimmed)
  if (parenMatch) {
    const prefixTool = parenMatch[1]!.trim()
    const inner = parenMatch[2]!.trim()
    if (!matchHookSubject(prefixTool, toolName)) {
      return false
    }
    effective = inner
  } else {
    // Handle `tool:pattern` shorthand (excluding URL schemes)
    const colonIdx = trimmed.indexOf(":")
    if (colonIdx > 0) {
      const prefix = trimmed.slice(0, colonIdx).trim()
      const rest = trimmed.slice(colonIdx + 1).trim()
      if (
        rest.length > 0 &&
        /^[a-zA-Z0-9_*?-]+$/.test(prefix) &&
        !URL_SCHEMES.has(prefix.toLowerCase()) &&
        !trimmed.slice(0, colonIdx).includes("=")
      ) {
        if (!matchHookSubject(prefix, toolName)) {
          return false
        }
        effective = rest
      }
    }
  }

  // Handle `field=pattern` (e.g. `command=git push*`, `filePath=.env*`)
  const fieldMatch = /^([a-zA-Z_][a-zA-Z0-9_]*)=(.+)$/.exec(effective)
  if (fieldMatch) {
    const field = fieldMatch[1]!
    const pattern = fieldMatch[2]!.trim()
    if (!inputObj || !(field in inputObj) || inputObj[field] === undefined) {
      return false
    }
    const rawVal = inputObj[field]
    const strVal = (typeof rawVal === "string" ? rawVal : String(rawVal)).trim()
    return matchValueWithGlobOrSubstring(pattern, strVal)
  }

  // Non-tool events: allow matching against prompt/setting/summary if present
  const candidates = collectArgCandidates(inputObj, rawArgs)
  if (candidates.length === 0) {
    if (payload.event === "UserPromptSubmit") {
      return matchValueWithGlobOrSubstring(effective, payload.prompt)
    }
    if (payload.event === "ConfigChange") {
      const target = `${payload.setting}=${payload.nextValue ?? ""}`
      return matchValueWithGlobOrSubstring(effective, target)
    }
    return false
  }

  return candidates.some((candidate) => matchValueWithGlobOrSubstring(effective, candidate))
}

/**
 * Return true iff `hook` subscribes to `payload.event` and satisfies both
 * `hook.matcher` and `hook.if`.
 */
export function matchesHookSpec(hook: HookDefinition, payload: HookEventPayload): boolean {
  if (hook.event !== payload.event) return false
  const subject = extractSubjectForEvent(payload)
  if (hook.matcher !== undefined && hook.matcher.trim().length > 0 && hook.matcher.trim() !== "*") {
    if (!matchHookSubject(hook.matcher, subject)) {
      return false
    }
  }
  if (hook.if !== undefined) {
    if (!matchHookIfCondition(hook.if, payload)) {
      return false
    }
  }
  return true
}

// ---------------------------------------------------------------------------
// 4. Decision Composition (`deny > ask > defer > allow`) & Non-Bypassable Arbitration
// ---------------------------------------------------------------------------

export interface HookExecutionResult {
  readonly hookName: string
  readonly event: HookEventName
  readonly backend: HookBackendType
  readonly ok: boolean
  readonly durationMs: number
  readonly decision?: HookDecision | undefined
  readonly reason?: string | undefined
  readonly additionalContext?: string | undefined
  readonly updatedInput?: Record<string, unknown> | undefined
  readonly updatedToolOutput?: string | undefined
  readonly continue?: boolean | undefined
  readonly exitCode?: number | undefined
  readonly error?: string | undefined
  readonly ssrfBlocked?: boolean | undefined
}

export interface ComposedHookDecision {
  readonly decision?: HookDecision | undefined
  readonly decidedByHook?: string | undefined
  readonly reason?: string | undefined
  readonly additionalContext?: string | undefined
  readonly updatedInput?: Record<string, unknown> | undefined
  readonly updatedToolOutput?: string | undefined
  readonly continue: boolean
  readonly blockingErrors: ReadonlyArray<string>
}

export const HOOK_DECISION_PRECEDENCE: Readonly<Record<HookDecision, number>> = {
  deny: 4,
  ask: 3,
  defer: 2,
  allow: 1
}

/**
 * Compose parallel hook execution results with strict precedence:
 * `deny > ask > defer > allow`.
 *
 * - Preserves deterministic definition order when merging `additionalContext`,
 *   `updatedInput`, and `updatedToolOutput`.
 * - Tracks `continue: false` when any hook explicitly sets `continue: false`.
 */
export function composeHookDecisions(
  results: ReadonlyArray<HookExecutionResult>
): ComposedHookDecision {
  let winningDecision: HookDecision | undefined
  let winningHook: string | undefined
  let winningReason: string | undefined
  const contexts: Array<string> = []
  let mergedInput: Record<string, unknown> | undefined
  let finalOutput: string | undefined
  let shouldContinue = true
  const blockingErrors: Array<string> = []

  for (const res of results) {
    if (res.continue === false) {
      shouldContinue = false
      if (!winningReason && res.reason) {
        winningReason = res.reason
        winningHook = res.hookName
      }
    }
    if (res.decision !== undefined) {
      const rank = HOOK_DECISION_PRECEDENCE[res.decision]
      const currentRank = winningDecision !== undefined ? HOOK_DECISION_PRECEDENCE[winningDecision] : 0
      if (rank > currentRank) {
        winningDecision = res.decision
        winningHook = res.hookName
        winningReason = res.reason ?? res.error
      }
    }
    if (res.additionalContext && res.additionalContext.trim().length > 0) {
      contexts.push(res.additionalContext.trim())
    }
    if (res.updatedInput !== undefined) {
      mergedInput =
        mergedInput !== undefined ? { ...mergedInput, ...res.updatedInput } : { ...res.updatedInput }
    }
    if (res.updatedToolOutput !== undefined) {
      finalOutput = res.updatedToolOutput
    }
    if (!res.ok && res.decision === "deny" && (res.error || res.reason)) {
      blockingErrors.push(res.reason ?? res.error!)
    }
  }

  return {
    ...(winningDecision !== undefined ? { decision: winningDecision } : {}),
    ...(winningHook !== undefined ? { decidedByHook: winningHook } : {}),
    ...(winningReason !== undefined ? { reason: winningReason } : {}),
    ...(contexts.length > 0 ? { additionalContext: contexts.join("\n\n") } : {}),
    ...(mergedInput !== undefined ? { updatedInput: mergedInput } : {}),
    ...(finalOutput !== undefined ? { updatedToolOutput: finalOutput } : {}),
    continue: shouldContinue,
    blockingErrors
  }
}

export interface ToolArbitrationInput {
  readonly permissionDecision: PermissionDecision
  readonly safetyAction: "allow" | "prompt_user" | "block"
  readonly safetyReason?: string | undefined
  readonly worktreeSafe: boolean
  readonly worktreeReason?: string | undefined
  readonly sandboxBypassRequested: boolean
  readonly hookDecision: ComposedHookDecision
}

export type ToolArbitrationOutcome =
  | { readonly behavior: "allow"; readonly reason: PermissionDecisionReason }
  | { readonly behavior: "ask"; readonly reason: PermissionDecisionReason; readonly detail: string }
  | {
      readonly behavior: "deny"
      readonly reason: PermissionDecisionReason
      readonly preview: string
      readonly detail: string
    }
  | {
      readonly behavior: "defer"
      readonly hookName: string
      readonly detail: string
    }

/**
 * Non-bypassable arbitration combining Layer 4 `evaluatePermission()`, Nemotron safety gate,
 * worktree confinement, sandbox override, and composed `PreToolUse` hook decisions.
 *
 * Security invariants (hard, unbypassable):
 * 1. Explicit permission `deny` rule ALWAYS wins.
 * 2. `plan` / `dontAsk` mode `deny` ALWAYS wins.
 * 3. `SandboxOverride` (`dangerouslyDisableSandbox`) NEVER bypassed by hook `"allow"`.
 * 4. Nemotron safety `"block"` ALWAYS wins (NEVER bypassed by hook `"allow"`).
 * 5. Explicit permission `ask` rule, worktree confinement violation, or Nemotron `"prompt_user"`
 *    can NEVER be downgraded to `"allow"` by a hook returning `"allow"`.
 * 6. Hook `"deny"` or `continue: false` blocks execution even under `"auto"` or `"bypassPermissions"`.
 * 7. Hook `"defer"` returns a clean deferred outcome without executing the tool.
 * 8. Hook `"ask"` escalates an otherwise allowed call to interactive approval.
 */
export function arbitratePreToolDecision(input: ToolArbitrationInput): ToolArbitrationOutcome {
  const { permissionDecision, safetyAction, worktreeSafe, sandboxBypassRequested, hookDecision } =
    input

  // 1. Core Layer 4 permission deny (explicit deny rule, plan mode, dontAsk, SandboxOverride deny)
  if (permissionDecision.behavior === "deny") {
    const preview =
      permissionDecision.reason._tag === "SandboxOverride"
        ? "blocked (plan mode)"
        : permissionDecision.reason._tag === "Mode" && permissionDecision.reason.mode === "plan"
          ? "blocked (plan mode)"
          : permissionDecision.reason._tag === "Mode" &&
              permissionDecision.reason.mode === "dontAsk"
            ? "blocked (dontAsk mode)"
            : "blocked (permission rule)"
    return {
      behavior: "deny",
      reason: permissionDecision.reason,
      preview,
      detail:
        permissionDecision.reason._tag === "SandboxOverride"
          ? permissionDecision.reason.detail
          : "Blocked by active permission policy."
    }
  }

  // 2. Nemotron safety block — NEVER bypassable by hooks
  if (safetyAction === "block") {
    return {
      behavior: "deny",
      reason: PermissionDecisionReason.cases.SafetyCheck.make({
        check: input.safetyReason ?? "safety decision gate"
      }),
      preview: "blocked (decision gate)",
      detail: input.safetyReason ?? "Blocked by safety decision gate."
    }
  }

  // 3. Hook explicit deny or `continue: false`
  if (hookDecision.decision === "deny" || !hookDecision.continue) {
    const hookName = hookDecision.decidedByHook ?? "PreToolUse"
    const detail = hookDecision.reason ?? `Blocked by PreToolUse hook '${hookName}'.`
    return {
      behavior: "deny",
      reason: PermissionDecisionReason.cases.Hook.make({
        hookName,
        detail
      }),
      preview: "blocked (hook)",
      detail
    }
  }

  // 4. Hook explicit defer (after all hard denies, never executes the tool)
  if (hookDecision.decision === "defer") {
    const hookName = hookDecision.decidedByHook ?? "PreToolUse"
    const detail = hookDecision.reason ?? `Deferred by PreToolUse hook '${hookName}'.`
    return {
      behavior: "defer",
      hookName,
      detail
    }
  }

  // 5. Non-bypassable ask sources: worktree confinement, SandboxOverride, explicit ask rule, Nemotron prompt_user
  if (!worktreeSafe) {
    const detail = input.worktreeReason ?? "worktree confinement violation"
    return {
      behavior: "ask",
      reason: PermissionDecisionReason.cases.WorkingDir.make({ path: detail }),
      detail
    }
  }

  if (sandboxBypassRequested || permissionDecision.reason._tag === "SandboxOverride") {
    const detail =
      permissionDecision.reason._tag === "SandboxOverride"
        ? permissionDecision.reason.detail
        : "dangerouslyDisableSandbox requested (disabling host OS shell sandbox)"
    return {
      behavior: "ask",
      reason: PermissionDecisionReason.cases.SandboxOverride.make({ detail }),
      detail
    }
  }

  if (permissionDecision.behavior === "ask" && permissionDecision.reason._tag === "Rule") {
    const r = permissionDecision.reason.rule
    return {
      behavior: "ask",
      reason: permissionDecision.reason,
      detail: `${r.source} ask rule (${r.toolName}${r.pattern ? `:${r.pattern}` : ""})`
    }
  }

  if (safetyAction === "prompt_user") {
    const detail = input.safetyReason ?? "safety gate requested approval"
    return {
      behavior: "ask",
      reason: PermissionDecisionReason.cases.SafetyCheck.make({ check: detail }),
      detail
    }
  }

  // 6. Hook explicit ask escalates even auto/allow-rule calls
  if (hookDecision.decision === "ask") {
    const hookName = hookDecision.decidedByHook ?? "PreToolUse"
    const detail = hookDecision.reason ?? `PreToolUse hook '${hookName}' requested user approval`
    return {
      behavior: "ask",
      reason: PermissionDecisionReason.cases.Hook.make({
        hookName,
        detail
      }),
      detail
    }
  }

  // 7. Default mode-level ask (`manual` / `acceptEdits`):
  //    Hook `"allow"` may approve a routine mode-level ask ONLY because every non-bypassable
  //    security guard above (deny rules, ask rules, plan/dontAsk, SandboxOverride, Nemotron,
  //    and worktree confinement) has already been verified.
  if (permissionDecision.behavior === "ask") {
    if (hookDecision.decision === "allow") {
      const hookName = hookDecision.decidedByHook ?? "PreToolUse"
      return {
        behavior: "allow",
        reason: PermissionDecisionReason.cases.Hook.make({
          hookName,
          ...(hookDecision.reason ? { detail: hookDecision.reason } : {})
        })
      }
    }
    const modeName =
      permissionDecision.reason._tag === "Mode" ? permissionDecision.reason.mode : "manual"
    return {
      behavior: "ask",
      reason: permissionDecision.reason,
      detail: `permission mode '${modeName}' requires approval`
    }
  }

  return {
    behavior: "allow",
    reason: permissionDecision.reason
  }
}
