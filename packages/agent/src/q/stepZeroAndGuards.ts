// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — Agent Q Phase Q2 Step-0 probes, counterexample hypotheses & monotonic landmarks)
/**
 * Agent Q Step-Zero Deterministic Probe Battery, Counterexample Hypothesis Guard &
 * Monotonic Subgoal Landmarks (`packages/agent/src/q/stepZeroAndGuards.ts`).
 *
 * Implements `symbolic-reasoning-lessons.md` Contracts 3, 4, and 5:
 * - Contract 3 (`q.probe.step-zero`): Parallel `< 250 ms` read-only native probes resolving
 *   prompt-referenced files/symbols, `git status/log`, `AGENTS.md`/`INVARIANTS.md` rules, and
 *   build/test manifests, curated along the 4-level fidelity dial (`omit | one_line | excerpt | full`).
 * - Contract 4 (`q.guard.hypothesis-check`): Predict-Before-Verify expectation tracking,
 *   counterexample falsification into `falsifiedDeadEnds` (blocking blind repeats),
 *   Distinguishing-Probe rule for `k >= 2` active hypotheses, and `predictionCalibrationPct`.
 * - Contract 5 (`q.guard.landmarks`): Monotonic subgoal landmarks, stall detection on `0` upward
 *   landmark delta across `N` steps, and strict 4-tier reversibility ordering.
 */
import { execFile } from "node:child_process"
import fs from "node:fs/promises"
import path from "node:path"
import { promisify } from "node:util"
import { resolveConfinedWorkspacePath } from "./seams.ts"

const execFileAsync = promisify(execFile)

export type QProbeFidelityLevel = "omit" | "one_line" | "excerpt" | "full"

export interface QStepZeroProbeChunk {
  readonly id: string
  readonly kind: "git" | "toolchain" | "invariant_doc" | "target_file"
  readonly pathOrLabel: string
  readonly rawText: string
  readonly fidelity: QProbeFidelityLevel
  readonly renderedText: string
}

export type QProbeChunkScorer = (chunk: {
  readonly kind: QStepZeroProbeChunk["kind"]
  readonly pathOrLabel: string
  readonly prompt: string
  readonly rawText: string
}) => QProbeFidelityLevel

export const defaultDeterministicProbeScorer: QProbeChunkScorer = ({
  kind,
  pathOrLabel,
  prompt,
  rawText
}) => {
  if (!rawText.trim()) return "omit"
  if (kind === "target_file") {
    return rawText.length <= 2_400 ? "full" : "excerpt"
  }
  if (kind === "invariant_doc") {
    return "excerpt"
  }
  if (kind === "toolchain") {
    return "one_line"
  }
  if (prompt.toLowerCase().includes(pathOrLabel.toLowerCase())) {
    return "full"
  }
  return "excerpt"
}

const renderWithFidelity = (rawText: string, fidelity: QProbeFidelityLevel): string => {
  if (fidelity === "omit") return ""
  const lines = rawText.trim().split(/\r?\n/)
  if (fidelity === "one_line") {
    return lines[0]?.slice(0, 180) ?? ""
  }
  if (fidelity === "excerpt") {
    return lines.slice(0, 18).join("\n").slice(0, 1_200)
  }
  return rawText.slice(0, 4_800)
}

const extractCandidatePathsFromPrompt = (prompt: string): ReadonlyArray<string> => {
  const matches = prompt.match(/(?:[a-zA-Z0-9_.-]+\/)*[a-zA-Z0-9_.-]+\.[a-zA-Z0-9]{1,8}/g) ?? []
  const out: Array<string> = []
  const seen = new Set<string>()
  for (const m of matches) {
    const clean = m.replace(/^[`"'(]+|[`"').,:;!?]+$/g, "")
    if (!clean || clean.startsWith("http") || seen.has(clean)) continue
    seen.add(clean)
    out.push(clean)
    if (out.length >= 8) break
  }
  return out
}

const extractTopSymbolOutline = (source: string): string => {
  const symLines: Array<string> = []
  const lines = source.split(/\r?\n/)
  for (const [idx, line] of lines.entries()) {
    if (
      /^\s*(export\s+)?(async\s+)?(function|class|interface|type|const|def|struct)\s+[A-Za-z0-9_]+/.test(
        line
      ) ||
      /^[a-zA-Z0-9_]+\s*::\s*\(/.test(line)
    ) {
      symLines.push(`L${idx + 1}: ${line.trim().slice(0, 120)}`)
      if (symLines.length >= 16) break
    }
  }
  return symLines.join("\n")
}

export interface QStepZeroBriefingResult {
  readonly elapsedMs: number
  readonly chunks: ReadonlyArray<QStepZeroProbeChunk>
  readonly compactionImmuneConstraints: ReadonlyArray<{
    readonly scopePath: string
    readonly rule: string
  }>
  readonly resolvedFullTargetPaths: ReadonlyArray<string>
  readonly renderedEpochZeroBriefing: string
}

export const runStepZeroProbeBattery = async (
  rootCwd: string,
  prompt: string,
  scorer: QProbeChunkScorer = defaultDeterministicProbeScorer
): Promise<QStepZeroBriefingResult> => {
  const t0 = performance.now()
  const absRoot = path.resolve(rootCwd)
  const candidatePaths = extractCandidatePathsFromPrompt(prompt)

  const gitTask = (async (): Promise<string> => {
    try {
      const [st, lg] = await Promise.all([
        execFileAsync("git", ["status", "-sb"], { cwd: absRoot, timeout: 200 }),
        execFileAsync("git", ["log", "-n", "5", "--oneline"], { cwd: absRoot, timeout: 200 })
      ])
      return `status:\n${String(st.stdout).trim()}\nrecent commits:\n${String(lg.stdout).trim()}`
    } catch {
      return ""
    }
  })()

  const toolchainTask = (async (): Promise<string> => {
    const manifests = ["package.json", "coax.toml", "Cargo.toml", "pyproject.toml", "Makefile"]
    const found: Array<string> = []
    await Promise.all(
      manifests.map(async (mf) => {
        try {
          await fs.access(path.join(absRoot, mf))
          found.push(mf)
        } catch {
          // absent
        }
      })
    )
    return found.length > 0 ? `Detected workspace manifests: ${found.sort().join(", ")}` : ""
  })()

  const invariantDocTask = (async (): Promise<{
    readonly text: string
    readonly rules: ReadonlyArray<{ readonly scopePath: string; readonly rule: string }>
  }> => {
    const docNames = ["INVARIANTS.md", "AGENTS.md"]
    for (const name of docNames) {
      try {
        const raw = await fs.readFile(path.join(absRoot, name), "utf8")
        const bulletRules = raw
          .split(/\r?\n/)
          .filter((l) => l.trim().startsWith("- "))
          .slice(0, 6)
          .map((l) => ({ scopePath: name, rule: l.trim().slice(2, 180) }))
        return { text: raw.slice(0, 1_200), rules: bulletRules }
      } catch {
        // continue
      }
    }
    return { text: "", rules: [] }
  })()

  const targetFilesTask = Promise.all(
    candidatePaths.map(async (relPath) => {
      let resolvedRel = relPath
      let full: string | null = null
      try {
        const direct = resolveConfinedWorkspacePath(absRoot, relPath)
        await fs.access(direct)
        full = direct
      } catch {
        // Fast < 2ms bounded directory walk fallback when prompt names a basename (e.g. `calc.js` -> `src/calc.js`)
        if (!relPath.includes("/")) {
          const queue: Array<string> = [""]
          let visitedDirs = 0
          while (queue.length > 0 && visitedDirs < 64 && full === null) {
            const curRel = queue.shift()!
            visitedDirs += 1
            try {
              const entries = await fs.readdir(
                curRel ? path.join(absRoot, curRel) : absRoot,
                { withFileTypes: true }
              )
              for (const ent of entries) {
                if (ent.name.startsWith(".") || ent.name === "node_modules" || ent.name === "dist" || ent.name === "vendor") {
                  continue
                }
                const nextRel = curRel ? `${curRel}/${ent.name}` : ent.name
                if (ent.isFile() && ent.name === relPath) {
                  resolvedRel = nextRel
                  full = resolveConfinedWorkspacePath(absRoot, nextRel)
                  break
                }
                if (ent.isDirectory() && queue.length < 64) {
                  queue.push(nextRel)
                }
              }
            } catch {
              // ignore unreadable dir
            }
          }
        }
      }
      if (!full) return null
      try {
        const content = await fs.readFile(full, "utf8")
        const lineCount = content.split(/\r?\n/).length
        const outline = extractTopSymbolOutline(content)
        const isFullFile = lineCount <= 80
        const summary = isFullFile
          ? `File ${resolvedRel} (${lineCount} lines, exact content):\n${content}`
          : `File ${resolvedRel} (${lineCount} lines) symbol outline:\n${outline || content.slice(0, 800)}`
        return { relPath: resolvedRel, absPath: full, isFullFile, summary }
      } catch {
        return null
      }
    })
  )

  const [gitOut, toolchainOut, invOut, targetFiles] = await Promise.all([
    gitTask,
    toolchainTask,
    invariantDocTask,
    targetFilesTask
  ])

  const rawItems: Array<{
    readonly id: string
    readonly kind: QStepZeroProbeChunk["kind"]
    readonly pathOrLabel: string
    readonly rawText: string
  }> = []

  if (gitOut) rawItems.push({ id: "git_state", kind: "git", pathOrLabel: "git", rawText: gitOut })
  if (toolchainOut) {
    rawItems.push({
      id: "toolchain_manifests",
      kind: "toolchain",
      pathOrLabel: "manifests",
      rawText: toolchainOut
    })
  }
  if (invOut.text) {
    rawItems.push({
      id: "invariants_doc",
      kind: "invariant_doc",
      pathOrLabel: "INVARIANTS",
      rawText: invOut.text
    })
  }
  const fullTargetMap = new Map<string, string>()
  for (const tf of targetFiles) {
    if (tf) {
      if (tf.isFullFile) {
        fullTargetMap.set(`target_${tf.relPath}`, tf.absPath)
      }
      rawItems.push({
        id: `target_${tf.relPath}`,
        kind: "target_file",
        pathOrLabel: tf.relPath,
        rawText: tf.summary
      })
    }
  }

  const chunks: Array<QStepZeroProbeChunk> = []
  const resolvedFullTargetPaths: Array<string> = []
  for (const item of rawItems) {
    const fidelity = scorer({
      kind: item.kind,
      pathOrLabel: item.pathOrLabel,
      prompt,
      rawText: item.rawText
    })
    const renderedText = renderWithFidelity(item.rawText, fidelity)
    if (fidelity !== "omit" && renderedText.length > 0) {
      chunks.push({ ...item, fidelity, renderedText })
      if (fidelity === "full" && fullTargetMap.has(item.id)) {
        resolvedFullTargetPaths.push(fullTargetMap.get(item.id)!)
      }
    }
  }

  const renderedEpochZeroBriefing =
    chunks.length === 0
      ? ""
      : [
          "<step_zero_briefing>",
          "Note: Any file marked [TARGET_FILE · ... · full] below is already read in full; edit it directly without calling glob, grep, or read first.",
          ...chunks.map((c) => `[${c.kind.toUpperCase()} · ${c.pathOrLabel} · ${c.fidelity}]\n${c.renderedText}`),
          "</step_zero_briefing>"
        ].join("\n\n")

  return {
    elapsedMs: Math.round((performance.now() - t0) * 100) / 100,
    chunks,
    compactionImmuneConstraints: invOut.rules,
    resolvedFullTargetPaths,
    renderedEpochZeroBriefing
  }
}

export interface QVerificationExpectation {
  readonly testsHypothesisId: string
  readonly approachSignature: string
  readonly expectedExit: number
  readonly expectedSignalSubstring?: string | undefined
}

export interface QVerificationObservation {
  readonly actualExit: number
  readonly output: string
  readonly seq: number
}

export class QHypothesisTracker {
  private readonly active = new Map<string, { readonly claim: string; readonly distinguishingProbe?: string }>()
  private readonly falsified = new Map<
    string,
    { readonly counterexampleSummary: string; readonly witnessSeq: number }
  >()
  private totalPredictions = 0
  private matchedPredictions = 0

  addHypothesis(id: string, claim: string, distinguishingProbe?: string): void {
    this.active.set(id, {
      claim,
      ...(distinguishingProbe ? { distinguishingProbe } : {})
    })
  }

  removeHypothesis(id: string): boolean {
    return this.active.delete(id)
  }

  recordPredictionOutcome(
    expectation: QVerificationExpectation,
    obs: QVerificationObservation
  ): { readonly matched: boolean; readonly falsifiedNow: boolean } {
    this.totalPredictions += 1
    const exitMatched = obs.actualExit === expectation.expectedExit
    const signalMatched =
      !expectation.expectedSignalSubstring ||
      obs.output.includes(expectation.expectedSignalSubstring)
    const matched = exitMatched && signalMatched
    if (matched) {
      this.matchedPredictions += 1
      return { matched: true, falsifiedNow: false }
    }

    this.active.delete(expectation.testsHypothesisId)
    this.falsified.set(expectation.approachSignature, {
      counterexampleSummary: `Expected exit=${expectation.expectedExit}${
        expectation.expectedSignalSubstring ? ` containing "${expectation.expectedSignalSubstring}"` : ""
      }, got exit=${obs.actualExit}: ${obs.output.slice(0, 140)}`,
      witnessSeq: obs.seq
    })
    return { matched: false, falsifiedNow: true }
  }

  checkActionAdmissible(input: {
    readonly approachSignature: string
    readonly isProductionSourceMutation: boolean
    readonly ranDistinguishingProbe: boolean
  }): { readonly allowed: boolean; readonly reason?: string } {
    const deadEnd = this.falsified.get(input.approachSignature)
    if (deadEnd) {
      return {
        allowed: false,
        reason: `falsified_dead_end_blocked (seq ${deadEnd.witnessSeq}: ${deadEnd.counterexampleSummary})`
      }
    }
    if (input.isProductionSourceMutation && this.active.size >= 2 && !input.ranDistinguishingProbe) {
      return {
        allowed: false,
        reason: `distinguishing_probe_required (${this.active.size} competing active hypotheses; run a read-only probe first)`
      }
    }
    return { allowed: true }
  }

  getPredictionCalibrationPct(): number {
    if (this.totalPredictions === 0) return 100
    return Math.round((this.matchedPredictions / this.totalPredictions) * 1000) / 10
  }

  getPredictionCounts(): { readonly total: number; readonly matched: number } {
    return { total: this.totalPredictions, matched: this.matchedPredictions }
  }

  getActiveHypothesisCount(): number {
    return this.active.size
  }

  seedFalsifiedDeadEnd(
    approachSignature: string,
    counterexampleSummary: string,
    witnessSeq: number
  ): void {
    this.falsified.set(approachSignature, { counterexampleSummary, witnessSeq })
  }

  exportSnapshot(): {
    readonly activeHypotheses: ReadonlyArray<{
      readonly id: string
      readonly claim: string
      readonly distinguishingProbe?: string
    }>
    readonly falsifiedDeadEnds: ReadonlyArray<{
      readonly approachSignature: string
      readonly counterexampleSummary: string
      readonly witnessSeq: number
    }>
  } {
    return {
      activeHypotheses: [...this.active.entries()].map(([id, v]) => ({
        id,
        claim: v.claim,
        ...(v.distinguishingProbe ? { distinguishingProbe: v.distinguishingProbe } : {})
      })),
      falsifiedDeadEnds: [...this.falsified.entries()].map(([approachSignature, v]) => ({
        approachSignature,
        counterexampleSummary: v.counterexampleSummary,
        witnessSeq: v.witnessSeq
      }))
    }
  }
}

export type QReversibilityTier =
  | "read_only_probe"
  | "worktree_reversible_edit"
  | "dry_run_simulation"
  | "irreversible_external_effect"

const REVERSIBILITY_RANK: Readonly<Record<QReversibilityTier, number>> = {
  read_only_probe: 1,
  worktree_reversible_edit: 2,
  dry_run_simulation: 3,
  irreversible_external_effect: 4
}

export class QLandmarkAndReversibilityGuard {
  private readonly subgoals = new Map<
    string,
    { title: string; verifyCommand: string; locked: boolean; lockedAtSeq?: number }
  >()
  private stepsSinceLastLock = 0
  private hasReversibleVerification = false
  readonly maxStallSteps: number

  constructor(maxStallSteps = 6) {
    this.maxStallSteps = Math.max(2, maxStallSteps)
  }

  registerSubgoal(id: string, title: string, verifyCommand: string): void {
    if (!this.subgoals.has(id)) {
      this.subgoals.set(id, { title, verifyCommand, locked: false })
    }
  }

  recordStepCheck(
    subgoalId: string | null,
    checkExitCode: number | null,
    seq: number
  ): {
    readonly lockedCount: number
    readonly regressedLockedSubgoal: boolean
    readonly stalled: boolean
  } {
    if (checkExitCode !== null) {
      this.hasReversibleVerification = true
    }
    let regressed = false
    if (subgoalId && this.subgoals.has(subgoalId)) {
      const sg = this.subgoals.get(subgoalId)!
      if (checkExitCode === 0 && !sg.locked) {
        sg.locked = true
        sg.lockedAtSeq = seq
        this.stepsSinceLastLock = 0
      } else if (checkExitCode !== null && checkExitCode !== 0 && sg.locked) {
        regressed = true
        this.stepsSinceLastLock += 1
      } else {
        this.stepsSinceLastLock += 1
      }
    } else {
      this.stepsSinceLastLock += 1
    }

    let lockedCount = 0
    for (const sg of this.subgoals.values()) {
      if (sg.locked) lockedCount += 1
    }
    return {
      lockedCount,
      regressedLockedSubgoal: regressed,
      stalled: this.stepsSinceLastLock >= this.maxStallSteps
    }
  }

  sortActionsByReversibility<T extends { readonly tier: QReversibilityTier }>(
    actions: ReadonlyArray<T>
  ): ReadonlyArray<T> {
    return [...actions].sort((a, b) => REVERSIBILITY_RANK[a.tier] - REVERSIBILITY_RANK[b.tier])
  }

  canExecuteIrreversibleEffect(): { readonly allowed: boolean; readonly reason?: string } {
    if (!this.hasReversibleVerification) {
      return {
        allowed: false,
        reason: "irreversible_effect_blocked_until_reversible_check_passes"
      }
    }
    for (const sg of this.subgoals.values()) {
      if (!sg.locked) {
        return {
          allowed: false,
          reason: `subgoal_unlocked:${sg.title}`
        }
      }
    }
    return { allowed: true }
  }

  getLandmarkCounts(): {
    readonly hasReversiblePass: boolean
    readonly totalSubgoals: number
    readonly lockedSubgoals: number
    readonly unlockedSubgoals: number
  } {
    let locked = 0
    for (const sg of this.subgoals.values()) {
      if (sg.locked) locked += 1
    }
    return {
      hasReversiblePass: this.hasReversibleVerification,
      totalSubgoals: this.subgoals.size,
      lockedSubgoals: locked,
      unlockedSubgoals: this.subgoals.size - locked
    }
  }

  exportSubgoals(): ReadonlyArray<{
    readonly id: string
    readonly title: string
    readonly verifyCommand: string
    readonly status: "pending" | "in_progress" | "verified_locked"
    readonly lockedAtSeq?: number
  }> {
    return [...this.subgoals.entries()].map(([id, sg]) => ({
      id,
      title: sg.title,
      verifyCommand: sg.verifyCommand,
      status: sg.locked ? ("verified_locked" as const) : ("pending" as const),
      ...(sg.lockedAtSeq !== undefined ? { lockedAtSeq: sg.lockedAtSeq } : {})
    }))
  }
}
