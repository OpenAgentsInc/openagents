/**
 * SystemOne pre-turn routing/briefing/gotchas, turn context initialization,
 * aborted-turn cleanup, and re-exported SystemOne turn helpers.
 */
import {
  buildContainerDiagPrompt,
  persistAbortedTurnTranscript,
  runSessionContainerHybridDiagnosis
} from "@openagentsinc/agent/psionic-engine/turn/abortedTurnAndContainerDiag.ts"
import {
  ZEALOT_GATE_96M_Q8_V1_MODEL_ID,
  type DecisionEndpoint
} from "@openagentsinc/agent/providers/systemOneDecision.ts"
import {
  CORE_PLUGIN_IDS,
  isBundledCorePluginId
} from "@openagentsinc/shared/core-plugin-catalog.ts"
import type {
  NipEvalReceiptV2,
  ResolvedPluginSnapshot
} from "@openagentsinc/shared/plugin-vnext.ts"
import * as Effect from "effect/Effect"
import type { TurnId } from "../contracts/ids.ts"
import { prefetchRelevantMemories, type MemoryPrefetchHandle } from "../memory/index.ts"
import { filterTurnAttachmentsByPlugins } from "../plugins/corePromptContributors.ts"
import { formatTaskNotificationsBlock } from "../runtime/taskRuntime.ts"
import {
  routeTaskExecution,
  type TurnCapabilityShortlistDecision
} from "../systemone/router.ts"
import {
  DEFERRED_TOOL_DIRECT_ATTACH_LIMIT,
  discoverSubdirectoryGotchas,
  formatCompactionImmuneGotchasBlock,
  selectDynamicToolsDecision,
  selectRelevantGotchasDecision
} from "../systemone/toolSurface.ts"
import {
  appendCapabilityShortlistToUserSuffix,
  buildTurnBriefing,
  buildTurnCapabilityShortlistBriefing
} from "../systemone/turnBriefing.ts"
import type { PrefixAwareTurnLoopHost } from "../systemone/turnSystemOneHelpers.ts"
import { toWireToolDefinitions, type WorkspaceTool } from "../tools/workspaceTools.ts"
import { decideMicroCompactMode, estimateHistoryTokens } from "./compaction.ts"
import { resolveActiveDecisionEndpoint } from "./decisionGate.ts"
import { expandPromptFileMentions } from "./instructions.ts"
import {
  buildAbortedTurnHistoryCommit,
  ChatProviderError,
  ChatTurnEvent,
  isLocalPsionicMetalEndpoint,
  PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
  type ChatEndpoint,
  type ChatMessage,
  type ChatToolCall,
  type ReasoningEffortProfile
} from "./provider.ts"
import type { StreamTurnOptions, TurnLoopHost } from "./sessionTypes.ts"
import {
  runContainerInLoopTacticsAndAudit,
  runContainerPreFinishVerifyRepair,
  type ContainerInLoopTacticsResult,
  type ContainerPreFinishVerifyInput,
  type ContainerPreFinishVerifyOutcome
} from "./turn/sessionContainerTactics.ts"
import { upsertOrPrependLeadingSystemBlock } from "./zeroCoreWireHelpers.ts"

export * from "../systemone/turnSystemOneHelpers.ts"
export {
  buildContainerDiagPrompt,
  persistAbortedTurnTranscript,
  runContainerInLoopTacticsAndAudit,
  runContainerPreFinishVerifyRepair,
  runSessionContainerHybridDiagnosis,
  type ContainerInLoopTacticsResult,
  type ContainerPreFinishVerifyInput,
  type ContainerPreFinishVerifyOutcome
}

export interface SystemOnePreTurnResult {
  readonly blockedError?: ChatProviderError | undefined
  readonly activeDecisionEndpoint: DecisionEndpoint | undefined
  readonly activeTurnEndpoint: ChatEndpoint
  readonly routedEffortOverride: ReasoningEffortProfile | undefined
  readonly preEvents: ReadonlyArray<ChatTurnEvent>
  readonly capabilityShortlist?: TurnCapabilityShortlistDecision | undefined
}

export function prepareSystemOnePreTurn(
  host: PrefixAwareTurnLoopHost,
  input: {
    readonly userPrompt: string
    readonly expandedPromptForModel: string
    readonly attachedPaths: ReadonlyArray<string>
    readonly shouldBriefTurn: boolean
    readonly dynamicToolCandidates: ReadonlyArray<WorkspaceTool>
    readonly wireTools: Array<ReturnType<typeof toWireToolDefinitions>[number]>
    readonly turnMessages: Array<ChatMessage>
    readonly injectBriefingIntoTurn: (briefingBlock: string) => void
    readonly admittedPlugins?: ReadonlyArray<ResolvedPluginSnapshot> | undefined
    readonly evalReceipts?: ReadonlyArray<NipEvalReceiptV2> | undefined
    readonly epochPinnedSnapshotA?: boolean | undefined
    readonly appendUserTurnSuffix?: ((suffixBlock: string) => void) | undefined
  }
): Effect.Effect<SystemOnePreTurnResult> {
  return Effect.gen(function* () {
    const pluginState = host.getActivePluginSnapshot?.()
    const systemOneEnabled = pluginState
      ? pluginState.isPluginEnabled(CORE_PLUGIN_IDS.systemOne)
      : true
    const instructionsEnabled = pluginState
      ? pluginState.isPluginEnabled(CORE_PLUGIN_IDS.projectInstructions)
      : true
    const decisionSettings = host.getDecisionSettings()
    const cloudAuth = host.getCloudAuth()
    const endpoint = decisionSettings.enabled
      ? yield* resolveActiveDecisionEndpoint(decisionSettings, {
          cloudOrigin: cloudAuth?.origin,
          cloudApiKey: cloudAuth?.accessToken
        })
      : undefined
    if (endpoint) {
      host.setLastDecisionEndpoint(endpoint)
    }
    const preEvents: Array<ChatTurnEvent> = []
    let touchedPaths: ReadonlyArray<string> = [...input.attachedPaths]
    const TURN_ONE_INLINE_BUDGET_MS = 450
    const turnOneDecisionSettings = {
      ...decisionSettings,
      timeoutMs: Math.min(decisionSettings.timeoutMs, TURN_ONE_INLINE_BUDGET_MS)
    }
    const sessionEndpoint = host.getEndpoint()
    const isZeroGasZealotSidecar =
      endpoint?.model === ZEALOT_GATE_96M_Q8_V1_MODEL_ID ||
      endpoint?.backend === "metal-w8a8" ||
      endpoint?.backend === "zealot-q8-simd-v1"
    const sharesLocalGpuWithDecision =
      endpoint?.source === "local" &&
      !isZeroGasZealotSidecar &&
      (sessionEndpoint.provider.startsWith("psionic-") || sessionEndpoint.provider === "local")
    const turnOneEndpoint = sharesLocalGpuWithDecision ? undefined : endpoint
    const route = yield* routeTaskExecution(
      turnOneEndpoint,
      {
        userPrompt: input.userPrompt,
        attachedContext: input.attachedPaths.length > 0 ? input.expandedPromptForModel : undefined,
        mode: host.getMode(),
        currentEndpoint: sessionEndpoint,
        catalog: host.getCatalog()
      },
      turnOneDecisionSettings,
      host.decisionStore
    )
    host.setLastTaskRoute(route)
    const isContainerSession = (host.getContainerBinding?.() ?? null) !== null
    if (!isContainerSession && route.blockedCloudEgress) {
      return {
        blockedError: new ChatProviderError({
          message: route.reason,
          provider: "systemone-security-wall"
        }),
        activeDecisionEndpoint: endpoint,
        activeTurnEndpoint: sessionEndpoint,
        routedEffortOverride: undefined,
        preEvents
      }
    }
    const allowAutoEndpointSwap =
      (!isContainerSession && route.localOnlyWall) || sessionEndpoint.model === "openagents"
    let activeTurnEndpoint: ChatEndpoint = sessionEndpoint
    if (allowAutoEndpointSwap) {
      const chosen = route.selectedEndpoint
      const fallbackCloudKey =
        chosen.provider === "openagents" && !chosen.apiKey
          ? (cloudAuth?.accessToken ?? sessionEndpoint.apiKey)
          : undefined
      activeTurnEndpoint = fallbackCloudKey ? { ...chosen, apiKey: fallbackCloudKey } : chosen
    }
    const routedEffortOverride =
      host.getReasoningEffort() === "auto" && !route.profile.fallback
        ? route.recommendedEffort
        : undefined
    if (route.localOnlyWall && route.selectedEndpoint.baseUrl !== sessionEndpoint.baseUrl) {
      preEvents.push(
        ChatTurnEvent.cases.SystemOneNotice.make({
          component: "task_route",
          summary: route.reason,
          latencyMs: route.profile.latencyMs,
          fallback: route.profile.fallback
        })
      )
    }
    if (input.shouldBriefTurn && systemOneEnabled) {
      const briefing = yield* buildTurnBriefing(
        turnOneEndpoint,
        { cwd: host.getCwd(), userPrompt: input.userPrompt, skills: host.getSkills() },
        turnOneDecisionSettings,
        host.decisionStore
      )
      host.setLastTurnBriefing(briefing)
      touchedPaths = [...touchedPaths, ...briefing.selectedFiles]
      input.injectBriefingIntoTurn(briefing.briefingBlock)
      if (!briefing.fallback && briefing.notice.length > 0) {
        preEvents.push(
          ChatTurnEvent.cases.SystemOneNotice.make({
            component: "turn_briefing",
            summary: briefing.notice,
            latencyMs: briefing.latencyMs,
            fallback: briefing.fallback
          })
        )
      }
    }
    const dynamicToolsCount = host.getDynamicTools().length
    const hasFrozenTurn0Tools = host.getFrozenInlineTools?.() !== undefined
    if (
      !input.epochPinnedSnapshotA &&
      !hasFrozenTurn0Tools &&
      !isLocalPsionicMetalEndpoint(activeTurnEndpoint) &&
      input.dynamicToolCandidates.length > 0 &&
      dynamicToolsCount <= DEFERRED_TOOL_DIRECT_ATTACH_LIMIT
    ) {
      const toolSel = yield* selectDynamicToolsDecision(
        turnOneEndpoint,
        { userPrompt: input.userPrompt, candidates: input.dynamicToolCandidates },
        turnOneDecisionSettings,
        host.decisionStore
      )
      const allowDirectAttach =
        toolSel.selectedTools.length > 0 && (!toolSel.fallback || dynamicToolsCount === 0)
      if (allowDirectAttach) {
        const existingNames = new Set(input.wireTools.map((w) => w.name))
        for (const def of toWireToolDefinitions(toolSel.selectedTools)) {
          if (!existingNames.has(def.name)) {
            input.wireTools.push(def)
            existingNames.add(def.name)
          }
        }
      }
    }
    const externalAdmittedPlugins = (input.admittedPlugins ?? []).filter(
      (snap) => !isBundledCorePluginId(snap.pluginId)
    )
    const thirdPartyAdmittedPlugins = externalAdmittedPlugins.filter(
      (snap) => !snap.pluginId.startsWith("psionic/")
    )
    const hasDisclosureWireTool = input.wireTools.some(
      (t) =>
        t.name === "select_tools" ||
        t.name === "search_capabilities" ||
        t.name === "use_capability" ||
        t.name === "skill"
    )
    const mcpCandidateTools = input.dynamicToolCandidates
      .filter((t) => t.origin === "mcp" || t.name.startsWith("mcp__"))
      .map((t) => ({ name: t.name, description: t.description, parameters: t.parameters }))
    let capabilityShortlist: TurnCapabilityShortlistDecision | undefined
    if (
      systemOneEnabled &&
      (thirdPartyAdmittedPlugins.length > 0 ||
        mcpCandidateTools.length > 0 ||
        (turnOneDecisionSettings.enabled &&
          (externalAdmittedPlugins.length > 0 ||
            (input.epochPinnedSnapshotA && hasDisclosureWireTool))))
    ) {
      capabilityShortlist = yield* buildTurnCapabilityShortlistBriefing(
        turnOneEndpoint,
        {
          userPrompt: input.userPrompt,
          admittedPlugins: externalAdmittedPlugins,
          skills: host.getSkills(),
          mcpTools: mcpCandidateTools,
          evalReceipts: input.evalReceipts
        },
        turnOneDecisionSettings,
        host.decisionStore
      )
      if (capabilityShortlist.shortlistBlock.length > 0) {
        if (input.appendUserTurnSuffix) {
          input.appendUserTurnSuffix(capabilityShortlist.shortlistBlock)
        } else {
          for (let idx = input.turnMessages.length - 1; idx >= 0; idx -= 1) {
            const msg = input.turnMessages[idx]!
            if (msg.role === "user") {
              input.turnMessages[idx] = {
                ...msg,
                content: appendCapabilityShortlistToUserSuffix(
                  msg.content,
                  capabilityShortlist.shortlistBlock
                )
              }
              break
            }
          }
        }
      }
    }
    const discoveredGotchas =
      host.skipInstructions() || !instructionsEnabled
        ? []
        : discoverSubdirectoryGotchas(host.getCwd(), touchedPaths)
    if (discoveredGotchas.length > 0) {
      const gotchaSel = yield* selectRelevantGotchasDecision(
        turnOneEndpoint,
        { userPrompt: input.userPrompt, gotchas: discoveredGotchas },
        turnOneDecisionSettings
      )
      if (gotchaSel.selected.length > 0) {
        const mergedByPath = new Map(host.getPinnedGotchas().map((g) => [g.filePath, g]))
        for (const g of gotchaSel.selected) mergedByPath.set(g.filePath, g)
        const nextPinned = [...mergedByPath.values()]
        host.setPinnedGotchas(nextPinned)
        host.nestedInstructionTracker.markGotchasInjected(nextPinned.map((g) => g.filePath))
        const gotchasBlock = formatCompactionImmuneGotchasBlock(nextPinned)
        const hasFrozenSystem = host.getFrozenSystemPrompt?.() !== undefined
        const currentSysText =
          input.turnMessages[0]?.role === "system" ? input.turnMessages[0].content : ""
        if (
          !hasFrozenSystem &&
          gotchasBlock.length > 0 &&
          !currentSysText.includes("<compaction_immune_gotchas>")
        ) {
          upsertOrPrependLeadingSystemBlock(
            input.turnMessages,
            gotchasBlock,
            PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY
          )
        }
      }
    }
    if (host.getFrozenSystemPrompt?.() !== undefined && pluginState?.bareModelMode !== true) {
      const postPrepDelta = host.consumeContextDeltaBlock?.() ?? ""
      if (postPrepDelta.length > 0) {
        if (input.appendUserTurnSuffix) {
          input.appendUserTurnSuffix(postPrepDelta)
        } else {
          for (let idx = input.turnMessages.length - 1; idx >= 0; idx -= 1) {
            const msg = input.turnMessages[idx]!
            if (msg.role === "user") {
              input.turnMessages[idx] = { ...msg, content: `${msg.content}\n\n${postPrepDelta}` }
              break
            }
          }
        }
      }
    }
    return {
      activeDecisionEndpoint: endpoint,
      activeTurnEndpoint,
      routedEffortOverride,
      preEvents,
      ...(capabilityShortlist ? { capabilityShortlist } : {})
    }
  })
}

export function finalizeAbortedTurnCleanup(
  host: TurnLoopHost,
  input: {
    readonly turnNumber: number
    readonly turnId: TurnId
    readonly turnMessages: ReadonlyArray<ChatMessage>
    readonly newHistoryEntries: ReadonlyArray<ChatMessage>
    readonly inFlightPartialText: string
    readonly inFlightPartialReasoning: string
    readonly inFlightPartialToolCalls: ReadonlyArray<ChatToolCall>
    readonly turnFailedNonAbort: boolean
    readonly signalAborted: boolean
    readonly signalAlreadyAbortedAtStart?: boolean | undefined
    readonly commitPartialOnAbort: boolean | undefined
    readonly totalInput: number
    readonly totalOutput: number
    readonly totalCachedInput?: number | undefined
    readonly transcriptRecordedToolCallIds: Set<string>
  }
): void {
  const isAbortTermination = input.signalAborted || !input.turnFailedNonAbort
  const allowPreTtftUserInterruptNote =
    isAbortTermination && input.signalAlreadyAbortedAtStart !== true
  const abortedCommit = buildAbortedTurnHistoryCommit({
    turnEntries: input.newHistoryEntries,
    ...(input.inFlightPartialText.length > 0
      ? { partialAssistantText: input.inFlightPartialText }
      : {}),
    ...(input.inFlightPartialReasoning.length > 0
      ? { partialAssistantReasoning: input.inFlightPartialReasoning }
      : {}),
    ...(input.inFlightPartialToolCalls.length > 0
      ? { partialToolCalls: input.inFlightPartialToolCalls }
      : {}),
    ...(allowPreTtftUserInterruptNote ? { includeUserInterruptNote: true } : {})
  })
  host.setLastAbortedTurnCommit(abortedCommit)
  const hasCommittedAssistantReply = abortedCommit.committedMessages.some(
    (m) => m.role === "assistant"
  )
  const shouldCommitDirectly =
    (host.commitAbortedTurns || input.commitPartialOnAbort === true) &&
    isAbortTermination &&
    input.signalAlreadyAbortedAtStart !== true &&
    (abortedCommit.preservedPartialAssistant || hasCommittedAssistantReply) &&
    abortedCommit.committedMessages.length > 0
  if (shouldCommitDirectly) {
    host.getHistory().push(...abortedCommit.committedMessages)
    host.incrementTurns()
    if (input.totalInput > 0 || input.totalOutput > 0) {
      host.addTokenUsage(input.totalInput, input.totalOutput, input.totalCachedInput)
    }
    host.setIncompleteTurnSnapshot(undefined, undefined)
    const activeTranscript = host.getTranscript()
    if (activeTranscript) {
      persistAbortedTurnTranscript({
        transcript: activeTranscript,
        turnNumber: input.turnNumber,
        turnId: input.turnId,
        abortedCommit,
        transcriptRecordedToolCallIds: input.transcriptRecordedToolCallIds
      })
    }
    if (host.depth === 0) {
      host.turnSnapshots.finishTurn(input.turnNumber)
    }
  } else {
    if (host.depth === 0) {
      host.turnSnapshots.discardIfEmptyAndUncommitted(input.turnNumber)
    }
    const partial =
      abortedCommit.preservedPartialAssistant && abortedCommit.committedMessages.length > 0
        ? [...host.getHistory(), ...abortedCommit.committedMessages]
        : input.turnMessages.filter((m) => m.role !== "system")
    host.setIncompleteTurnSnapshot(
      partial.length > 0 ? partial : undefined,
      input.totalInput > 0 || input.totalOutput > 0
        ? {
            inputTokens: input.totalInput,
            outputTokens: input.totalOutput,
            ...(input.totalCachedInput !== undefined
              ? { cachedInputTokens: input.totalCachedInput }
              : {})
          }
        : undefined
    )
  }
  host.setActiveTurnTracking(undefined, undefined)
}

export interface InitializedTurnContext {
  readonly expanded: ReturnType<typeof expandPromptFileMentions>
  readonly memoryPrefetch: MemoryPrefetchHandle | undefined
  readonly turnMessages: Array<ChatMessage>
  readonly newHistoryEntries: Array<ChatMessage>
}

export function initializeTurnContext(
  host: PrefixAwareTurnLoopHost,
  input: {
    readonly turnNumber: number
    readonly turnId: TurnId
    readonly userPrompt: string
    readonly rawUserPromptForTranscript?: string | undefined
    readonly preTurnSkillBlocks?: ReadonlyArray<string> | undefined
    readonly options: StreamTurnOptions
  }
): InitializedTurnContext {
  const { turnNumber, turnId, userPrompt, options } = input
  const rawPromptForTranscript = input.rawUserPromptForTranscript ?? userPrompt
  host.compactionHost.speculativeCompaction.notifyTurnStarted()
  host.setActiveTurnId(turnId)
  host.setActiveTurnFetchImpl(options.fetchImpl)
  host.persistSessionTitleIfNeeded()
  host.decisionStore.setTurnNumber(turnNumber)
  const transcript = host.getTranscript()
  const preTurnTranscriptHeadUuid = transcript?.getLastUuid?.() ?? null
  if (host.depth === 0) {
    host.taskRuntime.setCurrentTurnNumber(turnNumber)
    host.turnSnapshots.beginTurn({
      turn: turnNumber,
      historyLengthBefore: host.getHistory().length,
      historyBefore: [...host.getHistory()],
      turnsBefore: host.getTurns(),
      transcriptHeadUuid: preTurnTranscriptHeadUuid,
      promptPreview: rawPromptForTranscript,
      fileStateCacheBefore: host.fileStateCache.clone()
    })
  }
  const pluginState = host.getActivePluginSnapshot?.()
  const allowPlugin = (id: string): boolean =>
    pluginState ? pluginState.isPluginEnabled(id) : true
  const expanded = allowPlugin(CORE_PLUGIN_IDS.filesystem)
    ? expandPromptFileMentions(userPrompt, host.getCwd())
    : { promptForModel: userPrompt, mentions: [], attachedPaths: [], warnings: [] }
  const memoryPrefetch: MemoryPrefetchHandle | undefined =
    host.depth === 0 && host.memoryStore.enabled && allowPlugin(CORE_PLUGIN_IDS.memory)
      ? prefetchRelevantMemories({
          query: rawPromptForTranscript,
          memoryStore: host.memoryStore,
          signal: options.signal
        })
      : undefined
  const preTurnNotifications = allowPlugin(CORE_PLUGIN_IDS.tasksWorkflows)
    ? host.taskRuntime.drainPendingNotifications(host.agentId)
    : []
  const preTurnNotificationBlock = formatTaskNotificationsBlock(preTurnNotifications)
  if (allowPlugin(CORE_PLUGIN_IDS.codingHarness)) {
    host.contextNotesStore?.observeUserPrompt(userPrompt)
    if (allowPlugin(CORE_PLUGIN_IDS.tasksWorkflows)) {
      host.contextNotesStore?.syncTodos(
        host.todoStore.list().map((t) => ({ id: t.id, content: t.content, status: t.status }))
      )
    }
  }
  let turnAttachmentBlock = ""
  if (host.turnAttachmentsEnabled && pluginState?.bareModelMode !== true) {
    const rawAttachmentRes = host.turnAttachmentTracker.collect({
      cwd: host.getCwd(),
      fileStateCache: host.fileStateCache,
      previousFileContents: allowPlugin(CORE_PLUGIN_IDS.filesystem)
        ? host.cachedFileContents
        : new Map(),
      todos: allowPlugin(CORE_PLUGIN_IDS.tasksWorkflows)
        ? host.todoStore
            .list()
            .map((t) => ({ id: t.id, content: t.content, status: t.status, priority: t.priority }))
        : [],
      todoUpdatedThisTurn: host.getTodoUpdatedSinceLastTurn(),
      mcpServers: allowPlugin(CORE_PLUGIN_IDS.mcp) ? host.collectMcpServerAttachments() : []
    })
    const attachmentRes = filterTurnAttachmentsByPlugins(rawAttachmentRes, pluginState)
    host.setTodoUpdatedSinceLastTurn(false)
    host.setLastTurnAttachments(attachmentRes)
    turnAttachmentBlock = attachmentRes.formattedBlock
  }
  const preTurnAsyncHookBlock = allowPlugin(CORE_PLUGIN_IDS.hooksRules)
    ? (host.hooks.drainAsyncHookAttachment() ?? "")
    : ""
  const pinnedNotesPreTurnBlock = allowPlugin(CORE_PLUGIN_IDS.codingHarness)
    ? (() => {
        const store = host.contextNotesStore
        if (!store || !store.hasUnrenderedPinnedUpdate()) return ""
        return store.formatBlock() ?? ""
      })()
    : ""
  const skillCatalogBlock =
    host.depth === 0 && allowPlugin(CORE_PLUGIN_IDS.skills) && host.hasSkillToolSurface()
      ? host.collectSkillCatalogTurnBlock()
      : ""
  const preTurnBlocks = [
    preTurnNotificationBlock,
    preTurnAsyncHookBlock,
    turnAttachmentBlock,
    pinnedNotesPreTurnBlock,
    skillCatalogBlock,
    ...(allowPlugin(CORE_PLUGIN_IDS.skills) ? (input.preTurnSkillBlocks ?? []) : [])
  ].filter((b) => b.length > 0)
  const withPreTurnBlocks =
    preTurnBlocks.length > 0
      ? `${preTurnBlocks.join("\n\n")}\n\n${expanded.promptForModel}`
      : expanded.promptForModel
  const frozenSystemPrompt = host.getFrozenSystemPrompt?.()
  const preTurnContextDelta =
    frozenSystemPrompt !== undefined && pluginState?.bareModelMode !== true
      ? (host.consumeContextDeltaBlock?.() ?? "")
      : ""
  const initialUserPromptForModel =
    preTurnContextDelta.length > 0
      ? `${withPreTurnBlocks}\n\n${preTurnContextDelta}`
      : withPreTurnBlocks
  transcript?.recordUserPrompt(
    turnNumber,
    rawPromptForTranscript,
    turnId,
    initialUserPromptForModel !== rawPromptForTranscript
      ? { modelPrompt: initialUserPromptForModel }
      : undefined
  )
  if (host.depth === 0) {
    host.turnSnapshots.setUserPromptUuid(turnNumber, transcript?.getLastUuid?.())
  }
  const initialUserMsg: ChatMessage =
    options.images && options.images.length > 0
      ? {
          role: "user",
          content: initialUserPromptForModel,
          provenance: "UserAuthored",
          images: [...options.images]
        }
      : { role: "user", content: initialUserPromptForModel, provenance: "UserAuthored" }
  let historyForTurn: ReadonlyArray<ChatMessage> = host.getHistory()
  if (host.microCompactEnabled && historyForTurn.length > 0) {
    const contextWindowTokens = host.getEffectiveContextWindowTokens()
    const currentHistoryTokens = estimateHistoryTokens(historyForTurn)
    const mcDecision = decideMicroCompactMode({
      currentTokens: currentHistoryTokens,
      contextWindowTokens,
      lastTurnCompletedAtMs: host.microCompactState.lastTurnCompletedAtMs
    })
    const mcResult = host.microCompactState.apply(historyForTurn, {
      mode: mcDecision.mode,
      cwd: host.getCwd(),
      contextWindowTokens,
      currentContextTokens: currentHistoryTokens,
      disarmWarmCache: true,
      fileStateCache: host.fileStateCache
    })
    host.setLastMicroCompactResult(mcResult)
    if (mcResult.changed) {
      historyForTurn = mcResult.messages
      host.setHistory([...mcResult.messages])
      if (mcResult.mutatedPrefix) {
        host.setObservedContext(undefined, 0)
      }
    }
  }
  const initialSystemPrompt = frozenSystemPrompt ?? host.getSystemPrompt()
  const turnMessages: Array<ChatMessage> = [
    ...(initialSystemPrompt.trim().length > 0
      ? [{ role: "system" as const, content: initialSystemPrompt }]
      : []),
    ...historyForTurn,
    initialUserMsg
  ]
  const newHistoryEntries: Array<ChatMessage> = [initialUserMsg]
  return { expanded, memoryPrefetch, turnMessages, newHistoryEntries }
}
