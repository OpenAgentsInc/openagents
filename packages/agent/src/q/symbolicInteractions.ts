// Firm reason: 6 (Approved packages/agent TypeScript Effect v4 bridge between Agent Q QSymbolicStateLedger and OpenAgents Protocol v1 Interactions).
/**
 * Agent Q `QSymbolicStateLedger` <-> OpenAgents Protocol `Interaction` (`ixn_`) Bridge
 * (`packages/agent/src/q/symbolicInteractions.ts`).
 *
 * 1. `synthesizeAgentQSessionInteraction`: Extracts pointed multiple-choice questions and
 *    secret-redacted supporting context from `QSymbolicStateLedger`, while enforcing
 *    `#authority` dynamic session taint narrowing (`tainted_session_narrowed_always_allow_to_ask`)
 *    before external sends (`email` / `slack` / `sms` / `mcp_push`).
 * 2. `applyInteractionResolutionToPersistedSession`: Atomically appends the resolved
 *    stakeholder decision into `compactionImmuneConstraints`, prunes the disambiguated
 *    `activeHypotheses` entry, marks an Epoch boundary (`subgoal_locked`) so Snapshot B
 *    never invalidates mid-epoch (`prefixInvalidations === 0`), and formats the attributed
 *    resume turn prompt.
 */
import { Schema } from "effect"
import {
  applyInteractionResolutionToSymbolicLedger,
  formatInteractionResumePrompt,
  synthesizeInteractionFromSymbolicLedger,
  type InteractionChoice,
  type InteractionDeliveryChannel,
  type InteractionState,
  type SynthesizedInteractionDraft
} from "@openagentsinc/shared/interactions.ts"
import {
  evaluateQAuthorityReversibilityLandmarkGate,
  loadPersistedSymbolicLedger,
  persistSessionSymbolicLedger,
  resolveSessionSymbolicLedgerPath,
  type QLiveSymbolicSessionRuntime
} from "./liveSymbolicHarness.ts"
import {
  createInitialSymbolicStateLedger,
  QSymbolicStateLedgerSchema,
  renderEpochCompiledLedgerPrompt,
  type QSymbolicStateLedger
} from "./symbolicLedger.ts"

export interface SynthesizeAgentQInteractionInput {
  readonly ledger?: QSymbolicStateLedger | null | undefined
  readonly sessionTitle?: string | undefined
  readonly guidance?: string | undefined
  readonly recentQuestionText?: string | undefined
  readonly channel?: InteractionDeliveryChannel | undefined
  readonly sessionTainted?: boolean | undefined
  readonly taintSources?: ReadonlyArray<string> | undefined
  readonly confirmTaintedSend?: boolean | undefined
}

export interface SynthesizedAgentQInteractionResult {
  readonly draft: SynthesizedInteractionDraft
  readonly recommendedState: InteractionState
  readonly heldForTaintConfirmation: boolean
  readonly taintReason: string | null
}

const isExternalDeliveryChannel = (
  channel: InteractionDeliveryChannel | undefined
): boolean =>
  channel === "email" ||
  channel === "slack" ||
  channel === "sms" ||
  channel === "mcp_push"

export const synthesizeAgentQSessionInteraction = (
  input: SynthesizeAgentQInteractionInput
): SynthesizedAgentQInteractionResult => {
  const draft = synthesizeInteractionFromSymbolicLedger({
    ledger: input.ledger,
    ...(input.guidance !== undefined ? { guidance: input.guidance } : {}),
    ...(input.sessionTitle !== undefined ? { sessionTitle: input.sessionTitle } : {}),
    ...(input.recentQuestionText !== undefined
      ? { recentQuestionText: input.recentQuestionText }
      : {})
  })

  const tainted = Boolean(input.sessionTainted)
  const externalSend = isExternalDeliveryChannel(input.channel)
  if (tainted && externalSend && input.confirmTaintedSend !== true) {
    const gate = evaluateQAuthorityReversibilityLandmarkGate({
      reversibilityTier: 3,
      hasReversiblePass: true,
      unlockedSubgoals: 0,
      regressedSubgoals: 0,
      configuredDecision: "allow",
      capability: "send",
      tainted: true,
      insideWorkspace: true
    })
    return {
      draft,
      recommendedState: "draft",
      heldForTaintConfirmation: gate.decision !== "allow",
      taintReason: gate.reason
    }
  }

  return {
    draft,
    recommendedState: "open",
    heldForTaintConfirmation: false,
    taintReason: null
  }
}

export interface ApplyAgentQInteractionResolutionInput {
  readonly sessionsRoot: string
  readonly sessionId: string
  readonly initialPromptFallback?: string | undefined
  readonly interaction: {
    readonly interactionId: string
    readonly title: string
    readonly prompt: string
    readonly choices: ReadonlyArray<InteractionChoice>
  }
  readonly resolution: {
    readonly channel: InteractionDeliveryChannel
    readonly respondentLabel: string
    readonly choiceId?: string | undefined
    readonly choiceLabel?: string | undefined
    readonly freeformText?: string | undefined
  }
  readonly runtime?: QLiveSymbolicSessionRuntime | null | undefined
}

export interface ApplyAgentQInteractionResolutionResult {
  readonly ledgerPath: string
  readonly ledger: QSymbolicStateLedger
  readonly epochLedgerXml: string
  readonly appliedRule: string
  readonly resolvedHypothesisId: string | null
  readonly resumePrompt: string
}

export const applyInteractionResolutionToPersistedSession = (
  input: ApplyAgentQInteractionResolutionInput
): ApplyAgentQInteractionResolutionResult => {
  const ledgerPath = resolveSessionSymbolicLedgerPath(input.sessionsRoot, input.sessionId)
  const existing =
    input.runtime?.ledger ??
    loadPersistedSymbolicLedger(ledgerPath) ??
    createInitialSymbolicStateLedger(
      input.initialPromptFallback?.trim() || input.interaction.title || "(interactive coding session)"
    )

  const applied = applyInteractionResolutionToSymbolicLedger(
    existing,
    input.interaction,
    input.resolution
  )

  const validatedLedger = Schema.decodeUnknownSync(QSymbolicStateLedgerSchema)(applied.ledger)
  persistSessionSymbolicLedger(ledgerPath, validatedLedger)

  if (input.runtime) {
    input.runtime.ledger = validatedLedger
    if (applied.resolvedHypothesisId) {
      input.runtime.hypothesisTracker.removeHypothesis(applied.resolvedHypothesisId)
      if (input.runtime.hypothesisTracker.getActiveHypothesisCount() < 2) {
        input.runtime.ranDistinguishingProbeSinceHypotheses = true
      }
    }
    input.runtime.pendingEpochBoundaryReason = "subgoal_locked"
  }

  const resumePrompt = formatInteractionResumePrompt(input.interaction, input.resolution)
  return {
    ledgerPath,
    ledger: validatedLedger,
    epochLedgerXml: renderEpochCompiledLedgerPrompt(validatedLedger),
    appliedRule: applied.appliedRule,
    resolvedHypothesisId: applied.resolvedHypothesisId,
    resumePrompt
  }
}
