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
import type {
  ZeratulPreparedEngineRound,
  ZeratulTurnController,
  ZeratulTurnHooks
} from "@openagentsinc/agent/psionic-engine/index.ts"
import { allocateSessionUniqueToolCallId } from "@openagentsinc/agent/psionic-engine/turn/turnHelpers.ts"
import { resolveSharedQwen4Paths } from "@openagentsinc/agent/sidecars/qwen4LocalPaths.ts"
import * as Effect from "effect/Effect"
import {
  getCachedPsionicServerInfo,
  inspectInstalledPq4aLoraCheckpoint
} from "../chat/localPsionic.ts"
import { ChatTurnEvent, isLocalPsionicMetalEndpoint, type ChatEndpoint, type ChatMessage } from "../chat/provider.ts"
import type { SubagentWorkspaceTool } from "../chat/subagent.ts"
import { makeToolCallId, type TurnId } from "../contracts/ids.ts"
import type { ToolExecutionContext } from "../contracts/tool.ts"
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
    dflashReady: Boolean(srvInfo?.dflashReady || localQwenPaths?.dflashPresent),
    backend
  }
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
}): Effect.Effect<ZeratulPreparedEngineRound | undefined> {
  return Effect.gen(function* () {
    const { host, controller, zeratulHooks, zeratulRound, round, toolMap } = input
    if (host.depth > 0 || controller.getSystem2Escalations() > 0) {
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

    const effectivePolicy = delegationHost.store.getEffective().policy
    const escalateHarnessName = effectivePolicy.defaults.escalateHarness.harness
      .trim()
      .toLowerCase()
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
    if (remainingTurnMs !== undefined && remainingTurnMs < 40_000) {
      return undefined
    }

    const decision = yield* controller.evaluateProactiveSystem2EscalationEffect({
      roundIndex: round,
      routeDecision: zeratulRound.prep.routeDecision,
      elapsedFraction: input.roundElapsedFraction,
      maxEscalationsPerTurn: 1
    })
    if (!decision) {
      return undefined
    }

    input.emitChat(
      ChatTurnEvent.cases.SystemOneNotice.make({
        component: "zeratul:escalate",
        summary: `${decision.trigger}: ${decision.reason}`,
        latencyMs: decision.latencyMs,
        fallback: false
      })
    )

    const specialistEffort = effectivePolicy.defaults.escalateHarness.effort ?? "low"

    const rawArgs = JSON.stringify({
      description: `System-Two specialist (${decision.trigger})`,
      prompt: decision.scrubbedBrief,
      subagent_type: "general",
      tier: "escalate",
      reasoning_effort: specialistEffort,
      max_turns: 28
    })
    const canonicalCallId = allocateSessionUniqueToolCallId(
      `call_zeratul_s2_${input.turnNumber}_${round + 1}`,
      input.usedToolCallIds,
      `t${input.turnNumber}_r${round + 1}_s2`
    )
    host.contentReplacementState.markSeenToolCallId(canonicalCallId)
    const callId = makeToolCallId(canonicalCallId)
    const summaryText = `System-Two specialist (${decision.trigger})`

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
        ? Math.min(355_000, Math.max(45_000, remainingTurnMs - 30_000))
        : 320_000
    const subagentSignal = input.signal
      ? AbortSignal.any([input.signal, AbortSignal.timeout(subagentTimeoutMs)])
      : AbortSignal.timeout(subagentTimeoutMs)

    const spentBefore = delegationHost.getSessionSpentUsd()
    const t0 = Date.now()
    let escalationOutcomeRecorded = false
    pinLocalPsionicSidecar(8093)
    const outcome = yield* agentTool
      .executeWithHooks(rawArgs, input.toolContext, {
        signal: subagentSignal,
        fetchImpl: input.fetchImpl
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

    return yield* zeratulHooks.prepareRoundEffect({
      roundIndex: round,
      availableTools: input.wireTools,
      appendEquivalentMessages: input.turnMessages.map((m) => ({
        role: m.role,
        content: typeof m.content === "string" ? m.content : ""
      }))
    })
  })
}
