/**
 * Layer 2/3 — Native subagent delegation tool (`agent`) & live SubagentRegistry for Psionic Code.
 *
 * Mirrors Claude Code's `AgentTool` + `CoordinatorTaskPanel` model on top of Effect v4:
 * - Isolated child session with bounded tool rounds, inherited skills, MCP tools, and strict
 *   parent `permissionMode` security floor + `onApprovalRequest` callback bubbling.
 * - Specialized subagent profiles (`explore`, `plan`, `general`, `fork`, `verify`, `past_chat`)
 *   reusing `@openagentsinc/agent/harness/subagentArchetypes.ts` prompts, fork lineage tags,
 *   and cache-exact vs cross-model relay rules.
 * - Opt-in Git worktree isolation (`isolation: "worktree"`) with confinement & setup-script
 *   gates plus automatic cleanup of unchanged worktrees.
 * - Concurrency-safe (`isConcurrencySafe() === true`) so multiple `agent(...)` calls
 *   issued in one parent turn execute concurrently in parallel.
 * - Depth-1 + `FORK_CHILD_LINEAGE_TAG` recursion guards.
 * - Bounded in-memory UI transcript (`MAX_SUBAGENT_MEMORY_ENTRIES = 200`) + durable sidechain
 *   JSONL + `.meta.json` persistence under `<sessionDir>/<sessionId>/subagents/`.
 */
import {
  FORK_CHILD_LINEAGE_TAG,
  FORK_PLACEHOLDER_TOOL_RESULT,
  buildPastChatSubagentSystemPrompt,
  buildVerifySubagentSystemPrompt,
  isForkChildSession
} from "@openagentsinc/agent/harness/subagentArchetypes.ts"
import { wrapToolsForVerifyArchetype } from "@openagentsinc/agent/psionic-engine/SubagentService.ts"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import {
  filterToolsByPolicy,
  isCustomAgentProfileReadOnly,
  type AgentMemoryScope,
  type CustomAgentProfile
} from "../agents/customProfiles.ts"
import { cloudCapabilities } from "#capabilities/cloud"
import { delegatesCapabilities } from "#capabilities/delegates"
import type { SessionDelegationHost } from "../capabilities/delegates.types.ts"
import type { OpenAgentsStoredAuth } from "../auth/openagentsAuth.ts"
import { assertLocalPsionicEndpointUrl } from "../runtime/localInferenceGuard.ts"
import { makeAgentId, type AgentId, type TaskId, type ToolCallId } from "../contracts/ids.ts"
import { assembleToolPool } from "../contracts/tool.ts"
import type { TaskRuntime } from "../runtime/taskRuntime.ts"
import { discoverAllSkills, type DiscoveredSkillEntry } from "../skills/discovery.ts"
import { partitionToolSurface, type ToolSurfaceMode } from "../systemone/toolSurface.ts"
import {
  toWireToolDefinitions,
  type ToolWireDefinition,
  type WorkspaceTool,
  type WorkspaceToolContext,
  type WorkspaceToolOutput
} from "../tools/workspaceTools.ts"
import {
  enforcePermissionFloor,
  toLegacyToolApprovalDecision,
  type AgentPermissionMode,
  type StructuredToolApprovalHandler
} from "./permissions.ts"
import {
  ChatTurnEvent,
  DEFAULT_REASONING_EFFORT,
  GIT_SAFETY_AND_REVERSIBILITY_RULES,
  PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
  ReasoningEffortProfile,
  buildOpenAgentsCloudEndpoint,
  isLocalOnlyModelEndpoint,
  isLocalPsionicMetalEndpoint,
  isSupportedLocalMistral5NanoModel,
  isSupportedLocalModel,
  isSupportedLocalMuseGlimmerModel,
  isSupportedLocalPq4aModel,
  matchCatalogModel,
  optionToEndpoint,
  probeEndpointServerInfo,
  resolveCanonicalLocalPsionicEndpoint,
  resolveKnownCloudModel,
  resolveLocalEndpointSlotLimit,
  seedPsionicPromptPrefix,
  stripSystemPromptDynamicBoundary,
  supportsMaxNewTokensZeroPrefixSeed,
  waitForActiveAgentToolStreamEnd,
  type AvailableModelOption,
  type ChatEndpoint,
  type ChatMessage,
  type ExecutionMode
} from "./provider.ts"
import {
  SubagentLiveSummarizer,
  condensePurposeSummary,
  formatInstantToolActivity,
  selectSubagentSummaryEndpoint
} from "./subagentSummary.ts"
import {
  createSubagentSidechainTranscript,
  resolveSessionsDir,
  type SessionTranscriptWriter,
  type SubagentSidechainTranscript
} from "./transcript.ts"
import {
  createIsolatedWorktree,
  finalizeIsolatedWorktree,
  type IsolatedWorktreeFinalizeResult,
  type IsolatedWorktreeHandle
} from "./worktreeIsolation.ts"

export { FORK_CHILD_LINEAGE_TAG, FORK_PLACEHOLDER_TOOL_RESULT }

export const AGENT_TOOL_NAME = "agent" as const
export const DEFAULT_SUBAGENT_MAX_TURNS = Number.POSITIVE_INFINITY
export const MIN_SUBAGENT_MAX_TURNS = 1
export const MAX_SUBAGENT_MAX_TURNS = Number.POSITIVE_INFINITY
export const MAX_SUBAGENT_MEMORY_ENTRIES = 200
const MAX_SUBAGENT_RESULT_CHARS = 12_000
const MAX_CROSS_MODEL_RELAY_MSG_CHARS = 1_600

export const BUILTIN_SUBAGENT_TYPES = [
  "general",
  "explore",
  "plan",
  "fork",
  "verify",
  "past_chat"
] as const

export const BuiltInSubagentType = Schema.Literals(BUILTIN_SUBAGENT_TYPES)
export type BuiltInSubagentType = typeof BuiltInSubagentType.Type

const BUILTIN_SUBAGENT_TYPE_SET = new Set<string>(BUILTIN_SUBAGENT_TYPES)

export function isBuiltInSubagentType(value: string): value is BuiltInSubagentType {
  return BUILTIN_SUBAGENT_TYPE_SET.has(value)
}

export const SubagentType = Schema.NonEmptyString
export type SubagentType = BuiltInSubagentType | (string & {})

export const SubagentIsolation = Schema.Literals(["worktree"])
export type SubagentIsolation = typeof SubagentIsolation.Type

export type ForkContextMode = "same_model_cache_exact" | "cross_model_relay"

export type SubagentStatus = "running" | "completed" | "failed" | "stopped"

export type SubagentTranscriptEntry =
  | { readonly kind: "prompt"; readonly text: string }
  | {
      readonly kind: "thinking"
      text: string
      startedAt: number
      elapsedMs?: number | undefined
      finalized: boolean
    }
  | {
      readonly kind: "tool"
      readonly id: ToolCallId | string
      readonly name: string
      readonly summary: string
      status: "running" | "ok" | "error"
      preview: string
      durationMs?: number | undefined
    }
  | { readonly kind: "reply"; text: string; streaming: boolean }
  | { readonly kind: "error"; readonly text: string }

export interface SubagentRecord {
  readonly id: AgentId
  taskId?: TaskId | undefined
  readonly subagentType: SubagentType
  readonly description: string
  /** Persistent <= 5-word explanation of why this subagent was created. */
  purposeSummary?: string | undefined
  /** Live one-line summary of what this subagent is currently doing (side-inference + instant tool fallback). */
  activitySummary?: string | undefined
  readonly prompt: string
  readonly model: string
  readonly harness?: string | undefined
  readonly billingSource?: string | undefined
  estimatedUsd?: number | undefined
  externalSessionId?: string | undefined
  quotaNotice?: string | undefined
  readonly reasoningEffort?: ReasoningEffortProfile | undefined
  readonly permissionMode?: AgentPermissionMode | undefined
  readonly forkMode?: ForkContextMode | undefined
  readonly startTime: number
  lastActivityAt?: number | undefined
  readonly dispatchSequence?: number | undefined
  endTime?: number | undefined
  status: SubagentStatus
  progressSummary: string
  toolCount: number
  tokenCount: number
  dismissed: boolean
  readonly entries: Array<SubagentTranscriptEntry>
  droppedEntriesCount?: number | undefined
  sidechainTranscriptPath?: string | undefined
  sidechainMetaPath?: string | undefined
  worktreePath?: string | undefined
  worktreeRemoved?: boolean | undefined
  abortController: AbortController
  onStop?: (() => void) | undefined
  readonly session: SubagentSessionLike
  /** Resolved endpoint targeted by this subagent (used for single-slot local serialization). */
  readonly endpoint?: ChatEndpoint | undefined
  /** Resolved endpoint for asynchronous side-inference progress summaries. */
  readonly summaryEndpoint?: ChatEndpoint | undefined
  readonly summarySingleSlot?: boolean | undefined
}

export function appendBoundedSubagentEntry(
  entries: Array<SubagentTranscriptEntry>,
  entry: SubagentTranscriptEntry,
  maxEntries: number = MAX_SUBAGENT_MEMORY_ENTRIES
): number {
  const cap = Math.max(1, Math.floor(maxEntries))
  entries.push(entry)
  if (entries.length <= cap) return 0
  const overflow = entries.length - cap
  const dropStart = entries[0]?.kind === "prompt" && cap > 1 ? 1 : 0
  entries.splice(dropStart, overflow)
  return overflow
}

export class SubagentRegistry {
  private readonly records = new Map<AgentId, SubagentRecord>()
  private readonly listeners = new Set<() => void>()

  register(record: SubagentRecord): void {
    this.records.set(record.id, record)
    this.notify()
  }

  get(id: AgentId | string): SubagentRecord | undefined {
    const trimmed = id.trim()
    if (trimmed.length === 0) return undefined
    return this.records.get(makeAgentId(trimmed))
  }

  listVisible(): ReadonlyArray<SubagentRecord> {
    return [...this.records.values()]
      .filter((record) => !record.dismissed)
      .sort(
        (a, b) =>
          a.startTime - b.startTime ||
          (a.dispatchSequence ?? Number.MAX_SAFE_INTEGER) -
            (b.dispatchSequence ?? Number.MAX_SAFE_INTEGER)
      )
  }

  listAll(): ReadonlyArray<SubagentRecord> {
    return [...this.records.values()].sort(
      (a, b) =>
        a.startTime - b.startTime ||
        (a.dispatchSequence ?? Number.MAX_SAFE_INTEGER) -
          (b.dispatchSequence ?? Number.MAX_SAFE_INTEGER)
    )
  }

  hasRunning(): boolean {
    for (const record of this.records.values()) {
      if (!record.dismissed && record.status === "running") {
        return true
      }
    }
    return false
  }

  stopOrDismiss(id: AgentId | string): "stopped" | "dismissed" | "missing" {
    const record = this.get(id)
    if (!record) return "missing"
    if (record.status === "running") {
      record.status = "stopped"
      record.endTime = Date.now()
      record.activitySummary = undefined
      record.progressSummary = "Stopped"
      record.abortController.abort()
      const onStop = record.onStop
      record.onStop = undefined
      try {
        onStop?.()
      } catch {
        // Ignore cleanup callback failures after aborting the subagent
      }
      this.notify()
      return "stopped"
    }
    record.dismissed = true
    this.notify()
    return "dismissed"
  }

  clearAll(): void {
    for (const record of this.records.values()) {
      if (record.status === "running") {
        record.abortController.abort()
      }
    }
    this.records.clear()
    this.notify()
  }

  resetAbort(record: SubagentRecord): AbortController {
    const controller = new AbortController()
    record.abortController = controller
    return controller
  }

  createRecord(
    input: Omit<
      SubagentRecord,
      "id" | "abortController" | "dismissed" | "entries" | "toolCount" | "tokenCount"
    > & { readonly id: AgentId | string }
  ): SubagentRecord {
    const record: SubagentRecord = {
      ...input,
      id: makeAgentId(input.id),
      lastActivityAt: input.lastActivityAt ?? input.startTime,
      purposeSummary: input.purposeSummary ?? condensePurposeSummary(input.description, input.prompt),
      toolCount: 0,
      tokenCount: 0,
      dismissed: false,
      entries: [],
      abortController: new AbortController()
    }
    this.register(record)
    return record
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  notify(): void {
    for (const listener of this.listeners) {
      listener()
    }
  }
}

const SubagentReasoningEffortArg = Schema.Literals([
  "off",
  "low",
  "medium",
  "high",
  "xhigh",
  "auto",
  "inherit"
])
export type SubagentReasoningEffortArg = typeof SubagentReasoningEffortArg.Type

const AgentToolArgsSchema = Schema.Struct({
  description: Schema.NonEmptyString,
  prompt: Schema.NonEmptyString,
  subagent_type: Schema.optionalKey(SubagentType),
  model: Schema.optionalKey(Schema.String),
  reasoning_effort: Schema.optionalKey(SubagentReasoningEffortArg),
  max_turns: Schema.optionalKey(Schema.Number),
  isolation: Schema.optionalKey(SubagentIsolation),
  fork_turns: Schema.optionalKey(Schema.Number),
  run_in_background: Schema.optionalKey(Schema.Boolean),
  harness: Schema.optionalKey(Schema.String),
  tier: Schema.optionalKey(Schema.Literals(["easy", "standard", "escalate"])),
  resume: Schema.optionalKey(Schema.String)
})
export type AgentToolArgs = typeof AgentToolArgsSchema.Type

const AgentToolArgsJson = Schema.fromJsonString(AgentToolArgsSchema)

const AgentSummaryArgsJson = Schema.fromJsonString(
  Schema.Struct({
    description: Schema.optionalKey(Schema.String),
    subagent_type: Schema.optionalKey(Schema.String),
    prompt: Schema.optionalKey(Schema.String),
    isolation: Schema.optionalKey(Schema.String)
  })
)

export interface PsionicParentForkSnapshot {
  readonly provider: string
  readonly model: string
  readonly baseUrl: string
  readonly systemPrompt: string
  readonly messages: ReadonlyArray<ChatMessage>
}

export interface BuiltPsionicForkContext {
  readonly mode: ForkContextMode
  readonly systemPrompt?: string | undefined
  readonly initialHistory: ReadonlyArray<ChatMessage>
  readonly childPrompt: string
}

export interface SubagentRuntimeHooks {
  readonly signal?: AbortSignal | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly onProgress?: ((detail: string) => void) | undefined
  readonly onApprovalRequest?: StructuredToolApprovalHandler | undefined
  readonly parentForkSnapshot?: PsionicParentForkSnapshot | undefined
  readonly allowedToolsOverride?: ReadonlyArray<string> | undefined
}

export type SubagentExecuteHooks = SubagentRuntimeHooks

export interface SubagentSessionFactoryInput {
  readonly endpoint: ChatEndpoint
  readonly systemPrompt: string
  readonly catalog: ReadonlyArray<AvailableModelOption>
  readonly mode: ExecutionMode
  readonly reasoningEffort: ReasoningEffortProfile
  readonly permissionMode: AgentPermissionMode
  readonly tools: ReadonlyArray<WorkspaceTool>
  readonly skills?: ReadonlyArray<DiscoveredSkillEntry> | undefined
  readonly initialHistory?: ReadonlyArray<ChatMessage> | undefined
  readonly transcript?: SessionTranscriptWriter | undefined
  readonly worktreeRoot?: string | undefined
  readonly subagentType?: SubagentType | undefined
  readonly allowedToolsPolicy?: ReadonlyArray<string> | undefined
  readonly disallowedToolsPolicy?: ReadonlyArray<string> | undefined
  readonly memoryScope?: AgentMemoryScope | undefined
  readonly cwd: string
  readonly maxToolRounds: number
  readonly depth: number
}

export interface SubagentSessionLike {
  streamTurn(
    userPrompt: string,
    options?: {
      readonly signal?: AbortSignal | undefined
      readonly fetchImpl?: typeof fetch | undefined
      readonly onApprovalRequest?: StructuredToolApprovalHandler | undefined
    }
  ): Stream.Stream<ChatTurnEvent, { readonly message: string }>
}

export interface SubagentToolDeps {
  readonly getEndpoint: () => ChatEndpoint
  readonly getCatalog: () => ReadonlyArray<AvailableModelOption>
  readonly getMode: () => ExecutionMode
  readonly getCloudAuth?: (() => OpenAgentsStoredAuth | undefined) | undefined
  readonly getDefaultSubagentModel?: (() => string | undefined) | undefined
  readonly getParentReasoningEffort?: (() => ReasoningEffortProfile) | undefined
  readonly getDefaultSubagentEffort?: (() => ReasoningEffortProfile | undefined) | undefined
  readonly getBaseTools: () => ReadonlyArray<WorkspaceTool>
  readonly getDynamicTools?: (() => ReadonlyArray<WorkspaceTool>) | undefined
  readonly getSkills?: (() => ReadonlyArray<DiscoveredSkillEntry>) | undefined
  readonly getCustomAgentProfiles?: (() => ReadonlyArray<CustomAgentProfile>) | undefined
  readonly getPermissionMode?: (() => AgentPermissionMode) | undefined
  readonly getParentTranscript?: (() => SessionTranscriptWriter | undefined) | undefined
  readonly getParentForkSnapshot?: (() => PsionicParentForkSnapshot) | undefined
  readonly getHomeDir?: (() => string | undefined) | undefined
  readonly getCwd: () => string
  readonly getDepth: () => number
  readonly getEvidenceBriefing?: (() => string | undefined) | undefined
  readonly registry?: SubagentRegistry | undefined
  readonly taskRuntime?: TaskRuntime | undefined
  readonly delegationHost?: SessionDelegationHost | undefined
  readonly onSubagentStart?:
    | ((info: {
        readonly subagentId: AgentId
        readonly subagentType: SubagentType
        readonly description: string
        readonly model: string
        readonly permissionMode: AgentPermissionMode
        readonly cwd?: string | undefined
        readonly sidechainPath?: string | undefined
      }) => Effect.Effect<void>)
    | undefined
  readonly onSubagentStop?:
    | ((info: {
        readonly subagentId: AgentId
        readonly subagentType: SubagentType
        readonly status: string
        readonly ok: boolean
        readonly durationMs: number
        readonly toolCount: number
        readonly tokenCount: number
        readonly cwd?: string | undefined
        readonly sidechainPath?: string | undefined
        readonly error?: string | undefined
      }) => Effect.Effect<void>)
    | undefined
  readonly wrapApprovalHandler?:
    | ((info: {
        readonly workerId: AgentId
        readonly workerName: string
        readonly leaderHandler?: StructuredToolApprovalHandler | undefined
        readonly signal?: AbortSignal | undefined
      }) => StructuredToolApprovalHandler | undefined)
    | undefined
  readonly createChildSession: (input: SubagentSessionFactoryInput) => SubagentSessionLike
}

export interface SubagentWorkspaceTool extends WorkspaceTool {
  readonly executeWithHooks: (
    rawArgs: string,
    context: WorkspaceToolContext,
    hooks?: SubagentRuntimeHooks
  ) => Effect.Effect<WorkspaceToolOutput>
}

export function selectSubagentTools(
  allTools: ReadonlyArray<WorkspaceTool>,
  subagentType: SubagentType,
  dynamicTools: ReadonlyArray<WorkspaceTool> = [],
  options: {
    readonly customProfile?: CustomAgentProfile | undefined
    readonly allowedToolsOverride?: ReadonlyArray<string> | undefined
  } = {}
): ReadonlyArray<WorkspaceTool> {
  const seen = new Set<string>()
  const combined: Array<WorkspaceTool> = []
  for (const tool of [...allTools, ...dynamicTools]) {
    if (tool.name === AGENT_TOOL_NAME || seen.has(tool.name)) continue
    seen.add(tool.name)
    combined.push(tool)
  }

  let filtered: ReadonlyArray<WorkspaceTool>
  if (options.customProfile) {
    filtered = filterToolsByPolicy(combined, {
      allowedTools: options.customProfile.allowedTools,
      disallowedTools: options.customProfile.disallowedTools,
      mcpServers: options.customProfile.mcpServers
    })
  } else if (isBuiltInSubagentType(subagentType)) {
    filtered = Match.value(subagentType).pipe(
      Match.when("general", () => combined),
      Match.when("fork", () => combined),
      Match.when("verify", () => wrapToolsForVerifyArchetype(combined)),
      Match.when("explore", () => combined.filter((tool) => tool.readOnly)),
      Match.when("plan", () => combined.filter((tool) => tool.readOnly)),
      Match.when("past_chat", () => combined.filter((tool) => tool.readOnly)),
      Match.exhaustive
    )
  } else {
    filtered = combined
  }

  if (options.allowedToolsOverride && options.allowedToolsOverride.length > 0) {
    filtered = filterToolsByPolicy(filtered, {
      allowedTools: options.allowedToolsOverride
    })
  }

  return assembleToolPool(filtered)
}

function cloneChatMessage(msg: ChatMessage): ChatMessage {
  return {
    ...msg,
    ...(msg.toolCalls ? { toolCalls: msg.toolCalls.map((tc) => ({ ...tc })) } : {})
  }
}

function shrinkRelayText(text: string, maxChars: number = MAX_CROSS_MODEL_RELAY_MSG_CHARS): string {
  const trimmed = text.trim()
  if (trimmed.length <= maxChars) return trimmed
  const head = Math.floor(maxChars * 0.65)
  const tail = Math.max(0, maxChars - head - 24)
  return `${trimmed.slice(0, head)}\n…[truncated]…\n${trimmed.slice(trimmed.length - tail)}`
}

function summarizeChatMessageForCrossModelRelay(msg: ChatMessage): string | undefined {
  // Strip foreign thought signatures & reasoning blobs completely when relaying across models.
  const parts: Array<string> = []
  if (msg.content.trim().length > 0) {
    parts.push(shrinkRelayText(msg.content))
  }
  if (msg.toolCalls && msg.toolCalls.length > 0) {
    for (const tc of msg.toolCalls) {
      parts.push(`[tool-call ${tc.name}(${tc.arguments.slice(0, 200)})]`)
    }
  }
  if (msg.role === "tool") {
    const label = msg.toolName ?? "tool"
    const body = shrinkRelayText(msg.content, 600)
    return `<relayed role="tool" tool="${label}">\n${body}\n</relayed>`
  }
  const joined = parts.join("\n").trim()
  if (joined.length === 0) return undefined
  return `<relayed role="${msg.role}">\n${joined}\n</relayed>`
}

/**
 * Constructs either a KV-cache-exact same-model fork or a sanitized cross-model relay
 * for `subagent_type: "fork"`:
 * - `same_model_cache_exact`: preserves the parent's byte-identical rendered `systemPrompt`,
 *   clones parent conversation messages (with deterministic `FORK_PLACEHOLDER_TOOL_RESULT`
 *   tool results for any trailing pending parent tool calls), and appends `FORK_CHILD_LINEAGE_TAG`
 *   + `<fork_directive>` in the child's final user message.
 * - `cross_model_relay`: strips all foreign thought signatures / reasoning blobs and relays
 *   parent context inside `<parent_conversation>` with `FORK_CHILD_LINEAGE_TAG`.
 */
export function buildPsionicForkContext(options: {
  readonly parentSnapshot: PsionicParentForkSnapshot
  readonly childEndpoint: ChatEndpoint
  readonly childDirectivePrompt: string
  readonly forkTurns?: number | undefined
  readonly worktreeNotice?: string | undefined
}): BuiltPsionicForkContext {
  const sameModel =
    options.parentSnapshot.provider.trim().toLowerCase() ===
      options.childEndpoint.provider.trim().toLowerCase() &&
    options.parentSnapshot.model.trim().toLowerCase() ===
      options.childEndpoint.model.trim().toLowerCase()

  const rawMsgs = options.parentSnapshot.messages
  const turnCap =
    typeof options.forkTurns === "number" &&
    Number.isFinite(options.forkTurns) &&
    options.forkTurns > 0
      ? Math.max(1, Math.floor(options.forkTurns))
      : rawMsgs.length

  let selectedMsgs: Array<ChatMessage>
  if (rawMsgs.length <= turnCap + 1) {
    selectedMsgs = rawMsgs.map(cloneChatMessage)
  } else {
    const tailStart = Math.max(1, rawMsgs.length - turnCap)
    const first = rawMsgs[0]
    selectedMsgs = [
      ...(first ? [cloneChatMessage(first)] : []),
      ...rawMsgs.slice(tailStart).map(cloneChatMessage)
    ]
  }

  // Drop orphaned leading `role === "tool"` entries if slicing split an assistant/tool pair.
  while (selectedMsgs.length > 1 && selectedMsgs[1]?.role === "tool") {
    selectedMsgs.splice(1, 1)
  }

  if (sameModel) {
    // Normalize trailing pending parent tool calls with deterministic placeholder tool results
    // so every parallel fork sibling shares a 100% byte-identical prefix up to `<fork_directive>`.
    const lastMsg = selectedMsgs[selectedMsgs.length - 1]
    if (lastMsg && lastMsg.role === "assistant" && lastMsg.toolCalls && lastMsg.toolCalls.length > 0) {
      for (const tc of lastMsg.toolCalls) {
        selectedMsgs.push({
          role: "tool",
          toolCallId: tc.id,
          toolName: tc.name,
          content: FORK_PLACEHOLDER_TOOL_RESULT
        })
      }
    }

    const promptLines = [
      "You are a subagent spawned by another session.",
      FORK_CHILD_LINEAGE_TAG,
      ...(options.worktreeNotice ? [options.worktreeNotice] : []),
      "<fork_directive>",
      options.childDirectivePrompt.trim(),
      "</fork_directive>"
    ]

    return {
      mode: "same_model_cache_exact",
      systemPrompt: options.parentSnapshot.systemPrompt,
      initialHistory: selectedMsgs,
      childPrompt: promptLines.join("\n")
    }
  }

  const relayedBlocks: Array<string> = []
  for (const msg of selectedMsgs) {
    const summarized = summarizeChatMessageForCrossModelRelay(msg)
    if (summarized) {
      relayedBlocks.push(summarized)
    }
  }

  const relayLines = [
    "You are a subagent spawned by another session.",
    FORK_CHILD_LINEAGE_TAG,
    ...(options.worktreeNotice ? [options.worktreeNotice] : []),
    "<parent_conversation>",
    ...relayedBlocks,
    "</parent_conversation>",
    "<fork_directive>",
    options.childDirectivePrompt.trim(),
    "</fork_directive>"
  ]

  return {
    mode: "cross_model_relay",
    initialHistory: [],
    childPrompt: relayLines.join("\n")
  }
}

export function buildSubagentSystemPrompt(options: {
  readonly subagentType: SubagentType
  readonly customProfile?: CustomAgentProfile | undefined
  readonly description: string
  readonly cwd: string
  readonly endpoint: ChatEndpoint
  readonly mode: ExecutionMode
  readonly reasoningEffort?: ReasoningEffortProfile | undefined
  readonly tools: ReadonlyArray<WorkspaceTool>
  readonly evidenceBriefing?: string | undefined
  readonly sessionsDir?: string | undefined
  readonly worktreeNotice?: string | undefined
  readonly includeAssignedTask?: boolean | undefined
}): string {
  const roleDirective = options.customProfile
    ? options.customProfile.systemPrompt
    : isBuiltInSubagentType(options.subagentType)
      ? Match.value(options.subagentType).pipe(
          Match.when(
            "explore",
            () =>
              "You are a read-only Explore subagent spawned by Psionic Code. Thoroughly inspect files, search code, and return exact file paths, line numbers, symbols, and concise evidence. Do not attempt to modify files."
          ),
          Match.when(
            "plan",
            () =>
              "You are a read-only Plan subagent spawned by Psionic Code. Inspect the codebase carefully and return a concrete, step-by-step engineering plan naming exact files, interfaces, invariants, and verification commands."
          ),
          Match.when(
            "general",
            () =>
              "You are a General-Purpose worker subagent spawned by Psionic Code. Execute the assigned task autonomously using your read/write/shell tools, verify your changes, and return a concise summary of exact files touched and checks run."
          ),
          Match.when(
            "verify",
            () =>
              `${buildVerifySubagentSystemPrompt({ cwd: options.cwd })}\n- Use \`bash\` for shell verification commands.`
          ),
          Match.when("past_chat", () =>
            buildPastChatSubagentSystemPrompt({
              projectsDir: options.sessionsDir ?? resolveSessionsDir()
            })
          ),
          Match.when(
            "fork",
            () =>
              "You are a Forked subagent spawned by Psionic Code with relayed parent context. Follow the `<fork_directive>` autonomously using your workspace tools and return a concise, verified report."
          ),
          Match.exhaustive
        )
      : `You are the '${options.subagentType}' specialized subagent spawned by Psionic Code.`

  const toolNames = options.tools.map((t) => t.name).join(", ")
  const isReadOnlySubagent =
    options.customProfile !== undefined
      ? isCustomAgentProfileReadOnly(options.customProfile)
      : options.subagentType === "explore" ||
        options.subagentType === "plan" ||
        options.subagentType === "past_chat"
  const hasWriteOrShellTool = options.tools.some(
    (t) => t.name === "bash" || t.name === "write" || t.name === "edit" || t.readOnly === false
  )
  const includeGitSafetyRules = !isReadOnlySubagent || hasWriteOrShellTool
  const lines = [
    roleDirective,
    `Available tools: ${toolNames.length > 0 ? toolNames : "(none)"}.`,
    ...(includeGitSafetyRules ? [GIT_SAFETY_AND_REVERSIBILITY_RULES] : []),
    "You cannot spawn further subagents. Complete your assigned brief directly and return a clear, self-contained final report for the parent agent.",
    PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
    ...(options.includeAssignedTask !== false ? [`Assigned task: ${options.description}`] : []),
    `Workspace root: ${options.cwd}`,
    `Active model: ${options.endpoint.model}`,
    `Provider: ${options.endpoint.provider} (mode: ${options.mode})`,
    `Reasoning effort: ${options.reasoningEffort ?? DEFAULT_REASONING_EFFORT}`
  ]
  if (options.customProfile?.memoryScope) {
    lines.push(`Memory scope: ${options.customProfile.memoryScope}`)
  }
  if (options.worktreeNotice && options.worktreeNotice.trim().length > 0) {
    lines.push(options.worktreeNotice.trim())
  }
  if (options.evidenceBriefing && options.evidenceBriefing.trim().length > 0) {
    lines.push(
      `<parent_evidence_briefing>\n${options.evidenceBriefing.trim().slice(0, 1_800)}\n</parent_evidence_briefing>`
    )
  }
  return lines.join("\n")
}

export function resolveSubagentReasoningEffort(
  requestedEffort: SubagentReasoningEffortArg | undefined,
  parentEffort: ReasoningEffortProfile = DEFAULT_REASONING_EFFORT,
  defaultSubagentEffort?: ReasoningEffortProfile
): ReasoningEffortProfile {
  if (requestedEffort === "inherit") {
    return parentEffort
  }
  if (requestedEffort !== undefined) {
    return requestedEffort
  }
  return defaultSubagentEffort ?? parentEffort
}

export interface ResolveSubagentEndpointOptions {
  readonly defaultSubagentModel?: string | undefined
  readonly cloudAuth?: OpenAgentsStoredAuth | undefined
  readonly mode?: ExecutionMode | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
}

const LOCAL_SUBAGENT_PROVIDERS = new Set([
  "psionic",
  "psionic-local",
  "local",
  "ollama",
  "lmstudio",
  "llama-cpp",
  "mlx"
])

export function isLocalSubagentEndpoint(
  endpoint: Pick<ChatEndpoint, "provider" | "model"> & {
    readonly baseUrl?: string | undefined
    readonly status?: AvailableModelOption["status"] | undefined
  }
): boolean {
  if (endpoint.status === "cloud") return false
  const providerLower = endpoint.provider.trim().toLowerCase()
  if (providerLower === "openagents" || providerLower === "psionic-cloud") {
    return false
  }
  if (
    isLocalOnlyModelEndpoint(endpoint) ||
    isSupportedLocalModel(endpoint.model) ||
    LOCAL_SUBAGENT_PROVIDERS.has(providerLower) ||
    providerLower.startsWith("psionic-")
  ) {
    return true
  }
  return false
}

export function canonicalLocalModelKey(modelId: string): string {
  const trimmed = modelId.trim()
  if (isSupportedLocalPq4aModel(trimmed)) return "local/pq4a"
  if (isSupportedLocalMistral5NanoModel(trimmed)) return "local/mistral-5-nano"
  if (isSupportedLocalMuseGlimmerModel(trimmed)) return "local/muse-glimmer-1.5"
  return trimmed.toLowerCase()
}

export function isSameLocalSubagentModel(
  requestedModel: string,
  parentEndpoint: Pick<ChatEndpoint, "provider" | "model">,
  matched?: Pick<AvailableModelOption, "id" | "provider">
): boolean {
  const trimmed = requestedModel.trim()
  if (trimmed.length === 0 || trimmed.toLowerCase() === "inherit") return true
  const parentKey = canonicalLocalModelKey(parentEndpoint.model)
  if (canonicalLocalModelKey(trimmed) === parentKey) return true
  if (matched && canonicalLocalModelKey(matched.id) === parentKey) return true
  const canonical = resolveCanonicalLocalPsionicEndpoint(trimmed)
  if (canonical && canonicalLocalModelKey(canonical.model) === parentKey) return true
  return false
}

export function formatLocalCrossModelDelegationError(
  parentModel: string,
  requestedModel: string
): string {
  return (
    `Local model '${parentModel}' cannot delegate subagents to a different local model '${requestedModel}' ` +
    `(only one local model is kept in memory). Omit 'model' or pass 'inherit' to use '${parentModel}'.`
  )
}

export function resolveSubagentEndpoint(
  requestedModel: string | undefined,
  parentEndpoint: ChatEndpoint,
  catalog: ReadonlyArray<AvailableModelOption>,
  options: ResolveSubagentEndpointOptions = {}
):
  | { readonly ok: true; readonly endpoint: ChatEndpoint }
  | { readonly ok: false; readonly error: string } {
  const explicitTrimmed = requestedModel?.trim()
  if (explicitTrimmed?.toLowerCase() === "inherit") {
    return { ok: true, endpoint: parentEndpoint }
  }
  const defaultTrimmed = options.defaultSubagentModel?.trim()
  const trimmed =
    explicitTrimmed && explicitTrimmed.length > 0
      ? explicitTrimmed
      : defaultTrimmed && defaultTrimmed.length > 0 && defaultTrimmed.toLowerCase() !== "inherit"
        ? defaultTrimmed
        : undefined
  if (!trimmed) {
    return { ok: true, endpoint: parentEndpoint }
  }
  const parentIsLocal = isLocalSubagentEndpoint(parentEndpoint)
  const matched = matchCatalogModel(catalog, trimmed)
  if (matched) {
    if (parentIsLocal) {
      if (isSameLocalSubagentModel(trimmed, parentEndpoint, matched)) {
        return { ok: true, endpoint: parentEndpoint }
      }
      if (isLocalSubagentEndpoint({ provider: matched.provider, model: matched.id, status: matched.status })) {
        return {
          ok: false,
          error: formatLocalCrossModelDelegationError(parentEndpoint.model, matched.id)
        }
      }
    }
    if (matched.status === "local-installed" || matched.status === "not-installed") {
      return {
        ok: false,
        error:
          matched.status === "not-installed"
            ? `Model '${matched.id}' is not installed on disk yet. Run /models to download it first, or omit 'model' to inherit ${parentEndpoint.model}.`
            : `Model '${matched.id}' is installed locally but not currently running. Switch to it first with /model ${matched.id}, or omit 'model' to inherit ${parentEndpoint.model}.`
      }
    }
    const resolved = optionToEndpoint(matched)
    if (!cloudCapabilities.cloudEnabled) {
      try {
        assertLocalPsionicEndpointUrl(resolved.baseUrl, { context: "subagent" })
      } catch {
        return { ok: true, endpoint: parentEndpoint }
      }
    }
    return { ok: true, endpoint: resolved }
  }
  const knownCloud = resolveKnownCloudModel(trimmed)
  if (knownCloud) {
    if (!cloudCapabilities.cloudEnabled) {
      // Stale cloud preference (e.g. `subagentModel: "neon"` from v0.1.x) falls back
      // cleanly to inheriting the active local Psionic parent endpoint.
      if (!explicitTrimmed) {
        return { ok: true, endpoint: parentEndpoint }
      }
      return {
        ok: false,
        error: `Model '${knownCloud.id}' is a cloud model and is not available in Psionic Code v0.2 (local Psionic build). Omit 'model' or pass 'inherit' to use ${parentEndpoint.model}.`
      }
    }
    if (options.cloudAuth && options.mode !== "local") {
      return {
        ok: true,
        endpoint: buildOpenAgentsCloudEndpoint(options.cloudAuth, knownCloud.id, options.env)
      }
    }
    return {
      ok: false,
      error:
        options.mode === "local"
          ? `Subagent model '${knownCloud.id}' (${knownCloud.label}) is an OpenAgents Cloud model and unavailable in --local mode. Switch mode with /mode auto or /mode cloud.`
          : `Subagent model '${knownCloud.id}' (${knownCloud.label}) requires OpenAgents Cloud login. Run /login (or \`psi login\`) to use Helium, Neon, or Carbon via OpenAgents Cloud.`
    }
  }
  if (parentIsLocal) {
    if (isSameLocalSubagentModel(trimmed, parentEndpoint)) {
      return { ok: true, endpoint: parentEndpoint }
    }
    return {
      ok: false,
      error: formatLocalCrossModelDelegationError(parentEndpoint.model, trimmed)
    }
  }
  if (trimmed === parentEndpoint.model) {
    return { ok: true, endpoint: parentEndpoint }
  }
  return {
    ok: true,
    endpoint: {
      ...parentEndpoint,
      model: trimmed
    }
  }
}

function clampMaxTurns(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) {
    return DEFAULT_SUBAGENT_MAX_TURNS
  }
  return Math.max(MIN_SUBAGENT_MAX_TURNS, Math.round(value))
}

function formatToolCount(count: number): string {
  return count === 1 ? "1 tool" : `${count} tools`
}

export function formatSubagentSummary(raw: string): string {
  const decoded = Schema.decodeOption(AgentSummaryArgsJson)(raw.trim() || "{}")
  if (Option.isNone(decoded)) return ""
  const type = decoded.value.subagent_type?.trim()
  const desc = decoded.value.description?.trim() ?? decoded.value.prompt?.trim().slice(0, 48) ?? ""
  const wtSuffix = decoded.value.isolation === "worktree" ? " [worktree]" : ""
  if (type && desc.length > 0) {
    return `${type}: ${desc}${wtSuffix}`
  }
  if (desc.length > 0) {
    return `${desc}${wtSuffix}`
  }
  return `${type ?? ""}${wtSuffix}`
}

function createChildAbortController(): AbortController {
  return new AbortController()
}

export function normalizeEndpointSlotKey(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "")
  try {
    const parsed = new URL(trimmed)
    const host = parsed.hostname.toLowerCase()
    const normalizedHost =
      host === "localhost" || host === "::1" || host === "[::1]" ? "127.0.0.1" : host
    const port = parsed.port ? `:${parsed.port}` : ""
    const pathname = parsed.pathname.replace(/\/+$/, "").toLowerCase()
    return `${parsed.protocol.toLowerCase()}//${normalizedHost}${port}${pathname}`
  } catch {
    return trimmed.toLowerCase()
  }
}

interface EndpointSlotWaiter {
  readonly signal: AbortSignal | undefined
  readonly onAbort: () => void
  readonly onAcquired: (release: (() => void) | undefined) => void
  settled: boolean
}

interface EndpointSlotBucket {
  inUse: number
  capacity: number
  readonly queue: Array<EndpointSlotWaiter>
}

/**
 * Per-baseUrl async concurrency gate for local Psionic Qwen4/PQ4A servers (`--max-slots 1`).
 *
 * Serializes concurrent foreground & background subagents sharing the same single-slot local
 * `baseUrl` so they run to completion with hot KV cache instead of ping-ponging round-by-round,
 * while letting subagents targeting different endpoints or multi-slot servers run in parallel.
 * Supports clean abort cancellation while queued without leaking permits or deadlocking (#14784).
 */
export class LocalEndpointSlotGate {
  private readonly buckets = new Map<string, EndpointSlotBucket>()

  wouldQueue(baseUrl: string, capacity: number): boolean {
    const key = normalizeEndpointSlotKey(baseUrl)
    const bucket = this.buckets.get(key)
    if (!bucket) return false
    const effectiveCap = Math.max(1, Math.floor(capacity))
    return bucket.inUse >= effectiveCap || bucket.queue.length > 0
  }

  getBucketStats(baseUrl: string): { readonly inUse: number; readonly queued: number } {
    const bucket = this.buckets.get(normalizeEndpointSlotKey(baseUrl))
    return {
      inUse: bucket?.inUse ?? 0,
      queued: bucket?.queue.length ?? 0
    }
  }

  acquireWithCallback(
    baseUrl: string,
    capacity: number,
    signal: AbortSignal | undefined,
    onAcquired: (release: (() => void) | undefined) => void
  ): () => void {
    if (signal?.aborted) {
      onAcquired(undefined)
      return () => {}
    }

    const key = normalizeEndpointSlotKey(baseUrl)
    const effectiveCap = Math.max(1, Math.floor(capacity))
    let bucket = this.buckets.get(key)
    if (!bucket) {
      bucket = { inUse: 0, capacity: effectiveCap, queue: [] }
      this.buckets.set(key, bucket)
    } else {
      bucket.capacity = effectiveCap
    }

    if (bucket.inUse < bucket.capacity && bucket.queue.length === 0) {
      bucket.inUse += 1
      onAcquired(this.makeRelease(key, bucket))
      return () => {}
    }

    const targetBucket = bucket
    const waiter: EndpointSlotWaiter = {
      signal,
      onAbort: () => {
        if (waiter.settled) return
        waiter.settled = true
        const idx = targetBucket.queue.indexOf(waiter)
        if (idx >= 0) {
          targetBucket.queue.splice(idx, 1)
        }
        if (targetBucket.inUse === 0 && targetBucket.queue.length === 0) {
          this.buckets.delete(key)
        }
        onAcquired(undefined)
      },
      onAcquired,
      settled: false
    }

    if (signal) {
      signal.addEventListener("abort", waiter.onAbort, { once: true })
    }
    targetBucket.queue.push(waiter)

    return () => {
      if (waiter.settled) return
      waiter.settled = true
      const idx = targetBucket.queue.indexOf(waiter)
      if (idx >= 0) {
        targetBucket.queue.splice(idx, 1)
      }
      if (signal) {
        signal.removeEventListener("abort", waiter.onAbort)
      }
      if (targetBucket.inUse === 0 && targetBucket.queue.length === 0) {
        this.buckets.delete(key)
      }
    }
  }

  acquire(
    baseUrl: string,
    capacity: number,
    signal?: AbortSignal
  ): Promise<(() => void) | undefined> {
    return new Promise<(() => void) | undefined>((resolve) => {
      this.acquireWithCallback(baseUrl, capacity, signal, resolve)
    })
  }

  private makeRelease(key: string, bucket: EndpointSlotBucket): () => void {
    let released = false
    return () => {
      if (released) return
      released = true
      bucket.inUse = Math.max(0, bucket.inUse - 1)
      while (bucket.inUse < bucket.capacity && bucket.queue.length > 0) {
        const next = bucket.queue.shift()!
        if (next.settled) continue
        if (next.signal) {
          next.signal.removeEventListener("abort", next.onAbort)
        }
        if (next.signal?.aborted) {
          next.settled = true
          next.onAcquired(undefined)
          continue
        }
        next.settled = true
        bucket.inUse += 1
        next.onAcquired(this.makeRelease(key, bucket))
      }
      if (bucket.inUse === 0 && bucket.queue.length === 0) {
        this.buckets.delete(key)
      }
    }
  }
}

export const localEndpointSlotGate = new LocalEndpointSlotGate()

function acquireLocalEndpointSlotEffect(
  baseUrl: string,
  capacity: number,
  signal: AbortSignal
): Effect.Effect<(() => void) | undefined> {
  return Effect.callback<(() => void) | undefined>((resume) => {
    const cancelWait = localEndpointSlotGate.acquireWithCallback(
      baseUrl,
      capacity,
      signal,
      (release) => {
        resume(Effect.succeed(release))
      }
    )
    return Effect.sync(() => {
      cancelWait()
    })
  })
}

const SUBAGENT_PREFIX_SEED_COALESCE_MS = 15

interface SubagentPrefixSeedParticipant {
  readonly endpoint: ChatEndpoint
  readonly systemPrompt: string
  readonly wireTools: ReadonlyArray<ToolWireDefinition>
  readonly reasoningEffort: ReasoningEffortProfile
  readonly fetchImpl: typeof fetch
  readonly catalog: ReadonlyArray<AvailableModelOption>
  readonly sessionId: string | undefined
  readonly signal: AbortSignal | undefined
  readonly resolve: (seeded: boolean) => void
}

interface PendingSubagentPrefixSeedBatch {
  readonly participants: Array<SubagentPrefixSeedParticipant>
  timer: ReturnType<typeof setTimeout> | undefined
}

const pendingSubagentSeedBatches = new Map<string, PendingSubagentPrefixSeedBatch>()

function longestCommonLinePrefix(texts: ReadonlyArray<string>): string {
  if (texts.length === 0) return ""
  if (texts.length === 1) return texts[0]!
  const splitLines = texts.map((t) => stripSystemPromptDynamicBoundary(t).split("\n"))
  const first = splitLines[0]!
  const kept: Array<string> = []
  for (let i = 0; i < first.length; i += 1) {
    const line = first[i]!
    if (splitLines.every((arr) => i < arr.length && arr[i] === line)) {
      kept.push(line)
    } else {
      break
    }
  }
  return kept.join("\n").trim()
}

export async function coalesceAndSeedSubagentPrefix(input: {
  readonly endpoint: ChatEndpoint
  readonly systemPrompt: string
  readonly wireTools: ReadonlyArray<ToolWireDefinition>
  readonly reasoningEffort: ReasoningEffortProfile
  readonly fetchImpl: typeof fetch
  readonly catalog: ReadonlyArray<AvailableModelOption>
  readonly sessionId?: string | undefined
  readonly signal?: AbortSignal | undefined
}): Promise<boolean> {
  if (
    input.signal?.aborted ||
    input.endpoint.protocol === "anthropic" ||
    supportsMaxNewTokensZeroPrefixSeed(input.endpoint, input.catalog) === false
  ) {
    return false
  }
  await waitForActiveAgentToolStreamEnd(input.endpoint.baseUrl, {
    maxWaitMs: 2_500,
    signal: input.signal
  })
  if (input.signal?.aborted) return false

  const batchKey = `${normalizeEndpointSlotKey(input.endpoint.baseUrl)}|${input.endpoint.protocol}|${input.endpoint.model}`
  return new Promise<boolean>((resolve) => {
    let batch = pendingSubagentSeedBatches.get(batchKey)
    if (!batch) {
      batch = { participants: [], timer: undefined }
      pendingSubagentSeedBatches.set(batchKey, batch)
    }
    batch.participants.push({
      endpoint: input.endpoint,
      systemPrompt: input.systemPrompt,
      wireTools: input.wireTools,
      reasoningEffort: input.reasoningEffort,
      fetchImpl: input.fetchImpl,
      catalog: input.catalog,
      sessionId: input.sessionId,
      signal: input.signal,
      resolve
    })
    if (batch.timer === undefined) {
      const targetBatch = batch
      batch.timer = setTimeout(() => {
        pendingSubagentSeedBatches.delete(batchKey)
        void flushSubagentPrefixSeedBatch(targetBatch)
      }, SUBAGENT_PREFIX_SEED_COALESCE_MS)
    }
  })
}

async function flushSubagentPrefixSeedBatch(
  batch: PendingSubagentPrefixSeedBatch
): Promise<void> {
  const active: Array<SubagentPrefixSeedParticipant> = []
  for (const p of batch.participants) {
    if (p.signal?.aborted) {
      p.resolve(false)
    } else {
      active.push(p)
    }
  }
  if (active.length < 2) {
    for (const p of active) p.resolve(false)
    return
  }

  const first = active[0]!
  let supported = supportsMaxNewTokensZeroPrefixSeed(first.endpoint, first.catalog)
  if (supported === "unknown") {
    const summary = await probeEndpointServerInfo(
      first.endpoint.baseUrl,
      first.endpoint.apiKey,
      first.fetchImpl,
      500,
      first.endpoint.headers
    ).catch(() => undefined)
    supported = summary?.capabilities?.maxNewTokensZero === true
  }
  if (supported !== true) {
    for (const p of active) p.resolve(false)
    return
  }

  // Select the dominant tool-surface group so strictly ONE max_new_tokens=0 seed call
  // warms the shared static system prompt + canonical serialized tool surface for the batch.
  const groupsByTools = new Map<string, Array<SubagentPrefixSeedParticipant>>()
  for (const p of active) {
    const toolsKey = JSON.stringify(p.wireTools)
    let group = groupsByTools.get(toolsKey)
    if (!group) {
      group = []
      groupsByTools.set(toolsKey, group)
    }
    group.push(p)
  }
  let bestGroup = active
  let bestLen = 0
  for (const group of groupsByTools.values()) {
    if (group.length > bestLen) {
      bestLen = group.length
      bestGroup = group
    }
  }
  const chosen = bestGroup[0]!
  const sharedSystem =
    longestCommonLinePrefix(bestGroup.map((p) => p.systemPrompt)) || chosen.systemPrompt

  let seeded = false
  try {
    const res = await seedPsionicPromptPrefix(chosen.endpoint, {
      systemPrompt: sharedSystem,
      tools: chosen.wireTools,
      reasoningEffort: chosen.reasoningEffort,
      sessionId: chosen.sessionId,
      fetchImpl: chosen.fetchImpl,
      timeoutMs: 10_000
    })
    seeded = res.ok && !res.skipped
  } catch {
    seeded = false
  }
  for (const p of active) {
    p.resolve(seeded)
  }
}

function streamIntoSubagentRecord(
  record: SubagentRecord,
  prompt: string,
  registry: SubagentRegistry | undefined,
  hooks: SubagentRuntimeHooks,
  beforeStreamTurn?: (() => Effect.Effect<void>) | undefined
): Effect.Effect<{
  readonly ok: boolean
  readonly error?: string | undefined
  readonly finalText: string
  readonly mutated: boolean
  readonly turnTools: number
  readonly turnTokens: number
}> {
  const childAbort = registry ? registry.resetAbort(record) : createChildAbortController()
  const onParentAbort = (): void => {
    childAbort.abort()
  }
  let releaseSlot: (() => void) | undefined
  let summarizer: SubagentLiveSummarizer | undefined

  return Effect.gen(function* () {
    record.abortController = childAbort
    record.status = "running"
    record.endTime = undefined

    const pushEntry = (entry: SubagentTranscriptEntry): void => {
      const dropped = appendBoundedSubagentEntry(record.entries, entry)
      if (dropped > 0) {
        record.droppedEntriesCount = (record.droppedEntriesCount ?? 0) + dropped
      }
    }

    pushEntry({ kind: "prompt", text: prompt })

    if (hooks.signal) {
      if (hooks.signal.aborted) {
        childAbort.abort()
      } else {
        hooks.signal.addEventListener("abort", onParentAbort, { once: true })
      }
    }

    let turnTools = 0
    let turnTokens = 0
    let mutated = false
    let finalText = ""
    let activeThinking: Extract<SubagentTranscriptEntry, { readonly kind: "thinking" }> | undefined
    let activeReply: Extract<SubagentTranscriptEntry, { readonly kind: "reply" }> | undefined
    const toolEntries = new Map<
      string,
      Extract<SubagentTranscriptEntry, { readonly kind: "tool" }>
    >()
    let lastNotifyAt = 0

    const notify = (force = false): void => {
      const now = Date.now()
      if (!force && now - lastNotifyAt < 60) return
      lastNotifyAt = now
      registry?.notify()
    }

    const finalizeThinking = (): void => {
      if (!activeThinking || activeThinking.finalized) return
      activeThinking.finalized = true
      activeThinking.elapsedMs = Date.now() - activeThinking.startedAt
      activeThinking.text = activeThinking.text.trim()
      summarizer?.onThinkingFinalized()
    }

    const finalizeReply = (): void => {
      if (!activeReply) return
      activeReply.streaming = false
    }

    let hasAiSummary = false
    const toolPrefix = (): string => (turnTools > 0 ? `${formatToolCount(turnTools)} · ` : "")
    const emitProgress = (detail: string, instantActivity?: string): void => {
      record.lastActivityAt = Date.now()
      record.progressSummary = detail
      if (instantActivity !== undefined && !hasAiSummary) {
        record.activitySummary = instantActivity
      }
      hooks.onProgress?.(detail)
      notify(true)
    }

    record.purposeSummary =
      record.purposeSummary ?? condensePurposeSummary(record.description, record.prompt)

    if (beforeStreamTurn && !childAbort.signal.aborted) {
      yield* beforeStreamTurn()
    }

    const slotLimit = record.endpoint ? resolveLocalEndpointSlotLimit(record.endpoint) : undefined
    if (slotLimit !== undefined && record.endpoint) {
      if (localEndpointSlotGate.wouldQueue(record.endpoint.baseUrl, slotLimit)) {
        emitProgress(`${record.subagentType} · Queued for local slot…`, "Queued for local slot")
      }
      const acquired = yield* acquireLocalEndpointSlotEffect(
        record.endpoint.baseUrl,
        slotLimit,
        childAbort.signal
      )
      if (!acquired) {
        record.endTime = Date.now()
        record.activitySummary = undefined
        record.status = "stopped"
        record.progressSummary = "Stopped"
        notify(true)
        return {
          ok: false,
          error: "Subagent aborted while waiting for local endpoint slot.",
          finalText: "",
          mutated: false,
          turnTools: 0,
          turnTokens: 0
        }
      }
      releaseSlot = acquired
    }

    summarizer = record.summaryEndpoint
      ? new SubagentLiveSummarizer({
          record,
          endpoint: record.summaryEndpoint,
          singleSlotLocal: record.summarySingleSlot ?? false,
          signal: childAbort.signal,
          fetchImpl: hooks.fetchImpl,
          onUpdate: (update) => {
            record.lastActivityAt = Date.now()
            if (update.purpose) {
              record.purposeSummary = update.purpose
            }
            if (update.activity) {
              hasAiSummary = true
              record.activitySummary = update.activity
              record.progressSummary = `${toolPrefix()}${update.activity}`
              hooks.onProgress?.(record.progressSummary)
            }
            notify(true)
          }
        })
      : undefined

    emitProgress(`${record.subagentType} · Working…`, "Starting up")

    const outcome = yield* record.session
      .streamTurn(prompt, {
        signal: childAbort.signal,
        fetchImpl: hooks.fetchImpl,
        onApprovalRequest: hooks.onApprovalRequest
      })
      .pipe(
        Stream.runForEach((event) =>
          Effect.sync(() => {
            record.lastActivityAt = Date.now()
            ChatTurnEvent.match(event, {
              ReasoningDelta: ({ text }) => {
                if (!activeThinking) {
                  activeThinking = {
                    kind: "thinking",
                    text: "",
                    startedAt: Date.now(),
                    finalized: false
                  }
                  pushEntry(activeThinking)
                  emitProgress(`${toolPrefix()}Thinking…`, "Thinking…")
                }
                activeThinking.text += text
                summarizer?.noteActivity()
                notify(false)
              },
              Delta: ({ text }) => {
                if (!activeReply) {
                  finalizeThinking()
                  activeReply = { kind: "reply", text: "", streaming: true }
                  pushEntry(activeReply)
                  emitProgress(`${toolPrefix()}Streaming…`, "Drafting response")
                }
                activeReply.text += text
                summarizer?.noteActivity()
                notify(false)
              },
              ToolCallDraft: ({ name }) => {
                finalizeThinking()
                if (activeReply) {
                  activeReply.streaming = false
                }
                emitProgress(`${toolPrefix()}preparing ${name}…`)
                notify(false)
              },
              ToolCallReady: () => {},
              ToolCallStart: ({ id, name, summary }) => {
                finalizeThinking()
                finalizeReply()
                activeThinking = undefined
                activeReply = undefined
                const entry: Extract<SubagentTranscriptEntry, { readonly kind: "tool" }> = {
                  kind: "tool",
                  id,
                  name,
                  summary,
                  status: "running",
                  preview: "Running…"
                }
                toolEntries.set(id, entry)
                pushEntry(entry)
                const label = summary.length > 0 ? `${name}(${summary})` : `${name}()`
                const instant = formatInstantToolActivity(name, summary)
                if (!hasAiSummary) {
                  record.activitySummary = instant
                }
                summarizer?.noteActivity()
                emitProgress(`${toolPrefix()}running ${label}…`)
              },
              ToolCallProgress: ({ id, detail }) => {
                const entry = toolEntries.get(id)
                if (entry) {
                  entry.preview = detail
                }
                summarizer?.noteActivity()
                emitProgress(detail)
              },
              SystemOneNotice: ({ component, summary }) => {
                if (component === "round_discard") {
                  if (activeThinking) {
                    const idx = record.entries.lastIndexOf(activeThinking)
                    if (idx !== -1) record.entries.splice(idx, 1)
                    activeThinking = undefined
                  }
                  if (activeReply) {
                    const idx = record.entries.lastIndexOf(activeReply)
                    if (idx !== -1) record.entries.splice(idx, 1)
                    activeReply = undefined
                  }
                  notify(true)
                  return
                }
                if (component === "round_advance") {
                  finalizeThinking()
                  finalizeReply()
                  activeThinking = undefined
                  activeReply = undefined
                  notify(true)
                  return
                }
                if (summary.trim().length > 0) emitProgress(summary)
              },
              ToolCallResult: ({ id, name, summary, preview, ok, durationMs, mutated: m }) => {
                turnTools += 1
                record.toolCount += 1
                if (m === true) {
                  mutated = true
                }
                const existing = toolEntries.get(id)
                if (existing) {
                  existing.status = ok ? "ok" : "error"
                  existing.preview = preview
                  existing.durationMs = durationMs
                } else {
                  pushEntry({
                    kind: "tool",
                    id,
                    name,
                    summary,
                    status: ok ? "ok" : "error",
                    preview,
                    durationMs
                  })
                }
                summarizer?.onToolCompleted()
                emitProgress(`${formatToolCount(turnTools)} · Working…`)
              },
              Done: ({ text, reasoning, usage }) => {
                if (reasoning.length > 0 && !activeThinking && turnTools === 0) {
                  pushEntry({
                    kind: "thinking",
                    text: reasoning.trim(),
                    startedAt: Date.now(),
                    elapsedMs: 100,
                    finalized: true
                  })
                } else {
                  finalizeThinking()
                }
                finalText = text.trim()
                if (activeReply) {
                  activeReply.text = finalText
                  activeReply.streaming = false
                } else {
                  pushEntry({
                    kind: "reply",
                    text: finalText.length > 0 ? finalText : "(empty response)",
                    streaming: false
                  })
                }
                if (usage) {
                  turnTokens = usage.inputTokens + usage.outputTokens
                  record.tokenCount += turnTokens
                }
              }
            })
          })
        ),
        Effect.match({
          onSuccess: () => ({ ok: true as const }),
          onFailure: (error) => ({ ok: false as const, error: error.message })
        })
      )

    summarizer?.stop()
    releaseSlot?.()
    releaseSlot = undefined

    if (hooks.signal) {
      hooks.signal.removeEventListener("abort", onParentAbort)
    }

    finalizeThinking()
    finalizeReply()
    record.endTime = Date.now()
    record.activitySummary = undefined

    if (!outcome.ok) {
      if (childAbort.signal.aborted) {
        record.status = "stopped"
        record.progressSummary = "Stopped"
      } else {
        record.status = "failed"
        record.progressSummary = outcome.error
        pushEntry({ kind: "error", text: outcome.error })
      }
      notify(true)
      return {
        ok: false,
        error: outcome.error,
        finalText,
        mutated,
        turnTools,
        turnTokens
      }
    }

    if (childAbort.signal.aborted || (record.status as SubagentStatus) === "stopped") {
      record.status = "stopped"
      record.progressSummary = "Stopped"
      notify(true)
      return {
        ok: false,
        error: "Subagent stopped by user.",
        finalText,
        mutated,
        turnTools,
        turnTokens
      }
    }

    record.status = "completed"
    record.progressSummary = record.description
    notify(true)
    return {
      ok: true,
      finalText,
      mutated,
      turnTools,
      turnTokens
    }
  }).pipe(
    Effect.ensuring(
      Effect.sync(() => {
        summarizer?.stop()
        releaseSlot?.()
        releaseSlot = undefined
        if (hooks.signal) {
          hooks.signal.removeEventListener("abort", onParentAbort)
        }
        if (record.status === "running") {
          for (const entry of record.entries) {
            if (entry.kind === "thinking" && !entry.finalized) {
              entry.elapsedMs = Math.max(0, Date.now() - entry.startedAt)
              entry.finalized = true
            } else if (entry.kind === "reply" && entry.streaming) {
              entry.streaming = false
            }
          }
          record.endTime = record.endTime ?? Date.now()
          record.activitySummary = undefined
          record.status = childAbort.signal.aborted ? "stopped" : "failed"
          record.progressSummary = childAbort.signal.aborted ? "Stopped" : "Interrupted"
          registry?.notify()
        }
      })
    )
  )
}

export function runSubagentFollowUp(
  record: SubagentRecord,
  prompt: string,
  registry: SubagentRegistry | undefined,
  hooks: SubagentRuntimeHooks = {}
): Effect.Effect<{ readonly ok: boolean; readonly error?: string | undefined }> {
  return streamIntoSubagentRecord(record, prompt, registry, hooks).pipe(
    Effect.map((result) => ({ ok: result.ok, error: result.error }))
  )
}

let subagentSequence = 0

export function createSubagentTool(deps: SubagentToolDeps): SubagentWorkspaceTool {
  const executeWithHooks = (
    rawArgs: string,
    _context: WorkspaceToolContext,
    hooks: SubagentRuntimeHooks = {}
  ): Effect.Effect<WorkspaceToolOutput> =>
    Effect.gen(function* () {
      if (deps.getDepth() >= 1) {
        return {
          ok: false,
          preview: "nested delegation blocked",
          content:
            "Subagent recursion blocked: child subagents cannot spawn nested subagents (max depth = 1). Complete the task directly with your workspace tools."
        }
      }

      const parsed = Schema.decodeOption(AgentToolArgsJson)(rawArgs.trim() || "{}")
      if (Option.isNone(parsed)) {
        return {
          ok: false,
          preview: "invalid arguments",
          content:
            "Invalid `agent` tool arguments. Required: `description` (non-empty string) and `prompt` (non-empty string). Optional: `subagent_type` ('explore' | 'plan' | 'general' | 'fork' | 'verify' | 'past_chat'), `model` (string), `max_turns` (optional positive number; omit for unlimited), `isolation` ('worktree')."
        }
      }

      const args = parsed.value
      const requestedType = (args.subagent_type ?? "general").trim()
      const customProfiles = deps.getCustomAgentProfiles?.() ?? []
      const customProfile = customProfiles.find(
        (p) => p.name.toLowerCase() === requestedType.toLowerCase()
      )
      if (!customProfile && !isBuiltInSubagentType(requestedType)) {
        const available = [
          ...BUILTIN_SUBAGENT_TYPES,
          ...customProfiles.map((p) => p.name)
        ].join(", ")
        return {
          ok: false,
          preview: "unknown subagent_type",
          content: `Unknown subagent_type '${requestedType}'. Available profiles: ${available}.`
        }
      }
      const subagentType: SubagentType = customProfile ? customProfile.name : requestedType
      const maxTurns = clampMaxTurns(args.max_turns)
      const parentEndpoint = deps.getEndpoint()

      const parentForkSnapshot: PsionicParentForkSnapshot | undefined =
        hooks.parentForkSnapshot ?? deps.getParentForkSnapshot?.()

      // Prevent fork recursion via `FORK_CHILD_LINEAGE_TAG` even across resumed sessions.
      if (
        subagentType === "fork" &&
        parentForkSnapshot &&
        isForkChildSession(parentForkSnapshot.messages)
      ) {
        return {
          ok: false,
          preview: "fork recursion blocked",
          content: `Subagent fork recursion blocked: current session already carries ${FORK_CHILD_LINEAGE_TAG}. Complete the task directly without spawning another forked subagent.`
        }
      }

      const delegationHost = delegatesCapabilities.delegatesEnabled ? deps.delegationHost : undefined
      const fallbackResolvedEndpoint = resolveSubagentEndpoint(
        args.model ?? customProfile?.model,
        parentEndpoint,
        deps.getCatalog(),
        {
          defaultSubagentModel: deps.getDefaultSubagentModel?.(),
          cloudAuth: deps.getCloudAuth?.(),
          mode: deps.getMode()
        }
      )
      if (!delegationHost && !fallbackResolvedEndpoint.ok) {
        return {
          ok: false,
          preview: "model unavailable",
          content: fallbackResolvedEndpoint.error
        }
      }
      const initialEndpoint: ChatEndpoint = fallbackResolvedEndpoint.ok
        ? fallbackResolvedEndpoint.endpoint
        : parentEndpoint

      subagentSequence += 1
      const dispatchSequence = subagentSequence
      const startedAt = Date.now()
      const subagentId = makeAgentId(`subagent-${dispatchSequence}`)
      const parentCwd = deps.getCwd()
      const mode = deps.getMode()
      const parentPermissionMode = deps.getPermissionMode?.() ?? "auto"
      const childPermissionMode = enforcePermissionFloor(
        parentPermissionMode,
        customProfile?.permissionMode
      )
      const effectiveEffort = resolveSubagentReasoningEffort(
        args.reasoning_effort ?? customProfile?.effort,
        deps.getParentReasoningEffort?.() ?? DEFAULT_REASONING_EFFORT,
        deps.getDefaultSubagentEffort?.()
      )

      const wrappedApprovalForChild = (
        signal?: AbortSignal
      ): StructuredToolApprovalHandler | undefined =>
        deps.wrapApprovalHandler
          ? deps.wrapApprovalHandler({
              workerId: subagentId,
              workerName: args.description,
              leaderHandler: hooks.onApprovalRequest,
              signal
            })
          : hooks.onApprovalRequest

      // Opt-in isolated Git worktree setup (`isolation: "worktree"`).
      let worktreeHandle: IsolatedWorktreeHandle | undefined
      let worktreeGateNote: string | undefined
      if (args.isolation === "worktree") {
        const created = createIsolatedWorktree({
          parentCwd,
          subagentId
        })
        if (!created.ok) {
          return {
            ok: false,
            preview: "worktree unavailable",
            content: created.error
          }
        }
        worktreeHandle = created.worktree
        if (worktreeHandle.setupScriptGate.decision === "ask_approval") {
          // Never execute an unapproved `.coder/worktree.json` setup script automatically.
          const setupApprovalHandler = wrappedApprovalForChild(hooks.signal)
          if (setupApprovalHandler && worktreeHandle.setupScriptCommand) {
            const decision = yield* Effect.promise(() =>
              setupApprovalHandler({
                toolName: "worktree_setup",
                summary: `Approve .coder/worktree.json setup script (${worktreeHandle!.setupScriptGate.scriptSha256?.slice(0, 12) ?? "unverified"})`,
                rawArgs: JSON.stringify({
                  repoRoot: worktreeHandle!.repoRoot,
                  scriptCommand: worktreeHandle!.setupScriptCommand,
                  scriptSha256: worktreeHandle!.setupScriptGate.scriptSha256
                }),
                workerId: subagentId,
                workerName: args.description
              })
            )
            if (toLegacyToolApprovalDecision(decision) === "deny") {
              worktreeGateNote =
                "Repository .coder/worktree.json setup script was denied by user and skipped."
            }
          } else {
            worktreeGateNote =
              "Repository .coder/worktree.json setup script requires approval and was not auto-executed."
          }
        }
      }

      const effectiveCwd = worktreeHandle?.childCwd ?? parentCwd
      const dynamicTools = deps.getDynamicTools?.() ?? []
      const childTools = selectSubagentTools(deps.getBaseTools(), subagentType, dynamicTools, {
        customProfile,
        allowedToolsOverride: hooks.allowedToolsOverride
      })

      const inheritedSkills =
        deps.getSkills?.() ?? discoverAllSkills(effectiveCwd, { homeDir: deps.getHomeDir?.() })
      const sessionsDir = resolveSessionsDir(deps.getHomeDir?.())

      const buildChildSessionForEndpoint = (
        targetEndpoint: ChatEndpoint,
        targetEffort: ReasoningEffortProfile
      ): {
        readonly session: SubagentSessionLike
        readonly forkMode: ForkContextMode | undefined
        readonly childPrompt: string
        readonly sidechain: SubagentSidechainTranscript | undefined
        readonly systemPrompt: string
      } => {
        let sp: string
        let ih: ReadonlyArray<ChatMessage> | undefined
        let cp = args.prompt
        let fm: ForkContextMode | undefined

        if (subagentType === "fork" && !customProfile && parentForkSnapshot) {
          const builtFork = buildPsionicForkContext({
            parentSnapshot: parentForkSnapshot,
            childEndpoint: targetEndpoint,
            childDirectivePrompt: args.prompt,
            forkTurns: args.fork_turns,
            worktreeNotice: worktreeHandle?.worktreeNotice
          })
          fm = builtFork.mode
          ih = builtFork.initialHistory
          cp = builtFork.childPrompt
          sp =
            builtFork.mode === "same_model_cache_exact" && builtFork.systemPrompt !== undefined
              ? builtFork.systemPrompt
              : buildSubagentSystemPrompt({
                  subagentType,
                  customProfile,
                  description: args.description,
                  cwd: effectiveCwd,
                  endpoint: targetEndpoint,
                  mode,
                  reasoningEffort: targetEffort,
                  tools: childTools,
                  evidenceBriefing: deps.getEvidenceBriefing?.(),
                  sessionsDir,
                  worktreeNotice: worktreeHandle?.worktreeNotice,
                  includeAssignedTask: false
                })
        } else {
          sp = buildSubagentSystemPrompt({
            subagentType,
            customProfile,
            description: args.description,
            cwd: effectiveCwd,
            endpoint: targetEndpoint,
            mode,
            reasoningEffort: targetEffort,
            tools: childTools,
            evidenceBriefing: deps.getEvidenceBriefing?.(),
            sessionsDir,
            worktreeNotice: worktreeHandle?.worktreeNotice,
            includeAssignedTask: false
          })
        }

        const parentTranscript = deps.getParentTranscript?.()
        const sc: SubagentSidechainTranscript | undefined = parentTranscript
          ? createSubagentSidechainTranscript({
              parentTranscriptFilePath: parentTranscript.filePath,
              parentSessionId: parentTranscript.sessionId,
              subagentId,
              subagentType,
              description: args.description,
              cwd: effectiveCwd,
              endpoint: targetEndpoint,
              reasoningEffort: targetEffort,
              permissionMode: childPermissionMode,
              forkMode: fm,
              worktreePath: worktreeHandle?.worktreePath
            })
          : undefined

        const combinedAllowedPolicy =
          hooks.allowedToolsOverride && hooks.allowedToolsOverride.length > 0
            ? hooks.allowedToolsOverride
            : customProfile?.allowedTools

        const session = deps.createChildSession({
          endpoint: targetEndpoint,
          systemPrompt: sp,
          catalog: deps.getCatalog(),
          mode,
          reasoningEffort: targetEffort,
          permissionMode: childPermissionMode,
          tools: childTools,
          skills: inheritedSkills,
          initialHistory: ih,
          transcript: sc?.writer,
          worktreeRoot: worktreeHandle?.worktreePath,
          subagentType,
          ...(combinedAllowedPolicy !== undefined
            ? { allowedToolsPolicy: combinedAllowedPolicy }
            : {}),
          ...(customProfile?.disallowedTools !== undefined
            ? { disallowedToolsPolicy: customProfile.disallowedTools }
            : {}),
          ...(customProfile?.memoryScope !== undefined
            ? { memoryScope: customProfile.memoryScope }
            : {}),
          cwd: effectiveCwd,
          maxToolRounds: maxTurns,
          depth: deps.getDepth() + 1
        })

        return {
          session,
          forkMode: fm,
          childPrompt: cp,
          sidechain: sc,
          systemPrompt: sp
        }
      }

      let childSession: SubagentSessionLike
      let childPrompt = args.prompt
      let forkMode: ForkContextMode | undefined
      let sidechain: SubagentSidechainTranscript | undefined
      let seedTargetEndpoint: ChatEndpoint | undefined
      let seedSystemPrompt = ""
      let activeEndpoint: ChatEndpoint | undefined = initialEndpoint
      let activeModelName = initialEndpoint.model
      let activeEffort: ReasoningEffortProfile = effectiveEffort
      let activeHarness: string | undefined
      let activeBillingSource: string | undefined
      let fallbackNotice: string | undefined
      let quotaNotice: string | undefined
      let getExternalSessionId: (() => string | undefined) | undefined
      let getEstimatedUsd: (() => number) | undefined
      let releaseHarness: (() => Effect.Effect<void>) | undefined

      if (delegationHost) {
        const requestedHarness =
          "harness" in args && typeof args.harness === "string" ? args.harness : undefined
        const requestedTier =
          "tier" in args &&
          (args.tier === "easy" || args.tier === "standard" || args.tier === "escalate")
            ? args.tier
            : undefined
        const resumeId =
          "resume" in args && typeof args.resume === "string" ? args.resume.trim() : undefined
        const resumeExternalSessionId = resumeId
          ? delegationHost.lookupExternalSessionId(resumeId) ?? resumeId
          : undefined

        const dispatched = yield* delegationHost.dispatchSubagent({
          subagentId,
          subagentType,
          customProfile,
          description: args.description,
          prompt: args.prompt,
          requestedHarness,
          requestedModel: args.model ?? customProfile?.model ?? deps.getDefaultSubagentModel?.(),
          requestedEffort: args.reasoning_effort ?? customProfile?.effort,
          tier: requestedTier,
          resumeExternalSessionId,
          cwd: effectiveCwd,
          worktreePath: worktreeHandle?.worktreePath,
          worktreeNotice: worktreeHandle?.worktreeNotice,
          permissionMode: childPermissionMode,
          maxTurns,
          parentForkSnapshot,
          forkTurns: args.fork_turns,
          evidenceBriefing: deps.getEvidenceBriefing?.(),
          onApprovalRequest: hooks.onApprovalRequest,
          createLocalChildSession: ({ endpoint, effort }) => {
            const built = buildChildSessionForEndpoint(endpoint, effort)
            forkMode = built.forkMode
            childPrompt = built.childPrompt
            sidechain = built.sidechain
            seedTargetEndpoint = endpoint
            seedSystemPrompt = built.systemPrompt
            activeEndpoint = endpoint
            return built.session
          },
          createCloudChildSession: ({ endpoint, effort }) => {
            const built = buildChildSessionForEndpoint(endpoint, effort)
            forkMode = built.forkMode
            childPrompt = built.childPrompt
            sidechain = built.sidechain
            seedTargetEndpoint = endpoint
            seedSystemPrompt = built.systemPrompt
            activeEndpoint = undefined
            return built.session
          }
        })

        if (!dispatched.ok) {
          if (worktreeHandle) {
            finalizeIsolatedWorktree(worktreeHandle)
          }
          return {
            ok: false,
            preview: "delegation unavailable",
            content: dispatched.error
          }
        }
        childSession = dispatched.session
        activeHarness = dispatched.harness
        activeModelName = dispatched.model
        activeEffort = dispatched.effort
        activeBillingSource = dispatched.billingSource
        activeEndpoint = dispatched.localEndpoint
        fallbackNotice = dispatched.fallbackNotice
        quotaNotice = dispatched.quotaNotice
        getExternalSessionId = dispatched.getExternalSessionId
        getEstimatedUsd = dispatched.getEstimatedUsd
        releaseHarness = dispatched.release
        if (fallbackNotice) {
          hooks.onProgress?.(fallbackNotice)
        }
        // For external harnesses (e.g. antigravity-acp) that did not create a local sidechain via buildChildSessionForEndpoint,
        // still persist a durable sidechain transcript if the parent has a transcript.
        if (!sidechain) {
          const parentTranscript = deps.getParentTranscript?.()
          if (parentTranscript) {
            sidechain = createSubagentSidechainTranscript({
              parentTranscriptFilePath: parentTranscript.filePath,
              parentSessionId: parentTranscript.sessionId,
              subagentId,
              subagentType,
              description: args.description,
              cwd: effectiveCwd,
              endpoint: {
                provider: activeHarness,
                protocol: "openai",
                baseUrl: `harness://${activeHarness}`,
                model: activeModelName
              },
              reasoningEffort: activeEffort,
              permissionMode: childPermissionMode,
              worktreePath: worktreeHandle?.worktreePath
            })
          }
        }
      } else {
        const built = buildChildSessionForEndpoint(initialEndpoint, effectiveEffort)
        childSession = built.session
        forkMode = built.forkMode
        childPrompt = built.childPrompt
        sidechain = built.sidechain
        seedTargetEndpoint = initialEndpoint
        seedSystemPrompt = built.systemPrompt
        activeEndpoint = initialEndpoint
        activeModelName = initialEndpoint.model
        activeEffort = effectiveEffort
      }

      const purposeSummary = condensePurposeSummary(args.description, args.prompt)
      const selectedSummary = activeEndpoint
        ? selectSubagentSummaryEndpoint({
            subagentEndpoint: activeEndpoint,
            catalog: deps.getCatalog(),
            mode,
            cloudAuth: deps.getCloudAuth?.()
          })
        : undefined
      const record: SubagentRecord = deps.registry
        ? deps.registry.createRecord({
            id: subagentId,
            subagentType,
            description: args.description,
            purposeSummary,
            activitySummary: "Starting up",
            prompt: args.prompt,
            model: activeModelName,
            ...(activeHarness ? { harness: activeHarness } : {}),
            ...(activeBillingSource ? { billingSource: activeBillingSource } : {}),
            ...(quotaNotice ? { quotaNotice } : {}),
            reasoningEffort: activeEffort,
            permissionMode: childPermissionMode,
            forkMode,
            sidechainTranscriptPath: sidechain?.jsonlPath,
            sidechainMetaPath: sidechain?.metaPath,
            worktreePath: worktreeHandle?.worktreePath,
            startTime: startedAt,
            dispatchSequence,
            status: "running",
            progressSummary: args.description,
            session: childSession,
            endpoint: activeEndpoint,
            summaryEndpoint: selectedSummary?.endpoint,
            summarySingleSlot: selectedSummary?.singleSlotLocal
          })
        : {
            id: subagentId,
            subagentType,
            description: args.description,
            purposeSummary,
            activitySummary: "Starting up",
            prompt: args.prompt,
            model: activeModelName,
            ...(activeHarness ? { harness: activeHarness } : {}),
            ...(activeBillingSource ? { billingSource: activeBillingSource } : {}),
            ...(quotaNotice ? { quotaNotice } : {}),
            reasoningEffort: activeEffort,
            permissionMode: childPermissionMode,
            forkMode,
            sidechainTranscriptPath: sidechain?.jsonlPath,
            sidechainMetaPath: sidechain?.metaPath,
            worktreePath: worktreeHandle?.worktreePath,
            startTime: startedAt,
            dispatchSequence,
            status: "running",
            progressSummary: args.description,
            toolCount: 0,
            tokenCount: 0,
            dismissed: false,
            entries: [],
            abortController: createChildAbortController(),
            session: childSession,
            endpoint: activeEndpoint,
            summaryEndpoint: selectedSummary?.endpoint,
            summarySingleSlot: selectedSummary?.singleSlotLocal
          }

      if (deps.onSubagentStart) {
        yield* deps.onSubagentStart({
          subagentId,
          subagentType,
          description: args.description,
          model: activeModelName,
          permissionMode: childPermissionMode,
          cwd: effectiveCwd,
          ...(sidechain?.jsonlPath !== undefined ? { sidechainPath: sidechain.jsonlPath } : {})
        })
      }

      const finalizeSubagentResult = (runResult: {
        readonly ok: boolean
        readonly error?: string | undefined
        readonly finalText: string
        readonly mutated: boolean
        readonly turnTools: number
        readonly turnTokens: number
      }): WorkspaceToolOutput => {
        const durationMs = Date.now() - startedAt
        const estimatedUsd = getEstimatedUsd?.()
        if (estimatedUsd !== undefined && Number.isFinite(estimatedUsd) && estimatedUsd > 0) {
          record.estimatedUsd = estimatedUsd
          delegationHost?.recordSubagentSpendUsd(estimatedUsd)
        }
        const extId = getExternalSessionId?.()
        if (extId) {
          record.externalSessionId = extId
          delegationHost?.rememberExternalSessionId(subagentId, extId)
        }
        if (releaseHarness) {
          Effect.runFork(releaseHarness())
        }
        sidechain?.writer.flushSync()
        if (deps.onSubagentStop) {
          Effect.runFork(
            deps.onSubagentStop({
              subagentId,
              subagentType,
              status: record.status,
              ok: runResult.ok,
              durationMs,
              toolCount: runResult.turnTools,
              tokenCount: runResult.turnTokens,
              cwd: effectiveCwd,
              ...(sidechain?.jsonlPath !== undefined ? { sidechainPath: sidechain.jsonlPath } : {}),
              ...(runResult.error !== undefined ? { error: runResult.error } : {})
            })
          )
        }

        let worktreeSummary: IsolatedWorktreeFinalizeResult | undefined
        if (worktreeHandle) {
          worktreeSummary = finalizeIsolatedWorktree(worktreeHandle)
          record.worktreeRemoved = worktreeSummary.removed
          if (worktreeSummary.removed) {
            record.worktreePath = undefined
          }
        }

        sidechain?.writeMeta({
          status: record.status,
          endedAt: new Date(record.endTime ?? Date.now()).toISOString(),
          durationMs,
          toolCount: runResult.turnTools,
          tokenCount: runResult.turnTokens,
          ...(activeHarness ? { harness: activeHarness } : {}),
          ...(activeBillingSource ? { billingSource: activeBillingSource } : {}),
          ...(record.estimatedUsd !== undefined ? { estimatedUsd: record.estimatedUsd } : {}),
          ...(record.externalSessionId ? { externalSessionId: record.externalSessionId } : {}),
          worktreePath: worktreeSummary?.removed ? undefined : worktreeHandle?.worktreePath,
          worktreeRemoved: worktreeSummary?.removed,
          ...(runResult.error ? { error: runResult.error } : {})
        })

        if (!runResult.ok) {
          return {
            ok: false,
            mutated: worktreeHandle ? false : runResult.mutated,
            preview: `${record.status === "stopped" ? "stopped" : "failed"} after ${formatToolCount(runResult.turnTools)}`,
            content: `Subagent ${subagentId} (${subagentType}: ${args.description}) ${record.status}: ${runResult.error ?? "interrupted"}`
          }
        }

        let boundedReport: string
        if (runResult.finalText.length > MAX_SUBAGENT_RESULT_CHARS) {
          boundedReport = `${runResult.finalText.slice(0, MAX_SUBAGENT_RESULT_CHARS)}\n…[truncated ${runResult.finalText.length - MAX_SUBAGENT_RESULT_CHARS} chars]`
        } else if (runResult.finalText.length > 0) {
          boundedReport = runResult.finalText
        } else {
          boundedReport = "(subagent returned an empty response)"
        }

        const extraBlocks: Array<string> = []
        if (worktreeSummary) {
          if (worktreeSummary.changed) {
            extraBlocks.push(
              [
                `<worktree_changes path="${worktreeSummary.worktreePath}" branch="${worktreeSummary.branchLabel}" head="${worktreeSummary.headSha}">`,
                worktreeSummary.diffSummary,
                "</worktree_changes>"
              ].join("\n")
            )
          } else {
            extraBlocks.push(
              `<worktree_cleanup removed="${worktreeSummary.removed}" reason="no_changes"/>`
            )
          }
        }
        if (worktreeGateNote) {
          extraBlocks.push(`<worktree_setup_gate>${worktreeGateNote}</worktree_setup_gate>`)
        }
        if (fallbackNotice) {
          extraBlocks.push(`<delegation_fallback>${fallbackNotice}</delegation_fallback>`)
        }

        const tokenPart =
          runResult.turnTokens > 0 ? ` · ${runResult.turnTokens.toLocaleString("en-US")} tok` : ""
        const wtPart = worktreeSummary?.changed ? " · worktree" : ""
        const preview = `${formatToolCount(runResult.turnTools)}${tokenPart}${wtPart}`
        const worktreeAttr =
          worktreeSummary?.changed ? ` worktree_path="${worktreeSummary.worktreePath}"` : ""
        const forkAttr = forkMode ? ` fork_mode="${forkMode}"` : ""
        const harnessAttr = activeHarness ? ` harness="${activeHarness}"` : ""
        const spendAttr =
          record.estimatedUsd !== undefined && record.estimatedUsd > 0
            ? ` usd="${record.estimatedUsd.toFixed(4)}"`
            : ""
        const content = [
          `<subagent_result id="${subagentId}" type="${subagentType}" description="${args.description.replaceAll('"', "'")}"${harnessAttr} model="${activeModelName}" reasoning_effort="${activeEffort}" permission_mode="${childPermissionMode}"${forkAttr}${worktreeAttr}${spendAttr} tools="${runResult.turnTools}" tokens="${runResult.turnTokens}" duration_ms="${durationMs}">`,
          boundedReport,
          ...extraBlocks,
          "</subagent_result>"
        ].join("\n")

        return {
          ok: true,
          mutated: worktreeHandle ? false : runResult.mutated,
          preview,
          content
        }
      }

      const makePrefixSeedBeforeTurn = (
        turnSignal: AbortSignal | undefined
      ): (() => Effect.Effect<void>) | undefined => {
        if (
          !seedTargetEndpoint ||
          forkMode === "same_model_cache_exact" ||
          seedTargetEndpoint.protocol === "anthropic" ||
          seedTargetEndpoint.maxSlots === 1 ||
          supportsMaxNewTokensZeroPrefixSeed(seedTargetEndpoint, deps.getCatalog()) === false
        ) {
          return undefined
        }
        const sessionCandidate = childSession as SubagentSessionLike & {
          readonly getSystemPrompt?: () => string
          readonly getTools?: () => ReadonlyArray<WorkspaceTool>
          readonly getToolSurfaceMode?: () => ToolSurfaceMode
        }
        const isRealChildSession = typeof sessionCandidate.getSystemPrompt === "function"
        const effectiveFetch =
          hooks.fetchImpl ?? (isRealChildSession ? fetch : undefined)
        if (!effectiveFetch) return undefined

        const targetEp = seedTargetEndpoint
        return () =>
          Effect.promise(async () => {
            const effectiveSystem =
              typeof sessionCandidate.getSystemPrompt === "function"
                ? sessionCandidate.getSystemPrompt()
                : seedSystemPrompt
            const assembledChildTools =
              typeof sessionCandidate.getTools === "function"
                ? partitionToolSurface(sessionCandidate.getTools(), {
                    surfaceMode:
                      typeof sessionCandidate.getToolSurfaceMode === "function"
                        ? sessionCandidate.getToolSurfaceMode()
                        : "all",
                    goalActive: false,
                    rsiActive: false,
                    persistentActive: false,
                    coordinatorActive: false,
                    stableLocalSurface: isLocalPsionicMetalEndpoint(targetEp),
                    depth: deps.getDepth() + 1
                  }).alwaysVisible
                : childTools
            const wireTools = toWireToolDefinitions(assembledChildTools)
            await coalesceAndSeedSubagentPrefix({
              endpoint: targetEp,
              systemPrompt: effectiveSystem,
              wireTools,
              reasoningEffort: activeEffort,
              fetchImpl: effectiveFetch,
              catalog: deps.getCatalog(),
              sessionId: _context.sessionId,
              signal: turnSignal
            })
          })
      }

      if (args.run_in_background === true) {
        if (!deps.taskRuntime) {
          if (worktreeHandle) {
            finalizeIsolatedWorktree(worktreeHandle)
          }
          return {
            ok: false,
            preview: "background unavailable",
            content: "Error: background subagent execution is not configured in this session."
          }
        }
        let stoppingFromTask = false
        let stoppingFromRecord = false
        const task = deps.taskRuntime.launchEffectTask({
          kind: "local_agent",
          label: `${subagentType}: ${args.description}`,
          ownerAgentId: _context.agentId,
          subagentId,
          onStop: () => {
            if (stoppingFromRecord) return
            stoppingFromTask = true
            try {
              if (deps.registry) {
                deps.registry.stopOrDismiss(subagentId)
              } else {
                record.status = "stopped"
                record.endTime = Date.now()
                record.activitySummary = undefined
                record.progressSummary = "Stopped"
                record.abortController.abort()
              }
            } finally {
              stoppingFromTask = false
            }
          },
          run: ({ appendOutput, signal }) =>
            Effect.gen(function* () {
              appendOutput(`[subagent ${subagentId}] started (${subagentType}: ${args.description})\n`)
              const bgHooks: SubagentRuntimeHooks = {
                signal,
                fetchImpl: hooks.fetchImpl,
                onApprovalRequest: wrappedApprovalForChild(signal),
                onProgress: (detail) => {
                  appendOutput(`[progress] ${detail}\n`)
                  hooks.onProgress?.(detail)
                }
              }
              const bgRun = yield* streamIntoSubagentRecord(
                record,
                childPrompt,
                deps.registry,
                bgHooks,
                makePrefixSeedBeforeTurn(signal)
              )
              const finalized = finalizeSubagentResult(bgRun)
              appendOutput(`${finalized.content}\n`)
              return {
                ok: finalized.ok,
                ...(finalized.ok ? {} : { error: bgRun.error ?? finalized.content })
              }
            })
        })
        record.taskId = task.id
        const runtimeForStop = deps.taskRuntime
        record.onStop = () => {
          if (stoppingFromTask) return
          stoppingFromRecord = true
          try {
            Effect.runFork(runtimeForStop.stopTask(task.id).pipe(Effect.ignore))
          } finally {
            stoppingFromRecord = false
          }
        }
        deps.registry?.notify()
        return {
          ok: true,
          preview: `backgrounded (${task.id})`,
          content: JSON.stringify({
            taskId: task.id,
            agentId: subagentId,
            outputFile: task.outputFile,
            status: "running"
          })
        }
      }

      if (deps.taskRuntime) {
        const taskRuntime = deps.taskRuntime
        const bridgedAbort = new AbortController()
        let promoted = false
        let settled = false
        const promotionDeferred = yield* Deferred.make<WorkspaceToolOutput>()

        const onParentAbort = (): void => {
          if (!promoted) {
            bridgedAbort.abort()
          }
        }
        if (hooks.signal) {
          if (hooks.signal.aborted) {
            bridgedAbort.abort()
          } else {
            hooks.signal.addEventListener("abort", onParentAbort, { once: true })
          }
        }

        const progressLogBuffer: Array<string> = []
        let liveAppendOutput: ((text: string) => void) | undefined

        const fgHooks: SubagentRuntimeHooks = {
          ...hooks,
          signal: bridgedAbort.signal,
          onApprovalRequest: wrappedApprovalForChild(bridgedAbort.signal),
          onProgress: (detail) => {
            const line = `[progress] ${detail}\n`
            if (liveAppendOutput) {
              liveAppendOutput(line)
            } else if (progressLogBuffer.length < 128) {
              progressLogBuffer.push(line)
            }
            hooks.onProgress?.(detail)
          }
        }

        const ctxEnv = yield* Effect.context<never>()
        const runFiber = Effect.runForkWith(ctxEnv)(
          streamIntoSubagentRecord(
            record,
            childPrompt,
            deps.registry,
            fgHooks,
            makePrefixSeedBeforeTurn(bridgedAbort.signal)
          )
        )

        const unregisterFg = taskRuntime.registerForegroundTask({
          id: `fg-agent-${subagentId}`,
          kind: "local_agent",
          label: `${subagentType}: ${args.description}`,
          ownerAgentId: makeAgentId(_context.agentId),
          promote: () => {
            if (settled || promoted) return undefined
            promoted = true
            if (hooks.signal) {
              hooks.signal.removeEventListener("abort", onParentAbort)
            }
            const bgTask = taskRuntime.launchEffectTask({
              kind: "local_agent",
              label: `${subagentType}: ${args.description}`,
              ownerAgentId: _context.agentId,
              subagentId,
              onStop: () => {
                bridgedAbort.abort()
                record.abortController.abort()
              },
              run: ({ appendOutput }) => {
                liveAppendOutput = appendOutput
                appendOutput(
                  `[subagent ${subagentId}] promoted to background (${subagentType}: ${args.description})\n`
                )
                for (const buffered of progressLogBuffer) {
                  appendOutput(buffered)
                }
                progressLogBuffer.length = 0
                return Fiber.join(runFiber).pipe(
                  Effect.map((bgRun) => {
                    const finalized = finalizeSubagentResult(bgRun)
                    appendOutput(`${finalized.content}\n`)
                    return {
                      ok: finalized.ok,
                      ...(finalized.ok ? {} : { error: bgRun.error ?? finalized.content })
                    }
                  })
                )
              }
            })
            record.taskId = bgTask.id
            deps.registry?.notify()
            Deferred.doneUnsafe(
              promotionDeferred,
              Exit.succeed({
                ok: true,
                preview: `backgrounded (${bgTask.id})`,
                content: JSON.stringify({
                  taskId: bgTask.id,
                  agentId: subagentId,
                  outputFile: bgTask.outputFile,
                  status: "running",
                  promoted: true
                })
              })
            )
            return {
              taskId: bgTask.id,
              kind: "local_agent",
              label: bgTask.label,
              outputFile: bgTask.outputFile,
              status: "running"
            }
          }
        })

        const outcome = yield* Effect.raceFirst(
          Fiber.join(runFiber).pipe(Effect.map((res) => ({ promoted: false as const, res }))),
          Deferred.await(promotionDeferred).pipe(
            Effect.map((output) => ({ promoted: true as const, output }))
          )
        )
        settled = true
        unregisterFg()
        if (hooks.signal) {
          hooks.signal.removeEventListener("abort", onParentAbort)
        }
        if (outcome.promoted) {
          return outcome.output
        }
        return finalizeSubagentResult(outcome.res)
      }

      const runResult = yield* streamIntoSubagentRecord(
        record,
        childPrompt,
        deps.registry,
        {
          ...hooks,
          onApprovalRequest: wrappedApprovalForChild(hooks.signal)
        },
        makePrefixSeedBeforeTurn(hooks.signal)
      )
      return finalizeSubagentResult(runResult)
    })

  return {
    name: AGENT_TOOL_NAME,
    description:
      "Delegate a focused subtask to an isolated Psionic Code subagent with its own context window and workspace tools. Use `subagent_type: 'explore'` (read-only) for codebase search/analysis, `'plan'` (read-only) for architecture plans, `'general'` (read/write/shell) for implementation, `'fork'` (cache-exact context fork inheriting parent prompt & history), `'verify'` (independent read+shell verifier, no edits), or `'past_chat'` (read-only transcript archaeologist). Pass `isolation: 'worktree'` to execute inside a temporary Git worktree (auto-removed if unchanged). Multiple `agent` calls in one turn run in parallel.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        description: {
          type: "string",
          description: "Short 3-6 word summary of the delegated task (shown in the TUI tree)."
        },
        prompt: {
          type: "string",
          description:
            "Self-contained task instructions for the subagent, including what evidence or changes to return."
        },
        subagent_type: {
          type: "string",
          description:
            "Subagent profile: built-in ('explore', 'plan', 'general', 'fork', 'verify', 'past_chat') or any custom profile discovered in .agents/agents/*.md (see /agents). Defaults to 'general'."
        },
        model: {
          type: "string",
          description: cloudCapabilities.cloudEnabled
            ? "Optional model override for cloud sessions or explicit cloud escalation (e.g. 'helium' / 'google/gemini-helium', 'neon' / 'google/gemini-4-neon', 'carbon' / 'google/gemini-4-carbon', 'inherit'). Local sessions must omit 'model' or pass 'inherit' for local subagents — delegating from one local model to a different local model is disallowed."
            : "Optional model parameter ('inherit' or omit to use the active local model). Delegating from one local model to a different local model is disallowed."
        },
        reasoning_effort: {
          type: "string",
          description:
            "Optional reasoning level for this subagent: 'off', 'low', 'medium', 'high', 'xhigh', 'auto', or 'inherit'. Omit to use the configured default subagent reasoning effort or inherit the parent session effort.",
          enum: ["off", "low", "medium", "high", "xhigh", "auto", "inherit"]
        },
        max_turns: {
          type: "number",
          description:
            "Optional maximum tool rounds for the subagent. Omit for unlimited rounds (recommended so the subagent finishes its full task)."
        },
        isolation: {
          type: "string",
          description:
            "Optional isolation mode: 'worktree' runs the subagent in a temporary detached Git worktree (kept with diff summary if modified, auto-removed if clean).",
          enum: ["worktree"]
        },
        fork_turns: {
          type: "number",
          description:
            "Optional max trailing parent messages to include when `subagent_type` is `'fork'`."
        },
        run_in_background: {
          type: "boolean",
          description:
            "Optional: launch the subagent asynchronously as a background task and return immediately with { taskId, agentId, outputFile, status: 'running' }."
        },
        ...(delegatesCapabilities.getAgentToolExtraParameters() as Record<string, never>)
      },
      required: ["description", "prompt"]
    },
    readOnly: false,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => deps.getDepth() < 1,
    isConcurrencySafe: () => true,
    isReadOnly: (input) => {
      if (typeof input === "object" && input !== null && "subagent_type" in input) {
        const raw = (input as { readonly subagent_type?: unknown }).subagent_type
        if (typeof raw === "string") {
          const custom = deps
            .getCustomAgentProfiles?.()
            .find((p) => p.name.toLowerCase() === raw.trim().toLowerCase())
          if (custom) {
            return isCustomAgentProfileReadOnly(custom)
          }
          return raw === "explore" || raw === "plan" || raw === "past_chat"
        }
      }
      return false
    },
    isDestructive: () => false,
    validateInput: (input) => {
      const decoded = Schema.decodeUnknownOption(AgentToolArgsSchema)(input)
      if (Option.isNone(decoded)) {
        return {
          ok: false,
          error:
            "Invalid `agent` tool arguments. Required: `description` (non-empty string) and `prompt` (non-empty string). Optional: `subagent_type`, `model`, `reasoning_effort`, `max_turns`, `isolation` ('worktree')."
        }
      }
      const requested = decoded.value.subagent_type?.trim()
      if (requested) {
        const customProfiles = deps.getCustomAgentProfiles?.() ?? []
        const hasCustom = customProfiles.some(
          (p) => p.name.toLowerCase() === requested.toLowerCase()
        )
        if (!hasCustom && !isBuiltInSubagentType(requested)) {
          const available = [
            ...BUILTIN_SUBAGENT_TYPES,
            ...customProfiles.map((p) => p.name)
          ].join(", ")
          return {
            ok: false,
            error: `Unknown subagent_type '${requested}'. Available profiles: ${available}.`
          }
        }
      }
      return { ok: true }
    },
    summarizeArgs: formatSubagentSummary,
    executeRaw: (rawArgs, context) => executeWithHooks(rawArgs, context),
    executeWithHooks
  }
}

export function isSubagentTool(tool: WorkspaceTool): tool is SubagentWorkspaceTool {
  return tool.name === AGENT_TOOL_NAME && "executeWithHooks" in tool
}
