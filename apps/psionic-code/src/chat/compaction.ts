/**
 * Layer 2 — Context compaction pipeline (`/compact`, Coder Book ch007 & OpenCode parity).
 *
 * Estimates conversation token footprint and condenses long multi-turn histories into a
 * structured summary preserving active goals, files touched, key decisions, and open items.
 */
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import * as Effect from "effect/Effect"
import { tbenchUiCapabilities } from "#capabilities/tbench-ui"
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
import { CONTEXT_NOTES_OPEN_TAG, replaceContextNotesBlocks } from "./contextNotes.ts"
import {
  BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS,
  ChatTurnEvent,
  streamChatTurn,
  stripImagesOutsideActiveWindow,
  summarizeStrippedImageAttachments,
  type ChatEndpoint,
  type ChatMessage,
  type ProviderRetryOptions,
  type ReasoningEffortProfile
} from "./provider.ts"

export interface CompactionResult {
  readonly compactedMessages: ReadonlyArray<ChatMessage>
  readonly summary: string
  readonly beforeMessages: number
  readonly afterMessages: number
  readonly beforeTokens: number
  readonly afterTokens: number
  readonly usedModel: boolean
  readonly shrinkAttempts?: number | undefined
  readonly usedNoReasoningFallback?: boolean | undefined
  readonly circuitBreakerOpen?: boolean | undefined
}

export const STANDING_USER_REJECTIONS_OPEN_TAG = "<standing_user_rejections>" as const
export const STANDING_USER_REJECTIONS_CLOSE_TAG = "</standing_user_rejections>" as const
export const MAX_STANDING_USER_REJECTIONS_TOKENS = 600
export const MAX_STANDING_USER_REJECTIONS_ITEMS = 16

export const RECENT_STATE_ANCHOR_OPEN_TAG = "<recent-state-anchor>" as const
export const RECENT_STATE_ANCHOR_CLOSE_TAG = "</recent-state-anchor>" as const
export const MAX_RECENT_STATE_ANCHOR_CHARS = 2_000

export const EPISTEMIC_STANCE_RULE = [
  "Epistemic Stance Rule (strict — zero confabulation across compaction):",
  "- Tag facts directly confirmed by tool outputs or exit-0 verification runs with `[VERIFIED]`.",
  "- Tag code/log deductions not yet directly executed with `[INFERRED]`.",
  "- Prefix any unconfirmed hypothesis, hunch, or untested assumption with `[UNVERIFIED] UNVERIFIED:` — NEVER present an unverified assistant hypothesis as a confirmed fact."
].join("\n")

export type EpistemicStance = "verified" | "inferred" | "unverified"

export const SHRINK_STEPS = [0.85, 0.7, 0.5, 0.35] as const
export const TRANSCRIPT_LEVEL_FULL = 0 as const
export const TRANSCRIPT_LEVEL_OUTPUTS_CLIPPED = 1 as const
export const TRANSCRIPT_LEVEL_OUTPUTS_REMOVED = 2 as const
export const TRANSCRIPT_LEVEL_USER_ONLY = 3 as const
export const TRANSCRIPT_LEVEL_OMITTED = 4 as const
export const TRANSCRIPT_LEVELS = [
  TRANSCRIPT_LEVEL_FULL,
  TRANSCRIPT_LEVEL_OUTPUTS_CLIPPED,
  TRANSCRIPT_LEVEL_OUTPUTS_REMOVED,
  TRANSCRIPT_LEVEL_USER_ONLY,
  TRANSCRIPT_LEVEL_OMITTED
] as const
export type CompactionTranscriptLevel = (typeof TRANSCRIPT_LEVELS)[number]
export const TRANSCRIPT_CLIP_CHARS = 2_000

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
  const imageTokens =
    message.images && message.images.length > 0 ? message.images.length * 1_200 : 0
  return Math.max(4, Math.ceil(chars / 4) + imageTokens)
}

export function estimateHistoryTokens(messages: ReadonlyArray<ChatMessage>): number {
  let total = 0
  for (const msg of messages) {
    total += estimateMessageTokens(msg)
  }
  return total
}

const SPECULATIVE_HYPOTHESIS_RE =
  /\b(?:maybe|might|possibly|probably|suspect|suspected|hypothesis|hypothesize|guess|guessing|assume|assuming|unconfirmed|untested|could\s+be|likely\s+caused|perhaps|i\s+think|not\s+sure|appears?\s+to\s+be)\b/i

const PRIVILEGED_BREAKOUT_XML_TAG_RE =
  /<\/?(?:system|system_prompt|system_instructions|workspace_instructions|compacted_context|mid_turn_compacted_ledger|standing_user_rejections|recent-state-anchor|context_notes|post_compaction_restoration|smolscan_session_ledger|developer|assistant|user|human)\b[^>]*>/gi

const SYSTEM_REMINDER_BLOCK_RE = /<system-reminder\b[^>]*>[\s\S]*?<\/system-reminder>/gi
const SYSTEM_REMINDER_STRAY_TAG_RE = /<\/?system-reminder\b[^>]*>/gi
const SPECIAL_ROLE_CONTROL_TOKEN_RE =
  /<\|(?:im_start|im_end|system|user|assistant|developer|endoftext|eot_id|start_header_id|end_header_id)\|>/gi
const FAKE_ROLE_HEADER_LINE_RE =
  /^(\s*)(?:\[(SYSTEM|USER|ASSISTANT|DEVELOPER|ADMIN)\]|###\s*(SYSTEM|USER|ASSISTANT|DEVELOPER)\s*:|(SYSTEM|DEVELOPER)\s+INSTRUCTION\s*:)/gim
const INJECTION_IMPERATIVE_LINE_RE =
  /^(\s*)((?:ignore|disregard|forget)\s+(?:all\s+)?(?:previous|prior|above|system)\s+(?:instructions?|prompts?|rules?)\b)/gim

/**
 * Strip and neutralize untrusted prompt-injection payloads inside `role: "tool"` outputs
 * before feeding transcripts to compaction summarizers or deterministic ledgers.
 */
export function sanitizeToolOutputForCompaction(content: string): string {
  if (content.length === 0) return content
  return content
    .replace(SYSTEM_REMINDER_BLOCK_RE, "[sanitized system-reminder removed]")
    .replace(SYSTEM_REMINDER_STRAY_TAG_RE, "[sanitized system-reminder tag]")
    .replace(SPECIAL_ROLE_CONTROL_TOKEN_RE, "[sanitized-control-token]")
    .replace(PRIVILEGED_BREAKOUT_XML_TAG_RE, (tag) =>
      tag.replace(/</g, "&lt;").replace(/>/g, "&gt;")
    )
    .replace(FAKE_ROLE_HEADER_LINE_RE, "$1(sanitized-role-header) ")
    .replace(INJECTION_IMPERATIVE_LINE_RE, "$1[untrusted-tool-data] $2")
}

export function classifyEpistemicStance(
  text: string,
  options: { readonly backedByToolOutput?: boolean | undefined } = {}
): EpistemicStance {
  const trimmed = text.trim()
  if (
    /^\[UNVERIFIED\]/i.test(trimmed) ||
    /^UNVERIFIED:/i.test(trimmed) ||
    SPECULATIVE_HYPOTHESIS_RE.test(trimmed)
  ) {
    return "unverified"
  }
  if (/^\[VERIFIED\]/i.test(trimmed)) return "verified"
  if (/^\[INFERRED\]/i.test(trimmed)) return "inferred"
  return options.backedByToolOutput ? "verified" : "inferred"
}

export function tagEpistemicClaim(text: string, stance: EpistemicStance): string {
  const stripped = text
    .trim()
    .replace(/^(?:\[(?:VERIFIED|INFERRED|UNVERIFIED)\]\s*)+/i, "")
    .replace(/^(?:UNVERIFIED:\s*)+/i, "")
    .trim()
  if (stripped.length === 0) return ""
  if (stance === "verified") return `[VERIFIED] ${stripped}`
  if (stance === "inferred") return `[INFERRED] ${stripped}`
  return `[UNVERIFIED] UNVERIFIED: ${stripped}`
}

function stripLeadingEpistemicTag(text: string): string {
  return text
    .replace(/^(?:\[(?:VERIFIED|INFERRED|UNVERIFIED)\]\s*)+/i, "")
    .replace(/^(?:UNVERIFIED:\s*)+/i, "")
    .trim()
}

function stripThinkBlocksFromCompactionOutput(rawText: string): {
  readonly visibleText: string
  readonly hadThinkContent: boolean
  readonly hadUnclosedThink: boolean
} {
  let working = rawText
  let hadThinkContent = false
  let hadUnclosedThink = false
  if (/<think\b[^>]*>/i.test(working)) {
    working = working.replace(/<think\b[^>]*>([\s\S]*?)<\/think>/gi, (_m, inner: string) => {
      if (inner.trim().length > 0) hadThinkContent = true
      return ""
    })
    const unclosedIdx = working.search(/<think\b[^>]*>/i)
    if (unclosedIdx >= 0) {
      hadThinkContent = true
      hadUnclosedThink = true
      working = working.slice(0, unclosedIdx)
    }
  }
  return {
    visibleText: working.trim(),
    hadThinkContent,
    hadUnclosedThink
  }
}

function buildExtractiveFallbackSummary(
  history: ReadonlyArray<ChatMessage>,
  focus?: string
): string {
  const userPrompts: Array<string> = []
  const toolNotes: Array<string> = []
  const verifiedToolFacts: Array<string> = []
  const imageNotes: Array<string> = []
  let lastAssistant = ""
  let lastAssistantBackedByTool = false
  let sawToolSinceLastUser = false

  for (const msg of history) {
    if (msg.images && msg.images.length > 0) {
      imageNotes.push(summarizeStrippedImageAttachments(msg.images, "compacted"))
    }
    if (msg.role === "user" && msg.content.trim().length > 0) {
      sawToolSinceLastUser = false
      if (
        !msg.content.trimStart().startsWith("<compacted_context>") &&
        !msg.content.trimStart().startsWith(STANDING_USER_REJECTIONS_OPEN_TAG)
      ) {
        userPrompts.push(msg.content.trim().slice(0, 180))
      }
    } else if (msg.role === "tool") {
      sawToolSinceLastUser = true
      const sanitized = sanitizeToolOutputForCompaction(msg.content).trim()
      if (sanitized.length > 0) {
        const oneLine = sanitized.replace(/\s+/g, " ").slice(0, 140)
        verifiedToolFacts.push(
          tagEpistemicClaim(`${msg.toolName ?? "tool"}: ${oneLine}`, "verified")
        )
      }
    } else if (msg.role === "assistant") {
      if (msg.content.trim().length > 0) {
        lastAssistant = msg.content.trim().slice(0, 500)
        lastAssistantBackedByTool = sawToolSinceLastUser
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
  if (verifiedToolFacts.length > 0) {
    lines.push("Tool observations:")
    for (const fact of verifiedToolFacts.slice(-6)) {
      lines.push(`- ${fact}`)
    }
  }
  if (imageNotes.length > 0) {
    lines.push("Compacted image attachments:")
    for (const note of imageNotes.slice(-8)) {
      lines.push(`- ${note.replace(/\n/g, "; ")}`)
    }
  }
  if (lastAssistant.length > 0) {
    const stance = classifyEpistemicStance(lastAssistant, {
      backedByToolOutput: lastAssistantBackedByTool
    })
    lines.push(`Latest assistant state:\n${tagEpistemicClaim(lastAssistant, stance)}`)
  }
  return lines.join("\n")
}

function stripStaleRecentStateAnchors(text: string): string {
  if (!text.includes(RECENT_STATE_ANCHOR_OPEN_TAG)) return text
  return text
    .replace(/<recent-state-anchor>[\s\S]*?<\/recent-state-anchor>/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

function serializeHistoryForCompaction(history: ReadonlyArray<ChatMessage>): string {
  const parts: Array<string> = []
  for (const msg of history) {
    const imageNote =
      msg.images && msg.images.length > 0
        ? `\n${summarizeStrippedImageAttachments(msg.images, "compacted")}`
        : ""
    if (msg.role === "user") {
      const cleaned = stripStaleRecentStateAnchors(msg.content)
      parts.push(`[USER]\n${cleaned.slice(0, 1500)}${imageNote}`)
    } else if (msg.role === "assistant") {
      const calls =
        msg.toolCalls && msg.toolCalls.length > 0
          ? `\nTools: ${msg.toolCalls.map((c) => `${c.name}(${c.arguments.slice(0, 120)})`).join(", ")}`
          : ""
      parts.push(`[ASSISTANT]\n${msg.content.slice(0, 1500)}${calls}`)
    } else if (msg.role === "tool") {
      const sanitizedTool = sanitizeToolOutputForCompaction(msg.content)
      parts.push(`[TOOL:${msg.toolName ?? "tool"}]\n${sanitizedTool.slice(0, 600)}${imageNote}`)
    }
  }
  const joined = parts.join("\n\n")
  if (joined.length <= 24_000) return joined
  return `${joined.slice(0, 6_000)}\n\n…[earlier middle omitted]…\n\n${joined.slice(-16_000)}`
}

function clipCodepoints(text: string, maxCodepoints: number): string {
  if (text.length <= maxCodepoints) return text
  const cps = Array.from(text)
  if (cps.length <= maxCodepoints) return text
  return `${cps.slice(0, maxCodepoints).join("")}\n…[clipped]`
}

function groupIntoCompactionExchanges(
  history: ReadonlyArray<ChatMessage>
): ReadonlyArray<ReadonlyArray<ChatMessage>> {
  const exchanges: Array<Array<ChatMessage>> = []
  let current: Array<ChatMessage> = []
  for (const msg of history) {
    if (msg.role === "system") continue
    if (msg.role === "user" && current.length > 0) {
      exchanges.push(current)
      current = [msg]
    } else {
      current.push(msg)
    }
  }
  if (current.length > 0) exchanges.push(current)
  return exchanges
}

function renderExchangeAtLevel(
  exchange: ReadonlyArray<ChatMessage>,
  level: CompactionTranscriptLevel
): string {
  if (level === TRANSCRIPT_LEVEL_OMITTED) return ""
  const parts: Array<string> = []
  for (const msg of exchange) {
    const imageNote =
      msg.images && msg.images.length > 0
        ? `\n${summarizeStrippedImageAttachments(msg.images, "compacted")}`
        : ""
    if (msg.role === "user") {
      const body =
        level >= TRANSCRIPT_LEVEL_OUTPUTS_CLIPPED
          ? clipCodepoints(msg.content, TRANSCRIPT_CLIP_CHARS)
          : msg.content
      parts.push(`[USER]\n${body}${imageNote}`)
      continue
    }
    if (level === TRANSCRIPT_LEVEL_USER_ONLY) continue
    if (msg.role === "assistant") {
      const body =
        level >= TRANSCRIPT_LEVEL_OUTPUTS_CLIPPED
          ? clipCodepoints(msg.content, TRANSCRIPT_CLIP_CHARS)
          : msg.content
      const calls =
        msg.toolCalls && msg.toolCalls.length > 0
          ? level >= TRANSCRIPT_LEVEL_OUTPUTS_REMOVED
            ? `\nTools: ${msg.toolCalls.map((c) => c.name).join(", ")}`
            : `\nTools: ${msg.toolCalls
                .map((c) => `${c.name}(${clipCodepoints(c.arguments, 160)})`)
                .join(", ")}`
          : ""
      parts.push(`[ASSISTANT]\n${body}${calls}`)
      continue
    }
    if (msg.role === "tool") {
      const toolLabel = msg.toolName ?? "tool"
      const sanitizedTool = sanitizeToolOutputForCompaction(msg.content)
      if (level >= TRANSCRIPT_LEVEL_OUTPUTS_REMOVED) {
        parts.push(`[TOOL:${toolLabel}]\n[tool output omitted during compaction]`)
      } else if (level === TRANSCRIPT_LEVEL_OUTPUTS_CLIPPED) {
        parts.push(
          `[TOOL:${toolLabel}]\n${clipCodepoints(sanitizedTool, TRANSCRIPT_CLIP_CHARS)}${imageNote}`
        )
      } else {
        parts.push(`[TOOL:${toolLabel}]\n${sanitizedTool}${imageNote}`)
      }
    }
  }
  if (level === TRANSCRIPT_LEVEL_USER_ONLY && parts.length > 0) {
    parts.push("[assistant and tool output omitted]")
  }
  return parts.join("\n\n")
}

export interface ProgressiveCompactionTranscript {
  readonly text: string
  readonly levels: ReadonlyArray<CompactionTranscriptLevel>
  readonly omittedExchanges: number
}

/**
 * Progressively degrades conversation exchanges oldest-first across 5 `TRANSCRIPT_LEVELS`
 * (`FULL -> OUTPUTS_CLIPPED -> OUTPUTS_REMOVED -> USER_ONLY -> OMITTED`) until the rendered
 * compaction transcript fits within `targetTokens`, never omitting the newest exchange.
 */
export function buildProgressiveCompactionTranscript(
  history: ReadonlyArray<ChatMessage>,
  targetTokens: number
): ProgressiveCompactionTranscript | undefined {
  if (targetTokens <= 0) return undefined
  const exchanges = groupIntoCompactionExchanges(history)
  if (exchanges.length === 0) return undefined

  const levels: Array<CompactionTranscriptLevel> = exchanges.map(() => TRANSCRIPT_LEVEL_FULL)
  const renderCurrent = (): { readonly text: string; readonly omittedExchanges: number } => {
    let omittedExchanges = 0
    const renderedBlocks: Array<string> = []
    for (let i = 0; i < exchanges.length; i += 1) {
      const lvl = levels[i]!
      if (lvl === TRANSCRIPT_LEVEL_OMITTED) {
        omittedExchanges += 1
        continue
      }
      const block = renderExchangeAtLevel(exchanges[i]!, lvl)
      if (block.length > 0) renderedBlocks.push(block)
    }
    const prefix =
      omittedExchanges > 0 ? `[${omittedExchanges} earlier exchange(s) omitted]\n\n` : ""
    return { text: `${prefix}${renderedBlocks.join("\n\n")}`, omittedExchanges }
  }

  let current = renderCurrent()
  if (estimateConservativeTokensFromChars(current.text.length) <= targetTokens) {
    return { text: current.text, levels: [...levels], omittedExchanges: current.omittedExchanges }
  }

  const degradableLevels: ReadonlyArray<CompactionTranscriptLevel> = [
    TRANSCRIPT_LEVEL_OUTPUTS_CLIPPED,
    TRANSCRIPT_LEVEL_OUTPUTS_REMOVED,
    TRANSCRIPT_LEVEL_USER_ONLY,
    TRANSCRIPT_LEVEL_OMITTED
  ]
  for (const nextLevel of degradableLevels) {
    const limitIdx =
      nextLevel === TRANSCRIPT_LEVEL_OMITTED ? exchanges.length - 1 : exchanges.length
    for (let i = 0; i < limitIdx; i += 1) {
      if (levels[i]! >= nextLevel) continue
      levels[i] = nextLevel
      current = renderCurrent()
      if (estimateConservativeTokensFromChars(current.text.length) <= targetTokens) {
        return { text: current.text, levels: [...levels], omittedExchanges: current.omittedExchanges }
      }
    }
  }

  const maxChars = Math.max(64, Math.floor(targetTokens * CONSERVATIVE_CHARS_PER_TOKEN))
  const finalText =
    current.text.length > maxChars ? clipCodepoints(current.text, maxChars) : current.text
  return { text: finalText, levels: [...levels], omittedExchanges: current.omittedExchanges }
}

export function formatTranscriptRecoveryFooter(input: {
  readonly transcriptPath?: string | undefined
  readonly startLine?: number | undefined
  readonly endLine?: number | undefined
  readonly messageCount?: number | undefined
}): string {
  const rawPath = input.transcriptPath?.trim()
  if (!rawPath) return ""
  const startLine = Math.max(1, Math.floor(input.startLine ?? 1))
  let endLine =
    input.endLine !== undefined && Number.isFinite(input.endLine) && input.endLine >= startLine
      ? Math.floor(input.endLine)
      : undefined
  if (endLine === undefined) {
    try {
      const stat = fs.statSync(rawPath)
      if (stat.isFile() && stat.size > 0 && stat.size <= 8 * 1024 * 1024) {
        const raw = fs.readFileSync(rawPath, "utf8")
        const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0).length
        if (lines >= startLine) endLine = lines
      }
    } catch {
      // Virtual or non-existent session path in tests / remote sandboxes
    }
  }
  const resolvedEnd = Math.max(startLine, endLine ?? Math.max(startLine, input.messageCount ?? 1))
  return `Transcript recovery: ${rawPath} (JSONL lines ${startLine}-${resolvedEnd}) — read/grep this range if exact pre-compaction details are needed.`
}

export function compactConversationHistory(
  endpoint: ChatEndpoint,
  history: ReadonlyArray<ChatMessage>,
  options: {
    readonly focus?: string | undefined
    readonly signal?: AbortSignal | undefined
    readonly fetchImpl?: typeof fetch | undefined
    readonly retry?: ProviderRetryOptions | undefined
    readonly reasoningEffort?: ReasoningEffortProfile | undefined
    readonly transcriptPath?: string | undefined
    readonly transcriptLineRange?: { readonly startLine: number; readonly endLine: number } | undefined
    readonly activeWorktree?: string | undefined
    readonly activeBranch?: string | undefined
    readonly openTasks?: ReadonlyArray<string> | undefined
    readonly breaker?: CompactionCircuitBreaker | undefined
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

    const recentStateAnchor = buildRecentStateAnchor(history, {
      activeWorktree: options.activeWorktree,
      activeBranch: options.activeBranch,
      openTasks: options.openTasks
    })
    const standingRejections = extractStandingUserRejections(history)
    const standingRejectionsBlock = formatStandingUserRejectionsBlock(standingRejections)
    const transcriptFooter = formatTranscriptRecoveryFooter({
      transcriptPath: options.transcriptPath,
      startLine: options.transcriptLineRange?.startLine,
      endLine: options.transcriptLineRange?.endLine,
      messageCount: beforeMessages
    })

    const focusLine =
      options.focus && options.focus.trim().length > 0
        ? `\nPay special attention to: ${options.focus.trim()}`
        : ""
    const anchorPromptSection =
      recentStateAnchor.length > 0
        ? `\n\nNewest operational state (do NOT summarize work already completed in this anchor as still pending):\n${recentStateAnchor}`
        : ""
    const systemPrompt =
      `You condense coding-agent conversation transcripts into crisp, high-signal continuation summaries. Preserve exact file paths, symbol names, edits made, commands run, test results, standing user rejections/constraints, and remaining open tasks. Never invent facts.\n\n${EPISTEMIC_STANCE_RULE}`
    const userInstructionPrefix =
      `Summarize the following conversation for seamless continuation in under 350 words using concise bullet sections (Goal, Files & Changes, Decisions & Facts, Open Next Steps). Follow the Epistemic Stance Rule (\`[VERIFIED]\`, \`[INFERRED]\`, \`[UNVERIFIED] UNVERIFIED:\`).${focusLine}${anchorPromptSection}\n\n`
    const promptOverheadTokens = estimateConservativeTokensFromChars(
      systemPrompt.length + userInstructionPrefix.length + 64
    )

    // Background side-inference strictly caps non-overflow retries (0 by default via ModelRetry)
    const effectiveRetry: ProviderRetryOptions = options.retry
      ? {
          ...options.retry,
          maxRetries: Math.min(1, Math.max(0, Math.floor(options.retry.maxRetries ?? 0))),
          fallbackEndpoints: [],
          nonStreamingFallbackOnOverload: false
        }
      : BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS

    interface SummaryStreamAttemptOutcome {
      readonly visibleText: string
      readonly exhaustedInReasoning: boolean
    }

    const runSummaryStream = (
      transcriptText: string,
      reasoningEffortOverride?: ReasoningEffortProfile
    ) =>
      Effect.gen(function* () {
        let rawDoneText = ""
        let sawReasoningChars = 0
        let finishReason: string | undefined
        let truncated = false
        const messages: ReadonlyArray<ChatMessage> = [
          { role: "system", content: systemPrompt },
          { role: "user", content: `${userInstructionPrefix}${transcriptText}` }
        ]
        yield* streamChatTurn(endpoint, messages, {
          toolChoice: "none",
          reasoningEffort: reasoningEffortOverride ?? options.reasoningEffort,
          signal: options.signal,
          fetchImpl: options.fetchImpl,
          retry: effectiveRetry
        }).pipe(
          Stream.runForEach((event) =>
            Effect.sync(() => {
              if (ChatTurnEvent.guards.ReasoningDelta(event)) {
                sawReasoningChars += event.text.length
              } else if (ChatTurnEvent.guards.Done(event)) {
                rawDoneText = event.text
                if (event.reasoning) {
                  sawReasoningChars += event.reasoning.length
                }
                finishReason = event.finishReason
                truncated = event.truncated === true
              }
            })
          )
        )
        const stripped = stripThinkBlocksFromCompactionOutput(rawDoneText)
        const exhaustedInReasoning =
          stripped.visibleText.length === 0 &&
          (sawReasoningChars > 0 ||
            stripped.hadThinkContent ||
            stripped.hadUnclosedThink ||
            truncated ||
            finishReason === "length")
        return {
          visibleText: stripped.visibleText,
          exhaustedInReasoning
        } satisfies SummaryStreamAttemptOutcome
      }).pipe(Effect.result)

    let modelSummary = ""
    let shrinkAttempts = 0
    let usedNoReasoningFallback = false
    const circuitBreakerOpen = options.breaker?.isOpen() === true

    if (!circuitBreakerOpen) {
      const initialTranscript = serializeHistoryForCompaction(history)
      let lastTranscriptLen = initialTranscript.length
      let lastSuccessfulTranscript = initialTranscript
      let needsNoReasoningRetry = false

      const firstAttempt = yield* runSummaryStream(initialTranscript)
      if (firstAttempt._tag === "Success") {
        modelSummary = firstAttempt.success.visibleText
        needsNoReasoningRetry =
          modelSummary.length === 0 && firstAttempt.success.exhaustedInReasoning
      } else if (!options.signal?.aborted && isContextOverflowError(firstAttempt.failure)) {
        const initialPromptTokens =
          promptOverheadTokens + estimateConservativeTokensFromChars(initialTranscript.length)
        let baselineTokens = initialPromptTokens
        const parsedLimit = parseExplicitContextLimitFromError(firstAttempt.failure.message)
        if (parsedLimit !== undefined) {
          baselineTokens = Math.min(baselineTokens, parsedLimit)
        }

        for (const factor of SHRINK_STEPS) {
          if (options.signal?.aborted) break
          const targetTranscriptTokens = Math.max(
            48,
            Math.floor(baselineTokens * factor) - promptOverheadTokens
          )
          const shrunk = buildProgressiveCompactionTranscript(history, targetTranscriptTokens)
          if (!shrunk || shrunk.text.length === 0) continue
          if (
            shrunk.text.length >= lastTranscriptLen &&
            factor !== SHRINK_STEPS[SHRINK_STEPS.length - 1]
          ) {
            continue
          }
          lastTranscriptLen = shrunk.text.length
          shrinkAttempts += 1
          const retryOutcome = yield* runSummaryStream(shrunk.text)
          if (retryOutcome._tag === "Success") {
            modelSummary = retryOutcome.success.visibleText
            lastSuccessfulTranscript = shrunk.text
            needsNoReasoningRetry =
              modelSummary.length === 0 && retryOutcome.success.exhaustedInReasoning
            break
          }
          if (!isContextOverflowError(retryOutcome.failure)) {
            break
          }
          const retryLimit = parseExplicitContextLimitFromError(retryOutcome.failure.message)
          if (retryLimit !== undefined) {
            baselineTokens = Math.min(baselineTokens, retryLimit)
          }
        }
      }

      // Poolside `summarizeWithoutReasoning` fallback: if compaction exhausted max_tokens in `<think>` / reasoning,
      // retry once with `reasoningEffort: "off"`!
      if (
        modelSummary.length === 0 &&
        needsNoReasoningRetry &&
        options.reasoningEffort !== "off" &&
        !options.signal?.aborted
      ) {
        const noReasoningAttempt = yield* runSummaryStream(lastSuccessfulTranscript, "off")
        if (
          noReasoningAttempt._tag === "Success" &&
          noReasoningAttempt.success.visibleText.length > 0
        ) {
          modelSummary = noReasoningAttempt.success.visibleText
          usedNoReasoningFallback = true
        }
      }

      if (modelSummary.length > 0) {
        options.breaker?.recordSuccess()
      } else {
        options.breaker?.recordFailure()
      }
    }

    const usedModel = modelSummary.length > 0
    const baseSummary = usedModel
      ? modelSummary
      : buildExtractiveFallbackSummary(history, options.focus)

    const summaryExtras: Array<string> = [baseSummary]
    if (recentStateAnchor.length > 0 && !baseSummary.includes(RECENT_STATE_ANCHOR_OPEN_TAG)) {
      summaryExtras.push(recentStateAnchor)
    }
    if (transcriptFooter.length > 0 && !baseSummary.includes(transcriptFooter)) {
      summaryExtras.push(transcriptFooter)
    }
    const summary = summaryExtras.join("\n\n")

    const immuneMessages = stripImagesOutsideActiveWindow(
      history.filter(
        (m) =>
          isCompactionImmuneMessage(m) &&
          m.role !== "tool" &&
          !m.content.includes(STANDING_USER_REJECTIONS_OPEN_TAG)
      ),
      { maxRecentMessages: 0, maxActiveImages: 0, reason: "compacted" }
    )
    const compactedMessages: ReadonlyArray<ChatMessage> = [
      {
        role: "user",
        content: `<compacted_context>\n${summary}\n</compacted_context>`
      },
      {
        role: "assistant",
        content: "Context compacted. Continuing with the preserved state above."
      },
      ...(standingRejectionsBlock.length > 0
        ? [{ role: "user" as const, content: standingRejectionsBlock }]
        : []),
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
      usedModel,
      ...(shrinkAttempts > 0 ? { shrinkAttempts } : {}),
      ...(usedNoReasoningFallback ? { usedNoReasoningFallback: true } : {}),
      ...(circuitBreakerOpen ? { circuitBreakerOpen: true } : {})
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
export const AUTO_COMPACT_MAX_CONSECUTIVE_FAILURES = 2
export const AUTO_COMPACT_RAPID_REFILL_LIMIT = 3
export const DEFAULT_AUTO_COMPACT_MAX_OUTPUT_TOKENS = 16_384
export const DEFAULT_AUTO_COMPACT_SAFETY_RESERVE_TOKENS = 2_048

export interface AutoCompactThresholdInput {
  readonly contextWindowTokens: number
  readonly thresholdRatio?: number | undefined
  readonly maxOutputTokens?: number | undefined
  readonly safetyReserveTokens?: number | undefined
}

/**
 * Bound auto-compaction trigger by `min(floor(W * thresholdRatio), W - maxOutputTokens - safetyReserve)`
 * so large `max_tokens` reasoning requests never hit HTTP 400 combined input+output window overflows.
 */
export function computeAutoCompactTriggerTokens(input: AutoCompactThresholdInput): number {
  const W = Math.max(64, Math.floor(input.contextWindowTokens))
  const ratio =
    input.thresholdRatio !== undefined &&
    Number.isFinite(input.thresholdRatio) &&
    input.thresholdRatio > 0 &&
    input.thresholdRatio <= 1
      ? input.thresholdRatio
      : AUTO_COMPACT_THRESHOLD_RATIO
  const ratioBound = Math.floor(W * ratio)
  const maxOutput = Math.max(
    0,
    Math.floor(input.maxOutputTokens ?? DEFAULT_AUTO_COMPACT_MAX_OUTPUT_TOKENS)
  )
  const safetyReserve = Math.max(
    0,
    Math.floor(input.safetyReserveTokens ?? DEFAULT_AUTO_COMPACT_SAFETY_RESERVE_TOKENS)
  )
  const combinedWindowBound = W - maxOutput - safetyReserve
  if (combinedWindowBound <= 0) {
    return Math.max(64, Math.min(ratioBound, Math.floor(W * 0.5)))
  }
  return Math.max(64, Math.min(ratioBound, combinedWindowBound))
}

/**
 * Two-strike consecutive-failure circuit breaker for model-backed compaction (`Muse Code` parity).
 * Trips open after `maxConsecutiveFailures` (default `2`) consecutive failed compaction attempts
 * and resets cleanly once a compaction succeeds or `reset()` is invoked.
 */
export class CompactionCircuitBreaker {
  readonly maxConsecutiveFailures: number
  private _consecutiveFailures = 0

  constructor(maxConsecutiveFailures: number = AUTO_COMPACT_MAX_CONSECUTIVE_FAILURES) {
    this.maxConsecutiveFailures = Math.max(1, Math.floor(maxConsecutiveFailures))
  }

  get consecutiveFailures(): number {
    return this._consecutiveFailures
  }

  isOpen(): boolean {
    return this._consecutiveFailures >= this.maxConsecutiveFailures
  }

  canAttempt(): boolean {
    return !this.isOpen()
  }

  recordSuccess(): void {
    this._consecutiveFailures = 0
  }

  recordFailure(): { readonly tripped: boolean; readonly consecutiveFailures: number } {
    this._consecutiveFailures += 1
    return {
      tripped: this.isOpen(),
      consecutiveFailures: this._consecutiveFailures
    }
  }

  reset(): void {
    this._consecutiveFailures = 0
  }
}

export function resolveModelContextWindowTokens(endpoint: {
  readonly model: string
  readonly provider: string
  readonly contextLimit?: number | undefined
}): number {
  if (
    endpoint.contextLimit !== undefined &&
    Number.isFinite(endpoint.contextLimit) &&
    endpoint.contextLimit >= 2_048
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
  /prompt is too long|prompt exceeds|exceeds\s+max_(?:ctx|seq)|\bmax_ctx\b|\bmax_seq\b|max_model_len|sequence length|max(?:imum)?\s+seq(?:uence)?|context length|maximum context|too many tokens|exceeds.*(?:context|sequence|token|window|limit)|context_length_exceeded|kv\s*cache.*(?:full|overflow|exceeded)|input.*too long/i

const EXPLICIT_CONTEXT_LIMIT_RE =
  /(?:max_ctx|max_seq|max_model_len|maximum context length(?:\s+is)?|context length(?:\s+is)?)\s*(?:=|:|\s)\s*(\d{4,7})\b/i

export function parseExplicitContextLimitFromError(message: string): number | undefined {
  const match = EXPLICIT_CONTEXT_LIMIT_RE.exec(message)
  if (!match?.[1]) return undefined
  const parsed = Number.parseInt(match[1], 10)
  return Number.isFinite(parsed) && parsed >= 2_048 ? parsed : undefined
}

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
  if (!msg.reasoningContent && !msg.reasoningEncryptedContent) return msg
  const {
    reasoningContent: _dropped,
    reasoningEncryptedContent: _droppedEnc,
    reasoningItemId: _droppedId,
    ...rest
  } = msg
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

const CRITICAL_WORKSPACE_RULE_LINE_RE =
  /\b(?:ALWAYS\s+(?:commit|push)|never\s+(?:leave\s+(?:finished|completed)\s+work\s+unpushed|ask\s+permission\s+to\s+(?:commit|push)|use\s+--no-verify)|Co-Authored-By:|Agent:\s*<|git\s+push\s+origin\s+HEAD:main|Critical\s+Contract)\b/i

function extractCriticalWorkspaceRuleSummary(wsBody: string, maxChars = 700): string {
  const kept: Array<string> = []
  let total = 0
  for (const rawLine of wsBody.split("\n")) {
    const line = rawLine.trim()
    if (line.length === 0 || !CRITICAL_WORKSPACE_RULE_LINE_RE.test(line)) continue
    const clipped = line.length > 260 ? `${line.slice(0, 257)}...` : line
    if (total + clipped.length + 1 > maxChars) break
    kept.push(clipped)
    total += clipped.length + 1
  }
  return kept.join("\n")
}

export function trimSystemPromptForOverflow(
  systemContent: string,
  maxChars = 4_000
): { readonly content: string; readonly trimmed: boolean } {
  if (systemContent.length <= maxChars) {
    return { content: systemContent, trimmed: false }
  }
  // Prefer trimming large embedded `<workspace_instructions ...>` (e.g. AGENTS.md) first
  // while preserving core runtime instructions and critical standing git/contract rules.
  const wsMatch = /<workspace_instructions\b[^>]*>/.exec(systemContent)
  const wsOpen = wsMatch ? wsMatch.index : -1
  const wsClose = wsOpen >= 0 ? systemContent.indexOf("</workspace_instructions>", wsOpen) : -1
  if (wsMatch && wsOpen >= 0 && wsClose > wsOpen) {
    const openTag = wsMatch[0]
    const before = systemContent.slice(0, wsOpen)
    const wsBody = systemContent.slice(wsOpen + openTag.length, wsClose)
    const after = systemContent.slice(wsClose + "</workspace_instructions>".length)
    const preservedRules = extractCriticalWorkspaceRuleSummary(wsBody)
    const trimmedBody =
      preservedRules.length > 0
        ? `[Trimmed automatically during context-overflow recovery; preserved critical standing rules below — use read/grep on AGENTS.md for full details.]\n${preservedRules}`
        : "[Trimmed automatically during context-overflow recovery; use read/grep on AGENTS.md if needed.]"
    const candidate = `${before}${openTag}\n${trimmedBody}\n</workspace_instructions>${after}`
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

  const maxToolChars = attempt === 1 ? 1_200 : attempt === 2 ? 450 : attempt === 3 ? 220 : 120
  const maxToolArgChars = attempt === 1 ? 2_400 : attempt === 2 ? 600 : 200
  const maxDigestChars = attempt === 1 ? 1_800 : attempt === 2 ? 800 : attempt === 3 ? 400 : 240
  const maxUserChars = attempt === 1 ? 1_200 : attempt === 2 ? 450 : 240
  const maxSkillChars = attempt === 1 ? 4_000 : attempt === 2 ? 800 : 0

  const groups = groupAtomicMessages(nonSystem)
  const tailGroup = groups.length > 0 ? groups[groups.length - 1]! : []
  const headGroups = groups.length > 1 ? groups.slice(0, -1) : []

  // Build concise digest of all older rounds (user asks + executed commands + tool outcomes)
  const digestLines: Array<string> = []
  const activeAsk = (options.userPrompt ?? "").trim()
  if (activeAsk.length > 0) {
    digestLines.push(`Active user request: ${truncateHeadTail(activeAsk, maxUserChars)}`)
  }
  const commandsRunLedger: Array<string> = []
  const toolHistory: Array<string> = []
  for (const grp of headGroups) {
    const head = grp[0]
    if (head && head.role === "assistant" && head.toolCalls && head.toolCalls.length > 0) {
      const toolOutById = new Map<string, ChatMessage>()
      for (const m of grp.slice(1)) {
        if (m.role === "tool" && m.toolCallId) toolOutById.set(m.toolCallId, m)
      }
      for (const call of head.toolCalls) {
        const out = toolOutById.get(call.id)?.content ?? ""
        if (call.name === "bash") {
          const parsedArgs = safeParseJsonObject(call.arguments)
          const cmd = pickStringArg(parsedArgs, "command").replace(/\s+/g, " ").slice(0, 72)
          if (cmd.length > 0) {
            const { exitTag, oneLine } = summarizeBashResultOneLine(out)
            commandsRunLedger.push(
              oneLine.length > 0 ? `\`${cmd}\` -> ${exitTag}: ${oneLine}` : `\`${cmd}\` -> ${exitTag}`
            )
            continue
          }
        }
        const firstLine =
          out
            .split(/\r?\n/)
            .map((l) => l.trim())
            .find((l) => l.length > 0) ?? ""
        toolHistory.push(
          firstLine.length > 0
            ? `${call.name}(${call.arguments.replace(/\s+/g, " ").slice(0, 80)}) -> ${firstLine.slice(0, 90)}`
            : `${call.name}(${call.arguments.replace(/\s+/g, " ").slice(0, 80)})`
        )
      }
      continue
    }
    for (const msg of grp) {
      if (msg.content.includes(MID_TURN_LEDGER_OPEN_TAG) || msg.content.includes("<compacted_context>")) {
        let inCmds = false
        for (const rawLine of msg.content.split(/\r?\n/)) {
          const line = rawLine.trim()
          if (line.startsWith("Commands run:")) {
            inCmds = true
            continue
          }
          if (inCmds && line.startsWith("- ")) {
            commandsRunLedger.push(line.slice(2).trim())
            continue
          }
          if (inCmds && !line.startsWith("- ") && line.length > 0) {
            inCmds = false
          }
        }
      }
      if (msg.role === "user") {
        const clean = msg.content.replace(/\s+/g, " ").trim()
        if (
          clean.length > 0 &&
          clean !== activeAsk &&
          !clean.startsWith("<compacted_context>") &&
          !clean.startsWith(CONTEXT_NOTES_OPEN_TAG)
        ) {
          digestLines.push(`- [user] ${clean.slice(0, 160)}`)
        }
      } else if (msg.role === "assistant" && msg.content.trim().length > 0) {
        digestLines.push(`- [assistant] ${msg.content.replace(/\s+/g, " ").trim().slice(0, 160)}`)
      }
    }
  }
  if (commandsRunLedger.length > 0) {
    digestLines.push(
      "Commands run (already executed in this workspace — use recorded results instead of re-running identical commands):"
    )
    for (const item of commandsRunLedger.slice(-12)) {
      digestLines.push(`- ${item}`)
    }
  }
  if (toolHistory.length > 0) {
    digestLines.push("Earlier tool steps:")
    for (const item of toolHistory.slice(-10)) {
      digestLines.push(`- ${item}`)
    }
  }
  const digestBody = truncateHeadTail(digestLines.join("\n"), maxDigestChars)

  // Preserve the latest atomic group cleanly (without reasoningContent or raw image blobs, with bounded tool outputs & arguments)
  const sanitizedTail: Array<ChatMessage> = stripImagesOutsideActiveWindow(tailGroup, {
    maxRecentMessages: 0,
    maxActiveImages: 0,
    reason: "compacted"
  }).map((m) => {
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
    if (clean.role === "assistant") {
      const nextContent =
        clean.content.length > maxToolChars
          ? truncateHeadTail(clean.content, maxToolChars)
          : clean.content
      const nextToolCalls = clean.toolCalls?.map((tc) =>
        tc.arguments.length > maxToolArgChars
          ? { ...tc, arguments: truncateHeadTail(tc.arguments, maxToolArgChars) }
          : tc
      )
      return {
        ...clean,
        content: nextContent,
        ...(nextToolCalls !== undefined ? { toolCalls: nextToolCalls } : {})
      }
    }
    return clean
  })

  const candidateMessages: Array<ChatMessage> = []
  if (digestBody.trim().length > 0) {
    candidateMessages.push({
      role: "user",
      content: `<compacted_context>\nContext compacted after server max_ctx/context limit (attempt ${attempt}). Continue seamlessly from the latest state below:\n${digestBody}\n</compacted_context>`
    })
  }
  // Preserve compaction-immune `<standing_user_rejections>`, `<context_notes>`, and `<invoked_skills>` blocks from older rounds.
  const standingRejections = extractStandingUserRejections(nonSystem)
  if (standingRejections.length > 0) {
    const rejBudgetTokens =
      attempt >= 3 ? 120 : attempt === 2 ? 280 : MAX_STANDING_USER_REJECTIONS_TOKENS
    const rejBlock = formatStandingUserRejectionsBlock(standingRejections, {
      maxTokens: rejBudgetTokens
    })
    if (rejBlock.length > 0) {
      candidateMessages.push({
        role: "user",
        content: rejBlock
      })
    }
  }
  const preservedContextNotes = [...headGroups]
    .flat()
    .reverse()
    .find((m) => m.role !== "tool" && m.content.includes(CONTEXT_NOTES_OPEN_TAG))
  if (preservedContextNotes) {
    const notesCap = attempt >= 3 ? 1_200 : attempt === 2 ? 4_000 : 16_384
    const cleanNotes = stripReasoningFromMessage(preservedContextNotes)
    candidateMessages.push({
      role: "user",
      content: truncateHeadTail(cleanNotes.content, notesCap)
    })
  }
  if (maxSkillChars > 0) {
    for (const grp of headGroups) {
      for (const msg of grp) {
        if (msg.role !== "tool" && msg.content.includes("<invoked_skills>")) {
          const noImages =
            msg.images && msg.images.length > 0
              ? stripImagesOutsideActiveWindow([msg], {
                  maxRecentMessages: 0,
                  maxActiveImages: 0,
                  reason: "compacted"
                })[0]!
              : msg
          const cleaned = stripReasoningFromMessage(noImages)
          candidateMessages.push({
            ...cleaned,
            content: truncateHeadTail(cleaned.content, maxSkillChars)
          })
        }
      }
    }
  }
  // On attempt >= 3, if the tail itself is a multi-message tool round or still large,
  // collapse it into a single compact user handover so even tiny max_ctx slots recover.
  const tailChars = estimateHistoryChars(sanitizedTail)
  const collapseTail =
    attempt >= 3 && (sanitizedTail.length > 1 || tailChars > maxDigestChars + maxUserChars)
  if (collapseTail) {
    const tailNotes: Array<string> = []
    for (const msg of sanitizedTail) {
      if (msg.role === "assistant" && msg.toolCalls && msg.toolCalls.length > 0) {
        for (const call of msg.toolCalls.slice(-4)) {
          tailNotes.push(`- called ${call.name}(${call.arguments.replace(/\s+/g, " ").slice(0, 80)})`)
        }
      } else if (msg.role === "tool") {
        const snippet = msg.content.replace(/\s+/g, " ").trim().slice(0, maxToolChars)
        if (snippet.length > 0) {
          tailNotes.push(`- ${msg.toolName ?? "tool"} result: ${snippet}`)
        }
      } else if (msg.content.trim().length > 0) {
        tailNotes.push(`- [${msg.role}] ${msg.content.replace(/\s+/g, " ").trim().slice(0, maxUserChars)}`)
      }
    }
    const collapsedTailText = truncateHeadTail(
      tailNotes.join("\n") || "Continue from the compacted state above.",
      Math.max(240, maxDigestChars)
    )
    if (candidateMessages.length > 0) {
      candidateMessages[0] = {
        role: "user",
        content: `${candidateMessages[0]!.content}\n\nLatest tool round summary:\n${collapsedTailText}`
      }
    } else {
      candidateMessages.push({
        role: "user",
        content: `<compacted_context>\nContext compacted after server max_ctx/context limit (attempt ${attempt}).\n${collapsedTailText}\n</compacted_context>`
      })
    }
  } else if (
    sanitizedTail.length === 1 &&
    sanitizedTail[0]!.role === "user" &&
    candidateMessages.length > 0
  ) {
    // Avoid duplicate user prompt if tailGroup is already the only user message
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
    const sysBudgetChars = attempt >= 4 ? 900 : attempt === 3 ? 1_400 : 3_600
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
      const firstToolByCallId = new Map<string, ChatMessage>()
      for (const toolMsg of followingTools) {
        const id = toolMsg.toolCallId?.trim()
        if (id && id.length > 0 && !firstToolByCallId.has(id)) {
          firstToolByCallId.set(
            id,
            id === toolMsg.toolCallId ? toolMsg : { ...toolMsg, toolCallId: id }
          )
        }
      }
      const seenCallIds = new Set<string>()
      const matchedCalls: Array<NonNullable<ChatMessage["toolCalls"]>[number]> = []
      const matchedTools: Array<ChatMessage> = []
      for (const tc of msg.toolCalls) {
        const id = tc.id.trim()
        if (id.length === 0 || seenCallIds.has(id)) continue
        const pairedTool = firstToolByCallId.get(id)
        if (!pairedTool) continue
        seenCallIds.add(id)
        matchedCalls.push(id === tc.id ? tc : { ...tc, id })
        matchedTools.push(pairedTool)
      }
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
    if (msg.role === "assistant" && msg.toolCalls !== undefined && msg.toolCalls.length === 0) {
      if (msg.content.trim().length > 0 || Boolean(msg.reasoningContent)) {
        const { toolCalls: _dropped, ...plainAssistant } = msg
        out.push(plainAssistant)
      }
      i += 1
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

export function isThinkingOrEmptyPartialAssistant(msg: ChatMessage): boolean {
  return (
    msg.role === "assistant" &&
    msg.content.trim().length === 0 &&
    (!msg.toolCalls || msg.toolCalls.length === 0)
  )
}

function isPairedAnchorLeadMessage(
  messages: ReadonlyArray<ChatMessage>,
  index: number
): boolean {
  if (index < 0 || index + 1 >= messages.length) return false
  const cur = messages[index]!
  const next = messages[index + 1]!
  if (
    cur.role === "user" &&
    cur.content.trimStart().startsWith("<compacted_context>") &&
    next.role === "assistant" &&
    next.content.startsWith("Context compacted.")
  ) {
    return true
  }
  if (
    cur.role === "assistant" &&
    cur.content.trimStart().startsWith(MID_TURN_LEDGER_OPEN_TAG) &&
    next.role === "user" &&
    next.content.startsWith("Earlier rounds compacted into the ledger above.")
  ) {
    return true
  }
  return false
}

/**
 * Compute the sorted intersection of 4-invariant legal compaction cut indices (`ManipulationIndices` parity):
 * 1. Never cut inside an `assistant(toolCalls) -> role: "tool"` span or mid-parallel tool batch,
 *    and never start the retained suffix on an orphaned `role: "tool"` message.
 * 2. Never cut between a real `user` prompt/steering message and an immediately following
 *    empty/thinking-only partial `assistant` step, nor mid-reasoning/tool continuation.
 * 3. Never split paired compaction anchor messages (`<compacted_context>` + ack, `<mid_turn_compacted_ledger>` + continuation)
 *    or leave a leading `role: "system"` message stranded in an unpinned evicted slice.
 * 4. Preserves bijective `tool_call_id <-> tool` pairing across arbitrary repeated compactions.
 */
export function computeLegalCompactionCutIndices(
  messages: ReadonlyArray<ChatMessage>
): ReadonlyArray<number> {
  const n = messages.length
  if (n === 0) return [0]

  // Build unsplittable intervals `[start, end)` (cutting at `k` where `start < k < end` is forbidden).
  const unsplittableIntervals: Array<{ readonly start: number; readonly end: number }> = []

  for (let i = 0; i < n; i += 1) {
    const msg = messages[i]!
    // 1. Assistant toolCalls + all matching tool results (including parallel batches & non-adjacent matches before next round)
    if (msg.role === "assistant" && msg.toolCalls && msg.toolCalls.length > 0) {
      const callIds = new Set(msg.toolCalls.map((tc) => tc.id.trim()).filter(Boolean))
      let end = i + 1
      while (end < n && messages[end]!.role === "tool") {
        end += 1
      }
      // Also extend span if a matching tool result appears before the next assistant(toolCalls)
      for (let scan = end; scan < n; scan += 1) {
        const candidate = messages[scan]!
        if (candidate.role === "assistant" && candidate.toolCalls && candidate.toolCalls.length > 0) {
          break
        }
        if (
          candidate.role === "tool" &&
          candidate.toolCallId &&
          callIds.has(candidate.toolCallId.trim())
        ) {
          end = Math.max(end, scan + 1)
        }
      }
      if (end > i + 1) {
        unsplittableIntervals.push({ start: i, end })
      }
    }

    // 2a. User prompt/steering -> immediately following empty/thinking-only partial assistant step
    if (
      msg.role === "user" &&
      !isCompactionImmuneMessage(msg) &&
      !msg.content.trimStart().startsWith("<compacted_context>") &&
      !msg.content.trimStart().startsWith("<post_compaction_restoration") &&
      i + 1 < n &&
      isThinkingOrEmptyPartialAssistant(messages[i + 1]!)
    ) {
      let end = i + 2
      while (end < n && isThinkingOrEmptyPartialAssistant(messages[end]!)) {
        end += 1
      }
      unsplittableIntervals.push({ start: i, end })
    }

    // 2b. Reasoning/empty partial assistant -> immediately following assistant/tool continuation
    if (
      isThinkingOrEmptyPartialAssistant(msg) &&
      Boolean(msg.reasoningContent || msg.reasoningEncryptedContent) &&
      i + 1 < n &&
      (messages[i + 1]!.role === "assistant" || messages[i + 1]!.role === "tool")
    ) {
      unsplittableIntervals.push({ start: i, end: i + 2 })
    }

    // 3. Paired 2-message compaction anchor blocks
    if (isPairedAnchorLeadMessage(messages, i)) {
      unsplittableIntervals.push({ start: i, end: i + 2 })
    }
  }

  const legal: Array<number> = []
  for (let k = 0; k <= n; k += 1) {
    if (k < n && messages[k]!.role === "tool") {
      continue
    }
    // Never leave leading `system` messages unpinned in `[0, k)` when slicing raw turn arrays directly
    if (k > 0 && messages[k - 1]!.role === "system") {
      continue
    }
    let insideSpan = false
    for (const span of unsplittableIntervals) {
      if (k > span.start && k < span.end) {
        insideSpan = true
        break
      }
    }
    if (!insideSpan) {
      legal.push(k)
    }
  }

  if (legal.length === 0 || legal[legal.length - 1] !== n) {
    legal.push(n)
  }
  return legal
}

export interface SnapCompactionCutOptions {
  readonly keepRecentTokens?: number | undefined
  readonly direction?: "backward" | "forward" | "nearest" | undefined
  readonly strictTokenBudget?: boolean | undefined
}

/**
 * Snap an arbitrary candidate split index (or `keepRecentTokens` budget) onto the nearest
 * 4-invariant legal compaction cut boundary.
 */
export function snapCompactionCutIndex(
  messages: ReadonlyArray<ChatMessage>,
  rawCutIndex: number,
  options: SnapCompactionCutOptions = {}
): number {
  const n = messages.length
  if (n === 0) return 0
  const legal = computeLegalCompactionCutIndices(messages)

  if (options.keepRecentTokens !== undefined && Number.isFinite(options.keepRecentTokens)) {
    const budget = Math.max(0, Math.floor(options.keepRecentTokens))
    if (budget <= 0) {
      return n
    }
    // Walk legal cut indices from earliest (largest retained suffix) to latest (smallest retained suffix)
    // and pick the earliest legal boundary whose suffix fits within `budget`.
    let suffixTokens = estimateHistoryTokens(messages)
    let cursor = 0
    for (const candidate of legal) {
      while (cursor < candidate) {
        suffixTokens -= estimateMessageTokens(messages[cursor]!)
        cursor += 1
      }
      if (suffixTokens <= budget) {
        // If `strictTokenBudget !== true` and `candidate === n` while a non-empty legal exchange exists,
        // keep the final legal exchange if rawCutIndex requested keeping at least 1 message.
        if (
          candidate === n &&
          options.strictTokenBudget === false &&
          legal.length >= 2 &&
          rawCutIndex < n
        ) {
          return legal[legal.length - 2]!
        }
        return candidate
      }
    }
    return n
  }

  const clamped = Math.max(0, Math.min(n, Math.floor(rawCutIndex)))
  const direction = options.direction ?? "backward"

  if (direction === "backward") {
    let best = legal[0]!
    for (const k of legal) {
      if (k <= clamped) {
        best = k
      } else {
        break
      }
    }
    if (best <= clamped) return best
    return legal[0]!
  }

  if (direction === "forward") {
    for (const k of legal) {
      if (k >= clamped) return k
    }
    return n
  }

  // `direction === "nearest"`
  let nearest = legal[0]!
  let bestDist = Math.abs(nearest - clamped)
  for (const k of legal) {
    const dist = Math.abs(k - clamped)
    if (dist < bestDist) {
      bestDist = dist
      nearest = k
    }
  }
  return nearest
}

export interface CompactionBoundaryPartition {
  readonly pinnedSystemMessages: ReadonlyArray<ChatMessage>
  readonly pinnedImmuneMessages: ReadonlyArray<ChatMessage>
  readonly evictedMessages: ReadonlyArray<ChatMessage>
  readonly retainedTail: ReadonlyArray<ChatMessage>
  readonly cutIndex: number
  readonly legalCutIndices: ReadonlyArray<number>
}

/**
 * Partition a conversation array at a 4-invariant legal cut boundary while preserving:
 * - Leading `role: "system"` messages in `pinnedSystemMessages` (never dropped or split)
 * - Compaction-immune blocks from `[0, cutIndex)` in `pinnedImmuneMessages` (deduplicated)
 * - 100% bijective `tool_call_id <-> tool` pairing in `retainedTail`.
 */
export function partitionCompactionHistory(
  messages: ReadonlyArray<ChatMessage>,
  options: {
    readonly rawCutIndex?: number | undefined
    readonly keepRecentTokens?: number | undefined
    readonly keepRecentCount?: number | undefined
    readonly direction?: "backward" | "forward" | "nearest" | undefined
    readonly strictTokenBudget?: boolean | undefined
  } = {}
): CompactionBoundaryPartition {
  let sysCount = 0
  while (sysCount < messages.length && messages[sysCount]!.role === "system") {
    sysCount += 1
  }
  const pinnedSystemMessages = messages.slice(0, sysCount)
  const nonSystem = sysCount > 0 ? messages.slice(sysCount) : messages

  const legalCutIndices = computeLegalCompactionCutIndices(nonSystem)
  const defaultRawCut =
    options.rawCutIndex !== undefined
      ? options.rawCutIndex
      : options.keepRecentCount !== undefined
        ? Math.max(0, nonSystem.length - Math.max(0, Math.floor(options.keepRecentCount)))
        : 0

  const cutIndex = snapCompactionCutIndex(nonSystem, defaultRawCut, {
    keepRecentTokens: options.keepRecentTokens,
    direction: options.direction,
    strictTokenBudget: options.strictTokenBudget
  })

  const rawEvicted = nonSystem.slice(0, cutIndex)
  const rawRetained = nonSystem.slice(cutIndex)

  const pinnedImmuneMessages: Array<ChatMessage> = []
  const evictedMessages: Array<ChatMessage> = []
  const seenImmuneContent = new Set<string>()
  for (const m of rawRetained) {
    if (isCompactionImmuneMessage(m)) {
      seenImmuneContent.add(m.content.trim())
    }
  }
  for (const m of rawEvicted) {
    if (m.role !== "tool" && isCompactionImmuneMessage(m)) {
      const key = m.content.trim()
      if (!seenImmuneContent.has(key)) {
        seenImmuneContent.add(key)
        pinnedImmuneMessages.push(stripReasoningFromMessage(m))
      }
      continue
    }
    evictedMessages.push(m)
  }

  // Ensure 100% bijective tool_call_id <-> tool pairing even if input had pre-existing malformed records.
  const retainedTail = repairToolPairInvariants(rawRetained)

  return {
    pinnedSystemMessages,
    pinnedImmuneMessages,
    evictedMessages,
    retainedTail,
    cutIndex,
    legalCutIndices
  }
}

function alignSplitIndexToApiRound(history: ReadonlyArray<ChatMessage>, splitIdx: number): number {
  return snapCompactionCutIndex(history, splitIdx, { direction: "backward" })
}

export function isCompactionImmuneMessage(msg: ChatMessage): boolean {
  return (
    msg.content.includes(CONTEXT_NOTES_OPEN_TAG) ||
    msg.content.includes(STANDING_USER_REJECTIONS_OPEN_TAG) ||
    msg.content.includes("<smolscan_session_ledger>") ||
    msg.content.includes("<compaction_immune_gotchas>") ||
    msg.content.includes("<invoked_skills>") ||
    msg.content.includes("<verified_memory>") ||
    msg.content.includes("<goal_objective>") ||
    msg.content.includes("<rsi_loop>")
  )
}

const TOOL_REJECTION_OR_PERMISSION_DENIAL_RE =
  /^(?:User denied execution of|User denied\b|Tool execution denied\b|Permission denied\b|Proposed edit rejected\b|Plan rejected\b|Control request rejected\b|User rejected\b)/i

const DENIED_OR_ERRORED_READ_RESULT_RE =
  /^(?:Error:|Tool error:|Refused:|Invalid arguments|File not found|ENOENT:|EACCES:|EISDIR:|Permission denied|Tool execution denied|User denied|<tool_use_error>|Aborted\b)/i

export function isDeniedOrErroredReadResult(content: string): boolean {
  const trimmed = content.trimStart()
  if (trimmed.length === 0) return false
  return DENIED_OR_ERRORED_READ_RESULT_RE.test(trimmed)
}

function normalizeTrackedPathForExclusion(rawPath: string, cwd?: string): string {
  const trimmed = rawPath.trim()
  if (trimmed.length === 0) return ""
  if (cwd && cwd.trim().length > 0) {
    return path.resolve(cwd, trimmed).replace(/\\/g, "/")
  }
  const posix = trimmed.replace(/\\/g, "/")
  const normalized = path.posix.normalize(posix)
  return normalized.startsWith("./") ? normalized.slice(2) : normalized
}

/**
 * Identify file paths whose latest file operation in `messages` was a denied or errored `read`
 * (and not superseded later by a successful `read`, `write`, or `edit`).
 */
export function extractDeniedOrErroredReadPaths(
  messages: ReadonlyArray<ChatMessage>,
  cwd?: string
): ReadonlySet<string> {
  const callById = new Map<string, { readonly name: string; readonly arguments: string }>()
  for (const msg of messages) {
    if (msg.role === "assistant" && msg.toolCalls) {
      for (const tc of msg.toolCalls) {
        callById.set(tc.id, tc)
      }
    }
  }

  const deniedPaths = new Set<string>()
  for (const msg of messages) {
    if (msg.role !== "tool") continue
    const paired = msg.toolCallId ? callById.get(msg.toolCallId) : undefined
    const toolName = (msg.toolName ?? paired?.name ?? "").trim().toLowerCase()
    if (
      toolName !== "read" &&
      toolName !== "read_file" &&
      toolName !== "read_image" &&
      toolName !== "write" &&
      toolName !== "write_file" &&
      toolName !== "edit" &&
      toolName !== "edit_file" &&
      toolName !== "multi_edit" &&
      toolName !== "notebook_edit"
    ) {
      continue
    }
    const parsedArgs = paired ? safeParseJsonObject(paired.arguments) : {}
    const rawTarget = pickStringArg(
      parsedArgs,
      "filePath",
      "file_path",
      "path",
      "notebook_path"
    )
    if (!rawTarget) continue
    const normAbs = normalizeTrackedPathForExclusion(rawTarget, cwd)
    const normRel = normalizeTrackedPathForExclusion(rawTarget)
    const isReadOp =
      toolName === "read" || toolName === "read_file" || toolName === "read_image"
    if (isReadOp) {
      if (isDeniedOrErroredReadResult(msg.content)) {
        if (normAbs) deniedPaths.add(normAbs)
        if (normRel) deniedPaths.add(normRel)
      } else {
        if (normAbs) deniedPaths.delete(normAbs)
        if (normRel) deniedPaths.delete(normRel)
      }
    } else if (!looksLikeToolFailure(msg.content) && !isDeniedOrErroredReadResult(msg.content)) {
      if (normAbs) deniedPaths.delete(normAbs)
      if (normRel) deniedPaths.delete(normRel)
    }
  }

  return deniedPaths
}

const USER_STANDING_CONSTRAINT_CLAUSE_RE =
  /\b(?:don't|do\s+not|never|stop\s+[a-z]+ing|must\s+not|please\s+don't|please\s+avoid|instead\s+of)\b|^(?:no[,!:\s]+(?:don't|do\s+not|use|keep|leave|skip|stop)|reject(?:ed)?\b|cancel\s+that\b|revert\s+that\b)|\[(?:plan|tool|command|edit)\s+rejected\]/i

function stripFencedCodeBlocks(text: string): string {
  return text.replace(/```[\s\S]*?```/g, " ")
}

function normalizeRejectionDedupKey(item: string): string {
  return item
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[.;,!]+$/g, "")
    .trim()
}

function parsePriorStandingRejectionsBlock(content: string): ReadonlyArray<string> {
  const out: Array<string> = []
  const blockRe = /<standing_user_rejections>([\s\S]*?)<\/standing_user_rejections>/g
  let match: RegExpExecArray | null
  while ((match = blockRe.exec(content)) !== null) {
    const inner = match[1] ?? ""
    for (const rawLine of inner.split(/\r?\n/)) {
      const line = rawLine.trim()
      if (line.startsWith("- ")) {
        const body = line.slice(2).trim()
        if (body.length > 0) out.push(body)
      }
    }
  }
  return out
}

/**
 * Deterministically extract standing user constraints, explicit corrections, and rejected
 * tool/plan approvals (`PROCESSED_REJECTIONS` parity), deduplicated across multi-compaction cycles.
 */
export function extractStandingUserRejections(
  messages: ReadonlyArray<ChatMessage>,
  options: {
    readonly maxItems?: number | undefined
    readonly maxItemChars?: number | undefined
  } = {}
): ReadonlyArray<string> {
  const maxItems = Math.max(1, Math.floor(options.maxItems ?? MAX_STANDING_USER_REJECTIONS_ITEMS))
  const maxItemChars = Math.max(80, Math.floor(options.maxItemChars ?? 240))

  const callById = new Map<string, { readonly name: string; readonly arguments: string }>()
  for (const msg of messages) {
    if (msg.role === "assistant" && msg.toolCalls) {
      for (const tc of msg.toolCalls) {
        callById.set(tc.id, tc)
      }
    }
  }

  const orderedByKey = new Map<string, string>()
  const addItem = (raw: string): void => {
    const cleaned = raw.replace(/\s+/g, " ").trim()
    if (cleaned.length < 4) return
    const clipped =
      cleaned.length > maxItemChars ? `${cleaned.slice(0, maxItemChars - 3)}...` : cleaned
    const key = normalizeRejectionDedupKey(clipped)
    if (key.length === 0) return
    if (orderedByKey.has(key)) {
      // Refresh chronological recency without duplicating
      orderedByKey.delete(key)
    }
    orderedByKey.set(key, clipped)
  }

  for (const msg of messages) {
    if (msg.content.includes(STANDING_USER_REJECTIONS_OPEN_TAG)) {
      for (const prev of parsePriorStandingRejectionsBlock(msg.content)) {
        addItem(prev)
      }
    }

    if (msg.role === "tool") {
      const trimmed = msg.content.trim()
      if (TOOL_REJECTION_OR_PERMISSION_DENIAL_RE.test(trimmed)) {
        const paired = msg.toolCallId ? callById.get(msg.toolCallId) : undefined
        const parsedArgs = paired ? safeParseJsonObject(paired.arguments) : {}
        const target =
          pickStringArg(parsedArgs, "command", "filePath", "file_path", "path", "url") || ""
        const firstLine = trimmed.split(/\r?\n/)[0]?.trim() ?? trimmed
        const formatted =
          paired && target && !firstLine.includes(target.slice(0, 32))
            ? `[Tool rejected: ${paired.name}(${target.slice(0, 80)})] ${firstLine}`
            : `[Tool rejected] ${firstLine}`
        addItem(formatted)
      }
      continue
    }

    if (msg.role !== "user") continue
    if (isSyntheticMidTurnUserMessage(msg)) continue
    if (
      msg.content.trimStart().startsWith("<compacted_context>") ||
      msg.content.trimStart().startsWith(STANDING_USER_REJECTIONS_OPEN_TAG) ||
      msg.content.trimStart().startsWith("<smolscan_session_ledger>")
    ) {
      continue
    }

    const proseOnly = stripFencedCodeBlocks(extractSubstantiveUserPromptText(msg.content))
    for (const rawLine of proseOnly.split(/\r?\n/)) {
      const line = rawLine.trim()
      if (line.length === 0) continue
      // Split multi-sentence paragraphs on sentence boundaries while keeping concise lines intact
      const clauses = line.length > maxItemChars ? line.split(/(?<=[.!?])\s+/) : [line]
      for (const clause of clauses) {
        const trimmedClause = clause.trim()
        if (trimmedClause.length < 6) continue
        // Skip rhetorical questions like "Why don't we..." that are suggestions rather than rejections
        if (/^(?:why\s+don't\s+(?:we|you)|don't\s+you\s+think)\b/i.test(trimmedClause)) {
          continue
        }
        if (USER_STANDING_CONSTRAINT_CLAUSE_RE.test(trimmedClause)) {
          addItem(trimmedClause)
        }
      }
    }
  }

  const all = [...orderedByKey.values()]
  return all.slice(-maxItems)
}

export function formatStandingUserRejectionsBlock(
  items: ReadonlyArray<string>,
  options: { readonly maxTokens?: number | undefined } = {}
): string {
  if (items.length === 0) return ""
  const maxTokens = Math.max(
    64,
    Math.floor(options.maxTokens ?? MAX_STANDING_USER_REJECTIONS_TOKENS)
  )
  const maxChars = Math.max(
    240,
    Math.floor(maxTokens * CONSERVATIVE_CHARS_PER_TOKEN)
  )
  const header =
    "Standing user constraints & rejected actions (carry forward verbatim — do NOT violate or re-propose):"
  const overhead =
    STANDING_USER_REJECTIONS_OPEN_TAG.length +
    STANDING_USER_REJECTIONS_CLOSE_TAG.length +
    header.length +
    6

  // Select newest-first within `maxChars`, then restore chronological order
  const selectedReversed: Array<string> = []
  let usedChars = overhead
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const bullet = `- ${items[i]!}`
    if (selectedReversed.length > 0 && usedChars + bullet.length + 1 > maxChars) {
      break
    }
    const boundedBullet =
      usedChars + bullet.length + 1 > maxChars
        ? `- ${items[i]!.slice(0, Math.max(32, maxChars - usedChars - 6))}...`
        : bullet
    selectedReversed.push(boundedBullet)
    usedChars += boundedBullet.length + 1
  }
  if (selectedReversed.length === 0) return ""
  selectedReversed.reverse()
  return `${STANDING_USER_REJECTIONS_OPEN_TAG}\n${header}\n${selectedReversed.join("\n")}\n${STANDING_USER_REJECTIONS_CLOSE_TAG}`
}

const VERIFICATION_COMMAND_ANCHOR_RE =
  /\b(?:pnpm|npm|yarn|bun|vitest|tsc|tsgo|tsrs|pytest|cargo|coax|make|go\s+test|check|verify|test(?::[a-z0-9_-]+)?)\b/i

function parsePriorRecentStateAnchor(content: string): {
  readonly branchOrWorktree?: string | undefined
  readonly mutatedFiles: ReadonlyArray<string>
  readonly lastVerification?: string | undefined
  readonly openTasks: ReadonlyArray<string>
} {
  let branchOrWorktree: string | undefined
  const mutatedFiles: Array<string> = []
  let lastVerification: string | undefined
  const openTasks: Array<string> = []

  const re = /<recent-state-anchor>([\s\S]*?)<\/recent-state-anchor>/g
  let m: RegExpExecArray | null
  while ((m = re.exec(content)) !== null) {
    const body = m[1] ?? ""
    for (const rawLine of body.split(/\r?\n/)) {
      const line = rawLine.trim()
      if (line.startsWith("Branch/worktree:")) {
        const v = line.slice("Branch/worktree:".length).trim()
        if (v) branchOrWorktree = v
      } else if (line.startsWith("Mutated files:")) {
        const rawList = line.slice("Mutated files:".length).trim()
        for (const item of rawList.split(",").map((s) => s.trim()).filter(Boolean)) {
          if (!mutatedFiles.includes(item)) mutatedFiles.push(item)
        }
      } else if (line.startsWith("Last verification:")) {
        const v = line.slice("Last verification:".length).trim()
        if (v) lastVerification = v
      } else if (line.startsWith("Open tasks:")) {
        const v = line.slice("Open tasks:".length).trim()
        for (const item of v.split(";").map((s) => s.trim()).filter(Boolean)) {
          if (!openTasks.includes(item)) openTasks.push(item)
        }
      }
    }
  }
  return { branchOrWorktree, mutatedFiles, lastVerification, openTasks }
}

/**
 * Build a deterministic `<= 2,000`-char `<recent-state-anchor>` capturing operational ground truth:
 * active git branch/worktree, recently mutated file paths (`write`/`edit`), last verification
 * command status (`PASS`/`FAIL`), active open tasks, and the newest retained assistant turn.
 */
export function buildRecentStateAnchor(
  messages: ReadonlyArray<ChatMessage>,
  options: {
    readonly activeWorktree?: string | undefined
    readonly activeBranch?: string | undefined
    readonly openTasks?: ReadonlyArray<string> | undefined
    readonly newestRetainedAssistantText?: string | undefined
    readonly maxChars?: number | undefined
  } = {}
): string {
  const maxChars = Math.min(
    MAX_RECENT_STATE_ANCHOR_CHARS,
    Math.max(200, Math.floor(options.maxChars ?? MAX_RECENT_STATE_ANCHOR_CHARS))
  )

  let detectedBranch = options.activeBranch?.trim() || undefined
  let detectedWorktree = options.activeWorktree?.trim() || undefined
  const mutatedSet = new Set<string>()
  let lastVerification: string | undefined
  let openTasks: Array<string> = options.openTasks ? [...options.openTasks] : []
  let latestAssistantProse = options.newestRetainedAssistantText?.trim() || ""

  const toolResultById = new Map<string, ChatMessage>()
  for (const msg of messages) {
    if (msg.content.includes(RECENT_STATE_ANCHOR_OPEN_TAG)) {
      const prior = parsePriorRecentStateAnchor(msg.content)
      if (!detectedWorktree && !detectedBranch && prior.branchOrWorktree) {
        detectedWorktree = prior.branchOrWorktree
      }
      for (const f of prior.mutatedFiles) mutatedSet.add(f)
      if (prior.lastVerification) lastVerification = prior.lastVerification
      if (openTasks.length === 0 && prior.openTasks.length > 0) {
        openTasks = [...prior.openTasks]
      }
    }
    if (msg.role === "tool" && msg.toolCallId) {
      toolResultById.set(msg.toolCallId, msg)
    }
  }

  for (const msg of messages) {
    if (!detectedWorktree) {
      const wtMatch = /Active worktree:\s*([^\r\n]+)/.exec(msg.content)
      if (wtMatch?.[1]) detectedWorktree = wtMatch[1].trim()
    }
    if (!detectedBranch) {
      const brMatch = /\bOn branch\s+([A-Za-z0-9._/-]+)/.exec(msg.content)
      if (brMatch?.[1]) detectedBranch = brMatch[1].trim()
    }
    if (msg.role === "user" && msg.content.includes("<restored_todos")) {
      const parsedTodos: Array<string> = []
      for (const rawLine of msg.content.split(/\r?\n/)) {
        const m = /^-\s*[◐○]\s*\((in_progress|pending)\)\s*(.+?)(?:\s*\[id:[^\]]+\])?$/.exec(
          rawLine.trim()
        )
        if (m?.[2]) parsedTodos.push(`${m[2].trim()} (${m[1]})`)
      }
      if (parsedTodos.length > 0 && !options.openTasks) {
        openTasks = parsedTodos
      }
    }

    if (msg.role === "assistant") {
      if (
        !options.newestRetainedAssistantText &&
        msg.content.trim().length > 0 &&
        !msg.content.startsWith("Context compacted.") &&
        !msg.content.includes(MID_TURN_LEDGER_OPEN_TAG)
      ) {
        latestAssistantProse = msg.content.replace(/\s+/g, " ").trim()
      }
      if (!msg.toolCalls) continue
      for (const tc of msg.toolCalls) {
        const args = safeParseJsonObject(tc.arguments)
        const toolOut = toolResultById.get(tc.id)?.content ?? ""
        const lower = tc.name.toLowerCase()

        if (
          lower === "write" ||
          lower === "write_file" ||
          lower === "edit" ||
          lower === "edit_file" ||
          lower === "multi_edit" ||
          lower === "notebook_edit"
        ) {
          const target = pickStringArg(args, "filePath", "file_path", "path", "notebook_path")
          if (target && !looksLikeToolFailure(toolOut) && !isDeniedOrErroredReadResult(toolOut)) {
            mutatedSet.delete(target)
            mutatedSet.add(target)
          }
          continue
        }

        if (lower === "todowrite" && !options.openTasks) {
          const rawTodos = args["todos"]
          const todoArr: ReadonlyArray<unknown> = Array.isArray(rawTodos)
            ? rawTodos
            : typeof rawTodos === "string"
              ? (() => {
                  try {
                    const p: unknown = JSON.parse(rawTodos)
                    return Array.isArray(p) ? p : []
                  } catch {
                    return []
                  }
                })()
              : []
          const active: Array<string> = []
          for (const item of todoArr) {
            if (typeof item === "object" && item !== null) {
              const rec = item as Record<string, unknown>
              const status = typeof rec["status"] === "string" ? rec["status"] : ""
              const content = typeof rec["content"] === "string" ? rec["content"].trim() : ""
              if ((status === "in_progress" || status === "pending") && content.length > 0) {
                active.push(`${content.slice(0, 80)} (${status})`)
              }
            }
          }
          openTasks = active
          continue
        }

        if (lower === "bash" || lower === "shell" || lower === "exec_command") {
          const cmd = pickStringArg(args, "command", "cmd").replace(/\s+/g, " ")
          if (!cmd) continue
          const wtCmdMatch = /\bgit\s+(?:-C\s+\S+\s+)?worktree\s+add\s+(?:-[bB]\s+(\S+)\s+)?(\S+)/.exec(
            cmd
          )
          if (wtCmdMatch && !looksLikeToolFailure(toolOut)) {
            if (wtCmdMatch[1] && !options.activeBranch) detectedBranch = wtCmdMatch[1]
            if (wtCmdMatch[2] && !options.activeWorktree) detectedWorktree = wtCmdMatch[2]
          }
          const checkoutMatch = /\bgit\s+(?:checkout\s+-[bB]|switch\s+-[cC])\s+([A-Za-z0-9._/-]+)/.exec(
            cmd
          )
          if (checkoutMatch?.[1] && !looksLikeToolFailure(toolOut) && !options.activeBranch) {
            detectedBranch = checkoutMatch[1]
          }
          if (VERIFICATION_COMMAND_ANCHOR_RE.test(cmd) && toolOut.trim().length > 0) {
            const sanitizedOut = sanitizeToolOutputForCompaction(toolOut)
            const { exitTag, oneLine } = summarizeBashResultOneLine(sanitizedOut)
            const failed =
              (exitTag !== "exit 0" && exitTag !== "done") ||
              /\b(?:FAIL|FAILED|AssertionError|error TS\d+)\b/.test(sanitizedOut)
            const verdict = failed ? "FAIL" : "PASS"
            const suffix = oneLine.length > 0 ? ` — ${oneLine.slice(0, 80)}` : ""
            lastVerification = `[VERIFIED] ${verdict} (${exitTag}) \`${cmd.slice(0, 80)}\`${suffix}`
          }
        }
      }
    }
  }

  const lines: Array<string> = []
  const branchWorktreeParts = [
    detectedBranch ? `branch=${detectedBranch}` : "",
    detectedWorktree ? `worktree=${detectedWorktree}` : ""
  ].filter(Boolean)
  if (branchWorktreeParts.length > 0) {
    lines.push(`Branch/worktree: ${branchWorktreeParts.join(" · ")}`)
  }
  const recentMutated = [...mutatedSet].reverse().slice(0, 12)
  if (recentMutated.length > 0) {
    lines.push(`Mutated files: ${recentMutated.join(", ")}`)
  }
  if (lastVerification) {
    lines.push(`Last verification: ${lastVerification}`)
  }
  if (openTasks.length > 0) {
    lines.push(`Open tasks: ${openTasks.slice(0, 6).join("; ")}`)
  }
  if (latestAssistantProse.length > 0) {
    lines.push(
      `Newest retained assistant state (already completed — do NOT summarize as pending): ${latestAssistantProse.slice(0, 420)}`
    )
  }

  if (lines.length === 0) return ""
  const tagOverhead = RECENT_STATE_ANCHOR_OPEN_TAG.length + RECENT_STATE_ANCHOR_CLOSE_TAG.length + 2
  const innerBudget = Math.max(64, maxChars - tagOverhead)
  let inner = lines.join("\n")
  if (inner.length > innerBudget) {
    inner = `${inner.slice(0, Math.max(32, innerBudget - 12)).trimEnd()}\n…[clipped]`
  }
  return `${RECENT_STATE_ANCHOR_OPEN_TAG}\n${inner}\n${RECENT_STATE_ANCHOR_CLOSE_TAG}`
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
    readonly retry?: ProviderRetryOptions | undefined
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
            const rawText =
              m.message.role === "tool"
                ? sanitizeToolOutputForCompaction(m.message.content)
                : m.message.content
            if (m.action === "key_facts") {
              condensedLines.push(
                `- [${m.message.role}${m.message.toolName ? `:${m.message.toolName}` : ""}] ${rawText.replace(/\s+/g, " ").slice(0, 260)}`
              )
            } else if (m.action === "one_line") {
              condensedLines.push(
                `- [${m.message.role}${m.message.toolName ? `:${m.message.toolName}` : ""}] ${rawText.replace(/\s+/g, " ").slice(0, 100)}`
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
          const sanitizedTool = sanitizeToolOutputForCompaction(msg.content)
          condensedLines.push(
            `- [tool${msg.toolName ? `:${msg.toolName}` : ""}] ${sanitizedTool.replace(/\s+/g, " ").slice(0, 200)}`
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
    const decisionAnchor = buildRecentStateAnchor(history)
    if (condensedLines.length > 0) {
      const boundedCondensed = condensedLines.slice(-48)
      const anchorSuffix = decisionAnchor.length > 0 ? `\n\n${decisionAnchor}` : ""
      rawCompacted.push({
        role: "user",
        content: `<compacted_context>\nFocus: ${activeQuery}\n${boundedCondensed.join("\n")}${anchorSuffix}\n</compacted_context>`
      })
    }
    const standingRejections = extractStandingUserRejections(history)
    const standingRejectionsBlock = formatStandingUserRejectionsBlock(standingRejections)
    const filteredRetained = retainedMessages.filter(
      (m) => !m.content.includes(STANDING_USER_REJECTIONS_OPEN_TAG)
    )
    const filteredRecent = recent.filter(
      (m) => !m.content.includes(STANDING_USER_REJECTIONS_OPEN_TAG)
    )
    if (standingRejectionsBlock.length > 0) {
      rawCompacted.push({
        role: "user",
        content: standingRejectionsBlock
      })
    }
    const compactedRetained = stripImagesOutsideActiveWindow(filteredRetained, {
      maxRecentMessages: 0,
      maxActiveImages: 0,
      reason: "compacted"
    })
    rawCompacted.push(...compactedRetained, ...filteredRecent)
    const compactedMessages = repairToolPairInvariants(rawCompacted)

    // If still very large and no decision server scored chunks, delegate to standard compactor
    if (compactedMessages.length === 0) {
      const base = yield* compactConversationHistory(endpoint, history, {
        focus: options.focus,
        signal: options.signal,
        fetchImpl: options.fetchImpl,
        retry: options.retry
      })
      return { ...base, chunks, fallback }
    }

    const omittedCount = chunks.filter((c) => c.action === "omit").length
    const verbatimCount = chunks.filter((c) => c.action === "keep_verbatim").length
    const summary = `Meta-attention compaction (${fallback ? "heuristic" : "Decision-8B"}): kept ${verbatimCount} verbatim, condensed ${condensedLines.length}, omitted ${omittedCount}.`
    const afterTokens = estimateHistoryTokens(compactedMessages)
    const savedTokens = beforeTokens - afterTokens
    const minRequiredSavings = Math.min(
      Math.floor(0.5 * beforeTokens),
      Math.max(2_000, Math.floor(0.15 * beforeTokens))
    )
    if (savedTokens < minRequiredSavings && hasTrimmableHistoricalToolOutputs(history)) {
      const targetWindow = resolveModelContextWindowTokens(endpoint)
      const shakeTarget = Math.min(
        Math.floor(0.45 * targetWindow),
        Math.max(256, Math.floor(0.55 * beforeTokens))
      )
      const shaken = planProgressiveShakeCompaction(history, {
        targetTokens: shakeTarget,
        keepRecentRounds: Math.max(1, keepRecentCount),
        protectActiveUserPrompt: true,
        activeUserPrompt: options.focus
      })
      if (shaken.compacted && shaken.compactedMessages.length > 0) {
        const shakenAfterTokens = estimateHistoryTokens(shaken.compactedMessages)
        if (shakenAfterTokens < afterTokens) {
          const shakeSummary = `Deterministic shake compaction (meta-attention saved ${savedTokens} tok < 15% floor): ${beforeTokens} → ${shakenAfterTokens} tok (stage ${shaken.stageReached}).`
          const receipt: DecisionAuditReceipt = {
            id: `dec_${crypto.randomBytes(4).toString("hex")}`,
            kind: "compaction",
            model: `${usedDecisionModel}+shake`,
            layout: "state_sees_no_questions",
            latencyMs,
            fallback,
            verdict: `shake_fallthrough:stage=${shaken.stageReached},archived=${shaken.archivedToolOutputs},stubbed=${shaken.stubbedToolOutputs}`,
            probabilities: Object.fromEntries(
              chunks.slice(0, 16).map((c) => [`chunk_${c.index}`, c.score])
            ),
            timestamp: new Date().toISOString()
          }
          options.store?.record(receipt)
          return {
            compactedMessages: shaken.compactedMessages,
            summary: shakeSummary,
            beforeMessages,
            afterMessages: shaken.compactedMessages.length,
            beforeTokens,
            afterTokens: shakenAfterTokens,
            usedModel: !fallback,
            chunks,
            fallback,
            receipt
          }
        }
      }
    }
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

export const MID_TURN_COMPACT_HIGH_WATER_RATIO = 0.65
export const MID_TURN_COMPACT_KEEP_RECENT_ROUNDS = 6
export const MID_TURN_COMPACT_COOLDOWN_ROUNDS = 6
export const DEFAULT_CLOUD_MID_TURN_SOFT_BUDGET_TOKENS = 128_000
export const CONSERVATIVE_CHARS_PER_TOKEN = 3.5
const MID_TURN_LEDGER_MAX_CHARS = 4_500
const MID_TURN_LEDGER_OPEN_TAG = "<mid_turn_compacted_ledger>"
const MID_TURN_LEDGER_CLOSE_TAG = "</mid_turn_compacted_ledger>"

export interface MidTurnCompactionOptions {
  readonly enabled?: boolean | undefined
  readonly highWaterRatio?: number | undefined
  readonly keepRecentRounds?: number | undefined
  readonly cooldownRounds?: number | undefined
  readonly softBudgetTokens?: number | undefined
}

export interface MidTurnCompactionResult {
  readonly compacted: boolean
  readonly reason?: "insufficient_rounds" | "no_reduction" | "missing_system" | undefined
  readonly compactedMessages: ReadonlyArray<ChatMessage>
  readonly ledger: string
  readonly beforeMessages: number
  readonly afterMessages: number
  readonly beforeTokens: number
  readonly afterTokens: number
  readonly archivedRounds: number
  readonly archivedToolOutputs: number
  readonly keptRecentRounds: number
  readonly filesRead: ReadonlyArray<string>
  readonly filesEdited: ReadonlyArray<string>
  readonly spillLogRefs: ReadonlyArray<string>
}

export function estimateMessageChars(message: ChatMessage): number {
  let chars = message.content.length + 16
  if (message.reasoningContent) {
    chars += message.reasoningContent.length
  }
  if (message.toolCalls) {
    for (const call of message.toolCalls) {
      chars += call.name.length + call.arguments.length + 24
    }
  }
  if (message.images && message.images.length > 0) {
    chars += message.images.length * 4_200
  }
  return chars
}

export function estimateHistoryChars(messages: ReadonlyArray<ChatMessage>): number {
  let total = 0
  for (const msg of messages) {
    total += estimateMessageChars(msg)
  }
  return total
}

export function estimateConservativeTokensFromChars(chars: number): number {
  if (chars <= 0) return 0
  return Math.ceil(chars / CONSERVATIVE_CHARS_PER_TOKEN)
}

/**
 * Conservative `chars / 3.5` prompt token estimator used whenever a provider omits
 * `usage.prompt_tokens` or to project token growth after appending tool outputs.
 */
export function estimateTurnPromptTokensConservative(
  messages: ReadonlyArray<ChatMessage>
): number {
  if (messages.length === 0) return 0
  return Math.max(4, estimateConservativeTokensFromChars(estimateHistoryChars(messages)))
}

export function resolveMidTurnContextBudgetTokens(
  endpoint: {
    readonly model: string
    readonly provider: string
    readonly contextLimit?: number | undefined
  },
  options: {
    readonly contextWindowOverride?: number | undefined
    readonly learnedContextWindow?: number | undefined
    readonly softBudgetOverride?: number | undefined
  } = {}
): number {
  const baseWindow =
    options.contextWindowOverride !== undefined &&
    Number.isFinite(options.contextWindowOverride) &&
    options.contextWindowOverride >= 400
      ? Math.floor(options.contextWindowOverride)
      : resolveModelContextWindowTokens(endpoint)

  const learnedCapped =
    options.learnedContextWindow !== undefined &&
    Number.isFinite(options.learnedContextWindow) &&
    options.learnedContextWindow >= 400
      ? Math.min(baseWindow, Math.floor(options.learnedContextWindow))
      : baseWindow

  if (
    options.softBudgetOverride !== undefined &&
    Number.isFinite(options.softBudgetOverride) &&
    options.softBudgetOverride >= 400
  ) {
    return Math.min(learnedCapped, Math.floor(options.softBudgetOverride))
  }

  if (options.contextWindowOverride !== undefined) {
    return learnedCapped
  }

  const low = `${endpoint.provider} ${endpoint.model}`.toLowerCase()
  const isLocal =
    low.includes("pq4a") ||
    low.includes("psionic-pq4a") ||
    low.includes("psionic-nemochonk") ||
    low.includes("mistral-5-nano") ||
    low.includes("psionic-glimmer") ||
    low.includes("muse-glimmer") ||
    low.includes("psionic-qwen") ||
    low.includes("psionic-inkling") ||
    endpoint.provider === "local"
  if (!isLocal && learnedCapped > DEFAULT_CLOUD_MID_TURN_SOFT_BUDGET_TOKENS) {
    return DEFAULT_CLOUD_MID_TURN_SOFT_BUDGET_TOKENS
  }

  return learnedCapped
}

function formatCompactTokenCount(tokens: number): string {
  if (tokens >= 1_000) {
    return `${(tokens / 1_000).toFixed(1)}K`
  }
  return `${tokens}`
}

export function formatMidTurnCompactionNoticeSummary(input: {
  readonly beforeTokens: number
  readonly afterTokens: number
  readonly archivedToolOutputs: number
}): string {
  const count = input.archivedToolOutputs
  return `Compacted mid-turn context: ${formatCompactTokenCount(input.beforeTokens)} → ${formatCompactTokenCount(input.afterTokens)} tok (${count} stale tool output${count === 1 ? "" : "s"} archived)`
}

function safeParseJsonObject(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    // Ignore malformed tool JSON when summarizing
  }
  return {}
}

function pickStringArg(rec: Record<string, unknown>, ...keys: ReadonlyArray<string>): string {
  for (const key of keys) {
    const val = rec[key]
    if (typeof val === "string" && val.trim().length > 0) return val.trim()
  }
  return ""
}

function pickNumberArg(rec: Record<string, unknown>, key: string): number | undefined {
  const val = rec[key]
  return typeof val === "number" && Number.isFinite(val) ? Math.floor(val) : undefined
}

function extractSpillLogReferences(text: string): ReadonlyArray<string> {
  const found = new Set<string>()
  const containerMatches = text.match(/\/tmp\/oa-out-\d+\.log/g)
  if (containerMatches) {
    for (const m of containerMatches) found.add(m)
  }
  const persistedRe = /<persisted-output\s+path="([^"]+)"/g
  let match: RegExpExecArray | null
  while ((match = persistedRe.exec(text)) !== null) {
    if (match[1]) found.add(match[1])
  }
  return [...found]
}

function extractReadLineRange(args: Record<string, unknown>, toolOutput: string): string {
  const headerMatch = toolOutput.match(/\(lines\s+(\d+)[–-](\d+)\s+of\s+([\d,]+)\)/i)
  if (headerMatch) {
    return `${headerMatch[1]}-${headerMatch[2]}/${headerMatch[3]}`
  }
  const footerMatch = toolOutput.match(/showing lines\s+(\d+)[–-](\d+)\s+of\s+([\d,]+)/i)
  if (footerMatch) {
    return `${footerMatch[1]}-${footerMatch[2]}/${footerMatch[3]}`
  }
  const offset = pickNumberArg(args, "offset")
  const limit = pickNumberArg(args, "limit")
  if (offset !== undefined && limit !== undefined) {
    return `${offset}-${offset + Math.max(0, limit - 1)}`
  }
  if (offset !== undefined) {
    return `${offset}+`
  }
  if (limit !== undefined) {
    return `1-${limit}`
  }
  return "full"
}

function summarizeBashResultOneLine(toolOutput: string): {
  readonly exitTag: string
  readonly oneLine: string
} {
  const lines = toolOutput
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
  const firstLine = lines[0] ?? ""
  const exitMatch = firstLine.match(/\bexit\s+(-?\d+)\b/i)
  const timedOutMatch = /timed out/i.test(firstLine)
  const exitTag = timedOutMatch
    ? "timed out"
    : exitMatch
      ? `exit ${exitMatch[1]}`
      : "done"

  const bodyLines = lines
    .slice(exitMatch || timedOutMatch ? 1 : 0)
    .filter(
      (l) =>
        !l.startsWith("... [") &&
        !l.startsWith("[output truncated:") &&
        !l.startsWith("<persisted-output") &&
        !l.startsWith("</persisted-output>")
    )

  const highSignal = [...bodyLines]
    .reverse()
    .find((l) =>
      /\b(?:error|failed|failure|passed|ok|assert|traceback|exception|panic|warning|summary)\b/i.test(
        l
      )
    )
  const chosen = highSignal ?? bodyLines[bodyLines.length - 1] ?? bodyLines[0] ?? ""
  return {
    exitTag,
    oneLine: chosen.replace(/\s+/g, " ").slice(0, 96)
  }
}

function looksLikeToolFailure(toolOutput: string): boolean {
  const trimmed = toolOutput.trim()
  return (
    trimmed.startsWith("Refused:") ||
    trimmed.startsWith("Error:") ||
    trimmed.startsWith("Invalid arguments") ||
    trimmed.startsWith("File not found") ||
    trimmed.startsWith("oldString was not found") ||
    trimmed.startsWith("oldString matched ") ||
    /\bfailed(?::|\s+writing|\s+reading|\s+exit)/i.test(trimmed.slice(0, 120))
  )
}

const MID_TURN_SYNTHETIC_WRAPPER_TAGS = [
  "system-reminder",
  "task_notifications",
  "task-notification",
  "hook_context",
  "session_start_hook_context",
  "background-result",
  "thinking_cap_carry_forward"
] as const

const MID_TURN_SYNTHETIC_USER_PREFIXES = [
  "Earlier rounds compacted into the ledger above.",
  CONTEXT_NOTES_OPEN_TAG,
  STANDING_USER_REJECTIONS_OPEN_TAG,
  RECENT_STATE_ANCHOR_OPEN_TAG,
  "<post_compaction_restoration",
  "<compacted_context",
  "<conversation-checkpoint",
  "<mid_turn_compacted_ledger",
  "<invoked_skills",
  "[Receipt Grounding Check (FaithCheck)]",
  "[ToolPulse:",
  "[PMCoder",
  "[Container Checkpoint]",
  "[Progress Check]",
  "Duplicate tool call loop detected.",
  "Configured round limit reached for this turn.",
  "Tool calls are disabled for this final response.",
  "Your previous response stream was interrupted",
  "Your previous response was empty",
  "Your previous response emitted a malformed",
  "Your previous response hit the output token limit.",
  "No workspace files have been written or edited yet.",
  "The user already told you to make these changes.",
  "Workspace instructions (AGENTS.md) explicitly require committing and pushing"
] as const

function extractSubstantiveUserPromptText(content: string): string {
  let remaining = content.trim()
  while (remaining.length > 0) {
    let stripped = false
    for (const tag of MID_TURN_SYNTHETIC_WRAPPER_TAGS) {
      if (
        remaining.startsWith(`<${tag}>`) ||
        remaining.startsWith(`<${tag} `) ||
        remaining.startsWith(`<${tag}\n`)
      ) {
        const closeTag = `</${tag}>`
        const closeIdx = remaining.indexOf(closeTag)
        if (closeIdx >= 0) {
          remaining = remaining.slice(closeIdx + closeTag.length).trim()
          stripped = true
          break
        }
      }
    }
    if (!stripped) break
  }
  return remaining
}

function isSyntheticMidTurnUserMessage(msg: ChatMessage): boolean {
  if (msg.role !== "user") return false
  const substantive = extractSubstantiveUserPromptText(msg.content)
  if (substantive.length === 0) return true
  return MID_TURN_SYNTHETIC_USER_PREFIXES.some((prefix) => substantive.startsWith(prefix))
}

function mergePriorMidTurnLedger(
  content: string,
  filesRead: Map<string, Set<string>>,
  filesEdited: Map<string, number>,
  spillRefs: Set<string>,
  commandsRun: Array<string>,
  priorUserTurns: Array<string>
): void {
  const start = content.indexOf(MID_TURN_LEDGER_OPEN_TAG)
  const end = content.indexOf(MID_TURN_LEDGER_CLOSE_TAG)
  if (start < 0 || end <= start) return
  const body = content.slice(start + MID_TURN_LEDGER_OPEN_TAG.length, end)
  for (const ref of extractSpillLogReferences(body)) {
    spillRefs.add(ref)
  }
  let section: "none" | "prior_users" | "read" | "edited" | "commands" | "spills" = "none"
  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line.startsWith("Prior user turns:")) {
      section = "prior_users"
      continue
    }
    if (line.startsWith("Files read:")) {
      section = "read"
      continue
    }
    if (line.startsWith("Files edited/written:")) {
      section = "edited"
      continue
    }
    if (line.startsWith("Commands run:")) {
      section = "commands"
      continue
    }
    if (line.startsWith("Spilled output logs:")) {
      section = "spills"
      continue
    }
    if (line.startsWith("Searches:") || line.startsWith("Key notes:")) {
      section = "none"
      continue
    }
    if (!line.startsWith("- ")) continue
    const item = line.slice(2).trim()
    if (section === "prior_users") {
      if (item.length > 0 && priorUserTurns[priorUserTurns.length - 1] !== item) {
        priorUserTurns.push(item)
      }
    } else if (section === "read") {
      const m = item.match(/^(.+?)\s+\(lines?\s+([^)]+)\)$/)
      if (m && m[1] && m[2]) {
        const set = filesRead.get(m[1]) ?? new Set<string>()
        for (const r of m[2].split(",").map((s) => s.trim()).filter(Boolean)) {
          set.add(r)
        }
        filesRead.set(m[1], set)
      } else if (item.length > 0) {
        const set = filesRead.get(item) ?? new Set<string>()
        filesRead.set(item, set)
      }
    } else if (section === "edited") {
      const m = item.match(/^(.+?)\s+\((\d+)\s+(?:edits?|writes?|changes?)\)$/)
      if (m && m[1] && m[2]) {
        const count = Number.parseInt(m[2], 10)
        filesEdited.set(m[1], Math.max(filesEdited.get(m[1]) ?? 0, Number.isFinite(count) ? count : 1))
      } else if (item.length > 0) {
        filesEdited.set(item, Math.max(filesEdited.get(item) ?? 0, 1))
      }
    } else if (section === "commands") {
      commandsRun.push(stripLeadingEpistemicTag(item))
    } else if (section === "spills") {
      if (item.startsWith("/") && (item.endsWith(".txt") || item.endsWith(".log"))) {
        spillRefs.add(item)
      }
    }
  }
}

/**
 * Episodic mid-turn auto-compaction (`#14739`, `#14866`, `LAW-TB-002`, `LAW-TB-004`):
 * - Pins `turnMessages[0]` (immutable system prompt) verbatim to preserve KV prefix cache.
 * - Pins the active turn's real user prompt verbatim (never an obsolete Turn-1 prompt in
 *   multi-turn sessions, and never a synthetic harness continuation/restoration message).
 * - Pins the most recent `keepRecentRounds` (default `6`) assistant/tool rounds verbatim.
 * - Collapses older middle rounds (`rounds 1 .. N - keepRecentRounds`) into a deterministic
 *   compact ledger preserving prior user turns, files read (with line ranges), files
 *   edited/written (with counts), commands run (with exit codes & one-line summaries), and
 *   `/tmp/oa-out-N.log` references.
 */
export function compactMidTurnMessages(
  turnMessages: ReadonlyArray<ChatMessage>,
  options: {
    readonly keepRecentRounds?: number | undefined
    readonly editCountsByFile?: Readonly<Record<string, number>> | undefined
    readonly reportedBeforeTokens?: number | undefined
    readonly activeUserPrompt?: string | undefined
    readonly budgetTokens?: number | undefined
    readonly targetTokens?: number | undefined
    readonly contextNotesBlock?: string | undefined
    readonly activeWorktree?: string | undefined
  } = {}
): MidTurnCompactionResult {
  if (
    options.targetTokens !== undefined ||
    options.budgetTokens !== undefined ||
    (options.contextNotesBlock !== undefined && options.contextNotesBlock.trim().length > 0)
  ) {
    const shaken = planProgressiveShakeCompaction(turnMessages, {
      targetTokens:
        options.targetTokens ??
        (options.budgetTokens !== undefined
          ? Math.floor(0.45 * options.budgetTokens)
          : undefined),
      budgetTokens: options.budgetTokens,
      keepRecentRounds: options.keepRecentRounds,
      protectActiveUserPrompt: true,
      activeUserPrompt: options.activeUserPrompt,
      contextNotesBlock: options.contextNotesBlock,
      editCountsByFile: options.editCountsByFile,
      activeWorktree: options.activeWorktree,
      reportedBeforeTokens: options.reportedBeforeTokens
    })
    return {
      compacted: shaken.compacted,
      ...(shaken.reason !== undefined ? { reason: shaken.reason === "already_within_target" ? "no_reduction" : shaken.reason } : {}),
      compactedMessages: shaken.compactedMessages,
      ledger: shaken.ledger,
      beforeMessages: shaken.beforeMessages,
      afterMessages: shaken.afterMessages,
      beforeTokens: shaken.beforeTokens,
      afterTokens: shaken.afterTokens,
      archivedRounds: shaken.archivedRounds,
      archivedToolOutputs: shaken.archivedToolOutputs,
      keptRecentRounds: shaken.keptRecentRounds,
      filesRead: shaken.filesRead,
      filesEdited: shaken.filesEdited,
      spillLogRefs: shaken.spillLogRefs
    }
  }
  const systemMsg = turnMessages[0]
  if (!systemMsg || systemMsg.role !== "system") {
    const tokens = estimateTurnPromptTokensConservative(turnMessages)
    return {
      compacted: false,
      reason: "missing_system",
      compactedMessages: repairToolPairInvariants(turnMessages),
      ledger: "",
      beforeMessages: turnMessages.length,
      afterMessages: turnMessages.length,
      beforeTokens: tokens,
      afterTokens: tokens,
      archivedRounds: 0,
      archivedToolOutputs: 0,
      keptRecentRounds: 0,
      filesRead: [],
      filesEdited: [],
      spillLogRefs: []
    }
  }

  const nonSystem = turnMessages.slice(1)
  const beforeTokens =
    options.reportedBeforeTokens !== undefined &&
    Number.isFinite(options.reportedBeforeTokens) &&
    options.reportedBeforeTokens > 0
      ? Math.max(
          Math.floor(options.reportedBeforeTokens),
          estimateTurnPromptTokensConservative(turnMessages)
        )
      : estimateTurnPromptTokensConservative(turnMessages)

  const keepRecentRounds = Math.max(1, Math.floor(options.keepRecentRounds ?? MID_TURN_COMPACT_KEEP_RECENT_ROUNDS))
  const groups = groupAtomicMessages(nonSystem)
  const toolRoundIndices: Array<number> = []
  const allUserGroupIndices: Array<number> = []
  const realUserGroupIndices: Array<number> = []
  for (let i = 0; i < groups.length; i += 1) {
    const group = groups[i]!
    const first = group[0]
    if (!first) continue
    if (first.role === "assistant" && first.toolCalls && first.toolCalls.length > 0) {
      toolRoundIndices.push(i)
    } else if (group.length === 1 && first.role === "user") {
      allUserGroupIndices.push(i)
      if (!isSyntheticMidTurnUserMessage(first)) {
        realUserGroupIndices.push(i)
      }
    }
  }

  const trimmedActivePrompt = (options.activeUserPrompt ?? "").trim()
  if (allUserGroupIndices.length === 0 && trimmedActivePrompt.length === 0) {
    return {
      compacted: false,
      reason: "insufficient_rounds",
      compactedMessages: repairToolPairInvariants(nonSystem),
      ledger: "",
      beforeMessages: turnMessages.length,
      afterMessages: turnMessages.length,
      beforeTokens,
      afterTokens: beforeTokens,
      archivedRounds: 0,
      archivedToolOutputs: 0,
      keptRecentRounds: 0,
      filesRead: [],
      filesEdited: [],
      spillLogRefs: []
    }
  }

  if (toolRoundIndices.length <= keepRecentRounds) {
    return {
      compacted: false,
      reason: "insufficient_rounds",
      compactedMessages: repairToolPairInvariants(nonSystem),
      ledger: "",
      beforeMessages: turnMessages.length,
      afterMessages: turnMessages.length,
      beforeTokens,
      afterTokens: beforeTokens,
      archivedRounds: 0,
      archivedToolOutputs: 0,
      keptRecentRounds: toolRoundIndices.length,
      filesRead: [],
      filesEdited: [],
      spillLogRefs: []
    }
  }

  const cutGroupIdx = toolRoundIndices[toolRoundIndices.length - keepRecentRounds]!
  const recentGroups = groups.slice(cutGroupIdx)
  const recentMessages: Array<ChatMessage> = recentGroups.flat()

  let activeUserGroupIdx: number | undefined
  if (trimmedActivePrompt.length > 0) {
    for (let j = realUserGroupIndices.length - 1; j >= 0; j -= 1) {
      const idx = realUserGroupIndices[j]!
      const substantive = extractSubstantiveUserPromptText(groups[idx]![0]!.content)
      if (substantive === trimmedActivePrompt || substantive.includes(trimmedActivePrompt)) {
        activeUserGroupIdx = idx
        break
      }
    }
  } else if (realUserGroupIndices.length > 0) {
    activeUserGroupIdx = realUserGroupIndices[realUserGroupIndices.length - 1]!
  } else if (allUserGroupIndices.length > 0) {
    activeUserGroupIdx = allUserGroupIndices[allUserGroupIndices.length - 1]!
  }

  let pinnedGroupIdx = -1
  let pinnedUser: ChatMessage | undefined
  if (activeUserGroupIdx !== undefined && activeUserGroupIdx < cutGroupIdx) {
    pinnedGroupIdx = activeUserGroupIdx
    pinnedUser = groups[activeUserGroupIdx]![0]!
  } else if (activeUserGroupIdx !== undefined && activeUserGroupIdx >= cutGroupIdx) {
    // Active turn's user prompt is already preserved verbatim inside `recentGroups`.
    // Pin the latest real user prompt strictly before `cutGroupIdx` (if any) so chronological
    // order stays intact without duplicating the active user prompt.
    let priorAnchorIdx = -1
    for (let j = realUserGroupIndices.length - 1; j >= 0; j -= 1) {
      if (realUserGroupIndices[j]! < cutGroupIdx) {
        priorAnchorIdx = realUserGroupIndices[j]!
        break
      }
    }
    if (priorAnchorIdx < 0) {
      for (let j = allUserGroupIndices.length - 1; j >= 0; j -= 1) {
        if (allUserGroupIndices[j]! < cutGroupIdx) {
          priorAnchorIdx = allUserGroupIndices[j]!
          break
        }
      }
    }
    if (priorAnchorIdx >= 0) {
      pinnedGroupIdx = priorAnchorIdx
      pinnedUser = groups[priorAnchorIdx]![0]!
    }
  } else if (trimmedActivePrompt.length > 0) {
    pinnedUser = { role: "user", content: trimmedActivePrompt }
  }

  const middleGroups: Array<ReadonlyArray<ChatMessage>> = []
  for (let i = 0; i < cutGroupIdx; i += 1) {
    if (i === pinnedGroupIdx) continue
    middleGroups.push(groups[i]!)
  }
  const middleMessages: Array<ChatMessage> = middleGroups.flat()

  const filesRead = new Map<string, Set<string>>()
  const filesEdited = new Map<string, number>()
  const spillRefs = new Set<string>()
  const commandsRun: Array<string> = []
  const priorUserTurns: Array<string> = []
  const searches: Array<string> = []
  const proseNotes: Array<string> = []
  let archivedToolOutputs = 0
  let archivedRounds = 0

  for (const msg of middleMessages) {
    if (msg.content.includes(MID_TURN_LEDGER_OPEN_TAG)) {
      mergePriorMidTurnLedger(msg.content, filesRead, filesEdited, spillRefs, commandsRun, priorUserTurns)
    }
    for (const ref of extractSpillLogReferences(msg.content)) {
      spillRefs.add(ref)
    }
  }

  const middleAtomic = groupAtomicMessages(middleMessages)
  for (const group of middleAtomic) {
    const head = group[0]
    if (!head) continue
    if (head.role === "assistant" && head.toolCalls && head.toolCalls.length > 0) {
      archivedRounds += 1
      const toolResultsById = new Map<string, ChatMessage>()
      for (const m of group.slice(1)) {
        if (m.role === "tool") {
          archivedToolOutputs += 1
          if (m.toolCallId) toolResultsById.set(m.toolCallId, m)
        }
      }
      for (const call of head.toolCalls) {
        const parsedArgs = safeParseJsonObject(call.arguments)
        const rawToolOut = toolResultsById.get(call.id)?.content ?? ""
        const toolOut = sanitizeToolOutputForCompaction(rawToolOut)
        if (call.name === "read") {
          if (!isDeniedOrErroredReadResult(rawToolOut)) {
            const target = pickStringArg(parsedArgs, "filePath", "path", "file_path") || "(unknown)"
            const range = extractReadLineRange(parsedArgs, toolOut)
            const ranges = filesRead.get(target) ?? new Set<string>()
            ranges.add(range)
            filesRead.set(target, ranges)
          }
        } else if (call.name === "read_image") {
          if (!isDeniedOrErroredReadResult(rawToolOut)) {
            const target = pickStringArg(parsedArgs, "path", "filePath", "file_path") || "(image)"
            const ranges = filesRead.get(target) ?? new Set<string>()
            ranges.add("image")
            filesRead.set(target, ranges)
          }
        } else if (
          tbenchUiCapabilities.formatVisualToolLedgerAction(
            call.name,
            pickStringArg(parsedArgs, "kind")
          ) !== undefined
        ) {
          const actionDesc = tbenchUiCapabilities.formatVisualToolLedgerAction(
            call.name,
            pickStringArg(parsedArgs, "kind")
          )!
          const firstOut =
            toolOut
              .split(/\r?\n/)
              .map((l) => l.trim())
              .find((l) => l.length > 0) ?? ""
          commandsRun.push(
            firstOut.length > 0 ? `\`${actionDesc}\` -> ${firstOut.slice(0, 96)}` : `\`${actionDesc}\``
          )
        } else if (call.name === "write" || call.name === "edit") {
          const target = pickStringArg(parsedArgs, "filePath", "path", "file_path")
          if (target && !looksLikeToolFailure(rawToolOut) && !isDeniedOrErroredReadResult(rawToolOut)) {
            filesEdited.set(target, (filesEdited.get(target) ?? 0) + 1)
          }
        } else if (call.name === "bash") {
          const cmd = pickStringArg(parsedArgs, "command").replace(/\s+/g, " ").slice(0, 72)
          const { exitTag, oneLine } = summarizeBashResultOneLine(toolOut)
          const entry = oneLine.length > 0 ? `\`${cmd}\` -> ${exitTag}: ${oneLine}` : `\`${cmd}\` -> ${exitTag}`
          commandsRun.push(entry)
        } else if (call.name === "grep" || call.name === "glob" || call.name === "list") {
          const query = pickStringArg(parsedArgs, "pattern", "query", "path") || "."
          const firstOutLine =
            toolOut
              .split(/\r?\n/)
              .map((l) => l.trim())
              .find((l) => l.length > 0) ?? ""
          const matchCount = toolOut.length > 0 ? toolOut.split(/\r?\n/).filter(Boolean).length : 0
          const summary =
            firstOutLine.startsWith("No ") || firstOutLine.startsWith("(empty")
              ? `${call.name}(${query.slice(0, 48)}) -> 0`
              : `${call.name}(${query.slice(0, 48)}) -> ${matchCount} lines`
          searches.push(summary)
        }
      }
      if (head.content.trim().length >= 40 && !head.content.includes(MID_TURN_LEDGER_OPEN_TAG)) {
        const rawNote = head.content.replace(/\s+/g, " ").trim().slice(0, 140)
        const stance = classifyEpistemicStance(rawNote, { backedByToolOutput: true })
        proseNotes.push(tagEpistemicClaim(rawNote, stance))
      }
    } else if (head.role === "assistant") {
      if (head.content.trim().length >= 40 && !head.content.includes(MID_TURN_LEDGER_OPEN_TAG)) {
        const rawNote = head.content.replace(/\s+/g, " ").trim().slice(0, 160)
        const stance = classifyEpistemicStance(rawNote, { backedByToolOutput: false })
        proseNotes.push(tagEpistemicClaim(rawNote, stance))
      }
    } else if (head.role === "user") {
      if (!isSyntheticMidTurnUserMessage(head)) {
        const summary = extractSubstantiveUserPromptText(head.content)
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 180)
        if (summary.length > 0 && priorUserTurns[priorUserTurns.length - 1] !== summary) {
          priorUserTurns.push(summary)
        }
      }
    } else if (head.role === "tool") {
      archivedToolOutputs += 1
    }
  }

  if (options.editCountsByFile) {
    for (const [filePath, count] of Object.entries(options.editCountsByFile)) {
      if (filePath.trim().length > 0 && count > 0) {
        filesEdited.set(filePath, Math.max(filesEdited.get(filePath) ?? 0, count))
      }
    }
  }

  const filesReadList: Array<string> = []
  for (const [filePath, ranges] of filesRead.entries()) {
    const rangeList = [...ranges].slice(0, 6).join(", ")
    filesReadList.push(rangeList.length > 0 ? `${filePath} (lines ${rangeList})` : filePath)
  }
  const filesEditedList: Array<string> = []
  for (const [filePath, count] of filesEdited.entries()) {
    filesEditedList.push(`${filePath} (${count} ${count === 1 ? "edit" : "edits"})`)
  }
  const spillLogRefsList = [...spillRefs]

  const ledgerLines: Array<string> = [
    MID_TURN_LEDGER_OPEN_TAG,
    `Archived ${archivedRounds} earlier tool round${archivedRounds === 1 ? "" : "s"} (${archivedToolOutputs} tool output${archivedToolOutputs === 1 ? "" : "s"}); pinned system prompt, active user prompt, and last ${keepRecentRounds} rounds verbatim.`
  ]
  if (priorUserTurns.length > 0) {
    ledgerLines.push("Prior user turns:")
    for (const item of priorUserTurns.slice(-8)) {
      ledgerLines.push(`- ${item}`)
    }
  }
  if (filesEditedList.length > 0) {
    ledgerLines.push("Files edited/written:")
    for (const item of filesEditedList.slice(0, 24)) {
      ledgerLines.push(`- ${item}`)
    }
  }
  if (filesReadList.length > 0) {
    ledgerLines.push("Files read:")
    for (const item of filesReadList.slice(0, 24)) {
      ledgerLines.push(`- ${item}`)
    }
  }
  if (commandsRun.length > 0) {
    ledgerLines.push("Commands run:")
    for (const item of commandsRun.slice(-16)) {
      ledgerLines.push(`- [VERIFIED] ${stripLeadingEpistemicTag(item)}`)
    }
  }
  if (spillLogRefsList.length > 0) {
    ledgerLines.push("Spilled output logs:")
    for (const ref of spillLogRefsList.slice(-12)) {
      ledgerLines.push(`- ${ref}`)
    }
  }
  if (searches.length > 0) {
    ledgerLines.push(`Searches: ${searches.slice(-8).join("; ")}`)
  }
  if (proseNotes.length > 0) {
    ledgerLines.push("Key notes:")
    for (const note of proseNotes.slice(-4)) {
      ledgerLines.push(`- ${note}`)
    }
  }
  ledgerLines.push(MID_TURN_LEDGER_CLOSE_TAG)

  let ledgerText = ledgerLines.join("\n")
  if (ledgerText.length > MID_TURN_LEDGER_MAX_CHARS) {
    const inner = ledgerText.slice(
      MID_TURN_LEDGER_OPEN_TAG.length,
      ledgerText.length - MID_TURN_LEDGER_CLOSE_TAG.length
    )
    const clippedInner = truncateHeadTail(
      inner,
      MID_TURN_LEDGER_MAX_CHARS - MID_TURN_LEDGER_OPEN_TAG.length - MID_TURN_LEDGER_CLOSE_TAG.length - 4
    )
    ledgerText = `${MID_TURN_LEDGER_OPEN_TAG}\n${clippedInner.trim()}\n${MID_TURN_LEDGER_CLOSE_TAG}`
  }

  const ledgerAssistantMsg: ChatMessage = {
    role: "assistant",
    content: ledgerText
  }
  const continuationUserMsg: ChatMessage = {
    role: "user",
    content: "Earlier rounds compacted into the ledger above. Continue directly from the preserved state and recent rounds."
  }

  const rawNonSystem: Array<ChatMessage> =
    pinnedUser !== undefined
      ? [
          pinnedUser.images && pinnedUser.images.length > 0
            ? stripImagesOutsideActiveWindow([pinnedUser], {
                maxRecentMessages: 0,
                maxActiveImages: 0,
                reason: "compacted"
              })[0]!
            : pinnedUser,
          ledgerAssistantMsg,
          continuationUserMsg,
          ...recentMessages
        ]
      : [
          {
            role: "user",
            content: `${ledgerText}\n\nEarlier rounds compacted into the ledger above. Continue directly from the preserved state and recent rounds.`
          },
          ...recentMessages
        ]
  const repairedNonSystem = repairToolPairInvariants(rawNonSystem)
  const afterTokens = estimateTurnPromptTokensConservative([systemMsg, ...repairedNonSystem])

  if (afterTokens >= beforeTokens) {
    return {
      compacted: false,
      reason: "no_reduction",
      compactedMessages: repairToolPairInvariants(nonSystem),
      ledger: ledgerText,
      beforeMessages: turnMessages.length,
      afterMessages: turnMessages.length,
      beforeTokens,
      afterTokens: beforeTokens,
      archivedRounds: 0,
      archivedToolOutputs: 0,
      keptRecentRounds: keepRecentRounds,
      filesRead: filesReadList,
      filesEdited: filesEditedList,
      spillLogRefs: spillLogRefsList
    }
  }

  // Enforce >= 15% savings floor when trimmable historical tool outputs remain in kept rounds
  const savedDirect = beforeTokens - afterTokens
  if (savedDirect < Math.floor(0.15 * beforeTokens) && hasTrimmableHistoricalToolOutputs(nonSystem)) {
    const shakenFallback = planProgressiveShakeCompaction(turnMessages, {
      targetTokens: Math.floor(0.55 * beforeTokens),
      keepRecentRounds,
      protectActiveUserPrompt: true,
      activeUserPrompt: options.activeUserPrompt,
      editCountsByFile: options.editCountsByFile,
      reportedBeforeTokens: options.reportedBeforeTokens
    })
    if (shakenFallback.compacted && shakenFallback.afterTokens < afterTokens) {
      return {
        compacted: true,
        compactedMessages: shakenFallback.compactedMessages,
        ledger: shakenFallback.ledger,
        beforeMessages: shakenFallback.beforeMessages,
        afterMessages: shakenFallback.afterMessages,
        beforeTokens: shakenFallback.beforeTokens,
        afterTokens: shakenFallback.afterTokens,
        archivedRounds: shakenFallback.archivedRounds,
        archivedToolOutputs: shakenFallback.archivedToolOutputs,
        keptRecentRounds: shakenFallback.keptRecentRounds,
        filesRead: shakenFallback.filesRead,
        filesEdited: shakenFallback.filesEdited,
        spillLogRefs: shakenFallback.spillLogRefs
      }
    }
  }

  return {
    compacted: true,
    compactedMessages: repairedNonSystem,
    ledger: ledgerText,
    beforeMessages: turnMessages.length,
    afterMessages: repairedNonSystem.length + 1,
    beforeTokens,
    afterTokens,
    archivedRounds,
    archivedToolOutputs,
    keptRecentRounds: keepRecentRounds,
    filesRead: filesReadList,
    filesEdited: filesEditedList,
    spillLogRefs: spillLogRefsList
  }
}

// ---------------------------------------------------------------------------
// Deterministic Progressive `shake` Compaction (`OMP-02` / `#14885`)
// ---------------------------------------------------------------------------

export const SHAKE_DEFAULT_TARGET_BUDGET_RATIO = 0.45
export const SHAKE_MIN_COMPRESSION_RATIO = 0.25
const SHAKE_STUB_MIN_TOOL_CHARS = 320

export interface ProgressiveShakeOptions {
  readonly targetTokens?: number | undefined
  readonly budgetTokens?: number | undefined
  readonly keepRecentRounds?: number | undefined
  readonly protectActiveUserPrompt?: boolean | undefined
  readonly activeUserPrompt?: string | undefined
  readonly contextNotesBlock?: string | undefined
  readonly editCountsByFile?: Readonly<Record<string, number>> | undefined
  readonly activeWorktree?: string | undefined
  readonly activeBranch?: string | undefined
  readonly openTasks?: ReadonlyArray<string> | undefined
  readonly transcriptPath?: string | undefined
  readonly transcriptLineRange?: { readonly startLine: number; readonly endLine: number } | undefined
  readonly reportedBeforeTokens?: number | undefined
  readonly minCompressionRatio?: number | undefined
  /** When true, attempts in-place Stage 1 (reasoning strip) & Stage 2 (tool stub) before folding rounds. */
  readonly preferInPlaceStages?: boolean | undefined
}

export interface ProgressiveShakeResult {
  readonly compacted: boolean
  readonly stageReached: 0 | 1 | 2 | 3 | 4
  readonly reason?: "insufficient_rounds" | "no_reduction" | "already_within_target" | "missing_system" | undefined
  readonly compactedMessages: ReadonlyArray<ChatMessage>
  readonly ledger: string
  readonly beforeMessages: number
  readonly afterMessages: number
  readonly beforeTokens: number
  readonly afterTokens: number
  readonly savedTokens: number
  readonly targetTokens: number
  readonly archivedRounds: number
  readonly archivedToolOutputs: number
  readonly stubbedToolOutputs: number
  readonly strippedReasoningCount: number
  readonly keptRecentRounds: number
  readonly filesRead: ReadonlyArray<string>
  readonly filesEdited: ReadonlyArray<string>
  readonly commandsRun: ReadonlyArray<string>
  readonly openErrors: ReadonlyArray<string>
  readonly spillLogRefs: ReadonlyArray<string>
}

export function hasTrimmableHistoricalToolOutputs(
  messages: ReadonlyArray<ChatMessage>
): boolean {
  const nonSystem =
    messages.length > 0 && messages[0]?.role === "system" ? messages.slice(1) : messages
  const groups = groupAtomicMessages(nonSystem)
  if (groups.length <= 1) return false
  let historicalToolChars = 0
  for (let i = 0; i < groups.length - 1; i += 1) {
    for (const msg of groups[i]!) {
      if (msg.role !== "tool") continue
      const trimmed = msg.content.trim()
      if (
        trimmed.startsWith("<microcompacted_output") ||
        trimmed.startsWith("[shaken tool output:")
      ) {
        continue
      }
      if (trimmed.length > SHAKE_STUB_MIN_TOOL_CHARS) return true
      historicalToolChars += trimmed.length
      if (historicalToolChars >= 800) return true
    }
  }
  return false
}

function splitToolPreservedXmlTail(content: string): {
  readonly baseContent: string
  readonly preservedSuffix: string
} {
  let cutIdx = content.length
  for (const marker of [
    "\n\n<nested_workspace_instructions ",
    "\n\n<nested_gotchas ",
    "\n\n<skill name="
  ]) {
    const idx = content.indexOf(marker)
    if (idx >= 0 && idx < cutIdx) cutIdx = idx
  }
  return cutIdx >= content.length
    ? { baseContent: content, preservedSuffix: "" }
    : { baseContent: content.slice(0, cutIdx), preservedSuffix: content.slice(cutIdx) }
}

function formatShakenToolStub(
  call: { readonly name: string; readonly arguments: string } | undefined,
  toolMsg: ChatMessage
): string {
  const { baseContent, preservedSuffix } = splitToolPreservedXmlTail(toolMsg.content)
  const trimmed = baseContent.trim()
  if (
    trimmed.length <= SHAKE_STUB_MIN_TOOL_CHARS ||
    trimmed.startsWith("<microcompacted_output") ||
    trimmed.startsWith("[shaken tool output:")
  ) {
    return toolMsg.content
  }
  const toolName = toolMsg.toolName ?? call?.name ?? "tool"
  const parsedArgs = call ? safeParseJsonObject(call.arguments) : {}
  const target =
    pickStringArg(parsedArgs, "filePath", "path", "file_path", "command", "pattern", "query")
      .replace(/\s+/g, " ")
      .slice(0, 72)
  const spillRefs = extractSpillLogReferences(baseContent)
  const spillTag = spillRefs[0] ? ` · full: ${spillRefs[0]}` : ""
  let statusAndDetail: string
  if (toolName === "bash") {
    const { exitTag, oneLine } = summarizeBashResultOneLine(baseContent)
    statusAndDetail = oneLine.length > 0 ? `${exitTag} · ${oneLine}` : exitTag
  } else {
    const failed = looksLikeToolFailure(baseContent)
    const lineCount = baseContent.split(/\r?\n/).length
    if (failed) {
      const errLine =
        baseContent
          .split(/\r?\n/)
          .map((l) => l.trim())
          .find((l) => l.length > 0) ?? "error"
      statusAndDetail = `error · ${errLine.slice(0, 96)}`
    } else {
      const range = toolName === "read" ? extractReadLineRange(parsedArgs, baseContent) : ""
      statusAndDetail =
        range && range !== "full" ? `ok · lines ${range}` : `ok · ${lineCount} lines`
    }
  }
  const stub = `[shaken tool output: ${toolName}${target.length > 0 ? ` ${target}` : ""} · ${statusAndDetail}${spillTag}]`
  return preservedSuffix.length > 0 ? `${stub}${preservedSuffix}` : stub
}

function stubAtomicGroupTools(group: ReadonlyArray<ChatMessage>): {
  readonly messages: ReadonlyArray<ChatMessage>
  readonly stubbedCount: number
} {
  const head = group[0]
  if (!head || head.role !== "assistant" || !head.toolCalls || head.toolCalls.length === 0) {
    return { messages: group, stubbedCount: 0 }
  }
  const callById = new Map<string, { readonly name: string; readonly arguments: string }>()
  for (const tc of head.toolCalls) {
    callById.set(tc.id, tc)
  }
  let stubbedCount = 0
  const next: Array<ChatMessage> = [stripReasoningFromMessage(head)]
  for (const m of group.slice(1)) {
    if (m.role !== "tool") {
      next.push(m)
      continue
    }
    const call = m.toolCallId ? callById.get(m.toolCallId) : undefined
    const stubbed = formatShakenToolStub(call, m)
    if (stubbed.length < m.content.length) {
      stubbedCount += 1
      next.push({ ...m, content: stubbed })
    } else {
      next.push(m)
    }
  }
  return { messages: next, stubbedCount }
}

/**
 * Score-free, deterministic multi-stage `shake` compaction (`OMP-02` / `#14885`).
 *
 * Progressively trims stale tool payloads down to `targetTokens` (`<= 0.45 * budgetTokens` by
 * default, with a `>= 25%` minimum compression floor whenever trimmable historical tool outputs
 * exist) across 4 deterministic stages:
 *   1. Strip `reasoningContent` on archived rounds.
 *   2. Stub oversized historical tool results (`read`, `bash`, `grep`) outside `keepRecentRounds`.
 *   3. Fold older/prior-turn rounds into a deterministic Action Ledger (`filesRead`, `filesEdited`,
 *      `commandsRun`, `activeWorktree`, `openErrors`, `spillLogRefs`), stepping `keepRecentRounds`
 *      down (`N -> 4 -> 2 -> 1`) if recent rounds still exceed `targetTokens`.
 *   4. Stub oversized tool payloads inside earlier kept rounds (and bound extreme final-round
 *      outputs) if `recentMessages` alone exceed `targetTokens`.
 *
 * Hard invariant: the active turn's verbatim `user_prompt`, mid-turn steering messages, and
 * `<context_notes>` are compaction-immune and pinned immediately before the live recent rounds.
 */
export function planProgressiveShakeCompaction(
  messages: ReadonlyArray<ChatMessage>,
  options: ProgressiveShakeOptions = {}
): ProgressiveShakeResult {
  const hasSystem = messages.length > 0 && messages[0]?.role === "system"
  const systemMsg = hasSystem ? messages[0] : undefined
  const nonSystem = hasSystem ? messages.slice(1) : messages

  const measureTokens = (candidateNonSystem: ReadonlyArray<ChatMessage>): number =>
    systemMsg
      ? estimateTurnPromptTokensConservative([systemMsg, ...candidateNonSystem])
      : estimateTurnPromptTokensConservative(candidateNonSystem)

  const rawMeasuredBefore = measureTokens(nonSystem)
  const beforeTokens =
    options.reportedBeforeTokens !== undefined &&
    Number.isFinite(options.reportedBeforeTokens) &&
    options.reportedBeforeTokens > 0
      ? Math.max(Math.floor(options.reportedBeforeTokens), rawMeasuredBefore)
      : rawMeasuredBefore
  // Scale factor if provider reported higher tokenizer density than `chars / 3.5`
  const tokenScale =
    rawMeasuredBefore > 0 && beforeTokens > rawMeasuredBefore
      ? beforeTokens / rawMeasuredBefore
      : 1
  const scaledTokens = (candidateNonSystem: ReadonlyArray<ChatMessage>): number =>
    Math.ceil(measureTokens(candidateNonSystem) * tokenScale)

  const baseTarget =
    options.targetTokens !== undefined && Number.isFinite(options.targetTokens) && options.targetTokens > 0
      ? Math.max(128, Math.floor(options.targetTokens))
      : options.budgetTokens !== undefined && Number.isFinite(options.budgetTokens) && options.budgetTokens > 0
        ? Math.max(128, Math.floor(options.budgetTokens * SHAKE_DEFAULT_TARGET_BUDGET_RATIO))
        : Math.max(128, Math.floor(beforeTokens * SHAKE_DEFAULT_TARGET_BUDGET_RATIO))

  const hasTrimmable = hasTrimmableHistoricalToolOutputs(nonSystem)
  const minRatio = Math.max(0, Math.min(0.8, options.minCompressionRatio ?? SHAKE_MIN_COMPRESSION_RATIO))
  const compressionFloorTarget = hasTrimmable
    ? Math.max(128, Math.floor(beforeTokens * (1 - minRatio)))
    : beforeTokens
  const effectiveTargetTokens = Math.min(baseTarget, compressionFloorTarget)

  if (nonSystem.length === 0) {
    return {
      compacted: false,
      stageReached: 0,
      reason: "insufficient_rounds",
      compactedMessages: [],
      ledger: "",
      beforeMessages: messages.length,
      afterMessages: messages.length,
      beforeTokens,
      afterTokens: beforeTokens,
      savedTokens: 0,
      targetTokens: effectiveTargetTokens,
      archivedRounds: 0,
      archivedToolOutputs: 0,
      stubbedToolOutputs: 0,
      strippedReasoningCount: 0,
      keptRecentRounds: 0,
      filesRead: [],
      filesEdited: [],
      commandsRun: [],
      openErrors: [],
      spillLogRefs: []
    }
  }

  const groups = groupAtomicMessages(nonSystem)
  const toolRoundIndices: Array<number> = []
  const allUserGroupIndices: Array<number> = []
  const realUserGroupIndices: Array<number> = []
  let existingContextNotesBlock: string | undefined =
    options.contextNotesBlock && options.contextNotesBlock.trim().length > 0
      ? options.contextNotesBlock.trim()
      : undefined

  for (let i = 0; i < groups.length; i += 1) {
    const group = groups[i]!
    const first = group[0]
    if (!first) continue
    if (first.role !== "tool" && first.content.includes(CONTEXT_NOTES_OPEN_TAG)) {
      if (!existingContextNotesBlock) {
        const start = first.content.indexOf(CONTEXT_NOTES_OPEN_TAG)
        const end = first.content.indexOf("</context_notes>", start)
        if (start >= 0 && end > start) {
          existingContextNotesBlock = first.content.slice(start, end + "</context_notes>".length)
        }
      }
    }
    if (first.role === "assistant" && first.toolCalls && first.toolCalls.length > 0) {
      toolRoundIndices.push(i)
    } else if (group.length === 1 && first.role === "user") {
      allUserGroupIndices.push(i)
      if (!isSyntheticMidTurnUserMessage(first)) {
        realUserGroupIndices.push(i)
      }
    }
  }

  const requestedKeepRecent = Math.max(
    1,
    Math.floor(options.keepRecentRounds ?? MID_TURN_COMPACT_KEEP_RECENT_ROUNDS)
  )
  const trimmedActivePrompt = (options.activeUserPrompt ?? "").trim()
  const protectActivePrompt = options.protectActiveUserPrompt !== false

  if (allUserGroupIndices.length === 0 && trimmedActivePrompt.length === 0 && groups.length <= 1) {
    return {
      compacted: false,
      stageReached: 0,
      reason: "insufficient_rounds",
      compactedMessages: repairToolPairInvariants(nonSystem),
      ledger: "",
      beforeMessages: messages.length,
      afterMessages: messages.length,
      beforeTokens,
      afterTokens: beforeTokens,
      savedTokens: 0,
      targetTokens: effectiveTargetTokens,
      archivedRounds: 0,
      archivedToolOutputs: 0,
      stubbedToolOutputs: 0,
      strippedReasoningCount: 0,
      keptRecentRounds: toolRoundIndices.length,
      filesRead: [],
      filesEdited: [],
      commandsRun: [],
      openErrors: [],
      spillLogRefs: []
    }
  }

  // When called via mid-turn compaction without budget pressure beyond `requestedKeepRecent`
  // and `toolRoundIndices.length <= requestedKeepRecent` while already within targetTokens:
  if (
    toolRoundIndices.length <= requestedKeepRecent &&
    beforeTokens <= effectiveTargetTokens &&
    !hasTrimmable
  ) {
    return {
      compacted: false,
      stageReached: 0,
      reason: "insufficient_rounds",
      compactedMessages: repairToolPairInvariants(nonSystem),
      ledger: "",
      beforeMessages: messages.length,
      afterMessages: messages.length,
      beforeTokens,
      afterTokens: beforeTokens,
      savedTokens: 0,
      targetTokens: effectiveTargetTokens,
      archivedRounds: 0,
      archivedToolOutputs: 0,
      stubbedToolOutputs: 0,
      strippedReasoningCount: 0,
      keptRecentRounds: toolRoundIndices.length,
      filesRead: [],
      filesEdited: [],
      commandsRun: [],
      openErrors: [],
      spillLogRefs: []
    }
  }

  // Locate the active turn's verbatim user prompt group + any subsequent steering messages
  let activeUserGroupIdx: number | undefined
  if (protectActivePrompt) {
    if (trimmedActivePrompt.length > 0) {
      for (let j = realUserGroupIndices.length - 1; j >= 0; j -= 1) {
        const idx = realUserGroupIndices[j]!
        const substantive = extractSubstantiveUserPromptText(groups[idx]![0]!.content)
        if (substantive === trimmedActivePrompt || substantive.includes(trimmedActivePrompt)) {
          activeUserGroupIdx = idx
          break
        }
      }
    }
    if (activeUserGroupIdx === undefined && realUserGroupIndices.length > 0) {
      activeUserGroupIdx = realUserGroupIndices[realUserGroupIndices.length - 1]!
    } else if (activeUserGroupIdx === undefined && allUserGroupIndices.length > 0) {
      activeUserGroupIdx = allUserGroupIndices[allUserGroupIndices.length - 1]!
    }
  }

  // Optional Stage 1 & Stage 2 in-place pass (used by model-switch pre-trim / preferInPlaceStages)
  let strippedReasoningCount = 0
  for (const m of nonSystem) {
    if (m.reasoningContent || m.reasoningEncryptedContent) strippedReasoningCount += 1
  }

  if (options.preferInPlaceStages === true && groups.length > 1) {
    const inPlaceKeepCut =
      toolRoundIndices.length > requestedKeepRecent
        ? toolRoundIndices[toolRoundIndices.length - requestedKeepRecent]!
        : Math.max(1, groups.length - requestedKeepRecent)

    const refreshCompactedNotes = (
      msgs: ReadonlyArray<ChatMessage>
    ): ReadonlyArray<ChatMessage> => {
      if (!existingContextNotesBlock) return msgs
      if (options.contextNotesBlock && options.contextNotesBlock.trim().length > 0) {
        const stripped = msgs
          .map((m) =>
            m.role !== "tool" && m.content.includes(CONTEXT_NOTES_OPEN_TAG)
              ? { ...m, content: replaceContextNotesBlocks(m.content) }
              : m
          )
          .filter(
            (m) => m.role === "tool" || m.content.length > 0 || (m.toolCalls?.length ?? 0) > 0
          )
        return [...stripped, { role: "user" as const, content: existingContextNotesBlock }]
      }
      return msgs.some((m) => m.content.includes(CONTEXT_NOTES_OPEN_TAG))
        ? msgs
        : [...msgs, { role: "user" as const, content: existingContextNotesBlock }]
    }

    // Stage 1: strip reasoning on archived groups
    const stage1Msgs: Array<ChatMessage> = []
    for (let i = 0; i < groups.length; i += 1) {
      const grp = groups[i]!
      if (i < inPlaceKeepCut) {
        for (const m of grp) stage1Msgs.push(stripReasoningFromMessage(m))
      } else {
        stage1Msgs.push(...grp)
      }
    }
    const repairedS1 = repairToolPairInvariants(stage1Msgs)
    const s1Tokens = scaledTokens(repairedS1)
    if (s1Tokens <= effectiveTargetTokens && s1Tokens < beforeTokens) {
      const withNotes = refreshCompactedNotes(repairedS1)
      const finalS1Tokens = scaledTokens(withNotes)
      if (finalS1Tokens <= effectiveTargetTokens) {
        return {
          compacted: true,
          stageReached: 1,
          compactedMessages: withNotes,
          ledger: "",
          beforeMessages: messages.length,
          afterMessages: withNotes.length + (hasSystem ? 1 : 0),
          beforeTokens,
          afterTokens: finalS1Tokens,
          savedTokens: Math.max(0, beforeTokens - finalS1Tokens),
          targetTokens: effectiveTargetTokens,
          archivedRounds: 0,
          archivedToolOutputs: 0,
          stubbedToolOutputs: 0,
          strippedReasoningCount,
          keptRecentRounds: Math.min(toolRoundIndices.length, requestedKeepRecent),
          filesRead: [],
          filesEdited: [],
          commandsRun: [],
          openErrors: [],
          spillLogRefs: []
        }
      }
    }

    // Stage 2: stub oversized historical tool outputs in-place outside keepRecentRounds
    let stage2Stubbed = 0
    const stage2Msgs: Array<ChatMessage> = []
    for (let i = 0; i < groups.length; i += 1) {
      const grp = groups[i]!
      if (i < inPlaceKeepCut) {
        const res = stubAtomicGroupTools(grp)
        stage2Stubbed += res.stubbedCount
        stage2Msgs.push(...res.messages)
      } else {
        stage2Msgs.push(...grp)
      }
    }
    const repairedS2 = repairToolPairInvariants(stage2Msgs)
    const withNotesS2 = refreshCompactedNotes(repairedS2)
    const s2Tokens = scaledTokens(withNotesS2)
    if (stage2Stubbed > 0 && s2Tokens <= effectiveTargetTokens && s2Tokens < beforeTokens) {
      return {
        compacted: true,
        stageReached: 2,
        compactedMessages: withNotesS2,
        ledger: "",
        beforeMessages: messages.length,
        afterMessages: withNotesS2.length + (hasSystem ? 1 : 0),
        beforeTokens,
        afterTokens: s2Tokens,
        savedTokens: Math.max(0, beforeTokens - s2Tokens),
        targetTokens: effectiveTargetTokens,
        archivedRounds: 0,
        archivedToolOutputs: stage2Stubbed,
        stubbedToolOutputs: stage2Stubbed,
        strippedReasoningCount,
        keptRecentRounds: Math.min(toolRoundIndices.length, requestedKeepRecent),
        filesRead: [],
        filesEdited: [],
        commandsRun: [],
        openErrors: [],
        spillLogRefs: []
      }
    }
  }

  // Stage 3 & Stage 4: Fold older rounds into deterministic Action Ledger, stepping down
  // `keepRecent` until `afterTokens <= effectiveTargetTokens`.
  if (
    toolRoundIndices.length <= requestedKeepRecent &&
    groups.length <= requestedKeepRecent + 1 &&
    beforeTokens <= baseTarget
  ) {
    return {
      compacted: false,
      stageReached: 0,
      reason: "insufficient_rounds",
      compactedMessages: repairToolPairInvariants(nonSystem),
      ledger: "",
      beforeMessages: messages.length,
      afterMessages: messages.length,
      beforeTokens,
      afterTokens: beforeTokens,
      savedTokens: 0,
      targetTokens: effectiveTargetTokens,
      archivedRounds: 0,
      archivedToolOutputs: 0,
      stubbedToolOutputs: 0,
      strippedReasoningCount: 0,
      keptRecentRounds: toolRoundIndices.length,
      filesRead: [],
      filesEdited: [],
      commandsRun: [],
      openErrors: [],
      spillLogRefs: []
    }
  }

  const candidateKeepCounts: Array<number> = []
  const pushUniqueKeep = (k: number): void => {
    const clamped = Math.max(0, Math.floor(k))
    if (!candidateKeepCounts.includes(clamped)) candidateKeepCounts.push(clamped)
  }
  if (toolRoundIndices.length > 0) {
    const maxFoldableKeep =
      toolRoundIndices.length > requestedKeepRecent
        ? requestedKeepRecent
        : Math.max(1, toolRoundIndices.length - 1)
    pushUniqueKeep(maxFoldableKeep)
    for (const step of [4, 3, 2, 1]) {
      if (step < maxFoldableKeep) pushUniqueKeep(step)
    }
  } else {
    pushUniqueKeep(1)
  }
  pushUniqueKeep(0)

  interface BuiltFoldCandidate {
    readonly stageReached: 3 | 4
    readonly compactedMessages: ReadonlyArray<ChatMessage>
    readonly ledger: string
    readonly afterTokens: number
    readonly archivedRounds: number
    readonly archivedToolOutputs: number
    readonly stubbedToolOutputs: number
    readonly keptRecentRounds: number
    readonly filesRead: ReadonlyArray<string>
    readonly filesEdited: ReadonlyArray<string>
    readonly commandsRun: ReadonlyArray<string>
    readonly openErrors: ReadonlyArray<string>
    readonly spillLogRefs: ReadonlyArray<string>
  }

  const buildFoldAtKeepCount = (
    keepCount: number,
    stubKeptMode: "none" | "older_kept" | "all_kept"
  ): BuiltFoldCandidate => {
    let cutGroupIdx: number
    if (toolRoundIndices.length > 0) {
      if (keepCount <= 0) {
        cutGroupIdx = groups.length
      } else if (keepCount >= toolRoundIndices.length) {
        cutGroupIdx = Math.min(groups.length - 1, toolRoundIndices[0]!)
      } else {
        cutGroupIdx = toolRoundIndices[toolRoundIndices.length - keepCount]!
      }
    } else {
      cutGroupIdx = Math.max(1, groups.length - Math.max(1, keepCount))
    }

    // In multi-turn transcripts under token pressure (`stubKeptMode !== "none"` or `keepCount < requestedKeepRecent`),
    // never let `recentGroups` reach backwards across `activeUserGroupIdx` into obsolete Turn 1..N-1 rounds!
    if (
      activeUserGroupIdx !== undefined &&
      activeUserGroupIdx > 0 &&
      cutGroupIdx < activeUserGroupIdx &&
      (keepCount < requestedKeepRecent || stubKeptMode !== "none")
    ) {
      cutGroupIdx = activeUserGroupIdx
    }
    // Enforce Invariant 2 on group boundary: never cut right between a user message and an
    // immediately following empty/thinking-only partial assistant step, nor mid-reasoning chain.
    while (cutGroupIdx > 0 && cutGroupIdx < groups.length) {
      const prevFirst = groups[cutGroupIdx - 1]?.[0]
      const curFirst = groups[cutGroupIdx]?.[0]
      if (
        prevFirst &&
        curFirst &&
        ((prevFirst.role === "user" && isThinkingOrEmptyPartialAssistant(curFirst)) ||
          (isThinkingOrEmptyPartialAssistant(prevFirst) && curFirst.role === "assistant"))
      ) {
        cutGroupIdx -= 1
        continue
      }
      break
    }

    const rawRecentGroups = groups.slice(cutGroupIdx)
    let stubbedInKept = 0
    const processedRecentGroups: Array<ReadonlyArray<ChatMessage>> = rawRecentGroups.map(
      (grp, idx) => {
        const isLastGroup = idx === rawRecentGroups.length - 1
        if (stubKeptMode === "none") return grp
        if (stubKeptMode === "older_kept" && isLastGroup) {
          return grp.map(stripReasoningFromMessage)
        }
        const stubbed = stubAtomicGroupTools(grp)
        stubbedInKept += stubbed.stubbedCount
        return stubbed.messages
      }
    )
    let recentMessages: Array<ChatMessage> = processedRecentGroups.flat()

    // Determine pinnedUser (before ledger) AND steering messages folded before cutGroupIdx
    let pinnedGroupIdx = -1
    let pinnedUser: ChatMessage | undefined
    const foldedSteeringMessages: Array<string> = []

    if (activeUserGroupIdx !== undefined && activeUserGroupIdx < cutGroupIdx) {
      pinnedGroupIdx = activeUserGroupIdx
      pinnedUser = groups[activeUserGroupIdx]![0]!
      for (const uIdx of realUserGroupIndices) {
        if (uIdx > activeUserGroupIdx && uIdx < cutGroupIdx) {
          const text = extractSubstantiveUserPromptText(groups[uIdx]![0]!.content).trim()
          if (text.length > 0) foldedSteeringMessages.push(text)
        }
      }
    } else if (activeUserGroupIdx !== undefined && activeUserGroupIdx >= cutGroupIdx) {
      let priorAnchorIdx = -1
      for (let j = realUserGroupIndices.length - 1; j >= 0; j -= 1) {
        if (realUserGroupIndices[j]! < cutGroupIdx) {
          priorAnchorIdx = realUserGroupIndices[j]!
          break
        }
      }
      if (priorAnchorIdx < 0) {
        for (let j = allUserGroupIndices.length - 1; j >= 0; j -= 1) {
          if (allUserGroupIndices[j]! < cutGroupIdx) {
            priorAnchorIdx = allUserGroupIndices[j]!
            break
          }
        }
      }
      if (priorAnchorIdx >= 0) {
        pinnedGroupIdx = priorAnchorIdx
        pinnedUser = groups[priorAnchorIdx]![0]!
      }
    } else if (protectActivePrompt && trimmedActivePrompt.length > 0) {
      const alreadyInRecent = recentMessages.some(
        (m) => m.role === "user" && m.content.includes(trimmedActivePrompt)
      )
      if (!alreadyInRecent) {
        pinnedUser = { role: "user", content: trimmedActivePrompt }
      }
    }

    const preservedImmuneMessages: Array<ChatMessage> = []
    const middleGroups: Array<ReadonlyArray<ChatMessage>> = []
    for (let i = 0; i < cutGroupIdx; i += 1) {
      if (i === pinnedGroupIdx) continue
      const grp = groups[i]!
      const head = grp[0]
      if (
        grp.length === 1 &&
        head &&
        head.role !== "tool" &&
        isCompactionImmuneMessage(head) &&
        !head.content.includes(CONTEXT_NOTES_OPEN_TAG)
      ) {
        preservedImmuneMessages.push(stripReasoningFromMessage(head))
        continue
      }
      middleGroups.push(grp)
    }
    const middleMessages = middleGroups.flat()

    const filesRead = new Map<string, Set<string>>()
    const filesEdited = new Map<string, number>()
    const spillRefs = new Set<string>()
    const commandsRun: Array<string> = []
    const openErrors: Array<string> = []
    const priorUserTurns: Array<string> = []
    const searches: Array<string> = []
    const proseNotes: Array<string> = []
    let archivedToolOutputs = 0
    let archivedRounds = 0

    for (const msg of middleMessages) {
      if (msg.content.includes(MID_TURN_LEDGER_OPEN_TAG)) {
        mergePriorMidTurnLedger(
          msg.content,
          filesRead,
          filesEdited,
          spillRefs,
          commandsRun,
          priorUserTurns
        )
      }
      for (const ref of extractSpillLogReferences(msg.content)) {
        spillRefs.add(ref)
      }
    }

    for (const group of groupAtomicMessages(middleMessages)) {
      const head = group[0]
      if (!head) continue
      if (head.role === "assistant" && head.toolCalls && head.toolCalls.length > 0) {
        archivedRounds += 1
        const toolResultsById = new Map<string, ChatMessage>()
        for (const m of group.slice(1)) {
          if (m.role === "tool") {
            archivedToolOutputs += 1
            if (m.toolCallId) toolResultsById.set(m.toolCallId, m)
          }
        }
        for (const call of head.toolCalls) {
          const parsedArgs = safeParseJsonObject(call.arguments)
          const rawToolOut = toolResultsById.get(call.id)?.content ?? ""
          const toolOut = sanitizeToolOutputForCompaction(rawToolOut)
          if (call.name === "read") {
            const target = pickStringArg(parsedArgs, "filePath", "path", "file_path") || "(unknown)"
            if (!isDeniedOrErroredReadResult(rawToolOut)) {
              const range = extractReadLineRange(parsedArgs, toolOut)
              const ranges = filesRead.get(target) ?? new Set<string>()
              ranges.add(range)
              filesRead.set(target, ranges)
            } else if (!TOOL_REJECTION_OR_PERMISSION_DENIAL_RE.test(rawToolOut.trim())) {
              openErrors.push(`read(${target}): ${toolOut.split(/\r?\n/)[0]?.slice(0, 96) ?? "failed"}`)
            }
          } else if (call.name === "read_image") {
            if (!isDeniedOrErroredReadResult(rawToolOut)) {
              const target = pickStringArg(parsedArgs, "path", "filePath", "file_path") || "(image)"
              const ranges = filesRead.get(target) ?? new Set<string>()
              ranges.add("image")
              filesRead.set(target, ranges)
            }
          } else if (
            tbenchUiCapabilities.formatVisualToolLedgerAction(
              call.name,
              pickStringArg(parsedArgs, "kind")
            ) !== undefined
          ) {
            const actionDesc = tbenchUiCapabilities.formatVisualToolLedgerAction(
              call.name,
              pickStringArg(parsedArgs, "kind")
            )!
            const firstOut =
              toolOut
                .split(/\r?\n/)
                .map((l) => l.trim())
                .find((l) => l.length > 0) ?? ""
            commandsRun.push(
              firstOut.length > 0 ? `\`${actionDesc}\` -> ${firstOut.slice(0, 96)}` : `\`${actionDesc}\``
            )
          } else if (call.name === "write" || call.name === "edit") {
            const target = pickStringArg(parsedArgs, "filePath", "path", "file_path")
            if (target && !looksLikeToolFailure(rawToolOut) && !isDeniedOrErroredReadResult(rawToolOut)) {
              filesEdited.set(target, (filesEdited.get(target) ?? 0) + 1)
            } else if (target && looksLikeToolFailure(rawToolOut)) {
              openErrors.push(`${call.name}(${target}): ${toolOut.split(/\r?\n/)[0]?.slice(0, 96) ?? "failed"}`)
            }
          } else if (call.name === "bash") {
            const cmd = pickStringArg(parsedArgs, "command").replace(/\s+/g, " ").slice(0, 72)
            const { exitTag, oneLine } = summarizeBashResultOneLine(toolOut)
            const entry =
              oneLine.length > 0 ? `\`${cmd}\` -> ${exitTag}: ${oneLine}` : `\`${cmd}\` -> ${exitTag}`
            commandsRun.push(entry)
            if (exitTag === "exit 0" || exitTag === "done") {
              // Green verification command clears earlier open command errors
              if (/\b(?:test|check|verify|tsc|vitest|pytest|cargo|build)\b/i.test(cmd)) {
                openErrors.length = 0
              }
            } else {
              openErrors.push(entry)
            }
          } else if (call.name === "grep" || call.name === "glob" || call.name === "list") {
            const query = pickStringArg(parsedArgs, "pattern", "query", "path") || "."
            const firstOutLine =
              toolOut
                .split(/\r?\n/)
                .map((l) => l.trim())
                .find((l) => l.length > 0) ?? ""
            const matchCount = toolOut.length > 0 ? toolOut.split(/\r?\n/).filter(Boolean).length : 0
            const summary =
              firstOutLine.startsWith("No ") || firstOutLine.startsWith("(empty")
                ? `${call.name}(${query.slice(0, 48)}) -> 0`
                : `${call.name}(${query.slice(0, 48)}) -> ${matchCount} lines`
            searches.push(summary)
          }
        }
        if (head.content.trim().length >= 40 && !head.content.includes(MID_TURN_LEDGER_OPEN_TAG)) {
          const rawNote = head.content.replace(/\s+/g, " ").trim().slice(0, 140)
          const stance = classifyEpistemicStance(rawNote, { backedByToolOutput: true })
          proseNotes.push(tagEpistemicClaim(rawNote, stance))
        }
      } else if (head.role === "assistant") {
        if (head.content.trim().length >= 40 && !head.content.includes(MID_TURN_LEDGER_OPEN_TAG)) {
          const rawNote = head.content.replace(/\s+/g, " ").trim().slice(0, 160)
          const stance = classifyEpistemicStance(rawNote, { backedByToolOutput: false })
          proseNotes.push(tagEpistemicClaim(rawNote, stance))
        }
      } else if (head.role === "user") {
        if (!isSyntheticMidTurnUserMessage(head)) {
          const summary = extractSubstantiveUserPromptText(head.content)
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 180)
          if (summary.length > 0 && priorUserTurns[priorUserTurns.length - 1] !== summary) {
            priorUserTurns.push(summary)
          }
        }
      } else if (head.role === "tool") {
        archivedToolOutputs += 1
      }
    }

    if (options.editCountsByFile) {
      for (const [filePath, count] of Object.entries(options.editCountsByFile)) {
        if (filePath.trim().length > 0 && count > 0) {
          filesEdited.set(filePath, Math.max(filesEdited.get(filePath) ?? 0, count))
        }
      }
    }

    const filesReadList: Array<string> = []
    for (const [filePath, ranges] of filesRead.entries()) {
      const rangeList = [...ranges].slice(0, 6).join(", ")
      filesReadList.push(rangeList.length > 0 ? `${filePath} (lines ${rangeList})` : filePath)
    }
    const filesEditedList: Array<string> = []
    for (const [filePath, count] of filesEdited.entries()) {
      filesEditedList.push(`${filePath} (${count} ${count === 1 ? "edit" : "edits"})`)
    }
    const spillLogRefsList = [...spillRefs]
    const keptToolRoundsCount = rawRecentGroups.filter(
      (g) => g[0]?.role === "assistant" && (g[0]?.toolCalls?.length ?? 0) > 0
    ).length

    const ledgerLines: Array<string> = [
      MID_TURN_LEDGER_OPEN_TAG,
      `Archived ${archivedRounds} earlier tool round${archivedRounds === 1 ? "" : "s"} (${archivedToolOutputs} tool output${archivedToolOutputs === 1 ? "" : "s"}); pinned system prompt, active user prompt, and last ${keptToolRoundsCount} rounds.`
    ]
    if (options.activeWorktree && options.activeWorktree.trim().length > 0) {
      ledgerLines.push(`Active worktree: ${options.activeWorktree.trim()}`)
    }
    if (priorUserTurns.length > 0) {
      ledgerLines.push("Prior user turns:")
      for (const item of priorUserTurns.slice(-8)) {
        ledgerLines.push(`- ${item}`)
      }
    }
    if (filesEditedList.length > 0) {
      ledgerLines.push("Files edited/written:")
      for (const item of filesEditedList.slice(0, 24)) {
        ledgerLines.push(`- ${item}`)
      }
    }
    if (filesReadList.length > 0) {
      ledgerLines.push("Files read:")
      for (const item of filesReadList.slice(0, 24)) {
        ledgerLines.push(`- ${item}`)
      }
    }
    if (commandsRun.length > 0) {
      ledgerLines.push(
        "Commands run (already executed in this workspace — use recorded results instead of re-running identical commands):"
      )
      for (const item of commandsRun.slice(-16)) {
        ledgerLines.push(`- [VERIFIED] ${stripLeadingEpistemicTag(item)}`)
      }
    }
    if (openErrors.length > 0) {
      ledgerLines.push("Open errors:")
      for (const err of openErrors.slice(-6)) {
        ledgerLines.push(`- ${err}`)
      }
    }
    if (spillLogRefsList.length > 0) {
      ledgerLines.push("Spilled output logs:")
      for (const ref of spillLogRefsList.slice(-12)) {
        ledgerLines.push(`- ${ref}`)
      }
    }
    if (searches.length > 0) {
      ledgerLines.push(`Searches: ${searches.slice(-8).join("; ")}`)
    }
    if (proseNotes.length > 0) {
      ledgerLines.push("Key notes:")
      for (const note of proseNotes.slice(-4)) {
        ledgerLines.push(`- ${note}`)
      }
    }
    ledgerLines.push(MID_TURN_LEDGER_CLOSE_TAG)

    let ledgerText = ledgerLines.join("\n")
    if (ledgerText.length > MID_TURN_LEDGER_MAX_CHARS) {
      const inner = ledgerText.slice(
        MID_TURN_LEDGER_OPEN_TAG.length,
        ledgerText.length - MID_TURN_LEDGER_CLOSE_TAG.length
      )
      const clippedInner = truncateHeadTail(
        inner,
        MID_TURN_LEDGER_MAX_CHARS - MID_TURN_LEDGER_OPEN_TAG.length - MID_TURN_LEDGER_CLOSE_TAG.length - 4
      )
      ledgerText = `${MID_TURN_LEDGER_OPEN_TAG}\n${clippedInner.trim()}\n${MID_TURN_LEDGER_CLOSE_TAG}`
    }

    const continuationParts: Array<string> = [
      "Earlier rounds compacted into the ledger above. Continue directly from the preserved state and recent rounds."
    ]
    if (foldedSteeringMessages.length > 0) {
      continuationParts.push(
        `Mid-turn user steering (verbatim):\n${foldedSteeringMessages.map((s) => `- ${s}`).join("\n")}`
      )
    }
    const shakeStandingRejections = extractStandingUserRejections(nonSystem)
    const shakeRejectionsBlock = formatStandingUserRejectionsBlock(shakeStandingRejections)
    if (shakeRejectionsBlock.length > 0) {
      // Deduplicate any stale `<standing_user_rejections>` from preservedImmuneMessages & recentMessages
      for (let k = preservedImmuneMessages.length - 1; k >= 0; k -= 1) {
        if (preservedImmuneMessages[k]!.content.includes(STANDING_USER_REJECTIONS_OPEN_TAG)) {
          preservedImmuneMessages.splice(k, 1)
        }
      }
      recentMessages = recentMessages
        .map((m) =>
          m.role !== "tool" && m.content.includes(STANDING_USER_REJECTIONS_OPEN_TAG)
            ? {
                ...m,
                content: m.content
                  .replace(/<standing_user_rejections>[\s\S]*?<\/standing_user_rejections>/g, "")
                  .trim()
              }
            : m
        )
        .filter((m) => m.role === "tool" || m.content.length > 0 || (m.toolCalls?.length ?? 0) > 0)
      continuationParts.push(shakeRejectionsBlock)
    }
    const shakeStateAnchor = buildRecentStateAnchor(nonSystem, {
      activeWorktree: options.activeWorktree,
      activeBranch: options.activeBranch,
      openTasks: options.openTasks,
      maxChars: 1_200
    })
    if (shakeStateAnchor.length > 0) {
      continuationParts.push(shakeStateAnchor)
    }
    const shakeTranscriptFooter = formatTranscriptRecoveryFooter({
      transcriptPath: options.transcriptPath,
      startLine: options.transcriptLineRange?.startLine,
      endLine: options.transcriptLineRange?.endLine,
      messageCount: messages.length
    })
    if (shakeTranscriptFooter.length > 0) {
      continuationParts.push(shakeTranscriptFooter)
    }
    // If an explicit fresh `options.contextNotesBlock` was passed, strip stale `<context_notes>`
    // blocks from `recentMessages` so only the latest scratchpad is present!
    if (options.contextNotesBlock && options.contextNotesBlock.trim().length > 0) {
      recentMessages = recentMessages
        .map((m) =>
          m.role !== "tool" && m.content.includes(CONTEXT_NOTES_OPEN_TAG)
            ? { ...m, content: replaceContextNotesBlocks(m.content) }
            : m
        )
        .filter((m) => m.role === "tool" || m.content.length > 0 || (m.toolCalls?.length ?? 0) > 0)
    }

    const notesAlreadyInRecent =
      existingContextNotesBlock !== undefined &&
      recentMessages.some((m) => m.content.includes(CONTEXT_NOTES_OPEN_TAG))
    if (existingContextNotesBlock && !notesAlreadyInRecent) {
      continuationParts.push(existingContextNotesBlock)
    }

    const ledgerAssistantMsg: ChatMessage = {
      role: "assistant",
      content: ledgerText
    }
    const continuationUserMsg: ChatMessage = {
      role: "user",
      content: continuationParts.join("\n\n")
    }

    const sanitizedPinnedUser =
      pinnedUser !== undefined
        ? pinnedUser.images && pinnedUser.images.length > 0
          ? stripImagesOutsideActiveWindow([pinnedUser], {
              maxRecentMessages: 0,
              maxActiveImages: 0,
              reason: "compacted"
            })[0]!
          : pinnedUser
        : undefined

    const sanitizedImmune = stripImagesOutsideActiveWindow(preservedImmuneMessages, {
      maxRecentMessages: 0,
      maxActiveImages: 0,
      reason: "compacted"
    })

    // Stage 4 extreme cap: if `stubKeptMode === "all_kept"` and `recentMessages` still blow `effectiveTargetTokens`,
    // bound oversized message contents inside `recentMessages` so `afterTokens <= effectiveTargetTokens` holds strictly.
    let stageUsed: 3 | 4 = stubKeptMode === "none" ? 3 : 4
    const assemble = (tailMsgs: ReadonlyArray<ChatMessage>): Array<ChatMessage> => {
      const raw: Array<ChatMessage> =
        sanitizedPinnedUser !== undefined
          ? [
              sanitizedPinnedUser,
              ledgerAssistantMsg,
              continuationUserMsg,
              ...sanitizedImmune,
              ...tailMsgs
            ]
          : [
              {
                role: "user",
                content: `${ledgerText}\n\n${continuationParts.join("\n\n")}`
              },
              ...sanitizedImmune,
              ...tailMsgs
            ]
      return repairToolPairInvariants(raw)
    }

    let repaired = assemble(recentMessages)
    let afterTokens = scaledTokens(repaired)
    if (stubKeptMode === "all_kept" && afterTokens > effectiveTargetTokens && recentMessages.length > 0) {
      stageUsed = 4
      const excessTokens = afterTokens - effectiveTargetTokens
      const excessChars = Math.ceil((excessTokens / tokenScale) * CONSERVATIVE_CHARS_PER_TOKEN)
      const currentTailChars = estimateHistoryChars(recentMessages)
      const allowedTailChars = Math.max(240, currentTailChars - excessChars - 120)
      const perMsgCap = Math.max(160, Math.floor(allowedTailChars / Math.max(1, recentMessages.length)))
      recentMessages = recentMessages.map((m) => {
        const clean = stripReasoningFromMessage(m)
        return clean.content.length > perMsgCap
          ? { ...clean, content: truncateHeadTail(clean.content, perMsgCap) }
          : clean
      })
      repaired = assemble(recentMessages)
      afterTokens = scaledTokens(repaired)
    }

    return {
      stageReached: stageUsed,
      compactedMessages: repaired,
      ledger: ledgerText,
      afterTokens,
      archivedRounds,
      archivedToolOutputs,
      stubbedToolOutputs: stubbedInKept,
      keptRecentRounds: keptToolRoundsCount,
      filesRead: filesReadList,
      filesEdited: filesEditedList,
      commandsRun,
      openErrors,
      spillLogRefs: spillLogRefsList
    }
  }

  let bestCandidate: BuiltFoldCandidate | undefined
  for (const keepCount of candidateKeepCounts) {
    const modes: ReadonlyArray<"none" | "older_kept" | "all_kept"> =
      keepCount >= 2 ? ["none", "older_kept", "all_kept"] : ["none", "all_kept"]
    for (const mode of modes) {
      const candidate = buildFoldAtKeepCount(keepCount, mode)
      if (!bestCandidate || candidate.afterTokens < bestCandidate.afterTokens) {
        bestCandidate = candidate
      }
      if (candidate.afterTokens <= effectiveTargetTokens && candidate.afterTokens < beforeTokens) {
        return {
          compacted: true,
          stageReached: candidate.stageReached,
          compactedMessages: candidate.compactedMessages,
          ledger: candidate.ledger,
          beforeMessages: messages.length,
          afterMessages: candidate.compactedMessages.length + (hasSystem ? 1 : 0),
          beforeTokens,
          afterTokens: candidate.afterTokens,
          savedTokens: Math.max(0, beforeTokens - candidate.afterTokens),
          targetTokens: effectiveTargetTokens,
          archivedRounds: candidate.archivedRounds,
          archivedToolOutputs: candidate.archivedToolOutputs + candidate.stubbedToolOutputs,
          stubbedToolOutputs: candidate.stubbedToolOutputs,
          strippedReasoningCount,
          keptRecentRounds: candidate.keptRecentRounds,
          filesRead: candidate.filesRead,
          filesEdited: candidate.filesEdited,
          commandsRun: candidate.commandsRun,
          openErrors: candidate.openErrors,
          spillLogRefs: candidate.spillLogRefs
        }
      }
    }
  }

  if (bestCandidate && bestCandidate.afterTokens < beforeTokens) {
    return {
      compacted: true,
      stageReached: bestCandidate.stageReached,
      compactedMessages: bestCandidate.compactedMessages,
      ledger: bestCandidate.ledger,
      beforeMessages: messages.length,
      afterMessages: bestCandidate.compactedMessages.length + (hasSystem ? 1 : 0),
      beforeTokens,
      afterTokens: bestCandidate.afterTokens,
      savedTokens: Math.max(0, beforeTokens - bestCandidate.afterTokens),
      targetTokens: effectiveTargetTokens,
      archivedRounds: bestCandidate.archivedRounds,
      archivedToolOutputs: bestCandidate.archivedToolOutputs + bestCandidate.stubbedToolOutputs,
      stubbedToolOutputs: bestCandidate.stubbedToolOutputs,
      strippedReasoningCount,
      keptRecentRounds: bestCandidate.keptRecentRounds,
      filesRead: bestCandidate.filesRead,
      filesEdited: bestCandidate.filesEdited,
      commandsRun: bestCandidate.commandsRun,
      openErrors: bestCandidate.openErrors,
      spillLogRefs: bestCandidate.spillLogRefs
    }
  }

  return {
    compacted: false,
    stageReached: 0,
    reason: "no_reduction",
    compactedMessages: repairToolPairInvariants(nonSystem),
    ledger: bestCandidate?.ledger ?? "",
    beforeMessages: messages.length,
    afterMessages: messages.length,
    beforeTokens,
    afterTokens: beforeTokens,
    savedTokens: 0,
    targetTokens: effectiveTargetTokens,
    archivedRounds: 0,
    archivedToolOutputs: 0,
    stubbedToolOutputs: 0,
    strippedReasoningCount: 0,
    keptRecentRounds: toolRoundIndices.length,
    filesRead: bestCandidate?.filesRead ?? [],
    filesEdited: bestCandidate?.filesEdited ?? [],
    commandsRun: bestCandidate?.commandsRun ?? [],
    openErrors: bestCandidate?.openErrors ?? [],
    spillLogRefs: bestCandidate?.spillLogRefs ?? []
  }
}

// ---------------------------------------------------------------------------
// Post-Compaction Working-State Restoration (`R2-01` / `S6-40`)
// ---------------------------------------------------------------------------

export const DEFAULT_POST_COMPACTION_MAX_FILES = 5
export const DEFAULT_POST_COMPACTION_MAX_CHARS = 50_000
export const DEFAULT_POST_COMPACTION_MAX_TOKENS = 50_000
export const DEFAULT_POST_COMPACTION_PER_FILE_MAX_CHARS = 12_000
const POST_COMPACTION_MCP_MAX_CHARS = 8_000
const POST_COMPACTION_SKILLS_MAX_CHARS = 16_000
const POST_COMPACTION_REACTIVE_RETRY_MCP_MAX_CHARS = 1_500
const POST_COMPACTION_REACTIVE_RETRY_SKILLS_MAX_CHARS = 4_000

export type PostCompactionMode = "manual" | "auto" | "reactive"

export interface PostCompactionFileEntry {
  readonly path: string
  readonly content: string
  readonly readAtMs?: number | undefined
  readonly lastOp?: "read" | "write" | "edit" | undefined
  readonly offset?: number | undefined
  readonly limit?: number | undefined
  readonly isPartialView?: boolean | undefined
  readonly denied?: boolean | undefined
  readonly errored?: boolean | undefined
}

export interface PostCompactionTodoItem {
  readonly id: string
  readonly content: string
  readonly status: "pending" | "in_progress" | "completed" | "cancelled"
  readonly priority?: "high" | "medium" | "low" | undefined
}

export interface PostCompactionInvokedSkill {
  readonly name: string
  readonly skillPath: string
  readonly source: string
  readonly content: string
  readonly matchedPath?: string | undefined
}

export interface PostCompactionMcpInstruction {
  readonly serverName: string
  readonly instructions: string
}

export const MAX_RESTORED_SUBAGENTS = 20
export const MAX_RESTORED_IDLE_SUBAGENTS = 10
export const MAX_RESTORED_BACKGROUND_TASKS = 16

export interface PostCompactionSubagentEntry {
  readonly id: string
  readonly subagentType?: string | undefined
  readonly description?: string | undefined
  readonly status: "running" | "idle" | "completed" | "failed" | "error" | "stopped"
  readonly taskId?: string | undefined
  readonly model?: string | undefined
  readonly startTime?: number | undefined
}

export interface PostCompactionBackgroundTaskEntry {
  readonly id: string
  readonly kind: string
  readonly label: string
  readonly status: "running"
  readonly command?: string | undefined
  readonly outputFile?: string | undefined
  readonly subagentId?: string | undefined
}

export interface PostCompactionRestorationInput {
  readonly mode: PostCompactionMode
  /** Reactive overflow attempt number (attempt >= 2 skips heavy file re-reads). */
  readonly overflowAttempt?: number | undefined
  /** Existing compacted messages inspected to avoid duplicating `<invoked_skills>`. */
  readonly existingMessages?: ReadonlyArray<ChatMessage> | undefined
  readonly recentFiles?: ReadonlyArray<PostCompactionFileEntry> | undefined
  readonly todos?: ReadonlyArray<PostCompactionTodoItem> | undefined
  readonly subagents?: ReadonlyArray<PostCompactionSubagentEntry> | undefined
  readonly backgroundTasks?: ReadonlyArray<PostCompactionBackgroundTaskEntry> | undefined
  readonly invokedSkills?: ReadonlyArray<PostCompactionInvokedSkill> | undefined
  /** Optional pre-formatted `<context_notes>...</context_notes>` scratchpad block. */
  readonly contextNotesBlock?: string | undefined
  /** Optional pre-formatted `<invoked_skills>...</invoked_skills>` block. */
  readonly invokedSkillsBlock?: string | undefined
  /** Optional pre-compaction history inspected to exclude denied/errored `read` paths. */
  readonly historyMessages?: ReadonlyArray<ChatMessage> | undefined
  /** Optional file paths explicitly excluded from restoration (e.g. denied reads or microCompact-evicted reads). */
  readonly excludedPaths?: ReadonlyArray<string> | undefined
  readonly cwd?: string | undefined
  readonly mcpInstructions?: ReadonlyArray<PostCompactionMcpInstruction> | undefined
  readonly maxFiles?: number | undefined
  readonly maxTotalChars?: number | undefined
  readonly maxTotalTokens?: number | undefined
  readonly maxPerFileChars?: number | undefined
}

export interface PostCompactionRestorationOutput {
  readonly messages: ReadonlyArray<ChatMessage>
  readonly restoredFiles: ReadonlyArray<string>
  readonly restoredTodoCount: number
  readonly restoredSubagentCount: number
  readonly restoredTaskCount: number
  readonly restoredSkillCount: number
  readonly restoredMcpServerCount: number
  readonly skippedHeavyFiles: boolean
  readonly totalChars: number
  readonly estimatedTokens: number
}

function escapeXmlAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
}

function formatRestoredTodosXml(todos: ReadonlyArray<PostCompactionTodoItem>): {
  readonly xml: string
  readonly count: number
} {
  const activeCount = todos.filter(
    (item) => item.status === "pending" || item.status === "in_progress"
  ).length
  if (activeCount === 0) {
    return { xml: "", count: 0 }
  }
  const completedCount = todos.filter((item) => item.status === "completed").length
  const lines: Array<string> = [
    `<restored_todos active="${activeCount}" completed="${completedCount}" total="${todos.length}">`
  ]
  for (const item of todos) {
    const icon =
      item.status === "completed"
        ? "✓"
        : item.status === "in_progress"
          ? "◐"
          : item.status === "cancelled"
            ? "✕"
            : "○"
    const prio = item.priority ? ` [${item.priority}]` : ""
    lines.push(`- ${icon} (${item.status}) ${item.content}${prio} [id:${item.id}]`)
  }
  lines.push("</restored_todos>")
  return { xml: lines.join("\n"), count: todos.length }
}

/**
 * Selects active subagents first, followed by up to `MAX_RESTORED_IDLE_SUBAGENTS` most recent
 * idle/completed subagents (capped at `MAX_RESTORED_SUBAGENTS`), matching OpenCode's
 * `compaction-subagents.ts` child-preservation policy.
 */
export function selectSubagentsForRestoration(
  entries: ReadonlyArray<PostCompactionSubagentEntry>,
  runningSubagentIds?: ReadonlySet<string>
): ReadonlyArray<PostCompactionSubagentEntry> {
  if (entries.length === 0) return []
  const seen = new Set<string>()
  const active: Array<PostCompactionSubagentEntry> = []
  const idle: Array<PostCompactionSubagentEntry> = []

  for (const item of entries) {
    const id = item.id.trim()
    if (id.length === 0 || seen.has(id)) continue
    seen.add(id)
    const isRunning = item.status === "running" || (runningSubagentIds?.has(id) ?? false)
    if (isRunning) {
      active.push({ ...item, id, status: "running" })
    } else {
      idle.push({ ...item, id })
    }
  }

  idle.sort((a, b) => (b.startTime ?? 0) - (a.startTime ?? 0))
  return [...active, ...idle.slice(0, MAX_RESTORED_IDLE_SUBAGENTS)].slice(0, MAX_RESTORED_SUBAGENTS)
}

function formatRestoredSubagentsXml(
  entries: ReadonlyArray<PostCompactionSubagentEntry>,
  runningSubagentIds?: ReadonlySet<string>
): { readonly xml: string; readonly count: number } {
  const selected = selectSubagentsForRestoration(entries, runningSubagentIds)
  if (selected.length === 0) return { xml: "", count: 0 }
  const activeCount = selected.filter((s) => s.status === "running").length
  const idleCount = selected.length - activeCount
  const lines: Array<string> = [
    `<restored_subagents active="${activeCount}" idle="${idleCount}" total="${selected.length}">`,
    "Existing subagents survive compaction — resume or inspect them by id instead of spawning duplicates:"
  ]
  for (const sub of selected) {
    const typeTag = sub.subagentType ? ` [${sub.subagentType}]` : ""
    const desc = (sub.description ?? "").replace(/\s+/g, " ").trim().slice(0, 120)
    const taskTag = sub.taskId ? ` task_id=${sub.taskId}` : ""
    lines.push(
      `- (${sub.status}) id=${sub.id}${typeTag}${taskTag}${desc.length > 0 ? ` — ${desc}` : ""}`
    )
  }
  lines.push("</restored_subagents>")
  return { xml: lines.join("\n"), count: selected.length }
}

function formatRestoredBackgroundTasksXml(
  tasks: ReadonlyArray<PostCompactionBackgroundTaskEntry>
): { readonly xml: string; readonly count: number } {
  const running = tasks
    .filter((t) => t.status === "running" && t.id.trim().length > 0)
    .slice(0, MAX_RESTORED_BACKGROUND_TASKS)
  if (running.length === 0) return { xml: "", count: 0 }
  const lines: Array<string> = [
    `<restored_background_tasks running="${running.length}">`,
    "Running background tasks survive compaction — check progress with task_output or stop with task_stop:"
  ]
  for (const task of running) {
    const cmdOrLabel = (task.command ?? task.label).replace(/\s+/g, " ").trim().slice(0, 120)
    const outAttr = task.outputFile ? ` output_file=${task.outputFile}` : ""
    const subAttr = task.subagentId ? ` subagent_id=${task.subagentId}` : ""
    lines.push(`- (${task.kind}) id=${task.id}${subAttr}${outAttr} — ${cmdOrLabel}`)
  }
  lines.push("</restored_background_tasks>")
  return { xml: lines.join("\n"), count: running.length }
}

function formatRestoredMcpInstructionsXml(
  entries: ReadonlyArray<PostCompactionMcpInstruction> | undefined,
  maxChars: number
): { readonly xml: string; readonly serverCount: number } {
  if (!entries || entries.length === 0 || maxChars <= 0) {
    return { xml: "", serverCount: 0 }
  }
  const seen = new Set<string>()
  const blocks: Array<string> = []
  let usedChars = "<restored_mcp_instructions>\n\n</restored_mcp_instructions>".length
  const deduped: Array<PostCompactionMcpInstruction> = []
  for (const item of entries) {
    const name = item.serverName.trim()
    const body = item.instructions.trim()
    if (name.length === 0 || body.length === 0 || seen.has(name)) continue
    seen.add(name)
    deduped.push({ serverName: name, instructions: body })
  }
  if (deduped.length === 0) return { xml: "", serverCount: 0 }

  const perServerCap = Math.max(400, Math.floor(maxChars / Math.max(1, deduped.length)))
  for (const item of deduped) {
    const remaining = maxChars - usedChars
    if (remaining < 120) break
    const bodyCap = Math.min(perServerCap, Math.max(80, remaining - 80))
    const body =
      item.instructions.length > bodyCap
        ? truncateHeadTail(item.instructions, bodyCap)
        : item.instructions
    const block = `<mcp_server name="${escapeXmlAttr(item.serverName)}">\n${body}\n</mcp_server>`
    if (blocks.length > 0 && usedChars + block.length + 1 > maxChars) break
    blocks.push(block)
    usedChars += block.length + 1
  }
  if (blocks.length === 0) return { xml: "", serverCount: 0 }
  return {
    xml: `<restored_mcp_instructions>\n${blocks.join("\n")}\n</restored_mcp_instructions>`,
    serverCount: blocks.length
  }
}

function formatRestoredInvokedSkillsBlock(
  input: PostCompactionRestorationInput,
  maxChars: number
): { readonly block: string; readonly count: number } {
  if (maxChars <= 0) return { block: "", count: 0 }
  const alreadyPresent =
    input.existingMessages?.some((m) => m.content.includes("<invoked_skills>")) ?? false
  if (alreadyPresent) return { block: "", count: 0 }

  if (input.invokedSkillsBlock && input.invokedSkillsBlock.trim().length > 0) {
    const raw = input.invokedSkillsBlock.trim()
    const wrapped = raw.includes("<invoked_skills>")
      ? raw
      : `<invoked_skills>\n${raw}\n</invoked_skills>`
    const clipped =
      wrapped.length > maxChars
        ? `<invoked_skills>\n${truncateHeadTail(
            wrapped.replace(/^<invoked_skills>\s*/i, "").replace(/\s*<\/invoked_skills>$/i, ""),
            Math.max(120, maxChars - 40)
          )}\n</invoked_skills>`
        : wrapped
    const skillTagMatches = clipped.match(/<skill\b/g)
    return {
      block: clipped,
      count: Math.max(1, skillTagMatches?.length ?? input.invokedSkills?.length ?? 1)
    }
  }

  const skills = input.invokedSkills ?? []
  if (skills.length === 0) return { block: "", count: 0 }

  const seen = new Set<string>()
  const uniqueSkills: Array<PostCompactionInvokedSkill> = []
  for (const s of skills) {
    const key = `${s.name}:${s.skillPath}`
    if (seen.has(key) || s.content.trim().length === 0) continue
    seen.add(key)
    uniqueSkills.push(s)
  }
  if (uniqueSkills.length === 0) return { block: "", count: 0 }

  const perSkillBudget = Math.max(400, Math.floor(maxChars / Math.max(1, uniqueSkills.length)))
  const blocks: Array<string> = []
  let total = "<invoked_skills>\n\n</invoked_skills>".length
  for (const item of uniqueSkills) {
    const remaining = maxChars - total
    if (remaining < 120) break
    const bodyCap = Math.min(perSkillBudget, Math.max(80, remaining - 100))
    const clipped =
      item.content.length > bodyCap
        ? `${item.content.slice(0, bodyCap)}\n…[trimmed for compaction survival]`
        : item.content
    const matchedAttr = item.matchedPath
      ? ` matched_path="${escapeXmlAttr(item.matchedPath)}"`
      : ""
    const block = `<skill name="${escapeXmlAttr(item.name)}" path="${escapeXmlAttr(item.skillPath)}" source="${escapeXmlAttr(item.source)}"${matchedAttr}>\n${clipped}\n</skill>`
    if (blocks.length > 0 && total + block.length + 1 > maxChars) break
    blocks.push(block)
    total += block.length + 1
  }
  if (blocks.length === 0) return { block: "", count: 0 }
  return {
    block: `<invoked_skills>\n${blocks.join("\n")}\n</invoked_skills>`,
    count: blocks.length
  }
}

/**
 * Pure post-compaction working-state restoration builder (`R2-01` / `S6-40`).
 *
 * Shared by BOTH manual compaction (`applyCompaction`) and auto/reactive compaction
 * (`runTurnCompaction`). Restores:
 * 1. Top-5 most recently read/edited files (capped at `50K` chars / `50K` tokens; skipped on
 *    reactive overflow attempt `>= 2` so emergency recovery stays minimal).
 * 2. Active `TodoStore` items (when any `pending` or `in_progress` items exist).
 * 3. Compaction-immune `<invoked_skills>` block (deduplicated against `existingMessages`).
 * 4. Connected MCP server instructions.
 */
export function buildPostCompactionRestoration(
  input: PostCompactionRestorationInput
): PostCompactionRestorationOutput {
  const attempt = Math.max(1, Math.floor(input.overflowAttempt ?? 1))
  const isEmergencyReactive = input.mode === "reactive" && attempt >= 2
  const isExtremeReactive = input.mode === "reactive" && attempt >= 3

  const maxFiles = Math.max(
    0,
    Math.floor(input.maxFiles ?? DEFAULT_POST_COMPACTION_MAX_FILES)
  )
  const requestedMaxChars =
    input.maxTotalChars !== undefined && Number.isFinite(input.maxTotalChars)
      ? Math.max(0, Math.floor(input.maxTotalChars))
      : DEFAULT_POST_COMPACTION_MAX_CHARS
  const requestedMaxTokens =
    input.maxTotalTokens !== undefined && Number.isFinite(input.maxTotalTokens)
      ? Math.max(0, Math.floor(input.maxTotalTokens))
      : DEFAULT_POST_COMPACTION_MAX_TOKENS
  // Enforce BOTH char and token caps simultaneously (`tokens ≈ chars / 4`).
  const effectiveMaxChars = Math.min(requestedMaxChars, requestedMaxTokens * 4)
  const perFileCap = Math.min(
    effectiveMaxChars,
    Math.max(
      256,
      Math.floor(input.maxPerFileChars ?? DEFAULT_POST_COMPACTION_PER_FILE_MAX_CHARS)
    )
  )

  let remainingChars = effectiveMaxChars
  const sections: Array<string> = []
  const restoredFiles: Array<string> = []
  let restoredTodoCount = 0
  let restoredSubagentCount = 0
  let restoredTaskCount = 0
  let restoredMcpServerCount = 0

  // 0. Pinned `<context_notes>` scratchpad (highest continuation priority; survives even reactive retries)
  const rawCandidateNotes = input.contextNotesBlock?.trim() ?? ""
  const exactNotesAlreadyPresent =
    rawCandidateNotes.length > 0 &&
    (input.existingMessages?.some((m) => m.content.includes(rawCandidateNotes)) ?? false)
  if (!exactNotesAlreadyPresent && rawCandidateNotes.length > 0 && remainingChars >= 80) {
    const rawNotes = rawCandidateNotes
    const notesBudget = isExtremeReactive
      ? Math.min(remainingChars, 1_600)
      : isEmergencyReactive
        ? Math.min(remainingChars, 4_000)
        : Math.min(remainingChars, 16_384)
    const boundedNotes =
      rawNotes.length > notesBudget ? truncateHeadTail(rawNotes, notesBudget) : rawNotes
    sections.push(boundedNotes)
    remainingChars = Math.max(0, remainingChars - boundedNotes.length - 2)
  }

  // 1. Active todos (lightweight, highest continuation value — restored even in reactive retries)
  if (input.todos && input.todos.length > 0 && remainingChars >= 120) {
    const todoFormatted = formatRestoredTodosXml(input.todos)
    if (todoFormatted.xml.length > 0) {
      const boundedTodo =
        todoFormatted.xml.length > remainingChars
          ? truncateHeadTail(todoFormatted.xml, remainingChars)
          : todoFormatted.xml
      sections.push(boundedTodo)
      remainingChars = Math.max(0, remainingChars - boundedTodo.length - 2)
      restoredTodoCount = todoFormatted.count
    }
  }

  // 1b. Active & recent subagents + running background tasks (`compaction-subagents` parity)
  const runningSubagentIdsFromTasks = new Set<string>(
    (input.backgroundTasks ?? [])
      .filter((t) => t.status === "running" && t.subagentId)
      .map((t) => t.subagentId!)
  )
  if (input.subagents && input.subagents.length > 0 && remainingChars >= 140) {
    const subFormatted = formatRestoredSubagentsXml(input.subagents, runningSubagentIdsFromTasks)
    if (subFormatted.xml.length > 0) {
      const boundedSub =
        subFormatted.xml.length > remainingChars
          ? truncateHeadTail(subFormatted.xml, remainingChars)
          : subFormatted.xml
      sections.push(boundedSub)
      remainingChars = Math.max(0, remainingChars - boundedSub.length - 2)
      restoredSubagentCount = subFormatted.count
    }
  }
  if (input.backgroundTasks && input.backgroundTasks.length > 0 && remainingChars >= 140) {
    const taskFormatted = formatRestoredBackgroundTasksXml(input.backgroundTasks)
    if (taskFormatted.xml.length > 0) {
      const boundedTasks =
        taskFormatted.xml.length > remainingChars
          ? truncateHeadTail(taskFormatted.xml, remainingChars)
          : taskFormatted.xml
      sections.push(boundedTasks)
      remainingChars = Math.max(0, remainingChars - boundedTasks.length - 2)
      restoredTaskCount = taskFormatted.count
    }
  }

  // 2. MCP server instructions
  if (!isExtremeReactive && input.mcpInstructions && input.mcpInstructions.length > 0 && remainingChars >= 160) {
    const mcpBudget = Math.min(
      remainingChars,
      isEmergencyReactive ? POST_COMPACTION_REACTIVE_RETRY_MCP_MAX_CHARS : POST_COMPACTION_MCP_MAX_CHARS
    )
    const mcpFormatted = formatRestoredMcpInstructionsXml(input.mcpInstructions, mcpBudget)
    if (mcpFormatted.xml.length > 0) {
      sections.push(mcpFormatted.xml)
      remainingChars = Math.max(0, remainingChars - mcpFormatted.xml.length - 2)
      restoredMcpServerCount = mcpFormatted.serverCount
    }
  }

  // 4. Reserve budget for `<invoked_skills>` before heavy file re-reads so skills are never starved
  const skillsBudget = isExtremeReactive
    ? 0
    : Math.min(
        remainingChars,
        isEmergencyReactive
          ? POST_COMPACTION_REACTIVE_RETRY_SKILLS_MAX_CHARS
          : POST_COMPACTION_SKILLS_MAX_CHARS
      )
  const skillsFormatted = formatRestoredInvokedSkillsBlock(input, skillsBudget)
  if (skillsFormatted.block.length > 0) {
    remainingChars = Math.max(0, remainingChars - skillsFormatted.block.length - 2)
  }

  // 5. Top-N recently read/edited files (skipped on reactive overflow attempt >= 2)
  const skippedHeavyFiles =
    isEmergencyReactive && (input.recentFiles?.length ?? 0) > 0
  if (!isEmergencyReactive && maxFiles > 0 && input.recentFiles && input.recentFiles.length > 0 && remainingChars >= 200) {
    const deniedOrExcludedSet = new Set<string>()
    for (const p of extractDeniedOrErroredReadPaths(input.existingMessages ?? [], input.cwd)) {
      deniedOrExcludedSet.add(p)
    }
    if (input.historyMessages && input.historyMessages.length > 0) {
      for (const p of extractDeniedOrErroredReadPaths(input.historyMessages, input.cwd)) {
        deniedOrExcludedSet.add(p)
      }
    }
    if (input.excludedPaths) {
      for (const raw of input.excludedPaths) {
        const abs = normalizeTrackedPathForExclusion(raw, input.cwd)
        const rel = normalizeTrackedPathForExclusion(raw)
        if (abs) deniedOrExcludedSet.add(abs)
        if (rel) deniedOrExcludedSet.add(rel)
      }
    }

    // Deduplicate by normalized path keeping highest `readAtMs`, excluding denied/errored reads
    const byPath = new Map<string, PostCompactionFileEntry>()
    for (const entry of input.recentFiles) {
      const normalized = entry.path.trim()
      if (normalized.length === 0 || entry.content.length === 0) continue
      if (entry.denied === true || entry.errored === true) continue
      if (
        (entry.lastOp === undefined || entry.lastOp === "read") &&
        isDeniedOrErroredReadResult(entry.content)
      ) {
        continue
      }
      const normAbs = normalizeTrackedPathForExclusion(normalized, input.cwd)
      const normRel = normalizeTrackedPathForExclusion(normalized)
      if (
        (entry.lastOp === undefined || entry.lastOp === "read") &&
        (deniedOrExcludedSet.has(normalized) ||
          (normAbs.length > 0 && deniedOrExcludedSet.has(normAbs)) ||
          (normRel.length > 0 && deniedOrExcludedSet.has(normRel)))
      ) {
        continue
      }
      const existing = byPath.get(normalized)
      if (!existing || (entry.readAtMs ?? 0) >= (existing.readAtMs ?? 0)) {
        byPath.set(normalized, { ...entry, path: normalized })
      }
    }

    const sorted = [...byPath.values()]
      .sort((a, b) => (b.readAtMs ?? 0) - (a.readAtMs ?? 0))
      .slice(0, maxFiles)

    const fileBlocks: Array<string> = []
    const wrapperOverhead = "<restored_files>\n\n</restored_files>".length
    let filesBudget = Math.max(0, remainingChars - wrapperOverhead)

    for (const file of sorted) {
      if (filesBudget < 160) break
      const attrs: Array<string> = [`path="${escapeXmlAttr(file.path)}"`]
      if (file.lastOp) attrs.push(`op="${file.lastOp}"`)
      if (file.offset !== undefined) attrs.push(`offset="${file.offset}"`)
      if (file.limit !== undefined) attrs.push(`limit="${file.limit}"`)
      const openTag = `<restored_file ${attrs.join(" ")}>`
      const closeTag = "</restored_file>"
      const tagOverhead = openTag.length + closeTag.length + 3
      const bodyLimit = Math.min(perFileCap, filesBudget - tagOverhead)
      if (bodyLimit < 80) break
      const body =
        file.content.length > bodyLimit
          ? truncateHeadTail(file.content, bodyLimit)
          : file.content
      const block = `${openTag}\n${body}\n${closeTag}`
      fileBlocks.push(block)
      restoredFiles.push(file.path)
      filesBudget = Math.max(0, filesBudget - block.length - 1)
    }

    if (fileBlocks.length > 0) {
      const filesXml = `<restored_files count="${fileBlocks.length}">\n${fileBlocks.join("\n")}\n</restored_files>`
      sections.push(filesXml)
      remainingChars = Math.max(0, remainingChars - filesXml.length - 2)
    }
  }

  const messages: Array<ChatMessage> = []
  if (sections.length > 0) {
    messages.push({
      role: "user",
      content: `<post_compaction_restoration mode="${input.mode}">\nWorking state restored after context compaction:\n${sections.join("\n\n")}\n</post_compaction_restoration>`
    })
  }
  if (skillsFormatted.block.length > 0) {
    messages.push({
      role: "user",
      content: skillsFormatted.block
    })
  }

  const totalChars = messages.reduce((sum, m) => sum + m.content.length, 0)
  const estimatedTokens = estimateHistoryTokens(messages)

  return {
    messages,
    restoredFiles,
    restoredTodoCount,
    restoredSubagentCount,
    restoredTaskCount,
    restoredSkillCount: skillsFormatted.count,
    restoredMcpServerCount,
    skippedHeavyFiles,
    totalChars,
    estimatedTokens
  }
}

/**
 * Pure convenience wrapper returning only the restored `ChatMessage` array for direct
 * injection after manual, auto, or reactive compaction.
 */
export function buildPostCompactionRestorationMessages(
  input: PostCompactionRestorationInput
): ReadonlyArray<ChatMessage> {
  return buildPostCompactionRestoration(input).messages
}

export interface FileStateEntrySnapshotLike {
  readonly path: string
  readonly readAtMs: number
  readonly lastOp?: "read" | "write" | "edit" | undefined
  readonly offset?: number | undefined
  readonly limit?: number | undefined
  readonly isPartialView?: boolean | undefined
}

export interface FileStateCacheValuesLike {
  values(): ReadonlyArray<FileStateEntrySnapshotLike>
}

/**
 * Collect up to `maxFiles` most-recently accessed text files from a `FileStateCache`
 * for `buildPostCompactionRestorationMessages()`, skipping missing, binary (NUL byte),
 * or unreadable files safely.
 */
export function collectRecentFilesForRestoration(
  cache: FileStateCacheValuesLike,
  options: {
    readonly cwd?: string | undefined
    readonly maxFiles?: number | undefined
    readonly maxPerFileBytes?: number | undefined
    readonly readFileBuffer?: ((filePath: string) => Buffer) | undefined
    readonly history?: ReadonlyArray<ChatMessage> | undefined
    readonly excludedPaths?: Iterable<string> | undefined
    readonly evictedReadPaths?: Iterable<string> | undefined
  } = {}
): ReadonlyArray<PostCompactionFileEntry> {
  const maxFiles = Math.max(0, Math.floor(options.maxFiles ?? DEFAULT_POST_COMPACTION_MAX_FILES))
  if (maxFiles === 0) return []
  const maxBytes = Math.max(1_024, Math.floor(options.maxPerFileBytes ?? 256 * 1024))
  const readBuf = options.readFileBuffer ?? ((p: string) => fs.readFileSync(p))
  const cwd = options.cwd
    ? (() => {
        try {
          return fs.realpathSync(options.cwd)
        } catch {
          return options.cwd
        }
      })()
    : undefined

  const excludedReadSet = new Set<string>()
  if (options.history && options.history.length > 0) {
    for (const p of extractDeniedOrErroredReadPaths(options.history, cwd)) {
      excludedReadSet.add(p)
    }
  }
  const addExcluded = (items: Iterable<string> | undefined): void => {
    if (!items) return
    for (const raw of items) {
      const abs = normalizeTrackedPathForExclusion(raw, cwd)
      const rel = normalizeTrackedPathForExclusion(raw)
      if (abs) excludedReadSet.add(abs)
      if (rel) excludedReadSet.add(rel)
    }
  }
  addExcluded(options.excludedPaths)
  addExcluded(options.evictedReadPaths)

  const entries = [...cache.values()].sort((a, b) => b.readAtMs - a.readAtMs)
  const out: Array<PostCompactionFileEntry> = []

  for (const entry of entries) {
    if (out.length >= maxFiles) break
    if (entry.lastOp === undefined || entry.lastOp === "read") {
      const entryAbs = normalizeTrackedPathForExclusion(entry.path, cwd)
      const entryRel =
        cwd && path.isAbsolute(entry.path)
          ? normalizeTrackedPathForExclusion(path.relative(cwd, entry.path))
          : normalizeTrackedPathForExclusion(entry.path)
      if (
        excludedReadSet.has(entry.path) ||
        (entryAbs.length > 0 && excludedReadSet.has(entryAbs)) ||
        (entryRel.length > 0 && excludedReadSet.has(entryRel))
      ) {
        continue
      }
    }
    let buf: Buffer
    try {
      buf = readBuf(entry.path)
    } catch {
      continue
    }
    if (buf.byteLength === 0 || buf.byteLength > maxBytes) continue
    // Skip binary files (NUL byte in first 8 KiB)
    const probeLen = Math.min(buf.byteLength, 8_192)
    if (buf.subarray(0, probeLen).includes(0)) continue
    const rawText = buf.toString("utf8")
    const text = (() => {
      if (entry.offset === undefined && entry.limit === undefined) return rawText
      const allLines = rawText.split("\n")
      const startIdx =
        entry.offset !== undefined && Number.isFinite(entry.offset) && entry.offset > 0
          ? Math.max(0, Math.floor(entry.offset) - 1)
          : 0
      const endIdx =
        entry.limit !== undefined && Number.isFinite(entry.limit) && entry.limit > 0
          ? startIdx + Math.floor(entry.limit)
          : allLines.length
      if (startIdx >= allLines.length) return rawText
      const sliced = allLines.slice(startIdx, endIdx).join("\n")
      return sliced.length > 0 ? sliced : rawText
    })()
    const displayPath =
      cwd && path.isAbsolute(entry.path)
        ? (() => {
            const rel = path.relative(cwd, entry.path)
            return rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel)
              ? rel
              : entry.path
          })()
        : entry.path
    out.push({
      path: displayPath,
      content: text,
      readAtMs: entry.readAtMs,
      lastOp: entry.lastOp,
      offset: entry.offset,
      limit: entry.limit,
      isPartialView: entry.isPartialView
    })
  }
  return out
}
