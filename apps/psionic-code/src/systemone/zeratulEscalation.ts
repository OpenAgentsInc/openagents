/**
 * Proactive System-One -> System-Two Subagent Escalation for Zeratul (`zeratulEscalation.ts`).
 *
 * Lives in `src/systemone/` so `src/chat/` stays under its strict `35,000`-LOC budget and
 * `local-psionic` v0.2 builds stay 100% bundle-pure: only activates when
 * `host.getDelegationHost?.()` is present AND the effective session/user delegation policy
 * explicitly enables a non-`psionic-local` `escalateHarness` with paid/external guardrails
 * permitted. Dispatches at most 1 surgical `agent(tier="escalate")` call per turn, ingests the
 * specialist summary into `ZeratulWorkingMemory` (evicting stale pre-escalation file slices),
 * and returns control to local `PQ4A` for clean-state verification.
 */
import { cloudCapabilities } from "#capabilities/cloud"
import type {
  ZeratulPreparedEngineRound,
  ZeratulTurnController,
  ZeratulTurnHooks
} from "@openagentsinc/agent/psionic-engine/index.ts"
import {
  computeRunBudgetBand,
  usdToMicros
} from "@openagentsinc/agent/harness/runBudgetLedger.ts"
import {
  loadPersistedDayToDayState
} from "@openagentsinc/agent/psionic-engine/zeratul/daytodayProfile.ts"
import { allocateSessionUniqueToolCallId } from "@openagentsinc/agent/psionic-engine/turn/turnHelpers.ts"
import { resolveSharedQwen4Paths } from "@openagentsinc/agent/sidecars/qwen4LocalPaths.ts"
import * as Effect from "effect/Effect"
import {
  evaluateQ4c1EmptyShelfTelemetry,
  getCachedPsionicServerInfo,
  inspectInstalledPq4aLoraCheckpoint,
  type Q4c1EmptyShelfThresholds,
  type Q4c1EmptyShelfVerdict
} from "../chat/localPsionic.ts"
import { ChatTurnEvent, isLocalPsionicMetalEndpoint, type ChatEndpoint, type ChatMessage } from "../chat/provider.ts"
import type { SubagentWorkspaceTool } from "../chat/subagent.ts"
import { makeToolCallId, type TurnId } from "../contracts/ids.ts"
import type { ToolExecutionContext } from "../contracts/tool.ts"
import { isForbiddenCloudEndpointUrl } from "../runtime/localInferenceGuard.ts"
import { isStrictLoopbackUrl } from "../runtime/loopback.ts"
import type {
  WorkspaceTool,
  WorkspaceToolContext,
  toWireToolDefinitions
} from "../tools/workspaceTools.ts"
import {
  pinLocalPsionicSidecar,
  unpinLocalPsionicSidecar
} from "../runtime/localPsionicProcessControl.ts"
import type { PrefixAwareTurnLoopHost } from "./turnSystemOneHelpers.ts"

export function resolveZeratulExecutorInfo(
  activeTurnEndpoint: ChatEndpoint,
  homeDir: string | undefined
): {
  readonly modelId: string
  readonly variantId: string
  readonly loraSha256?: string | undefined
  readonly dflashReady: boolean
  readonly backend: string
  readonly activeCartridgeId?: string | undefined
  readonly activeCartridgeProfile?: string | undefined
} {
  const srvInfo = getCachedPsionicServerInfo(activeTurnEndpoint.baseUrl)?.props
  const isLocalMetalTarget = isLocalPsionicMetalEndpoint(activeTurnEndpoint)
  const localQwenPaths = isLocalMetalTarget ? resolveSharedQwen4Paths({ homeDir }) : undefined
  const localLoraSha256 =
    localQwenPaths?.pq4aLoraPresent && localQwenPaths.pq4aLoraPath
      ? inspectInstalledPq4aLoraCheckpoint(localQwenPaths.pq4aLoraPath).sha256
      : undefined
  const backend = isLocalMetalTarget
    ? process.platform === "linux"
      ? "cuda"
      : "metal"
    : activeTurnEndpoint.provider === "openagents"
      ? "confidential-cuda"
      : activeTurnEndpoint.provider
  return {
    modelId: isLocalMetalTarget ? "local/pq4a" : activeTurnEndpoint.model,
    variantId: srvInfo?.modelId ?? localQwenPaths?.variantId ?? "qwen4-35b-a3b",
    ...(localLoraSha256 ? { loraSha256: localLoraSha256 } : {}),
    ...(srvInfo?.activeCartridgeId ? { activeCartridgeId: srvInfo.activeCartridgeId } : {}),
    ...(srvInfo?.activeCartridgeProfile
      ? { activeCartridgeProfile: srvInfo.activeCartridgeProfile }
      : {}),
    dflashReady: Boolean(srvInfo?.dflashReady || localQwenPaths?.dflashPresent),
    backend
  }
}

export interface Q4c1EscalationReceipt {
  readonly escalated: boolean
  readonly trigger?: "q4c1_empty_shelf" | "q4c1_repeat_loop_abort" | undefined
  readonly reason?: string | undefined
  readonly cartridgeId?: string | undefined
  readonly stopReason?: string | undefined
  readonly prefillMean?: number | undefined
  readonly prefillP95?: number | undefined
  readonly earlyThinkMean?: number | undefined
  readonly maxLayer?: number | undefined
  readonly abortedLocalTokens: number
  readonly targetRoute: "none" | "local_pylon_35b" | "openagents_cloud_v1"
  readonly targetUrl?: string | undefined
}

export function isApprovedQ4c1EscalationTargetUrl(rawUrl: string): {
  readonly allowed: boolean
  readonly route: "local_pylon_35b" | "openagents_cloud_v1" | "rejected"
} {
  const trimmed = rawUrl.trim()
  if (trimmed.length === 0) {
    return { allowed: false, route: "rejected" }
  }
  if (isStrictLoopbackUrl(trimmed)) {
    return { allowed: true, route: "local_pylon_35b" }
  }
  if (isForbiddenCloudEndpointUrl(trimmed)) {
    return { allowed: false, route: "rejected" }
  }
  if (cloudCapabilities.isApprovedOpenAgentsPsionicCloudUrl(trimmed)) {
    return { allowed: true, route: "openagents_cloud_v1" }
  }
  return { allowed: false, route: "rejected" }
}

export function recordQ4c1CompletionAndEvaluateEscalation(input: {
  readonly controller: ZeratulTurnController
  readonly completionPayload: unknown
  readonly activeCartridgeId?: string | undefined
  readonly fallbackTargetUrl?: string | undefined
  readonly thresholds?: Partial<Q4c1EmptyShelfThresholds> | undefined
}): Q4c1EscalationReceipt {
  const verdict: Q4c1EmptyShelfVerdict = evaluateQ4c1EmptyShelfTelemetry(
    input.completionPayload,
    {
      activeCartridgeId: input.activeCartridgeId,
      thresholds: input.thresholds
    }
  )
  const rec =
    typeof input.completionPayload === "object" &&
    input.completionPayload !== null &&
    !Array.isArray(input.completionPayload)
      ? (input.completionPayload as Record<string, unknown>)
      : {}
  const usage =
    typeof rec["usage"] === "object" && rec["usage"] !== null && !Array.isArray(rec["usage"])
      ? (rec["usage"] as Record<string, unknown>)
      : {}
  const completionTokens =
    typeof usage["completion_tokens"] === "number" && Number.isFinite(usage["completion_tokens"])
      ? Math.max(0, Math.floor(usage["completion_tokens"]))
      : 0

  input.controller.recordQ4c1RoundRoutingObservation({
    activeCartridgeId: input.activeCartridgeId,
    droppedRouteMass: verdict.droppedRouteMass,
    stopReason: verdict.stopReason,
    abortedLocalTokens: verdict.shouldEscalate ? completionTokens : 0
  })

  if (!verdict.shouldEscalate || !verdict.trigger) {
    return {
      escalated: false,
      ...(input.activeCartridgeId ? { cartridgeId: input.activeCartridgeId } : {}),
      ...(verdict.stopReason ? { stopReason: verdict.stopReason } : {}),
      ...(verdict.droppedRouteMass
        ? {
            prefillMean: verdict.droppedRouteMass.prefillMean,
            prefillP95: verdict.droppedRouteMass.prefillP95,
            earlyThinkMean: verdict.droppedRouteMass.earlyThinkMean,
            maxLayer: verdict.droppedRouteMass.maxLayer
          }
        : {}),
      abortedLocalTokens: 0,
      targetRoute: "none"
    }
  }

  let targetRoute: Q4c1EscalationReceipt["targetRoute"] = "openagents_cloud_v1"
  if (input.fallbackTargetUrl !== undefined) {
    const check = isApprovedQ4c1EscalationTargetUrl(input.fallbackTargetUrl)
    if (!check.allowed || check.route === "rejected") {
      throw new Error(
        `Direct third-party/vendor fallback endpoint '${input.fallbackTargetUrl}' is forbidden; Q4C1 escalation must route via OpenAgents API v1 or local 35B Pylon.`
      )
    }
    targetRoute = check.route
  }

  return {
    escalated: true,
    trigger: verdict.trigger,
    ...(verdict.reason ? { reason: verdict.reason } : {}),
    ...(input.activeCartridgeId ? { cartridgeId: input.activeCartridgeId } : {}),
    ...(verdict.stopReason ? { stopReason: verdict.stopReason } : {}),
    ...(verdict.droppedRouteMass
      ? {
          prefillMean: verdict.droppedRouteMass.prefillMean,
          prefillP95: verdict.droppedRouteMass.prefillP95,
          earlyThinkMean: verdict.droppedRouteMass.earlyThinkMean,
          maxLayer: verdict.droppedRouteMass.maxLayer
        }
      : {}),
    abortedLocalTokens: completionTokens,
    targetRoute,
    ...(input.fallbackTargetUrl ? { targetUrl: input.fallbackTargetUrl } : {})
  }
}

export type ZeratulProactiveEscalationRoundResult = ZeratulPreparedEngineRound & {
  readonly streamedDirectAnswerText?: string | undefined
}

export function hasAlreadyStreamedDirectS2Answer(
  streamedText: string | undefined,
  directAnswer: string
): boolean {
  const streamedTrimmed = streamedText?.trim() ?? ""
  const directTrimmed = directAnswer.trim()
  if (streamedTrimmed.length === 0 || directTrimmed.length === 0) {
    return false
  }
  if (streamedTrimmed === directTrimmed) {
    return true
  }
  const truncMarker = "\n…[truncated "
  const truncIdx = directTrimmed.indexOf(truncMarker)
  if (truncIdx > 0) {
    const prefix = directTrimmed.slice(0, truncIdx)
    return prefix.length > 0 && streamedTrimmed.startsWith(prefix)
  }
  return false
}

export function maybeRunZeratulProactiveEscalationEffect(input: {
  readonly host: PrefixAwareTurnLoopHost
  readonly controller: ZeratulTurnController
  readonly zeratulHooks: ZeratulTurnHooks
  readonly zeratulRound: ZeratulPreparedEngineRound
  readonly round: number
  readonly turnNumber: number
  readonly turnId: TurnId
  readonly wireTools: ReadonlyArray<ReturnType<typeof toWireToolDefinitions>[number]>
  readonly toolMap: ReadonlyMap<string, WorkspaceTool>
  readonly deferredCandidatePool: ReadonlyArray<WorkspaceTool>
  readonly toolContext: ToolExecutionContext & WorkspaceToolContext
  readonly turnMessages: Array<ChatMessage>
  readonly newHistoryEntries: Array<ChatMessage>
  readonly usedToolCallIds: Set<string>
  readonly effectiveTurnBudgetMs?: number | undefined
  readonly turnStartedAtMs: number
  readonly roundElapsedFraction?: number | undefined
  readonly signal?: AbortSignal | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly emitChat: (event: ChatTurnEvent) => void
}): Effect.Effect<ZeratulProactiveEscalationRoundResult | undefined> {
  return Effect.gen(function* () {
    const { host, controller, zeratulHooks, zeratulRound, round, toolMap } = input
    const maxEscalationsPerTurn = 3
    if (host.depth > 0 || controller.getSystem2Escalations() >= maxEscalationsPerTurn) {
      return undefined
    }
    const agentTool = (toolMap.get("agent") ??
      input.deferredCandidatePool.find((t) => t.name === "agent")) as
      | SubagentWorkspaceTool
      | undefined
    const delegationHost = host.getDelegationHost?.()
    if (!agentTool || typeof agentTool.executeWithHooks !== "function" || !delegationHost) {
      return undefined
    }

    const effectivePolicy =
      delegationHost.getRuntimeEffectivePolicy?.() ?? delegationHost.store.getEffective().policy
    const escalateTarget = effectivePolicy.defaults.escalateHarness
    const escalateHarnessName = escalateTarget.harness.trim().toLowerCase()
    const canRouteOffLocal =
      escalateHarnessName !== "psionic-local" &&
      (effectivePolicy.guardrails.allowPaidCredits ||
        effectivePolicy.guardrails.allowExternalHarness)
    if (!canRouteOffLocal) {
      return undefined
    }

    const remainingTurnMs =
      input.effectiveTurnBudgetMs !== undefined && input.effectiveTurnBudgetMs > 0
        ? input.effectiveTurnBudgetMs - (Date.now() - input.turnStartedAtMs)
        : undefined
    if (remainingTurnMs !== undefined && remainingTurnMs < 30_000) {
      return undefined
    }

    const dayToDayState = loadPersistedDayToDayState({ homeDir: input.host.homeDir })
    const policySessionCapUsd = effectivePolicy.guardrails.maxSessionSpendUsd
    const effectiveCapUsd =
      policySessionCapUsd !== undefined && dayToDayState.budgetUsd > 0
        ? Math.min(policySessionCapUsd, dayToDayState.budgetUsd)
        : (policySessionCapUsd ?? dayToDayState.budgetUsd)
    const spentNowUsd = delegationHost.getSessionSpentUsd()
    const budgetBandInfo =
      effectiveCapUsd > 0
        ? computeRunBudgetBand(usdToMicros(spentNowUsd), usdToMicros(effectiveCapUsd))
        : { band: "OK" as const, utilizationBps: 0 }

    const decision = yield* controller.evaluateProactiveSystem2EscalationEffect({
      roundIndex: round,
      routeDecision: zeratulRound.prep.routeDecision,
      actionGateZone: zeratulRound.prep.actionGate?.zone,
      elapsedFraction: input.roundElapsedFraction,
      maxEscalationsPerTurn,
      dayToDayHybridMode: true,
      dayToDayProfile: dayToDayState.profile,
      dayToDayBudgetBand: budgetBandInfo.band,
      availableToolNames: zeratulRound.selectedTools.map((t) => t.name)
    })
    if (!decision) {
      return undefined
    }

    const useDeepCarbon =
      decision.recommendedTier === "carbon" &&
      (effectivePolicy.defaults.deepEscalateHarness !== undefined ||
        escalateHarnessName === "psionic-cloud")
    const selectedTarget = useDeepCarbon
      ? (effectivePolicy.defaults.deepEscalateHarness ?? {
          harness: escalateTarget.harness,
          model: "google/gemini-4-carbon",
          effort: "high" as const
        })
      : escalateTarget
    const specialistModel =
      selectedTarget.model && selectedTarget.model.trim().toLowerCase() !== "inherit"
        ? selectedTarget.model.trim()
        : undefined
    const specialistEffort = selectedTarget.effort ?? decision.recommendedEffort ?? "high"

    input.emitChat(
      ChatTurnEvent.cases.SystemOneNotice.make({
        component: "zeratul:escalate",
        summary: `${decision.trigger} -> ${specialistModel ?? selectedTarget.harness} (${specialistEffort}): ${decision.reason}`,
        latencyMs: decision.latencyMs,
        fallback: false
      })
    )

    const rawArgs = JSON.stringify({
      description: `System-Two specialist (${decision.trigger}${specialistModel ? ` · ${specialistModel}` : ""})`,
      prompt: decision.scrubbedBrief,
      subagent_type: "general",
      tier: "escalate",
      ...(specialistModel ? { model: specialistModel } : {}),
      reasoning_effort: specialistEffort,
      max_turns: 80
    })
    const canonicalCallId = allocateSessionUniqueToolCallId(
      `call_zeratul_s2_${input.turnNumber}_${round + 1}`,
      input.usedToolCallIds,
      `t${input.turnNumber}_r${round + 1}_s2`
    )
    host.contentReplacementState.markSeenToolCallId(canonicalCallId)
    const callId = makeToolCallId(canonicalCallId)
    const summaryText = `System-Two specialist (${decision.trigger}${specialistModel ? ` · ${specialistModel}` : ""})`

    input.emitChat(
      ChatTurnEvent.cases.ToolCallStart.make({
        id: callId,
        turnId: input.turnId,
        name: "agent",
        summary: summaryText,
        rawArgs
      })
    )

    const subagentTimeoutMs =
      remainingTurnMs !== undefined
        ? Math.min(600_000, Math.max(45_000, remainingTurnMs - 15_000))
        : 600_000
    const subagentSignal = input.signal
      ? AbortSignal.any([input.signal, AbortSignal.timeout(subagentTimeoutMs)])
      : AbortSignal.timeout(subagentTimeoutMs)

    const spentBefore = delegationHost.getSessionSpentUsd()
    const t0 = Date.now()
    let escalationOutcomeRecorded = false
    let currentRoundStreamedDeltaText = ""
    pinLocalPsionicSidecar(8093)
    const outcome = yield* agentTool
      .executeWithHooks(rawArgs, input.toolContext, {
        signal: subagentSignal,
        fetchImpl: input.fetchImpl,
        onStreamEvent: (ev) => {
          if (ev._tag === "ReasoningDelta") {
            input.emitChat(ChatTurnEvent.cases.ReasoningDelta.make({ text: ev.text }))
          } else if (ev._tag === "Delta") {
            currentRoundStreamedDeltaText += ev.text
            input.emitChat(ChatTurnEvent.cases.Delta.make({ text: ev.text }))
          } else if (ev._tag === "ToolCallStart") {
            currentRoundStreamedDeltaText = ""
            input.emitChat(
              ChatTurnEvent.cases.ToolCallStart.make({
                id: makeToolCallId(`${canonicalCallId}_s2_${String(ev.id)}`),
                turnId: input.turnId,
                name: ev.name,
                summary: ev.summary,
                ...(ev.rawArgs !== undefined ? { rawArgs: ev.rawArgs } : {})
              })
            )
          } else if (ev._tag === "ToolCallProgress") {
            const { _tag: _ignoredTag, ...rest } = ev
            input.emitChat(
              ChatTurnEvent.cases.ToolCallProgress.make({
                ...rest,
                id: makeToolCallId(`${canonicalCallId}_s2_${String(ev.id)}`),
                turnId: input.turnId
              })
            )
          } else if (ev._tag === "ToolCallResult") {
            const { _tag: _ignoredTag, ...rest } = ev
            input.emitChat(
              ChatTurnEvent.cases.ToolCallResult.make({
                ...rest,
                id: makeToolCallId(`${canonicalCallId}_s2_${String(ev.id)}`),
                turnId: input.turnId
              })
            )
          }
        },
        onSubagentProgress: (subagent) => {
          input.emitChat(
            ChatTurnEvent.cases.ToolCallProgress.make({
              id: callId,
              turnId: input.turnId,
              name: "agent",
              detail: subagent.detail,
              ...(subagent.elapsedMs !== undefined ? { elapsedMs: subagent.elapsedMs } : {}),
              subagent
            })
          )
        }
      })
      .pipe(
        Effect.ensuring(Effect.sync(() => unpinLocalPsionicSidecar(8093))),
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            if (!escalationOutcomeRecorded) {
              const abortedDelta = Math.max(0, delegationHost.getSessionSpentUsd() - spentBefore)
              controller.recordAbortedSystem2SpendUsd(abortedDelta)
              escalationOutcomeRecorded = true
            }
          })
        ),
        Effect.catchCause((cause) =>
          Effect.succeed({
            ok: false,
            preview: "escalation error",
            content: `System-Two escalation interrupted: ${String(cause)}`
          })
        )
      )
    const durationMs = Math.max(1, Date.now() - t0)
    const spentDelta = Math.max(0, delegationHost.getSessionSpentUsd() - spentBefore)
    escalationOutcomeRecorded = true

    input.emitChat(
      ChatTurnEvent.cases.ToolCallResult.make({
        id: callId,
        turnId: input.turnId,
        name: "agent",
        summary: summaryText,
        preview: outcome.preview,
        ok: outcome.ok,
        durationMs
      })
    )
    const modelTagMatch = /model="([^"]+)"/.exec(outcome.content)
    const resolvedS2Model = modelTagMatch?.[1] ?? specialistModel ?? selectedTarget.harness
    const cachedTokMatch = /cached_tokens="(\d+)"/.exec(outcome.content)
    const cacheHitPctMatch = /cache_hit_pct="([0-9.]+)"/.exec(outcome.content)
    const cacheTelemetrySuffix =
      cachedTokMatch && cacheHitPctMatch
        ? ` cached_tok=${cachedTokMatch[1]} cache_hit_pct=${cacheHitPctMatch[1]}%`
        : ""
    const spentAfterUsd = delegationHost.getSessionSpentUsd()
    const postBand =
      effectiveCapUsd > 0
        ? computeRunBudgetBand(usdToMicros(spentAfterUsd), usdToMicros(effectiveCapUsd)).band
        : "OK"
    input.emitChat(
      ChatTurnEvent.cases.SystemOneNotice.make({
        component: "zeratul:escalate_done",
        summary: `ok=${outcome.ok} model=${resolvedS2Model} usd=${spentDelta.toFixed(6)} session_usd=${spentAfterUsd.toFixed(6)} cap_usd=${effectiveCapUsd.toFixed(2)} profile=${dayToDayState.profile} band=${postBand}${cacheTelemetrySuffix} duration_ms=${durationMs}`,
        latencyMs: durationMs,
        fallback: !outcome.ok
      })
    )

    const assistantToolMsg: ChatMessage = {
      role: "assistant",
      content: "",
      toolCalls: [{ id: canonicalCallId, name: "agent", arguments: rawArgs }]
    }
    const toolResultMsg: ChatMessage = {
      role: "tool",
      toolCallId: canonicalCallId,
      toolName: "agent",
      content: outcome.content,
      provenance: "LocalToolObserved"
    }
    input.turnMessages.push(assistantToolMsg, toolResultMsg)
    input.newHistoryEntries.push(assistantToolMsg, toolResultMsg)

    yield* controller.recordSystem2EscalationOutcomeEffect({
      ok: outcome.ok,
      rawOutput: outcome.content,
      summary: outcome.preview || summaryText,
      cloudUsd: spentDelta
    })

    const prepared = yield* zeratulHooks.prepareRoundEffect({
      roundIndex: round,
      availableTools: input.wireTools,
      appendEquivalentMessages: input.turnMessages.map((m) => ({
        role: m.role,
        content: typeof m.content === "string" ? m.content : "",
        ...(m.images && m.images.length > 0 ? { images: m.images } : {})
      }))
    })
    if (!prepared) {
      return undefined
    }
    const streamedTrimmed = outcome.ok ? currentRoundStreamedDeltaText.trim() : ""
    return streamedTrimmed.length > 0
      ? { ...prepared, streamedDirectAnswerText: streamedTrimmed }
      : prepared
  })
}
