import type { OpenAgentsEngineEvent } from "../../engine/engineTypes.ts"
import type { QFastPathRouter } from "./router.ts"
import type { FastPathRuntimeLookupContext } from "./lookups.ts"

export interface EngineFastPathAttemptInput {
  readonly fastPath: QFastPathRouter
  readonly prompt: string
  readonly requestedModel: string
  readonly targetConvId: string
  readonly cwd: string
  readonly convField: { readonly conversationId?: string | undefined }
  readonly hasAttachments: boolean
  readonly hasActiveSubgoals: boolean
  readonly evalOrTbenchProfile: boolean
  readonly userBypassRequested: boolean
  readonly suppressEndedEvent: boolean
  readonly turnIndex: number
  readonly lookupContext: FastPathRuntimeLookupContext
  readonly onRecordTurnCount: (nextCount: number) => void
  readonly onQueueContextNote: (conversationId: string, note: string) => void
  readonly onEmit: (ev: OpenAgentsEngineEvent) => void
  readonly onPrewarmSnapshotA:
    | ((opts: { readonly conversationId?: string | undefined; readonly cwd: string }) => void | Promise<void>)
    | null
}

export interface EngineFastPathAttemptResult {
  readonly intercepted: boolean
  readonly promptForLlm: string
}

/**
 * Evaluates Agent Q's R0 (<5ms) & R1 (<150ms) fast-path router strictly BEFORE
 * OpenCode/Step-0/LLM startup. Preserves Turn-2 Step-0 virginity on pure phatic
 * turns and queues a compact context note on informative R1 lookups.
 */
export async function attemptEngineFastPathTurn(
  input: EngineFastPathAttemptInput
): Promise<EngineFastPathAttemptResult> {
  const fpOutcome = await input.fastPath.evaluate({
    prompt: input.prompt,
    conversationId: input.targetConvId || undefined,
    turnIndex: input.turnIndex,
    hasAttachments: input.hasAttachments,
    hasActiveSubgoals: input.hasActiveSubgoals,
    evalOrTbenchProfile: input.evalOrTbenchProfile,
    userBypassRequested: input.userBypassRequested,
    lookupContext: input.lookupContext
  })
  input.onRecordTurnCount(input.turnIndex + 1)
  if (!fpOutcome.intercepted || !fpOutcome.replyText || !fpOutcome.receipt) {
    return {
      intercepted: false,
      promptForLlm: fpOutcome.effectivePromptForLlm
    }
  }
  const { replyText, receipt } = fpOutcome
  if (!receipt.elideFromEpochZero && input.targetConvId) {
    input.onQueueContextNote(
      input.targetConvId,
      `[Fast-path lookup context (${receipt.ruleId})] User asked: ${JSON.stringify(input.prompt)} -> Agent Q replied: ${JSON.stringify(replyText)}`
    )
  }
  input.onEmit({
    kind: "reply",
    text: replyText,
    ...input.convField
  })
  if (!input.suppressEndedEvent) {
    input.onEmit({
      kind: "ended",
      ending: "finished",
      text: replyText,
      stats: {
        model: input.requestedModel,
        ttftMs: Math.max(1, Math.round(receipt.elapsedMs)),
        decodeMs: 0,
        outputTokens: 0,
        tokPerSec: 0,
        fastPath: receipt
      },
      ...input.convField
    })
  }
  if (fpOutcome.shouldPrewarmSnapshotA && input.onPrewarmSnapshotA) {
    void Promise.resolve(
      input.onPrewarmSnapshotA({
        conversationId: input.targetConvId || undefined,
        cwd: input.cwd
      })
    ).catch(() => undefined)
  }
  return {
    intercepted: true,
    promptForLlm: fpOutcome.effectivePromptForLlm
  }
}

export function buildEngineFastPathLookupContext(input: {
  readonly convId: string
  readonly cwd: string
  readonly modelId: string
  readonly ledger: {
    readonly goalContract: { readonly verbatimPrompt: string }
    readonly subgoals: ReadonlyArray<{ readonly status: string }>
  } | null
  readonly provider:
    | ((opts: { readonly conversationId?: string | undefined; readonly cwd: string; readonly modelId: string }) => Partial<FastPathRuntimeLookupContext>)
    | null
}): FastPathRuntimeLookupContext {
  const ledgerSummary =
    input.ledger && input.ledger.goalContract.verbatimPrompt.trim().length > 0
      ? {
          goalSummary: input.ledger.goalContract.verbatimPrompt,
          lockedCount: input.ledger.subgoals.filter((s) => s.status === "verified_locked").length,
          totalCount: input.ledger.subgoals.length
        }
      : null
  const extra = input.provider?.({
    ...(input.convId ? { conversationId: input.convId } : {}),
    cwd: input.cwd,
    modelId: input.modelId
  })
  return {
    cwd: input.cwd,
    modelId: input.modelId,
    profileId: "q-desktop",
    ...(ledgerSummary ? { ledgerSummary } : {}),
    ...(extra ?? {})
  }
}
