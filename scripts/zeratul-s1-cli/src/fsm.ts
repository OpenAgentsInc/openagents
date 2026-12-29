/** Layer 0 — Deterministic Control FSM & Calibrated 3-Zone Conformal Action Gate. */
import type { WorkingMemory } from "./workingMemory.ts"

export const LEGAL_TOOLS = ["list", "glob", "grep", "read", "edit", "write", "bash", "exec_vm"] as const
export type ExecutableToolName = (typeof LEGAL_TOOLS)[number]
export type LegalActionName = "ANSWER" | ExecutableToolName

export const READ_ONLY_TOOLS: ReadonlySet<ExecutableToolName> = new Set(["list", "glob", "grep", "read", "exec_vm"])

export interface ActionGateThresholds {
  readonly tauAnswer: number
  readonly tauHigh: number
  readonly marginDelta: number
}

export const REANCHOR_THRESHOLDS: ActionGateThresholds = {
  tauAnswer: 0.748888,
  tauHigh: 0.5,
  marginDelta: 0.5
} as const

export interface ActionScore {
  readonly action: LegalActionName
  readonly score: number
  readonly logit: number
}

export type ToolChoiceSpec =
  | "none"
  | "auto"
  | { readonly type: "function"; readonly function: { readonly name: ExecutableToolName } }

export type RoundZone = "zone1_answer" | "zone2_lock" | "zone3_abstain"

export interface RoundDecision {
  readonly zone: RoundZone
  readonly reason: string
  readonly tools: ReadonlyArray<ExecutableToolName>
  readonly toolChoice: ToolChoiceSpec
  readonly lockedTool?: ExecutableToolName | undefined
  readonly answerProb: number
  readonly topToolProb: number
  readonly margin: number
}

export const isExecutableTool = (name: string): name is ExecutableToolName =>
  (LEGAL_TOOLS as ReadonlyArray<string>).includes(name)

export const isReadOnlyTool = (name: ExecutableToolName): boolean => READ_ONLY_TOOLS.has(name)

export function toolCallSignature(tool: string, args: unknown): string {
  if (args && typeof args === "object" && !Array.isArray(args)) {
    const rec = args as Record<string, unknown>
    const sorted: Record<string, unknown> = {}
    for (const k of Object.keys(rec).sort()) sorted[k] = rec[k]
    return `${tool}:${JSON.stringify(sorted)}`
  }
  return `${tool}:${JSON.stringify(args ?? {})}`
}

export const isDuplicateCall = (wm: WorkingMemory, sig: string): boolean => wm.recentCalls.includes(sig)

export function decideRoundControl(input: {
  readonly wm: WorkingMemory
  readonly maxRounds: number
  readonly scores: ReadonlyArray<ActionScore> | undefined
  readonly proposedSignature?: string | undefined
  readonly thresholds?: ActionGateThresholds | undefined
}): RoundDecision {
  const { wm, maxRounds, scores, proposedSignature } = input
  const t = input.thresholds ?? REANCHOR_THRESHOLDS
  const answerProb = scores?.find((s) => s.action === "ANSWER")?.score ?? 0
  const toolScores = (scores ?? [])
    .filter((s): s is ActionScore & { readonly action: ExecutableToolName } => s.action !== "ANSWER")
    .sort((a, b) => b.score - a.score)

  const top1 = toolScores[0]
  const top2 = toolScores[1]
  const topToolProb = top1?.score ?? 0
  const margin = top1 ? top1.score - (top2?.score ?? 0) : 0
  const forceAnswer = (reason: string): RoundDecision => ({
    zone: "zone1_answer", reason, tools: [], toolChoice: "none", answerProb, topToolProb, margin
  })

  if (wm.round >= maxRounds) return forceAnswer("final_round")
  if (wm.consecToolErrors >= 2) return forceAnswer("consec_tool_errors")
  if (proposedSignature && isDuplicateCall(wm, proposedSignature)) return forceAnswer("duplicate_call")

  const hasUnverifiedEdits = wm.editEpoch > 0 && !wm.lastVerification
  const needsWorkspaceEvidence = wm.evidenceRing.length === 0 && wm.fileSlots.length === 0 && /\b(repo|repository|codebase|project|files?|readme|package\.json|directory|folder|git|tests?|bugs?|errors?)\b/i.test(wm.goal)
  const needsFileMutation = wm.editEpoch === 0 && /\b(fix|write|create|resolve|clean|modify|patch|edit)\b/i.test(wm.goal) && /\.\w{1,6}\b/.test(wm.goal)
  if (answerProb >= t.tauAnswer && !hasUnverifiedEdits && !needsWorkspaceEvidence && !needsFileMutation && !wm.verifyDirective) return forceAnswer("s1_tau_answer")

  if (top1 && top1.score >= t.tauHigh && margin >= t.marginDelta) {
    return { zone: "zone2_lock", reason: "s1_lock_tool", tools: [top1.action], toolChoice: { type: "function", function: { name: top1.action } }, lockedTool: top1.action, answerProb, topToolProb, margin }
  }

  const wantsVm = /\b(checksum|offset|crc|sha|hex|asm|tassadar|exec_vm|compute|calculate|arithmetic|struct)\b/i.test(wm.goal)
  const pool = wantsVm ? toolScores : toolScores.filter((s) => s.action !== "exec_vm")
  let top3: Array<ExecutableToolName> = pool.length > 0 ? pool.slice(0, 3).map((s) => s.action) : ["read", "bash", "edit"]
  if ((hasUnverifiedEdits || wm.consecReadOnly >= 2) && !top3.includes("bash")) top3 = [top3[0]!, top3[1]!, "bash"]

  return { zone: "zone3_abstain", reason: scores && scores.length > 0 ? "s1_abstain_top3" : "s1_offline_top3", tools: top3, toolChoice: "auto", answerProb, topToolProb, margin }
}
