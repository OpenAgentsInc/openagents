/**
 * Layer 2/3 — Native subagent delegation tool (`agent`) & live SubagentRegistry for Psionic Code.
 *
 * Mirrors Claude Code's `AgentTool` + `CoordinatorTaskPanel` model on top of Effect v4:
 * - Isolated child session with clean conversation history and bounded tool rounds.
 * - Specialized subagent profiles (`explore`, `plan`, `general`) with least-privilege
 *   tool pools (`explore` and `plan` are strictly read-only; `general` gets full
 *   workspace read/write/shell tools).
 * - Concurrency-safe (`isConcurrencySafe() === true`) so multiple `agent(...)` calls
 *   issued in one parent turn execute concurrently in parallel.
 * - Depth-1 recursion guard: subagents never receive the `agent` tool themselves.
 * - Records every subagent's live transcript (`prompt`, `thinking`, `tool`, `reply`, `error`)
 *   in `SubagentRegistry` so the TUI's under-input agent panel can inspect, follow live,
 *   send follow-up messages to, stop (`x`), or clear any subagent chat.
 */
import * as Effect from "effect/Effect"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import type { OpenAgentsStoredAuth } from "../auth/openagentsAuth.ts"
import { assembleToolPool } from "../contracts/tool.ts"
import type {
  WorkspaceTool,
  WorkspaceToolContext,
  WorkspaceToolOutput
} from "../tools/workspaceTools.ts"
import {
  ChatTurnEvent,
  DEFAULT_REASONING_EFFORT,
  PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
  ReasoningEffortProfile,
  buildOpenAgentsCloudEndpoint,
  matchCatalogModel,
  optionToEndpoint,
  resolveKnownCloudModel,
  type AvailableModelOption,
  type ChatEndpoint,
  type ExecutionMode
} from "./provider.ts"
import {
  SubagentLiveSummarizer,
  condensePurposeSummary,
  formatInstantToolActivity,
  selectSubagentSummaryEndpoint
} from "./subagentSummary.ts"

export const AGENT_TOOL_NAME = "agent" as const
export const DEFAULT_SUBAGENT_MAX_TURNS = Number.POSITIVE_INFINITY
export const MIN_SUBAGENT_MAX_TURNS = 1
export const MAX_SUBAGENT_MAX_TURNS = Number.POSITIVE_INFINITY
const MAX_SUBAGENT_RESULT_CHARS = 12_000

export const SubagentType = Schema.Literals(["general", "explore", "plan"])
export type SubagentType = typeof SubagentType.Type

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
      readonly id: string
      readonly name: string
      readonly summary: string
      status: "running" | "ok" | "error"
      preview: string
      durationMs?: number | undefined
    }
  | { readonly kind: "reply"; text: string; streaming: boolean }
  | { readonly kind: "error"; readonly text: string }

export interface SubagentRecord {
  readonly id: string
  readonly subagentType: SubagentType
  readonly description: string
  /** Persistent <= 5-word explanation of why this subagent was created. */
  purposeSummary?: string | undefined
  /** Live one-line summary of what this subagent is currently doing (side-inference + instant tool fallback). */
  activitySummary?: string | undefined
  readonly prompt: string
  readonly model: string
  readonly reasoningEffort?: ReasoningEffortProfile | undefined
  readonly startTime: number
  endTime?: number | undefined
  status: SubagentStatus
  progressSummary: string
  toolCount: number
  tokenCount: number
  dismissed: boolean
  readonly entries: Array<SubagentTranscriptEntry>
  abortController: AbortController
  readonly session: SubagentSessionLike
  /** Resolved endpoint for asynchronous side-inference progress summaries. */
  readonly summaryEndpoint?: ChatEndpoint | undefined
  readonly summarySingleSlot?: boolean | undefined
}

export class SubagentRegistry {
  private readonly records = new Map<string, SubagentRecord>()
  private readonly listeners = new Set<() => void>()

  register(record: SubagentRecord): void {
    this.records.set(record.id, record)
    this.notify()
  }

  get(id: string): SubagentRecord | undefined {
    return this.records.get(id)
  }

  listVisible(): ReadonlyArray<SubagentRecord> {
    return [...this.records.values()]
      .filter((record) => !record.dismissed)
      .sort((a, b) => a.startTime - b.startTime)
  }

  listAll(): ReadonlyArray<SubagentRecord> {
    return [...this.records.values()].sort((a, b) => a.startTime - b.startTime)
  }

  hasRunning(): boolean {
    for (const record of this.records.values()) {
      if (!record.dismissed && record.status === "running") {
        return true
      }
    }
    return false
  }

  stopOrDismiss(id: string): "stopped" | "dismissed" | "missing" {
    const record = this.records.get(id)
    if (!record) return "missing"
    if (record.status === "running") {
      record.status = "stopped"
      record.endTime = Date.now()
      record.activitySummary = undefined
      record.progressSummary = "Stopped"
      record.abortController.abort()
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
      "abortController" | "dismissed" | "entries" | "toolCount" | "tokenCount"
    >
  ): SubagentRecord {
    const record: SubagentRecord = {
      ...input,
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
  max_turns: Schema.optionalKey(Schema.Number)
})
export type AgentToolArgs = typeof AgentToolArgsSchema.Type

const AgentToolArgsJson = Schema.fromJsonString(AgentToolArgsSchema)

const AgentSummaryArgsJson = Schema.fromJsonString(
  Schema.Struct({
    description: Schema.optionalKey(Schema.String),
    subagent_type: Schema.optionalKey(Schema.String),
    prompt: Schema.optionalKey(Schema.String)
  })
)

export interface SubagentRuntimeHooks {
  readonly signal?: AbortSignal | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly onProgress?: ((detail: string) => void) | undefined
}

export interface SubagentSessionFactoryInput {
  readonly endpoint: ChatEndpoint
  readonly systemPrompt: string
  readonly catalog: ReadonlyArray<AvailableModelOption>
  readonly mode: ExecutionMode
  readonly reasoningEffort: ReasoningEffortProfile
  readonly tools: ReadonlyArray<WorkspaceTool>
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
  readonly getCwd: () => string
  readonly getDepth: () => number
  readonly getEvidenceBriefing?: (() => string | undefined) | undefined
  readonly registry?: SubagentRegistry | undefined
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
  subagentType: SubagentType
): ReadonlyArray<WorkspaceTool> {
  const withoutAgent = allTools.filter((tool) => tool.name !== AGENT_TOOL_NAME)
  const filtered =
    subagentType === "general" ? withoutAgent : withoutAgent.filter((tool) => tool.readOnly)
  return assembleToolPool(filtered)
}

export function buildSubagentSystemPrompt(options: {
  readonly subagentType: SubagentType
  readonly description: string
  readonly cwd: string
  readonly endpoint: ChatEndpoint
  readonly mode: ExecutionMode
  readonly reasoningEffort?: ReasoningEffortProfile | undefined
  readonly tools: ReadonlyArray<WorkspaceTool>
  readonly evidenceBriefing?: string | undefined
}): string {
  const roleDirective = Match.value(options.subagentType).pipe(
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
    Match.exhaustive
  )

  const toolNames = options.tools.map((t) => t.name).join(", ")
  const lines = [
    roleDirective,
    `Available tools: ${toolNames.length > 0 ? toolNames : "(none)"}.`,
    "You cannot spawn further subagents. Complete your assigned brief directly and return a clear, self-contained final report for the parent agent.",
    PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
    `Assigned task: ${options.description}`,
    `Workspace root: ${options.cwd}`,
    `Active model: ${options.endpoint.model}`,
    `Provider: ${options.endpoint.provider} (mode: ${options.mode})`,
    `Reasoning effort: ${options.reasoningEffort ?? DEFAULT_REASONING_EFFORT}`
  ]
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
  const matched = matchCatalogModel(catalog, trimmed)
  if (matched) {
    if (matched.status === "local-installed") {
      return {
        ok: false,
        error: `Model '${matched.id}' is installed locally but not currently running. Switch to it first with /model ${matched.id}, or omit 'model' to inherit ${parentEndpoint.model}.`
      }
    }
    return { ok: true, endpoint: optionToEndpoint(matched) }
  }
  const knownCloud = resolveKnownCloudModel(trimmed)
  if (knownCloud) {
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
          : `Subagent model '${knownCloud.id}' (${knownCloud.label}) requires OpenAgents Cloud login. Run /login (or \`psi login\`) to use Neon or Carbon via OpenAgents Cloud.`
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
  if (type && desc.length > 0) {
    return `${type}: ${desc}`
  }
  if (desc.length > 0) {
    return desc
  }
  return type ?? ""
}

function createChildAbortController(): AbortController {
  return new AbortController()
}

function streamIntoSubagentRecord(
  record: SubagentRecord,
  prompt: string,
  registry: SubagentRegistry | undefined,
  hooks: SubagentRuntimeHooks
): Effect.Effect<{
  readonly ok: boolean
  readonly error?: string | undefined
  readonly finalText: string
  readonly mutated: boolean
  readonly turnTools: number
  readonly turnTokens: number
}> {
  return Effect.gen(function* () {
    const childAbort = registry ? registry.resetAbort(record) : createChildAbortController()
    record.abortController = childAbort
    record.status = "running"
    record.endTime = undefined
    record.entries.push({ kind: "prompt", text: prompt })

    const onParentAbort = (): void => {
      childAbort.abort()
    }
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
      record.progressSummary = detail
      if (instantActivity !== undefined && !hasAiSummary) {
        record.activitySummary = instantActivity
      }
      hooks.onProgress?.(detail)
      notify(true)
    }

    const summarizer = record.summaryEndpoint
      ? new SubagentLiveSummarizer({
          record,
          endpoint: record.summaryEndpoint,
          singleSlotLocal: record.summarySingleSlot ?? false,
          signal: childAbort.signal,
          fetchImpl: hooks.fetchImpl,
          onUpdate: (update) => {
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

    record.purposeSummary =
      record.purposeSummary ?? condensePurposeSummary(record.description, record.prompt)
    emitProgress(`${record.subagentType} · Working…`, "Starting up")

    const outcome = yield* record.session
      .streamTurn(prompt, {
        signal: childAbort.signal,
        fetchImpl: hooks.fetchImpl
      })
      .pipe(
        Stream.runForEach((event) =>
          Effect.sync(() => {
            ChatTurnEvent.match(event, {
              ReasoningDelta: ({ text }) => {
                if (!activeThinking) {
                  activeThinking = {
                    kind: "thinking",
                    text: "",
                    startedAt: Date.now(),
                    finalized: false
                  }
                  record.entries.push(activeThinking)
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
                  record.entries.push(activeReply)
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
                record.entries.push(entry)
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
              SystemOneNotice: ({ summary }) => {
                emitProgress(summary)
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
                  record.entries.push({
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
                  record.entries.push({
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
                  record.entries.push({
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
        record.entries.push({ kind: "error", text: outcome.error })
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
  })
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
            "Invalid `agent` tool arguments. Required: `description` (non-empty string) and `prompt` (non-empty string). Optional: `subagent_type` ('explore' | 'plan' | 'general'), `model` (string), `max_turns` (optional positive number; omit for unlimited)."
        }
      }

      const args = parsed.value
      const subagentType: SubagentType = args.subagent_type ?? "general"
      const maxTurns = clampMaxTurns(args.max_turns)
      const parentEndpoint = deps.getEndpoint()
      const resolvedEndpoint = resolveSubagentEndpoint(
        args.model,
        parentEndpoint,
        deps.getCatalog(),
        {
          defaultSubagentModel: deps.getDefaultSubagentModel?.(),
          cloudAuth: deps.getCloudAuth?.(),
          mode: deps.getMode()
        }
      )
      if (!resolvedEndpoint.ok) {
        return {
          ok: false,
          preview: "model unavailable",
          content: resolvedEndpoint.error
        }
      }

      subagentSequence += 1
      const subagentId = `subagent-${subagentSequence}`
      const cwd = deps.getCwd()
      const mode = deps.getMode()
      const effectiveEffort = resolveSubagentReasoningEffort(
        args.reasoning_effort,
        deps.getParentReasoningEffort?.() ?? DEFAULT_REASONING_EFFORT,
        deps.getDefaultSubagentEffort?.()
      )
      const childTools = selectSubagentTools(deps.getBaseTools(), subagentType)
      const systemPrompt = buildSubagentSystemPrompt({
        subagentType,
        description: args.description,
        cwd,
        endpoint: resolvedEndpoint.endpoint,
        mode,
        reasoningEffort: effectiveEffort,
        tools: childTools,
        evidenceBriefing: deps.getEvidenceBriefing?.()
      })

      const childSession = deps.createChildSession({
        endpoint: resolvedEndpoint.endpoint,
        systemPrompt,
        catalog: deps.getCatalog(),
        mode,
        reasoningEffort: effectiveEffort,
        tools: childTools,
        cwd,
        maxToolRounds: maxTurns,
        depth: deps.getDepth() + 1
      })

      const startedAt = Date.now()
      const purposeSummary = condensePurposeSummary(args.description, args.prompt)
      const selectedSummary = selectSubagentSummaryEndpoint({
        subagentEndpoint: resolvedEndpoint.endpoint,
        catalog: deps.getCatalog(),
        mode,
        cloudAuth: deps.getCloudAuth?.()
      })
      const record: SubagentRecord = deps.registry
        ? deps.registry.createRecord({
            id: subagentId,
            subagentType,
            description: args.description,
            purposeSummary,
            activitySummary: "Starting up",
            prompt: args.prompt,
            model: resolvedEndpoint.endpoint.model,
            reasoningEffort: effectiveEffort,
            startTime: startedAt,
            status: "running",
            progressSummary: args.description,
            session: childSession,
            summaryEndpoint: selectedSummary.endpoint,
            summarySingleSlot: selectedSummary.singleSlotLocal
          })
        : {
            id: subagentId,
            subagentType,
            description: args.description,
            purposeSummary,
            activitySummary: "Starting up",
            prompt: args.prompt,
            model: resolvedEndpoint.endpoint.model,
            reasoningEffort: effectiveEffort,
            startTime: startedAt,
            status: "running",
            progressSummary: args.description,
            toolCount: 0,
            tokenCount: 0,
            dismissed: false,
            entries: [],
            abortController: createChildAbortController(),
            session: childSession,
            summaryEndpoint: selectedSummary.endpoint,
            summarySingleSlot: selectedSummary.singleSlotLocal
          }

      const runResult = yield* streamIntoSubagentRecord(record, args.prompt, deps.registry, hooks)
      const durationMs = Date.now() - startedAt

      if (!runResult.ok) {
        return {
          ok: false,
          mutated: runResult.mutated,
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

      const tokenPart =
        runResult.turnTokens > 0 ? ` · ${runResult.turnTokens.toLocaleString("en-US")} tok` : ""
      const preview = `${formatToolCount(runResult.turnTools)}${tokenPart}`
      const content = [
        `<subagent_result id="${subagentId}" type="${subagentType}" description="${args.description.replaceAll('"', "'")}" model="${resolvedEndpoint.endpoint.model}" reasoning_effort="${effectiveEffort}" tools="${runResult.turnTools}" tokens="${runResult.turnTokens}" duration_ms="${durationMs}">`,
        boundedReport,
        "</subagent_result>"
      ].join("\n")

      return {
        ok: true,
        mutated: runResult.mutated,
        preview,
        content
      }
    })

  return {
    name: AGENT_TOOL_NAME,
    description:
      "Delegate a focused subtask to an isolated Psionic Code subagent with its own context window and workspace tools. Use `subagent_type: 'explore'` (read-only) for codebase search/analysis, `'plan'` (read-only) for architecture plans, or `'general'` (read/write/shell) for implementation. Multiple `agent` calls in one turn run in parallel.",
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
            "Specialized subagent profile: 'explore' (read-only research), 'plan' (read-only architecture), or 'general' (full read/write/shell worker). Defaults to 'general'.",
          enum: ["general", "explore", "plan"]
        },
        model: {
          type: "string",
          description:
            "Optional model override from the active catalog or OpenAgents Cloud (e.g. 'neon' / 'google/gemini-4-neon', 'carbon' / 'google/gemini-4-carbon', 'inherit', or any catalog model ID). Omit to use the configured default subagent model or inherit the parent model."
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
        }
      },
      required: ["description", "prompt"]
    },
    readOnly: false,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => deps.getDepth() < 1,
    isConcurrencySafe: () => true,
    isReadOnly: () => false,
    isDestructive: () => false,
    summarizeArgs: formatSubagentSummary,
    executeRaw: (rawArgs, context) => executeWithHooks(rawArgs, context),
    executeWithHooks
  }
}

export function isSubagentTool(tool: WorkspaceTool): tool is SubagentWorkspaceTool {
  return tool.name === AGENT_TOOL_NAME && "executeWithHooks" in tool
}
