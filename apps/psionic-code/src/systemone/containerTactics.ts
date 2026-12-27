/**
 * Layer 2 — Nemotron-3.5-Decision-8B Container Tactics for Terminal-Bench (`SO-07` / `SO-08`).
 *
 * Implements three strictly typed, zero-prose-leakage System One tactics (`LAW-TB-004`,
 * `LAW-TB-002` prefix-cache immutable) designed to lift local **PQ4A** (`local/pq4a`) on
 * Terminal-Bench 4.1 tasks:
 *
 * - **Tactic A (`phase-effort`):** Packed single-forward-pass phase/effort/spin/thrash
 *   judgment (`next_effort: low|medium|high`, `pivot_to_edit: noul`, `edit_thrash: noul`,
 *   `needs_full_selftest: noul`) invoked only on meaningful transition rounds so Nemotron
 *   adds < 2% overhead while giving PQ4A `high` effort on diagnosis/complex edits and fast
 *   `low` effort on routine shell/test steps.
 * - **Tactic B (`verify-repair`):** Observation-backed container requirement judge. Runs a
 *   `<500ms` deterministic `docker exec` snapshot (modified files, syntax checks, diff/code
 *   excerpts, latest self-test output) and packs one `noul` question per extracted task
 *   requirement into a single `state_sees_no_questions` Nemotron call, driving up to 2
 *   bounded `high`-effort targeted repair passes for unsatisfied requirements (`p < 0.65`).
 * - **Tactic C (`hybrid-delegate`):** Opt-in Nemotron-gated selective escalation. Only when
 *   local PQ4A still fails Tactic B after a local `high`-effort repair pass AND Nemotron's
 *   `should_escalate_diagnose` probability crosses `0.72`, dispatches one read-only Cloud
 *   Neon diagnosis pass whose structured root-cause brief is executed locally by PQ4A.
 */
import crypto from "node:crypto"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  ZEALOT_GATE_96M_Q8_V1_MODEL_ID,
  isNoulAnswer,
  requestSystemOneDecision,
  type DecisionEndpoint,
  type SystemOneQuestion
} from "@openagentsinc/agent/providers/systemOneDecision.ts"
import {
  evaluateZealotWatchdogState,
  type ZealotWatchdogVerdict
} from "@openagentsinc/agent/psionic-engine/turn/decisionGatePolicies.ts"
import {
  execDockerPipe as execInContainer,
  type SessionContainerBinding
} from "@openagentsinc/agent/sandbox/containerToolRouter.ts"
import {
  DEFAULT_DECISION_GATE_SETTINGS,
  type DecisionAuditReceipt,
  type DecisionAuditStore,
  type DecisionGateSettings
} from "../chat/decisionGate.ts"
import type { ReasoningEffortProfile } from "../chat/provider.ts"

export const ContainerTacticProfile = Schema.Literals([
  "off",
  "phase-effort",
  "verify-repair",
  "full-local",
  "hybrid-delegate"
])
export type ContainerTacticProfile = typeof ContainerTacticProfile.Type

export const DEFAULT_CONTAINER_TACTIC_PROFILE: ContainerTacticProfile = "full-local"

export function parseContainerTacticProfile(
  raw: string | undefined,
  fallback: ContainerTacticProfile = DEFAULT_CONTAINER_TACTIC_PROFILE
): ContainerTacticProfile {
  const norm = raw?.trim().toLowerCase()
  if (
    norm === "off" ||
    norm === "phase-effort" ||
    norm === "verify-repair" ||
    norm === "full-local" ||
    norm === "hybrid-delegate"
  ) {
    return norm
  }
  return fallback
}

export function tacticEnablesPhaseEffort(profile: ContainerTacticProfile): boolean {
  return profile === "phase-effort" || profile === "full-local" || profile === "hybrid-delegate"
}

export function tacticEnablesVerifyRepair(profile: ContainerTacticProfile): boolean {
  return profile === "verify-repair" || profile === "full-local" || profile === "hybrid-delegate"
}

export function tacticEnablesHybridDelegate(profile: ContainerTacticProfile): boolean {
  return profile === "hybrid-delegate"
}

export const SELFTEST_THRASH_PROBABILITY_THRESHOLD = 0.72
export const DEFAULT_ESCALATE_DIAGNOSE_THRESHOLD = 0.55
export const PERSISTENT_FAILURE_ESCALATE_DIAGNOSE_THRESHOLD = 0.35

export const CONTAINER_FINALIZE_CUE =
  "[System One / Zealot-Watchdog Wrap-Up] Core verification / budget threshold reached. Do NOT run further exploratory reads or write additional /tmp test scripts — stop tool calls immediately and output your concise final summary now (or apply at most ONE final targeted edit if /app is still missing a deliverable, then stop)."

export const CONTAINER_SUPPRESS_TMP_SELFTEST_CUE =
  "Do not write additional /tmp test scripts until you have edited the target file(s) under /app to fix the missing requirement(s) above; then re-run ONE existing /tmp test script to verify."

export type ContainerWrapUpTrigger =
  | "none"
  | "nemotron"
  | "selftest_thrash"
  | "budget_wrapup"
  | "identical_failure_thrash"

export interface ContainerPhaseState {
  readonly taskSummary: string
  readonly round: number
  readonly stepZeroInlined: boolean
  readonly filesEdited: ReadonlyArray<string>
  readonly editCountsByFile: Readonly<Record<string, number>>
  readonly consecutiveReadOnlyRounds: number
  readonly consecutiveErrors: number
  readonly recentTools: ReadonlyArray<string>
  readonly hasRunSelfTest: boolean
  readonly lastToolOk: boolean
  readonly selftestScriptsWritten?: number | undefined
  readonly selftestPasses?: number | undefined
  readonly roundsSinceLastAppEdit?: number | undefined
  readonly elapsedFraction?: number | undefined
  readonly consecutiveIdenticalSelftestFailures?: number | undefined
}

export type ContainerPhaseObservation = ContainerPhaseState

export interface ContainerPhaseDecision {
  readonly recommendedEffort: ReasoningEffortProfile
  readonly pivotToEdit: boolean
  readonly editThrash: boolean
  readonly needsFullSelftest: boolean
  readonly selftestThrash: boolean
  readonly readyToFinalize: boolean
  readonly wrapUpTrigger: ContainerWrapUpTrigger
  readonly pivotProbability: number
  readonly thrashProbability: number
  readonly selftestProbability: number
  readonly selftestThrashProbability: number
  readonly deterministicCue?: string | undefined
  readonly fallback: boolean
  readonly latencyMs: number
  readonly receipt?: DecisionAuditReceipt | undefined
}

export function isSelftestScriptPath(filePath: string): boolean {
  const norm = filePath.trim()
  return /^\/tmp\/[^\s'"]*(?:test|verify|check)/i.test(norm)
}

export function isContainerSelftestCommand(command: string): boolean {
  return /(?:(?:^|[;&|\n]\s*)(?:(?:python3?|bash|sh|node|tsx|bun|ruby|perl)\s+(?:-[^\s]+\s+)*)?\/tmp\/[^\s'"]*(?:test|verify|check)|\bpytest\b|\bpython3?\s+-m\s+(?:pytest|unittest)\b|\b(?:npm|pnpm)\s+test\b|\bvitest\b|\bcargo\s+test\b|\bgo\s+test\b)/i.test(
    command
  )
}

export function extractBashCommandFromArgs(rawArgs: string): string {
  try {
    const parsed = JSON.parse(rawArgs) as Record<string, unknown>
    if (typeof parsed["command"] === "string") return parsed["command"]
  } catch {
    // Fall back to raw args string
  }
  return rawArgs
}

export function isBashTmpOnlySelftestWrite(command: string): boolean {
  const trimmed = command.trim()
  if (!trimmed.includes("/tmp/")) return false
  if (/\b(?:sed\s+-i|perl\s+-i|git\s+(?:checkout|apply|reset))\b/i.test(trimmed)) return false
  const writeTargetPattern =
    /(?:>>?|\btee(?:\s+-a)?)\s+['"]?([^\s'"|;&]+)['"]?|\bopen\(\s*['"]([^'"]+)['"]\s*,\s*['"][wax+]/gi
  let foundTarget = false
  let match: RegExpExecArray | null
  while ((match = writeTargetPattern.exec(trimmed)) !== null) {
    const target = (match[1] ?? match[2] ?? "").trim()
    if (!target || target === "/dev/null" || target.startsWith("&")) continue
    foundTarget = true
    if (!target.startsWith("/tmp/")) return false
  }
  return foundTarget
}

export function normalizeVerificationFailureFingerprint(
  command: string,
  output: string
): string {
  const normCmd = command.replace(/\s+/g, " ").trim().slice(0, 300)
  const normOut = output
    .replace(/^\[container\s+[^\]]+\][^\n]*\n?/gm, "")
    .replace(/\b0x[0-9a-f]+\b/gi, "0xADDR")
    .replace(/\b\d+(?:\.\d+)?\s*(?:ms|s|sec|seconds)\b/gi, "<TIME>")
    .replace(/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?\b/g, "<TS>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(-1_000)
  return crypto
    .createHash("sha256")
    .update(normCmd)
    .update("\0")
    .update(normOut)
    .digest("hex")
    .slice(0, 16)
}

export function computeElapsedFraction(input: {
  readonly elapsedMs: number
  readonly turnBudgetMs?: number | undefined
  readonly round: number
  readonly effectiveMaxRounds: number
}): number {
  if (
    input.turnBudgetMs !== undefined &&
    Number.isFinite(input.turnBudgetMs) &&
    input.turnBudgetMs > 0
  ) {
    return Math.max(0, Math.min(1, input.elapsedMs / input.turnBudgetMs))
  }
  const maxRounds = Math.max(1, input.effectiveMaxRounds)
  return Math.max(0, Math.min(1, input.round / maxRounds))
}

export function parseTurnBudgetMsFromEnv(
  env: NodeJS.ProcessEnv = process.env
): number | undefined {
  const rawMs = env["PSIONIC_TBENCH_TURN_BUDGET_MS"]?.trim()
  if (rawMs) {
    const parsed = Number(rawMs)
    if (Number.isFinite(parsed) && parsed > 0) return Math.round(parsed)
  }
  const rawSec = env["PSIONIC_TBENCH_AGENT_TIMEOUT_SEC"]?.trim()
  if (rawSec) {
    const parsed = Number(rawSec)
    if (Number.isFinite(parsed) && parsed > 0) return Math.round(parsed * 1_000)
  }
  return undefined
}

export interface ContainerToolRoundObservation {
  readonly toolName: string
  readonly rawArgs: string
  readonly summary: string
  readonly ok: boolean
  readonly mutated: boolean
  readonly content: string
}

export interface ContainerSelftestTelemetrySnapshot {
  readonly filesEdited: ReadonlyArray<string>
  readonly editCountsByFile: Readonly<Record<string, number>>
  readonly hasRunSelfTest: boolean
  readonly latestTestOutput: string
  readonly selftestScriptsWritten: number
  readonly selftestPasses: number
  readonly roundsSinceLastAppEdit: number
  readonly consecutiveIdenticalSelftestFailures: number
  readonly suppressTmpSelftestUntilAppEdit: boolean
}

function extractWriteOrEditTargetPath(rawArgs: string, summary: string): string {
  try {
    const parsed = JSON.parse(rawArgs) as Record<string, unknown>
    for (const key of ["filePath", "path", "file_path"]) {
      if (typeof parsed[key] === "string" && parsed[key].trim().length > 0) {
        return parsed[key].trim()
      }
    }
  } catch {
    // Fall back to summary
  }
  return summary.split(":")[0]?.trim() || summary.trim()
}

export class ContainerSelftestTelemetryTracker {
  private readonly editedFilesSet = new Set<string>()
  private readonly editCountsByFile: Record<string, number> = {}
  private hasNonTmpBashMutation = false
  private hasRunSelfTest = false
  private latestTestOutput = ""
  private selftestScriptsWritten = 0
  private selftestPasses = 0
  private roundsSinceLastAppEdit = 0
  private consecutiveIdenticalSelftestFailures = 0
  private lastSelftestFailureFingerprint = ""
  private suppressTmpSelftestUntilAppEdit = false

  markSuppressTmpSelftestUntilAppEdit(): void {
    this.suppressTmpSelftestUntilAppEdit = true
  }

  recordRound(results: ReadonlyArray<ContainerToolRoundObservation>): {
    readonly roundHadAppEdit: boolean
    readonly roundWroteTmpSelftest: boolean
    readonly roundRanSelftest: boolean
  } {
    let roundHadAppEdit = false
    let roundWroteTmpSelftest = false
    let roundRanSelftest = false

    const resetPostAppEditCounters = (): void => {
      roundHadAppEdit = true
      this.selftestPasses = 0
      this.consecutiveIdenticalSelftestFailures = 0
      this.lastSelftestFailureFingerprint = ""
      this.suppressTmpSelftestUntilAppEdit = false
    }

    for (const r of results) {
      if (r.ok && (r.toolName === "write" || r.toolName === "edit")) {
        const target = extractWriteOrEditTargetPath(r.rawArgs, r.summary)
        if (target && !target.startsWith("/tmp/")) {
          this.editedFilesSet.add(target)
          this.editCountsByFile[target] = (this.editCountsByFile[target] ?? 0) + 1
          resetPostAppEditCounters()
        } else if (target && isSelftestScriptPath(target)) {
          this.selftestScriptsWritten += 1
          this.hasRunSelfTest = true
          roundWroteTmpSelftest = true
        }
      }
      if (r.toolName === "bash") {
        const cmd = extractBashCommandFromArgs(r.rawArgs)
        const tmpOnlyWrite = isBashTmpOnlySelftestWrite(cmd)
        if (r.ok && tmpOnlyWrite) {
          if (/\/tmp\/[^\s'"]*(?:test|verify|check)/i.test(cmd)) {
            this.selftestScriptsWritten += 1
            roundWroteTmpSelftest = true
          }
        } else if (r.ok && r.mutated) {
          this.hasNonTmpBashMutation = true
          const appTargetMatch = cmd.match(
            /(?:>>?|\btee(?:\s+-a)?)\s+['"]?(\/(?:app|workspace)\/[^\s'"|;&]+)['"]?/i
          )
          const genericTargetMatch = cmd.match(
            /(?:(?:^|[^0-9>&])>>?\s*|\btee(?:\s+-[a-zA-Z]+)*\s+)['"]?([^\s'"|;&<>]+)['"]?/
          )
          const rawGenericTarget = genericTargetMatch?.[1]?.trim()
          const validGenericTarget =
            rawGenericTarget &&
            rawGenericTarget !== "/dev/null" &&
            !rawGenericTarget.startsWith("&") &&
            !rawGenericTarget.startsWith("/tmp/") &&
            !rawGenericTarget.startsWith("/private/tmp/") &&
            !rawGenericTarget.startsWith("$TMPDIR")
              ? rawGenericTarget
              : undefined
          const target = appTargetMatch?.[1]?.trim() ?? validGenericTarget
          if (target) {
            this.editedFilesSet.add(target)
            this.editCountsByFile[target] = (this.editCountsByFile[target] ?? 0) + 1
          }
          resetPostAppEditCounters()
        }

        if (isContainerSelftestCommand(cmd)) {
          roundRanSelftest = true
          this.hasRunSelfTest = true
          this.latestTestOutput = r.content.slice(-1_600)
          if (r.ok) {
            this.selftestPasses += 1
            this.consecutiveIdenticalSelftestFailures = 0
            this.lastSelftestFailureFingerprint = ""
          } else {
            this.selftestPasses = 0
            const fp = normalizeVerificationFailureFingerprint(cmd, r.content)
            if (fp === this.lastSelftestFailureFingerprint) {
              this.consecutiveIdenticalSelftestFailures += 1
            } else {
              this.lastSelftestFailureFingerprint = fp
              this.consecutiveIdenticalSelftestFailures = 1
            }
          }
        } else if (r.ok && r.content.length > 0) {
          this.latestTestOutput = r.content.slice(-800)
        }
      }
    }

    if (roundHadAppEdit) {
      this.roundsSinceLastAppEdit = 0
    } else if (this.editedFilesSet.size > 0 || this.hasNonTmpBashMutation) {
      this.roundsSinceLastAppEdit += 1
    }

    return {
      roundHadAppEdit,
      roundWroteTmpSelftest,
      roundRanSelftest
    }
  }

  snapshot(): ContainerSelftestTelemetrySnapshot {
    return {
      filesEdited: [...this.editedFilesSet],
      editCountsByFile: { ...this.editCountsByFile },
      hasRunSelfTest: this.hasRunSelfTest,
      latestTestOutput: this.latestTestOutput,
      selftestScriptsWritten: this.selftestScriptsWritten,
      selftestPasses: this.selftestPasses,
      roundsSinceLastAppEdit: this.roundsSinceLastAppEdit,
      consecutiveIdenticalSelftestFailures: this.consecutiveIdenticalSelftestFailures,
      suppressTmpSelftestUntilAppEdit: this.suppressTmpSelftestUntilAppEdit
    }
  }
}

export interface DeterministicWrapUpSignal {
  readonly selftestThrash: boolean
  readonly readyToFinalize: boolean
  readonly wrapUpTrigger: Exclude<ContainerWrapUpTrigger, "nemotron">
  readonly probability: number
  readonly deterministicCue?: string | undefined
}

export function evaluateDeterministicWrapUpSignal(
  state: ContainerPhaseObservation
): DeterministicWrapUpSignal {
  const hasEdits = state.filesEdited.length > 0
  if (!hasEdits) {
    return {
      selftestThrash: false,
      readyToFinalize: false,
      wrapUpTrigger: "none",
      probability: 0.1
    }
  }
  const selftestPasses = state.selftestPasses ?? 0
  const roundsSinceLastAppEdit = state.roundsSinceLastAppEdit ?? 0
  const elapsedFraction = state.elapsedFraction ?? 0
  const consecutiveIdenticalFailures = state.consecutiveIdenticalSelftestFailures ?? 0

  if (selftestPasses >= 3 && roundsSinceLastAppEdit >= 4) {
    return {
      selftestThrash: true,
      readyToFinalize: true,
      wrapUpTrigger: "selftest_thrash",
      probability: 0.9,
      deterministicCue: CONTAINER_FINALIZE_CUE
    }
  }
  if (elapsedFraction >= 0.75 && selftestPasses >= 1) {
    return {
      selftestThrash: true,
      readyToFinalize: true,
      wrapUpTrigger: "budget_wrapup",
      probability: 0.88,
      deterministicCue: CONTAINER_FINALIZE_CUE
    }
  }
  if (consecutiveIdenticalFailures >= 3 && roundsSinceLastAppEdit >= 3) {
    return {
      selftestThrash: true,
      readyToFinalize: true,
      wrapUpTrigger: "identical_failure_thrash",
      probability: 0.86,
      deterministicCue: `[System One Wrap-Up] ${consecutiveIdenticalFailures} consecutive identical verification failures with no /app edits. ${CONTAINER_SUPPRESS_TMP_SELFTEST_CUE}`
    }
  }
  return {
    selftestThrash: false,
    readyToFinalize: false,
    wrapUpTrigger: "none",
    probability: 0.1
  }
}

const DEFAULT_NEMOTRON_TACTIC_TIMEOUT_MS = 6_500

export const evaluateContainerPhaseTactic = (
  endpoint: DecisionEndpoint | undefined,
  state: ContainerPhaseObservation,
  settings: DecisionGateSettings = DEFAULT_DECISION_GATE_SETTINGS,
  store?: DecisionAuditStore
): Effect.Effect<ContainerPhaseDecision> =>
  Effect.gen(function* () {
    const maxSingleFileEdits = Math.max(0, ...Object.values(state.editCountsByFile))
    const selftestScriptsWritten = state.selftestScriptsWritten ?? 0
    const selftestPasses = state.selftestPasses ?? 0
    const roundsSinceLastAppEdit = state.roundsSinceLastAppEdit ?? 0
    const elapsedFraction = state.elapsedFraction ?? 0
    const consecutiveIdenticalFailures = state.consecutiveIdenticalSelftestFailures ?? 0
    const detWrapUp = evaluateDeterministicWrapUpSignal(state)
    // Keep local PQ4A at fast `low` effort on routine rounds; reserve `medium`/`high` strictly
    // for one-shot inflection boosts so tool throughput stays at ~35-40 tools/6m.
    const fallbackEffort: ReasoningEffortProfile =
      state.consecutiveErrors >= 2 ? "medium" : "low"

    if (!settings.enabled || !endpoint) {
      const pivot = state.filesEdited.length === 0 && state.consecutiveReadOnlyRounds >= 5
      const thrash = maxSingleFileEdits >= 4 && !state.hasRunSelfTest
      const fallbackReceipt: DecisionAuditReceipt | undefined = detWrapUp.selftestThrash
        ? {
            id: `dec_${crypto.randomBytes(4).toString("hex")}`,
            kind: "monitor_signal",
            model: settings.model ?? ZEALOT_GATE_96M_Q8_V1_MODEL_ID,
            layout: "state_sees_no_questions",
            latencyMs: 0,
            fallback: true,
            verdict: `effort=${thrash ? "medium" : fallbackEffort},wrapup(${detWrapUp.wrapUpTrigger})`,
            probabilities: {
              pivot_to_edit: pivot ? 0.85 : 0.1,
              edit_thrash: thrash ? 0.85 : 0.1,
              needs_full_selftest: 0.1,
              selftest_thrash: detWrapUp.probability
            },
            timestamp: new Date().toISOString()
          }
        : undefined
      if (fallbackReceipt) store?.record(fallbackReceipt)
      return {
        recommendedEffort: thrash ? "medium" : fallbackEffort,
        pivotToEdit: pivot,
        editThrash: thrash,
        needsFullSelftest: false,
        selftestThrash: detWrapUp.selftestThrash,
        readyToFinalize: detWrapUp.readyToFinalize,
        wrapUpTrigger: detWrapUp.wrapUpTrigger,
        pivotProbability: pivot ? 0.85 : 0.1,
        thrashProbability: thrash ? 0.85 : 0.1,
        selftestProbability: 0.1,
        selftestThrashProbability: detWrapUp.probability,
        deterministicCue: detWrapUp.selftestThrash
          ? detWrapUp.deterministicCue
          : thrash
            ? "[System One Checkpoint] Repeated micro-edits on one file without a full self-test. Step back, check all remaining files/symptoms, and run one reusable `/tmp/selftest.py` covering every requirement."
            : pivot
              ? `[System One Checkpoint] ${state.consecutiveReadOnlyRounds} read-only rounds with 0 file edits. Stop probing and edit the target files now.`
              : undefined,
        fallback: true,
        latencyMs: 0,
        ...(fallbackReceipt ? { receipt: fallbackReceipt } : {})
      }
    }

    const started = Date.now()
    const timeoutMs = Math.max(settings.timeoutMs, DEFAULT_NEMOTRON_TACTIC_TIMEOUT_MS)
    const resOpt = yield* requestSystemOneDecision(
      endpoint,
      {
        model: settings.model ?? endpoint.model,
        state: {
          task: state.taskSummary.slice(0, 360),
          round: state.round,
          inlined: state.stepZeroInlined,
          edited: state.filesEdited.slice(0, 8),
          edit_counts: state.editCountsByFile,
          ro_rounds: state.consecutiveReadOnlyRounds,
          errors: state.consecutiveErrors,
          ran_selftest: state.hasRunSelfTest,
          selftest_scripts: selftestScriptsWritten,
          selftest_passes: selftestPasses,
          rounds_since_app_edit: roundsSinceLastAppEdit,
          elapsed_fraction: Number(elapsedFraction.toFixed(2)),
          identical_selftest_failures: consecutiveIdenticalFailures,
          tools: state.recentTools.slice(-6)
        },
        questions: {
          pivot_to_edit: {
            type: "noul",
            instructions:
              "Has the agent spent too many rounds reading/probing with 0 target file edits and must edit files immediately?"
          },
          edit_thrash: {
            type: "noul",
            instructions:
              "Is the agent repeatedly micro-editing the same file without stepping back to fix the other files and test all requirements?"
          },
          needs_full_selftest: {
            type: "noul",
            instructions:
              "Has the agent edited code without running a single comprehensive /tmp test script covering all symptoms/requirements?"
          },
          stuck_needs_boost: {
            type: "noul",
            instructions:
              "Is the agent visibly stuck on a subtle logic bug that warrants a one-shot medium reasoning boost on the next round?"
          },
          selftest_thrash: {
            type: "noul",
            instructions:
              "Has the agent already edited target files and run redundant /tmp self-tests (or looped on identical verification failures) so it should stop writing more /tmp test scripts and run pre-finish verification to finalize now?"
          }
        }
      },
      { timeoutMs, layout: "state_sees_no_questions" }
    ).pipe(Effect.option)

    if (Option.isNone(resOpt)) {
      const elapsedLatency = Date.now() - started
      const timeoutReceipt: DecisionAuditReceipt | undefined = detWrapUp.selftestThrash
        ? {
            id: `dec_${crypto.randomBytes(4).toString("hex")}`,
            kind: "monitor_signal",
            model: settings.model ?? endpoint.model ?? ZEALOT_GATE_96M_Q8_V1_MODEL_ID,
            layout: "state_sees_no_questions",
            latencyMs: elapsedLatency,
            fallback: true,
            verdict: `effort=${fallbackEffort},wrapup(${detWrapUp.wrapUpTrigger})`,
            probabilities: {
              pivot_to_edit: 0,
              edit_thrash: 0,
              needs_full_selftest: 0,
              selftest_thrash: detWrapUp.probability
            },
            timestamp: new Date().toISOString()
          }
        : undefined
      if (timeoutReceipt) store?.record(timeoutReceipt)
      return {
        recommendedEffort: fallbackEffort,
        pivotToEdit: false,
        editThrash: false,
        needsFullSelftest: false,
        selftestThrash: detWrapUp.selftestThrash,
        readyToFinalize: detWrapUp.readyToFinalize,
        wrapUpTrigger: detWrapUp.wrapUpTrigger,
        pivotProbability: 0,
        thrashProbability: 0,
        selftestProbability: 0,
        selftestThrashProbability: detWrapUp.probability,
        ...(detWrapUp.selftestThrash ? { deterministicCue: detWrapUp.deterministicCue } : {}),
        fallback: true,
        latencyMs: elapsedLatency,
        ...(timeoutReceipt ? { receipt: timeoutReceipt } : {})
      }
    }

    const res = resOpt.value
    const latencyMs = Math.round(res.latency_ms ?? Date.now() - started)
    const pivotP = isNoulAnswer(res.answers["pivot_to_edit"])
      ? res.answers["pivot_to_edit"].noul
      : 0
    const thrashP = isNoulAnswer(res.answers["edit_thrash"])
      ? res.answers["edit_thrash"].noul
      : 0
    const selftestP = isNoulAnswer(res.answers["needs_full_selftest"])
      ? res.answers["needs_full_selftest"].noul
      : 0
    const boostP = isNoulAnswer(res.answers["stuck_needs_boost"])
      ? res.answers["stuck_needs_boost"].noul
      : 0
    const selftestThrashP = isNoulAnswer(res.answers["selftest_thrash"])
      ? res.answers["selftest_thrash"].noul
      : isNoulAnswer(res.answers["ready_to_verify_and_finish"])
        ? res.answers["ready_to_verify_and_finish"].noul
        : 0

    const pivotToEdit =
      state.filesEdited.length === 0 && pivotP >= 0.65 && state.consecutiveReadOnlyRounds >= 4
    const editThrash = maxSingleFileEdits >= 3 && thrashP >= 0.68
    const hasProgressOrHorizon =
      state.filesEdited.length > 0 || state.hasRunSelfTest || state.round >= 12
    const nemotronWrapUp =
      hasProgressOrHorizon &&
      selftestThrashP >= SELFTEST_THRASH_PROBABILITY_THRESHOLD &&
      (state.hasRunSelfTest ||
        selftestPasses > 0 ||
        selftestScriptsWritten > 0 ||
        consecutiveIdenticalFailures >= 2 ||
        elapsedFraction >= 0.56)
    const selftestThrash = nemotronWrapUp || detWrapUp.selftestThrash
    const readyToFinalize = selftestThrash
    const wrapUpTrigger: ContainerWrapUpTrigger = detWrapUp.selftestThrash
      ? detWrapUp.wrapUpTrigger
      : nemotronWrapUp
        ? "nemotron"
        : "none"
    const needsFullSelftest =
      !selftestThrash &&
      state.filesEdited.length > 0 &&
      !state.hasRunSelfTest &&
      selftestP >= 0.68
    const recommendedEffort: ReasoningEffortProfile =
      editThrash || boostP >= 0.78 || state.consecutiveErrors >= 2 ? "medium" : "low"

    let deterministicCue: string | undefined
    if (selftestThrash) {
      deterministicCue = detWrapUp.deterministicCue ?? CONTAINER_FINALIZE_CUE
    } else if (editThrash) {
      deterministicCue =
        "[System One Checkpoint] Stop micro-editing one file in isolation. Inspect the remaining modules/symptoms and run ONE comprehensive `/tmp/selftest.py` testing every task requirement."
    } else if (pivotToEdit) {
      deterministicCue =
        `[System One Checkpoint] ${state.consecutiveReadOnlyRounds} read-only rounds elapsed with 0 target file edits. Stop exploratory probing and write/edit the target files now.`
    } else if (needsFullSelftest) {
      deterministicCue =
        "[System One Checkpoint] You have edited target files without running a full multi-requirement test script. Write and execute a single `/tmp/selftest.py` verifying every requirement and edge case from the instruction."
    }

    const receipt: DecisionAuditReceipt = {
      id: `dec_${crypto.randomBytes(4).toString("hex")}`,
      kind: "monitor_signal",
      model: res.model ?? endpoint.model ?? ZEALOT_GATE_96M_Q8_V1_MODEL_ID,
      layout: "state_sees_no_questions",
      latencyMs,
      fallback: false,
      verdict: `effort=${recommendedEffort}${pivotToEdit ? ",pivot" : ""}${editThrash ? ",thrash" : ""}${needsFullSelftest ? ",selftest" : ""}${selftestThrash ? `,wrapup(${wrapUpTrigger})` : ""}`,
      probabilities: {
        pivot_to_edit: pivotP,
        edit_thrash: thrashP,
        needs_full_selftest: selftestP,
        stuck_needs_boost: boostP,
        selftest_thrash: selftestThrashP
      },
      timestamp: new Date().toISOString()
    }
    store?.record(receipt)

    return {
      recommendedEffort,
      pivotToEdit,
      editThrash,
      needsFullSelftest,
      selftestThrash,
      readyToFinalize,
      wrapUpTrigger,
      pivotProbability: pivotP,
      thrashProbability: thrashP,
      selftestProbability: selftestP,
      selftestThrashProbability: selftestThrashP,
      deterministicCue,
      fallback: false,
      latencyMs,
      receipt
    }
  })

export interface ContainerRequirementItem {
  readonly id: string
  readonly text: string
}

/**
 * Extract 1–6 crisp, verifiable requirements from a Terminal-Bench task instruction,
 * stripping out `[Terminal-Bench Practice Environment]` and `[Step-0 Container Snapshot]`
 * framing blocks.
 */
export function extractContainerRequirements(rawPrompt: string): ReadonlyArray<ContainerRequirementItem> {
  // Isolate the `Task Instruction:` section if present
  const markerIdx = rawPrompt.indexOf("Task Instruction:")
  let body = markerIdx >= 0 ? rawPrompt.slice(markerIdx + "Task Instruction:".length) : rawPrompt
  const snapIdx = body.indexOf("[Step-0 Container Snapshot]")
  if (snapIdx >= 0) body = body.slice(0, snapIdx)
  const guideIdx = body.indexOf("Additional Operator Guidance:")
  if (guideIdx >= 0) body = body.slice(0, guideIdx)
  body = body.trim()
  if (!body) return []

  const reqs: Array<ContainerRequirementItem> = []
  const seen = new Set<string>()
  const add = (text: string): void => {
    const clean = text.replace(/\s+/g, " ").trim()
    if (clean.length < 16) return
    const key = clean.toLowerCase().slice(0, 80)
    if (seen.has(key) || reqs.length >= 4) return
    seen.add(key)
    reqs.push({ id: `req_${reqs.length}`, text: clean.slice(0, 220) })
  }

  // Prefer explicit bulleted / numbered symptoms or acceptance clauses first
  const bulletLines = body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /^(?:[-*•]|\d+[.)])\s+/.test(l))
    .map((l) => l.replace(/^(?:[-*•]|\d+[.)])\s+/, "").trim())
  for (const b of bulletLines) {
    add(b)
  }

  // Also capture explicit deliverable file paths mentioned in the instruction
  const pathMatches = body.match(/\/(?:app|workspace)\/[A-Za-z0-9_./-]+\.[A-Za-z0-9]{1,8}/g) ?? []
  for (const p of pathMatches) {
    if (reqs.length >= 6) break
    add(`Deliverable file ${p} exists, is syntactically valid, and implements the specification`)
  }

  // Fall back to top-level sentences if no bullets were present
  if (reqs.length === 0) {
    const sentences = body
      .split(/\n\n+|(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 20 && !s.startsWith("```"))
    for (const s of sentences) {
      if (reqs.length >= 5) break
      add(s)
    }
  }

  return reqs
}

export interface ContainerVerificationEvidence {
  readonly modifiedFiles: ReadonlyArray<string>
  readonly syntaxOk: boolean
  readonly syntaxErrors: string
  readonly diffOrCodeExcerpt: string
  readonly latestTestOutput: string
}

const VERIFY_EVIDENCE_SCRIPT = [
  'wd="$1"',
  'cd "$wd" 2>/dev/null || exit 0',
  'echo "=== SYNTAX ==="',
  'syn_err=0',
  'for py in $(find . -maxdepth 3 \\( -name .git -o -name __pycache__ -o -name .venv \\) -prune -o -name "*.py" -print 2>/dev/null | sort | head -n 25); do',
  '  python3 -m py_compile "$py" 2>&1 || syn_err=1',
  'done',
  'echo "SYNTAX_EXIT=$syn_err"',
  'echo "=== FILES ==="',
  'find . -maxdepth 3 \\( -name .git -o -name node_modules -o -name __pycache__ -o -name .venv \\) -prune -o -type f -print 2>/dev/null | sed "s|^\\./||" | sort | head -n 40',
  'echo "=== DIFF_OR_CODE ==="',
  'if [ -d .git ] && command -v git >/dev/null 2>&1; then',
  '  git status --short 2>/dev/null',
  '  git diff 2>/dev/null | head -c 4500',
  'else',
  '  for f in $(find . -maxdepth 3 \\( -name .git -o -name node_modules -o -name __pycache__ -o -name .venv \\) -prune -o -type f -mmin -20 -print 2>/dev/null | sort | head -n 8); do',
  '    case "$f" in *.png|*.jpg|*.csv|*.bin|*.db|*.sqlite*|*.xlsx|*.pyc) continue ;; esac',
  '    echo "--- $f ---"',
  '    head -n 80 "$f" 2>/dev/null',
  '  done | head -c 4500',
  'fi'
].join("\n")

export async function collectContainerVerificationEvidence(
  binding: SessionContainerBinding,
  editedFiles: ReadonlyArray<string>,
  latestTestOutput: string
): Promise<ContainerVerificationEvidence> {
  try {
    const res = await execInContainer({
      binding,
      args: [
        "exec",
        binding.containerName,
        "/bin/sh",
        "-c",
        VERIFY_EVIDENCE_SCRIPT,
        "sh",
        binding.containerWorkdir
      ],
      timeoutMs: 10_000
    })
    const out = res.stdout.toString("utf8")
    const syntaxMatch = out.match(/SYNTAX_EXIT=(\d+)/)
    const syntaxOk = syntaxMatch ? syntaxMatch[1] === "0" : true
    const synSection = out.split("=== SYNTAX ===")[1]?.split("=== FILES ===")[0] ?? ""
    const syntaxErrors = synSection
      .replace(/SYNTAX_EXIT=\d+/g, "")
      .trim()
      .slice(0, 800)
    const diffSection = (out.split("=== DIFF_OR_CODE ===")[1] ?? "").trim().slice(0, 4_500)
    return {
      modifiedFiles: editedFiles,
      syntaxOk,
      syntaxErrors,
      diffOrCodeExcerpt: diffSection,
      latestTestOutput: latestTestOutput.trim().slice(-1_600)
    }
  } catch {
    return {
      modifiedFiles: editedFiles,
      syntaxOk: true,
      syntaxErrors: "",
      diffOrCodeExcerpt: "",
      latestTestOutput: latestTestOutput.trim().slice(-1_600)
    }
  }
}

export interface ContainerRequirementVerdict {
  readonly requirement: ContainerRequirementItem
  readonly satisfied: boolean
  readonly probability: number
}

export interface ContainerVerifyJudgeResult {
  readonly allSatisfied: boolean
  readonly verdicts: ReadonlyArray<ContainerRequirementVerdict>
  readonly failedRequirements: ReadonlyArray<ContainerRequirementVerdict>
  readonly shouldRepair: boolean
  readonly shouldEscalateDiagnose: boolean
  readonly escalateProbability: number
  readonly repairPrompt?: string | undefined
  readonly fallback: boolean
  readonly latencyMs: number
  readonly receipt?: DecisionAuditReceipt | undefined
}

export interface ContainerVerifyJudgeInput {
  readonly rawPrompt: string
  readonly assistantFinalText: string
  readonly evidence: ContainerVerificationEvidence
  readonly repairPass: number
  readonly maxRepairPasses?: number | undefined
  readonly threshold?: number | undefined
  readonly roundsSinceLastAppEdit?: number | undefined
  readonly suppressSelftestProliferation?: boolean | undefined
}

export function computeContainerEvidenceDiffHash(
  evidence: ContainerVerificationEvidence
): string {
  const hash = crypto.createHash("sha256")
  hash.update(JSON.stringify([...evidence.modifiedFiles].sort()))
  hash.update("\0")
  hash.update(evidence.syntaxOk ? "1" : "0")
  hash.update("\0")
  hash.update(evidence.syntaxErrors)
  hash.update("\0")
  hash.update(evidence.diffOrCodeExcerpt)
  return hash.digest("hex").slice(0, 16)
}

export interface VerifyJudgeDedupState {
  lastDiffHash?: string | undefined
  lastResult?: ContainerVerifyJudgeResult | undefined
  auditPassesUsed: number
  maxAuditPasses: number
}

export interface DeduplicatedVerifyJudgeOutput {
  readonly skippedDuplicate: boolean
  readonly diffHash: string
  readonly result: ContainerVerifyJudgeResult
}

export const judgeContainerRequirementsDecision = (
  endpoint: DecisionEndpoint | undefined,
  input: ContainerVerifyJudgeInput,
  settings: DecisionGateSettings = DEFAULT_DECISION_GATE_SETTINGS,
  store?: DecisionAuditStore
): Effect.Effect<ContainerVerifyJudgeResult> =>
  Effect.gen(function* () {
    const maxRepairPasses = input.maxRepairPasses ?? 2
    const threshold = input.threshold ?? 0.65
    const requirements = extractContainerRequirements(input.rawPrompt)

    // Deterministic syntax gate first — never accept broken Python syntax!
    if (!input.evidence.syntaxOk) {
      const repairPrompt = [
        "[System One Verification Gate — Syntax Error]",
        "Container syntax check failed:",
        input.evidence.syntaxErrors || "python3 -m py_compile returned non-zero exit code.",
        input.suppressSelftestProliferation
          ? `Fix the syntax error now. ${CONTAINER_SUPPRESS_TMP_SELFTEST_CUE}`
          : "Fix the syntax error now and re-run your `/tmp` self-test."
      ].join("\n")
      return {
        allSatisfied: false,
        verdicts: requirements.map((r) => ({ requirement: r, satisfied: false, probability: 0 })),
        failedRequirements: requirements.map((r) => ({
          requirement: r,
          satisfied: false,
          probability: 0
        })),
        shouldRepair: input.repairPass < maxRepairPasses,
        shouldEscalateDiagnose: false,
        escalateProbability: 0,
        repairPrompt,
        fallback: true,
        latencyMs: 0
      }
    }

    if (requirements.length === 0 || !settings.enabled || !endpoint) {
      return {
        allSatisfied: true,
        verdicts: requirements.map((r) => ({ requirement: r, satisfied: true, probability: 0.75 })),
        failedRequirements: [],
        shouldRepair: false,
        shouldEscalateDiagnose: false,
        escalateProbability: 0,
        fallback: true,
        latencyMs: 0
      }
    }

    const questions: Record<string, SystemOneQuestion> = {}
    for (const req of requirements) {
      questions[req.id] = {
        type: "noul",
        instructions: `Based strictly on the observed container code/diff and self-test output (NOT unverified claims), is this requirement completely implemented AND verified without missing edge cases? Requirement: "${req.text}"`
      }
    }
    questions["needs_escalate_diagnose"] = {
      type: "noul",
      instructions:
        "Are there unresolved multi-file logic/invariant bugs that a second specialist diagnosis pass should review before finalizing?"
    }

    const started = Date.now()
    const timeoutMs = Math.max(settings.timeoutMs, 20_000)
    const resOpt = yield* requestSystemOneDecision(
      endpoint,
      {
        model: settings.model ?? endpoint.model,
        state: {
          pass: input.repairPass,
          edited: input.evidence.modifiedFiles.slice(0, 8),
          syntax_ok: input.evidence.syntaxOk,
          diff: input.evidence.diffOrCodeExcerpt.slice(0, 1_800),
          test_out: input.evidence.latestTestOutput.slice(-700),
          summary: input.assistantFinalText.slice(0, 350)
        },
        questions
      },
      { timeoutMs, layout: "state_sees_no_questions" }
    ).pipe(Effect.option)

    if (Option.isNone(resOpt)) {
      return {
        allSatisfied: true,
        verdicts: requirements.map((r) => ({ requirement: r, satisfied: true, probability: 0.75 })),
        failedRequirements: [],
        shouldRepair: false,
        shouldEscalateDiagnose: false,
        escalateProbability: 0,
        fallback: true,
        latencyMs: Date.now() - started
      }
    }

    const res = resOpt.value
    const latencyMs = Math.round(res.latency_ms ?? Date.now() - started)
    const probs: Record<string, number> = {}
    const verdicts: Array<ContainerRequirementVerdict> = requirements.map((req) => {
      const ans = res.answers[req.id]
      const p = isNoulAnswer(ans) ? ans.noul : 0.5
      probs[req.id] = p
      return {
        requirement: req,
        satisfied: p >= threshold,
        probability: p
      }
    })
    const escalateP = isNoulAnswer(res.answers["needs_escalate_diagnose"])
      ? res.answers["needs_escalate_diagnose"].noul
      : 0
    probs["needs_escalate_diagnose"] = escalateP

    const failedRequirements = verdicts.filter((v) => !v.satisfied)
    const allSatisfied = failedRequirements.length === 0
    const shouldRepair = !allSatisfied && input.repairPass < maxRepairPasses
    const persistentMultiReqFailure =
      failedRequirements.length >= 2 && (input.roundsSinceLastAppEdit ?? 0) >= 3
    const effectiveEscalateThreshold = persistentMultiReqFailure
      ? PERSISTENT_FAILURE_ESCALATE_DIAGNOSE_THRESHOLD
      : DEFAULT_ESCALATE_DIAGNOSE_THRESHOLD
    const shouldEscalateDiagnose = !allSatisfied && escalateP >= effectiveEscalateThreshold

    const repairPrompt = shouldRepair
      ? [
          `[System One Verification Audit — Pass ${input.repairPass + 1}/${maxRepairPasses}]`,
          "The following requirements do not yet have strong observed verification evidence in the container code/tests:",
          ...failedRequirements.map(
            (f, i) => `${i + 1}. ${f.requirement.text} (observed confidence=${f.probability.toFixed(2)})`
          ),
          input.suppressSelftestProliferation
            ? `Inspect the relevant code carefully, fix the missing edge cases or subtle invariant bugs under /app. ${CONTAINER_SUPPRESS_TMP_SELFTEST_CUE}`
            : "Inspect the relevant code carefully, fix any missing edge cases or subtle invariant bugs, and run a deterministic `/tmp` self-test that explicitly asserts every item above before concluding."
        ].join("\n")
      : undefined

    const receipt: DecisionAuditReceipt = {
      id: `dec_${crypto.randomBytes(4).toString("hex")}`,
      kind: "verify_judge",
      model: res.model ?? endpoint.model ?? ZEALOT_GATE_96M_Q8_V1_MODEL_ID,
      layout: "state_sees_no_questions",
      latencyMs,
      fallback: false,
      verdict: allSatisfied
        ? `verified(${verdicts.length}/${verdicts.length})`
        : `repair(${failedRequirements.length}_of_${verdicts.length})`,
      probabilities: probs,
      timestamp: new Date().toISOString()
    }
    store?.record(receipt)

    return {
      allSatisfied,
      verdicts,
      failedRequirements,
      shouldRepair,
      shouldEscalateDiagnose,
      escalateProbability: escalateP,
      repairPrompt,
      fallback: false,
      latencyMs,
      receipt
    }
  })

export { evaluateZealotWatchdogState, type ZealotWatchdogVerdict }

export const judgeContainerRequirementsWithDedup = (
  endpoint: DecisionEndpoint | undefined,
  input: ContainerVerifyJudgeInput,
  dedupState: VerifyJudgeDedupState,
  settings: DecisionGateSettings = DEFAULT_DECISION_GATE_SETTINGS,
  store?: DecisionAuditStore
): Effect.Effect<DeduplicatedVerifyJudgeOutput> =>
  Effect.gen(function* () {
    const diffHash = computeContainerEvidenceDiffHash(input.evidence)
    if (
      dedupState.lastDiffHash !== undefined &&
      dedupState.lastDiffHash === diffHash &&
      dedupState.lastResult !== undefined
    ) {
      return {
        skippedDuplicate: true,
        diffHash,
        result: {
          ...dedupState.lastResult,
          shouldRepair: false,
          latencyMs: 0
        }
      }
    }
    const result = yield* judgeContainerRequirementsDecision(endpoint, input, settings, store)
    dedupState.lastDiffHash = diffHash
    dedupState.lastResult = result
    dedupState.auditPassesUsed += 1
    return {
      skippedDuplicate: false,
      diffHash,
      result
    }
  })
