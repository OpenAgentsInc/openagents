/**
 * Pure deterministic policy, budget circuit-breaker, verifier prompt, and
 * serialized merge-queue planning module for autonomous self-development
 * (WP-E & WP-F).
 */

export const DEFAULT_MAX_FIX_ITERATIONS_PER_PR = 3
export const DEFAULT_MAX_THREAD_WALL_CLOCK_MS = 25 * 60_000
export const DEFAULT_MAX_THREAD_COST_USD = 3.0
export const DEFAULT_DAILY_BUDGET_USD = 25.0
export const DEFAULT_MAX_REBASE_ATTEMPTS = 2
export const DEFAULT_CONSECUTIVE_BREAKS_PAUSE_THRESHOLD = 2

export interface FixIterationBudgetInput {
  readonly currentIterations: number
  readonly maxFixIterationsPerPr?: number | undefined
}

export interface FixIterationBudgetDecision {
  readonly allowed: boolean
  readonly nextIteration: number
  readonly limit: number
  readonly reason?: string | undefined
}

const normalizeNonNegativeInt = (value: number | undefined, fallback: number): number => {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return fallback
  }
  return Math.floor(value)
}

const normalizeNonNegativeNumber = (value: number | undefined, fallback: number): number => {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return fallback
  }
  return value
}

const formatDurationMinutes = (ms: number): string => {
  const minutes = ms / 60_000
  return Number.isInteger(minutes) ? `${minutes}m` : `${minutes.toFixed(1)}m`
}

const formatUsd = (amount: number): string => `$${amount.toFixed(2)}`

/**
 * Evaluates whether a PR is allowed to dispatch another automated CI-fix or
 * review-fix iteration under the bounded retry cap (default 3 rounds).
 */
export const evaluateFixIterationBudget = (
  input: FixIterationBudgetInput
): FixIterationBudgetDecision => {
  const current = normalizeNonNegativeInt(input.currentIterations, 0)
  const limit = normalizeNonNegativeInt(
    input.maxFixIterationsPerPr,
    DEFAULT_MAX_FIX_ITERATIONS_PER_PR
  )

  if (current < limit) {
    return {
      allowed: true,
      nextIteration: current + 1,
      limit
    }
  }

  return {
    allowed: false,
    nextIteration: current,
    limit,
    reason: `Fix-iteration circuit breaker tripped (${current}/${limit} consecutive fix attempts without recovery); escalating thread to waiting_on_user.`
  }
}

export type BudgetBreachKind =
  | "thread_wall_clock"
  | "thread_cost_usd"
  | "daily_budget_usd"
  | "consecutive_main_breaks"

export interface ThreadAndProjectBudgetInput {
  readonly elapsedMs?: number | undefined
  readonly threadCostUsd?: number | undefined
  readonly dailySpendUsd?: number | undefined
  readonly consecutiveMainBreaks?: number | undefined
  readonly maxThreadWallClockMs?: number | undefined
  readonly maxThreadCostUsd?: number | undefined
  readonly dailyBudgetUsd?: number | undefined
  readonly consecutiveBreaksPauseThreshold?: number | undefined
}

export interface ThreadAndProjectBudgetDecision {
  readonly allowed: boolean
  readonly pauseProject: boolean
  readonly escalateToUser: boolean
  readonly breachedLimits: ReadonlyArray<BudgetBreachKind>
  readonly reason?: string | undefined
}

/**
 * Evaluates per-thread wall-clock/cost caps and per-project daily spend +
 * consecutive broken-main kill-switches.
 */
export const evaluateThreadAndProjectBudget = (
  input: ThreadAndProjectBudgetInput
): ThreadAndProjectBudgetDecision => {
  const elapsedMs = normalizeNonNegativeNumber(input.elapsedMs, 0)
  const threadCostUsd = normalizeNonNegativeNumber(input.threadCostUsd, 0)
  const dailySpendUsd = normalizeNonNegativeNumber(input.dailySpendUsd, 0)
  const consecutiveMainBreaks = normalizeNonNegativeInt(input.consecutiveMainBreaks, 0)

  const wallClockLimit = normalizeNonNegativeNumber(
    input.maxThreadWallClockMs,
    DEFAULT_MAX_THREAD_WALL_CLOCK_MS
  )
  const threadCostLimit = normalizeNonNegativeNumber(
    input.maxThreadCostUsd,
    DEFAULT_MAX_THREAD_COST_USD
  )
  const dailyBudgetLimit = normalizeNonNegativeNumber(
    input.dailyBudgetUsd,
    DEFAULT_DAILY_BUDGET_USD
  )
  const breaksThreshold = Math.max(
    1,
    normalizeNonNegativeInt(
      input.consecutiveBreaksPauseThreshold,
      DEFAULT_CONSECUTIVE_BREAKS_PAUSE_THRESHOLD
    )
  )

  const breachedLimits: Array<BudgetBreachKind> = []
  const reasons: Array<string> = []
  let pauseProject = false
  let escalateToUser = false

  if (wallClockLimit === 0 ? elapsedMs > 0 : elapsedMs >= wallClockLimit) {
    breachedLimits.push("thread_wall_clock")
    escalateToUser = true
    reasons.push(
      `Thread wall-clock cap reached (${formatDurationMinutes(elapsedMs)} / ${formatDurationMinutes(wallClockLimit)})`
    )
  }

  if (threadCostLimit === 0 ? threadCostUsd > 0 : threadCostUsd >= threadCostLimit) {
    breachedLimits.push("thread_cost_usd")
    escalateToUser = true
    reasons.push(
      `Thread USD cost cap reached (${formatUsd(threadCostUsd)} / ${formatUsd(threadCostLimit)})`
    )
  }

  if (dailyBudgetLimit === 0 ? dailySpendUsd >= 0 : dailySpendUsd >= dailyBudgetLimit) {
    breachedLimits.push("daily_budget_usd")
    pauseProject = true
    escalateToUser = true
    reasons.push(
      `Project daily USD budget cap reached (${formatUsd(dailySpendUsd)} / ${formatUsd(dailyBudgetLimit)})`
    )
  }

  if (consecutiveMainBreaks >= breaksThreshold) {
    breachedLimits.push("consecutive_main_breaks")
    pauseProject = true
    escalateToUser = true
    reasons.push(
      `Consecutive main-branch break threshold reached (${consecutiveMainBreaks} / ${breaksThreshold})`
    )
  }

  if (breachedLimits.length === 0) {
    return {
      allowed: true,
      pauseProject: false,
      escalateToUser: false,
      breachedLimits: []
    }
  }

  return {
    allowed: false,
    pauseProject,
    escalateToUser,
    breachedLimits,
    reason: reasons.join("; ")
  }
}

export interface IndependentVerifierPromptParams {
  readonly projectName: string
  readonly repoSlug: string
  readonly prNumber: number
  readonly branchName: string
  readonly headSha?: string | undefined
  readonly prTitle: string
  readonly verificationCommands?: ReadonlyArray<string> | undefined
  readonly allowedPathGlobs?: ReadonlyArray<string> | undefined
  readonly forbiddenPathGlobs?: ReadonlyArray<string> | undefined
}

const inferDefaultVerificationCommands = (
  params: Pick<IndependentVerifierPromptParams, "projectName" | "repoSlug" | "branchName">
): ReadonlyArray<string> => {
  const combined = `${params.projectName} ${params.repoSlug} ${params.branchName}`.toLowerCase()
  const isPsionicOrCoax =
    combined.includes("psionic") ||
    params.repoSlug.trim().toLowerCase() === "openagentsinc/openagents"
  if (isPsionicOrCoax) {
    return [
      "psionic/check.sh",
      "./coax/bin/coax mutate <CHANGED_COAX_FILE> --changed origin/main"
    ]
  }
  return ["pnpm verify"]
}

/**
 * Builds a clean-context independent Verifier prompt for an opened or updated PR.
 * The verifier checks out the exact PR head in a fresh worktree, runs objective
 * verification commands, audits `AGENTS.md` / `INVARIANTS.md` / path scope, and
 * emits a structured PASS/FAIL verdict.
 */
export const buildIndependentVerifierPrompt = (
  params: IndependentVerifierPromptParams
): string => {
  const headSha = params.headSha?.trim() ?? ""
  const checkoutRef = headSha.length > 0 ? headSha : `origin/${params.branchName}`
  const commands = (
    params.verificationCommands && params.verificationCommands.length > 0
      ? params.verificationCommands
      : inferDefaultVerificationCommands(params)
  )
    .map((cmd) => cmd.trim())
    .filter((cmd) => cmd.length > 0)

  const allowedGlobs = (params.allowedPathGlobs ?? [])
    .map((g) => g.trim())
    .filter((g) => g.length > 0)
  const forbiddenGlobs = (params.forbiddenPathGlobs ?? [])
    .map((g) => g.trim())
    .filter((g) => g.length > 0)

  const lines: Array<string> = [
    `# Independent Verifier Assignment — ${params.projectName}`,
    "",
    "You are an **independent Verifier** running in a fresh, clean context. Do NOT trust prior author summaries; verify every claim directly against the exact PR head.",
    "",
    "## Target Pull Request",
    `- **Project:** ${params.projectName}`,
    `- **Repository:** \`${params.repoSlug}\``,
    `- **PR:** #${params.prNumber} — ${params.prTitle}`,
    `- **Branch:** \`${params.branchName}\``,
    `- **Head SHA:** ${headSha.length > 0 ? `\`${headSha}\`` : "(resolve latest `origin/" + params.branchName + "` and report exact SHA)"}`,
    "",
    "## Step 1 — Clean Worktree Checkout",
    `1. Fetch \`origin\` and check out \`${checkoutRef}\` in a fresh, isolated git worktree (never reuse or modify an author checkout or main working tree).`,
    "2. Inspect the exact diff against `origin/main` (`git diff --name-only origin/main...HEAD` and `git diff origin/main...HEAD`).",
    "",
    "## Step 2 — Run Objective Verification Commands",
    "Run every command below against the exact PR head without weakening assertions, skipping tests, or editing files to force a pass:"
  ]

  for (const cmd of commands) {
    lines.push(`- \`${cmd}\``)
  }

  lines.push(
    "",
    "## Step 3 — Audit Policy, Invariants & Path Scope",
    "1. **AGENTS.md contract:** Confirm zero unsolicited user-facing UI chrome, zero `.github/workflows/` additions, zero secrets, and full compliance with repository `AGENTS.md`.",
    "2. **INVARIANTS.md contract:** Confirm all relevant architectural and numerical invariants in `INVARIANTS.md` (including `psionic/INVARIANTS.md` when applicable) remain satisfied and untested regressions were not introduced.",
    "3. **Test integrity:** Confirm tests exercise real behavior (no mocked-out verification gates or weakened assertions)."
  )

  if (allowedGlobs.length > 0) {
    lines.push(
      `4. **Allowed path globs (every changed file MUST match at least one):** ${allowedGlobs.map((g) => `\`${g}\``).join(", ")}`
    )
  } else {
    lines.push("4. **Path scope:** Confirm every changed file stays strictly within the PR's stated scope.")
  }

  if (forbiddenGlobs.length > 0) {
    lines.push(
      `5. **Forbidden path globs (ZERO changed files may match):** ${forbiddenGlobs.map((g) => `\`${g}\``).join(", ")}`
    )
  }

  lines.push(
    "",
    "## Step 4 — Required Structured Verdict",
    "End your report with this exact machine-readable verdict block:",
    "```text",
    "VERDICT: PASS | FAIL",
    `HEAD_SHA: ${headSha.length > 0 ? headSha : "<40-char-sha>"}`,
    "PATH_SCOPE: PASS | FAIL",
    "CHECKS: <command -> PASS/FAIL summary>",
    "FINDINGS:",
    "- <concrete file:line finding, or None>",
    "```"
  )

  return lines.join("\n")
}

export interface ParsedVerifierVerdict {
  readonly verdict: "pass" | "fail" | "unknown"
  readonly headSha: string | null
  readonly pathScope: "pass" | "fail" | "unknown"
  readonly checksSummary: string | null
  readonly findings: ReadonlyArray<string>
}

/**
 * Deterministically parses the structured PASS/FAIL verdict block produced by
 * an independent Verifier thread.
 */
export const parseIndependentVerifierVerdict = (rawOutput: string): ParsedVerifierVerdict => {
  const verdictMatch = /^\s*VERDICT:\s*(PASS|FAIL)\b/im.exec(rawOutput)
  const headShaMatch = /^\s*HEAD_SHA:\s*([0-9a-f]{7,40})\b/im.exec(rawOutput)
  const pathScopeMatch = /^\s*PATH_SCOPE:\s*(PASS|FAIL)\b/im.exec(rawOutput)
  const checksMatch = /^\s*CHECKS:\s*(.+)$/im.exec(rawOutput)

  const findings: Array<string> = []
  const lines = rawOutput.split(/\r?\n/)
  let inFindings = false
  for (const line of lines) {
    if (!inFindings) {
      if (/^\s*FINDINGS:\s*$/i.test(line)) {
        inFindings = true
      }
      continue
    }
    const trimmed = line.trim()
    if (trimmed.startsWith("```")) {
      break
    }
    if (trimmed.length === 0) {
      if (findings.length > 0) break
      continue
    }
    const itemMatch = /^\s*[-*]\s+(.+)$/.exec(line)
    if (!itemMatch) {
      if (/^[A-Z_]+:\s*/.test(trimmed)) break
      continue
    }
    const item = itemMatch[1]!.trim()
    if (item.length === 0 || /^none\.?$/i.test(item)) continue
    findings.push(item)
  }

  const rawVerdict = verdictMatch?.[1]?.toLowerCase()
  const verdict: "pass" | "fail" | "unknown" =
    rawVerdict === "pass" ? "pass" : rawVerdict === "fail" ? "fail" : "unknown"

  const rawPathScope = pathScopeMatch?.[1]?.toLowerCase()
  const pathScope: "pass" | "fail" | "unknown" =
    rawPathScope === "pass" ? "pass" : rawPathScope === "fail" ? "fail" : "unknown"

  return {
    verdict,
    headSha: headShaMatch?.[1] ?? null,
    pathScope,
    checksSummary: checksMatch?.[1]?.trim() || null,
    findings
  }
}

export interface MergeQueueCandidate {
  readonly prId: string
  readonly prNumber: number
  readonly repoSlug: string
  readonly branchName: string
  readonly status: string
  readonly ciPassed: number
  readonly ciFailed: number
  readonly ciInProgress: number
  readonly autoMerge: boolean
  readonly updatedAtMs: number
  readonly rebaseAttempts?: number | undefined
  readonly maxRebaseAttempts?: number | undefined
}

export interface MergeQueueEscalation<T extends MergeQueueCandidate = MergeQueueCandidate> {
  readonly candidate: T
  readonly attempts: number
  readonly limit: number
  readonly reason: string
}

export type MergeQueueSkipReason =
  | "merge_in_progress"
  | "already_closed_or_merged"
  | "auto_merge_disabled"
  | "not_approved"
  | "ci_failed"
  | "ci_in_progress"
  | "no_passing_checks"

export interface MergeQueueSkipped<T extends MergeQueueCandidate = MergeQueueCandidate> {
  readonly candidate: T
  readonly reason: MergeQueueSkipReason
}

export interface SerializedMergeQueuePlan<T extends MergeQueueCandidate = MergeQueueCandidate> {
  readonly activeMergePrId: string | null
  readonly nextToMerge: T | null
  readonly queued: ReadonlyArray<T>
  readonly escalateToUser: ReadonlyArray<MergeQueueEscalation<T>>
  readonly skipped: ReadonlyArray<MergeQueueSkipped<T>>
}

const compareCandidatesFifo = (a: MergeQueueCandidate, b: MergeQueueCandidate): number =>
  a.updatedAtMs - b.updatedAtMs ||
  a.prNumber - b.prNumber ||
  a.prId.localeCompare(b.prId)

/**
 * Deterministic FIFO merge-queue planner selecting at most ONE ready-to-rebase
 * and merge PR (`nextToMerge`), queued siblings (`queued`), and conflict-escalated
 * PRs (`escalateToUser` once `rebaseAttempts >= maxRebaseAttempts`, default 2).
 */
export const planSerializedMergeQueue = <T extends MergeQueueCandidate>(
  candidates: ReadonlyArray<T>,
  activeMergePrId: string | null
): SerializedMergeQueuePlan<T> => {
  const normalizedActiveId =
    typeof activeMergePrId === "string" && activeMergePrId.trim().length > 0
      ? activeMergePrId.trim()
      : null

  const sorted = [...candidates].sort(compareCandidatesFifo)
  const ready: Array<T> = []
  const escalateToUser: Array<MergeQueueEscalation<T>> = []
  const skipped: Array<MergeQueueSkipped<T>> = []

  for (const candidate of sorted) {
    const status = candidate.status.trim().toLowerCase()
    if (status === "merged" || status === "closed") {
      skipped.push({ candidate, reason: "already_closed_or_merged" })
      continue
    }

    if (normalizedActiveId !== null && candidate.prId === normalizedActiveId) {
      skipped.push({ candidate, reason: "merge_in_progress" })
      continue
    }

    const attempts = normalizeNonNegativeInt(candidate.rebaseAttempts, 0)
    const maxAttempts = Math.max(
      1,
      normalizeNonNegativeInt(candidate.maxRebaseAttempts, DEFAULT_MAX_REBASE_ATTEMPTS)
    )
    if (attempts >= maxAttempts) {
      escalateToUser.push({
        candidate,
        attempts,
        limit: maxAttempts,
        reason: `PR #${candidate.prNumber} (${candidate.repoSlug}) failed rebase ${attempts}/${maxAttempts} times; escalating merge conflict to waiting_on_user.`
      })
      continue
    }

    if (candidate.autoMerge !== true) {
      skipped.push({ candidate, reason: "auto_merge_disabled" })
      continue
    }

    if (status !== "approved") {
      skipped.push({ candidate, reason: "not_approved" })
      continue
    }

    if (candidate.ciFailed > 0) {
      skipped.push({ candidate, reason: "ci_failed" })
      continue
    }

    if (candidate.ciInProgress > 0) {
      skipped.push({ candidate, reason: "ci_in_progress" })
      continue
    }

    if (candidate.ciPassed <= 0) {
      skipped.push({ candidate, reason: "no_passing_checks" })
      continue
    }

    ready.push(candidate)
  }

  if (normalizedActiveId === null && ready.length > 0) {
    return {
      activeMergePrId: null,
      nextToMerge: ready[0]!,
      queued: ready.slice(1),
      escalateToUser,
      skipped
    }
  }

  return {
    activeMergePrId: normalizedActiveId,
    nextToMerge: null,
    queued: ready,
    escalateToUser,
    skipped
  }
}
