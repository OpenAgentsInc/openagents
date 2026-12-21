import { repairToolPairInvariants } from "./boundaries.ts"
import { planProgressiveShakeCompaction } from "./shake.ts"
import { foldMiddleMessagesIntoLedger, hasTrimmableHistoricalToolOutputs } from "./shakeLedger.ts"
import {
  extractSubstantiveUserPromptText,
  groupAtomicMessages,
  isSyntheticMidTurnUserMessage,
  stripImagesOutsideActiveWindow
} from "./sharedHelpers.ts"
import {
  MID_TURN_COMPACT_KEEP_RECENT_ROUNDS,
  estimateTurnPromptTokensConservative,
  type CompactionMessageLike,
  type CompactionRuntimeBindings,
  type MidTurnCompactionResult
} from "./types.ts"
export function compactMidTurnMessages<
  TMessage extends CompactionMessageLike = CompactionMessageLike
>(
  turnMessages: ReadonlyArray<TMessage>,
  options: {
    readonly keepRecentRounds?: number | undefined
    readonly editCountsByFile?: Readonly<Record<string, number>> | undefined
    readonly reportedBeforeTokens?: number | undefined
    readonly activeUserPrompt?: string | undefined
    readonly budgetTokens?: number | undefined
    readonly targetTokens?: number | undefined
    readonly contextNotesBlock?: string | undefined
    readonly activeWorktree?: string | undefined
    readonly bindings?: CompactionRuntimeBindings | undefined
  } = {}
): MidTurnCompactionResult<TMessage> {
  if (
    options.targetTokens !== undefined ||
    options.budgetTokens !== undefined ||
    (options.contextNotesBlock !== undefined && options.contextNotesBlock.trim().length > 0)
  ) {
    const shaken = planProgressiveShakeCompaction(turnMessages, {
      targetTokens:
        options.targetTokens ??
        (options.budgetTokens !== undefined ? Math.floor(0.45 * options.budgetTokens) : undefined),
      budgetTokens: options.budgetTokens,
      keepRecentRounds: options.keepRecentRounds,
      protectActiveUserPrompt: true,
      activeUserPrompt: options.activeUserPrompt,
      contextNotesBlock: options.contextNotesBlock,
      editCountsByFile: options.editCountsByFile,
      activeWorktree: options.activeWorktree,
      reportedBeforeTokens: options.reportedBeforeTokens,
      bindings: options.bindings
    })
    return {
      compacted: shaken.compacted,
      ...(shaken.reason !== undefined
        ? { reason: shaken.reason === "already_within_target" ? "no_reduction" : shaken.reason }
        : {}),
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
  const hasLeadingSystem = turnMessages.length > 0 && turnMessages[0]?.role === "system"
  const systemMsg = hasLeadingSystem ? turnMessages[0] : undefined
  const nonSystem = hasLeadingSystem ? turnMessages.slice(1) : turnMessages
  const beforeTokens =
    options.reportedBeforeTokens !== undefined &&
    Number.isFinite(options.reportedBeforeTokens) &&
    options.reportedBeforeTokens > 0
      ? Math.max(
          Math.floor(options.reportedBeforeTokens),
          estimateTurnPromptTokensConservative(turnMessages)
        )
      : estimateTurnPromptTokensConservative(turnMessages)
  const keepRecentRounds = Math.max(
    1,
    Math.floor(options.keepRecentRounds ?? MID_TURN_COMPACT_KEEP_RECENT_ROUNDS)
  )
  const groups = groupAtomicMessages(nonSystem)
  const toolRoundIndices: Array<number> = []
  const allUserGroupIndices: Array<number> = []
  const realUserGroupIndices: Array<number> = []
  for (let i = 0; i < groups.length; i += 1) {
    const first = groups[i]![0]
    if (!first) continue
    if (first.role === "assistant" && first.toolCalls && first.toolCalls.length > 0)
      toolRoundIndices.push(i)
    else if (groups[i]!.length === 1 && first.role === "user") {
      allUserGroupIndices.push(i)
      if (!isSyntheticMidTurnUserMessage(first)) realUserGroupIndices.push(i)
    }
  }
  const trimmedActivePrompt = (options.activeUserPrompt ?? "").trim()
  if (
    (allUserGroupIndices.length === 0 && trimmedActivePrompt.length === 0) ||
    toolRoundIndices.length <= keepRecentRounds
  ) {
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
      keptRecentRounds:
        allUserGroupIndices.length === 0 && trimmedActivePrompt.length === 0
          ? 0
          : toolRoundIndices.length,
      filesRead: [],
      filesEdited: [],
      spillLogRefs: []
    }
  }
  const cutGroupIdx = toolRoundIndices[toolRoundIndices.length - keepRecentRounds]!
  const recentMessages: Array<TMessage> = groups.slice(cutGroupIdx).flat()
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
  } else if (realUserGroupIndices.length > 0)
    activeUserGroupIdx = realUserGroupIndices[realUserGroupIndices.length - 1]!
  else if (allUserGroupIndices.length > 0)
    activeUserGroupIdx = allUserGroupIndices[allUserGroupIndices.length - 1]!
  let pinnedGroupIdx = -1
  let pinnedUser: TMessage | undefined
  if (activeUserGroupIdx !== undefined && activeUserGroupIdx < cutGroupIdx) {
    pinnedGroupIdx = activeUserGroupIdx
    pinnedUser = groups[activeUserGroupIdx]![0]!
  } else if (activeUserGroupIdx !== undefined && activeUserGroupIdx >= cutGroupIdx) {
    const priorAnchorIdx =
      [...realUserGroupIndices].reverse().find((idx) => idx < cutGroupIdx) ??
      [...allUserGroupIndices].reverse().find((idx) => idx < cutGroupIdx) ??
      -1
    if (priorAnchorIdx >= 0) {
      pinnedGroupIdx = priorAnchorIdx
      pinnedUser = groups[priorAnchorIdx]![0]!
    }
  } else if (trimmedActivePrompt.length > 0) {
    pinnedUser = { role: "user", content: trimmedActivePrompt } as TMessage
  }
  const middleGroups: Array<ReadonlyArray<TMessage>> = []
  for (let i = 0; i < cutGroupIdx; i += 1) if (i !== pinnedGroupIdx) middleGroups.push(groups[i]!)
  const folded = foldMiddleMessagesIntoLedger(middleGroups.flat(), {
    editCountsByFile: options.editCountsByFile,
    headerKeptLabel: `last ${keepRecentRounds} rounds verbatim.`,
    verboseCommandsHeader: false,
    trackOpenErrors: false,
    bindings: options.bindings
  })
  const rawNonSystem: Array<TMessage> =
    pinnedUser !== undefined
      ? [
          pinnedUser.images && pinnedUser.images.length > 0
            ? stripImagesOutsideActiveWindow([pinnedUser], {
                maxRecentMessages: 0,
                maxActiveImages: 0,
                reason: "compacted"
              })[0]!
            : pinnedUser,
          { role: "assistant", content: folded.ledgerText } as TMessage,
          {
            role: "user",
            content:
              "Earlier rounds compacted into the ledger above. Continue directly from the preserved state and recent rounds."
          } as TMessage,
          ...recentMessages
        ]
      : [
          {
            role: "user",
            content: `${folded.ledgerText}\n\nEarlier rounds compacted into the ledger above. Continue directly from the preserved state and recent rounds.`
          } as TMessage,
          ...recentMessages
        ]
  const repairedNonSystem = repairToolPairInvariants(rawNonSystem)
  const afterTokens = estimateTurnPromptTokensConservative(
    systemMsg ? [systemMsg, ...repairedNonSystem] : repairedNonSystem
  )
  if (afterTokens >= beforeTokens) {
    return {
      compacted: false,
      reason: "no_reduction",
      compactedMessages: repairToolPairInvariants(nonSystem),
      ledger: folded.ledgerText,
      beforeMessages: turnMessages.length,
      afterMessages: turnMessages.length,
      beforeTokens,
      afterTokens: beforeTokens,
      archivedRounds: 0,
      archivedToolOutputs: 0,
      keptRecentRounds: keepRecentRounds,
      filesRead: folded.filesReadList,
      filesEdited: folded.filesEditedList,
      spillLogRefs: folded.spillLogRefsList
    }
  }
  if (
    beforeTokens - afterTokens < Math.floor(0.15 * beforeTokens) &&
    hasTrimmableHistoricalToolOutputs(nonSystem)
  ) {
    const shakenFallback = planProgressiveShakeCompaction(turnMessages, {
      targetTokens: Math.floor(0.55 * beforeTokens),
      keepRecentRounds,
      protectActiveUserPrompt: true,
      activeUserPrompt: options.activeUserPrompt,
      editCountsByFile: options.editCountsByFile,
      reportedBeforeTokens: options.reportedBeforeTokens,
      bindings: options.bindings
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
    ledger: folded.ledgerText,
    beforeMessages: turnMessages.length,
    afterMessages: repairedNonSystem.length + 1,
    beforeTokens,
    afterTokens,
    archivedRounds: folded.archivedRounds,
    archivedToolOutputs: folded.archivedToolOutputs,
    keptRecentRounds: keepRecentRounds,
    filesRead: folded.filesReadList,
    filesEdited: folded.filesEditedList,
    spillLogRefs: folded.spillLogRefsList
  }
}
