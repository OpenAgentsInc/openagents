import { compactMidTurnMessages } from "./midTurn.ts"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import { repairToolPairInvariants } from "./boundaries.ts"
import {
  applyManualCompaction,
  buildPostCompactionMessages,
  defaultResolveSpillDir,
  pruneEvictedInspectionDedupeState,
  stripStaleContextNotesMessages,
  type CompactionHostState,
  type CompactionStepResult,
  type CompactionTriggerLike,
  type RoundCompactionPlan,
  type SpeculativeCutoverOutcome,
  type TurnCompactionMutableState
} from "./coordinatorHost.ts"
import {
  compactConversationWithDecision,
  compactForOverflowRecovery
} from "./overflowAndDecision.ts"
import { hasTrimmableHistoricalToolOutputs, planProgressiveShakeCompaction } from "./shake.ts"
import { formatMidTurnCompactionNoticeSummary } from "./sharedHelpers.ts"
import {
  SMOLSCAN_AUTO_MIN_TURNS,
  partitionHistoryIntoSmolscanCells,
  runSmolscanCompaction
} from "./smolscan.ts"
import { CACHE_TTL_1H_MS, computeCompactionPrefixDigest } from "./speculative.ts"
import { compactConversationHistory } from "./summarize.ts"
import {
  AUTO_COMPACT_MAX_CONSECUTIVE_FAILURES,
  AUTO_COMPACT_RAPID_REFILL_LIMIT,
  AUTO_COMPACT_THRESHOLD_RATIO,
  CLOUD_MID_TURN_EMERGENCY_HIGH_WATER_RATIO,
  EMPTY_COMPACTION_RUNTIME_BINDINGS,
  MID_TURN_COMPACT_COOLDOWN_ROUNDS,
  MID_TURN_COMPACT_HIGH_WATER_RATIO,
  MID_TURN_COMPACT_KEEP_RECENT_ROUNDS,
  estimateConservativeTokensFromChars,
  estimateHistoryChars,
  estimateHistoryTokens,
  estimateTurnPromptTokensConservative,
  isLocalSmallContextEndpoint,
  isSingleSlotLocalEndpointLike,
  resolveMidTurnContextBudgetTokens,
  resolveModelContextWindowTokens,
  type CompactionEndpointLike,
  type CompactionMessageLike,
  type DecisionCompactionResult
} from "./types.ts"
export * from "./coordinatorHost.ts"
function splitLeadingSystem<TMessage extends CompactionMessageLike>(
  messages: ReadonlyArray<TMessage>
): { readonly systemMsg: TMessage | undefined; readonly nonSystem: ReadonlyArray<TMessage> } {
  return messages.length > 0 && messages[0]?.role === "system"
    ? { systemMsg: messages[0], nonSystem: messages.slice(1) }
    : { systemMsg: undefined, nonSystem: messages }
}
function commitCompactedTurnMessages<TMessage extends CompactionMessageLike>(
  host: CompactionHostState<TMessage>,
  turn: TurnCompactionMutableState<TMessage>,
  input: {
    readonly systemMsg: TMessage | undefined
    readonly nextMessages: ReadonlyArray<TMessage>
    readonly beforeMessages: number
    readonly beforeTokens: number
    readonly afterTokens: number
    readonly summary: string
    readonly hookKind: "auto_compact" | "reactive_compact"
    readonly transcriptTrigger: CompactionTriggerLike
    readonly trackRapidCompaction: boolean
    readonly clearSpeculative: boolean
    readonly updateLastCompactedTurn: boolean
    readonly preserveInspectionDedupe?: boolean | undefined
  }
): Effect.Effect<void> {
  return Effect.gen(function* () {
    turn.turnMessages.length = 0
    if (input.systemMsg) turn.turnMessages.push(input.systemMsg)
    turn.turnMessages.push(...input.nextMessages)
    host.setHistory([...input.nextMessages])
    host.microCompactState.clear()
    turn.newHistoryEntries.length = 0
    turn.resetUsageCounters()
    host.resetObservedContext()
    host.resetSkillCatalogOnCompaction?.()
    if (input.preserveInspectionDedupe) pruneEvictedInspectionDedupeState(input.nextMessages, turn)
    else {
      turn.executedCalls.clear()
      turn.repeatedToolCalls?.clear()
      turn.zeroMatchQueries.clear()
      turn.exhaustiveUnfilteredGreps.clear()
    }
    host.setConsecutiveCompactionFailures(0)
    if (input.clearSpeculative) host.speculativeCompaction.clearSession(host.workspaceSessionId)
    if (input.trackRapidCompaction) {
      const turns = host.getTurns()
      host.setRapidCompactionCount(
        turns - host.getLastCompactedAtTurn() <= 1 ? host.getRapidCompactionCount() + 1 : 1
      )
    }
    if (input.updateLastCompactedTurn) host.setLastCompactedAtTurn(host.getTurns())
    if (host.getContextNotesStore?.()?.hasDurableFacts())
      host.getContextNotesStore?.()?.persistIfChanged()
    host.getTranscript()?.recordCompaction?.({
      beforeMessages: input.beforeMessages,
      afterMessages: input.nextMessages.length,
      beforeTokens: input.beforeTokens,
      afterTokens: input.afterTokens,
      summary: input.summary,
      trigger: input.transcriptTrigger,
      afterTurn: host.getTurns()
    })
    yield* host.hooks.emitPostCompact(
      {
        turnId: turn.turnId,
        kind: input.hookKind,
        beforeMessages: input.beforeMessages,
        afterMessages: input.nextMessages.length,
        beforeTokens: input.beforeTokens,
        afterTokens: input.afterTokens,
        summary: input.summary
      },
      { endpoint: turn.activeTurnEndpoint, fetchImpl: turn.fetchImpl, signal: turn.signal }
    )
  })
}
export function runTurnCompaction<TMessage extends CompactionMessageLike = any>(
  host: CompactionHostState<TMessage>,
  turn: TurnCompactionMutableState<TMessage>,
  kind: "auto_compact" | "reactive_compact",
  aggressive: boolean,
  overflowAttempt = 1
): Effect.Effect<CompactionStepResult> {
  return Effect.gen(function* () {
    const { systemMsg, nonSystem } = splitLeadingSystem(turn.turnMessages)
    if ((kind === "auto_compact" && nonSystem.length <= 1) || nonSystem.length === 0) {
      host.setConsecutiveCompactionFailures(host.getConsecutiveCompactionFailures() + 1)
      return { compacted: false }
    }
    const preCompactBeforeTokens = estimateHistoryTokens(nonSystem)
    const preCompactHook = yield* host.hooks.emitPreCompact(
      {
        turnId: turn.turnId,
        kind,
        beforeMessages: nonSystem.length,
        beforeTokens: preCompactBeforeTokens,
        focus: turn.userPrompt.slice(0, 400)
      },
      { endpoint: turn.activeTurnEndpoint, fetchImpl: turn.fetchImpl, signal: turn.signal }
    )
    if (preCompactHook.composed.decision === "deny" || !preCompactHook.composed.continue)
      return { compacted: false }
    const compactFocus = preCompactHook.composed.additionalContext
      ? `${turn.userPrompt.slice(0, 400)}\n\n${preCompactHook.composed.additionalContext}`
      : turn.userPrompt.slice(0, 400)
    const bindings = host.bindings ?? EMPTY_COMPACTION_RUNTIME_BINDINGS
    if (kind === "reactive_compact") {
      const recovered = compactForOverflowRecovery(nonSystem, {
        systemContent: systemMsg?.content ?? "",
        userPrompt: turn.userPrompt,
        attempt: overflowAttempt
      })
      if (recovered.afterTokens >= recovered.beforeTokens && !recovered.trimmedSystem) {
        host.setConsecutiveCompactionFailures(host.getConsecutiveCompactionFailures() + 1)
        return { compacted: false }
      }
      const nextSystemMsg: TMessage | undefined = recovered.trimmedSystem
        ? recovered.systemContent.trim().length > 0
          ? ({ role: "system", content: recovered.systemContent } as TMessage)
          : undefined
        : systemMsg
      const baseReactive = stripStaleContextNotesMessages(host, recovered.compactedMessages)
      const restoredReactive = buildPostCompactionMessages(host, "reactive", baseReactive, {
        overflowAttempt
      })
      const reactiveWithRestoration: ReadonlyArray<TMessage> =
        restoredReactive.length > 0 &&
        (estimateHistoryTokens([...baseReactive, ...restoredReactive]) < recovered.beforeTokens ||
          recovered.trimmedSystem)
          ? [...baseReactive, ...restoredReactive]
          : baseReactive
      const reactiveAfterTokens = estimateHistoryTokens(reactiveWithRestoration)
      yield* commitCompactedTurnMessages(host, turn, {
        systemMsg: nextSystemMsg,
        nextMessages: reactiveWithRestoration,
        beforeMessages: nonSystem.length,
        beforeTokens: recovered.beforeTokens,
        afterTokens: reactiveAfterTokens,
        summary: recovered.summary,
        hookKind: kind,
        transcriptTrigger: "reactive",
        trackRapidCompaction: false,
        clearSpeculative: true,
        updateLastCompactedTurn: true,
        preserveInspectionDedupe: true
      })
      return {
        compacted: true,
        notice: bindings.makeSystemOneNotice?.({
          component: "reactive_compact",
          summary: `Recovered context overflow: ${nonSystem.length} → ${reactiveWithRestoration.length} msgs (~${recovered.beforeTokens} → ~${reactiveAfterTokens} tok${recovered.trimmedSystem ? ", trimmed workspace instructions" : ""})`,
          latencyMs: 0,
          fallback: false
        })
      }
    }
    const beforeTokens = preCompactBeforeTokens
    const cloudAuth = host.getCloudAuth()
    const canAutoSmolscan =
      beforeTokens >= 40_000 &&
      bindings.canUseCloudSmolscan?.({ mode: host.getMode?.(), cloudAuth }) === true &&
      partitionHistoryIntoSmolscanCells(nonSystem, { seed: 1 }).userTurnCount >=
        SMOLSCAN_AUTO_MIN_TURNS
    let smolscanAutoOpt: Option.Option<DecisionCompactionResult<TMessage>> = Option.none()
    if (canAutoSmolscan) {
      const configuredWindow =
        host.contextWindowTokensOverride ?? resolveModelContextWindowTokens(turn.activeTurnEndpoint)
      const learnedWindow = host.getLearnedContextWindowTokens()
      const effectiveWindow =
        learnedWindow !== undefined ? Math.min(configuredWindow, learnedWindow) : configuredWindow
      const spillResolver = bindings.resolveSpillDir ?? defaultResolveSpillDir
      smolscanAutoOpt = yield* runSmolscanCompaction(nonSystem, {
        focus: compactFocus,
        contextWindowTokens: effectiveWindow,
        cwd: host.getCwd(),
        transcriptPath: host.getTranscript()?.filePath,
        spillDir: spillResolver(host.workspaceSessionId),
        mode: host.getMode?.(),
        cloudAuth,
        localEndpoint: turn.activeTurnEndpoint,
        fetchImpl: turn.fetchImpl,
        signal: turn.signal,
        bindings
      }).pipe(Effect.option)
    }
    const resultOpt =
      Option.isSome(smolscanAutoOpt) && smolscanAutoOpt.value.afterTokens < beforeTokens
        ? smolscanAutoOpt
        : yield* compactConversationWithDecision(
            turn.activeTurnEndpoint,
            turn.activeDecisionEndpoint,
            nonSystem,
            {
              focus: compactFocus,
              keepRecentCount: aggressive ? 1 : 2,
              decisionSettings: host.decisionSettings,
              store: host.decisionStore,
              signal: turn.signal,
              fetchImpl: turn.fetchImpl,
              bindings
            }
          ).pipe(Effect.option)
    let nextMessages: Array<TMessage> | undefined
    let summaryText = ""
    let afterTokens = beforeTokens
    if (Option.isSome(resultOpt) && resultOpt.value.afterTokens < beforeTokens) {
      nextMessages = [...resultOpt.value.compactedMessages]
      summaryText = resultOpt.value.summary
      afterTokens = resultOpt.value.afterTokens
    } else {
      const baseOpt = yield* compactConversationHistory(turn.activeTurnEndpoint, nonSystem, {
        focus: turn.userPrompt.slice(0, 400),
        signal: turn.signal,
        fetchImpl: turn.fetchImpl,
        bindings
      }).pipe(Effect.option)
      if (Option.isSome(baseOpt) && baseOpt.value.afterTokens < beforeTokens) {
        nextMessages = repairToolPairInvariants(baseOpt.value.compactedMessages)
        summaryText = baseOpt.value.summary
        afterTokens = estimateHistoryTokens(nextMessages)
      } else if (aggressive && nonSystem.length > 1) {
        const tail = repairToolPairInvariants(nonSystem.slice(-1))
        const headDigest = nonSystem
          .slice(0, -1)
          .map((m) => `- [${m.role}] ${m.content.replace(/\s+/g, " ").slice(0, 120)}`)
          .slice(-12)
          .join("\n")
        const fallbackCompacted: Array<TMessage> = [
          {
            role: "user",
            content: `<compacted_context>\nEmergency overflow compaction:\n${headDigest}\n</compacted_context>`
          } as TMessage,
          ...tail
        ]
        const fallbackTokens = estimateHistoryTokens(fallbackCompacted)
        if (fallbackTokens < beforeTokens) {
          nextMessages = fallbackCompacted
          summaryText = "Emergency overflow compaction (trimmed older turns)."
          afterTokens = fallbackTokens
        }
      }
    }
    if (!nextMessages || afterTokens >= beforeTokens) {
      host.setConsecutiveCompactionFailures(host.getConsecutiveCompactionFailures() + 1)
      return { compacted: false }
    }
    const minAutoSavings = Math.min(
      Math.floor(0.5 * beforeTokens),
      Math.max(2_000, Math.floor(0.15 * beforeTokens))
    )
    if (
      beforeTokens - afterTokens < minAutoSavings &&
      hasTrimmableHistoricalToolOutputs(nonSystem)
    ) {
      const configuredWin =
        host.contextWindowTokensOverride ?? resolveModelContextWindowTokens(turn.activeTurnEndpoint)
      const learnedWin = host.getLearnedContextWindowTokens()
      const effWin = learnedWin !== undefined ? Math.min(configuredWin, learnedWin) : configuredWin
      const shaken = planProgressiveShakeCompaction(
        systemMsg ? [systemMsg, ...nonSystem] : nonSystem,
        {
          targetTokens: Math.min(Math.floor(0.45 * effWin), Math.floor(0.55 * beforeTokens)),
          keepRecentRounds: aggressive ? 1 : 2,
          protectActiveUserPrompt: true,
          activeUserPrompt: turn.userPrompt,
          contextNotesBlock: host.getContextNotesStore?.()?.formatBlock(),
          activeWorktree: host.getActiveWorktreePath?.(),
          bindings
        }
      )
      if (shaken.compacted && shaken.compactedMessages.length > 0) {
        const shakenHistTokens = estimateHistoryTokens(shaken.compactedMessages)
        if (shakenHistTokens < afterTokens) {
          nextMessages = [...shaken.compactedMessages]
          afterTokens = shakenHistTokens
          summaryText = `Deterministic shake auto-compaction: ~${beforeTokens} → ~${shakenHistTokens} tok.`
        }
      }
    }
    nextMessages = stripStaleContextNotesMessages(host, nextMessages)
    const restoredAuto = buildPostCompactionMessages(host, "auto", nextMessages)
    if (restoredAuto.length > 0) {
      const withRestored = [...nextMessages, ...restoredAuto]
      const withRestoredTokens = estimateHistoryTokens(withRestored)
      if (withRestoredTokens < beforeTokens) {
        nextMessages = withRestored
        afterTokens = withRestoredTokens
      } else {
        const lightRestored = buildPostCompactionMessages(host, "reactive", nextMessages, {
          overflowAttempt: 2
        })
        if (
          lightRestored.length > 0 &&
          estimateHistoryTokens([...nextMessages, ...lightRestored]) < beforeTokens
        ) {
          nextMessages = [...nextMessages, ...lightRestored]
          afterTokens = estimateHistoryTokens(nextMessages)
        }
      }
    }
    yield* commitCompactedTurnMessages(host, turn, {
      systemMsg,
      nextMessages,
      beforeMessages: nonSystem.length,
      beforeTokens,
      afterTokens,
      summary: summaryText,
      hookKind: kind,
      transcriptTrigger: "auto",
      trackRapidCompaction: true,
      clearSpeculative: true,
      updateLastCompactedTurn: true
    })
    return {
      compacted: true,
      notice: bindings.makeSystemOneNotice?.({
        component: kind,
        summary: `Auto-compacted context: ${nonSystem.length} → ${nextMessages.length} msgs (~${beforeTokens} → ~${afterTokens} tok)`,
        latencyMs: 0,
        fallback: false
      })
    }
  })
}
export function runMidTurnCompaction<TMessage extends CompactionMessageLike = any>(
  host: CompactionHostState<TMessage>,
  turn: TurnCompactionMutableState<TMessage>,
  input: {
    readonly reportedBeforeTokens: number
    readonly keepRecentRounds: number
    readonly editCountsByFile: Readonly<Record<string, number>>
  }
): Effect.Effect<CompactionStepResult> {
  return Effect.gen(function* () {
    const { systemMsg, nonSystem } = splitLeadingSystem(turn.turnMessages)
    if (nonSystem.length <= 2) return { compacted: false }
    const midTurnContextBudget = resolveMidTurnContextBudgetTokens(turn.activeTurnEndpoint, {
      contextWindowOverride: host.contextWindowTokensOverride,
      learnedContextWindow: host.getLearnedContextWindowTokens(),
      softBudgetOverride: host.midTurnCompactionOptions.softBudgetTokens
    })
    const notesStore = host.getContextNotesStore?.()
    notesStore?.syncTodos(
      host.todoStore
        .list()
        .map((t) => ({ id: t.id, content: t.id ? t.content : t.content, status: t.status }))
    )
    const activeWorktreePath = host.getActiveWorktreePath?.()
    const contextNotesBlock = notesStore?.formatBlock({
      extraFacts: { ...(activeWorktreePath !== undefined ? { activeWorktreePath } : {}) }
    })
    const bindings = host.bindings ?? EMPTY_COMPACTION_RUNTIME_BINDINGS
    const candidate = compactMidTurnMessages(turn.turnMessages, {
      keepRecentRounds: input.keepRecentRounds,
      editCountsByFile: input.editCountsByFile,
      reportedBeforeTokens: input.reportedBeforeTokens,
      activeUserPrompt: turn.userPrompt,
      budgetTokens: midTurnContextBudget,
      targetTokens: Math.floor(0.45 * midTurnContextBudget),
      contextNotesBlock,
      activeWorktree: activeWorktreePath,
      bindings
    })
    if (!candidate.compacted) return { compacted: false }
    const beforeNonSystemCount = nonSystem.length
    const preCompactHook = yield* host.hooks.emitPreCompact(
      {
        turnId: turn.turnId,
        kind: "auto_compact",
        beforeMessages: beforeNonSystemCount,
        beforeTokens: candidate.beforeTokens,
        focus: turn.userPrompt.slice(0, 400)
      },
      { endpoint: turn.activeTurnEndpoint, fetchImpl: turn.fetchImpl, signal: turn.signal }
    )
    if (preCompactHook.composed.decision === "deny" || !preCompactHook.composed.continue)
      return { compacted: false }
    const restoredMidTurn = buildPostCompactionMessages(host, "auto", candidate.compactedMessages, {
      skipFileReads: true
    })
    const nextMidTurnMessages: ReadonlyArray<TMessage> =
      restoredMidTurn.length > 0
        ? [...candidate.compactedMessages, ...restoredMidTurn]
        : candidate.compactedMessages
    const finalAfterTokens =
      restoredMidTurn.length > 0
        ? estimateTurnPromptTokensConservative(
            systemMsg ? [systemMsg, ...nextMidTurnMessages] : nextMidTurnMessages
          )
        : candidate.afterTokens
    const noticeSummary = formatMidTurnCompactionNoticeSummary({
      beforeTokens: candidate.beforeTokens,
      afterTokens: finalAfterTokens,
      archivedToolOutputs: candidate.archivedToolOutputs
    })
    yield* commitCompactedTurnMessages(host, turn, {
      systemMsg,
      nextMessages: nextMidTurnMessages,
      beforeMessages: beforeNonSystemCount,
      beforeTokens: candidate.beforeTokens,
      afterTokens: finalAfterTokens,
      summary: noticeSummary,
      hookKind: "auto_compact",
      transcriptTrigger: "auto",
      trackRapidCompaction: false,
      clearSpeculative: true,
      updateLastCompactedTurn: false,
      preserveInspectionDedupe: true
    })
    return {
      compacted: true,
      notice: bindings.makeSystemOneNotice?.({
        component: "mid_turn_compact",
        summary: noticeSummary,
        latencyMs: 0,
        fallback: false
      })
    }
  })
}
export function runSpeculativeCutover<TMessage extends CompactionMessageLike = any>(
  host: CompactionHostState<TMessage>,
  turn: TurnCompactionMutableState<TMessage>,
  specOutcome: SpeculativeCutoverOutcome<TMessage>
): Effect.Effect<CompactionStepResult> {
  return Effect.gen(function* () {
    const { systemMsg, nonSystem } = splitLeadingSystem(turn.turnMessages)
    if (nonSystem.length === 0) return { compacted: false }
    const preCompactHook = yield* host.hooks.emitPreCompact(
      {
        turnId: turn.turnId,
        kind: "auto_compact",
        beforeMessages: specOutcome.beforeMessages,
        beforeTokens: specOutcome.beforeTokens,
        focus: turn.userPrompt.slice(0, 400)
      },
      { endpoint: turn.activeTurnEndpoint, fetchImpl: turn.fetchImpl, signal: turn.signal }
    )
    if (preCompactHook.composed.decision === "deny" || !preCompactHook.composed.continue)
      return { compacted: false }
    const restoredSpec = buildPostCompactionMessages(host, "auto", specOutcome.messages)
    const nextSpecMessages: ReadonlyArray<TMessage> =
      restoredSpec.length > 0 ? [...specOutcome.messages, ...restoredSpec] : specOutcome.messages
    const afterSpecTokens =
      restoredSpec.length > 0 ? estimateHistoryTokens(nextSpecMessages) : specOutcome.afterTokens
    yield* commitCompactedTurnMessages(host, turn, {
      systemMsg,
      nextMessages: nextSpecMessages,
      beforeMessages: specOutcome.beforeMessages,
      beforeTokens: specOutcome.beforeTokens,
      afterTokens: afterSpecTokens,
      summary: specOutcome.summary,
      hookKind: "auto_compact",
      transcriptTrigger: "auto",
      trackRapidCompaction: true,
      clearSpeculative: false,
      updateLastCompactedTurn: true
    })
    host.speculativeCompaction.recordCompactionCommitted(
      host.workspaceSessionId,
      nextSpecMessages.length,
      afterSpecTokens
    )
    const bindings = host.bindings ?? EMPTY_COMPACTION_RUNTIME_BINDINGS
    return {
      compacted: true,
      notice: bindings.makeSystemOneNotice?.({
        component: "auto_compact",
        summary: `Speculative compaction cutover: ${specOutcome.beforeMessages} → ${nextSpecMessages.length} msgs (~${specOutcome.beforeTokens} → ~${afterSpecTokens} tok, saved ~${Math.round(specOutcome.timeSavedMs)}ms)`,
        latencyMs: specOutcome.cutoverDurationMs,
        fallback: false
      })
    }
  })
}
export function evaluateRoundCompactionPlan<TMessage extends CompactionMessageLike = any>(
  host: CompactionHostState<TMessage>,
  input: {
    readonly round: number
    readonly userPrompt?: string | undefined
    readonly activeTurnEndpoint: CompactionEndpointLike
    readonly turnMessages: ReadonlyArray<TMessage>
    readonly wireToolCount: number
    readonly lastReportedPromptTokens: number | undefined
    readonly charsAtLastUsageReport: number
    readonly lastMidTurnCompactRound: number
    readonly midTurnCompactsThisTurn: number
    readonly autoCompactsThisTurn: number
    readonly fetchImpl?: typeof fetch | undefined
    readonly signal?: AbortSignal | undefined
  }
): RoundCompactionPlan<TMessage> {
  const configuredContextWindow =
    host.contextWindowTokensOverride ?? resolveModelContextWindowTokens(input.activeTurnEndpoint)
  const learnedWindow = host.getLearnedContextWindowTokens()
  const contextWindow =
    learnedWindow !== undefined
      ? Math.min(configuredContextWindow, learnedWindow)
      : configuredContextWindow
  const estimatedToolSchemaTokens = input.wireToolCount * 140
  const estimatedTurnTokens = estimateHistoryTokens(input.turnMessages) + estimatedToolSchemaTokens
  const currentTurnChars = estimateHistoryChars(input.turnMessages)
  const conservativeTurnTokens =
    estimateTurnPromptTokensConservative(input.turnMessages) + estimatedToolSchemaTokens
  const activeMidTurnPromptTokens =
    input.lastReportedPromptTokens !== undefined
      ? input.lastReportedPromptTokens +
        estimateConservativeTokensFromChars(
          Math.max(0, currentTurnChars - input.charsAtLastUsageReport)
        )
      : conservativeTurnTokens
  const midTurnEnabled = host.midTurnCompactionOptions.enabled !== false
  const isLocalMidTurnEndpoint = isLocalSmallContextEndpoint(input.activeTurnEndpoint)
  const baseMidTurnHighWaterRatio =
    host.midTurnCompactionOptions.highWaterRatio ?? MID_TURN_COMPACT_HIGH_WATER_RATIO
  // Preserve cloud KV prefix caches: never trigger low-threshold (65% of 128K) mid-turn
  // shake compaction on large-context cloud models unless an explicit softBudgetTokens
  // override is configured or actual prompt usage reaches emergency window pressure (>= 85%).
  const midTurnHighWaterRatio =
    !isLocalMidTurnEndpoint && host.midTurnCompactionOptions.softBudgetTokens === undefined
      ? Math.max(baseMidTurnHighWaterRatio, CLOUD_MID_TURN_EMERGENCY_HIGH_WATER_RATIO)
      : baseMidTurnHighWaterRatio
  const midTurnCooldownRounds = Math.max(
    1,
    Math.floor(host.midTurnCompactionOptions.cooldownRounds ?? MID_TURN_COMPACT_COOLDOWN_ROUNDS)
  )
  const midTurnContextBudget = resolveMidTurnContextBudgetTokens(input.activeTurnEndpoint, {
    contextWindowOverride: host.contextWindowTokensOverride,
    learnedContextWindow: learnedWindow,
    softBudgetOverride: host.midTurnCompactionOptions.softBudgetTokens
  })
  const defaultKeepRecent =
    midTurnContextBudget <= 36_000
      ? Math.min(MID_TURN_COMPACT_KEEP_RECENT_ROUNDS, 3)
      : MID_TURN_COMPACT_KEEP_RECENT_ROUNDS
  const midTurnKeepRecentRounds = Math.max(
    1,
    Math.floor(host.midTurnCompactionOptions.keepRecentRounds ?? defaultKeepRecent)
  )
  const midTurnCooldownReady = input.round - input.lastMidTurnCompactRound >= midTurnCooldownRounds
  const shouldAttemptMidTurnCompact =
    midTurnEnabled &&
    input.round > 0 &&
    midTurnCooldownReady &&
    input.midTurnCompactsThisTurn < 12 &&
    activeMidTurnPromptTokens >= Math.floor(midTurnContextBudget * midTurnHighWaterRatio) &&
    input.turnMessages.length > 3
  const canProactivelyCompact =
    input.turnMessages.length > 3 &&
    (host.getHistory().length > 0 || input.turnMessages.length > 4) &&
    host.getConsecutiveCompactionFailures() < AUTO_COMPACT_MAX_CONSECUTIVE_FAILURES &&
    host.getRapidCompactionCount() < AUTO_COMPACT_RAPID_REFILL_LIMIT &&
    input.autoCompactsThisTurn < 2
  const autoCompactThreshold = Math.floor(
    contextWindow *
      (host.speculativeCompaction.enabled
        ? host.speculativeCompaction.persistRatio
        : AUTO_COMPACT_THRESHOLD_RATIO)
  )
  const proactivePromptTokens =
    input.lastReportedPromptTokens !== undefined ? activeMidTurnPromptTokens : estimatedTurnTokens
  const midTurnRecentlyCompacted =
    midTurnEnabled && input.midTurnCompactsThisTurn > 0 && !midTurnCooldownReady
  const emergencyContextRatio = contextWindow > 0 ? proactivePromptTokens / contextWindow : 0
  let pendingSpeculativeCutover: SpeculativeCutoverOutcome<TMessage> | undefined
  if (
    !shouldAttemptMidTurnCompact &&
    (!midTurnRecentlyCompacted || emergencyContextRatio >= 0.95) &&
    host.speculativeCompaction.enabled &&
    input.turnMessages.length > 2
  ) {
    const { nonSystem } = splitLeadingSystem(input.turnMessages)
    const specOutcome = host.speculativeCompaction.evaluateStep({
      sessionId: host.workspaceSessionId,
      historyMessages: nonSystem,
      estimatedPromptTokens: proactivePromptTokens,
      contextWindowTokens: contextWindow,
      cwd: host.getCwd(),
      pinnedUserGoal: host.goalStore.getGoal()?.objective ?? input.userPrompt,
      singleSlotLocal: isSingleSlotLocalEndpointLike(input.activeTurnEndpoint),
      foregroundTurnActive: true,
      fileStateCache: host.fileStateCache,
      endpoint: input.activeTurnEndpoint,
      fetchImpl: input.fetchImpl,
      signal: input.signal
    })
    if (
      specOutcome.action === "committed_cutover" &&
      canProactivelyCompact &&
      specOutcome.afterTokens < specOutcome.beforeTokens &&
      nonSystem.length > 0
    ) {
      pendingSpeculativeCutover = specOutcome
    }
  }
  const shouldProactivelyCompact =
    pendingSpeculativeCutover === undefined &&
    canProactivelyCompact &&
    (!midTurnRecentlyCompacted || emergencyContextRatio >= 0.95) &&
    proactivePromptTokens >= autoCompactThreshold
  return {
    estimatedTurnTokens,
    activeMidTurnPromptTokens,
    midTurnKeepRecentRounds,
    shouldAttemptMidTurnCompact,
    shouldProactivelyCompact,
    pendingSpeculativeCutover
  }
}
function resolveEndpointWarmCacheTtlMs(
  endpoint: CompactionEndpointLike,
  configuredDefaultMs: number
): number {
  for (const [key, val] of Object.entries(endpoint.headers ?? {})) {
    const lowerKey = key.toLowerCase()
    const lowerVal = val.toLowerCase()
    if (
      (lowerKey.includes("cache") || lowerKey.includes("beta")) &&
      (lowerVal.includes("1h") ||
        lowerVal.includes("3600") ||
        lowerVal.includes("extended-cache-ttl"))
    ) {
      return CACHE_TTL_1H_MS
    }
  }
  return configuredDefaultMs
}
export function updatePostTurnSpeculativeCompaction<TMessage extends CompactionMessageLike = any>(
  host: CompactionHostState<TMessage>,
  activeTurnEndpoint: CompactionEndpointLike,
  options: {
    readonly fetchImpl?: typeof fetch | undefined
    readonly onPostTurnIdleArmed?: (() => void) | undefined
  } = {}
): void {
  const history = host.getHistory()
  if (!host.speculativeCompaction.enabled || history.length < 2) return
  const postTurnWindow =
    host.contextWindowTokensOverride ?? resolveModelContextWindowTokens(activeTurnEndpoint)
  const postTurnTokens = estimateHistoryTokens([
    { role: "system", content: host.getSystemPrompt() } as TMessage,
    ...history
  ])
  const postTurnRatio = postTurnWindow > 0 ? postTurnTokens / postTurnWindow : 0
  if (
    postTurnRatio >= host.speculativeCompaction.startRatio &&
    postTurnRatio < host.speculativeCompaction.persistRatio
  ) {
    host.speculativeCompaction.evaluateStep({
      sessionId: host.workspaceSessionId,
      historyMessages: history,
      estimatedPromptTokens: postTurnTokens,
      contextWindowTokens: postTurnWindow,
      cwd: host.getCwd(),
      pinnedUserGoal: host.goalStore.getGoal()?.objective,
      singleSlotLocal: isSingleSlotLocalEndpointLike(activeTurnEndpoint),
      foregroundTurnActive: host.getSubagentRegistry?.()?.hasRunning?.() === true,
      fileStateCache: host.fileStateCache,
      endpoint: activeTurnEndpoint,
      fetchImpl: options.fetchImpl
    })
  } else {
    host.speculativeCompaction.validatePrefixOrDiscard(host.workspaceSessionId, history)
  }
  const idleCompactor = host.speculativeCompaction.idleCompactor
  if (idleCompactor.enabled && postTurnTokens >= idleCompactor.minPromptTokens) {
    const snapshotHistory = [...history]
    const expectedDigest = computeCompactionPrefixDigest(snapshotHistory, snapshotHistory.length)
    const armRes = idleCompactor.armAfterTurn({
      sessionId: host.workspaceSessionId,
      estimatedPromptTokens: postTurnTokens,
      cacheTtlMs: resolveEndpointWarmCacheTtlMs(
        activeTurnEndpoint,
        idleCompactor.defaultCacheTtlMs
      ),
      runWarmCompaction: () => {
        const liveHistory = host.getHistory()
        if (
          liveHistory.length !== snapshotHistory.length ||
          computeCompactionPrefixDigest(liveHistory, liveHistory.length) !== expectedDigest
        ) {
          return
        }
        const bindings = host.bindings ?? EMPTY_COMPACTION_RUNTIME_BINDINGS
        if (host.forkBackgroundEffect) {
          host.forkBackgroundEffect(
            "warm_cache_idle_compact",
            Effect.gen(function* () {
              const compactedOpt = yield* compactConversationHistory(
                activeTurnEndpoint,
                snapshotHistory,
                {
                  focus: host.goalStore.getGoal()?.objective,
                  fetchImpl: options.fetchImpl,
                  bindings
                }
              ).pipe(Effect.option)
              if (Option.isNone(compactedOpt)) return
              const compacted = compactedOpt.value
              if (compacted.afterTokens >= compacted.beforeTokens) return
              const latestHistory = host.getHistory()
              if (
                latestHistory.length !== snapshotHistory.length ||
                computeCompactionPrefixDigest(latestHistory, latestHistory.length) !==
                  expectedDigest
              ) {
                return
              }
              applyManualCompaction(host, compacted, { trigger: "auto" })
            })
          )
        }
      }
    })
    if (armRes.armed) options.onPostTurnIdleArmed?.()
  }
}
