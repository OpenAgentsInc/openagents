import { createHmac, timingSafeEqual } from "node:crypto"
import { Db } from "@openagentsinc/server-core/server"
import { Data, Context, Effect, Layer } from "effect"
import {
  DEFAULT_MAX_FIX_ITERATIONS_PER_PR,
  evaluateFixIterationBudget
} from "@openagentsinc/shared/autonomous-policy.ts"
import type {
  PatchPullRequestRequest,
  ProjectPullRequest,
  PullRequestStatus,
  ThreadTriageState
} from "@openagentsinc/shared/teams-projects.ts"
import {
  createLazyMemoryEffuseDeps,
  type LegacyRpcClientLike,
  type LegacyRpcConfigLike,
  type LegacyRpcErrorLike,
  makeStructuralHttpRpcClient,
  makeWebhookStateRepo,
  resolveEffuseDbFromEnvOrContext
} from "./domains/d7-d8-agents-vaults-ops/index.ts"
import { parseGitHubRepoSlug } from "./GitHubPrService.ts"

export const DEFAULT_DELIVERY_DEDUPE_CAPACITY = 512
export const DEFAULT_FIX_ITERATION_TRACKER_CAPACITY = 1024
export const MIN_WEBHOOK_DELIVERY_TTL_MS = 1_000
export const DEFAULT_WEBHOOK_DELIVERY_TTL_MS = 7 * 24 * 60 * 60 * 1000
export const MAX_WEBHOOK_DELIVERY_TTL_MS = 90 * 24 * 60 * 60 * 1000
export const MAX_REVIEW_COMMENT_DIFF_HUNK_CHARS = 600
const MAX_CHECK_SUMMARY_PROMPT_CHARS = 800
const MAX_REVIEW_BODY_PROMPT_CHARS = 2000

const SHA256_SIGNATURE_HEADER_RE = /^sha256=([0-9a-fA-F]{64})$/

const FAILURE_CONCLUSIONS = new Set([
  "failure",
  "timed_out",
  "action_required",
  "startup_failure"
])

const SUCCESS_CONCLUSIONS = new Set(["success", "neutral", "skipped"])

const HANDLED_PR_LIFECYCLE_ACTIONS = new Set([
  "opened",
  "reopened",
  "closed",
  "synchronize",
  "edited",
  "ready_for_review",
  "converted_to_draft"
])

export type GitHubReviewState =
  | "approved"
  | "changes_requested"
  | "commented"
  | "dismissed"

export type GitHubCommitStatusState = "pending" | "success" | "failure" | "error"

export interface CommitStatusWebhookEvent {
  readonly kind: "commit_status"
  readonly repoSlug: string
  readonly sha: string
  readonly state: GitHubCommitStatusState
  readonly context: string
  readonly description: string | null
  readonly targetUrl: string | null
  readonly branches: ReadonlyArray<string>
}

export interface CheckSuiteCompletedWebhookEvent {
  readonly kind: "check_suite_completed"
  readonly repoSlug: string
  readonly branchName: string
  readonly headSha: string
  readonly prNumbers: ReadonlyArray<number>
  readonly conclusion: string
  readonly suiteUrl: string | null
}

export interface CheckRunCompletedWebhookEvent {
  readonly kind: "check_run_completed"
  readonly repoSlug: string
  readonly branchName: string
  readonly headSha: string
  readonly prNumbers: ReadonlyArray<number>
  readonly checkName: string
  readonly conclusion: string
  readonly htmlUrl: string | null
  readonly summary: string | null
}

export interface PullRequestReviewWebhookEvent {
  readonly kind: "pull_request_review"
  readonly repoSlug: string
  readonly prNumber: number
  readonly branchName: string
  readonly state: GitHubReviewState
  readonly reviewerLogin: string
  readonly body: string
  readonly htmlUrl: string | null
  readonly isBot: boolean
}

export interface PullRequestReviewCommentWebhookEvent {
  readonly kind: "pull_request_review_comment"
  readonly repoSlug: string
  readonly prNumber: number
  readonly branchName: string
  readonly reviewerLogin: string
  readonly body: string
  readonly path: string | null
  readonly line: number | null
  readonly diffHunk: string | null
  readonly htmlUrl: string | null
  readonly isBot: boolean
}

export interface PullRequestLifecycleWebhookEvent {
  readonly kind: "pull_request_lifecycle"
  readonly repoSlug: string
  readonly prNumber: number
  readonly branchName: string
  readonly headSha?: string | null | undefined
  readonly action: string
  readonly title: string
  readonly url: string
  readonly status: PullRequestStatus
  readonly additions: number
  readonly deletions: number
  readonly merged: boolean
  readonly draft: boolean
}

export interface PingWebhookEvent {
  readonly kind: "ping"
  readonly zen: string
}

export interface IgnoredWebhookEvent {
  readonly kind: "ignored"
  readonly eventName: string
  readonly reason: string
}

export type ParsedGitHubWebhookEvent =
  | CommitStatusWebhookEvent
  | CheckSuiteCompletedWebhookEvent
  | CheckRunCompletedWebhookEvent
  | PullRequestReviewWebhookEvent
  | PullRequestReviewCommentWebhookEvent
  | PullRequestLifecycleWebhookEvent
  | PingWebhookEvent
  | IgnoredWebhookEvent

export type GitHubWebhookRollupKind = "pr_merged" | "ci_failed" | "review_requested"

export interface TrackedPullRequestMatch {
  readonly pr: ProjectPullRequest
  readonly ownerAccountId: string
}

export interface FindTrackedPullRequestsQuery {
  readonly repoSlug: string
  readonly prNumber?: number | undefined
  readonly branchName?: string | undefined
}

export interface DispatchThreadTurnParams {
  readonly accountId: string
  readonly projectId: string
  readonly conversationId: string
  readonly prompt: string
  readonly reason: string
}

export interface TryAutoMergePrParams {
  readonly accountId: string
  readonly projectId: string
  readonly pr: ProjectPullRequest
}

export interface TryAutoMergePrResult {
  readonly merged: boolean
  readonly error?: string | undefined
}

export interface CoordinatorRollupParams {
  readonly accountId: string
  readonly projectId: string
  readonly kind: GitHubWebhookRollupKind
  readonly summary: string
  readonly conversationId: string
  readonly prNumber: number
  readonly repoSlug: string
}

export interface UpdateThreadTriageParams {
  readonly accountId: string
  readonly projectId: string
  readonly conversationId: string
  readonly triageState: ThreadTriageState
  readonly triageSummary: string
  readonly blockedQuestion: string | null
}

export interface ResolveMaxFixIterationsParams {
  readonly accountId: string
  readonly projectId: string
  readonly pr: ProjectPullRequest
}

export interface SpawnWebhookVerifierParams {
  readonly accountId: string
  readonly projectId: string
  readonly pr: ProjectPullRequest
  readonly headSha: string | null
  readonly trigger: "pr_opened" | "pr_ready_for_review" | "pr_synchronized"
}

export interface SpawnWebhookVerifierResult {
  readonly status: string
  readonly runId?: string | null | undefined
  readonly verifierConversationId?: string | null | undefined
}

export interface ProcessWebhookMergeQueueParams {
  readonly accountId: string
  readonly projectId: string
  readonly triggerPr: ProjectPullRequest
}

export interface ProcessWebhookMergeQueueResult {
  readonly status: string
  readonly merged: boolean
  readonly mergedPrId?: string | null | undefined
  readonly mergedPrNumber?: number | null | undefined
  readonly mergeSha?: string | null | undefined
  readonly notifiedSiblingCount?: number | undefined
  readonly escalatedCount?: number | undefined
  readonly error?: string | undefined
}

export interface VerifyPostDeployAfterMergeParams {
  readonly accountId: string
  readonly projectId: string
  readonly pr: ProjectPullRequest
  readonly mergeSha: string | null
}

export interface VerifyPostDeployAfterMergeResult {
  readonly healthy: boolean
  readonly consecutiveFailures: number
  readonly shouldPauseProject: boolean
  readonly escalatedToUser: boolean
  readonly projectPaused: boolean
  readonly summary: string
}

export interface GitHubWebhookDeps {
  readonly findTrackedPullRequests: (
    query: FindTrackedPullRequestsQuery
  ) => Effect.Effect<ReadonlyArray<TrackedPullRequestMatch>>
  readonly updatePullRequest: (
    accountId: string,
    projectId: string,
    prId: string,
    patch: PatchPullRequestRequest
  ) => Effect.Effect<ProjectPullRequest | null>
  readonly dispatchThreadTurn: (params: DispatchThreadTurnParams) => Effect.Effect<void>
  readonly tryAutoMergePr: (
    params: TryAutoMergePrParams
  ) => Effect.Effect<TryAutoMergePrResult>
  readonly spawnIndependentVerifier?:
    | ((params: SpawnWebhookVerifierParams) => Effect.Effect<SpawnWebhookVerifierResult>)
    | undefined
  readonly processMergeQueue?:
    | ((params: ProcessWebhookMergeQueueParams) => Effect.Effect<ProcessWebhookMergeQueueResult>)
    | undefined
  readonly verifyPostDeployHealth?:
    | ((params: VerifyPostDeployAfterMergeParams) => Effect.Effect<VerifyPostDeployAfterMergeResult | null>)
    | undefined
  readonly onCoordinatorRollup?:
    | ((params: CoordinatorRollupParams) => Effect.Effect<void>)
    | undefined
  readonly updateThreadState?:
    | ((params: UpdateThreadTriageParams) => Effect.Effect<void>)
    | undefined
  readonly onPrMergedAutoSettle?:
    | ((params: {
        readonly accountId: string
        readonly projectId: string
        readonly conversationId?: string | undefined
        readonly branchName?: string | undefined
        readonly prNumber: number
        readonly repoSlug: string
      }) => Effect.Effect<void>)
    | undefined
  readonly maxFixIterationsPerPr?: number | undefined
  readonly resolveMaxFixIterationsPerPr?:
    | ((params: ResolveMaxFixIterationsParams) => Effect.Effect<number | undefined>)
    | undefined
  readonly deduplicator?: WebhookDeliveryDeduplicator | undefined
  readonly fixIterationTracker?: PrFixIterationTracker | undefined
  readonly stateStore?: GitHubWebhookStateStoreApi | undefined
}

export type GitHubWebhookAction =
  | {
      readonly kind: "duplicate_delivery"
      readonly deliveryId: string
    }
  | {
      readonly kind: "ping"
      readonly zen: string
    }
  | {
      readonly kind: "ignored"
      readonly eventName: string
      readonly reason: string
    }
  | {
      readonly kind: "no_matching_pr"
      readonly repoSlug: string
      readonly prNumber: number | null
      readonly branchName: string | null
    }
  | {
      readonly kind: "pr_updated"
      readonly projectId: string
      readonly prId: string
      readonly prNumber: number
      readonly patch: PatchPullRequestRequest
    }
  | {
      readonly kind: "turn_dispatched"
      readonly projectId: string
      readonly prId: string
      readonly prNumber: number
      readonly conversationId: string
      readonly reason: string
    }
  | {
      readonly kind: "circuit_breaker_escalated"
      readonly projectId: string
      readonly prId: string
      readonly prNumber: number
      readonly conversationId: string
      readonly repoSlug: string
      readonly attempts: number
      readonly limit: number
      readonly reason: string
      readonly triageState: "waiting_on_user"
      readonly blockedQuestion: string
    }
  | {
      readonly kind: "auto_merge_attempted"
      readonly projectId: string
      readonly prId: string
      readonly prNumber: number
      readonly merged: boolean
      readonly error: string | null
    }
  | {
      readonly kind: "coordinator_rollup"
      readonly projectId: string
      readonly prNumber: number
      readonly conversationId: string
      readonly rollupKind: GitHubWebhookRollupKind
      readonly summary: string
    }
  | {
      readonly kind: "verifier_spawned"
      readonly projectId: string
      readonly prId: string
      readonly prNumber: number
      readonly status: string
      readonly runId: string | null
      readonly verifierConversationId: string | null
      readonly trigger: "pr_opened" | "pr_ready_for_review" | "pr_synchronized"
    }
  | {
      readonly kind: "merge_queue_processed"
      readonly projectId: string
      readonly prId: string
      readonly prNumber: number
      readonly status: string
      readonly merged: boolean
      readonly mergeSha: string | null
      readonly notifiedSiblingCount: number
      readonly escalatedCount: number
      readonly error: string | null
    }
  | {
      readonly kind: "post_deploy_health_checked"
      readonly projectId: string
      readonly prId: string
      readonly prNumber: number
      readonly healthy: boolean
      readonly consecutiveFailures: number
      readonly shouldPauseProject: boolean
      readonly escalatedToUser: boolean
      readonly projectPaused: boolean
      readonly summary: string
    }

export interface ProcessGitHubWebhookOptions {
  readonly deliveryId?: string | null | undefined
  readonly deduplicator?: WebhookDeliveryDeduplicator | undefined
  readonly maxFixIterationsPerPr?: number | undefined
  readonly fixIterationTracker?: PrFixIterationTracker | undefined
  readonly stateStore?: GitHubWebhookStateStoreApi | undefined
}

export interface GitHubWebhookProcessResult {
  readonly ok: true
  readonly duplicate: boolean
  readonly deliveryId: string | null
  readonly eventKind: ParsedGitHubWebhookEvent["kind"]
  readonly matchedPrCount: number
  readonly actions: ReadonlyArray<GitHubWebhookAction>
}

export interface VerifyGitHubWebhookSignatureOptions {
  readonly rawBody: string | Uint8Array
  readonly signature256Header: string | null | undefined
  readonly secret: string
}

export {
  makePrFixIterationTrackerLayer,
  makeWebhookDeliveryDeduplicatorLayer,
  PrFixIterationTrackerService,
  WebhookDeliveryDeduplicatorService,
  type PrFixIterationTrackerApi,
  type WebhookDeliveryDeduplicatorApi
} from "./GitHubWebhookStateEffects.ts"
export class WebhookDeliveryDeduplicator {
  private readonly maxEntries: number
  private readonly seen = new Set<string>()
  constructor(maxEntries = DEFAULT_DELIVERY_DEDUPE_CAPACITY) {
    this.maxEntries = Math.max(1, Math.floor(maxEntries))
  }
  get size(): number { return this.seen.size }
  has(deliveryId: string): boolean {
    const key = deliveryId.trim()
    if (key.length === 0 || !this.seen.has(key)) return false
    this.seen.delete(key)
    this.seen.add(key)
    return true
  }
  recordIfNew(deliveryId: string): boolean {
    const key = deliveryId.trim()
    if (key.length === 0) return false
    if (this.seen.has(key)) {
      this.seen.delete(key); this.seen.add(key)
      return false
    }
    this.seen.add(key)
    while (this.seen.size > this.maxEntries) {
      const oldest = this.seen.values().next().value
      if (oldest === undefined) break
      this.seen.delete(oldest)
    }
    return true
  }
  clear(): void { this.seen.clear() }
}

const defaultDeliveryDeduplicator = new WebhookDeliveryDeduplicator(
  DEFAULT_DELIVERY_DEDUPE_CAPACITY
)

export const resetDefaultWebhookDeliveryDeduplicator = (): void => {
  defaultDeliveryDeduplicator.clear()
}

const normalizePrNumber = (prNumber: number): number =>
  typeof prNumber === "number" && Number.isFinite(prNumber) ? Math.floor(prNumber) : 0

const clampDeliveryTtlMs = (
  ttlMs: number | undefined,
  fallback = DEFAULT_WEBHOOK_DELIVERY_TTL_MS
): number => {
  if (typeof ttlMs !== "number" || !Number.isFinite(ttlMs) || ttlMs <= 0) {
    return fallback
  }
  return Math.min(
    MAX_WEBHOOK_DELIVERY_TTL_MS,
    Math.max(MIN_WEBHOOK_DELIVERY_TTL_MS, Math.floor(ttlMs))
  )
}

const normalizeOptionalDeliveryTtlMs = (ttlMs: number | undefined): number | undefined => {
  if (typeof ttlMs !== "number" || !Number.isFinite(ttlMs) || ttlMs <= 0) {
    return undefined
  }
  return Math.min(
    MAX_WEBHOOK_DELIVERY_TTL_MS,
    Math.max(MIN_WEBHOOK_DELIVERY_TTL_MS, Math.floor(ttlMs))
  )
}

const normalizeOptionalMaxIterations = (maxIterations: number | undefined): number | undefined =>
  typeof maxIterations === "number" && Number.isFinite(maxIterations) && maxIterations >= 0
    ? Math.floor(maxIterations)
    : undefined

const makeFixIterationKey = (repoSlug: string, prNumber: number): string =>
  `${repoSlug.trim().toLowerCase()}#${normalizePrNumber(prNumber)}`

/** Bounded LRU tracker recording consecutive automated fix dispatches per PR. */
export class PrFixIterationTracker {
  private readonly maxEntries: number
  private readonly counts = new Map<string, number>()
  constructor(maxEntries = DEFAULT_FIX_ITERATION_TRACKER_CAPACITY) {
    this.maxEntries = Math.max(1, Math.floor(maxEntries))
  }
  get size(): number { return this.counts.size }
  getCount(repoSlug: string, prNumber: number): number {
    const key = makeFixIterationKey(repoSlug, prNumber)
    const count = this.counts.get(key)
    if (count === undefined) return 0
    this.counts.delete(key); this.counts.set(key, count)
    return count
  }
  setCount(repoSlug: string, prNumber: number, nextCount: number): number {
    const key = makeFixIterationKey(repoSlug, prNumber)
    const normalized = Math.max(0, Math.floor(nextCount))
    this.counts.delete(key)
    if (normalized === 0) return 0
    this.counts.set(key, normalized)
    while (this.counts.size > this.maxEntries) {
      const oldest = this.counts.keys().next().value
      if (oldest === undefined) break
      this.counts.delete(oldest)
    }
    return normalized
  }
  reset(repoSlug: string, prNumber: number): void {
    this.counts.delete(makeFixIterationKey(repoSlug, prNumber))
  }
  clear(): void { this.counts.clear() }
}

const defaultPrFixIterationTracker = new PrFixIterationTracker(
  DEFAULT_FIX_ITERATION_TRACKER_CAPACITY
)

export const resetDefaultPrFixIterationTracker = (): void => {
  defaultPrFixIterationTracker.clear()
}

export class GitHubWebhookStateError extends Data.TaggedError("GitHubWebhookStateError")<{
  readonly status: number
  readonly message: string
}> {
  constructor(message: string, status = 503) {
    super({ message, status })
  }
}

export interface ClaimWebhookDeliveryOptions {
  readonly eventName?: string | undefined
  readonly ttlMs?: number | undefined
}

export interface ClaimWebhookDeliveryResult {
  readonly claimed: boolean
  readonly duplicate: boolean
  readonly deliveryId: string
  readonly receivedMs: number
  readonly expiresAtMs: number
}

export interface TryIncrementPrFixIterationParams {
  readonly repoSlug: string
  readonly prNumber: number
  readonly maxIterations?: number | undefined
  readonly projectId?: string | undefined
  readonly reason?: string | undefined
}

export interface TryIncrementPrFixIterationResult {
  readonly allowed: boolean
  readonly currentIterations: number
  readonly nextIteration: number
  readonly limit: number
}

export interface GitHubWebhookStateStoreApi {
  readonly mode: "effuse" | "convex" | "memory"
  readonly claimDelivery: (
    deliveryId: string,
    options?: ClaimWebhookDeliveryOptions | undefined
  ) => Effect.Effect<ClaimWebhookDeliveryResult, GitHubWebhookStateError>
  readonly hasDelivery: (
    deliveryId: string
  ) => Effect.Effect<boolean, GitHubWebhookStateError>
  readonly tryIncrementPrFixIteration: (
    params: TryIncrementPrFixIterationParams
  ) => Effect.Effect<TryIncrementPrFixIterationResult, GitHubWebhookStateError>
  readonly getPrFixIteration: (
    repoSlug: string,
    prNumber: number
  ) => Effect.Effect<number, GitHubWebhookStateError>
  readonly resetPrFixIteration: (
    repoSlug: string,
    prNumber: number
  ) => Effect.Effect<void, GitHubWebhookStateError>
}

export interface GitHubWebhookStateMemoryConfig {
  readonly maxDeliveryEntries?: number | undefined
  readonly maxFixIterationEntries?: number | undefined
  readonly deliveryTtlMs?: number | undefined
}

export interface GitHubWebhookStateEffuseConfig extends GitHubWebhookStateMemoryConfig {
  readonly db: Db["Service"]
  readonly modeOverride?: "effuse" | "memory" | undefined
}

export interface GitHubWebhookStateConvexConfig {
  readonly client: LegacyRpcClientLike
  readonly deliveryTtlMs?: number | undefined
}

const mapConvexWebhookStateError =
  (op: string) =>
  (err: LegacyRpcErrorLike): GitHubWebhookStateError =>
    new GitHubWebhookStateError(`Convex webhook state ${op} failed (${err.status ?? 503})`, 503)

const mapDbWebhookStateError =
  (op: string) =>
  (err: { readonly message: string }): GitHubWebhookStateError =>
    new GitHubWebhookStateError(`Effuse webhook state ${op} failed: ${err.message}`, 503)

/**
 * Durable control-plane store for GitHub webhook delivery deduplication and
 * per-PR CI auto-fix circuit-breaker counters backed by Effuse `Db`
 * (`webhook_deliveries` and `pr_fix_iterations`).
 */
export class GitHubWebhookStateStore extends Context.Service<
  GitHubWebhookStateStore,
  GitHubWebhookStateStoreApi
>()("openagents/GitHubWebhookStateStore") {
  static readonly makeEffuseDb = (
    config: GitHubWebhookStateEffuseConfig
  ): GitHubWebhookStateStoreApi => {
    const repo = makeWebhookStateRepo({ db: config.db })
    const defaultTtlMs = clampDeliveryTtlMs(config.deliveryTtlMs, DEFAULT_WEBHOOK_DELIVERY_TTL_MS)
    const maxDeliveries =
      config.maxDeliveryEntries !== undefined
        ? Math.max(1, Math.floor(config.maxDeliveryEntries))
        : undefined
    const maxFixEntries =
      config.maxFixIterationEntries !== undefined
        ? Math.max(1, Math.floor(config.maxFixIterationEntries))
        : undefined

    return GitHubWebhookStateStore.of({
      mode: config.modeOverride ?? "effuse",
      claimDelivery: (deliveryId, options) =>
        Effect.gen(function* () {
          const now = Date.now()
          const key = deliveryId.trim()
          if (key.length === 0) {
            return {
              claimed: false,
              duplicate: false,
              deliveryId: "",
              receivedMs: now,
              expiresAtMs: now
            }
          }
          const ttlMs = clampDeliveryTtlMs(options?.ttlMs, defaultTtlMs)
          return yield* repo.claimDelivery({
            deliveryId: key,
            ...(options?.eventName !== undefined ? { eventName: options.eventName } : {}),
            receivedMs: now,
            expiresAtMs: now + ttlMs,
            ...(maxDeliveries !== undefined ? { maxEntries: maxDeliveries } : {})
          })
        }).pipe(Effect.mapError(mapDbWebhookStateError("claimDelivery"))),
      hasDelivery: (deliveryId) => {
        const key = deliveryId.trim()
        if (key.length === 0) return Effect.succeed(false)
        return repo
          .hasDelivery(key, Date.now())
          .pipe(Effect.mapError(mapDbWebhookStateError("hasDelivery")))
      },
      tryIncrementPrFixIteration: (params) => {
        const normSlug = params.repoSlug.trim().toLowerCase()
        const normPrNumber = normalizePrNumber(params.prNumber)
        const budgetProbe = evaluateFixIterationBudget({
          currentIterations: 0,
          maxFixIterationsPerPr: params.maxIterations
        })
        if (budgetProbe.limit === 0) {
          return repo
            .getPrFixIteration(normSlug, normPrNumber)
            .pipe(
              Effect.map((currentIterations) => ({
                allowed: false,
                currentIterations,
                nextIteration: currentIterations,
                limit: 0
              })),
              Effect.mapError(mapDbWebhookStateError("tryIncrementPrFixIteration"))
            )
        }
        return repo
          .tryIncrementPrFixIteration({
            normalizedSlug: normSlug,
            prNumber: normPrNumber,
            limit: budgetProbe.limit,
            ...(params.projectId !== undefined ? { projectId: params.projectId } : {}),
            ...(params.reason !== undefined ? { reason: params.reason } : {}),
            nowMs: Date.now(),
            ...(maxFixEntries !== undefined ? { maxEntries: maxFixEntries } : {})
          })
          .pipe(Effect.mapError(mapDbWebhookStateError("tryIncrementPrFixIteration")))
      },
      getPrFixIteration: (repoSlug, prNumber) =>
        repo
          .getPrFixIteration(repoSlug.trim().toLowerCase(), normalizePrNumber(prNumber))
          .pipe(Effect.mapError(mapDbWebhookStateError("getPrFixIteration"))),
      resetPrFixIteration: (repoSlug, prNumber) =>
        repo
          .resetPrFixIteration(repoSlug.trim().toLowerCase(), normalizePrNumber(prNumber))
          .pipe(
            Effect.asVoid,
            Effect.mapError(mapDbWebhookStateError("resetPrFixIteration"))
          )
    })
  }

  static readonly layerEffuseDb = (
    config?: GitHubWebhookStateMemoryConfig | undefined
  ): Layer.Layer<GitHubWebhookStateStore, never, Db> =>
    Layer.effect(
      GitHubWebhookStateStore,
      Effect.map(Db, (db) => GitHubWebhookStateStore.makeEffuseDb({ db, ...config }))
    )

  static readonly makeMemory = (
    config?: GitHubWebhookStateMemoryConfig | undefined
  ): GitHubWebhookStateStoreApi =>
    GitHubWebhookStateStore.makeEffuseDb({
      db: createLazyMemoryEffuseDeps().db,
      modeOverride: "memory",
      maxDeliveryEntries: config?.maxDeliveryEntries ?? DEFAULT_DELIVERY_DEDUPE_CAPACITY,
      maxFixIterationEntries:
        config?.maxFixIterationEntries ?? DEFAULT_FIX_ITERATION_TRACKER_CAPACITY,
      ...(config?.deliveryTtlMs !== undefined ? { deliveryTtlMs: config.deliveryTtlMs } : {})
    })

  /** @deprecated Transitional RPC shim — use `GitHubWebhookStateStore.makeEffuseDb` */
  static readonly makeConvex = ({
    client,
    deliveryTtlMs
  }: GitHubWebhookStateConvexConfig): GitHubWebhookStateStoreApi => {
    const defaultTtlMs = normalizeOptionalDeliveryTtlMs(deliveryTtlMs)
    return GitHubWebhookStateStore.of({
      mode: "convex",
      claimDelivery: (deliveryId, options) => {
        const ttlMs = normalizeOptionalDeliveryTtlMs(options?.ttlMs) ?? defaultTtlMs
        return client
          .mutation<ClaimWebhookDeliveryResult>("webhookState:claimDeliveryInternal", {
            deliveryId,
            ...(options?.eventName !== undefined ? { eventName: options.eventName } : {}),
            ...(ttlMs !== undefined ? { ttlMs } : {})
          })
          .pipe(Effect.mapError(mapConvexWebhookStateError("claimDelivery")))
      },
      hasDelivery: (deliveryId) =>
        client
          .query<boolean>("webhookState:hasDeliveryInternal", { deliveryId })
          .pipe(Effect.mapError(mapConvexWebhookStateError("hasDelivery"))),
      tryIncrementPrFixIteration: (params) => {
        const maxIterations = normalizeOptionalMaxIterations(params.maxIterations)
        return client
          .mutation<TryIncrementPrFixIterationResult>(
            "webhookState:tryIncrementPrFixIterationInternal",
            {
              repoSlug: params.repoSlug,
              prNumber: normalizePrNumber(params.prNumber),
              ...(maxIterations !== undefined ? { maxIterations } : {}),
              ...(params.projectId !== undefined ? { projectId: params.projectId } : {}),
              ...(params.reason !== undefined ? { reason: params.reason } : {})
            }
          )
          .pipe(Effect.mapError(mapConvexWebhookStateError("tryIncrementPrFixIteration")))
      },
      getPrFixIteration: (repoSlug, prNumber) =>
        client
          .query<{ readonly iterations: number }>("webhookState:getPrFixIterationInternal", {
            repoSlug,
            prNumber: normalizePrNumber(prNumber)
          })
          .pipe(
            Effect.map((r) => r.iterations),
            Effect.mapError(mapConvexWebhookStateError("getPrFixIteration"))
          ),
      resetPrFixIteration: (repoSlug, prNumber) =>
        client
          .mutation("webhookState:resetPrFixIterationInternal", {
            repoSlug,
            prNumber: normalizePrNumber(prNumber)
          })
          .pipe(Effect.asVoid, Effect.mapError(mapConvexWebhookStateError("resetPrFixIteration")))
    })
  }

  static readonly layerMemory: Layer.Layer<GitHubWebhookStateStore> = Layer.sync(
    GitHubWebhookStateStore,
    () => GitHubWebhookStateStore.makeMemory()
  )

  /** @deprecated Transitional RPC shim — use `GitHubWebhookStateStore.layerEffuseDb` */
  static readonly layerConvex = (
    config: LegacyRpcConfigLike & { readonly deliveryTtlMs?: number | undefined }
  ): Layer.Layer<GitHubWebhookStateStore> =>
    Layer.sync(GitHubWebhookStateStore, () =>
      GitHubWebhookStateStore.makeConvex({
        client: makeStructuralHttpRpcClient(config),
        deliveryTtlMs: config.deliveryTtlMs
      })
    )

  static readonly layerFromEnv: Layer.Layer<GitHubWebhookStateStore> = Layer.effect(
    GitHubWebhookStateStore,
    Effect.gen(function* () {
      const resolved = yield* resolveEffuseDbFromEnvOrContext()
      return GitHubWebhookStateStore.makeEffuseDb({
        db: resolved.db,
        modeOverride: resolved.mode
      })
    })
  )
}

/**
 * Computes a GitHub `X-Hub-Signature-256` header value (`sha256=<64-hex>`).
 */
export const computeGitHubWebhookSignature = (
  rawBody: string | Uint8Array,
  secret: string
): string => `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`

/**
 * Verifies a GitHub webhook `X-Hub-Signature-256` header using HMAC-SHA256 and
 * constant-time comparison (`timingSafeEqual`).
 */
export const verifyGitHubWebhookSignature = (
  opts: VerifyGitHubWebhookSignatureOptions
): boolean => {
  if (typeof opts.secret !== "string" || opts.secret.trim().length === 0) {
    return false
  }
  if (typeof opts.signature256Header !== "string") {
    return false
  }
  const match = SHA256_SIGNATURE_HEADER_RE.exec(opts.signature256Header.trim())
  if (match === null) {
    return false
  }

  const providedHex = match[1]!
  const providedDigest = Buffer.from(providedHex, "hex")
  const expectedDigest = createHmac("sha256", opts.secret).update(opts.rawBody).digest()

  if (providedDigest.length !== expectedDigest.length) {
    return false
  }
  return timingSafeEqual(expectedDigest, providedDigest)
}

type JsonRecord = Record<string, unknown>

const asRecord = (value: unknown): JsonRecord | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonRecord)
    : null

const readString = (rec: JsonRecord | null, key: string): string => {
  if (rec === null) return ""
  const value = rec[key]
  return typeof value === "string" ? value.trim() : ""
}

const readNullableString = (rec: JsonRecord | null, key: string): string | null => {
  const value = readString(rec, key)
  return value.length > 0 ? value : null
}

const readPositiveInt = (rec: JsonRecord | null, key: string): number | null => {
  if (rec === null) return null
  const value = rec[key]
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    return null
  }
  return value
}

const readNonNegativeInt = (rec: JsonRecord | null, key: string): number => {
  if (rec === null) return 0
  const value = rec[key]
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return 0
  }
  return Math.floor(value)
}

export const isGitHubBotUser = (user: unknown): boolean => {
  const rec = asRecord(user)
  if (rec === null) return false
  const userType = readString(rec, "type").toLowerCase()
  if (userType === "bot") return true
  const login = readString(rec, "login").toLowerCase()
  return login.endsWith("[bot]")
}

const extractRepoSlugFromPayload = (root: JsonRecord): string | null => {
  const repo = asRecord(root["repository"])
  if (repo === null) return null

  const fullName = readString(repo, "full_name")
  if (fullName.length > 0) {
    const parsed = parseGitHubRepoSlug(fullName)
    if (parsed !== null) {
      return `${parsed.owner}/${parsed.repo}`
    }
  }

  const owner = readString(asRecord(repo["owner"]), "login")
  const name = readString(repo, "name")
  if (owner.length > 0 && name.length > 0) {
    const parsed = parseGitHubRepoSlug(`${owner}/${name}`)
    if (parsed !== null) {
      return `${parsed.owner}/${parsed.repo}`
    }
  }

  return null
}

const extractPrNumbers = (
  ...candidates: ReadonlyArray<unknown>
): ReadonlyArray<number> => {
  const seen = new Set<number>()
  const numbers: Array<number> = []
  for (const list of candidates) {
    if (!Array.isArray(list)) continue
    for (const item of list) {
      const rec = asRecord(item)
      const num = readPositiveInt(rec, "number")
      if (num !== null && !seen.has(num)) {
        seen.add(num)
        numbers.push(num)
      }
    }
  }
  return numbers
}

const extractFirstPrHeadBranch = (...candidates: ReadonlyArray<unknown>): string => {
  for (const list of candidates) {
    if (!Array.isArray(list)) continue
    for (const item of list) {
      const rec = asRecord(item)
      const ref = readString(asRecord(rec?.["head"]), "ref")
      if (ref.length > 0) return ref
    }
  }
  return ""
}

const truncateText = (text: string, maxChars: number): string => {
  const trimmed = text.trim()
  if (trimmed.length <= maxChars) return trimmed
  if (maxChars <= 1) return trimmed.slice(0, Math.max(0, maxChars))
  return `${trimmed.slice(0, maxChars - 1)}…`
}

/**
 * Defensively parses a raw GitHub webhook payload into a strongly typed
 * `ParsedGitHubWebhookEvent` discriminated union.
 */
export const parseGitHubWebhookPayload = (
  eventName: string,
  payload: unknown
): ParsedGitHubWebhookEvent => {
  const normalizedEvent = typeof eventName === "string" ? eventName.trim().toLowerCase() : ""
  if (normalizedEvent.length === 0) {
    return {
      kind: "ignored",
      eventName: "",
      reason: "Missing GitHub webhook event name"
    }
  }

  const root = asRecord(payload)
  if (root === null) {
    return {
      kind: "ignored",
      eventName: normalizedEvent,
      reason: "Invalid or non-object webhook payload"
    }
  }

  if (normalizedEvent === "ping") {
    return {
      kind: "ping",
      zen: readString(root, "zen")
    }
  }

  const repoSlug = extractRepoSlugFromPayload(root)
  if (repoSlug === null) {
    return {
      kind: "ignored",
      eventName: normalizedEvent,
      reason: "Missing or invalid repository.full_name"
    }
  }

  const action = readString(root, "action").toLowerCase()

  if (normalizedEvent === "status") {
    const rawState = readString(root, "state").toLowerCase()
    let state: GitHubCommitStatusState
    if (
      rawState === "pending" ||
      rawState === "success" ||
      rawState === "failure" ||
      rawState === "error"
    ) {
      state = rawState
    } else {
      return {
        kind: "ignored",
        eventName: normalizedEvent,
        reason: `Unhandled status state: ${rawState || "unknown"}`
      }
    }

    const sha = readString(root, "sha")
    const context = readString(root, "context") || "commit status"
    const description = readNullableString(root, "description")
    const targetUrl = readNullableString(root, "target_url")
    const seenBranches = new Set<string>()
    const branches: Array<string> = []
    if (Array.isArray(root["branches"])) {
      for (const item of root["branches"]) {
        const branchName =
          typeof item === "string"
            ? item.trim()
            : readString(asRecord(item), "name")
        if (branchName.length > 0 && !seenBranches.has(branchName)) {
          seenBranches.add(branchName)
          branches.push(branchName)
        }
      }
    }

    return {
      kind: "commit_status",
      repoSlug,
      sha,
      state,
      context,
      description,
      targetUrl,
      branches
    }
  }

  if (normalizedEvent === "check_suite") {
    if (action !== "completed") {
      return {
        kind: "ignored",
        eventName: normalizedEvent,
        reason: `Unhandled check_suite action: ${action || "unknown"}`
      }
    }
    const suite = asRecord(root["check_suite"])
    if (suite === null) {
      return {
        kind: "ignored",
        eventName: normalizedEvent,
        reason: "Missing check_suite object in payload"
      }
    }
    const prNumbers = extractPrNumbers(suite["pull_requests"])
    const branchName =
      readString(suite, "head_branch") ||
      extractFirstPrHeadBranch(suite["pull_requests"])
    const headSha = readString(suite, "head_sha")
    const conclusion = readString(suite, "conclusion").toLowerCase() || "unknown"
    const suiteUrl =
      readNullableString(suite, "html_url") ??
      readNullableString(suite, "details_url") ??
      readNullableString(suite, "url")

    return {
      kind: "check_suite_completed",
      repoSlug,
      branchName,
      headSha,
      prNumbers,
      conclusion,
      suiteUrl
    }
  }

  if (normalizedEvent === "check_run") {
    if (action !== "completed") {
      return {
        kind: "ignored",
        eventName: normalizedEvent,
        reason: `Unhandled check_run action: ${action || "unknown"}`
      }
    }
    const run = asRecord(root["check_run"])
    if (run === null) {
      return {
        kind: "ignored",
        eventName: normalizedEvent,
        reason: "Missing check_run object in payload"
      }
    }
    const suite = asRecord(run["check_suite"])
    const prNumbers = extractPrNumbers(run["pull_requests"], suite?.["pull_requests"])
    const branchName =
      readString(suite, "head_branch") ||
      extractFirstPrHeadBranch(run["pull_requests"], suite?.["pull_requests"])
    const headSha = readString(run, "head_sha") || readString(suite, "head_sha")
    const checkName = readString(run, "name") || "CI check"
    const conclusion = readString(run, "conclusion").toLowerCase() || "unknown"
    const htmlUrl =
      readNullableString(run, "html_url") ?? readNullableString(run, "details_url")
    const output = asRecord(run["output"])
    const summary =
      readNullableString(output, "summary") ??
      readNullableString(output, "title") ??
      readNullableString(output, "text")

    return {
      kind: "check_run_completed",
      repoSlug,
      branchName,
      headSha,
      prNumbers,
      checkName,
      conclusion,
      htmlUrl,
      summary
    }
  }

  if (normalizedEvent === "pull_request_review") {
    if (action !== "submitted" && action !== "dismissed") {
      return {
        kind: "ignored",
        eventName: normalizedEvent,
        reason: `Unhandled pull_request_review action: ${action || "unknown"}`
      }
    }
    const review = asRecord(root["review"])
    const pr = asRecord(root["pull_request"])
    const prNumber = readPositiveInt(pr, "number")
    if (review === null || pr === null || prNumber === null) {
      return {
        kind: "ignored",
        eventName: normalizedEvent,
        reason: "Missing review or pull_request.number in payload"
      }
    }

    const rawState =
      action === "dismissed" ? "dismissed" : readString(review, "state").toLowerCase()
    let state: GitHubReviewState
    if (
      rawState === "approved" ||
      rawState === "changes_requested" ||
      rawState === "commented" ||
      rawState === "dismissed"
    ) {
      state = rawState
    } else {
      return {
        kind: "ignored",
        eventName: normalizedEvent,
        reason: `Unhandled pull_request_review state: ${rawState || "unknown"}`
      }
    }

    const user = asRecord(review["user"]) ?? asRecord(root["sender"])
    const reviewerLogin = readString(user, "login") || "unknown"
    const isBot = isGitHubBotUser(user)
    const branchName = readString(asRecord(pr["head"]), "ref")
    const body = readString(review, "body")
    const htmlUrl =
      readNullableString(review, "html_url") ?? readNullableString(pr, "html_url")

    return {
      kind: "pull_request_review",
      repoSlug,
      prNumber,
      branchName,
      state,
      reviewerLogin,
      body,
      htmlUrl,
      isBot
    }
  }

  if (normalizedEvent === "pull_request_review_comment") {
    if (action !== "created") {
      return {
        kind: "ignored",
        eventName: normalizedEvent,
        reason: `Unhandled pull_request_review_comment action: ${action || "unknown"}`
      }
    }
    const comment = asRecord(root["comment"])
    const pr = asRecord(root["pull_request"])
    const prNumber = readPositiveInt(pr, "number")
    if (comment === null || pr === null || prNumber === null) {
      return {
        kind: "ignored",
        eventName: normalizedEvent,
        reason: "Missing comment or pull_request.number in payload"
      }
    }

    const user = asRecord(comment["user"]) ?? asRecord(root["sender"])
    const reviewerLogin = readString(user, "login") || "unknown"
    const isBot = isGitHubBotUser(user)
    const branchName = readString(asRecord(pr["head"]), "ref")
    const body = readString(comment, "body")
    const path = readNullableString(comment, "path")
    const line =
      readPositiveInt(comment, "line") ?? readPositiveInt(comment, "original_line")
    const rawDiffHunk = comment["diff_hunk"]
    const diffHunk =
      typeof rawDiffHunk === "string" && rawDiffHunk.trim().length > 0
        ? rawDiffHunk.trimEnd()
        : null
    const htmlUrl =
      readNullableString(comment, "html_url") ?? readNullableString(pr, "html_url")

    return {
      kind: "pull_request_review_comment",
      repoSlug,
      prNumber,
      branchName,
      reviewerLogin,
      body,
      path,
      line,
      diffHunk,
      htmlUrl,
      isBot
    }
  }

  if (normalizedEvent === "pull_request") {
    if (!HANDLED_PR_LIFECYCLE_ACTIONS.has(action)) {
      return {
        kind: "ignored",
        eventName: normalizedEvent,
        reason: `Unhandled pull_request action: ${action || "unknown"}`
      }
    }
    const pr = asRecord(root["pull_request"])
    const prNumber = readPositiveInt(pr, "number")
    if (pr === null || prNumber === null) {
      return {
        kind: "ignored",
        eventName: normalizedEvent,
        reason: "Missing pull_request or pull_request.number in payload"
      }
    }

    const headRec = asRecord(pr["head"])
    const branchName = readString(headRec, "ref")
    const headSha = readNullableString(headRec, "sha")
    const title = readString(pr, "title") || `PR #${prNumber}`
    const url =
      readString(pr, "html_url") || `https://github.com/${repoSlug}/pull/${prNumber}`
    const merged =
      pr["merged"] === true || readString(pr, "merged_at").length > 0
    const draft =
      action === "ready_for_review"
        ? false
        : action === "converted_to_draft"
          ? true
          : pr["draft"] === true

    const prState = readString(pr, "state").toLowerCase()
    const status: PullRequestStatus = merged
      ? "merged"
      : prState === "closed" || action === "closed"
        ? "closed"
        : draft
          ? "draft"
          : "open"

    const additions = readNonNegativeInt(pr, "additions")
    const deletions = readNonNegativeInt(pr, "deletions")

    return {
      kind: "pull_request_lifecycle",
      repoSlug,
      prNumber,
      branchName,
      ...(headSha !== null ? { headSha } : {}),
      action,
      title,
      url,
      status,
      additions,
      deletions,
      merged,
      draft
    }
  }

  return {
    kind: "ignored",
    eventName: normalizedEvent,
    reason: `Unsupported GitHub webhook event: ${normalizedEvent}`
  }
}

const buildCiFixPrompt = (
  pr: ProjectPullRequest,
  event:
    | CheckSuiteCompletedWebhookEvent
    | CheckRunCompletedWebhookEvent
    | CommitStatusWebhookEvent
): string => {
  const lines: Array<string> = [
    `CI check failed on PR #${pr.prNumber} (${pr.repoSlug}, branch \`${pr.branchName}\`): ${pr.url}`
  ]

  if (event.kind === "check_run_completed") {
    lines.push(
      event.htmlUrl
        ? `Failing check: ${event.checkName} (${event.conclusion}) — ${event.htmlUrl}`
        : `Failing check: ${event.checkName} (${event.conclusion})`
    )
    if (event.summary !== null && event.summary.trim().length > 0) {
      lines.push(`Summary:\n${truncateText(event.summary, MAX_CHECK_SUMMARY_PROMPT_CHARS)}`)
    }
  } else if (event.kind === "commit_status") {
    lines.push(
      event.targetUrl
        ? `Failing commit status: ${event.context} (${event.state}) on commit \`${event.sha || pr.branchName}\` — ${event.targetUrl}`
        : `Failing commit status: ${event.context} (${event.state}) on commit \`${event.sha || pr.branchName}\``
    )
    if (event.description !== null && event.description.trim().length > 0) {
      lines.push(
        `Description:\n${truncateText(event.description, MAX_CHECK_SUMMARY_PROMPT_CHARS)}`
      )
    }
  } else {
    lines.push(
      event.suiteUrl
        ? `Failing check suite (${event.conclusion}) on commit \`${event.headSha || pr.branchName}\` — ${event.suiteUrl}`
        : `Failing check suite (${event.conclusion}) on commit \`${event.headSha || pr.branchName}\``
    )
  }

  lines.push(
    `Investigate the failing check, fix the root cause on branch \`${pr.branchName}\`, verify checks locally, and push the updated commit.`
  )
  return lines.join("\n")
}

const buildReviewChangesRequestedPrompt = (
  pr: ProjectPullRequest,
  event: PullRequestReviewWebhookEvent
): string => {
  const link = event.htmlUrl ?? pr.url
  const lines: Array<string> = [
    `Reviewer @${event.reviewerLogin} requested changes on PR #${pr.prNumber} (${pr.repoSlug}, branch \`${pr.branchName}\`): ${link}`
  ]
  if (event.body.trim().length > 0) {
    lines.push(
      `Review feedback:\n${truncateText(event.body, MAX_REVIEW_BODY_PROMPT_CHARS)}`
    )
  }
  lines.push(
    `Address the requested changes on branch \`${pr.branchName}\`, verify tests and checks pass, and push the updated commit.`
  )
  return lines.join("\n")
}

const buildReviewCommentPrompt = (
  pr: ProjectPullRequest,
  event: PullRequestReviewCommentWebhookEvent
): string => {
  const link = event.htmlUrl ?? pr.url
  const lines: Array<string> = [
    `Reviewer @${event.reviewerLogin} left an inline review comment on PR #${pr.prNumber} (${pr.repoSlug}, branch \`${pr.branchName}\`): ${link}`
  ]

  if (event.path !== null) {
    lines.push(
      event.line !== null
        ? `Location: \`${event.path}\` (line ${event.line})`
        : `Location: \`${event.path}\``
    )
  } else if (event.line !== null) {
    lines.push(`Line: ${event.line}`)
  }

  if (event.diffHunk !== null && event.diffHunk.trim().length > 0) {
    const cleanedHunk = event.diffHunk.trimEnd()
    const trimmedHunk =
      cleanedHunk.length > MAX_REVIEW_COMMENT_DIFF_HUNK_CHARS
        ? `${cleanedHunk.slice(0, MAX_REVIEW_COMMENT_DIFF_HUNK_CHARS - 1)}…`
        : cleanedHunk
    lines.push(`Diff hunk:\n\`\`\`diff\n${trimmedHunk}\n\`\`\``)
  }

  lines.push(`Comment:\n${truncateText(event.body, MAX_REVIEW_BODY_PROMPT_CHARS)}`)
  lines.push(
    `Address this review comment on branch \`${pr.branchName}\`, verify tests and checks pass, and push the updated commit.`
  )
  return lines.join("\n")
}

const applyPatchLocally = (
  pr: ProjectPullRequest,
  patch: PatchPullRequestRequest
): ProjectPullRequest => ({
  ...pr,
  ...(patch.status !== undefined ? { status: patch.status } : {}),
  ...(patch.title !== undefined ? { title: patch.title } : {}),
  ...(patch.additions !== undefined ? { additions: patch.additions } : {}),
  ...(patch.deletions !== undefined ? { deletions: patch.deletions } : {}),
  ...(patch.ciPassed !== undefined ? { ciPassed: patch.ciPassed } : {}),
  ...(patch.ciInProgress !== undefined ? { ciInProgress: patch.ciInProgress } : {}),
  ...(patch.ciFailed !== undefined ? { ciFailed: patch.ciFailed } : {}),
  ...(patch.autoFixCi !== undefined ? { autoFixCi: patch.autoFixCi } : {}),
  ...(patch.autoMerge !== undefined ? { autoMerge: patch.autoMerge } : {})
})

const findMatchesForEvent = (
  deps: GitHubWebhookDeps,
  event: Exclude<ParsedGitHubWebhookEvent, PingWebhookEvent | IgnoredWebhookEvent>
): Effect.Effect<ReadonlyArray<TrackedPullRequestMatch>> =>
  Effect.gen(function* () {
    const seenPrIds = new Set<string>()
    const matches: Array<TrackedPullRequestMatch> = []

    const addMatches = (
      items: ReadonlyArray<TrackedPullRequestMatch>,
      allowedPrNumbers?: ReadonlySet<number> | undefined
    ): void => {
      for (const item of items) {
        if (seenPrIds.has(item.pr.id)) continue
        if (
          allowedPrNumbers !== undefined &&
          allowedPrNumbers.size > 0 &&
          item.pr.prNumber > 0 &&
          !allowedPrNumbers.has(item.pr.prNumber)
        ) {
          continue
        }
        seenPrIds.add(item.pr.id)
        matches.push(item)
      }
    }

    if (event.kind === "commit_status") {
      for (const branchName of event.branches) {
        const byBranch = yield* deps.findTrackedPullRequests({
          repoSlug: event.repoSlug,
          branchName
        })
        addMatches(byBranch)
      }
      return matches
    }

    if (
      event.kind === "check_suite_completed" ||
      event.kind === "check_run_completed"
    ) {
      const allowedPrNumbers =
        event.prNumbers.length > 0 ? new Set(event.prNumbers) : undefined
      for (const prNumber of event.prNumbers) {
        const found = yield* deps.findTrackedPullRequests({
          repoSlug: event.repoSlug,
          prNumber,
          ...(event.branchName.length > 0 ? { branchName: event.branchName } : {})
        })
        addMatches(found, allowedPrNumbers)
      }

      if (matches.length === 0 && event.branchName.length > 0) {
        const byBranch = yield* deps.findTrackedPullRequests({
          repoSlug: event.repoSlug,
          branchName: event.branchName
        })
        addMatches(byBranch, allowedPrNumbers)
      }
      return matches
    }

    const found = yield* deps.findTrackedPullRequests({
      repoSlug: event.repoSlug,
      prNumber: event.prNumber,
      ...(event.branchName.length > 0 ? { branchName: event.branchName } : {})
    })
    addMatches(found, new Set([event.prNumber]))
    return matches
  })

/**
 * Processes a parsed GitHub webhook event against tracked project PRs,
 * dispatching autonomous CI-fix / review-fix turns, attempting auto-merge when
 * green and approved, and emitting coordinator rollups.
 */
export const processGitHubWebhookEvent = (
  deps: GitHubWebhookDeps,
  event: ParsedGitHubWebhookEvent,
  options?: ProcessGitHubWebhookOptions | undefined
): Effect.Effect<GitHubWebhookProcessResult, GitHubWebhookStateError> =>
  Effect.gen(function* () {
    const normalizedDeliveryId =
      typeof options?.deliveryId === "string" && options.deliveryId.trim().length > 0
        ? options.deliveryId.trim()
        : null

    if (normalizedDeliveryId !== null) {
      let isDuplicate = false
      if (options?.deduplicator !== undefined) {
        isDuplicate = !options.deduplicator.recordIfNew(normalizedDeliveryId)
      } else if (options?.stateStore !== undefined) {
        const claimed = yield* options.stateStore.claimDelivery(normalizedDeliveryId, {
          eventName: event.kind
        })
        isDuplicate = claimed.duplicate || !claimed.claimed
      } else if (deps.deduplicator !== undefined) {
        isDuplicate = !deps.deduplicator.recordIfNew(normalizedDeliveryId)
      } else if (deps.stateStore !== undefined) {
        const claimed = yield* deps.stateStore.claimDelivery(normalizedDeliveryId, {
          eventName: event.kind
        })
        isDuplicate = claimed.duplicate || !claimed.claimed
      } else {
        isDuplicate = !defaultDeliveryDeduplicator.recordIfNew(normalizedDeliveryId)
      }
      if (isDuplicate) {
        return {
          ok: true as const,
          duplicate: true,
          deliveryId: normalizedDeliveryId,
          eventKind: event.kind,
          matchedPrCount: 0,
          actions: [
            {
              kind: "duplicate_delivery",
              deliveryId: normalizedDeliveryId
            }
          ]
        }
      }
    }

    if (event.kind === "ping") {
      return {
        ok: true as const,
        duplicate: false,
        deliveryId: normalizedDeliveryId,
        eventKind: event.kind,
        matchedPrCount: 0,
        actions: [{ kind: "ping", zen: event.zen }]
      }
    }

    if (event.kind === "ignored") {
      return {
        ok: true as const,
        duplicate: false,
        deliveryId: normalizedDeliveryId,
        eventKind: event.kind,
        matchedPrCount: 0,
        actions: [
          {
            kind: "ignored",
            eventName: event.eventName,
            reason: event.reason
          }
        ]
      }
    }

    const matches = yield* findMatchesForEvent(deps, event)
    const actions: Array<GitHubWebhookAction> = []
    const breakerStateStore =
      options?.fixIterationTracker !== undefined
        ? undefined
        : (options?.stateStore ??
          (deps.fixIterationTracker !== undefined ? undefined : deps.stateStore))
    const fixTracker =
      options?.fixIterationTracker ??
      deps.fixIterationTracker ??
      defaultPrFixIterationTracker

    const resetFixIterations = (repoSlug: string, prNumber: number): Effect.Effect<void> =>
      breakerStateStore !== undefined
        ? breakerStateStore.resetPrFixIteration(repoSlug, prNumber).pipe(
            Effect.tapError((err) =>
              Effect.logWarning(
                `github.webhook_state_reset_failed repo=${repoSlug} pr=${prNumber} status=${err.status} msg=${err.message}`
              )
            ),
            Effect.ignore
          )
        : Effect.sync(() => {
            fixTracker.reset(repoSlug, prNumber)
          })

    const resolveMaxFixIterations = (
      accountId: string,
      pr: ProjectPullRequest
    ): Effect.Effect<number> =>
      Effect.gen(function* () {
        if (options?.maxFixIterationsPerPr !== undefined) {
          return options.maxFixIterationsPerPr
        }
        if (deps.resolveMaxFixIterationsPerPr !== undefined) {
          const resolved = yield* deps.resolveMaxFixIterationsPerPr({
            accountId,
            projectId: pr.projectId,
            pr
          })
          if (resolved !== undefined) {
            return resolved
          }
        }
        if (deps.maxFixIterationsPerPr !== undefined) {
          return deps.maxFixIterationsPerPr
        }
        return DEFAULT_MAX_FIX_ITERATIONS_PER_PR
      })

    const emitRollup = (params: CoordinatorRollupParams) =>
      Effect.gen(function* () {
        if (deps.onCoordinatorRollup === undefined) return
        yield* deps.onCoordinatorRollup(params)
        actions.push({
          kind: "coordinator_rollup",
          projectId: params.projectId,
          prNumber: params.prNumber,
          conversationId: params.conversationId,
          rollupKind: params.kind,
          summary: params.summary
        })
      })

    const dispatchBoundedFixTurn = (params: {
      readonly accountId: string
      readonly pr: ProjectPullRequest
      readonly prompt: string
      readonly reason: string
      readonly triggerLabel: string
      readonly rollupKind: "ci_failed" | "review_requested"
      readonly rollupSummary?: string | undefined
    }) =>
      Effect.gen(function* () {
        const {
          accountId,
          pr,
          prompt,
          reason,
          triggerLabel,
          rollupKind,
          rollupSummary
        } = params
        const maxFixIterationsPerPr = yield* resolveMaxFixIterations(accountId, pr)
        let allowed: boolean
        let currentIterations: number
        let limit: number
        let escalationReason: string | undefined

        if (breakerStateStore !== undefined) {
          const decision = yield* breakerStateStore.tryIncrementPrFixIteration({
            repoSlug: pr.repoSlug,
            prNumber: pr.prNumber,
            maxIterations: maxFixIterationsPerPr,
            projectId: pr.projectId,
            reason
          })
          allowed = decision.allowed
          currentIterations = decision.currentIterations
          limit = decision.limit
          if (!allowed) {
            const budget = evaluateFixIterationBudget({
              currentIterations,
              maxFixIterationsPerPr: limit
            })
            escalationReason = budget.reason
          }
        } else {
          currentIterations = fixTracker.getCount(pr.repoSlug, pr.prNumber)
          const budget = evaluateFixIterationBudget({
            currentIterations,
            maxFixIterationsPerPr
          })
          allowed = budget.allowed
          limit = budget.limit
          escalationReason = budget.reason
          if (allowed) {
            fixTracker.setCount(pr.repoSlug, pr.prNumber, budget.nextIteration)
          }
        }

        if (!allowed) {
          const triageSummary = `Fix-iteration limit reached (${currentIterations}/${limit}) on PR #${pr.prNumber} — waiting on user`
          const blockedQuestion = `PR #${pr.prNumber} (${pr.repoSlug}, branch \`${pr.branchName}\`) hit ${currentIterations}/${limit} consecutive automated fix attempts without recovering (${triggerLabel}). Please inspect the failure and advise how to proceed or push a commit to reset the counter.`
          if (deps.updateThreadState !== undefined) {
            yield* deps.updateThreadState({
              accountId,
              projectId: pr.projectId,
              conversationId: pr.conversationId,
              triageState: "waiting_on_user",
              triageSummary,
              blockedQuestion
            })
          }
          actions.push({
            kind: "circuit_breaker_escalated",
            projectId: pr.projectId,
            prId: pr.id,
            prNumber: pr.prNumber,
            conversationId: pr.conversationId,
            repoSlug: pr.repoSlug,
            attempts: currentIterations,
            limit,
            reason:
              escalationReason ??
              `PR #${pr.prNumber} reached the maximum of ${limit} consecutive fix attempts.`,
            triageState: "waiting_on_user",
            blockedQuestion
          })
          yield* emitRollup({
            accountId,
            projectId: pr.projectId,
            kind: rollupKind,
            summary: `Circuit breaker tripped on PR #${pr.prNumber} (${pr.repoSlug}) after ${currentIterations}/${limit} consecutive fix attempts (${triggerLabel}); thread moved to waiting_on_user.`,
            conversationId: pr.conversationId,
            prNumber: pr.prNumber,
            repoSlug: pr.repoSlug
          })
          return false
        }

        yield* deps.dispatchThreadTurn({
          accountId,
          projectId: pr.projectId,
          conversationId: pr.conversationId,
          prompt,
          reason
        })
        actions.push({
          kind: "turn_dispatched",
          projectId: pr.projectId,
          prId: pr.id,
          prNumber: pr.prNumber,
          conversationId: pr.conversationId,
          reason
        })
        if (rollupSummary !== undefined) {
          yield* emitRollup({
            accountId,
            projectId: pr.projectId,
            kind: rollupKind,
            summary: rollupSummary,
            conversationId: pr.conversationId,
            prNumber: pr.prNumber,
            repoSlug: pr.repoSlug
          })
        }
        return true
      })

    const updatePr = (
      accountId: string,
      pr: ProjectPullRequest,
      patch: PatchPullRequestRequest
    ) =>
      Effect.gen(function* () {
        const updated = yield* deps.updatePullRequest(accountId, pr.projectId, pr.id, patch)
        actions.push({
          kind: "pr_updated",
          projectId: pr.projectId,
          prId: pr.id,
          prNumber: pr.prNumber,
          patch
        })
        return updated ?? applyPatchLocally(pr, patch)
      })

    const runPostDeployCheck = (
      accountId: string,
      mergedPr: ProjectPullRequest,
      mergeSha: string | null
    ) =>
      Effect.gen(function* () {
        if (deps.verifyPostDeployHealth === undefined) return
        const smoke = yield* deps.verifyPostDeployHealth({
          accountId,
          projectId: mergedPr.projectId,
          pr: mergedPr,
          mergeSha
        })
        if (smoke === null) return
        actions.push({
          kind: "post_deploy_health_checked",
          projectId: mergedPr.projectId,
          prId: mergedPr.id,
          prNumber: mergedPr.prNumber,
          healthy: smoke.healthy,
          consecutiveFailures: smoke.consecutiveFailures,
          shouldPauseProject: smoke.shouldPauseProject,
          escalatedToUser: smoke.escalatedToUser,
          projectPaused: smoke.projectPaused,
          summary: smoke.summary
        })
      })

    const attemptAutoMerge = (accountId: string, pr: ProjectPullRequest) =>
      Effect.gen(function* () {
        if (deps.processMergeQueue !== undefined) {
          const queueRes = yield* deps.processMergeQueue({
            accountId,
            projectId: pr.projectId,
            triggerPr: pr
          })
          actions.push({
            kind: "merge_queue_processed",
            projectId: pr.projectId,
            prId: queueRes.mergedPrId ?? pr.id,
            prNumber: queueRes.mergedPrNumber ?? pr.prNumber,
            status: queueRes.status,
            merged: queueRes.merged,
            mergeSha: queueRes.mergeSha ?? null,
            notifiedSiblingCount: queueRes.notifiedSiblingCount ?? 0,
            escalatedCount: queueRes.escalatedCount ?? 0,
            error: queueRes.error ?? null
          })
          actions.push({
            kind: "auto_merge_attempted",
            projectId: pr.projectId,
            prId: queueRes.mergedPrId ?? pr.id,
            prNumber: queueRes.mergedPrNumber ?? pr.prNumber,
            merged: queueRes.merged,
            error: queueRes.error ?? null
          })
          if (queueRes.merged) {
            const targetId = queueRes.mergedPrId ?? pr.id
            const mergedPr =
              targetId === pr.id
                ? yield* updatePr(accountId, pr, { status: "merged" })
                : pr
            yield* resetFixIterations(mergedPr.repoSlug, mergedPr.prNumber)
            yield* emitRollup({
              accountId,
              projectId: mergedPr.projectId,
              kind: "pr_merged",
              summary: `Auto-merged PR #${mergedPr.prNumber} (${mergedPr.repoSlug}): ${mergedPr.title}`,
              conversationId: mergedPr.conversationId,
              prNumber: mergedPr.prNumber,
              repoSlug: mergedPr.repoSlug
            })
            yield* runPostDeployCheck(accountId, mergedPr, queueRes.mergeSha ?? null)
            if (deps.onPrMergedAutoSettle) {
              yield* deps
                .onPrMergedAutoSettle({
                  accountId,
                  projectId: mergedPr.projectId,
                  conversationId: mergedPr.conversationId,
                  branchName: mergedPr.branchName,
                  prNumber: mergedPr.prNumber,
                  repoSlug: mergedPr.repoSlug
                })
                .pipe(Effect.catch(() => Effect.void))
            }
            return mergedPr
          }
          return pr
        }

        const result = yield* deps.tryAutoMergePr({
          accountId,
          projectId: pr.projectId,
          pr
        })
        actions.push({
          kind: "auto_merge_attempted",
          projectId: pr.projectId,
          prId: pr.id,
          prNumber: pr.prNumber,
          merged: result.merged,
          error: result.error ?? null
        })
        if (result.merged) {
          const mergedPr = yield* updatePr(accountId, pr, { status: "merged" })
          yield* resetFixIterations(mergedPr.repoSlug, mergedPr.prNumber)
          yield* emitRollup({
            accountId,
            projectId: mergedPr.projectId,
            kind: "pr_merged",
            summary: `Auto-merged PR #${mergedPr.prNumber} (${mergedPr.repoSlug}): ${mergedPr.title}`,
            conversationId: mergedPr.conversationId,
            prNumber: mergedPr.prNumber,
            repoSlug: mergedPr.repoSlug
          })
          yield* runPostDeployCheck(accountId, mergedPr, null)
          if (deps.onPrMergedAutoSettle) {
            yield* deps
              .onPrMergedAutoSettle({
                accountId,
                projectId: mergedPr.projectId,
                conversationId: mergedPr.conversationId,
                branchName: mergedPr.branchName,
                prNumber: mergedPr.prNumber,
                repoSlug: mergedPr.repoSlug
              })
              .pipe(Effect.catch(() => Effect.void))
          }
          return mergedPr
        }
        return pr
      })

    if (matches.length === 0) {
      const prNumber =
        event.kind === "commit_status"
          ? null
          : event.kind === "check_suite_completed" || event.kind === "check_run_completed"
            ? (event.prNumbers[0] ?? null)
            : event.prNumber
      const branchName =
        event.kind === "commit_status"
          ? (event.branches[0] ?? null)
          : event.branchName.length > 0
            ? event.branchName
            : null
      actions.push({
        kind: "no_matching_pr",
        repoSlug: event.repoSlug,
        prNumber,
        branchName
      })
      return {
        ok: true as const,
        duplicate: false,
        deliveryId: normalizedDeliveryId,
        eventKind: event.kind,
        matchedPrCount: 0,
        actions
      }
    }

    for (const { pr, ownerAccountId } of matches) {
      if (event.kind === "commit_status") {
        if (event.state === "pending") {
          if (pr.status !== "merged" && pr.status !== "closed") {
            yield* updatePr(ownerAccountId, pr, {
              ciInProgress: pr.ciInProgress + 1
            })
          }
        } else if (event.state === "failure" || event.state === "error") {
          const patch: PatchPullRequestRequest = {
            ciFailed: pr.ciFailed + 1,
            ...(pr.ciInProgress > 0 ? { ciInProgress: pr.ciInProgress - 1 } : {})
          }
          const updatedPr = yield* updatePr(ownerAccountId, pr, patch)

          if (
            updatedPr.autoFixCi === true &&
            updatedPr.status !== "merged" &&
            updatedPr.status !== "closed" &&
            updatedPr.conversationId.trim().length > 0
          ) {
            const prompt = buildCiFixPrompt(updatedPr, event)
            const reason = `github_status_failed:${event.context}`
            const rollupSummary = `Commit status "${event.context}" ${event.state} on PR #${updatedPr.prNumber} (${updatedPr.repoSlug}); auto-fix dispatched.`

            yield* dispatchBoundedFixTurn({
              accountId: ownerAccountId,
              pr: updatedPr,
              prompt,
              reason,
              triggerLabel: `commit status "${event.context}" ${event.state}`,
              rollupKind: "ci_failed",
              rollupSummary
            })
          }
        } else if (event.state === "success") {
          const patch: PatchPullRequestRequest = {
            ciPassed: pr.ciPassed + 1,
            ...(pr.ciFailed > 0 ? { ciFailed: Math.max(0, pr.ciFailed - 1) } : {}),
            ...(pr.ciInProgress > 0 ? { ciInProgress: pr.ciInProgress - 1 } : {})
          }
          const updatedPr = yield* updatePr(ownerAccountId, pr, patch)

          if (updatedPr.ciFailed === 0 && updatedPr.ciInProgress === 0) {
            yield* resetFixIterations(updatedPr.repoSlug, updatedPr.prNumber)
          }

          if (
            updatedPr.autoMerge === true &&
            updatedPr.status === "approved" &&
            updatedPr.ciFailed === 0 &&
            updatedPr.ciInProgress === 0
          ) {
            yield* attemptAutoMerge(ownerAccountId, updatedPr)
          }
        }
        continue
      }

      if (
        event.kind === "check_suite_completed" ||
        event.kind === "check_run_completed"
      ) {
        if (FAILURE_CONCLUSIONS.has(event.conclusion)) {
          const patch: PatchPullRequestRequest = {
            ciFailed: pr.ciFailed + 1,
            ...(pr.ciInProgress > 0 ? { ciInProgress: pr.ciInProgress - 1 } : {})
          }
          const updatedPr = yield* updatePr(ownerAccountId, pr, patch)

          if (
            updatedPr.autoFixCi === true &&
            updatedPr.status !== "merged" &&
            updatedPr.status !== "closed" &&
            updatedPr.conversationId.trim().length > 0
          ) {
            const prompt = buildCiFixPrompt(updatedPr, event)
            const reason =
              event.kind === "check_run_completed"
                ? `github_ci_failed:${event.checkName}`
                : "github_ci_suite_failed"
            const rollupSummary =
              event.kind === "check_run_completed"
                ? `CI check "${event.checkName}" failed (${event.conclusion}) on PR #${updatedPr.prNumber} (${updatedPr.repoSlug}); auto-fix dispatched.`
                : `CI check suite failed (${event.conclusion}) on PR #${updatedPr.prNumber} (${updatedPr.repoSlug}); auto-fix dispatched.`
            const triggerLabel =
              event.kind === "check_run_completed"
                ? `check "${event.checkName}" ${event.conclusion}`
                : `check suite ${event.conclusion}`

            yield* dispatchBoundedFixTurn({
              accountId: ownerAccountId,
              pr: updatedPr,
              prompt,
              reason,
              triggerLabel,
              rollupKind: "ci_failed",
              rollupSummary
            })
          }
        } else if (SUCCESS_CONCLUSIONS.has(event.conclusion)) {
          const patch: PatchPullRequestRequest =
            event.kind === "check_suite_completed"
              ? {
                  ciPassed: pr.ciPassed + 1,
                  ...(pr.ciFailed > 0 ? { ciFailed: 0 } : {}),
                  ...(pr.ciInProgress > 0 ? { ciInProgress: 0 } : {})
                }
              : {
                  ciPassed: pr.ciPassed + 1,
                  ...(pr.ciFailed > 0 ? { ciFailed: Math.max(0, pr.ciFailed - 1) } : {}),
                  ...(pr.ciInProgress > 0 ? { ciInProgress: pr.ciInProgress - 1 } : {})
                }
          const updatedPr = yield* updatePr(ownerAccountId, pr, patch)

          if (updatedPr.ciFailed === 0 && updatedPr.ciInProgress === 0) {
            yield* resetFixIterations(updatedPr.repoSlug, updatedPr.prNumber)
          }

          if (
            updatedPr.autoMerge === true &&
            updatedPr.status === "approved" &&
            updatedPr.ciFailed === 0 &&
            updatedPr.ciInProgress === 0
          ) {
            yield* attemptAutoMerge(ownerAccountId, updatedPr)
          }
        }
        continue
      }

      if (event.kind === "pull_request_review") {
        if (pr.status === "merged" || pr.status === "closed") {
          continue
        }

        if (event.state === "approved") {
          const updatedPr = yield* updatePr(ownerAccountId, pr, { status: "approved" })
          if (updatedPr.ciFailed === 0 && updatedPr.ciInProgress === 0) {
            yield* resetFixIterations(updatedPr.repoSlug, updatedPr.prNumber)
          }
          if (
            updatedPr.autoMerge === true &&
            updatedPr.ciFailed === 0 &&
            updatedPr.ciInProgress === 0
          ) {
            yield* attemptAutoMerge(ownerAccountId, updatedPr)
          }
        } else if (event.state === "changes_requested") {
          if (event.isBot) {
            continue
          }
          const currentPr =
            pr.status === "approved"
              ? yield* updatePr(ownerAccountId, pr, { status: "open" })
              : pr
          if (
            currentPr.autoFixCi === true &&
            currentPr.conversationId.trim().length > 0
          ) {
            const prompt = buildReviewChangesRequestedPrompt(currentPr, event)
            const reason = `github_review_changes_requested:${event.reviewerLogin}`

            yield* dispatchBoundedFixTurn({
              accountId: ownerAccountId,
              pr: currentPr,
              prompt,
              reason,
              triggerLabel: `review changes requested by @${event.reviewerLogin}`,
              rollupKind: "review_requested",
              rollupSummary: `@${event.reviewerLogin} requested changes on PR #${currentPr.prNumber} (${currentPr.repoSlug}); follow-up turn dispatched.`
            })
          }
        } else if (event.state === "dismissed" && pr.status === "approved") {
          yield* updatePr(ownerAccountId, pr, { status: "open" })
        }
        continue
      }

      if (event.kind === "pull_request_review_comment") {
        if (event.isBot) {
          continue
        }
        if (
          pr.autoFixCi === true &&
          (pr.status === "open" || pr.status === "draft") &&
          pr.conversationId.trim().length > 0 &&
          event.body.trim().length > 0
        ) {
          const prompt = buildReviewCommentPrompt(pr, event)
          const reason = `github_review_comment:${event.reviewerLogin}`

          yield* dispatchBoundedFixTurn({
            accountId: ownerAccountId,
            pr,
            prompt,
            reason,
            triggerLabel: `inline review comment from @${event.reviewerLogin}`,
            rollupKind: "review_requested"
          })
        }
        continue
      }

      if (event.kind === "pull_request_lifecycle") {
        const nextStatus: PullRequestStatus =
          event.action === "edited" &&
          pr.status === "approved" &&
          event.status === "open"
            ? "approved"
            : event.status

        const patch: PatchPullRequestRequest = {
          status: nextStatus,
          title: event.title,
          additions: event.additions,
          deletions: event.deletions,
          ...(event.action === "synchronize"
            ? { ciPassed: 0, ciInProgress: 0, ciFailed: 0 }
            : {})
        }
        const updatedPr = yield* updatePr(ownerAccountId, pr, patch)

        if (
          event.action === "synchronize" ||
          event.action === "reopened" ||
          updatedPr.status === "merged" ||
          updatedPr.status === "closed"
        ) {
          yield* resetFixIterations(updatedPr.repoSlug, updatedPr.prNumber)
        }

        if (
          deps.spawnIndependentVerifier !== undefined &&
          !event.draft &&
          updatedPr.status !== "merged" &&
          updatedPr.status !== "closed" &&
          (event.action === "opened" ||
            event.action === "ready_for_review" ||
            event.action === "synchronize")
        ) {
          const trigger =
            event.action === "ready_for_review"
              ? ("pr_ready_for_review" as const)
              : event.action === "synchronize"
                ? ("pr_synchronized" as const)
                : ("pr_opened" as const)
          const verifierRes = yield* deps.spawnIndependentVerifier({
            accountId: ownerAccountId,
            projectId: updatedPr.projectId,
            pr: updatedPr,
            headSha: event.headSha ?? null,
            trigger
          })
          actions.push({
            kind: "verifier_spawned",
            projectId: updatedPr.projectId,
            prId: updatedPr.id,
            prNumber: updatedPr.prNumber,
            status: verifierRes.status,
            runId: verifierRes.runId ?? null,
            verifierConversationId: verifierRes.verifierConversationId ?? null,
            trigger
          })
        }

        if (event.merged === true && pr.status !== "merged") {
          yield* emitRollup({
            accountId: ownerAccountId,
            projectId: updatedPr.projectId,
            kind: "pr_merged",
            summary: `Merged PR #${updatedPr.prNumber} (${updatedPr.repoSlug}): ${updatedPr.title}`,
            conversationId: updatedPr.conversationId,
            prNumber: updatedPr.prNumber,
            repoSlug: updatedPr.repoSlug
          })
          yield* runPostDeployCheck(ownerAccountId, updatedPr, event.headSha ?? null)
          if (deps.onPrMergedAutoSettle) {
            yield* deps
              .onPrMergedAutoSettle({
                accountId: ownerAccountId,
                projectId: updatedPr.projectId,
                conversationId: updatedPr.conversationId,
                branchName: updatedPr.branchName,
                prNumber: updatedPr.prNumber,
                repoSlug: updatedPr.repoSlug
              })
              .pipe(Effect.catch(() => Effect.void))
          }
        }
      }
    }

    return {
      ok: true as const,
      duplicate: false,
      deliveryId: normalizedDeliveryId,
      eventKind: event.kind,
      matchedPrCount: matches.length,
      actions
    }
  })
