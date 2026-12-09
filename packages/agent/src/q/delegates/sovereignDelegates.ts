// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — Agent Q Sovereign Cloud Delegation Orchestrator & Patch Landing)
/**
 * Agent Q Sovereign External Delegation Orchestrator
 * (`packages/agent/src/q/delegates/sovereignDelegates.ts`).
 *
 * Implements `docs/agent-q/MASTER_SPEC.md` §6, §7.3, Q4 and
 * `docs/agent-q/ANTIGRAVITY_AND_CLAUDE_DELEGATION_SPEC.md` §5–§6 (#14403, #14404).
 */
import { execFile, spawn } from "node:child_process"
import crypto from "node:crypto"
import fsSync from "node:fs"
import fs from "node:fs/promises"
import path from "node:path"
import { promisify } from "node:util"
import {
  applyCalibrationMap,
  type BinnedCalibrationMapV1,
  type CalibrationRefusalReason
} from "@openagentsinc/shared/decision-calibration.ts"
import {
  resolveDecisionThreshold,
  type DecisionBlock
} from "@openagentsinc/shared/decision-settings.ts"
import { FileOperationLockManager } from "../../harness/locksAndBudget.ts"
import {
  computeQApproachSignature,
  evaluateQAuthorityDelegateGate,
  normalizeQDelegationMode,
  type QDelegationExecutionMode,
  type QLivePolicyDecision
} from "../liveSymbolicHarness.ts"
import { redactSecretsForAtif } from "../lora/rank8LoraAndQuarantine.ts"
import type { QClassEExecutorApi } from "../seams.ts"
import type { QSessionTaintState } from "../spine.ts"
import type { QSymbolicStateLedger } from "../symbolicLedger.ts"
import {
  buildSanitizedDelegateEnv,
  compileSovereignDelegationBrief,
  computeExpectedTotalCostLossUnits,
  countBufferLines,
  evaluateTwoGateEscalation,
  NEUTRALIZED_GIT_ARGS,
  prepareIsolatedAntigravityHome,
  verifyUnifiedDiffWithClassE,
  type LoopbackProviderProxyHandle,
  type QDelegateAuthMode,
  type QDelegationPatchLandingStatus,
  type QEscalationDecision,
  type QExternalCodingDelegateTarget,
  type QSovereignDelegateKind
} from "./sovereignProxyAndDiff.ts"

export * from "./sovereignProxyAndDiff.ts"
export { isSafeWorktreeConfinedApproval } from "../../delegates/worktreeConfinement.ts"

const execFileAsync = promisify(execFile)

export const AGENT_Q_DELEGATION_RECEIPT_SCHEMA = "openagents.agent-q.delegation.v1" as const

// ============================================================================
// Calibrated Confidence Cascade & Stall-Combined Escalation (#14608 D4)
// ============================================================================

export interface QConfidenceCascadeCalibrationSpec {
  readonly map: BinnedCalibrationMapV1
  readonly modelIdentity: string
  readonly questionSetDigest: string
  readonly minSamples?: number | undefined
}

export interface QConfidenceCascadeInput {
  readonly delegateConnected: boolean
  readonly mode?: QDelegationExecutionMode | number | undefined
  readonly configuredDecision?: QLivePolicyDecision | undefined
  readonly taintState?: QSessionTaintState | undefined
  readonly secretScrubbed?: boolean | undefined
  readonly insideWorkspace?: boolean | undefined
  readonly localConfidenceProb: number
  readonly calibration?: QConfidenceCascadeCalibrationSpec | undefined
  readonly decisionOverrides?: Readonly<Record<string, number | DecisionBlock>> | undefined
  readonly expectedLossLocal: number
  readonly expectedLossCloud: number
}

export interface QConfidenceCascadeEvaluation {
  readonly decision: QEscalationDecision
  readonly reason: string
  readonly rawLocalConfidence: number
  readonly calibratedLocalConfidence: number
  readonly localConfidenceBps: number
  readonly minLocalConfidenceBps: number
  readonly expectedLossLocal: number
  readonly expectedLossCloud: number
  readonly calibrationApplied: boolean
  readonly calibrationRefusalReason: CalibrationRefusalReason | null
  readonly authorityGateDecision: QLivePolicyDecision
}

/**
 * Exact TypeScript mirror of `q_auth_confidence_cascade_escalate` in
 * `#authority runtime/agent/q_authority.coax` (#14608 D4).
 *
 * Enforces all hard taint, mode, secret-scrubbing, workspace confinement, and
 * `QA_CAP_SEND` capability walls via `evaluateQAuthorityDelegateGate`, resolves
 * the named `delegate.escalate.confidence` threshold (default `0.78` / `7800` bps),
 * applies optional fail-closed probability calibration, and escalates early iff
 * `localConfidenceBps < minLocalConfidenceBps && expectedLossCloud < expectedLossLocal`.
 */
export const evaluateQAuthorityConfidenceCascade = (
  input: QConfidenceCascadeInput
): QConfidenceCascadeEvaluation => {
  const mode = input.mode ?? "worktree_patch"
  const configuredDecision = input.configuredDecision ?? "allow"
  const tainted = (input.taintState ?? "clean") === "tainted"
  const secretScrubbed = input.secretScrubbed ?? true
  const insideWorkspace = input.insideWorkspace ?? true

  const minThreshold = resolveDecisionThreshold(
    "delegate.escalate.confidence",
    input.decisionOverrides
  )
  const minLocalConfidenceBps = Math.round(minThreshold * 10_000)

  const gate = evaluateQAuthorityDelegateGate({
    delegateConnected: input.delegateConnected,
    mode,
    configuredDecision,
    tainted,
    secretScrubbed,
    insideWorkspace
  })

  if (gate.decision === "deny") {
    const rawBps = Number.isFinite(input.localConfidenceProb)
      ? Math.round(input.localConfidenceProb * 10_000)
      : -1
    return {
      decision: "stay_local",
      reason: gate.reason,
      rawLocalConfidence: input.localConfidenceProb,
      calibratedLocalConfidence: input.localConfidenceProb,
      localConfidenceBps: rawBps,
      minLocalConfidenceBps,
      expectedLossLocal: input.expectedLossLocal,
      expectedLossCloud: input.expectedLossCloud,
      calibrationApplied: false,
      calibrationRefusalReason: null,
      authorityGateDecision: gate.decision
    }
  }

  let effectiveConfidence = input.localConfidenceProb
  let calibrationApplied = false
  let calibrationRefusalReason: CalibrationRefusalReason | null = null

  if (input.calibration) {
    const cal = applyCalibrationMap(input.calibration.map, {
      modelIdentity: input.calibration.modelIdentity,
      questionSetDigest: input.calibration.questionSetDigest,
      rawProbability: input.localConfidenceProb,
      ...(input.calibration.minSamples !== undefined
        ? { minSamples: input.calibration.minSamples }
        : {})
    })
    if (!cal.ok) {
      calibrationRefusalReason = cal.reason
      return {
        decision: "stay_local",
        reason: `calibration_refused:${cal.reason}`,
        rawLocalConfidence: input.localConfidenceProb,
        calibratedLocalConfidence: input.localConfidenceProb,
        localConfidenceBps: Number.isFinite(input.localConfidenceProb)
          ? Math.round(input.localConfidenceProb * 10_000)
          : -1,
        minLocalConfidenceBps,
        expectedLossLocal: input.expectedLossLocal,
        expectedLossCloud: input.expectedLossCloud,
        calibrationApplied: false,
        calibrationRefusalReason,
        authorityGateDecision: gate.decision
      }
    }
    effectiveConfidence = cal.calibratedProbability
    calibrationApplied = true
  }

  if (
    !Number.isFinite(effectiveConfidence) ||
    effectiveConfidence < 0 ||
    effectiveConfidence > 1 ||
    !Number.isFinite(input.expectedLossLocal) ||
    !Number.isFinite(input.expectedLossCloud) ||
    input.expectedLossLocal < 0 ||
    input.expectedLossCloud < 0
  ) {
    return {
      decision: "stay_local",
      reason: "invalid_cascade_inputs",
      rawLocalConfidence: input.localConfidenceProb,
      calibratedLocalConfidence: effectiveConfidence,
      localConfidenceBps: Number.isFinite(effectiveConfidence)
        ? Math.round(effectiveConfidence * 10_000)
        : -1,
      minLocalConfidenceBps,
      expectedLossLocal: input.expectedLossLocal,
      expectedLossCloud: input.expectedLossCloud,
      calibrationApplied,
      calibrationRefusalReason,
      authorityGateDecision: gate.decision
    }
  }

  const localConfidenceBps = Math.round(effectiveConfidence * 10_000)
  if (localConfidenceBps >= minLocalConfidenceBps) {
    return {
      decision: "stay_local",
      reason: "local_confidence_sufficient",
      rawLocalConfidence: input.localConfidenceProb,
      calibratedLocalConfidence: effectiveConfidence,
      localConfidenceBps,
      minLocalConfidenceBps,
      expectedLossLocal: input.expectedLossLocal,
      expectedLossCloud: input.expectedLossCloud,
      calibrationApplied,
      calibrationRefusalReason,
      authorityGateDecision: gate.decision
    }
  }

  if (input.expectedLossCloud >= input.expectedLossLocal) {
    return {
      decision: "stay_local",
      reason: "cloud_not_cheaper_than_local",
      rawLocalConfidence: input.localConfidenceProb,
      calibratedLocalConfidence: effectiveConfidence,
      localConfidenceBps,
      minLocalConfidenceBps,
      expectedLossLocal: input.expectedLossLocal,
      expectedLossCloud: input.expectedLossCloud,
      calibrationApplied,
      calibrationRefusalReason,
      authorityGateDecision: gate.decision
    }
  }

  const decision: QEscalationDecision = gate.decision === "allow" ? "allow" : "ask_taint"
  return {
    decision,
    reason:
      decision === "allow"
        ? "confidence_cascade_escalate"
        : "confidence_cascade_escalate_requires_approval",
    rawLocalConfidence: input.localConfidenceProb,
    calibratedLocalConfidence: effectiveConfidence,
    localConfidenceBps,
    minLocalConfidenceBps,
    expectedLossLocal: input.expectedLossLocal,
    expectedLossCloud: input.expectedLossCloud,
    calibrationApplied,
    calibrationRefusalReason,
    authorityGateDecision: gate.decision
  }
}

export type QSovereignEscalationTrigger =
  | "none"
  | "pre_turn"
  | "progress_stall"
  | "confidence_cascade"

export interface SovereignDelegationCascadeInput {
  readonly delegateConnected: boolean
  readonly mode?: QDelegationExecutionMode | number | undefined
  readonly configuredDecision?: QLivePolicyDecision | undefined
  readonly taintState?: QSessionTaintState | undefined
  readonly secretScrubbed?: boolean | undefined
  readonly insideWorkspace?: boolean | undefined
  // Two-Gate Pre-Turn & Stall Signals
  readonly explicitUserTag?: boolean | undefined
  readonly initialTokens?: number | undefined
  readonly consecutiveThinkCaps?: number | undefined
  readonly madeEdit?: boolean | undefined
  readonly unchangedFailCycles?: number | undefined
  // Calibrated Confidence Cascade Signals
  readonly localConfidenceProb?: number | undefined
  readonly calibration?: QConfidenceCascadeCalibrationSpec | undefined
  readonly decisionOverrides?: Readonly<Record<string, number | DecisionBlock>> | undefined
  readonly expectedLossLocal?: number | undefined
  readonly expectedLossCloud?: number | undefined
  readonly localLossSpec?:
    | {
        readonly computeCents: number
        readonly lambdaTimeBps: number
        readonly tAgentSec: number
        readonly passBps?: number | undefined
        readonly fallbackCents: number
      }
    | undefined
  readonly cloudLossSpec?:
    | {
        readonly computeCents: number
        readonly lambdaTimeBps: number
        readonly tAgentSec: number
        readonly passBps: number
        readonly fallbackCents: number
      }
    | undefined
}

export interface SovereignDelegationCascadeDecision {
  readonly decision: QEscalationDecision
  readonly trigger: QSovereignEscalationTrigger
  readonly reason: string
  readonly authorityGateDecision: QLivePolicyDecision
  readonly confidenceCascade: QConfidenceCascadeEvaluation | null
}

/**
 * Combined sovereign delegation escalation policy wiring calibrated confidence
 * cascades alongside Two-Gate pre-turn and progress-stall triggers (#14608 D4):
 * - Always enforces the hard `#authority` delegate gate (taint, scrubbing, workspace, mode).
 * - Low-confidence hard tasks escalate early via `confidence_cascade` whenever
 *   `L(cloud) < L(local)` (avoiding wasted stall cycles).
 * - High-confidence easy/medium tasks stay `$0.00` local on `Qwen4`.
 * - Stall triggers (`consecutiveThinkCaps >= 2 && !madeEdit`, `unchangedFailCycles >= 3`)
 *   and pre-turn triggers (`explicitUserTag`, `initialTokens > 200_000`) remain active
 *   as safety nets even when local confidence was initially high.
 */
export const evaluateSovereignDelegationCascade = (
  input: SovereignDelegationCascadeInput
): SovereignDelegationCascadeDecision => {
  const mode = input.mode ?? "worktree_patch"
  const configuredDecision = input.configuredDecision ?? "allow"
  const taintState: QSessionTaintState = input.taintState ?? "clean"
  const secretScrubbed = input.secretScrubbed ?? true
  const insideWorkspace = input.insideWorkspace ?? true

  const gate = evaluateQAuthorityDelegateGate({
    delegateConnected: input.delegateConnected,
    mode,
    configuredDecision,
    tainted: taintState === "tainted",
    secretScrubbed,
    insideWorkspace
  })

  if (gate.decision === "deny") {
    return {
      decision: "stay_local",
      trigger: "none",
      reason: gate.reason,
      authorityGateDecision: gate.decision,
      confidenceCascade: null
    }
  }

  const explicitUserTag = input.explicitUserTag ?? false
  const initialTokens = input.initialTokens ?? 0
  const consecutiveThinkCaps = input.consecutiveThinkCaps ?? 0
  const madeEdit = input.madeEdit ?? false
  const unchangedFailCycles = input.unchangedFailCycles ?? 0

  const preTurn = explicitUserTag || initialTokens > 200_000
  const stall = (consecutiveThinkCaps >= 2 && !madeEdit) || unchangedFailCycles >= 3
  const twoGateDecision = evaluateTwoGateEscalation({
    delegateConnected: input.delegateConnected,
    explicitUserTag,
    initialTokens,
    consecutiveThinkCaps,
    madeEdit,
    unchangedFailCycles,
    taintState
  })

  if (twoGateDecision !== "stay_local") {
    const decision: QEscalationDecision = gate.decision === "allow" ? "allow" : "ask_taint"
    return {
      decision,
      trigger: preTurn ? "pre_turn" : stall ? "progress_stall" : "pre_turn",
      reason: preTurn ? "two_gate_pre_turn_escalation" : "two_gate_progress_stall_escalation",
      authorityGateDecision: gate.decision,
      confidenceCascade: null
    }
  }

  if (input.localConfidenceProb !== undefined) {
    let calibratedProbForLoss = input.localConfidenceProb
    if (input.calibration) {
      const probeCal = applyCalibrationMap(input.calibration.map, {
        modelIdentity: input.calibration.modelIdentity,
        questionSetDigest: input.calibration.questionSetDigest,
        rawProbability: input.localConfidenceProb,
        ...(input.calibration.minSamples !== undefined
          ? { minSamples: input.calibration.minSamples }
          : {})
      })
      if (probeCal.ok) {
        calibratedProbForLoss = probeCal.calibratedProbability
      }
    }

    const expectedLossLocal =
      input.expectedLossLocal ??
      (input.localLossSpec
        ? computeExpectedTotalCostLossUnits({
            computeCents: input.localLossSpec.computeCents,
            lambdaTimeBps: input.localLossSpec.lambdaTimeBps,
            tAgentSec: input.localLossSpec.tAgentSec,
            passBps:
              input.localLossSpec.passBps ??
              Math.round(Math.max(0, Math.min(1, calibratedProbForLoss)) * 10_000),
            fallbackCents: input.localLossSpec.fallbackCents
          })
        : -1)

    const expectedLossCloud =
      input.expectedLossCloud ??
      (input.cloudLossSpec ? computeExpectedTotalCostLossUnits(input.cloudLossSpec) : -1)

    const cascade = evaluateQAuthorityConfidenceCascade({
      delegateConnected: input.delegateConnected,
      mode,
      configuredDecision,
      taintState,
      secretScrubbed,
      insideWorkspace,
      localConfidenceProb: input.localConfidenceProb,
      calibration: input.calibration,
      decisionOverrides: input.decisionOverrides,
      expectedLossLocal,
      expectedLossCloud
    })

    if (cascade.decision !== "stay_local") {
      return {
        decision: cascade.decision,
        trigger: "confidence_cascade",
        reason: cascade.reason,
        authorityGateDecision: gate.decision,
        confidenceCascade: cascade
      }
    }

    return {
      decision: "stay_local",
      trigger: "none",
      reason: cascade.reason,
      authorityGateDecision: gate.decision,
      confidenceCascade: cascade
    }
  }

  return {
    decision: "stay_local",
    trigger: "none",
    reason: "stay_local_default",
    authorityGateDecision: gate.decision,
    confidenceCascade: null
  }
}

export interface QSovereignDelegationReceiptV1 {
  readonly schema: typeof AGENT_Q_DELEGATION_RECEIPT_SCHEMA
  readonly version: 1
  readonly parentSessionId: string
  readonly handle: string
  readonly subagentId: string
  readonly providerSessionId: string | null
  readonly target: QExternalCodingDelegateTarget
  readonly model: string | null
  readonly mode: QDelegationExecutionMode
  readonly policyDecision: QLivePolicyDecision
  readonly taintState: QSessionTaintState
  readonly secretScrubbed: boolean
  readonly secretsRedactedCount: number
  readonly worktreePath: string | null
  readonly changedFiles: ReadonlyArray<string>
  readonly diffLineCount: number
  readonly classEDiffReceiptSha256: string | null
  readonly localVerifyCommand: string | null
  readonly localVerifyExitCode: number | null
  readonly repairAttempted: boolean
  readonly patchLandingStatus: QDelegationPatchLandingStatus
  readonly costUsd: number
  readonly durationMs: number
  readonly completedAtMs: number
}

// ============================================================================
// Hardened Git Worktree Creation, Uncommitted Parent Overlay & Patch Landing
// ============================================================================

const runGitBuffer = (
  args: ReadonlyArray<string>,
  cwd: string,
  stdinBuf?: Buffer,
  timeoutMs = 20_000
): Promise<{ readonly code: number; readonly stdout: Buffer; readonly stderr: string }> =>
  new Promise((resolve) => {
    const child = spawn("git", [...NEUTRALIZED_GIT_ARGS, ...args], {
      cwd,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: "0",
        SSH_CONNECTION: "1"
      },
      stdio: ["pipe", "pipe", "pipe"]
    })
    const outChunks: Array<Buffer> = []
    let errText = ""
    const timer = setTimeout(() => {
      child.kill("SIGKILL")
    }, timeoutMs)

    child.stdout.on("data", (c: Buffer) => outChunks.push(c))
    child.stderr.on("data", (c: Buffer) => {
      errText += c.toString("utf8")
    })
    child.on("error", (err) => {
      clearTimeout(timer)
      resolve({ code: 1, stdout: Buffer.alloc(0), stderr: err.message })
    })
    child.on("close", (code) => {
      clearTimeout(timer)
      resolve({ code: code ?? 1, stdout: Buffer.concat(outChunks), stderr: errText })
    })
    if (stdinBuf && stdinBuf.length > 0) {
      child.stdin.write(stdinBuf)
    }
    child.stdin.end()
  })

const runShellVerifyCommand = (
  command: string,
  cwd: string,
  timeoutMs = 120_000
): Promise<{ readonly exitCode: number; readonly output: string }> =>
  new Promise((resolve) => {
    const child = spawn("/bin/sh", ["-lc", command], {
      cwd,
      env: {
        ...process.env,
        CI: "1",
        GIT_TERMINAL_PROMPT: "0",
        SSH_CONNECTION: "1"
      },
      stdio: ["ignore", "pipe", "pipe"]
    })
    let combined = ""
    const append = (c: Buffer) => {
      if (combined.length < 16_384) {
        combined += c.toString("utf8")
      }
    }
    const timer = setTimeout(() => {
      child.kill("SIGKILL")
    }, timeoutMs)
    child.stdout.on("data", append)
    child.stderr.on("data", append)
    child.on("error", (err) => {
      clearTimeout(timer)
      resolve({ exitCode: 1, output: err.message })
    })
    child.on("close", (code) => {
      clearTimeout(timer)
      resolve({ exitCode: code ?? 1, output: combined.trim() })
    })
  })

export interface PreparedNeutralizedWorktree {
  readonly worktreeDir: string
  readonly baselineCommitSha: string
  readonly exportDeltaPatch: () => Promise<{
    readonly binaryPatch: Buffer
    readonly unifiedZeroContextDiff: string
    readonly resolvePreImageLineCount: (relPath: string) => Promise<number>
  }>
  readonly removeWorktree: () => Promise<void>
}

export const createNeutralizedOverlayWorktree = async (input: {
  readonly repoRootCwd: string
  readonly targetLabel: string
  readonly worktreesParentDir?: string | undefined
}): Promise<PreparedNeutralizedWorktree> => {
  const absRepo = (() => {
    const resolved = path.resolve(input.repoRootCwd)
    try {
      return fsSync.realpathSync(resolved)
    } catch {
      return resolved
    }
  })()
  const parentBase = input.worktreesParentDir ?? path.dirname(absRepo)
  const repoSlug = path.basename(absRepo).replace(/[^a-zA-Z0-9._-]/g, "-")
  const wtDir = path.join(
    parentBase,
    `.oa-q-wt-${repoSlug}-${input.targetLabel}-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`
  )

  const addRes = await runGitBuffer(
    ["worktree", "add", "--detach", wtDir, "HEAD"],
    absRepo,
    undefined,
    25_000
  )
  if (addRes.code !== 0) {
    throw new Error(`Failed to create neutralized git worktree at ${wtDir}: ${addRes.stderr.trim()}`)
  }

  // 1. Overlay uncommitted tracked modifications/staged changes from `absRepo`
  const parentTrackedDiff = await runGitBuffer(["diff", "--binary", "HEAD"], absRepo)
  if (parentTrackedDiff.code === 0 && parentTrackedDiff.stdout.length > 0) {
    await runGitBuffer(["apply", "--whitespace=nowarn"], wtDir, parentTrackedDiff.stdout)
  }

  // 2. Overlay untracked non-ignored files from `absRepo`
  const untrackedRes = await runGitBuffer(
    ["ls-files", "--others", "--exclude-standard", "-z"],
    absRepo
  )
  if (untrackedRes.code === 0 && untrackedRes.stdout.length > 0) {
    const relPaths = untrackedRes.stdout
      .toString("utf8")
      .split("\0")
      .filter((p) => p.length > 0 && !p.startsWith(".oa-"))
    for (const rel of relPaths.slice(0, 250)) {
      const srcPath = path.join(absRepo, rel)
      const dstPath = path.join(wtDir, rel)
      try {
        const st = await fs.lstat(srcPath)
        if (st.isFile() && st.size <= 8 * 1024 * 1024) {
          await fs.mkdir(path.dirname(dstPath), { recursive: true })
          await fs.copyFile(srcPath, dstPath)
        }
      } catch {
        // Ignore transient untracked files that disappeared mid-copy
      }
    }
  }

  // 3. Snapshot exact baseline inside the disposable detached worktree
  await runGitBuffer(["add", "-A"], wtDir)
  await runGitBuffer(
    [
      "-c",
      "user.name=OpenAgents Delegate Baseline",
      "-c",
      "user.email=delegate-baseline@openagents.local",
      "commit",
      "--allow-empty",
      "-qm",
      "oa-delegate-baseline"
    ],
    wtDir
  )
  const revRes = await runGitBuffer(["rev-parse", "HEAD"], wtDir)
  const baselineCommitSha = revRes.stdout.toString("utf8").trim()

  const exportDeltaPatch = async () => {
    await runGitBuffer(["add", "-N", "."], wtDir)
    const [binDiff, u0Diff] = await Promise.all([
      runGitBuffer(["diff", "--binary", baselineCommitSha], wtDir),
      runGitBuffer(["diff", "-U0", "--no-ext-diff", baselineCommitSha], wtDir)
    ])
    const resolvePreImageLineCount = async (relPath: string): Promise<number> => {
      const blobRes = await runGitBuffer(["show", `${baselineCommitSha}:${relPath}`], wtDir)
      if (blobRes.code !== 0) return 0
      return countBufferLines(blobRes.stdout.toString("utf8"))
    }
    return {
      binaryPatch: binDiff.stdout,
      unifiedZeroContextDiff: u0Diff.stdout.toString("utf8"),
      resolvePreImageLineCount
    }
  }

  const removeWorktree = async () => {
    await runGitBuffer(["worktree", "remove", "--force", wtDir], absRepo, undefined, 20_000).catch(
      () => undefined
    )
    if (fsSync.existsSync(wtDir)) {
      await fs.rm(wtDir, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  return {
    worktreeDir: wtDir,
    baselineCommitSha,
    exportDeltaPatch,
    removeWorktree
  }
}

// ============================================================================
// Sovereign Delegate Orchestrator (`sub-NN` Handles + Patch Landing + Ledger)
// ============================================================================

export interface SovereignDelegateHandleBinding {
  readonly handle: string
  readonly parentSessionId: string
  readonly target: QExternalCodingDelegateTarget
  subagentId: string
  providerSessionId: string | null
  lastWorktreePath: string | null
  lastModel: string | null
  updatedAtMs: number
}

export interface SovereignDelegateAdapterRunInput {
  readonly target: QExternalCodingDelegateTarget
  readonly parentSessionId: string
  readonly prompt: string
  readonly systemBriefXml: string
  readonly description: string
  readonly cwd: string
  readonly mode: QDelegationExecutionMode
  readonly existingSubagentId?: string | undefined
  readonly model?: string | undefined
  readonly effort?: "low" | "medium" | "high" | "max" | undefined
  readonly maxBudgetUsd?: number | undefined
  readonly sanitizedEnv: Readonly<Record<string, string>>
}

export interface SovereignDelegateAdapterRunOutput {
  readonly subagentId: string
  readonly providerSessionId?: string | null | undefined
  readonly model?: string | null | undefined
  readonly summaryText: string
  readonly costUsd?: number | undefined
}

export interface QSovereignDelegateOrchestratorOptions {
  readonly classEExecutor: QClassEExecutorApi
  readonly fileLockManager?: FileOperationLockManager | undefined
  readonly proxy?: LoopbackProviderProxyHandle | undefined
  readonly isDelegateConnected?:
    | ((target: QExternalCodingDelegateTarget) => boolean | Promise<boolean>)
    | undefined
  readonly resolveDelegateAuthMode?:
    | ((target: QExternalCodingDelegateTarget) => QDelegateAuthMode | Promise<QDelegateAuthMode>)
    | undefined
  readonly runDelegateTurn: (
    input: SovereignDelegateAdapterRunInput
  ) => Promise<SovereignDelegateAdapterRunOutput>
  readonly onRecordFalsifiedDeadEnd?:
    | ((entry: {
        readonly parentSessionId: string
        readonly approachSignature: string
        readonly counterexampleSummary: string
      }) => void)
    | undefined
}

export interface SovereignOrchestratedDelegationRequest {
  readonly parentSessionId: string
  readonly target: QExternalCodingDelegateTarget
  readonly prompt: string
  readonly description?: string | undefined
  readonly mode?: QDelegationExecutionMode | string | undefined
  readonly verifyCommand?: string | undefined
  readonly sessionHandleOrId?: string | undefined
  readonly model?: string | undefined
  readonly effort?: "low" | "medium" | "high" | "max" | undefined
  readonly maxBudgetUsd?: number | undefined
  readonly repoRootCwd: string
  readonly taintState?: QSessionTaintState | undefined
  readonly configuredDecision?: QLivePolicyDecision | undefined
  readonly userApprovedAsk?: boolean | undefined
  readonly ledger?: QSymbolicStateLedger | null | undefined
  /** Optional calibrated confidence + stall cascade context enforcing `$0.00` local-first routing (#14608 D4). */
  readonly cascadeContext?:
    | Omit<
        SovereignDelegationCascadeInput,
        "delegateConnected" | "mode" | "configuredDecision" | "taintState" | "secretScrubbed" | "insideWorkspace"
      >
    | undefined
}

export interface SovereignOrchestratedDelegationResult {
  readonly ok: boolean
  readonly summaryText: string
  readonly unifiedDiffPreview: string
  readonly verifyOutput: string
  readonly receipt: QSovereignDelegationReceiptV1
}

export class QSovereignDelegateOrchestrator {
  private readonly classEExecutor: QClassEExecutorApi
  private readonly fileLockManager: FileOperationLockManager
  private readonly proxy: LoopbackProviderProxyHandle | undefined
  private readonly isDelegateConnectedFn: (
    target: QExternalCodingDelegateTarget
  ) => boolean | Promise<boolean>
  private readonly resolveDelegateAuthModeFn: (
    target: QExternalCodingDelegateTarget
  ) => QDelegateAuthMode | Promise<QDelegateAuthMode>
  private readonly runDelegateTurnFn: (
    input: SovereignDelegateAdapterRunInput
  ) => Promise<SovereignDelegateAdapterRunOutput>
  private readonly onRecordFalsifiedDeadEnd:
    | ((entry: {
        readonly parentSessionId: string
        readonly approachSignature: string
        readonly counterexampleSummary: string
      }) => void)
    | undefined

  private readonly handlesByParent = new Map<string, Map<string, SovereignDelegateHandleBinding>>()
  private readonly nextHandleCounterByParent = new Map<string, number>()
  private readonly receiptsByParent = new Map<string, Array<QSovereignDelegationReceiptV1>>()

  constructor(options: QSovereignDelegateOrchestratorOptions) {
    this.classEExecutor = options.classEExecutor
    this.fileLockManager = options.fileLockManager ?? new FileOperationLockManager()
    this.proxy = options.proxy
    this.isDelegateConnectedFn = options.isDelegateConnected ?? (() => true)
    this.resolveDelegateAuthModeFn = options.resolveDelegateAuthMode ?? (() => "oauth")
    this.runDelegateTurnFn = options.runDelegateTurn
    this.onRecordFalsifiedDeadEnd = options.onRecordFalsifiedDeadEnd
  }

  listHandles(parentSessionId: string): ReadonlyArray<SovereignDelegateHandleBinding> {
    const map = this.handlesByParent.get(parentSessionId)
    return map ? Array.from(map.values()) : []
  }

  listReceipts(parentSessionId: string): ReadonlyArray<QSovereignDelegationReceiptV1> {
    return this.receiptsByParent.get(parentSessionId) ?? []
  }

  resolveHandle(
    parentSessionId: string,
    handleOrSubagentId: string
  ): SovereignDelegateHandleBinding | undefined {
    const map = this.handlesByParent.get(parentSessionId)
    if (!map) return undefined
    const direct = map.get(handleOrSubagentId)
    if (direct) return direct
    for (const binding of map.values()) {
      if (binding.subagentId === handleOrSubagentId) {
        return binding
      }
    }
    return undefined
  }

  private allocateOrResolveHandle(
    parentSessionId: string,
    target: QExternalCodingDelegateTarget,
    requested?: string
  ): SovereignDelegateHandleBinding {
    let map = this.handlesByParent.get(parentSessionId)
    if (!map) {
      map = new Map()
      this.handlesByParent.set(parentSessionId, map)
    }
    if (requested) {
      const existing = this.resolveHandle(parentSessionId, requested)
      if (existing && existing.target === target) {
        return existing
      }
    }
    const nextIdx = (this.nextHandleCounterByParent.get(parentSessionId) ?? 0) + 1
    this.nextHandleCounterByParent.set(parentSessionId, nextIdx)
    const handle = `sub-${String(nextIdx).padStart(2, "0")}`
    const created: SovereignDelegateHandleBinding = {
      handle,
      parentSessionId,
      target,
      subagentId: "",
      providerSessionId: null,
      lastWorktreePath: null,
      lastModel: null,
      updatedAtMs: Date.now()
    }
    map.set(handle, created)
    return created
  }

  private recordReceipt(parentSessionId: string, receipt: QSovereignDelegationReceiptV1): void {
    let arr = this.receiptsByParent.get(parentSessionId)
    if (!arr) {
      arr = []
      this.receiptsByParent.set(parentSessionId, arr)
    }
    arr.push(receipt)
  }

  async delegate(
    req: SovereignOrchestratedDelegationRequest
  ): Promise<SovereignOrchestratedDelegationResult> {
    const startedAtMs = Date.now()
    const mode = normalizeQDelegationMode(req.mode)
    const taintState: QSessionTaintState = req.taintState ?? "clean"
    const absRepo = path.resolve(req.repoRootCwd)
    const description =
      req.description?.trim() ||
      `${req.target === "antigravity" ? "Antigravity" : "Claude"} ${mode} delegation`

    const connected = await this.isDelegateConnectedFn(req.target)
    const compiledBrief = compileSovereignDelegationBrief({
      taskPrompt: req.prompt,
      description,
      mode,
      ...(req.verifyCommand ? { verifyCommand: req.verifyCommand } : {}),
      ledger: req.ledger,
      parentCwd: absRepo
    })

    const gate = evaluateQAuthorityDelegateGate({
      delegateConnected: connected,
      mode,
      configuredDecision: req.configuredDecision ?? "allow",
      tainted: taintState === "tainted",
      secretScrubbed: true,
      insideWorkspace: true
    })

    const binding = this.allocateOrResolveHandle(
      req.parentSessionId,
      req.target,
      req.sessionHandleOrId
    )

    const cascadeDecision = req.cascadeContext
      ? evaluateSovereignDelegationCascade({
          ...req.cascadeContext,
          delegateConnected: connected,
          mode,
          configuredDecision: req.configuredDecision ?? "allow",
          taintState,
          secretScrubbed: true,
          insideWorkspace: true
        })
      : null

    if (cascadeDecision && cascadeDecision.decision === "stay_local") {
      const stayLocalReceipt: QSovereignDelegationReceiptV1 = {
        schema: AGENT_Q_DELEGATION_RECEIPT_SCHEMA,
        version: 1,
        parentSessionId: req.parentSessionId,
        handle: binding.handle,
        subagentId: binding.subagentId || `stay_local_${binding.handle}`,
        providerSessionId: binding.providerSessionId,
        target: req.target,
        model: req.model ?? binding.lastModel,
        mode,
        policyDecision: "deny",
        taintState,
        secretScrubbed: true,
        secretsRedactedCount: compiledBrief.secretsRedactedCount,
        worktreePath: null,
        changedFiles: [],
        diffLineCount: 0,
        classEDiffReceiptSha256: null,
        localVerifyCommand: req.verifyCommand ?? null,
        localVerifyExitCode: null,
        repairAttempted: false,
        patchLandingStatus: "denied",
        costUsd: 0,
        durationMs: Math.max(0, Date.now() - startedAtMs),
        completedAtMs: Date.now()
      }
      this.recordReceipt(req.parentSessionId, stayLocalReceipt)
      return {
        ok: false,
        summaryText: `[Q Confidence Cascade: STAY_LOCAL] ${cascadeDecision.reason} — keeping task local on Qwen4 ($0.00).`,
        unifiedDiffPreview: "",
        verifyOutput: "",
        receipt: stayLocalReceipt
      }
    }

    if (gate.decision === "deny" || (gate.decision === "ask" && !req.userApprovedAsk)) {
      const deniedReceipt: QSovereignDelegationReceiptV1 = {
        schema: AGENT_Q_DELEGATION_RECEIPT_SCHEMA,
        version: 1,
        parentSessionId: req.parentSessionId,
        handle: binding.handle,
        subagentId: binding.subagentId || `denied_${binding.handle}`,
        providerSessionId: binding.providerSessionId,
        target: req.target,
        model: req.model ?? binding.lastModel,
        mode,
        policyDecision: gate.decision,
        taintState,
        secretScrubbed: true,
        secretsRedactedCount: compiledBrief.secretsRedactedCount,
        worktreePath: null,
        changedFiles: [],
        diffLineCount: 0,
        classEDiffReceiptSha256: null,
        localVerifyCommand: req.verifyCommand ?? null,
        localVerifyExitCode: null,
        repairAttempted: false,
        patchLandingStatus: "denied",
        costUsd: 0,
        durationMs: Math.max(0, Date.now() - startedAtMs),
        completedAtMs: Date.now()
      }
      this.recordReceipt(req.parentSessionId, deniedReceipt)
      return {
        ok: false,
        summaryText: `[Q Authority Delegate Gate: ${gate.decision.toUpperCase()}] ${gate.reason}`,
        unifiedDiffPreview: "",
        verifyOutput: "",
        receipt: deniedReceipt
      }
    }

    const authMode = await this.resolveDelegateAuthModeFn(req.target)
    const ephemeralToken =
      authMode === "api_key" && this.proxy ? this.proxy.mintEphemeralToken(600_000) : undefined
    const isolatedAgyHome =
      req.target === "antigravity" && authMode === "api_key"
        ? await prepareIsolatedAntigravityHome()
        : undefined

    let preparedWt: PreparedNeutralizedWorktree | null = null
    let keepWorktreeForInspection = false

    try {
      const sanitizedEnv = buildSanitizedDelegateEnv({
        proxyBaseUrl: this.proxy?.proxyBaseUrl,
        ephemeralToken,
        delegate: req.target,
        authMode,
        isolatedGeminiHomeDir: isolatedAgyHome?.geminiHomeDir,
        useAnthropicRoutePrefix: true
      })

      let executionCwd = absRepo
      if (mode === "worktree_patch") {
        preparedWt = await createNeutralizedOverlayWorktree({
          repoRootCwd: absRepo,
          targetLabel: req.target
        })
        executionCwd = preparedWt.worktreeDir
      }

      const worktreeBrief = compileSovereignDelegationBrief({
        taskPrompt: req.prompt,
        description,
        mode,
        ...(req.verifyCommand ? { verifyCommand: req.verifyCommand } : {}),
        ledger: req.ledger,
        parentCwd: absRepo,
        worktreeDir: executionCwd
      })

      let totalCostUsd = 0
      let repairAttempted = false
      let verifyOutput = ""

      let turnOut = await this.runDelegateTurnFn({
        target: req.target,
        parentSessionId: req.parentSessionId,
        prompt: worktreeBrief.scrubbedTaskPrompt,
        systemBriefXml: worktreeBrief.briefXml,
        description,
        cwd: executionCwd,
        mode,
        ...(binding.subagentId ? { existingSubagentId: binding.subagentId } : {}),
        ...(req.model ? { model: req.model } : {}),
        ...(req.effort ? { effort: req.effort } : {}),
        ...(req.maxBudgetUsd !== undefined ? { maxBudgetUsd: req.maxBudgetUsd } : {}),
        sanitizedEnv
      })

      binding.subagentId = turnOut.subagentId
      binding.providerSessionId = turnOut.providerSessionId ?? binding.providerSessionId
      binding.lastModel = turnOut.model ?? req.model ?? binding.lastModel
      binding.updatedAtMs = Date.now()
      totalCostUsd += Math.max(0, turnOut.costUsd ?? 0)

      if (mode === "read_only" || mode === "in_place") {
        const landingStatus: QDelegationPatchLandingStatus =
          mode === "read_only" ? "read_only" : "in_place_completed"
        const receipt: QSovereignDelegationReceiptV1 = {
          schema: AGENT_Q_DELEGATION_RECEIPT_SCHEMA,
          version: 1,
          parentSessionId: req.parentSessionId,
          handle: binding.handle,
          subagentId: binding.subagentId,
          providerSessionId: binding.providerSessionId,
          target: req.target,
          model: binding.lastModel,
          mode,
          policyDecision: gate.decision,
          taintState,
          secretScrubbed: true,
          secretsRedactedCount: worktreeBrief.secretsRedactedCount,
          worktreePath: null,
          changedFiles: [],
          diffLineCount: 0,
          classEDiffReceiptSha256: null,
          localVerifyCommand: req.verifyCommand ?? null,
          localVerifyExitCode: null,
          repairAttempted: false,
          patchLandingStatus: landingStatus,
          costUsd: totalCostUsd,
          durationMs: Math.max(0, Date.now() - startedAtMs),
          completedAtMs: Date.now()
        }
        this.recordReceipt(req.parentSessionId, receipt)
        return {
          ok: true,
          summaryText: turnOut.summaryText,
          unifiedDiffPreview: "",
          verifyOutput: "",
          receipt
        }
      }

      let delta = await preparedWt!.exportDeltaPatch()
      let classEVerify = await verifyUnifiedDiffWithClassE({
        unifiedDiff: delta.unifiedZeroContextDiff,
        resolvePreImageLineCount: delta.resolvePreImageLineCount,
        classEExecutor: this.classEExecutor
      })

      let verifyExitCode: number | null = null
      if (classEVerify.ok && req.verifyCommand && delta.binaryPatch.length > 0) {
        const v1 = await runShellVerifyCommand(req.verifyCommand, executionCwd)
        verifyExitCode = v1.exitCode
        verifyOutput = v1.output

        if (verifyExitCode !== 0) {
          repairAttempted = true
          const scrubbedFailure = redactSecretsForAtif(v1.output.slice(0, 4_000)).text
          const repairPrompt = [
            `[Q Judge Channel-Break — Objective Verification Failed (exit ${verifyExitCode})]`,
            `Command: ${req.verifyCommand}`,
            `Objective output:`,
            "```",
            scrubbedFailure || "(no stdout/stderr)",
            "```",
            `Fix the root cause inside this worktree so \`${req.verifyCommand}\` exits 0.`
          ].join("\n")

          const repairOut = await this.runDelegateTurnFn({
            target: req.target,
            parentSessionId: req.parentSessionId,
            prompt: repairPrompt,
            systemBriefXml: worktreeBrief.briefXml,
            description: `${description} (1-shot verify repair)`,
            cwd: executionCwd,
            mode,
            existingSubagentId: binding.subagentId,
            ...(req.model ? { model: req.model } : {}),
            ...(req.effort ? { effort: req.effort } : {}),
            ...(req.maxBudgetUsd !== undefined ? { maxBudgetUsd: req.maxBudgetUsd } : {}),
            sanitizedEnv
          })
          turnOut = repairOut
          totalCostUsd += Math.max(0, repairOut.costUsd ?? 0)

          delta = await preparedWt!.exportDeltaPatch()
          classEVerify = await verifyUnifiedDiffWithClassE({
            unifiedDiff: delta.unifiedZeroContextDiff,
            resolvePreImageLineCount: delta.resolvePreImageLineCount,
            classEExecutor: this.classEExecutor
          })
          if (classEVerify.ok) {
            const v2 = await runShellVerifyCommand(req.verifyCommand, executionCwd)
            verifyExitCode = v2.exitCode
            verifyOutput = v2.output
          }
        }
      }

      if (delta.binaryPatch.length === 0) {
        const receipt: QSovereignDelegationReceiptV1 = {
          schema: AGENT_Q_DELEGATION_RECEIPT_SCHEMA,
          version: 1,
          parentSessionId: req.parentSessionId,
          handle: binding.handle,
          subagentId: binding.subagentId,
          providerSessionId: binding.providerSessionId,
          target: req.target,
          model: binding.lastModel,
          mode,
          policyDecision: gate.decision,
          taintState,
          secretScrubbed: true,
          secretsRedactedCount: worktreeBrief.secretsRedactedCount,
          worktreePath: null,
          changedFiles: [],
          diffLineCount: 0,
          classEDiffReceiptSha256: classEVerify.sha256Receipt,
          localVerifyCommand: req.verifyCommand ?? null,
          localVerifyExitCode: verifyExitCode,
          repairAttempted,
          patchLandingStatus: "no_changes",
          costUsd: totalCostUsd,
          durationMs: Math.max(0, Date.now() - startedAtMs),
          completedAtMs: Date.now()
        }
        this.recordReceipt(req.parentSessionId, receipt)
        return {
          ok: true,
          summaryText: turnOut.summaryText,
          unifiedDiffPreview: "",
          verifyOutput,
          receipt
        }
      }

      if (!classEVerify.ok || (verifyExitCode !== null && verifyExitCode !== 0)) {
        keepWorktreeForInspection = true
        binding.lastWorktreePath = executionCwd
        const approachSig = computeQApproachSignature("delegate_agent", {
          target: req.target,
          mode,
          prompt: req.prompt
        })
        const counterexampleSummary = !classEVerify.ok
          ? classEVerify.reason
          : `Local verifyCommand (${req.verifyCommand}) exited ${verifyExitCode}: ${verifyOutput.slice(0, 280)}`
        this.onRecordFalsifiedDeadEnd?.({
          parentSessionId: req.parentSessionId,
          approachSignature: approachSig,
          counterexampleSummary
        })

        const receipt: QSovereignDelegationReceiptV1 = {
          schema: AGENT_Q_DELEGATION_RECEIPT_SCHEMA,
          version: 1,
          parentSessionId: req.parentSessionId,
          handle: binding.handle,
          subagentId: binding.subagentId,
          providerSessionId: binding.providerSessionId,
          target: req.target,
          model: binding.lastModel,
          mode,
          policyDecision: gate.decision,
          taintState,
          secretScrubbed: true,
          secretsRedactedCount: worktreeBrief.secretsRedactedCount,
          worktreePath: executionCwd,
          changedFiles: classEVerify.changedFiles,
          diffLineCount: classEVerify.diffLineCount,
          classEDiffReceiptSha256: classEVerify.sha256Receipt,
          localVerifyCommand: req.verifyCommand ?? null,
          localVerifyExitCode: verifyExitCode,
          repairAttempted,
          patchLandingStatus: "kept_worktree_verify_failed",
          costUsd: totalCostUsd,
          durationMs: Math.max(0, Date.now() - startedAtMs),
          completedAtMs: Date.now()
        }
        this.recordReceipt(req.parentSessionId, receipt)
        return {
          ok: false,
          summaryText: `${turnOut.summaryText}\n\n[Q Patch Quarantine] Verification failed (${counterexampleSummary}). Preserved worktree at ${executionCwd} without mutating ${absRepo}.`,
          unifiedDiffPreview: delta.unifiedZeroContextDiff.slice(0, 4_000),
          verifyOutput,
          receipt
        }
      }

      const releaseExclusive = await this.fileLockManager.acquireExclusiveLock()
      let applyRes: { readonly code: number; readonly stderr: string } = { code: 0, stderr: "" }
      try {
        const checkApply = await runGitBuffer(
          ["apply", "--3way", "--check", "--whitespace=nowarn"],
          absRepo,
          delta.binaryPatch
        )
        if (checkApply.code !== 0) {
          applyRes = { code: checkApply.code, stderr: checkApply.stderr }
        } else {
          const realApply = await runGitBuffer(
            ["apply", "--3way", "--whitespace=nowarn"],
            absRepo,
            delta.binaryPatch
          )
          applyRes = { code: realApply.code, stderr: realApply.stderr }
        }
      } finally {
        releaseExclusive()
      }

      if (applyRes.code !== 0) {
        keepWorktreeForInspection = true
        binding.lastWorktreePath = executionCwd
        const receipt: QSovereignDelegationReceiptV1 = {
          schema: AGENT_Q_DELEGATION_RECEIPT_SCHEMA,
          version: 1,
          parentSessionId: req.parentSessionId,
          handle: binding.handle,
          subagentId: binding.subagentId,
          providerSessionId: binding.providerSessionId,
          target: req.target,
          model: binding.lastModel,
          mode,
          policyDecision: gate.decision,
          taintState,
          secretScrubbed: true,
          secretsRedactedCount: worktreeBrief.secretsRedactedCount,
          worktreePath: executionCwd,
          changedFiles: classEVerify.changedFiles,
          diffLineCount: classEVerify.diffLineCount,
          classEDiffReceiptSha256: classEVerify.sha256Receipt,
          localVerifyCommand: req.verifyCommand ?? null,
          localVerifyExitCode: verifyExitCode,
          repairAttempted,
          patchLandingStatus: "kept_worktree_apply_conflict",
          costUsd: totalCostUsd,
          durationMs: Math.max(0, Date.now() - startedAtMs),
          completedAtMs: Date.now()
        }
        this.recordReceipt(req.parentSessionId, receipt)
        return {
          ok: false,
          summaryText: `${turnOut.summaryText}\n\n[Q Patch Conflict] git apply --3way reported a conflict (${applyRes.stderr.trim()}). Preserved worktree at ${executionCwd}.`,
          unifiedDiffPreview: delta.unifiedZeroContextDiff.slice(0, 4_000),
          verifyOutput,
          receipt
        }
      }

      binding.lastWorktreePath = null
      const receipt: QSovereignDelegationReceiptV1 = {
        schema: AGENT_Q_DELEGATION_RECEIPT_SCHEMA,
        version: 1,
        parentSessionId: req.parentSessionId,
        handle: binding.handle,
        subagentId: binding.subagentId,
        providerSessionId: binding.providerSessionId,
        target: req.target,
        model: binding.lastModel,
        mode,
        policyDecision: gate.decision,
        taintState,
        secretScrubbed: true,
        secretsRedactedCount: worktreeBrief.secretsRedactedCount,
        worktreePath: null,
        changedFiles: classEVerify.changedFiles,
        diffLineCount: classEVerify.diffLineCount,
        classEDiffReceiptSha256: classEVerify.sha256Receipt,
        localVerifyCommand: req.verifyCommand ?? null,
        localVerifyExitCode: verifyExitCode,
        repairAttempted,
        patchLandingStatus: "applied_cleanly",
        costUsd: totalCostUsd,
        durationMs: Math.max(0, Date.now() - startedAtMs),
        completedAtMs: Date.now()
      }
      this.recordReceipt(req.parentSessionId, receipt)
      return {
        ok: true,
        summaryText: turnOut.summaryText,
        unifiedDiffPreview: delta.unifiedZeroContextDiff.slice(0, 4_000),
        verifyOutput,
        receipt
      }
    } finally {
      if (ephemeralToken && this.proxy) {
        this.proxy.revokeToken(ephemeralToken)
      }
      if (isolatedAgyHome) {
        await isolatedAgyHome.cleanup()
      }
      if (preparedWt && !keepWorktreeForInspection) {
        await preparedWt.removeWorktree()
      }
    }
  }
}

// ============================================================================
// Backwards-Compatible Q4 `QSovereignDelegateCommander` (Real Hunk Verification)
// ============================================================================

export interface SovereignDelegateTaskSpec {
  readonly delegate: QSovereignDelegateKind
  readonly prompt: string
  readonly repoRootCwd: string
  readonly taintState: QSessionTaintState
  readonly userApprovedIfTainted?: boolean | undefined
  readonly applyPatchToRepo?: boolean | undefined
  readonly verifyCommand?: readonly [string, ReadonlyArray<string>] | undefined
  readonly executeInWorktree: (ctx: {
    readonly worktreeDir: string
    readonly sanitizedEnv: Readonly<Record<string, string>>
  }) => Promise<{ readonly summary: string; readonly costUsd?: number | undefined }>
}

export interface SovereignDelegateVerifiedResult {
  readonly admitted: boolean
  readonly delegate: QSovereignDelegateKind
  readonly reason: string
  readonly summary: string
  readonly diffLinesChanged: number
  readonly changedFiles?: ReadonlyArray<string> | undefined
  readonly classEDiffReceipt?: string | undefined
  readonly localVerifyExitCode?: number | undefined
  readonly costUsd: number
}

export class QSovereignDelegateCommander {
  private readonly proxy: LoopbackProviderProxyHandle
  private readonly classEExecutor: QClassEExecutorApi

  constructor(options: {
    readonly proxy: LoopbackProviderProxyHandle
    readonly classEExecutor: QClassEExecutorApi
  }) {
    this.proxy = options.proxy
    this.classEExecutor = options.classEExecutor
  }

  async dispatchInIsolatedWorktree(
    spec: SovereignDelegateTaskSpec
  ): Promise<SovereignDelegateVerifiedResult> {
    if (spec.taintState === "tainted" && !spec.userApprovedIfTainted) {
      return {
        admitted: false,
        delegate: spec.delegate,
        reason: "tainted_session_requires_explicit_user_ask_confirmation",
        summary: "",
        diffLinesChanged: 0,
        costUsd: 0
      }
    }

    const absRepo = path.resolve(spec.repoRootCwd)
    const ephemeralToken = this.proxy.mintEphemeralToken(300_000)
    const preparedWt = await createNeutralizedOverlayWorktree({
      repoRootCwd: absRepo,
      targetLabel: spec.delegate
    })

    try {
      const sanitizedEnv = buildSanitizedDelegateEnv({
        proxyBaseUrl: this.proxy.proxyBaseUrl,
        ephemeralToken,
        delegate: spec.delegate
      })

      const runOut = await spec.executeInWorktree({
        worktreeDir: preparedWt.worktreeDir,
        sanitizedEnv
      })

      const delta = await preparedWt.exportDeltaPatch()
      const classERes = await verifyUnifiedDiffWithClassE({
        unifiedDiff: delta.unifiedZeroContextDiff,
        resolvePreImageLineCount: delta.resolvePreImageLineCount,
        classEExecutor: this.classEExecutor
      })
      if (!classERes.ok) {
        return {
          admitted: false,
          delegate: spec.delegate,
          reason: classERes.reason,
          summary: runOut.summary,
          diffLinesChanged: classERes.diffLineCount,
          changedFiles: classERes.changedFiles,
          classEDiffReceipt: classERes.sha256Receipt,
          costUsd: runOut.costUsd ?? 0
        }
      }

      let verifyExit = 0
      if (spec.verifyCommand) {
        const [cmd, cmdArgs] = spec.verifyCommand
        try {
          await execFileAsync(cmd, [...cmdArgs], {
            cwd: preparedWt.worktreeDir,
            timeout: 30_000
          })
        } catch (err) {
          const e = err as { readonly code?: number }
          verifyExit = typeof e.code === "number" ? e.code : 1
        }
      }

      if (verifyExit !== 0) {
        return {
          admitted: false,
          delegate: spec.delegate,
          reason: `local_verification_failed:exit_${verifyExit}`,
          summary: runOut.summary,
          diffLinesChanged: classERes.diffLineCount,
          changedFiles: classERes.changedFiles,
          classEDiffReceipt: classERes.sha256Receipt,
          localVerifyExitCode: verifyExit,
          costUsd: runOut.costUsd ?? 0
        }
      }

      if (spec.applyPatchToRepo && delta.binaryPatch.length > 0) {
        const applied = await runGitBuffer(
          ["apply", "--3way", "--whitespace=nowarn"],
          absRepo,
          delta.binaryPatch
        )
        if (applied.code !== 0) {
          return {
            admitted: false,
            delegate: spec.delegate,
            reason: `patch_apply_conflict:${applied.stderr.trim()}`,
            summary: runOut.summary,
            diffLinesChanged: classERes.diffLineCount,
            changedFiles: classERes.changedFiles,
            classEDiffReceipt: classERes.sha256Receipt,
            localVerifyExitCode: 0,
            costUsd: runOut.costUsd ?? 0
          }
        }
      }

      return {
        admitted: true,
        delegate: spec.delegate,
        reason: "verified_and_admitted",
        summary: runOut.summary,
        diffLinesChanged: classERes.diffLineCount,
        changedFiles: classERes.changedFiles,
        classEDiffReceipt: classERes.sha256Receipt,
        localVerifyExitCode: 0,
        costUsd: runOut.costUsd ?? 0
      }
    } finally {
      this.proxy.revokeToken(ephemeralToken)
      await preparedWt.removeWorktree()
    }
  }
}
