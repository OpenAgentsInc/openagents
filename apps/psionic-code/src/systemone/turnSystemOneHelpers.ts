/**
 * Layer 2 — System One turn telemetry, background diff risk review & memory extraction,
 * post-turn verification judge, and `TurnLoopHost` adapter helpers.
 */
import { execFileSync } from "node:child_process"
import type { DecisionEndpoint } from "@openagentsinc/agent/providers/systemOneDecision.ts"
import { CORE_PLUGIN_IDS } from "@openagentsinc/shared/core-plugin-catalog.ts"
import * as Effect from "effect/Effect"
import type { OpenAgentsStoredAuth } from "../auth/openagentsAuth.ts"
import type { SessionDelegationHost } from "../capabilities/delegates.types.ts"
import { resolveActiveDecisionEndpoint } from "../chat/decisionGate.ts"
import type { ChatEndpoint, ChatUsage } from "../chat/provider.ts"
import type { TurnLoopHost } from "../chat/sessionTypes.ts"
import {
  persistHarvestedGotchaToMemory,
  scheduleBackgroundConsolidation,
  scheduleTurnMemoryExtraction,
  scheduleTurnMemoryExtractionWithLocalLlm
} from "../memory/index.ts"
import { isStrictLoopbackUrl } from "../runtime/loopback.ts"
import type { toWireToolDefinitions } from "../tools/workspaceTools.ts"
import {
  harvestGotchaCandidate,
  runBackgroundDiffRiskReview,
  shouldHarvestGotchaCandidate
} from "./background.ts"
import type { DecisionAuditStore, DecisionGateSettings } from "./decisionAuditStore.ts"
import {
  DEFAULT_MAX_REPAIR_PASSES,
  judgeRequirementsDecision,
  type VerificationJudgeResult
} from "./verification.ts"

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
  readonly getDelegationHost?: (() => SessionDelegationHost | undefined) | undefined
}

export type PrefixAwareTurnLoopHost = TurnLoopHost & TurnPrefixContinuityHost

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
    const changedFiles = input.editedFiles.filter((f) => f !== "/app" && f.trim().length > 0)
    const reviewCwd = host.getCwd()
    const reviewDecisionEndpoint = input.activeDecisionEndpointForTurn
    const reviewDecisionStore = host.decisionStore
    const reviewBriefing = host.getLastTurnBriefing()
    const turnErrorSummary = input.hadToolErrorThisTurn ? input.lastToolErrorSummary : ""
    const firstFixLine =
      input.finalText
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l.length > 0 && !l.startsWith("#")) ?? ""
    const turnFixSummary = firstFixLine.slice(0, 180) || "Resolved via workspace edits"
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
          } catch {}
          if (diffText.trim().length === 0) {
            diffText = `Changed files: ${changedFiles.join(", ") || "(workspace mutation)"}`
          }
          const review = yield* runBackgroundDiffRiskReview(
            reviewDecisionEndpoint,
            { diffText, changedFiles, briefing: reviewBriefing },
            decisionSettings,
            reviewDecisionStore
          )
          appendOutput(`${review.summary}\n`)
          const gotcha =
            turnErrorSummary.length > 0 &&
            shouldHarvestGotchaCandidate({
              failureSummary: turnErrorSummary,
              fixSummary: turnFixSummary
            })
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
          return { ok: true, suppressNotification: !review.flagged && gotcha === undefined }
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
    const fallbackFixSummary =
      (input.finalText
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l.length > 0 && !l.startsWith("#")) ?? ""
      ).slice(0, 180) || "Resolved via workspace edits"
    if (
      shouldHarvestGotchaCandidate({
        failureSummary: input.lastToolErrorSummary,
        fixSummary: fallbackFixSummary
      })
    ) {
      const targetFiles =
        host.getContainerBinding() === null
          ? input.editedFiles.filter((f) => f !== "/app" && f.trim().length > 0)
          : [...input.editedFiles]
      const gotcha = harvestGotchaCandidate({
        failureSummary: input.lastToolErrorSummary,
        fixSummary: fallbackFixSummary,
        targetFiles
      })
      persistHarvestedGotchaToMemory(host.memoryStore, gotcha, {
        sessionId: host.workspaceSessionId,
        turnNumber: input.turnNumber
      })
    }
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
            ? {
                callLocalLlm: host.localLlmMemoryCaller,
                retryOptions: host.getBackgroundRetryOptions()
              }
            : host.enableLocalLlmMemory && isStrictLoopbackUrl(host.getEndpoint().baseUrl)
              ? { endpoint: host.getEndpoint(), retryOptions: host.getBackgroundRetryOptions() }
              : undefined
        scheduleBackgroundConsolidation(host.taskRuntime, host.memoryConsolidator, {
          ownerAgentId: host.agentId,
          ...(consolidationLocalLlm !== undefined ? { localLlm: consolidationLocalLlm } : {})
        })
      }
    } catch {}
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
  applyTurnCapabilityProvenance?: TurnLoopHost["applyTurnCapabilityProvenance"]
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
  getDelegationHost?(): SessionDelegationHost | undefined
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
    ...(session.applyTurnCapabilityProvenance
      ? { applyTurnCapabilityProvenance: (items) => session.applyTurnCapabilityProvenance!(items) }
      : {}),
    ...(session.getContextNotesStore ? { contextNotesStore: session.getContextNotesStore() } : {}),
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
      : {}),
    ...(session.getDelegationHost
      ? { getDelegationHost: () => session.getDelegationHost!() }
      : {})
  }
}
