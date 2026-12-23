/**
 * Terminal-Bench container Tactic A/B/C phase monitor, mid-turn audit, and pre-finish
 * verify-repair helpers for `ChatSession` turns (`TC-03` / `#14956`).
 */
import { buildContainerDiagPrompt } from "@openagentsinc/agent/psionic-engine/turn/abortedTurnAndContainerDiag.ts"
import type { DecisionEndpoint } from "@openagentsinc/agent/providers/systemOneDecision.ts"
import type { SessionContainerBinding } from "@openagentsinc/agent/sandbox/containerToolRouter.ts"
import * as Effect from "effect/Effect"
import { cloudCapabilities } from "#capabilities/cloud"
import { tbenchCapabilities } from "#capabilities/tbench"
import type {
  ContainerPhaseDecision,
  ContainerPhaseObservation,
  VerifyJudgeDedupState
} from "../../systemone/containerTactics.ts"
import {
  ChatTurnEvent,
  isLocalPsionicQwen4Endpoint,
  type ChatEndpoint,
  type ReasoningEffortProfile
} from "../provider.ts"
import type { TurnLoopHost } from "../sessionTypes.ts"
import type { ExecutedToolCallRecord } from "../turnToolExecutor.ts"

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
      return { shouldRepair: true, repairContent, noticeEvent, hybridEscalated }
    }
    return { shouldRepair: false, noticeEvent, hybridEscalated: input.hybridEscalated }
  })
}

export interface ContainerInLoopTacticsResult {
  readonly lastPhaseTacticRound: number
  readonly nemotronEffortOverride: ReasoningEffortProfile | undefined
  readonly midTurnAuditDone: boolean
  readonly containerVerifyRepairPasses: number
  readonly hybridEscalated: boolean
  readonly markSuppressTmpSelftest: boolean
  readonly requestFinalizeNotice?: boolean | undefined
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
    let requestFinalizeNotice = false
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
      (input.telemetrySnap.filesEdited.length > 0 ||
        input.containerFileWrites > 0 ||
        input.telemetrySnap.hasRunSelfTest) &&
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
            (elapsedFraction >= 0.65 && input.round + 1 >= 14) ||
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
            ? Math.max(
                1,
                Math.round(
                  (input.effectiveTurnBudgetMs - (Date.now() - input.turnStartedAtMs)) / 1000
                )
              )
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
        (!midTurnAuditDone && elapsedFraction >= 0.70 && input.telemetrySnap.hasRunSelfTest))
    if (tacticDecision?.deterministicCue && !(tacticDecision.selftestThrash && inLoopAuditDue)) {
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
          if (
            input.consecutiveToolErrors >= 2 ||
            input.telemetrySnap.consecutiveIdenticalSelftestFailures >= 2
          ) {
            nemotronEffortOverride = "medium"
          }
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
        if (
          decisionSettings.enabled &&
          phaseWrapUpTriggered &&
          elapsedFraction >= 0.80 &&
          (input.telemetrySnap.consecutiveIdenticalSelftestFailures >= 3 ||
            (input.telemetrySnap.roundsSinceLastAppEdit >= 4 && input.round + 1 >= 16))
        ) {
          requestFinalizeNotice = true
        }
      }
    } else if (
      decisionSettings.enabled &&
      phaseWrapUpTriggered &&
      !tbenchCapabilities.tacticEnablesVerifyRepair(containerTacticProfile) &&
      tacticDecision?.selftestThrash === true &&
      !tacticDecision.fallback &&
      elapsedFraction >= 0.78 &&
      input.telemetrySnap.roundsSinceLastAppEdit >= 4 &&
      input.round + 1 >= 16
    ) {
      requestFinalizeNotice = true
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
      markSuppressTmpSelftest,
      requestFinalizeNotice
    }
  })
}
