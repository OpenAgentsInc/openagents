import * as Effect from "effect/Effect"
import {
  buildRecentStateAnchor,
  extractStandingUserRejections,
  formatStandingUserRejectionsBlock,
  isCompactionImmuneMessage
} from "./boundaries.ts"
import { formatTranscriptRecoveryFooter } from "./shakeLedger.ts"
import {
  classifyEpistemicStance,
  sanitizeToolOutputForCompaction,
  stripImagesOutsideActiveWindow,
  summarizeStrippedImageAttachments,
  tagEpistemicClaim
} from "./sharedHelpers.ts"
import {
  CONSERVATIVE_CHARS_PER_TOKEN,
  EMPTY_COMPACTION_RUNTIME_BINDINGS,
  EPISTEMIC_STANCE_RULE,
  RECENT_STATE_ANCHOR_OPEN_TAG,
  SHRINK_STEPS,
  STANDING_USER_REJECTIONS_OPEN_TAG,
  TRANSCRIPT_CLIP_CHARS,
  TRANSCRIPT_LEVEL_FULL,
  TRANSCRIPT_LEVEL_OMITTED,
  TRANSCRIPT_LEVEL_OUTPUTS_CLIPPED,
  TRANSCRIPT_LEVEL_OUTPUTS_REMOVED,
  TRANSCRIPT_LEVEL_USER_ONLY,
  estimateConservativeTokensFromChars,
  estimateHistoryTokens,
  isContextOverflowError,
  parseExplicitContextLimitFromError,
  type CompactionCircuitBreaker,
  type CompactionEndpointLike,
  type CompactionMessageLike,
  type CompactionResult,
  type CompactionRuntimeBindings,
  type CompactionTranscriptLevel
} from "./types.ts"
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
  return { visibleText: working.trim(), hadThinkContent, hadUnclosedThink }
}
function buildExtractiveFallbackSummary(
  history: ReadonlyArray<CompactionMessageLike>,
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
      const ts = msg.content.trimStart()
      if (
        !ts.startsWith("<compacted_context>") &&
        !ts.startsWith(STANDING_USER_REJECTIONS_OPEN_TAG)
      ) {
        userPrompts.push(msg.content.trim().slice(0, 180))
      }
    } else if (msg.role === "tool") {
      sawToolSinceLastUser = true
      const sanitized = sanitizeToolOutputForCompaction(msg.content).trim()
      if (sanitized.length > 0) {
        verifiedToolFacts.push(
          tagEpistemicClaim(
            `${msg.toolName ?? "tool"}: ${sanitized.replace(/\s+/g, " ").slice(0, 140)}`,
            "verified"
          )
        )
      }
    } else if (msg.role === "assistant") {
      if (msg.content.trim().length > 0) {
        lastAssistant = msg.content.trim().slice(0, 500)
        lastAssistantBackedByTool = sawToolSinceLastUser
      }
      if (msg.toolCalls) {
        for (const call of msg.toolCalls)
          toolNotes.push(`${call.name}(${call.arguments.slice(0, 80)})`)
      }
    }
  }
  const lines: Array<string> = ["Compacted session summary:"]
  if (focus && focus.trim().length > 0) lines.push(`Focus: ${focus.trim()}`)
  if (userPrompts.length > 0)
    lines.push("User requests:", ...userPrompts.slice(-6).map((p) => `- ${p.replace(/\s+/g, " ")}`))
  if (toolNotes.length > 0) lines.push(`Recent tool calls: ${toolNotes.slice(-8).join(", ")}`)
  if (verifiedToolFacts.length > 0)
    lines.push("Tool observations:", ...verifiedToolFacts.slice(-6).map((f) => `- ${f}`))
  if (imageNotes.length > 0) {
    lines.push(
      "Compacted image attachments:",
      ...imageNotes.slice(-8).map((n) => `- ${n.replace(/\n/g, "; ")}`)
    )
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
function serializeHistoryForCompaction(history: ReadonlyArray<CompactionMessageLike>): string {
  const parts: Array<string> = []
  for (const msg of history) {
    const imageNote =
      msg.images && msg.images.length > 0
        ? `\n${summarizeStrippedImageAttachments(msg.images, "compacted")}`
        : ""
    if (msg.role === "user") {
      parts.push(`[USER]\n${stripStaleRecentStateAnchors(msg.content).slice(0, 1500)}${imageNote}`)
    } else if (msg.role === "assistant") {
      const calls =
        msg.toolCalls && msg.toolCalls.length > 0
          ? `\nTools: ${msg.toolCalls.map((c) => `${c.name}(${c.arguments.slice(0, 120)})`).join(", ")}`
          : ""
      parts.push(`[ASSISTANT]\n${msg.content.slice(0, 1500)}${calls}`)
    } else if (msg.role === "tool") {
      parts.push(
        `[TOOL:${msg.toolName ?? "tool"}]\n${sanitizeToolOutputForCompaction(msg.content).slice(0, 600)}${imageNote}`
      )
    }
  }
  const joined = parts.join("\n\n")
  return joined.length <= 24_000
    ? joined
    : `${joined.slice(0, 6_000)}\n\n…[earlier middle omitted]…\n\n${joined.slice(-16_000)}`
}
function clipCodepoints(text: string, maxCodepoints: number): string {
  if (text.length <= maxCodepoints) return text
  const cps = Array.from(text)
  return cps.length <= maxCodepoints ? text : `${cps.slice(0, maxCodepoints).join("")}\n…[clipped]`
}
function groupIntoCompactionExchanges<TMessage extends CompactionMessageLike>(
  history: ReadonlyArray<TMessage>
): ReadonlyArray<ReadonlyArray<TMessage>> {
  const exchanges: Array<Array<TMessage>> = []
  let current: Array<TMessage> = []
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
  exchange: ReadonlyArray<CompactionMessageLike>,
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
            : `\nTools: ${msg.toolCalls.map((c) => `${c.name}(${clipCodepoints(c.arguments, 160)})`).join(", ")}`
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
  if (level === TRANSCRIPT_LEVEL_USER_ONLY && parts.length > 0)
    parts.push("[assistant and tool output omitted]")
  return parts.join("\n\n")
}
export interface ProgressiveCompactionTranscript {
  readonly text: string
  readonly levels: ReadonlyArray<CompactionTranscriptLevel>
  readonly omittedExchanges: number
}
export function buildProgressiveCompactionTranscript(
  history: ReadonlyArray<CompactionMessageLike>,
  targetTokens: number
): ProgressiveCompactionTranscript | undefined {
  if (targetTokens <= 0) return undefined
  const exchanges = groupIntoCompactionExchanges(history)
  if (exchanges.length === 0) return undefined
  const levels: Array<CompactionTranscriptLevel> = exchanges.map(() => TRANSCRIPT_LEVEL_FULL)
  const renderCurrent = () => {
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
        return {
          text: current.text,
          levels: [...levels],
          omittedExchanges: current.omittedExchanges
        }
      }
    }
  }
  const maxChars = Math.max(64, Math.floor(targetTokens * CONSERVATIVE_CHARS_PER_TOKEN))
  const finalText =
    current.text.length > maxChars ? clipCodepoints(current.text, maxChars) : current.text
  return { text: finalText, levels: [...levels], omittedExchanges: current.omittedExchanges }
}
export function compactConversationHistory<
  TMessage extends CompactionMessageLike = CompactionMessageLike
>(
  endpoint: CompactionEndpointLike,
  history: ReadonlyArray<TMessage>,
  options: {
    readonly focus?: string | undefined
    readonly signal?: AbortSignal | undefined
    readonly fetchImpl?: typeof fetch | undefined
    readonly retry?: unknown
    readonly reasoningEffort?: string | undefined
    readonly transcriptPath?: string | undefined
    readonly transcriptLineRange?:
      | { readonly startLine: number; readonly endLine: number }
      | undefined
    readonly activeWorktree?: string | undefined
    readonly activeBranch?: string | undefined
    readonly openTasks?: ReadonlyArray<string> | undefined
    readonly breaker?: CompactionCircuitBreaker | undefined
    readonly bindings?: CompactionRuntimeBindings | undefined
  } = {}
): Effect.Effect<CompactionResult<TMessage>> {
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
    const standingRejectionsBlock = formatStandingUserRejectionsBlock(
      extractStandingUserRejections(history)
    )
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
    const systemPrompt = `You condense coding-agent conversation transcripts into crisp, high-signal continuation summaries. Preserve exact file paths, symbol names, edits made, commands run, test results, standing user rejections/constraints, and remaining open tasks. Never invent facts.\n\n${EPISTEMIC_STANCE_RULE}`
    const userInstructionPrefix = `Summarize the following conversation for seamless continuation in under 350 words using concise bullet sections (Goal, Files & Changes, Decisions & Facts, Open Next Steps). Follow the Epistemic Stance Rule (\`[VERIFIED]\`, \`[INFERRED]\`, \`[UNVERIFIED] UNVERIFIED:\`).${focusLine}${anchorPromptSection}\n\n`
    const promptOverheadTokens = estimateConservativeTokensFromChars(
      systemPrompt.length + userInstructionPrefix.length + 64
    )
    const streamSummaryTurn = (options.bindings ?? EMPTY_COMPACTION_RUNTIME_BINDINGS)
      .streamSummaryTurn
    const runSummaryStream = (transcriptText: string, reasoningEffortOverride?: string) =>
      Effect.gen(function* () {
        if (!streamSummaryTurn)
          return yield* Effect.fail({ message: "No summary stream binding registered" })
        const out = yield* streamSummaryTurn(
          endpoint,
          [
            { role: "system", content: systemPrompt },
            { role: "user", content: `${userInstructionPrefix}${transcriptText}` }
          ],
          {
            reasoningEffort: reasoningEffortOverride ?? options.reasoningEffort,
            signal: options.signal,
            fetchImpl: options.fetchImpl,
            retry: options.retry
          }
        )
        const stripped = stripThinkBlocksFromCompactionOutput(out.rawDoneText)
        const exhaustedInReasoning =
          stripped.visibleText.length === 0 &&
          (out.sawReasoningChars > 0 ||
            stripped.hadThinkContent ||
            stripped.hadUnclosedThink ||
            out.truncated ||
            out.finishReason === "length")
        return { visibleText: stripped.visibleText, exhaustedInReasoning }
      }).pipe(Effect.result)
    let modelSummary = ""
    let shrinkAttempts = 0
    let usedNoReasoningFallback = false
    const circuitBreakerOpen = options.breaker?.isOpen() === true
    if (!circuitBreakerOpen && streamSummaryTurn) {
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
        let baselineTokens =
          promptOverheadTokens + estimateConservativeTokensFromChars(initialTranscript.length)
        const parsedLimit = parseExplicitContextLimitFromError(firstAttempt.failure.message)
        if (parsedLimit !== undefined) baselineTokens = Math.min(baselineTokens, parsedLimit)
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
          )
            continue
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
          if (!isContextOverflowError(retryOutcome.failure)) break
          const retryLimit = parseExplicitContextLimitFromError(retryOutcome.failure.message)
          if (retryLimit !== undefined) baselineTokens = Math.min(baselineTokens, retryLimit)
        }
      }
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
      if (modelSummary.length > 0) options.breaker?.recordSuccess()
      else options.breaker?.recordFailure()
    }
    const usedModel = modelSummary.length > 0
    const baseSummary = usedModel
      ? modelSummary
      : buildExtractiveFallbackSummary(history, options.focus)
    const summaryExtras: Array<string> = [baseSummary]
    if (recentStateAnchor.length > 0 && !baseSummary.includes(RECENT_STATE_ANCHOR_OPEN_TAG))
      summaryExtras.push(recentStateAnchor)
    if (transcriptFooter.length > 0 && !baseSummary.includes(transcriptFooter))
      summaryExtras.push(transcriptFooter)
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
    const compactedMessages: ReadonlyArray<TMessage> = [
      {
        role: "user",
        content: `<compacted_context>\n${summary}\n</compacted_context>`
      } as TMessage,
      {
        role: "assistant",
        content: "Context compacted. Continuing with the preserved state above."
      } as TMessage,
      ...(standingRejectionsBlock.length > 0
        ? [{ role: "user", content: standingRejectionsBlock } as TMessage]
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
