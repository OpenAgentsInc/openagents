import {
  buildRecentStateAnchor,
  extractStandingUserRejections,
  formatStandingUserRejectionsBlock,
  isCompactionImmuneMessage,
  isThinkingOrEmptyPartialAssistant,
  repairToolPairInvariants
} from "./boundaries.ts"
import {
  foldMiddleMessagesIntoLedger,
  formatTranscriptRecoveryFooter,
  hasTrimmableHistoricalToolOutputs,
  stubAtomicGroupTools
} from "./shakeLedger.ts"
import {
  extractSubstantiveUserPromptText,
  groupAtomicMessages,
  isSyntheticMidTurnUserMessage,
  replaceContextNotesBlocks,
  stripImagesOutsideActiveWindow,
  stripReasoningFromMessage,
  truncateHeadTail
} from "./sharedHelpers.ts"
import {
  CONSERVATIVE_CHARS_PER_TOKEN,
  CONTEXT_NOTES_OPEN_TAG,
  MID_TURN_COMPACT_KEEP_RECENT_ROUNDS,
  SHAKE_DEFAULT_TARGET_BUDGET_RATIO,
  SHAKE_MIN_COMPRESSION_RATIO,
  STANDING_USER_REJECTIONS_OPEN_TAG,
  estimateHistoryChars,
  estimateTurnPromptTokensConservative,
  type CompactionMessageLike,
  type CompactionRuntimeBindings
} from "./types.ts"
export { formatTranscriptRecoveryFooter, hasTrimmableHistoricalToolOutputs }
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
  readonly transcriptLineRange?:
    | { readonly startLine: number; readonly endLine: number }
    | undefined
  readonly reportedBeforeTokens?: number | undefined
  readonly minCompressionRatio?: number | undefined
  readonly preferInPlaceStages?: boolean | undefined
  readonly bindings?: CompactionRuntimeBindings | undefined
}
export interface ProgressiveShakeResult<
  TMessage extends CompactionMessageLike = CompactionMessageLike
> {
  readonly compacted: boolean
  readonly stageReached: 0 | 1 | 2 | 3 | 4
  readonly reason?:
    | "insufficient_rounds"
    | "no_reduction"
    | "already_within_target"
    | "missing_system"
    | undefined
  readonly compactedMessages: ReadonlyArray<TMessage>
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
export function planProgressiveShakeCompaction<
  TMessage extends CompactionMessageLike = CompactionMessageLike
>(
  messages: ReadonlyArray<TMessage>,
  options: ProgressiveShakeOptions = {}
): ProgressiveShakeResult<TMessage> {
  const hasSystem = messages.length > 0 && messages[0]?.role === "system"
  const systemMsg = hasSystem ? messages[0] : undefined
  const nonSystem = hasSystem ? messages.slice(1) : messages
  const measureTokens = (candidateNonSystem: ReadonlyArray<TMessage>): number =>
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
  const tokenScale =
    rawMeasuredBefore > 0 && beforeTokens > rawMeasuredBefore ? beforeTokens / rawMeasuredBefore : 1
  const scaledTokens = (candidateNonSystem: ReadonlyArray<TMessage>): number =>
    Math.ceil(measureTokens(candidateNonSystem) * tokenScale)
  const baseTarget =
    options.targetTokens !== undefined &&
    Number.isFinite(options.targetTokens) &&
    options.targetTokens > 0
      ? Math.max(128, Math.floor(options.targetTokens))
      : options.budgetTokens !== undefined &&
          Number.isFinite(options.budgetTokens) &&
          options.budgetTokens > 0
        ? Math.max(128, Math.floor(options.budgetTokens * SHAKE_DEFAULT_TARGET_BUDGET_RATIO))
        : Math.max(128, Math.floor(beforeTokens * SHAKE_DEFAULT_TARGET_BUDGET_RATIO))
  const hasTrimmable = hasTrimmableHistoricalToolOutputs(nonSystem)
  const minRatio = Math.max(
    0,
    Math.min(0.8, options.minCompressionRatio ?? SHAKE_MIN_COMPRESSION_RATIO)
  )
  const effectiveTargetTokens = Math.min(
    baseTarget,
    hasTrimmable ? Math.max(128, Math.floor(beforeTokens * (1 - minRatio))) : beforeTokens
  )
  const makeNoop = (
    reason: NonNullable<ProgressiveShakeResult<TMessage>["reason"]>,
    compactedMessages: ReadonlyArray<TMessage>,
    keptRecentRounds: number,
    best?: {
      readonly ledger?: string
      readonly filesRead?: ReadonlyArray<string>
      readonly filesEdited?: ReadonlyArray<string>
      readonly commandsRun?: ReadonlyArray<string>
      readonly openErrors?: ReadonlyArray<string>
      readonly spillLogRefs?: ReadonlyArray<string>
    }
  ): ProgressiveShakeResult<TMessage> => ({
    compacted: false,
    stageReached: 0,
    reason,
    compactedMessages,
    ledger: best?.ledger ?? "",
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
    keptRecentRounds,
    filesRead: best?.filesRead ?? [],
    filesEdited: best?.filesEdited ?? [],
    commandsRun: best?.commandsRun ?? [],
    openErrors: best?.openErrors ?? [],
    spillLogRefs: best?.spillLogRefs ?? []
  })
  if (nonSystem.length === 0) return makeNoop("insufficient_rounds", [], 0)
  const groups = groupAtomicMessages(nonSystem)
  const toolRoundIndices: Array<number> = []
  const allUserGroupIndices: Array<number> = []
  const realUserGroupIndices: Array<number> = []
  let existingContextNotesBlock: string | undefined =
    options.contextNotesBlock && options.contextNotesBlock.trim().length > 0
      ? options.contextNotesBlock.trim()
      : undefined
  for (let i = 0; i < groups.length; i += 1) {
    const first = groups[i]![0]
    if (!first) continue
    if (
      !existingContextNotesBlock &&
      first.role !== "tool" &&
      first.content.includes(CONTEXT_NOTES_OPEN_TAG)
    ) {
      const start = first.content.indexOf(CONTEXT_NOTES_OPEN_TAG)
      const end = first.content.indexOf("</context_notes>", start)
      if (start >= 0 && end > start) {
        existingContextNotesBlock = first.content.slice(start, end + "</context_notes>".length)
      }
    }
    if (first.role === "assistant" && first.toolCalls && first.toolCalls.length > 0) {
      toolRoundIndices.push(i)
    } else if (groups[i]!.length === 1 && first.role === "user") {
      allUserGroupIndices.push(i)
      if (!isSyntheticMidTurnUserMessage(first)) realUserGroupIndices.push(i)
    }
  }
  const requestedKeepRecent = Math.max(
    1,
    Math.floor(options.keepRecentRounds ?? MID_TURN_COMPACT_KEEP_RECENT_ROUNDS)
  )
  const trimmedActivePrompt = (options.activeUserPrompt ?? "").trim()
  const protectActivePrompt = options.protectActiveUserPrompt !== false
  if (allUserGroupIndices.length === 0 && trimmedActivePrompt.length === 0 && groups.length <= 1) {
    return makeNoop(
      "insufficient_rounds",
      repairToolPairInvariants(nonSystem),
      toolRoundIndices.length
    )
  }
  if (
    toolRoundIndices.length <= requestedKeepRecent &&
    beforeTokens <= effectiveTargetTokens &&
    !hasTrimmable
  ) {
    return makeNoop(
      "insufficient_rounds",
      repairToolPairInvariants(nonSystem),
      toolRoundIndices.length
    )
  }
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
  let strippedReasoningCount = 0
  for (const m of nonSystem) {
    if (m.reasoningContent || m.reasoningEncryptedContent) strippedReasoningCount += 1
  }
  if (options.preferInPlaceStages === true && groups.length > 1) {
    const inPlaceKeepCut =
      toolRoundIndices.length > requestedKeepRecent
        ? toolRoundIndices[toolRoundIndices.length - requestedKeepRecent]!
        : Math.max(1, groups.length - requestedKeepRecent)
    const refreshCompactedNotes = (msgs: ReadonlyArray<TMessage>): ReadonlyArray<TMessage> => {
      if (!existingContextNotesBlock) return msgs
      if (options.contextNotesBlock && options.contextNotesBlock.trim().length > 0) {
        const stripped = msgs
          .map((m) =>
            m.role !== "tool" && m.content.includes(CONTEXT_NOTES_OPEN_TAG)
              ? ({ ...m, content: replaceContextNotesBlocks(m.content) } as TMessage)
              : m
          )
          .filter(
            (m) => m.role === "tool" || m.content.length > 0 || (m.toolCalls?.length ?? 0) > 0
          )
        return [...stripped, { role: "user", content: existingContextNotesBlock } as TMessage]
      }
      return msgs.some((m) => m.content.includes(CONTEXT_NOTES_OPEN_TAG))
        ? msgs
        : [...msgs, { role: "user", content: existingContextNotesBlock } as TMessage]
    }
    const stage1Msgs: Array<TMessage> = []
    for (let i = 0; i < groups.length; i += 1) {
      if (i < inPlaceKeepCut) {
        for (const m of groups[i]!) stage1Msgs.push(stripReasoningFromMessage(m))
      } else {
        stage1Msgs.push(...groups[i]!)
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
    let stage2Stubbed = 0
    const stage2Msgs: Array<TMessage> = []
    for (let i = 0; i < groups.length; i += 1) {
      if (i < inPlaceKeepCut) {
        const res = stubAtomicGroupTools(groups[i]!)
        stage2Stubbed += res.stubbedCount
        stage2Msgs.push(...res.messages)
      } else {
        stage2Msgs.push(...groups[i]!)
      }
    }
    const withNotesS2 = refreshCompactedNotes(repairToolPairInvariants(stage2Msgs))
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
  if (
    toolRoundIndices.length <= requestedKeepRecent &&
    groups.length <= requestedKeepRecent + 1 &&
    beforeTokens <= baseTarget
  ) {
    return makeNoop(
      "insufficient_rounds",
      repairToolPairInvariants(nonSystem),
      toolRoundIndices.length
    )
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
    for (const step of [4, 3, 2, 1]) if (step < maxFoldableKeep) pushUniqueKeep(step)
  } else {
    pushUniqueKeep(1)
  }
  pushUniqueKeep(0)
  const buildFoldAtKeepCount = (
    keepCount: number,
    stubKeptMode: "none" | "older_kept" | "all_kept"
  ) => {
    let cutGroupIdx =
      toolRoundIndices.length > 0
        ? keepCount <= 0
          ? groups.length
          : keepCount >= toolRoundIndices.length
            ? Math.min(groups.length - 1, toolRoundIndices[0]!)
            : toolRoundIndices[toolRoundIndices.length - keepCount]!
        : Math.max(1, groups.length - Math.max(1, keepCount))
    if (
      activeUserGroupIdx !== undefined &&
      activeUserGroupIdx > 0 &&
      cutGroupIdx < activeUserGroupIdx &&
      (keepCount < requestedKeepRecent || stubKeptMode !== "none")
    ) {
      cutGroupIdx = activeUserGroupIdx
    }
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
    let recentMessages: Array<TMessage> = rawRecentGroups.flatMap((grp, idx) => {
      const isLastGroup = idx === rawRecentGroups.length - 1
      if (stubKeptMode === "none") return grp
      if (stubKeptMode === "older_kept" && isLastGroup) return grp.map(stripReasoningFromMessage)
      const stubbed = stubAtomicGroupTools(grp)
      stubbedInKept += stubbed.stubbedCount
      return stubbed.messages
    })
    let pinnedGroupIdx = -1
    let pinnedUser: TMessage | undefined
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
      const priorAnchorIdx =
        [...realUserGroupIndices].reverse().find((idx) => idx < cutGroupIdx) ??
        [...allUserGroupIndices].reverse().find((idx) => idx < cutGroupIdx) ??
        -1
      if (priorAnchorIdx >= 0) {
        pinnedGroupIdx = priorAnchorIdx
        pinnedUser = groups[priorAnchorIdx]![0]!
      }
    } else if (protectActivePrompt && trimmedActivePrompt.length > 0) {
      if (
        !recentMessages.some((m) => m.role === "user" && m.content.includes(trimmedActivePrompt))
      ) {
        pinnedUser = { role: "user", content: trimmedActivePrompt } as TMessage
      }
    }
    const preservedImmuneMessages: Array<TMessage> = []
    const middleGroups: Array<ReadonlyArray<TMessage>> = []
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
    const keptToolRoundsCount = rawRecentGroups.filter(
      (g) => g[0]?.role === "assistant" && (g[0]?.toolCalls?.length ?? 0) > 0
    ).length
    const folded = foldMiddleMessagesIntoLedger(middleGroups.flat(), {
      editCountsByFile: options.editCountsByFile,
      activeWorktree: options.activeWorktree,
      headerKeptLabel: `last ${keptToolRoundsCount} rounds.`,
      verboseCommandsHeader: true,
      trackOpenErrors: true,
      bindings: options.bindings
    })
    const continuationParts: Array<string> = [
      "Earlier rounds compacted into the ledger above. Continue directly from the preserved state and recent rounds."
    ]
    if (foldedSteeringMessages.length > 0) {
      continuationParts.push(
        `Mid-turn user steering (verbatim):\n${foldedSteeringMessages.map((s) => `- ${s}`).join("\n")}`
      )
    }
    const shakeRejectionsBlock = formatStandingUserRejectionsBlock(
      extractStandingUserRejections(nonSystem)
    )
    if (shakeRejectionsBlock.length > 0) {
      for (let k = preservedImmuneMessages.length - 1; k >= 0; k -= 1) {
        if (preservedImmuneMessages[k]!.content.includes(STANDING_USER_REJECTIONS_OPEN_TAG)) {
          preservedImmuneMessages.splice(k, 1)
        }
      }
      recentMessages = recentMessages
        .map((m) =>
          m.role !== "tool" && m.content.includes(STANDING_USER_REJECTIONS_OPEN_TAG)
            ? ({
                ...m,
                content: m.content
                  .replace(/<standing_user_rejections>[\s\S]*?<\/standing_user_rejections>/g, "")
                  .trim()
              } as TMessage)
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
    if (shakeStateAnchor.length > 0) continuationParts.push(shakeStateAnchor)
    const shakeTranscriptFooter = formatTranscriptRecoveryFooter({
      transcriptPath: options.transcriptPath,
      startLine: options.transcriptLineRange?.startLine,
      endLine: options.transcriptLineRange?.endLine,
      messageCount: messages.length
    })
    if (shakeTranscriptFooter.length > 0) continuationParts.push(shakeTranscriptFooter)
    if (options.contextNotesBlock && options.contextNotesBlock.trim().length > 0) {
      recentMessages = recentMessages
        .map((m) =>
          m.role !== "tool" && m.content.includes(CONTEXT_NOTES_OPEN_TAG)
            ? ({ ...m, content: replaceContextNotesBlocks(m.content) } as TMessage)
            : m
        )
        .filter((m) => m.role === "tool" || m.content.length > 0 || (m.toolCalls?.length ?? 0) > 0)
    }
    if (
      existingContextNotesBlock &&
      !recentMessages.some((m) => m.content.includes(CONTEXT_NOTES_OPEN_TAG))
    ) {
      continuationParts.push(existingContextNotesBlock)
    }
    const ledgerAssistantMsg = { role: "assistant", content: folded.ledgerText } as TMessage
    const continuationUserMsg = {
      role: "user",
      content: continuationParts.join("\n\n")
    } as TMessage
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
    let stageUsed: 3 | 4 = stubKeptMode === "none" ? 3 : 4
    const assemble = (tailMsgs: ReadonlyArray<TMessage>): Array<TMessage> =>
      repairToolPairInvariants(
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
                content: `${folded.ledgerText}\n\n${continuationParts.join("\n\n")}`
              } as TMessage,
              ...sanitizedImmune,
              ...tailMsgs
            ]
      )
    let repaired = assemble(recentMessages)
    let afterTokens = scaledTokens(repaired)
    if (
      stubKeptMode === "all_kept" &&
      afterTokens > effectiveTargetTokens &&
      recentMessages.length > 0
    ) {
      stageUsed = 4
      const excessChars = Math.ceil(
        ((afterTokens - effectiveTargetTokens) / tokenScale) * CONSERVATIVE_CHARS_PER_TOKEN
      )
      const allowedTailChars = Math.max(
        240,
        estimateHistoryChars(recentMessages) - excessChars - 120
      )
      const perMsgCap = Math.max(
        160,
        Math.floor(allowedTailChars / Math.max(1, recentMessages.length))
      )
      recentMessages = recentMessages.map((m) => {
        const clean = stripReasoningFromMessage(m)
        return clean.content.length > perMsgCap
          ? ({ ...clean, content: truncateHeadTail(clean.content, perMsgCap) } as TMessage)
          : clean
      })
      repaired = assemble(recentMessages)
      afterTokens = scaledTokens(repaired)
    }
    return {
      stageReached: stageUsed,
      compactedMessages: repaired,
      ledger: folded.ledgerText,
      afterTokens,
      archivedRounds: folded.archivedRounds,
      archivedToolOutputs: folded.archivedToolOutputs,
      stubbedToolOutputs: stubbedInKept,
      keptRecentRounds: keptToolRoundsCount,
      filesRead: folded.filesReadList,
      filesEdited: folded.filesEditedList,
      commandsRun: folded.commandsRun,
      openErrors: folded.openErrors,
      spillLogRefs: folded.spillLogRefsList
    }
  }
  const makeCommitted = (
    c: ReturnType<typeof buildFoldAtKeepCount>
  ): ProgressiveShakeResult<TMessage> => ({
    compacted: true,
    stageReached: c.stageReached,
    compactedMessages: c.compactedMessages,
    ledger: c.ledger,
    beforeMessages: messages.length,
    afterMessages: c.compactedMessages.length + (hasSystem ? 1 : 0),
    beforeTokens,
    afterTokens: c.afterTokens,
    savedTokens: Math.max(0, beforeTokens - c.afterTokens),
    targetTokens: effectiveTargetTokens,
    archivedRounds: c.archivedRounds,
    archivedToolOutputs: c.archivedToolOutputs + c.stubbedToolOutputs,
    stubbedToolOutputs: c.stubbedToolOutputs,
    strippedReasoningCount,
    keptRecentRounds: c.keptRecentRounds,
    filesRead: c.filesRead,
    filesEdited: c.filesEdited,
    commandsRun: c.commandsRun,
    openErrors: c.openErrors,
    spillLogRefs: c.spillLogRefs
  })
  let bestCandidate: ReturnType<typeof buildFoldAtKeepCount> | undefined
  for (const keepCount of candidateKeepCounts) {
    const modes: ReadonlyArray<"none" | "older_kept" | "all_kept"> =
      keepCount >= 2 ? ["none", "older_kept", "all_kept"] : ["none", "all_kept"]
    for (const mode of modes) {
      const candidate = buildFoldAtKeepCount(keepCount, mode)
      if (!bestCandidate || candidate.afterTokens < bestCandidate.afterTokens)
        bestCandidate = candidate
      if (candidate.afterTokens <= effectiveTargetTokens && candidate.afterTokens < beforeTokens) {
        return makeCommitted(candidate)
      }
    }
  }
  if (bestCandidate && bestCandidate.afterTokens < beforeTokens) return makeCommitted(bestCandidate)
  return makeNoop(
    "no_reduction",
    repairToolPairInvariants(nonSystem),
    toolRoundIndices.length,
    bestCandidate
  )
}
