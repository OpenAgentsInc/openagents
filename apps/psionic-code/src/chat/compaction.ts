/**
 * Layer 2 — Context compaction pipeline (`/compact`, Coder Book ch007 & OpenCode parity).
 *
 * Estimates conversation token footprint and condenses long multi-turn histories into a
 * structured summary preserving active goals, files touched, key decisions, and open items.
 */
import crypto from "node:crypto"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Stream from "effect/Stream"
import {
  NEMOTRON_3_5_DECISION_8B_BF16_MODEL_ID,
  isScoreAnswer,
  requestSystemOneDecision,
  type DecisionEndpoint,
  type SystemOneQuestion
} from "@openagentsinc/agent/providers/systemOneDecision.ts"
import {
  DEFAULT_DECISION_GATE_SETTINGS,
  type DecisionAuditReceipt,
  type DecisionAuditStore,
  type DecisionGateSettings
} from "./decisionGate.ts"
import { ChatTurnEvent, streamChatTurn, type ChatEndpoint, type ChatMessage } from "./provider.ts"

export interface CompactionResult {
  readonly compactedMessages: ReadonlyArray<ChatMessage>
  readonly summary: string
  readonly beforeMessages: number
  readonly afterMessages: number
  readonly beforeTokens: number
  readonly afterTokens: number
  readonly usedModel: boolean
}

export function estimateMessageTokens(message: ChatMessage): number {
  let chars = message.content.length + 16
  if (message.reasoningContent) {
    chars += message.reasoningContent.length
  }
  if (message.toolCalls) {
    for (const call of message.toolCalls) {
      chars += call.name.length + call.arguments.length + 24
    }
  }
  return Math.max(4, Math.ceil(chars / 4))
}

export function estimateHistoryTokens(messages: ReadonlyArray<ChatMessage>): number {
  let total = 0
  for (const msg of messages) {
    total += estimateMessageTokens(msg)
  }
  return total
}

function buildExtractiveFallbackSummary(
  history: ReadonlyArray<ChatMessage>,
  focus?: string
): string {
  const userPrompts: Array<string> = []
  const toolNotes: Array<string> = []
  let lastAssistant = ""

  for (const msg of history) {
    if (msg.role === "user" && msg.content.trim().length > 0) {
      userPrompts.push(msg.content.trim().slice(0, 180))
    } else if (msg.role === "assistant") {
      if (msg.content.trim().length > 0) {
        lastAssistant = msg.content.trim().slice(0, 500)
      }
      if (msg.toolCalls) {
        for (const call of msg.toolCalls) {
          toolNotes.push(`${call.name}(${call.arguments.slice(0, 80)})`)
        }
      }
    }
  }

  const lines: Array<string> = ["Compacted session summary:"]
  if (focus && focus.trim().length > 0) {
    lines.push(`Focus: ${focus.trim()}`)
  }
  if (userPrompts.length > 0) {
    lines.push("User requests:")
    for (const p of userPrompts.slice(-6)) {
      lines.push(`- ${p.replace(/\s+/g, " ")}`)
    }
  }
  if (toolNotes.length > 0) {
    lines.push(`Recent tool calls: ${toolNotes.slice(-8).join(", ")}`)
  }
  if (lastAssistant.length > 0) {
    lines.push(`Latest assistant state:\n${lastAssistant}`)
  }
  return lines.join("\n")
}

function serializeHistoryForCompaction(history: ReadonlyArray<ChatMessage>): string {
  const parts: Array<string> = []
  for (const msg of history) {
    if (msg.role === "user") {
      parts.push(`[USER]\n${msg.content.slice(0, 1500)}`)
    } else if (msg.role === "assistant") {
      const calls =
        msg.toolCalls && msg.toolCalls.length > 0
          ? `\nTools: ${msg.toolCalls.map((c) => `${c.name}(${c.arguments.slice(0, 120)})`).join(", ")}`
          : ""
      parts.push(`[ASSISTANT]\n${msg.content.slice(0, 1500)}${calls}`)
    } else if (msg.role === "tool") {
      parts.push(`[TOOL:${msg.toolName ?? "tool"}]\n${msg.content.slice(0, 600)}`)
    }
  }
  const joined = parts.join("\n\n")
  if (joined.length <= 24_000) return joined
  return `${joined.slice(0, 6_000)}\n\n…[earlier middle omitted]…\n\n${joined.slice(-16_000)}`
}

export function compactConversationHistory(
  endpoint: ChatEndpoint,
  history: ReadonlyArray<ChatMessage>,
  options: {
    readonly focus?: string | undefined
    readonly signal?: AbortSignal | undefined
    readonly fetchImpl?: typeof fetch | undefined
  } = {}
): Effect.Effect<CompactionResult> {
  return Effect.gen(function* () {
    const beforeMessages = history.length
    const beforeTokens = estimateHistoryTokens(history)

    if (beforeMessages === 0) {
      return {
        compactedMessages: [],
        summary: "Nothing to compact — conversation history is empty.",
        beforeMessages: 0,
        afterMessages: 0,
        beforeTokens: 0,
        afterTokens: 0,
        usedModel: false
      }
    }

    const focusLine =
      options.focus && options.focus.trim().length > 0
        ? `\nPay special attention to: ${options.focus.trim()}`
        : ""

    const compactionMessages: ReadonlyArray<ChatMessage> = [
      {
        role: "system",
        content:
          "You condense coding-agent conversation transcripts into crisp, high-signal continuation summaries. Preserve exact file paths, symbol names, edits made, commands run, test results, user preferences, and remaining open tasks. Never invent facts."
      },
      {
        role: "user",
        content:
          `Summarize the following conversation for seamless continuation in under 350 words using concise bullet sections (Goal, Files & Changes, Decisions & Facts, Open Next Steps).${focusLine}\n\n` +
          serializeHistoryForCompaction(history)
      }
    ]

    let modelSummary = ""
    const modelAttempt = yield* streamChatTurn(endpoint, compactionMessages, {
      toolChoice: "none",
      signal: options.signal,
      fetchImpl: options.fetchImpl
    }).pipe(
      Stream.runForEach((event) =>
        Effect.sync(() => {
          if (ChatTurnEvent.guards.Done(event)) {
            modelSummary = event.text.trim()
          }
        })
      ),
      Effect.isSuccess
    )

    const usedModel = modelAttempt && modelSummary.length > 0
    const summary = usedModel
      ? modelSummary
      : buildExtractiveFallbackSummary(history, options.focus)

    const immuneMessages = history.filter((m) => isCompactionImmuneMessage(m) && m.role !== "tool")
    const compactedMessages: ReadonlyArray<ChatMessage> = [
      {
        role: "user",
        content: `<compacted_context>\n${summary}\n</compacted_context>`
      },
      {
        role: "assistant",
        content: "Context compacted. Continuing with the preserved state above."
      },
      ...immuneMessages
    ]

    const afterTokens = estimateHistoryTokens(compactedMessages)
    return {
      compactedMessages,
      summary,
      beforeMessages,
      afterMessages: compactedMessages.length,
      beforeTokens,
      afterTokens,
      usedModel
    }
  })
}

export interface ScoredHistoryChunk {
  readonly index: number
  readonly message: ChatMessage
  readonly score: number
  readonly action: "omit" | "one_line" | "key_facts" | "keep_verbatim"
  readonly immune: boolean
}

export interface DecisionCompactionResult extends CompactionResult {
  readonly chunks: ReadonlyArray<ScoredHistoryChunk>
  readonly fallback: boolean
  readonly receipt?: DecisionAuditReceipt | undefined
}

export const AUTO_COMPACT_THRESHOLD_RATIO = 0.85
export const AUTO_COMPACT_MAX_CONSECUTIVE_FAILURES = 3
export const AUTO_COMPACT_RAPID_REFILL_LIMIT = 3

export function resolveModelContextWindowTokens(
  endpoint: Pick<ChatEndpoint, "model" | "provider" | "contextLimit">
): number {
  if (
    endpoint.contextLimit !== undefined &&
    Number.isFinite(endpoint.contextLimit) &&
    endpoint.contextLimit >= 4_096
  ) {
    return endpoint.contextLimit
  }
  const low = `${endpoint.provider} ${endpoint.model}`.toLowerCase()
  if (low.includes("deepseek-v4")) return 1_000_000
  if (low.includes("gemini")) return 200_000
  if (low.includes("claude") || low.includes("anthropic")) return 200_000
  if (low.includes("gpt-5") || low.includes("gpt-4")) return 128_000
  if (low.includes("pq4a") || low.includes("qwen")) return 65_536
  return 128_000
}

const CONTEXT_OVERFLOW_MESSAGE_RE =
  /prompt is too long|prompt exceeds|exceeds\s+max_seq|\bmax_seq\b|max_model_len|sequence length|max(?:imum)?\s+seq(?:uence)?|context length|maximum context|too many tokens|exceeds.*(?:context|sequence|token|window|limit)|context_length_exceeded|kv\s*cache.*(?:full|overflow|exceeded)|input.*too long/i

export function isContextOverflowError(err: {
  readonly status?: number | undefined
  readonly message: string
}): boolean {
  if (err.status === 413) return true
  if (err.status === 400 || err.status === 422) {
    return CONTEXT_OVERFLOW_MESSAGE_RE.test(err.message)
  }
  if (err.status === undefined) {
    return CONTEXT_OVERFLOW_MESSAGE_RE.test(err.message)
  }
  return false
}

function truncateHeadTail(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  const head = Math.max(80, Math.floor(maxChars * 0.45))
  const tail = Math.max(80, maxChars - head - 32)
  return `${text.slice(0, head)}\n…[trimmed ${text.length - head - tail} chars]…\n${text.slice(-tail)}`
}

function stripReasoningFromMessage(msg: ChatMessage): ChatMessage {
  if (!msg.reasoningContent) return msg
  const { reasoningContent: _dropped, ...rest } = msg
  return rest
}

/**
 * Partition non-system messages into atomic groups so an `assistant(toolCalls)`
 * message and its immediately following `role: "tool"` results are never split.
 */
function groupAtomicMessages(
  messages: ReadonlyArray<ChatMessage>
): ReadonlyArray<ReadonlyArray<ChatMessage>> {
  const groups: Array<Array<ChatMessage>> = []
  let i = 0
  while (i < messages.length) {
    const cur = messages[i]!
    if (cur.role === "assistant" && cur.toolCalls && cur.toolCalls.length > 0) {
      const group: Array<ChatMessage> = [cur]
      let j = i + 1
      while (j < messages.length && messages[j]!.role === "tool") {
        group.push(messages[j]!)
        j += 1
      }
      groups.push(group)
      i = j
      continue
    }
    groups.push([cur])
    i += 1
  }
  return groups
}

export function trimSystemPromptForOverflow(
  systemContent: string,
  maxChars = 4_000
): { readonly content: string; readonly trimmed: boolean } {
  if (systemContent.length <= maxChars) {
    return { content: systemContent, trimmed: false }
  }
  // Prefer trimming large embedded `<workspace_instructions>` (e.g. AGENTS.md) first
  // while keeping core runtime instructions intact.
  const wsOpen = systemContent.indexOf("<workspace_instructions>")
  const wsClose = systemContent.indexOf("</workspace_instructions>")
  if (wsOpen >= 0 && wsClose > wsOpen) {
    const before = systemContent.slice(0, wsOpen)
    const after = systemContent.slice(wsClose + "</workspace_instructions>".length)
    const candidate = `${before}<workspace_instructions>\n[Trimmed automatically during context-overflow recovery; use read/grep on AGENTS.md if needed.]\n</workspace_instructions>${after}`
    if (candidate.length < systemContent.length) {
      if (candidate.length <= maxChars) {
        return { content: candidate, trimmed: true }
      }
      return { content: truncateHeadTail(candidate, maxChars), trimmed: true }
    }
  }
  return { content: truncateHeadTail(systemContent, maxChars), trimmed: true }
}

export interface OverflowRecoveryResult {
  readonly compactedMessages: ReadonlyArray<ChatMessage>
  readonly systemContent: string
  readonly trimmedSystem: boolean
  readonly summary: string
  readonly beforeTokens: number
  readonly afterTokens: number
}

/**
 * Deterministic, `<2ms`, tool-pair-safe reactive overflow recovery for `HTTP 400 max_seq`
 * and `HTTP 413` context-overflow errors. Never makes an HTTP call back to the already-
 * overflowing endpoint.
 *
 * - Attempt 1: Strips stale `reasoningContent`, digests earlier rounds into a crisp
 *   `<compacted_context>` block, and preserves the latest atomic tool round (or latest
 *   user message) with bounded tool outputs (`<= 1,200` chars).
 * - Attempt >= 2: Tightens tool outputs (`<= 450` chars), shrinks the digest, and trims
 *   oversized `<workspace_instructions>` in the system prompt so even small `max_seq`
 *   servers (e.g. 8K TPU/local slots) can always continue the turn cleanly.
 */
export function compactForOverflowRecovery(
  nonSystem: ReadonlyArray<ChatMessage>,
  options: {
    readonly systemContent: string
    readonly userPrompt?: string | undefined
    readonly attempt: number
  }
): OverflowRecoveryResult {
  const attempt = Math.max(1, options.attempt)
  const beforeTokens =
    estimateHistoryTokens(nonSystem) + Math.ceil(options.systemContent.length / 4)

  const maxToolChars = attempt === 1 ? 1_200 : attempt === 2 ? 450 : 220
  const maxDigestChars = attempt === 1 ? 1_800 : attempt === 2 ? 800 : 400
  const maxUserChars = attempt === 1 ? 1_200 : 450

  const groups = groupAtomicMessages(nonSystem)
  const tailGroup = groups.length > 0 ? groups[groups.length - 1]! : []
  const headGroups = groups.length > 1 ? groups.slice(0, -1) : []

  // Build concise digest of all older rounds (user asks + tool calls + outcomes)
  const digestLines: Array<string> = []
  const activeAsk = (options.userPrompt ?? "").trim()
  if (activeAsk.length > 0) {
    digestLines.push(`Active user request: ${truncateHeadTail(activeAsk, maxUserChars)}`)
  }
  const toolHistory: Array<string> = []
  for (const grp of headGroups) {
    for (const msg of grp) {
      if (msg.role === "user") {
        const clean = msg.content.replace(/\s+/g, " ").trim()
        if (clean.length > 0 && clean !== activeAsk && !clean.startsWith("<compacted_context>")) {
          digestLines.push(`- [user] ${clean.slice(0, 160)}`)
        }
      } else if (msg.role === "assistant") {
        if (msg.toolCalls && msg.toolCalls.length > 0) {
          for (const call of msg.toolCalls) {
            toolHistory.push(`${call.name}(${call.arguments.replace(/\s+/g, " ").slice(0, 90)})`)
          }
        } else if (msg.content.trim().length > 0) {
          digestLines.push(`- [assistant] ${msg.content.replace(/\s+/g, " ").trim().slice(0, 160)}`)
        }
      } else if (msg.role === "tool") {
        const firstLine =
          msg.content
            .split(/\r?\n/)
            .map((l) => l.trim())
            .find((l) => l.length > 0) ?? ""
        if (firstLine.length > 0) {
          toolHistory.push(`-> ${msg.toolName ?? "tool"}: ${firstLine.slice(0, 100)}`)
        }
      }
    }
  }
  if (toolHistory.length > 0) {
    digestLines.push("Earlier tool steps:")
    for (const item of toolHistory.slice(-14)) {
      digestLines.push(`- ${item}`)
    }
  }
  const digestBody = truncateHeadTail(digestLines.join("\n"), maxDigestChars)

  // Preserve the latest atomic group cleanly (without reasoningContent, with bounded tool outputs)
  const sanitizedTail: Array<ChatMessage> = tailGroup.map((m) => {
    const clean = stripReasoningFromMessage(m)
    if (clean.role === "tool") {
      return {
        ...clean,
        content: truncateHeadTail(clean.content, maxToolChars)
      }
    }
    if (clean.role === "user") {
      return {
        ...clean,
        content: truncateHeadTail(clean.content, maxUserChars)
      }
    }
    if (clean.role === "assistant" && clean.content.length > maxToolChars) {
      return {
        ...clean,
        content: truncateHeadTail(clean.content, maxToolChars)
      }
    }
    return clean
  })

  const candidateMessages: Array<ChatMessage> = []
  if (digestBody.trim().length > 0) {
    candidateMessages.push({
      role: "user",
      content: `<compacted_context>\nContext compacted after server max_seq/context limit (attempt ${attempt}). Continue seamlessly from the latest state below:\n${digestBody}\n</compacted_context>`
    })
  }
  // Preserve compaction-immune `<invoked_skills>` blocks from older rounds.
  for (const grp of headGroups) {
    for (const msg of grp) {
      if (msg.role !== "tool" && msg.content.includes("<invoked_skills>")) {
        candidateMessages.push(stripReasoningFromMessage(msg))
      }
    }
  }
  // Avoid duplicate user prompt if tailGroup is already the only user message
  if (
    sanitizedTail.length === 1 &&
    sanitizedTail[0]!.role === "user" &&
    candidateMessages.length > 0
  ) {
    candidateMessages[0] = {
      role: "user",
      content: `${candidateMessages[0]!.content}\n\n${sanitizedTail[0]!.content}`
    }
  } else {
    candidateMessages.push(...sanitizedTail)
  }

  const repaired = repairToolPairInvariants(candidateMessages)

  // On attempt >= 2 (or if non-system history barely shrank), also trim bloated system instructions
  let nextSystemContent = options.systemContent
  let trimmedSystem = false
  const nonSysBefore = estimateHistoryTokens(nonSystem)
  const nonSysAfter = estimateHistoryTokens(repaired)
  const barelyShrank = nonSysAfter >= Math.floor(nonSysBefore * 0.8)
  if (attempt >= 2 || barelyShrank) {
    const sysBudgetChars = attempt >= 3 ? 2_200 : 3_800
    const sysTrim = trimSystemPromptForOverflow(options.systemContent, sysBudgetChars)
    nextSystemContent = sysTrim.content
    trimmedSystem = sysTrim.trimmed
  }

  const afterTokens =
    estimateHistoryTokens(repaired) + Math.ceil(nextSystemContent.length / 4)

  return {
    compactedMessages: repaired,
    systemContent: nextSystemContent,
    trimmedSystem,
    summary: trimmedSystem
      ? `Overflow recovery compaction (attempt ${attempt}; trimmed older rounds and workspace instructions).`
      : `Overflow recovery compaction (attempt ${attempt}; preserved latest round and compacted older steps).`,
    beforeTokens,
    afterTokens
  }
}

/**
 * Guarantee strict API `tool_use` / `tool_result` pairing invariants after any compaction:
 * - No `assistant` message may retain a `toolCall` whose matching `role: "tool"` result is missing.
 * - No `role: "tool"` message may appear without an immediately preceding matching `assistant(toolCalls)`.
 */
export function repairToolPairInvariants(
  messages: ReadonlyArray<ChatMessage>
): Array<ChatMessage> {
  const out: Array<ChatMessage> = []
  let i = 0
  while (i < messages.length) {
    const msg = messages[i]!
    if (msg.role === "assistant" && msg.toolCalls && msg.toolCalls.length > 0) {
      const followingTools: Array<ChatMessage> = []
      let j = i + 1
      while (j < messages.length && messages[j]!.role === "tool") {
        followingTools.push(messages[j]!)
        j += 1
      }
      const toolIdsPresent = new Set(
        followingTools.map((t) => t.toolCallId).filter((id): id is string => Boolean(id))
      )
      const matchedCalls = msg.toolCalls.filter((tc) => toolIdsPresent.has(tc.id))
      const matchedCallIds = new Set(matchedCalls.map((tc) => tc.id))
      const matchedTools = followingTools.filter(
        (t) => t.toolCallId !== undefined && matchedCallIds.has(t.toolCallId)
      )
      if (matchedCalls.length > 0) {
        out.push({ ...msg, toolCalls: matchedCalls })
        out.push(...matchedTools)
      } else if (msg.content.trim().length > 0) {
        const { toolCalls: _dropped, ...plainAssistant } = msg
        out.push(plainAssistant)
      }
      i = j
      continue
    }
    if (msg.role === "tool") {
      // Orphaned tool result with no preceding matching assistant tool_use — drop to prevent HTTP 400
      i += 1
      continue
    }
    out.push(msg)
    i += 1
  }
  return out
}

function alignSplitIndexToApiRound(history: ReadonlyArray<ChatMessage>, splitIdx: number): number {
  let idx = Math.max(0, Math.min(history.length, splitIdx))
  while (idx > 0 && history[idx]?.role === "tool") {
    idx -= 1
  }
  return idx
}

export function isCompactionImmuneMessage(msg: ChatMessage): boolean {
  return (
    msg.content.includes("<compaction_immune_gotchas>") ||
    msg.content.includes("<invoked_skills>") ||
    msg.content.includes("<verified_memory>") ||
    msg.content.includes("<goal_objective>") ||
    msg.content.includes("<rsi_loop>")
  )
}

function scoreToAction(score: number): ScoredHistoryChunk["action"] {
  if (score >= 2.5) return "keep_verbatim"
  if (score >= 1.5) return "key_facts"
  if (score >= 0.75) return "one_line"
  return "omit"
}

/**
 * Query-aware meta-attention compaction (SO-05): scores each older history message
 * on Nemotron's 4-level `score` scale (`0=omit`, `1=one_line`, `2=key_facts`,
 * `3=keep_verbatim`) in ONE packed `state_sees_no_questions` read while keeping
 * compaction-immune blocks and the latest 2 messages verbatim.
 */
export function compactConversationWithDecision(
  endpoint: ChatEndpoint,
  decisionEndpoint: DecisionEndpoint | undefined,
  history: ReadonlyArray<ChatMessage>,
  options: {
    readonly focus?: string | undefined
    readonly keepRecentCount?: number | undefined
    readonly decisionSettings?: DecisionGateSettings | undefined
    readonly store?: DecisionAuditStore | undefined
    readonly signal?: AbortSignal | undefined
    readonly fetchImpl?: typeof fetch | undefined
  } = {}
): Effect.Effect<DecisionCompactionResult> {
  return Effect.gen(function* () {
    const beforeMessages = history.length
    const beforeTokens = estimateHistoryTokens(history)
    const keepRecentCount = Math.max(0, options.keepRecentCount ?? 2)
    const settings = options.decisionSettings ?? DEFAULT_DECISION_GATE_SETTINGS

    if (beforeMessages === 0) {
      return {
        compactedMessages: [],
        summary: "Nothing to compact — conversation history is empty.",
        beforeMessages: 0,
        afterMessages: 0,
        beforeTokens: 0,
        afterTokens: 0,
        usedModel: false,
        chunks: [],
        fallback: true
      }
    }

    const rawSplitIdx = Math.max(0, history.length - keepRecentCount)
    const splitIdx = alignSplitIndexToApiRound(history, rawSplitIdx)
    const older = history.slice(0, splitIdx)
    const recent = history.slice(splitIdx)

    if (older.length === 0) {
      return {
        compactedMessages: [...history],
        summary: "History is already within recent verbatim window.",
        beforeMessages,
        afterMessages: history.length,
        beforeTokens,
        afterTokens: beforeTokens,
        usedModel: false,
        chunks: history.map((message, index) => ({
          index,
          message,
          score: 3,
          action: "keep_verbatim" as const,
          immune: true
        })),
        fallback: true
      }
    }

    const activeQuery =
      options.focus?.trim() ||
      [...history].reverse().find((m) => m.role === "user")?.content.slice(0, 400) ||
      "continue current engineering task"

    const scorable = older.slice(0, 32)
    let fallback = true
    let latencyMs = 0
    const rawScores = new Map<number, number>()
    let usedDecisionModel = "heuristic-fallback"

    if (settings.enabled && decisionEndpoint) {
      const questions: Record<string, SystemOneQuestion> = {}
      for (const [i, msg] of scorable.entries()) {
        questions[`chunk_${i}`] = {
          type: "score",
          instructions: `Rate how important history message #${i} (${msg.role}) is to retain for the active task/focus.`,
          criteria: [
            "0: Obsolete chatter or redundant output — safe to omit.",
            "1: Minor historical context — keep one-line summary only.",
            "2: Useful facts, paths, or decisions — keep key facts.",
            "3: Critical constraints, exact code/errors, or user requirements — keep verbatim."
          ]
        }
      }
      const started = Date.now()
      const resOpt = yield* requestSystemOneDecision(
        decisionEndpoint,
        {
          model: settings.model ?? decisionEndpoint.model,
          state: {
            active_focus: activeQuery,
            chunks: scorable.map((m, idx) => ({
              index: idx,
              role: m.role,
              tool: m.toolName,
              preview: m.content.slice(0, 360)
            }))
          },
          questions
        },
        { timeoutMs: settings.timeoutMs, layout: "state_sees_no_questions" }
      ).pipe(Effect.option)

      if (Option.isSome(resOpt)) {
        const res = resOpt.value
        fallback = false
        latencyMs = res.latency_ms ?? Date.now() - started
        usedDecisionModel =
          res.model ?? decisionEndpoint.model ?? NEMOTRON_3_5_DECISION_8B_BF16_MODEL_ID
        for (let i = 0; i < scorable.length; i++) {
          const ans = res.answers[`chunk_${i}`]
          rawScores.set(i, isScoreAnswer(ans) ? ans.score : 1.0)
        }
      }
    }

    const focusWords = activeQuery
      .toLowerCase()
      .split(/[^a-z0-9_./-]+/)
      .filter((w) => w.length >= 4)

    const chunks: Array<ScoredHistoryChunk> = []
    const retainedMessages: Array<ChatMessage> = []
    const condensedLines: Array<string> = []

    const computeChunkMeta = (index: number, msg: ChatMessage): ScoredHistoryChunk => {
      const immune = isCompactionImmuneMessage(msg)
      let score = rawScores.get(index)
      if (score === undefined) {
        if (immune) {
          score = 3
        } else {
          const low = msg.content.toLowerCase()
          const hits = focusWords.filter((w) => low.includes(w)).length
          score = hits >= 2 ? 2.6 : hits === 1 ? 1.8 : msg.role === "user" ? 1.2 : 0.4
        }
      }
      const effectiveScore = immune ? 3 : score
      const action = immune ? "keep_verbatim" : scoreToAction(effectiveScore)
      return { index, message: msg, score: effectiveScore, action, immune }
    }

    // Score `older` in atomic API-round units so an assistant(toolCalls) and its
    // following `role: "tool"` results are never split across keep_verbatim vs omit.
    let idx = 0
    while (idx < older.length) {
      const msg = older[idx]!
      if (msg.role === "assistant" && msg.toolCalls && msg.toolCalls.length > 0) {
        const group: Array<{ readonly index: number; readonly msg: ChatMessage }> = [
          { index: idx, msg }
        ]
        let j = idx + 1
        while (j < older.length && older[j]!.role === "tool") {
          group.push({ index: j, msg: older[j]! })
          j += 1
        }
        const metas = group.map((g) => computeChunkMeta(g.index, g.msg))
        const keepWholeGroup = metas.some((m) => m.immune || m.action === "keep_verbatim")
        if (keepWholeGroup) {
          for (const m of metas) {
            chunks.push({ ...m, action: "keep_verbatim" })
            retainedMessages.push(m.message)
          }
        } else {
          for (const m of metas) {
            chunks.push(m)
            if (m.action === "key_facts") {
              condensedLines.push(
                `- [${m.message.role}${m.message.toolName ? `:${m.message.toolName}` : ""}] ${m.message.content.replace(/\s+/g, " ").slice(0, 260)}`
              )
            } else if (m.action === "one_line") {
              condensedLines.push(
                `- [${m.message.role}${m.message.toolName ? `:${m.message.toolName}` : ""}] ${m.message.content.replace(/\s+/g, " ").slice(0, 100)}`
              )
            }
          }
        }
        idx = j
        continue
      }

      const meta = computeChunkMeta(idx, msg)
      chunks.push(meta)
      if (msg.role === "tool") {
        if (meta.action !== "omit") {
          condensedLines.push(
            `- [tool${msg.toolName ? `:${msg.toolName}` : ""}] ${msg.content.replace(/\s+/g, " ").slice(0, 200)}`
          )
        }
      } else if (meta.action === "keep_verbatim") {
        retainedMessages.push(msg)
      } else if (meta.action === "key_facts") {
        condensedLines.push(`- [${msg.role}] ${msg.content.replace(/\s+/g, " ").slice(0, 260)}`)
      } else if (meta.action === "one_line") {
        condensedLines.push(`- [${msg.role}] ${msg.content.replace(/\s+/g, " ").slice(0, 100)}`)
      }
      idx += 1
    }

    for (const [i, msg] of recent.entries()) {
      chunks.push({
        index: splitIdx + i,
        message: msg,
        score: 3,
        action: "keep_verbatim",
        immune: true
      })
    }

    const rawCompacted: Array<ChatMessage> = []
    if (condensedLines.length > 0) {
      const boundedCondensed = condensedLines.slice(-48)
      rawCompacted.push({
        role: "user",
        content: `<compacted_context>\nFocus: ${activeQuery}\n${boundedCondensed.join("\n")}\n</compacted_context>`
      })
    }
    rawCompacted.push(...retainedMessages, ...recent)
    const compactedMessages = repairToolPairInvariants(rawCompacted)

    // If still very large and no decision server scored chunks, delegate to standard compactor
    if (compactedMessages.length === 0) {
      const base = yield* compactConversationHistory(endpoint, history, {
        focus: options.focus,
        signal: options.signal,
        fetchImpl: options.fetchImpl
      })
      return { ...base, chunks, fallback }
    }

    const omittedCount = chunks.filter((c) => c.action === "omit").length
    const verbatimCount = chunks.filter((c) => c.action === "keep_verbatim").length
    const summary = `Meta-attention compaction (${fallback ? "heuristic" : "Decision-8B"}): kept ${verbatimCount} verbatim, condensed ${condensedLines.length}, omitted ${omittedCount}.`
    const afterTokens = estimateHistoryTokens(compactedMessages)
    const receipt: DecisionAuditReceipt = {
      id: `dec_${crypto.randomBytes(4).toString("hex")}`,
      kind: "compaction",
      model: usedDecisionModel,
      layout: "state_sees_no_questions",
      latencyMs,
      fallback,
      verdict: `verbatim=${verbatimCount},condensed=${condensedLines.length},omitted=${omittedCount}`,
      probabilities: Object.fromEntries(chunks.slice(0, 16).map((c) => [`chunk_${c.index}`, c.score])),
      timestamp: new Date().toISOString()
    }
    options.store?.record(receipt)

    return {
      compactedMessages,
      summary,
      beforeMessages,
      afterMessages: compactedMessages.length,
      beforeTokens,
      afterTokens,
      usedModel: !fallback,
      chunks,
      fallback,
      receipt
    }
  })
}
