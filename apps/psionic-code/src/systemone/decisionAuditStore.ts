/**
 * Layer 2 — System One `DecisionAuditStore` (`PolicyManifest` trace spans & cartridge digests)
 * and re-exported pure System One decision gate policies.
 */
import {
  DECISION_USAGE,
  DEFAULT_DECISION_GATE_SETTINGS,
  DecisionAuditReceipt,
  DecisionGateKind,
  applyDecisionGateSettingsPatch,
  classifyRsiFailureDecision,
  clearDecisionProbeCacheForTests,
  evaluateEscalationDecision,
  evaluateGoalCompletionDecision,
  evaluateToolSafetyDecision,
  formatDecisionStatus,
  isAutoLocalShortlistEnabled,
  isClearlyReadOnlyShellCommand,
  isClearlySafeWorkspaceFileWrite,
  resolveInitialDecisionGateSettings,
  resolveLocalShortlistDecisionEndpoint,
  selectRelevantSkillsDecision,
  type DecisionAuditStoreLike,
  type DecisionGateSettings,
  type EscalationDecision,
  type GoalCompletionDecision,
  type RsiClassificationDecision,
  type ToolSafetyDecision
} from "@openagentsinc/agent/psionic-engine/turn/decisionGatePolicies.ts"
import {
  buildDefaultPolicyManifest,
  extractActiveCartridgeDigests,
  getComponentPin,
  nextTraceSpanId,
  type ComponentTraceSpan,
  type PolicyManifest
} from "./manifest.ts"

export {
  DECISION_USAGE,
  DEFAULT_DECISION_GATE_SETTINGS,
  DecisionAuditReceipt,
  DecisionGateKind,
  applyDecisionGateSettingsPatch,
  classifyRsiFailureDecision,
  clearDecisionProbeCacheForTests,
  evaluateEscalationDecision,
  evaluateGoalCompletionDecision,
  evaluateToolSafetyDecision,
  formatDecisionStatus,
  isAutoLocalShortlistEnabled,
  isClearlyReadOnlyShellCommand,
  isClearlySafeWorkspaceFileWrite,
  resolveInitialDecisionGateSettings,
  resolveLocalShortlistDecisionEndpoint,
  selectRelevantSkillsDecision,
  type DecisionAuditStoreLike,
  type DecisionGateSettings,
  type EscalationDecision,
  type GoalCompletionDecision,
  type RsiClassificationDecision,
  type ToolSafetyDecision
}

export class DecisionAuditStore implements DecisionAuditStoreLike {
  private readonly receipts: Array<DecisionAuditReceipt> = []
  private readonly spans: Array<ComponentTraceSpan> = []
  private readonly maxReceipts: number
  private manifest: PolicyManifest
  private currentTurnNumber = 1

  constructor(maxReceipts: number = 128, manifest?: PolicyManifest) {
    this.maxReceipts = maxReceipts
    this.manifest = manifest ?? buildDefaultPolicyManifest()
  }

  getManifest(): PolicyManifest {
    return this.manifest
  }

  setManifest(manifest: PolicyManifest): void {
    this.manifest = manifest
  }

  setTurnNumber(turnNumber: number): void {
    this.currentTurnNumber = turnNumber
  }

  recordSpan(span: ComponentTraceSpan): void {
    this.spans.push(span)
    if (this.spans.length > this.maxReceipts * 2) {
      this.spans.splice(0, this.spans.length - this.maxReceipts * 2)
    }
  }

  record(receipt: DecisionAuditReceipt): void {
    this.receipts.push(receipt)
    if (this.receipts.length > this.maxReceipts) {
      this.receipts.splice(0, this.receipts.length - this.maxReceipts)
    }
    const pin = getComponentPin(this.manifest, receipt.kind)
    const activeCartridgeDigests = extractActiveCartridgeDigests(pin?.moduleStack)
    this.recordSpan({
      spanId: nextTraceSpanId(),
      componentId: pin?.id ?? `so.${receipt.kind}.v1`,
      kind: receipt.kind,
      implDigest: pin?.implDigest ?? "unpinned",
      manifestDigest: this.manifest.manifestDigest,
      turnNumber: this.currentTurnNumber,
      startedAt: receipt.timestamp,
      latencyMs: receipt.latencyMs,
      model: receipt.model,
      layout: receipt.layout,
      fallback: receipt.fallback,
      verdict: receipt.verdict,
      probabilities: receipt.probabilities,
      ...(activeCartridgeDigests !== undefined
        ? { activeCartridgeDigests: [...activeCartridgeDigests] }
        : {})
    })
  }

  getReceipts(): ReadonlyArray<DecisionAuditReceipt> {
    return this.receipts
  }

  getSpans(): ReadonlyArray<ComponentTraceSpan> {
    return this.spans
  }

  clear(): void {
    this.receipts.length = 0
    this.spans.length = 0
  }
}
