import * as Effect from "effect/Effect"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  FORK_CHILD_LINEAGE_TAG,
  FORK_PLACEHOLDER_TOOL_RESULT,
  buildPastChatSubagentSystemPrompt,
  buildVerifySubagentSystemPrompt
} from "../../harness/subagentArchetypes.ts"
import type { ToolWireDefinition, WorkspaceTool } from "../../tools/workspaceTools.ts"
import { makeAgentId, type AgentId } from "../contracts.ts"
import {
  DEFAULT_REASONING_EFFORT,
  GIT_SAFETY_AND_REVERSIBILITY_RULES,
  LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER,
  PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
  ReasoningEffortProfile,
  buildOpenAgentsCloudEndpoint,
  isLocalOnlyModelEndpoint,
  isSupportedLocalMistral5NanoModel,
  isSupportedLocalModel,
  isSupportedLocalMuseGlimmerModel,
  isSupportedLocalPq4aModel,
  matchCatalogModel,
  optionToEndpoint,
  probeEndpointServerInfo,
  resolveCanonicalLocalPsionicEndpoint,
  resolveKnownCloudModel,
  seedPsionicPromptPrefix,
  stripSystemPromptDynamicBoundary,
  supportsMaxNewTokensZeroPrefixSeed,
  waitForActiveAgentToolStreamEnd,
  type AvailableModelOption,
  type ChatEndpoint,
  type ChatMessage,
  type ExecutionMode,
  type ProviderRuntimeAdapter
} from "../providers/index.ts"
import { resolveSessionsDir } from "../transcript/index.ts"
import {
  AgentSummaryArgsJson,
  DEFAULT_SUBAGENT_MAX_TURNS,
  MAX_CROSS_MODEL_RELAY_MSG_CHARS,
  MIN_SUBAGENT_MAX_TURNS,
  SubagentReasoningEffortArg,
  SubagentType,
  condensePurposeSummary,
  isBuiltInSubagentType,
  isSubagentProfileReadOnlyInternal,
  selectSubagentSummaryEndpoint,
  type BuiltPsionicForkContext,
  type CustomAgentProfileLike,
  type PsionicParentForkSnapshot,
  type SubagentCloudAuthLike,
  type SubagentRecord
} from "./subagentLiveSummary.ts"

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

  steerActiveForeground(prompt: string): number {
    const trimmed = prompt.trim()
    if (trimmed.length === 0) return 0
    let steered = 0
    for (const record of this.records.values()) {
      if (
        !record.dismissed &&
        record.status === "running" &&
        record.taskId === undefined &&
        typeof record.session?.steer === "function"
      ) {
        record.session.steer(trimmed)
        steered += 1
      }
    }
    return steered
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
        // Ignore stop callback errors.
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
      startedAtMs: input.startedAtMs ?? input.startTime,
      lastActivityAt: input.lastActivityAt ?? input.startTime,
      purposeSummary:
        input.purposeSummary ?? condensePurposeSummary(input.description, input.prompt),
      toolCount: 0,
      tokenCount: 0,
      dismissed: false,
      entries: [],
      abortController: new AbortController()
    }
    this.register(record)
    return record
  }

  retireAfterTurnSync(
    targetTurn: number,
    options?: { readonly dismiss?: boolean | undefined }
  ): ReadonlyArray<AgentId> {
    const cutoff = Math.max(0, Math.floor(targetTurn))
    const retired: Array<AgentId> = []
    let changed = false
    for (const record of this.records.values()) {
      if ((record.turnNumber ?? 0) <= cutoff) continue
      retired.push(record.id)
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
          // Best-effort stop callback
        }
        const childTaskRt = (
          record.session as {
            readonly getTaskRuntime?: () => { readonly disposeSync?: () => void }
          }
        ).getTaskRuntime?.()
        try {
          childTaskRt?.disposeSync?.()
        } catch {
          // Best-effort child task runtime teardown
        }
        changed = true
      }
      if (options?.dismiss === true && !record.dismissed) {
        record.dismissed = true
        changed = true
      }
    }
    if (changed) {
      this.notify()
    }
    return retired
  }

  retireAfterTurnEffect(
    targetTurn: number,
    options?: { readonly dismiss?: boolean | undefined }
  ): Effect.Effect<ReadonlyArray<AgentId>> {
    const self = this
    return Effect.gen(function* () {
      const cutoff = Math.max(0, Math.floor(targetTurn))
      const retired: Array<AgentId> = []
      const drainTargets: Array<Effect.Effect<void>> = []
      let changed = false

      for (const record of self.records.values()) {
        if ((record.turnNumber ?? 0) <= cutoff) continue
        retired.push(record.id)
        const onDrain = record.onDrainEffect
        record.onDrainEffect = undefined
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
            // Best-effort stop callback
          }
          changed = true
        }
        if (options?.dismiss === true && !record.dismissed) {
          record.dismissed = true
          changed = true
        }
        if (onDrain) {
          drainTargets.push(onDrain().pipe(Effect.ignore))
        }
        const childTaskRt = (
          record.session as {
            readonly getTaskRuntime?: () => { readonly disposeEffect?: () => Effect.Effect<void> }
          }
        ).getTaskRuntime?.()
        if (childTaskRt?.disposeEffect) {
          drainTargets.push(childTaskRt.disposeEffect().pipe(Effect.ignore))
        }
      }

      if (changed) {
        self.notify()
      }

      if (drainTargets.length > 0) {
        yield* Effect.all(drainTargets, { concurrency: "unbounded", discard: true })
      }

      return retired
    })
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
  while (selectedMsgs.length > 1 && selectedMsgs[1]?.role === "tool") {
    selectedMsgs.splice(1, 1)
  }
  if (sameModel) {
    const lastMsg = selectedMsgs[selectedMsgs.length - 1]
    if (
      lastMsg &&
      lastMsg.role === "assistant" &&
      lastMsg.toolCalls &&
      lastMsg.toolCalls.length > 0
    ) {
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
  return { mode: "cross_model_relay", initialHistory: [], childPrompt: relayLines.join("\n") }
}

export function buildSubagentSystemPrompt(options: {
  readonly subagentType: SubagentType
  readonly customProfile?: CustomAgentProfileLike | undefined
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
      ? isSubagentProfileReadOnlyInternal(options.customProfile)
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
  if (requestedEffort === "inherit") return parentEffort
  if (requestedEffort !== undefined) return requestedEffort
  return defaultSubagentEffort ?? parentEffort
}

export interface ResolveSubagentEndpointOptions {
  readonly defaultSubagentModel?: string | undefined
  readonly cloudAuth?: SubagentCloudAuthLike | undefined
  readonly mode?: ExecutionMode | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly runtimeAdapter?: ProviderRuntimeAdapter | undefined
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
  const runtimeAdapter = options.runtimeAdapter ?? LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER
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
      if (
        isLocalSubagentEndpoint({
          provider: matched.provider,
          model: matched.id,
          status: matched.status
        })
      ) {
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
    if (!runtimeAdapter.cloud.cloudEnabled) {
      try {
        runtimeAdapter.assertLocalPsionicEndpointUrl(resolved.baseUrl, { context: "subagent" })
      } catch {
        return { ok: true, endpoint: parentEndpoint }
      }
    }
    return { ok: true, endpoint: resolved }
  }
  const knownCloud = resolveKnownCloudModel(trimmed)
  if (knownCloud) {
    if (!runtimeAdapter.cloud.cloudEnabled) {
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
        endpoint: buildOpenAgentsCloudEndpoint(
          options.cloudAuth,
          knownCloud.id,
          options.env,
          runtimeAdapter
        )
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
  return { ok: true, endpoint: { ...parentEndpoint, model: trimmed } }
}

export function clampMaxTurns(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) {
    return DEFAULT_SUBAGENT_MAX_TURNS
  }
  return Math.max(MIN_SUBAGENT_MAX_TURNS, Math.round(value))
}

export function formatToolCount(count: number): string {
  return count === 1 ? "1 tool" : `${count} tools`
}

export function formatSubagentSummary(raw: string): string {
  const decoded = Schema.decodeOption(AgentSummaryArgsJson)(raw.trim() || "{}")
  if (Option.isNone(decoded)) return ""
  const type = decoded.value.subagent_type?.trim()
  const desc = decoded.value.description?.trim() ?? decoded.value.prompt?.trim().slice(0, 48) ?? ""
  const wtSuffix = decoded.value.isolation === "worktree" ? " [worktree]" : ""
  if (type && desc.length > 0) return `${type}: ${desc}${wtSuffix}`
  if (desc.length > 0) return `${desc}${wtSuffix}`
  return `${type ?? ""}${wtSuffix}`
}

export function createChildAbortController(): AbortController {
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
    return { inUse: bucket?.inUse ?? 0, queued: bucket?.queue.length ?? 0 }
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

export function acquireLocalEndpointSlotEffect(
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
  readonly runtimeAdapter: ProviderRuntimeAdapter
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

async function flushSubagentPrefixSeedBatch(batch: PendingSubagentPrefixSeedBatch): Promise<void> {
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
  let supported = supportsMaxNewTokensZeroPrefixSeed(
    first.endpoint,
    first.catalog,
    first.runtimeAdapter
  )
  if (supported === "unknown") {
    const summary = await probeEndpointServerInfo(
      first.endpoint.baseUrl,
      first.endpoint.apiKey,
      first.fetchImpl,
      500,
      first.endpoint.headers,
      first.runtimeAdapter
    ).catch(() => undefined)
    supported = summary?.capabilities?.maxNewTokensZero === true
  }
  if (supported !== true) {
    for (const p of active) p.resolve(false)
    return
  }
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
      timeoutMs: 10_000,
      runtimeAdapter: chosen.runtimeAdapter
    })
    seeded = res.ok && !res.skipped
  } catch {
    seeded = false
  }
  for (const p of active) {
    p.resolve(seeded)
  }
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
  readonly runtimeAdapter?: ProviderRuntimeAdapter | undefined
}): Promise<boolean> {
  const runtimeAdapter = input.runtimeAdapter ?? LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER
  if (
    input.signal?.aborted ||
    input.endpoint.protocol === "anthropic" ||
    supportsMaxNewTokensZeroPrefixSeed(input.endpoint, input.catalog, runtimeAdapter) === false
  ) {
    return false
  }
  await waitForActiveAgentToolStreamEnd(input.endpoint.baseUrl, {
    maxWaitMs: 2_500,
    signal: input.signal,
    runtimeAdapter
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
      runtimeAdapter,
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

export function bindSubagentRuntime(adapter: ProviderRuntimeAdapter) {
  return Object.freeze({
    selectSubagentSummaryEndpoint: (
      options: Omit<Parameters<typeof selectSubagentSummaryEndpoint>[0], "runtimeAdapter"> & {
        readonly runtimeAdapter?: ProviderRuntimeAdapter | undefined
      }
    ) =>
      selectSubagentSummaryEndpoint({
        ...options,
        runtimeAdapter: options.runtimeAdapter ?? adapter
      }),
    resolveSubagentEndpoint: (
      requestedModel: string | undefined,
      parentEndpoint: ChatEndpoint,
      catalog: ReadonlyArray<AvailableModelOption>,
      options: ResolveSubagentEndpointOptions = {}
    ) =>
      resolveSubagentEndpoint(requestedModel, parentEndpoint, catalog, {
        ...options,
        runtimeAdapter: options.runtimeAdapter ?? adapter
      }),
    coalesceAndSeedSubagentPrefix: (
      input: Omit<Parameters<typeof coalesceAndSeedSubagentPrefix>[0], "runtimeAdapter"> & {
        readonly runtimeAdapter?: ProviderRuntimeAdapter | undefined
      }
    ) =>
      coalesceAndSeedSubagentPrefix({
        ...input,
        runtimeAdapter: input.runtimeAdapter ?? adapter
      })
  })
}
