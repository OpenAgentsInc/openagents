import crypto from "node:crypto"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import {
  NEMOTRON_3_5_DECISION_8B_BF16_MODEL_ID,
  isScoreAnswer,
  requestSystemOneDecision,
  type DecisionEndpoint,
  type SystemOneQuestion
} from "../../providers/systemOneDecision.ts"
import {
  buildRecentStateAnchor,
  extractStandingUserRejections,
  formatStandingUserRejectionsBlock,
  isCompactionImmuneMessage,
  repairToolPairInvariants,
  snapCompactionCutIndex
} from "./boundaries.ts"
import { hasTrimmableHistoricalToolOutputs, planProgressiveShakeCompaction } from "./shake.ts"
import {
  groupAtomicMessages,
  pickStringArg,
  safeParseJsonObject,
  sanitizeToolOutputForCompaction,
  stripImagesOutsideActiveWindow,
  stripReasoningFromMessage,
  summarizeBashResultOneLine,
  truncateHeadTail
} from "./sharedHelpers.ts"
import { compactConversationHistory } from "./summarize.ts"
import {
  CONTEXT_NOTES_OPEN_TAG,
  MAX_STANDING_USER_REJECTIONS_TOKENS,
  MID_TURN_LEDGER_OPEN_TAG,
  STANDING_USER_REJECTIONS_OPEN_TAG,
  estimateHistoryChars,
  estimateHistoryTokens,
  resolveModelContextWindowTokens,
  type CompactionDecisionReceipt,
  type CompactionDecisionSettingsLike,
  type CompactionDecisionStoreLike,
  type CompactionEndpointLike,
  type CompactionMessageLike,
  type CompactionRuntimeBindings,
  type DecisionCompactionResult,
  type ScoredHistoryChunk
} from "./types.ts"
const DEFAULT_DECISION_SETTINGS: CompactionDecisionSettingsLike = {
  enabled: true,
  timeoutMs: 2_500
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
  if (systemContent.length <= maxChars) return { content: systemContent, trimmed: false }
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
      return {
        content: candidate.length <= maxChars ? candidate : truncateHeadTail(candidate, maxChars),
        trimmed: true
      }
    }
  }
  return { content: truncateHeadTail(systemContent, maxChars), trimmed: true }
}
export interface OverflowRecoveryResult<
  TMessage extends CompactionMessageLike = CompactionMessageLike
> {
  readonly compactedMessages: ReadonlyArray<TMessage>
  readonly systemContent: string
  readonly trimmedSystem: boolean
  readonly summary: string
  readonly beforeTokens: number
  readonly afterTokens: number
}
export function compactForOverflowRecovery<
  TMessage extends CompactionMessageLike = CompactionMessageLike
>(
  nonSystem: ReadonlyArray<TMessage>,
  options: {
    readonly systemContent: string
    readonly userPrompt?: string | undefined
    readonly attempt: number
  }
): OverflowRecoveryResult<TMessage> {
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
  const digestLines: Array<string> = []
  const activeAsk = (options.userPrompt ?? "").trim()
  if (activeAsk.length > 0)
    digestLines.push(`Active user request: ${truncateHeadTail(activeAsk, maxUserChars)}`)
  const commandsRunLedger: Array<string> = []
  const toolHistory: Array<string> = []
  for (const grp of headGroups) {
    const head = grp[0]
    if (head && head.role === "assistant" && head.toolCalls && head.toolCalls.length > 0) {
      const toolOutById = new Map<string, TMessage>()
      for (const m of grp.slice(1))
        if (m.role === "tool" && m.toolCallId) toolOutById.set(m.toolCallId, m)
      for (const call of head.toolCalls) {
        const out = toolOutById.get(call.id)?.content ?? ""
        if (call.name === "bash") {
          const cmd = pickStringArg(safeParseJsonObject(call.arguments), "command")
            .replace(/\s+/g, " ")
            .slice(0, 72)
          if (cmd.length > 0) {
            const { exitTag, oneLine } = summarizeBashResultOneLine(out)
            commandsRunLedger.push(
              oneLine.length > 0
                ? `\`${cmd}\` -> ${exitTag}: ${oneLine}`
                : `\`${cmd}\` -> ${exitTag}`
            )
            continue
          }
        }
        const firstLine =
          out
            .split(/\r?\n/)
            .map((l) => l.trim())
            .find((l) => l.length > 0) ?? ""
        const argsPreview = call.arguments.replace(/\s+/g, " ").slice(0, 80)
        toolHistory.push(
          firstLine.length > 0
            ? `${call.name}(${argsPreview}) -> ${firstLine.slice(0, 90)}`
            : `${call.name}(${argsPreview})`
        )
      }
      continue
    }
    for (const msg of grp) {
      if (
        msg.content.includes(MID_TURN_LEDGER_OPEN_TAG) ||
        msg.content.includes("<compacted_context>")
      ) {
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
          if (inCmds && !line.startsWith("- ") && line.length > 0) inCmds = false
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
      "Commands run (already executed in this workspace — use recorded results instead of re-running identical commands):",
      ...commandsRunLedger.slice(-12).map((i) => `- ${i}`)
    )
  }
  if (toolHistory.length > 0)
    digestLines.push("Earlier tool steps:", ...toolHistory.slice(-10).map((i) => `- ${i}`))
  const digestBody = truncateHeadTail(digestLines.join("\n"), maxDigestChars)
  const sanitizedTail: Array<TMessage> = stripImagesOutsideActiveWindow(tailGroup, {
    maxRecentMessages: 0,
    maxActiveImages: 0,
    reason: "compacted"
  }).map((m) => {
    const clean = stripReasoningFromMessage(m)
    if (clean.role === "tool")
      return { ...clean, content: truncateHeadTail(clean.content, maxToolChars) } as TMessage
    if (clean.role === "user")
      return { ...clean, content: truncateHeadTail(clean.content, maxUserChars) } as TMessage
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
      } as TMessage
    }
    return clean
  })
  const candidateMessages: Array<TMessage> = []
  if (digestBody.trim().length > 0) {
    candidateMessages.push({
      role: "user",
      content: `<compacted_context>\nContext compacted after server max_ctx/context limit (attempt ${attempt}). Continue seamlessly from the latest state below:\n${digestBody}\n</compacted_context>`
    } as TMessage)
  }
  const standingRejections = extractStandingUserRejections(nonSystem)
  if (standingRejections.length > 0) {
    const rejBlock = formatStandingUserRejectionsBlock(standingRejections, {
      maxTokens: attempt >= 3 ? 120 : attempt === 2 ? 280 : MAX_STANDING_USER_REJECTIONS_TOKENS
    })
    if (rejBlock.length > 0) candidateMessages.push({ role: "user", content: rejBlock } as TMessage)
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
    } as TMessage)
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
          } as TMessage)
        }
      }
    }
  }
  const tailChars = estimateHistoryChars(sanitizedTail)
  if (attempt >= 3 && (sanitizedTail.length > 1 || tailChars > maxDigestChars + maxUserChars)) {
    const tailNotes: Array<string> = []
    for (const msg of sanitizedTail) {
      if (msg.role === "assistant" && msg.toolCalls && msg.toolCalls.length > 0) {
        for (const call of msg.toolCalls.slice(-4)) {
          tailNotes.push(
            `- called ${call.name}(${call.arguments.replace(/\s+/g, " ").slice(0, 80)})`
          )
        }
      } else if (msg.role === "tool") {
        const snippet = msg.content.replace(/\s+/g, " ").trim().slice(0, maxToolChars)
        if (snippet.length > 0) tailNotes.push(`- ${msg.toolName ?? "tool"} result: ${snippet}`)
      } else if (msg.content.trim().length > 0) {
        tailNotes.push(
          `- [${msg.role}] ${msg.content.replace(/\s+/g, " ").trim().slice(0, maxUserChars)}`
        )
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
      } as TMessage
    } else {
      candidateMessages.push({
        role: "user",
        content: `<compacted_context>\nContext compacted after server max_ctx/context limit (attempt ${attempt}).\n${collapsedTailText}\n</compacted_context>`
      } as TMessage)
    }
  } else if (
    sanitizedTail.length === 1 &&
    sanitizedTail[0]!.role === "user" &&
    candidateMessages.length > 0
  ) {
    candidateMessages[0] = {
      role: "user",
      content: `${candidateMessages[0]!.content}\n\n${sanitizedTail[0]!.content}`
    } as TMessage
  } else {
    candidateMessages.push(...sanitizedTail)
  }
  const repaired = repairToolPairInvariants(candidateMessages)
  let nextSystemContent = options.systemContent
  let trimmedSystem = false
  const nonSysBefore = estimateHistoryTokens(nonSystem)
  const nonSysAfter = estimateHistoryTokens(repaired)
  if (attempt >= 2 || nonSysAfter >= Math.floor(nonSysBefore * 0.8)) {
    const sysBudgetChars = attempt >= 4 ? 900 : attempt === 3 ? 1_400 : 3_600
    const sysTrim = trimSystemPromptForOverflow(options.systemContent, sysBudgetChars)
    nextSystemContent = sysTrim.content
    trimmedSystem = sysTrim.trimmed
  }
  const afterTokens = estimateHistoryTokens(repaired) + Math.ceil(nextSystemContent.length / 4)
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
function scoreToAction(score: number): ScoredHistoryChunk["action"] {
  if (score >= 2.5) return "keep_verbatim"
  if (score >= 1.5) return "key_facts"
  if (score >= 0.75) return "one_line"
  return "omit"
}
export function compactConversationWithDecision<
  TMessage extends CompactionMessageLike = CompactionMessageLike
>(
  endpoint: CompactionEndpointLike,
  decisionEndpoint: DecisionEndpoint | undefined,
  history: ReadonlyArray<TMessage>,
  options: {
    readonly focus?: string | undefined
    readonly keepRecentCount?: number | undefined
    readonly decisionSettings?: CompactionDecisionSettingsLike | undefined
    readonly store?: CompactionDecisionStoreLike | undefined
    readonly signal?: AbortSignal | undefined
    readonly fetchImpl?: typeof fetch | undefined
    readonly retry?: unknown
    readonly bindings?: CompactionRuntimeBindings | undefined
  } = {}
): Effect.Effect<DecisionCompactionResult<TMessage>> {
  return Effect.gen(function* () {
    const beforeMessages = history.length
    const beforeTokens = estimateHistoryTokens(history)
    const keepRecentCount = Math.max(0, options.keepRecentCount ?? 2)
    const settings = options.decisionSettings ?? DEFAULT_DECISION_SETTINGS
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
    const splitIdx = snapCompactionCutIndex(
      history,
      Math.max(0, history.length - keepRecentCount),
      { direction: "backward" }
    )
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
      [...history]
        .reverse()
        .find((m) => m.role === "user")
        ?.content.slice(0, 400) ||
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
    const chunks: Array<ScoredHistoryChunk<TMessage>> = []
    const retainedMessages: Array<TMessage> = []
    const condensedLines: Array<string> = []
    const computeChunkMeta = (index: number, msg: TMessage): ScoredHistoryChunk<TMessage> => {
      const immune = isCompactionImmuneMessage(msg)
      let score = rawScores.get(index)
      if (score === undefined) {
        if (immune) score = 3
        else {
          const low = msg.content.toLowerCase()
          const hits = focusWords.filter((w) => low.includes(w)).length
          score = hits >= 2 ? 2.6 : hits === 1 ? 1.8 : msg.role === "user" ? 1.2 : 0.4
        }
      }
      const effectiveScore = immune ? 3 : score
      return {
        index,
        message: msg,
        score: effectiveScore,
        action: immune ? "keep_verbatim" : scoreToAction(effectiveScore),
        immune
      }
    }
    let idx = 0
    while (idx < older.length) {
      const msg = older[idx]!
      if (msg.role === "assistant" && msg.toolCalls && msg.toolCalls.length > 0) {
        const group: Array<{ readonly index: number; readonly msg: TMessage }> = [
          { index: idx, msg }
        ]
        let j = idx + 1
        while (j < older.length && older[j]!.role === "tool") {
          group.push({ index: j, msg: older[j]! })
          j += 1
        }
        const metas = group.map((g) => computeChunkMeta(g.index, g.msg))
        if (metas.some((m) => m.immune || m.action === "keep_verbatim")) {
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
            const sliceLen = m.action === "key_facts" ? 260 : m.action === "one_line" ? 100 : 0
            if (sliceLen > 0) {
              condensedLines.push(
                `- [${m.message.role}${m.message.toolName ? `:${m.message.toolName}` : ""}] ${rawText.replace(/\s+/g, " ").slice(0, sliceLen)}`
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
            `- [tool${msg.toolName ? `:${msg.toolName}` : ""}] ${sanitizeToolOutputForCompaction(msg.content).replace(/\s+/g, " ").slice(0, 200)}`
          )
        }
      } else if (meta.action === "keep_verbatim") {
        retainedMessages.push(msg)
      } else if (meta.action === "key_facts" || meta.action === "one_line") {
        condensedLines.push(
          `- [${msg.role}] ${msg.content.replace(/\s+/g, " ").slice(0, meta.action === "key_facts" ? 260 : 100)}`
        )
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
    const rawCompacted: Array<TMessage> = []
    const decisionAnchor = buildRecentStateAnchor(history)
    if (condensedLines.length > 0) {
      const anchorSuffix = decisionAnchor.length > 0 ? `\n\n${decisionAnchor}` : ""
      rawCompacted.push({
        role: "user",
        content: `<compacted_context>\nFocus: ${activeQuery}\n${condensedLines.slice(-48).join("\n")}${anchorSuffix}\n</compacted_context>`
      } as TMessage)
    }
    const standingRejectionsBlock = formatStandingUserRejectionsBlock(
      extractStandingUserRejections(history)
    )
    const filteredRetained = retainedMessages.filter(
      (m) => !m.content.includes(STANDING_USER_REJECTIONS_OPEN_TAG)
    )
    const filteredRecent = recent.filter(
      (m) => !m.content.includes(STANDING_USER_REJECTIONS_OPEN_TAG)
    )
    if (standingRejectionsBlock.length > 0)
      rawCompacted.push({ role: "user", content: standingRejectionsBlock } as TMessage)
    rawCompacted.push(
      ...stripImagesOutsideActiveWindow(filteredRetained, {
        maxRecentMessages: 0,
        maxActiveImages: 0,
        reason: "compacted"
      }),
      ...filteredRecent
    )
    const compactedMessages = repairToolPairInvariants(rawCompacted)
    if (compactedMessages.length === 0) {
      const base = yield* compactConversationHistory(endpoint, history, {
        focus: options.focus,
        signal: options.signal,
        fetchImpl: options.fetchImpl,
        retry: options.retry,
        bindings: options.bindings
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
      const shaken = planProgressiveShakeCompaction(history, {
        targetTokens: Math.min(
          Math.floor(0.45 * targetWindow),
          Math.max(256, Math.floor(0.55 * beforeTokens))
        ),
        keepRecentRounds: Math.max(1, keepRecentCount),
        protectActiveUserPrompt: true,
        activeUserPrompt: options.focus,
        bindings: options.bindings
      })
      if (shaken.compacted && shaken.compactedMessages.length > 0) {
        const shakenAfterTokens = estimateHistoryTokens(shaken.compactedMessages)
        if (shakenAfterTokens < afterTokens) {
          const receipt: CompactionDecisionReceipt = {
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
            summary: `Deterministic shake compaction (meta-attention saved ${savedTokens} tok < 15% floor): ${beforeTokens} → ${shakenAfterTokens} tok (stage ${shaken.stageReached}).`,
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
    const receipt: CompactionDecisionReceipt = {
      id: `dec_${crypto.randomBytes(4).toString("hex")}`,
      kind: "compaction",
      model: usedDecisionModel,
      layout: "state_sees_no_questions",
      latencyMs,
      fallback,
      verdict: `verbatim=${verbatimCount},condensed=${condensedLines.length},omitted=${omittedCount}`,
      probabilities: Object.fromEntries(
        chunks.slice(0, 16).map((c) => [`chunk_${c.index}`, c.score])
      ),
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
