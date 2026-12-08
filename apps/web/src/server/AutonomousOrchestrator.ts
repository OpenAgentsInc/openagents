import { randomUUID } from "node:crypto"
import { Data, Context, Effect, Layer } from "effect"
import {
  buildIndependentVerifierPrompt,
  DEFAULT_CONSECUTIVE_BREAKS_PAUSE_THRESHOLD,
  DEFAULT_MAX_REBASE_ATTEMPTS,
  evaluateThreadAndProjectBudget,
  parseIndependentVerifierVerdict,
  planSerializedMergeQueue,
  type MergeQueueCandidate,
  type ParsedVerifierVerdict,
  type SerializedMergeQueuePlan,
  type ThreadAndProjectBudgetDecision,
  type ThreadAndProjectBudgetInput
} from "@openagentsinc/shared/autonomous-policy.ts"
import { makeTurnId } from "@openagentsinc/shared/cloud-wire.ts"
import { hasActivePathScopePolicy } from "@openagentsinc/shared/path-scope-policy.ts"
import type { EffortLevel, ThreadExecutionTarget } from "@openagentsinc/shared/teams-projects.ts"
import { GitHubPrService } from "./GitHubPrService.ts"
import { extractProjectPathPolicy, postCoordinatorRollup } from "./ProjectLifecycle.ts"
import { ProjectWorkspaceStore } from "./ProjectWorkspaceStore.ts"
import { SessionEventStore } from "./SessionEventStore.ts"
import { SessionHub } from "./SessionHub.ts"
import { executeWithSideEffectOutbox } from "./SideEffectOutbox.ts"
import { TeamProjectStore } from "./TeamProjectStore.ts"

export const DEFAULT_POST_DEPLOY_PROBE_TIMEOUT_MS = 10_000
export const POST_DEPLOY_HEALTH_PATHS = ["/api/health", "/", "/projects"] as const
export type PostDeployHealthPath = (typeof POST_DEPLOY_HEALTH_PATHS)[number]

export class AutonomousOrchestratorError extends Data.TaggedError("AutonomousOrchestratorError")<{ readonly status: number; readonly message: string }> {
  constructor(message: string, status = 500) { super({ message, status }) }
}

export interface SpawnVerifierThreadParams {
  readonly accountId: string
  readonly projectId: string
  readonly title: string
  readonly prompt: string
  readonly branchName: string
  readonly executionTarget?: ThreadExecutionTarget | undefined
  readonly desktopHostId?: string | undefined
  readonly model?: string | undefined
  readonly effort?: EffortLevel | undefined
  readonly prId: string
  readonly prNumber: number
  readonly repoSlug: string
  readonly headSha: string | null
  readonly authorConversationId: string | null
}

export interface SpawnVerifierThreadResult {
  readonly conversationId: string
}

export interface VerifierRunRecord {
  readonly runId: string
  readonly accountId?: string | undefined
  readonly projectId: string
  readonly repoSlug: string
  readonly prId: string
  readonly prNumber: number
  readonly prTitle: string
  readonly branchName: string
  readonly headSha: string | null
  readonly authorConversationId: string | null
  readonly verifierConversationId: string
  readonly prompt: string
  readonly status: "running" | "passed" | "failed"
  readonly verdict: ParsedVerifierVerdict | null
  readonly startedAtMs: number
  readonly completedAtMs: number | null
}

export interface SpawnIndependentVerifierInput {
  readonly accountId: string
  readonly projectId: string
  readonly projectName: string
  readonly repoSlug: string
  readonly prId: string
  readonly prNumber: number
  readonly prTitle: string
  readonly branchName: string
  readonly headSha?: string | undefined
  readonly authorConversationId?: string | undefined
  readonly verificationCommands?: ReadonlyArray<string> | undefined
  readonly allowedPathGlobs?: ReadonlyArray<string> | undefined
  readonly forbiddenPathGlobs?: ReadonlyArray<string> | undefined
  readonly executionTarget?: ThreadExecutionTarget | undefined
  readonly desktopHostId?: string | undefined
  readonly model?: string | undefined
  readonly effort?: EffortLevel | undefined
  readonly budgetState?: ThreadAndProjectBudgetInput | undefined
}

export interface SpawnIndependentVerifierResult {
  readonly status: "spawned" | "already_running" | "blocked_by_budget"
  readonly run: VerifierRunRecord | null
  readonly prompt: string | null
  readonly budgetDecision: ThreadAndProjectBudgetDecision | null
}

export type OrchestratorDepError = AutonomousOrchestratorError | Error | { readonly _tag: string }

export interface IndependentVerifierDeps {
  readonly spawnVerifierThread: (
    params: SpawnVerifierThreadParams
  ) => Effect.Effect<SpawnVerifierThreadResult, OrchestratorDepError>
  readonly pauseProject?: (params: {
    readonly accountId: string
    readonly projectId: string
    readonly reason: string
  }) => Effect.Effect<void, OrchestratorDepError>
  readonly publishCommitStatus?: (params: {
    readonly accountId?: string | undefined
    readonly repoSlug: string
    readonly sha: string
    readonly state: "pending" | "success" | "failure" | "error"
    readonly context: string
    readonly description: string
  }) => Effect.Effect<void, OrchestratorDepError>
  readonly now?: (() => number) | undefined
}

export interface MergeQueuePrItem extends MergeQueueCandidate {
  readonly projectId: string
  readonly accountId: string
  readonly conversationId: string
  readonly title: string
  readonly url: string
}

export interface PathPolicyCheckResult {
  readonly allowed: boolean
  readonly violations: ReadonlyArray<string>
  readonly reason?: string | undefined
}

export interface RebasePrResult {
  readonly ok: boolean
  readonly conflict?: boolean | undefined
  readonly rebasedSha?: string | null | undefined
  readonly error?: string | undefined
}

export interface MergePrResult {
  readonly merged: boolean
  readonly sha?: string | null | undefined
  readonly error?: string | undefined
}

export interface SiblingRebaseNotification {
  readonly accountId: string
  readonly projectId: string
  readonly conversationId: string
  readonly prId: string
  readonly prNumber: number
  readonly repoSlug: string
  readonly branchName: string
  readonly mergedPrNumber: number
  readonly mergedRepoSlug: string
  readonly prompt: string
}

export interface MergeQueueEscalationNotification {
  readonly accountId: string
  readonly projectId: string
  readonly conversationId: string
  readonly prId: string
  readonly prNumber: number
  readonly repoSlug: string
  readonly branchName: string
  readonly attempts: number
  readonly limit: number
  readonly triageState: "waiting_on_user"
  readonly triageSummary: string
  readonly blockedQuestion: string
}

export interface MergeQueueDeps {
  readonly checkPathPolicy?: (
    pr: MergeQueuePrItem
  ) => Effect.Effect<PathPolicyCheckResult, OrchestratorDepError>
  readonly rebasePullRequest: (
    pr: MergeQueuePrItem
  ) => Effect.Effect<RebasePrResult, OrchestratorDepError>
  readonly verifyRebasedPullRequest?: (
    pr: MergeQueuePrItem,
    rebasedSha: string | null
  ) => Effect.Effect<{ readonly passed: boolean; readonly summary?: string | undefined }, OrchestratorDepError>
  readonly mergePullRequest: (
    pr: MergeQueuePrItem
  ) => Effect.Effect<MergePrResult, OrchestratorDepError>
  readonly notifySiblingToRebase?: (
    notification: SiblingRebaseNotification
  ) => Effect.Effect<void, OrchestratorDepError>
  readonly escalateToUser?: (
    escalation: MergeQueueEscalationNotification
  ) => Effect.Effect<void, OrchestratorDepError>
  readonly pauseProject?: (params: {
    readonly accountId: string
    readonly projectId: string
    readonly reason: string
  }) => Effect.Effect<void, OrchestratorDepError>
  readonly onCoordinatorRollup?: (params: {
    readonly accountId: string
    readonly projectId: string
    readonly summary: string
    readonly prNumber?: number | undefined
    readonly repoSlug?: string | undefined
  }) => Effect.Effect<void, OrchestratorDepError>
}

export interface ProcessMergeQueueInput {
  readonly accountId: string
  readonly projectId: string
  readonly candidates: ReadonlyArray<MergeQueuePrItem>
  readonly activeMergePrId?: string | null | undefined
  readonly budgetState?: ThreadAndProjectBudgetInput | undefined
  readonly verifyAfterRebase?: boolean | undefined
}

export type ProcessMergeQueueStatus =
  | "merged"
  | "idle"
  | "merge_in_progress"
  | "blocked_by_budget"
  | "blocked_by_path_policy"
  | "rebase_failed"
  | "rebase_conflict_escalated"
  | "reverify_failed"
  | "merge_failed"

export interface ProcessMergeQueueResult {
  readonly status: ProcessMergeQueueStatus
  readonly plan: SerializedMergeQueuePlan<MergeQueuePrItem> | null
  readonly mergedPr: MergeQueuePrItem | null
  readonly mergeSha: string | null
  readonly notifiedSiblings: ReadonlyArray<SiblingRebaseNotification>
  readonly escalatedPrs: ReadonlyArray<MergeQueueEscalationNotification>
  readonly policyViolations: ReadonlyArray<string>
  readonly budgetDecision: ThreadAndProjectBudgetDecision | null
  readonly nextRebaseAttempts?: number | undefined
  readonly reason?: string | undefined
}

export interface PostDeployHealthProbeInput {
  readonly baseUrl: string
  readonly fetchImpl?: typeof fetch | undefined
  readonly consecutiveFailures?: number | undefined
  readonly pauseThreshold?: number | undefined
  readonly timeoutMs?: number | undefined
}

export interface PostDeployCheckResult {
  readonly path: PostDeployHealthPath
  readonly url: string
  readonly ok: boolean
  readonly status: number | null
  readonly durationMs: number
  readonly error?: string | undefined
}

export interface PostDeployHealthReport {
  readonly baseUrl: string
  readonly healthy: boolean
  readonly consecutiveFailures: number
  readonly shouldPauseProject: boolean
  readonly checks: ReadonlyArray<PostDeployCheckResult>
  readonly summary: string
}

export interface PostDeploySmokeGateInput extends PostDeployHealthProbeInput {
  readonly accountId: string
  readonly projectId: string
  readonly conversationId?: string | null | undefined
  readonly prNumber?: number | undefined
  readonly repoSlug?: string | undefined
  readonly mergeSha?: string | null | undefined
}

export interface PostDeploySmokeGateResult {
  readonly report: PostDeployHealthReport
  readonly escalatedToUser: boolean
  readonly projectPaused: boolean
  readonly rollbackAction: string | null
}

export interface PostDeployEscalationDeps {
  readonly escalateUnhealthyDeploy?: (params: {
    readonly accountId: string
    readonly projectId: string
    readonly conversationId: string | null
    readonly prNumber?: number | undefined
    readonly repoSlug?: string | undefined
    readonly mergeSha?: string | null | undefined
    readonly report: PostDeployHealthReport
    readonly rollbackAction: string
  }) => Effect.Effect<void, OrchestratorDepError>
  readonly pauseProject?: (params: {
    readonly accountId: string
    readonly projectId: string
    readonly reason: string
  }) => Effect.Effect<void, OrchestratorDepError>
}

export interface AutonomousOrchestratorDeps {
  readonly verifier?: IndependentVerifierDeps | undefined
  readonly mergeQueue?: MergeQueueDeps | undefined
  readonly postDeploy?: PostDeployEscalationDeps | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly now?: (() => number) | undefined
}

const mapOrchestratorError = (err: unknown): AutonomousOrchestratorError => {
  if (err instanceof AutonomousOrchestratorError) return err
  if (err instanceof Error) return new AutonomousOrchestratorError(err.message, 500)
  return new AutonomousOrchestratorError(String(err), 500)
}

const makeVerifierTitle = (prNumber: number, prTitle: string): string => {
  const cleaned = prTitle.trim().replace(/\s+/g, " ")
  const prefix = `Verify PR #${prNumber}: `
  const maxTitleChars = 72
  if (prefix.length + cleaned.length <= maxTitleChars) {
    return `${prefix}${cleaned}`
  }
  const available = Math.max(12, maxTitleChars - prefix.length - 1)
  return `${prefix}${cleaned.slice(0, available).trimEnd()}…`
}

const buildSiblingRebasePrompt = (
  sibling: MergeQueuePrItem,
  mergedPr: MergeQueuePrItem
): string =>
  [
    `PR #${mergedPr.prNumber} (${mergedPr.repoSlug}) was merged into \`main\`.`,
    `Rebase branch \`${sibling.branchName}\` for PR #${sibling.prNumber} onto the latest \`origin/main\`, resolve any conflicts, re-run verification checks, and push the updated branch so the merge queue can land it next.`
  ].join("\n")

const makeConflictEscalation = (
  pr: MergeQueuePrItem,
  attempts: number,
  limit: number,
  detail?: string | undefined
): MergeQueueEscalationNotification => {
  const detailSuffix = detail && detail.trim().length > 0 ? ` (${detail.trim()})` : ""
  return {
    accountId: pr.accountId,
    projectId: pr.projectId,
    conversationId: pr.conversationId,
    prId: pr.prId,
    prNumber: pr.prNumber,
    repoSlug: pr.repoSlug,
    branchName: pr.branchName,
    attempts,
    limit,
    triageState: "waiting_on_user",
    triageSummary: `Merge conflict after ${attempts}/${limit} rebase attempts on PR #${pr.prNumber} — waiting on user`,
    blockedQuestion: `PR #${pr.prNumber} (${pr.repoSlug}, branch \`${pr.branchName}\`) encountered merge conflicts on ${attempts}/${limit} rebase attempts${detailSuffix}. Please resolve the conflicts or advise how to proceed.`
  }
}

/**
 * Builds the clean-context independent Verifier prompt and spawns + tracks a
 * dedicated Verifier run for an opened or updated PR.
 */
export const spawnIndependentVerifier = (
  deps: IndependentVerifierDeps,
  input: SpawnIndependentVerifierInput,
  runStore?: Map<string, VerifierRunRecord> | undefined
): Effect.Effect<SpawnIndependentVerifierResult, AutonomousOrchestratorError> =>
  Effect.gen(function* () {
    let budgetDecision: ThreadAndProjectBudgetDecision | null = null
    if (input.budgetState !== undefined) {
      budgetDecision = evaluateThreadAndProjectBudget(input.budgetState)
      if (!budgetDecision.allowed) {
        if (budgetDecision.pauseProject && deps.pauseProject !== undefined) {
          yield* deps
            .pauseProject({
              accountId: input.accountId,
              projectId: input.projectId,
              reason: budgetDecision.reason ?? "Project budget or health circuit breaker tripped."
            })
            .pipe(Effect.mapError(mapOrchestratorError))
        }
        return {
          status: "blocked_by_budget" as const,
          run: null,
          prompt: null,
          budgetDecision
        }
      }
    }

    const normalizedHeadSha =
      typeof input.headSha === "string" && input.headSha.trim().length > 0
        ? input.headSha.trim()
        : null

    if (runStore !== undefined && normalizedHeadSha !== null) {
      const normalizedRepo = input.repoSlug.trim().toLowerCase()
      for (const existing of runStore.values()) {
        if (
          existing.status === "running" &&
          existing.projectId === input.projectId &&
          existing.repoSlug.trim().toLowerCase() === normalizedRepo &&
          existing.prNumber === input.prNumber &&
          existing.headSha === normalizedHeadSha
        ) {
          return {
            status: "already_running" as const,
            run: existing,
            prompt: existing.prompt,
            budgetDecision
          }
        }
      }
    }

    const prompt = buildIndependentVerifierPrompt({
      projectName: input.projectName,
      repoSlug: input.repoSlug,
      prNumber: input.prNumber,
      branchName: input.branchName,
      ...(normalizedHeadSha !== null ? { headSha: normalizedHeadSha } : {}),
      prTitle: input.prTitle,
      ...(input.verificationCommands !== undefined
        ? { verificationCommands: input.verificationCommands }
        : {}),
      ...(input.allowedPathGlobs !== undefined
        ? { allowedPathGlobs: input.allowedPathGlobs }
        : {}),
      ...(input.forbiddenPathGlobs !== undefined
        ? { forbiddenPathGlobs: input.forbiddenPathGlobs }
        : {})
    })

    const spawned = yield* deps
      .spawnVerifierThread({
        accountId: input.accountId,
        projectId: input.projectId,
        title: makeVerifierTitle(input.prNumber, input.prTitle),
        prompt,
        branchName: input.branchName,
        ...(input.executionTarget !== undefined
          ? { executionTarget: input.executionTarget }
          : {}),
        ...(input.desktopHostId !== undefined
          ? { desktopHostId: input.desktopHostId }
          : {}),
        ...(input.model !== undefined ? { model: input.model } : {}),
        ...(input.effort !== undefined ? { effort: input.effort } : {}),
        prId: input.prId,
        prNumber: input.prNumber,
        repoSlug: input.repoSlug,
        headSha: normalizedHeadSha,
        authorConversationId: input.authorConversationId ?? null
      })
      .pipe(Effect.mapError(mapOrchestratorError))

    const nowMs = (deps.now ?? Date.now)()
    const run: VerifierRunRecord = {
      runId: randomUUID(),
      accountId: input.accountId,
      projectId: input.projectId,
      repoSlug: input.repoSlug,
      prId: input.prId,
      prNumber: input.prNumber,
      prTitle: input.prTitle,
      branchName: input.branchName,
      headSha: normalizedHeadSha,
      authorConversationId: input.authorConversationId ?? null,
      verifierConversationId: spawned.conversationId,
      prompt,
      status: "running",
      verdict: null,
      startedAtMs: nowMs,
      completedAtMs: null
    }

    runStore?.set(run.runId, run)

    if (deps.publishCommitStatus !== undefined && normalizedHeadSha !== null) {
      yield* deps
        .publishCommitStatus({
          accountId: input.accountId,
          repoSlug: input.repoSlug,
          sha: normalizedHeadSha,
          state: "pending",
          context: "openagents/independent-verifier",
          description: `Independent Verifier running for PR #${input.prNumber}`
        })
        .pipe(Effect.ignore)
    }

    return {
      status: "spawned" as const,
      run,
      prompt,
      budgetDecision
    }
  })

/**
 * Serializes PR rebase-and-merge execution using `planSerializedMergeQueue`,
 * checks budget caps and optional path-scope policy, merges at most ONE PR per
 * invocation, escalates repeated rebase conflicts, and notifies queued siblings.
 */
export const processMergeQueue = (
  deps: MergeQueueDeps,
  input: ProcessMergeQueueInput
): Effect.Effect<ProcessMergeQueueResult, AutonomousOrchestratorError> =>
  Effect.gen(function* () {
    let budgetDecision: ThreadAndProjectBudgetDecision | null = null
    if (input.budgetState !== undefined) {
      budgetDecision = evaluateThreadAndProjectBudget(input.budgetState)
      if (!budgetDecision.allowed) {
        const reason =
          budgetDecision.reason ?? "Merge queue blocked by budget or main-health circuit breaker."
        if (budgetDecision.pauseProject && deps.pauseProject !== undefined) {
          yield* deps
            .pauseProject({
              accountId: input.accountId,
              projectId: input.projectId,
              reason
            })
            .pipe(Effect.mapError(mapOrchestratorError))
        }
        if (deps.onCoordinatorRollup !== undefined) {
          yield* deps
            .onCoordinatorRollup({
              accountId: input.accountId,
              projectId: input.projectId,
              summary: `Merge queue paused: ${reason}`
            })
            .pipe(Effect.ignore)
        }
        return {
          status: "blocked_by_budget" as const,
          plan: null,
          mergedPr: null,
          mergeSha: null,
          notifiedSiblings: [],
          escalatedPrs: [],
          policyViolations: [],
          budgetDecision,
          reason
        }
      }
    }

    const plan = planSerializedMergeQueue(input.candidates, input.activeMergePrId ?? null)
    const escalatedPrs: Array<MergeQueueEscalationNotification> = []

    for (const item of plan.escalateToUser) {
      const escalation = makeConflictEscalation(
        item.candidate,
        item.attempts,
        item.limit
      )
      escalatedPrs.push(escalation)
      if (deps.escalateToUser !== undefined) {
        yield* deps.escalateToUser(escalation).pipe(Effect.mapError(mapOrchestratorError))
      }
    }

    const target = plan.nextToMerge
    if (target === null) {
      return {
        status: plan.activeMergePrId !== null ? ("merge_in_progress" as const) : ("idle" as const),
        plan,
        mergedPr: null,
        mergeSha: null,
        notifiedSiblings: [],
        escalatedPrs,
        policyViolations: [],
        budgetDecision,
        ...(plan.activeMergePrId !== null
          ? { reason: `Merge already in progress for ${plan.activeMergePrId}.` }
          : {})
      }
    }

    if (deps.checkPathPolicy !== undefined) {
      const policy = yield* deps
        .checkPathPolicy(target)
        .pipe(Effect.mapError(mapOrchestratorError))
      if (!policy.allowed) {
        const reason =
          policy.reason ??
          `Path-scope policy violation on PR #${target.prNumber}: ${policy.violations.join(", ") || "out-of-scope files detected"}`
        const escalation: MergeQueueEscalationNotification = {
          accountId: target.accountId,
          projectId: target.projectId,
          conversationId: target.conversationId,
          prId: target.prId,
          prNumber: target.prNumber,
          repoSlug: target.repoSlug,
          branchName: target.branchName,
          attempts: target.rebaseAttempts ?? 0,
          limit: target.maxRebaseAttempts ?? DEFAULT_MAX_REBASE_ATTEMPTS,
          triageState: "waiting_on_user",
          triageSummary: `Blocked merge on PR #${target.prNumber} due to path-scope violation`,
          blockedQuestion: `${reason}. Please remove out-of-scope file changes or update the project's path policy.`
        }
        escalatedPrs.push(escalation)
        if (deps.escalateToUser !== undefined) {
          yield* deps.escalateToUser(escalation).pipe(Effect.mapError(mapOrchestratorError))
        }
        if (deps.onCoordinatorRollup !== undefined) {
          yield* deps
            .onCoordinatorRollup({
              accountId: target.accountId,
              projectId: target.projectId,
              summary: reason,
              prNumber: target.prNumber,
              repoSlug: target.repoSlug
            })
            .pipe(Effect.ignore)
        }
        return {
          status: "blocked_by_path_policy" as const,
          plan,
          mergedPr: null,
          mergeSha: null,
          notifiedSiblings: [],
          escalatedPrs,
          policyViolations: policy.violations,
          budgetDecision,
          reason
        }
      }
    }

    const rebaseRes = yield* deps
      .rebasePullRequest(target)
      .pipe(Effect.mapError(mapOrchestratorError))
    if (!rebaseRes.ok) {
      const nextAttempts = (target.rebaseAttempts ?? 0) + 1
      const limit = target.maxRebaseAttempts ?? DEFAULT_MAX_REBASE_ATTEMPTS
      const reason = rebaseRes.error ?? "Rebase onto latest origin/main failed"

      if (rebaseRes.conflict === true && nextAttempts >= limit) {
        const escalation = makeConflictEscalation(target, nextAttempts, limit, reason)
        escalatedPrs.push(escalation)
        if (deps.escalateToUser !== undefined) {
          yield* deps.escalateToUser(escalation).pipe(Effect.mapError(mapOrchestratorError))
        }
        if (deps.onCoordinatorRollup !== undefined) {
          yield* deps
            .onCoordinatorRollup({
              accountId: target.accountId,
              projectId: target.projectId,
              summary: escalation.triageSummary,
              prNumber: target.prNumber,
              repoSlug: target.repoSlug
            })
            .pipe(Effect.ignore)
        }
        return {
          status: "rebase_conflict_escalated" as const,
          plan,
          mergedPr: null,
          mergeSha: null,
          notifiedSiblings: [],
          escalatedPrs,
          policyViolations: [],
          budgetDecision,
          nextRebaseAttempts: nextAttempts,
          reason
        }
      }

      return {
        status: "rebase_failed" as const,
        plan,
        mergedPr: null,
        mergeSha: null,
        notifiedSiblings: [],
        escalatedPrs,
        policyViolations: [],
        budgetDecision,
        nextRebaseAttempts: nextAttempts,
        reason
      }
    }

    if (
      deps.verifyRebasedPullRequest !== undefined &&
      input.verifyAfterRebase !== false
    ) {
      const verification = yield* deps
        .verifyRebasedPullRequest(target, rebaseRes.rebasedSha ?? null)
        .pipe(Effect.mapError(mapOrchestratorError))
      if (!verification.passed) {
        const reason =
          verification.summary ??
          `Post-rebase verification failed for PR #${target.prNumber}`
        if (deps.onCoordinatorRollup !== undefined) {
          yield* deps
            .onCoordinatorRollup({
              accountId: target.accountId,
              projectId: target.projectId,
              summary: reason,
              prNumber: target.prNumber,
              repoSlug: target.repoSlug
            })
            .pipe(Effect.ignore)
        }
        return {
          status: "reverify_failed" as const,
          plan,
          mergedPr: null,
          mergeSha: null,
          notifiedSiblings: [],
          escalatedPrs,
          policyViolations: [],
          budgetDecision,
          reason
        }
      }
    }

    const mergeRes = yield* deps
      .mergePullRequest(target)
      .pipe(Effect.mapError(mapOrchestratorError))
    if (!mergeRes.merged) {
      return {
        status: "merge_failed" as const,
        plan,
        mergedPr: null,
        mergeSha: null,
        notifiedSiblings: [],
        escalatedPrs,
        policyViolations: [],
        budgetDecision,
        reason: mergeRes.error ?? `Failed to merge PR #${target.prNumber}`
      }
    }

    const notifiedSiblings: Array<SiblingRebaseNotification> = []
    const mergedRepoLower = target.repoSlug.trim().toLowerCase()
    for (const sibling of plan.queued) {
      if (sibling.repoSlug.trim().toLowerCase() !== mergedRepoLower) {
        continue
      }
      const notification: SiblingRebaseNotification = {
        accountId: sibling.accountId,
        projectId: sibling.projectId,
        conversationId: sibling.conversationId,
        prId: sibling.prId,
        prNumber: sibling.prNumber,
        repoSlug: sibling.repoSlug,
        branchName: sibling.branchName,
        mergedPrNumber: target.prNumber,
        mergedRepoSlug: target.repoSlug,
        prompt: buildSiblingRebasePrompt(sibling, target)
      }
      notifiedSiblings.push(notification)
      if (deps.notifySiblingToRebase !== undefined) {
        yield* deps
          .notifySiblingToRebase(notification)
          .pipe(Effect.ignore)
      }
    }

    if (deps.onCoordinatorRollup !== undefined) {
      const siblingNote =
        notifiedSiblings.length > 0
          ? `; notified ${notifiedSiblings.length} queued sibling PR${notifiedSiblings.length === 1 ? "" : "s"} to rebase.`
          : "."
      yield* deps
        .onCoordinatorRollup({
          accountId: target.accountId,
          projectId: target.projectId,
          summary: `Merge queue landed PR #${target.prNumber} (${target.repoSlug})${siblingNote}`,
          prNumber: target.prNumber,
          repoSlug: target.repoSlug
        })
        .pipe(Effect.ignore)
    }

    return {
      status: "merged" as const,
      plan,
      mergedPr: target,
      mergeSha: mergeRes.sha ?? null,
      notifiedSiblings,
      escalatedPrs,
      policyViolations: [],
      budgetDecision
    }
  })

const probeEndpoint = (
  baseUrl: string,
  path: PostDeployHealthPath,
  fetchImpl: typeof fetch,
  timeoutMs: number
): Effect.Effect<PostDeployCheckResult> =>
  Effect.promise(async () => {
    const url = `${baseUrl}${path}`
    const startedAt = Date.now()
    const controller = timeoutMs > 0 ? new AbortController() : null
    const timer =
      controller !== null
        ? setTimeout(() => {
            controller.abort()
          }, timeoutMs)
        : null

    try {
      const response = await fetchImpl(url, {
        method: "GET",
        headers: {
          accept: path === "/api/health" ? "application/json" : "text/html,application/xhtml+xml"
        },
        ...(controller !== null ? { signal: controller.signal } : {})
      })
      const durationMs = Math.max(0, Date.now() - startedAt)
      if (!response.ok) {
        return {
          path,
          url,
          ok: false,
          status: response.status,
          durationMs,
          error: `HTTP ${response.status}`
        }
      }

      if (path === "/api/health") {
        const contentType = response.headers.get("content-type")?.toLowerCase() ?? ""
        if (contentType.includes("application/json")) {
          try {
            const body = (await response.json()) as unknown
            if (
              typeof body === "object" &&
              body !== null &&
              !Array.isArray(body) &&
              (body as Record<string, unknown>)["ok"] === false
            ) {
              return {
                path,
                url,
                ok: false,
                status: response.status,
                durationMs,
                error: "Health JSON reported ok: false"
              }
            }
          } catch {
            return {
              path,
              url,
              ok: false,
              status: response.status,
              durationMs,
              error: "Health endpoint returned invalid JSON"
            }
          }
        }
      }

      return {
        path,
        url,
        ok: true,
        status: response.status,
        durationMs
      }
    } catch (err) {
      const durationMs = Math.max(0, Date.now() - startedAt)
      const message =
        err instanceof Error ? err.message : typeof err === "string" ? err : String(err)
      return {
        path,
        url,
        ok: false,
        status: null,
        durationMs,
        error: message || "Request failed"
      }
    } finally {
      if (timer !== null) {
        clearTimeout(timer)
      }
    }
  })

/**
 * Post-deploy smoke gate probing `GET ${baseUrl}/api/health`, `GET ${baseUrl}/`,
 * and `GET ${baseUrl}/projects`. Triggers `shouldPauseProject: true` once
 * consecutive post-merge failures reach `pauseThreshold` (default 2).
 */
export const verifyPostDeployHealth = (
  input: PostDeployHealthProbeInput
): Effect.Effect<PostDeployHealthReport> =>
  Effect.gen(function* () {
    const baseUrl = input.baseUrl.trim().replace(/\/+$/, "")
    const fetchImpl = input.fetchImpl ?? globalThis.fetch
    const priorFailures =
      typeof input.consecutiveFailures === "number" &&
      Number.isFinite(input.consecutiveFailures) &&
      input.consecutiveFailures > 0
        ? Math.floor(input.consecutiveFailures)
        : 0
    const pauseThreshold = Math.max(
      1,
      typeof input.pauseThreshold === "number" &&
        Number.isFinite(input.pauseThreshold) &&
        input.pauseThreshold >= 1
        ? Math.floor(input.pauseThreshold)
        : DEFAULT_CONSECUTIVE_BREAKS_PAUSE_THRESHOLD
    )
    const timeoutMs =
      typeof input.timeoutMs === "number" &&
      Number.isFinite(input.timeoutMs) &&
      input.timeoutMs >= 0
        ? Math.floor(input.timeoutMs)
        : DEFAULT_POST_DEPLOY_PROBE_TIMEOUT_MS

    if (baseUrl.length === 0) {
      const checks: ReadonlyArray<PostDeployCheckResult> = POST_DEPLOY_HEALTH_PATHS.map(
        (path) => ({
          path,
          url: path,
          ok: false,
          status: null,
          durationMs: 0,
          error: "Invalid or empty baseUrl"
        })
      )
      const nextFailures = priorFailures + 1
      const shouldPauseProject = nextFailures >= pauseThreshold
      return {
        baseUrl,
        healthy: false,
        consecutiveFailures: nextFailures,
        shouldPauseProject,
        checks,
        summary: `Post-deploy health check failed: empty baseUrl (consecutive failures: ${nextFailures}/${pauseThreshold}${shouldPauseProject ? "; pausing project" : ""}).`
      }
    }

    const checks: Array<PostDeployCheckResult> = []
    for (const path of POST_DEPLOY_HEALTH_PATHS) {
      const result = yield* probeEndpoint(baseUrl, path, fetchImpl, timeoutMs)
      checks.push(result)
    }

    const healthy = checks.every((c) => c.ok)
    const nextFailures = healthy ? 0 : priorFailures + 1
    const shouldPauseProject = !healthy && nextFailures >= pauseThreshold

    if (healthy) {
      return {
        baseUrl,
        healthy: true,
        consecutiveFailures: 0,
        shouldPauseProject: false,
        checks,
        summary: `Post-deploy health verified for ${baseUrl} (${checks.length}/${checks.length} checks healthy: ${POST_DEPLOY_HEALTH_PATHS.join(", ")}).`
      }
    }

    const failedDetails = checks
      .filter((c) => !c.ok)
      .map((c) => `${c.path} (${c.error ?? (c.status !== null ? `HTTP ${c.status}` : "error")})`)
      .join(", ")
    const passedCount = checks.filter((c) => c.ok).length

    return {
      baseUrl,
      healthy: false,
      consecutiveFailures: nextFailures,
      shouldPauseProject,
      checks,
      summary: `Post-deploy health failed for ${baseUrl} (${passedCount}/${checks.length} passed; failed: ${failedDetails}; consecutive failures: ${nextFailures}/${pauseThreshold}${shouldPauseProject ? " — pausing project" : ""}).`
    }
  })

export interface AutonomousOrchestratorApi {
  readonly spawnIndependentVerifier: (
    input: SpawnIndependentVerifierInput
  ) => Effect.Effect<SpawnIndependentVerifierResult, AutonomousOrchestratorError>
  readonly recordVerifierResult: (
    runId: string,
    rawOutput: string
  ) => Effect.Effect<VerifierRunRecord | null, AutonomousOrchestratorError>
  readonly listVerifierRuns: (
    projectId?: string | undefined
  ) => Effect.Effect<ReadonlyArray<VerifierRunRecord>>
  readonly processMergeQueue: (
    input: ProcessMergeQueueInput
  ) => Effect.Effect<ProcessMergeQueueResult, AutonomousOrchestratorError>
  readonly verifyPostDeployHealth: (
    input: PostDeployHealthProbeInput & { readonly projectId?: string | undefined }
  ) => Effect.Effect<PostDeployHealthReport>
  readonly runPostDeploySmokeGate: (
    input: PostDeploySmokeGateInput
  ) => Effect.Effect<PostDeploySmokeGateResult>
  readonly getActiveMergePrId: (projectId: string) => Effect.Effect<string | null>
  readonly getPostDeployConsecutiveFailures: (projectId: string) => Effect.Effect<number>
}

export interface AutonomousOrchestratorLiveDeps {
  readonly workspaceStore: Context.Service.Shape<typeof ProjectWorkspaceStore>
  readonly teamProjectStore: Context.Service.Shape<typeof TeamProjectStore>
  readonly eventStore: Context.Service.Shape<typeof SessionEventStore>
  readonly hub: Context.Service.Shape<typeof SessionHub>
  readonly gitHubPrService?: Context.Service.Shape<typeof GitHubPrService> | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly now?: (() => number) | undefined
}

const buildRollbackAction = (input: {
  readonly repoSlug?: string | undefined
  readonly prNumber?: number | undefined
  readonly mergeSha?: string | null | undefined
}): string => {
  const sha = input.mergeSha?.trim()
  if (sha && sha.length >= 7) {
    return `Rollback recommended: revert commit \`${sha.slice(0, 12)}\` (\`git revert ${sha}\`) or roll back the production deployment and verify /api/health.`
  }
  if (input.prNumber !== undefined && input.repoSlug) {
    return `Rollback recommended: revert PR #${input.prNumber} on \`${input.repoSlug}\` or roll back the latest production deployment and verify /api/health.`
  }
  return "Rollback recommended: roll back the latest production deployment and verify /api/health, /, and /projects."
}

export class AutonomousOrchestrator extends Context.Service<
  AutonomousOrchestrator,
  AutonomousOrchestratorApi
>()("openagents/AutonomousOrchestrator") {
  static readonly make = (deps: AutonomousOrchestratorDeps): AutonomousOrchestratorApi => {
    const verifierRuns = new Map<string, VerifierRunRecord>()
    const activeMergeByProject = new Map<string, string>()
    const rebaseAttemptsByPr = new Map<string, number>()
    const postDeployFailuresByProject = new Map<string, number>()
    const now = deps.now ?? Date.now

    const verifyPostDeployHealthImpl = (
      input: PostDeployHealthProbeInput & { readonly projectId?: string | undefined }
    ): Effect.Effect<PostDeployHealthReport> =>
      Effect.gen(function* () {
        const projectId = input.projectId
        const priorFailures =
          input.consecutiveFailures !== undefined
            ? input.consecutiveFailures
            : projectId !== undefined
              ? (postDeployFailuresByProject.get(projectId) ?? 0)
              : 0
        const report = yield* verifyPostDeployHealth({
          ...input,
          fetchImpl: input.fetchImpl ?? deps.fetchImpl,
          consecutiveFailures: priorFailures
        })
        if (projectId !== undefined) {
          postDeployFailuresByProject.set(projectId, report.consecutiveFailures)
        }
        return report
      })

    return AutonomousOrchestrator.of({
      spawnIndependentVerifier: (input) => {
        if (deps.verifier === undefined) {
          return Effect.fail(
            new AutonomousOrchestratorError("Independent verifier dependency is not configured.", 500)
          )
        }
        return spawnIndependentVerifier(
          {
            ...deps.verifier,
            now: deps.verifier.now ?? now
          },
          input,
          verifierRuns
        )
      },

      recordVerifierResult: (runId, rawOutput) =>
        Effect.gen(function* () {
          const existing = verifierRuns.get(runId)
          if (existing === undefined) return null
          const parsed = parseIndependentVerifierVerdict(rawOutput)
          const passed = parsed.verdict === "pass" && parsed.pathScope !== "fail"
          const updated: VerifierRunRecord = {
            ...existing,
            status: passed ? "passed" : "failed",
            verdict: parsed,
            completedAtMs: now()
          }
          verifierRuns.set(runId, updated)

          const shaToReport = parsed.headSha ?? existing.headSha
          if (
            deps.verifier?.publishCommitStatus !== undefined &&
            shaToReport !== null &&
            shaToReport.length > 0
          ) {
            yield* deps.verifier
              .publishCommitStatus({
                ...(existing.accountId !== undefined ? { accountId: existing.accountId } : {}),
                repoSlug: existing.repoSlug,
                sha: shaToReport,
                state: passed ? "success" : "failure",
                context: "openagents/independent-verifier",
                description:
                  parsed.checksSummary ??
                  (passed
                    ? `Independent Verifier passed PR #${existing.prNumber}`
                    : `Independent Verifier failed PR #${existing.prNumber}`)
              })
              .pipe(Effect.ignore)
          }

          return updated
        }),

      listVerifierRuns: (projectId) =>
        Effect.sync(() => {
          const all = Array.from(verifierRuns.values())
          if (projectId === undefined) return all
          return all.filter((run) => run.projectId === projectId)
        }),

      processMergeQueue: (input) =>
        Effect.gen(function* () {
          if (deps.mergeQueue === undefined) {
            return yield* Effect.fail(
              new AutonomousOrchestratorError("Merge queue dependency is not configured.", 500)
            )
          }

          const hydratedCandidates = input.candidates.map((c) => {
            if (c.rebaseAttempts !== undefined) return c
            const tracked = rebaseAttemptsByPr.get(c.prId)
            return tracked !== undefined && tracked > 0 ? { ...c, rebaseAttempts: tracked } : c
          })

          const currentLock = activeMergeByProject.get(input.projectId) ?? null
          const effectiveActiveId =
            input.activeMergePrId !== undefined ? input.activeMergePrId : currentLock

          const previewPlan = planSerializedMergeQueue(hydratedCandidates, effectiveActiveId)
          const acquiredPrId =
            effectiveActiveId === null && previewPlan.nextToMerge !== null
              ? previewPlan.nextToMerge.prId
              : null

          if (acquiredPrId !== null) {
            activeMergeByProject.set(input.projectId, acquiredPrId)
          }

          const result = yield* processMergeQueue(deps.mergeQueue, {
            ...input,
            candidates: hydratedCandidates,
            activeMergePrId: effectiveActiveId
          }).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                if (
                  acquiredPrId !== null &&
                  activeMergeByProject.get(input.projectId) === acquiredPrId
                ) {
                  activeMergeByProject.delete(input.projectId)
                }
              })
            )
          )

          if (
            (result.status === "rebase_failed" || result.status === "rebase_conflict_escalated") &&
            result.plan?.nextToMerge !== null &&
            result.plan?.nextToMerge !== undefined &&
            result.nextRebaseAttempts !== undefined
          ) {
            rebaseAttemptsByPr.set(result.plan.nextToMerge.prId, result.nextRebaseAttempts)
          } else if (result.status === "merged" && result.mergedPr !== null) {
            rebaseAttemptsByPr.delete(result.mergedPr.prId)
          }

          return result
        }),

      verifyPostDeployHealth: verifyPostDeployHealthImpl,

      runPostDeploySmokeGate: (input) =>
        Effect.gen(function* () {
          const report = yield* verifyPostDeployHealthImpl({
            ...input,
            projectId: input.projectId
          })
          if (report.healthy) {
            return {
              report,
              escalatedToUser: false,
              projectPaused: false,
              rollbackAction: null
            }
          }

          const rollbackAction = buildRollbackAction({
            repoSlug: input.repoSlug,
            prNumber: input.prNumber,
            mergeSha: input.mergeSha
          })

          let projectPaused = false
          const pauseFn =
            deps.postDeploy?.pauseProject ??
            deps.mergeQueue?.pauseProject ??
            deps.verifier?.pauseProject
          if (report.shouldPauseProject && pauseFn !== undefined) {
            yield* pauseFn({
              accountId: input.accountId,
              projectId: input.projectId,
              reason: `${report.summary} ${rollbackAction}`
            }).pipe(Effect.ignore)
            projectPaused = true
          }

          let escalatedToUser = false
          if (deps.postDeploy?.escalateUnhealthyDeploy !== undefined) {
            yield* deps.postDeploy
              .escalateUnhealthyDeploy({
                accountId: input.accountId,
                projectId: input.projectId,
                conversationId: input.conversationId ?? null,
                ...(input.prNumber !== undefined ? { prNumber: input.prNumber } : {}),
                ...(input.repoSlug !== undefined ? { repoSlug: input.repoSlug } : {}),
                ...(input.mergeSha !== undefined ? { mergeSha: input.mergeSha } : {}),
                report,
                rollbackAction
              })
              .pipe(Effect.ignore)
            escalatedToUser = true
          } else if (
            deps.mergeQueue?.escalateToUser !== undefined &&
            input.conversationId &&
            input.conversationId.trim().length > 0
          ) {
            yield* deps.mergeQueue
              .escalateToUser({
                accountId: input.accountId,
                projectId: input.projectId,
                conversationId: input.conversationId,
                prId: `post-deploy-${input.prNumber ?? "smoke"}`,
                prNumber: input.prNumber ?? 0,
                repoSlug: input.repoSlug ?? "",
                branchName: "main",
                attempts: report.consecutiveFailures,
                limit: input.pauseThreshold ?? DEFAULT_CONSECUTIVE_BREAKS_PAUSE_THRESHOLD,
                triageState: "waiting_on_user",
                triageSummary: `Post-deploy health check failed (${report.consecutiveFailures} consecutive) — waiting on user`,
                blockedQuestion: `${report.summary}\n${rollbackAction}`
              })
              .pipe(Effect.ignore)
            escalatedToUser = true
          }

          return {
            report,
            escalatedToUser,
            projectPaused,
            rollbackAction
          }
        }),

      getActiveMergePrId: (projectId) =>
        Effect.sync(() => activeMergeByProject.get(projectId) ?? null),

      getPostDeployConsecutiveFailures: (projectId) =>
        Effect.sync(() => postDeployFailuresByProject.get(projectId) ?? 0)
    })
  }

  /**
   * Builds a production `AutonomousOrchestrator` backed by real control-plane
   * services (`ProjectWorkspaceStore`, `TeamProjectStore`, `SessionEventStore`,
   * `SessionHub`, and `GitHubPrService`).
   */
  static readonly makeLive = (liveDeps: AutonomousOrchestratorLiveDeps): AutonomousOrchestratorApi => {
    const { workspaceStore, teamProjectStore, eventStore, hub, gitHubPrService } = liveDeps

    const postRollup = (params: {
      readonly accountId: string
      readonly projectId: string
      readonly dedupKey: string
      readonly markdown: string
    }) =>
      Effect.gen(function* () {
        const ws = yield* workspaceStore
          .getWorkspace(params.accountId, params.projectId)
          .pipe(Effect.orElseSucceed(() => null))
        const coordId =
          ws?.coordinatorConversationId ||
          ws?.project.coordinatorConversationId ||
          `coord_${params.projectId}`
        yield* postCoordinatorRollup(
          { eventStore },
          {
            accountId: params.accountId,
            projectId: params.projectId,
            teamId: ws?.project.teamId ?? null,
            coordinatorConversationId: coordId,
            dedupKey: params.dedupKey,
            markdown: params.markdown
          }
        ).pipe(Effect.ignore)
      })

    const pauseProjectLive = (params: {
      readonly accountId: string
      readonly projectId: string
      readonly reason: string
    }) =>
      Effect.gen(function* () {
        yield* teamProjectStore
          .patchProject(params.accountId, params.projectId, { paused: true })
          .pipe(Effect.ignore)
        yield* postRollup({
          accountId: params.accountId,
          projectId: params.projectId,
          dedupKey: `orchestrator:pause:${params.projectId}:${params.reason.slice(0, 64)}`,
          markdown: `Project paused automatically — ${params.reason}`
        })
      })

    return AutonomousOrchestrator.make({
      fetchImpl: liveDeps.fetchImpl,
      now: liveDeps.now,
      verifier: {
        spawnVerifierThread: (params) =>
          Effect.gen(function* () {
            const spawned = yield* workspaceStore.spawnThread(params.accountId, params.projectId, {
              title: params.title,
              branchName: params.branchName,
              executionTarget: params.executionTarget ?? "cloud",
              desktopHostId: params.desktopHostId,
              triageState: "working",
              triageSummary: `Independent Verifier running for PR #${params.prNumber}`,
              threadModel: params.model,
              threadEffort: params.effort ?? "medium"
            })
            yield* eventStore
              .ensureConversation(params.accountId, spawned.conversationId, {
                title: spawned.title,
                sourceDevice: "web",
                projectId: params.projectId
              })
              .pipe(Effect.ignore)
            yield* hub
              .startTurn(
                spawned.conversationId,
                {
                  task: params.prompt,
                  projectId: params.projectId,
                  branchName: params.branchName,
                  ...(params.model ? { model: params.model } : {}),
                  ...(params.effort ? { effort: params.effort } : {})
                },
                { accountId: params.accountId, accountKind: "person" }
              )
              .pipe(
                Effect.catch(() =>
                  eventStore
                    .appendEvent(params.accountId, {
                      conversation: spawned.conversationId,
                      turn: makeTurnId(),
                      event: { kind: "user_message", text: params.prompt },
                      compute: "sandbox",
                      model: params.model ?? "",
                      costMsat: 0,
                      sourceDevice: "control_plane",
                      workspace: ""
                    })
                    .pipe(Effect.ignore)
                )
              )
            yield* postRollup({
              accountId: params.accountId,
              projectId: params.projectId,
              dedupKey: `orchestrator:verifier:${params.repoSlug}#${params.prNumber}:${params.headSha ?? "latest"}`,
              markdown: `Independent Verifier spawned for **${params.repoSlug} #${params.prNumber}** (\`${params.branchName}\`).`
            })
            return { conversationId: spawned.conversationId }
          }),
        pauseProject: pauseProjectLive,
        publishCommitStatus: (params) =>
          Effect.gen(function* () {
            if (!gitHubPrService || !params.accountId) return
            const token = yield* gitHubPrService.resolveToken(params.accountId)
            if (!token) return
            yield* gitHubPrService
              .publishCommitStatus(token, {
                repoSlug: params.repoSlug,
                sha: params.sha,
                state: params.state,
                context: params.context,
                description: params.description
              })
              .pipe(Effect.ignore)
          })
      },
      mergeQueue: {
        checkPathPolicy: (pr) =>
          Effect.gen(function* () {
            if (!gitHubPrService) {
              return { allowed: true, violations: [] }
            }
            const proj = yield* teamProjectStore
              .getProject(pr.accountId, pr.projectId)
              .pipe(Effect.orElseSucceed(() => null))
            const policy = extractProjectPathPolicy(proj)
            if (!hasActivePathScopePolicy(policy)) {
              return { allowed: true, violations: [] }
            }
            const token = yield* gitHubPrService.resolveToken(pr.accountId)
            if (!token) {
              return {
                allowed: false,
                violations: [],
                reason: "GitHub token unavailable to verify project path-scope policy."
              }
            }
            const report = yield* gitHubPrService
              .checkPullRequestPathPolicy(token, {
                repoSlug: pr.repoSlug,
                prNumber: pr.prNumber,
                ...policy
              })
              .pipe(Effect.result)
            if (report._tag === "Failure") {
              return {
                allowed: false,
                violations: [],
                reason: `Path-scope policy check failed: ${report.failure.message}`
              }
            }
            return {
              allowed: report.success.ok,
              violations: report.success.violations.map((v) =>
                v.matchedGlob
                  ? `${v.file} (${v.reason}: ${v.matchedGlob})`
                  : `${v.file} (${v.reason})`
              ),
              reason: report.success.summary
            }
          }),
        rebasePullRequest: (pr) =>
          Effect.gen(function* () {
            if (!gitHubPrService) {
              return { ok: false, error: "github_pr_service_unavailable" }
            }
            const token = yield* gitHubPrService.resolveToken(pr.accountId)
            if (!token) {
              return { ok: false, error: "github_token_unavailable" }
            }
            const syncedRes = yield* gitHubPrService
              .syncPullRequest(token, {
                repoSlug: pr.repoSlug,
                prNumber: pr.prNumber
              })
              .pipe(Effect.result)
            if (syncedRes._tag === "Failure") {
              const isConflict = syncedRes.failure.code === "conflict"
              return {
                ok: false,
                conflict: isConflict,
                error: syncedRes.failure.message
              }
            }
            const synced = syncedRes.success
            if (synced.mergeable === false || synced.mergeableState === "dirty") {
              return {
                ok: false,
                conflict: true,
                error: `PR #${pr.prNumber} has merge conflicts with ${synced.baseBranch}`
              }
            }
            if (synced.mergeableState === "behind" && gitHubPrService.updatePullRequestBranch) {
              const updatedRes = yield* gitHubPrService
                .updatePullRequestBranch(token, {
                  repoSlug: pr.repoSlug,
                  prNumber: pr.prNumber,
                  ...(synced.headSha ? { expectedHeadSha: synced.headSha } : {})
                })
                .pipe(Effect.result)
              if (updatedRes._tag === "Failure") {
                const isConflict =
                  updatedRes.failure.code === "conflict" || updatedRes.failure.status === 422
                return {
                  ok: false,
                  conflict: isConflict,
                  error: updatedRes.failure.message
                }
              }
            }
            return { ok: true, rebasedSha: synced.headSha || null }
          }),
        mergePullRequest: (pr) =>
          Effect.gen(function* () {
            if (!gitHubPrService) {
              return { merged: false, error: "github_pr_service_unavailable" }
            }
            const token = yield* gitHubPrService.resolveToken(pr.accountId)
            if (!token) {
              return { merged: false, error: "github_token_unavailable" }
            }
            const proj = yield* teamProjectStore
              .getProject(pr.accountId, pr.projectId)
              .pipe(Effect.orElseSucceed(() => null))
            const mergeArgs = {
              repoSlug: pr.repoSlug,
              prNumber: pr.prNumber,
              ...extractProjectPathPolicy(proj)
            }
            const latestTurn = pr.conversationId
              ? yield* eventStore
                  .getLatestTurn(pr.accountId, pr.conversationId)
                  .pipe(Effect.orElseSucceed(() => null))
              : null
            const mergeRes = yield* (latestTurn
              ? executeWithSideEffectOutbox(eventStore, {
                  ctx: {
                    accountId: pr.accountId,
                    conversationId: pr.conversationId,
                    turnId: latestTurn.id,
                    sourceDevice: "control_plane"
                  },
                  target: "github",
                  toolName: "github.merge_pull_request",
                  args: mergeArgs,
                  summary: `Merge queue PR ${pr.repoSlug}#${pr.prNumber}`,
                  execute: (idempotencyKey) =>
                    gitHubPrService.mergePullRequest(token, { ...mergeArgs, idempotencyKey }),
                  extractReceipt: (m) => ({
                    status: "committed",
                    externalId: `${pr.repoSlug}#${pr.prNumber}`,
                    ...(m.sha ? { commitSha: m.sha } : {}),
                    httpStatus: 200
                  })
                })
              : gitHubPrService.mergePullRequest(token, mergeArgs)
            ).pipe(Effect.result)

            if (mergeRes._tag === "Failure") {
              return { merged: false, error: mergeRes.failure.message }
            }
            if (mergeRes.success.merged) {
              yield* workspaceStore
                .updatePullRequest(pr.accountId, pr.projectId, pr.prId, { status: "merged" })
                .pipe(Effect.ignore)
            }
            return {
              merged: mergeRes.success.merged,
              sha: mergeRes.success.sha
            }
          }),
        notifySiblingToRebase: (notification) =>
          Effect.gen(function* () {
            if (notification.conversationId.trim().length === 0) return
            yield* workspaceStore
              .updateThreadState(
                notification.accountId,
                notification.projectId,
                notification.conversationId,
                {
                  triageState: "working",
                  triageSummary: `Rebasing onto updated main after PR #${notification.mergedPrNumber}`,
                  unread: false
                }
              )
              .pipe(Effect.ignore)
            yield* hub
              .startTurn(
                notification.conversationId,
                {
                  task: notification.prompt,
                  projectId: notification.projectId,
                  branchName: notification.branchName
                },
                { accountId: notification.accountId, accountKind: "person" }
              )
              .pipe(Effect.ignore)
          }),
        escalateToUser: (escalation) =>
          Effect.gen(function* () {
            if (escalation.conversationId.trim().length > 0) {
              yield* workspaceStore
                .updateThreadState(
                  escalation.accountId,
                  escalation.projectId,
                  escalation.conversationId,
                  {
                    triageState: "waiting_on_user",
                    triageSummary: escalation.triageSummary,
                    blockedQuestion: escalation.blockedQuestion,
                    unread: true
                  }
                )
                .pipe(Effect.ignore)
            }
            yield* postRollup({
              accountId: escalation.accountId,
              projectId: escalation.projectId,
              dedupKey: `orchestrator:escalate:${escalation.prId}:${escalation.attempts}`,
              markdown: `Waiting on you — **${escalation.repoSlug} #${escalation.prNumber}**: ${escalation.triageSummary}`
            })
          }),
        pauseProject: pauseProjectLive,
        onCoordinatorRollup: (params) =>
          postRollup({
            accountId: params.accountId,
            projectId: params.projectId,
            dedupKey: `orchestrator:merge:${params.projectId}:${params.prNumber ?? "none"}:${params.summary.slice(0, 64)}`,
            markdown: params.summary
          })
      },
      postDeploy: {
        pauseProject: pauseProjectLive,
        escalateUnhealthyDeploy: (params) =>
          Effect.gen(function* () {
            const failedPaths = params.report.checks
              .filter((c) => !c.ok)
              .map((c) => `${c.path} (${c.error ?? (c.status !== null ? `HTTP ${c.status}` : "error")})`)
              .join(", ")
            const triageSummary = params.report.shouldPauseProject
              ? `Post-deploy smoke check failed (${params.report.consecutiveFailures} consecutive) — project paused, rollback needed`
              : `Post-deploy smoke check failed (${failedPaths || "unhealthy"}) — waiting on user`
            const blockedQuestion = `${params.report.summary}\n${params.rollbackAction}`

            if (params.conversationId && params.conversationId.trim().length > 0) {
              yield* workspaceStore
                .updateThreadState(params.accountId, params.projectId, params.conversationId, {
                  triageState: "waiting_on_user",
                  triageSummary,
                  blockedQuestion,
                  unread: true
                })
                .pipe(Effect.ignore)
            }
            yield* postRollup({
              accountId: params.accountId,
              projectId: params.projectId,
              dedupKey: `orchestrator:post_deploy:${params.projectId}:${params.prNumber ?? 0}:${params.report.consecutiveFailures}`,
              markdown: `Post-deploy smoke gate FAILED — ${params.report.summary} ${params.rollbackAction}`
            })
          })
      }
    })
  }

  static readonly layer = (
    deps: AutonomousOrchestratorDeps
  ): Layer.Layer<AutonomousOrchestrator> =>
    Layer.succeed(AutonomousOrchestrator, AutonomousOrchestrator.make(deps))

  static readonly layerLive = Layer.effect(
    AutonomousOrchestrator,
    Effect.gen(function* () {
      const workspaceStore = yield* ProjectWorkspaceStore
      const teamProjectStore = yield* TeamProjectStore
      const eventStore = yield* SessionEventStore
      const hub = yield* SessionHub
      const gitHubPrServiceOpt = yield* Effect.serviceOption(GitHubPrService)
      return AutonomousOrchestrator.makeLive({
        workspaceStore,
        teamProjectStore,
        eventStore,
        hub,
        ...(gitHubPrServiceOpt._tag === "Some"
          ? { gitHubPrService: gitHubPrServiceOpt.value }
          : {})
      })
    })
  )
}
