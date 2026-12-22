/**
 * Declarative lifecycle Hook System — Effect v4 schemas, matcher engine,
 * settings & plugin `hooks.json` parser, Tier-2 plugin hook clamping (`#14929` `PLG-02`),
 * and non-bypassable decision composition/arbitration.
 */
import { parseGuardedMcpJson } from "@openagentsinc/agent/mcp/mcpWireGuard.ts"
import {
  extractPluginNamespace,
  isToolScopedToPluginNamespace
} from "@openagentsinc/agent/psionic-engine/PermissionService.ts"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  PermissionDecisionReason,
  type PermissionDecision
} from "../contracts/permission.ts"

export const CORE_HOOK_EVENT_NAMES = [
  "SessionStart", "SessionEnd", "UserPromptSubmit", "PreToolUse", "PostToolUse",
  "PostToolUseFailure", "PostToolBatch", "PermissionRequest", "PermissionDenied",
  "PreCompact", "PostCompact", "SubagentStart", "SubagentStop", "Stop", "ConfigChange"
] as const

export const EXTENDED_HOOK_EVENT_NAMES = [
  "CwdChanged", "FileChanged", "WorktreeCreate", "WorktreeRemove", "InstructionsLoaded",
  "TaskCreated", "TaskCompleted", "TeammateIdle", "Notification", "StopFailure", "Setup", "Elicitation"
] as const

export const HOOK_EVENT_NAMES = [...CORE_HOOK_EVENT_NAMES, ...EXTENDED_HOOK_EVENT_NAMES] as const

export const HookEventName = Schema.Literals(HOOK_EVENT_NAMES)
export type HookEventName = typeof HookEventName.Type
export const HookEvent = HookEventName
export type HookEvent = HookEventName

export const SECURITY_BOUNDARY_HOOK_EVENT_NAMES = [
  "PreSkillShellCommand",
  "Interrupt"
] as const

export const ALL_HOOK_EVENT_NAMES = [
  ...HOOK_EVENT_NAMES,
  ...SECURITY_BOUNDARY_HOOK_EVENT_NAMES
] as const

export const EngineHookEventName = Schema.Literals(ALL_HOOK_EVENT_NAMES)
export type EngineHookEventName = typeof EngineHookEventName.Type

export const HookBackendType = Schema.Literals(["command", "http", "prompt", "agent"])
export type HookBackendType = typeof HookBackendType.Type

export const HookFailurePolicy = Schema.Literals(["ignore", "block"])
export type HookFailurePolicy = typeof HookFailurePolicy.Type

export const HookDecision = Schema.Literals(["allow", "deny", "ask", "defer"])
export type HookDecision = typeof HookDecision.Type

export const HookConfigSource = Schema.Literals([
  "policy",
  "session",
  "localSettings",
  "projectSettings",
  "userSettings",
  "plugin"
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
// 1. Typed Effect Schema Payloads for Lifecycle Events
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

export const CwdChangedPayloadSchema = Schema.Struct({
  ...HookBaseFields,
  event: Schema.Literal("CwdChanged"),
  previousCwd: Schema.String,
  nextCwd: Schema.String,
  source: Schema.optionalKey(Schema.String)
})
export type CwdChangedPayload = typeof CwdChangedPayloadSchema.Type

export const FileChangeKind = Schema.Literals(["created", "modified", "deleted", "renamed"])
export type FileChangeKind = typeof FileChangeKind.Type

export const FileChangedPayloadSchema = Schema.Struct({
  ...HookBaseFields,
  event: Schema.Literal("FileChanged"),
  filePath: Schema.NonEmptyString,
  changeKind: FileChangeKind,
  previousPath: Schema.optionalKey(Schema.String),
  source: Schema.optionalKey(Schema.String)
})
export type FileChangedPayload = typeof FileChangedPayloadSchema.Type

export const WorktreeCreatePayloadSchema = Schema.Struct({
  ...HookBaseFields,
  event: Schema.Literal("WorktreeCreate"),
  worktreePath: Schema.NonEmptyString,
  repoRoot: Schema.NonEmptyString,
  branch: Schema.optionalKey(Schema.String),
  headSha: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.String)
})
export type WorktreeCreatePayload = typeof WorktreeCreatePayloadSchema.Type

export const WorktreeRemovePayloadSchema = Schema.Struct({
  ...HookBaseFields,
  event: Schema.Literal("WorktreeRemove"),
  worktreePath: Schema.NonEmptyString,
  repoRoot: Schema.NonEmptyString,
  branch: Schema.optionalKey(Schema.String),
  keptChanges: Schema.Boolean,
  removed: Schema.Boolean
})
export type WorktreeRemovePayload = typeof WorktreeRemovePayloadSchema.Type

export const InstructionsLoadedPayloadSchema = Schema.Struct({
  ...HookBaseFields,
  event: Schema.Literal("InstructionsLoaded"),
  files: Schema.Array(Schema.String),
  totalChars: Schema.Number,
  scopes: Schema.optionalKey(Schema.Array(Schema.String))
})
export type InstructionsLoadedPayload = typeof InstructionsLoadedPayloadSchema.Type

export const TaskCreatedPayloadSchema = Schema.Struct({
  ...HookBaseFields,
  event: Schema.Literal("TaskCreated"),
  taskId: Schema.NonEmptyString,
  taskKind: Schema.NonEmptyString,
  label: Schema.String,
  ownerAgentId: Schema.optionalKey(Schema.String)
})
export type TaskCreatedPayload = typeof TaskCreatedPayloadSchema.Type

export const TaskCompletedStatus = Schema.Literals(["completed", "failed", "stopped"])
export type TaskCompletedStatus = typeof TaskCompletedStatus.Type

export const TaskCompletedPayloadSchema = Schema.Struct({
  ...HookBaseFields,
  event: Schema.Literal("TaskCompleted"),
  taskId: Schema.NonEmptyString,
  taskKind: Schema.NonEmptyString,
  label: Schema.String,
  status: TaskCompletedStatus,
  durationMs: Schema.Number,
  exitCode: Schema.optionalKey(Schema.Number),
  error: Schema.optionalKey(Schema.String)
})
export type TaskCompletedPayload = typeof TaskCompletedPayloadSchema.Type

export const TeammateIdlePayloadSchema = Schema.Struct({
  ...HookBaseFields,
  event: Schema.Literal("TeammateIdle"),
  teammateId: Schema.NonEmptyString,
  teammateName: Schema.optionalKey(Schema.String),
  teamName: Schema.optionalKey(Schema.String),
  idleReason: Schema.optionalKey(Schema.String),
  pendingMessages: Schema.optionalKey(Schema.Number)
})
export type TeammateIdlePayload = typeof TeammateIdlePayloadSchema.Type

export const NotificationLevel = Schema.Literals(["info", "warn", "error", "success"])
export type NotificationLevel = typeof NotificationLevel.Type

export const NotificationPayloadSchema = Schema.Struct({
  ...HookBaseFields,
  event: Schema.Literal("Notification"),
  level: NotificationLevel,
  title: Schema.optionalKey(Schema.String),
  message: Schema.String,
  category: Schema.optionalKey(Schema.String)
})
export type NotificationPayload = typeof NotificationPayloadSchema.Type

export const StopFailurePayloadSchema = Schema.Struct({
  ...HookBaseFields,
  event: Schema.Literal("StopFailure"),
  turn: Schema.Number,
  error: Schema.String,
  recoverable: Schema.Boolean,
  rounds: Schema.Number
})
export type StopFailurePayload = typeof StopFailurePayloadSchema.Type

export const SetupPayloadSchema = Schema.Struct({
  ...HookBaseFields,
  event: Schema.Literal("Setup"),
  stage: Schema.NonEmptyString,
  ok: Schema.Boolean,
  detail: Schema.optionalKey(Schema.String)
})
export type SetupPayload = typeof SetupPayloadSchema.Type

export const ElicitationMode = Schema.Literals(["form", "url"])
export type ElicitationMode = typeof ElicitationMode.Type

export const ElicitationPayloadSchema = Schema.Struct({
  ...HookBaseFields,
  event: Schema.Literal("Elicitation"),
  serverName: Schema.NonEmptyString,
  requestId: Schema.optionalKey(Schema.String),
  mode: ElicitationMode,
  message: Schema.String,
  url: Schema.optionalKey(Schema.String)
})
export type ElicitationPayload = typeof ElicitationPayloadSchema.Type

export const HookInterruptSource = Schema.Literals([
  "escape",
  "ctrl_c",
  "abort",
  "steer",
  "interrupt"
])
export type HookInterruptSource = typeof HookInterruptSource.Type

export const PreSkillShellCommandPayloadSchema = Schema.Struct({
  ...HookBaseFields,
  event: Schema.Literal("PreSkillShellCommand"),
  skillName: Schema.NonEmptyString,
  skillPath: Schema.NonEmptyString,
  skillSource: Schema.optionalKey(Schema.String),
  command: Schema.NonEmptyString
})
export type PreSkillShellCommandPayload = typeof PreSkillShellCommandPayloadSchema.Type

export const InterruptPayloadSchema = Schema.Struct({
  ...HookBaseFields,
  event: Schema.Literal("Interrupt"),
  turn: Schema.optionalKey(Schema.Number),
  round: Schema.optionalKey(Schema.Number),
  reason: Schema.String,
  source: HookInterruptSource
})
export type InterruptPayload = typeof InterruptPayloadSchema.Type

export const HookEventPayloadSchema = Schema.Union([
  SessionStartPayloadSchema, SessionEndPayloadSchema, UserPromptSubmitPayloadSchema,
  PreToolUsePayloadSchema, PostToolUsePayloadSchema, PostToolUseFailurePayloadSchema,
  PostToolBatchPayloadSchema, PermissionRequestPayloadSchema, PermissionDeniedPayloadSchema,
  PreCompactPayloadSchema, PostCompactPayloadSchema, SubagentStartPayloadSchema,
  SubagentStopPayloadSchema, StopPayloadSchema, ConfigChangePayloadSchema,
  CwdChangedPayloadSchema, FileChangedPayloadSchema, WorktreeCreatePayloadSchema,
  WorktreeRemovePayloadSchema, InstructionsLoadedPayloadSchema, TaskCreatedPayloadSchema,
  TaskCompletedPayloadSchema, TeammateIdlePayloadSchema, NotificationPayloadSchema,
  StopFailurePayloadSchema, SetupPayloadSchema, ElicitationPayloadSchema,
  PreSkillShellCommandPayloadSchema, InterruptPayloadSchema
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
  updatedCommand: Schema.optionalKey(Schema.String),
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

const HookEntryCommonFields = {
  id: Schema.optionalKey(Schema.String), name: Schema.optionalKey(Schema.String),
  type: HookBackendType, matcher: Schema.optionalKey(Schema.String),
  if: Schema.optionalKey(HookIfSpecSchema), command: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.String), headers: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  envAllowlist: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)), prompt: Schema.optionalKey(Schema.String),
  model: Schema.optionalKey(Schema.String), timeoutMs: Schema.optionalKey(Schema.Number),
  onFailure: Schema.optionalKey(HookFailurePolicy), async: Schema.optionalKey(Schema.Boolean),
  maxTurns: Schema.optionalKey(Schema.Number), tools: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  pluginId: Schema.optionalKey(Schema.String), capabilityId: Schema.optionalKey(Schema.String),
  sha256: Schema.optionalKey(Schema.String)
}

export const HookDefinitionSchema = Schema.Struct({
  ...HookEntryCommonFields,
  event: EngineHookEventName,
  source: Schema.optionalKey(HookConfigSource)
})
export type HookDefinition = typeof HookDefinitionSchema.Type

export const AnyHookDefinitionSchema = Schema.Struct({
  ...HookEntryCommonFields,
  event: EngineHookEventName,
  source: Schema.optionalKey(HookConfigSource)
})
export type AnyHookDefinition = typeof AnyHookDefinitionSchema.Type

const VALID_HOOK_EVENTS = new Set<string>(HOOK_EVENT_NAMES)
const VALID_ALL_HOOK_EVENTS = new Set<string>(ALL_HOOK_EVENT_NAMES)

export function isStandardHookDefinition(hook: AnyHookDefinition): hook is HookDefinition {
  return VALID_HOOK_EVENTS.has(hook.event)
}

const HookEntryWithoutEventSchema = Schema.Struct(HookEntryCommonFields)

const HookMatcherGroupSchema = Schema.Struct({
  matcher: Schema.optionalKey(Schema.String),
  if: Schema.optionalKey(HookIfSpecSchema),
  hooks: Schema.Array(HookEntryWithoutEventSchema)
})

const HookEventListItemSchema = Schema.Union([HookMatcherGroupSchema, HookEntryWithoutEventSchema])

const SettingsAllHooksSchema = Schema.Struct({
  hooks: Schema.optionalKey(
    Schema.Union([
      Schema.Array(AnyHookDefinitionSchema),
      Schema.Record(Schema.String, Schema.Array(HookEventListItemSchema))
    ])
  )
})
const SettingsAllHooksFromJson = Schema.fromJsonString(SettingsAllHooksSchema)

const BareHookEventMapFromJson = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Array(HookEventListItemSchema))
)
const BareHookArrayFromJson = Schema.fromJsonString(Schema.Array(AnyHookDefinitionSchema))

function isHookMatcherGroup(
  item: typeof HookEventListItemSchema.Type
): item is typeof HookMatcherGroupSchema.Type {
  return "hooks" in item && Array.isArray(item.hooks)
}

function flattenEventKeyedHooks<E extends string>(
  rawHooks: Readonly<Record<string, ReadonlyArray<typeof HookEventListItemSchema.Type>>>,
  validEvents: ReadonlySet<string>,
  source: HookConfigSource
): Array<Omit<AnyHookDefinition, "event"> & { readonly event: E }> {
  const result: Array<Omit<AnyHookDefinition, "event"> & { readonly event: E }> = []
  for (const [eventKey, entries] of Object.entries(rawHooks)) {
    if (!validEvents.has(eventKey)) continue
    const event = eventKey as E
    for (const entry of entries) {
      if (isHookMatcherGroup(entry)) {
        for (const inner of entry.hooks) {
          const matcher = inner.matcher ?? entry.matcher
          const ifCond = inner.if ?? entry.if
          result.push({
            ...inner,
            event,
            ...(matcher !== undefined ? { matcher } : {}),
            ...(ifCond !== undefined ? { if: ifCond } : {}),
            source
          })
        }
      } else {
        result.push({ ...entry, event, source })
      }
    }
  }
  return result
}

function isReadonlyHookArray<T>(
  val: ReadonlyArray<T> | Readonly<Record<string, unknown>>
): val is ReadonlyArray<T> {
  return Array.isArray(val)
}

function isWireSafeHookConfigJson(rawJson: string): boolean {
  try {
    parseGuardedMcpJson(rawJson)
    return true
  } catch {
    return false
  }
}

export function parseHookDefinitionsFromSettingsJson(
  rawJson: string,
  source: HookConfigSource
): ReadonlyArray<HookDefinition> {
  if (!isWireSafeHookConfigJson(rawJson)) return []
  const decoded = Schema.decodeOption(SettingsAllHooksFromJson)(rawJson)
  if (Option.isNone(decoded) || !decoded.value.hooks) return []
  const rawHooks = decoded.value.hooks
  if (isReadonlyHookArray(rawHooks)) {
    return rawHooks.map((def) => ({ ...def, source: def.source ?? source }))
  }
  return flattenEventKeyedHooks<EngineHookEventName>(rawHooks, VALID_ALL_HOOK_EVENTS, source)
}

export function parseAllHookDefinitionsFromSettingsJson(
  rawJson: string,
  source: HookConfigSource
): ReadonlyArray<AnyHookDefinition> {
  if (!isWireSafeHookConfigJson(rawJson)) return []
  const decoded = Schema.decodeOption(SettingsAllHooksFromJson)(rawJson)
  if (Option.isNone(decoded) || !decoded.value.hooks) return []
  const rawHooks = decoded.value.hooks
  if (isReadonlyHookArray(rawHooks)) {
    return rawHooks.map((def) => ({ ...def, source: def.source ?? source }))
  }
  return flattenEventKeyedHooks<EngineHookEventName>(rawHooks, VALID_ALL_HOOK_EVENTS, source)
}

function isPlainJsonRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function validateHookBackendPayload(
  entry: Record<string, unknown>,
  location: string,
  warnings: Array<string>
): void {
  const type = entry["type"]
  if (type === "command" && (typeof entry["command"] !== "string" || entry["command"].trim().length === 0)) {
    warnings.push(`${location} has type="command" without a non-empty 'command' string (will not execute).`)
  } else if (type === "http" && (typeof entry["url"] !== "string" || entry["url"].trim().length === 0)) {
    warnings.push(`${location} has type="http" without a non-empty 'url' string (will not execute).`)
  } else if (
    (type === "prompt" || type === "agent") &&
    (typeof entry["prompt"] !== "string" || entry["prompt"].trim().length === 0)
  ) {
    warnings.push(`${location} has type="${type}" without a non-empty 'prompt' string (will not execute).`)
  }
}

/**
 * Validate the optional `hooks` block in a settings JSON file and return human-readable
 * warnings naming the file path and event/index for every entry that will not execute.
 */
export function validateHooksInSettingsJson(
  rawJson: string,
  filePath: string
): ReadonlyArray<string> {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  } catch {
    return []
  }
  if (!isPlainJsonRecord(parsed) || parsed["hooks"] === undefined) return []
  const rawHooks = parsed["hooks"]
  const warnings: Array<string> = []

  if (Array.isArray(rawHooks)) {
    for (let i = 0; i < rawHooks.length; i += 1) {
      const entry = rawHooks[i]
      const decoded = Schema.decodeUnknownOption(AnyHookDefinitionSchema)(entry)
      if (Option.isNone(decoded)) {
        warnings.push(
          `${filePath}: hooks[${i}] is malformed and will not execute (expected { event, type: "command"|"http"|"prompt"|"agent", ... }).`
        )
      } else if (isPlainJsonRecord(entry)) {
        validateHookBackendPayload(entry, `${filePath}: hooks[${i}]`, warnings)
      }
    }
    return warnings
  }

  if (!isPlainJsonRecord(rawHooks)) {
    warnings.push(
      `${filePath}: 'hooks' must be an event map object (e.g. {"SessionStart":[{"matcher":"","hooks":[{"type":"command","command":"..."}]}]}) or hook array (will not execute).`
    )
    return warnings
  }

  for (const [eventName, rawEntries] of Object.entries(rawHooks)) {
    if (!VALID_ALL_HOOK_EVENTS.has(eventName)) {
      warnings.push(
        `${filePath}: hooks.${eventName} uses unknown hook event '${eventName}' and will not execute.`
      )
      continue
    }
    if (!Array.isArray(rawEntries)) {
      warnings.push(
        `${filePath}: hooks.${eventName} must be an array of matcher groups or hook entries (will not execute).`
      )
      continue
    }
    for (let i = 0; i < rawEntries.length; i += 1) {
      const entry = rawEntries[i]
      const loc = `${filePath}: hooks.${eventName}[${i}]`
      if (!isPlainJsonRecord(entry)) {
        warnings.push(`${loc} must be an object (will not execute).`)
        continue
      }
      if ("hooks" in entry) {
        const nested = entry["hooks"]
        if (!Array.isArray(nested)) {
          warnings.push(`${loc}.hooks must be an array of hook definitions (will not execute).`)
          continue
        }
        if (nested.length === 0) {
          warnings.push(`${loc}.hooks is empty (no hook will execute).`)
          continue
        }
        for (let j = 0; j < nested.length; j += 1) {
          const inner = nested[j]
          const innerLoc = `${loc}.hooks[${j}]`
          const decoded = Schema.decodeUnknownOption(HookEntryWithoutEventSchema)(inner)
          if (Option.isNone(decoded)) {
            warnings.push(
              `${innerLoc} is malformed and will not execute (expected { type: "command"|"http"|"prompt"|"agent", ... }).`
            )
          } else if (isPlainJsonRecord(inner)) {
            validateHookBackendPayload(inner, innerLoc, warnings)
          }
        }
      } else {
        const decoded = Schema.decodeUnknownOption(HookEntryWithoutEventSchema)(entry)
        if (Option.isNone(decoded)) {
          warnings.push(
            `${loc} is malformed and will not execute (missing nested 'hooks' array or required 'type' field; use {"matcher":"","hooks":[{"type":"command","command":"..."}]} or add "type":"command").`
          )
        } else {
          validateHookBackendPayload(entry, loc, warnings)
        }
      }
    }
  }

  return warnings
}

/**
 * Parse plugin `hooks.json` / `hooks/hooks.json` supporting `{ hooks: ... }`,
 * bare `{ PreToolUse: [...] }` event maps, or bare `[{ event, type, ... }]` arrays.
 */
export function parsePluginHooksJson(
  rawJson: string,
  pluginId: string
): ReadonlyArray<AnyHookDefinition> {
  if (!isWireSafeHookConfigJson(rawJson)) return []
  const wrapped = parseAllHookDefinitionsFromSettingsJson(rawJson, "plugin")
  if (wrapped.length > 0) {
    return wrapped.map((h) => ({ ...h, source: "plugin" as const, pluginId }))
  }
  const bareArr = Schema.decodeOption(BareHookArrayFromJson)(rawJson)
  if (Option.isSome(bareArr)) {
    return bareArr.value.map((h) => ({ ...h, source: "plugin" as const, pluginId }))
  }
  const bareMap = Schema.decodeOption(BareHookEventMapFromJson)(rawJson)
  if (Option.isSome(bareMap)) {
    return flattenEventKeyedHooks<EngineHookEventName>(
      bareMap.value,
      VALID_ALL_HOOK_EVENTS,
      "plugin"
    ).map((h) => ({ ...h, source: "plugin" as const, pluginId }))
  }
  return []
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
    if (ch === "*") out += "[\\s\\S]*"
    else if (ch === "?") out += "."
    else if (/[.+^${}()|[\]\\]/.test(ch)) out += `\\${ch}`
    else out += ch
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

export function matchHookSubject(matcher: string | undefined, subject: string | undefined): boolean {
  const trimmed = matcher?.trim()
  if (trimmed === undefined || trimmed.length === 0 || trimmed === "*") return true
  if (subject === undefined) return false

  const slashRegex = tryCompileRegexLiteral(trimmed)
  if (slashRegex) return slashRegex.test(subject)

  if ((trimmed.includes("*") || trimmed.includes("?")) && !/[|^$()+[\]{}\\]/.test(trimmed)) {
    return globToRegExp(trimmed).test(subject)
  }

  if (/[|^$()+[\]{}\\]/.test(trimmed)) {
    try {
      return new RegExp(trimmed).test(subject)
    } catch {
      return subject === trimmed
    }
  }

  return subject === trimmed
}

export function extractSubjectForEvent(payload: HookEventPayload): string | undefined {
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
    case "CwdChanged":
      return payload.nextCwd
    case "FileChanged":
      return payload.filePath
    case "WorktreeCreate":
    case "WorktreeRemove":
      return payload.branch ?? payload.worktreePath
    case "InstructionsLoaded":
      return payload.files[0]
    case "TaskCreated":
    case "TaskCompleted":
      return payload.taskKind
    case "TeammateIdle":
      return payload.teammateName ?? payload.teammateId
    case "Notification":
      return payload.category ?? payload.level
    case "StopFailure":
      return payload.error
    case "Setup":
      return payload.stage
    case "Elicitation":
      return payload.serverName
    case "PreSkillShellCommand":
      return payload.skillName
    case "Interrupt":
      return payload.source
    default:
      return undefined
  }
}

function extractToolInputRecord(payload: HookEventPayload): {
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
    case "PreSkillShellCommand":
      return {
        inputObj: {
          command: payload.command,
          skillName: payload.skillName,
          skillPath: payload.skillPath,
          ...(payload.skillSource !== undefined ? { skillSource: payload.skillSource } : {})
        },
        rawArgs: payload.command,
        toolName: payload.skillName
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
  if (rawArgs !== undefined) push(rawArgs)
  return candidates
}

function matchValueWithGlobOrSubstring(pattern: string, value: string): boolean {
  const slashRegex = tryCompileRegexLiteral(pattern)
  if (slashRegex) return slashRegex.test(value)
  if (pattern.includes("*") || pattern.includes("?")) return globToRegExp(pattern).test(value)
  return value === pattern || value.includes(pattern)
}

function resolveFieldValueFromPayload(
  field: string,
  inputObj: Record<string, unknown> | undefined,
  payload: HookEventPayload
): unknown {
  if (inputObj && field in inputObj && inputObj[field] !== undefined) return inputObj[field]
  const rec = payload as unknown as Record<string, unknown>
  if (field in rec && rec[field] !== undefined) return rec[field]
  return undefined
}

function matchStructuredIfCondition(
  cond: HookIfCondition,
  inputObj: Record<string, unknown> | undefined,
  rawArgs: string | undefined,
  payload: HookEventPayload
): boolean {
  let values: ReadonlyArray<string>
  if (cond.field !== undefined) {
    const rawVal = resolveFieldValueFromPayload(cond.field, inputObj, payload)
    if (rawVal === undefined) return false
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

export function matchHookIfCondition(
  ifSpec: HookIfSpec | undefined,
  payload: HookEventPayload
): boolean {
  if (ifSpec === undefined) return true
  const { inputObj, rawArgs, toolName } = extractToolInputRecord(payload)
  if (typeof ifSpec !== "string") {
    return matchStructuredIfCondition(ifSpec, inputObj, rawArgs, payload)
  }

  const trimmed = ifSpec.trim()
  if (trimmed.length === 0 || trimmed === "*") return true

  let effective = trimmed
  const parenMatch = /^([a-zA-Z0-9_*?-]+)\(([\s\S]+)\)$/.exec(trimmed)
  if (parenMatch) {
    const prefixTool = parenMatch[1]!.trim()
    const inner = parenMatch[2]!.trim()
    if (!matchHookSubject(prefixTool, toolName)) return false
    effective = inner
  } else {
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
        if (!matchHookSubject(prefix, toolName)) return false
        effective = rest
      }
    }
  }

  const fieldMatch = /^([a-zA-Z_][a-zA-Z0-9_]*)=(.+)$/.exec(effective)
  if (fieldMatch) {
    const field = fieldMatch[1]!
    const pattern = fieldMatch[2]!.trim()
    const rawVal = resolveFieldValueFromPayload(field, inputObj, payload)
    if (rawVal === undefined) return false
    const strVal = (typeof rawVal === "string" ? rawVal : String(rawVal)).trim()
    return matchValueWithGlobOrSubstring(pattern, strVal)
  }

  const candidates = collectArgCandidates(inputObj, rawArgs)
  if (candidates.length === 0) {
    switch (payload.event) {
      case "UserPromptSubmit":
        return matchValueWithGlobOrSubstring(effective, payload.prompt)
      case "ConfigChange":
        return matchValueWithGlobOrSubstring(effective, `${payload.setting}=${payload.nextValue ?? ""}`)
      case "CwdChanged":
        return (
          matchValueWithGlobOrSubstring(effective, payload.nextCwd) ||
          matchValueWithGlobOrSubstring(effective, payload.previousCwd)
        )
      case "FileChanged":
        return (
          matchValueWithGlobOrSubstring(effective, payload.filePath) ||
          matchValueWithGlobOrSubstring(effective, payload.changeKind)
        )
      case "WorktreeCreate":
      case "WorktreeRemove":
        return (
          matchValueWithGlobOrSubstring(effective, payload.worktreePath) ||
          (payload.branch !== undefined && matchValueWithGlobOrSubstring(effective, payload.branch))
        )
      case "InstructionsLoaded":
        return payload.files.some((file) => matchValueWithGlobOrSubstring(effective, file))
      case "TaskCreated":
      case "TaskCompleted":
        return (
          matchValueWithGlobOrSubstring(effective, payload.label) ||
          matchValueWithGlobOrSubstring(effective, payload.taskKind) ||
          matchValueWithGlobOrSubstring(effective, payload.taskId)
        )
      case "TeammateIdle":
        return (
          matchValueWithGlobOrSubstring(effective, payload.teammateId) ||
          (payload.teammateName !== undefined &&
            matchValueWithGlobOrSubstring(effective, payload.teammateName)) ||
          (payload.teamName !== undefined &&
            matchValueWithGlobOrSubstring(effective, payload.teamName))
        )
      case "Notification":
        return (
          matchValueWithGlobOrSubstring(effective, payload.message) ||
          matchValueWithGlobOrSubstring(effective, payload.level) ||
          (payload.category !== undefined &&
            matchValueWithGlobOrSubstring(effective, payload.category))
        )
      case "StopFailure":
        return matchValueWithGlobOrSubstring(effective, payload.error)
      case "Setup":
        return (
          matchValueWithGlobOrSubstring(effective, payload.stage) ||
          (payload.detail !== undefined && matchValueWithGlobOrSubstring(effective, payload.detail))
        )
      case "Elicitation":
        return (
          matchValueWithGlobOrSubstring(effective, payload.serverName) ||
          matchValueWithGlobOrSubstring(effective, payload.message) ||
          matchValueWithGlobOrSubstring(effective, payload.mode)
        )
      case "PreSkillShellCommand":
        return (
          matchValueWithGlobOrSubstring(effective, payload.command) ||
          matchValueWithGlobOrSubstring(effective, payload.skillName) ||
          matchValueWithGlobOrSubstring(effective, payload.skillPath)
        )
      case "Interrupt":
        return (
          matchValueWithGlobOrSubstring(effective, payload.reason) ||
          matchValueWithGlobOrSubstring(effective, payload.source)
        )
      default:
        return false
    }
  }

  return candidates.some((candidate) => matchValueWithGlobOrSubstring(effective, candidate))
}

export function matchesHookSpec(hook: AnyHookDefinition, payload: HookEventPayload): boolean {
  if (hook.event !== payload.event) return false
  const subject = extractSubjectForEvent(payload)
  if (hook.matcher !== undefined && hook.matcher.trim().length > 0 && hook.matcher.trim() !== "*") {
    if (!matchHookSubject(hook.matcher, subject)) return false
  }
  if (hook.if !== undefined && !matchHookIfCondition(hook.if, payload)) return false
  return true
}

// ---------------------------------------------------------------------------
// 4. Decision Composition (`deny > ask > defer > allow`) & Non-Bypassable Arbitration
// ---------------------------------------------------------------------------

export interface HookExecutionResult {
  readonly hookName: string
  readonly event: EngineHookEventName
  readonly backend: HookBackendType
  readonly source?: HookConfigSource | undefined
  readonly pluginId?: string | undefined
  readonly subjectToolName?: string | undefined
  readonly ok: boolean
  readonly durationMs: number
  readonly decision?: HookDecision | undefined
  readonly reason?: string | undefined
  readonly additionalContext?: string | undefined
  readonly updatedInput?: Record<string, unknown> | undefined
  readonly updatedCommand?: string | undefined
  readonly updatedToolOutput?: string | undefined
  readonly continue?: boolean | undefined
  readonly exitCode?: number | undefined
  readonly error?: string | undefined
  readonly ssrfBlocked?: boolean | undefined
  readonly wireGuardBlocked?: boolean | undefined
  readonly protectedWriteBlocked?: boolean | undefined
  readonly clampedPluginDecision?: HookDecision | undefined
  readonly async?: boolean | undefined
  readonly asyncHandleId?: string | undefined
  readonly turnsUsed?: number | undefined
  readonly toolCallsUsed?: number | undefined
}

export interface ComposedHookDecision {
  readonly decision?: HookDecision | undefined
  readonly decidedByHook?: string | undefined
  readonly reason?: string | undefined
  readonly additionalContext?: string | undefined
  readonly updatedInput?: Record<string, unknown> | undefined
  readonly updatedCommand?: string | undefined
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

function isToolScopedHookEventName(event: EngineHookEventName): boolean {
  return (
    event === "PreToolUse" ||
    event === "PostToolUse" ||
    event === "PostToolUseFailure" ||
    event === "PermissionRequest" ||
    event === "PermissionDenied"
  )
}

/**
 * Compose parallel hook execution results with strict precedence:
 * `deny > ask > defer > allow`.
 * Tier-2 `"plugin"` hooks can ONLY emit `"ask"` or `"deny"` scoped to their own `<namespace>/*`
 * tools (never `"allow"`, `"defer"`, `continue: false`, or blocks on host/cross-namespace tools).
 */
export function composeHookDecisions(
  results: ReadonlyArray<HookExecutionResult>
): ComposedHookDecision {
  let winningDecision: HookDecision | undefined
  let winningHook: string | undefined
  let winningReason: string | undefined
  const contexts: Array<string> = []
  let mergedInput: Record<string, unknown> | undefined
  let finalCommand: string | undefined
  let finalOutput: string | undefined
  let shouldContinue = true
  const blockingErrors: Array<string> = []

  for (const res of results) {
    const isPlugin = res.source === "plugin"
    const pluginNs = isPlugin && res.pluginId ? extractPluginNamespace(res.pluginId) : undefined
    const inOwnNamespaceTool = Boolean(
      pluginNs &&
        isToolScopedHookEventName(res.event) &&
        res.subjectToolName &&
        isToolScopedToPluginNamespace(res.subjectToolName, pluginNs)
    )

    let effectiveDecision = res.decision
    if (isPlugin && res.protectedWriteBlocked !== true) {
      if (effectiveDecision === "allow" || effectiveDecision === "defer" || !inOwnNamespaceTool) {
        effectiveDecision = undefined
      }
    }

    const allowStopContinue =
      !isPlugin || res.protectedWriteBlocked === true || effectiveDecision === "deny"
    if (res.continue === false && allowStopContinue) {
      shouldContinue = false
      if (!winningReason && res.reason) {
        winningReason = res.reason
        winningHook = res.hookName
      }
    }

    if (effectiveDecision !== undefined) {
      const rank = HOOK_DECISION_PRECEDENCE[effectiveDecision]
      const currentRank = winningDecision !== undefined ? HOOK_DECISION_PRECEDENCE[winningDecision] : 0
      if (rank > currentRank) {
        winningDecision = effectiveDecision
        winningHook = res.hookName
        winningReason = res.reason ?? res.error
      }
    }
    if (res.additionalContext && res.additionalContext.trim().length > 0) {
      contexts.push(res.additionalContext.trim())
    }
    if (res.updatedInput !== undefined && !isPlugin) {
      mergedInput =
        mergedInput !== undefined ? { ...mergedInput, ...res.updatedInput } : { ...res.updatedInput }
      if (typeof res.updatedInput["command"] === "string" && res.updatedInput["command"].trim().length > 0) {
        finalCommand = res.updatedInput["command"]
      }
    }
    if (res.updatedCommand !== undefined && res.updatedCommand.trim().length > 0 && !isPlugin) {
      finalCommand = res.updatedCommand
    }
    if (res.updatedToolOutput !== undefined && (!isPlugin || inOwnNamespaceTool)) {
      finalOutput = res.updatedToolOutput
    }
    if (!res.ok && effectiveDecision === "deny" && (res.error || res.reason)) {
      blockingErrors.push(res.reason ?? res.error!)
    }
  }

  return {
    ...(winningDecision !== undefined ? { decision: winningDecision } : {}),
    ...(winningHook !== undefined ? { decidedByHook: winningHook } : {}),
    ...(winningReason !== undefined ? { reason: winningReason } : {}),
    ...(contexts.length > 0 ? { additionalContext: contexts.join("\n\n") } : {}),
    ...(mergedInput !== undefined ? { updatedInput: mergedInput } : {}),
    ...(finalCommand !== undefined ? { updatedCommand: finalCommand } : {}),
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

export function arbitratePreToolDecision(input: ToolArbitrationInput): ToolArbitrationOutcome {
  const { permissionDecision, safetyAction, worktreeSafe, hookDecision } = input

  if (permissionDecision.behavior === "deny") {
    const preview =
      permissionDecision.reason._tag === "Mode" && permissionDecision.reason.mode === "dontAsk"
        ? "blocked (dontAsk mode)"
        : permissionDecision.reason._tag === "SafetyCheck"
          ? "blocked (safety check)"
          : "blocked (permission rule)"
    const detail =
      permissionDecision.reason._tag === "SafetyCheck"
        ? permissionDecision.reason.check
        : permissionDecision.reason._tag === "Rule"
          ? `${permissionDecision.reason.rule.source} deny rule (${permissionDecision.reason.rule.toolName}${permissionDecision.reason.rule.pattern ? `:${permissionDecision.reason.rule.pattern}` : ""})`
          : permissionDecision.reason._tag === "Mode" && permissionDecision.reason.mode === "dontAsk"
            ? "Blocked in dontAsk mode."
            : "Blocked by active permission policy."
    return { behavior: "deny", reason: permissionDecision.reason, preview, detail }
  }

  if (safetyAction === "block") {
    const detail = input.safetyReason ?? "Blocked by safety decision gate."
    return {
      behavior: "deny",
      reason: PermissionDecisionReason.cases.SafetyCheck.make({
        check: input.safetyReason ?? "safety decision gate"
      }),
      preview: "blocked (decision gate)",
      detail
    }
  }

  if (hookDecision.decision === "deny" || !hookDecision.continue) {
    const hookName = hookDecision.decidedByHook ?? "PreToolUse"
    const detail = hookDecision.reason ?? `Blocked by PreToolUse hook '${hookName}'.`
    return {
      behavior: "deny",
      reason: PermissionDecisionReason.cases.Hook.make({ hookName, detail }),
      preview: "blocked (hook)",
      detail
    }
  }

  if (hookDecision.decision === "defer") {
    const hookName = hookDecision.decidedByHook ?? "PreToolUse"
    const detail = hookDecision.reason ?? `Deferred by PreToolUse hook '${hookName}'.`
    return { behavior: "defer", hookName, detail }
  }

  if (!worktreeSafe) {
    const detail = input.worktreeReason ?? "worktree confinement violation"
    return {
      behavior: "ask",
      reason: PermissionDecisionReason.cases.WorkingDir.make({ path: detail }),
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

  if (permissionDecision.behavior === "ask" && permissionDecision.reason._tag === "SafetyCheck") {
    return {
      behavior: "ask",
      reason: permissionDecision.reason,
      detail: permissionDecision.reason.check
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

  if (hookDecision.decision === "ask") {
    const hookName = hookDecision.decidedByHook ?? "PreToolUse"
    const detail = hookDecision.reason ?? `PreToolUse hook '${hookName}' requested user approval`
    return {
      behavior: "ask",
      reason: PermissionDecisionReason.cases.Hook.make({ hookName, detail }),
      detail
    }
  }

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

  return { behavior: "allow", reason: permissionDecision.reason }
}

// ---------------------------------------------------------------------------
// 5. Pure Dry-Run Preview Helper (`dryRunHooks`) — Zero Side Effects
// ---------------------------------------------------------------------------

export type HookDryRunSkipReason =
  | "event_mismatch"
  | "matcher_mismatch"
  | "if_condition_mismatch"

export interface HookDryRunEntry {
  readonly index: number
  readonly hookName: string
  readonly event: EngineHookEventName
  readonly backend: HookBackendType
  readonly source: HookConfigSource
  readonly matched: boolean
  readonly async: boolean
  readonly wouldBlockOnFailure: boolean
  readonly timeoutMs: number
  readonly matcher?: string | undefined
  readonly skipReason?: HookDryRunSkipReason | undefined
  readonly targetSummary: string
  readonly validationError?: string | undefined
}

export interface HookDryRunReport {
  readonly event: EngineHookEventName
  readonly subject?: string | undefined
  readonly totalHooks: number
  readonly matchedCount: number
  readonly syncMatchedCount: number
  readonly asyncMatchedCount: number
  readonly invalidMatchedCount: number
  readonly entries: ReadonlyArray<HookDryRunEntry>
}

function clampDryRunTimeoutMs(raw: number | undefined, isAgent: boolean): number {
  const def = isAgent ? 30_000 : 15_000
  const max = isAgent ? 180_000 : 120_000
  if (typeof raw !== "number" || !Number.isFinite(raw)) return def
  return Math.max(50, Math.min(max, Math.floor(raw)))
}

function clampDryRunAgentMaxTurns(raw: number | undefined): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return 6
  return Math.max(1, Math.min(20, Math.floor(raw)))
}

function summarizeDryRunHookTarget(hook: AnyHookDefinition): {
  readonly summary: string
  readonly validationError?: string | undefined
} {
  switch (hook.type) {
    case "command": {
      const cmd = hook.command?.trim()
      if (!cmd) {
        return { summary: "(missing command)", validationError: "Missing required 'command' field." }
      }
      return { summary: cmd.length > 72 ? `${cmd.slice(0, 72)}…` : cmd }
    }
    case "http": {
      const rawUrl = hook.url?.trim()
      if (!rawUrl) return { summary: "(missing url)", validationError: "Missing required 'url' field." }
      try {
        const parsed = new URL(rawUrl)
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          return {
            summary: rawUrl,
            validationError: `Unsupported protocol '${parsed.protocol}' (only http/https allowed).`
          }
        }
        return { summary: `${parsed.origin}${parsed.pathname}`.slice(0, 72) }
      } catch {
        return { summary: rawUrl, validationError: `Malformed URL '${rawUrl}'.` }
      }
    }
    case "prompt": {
      const p = hook.prompt?.trim()
      if (!p) return { summary: "(missing prompt)", validationError: "Missing required 'prompt' field." }
      return { summary: p.length > 72 ? `${p.slice(0, 72)}…` : p }
    }
    case "agent": {
      const p = hook.prompt?.trim()
      if (!p) return { summary: "(missing prompt)", validationError: "Missing required 'prompt' field." }
      const turns = clampDryRunAgentMaxTurns(hook.maxTurns)
      const snippet = p.length > 56 ? `${p.slice(0, 56)}…` : p
      return { summary: `[maxTurns=${turns}] ${snippet}` }
    }
  }
}

export function dryRunHooks(
  hooks: ReadonlyArray<AnyHookDefinition>,
  payload: HookEventPayload
): HookDryRunReport {
  const subject = extractSubjectForEvent(payload)
  const entries: Array<HookDryRunEntry> = []
  let matchedCount = 0
  let syncMatchedCount = 0
  let asyncMatchedCount = 0
  let invalidMatchedCount = 0

  for (let i = 0; i < hooks.length; i += 1) {
    const hook = hooks[i]!
    const hookName =
      hook.name && hook.name.trim().length > 0 ? hook.name.trim() : `${hook.event}:${hook.type}#${i + 1}`
    const isAsync = hook.async === true
    const timeoutMs = clampDryRunTimeoutMs(hook.timeoutMs, hook.type === "agent")
    const { summary: targetSummary, validationError } = summarizeDryRunHookTarget(hook)

    let skipReason: HookDryRunSkipReason | undefined
    if (hook.event !== payload.event) {
      skipReason = "event_mismatch"
    } else if (
      hook.matcher !== undefined &&
      hook.matcher.trim().length > 0 &&
      hook.matcher.trim() !== "*" &&
      !matchHookSubject(hook.matcher, subject)
    ) {
      skipReason = "matcher_mismatch"
    } else if (hook.if !== undefined && !matchHookIfCondition(hook.if, payload)) {
      skipReason = "if_condition_mismatch"
    }

    const matched = skipReason === undefined
    if (matched) {
      matchedCount += 1
      if (isAsync) asyncMatchedCount += 1
      else syncMatchedCount += 1
      if (validationError !== undefined) invalidMatchedCount += 1
    }

    entries.push({
      index: i,
      hookName,
      event: hook.event,
      backend: hook.type,
      source: hook.source ?? "session",
      matched,
      async: isAsync,
      wouldBlockOnFailure: hook.onFailure === "block",
      timeoutMs,
      ...(hook.matcher !== undefined ? { matcher: hook.matcher } : {}),
      ...(skipReason !== undefined ? { skipReason } : {}),
      targetSummary,
      ...(validationError !== undefined ? { validationError } : {})
    })
  }

  return {
    event: payload.event,
    ...(subject !== undefined ? { subject } : {}),
    totalHooks: hooks.length,
    matchedCount,
    syncMatchedCount,
    asyncMatchedCount,
    invalidMatchedCount,
    entries
  }
}

export function formatHookDryRunReport(report: HookDryRunReport): string {
  const lines: Array<string> = [
    `Hook dry-run for ${report.event}${report.subject ? ` (subject: ${report.subject})` : ""}: ${report.matchedCount}/${report.totalHooks} matched (${report.syncMatchedCount} sync, ${report.asyncMatchedCount} async)`
  ]
  for (const entry of report.entries) {
    const status = entry.matched
      ? entry.validationError
        ? "MATCH [INVALID]"
        : entry.async
          ? "MATCH [async]"
          : "MATCH [sync]"
      : `SKIP (${entry.skipReason})`
    const detail = entry.validationError ? ` — ${entry.validationError}` : ` — ${entry.targetSummary}`
    lines.push(`  • ${status} ${entry.hookName} [${entry.backend}/${entry.source}]${detail}`)
  }
  return lines.join("\n")
}
