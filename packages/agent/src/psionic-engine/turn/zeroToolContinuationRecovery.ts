/**
 * Zero-tool round continuation & recovery heuristics for `TurnLoopService` (`TC-03` / `#14956`):
 * - Truncated / thinking-loop / output-loop incremental step-down retry
 * - Empty or malformed XML tool-call leak recovery
 * - Output `length` / `max_tokens` seamless continuation
 * - Container zero-write nudge
 * - Direct-action deferred-edit confirmation nudge
 * - Workspace `AGENTS.md` auto-commit/push confirmation nudge
 */
import {
  isLocalPsionicMetalEndpoint,
  type ChatEndpoint,
  type ChatMessage,
  type ChatTurnEvent,
  type ProviderRecoveryMode,
  type ReasoningEffortProfile
} from "../providers/index.ts"
import type {
  EngineDrivenRoundStepResult,
  EngineRoundSynthesisMode
} from "./engineSessionDriver.ts"
import {
  hasMalformedToolCallLeak,
  responseAsksConfirmationForDeferredEdits,
  responseAsksConfirmationToCommitOrPush,
  userPromptForbidsCommitOrPush,
  userPromptRequestsDirectAction,
  workspaceInstructionsRequireAutoCommitPush
} from "./turnHelpers.ts"
import { hasRawXmlToolCallSpill } from "../zeratul/controllerGates.ts"
import { hasMutatingWorkspaceTools } from "./zeroCoreWireHelpers.ts"

export function evaluateDrivenZeroToolRecovery(ctx: {
  readonly done: {
    readonly text: string
    readonly reasoning: string
    readonly finishReason?: string | undefined
    readonly truncated?: boolean | undefined
    readonly toolCalls: ReadonlyArray<unknown>
  }
  readonly round: number
  readonly effectiveMaxRounds: number
  readonly synthesisMode: EngineRoundSynthesisMode
  readonly effectiveOptions: { readonly signal?: AbortSignal | undefined }
  readonly roundWireVersion: 1 | 2
  readonly inFlightDraftToolNamesCount: number
  readonly isLocalQwen4: boolean
  readonly effectiveEffort: ReasoningEffortProfile | undefined
  readonly activeBinding: unknown
  readonly activeTurnEndpoint: ChatEndpoint
  readonly userPrompt: string
  readonly hadMutationThisTurn: boolean
  readonly containerFileWrites: number
  readonly wireTools: ReadonlyArray<{ readonly name: string }>
  readonly turnMessages: Array<ChatMessage>
  readonly newHistoryEntries: Array<ChatMessage>
  readonly getTruncatedRetries: () => number
  readonly incTruncatedRetries: () => number
  readonly getEmptyOrMalformedRetries: () => number
  readonly incEmptyOrMalformedRetries: () => number
  readonly getLengthContinuations: () => number
  readonly incLengthContinuations: () => void
  readonly getZeroWriteContinuations: () => number
  readonly incZeroWriteContinuations: () => void
  readonly getAutoCommitContinuations: () => number
  readonly incAutoCommitContinuations: () => void
  readonly setRetryOverrides: (
    effort: ReasoningEffortProfile | undefined,
    mode: ProviderRecoveryMode
  ) => void
  readonly setLoopBreakLowEffort: () => void
  readonly stepDownEffort: (cur: ReasoningEffortProfile | undefined) => ReasoningEffortProfile
  readonly appendRecoveryNudgeToTurnMessages: (nudge: string) => void
  readonly recoveryNudgeText: string
  readonly makeRoundResetNotice: (kind: "round_discard" | "round_advance") => ChatTurnEvent
  readonly emitChatEvent: (ev: ChatTurnEvent) => void
}): EngineDrivenRoundStepResult | undefined {
  const {
    done,
    round,
    effectiveMaxRounds,
    synthesisMode,
    effectiveOptions,
    turnMessages,
    newHistoryEntries
  } = ctx
  const wasThinkingLoop = done.finishReason === "thinking_loop"
  const wasOutputLoop = done.finishReason === "output_loop"

  if (
    done.truncated === true &&
    done.toolCalls.length === 0 &&
    (done.text.trim().length === 0 || wasOutputLoop || ctx.inFlightDraftToolNamesCount > 0) &&
    synthesisMode === "normal" &&
    !effectiveOptions.signal?.aborted &&
    ctx.getTruncatedRetries() < 2
  ) {
    const attempt = ctx.incTruncatedRetries()
    ctx.setRetryOverrides(
      wasThinkingLoop || wasOutputLoop ? "low" : ctx.stepDownEffort(ctx.effectiveEffort),
      attempt === 1 ? "escape-attractor" : "fresh-prefill"
    )
    ctx.appendRecoveryNudgeToTurnMessages(
      wasOutputLoop
        ? "Your previous response got stuck in a repetitive token loop. Do not repeat characters, numbers, or phrases — give a direct, concise answer or invoke the next concrete tool call immediately."
        : wasThinkingLoop
          ? "Your previous response got stuck in a repetitive thinking loop before emitting any output or tool call. Stop re-analyzing known facts, keep thinking to 1-2 sentences, and immediately invoke the next concrete tool call (edit/write/bash) or write your concise plain-prose answer."
          : ctx.recoveryNudgeText
    )
    ctx.emitChatEvent(ctx.makeRoundResetNotice("round_discard"))
    return { kind: "continue", nextRound: round + 1, nextSynthesisMode: "normal" }
  }

  const leakedInReasoning =
    ctx.roundWireVersion === 2 ? false : hasMalformedToolCallLeak(done.reasoning)
  const rawXmlSpillInText = hasRawXmlToolCallSpill(done.text)
  const leakedInText =
    rawXmlSpillInText ||
    (ctx.roundWireVersion === 2 ? false : hasMalformedToolCallLeak(done.text))
  const emptyResponseRound = done.text.trim().length === 0
  const shouldRecoverEmptyOrMalformed =
    emptyResponseRound || leakedInText || (synthesisMode === "normal" && leakedInReasoning)

  if (
    (done.toolCalls.length === 0 || synthesisMode === "hard-none") &&
    !effectiveOptions.signal?.aborted &&
    ctx.getEmptyOrMalformedRetries() < 2 &&
    shouldRecoverEmptyOrMalformed
  ) {
    const attempt = ctx.incEmptyOrMalformedRetries()
    const nextEff =
      ctx.isLocalQwen4 && emptyResponseRound && ctx.effectiveEffort === "low" ? "medium" : undefined
    ctx.setRetryOverrides(nextEff, attempt === 1 ? "escape-attractor" : "fresh-prefill")
    const recoveryNudge =
      synthesisMode === "hard-none" && rawXmlSpillInText
        ? "Tools are disabled for this final synthesis round, and your previous response emitted raw <tool_call> XML tags instead of a final answer. Do NOT emit <tool_call>, <function=...>, or XML tags — write your complete, concise plain-prose final answer now using only the verified facts already gathered."
        : leakedInReasoning || leakedInText
          ? "Your previous response emitted a malformed or truncated tool-call fragment with no executable tool call. Do not emit raw XML tool tags in thinking or prose; invoke the next complete tool call immediately to finish the user's request, or give a concise final answer if all requested work is complete."
          : synthesisMode === "hard-none"
            ? "Your previous final response was empty. Provide a clear, concise final answer now using only the evidence gathered above."
            : round === 0
              ? "Your previous response returned no visible answer or tool call. Respond directly to the user's request now with a concise answer, or invoke the next needed tool immediately."
              : "Your previous response was empty after the tool result. Continue the user's request by invoking the next needed tool immediately, or provide a clear final summary if the work is complete."
    ctx.appendRecoveryNudgeToTurnMessages(recoveryNudge)
    ctx.emitChatEvent(ctx.makeRoundResetNotice("round_discard"))
    return { kind: "continue", nextRound: round + 1, nextSynthesisMode: synthesisMode }
  }

  if (
    done.toolCalls.length === 0 &&
    done.text.trim().length > 0 &&
    (done.finishReason === "length" || done.finishReason === "max_tokens") &&
    synthesisMode === "normal" &&
    !effectiveOptions.signal?.aborted &&
    ctx.getLengthContinuations() < 2
  ) {
    ctx.incLengthContinuations()
    turnMessages.push(
      { role: "assistant", content: done.text },
      {
        role: "user",
        provenance: "SystemPolicy",
        content:
          "Your previous response hit the output token limit. Continue directly from where you stopped without repeating earlier text."
      }
    )
    ctx.emitChatEvent(ctx.makeRoundResetNotice("round_advance"))
    return { kind: "continue", nextRound: round + 1, nextSynthesisMode: "normal" }
  }

  if (
    ctx.activeBinding !== null &&
    done.toolCalls.length === 0 &&
    synthesisMode === "normal" &&
    !effectiveOptions.signal?.aborted &&
    ctx.containerFileWrites === 0 &&
    ctx.getZeroWriteContinuations() < 2
  ) {
    ctx.incZeroWriteContinuations()
    if (done.text.trim().length > 0) {
      const planMsg: ChatMessage = { role: "assistant", content: done.text.slice(0, 3_000) }
      turnMessages.push(planMsg)
      newHistoryEntries.push(planMsg)
    }
    const nudgeMsg: ChatMessage = {
      role: "user",
      provenance: "SystemPolicy",
      content:
        "No workspace files have been written or edited yet. Do not stop with a prose plan — use `write` or `edit` right now to implement the solution and run a self-test script in `bash`."
    }
    turnMessages.push(nudgeMsg)
    newHistoryEntries.push(nudgeMsg)
    ctx.emitChatEvent(ctx.makeRoundResetNotice("round_advance"))
    return { kind: "continue", nextRound: round + 1, nextSynthesisMode: "normal" }
  }

  if (
    ctx.activeBinding === null &&
    done.toolCalls.length === 0 &&
    hasMutatingWorkspaceTools(ctx.wireTools) &&
    synthesisMode === "normal" &&
    !effectiveOptions.signal?.aborted &&
    !ctx.hadMutationThisTurn &&
    round + 1 < effectiveMaxRounds &&
    ctx.getZeroWriteContinuations() < 2 &&
    userPromptRequestsDirectAction(ctx.userPrompt) &&
    responseAsksConfirmationForDeferredEdits(done.text)
  ) {
    ctx.incZeroWriteContinuations()
    if (isLocalPsionicMetalEndpoint(ctx.activeTurnEndpoint)) {
      ctx.setLoopBreakLowEffort()
    }
    if (done.text.trim().length > 0) {
      turnMessages.push({ role: "assistant", content: done.text.slice(0, 3_000) })
    }
    turnMessages.push({
      role: "user",
      provenance: "SystemPolicy",
      content:
        "The user already told you to make these changes. Do NOT ask for confirmation or stop with a list of proposed edits — apply the edits right now using `edit` or `write`, run targeted verification, and then report what you changed."
    })
    ctx.emitChatEvent(ctx.makeRoundResetNotice("round_discard"))
    return { kind: "continue", nextRound: round + 1, nextSynthesisMode: "normal" }
  }

  const currentSystemContent = turnMessages[0]?.role === "system" ? turnMessages[0].content : ""
  if (
    ctx.activeBinding === null &&
    done.toolCalls.length === 0 &&
    synthesisMode === "normal" &&
    !effectiveOptions.signal?.aborted &&
    ctx.hadMutationThisTurn &&
    round + 1 < effectiveMaxRounds &&
    ctx.getAutoCommitContinuations() < 1 &&
    !userPromptForbidsCommitOrPush(ctx.userPrompt) &&
    workspaceInstructionsRequireAutoCommitPush(currentSystemContent) &&
    responseAsksConfirmationToCommitOrPush(done.text)
  ) {
    ctx.incAutoCommitContinuations()
    if (isLocalPsionicMetalEndpoint(ctx.activeTurnEndpoint)) {
      ctx.setLoopBreakLowEffort()
    }
    if (done.text.trim().length > 0) {
      turnMessages.push({ role: "assistant", content: done.text.slice(0, 3_000) })
    }
    turnMessages.push({
      role: "user",
      provenance: "SystemPolicy",
      content:
        "Workspace instructions (AGENTS.md) explicitly require committing and pushing completed, verified changes without asking permission. Do NOT ask 'Would you like me to commit/push these changes?' — stage only the files you changed, commit with the required trailers, rebase onto origin/main, push now, and report the final result with the pushed commit SHA."
    })
    ctx.emitChatEvent(ctx.makeRoundResetNotice("round_discard"))
    return { kind: "continue", nextRound: round + 1, nextSynthesisMode: "normal" }
  }

  return undefined
}
