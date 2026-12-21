/**
 * SystemOne pre-turn routing/briefing/gotchas, model round OTel/cost telemetry,
 * post-turn background diff review & memory extraction/consolidation, and
 * Terminal-Bench container Tactic A/B/C phase monitor & verify-repair helpers.
 */
import {
  CORE_PLUGIN_IDS,
  isBundledCorePluginId
} from "@openagentsinc/shared/core-plugin-catalog.ts"
import { filterTurnAttachmentsByPlugins } from "../plugins/corePromptContributors.ts"
import { execFileSync } from "node:child_process"
import type { DecisionEndpoint } from "@openagentsinc/agent/providers/systemOneDecision.ts"
import type { SessionContainerBinding } from "@openagentsinc/agent/sandbox/containerToolRouter.ts"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { cloudCapabilities } from "#capabilities/cloud"
import { tbenchCapabilities } from "#capabilities/tbench"
import type { OpenAgentsStoredAuth } from "../auth/openagentsAuth.ts"
import type { TurnId } from "../contracts/ids.ts"
import {
  DEFAULT_MAX_REPAIR_PASSES,
  judgeRequirementsDecision,
  type VerificationJudgeResult
} from "../systemone/verification.ts"
import type { DecisionAuditStore, DecisionGateSettings } from "./decisionGate.ts"
import {
  persistHarvestedGotchaToMemory,
  prefetchRelevantMemories,
  scheduleBackgroundConsolidation,
  scheduleTurnMemoryExtraction,
  scheduleTurnMemoryExtractionWithLocalLlm,
  type MemoryPrefetchHandle
} from "../memory/index.ts"
import { isStrictLoopbackUrl } from "../runtime/loopback.ts"
import { formatTaskNotificationsBlock } from "../runtime/taskRuntime.ts"
import { upsertOrPrependLeadingSystemBlock } from "./zeroCoreWireHelpers.ts"
import { harvestGotchaCandidate, runBackgroundDiffRiskReview } from "../systemone/background.ts"
import type {
  ContainerPhaseDecision,
  ContainerPhaseObservation,
  VerifyJudgeDedupState
} from "../systemone/containerTactics.ts"
import { routeTaskExecution } from "../systemone/router.ts"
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
import type { TurnCapabilityShortlistDecision } from "../systemone/router.ts"
import type { NipEvalReceiptV2, ResolvedPluginSnapshot } from "@openagentsinc/shared/plugin-vnext.ts"
import { toWireToolDefinitions, type WorkspaceTool } from "../tools/workspaceTools.ts"
import { estimateHistoryTokens } from "./compaction.ts"
import { resolveActiveDecisionEndpoint } from "./decisionGate.ts"
import { expandPromptFileMentions } from "./instructions.ts"
import { decideMicroCompactMode } from "./microCompact.ts"
import {
  buildAbortedTurnHistoryCommit,
  ChatProviderError,
  ChatTurnEvent,
  isLocalPsionicMetalEndpoint,
  isLocalPsionicQwen4Endpoint,
  PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
  type AbortedTurnCommitResult,
  type ChatEndpoint,
  type ChatMessage,
  type ChatToolCall,
  type ChatUsage,
  type ReasoningEffortProfile
} from "./provider.ts"
import type { StreamTurnOptions, TurnLoopHost } from "./sessionTypes.ts"
import type { SessionTranscriptWriter } from "./transcript.ts"
import type { ExecutedToolCallRecord } from "./turnToolExecutor.ts"

export function buildContainerDiagPrompt(
  heading: string,
  taskSummaryForTactics: string,
  failedReqs: ReadonlyArray<{ readonly requirement: { readonly text: string } }>,
  diffExcerpt: string
): string {
  return [
    heading,
    taskSummaryForTactics,
    "",
    "Failing / unverified requirements:",
    ...failedReqs.map((f, i) => `${i + 1}. ${f.requirement.text}`),
    "",
    "Current diff / code excerpt:",
    diffExcerpt.slice(0, 3_000),
    "",
    "Read any relevant files under `/app` and return exact, concise line-level fixes (keep total response under 3,000 characters: one crisp bullet per bug with file, function, and exact change)."
  ].join("\n")
}

export function recordModelRoundTelemetry(
  host: TurnLoopHost,
  input: {
    readonly endpoint: ChatEndpoint
    readonly turnNumber: number
    readonly round: number
    readonly usage: ChatUsage
  }
): void {
  const costEntry = host.costLedger.recordUsage({
    model: input.endpoint.model,
    provider: input.endpoint.provider,
    inputTokens: input.usage.inputTokens,
    cachedInputTokens: input.usage.cachedInputTokens,
    outputTokens: input.usage.outputTokens
  })
  if (!host.otelExporter.enabled) return
  host.otelExporter.recordSpan({
    name: "psionic.model.round",
    status: "ok",
    attributes: {
      "psionic.model": input.endpoint.model,
      "psionic.provider": input.endpoint.provider,
      "psionic.turn": input.turnNumber,
      "psionic.round": input.round + 1,
      "gen_ai.usage.input_tokens": input.usage.inputTokens,
      "gen_ai.usage.output_tokens": input.usage.outputTokens
    }
  })
  host.otelExporter.recordMetric({
    name: "psionic.tokens.input",
    value: input.usage.inputTokens,
    unit: "tokens",
    attributes: { model: input.endpoint.model, provider: input.endpoint.provider }
  })
  host.otelExporter.recordMetric({
    name: "psionic.tokens.output",
    value: input.usage.outputTokens,
    unit: "tokens",
    attributes: { model: input.endpoint.model, provider: input.endpoint.provider }
  })
  host.otelExporter.recordMetric({
    name: "psionic.cost.usd",
    value: costEntry.estimatedUsd,
    unit: "USD",
    kind: "gauge",
    attributes: { model: input.endpoint.model, provider: input.endpoint.provider }
  })
  void host.otelExporter.flush()
}

export function schedulePostTurnBackgroundTasks(
  host: TurnLoopHost,
  input: {
    readonly turnNumber: number
    readonly userPrompt: string
    readonly finalText: string
    readonly editedFiles: ReadonlyArray<string>
    readonly hadMutationThisTurn: boolean
    readonly hadToolErrorThisTurn: boolean
    readonly lastToolErrorSummary: string
    readonly activeDecisionEndpointForTurn: DecisionEndpoint | undefined
  }
): void {
  const decisionSettings = host.getDecisionSettings()
  const systemOneEnabled =
    host.getActivePluginSnapshot?.().isPluginEnabled(CORE_PLUGIN_IDS.systemOne) !== false
  const shouldScheduleSystemOneReview =
    systemOneEnabled &&
    host.depth === 0 &&
    host.getContainerBinding() === null &&
    input.hadMutationThisTurn &&
    (host.enableBackgroundReviews === true ||
      (host.enableBackgroundReviews !== false && decisionSettings.enabled))
  if (shouldScheduleSystemOneReview) {
    const changedFiles = [...input.editedFiles]
    const reviewCwd = host.getCwd()
    const reviewDecisionEndpoint = input.activeDecisionEndpointForTurn
    const reviewDecisionStore = host.decisionStore
    const reviewBriefing = host.getLastTurnBriefing()
    const turnErrorSummary = input.hadToolErrorThisTurn ? input.lastToolErrorSummary : ""
    const turnFixSummary = input.finalText.slice(0, 180) || "Resolved via workspace edits"
    host.taskRuntime.launchEffectTask({
      kind: "systemone_review",
      label: `Diff risk review (${changedFiles.length} file${changedFiles.length === 1 ? "" : "s"})`,
      ownerAgentId: host.agentId,
      run: ({ appendOutput }) =>
        Effect.gen(function* () {
          let diffText = ""
          try {
            const args =
              changedFiles.length > 0 ? ["diff", "--", ...changedFiles.slice(0, 12)] : ["diff"]
            diffText = execFileSync("git", args, {
              cwd: reviewCwd,
              encoding: "utf8",
              timeout: 2_000,
              stdio: ["ignore", "pipe", "ignore"]
            }).slice(0, 4_000)
          } catch {
            // Workspace may not be a git repository
          }
          if (diffText.trim().length === 0) {
            diffText = `Changed files: ${changedFiles.join(", ") || "(workspace mutation)"}`
          }
          const review = yield* runBackgroundDiffRiskReview(
            reviewDecisionEndpoint,
            {
              diffText,
              changedFiles,
              briefing: reviewBriefing
            },
            decisionSettings,
            reviewDecisionStore
          )
          appendOutput(`${review.summary}\n`)
          const gotcha =
            turnErrorSummary.length > 0
              ? harvestGotchaCandidate({
                  failureSummary: turnErrorSummary,
                  fixSummary: turnFixSummary,
                  targetFiles: changedFiles
                })
              : undefined
          if (gotcha) {
            appendOutput(`Gotcha candidate:\n${gotcha.markdownEntry}\n`)
            if (host.memoryStore.enabled && !host.skipAutoMemory()) {
              persistHarvestedGotchaToMemory(host.memoryStore, gotcha, {
                sessionId: host.workspaceSessionId,
                turnNumber: input.turnNumber
              })
            }
          }
          return {
            ok: true,
            suppressNotification: !review.flagged && gotcha === undefined
          }
        })
    })
  } else if (
    host.depth === 0 &&
    input.hadMutationThisTurn &&
    input.hadToolErrorThisTurn &&
    input.lastToolErrorSummary.length > 0 &&
    host.memoryStore.enabled &&
    !host.skipAutoMemory()
  ) {
    const gotcha = harvestGotchaCandidate({
      failureSummary: input.lastToolErrorSummary,
      fixSummary: input.finalText.slice(0, 180) || "Resolved via workspace edits",
      targetFiles: [...input.editedFiles]
    })
    persistHarvestedGotchaToMemory(host.memoryStore, gotcha, {
      sessionId: host.workspaceSessionId,
      turnNumber: input.turnNumber
    })
  }
  if (host.enableMemoryExtraction && !host.skipAutoMemory() && !host.taskRuntime.isDisposed()) {
    const turnSummary = {
      userPrompt: input.userPrompt,
      assistantResponse: input.finalText,
      sessionId: host.workspaceSessionId,
      turnNumber: input.turnNumber,
      editedFiles: [...input.editedFiles],
      hadToolError: input.hadToolErrorThisTurn
    }
    if (host.enableLocalLlmMemory || host.localLlmMemoryCaller !== undefined) {
      scheduleTurnMemoryExtractionWithLocalLlm(host.taskRuntime, turnSummary, {
        memoryStore: host.memoryStore,
        ownerAgentId: host.agentId,
        endpoint: host.localLlmMemoryCaller ? undefined : host.getEndpoint(),
        callLocalLlm: host.localLlmMemoryCaller,
        retryOptions: host.getBackgroundRetryOptions()
      })
    } else {
      scheduleTurnMemoryExtraction(host.taskRuntime, turnSummary, {
        memoryStore: host.memoryStore,
        ownerAgentId: host.agentId
      })
    }
  }
  if (host.enableMemoryConsolidation && !host.skipAutoMemory() && !host.taskRuntime.isDisposed()) {
    try {
      if (
        !host.getRecordedMemorySessionActivity() &&
        host.memoryStore.listActiveFacts().length > 0
      ) {
        host.setRecordedMemorySessionActivity(true)
        host.memoryConsolidator.recordSessionActivity(host.workspaceSessionId)
      }
      if (host.memoryConsolidator.isEligibleForConsolidation()) {
        const consolidationLocalLlm =
          host.localLlmMemoryCaller !== undefined
            ? { callLocalLlm: host.localLlmMemoryCaller, retryOptions: host.getBackgroundRetryOptions() }
            : host.enableLocalLlmMemory && isStrictLoopbackUrl(host.getEndpoint().baseUrl)
              ? { endpoint: host.getEndpoint(), retryOptions: host.getBackgroundRetryOptions() }
              : undefined
        scheduleBackgroundConsolidation(host.taskRuntime, host.memoryConsolidator, {
          ownerAgentId: host.agentId,
          ...(consolidationLocalLlm !== undefined ? { localLlm: consolidationLocalLlm } : {})
        })
      }
    } catch {
      // Best-effort non-blocking consolidation scheduling
    }
  }
}

export interface TurnPrefixContinuityHost {
  readonly getFrozenSystemPrompt?: (() => string | undefined) | undefined
  readonly getFrozenInlineTools?:
    | (() => ReadonlyArray<ReturnType<typeof toWireToolDefinitions>[number]> | undefined)
    | undefined
  readonly freezeTurn0Prefix?:
    | ((
        sentSystemPrompt: string,
        sentInlineTools: ReadonlyArray<ReturnType<typeof toWireToolDefinitions>[number]>
      ) => void)
    | undefined
  readonly consumeContextDeltaBlock?: (() => string) | undefined
}

export type PrefixAwareTurnLoopHost = TurnLoopHost & TurnPrefixContinuityHost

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
    const systemOneEnabled = pluginState ? pluginState.isPluginEnabled(CORE_PLUGIN_IDS.systemOne) : true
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
    const sharesLocalGpuWithDecision =
      endpoint?.source === "local" &&
      (sessionEndpoint.provider.startsWith("psionic-") || sessionEndpoint.provider === "local")
    const turnOneEndpoint = sharesLocalGpuWithDecision ? undefined : endpoint

    const route = yield* routeTaskExecution(
      turnOneEndpoint,
      {
        userPrompt: input.userPrompt,
        attachedContext:
          input.attachedPaths.length > 0 ? input.expandedPromptForModel : undefined,
        mode: host.getMode(),
        currentEndpoint: sessionEndpoint,
        catalog: host.getCatalog()
      },
      turnOneDecisionSettings,
      host.decisionStore
    )
    host.setLastTaskRoute(route)
    if (route.blockedCloudEgress) {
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

    const allowAutoEndpointSwap = route.localOnlyWall || sessionEndpoint.model === "openagents"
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
        {
          cwd: host.getCwd(),
          userPrompt: input.userPrompt,
          skills: host.getSkills()
        },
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
                content: appendCapabilityShortlistToUserSuffix(msg.content, capabilityShortlist.shortlistBlock)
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

    if (
      host.getFrozenSystemPrompt?.() !== undefined &&
      pluginState?.bareModelMode !== true
    ) {
      const postPrepDelta = host.consumeContextDeltaBlock?.() ?? ""
      if (postPrepDelta.length > 0) {
        if (input.appendUserTurnSuffix) {
          input.appendUserTurnSuffix(postPrepDelta)
        } else {
          for (let idx = input.turnMessages.length - 1; idx >= 0; idx -= 1) {
            const msg = input.turnMessages[idx]!
            if (msg.role === "user") {
              input.turnMessages[idx] = {
                ...msg,
                content: `${msg.content}\n\n${postPrepDelta}`
              }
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

export interface ContainerPreFinishVerifyInput {
  readonly activeBinding: SessionContainerBinding
  readonly activeTurnEndpoint: ChatEndpoint
  readonly activeDecisionEndpointForTurn: DecisionEndpoint | undefined
  readonly userPrompt: string
  readonly taskSummaryForTactics: string
  readonly assistantSnapshot: string
  readonly filesEdited: ReadonlyArray<string>
  readonly latestTestOutput: string
  readonly roundsSinceLastAppEdit: number
  readonly suppressTmpSelftestUntilAppEdit: boolean
  readonly containerVerifyRepairPasses: number
  readonly hybridEscalated: boolean
  readonly verifyJudgeDedupState: VerifyJudgeDedupState
  readonly effectiveTurnBudgetMs: number | undefined
  readonly turnStartedAtMs: number
  readonly signal: AbortSignal | undefined
}

export interface ContainerPreFinishVerifyOutcome {
  readonly shouldRepair: boolean
  readonly repairContent?: string | undefined
  readonly noticeEvent?: ChatTurnEvent | undefined
  readonly hybridEscalated: boolean
}

export function runContainerPreFinishVerifyRepair(
  host: TurnLoopHost,
  input: ContainerPreFinishVerifyInput
): Effect.Effect<ContainerPreFinishVerifyOutcome> {
  return Effect.gen(function* () {
    const decisionSettings = host.getDecisionSettings()
    const evidence = yield* Effect.promise(() =>
      tbenchCapabilities.collectContainerVerificationEvidence(
        input.activeBinding,
        [...input.filesEdited],
        input.latestTestOutput
      )
    )
    const dedupOut = yield* tbenchCapabilities.judgeContainerRequirementsWithDedup(
      input.activeDecisionEndpointForTurn,
      {
        rawPrompt: input.userPrompt,
        assistantFinalText: input.assistantSnapshot,
        evidence,
        repairPass: input.containerVerifyRepairPasses,
        maxRepairPasses: 2,
        roundsSinceLastAppEdit: input.roundsSinceLastAppEdit,
        suppressSelftestProliferation: input.suppressTmpSelftestUntilAppEdit
      },
      input.verifyJudgeDedupState,
      decisionSettings,
      host.decisionStore
    )
    const judge = dedupOut.result
    const remSuffix =
      input.effectiveTurnBudgetMs !== undefined
        ? ` · rem=${Math.round(Math.max(0, input.effectiveTurnBudgetMs - (Date.now() - input.turnStartedAtMs)) / 1000)}s`
        : ""
    const noticeEvent =
      !dedupOut.skippedDuplicate && !judge.fallback
        ? ChatTurnEvent.cases.SystemOneNotice.make({
            component: "verify_judge",
            summary: judge.allSatisfied
              ? `Verified ${judge.verdicts.length}/${judge.verdicts.length} container requirements (diff=${dedupOut.diffHash}${remSuffix}).`
              : `Flagged ${judge.failedRequirements.length}/${judge.verdicts.length} unsatisfied requirements (diff=${dedupOut.diffHash}${remSuffix}) -> repair pass ${input.containerVerifyRepairPasses + 1}/2.`,
            latencyMs: judge.latencyMs,
            fallback: false
          })
        : undefined

    if (!dedupOut.skippedDuplicate && judge.shouldRepair && judge.repairPrompt) {
      let repairContent = judge.repairPrompt
      let hybridEscalated = input.hybridEscalated
      const nextRepairPass = input.containerVerifyRepairPasses + 1
      const persistentMultiReqFailure =
        judge.failedRequirements.length >= 2 && input.roundsSinceLastAppEdit >= 3
      if (
        cloudCapabilities.cloudEnabled &&
        tbenchCapabilities.tacticEnablesHybridDelegate(host.getContainerTacticProfile()) &&
        (nextRepairPass >= 2 || persistentMultiReqFailure) &&
        judge.shouldEscalateDiagnose &&
        !hybridEscalated &&
        host.getCloudAuth()?.accessToken &&
        isLocalPsionicQwen4Endpoint(input.activeTurnEndpoint)
      ) {
        hybridEscalated = true
        const diagText = yield* host.runContainerHybridDiagnosis({
          binding: input.activeBinding,
          diagPrompt: buildContainerDiagPrompt(
            "Diagnose the remaining bugs for this task:",
            input.taskSummaryForTactics,
            judge.failedRequirements,
            evidence.diffOrCodeExcerpt
          ),
          signal: input.signal
        })
        if (diagText.trim().length > 0) {
          repairContent = `${repairContent}\n\n[Specialist Root-Cause Diagnosis]\n${diagText.trim().slice(0, 7_000)}`
        }
      }
      return {
        shouldRepair: true,
        repairContent,
        noticeEvent,
        hybridEscalated
      }
    }

    return {
      shouldRepair: false,
      noticeEvent,
      hybridEscalated: input.hybridEscalated
    }
  })
}

export interface ContainerInLoopTacticsResult {
  readonly lastPhaseTacticRound: number
  readonly nemotronEffortOverride: ReasoningEffortProfile | undefined
  readonly midTurnAuditDone: boolean
  readonly containerVerifyRepairPasses: number
  readonly hybridEscalated: boolean
  readonly markSuppressTmpSelftest: boolean
}

export function runContainerInLoopTacticsAndAudit(
  host: TurnLoopHost,
  input: {
    readonly emitEvent: (event: ChatTurnEvent) => void
    readonly currentContainerBinding: SessionContainerBinding | null
    readonly activeTurnEndpoint: ChatEndpoint
    readonly activeDecisionEndpointForTurn: DecisionEndpoint | undefined
    readonly userPrompt: string
    readonly taskSummaryForTactics: string
    readonly stepZeroInlined: boolean
    readonly lastNonEmptyText: string
    readonly round: number
    readonly effectiveMaxRounds: number
    readonly results: ReadonlyArray<ExecutedToolCallRecord>
    readonly recentToolLabels: ReadonlyArray<string>
    readonly containerFileWrites: number
    readonly consecutiveReadOnlyRounds: number
    readonly consecutiveToolErrors: number
    readonly roundBashFailed: boolean
    readonly totalToolsExecuted: number
    readonly lastPhaseTacticRound: number
    readonly midTurnAuditDone: boolean
    readonly containerVerifyRepairPasses: number
    readonly hybridEscalated: boolean
    readonly verifyJudgeDedupState: VerifyJudgeDedupState
    readonly effectiveTurnBudgetMs: number | undefined
    readonly turnStartedAtMs: number
    readonly signal: AbortSignal | undefined
    readonly telemetrySnap: {
      readonly filesEdited: ReadonlyArray<string>
      readonly editCountsByFile: Readonly<Record<string, number>>
      readonly hasRunSelfTest: boolean
      readonly selftestScriptsWritten: number
      readonly selftestPasses: number
      readonly roundsSinceLastAppEdit: number
      readonly consecutiveIdenticalSelftestFailures: number
      readonly latestTestOutput: string
      readonly suppressTmpSelftestUntilAppEdit: boolean
    }
    readonly roundTelemetry: {
      readonly roundWroteTmpSelftest: boolean
      readonly roundHadAppEdit: boolean
    }
    readonly turnMessagesLength: number
    readonly appendToLastToolMsg: (note: string) => void
  }
): Effect.Effect<ContainerInLoopTacticsResult> {
  return Effect.gen(function* () {
    const decisionSettings = host.getDecisionSettings()
    const containerTacticProfile = host.getContainerTacticProfile()
    let lastPhaseTacticRound = input.lastPhaseTacticRound
    let nemotronEffortOverride: ReasoningEffortProfile | undefined
    let midTurnAuditDone = input.midTurnAuditDone
    let containerVerifyRepairPasses = input.containerVerifyRepairPasses
    let hybridEscalated = input.hybridEscalated
    let markSuppressTmpSelftest = false

    const elapsedFraction = tbenchCapabilities.computeElapsedFraction({
      elapsedMs: Date.now() - input.turnStartedAtMs,
      turnBudgetMs: input.effectiveTurnBudgetMs,
      round: input.round + 1,
      effectiveMaxRounds: input.effectiveMaxRounds
    })
    const phaseObservation: ContainerPhaseObservation = {
      taskSummary: input.taskSummaryForTactics,
      round: input.round + 1,
      stepZeroInlined: input.stepZeroInlined,
      filesEdited: input.telemetrySnap.filesEdited,
      editCountsByFile: input.telemetrySnap.editCountsByFile,
      consecutiveReadOnlyRounds: input.consecutiveReadOnlyRounds,
      consecutiveErrors: input.consecutiveToolErrors,
      recentTools: input.recentToolLabels,
      hasRunSelfTest: input.telemetrySnap.hasRunSelfTest,
      lastToolOk: input.results.every((r) => r.ok),
      selftestScriptsWritten: input.telemetrySnap.selftestScriptsWritten,
      selftestPasses: input.telemetrySnap.selftestPasses,
      roundsSinceLastAppEdit: input.telemetrySnap.roundsSinceLastAppEdit,
      elapsedFraction,
      consecutiveIdenticalSelftestFailures: input.telemetrySnap.consecutiveIdenticalSelftestFailures
    }
    const detWrapUp = tbenchCapabilities.evaluateDeterministicWrapUpSignal(phaseObservation)
    const maxSingleFileEdits = Math.max(0, ...Object.values(input.telemetrySnap.editCountsByFile))
    const cooldownReady = input.round - lastPhaseTacticRound >= 4
    const wrapUpCooldownReady = detWrapUp.selftestThrash && input.round - lastPhaseTacticRound >= 2
    const selftestThrashCandidate =
      input.telemetrySnap.filesEdited.length > 0 &&
      (detWrapUp.selftestThrash ||
        (input.telemetrySnap.selftestScriptsWritten >= 2 &&
          input.telemetrySnap.roundsSinceLastAppEdit >= 3) ||
        (input.telemetrySnap.selftestPasses >= 2 &&
          input.telemetrySnap.roundsSinceLastAppEdit >= 3) ||
        (elapsedFraction >= 0.65 && input.telemetrySnap.hasRunSelfTest))
    const shouldRunPhaseTactic =
      input.currentContainerBinding !== null &&
      tbenchCapabilities.tacticEnablesPhaseEffort(containerTacticProfile) &&
      (wrapUpCooldownReady ||
        (cooldownReady &&
          ((input.containerFileWrites === 0 && input.consecutiveReadOnlyRounds >= 4) ||
            (maxSingleFileEdits >= 3 && !input.telemetrySnap.hasRunSelfTest) ||
            selftestThrashCandidate ||
            input.roundBashFailed ||
            (input.round + 1) % 6 === 0)))
    let tacticDecision: ContainerPhaseDecision | undefined
    if (shouldRunPhaseTactic) {
      lastPhaseTacticRound = input.round
      tacticDecision = yield* tbenchCapabilities.evaluateContainerPhaseTactic(
        input.activeDecisionEndpointForTurn,
        phaseObservation,
        decisionSettings,
        host.decisionStore
      )
      if (tacticDecision.recommendedEffort !== "low" && elapsedFraction < 0.65) {
        nemotronEffortOverride = tacticDecision.recommendedEffort
      }
      if (!tacticDecision.fallback || tacticDecision.selftestThrash) {
        input.emitEvent(
          ChatTurnEvent.cases.SystemOneNotice.make({
            component: "monitor_signal",
            summary: `Nemotron tactic: effort=${tacticDecision.recommendedEffort}${tacticDecision.pivotToEdit ? " · pivot_to_edit" : ""}${tacticDecision.editThrash ? " · break_edit_thrash" : ""}${tacticDecision.needsFullSelftest ? " · write_selftest" : ""}${tacticDecision.selftestThrash ? ` · wrapup(${tacticDecision.wrapUpTrigger}, passes=${input.telemetrySnap.selftestPasses}, sinceEdit=${input.telemetrySnap.roundsSinceLastAppEdit}, elapsed=${Math.round(elapsedFraction * 100)}%)` : ""}`,
            latencyMs: tacticDecision.latencyMs,
            fallback: tacticDecision.fallback
          })
        )
      }
    }
    if (
      input.currentContainerBinding !== null &&
      input.containerFileWrites === 0 &&
      !tacticDecision?.deterministicCue
    ) {
      const elapsedPct = Math.round(elapsedFraction * 100)
      if (elapsedFraction >= 0.72) {
        const remSec =
          input.effectiveTurnBudgetMs !== undefined && input.effectiveTurnBudgetMs > 0
            ? Math.max(1, Math.round((input.effectiveTurnBudgetMs - (Date.now() - input.turnStartedAtMs)) / 1000))
            : undefined
        const remNote = remSec !== undefined ? ` (~${remSec}s left)` : ""
        input.appendToLastToolMsg(
          `[FINAL BUDGET CHECKPOINT · ${elapsedPct}% elapsed${remNote}, 0 files written] ` +
            "Stop further exploration immediately. Write your best solution / candidate answers to the requested target output file now and run a quick check."
        )
      } else if (
        input.consecutiveReadOnlyRounds >= 5 &&
        (input.consecutiveReadOnlyRounds === 5 || (input.consecutiveReadOnlyRounds - 5) % 4 === 0)
      ) {
        input.appendToLastToolMsg(
          `[Container Checkpoint · ${elapsedPct}% budget] ${input.consecutiveReadOnlyRounds} tool rounds elapsed with 0 file edits/writes. ` +
            "Stop repetitive shell probing — run a single concise script to finish analysis, write/edit the requested target files now, and verify in /tmp."
        )
      }
    }

    const phaseWrapUpTriggered = tacticDecision?.selftestThrash === true || detWrapUp.selftestThrash
    const inLoopAuditDue =
      input.currentContainerBinding !== null &&
      input.telemetrySnap.filesEdited.length > 0 &&
      tbenchCapabilities.tacticEnablesVerifyRepair(containerTacticProfile) &&
      decisionSettings.enabled &&
      input.verifyJudgeDedupState.auditPassesUsed < input.verifyJudgeDedupState.maxAuditPasses &&
      containerVerifyRepairPasses < 2 &&
      input.turnMessagesLength > 0 &&
      (phaseWrapUpTriggered ||
        (!midTurnAuditDone && elapsedFraction >= 0.65) ||
        (!midTurnAuditDone && input.totalToolsExecuted >= 12))

    if (
      tacticDecision?.deterministicCue &&
      !(tacticDecision.selftestThrash && inLoopAuditDue)
    ) {
      input.appendToLastToolMsg(tacticDecision.deterministicCue)
    }

    if (inLoopAuditDue && input.currentContainerBinding) {
      midTurnAuditDone = true
      const binding = input.currentContainerBinding
      const evidence = yield* Effect.promise(() =>
        tbenchCapabilities.collectContainerVerificationEvidence(
          binding,
          [...input.telemetrySnap.filesEdited],
          input.telemetrySnap.latestTestOutput
        )
      )
      const dedupOut = yield* tbenchCapabilities.judgeContainerRequirementsWithDedup(
        input.activeDecisionEndpointForTurn,
        {
          rawPrompt: input.userPrompt,
          assistantFinalText: input.lastNonEmptyText,
          evidence,
          repairPass: containerVerifyRepairPasses,
          maxRepairPasses: 2,
          roundsSinceLastAppEdit: input.telemetrySnap.roundsSinceLastAppEdit,
          suppressSelftestProliferation:
            phaseWrapUpTriggered || input.telemetrySnap.suppressTmpSelftestUntilAppEdit
        },
        input.verifyJudgeDedupState,
        decisionSettings,
        host.decisionStore
      )
      const judge = dedupOut.result
      const remSuffix =
        input.effectiveTurnBudgetMs !== undefined
          ? ` · rem=${Math.round(Math.max(0, input.effectiveTurnBudgetMs - (Date.now() - input.turnStartedAtMs)) / 1000)}s`
          : ""
      if (dedupOut.skippedDuplicate) {
        if (phaseWrapUpTriggered) {
          if (judge.allSatisfied) {
            input.appendToLastToolMsg(tbenchCapabilities.CONTAINER_FINALIZE_CUE)
          } else if (input.telemetrySnap.suppressTmpSelftestUntilAppEdit) {
            input.appendToLastToolMsg(
              `[System One Wrap-Up] ${tbenchCapabilities.CONTAINER_SUPPRESS_TMP_SELFTEST_CUE}`
            )
          }
        }
      } else {
        if (!judge.fallback) {
          input.emitEvent(
            ChatTurnEvent.cases.SystemOneNotice.make({
              component: "verify_judge",
              summary: judge.allSatisfied
                ? `${phaseWrapUpTriggered ? "Wrap-up" : "Mid-turn"} audit (diff=${dedupOut.diffHash}${remSuffix}): ${judge.verdicts.length}/${judge.verdicts.length} requirements verified${phaseWrapUpTriggered ? " -> finalize cue injected." : "."}`
                : `${phaseWrapUpTriggered ? "Wrap-up" : "Mid-turn"} audit (diff=${dedupOut.diffHash}${remSuffix}): ${judge.failedRequirements.length}/${judge.verdicts.length} requirements unverified (escalateP=${judge.escalateProbability.toFixed(2)}) -> repair pass ${containerVerifyRepairPasses + 1}/2.`,
              latencyMs: judge.latencyMs,
              fallback: false
            })
          )
        }
        if (!judge.allSatisfied && judge.repairPrompt) {
          containerVerifyRepairPasses += 1
          markSuppressTmpSelftest = true
          nemotronEffortOverride = "medium"
          let auditNote = judge.repairPrompt
          if (
            cloudCapabilities.cloudEnabled &&
            tbenchCapabilities.tacticEnablesHybridDelegate(containerTacticProfile) &&
            judge.shouldEscalateDiagnose &&
            !hybridEscalated &&
            host.getCloudAuth()?.accessToken &&
            isLocalPsionicQwen4Endpoint(input.activeTurnEndpoint)
          ) {
            hybridEscalated = true
            const diagStart = Date.now()
            const diagText = yield* host.runContainerHybridDiagnosis({
              binding,
              diagPrompt: buildContainerDiagPrompt(
                "Diagnose the remaining bugs in `/app` for this task:",
                input.taskSummaryForTactics,
                judge.failedRequirements,
                evidence.diffOrCodeExcerpt
              ),
              signal: input.signal
            })
            if (diagText.trim().length > 0) {
              input.emitEvent(
                ChatTurnEvent.cases.SystemOneNotice.make({
                  component: "escalation",
                  summary: `Nemotron-gated read-only Neon diagnosis delivered (${diagText.length} chars) -> local PQ4A executing fixes.`,
                  latencyMs: Date.now() - diagStart,
                  fallback: false
                })
              )
              auditNote = `${auditNote}\n\n[Specialist Root-Cause Diagnosis]\n${diagText.trim().slice(0, 7_000)}`
            }
          }
          input.appendToLastToolMsg(auditNote)
        } else if (
          judge.allSatisfied &&
          (phaseWrapUpTriggered ||
            (elapsedFraction >= 0.65 && input.telemetrySnap.selftestPasses >= 1))
        ) {
          input.appendToLastToolMsg(
            judge.fallback && detWrapUp.wrapUpTrigger === "identical_failure_thrash"
              ? (detWrapUp.deterministicCue ?? tbenchCapabilities.CONTAINER_FINALIZE_CUE)
              : tbenchCapabilities.CONTAINER_FINALIZE_CUE
          )
        }
      }
    } else if (
      input.currentContainerBinding !== null &&
      input.roundTelemetry.roundWroteTmpSelftest &&
      !input.roundTelemetry.roundHadAppEdit &&
      input.telemetrySnap.suppressTmpSelftestUntilAppEdit
    ) {
      input.appendToLastToolMsg(
        `[System One Wrap-Up] ${tbenchCapabilities.CONTAINER_SUPPRESS_TMP_SELFTEST_CUE}`
      )
    }

    return {
      lastPhaseTacticRound,
      nemotronEffortOverride,
      midTurnAuditDone,
      containerVerifyRepairPasses,
      hybridEscalated,
      markSuppressTmpSelftest
    }
  })
}

export function persistAbortedTurnTranscript(input: {
  readonly transcript: SessionTranscriptWriter
  readonly turnNumber: number
  readonly turnId: TurnId
  readonly abortedCommit: AbortedTurnCommitResult
  readonly transcriptRecordedToolCallIds: Set<string>
}): void {
  let committedRound = 0
  let idx = 0
  const committedMsgs = input.abortedCommit.committedMessages
  while (idx < committedMsgs.length) {
    const msg = committedMsgs[idx]!
    if (msg.role !== "assistant") {
      idx += 1
      continue
    }
    committedRound += 1
    if (msg.toolCalls && msg.toolCalls.length > 0) {
      const toolMsgById = new Map<string, ChatMessage>()
      let scan = idx + 1
      while (scan < committedMsgs.length && committedMsgs[scan]!.role === "tool") {
        const tMsg = committedMsgs[scan]!
        if (tMsg.toolCallId) toolMsgById.set(tMsg.toolCallId, tMsg)
        scan += 1
      }
      let wroteAssistantHeader = msg.toolCalls.some((c) =>
        input.transcriptRecordedToolCallIds.has(c.id)
      )
      for (const call of msg.toolCalls) {
        if (input.transcriptRecordedToolCallIds.has(call.id)) continue
        const toolMsg = toolMsgById.get(call.id)
        input.transcript.recordToolCall({
          turn: input.turnNumber,
          turnId: input.turnId,
          round: committedRound,
          id: call.id,
          name: call.name,
          arguments: call.arguments,
          summary: "",
          deduped: false,
          ok: false,
          preview: "interrupted",
          durationMs: 0,
          content: toolMsg?.content ?? "[Request interrupted by user for tool use]",
          ...(!wroteAssistantHeader && msg.content.length > 0
            ? { assistantContent: msg.content }
            : {}),
          ...(!wroteAssistantHeader && msg.reasoningContent
            ? { assistantReasoning: msg.reasoningContent }
            : {}),
          ...(!wroteAssistantHeader && msg.thoughtSignature
            ? { assistantThoughtSignature: msg.thoughtSignature }
            : {}),
          ...(!wroteAssistantHeader && msg.thoughtSignatureModelId
            ? { assistantThoughtSignatureModelId: msg.thoughtSignatureModelId }
            : {}),
          ...(call.thoughtSignature ? { callThoughtSignature: call.thoughtSignature } : {}),
          ...(call.thoughtSignatureModelId
            ? { callThoughtSignatureModelId: call.thoughtSignatureModelId }
            : {})
        })
        wroteAssistantHeader = true
        input.transcriptRecordedToolCallIds.add(call.id)
      }
      idx = scan
      continue
    }
    if (
      msg.content.trim().length > 0 ||
      (msg.reasoningContent && msg.reasoningContent.trim().length > 0)
    ) {
      input.transcript.recordAssistantTurn({
        turn: input.turnNumber,
        turnId: input.turnId,
        text: msg.content,
        reasoning: msg.reasoningContent ?? "",
        rounds: committedRound,
        forcedSynthesis: false
      })
    }
    idx += 1
  }
  input.transcript.flushSync()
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
    readonly commitPartialOnAbort: boolean | undefined
    readonly totalInput: number
    readonly totalOutput: number
    readonly totalCachedInput?: number | undefined
    readonly transcriptRecordedToolCallIds: Set<string>
  }
): void {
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
      : {})
  })
  host.setLastAbortedTurnCommit(abortedCommit)
  const isAbortTermination = input.signalAborted || !input.turnFailedNonAbort
  const shouldCommitDirectly =
    (host.commitAbortedTurns || input.commitPartialOnAbort === true) &&
    isAbortTermination &&
    abortedCommit.preservedPartialAssistant &&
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
    : {
        promptForModel: userPrompt,
        mentions: [],
        attachedPaths: [],
        warnings: []
      }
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
        host.todoStore.list().map((t) => ({
          id: t.id,
          content: t.content,
          status: t.status
        }))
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
        ? host.todoStore.list().map((t) => ({
            id: t.id,
            content: t.content,
            status: t.status,
            priority: t.priority
          }))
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
      : {
          role: "user",
          content: initialUserPromptForModel,
          provenance: "UserAuthored"
        }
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
  return {
    expanded,
    memoryPrefetch,
    turnMessages,
    newHistoryEntries
  }
}

export function runSessionPostTurnVerification(
  deps: {
    readonly cwd: string
    readonly cloudAuth: OpenAgentsStoredAuth | undefined
    readonly decisionSettings: DecisionGateSettings
    readonly decisionStore: DecisionAuditStore
    readonly getRepairCount: () => number
    readonly incrementRepairCount: () => void
  },
  input: {
    readonly objective: string
    readonly assistantReply: string
    readonly allowCommands?: boolean | undefined
    readonly benchmarkCmd?: string | undefined
    readonly maxRepairPasses?: number | undefined
  }
): Effect.Effect<VerificationJudgeResult> {
  return Effect.gen(function* () {
    const endpoint = deps.decisionSettings.enabled
      ? yield* resolveActiveDecisionEndpoint(deps.decisionSettings, {
          cloudOrigin: deps.cloudAuth?.origin,
          cloudApiKey: deps.cloudAuth?.accessToken
        })
      : undefined
    const result = yield* judgeRequirementsDecision(
      endpoint,
      {
        objective: input.objective,
        cwd: deps.cwd,
        assistantReply: input.assistantReply,
        allowCommands: input.allowCommands,
        benchmarkCmd: input.benchmarkCmd,
        repairAttemptsUsed: deps.getRepairCount(),
        maxRepairPasses: input.maxRepairPasses ?? DEFAULT_MAX_REPAIR_PASSES
      },
      deps.decisionSettings,
      deps.decisionStore
    )
    if (result.shouldRepair) deps.incrementRepairCount()
    return result
  })
}

export function runSessionContainerHybridDiagnosis(
  deps: {
    readonly cloudAuth: OpenAgentsStoredAuth | undefined
    readonly baseTools: ReadonlyArray<WorkspaceTool>
    readonly cwd: string
    readonly createDiagSession: (input: {
      readonly diagEndpoint: ChatEndpoint
      readonly systemPrompt: string
      readonly cloudAuth: OpenAgentsStoredAuth
      readonly readOnlyContainerTools: ReadonlyArray<WorkspaceTool>
      readonly cwd: string
    }) => {
      bindContainer(binding: SessionContainerBinding): void
      streamTurn(
        prompt: string,
        opts: { readonly signal?: AbortSignal | undefined }
      ): Stream.Stream<ChatTurnEvent, ChatProviderError>
    }
  },
  input: {
    readonly binding: SessionContainerBinding
    readonly diagPrompt: string
    readonly signal?: AbortSignal | undefined
  }
): Effect.Effect<string> {
  return Effect.gen(function* () {
    if (!deps.cloudAuth?.accessToken) return ""
    const diagEndpoint: ChatEndpoint = {
      provider: "openagents",
      protocol: "openai",
      baseUrl: `${deps.cloudAuth.origin.replace(/\/+$/, "")}/api/v1`,
      model: "google/gemini-4-neon",
      apiKey: deps.cloudAuth.accessToken
    }
    const diagSession = deps.createDiagSession({
      diagEndpoint,
      systemPrompt:
        "You are a concise read-only senior debugging specialist. Inspect the container files and failing requirements, and output a crisp, exact, line-level root-cause checklist of the remaining bugs and exact fixes needed. Do not modify files.",
      cloudAuth: deps.cloudAuth,
      readOnlyContainerTools: deps.baseTools.filter((t) => t.readOnly),
      cwd: deps.cwd
    })
    diagSession.bindContainer(input.binding)
    let diagText = ""
    yield* diagSession.streamTurn(input.diagPrompt, { signal: input.signal }).pipe(
      Stream.runForEach((ev) =>
        Effect.sync(() => {
          if (ev._tag === "Delta") diagText += ev.text
        })
      ),
      Effect.catch(() => Effect.void)
    )
    return diagText
  })
}

export interface SessionTurnLoopTarget {
  getAgentId(): TurnLoopHost["agentId"]
  getApiTimeoutMs(): TurnLoopHost["apiTimeoutMs"]
  getWorktreeRoot(): TurnLoopHost["worktreeRoot"]
  getTurnSnapshots(): TurnLoopHost["turnSnapshots"]
  getTaskRuntime(): TurnLoopHost["taskRuntime"]
  getTurnAttachmentTracker(): TurnLoopHost["turnAttachmentTracker"]
  getTodoStore(): TurnLoopHost["todoStore"]
  getFileStateCache(): TurnLoopHost["fileStateCache"]
  getMicroCompactState(): TurnLoopHost["microCompactState"]
  getMemoryStore(): TurnLoopHost["memoryStore"]
  getMemoryConsolidator(): TurnLoopHost["memoryConsolidator"]
  getNestedInstructionTracker(): TurnLoopHost["nestedInstructionTracker"]
  getLspBridge(): TurnLoopHost["lspBridge"]
  getContentReplacementState(): TurnLoopHost["contentReplacementState"]
  getPromptCacheTracker(): TurnLoopHost["promptCacheTracker"]
  getCostLedger(): TurnLoopHost["costLedger"]
  getOtelExporter(): TurnLoopHost["otelExporter"]
  getSessionId(): ReturnType<TurnLoopHost["getSessionId"]>
  getCwd(): string
  getAdditionalDirs(): ReturnType<TurnLoopHost["getAdditionalDirs"]>
  getEndpoint(): ReturnType<TurnLoopHost["getEndpoint"]>
  getCatalog(): ReturnType<TurnLoopHost["getCatalog"]>
  getMode(): ReturnType<TurnLoopHost["getMode"]>
  getCloudAuth(): ReturnType<TurnLoopHost["getCloudAuth"]>
  getReasoningEffort(): ReturnType<TurnLoopHost["getReasoningEffort"]>
  getPermissionMode(): ReturnType<TurnLoopHost["getPermissionMode"]>
  setPermissionMode: TurnLoopHost["setPermissionMode"]
  addPermissionRule: TurnLoopHost["addPermissionRule"]
  removePermissionRule: TurnLoopHost["removePermissionRule"]
  addSessionAllowRule: TurnLoopHost["addSessionAllowRule"]
  evaluateToolPermission: TurnLoopHost["evaluateToolPermission"]
  isCoordinatorMode(): boolean
  getContainerBinding(): ReturnType<TurnLoopHost["getContainerBinding"]>
  getContainerTacticProfile(): ReturnType<TurnLoopHost["getContainerTacticProfile"]>
  getDecisionSettings(): ReturnType<TurnLoopHost["getDecisionSettings"]>
  getLastTurnBriefing(): ReturnType<TurnLoopHost["getLastTurnBriefing"]>
  getPinnedGotchas(): ReturnType<TurnLoopHost["getPinnedGotchas"]>
  getSkills(): ReturnType<TurnLoopHost["getSkills"]>
  isWorkspaceTrusted(): boolean
  getTrustedSkills(): ReturnType<TurnLoopHost["getTrustedSkills"]>
  getResolvedSystemPrompt(): string
  getEffectiveContextWindowTokens(): number
  getRetryOptionsForEndpoint: TurnLoopHost["getRetryOptionsForEndpoint"]
  getBackgroundRetryOptions: TurnLoopHost["getBackgroundRetryOptions"]
  getBareIsolation(): { readonly skipInstructions: boolean; readonly skipAutoMemory: boolean }
  getAdmittedPlugins?(): ReturnType<NonNullable<TurnLoopHost["getAdmittedPlugins"]>>
  getActivePluginSnapshot?(): ReturnType<NonNullable<TurnLoopHost["getActivePluginSnapshot"]>>
  isInHistorySelectToolsEnabled?(): boolean
  beginTurnProvenance?(): void
  recordCapabilityProvenance?: TurnLoopHost["recordCapabilityProvenance"]
  finalizeTurnProvenance?: TurnLoopHost["finalizeTurnProvenance"]
  getContextNotesStore?(): TurnLoopHost["contextNotesStore"]
  consumeModelSwitchRecalibrationNotice?(): string | undefined
  getFrozenSystemPrompt?(): string | undefined
  getFrozenInlineTools?():
    | ReadonlyArray<ReturnType<typeof toWireToolDefinitions>[number]>
    | undefined
  freezeTurn0Prefix?(
    sentSystemPrompt: string,
    sentInlineTools: ReadonlyArray<ReturnType<typeof toWireToolDefinitions>[number]>
  ): void
  consumeContextDeltaBlock?(): string
}

type PublicTurnLoopHostKeys =
  | "agentId"
  | "apiTimeoutMs"
  | "worktreeRoot"
  | "turnSnapshots"
  | "taskRuntime"
  | "turnAttachmentTracker"
  | "todoStore"
  | "fileStateCache"
  | "microCompactState"
  | "memoryStore"
  | "memoryConsolidator"
  | "nestedInstructionTracker"
  | "lspBridge"
  | "contentReplacementState"
  | "promptCacheTracker"
  | "costLedger"
  | "otelExporter"
  | "getSessionId"
  | "getCwd"
  | "getAdditionalDirs"
  | "getEndpoint"
  | "getCatalog"
  | "getMode"
  | "getCloudAuth"
  | "getReasoningEffort"
  | "getPermissionMode"
  | "setPermissionMode"
  | "addPermissionRule"
  | "removePermissionRule"
  | "addSessionAllowRule"
  | "evaluateToolPermission"
  | "getCoordinatorMode"
  | "getContainerBinding"
  | "getContainerTacticProfile"
  | "getDecisionSettings"
  | "getLastTurnBriefing"
  | "getPinnedGotchas"
  | "getSkills"
  | "isWorkspaceTrusted"
  | "getTrustedSkills"
  | "getSystemPrompt"
  | "getEffectiveContextWindowTokens"
  | "getRetryOptionsForEndpoint"
  | "getBackgroundRetryOptions"
  | "skipInstructions"
  | "skipAutoMemory"

export function buildSessionTurnLoopHost(
  session: SessionTurnLoopTarget,
  priv: Omit<TurnLoopHost, PublicTurnLoopHostKeys>
): PrefixAwareTurnLoopHost {
  return {
    ...priv,
    agentId: session.getAgentId(),
    apiTimeoutMs: session.getApiTimeoutMs(),
    worktreeRoot: session.getWorktreeRoot(),
    turnSnapshots: session.getTurnSnapshots(),
    taskRuntime: session.getTaskRuntime(),
    turnAttachmentTracker: session.getTurnAttachmentTracker(),
    todoStore: session.getTodoStore(),
    fileStateCache: session.getFileStateCache(),
    microCompactState: session.getMicroCompactState(),
    memoryStore: session.getMemoryStore(),
    memoryConsolidator: session.getMemoryConsolidator(),
    nestedInstructionTracker: session.getNestedInstructionTracker(),
    lspBridge: session.getLspBridge(),
    contentReplacementState: session.getContentReplacementState(),
    promptCacheTracker: session.getPromptCacheTracker(),
    costLedger: session.getCostLedger(),
    otelExporter: session.getOtelExporter(),
    getSessionId: () => session.getSessionId(),
    getCwd: () => session.getCwd(),
    getAdditionalDirs: () => session.getAdditionalDirs(),
    getEndpoint: () => session.getEndpoint(),
    getCatalog: () => session.getCatalog(),
    getMode: () => session.getMode(),
    getCloudAuth: () => session.getCloudAuth(),
    getReasoningEffort: () => session.getReasoningEffort(),
    getPermissionMode: () => session.getPermissionMode(),
    setPermissionMode: (mode) => session.setPermissionMode(mode),
    addPermissionRule: (rule) => session.addPermissionRule(rule),
    removePermissionRule: (rule) => session.removePermissionRule(rule),
    addSessionAllowRule: (toolName, pattern) => session.addSessionAllowRule(toolName, pattern),
    evaluateToolPermission: (toolName, opts) => session.evaluateToolPermission(toolName, opts),
    getCoordinatorMode: () => session.isCoordinatorMode(),
    getContainerBinding: () => session.getContainerBinding(),
    getContainerTacticProfile: () => session.getContainerTacticProfile(),
    getDecisionSettings: () => session.getDecisionSettings(),
    getLastTurnBriefing: () => session.getLastTurnBriefing(),
    getPinnedGotchas: () => session.getPinnedGotchas(),
    getSkills: () => session.getSkills(),
    isWorkspaceTrusted: () => session.isWorkspaceTrusted(),
    getTrustedSkills: () => session.getTrustedSkills(),
    getSystemPrompt: () => session.getResolvedSystemPrompt(),
    getEffectiveContextWindowTokens: () => session.getEffectiveContextWindowTokens(),
    getRetryOptionsForEndpoint: (ep) => session.getRetryOptionsForEndpoint(ep),
    getBackgroundRetryOptions: () => session.getBackgroundRetryOptions(),
    skipInstructions: () => session.getBareIsolation().skipInstructions,
    skipAutoMemory: () => session.getBareIsolation().skipAutoMemory,
    ...(session.getAdmittedPlugins
      ? { getAdmittedPlugins: () => session.getAdmittedPlugins!() }
      : {}),
    ...(session.getActivePluginSnapshot
      ? { getActivePluginSnapshot: () => session.getActivePluginSnapshot!() }
      : {}),
    ...(session.isInHistorySelectToolsEnabled
      ? { isInHistorySelectToolsEnabled: () => session.isInHistorySelectToolsEnabled!() }
      : {}),
    ...(session.beginTurnProvenance
      ? { beginTurnProvenance: () => session.beginTurnProvenance!() }
      : {}),
    ...(session.recordCapabilityProvenance
      ? { recordCapabilityProvenance: (item) => session.recordCapabilityProvenance!(item) }
      : {}),
    ...(session.finalizeTurnProvenance
      ? { finalizeTurnProvenance: () => session.finalizeTurnProvenance!() }
      : {}),
    ...(session.getContextNotesStore
      ? { contextNotesStore: session.getContextNotesStore() }
      : {}),
    ...(session.consumeModelSwitchRecalibrationNotice
      ? {
          consumeModelSwitchRecalibrationNotice: () =>
            session.consumeModelSwitchRecalibrationNotice!()
        }
      : {}),
    ...(session.getFrozenSystemPrompt
      ? { getFrozenSystemPrompt: () => session.getFrozenSystemPrompt!() }
      : {}),
    ...(session.getFrozenInlineTools
      ? { getFrozenInlineTools: () => session.getFrozenInlineTools!() }
      : {}),
    ...(session.freezeTurn0Prefix
      ? {
          freezeTurn0Prefix: (sentSystemPrompt, sentInlineTools) =>
            session.freezeTurn0Prefix!(sentSystemPrompt, sentInlineTools)
        }
      : {}),
    ...(session.consumeContextDeltaBlock
      ? { consumeContextDeltaBlock: () => session.consumeContextDeltaBlock!() }
      : {})
  }
}
