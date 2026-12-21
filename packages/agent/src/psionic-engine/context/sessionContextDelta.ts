/**
 * Pure session context delta tracking (`SessionContextDeltaTracker`), autonomous `/goal` &
 * `/rsi` & `/persistent` continuation evaluation, context breakdown aggregation, and transcript
 * history search/fork/list formatters for `PsionicEngine` (`TC-03` / `#14956`).
 */
import path from "node:path"
import * as Match from "effect/Match"
import type { WorkspaceTool } from "../../tools/workspaceTools.ts"
import {
  buildGoalBudgetLimitPrompt,
  buildGoalContinuationPrompt,
  buildPersistentFollowUpPrompt,
  formatGoalStatusLabel,
  type GoalStore
} from "../GoalService.ts"
import type {
  AvailableModelOption,
  ChatEndpoint,
  ChatMessage,
  ChatToolCall,
  ExecutionMode
} from "../providers/index.ts"
import {
  buildRsiBudgetLimitPrompt,
  buildRsiContinuationPrompt,
  type RsiLoopStore
} from "../rsi/index.ts"
import { listSavedSessions, type SessionTranscriptWriter } from "../transcript/index.ts"
import type { AutonomousContinuationStep } from "../turn/turnHelpers.ts"
import { calculateContextBreakdown, type ContextBreakdownReport } from "./contextBreakdown.ts"
import type { DiscoveredInstructionFile } from "./workspaceInstructions.ts"

export interface SessionContextDeltaSnapshot {
  readonly invokedSkillsBlock: string
  readonly dynamicCatalogBlock: string
  readonly gotchasBlock: string
  readonly goalBlock: string
  readonly rsiBlock: string
  readonly persistentModeBlock: string
  readonly delegationBlock: string
  readonly outputStyleBlock: string
  readonly verifiedMemoryBlock: string
  readonly workspaceInstructionsBlock: string
  readonly coordinatorBlock: string
  readonly containerBindingBlock: string
  readonly activeProfileBlock: string
}

function canonicalizeForDeltaCompare(value: string): string {
  return value
    .trim()
    .replace(/<<<(\/?)untrusted_([a-z0-9_]+)_[0-9a-f]{8,32}>>>/gi, "<<<$1untrusted_$2>>>")
}

export function formatSessionContextDeltaBlock(
  previous: SessionContextDeltaSnapshot,
  current: SessionContextDeltaSnapshot
): string {
  const changedSections: Array<string> = []
  const bodyBlocks: Array<string> = []
  const pushIfChanged = (
    sectionName: string,
    prevVal: string,
    curVal: string,
    render: (trimmedCur: string) => string
  ): void => {
    const p = canonicalizeForDeltaCompare(prevVal)
    const c = canonicalizeForDeltaCompare(curVal)
    if (p !== c) {
      changedSections.push(sectionName)
      bodyBlocks.push(render(curVal.trim()))
    }
  }
  pushIfChanged(
    "invoked_skills",
    previous.invokedSkillsBlock,
    current.invokedSkillsBlock,
    (c) => c || "<invoked_skills>\n(all invoked skills cleared)\n</invoked_skills>"
  )
  pushIfChanged(
    "dynamic_tool_catalog",
    previous.dynamicCatalogBlock,
    current.dynamicCatalogBlock,
    (c) =>
      `<dynamic_tool_catalog_update>\n${c || "(all dynamic tool namespaces disconnected)"}\n</dynamic_tool_catalog_update>`
  )
  pushIfChanged(
    "gotchas",
    previous.gotchasBlock,
    current.gotchasBlock,
    (c) =>
      c || "<compaction_immune_gotchas>\n(pinned gotchas cleared)\n</compaction_immune_gotchas>"
  )
  const prevGoalCombined = [previous.persistentModeBlock, previous.goalBlock]
    .map((s) => s.trim())
    .filter(Boolean)
    .join("\n\n")
  const curGoalCombined = [current.persistentModeBlock, current.goalBlock]
    .map((s) => s.trim())
    .filter(Boolean)
    .join("\n\n")
  pushIfChanged(
    "goal_status",
    prevGoalCombined,
    curGoalCombined,
    (c) => c || "<active_goal_update>(goal cleared or completed)</active_goal_update>"
  )
  pushIfChanged(
    "rsi_status",
    previous.rsiBlock,
    current.rsiBlock,
    (c) => c || "<active_rsi_update>(RSI loop cleared or completed)</active_rsi_update>"
  )
  pushIfChanged(
    "delegation_policy",
    previous.delegationBlock,
    current.delegationBlock,
    (c) => c || "<delegation_policy_update>(delegation policy cleared)</delegation_policy_update>"
  )
  pushIfChanged(
    "output_style",
    previous.outputStyleBlock,
    current.outputStyleBlock,
    (c) => c || '<output_style name="default">(output style reset to default)</output_style>'
  )
  pushIfChanged(
    "verified_memory",
    previous.verifiedMemoryBlock,
    current.verifiedMemoryBlock,
    (c) =>
      c ||
      "# Active Verified Memory Facts\n(all prior verified memory facts in this scope were cleared)"
  )
  pushIfChanged(
    "workspace_instructions",
    previous.workspaceInstructionsBlock,
    current.workspaceInstructionsBlock,
    (c) =>
      c || "<workspace_instructions>\n(workspace instructions cleared)\n</workspace_instructions>"
  )
  pushIfChanged(
    "coordinator_mode",
    previous.coordinatorBlock,
    current.coordinatorBlock,
    (c) => c || "<coordinator_mode_update>(coordinator mode disabled)</coordinator_mode_update>"
  )
  pushIfChanged(
    "container_binding",
    previous.containerBindingBlock,
    current.containerBindingBlock,
    (c) => c || "[Active Terminal-Bench Container: unbound]"
  )
  pushIfChanged(
    "agent_profile",
    previous.activeProfileBlock,
    current.activeProfileBlock,
    (c) => c || "<agent_profile_update>(agent profile cleared)</agent_profile_update>"
  )
  if (changedSections.length === 0) return ""
  return [
    "<system-reminder>",
    `<context-delta sections="${changedSections.join(",")}">`,
    "The following session context sections changed since the previous turn and supersede earlier values:",
    "",
    bodyBlocks.join("\n\n"),
    "</context-delta>",
    "</system-reminder>"
  ].join("\n")
}

function extractLastXmlTagBlock(text: string, openPrefix: string, closeTag: string): string {
  const startIdx = text.lastIndexOf(openPrefix)
  if (startIdx === -1) return ""
  const endIdx = text.indexOf(closeTag, startIdx)
  if (endIdx === -1) return ""
  return text.slice(startIdx, endIdx + closeTag.length)
}

export function reconstructContextDeltaBaselineFromTranscript(
  sentSystemPrompt: string,
  history: ReadonlyArray<ChatMessage>,
  currentAtRestore: SessionContextDeltaSnapshot
): SessionContextDeltaSnapshot {
  const deltaBlocks: Array<string> = []
  const deltaRe = /<context-delta\b[^>]*>([\s\S]*?)<\/context-delta>/g
  for (const msg of history) {
    if (msg.role !== "user") continue
    let m = deltaRe.exec(msg.content)
    while (m !== null) {
      if (m[1]) deltaBlocks.push(m[1])
      m = deltaRe.exec(msg.content)
    }
  }
  const combinedText = [sentSystemPrompt, ...deltaBlocks].join("\n\n")
  const resolveTagged = (openPrefix: string, closeTag: string, clearedMarker?: string): string => {
    for (let i = deltaBlocks.length - 1; i >= 0; i -= 1) {
      const d = deltaBlocks[i]!
      if (clearedMarker && d.includes(clearedMarker)) return ""
      const extracted = extractLastXmlTagBlock(d, openPrefix, closeTag)
      if (extracted.length > 0) return extracted
    }
    return extractLastXmlTagBlock(sentSystemPrompt, openPrefix, closeTag)
  }
  const canonicalCombined = canonicalizeForDeltaCompare(combinedText)
  const resolveUntagged = (
    currentVal: string,
    headerMarker: string,
    clearedMarker: string
  ): string => {
    for (let i = deltaBlocks.length - 1; i >= 0; i -= 1) {
      const d = deltaBlocks[i]!
      if (d.includes(clearedMarker)) return ""
    }
    const trimmed = canonicalizeForDeltaCompare(currentVal)
    if (trimmed.length > 0 && canonicalCombined.includes(trimmed)) {
      return currentVal
    }
    if (trimmed.length === 0 && combinedText.includes(headerMarker)) {
      return headerMarker
    }
    return ""
  }
  const rawOutputStyle = resolveTagged(
    "<output_style",
    "</output_style>",
    "(output style reset to default)"
  )
  return {
    invokedSkillsBlock: resolveTagged(
      "<invoked_skills",
      "</invoked_skills>",
      "(all invoked skills cleared)"
    ),
    dynamicCatalogBlock: resolveTagged(
      "<dynamic_tool_catalog",
      "</dynamic_tool_catalog>",
      "(all dynamic tool namespaces disconnected)"
    ),
    gotchasBlock: resolveTagged(
      "<compaction_immune_gotchas",
      "</compaction_immune_gotchas>",
      "(pinned gotchas cleared)"
    ),
    goalBlock: resolveUntagged(
      currentAtRestore.goalBlock,
      "<goal_objective>",
      "<active_goal_update>"
    ),
    rsiBlock: resolveUntagged(currentAtRestore.rsiBlock, "<rsi_loop>", "<active_rsi_update>"),
    persistentModeBlock: resolveUntagged(
      currentAtRestore.persistentModeBlock,
      "<persistent_mode>",
      "<active_goal_update>"
    ),
    delegationBlock:
      currentAtRestore.delegationBlock.trim().length > 0 &&
      combinedText.includes(currentAtRestore.delegationBlock.trim()) &&
      !deltaBlocks.some((d) => d.includes("<delegation_policy_update>"))
        ? currentAtRestore.delegationBlock
        : resolveTagged("<delegation_policy", "</delegation_policy>", "<delegation_policy_update>"),
    outputStyleBlock: rawOutputStyle,
    verifiedMemoryBlock: resolveUntagged(
      currentAtRestore.verifiedMemoryBlock,
      "# Active Verified Memory Facts",
      "(all prior verified memory facts in this scope were cleared)"
    ),
    workspaceInstructionsBlock: resolveTagged(
      "<workspace_instructions",
      "</workspace_instructions>",
      "(workspace instructions cleared)"
    ),
    coordinatorBlock: resolveUntagged(
      currentAtRestore.coordinatorBlock,
      "[Coordinator Mode]",
      "<coordinator_mode_update>"
    ),
    containerBindingBlock: resolveUntagged(
      currentAtRestore.containerBindingBlock,
      "[Active Terminal-Bench Container]",
      "[Active Terminal-Bench Container: unbound]"
    ),
    activeProfileBlock: resolveTagged(
      "<agent_profile",
      "</agent_profile>",
      "<agent_profile_update>"
    )
  }
}

export class SessionContextDeltaTracker {
  private lastSnapshot: SessionContextDeltaSnapshot | undefined = undefined

  hasBaseline(): boolean {
    return this.lastSnapshot !== undefined
  }
  getBaseline(): SessionContextDeltaSnapshot | undefined {
    return this.lastSnapshot
  }
  seedBaseline(snapshot: SessionContextDeltaSnapshot): void {
    this.lastSnapshot = snapshot
  }
  consumeDelta(current: SessionContextDeltaSnapshot): string {
    if (!this.lastSnapshot) {
      this.lastSnapshot = current
      return ""
    }
    const delta = formatSessionContextDeltaBlock(this.lastSnapshot, current)
    this.lastSnapshot = current
    return delta
  }
  reset(): void {
    this.lastSnapshot = undefined
  }
}

export interface TodoListLike {
  list(): ReadonlyArray<{
    readonly id: string
    readonly content: string
    readonly status: "pending" | "in_progress" | "completed" | "cancelled"
  }>
}

export function evaluateAutonomousContinuation(deps: {
  readonly delta: {
    readonly tokensDelta: number
    readonly elapsedSeconds: number
    readonly emptyResponse: boolean
    readonly wasInterrupted: boolean
  }
  readonly goalStore: GoalStore
  readonly rsiStore: RsiLoopStore
  readonly todoStore: TodoListLike
  readonly persistentMode: boolean
  readonly maxGoalContinuations: number
  readonly persistentFollowUpTurns: number
}): { readonly step: AutonomousContinuationStep; readonly nextPersistentFollowUpTurns: number } {
  const { delta } = deps
  const currentGoal = deps.goalStore.getGoal()
  if (currentGoal) {
    if (delta.wasInterrupted) {
      if (currentGoal.status === "active") deps.goalStore.setStatus("paused")
      return {
        step: { kind: "stop", reason: "Goal paused by user interrupt." },
        nextPersistentFollowUpTurns: deps.persistentFollowUpTurns
      }
    }
    const accounted = deps.goalStore.accountTurnUsage({
      tokensDelta: delta.tokensDelta,
      elapsedSeconds: delta.elapsedSeconds,
      emptyResponse: delta.emptyResponse
    })
    const updated = accounted.goal
    if (!updated) {
      return {
        step: { kind: "stop", reason: "Goal cleared." },
        nextPersistentFollowUpTurns: deps.persistentFollowUpTurns
      }
    }
    if (accounted.transitionedToBudgetLimited) {
      return {
        step: {
          kind: "goal-budget-wrapup",
          prompt: buildGoalBudgetLimitPrompt(updated),
          goal: updated
        },
        nextPersistentFollowUpTurns: deps.persistentFollowUpTurns
      }
    }
    if (accounted.transitionedToBlockedOnEmpty) {
      return {
        step: { kind: "stop", reason: "Goal marked stalled after consecutive empty responses." },
        nextPersistentFollowUpTurns: deps.persistentFollowUpTurns
      }
    }
    if (updated.status !== "active") {
      return {
        step: { kind: "stop", reason: `Goal ${formatGoalStatusLabel(updated.status)}.` },
        nextPersistentFollowUpTurns: deps.persistentFollowUpTurns
      }
    }
    if (updated.continuationTurns >= deps.maxGoalContinuations) {
      deps.goalStore.setStatus("paused")
      return {
        step: {
          kind: "stop",
          reason: `Goal paused after reaching max continuation limit (${deps.maxGoalContinuations}). Resume with /goal resume.`
        },
        nextPersistentFollowUpTurns: deps.persistentFollowUpTurns
      }
    }
    return {
      step: {
        kind: "goal-continuation",
        prompt: buildGoalContinuationPrompt(updated),
        goal: updated
      },
      nextPersistentFollowUpTurns: deps.persistentFollowUpTurns
    }
  }

  const currentRsi = deps.rsiStore.getLoop()
  if (currentRsi) {
    if (delta.wasInterrupted) {
      if (currentRsi.status === "active") deps.rsiStore.setStatus("paused")
      return {
        step: { kind: "stop", reason: "RSI loop paused by user interrupt." },
        nextPersistentFollowUpTurns: deps.persistentFollowUpTurns
      }
    }
    const accounted = deps.rsiStore.accountTurn({
      tokensUsed: delta.tokensDelta,
      elapsedSeconds: delta.elapsedSeconds,
      isContinuation: currentRsi.status === "active",
      emptyResponse: delta.emptyResponse
    })
    const updated = accounted.loop
    if (!updated) {
      return {
        step: { kind: "stop", reason: "RSI loop cleared." },
        nextPersistentFollowUpTurns: deps.persistentFollowUpTurns
      }
    }
    if (accounted.transitionedToBudgetLimited) {
      return {
        step: {
          kind: "rsi-budget-wrapup",
          prompt: buildRsiBudgetLimitPrompt(updated),
          loop: updated
        },
        nextPersistentFollowUpTurns: deps.persistentFollowUpTurns
      }
    }
    if (accounted.transitionedToBlockedOnEmpty) {
      return {
        step: {
          kind: "stop",
          reason: "RSI loop marked blocked after consecutive empty responses."
        },
        nextPersistentFollowUpTurns: deps.persistentFollowUpTurns
      }
    }
    if (updated.status !== "active") {
      return {
        step: { kind: "stop", reason: `RSI loop ${updated.status}.` },
        nextPersistentFollowUpTurns: deps.persistentFollowUpTurns
      }
    }
    if (updated.continuationTurns >= deps.maxGoalContinuations) {
      deps.rsiStore.setStatus("paused")
      return {
        step: {
          kind: "stop",
          reason: `RSI loop paused after reaching max shift continuation limit (${deps.maxGoalContinuations}). Resume with /rsi resume.`
        },
        nextPersistentFollowUpTurns: deps.persistentFollowUpTurns
      }
    }
    return {
      step: {
        kind: "rsi-continuation",
        prompt: buildRsiContinuationPrompt(updated),
        loop: updated
      },
      nextPersistentFollowUpTurns: deps.persistentFollowUpTurns
    }
  }

  if (deps.persistentMode && !delta.wasInterrupted && !delta.emptyResponse) {
    const openTodos = deps.todoStore
      .list()
      .filter((item) => item.status === "pending" || item.status === "in_progress")
    if (openTodos.length > 0 && deps.persistentFollowUpTurns < deps.maxGoalContinuations) {
      return {
        step: {
          kind: "persistent-followup",
          prompt: buildPersistentFollowUpPrompt(openTodos.map((item) => item.content))
        },
        nextPersistentFollowUpTurns: deps.persistentFollowUpTurns + 1
      }
    }
  }
  return { step: { kind: "stop", reason: "Turn finished." }, nextPersistentFollowUpTurns: 0 }
}

export function buildSessionContextBreakdown(deps: {
  readonly visibleTools: ReadonlyArray<WorkspaceTool>
  readonly dynamicTools: ReadonlyArray<WorkspaceTool>
  readonly workspaceInstructions: ReadonlyArray<DiscoveredInstructionFile>
  readonly memoryPromptSectionSnapshot: string
  readonly skills: ReadonlyArray<{ readonly name: string; readonly description: string }>
  readonly invokedSkills: ReadonlyMap<string, { readonly content: string }>
  readonly contextWindowTokens: number
  readonly endpoint: ChatEndpoint
  readonly systemPrompt: string
  readonly history: ReadonlyArray<ChatMessage>
}): ContextBreakdownReport {
  const builtinTools = deps.visibleTools
    .filter((t) => t.origin !== "mcp")
    .map((t) => ({
      name: t.name,
      description: t.description,
      parameters: t.parameters,
      origin: t.origin
    }))
  const mcpTools = [
    ...deps.visibleTools.filter((t) => t.origin === "mcp"),
    ...deps.dynamicTools.filter((t) => t.origin === "mcp")
  ].map((t) => ({
    name: t.name,
    description: t.description,
    parameters: t.parameters,
    origin: t.origin
  }))
  const memoryInstructions = [
    ...deps.workspaceInstructions.map((inst) => ({
      label: inst.relativePath || path.basename(inst.filePath),
      path: inst.filePath,
      content: inst.content
    })),
    ...(deps.memoryPromptSectionSnapshot.trim().length > 0
      ? [
          {
            label: "Verified memory",
            path: "memory://verified",
            content: deps.memoryPromptSectionSnapshot
          }
        ]
      : [])
  ]
  const skills = deps.skills.map((s) => ({
    name: s.name,
    description: s.description,
    content: deps.invokedSkills.get(s.name)?.content
  }))
  return calculateContextBreakdown({
    contextWindowTokens: deps.contextWindowTokens,
    model: deps.endpoint.model,
    provider: deps.endpoint.provider,
    systemPrompt: deps.systemPrompt,
    toolDefinitions: builtinTools,
    mcpTools,
    memoryInstructions,
    skills,
    messages: deps.history
  })
}

export function forkSessionHistoryToTranscript(
  history: ReadonlyArray<ChatMessage>,
  nextTranscript: SessionTranscriptWriter,
  contextNotes?: { readonly version: 1; readonly text: string; readonly updatedAt: string },
  todos?: ReadonlyArray<{
    readonly id: string
    readonly content: string
    readonly status: "pending" | "in_progress" | "completed" | "cancelled"
    readonly priority?: "high" | "medium" | "low" | undefined
  }>
): void {
  if (contextNotes && contextNotes.text.trim().length > 0) {
    nextTranscript.recordContextNotes?.(contextNotes)
  }
  if (todos && todos.length > 0) {
    nextTranscript.recordTodoSnapshot?.(todos)
  }
  let turnNum = 0
  let roundNum = 0
  const pendingToolCalls = new Map<string, ChatToolCall>()
  for (const msg of history) {
    if (msg.role === "user") {
      turnNum += 1
      roundNum = 0
      pendingToolCalls.clear()
      nextTranscript.recordUserPrompt(turnNum, msg.content)
    } else if (msg.role === "assistant") {
      roundNum += 1
      const hasToolCalls = msg.toolCalls !== undefined && msg.toolCalls.length > 0
      pendingToolCalls.clear()
      if (hasToolCalls && msg.toolCalls) {
        for (const call of msg.toolCalls) pendingToolCalls.set(call.id, call)
      }
      nextTranscript.recordAssistantTurn({
        turn: Math.max(1, turnNum),
        text: msg.content,
        reasoning: msg.reasoningContent ?? "",
        rounds: roundNum,
        forcedSynthesis: false,
        ...(hasToolCalls && msg.toolCalls ? { toolCalls: msg.toolCalls } : {}),
        ...(msg.thoughtSignature ? { thoughtSignature: msg.thoughtSignature } : {}),
        ...(msg.thoughtSignatureModelId
          ? { thoughtSignatureModelId: msg.thoughtSignatureModelId }
          : {})
      })
    } else if (msg.role === "tool") {
      const call = msg.toolCallId ? pendingToolCalls.get(msg.toolCallId) : undefined
      const toolName = msg.toolName ?? call?.name ?? "tool"
      const toolId =
        msg.toolCallId ?? call?.id ?? `tool_${Math.max(1, turnNum)}_${Math.max(1, roundNum)}`
      const firstLine = msg.content.split("\n")[0]?.trim().slice(0, 120) ?? ""
      nextTranscript.recordToolCall({
        turn: Math.max(1, turnNum),
        round: Math.max(1, roundNum),
        id: toolId,
        name: toolName,
        arguments: call?.arguments ?? "{}",
        summary: "",
        deduped: false,
        ok: !msg.content.startsWith("Error:"),
        preview: firstLine,
        durationMs: 0,
        content: msg.content
      })
    }
  }
  nextTranscript.flushSync()
}

export function searchSessionTranscriptHistory(
  searchableHistory: ReadonlyArray<ChatMessage>,
  query: string
): string {
  const needle = query.trim().toLowerCase()
  if (needle.length === 0) return "Usage: /find <text>"
  const hits: Array<string> = []
  let turnNum = 0
  for (const msg of searchableHistory) {
    if (msg.role === "user") turnNum += 1
    const label = `#${Math.max(1, turnNum)} [${msg.role}]`
    for (const rawLine of msg.content.split("\n")) {
      if (rawLine.toLowerCase().includes(needle)) {
        hits.push(`  ${label} ${rawLine.trim().slice(0, 140)}`)
      }
    }
  }
  if (hits.length === 0) {
    return `No matches for "${query.trim()}" in ${searchableHistory.length} session message(s).`
  }
  const tail = hits.slice(-20)
  const header =
    hits.length > tail.length
      ? `Found ${hits.length} matches for "${query.trim()}" (showing last ${tail.length}):`
      : `Found ${hits.length} match${hits.length === 1 ? "" : "es"} for "${query.trim()}":`
  return [header, ...tail].join("\n")
}

export function formatSessionSavedList(
  cwd: string,
  currentTranscriptSessionId: string | undefined,
  homeDir?: string
): string {
  const sessions = listSavedSessions({ cwd, homeDir, limit: 12 })
  if (sessions.length === 0) return `No saved sessions found for ${cwd}.`
  const lines: Array<string> = [`Saved sessions for ${cwd}:`]
  for (let i = 0; i < sessions.length; i += 1) {
    const s = sessions[i]
    if (!s) continue
    const current = currentTranscriptSessionId === s.sessionId ? "*" : " "
    const shortId = s.sessionId.slice(-8)
    const tokPart = s.totalTokens > 0 ? ` · ${s.totalTokens.toLocaleString("en-US")} tok` : ""
    const promptPart = s.firstPrompt.length > 0 ? ` — "${s.firstPrompt}"` : ""
    lines.push(
      `${current} ${String(i + 1).padStart(2, " ")}. ${shortId} (${s.turns}t · ${s.model}${tokPart})${promptPart}`
    )
  }
  lines.push("")
  lines.push("Resume with: /resume <number|id|latest>   ·   CLI: psi resume [id]")
  return lines.join("\n")
}

export function formatSessionModelList(
  endpoint: ChatEndpoint,
  mode: ExecutionMode,
  catalog: ReadonlyArray<AvailableModelOption>
): string {
  const formatRow = (opt: AvailableModelOption, index: number): string => {
    const isCurrent = opt.id === endpoint.model && opt.baseUrl === endpoint.baseUrl
    const marker = isCurrent ? "*" : " "
    const tag = Match.value(opt.status).pipe(
      Match.when("local-installed", () => "[local · auto-boot]"),
      Match.when("not-installed", () => "[not installed · /models]"),
      Match.when("login-required", () => "[openagents · login required]"),
      Match.when("live", () => `[${opt.provider} · live]`),
      Match.when("cloud", () => `[${opt.provider}]`),
      Match.exhaustive
    )
    const labelPart = opt.label !== opt.id ? ` — ${opt.label}` : ""
    return `${marker} ${String(index + 1).padStart(2, " ")}. ${opt.id}${labelPart} ${tag}`
  }
  const lines: Array<string> = [`Active: ${endpoint.model} (${endpoint.provider} · mode: ${mode})`]
  const cloudIndices: Array<number> = []
  const localIndices: Array<number> = []
  for (let i = 0; i < catalog.length; i += 1) {
    const opt = catalog[i]
    if (!opt) continue
    if (opt.status === "cloud" || opt.status === "login-required") cloudIndices.push(i)
    else localIndices.push(i)
  }
  if (mode !== "local") {
    lines.push("", "Cloud models:")
    if (cloudIndices.length > 0) {
      for (const i of cloudIndices) {
        const opt = catalog[i]
        if (opt) lines.push(formatRow(opt, i))
      }
    } else {
      lines.push(
        "  (not logged in — run /login or 'psi login' to unlock Gemini Helium for free via OpenAgents Cloud)"
      )
    }
  }
  if (mode !== "cloud") {
    lines.push("", "Local models:")
    if (localIndices.length > 0) {
      for (const i of localIndices) {
        const opt = catalog[i]
        if (opt) lines.push(formatRow(opt, i))
      }
    } else {
      lines.push("  (no local Psionic or OpenAI-compatible chat models detected)")
    }
  }
  lines.push("", "Switch with: /model <number|id|name>   ·   Mode: /mode <auto|cloud|local>")
  return lines.join("\n")
}
