/**
 * Zero-network `--max-budget-usd` pre-flight refusal helper (#15033).
 *
 * Evaluates whether the initial headless turn already exceeds `--max-budget-usd`
 * using an offline provisional selection BEFORE `resolveChatSelection(...)` so
 * impossible budgets fail locally with 0 network connections (no `/api/v1/models`
 * catalog fetch or `/api/auth/refresh` to `openagents.com`).
 */
import { resolveOfflinePreflightChatSelection } from "../../chat/provider.ts"
import { ChatSession } from "../../chat/session.ts"
import type { ChatSessionOptions } from "../../chat/sessionTypes.ts"
import type { LoadedSession } from "../../chat/transcript.ts"
import type {
  HeadlessBudgetState,
  HeadlessJsonResult,
  HeadlessNdjsonEvent,
  HeadlessUsage,
  HeadlessWorktreeInfo
} from "../../modes/streamJsonProtocol.ts"
import {
  HEADLESS_SCHEMA_VERSION,
  estimateUsageCostUsd,
  formatHeadlessWorktreeNotice,
  type HeadlessRunOptions
} from "./observersAndSlash.ts"

export interface OfflinePreflightBudgetCheckInput {
  readonly options: HeadlessRunOptions
  readonly effectiveCwd: string
  readonly combinedPrompt: string
  readonly maxBudgetUsdCap: number
  readonly maxTurnsCap: number | undefined
  readonly loadedJsonSchema:
    | { readonly schema: Record<string, unknown>; readonly rawSchemaJson: string }
    | undefined
  readonly loadedSession: LoadedSession | undefined
  readonly normalizedExplicitSystemPrompt: string | undefined
  readonly sessionInitOptions: ChatSessionOptions
  readonly formatPromptWithSchema: (prompt: string) => string
  readonly isJsonEnvelope: boolean
  readonly isStreamJson: boolean
  readonly emitJsonEnvelope: (envelope: HeadlessJsonResult) => void
  readonly emitNdjson: (event: HeadlessNdjsonEvent) => void
  readonly writeStderr: (chunk: string) => void
  readonly resolveWorktreeOnExit: (exitCode: number) => HeadlessWorktreeInfo | undefined
}

export async function tryRefusePreflightBudgetOffline(
  input: OfflinePreflightBudgetCheckInput
): Promise<boolean> {
  const { options, maxBudgetUsdCap } = input
  const offlineSelection = await resolveOfflinePreflightChatSelection({
    mode: options.mode,
    baseUrl: options.baseUrl,
    model: options.model,
    apiKey: options.apiKey,
    homeDir: options.homeDir,
    fetchImpl: options.fetchImpl
  })
  if (offlineSelection === undefined) {
    return false
  }

  const preflightSession = new ChatSession(
    offlineSelection.endpoint,
    input.normalizedExplicitSystemPrompt,
    offlineSelection.catalog,
    offlineSelection.mode,
    offlineSelection.cloudAuth,
    undefined,
    input.effectiveCwd,
    undefined,
    input.sessionInitOptions
  )
  try {
    if (input.loadedJsonSchema) {
      preflightSession.setToolSurfaceMode("all")
    }
    if (input.loadedSession) {
      preflightSession.restoreLoadedSession(input.loadedSession, undefined)
    }
    let preflightPrompt = input.combinedPrompt
    if (options.goal) {
      const objective = options.goal.trim()
      preflightPrompt =
        input.combinedPrompt.trim().length > 0 && input.combinedPrompt.trim() !== objective
          ? `${input.combinedPrompt.trim()}\n\n<goal_objective>\n${objective}\n</goal_objective>`
          : `Pursue and verify the following thread goal until every requirement is proven complete, then call \`update_goal({ status: "complete" })\`:\n\n<goal_objective>\n${objective}\n</goal_objective>`
    }
    if (input.loadedJsonSchema && preflightPrompt.trim().length > 0) {
      preflightPrompt = input.formatPromptWithSchema(preflightPrompt)
    }
    const preflightEndpoint = preflightSession.getEndpoint()
    const computePreflightCostUsd = (inputTokens: number, outputTokens: number): number =>
      options.estimateCostUsd
        ? options.estimateCostUsd({
            inputTokens,
            outputTokens,
            model: preflightEndpoint.model
          })
        : estimateUsageCostUsd(inputTokens, outputTokens, preflightEndpoint.model)
    const activePreflightModel = preflightEndpoint.model.toLowerCase()
    const isReasoningCloudModel =
      options.estimateCostUsd === undefined &&
      (activePreflightModel.includes("pq4a") ||
        activePreflightModel.includes("glimmer") ||
        activePreflightModel.includes("deepseek"))
    const PREFLIGHT_MIN_OUTPUT_TOKENS = isReasoningCloudModel ? 256 : 64
    const statsBefore = preflightSession.getExportStats()
    const spentBeforeTurnUsd = computePreflightCostUsd(
      statsBefore.totalInputTokens,
      statsBefore.totalOutputTokens
    )
    const preflightInputTokens =
      preflightSession.estimateNextTurnPreflightInputTokens(preflightPrompt)
    const preflightTotalEstimatedUsd =
      spentBeforeTurnUsd +
      computePreflightCostUsd(preflightInputTokens, PREFLIGHT_MIN_OUTPUT_TOKENS)

    if (preflightTotalEstimatedUsd <= maxBudgetUsdCap) {
      return false
    }

    const detail = `Refused pre-flight: estimated turn cost ($${preflightTotalEstimatedUsd.toFixed(6)}) exceeds --max-budget-usd limit ($${maxBudgetUsdCap.toFixed(6)}). No model call made.`
    const usage: HeadlessUsage = {
      inputTokens: statsBefore.totalInputTokens,
      outputTokens: statsBefore.totalOutputTokens,
      totalTokens: statsBefore.totalInputTokens + statsBefore.totalOutputTokens
    }
    const budgetState: HeadlessBudgetState = {
      maxUsd: maxBudgetUsdCap,
      spentUsd: spentBeforeTurnUsd,
      estimatedUsd: preflightTotalEstimatedUsd,
      exceeded: true,
      abortedAt: "preflight"
    }
    const wtInfo = input.resolveWorktreeOnExit(1)
    if (input.isJsonEnvelope) {
      input.emitJsonEnvelope({
        schemaVersion: HEADLESS_SCHEMA_VERSION,
        ok: false,
        exitCode: 1,
        sessionId: String(preflightSession.getSessionId()),
        provider: preflightEndpoint.provider,
        model: preflightEndpoint.model,
        text: "",
        turns: 0,
        usage,
        estimatedCostUsd: spentBeforeTurnUsd,
        budget: budgetState,
        ...(wtInfo !== undefined ? { worktree: wtInfo } : {}),
        stopReason: "max_budget_usd",
        error: detail
      })
    } else if (input.isStreamJson) {
      input.emitNdjson({
        schemaVersion: HEADLESS_SCHEMA_VERSION,
        type: "budget_exceeded",
        reason: "max_budget_usd",
        turns: 0,
        ...(input.maxTurnsCap !== undefined ? { maxTurns: input.maxTurnsCap } : {}),
        estimatedCostUsd: preflightTotalEstimatedUsd,
        maxBudgetUsd: maxBudgetUsdCap,
        abortedAt: "preflight",
        budget: budgetState
      })
      input.emitNdjson({
        schemaVersion: HEADLESS_SCHEMA_VERSION,
        type: "result",
        ok: false,
        exitCode: 1,
        sessionId: String(preflightSession.getSessionId()),
        text: "",
        turns: 0,
        usage,
        estimatedCostUsd: spentBeforeTurnUsd,
        budget: budgetState,
        ...(wtInfo !== undefined ? { worktree: wtInfo } : {}),
        stopReason: "max_budget_usd",
        error: detail
      })
    } else {
      input.writeStderr(`${detail}\n`)
      if (wtInfo !== undefined) input.writeStderr(formatHeadlessWorktreeNotice(wtInfo))
    }
    return true
  } finally {
    preflightSession.disposeCorpus()
  }
}
